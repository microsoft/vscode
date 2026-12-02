/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { equals } from '../../../../base/common/arrays.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun, constObservable, derived, IObservable, IReader, ISettableObservable, observableValue } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { ISession } from '../../../services/sessions/common/session.js';
import { createSessionWorkspaceDraft, IActiveSessionWorkspaceService } from '../common/activeSessionWorkspace.js';
import { observableSessionWorkspaceRailEnabled } from '../common/sessionConfig.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../common/sessionWorkspaces.js';
import { SessionWorkspaceEditorInput } from './workspaceEditor/sessionWorkspaceEditorInput.js';

export class ActiveSessionWorkspaceService extends Disposable implements IActiveSessionWorkspaceService {

	declare readonly _serviceBrand: undefined;

	/** Stored per window, so that each window reopens in the workspace it was switched to. */
	private static readonly STORAGE_KEY = 'sessions.activeWorkspace';
	/** The order of the workspaces' tabs: the comparison keys of their files. Shared by the windows of the application. */
	private static readonly ORDER_STORAGE_KEY = 'sessions.workspaces.order';

	readonly enabled: IObservable<boolean>;
	readonly workspaces: IObservable<readonly IRecentSessionWorkspace[]>;
	readonly activeWorkspace: IObservable<IRecentSessionWorkspace | undefined>;
	readonly isAddingWorkspace: IObservable<boolean>;

	/** Whether the user is adding a workspace. Not stored: a window does not reopen in a workspace that was never created. */
	private readonly _adding = observableValue(this, false);
	/** The URI the window was switched to, which the workspace may have left since, such as by a rename. */
	private readonly _activeUri: ISettableObservable<URI | undefined>;
	/** The comparison keys of the workspaces' files in the order they were added, as stored. */
	private readonly _order: ISettableObservable<readonly string[]>;
	/** Whether the window is the Agents window, whose new sessions stay in the workspace of the session they start from. */
	private readonly _isSessionsWindow: boolean;

	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IProductService productService: IProductService,
		@IStorageService private readonly storageService: IStorageService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@ISessionWorkspacesService private readonly sessionWorkspacesService: ISessionWorkspacesService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
	) {
		super();
		const extUri = this.uriIdentityService.extUri;
		this._isSessionsWindow = !!environmentService.isSessionsWindow;
		// Only the Agents window has a rail to switch with. An editor window, whose Sessions list reads this service too, is
		// never switched to a workspace, whatever the settings and its storage say.
		this.enabled = environmentService.isSessionsWindow ? observableSessionWorkspaceRailEnabled(configurationService, productService) : constObservable(false);

		const stored = this.storageService.get(ActiveSessionWorkspaceService.STORAGE_KEY, StorageScope.WORKSPACE);
		this._activeUri = observableValue(this, stored ? URI.parse(stored) : undefined);
		this._order = observableValue(this, this._readOrder());

		this.workspaces = derived(this, reader => {
			const order = this._order.read(reader);
			// A workspace whose file moved, such as by a rename, keeps the place it had under its former file
			const position = (workspace: IRecentSessionWorkspace) => {
				const index = [workspace.uri, ...workspace.previousUris ?? []].map(uri => order.indexOf(extUri.getComparisonKey(uri))).find(index => index >= 0);
				return index ?? Number.POSITIVE_INFINITY;
			};
			// Workspaces that have no place yet follow the others, by name: once, as they then take those places
			return sessionWorkspacesService.managedWorkspaces.read(reader)
				.filter(workspace => SessionWorkspaceEditorInput.hasWorkspaceFile(extUri, workspace))
				.sort((a, b) => position(a) - position(b) || a.name.localeCompare(b.name) || extUri.getComparisonKey(a.uri).localeCompare(extUri.getComparisonKey(b.uri)));
		});
		// The places the workspaces have are kept: a workspace added later follows them, and one that is removed and added
		// again is added anew. Not while workspaces are off, which knows none of them.
		this._register(autorun(reader => {
			if (!sessionWorkspacesService.enabled.read(reader)) {
				return;
			}
			const order = this.workspaces.read(reader).map(workspace => extUri.getComparisonKey(workspace.uri));
			if (!equals(order, this._order.read(undefined))) {
				this.storageService.store(ActiveSessionWorkspaceService.ORDER_STORAGE_KEY, JSON.stringify(order), StorageScope.APPLICATION, StorageTarget.MACHINE);
				this._order.set(order, undefined);
			}
		}));

		this.isAddingWorkspace = this._adding;
		const draft = createSessionWorkspaceDraft();
		// A rail that is turned off leaves the window at Home; the stored URI stays, so that turning the rail on again returns
		// to the workspace. The URI also stays while a workspace is added, which the window returns from to where it was.
		this.activeWorkspace = derived(this, reader => {
			if (!this.enabled.read(reader)) {
				return undefined;
			}
			if (this._adding.read(reader)) {
				return draft;
			}
			const uri = this._activeUri.read(reader);
			return uri ? this.getWorkspace(uri, reader) : undefined;
		});
		// A workspace that is removed leaves the window at Home for good: adding it again later, such as from an editor
		// window that only focuses this window, does not switch the window back to it.
		this._register(autorun(reader => {
			const uri = this._activeUri.read(reader);
			if (uri && this.enabled.read(reader) && !this.getWorkspace(uri, reader)) {
				this._switchTo(undefined);
			}
		}));
	}

	startAddingWorkspace(): void {
		this._adding.set(true, undefined);
	}

	stopAddingWorkspace(): void {
		this._adding.set(false, undefined);
	}

	setActiveWorkspace(uri: URI | undefined): void {
		this._adding.set(false, undefined);
		this._switchTo(uri);
	}

	/** Stores where the window is switched to. A workspace that is being added stays the one the window shows meanwhile. */
	private _switchTo(uri: URI | undefined): void {
		const workspace = uri && this.getWorkspace(uri);
		if (workspace) {
			this.storageService.store(ActiveSessionWorkspaceService.STORAGE_KEY, workspace.uri.toString(), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		} else {
			this.storageService.remove(ActiveSessionWorkspaceService.STORAGE_KEY, StorageScope.WORKSPACE);
		}
		this._activeUri.set(workspace?.uri, undefined);
	}

	getWorkspace(uri: URI, reader?: IReader): IRecentSessionWorkspace | undefined {
		const extUri = this.uriIdentityService.extUri;
		return this.workspaces.read(reader).find(workspace => extUri.isEqual(workspace.uri, uri) || workspace.previousUris?.some(previous => extUri.isEqual(previous, uri)));
	}

	getNewSessionWorkspace(session: ISession | undefined): IRecentSessionWorkspace | undefined {
		if (this.enabled.get()) {
			return this.activeWorkspace.get();
		}
		if (!this._isSessionsWindow || !this.sessionWorkspacesService.enabled.get()) {
			return undefined;
		}
		const workspaceFile = session?.workspace.get()?.workspaceConfig?.uri;
		const workspace = workspaceFile && this.sessionWorkspacesService.getWorkspace(workspaceFile);
		return workspace && !workspace.missing && SessionWorkspaceEditorInput.hasWorkspaceFile(this.uriIdentityService.extUri, workspace) ? workspace : undefined;
	}

	private _readOrder(): readonly string[] {
		try {
			const stored: unknown = JSON.parse(this.storageService.get(ActiveSessionWorkspaceService.ORDER_STORAGE_KEY, StorageScope.APPLICATION) ?? '[]');
			return Array.isArray(stored) ? stored.filter(key => typeof key === 'string') : [];
		} catch {
			return [];
		}
	}
}

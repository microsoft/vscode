/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IResolvedFolderLocation, IWorkspaceFolderLocationService } from '../../../../platform/workspace/common/folderLocations.js';
import { IWorkspaceContextService, IWorkspaceFolder, WorkbenchState } from '../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IAgentsModeService } from '../common/agentsMode.js';

/** The location the window's own folder was registered at as the window entered the mode. */
interface IOwnFolderLocation {
	readonly primary: URI;
	readonly folder: URI;
	readonly location: IResolvedFolderLocation;
}

/**
 * Registers the location of the folder a session shows in Agents mode, such as the worktree of a repository, with the
 * {@link IWorkspaceFolderLocationService}, so that its badge and status bar item show. The mode shows a session's folder
 * in place, without the workspace editing service, which registers the location outside the mode.
 */
export class AgentsModeFolderLocationContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.agentsModeFolderLocation';

	/** Counts the updates: an update that a later one superseded is dropped. */
	private request = 0;
	private readonly pending = this._register(new MutableDisposable());

	/** The folder this contribution registered a location of while in the mode, if any. */
	private registered: IWorkspaceFolder | undefined;
	/** Whether this contribution set a location since the window entered the mode, which replaced the one of the window's own folder. */
	private changedInMode = false;
	private ownLocation: IOwnFolderLocation | undefined;

	constructor(
		@IAgentsModeService private readonly agentsModeService: IAgentsModeService,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@IWorkspaceFolderLocationService private readonly folderLocationService: IWorkspaceFolderLocationService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
	) {
		super();
		if (!agentsModeService.isSupported) {
			return;
		}

		this._register(agentsModeService.onDidChange(active => active ? this.enter() : this.leave()));
		this._register(contextService.onDidChangeWorkspaceFolders(() => this.update()));
		this._register(contextService.onDidChangeWorkbenchState(() => this.update()));
		// A provider registering, or learning of more locations, may resolve a location that was not known yet
		const updateIfUnregistered = () => {
			const folder = this.contextService.getWorkspace().folders[0];
			if (folder && !this.folderLocationService.getLocation(folder)) {
				this.update();
			}
		};
		this._register(folderLocationService.onDidChangeProviders(updateIfUnregistered));
		this._register(folderLocationService.onDidChangeLocations(updateIfUnregistered));
		this._register(toDisposable(() => this.request++));

		if (agentsModeService.isActive) {
			this.update();
		}
	}

	private enter(): void {
		const workspace = this.contextService.getWorkspace();
		const folder = workspace.folders[0];
		const location = folder && workspace.uri && this.contextService.getWorkbenchState() === WorkbenchState.FOLDER ? this.folderLocationService.getLocation(folder) : undefined;
		this.ownLocation = location && workspace.uri ? { primary: workspace.uri, folder: folder.uri, location } : undefined;
		this.update();
	}

	/** Registers the location of the window's own folder again, which registering the locations of sessions replaced. */
	private leave(): void {
		this.request++;
		this.pending.clear();
		const ownLocation = this.ownLocation;
		const changedInMode = this.changedInMode;
		this.ownLocation = undefined;
		this.registered = undefined;
		this.changedInMode = false;
		if (!changedInMode || !ownLocation) {
			return;
		}
		const folder = this.isShowing(ownLocation.primary, ownLocation.folder);
		if (folder) {
			this.folderLocationService.setLocation(folder, ownLocation.location);
		}
	}

	private update(): void {
		if (!this.agentsModeService.isActive) {
			return;
		}
		const request = ++this.request;
		this.pending.clear();

		const workspace = this.contextService.getWorkspace();
		const folder = workspace.folders[0];
		const primary = workspace.uri;
		if (this.contextService.getWorkbenchState() !== WorkbenchState.FOLDER || !folder || !primary) {
			// The service keeps a location until the next one is set: forget the one of a folder no longer shown
			if (this.registered) {
				this.setLocation(this.registered, undefined);
			}
			return;
		}

		if (this.uriIdentityService.extUri.isEqual(folder.uri, primary)) {
			if (this.folderLocationService.getLocation(folder)) {
				this.setLocation(folder, undefined);
			}
			return;
		}

		const cts = new CancellationTokenSource();
		this.pending.value = toDisposable(() => cts.dispose(true));
		this.folderLocationService.resolveLocation(primary, folder.uri, cts.token).then(resolved => {
			if (cts.token.isCancellationRequested || request !== this.request || !this.agentsModeService.isActive) {
				return;
			}
			const current = this.isShowing(primary, folder.uri);
			if (!current) {
				return;
			}
			if (resolved) {
				this.setLocation(current, resolved);
			} else if (this.folderLocationService.getLocation(current)) {
				// Not an alternate location any provider knows: never show the badge of another one
				this.setLocation(current, undefined);
			}
		}).catch(onUnexpectedError);
	}

	private setLocation(folder: IWorkspaceFolder, location: IResolvedFolderLocation | undefined): void {
		this.registered = location ? folder : undefined;
		this.changedInMode = true;
		this.folderLocationService.setLocation(folder, location, 'programmatic');
	}

	/** The folder of the window if it shows the folder whose primary location is `primary` at `location`. */
	private isShowing(primary: URI, location: URI): IWorkspaceFolder | undefined {
		const workspace = this.contextService.getWorkspace();
		const folder = workspace.folders[0];
		const extUri = this.uriIdentityService.extUri;
		return this.contextService.getWorkbenchState() === WorkbenchState.FOLDER && folder && extUri.isEqual(workspace.uri, primary) && extUri.isEqual(folder.uri, location) ? folder : undefined;
	}
}

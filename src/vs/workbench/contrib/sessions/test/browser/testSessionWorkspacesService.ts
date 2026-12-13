/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { derived, IObservable, ISettableObservable, observableValue } from '../../../../../base/common/observable.js';
import { extUri, IExtUri } from '../../../../../base/common/resources.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { URI } from '../../../../../base/common/uri.js';
import { IRecentSessionWorkspace, IResolvedSessionWorkspaceFile, isSessionWorkspaceUri, ISessionWorkspaceAppearance, ISessionWorkspaceRemoveOptions, ISessionWorkspacesService, ISessionWorkspaceUpdate, IWorkspaceRecency } from '../../../../services/sessions/common/sessionWorkspaces.js';

export interface ITestSessionWorkspacesServiceOptions {
	readonly managedWorkspaces?: ISettableObservable<readonly IRecentSessionWorkspace[]>;
	readonly recentWorkspaceFiles?: readonly IRecentSessionWorkspace[];
	readonly extUri?: IExtUri;
	readonly recencies?: ResourceMap<IWorkspaceRecency> | (() => ResourceMap<IWorkspaceRecency>);
	readonly resolveWorkspaceFile?: (workspaceFile: URI) => Promise<IResolvedSessionWorkspaceFile>;
	readonly createWorkspace?: (name: string, folders: readonly URI[], appearance?: ISessionWorkspaceAppearance) => Promise<IRecentSessionWorkspace>;
	readonly updateWorkspace?: (uri: URI, update: ISessionWorkspaceUpdate) => Promise<IRecentSessionWorkspace>;
	readonly restoreWorkspaceFile?: (uri: URI) => Promise<IRecentSessionWorkspace>;
	readonly removeWorkspace?: (uri: URI, options?: ISessionWorkspaceRemoveOptions) => Promise<void>;
	readonly openWorkspace?: (workspaceFile: URI) => Promise<IRecentSessionWorkspace>;
	readonly touchWorkspace?: (uri: URI) => void;
}

/** A workspaces service for tests: the workspaces are what a test sets, and nothing is read or written. */
export class TestSessionWorkspacesService implements ISessionWorkspacesService {
	declare readonly _serviceBrand: undefined;

	readonly enabled: ISettableObservable<boolean>;
	readonly managedWorkspaces: ISettableObservable<readonly IRecentSessionWorkspace[]>;
	readonly recentWorkspaceFiles: ISettableObservable<readonly IRecentSessionWorkspace[]>;
	readonly workspaces: IObservable<readonly IRecentSessionWorkspace[]>;

	private readonly _extUri: IExtUri;

	constructor(managed: readonly IRecentSessionWorkspace[] = [], enabled = true, private readonly options: ITestSessionWorkspacesServiceOptions = {}) {
		this._extUri = options.extUri ?? extUri;
		this.enabled = observableValue(this, enabled);
		this.managedWorkspaces = options.managedWorkspaces ?? observableValue(this, managed);
		this.recentWorkspaceFiles = observableValue(this, options.recentWorkspaceFiles ?? []);
		this.workspaces = derived(this, reader => [...this.managedWorkspaces.read(reader), ...this.recentWorkspaceFiles.read(reader)]);
	}

	getWorkspace(uri: URI): IRecentSessionWorkspace | undefined {
		return this.workspaces.get().find(workspace => isSessionWorkspaceUri(workspace, uri, this._extUri));
	}

	async resolveWorkspaceFile(workspaceFile: URI): Promise<IResolvedSessionWorkspaceFile> {
		if (this.options.resolveWorkspaceFile) {
			return this.options.resolveWorkspaceFile(workspaceFile);
		}
		throw new Error('Not supported in tests');
	}

	async createWorkspace(name: string, folders: readonly URI[], appearance?: ISessionWorkspaceAppearance): Promise<IRecentSessionWorkspace> {
		if (this.options.createWorkspace) {
			return this.options.createWorkspace(name, folders, appearance);
		}
		throw new Error('Not supported in tests');
	}

	async updateWorkspace(uri: URI, update: ISessionWorkspaceUpdate): Promise<IRecentSessionWorkspace> {
		if (this.options.updateWorkspace) {
			return this.options.updateWorkspace(uri, update);
		}
		throw new Error('Not supported in tests');
	}

	async restoreWorkspaceFile(uri: URI): Promise<IRecentSessionWorkspace> {
		if (this.options.restoreWorkspaceFile) {
			return this.options.restoreWorkspaceFile(uri);
		}
		throw new Error('Not supported in tests');
	}

	async removeWorkspace(uri: URI, options?: ISessionWorkspaceRemoveOptions): Promise<void> {
		await this.options.removeWorkspace?.(uri, options);
	}

	async openWorkspace(workspaceFile: URI): Promise<IRecentSessionWorkspace> {
		if (this.options.openWorkspace) {
			return this.options.openWorkspace(workspaceFile);
		}
		throw new Error('Not supported in tests');
	}

	touchWorkspace(uri: URI): void {
		this.options.touchWorkspace?.(uri);
	}

	getRecencies(): ResourceMap<IWorkspaceRecency> {
		const { recencies } = this.options;
		return typeof recencies === 'function' ? recencies() : recencies ?? new ResourceMap();
	}

	async refresh(): Promise<void> { }
}

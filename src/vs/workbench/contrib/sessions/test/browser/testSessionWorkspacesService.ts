/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IObservable, IReader, ISettableObservable, observableValue } from '../../../../../base/common/observable.js';
import { extUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { createSessionWorkspaceDraft, IActiveSessionWorkspaceService } from '../../common/activeSessionWorkspace.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../common/sessionWorkspaces.js';

/** A workspaces service for tests: the workspaces are what a test sets, and nothing is read or written. */
export class TestSessionWorkspacesService implements ISessionWorkspacesService {
	declare readonly _serviceBrand: undefined;

	readonly enabled: ISettableObservable<boolean>;
	readonly managedWorkspaces: ISettableObservable<readonly IRecentSessionWorkspace[]>;
	readonly recentWorkspaceFiles: ISettableObservable<readonly IRecentSessionWorkspace[]>;
	readonly workspaces: IObservable<readonly IRecentSessionWorkspace[]>;

	constructor(managed: readonly IRecentSessionWorkspace[] = [], enabled = true) {
		this.enabled = observableValue(this, enabled);
		this.managedWorkspaces = observableValue(this, managed);
		this.recentWorkspaceFiles = observableValue(this, []);
		this.workspaces = this.managedWorkspaces;
	}

	getWorkspace(uri: URI): IRecentSessionWorkspace | undefined {
		return [...this.managedWorkspaces.get(), ...this.recentWorkspaceFiles.get()].find(workspace => [workspace.uri, ...workspace.previousUris ?? []].some(candidate => extUri.isEqual(candidate, uri)));
	}

	async resolveWorkspaceFile(_workspaceFile: URI): Promise<IRecentSessionWorkspace> { throw new Error('Not supported in tests'); }
	async createWorkspace(): Promise<IRecentSessionWorkspace> { throw new Error('Not supported in tests'); }
	async updateWorkspace(): Promise<IRecentSessionWorkspace> { throw new Error('Not supported in tests'); }
	async removeWorkspace(): Promise<void> { }
	async openWorkspace(_workspaceFile: URI): Promise<IRecentSessionWorkspace> { throw new Error('Not supported in tests'); }
	async adoptWorkspace(): Promise<IRecentSessionWorkspace | undefined> { return undefined; }
	touchWorkspace(): void { }
	async refresh(): Promise<void> { }
}

/**
 * The workspace a window is switched to, for tests: the one a test sets, whatever the workspaces service knows, or the
 * one of `workspaces` that the window is switched to.
 */
export class TestActiveSessionWorkspaceService implements IActiveSessionWorkspaceService {
	declare readonly _serviceBrand: undefined;

	readonly enabled: ISettableObservable<boolean> = observableValue(this, true);
	readonly isAddingWorkspace: ISettableObservable<boolean> = observableValue(this, false);
	readonly activeWorkspace: ISettableObservable<IRecentSessionWorkspace | undefined> = observableValue(this, undefined);

	readonly workspaces: ISettableObservable<readonly IRecentSessionWorkspace[]>;

	constructor(workspaces: readonly IRecentSessionWorkspace[] = []) {
		this.workspaces = observableValue(this, workspaces);
	}

	/** The workspace the window was switched to as the user started adding one, which it returns to. */
	private switchedBeforeAdding: IRecentSessionWorkspace | undefined;

	startAddingWorkspace(): void {
		if (this.isAddingWorkspace.get()) {
			return;
		}
		this.isAddingWorkspace.set(true, undefined);
		if (this.enabled.get()) {
			this.switchedBeforeAdding = this.activeWorkspace.get();
			this.activeWorkspace.set(createSessionWorkspaceDraft(), undefined);
		}
	}

	stopAddingWorkspace(): void {
		if (this.isAddingWorkspace.get()) {
			this.isAddingWorkspace.set(false, undefined);
			this.activeWorkspace.set(this.switchedBeforeAdding, undefined);
		}
	}

	setActiveWorkspace(uri: URI | undefined): void {
		this.isAddingWorkspace.set(false, undefined);
		this.activeWorkspace.set(uri && this.getWorkspace(uri), undefined);
	}

	getWorkspace(uri: URI, reader?: IReader): IRecentSessionWorkspace | undefined {
		return this.workspaces.read(reader).find(workspace => workspace.uri.toString() === uri.toString() || workspace.previousUris?.some(previous => previous.toString() === uri.toString()));
	}

	/** As in the Agents window: where the window is switched to, else the workspace the session was created in. */
	getNewSessionWorkspace(session: ISession | undefined): IRecentSessionWorkspace | undefined {
		if (this.enabled.get()) {
			return this.activeWorkspace.get();
		}
		const workspaceFile = session?.workspace.get()?.workspaceConfig?.uri;
		return workspaceFile && this.getWorkspace(workspaceFile);
	}
}

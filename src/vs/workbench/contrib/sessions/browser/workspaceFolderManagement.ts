/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Queue } from '../../../../base/common/async.js';
import { cancelOnDispose } from '../../../../base/common/cancellation.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun, IObservable, IReader, observableFromEvent, observableSignalFromEvent } from '../../../../base/common/observable.js';
import { basename } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceContextService, WorkbenchMode, WorkspaceFolder } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IWorkspaceFolderCreationData } from '../../../../platform/workspaces/common/workspaces.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IHistoryService } from '../../../services/history/common/history.js';
import { IFocusedSessionHostService } from '../../../services/sessions/browser/sessionHost.js';
import { ensureSessionWorktreesTrusted } from '../../../services/sessions/browser/worktreeTrust.js';
import { ISessionWorkspace } from '../../../services/sessions/common/session.js';
import { IWorkspaceEditingService } from '../../../services/workspaces/common/workspaceEditing.js';
import { IWorkspaceFolderLabelService } from '../../../services/workspaces/common/workspaceFolderLabelService.js';
import { ISessionsManagementService } from '../common/sessionsManagement.js';

/** The folders to mount: a session's workspace, or the folder picked in the Sessions filter. */
type MountTarget =
	| { readonly kind: 'session'; readonly workspace: ISessionWorkspace | undefined }
	| { readonly kind: 'scope'; readonly scope: URI }
	/** The folders the window showed when it had nothing else to show, which it keeps. */
	| { readonly kind: 'shown'; readonly folders: readonly IWorkspaceFolderCreationData[] };

export class WorkspaceFolderManagementContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.workspaceFolderManagement';

	constructor(
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		// The window's folders follow the focused session only in the Agents mode, as in the Agents window and in Agents mode
		const isActive = () => workspaceContextService.getWorkbenchMode() === WorkbenchMode.Agents;
		const active = observableFromEvent(this, workspaceContextService.onDidChangeWorkbenchMode, isActive);
		this._register(autorun(reader => {
			if (active.read(reader)) {
				reader.store.add(instantiationService.createInstance(SessionWorkspaceFolderMount, isActive));
			}
		}));
	}
}

class SessionWorkspaceFolderMount extends Disposable {

	private readonly queue = this._register(new Queue<void>());

	/** Whether this mount is replacing or removing the window's folders because the focused session changed. */
	private switchingFolders = false;

	private readonly workbenchScope: IObservable<URI | undefined>;
	private readonly trustedFoldersChanged: IObservable<void>;

	constructor(
		isActive: () => boolean,
		@IFocusedSessionHostService focusedSessionHostService: IFocusedSessionHostService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IWorkspaceEditingService private readonly workspaceEditingService: IWorkspaceEditingService,
		@IWorkspaceTrustManagementService private readonly workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@IWorkspaceFolderLabelService private readonly workspaceFolderLabelService: IWorkspaceFolderLabelService,
		@IHistoryService historyService: IHistoryService,
		@IFileService private readonly fileService: IFileService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
	) {
		super();
		this.workbenchScope = observableFromEvent(this, workspaceContextService.onDidChangeWorkbenchScope, () => workspaceContextService.getWorkbenchScope());
		this.trustedFoldersChanged = observableSignalFromEvent(this, workspaceTrustManagementService.onDidChangeTrustedFolders);
		// The Agents window always shows a session, so only an editor window in Agents mode falls back when it shows no chat
		const fallBackWhenNoChat = !environmentService.isSessionsWindow;
		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(event => {
			// Only a switch to another session's folders clears the history: entering or leaving Agents mode also changes the
			// window's folders
			if (event.removed.length > 0 && isActive() && this.switchingFolders) {
				// Leaving the mode brings back the history from before it (see AgentsModeEditorHistoryContribution)
				historyService.clearRecentlyOpened({ keepSaved: true });
			}
		}));
		this._register(autorun(reader => {
			const activeChat = focusedSessionHostService.focusedHost.read(reader).chat.read(reader);
			const target: MountTarget = activeChat || !fallBackWhenNoChat
				? { kind: 'session', workspace: activeChat?.workspace.read(reader) }
				: this.readFallbackTarget(reader) ?? { kind: 'shown', folders: this.readShownFolders() };
			const token = cancelOnDispose(reader.store);
			this.queue.queue(() => this.updateWorkspaceFolders(target, () => !token.isCancellationRequested && isActive())).catch(onUnexpectedError);
		}));
	}

	/**
	 * What an editor window in Agents mode shows when no chat is shown, so that its workspace is as rarely empty as
	 * possible: the untitled new session, else the folder picked in the Sessions filter, else the workspace it shows.
	 */
	private readFallbackTarget(reader: IReader): MountTarget | undefined {
		const draftWorkspace = this.sessionsManagementService.newSession.read(reader)?.workspace.read(reader);
		if (draftWorkspace) {
			return { kind: 'session', workspace: draftWorkspace };
		}
		const scope = this.workbenchScope.read(reader);
		if (!scope) {
			return undefined;
		}
		// An untrusted filter folder mounts once the user trusts it
		this.trustedFoldersChanged.read(reader);
		return { kind: 'scope', scope };
	}

	/**
	 * The folders the window shows now. Restoring them when nothing else is to be shown undoes a mount that was still
	 * in flight, such as of a filter folder cleared meanwhile, which would otherwise stay.
	 */
	private readShownFolders(): IWorkspaceFolderCreationData[] {
		return this.workspaceContextService.getWorkspace().folders.map(folder => ({ uri: folder.uri, name: folder.name }));
	}

	private async updateWorkspaceFolders(target: MountTarget, isCurrent: () => boolean): Promise<void> {
		if (!isCurrent()) {
			return;
		}
		if (target.kind === 'shown') {
			await this.showFolders(target.folders);
			return;
		}
		const workspace = target.kind === 'session' ? target.workspace : undefined;
		// Auto-trust an isolated worktree VS Code created off a trusted repo, so a
		// worktree session mounts without tripping the untrusted-folder backstop.
		await ensureSessionWorktreesTrusted(workspace, this.workspaceTrustManagementService);
		const sessionFolders = target.kind === 'scope' ? [this.getScopeFolderData(target.scope)] : this.getWorkspaceFolderData(workspace);
		// A folder this window can't read, such as the web address of a session's repository, is no folder to mount.
		const readable = await Promise.all(sessionFolders.map(folder => this.fileService.canHandleResource(folder.uri)));
		const activeSessionFolders = sessionFolders.filter((_, index) => readable[index]);

		// Never mount untrusted folders: mounting one would flip the whole Agents
		// Window into Restricted Mode. Sessions opened from the list are already
		// gated on trust (see `ISessionsService.canOpenSession`); this backstop
		// keeps paths that bypass that gate (e.g. startup restore) safe too.
		const mountable = await Promise.all(activeSessionFolders.map(folder => target.kind === 'scope'
			? this.isTrusted(folder.uri)
			: this.isFolderMountable(workspace, folder.uri)));
		if (!isCurrent()) {
			return;
		}

		if (target.kind === 'scope' && (activeSessionFolders.length === 0 || mountable.some(isMountable => !isMountable))) {
			// A filter folder this window can't read, or that the user doesn't trust, keeps the workspace it shows, as no
			// filter folder does. Trust is never granted on the user's behalf, nor is its prompt shown.
			return;
		}
		await this.showFolders(mountable.some(isMountable => !isMountable) ? [] : activeSessionFolders);
	}

	private async showFolders(folders: readonly IWorkspaceFolderCreationData[]): Promise<void> {
		const currentFolders = this.workspaceContextService.getWorkspace().folders;
		if (folders.length === 0) {
			if (currentFolders.length > 0) {
				await this.switchFolders(() => this.workspaceEditingService.removeFolders(currentFolders.map(folder => folder.uri), { donotNotifyError: true, force: true }));
			}
			return;
		}

		if (currentFolders.length === 0) {
			await this.workspaceEditingService.addFolders([...folders], true);
			return;
		}

		const foldersMatch = currentFolders.length === folders.length
			&& currentFolders.every((folder, index) =>
				this.uriIdentityService.extUri.isEqual(folder.uri, folders[index].uri)
				&& folder.name === folders[index].name);
		if (foldersMatch) {
			return;
		}

		await this.switchFolders(() => this.workspaceEditingService.updateFolders(0, currentFolders.length, [...folders], { donotNotifyError: true, force: true }));
	}

	private async switchFolders(update: () => Promise<void>): Promise<void> {
		this.switchingFolders = true;
		try {
			await update();
		} finally {
			this.switchingFolders = false;
		}
	}

	private getWorkspaceFolderData(workspace: ISessionWorkspace | undefined): IWorkspaceFolderCreationData[] {
		if (!workspace) {
			return [];
		}

		return workspace.folders.map((folder, index) => {
			const name = index === 0 ? workspace.label : folder.name;
			return {
				uri: folder.workingDirectory,
				name: this.workspaceFolderLabelService.getWorkspaceFolderLabel(
					new WorkspaceFolder({ uri: folder.workingDirectory, name, index })
				) ?? name
			};
		});
	}

	private getScopeFolderData(scope: URI): IWorkspaceFolderCreationData {
		const name = basename(scope);
		return { uri: scope, name: this.workspaceFolderLabelService.getWorkspaceFolderLabel(new WorkspaceFolder({ uri: scope, name, index: 0 })) ?? name };
	}

	/**
	 * Whether `uri` may be mounted as the workspace folder. A session that
	 * requires workspace trust may only mount a trusted folder; anything else is
	 * left unmounted so the window never enters Restricted Mode behind the user's
	 * back. Sessions that don't require trust (e.g. virtual/cloud) always mount.
	 */
	private async isFolderMountable(workspace: ISessionWorkspace | undefined, uri: URI): Promise<boolean> {
		if (!workspace?.requiresWorkspaceTrust) {
			return true;
		}
		return this.isTrusted(uri);
	}

	private async isTrusted(uri: URI): Promise<boolean> {
		return (await this.workspaceTrustManagementService.getUriTrustInfo(uri)).trusted;
	}
}

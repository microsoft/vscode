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
import { Schemas } from '../../../../base/common/network.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceContextService, WorkbenchMode, WorkspaceFolder } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IWorkspaceFolderCreationData } from '../../../../platform/workspaces/common/workspaces.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { getAgentsModeWindowWorkspaceFile, IAgentsModeFolder, IAgentsModeService, IAgentsModeWorkspace } from '../../../services/agentsMode/common/agentsMode.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IHistoryService } from '../../../services/history/common/history.js';
import { IFocusedSessionHostService } from '../../../services/sessions/browser/sessionHost.js';
import { ensureSessionWorktreesTrusted } from '../../../services/sessions/browser/worktreeTrust.js';
import { ISessionWorkspace, ISessionWorkspaceConfig } from '../../../services/sessions/common/session.js';
import { IWorkspaceEditingService } from '../../../services/workspaces/common/workspaceEditing.js';
import { IWorkspaceFolderLabelService } from '../../../services/workspaces/common/workspaceFolderLabelService.js';
import { ISessionsManagementService } from '../common/sessionsManagement.js';
import { sessionWorkspaceGroupLabel } from './views/sessionsListHelpers.js';

/** The folders to mount: a session's workspace, the folder picked in the Sessions filter, or the last ones shown. */
type MountTarget =
	| { readonly kind: 'session'; readonly workspace: ISessionWorkspace | undefined }
	| { readonly kind: 'scope'; readonly scope: URI }
	| { readonly kind: 'lastShown' };

/** A folder to show; `root` is the folder a window showing it alone is known by, such as the repository of a worktree. */
type IFolderToShow = IWorkspaceFolderCreationData & Pick<IAgentsModeFolder, 'root'>;

/**
 * Folders to show, the name of the workspace showing them, and whether they may only be shown while the user trusts
 * them. The folders of a session name the workspace; a fallback, the filter folder or the last folders shown, has no
 * name: it clears the name when it shows other folders and leaves it when it shows the same. `workspace` is what an
 * editor window in Agents mode shows for them, when it is more than the folders alone, such as a workspace file.
 */
interface IFoldersToShow {
	readonly folders: readonly IFolderToShow[];
	readonly name: string | undefined;
	readonly isFallback: boolean;
	readonly requiresTrust: boolean;
	readonly workspace?: IAgentsModeWorkspace;
}

/**
 * The last folders the window showed, and whether they may only be shown again while the user trusts them. In an
 * editor window in Agents mode, `workspace` is what it showed them in, such as a workspace file.
 */
interface IShownFolders {
	readonly folders: readonly IWorkspaceFolderCreationData[];
	readonly requiresTrust: boolean;
	readonly workspace?: IAgentsModeWorkspace;
}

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

	/** The folders this mount is showing, until the change commits. */
	private showing: IFoldersToShow | undefined;

	/**
	 * The last folders the window showed, kept apart from the empty workspace an untrusted session, or in the Agents window a
	 * quick chat, shows for a while, so that they come back when nothing else is to be shown.
	 */
	private lastShown: IShownFolders | undefined;

	/** Counts the changes of the trusted folders, so that a change still in flight can tell trust changed meanwhile. */
	private trustVersion = 0;

	private readonly workbenchScope: IObservable<URI | undefined>;
	private readonly trustedFoldersChanged: IObservable<void>;

	/** Whether this is an editor window in Agents mode, which shows folders when no chat is shown; the Agents window always shows a session. */
	private readonly fallBackWhenNoChat: boolean;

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
		@IAgentsModeService private readonly agentsModeService: IAgentsModeService,
	) {
		super();
		this.workbenchScope = observableFromEvent(this, workspaceContextService.onDidChangeWorkbenchScope, () => workspaceContextService.getWorkbenchScope());
		this.trustedFoldersChanged = observableSignalFromEvent(this, workspaceTrustManagementService.onDidChangeTrustedFolders);
		const fallBackWhenNoChat = this.fallBackWhenNoChat = !environmentService.isSessionsWindow;
		if (fallBackWhenNoChat) {
			this._register(workspaceTrustManagementService.onDidChangeTrustedFolders(() => this.trustVersion++));
		}
		this.rememberShownFolders();
		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(event => {
			// Only a switch to another session's folders clears the history: entering or leaving Agents mode also changes the
			// window's folders
			if (event.removed.length > 0 && isActive() && this.switchingFolders) {
				// Leaving the mode brings back the history from before it (see AgentsModeEditorHistoryContribution)
				historyService.clearRecentlyOpened({ keepSaved: true });
			}
			if (isActive()) {
				this.rememberShownFolders();
			}
		}));
		this._register(autorun(reader => {
			const activeChat = focusedSessionHostService.focusedHost.read(reader).chat.read(reader);
			const activeChatWorkspace = activeChat?.workspace.read(reader);
			let target: MountTarget;
			if (activeChatWorkspace || !fallBackWhenNoChat) {
				target = { kind: 'session', workspace: activeChatWorkspace };
			} else {
				// A chat without a workspace, such as a quick chat, leaves an editor window on its folder: the Sessions filter folder
				// or the last shown, not the untitled new session
				target = this.readFallbackTarget(reader, !activeChat) ?? { kind: 'lastShown' };
			}
			// An editor window shows what the user trusts: the last shown folders or an untrusted filter folder once they trust
			// them, and a session's workspace file only while all its folders are trusted
			if (fallBackWhenNoChat) {
				this.trustedFoldersChanged.read(reader);
			}
			const token = cancelOnDispose(reader.store);
			this.queue.queue(() => this.updateWorkspaceFolders(target, () => !token.isCancellationRequested && isActive())).catch(onUnexpectedError);
		}));
	}

	/**
	 * What an editor window in Agents mode shows when no chat with a workspace is shown, so that its workspace is as rarely
	 * empty as possible: the untitled new session while no chat is shown, else the folder picked in the Sessions filter,
	 * else the last folders shown.
	 */
	private readFallbackTarget(reader: IReader, withNewSession: boolean): MountTarget | undefined {
		const draftWorkspace = withNewSession ? this.sessionsManagementService.newSession.read(reader)?.workspace.read(reader) : undefined;
		if (draftWorkspace) {
			return { kind: 'session', workspace: draftWorkspace };
		}
		const scope = this.workbenchScope.read(reader);
		return scope ? { kind: 'scope', scope } : undefined;
	}

	/** Remembers the window's folders, and in an editor window the workspace showing them, unless it shows none. */
	private rememberShownFolders(): void {
		const folders = this.workspaceContextService.getWorkspace().folders;
		if (folders.length > 0) {
			this.lastShown = {
				folders: folders.map(folder => ({ uri: folder.uri, name: folder.name })),
				// Folders this mount didn't show, such as the user's own, are only shown again while trusted
				requiresTrust: this.showing?.requiresTrust ?? true,
				workspace: this.fallBackWhenNoChat ? this.agentsModeService.getShownWorkspace() : undefined,
			};
		}
	}

	private async updateWorkspaceFolders(target: MountTarget, isCurrent: () => boolean): Promise<void> {
		// The folders change waits on its participants, during which the target can go stale or the user can change
		// trust: the change is then dropped, and the folders resolved again if only trust changed.
		let trustVersion: number;
		do {
			if (!isCurrent()) {
				return;
			}
			trustVersion = this.trustVersion;
			const toShow = await this.resolveFolders(target);
			if (!toShow || !isCurrent()) {
				return;
			}
			await this.showFolders(toShow, () => isCurrent() && trustVersion === this.trustVersion);
		} while (trustVersion !== this.trustVersion);
	}

	/** The folders to show for `target`, or `undefined` to keep those the window shows. */
	private async resolveFolders(target: MountTarget): Promise<IFoldersToShow | undefined> {
		if (target.kind === 'lastShown') {
			const lastShown = this.lastShown;
			if (!lastShown) {
				return undefined;
			}
			const folders = await this.getReadableFolders(lastShown.folders);
			if (folders.length === 0 || (lastShown.requiresTrust && !await this.areTrusted(folders))) {
				return undefined;
			}
			// The workspace they were shown in, unless some of them can't be read any more
			const workspace = folders.length === lastShown.folders.length ? lastShown.workspace : undefined;
			return { folders, name: undefined, isFallback: true, requiresTrust: lastShown.requiresTrust, workspace };
		}

		if (target.kind === 'scope') {
			// The scope of a window of a `.code-workspace` file, its own, is that file: the window shows that workspace, never the file as a folder
			const ownWorkspaceFile = getAgentsModeWindowWorkspaceFile(this.agentsModeService);
			if (ownWorkspaceFile && this.uriIdentityService.extUri.isEqual(target.scope, ownWorkspaceFile)) {
				const windowFolders = this.agentsModeService.windowFolders.map(uri => ({ uri, name: basename(uri) }));
				const folders = await this.getReadableFolders(windowFolders);
				if (folders.length !== windowFolders.length || !await this.areTrusted(folders)) {
					return this.resolveFolders({ kind: 'lastShown' });
				}
				return { folders, name: undefined, isFallback: true, requiresTrust: true, workspace: { folders, workspaceFile: ownWorkspaceFile } };
			}
			const folders = await this.getReadableFolders([this.getScopeFolderData(target.scope)]);
			// A filter folder this window can't read, or that the user doesn't trust, shows the last folders shown, as no
			// filter folder does. Trust is never granted on the user's behalf, nor is its prompt shown.
			if (folders.length === 0 || !await this.areTrusted(folders)) {
				return this.resolveFolders({ kind: 'lastShown' });
			}
			return { folders, name: undefined, isFallback: true, requiresTrust: true };
		}

		const workspace = target.workspace;
		// Auto-trust an isolated worktree VS Code created off a trusted repo, so a
		// worktree session mounts without tripping the untrusted-folder backstop.
		await ensureSessionWorktreesTrusted(workspace, this.workspaceTrustManagementService);
		// A folder this window can't read, such as the web address of a session's repository, is no folder to mount.
		const folders = await this.getReadableFolders(this.getWorkspaceFolderData(workspace));
		const requiresTrust = !!workspace?.requiresWorkspaceTrust;

		// Never mount untrusted folders: mounting one would flip the whole Agents
		// Window into Restricted Mode. Sessions opened from the list are already
		// gated on trust (see `ISessionsService.canOpenSession`); this backstop
		// keeps paths that bypass that gate (e.g. startup restore) safe too.
		if (requiresTrust && !await this.areTrusted(folders)) {
			// An editor window keeps showing folders of its own workspace that it shows already, as it showed them in
			// Restricted Mode before it entered the mode, until the user trusts them: emptying it would hide its workspace.
			if (this.showsOwnFolders(folders)) {
				return undefined;
			}
			return { folders: [], name: undefined, isFallback: false, requiresTrust };
		}
		// The workspace is named as the sessions list groups the session: by the workspace file it was created in, and with
		// two or more folders and no workspace file, by its workspace's label. One folder names the window itself.
		const name = folders.length === 0 ? undefined : folders.length > 1 ? sessionWorkspaceGroupLabel(workspace) : workspace?.workspaceConfig?.name;
		const shownWorkspace = this.fallBackWhenNoChat ? await this.resolveSessionWorkspaceFile(folders, workspace?.workspaceConfig) : undefined;
		return { folders, name, isFallback: false, requiresTrust, workspace: shownWorkspace };
	}

	/**
	 * The workspace file a session was created in, with all its folders, as an editor window shows it while the session works
	 * in place in folders of it: also in only some of them, as a session of a provider without chat folders works in its
	 * default folder alone. A session in a worktree, or in a folder the workspace doesn't have, shows its own folders, as
	 * does one while another folder of the workspace can't be read or isn't trusted.
	 */
	private async resolveSessionWorkspaceFile(folders: readonly IFolderToShow[], workspaceConfig: ISessionWorkspaceConfig | undefined): Promise<IAgentsModeWorkspace | undefined> {
		const extUri = this.uriIdentityService.extUri;
		if (!workspaceConfig || folders.length === 0 || !folders.every(folder => workspaceConfig.folders.some(uri => extUri.isEqual(uri, folder.uri)))) {
			return undefined;
		}
		const workspaceFolders = workspaceConfig.folders.map(uri => folders.find(folder => extUri.isEqual(folder.uri, uri)) ?? { uri, name: basename(uri) });
		const others = workspaceFolders.filter(folder => !folders.includes(folder));
		if (others.length > 0) {
			const readable = await this.getReadableFolders(others);
			if (readable.length !== others.length || !await this.areTrusted(others)) {
				return undefined;
			}
		}
		return { folders: workspaceFolders, workspaceFile: workspaceConfig.uri };
	}

	private async getReadableFolders<T extends IWorkspaceFolderCreationData>(folders: readonly T[]): Promise<T[]> {
		const readable = await Promise.all(folders.map(folder => this.fileService.canHandleResource(folder.uri)));
		return folders.filter((_, index) => readable[index]);
	}

	/**
	 * Shows `toShow.folders` in the window. An editor window in Agents mode shows them as its workspace, under its own
	 * workspace id, through the Agents mode service: a workspace file, a folder window, or a temporary workspace named
	 * after them; a show that is no longer current when it starts is dropped. The Agents window adds and removes its
	 * folders and names its workspace in the same step: a session's folders name it, and a fallback clears the name when
	 * it shows other folders.
	 */
	private async showFolders(toShow: IFoldersToShow, isCurrent: () => boolean): Promise<void> {
		const currentFolders = this.workspaceContextService.getWorkspace().folders;
		if (this.fallBackWhenNoChat) {
			const workspace: IAgentsModeWorkspace = toShow.workspace ?? { folders: toShow.folders, name: toShow.name };
			const update = async () => {
				if (await this.agentsModeService.showWorkspace(workspace, isCurrent)) {
					// Also when only its workspace file changed, which changes no folders
					this.rememberShownFolders();
				}
			};
			await (currentFolders.length === 0 ? this.withShowing(toShow, update) : this.switchFolders(toShow, update));
			return;
		}

		const folders = toShow.folders.map(folder => ({ uri: folder.uri, name: folder.name }));
		const removed = currentFolders.map(folder => folder.uri);

		const foldersMatch = currentFolders.length === folders.length
			&& currentFolders.every((folder, index) =>
				this.uriIdentityService.extUri.isEqual(folder.uri, folders[index].uri)
				&& folder.name === folders[index].name);
		if (!foldersMatch) {
			if (folders.length === 0) {
				await this.switchFolders(toShow, () => this.workspaceEditingService.removeFolders(removed, { donotNotifyError: true, force: true }));
			} else if (currentFolders.length === 0) {
				await this.withShowing(toShow, () => this.workspaceEditingService.addFolders([...folders], true));
			} else {
				await this.switchFolders(toShow, () => this.workspaceEditingService.updateFolders(0, currentFolders.length, [...folders], { donotNotifyError: true, force: true }));
			}
		}
		if (!toShow.isFallback || !foldersMatch) {
			this.workspaceEditingService.setWorkspaceName?.(toShow.name);
		}
	}

	private async switchFolders(toShow: IFoldersToShow, update: () => Promise<void>): Promise<void> {
		this.switchingFolders = true;
		try {
			await this.withShowing(toShow, update);
		} finally {
			this.switchingFolders = false;
		}
	}

	private async withShowing(toShow: IFoldersToShow, update: () => Promise<void>): Promise<void> {
		this.showing = toShow;
		try {
			await update();
		} finally {
			this.showing = undefined;
		}
	}

	private getWorkspaceFolderData(workspace: ISessionWorkspace | undefined): IFolderToShow[] {
		if (!workspace) {
			return [];
		}

		return workspace.folders.map((folder, index) => {
			const name = index === 0 ? workspace.label : folder.name;
			return {
				uri: folder.workingDirectory,
				// A window that shows the folder alone is known by its repository, also while it works in a worktree of it
				root: folder.root.scheme === Schemas.file ? folder.root : folder.workingDirectory,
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

	/** Whether this is an editor window that shows `folders` already, and all of them are folders of its own workspace. */
	private showsOwnFolders(folders: readonly IWorkspaceFolderCreationData[]): boolean {
		if (!this.fallBackWhenNoChat || folders.length === 0) {
			return false;
		}
		const extUri = this.uriIdentityService.extUri;
		const shownFolders = this.workspaceContextService.getWorkspace().folders;
		return folders.every(folder => this.agentsModeService.windowFolders.some(uri => extUri.isEqual(uri, folder.uri)) && shownFolders.some(shown => extUri.isEqual(shown.uri, folder.uri)));
	}

	private async areTrusted(folders: readonly IWorkspaceFolderCreationData[]): Promise<boolean> {
		const trustInfos = await Promise.all(folders.map(folder => this.workspaceTrustManagementService.getUriTrustInfo(folder.uri)));
		return trustInfos.every(trustInfo => trustInfo.trusted);
	}
}

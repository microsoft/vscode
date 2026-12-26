/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { raceCancellationError, timeout } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, waitForState } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { ILifecycleService, LifecyclePhase } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { ISessionsSetUpService } from '../../../browser/sessionsSetUpService.js';
import { WorkspaceSelectionOrigin } from '../../../../workbench/services/sessions/common/workspaceSelection.js';
import { ISessionsPartService } from '../../../../workbench/services/sessions/browser/sessionsPartService.js';
import { getNewSessionTrustRequest, ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IFocusedSessionHostService } from '../../../../workbench/services/sessions/browser/sessionHost.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { WorkspaceHandoffState } from '../../sessions/browser/sessionsWindowOpenTelemetry.js';
import { SessionsView, SessionsViewId } from '../../../../workbench/contrib/sessions/browser/views/sessionsView.js';
import { INewSessionComposerService } from '../../../../workbench/contrib/sessions/browser/newSessionComposerService.js';
import { IAgentsWindowDraft } from '../../../../platform/window/common/window.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { readNewChatDraftState } from '../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { IRemoteWorkspaceHandoffService } from '../../../common/remoteWorkspaceHandoff.js';
import { IAgentsWindowRemoteWorkspace } from './agentsWindowOpenIntent.js';
import { ISessionWorkspace, ISessionWorkspaceConfig, isSessionCreated } from '../../../../workbench/services/sessions/common/session.js';
import { IRecentSessionWorkspace, isSameSessionWorkspaceFolders, ISessionWorkspacesService, SessionWorkspaceError } from '../../../../workbench/services/sessions/common/sessionWorkspaces.js';
import { IWorkspaceTrustManagementService, IWorkspaceTrustRequestService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IWorkbenchEnvironmentService } from '../../../../workbench/services/environment/common/environmentService.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { logSessionWorkspaceAction } from '../../../../workbench/contrib/sessions/common/sessionsTelemetry.js';

export const WORKSPACE_HANDOFF_TIMEOUT_MS = 15_000;

export interface IAgentsWindowWorkspaceHandoff {
	readonly folderUri?: URI;
	/**
	 * The workspace of a remote editor window. Its folder replaces {@link folderUri} once the
	 * remote agent host on the same machine provides it; otherwise a non-draft intent starts
	 * without a workspace rather than with an unrelated local one.
	 */
	readonly remote?: IAgentsWindowRemoteWorkspace;
	/**
	 * The multi-root workspace of the editor window. A non-draft intent selects it instead of {@link folderUri}: where
	 * workspaces are enabled, a workspace file selects that workspace, adding it when it isn't known yet; otherwise, and
	 * for an untitled workspace, it selects the workspace's folders.
	 */
	readonly workspace?: IAgentsWindowWorkspaceFolders;
	readonly preferDevContainer: boolean;
	readonly isDefault: boolean;
	readonly draft?: IAgentsWindowDraft;
	readonly noWorkspace?: boolean;
	readonly revealNewSession?: boolean;
	readonly promptForTrust?: boolean;
}

/** The multi-root workspace of the editor window that opened the Agents window. */
export interface IAgentsWindowWorkspaceFolders {
	/** The `.code-workspace` file; absent for an untitled workspace. */
	readonly file?: URI;
	/** The workspace's folders, in their order. Never empty. */
	readonly folders: readonly URI[];
}

/** What selecting a handed-off workspace selects: its first folder, with the workspace or the other folders. */
interface IWorkspaceSelection {
	readonly folderUri: URI;
	readonly workspaceConfig?: ISessionWorkspaceConfig;
	readonly folders?: readonly URI[];
}

/** Keeps one opening intent alive until the target composer applies it or a newer user intent wins. */
export class AgentsWindowWorkspaceHandoff extends Disposable {
	private readonly _pending = this._register(new MutableDisposable<DisposableStore>());
	private readonly _notification = this._register(new MutableDisposable());
	private _cancelPending: ((state: WorkspaceHandoffState) => void) | undefined;
	private _startupProvidersRegistered = false;

	/**
	 * @param whenStartupProvidersRegistered Settles once the providers that register during startup have
	 * registered. Several of them can accept the same folder, so resolving earlier can pick whichever registered
	 * first instead of the preferred provider, for example Cloud instead of This Computer for a local folder.
	 */
	constructor(
		private readonly whenStartupProvidersRegistered: Promise<unknown>,
		@ISessionsService private readonly sessionsService: ISessionsService,
		@IFocusedSessionHostService private readonly _focusedSessionHostService: IFocusedSessionHostService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@ISessionsPartService private readonly sessionsPartService: ISessionsPartService,
		@ISessionsSetUpService private readonly sessionsSetUpService: ISessionsSetUpService,
		@INewSessionComposerService private readonly composerService: INewSessionComposerService,
		@ILifecycleService private readonly lifecycleService: ILifecycleService,
		@IViewsService private readonly viewsService: IViewsService,
		@INotificationService private readonly notificationService: INotificationService,
		@ICommandService private readonly commandService: ICommandService,
		@ILogService private readonly logService: ILogService,
		@IStorageService private readonly storageService: IStorageService,
		@IRemoteWorkspaceHandoffService private readonly remoteWorkspaceHandoffService: IRemoteWorkspaceHandoffService,
		@ISessionWorkspacesService private readonly sessionWorkspacesService: ISessionWorkspacesService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@IWorkspaceTrustRequestService private readonly workspaceTrustRequestService: IWorkspaceTrustRequestService,
		@IWorkspaceTrustManagementService private readonly workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
	) {
		super();
		this._register(lifecycleService.onWillShutdown(() => this.cancel()));
		whenStartupProvidersRegistered.finally(() => this._startupProvidersRegistered = true).catch(() => undefined);
	}

	cancel(): void {
		this._cancelPending?.('superseded');
		this._pending.clear();
		this._notification.clear();
	}

	async selectWorkspace(intent: IAgentsWindowWorkspaceHandoff, onState: (state: WorkspaceHandoffState) => void): Promise<void> {
		this.cancel();
		const store = new DisposableStore();
		this._pending.value = store;
		const source = new CancellationTokenSource();
		let finished = false;
		const cancel = (state: WorkspaceHandoffState) => {
			if (!finished && !source.token.isCancellationRequested) {
				onState(state);
				source.cancel();
			}
		};
		this._cancelPending = cancel;
		store.add(toDisposable(() => {
			cancel('cancelled');
			source.dispose(true);
			if (this._cancelPending === cancel) {
				this._cancelPending = undefined;
			}
		}));
		const selectionVersion = this.composerService.userWorkspaceSelectionVersion.get();
		const navigationVersion = this.composerService.userNavigationVersion.get();
		const draftInputVersion = this.composerService.draftInputVersion.get();
		const navigationRequest = this.sessionsService.navigationRequest.get();
		store.add(autorun(reader => {
			const currentNavigation = this.sessionsService.navigationRequest.read(reader);
			if (this.composerService.userWorkspaceSelectionVersion.read(reader) !== selectionVersion
				|| this.composerService.userNavigationVersion.read(reader) !== navigationVersion
				|| (intent.draft && this.composerService.draftInputVersion.read(reader) !== draftInputVersion)
				|| (currentNavigation !== navigationRequest && currentNavigation?.token !== source.token)) {
				cancel('userChanged');
			}
		}));
		store.add(Event.once(this.sessionsManagementService.onWillSendRequest)(() => cancel('sessionAlreadyCreated')));
		store.add(Event.once(this.composerService.onWillSendRequest)(() => cancel('sessionAlreadyCreated')));
		let restoreComplete = this.sessionsService.initialRestoreComplete.get();
		let previousSession = this._focusedSessionHostService.focusedHost.get().session.get();
		let previousCreated = isSessionCreated(previousSession);
		store.add(autorun(reader => {
			const restored = this.sessionsService.initialRestoreComplete.read(reader);
			const session = this._focusedSessionHostService.focusedHost.read(reader).session.read(reader);
			const created = isSessionCreated(session, reader);
			if (restoreComplete && created && (session !== previousSession || !previousCreated)) {
				cancel('sessionAlreadyCreated');
			}
			restoreComplete = restored;
			previousSession = session;
			previousCreated = created;
		}));
		try {
			if (intent.draft && !intent.revealNewSession && this._hasDraftInput()) {
				onState('preservedSession');
				return;
			}
			const startRemoteResolution = () => {
				const resolution = intent.remote?.folder ? this.remoteWorkspaceHandoffService.resolveFolder(intent.remote.folder, source.token) : undefined;
				resolution?.catch(() => undefined);
				return resolution;
			};
			// Registering and connecting the remote host runs while setup and the session view get ready. An inferred
			// default waits for restore instead, so it never adds or connects a host for a window that keeps its session.
			const inferredDefault = intent.isDefault && !intent.draft && !intent.revealNewSession;
			let remoteResolution = inferredDefault ? undefined : startRemoteResolution();
			onState('waitingForSetup');
			await raceCancellationError(this.sessionsSetUpService.whenWelcomeDone(), source.token);
			if (source.token.isCancellationRequested) {
				return;
			}
			onState('waitingForSessionView');
			if (inferredDefault) {
				await waitForState(this.sessionsService.initialRestoreComplete, complete => complete, undefined, source.token);
				if (!isSessionCreated(this._focusedSessionHostService.focusedHost.get().session.get())) {
					remoteResolution = startRemoteResolution();
				}
			} else {
				await raceCancellationError(this.lifecycleService.when(LifecyclePhase.Restored), source.token);
				if (source.token.isCancellationRequested) {
					return;
				}
				if (intent.draft && !intent.revealNewSession && this._hasDraftInput()) {
					onState('preservedSession');
					return;
				}
				if (!intent.draft || intent.revealNewSession) {
					// Navigation can rebind the mounted composer before its draft is restored.
					const preserveDraft = intent.revealNewSession && this._hasDraftInput();
					await this.sessionsService.openNewSession({ cancelRestore: true }, source.token);
					if (preserveDraft) {
						if (!source.token.isCancellationRequested) {
							onState('preservedSession');
						}
						return;
					}
				}
			}

			let folderUri = intent.folderUri;
			let remoteUnavailableReason: string | undefined;
			if (remoteResolution) {
				onState('waitingForProvider');
				const resolution = await raceCancellationError(remoteResolution, source.token);
				folderUri = resolution.folderUri ?? folderUri;
				remoteUnavailableReason = resolution.unavailableReason;
			}
			if (folderUri && !this._startupProvidersRegistered) {
				onState('waitingForProvider');
				await raceCancellationError(this.whenStartupProvidersRegistered.catch(() => undefined), source.token);
			}
			// Resolving can add the workspace to the known workspaces. As for a remote host, an inferred default does so only
			// once restore leaves no session to keep.
			const resolvesWorkspace = !!intent.workspace && !intent.remote && !intent.draft
				&& !(inferredDefault && isSessionCreated(this._focusedSessionHostService.focusedHost.get().session.get()));
			const workspaceSelection = resolvesWorkspace && intent.workspace ? await raceCancellationError(this._resolveWorkspaceSelection(intent.workspace, source.token), source.token) : undefined;
			folderUri = workspaceSelection?.folderUri ?? folderUri;
			// A remote editor window must not fall back to an unrelated local folder.
			const remoteWithoutFolder = !!intent.remote && !intent.draft && !folderUri;
			let draftNeedsNavigation = !!intent.draft && !intent.revealNewSession;
			let noWorkspaceNeedsSelection = !!intent.noWorkspace || remoteWithoutFolder;
			let untrustedFallback = false;
			let checkedTrustForFolder: URI | undefined;
			const deadline = Date.now() + WORKSPACE_HANDOFF_TIMEOUT_MS;
			while (!source.token.isCancellationRequested) {
				const currentSession = this._focusedSessionHostService.focusedHost.get().session.get();
				if ((!intent.draft && isSessionCreated(currentSession)) || ((intent.draft || intent.revealNewSession) && this._hasDraftInput())) {
					onState('preservedSession');
					return;
				}

				const resolved = folderUri ? this.sessionsManagementService.resolveWorkspace(folderUri) : undefined;
				const providerReady = !folderUri || !!resolved;
				if (!intent.draft && !noWorkspaceNeedsSelection && resolved && folderUri && !this.uriIdentityService.extUri.isEqual(checkedTrustForFolder, folderUri)) {
					checkedTrustForFolder = folderUri;
					if (await this._isWorkspaceUntrusted(folderUri, resolved.workspace, workspaceSelection, source.token, intent.promptForTrust)) {
						noWorkspaceNeedsSelection = true;
						untrustedFallback = true;
					}
					if (source.token.isCancellationRequested) {
						return;
					}
				}
				if (draftNeedsNavigation && providerReady) {
					await this.sessionsService.openNewSession({ cancelRestore: true }, source.token);
					draftNeedsNavigation = false;
					if (source.token.isCancellationRequested) {
						return;
					}
				}
				const session = this._focusedSessionHostService.focusedHost.get().session.get();
				if (!draftNeedsNavigation && isSessionCreated(session)) {
					onState('preservedSession');
					return;
				}
				const view = draftNeedsNavigation ? undefined : this.sessionsPartService.getSessionView(session?.sessionId);
				if (noWorkspaceNeedsSelection && view) {
					const result = view.selectNoWorkspace({
						userSelection: false,
						preserveNavigation: true,
						isDefault: intent.isDefault && !intent.draft,
						...(untrustedFallback ? { persist: false, automaticFallback: true } : undefined),
					});
					if (intent.draft) {
						noWorkspaceNeedsSelection = false;
						continue;
					}
					if (result === 'preserved') {
						onState('preservedSession');
						return;
					}
					if (result === 'applied') {
						if (remoteWithoutFolder) {
							onState(remoteUnavailableReason ? 'providerUnavailable' : 'unsupportedWorkspace');
							this._showRemoteUnavailable(intent, remoteUnavailableReason);
						} else {
							onState('applied');
						}
						return;
					}
				}
				const options = {
					providerId: resolved?.providerId,
					preferDevContainer: intent.preferDevContainer,
					selectionOrigin: intent.isDefault && !intent.draft ? WorkspaceSelectionOrigin.WindowContext : WorkspaceSelectionOrigin.WindowOpen,
					isDefault: intent.isDefault && !intent.draft,
					...(workspaceSelection?.workspaceConfig ? { workspaceConfig: workspaceSelection.workspaceConfig } : undefined),
					...(workspaceSelection?.folders ? { folders: workspaceSelection.folders } : undefined),
				};
				const result = noWorkspaceNeedsSelection
					? undefined
					: intent.draft
						? providerReady ? await view?.applyDraft(intent.draft, folderUri, options, source.token) : undefined
						: resolved && folderUri ? view?.selectWorkspace(folderUri, options) : undefined;
				if (source.token.isCancellationRequested) {
					return;
				}
				if (result === 'preserved') {
					onState('preservedSession');
					return;
				}
				if (result === 'applied') {
					onState('applied');
					if (folderUri) {
						this.viewsService.getViewWithId<SessionsView>(SessionsViewId)?.sessionsControl?.setOpenWindowSourceFolder(folderUri);
					}
					return;
				}
				const state = !providerReady ? 'waitingForProvider' : !view ? 'waitingForSessionView' : 'selectionRequested';
				onState(state);
				if (Date.now() >= deadline) {
					onState(!providerReady ? 'providerUnavailable' : !view ? 'viewUnavailable' : 'selectionNotApplied');
					this.logService.warn(`[AgentsHandoff] Workspace selection timed out: ${state}`);
					if (intent.draft || !intent.isDefault) {
						this._showRecovery(intent, onState);
					}
					return;
				}
				// View construction and provider readiness can finish independently of lifecycle phases.
				await timeout(100, source.token);
			}
		} catch (error) {
			if (!source.token.isCancellationRequested && !isCancellationError(error)) {
				onState('error');
				if (intent.draft) {
					this.logService.error('[AgentsHandoff] Draft handoff failed');
				} else {
					this.logService.error('[AgentsHandoff] Workspace selection failed', error);
				}
				if (intent.draft || !intent.isDefault) {
					this._showRecovery(intent, onState);
				}
			}
		} finally {
			finished = true;
			if (this._pending.value === store) {
				this._cancelPending = undefined;
				this._pending.clear();
			}
		}
	}

	private _hasDraftInput(): boolean {
		const activeSession = this._focusedSessionHostService.focusedHost.get().session.get();
		if (!isSessionCreated(activeSession) && !activeSession?.isQuickChat?.get()) {
			const mountedInput = this.composerService.getDraftInputStateForSession(activeSession?.resource);
			if (mountedInput !== undefined) {
				return mountedInput;
			}
		}
		const savedDraft = readNewChatDraftState(this.storageService);
		return !!savedDraft && (!!savedDraft.inputText || savedDraft.attachments.length > 0);
	}

	private _showRecovery(intent: IAgentsWindowWorkspaceHandoff, onState: (state: WorkspaceHandoffState) => void): void {
		const notification = this.notificationService.prompt(Severity.Warning,
			intent.draft
				? localize('agentsHandoff.draftUnavailable', "The draft could not be copied to the Agents Window. Your prompt and attachments are still in the editor. Try again or choose a workspace to continue.")
				: localize('agentsHandoff.workspaceUnavailable', "The workspace could not be selected. Try again or choose a workspace to continue."),
			[
				{ label: localize('agentsHandoff.retry', "Retry"), run: () => this.selectWorkspace(intent, onState) },
				{ label: localize('agentsHandoff.chooseWorkspace', "Choose Workspace"), run: () => this.commandService.executeCommand('workbench.action.sessions.newSession.pickFolderQuickPick') },
			]);
		this._notification.value = toDisposable(() => notification.close());
	}

	/**
	 * What to select for the editor window's workspace: where workspaces are enabled, the workspace of its file, also of
	 * one folder, as the file is now and kept as a known workspace, with its first folder as the selected one; otherwise
	 * its folders, as for an untitled workspace or a workspace file that can't be read.
	 */
	private async _resolveWorkspaceSelection(workspace: IAgentsWindowWorkspaceFolders, token: CancellationToken): Promise<IWorkspaceSelection | undefined> {
		const folders: IWorkspaceSelection | undefined = workspace.folders.length > 1 ? { folderUri: workspace.folders[0], folders: workspace.folders } : undefined;
		// A session works in several folders also where workspaces are disabled; only the workspace of the file needs them
		if (workspace.folders.length === 0 || !workspace.file || !this.sessionWorkspacesService.enabled.get()) {
			return folders;
		}
		// A superseded handoff adds nothing. Once started, adding the workspace is the effect of opening the Agents
		// window on it, even when a newer intent supersedes the handoff while the file is read.
		if (token.isCancellationRequested) {
			return undefined;
		}
		// Read from its file as it is now, which may have changed while the Agents window was closed, under its current
		// URI when it is known by an earlier one, and kept as a known workspace
		let known: IRecentSessionWorkspace;
		try {
			known = await this.sessionWorkspacesService.openWorkspace(this.sessionWorkspacesService.getWorkspace(workspace.file)?.uri ?? workspace.file);
		} catch (error) {
			logSessionWorkspaceAction(this.telemetryService, { action: 'open', kind: 'workspace', source: 'editorWindow', outcome: 'failed', errorCode: error instanceof SessionWorkspaceError ? error.code : 'unknown', folderCount: workspace.folders.length });
			this.logService.warn('[AgentsHandoff] Could not add the editor window\'s workspace; selecting its folders', error);
			return folders;
		}
		logSessionWorkspaceAction(this.telemetryService, { action: 'open', kind: 'workspace', source: 'editorWindow', outcome: 'done', folderCount: known.folders.length });
		// A file it can't read the folders of now leaves the workspace as it last read it, marked missing, or, when it can't
		// tell whether they are on this computer, unmarked: the editor window has the folders the file has now, so a
		// workspace whose folders are not those selects the editor window's folders
		if (known.missing || !isSameSessionWorkspaceFolders(known.folders, workspace.folders, this.uriIdentityService.extUri)) {
			return folders;
		}
		return { folderUri: known.folders[0], workspaceConfig: { uri: known.uri, name: known.name, folders: known.folders } };
	}

	/** Whether a handed-off workspace requires trust that has not yet been granted, matching {@link ISessionsService.openNewSession}. */
	private async _isWorkspaceUntrusted(
		folderUri: URI,
		workspace: ISessionWorkspace,
		workspaceSelection: IWorkspaceSelection | undefined,
		token: CancellationToken,
		promptForTrust = false,
	): Promise<boolean> {
		if (!workspace.requiresWorkspaceTrust) {
			return false;
		}
		const trustRequest = getNewSessionTrustRequest(folderUri, workspaceSelection, this.environmentService);
		if (promptForTrust) {
			return !await raceCancellationError(this.workspaceTrustRequestService.requestResourcesTrust(trustRequest), token);
		}
		const uris = trustRequest.workspaceFile ? [...trustRequest.uris, trustRequest.workspaceFile] : trustRequest.uris;
		const trustInfos = await raceCancellationError(
			Promise.all(uris.map(uri => this.workspaceTrustManagementService.getUriTrustInfo(uri))),
			token,
		);
		return !trustInfos.every(info => info.trusted);
	}

	/** Explains why the remote editor window's folder is not selected after starting without a workspace. */
	private _showRemoteUnavailable(intent: IAgentsWindowWorkspaceHandoff, reason: string | undefined): void {
		const message = reason
			? localize('agentsHandoff.remoteUnavailable', "The folder of your remote window could not be opened in the Agents Window. {0}", reason)
			: intent.remote?.kind === 'codespaces'
				? localize('agentsHandoff.codespacesUnsupported', "The Agents Window cannot open folders from GitHub Codespaces yet. Choose a workspace to continue.")
				: localize('agentsHandoff.remoteUnsupported', "The Agents Window cannot open folders from this kind of remote yet. Choose a workspace to continue.");
		const notification = this.notificationService.prompt(Severity.Warning, message, [
			{ label: localize('agentsHandoff.chooseWorkspace', "Choose Workspace"), run: () => this.commandService.executeCommand('workbench.action.sessions.newSession.pickFolderQuickPick') },
		]);
		this._notification.value = toDisposable(() => notification.close());
	}
}

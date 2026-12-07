/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, IObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ISessionGridPane } from '../../../../services/sessions/browser/sessionGridPane.js';
import { ISessionHost } from '../../../../services/sessions/browser/sessionHost.js';
import { IChat, ISession, ISessionWorkspaceConfig } from '../../../../services/sessions/common/session.js';
import { inheritableSessionTarget, ISessionsManagementService } from '../../common/sessionsManagement.js';
import { ISessionsNavigationService } from '../sessionsNavigationService.js';
import { IOpenChatOptions, IOpenSessionOptions, ISessionsService } from '../sessionsService.js';
import { getEditorWindowComposerTarget, IEditorWindowSessionsPresenterService } from '../editorWindow/editorWindowSessionsPresenter.js';
import { INewSessionTarget } from '../parts/chatView.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IAgentsViewProvidersService } from './agentsViewProviders.js';
import { LatestSessionOpen, prepareSessionForOpen, resolveSessionForOpen } from '../sessionOpen.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { IWorkspaceTrustManagementService, IWorkspaceTrustRequestService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { requestSessionWorkspaceTrust } from '../../../../services/sessions/browser/worktreeTrust.js';

/**
 * The navigation of an editor window: sessions and chats open where its presenter shows them (see
 * `IEditorWindowSessionsPresenterService`), such as tabs of the chat part. The window has no grid of sessions: the
 * presenter's active chat is its active session.
 */
export class EditorWindowSessionsNavigationHost extends Disposable implements ISessionsNavigationService {

	declare readonly _serviceBrand: undefined;

	readonly slotPanes: IObservable<readonly ISessionGridPane[]> = constObservable([]);

	constructor(
		@IEditorWindowSessionsPresenterService private readonly _presenterService: IEditorWindowSessionsPresenterService,
		@ISessionHost private readonly _mainWindowHost: ISessionHost,
		@ISessionsManagementService private readonly _sessionsManagementService: ISessionsManagementService,
		@IAgentsViewProvidersService private readonly _providers: IAgentsViewProvidersService,
		@IWorkspaceTrustManagementService private readonly _workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@IWorkspaceTrustRequestService private readonly _workspaceTrustRequestService: IWorkspaceTrustRequestService,
		@ISessionsProvidersService private readonly _sessionsProvidersService: ISessionsProvidersService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IEditorService private readonly _editorService: IEditorService,
		@ISessionsService private readonly _sessionsService: ISessionsService,
	) {
		super();
	}

	/** What shows the chats of sessions: the chat part, while a feature shows them there, or the Chat view. */
	private get _presenter() {
		return this._presenterService.presenter.get();
	}

	get mainWindowHost(): ISessionHost {
		return this._mainWindowHost;
	}

	/** The latest open, which a later one cancels, as disposing this does: an open shows its session only while it is the latest. */
	private readonly _open = this._register(new LatestSessionOpen());

	async openSession(sessionResource: URI, options?: IOpenSessionOptions): Promise<void> {
		// A later open supersedes this one while it resolves, waits for or prepares its session: the user's latest pick shows
		const token = this._open.start();
		// Its session is known only while the providers are held: until it shows, such as in the chat part, which holds them then
		const hold = this._providers.acquire();
		try {
			const session = await resolveSessionForOpen(this._sessionsManagementService, this._sessionsProvidersService, sessionResource, token);
			if (session) {
				await this._presenter.openChat(session, undefined, { preserveFocus: options?.preserveFocus });
			}
		} finally {
			hold.dispose();
		}
	}

	async openSessionToSide(session: ISession, options?: IOpenSessionOptions): Promise<void> {
		await prepareSessionForOpen(this._sessionsProvidersService, session);
		await this._presenter.openChat(session, undefined, { preserveFocus: options?.preserveFocus, sideBySide: true });
	}

	async openChat(session: ISession, chatUri: URI, options?: IOpenChatOptions): Promise<void> {
		// A later open, also of a session, supersedes this one while its session prepares, so that the user's latest pick shows
		const token = this._open.start();
		await prepareSessionForOpen(this._sessionsProvidersService, session);
		if (!token.isCancellationRequested) {
			await this._presenter.openChat(session, chatUri, { preserveFocus: options?.preserveFocus });
		}
	}

	async openChatToSide(session: ISession, chatResource: URI, options?: { readonly preserveFocus?: boolean }): Promise<void> {
		await prepareSessionForOpen(this._sessionsProvidersService, session);
		await this._presenter.openChat(session, chatResource, { preserveFocus: options?.preserveFocus, sideBySide: true });
	}

	/** Whether the user trusts every folder the session works in, as the Agents window asks before it opens a session. */
	async canOpenSession(session: ISession): Promise<boolean> {
		const workspace = session.workspace.get();
		return requestSessionWorkspaceTrust(workspace, () => workspace && this._sessionsManagementService.getRemoteHostLabel(workspace, session.providerId), this._workspaceTrustManagementService, this._workspaceTrustRequestService);
	}

	focusActiveSession(): void {
		this._presenter.focus();
	}

	/**
	 * In a new composer: in the workspace of `like` with its agent, or with `environmentOnly`, in the window's folder with
	 * its agent. The composer creates its sessions in any folder it is aimed at, also one outside the window.
	 */
	async openNewSessionLike(like: ISession | undefined, environmentOnly: boolean): Promise<void> {
		// Supersedes the opens still resolving, of this host and of the sessions service, such as of the sessions list,
		// which would otherwise show their session in place of the composer
		this._open.start();
		const target = like && this._getNewSessionTarget(like, environmentOnly);
		await this._sessionsService.openNewSession({ folderUri: target?.folderUri, providerId: target?.providerId, sessionTypeId: target?.sessionTypeId, newComposer: true });
	}

	/** In a new composer, which starts sessions in one folder: like `like`, else in the workspace's default folder. */
	async openNewSessionInWorkspace(workspace: ISessionWorkspaceConfig, like: ISession | undefined): Promise<void> {
		if (like) {
			return this.openNewSessionLike(like, false);
		}
		this._open.start();
		await this._sessionsService.openNewSession({ folderUri: workspace.folders[0], newComposer: true });
	}

	/** In a new composer aimed at `folderUri`, with the provider asked for, else the one the composer picks for it. */
	async openNewSessionInFolder(folderUri: URI, providerId: string | undefined): Promise<void> {
		this._open.start();
		await this._sessionsService.openNewSession({ folderUri, providerId, newComposer: true });
	}

	/** In a new composer aimed at a chat without a workspace, also in place of a composer that shows, as the Agents window's Chat does. */
	async openNewQuickChat(): Promise<void> {
		// Through the sessions service, whose new composer supersedes its opens still resolving, as the sessions list's are
		this._open.start();
		await this._sessionsService.openNewSession({ newComposer: true, noWorkspace: true });
	}

	private _getNewSessionTarget(like: ISession, environmentOnly: boolean): INewSessionTarget {
		const agent = { providerId: like.providerId, sessionTypeId: like.sessionType };
		const folderUri = !environmentOnly ? like.workspace.get()?.folders[0]?.root : undefined;
		if (!folderUri) {
			// Without a folder of the window, its agent starts without a workspace, as the composer offers it
			return { ...agent, folderUri: getEditorWindowComposerTarget(this._workspaceContextService, this._editorService)?.folderUri };
		}
		// Where its provider creates the sessions of the folder, such as another host's checkout of it, with the agent that
		// can start there; else the folder only, and the composer picks the agent
		const target = inheritableSessionTarget(this._sessionsManagementService, like, folderUri);
		return { ...target, folderUri: target.folderUri ?? folderUri };
	}

	async closeArchivedChat(_session: ISession, chat: IChat): Promise<void> {
		await this._presenter.closeChat(chat.resource);
	}

	async closeSession(session: ISession): Promise<void> {
		await Promise.all(session.chats.get().map(chat => this._presenter.closeChat(chat.resource)));
	}
}

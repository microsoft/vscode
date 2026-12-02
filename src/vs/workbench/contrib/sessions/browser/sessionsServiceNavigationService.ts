/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IObservable } from '../../../../base/common/observable.js';
import { isMobile, isWeb } from '../../../../base/common/platform.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { URI } from '../../../../base/common/uri.js';
import { ISessionGridPane, SessionGridPaneKind } from '../../../services/sessions/browser/sessionGridPane.js';
import { ISessionHost } from '../../../services/sessions/browser/sessionHost.js';
import { IChat, ISession } from '../../../services/sessions/common/session.js';
import { ISessionsPartService } from '../../../services/sessions/browser/sessionsPartService.js';
import { isEqual } from '../../../../base/common/resources.js';
import { WorkspaceSelectionOrigin } from '../../../services/sessions/common/workspaceSelection.js';
import { inheritableSessionTarget, ISessionsManagementService } from '../common/sessionsManagement.js';
import { ISessionWorkspacesService, toSessionWorkspaceConfig } from '../common/sessionWorkspaces.js';
import { CLOSE_MOBILE_SIDEBAR_DRAWER_COMMAND_ID } from './mobile/mobileSheetNavigation.js';
import { INewSessionComposerService } from './newSessionComposerService.js';
import { ISessionsNavigationService } from './sessionsNavigationService.js';
import { IOpenChatOptions, IOpenSessionOptions, ISessionsService } from './sessionsService.js';

/** The navigation of the Agents window: its grid, through {@link ISessionsService}. */
export class SessionsServiceNavigationService implements ISessionsNavigationService {

	declare readonly _serviceBrand: undefined;

	constructor(
		@ISessionsService private readonly sessionsService: ISessionsService,
		@ISessionsPartService private readonly sessionsPartService: ISessionsPartService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@INewSessionComposerService private readonly newSessionComposerService: INewSessionComposerService,
		@ICommandService private readonly commandService: ICommandService,
		@ISessionWorkspacesService private readonly sessionWorkspacesService: ISessionWorkspacesService,
	) { }

	get mainWindowHost(): ISessionHost {
		return this.sessionsService.gridHost;
	}

	get slotPanes(): IObservable<readonly ISessionGridPane[]> {
		return this.sessionsService.slotPanes;
	}

	openSession(sessionResource: URI, options?: IOpenSessionOptions): Promise<void> {
		return this.sessionsService.openSession(sessionResource, options);
	}

	openSessionToSide(session: ISession, options?: IOpenSessionOptions): Promise<void> {
		return this.sessionsService.openSessionToSide(session, options);
	}

	openChat(session: ISession, chatUri: URI, options?: IOpenChatOptions): Promise<void> {
		return this.sessionsService.openChat(session, chatUri, options);
	}

	openChatToSide(session: ISession, chatResource: URI, options?: { readonly preserveFocus?: boolean }): Promise<void> {
		return this.sessionsService.openChatToSide(session, chatResource, options);
	}

	canOpenSession(session: ISession): Promise<boolean> {
		return this.sessionsService.canOpenSession(session);
	}

	focusActiveSession(): void {
		this.sessionsService.focusActiveSession();
	}

	/**
	 * In the new-session view of the grid, picking the workspace of `like`, or with `environmentOnly`, its environment. The
	 * workspace is the workspace file that `like` was created in, with the folders it has now, else the folder of `like`.
	 */
	async openNewSessionLike(like: ISession | undefined, environmentOnly: boolean): Promise<void> {
		this.newSessionComposerService.notifyUserWorkspaceSelection();
		await this.sessionsService.openNewSession();

		const sessionView = this.sessionsPartService.getSessionView(this.mainWindowHost.session.get()?.sessionId);
		const folderUri = like?.workspace.get()?.folders[0]?.root;
		if (like && environmentOnly) {
			sessionView?.selectEnvironment(like.providerId);
		} else if (like && folderUri) {
			const target = inheritableSessionTarget(this.sessionsManagementService, like, folderUri);
			// Not where its provider creates the folder's sessions elsewhere, such as another host's checkout of it
			const workspace = target.folderUri ? undefined : this.getSessionWorkspace(like);
			sessionView?.selectWorkspace(workspace?.folders[0] ?? target.folderUri ?? folderUri, {
				providerId: target.providerId,
				selectionOrigin: WorkspaceSelectionOrigin.User,
				...(workspace ? { workspaceConfig: toSessionWorkspaceConfig(workspace) } : undefined),
			});
		}

		// On mobile web, the sidebar drawer covers the viewport; close it so the new session view becomes visible after
		// creation. Routes through the drawer-close command to keep the mobile nav/history stack in sync.
		if (isWeb && isMobile) {
			this.commandService.executeCommand(CLOSE_MOBILE_SIDEBAR_DRAWER_COMMAND_ID);
		}

		this.sessionsService.focusActiveSession();
	}

	/** The workspace file that a session was created in, as the window has it now, where workspaces are on and it has folders. */
	private getSessionWorkspace(session: ISession) {
		const workspaceFile = session.workspace.get()?.workspaceConfig?.uri;
		const workspace = workspaceFile && this.sessionWorkspacesService.enabled.get() ? this.sessionWorkspacesService.getWorkspace(workspaceFile) : undefined;
		return workspace && !workspace.missing && workspace.folders.length > 0 ? workspace : undefined;
	}

	async closeArchivedChat(session: ISession, chat: IChat): Promise<void> {
		// The chat leaves the grid's active pane when that pane shows it.
		const activePane = this.sessionsPartService.getActiveSessionView()?.pane.get();
		const activeSession = activePane?.session.get();
		if (activePane && activeSession?.sessionId === session.sessionId) {
			const openChat = activePane.tabs.openChats.get().find(candidate => isEqual(candidate.resource, chat.resource));
			if (openChat) {
				await this.sessionsService.closeChat(activeSession, openChat, { showNewSession: true });
			}
		}
	}

	async closeSession(session: ISession): Promise<void> {
		// Reopen Closed Chat or Session must not bring back a session that is going away, nor lose what it reopens instead.
		this.sessionsService.forgetClosedSession(session);
		const panes = () => this.sessionsService.panes.get().filter(pane => pane.session.get()?.sessionId === session.sessionId);
		// A detached pane closes by returning its chat to the session's slot, which then leaves the grid with the session.
		for (const pane of panes()) {
			if (pane.kind === SessionGridPaneKind.Detached) {
				this.sessionsService.closePane(pane);
			}
		}
		// Closing a session the grid does not show would still cancel a pending open or restore.
		if (panes().length > 0) {
			this.sessionsService.closeSession(session, { skipHistory: true });
		}
	}
}

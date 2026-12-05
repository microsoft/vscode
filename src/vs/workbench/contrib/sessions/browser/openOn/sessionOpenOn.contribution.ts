/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { timeout } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { getErrorMessage } from '../../../../../base/common/errors.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../nls.js';
import { AMBIENT_AGENT_HOST_AUTHORITY, IAgentHostConnectionsService, LOCAL_AGENT_HOST_SCHEME_PREFIX } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { AgentSession } from '../../../../../platform/agentHost/common/agent.js';
import { getAgentHostSessionResource } from '../../../../../platform/agentHost/common/agentHostSessionIdentity.js';
import { AgentHostOpenOnWebAndMobileSettingId, IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { CLOUD_SANDBOX_TASK_SCHEME, cloudSandboxTaskMobileUrl, cloudSandboxTaskResource, cloudSandboxTaskWebUrl, environmentSessionTaskWebUrl, getCloudSandboxTaskId, ICloudSandboxApiService } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { GitHubEnvironmentsAvailableContext, GitHubEnvironmentsEnabledSettingId, IMissionControlSharingService } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { Action2, ISubmenuItem, MenuId, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IsWebContext } from '../../../../../platform/contextkey/common/contextkeys.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IRemoteTunnelService } from '../../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { ActiveEditorContext, IsPhoneLayoutContext, RemoteNameContext, ResourceContextKey } from '../../../../common/contextkeys.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { isMarshalledAgentSessionContext } from '../../../chat/browser/agentSessions/agentSessionsModel.js';
import { ContinueOnPhoneDialog } from '../../../chat/browser/continueOnPhone/continueOnPhoneDialog.js';
import { registerPersistentChatResponseFooterCommand } from '../../../chat/browser/widget/chatResponseFooterActions.js';
import { ChatEditorInput } from '../../../chat/browser/widgetHosts/editor/chatEditorInput.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { isResponseVM } from '../../../chat/common/model/chatViewModel.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../common/agentHostSessionsProvider.js';
import { getAgentsWebLink, type AgentsWebLinkTarget } from '../../common/agentsWebLink.js';
import { SessionHasWebUrlContext, SessionIsCreatedContext, SessionItemIsMultiSelectionContext, SessionProviderIdContext } from '../../common/contextkeys.js';
import { SHARE_THIS_COMPUTER_COMMAND_ID } from '../../common/sessionCommands.js';
import { Menus, SessionHeaderMenus } from '../menus.js';
import { ISessionsService } from '../sessionsService.js';

export const OPEN_SESSION_ON_WEB_COMMAND_ID = 'sessions.openOnWeb';
export const OPEN_SESSION_ON_MOBILE_COMMAND_ID = 'sessions.openOnMobile';

const OpenOnEnabledContext = ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.has(`config.${AgentHostOpenOnWebAndMobileSettingId}`));

/** Whether the sessions of this computer's agent host can be continued elsewhere, by sharing this computer as a GitHub environment. */
const LocalSessionsContext = ContextKeyExpr.and(
	IsWebContext.negate(),
	// A remote window's own agent host runs on the remote, not this computer.
	RemoteNameContext.isEqualTo(''),
	GitHubEnvironmentsAvailableContext,
	ContextKeyExpr.equals(`config.${GitHubEnvironmentsEnabledSettingId}`, true),
	ContextKeyExpr.equals(`config.${RemoteAgentHostsEnabledSettingId}`, true),
);
const LocalAgentHostSchemePattern = new RegExp(`^${LOCAL_AGENT_HOST_SCHEME_PREFIX}.`);

/** A session that can be continued on the web and in GitHub Mobile. */
export type IOpenOnTarget = {
	/** A cloud task. */
	readonly kind: 'cloud';
	/** The resource that identifies the session on every machine, such as `cloud-sandbox-task:/<taskId>`. */
	readonly sessionResource: URI;
	/** The session's GitHub task page, which GitHub Mobile opens in the app. */
	readonly webUrl: URI;
} | {
	/** A session of this computer's agent host, continued through this computer shared as a GitHub environment or a dev tunnel. */
	readonly kind: 'local';
	/** The session's resource, such as `agent-host-copilotcli:/<id>`. */
	readonly sessionResource: URI;
};

function fromCloudTask(resource: URI): IOpenOnTarget | undefined {
	const taskId = getCloudSandboxTaskId(resource);
	return taskId !== undefined ? { kind: 'cloud', sessionResource: cloudSandboxTaskResource(taskId), webUrl: cloudSandboxTaskWebUrl(taskId) } : undefined;
}

function fromLocalSession(resource: URI): IOpenOnTarget | undefined {
	return LocalAgentHostSchemePattern.test(resource.scheme) ? { kind: 'local', sessionResource: getAgentHostSessionResource(resource) } : undefined;
}

function fromResource(resource: URI): IOpenOnTarget | undefined {
	return fromCloudTask(resource) ?? fromLocalSession(resource);
}

function isSession(thing: unknown): thing is ISession {
	return typeof thing === 'object' && thing !== null && URI.isUri((thing as ISession).resource) && typeof (thing as ISession).sessionId === 'string';
}

/**
 * The session a Continue on action targets, from what its menu passes: the sessions of a sessions list row or a session
 * header, the item of the Agent Sessions list, the response whose toolbar shows it, the resource of a chat editor, or
 * the resource a chat link names.
 */
export function resolveOpenOnTarget(arg: unknown): IOpenOnTarget | undefined {
	if (Array.isArray(arg)) {
		return arg.length === 1 ? resolveOpenOnTarget(arg[0]) : undefined;
	}
	if (isMarshalledAgentSessionContext(arg)) {
		return arg.sessions.length <= 1 ? fromResource(arg.session.resource) : undefined;
	}
	if (isResponseVM(arg)) {
		return fromResource(arg.sessionResource);
	}
	if (isSession(arg)) {
		const webUrl = arg.webUrl?.get();
		if (webUrl) {
			return { kind: 'cloud', sessionResource: arg.resource, webUrl };
		}
		return arg.providerId === LOCAL_AGENT_HOST_PROVIDER_ID ? fromLocalSession(arg.resource) : undefined;
	}
	if (URI.isUri(arg)) {
		return fromResource(arg);
	}
	if (typeof arg === 'string') {
		try {
			return fromResource(URI.parse(arg, true));
		} catch {
			return undefined;
		}
	}
	return undefined;
}

function resolveTarget(accessor: ServicesAccessor, arg: unknown): IOpenOnTarget | undefined {
	// A session header's toolbar passes its session; without one, the active pane's session is the target.
	return resolveOpenOnTarget(arg ?? accessor.get(ISessionsService).activePane.get()?.session.get());
}

/**
 * Returns what gets the GitHub environment of this computer, after asking to share it as one if it isn't yet, or
 * `undefined` if it isn't shared. `justShared` tells whether its sessions may not have reached GitHub yet.
 */
function sharedEnvironmentResolver(accessor: ServicesAccessor): () => Promise<{ readonly environmentId: string; readonly justShared: boolean } | undefined> {
	const agentHostService = accessor.get(IAgentHostService);
	const sharingService = accessor.get(IMissionControlSharingService);
	const commandService = accessor.get(ICommandService);
	return async () => {
		const justShared = sharingService.state.get() !== 'enabled';
		if (justShared && !await commandService.executeCommand<boolean>(SHARE_THIS_COMPUTER_COMMAND_ID)) {
			return undefined;
		}
		// The agent host knows its current registration, also right after sharing, when inventories may still name a previous one.
		for (let attempt = 0; attempt < 20 && sharingService.state.get() === 'enabled'; attempt++) {
			const environmentId = await agentHostService.getMissionControlEnvironmentId?.();
			if (environmentId) {
				return { environmentId, justShared };
			}
			await timeout(500);
		}
		return undefined;
	};
}

/**
 * The Agents web link to a session of this computer's agent host: through this computer's GitHub environment or, while
 * this computer is shared through a dev tunnel instead, through that tunnel. Asks to share this computer as a GitHub
 * environment if it is shared neither way.
 */
export async function getLocalSessionWebLink(accessor: ServicesAccessor, sessionResource: URI): Promise<AgentsWebLinkTarget | undefined> {
	const identity = accessor.get(IAgentHostConnectionsService).resolveSessionResourceIdentity(sessionResource);
	if (identity?.connectionAuthority !== AMBIENT_AGENT_HOST_AUTHORITY) {
		return undefined;
	}
	const sessionId = AgentSession.id(identity.backendSession);
	const sharingService = accessor.get(IMissionControlSharingService);
	const remoteTunnelService = accessor.get(IRemoteTunnelService);
	const getSharedEnvironment = sharedEnvironmentResolver(accessor);
	if (sharingService.state.get() === 'disabled') {
		const tunnelStatus = await remoteTunnelService.getTunnelStatus();
		if (tunnelStatus.type === 'connected') {
			// Tunnels can share a name; older hosts don't tell their tunnel's ID.
			return { kind: 'tunnel', tunnel: tunnelStatus.info.tunnelId ?? tunnelStatus.info.tunnelName, sessionId };
		}
	}
	const environment = await getSharedEnvironment();
	return environment && { kind: 'env', environmentId: environment.environmentId, sessionId };
}

// The sessions list disables single-session actions for a multi-selection; its key is set only for its rows.
const singleSessionPrecondition = SessionItemIsMultiSelectionContext.negate();

/** A cloud task or, while this computer can be shared, a session of its agent host: the Agent Sessions list's item, or a chat's session. */
const ContinuableChatSessionTypeContext = ContextKeyExpr.or(
	ChatContextKeys.agentSessionType.isEqualTo(CLOUD_SANDBOX_TASK_SCHEME),
	ContextKeyExpr.and(ContextKeyExpr.regex(ChatContextKeys.agentSessionType.key, LocalAgentHostSchemePattern), LocalSessionsContext),
);
/** The last complete response with a toolbar of a chat that can be continued elsewhere, also when scheduled or pending messages follow it. */
const LastContinuableResponseContext = ContextKeyExpr.and(OpenOnEnabledContext, ChatContextKeys.isResponse, ContextKeyExpr.in(ChatContextKeys.itemId.key, ChatContextKeys.lastCompleteResponseId.key), ContinuableChatSessionTypeContext);

registerAction2(class OpenSessionOnWebAction extends Action2 {
	constructor() {
		super({
			id: OPEN_SESSION_ON_WEB_COMMAND_ID,
			title: localize2('openSessionOnWeb', "Web"),
			// A response's toolbar shows the icon, with the tooltip as its hover and ARIA label.
			icon: Codicon.globe,
			tooltip: localize2('openSessionOnWeb.tooltip', "Continue on Web"),
			precondition: singleSessionPrecondition,
			menu: [{
				id: Menus.SessionOpenOn,
				group: 'navigation',
				order: 1,
				// The web app already shows the session.
				when: IsWebContext.negate(),
			}, {
				// After the thumbs.
				id: MenuId.ChatMessageFooter,
				group: 'navigation',
				order: 5,
				when: ContextKeyExpr.and(IsWebContext.negate(), LastContinuableResponseContext),
			}],
		});
	}

	override async run(accessor: ServicesAccessor, arg?: unknown): Promise<void> {
		const target = resolveTarget(accessor, arg);
		if (!target) {
			return;
		}
		const openerService = accessor.get(IOpenerService);
		const quality = accessor.get(IProductService).quality;
		const link = target.kind === 'cloud'
			? { kind: 'cloud' as const, taskId: getCloudSandboxTaskId(target.sessionResource) }
			: await getLocalSessionWebLink(accessor, target.sessionResource);
		if (link) {
			await openerService.open(getAgentsWebLink(link, quality), { openExternal: true });
		}
	}
});

registerAction2(class OpenSessionOnMobileAction extends Action2 {
	constructor() {
		super({
			id: OPEN_SESSION_ON_MOBILE_COMMAND_ID,
			title: localize2('openSessionOnMobile', "Mobile"),
			icon: Codicon.deviceMobile,
			tooltip: localize2('openSessionOnMobile.tooltip', "Continue on Mobile"),
			precondition: singleSessionPrecondition,
			menu: [{
				id: Menus.SessionOpenOn,
				group: 'navigation',
				order: 2,
				// A phone continues the session where it is.
				when: IsPhoneLayoutContext.negate(),
			}, {
				id: MenuId.ChatMessageFooter,
				group: 'navigation',
				order: 6,
				when: ContextKeyExpr.and(IsPhoneLayoutContext.negate(), LastContinuableResponseContext),
			}],
		});
	}

	override async run(accessor: ServicesAccessor, arg?: unknown): Promise<void> {
		const target = resolveTarget(accessor, arg);
		if (!target) {
			return;
		}
		const instantiationService = accessor.get(IInstantiationService);
		let webUrl: URI | undefined;
		if (target.kind === 'cloud') {
			webUrl = target.webUrl;
		} else {
			const connectionsService = accessor.get(IAgentHostConnectionsService);
			const apiService = accessor.get(ICloudSandboxApiService);
			const notificationService = accessor.get(INotificationService);
			const identity = connectionsService.resolveSessionResourceIdentity(target.sessionResource);
			const getSharedEnvironment = sharedEnvironmentResolver(accessor);
			const environment = identity?.connectionAuthority === AMBIENT_AGENT_HOST_AUTHORITY ? await getSharedEnvironment() : undefined;
			if (!identity || !environment) {
				return;
			}
			try {
				// A session reaches GitHub shortly after this computer is shared.
				for (let attempt = environment.justShared ? 5 : 1; attempt > 0 && !webUrl; attempt--) {
					const task = await apiService.findEnvironmentSessionTask(environment.environmentId, identity.backendSession.toString(), CancellationToken.None);
					if (task) {
						webUrl = environmentSessionTaskWebUrl(task);
					} else if (attempt > 1) {
						await timeout(2000);
					}
				}
			} catch (error) {
				notificationService.error(localize('openSessionOnMobile.failed', "Couldn't prepare the session for GitHub Mobile: {0}", getErrorMessage(error)));
				return;
			}
			if (!webUrl) {
				notificationService.info(localize('openSessionOnMobile.notOnGitHub', "This session isn't on GitHub yet. Try again after its next message."));
				return;
			}
		}
		const dialog = instantiationService.createInstance(ContinueOnPhoneDialog, { url: cloudSandboxTaskMobileUrl(webUrl) });
		try {
			await dialog.show();
		} finally {
			dialog.dispose();
		}
	}
});

// Keep the toolbar of the last response visible while it offers Web or Mobile.
registerPersistentChatResponseFooterCommand(OPEN_SESSION_ON_WEB_COMMAND_ID);
registerPersistentChatResponseFooterCommand(OPEN_SESSION_ON_MOBILE_COMMAND_ID);

const continueOnTitle = localize2('continueOn', "Continue on");
const LocalSessionItemContext = ContextKeyExpr.and(SessionProviderIdContext.isEqualTo(LOCAL_AGENT_HOST_PROVIDER_ID), LocalSessionsContext);
MenuRegistry.appendMenuItems([
	{
		id: Menus.SessionItemContextMenu,
		item: { submenu: Menus.SessionOpenOn, title: continueOnTitle, group: 'navigation', order: 2, when: ContextKeyExpr.and(OpenOnEnabledContext, ContextKeyExpr.or(SessionHasWebUrlContext, LocalSessionItemContext)) },
	},
	...SessionHeaderMenus.map((id): { id: MenuId; item: ISubmenuItem } => ({
		id,
		// Next to Open in Window.
		item: { submenu: Menus.SessionOpenOn, title: continueOnTitle, group: 'secondary/4_pin', order: 15, when: ContextKeyExpr.and(OpenOnEnabledContext, ContextKeyExpr.or(SessionHasWebUrlContext, LocalSessionItemContext), SessionIsCreatedContext) },
	})),
	{
		id: MenuId.AgentSessionsContext,
		// Like Rename, hidden for a multi-selection of the Agent Sessions list.
		item: { submenu: Menus.SessionOpenOn, title: continueOnTitle, group: 'navigation', order: 4, when: ContextKeyExpr.and(OpenOnEnabledContext, ChatContextKeys.hasMultipleAgentSessionsSelected.negate(), ContinuableChatSessionTypeContext) },
	},
	{
		id: MenuId.EditorTitle,
		item: {
			submenu: Menus.SessionOpenOn, title: continueOnTitle, group: '3_open', order: 5, when: ContextKeyExpr.and(OpenOnEnabledContext, ActiveEditorContext.isEqualTo(ChatEditorInput.EditorID), ContextKeyExpr.or(
				ResourceContextKey.Scheme.isEqualTo(CLOUD_SANDBOX_TASK_SCHEME),
				ContextKeyExpr.and(ContextKeyExpr.regex(ResourceContextKey.Scheme.key, LocalAgentHostSchemePattern), LocalSessionsContext),
			))
		},
	},
]);

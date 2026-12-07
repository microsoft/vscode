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
import { REMOTE_AGENT_HOST_SESSION_TYPE_PREFIX } from '../../../../../platform/agentHost/common/agentHostSessionType.js';
import { agentHostAuthorityPrefixPattern } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { AgentHostOpenOnWebAndMobileSettingId, IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { CLOUD_SANDBOX_ADDRESS_PREFIX, CLOUD_SANDBOX_TASK_SCHEME, cloudSandboxEnvironmentId, cloudSandboxTaskMobileUrl, cloudSandboxTaskResource, cloudSandboxTaskWebUrl, environmentSessionTaskWebUrl, getCloudSandboxTaskId, ICloudSandboxApiService } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { GitHubEnvironmentsAvailableContext, GitHubEnvironmentsEnabledSettingId, IMissionControlSharingService } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { TUNNEL_ADDRESS_PREFIX } from '../../../../../platform/agentHost/common/tunnelAgentHost.js';
import { ICommandAction } from '../../../../../platform/action/common/action.js';
import { Action2, IMenuItem, ISubmenuItem, MenuId, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyExpr, ContextKeyExpression } from '../../../../../platform/contextkey/common/contextkey.js';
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
import { registerPersistentChatResponseFooterCommand, registerPersistentChatResponseFooterSubmenu } from '../../../chat/browser/widget/chatResponseFooterActions.js';
import { ChatEditorInput } from '../../../chat/browser/widgetHosts/editor/chatEditorInput.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { isResponseVM } from '../../../chat/common/model/chatViewModel.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID, REMOTE_AGENT_HOST_PROVIDER_PREFIX } from '../../common/agentHostSessionsProvider.js';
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

/** The provider IDs and session schemes of the sessions of other computers' agent hosts, connected through addresses with the given prefix. */
function remoteAgentHostPatterns(addressPrefix: string): { readonly providerId: RegExp; readonly scheme: RegExp } {
	const authority = agentHostAuthorityPrefixPattern(addressPrefix);
	return {
		providerId: new RegExp(`^${REMOTE_AGENT_HOST_PROVIDER_PREFIX}${authority}`),
		scheme: new RegExp(`^${REMOTE_AGENT_HOST_SESSION_TYPE_PREFIX}${authority}`),
	};
}
/** Sessions of another computer shared as a GitHub environment, which the web and GitHub Mobile can open. Cloud tasks have their own provider. */
const EnvironmentPatterns = remoteAgentHostPatterns(CLOUD_SANDBOX_ADDRESS_PREFIX);
/** Sessions of another computer shared through a dev tunnel, which only the web can open. */
const TunnelPatterns = remoteAgentHostPatterns(TUNNEL_ADDRESS_PREFIX);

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
} | {
	/** A session of another computer's agent host, continued through the GitHub environment or dev tunnel it's shared through. */
	readonly kind: 'remote';
	/** The session's resource, such as `remote-tunnel__<tunnelId>-copilotcli:/<id>`. */
	readonly sessionResource: URI;
};

function fromCloudTask(resource: URI): IOpenOnTarget | undefined {
	const taskId = getCloudSandboxTaskId(resource);
	return taskId !== undefined ? { kind: 'cloud', sessionResource: cloudSandboxTaskResource(taskId), webUrl: cloudSandboxTaskWebUrl(taskId) } : undefined;
}

function fromLocalSession(resource: URI): IOpenOnTarget | undefined {
	return LocalAgentHostSchemePattern.test(resource.scheme) ? { kind: 'local', sessionResource: getAgentHostSessionResource(resource) } : undefined;
}

function fromRemoteSession(resource: URI): IOpenOnTarget | undefined {
	return EnvironmentPatterns.scheme.test(resource.scheme) || TunnelPatterns.scheme.test(resource.scheme) ? { kind: 'remote', sessionResource: getAgentHostSessionResource(resource) } : undefined;
}

function fromResource(resource: URI): IOpenOnTarget | undefined {
	return fromCloudTask(resource) ?? fromLocalSession(resource) ?? fromRemoteSession(resource);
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
		if (arg.providerId === LOCAL_AGENT_HOST_PROVIDER_ID) {
			return fromLocalSession(arg.resource);
		}
		return EnvironmentPatterns.providerId.test(arg.providerId) || TunnelPatterns.providerId.test(arg.providerId) ? { kind: 'remote', sessionResource: getAgentHostSessionResource(arg.resource) } : undefined;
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

/** The GitHub environment or dev tunnel through which this computer reaches the agent host at `address`, as an Agents web link names it. */
function getRemoteAgentHostWebLink(address: string | undefined): { readonly kind: 'env'; readonly environmentId: string } | { readonly kind: 'tunnel'; readonly tunnel: string } | undefined {
	const environmentId = address !== undefined ? cloudSandboxEnvironmentId(address) : undefined;
	if (environmentId) {
		return { kind: 'env', environmentId };
	}
	return address?.startsWith(TUNNEL_ADDRESS_PREFIX) ? { kind: 'tunnel', tunnel: address.slice(TUNNEL_ADDRESS_PREFIX.length) } : undefined;
}

/**
 * The Agents web link to a session of an agent host. A session of another computer is linked through the GitHub
 * environment or dev tunnel this computer reaches it through. A session of this computer is linked through this
 * computer's GitHub environment or, while this computer is shared through a dev tunnel instead, through that tunnel;
 * if it is shared neither way, this asks to share it as a GitHub environment.
 */
export async function getAgentHostSessionWebLink(accessor: ServicesAccessor, sessionResource: URI): Promise<AgentsWebLinkTarget | undefined> {
	const identity = accessor.get(IAgentHostConnectionsService).resolveSessionResourceIdentity(sessionResource);
	if (!identity) {
		return undefined;
	}
	const sessionId = AgentSession.id(identity.backendSession);
	if (identity.connectionAuthority !== AMBIENT_AGENT_HOST_AUTHORITY) {
		const host = getRemoteAgentHostWebLink(identity.connectionAddress);
		return host && { ...host, sessionId };
	}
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

/**
 * The GitHub page of the task of a session of an agent host, which GitHub Mobile opens. A session of another computer
 * is looked up in the GitHub environment it is shared as, and a session of this computer in this computer's GitHub
 * environment, after asking to share it as one if it isn't yet. Sessions of dev tunnels have no task. Tells the user
 * if the lookup fails or doesn't find the session.
 */
export async function getAgentHostSessionTaskWebUrl(accessor: ServicesAccessor, sessionResource: URI): Promise<URI | undefined> {
	const apiService = accessor.get(ICloudSandboxApiService);
	const notificationService = accessor.get(INotificationService);
	const identity = accessor.get(IAgentHostConnectionsService).resolveSessionResourceIdentity(sessionResource);
	const getSharedEnvironment = sharedEnvironmentResolver(accessor);
	let environment: { readonly environmentId: string; readonly justShared: boolean } | undefined;
	if (identity?.connectionAuthority === AMBIENT_AGENT_HOST_AUTHORITY) {
		environment = await getSharedEnvironment();
	} else {
		// GitHub Mobile opens the sessions of GitHub environments, not those of dev tunnels.
		const host = getRemoteAgentHostWebLink(identity?.connectionAddress);
		environment = host?.kind === 'env' ? { environmentId: host.environmentId, justShared: false } : undefined;
	}
	if (!identity || !environment) {
		return undefined;
	}
	try {
		// A session reaches GitHub shortly after this computer is shared.
		for (let attempt = environment.justShared ? 5 : 1; attempt > 0; attempt--) {
			const task = await apiService.findEnvironmentSessionTask(environment.environmentId, identity.backendSession.toString(), CancellationToken.None);
			if (task) {
				return environmentSessionTaskWebUrl(task);
			}
			if (attempt > 1) {
				await timeout(2000);
			}
		}
	} catch (error) {
		notificationService.error(localize('openSessionOnMobile.failed', "Couldn't prepare the session for GitHub Mobile: {0}", getErrorMessage(error)));
		return undefined;
	}
	notificationService.info(localize('openSessionOnMobile.notOnGitHub', "This session isn't on GitHub yet. Try again after its next message."));
	return undefined;
}

// The sessions list disables single-session actions for a multi-selection; its key is set only for its rows.
const singleSessionPrecondition = SessionItemIsMultiSelectionContext.negate();

/**
 * A cloud task, a session of another computer shared as a GitHub environment or, while this computer can be shared, a
 * session of its agent host: the Agent Sessions list's item, or a chat's session.
 */
const ContinuableChatSessionTypeContext = ContextKeyExpr.or(
	ChatContextKeys.agentSessionType.isEqualTo(CLOUD_SANDBOX_TASK_SCHEME),
	ContextKeyExpr.and(ContextKeyExpr.regex(ChatContextKeys.agentSessionType.key, LocalAgentHostSchemePattern), LocalSessionsContext),
	ContextKeyExpr.regex(ChatContextKeys.agentSessionType.key, EnvironmentPatterns.scheme),
);
/** A session of another computer shared through a dev tunnel: the Agent Sessions list's item, or a chat's session. */
const TunnelChatSessionTypeContext = ContextKeyExpr.regex(ChatContextKeys.agentSessionType.key, TunnelPatterns.scheme);
/** The last complete response with a toolbar, also when scheduled or pending messages follow it. */
const LastResponseContext = ContextKeyExpr.and(OpenOnEnabledContext, ChatContextKeys.isResponse, ContextKeyExpr.in(ChatContextKeys.itemId.key, ChatContextKeys.lastCompleteResponseId.key));

registerAction2(class OpenSessionOnWebAction extends Action2 {
	constructor() {
		super({
			id: OPEN_SESSION_ON_WEB_COMMAND_ID,
			title: localize2('openSessionOnWeb', "Web"),
			// When it's the only way to continue, a response's toolbar shows it as a button in place of the Continue on dropdown, with the tooltip as its hover and ARIA label.
			icon: Codicon.share,
			tooltip: localize2('openSessionOnWeb.tooltip', "Continue on Web"),
			precondition: singleSessionPrecondition,
			menu: [{
				id: Menus.SessionOpenOn,
				group: 'navigation',
				order: 1,
				// The web app already shows the session.
				when: IsWebContext.negate(),
			}, {
				id: Menus.ChatResponseOpenOn,
				group: 'navigation',
				order: 1,
				when: ContextKeyExpr.and(IsWebContext.negate(), ContextKeyExpr.or(ContinuableChatSessionTypeContext, TunnelChatSessionTypeContext)),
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
			: await getAgentHostSessionWebLink(accessor, target.sessionResource);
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
			icon: Codicon.share,
			tooltip: localize2('openSessionOnMobile.tooltip', "Continue on Mobile"),
			precondition: singleSessionPrecondition,
			menu: [{
				id: Menus.SessionOpenOn,
				group: 'navigation',
				order: 2,
				// A phone continues the session where it is.
				when: IsPhoneLayoutContext.negate(),
			}, {
				id: Menus.ChatResponseOpenOn,
				group: 'navigation',
				order: 2,
				when: ContextKeyExpr.and(IsPhoneLayoutContext.negate(), ContinuableChatSessionTypeContext),
			}],
		});
	}

	override async run(accessor: ServicesAccessor, arg?: unknown): Promise<void> {
		const target = resolveTarget(accessor, arg);
		if (!target) {
			return;
		}
		const instantiationService = accessor.get(IInstantiationService);
		const webUrl = target.kind === 'cloud' ? target.webUrl : await getAgentHostSessionTaskWebUrl(accessor, target.sessionResource);
		if (!webUrl) {
			return;
		}
		const dialog = instantiationService.createInstance(ContinueOnPhoneDialog, { url: cloudSandboxTaskMobileUrl(webUrl) });
		try {
			await dialog.show();
		} finally {
			dialog.dispose();
		}
	}
});

const continueOnTitle = localize2('continueOn', "Continue on");

// After the thumbs. The toolbar shows a single way to continue as a button instead of a dropdown.
MenuRegistry.appendMenuItem(MenuId.ChatMessageFooter, {
	submenu: Menus.ChatResponseOpenOn,
	title: continueOnTitle,
	icon: Codicon.share,
	group: 'navigation',
	order: 5,
	when: ContextKeyExpr.and(LastResponseContext, ContextKeyExpr.or(ContinuableChatSessionTypeContext, ContextKeyExpr.and(IsWebContext.negate(), TunnelChatSessionTypeContext))),
});

// Keep the toolbar of the last response visible while it offers Web or Mobile.
registerPersistentChatResponseFooterSubmenu(Menus.ChatResponseOpenOn);
registerPersistentChatResponseFooterCommand(OPEN_SESSION_ON_WEB_COMMAND_ID);
registerPersistentChatResponseFooterCommand(OPEN_SESSION_ON_MOBILE_COMMAND_ID);

/** Sessions of dev tunnels continue only on the web, so their menus offer that directly instead of a submenu. */
const continueOnWebCommand: ICommandAction = { id: OPEN_SESSION_ON_WEB_COMMAND_ID, title: localize2('continueOnWeb', "Continue on Web"), precondition: singleSessionPrecondition };

/**
 * Continue on in the menu `id`, where `when` holds: a submenu for the sessions that `sessions` matches, and Web for
 * the sessions of dev tunnels that `tunnelSessions` matches.
 */
function continueOnMenuItems(id: MenuId, group: string, order: number, when: ContextKeyExpression | undefined, sessions: ContextKeyExpression | undefined, tunnelSessions: ContextKeyExpression): { id: MenuId; item: IMenuItem | ISubmenuItem }[] {
	return [
		{ id, item: { submenu: Menus.SessionOpenOn, title: continueOnTitle, group, order, when: ContextKeyExpr.and(OpenOnEnabledContext, when, sessions) } },
		// The web app already shows the session.
		{ id, item: { command: continueOnWebCommand, group, order, when: ContextKeyExpr.and(OpenOnEnabledContext, when, IsWebContext.negate(), tunnelSessions) } },
	];
}

const SessionItemContext = ContextKeyExpr.or(
	SessionHasWebUrlContext,
	ContextKeyExpr.and(SessionProviderIdContext.isEqualTo(LOCAL_AGENT_HOST_PROVIDER_ID), LocalSessionsContext),
	ContextKeyExpr.regex(SessionProviderIdContext.key, EnvironmentPatterns.providerId),
);
const TunnelSessionItemContext = ContextKeyExpr.regex(SessionProviderIdContext.key, TunnelPatterns.providerId);
MenuRegistry.appendMenuItems([
	...continueOnMenuItems(Menus.SessionItemContextMenu, 'navigation', 2, undefined, SessionItemContext, TunnelSessionItemContext),
	// Next to Open in Window.
	...SessionHeaderMenus.flatMap(id => continueOnMenuItems(id, 'secondary/4_pin', 15, SessionIsCreatedContext, SessionItemContext, TunnelSessionItemContext)),
	// Like Rename, hidden for a multi-selection of the Agent Sessions list.
	...continueOnMenuItems(MenuId.AgentSessionsContext, 'navigation', 4, ChatContextKeys.hasMultipleAgentSessionsSelected.negate(), ContinuableChatSessionTypeContext, TunnelChatSessionTypeContext),
	...continueOnMenuItems(MenuId.EditorTitle, '3_open', 5, ActiveEditorContext.isEqualTo(ChatEditorInput.EditorID), ContextKeyExpr.or(
		ResourceContextKey.Scheme.isEqualTo(CLOUD_SANDBOX_TASK_SCHEME),
		ContextKeyExpr.and(ContextKeyExpr.regex(ResourceContextKey.Scheme.key, LocalAgentHostSchemePattern), LocalSessionsContext),
		ContextKeyExpr.regex(ResourceContextKey.Scheme.key, EnvironmentPatterns.scheme),
	), ContextKeyExpr.regex(ResourceContextKey.Scheme.key, TunnelPatterns.scheme)),
]);

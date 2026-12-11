/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { equals } from '../../../../../base/common/arrays.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { timeout } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { getErrorMessage, isCancellationError } from '../../../../../base/common/errors.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { autorun, IReader, observableSignalFromEvent } from '../../../../../base/common/observable.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../nls.js';
import { AMBIENT_AGENT_HOST_AUTHORITY, IAgentHostConnectionsService, LOCAL_AGENT_HOST_SCHEME_PREFIX } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { AgentSession } from '../../../../../platform/agentHost/common/agent.js';
import { getAgentHostSessionResource } from '../../../../../platform/agentHost/common/agentHostSessionIdentity.js';
import { findRemoteAgentHostSessionTypeAuthority, isRemoteAgentHostSessionType, REMOTE_AGENT_HOST_SESSION_TYPE_PREFIX } from '../../../../../platform/agentHost/common/agentHostSessionType.js';
import { agentHostAuthority, agentHostAuthorityPrefixPattern } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { AgentHostOpenOnWebAndMobileSettingId, IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { CLOUD_SANDBOX_ADDRESS_PREFIX, CLOUD_SANDBOX_TASK_SCHEME, cloudSandboxEnvironmentId, cloudSandboxTaskMobileUrl, cloudSandboxTaskResource, cloudSandboxTaskWebUrl, environmentSessionTaskWebUrl, getCloudSandboxTaskId, ICloudSandboxApiService } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { GitHubEnvironmentsAvailableContext, GitHubEnvironmentsEnabledSettingId, IMissionControlSharingService, IRemoteGitHubEnvironmentSharingService } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { TUNNEL_ADDRESS_PREFIX } from '../../../../../platform/agentHost/common/tunnelAgentHost.js';
import { ICommandAction } from '../../../../../platform/action/common/action.js';
import { Action2, IMenuItem, ISubmenuItem, MenuId, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyExpr, ContextKeyExpression, IContextKeyService, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { IsWebContext } from '../../../../../platform/contextkey/common/contextkeys.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IRemoteTunnelService } from '../../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { ActiveEditorContext, IsPhoneLayoutContext, RemoteNameContext, ResourceContextKey } from '../../../../common/contextkeys.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { isMarshalledAgentSessionContext } from '../../../chat/browser/agentSessions/agentSessionsModel.js';
import { ContinueOnPhoneDialog } from '../../../chat/browser/continueOnPhone/continueOnPhoneDialog.js';
import { registerPersistentChatResponseFooterCommand } from '../../../chat/browser/widget/chatResponseFooterActions.js';
import { ChatEditorInput } from '../../../chat/browser/widgetHosts/editor/chatEditorInput.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { IChatSessionsService } from '../../../chat/common/chatSessionsService.js';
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
/** Sessions of another computer shared through a dev tunnel, which the web can open. */
const TunnelPatterns = remoteAgentHostPatterns(TUNNEL_ADDRESS_PREFIX);

/** The provider IDs of the sessions of remotes, such as SSH, WSL, dev tunnel or Dev Container remotes, that are or can be shared as GitHub environments. */
const ContinuableRemoteProviderIdsContext = new RawContextKey<string[]>('sessions.continuableRemoteProviderIds', [], { type: 'array', description: localize('continuableRemoteProviderIds', "The provider IDs of the sessions of remotes that are or can be shared as GitHub environments.") });
/** The session types of the sessions of remotes that are or can be shared as GitHub environments. */
const ContinuableRemoteSessionTypesContext = new RawContextKey<string[]>('sessions.continuableRemoteSessionTypes', [], { type: 'array', description: localize('continuableRemoteSessionTypes', "The session types of the sessions of remotes that are or can be shared as GitHub environments.") });

/**
 * Tracks the remotes whose sessions can continue through a GitHub environment, in windows that support GitHub
 * environments.
 */
export class ContinuableRemotesContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessions.continuableRemotes';

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IProductService productService: IProductService,
	) {
		super();
		// Server-web does not ship the GitHub authentication browser bundle that GitHub environments need (#344852).
		// The tracker is not created there, because creating the sharing service it depends on looks up GitHub sessions.
		const isServerWeb = isWeb && productService.embedderIdentifier === 'server-distro';
		if (!isServerWeb) {
			this._register(instantiationService.createInstance(ContinuableRemotesTracker));
		}
	}
}

/**
 * Tracks the remotes whose sessions can continue through a GitHub environment: those shared as one, also while
 * disconnected, and those this window can share as one.
 */
class ContinuableRemotesTracker extends Disposable {

	constructor(
		@IAgentHostConnectionsService connectionsService: IAgentHostConnectionsService,
		@IChatSessionsService chatSessionsService: IChatSessionsService,
		@IRemoteGitHubEnvironmentSharingService sharingService: IRemoteGitHubEnvironmentSharingService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		const providerIdsKey = ContinuableRemoteProviderIdsContext.bindTo(contextKeyService);
		const sessionTypesKey = ContinuableRemoteSessionTypesContext.bindTo(contextKeyService);
		const connectionsChanged = observableSignalFromEvent(this, connectionsService.onDidChangeConnections);
		const availabilityChanged = observableSignalFromEvent(this, chatSessionsService.onDidChangeAvailability);
		let lastProviderIds: string[] | undefined;
		let lastSessionTypes: string[] | undefined;
		this._register(autorun(reader => {
			connectionsChanged.read(reader);
			availabilityChanged.read(reader);
			const remotes = connectionsService.connections.filter(connection => !connection.isAmbient);
			// Remotes shared as GitHub environments stay continuable while they are not connected.
			const authorities = getContinuableRemoteAuthorities(sharingService, reader);
			const providerIds = [...authorities].map(authority => `${REMOTE_AGENT_HOST_PROVIDER_PREFIX}${authority}`).sort();
			const knownAuthorities = [...authorities, ...remotes.map(remote => remote.authority)];
			const sessionTypes = chatSessionsService.getAllChatSessionContributions()
				.map(contribution => contribution.type)
				.filter(type => {
					const authority = findRemoteAgentHostSessionTypeAuthority(type, knownAuthorities);
					return authority !== undefined && authorities.has(authority);
				})
				.sort();
			// Context keys report every array as a change, so only set them when their contents change.
			if (!lastProviderIds || !equals(lastProviderIds, providerIds)) {
				lastProviderIds = providerIds;
				providerIdsKey.set(providerIds);
			}
			if (!lastSessionTypes || !equals(lastSessionTypes, sessionTypes)) {
				lastSessionTypes = sessionTypes;
				sessionTypesKey.set(sessionTypes);
			}
		}));
	}
}

function getContinuableRemoteAuthorities(sharingService: IRemoteGitHubEnvironmentSharingService, reader: IReader): Set<string> {
	const shares = sharingService.shares.read(reader);
	const addresses = new Set<string>();
	for (const [address, share] of shares) {
		if (share.state === 'enabled' && share.environmentId !== undefined) {
			addresses.add(address);
		}
	}
	for (const address of sharingService.shareable.read(reader)) {
		// Another GitHub account or the remote itself shared it.
		if (shares.get(address)?.state !== 'unavailable') {
			addresses.add(address);
		}
	}
	return new Set([...addresses].map(agentHostAuthority));
}

registerWorkbenchContribution2(ContinuableRemotesContribution.ID, ContinuableRemotesContribution, WorkbenchPhase.AfterRestored);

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
	/** A session of another computer's agent host, continued through the GitHub environment it's shared as or the dev tunnel it's connected through. */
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
	return isRemoteAgentHostSessionType(resource.scheme) ? { kind: 'remote', sessionResource: getAgentHostSessionResource(resource) } : undefined;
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
		return arg.providerId.startsWith(REMOTE_AGENT_HOST_PROVIDER_PREFIX) ? { kind: 'remote', sessionResource: getAgentHostSessionResource(arg.resource) } : undefined;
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

/** A GitHub environment through which a session continues. `justShared` tells whether its sessions may not have reached GitHub yet. */
interface IContinueOnEnvironment {
	readonly environmentId: string;
	readonly justShared: boolean;
}

/** Returns what gets the GitHub environment of this computer, after asking to share it as one if it isn't yet, or `undefined` if it isn't shared. */
function sharedEnvironmentResolver(accessor: ServicesAccessor): () => Promise<IContinueOnEnvironment | undefined> {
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
 * Returns what gets the GitHub environment of the remote agent host at an address: the GitHub environment it is, or the
 * one it is shared as, after asking to share it as one if it isn't yet. Resolves to `undefined` if it isn't shared.
 */
function remoteEnvironmentResolver(accessor: ServicesAccessor): (address: string) => Promise<IContinueOnEnvironment | undefined> {
	const sharingService = accessor.get(IRemoteGitHubEnvironmentSharingService);
	const connectionsService = accessor.get(IAgentHostConnectionsService);
	const dialogService = accessor.get(IDialogService);
	const notificationService = accessor.get(INotificationService);
	return async address => {
		const environmentId = cloudSandboxEnvironmentId(address);
		if (environmentId) {
			return { environmentId, justShared: false };
		}
		const share = sharingService.shares.get().get(address);
		if (share?.state === 'enabled' && share.environmentId !== undefined) {
			return { environmentId: share.environmentId, justShared: false };
		}
		// Another GitHub account or the remote itself shared it, or this window can't share it now.
		if (share?.state === 'unavailable' || !sharingService.shareable.get().has(address)) {
			return undefined;
		}
		// The user already chose to share a remote that is still connecting or failed to.
		if (!share) {
			const name = connectionsService.connections.find(connection => connection.address === address)?.name ?? address;
			const { confirmed } = await dialogService.confirm({
				message: localize('continueOn.shareRemote', "Share '{0}' as a GitHub environment?", name),
				detail: localize('continueOn.shareRemote.detail', "Connect from VS Code, the browser-based Agents window, or supported Copilot clients. Make this remote discoverable through your GitHub account."),
				primaryButton: localize({ key: 'continueOn.shareRemote.share', comment: ['&& denotes a mnemonic'] }, "&&Share"),
			});
			if (!confirmed) {
				return undefined;
			}
		}
		try {
			await sharingService.setShared(address, true);
		} catch (error) {
			if (!isCancellationError(error)) {
				notificationService.error(error);
			}
			return undefined;
		}
		const shared = sharingService.shares.get().get(address);
		return shared?.state === 'enabled' && shared.environmentId !== undefined ? { environmentId: shared.environmentId, justShared: true } : undefined;
	};
}

/**
 * The Agents web link to a session of an agent host. A session of another computer is linked through the dev tunnel
 * this computer reaches it through, or through the GitHub environment it is or is shared as, after asking to share it
 * as one if it isn't yet. A session of this computer is linked through this computer's GitHub environment or, while
 * this computer is shared through a dev tunnel instead, through that tunnel; if it is shared neither way, this asks to
 * share it as a GitHub environment.
 */
export async function getAgentHostSessionWebLink(accessor: ServicesAccessor, sessionResource: URI): Promise<AgentsWebLinkTarget | undefined> {
	const identity = accessor.get(IAgentHostConnectionsService).resolveSessionResourceIdentity(sessionResource);
	if (!identity) {
		return undefined;
	}
	const sessionId = AgentSession.id(identity.backendSession);
	if (identity.connectionAuthority !== AMBIENT_AGENT_HOST_AUTHORITY) {
		const address = identity.connectionAddress;
		if (address?.startsWith(TUNNEL_ADDRESS_PREFIX)) {
			return { kind: 'tunnel', tunnel: address.slice(TUNNEL_ADDRESS_PREFIX.length), sessionId };
		}
		const environment = address !== undefined ? await remoteEnvironmentResolver(accessor)(address) : undefined;
		return environment && { kind: 'env', environmentId: environment.environmentId, sessionId };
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
 * is looked up in the GitHub environment it is or is shared as, and a session of this computer in this computer's
 * GitHub environment, after asking to share either as one if it isn't yet. Tells the user if the lookup fails or
 * doesn't find the session.
 */
export async function getAgentHostSessionTaskWebUrl(accessor: ServicesAccessor, sessionResource: URI): Promise<URI | undefined> {
	const apiService = accessor.get(ICloudSandboxApiService);
	const notificationService = accessor.get(INotificationService);
	const identity = accessor.get(IAgentHostConnectionsService).resolveSessionResourceIdentity(sessionResource);
	if (!identity) {
		return undefined;
	}
	const address = identity.connectionAddress;
	const environment = identity.connectionAuthority === AMBIENT_AGENT_HOST_AUTHORITY
		? await sharedEnvironmentResolver(accessor)()
		: address !== undefined ? await remoteEnvironmentResolver(accessor)(address) : undefined;
	if (!environment) {
		return undefined;
	}
	try {
		// A session reaches GitHub shortly after its computer is shared.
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
 * A cloud task, a session of another computer that is, is shared as, or can be shared as a GitHub environment or,
 * while this computer can be shared, a session of its agent host: the Agent Sessions list's item, or a chat's session.
 */
const ContinuableChatSessionTypeContext = ContextKeyExpr.or(
	ChatContextKeys.agentSessionType.isEqualTo(CLOUD_SANDBOX_TASK_SCHEME),
	ContextKeyExpr.and(ContextKeyExpr.regex(ChatContextKeys.agentSessionType.key, LocalAgentHostSchemePattern), LocalSessionsContext),
	ContextKeyExpr.regex(ChatContextKeys.agentSessionType.key, EnvironmentPatterns.scheme),
	ContextKeyExpr.in(ChatContextKeys.agentSessionType.key, ContinuableRemoteSessionTypesContext.key),
);
/** A session of another computer connected through a dev tunnel that can't continue through a GitHub environment: the Agent Sessions list's item, or a chat's session. */
const TunnelChatSessionTypeContext = ContextKeyExpr.and(
	ContextKeyExpr.regex(ChatContextKeys.agentSessionType.key, TunnelPatterns.scheme),
	ContextKeyExpr.notIn(ChatContextKeys.agentSessionType.key, ContinuableRemoteSessionTypesContext.key),
);
/** The last complete response with a toolbar, also when scheduled or pending messages follow it. */
const LastResponseContext = ContextKeyExpr.and(OpenOnEnabledContext, ChatContextKeys.isResponse, ContextKeyExpr.in(ChatContextKeys.itemId.key, ChatContextKeys.lastCompleteResponseId.key));

registerAction2(class OpenSessionOnWebAction extends Action2 {
	constructor() {
		super({
			id: OPEN_SESSION_ON_WEB_COMMAND_ID,
			title: localize2('openSessionOnWeb', "Web"),
			precondition: singleSessionPrecondition,
			menu: {
				id: Menus.SessionOpenOn,
				group: 'navigation',
				order: 1,
				// The web app already shows the session.
				when: IsWebContext.negate(),
			},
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
			precondition: singleSessionPrecondition,
			menu: {
				id: Menus.SessionOpenOn,
				group: 'navigation',
				order: 2,
				// A phone continues the session where it is.
				when: IsPhoneLayoutContext.negate(),
			},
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
/** Sessions of dev tunnels that can't continue through a GitHub environment continue only on the web, so their menus offer that directly instead of a submenu. */
const continueOnWebCommand: ICommandAction = { id: OPEN_SESSION_ON_WEB_COMMAND_ID, title: localize2('continueOnWeb', "Continue on Web"), precondition: singleSessionPrecondition };
const continueOnMobileCommand: ICommandAction = { id: OPEN_SESSION_ON_MOBILE_COMMAND_ID, title: localize2('continueOnMobile', "Continue on Mobile"), precondition: singleSessionPrecondition };

// In the Share menu of the last response's toolbar, after Copy. A single action shows as its own button, with its icon.
MenuRegistry.appendMenuItems([{
	id: MenuId.ChatMessageFooterShare,
	item: {
		command: { ...continueOnWebCommand, icon: Codicon.globe },
		group: '2_continueOn',
		order: 1,
		when: ContextKeyExpr.and(IsWebContext.negate(), LastResponseContext, ContextKeyExpr.or(ContinuableChatSessionTypeContext, TunnelChatSessionTypeContext)),
	},
}, {
	id: MenuId.ChatMessageFooterShare,
	item: {
		command: { ...continueOnMobileCommand, icon: Codicon.deviceMobile },
		group: '2_continueOn',
		order: 2,
		when: ContextKeyExpr.and(IsPhoneLayoutContext.negate(), LastResponseContext, ContinuableChatSessionTypeContext),
	},
}]);

// Keep the toolbar of the last response visible while it offers Web or Mobile.
registerPersistentChatResponseFooterCommand(OPEN_SESSION_ON_WEB_COMMAND_ID);
registerPersistentChatResponseFooterCommand(OPEN_SESSION_ON_MOBILE_COMMAND_ID);

/**
 * Continue on in the menu `id`, where `when` holds: a submenu for the sessions that `sessions` matches, and Web for
 * the sessions of dev tunnels that `tunnelSessions` matches.
 */
function continueOnMenuItems(id: MenuId, group: string, order: number, when: ContextKeyExpression | undefined, sessions: ContextKeyExpression | undefined, tunnelSessions: ContextKeyExpression | undefined): { id: MenuId; item: IMenuItem | ISubmenuItem }[] {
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
	ContextKeyExpr.in(SessionProviderIdContext.key, ContinuableRemoteProviderIdsContext.key),
);
const TunnelSessionItemContext = ContextKeyExpr.and(
	ContextKeyExpr.regex(SessionProviderIdContext.key, TunnelPatterns.providerId),
	ContextKeyExpr.notIn(SessionProviderIdContext.key, ContinuableRemoteProviderIdsContext.key),
);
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
		ContextKeyExpr.in(ResourceContextKey.Scheme.key, ContinuableRemoteSessionTypesContext.key),
	), ContextKeyExpr.and(
		ContextKeyExpr.regex(ResourceContextKey.Scheme.key, TunnelPatterns.scheme),
		ContextKeyExpr.notIn(ResourceContextKey.Scheme.key, ContinuableRemoteSessionTypesContext.key),
	)),
]);

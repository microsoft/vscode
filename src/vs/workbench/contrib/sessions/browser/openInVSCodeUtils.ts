/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getEntryAddress, IRemoteAgentHostEntry, IRemoteAgentHostService, RemoteAgentHostEntryType } from '../../../../platform/agentHost/common/remoteAgentHostService.js';
import { resolveRemoteAgentHostEntryAuthority, sshAuthorityString } from '../../../../platform/agentHost/common/remoteAgentHostAuthority.js';
import { IRemoteAgentHostLocationPreferenceService } from '../../../../platform/agentHost/common/remoteAgentHostLocationPreference.js';
import { computeSSHConnectionKey, ISSHRemoteAgentHostService } from '../../../../platform/agentHost/common/sshRemoteAgentHost.js';
import { ITunnelAgentHostService } from '../../../../platform/agentHost/common/tunnelAgentHost.js';
import { AMBIENT_AGENT_HOST_AUTHORITY, IAgentHostConnectionsService } from '../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { toLocalAgentHostSessionType } from '../../../../platform/agentHost/common/agentHostSessionType.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ISessionsProvidersService } from './sessionsProvidersService.js';
import { isAgentHostProvider, LOCAL_AGENT_HOST_PROVIDER_ID, REMOTE_AGENT_HOST_PROVIDER_PREFIX } from '../common/agentHostSessionsProvider.js';
import { URI } from '../../../../base/common/uri.js';
import { AGENT_HOST_SCHEME, fromAgentHostUri, LOCAL_AGENT_HOST_AUTHORITY } from '../../../../platform/agentHost/common/agentHostUri.js';
import { Schemas } from '../../../../base/common/network.js';
import { ISessionsProvider } from '../common/sessionsProvider.js';
import { findDevContainerSample } from '../../../../platform/agentHost/common/devContainerSamples.js';
import { localize } from '../../../../nls.js';
import { IGitHubEnvironmentDevTunnelService } from '../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { canRequestAgentHostDevTunnelSignIn, getAgentHostDevTunnelErrorReason } from '../../../../platform/agentHost/common/meta/agentHostDevTunnelMeta.js';
import { ProtocolError } from '../../../../platform/agentHost/common/state/sessionProtocol.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IChatWidgetService } from '../../chat/browser/chat.js';
import { ChatContextKeys } from '../../chat/common/actions/chatContextKeys.js';
import { SessionType } from '../../chat/common/chatSessionsService.js';
import { HasEditorLayoutContext } from '../../../services/windowStack/common/windowStack.js';

export { resolveRemoteAgentHostEntryAuthority, sshAuthorityString };

export const SwitchToEditorLayoutContext = ContextKeyExpr.and(ChatContextKeys.enabled, HasEditorLayoutContext);

/** Return the chat resource only if it can be revealed without leaving a draft behind. */
export function getChatForEditorLayout(accessor: ServicesAccessor, resource: URI | undefined): URI | undefined {
	if (!resource || (resource.scheme !== SessionType.CopilotCLI && resource.scheme !== SessionType.AgentHostCopilot) || !accessor.get(IContextKeyService).contextMatchesRules(ChatContextKeys.enabled)) {
		return undefined;
	}
	const widget = accessor.get(IChatWidgetService).getWidgetBySessionResource(resource);
	return widget?.scopedContextKeyService.contextMatchesRules(ChatContextKeys.inputHasSendableContent) ? undefined : resource;
}

export interface IDevContainerSourceWorkspace {
	readonly folderUri: URI;
	readonly providerId: string;
}

export function resolveDevContainerSourceWorkspace(provider: ISessionsProvider | undefined): IDevContainerSourceWorkspace | undefined {
	const folderUri = provider && isAgentHostProvider(provider) ? provider.devContainerSourceWorkspace : undefined;
	if (!folderUri) {
		return undefined;
	}
	if (folderUri.scheme === Schemas.file || findDevContainerSample(folderUri)) {
		return { folderUri, providerId: LOCAL_AGENT_HOST_PROVIDER_ID };
	}
	if (folderUri.scheme === AGENT_HOST_SCHEME) {
		return { folderUri, providerId: `${REMOTE_AGENT_HOST_PROVIDER_PREFIX}${folderUri.authority}` };
	}
	return undefined;
}

/**
 * Resolves the VS Code remote authority for the given session provider,
 * e.g. `ssh-remote+myhost` or `tunnel+myTunnel`.
 *
 * Returns `undefined` for local or WebSocket-only providers where no
 * VS Code remote extension can handle the connection.
 */
export function resolveRemoteAuthority(
	providerId: string,
	sessionsProvidersService: ISessionsProvidersService,
	remoteAgentHostService: IRemoteAgentHostService,
): string | undefined {
	const entry = getRemoteAgentHostEntry(providerId, sessionsProvidersService, remoteAgentHostService);
	return entry && resolveRemoteAgentHostEntryAuthority(entry);
}

function getRemoteAgentHostEntry(
	providerId: string,
	sessionsProvidersService: ISessionsProvidersService,
	remoteAgentHostService: IRemoteAgentHostService,
): IRemoteAgentHostEntry | undefined {
	const provider = sessionsProvidersService.getProvider(providerId);
	if (!provider || !isAgentHostProvider(provider) || !provider.remoteAddress) {
		return undefined;
	}
	return remoteAgentHostService.getEntryByAddress(provider.remoteAddress);
}

/** Resolves an Agent Host folder for the Editor window, or returns undefined when no remote resolver supports it. */
export function resolveRemoteFolderUri(
	folderUri: URI,
	providerId: string,
	sessionsProvidersService: ISessionsProvidersService,
	remoteAgentHostService: IRemoteAgentHostService,
): URI | undefined {
	if (findDevContainerSample(folderUri)) {
		throw new Error(localize('devContainerSample.notPrepared', "Send the first prompt to prepare this Dev Container sample before opening it in the editor."));
	}
	if (folderUri.scheme !== AGENT_HOST_SCHEME) {
		return folderUri;
	}

	const remoteAuthority = resolveRemoteAuthority(providerId, sessionsProvidersService, remoteAgentHostService);
	if (!remoteAuthority) {
		// Remote Agent Host filesystem connections belong to the originating window.
		return folderUri.authority === LOCAL_AGENT_HOST_AUTHORITY ? folderUri : undefined;
	}

	// eslint-disable-next-line local/code-agent-host-uri-mapping -- opens a wrapped host folder through the target window's remote authority
	return fromAgentHostUri(folderUri).with({ authority: remoteAuthority, scheme: Schemas.vscodeRemote });
}

/** Why the editor window cannot open a session from the connected remote agent host. */
export type EditorWindowSessionUnsupportedReason = 'unsupported' | 'differentAgentHost';

/** Editor-owned endpoints are shared only when the editor window follows the same stored SSH preference. */
export function getEditorWindowSessionUnsupportedReason(
	entry: IRemoteAgentHostEntry | undefined,
	tunnelAgentHostService: ITunnelAgentHostService,
	sshRemoteAgentHostService: ISSHRemoteAgentHostService,
	locationPreferenceService: IRemoteAgentHostLocationPreferenceService,
): EditorWindowSessionUnsupportedReason | undefined {
	switch (entry?.connection.type) {
		case RemoteAgentHostEntryType.Tunnel:
			// Tunnel editor windows are named by label, so they cannot look up the stored preference and always use a standalone host.
			return tunnelAgentHostService.getSelectedServerType(getEntryAddress(entry)) === 'editor' ? 'differentAgentHost' : undefined;
		case RemoteAgentHostEntryType.SSH: {
			const address = getEntryAddress(entry);
			const hostKey = computeSSHConnectionKey({ sshConfigHost: entry.connection.sshConfigHost, username: entry.connection.user, host: entry.connection.hostName, port: entry.connection.port });
			return sshRemoteAgentHostService.connections.find(connection => connection.localAddress === address)?.serverType === 'editor'
				&& locationPreferenceService.getPreference(hostKey) !== 'editor' ? 'differentAgentHost' : undefined;
		}
		case RemoteAgentHostEntryType.WSL:
		case RemoteAgentHostEntryType.DevContainer:
			return undefined;
		default:
			return 'unsupported';
	}
}

/**
 * Names a session or chat as the editor window that opens its folder does, or returns why that window cannot open it.
 * Supported remote editor windows reach the shared host as their own agent host, using local session schemes.
 */
export function getEditorWindowSessionResource(
	resource: URI,
	providerId: string,
	sessionsProvidersService: ISessionsProvidersService,
	remoteAgentHostService: IRemoteAgentHostService,
	agentHostConnectionsService: IAgentHostConnectionsService,
	tunnelAgentHostService: ITunnelAgentHostService,
	sshRemoteAgentHostService: ISSHRemoteAgentHostService,
	locationPreferenceService: IRemoteAgentHostLocationPreferenceService,
): URI | EditorWindowSessionUnsupportedReason {
	const connectionAuthority = agentHostConnectionsService.resolveSessionResourceIdentity(resource)?.connectionAuthority;
	if (!connectionAuthority || connectionAuthority === AMBIENT_AGENT_HOST_AUTHORITY) {
		return resource;
	}
	const sessionType = toLocalAgentHostSessionType(resource.scheme, connectionAuthority);
	if (!sessionType) {
		return 'unsupported';
	}
	const entry = getRemoteAgentHostEntry(providerId, sessionsProvidersService, remoteAgentHostService);
	const reason = getEditorWindowSessionUnsupportedReason(entry, tunnelAgentHostService, sshRemoteAgentHostService, locationPreferenceService);
	if (reason) {
		return reason;
	}
	return resource.with({ scheme: sessionType });
}

/** Explains why the editor window opened for a session's folder does not open the session as well. */
export function notifyEditorWindowSessionUnsupported(notificationService: INotificationService, reason: EditorWindowSessionUnsupportedReason): void {
	notificationService.info(reason === 'differentAgentHost'
		? localize('openInVSCode.differentAgentHostSessionUnsupported', "The session's folder was opened in a new editor window, but the session can't be opened there. This window is connected to a different agent host on the remote machine than the one its editor windows use.")
		: localize('openInVSCode.sessionUnsupported', "The session's folder was opened in a new editor window, but editor windows can't open sessions from this kind of remote."));
}

export interface IGitHubEnvironmentTunnelAuthorityServices {
	readonly sessionsProvidersService: ISessionsProvidersService;
	readonly devTunnelService: IGitHubEnvironmentDevTunnelService;
	readonly dialogService: IDialogService;
	readonly progressService: IProgressService;
	readonly notificationService: INotificationService;
}

/**
 * The remote authority of a Dev Tunnel through which editor windows can reach the computer a session's provider reaches
 * through its GitHub environment, which editor windows cannot connect through. Asks to share the computer through a
 * Dev Tunnel if it isn't yet. Resolves to `unavailable` when the provider does not reach a computer shared as a GitHub
 * environment, and to `canceled` when the user declines, or the computer can't be shared that way, which this reports.
 */
export async function resolveGitHubEnvironmentTunnelAuthority(providerId: string, services: IGitHubEnvironmentTunnelAuthorityServices): Promise<string | 'unavailable' | 'canceled'> {
	const provider = services.sessionsProvidersService.getProvider(providerId);
	const address = provider && isAgentHostProvider(provider) ? provider.remoteAddress : undefined;
	const availability = provider && address ? services.devTunnelService.getSharingAvailability(address) : undefined;
	if (!provider || !address || !availability) {
		return 'unavailable';
	}
	const name = provider.label;
	if (availability !== 'available') {
		services.notificationService.error(availability === 'disconnected'
			? localize('openInVSCode.gitHubEnvironmentDisconnected', "Can't open folders on '{0}' in an editor window while the Agents window isn't connected to '{0}'. Connect to '{0}', then try again.", name)
			: localize('openInVSCode.devTunnelUnsupported', "Can't open folders on '{0}' in an editor window. Editor windows can't connect through GitHub environments, and the agent host on '{0}' doesn't support sharing '{0}' through a Dev Tunnel.", name));
		return 'canceled';
	}
	const existing = services.devTunnelService.getTunnel(address);
	if (existing) {
		return `tunnel+${existing.name}`;
	}
	const { confirmed } = await services.dialogService.confirm({
		message: localize('openInVSCode.shareDevTunnel', "Share '{0}' through a Dev Tunnel?", name),
		detail: localize('openInVSCode.shareDevTunnelDetail', "Editor windows can't connect through GitHub environments, but they can connect through Dev Tunnels. '{0}' stays shared as a GitHub environment and is also shared through a Dev Tunnel, using its own Dev Tunnels sign-in.", name),
		primaryButton: localize({ key: 'openInVSCode.shareDevTunnelButton', comment: ['&& denotes a mnemonic'] }, "&&Share and Open"),
	});
	if (!confirmed) {
		return 'canceled';
	}
	try {
		const tunnel = await services.progressService.withProgress({
			location: ProgressLocation.Notification,
			title: localize('openInVSCode.sharingDevTunnel', "Sharing '{0}' through a Dev Tunnel...", name),
		}, () => services.devTunnelService.share(address));
		return `tunnel+${tunnel.name}`;
	} catch (error) {
		const data = error instanceof ProtocolError ? error.data : undefined;
		const reason = getAgentHostDevTunnelErrorReason(data);
		if ((reason === 'signInRequired' || reason === 'signInRejected') && canRequestAgentHostDevTunnelSignIn(data)) {
			await requestDevTunnelSignIn(address, name, reason, services);
		} else {
			services.notificationService.error(localize('openInVSCode.shareDevTunnelFailed', "Couldn't share '{0}' through a Dev Tunnel: {1}", name, describeDevTunnelError(error, name)));
		}
		return 'canceled';
	}
}

/**
 * Offers to ask VS Code on the computer named `name` to sign in to Dev Tunnels there. That computer's user may only
 * answer later, so it tells them to try again here once they signed in.
 */
async function requestDevTunnelSignIn(address: string, name: string, reason: 'signInRequired' | 'signInRejected', services: IGitHubEnvironmentTunnelAuthorityServices): Promise<void> {
	const { confirmed } = await services.dialogService.confirm({
		message: localize('openInVSCode.requestDevTunnelSignIn', "Ask VS Code on '{0}' to sign in to Dev Tunnels?", name),
		detail: reason === 'signInRequired'
			? localize('openInVSCode.requestDevTunnelSignInDetail', "VS Code on '{0}' has no Dev Tunnels sign-in for the GitHub account that '{0}' is shared with, so it can't share '{0}' through a Dev Tunnel. VS Code on '{0}' can ask there to sign in with that account. After signing in on '{0}', try again here.", name)
			: localize('openInVSCode.requestDevTunnelSignInAgainDetail', "Dev Tunnels rejected the sign-in that VS Code on '{0}' has for the GitHub account that '{0}' is shared with, so it can't share '{0}' through a Dev Tunnel. VS Code on '{0}' can ask there to sign in with that account again. After signing in on '{0}', try again here.", name),
		primaryButton: localize({ key: 'openInVSCode.requestDevTunnelSignInButton', comment: ['&& denotes a mnemonic'] }, "&&Request Sign-In"),
	});
	if (!confirmed) {
		return;
	}
	try {
		await services.progressService.withProgress({
			location: ProgressLocation.Notification,
			title: localize('openInVSCode.requestingDevTunnelSignIn', "Asking VS Code on '{0}' to sign in to Dev Tunnels...", name),
		}, () => services.devTunnelService.requestSignIn(address));
		services.notificationService.info(localize('openInVSCode.requestedDevTunnelSignIn', "VS Code on '{0}' now asks to sign in to Dev Tunnels. After signing in on '{0}', try again here.", name));
	} catch (error) {
		services.notificationService.error(localize('openInVSCode.requestDevTunnelSignInFailed', "Couldn't ask VS Code on '{0}' to sign in to Dev Tunnels: {1}", name, describeDevTunnelError(error, name)));
	}
}

/** Explains why VS Code on the computer named `name` couldn't handle a Dev Tunnel request, naming the computer each step refers to. */
function describeDevTunnelError(error: unknown, name: string): string {
	switch (getAgentHostDevTunnelErrorReason(error instanceof ProtocolError ? error.data : undefined)) {
		case 'notShared':
			return localize('openInVSCode.devTunnelNotShared', "'{0}' is no longer shared as a GitHub environment.", name);
		case 'noWindow':
			return localize('openInVSCode.devTunnelNoWindow', "No VS Code window is open on '{0}'. Open VS Code on '{0}', then try again.", name);
		case 'timedOut':
			return localize('openInVSCode.devTunnelTimedOut', "The Dev Tunnel on '{0}' didn't connect in time. Try again, or see the Remote Tunnel Service log on '{0}' for details.", name);
		case 'shuttingDown':
			return localize('openInVSCode.devTunnelShuttingDown', "The agent host on '{0}' is shutting down.", name);
		case 'unsupported':
			return localize('openInVSCode.devTunnelUnsupportedByVSCode', "VS Code on '{0}' doesn't support Dev Tunnels.", name);
		case 'signInRequired':
			return localize('openInVSCode.devTunnelSignInRequired', "VS Code on '{0}' has no Dev Tunnels sign-in for the GitHub account that '{0}' is shared with. On '{0}', run 'Remote Tunnels: Turn on Remote Tunnel Access...' from the Command Palette and sign in with that account, then try again.", name);
		case 'signInRejected':
			return localize('openInVSCode.devTunnelSignInRejected', "Dev Tunnels rejected the sign-in that VS Code on '{0}' has for the GitHub account that '{0}' is shared with. On '{0}', run 'Remote Tunnels: Turn on Remote Tunnel Access...' from the Command Palette and sign in with that account again, then retry.", name);
		case 'failed':
			return localize('openInVSCode.devTunnelFailed', "The Dev Tunnel on '{0}' couldn't start. See the Remote Tunnel Service log on '{0}' for details.", name);
		default:
			return toErrorMessage(error);
	}
}

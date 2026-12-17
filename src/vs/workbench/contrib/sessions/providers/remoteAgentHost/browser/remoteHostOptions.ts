/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../../nls.js';
import { isWeb } from '../../../../../../base/common/platform.js';
import { Disposable, DisposableStore, IDisposable } from '../../../../../../base/common/lifecycle.js';
import { timeout } from '../../../../../../base/common/async.js';
import { isCancellationError } from '../../../../../../base/common/errors.js';
import { autorun, IReader } from '../../../../../../base/common/observable.js';
import { toAction } from '../../../../../../base/common/actions.js';
import Severity from '../../../../../../base/common/severity.js';
import { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { isNewerAgentHostBuildAvailable, readAgentHostBuild, readAgentHostUpgradeMethod } from '../../../../../../platform/agentHost/common/meta/agentHostUpgradeMeta.js';
import { IRemoteAgentHostEntry, IRemoteAgentHostService, IRemoteAgentHostSSHConnection, removeWebSocketRemoteAgentHostEntry, RemoteAgentHostConnectionStatus, RemoteAgentHostEntryType } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IGitHubEnvironmentDevTunnelService, IRemoteGitHubEnvironmentSharingService } from '../../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TUNNEL_ADDRESS_PREFIX } from '../../../../../../platform/agentHost/common/tunnelAgentHost.js';
import { IRemoteAgentHostLocationPreferenceService, RemoteAgentHostLocationPreference } from '../../../../../../platform/agentHost/common/remoteAgentHostLocationPreference.js';
import { promptRemoteAgentHostLocationPreference } from '../../../../../../platform/agentHost/common/remoteAgentHostLocationPreferenceDialog.js';
import { IClipboardService } from '../../../../../../platform/clipboard/common/clipboardService.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../../platform/quickinput/common/quickInput.js';
import { IPreferencesService } from '../../../../../services/preferences/common/preferences.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { ISSHRemoteAgentHostService } from '../../../../../../platform/agentHost/common/sshRemoteAgentHost.js';
import { IAgentHostSessionsProvider } from '../../../common/agentHostSessionsProvider.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { INotificationService, Severity as NotificationSeverity } from '../../../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../../../platform/progress/common/progress.js';
import { NotificationTelemetryId } from '../../../../../../platform/notification/common/notificationTelemetry.js';

export async function reconnectRemoteHost(provider: IAgentHostSessionsProvider, remoteAgentHostService: IRemoteAgentHostService): Promise<void> {
	if (provider.connect) {
		await provider.connect();
	} else if (provider.remoteAddress) {
		remoteAgentHostService.reconnect(provider.remoteAddress);
	}
}

export async function removeRemoteHost(provider: IAgentHostSessionsProvider, remoteAgentHostService: IRemoteAgentHostService, configurationService: IConfigurationService): Promise<void> {
	if (provider.canRemove === false) {
		throw new Error(localize('workspacePicker.cannotRemoveRemote', "This host cannot be removed locally."));
	}
	if (provider.remove) {
		await provider.remove();
	} else if (provider.disconnect) {
		await provider.disconnect();
	} else if (provider.remoteAddress) {
		await removeWebSocketRemoteAgentHostEntry(configurationService, provider.remoteAddress);
		await remoteAgentHostService.removeRemoteAgentHost(provider.remoteAddress);
	}
}

export function sshConnectionKey(connection: IRemoteAgentHostSSHConnection): string {
	return connection.sshConfigHost
		? `ssh:${connection.sshConfigHost}`
		: `${connection.user ?? connection.hostName}@${connection.hostName}:${connection.port ?? 22}`;
}

/** Drop the persisted SSH entry before teardown so reconciliation cannot immediately reconnect it. */
export async function disconnectSSHEntry(
	connection: IRemoteAgentHostSSHConnection,
	remoteAgentHostService: Pick<IRemoteAgentHostService, 'removeRemoteAgentHost'>,
	sshService: Pick<ISSHRemoteAgentHostService, 'disconnect'>,
): Promise<void> {
	await sshService.disconnect(sshConnectionKey(connection));
	await remoteAgentHostService.removeRemoteAgentHost(connection.address);
}

export async function confirmTunnelDeletion(dialogService: IDialogService, name: string): Promise<boolean> {
	const { confirmed } = await dialogService.confirm({
		type: 'warning',
		message: localize('tunnelDeleteConfirmation', "Delete Dev Tunnel '{0}'?", name),
		detail: localize('tunnelForgetDetail', "This removes the tunnel registration and disconnects all its clients. The remote computer and its files stay available. The tunnel returns when sharing restarts on that computer."),
		primaryButton: localize('tunnelDeleteButton', "&&Delete"),
	});
	return confirmed;
}

export async function renameRemoteHost(
	provider: Pick<IAgentHostSessionsProvider, 'remoteAddress' | 'label' | 'setDisplayName'>,
	quickInputService: IQuickInputService,
	remoteAgentHostService: IRemoteAgentHostService,
): Promise<void> {
	const address = provider.remoteAddress;
	if (!address) {
		throw new Error(localize('workspacePicker.remoteUnavailable', "This remote is no longer available."));
	}
	const name = await quickInputService.input({
		title: localize('workspacePicker.renameRemoteTitle', "Rename remote environment"),
		prompt: localize('workspacePicker.renameRemotePrompt', "Enter a display name for this environment in this client. Leave it empty to use the default name."),
		value: provider.label,
		valueSelection: [0, provider.label.length],
		ignoreFocusLost: true,
	});
	if (name !== undefined) {
		try {
			if (provider.setDisplayName) {
				provider.setDisplayName(name);
			} else {
				remoteAgentHostService.setDisplayName(address, name);
			}
		} catch (error) {
			if (isCancellationError(error)) {
				throw error;
			}
			throw new Error(localize('workspacePicker.renameRemoteFailed', "Failed to rename {0}: {1}", provider.label, error instanceof Error ? error.message : String(error)), { cause: error });
		}
	}
}

export function hasUpgradeReconnectStarted(status: RemoteAgentHostConnectionStatus): boolean {
	return RemoteAgentHostConnectionStatus.isConnecting(status)
		|| RemoteAgentHostConnectionStatus.isReconnecting(status)
		|| RemoteAgentHostConnectionStatus.isConnected(status);
}

/**
 * Run the CLI-managed server upgrade flow for `provider`. Used by both
 * the per-host quickpick and the proactive `incompatible` notification.
 *
 * Shows progress in a notification, counts down through the CLI's
 * deliberately-staggered restart delay, and either reconnects when the
 * countdown completes or steps aside if some other code path beat it.
 *
 * Returns when the flow finishes (success, "already up to date", or
 * surfaced error). All user-facing errors are reported via the
 * notification service.
 */
export async function upgradeRemoteHost(
	provider: IAgentHostSessionsProvider,
	upgradeMethod: string,
	remoteAgentHostService: IRemoteAgentHostService,
	notificationService: INotificationService,
	progressService: IProgressService,
	/** Whether failures are shown as notifications or thrown, with the same message, for the caller to show. */
	failures: 'notify' | 'throw' = 'notify',
): Promise<void> {
	const address = provider.remoteAddress;
	if (!address) {
		return;
	}
	await progressService.withProgress(
		{
			location: ProgressLocation.Notification,
			telemetry: NotificationTelemetryId.RemoteAgentHostUpdate,
			title: localize('workspacePicker.upgradingServer', "Updating {0}...", provider.label),
		},
		async (progress) => {
			let failure: { readonly severity: NotificationSeverity; readonly message: string } | undefined;
			try {
				const upgradeResult = await remoteAgentHostService.triggerServerUpgrade(address, upgradeMethod);
				if (upgradeResult.upgradeStarted) {
					// The CLI deliberately delays the kill+restart by
					// `restartDelayMs` so this very RPC response can drain
					// back through the proxy. If we reconnect before that
					// delay we land on the still-running pre-upgrade
					// server and the connect path latches us into
					// `incompatible` with no further retries. Wait a
					// small buffer past the CLI's own delay so the new
					// server has time to start accepting, and observe
					// the connection status during the wait: if some
					// other code path (e.g. the entry's own
					// transport-close handler) has already kicked off a
					// reconnect, don't trample on it.
					const waitMs = (upgradeResult.restartDelayMs ?? 3000) + 2000;
					const totalSeconds = Math.max(1, Math.ceil(waitMs / 1000));
					const watchStore = new DisposableStore();
					let reconnectAlreadyInFlight = false;
					if (provider.connectionStatus) {
						// A connected host stays connected until its server restarts, so only a later connection counts.
						let leftConnection = !RemoteAgentHostConnectionStatus.isConnected(provider.connectionStatus.get());
						watchStore.add(autorun(reader => {
							const next = provider.connectionStatus!.read(reader);
							leftConnection ||= !RemoteAgentHostConnectionStatus.isConnected(next);
							if (leftConnection && hasUpgradeReconnectStarted(next)) {
								reconnectAlreadyInFlight = true;
							}
						}));
					}
					try {
						for (let secondsLeft = totalSeconds; secondsLeft > 0; secondsLeft--) {
							if (reconnectAlreadyInFlight) {
								break;
							}
							progress.report({
								message: localize(
									'workspacePicker.upgradeCountdown',
									"Restarting in {0}s...",
									secondsLeft,
								),
							});
							await timeout(1000);
						}
					} finally {
						watchStore.dispose();
					}
					if (!reconnectAlreadyInFlight) {
						progress.report({
							message: localize('workspacePicker.upgradeReconnecting', "Reconnecting..."),
						});
						await reconnectRemoteHost(provider, remoteAgentHostService);
					}
				} else if (upgradeResult.upgradeNeeded === false) {
					notificationService.notify({
						severity: NotificationSeverity.Info,
						message: localize('workspacePicker.upgradeNotNeeded', "{0} is already on the latest version.", provider.label),
					});
				} else {
					failure = {
						severity: NotificationSeverity.Warning,
						message: upgradeResult.error
							? localize('workspacePicker.upgradeFailedWithReason', "Failed to update {0}: {1}", provider.label, upgradeResult.error)
							: localize('workspacePicker.upgradeNotStarted', "{0} did not start an update.", provider.label),
					};
				}
			} catch (err) {
				failure = {
					severity: NotificationSeverity.Error,
					message: localize('workspacePicker.upgradeFailed', "Failed to update {0}: {1}", provider.label, err instanceof Error ? err.message : String(err)),
				};
			}
			if (failure && failures === 'throw') {
				throw new Error(failure.message);
			}
			if (failure) {
				notificationService.notify(failure);
			}
		},
	);
}

export async function runServerUpgrade(accessor: ServicesAccessor, provider: IAgentHostSessionsProvider, upgradeMethod: string): Promise<void> {
	const remoteAgentHostService = accessor.get(IRemoteAgentHostService);
	const notificationService = accessor.get(INotificationService);
	const progressService = accessor.get(IProgressService);
	if (await confirmRemoteHostServerUpdate(accessor.get(IDialogService), provider.label, provider.connectionStatus?.get())) {
		await upgradeRemoteHost(provider, upgradeMethod, remoteAgentHostService, notificationService, progressService);
	}
}

/**
 * The method that asks a host's managing VS Code CLI to update its server. A host that rejected
 * this client's protocol version advertises it in the rejection, a connected host in its
 * `initialize` result. A connected host only offers it while it runs an older build than this
 * client, so an update is available. `undefined` when the server can't be updated from here.
 */
export function getRemoteHostUpgradeMethod(status: RemoteAgentHostConnectionStatus | undefined, connection: Pick<IAgentConnection, 'initializeResult'> | undefined, clientBuild: Pick<IProductService, 'commit' | 'quality' | 'date'>, reader?: IReader): string | undefined {
	if (RemoteAgentHostConnectionStatus.isIncompatible(status)) {
		return status.vscodeUpgradeMethod;
	}
	if (!RemoteAgentHostConnectionStatus.isConnected(status)) {
		return undefined;
	}
	const result = connection?.initializeResult.read(reader);
	return isNewerAgentHostBuildAvailable(readAgentHostBuild(result), clientBuild) ? readAgentHostUpgradeMethod(result) : undefined;
}

/**
 * Asks before updating a host's server, because the update restarts it. A host that rejected
 * this client's protocol version runs nothing for this client to interrupt. Any other host may
 * be serving sessions, including one that is reconnecting: the request waits for the connection.
 */
export async function confirmRemoteHostServerUpdate(dialogService: IDialogService, label: string, status: RemoteAgentHostConnectionStatus | undefined): Promise<boolean> {
	if (RemoteAgentHostConnectionStatus.isIncompatible(status)) {
		return true;
	}
	const { confirmed } = await dialogService.confirm({
		message: localize('remoteHostUpdateConnected', "Update the server on '{0}'?", label),
		detail: localize('remoteHostUpdateConnectedDetail', "A newer version is available. Updating restarts the server, which interrupts sessions running on it, and then reconnects."),
		primaryButton: localize({ key: 'remoteHostUpdateConnectedButton', comment: ['&& denotes a mnemonic'] }, "&&Update Server"),
	});
	return confirmed;
}

/**
 * Surface a transient notification each time a provider transitions into
 * the `incompatible` state. Fires once per transition (not on every
 * status update while incompatible). When the host advertises an upgrade
 * method, the notification's primary action runs the upgrade flow
 * directly; otherwise it just opens the same picker that the manage flow
 * uses so the user can read the full message and pick a recovery action.
 *
 * Returns a disposable that stops the watcher.
 */
export function watchForIncompatibleNotifications(
	provider: IAgentHostSessionsProvider,
	instantiationService: IInstantiationService,
	notificationService: INotificationService,
): IDisposable {
	if (!provider.connectionStatus) {
		return Disposable.None;
	}
	let lastWasIncompatible = RemoteAgentHostConnectionStatus.isIncompatible(provider.connectionStatus.get());
	return autorun(reader => {
		const status = provider.connectionStatus!.read(reader);
		const isIncompatible = RemoteAgentHostConnectionStatus.isIncompatible(status);
		if (isIncompatible && !lastWasIncompatible) {
			const upgradeMethod = status.vscodeUpgradeMethod;
			const primaryActions = [];
			if (upgradeMethod) {
				primaryActions.push(toAction({
					id: 'agentHost.upgradeFromIncompatible',
					label: localize('agentHostIncompatibleUpdate', "Update Server"),
					run: () => instantiationService.invokeFunction(accessor => runServerUpgrade(accessor, provider, upgradeMethod)),
				}));
			}
			primaryActions.push(toAction({
				id: 'agentHost.showRemoteHostOptions',
				label: localize('agentHostIncompatibleShowOptions', "Show Options"),
				run: () => instantiationService.invokeFunction(accessor => showRemoteHostOptions(accessor, provider)),
			}));
			notificationService.notify({
				severity: NotificationSeverity.Warning,
				message: localize(
					'agentHostIncompatibleNotification',
					"Cannot connect to {0}: {1}",
					provider.label,
					status.message,
				),
				actions: { primary: primaryActions },
			});
		}
		lastWasIncompatible = isIncompatible;
	});
}

export function getStatusLabel(status: RemoteAgentHostConnectionStatus): string {
	switch (status.kind) {
		case 'connected':
			return localize('workspacePicker.statusOnline', "Online");
		case 'connecting':
			return localize('workspacePicker.statusConnecting', "Connecting");
		case 'reconnecting':
			return localize('workspacePicker.statusReconnecting', "Reconnecting");
		case 'disconnected':
			return localize('workspacePicker.statusOffline', "Offline");
		case 'incompatible':
			return localize('workspacePicker.statusIncompatible', "Incompatible");
	}
}

export function getStatusHover(status: RemoteAgentHostConnectionStatus, address?: string, lastConnectionError?: string): string {
	if ((status.kind === 'connecting' || status.kind === 'reconnecting') && lastConnectionError) {
		return address
			? localize('workspacePicker.hoverRetryingAfterErrorAddr', "Retrying connection. Last error: {0}\n\nAddress: {1}", lastConnectionError, address)
			: localize('workspacePicker.hoverRetryingAfterError', "Retrying connection. Last error: {0}", lastConnectionError);
	}
	switch (status.kind) {
		case 'connected':
			return address
				? localize('workspacePicker.hoverConnectedAddr', "Remote agent host is connected and ready.\n\nAddress: {0}", address)
				: localize('workspacePicker.hoverConnected', "Remote agent host is connected and ready.");
		case 'connecting':
			return address
				? localize('workspacePicker.hoverConnectingAddr', "Attempting to connect to remote agent host...\n\nAddress: {0}", address)
				: localize('workspacePicker.hoverConnecting', "Attempting to connect to remote agent host...");
		case 'reconnecting':
			return address
				? localize('workspacePicker.hoverReconnectingAddr', "The remote agent host connection dropped and is being restored automatically.\n\nAddress: {0}", address)
				: localize('workspacePicker.hoverReconnecting', "The remote agent host connection dropped and is being restored automatically.");
		case 'disconnected':
			if (lastConnectionError) {
				return address
					? localize('workspacePicker.hoverDisconnectedErrorAddr', "Remote agent host is disconnected: {0}\n\nAddress: {1}", lastConnectionError, address)
					: lastConnectionError;
			}
			return address
				? localize('workspacePicker.hoverDisconnectedAddr', "Remote agent host is disconnected.\n\nAddress: {0}", address)
				: localize('workspacePicker.hoverDisconnected', "Remote agent host is disconnected.");
		case 'incompatible': {
			const offered = status.supportedByClient.join(', ');
			return address
				? localize('workspacePicker.hoverIncompatibleAddr', "Cannot connect to remote agent host: {0}\n\nThis client speaks protocol version {1}.\n\nAddress: {2}", status.message, offered, address)
				: localize('workspacePicker.hoverIncompatible', "Cannot connect to remote agent host: {0}\n\nThis client speaks protocol version {1}.", status.message, offered);
		}
	}
}

/** Stable per-host preference key prefix used by SSH remote agent hosts. Mirrors `computeSSHConnectionKey`. */
const SSH_ADDRESS_PREFIX = 'ssh:';

/**
 * Whether `preferenceKey` identifies a host that can have a preferred agent
 * run location. Only SSH and tunnel preference keys are supported today —
 * WebSocket, WSL, and cloud-sandbox addresses are not stable/dedicated-host-capable
 * targets for {@link IRemoteAgentHostLocationPreferenceService}.
 *
 * `preferenceKey` must be the host's *stable* preference key (e.g. an SSH
 * host's `ssh:<alias>` from `computeSSHConnectionKey`, or `tunnel:<id>`),
 * NOT its live connection address — a real SSH provider's `remoteAddress`
 * is a forwarded local endpoint (e.g. `localhost:4321`) that never starts
 * with `ssh:`, so passing it here would wrongly suppress this feature for
 * every SSH host.
 *
 * The preference service and its shared modal are desktop-only (registered
 * in `sessions.desktop.main.ts`; the web tunnel service does not consult a
 * preference at all), so this always reports `false` on web regardless of
 * key shape. `isWebPlatform` defaults to the ambient {@link isWeb}
 * constant but can be passed explicitly so tests can cover both the
 * desktop and web branches without depending on ambient platform state.
 */
export function supportsRemoteAgentHostLocationPreference(preferenceKey: string, isWebPlatform: boolean = isWeb): boolean {
	if (isWebPlatform) {
		return false;
	}
	return preferenceKey.startsWith(SSH_ADDRESS_PREFIX) || preferenceKey.startsWith(TUNNEL_ADDRESS_PREFIX);
}

/**
 * Whether a host's connection details are authored in the user's SSH config
 * file rather than in VS Code settings.
 *
 * True only for SSH hosts identified by an `~/.ssh/config` alias:
 * `computeSSHConnectionKey` keys those as `ssh:<alias>`, while an SSH host
 * connected with explicit credentials keys as `user@host:port` and has no
 * file to open. Other kinds keep their entries in settings or in runtime-only
 * storage. Always `false` on web, where SSH hosts cannot exist.
 */
export function usesSSHConfigFile(preferenceKey: string, isWebPlatform: boolean = isWeb): boolean {
	if (isWebPlatform) {
		return false;
	}
	return preferenceKey.startsWith(SSH_ADDRESS_PREFIX);
}

/**
 * The address a user can paste to connect to this host again, or `undefined`
 * when the host has no such address.
 *
 * SSH hosts copy their `~/.ssh/config` alias or `[user@]host[:port]`, which
 * the Connect via SSH picker accepts. Manually added WebSocket
 * hosts copy the address entered in Add WebSocket Host. Tunnels, WSL
 * distributions, and GitHub Environments are discovered through the signed-in
 * account or this computer, so their internal identifiers are not offered.
 */
export function getCopyableRemoteAddress(entry: IRemoteAgentHostEntry | undefined): string | undefined {
	const connection = entry?.connection;
	switch (connection?.type) {
		case RemoteAgentHostEntryType.SSH: {
			const port = connection.port ?? 22;
			const includePort = port !== 22 || connection.hostName.includes(':');
			return connection.sshConfigHost
				?? `${connection.user ? `${connection.user}@` : ''}${connection.hostName}${includePort ? `:${port}` : ''}`;
		}
		case RemoteAgentHostEntryType.WebSocket:
			return connection.address;
		default:
			return undefined;
	}
}

export type RemoteOptionPickItem = IQuickPickItem & { id: string };

export interface IBuildRemoteHostOptionItemsOptions {
	/** The host's live connection address. */
	readonly address: string;
	/** A pasteable connection address (see {@link getCopyableRemoteAddress}); Copy Address is offered only when set. */
	readonly copyableAddress?: string;
	/**
	 * The host's stable preference key (see
	 * {@link supportsRemoteAgentHostLocationPreference}), when it differs
	 * from {@link address} - e.g. an SSH host's `ssh:<alias>` key versus its
	 * live forwarded address. Defaults to {@link address} for hosts with no
	 * separate stable identity (tunnels, WSL, cloud sandbox).
	 */
	readonly preferenceKey?: string;
	readonly isConnected: boolean;
	readonly removeLabel?: string;
	readonly canRemove?: boolean;
	readonly disconnectLabel?: string;
	readonly upgradeMethod?: string;
	/** The host only serves its remote editor's agent host (see {@link IRemoteAgentHostLocationPreferenceService.isEditorBound}), so its run behavior is not offered. */
	readonly editorBound?: boolean;
	/** Defaults to the ambient {@link isWeb} constant; overridable for tests. See {@link supportsRemoteAgentHostLocationPreference}. */
	readonly isWebPlatform?: boolean;
}

/**
 * Build the management options for a remote host from its resolved status.
 */
export function buildRemoteHostOptionItems(options: IBuildRemoteHostOptionItemsOptions): RemoteOptionPickItem[] {
	const items: RemoteOptionPickItem[] = [];
	if (!options.isConnected) {
		items.push({ label: '$(debug-restart) ' + localize('workspacePicker.reconnect', "Reconnect"), id: 'reconnect' });
	} else if (options.disconnectLabel) {
		items.push({ label: '$(debug-disconnect) ' + options.disconnectLabel, id: 'disconnect' });
	}
	if (options.copyableAddress) {
		items.push({ label: '$(copy) ' + localize('workspacePicker.copyAddress', "Copy Address"), id: 'copy' });
	}
	items.push({ label: '$(edit) ' + localize('workspacePicker.renameRemote', "Rename..."), id: 'rename' });
	// An SSH host aliased in `~/.ssh/config` is authored there, not in
	// settings, so point at the file that actually defines it.
	items.push(usesSSHConfigFile(options.preferenceKey ?? options.address, options.isWebPlatform ?? isWeb)
		? { label: '$(settings-gear) ' + localize('workspacePicker.openSSHConfig', "Open SSH Configuration"), id: 'sshConfig' }
		: { label: '$(settings-gear) ' + localize('workspacePicker.openSettings', "Open Settings"), id: 'settings' });
	if (!options.editorBound && supportsRemoteAgentHostLocationPreference(options.preferenceKey ?? options.address, options.isWebPlatform ?? isWeb)) {
		items.push({ label: '$(server-process) ' + localize('workspacePicker.changeLocationPreference', "Configure Agent Run Behavior..."), id: 'locationPreference' });
	}
	if (options.upgradeMethod) {
		items.push({ label: '$(cloud-download) ' + localize('workspacePicker.updateServer', "Update Server"), id: 'upgrade' });
	}
	if (options.canRemove !== false) {
		items.push({ label: '$(trash) ' + (options.removeLabel ?? localize('workspacePicker.removeRemote', "Remove Remote")), id: 'remove' });
	}
	return items;
}

export interface IChangeRemoteAgentHostLocationPreferenceOptions {
	/**
	 * Stable preference key persisted via
	 * {@link IRemoteAgentHostLocationPreferenceService} (e.g. an SSH host's
	 * `ssh:<alias>` key, or `tunnel:<id>`). NOT the live connection
	 * address - {@link provider}, when present, already carries its own
	 * live address for reconnection.
	 */
	readonly preferenceKey: string;
	readonly hostLabel: string;
	readonly productName: string;
	/**
	 * The live provider for this host, when one can be resolved. Reconnected
	 * immediately after the preference is persisted. `undefined` only for the
	 * exceptional race where the target host is known (e.g. from configured
	 * SSH entries or cached tunnels) but has no corresponding provider right
	 * now - the preference is still saved, but nothing is reconnected.
	 */
	readonly provider: IAgentHostSessionsProvider | undefined;
	readonly dialogService: IDialogService;
	readonly locationPreferenceService: IRemoteAgentHostLocationPreferenceService;
	readonly notificationService: INotificationService;
	readonly remoteAgentHostService: IRemoteAgentHostService;
	readonly progressService: IProgressService;
}

/**
 * Prompt for, persist, and immediately apply a new preferred agent run
 * location for `preferenceKey`. Shared by both the per-host "Options for {0}"
 * item and the F1 "Change Preferred Remote Agent Location" command so
 * they present identical prompt/persist/reconnect/notification behavior.
 *
 * Does nothing if the user cancels the modal or keeps the saved preference.
 * Otherwise persists the
 * preference first, then reconnects the matching host via
 * {@link reconnectRemoteHost} (respecting provider-specific SSH/tunnel
 * connect callbacks) under a progress notification, reporting success or
 * failure. If no {@link IChangeRemoteAgentHostLocationPreferenceOptions.provider}
 * can be resolved, the preference is still saved and a warning explains it
 * will apply the next time that host connects.
 */
export async function changeRemoteAgentHostLocationPreference(options: IChangeRemoteAgentHostLocationPreferenceOptions): Promise<void> {
	const currentPreference = options.locationPreferenceService.getPreference(options.preferenceKey);
	const preference = await promptRemoteAgentHostLocationPreference(options.dialogService, options.hostLabel, options.productName, currentPreference);
	// Another window may have changed the preference while the dialog was open.
	if (!preference || preference === options.locationPreferenceService.getPreference(options.preferenceKey)) {
		return;
	}
	if (!options.provider) {
		await applyRemoteAgentHostLocationPreference(options, preference);
		options.notificationService.warn(localize('workspacePicker.locationPreferenceSavedNoProvider', "Preference saved for {0}, but no active connection was found. This takes effect the next time it connects.", options.hostLabel));
		return;
	}
	await options.progressService.withProgress(
		{
			location: ProgressLocation.Notification,
			telemetry: NotificationTelemetryId.RemoteAgentHostReconnect,
			title: localize('workspacePicker.locationPreferenceReconnecting', "Reconnecting to {0}...", options.hostLabel),
		},
		async () => {
			try {
				await applyRemoteAgentHostLocationPreference(options, preference);
				options.notificationService.info(localize('workspacePicker.locationPreferenceUpdated', "Preference updated for {0}.", options.hostLabel));
			} catch (err) {
				options.notificationService.error(localize('workspacePicker.locationPreferenceReconnectFailed', "Preference saved for {0}, but reconnection failed: {1}", options.hostLabel, err instanceof Error ? err.message : String(err)));
			}
		},
	);
}

/**
 * Applies an explicitly chosen preference without opening a second dialog.
 * A connected host is reconnected so the choice takes effect immediately;
 * choosing the saved preference again changes nothing.
 */
export async function applyRemoteAgentHostLocationPreference(
	options: Pick<IChangeRemoteAgentHostLocationPreferenceOptions, 'preferenceKey' | 'provider' | 'locationPreferenceService' | 'remoteAgentHostService' | 'hostLabel'>,
	preference: RemoteAgentHostLocationPreference,
): Promise<'saved' | 'reconnected'> {
	if (options.locationPreferenceService.getPreference(options.preferenceKey) === preference) {
		return 'saved';
	}
	options.locationPreferenceService.setPreference(options.preferenceKey, preference);
	if (!options.provider) {
		return 'saved';
	}
	// In the Agents window, saving already started this reconnect; joining it
	// lets the caller report progress and the outcome.
	await reconnectRemoteHost(options.provider, options.remoteAgentHostService);
	if (!options.provider.remoteAddress) {
		throw new Error(localize('workspacePicker.remoteUnavailable', "This remote is no longer available."));
	}
	await options.remoteAgentHostService.waitForConnection(options.provider.remoteAddress);
	return 'reconnected';
}

/** Show the per-remote management options quickpick for the given provider. */
export async function showRemoteHostOptions(accessor: ServicesAccessor, provider: IAgentHostSessionsProvider): Promise<void> {
	const address = provider.remoteAddress;
	if (!address) {
		return undefined;
	}

	const quickInputService = accessor.get(IQuickInputService);
	const remoteAgentHostService = accessor.get(IRemoteAgentHostService);
	const clipboardService = accessor.get(IClipboardService);
	const preferencesService = accessor.get(IPreferencesService);
	const productService = accessor.get(IProductService);
	const instantiationService = accessor.get(IInstantiationService);
	const dialogService = accessor.get(IDialogService);
	const notificationService = accessor.get(INotificationService);
	const progressService = accessor.get(IProgressService);
	const configurationService = accessor.get(IConfigurationService);
	const sshService = accessor.get(ISSHRemoteAgentHostService);
	const editorService = accessor.get(IEditorService);
	const remoteSharing = accessor.get(IRemoteGitHubEnvironmentSharingService);
	const devTunnelSharing = accessor.get(IGitHubEnvironmentDevTunnelService);
	// IRemoteAgentHostLocationPreferenceService is only registered on
	// desktop (see sessions.desktop.main.ts) - the web tunnel service does
	// not honor a preference at all, so avoid resolving an unregistered
	// service on web. buildRemoteHostOptionItems() likewise never offers
	// the 'locationPreference' item on web, so this only gates the eager
	// DI lookup, not user-visible behavior.
	const locationPreferenceService = isWeb ? undefined : accessor.get(IRemoteAgentHostLocationPreferenceService);

	const status = provider.connectionStatus?.get();
	const isConnected = RemoteAgentHostConnectionStatus.isConnected(status);
	const upgradeMethod = getRemoteHostUpgradeMethod(status, remoteAgentHostService.getConnection(address), productService);
	// Distinct from `address` for SSH hosts, whose live address is a
	// forwarded local endpoint - falls back to `address` for hosts with no
	// separate stable identity (tunnels, WSL, cloud sandbox).
	const preferenceKey = provider.remoteLocationPreferenceKey ?? address;

	// SSH entries are keyed by their stable preference key, not the forwarded live address.
	const copyableAddress = getCopyableRemoteAddress(remoteAgentHostService.getEntryByAddress(preferenceKey) ?? remoteAgentHostService.getEntryByAddress(address))
		?? (preferenceKey.startsWith(SSH_ADDRESS_PREFIX) ? preferenceKey.slice(SSH_ADDRESS_PREFIX.length) : undefined);

	const items = buildRemoteHostOptionItems({ address, copyableAddress, preferenceKey, isConnected, upgradeMethod, canRemove: provider.canRemove, removeLabel: provider.removeLabel, disconnectLabel: provider.disconnectLabel, editorBound: locationPreferenceService?.isEditorBound(preferenceKey) });

	const result = await new Promise<RemoteOptionPickItem | undefined>((resolve) => {
		const store = new DisposableStore();
		const picker = store.add(quickInputService.createQuickPick<RemoteOptionPickItem>());
		picker.placeholder = localize('workspacePicker.remoteOptionsTitle', "Options for {0}", provider.label);
		picker.items = items;
		if (provider.hostDescription) {
			picker.validationMessage = provider.hostDescription.get();
		}

		if (RemoteAgentHostConnectionStatus.isIncompatible(status)) {
			const offered = status.supportedByClient.join(', ');
			const served = status.offeredByServer?.length
				? status.offeredByServer.join(', ')
				: undefined;
			picker.severity = Severity.Warning;
			picker.validationMessage = served
				? localize('workspacePicker.incompatibleValidationServer', "Incompatible protocol version. We speak {0}, but {1} speaks {2}. Ensure {3} and {1} are both up to date.", offered, provider.label, served, productService.nameShort)
				: localize('workspacePicker.incompatibleValidationClient', "Incompatible protocol version. We speak {0}. Error from {1}: {2}\n\n Ensure {3} and {1} are both up to date.", offered, provider.label, status.message, productService.nameShort);
		}

		store.add(picker.onDidAccept(() => {
			resolve(picker.selectedItems[0]);
			picker.hide();
		}));
		store.add(picker.onDidHide(() => {
			resolve(undefined);
			store.dispose();
		}));
		picker.show();
	});

	if (!result) {
		return undefined;
	}

	if (result.id === 'reconnect' || result.id === 'disconnect' || result.id === 'remove') {
		try {
			if (result.id === 'reconnect') {
				await reconnectRemoteHost(provider, remoteAgentHostService);
			} else if (result.id === 'disconnect') {
				if (await remoteSharing.confirmDisconnect(address, provider.label) && await devTunnelSharing.confirmDisconnect(address, provider.label)) {
					await provider.disconnect?.();
				}
			} else {
				await removeRemoteHost(provider, remoteAgentHostService, configurationService);
			}
		} catch (error) {
			if (!isCancellationError(error)) {
				notificationService.error(error instanceof Error ? error : String(error));
			}
		}
		return undefined;
	}

	switch (result.id) {
		case 'upgrade':
			if (upgradeMethod) {
				await instantiationService.invokeFunction(runServerUpgrade, provider, upgradeMethod);
			}
			break;
		case 'rename': {
			try {
				await renameRemoteHost(provider, quickInputService, remoteAgentHostService);
			} catch (error) {
				if (!isCancellationError(error)) {
					notificationService.error(error instanceof Error ? error.message : String(error));
				}
			}
			break;
		}
		case 'copy':
			if (copyableAddress) {
				await clipboardService.writeText(copyableAddress);
			}
			break;
		case 'settings':
			await preferencesService.openSettings({ query: 'chat.remoteAgentHosts' });
			break;
		case 'sshConfig': {
			// `ensureUserSSHConfig` creates `~/.ssh/config` with the right
			// permissions when it does not exist yet, so this is safe for a
			// host resolved through a system-wide config.
			const configResource = await sshService.ensureUserSSHConfig();
			await editorService.openEditor({ resource: configResource, options: { pinned: true } });
			break;
		}
		case 'locationPreference':
			// Only reachable when buildRemoteHostOptionItems() offered the
			// item, i.e. never on web - locationPreferenceService is
			// guaranteed defined here, but guard defensively rather than
			// asserting, since this switch has no other way to encode that
			// invariant.
			if (locationPreferenceService) {
				await changeRemoteAgentHostLocationPreference({
					preferenceKey,
					hostLabel: provider.label,
					productName: productService.nameShort,
					provider,
					dialogService,
					locationPreferenceService,
					notificationService,
					remoteAgentHostService,
					progressService,
				});
			}
			break;
	}
	return undefined;
}

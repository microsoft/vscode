/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { toAction } from '../../../../base/common/actions.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { NotificationText } from '../../../../platform/notification/common/notificationMessage.js';
import { Schemas } from '../../../../base/common/network.js';
import { ITunnelApplicationConfig } from '../../../../base/common/product.js';
import { joinPath } from '../../../../base/common/resources.js';
import { isNumber, isObject, isString } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { Extensions as ConfigurationExtensions, ConfigurationScope, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr, IContextKey, IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { INativeEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogger, ILoggerService } from '../../../../platform/log/common/log.js';
import { INotificationService, NotificationPriority, Severity } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { IProgress, IProgressService, IProgressStep, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { IQuickInputService, IQuickPickItem, IQuickPickSeparator, QuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { AgentHostRemoteConnectionsBackend, AgentHostRemoteConnectionsSettingId, IMissionControlSharingService, isGitHubEnvironmentBackend } from '../../../../platform/agentHost/common/missionControlEnvironment.js';
import { CONFIGURATION_KEY_HOST_NAME, CONFIGURATION_KEY_PREFIX, CONFIGURATION_KEY_PREVENT_SLEEP, ConnectionInfo, INACTIVE_TUNNEL_MODE, IRemoteTunnelService, IRemoteTunnelSession, LOGGER_NAME, LOG_ID, MAX_TUNNEL_NAME_LENGTH, TunnelStatus } from '../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService, isUntitledWorkspace } from '../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { AuthenticationSession, AuthenticationSessionsChangeEvent, IAuthenticationService } from '../../../services/authentication/common/authentication.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IOutputService } from '../../../services/output/common/output.js';
import { IPreferencesService } from '../../../services/preferences/common/preferences.js';

export const REMOTE_TUNNEL_CATEGORY = localize2('remoteTunnel.category', 'Remote Tunnels');

type CONTEXT_KEY_STATES = 'connected' | 'connecting' | 'disconnected';

export const REMOTE_TUNNEL_CONNECTION_STATE_KEY = 'remoteTunnelConnection';
export const REMOTE_TUNNEL_CONNECTION_STATE = new RawContextKey<CONTEXT_KEY_STATES>(REMOTE_TUNNEL_CONNECTION_STATE_KEY, 'disconnected');
const REMOTE_TUNNEL_HAS_LINK = new RawContextKey<boolean>('remoteTunnelHasLink', false);

const REMOTE_TUNNEL_USED_STORAGE_KEY = 'remoteTunnelServiceUsed';
const REMOTE_TUNNEL_PROMPTED_PREVIEW_STORAGE_KEY = 'remoteTunnelServicePromptedPreview';
const REMOTE_TUNNEL_EXTENSION_RECOMMENDED_KEY = 'remoteTunnelExtensionRecommended';
const REMOTE_TUNNEL_HAS_USED_BEFORE = 'remoteTunnelHasUsed';
const REMOTE_TUNNEL_EXTENSION_TIMEOUT = 4 * 60 * 1000; // show the recommendation that a machine started using tunnels if it joined less than 4 minutes ago

const INVALID_TOKEN_RETRIES = 2;

interface UsedOnHostMessage { hostName: string; timeStamp: number }

type ExistingSessionItem = { session: AuthenticationSession; providerId: string; label: string; description: string };
type IAuthenticationProvider = { id: string; scopes: string[] };
type AuthenticationProviderOption = IQuickPickItem & { provider: IAuthenticationProvider };

export interface IRemoteTunnelStartOptions {
	readonly authenticationProviderId?: 'github';
	readonly showServiceOption?: boolean;
	readonly showSuccessNotification?: boolean;
}

/** Matches `is_valid_name` in the CLI's `cli/src/tunnels/dev_tunnels.rs`. */
const TUNNEL_NAME_REGEX = /^[\w-]+$/;

export const RemoteTunnelCommandIds = {
	turnOn: 'workbench.remoteTunnel.actions.turnOn',
	turnOff: 'workbench.remoteTunnel.actions.turnOff',
	connecting: 'workbench.remoteTunnel.actions.connecting',
	manage: 'workbench.remoteTunnel.actions.manage',
	showLog: 'workbench.remoteTunnel.actions.showLog',
	configure: 'workbench.remoteTunnel.actions.configure',
	rename: 'workbench.remoteTunnel.actions.rename',
	copyToClipboard: 'workbench.remoteTunnel.actions.copyToClipboard',
	learnMore: 'workbench.remoteTunnel.actions.learnMore',
} as const;

export type RemoteTunnelStartResult = 'completed' | 'canceled';

// name shown in nofications
namespace RemoteTunnelCommandLabels {
	export const turnOn = localize('remoteTunnel.actions.turnOn', 'Turn on Remote Tunnel Access...');
	export const turnOff = localize('remoteTunnel.actions.turnOff', 'Turn off Remote Tunnel Access...');
	export const showLog = localize('remoteTunnel.actions.showLog', 'Show Remote Tunnel Service Log');
	export const configure = localize('remoteTunnel.actions.configure', 'Configure Tunnel Name...');
	export const copyToClipboard = localize('remoteTunnel.actions.copyToClipboard', 'Copy Browser URI to Clipboard');
	export const learnMore = localize('remoteTunnel.actions.learnMore', 'Get Started with Tunnels');
}

export function validateRemoteTunnelName(input: string): string | undefined {
	if (input.length === 0) {
		return undefined;
	}
	if (input.length > MAX_TUNNEL_NAME_LENGTH) {
		return localize('renameTunnel.maxLength', "The name must not be longer than {0} characters.", MAX_TUNNEL_NAME_LENGTH);
	}
	if (!TUNNEL_NAME_REGEX.test(input) || input.startsWith('-')) {
		return localize('renameTunnel.invalidName', "The name must only consist of letters, numbers, underscore and dash. It must not start with a dash.");
	}
	return undefined;
}

export async function promptToRenameRemoteTunnel(
	quickInputService: IQuickInputService,
	configurationService: IConfigurationService,
	currentName: string | undefined,
	/** Whether to still apply the entered name, which can change while the prompt is open. */
	shouldApply: () => boolean = () => true,
): Promise<void> {
	const name = await quickInputService.input({
		title: localize('renameTunnel.title', "Rename Tunnel"),
		prompt: localize('renameTunnel.prompt', "Enter a name for this tunnel."),
		value: currentName,
		placeHolder: localize('renameTunnel.placeholder', "Leave blank to use this machine's host name."),
		validateInput: async input => validateRemoteTunnelName(input),
	});

	if (name !== undefined && shouldApply()) {
		await configurationService.updateValue(CONFIGURATION_KEY_HOST_NAME, name || undefined, ConfigurationTarget.USER);
	}
}


export class RemoteTunnelWorkbenchContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.remoteTunnel.workbench';

	private readonly connectionStateContext: IContextKey<CONTEXT_KEY_STATES>;
	private readonly hasLinkContext: IContextKey<boolean>;

	private readonly serverConfiguration: ITunnelApplicationConfig;

	private connectionInfo: ConnectionInfo | undefined;

	private readonly logger: ILogger;

	private expiredSessions: Set<string> = new Set();
	private _recoveringSessionId: string | undefined;
	private _lastRecoveryTime: number = 0;

	constructor(
		@IAuthenticationService private readonly authenticationService: IAuthenticationService,
		@IDialogService private readonly dialogService: IDialogService,
		@IExtensionService private readonly extensionService: IExtensionService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IProductService productService: IProductService,
		@IStorageService private readonly storageService: IStorageService,
		@ILoggerService loggerService: ILoggerService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@INativeEnvironmentService private environmentService: INativeEnvironmentService,
		@IRemoteTunnelService private remoteTunnelService: IRemoteTunnelService,
		@ICommandService private commandService: ICommandService,
		@IWorkspaceContextService private workspaceContextService: IWorkspaceContextService,
		@IProgressService private progressService: IProgressService,
		@INotificationService private notificationService: INotificationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IMissionControlSharingService private readonly missionControlSharingService: IMissionControlSharingService,
	) {
		super();

		this.logger = this._register(loggerService.createLogger(joinPath(environmentService.logsHome, `${LOG_ID}.log`), { id: LOG_ID, name: LOGGER_NAME }));

		this.connectionStateContext = REMOTE_TUNNEL_CONNECTION_STATE.bindTo(this.contextKeyService);
		this.hasLinkContext = REMOTE_TUNNEL_HAS_LINK.bindTo(this.contextKeyService);

		const serverConfiguration = productService.tunnelApplicationConfig;
		if (!serverConfiguration || !productService.tunnelApplicationName) {
			this.logger.error('Missing \'tunnelApplicationConfig\' or \'tunnelApplicationName\' in product.json. Remote tunneling is not available.');
			this.serverConfiguration = { authenticationProviders: {}, editorWebUrl: '', extension: { extensionId: '', friendlyName: '' } };
			return;
		}
		this.serverConfiguration = serverConfiguration;

		this._register(this.remoteTunnelService.onDidChangeTunnelStatus(s => this.handleTunnelStatusUpdate(s)));
		this._register(this.remoteTunnelService.onDidTokenFailed(session => {
			if (session) {
				void this.tryRecoverTunnelSession(session);
			}
		}));
		this._register(this.authenticationService.onDidChangeSessions(e => {
			void this.handleSessionsChanged(e);
		}));

		this.registerCommands();

		this.initialize();

		this.recommendRemoteExtensionIfNeeded();
	}

	private handleTunnelStatusUpdate(status: TunnelStatus) {
		this.connectionInfo = undefined;
		this.hasLinkContext.set(false);
		if (status.type === 'disconnected') {
			if (status.onTokenFailed) {
				this.expiredSessions.add(status.onTokenFailed.sessionId);
			}
			this.connectionStateContext.set('disconnected');
		} else if (status.type === 'connecting') {
			this.connectionStateContext.set('connecting');
		} else if (status.type === 'connected') {
			this.connectionInfo = status.info;
			this.hasLinkContext.set(!!status.info.link);
			this.connectionStateContext.set('connected');
			void this.remoteTunnelService.getMode().then(m => {
				if (m.active) {
					this.expiredSessions.delete(m.session.sessionId);
				}
			});
		}
	}

	private async tryRecoverTunnelSession(failedSession: IRemoteTunnelSession): Promise<void> {
		const now = Date.now();
		if (this._recoveringSessionId === failedSession.sessionId || (now - this._lastRecoveryTime < 5000)) {
			return;
		}
		this._recoveringSessionId = failedSession.sessionId;
		this._lastRecoveryTime = now;
		try {
			const mode = await this.remoteTunnelService.getMode();
			if (!mode.active || mode.session.sessionId !== failedSession.sessionId) {
				return;
			}
			this.expiredSessions.delete(failedSession.sessionId);
			const token = await this.getSessionToken(mode.session);
			if (token && token !== failedSession.token) {
				this.logger.info(`Acquired refreshed token for session ${failedSession.sessionId}, restarting tunnel...`);
				await this.remoteTunnelService.startTunnel({
					...mode,
					session: { ...mode.session, token }
				});
			} else {
				this.expiredSessions.add(failedSession.sessionId);
			}
		} catch (err) {
			this.logger.error('Failed to recover remote tunnel session', err);
			this.expiredSessions.add(failedSession.sessionId);
		} finally {
			this._recoveringSessionId = undefined;
		}
	}

	private async handleSessionsChanged(e: { providerId: string; label: string; event: AuthenticationSessionsChangeEvent }): Promise<void> {
		const updatedSessions = [...(e.event.added ?? []), ...(e.event.changed ?? [])];
		for (const session of updatedSessions) {
			this.expiredSessions.delete(session.id);
		}

		const mode = await this.remoteTunnelService.getMode();
		if (!mode.active) {
			return;
		}

		if (e.event.removed?.some(s => s.id === mode.session.sessionId)) {
			this.logger.info(`Active session ${mode.session.sessionId} removed, stopping tunnel...`);
			await this.remoteTunnelService.stopTunnel();
			return;
		}

		const matching = updatedSessions.find(s => s.id === mode.session.sessionId);
		if (matching) {
			const token = matching.accessToken || matching.idToken;
			const currentStatus = await this.remoteTunnelService.getTunnelStatus();
			if (token && (token !== mode.session.token || currentStatus.type === 'disconnected')) {
				this.logger.info(`Session ${matching.id} updated from authentication provider, restarting tunnel...`);
				await this.remoteTunnelService.startTunnel({
					...mode,
					session: { ...mode.session, token }
				});
			}
		}
	}

	private async recommendRemoteExtensionIfNeeded() {
		await this.extensionService.whenInstalledExtensionsRegistered();

		const remoteExtension = this.serverConfiguration.extension;
		const shouldRecommend = async () => {
			if (this.storageService.getBoolean(REMOTE_TUNNEL_EXTENSION_RECOMMENDED_KEY, StorageScope.APPLICATION)) {
				return false;
			}
			if (await this.extensionService.getExtension(remoteExtension.extensionId)) {
				return false;
			}
			const usedOnHostMessage = this.storageService.get(REMOTE_TUNNEL_USED_STORAGE_KEY, StorageScope.APPLICATION);
			if (!usedOnHostMessage) {
				return false;
			}
			let usedTunnelName: string | undefined;
			try {
				const message = JSON.parse(usedOnHostMessage);
				if (!isObject(message)) {
					return false;
				}
				const { hostName, timeStamp } = message as UsedOnHostMessage;
				if (!isString(hostName)! || !isNumber(timeStamp) || new Date().getTime() > timeStamp + REMOTE_TUNNEL_EXTENSION_TIMEOUT) {
					return false;
				}
				usedTunnelName = hostName;
			} catch (_) {
				// problems parsing the message, likly the old message format
				return false;
			}
			const currentTunnelName = await this.remoteTunnelService.getTunnelName();
			if (!currentTunnelName || currentTunnelName === usedTunnelName) {
				return false;
			}
			return usedTunnelName;
		};
		const recommed = async () => {
			const usedOnHost = await shouldRecommend();
			if (!usedOnHost) {
				return false;
			}
			this.notificationService.notify({
				severity: Severity.Info,
				priority: NotificationPriority.OPTIONAL,
				message:
					localize(
						{
							key: 'recommend.remoteExtension',
							comment: ['{0} will be a tunnel name, {1} will the link address to the web UI, {6} an extension name. [label](command:commandId) is a markdown link. Only translate the label, do not modify the format']
						},
						"Tunnel '{0}' is available for remote access. The {1} extension can be used to connect to it.",
						usedOnHost, remoteExtension.friendlyName
					),
				actions: {
					primary: [
						toAction({
							id: 'showExtension', label: localize('action.showExtension', "Show Extension"), run: () => {
								return this.commandService.executeCommand('workbench.extensions.action.showExtensionsWithIds', [remoteExtension.extensionId]);
							}
						}),
						toAction({
							id: 'doNotShowAgain', label: localize('action.doNotShowAgain', "Do not show again"), run: () => {
								this.storageService.store(REMOTE_TUNNEL_EXTENSION_RECOMMENDED_KEY, true, StorageScope.APPLICATION, StorageTarget.USER);
							}
						}),
					]
				}
			});
			return true;
		};
		if (await shouldRecommend()) {
			const disposables = this._register(new DisposableStore());
			disposables.add(this.storageService.onDidChangeValue(StorageScope.APPLICATION, REMOTE_TUNNEL_USED_STORAGE_KEY, disposables)(async () => {
				const success = await recommed();
				if (success) {
					disposables.dispose();
				}
			}));
		}
	}

	private async initialize(): Promise<void> {
		const [mode, status] = await Promise.all([
			this.remoteTunnelService.getMode(),
			this.remoteTunnelService.getTunnelStatus(),
		]);

		this.handleTunnelStatusUpdate(status);

		if (mode.active && mode.session.token) {
			return; // already initialized, token available
		}

		const doInitialStateDiscovery = async (progress?: IProgress<IProgressStep>) => {
			const listener = progress && this.remoteTunnelService.onDidChangeTunnelStatus(status => {
				switch (status.type) {
					case 'connecting':
						if (status.progress) {
							progress.report({ message: status.progress });
						}
						break;
				}
			});
			let newSession: IRemoteTunnelSession | undefined;
			if (mode.active) {
				const token = await this.getSessionToken(mode.session);
				if (token) {
					newSession = { ...mode.session, token };
				}
			}
			const status = await this.remoteTunnelService.initialize(mode.active && newSession ? { ...mode, session: newSession } : INACTIVE_TUNNEL_MODE);
			listener?.dispose();

			if (status.type === 'connected') {
				this.connectionInfo = status.info;
				this.connectionStateContext.set('connected');
				return;
			}
		};


		const hasUsed = this.storageService.getBoolean(REMOTE_TUNNEL_HAS_USED_BEFORE, StorageScope.APPLICATION, false);

		if (hasUsed) {
			await this.progressService.withProgress(
				{
					location: ProgressLocation.Window,
					title: NotificationText.link(localize('initialize.progress.titleLabel', "Looking for remote tunnel"), `command:${RemoteTunnelCommandIds.showLog}`),
				},
				doInitialStateDiscovery
			);
		} else {
			doInitialStateDiscovery(undefined);
		}
	}

	private getPreferredTokenFromSession(session: ExistingSessionItem) {
		return session.session.accessToken || session.session.idToken;
	}

	/**
	 * How this computer is shared as a GitHub environment, which stops tunnels other than one shared next to it with the
	 * environment's GitHub account, the one its clients connect with: `undefined` when it isn't, and an `accountId` once
	 * the environment is registered with that account.
	 */
	private getGitHubEnvironmentSharing(): { readonly accountId: string | undefined } | undefined {
		if (!isGitHubEnvironmentBackend(this.configurationService.getValue<AgentHostRemoteConnectionsBackend>(AgentHostRemoteConnectionsSettingId)) || !this.missionControlSharingService.enabled.get()) {
			return undefined;
		}
		return { accountId: this.missionControlSharingService.state.get() === 'enabled' ? this.missionControlSharingService.accountId : undefined };
	}

	private async startTunnel(asService: boolean, authenticationProviderId?: 'github', gitHubEnvironmentAccountId?: string): Promise<ConnectionInfo | 'canceled' | undefined> {
		if (this.connectionInfo) {
			return this.connectionInfo;
		}

		this.storageService.store(REMOTE_TUNNEL_HAS_USED_BEFORE, true, StorageScope.APPLICATION, StorageTarget.MACHINE);

		let startedNextToGitHubEnvironment = false;
		let connected = false;
		try {
			let tokenProblems = false;
			for (let i = 0; i < INVALID_TOKEN_RETRIES; i++) {
				tokenProblems = false;

				const authenticationSession = await this.getAuthenticationSession(authenticationProviderId, gitHubEnvironmentAccountId);
				if (authenticationSession === 'canceled') {
					this.logger.info('Account selection canceled, not starting tunnel');
					return 'canceled';
				}
				if (authenticationSession === undefined) {
					this.logger.info('No authentication session available, not starting tunnel');
					return undefined;
				}
				const sharing = this.getGitHubEnvironmentSharing();
				if ((sharing !== undefined) !== (gitHubEnvironmentAccountId !== undefined) || sharing?.accountId !== gitHubEnvironmentAccountId) {
					// Otherwise the tunnel would be stopped, or replace how this computer is shared now.
					this.logger.info('Sharing changed while choosing an account, not starting tunnel');
					this.notificationService.info(localize('startTunnel.sharingChanged', "Remote Tunnel Access wasn't turned on because the way this computer is shared changed in the meantime. Try again."));
					return 'canceled';
				}

				const result = await this.progressService.withProgress(
					{
						location: ProgressLocation.Notification,
						title: NotificationText.link(localize('startTunnel.progress.titleLabel', "Starting remote tunnel"), `command:${RemoteTunnelCommandIds.showLog}`),
					},
					(progress: IProgress<IProgressStep>) => {
						return new Promise<ConnectionInfo | undefined>((s, e) => {
							let completed = false;
							const listener = this.remoteTunnelService.onDidChangeTunnelStatus(status => {
								switch (status.type) {
									case 'connecting':
										if (status.progress) {
											progress.report({ message: status.progress });
										}
										break;
									case 'connected':
										listener.dispose();
										completed = true;
										s(status.info);
										if (status.serviceInstallFailed) {
											this.notificationService.notify({
												severity: Severity.Warning,
												message: NotificationText.format(
													localize('remoteTunnel.serviceInstallFailedLinked', "Installation as a service failed, and we fell back to running the tunnel for this session. See the {0} for details."),
													NotificationText.link(localize('remoteTunnel.errorLogLink', "error log"), `command:${RemoteTunnelCommandIds.showLog}`),
												),
											});
										}
										break;
									case 'disconnected':
										listener.dispose();
										completed = true;
										tokenProblems = !!status.onTokenFailed;
										s(undefined);
										break;
								}
							});
							const token = this.getPreferredTokenFromSession(authenticationSession);
							const account: IRemoteTunnelSession = { sessionId: authenticationSession.session.id, token, providerId: authenticationSession.providerId, accountLabel: authenticationSession.session.account.label };
							// A tunnel next to the GitHub environment keeps a tunnel that already runs, e.g. one started for its clients.
							startedNextToGitHubEnvironment ||= gitHubEnvironmentAccountId !== undefined;
							const started = gitHubEnvironmentAccountId !== undefined
								? this.remoteTunnelService.startSecondaryTunnel(account)
								: this.remoteTunnelService.startTunnel({ active: true, asService, session: account });
							started.then(status => {
								if (!completed && (status.type === 'connected' || status.type === 'disconnected')) {
									listener.dispose();
									if (status.type === 'connected') {
										s(status.info);
									} else {
										tokenProblems = !!status.onTokenFailed;
										s(undefined);
									}
								}
							});
						});
					}
				);
				if (result || !tokenProblems) {
					connected = !!result;
					return result;
				}
			}
			return undefined;
		} finally {
			if (startedNextToGitHubEnvironment && !connected) {
				// Its tunnel disconnected; doesn't leave the computer shared through it, unless another request started it
				// again in the meantime, e.g. for a client of the GitHub environment.
				try {
					await this.remoteTunnelService.stopSecondaryTunnel({ onlyIfDisconnected: true });
				} catch (error) {
					this.logger.error(error);
				}
			}
		}
	}

	/** Resolves to `'canceled'` when the account picker is dismissed without choosing an account, or the user declines to sign in. */
	private async getAuthenticationSession(authenticationProviderId?: 'github', accountId?: string): Promise<ExistingSessionItem | 'canceled' | undefined> {
		if (authenticationProviderId) {
			return this.getAuthenticationSessionForProvider(authenticationProviderId, accountId);
		}

		const authenticationProviders = await this.getAuthenticationProviders();
		const sessions = await this.getAllSessions(authenticationProviders);
		const disposables = new DisposableStore();
		const quickpick = disposables.add(this.quickInputService.createQuickPick<ExistingSessionItem | AuthenticationProviderOption | IQuickPickItem>({ useSeparators: true }));
		quickpick.ok = false;
		quickpick.placeholder = localize('accountPreference.placeholder', "Sign in to an account to enable remote access");
		quickpick.ignoreFocusOut = true;
		quickpick.items = await this.createQuickpickItems(sessions, authenticationProviders);

		return new Promise((resolve, reject) => {
			disposables.add(quickpick.onDidHide((e) => {
				// Accepting an item resolves first, so this only takes effect when the picker was dismissed.
				resolve('canceled');
				disposables.dispose();
			}));

			disposables.add(quickpick.onDidAccept(async (e) => {
				const selection = quickpick.selectedItems[0];
				if ('provider' in selection) {
					const session = await this.authenticationService.createSession(selection.provider.id, selection.provider.scopes);
					resolve(this.createExistingSessionItem(session, selection.provider.id));
				} else if ('session' in selection) {
					resolve(selection);
				} else {
					resolve(undefined);
				}
				quickpick.hide();
			}));

			quickpick.show();
		});
	}

	/**
	 * Resolves to `'canceled'` when the user declines to sign in, or, with an `accountId`, signs in with another account.
	 */
	private async getAuthenticationSessionForProvider(providerId: 'github', accountId?: string): Promise<ExistingSessionItem | 'canceled' | undefined> {
		const provider = (await this.getAuthenticationProviders()).find(provider => provider.id === providerId);
		if (!provider) {
			return undefined;
		}

		const session = (await this.getAllSessions([provider])).find(session => accountId === undefined || session.session.account.id === accountId);
		if (session) {
			return session;
		}

		if (!await this.confirmGitHubSignIn(provider, accountId)) {
			return 'canceled';
		}

		const account = accountId !== undefined ? (await this.authenticationService.getAccounts(provider.id)).find(account => account.id === accountId) : undefined;
		const created = await this.authenticationService.createSession(provider.id, provider.scopes, account ? { account } : undefined);
		if (accountId !== undefined && created.account.id !== accountId) {
			this.notificationService.error(localize('signIn.github.otherAccount', "Remote Tunnel Access wasn't turned on because you signed in with {0}. Sign in with the GitHub account that this computer is shared with as a GitHub environment.", created.account.label));
			return 'canceled';
		}
		return this.createExistingSessionItem(created, provider.id);
	}

	/**
	 * Explains why sharing needs a GitHub sign-in before the browser opens for it, and resolves to
	 * whether the user wants to continue. With an `accountId`, only that account's sign-in counts.
	 */
	private async confirmGitHubSignIn(provider: IAuthenticationProvider, accountId?: string): Promise<boolean> {
		const isAccount = (id: string) => accountId === undefined || id === accountId;
		// Sessions with the tunnel scopes that `getAllSessions` skipped were rejected by the tunnel service.
		const hasRejectedSession = (await this.authenticationService.getSessions(provider.id, provider.scopes)).some(session => isAccount(session.account.id));
		const isSignedIn = !hasRejectedSession && (await this.authenticationService.getAccounts(provider.id)).some(account => isAccount(account.id));
		const { confirmed } = await this.dialogService.confirm({
			type: 'info',
			message: localize('signIn.github.message', "Sign in with GitHub to share this computer?"),
			detail: hasRejectedSession
				? localize('signIn.github.rejected', "Dev tunnels use your GitHub account so that only you can connect to this computer. Your current sign-in no longer works for dev tunnels, so your browser will open for you to sign in again.")
				: isSignedIn
					? localize('signIn.github.permissions', "Dev tunnels use your GitHub account so that only you can connect to this computer. You're signed in, but dev tunnels also need permission to read your email address and organizations. Your browser will open for you to allow this.")
					: localize('signIn.github.signIn', "Dev tunnels use your GitHub account so that only you can connect to this computer. Your browser will open for you to sign in."),
			primaryButton: localize({ key: 'signIn.github.button', comment: ['&& denotes a mnemonic'] }, "&&Sign In"),
		});
		return confirmed;
	}

	private createExistingSessionItem(session: AuthenticationSession, providerId: string): ExistingSessionItem {
		return {
			label: session.account.label,
			description: this.authenticationService.getProvider(providerId).label,
			session,
			providerId
		};
	}

	private async createQuickpickItems(sessions: ExistingSessionItem[], authenticationProviders: readonly IAuthenticationProvider[]): Promise<(ExistingSessionItem | AuthenticationProviderOption | IQuickPickSeparator | IQuickPickItem & { canceledAuthentication: boolean })[]> {
		const options: (ExistingSessionItem | AuthenticationProviderOption | IQuickPickSeparator | IQuickPickItem & { canceledAuthentication: boolean })[] = [];

		if (sessions.length) {
			options.push({ type: 'separator', label: localize('signed in', "Signed In") });
			options.push(...sessions);
			options.push({ type: 'separator', label: localize('others', "Others") });
		}

		for (const authenticationProvider of authenticationProviders) {
			const signedInForProvider = sessions.some(account => account.providerId === authenticationProvider.id);
			const provider = this.authenticationService.getProvider(authenticationProvider.id);
			if (!signedInForProvider || provider.supportsMultipleAccounts) {
				options.push({ label: localize({ key: 'sign in using account', comment: ['{0} will be a auth provider (e.g. Github)'] }, "Sign in with {0}", provider.label), provider: authenticationProvider });
			}
		}

		return options;
	}

	/**
	 * Returns all authentication sessions available from {@link getAuthenticationProviders}.
	 */
	private async getAllSessions(authenticationProviders?: readonly IAuthenticationProvider[]): Promise<ExistingSessionItem[]> {
		const accounts = new Map<string, ExistingSessionItem>();
		const currentAccount = await this.remoteTunnelService.getMode();
		let currentSession: ExistingSessionItem | undefined;

		for (const provider of authenticationProviders ?? await this.getAuthenticationProviders()) {
			const sessions = await this.authenticationService.getSessions(provider.id, provider.scopes);

			for (const session of sessions) {
				if (!this.expiredSessions.has(session.id)) {
					const item = this.createExistingSessionItem(session, provider.id);
					accounts.set(item.session.account.id, item);
					if (currentAccount.active && currentAccount.session.sessionId === session.id) {
						currentSession = item;
					}
				}
			}
		}

		if (currentSession !== undefined) {
			accounts.set(currentSession.session.account.id, currentSession);
		}

		return [...accounts.values()];
	}

	private async getSessionToken(session: IRemoteTunnelSession | undefined): Promise<string | undefined> {
		if (session) {
			const sessionItem = (await this.getAllSessions()).find(s => s.session.id === session.sessionId);
			if (sessionItem) {
				return this.getPreferredTokenFromSession(sessionItem);
			}
		}
		return undefined;
	}

	/**
	 * Returns all authentication providers which can be used to authenticate
	 * to the remote storage service, based on product.json configuration
	 * and registered authentication providers.
	 */
	private async getAuthenticationProviders(): Promise<IAuthenticationProvider[]> {
		// Get the list of authentication providers configured in product.json
		const authenticationProviders = this.serverConfiguration.authenticationProviders;
		const configuredAuthenticationProviders = Object.keys(authenticationProviders).reduce<IAuthenticationProvider[]>((result, id) => {
			result.push({ id, scopes: authenticationProviders[id].scopes });
			return result;
		}, []);

		// Filter out anything that isn't currently available through the authenticationService
		const availableAuthenticationProviders = this.authenticationService.declaredProviders;

		return configuredAuthenticationProviders.filter(({ id }) => availableAuthenticationProviders.some(provider => provider.id === id));
	}

	private registerCommands() {
		const that = this;

		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: RemoteTunnelCommandIds.turnOn,
					title: RemoteTunnelCommandLabels.turnOn,
					category: REMOTE_TUNNEL_CATEGORY,
					precondition: ContextKeyExpr.equals(REMOTE_TUNNEL_CONNECTION_STATE_KEY, 'disconnected'),
					menu: [{
						id: MenuId.CommandPalette,
					},
					{
						id: MenuId.AccountsContext,
						group: '2_remoteTunnel',
						when: ContextKeyExpr.equals(REMOTE_TUNNEL_CONNECTION_STATE_KEY, 'disconnected'),
					}]
				});
			}

			async run(accessor: ServicesAccessor, options?: IRemoteTunnelStartOptions): Promise<RemoteTunnelStartResult> {
				const notificationService = accessor.get(INotificationService);
				const clipboardService = accessor.get(IClipboardService);
				const commandService = accessor.get(ICommandService);
				const storageService = accessor.get(IStorageService);
				const dialogService = accessor.get(IDialogService);
				const quickInputService = accessor.get(IQuickInputService);
				const productService = accessor.get(IProductService);

				const didNotifyPreview = storageService.getBoolean(REMOTE_TUNNEL_PROMPTED_PREVIEW_STORAGE_KEY, StorageScope.APPLICATION, false);
				if (!didNotifyPreview) {
					const { confirmed } = await dialogService.confirm({
						message: localize('tunnel.preview', 'Remote Tunnels is currently in preview. Please report any problems using the "Help: Report Issue" command.'),
						primaryButton: localize({ key: 'enable', comment: ['&& denotes a mnemonic'] }, '&&Enable')
					});
					if (!confirmed) {
						return 'canceled';
					}

					storageService.store(REMOTE_TUNNEL_PROMPTED_PREVIEW_STORAGE_KEY, true, StorageScope.APPLICATION, StorageTarget.USER);
				}

				// While this computer is shared as a GitHub environment, which stops other tunnels, the tunnel runs next to it
				// with its GitHub account and turns off with it, so it doesn't run as a service.
				const gitHubEnvironment = that.getGitHubEnvironmentSharing();
				if (gitHubEnvironment && gitHubEnvironment.accountId === undefined) {
					notificationService.info(localize('turnOn.gitHubEnvironmentPending', "Remote Tunnel Access wasn't turned on because sharing this computer as a GitHub environment hasn't finished. Try again once it is shared."));
					return 'canceled';
				}
				const gitHubEnvironmentAccountId = gitHubEnvironment?.accountId;
				const asService = options?.showServiceOption === false || gitHubEnvironmentAccountId !== undefined
					? false
					: await new Promise<boolean | undefined>(resolve => {
						const disposables = new DisposableStore();
						const quickPick = disposables.add(quickInputService.createQuickPick<IQuickPickItem & { service: boolean }>());
						quickPick.placeholder = localize('tunnel.enable.placeholder', 'Select how you want to enable access');
						quickPick.items = [
							{ service: false, label: localize('tunnel.enable.session', 'Turn on for this session'), description: localize('tunnel.enable.session.description', 'Run whenever {0} is open', productService.nameShort) },
							{ service: true, label: localize('tunnel.enable.service', 'Install as a service'), description: localize('tunnel.enable.service.description', 'Run whenever you\'re logged in') }
						];
						disposables.add(quickPick.onDidAccept(() => {
							resolve(quickPick.selectedItems[0]?.service);
							quickPick.hide();
						}));
						disposables.add(quickPick.onDidHide(() => {
							disposables.dispose();
							resolve(undefined);
						}));
						quickPick.show();
					});

				if (asService === undefined) {
					return 'canceled';
				}

				const connectionInfo = await that.startTunnel(/* installAsService= */ asService, gitHubEnvironmentAccountId !== undefined ? 'github' : options?.authenticationProviderId, gitHubEnvironmentAccountId);
				if (connectionInfo === 'canceled') {
					return 'canceled';
				}

				if (connectionInfo) {
					if (options?.showSuccessNotification !== false) {
						const remoteExtension = that.serverConfiguration.extension;
						const configureLabel = localize('progress.turnOn.configureLink', "configure");
						const turnOffLink = NotificationText.link(localize('progress.turnOn.turnOffLink', "turn off"), `command:${RemoteTunnelCommandIds.turnOff}`);
						if (connectionInfo.link && connectionInfo.domain) {
							const linkToOpen = that.getLinkToOpen(connectionInfo.link);
							notificationService.notify({
								severity: Severity.Info,
								message: NotificationText.format(
									localize(
										{
											key: 'progress.turnOn.finalLinked',
											comment: ['{0} is a link with the tunnel name, {1} a link to the web UI, {2} a link with an extension name, {3} a configure link, and {4} a turn off link.']
										},
										"You can now access this machine anywhere via the secure tunnel {0}. To connect via a different machine, use the generated {1} link or use the {2} extension in the desktop or web. You can {3} or {4} this access via the VS Code Accounts menu."
									),
									NotificationText.link(connectionInfo.tunnelName, `command:${RemoteTunnelCommandIds.configure}`),
									NotificationText.link(connectionInfo.domain, linkToOpen.toString(false)),
									NotificationText.link(remoteExtension.friendlyName, 'https://code.visualstudio.com/docs/remote/tunnels'),
									NotificationText.link(configureLabel, `command:${RemoteTunnelCommandIds.manage}`),
									turnOffLink,
								),
								actions: {
									primary: [
										toAction({ id: 'copyToClipboard', label: localize('action.copyToClipboard', "Copy Browser Link to Clipboard"), run: () => clipboardService.writeText(linkToOpen.toString(true)) }),
										toAction({
											id: 'showExtension', label: localize('action.showExtension', "Show Extension"), run: () => {
												return commandService.executeCommand('workbench.extensions.action.showExtensionsWithIds', [remoteExtension.extensionId]);
											}
										})
									]
								}
							});
						} else {
							notificationService.notify({
								severity: Severity.Info,
								message: NotificationText.format(
									localize('progress.turnOn.final.noLinkLinked', "Remote Tunnel Access is enabled for {0}. You can {1} or {2} this access via the VS Code Accounts menu."),
									connectionInfo.tunnelName, NotificationText.link(configureLabel, `command:${RemoteTunnelCommandIds.configure}`), turnOffLink
								),
							});
						}
					}
					const usedOnHostMessage: UsedOnHostMessage = { hostName: connectionInfo.tunnelName, timeStamp: new Date().getTime() };
					storageService.store(REMOTE_TUNNEL_USED_STORAGE_KEY, JSON.stringify(usedOnHostMessage), StorageScope.APPLICATION, StorageTarget.USER);
				} else {
					notificationService.notify({
						severity: Severity.Info,
						message: localize('progress.turnOn.failed',
							"Unable to turn on the remote tunnel access. Check the Remote Tunnel Service log for details."),
					});
					await commandService.executeCommand(RemoteTunnelCommandIds.showLog);
				}
				return 'completed';
			}

		}));

		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: RemoteTunnelCommandIds.manage,
					title: localize('remoteTunnel.actions.manage.on.v2', 'Remote Tunnel Access is On'),
					category: REMOTE_TUNNEL_CATEGORY,
					menu: [{
						id: MenuId.AccountsContext,
						group: '2_remoteTunnel',
						when: ContextKeyExpr.equals(REMOTE_TUNNEL_CONNECTION_STATE_KEY, 'connected'),
					}]
				});
			}

			async run() {
				that.showManageOptions();
			}
		}));

		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: RemoteTunnelCommandIds.rename,
					title: localize2('remoteTunnel.actions.rename', 'Rename Tunnel'),
					category: REMOTE_TUNNEL_CATEGORY,
					menu: [{
						id: MenuId.CommandPalette,
						when: ContextKeyExpr.notEquals(REMOTE_TUNNEL_CONNECTION_STATE_KEY, ''),
					}]
				});
			}

			async run(accessor: ServicesAccessor) {
				await promptToRenameRemoteTunnel(
					accessor.get(IQuickInputService),
					accessor.get(IConfigurationService),
					that.connectionInfo?.tunnelName ?? await that.remoteTunnelService.getTunnelName(),
				);
			}
		}));

		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: RemoteTunnelCommandIds.connecting,
					title: localize('remoteTunnel.actions.manage.connecting', 'Remote Tunnel Access is Connecting'),
					category: REMOTE_TUNNEL_CATEGORY,
					menu: [{
						id: MenuId.AccountsContext,
						group: '2_remoteTunnel',
						when: ContextKeyExpr.equals(REMOTE_TUNNEL_CONNECTION_STATE_KEY, 'connecting'),
					}]
				});
			}

			async run() {
				that.showManageOptions();
			}
		}));


		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: RemoteTunnelCommandIds.turnOff,
					title: RemoteTunnelCommandLabels.turnOff,
					category: REMOTE_TUNNEL_CATEGORY,
					precondition: ContextKeyExpr.notEquals(REMOTE_TUNNEL_CONNECTION_STATE_KEY, 'disconnected'),
					menu: [{
						id: MenuId.CommandPalette,
						when: ContextKeyExpr.notEquals(REMOTE_TUNNEL_CONNECTION_STATE_KEY, ''),
					}]
				});
			}

			async run() {
				const message =
					that.connectionInfo?.isAttached ?
						localize('remoteTunnel.turnOffAttached.confirm', 'Do you want to turn off Remote Tunnel Access? This will also stop the service that was started externally.') :
						localize('remoteTunnel.turnOff.confirm', 'Do you want to turn off Remote Tunnel Access?');

				const { confirmed } = await that.dialogService.confirm({ message });
				if (confirmed) {
					await that.remoteTunnelService.stopTunnel();
				}
			}
		}));

		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: RemoteTunnelCommandIds.showLog,
					title: RemoteTunnelCommandLabels.showLog,
					category: REMOTE_TUNNEL_CATEGORY,
					menu: [{
						id: MenuId.CommandPalette,
						when: ContextKeyExpr.notEquals(REMOTE_TUNNEL_CONNECTION_STATE_KEY, ''),
					}]
				});
			}

			async run(accessor: ServicesAccessor) {
				const outputService = accessor.get(IOutputService);
				outputService.showChannel(LOG_ID);
			}
		}));

		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: RemoteTunnelCommandIds.configure,
					title: RemoteTunnelCommandLabels.configure,
					category: REMOTE_TUNNEL_CATEGORY,
					menu: [{
						id: MenuId.CommandPalette,
						when: ContextKeyExpr.notEquals(REMOTE_TUNNEL_CONNECTION_STATE_KEY, ''),
					}]
				});
			}

			async run(accessor: ServicesAccessor) {
				const preferencesService = accessor.get(IPreferencesService);
				preferencesService.openSettings({ query: CONFIGURATION_KEY_PREFIX });
			}
		}));

		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: RemoteTunnelCommandIds.copyToClipboard,
					title: RemoteTunnelCommandLabels.copyToClipboard,
					category: REMOTE_TUNNEL_CATEGORY,
					precondition: ContextKeyExpr.and(
						ContextKeyExpr.equals(REMOTE_TUNNEL_CONNECTION_STATE_KEY, 'connected'),
						REMOTE_TUNNEL_HAS_LINK.isEqualTo(true),
					),
					menu: [{
						id: MenuId.CommandPalette,
						when: ContextKeyExpr.and(
							ContextKeyExpr.equals(REMOTE_TUNNEL_CONNECTION_STATE_KEY, 'connected'),
							REMOTE_TUNNEL_HAS_LINK.isEqualTo(true),
						),
					}]
				});
			}

			async run(accessor: ServicesAccessor) {
				const clipboardService = accessor.get(IClipboardService);
				if (that.connectionInfo?.link) {
					const linkToOpen = that.getLinkToOpen(that.connectionInfo.link);
					clipboardService.writeText(linkToOpen.toString(true));
				}

			}
		}));

		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: RemoteTunnelCommandIds.learnMore,
					title: RemoteTunnelCommandLabels.learnMore,
					category: REMOTE_TUNNEL_CATEGORY,
					menu: []
				});
			}

			async run(accessor: ServicesAccessor) {
				const openerService = accessor.get(IOpenerService);
				await openerService.open('https://aka.ms/vscode-server-doc');
			}
		}));
	}

	private getLinkToOpen(link: string): URI {
		const workspace = this.workspaceContextService.getWorkspace();
		const folders = workspace.folders;
		let resource;
		if (folders.length === 1) {
			resource = folders[0].uri;
		} else if (workspace.configuration && !isUntitledWorkspace(workspace.configuration, this.environmentService)) {
			resource = workspace.configuration;
		}
		const tunnelLink = URI.parse(link);
		if (resource?.scheme === Schemas.file) {
			return joinPath(tunnelLink, resource.path);
		}
		return joinPath(tunnelLink, this.environmentService.userHome.path);
	}


	private async showManageOptions() {
		const account = await this.remoteTunnelService.getMode();

		return new Promise<void>((c, e) => {
			const disposables = new DisposableStore();
			const quickPick = this.quickInputService.createQuickPick({ useSeparators: true });
			quickPick.placeholder = localize('manage.placeholder', 'Select a command to invoke');
			disposables.add(quickPick);
			const items: Array<QuickPickItem> = [];
			items.push({ id: RemoteTunnelCommandIds.learnMore, label: RemoteTunnelCommandLabels.learnMore });
			if (this.connectionInfo) {
				quickPick.title =
					this.connectionInfo.isAttached ?
						localize({ key: 'manage.title.attached', comment: ['{0} is the tunnel name'] }, 'Remote Tunnel Access enabled for {0} (launched externally)', this.connectionInfo.tunnelName) :
						localize({ key: 'manage.title.orunning', comment: ['{0} is the tunnel name'] }, 'Remote Tunnel Access enabled for {0}', this.connectionInfo.tunnelName);

				if (this.connectionInfo.link && this.connectionInfo.domain) {
					items.push({ id: RemoteTunnelCommandIds.copyToClipboard, label: RemoteTunnelCommandLabels.copyToClipboard, description: this.connectionInfo.domain });
				}
			} else {
				quickPick.title = localize('manage.title.off', 'Remote Tunnel Access not enabled');
			}
			items.push({ id: RemoteTunnelCommandIds.showLog, label: localize('manage.showLog', 'Show Log') });
			items.push({ type: 'separator' });
			items.push({ id: RemoteTunnelCommandIds.configure, label: localize('manage.tunnelName', 'Change Tunnel Name'), description: this.connectionInfo?.tunnelName });
			items.push({ id: RemoteTunnelCommandIds.turnOff, label: RemoteTunnelCommandLabels.turnOff, description: account.active ? `${account.session.accountLabel} (${account.session.providerId})` : undefined });

			quickPick.items = items;
			disposables.add(quickPick.onDidAccept(() => {
				if (quickPick.selectedItems[0] && quickPick.selectedItems[0].id) {
					this.commandService.executeCommand(quickPick.selectedItems[0].id);
				}
				quickPick.hide();
			}));
			disposables.add(quickPick.onDidHide(() => {
				disposables.dispose();
				c();
			}));
			quickPick.show();
		});
	}
}


registerWorkbenchContribution2(RemoteTunnelWorkbenchContribution.ID, RemoteTunnelWorkbenchContribution, WorkbenchPhase.AfterRestored);

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	type: 'object',
	properties: {
		[CONFIGURATION_KEY_HOST_NAME]: {
			description: localize('remoteTunnelAccess.machineName', "The name under which the remote tunnel access is registered. If not set, the host name is used."),
			type: 'string',
			scope: ConfigurationScope.APPLICATION,
			ignoreSync: true,
			pattern: '^(\\w[\\w-]*)?$',
			patternErrorMessage: localize('remoteTunnelAccess.machineNameRegex', "The name must only consist of letters, numbers, underscore and dash. It must not start with a dash."),
			maxLength: 20,
			default: ''
		},
		[CONFIGURATION_KEY_PREVENT_SLEEP]: {
			description: localize('remoteTunnelAccess.preventSleep', "Prevent this computer from sleeping when remote tunnel access is turned on."),
			type: 'boolean',
			scope: ConfigurationScope.APPLICATION,
			default: false,
		}
	}
});

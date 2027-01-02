/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, IObservable, observableValue } from '../../../../../base/common/observable.js';
import { ITunnelApplicationConfig } from '../../../../../base/common/product.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfirmation, IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { AgentHostRemoteConnectionsBackend, AgentHostRemoteConnectionsSettingId, IMissionControlSharingService } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { INativeEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullLoggerService } from '../../../../../platform/log/common/log.js';
import { INotification, INotificationHandle, INotificationService, NotificationMessage } from '../../../../../platform/notification/common/notification.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IQuickInputHideEvent, IQuickInputService, IQuickPick, IQuickPickItem, QuickInputHideReason } from '../../../../../platform/quickinput/common/quickInput.js';
import { INACTIVE_TUNNEL_MODE, IRemoteTunnelService, type ActiveTunnelMode, type IRemoteTunnelSession, type TunnelStatus } from '../../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { InMemoryStorageService, IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IAuthenticationProvider, AuthenticationSession, AuthenticationSessionAccount, AuthenticationSessionsChangeEvent, IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { RemoteTunnelCommandIds, RemoteTunnelWorkbenchContribution } from '../../electron-browser/remoteTunnel.contribution.js';
import { NotificationService } from '../../../../services/notification/common/notificationService.js';
import { TestProgressService } from '../../../../test/browser/workbenchTestServices.js';
import { testIWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { executeToggleRemoteConnections } from '../../../../contrib/chat/electron-browser/tunnelHost.contribution.js';

const tunnelApplicationConfig: ITunnelApplicationConfig = {
	authenticationProviders: {
		github: { scopes: ['user:email'] },
	},
	editorWebUrl: '',
	extension: { extensionId: 'ms-vscode.remote-server', friendlyName: 'Remote Tunnels' },
};

const githubSession: AuthenticationSession = {
	id: 'github-session',
	accessToken: 'github-token',
	account: { id: 'github-account', label: 'GitHub Account' },
	scopes: ['user:email'],
};

class TestAuthenticationService extends mock<IAuthenticationService>() {
	override readonly declaredProviders = [{ id: 'github', label: 'GitHub' }];
	readonly requestedSessions: Array<{ providerId: string; scopes: readonly string[] | undefined }> = [];
	readonly createdSessions: Array<{ providerId: string; scopes: readonly string[]; account?: string }> = [];
	override readonly onDidChangeSessions: Event<{ providerId: string; label: string; event: AuthenticationSessionsChangeEvent }>;

	private readonly provider = new class extends mock<IAuthenticationProvider>() {
		override readonly id = 'github';
		override readonly label = 'GitHub';
		override readonly supportsMultipleAccounts = false;
	};

	constructor(
		private sessions: readonly AuthenticationSession[],
		private readonly createdSession = githubSession,
		private readonly accounts = sessions.map(session => session.account),
		onDidChangeSessions: Event<{ providerId: string; label: string; event: AuthenticationSessionsChangeEvent }> = Event.None,
	) {
		super();
		this.onDidChangeSessions = onDidChangeSessions;
	}

	setSessions(sessions: readonly AuthenticationSession[]) {
		this.sessions = sessions;
	}

	override getProvider(): IAuthenticationProvider {
		return this.provider;
	}

	override async getAccounts(): Promise<readonly AuthenticationSessionAccount[]> {
		return this.accounts;
	}

	override async getSessions(...[providerId, scopes]: Parameters<IAuthenticationService['getSessions']>): Promise<readonly AuthenticationSession[]> {
		this.requestedSessions.push({ providerId, scopes: Array.isArray(scopes) ? scopes : undefined });
		return this.sessions;
	}

	override async createSession(...[providerId, scopes, options]: Parameters<IAuthenticationService['createSession']>): Promise<AuthenticationSession> {
		this.createdSessions.push({ providerId, scopes: Array.isArray(scopes) ? scopes : [], ...(options?.account ? { account: options.account.id } : {}) });
		return this.createdSession;
	}
}

class TestQuickInputService extends mock<IQuickInputService>() {
	createQuickPickCalls = 0;

	override createQuickPick<T extends IQuickPickItem>(options: { useSeparators: true }): IQuickPick<T, { useSeparators: true }>;
	override createQuickPick<T extends IQuickPickItem>(options?: { useSeparators: boolean }): IQuickPick<T, { useSeparators: false }>;
	override createQuickPick<T extends IQuickPickItem>(): never {
		this.createQuickPickCalls++;
		throw new Error('Unexpected quick pick');
	}
}

/** Dismisses every quick pick as soon as it is shown. */
class DismissingQuickInputService extends mock<IQuickInputService>() {
	override createQuickPick<T extends IQuickPickItem>(options: { useSeparators: true }): IQuickPick<T, { useSeparators: true }>;
	override createQuickPick<T extends IQuickPickItem>(options?: { useSeparators: boolean }): IQuickPick<T, { useSeparators: false }>;
	override createQuickPick<T extends IQuickPickItem>(): IQuickPick<T, { useSeparators: true }> | IQuickPick<T, { useSeparators: false }> {
		const onDidHide = new Emitter<IQuickInputHideEvent>();
		return upcastPartial<IQuickPick<T, { useSeparators: true }>>({
			onDidHide: onDidHide.event,
			onDidAccept: Event.None,
			show: () => onDidHide.fire({ reason: QuickInputHideReason.Gesture }),
			dispose: () => onDidHide.dispose(),
		});
	}
}

class TestRemoteTunnelService extends mock<IRemoteTunnelService>() {
	override readonly onDidChangeTunnelStatus: Event<TunnelStatus>;
	override readonly onDidChangeMode = Event.None;
	override readonly onDidTokenFailed: Event<IRemoteTunnelSession | undefined>;
	readonly startedModes: ActiveTunnelMode[] = [];
	readonly stoppedModes: boolean[] = [];
	activeMode: ActiveTunnelMode | { active: false } = INACTIVE_TUNNEL_MODE;
	tunnelStatus: TunnelStatus = { type: 'disconnected' };

	constructor(
		onDidChangeTunnelStatus: Event<TunnelStatus> = Event.None,
		onDidTokenFailed: Event<IRemoteTunnelSession | undefined> = Event.None,
	) {
		super();
		this.onDidChangeTunnelStatus = onDidChangeTunnelStatus;
		this.onDidTokenFailed = onDidTokenFailed;
	}

	override async getMode() {
		return this.activeMode;
	}

	override async getTunnelStatus(): Promise<TunnelStatus> {
		return this.tunnelStatus;
	}

	override async initialize(): Promise<TunnelStatus> {
		return this.tunnelStatus;
	}

	override async startTunnel(mode: ActiveTunnelMode): Promise<TunnelStatus> {
		this.startedModes.push(mode);
		this.activeMode = mode;
		this.tunnelStatus = {
			type: 'connected',
			info: { tunnelName: 'test-tunnel', isAttached: false },
			serviceInstallFailed: false,
		};
		return this.tunnelStatus;
	}

	override async stopTunnel(): Promise<void> {
		this.stoppedModes.push(true);
		this.activeMode = INACTIVE_TUNNEL_MODE;
		this.tunnelStatus = { type: 'disconnected' };
	}

	readonly startedSecondarySessions: IRemoteTunnelSession[] = [];
	/** The status a tunnel next to the GitHub environment starts with. */
	secondaryStatus: TunnelStatus = { type: 'connected', info: { tunnelName: 'test-tunnel', isAttached: false }, serviceInstallFailed: false };
	readonly stoppedSecondary: Array<{ readonly unlessConnected?: boolean; readonly onlyIfDisconnected?: boolean } | undefined> = [];

	override async startSecondaryTunnel(session: IRemoteTunnelSession): Promise<TunnelStatus> {
		this.startedSecondarySessions.push(session);
		return this.secondaryStatus;
	}

	override async stopSecondaryTunnel(options?: { readonly unlessConnected?: boolean; readonly onlyIfDisconnected?: boolean }): Promise<void> {
		this.stoppedSecondary.push(options);
	}

	override async getTunnelName(): Promise<string | undefined> {
		return undefined;
	}
}

class TestEnvironmentService extends mock<INativeEnvironmentService>() {
	override readonly logsHome = URI.parse('test:///logs');
	override readonly userHome = URI.file('/test/home');
}

class TestExtensionService extends mock<IExtensionService>() {
	override async whenInstalledExtensionsRegistered(): Promise<boolean> {
		return true;
	}

	override async getExtension() {
		return undefined;
	}
}

class TestDialogService extends mock<IDialogService>() {
	override async confirm() { return { confirmed: true }; }
}

/** Records the details of the confirmations it shows and answers them with {@link confirmed}. */
class RecordingDialogService extends mock<IDialogService>() {
	readonly details: IConfirmation['detail'][] = [];

	constructor(private readonly confirmed: boolean) {
		super();
	}

	override async confirm(confirmation: IConfirmation) {
		this.details.push(confirmation.detail);
		return { confirmed: this.confirmed };
	}
}
class TestCommandService extends mock<ICommandService>() { }
class TestWorkspaceContextService extends mock<IWorkspaceContextService>() {
	override getWorkspace() { return testIWorkspace({ id: 'test', folders: [] }); }
}
class TestNotificationService extends mock<INotificationService>() { }

/** How this computer is shared as a GitHub environment. */
interface ITestGitHubEnvironment {
	readonly backend: AgentHostRemoteConnectionsBackend;
	readonly enabled: IObservable<boolean>;
	/** Defaults to registered. */
	readonly state?: IObservable<'disabled' | 'connecting' | 'enabled'>;
	readonly accountId?: string;
}

function createContribution(store: Pick<DisposableStore, 'add'>, authenticationService: TestAuthenticationService, quickInputService: IQuickInputService, remoteTunnelService: TestRemoteTunnelService, dialogService: IDialogService = new TestDialogService(), gitHubEnvironment: ITestGitHubEnvironment = { backend: 'devTunnel', enabled: constObservable(false) }, notificationService: INotificationService = new TestNotificationService()): RemoteTunnelWorkbenchContribution {
	return store.add(new RemoteTunnelWorkbenchContribution(
		authenticationService,
		dialogService,
		new TestExtensionService(),
		store.add(new MockContextKeyService()),
		new class extends mock<IProductService>() {
			override readonly tunnelApplicationName = 'Code';
			override readonly tunnelApplicationConfig = tunnelApplicationConfig;
		},
		store.add(new InMemoryStorageService()),
		store.add(new NullLoggerService()),
		quickInputService,
		new TestEnvironmentService(),
		remoteTunnelService,
		new TestCommandService(),
		new TestWorkspaceContextService(),
		new TestProgressService(),
		notificationService,
		new TestConfigurationService({ [AgentHostRemoteConnectionsSettingId]: gitHubEnvironment.backend }),
		new class extends mock<IMissionControlSharingService>() {
			override readonly enabled = gitHubEnvironment.enabled;
			override readonly state = gitHubEnvironment.state ?? constObservable('enabled');
			override readonly accountId = gitHubEnvironment.accountId;
			override readonly nextToDevTunnel = constObservable(false);
		}(),
	));
}

/** Runs Turn On like the Command Palette, without options that skip the service option, which it dismisses if offered. */
async function turnOnFromCommandPalette(authenticationService: TestAuthenticationService, gitHubEnvironment: ITestGitHubEnvironment, options: { readonly dialogService?: IDialogService; readonly secondaryStatus?: TunnelStatus } = {}) {
	// Each contribution registers the commands, so it is disposed before the next one.
	const disposables = new DisposableStore();
	try {
		const remoteTunnelService = new TestRemoteTunnelService();
		if (options.secondaryStatus) {
			remoteTunnelService.secondaryStatus = options.secondaryStatus;
		}
		const quickInputService = new DismissingQuickInputService();
		const notifications: string[] = [];
		const notificationService = new class extends mock<INotificationService>() {
			override info(message: NotificationMessage) { notifications.push(`info: ${message}`); }
			override error(message: NotificationMessage) { notifications.push(`error: ${message}`); }
			override notify(notification: INotification) {
				notifications.push(`notify: ${notification.message}`);
				return upcastPartial<INotificationHandle>({});
			}
		}();
		createContribution(disposables, authenticationService, quickInputService, remoteTunnelService, options.dialogService, gitHubEnvironment, notificationService);
		const instantiation = disposables.add(new TestInstantiationService());
		instantiation.set(IStorageService, disposables.add(new InMemoryStorageService()));
		instantiation.set(INotificationService, notificationService);
		instantiation.set(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<R>(): Promise<R | undefined> { return undefined; }
		}());
		instantiation.set(IClipboardService, new class extends mock<IClipboardService>() { }());
		instantiation.set(IDialogService, new TestDialogService());
		instantiation.set(IQuickInputService, quickInputService);
		instantiation.set(IProductService, new class extends mock<IProductService>() { }());
		const result = await instantiation.invokeFunction(CommandsRegistry.getCommand(RemoteTunnelCommandIds.turnOn)!.handler, { showSuccessNotification: false });
		return {
			result,
			started: [
				...remoteTunnelService.startedModes.map(mode => `tunnel${mode.asService ? ' as a service' : ''}`),
				...remoteTunnelService.startedSecondarySessions.map(session => `next to the GitHub environment as ${session.accountLabel}`),
			],
			stoppedSecondary: remoteTunnelService.stoppedSecondary,
			notifications,
		};
	} finally {
		disposables.dispose();
	}
}

suite('RemoteTunnelWorkbenchContribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('declining preview propagates cancellation through the sharing toggle without starting a tunnel', async () => {
		const authenticationService = new TestAuthenticationService([githubSession]);
		const quickInputService = new TestQuickInputService();
		const remoteTunnelService = new TestRemoteTunnelService();
		createContribution(store, authenticationService, quickInputService, remoteTunnelService);
		const instantiation = store.add(new TestInstantiationService());
		const storageService = store.add(new InMemoryStorageService());
		instantiation.set(IStorageService, storageService);
		instantiation.set(IRemoteTunnelService, remoteTunnelService);
		instantiation.set(IConfigurationService, new TestConfigurationService({ [AgentHostRemoteConnectionsSettingId]: 'devTunnel' }));
		instantiation.set(INotificationService, new TestNotificationService());
		instantiation.set(IClipboardService, new class extends mock<IClipboardService>() { }());
		instantiation.set(IProductService, new class extends mock<IProductService>() { }());
		instantiation.set(IQuickInputService, quickInputService);
		let confirmations = 0;
		instantiation.set(IDialogService, new class extends mock<IDialogService>() {
			override async confirm() { confirmations++; return { confirmed: false }; }
		}());
		const commands: string[] = [];
		instantiation.stub(ICommandService, {}, 'executeCommand', async (id: string) => {
			commands.push(id);
			assert.strictEqual(id, RemoteTunnelCommandIds.turnOn);
			return instantiation.invokeFunction(CommandsRegistry.getCommand(id)!.handler);
		});
		const result = await instantiation.invokeFunction(executeToggleRemoteConnections);
		assert.deepStrictEqual({
			result, confirmations, commands, startedModes: remoteTunnelService.startedModes,
			quickPicks: quickInputService.createQuickPickCalls, authentication: authenticationService.requestedSessions,
		}, { result: 'canceled', confirmations: 1, commands: [RemoteTunnelCommandIds.turnOn], startedModes: [], quickPicks: 0, authentication: [] });
	});

	test('dismissing the account picker cancels without starting a tunnel or reporting a failure', async () => {
		const remoteTunnelService = new TestRemoteTunnelService();
		const quickInputService = new DismissingQuickInputService();
		createContribution(store, new TestAuthenticationService([githubSession]), quickInputService, remoteTunnelService);
		const instantiation = store.add(new TestInstantiationService());
		instantiation.set(IStorageService, store.add(new InMemoryStorageService()));
		// Reporting a failure would call these services' missing notify and executeCommand methods and throw.
		instantiation.set(INotificationService, new TestNotificationService());
		instantiation.set(ICommandService, new TestCommandService());
		instantiation.set(IClipboardService, new class extends mock<IClipboardService>() { }());
		instantiation.set(IDialogService, new TestDialogService());
		instantiation.set(IQuickInputService, quickInputService);
		instantiation.set(IProductService, new class extends mock<IProductService>() { }());
		const result = await instantiation.invokeFunction(CommandsRegistry.getCommand(RemoteTunnelCommandIds.turnOn)!.handler, { showServiceOption: false });
		assert.deepStrictEqual({ result, startedModes: remoteTunnelService.startedModes }, { result: 'canceled', startedModes: [] });
	});

	for (const hasLink of [false, true]) {
		test(`preserves success notification links without interpreting tunnel names (web link: ${hasLink})`, async () => {
			const tunnelName = 'test-[Open](command:unexpected)';
			const authenticationService = new TestAuthenticationService([githubSession]);
			const quickInputService = new TestQuickInputService();
			const remoteTunnelService = new class extends TestRemoteTunnelService {
				override async startTunnel(): Promise<TunnelStatus> {
					return {
						type: 'connected',
						info: { tunnelName, isAttached: false, ...(hasLink ? { link: 'https://example.com/tunnel', domain: 'example.com' } : {}) },
						serviceInstallFailed: false,
					};
				}
			};
			createContribution(store, authenticationService, quickInputService, remoteTunnelService);
			const storageService = store.add(new InMemoryStorageService());
			const notificationService = store.add(new NotificationService(storageService));
			store.add(toDisposable(() => {
				for (const notification of [...notificationService.model.notifications]) {
					notification.close();
				}
			}));
			const instantiation = store.add(new TestInstantiationService());
			const copied: string[] = [];
			instantiation.set(INotificationService, notificationService);
			instantiation.set(IStorageService, storageService);
			instantiation.set(IClipboardService, new class extends mock<IClipboardService>() {
				override async writeText(text: string): Promise<void> { copied.push(text); }
			});
			instantiation.set(ICommandService, new TestCommandService());
			instantiation.set(IDialogService, new TestDialogService());
			instantiation.set(IQuickInputService, quickInputService);
			instantiation.set(IProductService, new class extends mock<IProductService>() { });
			await instantiation.invokeFunction(CommandsRegistry.getCommand(RemoteTunnelCommandIds.turnOn)!.handler, {
				showServiceOption: false,
				authenticationProviderId: 'github',
			});

			const notification = notificationService.model.notifications[0];
			if (hasLink) {
				await notification.actions!.primary![0].run();
			}
			assert.deepStrictEqual({
				includesLiteralName: notification.message.linkedText.toString().includes(tunnelName),
				links: notification.message.linkedText.nodes.filter(node => typeof node !== 'string'),
				copied,
			}, {
				includesLiteralName: true,
				links: hasLink ? [
					{ label: tunnelName, href: `command:${RemoteTunnelCommandIds.configure}` },
					{ label: 'example.com', href: 'https://example.com/tunnel/test/home' },
					{ label: 'Remote Tunnels', href: 'https://code.visualstudio.com/docs/remote/tunnels' },
					{ label: 'configure', href: `command:${RemoteTunnelCommandIds.manage}` },
					{ label: 'turn off', href: `command:${RemoteTunnelCommandIds.turnOff}` },
				] : [
					{ label: 'configure', href: `command:${RemoteTunnelCommandIds.configure}` },
					{ label: 'turn off', href: `command:${RemoteTunnelCommandIds.turnOff}` },
				],
				copied: hasLink ? ['https://example.com/tunnel/test/home'] : [],
			});
		});
	}

	test('turn off waits for the tunnel to stop', async () => {
		const stopped = new DeferredPromise<void>();
		const remoteTunnelService = new class extends TestRemoteTunnelService {
			override stopTunnel(): Promise<void> {
				return stopped.p;
			}
		};
		createContribution(store, new TestAuthenticationService([githubSession]), new TestQuickInputService(), remoteTunnelService);
		const instantiation = store.add(new TestInstantiationService());
		let resolved = false;
		const turnOff = Promise.resolve(instantiation.invokeFunction(CommandsRegistry.getCommand(RemoteTunnelCommandIds.turnOff)!.handler)).then(() => { resolved = true; });

		await timeout(0);
		const beforeStop = resolved;
		stopped.complete();
		await turnOff;

		assert.deepStrictEqual({ beforeStop, afterStop: resolved }, { beforeStop: false, afterStop: true });
	});

	test('turns on a tunnel next to the GitHub environment while this computer is shared as one, without offering a service', async () => {
		const turnOn = (gitHubEnvironment: ITestGitHubEnvironment) => turnOnFromCommandPalette(new TestAuthenticationService([githubSession]), gitHubEnvironment);
		assert.deepStrictEqual({
			shared: await turnOn({ backend: 'githubEnvironment', enabled: constObservable(true), accountId: 'github-account' }),
			registering: await turnOn({ backend: 'githubEnvironment', enabled: constObservable(true), state: constObservable('connecting'), accountId: 'github-account' }),
			notShared: await turnOn({ backend: 'githubEnvironment', enabled: constObservable(false), accountId: 'github-account' }),
			devTunnel: await turnOn({ backend: 'devTunnel', enabled: constObservable(true), accountId: 'github-account' }),
		}, {
			shared: { result: 'completed', started: ['next to the GitHub environment as GitHub Account'], stoppedSecondary: [], notifications: [] },
			// Its account is confirmed once the GitHub environment is registered.
			registering: { result: 'canceled', started: [], stoppedSecondary: [], notifications: ['info: Remote Tunnel Access wasn\'t turned on because sharing this computer as a GitHub environment hasn\'t finished. Try again once it is shared.'] },
			// The service option is offered and dismissed.
			notShared: { result: 'canceled', started: [], stoppedSecondary: [], notifications: [] },
			devTunnel: { result: 'canceled', started: [], stoppedSecondary: [], notifications: [] },
		});
	});

	test('stops a tunnel it started next to the GitHub environment that does not connect', async () => {
		const turnedOn = await turnOnFromCommandPalette(new TestAuthenticationService([githubSession]), { backend: 'githubEnvironment', enabled: constObservable(true), accountId: 'github-account' }, { secondaryStatus: { type: 'disconnected' } });
		assert.deepStrictEqual(turnedOn, {
			result: 'completed',
			started: ['next to the GitHub environment as GitHub Account'],
			stoppedSecondary: [{ onlyIfDisconnected: true }],
			notifications: ['notify: Unable to turn on the remote tunnel access. Check the Remote Tunnel Service log for details.'],
		});
	});

	test('turns on a tunnel next to the GitHub environment only with the GitHub account it is shared with', async () => {
		const environmentAccount = { id: 'environment-account', label: 'Environment Account' };
		const authenticationService = new TestAuthenticationService([githubSession], githubSession, [githubSession.account, environmentAccount]);
		const dialogService = new RecordingDialogService(true);
		const turnedOn = await turnOnFromCommandPalette(authenticationService, { backend: 'githubEnvironment', enabled: constObservable(true), accountId: environmentAccount.id }, { dialogService });
		assert.deepStrictEqual({ ...turnedOn, signInDetails: dialogService.details, createdSessions: authenticationService.createdSessions }, {
			result: 'canceled',
			started: [],
			stoppedSecondary: [],
			notifications: ['error: Remote Tunnel Access wasn\'t turned on because you signed in with GitHub Account. Sign in with the GitHub account that this computer is shared with as a GitHub environment.'],
			// Another account's sign-in doesn't count as rejected.
			signInDetails: ['Dev tunnels use your GitHub account so that only you can connect to this computer. You\'re signed in, but dev tunnels also need permission to read your email address and organizations. Your browser will open for you to allow this.'],
			createdSessions: [{ providerId: 'github', scopes: ['user:email'], account: environmentAccount.id }],
		});
	});

	test('does not turn on a tunnel when the GitHub environment stops being shared while signing in', async () => {
		const enabled = observableValue('enabled', true);
		const dialogService = new class extends mock<IDialogService>() {
			override async confirm() {
				enabled.set(false, undefined);
				return { confirmed: true };
			}
		}();
		const turnedOn = await turnOnFromCommandPalette(new TestAuthenticationService([]), { backend: 'githubEnvironment', enabled, accountId: githubSession.account.id }, { dialogService });
		assert.deepStrictEqual(turnedOn, {
			result: 'canceled',
			started: [],
			stoppedSecondary: [],
			notifications: ['info: Remote Tunnel Access wasn\'t turned on because the way this computer is shared changed in the meantime. Try again.'],
		});
	});

	test('starts Agents remote access with an existing GitHub session without an authentication quick pick', async () => {
		const authenticationService = new TestAuthenticationService([githubSession]);
		const quickInputService = new TestQuickInputService();
		const remoteTunnelService = new TestRemoteTunnelService();
		const contribution = createContribution(store, authenticationService, quickInputService, remoteTunnelService);

		await contribution['startTunnel'](false, 'github');

		assert.deepStrictEqual({
			quickPickCalls: quickInputService.createQuickPickCalls,
			requestedSessions: authenticationService.requestedSessions,
			createdSessions: authenticationService.createdSessions,
			startedModes: remoteTunnelService.startedModes,
		}, {
			quickPickCalls: 0,
			requestedSessions: [{ providerId: 'github', scopes: ['user:email'] }],
			createdSessions: [],
			startedModes: [{
				active: true,
				asService: false,
				session: {
					providerId: 'github',
					sessionId: 'github-session',
					token: 'github-token',
					accountLabel: 'GitHub Account',
				},
			}],
		});
	});

	for (const { reason, sessions, accounts, rejected, detail } of [
		{ reason: 'not signed in', sessions: [], accounts: [], rejected: false, detail: 'Dev tunnels use your GitHub account so that only you can connect to this computer. Your browser will open for you to sign in.' },
		{ reason: 'missing permissions', sessions: [], accounts: [githubSession.account], rejected: false, detail: 'Dev tunnels use your GitHub account so that only you can connect to this computer. You\'re signed in, but dev tunnels also need permission to read your email address and organizations. Your browser will open for you to allow this.' },
		{ reason: 'rejected session', sessions: [githubSession], accounts: [githubSession.account], rejected: true, detail: 'Dev tunnels use your GitHub account so that only you can connect to this computer. Your current sign-in no longer works for dev tunnels, so your browser will open for you to sign in again.' },
	]) {
		test(`explains why Agents remote access needs a GitHub sign-in before signing in (${reason})`, async () => {
			const authenticationService = new TestAuthenticationService(sessions, githubSession, accounts);
			const quickInputService = new TestQuickInputService();
			const remoteTunnelService = new TestRemoteTunnelService();
			const dialogService = new RecordingDialogService(true);
			const contribution = createContribution(store, authenticationService, quickInputService, remoteTunnelService, dialogService);
			if (rejected) {
				contribution['expiredSessions'].add(githubSession.id);
			}

			await contribution['startTunnel'](false, 'github');

			assert.deepStrictEqual({
				details: dialogService.details,
				quickPickCalls: quickInputService.createQuickPickCalls,
				createdSessions: authenticationService.createdSessions,
				startedModes: remoteTunnelService.startedModes,
			}, {
				details: [detail],
				quickPickCalls: 0,
				createdSessions: [{ providerId: 'github', scopes: ['user:email'] }],
				startedModes: [{
					active: true,
					asService: false,
					session: {
						providerId: 'github',
						sessionId: 'github-session',
						token: 'github-token',
						accountLabel: 'GitHub Account',
					},
				}],
			});
		});
	}

	test('declining the GitHub sign-in cancels Agents remote access without signing in or starting a tunnel', async () => {
		const authenticationService = new TestAuthenticationService([]);
		const remoteTunnelService = new TestRemoteTunnelService();
		const dialogService = new RecordingDialogService(false);
		const contribution = createContribution(store, authenticationService, new TestQuickInputService(), remoteTunnelService, dialogService);

		const result = await contribution['startTunnel'](false, 'github');

		assert.deepStrictEqual({
			result,
			confirmations: dialogService.details.length,
			createdSessions: authenticationService.createdSessions,
			startedModes: remoteTunnelService.startedModes,
		}, { result: 'canceled', confirmations: 1, createdSessions: [], startedModes: [] });
	});

	test('auto-recovers and restarts tunnel when onDidTokenFailed fires with refreshed session token', async () => {
		const tokenFailedEmitter = store.add(new Emitter<IRemoteTunnelSession | undefined>());
		const initialSession: AuthenticationSession = {
			...githubSession,
			accessToken: 'initial-stale-token',
		};
		const refreshedSession: AuthenticationSession = {
			...githubSession,
			accessToken: 'refreshed-fresh-token',
		};
		const authenticationService = new TestAuthenticationService([initialSession]);
		const quickInputService = new TestQuickInputService();
		const remoteTunnelService = new TestRemoteTunnelService(Event.None, tokenFailedEmitter.event);
		createContribution(store, authenticationService, quickInputService, remoteTunnelService);

		remoteTunnelService.activeMode = {
			active: true,
			asService: false,
			session: {
				providerId: 'github',
				sessionId: initialSession.id,
				token: initialSession.accessToken,
				accountLabel: initialSession.account.label,
			},
		};

		authenticationService.setSessions([refreshedSession]);
		tokenFailedEmitter.fire(remoteTunnelService.activeMode.session);
		await new Promise<void>(resolve => setImmediate(resolve));

		assert.strictEqual(remoteTunnelService.startedModes.length, 1);
		assert.strictEqual(remoteTunnelService.startedModes[0].session.token, 'refreshed-fresh-token');
	});

	test('restarts tunnel with updated token when onDidChangeSessions fires for active session', async () => {
		const sessionsEmitter = store.add(new Emitter<{ providerId: string; label: string; event: AuthenticationSessionsChangeEvent }>());
		const initialSession: AuthenticationSession = {
			...githubSession,
			accessToken: 'old-token',
		};
		const updatedSession: AuthenticationSession = {
			...githubSession,
			accessToken: 'new-token',
		};
		const authenticationService = new TestAuthenticationService([initialSession], undefined, undefined, sessionsEmitter.event);
		const quickInputService = new TestQuickInputService();
		const remoteTunnelService = new TestRemoteTunnelService();
		createContribution(store, authenticationService, quickInputService, remoteTunnelService);

		remoteTunnelService.activeMode = {
			active: true,
			asService: false,
			session: {
				providerId: 'github',
				sessionId: initialSession.id,
				token: initialSession.accessToken,
				accountLabel: initialSession.account.label,
			},
		};

		sessionsEmitter.fire({
			providerId: 'github',
			label: 'GitHub',
			event: {
				added: [],
				removed: [],
				changed: [updatedSession],
			},
		});
		await new Promise<void>(resolve => setImmediate(resolve));

		assert.strictEqual(remoteTunnelService.startedModes.length, 1);
		assert.strictEqual(remoteTunnelService.startedModes[0].session.token, 'new-token');
	});

	test('stops tunnel when onDidChangeSessions removes active session', async () => {
		const sessionsEmitter = store.add(new Emitter<{ providerId: string; label: string; event: AuthenticationSessionsChangeEvent }>());
		const authenticationService = new TestAuthenticationService([githubSession], undefined, undefined, sessionsEmitter.event);
		const quickInputService = new TestQuickInputService();
		const remoteTunnelService = new TestRemoteTunnelService();
		createContribution(store, authenticationService, quickInputService, remoteTunnelService);

		remoteTunnelService.activeMode = {
			active: true,
			asService: false,
			session: {
				providerId: 'github',
				sessionId: githubSession.id,
				token: githubSession.accessToken,
				accountLabel: githubSession.account.label,
			},
		};

		sessionsEmitter.fire({
			providerId: 'github',
			label: 'GitHub',
			event: {
				added: [],
				removed: [githubSession],
				changed: [],
			},
		});
		await new Promise<void>(resolve => setImmediate(resolve));

		assert.strictEqual(remoteTunnelService.stoppedModes.length, 1);
	});
});

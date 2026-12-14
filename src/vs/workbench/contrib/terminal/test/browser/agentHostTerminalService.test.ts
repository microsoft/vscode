/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Codicon } from '../../../../../base/common/codicons.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, IReference, toDisposable } from '../../../../../base/common/lifecycle.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { hasKey } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentHostClientConnectionKind } from '../../../../../platform/agentHost/common/agentHostTelemetry.js';
import { AGENT_HOST_SCHEME, agentHostAuthority, createAgentHostResourceUriMapper } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { IAgentConnection } from '../../../../../platform/agentHost/common/agentService.js';
import { IRemoteAgentHostConnectionInfo, IRemoteAgentHostService, RemoteAgentHostConnectionStatus } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IAgentSubscription } from '../../../../../platform/agentHost/common/state/agentSubscription.js';
import { ActionType } from '../../../../../platform/agentHost/common/state/protocol/actions.js';
import type { CreateTerminalParams } from '../../../../../platform/agentHost/common/state/protocol/commands.js';
import { TerminalClaimKind, type TerminalContentPart } from '../../../../../platform/agentHost/common/state/protocol/state.js';
import type { ActionEnvelope, ClientAnnotationsAction, IRootConfigChangedAction, SessionAction, TerminalAction } from '../../../../../platform/agentHost/common/state/sessionActions.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IPickOptions, IQuickInputService, IQuickPickItem, QuickPickInput } from '../../../../../platform/quickinput/common/quickInput.js';
import { IExtensionTerminalProfile, IShellLaunchConfig, ITerminalChildProcess } from '../../../../../platform/terminal/common/terminal.js';
import { AgentHostPty } from '../../browser/agentHostPty.js';
import { AgentHostTerminalService } from '../../browser/agentHostTerminalService.js';
import { ICreateTerminalOptions, ITerminalChatService, ITerminalInstance, ITerminalLocationOptions, ITerminalService } from '../../browser/terminal.js';
import { ITerminalProfileProvider, ITerminalProfileService } from '../../common/terminal.js';

let nextTestInstanceId = 1;

class TestTerminalInstance extends mock<ITerminalInstance>() {
	override readonly instanceId = nextTestInstanceId++;
	override readonly store = new DisposableStore();
	private readonly _onDisposed = this.store.add(new Emitter<ITerminalInstance>());
	override readonly onDisposed = this._onDisposed.event;
	override readonly onWillData = Event.None;
	private _isDisposed = false;
	override get isDisposed(): boolean { return this._isDisposed; }

	constructor(override readonly shellLaunchConfig: IShellLaunchConfig = {}) {
		super();
	}

	override dispose(): void {
		if (this._isDisposed) {
			return;
		}
		this._isDisposed = true;
		this._onDisposed.fire(this);
		this.store.dispose();
	}
}

class TestTerminalService extends mock<ITerminalService>() {
	private readonly _ptyFactories: NonNullable<IShellLaunchConfig['customPtyImplementation']>[] = [];
	readonly createdConfigs: IShellLaunchConfig[] = [];
	readonly createdLocations: (ITerminalLocationOptions | undefined)[] = [];
	parentInstance: ITerminalInstance | undefined;
	failNextCreation = false;
	disposeInstanceOnCreation = false;
	onCreatingInstance: ((instance: ITerminalInstance) => void) | undefined;

	constructor(private readonly _store: Pick<DisposableStore, 'add'>) {
		super();
	}

	override getInstanceFromId(id: number): ITerminalInstance | undefined {
		return this.parentInstance?.instanceId === id ? this.parentInstance : undefined;
	}

	override async createTerminal(options?: ICreateTerminalOptions): Promise<ITerminalInstance> {
		const config = options?.config;
		assert.ok(config);
		const factory = (config as IShellLaunchConfig).customPtyImplementation;
		assert.ok(factory);
		this._ptyFactories.push(factory);
		this.createdConfigs.push(config as IShellLaunchConfig);
		this.createdLocations.push(options?.location);
		if (this.failNextCreation) {
			this.failNextCreation = false;
			throw new Error('terminal creation failed');
		}
		const instance = this._store.add(new TestTerminalInstance(config as IShellLaunchConfig));
		this.onCreatingInstance?.(instance);
		if (this.disposeInstanceOnCreation) {
			instance.dispose();
		}
		return instance;
	}

	createPty(index = this._ptyFactories.length - 1): AgentHostPty {
		const pty: ITerminalChildProcess = this._ptyFactories[index](1, 80, 30);
		assert.ok(pty instanceof AgentHostPty);
		return pty;
	}
}

class TestAgentConnection extends mock<IAgentConnection>() {
	createTerminalCallCount = 0;
	readonly createdChannels: string[] = [];
	readonly createdTerminalParams: CreateTerminalParams[] = [];
	disposeTerminalCallCount = 0;
	disposedSubscriptions = 0;
	/** The terminal history the host's snapshot replays when a pty attaches or reconnects. */
	terminalContent: TerminalContentPart[] = [];
	readonly dispatchedActions: (SessionAction | TerminalAction | ClientAnnotationsAction | IRootConfigChangedAction)[] = [];

	constructor(
		override readonly clientId = 'test-client',
		override readonly clientConnectionKind: AgentHostClientConnectionKind = AgentHostClientConnectionKind.Local,
		override readonly resourceUris = createAgentHostResourceUriMapper(agentHostAuthority('test')),
	) {
		super();
	}

	override async createTerminal(params: CreateTerminalParams): Promise<void> {
		this.createTerminalCallCount++;
		this.createdTerminalParams.push(params);
		this.createdChannels.push(params.channel);
	}

	override async disposeTerminal(): Promise<void> {
		this.disposeTerminalCallCount++;
	}

	override dispatch(_channel: string, action: SessionAction | TerminalAction | ClientAnnotationsAction | IRootConfigChangedAction): void {
		this.dispatchedActions.push(action);
	}

	override getSubscription<T>(): IReference<IAgentSubscription<T>> {
		const onDidApplyAction = this._onDidApplyAction;
		return {
			object: {
				value: { title: 'Test Terminal', content: this.terminalContent, claim: { kind: TerminalClaimKind.Client, clientId: this.clientId } },
				verifiedValue: undefined,
				onDidChange: Event.None,
				onWillApplyAction: Event.None,
				onDidApplyAction: onDidApplyAction.event,
			} as IAgentSubscription<T>,
			dispose: () => { this.disposedSubscriptions++; },
		};
	}

	private readonly _onDidApplyAction = new Emitter<ActionEnvelope>();

	/** Delivers an action the host applied to a terminal, such as the end of a command its shell reported. */
	fireTerminalAction(action: TerminalAction): void {
		this._onDidApplyAction.fire({ channel: '', action, serverSeq: 1, origin: undefined });
	}

	disposeEmitters(): void {
		this._onDidApplyAction.dispose();
	}
}

suite('AgentHostTerminalService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let terminalService: TestTerminalService;
	let connection: TestAgentConnection;
	let profileProviders: Map<string, ITerminalProfileProvider>;
	let contributedProfiles: IExtensionTerminalProfile[];
	let remoteHosts: IRemoteAgentHostConnectionInfo[];
	let pickedLabel: string | undefined;
	let service: AgentHostTerminalService;
	let resolveDefaultProfileOverride: ((cwd: URI) => IExtensionTerminalProfile | undefined) | undefined;

	setup(() => {
		terminalService = new TestTerminalService(store);
		connection = new TestAgentConnection();
		store.add({ dispose: () => connection.disposeEmitters() });
		profileProviders = new Map();
		contributedProfiles = [];
		remoteHosts = [];
		pickedLabel = undefined;
		resolveDefaultProfileOverride = undefined;
		service = store.add(new AgentHostTerminalService(
			terminalService,
			new class extends mock<ITerminalChatService>() {
				override registerAhpCommandSource() { return Disposable.None; }
				override registerTerminalInstanceWithToolSession() { }
			},
			// Like the real service, providers are keyed by id.
			new class extends mock<ITerminalProfileService>() {
				override registerTerminalProfileProvider(_extensionIdentifier: string, id: string, provider: ITerminalProfileProvider): IDisposable {
					profileProviders.set(id, provider);
					return toDisposable(() => profileProviders.delete(id));
				}
				override registerInternalContributedProfile(profile: IExtensionTerminalProfile): IDisposable {
					contributedProfiles.push(profile);
					return toDisposable(() => contributedProfiles.splice(contributedProfiles.indexOf(profile), 1));
				}
				override registerDefaultProfileOverrideResolver(resolver: (cwd: URI) => IExtensionTerminalProfile | undefined): IDisposable {
					resolveDefaultProfileOverride = resolver;
					return toDisposable(() => {
						if (resolveDefaultProfileOverride === resolver) {
							resolveDefaultProfileOverride = undefined;
						}
					});
				}
			},
			new class extends mock<IQuickInputService>() {
				override pick<T extends IQuickPickItem>(picks: Promise<QuickPickInput<T>[]> | QuickPickInput<T>[], options?: IPickOptions<T> & { canPickMany: true }): Promise<T[] | undefined>;
				override pick<T extends IQuickPickItem>(picks: Promise<QuickPickInput<T>[]> | QuickPickInput<T>[], options?: IPickOptions<T> & { canPickMany: false }): Promise<T | undefined>;
				override pick<T extends IQuickPickItem>(picks: Promise<QuickPickInput<T>[]> | QuickPickInput<T>[], options?: Omit<IPickOptions<T>, 'canPickMany'>): Promise<T | undefined>;
				override async pick<T extends IQuickPickItem>(picks: Promise<QuickPickInput<T>[]> | QuickPickInput<T>[]): Promise<T | T[] | undefined> {
					return (await picks).find((item): item is T => item.type !== 'separator' && item.label === pickedLabel);
				}
			},
			new class extends NullLogService { readonly _logBrand = undefined; },
			new class extends mock<IRemoteAgentHostService>() { override readonly connections = remoteHosts; },
		));
	});

	test('resolves a default profile override from the Agent Host cwd authority', () => {
		const address = 'ssh://devbox';
		const authority = agentHostAuthority(address);
		store.add(service.registerEntry({ name: 'devbox', address, getConnection: () => connection }));

		const profile = {
			extensionIdentifier: 'vscode.agent-host-terminal',
			id: address,
			title: 'Agent Host (devbox)',
		};
		assert.deepStrictEqual({
			canonical: resolveDefaultProfileOverride?.(URI.from({ scheme: AGENT_HOST_SCHEME, authority, path: '/workspace' })),
			mixedCase: resolveDefaultProfileOverride?.(URI.from({ scheme: AGENT_HOST_SCHEME, authority: authority.toUpperCase(), path: '/workspace' })),
		}, { canonical: profile, mixedCase: profile });
		assert.strictEqual(resolveDefaultProfileOverride?.(URI.file('/workspace')), undefined);
	});

	test('terminals are titled by their process with the default icon unless named, like local terminals, and name a remote host by its current name and mark its pty as remote', async () => {
		store.add(service.registerEntry({ name: 'This Computer', address: '__local__', getConnection: () => connection }));

		await service.createTerminal(connection);
		await service.createTerminal(connection, { name: 'Task: build' });
		await profileProviders.get('__local__')!.createContributedTerminalProfile({});
		await service.reviveTerminal(connection, URI.parse('agenthost-terminal:/tool-terminal'), 'tool-session');

		// Like a chat session in a regular window, which has no entry for the remote host it runs on.
		const remote = new TestAgentConnection('remote-client', AgentHostClientConnectionKind.SSH);
		remoteHosts.push({ address: 'ssh://devbox', name: 'devbox', clientId: remote.clientId, status: RemoteAgentHostConnectionStatus.connected });
		await service.createTerminal(remote);
		// The host is renamed while it stays connected.
		remoteHosts[0] = { ...remoteHosts[0], name: 'buildbox' };
		await service.reviveTerminal(remote, URI.parse('agenthost-terminal:/remote-tool-terminal'), 'remote-tool-session');

		// The host is named on desktop only.
		assert.deepStrictEqual(terminalService.createdConfigs.map(({ name, icon, hostLabel, isRemotePty }) => ({ name, icon, hostLabel, isRemotePty })), [
			{ name: undefined, icon: undefined, hostLabel: undefined, isRemotePty: false },
			{ name: 'Task: build', icon: undefined, hostLabel: undefined, isRemotePty: false },
			{ name: undefined, icon: undefined, hostLabel: undefined, isRemotePty: false },
			{ name: undefined, icon: ThemeIcon.fromId(Codicon.chatSparkle.id), hostLabel: undefined, isRemotePty: false },
			{ name: undefined, icon: undefined, hostLabel: isWeb ? undefined : 'devbox', isRemotePty: true },
			{ name: undefined, icon: ThemeIcon.fromId(Codicon.chatSparkle.id), hostLabel: isWeb ? undefined : 'buildbox', isRemotePty: true },
		]);
	});

	test('reports the exit code of the command that starts after subscribing, not of commands in the history the terminal attaches with', async () => {
		const otherConnection = new TestAgentConnection('other-client');
		store.add({ dispose: () => otherConnection.disposeEmitters() });
		connection.terminalContent = [{ type: 'command', commandId: 'earlier', commandLine: 'ls', output: '', timestamp: 0, isComplete: true, exitCode: 1 }];
		const instance = await service.createTerminal(connection);
		const other = await service.createTerminal(otherConnection);
		const finished: (number | undefined)[] = [];
		const otherFinished: (number | undefined)[] = [];
		store.add(service.onDidFinishCommand(instance)!(exitCode => finished.push(exitCode)));
		store.add(service.onDidFinishCommand(other)!(exitCode => otherFinished.push(exitCode)));
		await terminalService.createPty(0).start();
		await terminalService.createPty(1).start();

		connection.fireTerminalAction({ type: ActionType.TerminalCommandExecuted, commandId: 'install', commandLine: 'sudo apt-get install -y bubblewrap', timestamp: 1 });
		connection.fireTerminalAction({ type: ActionType.TerminalCommandFinished, commandId: 'install', exitCode: 100, durationMs: 5 });
		connection.fireTerminalAction({ type: ActionType.TerminalCommandExecuted, commandId: 'next', commandLine: 'echo next', timestamp: 2 });
		connection.fireTerminalAction({ type: ActionType.TerminalCommandFinished, commandId: 'next', exitCode: 0, durationMs: 1 });

		assert.deepStrictEqual({ finished, otherFinished, notAgentHost: service.onDidFinishCommand(store.add(new TestTerminalInstance())) }, {
			finished: [100],
			otherFinished: [],
			notAgentHost: undefined,
		});
	});

	test('ignores replayed completions of earlier commands after a reconnect and reports the command that finished meanwhile', async () => {
		const instance = await service.createTerminal(connection);
		const pty = terminalService.createPty(0);
		await pty.start();
		connection.fireTerminalAction({ type: ActionType.TerminalCommandExecuted, commandId: 'install', commandLine: 'sudo apt-get install -y slirp4netns', timestamp: 1 });
		connection.fireTerminalAction({ type: ActionType.TerminalCommandFinished, commandId: 'install', exitCode: 0, durationMs: 5 });
		const finished: (number | undefined)[] = [];
		store.add(service.onDidFinishCommand(instance)!(exitCode => finished.push(exitCode)));
		connection.fireTerminalAction({ type: ActionType.TerminalCommandExecuted, commandId: 'modprobe', commandLine: 'sudo modprobe nf_conntrack', timestamp: 2 });

		const reconnected = new TestAgentConnection('reconnected-client');
		store.add({ dispose: () => reconnected.disposeEmitters() });
		reconnected.terminalContent = [
			{ type: 'command', commandId: 'install', commandLine: 'sudo apt-get install -y slirp4netns', output: '', timestamp: 1, isComplete: true, exitCode: 0, durationMs: 5 },
			{ type: 'command', commandId: 'modprobe', commandLine: 'sudo modprobe nf_conntrack', output: '', timestamp: 2, isComplete: true, exitCode: 1, durationMs: 3 },
		];
		assert.strictEqual(await pty.reconnect(reconnected), true);

		assert.deepStrictEqual(finished, [1]);
	});

	test('a renamed host renames its profile, which still opens a terminal on it', async () => {
		const registration = store.add(service.registerEntry({ name: 'quick-ocean-0ns5qbp', address: 'tunnel:quick-ocean-0ns5qbp', getConnection: () => connection }));

		registration.setName('agents-3');
		await profileProviders.get('tunnel:quick-ocean-0ns5qbp')?.createContributedTerminalProfile({});

		assert.deepStrictEqual({
			contributed: contributedProfiles.map(profile => profile.title),
			profiles: service.profiles.get().map(profile => profile.title),
			createdTerminals: terminalService.createdConfigs.length,
		}, {
			contributed: ['Agent Host (agents-3)'],
			profiles: ['Agent Host (agents-3)'],
			createdTerminals: 1,
		});
	});

	test('reconnects only terminals for the host address and keeps the newest client during overlapping recovery', async () => {
		const address = 'ssh://host-a';
		const otherAddress = 'ssh://host-b';
		const otherConnection = new TestAgentConnection('host-b-client');
		store.add({ dispose: () => otherConnection.disposeEmitters() });
		remoteHosts.push(
			{ address, name: 'Host A', clientId: connection.clientId, status: RemoteAgentHostConnectionStatus.connected },
			{ address: otherAddress, name: 'Host B', clientId: otherConnection.clientId, status: RemoteAgentHostConnectionStatus.connected },
		);
		await service.createTerminal(connection);
		const pty = terminalService.createPty();
		await pty.start();
		await service.createTerminal(otherConnection);
		const otherPty = terminalService.createPty();
		await otherPty.start();

		const reconnects: string[] = [];
		let otherHostReconnects = 0;
		let resolveFirstReconnect: (recovered: boolean) => void = () => { };
		const firstReconnect = new Promise<boolean>(resolve => resolveFirstReconnect = resolve);
		pty.reconnect = nextConnection => {
			reconnects.push(nextConnection.clientId);
			return nextConnection.clientId === 'client-2' ? firstReconnect : Promise.resolve(true);
		};
		otherPty.reconnect = async () => {
			otherHostReconnects++;
			return true;
		};

		const connection2 = new TestAgentConnection('client-2');
		const connection3 = new TestAgentConnection('client-3');
		store.add({ dispose: () => connection2.disposeEmitters() });
		store.add({ dispose: () => connection3.disposeEmitters() });
		const reconnect2 = service.reconnectTerminals(connection2, address);
		const reconnect3 = service.reconnectTerminals(connection3, address);
		const result3 = await reconnect3;
		resolveFirstReconnect(false);
		const result2 = await reconnect2;
		const resultAfterRecovery = await service.reconnectTerminals(connection3, address);

		assert.deepStrictEqual({
			reconnects,
			otherHostReconnects,
			result2,
			result3,
			resultAfterRecovery,
		}, {
			reconnects: ['client-2', 'client-3'],
			otherHostReconnects: 0,
			result2: { recovered: 0, total: 1 },
			result3: { recovered: 1, total: 1 },
			resultAfterRecovery: { recovered: 0, total: 0 },
		});
	});

	test('retries a terminal reconnection after it fails on the same connection', async () => {
		const address = 'ssh://host-a';
		store.add(service.registerEntry({ name: 'Host A', address, getConnection: () => connection }));
		await service.createTerminal(connection);
		const pty = terminalService.createPty();
		await pty.start();

		let attempts = 0;
		pty.reconnect = async () => ++attempts > 1;
		const replacement = new TestAgentConnection('replacement-client');
		store.add({ dispose: () => replacement.disposeEmitters() });

		const failedAttempt = await service.reconnectTerminals(replacement, address);
		const retry = await service.reconnectTerminals(replacement, address);

		assert.deepStrictEqual({ attempts, failedAttempt, retry }, {
			attempts: 2,
			failedAttempt: { recovered: 0, total: 1 },
			retry: { recovered: 1, total: 1 },
		});
	});

	test('instance disposal locally disposes a created PTY without deleting the host terminal', async () => {
		const instance = await service.createTerminal(connection);
		const pty = terminalService.createPty();
		await pty.start();
		assert.strictEqual(connection.disposedSubscriptions, 0, 'the subscription should be live while the instance is live');

		instance.dispose();
		instance.dispose();
		pty.input('ignored');
		await Promise.resolve();
		const reconnectResult = await service.reconnectTerminals(connection, connection.clientId);

		assert.deepStrictEqual({
			createTerminalCallCount: connection.createTerminalCallCount,
			disposedSubscriptions: connection.disposedSubscriptions,
			hostDisposeCallCount: connection.disposeTerminalCallCount,
			dispatchedActions: connection.dispatchedActions,
			reconnectResult,
		}, {
			createTerminalCallCount: 1,
			disposedSubscriptions: 1,
			hostDisposeCallCount: 0,
			dispatchedActions: [{ type: ActionType.TerminalResized, cols: 80, rows: 30 }],
			reconnectResult: { recovered: 0, total: 0 },
		});
	});

	test('a PTY created after its terminal instance was disposed is immediately disposed', async () => {
		const instance = await service.createTerminal(connection);

		instance.dispose();
		const pty = terminalService.createPty();
		const startResult = await pty.start();
		const reconnectResult = await service.reconnectTerminals(connection, connection.clientId);

		assert.deepStrictEqual({
			startResult,
			createTerminalCallCount: connection.createTerminalCallCount,
			hostDisposeCallCount: connection.disposeTerminalCallCount,
			reconnectResult,
		}, {
			startResult: undefined,
			createTerminalCallCount: 0,
			hostDisposeCallCount: 0,
			reconnectResult: { recovered: 0, total: 0 },
		});
	});

	test('instance disposal locally disposes a revived attach-only PTY and allows revival again', async () => {
		const terminalUri = URI.parse('agenthost-terminal:/tool-terminal');
		const instance = await service.reviveTerminal(connection, terminalUri, 'tool-session');
		const pty = terminalService.createPty();
		await pty.start();
		assert.strictEqual(connection.disposedSubscriptions, 0, 'the subscription should be live while the instance is live');

		instance.dispose();
		instance.dispose();
		const replacement = await service.reviveTerminal(connection, terminalUri, 'tool-session');
		const reconnectResult = await service.reconnectTerminals(connection, connection.clientId);

		assert.deepStrictEqual({
			createTerminalCallCount: connection.createTerminalCallCount,
			disposedSubscriptions: connection.disposedSubscriptions,
			hostDisposeCallCount: connection.disposeTerminalCallCount,
			createdReplacement: replacement !== instance,
			reconnectResult,
		}, {
			createTerminalCallCount: 0,
			disposedSubscriptions: 1,
			hostDisposeCallCount: 0,
			createdReplacement: true,
			reconnectResult: { recovered: 0, total: 0 },
		});
	});

	test('a late revived PTY cannot replace the current PTY registration', async () => {
		const terminalUri = URI.parse('agenthost-terminal:/tool-terminal');
		const oldInstance = await service.reviveTerminal(connection, terminalUri, 'tool-session');
		oldInstance.dispose();
		const replacement = await service.reviveTerminal(connection, terminalUri, 'tool-session');
		terminalService.createPty(1);
		terminalService.createPty(0);

		replacement.dispose();
		const reconnectResult = await service.reconnectTerminals(connection, connection.clientId);

		assert.deepStrictEqual({
			hostDisposeCallCount: connection.disposeTerminalCallCount,
			reconnectResult,
		}, {
			hostDisposeCallCount: 0,
			reconnectResult: { recovered: 0, total: 0 },
		});
	});

	test('knows the host and the requested cwd of a terminal from the moment the terminal service creates its instance', async () => {
		store.add(service.registerEntry({ name: 'devbox', address: 'ssh://devbox', getConnection: () => connection }));
		const cwd = URI.file('/workspace');
		const known: [string | undefined, string | undefined][] = [];
		const read = (instance: ITerminalInstance) => known.push([service.getAgentHostAddress(instance), service.getRequestedCwd(instance)?.fsPath]);
		terminalService.onCreatingInstance = read;

		const instance = await service.createTerminal(connection, { cwd });
		read(instance);
		// Another terminal launched with the same settings is not that terminal.
		read(store.add(new TestTerminalInstance({ ...instance.shellLaunchConfig })));

		assert.deepStrictEqual(known, [['ssh://devbox', cwd.fsPath], ['ssh://devbox', cwd.fsPath], [undefined, undefined]]);
	});

	test('preserves the requested cwd in the launch config for split terminals', async () => {
		const cwd = URI.from({ scheme: 'vscode-agent-host', authority: 'devbox', path: '/workspace' });

		const instance = await service.createTerminal(connection, { cwd });

		assert.deepStrictEqual(instance.shellLaunchConfig.cwd, cwd);
	});

	test('preserves the remote host in the launch config without changing the PTY cwd', async () => {
		const address = 'cloudsandbox:env';
		const authority = agentHostAuthority(address);
		connection = new TestAgentConnection('remote-client', AgentHostClientConnectionKind.MissionControl, createAgentHostResourceUriMapper(authority));
		store.add({ dispose: () => connection.disposeEmitters() });
		remoteHosts.push(new class extends mock<IRemoteAgentHostConnectionInfo>() {
			override readonly address = address;
			override readonly clientId = connection.clientId;
			override readonly status = RemoteAgentHostConnectionStatus.connected;
		}());
		const cwd = URI.file('/workspace');
		const instance = await service.createTerminal(connection, { cwd });
		const pty = terminalService.createPty();
		await pty.start();

		const launchCwd = instance.shellLaunchConfig.cwd;
		assert.deepStrictEqual({
			launchCwd: URI.isUri(launchCwd) ? { scheme: launchCwd.scheme, authority: launchCwd.authority, path: launchCwd.path } : launchCwd,
			requestedCwd: service.getRequestedCwd(instance),
			protocolCwd: connection.createdTerminalParams[0].cwd,
		}, {
			launchCwd: { scheme: AGENT_HOST_SCHEME, authority, path: cwd.path },
			requestedCwd: cwd,
			protocolCwd: cwd.toString(),
		});
	});

	test('a profile terminal opens in its host\'s own default folder, else in the shared default, unless a folder is given', async () => {
		const devbox = new TestAgentConnection('devbox-client');
		store.add({ dispose: () => devbox.disposeEmitters() });
		// Removed before the service, which reconciles its profiles when an entry is removed.
		const entries = new DisposableStore();
		entries.add(service.registerEntry({ name: 'This Computer', address: '__local__', getConnection: () => connection }));
		entries.add(service.registerEntry({ name: 'devbox', address: 'devbox', getConnection: () => devbox, getDefaultCwd: () => URI.from({ scheme: 'vscode-agent-host', authority: 'devbox', path: '/C:/Users/me/repo' }) }));
		service.setDefaultCwd(URI.file('/local/repo'));
		const created: string[] = [];
		terminalService.onCreatingInstance = instance => created.push(`${service.getAgentHostAddress(instance)} ${service.getRequestedCwd(instance)?.path}`);

		// With two hosts that have not opened a terminal yet, the profile asks which host to use.
		pickedLabel = 'Agent Host (devbox)';
		await profileProviders.get('__quickpick__')!.createContributedTerminalProfile({});
		await profileProviders.get('__local__')!.createContributedTerminalProfile({});
		await profileProviders.get('devbox')!.createContributedTerminalProfile({ cwd: URI.file('/given') });
		entries.dispose();

		assert.deepStrictEqual(created, ['devbox /C:/Users/me/repo', '__local__ /local/repo', 'devbox /given']);
	});

	test('a terminal in a folder on a host opens on that host, whichever profile creates it', async () => {
		const devbox = new TestAgentConnection('devbox-client');
		store.add({ dispose: () => devbox.disposeEmitters() });
		// Removed before the service, which reconciles its profiles when an entry is removed.
		const entries = new DisposableStore();
		entries.add(service.registerEntry({ name: 'This Computer', address: '__local__', getConnection: () => connection }));
		entries.add(service.registerEntry({ name: 'devbox', address: 'devbox', getConnection: () => devbox }));
		const created: string[] = [];
		terminalService.onCreatingInstance = instance => created.push(`${service.getAgentHostAddress(instance)} ${service.getRequestedCwd(instance)?.path}`);
		const onDevbox = URI.from({ scheme: 'vscode-agent-host', authority: 'DEVBOX', path: '/C:/Users/me/other' });

		// No host is picked here, so the picker profile must not ask.
		await profileProviders.get('__quickpick__')!.createContributedTerminalProfile({ cwd: onDevbox.toString() });
		service.getProfileForConnection('__local__');
		await profileProviders.get('__local__')!.createContributedTerminalProfile({ cwd: onDevbox });
		entries.dispose();

		assert.deepStrictEqual(created, ['devbox /c:/Users/me/other', 'devbox /C:/Users/me/other']);
	});

	test('a split profile terminal keeps the selected parent after host resolution', async () => {
		const parent = store.add(new TestTerminalInstance());
		terminalService.parentInstance = parent;
		store.add(service.registerEntry({ name: 'devbox', address: 'devbox', getConnection: () => connection }));

		await profileProviders.get('devbox')!.createContributedTerminalProfile({
			location: { parentTerminal: parent.instanceId },
		});

		const location = terminalService.createdLocations.at(-1);
		assert.ok(location && typeof location === 'object' && hasKey(location, { parentTerminal: true }));
		assert.strictEqual(await location.parentTerminal, parent);
	});

	test('a folder on an unregistered host does not open a terminal on a different host', async () => {
		const entries = new DisposableStore();
		entries.add(service.registerEntry({ name: 'This Computer', address: '__local__', getConnection: () => connection }));
		entries.add(service.registerEntry({ name: 'devbox', address: 'devbox', getConnection: () => connection }));
		const created: string[] = [];
		terminalService.onCreatingInstance = instance => created.push(service.getAgentHostAddress(instance) ?? 'unknown');
		const onOtherHost = URI.from({ scheme: 'vscode-agent-host', authority: 'other', path: '/workspace' });

		await assert.rejects(profileProviders.get('__quickpick__')!.createContributedTerminalProfile({ cwd: onOtherHost }), /No Agent Host is registered/);
		service.getProfileForConnection('__local__');
		await assert.rejects(profileProviders.get('__local__')!.createContributedTerminalProfile({ cwd: onOtherHost }), /No Agent Host is registered/);
		entries.dispose();

		assert.deepStrictEqual(created, []);
	});

	test('a terminal on a host that is still connecting opens once the host connects, and none opens if it does not', async () => {
		const devbox = new TestAgentConnection('devbox-client');
		store.add({ dispose: () => devbox.disposeEmitters() });
		let current: IAgentConnection | undefined;
		let connect: (connection: IAgentConnection | undefined) => void = () => { };
		store.add(service.registerEntry({
			name: 'devbox',
			address: 'devbox',
			getConnection: () => current,
			waitForConnection: () => new Promise(resolve => connect = connection => resolve(current = connection)),
		}));
		const log: string[] = [];
		const instanceIds: number[] = [];
		terminalService.onCreatingInstance = instance => {
			log.push(`terminal on ${service.getAgentHostAddress(instance)}`);
			instanceIds.push(instance.instanceId);
		};

		const fromProfile = profileProviders.get('devbox')!.createContributedTerminalProfile({});
		log.push('-- the host connects');
		connect(devbox);
		assert.strictEqual(await fromProfile, instanceIds[0]);
		current = undefined;
		const fromAddress = service.createTerminalForEntry('devbox');
		log.push('-- the host connects again');
		connect(devbox);
		log.push(`created ${(await fromAddress) !== undefined}`);
		current = undefined;
		const failing = profileProviders.get('devbox')!.createContributedTerminalProfile({});
		log.push('-- the host fails to connect');
		connect(undefined);
		await assert.rejects(failing, CancellationError);

		assert.deepStrictEqual(log, [
			'-- the host connects',
			'terminal on devbox',
			'-- the host connects again',
			'terminal on devbox',
			'created true',
			'-- the host fails to connect',
		]);
	});

	test('a failed terminal creation disposes the PTY registration', async () => {
		terminalService.failNextCreation = true;
		await assert.rejects(() => service.createTerminal(connection));

		const pty = terminalService.createPty();
		const startResult = await pty.start();
		const reconnectResult = await service.reconnectTerminals(connection, connection.clientId);

		assert.deepStrictEqual({
			startResult,
			createTerminalCallCount: connection.createTerminalCallCount,
			hostDisposeCallCount: connection.disposeTerminalCallCount,
			reconnectResult,
		}, {
			startResult: undefined,
			createTerminalCallCount: 0,
			hostDisposeCallCount: 0,
			reconnectResult: { recovered: 0, total: 0 },
		});
	});

	test('createTerminal mints an ahp-terminal URI', async () => {
		await service.createTerminal(connection);
		const pty = terminalService.createPty();
		await pty.start();

		assert.strictEqual(URI.parse(connection.createdChannels[0]).scheme, 'ahp-terminal');
	});

	test('cleanup runs immediately for an instance already disposed when creation resolves', async () => {
		terminalService.disposeInstanceOnCreation = true;
		await service.createTerminal(connection);

		const pty = terminalService.createPty();
		const startResult = await pty.start();
		const reconnectResult = await service.reconnectTerminals(connection, connection.clientId);

		assert.deepStrictEqual({
			startResult,
			createTerminalCallCount: connection.createTerminalCallCount,
			hostDisposeCallCount: connection.disposeTerminalCallCount,
			reconnectResult,
		}, {
			startResult: undefined,
			createTerminalCallCount: 0,
			hostDisposeCallCount: 0,
			reconnectResult: { recovered: 0, total: 0 },
		});
	});
});

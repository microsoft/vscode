/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../../../base/common/event.js';
import { CancellationError, isCancellationError } from '../../../../../../../base/common/errors.js';
import type { IChannel } from '../../../../../../../base/parts/ipc/common/ipc.js';
import { mock } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { IRemoteAgentHostConnectionFactory, IRemoteAgentHostService, RemoteAgentHostsEnabledSettingId } from '../../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IRemoteAgentHostLocationPreferenceService } from '../../../../../../../platform/agentHost/common/remoteAgentHostLocationPreference.js';
import { ITunnelGatewayInventory, TUNNEL_DISCOVERY_UNAUTHORIZED, TunnelAuthenticationRequiredError } from '../../../../../../../platform/agentHost/common/tunnelAgentHost.js';
import { IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDialogService } from '../../../../../../../platform/dialogs/common/dialogs.js';
import { IEnvironmentService } from '../../../../../../../platform/environment/common/environment.js';
import { TestInstantiationService } from '../../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import type { IClientTransport } from '../../../../../../../platform/agentHost/common/state/sessionTransport.js';
import { ISharedProcessService } from '../../../../../../../platform/ipc/electron-browser/services.js';
import { ILogService, NullLogService } from '../../../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../../../platform/notification/common/notification.js';
import { IProductService } from '../../../../../../../platform/product/common/productService.js';
import { InMemoryStorageService, IStorageService } from '../../../../../../../platform/storage/common/storage.js';
import { IAuthenticationService, type AuthenticationSession } from '../../../../../../services/authentication/common/authentication.js';
import { TestProductService } from '../../../../../../test/common/workbenchTestServices.js';
import {
	selectDedicatedGatewayFallback,
	selectEditorGatewayEndpoint,
	selectGatewayFallbackAfterRejection,
	shouldNotifyTunnelFailover,
	TunnelAgentHostService,
	TunnelFailoverTracker,
} from '../../electron-browser/tunnelAgentHostServiceImpl.js';

function inventory(endpoints: ITunnelGatewayInventory['endpoints']): ITunnelGatewayInventory {
	return { userDataPath: '/data', endpoints };
}

const editorEndpoint = { type: 'editor', pid: 111, instanceId: 'editor-1', quality: 'insiders', endpointKind: 'socket', endpointLabel: '/tmp/editor-1.sock' } as const;
const secondEditorEndpoint = { type: 'editor', pid: 112, instanceId: 'editor-0', endpointKind: 'socket', endpointLabel: '/tmp/editor-0.sock' } as const;
const standaloneEndpoint = { type: 'standalone', pid: 222, instanceId: 'standalone-2', tunnelName: 'my-tunnel', endpointKind: 'tcp', endpointLabel: '127.0.0.1:9001' } as const;
const secondStandaloneEndpoint = { type: 'standalone', pid: 333, instanceId: 'standalone-1', endpointKind: 'tcp', endpointLabel: '127.0.0.1:9002' } as const;

suite('TunnelAgentHostService discovery', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createService(
		getSessions: (provider: string, scopes?: Parameters<IAuthenticationService['getSessions']>[1]) => readonly AuthenticationSession[],
		channel: IChannel = new class extends mock<IChannel>() { }(),
		options?: {
			onFactory: (factory: IRemoteAgentHostConnectionFactory) => void;
			createSession: (provider: string, scopes: readonly string[]) => Promise<AuthenticationSession>;
			dialogService?: IDialogService;
			configurationService?: IConfigurationService;
			tunnelApplicationConfig?: IProductService['tunnelApplicationConfig'];
			instantiationService?: Partial<IInstantiationService>;
		},
	): TunnelAgentHostService {
		const instantiationService = store.add(new TestInstantiationService());
		if (options?.instantiationService) {
			instantiationService.stub(IInstantiationService, options.instantiationService);
		}
		instantiationService.stub(ISharedProcessService, new class extends mock<ISharedProcessService>() {
			override getChannel(): IChannel {
				return channel;
			}
		}());
		instantiationService.stub(IRemoteAgentHostService, new class extends mock<IRemoteAgentHostService>() {
			override readonly onDidChangeConnections = Event.None;
			override registerConnectionFactory(factory: IRemoteAgentHostConnectionFactory) {
				options?.onFactory(factory);
				return { dispose() { } };
			}
		}());
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IConfigurationService, options?.configurationService ?? new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true }));
		instantiationService.stub(IAuthenticationService, new class extends mock<IAuthenticationService>() {
			override async getSessions(provider: string, scopes?: Parameters<IAuthenticationService['getSessions']>[1]): Promise<readonly AuthenticationSession[]> {
				return getSessions(provider, scopes);
			}
			override async createSession(provider: string, scopes: string[]): Promise<AuthenticationSession> {
				if (!options) {
					throw new Error('Unexpected interactive authentication');
				}
				return options.createSession(provider, scopes);
			}
		}());
		instantiationService.stub(IProductService, {
			...TestProductService,
			tunnelApplicationConfig: options?.tunnelApplicationConfig ?? {
				authenticationProviders: { github: { scopes: ['tunnel'] }, microsoft: { scopes: ['tunnel'] } },
				editorWebUrl: '',
				extension: { extensionId: 'test.remote-tunnels', friendlyName: 'Remote Tunnels' },
			},
		});
		instantiationService.stub(IStorageService, store.add(new InMemoryStorageService()));
		instantiationService.stub(IEnvironmentService, new class extends mock<IEnvironmentService>() { }());
		instantiationService.stub(IRemoteAgentHostLocationPreferenceService, new class extends mock<IRemoteAgentHostLocationPreferenceService>() {
			override getPreference() { return undefined; }
			override isEditorBound() { return false; }
			override setEditorBound() { }
		}());
		instantiationService.stub(IDialogService, options?.dialogService ?? new class extends mock<IDialogService>() { }());
		instantiationService.stub(INotificationService, new class extends mock<INotificationService>() { }());
		return store.add(instantiationService.createInstance(TunnelAgentHostService));
	}

	for (const authProvider of ['github', 'microsoft', undefined] as const) {
		test(`cached prompt-mode tunnels do not authenticate interactively (${authProvider ?? 'automatic provider'})`, async () => {
			let factory: IRemoteAgentHostConnectionFactory | undefined;
			const interactiveProviders: string[] = [];
			const service = createService(() => [], undefined, {
				onFactory: value => { factory = value; },
				createSession: async provider => {
					interactiveProviders.push(provider);
					return { id: provider, accessToken: 'token', scopes: ['tunnel'], account: { id: provider, label: provider } };
				},
			});
			for (let i = 0; i < 9; i++) {
				service.cacheTunnel({ tunnelId: `cached-${i}`, clusterId: 'cluster', name: 'Cached', tags: [], protocolVersion: 6, hostConnectionCount: 1 }, authProvider);
			}
			assert.ok(factory);
			await Promise.all(factory.entries.get().map(entry => assert.rejects(
				factory!.createConnection(entry, { userInitiated: false }),
				/No cached authentication available/,
			)));
			assert.deepStrictEqual(interactiveProviders, []);
		});
	}

	test('background connections still prompt for affinity when a cached token exists but no location preference is saved', async () => {
		let factory: IRemoteAgentHostConnectionFactory | undefined;
		const commands: string[] = [];
		let prompts = 0;
		const service = createService(
			() => [{ id: 'github', accessToken: 'token', scopes: ['tunnel'], account: { id: 'github', label: 'GitHub' } }],
			new class extends mock<IChannel>() {
				override async call<T>(command: string): Promise<T> {
					commands.push(command);
					return (command === 'prepareSelection'
						? { selectionId: 'selection', inventory: inventory([editorEndpoint]) }
						: undefined) as T;
				}
			}(),
			{
				onFactory: value => { factory = value; },
				createSession: async () => { throw new Error('Unexpected interactive authentication'); },
				dialogService: new class extends mock<IDialogService>() {
					override async prompt(): Promise<never> {
						prompts++;
						throw new Error('Affinity prompt shown');
					}
				}(),
			},
		);
		service.cacheTunnel({ tunnelId: 'cached', clusterId: 'cluster', name: 'Cached', tags: [], protocolVersion: 6, hostConnectionCount: 1 }, 'github');
		assert.ok(factory);
		await assert.rejects(factory.createConnection(factory.entries.get()[0], { userInitiated: false }), /Affinity prompt shown/);
		assert.deepStrictEqual({ commands, prompts }, { commands: ['prepareSelection'], prompts: 1 });
	});

	test('explicit tunnel connections can authenticate interactively', async () => {
		let factory: IRemoteAgentHostConnectionFactory | undefined;
		const interactiveProviders: string[] = [];
		const service = createService(() => [], new class extends mock<IChannel>() {
			override async call<T>(): Promise<T> {
				throw new Error('Authenticated connection reached the gateway');
			}
		}(), {
			onFactory: value => { factory = value; },
			createSession: async provider => {
				interactiveProviders.push(provider);
				return { id: provider, accessToken: 'token', scopes: ['tunnel'], account: { id: provider, label: provider } };
			},
		});
		service.cacheTunnel({ tunnelId: 'cached', clusterId: 'cluster', name: 'Cached', tags: [], protocolVersion: 6, hostConnectionCount: 1 }, 'github');
		assert.ok(factory);
		await assert.rejects(factory.createConnection(factory.entries.get()[0], { userInitiated: true }), /Authenticated connection reached the gateway/);
		assert.deepStrictEqual(interactiveProviders, ['github']);
	});

	test('rejects silent discovery when authentication is unavailable', async () => {
		const service = createService(() => []);
		await assert.rejects(service.listTunnels({ silent: true }), TunnelAuthenticationRequiredError);
	});

	test('turns an IPC authorization refusal into recovery for the provider that was used', async () => {
		const service = createService(provider => [{ id: provider, accessToken: 'token', scopes: ['tunnel'], account: { id: provider, label: provider } }], new class extends mock<IChannel>() {
			override async call<T>(): Promise<T> {
				throw Object.assign(new Error('Unauthorized'), { name: TUNNEL_DISCOVERY_UNAUTHORIZED });
			}
		}());
		await assert.rejects(service.listTunnels({ silent: true, authProvider: 'microsoft' }),
			error => error instanceof TunnelAuthenticationRequiredError && error.authProvider === 'microsoft');
	});

	test('a cached token without the tunnel scope fails silent discovery without network enumeration or prompting', async () => {
		const service = createService((provider, scopes) => provider === 'github' && scopes === undefined
			? [{ id: 'github', accessToken: 'token', scopes: ['user:email'], account: { id: 'account', label: 'Account' } }]
			: []);
		assert.strictEqual(await service.getAuthProvider({ silent: true }), undefined);
		await assert.rejects(service.listTunnels({ silent: true }), error => error instanceof TunnelAuthenticationRequiredError && error.authProvider === 'github');
	});

	for (const provider of ['github', 'microsoft'] as const) {
		test(`sign-in requests configured ${provider} tunnel scopes and retries discovery without connecting`, async () => {
			const sessions = new Map<string, AuthenticationSession>();
			const calls: string[] = [];
			const requested: { provider: string; scopes: readonly string[] }[] = [];
			const service = createService((provider, scopes) => {
				const session = sessions.get(provider);
				return session && (!Array.isArray(scopes) || scopes.every(scope => session.scopes.includes(scope))) ? [session] : [];
			}, new class extends mock<IChannel>() {
				override async call<T>(command: string): Promise<T> {
					calls.push(command);
					assert.strictEqual(command, 'listTunnels');
					return [] as T;
				}
			}(), {
				onFactory: () => { },
				tunnelApplicationConfig: {
					authenticationProviders: { github: { scopes: ['user:email', 'read:org'] }, microsoft: { scopes: ['tunnel'] } },
					editorWebUrl: '', extension: { extensionId: 'test', friendlyName: 'Test' },
				},
				createSession: async (provider, scopes) => {
					requested.push({ provider, scopes });
					const session = { id: provider, accessToken: 'token', scopes: [...scopes], account: { id: provider, label: provider } };
					sessions.set(provider, session);
					return session;
				},
			});
			await assert.rejects(service.listTunnels({ silent: true, authProvider: provider }), TunnelAuthenticationRequiredError);
			await service.signIn(provider);
			await service.listTunnels({ silent: true });
			assert.deepStrictEqual({ requested, calls }, {
				requested: [{ provider, scopes: provider === 'github' ? ['user:email', 'read:org'] : ['tunnel'] }], calls: ['listTunnels'],
			});
		});
	}

	for (const error of [new CancellationError(), new Error('Cancelled'), 'Cancelled']) {
		test(`normalizes GitHub cancellation (${typeof error === 'string' ? 'string' : error.name})`, async () => {
			const service = createService(() => [], undefined, {
				onFactory: () => { },
				createSession: async () => { throw error; },
			});
			await assert.rejects(service.signIn('github'), isCancellationError);
		});
	}

	test('does not interpret another provider error as GitHub cancellation', async () => {
		const error = new Error('Cancelled');
		const service = createService(() => [], undefined, {
			onFactory: () => { },
			createSession: async () => { throw error; },
		});
		await assert.rejects(service.signIn('microsoft'), actual => actual === error && !isCancellationError(actual));
	});

	test('sign-in propagates cancellation and failures and respects the remote-host gate', async () => {
		const configurationService = new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true });
		store.add(configurationService.onDidChangeConfigurationEmitter);
		let error: Error = new CancellationError();
		let calls = 0;
		const service = createService(() => [], undefined, {
			onFactory: () => { }, configurationService,
			createSession: async () => { calls++; throw error; },
		});
		await assert.rejects(service.signIn('github'), error);
		error = new Error('Authentication failed');
		await assert.rejects(service.signIn('github'), error);
		await configurationService.setUserConfiguration(RemoteAgentHostsEnabledSettingId, false);
		await assert.rejects(service.signIn('github'), /disabled/);
		assert.strictEqual(calls, 2);
	});

	test('discovery after sign-in uses the signed-in account when another account\'s session was rejected', async () => {
		const session = (account: string): AuthenticationSession => ({ id: account, accessToken: `${account}-token`, scopes: ['tunnel'], account: { id: account, label: account } });
		const sessions = [session('rejected')];
		const tokens: string[] = [];
		const service = createService(() => sessions, new class extends mock<IChannel>() {
			override async call<T>(_command: string, args: readonly string[]): Promise<T> {
				tokens.push(args[0]);
				if (args[0] === 'rejected-token') {
					throw Object.assign(new Error('Unauthorized'), { name: TUNNEL_DISCOVERY_UNAUTHORIZED });
				}
				return [] as T;
			}
		}(), {
			onFactory: () => { },
			createSession: async () => {
				sessions.push(session('signed-in'));
				return sessions[1];
			},
		});
		await assert.rejects(service.listTunnels({ authProvider: 'github' }), TunnelAuthenticationRequiredError);
		await service.signIn('github');
		await service.listTunnels({ authProvider: 'github' });
		assert.deepStrictEqual(tokens, ['rejected-token', 'signed-in-token']);
	});

	for (const connectedScopes of [['tunnel'], ['repo', 'tunnel']]) {
		test(`relay reconnects keep the account that the connection was established with after another account signs in (scopes: ${connectedScopes.join(', ')})`, async () => {
			const session = (account: string, scopes: string[]): AuthenticationSession => ({ id: account, accessToken: `${account}-token`, scopes, account: { id: account, label: account } });
			const sessions = [session('connected', connectedScopes)];
			const tokens: string[] = [];
			const transportFactories: (() => IClientTransport)[] = [];
			let factory: IRemoteAgentHostConnectionFactory | undefined;
			const service = createService((_provider, scopes) => Array.isArray(scopes) ? sessions.filter(session => session.scopes.join() === scopes.join()) : sessions, new class extends mock<IChannel>() {
				override async call<T>(command: string, args: readonly string[]): Promise<T> {
					if (command !== 'connect') {
						return undefined as T;
					}
					tokens.push(args[0]);
					return { connectionId: `relay-${tokens.length}`, address: 'tunnel:cached', selected: { serverType: 'editor' } } as T;
				}
				override listen<T>(): Event<T> {
					return Event.None;
				}
			}(), {
				onFactory: value => { factory = value; },
				createSession: async (_provider, scopes) => {
					sessions.push(session('signed-in', [...scopes]));
					return sessions[1];
				},
				instantiationService: {
					createInstance: (_ctor: unknown, ...args: unknown[]) => {
						transportFactories.push(args[1] as () => IClientTransport);
						return { dispose() { } };
					},
				},
			});
			service.cacheTunnel({ tunnelId: 'cached', clusterId: 'cluster', name: 'Cached', tags: [], protocolVersion: 6, hostConnectionCount: 1 }, 'github');
			assert.ok(factory);
			const { transportDisposable } = await factory.createConnection(factory.entries.get()[0], { userInitiated: true });
			assert.ok(transportDisposable);
			store.add(transportDisposable);
			await service.signIn('github');
			// The first transport adopts the connection that was just established, the second one reconnects the relay.
			for (let i = 0; i < 2; i++) {
				await store.add(transportFactories[0]()).connect();
			}
			assert.deepStrictEqual(tokens, ['connected-token', 'connected-token']);
		});
	}

	test('uses the explicit provider for listing, deletion and refresh after another provider was cached', async () => {
		const sessions = new Map<string, AuthenticationSession>();
		const session = (provider: string): AuthenticationSession => ({
			id: provider, accessToken: `${provider}-token`, scopes: ['tunnel'], account: { id: provider, label: provider },
		});
		sessions.set('microsoft', session('microsoft'));
		const calls: { command: string; args: readonly string[] }[] = [];
		const service = createService(provider => sessions.has(provider) ? [sessions.get(provider)!] : [], new class extends mock<IChannel>() {
			override async call<T>(command: string, args: readonly string[]): Promise<T> {
				calls.push({ command, args });
				return [] as T;
			}
		}());
		await service.listTunnels({ silent: true });
		sessions.set('github', session('github'));
		await service.listTunnels({ authProvider: 'github' });
		await service.getAuthProvider();
		await service.listTunnels({ authProvider: 'microsoft', silent: true });
		await service.deleteTunnel({ tunnelId: 'test', clusterId: 'cluster', name: 'Test', tags: [], protocolVersion: 6, hostConnectionCount: 1 }, 'github');
		await service.listTunnels({ authProvider: 'github' });

		assert.deepStrictEqual(calls, [
			{ command: 'listTunnels', args: ['microsoft-token', 'microsoft', undefined] },
			{ command: 'listTunnels', args: ['github-token', 'github', undefined] },
			{ command: 'listTunnels', args: ['microsoft-token', 'microsoft', undefined] },
			{ command: 'deleteTunnel', args: ['github-token', 'github', 'test', 'cluster'] },
			{ command: 'listTunnels', args: ['github-token', 'github', undefined] },
		]);
	});

	test('does not fall back to another provider when the explicit provider has no session', async () => {
		const service = createService(provider => provider === 'microsoft'
			? [{ id: 'microsoft', accessToken: 'token', scopes: ['tunnel'], account: { id: 'account', label: 'Account' } }]
			: []);
		await service.getAuthProvider({ silent: true });

		await assert.rejects(service.listTunnels({ silent: true, authProvider: 'github' }), error => error instanceof TunnelAuthenticationRequiredError && error.authProvider === 'github');
	});
});

suite('tunnelAgentHostServiceImpl - gateway selection', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	suite('selectEditorGatewayEndpoint / selectDedicatedGatewayFallback (deterministic candidates)', () => {
		test('selectEditorGatewayEndpoint picks the lexicographically smallest instanceId when multiple editors exist', () => {
			assert.deepStrictEqual(
				selectEditorGatewayEndpoint(inventory([editorEndpoint, secondEditorEndpoint])),
				secondEditorEndpoint,
			);
		});

		test('selectEditorGatewayEndpoint returns undefined when no editor endpoint exists', () => {
			assert.strictEqual(selectEditorGatewayEndpoint(inventory([standaloneEndpoint])), undefined);
		});

		test('selectDedicatedGatewayFallback picks the lexicographically smallest standalone instanceId when several exist', () => {
			assert.deepStrictEqual(
				selectDedicatedGatewayFallback(inventory([standaloneEndpoint, secondStandaloneEndpoint])),
				{ instanceId: 'standalone-1' },
			);
		});

		test('selectDedicatedGatewayFallback requests a new dedicated instance when no standalone endpoint exists', () => {
			assert.deepStrictEqual(selectDedicatedGatewayFallback(inventory([editorEndpoint])), { newDedicated: true });
		});
	});

	suite('selectGatewayFallbackAfterRejection', () => {
		test('retries the delegated instance instead of selecting or spawning a dedicated host', () => {
			assert.deepStrictEqual(
				selectGatewayFallbackAfterRejection({ instanceId: 'editor-1' }, { userDataPath: '/data', delegatedInstanceId: 'editor-1', endpoints: [] }),
				{ instanceId: 'editor-1' },
			);
		});

		test('a rejected editor endpoint falls back to the deterministic live standalone', () => {
			assert.deepStrictEqual(
				selectGatewayFallbackAfterRejection({ instanceId: 'editor-1' }, inventory([editorEndpoint, standaloneEndpoint, secondStandaloneEndpoint])),
				{ instanceId: 'standalone-1' },
			);
		});

		test('a rejected editor endpoint asks for a new dedicated instance when no standalone is live', () => {
			assert.deepStrictEqual(
				selectGatewayFallbackAfterRejection({ instanceId: 'editor-1' }, inventory([editorEndpoint, secondEditorEndpoint])),
				{ newDedicated: true },
			);
		});

		test('never retries the instance that was just rejected, even if it is the only standalone left', () => {
			assert.deepStrictEqual(
				selectGatewayFallbackAfterRejection({ instanceId: 'standalone-2' }, inventory([standaloneEndpoint])),
				{ newDedicated: true },
			);
		});

		test('a rejected new-dedicated request has no fallback (the gateway failed to spawn, not to reach)', () => {
			assert.strictEqual(
				selectGatewayFallbackAfterRejection({ newDedicated: true }, inventory([standaloneEndpoint])),
				undefined,
			);
		});
	});

	suite('shouldNotifyTunnelFailover', () => {
		test('notifies on a background reconnect that moved from an editor endpoint to a standalone one', () => {
			assert.strictEqual(shouldNotifyTunnelFailover('editor', 'standalone', false), true);
		});
		test('does not notify on the initial connect (no previously retained endpoint)', () => {
			assert.strictEqual(shouldNotifyTunnelFailover(undefined, 'standalone', false), false);
		});

		test('does not notify on a user-initiated reconnect, even editor -> standalone', () => {
			assert.strictEqual(shouldNotifyTunnelFailover('editor', 'standalone', true), false);
		});

		test('does not notify editor -> editor', () => {
			assert.strictEqual(shouldNotifyTunnelFailover('editor', 'editor', false), false);
		});

		test('does not notify standalone -> standalone', () => {
			assert.strictEqual(shouldNotifyTunnelFailover('standalone', 'standalone', false), false);
		});

		test('does not notify standalone -> editor', () => {
			assert.strictEqual(shouldNotifyTunnelFailover('standalone', 'editor', false), false);
		});

		test('does not notify when the previous or new server type is "unknown" (legacy protocol-v5 tunnels)', () => {
			assert.strictEqual(shouldNotifyTunnelFailover('unknown', 'standalone', false), false);
			assert.strictEqual(shouldNotifyTunnelFailover('editor', 'unknown', false), false);
		});

		test('notifies for an in-attempt editor -> standalone fallback even with no retained endpoint and a user-initiated connect', () => {
			assert.deepStrictEqual([
				shouldNotifyTunnelFailover(undefined, 'standalone', true, /*editorFallback*/ true),
				shouldNotifyTunnelFailover(undefined, 'standalone', false, /*editorFallback*/ true),
				shouldNotifyTunnelFailover('editor', 'standalone', true, /*editorFallback*/ true),
			], [true, true, true]);
		});

		test('does not repeat the in-attempt fallback notification once the address is already on a standalone host', () => {
			// A stale editor entry lingers for as long as its PID does, so
			// every reconnect repeats the same fallback — only the first may
			// notify.
			assert.strictEqual(shouldNotifyTunnelFailover('standalone', 'standalone', false, /*editorFallback*/ true), false);
		});
	});

	suite('TunnelFailoverTracker', () => {
		test('does not notify on the first (initial) registration for an address', () => {
			const tracker = new TunnelFailoverTracker();
			assert.strictEqual(tracker.recordAndShouldNotify('tunnel:abc', 'editor', true), false);
		});

		test('notifies exactly once when a background reconnect moves editor -> standalone for the same address', () => {
			const tracker = new TunnelFailoverTracker();
			tracker.recordAndShouldNotify('tunnel:abc', 'editor', true); // initial user-initiated connect
			assert.strictEqual(tracker.recordAndShouldNotify('tunnel:abc', 'standalone', false), true, 'first auto-reconnect after editor exit must notify');
		});

		test('does not notify again on a subsequent standalone -> standalone reconnect (no duplicates)', () => {
			const tracker = new TunnelFailoverTracker();
			tracker.recordAndShouldNotify('tunnel:abc', 'editor', true);
			tracker.recordAndShouldNotify('tunnel:abc', 'standalone', false); // notifies once
			assert.strictEqual(tracker.recordAndShouldNotify('tunnel:abc', 'standalone', false), false, 'must not notify again for the same steady state');
		});

		test('retains metadata across relay closure: a later reconnect still compares against the last successful registration', () => {
			const tracker = new TunnelFailoverTracker();
			tracker.recordAndShouldNotify('tunnel:abc', 'editor', true);
			// Simulate the relay closing and several failed reconnect attempts
			// never reaching a successful registration — the tracker is not
			// touched by those, so the retained "editor" state must survive.
			assert.strictEqual(tracker.recordAndShouldNotify('tunnel:abc', 'standalone', false), true);
		});

		test('tracks addresses independently', () => {
			const tracker = new TunnelFailoverTracker();
			tracker.recordAndShouldNotify('tunnel:one', 'editor', true);
			tracker.recordAndShouldNotify('tunnel:two', 'standalone', true);
			assert.strictEqual(tracker.recordAndShouldNotify('tunnel:one', 'standalone', false), true, 'tunnel:one had an editor endpoint, so this is a failover');
			assert.strictEqual(tracker.recordAndShouldNotify('tunnel:two', 'standalone', false), false, 'tunnel:two never had an editor endpoint');
		});

		test('a user-initiated reconnect updates the retained state without notifying, affecting later comparisons', () => {
			const tracker = new TunnelFailoverTracker();
			tracker.recordAndShouldNotify('tunnel:abc', 'editor', true);
			// User explicitly reconnects and picks standalone themselves.
			assert.strictEqual(tracker.recordAndShouldNotify('tunnel:abc', 'standalone', true), false, 'user-initiated changes never notify');
			// A later background reconnect keeps landing on standalone: no
			// notification, since there is no editor -> standalone transition.
			assert.strictEqual(tracker.recordAndShouldNotify('tunnel:abc', 'standalone', false), false);
		});

		test('an in-attempt editor fallback notifies once and leaves the address recorded as standalone', () => {
			const tracker = new TunnelFailoverTracker();
			assert.deepStrictEqual([
				// First connect of the window: the gateway rejected a stale
				// editor endpoint and we fell back inside the same attempt.
				tracker.recordAndShouldNotify('tunnel:abc', 'standalone', false, /*editorFallback*/ true),
				// The stale editor entry lingers, so the next reconnect repeats
				// the very same fallback — it must stay quiet.
				tracker.recordAndShouldNotify('tunnel:abc', 'standalone', false, /*editorFallback*/ true),
				// As must a plain reconnect that lands on the same standalone.
				tracker.recordAndShouldNotify('tunnel:abc', 'standalone', false),
			], [true, false, false]);
		});
	});

});

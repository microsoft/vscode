/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { getOrLoadAdditionalCertificates, resetCaches, type ProxyAgentParams, type ResolvedProxyInfo } from '@vscode/proxy-agent';
import { createServer, type AddressInfo } from 'net';
import { rootCertificates } from 'tls';
import { fetch as undiciFetch } from 'undici';
import { X509Certificate } from 'crypto';
import { streamToBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, type DisposableStore, type IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { DeferredPromise } from '../../../../base/common/async.js';
import { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { LogLevel, NullLogService } from '../../../log/common/log.js';
import { IProductService } from '../../../product/common/productService.js';
import { AuthInfo, IRequestService } from '../../../request/common/request.js';
import { AgentHostClientProxyChannel, createAgentHostClientProxyConnection, type IAgentHostClientProxyConnection } from '../../common/agentHostClientProxyChannel.js';
import { AgentHostProxyConfigKey } from '../../common/agentHostSchema.js';
import { AgentConfigurationService } from '../../node/agentConfigurationService.js';
import { AgentHostStateManager } from '../../node/agentHostStateManager.js';
import { AgentHostProxyResolver, getProxyUrlCredentials, IAgentHostProxyResolver, loadAgentHostCertificates, withoutProxyCredentials } from '../../node/agentHostProxyResolver.js';
import { ProxyEnvironmentIsolatedAgentHostProxyResolver } from './agentServiceTestUtils.js';
import { AgentHostRequestService } from '../../node/agentHostRequestService.js';
import { NetworkDiagnosticsService } from '../../node/networkDiagnosticsService.js';

class TestProxyResolver implements IAgentHostProxyResolver {
	declare readonly _serviceBrand: undefined;
	readonly onDidRegisterConnection = Event.None;
	readonly onDidChangeConfiguration = Event.None;
	readonly clientCertificates: readonly string[] = [];
	registerCertificateProvider(): IDisposable { return Disposable.None; }
	async loadClientCertificates(): Promise<readonly string[]> { return this.clientCertificates; }
	setClientCertificates(): void { }
	async loadCertificates(): Promise<string[]> { return ['native-ca', 'client-ca']; }

	lastInput: string | URL | Request | undefined;
	lastInit: RequestInit | undefined;
	fetchImpl: typeof globalThis.fetch = () => Promise.resolve(new Response());

	register(_clientId: string, _connection: IAgentHostClientProxyConnection) {
		return Disposable.None;
	}

	registerSharedNetworkClient(): IDisposable {
		return Disposable.None;
	}

	notifySharedNetworkClientChanged(): void { }

	async lookupClientKerberosAuthorization(): Promise<string | undefined> {
		return undefined;
	}

	async lookupKerberosAuthorization(): Promise<string | undefined> {
		return undefined;
	}

	async lookupBasicAuthorization(): Promise<undefined> {
		return undefined;
	}

	getConfigurationValue<T>(_key: string): T | undefined {
		return undefined;
	}

	resolveProxy(_url: string): Promise<string | undefined> {
		return Promise.resolve('http://proxy.example:8080');
	}

	async resolveProxyByURL(): Promise<ResolvedProxyInfo> {
		return { url: 'http://proxy.example:8080', type: 'PROXY', source: 'system', result: 'PROXY proxy.example:8080' };
	}

	fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
		this.lastInput = input;
		this.lastInit = init;
		return this.fetchImpl(input, init);
	}

	createWebSocket(): never {
		throw new Error('not used');
	}
}

class TestAgentHostProxyResolver extends AgentHostProxyResolver {
	kerberosLookup: { url: string; spn: string | undefined } | undefined;
	nativeKerberosFails = false;

	protected override async _lookupKerberosAuthorization(url: string, spn: string | undefined): Promise<string> {
		this.kerberosLookup = { url, spn };
		if (this.nativeKerberosFails) {
			throw new Error('No Kerberos ticket');
		}
		return 'token';
	}
}

function createAgentConfigurationService(disposables: Pick<DisposableStore, 'add'>): AgentConfigurationService {
	const logService = new NullLogService();
	const stateManager = disposables.add(new AgentHostStateManager(logService));
	return disposables.add(new AgentConfigurationService(stateManager, logService));
}

suite('AgentHostProxyResolver', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('invalidates the proxy library certificate cache when a client provider reconnects', async () => {
		const resolver = disposables.add(new AgentHostProxyResolver(createAgentConfigurationService(disposables), new NullLogService()));
		const params = upcastPartial<ProxyAgentParams>({
			loadSystemCertificatesFromNode: () => true,
			loadAdditionalCertificates: () => resolver.loadCertificates(),
		});
		resetCaches();
		disposables.add(toDisposable(() => resetCaches()));
		const native = await getOrLoadAdditionalCertificates(params);
		disposables.add(resolver.registerCertificateProvider('client', async () => [rootCertificates[0]]));
		const first = await getOrLoadAdditionalCertificates(params);
		disposables.add(resolver.registerCertificateProvider('client', async () => [rootCertificates[1]]));
		const second = await getOrLoadAdditionalCertificates(params);
		assert.deepStrictEqual({
			counts: [first.length - native.length, second.length - native.length],
			clientRoots: [first.at(-1), second.at(-1)],
		}, {
			counts: [1, 1],
			clientRoots: rootCertificates.slice(0, 2).map(certificate => new X509Certificate(certificate).toString()),
		});
	});

	test('loads client certificates on demand and coalesces concurrent consumers', async () => {
		const resolver = disposables.add(new AgentHostProxyResolver(createAgentConfigurationService(disposables), new NullLogService()));
		const pending = new DeferredPromise<readonly string[]>();
		const started = new DeferredPromise<void>();
		let calls = 0;
		disposables.add(resolver.registerCertificateProvider('client', () => {
			calls++;
			started.complete();
			return pending.p;
		}));
		assert.strictEqual(calls, 0);
		const first = resolver.loadClientCertificates();
		const second = resolver.loadClientCertificates();
		await started.p;
		pending.complete([rootCertificates[0]]);
		const loaded = await Promise.all([first, second]);
		await resolver.loadClientCertificates();
		assert.deepStrictEqual({
			calls,
			counts: loaded.map(certificates => certificates.length),
			same: loaded[0] === loaded[1],
		}, { calls: 1, counts: [1, 1], same: true });
	});

	test('keeps cached trust across disconnects and refreshes on a new connection', async () => {
		const resolver = disposables.add(new AgentHostProxyResolver(createAgentConfigurationService(disposables), new NullLogService()));
		const first = disposables.add(resolver.registerCertificateProvider('client', async () => [rootCertificates[0]]));
		await resolver.loadClientCertificates();
		const previous = resolver.clientCertificates;
		first.dispose();
		assert.strictEqual(await resolver.loadClientCertificates(), previous);
		let loads = 0;
		disposables.add(resolver.registerCertificateProvider('client', async () => { loads++; return [rootCertificates[1]]; }));
		assert.strictEqual(loads, 0);
		await resolver.loadClientCertificates();
		assert.deepStrictEqual({ loads, certificates: resolver.clientCertificates }, {
			loads: 1, certificates: [new X509Certificate(rootCertificates[1]).toString()],
		});
	});

	for (const reject of [false, true]) {
		test(`ignores a ${reject ? 'rejected' : 'successful'} stale certificate request after replacement`, async () => {
			const warnings: string[] = [];
			const log = new class extends NullLogService {
				override warn(message: string): void { warnings.push(message); }
			}();
			const resolver = disposables.add(new AgentHostProxyResolver(createAgentConfigurationService(disposables), log));
			const stale = new DeferredPromise<readonly string[]>();
			const started = new DeferredPromise<void>();
			const oldRegistration = disposables.add(resolver.registerCertificateProvider('client', () => {
				started.complete();
				return stale.p;
			}));
			const loading = resolver.loadClientCertificates();
			await started.p;
			disposables.add(resolver.registerCertificateProvider('client', async () => [rootCertificates[1]]));
			oldRegistration.dispose();
			await loading;
			if (reject) {
				stale.error(new Error('Stale loading failure'));
			} else {
				stale.complete([rootCertificates[0]]);
			}
			await resolver.loadClientCertificates();
			assert.deepStrictEqual({ certificates: resolver.clientCertificates, warnings }, {
				certificates: [new X509Certificate(rootCertificates[1]).toString()], warnings: [],
			});
		});
	}

	test('a failed certificate load keeps earlier trust without retrying until the client reconnects', async () => {
		const warnings: string[] = [];
		const log = new class extends NullLogService {
			override warn(message: string): void { warnings.push(message); }
		}();
		const resolver = disposables.add(new AgentHostProxyResolver(createAgentConfigurationService(disposables), log));
		resolver.setClientCertificates('client', [rootCertificates[0]]);
		let calls = 0;
		const load = async () => {
			if (++calls === 1) {
				throw new Error('Must not log certificate contents');
			}
			return [rootCertificates[1]];
		};
		disposables.add(resolver.registerCertificateProvider('client', load));
		const failed = await resolver.loadClientCertificates();
		await resolver.loadClientCertificates();
		const callsBeforeReconnect = calls;
		disposables.add(resolver.registerCertificateProvider('client', load));
		assert.deepStrictEqual({ failed, callsBeforeReconnect, reconnected: await resolver.loadClientCertificates(), warnings }, {
			failed: [new X509Certificate(rootCertificates[0]).toString()],
			callsBeforeReconnect: 1,
			reconnected: [new X509Certificate(rootCertificates[1]).toString()],
			warnings: ['[AgentHost] Failed to load client CA certificates; retaining previously loaded trust until the client reconnects.'],
		});
	});

	test('reconnecting without a certificate capability removes only that client trust', async () => {
		const resolver = disposables.add(new AgentHostProxyResolver(createAgentConfigurationService(disposables), new NullLogService()));
		disposables.add(resolver.registerCertificateProvider('first', async () => [rootCertificates[0]]));
		disposables.add(resolver.registerCertificateProvider('other', async () => [rootCertificates[1]]));
		await resolver.loadClientCertificates();
		disposables.add(resolver.registerCertificateProvider('first', undefined));
		assert.deepStrictEqual(await resolver.loadClientCertificates(), [new X509Certificate(rootCertificates[1]).toString()]);
	});

	test('loads native certificates once and shares them with the current client roots', async () => {
		let nativeLoads = 0;
		const resolver = disposables.add(new class extends AgentHostProxyResolver {
			protected override async _loadNativeCertificates(): Promise<string[]> {
				nativeLoads++;
				return ['native-ca'];
			}
		}(createAgentConfigurationService(disposables), new NullLogService()));
		const [first, second] = rootCertificates.slice(0, 2).map(certificate => new X509Certificate(certificate).toString());
		disposables.add(resolver.registerCertificateProvider('client', async () => [first]));
		const initial = await Promise.all([resolver.loadCertificates(), resolver.loadCertificates()]);
		disposables.add(resolver.registerCertificateProvider('client', async () => [second]));
		assert.deepStrictEqual({ initial, reconnected: await resolver.loadCertificates(), nativeLoads }, {
			initial: [['native-ca', first], ['native-ca', first]],
			reconnected: ['native-ca', second],
			nativeLoads: 1,
		});
	});

	test('retains only client certificates in memory and combines them with native trust for AH requests', async () => {
		const configurationService = createAgentConfigurationService(disposables);
		const resolver = disposables.add(new AgentHostProxyResolver(configurationService, new NullLogService()));
		const environment = { ...process.env };
		let changes = 0;
		disposables.add(resolver.onDidChangeConfiguration(() => changes++));
		const certificate = new X509Certificate(rootCertificates[0]).toString();
		resolver.setClientCertificates('first', [certificate]);
		resolver.setClientCertificates('second', [certificate]);
		resolver.setClientCertificates('first', []);
		const combined = await resolver.loadCertificates();
		assert.deepStrictEqual({
			clientCertificates: resolver.clientCertificates,
			includesClient: combined.includes(certificate),
			changes,
			environmentUnchanged: JSON.stringify(process.env) === JSON.stringify(environment),
		}, { clientCertificates: [certificate], includesClient: true, changes: 1, environmentUnchanged: true });
		resolver.setClientCertificates('second', []);
		assert.deepStrictEqual({ certificates: resolver.clientCertificates, changes }, { certificates: [], changes: 2 });
	});

	test('warns and skips malformed certificates without rejecting valid client trust', () => {
		const configurationService = createAgentConfigurationService(disposables);
		const warnings: string[] = [];
		const log = new class extends NullLogService {
			override warn(message: string): void { warnings.push(message); }
		}();
		const resolver = disposables.add(new AgentHostProxyResolver(configurationService, log));
		const certificate = new X509Certificate(rootCertificates[0]).toString();
		resolver.setClientCertificates('client', [certificate, 'invalid-secret-PEM']);
		assert.deepStrictEqual({ certificates: resolver.clientCertificates, warnings }, {
			certificates: [certificate],
			warnings: ['[Certificates] Ignored 1 invalid CA certificate(s).'],
		});
	});

	test('does not refresh networking for reordered or duplicate client certificates', () => {
		const configurationService = createAgentConfigurationService(disposables);
		const resolver = disposables.add(new AgentHostProxyResolver(configurationService, new NullLogService()));
		const certificates = rootCertificates.slice(0, 2).map(certificate => new X509Certificate(certificate).toString()).sort();
		let changes = 0;
		disposables.add(resolver.onDidChangeConfiguration(() => changes++));
		resolver.setClientCertificates('client', certificates);
		resolver.setClientCertificates('client', [certificates[1], certificates[0], certificates[1]]);
		resolver.setClientCertificates('client', [`${certificates[1].replace(/\n/g, '\r\n')}\n${certificates[0]}`]);
		assert.deepStrictEqual({ certificates: resolver.clientCertificates, changes }, { certificates, changes: 1 });
	});

	test('an invalid-only update removes that client roots without removing another client roots', () => {
		const configurationService = createAgentConfigurationService(disposables);
		const resolver = disposables.add(new AgentHostProxyResolver(configurationService, new NullLogService()));
		const certificate = new X509Certificate(rootCertificates[0]).toString();
		resolver.setClientCertificates('client', [rootCertificates[1]]);
		resolver.setClientCertificates('other', [certificate]);
		resolver.setClientCertificates('client', ['invalid PEM']);
		assert.deepStrictEqual(resolver.clientCertificates, [certificate]);
	});

	test('loads system and process CA certificates without changing the source arrays', async () => {
		const systemCertificates = ['system-ca'];
		const extraCertificates = ['extra-ca'];
		const certificates = await loadAgentHostCertificates(new NullLogService(), extraCertificates, async () => systemCertificates);

		assert.deepStrictEqual({ certificates, systemCertificates, extraCertificates }, {
			certificates: ['system-ca', 'extra-ca'],
			systemCertificates: ['system-ca'],
			extraCertificates: ['extra-ca'],
		});
	});

	test('preserves system CA certificates when no process CA certificates are supplied', async () => {
		const certificates = await loadAgentHostCertificates(new NullLogService(), [], async () => ['system-ca']);
		assert.deepStrictEqual(certificates, ['system-ca']);
	});

	test('loads system CA certificates with Node.js\' loader only when requested', async () => {
		const loadFromNode: boolean[] = [];
		const loader: Parameters<typeof loadAgentHostCertificates>[2] = async params => {
			loadFromNode.push(!!params.loadSystemCertificatesFromNode());
			return [];
		};
		await loadAgentHostCertificates(new NullLogService(), [], loader, false);
		await loadAgentHostCertificates(new NullLogService(), [], loader);
		assert.deepStrictEqual(loadFromNode, [false, true]);
	});

	test('propagates certificate loading errors', async () => {
		const error = new Error('Certificate loading failed');
		await assert.rejects(loadAgentHostCertificates(new NullLogService(), ['extra-ca'], async () => { throw error; }), error);
	});

	test('fires when the first connection registers and after all connections reconnect', () => {
		const configurationService = createAgentConfigurationService(disposables);
		const resolver = disposables.add(new AgentHostProxyResolver(configurationService, new NullLogService()));
		let registrations = 0;
		disposables.add(resolver.onDidRegisterConnection(() => registrations++));
		const connection: IAgentHostClientProxyConnection = {
			resolveProxy: async () => undefined,
			lookupAuthorization: async () => undefined,
		};

		const first = disposables.add(resolver.register('first', connection));
		const afterFirst = registrations;
		const second = disposables.add(resolver.register('second', connection));
		const afterSecond = registrations;
		first.dispose();
		second.dispose();
		disposables.add(resolver.register('third', connection));

		assert.deepStrictEqual({ afterFirst, afterSecond, afterReconnect: registrations }, {
			afterFirst: 1,
			afterSecond: 1,
			afterReconnect: 2,
		});
	});

	test('reads manually configured proxy settings from Agent Host configuration', async () => {
		const configurationService = createAgentConfigurationService(disposables);
		// A CI agent's NO_PROXY may list the test URL, which would take precedence over the configured proxy.
		const resolver = disposables.add(new ProxyEnvironmentIsolatedAgentHostProxyResolver(configurationService, new NullLogService()));
		let configurationChanges = 0;
		disposables.add(resolver.onDidChangeConfiguration(() => configurationChanges++));
		configurationService.updateRootConfig({ [AgentHostProxyConfigKey.Proxy]: 'http://proxy.example:8080' });

		assert.deepStrictEqual({
			proxy: await resolver.resolveProxy('https://example.com'),
			configurationChanges,
		}, {
			proxy: 'http://proxy.example:8080',
			configurationChanges: 1,
		});
	});

	test('honors http.proxySupport and the system certificate settings of the client', async () => {
		resetCaches();
		disposables.add(toDisposable(() => resetCaches()));
		const configurationService = createAgentConfigurationService(disposables);
		configurationService.updateRootConfig({ [AgentHostProxyConfigKey.Proxy]: 'http://proxy.example:8080' });
		const nativeLoads: boolean[] = [];
		const resolver = disposables.add(new class extends ProxyEnvironmentIsolatedAgentHostProxyResolver {
			protected override async _loadNativeCertificates(loadFromNode: boolean): Promise<string[]> {
				nativeLoads.push(loadFromNode);
				return [];
			}
			protected override _getFetch(): typeof globalThis.fetch {
				return async (_input, init) => new Response((init as { dispatcher?: object } | undefined)?.dispatcher?.constructor.name ?? 'none');
			}
		}(configurationService, new NullLogService()));
		let changes = 0;
		disposables.add(resolver.onDidChangeConfiguration(() => changes++));
		const request = async () => ({
			proxy: await resolver.resolveProxy('https://example.com'),
			dispatcher: await (await resolver.fetch('https://example.com')).text(),
		});

		const defaults = await request();
		configurationService.updateRootConfig({ [AgentHostProxyConfigKey.ProxySupport]: 'off' });
		const off = await request();
		configurationService.updateRootConfig({ [AgentHostProxyConfigKey.SystemCertificates]: false });
		const withoutCertificates = await request();
		configurationService.updateRootConfig({ [AgentHostProxyConfigKey.SystemCertificates]: true, [AgentHostProxyConfigKey.SystemCertificatesNode]: false });
		const withoutNodeCertificates = await request();

		assert.deepStrictEqual({ defaults, off, withoutCertificates, withoutNodeCertificates, nativeLoads, changes }, {
			defaults: { proxy: 'http://proxy.example:8080', dispatcher: 'ProxyAgent' },
			off: { proxy: undefined, dispatcher: 'Agent' },
			withoutCertificates: { proxy: undefined, dispatcher: 'none' },
			withoutNodeCertificates: { proxy: undefined, dispatcher: 'Agent' },
			nativeLoads: [true, false],
			changes: 3,
		});
	});

	test('reads local mirrored proxy values as transient before construction', () => {
		const configurationService = createAgentConfigurationService(disposables);
		configurationService.updateRootConfig({ [AgentHostProxyConfigKey.Proxy]: 'http://stale-proxy.example:8080' });
		configurationService.publishRootTransientValues({ [AgentHostProxyConfigKey.Proxy]: undefined });
		const resolver = disposables.add(new AgentHostProxyResolver(configurationService, new NullLogService()));

		assert.deepStrictEqual({
			configuration: configurationService.getRootConfigValues?.()[AgentHostProxyConfigKey.Proxy],
			resolver: resolver.getConfigurationValue(AgentHostProxyConfigKey.Proxy),
		}, {
			configuration: undefined,
			resolver: undefined,
		});
	});

	test('proxy resolution logs only the origins of the URLs it resolves (no path, query or userinfo)', async () => {
		const messages: string[] = [];
		const capture = (values: unknown[]) => messages.push(values.filter(value => typeof value === 'string').join(' '));
		const log = new class extends NullLogService {
			override getLevel(): LogLevel { return LogLevel.Trace; }
			override trace(message: string, ...args: unknown[]): void { capture([message, ...args]); }
			override debug(message: string, ...args: unknown[]): void { capture([message, ...args]); }
		};
		const resolver = disposables.add(new AgentHostProxyResolver(createAgentConfigurationService(disposables), log));
		await resolver.resolveProxy('https://acct.blob.core.windows.net/container/MAI-Code-1.1-Flash/5/model.gguf?sv=2024&sig=SECRET');
		assert.deepStrictEqual({
			leaked: messages.filter(message => /SECRET|sig=|container|MAI-Code|model\.gguf|\?/.test(message)),
			loggedOrigin: messages.some(message => message.includes('https://acct.blob.core.windows.net')),
		}, {
			leaked: [],
			loggedOrigin: true,
		});
	});

	test('authenticates its own requests with this machine\'s Kerberos ticket for the configured principal, then a client sharing the network', async () => {
		const configurationService = createAgentConfigurationService(disposables);
		configurationService.updateRootConfig({ [AgentHostProxyConfigKey.ProxyKerberosServicePrincipal]: 'HTTP/configured.proxy' });
		const resolver = disposables.add(new TestAgentHostProxyResolver(configurationService, new NullLogService()));
		disposables.add(resolver.register('window', {
			resolveProxy: async () => undefined,
			lookupAuthorization: async () => undefined,
		}));
		disposables.add(resolver.registerSharedNetworkClient('wsl', {
			resolveProxy: async () => undefined,
			lookupKerberosAuthorization: async proxyUrl => `Negotiate client-token for ${proxyUrl}`,
			lookupBasicAuthorization: async () => undefined,
		}));
		const { lookupProxyAuthorization } = (resolver as unknown as {
			_getProxyResolver(): { readonly params: ProxyAgentParams };
		})._getProxyResolver().params;
		const lookup = () => lookupProxyAuthorization!('http://proxy.example:8080', 'Negotiate', {});

		const native = await lookup();
		const nativeLookup = resolver.kerberosLookup;
		resolver.nativeKerberosFails = true;
		const fallback = await lookup();

		assert.deepStrictEqual({ native, nativeLookup, fallback }, {
			native: 'Negotiate token',
			nativeLookup: { url: 'http://proxy.example:8080', spn: 'HTTP/configured.proxy' },
			fallback: 'Negotiate client-token for http://proxy.example:8080',
		});
	});

	test('authenticates its own requests with Basic credentials from a client sharing the network', async () => {
		const resolver = disposables.add(new ProxyEnvironmentIsolatedAgentHostProxyResolver(createAgentConfigurationService(disposables), new NullLogService()));
		const lookups: [string, string | undefined, number][] = [];
		disposables.add(resolver.registerSharedNetworkClient('failing', {
			resolveProxy: async () => undefined,
			lookupKerberosAuthorization: async () => undefined,
			lookupBasicAuthorization: async () => { throw new Error('disconnected'); },
		}));
		disposables.add(resolver.registerSharedNetworkClient('wsl', {
			resolveProxy: async () => undefined,
			lookupKerberosAuthorization: async () => undefined,
			lookupBasicAuthorization: async (proxyUrl, realm, attempt) => {
				lookups.push([proxyUrl, realm, attempt]);
				return proxyUrl.includes('proxy.example') ? { username: 'user', password: 'secret' } : undefined;
			},
		}));
		const { lookupProxyAuthorization } = (resolver as unknown as {
			_getProxyResolver(): { readonly params: ProxyAgentParams };
		})._getProxyResolver().params;

		const authorized = await lookupProxyAuthorization!('http://proxy.example:8080/', 'Basic realm="Corp"', {});
		const secure = await lookupProxyAuthorization!('https://user:pass@proxy.example/', 'Basic', {});
		const state = {};
		const declined = [
			await lookupProxyAuthorization!('http://other.example/', 'Basic', state),
			await lookupProxyAuthorization!('http://other.example/', 'Basic', state),
		];

		assert.deepStrictEqual({ authorized, secure, declined, lookups }, {
			authorized: 'Basic dXNlcjpzZWNyZXQ=',
			secure: 'Basic dXNlcjpzZWNyZXQ=',
			declined: [undefined, undefined],
			// The default port of an HTTPS proxy needs its scheme, and the credentials in a proxy URL stay with the host.
			lookups: [
				['http://proxy.example:8080', 'Corp', 1],
				['https://proxy.example', undefined, 1],
				['http://other.example', undefined, 1],
				['http://other.example', undefined, 2],
			],
		});
	});

	test('looks up Basic credentials for the Copilot runtime from a renderer, with the proxy\'s default port, else a client sharing the network', async () => {
		const local = disposables.add(new ProxyEnvironmentIsolatedAgentHostProxyResolver(createAgentConfigurationService(disposables), new NullLogService()));
		const authInfos: AuthInfo[] = [];
		disposables.add(local.register('window', {
			resolveProxy: async () => undefined,
			lookupAuthorization: async authInfo => {
				authInfos.push(authInfo);
				return { username: 'local', password: 'secret' };
			},
		}));
		const wsl = disposables.add(new ProxyEnvironmentIsolatedAgentHostProxyResolver(createAgentConfigurationService(disposables), new NullLogService()));
		const lookups: [string, string | undefined, number][] = [];
		disposables.add(wsl.registerSharedNetworkClient('wsl', {
			resolveProxy: async () => undefined,
			lookupKerberosAuthorization: async () => undefined,
			lookupBasicAuthorization: async (proxyUrl, realm, attempt) => {
				lookups.push([proxyUrl, realm, attempt]);
				return { username: 'wsl', password: 'secret' };
			},
		}));

		assert.deepStrictEqual({
			local: [
				await local.lookupBasicAuthorization('http://pac.proxy:3128', 'Squid', 1),
				await local.lookupBasicAuthorization('https://pac.proxy', undefined, 2),
				await local.lookupBasicAuthorization('not a proxy', undefined, 1),
			],
			authInfos,
			wsl: await wsl.lookupBasicAuthorization('http://pac.proxy', 'Squid', 1),
			lookups,
		}, {
			local: [{ username: 'local', password: 'secret' }, { username: 'local', password: 'secret' }, undefined],
			authInfos: [
				{ scheme: 'basic', host: 'pac.proxy', port: 3128, realm: 'Squid', isProxy: true, attempt: 1 },
				{ scheme: 'basic', host: 'pac.proxy', port: 443, realm: '', isProxy: true, attempt: 2 },
			],
			wsl: { username: 'wsl', password: 'secret' },
			lookups: [['http://pac.proxy', 'Squid', 1]],
		});
	});

	// undici's fetch needs Node.js: the Electron test runner exposes Chromium's fetch, which ignores the dispatcher.
	(process.versions.electron ? test.skip : test)('answers the credentials of the http.proxy setting for its own requests instead of sending them with the proxy URL, until the proxy rejects them', async () => {
		const valid = 'Basic dXNlcjpzZWNyZXQ=';
		const connects: string[][] = [];
		// Like Squid, the proxy checks only the first Proxy-Authorization header.
		const proxy = createServer(socket => socket.once('data', data => {
			const authorizations = data.toString().split('\r\n')
				.filter(line => /^proxy-authorization:/i.test(line))
				.map(line => line.replace(/^proxy-authorization:\s*/i, ''));
			connects.push(authorizations);
			socket.end(authorizations[0] === valid
				? 'HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n'
				: 'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Corp"\r\nContent-Length: 0\r\n\r\n');
		}));
		disposables.add(toDisposable(() => proxy.close()));
		await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
		const configurationService = createAgentConfigurationService(disposables);
		configurationService.updateRootConfig({ [AgentHostProxyConfigKey.Proxy]: `http://stale:pa%40ss@127.0.0.1:${(proxy.address() as AddressInfo).port}` });
		const resolver = disposables.add(new class extends ProxyEnvironmentIsolatedAgentHostProxyResolver {
			// The Electron test runner's global fetch is Chromium's, which ignores the proxy dispatcher.
			protected override _getFetch(): typeof globalThis.fetch {
				return undiciFetch as unknown as typeof globalThis.fetch;
			}
		}(configurationService, new NullLogService()));
		const attempts: number[] = [];
		disposables.add(resolver.register('window', {
			resolveProxy: async () => undefined,
			// Like Electron's login handler, the renderer answers the credentials of its own http.proxy setting first.
			lookupAuthorization: async ({ attempt }) => {
				attempts.push(attempt);
				return attempt === 1 ? { username: 'stale', password: 'pa@ss' } : attempt === 2 ? { username: 'user', password: 'secret' } : undefined;
			},
		}));

		const error = await resolver.fetch('https://example.invalid/').then(() => undefined, (error: Error) => error);

		assert.deepStrictEqual({ failed: !!error, connects, attempts }, {
			failed: true,
			connects: [
				[],
				['Basic c3RhbGU6cGFAc3M='],
				['Basic c3RhbGU6cGFAc3M='],
				[valid],
			],
			// The renderer is told that the credentials of its http.proxy setting were rejected.
			attempts: [1, 2],
		});
	});

	test('takes one attempt more to reach a client only in requests that answered the configured credentials', async () => {
		const configurationService = createAgentConfigurationService(disposables);
		configurationService.updateRootConfig({ [AgentHostProxyConfigKey.Proxy]: 'http://stale:pa%40ss@proxy.example:8080' });
		const resolver = disposables.add(new ProxyEnvironmentIsolatedAgentHostProxyResolver(configurationService, new NullLogService()));
		const attempts: number[] = [];
		disposables.add(resolver.register('window', {
			resolveProxy: async () => undefined,
			// The renderer answers stale stored credentials first, then shows its dialog.
			lookupAuthorization: async ({ attempt }) => {
				attempts.push(attempt);
				return attempt === 1 ? { username: 'stored', password: 'old' } : { username: 'user', password: 'secret' };
			},
		}));
		const { lookupProxyAuthorization } = (resolver as unknown as {
			_getProxyResolver(): { readonly params: ProxyAgentParams };
		})._getProxyResolver().params;
		// Each request passes its own state through its 407 retries.
		const exchange = async (state: Record<string, unknown>) => {
			const authorizations: (string | undefined)[] = [];
			for (let i = 0; i < 3; i++) {
				authorizations.push(await lookupProxyAuthorization!('http://proxy.example:8080', 'Basic realm="Corp"', state));
			}
			return authorizations;
		};

		assert.deepStrictEqual({
			configured: await exchange({}),
			later: await exchange({}),
			attempts,
		}, {
			// The configured credentials, cached once, then the client's.
			configured: ['Basic c3RhbGU6cGFAc3M=', 'Basic c3RhbGU6cGFAc3M=', 'Basic c3RvcmVkOm9sZA=='],
			// The client's cached credentials, then its first and second attempts.
			later: ['Basic c3RvcmVkOm9sZA==', 'Basic c3RvcmVkOm9sZA==', 'Basic dXNlcjpzZWNyZXQ='],
			attempts: [1, 1, 2],
		});
	});

	test('answers the credentials of a proxy environment variable only for the proxy it names, else a client\'s', async () => {
		const resolver = disposables.add(new class extends AgentHostProxyResolver {
			protected override _getProxyEnvironment(): NodeJS.ProcessEnv {
				return { HTTPS_PROXY: 'http://env:secret@proxy.example:8080' };
			}
		}(createAgentConfigurationService(disposables), new NullLogService()));
		const lookups: [string, string | undefined, number][] = [];
		disposables.add(resolver.registerSharedNetworkClient('wsl', {
			resolveProxy: async () => undefined,
			lookupKerberosAuthorization: async () => undefined,
			lookupBasicAuthorization: async (proxyUrl, realm, attempt) => {
				lookups.push([proxyUrl, realm, attempt]);
				return { username: 'user', password: 'secret' };
			},
		}));
		const { lookupProxyAuthorization } = (resolver as unknown as {
			_getProxyResolver(): { readonly params: ProxyAgentParams };
		})._getProxyResolver().params;

		assert.deepStrictEqual({
			named: await lookupProxyAuthorization!('http://proxy.example:8080', 'Basic realm="Corp"', {}),
			otherScheme: await lookupProxyAuthorization!('https://proxy.example:8080', 'Basic realm="Corp"', {}),
			lookups,
		}, {
			named: 'Basic ZW52OnNlY3JldA==',
			otherScheme: 'Basic dXNlcjpzZWNyZXQ=',
			lookups: [['https://proxy.example:8080', 'Corp', 1]],
		});
	});

	test('removes the credentials only from HTTP(S) proxy URLs', () => {
		assert.deepStrictEqual([
			'http://user:pass@proxy.example:8080/',
			'https://user@proxy.example',
			'http://proxy.example:8080',
			'socks5://user:pass@proxy.example:1080',
			'not a URL',
			undefined,
		].map(proxyURL => withoutProxyCredentials(proxyURL)), [
			'http://proxy.example:8080',
			'https://proxy.example',
			'http://proxy.example:8080',
			'socks5://user:pass@proxy.example:1080',
			'not a URL',
			undefined,
		]);
	});

	test('reads the Basic credentials of a proxy URL naming the proxy, including password-only ones', () => {
		assert.deepStrictEqual([
			'http://us%40er:pa%3Ass@proxy.example:8080',
			'http://:token@proxy.example:8080',
			'http://user@proxy.example:8080',
			'http://us%3Aer:pass@proxy.example:8080',
			'http://user:pass@other.example:8080',
			'http://proxy.example:8080',
		].map(configured => getProxyUrlCredentials(configured, 'http://proxy.example:8080')), [
			{ username: 'us@er', password: 'pa:ss' },
			{ username: '', password: 'token' },
			{ username: 'user', password: '' },
			undefined,
			undefined,
			undefined,
		]);
	});

	test('resolves proxies through a client sharing the network only while it is registered', async () => {
		const resolver = disposables.add(new ProxyEnvironmentIsolatedAgentHostProxyResolver(createAgentConfigurationService(disposables), new NullLogService()));
		let registrations = 0;
		disposables.add(resolver.onDidRegisterConnection(() => registrations++));
		const resolved: string[] = [];
		const client = disposables.add(resolver.registerSharedNetworkClient('wsl', {
			resolveProxy: async url => {
				resolved.push(url);
				return 'PROXY proxy.example:8080';
			},
			lookupKerberosAuthorization: async () => undefined,
			lookupBasicAuthorization: async () => undefined,
		}));
		const shared = await resolver.resolveProxy('https://shared.example/path');
		const sharedInfo = await resolver.resolveProxyByURL('https://shared-info.example/path');
		client.dispose();
		const afterDisconnect = await resolver.resolveProxy('https://disconnected.example/path');
		const afterDisconnectInfo = await resolver.resolveProxyByURL('https://disconnected.example/path');

		assert.deepStrictEqual({ shared, sharedInfo, afterDisconnect, afterDisconnectInfo, resolved, registrations }, {
			shared: 'http://proxy.example:8080',
			sharedInfo: { url: 'http://proxy.example:8080', type: 'PROXY', source: 'system', result: 'PROXY proxy.example:8080' },
			afterDisconnect: undefined,
			afterDisconnectInfo: { url: undefined, type: 'DIRECT', source: 'remote', result: 'DIRECT' },
			resolved: ['https://shared.example/path', 'https://shared-info.example/path'],
			registrations: 1,
		});
	});

	test('re-resolves proxies when a client sharing the network reports a change', async () => {
		const resolver = disposables.add(new ProxyEnvironmentIsolatedAgentHostProxyResolver(createAgentConfigurationService(disposables), new NullLogService()));
		let changes = 0;
		disposables.add(resolver.onDidChangeConfiguration(() => changes++));
		let clientProxy = 'PROXY first.example:8080';
		disposables.add(resolver.registerSharedNetworkClient('wsl', {
			resolveProxy: async () => clientProxy,
			lookupKerberosAuthorization: async () => undefined,
			lookupBasicAuthorization: async () => undefined,
		}));
		const before = await resolver.resolveProxy('https://shared.example/path');

		clientProxy = 'DIRECT';
		resolver.notifySharedNetworkClientChanged('unknown');
		resolver.notifySharedNetworkClientChanged('wsl');
		const after = await resolver.resolveProxy('https://shared.example/path');

		assert.deepStrictEqual({ before, after, changes }, { before: 'http://first.example:8080', after: undefined, changes: 1 });
	});

	test('drops the loopback proxies of a client sharing the network that this machine cannot reach', async () => {
		const server = createServer();
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		const { port } = server.address() as AddressInfo;
		await new Promise<void>(resolve => server.close(() => resolve()));
		const resolveLoopbackProxy = async () => `PROXY 127.0.0.1:${port}`;
		const shared = disposables.add(new ProxyEnvironmentIsolatedAgentHostProxyResolver(createAgentConfigurationService(disposables), new NullLogService()));
		disposables.add(shared.registerSharedNetworkClient('wsl', {
			resolveProxy: resolveLoopbackProxy,
			lookupKerberosAuthorization: async () => undefined,
			lookupBasicAuthorization: async () => undefined,
		}));
		// The renderers of a local agent host resolve proxies on this machine.
		const local = disposables.add(new ProxyEnvironmentIsolatedAgentHostProxyResolver(createAgentConfigurationService(disposables), new NullLogService()));
		disposables.add(local.register('renderer', {
			resolveProxy: resolveLoopbackProxy,
			lookupAuthorization: async () => undefined,
		}));

		assert.deepStrictEqual({
			shared: await shared.resolveProxy('https://shared.example/path'),
			sharedInfo: await shared.resolveProxyByURL('https://shared-info.example/path'),
			local: await local.resolveProxy('https://local.example/path'),
		}, {
			shared: undefined,
			sharedInfo: { url: undefined, type: 'EMPTY', source: 'system', result: undefined },
			local: `http://127.0.0.1:${port}`,
		});
	});

	test('uses this machine\'s Kerberos ticket for the requested principal before those of clients sharing the network', async () => {
		const configurationService = createAgentConfigurationService(disposables);
		configurationService.updateRootConfig({ [AgentHostProxyConfigKey.ProxyKerberosServicePrincipal]: 'HTTP/configured.proxy' });
		const resolver = disposables.add(new TestAgentHostProxyResolver(configurationService, new NullLogService()));
		const lookups: string[] = [];
		disposables.add(resolver.registerSharedNetworkClient('failing', {
			resolveProxy: async () => undefined,
			lookupKerberosAuthorization: async () => { throw new Error('disconnected'); },
			lookupBasicAuthorization: async () => undefined,
		}));
		disposables.add(resolver.registerSharedNetworkClient('wsl', {
			resolveProxy: async () => undefined,
			lookupBasicAuthorization: async () => undefined,
			lookupKerberosAuthorization: async proxyUrl => {
				lookups.push(`client ${proxyUrl}`);
				return 'Negotiate client-token';
			},
		}));
		const lookup = () => resolver.lookupKerberosAuthorization('http://proxy.example', 'HTTP/proxy.example@EXAMPLE.COM');

		const native = await lookup();
		resolver.nativeKerberosFails = true;
		const fallback = await lookup();

		assert.deepStrictEqual({ native, fallback, nativeLookup: resolver.kerberosLookup, lookups }, {
			native: 'Negotiate token',
			fallback: 'Negotiate client-token',
			nativeLookup: { url: 'http://proxy.example', spn: 'HTTP/proxy.example@EXAMPLE.COM' },
			lookups: ['client http://proxy.example'],
		});
	});
});

suite('AgentHostRequestService', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createService(proxyResolver: TestProxyResolver): AgentHostRequestService {
		return disposables.add(new AgentHostRequestService(
			new NullLogService(),
			proxyResolver,
		));
	}

	test('uses resolver fetch and streams the response', async () => {
		const proxyResolver = new TestProxyResolver();
		proxyResolver.fetchImpl = () => Promise.resolve(new Response('response body', {
			status: 201,
			headers: { 'content-type': 'text/plain', 'x-test': 'value' },
		}));
		const service = createService(proxyResolver);

		const context = await service.request({
			url: 'https://example.com/resource',
			type: 'POST',
			headers: { 'x-request': 'header' },
			data: 'request body',
			callSite: 'agentHostRequestService.test',
		}, CancellationToken.None);
		const body = (await streamToBuffer(context.stream)).toString();

		assert.deepStrictEqual({
			input: proxyResolver.lastInput,
			method: proxyResolver.lastInit?.method,
			requestHeader: new Headers(proxyResolver.lastInit?.headers).get('x-request'),
			requestBody: proxyResolver.lastInit?.body,
			statusCode: context.res.statusCode,
			responseHeader: context.res.headers['x-test'],
			body,
		}, {
			input: 'https://example.com/resource',
			method: 'POST',
			requestHeader: 'header',
			requestBody: 'request body',
			statusCode: 201,
			responseHeader: 'value',
			body: 'response body',
		});
	});

	test('returns redirects unfollowed only when followRedirects is 0', async () => {
		const proxyResolver = new TestProxyResolver();
		proxyResolver.fetchImpl = () => Promise.resolve(new Response(null, { status: 302, headers: { location: 'https://example.com/next' } }));
		const service = createService(proxyResolver);

		const manual = await service.request({ url: 'https://example.com/start', followRedirects: 0, callSite: 'agentHostRequestService.test.redirect' }, CancellationToken.None);
		const manualRedirect = proxyResolver.lastInit?.redirect;
		await service.request({ url: 'https://example.com/start', callSite: 'agentHostRequestService.test.redirectDefault' }, CancellationToken.None);
		const defaultRedirect = proxyResolver.lastInit?.redirect;

		assert.deepStrictEqual({ manualRedirect, defaultRedirect, status: manual.res.statusCode, location: manual.res.headers['location'] }, {
			manualRedirect: 'manual',
			defaultRedirect: undefined,
			status: 302,
			location: 'https://example.com/next',
		});
	});

	test('discarding a response aborts the fetch without an unhandled rejection', async () => {
		const proxyResolver = new TestProxyResolver();
		let aborted = false;
		proxyResolver.fetchImpl = (_input, init) => Promise.resolve(new Response(new ReadableStream<Uint8Array>({
			start(controller) {
				// Like undici: aborting the request errors the response body.
				init?.signal?.addEventListener('abort', () => {
					aborted = true;
					controller.error(new DOMException('This operation was aborted', 'AbortError'));
				});
			},
		})));
		const service = createService(proxyResolver);
		const context = await service.request({ url: 'https://example.com/blob', type: 'HEAD', callSite: 'agentHostRequestService.test.discard' }, CancellationToken.None);
		context.stream.destroy();
		// Give a rejected `cancel()` of the aborted body time to surface: the test harness fails on unhandled rejections.
		await new Promise(resolve => setTimeout(resolve, 20));
		assert.deepStrictEqual({ aborted }, { aborted: true });
	});

	test('logs request URLs without their query (SAS signatures), including on errors', async () => {
		const messages: string[] = [];
		const format = (values: unknown[]) => values.map(value => typeof value === 'string' ? value : JSON.stringify(value) ?? String(value)).join(' ');
		const log = new class extends NullLogService {
			override trace(message: string, ...args: unknown[]): void { messages.push(format([message, ...args])); }
			override error(message: string | Error, ...args: unknown[]): void { messages.push(format([message, ...args])); }
		};
		const proxyResolver = new TestProxyResolver();
		let fail = false;
		proxyResolver.fetchImpl = () => fail ? Promise.reject(new Error('socket hang up')) : Promise.resolve(new Response('ok'));
		const service = disposables.add(new AgentHostRequestService(log, proxyResolver));
		const url = 'https://acct.blob.core.windows.net/container/model.gguf?sv=2024&sig=SECRET';
		await service.request({ url, callSite: 'agentHostRequestService.test.log' }, CancellationToken.None);
		fail = true;
		await service.request({ url, callSite: 'agentHostRequestService.test.logError' }, CancellationToken.None).catch(() => undefined);
		assert.deepStrictEqual({
			fetchedUrl: proxyResolver.lastInput,
			leaked: messages.filter(message => message.includes('SECRET')),
			logged: messages.map(message => /#\d+: (?<url>\S+) - (?<what>\w+)/.exec(message)?.groups).map(groups => `${groups?.url} ${groups?.what}`),
		}, {
			fetchedUrl: url,
			leaked: [],
			logged: [
				'https://acct.blob.core.windows.net/container/model.gguf?<redacted> begin',
				'https://acct.blob.core.windows.net/container/model.gguf?<redacted> end',
				'https://acct.blob.core.windows.net/container/model.gguf?<redacted> begin',
				'https://acct.blob.core.windows.net/container/model.gguf?<redacted> error',
			],
		});
	});

	test('logs neither a redirect\'s signed Location nor a signed URL in an error, but returns the response unchanged', async () => {
		const messages: string[] = [];
		const format = (values: unknown[]) => values.map(value => typeof value === 'string' ? value : JSON.stringify(value) ?? String(value)).join(' ');
		const log = new class extends NullLogService {
			override trace(message: string, ...args: unknown[]): void { messages.push(format([message, ...args])); }
			override error(message: string | Error, ...args: unknown[]): void { messages.push(format([message, ...args])); }
		};
		const signed = 'https://acct.blob.core.windows.net/container/model.gguf?sv=2024&se=2026-10-09&sp=r&sr=b&skoid=OID&sig=LOCATIONSECRET';
		const proxyResolver = new TestProxyResolver();
		proxyResolver.fetchImpl = input => String(input).includes('/fail')
			? Promise.reject(new TypeError(`fetch failed: unexpected status from https://acct.blob.core.windows.net/c/model.gguf?sv=2024&sig=ERRORSECRET (relative /c/model.gguf?se=1&sig=RELATIVESECRET)`))
			: Promise.resolve(new Response(null, { status: 302, headers: { 'location': signed, 'content-location': '/c/model.gguf?sv=2024&sig=CONTENTSECRET', 'x-ms-diagnostics': `redirected to ${signed}`, 'x-ms-request-id': 'req-1' } }));
		const service = disposables.add(new AgentHostRequestService(log, proxyResolver));
		const redirect = await service.request({ url: 'https://eastus.api.azureml.ms/start', followRedirects: 0, callSite: 'agentHostRequestService.test.signedRedirect' }, CancellationToken.None);
		const failure = await service.request({ url: 'https://eastus.api.azureml.ms/fail', callSite: 'agentHostRequestService.test.signedError' }, CancellationToken.None).then(() => undefined, (error: Error) => error);
		assert.deepStrictEqual({
			leaked: messages.filter(message => /SECRET|sig=|skoid=|=OID|=2026-10-09/.test(message)),
			loggedLocation: messages.some(message => message.includes('"location":"https://acct.blob.core.windows.net/container/model.gguf?<redacted>"')),
			loggedRequestId: messages.some(message => message.includes('req-1')),
			response: { status: redirect.res.statusCode, location: redirect.res.headers['location'], contentLocation: redirect.res.headers['content-location'] },
			error: { name: failure?.name, message: failure?.message },
		}, {
			leaked: [],
			loggedLocation: true,
			loggedRequestId: true,
			// The caller follows the redirect itself: its response keeps the signed URL.
			response: { status: 302, location: signed, contentLocation: '/c/model.gguf?sv=2024&sig=CONTENTSECRET' },
			error: { name: 'TypeError', message: 'fetch failed: unexpected status from https://acct.blob.core.windows.net/c/model.gguf?<redacted> (relative /c/model.gguf?<redacted>&<redacted>)' },
		});
	});

	test('logUrl: false (local-model requests) logs only the host, the status and the error code, never the URL, a redirect or an error message', async () => {
		const messages: string[] = [];
		const format = (values: unknown[]) => values.map(value => typeof value === 'string' ? value : JSON.stringify(value) ?? String(value)).join(' ');
		const log = new class extends NullLogService {
			override trace(message: string, ...args: unknown[]): void { messages.push(format([message, ...args])); }
			override error(message: string | Error, ...args: unknown[]): void { messages.push(format([message, ...args])); }
		};
		const signed = 'https://acct.blob.core.windows.net/models/MAI-Code-1.1-Flash/5/model.gguf?sv=2024&se=2026-10-09&sig=SECRET';
		const proxyResolver = new TestProxyResolver();
		proxyResolver.fetchImpl = input => String(input).includes('/fail')
			? Promise.reject(new TypeError(`fetch failed for ${signed}`))
			: Promise.resolve(new Response(null, { status: 302, headers: { 'location': signed, 'x-ms-request-id': 'req-1' } }));
		const service = disposables.add(new AgentHostRequestService(log, proxyResolver));
		const redirect = await service.request({ url: signed, type: 'GET', followRedirects: 0, logUrl: false, callSite: 'agentHostRequestService.test.noUrl' }, CancellationToken.None);
		await service.request({ url: `${signed}&x=/fail`, type: 'HEAD', logUrl: false, callSite: 'agentHostRequestService.test.noUrlError' }, CancellationToken.None).catch(() => undefined);
		assert.deepStrictEqual({ messages, location: redirect.res.headers['location'] }, {
			messages: [
				'#1: acct.blob.core.windows.net - begin GET',
				'#1: acct.blob.core.windows.net - end GET 302',
				'#2: acct.blob.core.windows.net - begin HEAD',
				'#2: acct.blob.core.windows.net - error HEAD TypeError',
			],
			location: signed,
		});
	});

	test('forwards cancellation to resolver fetch', async () => {
		const proxyResolver = new TestProxyResolver();
		proxyResolver.fetchImpl = (_input, init) => new Promise((_resolve, reject) => {
			init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
		});
		const service = createService(proxyResolver);
		const cancellation = disposables.add(new CancellationTokenSource());

		const request = service.request({
			url: 'https://example.com/slow',
			callSite: 'agentHostRequestService.test.cancellation',
		}, cancellation.token);
		cancellation.cancel();

		await assert.rejects(request, isCancellationError);
	});

	test('retries idempotent requests on transient errors', async () => {
		const proxyResolver = new TestProxyResolver();
		let attempts = 0;
		proxyResolver.fetchImpl = async () => {
			attempts++;
			if (attempts < 3) {
				const error = new Error('Connection refused') as NodeJS.ErrnoException;
				error.code = 'ECONNREFUSED';
				throw error;
			}
			return new Response('ok');
		};
		const service = createService(proxyResolver);

		const context = await service.request({
			url: 'https://example.com/retry',
			type: 'GET',
			callSite: 'agentHostRequestService.test.retry',
		}, CancellationToken.None);
		const body = (await streamToBuffer(context.stream)).toString();

		assert.deepStrictEqual({ attempts, body }, { attempts: 3, body: 'ok' });
	});

	// Verify that transient connection and proxy errors are successfully retried.
	// Tests both direct ErrnoExceptions and undici's TypeError('fetch failed', { cause }) wrappers.
	for (const { code, message, failCount } of [
		{ code: 'ECONNRESET', message: 'read ECONNRESET',   failCount: 2 },
		{ code: 'ETIMEDOUT',  message: 'connect ETIMEDOUT',  failCount: 1 },
		{ code: 'EPIPE',      message: 'write EPIPE',        failCount: 1 },
	]) {
		test(`retries idempotent GET on ${code} (direct ErrnoException)`, async () => {
			const proxyResolver = new TestProxyResolver();
			let attempts = 0;
			proxyResolver.fetchImpl = async () => {
				attempts++;
				if (attempts <= failCount) {
					const error = new Error(message) as NodeJS.ErrnoException;
					error.code = code;
					throw error;
				}
				return new Response('ok');
			};
			const service = createService(proxyResolver);

			const context = await service.request({
				url: `https://example.com/retry-${code.toLowerCase()}`,
				type: 'GET',
				callSite: `agentHostRequestService.test.${code.toLowerCase()}`,
			}, CancellationToken.None);
			const body = (await streamToBuffer(context.stream)).toString();

			assert.deepStrictEqual({ attempts, body }, { attempts: failCount + 1, body: 'ok' });
		});

		test(`retries idempotent GET on ${code} (undici TypeError wrapper)`, async () => {
			// Node/undici fetch wraps TCP errors as TypeError('fetch failed', { cause: ErrnoException })
			const proxyResolver = new TestProxyResolver();
			let attempts = 0;
			proxyResolver.fetchImpl = async () => {
				attempts++;
				if (attempts <= failCount) {
					const cause = new Error(message) as NodeJS.ErrnoException;
					cause.code = code;
					// Simulate undici's wrapping: TypeError('fetch failed') with cause
					throw new TypeError('fetch failed', { cause });
				}
				return new Response('ok');
			};
			const service = createService(proxyResolver);

			const context = await service.request({
				url: `https://example.com/retry-${code.toLowerCase()}-wrapped`,
				type: 'GET',
				callSite: `agentHostRequestService.test.${code.toLowerCase()}.wrapped`,
			}, CancellationToken.None);
			const body = (await streamToBuffer(context.stream)).toString();

			assert.deepStrictEqual({ attempts, body }, { attempts: failCount + 1, body: 'ok' });
		});
	}


	test('does not retry non-idempotent requests', async () => {
		const proxyResolver = new TestProxyResolver();
		let attempts = 0;
		proxyResolver.fetchImpl = async () => {
			attempts++;
			const error = new Error('Connection refused') as NodeJS.ErrnoException;
			error.code = 'ECONNREFUSED';
			throw error;
		};
		const service = createService(proxyResolver);

		await assert.rejects(() => service.request({
			url: 'https://example.com/no-retry',
			type: 'POST',
			callSite: 'agentHostRequestService.test.noRetry',
		}, CancellationToken.None), /Connection refused/);

		assert.strictEqual(attempts, 1);
	});

	test('includes client certificates in certificate exports for launched Dev Container CLI processes', async () => {
		assert.deepStrictEqual(await createService(new TestProxyResolver()).loadCertificates(), ['native-ca', 'client-ca']);
	});

	test('forwards proxy and authorization lookups through the client channel', async () => {
		const calls: unknown[] = [];
		const requestService = {
			resolveProxy: async (url: string) => {
				calls.push(['resolveProxy', url]);
				return 'PROXY proxy.example:8080';
			},
			lookupAuthorization: async (authInfo: AuthInfo) => {
				calls.push(['lookupAuthorization', authInfo]);
				return { username: 'user', password: 'password' };
			},
		} as IRequestService;
		const server = new AgentHostClientProxyChannel(requestService);
		const channel: IChannel = {
			call: (command, arg) => server.call(undefined, command, arg),
			listen: () => Event.None,
		};
		const connection = createAgentHostClientProxyConnection(channel);
		const authInfo: AuthInfo = { scheme: 'basic', host: 'proxy.example', port: 8080, realm: 'proxy', isProxy: true, attempt: 1 };

		const results = [
			await connection.resolveProxy('https://example.com'),
			await connection.lookupAuthorization(authInfo),
		];

		assert.deepStrictEqual({ calls, results }, {
			calls: [
				['resolveProxy', 'https://example.com'],
				['lookupAuthorization', authInfo],
			],
			results: [
				'PROXY proxy.example:8080',
				{ username: 'user', password: 'password' },
			],
		});
	});
});

suite('NetworkDiagnosticsService', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('reports the configured and environment Kerberos proxy SPN', async () => {
		const configurationService = createAgentConfigurationService(disposables);
		configurationService.updateRootConfig({
			[AgentHostProxyConfigKey.ProxyKerberosServicePrincipal]: 'HTTP/configured.proxy',
		});
		const previous = process.env['COPILOT_PROXY_KERBEROS_SPN'];
		process.env['COPILOT_PROXY_KERBEROS_SPN'] = 'HTTP/environment.proxy';
		const service = new NetworkDiagnosticsService(
			{
				_serviceBrand: undefined,
				onDidCompleteRequest: Event.None,
				request: async () => { throw new Error('not implemented'); },
				resolveProxy: async () => undefined,
				lookupAuthorization: async () => undefined,
				lookupKerberosAuthorization: async () => undefined,
				loadCertificates: async () => [],
			},
			new TestProxyResolver(),
			configurationService,
			{ version: 'test' } as IProductService,
			new NullLogService(),
		);
		disposables.add(toDisposable(() => {
			if (previous === undefined) {
				delete process.env['COPILOT_PROXY_KERBEROS_SPN'];
			} else {
				process.env['COPILOT_PROXY_KERBEROS_SPN'] = previous;
			}
		}));
		const result = await service.getInfo([]);

		assert.deepStrictEqual({
			setting: result.proxySettings[AgentHostProxyConfigKey.ProxyKerberosServicePrincipal],
			environment: result.proxyEnv['COPILOT_PROXY_KERBEROS_SPN'],
		}, {
			setting: 'HTTP/configured.proxy',
			environment: 'HTTP/environment.proxy',
		});
	});

	test('includes nested proxy response errors', async () => {
		const proxyError = new Error('Proxy response (407)');
		const fetchError = new TypeError('fetch failed', { cause: new Error('dispatcher failed', { cause: proxyError }) });
		const requestService: IRequestService = {
			_serviceBrand: undefined,
			onDidCompleteRequest: Event.None,
			request: async () => { throw fetchError; },
			resolveProxy: async () => undefined,
			lookupAuthorization: async () => undefined,
			lookupKerberosAuthorization: async () => undefined,
			loadCertificates: async () => [],
		};
		const proxyResolver = new TestProxyResolver();
		const configurationService = createAgentConfigurationService(disposables);
		const service = new NetworkDiagnosticsService(
			requestService,
			proxyResolver,
			configurationService,
			{ version: 'test' } as IProductService,
			new NullLogService(),
		);

		const result = await service.fetch('https://localhost');

		assert.strictEqual(result.error, 'fetch failed: dispatcher failed: Proxy response (407)');
	});
});

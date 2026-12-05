/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import sinon from 'sinon';
import { timeout } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { join } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { INativeEnvironmentService } from '../../../environment/common/environment.js';
import { IFileService } from '../../../files/common/files.js';
import { SyncDescriptor } from '../../../instantiation/common/descriptors.js';
import { createDecorator, IInstantiationService, ServiceIdentifier, _util } from '../../../instantiation/common/instantiation.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../instantiation/common/serviceCollection.js';
import { StrictServiceCollection } from '../../../instantiation/common/strictServiceCollection.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import product from '../../../product/common/product.js';
import { IProductService } from '../../../product/common/productService.js';
import { IRequestService } from '../../../request/common/request.js';
import { TestSecretStorageService } from '../../../secrets/test/common/testSecretStorageService.js';
import { ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { IAgentService } from '../../common/agentService.js';
import { IAgentHostGitService } from '../../common/agentHostGitService.js';
import { IAgentHostOTelService } from '../../common/otel/agentHostOTelService.js';
import { ISessionDataService } from '../../common/sessionDataService.js';
import { AGENT_HOST_AUTOMATIONS_RUN_IN_BACKGROUND_CONFIG_KEY } from '../../common/automationConfig.js';
import { IAgentConfigurationService } from '../../node/agentConfigurationService.js';
import { IAgentHostAuthenticationController, IAgentHostAuthenticationService } from '../../node/agentHostAuthenticationService.js';
import { IAgentHostClientConnectionService } from '../../node/agentHostClientConnectionService.js';
import { IAgentHostGitHubEndpointService } from '../../node/agentHostGitHubEndpointService.js';
import { IAgentHostManagedSettingsService } from '../../node/agentHostManagedSettingsService.js';
import { IAgentHostProxyResolver } from '../../node/agentHostProxyResolver.js';
import { IAgentHostPeerChatPersistenceService } from '../../node/agentHostPeerChatStore.js';
import { IAgentHostStateManager } from '../../node/agentHostStateManager.js';
import { NullByokLmBridgeRegistry, IByokLmBridgeRegistry } from '../../node/byokLmBridgeRegistry.js';
import { IAgentHostUtilityModelService } from '../../node/agentHostUtilityModelService.js';
import { registerAgentHostCoreServices, registerAgentHostHostServices } from '../../node/agentHostServices.js';
import { createAgentServiceFoundation } from '../../node/agentServiceFoundation.js';
import { IAgentHostWorktreeIsolation, NullAgentHostWorktreeIsolation } from '../../node/shared/worktreeIsolation.js';
import { MockAgent } from './mockAgent.js';

const ITestService = createDecorator<ITestService>('agentHostTestService');

interface ITestService {
	readonly _serviceBrand: undefined;
	readonly value: number;
}

class CountingTestService implements ITestService {
	declare readonly _serviceBrand: undefined;
	readonly value = 1;

	constructor(onCreate: () => void) {
		onCreate();
	}
}

class DisposableTestService extends Disposable implements ITestService {
	declare readonly _serviceBrand: undefined;
	readonly value = 1;

	constructor(private readonly onDispose: () => void) {
		super();
	}

	override dispose(): void {
		this.onDispose();
		super.dispose();
	}
}

class RecordingServiceCollection extends StrictServiceCollection {
	private readonly _descriptorIds = new Set<ServiceIdentifier<unknown>>();

	constructor(...entries: ConstructorParameters<typeof ServiceCollection>) {
		super();
		for (const [id, service] of entries) {
			this.set(id, service);
		}
	}

	get descriptorIds(): readonly ServiceIdentifier<unknown>[] {
		return [...this._descriptorIds];
	}

	override set<T>(id: ServiceIdentifier<T>, instanceOrDescriptor: T | SyncDescriptor<T>): T | SyncDescriptor<T> {
		if (instanceOrDescriptor instanceof SyncDescriptor) {
			this._descriptorIds.add(id);
		}
		return super.set(id, instanceOrDescriptor);
	}
}

function registerCoreServices(services: ServiceCollection): void {
	registerAgentHostCoreServices(services, {
		storageResource: URI.file('/storage.json'),
		fetchFn: globalThis.fetch,
		gitHubServiceOptions: {
			fetch: globalThis.fetch,
		},
	});
}

function registerHostServices(services: ServiceCollection): void {
	registerAgentHostHostServices(services, {
		userDataPath: URI.file('/user-data'),
		fetchFn: globalThis.fetch,
		byok: { kind: 'renderer', bridgeRegistry: new NullByokLmBridgeRegistry() },
		localModel: { kind: 'localUtilityProcess' },
	});
}

function assertCompleteAcyclicGraph(services: RecordingServiceCollection, externallyRegistered: ReadonlySet<ServiceIdentifier<unknown>>): void {
	const descriptorIds = new Set(services.descriptorIds);
	const dependencies = new Map<ServiceIdentifier<unknown>, readonly ServiceIdentifier<unknown>[]>();
	for (const id of descriptorIds) {
		const descriptor = services.get(id);
		assert.ok(descriptor instanceof SyncDescriptor);
		const serviceDependencies = _util.getServiceDependencies(descriptor.ctor).map(dependency => dependency.id);
		dependencies.set(id, serviceDependencies);
		for (const dependency of serviceDependencies) {
			assert.ok(descriptorIds.has(dependency) || externallyRegistered.has(dependency), `${id} depends on unregistered service ${dependency}`);
		}
	}

	const visiting = new Set<ServiceIdentifier<unknown>>();
	const visited = new Set<ServiceIdentifier<unknown>>();
	const visit = (id: ServiceIdentifier<unknown>): void => {
		if (visited.has(id)) {
			return;
		}
		assert.ok(!visiting.has(id), `Cyclic Agent Host service dependency at ${id}`);
		visiting.add(id);
		for (const dependency of dependencies.get(id) ?? []) {
			if (descriptorIds.has(dependency)) {
				visit(dependency);
			}
		}
		visiting.delete(id);
		visited.add(id);
	};
	for (const id of descriptorIds) {
		visit(id);
	}

	assert.ok(descriptorIds.size > 0);
}

suite('Agent Host service registrations', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('repository authentication events include accepted reauthorization and revocation only', async () => {
		const foundation = createAgentServiceFoundation({
			services: new ServiceCollection(),
			owned: disposables.add(new DisposableStore()),
			logService: new NullLogService(),
			productService: { _serviceBrand: undefined, ...product },
			transientProxyConfiguration: false,
		});
		const repoResource = foundation.gitHubEndpointService.getRepoResource();
		const copilotResource = foundation.gitHubEndpointService.getCopilotResource();
		let accept = true;
		const provider = disposables.add(new class extends MockAgent {
			override getProtectedResources() { return [repoResource, copilotResource]; }
			override async authenticate() { return accept; }
		}());
		const tokens: (string | undefined)[] = [];
		disposables.add(Event.filter(foundation.authenticationService.onDidAuthenticate, event => event.resource === repoResource.resource)(() => {
			tokens.push(foundation.authenticationService.getAuthToken({ resource: repoResource.resource, scopes: ['repo'] }));
		}));
		const authenticate = (token: string) => foundation.authenticationService.authenticate({ resource: repoResource.resource, scopes: ['repo'], token }, [provider]);

		await authenticate('same-token');
		await authenticate('same-token');
		await foundation.authenticationService.authenticate({ resource: copilotResource.resource, token: 'copilot-token' }, [provider]);
		accept = false;
		const rejected = await authenticate('refused-token');
		await authenticate('');

		assert.deepStrictEqual({ tokens, rejected }, {
			tokens: ['same-token', 'same-token', undefined],
			rejected: { authenticated: false },
		});
	});

	suite('shared background authentication gate', () => {
		teardown(() => sinon.restore());

		function configuration(values: Record<string, boolean | string | undefined>): URI {
			const directory = fs.mkdtempSync(join(os.tmpdir(), 'agent-auth-config-'));
			disposables.add(toDisposable(() => fs.rmSync(directory, { recursive: true, force: true })));
			const resource = URI.file(join(directory, 'agent-host-config.json'));
			fs.writeFileSync(resource.fsPath, JSON.stringify(values));
			return resource;
		}

		function create(rootConfigResource: URI, storage: TestSecretStorageService, logService = new NullLogService()) {
			const owned = disposables.add(new DisposableStore());
			const foundation = createAgentServiceFoundation({
				services: new ServiceCollection(), owned, logService, rootConfigResource,
				productService: { _serviceBrand: undefined, ...product },
				transientProxyConfiguration: false,
				authenticationCache: storage,
			});
			const resource = foundation.gitHubEndpointService.getCopilotResource();
			const provider = owned.add(new class extends MockAgent {
				override getProtectedResources() { return [resource]; }
				override async authenticate() { return true; }
			}());
			const credential = { resource: resource.resource, scopes: resource.scopes_supported, token: 'synthetic-access-token', expiresIn: 60 };
			return { ...foundation, owned, provider, credential };
		}

		for (const [name, values] of Object.entries({
			missing: {},
			legacy: { 'authentication.cache': true },
			disabled: { [AGENT_HOST_AUTOMATIONS_RUN_IN_BACKGROUND_CONFIG_KEY]: false, 'authentication.cache': true },
			invalid: { [AGENT_HOST_AUTOMATIONS_RUN_IN_BACKGROUND_CONFIG_KEY]: 'true', 'authentication.cache': true },
		})) {
			test(`${name} opt-in does not cache or recover while connected authentication still works`, async () => {
				const storage = disposables.add(new TestSecretStorageService());
				const get = sinon.spy(storage, 'get');
				const set = sinon.spy(storage, 'set');
				const current = create(configuration(values), storage);
				const accepted = await current.authenticationService.authenticate(current.credential, [current.provider]);
				const recovered = await current.authenticationService.recoverCachedAuthentication([current.provider]);
				assert.deepStrictEqual({
					accepted, recovered, enabled: current.authenticationService.authenticationCachingEnabled,
					connected: current.authenticationService.getAuthToken(current.credential), reads: get.callCount, writes: set.callCount,
				}, { accepted: { authenticated: true }, recovered: false, enabled: false, connected: current.credential.token, reads: 0, writes: 0 });
			});
		}

		test('shared opt-in alone persists accepted authentication and restores it without a client', async () => {
			const storage = disposables.add(new TestSecretStorageService());
			const resource = configuration({ [AGENT_HOST_AUTOMATIONS_RUN_IN_BACKGROUND_CONFIG_KEY]: true });
			const first = create(resource, storage);
			await first.authenticationService.authenticate(first.credential, [first.provider]);
			const persisted = (await storage.keys()).length;
			first.owned.dispose();
			const restarted = create(resource, storage);
			const recovered = await restarted.authenticationService.recoverCachedAuthentication([restarted.provider]);
			assert.deepStrictEqual({
				persisted, recovered, enabled: restarted.authenticationService.authenticationCachingEnabled,
				token: restarted.authenticationService.getAuthToken(restarted.credential),
			}, { persisted: 1, recovered: true, enabled: true, token: restarted.credential.token });
		});

		for (const action of ['disable', 'remove', 'sign-out'] as const) {
			test(`${action} clears the cache across restart without a legacy bypass`, async () => {
				const storage = disposables.add(new TestSecretStorageService());
				const resource = configuration({ [AGENT_HOST_AUTOMATIONS_RUN_IN_BACKGROUND_CONFIG_KEY]: true });
				const first = create(resource, storage);
				await first.authenticationService.authenticate(first.credential, [first.provider]);
				if (action === 'sign-out') {
					await first.authenticationService.authenticate({ ...first.credential, token: '' }, [first.provider]);
				} else {
					first.configurationService.updateRootConfig({
						'authentication.cache': true,
						...(action === 'disable' ? { [AGENT_HOST_AUTOMATIONS_RUN_IN_BACKGROUND_CONFIG_KEY]: false } : {}),
					}, true);
					await first.configurationService.whenIdle();
					await timeout(0);
				}
				const keysBeforeRestart = await storage.keys();
				const connected = first.authenticationService.getAuthToken(first.credential);
				first.owned.dispose();
				const restarted = create(resource, storage);
				const recovered = await restarted.authenticationService.recoverCachedAuthentication([restarted.provider]);
				assert.deepStrictEqual({
					keysBeforeRestart, connected, recovered, token: restarted.authenticationService.getAuthToken(restarted.credential),
				}, { keysBeforeRestart: [], connected: action === 'sign-out' ? undefined : first.credential.token, recovered: false, token: undefined });
			});
		}

		test('off-state startup retries failed legacy cache deletion on the next restart', async () => {
			const storage = disposables.add(new TestSecretStorageService());
			await storage.set('agentHost.authentication', 'synthetic-cache-value');
			const deletion = sinon.stub(storage, 'delete').callThrough();
			deletion.onFirstCall().rejects(new Error('keychain locked'));
			const logService = new NullLogService();
			const error = sinon.spy(logService, 'error');
			const resource = configuration({ 'authentication.cache': true });
			const first = create(resource, storage, logService);
			await timeout(0);
			const retainedAfterFailure = (await storage.keys()).length;
			first.owned.dispose();
			const restarted = create(resource, storage, logService);
			await timeout(0);
			assert.deepStrictEqual({
				retainedAfterFailure, remaining: await storage.keys(), deletes: deletion.callCount, errors: error.callCount,
				enabled: restarted.authenticationService.authenticationCachingEnabled,
			}, { retainedAfterFailure: 1, remaining: [], deletes: 2, errors: 1, enabled: false });
		});
	});

	test('resolves descriptors lazily and caches the instance', () => {
		let createCount = 0;
		const services = new StrictServiceCollection(
			[ITestService, new SyncDescriptor(CountingTestService, [() => createCount++])],
		);
		const instantiationService = disposables.add(new InstantiationService(services, true));

		assert.ok(services.get(ITestService) instanceof SyncDescriptor);
		const first = instantiationService.invokeFunction(accessor => accessor.get(ITestService));
		const second = instantiationService.invokeFunction(accessor => accessor.get(ITestService));

		assert.deepStrictEqual({
			createCount,
			sameInstance: first === second,
			cached: services.get(ITestService) === first,
		}, {
			createCount: 1,
			sameInstance: true,
			cached: true,
		});
	});

	test('registers the production graph with complete, acyclic dependencies', () => {
		const services = new RecordingServiceCollection();
		registerCoreServices(services);
		registerHostServices(services);

		const externallyRegistered = new Set<ServiceIdentifier<unknown>>([
			INativeEnvironmentService,
			ILogService,
			IFileService,
			ISessionDataService,
			IProductService,
			ITelemetryService,
			IRequestService,
			IInstantiationService,
			IAgentHostStateManager,
			IAgentHostPeerChatPersistenceService,
			IAgentConfigurationService,
			IAgentHostManagedSettingsService,
			IAgentHostAuthenticationService,
			IAgentHostAuthenticationController,
			IAgentHostGitHubEndpointService,
			IAgentHostProxyResolver,
			IAgentHostClientConnectionService,
			IAgentService,
			IByokLmBridgeRegistry,
		]);
		assertCompleteAcyclicGraph(services, externallyRegistered);
	});

	test('registers the core-only test graph with complete, acyclic dependencies', () => {
		const services = new RecordingServiceCollection();
		registerCoreServices(services);

		assertCompleteAcyclicGraph(services, new Set<ServiceIdentifier<unknown>>([
			ILogService,
			IFileService,
			ISessionDataService,
			IProductService,
			ITelemetryService,
			IRequestService,
			IInstantiationService,
			IAgentHostStateManager,
			IAgentHostPeerChatPersistenceService,
			IAgentConfigurationService,
			IAgentHostManagedSettingsService,
			IAgentHostAuthenticationService,
			IAgentHostAuthenticationController,
			IAgentHostGitHubEndpointService,
			IAgentHostProxyResolver,
			IAgentHostClientConnectionService,
			IAgentService,
			IByokLmBridgeRegistry,
			IAgentHostGitService,
			IAgentHostOTelService,
		]));
	});

	test('selects the core worktree isolation implementation', () => {
		const coreServices = new StrictServiceCollection();
		registerCoreServices(coreServices);
		const nullServices = new StrictServiceCollection();
		registerCoreServices(nullServices);
		nullServices.set(IAgentHostWorktreeIsolation, new NullAgentHostWorktreeIsolation());
		const hostServices = new StrictServiceCollection();
		registerHostServices(hostServices);
		const nullInstantiationService = disposables.add(new InstantiationService(nullServices, true));
		const nullWorktreeIsolation = nullInstantiationService.invokeFunction(accessor => accessor.get(IAgentHostWorktreeIsolation));

		assert.deepStrictEqual({
			core: coreServices.get(IAgentHostWorktreeIsolation) instanceof SyncDescriptor,
			nullSupported: nullWorktreeIsolation.supported,
			host: hostServices.has(IAgentHostWorktreeIsolation),
		}, {
			core: true,
			nullSupported: false,
			host: false,
		});
	});

	test('preserves the host fetch implementation in OTel service options', () => {
		const services = new StrictServiceCollection();
		registerHostServices(services);
		const descriptor = services.get(IAgentHostOTelService);
		assert.ok(descriptor instanceof SyncDescriptor);
		assert.deepStrictEqual(descriptor.staticArguments, [{ fetchFn: globalThis.fetch }]);
	});

	test('enables BYOK utility model routing only for hosts with a renderer BYOK bridge', () => {
		const staticArguments = (byok: Parameters<typeof registerAgentHostHostServices>[1]['byok']) => {
			const services = new StrictServiceCollection();
			registerAgentHostHostServices(services, { userDataPath: URI.file('/user-data'), fetchFn: globalThis.fetch, byok });
			const descriptor = services.get(IAgentHostUtilityModelService);
			assert.ok(descriptor instanceof SyncDescriptor);
			return descriptor.staticArguments;
		};
		assert.deepStrictEqual({
			local: staticArguments({ kind: 'renderer', bridgeRegistry: new NullByokLmBridgeRegistry() }),
			remote: staticArguments({ kind: 'unavailable' }),
		}, {
			local: [true],
			remote: [false],
		});
	});

	test('descriptor-created services have one disposal owner', () => {
		const services = new StrictServiceCollection();
		let disposeCount = 0;
		services.set(ITestService, new SyncDescriptor(DisposableTestService, [() => disposeCount++]));
		const instantiationService = disposables.add(new InstantiationService(services, true));
		instantiationService.invokeFunction(accessor => accessor.get(ITestService));

		instantiationService.dispose();
		instantiationService.dispose();

		assert.strictEqual(disposeCount, 1);
	});
});

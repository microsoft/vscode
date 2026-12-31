/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ISettableObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcast } from '../../../../../base/common/types.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ChatAIDisabledSettingId } from '../../../../../platform/chat/common/chatSettings.js';
import { ConfigurationTarget, IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDialogService, IPrompt } from '../../../../../platform/dialogs/common/dialogs.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogger, ILoggerService, ILogService, NullLogger, NullLogService } from '../../../../../platform/log/common/log.js';
import { mcpAccessConfig, McpAccessValue } from '../../../../../platform/mcp/common/mcpManagement.js';
import { IMcpSandboxConfiguration } from '../../../../../platform/mcp/common/mcpPlatformTypes.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IWorkspaceFolderData } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService, IWorkspaceTrustRequestService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IConfigurationResolverService } from '../../../../services/configurationResolver/common/configurationResolver.js';
import { ConfigurationResolverExpression, Replacement } from '../../../../services/configurationResolver/common/configurationResolverExpression.js';
import { IOutputService } from '../../../../services/output/common/output.js';
import { TestLoggerService, TestStorageService, TestWorkspaceTrustManagementService, TestWorkspaceTrustRequestService } from '../../../../test/common/workbenchTestServices.js';
import { ContributionEnablementState, EnablementModel, isContributionEnabled } from '../../../chat/common/enablement.js';
import { McpCollisionBehavior, mcpServerCollisionBehaviorSection } from '../../common/mcpConfiguration.js';
import { expandEnvironmentVariablesInLaunch } from '../../common/mcpEnvironmentVariableExpansion.js';
import { McpRegistry } from '../../common/mcpRegistry.js';
import { IMcpHostDelegate, IMcpMessageTransport } from '../../common/mcpRegistryTypes.js';
import { IMcpSandboxService } from '../../common/mcpSandboxService.js';
import { McpServerConnection } from '../../common/mcpServerConnection.js';
import { McpCollisionEnablementModel } from '../../common/mcpService.js';
import { McpTaskManager } from '../../common/mcpTaskManager.js';
import { IMcpPotentialSandboxBlock, LazyCollectionState, MCP_PLUGIN_COLLECTION_ID_PREFIX, McpCollectionDefinition, McpCollectionProvenance, McpServerDefinition, McpServerLaunch, McpServerTransportStdio, McpServerTransportType, McpServerTrust, McpStartServerInteraction, UserInteractionRequiredError } from '../../common/mcpTypes.js';
import { TestMcpMessageTransport } from './mcpRegistryTypes.js';
import { COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG } from '../../../../../platform/policy/common/copilotManagedSettings.js';

class TestConfigurationResolverService {
	declare readonly _serviceBrand: undefined;

	private interactiveCounter = 0;

	// Used to simulate stored/resolved variables
	private readonly resolvedVariables = new Map<string, string>();

	constructor() {
		// Add some test variables
		this.resolvedVariables.set('workspaceFolder', '/test/workspace');
		this.resolvedVariables.set('fileBasename', 'test.txt');
	}

	resolveAsync<T>(folder: IWorkspaceFolderData | undefined, value: T): Promise<unknown> {
		const parsed = ConfigurationResolverExpression.parse(value);
		for (const variable of parsed.unresolved()) {
			const resolved = this.resolvedVariables.get(variable.inner);
			if (resolved) {
				parsed.resolve(variable, resolved);
			}
		}

		return Promise.resolve(parsed.toObject());
	}

	resolveWithInteraction(folder: IWorkspaceFolderData | undefined, config: unknown, section?: string, variables?: Record<string, string>, target?: ConfigurationTarget): Promise<Map<string, string> | undefined> {
		const parsed = ConfigurationResolverExpression.parse(config);
		// For testing, we simulate interaction by returning a map with some variables
		const result = new Map<string, string>();
		result.set('input:testInteractive', `interactiveValue${this.interactiveCounter++}`);
		result.set('command:testCommand', `commandOutput${this.interactiveCounter++}}`);

		// If variables are provided, include those too
		for (const [k, v] of result.entries()) {
			const replacement: Replacement = {
				id: '${' + k + '}',
				inner: k,
				name: k.split(':')[0] || k,
				arg: k.split(':')[1]
			};
			parsed.resolve(replacement, v);
		}

		return Promise.resolve(result);
	}
}

class TestMcpHostDelegate implements IMcpHostDelegate {
	priority = 0;
	resolvePolicyVariables = async () => ({});

	substituteVariables(serverDefinition: McpServerDefinition, launch: McpServerLaunch): Promise<McpServerLaunch> {
		return Promise.resolve(launch);
	}

	expandEnvironmentVariables(serverDefinition: McpServerDefinition, launch: McpServerLaunch): Promise<McpServerLaunch> {
		return Promise.resolve(launch);
	}

	canStart(): boolean {
		return true;
	}

	start(): IMcpMessageTransport {
		return new TestMcpMessageTransport();
	}

	waitForInitialProviderPromises(): Promise<void> {
		return Promise.resolve();
	}
}

class TestDialogService {
	declare readonly _serviceBrand: undefined;

	private _promptResult: boolean | undefined = true;
	private _promptSpy: sinon.SinonStub;

	constructor() {
		this._promptSpy = sinon.stub();
		this._promptSpy.callsFake(() => {
			return Promise.resolve({ result: this._promptResult });
		});
	}

	setPromptResult(result: boolean | undefined): void {
		this._promptResult = result;
	}

	get promptSpy(): sinon.SinonStub {
		return this._promptSpy;
	}

	prompt<T>(options: IPrompt<T>): Promise<{ result?: T }> {
		return this._promptSpy(options);
	}
}

class TestMcpRegistry extends McpRegistry {
	public nextDefinitionIdsToTrust: string[] | undefined;

	protected override _promptForTrustOpenDialog(): Promise<string[] | undefined> {
		return Promise.resolve(this.nextDefinitionIdsToTrust);
	}
}

class TestMcpSandboxService implements IMcpSandboxService {
	declare readonly _serviceBrand: undefined;
	public callCount = 0;
	public enabled = false;
	public lastLaunchCallArgs: { serverDef: McpServerDefinition; launch: McpServerLaunch; remoteAuthority: string | undefined; configTarget: ConfigurationTarget } | undefined;

	launchInSandboxIfEnabled(serverDef: McpServerDefinition, launch: McpServerLaunch, remoteAuthority: string | undefined, configTarget: ConfigurationTarget): Promise<McpServerLaunch> {
		this.callCount++;
		this.lastLaunchCallArgs = { serverDef, launch, remoteAuthority, configTarget };

		if (this.enabled && launch.type === McpServerTransportType.Stdio) {
			return Promise.resolve({
				...launch,
				command: 'sandboxed-command',
			});
		}

		return Promise.resolve(launch);
	}

	isEnabled(serverDef: McpServerDefinition): Promise<boolean> {
		return Promise.resolve(this.enabled);
	}

	getSandboxConfigSuggestionMessage(_serverLabel: string, _potentialBlocks: readonly IMcpPotentialSandboxBlock[], _existingSandboxConfig?: IMcpSandboxConfiguration): { message: string; sandboxConfig: IMcpSandboxConfiguration } | undefined {
		return undefined;
	}

	applySandboxConfigSuggestion(_serverDef: McpServerDefinition, _mcpResource: URI, _configTarget: ConfigurationTarget, _potentialBlocks: readonly IMcpPotentialSandboxBlock[], _suggestedSandboxConfig?: IMcpSandboxConfiguration): Promise<boolean> {
		return Promise.resolve(false);
	}
}

suite('Workbench - MCP - Registry', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let registry: TestMcpRegistry;
	let testStorageService: TestStorageService;
	let testConfigResolverService: TestConfigurationResolverService;
	let testDialogService: TestDialogService;
	let testCollection: McpCollectionDefinition & { serverDefinitions: ISettableObservable<McpServerDefinition[]> };
	let baseDefinition: McpServerDefinition;
	let configurationService: TestConfigurationService;
	let logger: ILogger;
	let trustNonceBearer: { trustedAtNonce: string | undefined };
	let taskManager: McpTaskManager;
	let testMcpSandboxService: TestMcpSandboxService;
	let workspaceTrustManagementService: TestWorkspaceTrustManagementService;
	let workspaceTrustRequestService: TestWorkspaceTrustRequestService;

	setup(() => {
		testConfigResolverService = new TestConfigurationResolverService();
		testStorageService = store.add(new TestStorageService());
		testDialogService = new TestDialogService();
		configurationService = new TestConfigurationService({ [mcpAccessConfig]: McpAccessValue.All });
		trustNonceBearer = { trustedAtNonce: undefined };
		testMcpSandboxService = new TestMcpSandboxService();
		workspaceTrustManagementService = store.add(new TestWorkspaceTrustManagementService());
		workspaceTrustRequestService = store.add(new TestWorkspaceTrustRequestService(false));

		const services = new ServiceCollection(
			[IConfigurationService, configurationService],
			[IConfigurationResolverService, testConfigResolverService],
			[IStorageService, testStorageService],
			[ISecretStorageService, new TestSecretStorageService()],
			[ILoggerService, store.add(new TestLoggerService())],
			[ILogService, store.add(new NullLogService())],
			[INotificationService, new TestNotificationService()],
			[IOutputService, upcast({ showChannel: () => { } })],
			[IDialogService, testDialogService],
			[IMcpSandboxService, testMcpSandboxService],
			[IWorkspaceTrustManagementService, workspaceTrustManagementService],
			[IWorkspaceTrustRequestService, workspaceTrustRequestService],
			[IProductService, {}],
		);

		logger = new NullLogger();
		taskManager = store.add(new McpTaskManager());

		const instaService = store.add(new TestInstantiationService(services));
		registry = store.add(instaService.createInstance(TestMcpRegistry));

		// Create test collection that can be reused
		testCollection = {
			id: 'test-collection',
			label: 'Test Collection',
			remoteAuthority: null,
			serverDefinitions: observableValue('serverDefs', []),
			trustBehavior: McpServerTrust.Kind.Trusted,
			scope: StorageScope.APPLICATION,
			configTarget: ConfigurationTarget.USER,
			order: 0,
		};

		// Create base definition that can be reused
		baseDefinition = {
			id: 'test-server',
			label: 'Test Server',
			cacheNonce: 'a',
			launch: {
				type: McpServerTransportType.Stdio,
				command: 'test-command',
				args: [],
				env: {},
				envFile: undefined,
				cwd: '/test',
				sandbox: undefined
			}
		};
	});

	teardown(() => {
		sinon.restore();
	});

	test('registerCollection adds collection to registry', () => {
		const disposable = registry.registerCollection(testCollection);
		store.add(disposable);

		assert.strictEqual(registry.collections.get().length, 1);
		assert.strictEqual(registry.collections.get()[0], testCollection);

		disposable.dispose();
		assert.strictEqual(registry.collections.get().length, 0);
	});

	test('strict plugin-only customization hides non-plugin MCP collections and blocks direct lookup', () => {
		store.add(registry.registerCollection(testCollection));
		const pluginCollection = {
			...testCollection,
			id: `${MCP_PLUGIN_COLLECTION_ID_PREFIX}test`,
			provenance: McpCollectionProvenance.Plugin,
			serverDefinitions: observableValue<McpServerDefinition[]>('pluginDefinitions', [baseDefinition]),
		};
		store.add(registry.registerCollection(pluginCollection));
		const spoofedCollection = {
			...testCollection,
			id: `${MCP_PLUGIN_COLLECTION_ID_PREFIX}spoofed-extension/collection`,
			serverDefinitions: observableValue<McpServerDefinition[]>('spoofedDefinitions', [baseDefinition]),
		};
		store.add(registry.registerCollection(spoofedCollection));

		configurationService.setUserConfiguration(COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG, true);
		configurationService.onDidChangeConfigurationEmitter.fire({
			affectsConfiguration: (key: string) => key === COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG,
		} as unknown as IConfigurationChangeEvent);

		assert.deepStrictEqual(registry.collections.get().map(collection => collection.id), [pluginCollection.id]);
		assert.deepStrictEqual(registry.getServerDefinition(testCollection, baseDefinition).get(), { collection: undefined, server: undefined });
		assert.deepStrictEqual(registry.getServerDefinition(spoofedCollection, baseDefinition).get(), { collection: undefined, server: undefined });
		assert.strictEqual(registry.getServerDefinition(pluginCollection, baseDefinition).get().server, baseDefinition);
	});

	test('collections are not visible when not enabled', () => {
		const disposable = registry.registerCollection(testCollection);
		store.add(disposable);

		assert.strictEqual(registry.collections.get().length, 1);

		configurationService.setUserConfiguration(mcpAccessConfig, McpAccessValue.None);
		configurationService.onDidChangeConfigurationEmitter.fire({
			affectsConfiguration: () => true,
			affectedKeys: new Set([mcpAccessConfig]),
			change: { keys: [mcpAccessConfig], overrides: [] },
			source: ConfigurationTarget.USER
		} as IConfigurationChangeEvent); assert.strictEqual(registry.collections.get().length, 0);

		configurationService.setUserConfiguration(mcpAccessConfig, McpAccessValue.All);
		configurationService.onDidChangeConfigurationEmitter.fire({
			affectsConfiguration: () => true,
			affectedKeys: new Set([mcpAccessConfig]),
			change: { keys: [mcpAccessConfig], overrides: [] },
			source: ConfigurationTarget.USER
		} as IConfigurationChangeEvent);
	});

	test('registerDelegate adds delegate to registry', () => {
		const delegate = new TestMcpHostDelegate();
		const disposable = registry.registerDelegate(delegate);
		store.add(disposable);

		assert.strictEqual(registry.delegates.get().length, 1);
		assert.strictEqual(registry.delegates.get()[0], delegate);

		disposable.dispose();
		assert.strictEqual(registry.delegates.get().length, 0);
	});

	for (const removed of ['collection', 'definition'] as const) {
		for (const duringLoad of [false, true]) {
			test(`resolveConnection skips a removed ${removed} ${duringLoad ? 'during lazy loading' : 'before resolution'}`, async () => {
				const loaded = new DeferredPromise<void>();
				const resolveLaunch = sinon.stub().resolves(baseDefinition.launch);
				const resolveInputs = sinon.spy(testConfigResolverService, 'resolveWithInteraction');
				const delegate = new TestMcpHostDelegate();
				const substituteVariables = sinon.spy(delegate, 'substituteVariables');
				store.add(registry.registerDelegate(delegate));
				testCollection.serverDefinitions.set([baseDefinition], undefined);
				const collection: McpCollectionDefinition = {
					...testCollection,
					resolveServerLanch: resolveLaunch,
					lazy: duringLoad ? { isCached: true, load: () => loaded.p } : undefined,
				};
				const registration = store.add(registry.registerCollection(collection));
				const resolve = () => registry.resolveConnection({ collectionRef: collection, definitionRef: baseDefinition, logger, trustNonceBearer, taskManager });
				const pending = duringLoad ? resolve() : undefined;

				if (removed === 'collection') {
					registration.dispose();
				} else {
					testCollection.serverDefinitions.set([], undefined);
				}
				await loaded.complete();

				const connection = await (pending ?? resolve());
				if (connection) {
					store.add(connection);
				}
				assert.deepStrictEqual({
					connection,
					launchResolutions: resolveLaunch.callCount,
					variableSubstitutions: substituteVariables.callCount,
					inputResolutions: resolveInputs.callCount,
					sandboxLaunches: testMcpSandboxService.callCount,
				}, {
					connection: undefined,
					launchResolutions: 0,
					variableSubstitutions: 0,
					inputResolutions: 0,
					sandboxLaunches: 0,
				});
			});
		}
	}

	for (const phase of ['launch resolution', 'variable substitution']) {
		test(`disabling AI during ${phase} skips variable prompts and sandbox setup`, async () => {
			const resolving = new DeferredPromise<void>();
			const launch = new DeferredPromise<McpServerLaunch>();
			const pause = () => {
				void resolving.complete();
				return launch.p;
			};
			const delegate = new TestMcpHostDelegate();
			const resolveInputs = sinon.spy(testConfigResolverService, 'resolveWithInteraction');
			if (phase === 'variable substitution') {
				sinon.stub(delegate, 'substituteVariables').callsFake(pause);
			}
			store.add(registry.registerDelegate(delegate));
			testCollection.serverDefinitions.set([{ ...baseDefinition, variableReplacement: { target: ConfigurationTarget.USER } }], undefined);
			store.add(registry.registerCollection({
				...testCollection,
				resolveServerLanch: phase === 'launch resolution' ? pause : undefined,
			}));
			const pending = registry.resolveConnection({ collectionRef: testCollection, definitionRef: baseDefinition, logger, trustNonceBearer, taskManager });
			await resolving.p;
			await configurationService.setUserConfiguration(ChatAIDisabledSettingId, true);
			await launch.complete(baseDefinition.launch);
			assert.deepStrictEqual({
				connection: await pending,
				inputResolutions: resolveInputs.callCount,
				sandboxLaunches: testMcpSandboxService.callCount,
			}, { connection: undefined, inputResolutions: 0, sandboxLaunches: 0 });
		});
	}

	test('resolveConnection still rejects a lazy loading error', async () => {
		const error = new Error('Failed to load the MCP collection');
		const collection: McpCollectionDefinition = {
			...testCollection,
			lazy: { isCached: true, load: async () => { throw error; } },
		};
		store.add(registry.registerCollection(collection));

		await assert.rejects(
			registry.resolveConnection({ collectionRef: collection, definitionRef: baseDefinition, logger, trustNonceBearer, taskManager }),
			error,
		);
	});

	test('resolveConnection still rejects a missing delegate', async () => {
		testCollection.serverDefinitions.set([baseDefinition], undefined);
		store.add(registry.registerCollection(testCollection));

		await assert.rejects(
			registry.resolveConnection({ collectionRef: testCollection, definitionRef: baseDefinition, logger, trustNonceBearer, taskManager }),
			/No delegate found that can handle the connection/,
		);
	});

	test('resolveConnection still rejects an enterprise customization restriction', async () => {
		testCollection.serverDefinitions.set([baseDefinition], undefined);
		store.add(registry.registerCollection(testCollection));
		await configurationService.setUserConfiguration(COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG, true);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG]),
			change: { keys: [COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG], overrides: [] },
			affectsConfiguration: key => key === COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG,
		});

		await assert.rejects(
			registry.resolveConnection({ collectionRef: testCollection, definitionRef: baseDefinition, logger, trustNonceBearer, taskManager }),
			/MCP collection test-collection is blocked by enterprise customization policy/,
		);
	});

	test('resolveConnection creates connection with resolved variables and memorizes them until cleared', async () => {
		const definition: McpServerDefinition = {
			...baseDefinition,
			launch: {
				type: McpServerTransportType.Stdio,
				command: '${workspaceFolder}/cmd',
				args: ['--file', '${fileBasename}'],
				env: {
					PATH: '${input:testInteractive}'
				},
				envFile: undefined,
				cwd: '/test',
				sandbox: undefined
			},
			variableReplacement: {
				section: 'mcp',
				target: ConfigurationTarget.WORKSPACE,
			}
		};

		const delegate = new TestMcpHostDelegate();
		store.add(registry.registerDelegate(delegate));
		testCollection.serverDefinitions.set([definition], undefined);
		store.add(registry.registerCollection(testCollection));

		const connection = await registry.resolveConnection({ collectionRef: testCollection, definitionRef: definition, logger, trustNonceBearer, taskManager }) as McpServerConnection;

		assert.ok(connection);
		assert.strictEqual(connection.definition, definition);
		assert.strictEqual((connection.launchDefinition as unknown as { command: string }).command, '/test/workspace/cmd');
		assert.strictEqual((connection.launchDefinition as unknown as { env: { PATH: string } }).env.PATH, 'interactiveValue0');
		connection.dispose();

		const connection2 = await registry.resolveConnection({ collectionRef: testCollection, definitionRef: definition, logger, trustNonceBearer, taskManager }) as McpServerConnection;

		assert.ok(connection2);
		assert.strictEqual((connection2.launchDefinition as unknown as { env: { PATH: string } }).env.PATH, 'interactiveValue0');
		connection2.dispose();

		registry.clearSavedInputs(StorageScope.WORKSPACE);

		const connection3 = await registry.resolveConnection({ collectionRef: testCollection, definitionRef: definition, logger, trustNonceBearer, taskManager }) as McpServerConnection;

		assert.ok(connection3);
		assert.strictEqual((connection3.launchDefinition as unknown as { env: { PATH: string } }).env.PATH, 'interactiveValue4');
		connection3.dispose();
	});

	test('resolveConnection returns undefined when variable input is cancelled', async () => {
		const definition: McpServerDefinition = {
			...baseDefinition,
			launch: {
				type: McpServerTransportType.Stdio,
				command: 'test-command',
				args: ['${input:sample}'],
				env: {},
				envFile: undefined,
				cwd: '/test',
				sandbox: undefined
			},
			variableReplacement: {
				section: 'mcp',
				target: ConfigurationTarget.WORKSPACE,
			}
		};

		const delegate = new TestMcpHostDelegate();
		store.add(registry.registerDelegate(delegate));
		sinon.stub(testConfigResolverService, 'resolveWithInteraction').resolves(undefined);
		const resolveAsync = sinon.spy(testConfigResolverService, 'resolveAsync');
		testCollection.serverDefinitions.set([definition], undefined);
		store.add(registry.registerCollection(testCollection));

		const connection = await registry.resolveConnection({ collectionRef: testCollection, definitionRef: definition, logger, trustNonceBearer, taskManager });

		assert.strictEqual(connection, undefined);
		assert.strictEqual(resolveAsync.callCount, 0);
		assert.strictEqual(testMcpSandboxService.callCount, 0);
	});

	test('resolveConnection preserves URI in resolved HTTP launch', async () => {
		const definition: McpServerDefinition = {
			...baseDefinition,
			launch: {
				type: McpServerTransportType.HTTP,
				uri: URI.parse('https://mcp.example.com/mcp'),
				headers: [],
			},
			variableReplacement: {
				section: 'mcp',
				target: ConfigurationTarget.WORKSPACE,
			}
		};

		const delegate = new TestMcpHostDelegate();
		store.add(registry.registerDelegate(delegate));
		testCollection.serverDefinitions.set([definition], undefined);
		store.add(registry.registerCollection(testCollection));

		const connection = await registry.resolveConnection({ collectionRef: testCollection, definitionRef: definition, logger, trustNonceBearer, taskManager }) as McpServerConnection;
		const launch = connection.launchDefinition;

		assert.deepStrictEqual(launch.type === McpServerTransportType.HTTP ? {
			isUri: URI.isUri(launch.uri),
			url: launch.uri.toString(true),
		} : { type: launch.type }, {
			isUri: true,
			url: 'https://mcp.example.com/mcp',
		});
		connection.dispose();
	});

	test('resolveConnection resolves variables in HTTP URIs', async () => {
		const definition: McpServerDefinition = {
			...baseDefinition,
			launch: {
				type: McpServerTransportType.HTTP,
				uri: URI.parse('https://${input:testInteractive}.example.com/mcp'),
				headers: [],
			},
			variableReplacement: {
				section: 'mcp',
				target: ConfigurationTarget.WORKSPACE,
			}
		};

		const delegate = new TestMcpHostDelegate();
		store.add(registry.registerDelegate(delegate));
		testCollection.serverDefinitions.set([definition], undefined);
		store.add(registry.registerCollection(testCollection));

		const connection = await registry.resolveConnection({ collectionRef: testCollection, definitionRef: definition, logger, trustNonceBearer, taskManager }) as McpServerConnection;
		const launch = connection.launchDefinition;

		assert.deepStrictEqual(launch.type === McpServerTransportType.HTTP ? {
			isUri: URI.isUri(launch.uri),
			url: launch.uri.toString(true),
		} : { type: launch.type }, {
			isUri: true,
			url: 'https://interactivevalue0.example.com/mcp',
		});
		connection.dispose();
	});

	suite('environment variable expansion', () => {
		const hostEnv = { TOOLS: '/opt/tools', API_KEY: 'secret', HOST: 'mcp.example.com' };

		async function resolve(definition: McpServerDefinition) {
			const delegate = new TestMcpHostDelegate();
			const expand = sinon.stub(delegate, 'expandEnvironmentVariables').callsFake(async (def, launch) =>
				expandEnvironmentVariablesInLaunch(launch, def.environmentVariableExpansion!, { env: hostEnv, caseInsensitive: false }));
			store.add(registry.registerDelegate(delegate));
			testCollection.serverDefinitions.set([definition], undefined);
			store.add(registry.registerCollection(testCollection));
			const connection = await registry.resolveConnection({ collectionRef: testCollection, definitionRef: definition, logger, trustNonceBearer, taskManager }) as McpServerConnection;
			const launch = connection.launchDefinition;
			connection.dispose();
			return {
				expansions: expand.callCount,
				launch: launch.type === McpServerTransportType.HTTP
					? { url: launch.uri.toString(true), headers: launch.headers }
					: { command: launch.command, args: launch.args, env: launch.env },
			};
		}

		const stdioLaunch: McpServerTransportStdio = {
			type: McpServerTransportType.Stdio,
			command: '${TOOLS}/server',
			args: ['${API_KEY}', '$API_KEY', '${workspaceFolder}'],
			env: { API_KEY: '${API_KEY}' },
			envFile: undefined,
			cwd: undefined,
			sandbox: undefined,
		};

		test('expands a flagged stdio launch with the delegate', async () => {
			assert.deepStrictEqual(await resolve({ ...baseDefinition, launch: stdioLaunch, environmentVariableExpansion: {} }), {
				expansions: 1,
				launch: { command: '/opt/tools/server', args: ['secret', '$API_KEY', '${workspaceFolder}'], env: { API_KEY: 'secret' } },
			});
		});

		test('expands a flagged HTTP launch from its raw URL', async () => {
			const url = 'https://${HOST}/mcp';
			assert.deepStrictEqual(await resolve({
				...baseDefinition,
				launch: { type: McpServerTransportType.HTTP, uri: URI.parse(url), headers: [['Authorization', 'Bearer ${API_KEY}']] },
				environmentVariableExpansion: { url },
			}), {
				expansions: 1,
				launch: { url: 'https://mcp.example.com/mcp', headers: [['Authorization', 'Bearer secret']] },
			});
		});

		test('does not call the delegate for a flagged launch without references', async () => {
			assert.deepStrictEqual(await resolve({ ...baseDefinition, launch: { ...stdioLaunch, command: 'node', args: ['$API_KEY'], env: {} }, environmentVariableExpansion: {} }), {
				expansions: 0,
				launch: { command: 'node', args: ['$API_KEY'], env: {} },
			});
		});

		test('keeps VS Code variable resolution for other sources, such as .vscode/mcp.json', async () => {
			assert.deepStrictEqual(await resolve({
				...baseDefinition,
				launch: stdioLaunch,
				variableReplacement: { section: 'mcp', target: ConfigurationTarget.WORKSPACE },
			}), {
				expansions: 0,
				launch: { command: '${TOOLS}/server', args: ['${API_KEY}', '$API_KEY', '/test/workspace'], env: { API_KEY: '${API_KEY}' } },
			});
		});
	});

	test('resolveConnection uses user-provided launch configuration', async () => {
		// Create a collection with custom launch resolver
		const customCollection: McpCollectionDefinition = {
			...testCollection,
			resolveServerLanch: async (def) => {
				return {
					...(def.launch as McpServerTransportStdio),
					env: { CUSTOM_ENV: 'value' },
				};
			}
		};

		// Create a definition with variable replacement
		const definition: McpServerDefinition = {
			...baseDefinition,
			variableReplacement: {
				section: 'mcp',
				target: ConfigurationTarget.WORKSPACE,
			}
		};

		const delegate = new TestMcpHostDelegate();
		store.add(registry.registerDelegate(delegate));
		testCollection.serverDefinitions.set([definition], undefined);
		store.add(registry.registerCollection(customCollection));

		// Resolve connection should use the custom launch configuration
		const connection = await registry.resolveConnection({
			collectionRef: customCollection,
			definitionRef: definition,
			logger,
			trustNonceBearer,
			taskManager,
		}) as McpServerConnection;

		assert.ok(connection);

		// Verify the launch configuration passed to _replaceVariablesInLaunch was the custom one
		assert.deepStrictEqual((connection.launchDefinition as McpServerTransportStdio).env, { CUSTOM_ENV: 'value' });

		connection.dispose();
	});

	test('resolveConnection calls launchInSandboxIfEnabled with expected arguments when sandboxing is enabled', async () => {
		testMcpSandboxService.enabled = true;
		const mcpResource = URI.file('/test/mcp.json');

		const sandboxCollection: McpCollectionDefinition & { serverDefinitions: ISettableObservable<McpServerDefinition[]> } = {
			...testCollection,
			id: 'sandbox-collection',
			remoteAuthority: 'ssh-remote+test',
			presentation: {
				origin: mcpResource,
			},
		};

		const definition: McpServerDefinition = {
			...baseDefinition,
			id: 'sandbox-server',
			launch: {
				type: McpServerTransportType.Stdio,
				command: 'test-command',
				args: ['--flag'],
				env: {},
				envFile: undefined,
				cwd: '/test',
				sandbox: undefined
			},
		};

		const delegate = new TestMcpHostDelegate();
		store.add(registry.registerDelegate(delegate));
		sandboxCollection.serverDefinitions.set([definition], undefined);
		store.add(registry.registerCollection(sandboxCollection));

		const connection = await registry.resolveConnection({
			collectionRef: sandboxCollection,
			definitionRef: definition,
			logger,
			trustNonceBearer,
			taskManager,
		}) as McpServerConnection;

		assert.ok(connection);
		assert.strictEqual(testMcpSandboxService.callCount, 1);
		assert.strictEqual(testMcpSandboxService.lastLaunchCallArgs?.serverDef, definition);
		assert.deepStrictEqual(testMcpSandboxService.lastLaunchCallArgs?.launch, definition.launch);
		assert.strictEqual(testMcpSandboxService.lastLaunchCallArgs?.remoteAuthority, 'ssh-remote+test');
		assert.strictEqual(testMcpSandboxService.lastLaunchCallArgs?.configTarget, ConfigurationTarget.USER);
		assert.strictEqual((connection.launchDefinition as McpServerTransportStdio).command, 'sandboxed-command');

		connection.dispose();
	});

	suite('Lazy Collections', () => {
		let lazyCollection: McpCollectionDefinition;
		let normalCollection: McpCollectionDefinition;
		let removedCalled: boolean;

		setup(() => {
			removedCalled = false;
			lazyCollection = {
				...testCollection,
				id: 'lazy-collection',
				lazy: {
					isCached: false,
					load: () => Promise.resolve(),
					removed: () => { removedCalled = true; }
				}
			};
			normalCollection = {
				...testCollection,
				id: 'lazy-collection',
				serverDefinitions: observableValue('serverDefs', [baseDefinition])
			};
		});

		test('registers lazy collection', () => {
			const disposable = registry.registerCollection(lazyCollection);
			store.add(disposable);

			assert.strictEqual(registry.collections.get().length, 1);
			assert.strictEqual(registry.collections.get()[0], lazyCollection);
			assert.strictEqual(registry.lazyCollectionState.get().state, LazyCollectionState.HasUnknown);
		});

		test('disabled AI features prevent MCP discovery and direct activation without losing registrations', async () => {
			await configurationService.setUserConfiguration(ChatAIDisabledSettingId, true);
			const load = sinon.spy(lazyCollection.lazy!, 'load');
			store.add(registry.registerCollection(lazyCollection));
			await registry.discoverCollections();
			const connection = await registry.resolveConnection({ collectionRef: lazyCollection, definitionRef: baseDefinition, logger, trustNonceBearer, taskManager });
			const disabled = {
				collections: registry.collections.get(),
				state: registry.lazyCollectionState.get().state,
				lookup: registry.getServerDefinition(lazyCollection, baseDefinition).get().collection,
				connection, loads: load.callCount, removedCalled,
			};
			await configurationService.setUserConfiguration(ChatAIDisabledSettingId, false);
			await registry.discoverCollections();
			assert.deepStrictEqual({ disabled, loads: load.callCount }, {
				disabled: { collections: [], state: LazyCollectionState.AllKnown, lookup: undefined, connection: undefined, loads: 0, removedCalled: false },
				loads: 1,
			});
		});

		test('lazy collection is replaced by normal collection', () => {
			store.add(registry.registerCollection(lazyCollection));
			store.add(registry.registerCollection(normalCollection));

			const collections = registry.collections.get();
			assert.strictEqual(collections.length, 1);
			assert.strictEqual(collections[0], normalCollection);
			assert.strictEqual(collections[0].lazy, undefined);
			assert.strictEqual(registry.lazyCollectionState.get().state, LazyCollectionState.AllKnown);
		});

		test('lazyCollectionState updates correctly during loading', async () => {
			lazyCollection = {
				...lazyCollection,
				lazy: {
					...lazyCollection.lazy!,
					load: async () => {
						await timeout(0);
						store.add(registry.registerCollection(normalCollection));
						return Promise.resolve();
					}
				}
			};

			store.add(registry.registerCollection(lazyCollection));
			assert.strictEqual(registry.lazyCollectionState.get().state, LazyCollectionState.HasUnknown);

			const loadingPromise = registry.discoverCollections();
			assert.strictEqual(registry.lazyCollectionState.get().state, LazyCollectionState.LoadingUnknown);

			await loadingPromise;

			// The collection wasn't replaced, so it should be removed
			assert.strictEqual(registry.collections.get().length, 1);
			assert.strictEqual(registry.lazyCollectionState.get().state, LazyCollectionState.AllKnown);
			assert.strictEqual(removedCalled, false);
		});

		test('a late discovery result does not remove a new lazy registration after re-enabling AI', async () => {
			const loading = new DeferredPromise<void>();
			const registration = store.add(registry.registerCollection({ ...lazyCollection, lazy: { isCached: false, load: () => loading.p } }));
			const pending = registry.discoverCollections();
			registration.dispose();
			store.add(registry.registerCollection(lazyCollection));
			await loading.complete();
			await pending;
			assert.strictEqual(removedCalled, false);
		});

		test('removed callback is called when lazy collection is not replaced', async () => {
			store.add(registry.registerCollection(lazyCollection));
			await registry.discoverCollections();

			assert.strictEqual(removedCalled, true);
		});

		test('blocked lazy collection is rejected before activation', async () => {
			let loadCalled = false;
			lazyCollection = {
				...lazyCollection,
				lazy: {
					...lazyCollection.lazy!,
					load: async () => { loadCalled = true; },
				},
			};
			store.add(registry.registerCollection(lazyCollection));
			configurationService.setUserConfiguration(COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG, true);
			configurationService.onDidChangeConfigurationEmitter.fire({
				affectsConfiguration: (key: string) => key === COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG,
			} as unknown as IConfigurationChangeEvent);

			await assert.rejects(
				registry.resolveConnection({ collectionRef: lazyCollection, definitionRef: baseDefinition, logger, trustNonceBearer, taskManager }),
				/blocked by enterprise customization policy/,
			);
			assert.strictEqual(loadCalled, false);
		});

		test('cached lazy collections are tracked correctly', () => {
			lazyCollection.lazy!.isCached = true;
			store.add(registry.registerCollection(lazyCollection));

			assert.strictEqual(registry.lazyCollectionState.get().state, LazyCollectionState.AllKnown);

			// Adding an uncached lazy collection changes the state
			const uncachedLazy = {
				...lazyCollection,
				id: 'uncached-lazy',
				lazy: {
					...lazyCollection.lazy!,
					isCached: false
				}
			};
			store.add(registry.registerCollection(uncachedLazy));

			assert.strictEqual(registry.lazyCollectionState.get().state, LazyCollectionState.HasUnknown);
		});
	});

	suite('Duplicate Collection Prevention', () => {
		test('prevents duplicate non-lazy collections with same ID', () => {
			const collection1 = {
				...testCollection,
				id: 'duplicate-test',
				label: 'Collection 1',
			};
			const collection2 = {
				...testCollection,
				id: 'duplicate-test',
				label: 'Collection 2',
			};

			store.add(registry.registerCollection(collection1));
			const disposable2 = registry.registerCollection(collection2);

			// Second registration should return Disposable.None and not add duplicate
			assert.strictEqual(disposable2, Disposable.None);
			assert.strictEqual(registry.collections.get().length, 1);
			assert.strictEqual(registry.collections.get()[0], collection1);
			assert.strictEqual(registry.collections.get()[0].label, 'Collection 1');
		});

		test('allows lazy collection to be replaced by non-lazy with same ID', () => {
			const lazyCollection = {
				...testCollection,
				id: 'replaceable-test',
				label: 'Lazy Collection',
				lazy: {
					isCached: false,
					load: () => Promise.resolve(),
				}
			};
			const nonLazyCollection = {
				...testCollection,
				id: 'replaceable-test',
				label: 'Non-Lazy Collection',
			};

			store.add(registry.registerCollection(lazyCollection));
			const disposable2 = store.add(registry.registerCollection(nonLazyCollection));

			// Should replace lazy with non-lazy
			assert.notStrictEqual(disposable2, Disposable.None);
			assert.strictEqual(registry.collections.get().length, 1);
			assert.strictEqual(registry.collections.get()[0], nonLazyCollection);
			assert.strictEqual(registry.collections.get()[0].label, 'Non-Lazy Collection');
			assert.strictEqual(registry.collections.get()[0].lazy, undefined);
		});

		test('prevents lazy collection from duplicating existing non-lazy collection', () => {
			const nonLazyCollection = {
				...testCollection,
				id: 'protected-test',
				label: 'Non-Lazy Collection',
			};
			const lazyCollection = {
				...testCollection,
				id: 'protected-test',
				label: 'Lazy Collection',
				lazy: {
					isCached: false,
					load: () => Promise.resolve(),
				}
			};

			store.add(registry.registerCollection(nonLazyCollection));
			const disposable2 = registry.registerCollection(lazyCollection);

			// Lazy collection should not replace or duplicate non-lazy
			assert.strictEqual(disposable2, Disposable.None);
			assert.strictEqual(registry.collections.get().length, 1);
			assert.strictEqual(registry.collections.get()[0], nonLazyCollection);
			assert.strictEqual(registry.collections.get()[0].label, 'Non-Lazy Collection');
		});

		test('allows different collection IDs to coexist', () => {
			const collection1 = {
				...testCollection,
				id: 'collection-1',
				label: 'Collection 1',
			};
			const collection2 = {
				...testCollection,
				id: 'collection-2',
				label: 'Collection 2',
			};

			store.add(registry.registerCollection(collection1));
			store.add(registry.registerCollection(collection2));

			// Both should be registered since they have different IDs
			assert.strictEqual(registry.collections.get().length, 2);
			assert.ok(registry.collections.get().some(c => c.id === 'collection-1'));
			assert.ok(registry.collections.get().some(c => c.id === 'collection-2'));
		});

		test('disposal of duplicate-preventing registration does not affect original', () => {
			const collection1 = {
				...testCollection,
				id: 'disposal-test',
				label: 'Original Collection',
			};
			const collection2 = {
				...testCollection,
				id: 'disposal-test',
				label: 'Duplicate Attempt',
			};

			const disposable1 = store.add(registry.registerCollection(collection1));
			const disposable2 = registry.registerCollection(collection2);

			assert.strictEqual(disposable2, Disposable.None);

			// Disposing the Disposable.None should do nothing
			disposable2.dispose();
			assert.strictEqual(registry.collections.get().length, 1);
			assert.strictEqual(registry.collections.get()[0], collection1);

			// Disposing the original should remove it
			disposable1.dispose();
			assert.strictEqual(registry.collections.get().length, 0);
		});

		test('simulates extension host restart scenario with when clause', async () => {
			// Simulates the bug: ExtensionMcpDiscovery registers lazy collection,
			// then MainThreadMcp tries to register non-lazy version on ext host restart

			// Step 1: ExtensionMcpDiscovery registers cached lazy collection
			const lazyCollection = {
				...testCollection,
				id: 'ext-restart-test',
				label: 'Cached Lazy Collection',
				lazy: {
					isCached: true,
					load: () => Promise.resolve(),
				}
			};
			store.add(registry.registerCollection(lazyCollection));
			assert.strictEqual(registry.collections.get().length, 1);

			// Step 2: Extension activates, MainThreadMcp.$upsertMcpCollection called
			// This replaces lazy with non-lazy (normal flow)
			const nonLazyFromExtension = {
				...testCollection,
				id: 'ext-restart-test',
				label: 'Extension-Provided Collection',
			};
			store.add(registry.registerCollection(nonLazyFromExtension));
			assert.strictEqual(registry.collections.get().length, 1);
			assert.strictEqual(registry.collections.get()[0].lazy, undefined);

			// Step 3: Extension host restarts, MainThreadMcp disposed
			// ExtensionMcpDiscovery's context listener fires again and tries to re-register
			// This should NOT create a duplicate
			const duplicateAttempt = {
				...testCollection,
				id: 'ext-restart-test',
				label: 'Should Not Duplicate',
			};
			const disposable = registry.registerCollection(duplicateAttempt);

			assert.strictEqual(disposable, Disposable.None);
			assert.strictEqual(registry.collections.get().length, 1);
			assert.strictEqual(registry.collections.get()[0], nonLazyFromExtension);
		});
	});

	suite('Server Label Collision Enablement', () => {
		let enablementModel: McpCollisionEnablementModel;
		let baseEnablement: EnablementModel;

		function createCollectionWithServers(
			id: string,
			order: number,
			servers: { id: string; label: string }[],
		): McpCollectionDefinition & { serverDefinitions: ISettableObservable<McpServerDefinition[]> } {
			return {
				id,
				label: `Collection ${id}`,
				remoteAuthority: null,
				order,
				serverDefinitions: observableValue('serverDefs', servers.map(s => ({
					...baseDefinition,
					id: s.id,
					label: s.label,
				}))),
				trustBehavior: McpServerTrust.Kind.Trusted,
				scope: StorageScope.APPLICATION,
				configTarget: ConfigurationTarget.USER,
			};
		}

		function setupModel() {
			baseEnablement = store.add(new EnablementModel('mcp.enablement.test', testStorageService));
			const collisionBehavior = observableConfigValue(mcpServerCollisionBehaviorSection, McpCollisionBehavior.Disable, configurationService);
			enablementModel = new McpCollisionEnablementModel(baseEnablement, registry, collisionBehavior);
		}

		test('disables lower-priority servers with same label', () => {
			const col1 = createCollectionWithServers('col-1', 0, [{ id: 'col-1.srv-a', label: 'My Server' }]);
			const col2 = createCollectionWithServers('col-2', 100, [{ id: 'col-2.srv-a', label: 'My Server' }]);
			store.add(registry.registerCollection(col1));
			store.add(registry.registerCollection(col2));
			setupModel();

			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-1.srv-a')));
			assert.ok(!isContributionEnabled(enablementModel.readEnabled('col-2.srv-a')));
		});

		test('does not disable servers with different labels', () => {
			const col1 = createCollectionWithServers('col-1', 0, [{ id: 'col-1.srv-a', label: 'Server A' }]);
			const col2 = createCollectionWithServers('col-2', 100, [{ id: 'col-2.srv-b', label: 'Server B' }]);
			store.add(registry.registerCollection(col1));
			store.add(registry.registerCollection(col2));
			setupModel();

			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-1.srv-a')));
			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-2.srv-b')));
		});

		test('label collision is case-insensitive', () => {
			const col1 = createCollectionWithServers('col-1', 0, [{ id: 'col-1.srv-a', label: 'My Server' }]);
			const col2 = createCollectionWithServers('col-2', 100, [{ id: 'col-2.srv-a', label: 'my server' }]);
			store.add(registry.registerCollection(col1));
			store.add(registry.registerCollection(col2));
			setupModel();

			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-1.srv-a')));
			assert.ok(!isContributionEnabled(enablementModel.readEnabled('col-2.srv-a')));
		});

		test('respects collection order for priority', () => {
			const col2 = createCollectionWithServers('col-2', 200, [{ id: 'col-2.srv-a', label: 'My Server' }]);
			const col1 = createCollectionWithServers('col-1', 0, [{ id: 'col-1.srv-a', label: 'My Server' }]);
			store.add(registry.registerCollection(col2));
			store.add(registry.registerCollection(col1));
			setupModel();

			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-1.srv-a')));
			assert.ok(!isContributionEnabled(enablementModel.readEnabled('col-2.srv-a')));
		});

		test('enabling a colliding server disables others with same label', () => {
			const col1 = createCollectionWithServers('col-1', 0, [{ id: 'col-1.srv-a', label: 'My Server' }]);
			const col2 = createCollectionWithServers('col-2', 100, [{ id: 'col-2.srv-a', label: 'My Server' }]);
			store.add(registry.registerCollection(col1));
			store.add(registry.registerCollection(col2));
			setupModel();

			// Enable the lower-priority server explicitly
			enablementModel.setEnabled('col-2.srv-a', ContributionEnablementState.EnabledWorkspace);

			// col-2 is now enabled, col-1 should be disabled (set to DisabledWorkspace)
			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-2.srv-a')));
			assert.ok(!isContributionEnabled(enablementModel.readEnabled('col-1.srv-a')));
			assert.strictEqual(enablementModel.readEnabled('col-1.srv-a'), ContributionEnablementState.DisabledWorkspace);
		});

		test('no collision effect when behavior is "suffix"', () => {
			configurationService.setUserConfiguration('chat.mcp.collisionBehavior', McpCollisionBehavior.Suffix);
			configurationService.onDidChangeConfigurationEmitter.fire({
				affectsConfiguration: (key: string) => key === 'chat.mcp.collisionBehavior',
			} as unknown as IConfigurationChangeEvent);

			const col1 = createCollectionWithServers('col-1', 0, [{ id: 'col-1.srv-a', label: 'My Server' }]);
			const col2 = createCollectionWithServers('col-2', 100, [{ id: 'col-2.srv-a', label: 'My Server' }]);
			store.add(registry.registerCollection(col1));
			store.add(registry.registerCollection(col2));
			setupModel();

			// Both should be enabled when collision behavior is "suffix"
			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-1.srv-a')));
			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-2.srv-a')));
		});

		test('non-winner becomes enabled when winner is explicitly disabled', () => {
			const col1 = createCollectionWithServers('col-1', 0, [{ id: 'col-1.srv-a', label: 'My Server' }]);
			const col2 = createCollectionWithServers('col-2', 100, [{ id: 'col-2.srv-a', label: 'My Server' }]);
			store.add(registry.registerCollection(col1));
			store.add(registry.registerCollection(col2));
			setupModel();

			// Explicitly disable the winner
			enablementModel.setEnabled('col-1.srv-a', ContributionEnablementState.DisabledProfile);

			// col-1 is disabled, col-2 becomes the first enabled server in the group
			assert.ok(!isContributionEnabled(enablementModel.readEnabled('col-1.srv-a')));
			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-2.srv-a')));
		});

		test('updates when server definitions change', () => {
			const col1 = createCollectionWithServers('col-1', 0, [{ id: 'col-1.srv-a', label: 'Server A' }]);
			const col2: McpCollectionDefinition & { serverDefinitions: ISettableObservable<McpServerDefinition[]> } = {
				...createCollectionWithServers('col-2', 100, []),
			};
			store.add(registry.registerCollection(col1));
			store.add(registry.registerCollection(col2));
			setupModel();

			// Initially no collision — both enabled
			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-1.srv-a')));

			// Add a conflicting server to col2
			col2.serverDefinitions.set([{ ...baseDefinition, id: 'col-2.srv-a', label: 'Server A' }], undefined);
			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-1.srv-a')));
			assert.ok(!isContributionEnabled(enablementModel.readEnabled('col-2.srv-a')));
		});

		test('three-way collision: only highest priority is enabled', () => {
			const col1 = createCollectionWithServers('col-1', 0, [{ id: 'col-1.srv', label: 'My Server' }]);
			const col2 = createCollectionWithServers('col-2', 100, [{ id: 'col-2.srv', label: 'My Server' }]);
			const col3 = createCollectionWithServers('col-3', 200, [{ id: 'col-3.srv', label: 'My Server' }]);
			store.add(registry.registerCollection(col1));
			store.add(registry.registerCollection(col2));
			store.add(registry.registerCollection(col3));
			setupModel();

			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-1.srv')));
			assert.ok(!isContributionEnabled(enablementModel.readEnabled('col-2.srv')));
			assert.ok(!isContributionEnabled(enablementModel.readEnabled('col-3.srv')));
		});

		test('three-way collision: enabling lowest disables both others', () => {
			const col1 = createCollectionWithServers('col-1', 0, [{ id: 'col-1.srv', label: 'My Server' }]);
			const col2 = createCollectionWithServers('col-2', 100, [{ id: 'col-2.srv', label: 'My Server' }]);
			const col3 = createCollectionWithServers('col-3', 200, [{ id: 'col-3.srv', label: 'My Server' }]);
			store.add(registry.registerCollection(col1));
			store.add(registry.registerCollection(col2));
			store.add(registry.registerCollection(col3));
			setupModel();

			enablementModel.setEnabled('col-3.srv', ContributionEnablementState.EnabledWorkspace);

			assert.ok(!isContributionEnabled(enablementModel.readEnabled('col-1.srv')));
			assert.ok(!isContributionEnabled(enablementModel.readEnabled('col-2.srv')));
			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-3.srv')));
		});

		test('disabling winner cascades to next in priority', () => {
			const col1 = createCollectionWithServers('col-1', 0, [{ id: 'col-1.srv', label: 'My Server' }]);
			const col2 = createCollectionWithServers('col-2', 100, [{ id: 'col-2.srv', label: 'My Server' }]);
			const col3 = createCollectionWithServers('col-3', 200, [{ id: 'col-3.srv', label: 'My Server' }]);
			store.add(registry.registerCollection(col1));
			store.add(registry.registerCollection(col2));
			store.add(registry.registerCollection(col3));
			setupModel();

			// Disable the winner — col-2 (next priority) becomes the active one
			enablementModel.setEnabled('col-1.srv', ContributionEnablementState.DisabledProfile);

			assert.ok(!isContributionEnabled(enablementModel.readEnabled('col-1.srv')));
			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-2.srv')));
			assert.ok(!isContributionEnabled(enablementModel.readEnabled('col-3.srv')));
		});

		test('both servers in same collection with same label: only first enabled', () => {
			const col = createCollectionWithServers('col-1', 0, [
				{ id: 'col-1.srv-a', label: 'My Server' },
				{ id: 'col-1.srv-b', label: 'My Server' },
			]);
			store.add(registry.registerCollection(col));
			setupModel();

			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-1.srv-a')));
			assert.ok(!isContributionEnabled(enablementModel.readEnabled('col-1.srv-b')));
		});

		test('EnabledWorkspace non-winner still suppressed if winner also enabled', () => {
			const col1 = createCollectionWithServers('col-1', 0, [{ id: 'col-1.srv', label: 'My Server' }]);
			const col2 = createCollectionWithServers('col-2', 100, [{ id: 'col-2.srv', label: 'My Server' }]);
			store.add(registry.registerCollection(col1));
			store.add(registry.registerCollection(col2));
			setupModel();

			// Manually set both to EnabledWorkspace in the base model
			baseEnablement.setEnabled('col-1.srv', ContributionEnablementState.EnabledWorkspace);
			baseEnablement.setEnabled('col-2.srv', ContributionEnablementState.EnabledWorkspace);

			// Even though both are explicitly enabled, only the higher-priority one wins
			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-1.srv')));
			assert.ok(!isContributionEnabled(enablementModel.readEnabled('col-2.srv')));
		});

		test('remove clears collision override and restores default behavior', () => {
			const col1 = createCollectionWithServers('col-1', 0, [{ id: 'col-1.srv', label: 'My Server' }]);
			const col2 = createCollectionWithServers('col-2', 100, [{ id: 'col-2.srv', label: 'My Server' }]);
			store.add(registry.registerCollection(col1));
			store.add(registry.registerCollection(col2));
			setupModel();

			// Enable col-2, which disables col-1 via DisabledWorkspace
			enablementModel.setEnabled('col-2.srv', ContributionEnablementState.EnabledWorkspace);
			assert.ok(!isContributionEnabled(enablementModel.readEnabled('col-1.srv')));

			// Remove both overrides — restores default collision behavior
			enablementModel.remove('col-1.srv');
			enablementModel.remove('col-2.srv');
			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-1.srv')));
			assert.ok(!isContributionEnabled(enablementModel.readEnabled('col-2.srv')));
		});

		test('non-colliding servers in same collection as colliding ones are unaffected', () => {
			const col1 = createCollectionWithServers('col-1', 0, [
				{ id: 'col-1.srv-a', label: 'My Server' },
				{ id: 'col-1.srv-b', label: 'Unique Server' },
			]);
			const col2 = createCollectionWithServers('col-2', 100, [
				{ id: 'col-2.srv-a', label: 'My Server' },
				{ id: 'col-2.srv-c', label: 'Another Unique' },
			]);
			store.add(registry.registerCollection(col1));
			store.add(registry.registerCollection(col2));
			setupModel();

			// Colliding servers: only col-1's wins
			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-1.srv-a')));
			assert.ok(!isContributionEnabled(enablementModel.readEnabled('col-2.srv-a')));
			// Non-colliding servers: both enabled
			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-1.srv-b')));
			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-2.srv-c')));
		});

		test('setEnabled with non-colliding server does not affect others', () => {
			const col1 = createCollectionWithServers('col-1', 0, [{ id: 'col-1.srv-a', label: 'Server A' }]);
			const col2 = createCollectionWithServers('col-2', 100, [{ id: 'col-2.srv-b', label: 'Server B' }]);
			store.add(registry.registerCollection(col1));
			store.add(registry.registerCollection(col2));
			setupModel();

			enablementModel.setEnabled('col-2.srv-b', ContributionEnablementState.EnabledWorkspace);

			// No collision group — col-1 should be unaffected
			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-1.srv-a')));
			assert.ok(isContributionEnabled(enablementModel.readEnabled('col-2.srv-b')));
		});
	});

	suite('Trust Flow', () => {
		/**
		 * Helper to create a test MCP collection with a specific trust behavior
		 */
		function createTestCollection(trustBehavior: McpServerTrust.Kind.Trusted | McpServerTrust.Kind.TrustedOnNonce, scope = StorageScope.APPLICATION): McpCollectionDefinition & { serverDefinitions: ISettableObservable<McpServerDefinition[]> } {
			return {
				id: 'test-collection',
				label: 'Test Collection',
				remoteAuthority: null,
				serverDefinitions: observableValue('serverDefs', []),
				trustBehavior,
				scope,
				configTarget: scope === StorageScope.WORKSPACE ? ConfigurationTarget.WORKSPACE_FOLDER : ConfigurationTarget.USER,
				order: 0,
			};
		}

		/**
		 * Helper to create a test server definition with a specific cache nonce
		 */
		function createTestDefinition(id = 'test-server', cacheNonce = 'nonce-a'): McpServerDefinition {
			return {
				id,
				label: 'Test Server',
				cacheNonce,
				launch: {
					type: McpServerTransportType.Stdio,
					command: 'test-command',
					args: [],
					env: {},
					envFile: undefined,
					cwd: '/test',
					sandbox: undefined
				}
			};
		}

		/**
		 * Helper to set up a basic registry with delegate and collection
		 */
		function setupRegistry(trustBehavior: McpServerTrust.Kind.Trusted | McpServerTrust.Kind.TrustedOnNonce = McpServerTrust.Kind.TrustedOnNonce, cacheNonce = 'nonce-a', scope = StorageScope.APPLICATION) {
			const delegate = new TestMcpHostDelegate();
			store.add(registry.registerDelegate(delegate));

			const collection = createTestCollection(trustBehavior, scope);
			const definition = createTestDefinition('test-server', cacheNonce);
			collection.serverDefinitions.set([definition], undefined);
			store.add(registry.registerCollection(collection));

			return { collection, definition, delegate };
		}

		test('trusted collection allows connection without prompting', async () => {
			const { collection, definition } = setupRegistry(McpServerTrust.Kind.Trusted);

			const connection = await registry.resolveConnection({
				collectionRef: collection,
				definitionRef: definition,
				logger,
				trustNonceBearer,
				taskManager,
			});

			assert.ok(connection, 'Connection should be created for trusted collection');
			assert.strictEqual(registry.nextDefinitionIdsToTrust, undefined, 'Trust dialog should not have been called');
			connection!.dispose();
		});

		for (const { name, trustedAtNonce } of [
			{ name: 'new', trustedAtNonce: undefined },
			{ name: 'changed', trustedAtNonce: 'nonce-a' },
			{ name: 'previously rejected', trustedAtNonce: '__vscode_not_trusted' },
		]) {
			test(`trusted workspace collection resolves a ${name} server without interaction`, async () => {
				const { collection, definition } = setupRegistry(McpServerTrust.Kind.Trusted, 'nonce-b', StorageScope.WORKSPACE);
				trustNonceBearer.trustedAtNonce = trustedAtNonce;

				const connection = await registry.resolveConnection({
					collectionRef: collection,
					definitionRef: definition,
					logger,
					trustNonceBearer,
					taskManager,
					errorOnUserInteraction: true,
				});
				if (connection) {
					store.add(connection);
				}

				assert.deepStrictEqual({
					hasConnection: !!connection,
					trustedAtNonce: trustNonceBearer.trustedAtNonce,
				}, {
					hasConnection: true,
					trustedAtNonce,
				});
			});
		}

		test('trusted workspace collection cannot resolve quietly in an untrusted workspace', async () => {
			await workspaceTrustManagementService.setWorkspaceTrust(false);
			const { collection, definition } = setupRegistry(McpServerTrust.Kind.Trusted, 'nonce-a', StorageScope.WORKSPACE);
			const requestSpy = sinon.spy(workspaceTrustRequestService, 'requestWorkspaceTrust');
			store.add(toDisposable(() => requestSpy.restore()));

			await assert.rejects(registry.resolveConnection({
				collectionRef: collection,
				definitionRef: definition,
				logger,
				trustNonceBearer,
				taskManager,
				errorOnUserInteraction: true,
			}), new UserInteractionRequiredError('workspaceTrust'));
			assert.strictEqual(requestSpy.callCount, 0);
		});

		for (const accepted of [false, true]) {
			test(`trusted workspace collection honors ${accepted ? 'accepted' : 'rejected'} workspace trust requests`, async () => {
				await workspaceTrustManagementService.setWorkspaceTrust(false);
				const { collection, definition } = setupRegistry(McpServerTrust.Kind.Trusted, 'nonce-a', StorageScope.WORKSPACE);
				const requestStub = sinon.stub(workspaceTrustRequestService, 'requestWorkspaceTrust').resolves(accepted);
				store.add(toDisposable(() => requestStub.restore()));

				const connection = await registry.resolveConnection({
					collectionRef: collection,
					definitionRef: definition,
					logger,
					trustNonceBearer,
					taskManager,
				});
				if (connection) {
					store.add(connection);
				}

				assert.deepStrictEqual({
					hasConnection: !!connection,
					workspaceTrustRequests: requestStub.callCount,
				}, {
					hasConnection: accepted,
					workspaceTrustRequests: 1,
				});
			});
		}

		test('nonce-based trust allows connection when nonce matches', async () => {
			const { collection, definition } = setupRegistry(McpServerTrust.Kind.TrustedOnNonce, 'nonce-a');
			trustNonceBearer.trustedAtNonce = 'nonce-a';

			const connection = await registry.resolveConnection({
				collectionRef: collection,
				definitionRef: definition,
				logger,
				trustNonceBearer,
				taskManager,
			});

			assert.ok(connection, 'Connection should be created when nonce matches');
			assert.strictEqual(registry.nextDefinitionIdsToTrust, undefined, 'Trust dialog should not have been called');
			connection!.dispose();
		});

		test('nonce-based trust prompts when nonce changes', async () => {
			const { collection, definition } = setupRegistry(McpServerTrust.Kind.TrustedOnNonce, 'nonce-b');
			trustNonceBearer.trustedAtNonce = 'nonce-a'; // Different nonce
			registry.nextDefinitionIdsToTrust = [definition.id]; // User trusts the server

			const connection = await registry.resolveConnection({
				collectionRef: collection,
				definitionRef: definition,
				logger,
				trustNonceBearer, taskManager,
			});

			assert.ok(connection, 'Connection should be created when user trusts');
			assert.strictEqual(trustNonceBearer.trustedAtNonce, 'nonce-b', 'Nonce should be updated');
			connection!.dispose();
		});

		test('nonce-based trust denies connection when user rejects', async () => {
			const { collection, definition } = setupRegistry(McpServerTrust.Kind.TrustedOnNonce, 'nonce-b');
			trustNonceBearer.trustedAtNonce = 'nonce-a'; // Different nonce
			registry.nextDefinitionIdsToTrust = []; // User does not trust the server

			const connection = await registry.resolveConnection({
				collectionRef: collection,
				definitionRef: definition,
				logger,
				trustNonceBearer, taskManager,
			});

			assert.strictEqual(connection, undefined, 'Connection should not be created when user rejects');
			assert.strictEqual(trustNonceBearer.trustedAtNonce, '__vscode_not_trusted', 'Should mark as explicitly not trusted');
		});

		test('autoTrustChanges bypasses prompt when nonce changes', async () => {
			const { collection, definition } = setupRegistry(McpServerTrust.Kind.TrustedOnNonce, 'nonce-b');
			trustNonceBearer.trustedAtNonce = 'nonce-a'; // Different nonce

			const connection = await registry.resolveConnection({
				collectionRef: collection,
				definitionRef: definition,
				logger,
				trustNonceBearer,
				autoTrustChanges: true,
				taskManager,
			});

			assert.ok(connection, 'Connection should be created with autoTrustChanges');
			assert.strictEqual(trustNonceBearer.trustedAtNonce, 'nonce-b', 'Nonce should be updated');
			assert.strictEqual(registry.nextDefinitionIdsToTrust, undefined, 'Trust dialog should not have been called');
			connection!.dispose();
		});

		test('promptType "never" skips prompt and fails silently', async () => {
			const { collection, definition } = setupRegistry(McpServerTrust.Kind.TrustedOnNonce, 'nonce-b');
			trustNonceBearer.trustedAtNonce = 'nonce-a'; // Different nonce

			const connection = await registry.resolveConnection({
				collectionRef: collection,
				definitionRef: definition,
				logger,
				trustNonceBearer,
				promptType: 'never',
				taskManager,
			});

			assert.strictEqual(connection, undefined, 'Connection should not be created with promptType "never"');
			assert.strictEqual(registry.nextDefinitionIdsToTrust, undefined, 'Trust dialog should not have been called');
		});

		test('promptType "only-new" skips previously untrusted servers', async () => {
			const { collection, definition } = setupRegistry(McpServerTrust.Kind.TrustedOnNonce, 'nonce-b');
			trustNonceBearer.trustedAtNonce = '__vscode_not_trusted'; // Previously explicitly denied

			const connection = await registry.resolveConnection({
				collectionRef: collection,
				definitionRef: definition,
				logger,
				trustNonceBearer,
				promptType: 'only-new',
				taskManager,
			});

			assert.strictEqual(connection, undefined, 'Connection should not be created for previously untrusted server');
			assert.strictEqual(registry.nextDefinitionIdsToTrust, undefined, 'Trust dialog should not have been called');
		});

		test('promptType "all-untrusted" prompts for previously untrusted servers', async () => {
			const { collection, definition } = setupRegistry(McpServerTrust.Kind.TrustedOnNonce, 'nonce-b');
			trustNonceBearer.trustedAtNonce = '__vscode_not_trusted'; // Previously explicitly denied
			registry.nextDefinitionIdsToTrust = [definition.id]; // User now trusts the server

			const connection = await registry.resolveConnection({
				collectionRef: collection,
				definitionRef: definition,
				logger,
				trustNonceBearer,
				promptType: 'all-untrusted',
				taskManager,
			});

			assert.ok(connection, 'Connection should be created when user trusts previously untrusted server');
			assert.strictEqual(trustNonceBearer.trustedAtNonce, 'nonce-b', 'Nonce should be updated');
			connection!.dispose();
		});

		test('concurrent resolveConnection calls with same interaction are grouped', async () => {
			const { collection, definition } = setupRegistry(McpServerTrust.Kind.TrustedOnNonce, 'nonce-b');
			trustNonceBearer.trustedAtNonce = 'nonce-a'; // Different nonce

			// Create a second definition that also needs trust
			const definition2 = createTestDefinition('test-server-2', 'nonce-c');
			collection.serverDefinitions.set([definition, definition2], undefined);

			// Create shared interaction
			const interaction = new McpStartServerInteraction();

			// Manually set participants as mentioned in the requirements
			interaction.participants.set(definition.id, { s: 'unknown' });
			interaction.participants.set(definition2.id, { s: 'unknown' });

			const trustNonceBearer2 = { trustedAtNonce: 'nonce-b' }; // Different nonce for second server

			// Trust both servers
			registry.nextDefinitionIdsToTrust = [definition.id, definition2.id];

			// Start both connections concurrently with the same interaction
			const [connection1, connection2] = await Promise.all([
				registry.resolveConnection({
					collectionRef: collection,
					definitionRef: definition,
					logger,
					trustNonceBearer,
					interaction,
					taskManager,
				}),
				registry.resolveConnection({
					collectionRef: collection,
					definitionRef: definition2,
					logger,
					trustNonceBearer: trustNonceBearer2,
					interaction,
					taskManager,
				})
			]);

			assert.ok(connection1, 'First connection should be created');
			assert.ok(connection2, 'Second connection should be created');
			assert.strictEqual(trustNonceBearer.trustedAtNonce, 'nonce-b', 'First nonce should be updated');
			assert.strictEqual(trustNonceBearer2.trustedAtNonce, 'nonce-c', 'Second nonce should be updated');

			connection1!.dispose();
			connection2!.dispose();
		});

		test('user cancelling trust dialog returns undefined for all pending connections', async () => {
			const { collection, definition } = setupRegistry(McpServerTrust.Kind.TrustedOnNonce, 'nonce-b');
			trustNonceBearer.trustedAtNonce = 'nonce-a'; // Different nonce

			// Create a second definition that also needs trust
			const definition2 = createTestDefinition('test-server-2', 'nonce-c');
			collection.serverDefinitions.set([definition, definition2], undefined);

			// Create shared interaction
			const interaction = new McpStartServerInteraction();

			// Manually set participants as mentioned in the requirements
			interaction.participants.set(definition.id, { s: 'unknown' });
			interaction.participants.set(definition2.id, { s: 'unknown' });

			const trustNonceBearer2 = { trustedAtNonce: 'nonce-b' }; // Different nonce for second server

			// User cancels the dialog
			registry.nextDefinitionIdsToTrust = undefined;

			// Start both connections concurrently with the same interaction
			const [connection1, connection2] = await Promise.all([
				registry.resolveConnection({
					collectionRef: collection,
					definitionRef: definition,
					logger,
					trustNonceBearer,
					interaction,
					taskManager,
				}),
				registry.resolveConnection({
					collectionRef: collection,
					definitionRef: definition2,
					logger,
					trustNonceBearer: trustNonceBearer2,
					interaction,
					taskManager,
				})
			]);

			assert.strictEqual(connection1, undefined, 'First connection should not be created when user cancels');
			assert.strictEqual(connection2, undefined, 'Second connection should not be created when user cancels');
		});

		test('partial trust selection in grouped interaction', async () => {
			const { collection, definition } = setupRegistry(McpServerTrust.Kind.TrustedOnNonce, 'nonce-b');
			trustNonceBearer.trustedAtNonce = 'nonce-a'; // Different nonce

			// Create a second definition that also needs trust
			const definition2 = createTestDefinition('test-server-2', 'nonce-c');
			collection.serverDefinitions.set([definition, definition2], undefined);

			// Create shared interaction
			const interaction = new McpStartServerInteraction();

			// Manually set participants as mentioned in the requirements
			interaction.participants.set(definition.id, { s: 'unknown' });
			interaction.participants.set(definition2.id, { s: 'unknown' });

			const trustNonceBearer2 = { trustedAtNonce: 'nonce-b' }; // Different nonce for second server

			// User trusts only the first server
			registry.nextDefinitionIdsToTrust = [definition.id];

			// Start both connections concurrently with the same interaction
			const [connection1, connection2] = await Promise.all([
				registry.resolveConnection({
					collectionRef: collection,
					definitionRef: definition,
					logger,
					trustNonceBearer,
					interaction,
					taskManager,
				}),
				registry.resolveConnection({
					collectionRef: collection,
					definitionRef: definition2,
					logger,
					trustNonceBearer: trustNonceBearer2,
					interaction,
					taskManager,
				})
			]);

			assert.ok(connection1, 'First connection should be created when trusted');
			assert.strictEqual(connection2, undefined, 'Second connection should not be created when not trusted');
			assert.strictEqual(trustNonceBearer.trustedAtNonce, 'nonce-b', 'First nonce should be updated');
			assert.strictEqual(trustNonceBearer2.trustedAtNonce, '__vscode_not_trusted', 'Second nonce should be marked as not trusted');

			connection1!.dispose();
		});
	});

});

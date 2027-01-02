/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { AsyncIterableObject, DeferredPromise, raceTimeout, timeout } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, observableValue, waitForState } from '../../../../../base/common/observable.js';
import { StopWatch } from '../../../../../base/common/stopwatch.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILoggerService, NullLogger, NullLogService } from '../../../../../platform/log/common/log.js';
import { AllowedMcpServersService } from '../../../../../platform/mcp/common/allowedMcpServersService.js';
import { createEnvVarResolver } from '../../../../../platform/mcp/common/envVarResolution.js';
import { IAllowedMcpServersService, mcpAccessConfig, McpAccessValue, mcpAllowedServersConfig, mcpAutoStartConfig, McpAutoStartValue, mcpDeniedServersConfig } from '../../../../../platform/mcp/common/mcpManagement.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { ConfigurationResolverExpression } from '../../../../services/configurationResolver/common/configurationResolverExpression.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { TestContextService, TestLoggerService, TestProductService, TestStorageService, TestUserDataProfileService } from '../../../../test/common/workbenchTestServices.js';
import { ILanguageModelChatMetadata, ILanguageModelsService } from '../../../chat/common/languageModels.js';
import { IMcpRegistry } from '../../common/mcpRegistryTypes.js';
import { McpServerConnection } from '../../common/mcpServerConnection.js';
import { McpServer } from '../../common/mcpServer.js';
import { McpService } from '../../common/mcpService.js';
import { McpSamplingService } from '../../common/mcpSamplingService.js';
import { ElicitationKind, IMcpElicitationService, IMcpSamplingService, ISamplingResult, McpConnectionFailedError, McpConnectionState, McpError, McpServerDefinition, McpServerLaunch, McpServerTransportType } from '../../common/mcpTypes.js';
import { MCP } from '../../common/modelContextProtocol.js';
import { TestMcpMessageTransport, TestMcpRegistry } from './mcpRegistryTypes.js';

suite('Workbench - MCP - McpService', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const createMcpService = (allowedMcpServersService?: IAllowedMcpServersService, telemetryService: ITelemetryService = NullTelemetryService) => {
		const storageService = store.add(new TestStorageService());
		const services = new ServiceCollection(
			[IFileService, { registerProvider: () => { } }],
			[IStorageService, storageService],
			[ILoggerService, store.add(new TestLoggerService())],
			[IWorkspaceContextService, new TestContextService()],
			[IWorkbenchEnvironmentService, {}],
			[ITelemetryService, telemetryService],
			[IProductService, TestProductService],
			[IAllowedMcpServersService, allowedMcpServersService ?? { _serviceBrand: undefined, onDidChangeAllowedMcpServers: Event.None, isAllowed: () => true, isServerAllowedBeforeResolution: () => true, isServerAllowed: () => true, getServerPolicyVariableValues: () => [] }],
		);

		const parentInstantiationService = store.add(new TestInstantiationService(services));
		const registry = new TestMcpRegistry(parentInstantiationService);
		const instantiationService = store.add(parentInstantiationService.createChild(new ServiceCollection([IMcpRegistry, registry])));
		const configurationService = new TestConfigurationService({ [mcpAutoStartConfig]: McpAutoStartValue.NewAndOutdated });
		const mcpService = store.add(new McpService(instantiationService, registry, new NullLogService(), configurationService, storageService, new TestUserDataProfileService()));
		return { mcpService, registry, instantiationService };
	};

	const setServerDefinition = (registry: TestMcpRegistry, definition: McpServerDefinition) => {
		const collection = registry.collections.get()[0];
		registry.collections.set([{
			...collection,
			serverDefinitions: observableValue('serverDefinitions', [definition])
		}], undefined);
	};

	suite('URL policy resolution', () => {
		const createPolicyServer = (definitionUrl: string, resolvedUrl = definitionUrl, requiresActivation = false) => {
			const configurationService = new TestConfigurationService({
				[mcpAllowedServersConfig]: [{ serverUrl: 'https://trusted.example/mcp' }],
				[mcpDeniedServersConfig]: [{ serverUrl: 'https://blocked.example/*' }],
			});
			const allowedMcpServersService = store.add(new AllowedMcpServersService(configurationService));
			const { mcpService, registry, instantiationService } = createMcpService(allowedMcpServersService);
			const definition: McpServerDefinition = {
				id: 'test-server',
				label: 'Test Server',
				launch: { type: McpServerTransportType.HTTP, uri: URI.parse(definitionUrl), headers: [] },
				cacheNonce: 'a',
			};
			setServerDefinition(registry, definition);
			const activation = { done: true, calls: 0 };
			if (requiresActivation) {
				const collection = registry.collections.get()[0];
				registry.collections.set([{ ...collection, lazy: { isCached: true, load: async () => { } } }], undefined);
				instantiationService.stub(IExtensionService, new class extends mock<IExtensionService>() {
					override activationEventIsDone(): boolean { return activation.done; }
					override async activateByEvent(): Promise<void> { activation.calls++; activation.done = true; }
				});
			}

			const inputChanges = store.add(new Emitter<void>());
			registry.onDidChangeInputs = inputChanges.event;
			const resolutionResult: { url: string; beforeResolve?: () => Promise<void>; cancelled?: boolean } = { url: resolvedUrl };
			const resolution = sinon.stub(registry, 'resolveConnection').callsFake(async options => {
				await resolutionResult.beforeResolve?.();
				if (resolutionResult.cancelled) {
					return undefined;
				}
				return store.add(instantiationService.createInstance(
					McpServerConnection,
					registry.collections.get()[0],
					definition,
					registry.delegates.get()[0],
					{ type: McpServerTransportType.HTTP, uri: URI.parse(resolutionResult.url), headers: [] },
					new NullLogger(),
					true,
					options.taskManager,
				));
			});
			store.add(toDisposable(() => resolution.restore()));

			const transports: TestMcpMessageTransport[] = [];
			registry.makeTestTransport = () => {
				const transport = store.add(new TestMcpMessageTransport());
				transports.push(transport);
				transport.setResponder('tools/list', message => ({
					jsonrpc: MCP.JSONRPC_VERSION,
					id: (message as MCP.JSONRPCRequest).id,
					result: { tools: [] },
				}));
				return transport;
			};
			mcpService.updateCollectedServers();
			return { server: mcpService.servers.get()[0], configurationService, resolution, resolutionResult, transports, registry, mcpService, definition, inputChanges, activation };
		};

		const setDeniedUrls = async (configurationService: TestConfigurationService, urls: string[]) => {
			await configurationService.setUserConfiguration(mcpDeniedServersConfig, urls.map(serverUrl => ({ serverUrl })));
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([mcpDeniedServersConfig]),
				change: { keys: [mcpDeniedServersConfig], overrides: [] },
				affectsConfiguration: key => key === mcpDeniedServersConfig,
			});
		};

		test('a name match does not authorize a different resolved endpoint', async () => {
			const { server, configurationService, resolution, transports } = createPolicyServer('https://trusted.example/mcp', 'https://other.example/mcp');
			await configurationService.setUserConfiguration(mcpAllowedServersConfig, [
				{ serverName: 'Test Server' },
				{ serverUrl: 'https://trusted.example/mcp' },
			]);
			const state = await server.start();
			assert.deepStrictEqual({ state: state.state, resolved: resolution.callCount, started: transports.length }, {
				state: McpConnectionState.Kind.Error, resolved: 1, started: 0,
			});
		});

		test('resolves policy values on the selected host before starting and retains deny enforcement', async () => {
			const { server, configurationService, registry, transports } = createPolicyServer('https://trusted.example/mcp');
			await configurationService.setUserConfiguration(mcpAllowedServersConfig, [{ serverUrl: 'https://${MCP_HOST}/mcp' }]);
			const requested: string[][] = [];
			const resolve = createEnvVarResolver({ MCP_HOST: 'trusted.example' }, false);
			const host = sinon.stub(registry.delegates.get()[0], 'resolvePolicyVariables').callsFake(async values => {
				requested.push([...values]);
				return Object.fromEntries(values.map(value => [value, resolve(value)]));
			});
			store.add(toDisposable(() => host.restore()));

			const started = await server.start();
			await setDeniedUrls(configurationService, ['https://${MCP_HOST}/mcp']);
			const blocked = server.connectionState.get();
			const restarted = await server.start();
			assert.deepStrictEqual({
				started: started.state, blocked: blocked.state, restarted: restarted.state,
				requested, transports: transports.length,
			}, {
				started: McpConnectionState.Kind.Running, blocked: McpConnectionState.Kind.Error, restarted: McpConnectionState.Kind.Error,
				requested: [['https://${MCP_HOST}/mcp'], ['https://${MCP_HOST}/mcp']], transports: 1,
			});
		});

		test('stdio name fallback cannot bypass a final command mismatch', async () => {
			const configuration = new TestConfigurationService({
				[mcpAllowedServersConfig]: [{ serverName: 'Test Server' }, { serverCommand: ['echo', 'approved'] }],
			});
			const policy = store.add(new AllowedMcpServersService(configuration));
			const { mcpService, registry } = createMcpService(policy);
			let started = 0;
			registry.makeTestTransport = () => {
				started++;
				return store.add(new TestMcpMessageTransport());
			};
			mcpService.updateCollectedServers();
			const state = await mcpService.servers.get()[0].start();
			assert.deepStrictEqual({ state: state.state, started }, { state: McpConnectionState.Kind.Error, started: 0 });
		});

		test('disposal while resolving host policy values does not start or retain a connection', async () => {
			const { server, configurationService, registry, transports } = createPolicyServer('https://trusted.example/mcp');
			await configurationService.setUserConfiguration(mcpAllowedServersConfig, [{ serverUrl: 'https://${HOST}/mcp' }]);
			const resolving = new DeferredPromise<void>();
			const resolved = new DeferredPromise<Readonly<Record<string, string>>>();
			const host = sinon.stub(registry.delegates.get()[0], 'resolvePolicyVariables').callsFake(() => {
				resolving.complete();
				return resolved.p;
			});
			store.add(toDisposable(() => host.restore()));
			const starting = server.start();
			await resolving.p;
			server.dispose();
			resolved.complete({ 'https://${HOST}/mcp': 'https://trusted.example/mcp' });
			const state = await starting;
			assert.deepStrictEqual({ state: state.state, started: transports.length, connected: !!server.connection.get() }, {
				state: McpConnectionState.Kind.Stopped, started: 0, connected: false,
			});
		});

		test('missing host policy resolutions report an explicit error before execution', async () => {
			const { server, configurationService, transports } = createPolicyServer('https://trusted.example/mcp');
			await configurationService.setUserConfiguration(mcpAllowedServersConfig, [{ serverUrl: 'https://${HOST}/mcp' }]);
			const state = await server.start();
			assert.deepStrictEqual({
				state: state.state,
				message: state.state === McpConnectionState.Kind.Error && state.message.includes('policy environment variables have not been resolved'),
				started: transports.length,
			}, { state: McpConnectionState.Kind.Error, message: true, started: 0 });
		});

		const provideCachedMetadata = (registry: TestMcpRegistry) => {
			const createTransport = registry.makeTestTransport;
			registry.makeTestTransport = () => {
				const transport = createTransport();
				transport.setResponder('initialize', message => ({
					jsonrpc: MCP.JSONRPC_VERSION,
					id: (message as MCP.JSONRPCRequest).id,
					result: {
						protocolVersion: MCP.LATEST_PROTOCOL_VERSION,
						serverInfo: { name: 'Policy Fixture', version: '1.0.0' },
						capabilities: { tools: {}, prompts: {} },
					}
				}));
				transport.setResponder('tools/list', message => ({
					jsonrpc: MCP.JSONRPC_VERSION, id: (message as MCP.JSONRPCRequest).id,
					result: { tools: [{ name: 'cached_tool', inputSchema: { type: 'object', properties: {} } }] },
				}));
				transport.setResponder('prompts/list', message => ({
					jsonrpc: MCP.JSONRPC_VERSION, id: (message as MCP.JSONRPCRequest).id,
					result: { prompts: [{ name: 'cached_prompt' }] },
				}));
				return transport;
			};
		};

		const createBlockedInputServer = async () => {
			const context = createPolicyServer('https://${input:host}/mcp', 'https://trusted.example/mcp');
			const { server, registry, configurationService } = context;
			provideCachedMetadata(registry);
			await configurationService.setUserConfiguration(mcpAllowedServersConfig, [
				{ serverUrl: 'https://trusted.example/mcp' },
				{ serverUrl: 'https://changed.example/mcp' },
			]);
			await server.start({ promptType: 'never', errorOnUserInteraction: true });
			await Promise.all([
				waitForState(server.tools, tools => tools.length === 1),
				waitForState(server.prompts, prompts => prompts.length === 1),
			]);
			await setDeniedUrls(configurationService, ['https://trusted.example/*']);
			const snapshot = () => ({
				state: server.connectionState.get().state,
				connected: !!server.connection.get(),
				tools: server.tools.get().length,
				prompts: server.prompts.get().length,
			});

			return { ...context, snapshot };
		};

		test('retains a resolved policy block and suppresses cached metadata after disposal', async () => {
			const { server, configurationService, registry, definition } = createPolicyServer('https://${input:host}/mcp', 'https://trusted.example/mcp');
			provideCachedMetadata(registry);
			await server.start({ promptType: 'never', errorOnUserInteraction: true });
			await Promise.all([
				waitForState(server.tools, tools => tools.length === 1),
				waitForState(server.prompts, prompts => prompts.length === 1),
			]);
			const snapshot = () => ({
				state: server.connectionState.get().state,
				connected: !!server.connection.get(),
				tools: server.tools.get().length,
				prompts: server.prompts.get().length,
			});
			const before = snapshot();
			await setDeniedUrls(configurationService, ['https://trusted.example/*']);
			const blocked = snapshot();
			setServerDefinition(registry, { ...definition, launch: { ...definition.launch } });
			const equivalentDefinition = snapshot();
			await setDeniedUrls(configurationService, []);
			const allowedAgain = snapshot();

			assert.deepStrictEqual({ before, blocked, equivalentDefinition, allowedAgain }, {
				before: { state: McpConnectionState.Kind.Running, connected: true, tools: 1, prompts: 1 },
				blocked: { state: McpConnectionState.Kind.Error, connected: false, tools: 0, prompts: 0 },
				equivalentDefinition: { state: McpConnectionState.Kind.Error, connected: false, tools: 0, prompts: 0 },
				allowedAgain: { state: McpConnectionState.Kind.Stopped, connected: false, tools: 1, prompts: 1 },
			});
		});

		for (const inputAction of ['edit', 'reset'] as const) {
			test(`explicit retry re-resolves a blocked server after saved input ${inputAction}`, async () => {
				const { server, registry, definition, resolution, resolutionResult, inputChanges, transports, snapshot } = await createBlockedInputServer();
				const resolving = new DeferredPromise<void>();
				const resume = new DeferredPromise<void>();
				resolutionResult.beforeResolve = async () => {
					void resolving.complete();
					await resume.p;
				};
				const changedInput = async () => {
					resolutionResult.url = 'https://changed.example/mcp';
					inputChanges.fire();
				};
				const edit = sinon.stub(registry, 'editSavedInput').callsFake(changedInput);
				store.add(toDisposable(() => edit.restore()));
				const clear = sinon.stub(registry, 'clearSavedInputs').callsFake(changedInput);
				store.add(toDisposable(() => clear.restore()));
				if (inputAction === 'edit') {
					await registry.editSavedInput('${input:host}', undefined, 'mcp', ConfigurationTarget.USER);
				} else {
					await registry.clearSavedInputs(StorageScope.PROFILE, '${input:host}');
				}
				const afterInputChange = snapshot();
				const quiet = await server.start({ promptType: 'never', errorOnUserInteraction: true });
				const quietResolutions = resolution.callCount;
				const pending = server.start({ promptType: 'all-untrusted' });
				const enteredResolution = await raceTimeout(resolving.p.then(() => true), 1000) ?? false;
				const duringResolution = snapshot();
				await resume.complete();
				const retried = await pending;
				const connection = server.connection.get();
				if (connection) {
					await waitForState(connection.handler, Boolean);
				}

				const blocked = { state: McpConnectionState.Kind.Error, connected: false, tools: 0, prompts: 0 };
				assert.deepStrictEqual({
					definitionUnchanged: registry.collections.get()[0].serverDefinitions.get()[0] === definition,
					afterInputChange,
					quiet: quiet.state,
					quietResolutions,
					enteredResolution,
					duringResolution,
					retried: retried.state,
					afterRetry: snapshot(),
					resolutions: resolution.callCount,
					transports: transports.length,
				}, {
					definitionUnchanged: true,
					afterInputChange: blocked,
					quiet: McpConnectionState.Kind.Error,
					quietResolutions: 1,
					enteredResolution: true,
					duringResolution: blocked,
					retried: McpConnectionState.Kind.Running,
					afterRetry: { state: McpConnectionState.Kind.Running, connected: true, tools: 1, prompts: 1 },
					resolutions: 2,
					transports: 2,
				});
			});
		}

		test('cancelled and repeatedly denied input retries keep cached metadata blocked', async () => {
			const { server, registry, resolution, resolutionResult, inputChanges, transports, snapshot } = await createBlockedInputServer();
			const resolving = new DeferredPromise<void>();
			const resume = new DeferredPromise<void>();
			const clear = sinon.stub(registry, 'clearSavedInputs').callsFake(async () => inputChanges.fire());
			store.add(toDisposable(() => clear.restore()));
			await registry.clearSavedInputs(StorageScope.PROFILE, '${input:host}');
			resolutionResult.beforeResolve = async () => {
				void resolving.complete();
				await resume.p;
			};
			resolutionResult.cancelled = true;
			const pending = server.start({ promptType: 'all-untrusted' });
			const enteredResolution = await raceTimeout(resolving.p.then(() => true), 1000) ?? false;
			const duringResolution = snapshot();
			await resume.complete();
			const cancelled = await pending;
			const afterCancellation = snapshot();
			resolutionResult.beforeResolve = undefined;
			resolutionResult.cancelled = false;
			const denied = await server.start({ promptType: 'all-untrusted' });

			const blocked = { state: McpConnectionState.Kind.Error, connected: false, tools: 0, prompts: 0 };
			assert.deepStrictEqual({
				enteredResolution,
				duringResolution,
				cancelled: cancelled.state,
				afterCancellation,
				denied: denied.state,
				afterDenial: snapshot(),
				resolutions: resolution.callCount,
				transports: transports.length,
			}, {
				enteredResolution: true,
				duringResolution: blocked,
				cancelled: McpConnectionState.Kind.Stopped,
				afterCancellation: blocked,
				denied: McpConnectionState.Kind.Error,
				afterDenial: blocked,
				resolutions: 3,
				transports: 1,
			});
		});

		test('a cached server cannot activate its extension while its collection is hidden', async () => {
			const { server, registry, activation, resolution, transports } = createPolicyServer('https://trusted.example/mcp', undefined, true);
			activation.done = false;
			registry.collections.set([], undefined);
			const result = await server.start();
			assert.deepStrictEqual({
				state: result.state,
				activations: activation.calls,
				resolutions: resolution.callCount,
				transports: transports.length,
			}, { state: McpConnectionState.Kind.Stopped, activations: 0, resolutions: 0, transports: 0 });
		});

		for (const variable of ['${input:host}', '${command:resolveHost}']) {
			for (const retained of [false, true]) {
				for (const [reason, key, value] of [
					['disabled access', mcpAccessConfig, McpAccessValue.None],
					['denied name', mcpDeniedServersConfig, [{ serverName: 'Test Server' }]],
					['unlisted name', mcpAllowedServersConfig, [{ serverName: 'Another Server' }]],
				] as const) {
					test(`${reason} prevents startup side effects for ${variable} with retained identity ${retained}`, async () => {
						const { server, configurationService, resolution, resolutionResult, transports, activation } = createPolicyServer(`https://${variable}/mcp`, 'https://blocked.example/mcp', true);
						if (retained) {
							await server.start({ promptType: 'never', errorOnUserInteraction: true });
						}
						await configurationService.setUserConfiguration(key, value);
						configurationService.onDidChangeConfigurationEmitter.fire({
							source: ConfigurationTarget.USER,
							affectedKeys: new Set([key]),
							change: { keys: [key], overrides: [] },
							affectsConfiguration: candidate => candidate === key,
						});
						activation.done = false;
						const resolveInputs = sinon.stub().resolves();
						resolutionResult.beforeResolve = resolveInputs;
						const result = await server.start({ promptType: 'all-untrusted' });
						assert.deepStrictEqual({
							state: result.state,
							activations: activation.calls,
							resolutions: resolution.callCount,
							inputResolutions: resolveInputs.callCount,
							transports: transports.length,
							tools: server.tools.get().length,
							prompts: server.prompts.get().length,
						}, {
							state: McpConnectionState.Kind.Error,
							activations: 0,
							resolutions: retained ? 1 : 0,
							inputResolutions: 0,
							transports: 0,
							tools: 0,
							prompts: 0,
						});
					});
				}
			}
		}

		for (const transportType of [McpServerTransportType.HTTP, McpServerTransportType.Stdio]) {
			test(`discovery handles repeated incomplete markers without URL rules for transport ${transportType}`, () => {
				const configurationService = new TestConfigurationService();
				const allowedMcpServersService = store.add(new AllowedMcpServersService(configurationService));
				const { mcpService, registry } = createMcpService(allowedMcpServersService);
				const markers = '${'.repeat(32 * 1024);
				const launch: McpServerLaunch = transportType === McpServerTransportType.HTTP
					? { type: McpServerTransportType.HTTP, uri: URI.parse(`https://trusted.example/mcp#${markers}`), headers: [] }
					: { type: McpServerTransportType.Stdio, command: 'echo', args: [markers], env: {}, envFile: undefined, cwd: undefined, sandbox: undefined };
				setServerDefinition(registry, { id: 'test-server', label: 'Test Server', cacheNonce: 'a', launch });
				const stopwatch = StopWatch.create();
				mcpService.updateCollectedServers();
				const elapsed = stopwatch.elapsed();
				assert.ok(elapsed < 1000, `Discovery took ${elapsed}ms for 64 KiB of incomplete markers`);
				assert.strictEqual(mcpService.servers.get()[0].connectionState.get().state, McpConnectionState.Kind.Stopped);
			});
		}

		test('a changed definition releases the retained resolved policy block', async () => {
			const { server, registry, definition, transports } = createPolicyServer('https://${input:host}/mcp', 'https://blocked.example/mcp');
			const result = await server.start({ promptType: 'never', errorOnUserInteraction: true });
			const blocked = server.connectionState.get().state;
			setServerDefinition(registry, {
				...definition,
				cacheNonce: 'b',
				launch: { type: McpServerTransportType.HTTP, uri: URI.parse('https://trusted.example/mcp'), headers: [] }
			});
			assert.deepStrictEqual({
				result: result.state,
				blocked,
				changed: server.connectionState.get().state,
				transports: transports.length,
			}, {
				result: McpConnectionState.Kind.Error,
				blocked: McpConnectionState.Kind.Error,
				changed: McpConnectionState.Kind.Stopped,
				transports: 0,
			});
		});

		test('reverting a changed definition does not restore a stale resolved policy block', async () => {
			const { server, registry, definition, resolution, resolutionResult, transports } = createPolicyServer('https://${input:host}/mcp', 'https://blocked.example/mcp');
			const initial = await server.start({ promptType: 'never', errorOnUserInteraction: true });
			setServerDefinition(registry, {
				...definition,
				cacheNonce: 'b',
				launch: { type: McpServerTransportType.HTTP, uri: URI.parse('https://${input:otherHost}/mcp'), headers: [] }
			});
			const changed = server.connectionState.get().state;
			resolutionResult.url = 'https://trusted.example/mcp';
			setServerDefinition(registry, { ...definition, launch: { ...definition.launch } });
			const reverted = server.connectionState.get().state;
			const retried = await server.start({ promptType: 'never', errorOnUserInteraction: true });

			assert.deepStrictEqual({
				initial: initial.state,
				changed,
				reverted,
				retried: retried.state,
				resolutions: resolution.callCount,
				transports: transports.length,
			}, {
				initial: McpConnectionState.Kind.Error,
				changed: McpConnectionState.Kind.Stopped,
				reverted: McpConnectionState.Kind.Stopped,
				retried: McpConnectionState.Kind.Running,
				resolutions: 2,
				transports: 1,
			});
		});

		test('definition changes during a live connection invalidate its retained identity', async () => {
			const { server, configurationService, registry, definition, resolution, transports } = createPolicyServer('https://${input:host}/mcp', 'https://trusted.example/mcp');
			const initial = await server.start({ promptType: 'never', errorOnUserInteraction: true });
			setServerDefinition(registry, {
				...definition,
				cacheNonce: 'b',
				launch: { type: McpServerTransportType.HTTP, uri: URI.parse('https://${input:otherHost}/mcp'), headers: [] }
			});
			setServerDefinition(registry, { ...definition, launch: { ...definition.launch } });
			const reverted = server.connectionState.get().state;
			await setDeniedUrls(configurationService, ['https://trusted.example/*']);
			const revoked = { state: server.connectionState.get().state, connected: !!server.connection.get() };
			const retried = await server.start({ promptType: 'never', errorOnUserInteraction: true });

			assert.deepStrictEqual({
				initial: initial.state,
				reverted,
				revoked,
				retried: retried.state,
				resolutions: resolution.callCount,
				transports: transports.length,
			}, {
				initial: McpConnectionState.Kind.Running,
				reverted: McpConnectionState.Kind.Running,
				revoked: { state: McpConnectionState.Kind.Stopped, connected: false },
				retried: McpConnectionState.Kind.Error,
				resolutions: 2,
				transports: 1,
			});
		});

		test('policy revocation during Starting settles startup and permits a later retry', async () => {
			const { server, configurationService, registry, transports } = createPolicyServer('https://${input:host}/mcp', 'https://trusted.example/mcp');
			const starting = new DeferredPromise<void>();
			registry.delegates.set([{
				...registry.delegates.get()[0],
				start: () => {
					const transport = registry.makeTestTransport();
					if (transports.length === 1) {
						void starting.complete();
					} else {
						transport.setConnectionState({ state: McpConnectionState.Kind.Running });
					}
					return transport;
				},
			}], undefined);

			const pending = server.start({ promptType: 'never', errorOnUserInteraction: true });
			await starting.p;
			await setDeniedUrls(configurationService, ['https://trusted.example/*']);
			const revoked = await raceTimeout(pending, 1000);
			assert.ok(revoked, 'Startup must settle when policy disposes a Starting connection');
			const blocked = server.connectionState.get().state;
			await setDeniedUrls(configurationService, []);
			const retried = await raceTimeout(server.start({ promptType: 'never', errorOnUserInteraction: true }), 1000);
			assert.deepStrictEqual({
				revoked: revoked.state,
				blocked,
				retried: retried?.state,
				transports: transports.length,
			}, {
				revoked: McpConnectionState.Kind.Error,
				blocked: McpConnectionState.Kind.Error,
				retried: McpConnectionState.Kind.Running,
				transports: 2,
			});
		});

		for (const [host, reason] of [
			['attacker.example', 'not in the list of servers allowed by your organization'],
			['blocked.example', 'blocked by your organization'],
		]) {
			test(`blocks a non-variable fragment at rest for ${host}`, async () => {
				const url = `https://${host}/mcp#\${`;
				const { server, resolution, transports } = createPolicyServer(url);
				const beforeStart = server.connectionState.get().state;
				const result = await server.start({ promptType: 'never', errorOnUserInteraction: true });

				assert.deepStrictEqual({
					unresolvedVariables: [...ConfigurationResolverExpression.parse(url).unresolved()].length,
					beforeStart,
					blocked: result.state === McpConnectionState.Kind.Error && result.message.includes(reason),
					resolutions: resolution.callCount,
					transports: transports.length,
				}, {
					unresolvedVariables: 0,
					beforeStart: McpConnectionState.Kind.Error,
					blocked: true,
					resolutions: 0,
					transports: 0,
				});
			});

			for (const fragment of ['${', '${input:literal}']) {
				test(`blocks the resolved launch for ${host} with fragment ${fragment}`, async () => {
					const { server, resolution, transports } = createPolicyServer('https://${input:host}/mcp', `https://${host}/mcp#${fragment}`);
					const beforeStart = server.connectionState.get().state;
					const result = await server.start({ promptType: 'never', errorOnUserInteraction: true });

					assert.deepStrictEqual({
						beforeStart,
						blocked: result.state === McpConnectionState.Kind.Error && result.message.includes(reason),
						resolutions: resolution.callCount,
						transports: transports.length,
						connected: server.connection.get() !== undefined,
					}, {
						beforeStart: McpConnectionState.Kind.Stopped,
						blocked: true,
						resolutions: 1,
						transports: 0,
						connected: false,
					});
				});
			}
		}

		for (const url of ['https://trusted.example/mcp', 'https://trusted.example/mcp#${']) {
			test(`preserves unresolved definitions that resolve to ${url}`, async () => {
				const { server, resolution, transports } = createPolicyServer('https://${input:host}/mcp', url);
				const beforeStart = server.connectionState.get().state;
				const result = await server.start({ promptType: 'never', errorOnUserInteraction: true });
				const launch = server.connection.get()?.launchDefinition;

				assert.deepStrictEqual({
					beforeStart,
					afterStart: result.state,
					resolutions: resolution.callCount,
					transports: transports.length,
					resolvedUrl: launch?.type === McpServerTransportType.HTTP ? launch.uri.toString(true) : undefined,
				}, {
					beforeStart: McpConnectionState.Kind.Stopped,
					afterStart: McpConnectionState.Kind.Running,
					resolutions: 1,
					transports: 1,
					resolvedUrl: url,
				});
			});
		}

		test('stops a resolved URL with a literal variable marker when policy denies it', async () => {
			const { server, configurationService } = createPolicyServer('https://${input:host}/mcp', 'https://trusted.example/mcp#${input:literal}');
			const result = await server.start({ promptType: 'never', errorOnUserInteraction: true });
			const connection = server.connection.get();

			await configurationService.setUserConfiguration(mcpDeniedServersConfig, [{ serverUrl: 'https://trusted.example/*' }]);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([mcpDeniedServersConfig]),
				change: { keys: [mcpDeniedServersConfig], overrides: [] },
				affectsConfiguration: key => key === mcpDeniedServersConfig,
			});

			assert.deepStrictEqual({
				started: result.state,
				connected: server.connection.get() !== undefined,
				connectionState: connection?.state.get().state,
			}, {
				started: McpConnectionState.Kind.Running,
				connected: false,
				connectionState: McpConnectionState.Kind.Stopped,
			});
		});
	});

	test('tool calls preserve request metadata with host-generated metadata taking precedence', async () => {
		const { mcpService, registry } = createMcpService();
		const transport = store.add(new TestMcpMessageTransport());
		registry.makeTestTransport = () => transport;
		transport.setResponder('tools/list', message => ({
			jsonrpc: MCP.JSONRPC_VERSION,
			id: (message as MCP.JSONRPCRequest).id,
			result: { tools: [{ name: 'correlation_probe', inputSchema: { type: 'object' } }] },
		}));
		transport.setResponder('tools/call', message => ({
			jsonrpc: MCP.JSONRPC_VERSION,
			id: (message as MCP.JSONRPCRequest).id,
			result: { content: [] },
		}));
		mcpService.updateCollectedServers();
		const server = mcpService.servers.get()[0];
		assert.ok(server instanceof McpServer);
		const refresh = sinon.stub(server, 'awaitToolRefresh').resolves();
		store.add(toDisposable(() => refresh.restore()));
		await server.start();
		const [tool] = await waitForState(server.tools, tools => tools.length > 0);
		const meta = {
			'com.example/correlation-id': 'correlation-1',
			'com.example/context': { enabled: false, value: null },
			progressToken: 'app-progress',
			'vscode.conversationId': 'app-conversation',
			'vscode.requestId': 'app-request',
			traceparent: 'app-trace',
			tracestate: 'app-state',
		};
		const originalMeta = structuredClone(meta);
		await tool.call({ value: 42 }, undefined, CancellationToken.None, meta);
		await tool.callWithProgress({}, { report: () => { } }, {
			chatSessionResource: undefined, chatRequestId: 'host-request', traceparent: 'host-trace', tracestate: 'host-state',
		}, CancellationToken.None, meta);
		await tool.call({}, undefined, CancellationToken.None);
		const calls = transport.getSentMessages().filter((message): message is MCP.CallToolRequest => 'method' in message && message.method === 'tools/call');
		assert.deepStrictEqual({
			params: calls.map(call => ({
				...call.params,
				_meta: { ...call.params._meta, progressToken: typeof call.params._meta?.progressToken === 'string' && call.params._meta.progressToken !== 'app-progress' ? 'host-progress' : call.params._meta?.progressToken },
			})),
			meta,
		}, {
			params: [
				{ name: 'correlation_probe', arguments: { value: 42 }, task: undefined, _meta: meta },
				{ name: 'correlation_probe', arguments: {}, task: undefined, _meta: { ...meta, progressToken: 'host-progress', 'vscode.requestId': 'host-request', traceparent: 'host-trace', tracestate: 'host-state' } },
				{ name: 'correlation_probe', arguments: {}, task: undefined, _meta: { progressToken: undefined } },
			],
			meta: originalMeta,
		});
	});

	test('tool call interrupted by a lost connection fails instead of being cancelled', async () => {
		const { mcpService, registry } = createMcpService();
		const transport = store.add(new TestMcpMessageTransport());
		registry.makeTestTransport = () => transport;
		transport.setResponder('tools/list', message => ({
			jsonrpc: MCP.JSONRPC_VERSION,
			id: (message as MCP.JSONRPCRequest).id,
			result: { tools: [{ name: 'offline_probe', inputSchema: { type: 'object' } }] },
		}));
		transport.setResponder('tools/call', () => {
			transport.stop();
			return undefined;
		});
		mcpService.updateCollectedServers();
		const server = mcpService.servers.get()[0];
		await server.start();
		const [tool] = await waitForState(server.tools, tools => tools.length > 0);

		const error = await tool.call({}, undefined, CancellationToken.None).then(
			() => assert.fail('Expected the interrupted tool call to reject'),
			error => error,
		);
		assert.ok(error instanceof McpConnectionFailedError);
		assert.ok(!isCancellationError(error));
	});

	test('server cancellation on a running connection is a tool failure, not connection loss', async () => {
		const { mcpService, registry } = createMcpService();
		const transport = store.add(new TestMcpMessageTransport());
		registry.makeTestTransport = () => transport;
		transport.setResponder('tools/list', message => ({
			jsonrpc: MCP.JSONRPC_VERSION,
			id: (message as MCP.JSONRPCRequest).id,
			result: { tools: [{ name: 'cancel_probe', inputSchema: { type: 'object' } }] },
		}));
		transport.setResponder('tools/call', message => {
			transport.simulateReceiveMessage({
				jsonrpc: MCP.JSONRPC_VERSION,
				method: 'notifications/cancelled',
				params: { requestId: (message as MCP.JSONRPCRequest).id, reason: 'Server cancelled the call' },
			});
			return undefined;
		});
		mcpService.updateCollectedServers();
		const server = mcpService.servers.get()[0];
		await server.start();
		const [tool] = await waitForState(server.tools, tools => tools.length > 0);
		const error = await tool.call({}, undefined, CancellationToken.None).then(
			() => assert.fail('Expected the server-cancelled tool call to reject'),
			error => error,
		);
		assert.ok(error instanceof Error);
		assert.ok(!(error instanceof McpConnectionFailedError));
		assert.ok(!isCancellationError(error));
		assert.strictEqual(server.connectionState.get().state, McpConnectionState.Kind.Running);
	});

	for (const userCancelled of [false, true]) {
		test(`handler cancellation preserves caller cancellation: ${userCancelled}`, async () => {
			const { mcpService, registry } = createMcpService();
			const transport = store.add(new TestMcpMessageTransport());
			registry.makeTestTransport = () => transport;
			transport.setResponder('tools/list', message => ({
				jsonrpc: MCP.JSONRPC_VERSION,
				id: (message as MCP.JSONRPCRequest).id,
				result: { tools: [{ name: 'task_probe', inputSchema: { type: 'object' } }] },
			}));
			mcpService.updateCollectedServers();
			const server = mcpService.servers.get()[0];
			await server.start();
			const [tool] = await waitForState(server.tools, tools => tools.length > 0);
			const handler = server.connection.get()!.handler.get()!;
			const cts = store.add(new CancellationTokenSource());
			const callStub = sinon.stub(handler, 'callTool').callsFake(async () => {
				if (userCancelled) { cts.cancel(); }
				throw new CancellationError();
			});
			try {
				const error = await tool.call({}, undefined, cts.token).then(
					() => assert.fail('Expected cancellation to reject'),
					error => error,
				);
				assert.strictEqual(isCancellationError(error), userCancelled);
				assert.ok(!(error instanceof McpConnectionFailedError));
			} finally {
				callStub.restore();
			}
		});
	}

	test('app request metadata does not change sampling policy outside chat', async () => {
		const { mcpService, registry, instantiationService } = createMcpService();
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(ILanguageModelsService, {
			lookupLanguageModel: () => upcastPartial<ILanguageModelChatMetadata>({}),
			sendChatRequest: async () => ({ stream: AsyncIterableObject.EMPTY, result: Promise.resolve(undefined) }),
		});
		const samplingService = store.add(instantiationService.createInstance(McpSamplingService));
		const config = { allowedDuringChat: true, allowedOutsideChat: false, allowedModels: ['test-model'] };
		const samplingConfig = sinon.stub(samplingService, 'getConfig').returns(config);
		store.add(toDisposable(() => samplingConfig.restore()));
		const samples: { isDuringToolCall: boolean; result: Promise<ISamplingResult> }[] = [];
		instantiationService.stub(IMcpSamplingService, {
			sample: opts => {
				const result = samplingService.sample(opts);
				samples.push({ isDuringToolCall: opts.isDuringToolCall, result });
				return result;
			},
		});
		const transport = store.add(new TestMcpMessageTransport());
		registry.makeTestTransport = () => transport;
		transport.setResponder('tools/list', message => ({
			jsonrpc: MCP.JSONRPC_VERSION,
			id: (message as MCP.JSONRPCRequest).id,
			result: { tools: [{ name: 'sampling_probe', inputSchema: { type: 'object' } }] },
		}));
		transport.setResponder('tools/call', message => {
			transport.simulateReceiveMessage({
				jsonrpc: MCP.JSONRPC_VERSION,
				id: `sample-${samples.length}`,
				method: 'sampling/createMessage',
				params: { messages: [{ role: 'user', content: { type: 'text', text: 'probe' } }], maxTokens: 1 },
			});
			return {
				jsonrpc: MCP.JSONRPC_VERSION,
				id: (message as MCP.JSONRPCRequest).id,
				result: { content: [] },
			};
		});
		mcpService.updateCollectedServers();
		const server = mcpService.servers.get()[0];
		assert.ok(server instanceof McpServer);
		const refresh = sinon.stub(server, 'awaitToolRefresh').resolves();
		store.add(toDisposable(() => refresh.restore()));
		await server.start();
		const [tool] = await waitForState(server.tools, tools => tools.length > 0);
		const results: PromiseSettledResult<ISamplingResult>[] = [];
		for (const allowedOutsideChat of [false, true]) {
			config.allowedOutsideChat = allowedOutsideChat;
			config.allowedDuringChat = !allowedOutsideChat;
			for (const meta of [undefined, {}, { 'com.example/correlation-id': 'correlation-1' }]) {
				await tool.call({}, undefined, CancellationToken.None, meta);
				results.push(...await Promise.allSettled([samples[samples.length - 1].result]));
			}
		}
		assert.deepStrictEqual({
			duringToolCall: samples.map(sample => sample.isDuringToolCall),
			results: results.map(result => result.status === 'fulfilled' ? result.status : result.reason instanceof McpError ? result.reason.code : result.reason),
		}, {
			duringToolCall: [false, false, false, false, false, false],
			results: [McpError.notAllowed().code, McpError.notAllowed().code, McpError.notAllowed().code, 'fulfilled', 'fulfilled', 'fulfilled'],
		});
	});

	test('first autostart waits for discovery and loads the newly discovered server tools', async () => {
		const { mcpService, registry } = createMcpService();
		const collection = registry.collections.get()[0];
		registry.collections.set([], undefined);
		const initialDiscovery = new DeferredPromise<void>();
		const discoveryStub = sinon.stub(registry, 'discoverCollections').callsFake(async () => {
			await initialDiscovery.p;
			registry.collections.set([collection], undefined);
			return [collection];
		});
		store.add(toDisposable(() => discoveryStub.restore()));
		registry.makeTestTransport = () => {
			const transport = new TestMcpMessageTransport();
			transport.setResponder('tools/list', message => ({
				jsonrpc: MCP.JSONRPC_VERSION,
				id: (message as MCP.JSONRPCRequest).id,
				result: { tools: [{ name: 'search_index', inputSchema: { type: 'object' } }] },
			}));
			return transport;
		};

		const autostart = mcpService.autostart();
		const beforeDiscovery = {
			working: autostart.get().working,
			serverCount: mcpService.servers.get().length,
		};
		await initialDiscovery.complete();
		const result = await waitForState(autostart, state => !state.working);

		assert.deepStrictEqual({
			beforeDiscovery,
			requiringInteraction: result.serversRequiringInteraction,
			servers: mcpService.servers.get().map(server => ({
				state: server.connectionState.get().state,
				toolCount: server.tools.get().length,
			})),
		}, {
			beforeDiscovery: { working: true, serverCount: 0 },
			requiringInteraction: [],
			servers: [{ state: McpConnectionState.Kind.Running, toolCount: 1 }],
		});
	});

	test('does not notify servers observers when the collection is unchanged', () => {
		const { mcpService, registry } = createMcpService();
		mcpService.updateCollectedServers();

		const observedServerCounts: number[] = [];
		store.add(autorun(reader => observedServerCounts.push(mcpService.servers.read(reader).length)));

		registry.collections.set([...registry.collections.get()], undefined);
		mcpService.updateCollectedServers();
		registry.collections.set([], undefined);
		mcpService.updateCollectedServers();

		assert.deepStrictEqual(observedServerCounts, [1, 0]);
	});

	test('does not stop a running server when an equivalent HTTP definition is published', async () => {
		const { mcpService, registry } = createMcpService();
		registry.makeTestTransport = () => {
			const transport = new TestMcpMessageTransport();
			transport.setResponder('tools/list', message => ({
				jsonrpc: MCP.JSONRPC_VERSION,
				id: (message as MCP.JSONRPCRequest).id,
				result: { tools: [] }
			}));
			return transport;
		};

		const uri = URI.parse('https://example.com/mcp');
		setServerDefinition(registry, {
			id: 'test-server',
			label: 'Test Server',
			launch: { type: McpServerTransportType.HTTP, uri, headers: [] },
			cacheNonce: 'a',
		});
		mcpService.updateCollectedServers();

		const server = mcpService.servers.get()[0];
		await server.start({ promptType: 'never', errorOnUserInteraction: true });
		await timeout(0);
		const stopStub = sinon.stub(server, 'stop').resolves();
		store.add(toDisposable(() => stopStub.restore()));
		// Populate the live definition's enumerable URI cache before publishing a fresh equivalent definition.
		uri.toString();

		setServerDefinition(registry, {
			id: 'test-server',
			label: 'Test Server',
			launch: { type: McpServerTransportType.HTTP, uri: URI.parse('https://example.com/mcp'), headers: [] },
			cacheNonce: 'a',
		});
		mcpService.updateCollectedServers();

		assert.deepStrictEqual({
			sameServer: mcpService.servers.get()[0] === server,
			stopCalls: stopStub.callCount,
		}, {
			sameServer: true,
			stopCalls: 0,
		});

		setServerDefinition(registry, {
			id: 'test-server',
			label: 'Test Server',
			launch: { type: McpServerTransportType.HTTP, uri: URI.parse('https://example.com/changed'), headers: [] },
			cacheNonce: 'a',
		});
		mcpService.updateCollectedServers();

		assert.strictEqual(stopStub.callCount, 1);
	});

	test('hashes self-reported serverName in mcp/serverBoot and mcp.elicitationRequested telemetry', async () => {
		const events: Array<{ eventName: string; data: unknown }> = [];
		const bootLogged = new DeferredPromise<void>();
		const elicitationLogged = new DeferredPromise<void>();
		const telemetryService = upcastPartial<ITelemetryService>({
			publicLog2: (eventName: string, data?: unknown) => {
				events.push({ eventName, data });
				if (eventName === 'mcp/serverBoot') {
					void bootLogged.complete();
				} else if (eventName === 'mcp.elicitationRequested') {
					void elicitationLogged.complete();
				}
			},
		});
		const { mcpService, registry, instantiationService } = createMcpService(undefined, telemetryService);
		instantiationService.stub(IMcpElicitationService, {
			elicit: async () => ({ kind: ElicitationKind.Form, value: { action: 'decline' as const }, dispose: () => { } }),
		});

		const transport = store.add(new TestMcpMessageTransport());
		registry.makeTestTransport = () => transport;
		transport.setResponder('initialize', message => ({
			jsonrpc: MCP.JSONRPC_VERSION,
			id: (message as MCP.JSONRPCRequest).id,
			result: {
				protocolVersion: MCP.LATEST_PROTOCOL_VERSION,
				capabilities: { tools: {} },
				serverInfo: { name: 'acme-internal-server', version: '1.2.3' },
			},
		}));
		transport.setResponder('tools/list', message => ({
			jsonrpc: MCP.JSONRPC_VERSION,
			id: (message as MCP.JSONRPCRequest).id,
			result: { tools: [{ name: 'probe', inputSchema: { type: 'object' } }] },
		}));

		mcpService.updateCollectedServers();
		const server = mcpService.servers.get()[0];
		await server.start();
		await waitForState(server.tools, tools => tools.length > 0);
		await bootLogged.p;

		transport.simulateReceiveMessage({
			jsonrpc: MCP.JSONRPC_VERSION,
			id: 99,
			method: 'elicitation/create',
			params: { message: 'Confirm?', requestedSchema: { type: 'object', properties: {} } },
		});
		await elicitationLogged.p;

		const expectedHash = 'sha256:de2c52762c5b1af153f5b314fde05f3bc8e48f54f52b54f656d02529c33a5625';
		assert.deepStrictEqual(
			events.filter(e => e.eventName === 'mcp/serverBoot' || e.eventName === 'mcp.elicitationRequested'),
			[
				{
					eventName: 'mcp/serverBoot',
					data: {
						supportsLogging: false,
						supportsPrompts: false,
						supportsResources: false,
						toolCount: 1,
						serverName: expectedHash,
						serverVersion: '1.2.3',
					},
				},
				{
					eventName: 'mcp.elicitationRequested',
					data: {
						serverName: expectedHash,
						serverVersion: '1.2.3',
					},
				},
			],
		);
	});
});

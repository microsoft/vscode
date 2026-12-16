/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CopilotClient, CopilotSession, PermissionHandler, PermissionRequest, ResumeSessionOptions, CreateSessionOptions, Tool, Verbosity } from '@microsoft/copilot-sdk';
import assert from 'assert';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'fs';
import { CopilotMcpServerLogs, mcpDiagnosticEntryToLogRecord } from '../../node/copilot/copilotMcpServerLogs.js';
import type { IOtlpLogRecord } from '../../common/otlp/otlpLogEmitter.js';
import { mkdir, mkdtemp, realpath, rm, symlink } from 'fs/promises';
import { homedir, tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { hasKey } from '../../../../base/common/types.js';
import { isDeepStrictEqual } from 'util';
import { useFakeTimers } from 'sinon';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { isLinux, isWindows } from '../../../../base/common/platform.js';
import { basename, isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { PluginFormat, toParsedAgent, type IMcpServerDefinition, type IParsedRule } from '../../../agentPlugins/common/pluginParsers.js';
import { readAgentCustomizationMeta } from '../../common/meta/agentCustomizationMeta.js';
import { ICopilotHomeService } from '../../../environment/common/copilotHome.js';
import { INativeEnvironmentService } from '../../../environment/common/environment.js';
import { FileOperationError, FileOperationResult, IFileService, type IFileContent, type IFileStatWithMetadata } from '../../../files/common/files.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../instantiation/common/serviceCollection.js';
import { ILogService, LogLevel, NullLogService } from '../../../log/common/log.js';
import { McpServerType } from '../../../mcp/common/mcpPlatformTypes.js';
import type { TerminalSandboxEngine } from '../../../sandbox/common/terminalSandboxEngine.js';
import { type ITelemetryService, TelemetryConfiguration, TelemetryLevel } from '../../../telemetry/common/telemetry.js';
import type { IByokLmBridgeConnection, IByokLmChatRequest, IByokLmChatResult, IByokLmModelInfo } from '../../common/agentHostByokLm.js';
import { AgentHostAutoApprovePolicyRestrictedConfigKey, AgentHostByokModelsEnabledConfigKey, AgentHostCanvasesEnabledConfigKey, AgentHostHandoffsEnabledConfigKey, AgentHostNextActionPredictionEnabledConfigKey, AgentHostNextActionPredictionHarnessApplySteersConfigKey, AgentHostNextActionPredictionWorkIqConfigKey, AgentHostHooksEnabledConfigKey, AgentHostMcpConnectorsEnabledConfigKey, AgentHostMcpSkillsEnabledConfigKey, AgentHostTelemetryLevelConfigKey, AgentHostWorkspaceTrustConfigKey, platformSessionSchema, type IAgentHostWorkspaceTrust, type SchemaValues } from '../../common/agentHostSchema.js';
import type { IAgentHostManagedSettingsPermissions } from '../../common/agentHostManagedSettings.js';
import { toClientPluginMcpDefaultCwdsMeta } from '../../common/meta/clientPluginCustomizationMeta.js';
import { withAgentToolFullReferenceName, withAgentToolOrigin } from '../../common/meta/agentToolDefinitionMeta.js';
import { readChatSandboxState, readSessionSandboxState } from '../../common/meta/agentSandboxStateMeta.js';
import { ISessionDataService } from '../../common/sessionDataService.js';
import { CopilotCliConfigKey, CopilotCliVSCodeAssignmentContextKey, copilotCliConfigSchema } from '../../common/copilotCliConfig.js';
import { ContextSizeConfigKey, createContextSizeConfigSchemaPropertyFromLimits, modelConfigurationSourceKey } from '../../common/agentModelConfiguration.js';
import { reasoningEffortLevels } from '../../common/reasoningEffort.js';
import { autoModeTiers, isAutoAdvertisedAsFusion, setAdvertisedAutoModeTiers } from '../../common/autoModeTiers.js';
import { SEMANTIC_SEARCH_TOOL_NAME } from '../../common/semanticSearchConstants.js';
import { CustomizationType, McpServerStatus, type ClientPluginCustomization, type ModelSelection } from '../../common/state/protocol/state.js';
import { CLIENT_TOOL_SEARCH_REFERENCE_NAME, RUNTIME_TOOL_SEARCH_TOOL_NAME } from '../../common/toolSearchConstants.js';
import { CopilotVirtualSessionFs } from '../../node/copilot/copilotVirtualSessionFs.js';
import { toCopilotWorkspace } from '../../node/copilot/copilotWorkspace.js';
import { COPILOT_DEFAULT_AVAILABLE_TOOLS } from '../../node/copilot/copilotBuiltinToolAllowlist.js';
import { ActiveClientToolSet } from '../../node/activeClientState.js';
import { AgentConfigurationService, IAgentConfigurationService } from '../../node/agentConfigurationService.js';
import { AgentHostStateManager, creationTimeChatStorageResource, IAgentHostStateManager } from '../../node/agentHostStateManager.js';
import { AgentHostManagedSettingsService, IAgentHostManagedSettingsService } from '../../node/agentHostManagedSettingsService.js';
import { ByokLmBridgeRegistry, IByokLmBridgeRegistry } from '../../node/byokLmBridgeRegistry.js';
import { ByokLmProxyService, IByokLmProxyService, type IByokLmProxyHandle } from '../../node/copilot/byokLmProxyService.js';
import { resolveCopilotMcpServerInfo, type ICopilotPluginInfo } from '../../node/copilot/copilotAgent.js';
import { CopilotGitHubCredentials, CopilotGitHubSessionCredentials } from '../../node/copilot/copilotGitHubCredentials.js';
import { CopilotExtensionsReloadToolName } from '../../node/copilot/copilotExtensionTools.js';
import { CopilotManagedSettingsResolver } from '../../node/copilot/copilotManagedSettings.js';
import type { ICopilotAccountService } from '../../node/copilot/copilotAccountService.js';
import type { CopilotAccountContext } from '../../common/copilotAccountContext.js';
import { buildCopilotBuiltinAgents } from '../../node/copilot/copilotBuiltinAgents.js';
import type { ShellManager } from '../../node/copilot/copilotShellTools.js';
import type { CopilotSessionWrapper } from '../../node/copilot/copilotSessionWrapper.js';
import { CopilotSessionSandbox } from '../../node/copilot/copilotSessionSandbox.js';
import { ISessionSandboxPathService } from '../../node/sessionSandboxPathService.js';
import { IWorkspaceSandboxPathService, WorkspaceSandboxPathService } from '../../node/workspaceSandboxPathService.js';
import { AgentHostStorageService } from '../../node/agentHostStorageService.js';
import type { SandboxConfig, SandboxNetworkPolicy } from '../../node/copilot/sandboxConfigForSdk.js';
import { composeByokSessionConfig, CopilotSessionLauncher, filterClientToolNames, findLocalModelDirectFamily, getCopilotAgentCustomization, getCopilotAgentSelection, getCopilotAgentSelectionName, getCopilotAutoTier, getCopilotCustomAgents, getCopilotRuntimeWorkingDirectory, getCopilotReasoningEffort, getCopilotWorkingDirectoryTrust, isCopilotReasoningEffort, mergeByokSessionConfig, synthesizeByokSessionConfig, withLocalModelSessionConfig, normalizeToolFilterPatterns, resolveConfiguredReasoningEffortOverride, resolveCopilotAutoTier, resolveCopilotReasoningEffort, toSdkToolFilterPatterns, type CopilotSessionLaunchPlan, type IActiveClientSnapshot, type ICopilotClientToolConfiguration, type ICopilotSessionRuntime } from '../../node/copilot/copilotSessionLauncher.js';
import { getSdkCustomAgentName } from '../../node/copilot/copilotPluginConverters.js';
import { createUnmanagedCopilotSettings } from './copilotTestEvents.js';
import { buildChatUri, buildDefaultChatUri, ROOT_STATE_URI, SessionStatus } from '../../common/state/sessionState.js';
import { ActionType } from '../../common/state/sessionActions.js';
import type { IAgentHostSessionOpenTelemetry } from '../../node/agentHostSessionOpenTelemetry.js';
import { createSentinelContribution, FakeLocalModelProvider, MAI_ROW } from './localModelBridge/fakeLocalModelProvider.js';

import { createTestLauncher, noopSessionOpenTelemetry, testRuntime } from './copilotSessionLauncherTestHelpers.js';

const testWorkingDirectory = URI.file(process.cwd());
const disabledWorkflowTools = ['builtin:run_dynamic_workflow', 'builtin:dynamic_workflows_manage'];
const alwaysDisabledTools = [...disabledWorkflowTools, 'builtin:semantic_code_search'];
const defaultDisabledTools = [...alwaysDisabledTools, 'builtin:search_code_subagent'];
const catalogInstallationFeatureFlags = { CATALOG_SEARCH: true, AGENT_FINDER_PLUGIN_INSTALL: true, AGENT_FINDER_SKILL_INSTALL: true };
const hydraFusionFeatureFlags = { HYDRAFUSION: true, HYDRAFUSION_ROLLOUT: true, HYDRAFUSION_INTERRUPTED_COMMIT: true, HYDRAFUSION_STAGED_STREAMING: true, HYDRAFUSION_PLAN_V2: true, HYDRAFUSION_STICKY_ROOT: true, HYDRAFUSION_HISTORY_SCORING: false };
const emptyAgentCatalog: Pick<CopilotSession['rpc']['agent'], 'list'> = { list: async () => ({ agents: [] }) };
function reportManagedSettings(config: CreateSessionOptions | ResumeSessionOptions | undefined): void {
	config?.events?.onEvent?.({
		id: 'policy', parentId: null, timestamp: '2026-01-01T00:00:00Z',
		type: 'session.managed_settings_resolved', ephemeral: true,
		data: { source: 'none', serverManaged: false, deviceManaged: false, failClosed: false, bypassPermissionsDisabled: false, managedKeys: [] },
	});
}

function returningSession(session: CopilotSession, onConfiguration?: (config: CreateSessionOptions | ResumeSessionOptions | undefined, method: 'createSession' | 'resumeSession') => void): CopilotClient {
	return {
		createSession: async config => { onConfiguration?.(config, 'createSession'); reportManagedSettings(config); return session; },
		resumeSession: async (_id, config) => { onConfiguration?.(config, 'resumeSession'); reportManagedSettings(config); return session; },
		rpc: { managedSettings: createUnmanagedCopilotSettings() },
	} as CopilotClient;
}

class CapturingLogService extends NullLogService {
	readonly traces: string[] = [];
	readonly errors: string[] = [];
	readonly infos: string[] = [];
	readonly warnings: Array<{ message: string; args: unknown[] }> = [];

	override getLevel(): LogLevel {
		return LogLevel.Trace;
	}

	override trace(message: string): void {
		this.traces.push(message);
	}

	override error(message: string): void {
		this.errors.push(message);
	}

	override info(message: string): void {
		this.infos.push(message);
	}

	override warn(message: string, ...args: unknown[]): void {
		this.warnings.push({ message, args });
	}
}

suite('Copilot MCP server diagnostics', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	type Diagnostics = CopilotSession['rpc']['diagnostics'];
	type Page = Awaited<ReturnType<Diagnostics['read']>>;
	const base: Page['entries'][number] = {
		timestamp: '1970-01-01T00:00:01.234Z', level: 'info', source: 'mcp', message: 'Connected',
		details: { kind: 'lifecycle', serverName: 'server', connectionId: 'connection' },
	};

	test('formats lifecycle, frames, stderr, HTTP, subagent and truncation records', () => {
		const entries: Page['entries'] = [
			base,
			{ ...base, level: 'debug', details: { ...base.details, kind: 'protocol', direction: 'client-to-server', data: '{"id":1}' } },
			{ ...base, level: 'debug', details: { ...base.details, kind: 'protocol', direction: 'server-to-client', data: '{"result":true}' } },
			{ ...base, level: 'warning', message: 'Server warning', details: { ...base.details, kind: 'stderr' } },
			{ ...base, level: 'trace', agentId: 'worker', message: 'POST', truncated: true, originalBytes: 500, details: { ...base.details, kind: 'http', data: '{"status":200}' } },
		];
		assert.deepStrictEqual(entries.map(mcpDiagnosticEntryToLogRecord), [
			{ timeUnixNano: '1234000000', severityNumber: 9, severityText: 'info', body: 'Connected' },
			{ timeUnixNano: '1234000000', severityNumber: 5, severityText: 'debug', body: '[client -> server] {"id":1}' },
			{ timeUnixNano: '1234000000', severityNumber: 5, severityText: 'debug', body: '[server -> client] {"result":true}' },
			{ timeUnixNano: '1234000000', severityNumber: 13, severityText: 'warn', body: '[stderr] Server warning' },
			{ timeUnixNano: '1234000000', severityNumber: 1, severityText: 'trace', body: '[subagent worker] [http] POST {"status":200} (truncated from 500 bytes)' },
		]);
	});

	test('combines subscriber thresholds and disables capture after the last reader is disposed', async () => {
		const configured: string[] = [];
		const readStarted = new DeferredPromise<void>();
		const pendingRead = new DeferredPromise<Page>();
		const session = upcastPartial<CopilotSession>({
			rpc: upcastPartial<CopilotSession['rpc']>({
				diagnostics: {
					configure: async params => { configured.push(params.sources.mcp!.level); return { sources: params.sources }; },
					read: async () => { void readStarted.complete(); return pendingRead.p; },
				}
			})
		});
		const logs = store.add(new CopilotMcpServerLogs(() => session, new NullLogService()));
		const debug = store.add(logs.subscribe('server', 'debug', () => assert.fail('Disposed reader received records')));
		await readStarted.p;
		const error = store.add(logs.subscribe('server', 'error', () => assert.fail('Disposed reader received records')));
		await logs.refresh();
		debug.dispose();
		await logs.refresh();
		error.dispose();
		await logs.refresh();
		await pendingRead.complete({ entries: [base], cursor: 'next', cursorStatus: 'ok', hasMore: false });
		assert.deepStrictEqual(configured, ['debug', 'error', 'off']);
	});

	test('replays retained pages independently, filters server/severity, and reports cursor loss', async () => {
		const pendingRead = new DeferredPromise<Page>();
		const requests: Parameters<Diagnostics['read']>[0][] = [];
		const session = upcastPartial<CopilotSession>({
			rpc: upcastPartial<CopilotSession['rpc']>({
				diagnostics: {
					configure: async params => ({ sources: params.sources }),
					read: async params => {
						requests.push(params);
						return params.cursor ? pendingRead.p : {
							entries: [base, { ...base, level: 'error', message: 'Failure' }, { ...base, details: { ...base.details, serverName: 'other' } }],
							cursor: 'next', cursorStatus: 'expired', droppedCount: 2, hasMore: false,
						};
					},
				}
			})
		});
		const logs = store.add(new CopilotMcpServerLogs(() => session, new NullLogService()));
		const first = new DeferredPromise<readonly IOtlpLogRecord[]>();
		const second = new DeferredPromise<readonly IOtlpLogRecord[]>();
		store.add(logs.subscribe('server', 'info', records => { void first.complete(records); }));
		store.add(logs.subscribe('server', 'error', records => { void second.complete(records); }));
		const results = await Promise.all([first.p, second.p]);
		assert.deepStrictEqual({
			bodies: results.map(records => records.map(record => record.body)),
			initialCursors: requests.filter(request => request.cursor === undefined).map(request => ({ cursor: request.cursor, max: request.max, waitMs: request.waitMs })),
		}, {
			bodies: [['MCP diagnostic entries were dropped (2 entries).', 'Connected', 'Failure'], ['MCP diagnostic entries were dropped (2 entries).', 'Failure']],
			initialCursors: [{ cursor: undefined, max: 500, waitMs: 30000 }, { cursor: undefined, max: 500, waitMs: 30000 }],
		});
		logs.dispose();
		await pendingRead.complete({ entries: [], cursor: 'next', cursorStatus: 'ok', hasMore: false });
	});
});

suite('CopilotSessionLauncher customization policy session', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('creates a hidden no-turn session with every discovered MCP server disabled', async () => {
		let captured: CreateSessionOptions | undefined;
		let credentials: unknown;
		const session = {
			sessionId: 'hidden-policy',
			rpc: {
				gitHubAuth: {
					setCredentials: async (value: unknown) => {
						credentials = value;
						return { success: true, copilotUserResolved: true };
					},
				},
			},
		} as unknown as CopilotSession;
		const client = {
			rpc: {
				mcp: {
					discover: async () => ({
						servers: [{ name: 'zeta' }, { name: 'alpha' }],
						errors: [],
					}),
				},
			},
			createSession: async (config: CreateSessionOptions) => {
				captured = config;
				return session;
			},
		} as unknown as CopilotClient;
		const permissions = { deny: ['shell(*)'] };
		const launcher = createTestLauncher(permissions);

		const created = await launcher.createCustomizationPolicySession(
			client,
			'hidden-policy',
			'/copilot-home',
			CopilotGitHubSessionCredentials.fromToken('token'),
			'https://github.example.com',
		);

		assert.deepStrictEqual({
			sessionId: created.sessionId,
			configuredSessionId: captured?.sessionId,
			interactiveUser: captured?.github?.interactiveUser,
			workingDirectory: captured?.workingDirectory,
			disabledMcpServers: captured?.mcp?.disabledServers,
			availableTools: captured?.tools?.availableTools,
			excludedTools: captured?.tools?.excludedTools,
			enableSkills: captured?.skills?.enabled,
			skipCustomInstructions: captured?.instructions?.skipCustomInstructions,
			enableSessionStore: captured?.state?.enableCrossSessionStore,
			infiniteSessions: captured?.state?.infiniteSessions,
			memory: captured?.state?.memory,
			managedSettings: captured?.policy?.managedSettings,
			featureFlags: captured?.experiments?.flags,
			gitHubToken: captured?.github?.token,
			credentials,
		}, {
			sessionId: 'hidden-policy',
			configuredSessionId: 'hidden-policy',
			interactiveUser: undefined,
			workingDirectory: '/copilot-home',
			disabledMcpServers: ['alpha', 'github-mcp-server', 'zeta'],
			availableTools: [],
			excludedTools: ['builtin:*', 'mcp:*', 'custom:*'],
			enableSkills: true,
			skipCustomInstructions: true,
			enableSessionStore: false,
			infiniteSessions: { enabled: false },
			memory: { enabled: false },
			managedSettings: { permissions },
			featureFlags: {
				...catalogInstallationFeatureFlags,
				CONNECTORS: false,
				TGREP: false,
				CONTENT_EXCLUSION: true,
			},
			gitHubToken: 'token',
			credentials: {
				credentials: {
					type: 'token',
					host: 'https://github.example.com',
					token: 'token',
				},
			},
		});
	});

	test('installs the current provider-backed token and reports degraded account metadata', async () => {
		let captured: CreateSessionOptions | undefined;
		let credentials: unknown;
		const session = {
			sessionId: 'hidden-policy',
			rpc: {
				gitHubAuth: {
					setCredentials: async (value: unknown) => {
						credentials = value;
						return { success: true, copilotUserResolved: false };
					},
				},
			},
		} as unknown as CopilotSession;
		const client = {
			rpc: {
				mcp: {
					discover: async () => ({ servers: [], errors: [] }),
				},
			},
			createSession: async (config: CreateSessionOptions) => {
				captured = config;
				return session;
			},
		} as unknown as CopilotClient;
		const githubCredentials = store.add(new CopilotGitHubCredentials());
		githubCredentials.update('provider-token', 7200);
		const logService = new CapturingLogService();
		const launcher = createTestLauncher(undefined, {}, logService);

		const created = await launcher.createCustomizationPolicySession(
			client,
			'hidden-policy',
			'/copilot-home',
			CopilotGitHubSessionCredentials.fromProvider(githubCredentials),
			'https://github.com',
		);

		assert.deepStrictEqual({
			sessionId: created.sessionId,
			hasTokenProvider: captured?.github?.tokenProvider !== undefined,
			gitHubToken: captured?.github?.token,
			credentials,
			warnings: logService.warnings.map(warning => warning.message),
		}, {
			sessionId: 'hidden-policy',
			hasTokenProvider: true,
			gitHubToken: undefined,
			credentials: {
				credentials: {
					type: 'token',
					host: 'https://github.com',
					token: 'provider-token',
				},
			},
			warnings: [
				'[Copilot] Hidden customization policy session hidden-policy applied GitHub credentials without resolved Copilot user metadata',
			],
		});
	});

	test('cleans up a hidden session when GitHub authentication cannot be applied', async () => {
		let disconnected = 0;
		let deleted: string | undefined;
		const session = {
			sessionId: 'hidden-policy',
			disconnect: async () => {
				disconnected++;
				throw new Error('Already disconnected');
			},
			rpc: {
				gitHubAuth: {
					setCredentials: async () => ({ success: false }),
				},
			},
		} as unknown as CopilotSession;
		const client = {
			rpc: {
				mcp: {
					discover: async () => ({ servers: [], errors: [] }),
				},
			},
			createSession: async () => session,
			deleteSession: async (sessionId: string) => { deleted = sessionId; },
		} as unknown as CopilotClient;
		const launcher = createTestLauncher();

		await assert.rejects(launcher.createCustomizationPolicySession(
			client,
			'hidden-policy',
			'/copilot-home',
			CopilotGitHubSessionCredentials.fromToken('token'),
			'https://github.com',
		), /could not apply GitHub authentication/);

		assert.deepStrictEqual({ disconnected, deleted }, {
			disconnected: 1,
			deleted: 'hidden-policy',
		});
	});

	test('creates a signed-out hidden session without installing credentials', async () => {
		let credentialUpdates = 0;
		const session = {
			sessionId: 'hidden-policy',
			rpc: {
				gitHubAuth: {
					setCredentials: async () => {
						credentialUpdates++;
						return { success: true };
					},
				},
			},
		} as unknown as CopilotSession;
		const client = {
			rpc: {
				mcp: {
					discover: async () => ({ servers: [], errors: [] }),
				},
			},
			createSession: async () => session,
		} as unknown as CopilotClient;
		const launcher = createTestLauncher();

		const created = await launcher.createCustomizationPolicySession(
			client,
			'hidden-policy',
			'/copilot-home',
			CopilotGitHubSessionCredentials.fromToken(undefined),
			'https://github.com',
		);

		assert.deepStrictEqual({
			sessionId: created.sessionId,
			credentialUpdates,
		}, {
			sessionId: 'hidden-policy',
			credentialUpdates: 0,
		});
	});
});

suite('CopilotSessionLauncher agent catalog readiness', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const kind of ['create', 'resume'] as const) {
		for (const fail of [false, true]) {
			test(`${kind} ${fail ? 'disconnects and rejects failed discovery' : 'waits for discovery before exposing the session'}`, async () => {
				const started = new DeferredPromise<void>();
				const catalog = new DeferredPromise<{ agents: [] }>();
				const calls: string[] = [];
				const failure = new Error('Agent catalog unavailable');
				const agent = new class extends mock<CopilotSession['rpc']['agent']>() {
					override readonly list = async () => {
						calls.push('catalog');
						started.complete();
						return catalog.p;
					};
				};
				const options = new class extends mock<CopilotSession['rpc']['options']>() {
					override readonly update = async () => {
						calls.push('options');
						return { success: true };
					};
				};
				const session = new class extends mock<CopilotSession>() {
					override get sessionId() { return 'catalog-readiness'; }
					override get rpc() {
						return new class extends mock<CopilotSession['rpc']>() {
							override readonly agent = agent;
							override readonly options = options;
						};
					}
					override readonly on: CopilotSession['on'] = () => () => { };
					override async disconnect() {
						calls.push('disconnect');
					}
				};
				const base = {
					client: returningSession(session), sessionId: session.sessionId,
					workingDirectory: testWorkingDirectory, resolvedAgentName: undefined,
					snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
					activeClientToolSet: new ActiveClientToolSet(), shellManager: undefined,
					githubCredentials: CopilotGitHubSessionCredentials.fromToken('token'),
				};
				const plan: CopilotSessionLaunchPlan = kind === 'create'
					? { ...base, kind, model: undefined }
					: { ...base, kind, fallback: { model: undefined } };
				const opening = createTestLauncher().launch(plan, testRuntime);
				const outcome = fail ? assert.rejects(opening, failure) : opening.then(wrapper => store.add(wrapper));
				try {
					await started.p;
					assert.deepStrictEqual(calls, ['catalog']);
					if (fail) {
						catalog.error(failure);
					} else {
						catalog.complete({ agents: [] });
					}
					await outcome;
					// Then the sandbox, and Next Action Prediction's options.
					assert.deepStrictEqual(calls, fail ? ['catalog', 'disconnect'] : ['catalog', 'options', 'options']);
				} finally {
					if (!catalog.isSettled) {
						catalog.complete({ agents: [] });
					}
					await outcome;
				}
			});
		}
	}
});

suite('CopilotSessionLauncher Microsoft account', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const context: Extract<CopilotAccountContext, { kind: 'ready' }> = {
		kind: 'ready', entraAccountId: 'identity',
		choice: { service: 'm365', accountId: 'selected', host: 'https://m365.example', accountName: 'account', resource: 'https://m365.example' },
	};

	function setup(workingDirectory = testWorkingDirectory, autoTierOverride?: string) {
		const calls: string[] = [];
		const storage: (boolean | undefined)[] = [];
		const capi: NonNullable<CreateSessionOptions['github']>['capi'][] = [];
		const selected = { account: context as CopilotAccountContext };
		const workspace = toCopilotWorkspace(workingDirectory);
		const virtualSessionFs = workspace.kind === 'virtual'
			? new CopilotVirtualSessionFs(workspace, '/session-state', URI.file('/copilot-home/session-state/account-chat'), () => undefined, upcastPartial<IFileService>({})) : undefined;
		const session = upcastPartial<CopilotSession>({
			sessionId: 'account-chat', on: () => () => { },
			disconnect: async () => { calls.push('disconnect'); },
			setAutoTier: async tier => { calls.push(`tier:${tier}`); return upcastPartial<Awaited<ReturnType<CopilotSession['setAutoTier']>>>({ status: 'pending' }); },
			rpc: upcastPartial<CopilotSession['rpc']>({
				agent: upcastPartial<CopilotSession['rpc']['agent']>({ list: async () => { calls.push('agents'); return { agents: [] }; } }),
				options: { update: async () => ({ success: true }) },
				managedSettings: upcastPartial<CopilotSession['rpc']['managedSettings']>({
					get: async () => { assert.fail('Conversation policy must use the runtime-wide resolver'); },
				}),
			}),
		});
		const client = returningSession(session);
		const { createSession, resumeSession } = client;
		client.createSession = config => { calls.push('create'); storage.push(config?.state?.enableCrossSessionStore); capi.push(config?.github?.capi); return createSession(config); };
		client.resumeSession = (id, config) => { calls.push('resume'); storage.push(config?.state?.enableCrossSessionStore); capi.push(config?.github?.capi); return resumeSession(id, config); };
		client.deleteSession = async () => { calls.push('delete'); };
		const { resolve } = client.rpc.managedSettings;
		client.rpc.managedSettings.resolve = request => {
			calls.push('policy');
			assert.deepStrictEqual(request, {
				clientName: 'vscode-agent-host',
				...(workspace.kind !== 'virtual' ? { workingDirectory: workingDirectory.fsPath } : {}),
			});
			return resolve(request);
		};
		const accounts = upcastPartial<ICopilotAccountService>({
			state: upcastPartial<ICopilotAccountService['state']>({ get: () => selected.account }),
			authenticateSession: async (authenticated, _client, account) => {
				calls.push(authenticated === session && account === context ? 'authenticate' : 'authenticate another session or account');
			},
		});
		const launcher = createTestLauncher(undefined, { [CopilotCliConfigKey.AutoModeTierOverride]: autoTierOverride }, undefined, undefined, undefined, undefined, undefined, accounts);
		const base = {
			client, sessionId: session.sessionId, workingDirectory, workspace, virtualSessionFs, isEphemeral: true, resolvedAgentName: undefined,
			snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
			activeClientToolSet: new ActiveClientToolSet(), shellManager: undefined,
			githubCredentials: CopilotGitHubSessionCredentials.fromClientAuthentication(undefined),
		};
		const plan = (kind: 'create' | 'resume', microsoft = true, model?: ModelSelection): CopilotSessionLaunchPlan => {
			const credentials = { ...base, accountContext: microsoft ? context : undefined };
			return kind === 'create' ? { ...credentials, kind, model } : { ...credentials, kind, fallback: { model } };
		};
		return { calls, storage, capi, selected, session, client, accounts, launcher, plan };
	}

	for (const scenario of ['create', 'resume', 'virtual-create', 'virtual-resume'] as const) {
		test(`signs a session in after opening it fully configured: ${scenario}`, async () => {
			const kind = scenario.endsWith('resume') ? 'resume' : 'create';
			const f = setup(scenario.startsWith('virtual') ? URI.parse('vscode-vfs://github/microsoft/vscode') : testWorkingDirectory);
			store.add(await f.launcher.launch(f.plan(kind), testRuntime));
			assert.deepStrictEqual({ calls: f.calls, storage: f.storage }, {
				calls: ['policy', kind, 'authenticate', 'agents'], storage: [false],
			});
		});
	}

	for (const kind of ['create', 'resume'] as const) {
		test(`${kind} opens no session when conversation policy cannot be resolved`, async () => {
			const f = setup();
			f.client.rpc.managedSettings.resolve = async () => { f.calls.push('policy'); throw new Error('Policy unavailable'); };
			await assert.rejects(f.launcher.launch(f.plan(kind), testRuntime), /Policy unavailable/);
			assert.deepStrictEqual(f.calls, ['policy']);
		});
	}

	test('the launch plan, not the selected account, decides how a session signs in', async () => {
		const withoutAccount = setup();
		store.add(await withoutAccount.launcher.launch(withoutAccount.plan('create', false), testRuntime));
		const replaced = setup();
		replaced.selected.account = { ...context };
		await assert.rejects(replaced.launcher.launch(replaced.plan('create'), testRuntime), isCancellationError);
		assert.deepStrictEqual({ withoutAccount: withoutAccount.calls, replaced: replaced.calls }, {
			withoutAccount: ['policy', 'create', 'agents'], replaced: ['policy'],
		});
	});

	for (const kind of ['create', 'resume'] as const) {
		test(`a session that cannot be signed in is disconnected, and deleted only when it is new: ${kind}`, async () => {
			const f = setup();
			f.accounts.authenticateSession = async () => { f.calls.push('authenticate'); throw new Error('Login rejected'); };
			await assert.rejects(f.launcher.launch(f.plan(kind), testRuntime), /Login rejected/);
			assert.deepStrictEqual(f.calls, ['policy', kind, 'authenticate', 'disconnect', ...(kind === 'create' ? ['delete'] : [])]);
		});
	}

	test('an account change while a signed-in session is finalized disconnects it', async () => {
		const f = setup();
		f.accounts.authenticateSession = async () => { f.calls.push('authenticate'); f.selected.account = { kind: 'legacy' }; };
		await assert.rejects(f.launcher.launch(f.plan('create'), testRuntime), isCancellationError);
		assert.deepStrictEqual(f.calls, ['policy', 'create', 'authenticate', 'agents', 'disconnect']);
	});

	for (const emptyHistory of [true, false]) {
		test(`a resume that fails ${emptyHistory ? 'for lack of history creates and signs in a replacement session' : 'for another reason neither creates nor signs in a session'}`, async () => {
			const f = setup();
			const failure = Object.assign(new Error(emptyHistory ? 'Session not found' : 'network fetch failed'), { code: -32603 });
			f.client.resumeSession = async () => { f.calls.push('resume'); throw failure; };
			const launching = f.launcher.launch(f.plan('resume'), testRuntime);
			if (emptyHistory) {
				store.add(await launching);
			} else {
				await assert.rejects(launching, failure);
			}
			assert.deepStrictEqual(f.calls, emptyHistory ? ['policy', 'resume', 'create', 'authenticate', 'agents'] : ['policy', 'resume']);
		});
	}

	const auto: ModelSelection = { id: 'auto', config: { tier: 'balance' } };

	test('a session that is signed in after it opens gets its Auto tier after the sign-in, and any other session when it opens', async () => {
		const launch = async (kind: 'create' | 'resume', microsoft: boolean, autoTierOverride?: string, options: { readonly resolvedAgentName?: string; readonly namesNoModel?: boolean } = {}) => {
			const { resolvedAgentName } = options;
			const f = setup(testWorkingDirectory, autoTierOverride);
			const { resumeSession } = f.client;
			let agentFound = !resolvedAgentName;
			f.client.resumeSession = async (id, config) => {
				const session = await resumeSession(id, config);
				if (!agentFound) {
					agentFound = true;
					throw Object.assign(new Error(`Custom agent '${resolvedAgentName}' not found`), { code: -32603 });
				}
				return session;
			};
			store.add(await f.launcher.launch({ ...f.plan(kind, microsoft, options.namesNoModel ? undefined : auto), resolvedAgentName }, testRuntime));
			return { calls: f.calls, capi: f.capi };
		};
		const launched = {
			microsoftCreate: await launch('create', true),
			microsoftReopen: await launch('resume', true, 'intelligence'),
			microsoftReopenWithoutItsAgent: await launch('resume', true, 'intelligence', { resolvedAgentName: 'removed' }),
			microsoftCreateNamingNoModel: await launch('create', true, 'intelligence', { namesNoModel: true }),
			microsoftReopenNamingNoModel: await launch('resume', true, 'intelligence', { namesNoModel: true }),
			otherCreate: await launch('create', false),
			otherReopen: await launch('resume', false, 'intelligence'),
			otherCreateNamingNoModel: await launch('create', false, 'intelligence', { namesNoModel: true }),
			otherReopenNamingNoModel: await launch('resume', false, 'intelligence', { namesNoModel: true }),
		};
		// Fusion without its default tier leaves an Efficiency override to the runtime, which a reopen asks for once the session is open.
		setAdvertisedAutoModeTiers(['efficiency', 'hydrafusion'], true);
		try {
			assert.deepStrictEqual({
				...launched,
				microsoftReopenLeftToRuntime: await launch('resume', true, 'efficiency'),
				otherReopenLeftToRuntime: await launch('resume', false, 'efficiency'),
			}, {
				microsoftCreate: { calls: ['policy', 'create', 'authenticate', 'tier:balance', 'agents'], capi: [undefined] },
				microsoftReopen: { calls: ['policy', 'resume', 'authenticate', 'tier:intelligence', 'agents'], capi: [undefined] },
				microsoftReopenWithoutItsAgent: { calls: ['policy', 'resume', 'resume', 'authenticate', 'tier:intelligence', 'agents'], capi: [undefined, undefined] },
				microsoftCreateNamingNoModel: { calls: ['policy', 'create', 'authenticate', 'agents'], capi: [undefined] },
				microsoftReopenNamingNoModel: { calls: ['policy', 'resume', 'authenticate', 'agents'], capi: [undefined] },
				otherCreate: { calls: ['policy', 'create', 'agents'], capi: [{ autoTier: 'balance' }] },
				otherReopen: { calls: ['policy', 'resume', 'agents'], capi: [{ autoTier: 'intelligence' }] },
				otherCreateNamingNoModel: { calls: ['policy', 'create', 'agents'], capi: [{ autoTier: 'intelligence' }] },
				otherReopenNamingNoModel: { calls: ['policy', 'resume', 'agents'], capi: [{ autoTier: 'intelligence' }] },
				microsoftReopenLeftToRuntime: { calls: ['policy', 'resume', 'authenticate', 'agents', 'tier:null'], capi: [undefined] },
				otherReopenLeftToRuntime: { calls: ['policy', 'resume', 'agents', 'tier:null'], capi: [undefined] },
			});
		} finally {
			setAdvertisedAutoModeTiers(undefined);
		}
	});

	for (const kind of ['create', 'resume'] as const) {
		test(`a session whose Auto tier is refused after the sign-in is disconnected, and deleted only when it is new: ${kind}`, async () => {
			const f = setup(testWorkingDirectory, 'intelligence');
			f.session.setAutoTier = async () => { f.calls.push('tier'); throw new Error('Tier refused'); };
			await assert.rejects(f.launcher.launch(f.plan(kind, true, auto), testRuntime), /Tier refused/);
			assert.deepStrictEqual(f.calls, ['policy', kind, 'authenticate', 'tier', 'disconnect', ...(kind === 'create' ? ['delete'] : [])]);
		});
	}
});

suite('CopilotSessionLauncher sandbox policy', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const appBundleRoot = URI.file('/application').fsPath;

	function setup(launch: 'create' | 'resume' | { kind: 'create' | 'resume'; copilotHome: URI }, reportPolicy = true, enforced = false, allowBypass = false, allowOutbound?: boolean, sandboxUpdateError?: Error, sandboxToggles?: Pick<SandboxConfig, 'sandboxMcpServers' | 'sandboxLspServers' | 'allowDevToolAccess' | 'addCurrentWorkingDirectory' | 'auth'>, allowLocalNetwork?: boolean, networkHosts?: Pick<SandboxNetworkPolicy, 'allowedHosts' | 'blockedHosts'>) {
		const { kind, copilotHome } = typeof launch === 'string' ? { kind: launch, copilotHome: undefined } : launch;
		const manager = store.add(new AgentHostStateManager(new NullLogService()));
		const configuration = store.add(new AgentConfigurationService(manager, new NullLogService()));
		const owner = 'copilot:/sess-1';
		manager.createSession({ resource: owner, provider: 'copilot', title: 'sandbox', status: SessionStatus.Idle, createdAt: '2026-01-01T00:00:00Z', modifiedAt: '2026-01-01T00:00:00Z', defaultChat: buildDefaultChatUri(owner) });
		manager.setSessionConfig(owner, { schema: platformSessionSchema.toProtocol(), values: { sandboxEnabled: 'off' } });
		configuration.updateRootConfig({ sandbox: { enabled: 'on' } });
		let disconnected = false;
		let captured: ResumeSessionOptions | undefined;
		const updates: Array<{ sandboxConfig?: NonNullable<ResumeSessionOptions['permissions']>['sandbox'] }> = [];
		const nextActionPrediction: unknown[] = [];
		const commands: string[] = [];
		const raw = {
			sessionId: 'sess-1',
			on: () => () => { },
			disconnect: async () => { disconnected = true; },
			rpc: {
				agent: emptyAgentCatalog,
				nextActionPrediction: { reportInteraction: async () => { }, updateInput: async () => { }, reportSessions: async () => { } },
				commands: {
					invoke: async ({ input }: { input: string }) => {
						commands.push(input);
						return { kind: 'text', text: '', sandboxSessionChange: input === 'enable session' ? 'restored' : 'disabled' };
					},
				},
				options: {
					update: async (params: Parameters<CopilotSession['rpc']['options']['update']>[0]) => {
						const requested = (params.execution as { nextActionPrediction?: unknown } | undefined)?.nextActionPrediction;
						if (requested) {
							nextActionPrediction.push(requested);
							return { success: true };
						}
						const options = { sandboxConfig: params.permissions?.sandbox };
						if (options.sandboxConfig && sandboxUpdateError) {
							throw sandboxUpdateError;
						}
						if (allowOutbound === false && options.sandboxConfig?.userPolicy?.network?.allowOutbound === true) {
							throw new Error('Sandbox configuration update violates managed policy');
						}
						if (allowLocalNetwork === false && options.sandboxConfig?.userPolicy?.network?.allowLocalNetwork === true) {
							throw new Error('Local network access violates managed policy');
						}
						for (const field of ['git', 'gh'] as const) {
							if (sandboxToggles?.auth?.[field] === false && options.sandboxConfig?.auth?.[field] === true) {
								throw new Error(`${field} authentication violates managed policy`);
							}
						}
						for (const [key, managedValue] of [['sandboxMcpServers', true], ['sandboxLspServers', true], ['allowDevToolAccess', false]] as const) {
							if (sandboxToggles?.[key] === managedValue && options.sandboxConfig && options.sandboxConfig[key] !== managedValue) {
								throw new Error(`${key} violates managed policy`);
							}
						}
						updates.push(options);
						return { success: true };
					}
				}
			},
		} as unknown as CopilotSession;
		const { auth, ...sandboxOptions } = sandboxToggles ?? {};
		const initialize = (config: ResumeSessionOptions | undefined) => {
			captured = config;
			if (reportPolicy) {
				config?.events?.onEvent?.({
					id: 'resolved', parentId: null, timestamp: '2026-01-01T00:00:00Z',
					type: 'session.managed_settings_resolved', ephemeral: true,
					data: { source: 'server', serverManaged: true, deviceManaged: false, failClosed: false, bypassPermissionsDisabled: false, managedKeys: enforced ? ['sandbox'] : [], settings: enforced ? { sandbox: { enabled: true, allowBypass, ...sandboxOptions, ...(auth ? { auth: { ...auth } } : {}), userPolicy: { network: { ...(allowOutbound !== undefined ? { allowOutbound } : {}), ...(allowLocalNetwork !== undefined ? { allowLocalNetwork } : {}), ...networkHosts } } } } : {} },
				});
			}
			return raw;
		};
		const client = {
			createSession: async (config: ResumeSessionOptions) => initialize(config),
			resumeSession: async (_id: string, config: ResumeSessionOptions | undefined) => initialize(config),
			rpc: { managedSettings: createUnmanagedCopilotSettings() },
		} as unknown as CopilotClient;
		const shared = {
			client, extensionSdkPath: '/copilot-sdk', sessionId: 'sess-1', workingDirectory: testWorkingDirectory,
			resolvedAgentName: undefined, snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
			activeClientToolSet: new ActiveClientToolSet(), shellManager: undefined, githubCredentials: CopilotGitHubSessionCredentials.fromToken(undefined),
		};
		const plan: CopilotSessionLaunchPlan = kind === 'create'
			? { ...shared, kind, model: undefined }
			: { ...shared, kind, fallback: { model: undefined } };
		const logService = new CapturingLogService();
		const launcher = createTestLauncher(undefined, {}, logService, noopSessionOpenTelemetry, configuration, undefined, undefined, undefined, copilotHome);
		let attachedSession: CopilotSession | undefined;
		let sessionClosed = false;
		const services = new ServiceCollection(
			[INativeEnvironmentService, upcastPartial<INativeEnvironmentService>({ appRoot: appBundleRoot, appBundleRoot })],
			[ISessionSandboxPathService, new class extends mock<ISessionSandboxPathService>() {
				override async load(): Promise<void> { }
			}()],
			[IWorkspaceSandboxPathService, new WorkspaceSandboxPathService(store.add(new AgentHostStorageService(undefined, logService)))],
			[IAgentConfigurationService, configuration],
			[IAgentHostStateManager, manager],
			[ILogService, logService],
			[ISessionDataService, new class extends mock<ISessionDataService>() {
				override getSessionDataDir(): URI { return URI.file('/session-data/sess-1'); }
			}()],
		);
		const instantiationService = store.add(new InstantiationService(services));
		const sandbox = store.add(instantiationService.createInstance(CopilotSessionSandbox, {
			sessionId: 'sess-1',
			ownerSession: URI.parse(owner),
			chat: testRuntime.chatUri,
			storage: URI.parse(owner),
			getConfigWriteTarget: () => ({ session: owner, chat: testRuntime.chatUri.toString() }),
			platform: process.platform,
			getSession: () => attachedSession,
			isSessionClosed: () => sessionClosed,
			getHostSupport: async () => ({ supported: true, capabilities: [] }),
			getCertificateStatus: async () => undefined,
			refreshCertificate: async () => { },
			installCertificate: async () => { },
			rotateCertificate: async () => { },
			removeCertificate: async () => { },
			getShellInitDirectory: () => undefined,
			getAppliedPluginDirectories: () => [],
			getWorkingDirectory: () => undefined,
			getAdditionalWorkingDirectories: () => [],
			getWorkspaceWorkingDirectories: () => undefined,
			shellManager: undefined,
		}));
		const runtime: ICopilotSessionRuntime = {
			...testRuntime,
			getLaunchSandboxConfig: (isResume, requestExtensions) => sandbox.getLaunchConfig(isResume, requestExtensions ? copilotHome : undefined),
			applyLaunchSandbox: async (session, isResume) => {
				await sandbox.applyLaunchConfig(session, isResume);
				attachedSession = session;
			},
		};
		const preparedLauncher = {
			launch: async (plan: CopilotSessionLaunchPlan, runtime: ICopilotSessionRuntime) => {
				await sandbox.prepare();
				return launcher.launch(plan, runtime);
			},
		};
		return { manager, configuration, owner, updates, nextActionPrediction, commands, launcher: preparedLauncher, plan, runtime, sandbox, raw, logService, set sessionClosed(value: boolean) { sessionClosed = value; }, set sandboxUpdateError(error: Error | undefined) { sandboxUpdateError = error; }, get sandboxState() { return readSessionSandboxState(manager.getSessionState(owner)); }, get disconnected() { return disconnected; }, get captured() { return captured; } };
	}

	test('a sandbox update failing after shutdown does not broadcast a policy conflict', async () => {
		const fixture = setup('create');
		const target = { session: fixture.owner, chat: buildDefaultChatUri(fixture.owner) };
		fixture.configuration.updateChatConfig(target, { sandboxEnabled: 'on' });
		store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
		fixture.configuration.updateChatConfig(target, { sandboxEnabled: 'off' });
		const started = new DeferredPromise<void>();
		const release = new DeferredPromise<void>();
		fixture.raw.rpc.options.update = async () => {
			started.complete();
			await release.p;
			throw new Error('Session not found');
		};
		const update = fixture.sandbox.applyConfig();
		try {
			await started.p;
			fixture.sessionClosed = true;
			release.complete();
			await update;
			assert.deepStrictEqual({
				state: fixture.sandboxState,
				warnings: fixture.logService.warnings,
				errors: fixture.logService.errors,
			}, { state: { enabled: true }, warnings: [], errors: [] });
		} finally {
			release.complete();
			await update;
		}
	});

	test('background sandbox conflicts are broadcast without disconnecting or claiming the rejected state', async () => {
		const fixture = setup('create');
		const target = { session: fixture.owner, chat: buildDefaultChatUri(fixture.owner) };
		fixture.configuration.updateChatConfig(target, { sandboxEnabled: 'on' });
		store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
		fixture.sandboxUpdateError = Object.assign(new Error('Managed sandbox conflict'), { data: { code: 'managed_sandbox_policy_conflict' } });
		fixture.configuration.updateChatConfig(target, { sandboxEnabled: 'off' });
		const published: Array<{ enabled: boolean | undefined; message: string | undefined }> = [];
		let previousState = readChatSandboxState(fixture.manager.getSessionState(fixture.owner), target.chat);
		store.add(fixture.manager.onDidEmitEnvelope(envelope => {
			if (envelope.action.type === ActionType.SessionMetaChanged) {
				const state = readChatSandboxState(envelope.action, target.chat);
				if (!isDeepStrictEqual(state, previousState)) {
					previousState = state;
					published.push({ enabled: state?.enabled, message: state?.error?.message });
				}
			}
		}));

		await fixture.sandbox.applyConfig();
		await fixture.sandbox.applyConfig();
		const failed = fixture.sandboxState;
		fixture.sandboxUpdateError = undefined;
		await fixture.sandbox.applyConfig();

		assert.deepStrictEqual({
			disconnected: fixture.disconnected,
			published,
			broadcast: failed?.error !== undefined && hasKey(failed.error, { id: true }),
			selection: fixture.configuration.getChatConfigValues(target)?.sandboxEnabled,
			applied: fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig?.enabled),
			recovered: fixture.sandboxState,
		}, {
			disconnected: false,
			published: [{ enabled: true, message: 'Managed sandbox conflict' }, { enabled: false, message: undefined }],
			broadcast: true,
			selection: 'off',
			applied: [true, false],
			recovered: { enabled: false },
		});
	});

	test('create broadcasts a sandbox conflict even before any enablement has been confirmed', async () => {
		const error = Object.assign(new Error('Managed sandbox conflict'), { data: { code: 'managed_sandbox_policy_conflict' } });
		const fixture = setup('create', true, false, false, undefined, error);
		store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));

		assert.deepStrictEqual({
			disconnected: fixture.disconnected,
			enabled: fixture.sandboxState?.enabled,
			message: fixture.sandboxState?.error?.message,
			broadcast: fixture.sandboxState?.error !== undefined && hasKey(fixture.sandboxState.error, { id: true }),
		}, { disconnected: false, enabled: undefined, message: error.message, broadcast: true });
	});

	test('resume preserves confirmed bypass with unchanged managed policy without changing sibling chats', async () => {
		const fixture = setup('resume', true, true, true);
		const target = { session: fixture.owner, chat: buildDefaultChatUri(fixture.owner) };
		const sibling = { session: fixture.owner, chat: buildChatUri(fixture.owner, 'sibling') };
		fixture.manager.addChat(fixture.owner, sibling.chat, creationTimeChatStorageResource(fixture.owner, sibling.chat, target.chat));
		fixture.configuration.setSessionSandboxPolicy(fixture.owner, { enabled: true, allowBypass: true });
		fixture.configuration.setChatSandboxEnabled(target, false);
		fixture.configuration.setChatSandboxEnabled(sibling, false);
		fixture.configuration.updateSessionConfig(fixture.owner, { sandboxEnabled: 'off' });
		const published: boolean[] = [];
		store.add(fixture.manager.onDidEmitEnvelope(envelope => {
			if (envelope.action.type === ActionType.SessionMetaChanged) {
				const state = readChatSandboxState(envelope.action, target.chat);
				if (state?.enabled !== undefined) {
					published.push(state.enabled);
				}
			}
		}));

		store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
		await fixture.sandbox.applyConfig();

		assert.deepStrictEqual({
			opened: fixture.captured?.permissions?.sandbox?.enabled,
			applied: fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig?.enabled),
			selection: fixture.configuration.getChatConfigValues(target)?.sandboxEnabled,
			published,
			state: fixture.sandboxState,
			siblingSelection: fixture.configuration.getChatConfigValues(sibling)?.sandboxEnabled,
			siblingState: fixture.configuration.getChatSandboxEnabled(sibling),
			commands: fixture.commands,
		}, {
			opened: undefined,
			applied: [],
			selection: 'off',
			published: [],
			state: { enabled: false },
			siblingSelection: 'off',
			siblingState: false,
			commands: ['disable session'],
		});
	});

	test('resume preserves confirmed off when bypass is first allowed during open', async () => {
		const fixture = setup('resume', true, true, true);
		const target = { session: fixture.owner, chat: buildDefaultChatUri(fixture.owner) };
		fixture.configuration.setChatSandboxEnabled(target, false);
		fixture.configuration.updateChatConfig(target, { sandboxEnabled: 'off' });

		store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));

		assert.deepStrictEqual({
			selection: fixture.configuration.getChatConfigValues(target)?.sandboxEnabled,
			state: fixture.sandboxState,
			applied: fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig?.enabled),
			commands: fixture.commands,
		}, { selection: 'off', state: { enabled: false }, applied: [], commands: ['disable session'] });
	});

	test('resume enforces on when bypass is revoked during open', async () => {
		const fixture = setup('resume', true, true, false);
		const target = { session: fixture.owner, chat: buildDefaultChatUri(fixture.owner) };
		fixture.configuration.setSessionSandboxPolicy(fixture.owner, { enabled: true, allowBypass: true });
		fixture.configuration.setChatSandboxEnabled(target, false);
		fixture.configuration.updateChatConfig(target, { sandboxEnabled: 'off' });

		store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));

		assert.deepStrictEqual({
			selection: fixture.configuration.getChatConfigValues(target)?.sandboxEnabled,
			state: fixture.sandboxState,
			applied: fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig?.enabled),
			commands: fixture.commands,
		}, { selection: 'on', state: { enabled: true }, applied: [true], commands: [] });
	});

	test('resume honors a newer on selection over previously confirmed off metadata', async () => {
		const fixture = setup('resume', true, true, true);
		const target = { session: fixture.owner, chat: buildDefaultChatUri(fixture.owner) };
		fixture.configuration.setSessionSandboxPolicy(fixture.owner, { enabled: true, allowBypass: true });
		fixture.configuration.setChatSandboxEnabled(target, false);
		fixture.configuration.updateChatConfig(target, { sandboxEnabled: 'on' });

		store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));

		assert.deepStrictEqual({
			opened: fixture.captured?.permissions?.sandbox?.enabled,
			selection: fixture.configuration.getChatConfigValues(target)?.sandboxEnabled,
			state: fixture.sandboxState,
		}, { opened: true, selection: 'on', state: { enabled: true } });
	});

	test('resume disconnects when the runtime rejects restoring confirmed bypass', async () => {
		const error = new Error('Session sandbox bypass rejected');
		const fixture = setup('resume', true, true, true);
		const target = { session: fixture.owner, chat: buildDefaultChatUri(fixture.owner) };
		fixture.configuration.setSessionSandboxPolicy(fixture.owner, { enabled: true, allowBypass: true });
		fixture.configuration.setChatSandboxEnabled(target, false);
		fixture.configuration.updateChatConfig(target, { sandboxEnabled: 'off' });
		const runtime: ICopilotSessionRuntime = {
			...fixture.runtime,
			applyLaunchSandbox: async (session, isResume) => {
				session.rpc.commands.invoke = async () => ({ kind: 'text', text: error.message });
				await fixture.runtime.applyLaunchSandbox(session, isResume);
			},
		};

		await assert.rejects(() => fixture.launcher.launch(fixture.plan, runtime), error);

		assert.deepStrictEqual({
			disconnected: fixture.disconnected,
			selection: fixture.configuration.getChatConfigValues(target)?.sandboxEnabled,
			state: fixture.sandboxState,
			applied: fixture.updates.filter(update => update.sandboxConfig),
		}, { disconnected: true, selection: 'off', state: { enabled: false }, applied: [] });
	});

	test('resume does not overwrite a newer selection while applying the resolved sandbox', async () => {
		const fixture = setup('resume', true, true, true);
		const target = { session: fixture.owner, chat: buildDefaultChatUri(fixture.owner) };
		fixture.configuration.setSessionSandboxPolicy(fixture.owner, { enabled: true, allowBypass: true });
		fixture.configuration.setChatSandboxEnabled(target, false);
		fixture.configuration.updateChatConfig(target, { sandboxEnabled: 'off' });
		const runtime: ICopilotSessionRuntime = {
			...fixture.runtime,
			applyLaunchSandbox: async (session, isResume) => {
				const invoke = session.rpc.commands.invoke;
				session.rpc.commands.invoke = async params => {
					const result = await invoke(params);
					fixture.configuration.updateChatConfig(target, { sandboxEnabled: 'default' });
					return result;
				};
				await fixture.runtime.applyLaunchSandbox(session, isResume);
			},
		};

		store.add(await fixture.launcher.launch(fixture.plan, runtime));

		assert.deepStrictEqual({
			selection: fixture.configuration.getChatConfigValues(target)?.sandboxEnabled,
			state: fixture.sandboxState,
		}, { selection: 'default', state: { enabled: false } });
	});

	test('resume still honors a new pending bypass request', async () => {
		const fixture = setup('resume', true, true, true);
		fixture.configuration.setSessionSandboxPolicy(fixture.owner, { enabled: true, allowBypass: true });
		fixture.configuration.setChatSandboxEnabled({ session: fixture.owner, chat: buildDefaultChatUri(fixture.owner) }, true);
		await fixture.sandbox.applyConfig(true, 'off');

		store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));

		assert.deepStrictEqual({
			commands: fixture.commands,
			state: fixture.sandboxState,
		}, { commands: ['disable session'], state: { enabled: false } });
	});

	test('sandbox config changes during launch apply to the launched session before attachment', async () => {
		const fixture = setup('create', true, true, true);
		const started = new DeferredPromise<void>();
		const release = new DeferredPromise<void>();
		const runtime: ICopilotSessionRuntime = {
			...fixture.runtime,
			applyLaunchSandbox: async session => {
				const update = session.rpc.options.update;
				session.rpc.options.update = async options => {
					const result = await update(options);
					await started.complete();
					await release.p;
					return result;
				};
				const launchConfig = fixture.sandbox.applyLaunchConfig(session);
				await started.p;
				fixture.configuration.updateSessionConfig(fixture.owner, { sandboxEnabled: 'off' });
				const change = fixture.sandbox.applyConfig(true, 'off');
				await release.complete();
				await Promise.all([launchConfig, change]);
			},
		};

		store.add(await fixture.launcher.launch(fixture.plan, runtime));

		assert.deepStrictEqual(fixture.commands, ['disable session']);
	});

	test('sandbox selection before launch is applied with the session command', async () => {
		const fixture = setup('create', true, true, true);
		fixture.configuration.setSessionSandboxPolicy(fixture.owner, { enabled: true, allowBypass: true });
		await fixture.sandbox.applyConfig(true, 'off');
		await fixture.sandbox.applyConfig();

		store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));

		assert.deepStrictEqual(fixture.commands, ['disable session']);
	});

	test('sandbox config changes before attachment are deferred and launch applies the latest config', async () => {
		const fixture = setup('create');
		await fixture.sandbox.prepareConfigChange().apply();
		fixture.configuration.updateSessionConfig(fixture.owner, { sandboxEnabled: 'on' });
		await fixture.sandbox.prepareConfigChange().apply();
		const updatesBeforeLaunch = [...fixture.updates];

		store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
		await fixture.sandbox.applyConfig();

		assert.deepStrictEqual({
			updatesBeforeLaunch,
			applied: fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig),
		}, {
			updatesBeforeLaunch: [],
			applied: [{
				enabled: true,
				addCurrentWorkingDirectory: true,
				auth: { git: true, gh: true },
				userPolicy: { filesystem: { readonlyPaths: [appBundleRoot, URI.file('/session-data/sess-1/attachments').fsPath] } },
			}],
		});
	});

	for (const kind of ['create', 'resume'] as const) {
		test(`${kind} grants Canvas data writes only when extensions are enabled`, async () => {
			const copilotHome = URI.file(await mkdtemp(join(tmpdir(), 'canvas-grant-')));
			try {
				const openedPaths: Array<readonly string[] | undefined> = [];
				for (const enabled of [false, true]) {
					const fixture = setup({ kind, copilotHome });
					fixture.configuration.updateRootConfig({ [AgentHostCanvasesEnabledConfigKey]: enabled });
					fixture.configuration.updateSessionConfig(fixture.owner, { sandboxEnabled: 'on' });

					store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
					openedPaths.push(fixture.captured?.permissions?.sandbox?.userPolicy?.filesystem?.readwritePaths);
				}
				assert.deepStrictEqual(openedPaths, [undefined, [URI.joinPath(copilotHome, 'extension-data').fsPath]]);
			} finally {
				await rm(copilotHome.fsPath, { recursive: true, force: true });
			}
		});

		test(`${kind} sends default-off and explicitly configured Next Action Prediction options`, async () => {
			const sent = [];
			for (const configured of [{}, { [AgentHostNextActionPredictionEnabledConfigKey]: false }, { [AgentHostNextActionPredictionEnabledConfigKey]: true }, { [AgentHostNextActionPredictionWorkIqConfigKey]: true, [AgentHostNextActionPredictionHarnessApplySteersConfigKey]: true }]) {
				const fixture = setup(kind);
				fixture.configuration.updateRootConfig(configured);
				const wrapper = store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
				sent.push({ opened: fixture.captured?.execution, updated: fixture.nextActionPrediction, launched: wrapper.launchNextActionPrediction });
			}
			const off = { enabled: false, workIq: false, answerQuestions: false, applySteers: false, suggestReplies: true, suggestSteers: true, suggestRedrafts: true, suggestAnswers: true, suggestPlanReviews: true };
			assert.deepStrictEqual(sent, [
				{ opened: undefined, updated: [off], launched: off },
				{ opened: undefined, updated: [off], launched: off },
				{ opened: undefined, updated: [{ ...off, enabled: true }], launched: { ...off, enabled: true } },
				{ opened: undefined, updated: [{ ...off, workIq: true, applySteers: true }], launched: { ...off, workIq: true, applySteers: true } },
			]);
		});

		test(`${kind} passes the launch sandbox config when the SDK session opens and repeats it for older runtimes`, async () => {
			const fixture = setup(kind);
			fixture.configuration.updateSessionConfig(fixture.owner, { sandboxEnabled: 'on' });

			store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));

			const opened = fixture.captured?.permissions?.sandbox;
			assert.deepStrictEqual({ opened, updates: fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig) }, { opened: fixture.sandbox.getLaunchConfig(), updates: [opened] });
		});

		test(`${kind} reopens without the open-time sandbox config when managed policy rejects it`, async () => {
			const fixture = setup(kind);
			fixture.configuration.updateSessionConfig(fixture.owner, { sandboxEnabled: 'on' });
			const client = fixture.plan.client;
			const attempts: boolean[] = [];
			const reject = <T>(config: CreateSessionOptions | ResumeSessionOptions | undefined, open: () => Promise<T>): Promise<T> => {
				const sandboxConfig = config?.permissions?.sandbox;
				attempts.push(sandboxConfig !== undefined);
				return sandboxConfig
					? Promise.reject(Object.assign(new Error('conflict'), { data: { code: 'managed_sandbox_policy_conflict' } }))
					: open();
			};
			const { createSession, resumeSession } = client;
			client.createSession = config => reject(config, () => createSession.call(client, config));
			client.resumeSession = (id, config) => reject(config, () => resumeSession.call(client, id, config));

			store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));

			assert.deepStrictEqual(attempts, [true, false]);
		});

		test(`${kind} applies application and attachment read roots at launch and does not resend them at the first turn`, async () => {
			const fixture = setup(kind);
			fixture.configuration.updateSessionConfig(fixture.owner, { sandboxEnabled: 'on' });

			store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
			await fixture.sandbox.applyConfig();

			const expected: SandboxConfig = {
				enabled: true,
				addCurrentWorkingDirectory: true,
				auth: { git: true, gh: true },
				userPolicy: { filesystem: { readonlyPaths: [appBundleRoot, URI.file('/session-data/sess-1/attachments').fsPath] } },
			};
			assert.deepStrictEqual(fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig), [expected]);
		});

		test(`${kind} opens the SDK session in the permission mode resolved after the approval policy is known`, async () => {
			const fixture = setup(kind);
			const calls: string[] = [];
			store.add(await fixture.launcher.launch(fixture.plan, {
				...fixture.runtime,
				setApprovalPolicy: () => calls.push('policy'),
				resolveInitialPermissionMode: () => { calls.push('mode'); return 'assisted'; },
			}));
			const requested = fixture.captured?.permissions?.mode;
			store.add(await fixture.launcher.launch(fixture.plan, { ...fixture.runtime, resolveInitialPermissionMode: () => undefined }));

			assert.deepStrictEqual({ calls, requested, unresolved: Object.hasOwn(fixture.captured ?? {}, 'permissionMode') }, { calls: ['policy', 'mode'], requested: 'assisted', unresolved: false });
		});

		for (const shared of [true, false]) {
			test(`${kind} waits for policy beyond the maximum helper timeout with the ${shared ? 'shared' : 'direct'} resolver`, async () => {
				const fixture = setup(kind);
				const rpc = fixture.plan.client.rpc.managedSettings;
				const result = await rpc.resolve({ clientName: 'vscode-agent-host' });
				const gate = new DeferredPromise<typeof result>();
				const started = new DeferredPromise<void>();
				rpc.resolve = () => { started.complete(); return gate.p; };
				const resolver = shared ? store.add(new CopilotManagedSettingsResolver(new NullLogService())) : undefined;
				const policies: typeof result.resolved[] = [];
				const activity: (string | undefined)[] = [];
				const clock = useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
				try {
					const launch = fixture.launcher.launch({ ...fixture.plan, managedSettingsResolver: resolver }, {
						...testRuntime,
						setApprovalPolicy: resolved => policies.push(resolved),
						reportManagedSettingsActivity: value => activity.push(value),
					}).then(wrapper => ({ kind: 'resolved' as const, wrapper }), error => ({ kind: 'rejected' as const, error }));
					await started.p;
					await clock.tickAsync(30_000);
					assert.deepStrictEqual({ captured: fixture.captured, policies, activity }, { captured: undefined, policies: [], activity: shared ? ['Loading your organization\'s managed settings'] : [] });
					await clock.tickAsync(1000);
					const restricted = { ...result.resolved, settings: { permissions: { deny: ['Shell'] } } };
					gate.complete({ ...result, resolved: restricted });
					const outcome = await launch;
					if (outcome.kind === 'rejected') {
						throw outcome.error;
					}
					store.add(outcome.wrapper);
					assert.deepStrictEqual({ created: !!fixture.captured, policies, activity }, { created: true, policies: [restricted], activity: shared ? ['Loading your organization\'s managed settings', undefined] : [] });
				} finally {
					gate.complete(result);
					clock.restore();
				}
			});
		}

		test(`${kind} sends sandbox environment credentials to the SDK and clears them on reset`, async () => {
			const fixture = setup(kind);
			fixture.configuration.updateSessionConfig(fixture.owner, { sandboxEnabled: 'on' });
			const maskedCredentials = { envVars: { MY_API_TOKEN: { injectHosts: ['api.example.com'] } } };
			for (const value of [maskedCredentials, {}]) {
				fixture.configuration.updateRootConfig({ sandbox: { enabled: 'on', credentials: value } });
				store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
			}
			assert.deepStrictEqual(fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig?.credentials), [
				maskedCredentials,
				{ envVars: {} },
			]);
		});

		test(`${kind} updates environment credential policy on a running session without managed policy resolution`, async () => {
			const fixture = setup(kind, false);
			fixture.configuration.updateSessionConfig(fixture.owner, { sandboxEnabled: 'on' });
			store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
			const initial = {
				envVars: {
					env_name1: { injectHosts: ['google.com'] },
					env_name2: { injectHosts: ['yahoo.com'] },
				}
			};
			const changed = { envVars: { env_name1: { injectHosts: ['other.example.com'] } } };
			for (const credentials of [initial, changed, { envVars: {} }, {}]) {
				fixture.configuration.updateRootConfig({ sandbox: { enabled: 'on', credentials } });
				await fixture.sandbox.prepareConfigChange().apply();
			}
			assert.deepStrictEqual(fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig?.credentials), [
				undefined,
				initial,
				changed,
				{ envVars: {} },
			]);
		});

		test(`${kind} rejects malformed credentials without changing a running default sandbox`, async () => {
			const fixture = setup(kind, false);
			fixture.configuration.updateSessionConfig(fixture.owner, { sandboxEnabled: 'default' });
			const initial = {
				enabled: 'on',
				allowNetwork: false,
				'fileSystem.userConfiguredPaths': { deniedPaths: [URI.file('/blocked').fsPath] },
				credentials: { envVars: { API_TOKEN: { injectHosts: ['api.example.com'] } } },
			};
			fixture.configuration.updateRootConfig({ sandbox: initial });
			store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
			const initialRoot = fixture.manager.rootState;
			const initialUpdates = [...fixture.updates];
			const rejections: (string | undefined)[] = [];
			store.add(fixture.manager.onDidRejectClientAction(envelope => rejections.push(envelope.rejectionReason)));
			for (const replace of [false, true]) {
				fixture.manager.dispatchClientAction(ROOT_STATE_URI, {
					type: ActionType.RootConfigChanged,
					config: { sandbox: { ...initial, credentials: { envVars: { API_TOKEN: {} } } } },
					replace,
				}, { clientId: 'client', clientSeq: rejections.length + 1 });
				await fixture.sandbox.prepareConfigChange().apply();
			}
			assert.deepStrictEqual({
				root: fixture.manager.rootState,
				updates: fixture.updates,
				enabled: fixture.sandboxState?.enabled,
				rejections,
			}, {
				root: initialRoot,
				updates: initialUpdates,
				enabled: true,
				rejections: [
					'Missing required property at \'sandbox.credentials.envVars.API_TOKEN.injectHosts\'',
					'Missing required property at \'sandbox.credentials.envVars.API_TOKEN.injectHosts\'',
				],
			});
			assert.throws(() => fixture.configuration.updateRootConfig({
				sandbox: { ...initial, credentials: { envVars: { API_TOKEN: { injectHosts: 'api.example.com' } } } },
			}), /sandbox\.credentials\.envVars\.API_TOKEN\.injectHosts/);
			await fixture.sandbox.prepareConfigChange().apply();
			const updatesAfterInvalidWrite = [...fixture.updates];
			const cleared = { ...initial, credentials: { envVars: {} } };
			fixture.configuration.updateRootConfig({ sandbox: cleared });
			await fixture.sandbox.prepareConfigChange().apply();
			fixture.configuration.updateRootConfig({ sandbox: { ...cleared, enabled: 'off' } });
			await fixture.sandbox.prepareConfigChange().apply();
			assert.deepStrictEqual({
				updatesAfterInvalidWrite,
				subsequentUpdates: fixture.updates.slice(initialUpdates.length),
			}, {
				updatesAfterInvalidWrite: initialUpdates,
				subsequentUpdates: [
					{ sandboxConfig: { ...initialUpdates.at(-1)?.sandboxConfig, credentials: { envVars: {} } } },
					{ sandboxConfig: { enabled: false } },
				],
			});
		});

		test(`${kind} applies and removes the legacy mode-group fallback`, async () => {
			const results = [];
			const fixture = setup(kind);
			for (const restricted of [true, false]) {
				fixture.configuration.updateRootConfig({ [AgentHostAutoApprovePolicyRestrictedConfigKey]: restricted });
				store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
				results.push(fixture.captured?.policy?.managedSettings?.permissions);
			}
			assert.deepStrictEqual(results, [
				{ disableBypassPermissionsMode: 'disable', disableAssistedPermissionsMode: true }, {},
			]);
		});

		test(`${kind} exposes native events before the SDK session is returned without changing policy handling`, async () => {
			const fixture = setup(kind);
			const events: string[] = [];
			store.add(await fixture.launcher.launch(fixture.plan, { ...fixture.runtime, onSessionEvent: event => events.push(event.type) }));
			fixture.captured?.events?.onEvent?.({
				id: 'title', parentId: null, timestamp: '2026-10-02T21:00:00Z',
				type: 'session.title_changed', ephemeral: true, data: { title: 'Native title' },
			});
			assert.deepStrictEqual({
				events,
				applied: fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig?.enabled),
			}, { events: ['session.managed_settings_resolved', 'session.title_changed'], applied: [false] });
		});

		test(`${kind} applies managed denial of current working directory access`, async () => {
			const fixture = setup(kind, true, true, false, undefined, undefined, { addCurrentWorkingDirectory: false });
			fixture.configuration.updateRootConfig({ sandbox: { enabled: 'on', addCurrentWorkingDirectory: true } });
			store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
			assert.deepStrictEqual(fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig?.addCurrentWorkingDirectory), [false]);
		});

		test(`${kind} sends managed host lists when local lists are omitted or empty`, async () => {
			for (const localHosts of [undefined, []]) {
				const fixture = setup(kind, true, true, false, undefined, undefined, undefined, undefined, {
					allowedHosts: ['example.com', 'api.example.com'],
					blockedHosts: ['malicious.com', 'phishing.com'],
				});
				fixture.configuration.updateRootConfig({
					sandbox: {
						enabled: 'on', allowNetwork: true, allowLocalNetwork: true,
						...(localHosts ? { allowedNetworkDomains: localHosts, deniedNetworkDomains: localHosts } : {}),
					}
				});
				store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
				assert.deepStrictEqual(fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig?.userPolicy?.network), [{
					allowOutbound: true,
					allowLocalNetwork: true,
					allowedHosts: ['example.com', 'api.example.com'],
					blockedHosts: ['malicious.com', 'phishing.com'],
				}]);
			}
		});

		test(`${kind} sends the managed allowlist and combined blocklists in the SDK update`, async () => {
			const fixture = setup(kind, true, true, false, undefined, undefined, undefined, undefined, {
				allowedHosts: ['api.example.com'],
				blockedHosts: ['managed.blocked'],
			});
			fixture.configuration.updateRootConfig({
				sandbox: {
					enabled: 'on',
					allowedNetworkDomains: ['*.example.com'],
					deniedNetworkDomains: ['local.blocked'],
				}
			});
			store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
			assert.deepStrictEqual(fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig?.userPolicy?.network), [{
				allowedHosts: ['api.example.com'],
				blockedHosts: ['local.blocked', 'managed.blocked'],
			}]);
		});

		test(`${kind} ignores a disjoint local allowlist without adding a wildcard block`, async () => {
			const fixture = setup(kind, true, true, false, undefined, undefined, undefined, undefined, {
				allowedHosts: ['managed.example'],
			});
			fixture.configuration.updateRootConfig({
				sandbox: {
					enabled: 'on', allowedNetworkDomains: ['local.example'],
				}
			});
			store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
			assert.deepStrictEqual(fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig?.userPolicy?.network), [{
				allowedHosts: ['managed.example'], blockedHosts: [],
			}]);
		});

		test(`${kind} ignores local allowed hosts when the managed allowlist is empty`, async () => {
			const fixture = setup(kind, true, true, false, undefined, undefined, undefined, undefined, { allowedHosts: [] });
			fixture.configuration.updateRootConfig({
				sandbox: {
					enabled: 'on', allowNetwork: true, allowedNetworkDomains: ['local.example'],
				}
			});
			store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
			assert.deepStrictEqual(fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig?.userPolicy?.network), [{
				allowOutbound: true,
			}]);
		});

		for (const [key, field] of [
			['authenticateGit', 'git'],
			['authenticateGh', 'gh'],
		] as const) {
			test(`${kind} applies managed ${field} authentication denial and preserves local restrictions`, async () => {
				for (const local of [undefined, false, true]) {
					for (const managed of [undefined, false, true]) {
						const fixture = setup(kind, true, true, false, undefined, undefined, { auth: { [field]: managed } });
						fixture.configuration.updateRootConfig({ sandbox: { enabled: 'on', ...(local !== undefined ? { [key]: local } : {}) } });
						store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
						assert.deepStrictEqual({
							applied: fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig?.auth),
							stored: fixture.configuration.getRootConfigValues()?.sandbox,
						}, {
							applied: [{ git: true, gh: true, [field]: managed === false ? false : local ?? true }],
							stored: { enabled: 'on', ...(local !== undefined ? { [key]: local } : {}) },
						});
					}
				}
			});
		}

		for (const [format, error] of [
			['structured', Object.assign(new Error('Managed sandbox conflict'), { data: { code: 'managed_sandbox_policy_conflict' } })],
			['message', new Error('Sandbox configuration update violates managed policy. Contact your administrator for more information.')],
			['wrapped message', new Error('Request session.options.update failed with message: Sandbox configuration update violates managed policy. Contact your administrator for more information.')],
		] as const) {
			test(`${kind} tolerates a ${format} sandbox conflict without publishing the rejected state`, async () => {
				const fixture = setup(kind, true, false, false, undefined, error);
				fixture.configuration.setChatSandboxEnabled({ session: fixture.owner, chat: buildDefaultChatUri(fixture.owner) }, true);

				store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));

				assert.deepStrictEqual({
					disconnected: fixture.disconnected,
					published: fixture.sandboxState?.enabled,
					conflict: fixture.sandboxState?.error?.message,
					broadcast: fixture.sandboxState?.error !== undefined && hasKey(fixture.sandboxState.error, { id: true }),
					applied: fixture.updates.filter(update => update.sandboxConfig),
					warnings: fixture.logService.warnings,
					loggedSuccess: fixture.logService.infos.some(message => message.includes('Applied SDK sandboxConfig')),
				}, {
					disconnected: false,
					published: true,
					conflict: error.message,
					broadcast: true,
					applied: [],
					warnings: [{
						message: '[Copilot:sess-1] SDK sandboxConfig update conflicts with managed policy; continuing with the runtime\'s existing sandbox configuration',
						args: [error],
					}],
					loggedSuccess: false,
				});
			});
		}

		test(`${kind} still rejects unrelated sandbox update errors`, async () => {
			const error = Object.assign(new Error('Sandbox update transport failed'), { data: { code: 'connection_closed' } });
			const fixture = setup(kind, true, false, false, undefined, error);
			await assert.rejects(() => fixture.launcher.launch(fixture.plan, fixture.runtime), error);
			assert.deepStrictEqual({ disconnected: fixture.disconnected, published: fixture.sandboxState }, {
				disconnected: true, published: undefined,
			});
		});

		test(`${kind} sends resolved outbound denial and preserves local bypass restrictions`, async () => {
			const fixture = setup(kind, true, true, true, false);
			fixture.configuration.updateRootConfig({ sandbox: { enabled: 'off', allowNetwork: true, allowUnsandboxedCommands: false } });
			store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
			fixture.captured?.events?.onEvent?.({
				id: 'enforced', parentId: null, timestamp: '2026-01-01T00:00:00Z', type: 'session.managed_settings_enforced', ephemeral: true,
				data: { action: 'bypass_permissions_blocked', setting: 'sandbox.enabled', failClosed: false, message: 'Sandbox required' },
			});
			assert.deepStrictEqual({
				applied: fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig),
				policy: fixture.configuration.getSessionSandboxPolicy(fixture.owner),
				stored: fixture.configuration.getRootConfigValues()?.sandbox,
			}, {
				applied: [{ enabled: true, addCurrentWorkingDirectory: true, allowBypass: false, auth: { git: true, gh: true }, userPolicy: { filesystem: { readonlyPaths: [appBundleRoot, URI.file('/session-data/sess-1/attachments').fsPath] }, network: { allowOutbound: false } } }],
				policy: { enabled: true, allowBypass: false, allowOutbound: false },
				stored: { enabled: 'off', allowNetwork: true, allowUnsandboxedCommands: false },
			});
		});

		test(`${kind} applies local network denial without widening local restrictions`, async () => {
			for (const local of [false, true]) {
				for (const managed of [undefined, false, true]) {
					const fixture = setup(kind, true, true, false, undefined, undefined, undefined, managed);
					fixture.configuration.updateRootConfig({ sandbox: { enabled: 'on', allowLocalNetwork: local } });
					store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
					assert.deepStrictEqual(
						fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig?.userPolicy?.network?.allowLocalNetwork),
						[managed === false ? false : local],
					);
				}
			}
		});

		for (const [key, managedValue] of [['sandboxMcpServers', true], ['sandboxLspServers', true], ['allowDevToolAccess', false]] as const) {
			test(`${kind} applies the ${key} floor before completing launch`, async () => {
				for (const local of [false, true]) {
					for (const managed of [undefined, false, true]) {
						const fixture = setup(kind, true, true, false, undefined, undefined, { [key]: managed });
						fixture.configuration.updateRootConfig({ sandbox: { enabled: 'on', [key]: local } });
						store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
						assert.deepStrictEqual(
							fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig?.[key]),
							[managed === managedValue ? managedValue : local],
						);
					}
				}
			});
		}

		for (const selection of ['on', 'off']) {
			test(`${kind} applies SDK sandbox ${selection} when the custom terminal tool is enabled`, async () => {
				const fixture = setup(kind);
				fixture.configuration.updateRootConfig({ [CopilotCliConfigKey.EnableCustomTerminalTool]: true });
				fixture.configuration.updateSessionConfig(fixture.owner, { sandboxEnabled: selection });
				const engine = new class extends mock<TerminalSandboxEngine>() {
					override async isEnabled(): Promise<boolean> { return false; }
				}();
				const shellManager = new class extends mock<ShellManager>() {
					override async getResolvedExecutable(): Promise<string> { return '/bin/bash'; }
					override getOrCreateSandboxEngine(): TerminalSandboxEngine { return engine; }
				}();

				store.add(await fixture.launcher.launch({ ...fixture.plan, shellManager }, fixture.runtime));

				assert.deepStrictEqual(fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig?.enabled), [selection === 'on']);
				if (process.platform === 'win32') {
					assert.deepStrictEqual(fixture.captured?.tools?.definitions?.filter(tool => tool.name === 'bash' || tool.name === 'powershell'), []);
				}
			});
		}

		test(`${kind} applies a persistent off selection after the authoritative startup snapshot`, async () => {
			const fixture = setup(kind);
			store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
			assert.deepStrictEqual({
				updates: fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig?.enabled),
				published: fixture.sandboxState,
			}, { updates: [false], published: { enabled: false } });
		});

		for (const allowBypass of [false, true]) {
			test(`${kind} discards off before applying an org-managed floor with bypass ${allowBypass}`, async () => {
				const fixture = setup(kind, true, true, allowBypass);
				store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
				fixture.configuration.setSessionSandboxPolicy(fixture.owner, { enabled: false, allowBypass: false });
				assert.deepStrictEqual({
					applied: fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig?.enabled),
					stored: fixture.configuration.getSessionConfigValues(fixture.owner)?.sandboxEnabled,
				}, { applied: [true], stored: 'on' });
			});
		}
	}

	for (const kind of ['create', 'resume'] as const) {
		for (const available of ['selection', 'root', 'policy'] as const) {
			test(`${kind} continues with available ${available} when the runtime snapshot is missing`, async () => {
				const fixture = setup(kind, false);
				if (available === 'root') {
					fixture.configuration.updateSessionConfig(fixture.owner, { sandboxEnabled: 'default' });
				} else if (available === 'policy') {
					fixture.configuration.setSessionSandboxPolicy(fixture.owner, { enabled: true, allowBypass: false });
				}
				store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
				assert.deepStrictEqual({
					disconnected: fixture.disconnected,
					applied: fixture.updates.filter(update => update.sandboxConfig).map(update => update.sandboxConfig?.enabled),
					errors: fixture.logService.errors,
				}, {
					disconnected: false,
					applied: [available !== 'selection'],
					errors: ['[Copilot:sess-1] Copilot runtime did not report its resolved managed settings; continuing with available sandbox configuration'],
				});
			});
		}
	}

	test('runtime rejection discards an off attempt even when options RPC reports success', async () => {
		const fixture = setup('create');
		store.add(await fixture.launcher.launch(fixture.plan, fixture.runtime));
		fixture.captured?.events?.onEvent?.({
			id: 'enforced', parentId: null, timestamp: '2026-01-01T00:00:00Z', type: 'session.managed_settings_enforced', ephemeral: true,
			data: { action: 'bypass_permissions_blocked', setting: 'sandbox.enabled', failClosed: false, message: 'Sandbox required' },
		});
		assert.strictEqual(fixture.configuration.getSessionConfigValues(fixture.owner)?.sandboxEnabled, 'on');
	});
});

/**
 * Covers the BYOK provider/model synthesis the launcher feeds into
 * `createSession` / `resumeSession`. The first four tests pin the gating and
 * graceful-degradation branches plus the exact SDK config shape using a real
 * {@link ByokLmBridgeRegistry} and a counting proxy thunk (no real proxy). The
 * last test wires the synthesized config straight into a live
 * {@link ByokLmProxyService} and POSTs at it, proving the launcher's output is
 * consumable end-to-end: provider `baseUrl` + `Bearer <nonce>.<sessionId>` +
 * `model = id` route through the proxy to the renderer bridge.
 */
suite('synthesizeByokSessionConfig', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const sessionId = 'sess-1';
	const log = new NullLogService();

	/**
	 * A bridge connection that pushes `models` as its snapshot synchronously when
	 * the registry subscribes; `chat` is scripted (unused by most tests).
	 */
	function connectionOf(models: IByokLmModelInfo[], chat: IByokLmBridgeConnection['chat'] = async () => ({ output: [] })): IByokLmBridgeConnection {
		const emitter = store.add(new Emitter<IByokLmModelInfo[]>({
			onDidAddFirstListener: () => emitter.fire(models),
		}));
		return { chat, onDidChangeModels: emitter.event, onDidDelta: Event.None };
	}

	/** A fake proxy handle plus a `startProxy` thunk that records its call count. */
	function countingProxy() {
		let starts = 0;
		const handle: IByokLmProxyHandle = {
			baseUrl: 'http://127.0.0.1:1',
			nonce: 'NONCE',
			providerBaseUrl: vendor => `http://127.0.0.1:1/v/${vendor}`,
			dispose: () => { },
		};
		return {
			get starts() { return starts; },
			startProxy: async () => { starts++; return handle; },
		};
	}

	test('returns empty and never starts the proxy when no bridge is active', async () => {
		const registry = new ByokLmBridgeRegistry();
		const proxy = countingProxy();

		const config = await synthesizeByokSessionConfig(sessionId, registry, proxy.startProxy, log);

		assert.deepStrictEqual(config, {});
		assert.strictEqual(proxy.starts, 0);
	});

	test('returns empty and never starts the proxy when the bridge reports no models', async () => {
		const registry = new ByokLmBridgeRegistry();
		const registration = registry.register('client-1', connectionOf([]));
		const proxy = countingProxy();

		const config = await synthesizeByokSessionConfig(sessionId, registry, proxy.startProxy, log);
		registration.dispose();

		assert.deepStrictEqual(config, {});
		assert.strictEqual(proxy.starts, 0);
	});

	test('returns empty and never starts the proxy for a window that never pushes a snapshot', async () => {
		const registry = new ByokLmBridgeRegistry();
		// A window connected without a BYOK handler never pushes, so it stays
		// non-serving and contributes no models.
		const registration = registry.register('client-1', { chat: async (): Promise<IByokLmChatResult> => ({ output: [] }), onDidChangeModels: Event.None, onDidDelta: Event.None });
		const proxy = countingProxy();

		const config = await synthesizeByokSessionConfig(sessionId, registry, proxy.startProxy, log);
		registration.dispose();

		assert.deepStrictEqual(config, {});
		assert.strictEqual(proxy.starts, 0);
	});

	test('synthesizes deduped providers and per-model config from the active bridge', async () => {
		const registry = new ByokLmBridgeRegistry();
		const registration = registry.register('client-1', connectionOf([
			{ vendor: 'acme', id: 'claude', name: 'Acme Claude', maxContextWindowTokens: 200000, maxPromptTokens: 32000, maxOutputTokens: 4000, supportsVision: true },
			{ vendor: 'acme', id: 'gpt', name: undefined, maxContextWindowTokens: undefined, supportsVision: false },
			{ vendor: 'globex', id: 'llama', name: 'Globex Llama' },
		]));
		const proxy = countingProxy();

		const config = await synthesizeByokSessionConfig(sessionId, registry, proxy.startProxy, log);
		registration.dispose();

		assert.strictEqual(proxy.starts, 1);
		assert.deepStrictEqual(config, {
			providers: [
				{ name: 'acme', type: 'openai', wireApi: 'responses', baseUrl: 'http://127.0.0.1:1/v/acme', bearerToken: 'NONCE.sess-1' },
				{ name: 'globex', type: 'openai', wireApi: 'responses', baseUrl: 'http://127.0.0.1:1/v/globex', bearerToken: 'NONCE.sess-1' },
			],
			models: [
				{ id: 'claude', provider: 'acme', modelId: 'claude', name: 'Acme Claude', maxContextWindowTokens: 200000, maxPromptTokens: 32000, maxOutputTokens: 4000, capabilities: { supports: { vision: true } } },
				{ id: 'gpt', provider: 'acme', modelId: 'gpt', capabilities: { supports: { vision: false } } },
				{ id: 'llama', provider: 'globex', modelId: 'llama', name: 'Globex Llama' },
			],
		});
	});

	test('preserves provider groups when models share a vendor and id', async () => {
		const registry = new ByokLmBridgeRegistry();
		const registration = registry.register('client-1', connectionOf([
			{ vendor: 'google', id: 'gemini-2.5-pro', modelIdentifier: 'google/Gemini Personal/gemini-2.5-pro' },
			{ vendor: 'google', id: 'gemini-2.5-pro', modelIdentifier: 'google/Gemini Work/gemini-2.5-pro' },
		]));
		const proxy = countingProxy();

		const config = await synthesizeByokSessionConfig(sessionId, registry, proxy.startProxy, log);
		registration.dispose();

		assert.deepStrictEqual(config.models, [
			{ id: 'Gemini Personal/gemini-2.5-pro', provider: 'google', modelId: 'gemini-2.5-pro' },
			{ id: 'Gemini Work/gemini-2.5-pro', provider: 'google', modelId: 'gemini-2.5-pro' },
		]);
	});

	test('keeps canonical GPT-6 and newer model ids separate from grouped routing ids', async () => {
		const registry = new ByokLmBridgeRegistry();
		const registration = registry.register('client-1', connectionOf([
			{ vendor: 'openai', id: 'gpt-6.1-sol', modelIdentifier: 'openai/Work/gpt-6.1-sol' },
			{ vendor: 'openai', id: 'gpt-7', modelIdentifier: 'openai/Personal/gpt-7' },
			{ vendor: 'openai', id: 'gpt-10.2', modelIdentifier: 'openai/Future/gpt-10.2' },
		]));
		const proxy = countingProxy();
		try {
			const config = await synthesizeByokSessionConfig(sessionId, registry, proxy.startProxy, log);
			assert.deepStrictEqual(config.models, [
				{ id: 'Work/gpt-6.1-sol', provider: 'openai', modelId: 'gpt-6.1-sol' },
				{ id: 'Personal/gpt-7', provider: 'openai', modelId: 'gpt-7' },
				{ id: 'Future/gpt-10.2', provider: 'openai', modelId: 'gpt-10.2' },
			]);
		} finally {
			registration.dispose();
		}
	});

	test('synthesized provider config routes through a live proxy to the bridge', async () => {
		const registry = new ByokLmBridgeRegistry();
		let captured: IByokLmChatRequest | undefined;
		const registration = registry.register('client-1', connectionOf(
			[{ vendor: 'acme', id: 'claude' }],
			async (request) => {
				captured = request;
				return { output: [{ type: 'message', content: [{ type: 'text', text: 'hello from byok' }] }] };
			},
		));
		const service = new ByokLmProxyService(log, registry);
		let handle: IByokLmProxyHandle | undefined;

		const config = await synthesizeByokSessionConfig(sessionId, registry, async () => (handle = await service.start()), log);
		const provider = config.providers![0];
		const model = config.models![0];
		try {
			const response = await fetch(`${provider.baseUrl}/responses`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${provider.bearerToken}` },
				body: JSON.stringify({ model: model.id, input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] }] }),
			});
			assert.strictEqual(response.status, 200);
			const text = await response.text();
			assert.ok(text.includes('hello from byok'), `expected content in SSE: ${text}`);
		} finally {
			handle?.dispose();
			registration.dispose();
			service.dispose();
		}
		assert.strictEqual(captured?.vendor, 'acme');
		assert.strictEqual(captured?.modelId, 'claude');
	});

	test('reads the latest pushed snapshot from the registry cache', async () => {
		const registry = new ByokLmBridgeRegistry();
		const emitter = store.add(new Emitter<IByokLmModelInfo[]>());
		const registration = registry.register('client-1', {
			chat: async (): Promise<IByokLmChatResult> => ({ output: [] }),
			onDidChangeModels: emitter.event,
			onDidDelta: Event.None,
		});
		const proxy = countingProxy();

		// The window starts serving-but-empty, then pushes a model; the resolved
		// config reflects the latest cached push with no renderer round-trip.
		emitter.fire([]);
		emitter.fire([{ vendor: 'acme', id: 'claude', name: 'Acme Claude' }]);

		const config = await synthesizeByokSessionConfig(sessionId, registry, proxy.startProxy, log);
		registration.dispose();

		assert.deepStrictEqual(config.models, [{ id: 'claude', provider: 'acme', modelId: 'claude', name: 'Acme Claude' }]);
	});
});

suite('mergeByokSessionConfig', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('adds and updates BYOK entries without withdrawing registered ones', () => {
		const acme = { name: 'acme', type: 'openai' as const, wireApi: 'responses' as const, baseUrl: 'http://127.0.0.1:1/v/acme', bearerToken: 'nonce.sess-1' };
		const other = { ...acme, name: 'other', baseUrl: 'http://127.0.0.1:1/v/other' };
		const claude = { id: 'claude', provider: 'acme', maxPromptTokens: 1000 };
		const gpt = { id: 'gpt', provider: 'other' };
		const registered = { providers: [acme], models: [claude] };

		assert.deepStrictEqual({
			unchanged: mergeByokSessionConfig(registered, registered),
			emptyCurrent: mergeByokSessionConfig(registered, {}),
			partialCurrent: mergeByokSessionConfig({ providers: [acme, other], models: [claude, gpt] }, { providers: [acme], models: [claude] }),
			added: mergeByokSessionConfig(registered, { providers: [other], models: [gpt] }),
			updated: mergeByokSessionConfig(registered, { providers: [acme], models: [{ ...claude, maxPromptTokens: 2000 }] }),
			fromNothing: mergeByokSessionConfig({}, registered),
		}, {
			unchanged: undefined,
			emptyCurrent: undefined,
			partialCurrent: undefined,
			added: { providers: [acme, other], models: [claude, gpt] },
			updated: { providers: [acme], models: [{ ...claude, maxPromptTokens: 2000 }] },
			fromNothing: registered,
		});
	});
});

suite('composeByokSessionConfig', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const acme = { name: 'acme', type: 'openai' as const, wireApi: 'responses' as const, baseUrl: 'http://127.0.0.1:1/v/acme', bearerToken: 'nonce.sess-1' };
	const claude = { id: 'claude', provider: 'acme' };
	const mai = createSentinelContribution([MAI_ROW]);
	const exampleRow = { ...MAI_ROW, id: 'example-coder', name: 'Example Coder', familyId: 'example-coder-local', contentId: 'example-content-1', active: false };
	const maiAndExample = createSentinelContribution([MAI_ROW, exampleRow]);
	const empty = createSentinelContribution([]);

	test('keeps external BYOK additive while on-device rows are replaced by the current contribution', () => {
		const launched = withLocalModelSessionConfig({ providers: [acme], models: [claude] }, mai);
		assert.deepStrictEqual({
			launched,
			launchedWithoutBYOK: withLocalModelSessionConfig({}, mai),
			launchedWithoutProvider: withLocalModelSessionConfig({ providers: [acme], models: [claude] }, undefined),
			launchedWithEmptyContribution: withLocalModelSessionConfig({}, empty),
			unchanged: composeByokSessionConfig(launched, { providers: [acme], models: [claude] }, mai),
			// The renderer transiently reports nothing: external BYOK is kept, the on-device row too.
			externalWithdrawn: composeByokSessionConfig(launched, {}, mai),
			rowAdded: composeByokSessionConfig(launched, { providers: [acme], models: [claude] }, maiAndExample),
			// The model was removed: its row is withdrawn, external BYOK is kept.
			rowsWithdrawn: composeByokSessionConfig(launched, {}, empty),
			// Only the provider registers the sentinel; a renderer vendor of that name is ignored.
			spoofedSentinel: composeByokSessionConfig(launched, { providers: [{ ...acme, name: 'vscode-on-device' }], models: [{ id: 'other', provider: 'vscode-on-device' }] }, mai),
			withoutProviderIsAdditiveMerge: composeByokSessionConfig(launched, {}, undefined),
		}, {
			launched: { providers: [acme, ...mai.providers], models: [claude, ...mai.models] },
			launchedWithoutBYOK: mai,
			launchedWithoutProvider: { providers: [acme], models: [claude] },
			launchedWithEmptyContribution: {},
			unchanged: undefined,
			externalWithdrawn: undefined,
			rowAdded: { providers: [acme, ...maiAndExample.providers], models: [claude, ...maiAndExample.models] },
			rowsWithdrawn: { providers: [acme], models: [claude] },
			spoofedSentinel: undefined,
			withoutProviderIsAdditiveMerge: undefined,
		});
	});

	test('replaces registered model sources on every sync, so a removed source or a revoked key is withdrawn', () => {
		const withKey = { providers: [{ name: 'modelsource~0123456789abcdef', type: 'openai' as const, wireApi: 'completions' as const, baseUrl: 'https://models.example.test/v1', apiKey: 'key-1' }], models: [{ id: 'gpt-x', provider: 'modelsource~0123456789abcdef' }] };
		const rotated = { providers: [{ ...withKey.providers[0], apiKey: 'key-2' }], models: withKey.models };
		const none = { providers: [], models: [] };
		const launched = withLocalModelSessionConfig({ providers: [acme], models: [claude] }, undefined, withKey);
		assert.deepStrictEqual({
			launched,
			unchanged: composeByokSessionConfig(launched, { providers: [acme], models: [claude] }, undefined, withKey),
			rotated: composeByokSessionConfig(launched, {}, undefined, rotated),
			removed: composeByokSessionConfig(launched, {}, undefined, none),
			// Only the agent registers model source providers; a renderer vendor of that shape is dropped.
			spoofed: composeByokSessionConfig(launched, { providers: [{ ...acme, name: 'modelsource~fedcba9876543210' }], models: [{ id: 'other', provider: 'modelsource~fedcba9876543210' }] }, undefined, withKey),
		}, {
			launched: { providers: [acme, ...withKey.providers], models: [claude, ...withKey.models] },
			unchanged: undefined,
			rotated: { providers: [acme, ...rotated.providers], models: [claude, ...rotated.models] },
			removed: { providers: [acme], models: [claude] },
			spoofed: undefined,
		});
	});

	test('resolves the direct family from the provider-qualified selection id', () => {
		const provider = store.add(new FakeLocalModelProvider([MAI_ROW]));
		assert.deepStrictEqual([
			findLocalModelDirectFamily(provider, 'vscode-on-device/mai-code-1.1-flash'),
			findLocalModelDirectFamily(provider, 'mai-code-1.1-flash-local'),
			findLocalModelDirectFamily(provider, 'auto'),
			findLocalModelDirectFamily(provider, undefined),
			findLocalModelDirectFamily(undefined, 'vscode-on-device/mai-code-1.1-flash'),
		], ['mai-code-1.1-flash-local', undefined, undefined, undefined, undefined]);
	});
});

/**
 * Covers the launcher's lazy memoization and disposal of the shared BYOK proxy
 * handle: concurrent launches share one bind, and
 * {@link CopilotSessionLauncher.disposeByokProxyHandle} (called by the agent
 * after the runtime subprocess stops) releases it so the next launch mints a
 * fresh nonce.
 */
suite('CopilotSessionLauncher BYOK proxy lifecycle', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const sessionId = 'sess-1';

	/**
	 * A bridge connection that pushes `models` as its snapshot synchronously when
	 * the registry subscribes; the backing emitter is owned by `store`.
	 */
	function connectionOf(store: DisposableStore, models: IByokLmModelInfo[]): IByokLmBridgeConnection {
		const emitter = store.add(new Emitter<IByokLmModelInfo[]>({
			onDidAddFirstListener: () => emitter.fire(models),
		}));
		return { chat: async (): Promise<IByokLmChatResult> => ({ output: [] }), onDidChangeModels: emitter.event, onDidDelta: Event.None };
	}

	/** A fake proxy service whose handles carry a unique nonce per `start()`. */
	function fakeProxyService() {
		let starts = 0;
		let disposes = 0;
		const service: IByokLmProxyService = {
			_serviceBrand: undefined,
			onDidCapTools: Event.None,
			start: async (): Promise<IByokLmProxyHandle> => {
				const nonce = `NONCE-${++starts}`;
				return {
					baseUrl: 'http://127.0.0.1:1',
					nonce,
					providerBaseUrl: vendor => `http://127.0.0.1:1/v/${vendor}`,
					dispose: () => { disposes++; },
				};
			},
			dispose: () => { },
		};
		return { service, get starts() { return starts; }, get disposes() { return disposes; } };
	}

	function createLauncher(store: DisposableStore, proxy: IByokLmProxyService, registry: IByokLmBridgeRegistry, byokModelsEnabled?: boolean): CopilotSessionLauncher {
		const services = new ServiceCollection();
		services.set(ILogService, new NullLogService());
		services.set(IByokLmProxyService, proxy);
		services.set(IByokLmBridgeRegistry, registry);
		services.set(IAgentConfigurationService, {
			_serviceBrand: undefined,
			getRootValue: (_schema: unknown, key: string) => key === AgentHostByokModelsEnabledConfigKey ? byokModelsEnabled : undefined,
		} as unknown as IAgentConfigurationService);
		// The launcher's other dependencies are unused by the BYOK path and
		// resolve to `undefined` under the non-strict InstantiationService.
		const instantiationService = store.add(new InstantiationService(services));
		return instantiationService.createInstance(CopilotSessionLauncher);
	}

	test('memoizes the handle, and disposeByokProxyHandle releases it so the next launch mints a fresh nonce', async () => {
		const store = new DisposableStore();
		const proxy = fakeProxyService();
		const registry = new ByokLmBridgeRegistry();
		store.add(registry.register('client-1', connectionOf(store, [{ vendor: 'acme', id: 'claude' }])));
		const launcher = createLauncher(store, proxy.service, registry);
		const resolve = () => launcher.resolveByokSessionConfig(sessionId);

		const first = await resolve();
		const second = await resolve();
		assert.strictEqual(proxy.starts, 1, 'subsequent launches share the memoized bind');
		assert.strictEqual(first.providers![0].bearerToken, second.providers![0].bearerToken, 'the shared bind reuses one nonce');

		await launcher.disposeByokProxyHandle();
		await launcher.disposeByokProxyHandle();
		assert.strictEqual(proxy.disposes, 1, 'the handle is released exactly once and disposal is idempotent');

		const third = await resolve();
		assert.strictEqual(proxy.starts, 2, 'a fresh bind is minted after disposal');
		assert.notStrictEqual(third.providers![0].bearerToken, first.providers![0].bearerToken, 'the fresh bind carries a new nonce');

		store.dispose();
	});

	test('does not synthesize BYOK session config while root configuration disables it', async () => {
		const store = disposables.add(new DisposableStore());
		const proxy = fakeProxyService();
		const registry = new ByokLmBridgeRegistry();
		store.add(registry.register('client-1', connectionOf(store, [{ vendor: 'acme', id: 'claude' }])));
		const launcher = createLauncher(store, proxy.service, registry, false);

		const config = await launcher.resolveByokSessionConfig(sessionId);
		assert.deepStrictEqual({ config, proxyStarts: proxy.starts }, { config: {}, proxyStarts: 0 });
	});

	test('a resume waits for the renderer to report the BYOK model its session ran on, and only then (#351155)', async () => {
		const store = disposables.add(new DisposableStore());
		const snapshots = store.add(new Emitter<IByokLmModelInfo[]>());
		const registry = new ByokLmBridgeRegistry();
		// A chat restored during startup: the renderer is connected, but its extensions have not registered their BYOK models yet.
		store.add(registry.register('client-1', { chat: async (): Promise<IByokLmChatResult> => ({ output: [] }), onDidChangeModels: snapshots.event, onDidDelta: Event.None }));
		snapshots.fire([]);
		// Each launch opens its SDK session through a fake client that records the call and the BYOK models it registers.
		const sdkCalls: { launch: string; method: string; byokModels: string[] }[] = [];
		const launch = async (name: string, launcher: CopilotSessionLauncher, plan: { kind: 'create'; model: ModelSelection } | { kind: 'resume'; fallback: { model: ModelSelection } }) => {
			const client = returningSession(upcastPartial<CopilotSession>({
				sessionId: name, on: () => () => { }, disconnect: async () => { },
				rpc: upcastPartial<CopilotSession['rpc']>({ agent: upcastPartial<CopilotSession['rpc']['agent']>(emptyAgentCatalog), options: { update: async () => ({ success: true }) } }),
			}), (config, method) => sdkCalls.push({ launch: name, method, byokModels: (config?.inference?.models ?? []).map(model => `${model.provider}/${model.id}`) }));
			store.add(await launcher.launch({
				client, sessionId: name, workingDirectory: testWorkingDirectory, resolvedAgentName: undefined,
				snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
				activeClientToolSet: new ActiveClientToolSet(), shellManager: undefined,
				githubCredentials: CopilotGitHubSessionCredentials.fromToken('token'),
				...plan,
			}, testRuntime));
		};
		const launcherWith = (byokModelsEnabled: boolean) => createTestLauncher(undefined, { [AgentHostByokModelsEnabledConfigKey]: byokModelsEnabled }, undefined, undefined, undefined, undefined, undefined, undefined, undefined, { registry, proxyService: fakeProxyService().service });
		const launcher = launcherWith(true);
		const byokModel = { id: 'acme/Pool/claude' };

		const resumed = launch('byokModel', launcher, { kind: 'resume', fallback: { model: byokModel } });
		// These open their SDK session at once: only a resume has a model the runtime insists on, and only a BYOK one
		// comes from the renderer. They start after the BYOK resume, which would have opened its own by now had it not waited.
		await launch('create', launcher, { kind: 'create', model: byokModel });
		await launch('copilotModel', launcher, { kind: 'resume', fallback: { model: { id: 'gpt-5' } } });
		await launch('onDeviceModel', launcher, { kind: 'resume', fallback: { model: { id: 'vscode-on-device/mai-code-1.1-flash' } } });
		await launch('byokDisabled', launcherWith(false), { kind: 'resume', fallback: { model: byokModel } });
		const beforeModelReported = [...sdkCalls];
		snapshots.fire([{ vendor: 'acme', id: 'claude', modelIdentifier: 'acme/Pool/claude' }]);
		await resumed;

		assert.deepStrictEqual({ beforeModelReported, afterModelReported: sdkCalls.slice(beforeModelReported.length) }, {
			beforeModelReported: [
				{ launch: 'create', method: 'createSession', byokModels: [] },
				{ launch: 'copilotModel', method: 'resumeSession', byokModels: [] },
				{ launch: 'onDeviceModel', method: 'resumeSession', byokModels: [] },
				{ launch: 'byokDisabled', method: 'resumeSession', byokModels: [] },
			],
			afterModelReported: [{ launch: 'byokModel', method: 'resumeSession', byokModels: ['acme/Pool/claude'] }],
		});
	});

});

suite('CopilotSessionLauncher runtime-default tool search', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const kind of ['create', 'resume'] as const) {
		test(`preserves the client tool-search choice without pinning a model on ${kind}`, async () => {
			const search = { name: CLIENT_TOOL_SEARCH_REFERENCE_NAME, inputSchema: { type: 'object' as const, properties: {} } };
			const cases = [
				{ name: 'enabled', tools: [search], values: {} },
				{ name: 'no-client', tools: [], values: {} },
				{ name: 'disabled', tools: [{ name: 'client_tool', inputSchema: { type: 'object' as const, properties: {} } }], values: {} },
				{ name: 'filtered', tools: [search], values: { modelCapabilityOverrides: { '*': { excludedTools: ['custom:toolSearch'] } } } },
				{ name: 'app-tool', tools: [withAgentToolOrigin(search, 'mcpApp')], values: {} },
				{ name: 'unsupported-family', tools: [search], values: { modelCapabilityOverrides: { '*': { family: 'preview-model-x' } } } },
			];
			const results = [];
			for (const scenario of cases) {
				let captured: CreateSessionOptions | ResumeSessionOptions | undefined;
				const active: Record<string, boolean | undefined> = {};
				const client = returningSession(upcastPartial<CopilotSession>({
					sessionId: 'default-model', on: () => () => { }, disconnect: async () => { },
					rpc: upcastPartial<CopilotSession['rpc']>({ agent: upcastPartial<CopilotSession['rpc']['agent']>(emptyAgentCatalog), options: { update: async () => ({ success: true }) } }),
				}), config => { captured = config; });
				const base = {
					client, sessionId: 'default-model', workingDirectory: testWorkingDirectory, resolvedAgentName: undefined,
					snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: scenario.tools, plugins: [], mcpServers: {} },
					activeClientToolSet: new ActiveClientToolSet(), shellManager: undefined,
					githubCredentials: CopilotGitHubSessionCredentials.fromToken('token'),
				};
				const plan: CopilotSessionLaunchPlan = kind === 'create'
					? { ...base, kind, model: undefined }
					: { ...base, kind, fallback: { model: undefined } };
				store.add(await createTestLauncher(undefined, scenario.values).launch(plan, {
					...testRuntime,
					createClientSdkTools: enabled => { active.client = enabled; return []; },
					createServerSdkTools: enabled => { active.server = enabled; return []; },
					configureClientTools: configuration => { active.configured = configuration.toolSearchActive; },
				}));
				results.push({ name: scenario.name, model: captured?.model, toolSearch: captured?.tools?.search, ...active });
			}
			assert.deepStrictEqual(results, [
				{ name: 'enabled', model: undefined, toolSearch: { enabled: true, deferThreshold: 1 }, client: true, server: true, configured: true },
				{ name: 'no-client', model: undefined, toolSearch: undefined, client: false, server: false, configured: false },
				...['disabled', 'filtered', 'app-tool'].map(name => ({
					name, model: undefined, toolSearch: { enabled: false }, client: false, server: false, configured: false,
				})),
				{ name: 'unsupported-family', model: undefined, toolSearch: { enabled: true, deferThreshold: 1 }, client: true, server: true, configured: true },
			]);
		});

		test(`defers a registered model source's tools only past the OpenAI-compatible limit, omits Responses reasoning summaries, and asks an adaptively thinking model for high effort, on ${kind}`, async () => {
			const search = { name: CLIENT_TOOL_SEARCH_REFERENCE_NAME, inputSchema: { type: 'object' as const, properties: {} } };
			const provider = { name: 'modelsource~0123456789abcdef', type: 'openai' as const, wireApi: 'responses' as const, baseUrl: 'https://api.openai.com/v1', apiKey: 'key-1' };
			const sourceModel = `${provider.name}/gpt-5`;
			const adaptiveProvider = { name: 'modelsource~fedcba9876543210', type: 'anthropic' as const, baseUrl: 'https://api.anthropic.com', apiKey: 'key-1' };
			const adaptiveModel = `${adaptiveProvider.name}/claude`;
			const results = [];
			for (const model of [sourceModel, adaptiveModel, 'gpt-5']) {
				let captured: CreateSessionOptions | ResumeSessionOptions | undefined;
				const client = returningSession(upcastPartial<CopilotSession>({
					sessionId: 'model-source', on: () => () => { }, disconnect: async () => { },
					rpc: upcastPartial<CopilotSession['rpc']>({ agent: upcastPartial<CopilotSession['rpc']['agent']>(emptyAgentCatalog), options: { update: async () => ({ success: true }) } }),
				}), config => { captured = config; });
				const base = {
					client, sessionId: 'model-source', workingDirectory: testWorkingDirectory, resolvedAgentName: undefined,
					snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [search], plugins: [], mcpServers: {} },
					activeClientToolSet: new ActiveClientToolSet(), shellManager: undefined,
					githubCredentials: CopilotGitHubSessionCredentials.fromToken('token'),
					modelSources: (selected: string | undefined) => selected === sourceModel ? { providers: [provider], models: [{ id: 'gpt-5', provider: provider.name, modelId: 'gpt-5' }] }
						: selected === adaptiveModel ? { providers: [adaptiveProvider], models: [{ id: 'claude', provider: adaptiveProvider.name, modelId: 'claude', capabilities: { supports: { adaptive_thinking: 'required' as const } } }] }
							: { providers: [], models: [] },
				};
				const plan: CopilotSessionLaunchPlan = kind === 'create' ? { ...base, kind, model: { id: model } } : { ...base, kind, fallback: { model: { id: model } } };
				store.add(await createTestLauncher().launch(plan, testRuntime));
				results.push({ model, toolSearch: captured?.tools?.search, reasoningSummary: captured?.inference?.reasoningSummary, reasoningEffort: captured?.inference?.reasoningEffort });
			}
			assert.deepStrictEqual(results, [
				{ model: sourceModel, toolSearch: { enabled: true, deferThreshold: 128 }, reasoningSummary: 'none', reasoningEffort: undefined },
				// A resumed session keeps its effort until the model is selected again.
				{ model: adaptiveModel, toolSearch: { enabled: true, deferThreshold: 128 }, reasoningSummary: undefined, reasoningEffort: kind === 'create' ? 'high' : undefined },
				{ model: 'gpt-5', toolSearch: { enabled: true, deferThreshold: 1 }, reasoningSummary: undefined, reasoningEffort: undefined },
			]);
		});

		test(`opens on a model source's model whose source is unavailable ${kind === 'resume' ? 'with a keyless placeholder' : 'unselected'}, on ${kind}`, async () => {
			const sourceModel = 'modelsource~0123456789abcdef/org/model-1';
			let captured: CreateSessionOptions | ResumeSessionOptions | undefined;
			const client = returningSession(upcastPartial<CopilotSession>({
				sessionId: 'model-source', on: () => () => { }, disconnect: async () => { },
				rpc: upcastPartial<CopilotSession['rpc']>({ agent: upcastPartial<CopilotSession['rpc']['agent']>(emptyAgentCatalog), options: { update: async () => ({ success: true }) } }),
			}), config => { captured = config; });
			const base = {
				client, sessionId: 'model-source', workingDirectory: testWorkingDirectory, resolvedAgentName: undefined,
				snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
				activeClientToolSet: new ActiveClientToolSet(), shellManager: undefined,
				githubCredentials: CopilotGitHubSessionCredentials.fromToken('token'),
				modelSources: () => ({ providers: [], models: [] }),
			};
			const plan: CopilotSessionLaunchPlan = kind === 'create' ? { ...base, kind, model: { id: sourceModel } } : { ...base, kind, fallback: { model: { id: sourceModel } } };
			store.add(await createTestLauncher().launch(plan, testRuntime));
			assert.deepStrictEqual({ model: captured?.model, providers: captured?.inference?.providers, models: captured?.inference?.models }, kind === 'create'
				? { model: undefined, providers: undefined, models: undefined }
				// The runtime resumes on the journaled model, which needs its provider registered.
				: {
					model: undefined,
					providers: [{ name: 'modelsource~0123456789abcdef', type: 'openai', wireApi: 'completions', baseUrl: 'https://model-source-unavailable.invalid/v1' }],
					models: [{ id: 'org/model-1', provider: 'modelsource~0123456789abcdef', modelId: 'org/model-1' }],
				});
		});
	}
});

suite('CopilotSessionLauncher MCP skills', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const kind of ['create', 'resume'] as const) {
		for (const enabled of [undefined, false, true]) {
			test(`sets MCP_SKILLS to ${enabled ?? true} when ${enabled === undefined ? 'unset' : 'explicitly configured'} on ${kind}`, async () => {
				const launcher = createTestLauncher(undefined, enabled === undefined ? {} : { [AgentHostMcpSkillsEnabledConfigKey]: enabled });
				let captured: CreateSessionOptions | ResumeSessionOptions | undefined;
				const client = returningSession(upcastPartial<CopilotSession>({
					sessionId: 'skills-session', on: () => () => { }, disconnect: async () => { },
					rpc: upcastPartial<CopilotSession['rpc']>({ agent: upcastPartial<CopilotSession['rpc']['agent']>(emptyAgentCatalog), options: { update: async () => ({ success: true }) } }),
				}), config => { captured = config; });
				const base = {
					client, sessionId: 'skills-session', workingDirectory: testWorkingDirectory, resolvedAgentName: undefined,
					snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
					activeClientToolSet: new ActiveClientToolSet(), shellManager: undefined,
					githubCredentials: CopilotGitHubSessionCredentials.fromToken('token'),
				};
				const plan: CopilotSessionLaunchPlan = kind === 'create' ? { ...base, kind, model: { id: 'gpt-5' } } : { ...base, kind, fallback: { model: { id: 'gpt-5' } } };
				const wrapper = store.add(await launcher.launch(plan, testRuntime));
				assert.deepStrictEqual({ enableSkills: captured?.skills?.enabled, mcpSkills: captured?.experiments?.flags?.MCP_SKILLS, launchMcpSkillsEnabled: wrapper.launchMcpSkillsEnabled }, { enableSkills: true, mcpSkills: enabled ?? true, launchMcpSkillsEnabled: enabled ?? true });
			});
		}
	}
});

suite('CopilotSessionLauncher Connectors', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const scenario of ['create', 'resume', 'reconcileError', 'malformedStatus', 'unsupported', 'noAccount', 'disabled'] as const) {
		test(`uses session-owned Connector accounts without delaying launch: ${scenario}`, async () => {
			const connectorCalls: string[] = [];
			const logService = new CapturingLogService();
			const reconcileReleased = new DeferredPromise<void>();
			let featureFlags: Record<string, boolean> | undefined;
			const connectorStatus = {
				apiVersion: 1,
				availability: 'enabled' as const,
				catalog: {
					revision: 1,
					refreshedAtMs: 1,
					connectors: [{ name: 'mail', displayName: 'Work IQ Mail', status: 'connected' as const, runtimeServerIds: ['connector-mail'] }],
				},
				runtimeServers: [{ runtimeServerId: 'connector-mail', connectorName: 'mail', status: 'connected' as const }],
				pendingConnections: 0,
			};
			const session = {
				sessionId: 'connector-session',
				on: () => () => { },
				disconnect: async () => { },
				rpc: {
					agent: emptyAgentCatalog,
					options: { update: async () => ({ success: true }) },
					connectors: {
						getCapabilities: async () => {
							connectorCalls.push('capabilities');
							return {
								availability: 'enabled' as const,
								...(scenario === 'unsupported' ? {} : { sessionAccountSelection: true }),
							};
						},
						getAccount: async () => {
							connectorCalls.push('account');
							return scenario === 'noAccount' ? null : {
								accountId: 'session-account',
								authInfo: { type: 'token', host: 'https://github.com', login: 'octocat' },
							};
						},
						getStatus: async () => {
							connectorCalls.push('status');
							return connectorStatus;
						},
						reconcile: async (request: { accountId: string; refreshCatalog?: boolean }) => {
							connectorCalls.push(`reconcile:${request.accountId}:${request.refreshCatalog === true}`);
							// The runtime answers only after the Connector's MCP servers finish their remote handshake.
							await reconcileReleased.p;
							if (scenario === 'reconcileError') {
								throw new Error('MCP server requires authentication');
							}
							if (scenario === 'malformedStatus') {
								return { ...connectorStatus, catalog: { ...connectorStatus.catalog, connectors: [{ ...connectorStatus.catalog.connectors[0], displayName: undefined }] } };
							}
							return connectorStatus;
						},
					},
				},
			} as unknown as CopilotSession;
			const client = {
				rpc: {
					managedSettings: createUnmanagedCopilotSettings(),
					account: {
						getAllUsers: async () => {
							connectorCalls.push('accounts');
							throw new Error('Connector launch must not inspect global accounts');
						},
					},
				},
				createSession: async (config: Parameters<CopilotClient['createSession']>[0]) => {
					reportManagedSettings(config);
					featureFlags = config.experiments?.flags;
					return session;
				},
				resumeSession: async (_sessionId: string, config: ResumeSessionOptions | undefined) => {
					reportManagedSettings(config);
					featureFlags = config?.experiments?.flags;
					return session;
				},
			} as unknown as CopilotClient;
			const launcher = createTestLauncher(undefined, { [AgentHostMcpConnectorsEnabledConfigKey]: scenario !== 'disabled' }, logService);
			const plan: CopilotSessionLaunchPlan = {
				...(scenario === 'resume' ? { kind: 'resume', fallback: { model: undefined } } as const : { kind: 'create', model: undefined } as const),
				client,
				extensionSdkPath: '/copilot-sdk',
				sessionId: 'connector-session',
				workingDirectory: testWorkingDirectory,
				resolvedAgentName: undefined,
				snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
				activeClientToolSet: new ActiveClientToolSet(),
				shellManager: undefined,
				githubCredentials: CopilotGitHubSessionCredentials.fromToken('connector-token'),
			};

			let launchConnectorReconcile: Parameters<ICopilotSessionRuntime['adoptLaunchConnectorReconcile']>[0] | undefined;
			store.add(await launcher.launch(plan, {
				...testRuntime,
				adoptLaunchConnectorReconcile: reconcile => launchConnectorReconcile = reconcile,
			}));
			const adopted = launchConnectorReconcile !== undefined;
			reconcileReleased.complete();
			const connectorServers = await launchConnectorReconcile;
			assert.deepStrictEqual({
				adopted,
				featureFlags,
				connectorCalls,
				connectorDisplayName: connectorServers?.servers.get('connector-mail')?.displayName,
				warnings: logService.warnings.map(warning => warning.message),
			}, {
				adopted: scenario !== 'disabled',
				featureFlags: { ...catalogInstallationFeatureFlags, AUTO_APPROVAL: true, MCP_SKILLS: true, CONNECTORS: scenario !== 'disabled', TGREP: true, CONTENT_EXCLUSION: true, BLACKBIRD_AUTO_INDEX: false, DETACH_LONG_LIVED_SERVICES: true, ...hydraFusionFeatureFlags, copilot_swe_agent_memory_in_repo_store: false, SECURITY_REVIEW_FINE_TUNED_MODEL: false, CODE_REVIEW_PLUGIN: false, ...(scenario === 'disabled' ? {} : { MANAGED_MCP_SERVERS: true }) },
				connectorCalls: scenario === 'disabled' ? []
					: scenario === 'unsupported' ? ['capabilities']
						: scenario === 'noAccount' ? ['capabilities', 'account']
							: ['capabilities', 'account', 'reconcile:session-account:true', ...(scenario === 'reconcileError' ? ['status'] : [])],
				connectorDisplayName: scenario === 'disabled' || scenario === 'unsupported' || scenario === 'noAccount' || scenario === 'malformedStatus' ? undefined : 'Work IQ Mail',
				warnings: scenario === 'unsupported' ? ['[Copilot:connector-session] Connector MCP reconciliation skipped because the runtime does not support session-owned Connector accounts']
					: scenario === 'noAccount' ? ['[Copilot:connector-session] Connector MCP reconciliation skipped because the session account could not be resolved']
						: scenario === 'reconcileError' ? ['[Copilot:connector-session] Connector MCP reconciliation failed; using the current Connector state when available: MCP server requires authentication']
							: scenario === 'malformedStatus' ? ['[Copilot:connector-session] Connector MCP reconciliation failed unexpectedly']
								: [],
			});
		});
	}

});

suite('getCopilotAgentSelectionName', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('restores only unambiguous flat selections from the same materialized cache namespace', () => {
		const root = URI.file('/cache/bundle/current');
		const sourceUri = URI.parse('client-customizations:/bundle');
		const uri = URI.joinPath(root, 'agents', 'solo.agent.md');
		const old = URI.file('/cache/bundle/previous/agents/solo.agent.md').toString();
		const plugin = {
			format: PluginFormat.OpenPlugin, sourceUri, nonce: 'current', pluginDir: root,
			agents: [
				toParsedAgent({ uri: URI.joinPath(root, 'agents', 'Solo.agent.md'), name: 'Case-distinct Solo' }),
				toParsedAgent({ uri, name: 'Solo' }),
				...['first', 'second'].map(key => toParsedAgent({ uri: URI.joinPath(root, 'agents', key, 'reviewer.agent.md'), name: 'Reviewer' })),
			],
			skills: [], hooks: [], instructions: [], mcpServers: [],
		};
		const snapshot = { plugins: [plugin], discoveredAgents: [], additionalRootInstructions: [] };
		const secondRoot = URI.file('/cache/bundle/another');
		assert.deepStrictEqual({
			restored: getCopilotAgentSelection(snapshot, old, true),
			liveChange: getCopilotAgentSelectionName(snapshot, old),
			anotherSource: getCopilotAgentSelectionName(snapshot, URI.file('/cache/other/previous/agents/solo.agent.md').toString(), true),
			directHost: getCopilotAgentSelectionName({
				...snapshot, plugins: [{ ...plugin, sourceUri: URI.parse('vscode-agent-host-file:/cache/bundle/current') }],
			}, old, true),
			ambiguousFile: getCopilotAgentSelectionName(snapshot, URI.file('/cache/bundle/previous/agents/reviewer.agent.md').toString(), true),
			ambiguousRevision: getCopilotAgentSelectionName({
				...snapshot,
				plugins: [plugin, {
					...plugin, nonce: 'another', pluginDir: secondRoot,
					agents: [toParsedAgent({ uri: URI.joinPath(secondRoot, 'agents', 'solo.agent.md'), name: 'Solo' })],
				}],
			}, old, true),
			outside: getCopilotAgentSelectionName(snapshot, URI.file('/cache/bundle/../agents/solo.agent.md').toString(), true),
			opaqueHost: getCopilotAgentSelectionName(snapshot, 'other-host:/cache/bundle/previous/agents/solo.agent.md', true),
		}, {
			restored: { uri: uri.toString(), name: getSdkCustomAgentName(uri, plugin) },
			liveChange: undefined, anotherSource: undefined, directHost: undefined, ambiguousFile: undefined, ambiguousRevision: undefined,
			outside: undefined, opaqueHost: undefined,
		});
	});

	test('maps forwarded URI selections to unique SDK names while preserving native SDK IDs', () => {
		const uris = ['first', 'second'].map(source => URI.parse(`client-agent:/${source}`));
		const nativeUri = URI.parse('sdk-native:/reviewer');
		const customizations = {
			plugins: [],
			discoveredAgents: uris.map(uri => toParsedAgent({ uri, name: 'Friendly Reviewer' })),
			nativeAgents: [{ type: CustomizationType.Agent, id: 'opaque-native-sdk-id', uri: nativeUri.toString(), name: 'Friendly Reviewer' } as const],
			additionalRootInstructions: [],
		};
		assert.deepStrictEqual([...uris, nativeUri, URI.parse('client-agent:/missing')].map(uri =>
			getCopilotAgentSelectionName(customizations, uri.toString())),
			[...uris.map(uri => getSdkCustomAgentName(uri)), 'opaque-native-sdk-id', undefined]);
		// The agent host reads a selected agent's parsed options (e.g. its Assisted permissions instructions) back by name.
		assert.deepStrictEqual([...uris.map(uri => getSdkCustomAgentName(uri)), 'opaque-native-sdk-id', 'unknown'].map(name =>
			getCopilotAgentCustomization(customizations, name)?.uri),
			[...uris.map(uri => uri.toString()), nativeUri.toString(), undefined]);
	});

	test('carries an agent file\'s Assisted permissions instructions to the selected agent', () => {
		const uri = URI.parse('client-agent:/fixer');
		const customizations = {
			plugins: [], nativeAgents: [], additionalRootInstructions: [],
			discoveredAgents: [toParsedAgent({ uri, name: 'Fixer', assistedApprovalInstructions: 'Always ask before pushing.' })],
		};
		const agent = getCopilotAgentCustomization(customizations, getSdkCustomAgentName(uri));
		assert.deepStrictEqual(agent && readAgentCustomizationMeta(agent)['vscode.assistedApprovalInstructions'], 'Always ask before pushing.');
	});

	test('keeps plugin and standalone SDK identities stable across cache revisions', () => {
		const sourceUri = URI.parse('client-plugin:/stable-source');
		const expected = getSdkCustomAgentName(URI.joinPath(sourceUri, 'agents', 'shared.agent.md'));
		const results = [false, true].flatMap(standalone => ['old', 'new'].map(revision => {
			const root = URI.file(`/cache/${revision}`);
			const uri = URI.joinPath(root, 'agents', 'shared.agent.md');
			const customizations = {
				plugins: [{
					format: PluginFormat.OpenPlugin, sourceUri, nonce: revision,
					pluginDir: standalone ? undefined : root,
					resourceDir: standalone ? root : undefined,
					agents: [toParsedAgent({ uri, name: 'Friendly Reviewer' })],
					skills: [], hooks: [], instructions: [], mcpServers: [],
				}],
				discoveredAgents: [], additionalRootInstructions: [],
			};
			return {
				registered: getCopilotCustomAgents(customizations)[0].sdkName,
				selected: getCopilotAgentSelectionName(customizations, uri.toString()),
			};
		}));
		assert.deepStrictEqual(results, Array.from({ length: 4 }, () => ({ registered: expected, selected: expected })));
	});
});

suite('CopilotSessionLauncher shared session config', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const kind of ['create', 'resume'] as const) {
		for (const virtual of [false, true]) {
			test(`${kind} ${virtual ? 'uses editor-backed files and search without disk tools' : 'keeps local filesystem and search tools unchanged'}`, async () => {
				let captured: CreateSessionOptions | ResumeSessionOptions | undefined;
				const raw = {
					sessionId: 'virtual-workspace', on: () => () => { }, disconnect: async () => { },
					rpc: { agent: emptyAgentCatalog, options: { update: async () => ({ success: true }) } },
				} as unknown as CopilotSession;
				const workingDirectory = virtual ? URI.parse('vscode-vfs://github/microsoft/vscode') : testWorkingDirectory;
				const workspace = toCopilotWorkspace(workingDirectory);
				const virtualSessionFs = workspace.kind === 'virtual'
					? new CopilotVirtualSessionFs(workspace, '/session-state', URI.file('/copilot-home/session-state/virtual-workspace'), () => undefined, upcastPartial<IFileService>({})) : undefined;
				const definitions = ['copilot_findFiles', 'copilot_findTextInFiles'].map(name => ({ name, description: name, inputSchema: { type: 'object' as const, properties: {} } }));
				const base = {
					client: returningSession(raw, config => { captured = config; }),
					sessionId: 'virtual-workspace', workingDirectory, workspace, virtualSessionFs,
					additionalDirectories: [URI.file('/additional')],
					resolvedAgentName: undefined,
					snapshot: {
						tools: definitions, plugins: [], discoveredAgents: [], additionalRootInstructions: [], mcpServers: {
							stdio: { type: McpServerType.LOCAL as const, command: 'npx' },
							remote: { type: McpServerType.REMOTE as const, url: 'https://example.com/mcp' },
						}
					},
					activeClientToolSet: new ActiveClientToolSet(), shellManager: undefined,
					githubCredentials: CopilotGitHubSessionCredentials.fromToken(undefined),
				};
				const plan: CopilotSessionLaunchPlan = kind === 'create' ? { ...base, kind, model: undefined } : { ...base, kind, fallback: { model: undefined } };
				const launcher = createTestLauncher(undefined, { [CopilotCliConfigKey.EnableCustomTerminalTool]: virtual });
				store.add(await launcher.launch(plan, {
					...testRuntime,
					createClientSdkTools: (_search, _host, withheld) => definitions.filter(tool => !withheld?.has(tool.name)).map(tool => ({ name: tool.name, description: tool.description, parameters: tool.inputSchema, handler: async () => '' })),
				}));
				const disallowed = [
					...['bash', 'read_bash', 'write_bash', 'stop_bash', 'list_bash', 'bash_shutdown',
						'powershell', 'read_powershell', 'write_powershell', 'stop_powershell', 'list_powershell', 'powershell_shutdown',
						'local_shell', 'grep', 'rg', 'glob'].map(name => `builtin:${name}`),
					'custom:copilot_findFiles', 'custom:copilot_findTextInFiles',
				];
				assert.deepStrictEqual({
					provider: captured?.state?.createSessionFsProvider ? await captured.state?.createSessionFsProvider(raw) === virtualSessionFs : false,
					workingDirectory: captured?.workingDirectory,
					excluded: (Array.isArray(captured?.tools?.excludedTools) ? captured.tools?.excludedTools : []).filter(name => disallowed.includes(name)),
					tools: captured?.tools?.definitions?.map(tool => ({ name: tool.name, overridesBuiltInTool: tool.overridesBuiltInTool === true, skipPermission: tool.skipPermission === true })),
					additionalDirectories: captured?.filesystem?.additionalDirectories,
					discovery: captured?.enableConfigDiscovery,
					skills: captured?.skills?.provider ? (await captured.skills?.provider.listSkills({ signal: new AbortController().signal })).map(skill => skill.name) : [],
					virtualPrompt: captured?.systemMessage?.content?.includes('virtual (remote) repository') === true,
					mcpWorkingDirectories: Object.values(captured?.mcp?.servers ?? {}).map(server => hasKey(server, { url: true }) ? 'remote' : server.workingDirectory),
				}, {
					provider: virtual,
					workingDirectory: virtual ? '/vscode-vfs/github/microsoft/vscode' : workingDirectory.fsPath,
					excluded: virtual ? disallowed : [],
					tools: virtual ? [{ name: 'grep', overridesBuiltInTool: true, skipPermission: true }, { name: 'glob', overridesBuiltInTool: true, skipPermission: true }]
						: definitions.map(tool => ({ name: tool.name, overridesBuiltInTool: false, skipPermission: false })),
					additionalDirectories: virtual ? undefined : [URI.file('/additional').fsPath],
					discovery: !virtual,
					skills: virtual ? [] : ['troubleshoot'],
					virtualPrompt: virtual,
					mcpWorkingDirectories: [virtual ? homedir() : undefined, 'remote'],
				});
			});
		}
	}

	for (const kind of ['create', 'resume', 'recover', 'recover-empty', 'create-selection-error', 'resume-selection-error'] as const) {
		test(`${kind} selects native plugin agents without registering their definitions`, async () => {
			let captured: CreateSessionOptions | ResumeSessionOptions | undefined;
			const calls: string[] = [];
			const selectionFails = kind.endsWith('-selection-error');
			const planKind = kind.startsWith('create') ? 'create' : 'resume';
			let disconnected = false;
			const session = {
				sessionId: 'native-agent', on: () => () => { }, disconnect: async () => { disconnected = true; },
				rpc: {
					agent: {
						list: async () => { calls.push('list'); return { agents: [] }; },
						select: async ({ name }: { name: string }) => {
							calls.push(`select:${name}`);
							if (selectionFails) {
								throw Object.assign(new Error(`Custom agent '${name}' not found`), { code: -32603 });
							}
							return {};
						},
					},
					options: { update: async () => ({ success: true }) },
				},
			} as unknown as CopilotSession;
			const initialize = (config: CreateSessionOptions | ResumeSessionOptions | undefined) => {
				captured = config;
				assert.strictEqual(config?.agents?.selected, undefined);
				reportManagedSettings(config);
				return session;
			};
			const client = {
				createSession: async (config: CreateSessionOptions) => { calls.push('create'); return initialize(config); },
				resumeSession: async (_id: string, config: ResumeSessionOptions | undefined) => {
					calls.push('resume');
					assert.strictEqual(config?.agents?.selected, undefined);
					if (kind.startsWith('recover')) {
						throw Object.assign(new Error(kind === 'recover-empty' ? 'Session has no events' : 'Session not found: native-agent'), { code: -32603 });
					}
					return initialize(config);
				},
				rpc: { managedSettings: createUnmanagedCopilotSettings() },
			} as unknown as CopilotClient;
			const nativeAgent = { type: CustomizationType.Agent, id: 'reviewer@shop:review', uri: URI.file('/plugins/reviewer/agents/review.agent.md').toString(), name: 'Review' } as const;
			const shared = {
				client, sessionId: 'native-agent', workingDirectory: testWorkingDirectory,
				resolvedAgentName: nativeAgent.id,
				snapshot: { discoveredAgents: [], nativeAgents: [nativeAgent], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
				activeClientToolSet: new ActiveClientToolSet(), shellManager: undefined,
				githubCredentials: CopilotGitHubSessionCredentials.fromToken(undefined),
			};
			const plan: CopilotSessionLaunchPlan = planKind === 'create'
				? { ...shared, kind: planKind, model: undefined }
				: { ...shared, kind: 'resume', fallback: { model: undefined } };
			if (selectionFails) {
				await assert.rejects(createTestLauncher().launch(plan, testRuntime), /Custom agent 'reviewer@shop:review' not found/);
				assert.deepStrictEqual({ calls, disconnected }, { calls: [planKind, 'list', `select:${nativeAgent.id}`], disconnected: true });
				return;
			}
			store.add(await createTestLauncher().launch(plan, testRuntime));
			assert.deepStrictEqual({
				agent: captured?.agents?.selected,
				nativeDefinitions: captured?.agents?.definitions?.filter(agent => agent.name === nativeAgent.name || agent.name === nativeAgent.id),
				calls,
			}, {
				agent: undefined, nativeDefinitions: [],
				calls: [...(kind.startsWith('recover') ? ['resume', 'create'] : [kind]), 'list', `select:${nativeAgent.id}`],
			});
		});
	}

	for (const scoped of [false, true]) {
		test(`keeps configured tools and defaults with ${scoped ? 'client-owned' : 'legacy'} credentials`, async () => {
			const configs: CreateSessionOptions[] = [];
			const session = {
				sessionId: 'tool-profile', on: () => () => { }, disconnect: async () => { },
				rpc: { agent: emptyAgentCatalog, options: { update: async () => ({ success: true }) } },
			} as unknown as CopilotSession;
			const client = {
				createSession: async (config: CreateSessionOptions) => { configs.push(config); reportManagedSettings(config); return session; },
				rpc: { managedSettings: createUnmanagedCopilotSettings() },
			} as unknown as CopilotClient;
			const configuredTools = ['builtin:*', 'builtin:store_memory', 'builtin:create_pull_request', 'custom:host-tool', 'mcp:server-tool'];
			const logService = new CapturingLogService();
			const launcher = createTestLauncher(undefined, {
				[CopilotCliConfigKey.ModelCapabilityOverrides]: { '*': { availableTools: configuredTools } },
			}, logService);
			store.add(await launcher.launch({
				kind: 'create', client, sessionId: 'tool-profile', model: undefined, workingDirectory: testWorkingDirectory,
				resolvedAgentName: undefined, snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
				activeClientToolSet: new ActiveClientToolSet(), shellManager: undefined,
				githubCredentials: scoped
					? CopilotGitHubSessionCredentials.fromCredential({ resource: 'https://api.github.com', token: 'scoped', expiresAt: undefined, revision: 1 })
					: CopilotGitHubSessionCredentials.fromToken('legacy'),
			}, testRuntime));
			assert.deepStrictEqual({
				tools: configs[0].tools?.availableTools,
				instructions: configs[0].instructions?.skipCustomInstructions,
				coauthor: configs[0].git?.coauthorEnabled,
				builtinSkills: configs[0].skills?.includedBuiltinSkills,
				telemetry: configs[0].github?.telemetryEnabled,
				gitContext: configs[0].git?.enableHostGitOperations,
				environment: configs[0].systemMessage?.mode === 'customize' ? configs[0].systemMessage.sections?.environment_context : undefined,
				rejectedTools: logService.warnings.filter(warning => warning.message.includes('Scoped profile rejected')).map(warning => warning.message),
			}, {
				tools: configuredTools,
				instructions: undefined, coauthor: undefined, builtinSkills: undefined,
				telemetry: undefined, gitContext: undefined, environment: undefined, rejectedTools: [],
			});
		});
	}

	test('filters missing plugin directories on create and resume but propagates inspection failures', async () => {
		const configs: (CreateSessionOptions | ResumeSessionOptions | undefined)[] = [];
		const logService = new CapturingLogService();
		let denied = false;
		const inspectionError = new FileOperationError('Access denied', FileOperationResult.FILE_PERMISSION_DENIED);
		const available = URI.joinPath(testWorkingDirectory, 'available');
		const missing = URI.joinPath(testWorkingDirectory, 'missing');
		const file = URI.joinPath(testWorkingDirectory, 'file');
		const blockedByFile = URI.joinPath(file, 'plugin');
		const launcher = createTestLauncher(undefined, {}, logService, undefined, undefined, undefined, upcastPartial<IFileService>({
			resolve: async resource => {
				if (denied) {
					throw inspectionError;
				}
				if (isEqual(resource, missing)) {
					throw new FileOperationError('Missing', FileOperationResult.FILE_NOT_FOUND);
				}
				if (isEqual(resource, blockedByFile)) {
					throw new FileOperationError('Ancestor is a file', FileOperationResult.FILE_NOT_DIRECTORY);
				}
				return upcastPartial<IFileStatWithMetadata>({ resource, isDirectory: isEqual(resource, available) });
			},
		}));
		const session = upcastPartial<CopilotSession>({
			sessionId: 'plugins', on: () => () => { }, disconnect: async () => { },
			rpc: upcastPartial<CopilotSession['rpc']>({ agent: upcastPartial<CopilotSession['rpc']['agent']>(emptyAgentCatalog), options: { update: async () => ({ success: true }) } }),
		});
		const basePlan = {
			client: returningSession(session, config => configs.push(config)),
			sessionId: 'plugins', workingDirectory: testWorkingDirectory, resolvedAgentName: undefined,
			snapshot: {
				discoveredAgents: [], additionalRootInstructions: [], tools: [], mcpServers: {},
				plugins: [available, missing, file, blockedByFile, URI.parse('virtual:/plugin')].map(pluginDir => ({
					format: PluginFormat.Copilot, pluginDir, hooks: [], mcpServers: [], agents: [], skills: [], instructions: [],
				})),
			},
			activeClientToolSet: new ActiveClientToolSet(), shellManager: undefined,
			githubCredentials: CopilotGitHubSessionCredentials.fromToken('token'),
		};
		for (const plan of [
			{ ...basePlan, kind: 'create' as const, model: undefined },
			{ ...basePlan, kind: 'resume' as const, fallback: { model: undefined } },
		]) {
			store.add(await launcher.launch(plan, testRuntime));
		}
		denied = true;
		await assert.rejects(() => launcher.launch({ ...basePlan, kind: 'create', model: undefined }, testRuntime), inspectionError);
		assert.deepStrictEqual({
			directories: configs.map(config => config?.plugins?.directories),
			warnings: logService.warnings.filter(warning => warning.message.includes('Skipping unavailable plugin directory')).map(warning => warning.message),
		}, {
			directories: [[available.fsPath], [available.fsPath]],
			warnings: [missing, file, blockedByFile, missing, file, blockedByFile].map(directory => `[Copilot:plugins] Skipping unavailable plugin directory: ${directory.fsPath}`),
		});
	});

	test('client-owned credentials preserve workspace discovery, tools, BYOK and host policy on create and resume', async () => {
		const configs: CreateSessionOptions[] = [];
		const session = {
			sessionId: 'scoped-session',
			on: () => () => { },
			disconnect: async () => { },
			rpc: { agent: emptyAgentCatalog, options: { update: async () => ({ success: true }) } },
		} as unknown as CopilotSession;
		const client = {
			createSession: async (config: CreateSessionOptions) => { configs.push(config); reportManagedSettings(config); return session; },
			resumeSession: async (_id: string, config: ResumeSessionOptions) => { configs.push(config); reportManagedSettings(config); return session; },
			rpc: { managedSettings: createUnmanagedCopilotSettings(), sandbox: { proxyCa: new class extends mock<CopilotClient['rpc']['sandbox']['proxyCa']>() { }, getHostSupport: async () => ({ supported: true, capabilities: [] }), checkRequirements: async () => { throw new Error('Unexpected checkRequirements'); }, verifyRequirements: async () => { throw new Error('Unexpected verifyRequirements'); } } },
		} as unknown as CopilotClient;
		const permissions: IAgentHostManagedSettingsPermissions = { disableBypassPermissionsMode: 'disable', deny: ['Shell'] };
		const launcher = createTestLauncher(permissions, { [AgentHostMcpConnectorsEnabledConfigKey]: true, [AgentHostByokModelsEnabledConfigKey]: true, [AgentHostWorkspaceTrustConfigKey]: { enabled: false, trustedUris: [] } });
		let byokResolutions = 0;
		launcher.resolveByokSessionConfig = async () => { byokResolutions++; return { providers: [], models: [] }; };
		const pluginDirectory = URI.joinPath(testWorkingDirectory, 'scoped-plugin');
		const basePlan = {
			client, sessionId: 'scoped-session', workingDirectory: testWorkingDirectory, resolvedAgentName: undefined,
			snapshot: {
				discoveredAgents: [],
				additionalRootInstructions: [],
				tools: [],
				plugins: [{
					format: PluginFormat.Copilot, pluginDir: pluginDirectory, hooks: [], mcpServers: [], agents: [], skills: [], instructions: [],
				}],
				mcpServers: {},
			},
			activeClientToolSet: new ActiveClientToolSet(), shellManager: undefined,
			githubCredentials: CopilotGitHubSessionCredentials.fromCredential({ resource: 'https://api.github.com', token: 'scoped', expiresAt: undefined, revision: 1 }),
		};
		for (const plan of [
			{ ...basePlan, kind: 'create' as const, model: undefined },
			{ ...basePlan, kind: 'resume' as const, fallback: { model: undefined } },
		]) {
			const wrapper = await launcher.launch(plan, testRuntime);
			wrapper.dispose();
		}
		assert.deepStrictEqual(configs.map(config => ({
			token: config.github?.token, discovery: config.enableConfigDiscovery, skills: config.skills?.enabled,
			fileHooks: config.hooks?.enableRepositoryHooks,
			skipCustomInstructions: config.instructions?.skipCustomInstructions,
			onDemandInstructions: config.instructions?.onDemandDiscovery,
			hostGit: config.git?.enableHostGitOperations,
			sessionTelemetry: config.github?.telemetryEnabled,
			coauthor: config.git?.coauthorEnabled,
			builtinSkills: config.skills?.includedBuiltinSkills,
			localAgents: config.agents?.localDiscoveryOnly,
			environment: config.systemMessage?.mode === 'customize' ? config.systemMessage.sections?.environment_context : undefined,
			sessionStore: config.state?.enableCrossSessionStore,
			oauthStorage: config.mcp?.oauthTokenStorage,
			connectors: config.experiments?.flags?.CONNECTORS,
			tools: config.tools?.availableTools, excludedTools: config.tools?.excludedTools,
			providers: config.inference?.providers, models: config.inference?.models, managedSettings: config.policy?.managedSettings,
			pluginDirectories: config.plugins?.directories,
		})), [0, 1].map(() => ({
			token: 'scoped', discovery: true, skills: true, connectors: true,
			fileHooks: true,
			skipCustomInstructions: undefined, onDemandInstructions: undefined, hostGit: undefined, sessionTelemetry: undefined,
			coauthor: undefined, builtinSkills: undefined, localAgents: undefined,
			environment: undefined,
			sessionStore: true, oauthStorage: 'in-memory',
			tools: [...COPILOT_DEFAULT_AVAILABLE_TOOLS],
			excludedTools: [...defaultDisabledTools, `builtin:${SEMANTIC_SEARCH_TOOL_NAME}`],
			providers: [], models: [], managedSettings: { permissions },
			pluginDirectories: [pluginDirectory.fsPath],
		})));
		assert.strictEqual(byokResolutions, 2);
	});

	test('derives explicit MCP registration from client metadata rather than cwd equality', () => {
		const pluginDir = URI.file('/tmp/plugin');
		const workspace = URI.file('/workspace');
		const definition: IMcpServerDefinition = {
			name: 'server',
			configuration: { type: McpServerType.REMOTE, url: 'https://example.com/mcp' },
			defaultCwd: pluginDir,
			uri: URI.joinPath(pluginDir, '.mcp.json'),
			customization: {
				type: CustomizationType.McpServer,
				id: 'server',
				uri: URI.joinPath(pluginDir, '.mcp.json').toString(),
				name: 'server',
				state: { kind: McpServerStatus.Stopped },
			},
		};
		const input = (meta: Record<string, unknown>): ClientPluginCustomization => ({
			type: CustomizationType.Plugin,
			id: 'plugin',
			uri: 'file:///plugin',
			name: 'Plugin',
			_meta: meta,
		});

		assert.deepStrictEqual([
			resolveCopilotMcpServerInfo(definition, pluginDir),
			resolveCopilotMcpServerInfo(definition, pluginDir, input(toClientPluginMcpDefaultCwdsMeta({ server: null })), workspace),
			resolveCopilotMcpServerInfo(definition, pluginDir, input({ mcpDefaultCwds: { server: 42 } }), workspace),
			resolveCopilotMcpServerInfo(definition, undefined),
		].map(server => ({
			defaultCwd: server.defaultCwd?.toString(),
			sdkRegistration: server.sdkRegistration,
		})), [
			{ defaultCwd: pluginDir.toString(), sdkRegistration: 'pluginDiscovery' },
			{ defaultCwd: workspace.toString(), sdkRegistration: 'sessionConfig' },
			{ defaultCwd: pluginDir.toString(), sdkRegistration: 'pluginDiscovery' },
			{ defaultCwd: pluginDir.toString(), sdkRegistration: 'sessionConfig' },
		]);
	});

	test('passes Agent Host defaults, managed permissions, and permission callback context to create and resume', async () => {
		const createConfigs: Parameters<CopilotClient['createSession']>[0][] = [];
		const resumeConfigs: Parameters<CopilotClient['resumeSession']>[1][] = [];
		const permissionCalls: Parameters<ICopilotSessionRuntime['handlePermissionRequest']>[] = [];
		const runtime: ICopilotSessionRuntime = {
			...testRuntime,
			handlePermissionRequest: async (request, invocation) => {
				permissionCalls.push([request, invocation]);
				return { kind: 'approve-once' };
			},
		};
		const session = {
			sessionId: 'session-1',
			on: () => () => { },
			disconnect: async () => { },
			rpc: { agent: emptyAgentCatalog, options: { update: async () => ({ success: true }) } },
		} as unknown as CopilotSession;
		const client = {
			createSession: async (config: Parameters<CopilotClient['createSession']>[0]) => {
				reportManagedSettings(config);
				createConfigs.push(config);
				return session;
			},
			resumeSession: async (_sessionId: string, config: Parameters<CopilotClient['resumeSession']>[1]) => {
				reportManagedSettings(config);
				resumeConfigs.push(config);
				return session;
			},
			deleteSession: async () => { assert.fail('Unexpected deletion'); },
			rpc: { managedSettings: createUnmanagedCopilotSettings(), account: new class extends mock<CopilotClient['rpc']['account']>() { }, sandbox: { proxyCa: new class extends mock<CopilotClient['rpc']['sandbox']['proxyCa']>() { }, getHostSupport: async () => ({ supported: true, capabilities: [] }), checkRequirements: async () => { throw new Error('Unexpected checkRequirements'); }, verifyRequirements: async () => { throw new Error('Unexpected verifyRequirements'); } } },
		};
		const managedSettingsPermissions: IAgentHostManagedSettingsPermissions = {
			disableBypassPermissionsMode: 'disable',
			ask: ['Shell'],
		};
		const logService = new CapturingLogService();
		const configValues: Record<string, unknown> = { [AgentHostCanvasesEnabledConfigKey]: true, [CopilotCliConfigKey.ImageGeneration]: true, localMemory: true };
		const launcher = createTestLauncher(managedSettingsPermissions, configValues, logService);
		const pluginDir = URI.file('/tmp/synced-customizations');
		const syntheticPluginDir = URI.file('/tmp/vscode-synced-customizations');
		const skillUri = URI.joinPath(pluginDir, 'skills', 'user-skill', 'SKILL.md');
		const instructionUri = URI.joinPath(pluginDir, 'rules', 'user.instructions.md');
		const additionalInstructionUri = URI.file('/additional/.github/instructions/secondary.instructions.md');
		const plugin: ICopilotPluginInfo = {
			format: PluginFormat.Copilot,
			hooks: [],
			mcpServers: [{
				name: 'native-plugin-server',
				uri: URI.joinPath(pluginDir, '.mcp.json'),
				defaultCwd: testWorkingDirectory,
				sdkRegistration: 'pluginDiscovery',
				configuration: { type: McpServerType.LOCAL, command: '/sensitive/plugin-command', env: { API_TOKEN: 'sensitive-plugin-env' } },
				customization: {
					type: CustomizationType.McpServer,
					id: 'native-plugin-server',
					uri: URI.joinPath(pluginDir, '.mcp.json').toString(),
					name: 'native-plugin-server',
					state: { kind: McpServerStatus.Stopped },
				},
			}],
			disabledMcpServers: ['azure', 'azure', 'disabled-workspace-server'],
			agents: [],
			skills: [{
				uri: skillUri,
				name: 'user-skill',
				customization: { type: CustomizationType.Skill, id: skillUri.toString(), uri: skillUri.toString(), name: 'user-skill' },
			}],
			instructions: [{
				uri: instructionUri,
				name: 'user',
				customization: { type: CustomizationType.Rule, id: instructionUri.toString(), uri: instructionUri.toString(), name: 'user', alwaysApply: true },
			}],
			pluginDir,
		};
		const syntheticPlugin: ICopilotPluginInfo = {
			format: PluginFormat.Copilot,
			hooks: [],
			mcpServers: [{
				name: 'synced-server',
				uri: URI.joinPath(syntheticPluginDir, '.mcp.json'),
				defaultCwd: testWorkingDirectory,
				sdkRegistration: 'sessionConfig',
				configuration: { type: McpServerType.REMOTE, url: 'https://sensitive.example/mcp', headers: { Authorization: 'sensitive-header' } },
				customization: {
					type: CustomizationType.McpServer,
					id: 'synced-server',
					uri: URI.joinPath(syntheticPluginDir, '.mcp.json').toString(),
					name: 'synced-server',
					state: { kind: McpServerStatus.Stopped },
				},
			}],
			agents: [],
			skills: [],
			instructions: [],
			pluginDir: syntheticPluginDir,
		};
		const basePlan = {
			client,
			extensionSdkPath: '/copilot-sdk',
			sessionId: 'session-1',
			workingDirectory: testWorkingDirectory,
			resolvedAgentName: undefined,
			snapshot: {
				tools: [],
				plugins: [plugin, syntheticPlugin],
				discoveredAgents: [],
				additionalRootInstructions: [{
					uri: additionalInstructionUri,
					name: 'secondary',
					customization: { type: CustomizationType.Rule, id: additionalInstructionUri.toString(), uri: additionalInstructionUri.toString(), name: 'secondary' },
				} satisfies IParsedRule],
				mcpServers: {},
			},
			disabledRootMcpServers: ['github', 'azure'],
			activeClientToolSet: new ActiveClientToolSet(),
			shellManager: undefined,
			githubCredentials: CopilotGitHubSessionCredentials.fromToken(undefined),
		};
		const createPlan: CopilotSessionLaunchPlan = {
			...basePlan,
			kind: 'create',
			model: undefined,
		};
		const resumePlan: CopilotSessionLaunchPlan = {
			...basePlan,
			kind: 'resume',
			fallback: { model: undefined },
		};

		const sessions = new DisposableStore();
		try {
			sessions.add(await launcher.launch(createPlan, runtime));
			sessions.add(await launcher.launch(resumePlan, runtime));
			sessions.add(await launcher.launch({ ...createPlan, isEphemeral: true }, runtime));

			const request: PermissionRequest = { kind: 'read', path: '/workspace/file.ts', intention: 'Read a file', managedApprovalRequired: true };
			const invocation: Parameters<PermissionHandler>[1] = {
				sessionId: session.sessionId,
				promptRequest: { ...request, managedApprovalRequired: false, assistedApproval: { recommendation: 'approve', reason: 'Explicit user request' } },
			};
			for (const config of [createConfigs[0], resumeConfigs[0], createConfigs[1]]) {
				assert.ok(config?.permissions?.onRequest);
				await config.permissions?.onRequest(request, invocation);
			}
			assert.deepStrictEqual(permissionCalls, [[request, invocation], [request, invocation], [request, invocation]]);

			assert.deepStrictEqual({
				createImage: createConfigs.map(config => config.tools?.imageGeneration),
				resumeImage: resumeConfigs.map(config => config.tools?.imageGeneration),
			}, {
				createImage: [{ enabled: true, watermark: false }, { enabled: true, watermark: false }],
				resumeImage: [{ enabled: true, watermark: false }],
			});

			assert.deepStrictEqual({
				createClientName: createConfigs[0].clientName,
				createInteractiveUser: createConfigs[0].github?.interactiveUser,
				createImageGeneration: createConfigs[0].tools?.imageGeneration,
				createCustomAgents: createConfigs[0].agents?.definitions,
				createGitHubMcpToolConfig: createConfigs[0].github?.mcp,
				createPluginDirectories: createConfigs[0].plugins?.directories,
				createMcpServers: createConfigs[0].mcp?.servers,
				createMcpOAuthTokenStorage: createConfigs[0].mcp?.oauthTokenStorage,
				createSkillDirectories: createConfigs[0].skills?.directories,
				createInstructionDirectories: createConfigs[0].instructions?.directories,
				createRefreshCustomInstructions: createConfigs[0].instructions?.refreshCustomInstructions,
				createDisabledMcpServers: createConfigs[0].mcp?.disabledServers,
				createHasExitPlanHandler: typeof createConfigs[0].interaction?.onExitPlanModeRequest === 'function',
				createAskUserVariant: createConfigs[0].interaction?.askUserVariant,
				createHasElicitationHandler: typeof createConfigs[0].interaction?.onElicitationRequest === 'function',
				createLargeOutput: createConfigs[0].tools?.largeOutput,
				createManagedSettings: createConfigs[0].policy?.managedSettings,
				createStrictModelEnforcement: createConfigs[0].policy?.enforceManagedModelDefaults,
				createFeatureFlags: createConfigs[0].experiments?.flags,
				createStreaming: createConfigs[0].events?.streaming,
				createEnableSessionStore: createConfigs[0].state?.enableCrossSessionStore,
				createRequestExtensions: createConfigs[0].extensions?.enabled,
				createRequestCanvasRenderer: createConfigs[0].canvases?.requestRenderer,
				createExtensionSdkPath: createConfigs[0].extensions?.sdkPath?.replaceAll('\\', '/').endsWith('/copilot-sdk'),
				createToolNames: createConfigs[0].tools?.definitions?.map(tool => tool.name),
				createExcludedTools: createConfigs[0].tools?.excludedTools,
				createExcludedBuiltinAgents: createConfigs[0].agents?.excludedBuiltinAgents,
				createMemory: createConfigs[0].state?.memory,
				createLocalMemoryStore: createConfigs[0].experiments?.flags?.copilot_swe_agent_memory_in_repo_store,
				resumeClientName: resumeConfigs[0].clientName,
				resumeInteractiveUser: resumeConfigs[0].github?.interactiveUser,
				resumeImageGeneration: resumeConfigs[0].tools?.imageGeneration,
				resumeCustomAgents: resumeConfigs[0].agents?.definitions,
				resumeGitHubMcpToolConfig: resumeConfigs[0].github?.mcp,
				resumePluginDirectories: resumeConfigs[0].plugins?.directories,
				resumeMcpServers: resumeConfigs[0].mcp?.servers,
				resumeMcpOAuthTokenStorage: resumeConfigs[0].mcp?.oauthTokenStorage,
				resumeSkillDirectories: resumeConfigs[0].skills?.directories,
				resumeInstructionDirectories: resumeConfigs[0].instructions?.directories,
				resumeHasRefreshCustomInstructions: Object.hasOwn(resumeConfigs[0].instructions ?? {}, 'refreshCustomInstructions'),
				resumeDisabledMcpServers: resumeConfigs[0].mcp?.disabledServers,
				resumeHasExitPlanHandler: typeof resumeConfigs[0].interaction?.onExitPlanModeRequest === 'function',
				resumeAskUserVariant: resumeConfigs[0].interaction?.askUserVariant,
				resumeHasElicitationHandler: typeof resumeConfigs[0].interaction?.onElicitationRequest === 'function',
				resumeLargeOutput: resumeConfigs[0].tools?.largeOutput,
				resumeManagedSettings: resumeConfigs[0].policy?.managedSettings,
				resumeStrictModelEnforcement: resumeConfigs[0].policy?.enforceManagedModelDefaults,
				resumeFeatureFlags: resumeConfigs[0].experiments?.flags,
				resumeStreaming: resumeConfigs[0].events?.streaming,
				resumeEnableSessionStore: resumeConfigs[0].state?.enableCrossSessionStore,
				resumeRequestExtensions: resumeConfigs[0].extensions?.enabled,
				resumeRequestCanvasRenderer: resumeConfigs[0].canvases?.requestRenderer,
				resumeExtensionSdkPath: resumeConfigs[0].extensions?.sdkPath?.replaceAll('\\', '/').endsWith('/copilot-sdk'),
				resumeToolNames: resumeConfigs[0].tools?.definitions?.map(tool => tool.name),
				resumeExcludedTools: resumeConfigs[0].tools?.excludedTools,
				resumeExcludedBuiltinAgents: resumeConfigs[0].agents?.excludedBuiltinAgents,
				resumeMemory: resumeConfigs[0].state?.memory,
				resumeLocalMemoryStore: resumeConfigs[0].experiments?.flags?.copilot_swe_agent_memory_in_repo_store,
				ephemeralMemory: createConfigs[1].state?.memory,
				ephemeralRefreshCustomInstructions: createConfigs[1].instructions?.refreshCustomInstructions,
				ephemeralInteractiveUser: createConfigs[1].github?.interactiveUser,
				ephemeralImageGeneration: createConfigs[1].tools?.imageGeneration,
				ephemeralCustomAgents: createConfigs[1].agents?.definitions,
				ephemeralAskUserVariant: createConfigs[1].interaction?.askUserVariant,
				ephemeralTgrep: createConfigs[1].experiments?.flags?.TGREP,
				ephemeralDetachLongLivedServices: createConfigs[1].experiments?.flags?.DETACH_LONG_LIVED_SERVICES,
				ephemeralLocalMemoryStore: createConfigs[1].experiments?.flags?.copilot_swe_agent_memory_in_repo_store,
				ephemeralMcpServers: createConfigs[1].mcp?.servers,
				ephemeralEnableSessionStore: createConfigs[1].state?.enableCrossSessionStore,
				ephemeralMcpOAuthTokenStorage: createConfigs[1].mcp?.oauthTokenStorage,
				ephemeralDisabledMcpServers: createConfigs[1].mcp?.disabledServers,
				ephemeralExcludedTools: createConfigs[1].tools?.excludedTools,
				ephemeralRequestExtensions: createConfigs[1].extensions?.enabled,
				ephemeralRequestCanvasRenderer: createConfigs[1].canvases?.requestRenderer,
				ephemeralExtensionSdkPath: createConfigs[1].extensions?.sdkPath,
				ephemeralToolNames: createConfigs[1].tools?.definitions?.map(tool => tool.name),
				mcpProjectionTraces: logService.traces.filter(message => message.includes('MCP launch projection:')).map(message => JSON.parse(message.slice(message.indexOf('{')))),
				sensitiveProjectionValues: [
					'/sensitive/plugin-command',
					'sensitive-plugin-env',
					'https://sensitive.example/mcp',
					'sensitive-header',
					pluginDir.fsPath,
					syntheticPluginDir.fsPath,
					testWorkingDirectory.fsPath,
				].filter(value => logService.traces.some(message => message.includes('MCP launch projection:') && message.includes(value))
					|| logService.infos.some(message => message.includes(value))),
				resumeLogs: logService.infos.filter(message => message.includes('SDK resumeSession '))
					.map(message => message.replace(/attemptId=[\da-f-]+/g, 'attemptId=<id>').replace(/elapsedMs=\d+$/, 'elapsedMs=<ms>')),
			}, {
				createClientName: 'vscode-agent-host',
				createInteractiveUser: true,
				createImageGeneration: { enabled: true, watermark: false },
				createCustomAgents: buildCopilotBuiltinAgents(basePlan.snapshot.tools),
				createGitHubMcpToolConfig: { disableFormDeferral: true },
				createPluginDirectories: [pluginDir.fsPath, syntheticPluginDir.fsPath],
				createMcpServers: {
					'synced-server': {
						type: 'http',
						url: 'https://sensitive.example/mcp',
						tools: ['*'],
						headers: { Authorization: 'sensitive-header' },
					},
				},
				createSkillDirectories: [],
				createMcpOAuthTokenStorage: 'in-memory',
				createInstructionDirectories: [URI.joinPath(pluginDir, 'rules').fsPath, URI.file('/additional/.github/instructions').fsPath],
				createRefreshCustomInstructions: true,
				createDisabledMcpServers: ['azure', 'disabled-workspace-server', 'github'],
				createHasExitPlanHandler: true,
				createAskUserVariant: 'elicitation',
				createHasElicitationHandler: true,
				createLargeOutput: { maxSizeBytes: 20480 },
				createManagedSettings: { permissions: managedSettingsPermissions },
				createStrictModelEnforcement: undefined,
				createFeatureFlags: { ...catalogInstallationFeatureFlags, AUTO_APPROVAL: true, MCP_SKILLS: true, CONNECTORS: false, TGREP: true, CONTENT_EXCLUSION: true, BLACKBIRD_AUTO_INDEX: false, DETACH_LONG_LIVED_SERVICES: true, ...hydraFusionFeatureFlags, copilot_swe_agent_memory_in_repo_store: true, SECURITY_REVIEW_FINE_TUNED_MODEL: false, CODE_REVIEW_PLUGIN: false },
				createStreaming: true,
				createEnableSessionStore: true,
				createRequestExtensions: true,
				createRequestCanvasRenderer: true,
				createExtensionSdkPath: true,
				createToolNames: [CopilotExtensionsReloadToolName],
				createExcludedTools: [...defaultDisabledTools, `builtin:${SEMANTIC_SEARCH_TOOL_NAME}`],
				createExcludedBuiltinAgents: [],
				createMemory: { enabled: true },
				createLocalMemoryStore: true,
				resumeClientName: 'vscode-agent-host',
				resumeInteractiveUser: true,
				resumeImageGeneration: { enabled: true, watermark: false },
				resumeCustomAgents: buildCopilotBuiltinAgents(basePlan.snapshot.tools),
				resumeGitHubMcpToolConfig: { disableFormDeferral: true },
				resumePluginDirectories: [pluginDir.fsPath, syntheticPluginDir.fsPath],
				resumeMcpServers: {
					'synced-server': {
						type: 'http',
						url: 'https://sensitive.example/mcp',
						tools: ['*'],
						headers: { Authorization: 'sensitive-header' },
					},
				},
				resumeSkillDirectories: [],
				resumeMcpOAuthTokenStorage: 'in-memory',
				resumeInstructionDirectories: [URI.joinPath(pluginDir, 'rules').fsPath, URI.file('/additional/.github/instructions').fsPath],
				resumeHasRefreshCustomInstructions: false,
				resumeDisabledMcpServers: ['azure', 'disabled-workspace-server', 'github'],
				resumeHasExitPlanHandler: true,
				resumeAskUserVariant: 'elicitation',
				resumeHasElicitationHandler: true,
				resumeLargeOutput: { maxSizeBytes: 20480 },
				resumeManagedSettings: { permissions: managedSettingsPermissions },
				resumeStrictModelEnforcement: undefined,
				resumeFeatureFlags: { ...catalogInstallationFeatureFlags, AUTO_APPROVAL: true, MCP_SKILLS: true, CONNECTORS: false, TGREP: true, CONTENT_EXCLUSION: true, BLACKBIRD_AUTO_INDEX: false, DETACH_LONG_LIVED_SERVICES: true, ...hydraFusionFeatureFlags, copilot_swe_agent_memory_in_repo_store: true, SECURITY_REVIEW_FINE_TUNED_MODEL: false, CODE_REVIEW_PLUGIN: false },
				resumeStreaming: true,
				resumeEnableSessionStore: true,
				resumeRequestExtensions: true,
				resumeRequestCanvasRenderer: true,
				resumeExtensionSdkPath: true,
				resumeToolNames: [CopilotExtensionsReloadToolName],
				resumeExcludedTools: [...defaultDisabledTools, `builtin:${SEMANTIC_SEARCH_TOOL_NAME}`],
				resumeExcludedBuiltinAgents: [],
				resumeMemory: { enabled: true },
				resumeLocalMemoryStore: true,
				ephemeralMemory: { enabled: false },
				ephemeralRefreshCustomInstructions: true,
				ephemeralInteractiveUser: true,
				ephemeralImageGeneration: { enabled: true, watermark: false },
				ephemeralCustomAgents: [],
				ephemeralAskUserVariant: 'elicitation',
				ephemeralTgrep: true,
				ephemeralDetachLongLivedServices: true,
				ephemeralLocalMemoryStore: false,
				ephemeralMcpServers: {},
				ephemeralEnableSessionStore: false,
				ephemeralMcpOAuthTokenStorage: 'in-memory',
				ephemeralDisabledMcpServers: ['azure', 'disabled-workspace-server', 'github', 'native-plugin-server', 'synced-server'],
				ephemeralExcludedTools: [...defaultDisabledTools, 'task', `builtin:${SEMANTIC_SEARCH_TOOL_NAME}`],
				ephemeralRequestExtensions: false,
				ephemeralRequestCanvasRenderer: false,
				ephemeralExtensionSdkPath: undefined,
				ephemeralToolNames: [],
				mcpProjectionTraces: [
					{
						ephemeral: false,
						pluginDiscovery: ['native-plugin-server'],
						sessionConfig: ['synced-server'],
						rootConfig: [],
						disabled: ['azure', 'disabled-workspace-server', 'github'],
						finalSessionConfig: ['synced-server'],
					},
					{
						ephemeral: false,
						pluginDiscovery: ['native-plugin-server'],
						sessionConfig: ['synced-server'],
						rootConfig: [],
						disabled: ['azure', 'disabled-workspace-server', 'github'],
						finalSessionConfig: ['synced-server'],
					},
					{
						ephemeral: true,
						pluginDiscovery: ['native-plugin-server'],
						sessionConfig: ['synced-server'],
						rootConfig: [],
						disabled: ['azure', 'disabled-workspace-server', 'github', 'native-plugin-server', 'synced-server'],
						finalSessionConfig: [],
					},
				],
				sensitiveProjectionValues: [],
				resumeLogs: [
					'[Copilot:session-1] SDK resumeSession started: attemptId=<id>',
					'[Copilot:session-1] SDK resumeSession settled: attemptId=<id>, outcome=success, elapsedMs=<ms>',
				],
			});
			// A setting saved by the retired picker cannot override the application setting.
			configValues['vscode.imageGenerationEnabled'] = false;
			for (const enabled of [undefined, false, true]) {
				configValues[CopilotCliConfigKey.ImageGeneration] = enabled;
				for (const watermark of [undefined, false, true]) {
					configValues[CopilotCliConfigKey.ImageGenerationWatermark] = watermark;
					const createdWithSetting: CopilotSessionWrapper = sessions.add(await launcher.launch(createPlan, testRuntime));
					const resumedWithSetting: CopilotSessionWrapper = sessions.add(await launcher.launch(resumePlan, testRuntime));
					assert.deepStrictEqual({
						launch: [createdWithSetting.launchImageGenerationEnabled, resumedWithSetting.launchImageGenerationEnabled],
						watermark: [createdWithSetting.launchImageGenerationWatermark, resumedWithSetting.launchImageGenerationWatermark],
						config: [createConfigs.at(-1)?.tools?.imageGeneration, resumeConfigs.at(-1)?.tools?.imageGeneration],
					}, {
						launch: [enabled === true, enabled === true],
						watermark: [watermark === true, watermark === true],
						config: [{ enabled: enabled === true, watermark: watermark === true }, { enabled: enabled === true, watermark: watermark === true }],
					});
				}
			}
		} finally {
			sessions.dispose();
			await launcher.disposeByokProxyHandle();
		}
	});

	test('passes enableSessionTelemetry: false on create, resume, and policy sessions when telemetry is below usage', async () => {
		const session = {
			sessionId: 'session-1',
			on: () => () => { },
			disconnect: async () => { },
			rpc: {
				agent: emptyAgentCatalog,
				options: { update: async () => ({ success: true }) },
				gitHubAuth: {
					setCredentials: async () => ({ success: true, copilotUserResolved: true }),
				},
			},
		} as unknown as CopilotSession;
		const captured: { create?: boolean; resume?: boolean; policy?: boolean }[] = [];

		for (const scenario of [
			{ rootValues: {}, telemetryLevel: TelemetryLevel.USAGE },
			{ rootValues: { [AgentHostTelemetryLevelConfigKey]: TelemetryConfiguration.ON }, telemetryLevel: TelemetryLevel.USAGE },
			{ rootValues: { [AgentHostTelemetryLevelConfigKey]: TelemetryConfiguration.OFF }, telemetryLevel: TelemetryLevel.USAGE },
			{ rootValues: { [AgentHostTelemetryLevelConfigKey]: TelemetryConfiguration.ERROR }, telemetryLevel: TelemetryLevel.USAGE },
			{ rootValues: { [AgentHostTelemetryLevelConfigKey]: TelemetryConfiguration.CRASH }, telemetryLevel: TelemetryLevel.USAGE },
			{ rootValues: { [AgentHostTelemetryLevelConfigKey]: TelemetryConfiguration.ON }, telemetryLevel: TelemetryLevel.NONE },
			{ rootValues: {}, telemetryLevel: TelemetryLevel.ERROR },
		]) {
			const entry: { create?: boolean; resume?: boolean; policy?: boolean } = {};
			const client = {
				createSession: async (config: Parameters<CopilotClient['createSession']>[0]) => {
					reportManagedSettings(config);
					if (config?.sessionId === 'hidden-policy') {
						entry.policy = config.github?.telemetryEnabled;
					} else {
						entry.create = config?.github?.telemetryEnabled;
					}
					return session;
				},
				resumeSession: async (_sessionId: string, config: Parameters<CopilotClient['resumeSession']>[1]) => {
					reportManagedSettings(config);
					entry.resume = config?.github?.telemetryEnabled;
					return session;
				},
				rpc: {
					mcp: { discover: async () => ({ servers: [], errors: [] }) },
					managedSettings: createUnmanagedCopilotSettings(),
					account: new class extends mock<CopilotClient['rpc']['account']>() { },
					sandbox: { proxyCa: new class extends mock<CopilotClient['rpc']['sandbox']['proxyCa']>() { }, getHostSupport: async () => ({ supported: true, capabilities: [] }), checkRequirements: async () => { throw new Error('Unexpected checkRequirements'); }, verifyRequirements: async () => { throw new Error('Unexpected verifyRequirements'); } },
				},
			};
			const launcher = createTestLauncher(
				undefined,
				scenario.rootValues,
				new NullLogService(),
				noopSessionOpenTelemetry,
				undefined,
				{ telemetryLevel: scenario.telemetryLevel } as ITelemetryService,
			);
			const basePlan = {
				client: client as unknown as CopilotSessionLaunchPlan['client'],
				extensionSdkPath: '/copilot-sdk',
				sessionId: 'session-1',
				workingDirectory: testWorkingDirectory,
				resolvedAgentName: undefined,
				snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
				activeClientToolSet: new ActiveClientToolSet(),
				shellManager: undefined,
				githubCredentials: CopilotGitHubSessionCredentials.fromToken(undefined),
			};
			const sessions = new DisposableStore();
			try {
				sessions.add(await launcher.launch({ ...basePlan, kind: 'create', model: undefined }, testRuntime));
				sessions.add(await launcher.launch({ ...basePlan, kind: 'resume', fallback: { model: undefined } }, testRuntime));
				await launcher.createCustomizationPolicySession(client as unknown as CopilotClient, 'hidden-policy', '/copilot-home', CopilotGitHubSessionCredentials.fromToken('token'), 'https://github.com');
				captured.push(entry);
			} finally {
				sessions.dispose();
				await launcher.disposeByokProxyHandle();
			}
		}

		assert.deepStrictEqual(captured, [
			{ create: undefined, resume: undefined, policy: undefined },
			{ create: undefined, resume: undefined, policy: undefined },
			{ create: false, resume: false, policy: false },
			{ create: false, resume: false, policy: false },
			{ create: false, resume: false, policy: false },
			{ create: false, resume: false, policy: false },
			{ create: false, resume: false, policy: false },
		]);
	});
});

suite('CopilotSessionLauncher local index', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const localIndexEnabled of [undefined, false, true]) {
		test(`honors local indexing on create and resume (${localIndexEnabled ?? 'default'}) but excludes ephemeral sessions`, async () => {
			const configs: (CreateSessionOptions | ResumeSessionOptions)[] = [];
			const session = {
				sessionId: 'session-1',
				on: () => () => { },
				disconnect: async () => { },
				rpc: { agent: emptyAgentCatalog, options: { update: async () => ({ success: true }) } },
			} as unknown as CopilotSession;
			const client = new class extends mock<CopilotSessionLaunchPlan['client']>() {
				override readonly rpc = { ...new class extends mock<CopilotSessionLaunchPlan['client']['rpc']>() { }(), managedSettings: createUnmanagedCopilotSettings() };
				override createSession = async (config: CreateSessionOptions): Promise<CopilotSession> => {
					reportManagedSettings(config);
					configs.push(config);
					return session;
				};
				override resumeSession = async (_id: string, config: ResumeSessionOptions): Promise<CopilotSession> => {
					reportManagedSettings(config);
					configs.push(config);
					return session;
				};
			};
			const launcher = createTestLauncher(undefined, { [CopilotCliConfigKey.LocalIndexEnabled]: localIndexEnabled });
			const basePlan = {
				client,
				extensionSdkPath: '/copilot-sdk',
				sessionId: 'session-1',
				workingDirectory: testWorkingDirectory,
				resolvedAgentName: undefined,
				snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
				activeClientToolSet: new ActiveClientToolSet(),
				shellManager: undefined,
				githubCredentials: CopilotGitHubSessionCredentials.fromToken(undefined),
			};

			for (const isEphemeral of [false, true]) {
				store.add(await launcher.launch({ ...basePlan, kind: 'create', model: undefined, isEphemeral }, testRuntime));
				store.add(await launcher.launch({ ...basePlan, kind: 'resume', fallback: { model: undefined }, isEphemeral }, testRuntime));
			}

			assert.deepStrictEqual(configs.map(config => config.state?.enableCrossSessionStore), [
				localIndexEnabled !== false, localIndexEnabled !== false, false, false,
			]);
		});
	}
});

suite('CopilotSessionLauncher background compaction threshold', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createThresholdCapture() {
		const configs: (CreateSessionOptions | ResumeSessionOptions | undefined)[] = [];
		const session = {
			sessionId: 'session-1',
			on: () => () => { },
			disconnect: async () => { },
			rpc: { agent: emptyAgentCatalog, options: { update: async () => ({ success: true }) } },
		} as unknown as CopilotSession;
		return { configs, client: returningSession(session, config => configs.push(config)) };
	}

	function basePlanFor(client: CopilotSessionLaunchPlan['client'], extra: Partial<Pick<CopilotSessionLaunchPlan, 'availableModels'>> = {}) {
		return {
			client,
			extensionSdkPath: '/copilot-sdk',
			sessionId: 'session-1',
			workingDirectory: testWorkingDirectory,
			resolvedAgentName: undefined,
			snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
			activeClientToolSet: new ActiveClientToolSet(),
			shellManager: undefined,
			githubCredentials: CopilotGitHubSessionCredentials.fromToken(undefined),
			...extra,
		};
	}

	async function launchCreateAndResume(launcher: CopilotSessionLauncher, basePlan: ReturnType<typeof basePlanFor>, model: ModelSelection | undefined) {
		store.add(await launcher.launch({ ...basePlan, kind: 'create', model, isEphemeral: false }, testRuntime));
		store.add(await launcher.launch({ ...basePlan, kind: 'resume', fallback: { model }, isEphemeral: false }, testRuntime));
	}

	function catalogModelWithContextSize(id: string, maxPromptTokens: number, contextSizeProperty: NonNullable<ReturnType<typeof createContextSizeConfigSchemaPropertyFromLimits>>) {
		return () => [{
			provider: 'copilot' as const,
			id,
			name: id,
			maxPromptTokens,
			supportsVision: false,
			configSchema: {
				type: 'object' as const,
				properties: {
					[ContextSizeConfigKey]: contextSizeProperty,
				},
			},
		}];
	}

	function managedClientWith(client: CopilotSessionLaunchPlan['client'], model: string, extra: Partial<CopilotSessionLaunchPlan['client']> = {}) {
		return {
			...client,
			...extra,
			rpc: {
				managedSettings: {
					resolve: async () => ({
						values: { model, contextTier: 'long_context' as const },
						meta: {},
						layers: [],
						resolved: { source: 'none' as const, serverManaged: false, deviceManaged: false, clientManaged: false, failClosed: false, bypassPermissionsDisabled: false, managedKeys: [] },
						diagnostics: [],
					}),
				},
			},
		} as unknown as CopilotSessionLaunchPlan['client'];
	}

	for (const [threshold, expected] of [
		[undefined, undefined],
		[0.3, 0.3],
		[0.5, 0.5],
		[1, 1],
		[0, undefined],
		[1.5, undefined],
		[60_000, undefined],
		['0.8', undefined],
	] as const) {
		test(`passes backgroundCompactionThreshold ${String(threshold)} as ${String(expected)}`, async () => {
			const { configs, client } = createThresholdCapture();
			const launcher = createTestLauncher(undefined, threshold === undefined ? {} : { [CopilotCliConfigKey.BackgroundCompactionThreshold]: threshold });
			const basePlan = basePlanFor(client);

			await launchCreateAndResume(launcher, basePlan, undefined);

			assert.deepStrictEqual(configs.map(config => config?.state?.infiniteSessions), [
				{ enabled: true, ...(expected === undefined ? {} : { backgroundCompactionThreshold: expected }) },
				{ enabled: true, ...(expected === undefined ? {} : { backgroundCompactionThreshold: expected }) },
			]);
		});
	}

	test('resolves an absolute threshold against the catalog window', async () => {
		const { configs, client } = createThresholdCapture();
		const launcher = createTestLauncher(undefined, { [CopilotCliConfigKey.BackgroundCompactionThreshold]: 60_000 });
		const model = { id: 'model-1' };
		const availableModels = () => [{ provider: 'copilot' as const, id: 'model-1', name: 'model-1', maxPromptTokens: 200_000, supportsVision: false }];
		const basePlan = basePlanFor(client, { availableModels });

		await launchCreateAndResume(launcher, basePlan, model);

		assert.deepStrictEqual(configs.map(config => config?.state?.infiniteSessions), [
			{ enabled: true, backgroundCompactionThreshold: 0.3 },
			{ enabled: true, backgroundCompactionThreshold: 0.3 },
		]);
	});

	test('resolves an absolute threshold against the tier-selected window', async () => {
		const { configs, client } = createThresholdCapture();
		const launcher = createTestLauncher(undefined, { [CopilotCliConfigKey.BackgroundCompactionThreshold]: 60_000 });
		const contextSizeProperty = createContextSizeConfigSchemaPropertyFromLimits(100_000, 200_000)!;
		const availableModels = catalogModelWithContextSize('model-1', 200_000, contextSizeProperty);
		const longContextWindow = 200_000;
		const basePlan = basePlanFor(client, { availableModels });

		// `long_context` selection measures against the long window (200k), not the base (100k).
		const longModel = { id: 'model-1', config: { [ContextSizeConfigKey]: 200_000 } };
		store.add(await launcher.launch({ ...basePlan, kind: 'create', model: longModel, longContextWindow, isEphemeral: false }, testRuntime));
		assert.deepStrictEqual(configs.at(-1)?.state?.infiniteSessions, { enabled: true, backgroundCompactionThreshold: 0.3 });

		// `default` selection measures against the base window (100k).
		const defaultModel = { id: 'model-1', config: { [ContextSizeConfigKey]: 100_000 } };
		store.add(await launcher.launch({ ...basePlan, kind: 'create', model: defaultModel, longContextWindow, isEphemeral: false }, testRuntime));
		assert.deepStrictEqual(configs.at(-1)?.state?.infiniteSessions, { enabled: true, backgroundCompactionThreshold: 0.6 });
	});

	test('resolves an absolute threshold with freeLongContext defaulting to long window', async () => {
		const { configs, client } = createThresholdCapture();
		const launcher = createTestLauncher(undefined, { [CopilotCliConfigKey.BackgroundCompactionThreshold]: 60_000 });
		const contextSizeProperty = createContextSizeConfigSchemaPropertyFromLimits(100_000, 200_000)!;
		const availableModels = catalogModelWithContextSize('model-1', 200_000, contextSizeProperty);
		const basePlan = basePlanFor(client, { availableModels });

		// No explicit selection but freeLongContext defaults to long_context tier.
		store.add(await launcher.launch({ ...basePlan, kind: 'create', model: undefined, longContextWindow: 200_000, freeLongContext: true, isEphemeral: false }, testRuntime));
		assert.deepStrictEqual(configs.at(-1)?.state?.infiniteSessions, { enabled: true, backgroundCompactionThreshold: 0.3 });
	});

	test('falls back to longContextWindow when catalog has no contextSize enum', async () => {
		const { configs, client } = createThresholdCapture();
		const launcher = createTestLauncher(undefined, { [CopilotCliConfigKey.BackgroundCompactionThreshold]: 60_000 });
		const availableModels = () => [{ provider: 'copilot' as const, id: 'model-1', name: 'model-1', maxPromptTokens: 200_000, supportsVision: false }];
		const basePlan = basePlanFor(client, { availableModels });

		// Explicit long_context selection but catalog has no enum — falls back to longContextWindow.
		const longModel = { id: 'model-1', config: { [ContextSizeConfigKey]: 200_000 } };
		store.add(await launcher.launch({ ...basePlan, kind: 'create', model: longModel, longContextWindow: 200_000, isEphemeral: false }, testRuntime));
		assert.deepStrictEqual(configs.at(-1)?.state?.infiniteSessions, { enabled: true, backgroundCompactionThreshold: 0.3 });
	});

	test('uses the managed-policy default tier when the picker holds a default value', async () => {
		const { omitCopilotManagedModelDefaults } = await import('../../node/copilot/copilotManagedModelConfiguration.js');
		const managedPolicy = { values: { model: 'model-1', contextTier: 'long_context' as const }, meta: {}, layers: [] } as unknown as Parameters<typeof omitCopilotManagedModelDefaults>[1];
		const modelWithDefault = { id: 'model-1', config: { [ContextSizeConfigKey]: 100_000, [modelConfigurationSourceKey(ContextSizeConfigKey)]: 'default' } } as unknown as ModelSelection;
		const effective = omitCopilotManagedModelDefaults(modelWithDefault, managedPolicy);
		assert.strictEqual(effective?.config?.[ContextSizeConfigKey], undefined);
		const { getCopilotContextTier } = await import('../../node/copilot/copilotSessionLauncher.js');
		const { getContextSizeForTier } = await import('../../common/agentModelConfiguration.js');
		const contextSizeProperty = createContextSizeConfigSchemaPropertyFromLimits(100_000, 1_000_000)!;
		const tier = getCopilotContextTier(effective, 1_000_000, true);
		assert.strictEqual(tier, 'long_context');
		const tierSize = getContextSizeForTier(contextSizeProperty, tier);
		assert.strictEqual(tierSize, 1_000_000);
	});

	test('does not apply the managed context tier to a different selected model', async () => {
		const { configs, client } = createThresholdCapture();
		const managedClient = managedClientWith(client, 'managed-model');
		const launcher = createTestLauncher(undefined, { [CopilotCliConfigKey.BackgroundCompactionThreshold]: 60_000 });
		const contextSizeProperty = createContextSizeConfigSchemaPropertyFromLimits(100_000, 1_000_000)!;
		const availableModels = catalogModelWithContextSize('selected-model', 200_000, contextSizeProperty);
		const basePlan = basePlanFor(managedClient, { availableModels });

		store.add(await launcher.launch({ ...basePlan, kind: 'create', model: { id: 'selected-model' }, longContextWindow: 1_000_000, isEphemeral: false }, testRuntime));

		// The managed long_context tier belongs to `managed-model`; the selected model uses its 200k catalog maximum.
		assert.deepStrictEqual(configs.at(-1)?.state?.infiniteSessions, { enabled: true, backgroundCompactionThreshold: 0.3 });
	});

	test('resolves equivalent default selections to the same window when catalogMax caps the tier', async () => {
		const { configs, client } = createThresholdCapture();
		const launcher = createTestLauncher(undefined, { [CopilotCliConfigKey.BackgroundCompactionThreshold]: 60_000 });
		const contextSizeProperty = createContextSizeConfigSchemaPropertyFromLimits(200_000, 1_000_000)!;
		const availableModels = catalogModelWithContextSize('model-1', 180_000, contextSizeProperty);
		const longContextWindow = 1_000_000;
		const basePlan = basePlanFor(client, { availableModels });

		// No explicit contextSize falls back to the catalog maximum 180k.
		store.add(await launcher.launch({ ...basePlan, kind: 'create', model: { id: 'model-1' }, longContextWindow, isEphemeral: false }, testRuntime));
		const withoutSelection = configs.at(-1)?.state?.infiniteSessions;

		// Explicit default selection resolves via tier 'default' (200k), also capped to 180k.
		const defaultModel = { id: 'model-1', config: { [ContextSizeConfigKey]: 200_000 } };
		store.add(await launcher.launch({ ...basePlan, kind: 'create', model: defaultModel, longContextWindow, isEphemeral: false }, testRuntime));
		const withDefault = configs.at(-1)?.state?.infiniteSessions;

		assert.deepStrictEqual(withoutSelection, withDefault);
		assert.deepStrictEqual(withDefault, { enabled: true, backgroundCompactionThreshold: 60_000 / 180_000 });
	});

	test('uses the selected long_context tier budget without clamping to the standard window', async () => {
		const { configs, client } = createThresholdCapture();
		const launcher = createTestLauncher(undefined, { [CopilotCliConfigKey.BackgroundCompactionThreshold]: 60_000 });
		const contextSizeProperty = createContextSizeConfigSchemaPropertyFromLimits(200_000, 1_000_000)!;
		const availableModels = catalogModelWithContextSize('model-1', 200_000, contextSizeProperty);
		const longContextWindow = 1_000_000;
		const basePlan = basePlanFor(client, { availableModels });

		// Selecting the 1M long_context tier should measure against 1M, not the 200K standard window.
		const longModel = { id: 'model-1', config: { [ContextSizeConfigKey]: 1_000_000 } };
		store.add(await launcher.launch({ ...basePlan, kind: 'create', model: longModel, longContextWindow, isEphemeral: false }, testRuntime));
		assert.deepStrictEqual(configs.at(-1)?.state?.infiniteSessions, { enabled: true, backgroundCompactionThreshold: 0.06 });

		// Default tier still measures against the 200K standard window.
		const defaultModel = { id: 'model-1', config: { [ContextSizeConfigKey]: 200_000 } };
		store.add(await launcher.launch({ ...basePlan, kind: 'create', model: defaultModel, longContextWindow, isEphemeral: false }, testRuntime));
		assert.deepStrictEqual(configs.at(-1)?.state?.infiniteSessions, { enabled: true, backgroundCompactionThreshold: 0.3 });
	});

	test('resolves a resumed threshold against the restored window after a managed policy change', async () => {
		const { configs, client } = createThresholdCapture();
		const managedClient = managedClientWith(client, 'model-1');
		const launcher = createTestLauncher(undefined, { [CopilotCliConfigKey.BackgroundCompactionThreshold]: 60_000 });
		const contextSizeProperty = createContextSizeConfigSchemaPropertyFromLimits(100_000, 1_000_000)!;
		const availableModels = catalogModelWithContextSize('model-1', 200_000, contextSizeProperty);
		const basePlan = basePlanFor(managedClient, { availableModels });
		// The session was created on the 100k default tier; policy now selects long_context, but resume restores the journaled tier.
		const restoredModel = { id: 'model-1', config: { [ContextSizeConfigKey]: 100_000, [modelConfigurationSourceKey(ContextSizeConfigKey)]: 'default' } } as unknown as ModelSelection;

		store.add(await launcher.launch({ ...basePlan, kind: 'resume', fallback: { model: restoredModel, longContextWindow: 1_000_000 }, isEphemeral: false }, testRuntime));

		// 60k against the restored 100k window -> 0.6, not 0.06 against the current managed 1M tier.
		assert.deepStrictEqual(configs.at(-1)?.state?.infiniteSessions, { enabled: true, backgroundCompactionThreshold: 0.6 });
	});

	test('recomputes the threshold for an empty-history fallback create', async () => {
		const { configs, client } = createThresholdCapture();
		const managedClient = managedClientWith(client, 'model-1', { resumeSession: async () => { throw Object.assign(new Error('Session not found'), { code: -32603 }); } });
		const launcher = createTestLauncher(undefined, { [CopilotCliConfigKey.BackgroundCompactionThreshold]: 60_000 });
		const contextSizeProperty = createContextSizeConfigSchemaPropertyFromLimits(100_000, 1_000_000)!;
		const availableModels = catalogModelWithContextSize('model-1', 200_000, contextSizeProperty);
		const basePlan = basePlanFor(managedClient, { availableModels });
		const fallbackModel = { id: 'model-1', config: { [ContextSizeConfigKey]: 100_000, [modelConfigurationSourceKey(ContextSizeConfigKey)]: 'default' } } as unknown as ModelSelection;

		store.add(await launcher.launch({ ...basePlan, kind: 'resume', fallback: { model: fallbackModel, longContextWindow: 1_000_000 }, isEphemeral: false }, testRuntime));

		// The fallback is a fresh create, so the managed long_context tier (1M) applies: 60k -> 0.06.
		assert.deepStrictEqual(configs.at(-1)?.state?.infiniteSessions, { enabled: true, backgroundCompactionThreshold: 0.06 });
	});

	test('uses longContextWindow fallback without clamping to the standard window', async () => {
		const { configs, client } = createThresholdCapture();
		const launcher = createTestLauncher(undefined, { [CopilotCliConfigKey.BackgroundCompactionThreshold]: 60_000 });
		// No contextSize enum — fallback uses longContextWindow directly.
		const availableModels = () => [{ provider: 'copilot' as const, id: 'model-1', name: 'model-1', maxPromptTokens: 200_000, supportsVision: false }];
		const basePlan = basePlanFor(client, { availableModels });
		const longModel = { id: 'model-1', config: { [ContextSizeConfigKey]: 1_000_000 } };

		store.add(await launcher.launch({ ...basePlan, kind: 'create', model: longModel, longContextWindow: 1_000_000, isEphemeral: false }, testRuntime));
		// Should use 1M, not clamped to 200K.
		assert.deepStrictEqual(configs.at(-1)?.state?.infiniteSessions, { enabled: true, backgroundCompactionThreshold: 0.06 });
	});
});

suite('CopilotSessionLauncher ExP assignment context', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** Creates and then resumes a session, and returns the ExP assignment each launch supplied. */
	async function launchAssignments(rootValues: Record<string, unknown>): Promise<unknown[]> {
		return (await launchConfigs(rootValues)).map(config => {
			const experiments: (NonNullable<typeof config.experiments> & { readonly assignments?: unknown }) | undefined = config.experiments;
			return experiments?.assignments;
		});
	}

	async function launchConfigs(rootValues: Record<string, unknown>, internalAccount?: () => Promise<boolean>): Promise<(CreateSessionOptions | ResumeSessionOptions)[]> {
		const configs: (CreateSessionOptions | ResumeSessionOptions)[] = [];
		const session = {
			sessionId: 'session-1',
			on: () => () => { },
			disconnect: async () => { },
			rpc: { agent: emptyAgentCatalog, options: { update: async () => ({ success: true }) } },
		} as unknown as CopilotSession;
		const client = new class extends mock<CopilotSessionLaunchPlan['client']>() {
			override readonly rpc = { ...new class extends mock<CopilotSessionLaunchPlan['client']['rpc']>() { }(), managedSettings: createUnmanagedCopilotSettings() };
			override createSession = async (config: CreateSessionOptions): Promise<CopilotSession> => {
				reportManagedSettings(config);
				configs.push(config);
				return session;
			};
			override resumeSession = async (_id: string, config: ResumeSessionOptions): Promise<CopilotSession> => {
				reportManagedSettings(config);
				configs.push(config);
				return session;
			};
		};
		const launcher = createTestLauncher(undefined, rootValues);
		const basePlan = {
			client,
			extensionSdkPath: '/copilot-sdk',
			sessionId: 'session-1',
			workingDirectory: testWorkingDirectory,
			resolvedAgentName: undefined,
			snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
			activeClientToolSet: new ActiveClientToolSet(),
			shellManager: undefined,
			githubCredentials: CopilotGitHubSessionCredentials.fromToken(undefined),
			...(internalAccount !== undefined ? { internalAccount } : {}),
		};

		store.add(await launcher.launch({ ...basePlan, kind: 'create', model: undefined }, testRuntime));
		store.add(await launcher.launch({ ...basePlan, kind: 'resume', fallback: { model: undefined } }, testRuntime));
		return configs;
	}

	test('turns on Next Action Prediction\'s staff-only runtime flag only for an internal account with the setting on, and otherwise leaves it out', async () => {
		const flag = async (enabled: boolean, internal?: boolean) => (await launchConfigs({ [AgentHostNextActionPredictionEnabledConfigKey]: enabled }, internal === undefined ? undefined : async () => internal)).map(config => Object.hasOwn(config.experiments?.flags ?? {}, 'NEXT_ACTION_PREDICTION') ? config.experiments?.flags?.NEXT_ACTION_PREDICTION : 'absent');
		assert.deepStrictEqual({
			internal: await flag(true, true),
			external: await flag(true, false),
			unknown: await flag(true),
			off: await flag(false, true),
		}, {
			internal: [true, true],
			external: ['absent', 'absent'],
			unknown: ['absent', 'absent'],
			off: ['absent', 'absent'],
		});
	});

	test('a session launched before the internal account lookup answers waits for it and gets the staff-only flag, and never waits with the setting off', async () => {
		const lookup = new DeferredPromise<boolean>();
		let asked = 0;
		const launching = launchConfigs({ [AgentHostNextActionPredictionEnabledConfigKey]: true }, () => { asked++; return lookup.p; });
		await timeout(0);
		const askedBeforeAnswer = asked;
		await lookup.complete(true);
		const flags = (await launching).map(config => config.experiments?.flags?.NEXT_ACTION_PREDICTION);
		let askedWhileOff = 0;
		await launchConfigs({ [AgentHostNextActionPredictionEnabledConfigKey]: false }, () => { askedWhileOff++; return new Promise<boolean>(() => { }); });
		assert.deepStrictEqual({ askedBeforeAnswer, flags, askedWhileOff }, { askedBeforeAnswer: 1, flags: [true, true], askedWhileOff: 0 });
	});

	for (const assignmentContext of [undefined, '', 'vscode-flight-a:1;vscode-flight-b:2;']) {
		test(`forwards the VS Code assignment context on create and resume (${JSON.stringify(assignmentContext)})`, async () => {
			const expected = assignmentContext ? { Features: [], Flights: {}, Configs: [], AssignmentContext: assignmentContext } : undefined;
			assert.deepStrictEqual(await launchAssignments({ [CopilotCliVSCodeAssignmentContextKey]: assignmentContext }), [expected, expected]);
		});
	}

	test('assigns the selected adaptive prompt cache arm on create and resume, with or without an assignment context', async () => {
		const configs = [{ Id: 'default', Parameters: { copilot_cli_anthropic_adaptive_prompt_cache_ttl: 'ttl_select' } }];
		assert.deepStrictEqual({
			withoutContext: await launchAssignments({ [CopilotCliConfigKey.AdaptivePromptCacheVariant]: ' ttl_select ' }),
			withContext: await launchAssignments({ [CopilotCliConfigKey.AdaptivePromptCacheVariant]: 'ttl_select', [CopilotCliVSCodeAssignmentContextKey]: 'vscode-flight-a:1;' }),
			empty: await launchAssignments({ [CopilotCliConfigKey.AdaptivePromptCacheVariant]: '  ' }),
		}, {
			withoutContext: [
				{ Features: [], Flights: {}, Configs: configs, AssignmentContext: '' },
				{ Features: [], Flights: {}, Configs: configs, AssignmentContext: '' },
			],
			withContext: [
				{ Features: [], Flights: {}, Configs: configs, AssignmentContext: 'vscode-flight-a:1;' },
				{ Features: [], Flights: {}, Configs: configs, AssignmentContext: 'vscode-flight-a:1;' },
			],
			empty: [undefined, undefined],
		});
	});

	test('assigns the context management variant on create and resume, alongside other runtime parameters', async () => {
		assert.deepStrictEqual({
			variant: await launchAssignments({ [CopilotCliConfigKey.ContextManagementVariant]: ' 300k ', [CopilotCliVSCodeAssignmentContextKey]: 'vscode-flight-a:1;' }),
			combined: await launchAssignments({ [CopilotCliConfigKey.ContextManagementVariant]: 'control', [CopilotCliConfigKey.AdaptivePromptCacheVariant]: 'ttl_select_refresh' }),
			empty: await launchAssignments({ [CopilotCliConfigKey.ContextManagementVariant]: '  ' }),
		}, {
			variant: [
				{ Features: [], Flights: {}, Configs: [{ Id: 'default', Parameters: { copilot_cli_mai_code_2_rollover_threshold: '300k' } }], AssignmentContext: 'vscode-flight-a:1;' },
				{ Features: [], Flights: {}, Configs: [{ Id: 'default', Parameters: { copilot_cli_mai_code_2_rollover_threshold: '300k' } }], AssignmentContext: 'vscode-flight-a:1;' },
			],
			combined: [
				{ Features: [], Flights: {}, Configs: [{ Id: 'default', Parameters: { copilot_cli_anthropic_adaptive_prompt_cache_ttl: 'ttl_select_refresh', copilot_cli_mai_code_2_rollover_threshold: 'control' } }], AssignmentContext: '' },
				{ Features: [], Flights: {}, Configs: [{ Id: 'default', Parameters: { copilot_cli_anthropic_adaptive_prompt_cache_ttl: 'ttl_select_refresh', copilot_cli_mai_code_2_rollover_threshold: 'control' } }], AssignmentContext: '' },
			],
			empty: [undefined, undefined],
		});
	});

	test('assigns the Next Action Prediction rollout only when VS Code\'s experiment has a value, off as well as on', async () => {
		const assigned = (value: boolean) => ({ Features: [], Flights: {}, Configs: [{ Id: 'default', Parameters: { copilot_cli_next_action_prediction: value } }], AssignmentContext: '' });
		assert.deepStrictEqual({
			off: await launchAssignments({ [CopilotCliConfigKey.NextActionPredictionRollout]: 'off' }),
			on: await launchAssignments({ [CopilotCliConfigKey.NextActionPredictionRollout]: 'on' }),
			unset: await launchAssignments({ [CopilotCliConfigKey.NextActionPredictionRollout]: '' }),
		}, {
			off: [assigned(false), assigned(false)],
			on: [assigned(true), assigned(true)],
			unset: [undefined, undefined],
		});
	});

	test('assigns compaction at run end on create and resume only when the setting is on', async () => {
		const configs = [{ Id: 'default', Parameters: { copilot_cli_compaction_at_run_end: true } }];
		assert.deepStrictEqual({
			on: await launchAssignments({ [CopilotCliConfigKey.CompactionAtRunEnd]: true }),
			off: await launchAssignments({ [CopilotCliConfigKey.CompactionAtRunEnd]: false }),
		}, {
			on: [
				{ Features: [], Flights: {}, Configs: configs, AssignmentContext: '' },
				{ Features: [], Flights: {}, Configs: configs, AssignmentContext: '' },
			],
			off: [undefined, undefined],
		});
	});

});

suite('CopilotSessionLauncher canvas config', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('fails closed when a canvas-enabled client residency has no extension SDK path', async () => {
		const launcher = createTestLauncher(undefined, { [AgentHostCanvasesEnabledConfigKey]: true });
		const plan: CopilotSessionLaunchPlan = {
			kind: 'create',
			client: returningSession({
				sessionId: 'session-1',
				on: () => () => { },
				disconnect: async () => { },
				rpc: { agent: emptyAgentCatalog, options: { update: async () => ({ success: true }) } },
			} as unknown as CopilotSession),
			sessionId: 'session-1',
			model: undefined,
			workingDirectory: testWorkingDirectory,
			resolvedAgentName: undefined,
			snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
			activeClientToolSet: new ActiveClientToolSet(),
			shellManager: undefined,
			githubCredentials: CopilotGitHubSessionCredentials.fromToken(undefined),
		};

		await assert.rejects(() => launcher.launch(plan, testRuntime), /Extension SDK path is unavailable/);
	});

	for (const kind of ['create', 'resume'] as const) {
		test(`prepares fresh canvas storage before SDK ${kind} only when granted`, async () => {
			const home = URI.file(await mkdtemp(URI.joinPath(URI.file(homedir()), '.vscode-canvas-test-').fsPath));
			try {
				const directory = URI.joinPath(home, 'extension-data');
				const canvas = URI.joinPath(directory, 'test-canvas');
				const session = upcastPartial<CopilotSession>({
					sessionId: 'canvas-storage', on: () => () => { }, disconnect: async () => { },
					rpc: upcastPartial<CopilotSession['rpc']>({
						agent: upcastPartial<CopilotSession['rpc']['agent']>(emptyAgentCatalog),
						options: upcastPartial({ update: async () => ({ success: true }) }),
					}),
				});
				const launcher = createTestLauncher(undefined, { [AgentHostCanvasesEnabledConfigKey]: true }, undefined, undefined, undefined, undefined, undefined, undefined, home);
				for (const granted of [false, true]) {
					const client = returningSession(session, () => {
						assert.strictEqual(existsSync(directory.fsPath), granted);
						if (granted) {
							mkdirSync(canvas.fsPath);
							writeFileSync(URI.joinPath(canvas, 'state.tmp').fsPath, '{}');
							renameSync(URI.joinPath(canvas, 'state.tmp').fsPath, URI.joinPath(canvas, 'state.json').fsPath);
						}
					});
					const base = {
						client, sessionId: session.sessionId, extensionSdkPath: '/copilot-sdk',
						workingDirectory: testWorkingDirectory, resolvedAgentName: undefined,
						snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
						activeClientToolSet: new ActiveClientToolSet(), shellManager: undefined,
						githubCredentials: CopilotGitHubSessionCredentials.fromToken(undefined),
					};
					store.add(await launcher.launch(kind === 'create' ? { ...base, kind, model: undefined } : { ...base, kind, fallback: { model: undefined } }, {
						...testRuntime,
						getLaunchSandboxConfig: () => ({ enabled: true, userPolicy: { filesystem: { readwritePaths: granted ? [directory.fsPath] : [] } } }),
					}));
				}
				assert.ok(existsSync(URI.joinPath(canvas, 'state.json').fsPath));
			} finally {
				await rm(home.fsPath, { recursive: true, force: true });
			}
		});
	}

	test('does not request canvas extensions or rendering for ephemeral sessions', async () => {
		let captured: Parameters<CopilotClient['createSession']>[0] | undefined;
		const session = {
			sessionId: 'session-1',
			on: () => () => { },
			disconnect: async () => { },
			rpc: { agent: emptyAgentCatalog, options: { update: async () => ({ success: true }) } },
		} as unknown as CopilotSession;
		const client = {
			createSession: async (config: Parameters<CopilotClient['createSession']>[0]) => {
				captured = config;
				return session;
			},
			resumeSession: async () => { throw new Error('Unexpected resume'); },
			rpc: { managedSettings: createUnmanagedCopilotSettings(), account: new class extends mock<CopilotClient['rpc']['account']>() { }, sandbox: { proxyCa: new class extends mock<CopilotClient['rpc']['sandbox']['proxyCa']>() { }, getHostSupport: async () => ({ supported: true, capabilities: [] }), checkRequirements: async () => { throw new Error('Unexpected checkRequirements'); }, verifyRequirements: async () => { throw new Error('Unexpected verifyRequirements'); } } },
		} as unknown as CopilotClient;
		const launcher = createTestLauncher(undefined, { [AgentHostCanvasesEnabledConfigKey]: true });
		const plan: CopilotSessionLaunchPlan = {
			kind: 'create',
			client,
			sessionId: 'session-1',
			isEphemeral: true,
			model: undefined,
			workingDirectory: testWorkingDirectory,
			resolvedAgentName: undefined,
			snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
			activeClientToolSet: new ActiveClientToolSet(),
			shellManager: undefined,
			githubCredentials: CopilotGitHubSessionCredentials.fromToken(undefined),
		};

		const wrapper = store.add(await launcher.launch(plan, testRuntime));
		assert.deepStrictEqual({
			requestExtensions: captured?.extensions?.enabled,
			requestCanvasRenderer: captured?.canvases?.requestRenderer,
			extensionSdkPath: captured?.extensions?.sdkPath,
			toolNames: captured?.tools?.definitions?.map(tool => tool.name),
			wrapperCanvasRuntimeEnabled: wrapper.canvasRuntimeEnabled,
		}, {
			requestExtensions: false,
			requestCanvasRenderer: false,
			extensionSdkPath: undefined,
			toolNames: [],
			wrapperCanvasRuntimeEnabled: false,
		});
	});

	test('does not request canvas extensions or rendering by default', async () => {
		let captured: Parameters<CopilotClient['createSession']>[0] | undefined;
		const session = {
			sessionId: 'session-1',
			on: () => () => { },
			disconnect: async () => { },
			rpc: { agent: emptyAgentCatalog, options: { update: async () => ({ success: true }) } },
		} as unknown as CopilotSession;
		const client = {
			createSession: async (config: Parameters<CopilotClient['createSession']>[0]) => {
				captured = config;
				return session;
			},
			resumeSession: async () => { throw new Error('Unexpected resume'); },
			rpc: { managedSettings: createUnmanagedCopilotSettings(), account: new class extends mock<CopilotClient['rpc']['account']>() { }, sandbox: { proxyCa: new class extends mock<CopilotClient['rpc']['sandbox']['proxyCa']>() { }, getHostSupport: async () => ({ supported: true, capabilities: [] }), checkRequirements: async () => { throw new Error('Unexpected checkRequirements'); }, verifyRequirements: async () => { throw new Error('Unexpected verifyRequirements'); } } },
		} as unknown as CopilotClient;
		const launcher = createTestLauncher();
		const plan: CopilotSessionLaunchPlan = {
			kind: 'create',
			client,
			sessionId: 'session-1',
			model: undefined,
			workingDirectory: testWorkingDirectory,
			resolvedAgentName: undefined,
			snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
			activeClientToolSet: new ActiveClientToolSet(),
			shellManager: undefined,
			githubCredentials: CopilotGitHubSessionCredentials.fromToken(undefined),
		};

		const wrapper = store.add(await launcher.launch(plan, testRuntime));
		assert.deepStrictEqual({
			requestExtensions: captured?.extensions?.enabled,
			requestCanvasRenderer: captured?.canvases?.requestRenderer,
			extensionSdkPath: captured?.extensions?.sdkPath,
			toolNames: captured?.tools?.definitions?.map(tool => tool.name),
			wrapperCanvasRuntimeEnabled: wrapper.canvasRuntimeEnabled,
		}, {
			requestExtensions: false,
			requestCanvasRenderer: false,
			extensionSdkPath: undefined,
			toolNames: [],
			wrapperCanvasRuntimeEnabled: false,
		});
	});
});

suite('CopilotSessionLauncher resume fallback', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	class TestSdkError extends Error {
		constructor(message: string, readonly code: number) {
			super(message);
		}
	}

	function createResumeFailingLaunch(message: string, code = -32603, sessionOpenTelemetry: IAgentHostSessionOpenTelemetry = noopSessionOpenTelemetry, logService: ILogService = new NullLogService()): { readonly launcher: CopilotSessionLauncher; readonly plan: CopilotSessionLaunchPlan; readonly getCreateSessionCalls: () => number; readonly interactiveUserOptions: boolean[] } {
		let createSessionCalls = 0;
		const interactiveUserOptions: boolean[] = [];
		const session = {
			sessionId: 'session-1',
			on: () => () => { },
			disconnect: async () => { },
			rpc: { agent: emptyAgentCatalog, options: { update: async () => ({ success: true }) } },
		} as unknown as CopilotSession;
		const client = {
			createSession: async (config: ResumeSessionOptions) => {
				reportManagedSettings(config);
				interactiveUserOptions.push(config.github?.interactiveUser === true);
				createSessionCalls++;
				return session;
			},
			resumeSession: async (_sessionId: string, config: ResumeSessionOptions) => {
				interactiveUserOptions.push(config.github?.interactiveUser === true);
				throw new TestSdkError(message, code);
			},
			deleteSession: async () => { assert.fail('Unexpected deletion'); },
			rpc: { managedSettings: createUnmanagedCopilotSettings(), account: new class extends mock<CopilotClient['rpc']['account']>() { }, sandbox: { proxyCa: new class extends mock<CopilotClient['rpc']['sandbox']['proxyCa']>() { }, getHostSupport: async () => ({ supported: true, capabilities: [] }), checkRequirements: async () => { throw new Error('Unexpected checkRequirements'); }, verifyRequirements: async () => { throw new Error('Unexpected verifyRequirements'); } } },
		};
		return {
			launcher: createTestLauncher(undefined, {}, logService, sessionOpenTelemetry),
			plan: {
				client,
				extensionSdkPath: '/copilot-sdk',
				sessionId: 'session-1',
				workingDirectory: testWorkingDirectory,
				resolvedAgentName: undefined,
				snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
				activeClientToolSet: new ActiveClientToolSet(),
				shellManager: undefined,
				githubCredentials: CopilotGitHubSessionCredentials.fromToken(undefined),
				kind: 'resume',
				fallback: { model: undefined },
			},
			getCreateSessionCalls: () => createSessionCalls,
			interactiveUserOptions,
		};
	}

	test('falls back to createSession after a Start Over truncate leaves the session empty', async () => {
		const { launcher, plan, getCreateSessionCalls, interactiveUserOptions } = createResumeFailingLaunch(`Request session.resume failed with message: LocalRpcSession: 'session.getMessages' returned no events for session session-1`);

		const sessions = new DisposableStore();
		try {
			sessions.add(await launcher.launch(plan, testRuntime));
			assert.deepStrictEqual({ createSessionCalls: getCreateSessionCalls(), interactiveUserOptions }, { createSessionCalls: 1, interactiveUserOptions: [true, true] });
		} finally {
			sessions.dispose();
			await launcher.disposeByokProxyHandle();
		}
	});

	test('does not clear a requested native selection after a resume agent-not-found error', async () => {
		const { launcher, plan, getCreateSessionCalls, interactiveUserOptions } = createResumeFailingLaunch('Custom agent \'native:reviewer\' not found');
		const nativeAgent = {
			type: CustomizationType.Agent, id: 'native:reviewer',
			name: 'Reviewer', uri: URI.file('/plugin/agents/reviewer.agent.md').toString(),
		} as const;
		await assert.rejects(launcher.launch({
			...plan, resolvedAgentName: nativeAgent.id,
			snapshot: { ...plan.snapshot, nativeAgents: [nativeAgent] },
		}, testRuntime), /Custom agent 'native:reviewer' not found/);
		assert.deepStrictEqual({ creates: getCreateSessionCalls(), interactiveUserOptions }, { creates: 0, interactiveUserOptions: [true] });
	});

	test('reports SDK resume failure and fallback creation milestones', async () => {
		const milestones: string[] = [];
		const sessionOpenTelemetry: IAgentHostSessionOpenTelemetry = {
			...noopSessionOpenTelemetry,
			withSdkResume: async (session, operation) => {
				milestones.push(`start:${session.scheme}`);
				try {
					const result = await operation();
					milestones.push('complete:success');
					return result;
				} catch (error) {
					milestones.push('complete:failure');
					throw error;
				}
			},
			sdkResumeFallbackCreated: () => milestones.push('complete:fallbackCreate'),
		};
		const { launcher, plan } = createResumeFailingLaunch(`Request session.resume failed with message: LocalRpcSession: 'session.getMessages' returned no events for session session-1`, -32603, sessionOpenTelemetry);

		const sessions = new DisposableStore();
		try {
			sessions.add(await launcher.launch(plan, testRuntime));
			assert.deepStrictEqual(milestones, [
				'start:copilotcli',
				'complete:failure',
				'complete:fallbackCreate',
			]);
		} finally {
			sessions.dispose();
			await launcher.disposeByokProxyHandle();
		}
	});

	test('falls back to createSession when the SDK reports the session was not found', async () => {
		const { launcher, plan, getCreateSessionCalls } = createResumeFailingLaunch('Request session.resume failed with message: Session not found: session-1');

		const sessions = new DisposableStore();
		try {
			sessions.add(await launcher.launch(plan, testRuntime));
			assert.strictEqual(getCreateSessionCalls(), 1);
		} finally {
			sessions.dispose();
			await launcher.disposeByokProxyHandle();
		}
	});

	test('opens the session created after a failed resume in the same permission mode', async () => {
		const { launcher, plan } = createResumeFailingLaunch('Request session.resume failed with message: Session not found: session-1');
		const modes: unknown[] = [];
		const client = plan.client;
		const { createSession, resumeSession } = client;
		client.createSession = config => { modes.push(['create', config.permissions?.mode]); return createSession.call(client, config); };
		client.resumeSession = (id, config) => { modes.push(['resume', config.permissions?.mode]); return resumeSession.call(client, id, config); };

		const sessions = new DisposableStore();
		try {
			sessions.add(await launcher.launch(plan, { ...testRuntime, resolveInitialPermissionMode: () => 'allow-all' }));
			assert.deepStrictEqual(modes, [['resume', 'allow-all'], ['create', 'allow-all']]);
		} finally {
			sessions.dispose();
			await launcher.disposeByokProxyHandle();
		}
	});

	test('does not replace a session with an empty one after a transient network failure', async () => {
		// Regression: this used to fall through to `createSession`, presenting a
		// session with real history as having zero turns — which the empty-session
		// GC then deleted along with its worktree.
		const { launcher, plan, getCreateSessionCalls } = createResumeFailingLaunch('Request session.resume failed with message: network fetch failed: request failed: error sending request for url (https://api.github.com/copilot_internal/user)');

		try {
			await assert.rejects(() => launcher.launch(plan, testRuntime), /network fetch failed/);
			assert.strictEqual(getCreateSessionCalls(), 0);
		} finally {
			await launcher.disposeByokProxyHandle();
		}
	});

	test('logs resume failure without replacing the session for an unrecognized -32603', async () => {
		const logService = new CapturingLogService();
		const { launcher, plan, getCreateSessionCalls } = createResumeFailingLaunch('Request session.resume failed with message: session resume failed: GenericFailure, subagent telemetry projection state is not initialized', -32603, noopSessionOpenTelemetry, logService);

		try {
			await assert.rejects(() => launcher.launch(plan, testRuntime), /subagent telemetry projection state is not initialized/);
			const resumeLogs = logService.infos.filter(message => message.includes('SDK resumeSession '));
			const attemptIds = resumeLogs.map(message => message.match(/attemptId=(?<id>[\da-f-]{36})/)?.groups?.id);
			assert.deepStrictEqual({
				createSessionCalls: getCreateSessionCalls(),
				preparation: logService.infos.find(message => message.includes('Preparing SDK session:')),
				resumeLogs: resumeLogs.map(message => message.replace(/attemptId=[\da-f-]+/g, 'attemptId=<id>').replace(/elapsedMs=\d+$/, 'elapsedMs=<ms>')),
				attemptCount: new Set(attemptIds).size,
				missingAttemptId: attemptIds.includes(undefined),
			}, {
				createSessionCalls: 0,
				preparation: `[Copilot:session-1] Preparing SDK session: kind=resume, configuration=${testRuntime.launchOwner.toString()}, chat=${testRuntime.chatUri.toString()}`,
				resumeLogs: [
					'[Copilot:session-1] SDK resumeSession started: attemptId=<id>',
					'[Copilot:session-1] SDK resumeSession settled: attemptId=<id>, outcome=error, elapsedMs=<ms>',
				],
				attemptCount: 1,
				missingAttemptId: false,
			});
		} finally {
			await launcher.disposeByokProxyHandle();
		}
	});

	test('does not replace a corrupted session file with an empty session', async () => {
		const { launcher, plan, getCreateSessionCalls } = createResumeFailingLaunch('Request session.resume failed with message: Session file is corrupted (line 19567: data.compactionTokensUsed.copilotUsage.tokenDetails.0.batchSize: Number must be greater than 0)');

		try {
			await assert.rejects(() => launcher.launch(plan, testRuntime), /Session file is corrupted/);
			assert.strictEqual(getCreateSessionCalls(), 0);
		} finally {
			await launcher.disposeByokProxyHandle();
		}
	});
});

suite('CopilotSessionLauncher execution subagent', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(kind: 'create' | 'resume', defaultEnabled: boolean, runtimeAvailable: boolean, hasClientTool = true, setToolsError?: Error, catalogError?: Error) {
		const toolUpdates: string[][] = [];
		const logService = new CapturingLogService();
		let descriptorRequests = 0;
		let disconnects = 0;
		let clientToolConfiguration: ICopilotClientToolConfiguration | undefined;
		const launchConfigurations: (CreateSessionOptions | ResumeSessionOptions | undefined)[] = [];
		const session = {
			sessionId: 'execution-session',
			on: () => () => { },
			disconnect: async () => { disconnects++; },
			setTools: async (tools: Parameters<CopilotSession['setTools']>[0]) => {
				if (setToolsError) {
					throw setToolsError;
				}
				toolUpdates.push(tools.map(tool => tool.name));
			},
			rpc: {
				agent: emptyAgentCatalog,
				options: { update: async () => ({ success: true }) },
				tools: {
					getBuiltinDescriptors: async () => {
						descriptorRequests++;
						if (catalogError) {
							throw catalogError;
						}
						return { tools: runtimeAvailable ? [{ name: 'execution_subagent' }] : [] };
					},
				},
			},
		} as unknown as CopilotSession;
		const launcher = createTestLauncher(undefined, {
			[CopilotCliConfigKey.ExecutionSubagent]: defaultEnabled,
			[CopilotCliConfigKey.ModelCapabilityOverrides]: {
				'*': { availableTools: ['builtin:*', 'custom:*'], excludedTools: ['mcp:*'] },
			},
		}, logService);
		const base = {
			client: returningSession(session, configuration => launchConfigurations.push(configuration)),
			extensionSdkPath: '/copilot-sdk',
			sessionId: session.sessionId,
			workingDirectory: testWorkingDirectory,
			resolvedAgentName: undefined,
			snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: hasClientTool ? [{ name: 'executionSubagent' }, { name: 'clientRead' }] : [], plugins: [], mcpServers: {} },
			activeClientToolSet: new ActiveClientToolSet(),
			shellManager: undefined,
			githubCredentials: CopilotGitHubSessionCredentials.fromToken('token'),
		};
		const plan: CopilotSessionLaunchPlan = kind === 'create'
			? { ...base, kind, model: undefined }
			: { ...base, kind, fallback: { model: undefined } };
		const runtime: ICopilotSessionRuntime = {
			...testRuntime,
			configureClientTools: configuration => { clientToolConfiguration = configuration; },
			createClientSdkTools: () => base.snapshot.tools.map(tool => ({
				name: tool.name,
				description: tool.name,
				handler: () => 'done',
			})),
		};
		return {
			launch: () => launcher.launch(plan, runtime), toolUpdates, logService,
			descriptorRequests: () => descriptorRequests, disconnects: () => disconnects,
			launchConfigurations, initialDefinitions: base.snapshot.tools,
			configuration: () => clientToolConfiguration,
			replaceTools: async (tools: Tool[]) => {
				assert.ok(clientToolConfiguration);
				await clientToolConfiguration.replaceTools(session, clientToolConfiguration.resolve(tools.map(tool => ({ name: tool.name })), tools).tools);
			},
		};
	}

	for (const kind of ['create', 'resume'] as const) {
		test(`${kind}: SDK initialization uses the exact tool configuration compared during reconciliation`, async () => {
			const fixture = setup(kind, true, false);
			store.add(await fixture.launch());
			const configuration = fixture.configuration();
			const actual = fixture.launchConfigurations[0];
			assert.ok(configuration);
			assert.ok(actual);
			assert.deepStrictEqual({
				actual: {
					systemMessage: actual.systemMessage,
					tools: { search: actual.tools?.search, excludedTools: actual.tools?.excludedTools },
					agents: { definitions: actual.agents?.definitions },
				},
				desired: configuration.resolve(fixture.initialDefinitions).sessionConfig,
			}, {
				actual: configuration.sessionConfig,
				desired: configuration.sessionConfig,
			});
		});

		for (const defaultEnabled of [false, true]) {
			for (const runtimeAvailable of [false, true]) {
				test(`${kind}: runtime execution availability=${runtimeAvailable} controls client tool suppression with VS Code default=${defaultEnabled}`, async () => {
					const fixture = setup(kind, defaultEnabled, runtimeAvailable);
					store.add(await fixture.launch());
					assert.deepStrictEqual({
						descriptorRequests: fixture.descriptorRequests(),
						toolUpdates: fixture.toolUpdates,
					}, {
						descriptorRequests: 1,
						toolUpdates: runtimeAvailable ? [['clientRead']] : [],
					});
				});
			}
		}
		for (const message of ['Method not found: tools.getBuiltinDescriptors', 'Runtime tool catalog RPC failed']) {
			test(`${kind}: keeps the extension execution tool when the runtime catalog fails with ${message}`, async () => {
				const error = new Error(message);
				const fixture = setup(kind, false, false, true, undefined, error);
				store.add(await fixture.launch());
				assert.deepStrictEqual({
					descriptorRequests: fixture.descriptorRequests(),
					toolUpdates: fixture.toolUpdates,
					disconnects: fixture.disconnects(),
					warnings: fixture.logService.warnings,
				}, {
					descriptorRequests: 1,
					toolUpdates: [],
					disconnects: 0,
					warnings: [{
						message: '[Copilot:execution-session] Could not resolve runtime tool catalog; keeping extension execution tool',
						args: [error],
					}],
				});
			});
		}
	}

	test('does not resolve the runtime tool catalog when the extension execution tool is absent', async () => {
		const fixture = setup('create', true, true, false);
		store.add(await fixture.launch());
		assert.deepStrictEqual({ descriptorRequests: fixture.descriptorRequests(), toolUpdates: fixture.toolUpdates }, {
			descriptorRequests: 0, toolUpdates: [],
		});
	});

	for (const initiallyPresent of [false, true]) {
		test(`live replacement keeps the extension execution tool suppressed when initially present=${initiallyPresent}`, async () => {
			const fixture = setup('create', true, true, initiallyPresent);
			store.add(await fixture.launch());
			await fixture.replaceTools([{ name: 'executionSubagent', handler: () => 'done' }, { name: 'newClient', handler: () => 'done' }]);
			assert.deepStrictEqual({ requests: fixture.descriptorRequests(), updates: fixture.toolUpdates }, {
				requests: 1,
				updates: [...(initiallyPresent ? [['clientRead']] : []), ['newClient']],
			});
		});
	}

	test('disconnects and surfaces a failure to remove the competing extension execution tool', async () => {
		const error = new Error('setTools failed');
		const fixture = setup('resume', false, true, true, error);
		await assert.rejects(fixture.launch(), failure => failure === error);
		assert.strictEqual(fixture.disconnects(), 1);
	});
});

suite('CopilotSessionLauncher verbosity', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function applyVerbosity(verbosity: Verbosity): Promise<void> {
		const launcher = createTestLauncher() as unknown as {
			_applyVerbosity(session: CopilotSession, verbosity: Verbosity, sessionId: string): Promise<void>;
		};
		const session = {
			rpc: {
				options: {
					update: async (options: unknown) => { updates.push(options); return { success: true }; },
				},
			},
		} as unknown as CopilotSession;
		return launcher._applyVerbosity(session, verbosity, 'session-1');
	}

	const updates: unknown[] = [];

	setup(() => updates.length = 0);

	test('forwards the requested verbosity', async () => {
		await applyVerbosity('high');

		assert.deepStrictEqual(updates, [{ inference: { verbosity: 'high' } }]);
	});
});

suite('CopilotSessionLauncher GPT-5.6 customizations', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('does not apply GPT-5.6 verbosity to a session using another model', async () => {
		const updates: unknown[] = [];
		const session = {
			sessionId: 'session-1',
			on: () => () => { },
			disconnect: async () => { },
			rpc: { agent: emptyAgentCatalog, nextActionPrediction: { reportInteraction: async () => { }, updateInput: async () => { }, reportSessions: async () => { } }, options: { update: async (options: unknown) => { updates.push(options); return { success: true }; } } },
		} as unknown as CopilotSession;
		const launcher = createTestLauncher();
		const plan: CopilotSessionLaunchPlan = {
			kind: 'create',
			client: returningSession(session),
			extensionSdkPath: '/copilot-sdk',
			sessionId: 'session-1',
			workingDirectory: testWorkingDirectory,
			resolvedAgentName: undefined,
			snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
			activeClientToolSet: new ActiveClientToolSet(),
			shellManager: undefined,
			githubCredentials: CopilotGitHubSessionCredentials.fromToken(undefined),
			model: { id: 'claude-sonnet-4.5', config: {} },
		};

		const wrapper = await launcher.launch(plan, testRuntime);
		try {
			assert.deepStrictEqual(updates, [{ permissions: { sandbox: { enabled: false } } }, { execution: { nextActionPrediction: { enabled: false, workIq: false, answerQuestions: false, applySteers: false, suggestReplies: true, suggestSteers: true, suggestRedrafts: true, suggestAnswers: true, suggestPlanReviews: true } } }]);
		} finally {
			wrapper.dispose();
			await launcher.disposeByokProxyHandle();
		}
	});

	// The runtime reports success for any patch it accepts and signals real problems by
	// failing the request, so a rejected RPC — not a `success: false` body — is the path
	// a genuine launch-time update failure takes.
	test('fails the launch closed and disconnects when a launch-time session update fails', async () => {
		let disconnected = false;
		const session = {
			sessionId: 'session-1',
			on: () => () => { },
			disconnect: async () => { disconnected = true; },
			rpc: { agent: emptyAgentCatalog, options: { update: async () => { throw new Error('connection closed'); } } },
		} as unknown as CopilotSession;
		const launcher = createTestLauncher();
		const plan: CopilotSessionLaunchPlan = {
			kind: 'create',
			client: returningSession(session),
			extensionSdkPath: '/copilot-sdk',
			sessionId: 'session-1',
			workingDirectory: testWorkingDirectory,
			resolvedAgentName: undefined,
			snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
			activeClientToolSet: new ActiveClientToolSet(),
			shellManager: undefined,
			githubCredentials: CopilotGitHubSessionCredentials.fromToken(undefined),
			model: { id: 'claude-sonnet-4.5', config: {} },
		};

		await assert.rejects(() => launcher.launch(plan, testRuntime), /connection closed/);
		assert.strictEqual(disconnected, true, 'expected the orphaned session to be disconnected');
		await launcher.disposeByokProxyHandle();
	});

	for (const kind of ['create', 'resume'] as const) {
		test(`applies GPT-5.6 verbosity without overriding reasoning summary on ${kind}`, async () => {
			const updates: unknown[] = [];
			const session = {
				sessionId: 'session-1',
				on: () => () => { },
				disconnect: async () => { },
				rpc: { agent: emptyAgentCatalog, nextActionPrediction: { reportInteraction: async () => { }, updateInput: async () => { }, reportSessions: async () => { } }, options: { update: async (options: unknown) => { updates.push(options); return { success: true }; } } },
			} as unknown as CopilotSession;
			const launcher = createTestLauncher();
			const model: ModelSelection = { id: 'gpt-5.6-sol', config: {} };
			const plan: CopilotSessionLaunchPlan = {
				client: returningSession(session),
				extensionSdkPath: '/copilot-sdk',
				sessionId: 'session-1',
				workingDirectory: testWorkingDirectory,
				resolvedAgentName: undefined,
				snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
				activeClientToolSet: new ActiveClientToolSet(),
				shellManager: undefined,
				githubCredentials: CopilotGitHubSessionCredentials.fromToken(undefined),
				...(kind === 'create' ? { kind, model } : { kind, fallback: { model } }),
			};

			const wrapper = await launcher.launch(plan, testRuntime);
			try {
				assert.deepStrictEqual(updates, [
					{ permissions: { sandbox: { enabled: false } } },
					{ inference: { verbosity: 'medium' } },
					{ execution: { nextActionPrediction: { enabled: false, workIq: false, answerQuestions: false, applySteers: false, suggestReplies: true, suggestSteers: true, suggestRedrafts: true, suggestAnswers: true, suggestPlanReviews: true } } },
				]);
			} finally {
				wrapper.dispose();
				await launcher.disposeByokProxyHandle();
			}
		});
	}
});

/**
 * Covers the reasoning-effort resolution fed into `createSession` and
 * `CopilotAgent._changeModel`: a valid capability override wins over the model
 * picker's thinking level, and degrades to the picker value otherwise.
 */
suite('getCopilotReasoningEffort', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a valid override wins over the picker value; an invalid or absent override falls back', () => {
		const model: ModelSelection = { id: 'gpt-5', config: { thinkingLevel: 'medium' } };
		assert.deepStrictEqual(
			[
				getCopilotReasoningEffort(model),
				getCopilotReasoningEffort(model, 'xhigh'),
				getCopilotReasoningEffort(model, 'turbo'),
				getCopilotReasoningEffort(undefined, 'high'),
				getCopilotReasoningEffort(undefined),
			],
			['medium', 'xhigh', 'medium', 'high', undefined]
		);
	});

	test('accepts Copilot-host reasoningEffort while preserving legacy client selections', () => {
		assert.deepStrictEqual([
			getCopilotReasoningEffort({ id: 'gpt-5', config: { reasoningEffort: 'high' } }),
			getCopilotReasoningEffort({ id: 'gpt-5', config: { reasoningEffort: 'high' } }, 'low'),
			getCopilotReasoningEffort({ id: 'gpt-5', config: { thinkingLevel: 'low', reasoningEffort: 'high' } }),
			getCopilotReasoningEffort({ id: 'gpt-5', config: { reasoningEffort: 'unsupported' } }),
		], ['high', 'low', 'low', undefined]);
	});

	// The model picker's options are `supportedReasoningEfforts.filter(isCopilotReasoningEffort)`,
	// so any tier this guard rejects silently disappears from the picker — that is how `'max'`
	// went missing. The guard must therefore recognize every canonical tier; re-introducing a
	// narrower private allow-list here has to fail.
	test('recognizes every canonical reasoning-effort tier so none is dropped from the picker', () => {
		assert.deepStrictEqual({
			accepted: reasoningEffortLevels.filter(isCopilotReasoningEffort),
			rejectsUnknown: isCopilotReasoningEffort('turbo'),
		}, {
			accepted: [...reasoningEffortLevels],
			rejectsUnknown: false,
		});
	});
});

/** A specific entry wins over `*`, which wins over the picker; invalid falls through. */
suite('resolveCopilotReasoningEffort', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	/** Stubs the config service with a fixed root-value bag. */
	function configOf(values: SchemaValues<typeof copilotCliConfigSchema.definition>): Pick<IAgentConfigurationService, 'getRootValue'> {
		// `never` satisfies the generic return type without widening to `any`.
		return { getRootValue: (_schema, key) => values[key as keyof typeof values] as never };
	}

	test('a specific entry beats the wildcard beats the picker; invalid values fall through', () => {
		const log = new NullLogService();
		const model: ModelSelection = { id: 'gpt-5', config: { thinkingLevel: 'medium' } };
		assert.deepStrictEqual(
			[
				// a specific entry wins over the picker
				resolveCopilotReasoningEffort(model, configOf({ modelCapabilityOverrides: { 'gpt-5': { reasoningEffort: 'low' } } }), log, 's1'),
				// the wildcard applies to any model; a specific entry wins over it
				resolveCopilotReasoningEffort(model, configOf({ modelCapabilityOverrides: { '*': { reasoningEffort: 'high' } } }), log, 's1'),
				resolveCopilotReasoningEffort(model, configOf({ modelCapabilityOverrides: { '*': { reasoningEffort: 'high' }, 'gpt-5': { reasoningEffort: 'low' } } }), log, 's1'),
				// an invalid specific value is ignored, so it cannot mask the wildcard
				resolveCopilotReasoningEffort(model, configOf({ modelCapabilityOverrides: { '*': { reasoningEffort: 'high' }, 'gpt-5': { reasoningEffort: 'turbo' } } }), log, 's1'),
				// an invalid value falls through to the picker
				resolveCopilotReasoningEffort(model, configOf({ modelCapabilityOverrides: { 'gpt-5': { reasoningEffort: 'turbo' } } }), log, 's1'),
				// nothing configured → picker value
				resolveCopilotReasoningEffort(model, configOf({}), log, 's1'),
				// no model (server-side "Auto"): the `*` entry still matches, but a
				// model-id entry cannot
				resolveCopilotReasoningEffort(undefined, configOf({ modelCapabilityOverrides: { '*': { reasoningEffort: 'low' } } }), log, 's1'),
				resolveCopilotReasoningEffort(undefined, configOf({ modelCapabilityOverrides: { 'gpt-5': { reasoningEffort: 'low' } } }), log, 's1'),
			],
			['low', 'high', 'low', 'high', 'medium', 'medium', 'low', undefined]
		);
	});

	test('an on-device row\'s Off (none) is sent as minimal, which the runtime forwards; other models and levels are unchanged', () => {
		const log = new NullLogService();
		const resolve = (id: string, thinkingLevel: string) => resolveCopilotReasoningEffort({ id, config: { thinkingLevel } }, configOf({}), log, 's1');
		assert.deepStrictEqual({
			localOff: resolve('vscode-on-device/Qwen3.5-4B-Q4-K-M', 'none'),
			localOn: resolve('vscode-on-device/Qwen3.5-4B-Q4-K-M', 'medium'),
			localHigh: resolve('vscode-on-device/MAI-Code-1.1-Flash', 'high'),
			cloudNone: resolve('gpt-5', 'none'),
		}, {
			localOff: 'minimal',
			localOn: 'medium',
			localHigh: 'high',
			cloudNone: 'none',
		});
	});

	test('resolveConfiguredReasoningEffortOverride reports only the configured override, never the picker value', () => {
		const log = new NullLogService();
		const model: ModelSelection = { id: 'gpt-5', config: { thinkingLevel: 'medium' } };
		assert.deepStrictEqual(
			[
				// same resolution as above...
				resolveConfiguredReasoningEffortOverride(model, configOf({ modelCapabilityOverrides: { 'gpt-5': { reasoningEffort: 'low' } } }), log, 's1'),
				resolveConfiguredReasoningEffortOverride(model, configOf({ modelCapabilityOverrides: { '*': { reasoningEffort: 'high' } } }), log, 's1'),
				// ...but no picker fallback: unconfigured or invalid means "leave it alone"
				resolveConfiguredReasoningEffortOverride(model, configOf({ modelCapabilityOverrides: { 'gpt-5': { reasoningEffort: 'turbo' } } }), log, 's1'),
				resolveConfiguredReasoningEffortOverride(model, configOf({}), log, 's1'),
			],
			['low', 'high', undefined, undefined]
		);
	});
});

/** Auto's "Optimize for" preference shares the extension's override. */
suite('getCopilotAutoTier', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	// A provider that advertises the classic tiers; tests that need other provider tiers, or none, set their own.
	setup(() => setAdvertisedAutoModeTiers(autoModeTiers));
	teardown(() => setAdvertisedAutoModeTiers(undefined));

	test('reads a valid profile from the Auto model only', () => {
		assert.deepStrictEqual(
			[
				getCopilotAutoTier({ id: 'auto', config: { tier: 'intelligence' } }),
				// The picker's default is a real selection, forwarded like any other.
				getCopilotAutoTier({ id: 'auto', config: { tier: 'balance' } }),
				// Retired selections are translated before they reach the runtime.
				getCopilotAutoTier({ id: 'auto', config: { tier: 'max' } }),
				getCopilotAutoTier({ id: 'auto' }),
				// A profile left on a concrete model by an earlier Auto selection.
				getCopilotAutoTier({ id: 'gpt-5', config: { tier: 'efficiency' } }),
				getCopilotAutoTier(undefined),
			],
			['intelligence', 'balance', 'intelligence', undefined, undefined, undefined]
		);
	});

	test('accepts Copilot-host autoTier while preserving legacy client selections', () => {
		assert.deepStrictEqual([
			getCopilotAutoTier({ id: 'auto', config: { autoTier: 'intelligence' } }),
			getCopilotAutoTier({ id: 'auto', config: { tier: 'efficiency', autoTier: 'intelligence' } }),
			getCopilotAutoTier({ id: 'gpt-5', config: { autoTier: 'intelligence' } }),
			getCopilotAutoTier({ id: 'auto', config: { autoTier: 'unsupported' } }),
		], ['intelligence', 'efficiency', undefined, undefined]);
	});

	test('accepts exactly the provider-advertised tiers, and leaves any tier to the runtime until they are known', () => {
		const tiersOf = () => ['balance', 'hydrafusion', 'efficiency', 'premium-v2'].map(tier => getCopilotAutoTier({ id: 'auto', config: { tier } }));
		let advertised, noneRunnable;
		try {
			setAdvertisedAutoModeTiers(['balance', 'hydrafusion', 'premium-v2']);
			advertised = tiersOf();
			setAdvertisedAutoModeTiers([]);
			noneRunnable = tiersOf();
		} finally {
			setAdvertisedAutoModeTiers(undefined);
		}
		assert.deepStrictEqual({ advertised, noneRunnable, noMetadata: tiersOf() }, {
			advertised: ['balance', 'hydrafusion', undefined, 'premium-v2'],
			noneRunnable: [undefined, undefined, undefined, undefined],
			// The runtime validates a tier against its own catalog until the provider's tiers are known here.
			noMetadata: ['balance', 'hydrafusion', 'efficiency', 'premium-v2'],
		});
	});

	test('under Fusion, runs Efficiency as Balance only while the provider accepts Balance', () => {
		const log = new NullLogService();
		const configurationService = { getRootValue: () => undefined } as Parameters<typeof resolveCopilotAutoTier>[1];
		const resolve = () => resolveCopilotAutoTier({ id: 'auto', config: { tier: 'efficiency' } }, configurationService, log, 'session');
		let withBalance, withoutBalance;
		try {
			setAdvertisedAutoModeTiers(['efficiency', 'balance', 'hydrafusion'], true);
			withBalance = resolve();
			setAdvertisedAutoModeTiers(['efficiency', 'hydrafusion'], true);
			withoutBalance = resolve();
		} finally {
			setAdvertisedAutoModeTiers(undefined);
		}
		// Until the provider's tiers are known, neither is whether Auto is Fusion, so the runtime gets the tier as is.
		assert.deepStrictEqual({ withBalance, withoutBalance, noProviderTiers: resolve() }, { withBalance: 'balance', withoutBalance: undefined, noProviderTiers: 'efficiency' });
	});

	test('under Fusion, an Efficiency override the provider cannot run as Balance still takes precedence over the picker', () => {
		const configurationService = {
			getRootValue: (_schema: unknown, key: string) => key === CopilotCliConfigKey.AutoModeTierOverride ? 'efficiency' : undefined,
		} as Parameters<typeof resolveCopilotAutoTier>[1];
		let tier;
		try {
			setAdvertisedAutoModeTiers(['efficiency', 'hydrafusion'], true);
			tier = resolveCopilotAutoTier({ id: 'auto', config: { tier: 'hydrafusion' } }, configurationService, new NullLogService(), 'session');
		} finally {
			setAdvertisedAutoModeTiers(undefined);
		}
		assert.strictEqual(tier, undefined);
	});

	test('pins inline chat on Fusion to the fast tier, whatever effort level the picker holds', () => {
		const log = new NullLogService();
		const configOf = (override?: string) => ({
			getRootValue: (_schema: unknown, key: string) => key === CopilotCliConfigKey.AutoModeTierOverride ? override : undefined,
		}) as Parameters<typeof resolveCopilotAutoTier>[1];
		const resolve = (model: ModelSelection, isInlineChat: boolean, override?: string) => resolveCopilotAutoTier(model, configOf(override), log, 'session', isInlineChat);
		const fusion: ModelSelection = { id: 'auto', config: { tier: 'hydrafusion' } };
		let result;
		try {
			setAdvertisedAutoModeTiers(['balance', 'hydrafusion', 'fast'], true);
			const fusionTiers = {
				inline: resolve(fusion, true),
				inlineWithoutPreference: resolve({ id: 'auto' }, true),
				inlineConcreteModel: resolve({ id: 'gpt-5', config: { tier: 'hydrafusion' } }, true),
				inlineWithOverride: resolve(fusion, true, 'balance'),
				panel: resolve(fusion, false),
			};
			setAdvertisedAutoModeTiers(['balance', 'hydrafusion'], true);
			const fastNotAccepted = resolve(fusion, true);
			setAdvertisedAutoModeTiers(['efficiency', 'balance', 'fast']);
			const inlineNotFusion = resolve({ id: 'auto', config: { tier: 'efficiency' } }, true);
			// Until the provider's tiers are known, inline chat runs at the runtime's default rather than at a deeper preference.
			setAdvertisedAutoModeTiers(undefined);
			result = { ...fusionTiers, fastNotAccepted, inlineNotFusion, inlineTiersUnknown: resolve(fusion, true), panelTiersUnknown: resolve(fusion, false) };
		} finally {
			setAdvertisedAutoModeTiers(undefined);
		}
		assert.deepStrictEqual(result, {
			inline: 'fast',
			inlineWithoutPreference: 'fast',
			inlineConcreteModel: undefined,
			inlineWithOverride: 'balance',
			panel: 'hydrafusion',
			fastNotAccepted: undefined,
			inlineNotFusion: 'efficiency',
			inlineTiersUnknown: undefined,
			panelTiersUnknown: 'hydrafusion',
		});
	});

	test('resolves the override before picker preferences', () => {
		const log = new NullLogService();
		const model: ModelSelection = { id: 'auto', config: { tier: 'efficiency' } };
		const configOf = (autoModeTierOverride?: string): Pick<IAgentConfigurationService, 'getRootValue'> => ({
			getRootValue: (schema, key) => {
				const value = copilotCliConfigSchema.values({ autoModeTierOverride })[key];
				return schema.validate(key, value) ? value : undefined;
			},
		});
		assert.deepStrictEqual(
			[
				resolveCopilotAutoTier(model, configOf(), log, 's1'),
				resolveCopilotAutoTier({ id: 'auto' }, configOf(), log, 's1'),
				resolveCopilotAutoTier({ id: 'gpt-5', config: { tier: 'efficiency' } }, configOf(), log, 's1'),
				resolveCopilotAutoTier(model, configOf('intelligence'), log, 's1'),
				resolveCopilotAutoTier(model, configOf('balance'), log, 's1'),
				resolveCopilotAutoTier(model, configOf('fast'), log, 's1'),
				resolveCopilotAutoTier({ id: 'gpt-5' }, configOf('intelligence'), log, 's1'),
			],
			['efficiency', undefined, undefined, 'intelligence', 'balance', 'efficiency', undefined]
		);
	});

	test('resolves an Efficiency preference or override to Balance only when the provider\'s tiers present Auto as Fusion', () => {
		const log = new NullLogService();
		const configOf = (autoModeTierOverride?: string): Pick<IAgentConfigurationService, 'getRootValue'> => ({
			getRootValue: (schema, key) => {
				const value = copilotCliConfigSchema.values({ autoModeTierOverride })[key];
				return schema.validate(key, value) ? value : undefined;
			},
		});
		const resolveAll = (providerTiers: string[] | undefined, fusion: boolean) => {
			try {
				setAdvertisedAutoModeTiers(providerTiers, fusion);
				return [
					resolveCopilotAutoTier({ id: 'auto', config: { tier: 'efficiency' } }, configOf(), log, 's1'),
					resolveCopilotAutoTier({ id: 'auto', config: { tier: 'intelligence' } }, configOf(), log, 's1'),
					resolveCopilotAutoTier({ id: 'auto' }, configOf('efficiency'), log, 's1'),
				];
			} finally {
				setAdvertisedAutoModeTiers(undefined);
			}
		};
		const isAutoAdvertisedAsFusionWith = (providerTiers: string[], fusion: boolean) => {
			try {
				setAdvertisedAutoModeTiers(providerTiers, fusion);
				return isAutoAdvertisedAsFusion();
			} finally {
				setAdvertisedAutoModeTiers(undefined);
			}
		};
		const providerTiers = ['efficiency', 'balance', 'intelligence'];
		assert.deepStrictEqual({
			fusion: resolveAll(providerTiers, true),
			providerTiersWithoutFusion: resolveAll(providerTiers, false),
			noProviderTiers: resolveAll(undefined, true),
			noRunnableProviderTiers: isAutoAdvertisedAsFusionWith([], true),
		}, {
			fusion: ['balance', 'intelligence', 'balance'],
			providerTiersWithoutFusion: ['efficiency', 'intelligence', 'efficiency'],
			noProviderTiers: ['efficiency', 'intelligence', 'efficiency'],
			noRunnableProviderTiers: false,
		});
	});
});

/**
 * Client tools are all `custom:`-source, so only a bare name, `custom:<name>` or
 * `custom:*` matches, and `excludedTools` wins — mirroring the SDK.
 */
suite('filterClientToolNames', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('applies allow/deny patterns with excludedTools winning; other sources never match', () => {
		const names = new Set(['openBrowserPage', 'readPage', 'runTask']);
		const resolve = (available?: string[], excluded?: string[]) => [...filterClientToolNames(names, available, excluded)].sort();
		assert.deepStrictEqual(
			[
				// no filters → same set (and same instance semantics: everything survives)
				resolve(undefined, undefined),
				// bare-name, source-qualified, and source-wildcard exclusion
				resolve(undefined, ['openBrowserPage']),
				resolve(undefined, ['custom:readPage']),
				resolve(undefined, ['custom:*']),
				// builtin/mcp patterns never match client tools
				resolve(undefined, ['builtin:*', 'mcp:*', 'bash']),
				// allowlist keeps only matches; excludedTools wins over availableTools
				resolve(['openBrowserPage', 'custom:readPage'], undefined),
				resolve(['custom:*'], ['openBrowserPage']),
			],
			[
				['openBrowserPage', 'readPage', 'runTask'],
				['readPage', 'runTask'],
				['openBrowserPage', 'runTask'],
				[],
				['openBrowserPage', 'readPage', 'runTask'],
				['openBrowserPage', 'readPage'],
				['readPage', 'runTask'],
			]
		);

		const withSearch = new Set([CLIENT_TOOL_SEARCH_REFERENCE_NAME, 'runTask']);
		const resolveSearch = (excluded: string[]) => [...filterClientToolNames(withSearch, undefined, excluded)].sort();
		assert.deepStrictEqual(
			[
				resolveSearch([`builtin:${RUNTIME_TOOL_SEARCH_TOOL_NAME}`]),
				resolveSearch(['builtin:*']),
				resolveSearch([RUNTIME_TOOL_SEARCH_TOOL_NAME]),
				// Client tools are custom-source even when they override a built-in.
				[...filterClientToolNames(withSearch, ['builtin:*'], undefined)],
			],
			[
				['runTask', 'toolSearch'],
				['runTask', 'toolSearch'],
				['runTask'],
				[],
			]
		);
	});

	test('keeps Agent Host and SDK tool-search names consistent', () => {
		const names = new Set([CLIENT_TOOL_SEARCH_REFERENCE_NAME]);
		assert.deepStrictEqual(
			[
				[...filterClientToolNames(names, [CLIENT_TOOL_SEARCH_REFERENCE_NAME], undefined)],
				[...filterClientToolNames(names, [RUNTIME_TOOL_SEARCH_TOOL_NAME], undefined)],
				[...filterClientToolNames(names, undefined, [`custom:${RUNTIME_TOOL_SEARCH_TOOL_NAME}`])],
				toSdkToolFilterPatterns([CLIENT_TOOL_SEARCH_REFERENCE_NAME, `custom:${CLIENT_TOOL_SEARCH_REFERENCE_NAME}`, 'builtin:*']),
			],
			[
				[CLIENT_TOOL_SEARCH_REFERENCE_NAME],
				[CLIENT_TOOL_SEARCH_REFERENCE_NAME],
				[],
				[RUNTIME_TOOL_SEARCH_TOOL_NAME, `custom:${RUNTIME_TOOL_SEARCH_TOOL_NAME}`, 'builtin:*'],
			]
		);
	});
});

/**
 * A resumed session keeps the effort the runtime journaled unless an override is
 * configured; `_createSession` resolves the full effort for a create.
 */
suite('normalizeToolFilterPatterns', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('expands a bare wildcard and coerces a lone string; unusable values read as unset', () => {
		assert.deepStrictEqual(
			[
				// a bare '*' is expanded, not dropped — an "exclude everything"
				// denylist must not degrade into "exclude nothing"
				normalizeToolFilterPatterns(['*']),
				normalizeToolFilterPatterns(['mcp:*', '*']),
				// a lone string reads as a one-element list
				normalizeToolFilterPatterns('mcp:*'),
				// an empty allowlist means "no tools", so it must not read as unset
				normalizeToolFilterPatterns([]),
				// not a list at all → unusable
				normalizeToolFilterPatterns(undefined),
				normalizeToolFilterPatterns(42),
				normalizeToolFilterPatterns(['ok', 7]),
			],
			[
				['builtin:*', 'mcp:*', 'custom:*'],
				['mcp:*', 'builtin:*', 'custom:*'],
				['mcp:*'],
				[],
				undefined,
				undefined,
				undefined,
			]
		);
	});
});

suite('CopilotSessionLauncher resume config', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/** Builds a launcher over a config service stubbed with a fixed root-value bag. */
	function createLauncher(store: DisposableStore, values: SchemaValues<typeof copilotCliConfigSchema.definition> & Record<string, unknown>, fileContents?: string | (() => string)): CopilotSessionLauncher {
		const services = new ServiceCollection();
		services.set(ILogService, new NullLogService());
		services.set(ICopilotHomeService, { _serviceBrand: undefined, home: URI.file('/copilot-home'), source: 'userHome' });
		services.set(IByokLmBridgeRegistry, new ByokLmBridgeRegistry());
		services.set(IAgentHostManagedSettingsService, store.add(new AgentHostManagedSettingsService()));
		services.set(IAgentConfigurationService, {
			_serviceBrand: undefined,
			getRootValue: (_schema: unknown, key: string) => values[key as keyof typeof values],
		} as unknown as IAgentConfigurationService);
		if (fileContents !== undefined) {
			services.set(IFileService, upcastPartial<IFileService>({
				readFile: async () => upcastPartial<IFileContent>({ value: VSBuffer.fromString(typeof fileContents === 'function' ? fileContents() : fileContents) }),
			}));
		}
		// The launcher's other dependencies are unused by this path and resolve
		// to `undefined` under the non-strict InstantiationService.
		const instantiationService = store.add(new InstantiationService(services));
		return instantiationService.createInstance(CopilotSessionLauncher);
	}

	/** Invokes the private config builder with a minimal resume plan. */
	async function buildResumeConfig(
		launcher: CopilotSessionLauncher,
		model: ModelSelection | undefined,
		snapshot: CopilotSessionLaunchPlan['snapshot'] = { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
		createClientSdkTools: ICopilotSessionRuntime['createClientSdkTools'] = () => [],
		runtimeOverrides: Partial<ICopilotSessionRuntime> = {},
		planOverrides: Pick<CopilotSessionLaunchPlan, 'isEphemeral' | 'additionalDirectories'> = {},
	): Promise<ResumeSessionOptions> {
		const plan = {
			kind: 'resume',
			client: { rpc: { managedSettings: createUnmanagedCopilotSettings() }, createSession: async () => { throw new Error('unused'); }, resumeSession: async () => { throw new Error('unused'); } },
			extensionSdkPath: '/copilot-sdk',
			sessionId: 'sess-1',
			workingDirectory: URI.file('/workspace'),
			resolvedAgentName: undefined,
			snapshot,
			activeClientToolSet: new ActiveClientToolSet(),
			shellManager: undefined,
			githubCredentials: CopilotGitHubSessionCredentials.fromToken('token'),
			fallback: { model },
			...planOverrides,
		};
		const runtime = { createClientSdkTools, createServerSdkTools: () => [], ...runtimeOverrides };
		return (await (launcher as unknown as { _buildSessionConfig(plan: unknown, runtime: unknown, onManagedSettingsResolved: () => void): Promise<{ config: ResumeSessionOptions }> })._buildSessionConfig(plan, runtime, () => { })).config;
	}

	test('excludes native dynamic workflow tools even when explicitly allowlisted', async () => {
		const store = disposables.add(new DisposableStore());
		const config = await buildResumeConfig(createLauncher(store, {
			modelCapabilityOverrides: { '*': { availableTools: disabledWorkflowTools, excludedTools: ['mcp:*'] } },
		}), { id: 'gpt-5' });
		assert.deepStrictEqual({
			availableTools: config.tools?.availableTools,
			excludedTools: config.tools?.excludedTools,
		}, {
			availableTools: disabledWorkflowTools,
			excludedTools: ['mcp:*', ...defaultDisabledTools, `builtin:${SEMANTIC_SEARCH_TOOL_NAME}`],
		});
	});

	test('live client tools retain host tools and launch-time description overrides', async () => {
		const store = disposables.add(new DisposableStore());
		let configuration: ICopilotClientToolConfiguration | undefined;
		const tool = (name: string): Tool => ({ name, description: name, handler: () => 'done' });
		await buildResumeConfig(createLauncher(store, {
			[AgentHostCanvasesEnabledConfigKey]: true,
			modelCapabilityOverrides: {
				'*': { promptOverrideString: 'toolDescriptions:\n  replacement:\n    description: Launch override' },
			},
		}), { id: 'gpt-5' }, undefined, () => [tool('original')], {
			createServerSdkTools: () => [tool('server')],
			createComputerUseActivationTools: async () => [tool('computer')],
			configureClientTools: value => { configuration = value; },
		});
		assert.ok(configuration);
		const replacements: Array<{ name: string; description?: string }[]> = [];
		await configuration.replaceTools({
			setTools: async tools => { replacements.push(tools.map(({ name, description }) => ({ name, description }))); },
		} as Pick<CopilotSession, 'setTools'> as CopilotSession, configuration.resolve([{ name: 'replacement' }], [tool('replacement')]).tools);
		assert.deepStrictEqual({
			hostNames: [...configuration.hostToolNames].sort(),
			replacements: replacements.map(tools => tools.filter(tool => tool.name !== CopilotExtensionsReloadToolName)),
			extensionRetained: replacements[0].some(tool => tool.name === CopilotExtensionsReloadToolName),
		}, {
			hostNames: ['computer', CopilotExtensionsReloadToolName, 'server'].sort(),
			replacements: [[{ name: 'replacement', description: 'Launch override' }, { name: 'server', description: 'server' }, { name: 'computer', description: 'computer' }]],
			extensionRetained: true,
		});
	});

	test('only launch-owned tool projections require restarting after client tool changes', async () => {
		const store = disposables.add(new DisposableStore());
		let configuration: ICopilotClientToolConfiguration | undefined;
		const definitions = [{ name: 'original' }];
		await buildResumeConfig(createLauncher(store, {
			modelCapabilityOverrides: { '*': { availableTools: ['custom:*'] } },
		}), { id: 'gpt-6-luna' }, { discoveredAgents: [], additionalRootInstructions: [], tools: definitions, plugins: [], mcpServers: {} }, undefined, {
			configureClientTools: value => { configuration = value; },
		});
		assert.ok(configuration);
		const appliedConfiguration = configuration;
		const changes: CopilotSessionLaunchPlan['snapshot']['tools'][] = [
			[{ name: 'replacement', description: 'New schema', inputSchema: { type: 'object' } }],
			[],
			[{ name: 'original', annotations: { readOnlyHint: true } }],
			[...definitions, { name: CLIENT_TOOL_SEARCH_REFERENCE_NAME }],
			[...definitions, { name: SEMANTIC_SEARCH_TOOL_NAME }],
			[...definitions, { name: 'openBrowserPage' }],
			[...definitions, { name: 'openBrowserPage' }, { name: 'clickElement' }],
		];
		assert.deepStrictEqual(changes.map(tools => isDeepStrictEqual(appliedConfiguration.sessionConfig, appliedConfiguration.resolve(tools).sessionConfig)), [true, true, false, false, false, true, false]);
	});

	test('translates custom-agent handoffs only when the feature is enabled', async () => {
		const store = disposables.add(new DisposableStore());
		const uri = URI.file('/workspace/.github/agents/planner.agent.md');
		const snapshot: CopilotSessionLaunchPlan['snapshot'] = {
			discoveredAgents: [toParsedAgent({ uri, name: 'Planner' })],
			additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {},
		};
		const results = [];
		for (const enabled of [undefined, false, true]) {
			const config = await buildResumeConfig(createLauncher(store, {
				[AgentHostHandoffsEnabledConfigKey]: enabled,
			}, '---\nname: Planner\ntools: [read_file]\nhandoffs: [{ label: Implement, agent: agent, prompt: Implement the plan. }]\n---\nPlan.'), undefined, snapshot);
			const agent = config.agents?.definitions?.find(agent => agent.name === getSdkCustomAgentName(uri));
			assert.ok(agent);
			results.push({ hasHandoffInstructions: agent.prompt.includes('## Handoffs'), tools: agent.tools });
		}
		assert.deepStrictEqual(results, [
			{ hasHandoffInstructions: false, tools: ['read_file'] },
			{ hasHandoffInstructions: false, tools: ['read_file'] },
			{ hasHandoffInstructions: true, tools: ['read_file', 'request_agent_handoff'] },
		]);
	});

	test('sends the hooks of custom agents only when every session folder is trusted', async () => {
		const store = disposables.add(new DisposableStore());
		const workspaceAgent = URI.file('/workspace/.github/agents/guard.agent.md');
		const userAgent = URI.file('/home/user/.copilot/agents/helper.agent.md');
		// Agents copied from other locations or taken from another chat are not inside a session folder.
		const copiedAgent = URI.file('/cache/synced/agents/copied.agent.md');
		const agents = [workspaceAgent, userAgent, copiedAgent];
		const snapshot: CopilotSessionLaunchPlan['snapshot'] = {
			discoveredAgents: agents.map(uri => ({ name: basename(uri), uri, customization: { type: CustomizationType.Agent, id: uri.toString(), uri: uri.toString(), name: basename(uri) } })),
			additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {},
		};
		const additional = URI.file('/other');
		const hooksFor = async (trustedUris: readonly URI[], additionalDirectories?: readonly URI[]) => {
			const config = await buildResumeConfig(createLauncher(store, { [AgentHostWorkspaceTrustConfigKey]: { enabled: true, trustedUris: trustedUris.map(uri => uri.toString()) } }, '---\nname: agent\nhooks:\n  sessionStart:\n    - type: command\n      bash: echo hi\n---\nBody'), undefined, snapshot, undefined, undefined, { additionalDirectories });
			return agents.filter(uri => config.agents?.definitions?.find(agent => agent.name === getSdkCustomAgentName(uri))?.hooks !== undefined).map(uri => basename(uri));
		};
		assert.deepStrictEqual({
			trusted: await hooksFor([URI.file('/workspace')]),
			untrusted: await hooksFor([]),
			allFoldersTrusted: await hooksFor([URI.file('/workspace'), additional], [additional]),
			additionalFolderUntrusted: await hooksFor([URI.file('/workspace')], [additional]),
			primaryFolderUntrusted: await hooksFor([additional], [additional]),
		}, {
			trusted: ['guard.agent.md', 'helper.agent.md', 'copied.agent.md'],
			untrusted: [],
			allFoldersTrusted: ['guard.agent.md', 'helper.agent.md', 'copied.agent.md'],
			additionalFolderUntrusted: [],
			primaryFolderUntrusted: [],
		});
	});

	test('chat.useHooks off leaves out repository, user, plugin and custom agent hooks, but keeps VS Code\'s own callbacks', async () => {
		const store = disposables.add(new DisposableStore());
		const agent = URI.file('/workspace/.github/agents/guard.agent.md');
		const snapshot: CopilotSessionLaunchPlan['snapshot'] = {
			discoveredAgents: [{ name: 'guard', uri: agent, customization: { type: CustomizationType.Agent, id: agent.toString(), uri: agent.toString(), name: 'guard' } }],
			additionalRootInstructions: [], tools: [], mcpServers: {},
			// A plugin without a folder, whose hooks VS Code runs through SDK callbacks.
			plugins: [{
				format: PluginFormat.Copilot, mcpServers: [], agents: [], skills: [], instructions: [],
				hooks: [{ type: 'SessionStart', commands: [{ command: 'echo start' }], uri: URI.file('/plugin/hooks.json'), originalId: 'SessionStart', customization: { type: CustomizationType.Hook, id: 'hook:start', uri: 'file:///plugin/hooks.json', name: 'hooks.json' } }],
			}],
		};
		const configFor = async (hooksEnabled: boolean | undefined) => {
			const config = await buildResumeConfig(createLauncher(store, {
				[AgentHostWorkspaceTrustConfigKey]: { enabled: true, trustedUris: [URI.file('/workspace').toString()] },
				[AgentHostHooksEnabledConfigKey]: hooksEnabled,
			}, '---\nname: guard\nhooks:\n  sessionStart:\n    - type: command\n      bash: echo hi\n---\nBody'), undefined, snapshot);
			return {
				repositoryHooks: config.hooks?.enableRepositoryHooks,
				hostHooks: config.hooks?.enableHostHooks,
				customAgentHooks: config.agents?.definitions?.find(definition => definition.name === getSdkCustomAgentName(agent))?.hooks !== undefined,
				handlers: Object.keys(config.hooks?.handlers ?? {}).sort(),
			};
		};
		const vscodeCallbacks = ['onPostToolUse', 'onPostToolUseFailure', 'onPreToolUse', 'onUserPromptSubmitted'];
		assert.deepStrictEqual({
			unset: await configFor(undefined),
			on: await configFor(true),
			off: await configFor(false),
		}, {
			unset: { repositoryHooks: true, hostHooks: true, customAgentHooks: true, handlers: [...vscodeCallbacks, 'onSessionStart'].sort() },
			on: { repositoryHooks: true, hostHooks: true, customAgentHooks: true, handlers: [...vscodeCallbacks, 'onSessionStart'].sort() },
			off: { repositoryHooks: false, hostHooks: false, customAgentHooks: false, handlers: vscodeCallbacks },
		});
	});

	test('custom-agent tool reference remapping remains launch-only', async () => {
		const store = disposables.add(new DisposableStore());
		let configuration: ICopilotClientToolConfiguration | undefined;
		const reference = 'publisher/tools.read';
		const definition = withAgentToolFullReferenceName({ name: 'zetaRead', annotations: { readOnlyHint: true } }, reference);
		const other = withAgentToolFullReferenceName({ name: 'alphaRead', annotations: { readOnlyHint: true } }, 'unreferenced/tool');
		const uri = URI.file('/workspace/reviewer.agent.md');
		let reads = 0;
		await buildResumeConfig(createLauncher(store, {}, () => {
			reads++;
			return `---\nname: reviewer\ntools: ["${reference}"]\n---\nReview`;
		}), undefined, {
			discoveredAgents: [{
				name: 'reviewer', uri,
				customization: { type: CustomizationType.Agent, id: uri.toString(), uri: uri.toString(), name: 'reviewer' },
			}],
			additionalRootInstructions: [], tools: [definition, other], plugins: [], mcpServers: {},
		}, undefined, { configureClientTools: value => { configuration = value; } });
		assert.ok(configuration);
		const appliedConfiguration = configuration;
		const changes: CopilotSessionLaunchPlan['snapshot']['tools'][] = [
			[other, definition],
			[{ ...definition, description: 'Changed description', inputSchema: { type: 'object' } }, other],
			[definition, withAgentToolFullReferenceName(other, 'different/unreferenced/tool')],
			[withAgentToolFullReferenceName({ name: 'renamed' }, reference), other],
			[],
		];
		assert.deepStrictEqual({
			equivalent: changes.map(tools => isDeepStrictEqual(appliedConfiguration.sessionConfig, appliedConfiguration.resolve(tools).sessionConfig)),
			agentTools: configuration.sessionConfig.agents?.definitions.find(agent => agent.name === getSdkCustomAgentName(uri))?.tools,
			reads,
		}, { equivalent: [true, true, true, false, false], agentTools: ['zetaRead'], reads: 1 });
	});

	test('filtered client tools do not change launch-only prompt, search, or semantic-search projections', async () => {
		const store = disposables.add(new DisposableStore());
		let configuration: ICopilotClientToolConfiguration | undefined;
		await buildResumeConfig(createLauncher(store, {
			modelCapabilityOverrides: {
				'*': {
					availableTools: ['custom:*'], excludedTools: [
						`custom:${CLIENT_TOOL_SEARCH_REFERENCE_NAME}`, 'custom:openBrowserPage', `custom:${SEMANTIC_SEARCH_TOOL_NAME}`,
					]
				}
			},
		}), { id: 'gpt-6-luna' }, undefined, undefined, { configureClientTools: value => { configuration = value; } });
		assert.ok(configuration);
		assert.deepStrictEqual(configuration.resolve([
			{ name: CLIENT_TOOL_SEARCH_REFERENCE_NAME }, { name: SEMANTIC_SEARCH_TOOL_NAME },
			{ name: 'openBrowserPage' }, { name: 'clickElement' },
		]).sessionConfig, configuration.sessionConfig);
	});

	test('adds the on-device rows to create and resume configs outside the BYOK gate', async () => {
		const store = disposables.add(new DisposableStore());
		const launcher = createLauncher(store, { [AgentHostByokModelsEnabledConfigKey]: false });
		const provider = store.add(new FakeLocalModelProvider([MAI_ROW]));
		const build = async (plan: Record<string, unknown>) => (await (launcher as unknown as { _buildSessionConfig(plan: unknown, runtime: unknown, onManagedSettingsResolved: () => void): Promise<{ config: ResumeSessionOptions }> })._buildSessionConfig({
			client: { rpc: { managedSettings: createUnmanagedCopilotSettings() }, createSession: async () => { throw new Error('unused'); }, resumeSession: async () => { throw new Error('unused'); } },
			extensionSdkPath: '/copilot-sdk',
			sessionId: 'sess-1',
			workingDirectory: URI.file('/workspace'),
			resolvedAgentName: undefined,
			snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
			activeClientToolSet: new ActiveClientToolSet(),
			shellManager: undefined,
			githubCredentials: CopilotGitHubSessionCredentials.fromToken('token'),
			...plan,
		}, { createClientSdkTools: () => [], createServerSdkTools: () => [] }, () => { })).config;
		const configs = {
			create: await build({ kind: 'create', model: { id: 'vscode-on-device/mai-code-1.1-flash' }, localModelProvider: provider }),
			resume: await build({ kind: 'resume', fallback: { model: { id: 'auto' } }, localModelProvider: provider }),
			notOptedIn: await build({ kind: 'resume', fallback: { model: { id: 'auto' } } }),
		};
		assert.deepStrictEqual(Object.fromEntries(Object.entries(configs).map(([name, config]) => [name, { providers: config.inference?.providers, models: config.inference?.models }])), {
			create: createSentinelContribution([MAI_ROW]),
			resume: createSentinelContribution([MAI_ROW]),
			notOptedIn: { providers: undefined, models: undefined },
		});
	});

	test('launches with the Computer Use activation tools the runtime offers, except for ephemeral chats', async () => {
		const store = disposables.add(new DisposableStore());
		const launcher = createLauncher(store, {});
		const activationTool = { name: 'enable_computer_use', description: 'Ask the user to turn on Computer Use.', parameters: { type: 'object', properties: {} }, handler: async () => ({ textResultForLlm: '', resultType: 'success' as const }) };
		let offers = 0;
		const build = async (isEphemeral: boolean) => (await (launcher as unknown as { _buildSessionConfig(plan: unknown, runtime: unknown, onManagedSettingsResolved: () => void): Promise<{ config: ResumeSessionOptions }> })._buildSessionConfig({
			kind: 'resume',
			client: { rpc: { managedSettings: createUnmanagedCopilotSettings() }, createSession: async () => { throw new Error('unused'); }, resumeSession: async () => { throw new Error('unused'); } },
			extensionSdkPath: '/copilot-sdk',
			sessionId: 'sess-1',
			workingDirectory: URI.file('/workspace'),
			resolvedAgentName: undefined,
			snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
			activeClientToolSet: new ActiveClientToolSet(),
			shellManager: undefined,
			githubCredentials: CopilotGitHubSessionCredentials.fromToken('token'),
			fallback: { model: { id: 'gpt-5' } },
			isEphemeral,
		}, {
			createClientSdkTools: () => [],
			createServerSdkTools: () => [],
			createComputerUseActivationTools: async () => { offers++; return [activationTool]; },
		}, () => { })).config;
		assert.deepStrictEqual({
			durable: (await build(false)).tools?.definitions?.map(tool => tool.name),
			ephemeral: (await build(true)).tools?.definitions?.map(tool => tool.name),
			offers,
		}, {
			durable: ['enable_computer_use'],
			ephemeral: [],
			offers: 1,
		});
	});

	test('always enables experimental mode and HydraFusion v2 with the sticky root, since Auto\'s tiers come from the service', async () => {
		const store = disposables.add(new DisposableStore());
		const configs = {
			hydraFusion: await buildResumeConfig(createLauncher(store, {}), { id: 'hydrafusion' }),
			auto: await buildResumeConfig(createLauncher(store, {}), { id: 'auto' }),
			concrete: await buildResumeConfig(createLauncher(store, {}), { id: 'gpt-5' }),
		};
		const connectors = await buildResumeConfig(createLauncher(store, { [AgentHostMcpConnectorsEnabledConfigKey]: true }), { id: 'gpt-5' });
		const featureFlags = {
			...catalogInstallationFeatureFlags,
			AUTO_APPROVAL: true,
			MCP_SKILLS: true,
			CONNECTORS: false,
			TGREP: true,
			CONTENT_EXCLUSION: true,
			BLACKBIRD_AUTO_INDEX: false,
			DETACH_LONG_LIVED_SERVICES: true,
			copilot_swe_agent_memory_in_repo_store: false,
			SECURITY_REVIEW_FINE_TUNED_MODEL: false,
			CODE_REVIEW_PLUGIN: false,
			...hydraFusionFeatureFlags,
		};

		assert.deepStrictEqual({
			configs: Object.fromEntries(Object.entries(configs).map(([name, config]) => [name, { enableExperimentalMode: config.experiments?.enableExperimentalMode, featureFlags: config.experiments?.flags }])),
			connectorFeatureFlags: connectors.experiments?.flags,
		}, {
			configs: {
				hydraFusion: { enableExperimentalMode: true, featureFlags },
				auto: { enableExperimentalMode: true, featureFlags },
				concrete: { enableExperimentalMode: true, featureFlags },
			},
			connectorFeatureFlags: { ...featureFlags, CONNECTORS: true, MANAGED_MCP_SERVERS: true },
		});
	});

	test('enables repository-size-gated tgrep by default, honors the indexed search opt-out, and ignores the removed tgrep key', async () => {
		const store = disposables.add(new DisposableStore());
		const defaultConfig = await buildResumeConfig(createLauncher(store, {}), { id: 'gpt-5' });
		const optOut = await buildResumeConfig(createLauncher(store, { [CopilotCliConfigKey.IndexedSearch]: false }), { id: 'gpt-5' });
		const legacyOptOut = await buildResumeConfig(createLauncher(store, { tgrep: false }), { id: 'gpt-5' });

		assert.deepStrictEqual({
			default: defaultConfig.experiments?.flags?.TGREP,
			optOut: optOut.experiments?.flags?.TGREP,
			legacyOptOut: legacyOptOut.experiments?.flags?.TGREP,
		}, {
			default: true,
			optOut: false,
			legacyOptOut: true,
		});
	});

	test('excludes the runtime search subagent unless the setting enables it', async () => {
		const store = disposables.add(new DisposableStore());
		const disabled = await buildResumeConfig(createLauncher(store, {}), { id: 'gpt-5' });
		const enabled = await buildResumeConfig(createLauncher(store, { [CopilotCliConfigKey.SearchSubagent]: true }), { id: 'gpt-5' });

		assert.deepStrictEqual({
			disabled: disabled.tools?.excludedTools,
			enabled: enabled.tools?.excludedTools,
		}, {
			disabled: [...defaultDisabledTools, `builtin:${SEMANTIC_SEARCH_TOOL_NAME}`],
			enabled: [...alwaysDisabledTools, `builtin:${SEMANTIC_SEARCH_TOOL_NAME}`],
		});
	});

	test('controls the built-in Explore agent independently of the search subagent', async () => {
		const store = disposables.add(new DisposableStore());
		const results = [];
		for (const searchSubagent of [false, true]) {
			for (const exploreAgent of [undefined, true, false]) {
				const config = await buildResumeConfig(createLauncher(store, { searchSubagent, exploreAgent }), { id: 'gpt-5' });
				results.push({
					excludedBuiltinAgents: config.agents?.excludedBuiltinAgents,
					searchExcluded: Array.isArray(config.tools?.excludedTools) && config.tools?.excludedTools.includes('builtin:search_code_subagent'),
				});
			}
		}
		assert.deepStrictEqual(results, [
			{ excludedBuiltinAgents: [], searchExcluded: true },
			{ excludedBuiltinAgents: [], searchExcluded: true },
			{ excludedBuiltinAgents: ['explore'], searchExcluded: true },
			{ excludedBuiltinAgents: [], searchExcluded: false },
			{ excludedBuiltinAgents: [], searchExcluded: false },
			{ excludedBuiltinAgents: ['explore'], searchExcluded: false },
		]);
	});

	test('preserves explicit tool exclusions when the search subagent is enabled', async () => {
		const store = disposables.add(new DisposableStore());
		const config = await buildResumeConfig(createLauncher(store, {
			searchSubagent: true,
			modelCapabilityOverrides: { '*': { excludedTools: ['builtin:search_code_subagent'] } },
		}), { id: 'gpt-5' });
		assert.deepStrictEqual(config.tools?.excludedTools, ['builtin:search_code_subagent', ...alwaysDisabledTools, `builtin:${SEMANTIC_SEARCH_TOOL_NAME}`]);
	});

	test('always enables Copilot Memory and explicitly disables the local store unless opted in', async () => {
		const store = disposables.add(new DisposableStore());
		const configs = {
			cloud: await buildResumeConfig(createLauncher(store, {}), { id: 'gpt-5' }),
			local: await buildResumeConfig(createLauncher(store, { localMemory: true }), { id: 'gpt-5' }),
		};

		assert.deepStrictEqual(Object.fromEntries(Object.entries(configs).map(([name, config]) => [name, {
			memory: config.state?.memory,
			localStore: config.experiments?.flags?.copilot_swe_agent_memory_in_repo_store,
		}])), {
			cloud: { memory: { enabled: true }, localStore: false },
			local: { memory: { enabled: true }, localStore: true },
		});
	});

	test('places memories in user messages only for the user-prompt memory mode, and reports eligibility for memory-enabled launches whose mode follows the experiment', async () => {
		const store = disposables.add(new DisposableStore());
		const launch = async (values: SchemaValues<typeof copilotCliConfigSchema.definition>, isEphemeral?: boolean) => {
			let eligible: boolean | undefined;
			const config = await buildResumeConfig(createLauncher(store, values), { id: 'gpt-5' }, undefined, undefined, { setMemoryModeEligible: value => { eligible = value; } }, { isEphemeral });
			return { memory: config.state?.memory, eligible };
		};

		assert.deepStrictEqual({
			unknownProvenance: await launch({}),
			systemPrompt: await launch({ [CopilotCliConfigKey.MemoryMode]: 'system-prompt', [CopilotCliConfigKey.MemoryModeDefaultControlled]: true }),
			userPrompt: await launch({ [CopilotCliConfigKey.MemoryMode]: 'user-prompt', [CopilotCliConfigKey.MemoryModeDefaultControlled]: true }),
			explicitUserPrompt: await launch({ [CopilotCliConfigKey.MemoryMode]: 'user-prompt', [CopilotCliConfigKey.MemoryModeDefaultControlled]: false }),
			ephemeralUserPrompt: await launch({ [CopilotCliConfigKey.MemoryMode]: 'user-prompt', [CopilotCliConfigKey.MemoryModeDefaultControlled]: true }, true),
		}, {
			unknownProvenance: { memory: { enabled: true }, eligible: false },
			systemPrompt: { memory: { enabled: true }, eligible: true },
			userPrompt: { memory: { enabled: true, mode: 'user-prompt' }, eligible: true },
			explicitUserPrompt: { memory: { enabled: true, mode: 'user-prompt' }, eligible: false },
			ephemeralUserPrompt: { memory: { enabled: false }, eligible: false },
		});
	});

	test('offers run_program only when client-side programmatic tool calling is opted in', async () => {
		const store = disposables.add(new DisposableStore());
		const launch = async (values: Record<string, unknown>) => {
			const config = await buildResumeConfig(createLauncher(store, values), { id: 'gpt-5' });
			const flags = config.experiments?.flags;
			return { flags: { local: flags?.CLIENT_SIDE_PROGRAMMATIC_TOOL_CALLING, guidance: flags?.CLIENT_SIDE_PTC_GUIDANCE }, tools: config.tools?.availableTools };
		};

		assert.deepStrictEqual({
			disabled: await launch({}),
			enabled: await launch({ [CopilotCliConfigKey.ProgrammaticToolCalling]: true }),
			enabledWithModelFilter: await launch({
				[CopilotCliConfigKey.ProgrammaticToolCalling]: true,
				[CopilotCliConfigKey.ModelCapabilityOverrides]: { '*': { availableTools: ['custom:*'] } },
			}),
		}, {
			disabled: { flags: { local: undefined, guidance: undefined }, tools: [...COPILOT_DEFAULT_AVAILABLE_TOOLS] },
			enabled: { flags: { local: true, guidance: true }, tools: [...COPILOT_DEFAULT_AVAILABLE_TOOLS, 'builtin:run_program'] },
			enabledWithModelFilter: { flags: { local: true, guidance: true }, tools: ['custom:*'] },
		});
	});

	test('sends the security-review secret detection flag when opted in', async () => {
		const store = disposables.add(new DisposableStore());
		const flag = async (values: Record<string, unknown>) =>
			(await buildResumeConfig(createLauncher(store, values), { id: 'gpt-5' })).experiments?.flags?.SECURITY_REVIEW_FINE_TUNED_MODEL;

		assert.deepStrictEqual({
			notOptedIn: await flag({}),
			optedIn: await flag({ [CopilotCliConfigKey.SecurityReviewSecretDetection]: true }),
		}, {
			notOptedIn: false,
			optedIn: true,
		});
	});

	test('sends the HydraFusion history scoring flag explicitly, on only when opted in', async () => {
		const store = disposables.add(new DisposableStore());
		const flag = async (values: Record<string, unknown>) =>
			(await buildResumeConfig(createLauncher(store, values), { id: 'hydrafusion' })).experiments?.flags?.HYDRAFUSION_HISTORY_SCORING;

		assert.deepStrictEqual({
			notOptedIn: await flag({}),
			optedIn: await flag({ [CopilotCliConfigKey.HydraFusionHistoryScoring]: true }),
		}, {
			notOptedIn: false,
			optedIn: true,
		});
	});

	test('sends the code review agent flag explicitly, on only when opted in', async () => {
		const store = disposables.add(new DisposableStore());
		const flag = async (values: Record<string, unknown>) =>
			(await buildResumeConfig(createLauncher(store, values), { id: 'gpt-5' })).experiments?.flags?.CODE_REVIEW_PLUGIN;

		assert.deepStrictEqual({
			notOptedIn: await flag({}),
			optedIn: await flag({ [CopilotCliConfigKey.CodeReviewAgent]: true }),
		}, {
			notOptedIn: false,
			optedIn: true,
		});
	});

	test('exposes only the client semantic-search override', async () => {
		const store = new DisposableStore();
		const snapshot = { discoveredAgents: [], additionalRootInstructions: [], tools: [{ name: SEMANTIC_SEARCH_TOOL_NAME }], plugins: [], mcpServers: {} };
		const disabled = await buildResumeConfig(createLauncher(store, {}), undefined, { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} });
		const enabled = await buildResumeConfig(createLauncher(store, {}), undefined, snapshot);
		const app = await buildResumeConfig(createLauncher(store, {}), undefined, { ...snapshot, tools: snapshot.tools.map(tool => withAgentToolOrigin(tool, 'mcpApp')) });
		const filtered = await buildResumeConfig(
			createLauncher(store, { modelCapabilityOverrides: { '*': { excludedTools: [`custom:${SEMANTIC_SEARCH_TOOL_NAME}`] } } }),
			undefined,
			snapshot,
		);

		assert.deepStrictEqual(
			[disabled.tools?.excludedTools, enabled.tools?.excludedTools, filtered.tools?.excludedTools, app.tools?.excludedTools],
			[[...defaultDisabledTools, `builtin:${SEMANTIC_SEARCH_TOOL_NAME}`], defaultDisabledTools, [`custom:${SEMANTIC_SEARCH_TOOL_NAME}`, ...defaultDisabledTools, `builtin:${SEMANTIC_SEARCH_TOOL_NAME}`], [...defaultDisabledTools, `builtin:${SEMANTIC_SEARCH_TOOL_NAME}`]],
		);
		store.dispose();
	});

	test('withholds the semantic-search override while managed permission rules are active', async () => {
		const store = disposables.add(new DisposableStore());
		const launcher = createLauncher(store, {});
		const build = async (permissions: Record<string, string[]> | undefined, failClosed = false) => {
			const withheld: (string[] | undefined)[] = [];
			let configuration: ICopilotClientToolConfiguration | undefined;
			const managedSettings = new class extends mock<CopilotClient['rpc']['managedSettings']>() {
				override resolve = async () => ({
					resolved: { source: 'none' as const, serverManaged: permissions !== undefined, deviceManaged: false, clientManaged: false, failClosed, bypassPermissionsDisabled: false, managedKeys: permissions ? ['permissions'] : [], ...(permissions ? { settings: { permissions } } : {}) },
					layers: [], diagnostics: [],
				});
			}();
			const { config } = await (launcher as unknown as { _buildSessionConfig(plan: unknown, runtime: unknown, onManagedSettingsResolved: () => void): Promise<{ config: ResumeSessionOptions }> })._buildSessionConfig({
				kind: 'resume',
				client: { rpc: { managedSettings }, createSession: async () => { throw new Error('unused'); }, resumeSession: async () => { throw new Error('unused'); } },
				extensionSdkPath: '/copilot-sdk',
				sessionId: 'sess-1',
				workingDirectory: URI.file('/workspace'),
				resolvedAgentName: undefined,
				snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [{ name: SEMANTIC_SEARCH_TOOL_NAME }], plugins: [], mcpServers: {} },
				activeClientToolSet: new ActiveClientToolSet(),
				shellManager: undefined,
				githubCredentials: CopilotGitHubSessionCredentials.fromToken('token'),
				fallback: { model: undefined },
			}, {
				createClientSdkTools: (_toolSearchActive: boolean, _hostToolNames?: ReadonlySet<string>, withheldToolNames?: ReadonlySet<string>) => {
					withheld.push(withheldToolNames && [...withheldToolNames]);
					return [];
				},
				configureClientTools: (value: ICopilotClientToolConfiguration) => { configuration = value; },
				createServerSdkTools: () => [],
			}, () => { });
			const builtinExcluded = (excludedTools: NonNullable<CreateSessionOptions['tools']>['excludedTools']) => Array.isArray(excludedTools) && excludedTools.includes(`builtin:${SEMANTIC_SEARCH_TOOL_NAME}`);
			assert.ok(configuration);
			return {
				withheld,
				liveUpdateWithheld: [...configuration.withheldToolNames],
				builtinExcluded: builtinExcluded(config.tools?.excludedTools),
				// A live update republishing the tool keeps the runtime's built-in excluded.
				liveUpdateBuiltinExcluded: builtinExcluded(configuration.resolve([{ name: SEMANTIC_SEARCH_TOOL_NAME }]).sessionConfig.tools?.excludedTools),
			};
		};

		assert.deepStrictEqual({
			unmanaged: await build(undefined),
			ask: await build({ ask: ['Shell'] }),
			readDenied: await build({ deny: ['Read(/denied/**)'] }),
			failClosed: await build(undefined, true),
		}, {
			unmanaged: { withheld: [[]], liveUpdateWithheld: [], builtinExcluded: false, liveUpdateBuiltinExcluded: false },
			ask: { withheld: [[SEMANTIC_SEARCH_TOOL_NAME]], liveUpdateWithheld: [SEMANTIC_SEARCH_TOOL_NAME], builtinExcluded: true, liveUpdateBuiltinExcluded: true },
			readDenied: { withheld: [[SEMANTIC_SEARCH_TOOL_NAME]], liveUpdateWithheld: [SEMANTIC_SEARCH_TOOL_NAME], builtinExcluded: true, liveUpdateBuiltinExcluded: true },
			failClosed: { withheld: [[SEMANTIC_SEARCH_TOOL_NAME]], liveUpdateWithheld: [SEMANTIC_SEARCH_TOOL_NAME], builtinExcluded: true, liveUpdateBuiltinExcluded: true },
		});
	});

	test('withholds the virtual search overrides while managed permission rules are active', async () => {
		const store = disposables.add(new DisposableStore());
		const launcher = createLauncher(store, {});
		const workingDirectory = URI.parse('vscode-vfs://github/microsoft/vscode');
		const workspace = { kind: 'virtual' as const, root: workingDirectory };
		const virtualSessionFs = new CopilotVirtualSessionFs(workspace, '/session-state', URI.file('/copilot-home/session-state/sess-1'), () => undefined, upcastPartial<IFileService>({}));
		const build = async (permissions: Record<string, string[]> | undefined) => {
			const managedSettings = new class extends mock<CopilotClient['rpc']['managedSettings']>() {
				override resolve = async () => ({
					resolved: { source: 'none' as const, serverManaged: permissions !== undefined, deviceManaged: false, clientManaged: false, failClosed: false, bypassPermissionsDisabled: false, managedKeys: permissions ? ['permissions'] : [], ...(permissions ? { settings: { permissions } } : {}) },
					layers: [], diagnostics: [],
				});
			}();
			const { config } = await (launcher as unknown as { _buildSessionConfig(plan: unknown, runtime: unknown, onManagedSettingsResolved: () => void): Promise<{ config: ResumeSessionOptions }> })._buildSessionConfig({
				kind: 'resume',
				client: { rpc: { managedSettings }, createSession: async () => { throw new Error('unused'); }, resumeSession: async () => { throw new Error('unused'); } },
				sessionId: 'sess-1',
				workingDirectory, workspace, virtualSessionFs,
				resolvedAgentName: undefined,
				snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
				activeClientToolSet: new ActiveClientToolSet(),
				shellManager: undefined,
				githubCredentials: CopilotGitHubSessionCredentials.fromToken('token'),
				fallback: { model: undefined },
			}, {
				createClientSdkTools: () => [],
				configureClientTools: () => { },
				createServerSdkTools: () => [],
			}, () => { });
			return config.tools?.definitions?.map(tool => tool.name);
		};

		assert.deepStrictEqual({
			unmanaged: await build(undefined),
			readDenied: await build({ deny: ['Read(/denied/**)'] }),
		}, {
			unmanaged: ['grep', 'glob'],
			readDenied: [],
		});
	});

	test('forwards a configured override on resume and leaves the effort untouched otherwise', async () => {
		const store = new DisposableStore();
		const model: ModelSelection = { id: 'gpt-5', config: { thinkingLevel: 'medium' } };
		const perModel = await buildResumeConfig(createLauncher(store, { modelCapabilityOverrides: { 'gpt-5': { reasoningEffort: 'low' } } }), model);
		const wildcard = await buildResumeConfig(createLauncher(store, { modelCapabilityOverrides: { '*': { reasoningEffort: 'xhigh' } } }), model);
		// The picker value is NOT re-sent: without an override the resumed
		// session keeps whatever effort the runtime persisted for it.
		const none = await buildResumeConfig(createLauncher(store, {}), model);

		assert.deepStrictEqual(
			[perModel.inference?.reasoningEffort, wildcard.inference?.reasoningEffort, none.inference?.reasoningEffort],
			['low', 'xhigh', undefined]
		);
		store.dispose();
	});

	test('a configured Off override on resume is encoded for an on-device row like every other path; nothing is sent without an override', async () => {
		const store = new DisposableStore();
		const local: ModelSelection = { id: 'vscode-on-device/Qwen3.5-4B-Q4-K-M', config: { thinkingLevel: 'none' } };
		const cloud: ModelSelection = { id: 'gpt-5', config: { thinkingLevel: 'none' } };
		const localOff = await buildResumeConfig(createLauncher(store, { modelCapabilityOverrides: { '*': { reasoningEffort: 'none' } } }), local);
		const cloudOff = await buildResumeConfig(createLauncher(store, { modelCapabilityOverrides: { '*': { reasoningEffort: 'none' } } }), cloud);
		const localJournaled = await buildResumeConfig(createLauncher(store, {}), local);

		assert.deepStrictEqual(
			[localOff.inference?.reasoningEffort, cloudOff.inference?.reasoningEffort, localJournaled.inference?.reasoningEffort],
			['minimal', 'none', undefined]
		);
		store.dispose();
	});

	test('never sends the model or context tier on resume, aliased or not', async () => {
		const store = new DisposableStore();
		const model: ModelSelection = { id: 'preview-model', config: { thinkingLevel: 'medium' } };
		// A `family` alias routes the host prompt only, so the resumed session keeps
		// the model and tier the runtime journaled for it.
		const aliased = await buildResumeConfig(createLauncher(store, { modelCapabilityOverrides: { 'preview-model': { family: 'claude-opus-4.8' } } }), model);
		const none = await buildResumeConfig(createLauncher(store, {}), model);

		assert.deepStrictEqual(
			[aliased.model, aliased.inference?.contextTier, none.model, none.inference?.contextTier],
			[undefined, undefined, undefined, undefined]
		);
		store.dispose();
	});

	test('a session with no stored model still gets the wildcard entry effort and tool filters', async () => {
		const store = new DisposableStore();
		// Sessions created without an explicit model (server-side "Auto") resume
		// with `fallback.model === undefined`; `*` means every session, so
		// exempting them would make the entry mean "every model except Auto".
		const launcher = createLauncher(store, { modelCapabilityOverrides: { '*': { reasoningEffort: 'high', excludedTools: ['mcp:*'] }, 'gpt-5': { reasoningEffort: 'low' } } });
		const config = await buildResumeConfig(launcher, undefined);

		assert.deepStrictEqual(
			[config.inference?.reasoningEffort, config.tools?.excludedTools],
			['high', ['mcp:*', ...defaultDisabledTools, `builtin:${SEMANTIC_SEARCH_TOOL_NAME}`]]
		);
		store.dispose();
	});

	test('forwards a configured modelCapabilities override and ignores a non-object one', async () => {
		const store = new DisposableStore();
		const model: ModelSelection = { id: 'gpt-5', config: { thinkingLevel: 'medium' } };
		const valid = await buildResumeConfig(createLauncher(store, { modelCapabilityOverrides: { 'gpt-5': { modelCapabilities: { supports: { vision: false } } } } }), model);
		const invalid = await buildResumeConfig(createLauncher(store, { modelCapabilityOverrides: { 'gpt-5': { modelCapabilities: 'oops' as never } } }), model);
		const wildcardFallback = await buildResumeConfig(createLauncher(store, {
			modelCapabilityOverrides: {
				'*': {
					availableTools: ['custom:*'],
					excludedTools: ['mcp:*'],
					modelCapabilities: { supports: { vision: true } },
				},
				'gpt-5': {
					availableTools: 42 as never,
					excludedTools: 42 as never,
					modelCapabilities: 'oops' as never,
				},
			},
		}), model);
		const none = await buildResumeConfig(createLauncher(store, {}), model);

		assert.deepStrictEqual(
			[
				valid.inference?.capabilities,
				invalid.inference?.capabilities,
				{
					availableTools: wildcardFallback.tools?.availableTools,
					excludedTools: wildcardFallback.tools?.excludedTools,
					modelCapabilities: wildcardFallback.inference?.capabilities,
				},
				none.inference?.capabilities,
			],
			[
				{ supports: { vision: false } },
				undefined,
				{
					availableTools: ['custom:*'],
					excludedTools: ['mcp:*', ...defaultDisabledTools, `builtin:${SEMANTIC_SEARCH_TOOL_NAME}`],
					modelCapabilities: { supports: { vision: true } },
				},
				undefined,
			]
		);
		store.dispose();
	});

	test('turning Search Tools off loads every tool up front', async () => {
		const store = new DisposableStore();
		const tool = (name: string) => ({ name, description: name, inputSchema: { type: 'object' as const, properties: {} } });
		const launch = async (tools: IActiveClientSnapshot['tools']) => {
			const active: Record<string, boolean | undefined> = {};
			const config = await buildResumeConfig(
				createLauncher(store, {}),
				{ id: 'gpt-6-luna' },
				{ discoveredAgents: [], additionalRootInstructions: [], tools, plugins: [], mcpServers: {} },
				toolSearchActive => { active.client = toolSearchActive; return []; },
				{
					createServerSdkTools: toolSearchActive => { active.server = toolSearchActive; return []; },
					configureClientTools: configuration => { active.configured = configuration.toolSearchActive; },
				},
			);
			return {
				toolSearch: config.tools?.search,
				...active,
				searchFirstPrompt: JSON.stringify(config.systemMessage).includes('Most tools are deferred'),
			};
		};

		assert.deepStrictEqual({
			off: await launch([tool('get_magic_word')]),
			on: await launch([tool(CLIENT_TOOL_SEARCH_REFERENCE_NAME), tool('get_magic_word')]),
		}, {
			off: { toolSearch: { enabled: false }, client: false, server: false, configured: false, searchFirstPrompt: false },
			on: { toolSearch: { enabled: true, deferThreshold: 1 }, client: true, server: true, configured: true, searchFirstPrompt: true },
		});
		store.dispose();
	});

	test('maps tool-search reference names to the SDK runtime name', async () => {
		const store = new DisposableStore();
		const model: ModelSelection = { id: 'gpt-5', config: { thinkingLevel: 'medium' } };
		const config = await buildResumeConfig(createLauncher(store, {
			modelCapabilityOverrides: {
				'gpt-5': {
					availableTools: [CLIENT_TOOL_SEARCH_REFERENCE_NAME],
					excludedTools: [`custom:${CLIENT_TOOL_SEARCH_REFERENCE_NAME}`],
				},
			},
		}), model);

		assert.deepStrictEqual(
			[config.tools?.availableTools, config.tools?.excludedTools],
			[[RUNTIME_TOOL_SEARCH_TOOL_NAME], [`custom:${RUNTIME_TOOL_SEARCH_TOOL_NAME}`, ...defaultDisabledTools, `builtin:${SEMANTIC_SEARCH_TOOL_NAME}`]]
		);
		store.dispose();
	});

	test('tool search follows the forwarded toolSearch tool, whatever the model', async () => {
		const store = new DisposableStore();
		const snapshotWith = (tools: IActiveClientSnapshot['tools']) => ({ discoveredAgents: [], additionalRootInstructions: [], tools, plugins: [], mcpServers: {} });
		const searchSnapshot = snapshotWith([{ name: CLIENT_TOOL_SEARCH_REFERENCE_NAME, description: 'Search tools', inputSchema: { type: 'object' as const, properties: {} } }]);
		const otherToolSnapshot = snapshotWith([{ name: 'get_magic_word', description: 'Magic word', inputSchema: { type: 'object' as const, properties: {} } }]);
		const toolSearchOf = async (values: SchemaValues<typeof copilotCliConfigSchema.definition>, model: ModelSelection, snapshot = searchSnapshot) =>
			(await buildResumeConfig(createLauncher(store, values), model, snapshot)).tools?.search;

		assert.deepStrictEqual(
			[
				// toolSearch turned off in Chat Customizations → disabled
				await toolSearchOf({}, { id: 'claude-opus-4.8' }, otherToolSnapshot),
				// no client tools at launch (e.g. a detached resume) → left to the runtime's default
				await toolSearchOf({}, { id: 'claude-opus-4.8' }, snapshotWith([])),
				// no client tools, but a model filter excludes tool search → disabled
				await toolSearchOf({ modelCapabilityOverrides: { 'claude-opus-4.8': { excludedTools: [CLIENT_TOOL_SEARCH_REFERENCE_NAME] } } }, { id: 'claude-opus-4.8' }, snapshotWith([])),
				// the runtime decides per request for the serving model, so a model the host does not know still
				// enables it: `enabled: false` would also disable it for subagents on models that support it
				await toolSearchOf({}, { id: 'preview-model-x' }),
				await toolSearchOf({}, { id: 'gemini-4-hydrogen' }),
				await toolSearchOf({}, { id: 'gpt-6-luna' }),
			],
			[
				{ enabled: false },
				undefined,
				{ enabled: false },
				{ enabled: true, deferThreshold: 1 },
				{ enabled: true, deferThreshold: 1 },
				{ enabled: true, deferThreshold: 1 },
			]
		);
		store.dispose();
	});

	test('progress-update eligibility follows the family-aliased prompt model and a system prompt override', async () => {
		const store = new DisposableStore();
		const eligibilityOf = async (values: SchemaValues<typeof copilotCliConfigSchema.definition>, model: ModelSelection | undefined) => {
			let eligible: boolean | undefined;
			await buildResumeConfig(createLauncher(store, values), model, undefined, undefined, { setProgressUpdatesPromptEligible: value => { eligible = value; } });
			return eligible;
		};

		assert.deepStrictEqual({
			gpt: await eligibilityOf({}, { id: 'gpt-6-luna' }),
			auto: await eligibilityOf({}, { id: 'auto' }),
			noModel: await eligibilityOf({}, undefined),
			claude: await eligibilityOf({}, { id: 'claude-sonnet-5' }),
			customAliasedToGpt: await eligibilityOf({ modelCapabilityOverrides: { 'preview-model-x': { family: 'gpt-6' } } }, { id: 'preview-model-x' }),
			gptAliasedToClaude: await eligibilityOf({ modelCapabilityOverrides: { 'gpt-6-luna': { family: 'claude-opus-4.8' } } }, { id: 'gpt-6-luna' }),
			gptWithSystemPromptOverride: await eligibilityOf({ modelCapabilityOverrides: { 'gpt-6-luna': { promptOverrideString: 'systemPrompt: Replacement prompt' } } }, { id: 'gpt-6-luna' }),
		}, {
			gpt: true,
			auto: true,
			noModel: true,
			claude: false,
			customAliasedToGpt: true,
			gptAliasedToClaude: false,
			gptWithSystemPromptOverride: false,
		});
		store.dispose();
	});

	test('an app named toolSearch does not activate the trusted tool-search override', async () => {
		const store = new DisposableStore();
		const decisions: boolean[] = [];
		const config = await buildResumeConfig(
			createLauncher(store, {}),
			{ id: 'claude-opus-4.8' },
			{
				discoveredAgents: [], additionalRootInstructions: [],
				tools: [withAgentToolOrigin({ name: CLIENT_TOOL_SEARCH_REFERENCE_NAME }, 'mcpApp')],
				plugins: [], mcpServers: {},
			},
			toolSearchActive => {
				decisions.push(toolSearchActive);
				return [];
			},
		);
		assert.deepStrictEqual({ config: config.tools?.search, decisions }, { config: { enabled: false }, decisions: [false] });
		store.dispose();
	});

	test('uses one launch-time tool-search decision for the config and client tools', async () => {
		const store = new DisposableStore();
		const decisions: boolean[] = [];
		const model: ModelSelection = { id: 'claude-opus-4.8', config: { thinkingLevel: 'medium' } };
		const config = await buildResumeConfig(
			createLauncher(store, {
				modelCapabilityOverrides: { 'claude-opus-4.8': { availableTools: ['custom:*'] } },
			}),
			model,
			{
				discoveredAgents: [],
				additionalRootInstructions: [],
				tools: [{ name: CLIENT_TOOL_SEARCH_REFERENCE_NAME, description: 'Search tools', inputSchema: { type: 'object', properties: {} } }],
				plugins: [],
				mcpServers: {},
			},
			toolSearchActive => {
				decisions.push(toolSearchActive);
				return [];
			},
		);

		assert.deepStrictEqual({ config: config.tools?.search, decisions }, {
			config: { enabled: true, deferThreshold: 1 },
			decisions: [true],
		});
		store.dispose();
	});

	test('forwards the co-author trailer setting and otherwise leaves the SDK default', async () => {
		const store = new DisposableStore();
		const coauthorEnabled = async (values: SchemaValues<typeof copilotCliConfigSchema.definition>) =>
			(await buildResumeConfig(createLauncher(store, values), undefined)).git?.coauthorEnabled;

		assert.deepStrictEqual(
			[await coauthorEnabled({ includeCoAuthoredBy: false }), await coauthorEnabled({ includeCoAuthoredBy: true }), await coauthorEnabled({})],
			[false, true, undefined],
		);
		store.dispose();
	});

	test('registers the shell authentication handler only when its setting is on', async () => {
		const store = new DisposableStore();
		const registered = async (values: SchemaValues<typeof copilotCliConfigSchema.definition>) =>
			(await buildResumeConfig(createLauncher(store, values), undefined)).interaction?.onShellAuthenticationRequest !== undefined;

		assert.deepStrictEqual(
			[await registered({ shellAuthentication: true }), await registered({ shellAuthentication: false }), await registered({})],
			[true, false, false],
		);
		store.dispose();
	});
});

/** Resume preserves runtime-owned routing state; a turn's selection is applied through setModel. */
suite('CopilotSessionLauncher auto tier', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	// A provider that advertises the classic tiers; tests that need other provider tiers, or none, set their own.
	setup(() => setAdvertisedAutoModeTiers(autoModeTiers));
	teardown(() => setAdvertisedAutoModeTiers(undefined));

	/** Launches a session and returns the `capi` options the SDK was called with. */
	async function capiOptionsFor(kind: 'create' | 'resume' | 'fallback', model: ModelSelection | undefined, override?: string, isInlineChatSurface?: boolean): Promise<NonNullable<CreateSessionOptions['github']>['capi'][]> {
		const capiCalls: NonNullable<CreateSessionOptions['github']>['capi'][] = [];
		const session = {
			sessionId: 'session-1',
			on: () => () => { },
			disconnect: async () => { },
			rpc: {
				agent: emptyAgentCatalog,
				options: { update: async () => ({ success: true }) },
			},
		} as unknown as CopilotSession;
		const client: CopilotSessionLaunchPlan['client'] = {
			rpc: { managedSettings: createUnmanagedCopilotSettings(), account: new class extends mock<CopilotClient['rpc']['account']>() { }, sandbox: { proxyCa: new class extends mock<CopilotClient['rpc']['sandbox']['proxyCa']>() { }, getHostSupport: async () => ({ supported: true, capabilities: [] }), checkRequirements: async () => { throw new Error('Unexpected checkRequirements'); }, verifyRequirements: async () => { throw new Error('Unexpected verifyRequirements'); } } },
			createSession: async config => {
				capiCalls.push(config.github?.capi);
				return session;
			},
			resumeSession: async (_sessionId, config) => {
				capiCalls.push(config?.github?.capi);
				if (kind === 'fallback') {
					throw Object.assign(new Error('Session has no events'), { code: -32603 });
				}
				return session;
			},
			deleteSession: async () => { assert.fail('Unexpected deletion'); },
		};
		const launcher = createTestLauncher(undefined, {
			[CopilotCliConfigKey.AutoModeTierOverride]: override,
		});
		const base = {
			client,
			extensionSdkPath: '/copilot-sdk',
			sessionId: 'session-1',
			workingDirectory: testWorkingDirectory,
			resolvedAgentName: undefined,
			snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
			activeClientToolSet: new ActiveClientToolSet(),
			shellManager: undefined,
			githubCredentials: CopilotGitHubSessionCredentials.fromToken(undefined),
			isInlineChatSurface,
		};
		const plan: CopilotSessionLaunchPlan = kind === 'create'
			? { ...base, kind: 'create', model }
			: { ...base, kind: 'resume', fallback: { model } };

		const sessions = new DisposableStore();
		try {
			sessions.add(await launcher.launch(plan, testRuntime));
		} finally {
			sessions.dispose();
			await launcher.disposeByokProxyHandle();
		}
		return capiCalls;
	}

	test('leaves a saved preference or override to the runtime until the provider\'s tiers are known', async () => {
		setAdvertisedAutoModeTiers(undefined);
		assert.deepStrictEqual({
			savedPreference: await capiOptionsFor('create', { id: 'auto', config: { tier: 'intelligence' } }),
			override: await capiOptionsFor('create', { id: 'auto' }, 'balance'),
		}, {
			savedPreference: [{ autoTier: 'intelligence' }],
			override: [{ autoTier: 'balance' }],
		});
	});

	test('resolves the override and picker preference when creating a session', async () => {
		const model: ModelSelection = { id: 'auto', config: { tier: 'intelligence' } };
		assert.deepStrictEqual(
			[
				await capiOptionsFor('create', model),
				await capiOptionsFor('create', { id: 'auto', config: { autoTier: 'efficiency' } }),
				await capiOptionsFor('create', { id: 'auto' }),
				await capiOptionsFor('create', { id: 'gpt-5', config: { tier: 'intelligence' } }),
				await capiOptionsFor('create', { id: 'auto', config: { tier: 'max' } }),
				await capiOptionsFor('create', undefined),
				await capiOptionsFor('create', model, 'balance'),
				await capiOptionsFor('create', undefined, 'balance'),
			],
			[
				[{ autoTier: 'intelligence' }], [{ autoTier: 'efficiency' }], [undefined], [undefined], [{ autoTier: 'intelligence' }], [undefined],
				[{ autoTier: 'balance' }], [{ autoTier: 'balance' }],
			]
		);
	});

	test('preserves runtime routing state on resume unless overridden, and handles empty-session fallback', async () => {
		const model: ModelSelection = { id: 'auto', config: { tier: 'efficiency' } };
		assert.deepStrictEqual(
			[
				await capiOptionsFor('resume', model),
				await capiOptionsFor('fallback', model),
				await capiOptionsFor('resume', model, 'intelligence'),
				await capiOptionsFor('fallback', model, 'intelligence'),
			],
			[
				[undefined], [undefined, { autoTier: 'efficiency' }],
				[{ autoTier: 'intelligence' }], [{ autoTier: 'intelligence' }, { autoTier: 'intelligence' }],
			]
		);
	});

	for (const [tier, tierSource] of [['intelligence', 'managed'], ['balance', 'explicit'], ['efficiency', 'explicit']] as const) {
		test(`passes the advertised ${tierSource} ${tier} at creation without post-create policy mutation`, async () => {
			const model: ModelSelection = JSON.parse(JSON.stringify({ id: 'auto', config: { tier, tierSource } }));
			assert.deepStrictEqual({
				created: await capiOptionsFor('create', model),
				resumed: await capiOptionsFor('resume', model),
				emptyFallback: await capiOptionsFor('fallback', model),
			}, {
				created: [{ autoTier: tier }],
				resumed: [undefined],
				emptyFallback: [undefined, { autoTier: tier }],
			});
		});
	}

	test('pins inline chat on Fusion to the fast tier when creating and resuming', async () => {
		const model: ModelSelection = { id: 'auto', config: { tier: 'hydrafusion' } };
		let result;
		try {
			setAdvertisedAutoModeTiers(['balance', 'hydrafusion', 'fast'], true);
			result = {
				created: await capiOptionsFor('create', model, undefined, true),
				resumed: await capiOptionsFor('resume', model, undefined, true),
				emptyFallback: await capiOptionsFor('fallback', model, undefined, true),
				overridden: await capiOptionsFor('create', model, 'balance', true),
				panel: await capiOptionsFor('create', model),
			};
		} finally {
			setAdvertisedAutoModeTiers(undefined);
		}
		assert.deepStrictEqual(result, {
			created: [{ autoTier: 'fast' }],
			resumed: [{ autoTier: 'fast' }],
			emptyFallback: [{ autoTier: 'fast' }, { autoTier: 'fast' }],
			overridden: [{ autoTier: 'balance' }],
			panel: [{ autoTier: 'hydrafusion' }],
		});
	});
});

suite('CopilotSessionLauncher working directory trust', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const folder = URI.file('/repos/project');
	const trusted = (...uris: URI[]): IAgentHostWorkspaceTrust => ({ enabled: true, trustedUris: uris.map(uri => uri.toString()) });

	/**
	 * Records open-time options, any post-resume folder grant, and the grant the wrapper recorded.
	 */
	async function trustFor(kind: 'create' | 'resume' | 'fallback', trust: IAgentHostWorkspaceTrust | undefined, plan?: Partial<Pick<CopilotSessionLaunchPlan, 'workingDirectory' | 'workspaceless' | 'worktreeRepository' | 'workspace'>>, capture: 'trust' | 'repositoryHooks' | 'hostHooks' = 'trust', hooksEnabled?: boolean, grantAccepted = true): Promise<{ calls: string[]; recorded: string | undefined }> {
		const calls: string[] = [];
		const record = (config: CreateSessionOptions | undefined) => calls.push({
			hostHooks: () => String(config?.hooks?.enableHostHooks),
			repositoryHooks: () => String(config?.hooks?.enableRepositoryHooks),
			trust: () => config?.filesystem && Object.hasOwn(config.filesystem, 'trustWorkingDirectory') ? String(config.filesystem.trustWorkingDirectory) : 'absent',
		}[capture]());
		const session = {
			sessionId: 'session-1',
			on: () => () => { },
			disconnect: async () => { },
			rpc: {
				agent: emptyAgentCatalog,
				options: { update: async () => ({ success: true }) },
				permissions: {
					folderTrust: {
						addSessionTrusted: async ({ path }: { path: string }) => {
							if (capture === 'trust') {
								calls.push(`grant ${path}`);
							}
							return { success: grantAccepted };
						},
					},
				},
			},
		} as unknown as CopilotSession;
		const client: CopilotSessionLaunchPlan['client'] = {
			rpc: { managedSettings: createUnmanagedCopilotSettings(), account: new class extends mock<CopilotClient['rpc']['account']>() { }, sandbox: { proxyCa: new class extends mock<CopilotClient['rpc']['sandbox']['proxyCa']>() { }, getHostSupport: async () => ({ supported: true, capabilities: [] }), checkRequirements: async () => { throw new Error('Unexpected checkRequirements'); }, verifyRequirements: async () => { throw new Error('Unexpected verifyRequirements'); } } },
			createSession: async config => {
				record(config);
				return session;
			},
			deleteSession: async () => { assert.fail('Unexpected deletion'); },
			resumeSession: async (_sessionId, config) => {
				record(config);
				if (kind === 'fallback') {
					throw Object.assign(new Error('Session has no events'), { code: -32603 });
				}
				return session;
			},
		};
		const launcher = createTestLauncher(undefined, { [AgentHostWorkspaceTrustConfigKey]: trust, [AgentHostHooksEnabledConfigKey]: hooksEnabled });
		const base = {
			client,
			extensionSdkPath: '/copilot-sdk',
			sessionId: 'session-1',
			workingDirectory: folder,
			resolvedAgentName: undefined,
			snapshot: { discoveredAgents: [], additionalRootInstructions: [], tools: [], plugins: [], mcpServers: {} },
			activeClientToolSet: new ActiveClientToolSet(),
			shellManager: undefined,
			githubCredentials: CopilotGitHubSessionCredentials.fromToken(undefined),
			...plan,
		};
		const launchPlan: CopilotSessionLaunchPlan = kind === 'create'
			? { ...base, kind: 'create', model: undefined }
			: { ...base, workingDirectory: base.workingDirectory ?? folder, kind: 'resume', fallback: { model: undefined } };

		const sessions = new DisposableStore();
		try {
			const wrapper = sessions.add(await launcher.launch(launchPlan, testRuntime));
			return { calls, recorded: wrapper.launchWorkingDirectoryTrust };
		} finally {
			sessions.dispose();
			await launcher.disposeByokProxyHandle();
		}
	}

	test('grants session trust on create only for a trusted working directory', async () => {
		assert.deepStrictEqual({
			trustedFolder: await trustFor('create', trusted(folder)),
			trustedParent: await trustFor('create', trusted(URI.file('/repos'))),
			trustDisabled: await trustFor('create', { enabled: false, trustedUris: [] }),
			untrustedFolder: await trustFor('create', trusted(URI.file('/repos/other'))),
			siblingWithSharedPrefix: await trustFor('create', trusted(URI.file('/repos/proj'))),
			noTrustSnapshot: await trustFor('create', undefined),
		}, {
			trustedFolder: { calls: ['session'], recorded: 'session' },
			trustedParent: { calls: ['session'], recorded: 'session' },
			trustDisabled: { calls: ['session'], recorded: 'session' },
			untrustedFolder: { calls: ['absent'], recorded: undefined },
			siblingWithSharedPrefix: { calls: ['absent'], recorded: undefined },
			noTrustSnapshot: { calls: ['absent'], recorded: undefined },
		});
	});

	test('grants only session trust after resuming a trusted folder, without blocking untrusted or refused resumes', async () => {
		assert.deepStrictEqual({
			resumeTrusted: await trustFor('resume', trusted(folder)),
			resumeUntrusted: await trustFor('resume', trusted(URI.file('/repos/other'))),
			resumeScratch: await trustFor('resume', trusted(folder), { workspaceless: true }),
			resumeRefused: await trustFor('resume', trusted(folder), undefined, 'trust', undefined, false),
			fallback: await trustFor('fallback', trusted(folder)),
		}, {
			resumeTrusted: { calls: ['absent', `grant ${folder.fsPath}`], recorded: 'session' },
			resumeUntrusted: { calls: ['absent'], recorded: undefined },
			resumeScratch: { calls: ['absent'], recorded: undefined },
			resumeRefused: { calls: ['absent', `grant ${folder.fsPath}`], recorded: undefined },
			fallback: { calls: ['absent', 'session'], recorded: 'session' },
		});
	});

	test('loads repository hooks only for a trusted working directory', async () => {
		const hooksFor = async (kind: 'create' | 'resume', trust: IAgentHostWorkspaceTrust | undefined, plan?: Parameters<typeof trustFor>[2]) => (await trustFor(kind, trust, plan, 'repositoryHooks')).calls;
		assert.deepStrictEqual({
			trusted: await hooksFor('create', trusted(folder)),
			untrusted: await hooksFor('create', trusted(URI.file('/repos/other'))),
			noTrustSnapshot: await hooksFor('create', undefined),
			resumeTrusted: await hooksFor('resume', trusted(folder)),
			resumeUntrusted: await hooksFor('resume', trusted(URI.file('/repos/other'))),
			workspaceless: await hooksFor('create', { enabled: false, trustedUris: [] }, { workspaceless: true }),
		}, {
			trusted: ['true'],
			untrusted: ['false'],
			noTrustSnapshot: ['false'],
			resumeTrusted: ['true'],
			resumeUntrusted: ['false'],
			workspaceless: ['false'],
		});
	});

	test('passes chat.useHooks to user and plugin hooks on every create and resume, whatever the folder trust', async () => {
		const hostHooksFor = async (kind: 'create' | 'resume' | 'fallback', hooksEnabled: boolean | undefined, trust = trusted(folder)) => (await trustFor(kind, trust, undefined, 'hostHooks', hooksEnabled)).calls;
		assert.deepStrictEqual({
			createOff: await hostHooksFor('create', false),
			resumeOff: await hostHooksFor('resume', false),
			fallbackOff: await hostHooksFor('fallback', false),
			untrustedOn: await hostHooksFor('create', true, trusted(URI.file('/repos/other'))),
			untrustedOff: await hostHooksFor('resume', false, trusted(URI.file('/repos/other'))),
			unset: await hostHooksFor('resume', undefined),
		}, {
			createOff: ['false'],
			resumeOff: ['false'],
			fallbackOff: ['false', 'false'],
			untrustedOn: ['true'],
			untrustedOff: ['false'],
			unset: ['true'],
		});
	});

	test('gives the runtime the real path of a folder opened through a symbolic link', async function () {
		if (isWindows) {
			this.skip(); // Creating symbolic links needs extra privileges on Windows.
		}
		const root = await realpath(await mkdtemp(join(tmpdir(), 'copilot-working-directory-')));
		try {
			const real = join(root, 'repo');
			await mkdir(real);
			await symlink(real, join(root, 'link'));
			assert.deepStrictEqual({
				linked: await getCopilotRuntimeWorkingDirectory({ workingDirectory: URI.file(join(root, 'link')) }),
				real: await getCopilotRuntimeWorkingDirectory({ workingDirectory: URI.file(real) }),
				missing: await getCopilotRuntimeWorkingDirectory({ workingDirectory: URI.file(join(root, 'missing')) }),
				virtual: await getCopilotRuntimeWorkingDirectory({ workingDirectory: URI.from({ scheme: 'vscode-vfs', path: '/repos/project' }) }),
			}, {
				linked: real,
				real,
				missing: join(root, 'missing'),
				virtual: URI.from({ scheme: 'vscode-vfs', path: '/repos/project' }).fsPath,
			});
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test('grants no trust to workspace-less, folderless, or non-file working directories, even with trust disabled', async () => {
		const disabled: IAgentHostWorkspaceTrust = { enabled: false, trustedUris: [] };
		assert.deepStrictEqual({
			workspaceless: await trustFor('create', disabled, { workspaceless: true }),
			noWorkingDirectory: await trustFor('create', disabled, { workingDirectory: undefined }),
			virtual: await trustFor('create', disabled, { workingDirectory: URI.from({ scheme: 'vscode-vfs', path: '/repos/project' }) }),
		}, {
			workspaceless: { calls: ['absent'], recorded: undefined },
			noWorkingDirectory: { calls: ['absent'], recorded: undefined },
			virtual: { calls: ['absent'], recorded: undefined },
		});
	});

	test('a created worktree inherits the trust of its repository', async () => {
		const worktree = URI.file('/repos/project.worktrees/agents-task');
		assert.deepStrictEqual({
			trustedRepository: await trustFor('create', trusted(folder), { workingDirectory: worktree, worktreeRepository: folder }),
			untrustedRepository: await trustFor('create', trusted(URI.file('/repos/other')), { workingDirectory: worktree, worktreeRepository: folder }),
			notCreatedByVSCode: await trustFor('create', trusted(folder), { workingDirectory: worktree }),
			notUnderRepositoryWorktrees: await trustFor('create', trusted(folder), { workingDirectory: URI.file('/elsewhere/agents-task'), worktreeRepository: folder }),
		}, {
			trustedRepository: { calls: ['session'], recorded: 'session' },
			untrustedRepository: { calls: ['absent'], recorded: undefined },
			notCreatedByVSCode: { calls: ['absent'], recorded: undefined },
			notUnderRepositoryWorktrees: { calls: ['absent'], recorded: undefined },
		});
	});

	test('matches trusted folders ignoring path case except on Linux', () => {
		assert.strictEqual(getCopilotWorkingDirectoryTrust({ workingDirectory: URI.file('/Repos/Project') }, trusted(folder)), isLinux ? undefined : 'session');
	});
});

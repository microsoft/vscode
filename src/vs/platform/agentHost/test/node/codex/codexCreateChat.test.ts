/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CCAModel } from '@vscode/copilot-api';
import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import { spy } from 'sinon';
import { IAgentHostStartupPerformance, NullAgentHostStartupPerformance } from '../../../node/agentHostStartupPerformance.js';
import { PassThrough } from 'stream';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { join } from '../../../../../base/common/path.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { realTimeApi, runWithFakedTimers } from '../../../../../base/test/common/virtualScheduling/index.js';
import { INativeEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { ITelemetryService } from '../../../../telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../telemetry/common/telemetryUtils.js';
import { AgentSession, AgentWorkingDirectoryChangedError, type AgentSignal, type IAgentChatContext, type IAgentCreateChatOptions, type IAgentCreateChatResult, type IAgentMaterializeChatEvent, fixedChatOwnerRef } from '../../../common/agent.js';
import { buildChatUri, buildDefaultChatUri, MessageAttachmentKind, MessageKind, ResponsePartKind, SessionStatus } from '../../../common/state/sessionState.js';
import { ActionType } from '../../../common/state/sessionActions.js';
import { readUsageInfoMeta } from '../../../common/meta/agentUsageMeta.js';
import { chatTurnComplete, chatTurnStarted } from '../../common/chatActionBuilders.js';
import { CustomizationType, McpServerStatus } from '../../../common/state/protocol/channels-session/state.js';
import type { IAgentServerToolDefinition, IAgentServerToolHost } from '../../../common/agentServerTools.js';
import { CodexSessionConfigKey, type CodexPermissionsPreset } from '../../../common/codexSessionConfigKeys.js';
import { CODEX_COPILOT_MODEL_PROVIDER } from '../../../common/codexModelSelection.js';
import { IAgentPluginManager } from '../../../common/agentPluginManager.js';
import { ISessionDataService, type ISessionDatabase } from '../../../common/sessionDataService.js';
import { AgentHostFileEditCoordinator, IAgentHostFileEditCoordinator } from '../../../node/agentHostFileEditCoordinator.js';
import { IAgentHostCheckpointService, NULL_CHECKPOINT_SERVICE } from '../../../common/agentHostCheckpointService.js';
import { IAgentHostOTelService } from '../../../common/otel/agentHostOTelService.js';
import { ArtifactServerToolName, SessionServerToolName } from '../../../common/serverToolNames.js';
import { readSessionArtifacts } from '../../../common/sessionArtifacts.js';
import { AgentServerToolHost } from '../../../node/shared/agentServerToolHost.js';
import { createArtifactServerToolGroup } from '../../../node/shared/artifactServerTools.js';
import { sessionServerToolDefinitions } from '../../../node/shared/sessionServerTools.js';
import { AgentConfigurationService, IAgentConfigurationService } from '../../../node/agentConfigurationService.js';
import { AgentHostAutoApprovePolicyRestrictedConfigKey, AgentHostWorkspaceTrustConfigKey } from '../../../common/agentHostSchema.js';
import { IAgentHostWorktreeIsolation, NullAgentHostWorktreeIsolation } from '../../../node/shared/worktreeIsolation.js';
import { IAgentHostCustomizationEnablementService } from '../../../node/agentHostCustomizationEnablementService.js';
import { AgentHostStateManager, creationTimeChatStorageResource, IAgentHostStateManager } from '../../../node/agentHostStateManager.js';
import { IAgentHostSessionTitleSignal } from '../../../node/agentHostSessionTitleSignal.js';
import { IAgentHostGitHubEndpointService } from '../../../node/agentHostGitHubEndpointService.js';
import { IAgentHostProxyResolver } from '../../../node/agentHostProxyResolver.js';
import { IAgentSdkDownloader } from '../../../node/agentSdkDownloader.js';
import { CodexAgent, toCodexModelSelectionId } from '../../../node/codex/codexAgent.js';
import { CodexAppServerClient, type ICodexAppServerTransport } from '../../../node/codex/codexAppServerClient.js';
import { mapAgentMessageDelta } from '../../../node/codex/codexMapAppServerEvents.js';
import { CodexSubagentTurnTracker } from '../../../node/codex/codexSubagentTurnTracker.js';
import { CodexTurnDiffTracker } from '../../../node/codex/codexTurnDiffTracker.js';
import { ICodexProxyService } from '../../../node/codex/codexProxyService.js';
import type { CommandExecutionApprovalDecision, HookMetadata, JsonValue } from '../../../node/codex/protocol/generated/codexProtocol.js';
import { ICopilotApiService } from '../../../node/shared/copilotApiService.js';
import { createSessionDataService, TestSessionDatabase } from '../../common/sessionTestHelpers.js';
import { createTestGitHubEndpointService } from '../testGitHubEndpointService.js';
import { createNoopCustomizationEnablementService } from '../testCustomizationEnablementService.js';
import { createTestAgentHostProxyResolver } from '../agentServiceTestUtils.js';
import { mintedTestChatStorage } from '../../common/mintedChatUri.js';
import { createTestChatOwnershipService } from '../chatOwnershipTestUtils.js';
import { IAgentHostChatOwnershipService } from '../../../node/agentHostChatOwnershipService.js';
import { createTestAgentChatContext, TestChatOwnerRef } from '../agentChatContextTestUtils.js';

/** The chat context Agent Host passes: the chat's storage follows the host's creation-time rule. */
function hostChatContext(session: URI, chat: URI): IAgentChatContext {
	return { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(session), resource: URI.parse(creationTimeChatStorageResource(session.toString(), chat.toString(), buildDefaultChatUri(session.toString()))) };
}

const COPILOT_TEST_MODEL = toCodexModelSelectionId(CODEX_COPILOT_MODEL_PROVIDER, 'gpt-test');

interface ITestWireRequest {
	readonly id: number;
	readonly method: string;
	readonly params: {
		readonly cwd?: string;
		readonly cwds?: readonly string[];
		readonly threadId?: string;
		readonly model?: string;
		readonly modelProvider?: string;
		readonly serviceTier?: string | null;
		readonly config?: Readonly<Record<string, JsonValue>>;
		readonly includeTurns?: boolean;
		readonly numTurns?: number;
		readonly lastTurnId?: string;
		readonly beforeTurnId?: string;
		readonly input?: readonly { readonly type: string; readonly text?: string; readonly text_elements?: readonly object[] }[];
		readonly additionalContext?: Readonly<Record<string, { readonly kind: string; readonly value: string }>>;
		readonly dynamicTools?: readonly { readonly name: string; readonly deferLoading?: boolean }[];
		readonly approvalPolicy?: string;
		readonly approvalsReviewer?: string;
		readonly permissions?: string;
		readonly turnId?: string;
	};
}

interface ITestPeer {
	readonly transport: ICodexAppServerTransport;
	readonly outbound: PassThrough;
	/** Extra disposables (e.g. request-handler registrations from `connectPeer`) released alongside the peer. */
	readonly disposables: DisposableStore;
	push(message: object): void;
	exit(): void;
	dispose(): void;
}

function createTestPeer(options?: { readonly manualHooks?: boolean }): ITestPeer {
	const stdin = new PassThrough();
	const stdout = new PassThrough();
	const outbound = new PassThrough();
	stdin.on('data', (chunk: Buffer) => {
		const request = JSON.parse(chunk.toString('utf8')) as ITestWireRequest;
		if (request.method === 'skills/list' || (request.method === 'hooks/list' && !options?.manualHooks)) {
			stdout.write(JSON.stringify({ id: request.id, result: { data: [] } }) + '\n');
		} else if (request.method === 'account/read') {
			stdout.write(JSON.stringify({ id: request.id, result: { account: null, requiresOpenaiAuth: true } }) + '\n');
		} else {
			outbound.write(chunk);
		}
	});
	const onExit = new Emitter<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>();
	const disposables = new DisposableStore();
	const transport: ICodexAppServerTransport = {
		stdin,
		stdout,
		kill: () => true,
		onExit: onExit.event,
		onExitOnce: () => { },
	};
	return {
		transport,
		outbound,
		disposables,
		push: message => stdout.write(JSON.stringify(message) + '\n'),
		exit: () => onExit.fire({ code: 1, signal: null }),
		dispose: () => {
			disposables.dispose();
			onExit.dispose();
			stdin.destroy();
			stdout.destroy();
			outbound.destroy();
		},
	};
}

function readNextRequest(stream: PassThrough): Promise<ITestWireRequest> {
	return new Promise((resolve, reject) => {
		// A real-time watchdog for the stream I/O, so that it does not fire
		// prematurely when called within `runWithFakedTimers`.
		const timeout = realTimeApi.setTimeout(() => {
			cleanup();
			reject(new Error('Timed out waiting for Codex request'));
		}, 1_000);
		const onData = (chunk: Buffer | string) => {
			cleanup();
			try {
				resolve(JSON.parse(typeof chunk === 'string' ? chunk : chunk.toString('utf8')));
			} catch (err) {
				reject(err);
			}
		};
		const cleanup = () => {
			realTimeApi.clearTimeout(timeout);
			stream.off('data', onData);
		};
		stream.once('data', onData);
	});
}

interface ICreateAgentOptions {
	/**
	 * Whether prewarm may proceed to a real `thread/start`. Defaults to
	 * `false` so fresh/import tests don't need a live connection; fork tests
	 * (which always need a connection for `thread/fork`) opt in.
	 */
	readonly sdkResolvableWithoutDownload?: boolean;
	/**
	 * Durable per-session storage shared across "processes". Supply the same
	 * store to two agents to model a host restart.
	 */
	readonly sessionStore?: ITestSessionStore;
	/**
	 * Override the OTel service stub. Lets a test observe/record the exact
	 * key a trace context is acquired and released under, instead of the
	 * default inert no-op.
	 */
	readonly otelService?: Pick<IAgentHostOTelService, 'getSessionTraceContext' | 'releaseSessionTraceContext'>;
	readonly logService?: ILogService;
	readonly stateManager?: AgentHostStateManager;
}

/**
 * Per-URI isolated storage for the fixture. A runtime's metadata overlay (its
 * codex thread id) is stored under the session URI it was persisted with, so a
 * blob that names the wrong id must not accidentally find someone else's
 * overlay.
 */
interface ITestSessionStore {
	readonly service: ISessionDataService;
	databaseFor(session: URI): TestSessionDatabase;
}

function createTestSessionStore(): ITestSessionStore {
	const databases = new Map<string, TestSessionDatabase>();
	const databaseFor = (session: URI): TestSessionDatabase => {
		const key = session.toString();
		let database = databases.get(key);
		if (!database) {
			database = new TestSessionDatabase();
			databases.set(key, database);
		}
		return database;
	};
	const base = createSessionDataService();
	return {
		databaseFor,
		service: {
			...base,
			openDatabase: session => createSessionDatabaseReference(databaseFor(session)),
			tryOpenDatabase: async session => createSessionDatabaseReference(databaseFor(session)),
		},
	};
}

function createSessionDatabaseReference(database: ISessionDatabase) {
	return { object: database, dispose: () => { } };
}

async function createAgent(disposables: Pick<DisposableStore, 'add'>, options: ICreateAgentOptions = {}): Promise<CodexAgent> {
	const models = [{ id: 'gpt-test', name: 'GPT Test', model_picker_enabled: true, supported_endpoints: ['/responses'], vendor: 'OpenAI' }] as CCAModel[];
	const instantiationService = new TestInstantiationService();
	const logService = options.logService ?? new NullLogService();
	const fileService = disposables.add(new FileService(logService));
	const fileSystemProvider = disposables.add(new InMemoryFileSystemProvider());
	disposables.add(fileService.registerProvider(Schemas.file, fileSystemProvider));
	const stateManager = options.stateManager ?? disposables.add(new AgentHostStateManager(logService));
	const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
	configurationService.updateRootConfig({ [AgentHostWorkspaceTrustConfigKey]: { enabled: false, trustedUris: [] } });
	instantiationService.stub(IAgentHostStateManager, stateManager);
	instantiationService.stub(IAgentHostChatOwnershipService, createTestChatOwnershipService(stateManager));
	instantiationService.stub(IAgentHostCustomizationEnablementService, createNoopCustomizationEnablementService());
	instantiationService.stub(IAgentPluginManager, {
		_serviceBrand: undefined,
		basePath: URI.file('/plugins'),
		hostPluginsPath: URI.file('/plugins/.host'),
		syncCustomizations: async (_clientId, customizations) => customizations.map(customization => ({ customization })),
	});
	instantiationService.stub(ISessionDataService, options.sessionStore?.service ?? createTestSessionStore().service);
	instantiationService.stub(IAgentHostFileEditCoordinator, disposables.add(new AgentHostFileEditCoordinator()));
	instantiationService.stub(ICopilotApiService, { _serviceBrand: undefined, models: async () => models });
	instantiationService.stub(ICodexProxyService, { _serviceBrand: undefined });
	instantiationService.stub(IAgentConfigurationService, configurationService);
	instantiationService.stub(IAgentHostWorktreeIsolation, new NullAgentHostWorktreeIsolation());
	instantiationService.stub(IAgentHostStartupPerformance, NullAgentHostStartupPerformance);
	instantiationService.stub(IAgentHostGitHubEndpointService, createTestGitHubEndpointService());
	instantiationService.stub(IAgentHostProxyResolver, createTestAgentHostProxyResolver());
	instantiationService.stub(IAgentSdkDownloader, {
		_serviceBrand: undefined,
		onDidDownloadProgress: Event.None,
		hasDownloadConsent: () => false,
		recordDownloadConsent: async () => { },
		acquireDownloadProgressInterest: () => toDisposable(() => { }),
		loadSdkRoot: async () => { throw new Error('test stub: downloader.loadSdkRoot should not be called'); },
		isAvailable: () => true,
		isSdkResolvableWithoutDownload: async () => options.sdkResolvableWithoutDownload ?? false,
	});
	instantiationService.stub(IAgentHostCheckpointService, NULL_CHECKPOINT_SERVICE);
	instantiationService.stub(IAgentHostOTelService, {
		_serviceBrand: undefined,
		getNativeSdkTelemetryConfig: async () => undefined,
		getSessionTraceContext: () => undefined,
		releaseSessionTraceContext: () => { },
		...options.otelService,
	});
	instantiationService.stub(IAgentHostSessionTitleSignal, { _serviceBrand: undefined, onDidChangeSessionTitle: Event.None });
	instantiationService.stub(IProductService, { _serviceBrand: undefined, version: '1.0.0-test' } as IProductService);
	// Match fsPath's drive-letter casing in the case-sensitive in-memory filesystem.
	const userHome = URI.parse(URI.file(fs.mkdtempSync(join(os.tmpdir(), 'vscode-codex-test-home-'))).toString());
	disposables.add(toDisposable(() => fs.rmSync(userHome.fsPath, { recursive: true, force: true, maxRetries: 3 })));
	if (isWindows) {
		// FileService assumes drive roots exist; seed the fake filesystem using a provider-native path.
		await fileSystemProvider.mkdir(URI.from({ scheme: Schemas.inMemory, path: userHome.path.slice(0, 3) }));
	}
	instantiationService.stub(INativeEnvironmentService, { userHome });
	instantiationService.stub(IFileService, fileService);
	instantiationService.stub(ILogService, logService);
	instantiationService.stub(ITelemetryService, NullTelemetryService);
	const agent = disposables.add(instantiationService.createInstance(CodexAgent));
	agent['_activated'] = true;
	agent['_refreshSkillHookCustomizations'] = async () => { };
	await agent.authenticate(agent.getProtectedResources()[0].resource, 'test-token');
	await agent.refreshModels();
	return agent;
}

/**
 * Create a session's first chat over the single {@link IAgentChats.createChat}
 * seam, with the fully resolved options Agent Host supplies. Providers never
 * echo session identity back, so the test carries the caller's own
 * `context.owner.get()` alongside the create result.
 */
async function createSessionBackedChat(agent: CodexAgent, chat: URI, context: IAgentChatContext, options: IAgentCreateChatOptions = {}): Promise<IAgentCreateChatResult & { readonly session: URI }> {
	// The host records a session's default chat as stored in that session's database.
	const owner = context.owner.get();
	const storageContext = isEqual(chat, URI.parse(buildDefaultChatUri(owner.toString()))) ? { ...context, resource: owner } : context;
	const result = await agent.chats.createChat(chat, storageContext, { deferBacking: !options.fork && !options.importConversation, ...options });
	return { ...result, session: context.owner.get() };
}

function connectPeer(agent: CodexAgent, peer: ITestPeer): void {
	const client = new CodexAppServerClient(peer.transport);
	agent['_registerWorkingDirectoryNotifications'](client, peer.disposables);
	// Mirrors the real `item/tool/call` wiring from `_startConnection` so
	// tests can simulate the codex app-server invoking a dynamic (server)
	// tool without needing the full connection bootstrap.
	peer.disposables.add(client.onRequest<'item/tool/call'>('item/tool/call', params => agent['_handleDynamicToolCallRpc'](params)));
	agent['_connection'] = {
		kind: 'ready',
		client,
		usageSource: 'github',
		child: { kill: () => true },
	} as never;
}

function setWorkspaceTrust(agent: CodexAgent, trustedUris: readonly URI[], enabled = true): void {
	agent['_configurationService'].updateRootConfig({
		[AgentHostWorkspaceTrustConfigKey]: { enabled, trustedUris: trustedUris.map(uri => uri.toString()) },
	});
}

async function writeWorkspaceMcpServer(agent: CodexAgent, folder: URI, name: string): Promise<void> {
	await agent['_fileService'].writeFile(URI.joinPath(folder, '.mcp.json'), VSBuffer.fromString(JSON.stringify({
		mcpServers: { [name]: { type: 'http', url: `https://${name}.invalid/mcp` } },
	})));
}

interface SerializedHookMetadata {
	readonly key: string;
	readonly eventName: HookMetadata['eventName'];
	readonly matcher: string | null;
	readonly timeoutSec: number;
	readonly statusMessage: string | null;
	readonly additionalContextLimit: number | null;
	readonly sourcePath: string;
	readonly source: HookMetadata['source'];
	readonly pluginId: string | null;
	readonly displayOrder: number;
	readonly enabled: boolean;
	readonly isManaged: boolean;
	readonly currentHash: string;
	readonly trustStatus: HookMetadata['trustStatus'];
	readonly handlerType: 'command';
	readonly command: string;
	readonly async: boolean;
}

function projectHook(cwd: string, overrides: Partial<SerializedHookMetadata> = {}): SerializedHookMetadata {
	return {
		key: `${cwd}/.codex/hooks.json:session_start:0:0`,
		eventName: 'sessionStart',
		matcher: null,
		timeoutSec: 5,
		statusMessage: null,
		additionalContextLimit: null,
		sourcePath: `${cwd}/.codex/hooks.json`,
		source: 'project',
		pluginId: null,
		displayOrder: 0,
		enabled: true,
		isManaged: false,
		currentHash: 'current-project-hash',
		trustStatus: 'untrusted',
		handlerType: 'command',
		command: 'echo hook',
		async: false,
		...overrides,
	};
}

function respondToHooksList(peer: ITestPeer, request: ITestWireRequest, cwd: string, hooks: readonly SerializedHookMetadata[] = [projectHook(cwd)]): void {
	peer.push({
		id: request.id,
		result: {
			data: [{ cwd, hooks, warnings: [], errors: [] }],
		},
	});
}

class RecordingLogService extends NullLogService {
	readonly warnings: string[] = [];

	override warn(message: string, ...args: unknown[]): void {
		this.warnings.push([message, ...args].map(String).join(' '));
	}
}

/**
 * Records which sessions the agent advertises the host's server tools on. Every
 * other member is inert: only {@link IAgentServerToolHost.advertise} is under
 * test.
 */
function createRecordingServerToolHost(advertised: string[]): IAgentServerToolHost {
	return {
		definitions: [],
		toolNames: [],
		advertise: session => advertised.push(session.toString()),
		getDefinitionsForSession: () => [],
		canRequireConfirmation: () => false,
		requiresConfirmation: () => false,
		getConfirmationDisplay: () => undefined,
		executeTool: () => '',
	};
}

/** A server-tool host whose `advertise` always throws, to exercise the create-failure rollback at the advertise seam. */
function createThrowingAdvertiseServerToolHost(message: string): IAgentServerToolHost {
	return {
		definitions: [],
		toolNames: [],
		advertise: () => { throw new Error(message); },
		getDefinitionsForSession: () => [],
		canRequireConfirmation: () => false,
		requiresConfirmation: () => false,
		getConfirmationDisplay: () => undefined,
		executeTool: () => '',
	};
}

const PEER_TEST_TOOL_NAME = 'peer_test_tool';

/**
 * Records the exact chat channel Codex hands the server-tool host for a single
 * server tool ({@link PEER_TEST_TOOL_NAME}).
 */
function createRecordingChatServerToolHost(calls: { readonly method: 'requiresConfirmation' | 'executeTool'; readonly chatUri: string }[]): IAgentServerToolHost {
	return {
		definitions: [{ name: PEER_TEST_TOOL_NAME, description: 'test', inputSchema: { type: 'object' } }],
		toolNames: [PEER_TEST_TOOL_NAME],
		advertise: () => { },
		getDefinitionsForSession: () => [{ name: PEER_TEST_TOOL_NAME, description: 'test', inputSchema: { type: 'object' } }],
		canRequireConfirmation: () => false,
		requiresConfirmation: (chatUri, toolName) => {
			calls.push({ method: 'requiresConfirmation', chatUri: chatUri.toString() });
			return false;
		},
		getConfirmationDisplay: () => undefined,
		executeTool: (chatUri, _toolName, _rawArgs) => {
			calls.push({ method: 'executeTool', chatUri: chatUri.toString() });
			return 'tool result';
		},
	};
}

/** Reads the next raw JSON-RPC message (request or response) written to `stream`. */
function readNextMessage(stream: PassThrough): Promise<{ readonly id?: number; readonly result?: { readonly contentItems?: readonly { readonly type: string; readonly text: string }[]; readonly success?: boolean }; readonly error?: unknown }> {
	return new Promise((resolve, reject) => {
		const timeout = setTimeout(() => {
			cleanup();
			reject(new Error('Timed out waiting for Codex message'));
		}, 1_000);
		const onData = (chunk: Buffer | string) => {
			cleanup();
			try {
				resolve(JSON.parse(typeof chunk === 'string' ? chunk : chunk.toString('utf8')));
			} catch (err) {
				reject(err);
			}
		};
		const cleanup = () => {
			clearTimeout(timeout);
			stream.off('data', onData);
		};
		stream.once('data', onData);
	});
}

suite('CodexAgent createChat', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('advertises chat fork and side-chat support', async () => {
		const agent = await createAgent(disposables);

		assert.deepStrictEqual({
			multipleChats: agent.getDescriptor().capabilities?.multipleChats,
			agentHostCapabilities: agent.agentHostCapabilities,
		}, {
			multipleChats: { fork: true, sideChat: true },
			agentHostCapabilities: { workspaceConversion: true },
		});
	});

	test('setWorkingDirectory updates the live Codex thread and persisted session root', async () => {
		const sessionStore = createTestSessionStore();
		const agent = await createAgent(disposables, { sessionStore });
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);
		const session = AgentSession.uri('codex', 'cwd-session');
		const chat = URI.parse(buildDefaultChatUri(session));
		const initialFolder = URI.file('/workspace/initial');
		const replacementFolder = URI.file('/workspace/replacement');
		await agent['_fileService'].createFolder(replacementFolder);
		await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
			workingDirectories: [initialFolder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const live = agent['_sessions'].get('cwd-session')!;
		live.threadId = 'codex-thread';
		live.firstTurnSent = true;
		live.needsResume = false;
		agent['_sessionIdByThreadId'].set(live.threadId, live.sessionId);

		const update = agent.setWorkingDirectory(chat, session, replacementFolder);
		const request = await readNextRequest(peer.outbound);
		peer.push({ id: request.id, result: {} });
		peer.push({ method: 'thread/settings/updated', params: { threadId: live.threadId, threadSettings: { cwd: replacementFolder.fsPath } } });
		await update;

		assert.deepStrictEqual({
			request: { method: request.method, params: request.params },
			workingDirectory: live.workingDirectory?.toString(),
			needsResume: live.needsResume,
			persistedCwd: await sessionStore.databaseFor(session).getMetadata('codex.cwd'),
		}, {
			request: {
				method: 'thread/settings/update',
				params: { threadId: 'codex-thread', cwd: replacementFolder.fsPath },
			},
			workingDirectory: replacementFolder.toString(),
			needsResume: true,
			persistedCwd: replacementFolder.toString(),
		});
	});

	test('setWorkingDirectory rejects unbound chats and busy sessions before changing Codex', async () => {
		const agent = await createAgent(disposables);
		const session = AgentSession.uri('codex', 'cwd-guard-session');
		const chat = URI.parse(buildDefaultChatUri(session));
		const peerChat = URI.parse(buildChatUri(session, 'peer'));
		const replacementFolder = URI.file('/workspace/replacement');
		await agent['_fileService'].createFolder(replacementFolder);
		await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
			workingDirectories: [URI.file('/workspace/initial')],
			model: { id: COPILOT_TEST_MODEL },
		});
		const live = agent['_sessions'].get('cwd-guard-session')!;
		live.threadId = 'codex-thread';
		live.firstTurnSent = true;
		live.currentTurnId = 'active-turn';

		await assert.rejects(
			() => agent.setWorkingDirectory(peerChat, session, replacementFolder),
			/not bound to a live Codex thread/,
		);
		await assert.rejects(
			() => agent.setWorkingDirectory(chat, session, replacementFolder),
			/is active/,
		);
	});

	test('setWorkingDirectory preserves the existing root when Codex rejects the update', async () => {
		const agent = await createAgent(disposables);
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);
		const session = AgentSession.uri('codex', 'cwd-rejected-session');
		const chat = URI.parse(buildDefaultChatUri(session));
		const initialFolder = URI.file('/workspace/initial');
		const replacementFolder = URI.file('/workspace/replacement');
		await agent['_fileService'].createFolder(replacementFolder);
		await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
			workingDirectories: [initialFolder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const live = agent['_sessions'].get('cwd-rejected-session')!;
		live.threadId = 'codex-thread';
		live.firstTurnSent = true;
		live.needsResume = false;

		const update = agent.setWorkingDirectory(chat, session, replacementFolder);
		const request = await readNextRequest(peer.outbound);
		peer.push({ id: request.id, error: { code: -32603, message: 'update rejected' } });
		await assert.rejects(update, /update rejected/);

		assert.deepStrictEqual({
			workingDirectory: live.workingDirectory?.toString(),
			needsResume: live.needsResume,
		}, {
			workingDirectory: initialFolder.toString(),
			needsResume: true,
		});
	});

	test('workspace MCP configuration only includes trusted folders', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);
		const session = AgentSession.uri('codex', 'workspace-trust');
		const chat = URI.parse(buildDefaultChatUri(session));
		const primary = URI.file('/workspace/one');
		const secondary = URI.file('/workspace/two');
		const workingDirectories = [primary, secondary];
		setWorkspaceTrust(agent, [primary]);
		await writeWorkspaceMcpServer(agent, primary, 'one');
		await writeWorkspaceMcpServer(agent, secondary, 'two');
		const reads = spy(agent['_fileService'], 'readFile');
		disposables.add(toDisposable(() => reads.restore()));

		await createSessionBackedChat(agent, chat, hostChatContext(session, chat), { workingDirectories, model: { id: COPILOT_TEST_MODEL } });
		await new Promise(resolve => setImmediate(resolve));
		const prewarmed = peer.outbound.readableLength > 0;

		const sending = agent.chats.sendMessage(chat, 'hello', workingDirectories, undefined, 'turn-1');
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'thread', cwd: primary.fsPath } } });
		const turn = await readNextRequest(peer.outbound);
		peer.push({ id: turn.id, result: {} });
		await sending;

		assert.deepStrictEqual({
			prewarmed,
			files: reads.args.map(([uri]) => uri.path).filter(path => path.endsWith('/.mcp.json')),
			start: start.method,
			servers: start.params.config?.['mcp_servers'],
			turn: turn.method,
		}, {
			prewarmed: false,
			files: ['/workspace/one/.mcp.json'],
			start: 'thread/start',
			servers: { one: { url: 'https://one.invalid/mcp' } },
			turn: 'turn/start',
		});
	});

	test('workspace hook trust: ordinary start preserves Codex keys and selects unmanaged project hooks', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const peer = disposables.add(createTestPeer({ manualHooks: true }));
		connectPeer(agent, peer);
		const session = AgentSession.uri('codex', 'hook-trust-start');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/hook-trust-start');
		setWorkspaceTrust(agent, [folder]);

		await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const entry = agent['_sessions'].get(AgentSession.id(session))!;
		const hooks = await readNextRequest(peer.outbound);
		const acceptedHook = projectHook(folder.fsPath);
		respondToHooksList(peer, hooks, folder.fsPath, [
			acceptedHook,
			projectHook(folder.fsPath, { key: 'user-hook', source: 'user' }),
			projectHook(folder.fsPath, { key: 'managed-hook', isManaged: true }),
			projectHook('/repo/hook-trust-start-untrusted'),
		]);
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'hook-trust-start-thread', cwd: folder.fsPath } } });
		await entry.materializePromise;

		assert.deepStrictEqual({
			hooks: { method: hooks.method, cwds: hooks.params.cwds },
			start: {
				method: start.method,
				state: start.params.config?.['hooks.state'],
			},
		}, {
			hooks: { method: 'hooks/list', cwds: [folder.fsPath] },
			start: {
				method: 'thread/start',
				state: {
					[acceptedHook.key]: { trusted_hash: acceptedHook.currentHash },
				},
			},
		});
	});

	test('workspace hook trust: direct-backing start receives the thread overlay', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const peer = disposables.add(createTestPeer({ manualHooks: true }));
		connectPeer(agent, peer);
		const session = AgentSession.uri('codex', 'hook-trust-direct');
		const defaultChat = URI.parse(buildDefaultChatUri(session));
		const peerChat = URI.parse(buildChatUri(session, 'hook-trust-direct-peer'));
		const folder = URI.file('/repo/hook-trust-direct');
		await createSessionBackedChat(agent, defaultChat, hostChatContext(session, defaultChat), {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const entry = agent['_sessions'].get(AgentSession.id(session))!;
		respondToHooksList(peer, await readNextRequest(peer.outbound), folder.fsPath, []);
		const ownerStart = await readNextRequest(peer.outbound);
		peer.push({ id: ownerStart.id, result: { thread: { id: 'hook-trust-owner-thread', cwd: folder.fsPath } } });
		await entry.materializePromise;
		setWorkspaceTrust(agent, [folder]);

		const creating = agent.chats.createChat(peerChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(session), resource: peerChat }, {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const hooks = await readNextRequest(peer.outbound);
		respondToHooksList(peer, hooks, folder.fsPath);
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'hook-trust-direct-thread', cwd: folder.fsPath } } });
		await creating;

		assert.deepStrictEqual({
			methods: [hooks.method, start.method],
			state: start.params.config?.['hooks.state'],
		}, {
			methods: ['hooks/list', 'thread/start'],
			state: {
				[`${folder.fsPath}/.codex/hooks.json:session_start:0:0`]: { trusted_hash: 'current-project-hash' },
			},
		});
	});

	test('workspace hook trust: fork uses the inherited source cwd', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const peer = disposables.add(createTestPeer({ manualHooks: true }));
		connectPeer(agent, peer);
		const sourceSession = AgentSession.uri('codex', 'hook-trust-fork-source');
		const sourceChat = URI.parse(buildDefaultChatUri(sourceSession));
		const folder = URI.file('/repo/hook-trust-fork');
		await createSessionBackedChat(agent, sourceChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sourceSession), resource: sourceChat }, {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const sourceEntry = agent['_sessions'].get(AgentSession.id(sourceSession))!;
		respondToHooksList(peer, await readNextRequest(peer.outbound), folder.fsPath, []);
		const sourceStart = await readNextRequest(peer.outbound);
		peer.push({ id: sourceStart.id, result: { thread: { id: 'hook-trust-source-thread', cwd: folder.fsPath } } });
		await sourceEntry.materializePromise;
		setWorkspaceTrust(agent, [folder]);

		const targetSession = AgentSession.uri('codex', 'hook-trust-fork-target');
		const targetChat = URI.parse(buildDefaultChatUri(targetSession));
		const forking = createSessionBackedChat(agent, targetChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(targetSession), resource: targetChat }, {
			fork: { source: sourceChat, turnId: 'source-turn', turnIndex: 0 },
		});
		const read = await readNextRequest(peer.outbound);
		peer.push({ id: read.id, result: { thread: { id: sourceEntry.threadId, cwd: folder.fsPath, historyMode: 'legacy', turns: [] } } });
		const historyRead = await readNextRequest(peer.outbound);
		peer.push({ id: historyRead.id, result: { thread: { id: sourceEntry.threadId, cwd: folder.fsPath, historyMode: 'legacy', turns: [{ id: 'source-turn' }] } } });
		const hooks = await readNextRequest(peer.outbound);
		respondToHooksList(peer, hooks, folder.fsPath);
		const fork = await readNextRequest(peer.outbound);
		peer.push({ id: fork.id, result: { thread: { id: 'hook-trust-fork-thread', cwd: folder.fsPath }, cwd: folder.fsPath } });
		await forking;
		const inventory = await readNextRequest(peer.outbound);
		peer.push({ id: inventory.id, result: { data: [], nextCursor: null } });

		assert.deepStrictEqual({
			hooks: { method: hooks.method, cwds: hooks.params.cwds },
			fork: { method: fork.method, cwd: fork.params.cwd, state: fork.params.config?.['hooks.state'] },
		}, {
			hooks: { method: 'hooks/list', cwds: [folder.fsPath] },
			fork: {
				method: 'thread/fork',
				cwd: undefined,
				state: {
					[`${folder.fsPath}/.codex/hooks.json:session_start:0:0`]: { trusted_hash: 'current-project-hash' },
				},
			},
		});
	});

	for (const revokeTrust of [false, true]) {
		test(`workspace trust: cold reload resume ${revokeTrust ? 'rechecks trust after unsubscribe' : 'receives the thread overlay'}`, async () => {
			const agent = await createAgent(disposables);
			const peer = disposables.add(createTestPeer({ manualHooks: true }));
			connectPeer(agent, peer);
			const session = AgentSession.uri('codex', 'hook-trust-resume');
			const chat = URI.parse(buildDefaultChatUri(session));
			const folder = URI.file('/repo/hook-trust-resume');
			const other = URI.file('/repo/other');
			await writeWorkspaceMcpServer(agent, folder, 'workspace');
			await writeWorkspaceMcpServer(agent, other, 'other');
			await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
				workingDirectories: [folder, other],
				model: { id: COPILOT_TEST_MODEL },
			});
			const entry = agent['_sessions'].get(AgentSession.id(session))!;
			entry.threadId = 'hook-trust-resume-thread';
			entry.needsResume = true;
			entry.unsubscribeBeforeResume = true;
			entry.hasNativeHistory = undefined;
			agent['_sessionIdByThreadId'].set(entry.threadId, entry.sessionId);
			setWorkspaceTrust(agent, [folder, other]);

			const resuming = agent['_resumeSession'](entry);
			const providerRead = await readNextRequest(peer.outbound);
			peer.push({
				id: providerRead.id,
				result: {
					thread: {
						id: entry.threadId,
						cwd: folder.fsPath,
						modelProvider: 'vscode-proxy',
						historyMode: 'legacy',
						turns: [],
					},
				},
			});
			const hooks = await readNextRequest(peer.outbound);
			respondToHooksList(peer, hooks, folder.fsPath);
			const unsubscribe = await readNextRequest(peer.outbound);
			if (revokeTrust) {
				setWorkspaceTrust(agent, [other]);
			}
			peer.push({ id: unsubscribe.id, result: {} });
			const resume = await readNextRequest(peer.outbound);
			peer.push({ id: resume.id, result: { thread: { id: entry.threadId, cwd: folder.fsPath }, cwd: folder.fsPath } });
			await resuming;
			const inventory = await readNextRequest(peer.outbound);
			peer.push({ id: inventory.id, result: { data: [], nextCursor: null } });

			assert.deepStrictEqual({
				methods: [providerRead.method, hooks.method, unsubscribe.method, resume.method],
				servers: resume.params.config?.['mcp_servers'],
				state: resume.params.config?.['hooks.state'],
			}, {
				methods: ['thread/read', 'hooks/list', 'thread/unsubscribe', 'thread/resume'],
				servers: {
					...(revokeTrust ? {} : { workspace: { url: 'https://workspace.invalid/mcp' } }),
					other: { url: 'https://other.invalid/mcp' },
				},
				state: revokeTrust ? undefined : {
					[`${folder.fsPath}/.codex/hooks.json:session_start:0:0`]: { trusted_hash: 'current-project-hash' },
				},
			});
		});
	}

	for (const scenario of ['empty catalog', 'populated catalog without eligible project hooks', 'trust revoked during unsubscribe']) {
		test(`workspace hook trust: late resume discovery with ${scenario}`, async () => {
			const agent = await createAgent(disposables);
			const peer = disposables.add(createTestPeer({ manualHooks: true }));
			connectPeer(agent, peer);
			const session = AgentSession.uri('codex', 'hook-trust-late-resume');
			const chat = URI.parse(buildDefaultChatUri(session));
			const folder = URI.file('/repo/hook-trust-late-resume');
			await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
				workingDirectories: [folder],
				model: { id: COPILOT_TEST_MODEL },
			});
			const entry = agent['_sessions'].get(AgentSession.id(session))!;
			entry.threadId = 'hook-trust-late-resume-thread';
			entry.needsResume = true;
			entry.hasNativeHistory = undefined;
			agent['_sessionIdByThreadId'].set(entry.threadId, entry.sessionId);
			setWorkspaceTrust(agent, [folder]);

			const resuming = agent['_resumeSession'](entry);
			const providerRead = await readNextRequest(peer.outbound);
			peer.push({
				id: providerRead.id,
				result: {
					thread: {
						id: entry.threadId,
						cwd: folder.fsPath,
						modelProvider: 'vscode-proxy',
						historyMode: 'legacy',
						turns: [],
					},
				},
			});
			const ineligibleHooks = scenario === 'populated catalog without eligible project hooks' ? [
				projectHook(folder.fsPath, { key: 'user-hook', source: 'user' }),
				projectHook(folder.fsPath, { key: 'managed-hook', isManaged: true }),
				projectHook('/repo/untrusted-parent'),
			] : [];
			const initialHooks = await readNextRequest(peer.outbound);
			respondToHooksList(peer, initialHooks, folder.fsPath, ineligibleHooks);
			const initialResume = await readNextRequest(peer.outbound);
			peer.push({ id: initialResume.id, result: { thread: { id: entry.threadId, cwd: folder.fsPath }, cwd: folder.fsPath } });
			const refreshedHooks = await readNextRequest(peer.outbound);
			respondToHooksList(peer, refreshedHooks, folder.fsPath, [...ineligibleHooks, projectHook(folder.fsPath)]);
			const unsubscribe = await readNextRequest(peer.outbound);
			const revokeTrust = scenario === 'trust revoked during unsubscribe';
			if (revokeTrust) {
				setWorkspaceTrust(agent, []);
			}
			peer.push({ id: unsubscribe.id, result: {} });
			const trustedResume = await readNextRequest(peer.outbound);
			peer.push({ id: trustedResume.id, result: { thread: { id: entry.threadId, cwd: folder.fsPath }, cwd: folder.fsPath } });
			await resuming;
			const inventory = await readNextRequest(peer.outbound);
			peer.push({ id: inventory.id, result: { data: [], nextCursor: null } });

			assert.deepStrictEqual({
				methods: [providerRead, initialHooks, initialResume, refreshedHooks, unsubscribe, trustedResume].map(request => request.method),
				initialTrust: initialResume.params.config?.['hooks.state'],
				trust: trustedResume.params.config?.['hooks.state'],
			}, {
				methods: ['thread/read', 'hooks/list', 'thread/resume', 'hooks/list', 'thread/unsubscribe', 'thread/resume'],
				initialTrust: undefined,
				trust: revokeTrust ? undefined : { [projectHook(folder.fsPath).key]: { trusted_hash: 'current-project-hash' } },
			});
		});
	}

	test('workspace hook trust: hooks/list failure continues without an overlay', async () => {
		const logService = new RecordingLogService();
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, logService });
		const peer = disposables.add(createTestPeer({ manualHooks: true }));
		connectPeer(agent, peer);
		const session = AgentSession.uri('codex', 'hook-trust-failure');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/hook-trust-failure');
		setWorkspaceTrust(agent, [folder]);

		await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const entry = agent['_sessions'].get(AgentSession.id(session))!;
		const hooks = await readNextRequest(peer.outbound);
		peer.push({ id: hooks.id, error: { code: -32603, message: 'hooks unavailable' } });
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'hook-trust-failure-thread', cwd: folder.fsPath } } });
		await entry.materializePromise;

		assert.deepStrictEqual({
			methods: [hooks.method, start.method],
			hasState: Object.hasOwn(start.params.config ?? {}, 'hooks.state'),
			threadId: entry.threadId,
			hookWarnings: logService.warnings.filter(message => message.includes('hooks/list for session hook trust')),
		}, {
			methods: ['hooks/list', 'thread/start'],
			hasState: false,
			threadId: 'hook-trust-failure-thread',
			hookWarnings: ['[Codex] hooks/list for session hook trust failed: hooks unavailable'],
		});
	});

	for (const trust of [undefined, {}, { enabled: false }, { enabled: true, trustedUris: [false] }, { enabled: true, trustedUris: ['file:///repo/other'] }]) {
		test(`workspace hook trust: missing, invalid or unrelated trust fails closed (${JSON.stringify(trust)})`, async () => {
			const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
			agent['_configurationService'].updateRootConfig({ [AgentHostWorkspaceTrustConfigKey]: trust });
			const peer = disposables.add(createTestPeer({ manualHooks: true }));
			connectPeer(agent, peer);
			const session = AgentSession.uri('codex', 'hook-trust-untrusted');
			const chat = URI.parse(buildDefaultChatUri(session));
			const folder = URI.file('/repo/untrusted');
			await writeWorkspaceMcpServer(agent, folder, 'workspace');
			await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
				workingDirectories: [folder],
				model: { id: COPILOT_TEST_MODEL },
				config: { [AgentHostWorkspaceTrustConfigKey]: { enabled: false, trustedUris: [] } },
			});
			await new Promise(resolve => setImmediate(resolve));
			const prewarmed = peer.outbound.readableLength > 0;
			const sending = agent.chats.sendMessage(chat, 'hello', [folder], undefined, 'turn-1');
			const start = await readNextRequest(peer.outbound);
			peer.push({ id: start.id, result: { thread: { id: 'untrusted-thread', cwd: folder.fsPath } } });
			const turn = await readNextRequest(peer.outbound);
			peer.push({ id: turn.id, result: {} });
			await sending;

			assert.deepStrictEqual({ prewarmed, method: start.method, trust: start.params.config?.['hooks.state'], servers: start.params.config?.['mcp_servers'], turn: turn.method }, {
				prewarmed: false, method: 'thread/start', trust: undefined, servers: undefined, turn: 'turn/start',
			});
		});
	}

	test('workspace hook trust: native discovery covers inherited hooks and updated hashes for all events', async () => {
		const agent = await createAgent(disposables);
		const peer = disposables.add(createTestPeer({ manualHooks: true }));
		const client = disposables.add(new CodexAppServerClient(peer.transport));
		const folder = URI.file('/worktrees/project');
		setWorkspaceTrust(agent, [folder, URI.file('/repo/project')]);
		const listing = agent['_buildSessionHookTrustState'](client, folder.fsPath);
		const request = await readNextRequest(peer.outbound);
		const hook = projectHook('/repo/project', {
			key: '/repo/project/.codex/config.toml:session_end:0:0',
			sourcePath: '/repo/project/.codex/config.toml',
			eventName: 'sessionEnd',
			currentHash: 'updated-hash',
		});
		respondToHooksList(peer, request, folder.fsPath, [hook]);
		assert.deepStrictEqual((await listing).grants, { [hook.key]: { trusted_hash: 'updated-hash' } });
	});

	test('workspace hook trust: disabled Workspace Trust still uses per-hook hashes', async () => {
		const agent = await createAgent(disposables);
		const peer = disposables.add(createTestPeer({ manualHooks: true }));
		const client = disposables.add(new CodexAppServerClient(peer.transport));
		const folder = URI.file('/repo/hooks');
		setWorkspaceTrust(agent, [], false);
		const listing = agent['_buildSessionHookTrustState'](client, folder.fsPath);
		const request = await readNextRequest(peer.outbound);
		const hook = projectHook(folder.fsPath);
		respondToHooksList(peer, request, folder.fsPath, [hook]);
		assert.deepStrictEqual((await listing).grants, { [hook.key]: { trusted_hash: hook.currentHash } });
	});

	test('workspace hook trust: successful discovery surfaces errors and warnings', async () => {
		const logService = new RecordingLogService();
		const agent = await createAgent(disposables, { logService });
		const peer = disposables.add(createTestPeer({ manualHooks: true }));
		const client = disposables.add(new CodexAppServerClient(peer.transport));
		const folder = URI.file('/repo/hooks');
		setWorkspaceTrust(agent, [folder]);
		const listing = agent['_buildSessionHookTrustState'](client, folder.fsPath);
		const request = await readNextRequest(peer.outbound);
		peer.push({
			id: request.id, result: {
				data: [{
					cwd: folder.fsPath,
					hooks: [],
					errors: [{ path: '/repo/hooks/.codex/hooks.json', message: 'invalid JSON' }],
					warnings: ['hook timeout clamped'],
				}]
			}
		});
		assert.deepStrictEqual({ trust: (await listing).grants, warnings: logService.warnings.filter(message => message.includes('hooks/list for session hook trust')) }, {
			trust: {},
			warnings: [
				'[Codex] hooks/list for session hook trust: /repo/hooks/.codex/hooks.json: invalid JSON',
				'[Codex] hooks/list for session hook trust: hook timeout clamped',
			],
		});
	});

	test('workspace hook trust: revocation during discovery prevents a grant', async () => {
		const agent = await createAgent(disposables);
		const peer = disposables.add(createTestPeer({ manualHooks: true }));
		const client = disposables.add(new CodexAppServerClient(peer.transport));
		const folder = URI.file('/repo/hooks');
		setWorkspaceTrust(agent, [folder]);
		const listing = agent['_buildSessionHookTrustState'](client, folder.fsPath);
		const request = await readNextRequest(peer.outbound);
		setWorkspaceTrust(agent, []);
		respondToHooksList(peer, request, folder.fsPath);
		assert.deepStrictEqual((await listing).grants, {});
	});

	for (const change of ['workspace trust', 'working directory']) {
		test(`workspace hook trust: rejects a grant when ${change} changes after discovery`, async () => {
			const agent = await createAgent(disposables);
			const peer = disposables.add(createTestPeer({ manualHooks: true }));
			const client = disposables.add(new CodexAppServerClient(peer.transport));
			const folder = URI.file('/repo/hooks');
			const otherFolder = URI.file('/repo/other');
			setWorkspaceTrust(agent, [folder, otherFolder]);
			const listing = agent['_buildSessionHookTrustState'](client, folder.fsPath);
			const request = await readNextRequest(peer.outbound);
			respondToHooksList(peer, request, folder.fsPath);
			const trust = await listing;
			if (change === 'workspace trust') {
				setWorkspaceTrust(agent, []);
			}
			const config: Record<string, JsonValue> = {};
			assert.throws(() => agent['_applySessionHookTrustState'](config, trust, change === 'working directory' ? otherFolder.fsPath : folder.fsPath), CancellationError);
			assert.deepStrictEqual(config, {});
		});
	}

	test('workspace hook trust: trusting an inherited hook after prewarm refreshes the thread before sending', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore: createTestSessionStore() });
		const peer = disposables.add(createTestPeer({ manualHooks: true }));
		connectPeer(agent, peer);
		const receipts: IAgentMaterializeChatEvent[] = [];
		disposables.add(agent.onDidMaterializeChat(event => receipts.push(event)));
		const session = AgentSession.uri('codex', 'hook-trust-prewarm');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/hooks');
		const sourceFolder = URI.file('/repo/shared-hooks');
		const hook = projectHook(sourceFolder.fsPath);
		setWorkspaceTrust(agent, [folder]);
		const context = hostChatContext(session, chat);
		await createSessionBackedChat(agent, chat, context, { workingDirectories: [folder], model: { id: COPILOT_TEST_MODEL } });
		const initialHooks = await readNextRequest(peer.outbound);
		respondToHooksList(peer, initialHooks, folder.fsPath, [hook]);
		const prewarm = await readNextRequest(peer.outbound);
		peer.push({ id: prewarm.id, result: { thread: { id: 'prewarm-thread', cwd: folder.fsPath } } });
		await agent['_sessions'].get(AgentSession.id(session))!.materializePromise;
		setWorkspaceTrust(agent, [folder, sourceFolder]);
		const sending = agent.chats.sendMessage(chat, 'hello', [folder], undefined, 'turn-1', undefined, undefined, context);
		const hooks = await readNextRequest(peer.outbound);
		respondToHooksList(peer, hooks, folder.fsPath, [hook]);
		const unsubscribe = await readNextRequest(peer.outbound);
		peer.push({ id: unsubscribe.id, result: {} });
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'trusted-thread', cwd: folder.fsPath } } });
		const turn = await readNextRequest(peer.outbound);
		const announcedBacking = receipts.at(-1)?.result?.backingSession?.toString();
		peer.push({ id: turn.id, result: {} });
		await sending;
		assert.deepStrictEqual({
			methods: [initialHooks, prewarm, hooks, unsubscribe, start, turn].map(request => request.method),
			prewarmTrust: prewarm.params.config?.['hooks.state'],
			trust: start.params.config?.['hooks.state'],
			thread: turn.params.threadId,
			announcedBacking,
		}, {
			methods: ['hooks/list', 'thread/start', 'hooks/list', 'thread/unsubscribe', 'thread/start', 'turn/start'],
			prewarmTrust: undefined,
			trust: { [hook.key]: { trusted_hash: 'current-project-hash' } },
			thread: 'trusted-thread',
			announcedBacking: AgentSession.uri('codex', 'trusted-thread').toString(),
		});
	});

	for (const revokeSourceOnly of [false, true]) {
		test(`workspace hook trust: replacement rechecks ${revokeSourceOnly ? 'inherited source' : 'workspace'} trust after unsubscribe`, async () => {
			const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore: createTestSessionStore() });
			const peer = disposables.add(createTestPeer({ manualHooks: true }));
			connectPeer(agent, peer);
			const session = AgentSession.uri('codex', 'hook-trust-replacement-revocation');
			const chat = URI.parse(buildDefaultChatUri(session));
			const folder = URI.file('/repo/hooks');
			const sourceFolder = revokeSourceOnly ? URI.file('/repo/shared-hooks') : folder;
			const hook = projectHook(sourceFolder.fsPath);
			const context = hostChatContext(session, chat);
			setWorkspaceTrust(agent, revokeSourceOnly ? [folder, sourceFolder] : [folder]);
			await createSessionBackedChat(agent, chat, context, { workingDirectories: [folder], model: { id: COPILOT_TEST_MODEL } });
			const initialHooks = await readNextRequest(peer.outbound);
			respondToHooksList(peer, initialHooks, folder.fsPath, []);
			const prewarm = await readNextRequest(peer.outbound);
			peer.push({ id: prewarm.id, result: { thread: { id: 'prewarm-thread', cwd: folder.fsPath } } });
			await agent['_sessions'].get(AgentSession.id(session))!.materializePromise;

			const sending = agent.chats.sendMessage(chat, 'hello', [folder], undefined, 'turn-1', undefined, undefined, context);
			const hooks = await readNextRequest(peer.outbound);
			respondToHooksList(peer, hooks, folder.fsPath, [hook]);
			const unsubscribe = await readNextRequest(peer.outbound);
			setWorkspaceTrust(agent, revokeSourceOnly ? [folder] : []);
			peer.push({ id: unsubscribe.id, result: {} });
			const requests = [initialHooks, prewarm, hooks, unsubscribe];
			if (revokeSourceOnly) {
				const refreshedHooks = await readNextRequest(peer.outbound);
				respondToHooksList(peer, refreshedHooks, folder.fsPath, [hook]);
				requests.push(refreshedHooks);
			}
			const start = await readNextRequest(peer.outbound);
			peer.push({ id: start.id, result: { thread: { id: 'replacement-thread', cwd: folder.fsPath } } });
			const turn = await readNextRequest(peer.outbound);
			peer.push({ id: turn.id, result: {} });
			await sending;

			assert.deepStrictEqual({
				methods: [...requests, start, turn].map(request => request.method),
				trust: start.params.config?.['hooks.state'],
				thread: turn.params.threadId,
			}, {
				methods: ['hooks/list', 'thread/start', 'hooks/list', 'thread/unsubscribe', ...(revokeSourceOnly ? ['hooks/list'] : []), 'thread/start', 'turn/start'],
				trust: undefined,
				thread: 'replacement-thread',
			});
		});
	}

	test('workspace hook trust: a failed replacement cannot retain revoked grants for a retry', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore: createTestSessionStore() });
		const peer = disposables.add(createTestPeer({ manualHooks: true }));
		connectPeer(agent, peer);
		const receipts: IAgentMaterializeChatEvent[] = [];
		disposables.add(agent.onDidMaterializeChat(event => receipts.push(event)));
		const session = AgentSession.uri('codex', 'hook-trust-failed-replacement');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/hooks');
		const context = hostChatContext(session, chat);
		setWorkspaceTrust(agent, [folder]);
		await createSessionBackedChat(agent, chat, context, { workingDirectories: [folder], model: { id: COPILOT_TEST_MODEL } });
		const initialHooks = await readNextRequest(peer.outbound);
		respondToHooksList(peer, initialHooks, folder.fsPath, []);
		const prewarm = await readNextRequest(peer.outbound);
		peer.push({ id: prewarm.id, result: { thread: { id: 'prewarm-thread', cwd: folder.fsPath } } });
		const entry = agent['_sessions'].get(AgentSession.id(session))!;
		await entry.materializePromise;

		const sending = agent.chats.sendMessage(chat, 'hello', [folder], undefined, 'turn-1', undefined, undefined, context);
		const hooks = await readNextRequest(peer.outbound);
		respondToHooksList(peer, hooks, folder.fsPath);
		const unsubscribe = await readNextRequest(peer.outbound);
		peer.push({ id: unsubscribe.id, result: {} });
		const failedStart = await readNextRequest(peer.outbound);
		peer.push({ id: failedStart.id, error: { code: -32603, message: 'replacement failed' } });
		await sending;

		setWorkspaceTrust(agent, []);
		const retrying = agent.chats.sendMessage(chat, 'retry', [folder], undefined, 'turn-2', undefined, undefined, context);
		const retryStart = await readNextRequest(peer.outbound);
		peer.push({ id: retryStart.id, result: { thread: { id: 'retry-thread', cwd: folder.fsPath } } });
		const turn = await readNextRequest(peer.outbound);
		const announcedBacking = receipts.at(-1)?.result?.backingSession?.toString();
		peer.push({ id: turn.id, result: {} });
		await retrying;

		assert.deepStrictEqual({
			methods: [initialHooks, prewarm, hooks, unsubscribe, failedStart, retryStart, turn].map(request => request.method),
			initialTrust: failedStart.params.config?.['hooks.state'],
			retryTrust: retryStart.params.config?.['hooks.state'],
			pendingTrust: entry.pendingHookTrustState,
			thread: turn.params.threadId,
			announcedBacking,
		}, {
			methods: ['hooks/list', 'thread/start', 'hooks/list', 'thread/unsubscribe', 'thread/start', 'thread/start', 'turn/start'],
			initialTrust: { [projectHook(folder.fsPath).key]: { trusted_hash: 'current-project-hash' } },
			retryTrust: undefined,
			pendingTrust: undefined,
			thread: 'retry-thread',
			announcedBacking: AgentSession.uri('codex', 'retry-thread').toString(),
		});
	});

	test('workspace hook trust: failed post-start discovery does not restart the thread', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore: createTestSessionStore() });
		const peer = disposables.add(createTestPeer({ manualHooks: true }));
		connectPeer(agent, peer);
		const session = AgentSession.uri('codex', 'hook-trust-post-start-failure');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/hooks');
		const context = hostChatContext(session, chat);
		setWorkspaceTrust(agent, [folder]);
		await createSessionBackedChat(agent, chat, context, { workingDirectories: [folder], model: { id: COPILOT_TEST_MODEL } });
		const initialHooks = await readNextRequest(peer.outbound);
		respondToHooksList(peer, initialHooks, folder.fsPath, []);
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'original-thread', cwd: folder.fsPath } } });
		await agent['_sessions'].get(AgentSession.id(session))!.materializePromise;

		const sending = agent.chats.sendMessage(chat, 'hello', [folder], undefined, 'turn-1', undefined, undefined, context);
		const refreshedHooks = await readNextRequest(peer.outbound);
		peer.push({ id: refreshedHooks.id, error: { code: -32603, message: 'hooks unavailable' } });
		const turn = await readNextRequest(peer.outbound);
		peer.push({ id: turn.id, result: {} });
		await sending;

		assert.deepStrictEqual({
			methods: [initialHooks, start, refreshedHooks, turn].map(request => request.method),
			thread: turn.params.threadId,
		}, {
			methods: ['hooks/list', 'thread/start', 'hooks/list', 'turn/start'],
			thread: 'original-thread',
		});
	});

	test('fresh: binds the exact target chat during creation, never leaving the runtime unbound', async () => {
		const agent = await createAgent(disposables);
		const sessionUri = AgentSession.uri('codex', 'session-fresh');
		const chat = URI.parse(buildDefaultChatUri(sessionUri));
		const folder = URI.file('/repo/fresh');

		const created = await createSessionBackedChat(agent, chat, hostChatContext(sessionUri, chat), {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});

		assert.deepStrictEqual({
			session: created.session.toString(),
			provisional: created.provisional,
			resolvedWorkingDirectory: created.resolvedWorkingDirectory?.toString(),
			boundSessionId: agent['_sessionIdByChatUri'].get(chat.toString()),
			chatChannel: agent['_sessions'].get('session-fresh')?.chatChannel?.toString(),
		}, {
			session: sessionUri.toString(),
			provisional: true,
			resolvedWorkingDirectory: folder.toString(),
			boundSessionId: 'session-fresh',
			chatChannel: chat.toString(),
		});
	});

	test('legacy default restore recovers and returns the historical session-id backing', async () => {
		const agent = await createAgent(disposables);
		const session = AgentSession.uri('codex', 'legacy-session');
		const chat = URI.parse(buildDefaultChatUri(session));
		await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
			workingDirectories: [URI.file('/repo/legacy')],
			model: { id: COPILOT_TEST_MODEL },
		});
		agent['_sessionIdByChatUri'].delete(chat.toString());
		agent['_sessions'].get('legacy-session')!.chatChannel = undefined;

		const recovered = await agent.recoverLegacyChat(chat, hostChatContext(session, chat));

		assert.deepStrictEqual({
			providerData: recovered?.providerData ? JSON.parse(recovered.providerData) : undefined,
			boundSessionId: agent['_sessionIdByChatUri'].get(chat.toString()),
			chatChannel: agent['_sessions'].get('legacy-session')?.chatChannel?.toString(),
		}, {
			providerData: { sessionId: 'legacy-session' },
			boundSessionId: 'legacy-session',
			chatChannel: chat.toString(),
		});
	});

	test('fresh: a rebind (same session id, new createChat call) binds directly as part of creation', async () => {
		const agent = await createAgent(disposables);
		const sessionUri = AgentSession.uri('codex', 'session-rebind');
		const chat = URI.parse(buildDefaultChatUri(sessionUri));
		const folder = URI.file('/repo/rebind');

		await createSessionBackedChat(agent, chat, hostChatContext(sessionUri, chat), {
			workingDirectories: [folder],
		});

		// Workbench rebind: a second createChat for the same session id,
		// e.g. after a chip-selection change re-mints the request. Model
		// changes here, so the reconnect ("existing") branch runs.
		const rebound = await createSessionBackedChat(agent, chat, hostChatContext(sessionUri, chat), {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});

		assert.deepStrictEqual({
			provisional: rebound.provisional,
			boundSessionId: agent['_sessionIdByChatUri'].get(chat.toString()),
			chatChannel: agent['_sessions'].get('session-rebind')?.chatChannel?.toString(),
		}, {
			provisional: true,
			boundSessionId: 'session-rebind',
			chatChannel: chat.toString(),
		});
	});

	test('concurrent creates for the same chat share the first backing', async () => {
		const agent = await createAgent(disposables);
		const sessionUri = AgentSession.uri('codex', 'session-concurrent-create');
		const chat = URI.parse(buildDefaultChatUri(sessionUri));
		const folder = URI.file('/repo/concurrent-create');
		const catalog = agent['_models'].get();
		agent['_models'].set([], undefined);

		const refreshStarted = new DeferredPromise<void>();
		const releaseRefresh = new DeferredPromise<void>();
		const originalRefreshModels = agent.refreshModels.bind(agent);
		const originalStartChatBacking = agent['_startChatBacking'].bind(agent);
		agent.refreshModels = async () => {
			await refreshStarted.complete(undefined);
			await releaseRefresh.p;
			agent['_models'].set(catalog, undefined);
		};
		agent['_startChatBacking'] = async () => {
			throw new Error('duplicate create tried to mint another backing');
		};

		try {
			const first = agent.chats.createChat(chat, hostChatContext(sessionUri, chat), {
				workingDirectories: [folder],
			});
			const second = agent.chats.createChat(chat, hostChatContext(sessionUri, chat), {
				workingDirectories: [folder],
			});
			await refreshStarted.p;
			await releaseRefresh.complete(undefined);

			const results = await Promise.all([first, second]);
			assert.deepStrictEqual({
				sessionCount: agent['_sessions'].size,
				boundSessionId: agent['_sessionIdByChatUri'].get(chat.toString()),
				providerData: results.map(result => result?.providerData && JSON.parse(result.providerData)),
			}, {
				sessionCount: 1,
				boundSessionId: AgentSession.id(sessionUri),
				providerData: [{ sessionId: AgentSession.id(sessionUri), model: { id: COPILOT_TEST_MODEL } }, { sessionId: AgentSession.id(sessionUri), model: { id: COPILOT_TEST_MODEL } }],
			});
		} finally {
			agent.refreshModels = originalRefreshModels;
			agent['_startChatBacking'] = originalStartChatBacking;
		}
	});

	test('dispose waits for an in-flight create of the same chat', async () => {
		const agent = await createAgent(disposables);
		const sessionUri = AgentSession.uri('codex', 'session-create-dispose-race');
		const chat = URI.parse(buildDefaultChatUri(sessionUri));
		const catalog = agent['_models'].get();
		agent['_models'].set([], undefined);
		const refreshStarted = new DeferredPromise<void>();
		const releaseRefresh = new DeferredPromise<void>();
		const originalRefreshModels = agent.refreshModels.bind(agent);
		agent.refreshModels = async () => {
			await refreshStarted.complete(undefined);
			await releaseRefresh.p;
			agent['_models'].set(catalog, undefined);
		};

		try {
			const create = agent.chats.createChat(chat, hostChatContext(sessionUri, chat), {
				workingDirectories: [URI.file('/repo/create-dispose-race')],
			});
			await refreshStarted.p;
			const dispose = agent.chats.disposeChat(chat, hostChatContext(sessionUri, chat));
			await releaseRefresh.complete(undefined);
			await Promise.all([create, dispose]);

			assert.deepStrictEqual({
				sessionCount: agent['_sessions'].size,
				boundSessionId: agent['_sessionIdByChatUri'].get(chat.toString()),
				trackedScope: agent['_configScopeByChat'].get(chat.toString()),
			}, {
				sessionCount: 0,
				boundSessionId: undefined,
				trackedScope: undefined,
			});
		} finally {
			agent.refreshModels = originalRefreshModels;
		}
	});

	test('rebind moves a chat between configuration scopes without leaking the old scope', async () => {
		const agent = await createAgent(disposables);
		const originalScope = AgentSession.uri('codex', 'scope-original');
		const replacementScope = AgentSession.uri('codex', 'scope-replacement');
		const chat = URI.parse(buildDefaultChatUri(originalScope));
		const folder = URI.file('/repo/rebind-scope');
		const advertised: string[] = [];
		agent.setServerToolHost(createRecordingServerToolHost(advertised));

		await createSessionBackedChat(agent, chat, hostChatContext(originalScope, chat), {
			workingDirectories: [folder],
		});
		await agent.chats.createChat(chat, hostChatContext(replacementScope, chat), {
			workingDirectories: [folder],
		});
		await agent.chats.disposeChat(chat, hostChatContext(replacementScope, chat));

		assert.deepStrictEqual({
			trackedScopes: [...agent['_configScopeChats'].keys()],
			trackedChatScope: agent['_configScopeByChat'].get(chat.toString()),
			advertised,
		}, {
			trackedScopes: [],
			trackedChatScope: undefined,
			advertised: [originalScope.toString(), replacementScope.toString()],
		});
	});

	test('a failed rebind preserves the existing runtime and configuration scope', async () => {
		const agent = await createAgent(disposables);
		const originalScope = AgentSession.uri('codex', 'rebind-failure-original');
		const replacementScope = AgentSession.uri('codex', 'rebind-failure-replacement');
		const chat = URI.parse(buildDefaultChatUri(originalScope));
		const folder = URI.file('/repo/rebind-failure');
		await createSessionBackedChat(agent, chat, hostChatContext(originalScope, chat), {
			workingDirectories: [folder],
		});
		const entry = agent['_sessions'].get(AgentSession.id(originalScope))!;
		// Make the requested model a real provisional change. The test catalog's
		// only model is also the default selected by the initial creation.
		entry.model = undefined;
		const originalSync = agent['_syncClientCustomizations'].bind(agent);
		agent['_syncClientCustomizations'] = async () => { throw new Error('rebind sync failed'); };
		try {
			await assert.rejects(agent.chats.createChat(chat, hostChatContext(replacementScope, chat), {
				workingDirectories: [folder],
				model: { id: COPILOT_TEST_MODEL },
				activeClient: { clientId: 'rebind-client', tools: [], customizations: [] },
			}), /rebind sync failed/);
		} finally {
			agent['_syncClientCustomizations'] = originalSync;
		}

		assert.deepStrictEqual({
			model: entry.model,
			trackedScope: agent['_configScopeByChat'].get(chat.toString()),
			boundSession: agent['_sessionIdByChatUri'].get(chat.toString()),
			hasFailedHandle: agent['_activeClientHandles'].has(`${chat.toString()}\u0000rebind-client`),
		}, {
			model: undefined,
			trackedScope: originalScope.toString(),
			boundSession: AgentSession.id(originalScope),
			hasFailedHandle: false,
		});
	});

	test('importConversation: explicitly rejects instead of silently creating an empty fresh session', async () => {
		const agent = await createAgent(disposables);
		const sessionUri = AgentSession.uri('codex', 'session-import');
		const chat = URI.parse(buildDefaultChatUri(sessionUri));

		await assert.rejects(
			createSessionBackedChat(agent, chat, hostChatContext(sessionUri, chat), {
				workingDirectories: [URI.file('/repo/import')],
				importConversation: { turns: [] },
			}),
			/does not support importing/,
		);

		assert.deepStrictEqual({
			hasSession: agent['_sessions'].has('session-import'),
			hasBinding: agent['_sessionIdByChatUri'].has(chat.toString()),
			// The config-scope ref this call registered before rejecting must
			// be rolled back too, or a retried create piles a second ref onto
			// a scope that already thinks this chat is live.
			hasConfigScopeRef: agent['_configScopeChats'].has(sessionUri.toString()),
			hasConfigScopeBinding: agent['_configScopeByChat'].has(chat.toString()),
		}, {
			hasSession: false,
			hasBinding: false,
			hasConfigScopeRef: false,
			hasConfigScopeBinding: false,
		});
	});

	test('createChat is transactional: a failure at any seam after the config-scope ref is registered rolls back cleanly, so a retried create starts from scratch', async () => {
		// No connection needed: every failure below is reached before (or without ever
		// requiring) `thread/start`, and prewarm bails out immediately since the default
		// SDK-resolvable stub is `false`.
		const agent = await createAgent(disposables);

		// --- model seam: an explicit but unsupported model rejects before any runtime is registered ---
		{
			const sessionUri = AgentSession.uri('codex', 'session-fail-model');
			const chat = URI.parse(buildDefaultChatUri(sessionUri));
			const context = hostChatContext(sessionUri, chat);
			await assert.rejects(
				createSessionBackedChat(agent, chat, context, {
					workingDirectories: [URI.file('/repo/fail-model')],
					model: { id: 'not-a-real-model' },
				}),
				/not available/,
			);
			assert.deepStrictEqual({
				hasSession: agent['_sessions'].has('session-fail-model'),
				hasBinding: agent['_sessionIdByChatUri'].has(chat.toString()),
				hasConfigScopeRef: agent['_configScopeChats'].has(sessionUri.toString()),
			}, { hasSession: false, hasBinding: false, hasConfigScopeRef: false });

			// A retried create for the exact same chat must succeed cleanly,
			// proving the failed attempt left no half-registered state behind.
			const retried = await createSessionBackedChat(agent, chat, context, {
				workingDirectories: [URI.file('/repo/fail-model')],
			});
			assert.strictEqual(retried.provisional, true);
			assert.strictEqual(agent['_sessionIdByChatUri'].get(chat.toString()), 'session-fail-model');
		}

		// --- fork seam: an unresolvable fork source rejects before any runtime is registered ---
		{
			const sessionUri = AgentSession.uri('codex', 'session-fail-fork');
			const chat = URI.parse(buildDefaultChatUri(sessionUri));
			const context = hostChatContext(sessionUri, chat);
			await assert.rejects(
				createSessionBackedChat(agent, chat, context, {
					fork: { source: URI.parse('codex:/never-created-chat'), turnId: 'turn-1', turnIndex: 0 },
				}),
				/backing thread could not be resolved/,
			);
			assert.deepStrictEqual({
				hasSession: agent['_sessions'].has('session-fail-fork'),
				hasBinding: agent['_sessionIdByChatUri'].has(chat.toString()),
				hasConfigScopeRef: agent['_configScopeChats'].has(sessionUri.toString()),
			}, { hasSession: false, hasBinding: false, hasConfigScopeRef: false });
		}

		// --- eager-active-client seam: a runtime is registered, then the eager client seed fails ---
		{
			const sessionUri = AgentSession.uri('codex', 'session-fail-client');
			const chat = URI.parse(buildDefaultChatUri(sessionUri));
			const context = hostChatContext(sessionUri, chat);
			const originalSync = agent['_syncClientCustomizations'].bind(agent);
			agent['_syncClientCustomizations'] = async () => { throw new Error('client sync boom'); };
			try {
				await assert.rejects(
					createSessionBackedChat(agent, chat, context, {
						workingDirectories: [URI.file('/repo/fail-client')],
						activeClient: { clientId: 'client-fail', tools: [], customizations: [] },
					}),
					/client sync boom/,
				);
			} finally {
				agent['_syncClientCustomizations'] = originalSync;
			}
			assert.deepStrictEqual({
				hasSession: agent['_sessions'].has('session-fail-client'),
				hasBinding: agent['_sessionIdByChatUri'].has(chat.toString()),
				hasConfigScopeRef: agent['_configScopeChats'].has(sessionUri.toString()),
				hasActiveClientHandle: agent['_activeClientHandles'].has(`${chat.toString()}\u0000client-fail`),
			}, { hasSession: false, hasBinding: false, hasConfigScopeRef: false, hasActiveClientHandle: false });
		}

		// --- advertise seam: a runtime is registered, then the host's server-tool advertise throws ---
		{
			agent.setServerToolHost(createThrowingAdvertiseServerToolHost('advertise boom'));
			try {
				const sessionUri = AgentSession.uri('codex', 'session-fail-advertise');
				const chat = URI.parse(buildDefaultChatUri(sessionUri));
				const context = hostChatContext(sessionUri, chat);
				await assert.rejects(
					createSessionBackedChat(agent, chat, context, {
						workingDirectories: [URI.file('/repo/fail-advertise')],
					}),
					/advertise boom/,
				);
				assert.deepStrictEqual({
					hasSession: agent['_sessions'].has('session-fail-advertise'),
					hasBinding: agent['_sessionIdByChatUri'].has(chat.toString()),
					hasConfigScopeRef: agent['_configScopeChats'].has(sessionUri.toString()),
				}, { hasSession: false, hasBinding: false, hasConfigScopeRef: false });
			} finally {
				agent.setServerToolHost(createRecordingServerToolHost([]));
			}
		}
	});

	test('failed eager chat creation archives the thread it minted before releasing it', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const sessionUri = AgentSession.uri('codex', 'session-failed-eager-backing');
		const sessionChat = URI.parse(buildDefaultChatUri(sessionUri));
		const peerChat = URI.parse(buildChatUri(sessionUri, 'failed-eager'));
		const folder = URI.file('/repo/failed-eager-backing');
		await createSessionBackedChat(agent, sessionChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: sessionChat }, {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const sessionStart = await readNextRequest(peer.outbound);
		peer.push({ id: sessionStart.id, result: { thread: { id: 'owning-thread', cwd: folder.fsPath } } });
		await agent['_sessions'].get('session-failed-eager-backing')!.materializePromise;

		const originalSync = agent['_syncClientCustomizations'].bind(agent);
		agent['_syncClientCustomizations'] = async () => { throw new Error('eager client sync failed'); };
		try {
			const creating = agent.chats.createChat(peerChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: peerChat }, {
				workingDirectories: [folder],
				model: { id: COPILOT_TEST_MODEL },
				activeClient: { clientId: 'client-failed-eager', tools: [], customizations: [] },
			});
			const peerStart = await readNextRequest(peer.outbound);
			peer.push({ id: peerStart.id, result: { thread: { id: 'orphaned-thread', cwd: folder.fsPath } } });

			const firstCleanup = await readNextRequest(peer.outbound);
			peer.push({ id: firstCleanup.id, result: {} });
			let secondCleanup: ITestWireRequest | undefined;
			if (firstCleanup.method === 'thread/archive') {
				secondCleanup = await readNextRequest(peer.outbound);
				peer.push({ id: secondCleanup.id, result: {} });
			}
			await assert.rejects(creating, /eager client sync failed/);

			assert.deepStrictEqual({
				start: { method: peerStart.method, cwd: peerStart.params.cwd },
				firstCleanup: { method: firstCleanup.method, threadId: firstCleanup.params.threadId },
				secondCleanup: secondCleanup && { method: secondCleanup.method, threadId: secondCleanup.params.threadId },
				hasRuntime: agent['_sessions'].has('orphaned-thread'),
				hasBinding: agent['_sessionIdByChatUri'].has(peerChat.toString()),
			}, {
				start: { method: 'thread/start', cwd: folder.fsPath },
				firstCleanup: { method: 'thread/archive', threadId: 'orphaned-thread' },
				secondCleanup: { method: 'thread/unsubscribe', threadId: 'orphaned-thread' },
				hasRuntime: false,
				hasBinding: false,
			});
		} finally {
			agent['_syncClientCustomizations'] = originalSync;
		}
	});

	test('failed eager chat creation archives its minted thread after the app-server connection is replaced', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const sessionUri = AgentSession.uri('codex', 'session-failed-eager-reconnect');
		const sessionChat = URI.parse(buildDefaultChatUri(sessionUri));
		const peerChat = URI.parse(buildChatUri(sessionUri, 'failed-eager-reconnect'));
		const folder = URI.file('/repo/failed-eager-reconnect');
		await createSessionBackedChat(agent, sessionChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: sessionChat }, {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const sessionStart = await readNextRequest(peer.outbound);
		peer.push({ id: sessionStart.id, result: { thread: { id: 'owning-reconnect-thread', cwd: folder.fsPath } } });
		await agent['_sessions'].get('session-failed-eager-reconnect')!.materializePromise;

		const replacementRequests: Array<{ readonly method: string; readonly threadId?: string }> = [];
		const replacement = {
			kind: 'ready',
			client: {
				request: async (method: string, params: { readonly threadId?: string }) => {
					replacementRequests.push({ method, threadId: params.threadId });
					return {};
				},
			},
			proxyHandle: { dispose() { } },
			child: { kill: () => true },
		};
		const originalEnsureConnection = agent['_ensureConnection'].bind(agent);
		const originalSync = agent['_syncClientCustomizations'].bind(agent);
		agent['_ensureConnection'] = async () => {
			if (agent['_connection'].kind === 'idle') {
				agent['_connection'] = replacement as never;
				return replacement as never;
			}
			return originalEnsureConnection();
		};
		agent['_syncClientCustomizations'] = async () => {
			const lost = agent['_connection'];
			assert.strictEqual(lost.kind, 'ready');
			agent['_handleConnectionLost'](lost as never, agent['_connectionGeneration']);
			throw new Error('eager client sync failed after disconnect');
		};
		try {
			const creating = agent.chats.createChat(peerChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: peerChat }, {
				workingDirectories: [folder],
				model: { id: COPILOT_TEST_MODEL },
				activeClient: { clientId: 'client-failed-eager-reconnect', tools: [], customizations: [] },
			});
			const peerStart = await readNextRequest(peer.outbound);
			peer.push({ id: peerStart.id, result: { thread: { id: 'orphaned-reconnect-thread', cwd: folder.fsPath } } });

			await assert.rejects(creating, /eager client sync failed after disconnect/);

			assert.deepStrictEqual({
				replacementRequests,
				hasRuntime: agent['_sessions'].has('orphaned-reconnect-thread'),
				hasBinding: agent['_sessionIdByChatUri'].has(peerChat.toString()),
			}, {
				replacementRequests: [
					{ method: 'thread/archive', threadId: 'orphaned-reconnect-thread' },
					{ method: 'thread/unsubscribe', threadId: 'orphaned-reconnect-thread' },
				],
				hasRuntime: false,
				hasBinding: false,
			});
		} finally {
			agent['_ensureConnection'] = originalEnsureConnection;
			agent['_syncClientCustomizations'] = originalSync;
		}
	});

	test('fork: preserves the exact source thread and binds the forked session directly to the target chat', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const sourceSessionUri = AgentSession.uri('codex', 'session-source');
		const sourceChat = URI.parse(buildDefaultChatUri(sourceSessionUri));
		const folder = URI.file('/repo/source');
		await createSessionBackedChat(agent, sourceChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sourceSessionUri), resource: sourceChat }, {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const sourceEntry = agent['_sessions'].get('session-source')!;
		const start = await readNextRequest(peer.outbound);
		assert.strictEqual(start.params.serviceTier, null);
		peer.push({ id: start.id, result: { thread: { id: 'source-thread', cwd: folder.fsPath } } });
		await sourceEntry.materializePromise;

		const forkSessionUri = AgentSession.uri('codex', 'session-fork-target');
		const forkChat = URI.parse(buildDefaultChatUri(forkSessionUri));
		const forking = createSessionBackedChat(agent, forkChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(forkSessionUri), resource: forkChat }, {
			fork: { source: sourceChat, turnId: 'turn-1', turnIndex: 0 },
		});

		const read = await readNextRequest(peer.outbound);
		assert.strictEqual(read.method, 'thread/read');
		assert.strictEqual(read.params.threadId, 'source-thread');
		assert.strictEqual(read.params.includeTurns, false);
		peer.push({
			id: read.id,
			result: { thread: { id: 'source-thread', cwd: folder.fsPath, historyMode: 'legacy', turns: [] } },
		});
		const historyRead = await readNextRequest(peer.outbound);
		assert.strictEqual(historyRead.params.includeTurns, true);
		peer.push({
			id: historyRead.id,
			result: { thread: { id: 'source-thread', cwd: folder.fsPath, historyMode: 'legacy', turns: [{ id: 'turn-1' }] } },
		});

		const fork = await readNextRequest(peer.outbound);
		assert.strictEqual(fork.method, 'thread/fork');
		assert.strictEqual(fork.params.threadId, 'source-thread');
		assert.strictEqual(fork.params.serviceTier, null);
		peer.push({
			id: fork.id,
			result: { thread: { id: 'forked-thread', cwd: folder.fsPath }, cwd: folder.fsPath },
		});

		const forked = await forking;
		const newThreadId = 'forked-thread';
		const forkInventory = await readNextRequest(peer.outbound);
		assert.strictEqual(forkInventory.method, 'mcpServerStatus/list');
		assert.strictEqual(forkInventory.params.threadId, newThreadId);
		peer.push({ id: forkInventory.id, result: { data: [], nextCursor: null } });

		assert.deepStrictEqual({
			provisional: forked.provisional,
			// The fork stands the owning session's runtime up, so it adopts
			// that session's identity and reports the forked thread as the
			// exact backing — the host keeps addressing the session by the
			// URI it minted.
			session: forked.session.toString(),
			backingSession: forked.backingSession?.toString(),
			// The exact-chat binding must already be in place by the time the
			// caller observes the result — creation is the only binding seam.
			boundSessionId: agent['_sessionIdByChatUri'].get(forkChat.toString()),
			threadId: agent['_sessions'].get('session-fork-target')?.threadId,
			chatChannel: agent['_sessions'].get('session-fork-target')?.chatChannel?.toString(),
		}, {
			provisional: undefined,
			session: forkSessionUri.toString(),
			backingSession: AgentSession.uri('codex', newThreadId).toString(),
			boundSessionId: 'session-fork-target',
			threadId: newThreadId,
			chatChannel: forkChat.toString(),
		});

		// Exact chat binding is directly usable: sending on the forked chat
		// resolves through the binding creation recorded.
		const sending = agent.chats.sendMessage(forkChat, 'hello', undefined, undefined, 'turn-2');
		const unsubscribe = await readNextRequest(peer.outbound);
		assert.strictEqual(unsubscribe.method, 'thread/unsubscribe');
		assert.strictEqual(unsubscribe.params.threadId, newThreadId);
		peer.push({ id: unsubscribe.id, result: {} });
		const resume = await readNextRequest(peer.outbound);
		assert.strictEqual(resume.method, 'thread/resume');
		assert.strictEqual(resume.params.threadId, newThreadId);
		assert.strictEqual(resume.params.serviceTier, null);
		peer.push({ id: resume.id, result: { thread: { id: newThreadId, cwd: folder.fsPath }, cwd: folder.fsPath } });
		const resumeInventory = await readNextRequest(peer.outbound);
		assert.strictEqual(resumeInventory.method, 'mcpServerStatus/list');
		assert.strictEqual(resumeInventory.params.threadId, newThreadId);
		peer.push({ id: resumeInventory.id, result: { data: [], nextCursor: null } });
		const turn = await readNextRequest(peer.outbound);
		peer.push({ id: turn.id, result: {} });
		await sending;
	});

	test('fork: bounds paginated history in the fork request', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const sourceSession = AgentSession.uri('codex', 'paginated-fork-source');
		const sourceChat = URI.parse(buildDefaultChatUri(sourceSession));
		const folder = URI.file('/repo/paginated-fork');
		await createSessionBackedChat(agent, sourceChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sourceSession), resource: sourceChat }, {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const sourceStart = await readNextRequest(peer.outbound);
		peer.push({ id: sourceStart.id, result: { thread: { id: 'paginated-source-thread', cwd: folder.fsPath } } });
		await agent['_sessions'].get('paginated-fork-source')!.materializePromise;

		const forkSession = AgentSession.uri('codex', 'paginated-fork-target');
		const forkChat = URI.parse(buildDefaultChatUri(forkSession));
		const forking = createSessionBackedChat(agent, forkChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(forkSession), resource: forkChat }, {
			fork: { source: sourceChat, turnId: 'source-turn-1', turnIndex: 0 },
		});
		const read = await readNextRequest(peer.outbound);
		peer.push({
			id: read.id,
			result: { thread: { id: 'paginated-source-thread', cwd: folder.fsPath, historyMode: 'paginated', turns: [] } },
		});
		const turns = await readNextRequest(peer.outbound);
		peer.push({
			id: turns.id,
			result: { data: [{ id: 'source-turn-1' }, { id: 'source-turn-2' }], nextCursor: null },
		});

		const fork = await readNextRequest(peer.outbound);
		assert.deepStrictEqual({
			method: fork.method,
			threadId: fork.params.threadId,
			lastTurnId: fork.params.lastTurnId,
		}, {
			method: 'thread/fork',
			threadId: 'paginated-source-thread',
			lastTurnId: 'source-turn-1',
		});
		peer.push({ id: fork.id, result: { thread: { id: 'paginated-forked-thread', cwd: folder.fsPath }, cwd: folder.fsPath } });
		await forking;

		const inventory = await readNextRequest(peer.outbound);
		assert.strictEqual(inventory.method, 'mcpServerStatus/list');
		peer.push({ id: inventory.id, result: { data: [], nextCursor: null } });
	});

	test('fork resumes a source from a replacement app-server before reading or forking it', async () => {
		const agent = await createAgent(disposables);
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const sourceSession = AgentSession.uri('codex', 'resume-before-fork-source');
		const sourceChat = URI.parse(buildDefaultChatUri(sourceSession));
		const targetSession = AgentSession.uri('codex', 'resume-before-fork-target');
		const targetChat = URI.parse(buildDefaultChatUri(targetSession));
		const folder = URI.file('/repo/resume-before-fork');
		await createSessionBackedChat(agent, sourceChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sourceSession), resource: sourceChat }, {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const sourceEntry = agent['_sessions'].get(AgentSession.id(sourceSession))!;
		sourceEntry.threadId = 'resume-before-fork-thread';
		sourceEntry.needsResume = true;
		agent['_sessionIdByThreadId'].set(sourceEntry.threadId, sourceEntry.sessionId);

		const forking = createSessionBackedChat(agent, targetChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(targetSession), resource: targetChat }, {
			fork: { source: sourceChat, turnId: 'source-turn', turnIndex: 0 },
		});
		const resume = await readNextRequest(peer.outbound);
		peer.push({ id: resume.id, result: { thread: { id: sourceEntry.threadId, cwd: folder.fsPath }, cwd: folder.fsPath } });
		const resumeInventory = await readNextRequest(peer.outbound);
		peer.push({ id: resumeInventory.id, result: { data: [], nextCursor: null } });
		const read = await readNextRequest(peer.outbound);
		peer.push({ id: read.id, result: { thread: { id: sourceEntry.threadId, cwd: folder.fsPath, historyMode: 'legacy', turns: [] } } });
		const historyRead = await readNextRequest(peer.outbound);
		peer.push({ id: historyRead.id, result: { thread: { id: sourceEntry.threadId, cwd: folder.fsPath, historyMode: 'legacy', turns: [{ id: 'source-turn' }] } } });
		const fork = await readNextRequest(peer.outbound);
		peer.push({ id: fork.id, result: { thread: { id: 'resumed-fork-thread', cwd: folder.fsPath }, cwd: folder.fsPath } });
		await forking;
		const forkInventory = await readNextRequest(peer.outbound);
		peer.push({ id: forkInventory.id, result: { data: [], nextCursor: null } });

		assert.deepStrictEqual([
			{ method: resume.method, threadId: resume.params.threadId },
			{ method: resumeInventory.method, threadId: resumeInventory.params.threadId },
			{ method: read.method, threadId: read.params.threadId },
			{ method: historyRead.method, threadId: historyRead.params.threadId },
			{ method: fork.method, threadId: fork.params.threadId },
		], [
			{ method: 'thread/resume', threadId: 'resume-before-fork-thread' },
			{ method: 'mcpServerStatus/list', threadId: 'resume-before-fork-thread' },
			{ method: 'thread/read', threadId: 'resume-before-fork-thread' },
			{ method: 'thread/read', threadId: 'resume-before-fork-thread' },
			{ method: 'thread/fork', threadId: 'resume-before-fork-thread' },
		]);
	});

	test('fork resumes again when the app-server is replaced after the source read', async () => {
		const agent = await createAgent(disposables);
		const firstPeer = disposables.add(createTestPeer());
		const secondPeer = disposables.add(createTestPeer());
		connectPeer(agent, firstPeer);

		const sourceSession = AgentSession.uri('codex', 'replace-after-read-source');
		const sourceChat = URI.parse(buildDefaultChatUri(sourceSession));
		const targetSession = AgentSession.uri('codex', 'replace-after-read-target');
		const targetChat = URI.parse(buildDefaultChatUri(targetSession));
		const folder = URI.file('/repo/replace-after-read');
		await createSessionBackedChat(agent, sourceChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sourceSession), resource: sourceChat }, {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const sourceEntry = agent['_sessions'].get(AgentSession.id(sourceSession))!;
		sourceEntry.threadId = 'replace-after-read-thread';
		sourceEntry.needsResume = false;
		agent['_sessionIdByThreadId'].set(sourceEntry.threadId, sourceEntry.sessionId);

		const forking = createSessionBackedChat(agent, targetChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(targetSession), resource: targetChat }, {
			fork: { source: sourceChat, turnId: 'source-turn', turnIndex: 0 },
		});
		const read = await readNextRequest(firstPeer.outbound);
		assert.strictEqual(read.method, 'thread/read');
		firstPeer.push({ id: read.id, result: { thread: { id: sourceEntry.threadId, cwd: folder.fsPath, historyMode: 'legacy', turns: [] } } });
		const historyRead = await readNextRequest(firstPeer.outbound);
		assert.strictEqual(historyRead.method, 'thread/read');
		firstPeer.push({ id: historyRead.id, result: { thread: { id: sourceEntry.threadId, cwd: folder.fsPath, historyMode: 'legacy', turns: [{ id: 'source-turn' }] } } });

		// Replace the process in the response-to-next-request gap. The fork must
		// not be sent to the new process until its source thread is resumed there.
		const lostConnection = agent['_connection'];
		assert.strictEqual(lostConnection.kind, 'ready');
		agent['_handleConnectionLost'](lostConnection as never, agent['_connectionGeneration']);
		connectPeer(agent, secondPeer);

		const retriedRead = await readNextRequest(secondPeer.outbound);
		assert.strictEqual(retriedRead.method, 'thread/read');
		secondPeer.push({ id: retriedRead.id, result: { thread: { id: sourceEntry.threadId, cwd: folder.fsPath, historyMode: 'legacy', turns: [] } } });
		const retriedHistoryRead = await readNextRequest(secondPeer.outbound);
		assert.strictEqual(retriedHistoryRead.method, 'thread/read');
		secondPeer.push({ id: retriedHistoryRead.id, result: { thread: { id: sourceEntry.threadId, cwd: folder.fsPath, historyMode: 'legacy', turns: [{ id: 'source-turn' }] } } });
		const resume = await readNextRequest(secondPeer.outbound);
		assert.strictEqual(resume.method, 'thread/resume');
		secondPeer.push({ id: resume.id, result: { thread: { id: sourceEntry.threadId, cwd: folder.fsPath }, cwd: folder.fsPath } });
		const resumeInventory = await readNextRequest(secondPeer.outbound);
		secondPeer.push({ id: resumeInventory.id, result: { data: [], nextCursor: null } });
		const fork = await readNextRequest(secondPeer.outbound);
		secondPeer.push({ id: fork.id, result: { thread: { id: 'replace-after-read-fork', cwd: folder.fsPath }, cwd: folder.fsPath } });
		await forking;
		const forkInventory = await readNextRequest(secondPeer.outbound);
		secondPeer.push({ id: forkInventory.id, result: { data: [], nextCursor: null } });

		assert.deepStrictEqual([
			{ method: read.method, threadId: read.params.threadId },
			{ method: historyRead.method, threadId: historyRead.params.threadId },
			{ method: retriedRead.method, threadId: retriedRead.params.threadId },
			{ method: retriedHistoryRead.method, threadId: retriedHistoryRead.params.threadId },
			{ method: resume.method, threadId: resume.params.threadId },
			{ method: fork.method, threadId: fork.params.threadId },
		], [
			{ method: 'thread/read', threadId: 'replace-after-read-thread' },
			{ method: 'thread/read', threadId: 'replace-after-read-thread' },
			{ method: 'thread/read', threadId: 'replace-after-read-thread' },
			{ method: 'thread/read', threadId: 'replace-after-read-thread' },
			{ method: 'thread/resume', threadId: 'replace-after-read-thread' },
			{ method: 'thread/fork', threadId: 'replace-after-read-thread' },
		]);
	});

	test('an additional chat mints a backing thread of its own, and re-creating it never mints a second', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const sessionUri = AgentSession.uri('codex', 'session-additional');
		const sessionChat = URI.parse(buildDefaultChatUri(sessionUri));
		const additionalChat = URI.parse(buildChatUri(sessionUri, 'additional'));
		const folder = URI.file('/repo/additional');
		await createSessionBackedChat(agent, sessionChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: sessionChat }, {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const sessionStart = await readNextRequest(peer.outbound);
		peer.push({ id: sessionStart.id, result: { thread: { id: 'session-thread', cwd: folder.fsPath } } });
		await agent['_sessions'].get('session-additional')!.materializePromise;

		const creating = agent.chats.createChat(additionalChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: additionalChat }, {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
			config: {},
		});
		const start = await readNextRequest(peer.outbound);
		const connection = agent['_connection'];
		assert.strictEqual(connection.kind, 'ready');
		if (connection.kind !== 'ready') {
			throw new Error('Expected ready Codex connection');
		}
		agent['_handleMcpStartupStatus'](connection.client, 'additional-thread', 'early-mcp', 'starting', null);
		assert.strictEqual(agent['_pendingMcpStartupStatuses'].has('additional-thread'), true);
		peer.push({ id: start.id, result: { thread: { id: 'additional-thread', cwd: folder.fsPath } } });
		const created = await creating;
		const earlyMcpState = agent['_mcpInventory'].forThread('additional-thread').get('early-mcp')?.state.kind;

		// A repeated create for the same chat must hand the exact same
		// backing back; a second thread/start here would orphan the first.
		const recreated = await agent.chats.createChat(additionalChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: additionalChat }, {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		agent['_mcpInventory'].setState('session-thread', 'default-mcp', { kind: McpServerStatus.Ready });
		agent['_mcpInventory'].setState('additional-thread', 'peer-mcp', { kind: McpServerStatus.Ready });
		agent['_fetchSkillHookContainers'] = async () => [];
		const peerCustomizations = await agent.getChatCustomizations(additionalChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: additionalChat });

		assert.deepStrictEqual({
			started: { method: start.method, cwd: start.params.cwd },
			// The owning session's identity is already taken, so this chat is
			// identified by the thread it minted and reported as an internal
			// backing rather than as a session of its own.
			backingSession: created?.backingSession?.toString(),
			backingId: created?.providerData ? JSON.parse(created.providerData).sessionId : undefined,
			recreatedBackingId: recreated?.providerData ? JSON.parse(recreated.providerData).sessionId : undefined,
			recreatedBackingSession: recreated?.backingSession?.toString(),
			boundSessionId: agent['_sessionIdByChatUri'].get(additionalChat.toString()),
			sessionRuntimeUntouched: agent['_sessions'].get('session-additional')?.threadId,
			earlyMcpState,
			peerMcp: peerCustomizations.filter(customization => customization.type === CustomizationType.McpServer).map(customization => customization.name),
		}, {
			started: { method: 'thread/start', cwd: folder.fsPath },
			backingSession: AgentSession.uri('codex', 'additional-thread').toString(),
			backingId: 'additional-thread',
			recreatedBackingId: 'additional-thread',
			recreatedBackingSession: AgentSession.uri('codex', 'additional-thread').toString(),
			boundSessionId: 'additional-thread',
			sessionRuntimeUntouched: 'session-thread',
			earlyMcpState: McpServerStatus.Starting,
			peerMcp: ['early-mcp', 'peer-mcp'],
		});
	});

	test('forking an additional chat goes through createChat({ fork }) like every other creation', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const sessionUri = AgentSession.uri('codex', 'session-fork-chat');
		const sessionChat = URI.parse(buildDefaultChatUri(sessionUri));
		const forkChat = URI.parse(buildChatUri(sessionUri, 'forked'));
		const folder = URI.file('/repo/fork-chat');
		await createSessionBackedChat(agent, sessionChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: sessionChat }, {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const sessionStart = await readNextRequest(peer.outbound);
		peer.push({ id: sessionStart.id, result: { thread: { id: 'fork-chat-source', cwd: folder.fsPath } } });
		await agent['_sessions'].get('session-fork-chat')!.materializePromise;

		// There is no separate fork entry point: a fork is a create whose
		// options name the source chat to branch from.
		const forking = agent.chats.createChat(forkChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: forkChat }, {
			model: { id: COPILOT_TEST_MODEL },
			workingDirectories: [folder],
			fork: { source: sessionChat, turnId: 'turn-1' },
		});
		const read = await readNextRequest(peer.outbound);
		peer.push({
			id: read.id,
			result: { thread: { id: 'fork-chat-source', cwd: folder.fsPath, historyMode: 'legacy', turns: [] } },
		});
		const historyRead = await readNextRequest(peer.outbound);
		peer.push({
			id: historyRead.id,
			result: { thread: { id: 'fork-chat-source', cwd: folder.fsPath, historyMode: 'legacy', turns: [{ id: 'turn-1' }] } },
		});
		const fork = await readNextRequest(peer.outbound);
		peer.push({ id: fork.id, result: { thread: { id: 'fork-chat-thread', cwd: folder.fsPath }, cwd: folder.fsPath } });
		const forked = await forking;

		assert.deepStrictEqual({
			forkRequest: { method: fork.method, threadId: fork.params.threadId },
			backingSession: forked?.backingSession?.toString(),
			backingId: forked?.providerData ? JSON.parse(forked.providerData).sessionId : undefined,
			boundSessionId: agent['_sessionIdByChatUri'].get(forkChat.toString()),
			chatChannel: agent['_sessions'].get('fork-chat-thread')?.chatChannel?.toString(),
		}, {
			forkRequest: { method: 'thread/fork', threadId: 'fork-chat-source' },
			backingSession: AgentSession.uri('codex', 'fork-chat-thread').toString(),
			backingId: 'fork-chat-thread',
			boundSessionId: 'fork-chat-thread',
			chatChannel: forkChat.toString(),
		});
	});

	test('importConversation is rejected for every chat, not only a session\u2019s first', async () => {
		const agent = await createAgent(disposables);
		const sessionUri = AgentSession.uri('codex', 'session-import-additional');
		const sessionChat = URI.parse(buildDefaultChatUri(sessionUri));
		const additionalChat = URI.parse(buildChatUri(sessionUri, 'import'));
		const folder = URI.file('/repo/import-additional');
		await createSessionBackedChat(agent, sessionChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: sessionChat }, {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});

		await assert.rejects(
			agent.chats.createChat(additionalChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: additionalChat }, {
				workingDirectories: [folder],
				model: { id: COPILOT_TEST_MODEL },
				importConversation: { turns: [] },
			}),
			/does not support importing/,
		);

		assert.deepStrictEqual({
			hasBinding: agent['_sessionIdByChatUri'].has(additionalChat.toString()),
			runtimes: [...agent['_sessions'].keys()],
		}, {
			hasBinding: false,
			runtimes: ['session-import-additional'],
		});
	});

	test('fresh: prewarm and the exact chat binding cooperate so a first send never needs a separate bind', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const sessionUri = AgentSession.uri('codex', 'session-prewarm');
		const chat = URI.parse(buildDefaultChatUri(sessionUri));
		const folder = URI.file('/repo/prewarm');
		const created = await createSessionBackedChat(agent, chat, hostChatContext(sessionUri, chat), {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		assert.strictEqual(created.provisional, true);
		// The binding lands as part of creation, not as a follow-up: check it
		// before the prewarmed thread/start round trip below even completes.
		assert.strictEqual(agent['_sessionIdByChatUri'].get(chat.toString()), 'session-prewarm');

		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'prewarmed-thread', cwd: folder.fsPath } } });
		const entry = agent['_sessions'].get('session-prewarm')!;
		await entry.materializePromise;

		const dispatchedProviders: string[] = [];
		const sending = agent.chats.sendMessage(chat, 'hello', [folder], undefined, 'turn-1', undefined, {
			sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri),
			resource: chat,
			hostInstructions: ['Rename with exact casing'],
			reportCodexModelProvider: provider => dispatchedProviders.push(provider),
		});
		const turn = await readNextRequest(peer.outbound);
		assert.strictEqual(turn.method, 'turn/start');
		assert.deepStrictEqual(dispatchedProviders, ['copilot']);
		assert.strictEqual(turn.params.threadId, 'prewarmed-thread');
		assert.deepStrictEqual(turn.params.input, [{ type: 'text', text: 'hello', text_elements: [] }]);
		assert.deepStrictEqual(turn.params.additionalContext?.['vscode.agentHost'], { kind: 'application', value: 'Rename with exact casing' });
		assert.ok(turn.params.additionalContext?.['vscode.clientSkills']?.value.includes('No client skills are currently available.'));
		peer.push({ id: turn.id, result: {} });
		await sending;
	});

	test('prewarmed draft stays provisional while its launch config changes before first send', async () => {
		const sessionStore = createTestSessionStore();
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore });
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const sessionUri = AgentSession.uri('codex', 'session-prewarm-restart');
		const chat = URI.parse(buildDefaultChatUri(sessionUri));
		const folder = URI.file('/repo/prewarm-restart');
		const context = hostChatContext(sessionUri, chat);
		const materialized: string[] = [];
		disposables.add(agent.onDidMaterializeChat(e => materialized.push(e.chat.toString())));

		await createSessionBackedChat(agent, chat, context, {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const prewarmStart = await readNextRequest(peer.outbound);
		peer.push({ id: prewarmStart.id, result: { thread: { id: 'prewarmed-thread', cwd: folder.fsPath } } });
		await new Promise(resolve => setImmediate(resolve));

		const activeClient = agent.getOrCreateActiveClient(chat, context, { clientId: 'client-1' });
		activeClient.tools = [{ name: 'client_tool', description: 'client tool', inputSchema: { type: 'object' } }];
		const changingAgent = agent.chats.changeAgent(chat, undefined, context);
		const unsubscribe = await readNextRequest(peer.outbound);
		peer.push({ id: unsubscribe.id, result: {} });
		const restartedThread = await readNextRequest(peer.outbound);
		peer.push({ id: restartedThread.id, result: { thread: { id: 'restarted-thread', cwd: folder.fsPath } } });
		await changingAgent;
		await new Promise(resolve => setImmediate(resolve));
		const beforeSend = [...materialized];
		const persistedBeforeSend = await agent['_metadataStore'].read(sessionUri);

		const sending = agent.chats.sendMessage(chat, 'hello', [folder], undefined, 'turn-1', undefined, undefined, context);
		const turn = await readNextRequest(peer.outbound);
		peer.push({ id: turn.id, result: {} });
		await sending;
		await new Promise(resolve => setImmediate(resolve));
		const persistedAfterSend = await agent['_metadataStore'].read(sessionUri);

		assert.deepStrictEqual({
			beforeSend,
			afterSend: materialized,
			persistedThreadBeforeSend: persistedBeforeSend.threadId,
			persistedThreadAfterSend: persistedAfterSend.threadId,
			restartedDynamicTools: restartedThread.params.dynamicTools?.map(tool => tool.name),
			requests: [prewarmStart, unsubscribe, restartedThread, turn].map(request => ({
				method: request.method,
				threadId: request.params.threadId,
			})),
		}, {
			beforeSend: [],
			afterSend: [chat.toString()],
			persistedThreadBeforeSend: undefined,
			persistedThreadAfterSend: 'restarted-thread',
			restartedDynamicTools: ['client_tool'],
			requests: [
				{ method: 'thread/start', threadId: undefined },
				{ method: 'thread/unsubscribe', threadId: 'prewarmed-thread' },
				{ method: 'thread/start', threadId: undefined },
				{ method: 'turn/start', threadId: 'restarted-thread' },
			],
		});
	});

	suite('subagent usage model attribution', () => {
		const CHILD_MODEL = 'gpt-child/with spaces?';

		async function notify(peer: ITestPeer, message: object): Promise<void> {
			peer.push(message);
			await new Promise(resolve => setImmediate(resolve));
		}

		for (const scenario of [
			{ name: 'an explicit child model', slug: 'proxy-explicit', itemModel: CHILD_MODEL, expectedModel: toCodexModelSelectionId('vscode-proxy', CHILD_MODEL), parentModel: COPILOT_TEST_MODEL, materializedModelProvider: undefined },
			{ name: 'a missing child model', slug: 'proxy-inherit', itemModel: null, expectedModel: COPILOT_TEST_MODEL, parentModel: COPILOT_TEST_MODEL, materializedModelProvider: undefined },
			{ name: 'a native OpenAI child model', slug: 'openai-explicit', itemModel: CHILD_MODEL, expectedModel: toCodexModelSelectionId('openai', CHILD_MODEL), parentModel: toCodexModelSelectionId('openai', 'gpt-parent'), materializedModelProvider: 'openai' },
		] as const) {
			test(`attributes subagent usage to ${scenario.name} without changing the parent`, async () => {
				const agent = await createAgent(disposables);
				const peer = disposables.add(createTestPeer());
				connectPeer(agent, peer);
				const session = AgentSession.uri('codex', `subagent-usage-${scenario.slug}`);
				const chat = URI.parse(buildDefaultChatUri(session));
				await createSessionBackedChat(agent, chat, hostChatContext(session, chat), { model: { id: COPILOT_TEST_MODEL } });
				const parent = agent['_sessions'].get(AgentSession.id(session))!;
				const parentThreadId = 'subagent-usage-parent-thread';
				const childThreadId = 'subagent-usage-child-thread';
				const spawnItemId = 'subagent-usage-spawn-item';
				parent.threadId = parentThreadId;
				parent.model = { id: scenario.parentModel };
				parent.materializedModelProvider = scenario.materializedModelProvider;
				parent.currentTurnId = 'subagent-usage-parent-turn';
				agent['_sessionIdByThreadId'].set(parentThreadId, parent.sessionId);

				const connection = agent['_connection'];
				assert.ok(connection.kind === 'ready');
				peer.disposables.add(connection.client.onNotification('item/started', params => agent['_dispatchByThread'](params.threadId, s => agent['_handleItemStarted'](s, params))));
				peer.disposables.add(connection.client.onNotification('item/completed', params => agent['_dispatchItemCompleted'](params)));
				peer.disposables.add(connection.client.onNotification('thread/tokenUsage/updated', params => agent['_dispatchTokenUsageUpdated'](params)));

				const signals: AgentSignal[] = [];
				disposables.add(agent.onDidChatProgress(signal => signals.push(signal)));
				const spawnItem = {
					type: 'collabAgentToolCall',
					id: spawnItemId,
					tool: 'spawnAgent',
					status: 'inProgress',
					senderThreadId: parentThreadId,
					receiverThreadIds: [childThreadId],
					prompt: 'Inspect the child path',
					model: scenario.itemModel,
					reasoningEffort: null,
					agentsStates: {},
				};
				await notify(peer, { method: 'item/started', params: { item: spawnItem, threadId: parentThreadId, turnId: 'parent-app-turn', startedAtMs: 0 } });
				await notify(peer, { method: 'item/completed', params: { item: { ...spawnItem, status: 'completed' }, threadId: parentThreadId, turnId: 'parent-app-turn', completedAtMs: 1 } });
				const tokenCounts = { inputTokens: 10, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 5, reasoningOutputTokens: 0, totalTokens: 15 };
				await notify(peer, {
					method: 'thread/tokenUsage/updated',
					params: {
						threadId: childThreadId,
						turnId: 'child-app-turn',
						tokenUsage: { last: tokenCounts, total: tokenCounts, modelContextWindow: 200000 },
					},
				});

				const started = signals.find(signal => signal.kind === 'subagent_started');
				assert.ok(started);
				const usage = signals.find(signal => signal.kind === 'action' && signal.action.type === ActionType.ChatUsage);
				assert.ok(usage?.kind === 'action' && usage.action.type === ActionType.ChatUsage);
				const usageMeta = readUsageInfoMeta(usage.action.usage);
				assert.deepStrictEqual({
					parentModel: parent.model?.id,
					parentToolCallId: usage.parentToolCallId,
					model: usage.action.usage.model,
					turnModels: usageMeta.turnTokenTotals?.map(total => total.model),
					directTurnModels: usageMeta.directTurnTokenTotals?.map(total => total.model),
				}, {
					parentModel: scenario.parentModel,
					parentToolCallId: started.toolCallId,
					model: scenario.expectedModel,
					turnModels: [scenario.expectedModel],
					directTurnModels: [scenario.expectedModel],
				});
			});
		}
	});
});

suite('CodexAgent workspace conversion', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	async function createWorkspaceHarness(id = 'workspace-less', existing?: { readonly agent: CodexAgent; readonly peer: ITestPeer }) {
		const sessionStore = createTestSessionStore();
		const agent = existing?.agent ?? await createAgent(disposables, { sessionStore });
		const peer = existing?.peer ?? disposables.add(createTestPeer());
		if (!existing) {
			connectPeer(agent, peer);
			agent['_refreshMcpInventory'] = async () => { };
			const definitions = sessionServerToolDefinitions.filter(tool => tool.name === SessionServerToolName.SetWorkspace);
			agent.setServerToolHost({
				...createRecordingServerToolHost([]),
				definitions,
				toolNames: definitions.map(tool => tool.name),
				getDefinitionsForSession: () => definitions,
			});
			const connection = agent['_connection'];
			assert.ok(connection.kind === 'ready');
			peer.disposables.add(connection.client.onNotification('turn/started', params => agent['_dispatchByThread'](params.threadId, session => agent['_handleTurnStartedNotification'](session, params))));
			peer.disposables.add(connection.client.onNotification('turn/completed', params => agent['_dispatchTurnCompleted'](params)));
		}
		const session = AgentSession.uri('codex', id);
		const chat = URI.parse(buildDefaultChatUri(session));
		const scratch = URI.file(`/scratch/${id}`);
		const folder = URI.file(`/workspace/${id}`);
		const threadId = `live-${id}`;
		await agent['_fileService'].createFolder(scratch);
		await agent['_fileService'].createFolder(folder);
		await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
			workingDirectories: [scratch], model: { id: COPILOT_TEST_MODEL },
		});
		const sending = agent.chats.sendMessage(chat, 'Add a welcome paragraph to the README', [scratch], undefined, 'host-turn-1', undefined, undefined, session);
		const start = await readNextRequest(peer.outbound);
		assert.ok(start.params.dynamicTools?.some(tool => tool.name === SessionServerToolName.SetWorkspace));
		peer.push({ id: start.id, result: { thread: { id: threadId, cwd: scratch.fsPath } } });
		const turn = await readNextRequest(peer.outbound);
		peer.push({ id: turn.id, result: {} });
		await sending;
		const appTurn = { id: 'app-turn-1', items: [], itemsView: 'full', status: 'completed', error: null, startedAt: 1, completedAt: 2, durationMs: 1000 };
		peer.push({ method: 'turn/started', params: { threadId, turn: { ...appTurn, status: 'inProgress' } } });
		peer.push({ method: 'turn/completed', params: { threadId, turn: appTurn } });
		const entry = agent['_sessions'].get(id)!;
		await agent['_metadataStore'].write(session, { threadId, cwd: scratch });
		const notifyDirectory = (directory = folder, notificationThreadId = threadId) => peer.push({
			method: 'thread/settings/updated',
			params: { threadId: notificationThreadId, threadSettings: { cwd: directory.fsPath } },
		});
		return { agent, peer, session, chat, scratch, folder, threadId, entry, notifyDirectory, sessionStore };
	}

	async function addIsolationPeer(harness: Awaited<ReturnType<typeof createWorkspaceHarness>>, id: string) {
		const { agent, peer, session, scratch } = harness;
		const chat = URI.parse(buildChatUri(session, id));
		const creating = agent.chats.createChat(chat, session, { workingDirectories: [scratch], model: { id: COPILOT_TEST_MODEL } });
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id, cwd: scratch.fsPath } } });
		const result = await creating;
		const entry = agent['_sessions'].get(id)!;
		entry.firstTurnSent = true;
		entry.codexTurnIdByHostTurnId.set(`host-${id}`, `app-${id}`);
		return { chat, entry, result };
	}

	function confirmIsolationUpdate(harness: Awaited<ReturnType<typeof createWorkspaceHarness>>, request: ITestWireRequest) {
		harness.peer.push({ id: request.id, result: {} });
		harness.notifyDirectory(URI.file(request.params.cwd!), request.params.threadId);
	}

	test('chat isolation changes only the addressed thread even when a sibling is active', async () => {
		const harness = await createWorkspaceHarness();
		const { agent, peer, session, folder, scratch, entry } = harness;
		const target = await addIsolationPeer(harness, 'isolating-peer');
		entry.currentTurnId = 'busy-main';
		const history = [...target.entry.codexTurnIdByHostTurnId];
		const changing = agent.setChatWorkingDirectory(target.chat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(session), resource: target.chat }, folder);
		const request = await readNextRequest(peer.outbound);
		confirmIsolationUpdate(harness, request);
		await changing;
		assert.deepStrictEqual({
			request: request.params,
			roots: [entry.workingDirectory?.fsPath, target.entry.workingDirectory?.fsPath],
			history: [...target.entry.codexTurnIdByHostTurnId],
			persisted: await Promise.all([entry, target.entry].map(async runtime => (await agent['_metadataStore'].read(runtime.sessionUri)).cwd?.fsPath)),
		}, {
			request: { threadId: target.entry.threadId, cwd: folder.fsPath },
			roots: [scratch.fsPath, folder.fsPath], history, persisted: [scratch.fsPath, folder.fsPath],
		});
	});

	test('chat isolation keeps the other folders the host passes after the new working directory', async () => {
		const harness = await createWorkspaceHarness();
		const { agent, peer, session, folder } = harness;
		const target = await addIsolationPeer(harness, 'multi-folder-peer');
		const other = URI.file(`${folder.fsPath}-other`);
		// A chat of several folders, as the host offers moving its main folder
		target.entry.workingDirectories = [target.entry.workingDirectory!, other];
		const context = { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(session), resource: target.chat };
		// Without keeping its other folders, a multi-root chat still cannot move
		const withoutOthers = await agent.setChatWorkingDirectory(target.chat, context, folder).then(() => 'moved', error => String(error).includes('multi-root') ? 'rejected' : String(error));
		// Nor can a session-wide move of a multi-root configuration
		const sessionWide = await agent.setWorkingDirectory(target.chat, context, folder).then(() => 'moved', error => String(error).includes('multi-root') ? 'rejected' : String(error));
		const changing = agent.setChatWorkingDirectory(target.chat, context, folder, { additionalDirectories: [other] });
		const request = await readNextRequest(peer.outbound);
		confirmIsolationUpdate(harness, request);
		await changing;
		assert.deepStrictEqual({
			withoutOthers,
			sessionWide,
			live: target.entry.workingDirectories?.map(directory => directory.fsPath),
			persisted: (await agent['_metadataStore'].read(target.entry.sessionUri)).workingDirectories?.map(directory => directory.fsPath),
		}, {
			withoutOthers: 'rejected',
			sessionWide: 'rejected',
			live: [folder.fsPath, other.fsPath],
			persisted: [folder.fsPath, other.fsPath],
		});
	});

	for (const disconnect of [false, true]) {
		test(`chat isolation signals quarantine for ${disconnect ? 'disconnection' : 'timeout'} after an update request`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const harness = await createWorkspaceHarness();
			const { agent, peer, session, chat, folder } = harness;
			const changing = agent.setChatWorkingDirectory(chat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(session), resource: session }, folder);
			const rejected = assert.rejects(changing, error => error instanceof AgentWorkingDirectoryChangedError && error.workingDirectory.toString() === folder.toString());
			const request = await readNextRequest(peer.outbound);
			peer.push({ id: request.id, result: {} });
			if (disconnect) {
				const connection = agent['_connection'];
				assert.ok(connection.kind === 'ready');
				agent['_handleConnectionLost'](connection, agent['_connectionGeneration']);
			}
			await rejected;
		}));
	}

	test('chat isolation rethrows a definitive Codex rejection instead of signaling quarantine', async () => {
		const harness = await createWorkspaceHarness();
		const { agent, peer, session, chat, folder, scratch, entry } = harness;
		const changing = agent.setChatWorkingDirectory(chat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(session), resource: session }, folder);
		const rejected = assert.rejects(changing, error => !(error instanceof AgentWorkingDirectoryChangedError) && /update rejected/.test(String(error)));
		const request = await readNextRequest(peer.outbound);
		peer.push({ id: request.id, error: { code: -32602, message: 'update rejected' } });
		await rejected;
		assert.strictEqual(entry.workingDirectory?.fsPath, scratch.fsPath);
	});

	test('chat isolation signals quarantine when the Codex process exits before answering the update', async () => {
		const harness = await createWorkspaceHarness();
		const { agent, peer, session, chat, folder } = harness;
		const changing = agent.setChatWorkingDirectory(chat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(session), resource: session }, folder);
		const rejected = assert.rejects(changing, error => error instanceof AgentWorkingDirectoryChangedError && error.workingDirectory.toString() === folder.toString());
		await readNextRequest(peer.outbound);
		peer.exit();
		await rejected;
	});

	test('chat isolation signals quarantine when durable metadata cannot be committed', async () => {
		const harness = await createWorkspaceHarness();
		const { agent, peer, session, folder, scratch, entry } = harness;
		const target = await addIsolationPeer(harness, 'failing-metadata-peer');
		harness.sessionStore.databaseFor(target.entry.sessionUri).setMetadata = async () => { throw new Error('metadata unavailable'); };
		const changing = agent.setChatWorkingDirectory(target.chat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(session), resource: target.chat }, folder);
		const rejected = assert.rejects(changing, error => error instanceof AgentWorkingDirectoryChangedError && error.workingDirectory.toString() === folder.toString());
		confirmIsolationUpdate(harness, await readNextRequest(peer.outbound));
		await rejected;
		assert.deepStrictEqual({
			main: entry.workingDirectory?.fsPath,
			peer: target.entry.workingDirectory?.fsPath,
			mainMetadata: (await agent['_metadataStore'].read(session)).cwd?.fsPath,
		}, { main: scratch.fsPath, peer: folder.fsPath, mainMetadata: scratch.fsPath });
	});

	test('native worker root routing cannot execute a topLevelChatOnly server tool', async () => {
		const { agent, entry } = await createWorkspaceHarness();
		let calls = 0;
		const definition: IAgentServerToolDefinition = { name: 'top_level_only', topLevelChatOnly: true, inputSchema: { type: 'object' } };
		agent.setServerToolHost({
			...createRecordingServerToolHost([]),
			definitions: [definition],
			toolNames: [definition.name],
			getDefinitionsForSession: () => [definition],
			executeTool: () => { calls++; return ''; },
		});
		agent['_sessionIdByThreadId'].set('native-child', entry.sessionId);
		const response = await agent['_handleDynamicToolCallRpc']({ threadId: 'native-child', turnId: 'child-turn', callId: 'child-call', tool: definition.name, namespace: null, arguments: {} });
		assert.deepStrictEqual({ calls, success: response.result?.success }, { calls: 0, success: false });
	});

	for (const notificationFirst of [false, true]) {
		test(`preserves the thread and history when settings arrive ${notificationFirst ? 'before' : 'after'} acknowledgement`, async () => {
			const { agent, peer, session, chat, scratch, folder, threadId, entry, notifyDirectory } = await createWorkspaceHarness();
			const materializations: IAgentMaterializeChatEvent[] = [];
			disposables.add(agent.onDidMaterializeChat(event => materializations.push(event)));
			const changing = agent.setWorkingDirectory(chat, session, folder);
			const request = await readNextRequest(peer.outbound);
			assert.deepStrictEqual({ method: request.method, params: request.params }, {
				method: 'thread/settings/update', params: { threadId, cwd: folder.fsPath },
			});
			if (notificationFirst) {
				notifyDirectory();
			} else {
				peer.push({ id: request.id, result: {} });
				notifyDirectory(folder, 'another-thread');
				notifyDirectory(scratch);
				await new Promise(resolve => setImmediate(resolve));
				assert.deepStrictEqual({
					cwd: entry.workingDirectory?.fsPath,
					persistedCwd: (await agent['_metadataStore'].read(session)).cwd?.fsPath,
					pending: agent['_workingDirectoryMutations'].has(entry),
				}, { cwd: scratch.fsPath, persistedCwd: scratch.fsPath, pending: true });
				notifyDirectory();
			}
			await changing;
			if (notificationFirst) {
				peer.push({ id: request.id, result: {} });
			}
			assert.deepStrictEqual({
				threadId: entry.threadId,
				binding: agent['_sessionIdByChatUri'].get(chat.toString()),
				workingDirectories: entry.workingDirectories?.map(directory => directory.fsPath),
				persistedCwd: (await agent['_metadataStore'].read(session)).cwd?.fsPath,
				history: [...entry.codexTurnIdByHostTurnId],
				pending: agent['_workingDirectoryMutations'].has(entry),
				materializations,
			}, {
				threadId, binding: 'workspace-less', workingDirectories: [folder.fsPath], persistedCwd: folder.fsPath,
				history: [['host-turn-1', 'app-turn-1']], pending: false, materializations: [],
			});
			const sending = agent.chats.sendMessage(chat, 'Continue the original request', [folder], undefined, 'host-turn-2', undefined, undefined, session);
			const unsubscribe = await readNextRequest(peer.outbound);
			peer.push({ id: unsubscribe.id, result: {} });
			const resume = await readNextRequest(peer.outbound);
			peer.push({ id: resume.id, result: { thread: { id: threadId, cwd: folder.fsPath } } });
			const nextTurn = await readNextRequest(peer.outbound);
			peer.push({ id: nextTurn.id, result: {} });
			await sending;
			assert.deepStrictEqual({
				unsubscribe: unsubscribe.method,
				resume: {
					method: resume.method, threadId: resume.params.threadId, cwd: resume.params.cwd,
					model: resume.params.model, modelProvider: resume.params.modelProvider,
					userInputEnabled: resume.params.config?.['features.default_mode_request_user_input'],
				},
				turn: { method: nextTurn.method, threadId: nextTurn.params.threadId },
			}, {
				unsubscribe: 'thread/unsubscribe',
				resume: {
					method: 'thread/resume', threadId, cwd: folder.fsPath,
					model: 'gpt-test', modelProvider: 'vscode-proxy', userInputEnabled: true,
				},
				turn: { method: 'turn/start', threadId },
			});
		});
	}

	for (const notificationError of [false, true]) {
		test(`preserves the old root after ${notificationError ? 'an asynchronous settings error' : 'a rejected request'}`, async () => {
			const { agent, peer, session, chat, folder, scratch, entry, threadId } = await createWorkspaceHarness();
			const changing = agent.setWorkingDirectory(chat, session, folder);
			const rejected = assert.rejects(changing, /settings rejected/);
			const request = await readNextRequest(peer.outbound);
			if (notificationError) {
				peer.push({ id: request.id, result: {} });
				peer.push({ method: 'error', params: { threadId, turnId: 'settings-operation', willRetry: false, error: { message: 'settings rejected' } } });
			} else {
				peer.push({ id: request.id, error: { code: -32602, message: 'settings rejected' } });
			}
			await rejected;
			assert.deepStrictEqual({
				cwd: entry.workingDirectory?.fsPath,
				persistedCwd: (await agent['_metadataStore'].read(session)).cwd?.fsPath,
				pending: agent['_workingDirectoryMutations'].has(entry),
				needsResume: entry.needsResume,
			}, { cwd: scratch.fsPath, persistedCwd: scratch.fsPath, pending: false, needsResume: true });
		});
	}

	test('does not request an update for the unchanged directory', async () => {
		const { agent, peer, session, chat, scratch } = await createWorkspaceHarness();
		const requests: string[] = [];
		peer.outbound.on('data', data => requests.push(String(data)));
		await agent.setWorkingDirectory(chat, session, scratch);
		assert.deepStrictEqual(requests, []);
	});

	test('rejects invalid targets and contexts without sending a settings update', async () => {
		const { agent, peer, session, chat, folder, scratch, entry } = await createWorkspaceHarness();
		const file = URI.joinPath(folder, 'not-a-directory');
		await agent['_fileService'].writeFile(file, VSBuffer.fromString('file'));
		const requests: string[] = [];
		peer.outbound.on('data', data => requests.push(String(data)));
		for (const target of [URI.parse('vscode-remote://host/workspace'), URI.parse('file:relative'), folder.with({ query: 'query' }), folder.with({ fragment: 'fragment' }), URI.file('/missing'), file]) {
			await assert.rejects(agent.setWorkingDirectory(chat, session, target));
		}
		assert.deepStrictEqual({ requests, cwd: entry.workingDirectory?.fsPath, pending: agent['_workingDirectoryMutations'].has(entry) }, {
			requests: [], cwd: scratch.fsPath, pending: false,
		});
	});

	test('rejects provisional, active, resuming, multi-root, and shared runtimes', async () => {
		const { agent, session, chat, folder, scratch, entry } = await createWorkspaceHarness();
		entry.firstTurnSent = false;
		await assert.rejects(agent.setWorkingDirectory(chat, session, folder), /not bound to a live Codex thread/);
		entry.firstTurnSent = true;
		entry.currentTurnId = 'active-turn';
		await assert.rejects(agent.setWorkingDirectory(chat, session, folder), /is active/);
		entry.currentTurnId = undefined;
		entry.currentAppTurnId = 'active-app-turn';
		await assert.rejects(agent.setWorkingDirectory(chat, session, folder), /is active/);
		entry.currentAppTurnId = undefined;
		entry.resumePromise = Promise.resolve();
		await assert.rejects(agent.setWorkingDirectory(chat, session, folder), /is active/);
		entry.resumePromise = undefined;
		entry.materializePromise = Promise.resolve();
		await assert.rejects(agent.setWorkingDirectory(chat, session, folder), /is active/);
		entry.materializePromise = undefined;
		entry.workingDirectories = [scratch, folder];
		await assert.rejects(agent.setWorkingDirectory(chat, session, folder), /multi-root or shared/);
		entry.workingDirectories = [scratch];
		agent['_trackConfigScopeChat'](session, URI.parse(buildChatUri(session, 'peer')));
		await assert.rejects(agent.setWorkingDirectory(chat, session, folder), /multi-root or shared/);
	});

	test('a chat whose owner changes to the session makes its workspace shared', async () => {
		const { agent, session, chat, folder } = await createWorkspaceHarness();
		const elsewhere = AgentSession.uri('codex', 'moved-from');
		const movedChat = URI.parse(buildChatUri(elsewhere, 'moved'));
		const owner = disposables.add(new TestChatOwnerRef(elsewhere));
		await agent.materializeChat(movedChat, createTestAgentChatContext(owner, movedChat), JSON.stringify({ sessionId: 'moved-runtime', model: { id: COPILOT_TEST_MODEL } }));
		owner.set(session);

		await assert.rejects(agent.setWorkingDirectory(chat, session, folder), /multi-root or shared/);
	});

	test('blocks concurrent workspace changes on the same runtime', async () => {
		const { agent, peer, session, chat, folder, entry, notifyDirectory } = await createWorkspaceHarness();
		const changing = agent.setWorkingDirectory(chat, session, folder);
		const request = await readNextRequest(peer.outbound);
		await assert.rejects(agent.setWorkingDirectory(chat, session, folder), /another working-directory change is active/);
		peer.push({ id: request.id, result: {} });
		notifyDirectory();
		await changing;
		assert.strictEqual(agent['_workingDirectoryMutations'].has(entry), false);
	});

	test('routes concurrent workspace updates to their exact threads', async () => {
		const first = await createWorkspaceHarness('first');
		const second = await createWorkspaceHarness('second', first);
		const firstChange = first.agent.setWorkingDirectory(first.chat, first.session, first.folder);
		const firstRequest = await readNextRequest(first.peer.outbound);
		const secondChange = second.agent.setWorkingDirectory(second.chat, second.session, second.folder);
		const secondRequest = await readNextRequest(second.peer.outbound);
		first.peer.push({ id: firstRequest.id, result: {} });
		second.peer.push({ id: secondRequest.id, result: {} });
		second.notifyDirectory();
		await secondChange;
		assert.strictEqual(first.entry.workingDirectory?.fsPath, first.scratch.fsPath);
		first.notifyDirectory();
		await firstChange;
		assert.deepStrictEqual([first.entry.workingDirectory?.fsPath, second.entry.workingDirectory?.fsPath], [first.folder.fsPath, second.folder.fsPath]);
	});

	test('cancels on disconnect and resumes with the last confirmed cwd', async () => {
		const { agent, peer, session, chat, scratch, folder, entry, threadId } = await createWorkspaceHarness();
		const changing = agent.setWorkingDirectory(chat, session, folder);
		const rejected = assert.rejects(changing, /Canceled/);
		const request = await readNextRequest(peer.outbound);
		peer.push({ id: request.id, result: {} });
		const connection = agent['_connection'];
		assert.ok(connection.kind === 'ready');
		agent['_handleConnectionLost'](connection, agent['_connectionGeneration']);
		await rejected;
		const replacement = disposables.add(createTestPeer());
		connectPeer(agent, replacement);
		const resuming = agent['_ensureThreadConnection'](entry);
		const unsubscribe = await readNextRequest(replacement.outbound);
		replacement.push({ id: unsubscribe.id, result: {} });
		const resume = await readNextRequest(replacement.outbound);
		replacement.push({ id: resume.id, result: { thread: { id: threadId, cwd: scratch.fsPath } } });
		await resuming;
		assert.deepStrictEqual({ method: resume.method, threadId: resume.params.threadId, cwd: resume.params.cwd, providerCwd: entry.workingDirectory?.fsPath }, {
			method: 'thread/resume', threadId, cwd: scratch.fsPath, providerCwd: scratch.fsPath,
		});
	});

	for (const operation of ['disposeChat', 'releaseChat'] as const) {
		test(`${operation} cancels an acknowledged update without changing its cwd`, async () => {
			const { agent, peer, session, chat, scratch, folder, entry, notifyDirectory } = await createWorkspaceHarness();
			const changing = agent.setWorkingDirectory(chat, session, folder);
			const rejected = assert.rejects(changing, /Canceled/);
			const request = await readNextRequest(peer.outbound);
			peer.push({ id: request.id, result: {} });
			const disposing = agent.chats[operation](chat, session);
			const unsubscribe = await readNextRequest(peer.outbound);
			notifyDirectory();
			peer.push({ id: unsubscribe.id, result: {} });
			await Promise.all([disposing, rejected]);
			assert.deepStrictEqual({ cwd: entry.workingDirectory?.fsPath, pending: agent['_workingDirectoryMutations'].has(entry) }, { cwd: scratch.fsPath, pending: false });
		});
	}

	test('does not commit after disposal removes the chat binding', async () => {
		const { agent, peer, session, chat, scratch, folder, entry, notifyDirectory } = await createWorkspaceHarness();
		const scopeReleased = new DeferredPromise<void>();
		agent['_reclaimManagedWorkingDirectoryIfNotLive'] = () => scopeReleased.p;
		const changing = agent.setWorkingDirectory(chat, session, folder);
		const rejected = assert.rejects(changing, /Canceled/);
		const request = await readNextRequest(peer.outbound);
		peer.push({ id: request.id, result: {} });
		const disposing = agent.chats.disposeChat(chat, session);
		notifyDirectory();
		try {
			await rejected;
			assert.deepStrictEqual({
				binding: agent['_sessionIdByChatUri'].get(chat.toString()),
				disposed: !!entry.disposed,
				cwd: entry.workingDirectory?.fsPath,
				persistedCwd: (await agent['_metadataStore'].read(session)).cwd?.fsPath,
			}, { binding: undefined, disposed: false, cwd: scratch.fsPath, persistedCwd: scratch.fsPath });
		} finally {
			scopeReleased.complete();
			const unsubscribe = await readNextRequest(peer.outbound);
			peer.push({ id: unsubscribe.id, result: {} });
			await disposing;
		}
	});

	test('bounds a queued update that never publishes applied settings', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { agent, peer, session, chat, scratch, folder, entry } = await createWorkspaceHarness();
		const changing = agent.setWorkingDirectory(chat, session, folder);
		const rejected = assert.rejects(changing, /Timed out waiting for Codex/);
		const request = await readNextRequest(peer.outbound);
		peer.push({ id: request.id, result: {} });
		await rejected;
		assert.deepStrictEqual({ cwd: entry.workingDirectory?.fsPath, pending: agent['_workingDirectoryMutations'].has(entry), needsResume: entry.needsResume }, {
			cwd: scratch.fsPath, pending: false, needsResume: true,
		});
	}));

	for (const refreshFailure of [false, true]) {
		test(`reports the applied cwd after ${refreshFailure ? 'a refresh failure' : 'Codex applies a different directory'}`, async () => {
			const { agent, peer, session, chat, folder, entry, notifyDirectory } = await createWorkspaceHarness();
			const actualFolder = refreshFailure ? folder : URI.file('/actual/workspace');
			if (refreshFailure) {
				agent['_refreshSessionMcpDiscovery'] = async () => { throw new Error('refresh failed'); };
			}
			const changing = agent.setWorkingDirectory(chat, session, folder);
			const rejected = assert.rejects(changing, error => error instanceof AgentWorkingDirectoryChangedError && error.workingDirectory.toString() === actualFolder.toString());
			const request = await readNextRequest(peer.outbound);
			peer.push({ id: request.id, result: {} });
			notifyDirectory(actualFolder);
			await rejected;
			assert.deepStrictEqual({ cwd: entry.workingDirectory?.fsPath, persistedCwd: (await agent['_metadataStore'].read(session)).cwd?.fsPath }, {
				cwd: actualFolder.fsPath, persistedCwd: actualFolder.fsPath,
			});
		});
	}
});

suite('CodexAgent exact chat routing', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function sessionChatWithPeerShape(session: URI): URI {
		return URI.parse(buildChatUri(session, 'not-the-default-id'));
	}

	/** The context the host passes for its session's own chat: stored in the session's database, whatever the chat URI looks like. */
	function sessionBackedContext(session: URI): IAgentChatContext {
		return { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(session), resource: session };
	}

	test('routes the exact chat without retaining a session or peer classification', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const advertised: string[] = [];
		agent.setServerToolHost(createRecordingServerToolHost(advertised));
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const sessionUri = AgentSession.uri('codex', 'session-intent');
		const chat = sessionChatWithPeerShape(sessionUri);
		const folder = URI.file('/repo/intent');
		const materialized: string[] = [];
		disposables.add(agent.onDidMaterializeChat(e => materialized.push(e.chat.toString())));

		await createSessionBackedChat(agent, chat, sessionBackedContext(sessionUri), {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
			activeClient: { clientId: 'client-1', tools: [{ name: 'client_tool', description: 'client tool', inputSchema: { type: 'object' } }] },
		});
		const entry = agent['_sessions'].get('session-intent')!;
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'intent-thread', cwd: folder.fsPath } } });
		await entry.materializePromise;

		const sending = agent.chats.sendMessage(chat, 'hello', [folder], undefined, 'turn-1', undefined, undefined, sessionBackedContext(sessionUri));
		const turn = await readNextRequest(peer.outbound);
		peer.push({ id: turn.id, result: {} });
		await sending;

		assert.deepStrictEqual({
			advertised,
			materialized,
			// The eager active client is seeded over the exact chat the call
			// binds, so its tools land on this runtime without any
			// default-chat URI being synthesized to find it.
			clientTools: entry.clientToolSet.merged().map(tool => tool.name),
		}, {
			advertised: [sessionUri.toString()],
			materialized: [chat.toString()],
			clientTools: ['client_tool'],
		});
	});

	test('a chat whose owner changes mid-send launches with one owner and publishes to its new owner from then on', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const first = AgentSession.uri('codex', 'owner-first');
		const second = AgentSession.uri('codex', 'owner-second');
		const owner = disposables.add(new TestChatOwnerRef(first));
		const advertised: string[] = [];
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const chat = URI.parse(buildDefaultChatUri(first));
		const folder = URI.file('/repo/owner-change');
		// The chat stores in the session it was created in; that never changes with its owner.
		await createSessionBackedChat(agent, chat, createTestAgentChatContext(owner, first), { workingDirectories: [folder], model: { id: COPILOT_TEST_MODEL } });
		// Installed after creation so the send's first advertisement (at the start of its launch) is not deduplicated.
		agent.setServerToolHost({
			...createRecordingServerToolHost(advertised),
			advertise: session => {
				advertised.push(session.toString());
				if (advertised.length === 1) {
					// The owner changes while the send builds its launch.
					owner.set(second);
				}
			},
			getDefinitionsForSession: session => [{ name: `tool_of_${AgentSession.id(session).replace(/-/g, '_')}`, inputSchema: { type: 'object', properties: {} } }],
		});

		const sending = agent.chats.sendMessage(chat, 'hello', [folder], undefined, 'turn-1', undefined, undefined, createTestAgentChatContext(owner, first));
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'owner-thread', cwd: folder.fsPath } } });
		const turn = await readNextRequest(peer.outbound);
		peer.push({ id: turn.id, result: {} });
		await sending;

		assert.deepStrictEqual({
			advertised,
			launchedTools: start.params.dynamicTools?.map(tool => tool.name),
			requests: [start.method, turn.method],
			runtime: agent['_sessionIdByChatUri'].get(chat.toString()),
		}, {
			advertised: [first.toString(), second.toString()],
			launchedTools: ['tool_of_owner_first'],
			requests: ['thread/start', 'turn/start'],
			runtime: AgentSession.id(first),
		});
	});

	test('a runtime started for its previous owner publishes no MCP state until its thread relaunches (Block 4, C6)', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const first = AgentSession.uri('codex', 'mcp-first');
		const second = AgentSession.uri('codex', 'mcp-second');
		const owner = disposables.add(new TestChatOwnerRef(first));
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const chat = URI.parse(buildDefaultChatUri(first));
		const folder = URI.file('/repo/mcp-owner');
		await createSessionBackedChat(agent, chat, createTestAgentChatContext(owner, first), { workingDirectories: [folder], model: { id: COPILOT_TEST_MODEL } });
		const sending = agent.chats.sendMessage(chat, 'hello', [folder], undefined, 'turn-1', undefined, undefined, createTestAgentChatContext(owner, first));
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'mcp-thread', cwd: folder.fsPath } } });
		const turn = await readNextRequest(peer.outbound);
		peer.push({ id: turn.id, result: {} });
		await sending;

		const fired: string[] = [];
		const internals = agent as unknown as {
			_sessions: Map<string, unknown>;
			_fire(session: URI, action: unknown): void;
			_emitMcpCustomizationAction(session: unknown, action: unknown): void;
		};
		const fire = internals._fire.bind(agent);
		internals._fire = (session, action) => {
			fired.push(`${(action as { type: string }).type} ${session.toString()}`);
			fire(session, action);
		};
		const runtime = internals._sessions.get(AgentSession.id(first));
		const removed = (id: string) => ({ type: ActionType.SessionCustomizationRemoved, id });
		internals._emitMcpCustomizationAction(runtime, removed('before-move'));
		owner.set(second);
		internals._emitMcpCustomizationAction(runtime, removed('after-move'));

		assert.deepStrictEqual(fired, [`${ActionType.SessionCustomizationRemoved} ${first.toString()}`]);
	});

	test('a chat whose owner changed since its thread\'s first turn relaunches the thread with its new owner at the next send', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const first = AgentSession.uri('codex', 'relaunch-first');
		const second = AgentSession.uri('codex', 'relaunch-second');
		const owner = disposables.add(new TestChatOwnerRef(first));
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);
		const connection = agent['_connection'];
		assert.ok(connection.kind === 'ready');
		peer.disposables.add(connection.client.onNotification('turn/started', params => agent['_dispatchByThread'](params.threadId, session => agent['_handleTurnStartedNotification'](session, params))));
		peer.disposables.add(connection.client.onNotification('turn/completed', params => agent['_dispatchTurnCompleted'](params)));

		const chat = URI.parse(buildDefaultChatUri(first));
		const folder = URI.file('/repo/relaunch');
		const threadId = 'relaunch-thread';
		await createSessionBackedChat(agent, chat, createTestAgentChatContext(owner, first), { workingDirectories: [folder], model: { id: COPILOT_TEST_MODEL } });
		// The owners every launch-time read of a send asks for: config, permissions and MCP enablement.
		const ownersRead = new Set<string>();
		const readSessionConfig = agent['_readSessionConfig'].bind(agent);
		agent['_readSessionConfig'] = (resource: URI, configChat: URI | undefined) => { ownersRead.add(`config ${resource.toString()}`); return readSessionConfig(resource, configChat); };
		const resolvePermissions = agent['_resolveSessionPermissions'].bind(agent);
		agent['_resolveSessionPermissions'] = (resource: URI, configChat: URI | undefined) => { ownersRead.add(`permissions ${resource.toString()}`); return resolvePermissions(resource, configChat); };
		const enablement = agent['_customizationEnablementService'];
		const resolve = enablement.resolve.bind(enablement);
		enablement.resolve = (session, target) => { ownersRead.add(`enablement ${session}`); return resolve(session, target); };
		// Each owner configures a different permissions preset, so the launch requests' approval policies show whose config they carry.
		const presets: Record<string, string> = { [first.toString()]: 'default', [second.toString()]: 'full-access' };
		const configurationService = agent['_configurationService'];
		const getChatConfigValues = configurationService.getChatConfigValues.bind(configurationService);
		configurationService.getChatConfigValues = target => ({ ...getChatConfigValues(target), [CodexSessionConfigKey.PermissionsPreset]: presets[target.session] });
		const sendTurn = async (turnId: string) => {
			const methods: string[] = [];
			const approvalPolicies: string[] = [];
			ownersRead.clear();
			const sending = agent.chats.sendMessage(chat, turnId, [folder], undefined, turnId, undefined, undefined, createTestAgentChatContext(owner, first));
			for (; ;) {
				const request = await readNextRequest(peer.outbound);
				methods.push(request.method);
				if (request.params?.approvalPolicy !== undefined) {
					approvalPolicies.push(`${request.method} ${request.params.approvalPolicy}`);
				}
				if (request.method === 'turn/start') {
					peer.push({ id: request.id, result: {} });
					break;
				}
				peer.push({ id: request.id, result: request.method === 'thread/start' || request.method === 'thread/resume' ? { thread: { id: threadId, cwd: folder.fsPath } } : {} });
			}
			await sending;
			const appTurn = { id: `app-${turnId}`, items: [], itemsView: 'full', status: 'completed', error: null, startedAt: 1, completedAt: 2, durationMs: 1000 };
			peer.push({ method: 'turn/started', params: { threadId, turn: { ...appTurn, status: 'inProgress' } } });
			peer.push({ method: 'turn/completed', params: { threadId, turn: appTurn } });
			await timeout(0);
			return { methods, approvalPolicies, owners: [...ownersRead].map(read => read.split(' ')[1]).filter((value, index, all) => all.indexOf(value) === index), launchOwnerAfterTurn: agent['_sessions'].get(AgentSession.id(first))?.launchOwner?.toString() };
		};

		const firstTurn = await sendTurn('turn-1');
		const sameOwner = await sendTurn('turn-2');
		owner.set(second);
		const afterOwnerChange = await sendTurn('turn-3');

		assert.deepStrictEqual({ firstTurn, sameOwner, afterOwnerChange }, {
			firstTurn: { methods: ['thread/start', 'turn/start'], approvalPolicies: ['thread/start on-request', 'turn/start on-request'], owners: [first.toString()], launchOwnerAfterTurn: undefined },
			sameOwner: { methods: ['turn/start'], approvalPolicies: ['turn/start on-request'], owners: [first.toString()], launchOwnerAfterTurn: undefined },
			// The relaunched thread and its turn carry the new owner's config.
			afterOwnerChange: { methods: ['thread/unsubscribe', 'thread/resume', 'mcpServerStatus/list', 'turn/start'], approvalPolicies: ['thread/resume never', 'turn/start never'], owners: [second.toString()], launchOwnerAfterTurn: undefined },
		});
	});

	test('a peer created before its session has a runtime gets a backing of its own, never the session\'s id', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const session = AgentSession.uri('codex', 'peer-first-session');
		const peerChat = URI.parse(buildChatUri(session, 'peer'));
		const creating = agent.chats.createChat(peerChat, hostChatContext(session, peerChat), { workingDirectories: [URI.file('/repo/peer-first')], model: { id: COPILOT_TEST_MODEL } });
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'peer-first-thread', cwd: '/repo/peer-first' } } });
		const result = await creating;

		assert.deepStrictEqual({
			runtime: agent['_sessionIdByChatUri'].get(peerChat.toString()),
			sessionRuntimeExists: agent['_sessions'].has(AgentSession.id(session)),
			startMethod: start.method,
			backingSession: result ? result.backingSession?.toString() : undefined,
		}, {
			runtime: 'peer-first-thread',
			sessionRuntimeExists: false,
			startMethod: 'thread/start',
			backingSession: AgentSession.uri('codex', 'peer-first-thread').toString(),
		});
	});

	test('disposing an unbound peer chat does not tear down the owning session runtime', async () => {
		const agent = await createAgent(disposables);
		const sessionUri = AgentSession.uri('codex', 'session-unbound-peer-dispose');
		const sessionChat = URI.parse(buildDefaultChatUri(sessionUri));
		const unboundPeer = URI.parse(buildChatUri(sessionUri, 'never-bound'));

		await createSessionBackedChat(agent, sessionChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: sessionChat }, {
			model: { id: COPILOT_TEST_MODEL },
		});
		assert.strictEqual(agent['_sessionIdByChatUri'].get(sessionChat.toString()), 'session-unbound-peer-dispose');

		await agent.chats.disposeChat(unboundPeer, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: unboundPeer });

		assert.deepStrictEqual({
			hasRuntime: agent['_sessions'].has('session-unbound-peer-dispose'),
			sessionBinding: agent['_sessionIdByChatUri'].get(sessionChat.toString()),
		}, {
			hasRuntime: true,
			sessionBinding: 'session-unbound-peer-dispose',
		});
	});

	test('disposeChat tears down the runtime of the addressed chat and forgets its binding', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const sessionUri = AgentSession.uri('codex', 'session-dispose-intent');
		const chat = sessionChatWithPeerShape(sessionUri);
		const context = sessionBackedContext(sessionUri);

		await createSessionBackedChat(agent, chat, context, {
			workingDirectories: [URI.file('/repo/dispose')],
			model: { id: COPILOT_TEST_MODEL },
		});
		const entry = agent['_sessions'].get('session-dispose-intent')!;
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'dispose-thread', cwd: '/repo/dispose' } } });
		await entry.materializePromise;
		assert.strictEqual(agent['_sessionIdByChatUri'].get(chat.toString()), 'session-dispose-intent');

		// Agent Host's teardown order: dispose every chat. Configuration-
		// scope ref tracking reclaims any remaining scope-level resources
		// inline once the scope's last chat is disposed — no separate
		// finalize call is needed.
		const disposing = agent.chats.disposeChat(chat, context);
		const unsubscribe = await readNextRequest(peer.outbound);
		peer.push({ id: unsubscribe.id, result: {} });
		await disposing;

		assert.deepStrictEqual({
			unsubscribed: { method: unsubscribe.method, threadId: unsubscribe.params.threadId },
			hasRuntime: agent['_sessions'].has('session-dispose-intent'),
			hasBinding: agent['_sessionIdByChatUri'].has(chat.toString()),
		}, {
			unsubscribed: { method: 'thread/unsubscribe', threadId: 'dispose-thread' },
			hasRuntime: false,
			hasBinding: false,
		});
	});

	test('releaseChat releases the runtime of the addressed chat but keeps it resumable', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const sessionUri = AgentSession.uri('codex', 'session-release-intent');
		const chat = sessionChatWithPeerShape(sessionUri);
		const context = sessionBackedContext(sessionUri);

		await createSessionBackedChat(agent, chat, context, {
			workingDirectories: [URI.file('/repo/release')],
			model: { id: COPILOT_TEST_MODEL },
		});
		const entry = agent['_sessions'].get('session-release-intent')!;
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'release-thread', cwd: '/repo/release' } } });
		await entry.materializePromise;

		const releasing = agent.chats.releaseChat(chat, context);
		const unsubscribe = await readNextRequest(peer.outbound);
		peer.push({ id: unsubscribe.id, result: {} });
		await releasing;

		assert.deepStrictEqual({
			unsubscribed: { method: unsubscribe.method, threadId: unsubscribe.params.threadId },
			hasRuntime: agent['_sessions'].has('session-release-intent'),
			// A release is non-destructive: the chat binding survives so the
			// session resumes transparently on the next access.
			hasBinding: agent['_sessionIdByChatUri'].has(chat.toString()),
		}, {
			unsubscribed: { method: 'thread/unsubscribe', threadId: 'release-thread' },
			hasRuntime: false,
			hasBinding: true,
		});
	});

	const releaseCases: readonly { readonly children: readonly ('running' | 'waiting')[]; readonly name: string }[] = [
		{ children: ['running'], name: 'waits until a running child\'s turn edits are stored' },
		{ children: ['waiting'], name: 'stores the edits of a child waiting for a client\'s answer, then releases' },
		{ children: ['waiting', 'running'], name: 'waits for a running child before storing the edits of a child waiting for a client' },
	];
	for (const { children, name } of releaseCases) {
		test(`releaseChat ${name}`, async () => {
			const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
			const peer = disposables.add(createTestPeer());
			connectPeer(agent, peer);

			const sessionUri = AgentSession.uri('codex', 'session-release-pending');
			const chat = sessionChatWithPeerShape(sessionUri);
			const context = sessionBackedContext(sessionUri);

			await createSessionBackedChat(agent, chat, context, {
				workingDirectories: [URI.file('/repo/release')],
				model: { id: COPILOT_TEST_MODEL },
			});
			const entry = agent['_sessions'].get('session-release-pending')!;
			const start = await readNextRequest(peer.outbound);
			peer.push({ id: start.id, result: { thread: { id: 'release-thread', cwd: '/repo/release' } } });
			await entry.materializePromise;
			const methods: string[] = [];
			peer.outbound.on('data', (chunk: Buffer) => {
				const request = JSON.parse(chunk.toString('utf8')) as ITestWireRequest;
				methods.push(request.method);
				peer.push({ id: request.id, result: {} });
			});
			// A parent turn waits for its children, which outlived the turn and are still being captured.
			const stored: string[][] = [];
			const tracker = disposables.add(new CodexTurnDiffTracker(async captures => { stored.push(captures.map(capture => capture.notification.turnId).sort()); }));
			agent['_turnDiffs'].set(entry, tracker);
			tracker.start('release-thread', 'parent-turn', 'host-turn');
			const answers: CommandExecutionApprovalDecision[] = [];
			for (const state of children) {
				tracker.start(`${state}-thread`, `${state}-turn`, 'host-turn');
				const child = agent['_createSubagentSession'](entry, `${state}-thread`);
				agent['_subagentsByThreadId'].set(`${state}-thread`, { parentSessionId: entry.sessionId, toolCallId: `spawn-${state}`, turnTracker: new CodexSubagentTurnTracker(), session: child });
				if (state === 'waiting') {
					void child.pendingCommandApprovals.register('approval').then(answer => answers.push(answer));
				}
			}
			const parentStored = tracker.complete('parent-turn');
			const waitingChildCaptured = () => tracker.isCapturing(new Set(['release-thread', 'running-thread']));
			const release = async () => {
				const canRelease = await agent.chats.canReleaseChat!(chat, context);
				await agent.chats.releaseChat(chat, context);
				return {
					canRelease, hasRuntime: agent['_sessions'].has('session-release-pending'), methods: [...methods], stored: [...stored], answers: [...answers],
					waitingChildCaptured: waitingChildCaptured(),
				};
			};

			// Asking stores nothing: another chat of the session, or a client subscribing, can still stop the release.
			const checkedOnly = { canRelease: await agent.chats.canReleaseChat!(chat, context), stored: [...stored], waitingChildCaptured: waitingChildCaptured() };
			const whileChildrenRun = await release();
			const runningStored = children.some(state => state === 'running') ? tracker.complete('running-turn') : undefined;
			const afterRunningCompletes = await release();

			const kept = { canRelease: false, hasRuntime: true, methods: [], stored: [], answers: [], waitingChildCaptured: children.some(state => state === 'waiting') };
			const released = {
				canRelease: true, hasRuntime: false, methods: ['thread/unsubscribe'], stored: [['parent-turn', ...children.map(state => `${state}-turn`).sort()]],
				answers: children.some(state => state === 'waiting') ? ['decline'] : [], waitingChildCaptured: false,
			};
			assert.deepStrictEqual({ checkedOnly, whileChildrenRun, afterRunningCompletes }, {
				checkedOnly: { canRelease: !children.some(state => state === 'running'), stored: [], waitingChildCaptured: children.some(state => state === 'waiting') },
				whileChildrenRun: children.some(state => state === 'running') ? kept : released,
				afterRunningCompletes: released,
			});
			await Promise.all([parentStored, runningStored]);
		});
	}

	test('releaseChat waits for an overlapping store before storing the edits of a child waiting for a client', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const sessionUri = AgentSession.uri('codex', 'session-release-storing');
		const chat = sessionChatWithPeerShape(sessionUri);
		const context = sessionBackedContext(sessionUri);

		await createSessionBackedChat(agent, chat, context, {
			workingDirectories: [URI.file('/repo/release')],
			model: { id: COPILOT_TEST_MODEL },
		});
		const entry = agent['_sessions'].get('session-release-storing')!;
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'release-thread', cwd: '/repo/release' } } });
		await entry.materializePromise;
		peer.outbound.on('data', (chunk: Buffer) => {
			const request = JSON.parse(chunk.toString('utf8')) as ITestWireRequest;
			peer.push({ id: request.id, result: {} });
		});
		const sharedDiff = 'diff --git a/shared.txt b/shared.txt\nindex 1..2 100644\n--- a/shared.txt\n+++ b/shared.txt\n@@ -1 +1 @@\n-a\n+b\n';
		const earlierStore = new DeferredPromise<void>();
		const stored: string[][] = [];
		const tracker = disposables.add(new CodexTurnDiffTracker(async captures => {
			const turns = captures.map(capture => capture.notification.turnId).sort();
			if (turns.includes('earlier-turn')) {
				await earlierStore.p;
			}
			stored.push(turns);
		}));
		agent['_turnDiffs'].set(entry, tracker);
		// An earlier turn is still being stored when a child that edited the same file waits for a client.
		tracker.start('release-thread', 'earlier-turn', 'earlier-host');
		tracker.update({ threadId: 'release-thread', turnId: 'earlier-turn', diff: sharedDiff });
		const earlierStored = tracker.complete('earlier-turn');
		tracker.start('waiting-thread', 'waiting-turn', 'later-host');
		tracker.update({ threadId: 'waiting-thread', turnId: 'waiting-turn', diff: sharedDiff });
		const child = agent['_createSubagentSession'](entry, 'waiting-thread');
		agent['_subagentsByThreadId'].set('waiting-thread', { parentSessionId: entry.sessionId, toolCallId: 'spawn-waiting', turnTracker: new CodexSubagentTurnTracker(), session: child });
		void child.pendingCommandApprovals.register('approval');
		const release = async () => {
			const canRelease = await agent.chats.canReleaseChat!(chat, context);
			await agent.chats.releaseChat(chat, context);
			return { canRelease, hasRuntime: agent['_sessions'].has('session-release-storing') };
		};

		const whileStoring = await release();
		earlierStore.complete();
		await earlierStored;
		const afterStoring = await release();
		await timeout(0);

		assert.deepStrictEqual({ whileStoring, afterStoring, stored }, {
			whileStoring: { canRelease: false, hasRuntime: true },
			afterStoring: { canRelease: true, hasRuntime: false },
			stored: [['earlier-turn'], ['waiting-turn']],
		});
	});

	test('disposeChat tears down a still-provisional (never-sent) chat: pending registries reject, the runtime and binding are dropped, and a queued prewarm can no longer materialize a thread', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const sessionUri = AgentSession.uri('codex', 'session-dispose-provisional');
		const chat = sessionChatWithPeerShape(sessionUri);
		const context = sessionBackedContext(sessionUri);

		await createSessionBackedChat(agent, chat, context, {
			workingDirectories: [URI.file('/repo/dispose-provisional')],
			model: { id: COPILOT_TEST_MODEL },
		});
		const entry = agent['_sessions'].get('session-dispose-provisional')!;
		assert.strictEqual(entry.threadId, undefined, 'precondition: the chat was never sent to, so its codex thread is still deferred');

		// Park entries the way a live call/approval would, to prove disposal
		// unparks them instead of leaving their awaiters hanging forever.
		const toolCall = entry.pendingClientToolCalls.register('tool-call-1');
		const approval = entry.pendingCommandApprovals.register('approval-1');
		const userInput = entry.pendingUserInputs.register('input-1');

		// No peer is connected: a provisional runtime's teardown never touches
		// the wire (there is no codex thread yet to `thread/unsubscribe`), so
		// disposal must resolve entirely in-memory.
		await agent.chats.disposeChat(chat, context);

		await assert.rejects(toolCall);
		// Command approvals are unparked by resolving (`denyAll('decline')`),
		// not rejecting: the caller awaiting the decision unwinds with an
		// explicit "declined" outcome instead of a thrown error.
		assert.strictEqual(await approval, 'decline');
		await assert.rejects(userInput);

		assert.deepStrictEqual({
			hasRuntime: agent['_sessions'].has('session-dispose-provisional'),
			hasBinding: agent['_sessionIdByChatUri'].has(chat.toString()),
			disposed: entry.disposed,
			hasPendingToolCall: entry.pendingClientToolCalls.has('tool-call-1'),
			hasPendingApproval: entry.pendingCommandApprovals.has('approval-1'),
			hasPendingInput: entry.pendingUserInputs.has('input-1'),
		}, {
			hasRuntime: false,
			hasBinding: false,
			disposed: true,
			hasPendingToolCall: false,
			hasPendingApproval: false,
			hasPendingInput: false,
		});

		// A prewarm queued (e.g. by a timer that fired just after dispose) must
		// not resurrect the thread the host already considers gone: dispose
		// unconditionally tore the provisional runtime down, so
		// `_materializeIfNeeded` — the exact call `_schedulePrewarm` makes —
		// must be an in-memory no-op instead of racing a `thread/start` past
		// deletion. Call it directly (rather than racing the fire-and-forget
		// `_schedulePrewarm` timer) so the assertion below is deterministic.
		await agent['_materializeIfNeeded'](entry, entry.sessionUri, false);
		assert.strictEqual(entry.threadId, undefined, 'a queued prewarm must never materialize a thread for a runtime that was already disposed');

		// `_schedulePrewarm` itself must also tolerate being invoked after
		// disposal without throwing (a defensive race against a timer that
		// fires in the same tick dispose runs).
		assert.doesNotThrow(() => agent['_schedulePrewarm'](entry));
	});

	test('dispose during materialization removes a late managed directory and never starts a thread', async () => {
		const agent = await createAgent(disposables);
		const sessionUri = AgentSession.uri('codex', 'session-dispose-materializing');
		const chat = URI.parse(buildDefaultChatUri(sessionUri));
		const context = hostChatContext(sessionUri, chat);
		await createSessionBackedChat(agent, chat, context);
		const entry = agent['_sessions'].get(AgentSession.id(sessionUri))!;
		const directory = URI.file('/tmp/codex-dispose-materializing');
		const directoryStarted = new DeferredPromise<void>();
		const releaseDirectory = new DeferredPromise<void>();
		const removed: string[] = [];
		let connectionStarted = false;
		const originalCreateManagedWorkingDirectory = agent['_createManagedWorkingDirectory'].bind(agent);
		const originalRemoveManagedWorkingDirectory = agent['_removeManagedWorkingDirectory'].bind(agent);
		const originalEnsureConnection = agent['_ensureConnection'].bind(agent);
		agent['_createManagedWorkingDirectory'] = async () => {
			await directoryStarted.complete(undefined);
			await releaseDirectory.p;
			return directory;
		};
		agent['_removeManagedWorkingDirectory'] = async candidate => { removed.push(candidate.toString()); };
		agent['_ensureConnection'] = async () => {
			connectionStarted = true;
			throw new Error('disposed materialization reached the connection');
		};

		try {
			const materializing = agent['_materializeIfNeeded'](entry, sessionUri, false);
			await directoryStarted.p;
			await agent.chats.disposeChat(chat, context);
			await releaseDirectory.complete(undefined);
			await materializing;

			assert.deepStrictEqual({
				removed,
				connectionStarted,
				hasRuntime: agent['_sessions'].has(AgentSession.id(sessionUri)),
				threadId: entry.threadId,
			}, {
				removed: [directory.toString()],
				connectionStarted: false,
				hasRuntime: false,
				threadId: undefined,
			});
		} finally {
			agent['_createManagedWorkingDirectory'] = originalCreateManagedWorkingDirectory;
			agent['_removeManagedWorkingDirectory'] = originalRemoveManagedWorkingDirectory;
			agent['_ensureConnection'] = originalEnsureConnection;
		}
	});

	test('dispose during an in-flight thread start archives the late thread instead of orphaning it', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const sessionUri = AgentSession.uri('codex', 'session-dispose-in-flight-start');
		const chat = URI.parse(buildDefaultChatUri(sessionUri));
		const context = hostChatContext(sessionUri, chat);
		await createSessionBackedChat(agent, chat, context, {
			workingDirectories: [URI.file('/repo/dispose-in-flight-start')],
			model: { id: COPILOT_TEST_MODEL },
		});
		const entry = agent['_sessions'].get(AgentSession.id(sessionUri))!;
		const materializing = agent['_materializeIfNeeded'](entry, sessionUri, false);
		const start = await readNextRequest(peer.outbound);

		await agent.chats.disposeChat(chat, context);
		peer.push({ id: start.id, result: { thread: { id: 'late-disposed-thread', cwd: '/repo/dispose-in-flight-start' } } });
		const cleanup = await readNextRequest(peer.outbound);
		peer.push({ id: cleanup.id, result: {} });
		await materializing;

		assert.deepStrictEqual({
			cleanup: { method: cleanup.method, threadId: cleanup.params.threadId },
			hasRuntime: agent['_sessions'].has(AgentSession.id(sessionUri)),
			hasBinding: agent['_sessionIdByChatUri'].has(chat.toString()),
		}, {
			cleanup: { method: 'thread/archive', threadId: 'late-disposed-thread' },
			hasRuntime: false,
			hasBinding: false,
		});
	});

	test('OTel: releaseChat preserves the runtime\'s trace context; a later disposeChat of the already-evicted runtime releases it through the scope-finalization path', async () => {
		const released: string[] = [];
		const agent = await createAgent(disposables, {
			sdkResolvableWithoutDownload: true,
			otelService: {
				getSessionTraceContext: () => undefined,
				releaseSessionTraceContext: sessionUriKey => released.push(sessionUriKey),
			},
		});
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const sessionUri = AgentSession.uri('codex', 'session-otel-scope');
		const chat = URI.parse(buildDefaultChatUri(sessionUri));
		const context = hostChatContext(sessionUri, chat);

		await createSessionBackedChat(agent, chat, context, {
			workingDirectories: [URI.file('/repo/otel-scope')],
			model: { id: COPILOT_TEST_MODEL },
		});
		const entry = agent['_sessions'].get('session-otel-scope')!;
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'otel-scope-thread', cwd: '/repo/otel-scope' } } });
		await entry.materializePromise;

		// Idle eviction must never release the trace context: the runtime is
		// expected to resume later under the same trace parent.
		const releasing = agent.chats.releaseChat(chat, context);
		const unsubscribeOnRelease = await readNextRequest(peer.outbound);
		peer.push({ id: unsubscribeOnRelease.id, result: {} });
		await releasing;
		assert.deepStrictEqual(released, [], 'releaseChat must not release the OTel trace context');

		// The runtime is now evicted from memory but the chat binding (and
		// its configuration-scope ref) survive. Disposing it now exercises
		// the scope-finalization reclaim path rather than the in-memory
		// runtime teardown, since `_sessions` no longer has an entry.
		assert.strictEqual(agent['_sessions'].has('session-otel-scope'), false, 'precondition: the runtime was evicted by the release above');
		await agent.chats.disposeChat(chat, context);

		assert.ok(released.length >= 1, 'disposeChat must release the trace context once the scope has no chats left');
		assert.ok(released.every(key => key === sessionUri.toString()), 'every release must use the exact acquisition key (this runtime\'s own sessionUri), never a different one');
	});

	test('OTel: disposeChat of a live in-memory runtime releases its trace context under the exact key it was acquired with', async () => {
		const released: string[] = [];
		const agent = await createAgent(disposables, {
			sdkResolvableWithoutDownload: true,
			otelService: {
				getSessionTraceContext: () => undefined,
				releaseSessionTraceContext: sessionUriKey => released.push(sessionUriKey),
			},
		});
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const sessionUri = AgentSession.uri('codex', 'session-otel-live');
		const chat = URI.parse(buildDefaultChatUri(sessionUri));
		const context = hostChatContext(sessionUri, chat);

		await createSessionBackedChat(agent, chat, context, {
			workingDirectories: [URI.file('/repo/otel-live')],
			model: { id: COPILOT_TEST_MODEL },
		});
		const entry = agent['_sessions'].get('session-otel-live')!;
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'otel-live-thread', cwd: '/repo/otel-live' } } });
		await entry.materializePromise;

		const disposing = agent.chats.disposeChat(chat, context);
		const unsubscribe = await readNextRequest(peer.outbound);
		peer.push({ id: unsubscribe.id, result: {} });
		await disposing;

		assert.deepStrictEqual(released, [sessionUri.toString()]);
	});

	test('truncateChat reverts the thread of the addressed chat', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const sessionUri = AgentSession.uri('codex', 'session-truncate');
		const sessionChat = URI.parse(buildDefaultChatUri(sessionUri));
		const peerChat = URI.parse(buildChatUri(sessionUri, 'peer-chat'));
		const folder = URI.file('/repo/truncate');

		await createSessionBackedChat(agent, sessionChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: sessionChat }, {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const sessionEntry = agent['_sessions'].get('session-truncate')!;
		const sessionStart = await readNextRequest(peer.outbound);
		peer.push({ id: sessionStart.id, result: { thread: { id: 'session-thread', cwd: folder.fsPath } } });
		await sessionEntry.materializePromise;

		const creatingPeer = agent.chats.createChat(peerChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: peerChat }, {
			model: { id: COPILOT_TEST_MODEL },
			workingDirectories: [folder],
			config: {},
		});
		const peerStart = await readNextRequest(peer.outbound);
		peer.push({ id: peerStart.id, result: { thread: { id: 'peer-thread', cwd: folder.fsPath } } });
		await creatingPeer;

		const truncating = agent.truncateChat(peerChat, 'turn-2', { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: peerChat });
		const read = await readNextRequest(peer.outbound);
		peer.push({
			id: read.id,
			result: { thread: { id: 'peer-thread', cwd: folder.fsPath, historyMode: 'paginated', turns: [] } },
		});
		const historyRead = await readNextRequest(peer.outbound);
		peer.push({
			id: historyRead.id,
			result: { data: [{ id: 'turn-1' }, { id: 'turn-2' }, { id: 'turn-3' }], nextCursor: null },
		});
		const revert = await readNextRequest(peer.outbound);
		peer.push({ id: revert.id, result: {} });
		await truncating;

		assert.deepStrictEqual([
			{ method: read.method, threadId: read.params.threadId },
			{ method: historyRead.method, threadId: historyRead.params.threadId },
			{ method: revert.method, threadId: revert.params.threadId, beforeTurnId: revert.params.beforeTurnId },
		], [
			{ method: 'thread/read', threadId: 'peer-thread' },
			{ method: 'thread/turns/list', threadId: 'peer-thread' },
			{ method: 'thread/revert', threadId: 'peer-thread', beforeTurnId: 'turn-3' },
		]);
	});

	test('truncateChat reverts paginated history before the first removed turn', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const session = AgentSession.uri('codex', 'paginated-truncate');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/paginated-truncate');
		await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'paginated-truncate-thread', cwd: folder.fsPath } } });
		await agent['_sessions'].get('paginated-truncate')!.materializePromise;

		const truncating = agent.truncateChat(chat, 'turn-2', hostChatContext(session, chat));
		const read = await readNextRequest(peer.outbound);
		peer.push({
			id: read.id,
			result: { thread: { id: 'paginated-truncate-thread', cwd: folder.fsPath, historyMode: 'paginated', turns: [] } },
		});
		const turns = await readNextRequest(peer.outbound);
		peer.push({
			id: turns.id,
			result: { data: [{ id: 'turn-1' }, { id: 'turn-2' }, { id: 'turn-3' }], nextCursor: null },
		});
		const revert = await readNextRequest(peer.outbound);
		peer.push({ id: revert.id, result: {} });
		await truncating;

		assert.deepStrictEqual({
			method: revert.method,
			threadId: revert.params.threadId,
			beforeTurnId: revert.params.beforeTurnId,
		}, {
			method: 'thread/revert',
			threadId: 'paginated-truncate-thread',
			beforeTurnId: 'turn-3',
		});
	});

	test('truncateChat rejects legacy history without removing retained output', async () => {
		const sessionStore = createTestSessionStore();
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore });
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const session = AgentSession.uri('codex', 'legacy-truncate');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/legacy-truncate');
		await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'legacy-thread', cwd: folder.fsPath } } });
		await agent['_sessions'].get('legacy-truncate')!.materializePromise;
		const database = sessionStore.databaseFor(mintedTestChatStorage(chat));
		const output = VSBuffer.fromString('retained output').buffer;
		await database.createTurn('drop-turn');
		await database.storeTerminalOutput('drop-turn', 'cmd-legacy', output);

		const truncating = assert.rejects(agent.truncateChat(chat, 'keep-turn', hostChatContext(session, chat)), /cannot remove messages from legacy chats/);
		const read = await readNextRequest(peer.outbound);
		peer.push({ id: read.id, result: { thread: { id: 'legacy-thread', cwd: folder.fsPath, historyMode: 'legacy', turns: [] } } });
		const historyRead = await readNextRequest(peer.outbound);
		peer.push({
			id: historyRead.id,
			result: {
				thread: {
					id: 'legacy-thread', cwd: folder.fsPath, historyMode: 'legacy',
					turns: [{ id: 'keep-turn' }, { id: 'drop-turn', items: [{ type: 'commandExecution', id: 'cmd-legacy' }] }],
				},
			},
		});
		await truncating;

		assert.deepStrictEqual({
			unexpectedRequest: peer.outbound.read(),
			retainedOutputSize: await database.getTerminalOutputSize('cmd-legacy'),
		}, {
			unexpectedRequest: null,
			retainedOutputSize: output.byteLength,
		});
	});

	for (const failure of ['legacy history', 'a failed revert'] as const) {
		test(`truncateChat keeps the pending edits of turns it keeps when ${failure} stops it`, async () => {
			const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore: createTestSessionStore() });
			const peer = disposables.add(createTestPeer());
			connectPeer(agent, peer);

			const session = AgentSession.uri('codex', 'rejected-truncate');
			const chat = URI.parse(buildDefaultChatUri(session));
			const folder = URI.file('/repo/rejected-truncate');
			await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
				workingDirectories: [folder],
				model: { id: COPILOT_TEST_MODEL },
			});
			const start = await readNextRequest(peer.outbound);
			peer.push({ id: start.id, result: { thread: { id: 'rejected-thread', cwd: folder.fsPath } } });
			const entry = agent['_sessions'].get('rejected-truncate')!;
			await entry.materializePromise;
			// A child of the turn the truncation would remove is still being captured.
			entry.codexTurnIdByHostTurnId.set('drop-host', 'drop-turn');
			const discardedAtStore: string[][] = [];
			const tracker = disposables.add(new CodexTurnDiffTracker(async (_captures, _relatedDiffs, discarded) => { discardedAtStore.push([...discarded]); }));
			tracker.start('child-thread', 'child-turn', 'drop-host');
			agent['_turnDiffs'].set(entry, tracker);

			const legacy = failure === 'legacy history';
			const truncating = agent.truncateChat(chat, 'keep-turn', hostChatContext(session, chat)).then(() => 'truncated', (error: Error) => error.message);
			const read = await readNextRequest(peer.outbound);
			peer.push({ id: read.id, result: { thread: { id: 'rejected-thread', cwd: folder.fsPath, historyMode: legacy ? 'legacy' : 'paginated', turns: [] } } });
			const history = await readNextRequest(peer.outbound);
			if (legacy) {
				peer.push({ id: history.id, result: { thread: { id: 'rejected-thread', cwd: folder.fsPath, historyMode: 'legacy', turns: [{ id: 'keep-turn' }, { id: 'drop-turn' }] } } });
			} else {
				peer.push({ id: history.id, result: { data: [{ id: 'keep-turn', items: [] }, { id: 'drop-turn', items: [] }], nextCursor: null } });
				const revert = await readNextRequest(peer.outbound);
				peer.push({ id: revert.id, error: { code: -32603, message: 'revert failed' } });
			}
			const outcome = await truncating;
			await tracker.complete('child-turn');

			assert.deepStrictEqual({ outcome, discardedAtStore }, {
				outcome: legacy ? 'This version of Codex cannot remove messages from legacy chats.' : 'truncated',
				discardedAtStore: [[]],
			});
		});
	}

	test('truncateChat removes output retained for commands in reverted turns', async () => {
		const sessionStore = createTestSessionStore();
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore });
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const session = AgentSession.uri('codex', 'retained-truncate');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/retained-truncate');
		await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'retained-truncate-thread', cwd: folder.fsPath } } });
		await agent['_sessions'].get('retained-truncate')!.materializePromise;
		const database = sessionStore.databaseFor(mintedTestChatStorage(chat));
		const output = VSBuffer.fromString('full output').buffer;
		for (const [turnId, toolCallId] of [['turn-1', 'cmd-kept'], ['turn-2', 'cmd-reverted']]) {
			await database.createTurn(turnId);
			await database.storeTerminalOutput(turnId, toolCallId, output);
		}
		const command = (id: string) => ({
			type: 'commandExecution', id,
			command: 'build', cwd: folder.fsPath, processId: null,
			source: 'agent', status: 'completed',
			commandActions: [], aggregatedOutput: 'full output', exitCode: 0, durationMs: 5,
		});

		const truncating = agent.truncateChat(chat, 'turn-1', hostChatContext(session, chat));
		const read = await readNextRequest(peer.outbound);
		peer.push({
			id: read.id,
			result: { thread: { id: 'retained-truncate-thread', cwd: folder.fsPath, historyMode: 'paginated', turns: [] } },
		});
		const turns = await readNextRequest(peer.outbound);
		peer.push({
			id: turns.id,
			result: { data: [{ id: 'turn-1', items: [command('cmd-kept')] }, { id: 'turn-2', items: [command('cmd-reverted')] }], nextCursor: null },
		});
		const revert = await readNextRequest(peer.outbound);
		peer.push({ id: revert.id, result: {} });
		await truncating;

		assert.deepStrictEqual({
			kept: await database.getTerminalOutputSize('cmd-kept'),
			reverted: await database.getTerminalOutputSize('cmd-reverted'),
		}, {
			kept: output.byteLength,
			reverted: undefined,
		});
	});

	test('truncateChat resumes a replacement app-server before reading or reverting', async () => {
		const agent = await createAgent(disposables);
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const session = AgentSession.uri('codex', 'resume-before-truncate');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/resume-before-truncate');
		await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const entry = agent['_sessions'].get(AgentSession.id(session))!;
		entry.threadId = 'resume-before-truncate-thread';
		entry.needsResume = true;
		agent['_sessionIdByThreadId'].set(entry.threadId, entry.sessionId);

		const truncating = agent.truncateChat(chat, 'keep-turn', hostChatContext(session, chat));
		const resume = await readNextRequest(peer.outbound);
		peer.push({ id: resume.id, result: { thread: { id: entry.threadId, cwd: folder.fsPath }, cwd: folder.fsPath } });
		const inventory = await readNextRequest(peer.outbound);
		peer.push({ id: inventory.id, result: { data: [], nextCursor: null } });
		const read = await readNextRequest(peer.outbound);
		peer.push({ id: read.id, result: { thread: { id: entry.threadId, cwd: folder.fsPath, historyMode: 'paginated', turns: [] } } });
		const historyRead = await readNextRequest(peer.outbound);
		peer.push({ id: historyRead.id, result: { data: [{ id: 'keep-turn' }, { id: 'drop-turn' }], nextCursor: null } });
		const revert = await readNextRequest(peer.outbound);
		peer.push({ id: revert.id, result: {} });
		await truncating;

		assert.deepStrictEqual([
			{ method: resume.method, threadId: resume.params.threadId },
			{ method: inventory.method, threadId: inventory.params.threadId },
			{ method: read.method, threadId: read.params.threadId },
			{ method: historyRead.method, threadId: historyRead.params.threadId },
			{ method: revert.method, threadId: revert.params.threadId, beforeTurnId: revert.params.beforeTurnId },
		], [
			{ method: 'thread/resume', threadId: 'resume-before-truncate-thread' },
			{ method: 'mcpServerStatus/list', threadId: 'resume-before-truncate-thread' },
			{ method: 'thread/read', threadId: 'resume-before-truncate-thread' },
			{ method: 'thread/turns/list', threadId: 'resume-before-truncate-thread' },
			{ method: 'thread/revert', threadId: 'resume-before-truncate-thread', beforeTurnId: 'drop-turn' },
		]);
	});

	test('thread-scoped MCP calls resume a replacement app-server before forwarding', async () => {
		const agent = await createAgent(disposables);
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const session = AgentSession.uri('codex', 'resume-before-mcp');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/resume-before-mcp');
		await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const entry = agent['_sessions'].get(AgentSession.id(session))!;
		entry.threadId = 'resume-before-mcp-thread';
		entry.needsResume = true;
		agent['_sessionIdByThreadId'].set(entry.threadId, entry.sessionId);
		agent['_mcpInventory'].replace(entry.threadId, new Map([['test-server', {
			state: { kind: McpServerStatus.Ready },
			tools: [],
			resources: [],
			resourceTemplates: [],
		}]]));

		const meta = { 'com.example/correlation-id': 'correlation-1', 'com.example/context': { enabled: false, value: null } };
		const calling = agent.handleMcpRequest(chat, 'test-server', 'tools/call', { name: 'test-tool', arguments: {}, _meta: meta });
		const resume = await readNextRequest(peer.outbound);
		peer.push({ id: resume.id, result: { thread: { id: entry.threadId, cwd: folder.fsPath }, cwd: folder.fsPath } });
		const inventory = await readNextRequest(peer.outbound);
		peer.push({ id: inventory.id, result: { data: [], nextCursor: null } });
		const toolCall = await readNextRequest(peer.outbound);
		peer.push({ id: toolCall.id, result: { content: [] } });
		await calling;

		assert.deepStrictEqual([
			{ method: resume.method, threadId: resume.params.threadId },
			{ method: inventory.method, threadId: inventory.params.threadId },
			{ method: toolCall.method, params: toolCall.params },
		], [
			{ method: 'thread/resume', threadId: 'resume-before-mcp-thread' },
			{ method: 'mcpServerStatus/list', threadId: 'resume-before-mcp-thread' },
			{ method: 'mcpServer/tool/call', params: { threadId: 'resume-before-mcp-thread', server: 'test-server', tool: 'test-tool', arguments: {}, _meta: meta } },
		]);
	});

	test('thread-scoped MCP calls retry resume when the app-server is replaced as resume completes', async () => {
		const agent = await createAgent(disposables);
		const firstPeer = disposables.add(createTestPeer());
		const secondPeer = disposables.add(createTestPeer());
		connectPeer(agent, firstPeer);

		const session = AgentSession.uri('codex', 'replace-during-mcp-resume');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/replace-during-mcp-resume');
		await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const entry = agent['_sessions'].get(AgentSession.id(session))!;
		entry.threadId = 'replace-during-mcp-resume-thread';
		entry.needsResume = true;
		agent['_sessionIdByThreadId'].set(entry.threadId, entry.sessionId);
		agent['_mcpInventory'].replace(entry.threadId, new Map([['test-server', {
			state: { kind: McpServerStatus.Ready },
			tools: [],
			resources: [],
			resourceTemplates: [],
		}]]));

		const calling = agent.handleMcpRequest(chat, 'test-server', 'tools/call', { name: 'test-tool', arguments: {} });
		const firstResume = await readNextRequest(firstPeer.outbound);
		assert.strictEqual(firstResume.method, 'thread/resume');
		firstPeer.push({ id: firstResume.id, result: { thread: { id: entry.threadId, cwd: folder.fsPath }, cwd: folder.fsPath } });
		const lostConnection = agent['_connection'];
		assert.strictEqual(lostConnection.kind, 'ready');
		agent['_handleConnectionLost'](lostConnection as never, agent['_connectionGeneration']);
		connectPeer(agent, secondPeer);

		const secondResume = await readNextRequest(secondPeer.outbound);
		assert.strictEqual(secondResume.method, 'thread/resume');
		secondPeer.push({ id: secondResume.id, result: { thread: { id: entry.threadId, cwd: folder.fsPath }, cwd: folder.fsPath } });
		const inventory = await readNextRequest(secondPeer.outbound);
		secondPeer.push({ id: inventory.id, result: { data: [], nextCursor: null } });
		const toolCall = await readNextRequest(secondPeer.outbound);
		secondPeer.push({ id: toolCall.id, result: { content: [] } });
		await calling;

		assert.deepStrictEqual([
			{ method: firstResume.method, threadId: firstResume.params.threadId },
			{ method: secondResume.method, threadId: secondResume.params.threadId },
			{ method: toolCall.method, threadId: toolCall.params.threadId },
		], [
			{ method: 'thread/resume', threadId: 'replace-during-mcp-resume-thread' },
			{ method: 'thread/resume', threadId: 'replace-during-mcp-resume-thread' },
			{ method: 'mcpServer/tool/call', threadId: 'replace-during-mcp-resume-thread' },
		]);
	});

	test('an active client is keyed to the exact addressed chat: no sibling inference, and cleanup on removal/disposal never touches a sibling chat', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const sessionUri = AgentSession.uri('codex', 'session-exact-client');
		const sessionChat = URI.parse(buildDefaultChatUri(sessionUri));
		const peerChat = URI.parse(buildChatUri(sessionUri, 'peer-chat'));
		const folder = URI.file('/repo/exact-client');
		const sessionContext = { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: sessionChat };
		const peerContext = { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: peerChat };

		await createSessionBackedChat(agent, sessionChat, sessionContext, {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const sessionEntry = agent['_sessions'].get('session-exact-client')!;
		const sessionStart = await readNextRequest(peer.outbound);
		peer.push({ id: sessionStart.id, result: { thread: { id: 'session-thread', cwd: folder.fsPath } } });
		await sessionEntry.materializePromise;

		const creatingPeer = agent.chats.createChat(peerChat, peerContext, {
			model: { id: COPILOT_TEST_MODEL },
			workingDirectories: [folder],
			config: {},
		});
		const peerStart = await readNextRequest(peer.outbound);
		peer.push({ id: peerStart.id, result: { thread: { id: 'peer-thread', cwd: folder.fsPath } } });
		await creatingPeer;
		const peerEntry = agent['_sessions'].get('peer-thread')!;

		// The same clientId contributes different tools to each exact chat;
		// neither handle may leak into the other's runtime.
		const sessionHandle = agent.getOrCreateActiveClient(sessionChat, sessionContext, { clientId: 'client-exact' });
		sessionHandle.tools = [{ name: 'session_tool', description: 'session only', inputSchema: { type: 'object' } }];
		const peerHandle = agent.getOrCreateActiveClient(peerChat, peerContext, { clientId: 'client-exact' });
		peerHandle.tools = [{ name: 'peer_tool', description: 'peer only', inputSchema: { type: 'object' } }];

		assert.deepStrictEqual({
			sessionTools: sessionEntry.clientToolSet.merged().map(tool => tool.name),
			peerTools: peerEntry.clientToolSet.merged().map(tool => tool.name),
		}, {
			sessionTools: ['session_tool'],
			peerTools: ['peer_tool'],
		});

		// Explicitly removing the session chat's client must not disturb the
		// peer chat's contribution or its handle.
		agent.removeActiveClient(sessionChat, sessionContext, 'client-exact');

		const disposing = agent.chats.disposeChat(peerChat, peerContext);
		const unsubscribe = await readNextRequest(peer.outbound);
		peer.push({ id: unsubscribe.id, result: {} });
		await disposing;

		assert.deepStrictEqual({
			sessionTools: sessionEntry.clientToolSet.merged().map(tool => tool.name),
			peerTools: peerEntry.clientToolSet.merged().map(tool => tool.name),
			hasSessionHandle: agent['_activeClientHandles'].has(`${sessionChat.toString()}\u0000client-exact`),
			hasPeerHandle: agent['_activeClientHandles'].has(`${peerChat.toString()}\u0000client-exact`),
		}, {
			// Removal clears only the addressed chat's contribution.
			sessionTools: [],
			// Disposal cleans up the disposed chat's own handle the same way.
			peerTools: [],
			hasSessionHandle: false,
			hasPeerHandle: false,
		});
	});

	test('an eager active client retains its customizations for later removal', async () => {
		const agent = await createAgent(disposables);
		const session = AgentSession.uri('codex', 'session-eager-customizations');
		const chat = URI.parse(buildDefaultChatUri(session));
		const context = hostChatContext(session, chat);
		const plugin = {
			type: CustomizationType.Plugin,
			id: 'plugin-eager',
			uri: 'file:///plugin-eager',
			name: 'Eager Plugin',
		} as const;
		let removed: readonly { readonly id: string }[] | undefined;
		agent['_syncClientCustomizations'] = async () => { };
		agent['_removeClientCustomizations'] = async (_entry, _clientId, customizations) => {
			removed = customizations;
		};

		await createSessionBackedChat(agent, chat, context, {
			workingDirectories: [URI.file('/repo/eager-customizations')],
			activeClient: { clientId: 'client-eager', tools: [], customizations: [plugin] },
		});
		const key = `${chat.toString()}\u0000client-eager`;
		const retained = agent['_activeClientHandles'].get(key)?.customizations;
		agent.removeActiveClient(chat, context, 'client-eager');
		await new Promise(resolve => setImmediate(resolve));

		assert.deepStrictEqual({
			retained: retained?.map(customization => customization.id),
			removed: removed?.map(customization => customization.id),
		}, {
			retained: ['plugin-eager'],
			removed: ['plugin-eager'],
		});
	});

	test('keeps artifact tools eager when native search support is unknown and executes dynamic tool calls', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const sessionUri = AgentSession.uri('codex', 'artifact-tools');
		const chat = URI.parse(buildDefaultChatUri(sessionUri));
		const folder = URI.file('/repo/artifact-tools');
		stateManager.createSession({
			resource: sessionUri.toString(),
			provider: 'codex',
			title: 'Artifacts',
			status: SessionStatus.Idle,
			createdAt: new Date(0).toISOString(),
			modifiedAt: new Date(0).toISOString(),
			defaultChat: buildDefaultChatUri(sessionUri.toString()),
		});
		let enabled = true;
		agent.setServerToolHost(new AgentServerToolHost(stateManager, [createArtifactServerToolGroup({
			isEnabled: () => enabled,
			persist: () => { },
		})]));
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);
		await createSessionBackedChat(agent, chat, hostChatContext(sessionUri, chat), {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'artifact-thread', cwd: folder.fsPath } } });
		await agent['_sessions'].get('artifact-tools')!.materializePromise;
		stateManager.dispatchServerAction(chat.toString(), chatTurnStarted('turn', 'Manage the recorded artifacts', new Date(0).toISOString()));

		let requestId = 9000;
		const call = async (tool: string, args: object = {}) => {
			const response = readNextMessage(peer.outbound);
			peer.push({
				id: ++requestId,
				method: 'item/tool/call',
				params: { threadId: 'artifact-thread', turnId: 'turn', callId: `call-${requestId}`, namespace: null, tool, arguments: args },
			});
			return (await response).result;
		};
		const added = await call(ArtifactServerToolName.AddArtifactOrReference, {
			items: [{ type: 'file', label: 'Report', isArtifact: true, uri: 'file:///repo/report.md' }],
		});
		const id = readSessionArtifacts(stateManager.getSessionState(sessionUri.toString())?._meta)[0].id;
		const listed = await call(ArtifactServerToolName.ListArtifactsAndReferences);
		const removed = await call(ArtifactServerToolName.RemoveArtifactOrReference, { id });
		enabled = false;
		const disabled = await call(ArtifactServerToolName.ListArtifactsAndReferences);

		assert.deepStrictEqual({
			deferrals: start.params.dynamicTools?.map(({ name, deferLoading }) => ({ name, deferLoading })),
			added,
			listed,
			removed,
			disabledSuccess: disabled?.success,
			remaining: readSessionArtifacts(stateManager.getSessionState(sessionUri.toString())?._meta),
		}, {
			deferrals: [
				{ name: ArtifactServerToolName.AddArtifactOrReference, deferLoading: undefined },
				{ name: ArtifactServerToolName.RemoveArtifactOrReference, deferLoading: undefined },
				{ name: ArtifactServerToolName.ListArtifactsAndReferences, deferLoading: undefined },
			],
			added: { contentItems: [{ type: 'inputText', text: `Added artifact: ${id}` }], success: true },
			listed: { contentItems: [{ type: 'inputText', text: `${id} (file, artifact) Report — file:///repo/report.md` }], success: true },
			removed: { contentItems: [{ type: 'inputText', text: `Removed artifact: ${id}` }], success: true },
			disabledSuccess: false,
			remaining: [],
		});
	});

	test('a peer chat\'s server-tool call uses its exact Agent Host chat channel', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const calls: { readonly method: 'requiresConfirmation' | 'executeTool'; readonly chatUri: string }[] = [];
		agent.setServerToolHost(createRecordingChatServerToolHost(calls));
		const peer = disposables.add(createTestPeer());
		connectPeer(agent, peer);

		const sessionUri = AgentSession.uri('codex', 'session-peer-tool');
		const sessionChat = URI.parse(buildDefaultChatUri(sessionUri));
		const peerChat = URI.parse(buildChatUri(sessionUri, 'peer-chat'));
		const folder = URI.file('/repo/peer-tool');
		const sessionContext = { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: sessionChat };
		const peerContext = { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(sessionUri), resource: peerChat };

		await createSessionBackedChat(agent, sessionChat, sessionContext, {
			workingDirectories: [folder],
			model: { id: COPILOT_TEST_MODEL },
		});
		const sessionStart = await readNextRequest(peer.outbound);
		peer.push({ id: sessionStart.id, result: { thread: { id: 'session-thread', cwd: folder.fsPath } } });
		await agent['_sessions'].get('session-peer-tool')!.materializePromise;

		// A peer chat under the same session config scope, but backed by
		// its own thread — the runtime this call resolves to is keyed
		// `codex:/peer-thread`, distinct from both the addressed session
		// (`sessionUri`) and the chat channel (`peerChat`).
		const creatingPeer = agent.chats.createChat(peerChat, peerContext, {
			model: { id: COPILOT_TEST_MODEL },
			workingDirectories: [folder],
			config: {},
		});
		const peerStart = await readNextRequest(peer.outbound);
		peer.push({ id: peerStart.id, result: { thread: { id: 'peer-thread', cwd: folder.fsPath } } });
		await creatingPeer;
		const peerEntry = agent['_sessions'].get('peer-thread')!;

		// Simulate the codex app-server invoking the host's server tool on
		// the peer runtime's own thread.
		const responding = readNextMessage(peer.outbound);
		peer.push({
			id: 9001,
			method: 'item/tool/call',
			params: { threadId: 'peer-thread', turnId: 'turn-irrelevant', callId: 'call-1', namespace: null, tool: PEER_TEST_TOOL_NAME, arguments: {} },
		});
		const response = await responding;

		assert.deepStrictEqual({
			peerRuntimeUri: peerEntry.sessionUri.toString(),
			calls,
			toolSucceeded: response.result?.success,
		}, {
			// The bug this guards against: the peer runtime's own
			// `codex:/<threadId>` identity — neither the addressed AH
			// session nor the chat channel — must never reach the host.
			peerRuntimeUri: AgentSession.uri('codex', 'peer-thread').toString(),
			calls: [
				{ method: 'requiresConfirmation', chatUri: peerChat.toString() },
				{ method: 'executeTool', chatUri: peerChat.toString() },
			],
			toolSucceeded: true,
		});
	});
});

suite('CodexAgent chat backing durability', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function connect(agent: CodexAgent, peer: ITestPeer): void {
		connectPeer(agent, peer);
		agent['_refreshSkillHookCustomizations'] = async () => { };
	}

	/**
	 * Provision a session, let its prewarmed `thread/start` land on
	 * `threadId`, and drive the first send so the session-scoped materialize
	 * receipt — the one carrying the refreshed chat backing — is emitted.
	 */
	async function materializeSession(agent: CodexAgent, peer: ITestPeer, session: URI, chat: URI, folder: URI, threadId: string): Promise<IAgentMaterializeChatEvent> {
		const receipts: IAgentMaterializeChatEvent[] = [];
		const listener = agent.onDidMaterializeChat(e => receipts.push(e));
		try {
			await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
				workingDirectories: [folder],
				model: { id: COPILOT_TEST_MODEL },
			});
			const start = await readNextRequest(peer.outbound);
			peer.push({ id: start.id, result: { thread: { id: threadId, cwd: folder.fsPath } } });
			await agent['_sessions'].get(AgentSession.id(session))!.materializePromise;

			const sending = agent.chats.sendMessage(chat, 'hello', [folder], undefined, 'turn-1', undefined, undefined, hostChatContext(session, chat));
			const turn = await readNextRequest(peer.outbound);
			peer.push({ id: turn.id, result: {} });
			await sending;
			// The overlay write that records the thread id is fire-and-forget.
			await new Promise(resolve => setImmediate(resolve));
			assert.strictEqual(receipts.length, 1);
			return receipts[0];
		} finally {
			listener.dispose();
		}
	}

	test('a thread started on a replaced app-server is resumed before its first turn', async () => {
		const agent = await createAgent(disposables);
		const firstPeer = disposables.add(createTestPeer());
		const secondPeer = disposables.add(createTestPeer());
		connect(agent, firstPeer);
		const firstConnection = agent['_connection'];
		assert.strictEqual(firstConnection.kind, 'ready');
		const session = AgentSession.uri('codex', 'start-response-reconnect-session');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/start-response-reconnect');

		try {
			await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
				workingDirectories: [folder],
				model: { id: COPILOT_TEST_MODEL },
			});
			const entry = agent['_sessions'].get(AgentSession.id(session))!;
			const materializing = agent['_materializeIfNeeded'](entry, session, false);
			const start = await readNextRequest(firstPeer.outbound);
			assert.strictEqual(start.method, 'thread/start');

			// The old process can finish a request after connection ownership has
			// moved. Its thread exists durably, but it is not loaded in the new one.
			connect(agent, secondPeer);
			firstPeer.push({ id: start.id, result: { thread: { id: 'start-response-reconnect-thread', cwd: folder.fsPath } } });
			await materializing;
			assert.strictEqual(entry.needsResume, true);

			const sending = agent.chats.sendMessage(chat, 'first turn', [folder], undefined, 'turn-1', undefined, undefined, hostChatContext(session, chat));
			const resume = await readNextRequest(secondPeer.outbound);
			assert.strictEqual(resume.method, 'thread/resume');
			secondPeer.push({ id: resume.id, result: { thread: { id: 'start-response-reconnect-thread', cwd: folder.fsPath }, cwd: folder.fsPath } });
			const inventory = await readNextRequest(secondPeer.outbound);
			assert.strictEqual(inventory.method, 'mcpServerStatus/list');
			secondPeer.push({ id: inventory.id, result: { data: [], nextCursor: null } });
			const turn = await readNextRequest(secondPeer.outbound);
			assert.strictEqual(turn.method, 'turn/start');
			secondPeer.push({ id: turn.id, result: {} });
			await sending;

			assert.deepStrictEqual({
				resumeThreadId: resume.params.threadId,
				turnThreadId: turn.params.threadId,
				needsResume: entry.needsResume,
			}, {
				resumeThreadId: 'start-response-reconnect-thread',
				turnThreadId: 'start-response-reconnect-thread',
				needsResume: false,
			});
		} finally {
			if (firstConnection.kind === 'ready') {
				firstConnection.client.dispose();
			}
			firstPeer.dispose();
			secondPeer.dispose();
		}
	});

	test('a replacement app-server resumes materialized sessions before their next turn', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore: createTestSessionStore() });
		const firstPeer = disposables.add(createTestPeer());
		const secondPeer = disposables.add(createTestPeer());
		connect(agent, firstPeer);
		const session = AgentSession.uri('codex', 'reconnect-session');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/reconnect');

		await materializeSession(agent, firstPeer, session, chat, folder, 'reconnect-thread');
		const lostConnection = agent['_connection'];
		assert.strictEqual(lostConnection.kind, 'ready');
		agent['_handleConnectionLost'](lostConnection as never, agent['_connectionGeneration']);

		const restored = agent['_sessions'].get(AgentSession.id(session))!;
		assert.deepStrictEqual({
			connection: agent['_connection'].kind,
			needsResume: restored.needsResume,
			currentTurnId: restored.currentTurnId,
		}, {
			connection: 'idle',
			needsResume: true,
			currentTurnId: undefined,
		});

		connect(agent, secondPeer);
		const sending = agent.chats.sendMessage(chat, 'after reconnect', [folder], undefined, 'turn-2', undefined, undefined, hostChatContext(session, chat));
		const resume = await readNextRequest(secondPeer.outbound);
		assert.strictEqual(resume.method, 'thread/resume');
		secondPeer.push({ id: resume.id, result: { thread: { id: 'reconnect-thread', cwd: folder.fsPath }, cwd: folder.fsPath } });
		const inventory = await readNextRequest(secondPeer.outbound);
		assert.strictEqual(inventory.method, 'mcpServerStatus/list');
		secondPeer.push({ id: inventory.id, result: { data: [], nextCursor: null } });
		const turn = await readNextRequest(secondPeer.outbound);
		secondPeer.push({ id: turn.id, result: {} });
		await sending;

		assert.deepStrictEqual({
			resumeThreadId: resume.params.threadId,
			turn: { method: turn.method, threadId: turn.params.threadId },
			needsResume: restored.needsResume,
		}, {
			resumeThreadId: 'reconnect-thread',
			turn: { method: 'turn/start', threadId: 'reconnect-thread' },
			needsResume: false,
		});
	});

	test('drops thread history returned by a replaced app-server', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true });
		const firstPeer = disposables.add(createTestPeer());
		const secondPeer = disposables.add(createTestPeer());
		connect(agent, firstPeer);
		const firstConnection = agent['_connection'];
		assert.strictEqual(firstConnection.kind, 'ready');
		const session = AgentSession.uri('codex', 'stale-history-session');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/stale-history');

		try {
			await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
				workingDirectories: [folder],
				model: { id: COPILOT_TEST_MODEL },
			});
			const entry = agent['_sessions'].get(AgentSession.id(session))!;
			entry.threadId = 'stale-history-thread';
			entry.needsResume = false;
			agent['_sessionIdByThreadId'].set(entry.threadId, entry.sessionId);

			const reading = agent['_readSession'](session, true);
			const staleMetadataRead = await readNextRequest(firstPeer.outbound);
			assert.strictEqual(staleMetadataRead.method, 'thread/read');
			firstPeer.push({
				id: staleMetadataRead.id,
				result: { thread: { id: entry.threadId, cwd: folder.fsPath, historyMode: 'legacy', turns: [] } },
			});
			const staleHistoryRead = await readNextRequest(firstPeer.outbound);
			assert.strictEqual(staleHistoryRead.method, 'thread/read');
			connect(agent, secondPeer);
			firstPeer.push({
				id: staleHistoryRead.id,
				result: { thread: { id: entry.threadId, cwd: folder.fsPath, historyMode: 'legacy', turns: [{ id: 'stale-turn' }] } },
			});
			const currentMetadataRead = await readNextRequest(secondPeer.outbound);
			assert.strictEqual(currentMetadataRead.method, 'thread/read');
			secondPeer.push({
				id: currentMetadataRead.id,
				result: { thread: { id: entry.threadId, cwd: folder.fsPath, historyMode: 'legacy', turns: [] } },
			});
			const currentHistoryRead = await readNextRequest(secondPeer.outbound);
			assert.strictEqual(currentHistoryRead.method, 'thread/read');
			secondPeer.push({
				id: currentHistoryRead.id,
				result: { thread: { id: entry.threadId, cwd: folder.fsPath, historyMode: 'legacy', turns: [{ id: 'current-turn' }] } },
			});

			assert.deepStrictEqual((await reading)?.thread.turns?.map(turn => turn.id), ['current-turn']);
		} finally {
			if (firstConnection.kind === 'ready') {
				firstConnection.client.dispose();
			}
			firstPeer.dispose();
			secondPeer.dispose();
		}
	});

	test('a disconnect during thread/resume retries on the replacement app-server', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore: createTestSessionStore() });
		const firstPeer = disposables.add(createTestPeer());
		const secondPeer = disposables.add(createTestPeer());
		const thirdPeer = disposables.add(createTestPeer());
		connect(agent, firstPeer);
		const session = AgentSession.uri('codex', 'resume-request-reconnect-session');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/resume-request-reconnect');

		await materializeSession(agent, firstPeer, session, chat, folder, 'resume-request-reconnect-thread');
		const firstConnection = agent['_connection'];
		assert.strictEqual(firstConnection.kind, 'ready');
		agent['_handleConnectionLost'](firstConnection as never, agent['_connectionGeneration']);
		connect(agent, secondPeer);

		const sending = agent.chats.sendMessage(chat, 'retry resume', [folder], undefined, 'turn-2', undefined, undefined, hostChatContext(session, chat));
		const interruptedResume = await readNextRequest(secondPeer.outbound);
		assert.strictEqual(interruptedResume.method, 'thread/resume');
		const secondConnection = agent['_connection'];
		assert.strictEqual(secondConnection.kind, 'ready');
		agent['_handleConnectionLost'](secondConnection as never, agent['_connectionGeneration']);
		connect(agent, thirdPeer);

		const retriedResume = await readNextRequest(thirdPeer.outbound);
		assert.strictEqual(retriedResume.method, 'thread/resume');
		thirdPeer.push({ id: retriedResume.id, result: { thread: { id: 'resume-request-reconnect-thread', cwd: folder.fsPath }, cwd: folder.fsPath } });
		const inventory = await readNextRequest(thirdPeer.outbound);
		assert.strictEqual(inventory.method, 'mcpServerStatus/list');
		thirdPeer.push({ id: inventory.id, result: { data: [], nextCursor: null } });
		const turn = await readNextRequest(thirdPeer.outbound);
		assert.strictEqual(turn.method, 'turn/start');
		thirdPeer.push({ id: turn.id, result: {} });
		await sending;

		assert.deepStrictEqual({
			interrupted: interruptedResume.params.threadId,
			retried: retriedResume.params.threadId,
			turn: turn.params.threadId,
		}, {
			interrupted: 'resume-request-reconnect-thread',
			retried: 'resume-request-reconnect-thread',
			turn: 'resume-request-reconnect-thread',
		});
	});

	test('a send carries a replacement connection forward after resuming on it', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore: createTestSessionStore() });
		const firstPeer = disposables.add(createTestPeer());
		const secondPeer = disposables.add(createTestPeer());
		connect(agent, firstPeer);
		const session = AgentSession.uri('codex', 'mid-send-reconnect-session');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/mid-send-reconnect');

		await materializeSession(agent, firstPeer, session, chat, folder, 'mid-send-reconnect-thread');
		const buildCustomizationLaunch = agent['_buildCustomizationLaunch'].bind(agent);
		let replaceDuringNextBuild = true;
		agent['_buildCustomizationLaunch'] = async entry => {
			const result = await buildCustomizationLaunch(entry);
			if (replaceDuringNextBuild) {
				replaceDuringNextBuild = false;
				const lostConnection = agent['_connection'];
				assert.strictEqual(lostConnection.kind, 'ready');
				agent['_handleConnectionLost'](lostConnection as never, agent['_connectionGeneration']);
				connect(agent, secondPeer);
			}
			return result;
		};

		const sending = agent.chats.sendMessage(chat, 'after mid-send reconnect', [folder], undefined, 'turn-2', undefined, undefined, hostChatContext(session, chat));
		const resume = await readNextRequest(secondPeer.outbound);
		assert.strictEqual(resume.method, 'thread/resume');
		secondPeer.push({ id: resume.id, result: { thread: { id: 'mid-send-reconnect-thread', cwd: folder.fsPath }, cwd: folder.fsPath } });
		const inventory = await readNextRequest(secondPeer.outbound);
		secondPeer.push({ id: inventory.id, result: { data: [], nextCursor: null } });
		const turn = await readNextRequest(secondPeer.outbound);
		secondPeer.push({ id: turn.id, result: {} });
		await sending;

		assert.deepStrictEqual({
			resume: { method: resume.method, threadId: resume.params.threadId },
			turn: { method: turn.method, threadId: turn.params.threadId },
		}, {
			resume: { method: 'thread/resume', threadId: 'mid-send-reconnect-thread' },
			turn: { method: 'turn/start', threadId: 'mid-send-reconnect-thread' },
		});
	});

	test('a disconnect after turn/start is sent finalizes the turn exactly once', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore: createTestSessionStore() });
		const peer = disposables.add(createTestPeer());
		connect(agent, peer);
		const session = AgentSession.uri('codex', 'disconnect-during-turn-start');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/disconnect-during-turn-start');

		await materializeSession(agent, peer, session, chat, folder, 'disconnect-during-turn-start-thread');
		const signals: AgentSignal[] = [];
		const listener = agent.onDidChatProgress(signal => signals.push(signal));
		try {
			const sending = agent.chats.sendMessage(chat, 'disconnect now', [folder], undefined, 'turn-2', undefined, undefined, hostChatContext(session, chat));
			const turn = await readNextRequest(peer.outbound);
			assert.strictEqual(turn.method, 'turn/start');
			const lostConnection = agent['_connection'];
			assert.strictEqual(lostConnection.kind, 'ready');
			agent['_handleConnectionLost'](lostConnection as never, agent['_connectionGeneration']);
			await sending;
		} finally {
			listener.dispose();
		}

		assert.deepStrictEqual(signals.flatMap(signal => signal.kind === 'action'
			? [{ type: signal.action.type, errorType: signal.action.type === ActionType.ChatError ? signal.action.part.error.errorType : undefined }]
			: []), [
			{ type: ActionType.ChatError, errorType: 'CodexDisconnected' },
			{ type: ActionType.ChatTurnComplete, errorType: undefined },
		]);
	});

	test('a late interrupted turn completion preserves the replacement turn identity', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore: createTestSessionStore() });
		const peer = disposables.add(createTestPeer());
		connect(agent, peer);
		const connection = agent['_connection'];
		assert.ok(connection.kind === 'ready');
		peer.disposables.add(connection.client.onNotification('turn/started', params => agent['_dispatchByThread'](params.threadId, session => agent['_handleTurnStartedNotification'](session, params))));
		peer.disposables.add(connection.client.onNotification('turn/completed', params => agent['_dispatchTurnCompleted'](params)));
		const session = AgentSession.uri('codex', 'cancel-replace-session');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/cancel-replace');
		const threadId = 'cancel-replace-thread';
		const signals: AgentSignal[] = [];
		const completed = new DeferredPromise<void>();
		disposables.add(agent.onDidChatProgress(signal => {
			signals.push(signal);
			if (signal.kind === 'action' && signal.action.type === ActionType.ChatTurnComplete && signal.action.turnId === 'turn-2') {
				completed.complete();
			}
		}));

		await materializeSession(agent, peer, session, chat, folder, threadId);
		const appTurn = { id: 'app-turn-1', items: [], itemsView: 'notLoaded', status: 'inProgress', error: null, startedAt: 1, completedAt: null, durationMs: null };
		peer.push({ method: 'turn/started', params: { threadId, turn: appTurn } });
		const interruptRequest = readNextRequest(peer.outbound);
		const aborting = agent.chats.abort(chat, session);
		const interrupt = await interruptRequest;
		assert.strictEqual(interrupt.method, 'turn/interrupt');
		// Codex acknowledges the interrupt before publishing turn/completed.
		peer.push({ id: interrupt.id, result: {} });
		await aborting;

		const sending = agent.chats.sendMessage(chat, 'replacement', [folder], undefined, 'turn-2', undefined, undefined, session);
		const replacement = await readNextRequest(peer.outbound);
		assert.strictEqual(replacement.method, 'turn/start');
		peer.push({ method: 'turn/completed', params: { threadId, turn: { ...appTurn, status: 'interrupted', completedAt: 2, durationMs: 1000 } } });
		peer.push({ method: 'turn/started', params: { threadId, turn: { ...appTurn, id: 'app-turn-2' } } });
		peer.push({ id: replacement.id, result: {} });
		await sending;
		peer.push({ method: 'turn/completed', params: { threadId, turn: { ...appTurn, id: 'app-turn-2', status: 'completed', completedAt: 3, durationMs: 1000 } } });
		await completed.p;

		assert.deepStrictEqual(signals.flatMap(signal => signal.kind === 'action'
			&& (signal.action.type === ActionType.ChatTurnCancelled || signal.action.type === ActionType.ChatTurnComplete)
			? [{ type: signal.action.type, turnId: signal.action.turnId }]
			: []), [
			{ type: ActionType.ChatTurnCancelled, turnId: 'turn-1' },
			{ type: ActionType.ChatTurnComplete, turnId: 'turn-2' },
		]);
	});

	test('passive archive changes use one-off connections without activating Codex', async () => {
		const agent = await createAgent(disposables);
		const archivePeer = disposables.add(createTestPeer());
		const unarchivePeer = disposables.add(createTestPeer());

		const session = AgentSession.uri('codex', 'idle-archive-session');
		const chat = URI.parse(buildDefaultChatUri(session));
		await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
			workingDirectories: [URI.file('/repo/idle-archive')],
			model: { id: COPILOT_TEST_MODEL },
		});
		const entry = agent['_sessions'].get(AgentSession.id(session))!;
		entry.threadId = 'idle-archive-thread';
		agent['_sessionIdByThreadId'].set(entry.threadId, entry.sessionId);
		agent['_activated'] = false;
		agent['_connection'] = { kind: 'idle' };

		const peers = [archivePeer, unarchivePeer];
		const disposed: string[] = [];
		let connectionStarts = 0;
		agent['_startRawConnection'] = async () => {
			const peer = peers[connectionStarts++];
			return {
				client: new CodexAppServerClient(peer.transport),
				proxyHandle: { dispose: () => disposed.push(`proxy-${connectionStarts}`) },
				child: { kill: () => { disposed.push(`child-${connectionStarts}`); return true; } },
			} as never;
		};

		const archiving = agent.onArchivedChanged(session, true);
		const archive = await readNextRequest(archivePeer.outbound);
		archivePeer.push({ id: archive.id, result: {} });
		await archiving;

		const unarchiving = agent.onArchivedChanged(session, false);
		const unarchive = await readNextRequest(unarchivePeer.outbound);
		unarchivePeer.push({ id: unarchive.id, result: {} });
		await unarchiving;

		assert.deepStrictEqual({
			connectionStarts,
			activated: agent['_activated'],
			connection: agent['_connection'].kind,
			disposed,
			requests: [
				{ method: archive.method, threadId: archive.params.threadId },
				{ method: unarchive.method, threadId: unarchive.params.threadId },
			],
		}, {
			connectionStarts: 2,
			activated: false,
			connection: 'idle',
			disposed: ['proxy-1', 'child-1', 'proxy-2', 'child-2'],
			requests: [
				{ method: 'thread/archive', threadId: 'idle-archive-thread' },
				{ method: 'thread/unarchive', threadId: 'idle-archive-thread' },
			],
		});
	});

	test('passive archive resolves a discovered thread from the session URI when no overlay exists', async () => {
		const agent = await createAgent(disposables);
		const peer = disposables.add(createTestPeer());
		const session = AgentSession.uri('codex', 'cold-discovered-thread');
		agent['_activated'] = false;
		agent['_connection'] = { kind: 'idle' };
		let connectionStarts = 0;
		agent['_startRawConnection'] = async () => {
			connectionStarts++;
			return {
				client: new CodexAppServerClient(peer.transport),
				proxyHandle: { dispose() { } },
				child: { kill: () => true },
			} as never;
		};

		const archiving = agent.onArchivedChanged(session, true);
		const request = await readNextRequest(peer.outbound);
		peer.push({ id: request.id, result: {} });
		await archiving;

		assert.deepStrictEqual({
			connectionStarts,
			method: request.method,
			threadId: request.params.threadId,
			activated: agent['_activated'],
			connection: agent['_connection'].kind,
		}, {
			connectionStarts: 1,
			method: 'thread/archive',
			threadId: 'cold-discovered-thread',
			activated: false,
			connection: 'idle',
		});
	});

	test('materializeChat advertises server tools for an already-restored runtime', async () => {
		const agent = await createAgent(disposables);
		const session = AgentSession.uri('codex', 'existing-restore-advertise');
		const chat = URI.parse(buildDefaultChatUri(session));
		const context = hostChatContext(session, chat);
		const created = await createSessionBackedChat(agent, chat, context);
		const entry = agent['_sessions'].get(AgentSession.id(session))!;
		assert.strictEqual(entry.serverToolsAdvertisement, undefined);
		const advertised: string[] = [];
		agent.setServerToolHost(createRecordingServerToolHost(advertised));

		await agent.materializeChat(chat, context, created.providerData);

		assert.deepStrictEqual({ advertised, serverToolsAdvertisement: entry.serverToolsAdvertisement }, {
			advertised: [session.toString()],
			serverToolsAdvertisement: session.toString(),
		});
	});

	test('materializeChat rejects missing peer and corrupt default providerData', async () => {
		const agent = await createAgent(disposables);
		const session = AgentSession.uri('codex', 'invalid-backing');
		const peer = URI.parse(buildChatUri(session, 'peer'));
		const defaultChat = URI.parse(buildDefaultChatUri(session));

		const missingPeer = await agent.materializeChat(peer, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(session), resource: peer }, undefined);
		const corruptDefault = await agent.materializeChat(defaultChat, hostChatContext(session, defaultChat), '{');

		assert.deepStrictEqual({
			missingPeer,
			corruptDefault,
			sessions: [...agent['_sessions'].keys()],
		}, {
			missingPeer: undefined,
			corruptDefault: undefined,
			sessions: [],
		});
	});

	for (const { name, code, message, errorType, lateResume } of [
		{ name: 'writer lock', code: -32600, message: 'thread locked-thread already has an active writer', errorType: 'CodexThreadInUse' },
		{ name: 'late writer lock', code: -32600, message: 'thread locked-thread already has an active writer', errorType: 'CodexThreadInUse', lateResume: true },
		{ name: 'unrelated invalid request', code: -32600, message: 'thread not found: locked-thread', errorType: 'CodexResumeFailed' },
		{ name: 'different error code', code: -32603, message: 'thread locked-thread already has an active writer', errorType: 'CodexResumeFailed' },
		{ name: 'different thread', code: -32600, message: 'thread another-thread already has an active writer', errorType: 'CodexResumeFailed' },
		{ name: 'changed error wording', code: -32600, message: 'thread locked-thread already has an active writer; retry later', errorType: 'CodexResumeFailed' },
	]) {
		test(`classifies a resume failure (${name}) without starting or replacing the thread`, async () => {
			const agent = await createAgent(disposables);
			const peer = disposables.add(createTestPeer());
			connect(agent, peer);
			const session = AgentSession.uri('codex', 'resume-error-session');
			const chat = URI.parse(buildDefaultChatUri(session));
			const context = hostChatContext(session, chat);
			const folder = URI.file('/repo/resume-error');
			await createSessionBackedChat(agent, chat, context, { workingDirectories: [folder], model: { id: COPILOT_TEST_MODEL } });
			const entry = agent['_sessions'].get(AgentSession.id(session))!;
			entry.threadId = 'locked-thread';
			entry.needsResume = true;
			entry.firstTurnSent = true;
			entry.codexTurnIdByHostTurnId.set('prior-host-turn', 'prior-codex-turn');
			agent['_sessionIdByThreadId'].set(entry.threadId, entry.sessionId);
			const signals: AgentSignal[] = [];
			disposables.add(agent.onDidChatProgress(signal => signals.push(signal)));
			const requests: string[] = [];
			peer.outbound.on('data', chunk => requests.push((JSON.parse(chunk.toString()) as ITestWireRequest).method));

			const sending = agent.chats.sendMessage(chat, 'continue', [folder], undefined, 'blocked-turn', undefined, undefined, context);
			const unsubscribe = await readNextRequest(peer.outbound);
			peer.push({ id: unsubscribe.id, result: {} });
			let resume = await readNextRequest(peer.outbound);
			if (lateResume) {
				peer.push({ id: resume.id, result: { thread: { id: entry.threadId, cwd: folder.fsPath }, cwd: folder.fsPath } });
				const inventory = await readNextRequest(peer.outbound);
				entry.materializedCustomizationsSig = 'changed-before-turn';
				peer.push({ id: inventory.id, result: { data: [], nextCursor: null } });
				const unsubscribe = await readNextRequest(peer.outbound);
				peer.push({ id: unsubscribe.id, result: {} });
				resume = await readNextRequest(peer.outbound);
			}
			peer.push({ id: resume.id, error: { code, message } });
			await sending;

			assert.deepStrictEqual({
				requests,
				threadId: resume.params.threadId,
				backingThread: entry.threadId,
				needsResume: entry.needsResume,
				turnMappings: [...entry.codexTurnIdByHostTurnId],
				actions: signals.flatMap(signal => signal.kind === 'action'
					? [{ chat: signal.resource.toString(), action: signal.action }]
					: []),
			}, {
				requests: lateResume ? ['thread/unsubscribe', 'thread/resume', 'mcpServerStatus/list', 'thread/unsubscribe', 'thread/resume'] : ['thread/unsubscribe', 'thread/resume'],
				threadId: 'locked-thread',
				backingThread: 'locked-thread',
				needsResume: true,
				turnMappings: [['prior-host-turn', 'prior-codex-turn']],
				actions: [
					{ chat: chat.toString(), action: { type: ActionType.ChatError, turnId: 'blocked-turn', duration: 0, part: { kind: ResponsePartKind.Error, error: { errorType, message } } } },
					{ chat: chat.toString(), action: chatTurnComplete('blocked-turn', 0) },
				],
			});
		});
	}

	for (const peerChat of [false, true]) {
		test(`chat preparation unarchives an externally archived ${peerChat ? 'peer' : 'default'} thread without starting a turn`, async () => {
			const agent = await createAgent(disposables);
			const peer = disposables.add(createTestPeer());
			connect(agent, peer);
			const session = AgentSession.uri('codex', 'prepare-archived-session');
			const chat = URI.parse(peerChat ? buildChatUri(session, 'peer') : buildDefaultChatUri(session));
			const context = hostChatContext(session, chat);
			if (peerChat) {
				// A peer has a backing of its own: it is restored from the provider data the host recorded for it.
				await agent.materializeChat(chat, context, JSON.stringify({ sessionId: 'prepare-archived-peer', model: { id: COPILOT_TEST_MODEL } }));
			} else {
				await createSessionBackedChat(agent, chat, context, { workingDirectories: [URI.file('/repo')], model: { id: COPILOT_TEST_MODEL } });
			}
			const entry = agent['_sessions'].get(agent['_sessionIdByChatUri'].get(chat.toString())!)!;
			entry.workingDirectory ??= URI.file('/repo');
			entry.threadId = 'archived-thread';
			entry.needsResume = true;
			entry.firstTurnSent = true;
			entry.hasNativeHistory = false;
			entry.codexTurnIdByHostTurnId.set('prior-host-turn', 'prior-codex-turn');
			const actions: AgentSignal[] = [];
			disposables.add(agent.onDidChatProgress(signal => actions.push(signal)));
			const requests: { method: string; threadId: string | undefined }[] = [];
			let archived = true;
			peer.outbound.on('data', (chunk: Buffer) => {
				const request = JSON.parse(chunk.toString()) as ITestWireRequest;
				requests.push({ method: request.method, threadId: request.params.threadId });
				if (request.method === 'thread/resume' && archived) {
					peer.push({ id: request.id, error: { code: -32600, message: 'session archived-thread is archived. Run `codex unarchive archived-thread` to unarchive it first.' } });
				} else if (request.method === 'thread/unarchive') {
					archived = false;
					peer.push({ id: request.id, result: { thread: { id: entry.threadId } } });
				} else if (request.method === 'thread/resume') {
					peer.push({ id: request.id, result: { thread: { id: entry.threadId, cwd: '/repo' }, cwd: '/repo' } });
				} else {
					peer.push({ id: request.id, result: { data: [], nextCursor: null } });
				}
			});

			const result = await agent.chats.prepareChat!(chat, context);
			await agent.chats.prepareChat!(chat, context);

			assert.deepStrictEqual({ result, requests, actions, threadId: entry.threadId, needsResume: entry.needsResume, turnMappings: [...entry.codexTurnIdByHostTurnId] }, {
				result: {},
				requests: [
					{ method: 'thread/resume', threadId: 'archived-thread' },
					{ method: 'thread/unarchive', threadId: 'archived-thread' },
					{ method: 'thread/resume', threadId: 'archived-thread' },
					{ method: 'mcpServerStatus/list', threadId: 'archived-thread' },
				],
				actions: [], threadId: 'archived-thread', needsResume: false, turnMappings: [['prior-host-turn', 'prior-codex-turn']],
			});
		});
	}

	for (const scenario of [
		{ name: 'an unrelated invalid request', resumeError: { code: -32600, message: 'session another-thread is archived.' }, methods: ['thread/resume'] },
		{ name: 'an unrelated error code', resumeError: { code: -32603, message: 'session archived-thread is archived.' }, methods: ['thread/resume'] },
		{ name: 'a failed unarchive', unarchiveError: { code: -32603, message: 'Unarchive failed' }, methods: ['thread/resume', 'thread/unarchive'] },
		{ name: 'a failed resume after unarchive', methods: ['thread/resume', 'thread/unarchive', 'thread/resume'] },
	]) {
		test(`chat preparation preserves ${scenario.name} for Retry without looping`, async () => {
			const agent = await createAgent(disposables);
			const peer = disposables.add(createTestPeer());
			connect(agent, peer);
			const session = AgentSession.uri('codex', 'prepare-archive-error');
			const chat = URI.parse(buildDefaultChatUri(session));
			const context = hostChatContext(session, chat);
			await createSessionBackedChat(agent, chat, context, { workingDirectories: [URI.file('/repo')], model: { id: COPILOT_TEST_MODEL } });
			const entry = agent['_sessions'].get(AgentSession.id(session))!;
			entry.threadId = 'archived-thread';
			entry.needsResume = true;
			entry.firstTurnSent = true;
			entry.hasNativeHistory = false;
			const resumeError = scenario.resumeError ?? { code: -32600, message: 'session archived-thread is archived. Run `codex unarchive archived-thread` to unarchive it first.' };
			const methods: string[] = [];
			peer.outbound.on('data', (chunk: Buffer) => {
				const request = JSON.parse(chunk.toString()) as ITestWireRequest;
				methods.push(request.method);
				const error = request.method === 'thread/unarchive' ? scenario.unarchiveError : resumeError;
				peer.push(error ? { id: request.id, error } : { id: request.id, result: { thread: { id: entry.threadId } } });
			});

			await assert.rejects(agent.chats.prepareChat!(chat, context), { message: (scenario.unarchiveError ?? resumeError).message });

			assert.deepStrictEqual({ methods, threadId: entry.threadId, needsResume: entry.needsResume }, {
				methods: scenario.methods, threadId: 'archived-thread', needsResume: true,
			});
		});
	}

	test('chat preparation detects a writer lock before sending and retries without starting a turn', async () => {
		const agent = await createAgent(disposables);
		const peer = disposables.add(createTestPeer());
		connect(agent, peer);
		const session = AgentSession.uri('codex', 'prepare-session');
		const chat = URI.parse(buildDefaultChatUri(session));
		const context = hostChatContext(session, chat);
		await createSessionBackedChat(agent, chat, context, { workingDirectories: [URI.file('/repo')], model: { id: COPILOT_TEST_MODEL } });
		const entry = agent['_sessions'].get(AgentSession.id(session))!;
		entry.threadId = 'locked-thread';
		entry.needsResume = true;
		entry.firstTurnSent = true;
		entry.hasNativeHistory = false;
		const actions: AgentSignal[] = [];
		disposables.add(agent.onDidChatProgress(signal => actions.push(signal)));
		const requests: string[] = [];
		peer.outbound.on('data', chunk => requests.push((JSON.parse(chunk.toString()) as ITestWireRequest).method));
		const preparing = agent.chats.prepareChat!(chat, context);
		const resume = await readNextRequest(peer.outbound);
		peer.push({ id: resume.id, error: { code: -32600, message: 'thread locked-thread already has an active writer' } });
		const blocked = await preparing;
		const stillNeedsResume = entry.needsResume;
		const retry = agent.chats.prepareChat!(chat, context);
		const resumed = await readNextRequest(peer.outbound);
		peer.push({ id: resumed.id, result: { thread: { id: entry.threadId, cwd: '/repo' }, cwd: '/repo' } });
		const inventory = await readNextRequest(peer.outbound);
		peer.push({ id: inventory.id, result: { data: [], nextCursor: null } });
		const ready = await retry;
		assert.deepStrictEqual({ blocked, stillNeedsResume, ready, requests, actions, threadId: entry.threadId, needsResume: entry.needsResume }, {
			blocked: { error: { errorType: 'CodexThreadInUse', message: 'thread locked-thread already has an active writer' } },
			stillNeedsResume: true, ready: {}, requests: ['thread/resume', 'thread/resume', 'mcpServerStatus/list'], actions: [], threadId: 'locked-thread', needsResume: false,
		});
	});

	for (const loaded of [true, false]) {
		test(`preparing a chat with pending customization changes ${loaded ? 'keeps its loaded thread' : 'checks writer ownership when unloaded'}`, async () => {
			const agent = await createAgent(disposables);
			const peer = disposables.add(createTestPeer());
			connect(agent, peer);
			const session = AgentSession.uri('codex', 'prepare-pending-customizations');
			const chat = URI.parse(buildDefaultChatUri(session));
			const context = hostChatContext(session, chat);
			await createSessionBackedChat(agent, chat, context, { workingDirectories: [URI.file('/repo')], model: { id: COPILOT_TEST_MODEL } });
			const entry = agent['_sessions'].get(AgentSession.id(session))!;
			entry.threadId = 'existing-thread';
			entry.firstTurnSent = true;
			entry.hasNativeHistory = false;
			agent['_markSessionForReload'](entry);
			const requests: string[] = [];
			const error = { code: -32600, message: 'thread existing-thread already has an active writer' };
			peer.outbound.on('data', (chunk: Buffer) => {
				const request = JSON.parse(chunk.toString()) as ITestWireRequest;
				requests.push(request.method);
				if (request.method === 'thread/read') {
					peer.push({ id: request.id, result: { thread: { id: entry.threadId, status: { type: loaded ? 'idle' : 'notLoaded' } } } });
				} else if (request.method === 'thread/resume') {
					peer.push({ id: request.id, error });
				} else {
					peer.push({ id: request.id, result: {} });
				}
			});

			const result = await agent.chats.prepareChat!(chat, context);

			assert.deepStrictEqual({ result, requests, needsResume: entry.needsResume, unsubscribeBeforeResume: entry.unsubscribeBeforeResume }, {
				result: loaded ? {} : { error: { errorType: 'CodexThreadInUse', message: error.message } },
				requests: loaded ? ['thread/read'] : ['thread/read', 'thread/unsubscribe', 'thread/resume'],
				needsResume: true,
				unsubscribeBeforeResume: true,
			});
		});
	}

	test('preparing a fresh chat leaves its native backing lazy', async () => {
		const agent = await createAgent(disposables);
		const session = AgentSession.uri('codex', 'prepare-new-session');
		const chat = URI.parse(buildDefaultChatUri(session));
		const context = hostChatContext(session, chat);
		await createSessionBackedChat(agent, chat, context);
		const result = await agent.chats.prepareChat!(chat, context);
		assert.deepStrictEqual({ result, threadId: agent['_sessions'].get(AgentSession.id(session))?.threadId }, { result: {}, threadId: undefined });
	});

	test('a new send after a writer lock resumes the same thread and submits the prompt once', async () => {
		const agent = await createAgent(disposables);
		const peer = disposables.add(createTestPeer());
		connect(agent, peer);
		const session = AgentSession.uri('codex', 'handoff-session');
		const chat = URI.parse(buildDefaultChatUri(session));
		const context = hostChatContext(session, chat);
		const folder = URI.file('/repo/handoff');
		await createSessionBackedChat(agent, chat, context, { workingDirectories: [folder], model: { id: COPILOT_TEST_MODEL } });
		const entry = agent['_sessions'].get(AgentSession.id(session))!;
		entry.threadId = 'handoff-thread';
		entry.needsResume = true;
		entry.firstTurnSent = true;
		entry.codexTurnIdByHostTurnId.set('prior-host-turn', 'prior-codex-turn');
		agent['_sessionIdByThreadId'].set(entry.threadId, entry.sessionId);
		const requests: string[] = [];
		peer.outbound.on('data', chunk => requests.push((JSON.parse(chunk.toString()) as ITestWireRequest).method));
		const attachments = [{ type: MessageAttachmentKind.Simple, label: 'Context', modelRepresentation: 'Keep this context' }] as const;

		const blocked = agent.chats.sendMessage(chat, 'continue', [folder], attachments, 'blocked-turn', undefined, undefined, context);
		const blockedUnsubscribe = await readNextRequest(peer.outbound);
		peer.push({ id: blockedUnsubscribe.id, result: {} });
		const blockedResume = await readNextRequest(peer.outbound);
		peer.push({ id: blockedResume.id, error: { code: -32600, message: 'thread handoff-thread already has an active writer' } });
		await blocked;
		const sending = agent.chats.sendMessage(chat, 'continue', [folder], attachments, 'new-turn', undefined, undefined, context);
		const unsubscribe = await readNextRequest(peer.outbound);
		peer.push({ id: unsubscribe.id, result: {} });
		const resume = await readNextRequest(peer.outbound);
		peer.push({ id: resume.id, result: { thread: { id: entry.threadId, cwd: folder.fsPath }, cwd: folder.fsPath } });
		const inventory = await readNextRequest(peer.outbound);
		peer.push({ id: inventory.id, result: { data: [], nextCursor: null } });
		const turn = await readNextRequest(peer.outbound);
		peer.push({ id: turn.id, result: {} });
		await sending;

		assert.deepStrictEqual({
			requests,
			threadIds: [blockedResume.params.threadId, resume.params.threadId, turn.params.threadId],
			input: turn.params.input,
			needsResume: entry.needsResume,
			priorTurn: entry.codexTurnIdByHostTurnId.get('prior-host-turn'),
		}, {
			requests: ['thread/unsubscribe', 'thread/resume', 'thread/unsubscribe', 'thread/resume', 'mcpServerStatus/list', 'turn/start'],
			threadIds: ['handoff-thread', 'handoff-thread', 'handoff-thread'],
			input: [{ type: 'text', text: 'continue\n\nKeep this context', text_elements: [] }],
			needsResume: false,
			priorTurn: 'prior-codex-turn',
		});
	});

	test('a restored backing with no rollout is replaced on send, not on history read', async () => {
		const sessionStore = createTestSessionStore();
		const runtime = AgentSession.uri('codex', 'durable-peer-runtime');
		const owningSession = AgentSession.uri('codex', 'owning-session');
		const chat = URI.parse(buildChatUri(owningSession, 'restored-peer'));
		const context = hostChatContext(owningSession, chat);
		const folder = URI.file('/repo/restored-peer');
		const database = sessionStore.databaseFor(runtime);
		await Promise.all([
			database.setMetadata('codex.threadId', 'missing-rollout-thread'),
			database.setMetadata('codex.cwd', folder.toString()),
			database.setMetadata('codex.model', COPILOT_TEST_MODEL),
		]);
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore });
		const peer = disposables.add(createTestPeer());
		connect(agent, peer);
		const receipts: IAgentMaterializeChatEvent[] = [];
		disposables.add(agent.onDidMaterializeChat(event => receipts.push(event)));

		await agent.materializeChat(chat, context, JSON.stringify({
			sessionId: AgentSession.id(runtime),
			model: { id: COPILOT_TEST_MODEL },
		}));
		const materializedBeforeReplacement = agent['_sessions'].get(AgentSession.id(runtime))?.materializedEventFired;
		const reading = agent.chats.getMessages(chat, context);
		const read = await readNextRequest(peer.outbound);
		peer.push({ id: read.id, error: { code: -32000, message: 'no rollout found for thread id missing-rollout-thread' } });
		const turns = await reading;
		const rematerializationReceiptsAfterRead = receipts.length;
		const sending = agent.chats.sendMessage(chat, 'continue', [folder], undefined, 'turn-1', undefined, undefined, context);
		const providerRead = await readNextRequest(peer.outbound);
		peer.push({ id: providerRead.id, error: { code: -32000, message: 'no rollout found for thread id missing-rollout-thread' } });
		const unsubscribe = await readNextRequest(peer.outbound);
		peer.push({ id: unsubscribe.id, result: {} });
		const resume = await readNextRequest(peer.outbound);
		peer.push({ id: resume.id, error: { code: -32000, message: 'no rollout found for thread id missing-rollout-thread' } });
		const start = await readNextRequest(peer.outbound);
		peer.push({ id: start.id, result: { thread: { id: 'replacement-thread', cwd: folder.fsPath } } });
		const turn = await readNextRequest(peer.outbound);
		peer.push({ id: turn.id, result: {} });
		await sending;
		await new Promise(resolve => setImmediate(resolve));
		assert.strictEqual(receipts.length, 1);
		const restored = receipts[0].result;

		assert.deepStrictEqual({
			materializedBeforeReplacement,
			rematerializationReceiptsAfterRead,
			rematerializationReceipts: receipts.length,
			providerRead: { method: providerRead.method, threadId: providerRead.params.threadId },
			unsubscribe: { method: unsubscribe.method, threadId: unsubscribe.params.threadId },
			resume: { method: resume.method, threadId: resume.params.threadId },
			start: { method: start.method, cwd: start.params.cwd },
			read: { method: read.method, threadId: read.params.threadId },
			turn: { method: turn.method, threadId: turn.params.threadId },
			providerData: restored?.providerData ? JSON.parse(restored.providerData) : undefined,
			backingSession: restored?.backingSession?.toString(),
			boundRuntime: agent['_sessionIdByChatUri'].get(chat.toString()),
			restoredThreadId: agent['_sessions'].get(AgentSession.id(runtime))?.threadId,
			persistedThreadId: await database.getMetadata('codex.threadId'),
			turns,
		}, {
			materializedBeforeReplacement: true,
			rematerializationReceiptsAfterRead: 0,
			rematerializationReceipts: 1,
			providerRead: { method: 'thread/read', threadId: 'missing-rollout-thread' },
			unsubscribe: { method: 'thread/unsubscribe', threadId: 'missing-rollout-thread' },
			resume: { method: 'thread/resume', threadId: 'missing-rollout-thread' },
			start: { method: 'thread/start', cwd: folder.fsPath },
			read: { method: 'thread/read', threadId: 'missing-rollout-thread' },
			turn: { method: 'turn/start', threadId: 'replacement-thread' },
			providerData: { sessionId: AgentSession.id(runtime), model: { id: COPILOT_TEST_MODEL } },
			backingSession: AgentSession.uri('codex', 'replacement-thread').toString(),
			boundRuntime: AgentSession.id(runtime),
			restoredThreadId: 'replacement-thread',
			persistedThreadId: 'replacement-thread',
			turns: [],
		});
	});

	test('persists the app-server turn id for restored turn metadata', async () => {
		const sessionStore = createTestSessionStore();
		const session = AgentSession.uri('codex', 'turn-id-mapping');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/turn-id-mapping');
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore });
		const peer = disposables.add(createTestPeer());
		connect(agent, peer);

		await materializeSession(agent, peer, session, chat, folder, 'codex-thread');
		const codexSession = agent['_sessions'].get(AgentSession.id(session))!;
		agent['_handleTurnStartedNotification'](codexSession, {
			threadId: 'codex-thread',
			turn: {
				id: 'app-turn-1',
				rootTurnId: null,
				items: [],
				itemsView: 'full',
				status: 'inProgress',
				error: null,
				startedAt: null,
				completedAt: null,
				durationMs: null,
			},
		});
		await new Promise(resolve => setImmediate(resolve));

		assert.deepStrictEqual(sessionStore.databaseFor(session).setTurnEventIdCalls, [{
			turnId: 'turn-1',
			eventId: 'app-turn-1',
		}]);
	});

	for (const sdkResolvableWithoutDownload of [false, true]) {
		test(`materializeChat without a saved model does not start Codex (SDK local: ${sdkResolvableWithoutDownload})`, async () => {
			const agent = await createAgent(disposables, { sdkResolvableWithoutDownload, sessionStore: createTestSessionStore() });
			const session = AgentSession.uri('codex', 'lazy-model-restore');
			const chat = URI.parse(buildDefaultChatUri(session));

			await agent.materializeChat(chat, hostChatContext(session, chat), undefined);

			assert.deepStrictEqual({
				connection: agent['_connection'].kind,
				needsResume: agent['_sessions'].get('lazy-model-restore')?.needsResume,
			}, {
				connection: 'idle',
				needsResume: true,
			});
		});
	}

	test('materializeChat reuses a discovered native model without another app-server request', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore: createTestSessionStore() });
		const peer = disposables.add(createTestPeer());
		connect(agent, peer);
		const session = AgentSession.uri('codex', 'discovered-model');
		const chat = URI.parse(buildDefaultChatUri(session));
		const listing = agent['_listCodexChats']('discovery');
		const list = await readNextRequest(peer.outbound);
		assert.strictEqual(list.method, 'thread/list');
		peer.push({ id: list.id, result: { data: [{ id: 'discovered-model', cwd: '/repo/discovered', modelProvider: 'openai', model: 'gpt-test' }], nextCursor: null } });
		await listing;

		await agent.materializeChat(chat, hostChatContext(session, chat), undefined);

		assert.deepStrictEqual({
			model: agent['_sessions'].get('discovered-model')?.model?.id,
			pendingAppServerBytes: peer.outbound.readableLength,
		}, {
			model: '@provider=openai:gpt-test',
			pendingAppServerBytes: 0,
		});
	});

	test('restores an external thread using its persisted provider and model before the default', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore: createTestSessionStore() });
		const peer = disposables.add(createTestPeer());
		connect(agent, peer);
		const session = AgentSession.uri('codex', 'external-model');
		const chat = URI.parse(buildDefaultChatUri(session));
		const context = hostChatContext(session, chat);
		// The host reads authoritative metadata before materializing the backing.
		const restoring = agent.getChatMetadata(chat, context, undefined, { activation: 'restore' });
		const read = await readNextRequest(peer.outbound);
		assert.strictEqual(read.method, 'thread/read');
		peer.push({ id: read.id, result: { thread: { id: 'external-model', cwd: '/repo/external', modelProvider: 'openai', model: 'gpt-test' } } });
		const metadata = await restoring;
		await agent.materializeChat(chat, context, undefined);
		assert.deepStrictEqual({
			metadataModel: metadata?.model?.id,
			runtimeModel: agent['_sessions'].get('external-model')?.model?.id,
			pendingAppServerBytes: peer.outbound.readableLength,
		}, {
			metadataModel: '@provider=openai:gpt-test',
			runtimeModel: '@provider=openai:gpt-test',
			pendingAppServerBytes: 0,
		});
	});

	test('materializeChat rolls back a newly restored runtime when server-tool advertisement fails', async () => {
		const agent = await createAgent(disposables);
		const session = AgentSession.uri('codex', 'restore-fail-advertise');
		const chat = URI.parse(buildDefaultChatUri(session));
		agent.setServerToolHost(createThrowingAdvertiseServerToolHost('restore advertise boom'));

		await assert.rejects(
			agent.materializeChat(chat, hostChatContext(session, chat), JSON.stringify({ sessionId: 'restored-backing', model: { id: 'gpt-test' } })),
			/restore advertise boom/,
		);

		assert.deepStrictEqual({
			hasSession: agent['_sessions'].has('restored-backing'),
			hasBinding: agent['_sessionIdByChatUri'].has(chat.toString()),
			hasConfigScope: agent['_configScopeByChat'].has(chat.toString()),
		}, {
			hasSession: false,
			hasBinding: false,
			hasConfigScope: false,
		});
	});

	test('database read failures do not block normal create or restore', async () => {
		const sessionStore = createTestSessionStore();
		sessionStore.service.tryOpenDatabase = async () => { throw new Error('database unavailable'); };
		const agent = await createAgent(disposables, { sessionStore });
		const session = AgentSession.uri('codex', 'database-unavailable');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/source');
		const created = await createSessionBackedChat(agent, chat, hostChatContext(session, chat), {
			workingDirectories: [folder], model: { id: COPILOT_TEST_MODEL },
		});
		const restoredChat = URI.parse(buildChatUri(session, 'restored'));
		await agent.materializeChat(restoredChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(session), resource: restoredChat }, JSON.stringify({ sessionId: 'restored-backing' }));
		const restored = agent['_sessions'].get('restored-backing');
		assert.deepStrictEqual({
			createdDirectory: created.resolvedWorkingDirectory?.fsPath,
			restoredThread: restored?.threadId,
			restoredDirectory: restored?.workingDirectory,
			restoredChat: restored?.chatChannel?.toString(),
		}, {
			createdDirectory: folder.fsPath,
			restoredThread: 'restored-backing',
			restoredDirectory: undefined,
			restoredChat: restoredChat.toString(),
		});
	});

	test('database read failures retain native thread metadata', async () => {
		const sessionStore = createTestSessionStore();
		sessionStore.service.tryOpenDatabase = async () => { throw new Error('database unavailable'); };
		const agent = await createAgent(disposables, { sessionStore });
		const peer = disposables.add(createTestPeer());
		connect(agent, peer);
		const session = AgentSession.uri('codex', 'native-metadata');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/native');
		const reading = agent.getChatMetadata(chat, hostChatContext(session, chat), undefined, { activation: 'restore' });
		const request = await readNextRequest(peer.outbound);
		peer.push({ id: request.id, result: { thread: { id: 'native-thread', cwd: folder.fsPath, name: 'Native title', turns: [] } } });
		const metadata = await reading;
		assert.deepStrictEqual({
			request: { method: request.method, threadId: request.params.threadId },
			summary: metadata?.summary,
			roots: metadata?.workingDirectories?.map(directory => directory.fsPath),
			restoredDirectory: agent['_sessions'].get('native-metadata')?.workingDirectory?.fsPath,
		}, {
			request: { method: 'thread/read', threadId: 'native-metadata' },
			summary: 'Native title',
			roots: [folder.fsPath],
			restoredDirectory: folder.fsPath,
		});
	});

	['codex', 'ahp-session'].forEach(scheme => test(`the materialize receipt keeps ${scheme} sessions addressable after a cold provider restart`, async () => {
		const sessionStore = createTestSessionStore();
		const session = AgentSession.uri(scheme, 'host-session');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/durable');
		const first = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore });
		const firstPeer = disposables.add(createTestPeer());
		connect(first, firstPeer);
		let secondPeer: ITestPeer | undefined;

		try {
			const receipt = await materializeSession(first, firstPeer, session, chat, folder, 'codex-thread');

			// A host restart: a brand-new agent is offered nothing but the
			// persisted backing blob and the URIs Agent Host owns.
			const second = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore });
			secondPeer = disposables.add(createTestPeer());
			connect(second, secondPeer);
			const signals: AgentSignal[] = [];
			disposables.add(second.onDidChatProgress(signal => signals.push(signal)));

			const restoring = second.getChatMetadata(chat, hostChatContext(session, chat), receipt.result?.providerData);
			const originalProbe = await readNextRequest(secondPeer.outbound);
			assert.strictEqual(originalProbe.params.threadId, 'host-session');
			assert.strictEqual(originalProbe.params.includeTurns, false);
			secondPeer.push({ id: originalProbe.id, error: { code: -32000, message: 'thread not found' } });
			const read = await readNextRequest(secondPeer.outbound);
			assert.strictEqual(read.params.threadId, 'codex-thread');
			assert.strictEqual(read.params.includeTurns, false);
			secondPeer.push({ id: read.id, result: { thread: { id: 'codex-thread', cwd: folder.fsPath, modelProvider: 'vscode-proxy', turns: [] } } });
			await restoring;
			assert.strictEqual(secondPeer.outbound.readableLength, 0);
			await second.materializeChat(chat, hostChatContext(session, chat), receipt.result?.providerData);

			// Ambient discovery can finish after the registered session restore and
			// describe the same Codex thread through its native session id. It must
			// not steal notification routing from the materialized host chat.
			const externalSession = AgentSession.uri('codex', 'codex-thread');
			const externalChat = URI.parse(buildDefaultChatUri(externalSession));
			const discovering = second.getChatMetadata(externalChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(externalSession), resource: externalChat });
			const discoveryRead = await readNextRequest(secondPeer.outbound);
			secondPeer.push({ id: discoveryRead.id, result: { thread: { id: 'codex-thread', cwd: folder.fsPath, modelProvider: 'vscode-proxy', turns: [] } } });
			await discovering;

			// Cleaning up the unbound ambient entry must leave the route owned by
			// the materialized host chat intact. Exercise the same in-memory teardown
			// used by chat release, then dispatch a synthetic thread notification
			// through the production routing seam.
			const ambient = second['_sessions'].get('codex-thread')!;
			const cleaningAmbient = second['_teardownSessionInMemory'](ambient, ambient.sessionId, false);
			const ambientUnsubscribe = await readNextRequest(secondPeer.outbound);
			secondPeer.push({ id: ambientUnsubscribe.id, result: {} });
			await cleaningAmbient;
			let notificationSession: string | undefined;
			second['_dispatchByThread']('codex-thread', routed => {
				notificationSession = routed.sessionId;
				return [];
			});

			// Drive a turn on the restored chat and fail it at `turn/start`, so
			// the runtime also has to route the resulting actions to its bound chat.
			const resending = second.chats.sendMessage(chat, 'again', [folder], undefined, 'turn-2', undefined, undefined, hostChatContext(session, chat));
			const unsubscribe = await readNextRequest(secondPeer.outbound);
			secondPeer.push({ id: unsubscribe.id, result: {} });
			const resume = await readNextRequest(secondPeer.outbound);
			secondPeer.push({ id: resume.id, result: { thread: { id: 'codex-thread', cwd: folder.fsPath }, cwd: folder.fsPath } });
			const inventory = await readNextRequest(secondPeer.outbound);
			secondPeer.push({ id: inventory.id, result: { data: [], nextCursor: null } });
			const turn = await readNextRequest(secondPeer.outbound);
			secondPeer.push({ id: turn.id, error: { code: -32000, message: 'turn rejected' } });
			await resending;

			const restored = second['_sessions'].get('host-session');
			assert.deepStrictEqual({
				backingSessionId: JSON.parse(receipt.result!.providerData!).sessionId,
				backingSession: receipt.result?.backingSession?.toString(),
				restoredThreadId: restored?.threadId,
				restoredSessionUri: restored?.sessionUri.toString(),
				restoredConfigurationResource: restored?.owner.get().toString(),
				restoredChatChannel: restored?.chatChannel?.toString(),
				hasAmbientRuntime: second['_sessions'].has('codex-thread'),
				ambientUnsubscribe: { method: ambientUnsubscribe.method, threadId: ambientUnsubscribe.params.threadId },
				notificationSession,
				routedSession: second['_sessionIdByThreadId'].get('codex-thread'),
				discovery: { method: discoveryRead.method, threadId: discoveryRead.params.threadId },
				unsubscribe: { method: unsubscribe.method, threadId: unsubscribe.params.threadId },
				resume: { method: resume.method, threadId: resume.params.threadId },
				turnActions: signals.flatMap(signal => signal.kind === 'action'
					? [{ resource: signal.resource.toString(), type: signal.action.type }]
					: []),
			}, {
				// The runtime's own durable id — not the app-server thread id,
				// which the metadata overlay owns and a rematerialization
				// replaces.
				backingSessionId: 'host-session',
				backingSession: AgentSession.uri('codex', 'codex-thread').toString(),
				restoredThreadId: 'codex-thread',
				restoredSessionUri: AgentSession.uri('codex', 'host-session').toString(),
				restoredConfigurationResource: session.toString(),
				restoredChatChannel: chat.toString(),
				hasAmbientRuntime: false,
				ambientUnsubscribe: { method: 'thread/unsubscribe', threadId: 'codex-thread' },
				notificationSession: 'host-session',
				routedSession: 'host-session',
				discovery: { method: 'thread/read', threadId: 'codex-thread' },
				unsubscribe: { method: 'thread/unsubscribe', threadId: 'codex-thread' },
				resume: { method: 'thread/resume', threadId: 'codex-thread' },
				turnActions: [
					{ resource: chat.toString(), type: ActionType.ChatError },
					{ resource: chat.toString(), type: ActionType.ChatTurnComplete },
				],
			});
		} finally {
			firstPeer.dispose();
			secondPeer?.dispose();
		}
	}));

	test('a restored runtime is addressed by the id its backing names, never by the session that asked for it', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore: createTestSessionStore() });
		const peer = disposables.add(createTestPeer());
		connect(agent, peer);
		const advertised: string[] = [];
		agent.setServerToolHost(createRecordingServerToolHost(advertised));

		// A backing that names a different runtime than the addressed
		// session — what a peer chat's blob looks like, and what any
		// re-keyed backing would look like after a restart.
		const addressed = AgentSession.uri('codex', 'addressed-session');
		const chat = URI.parse(buildDefaultChatUri(addressed));
		const context = hostChatContext(addressed, chat);
		const restoring = agent.getChatMetadata(chat, context, JSON.stringify({ sessionId: 'backing-runtime' }));
		const read = await readNextRequest(peer.outbound);
		assert.strictEqual(read.params.includeTurns, false);
		peer.push({ id: read.id, result: { thread: { id: 'backing-thread', cwd: '/repo/addressed', turns: [] } } });
		const metadata = await restoring;
		assert.strictEqual(peer.outbound.readableLength, 0);

		const restored = agent['_sessions'].get('backing-runtime');
		assert.deepStrictEqual({
			metadataChat: metadata?.chat.toString(),
			// The entry's own URI must round-trip to the key it is stored
			// under; stamping it with the addressed session would leave
			// every entry→map lookup pointing at a runtime that does not
			// exist.
			restoredSessionUri: restored?.sessionUri.toString(),
			restoredThreadId: restored?.threadId,
			addressedRuntimeExists: agent['_sessions'].has('addressed-session'),
			// Server tools are session-scoped, so they are advertised on
			// the session Agent Host addressed — the only URI it knows.
			advertised,
		}, {
			metadataChat: chat.toString(),
			restoredSessionUri: AgentSession.uri('codex', 'backing-runtime').toString(),
			restoredThreadId: 'backing-thread',
			addressedRuntimeExists: false,
			advertised: [addressed.toString()],
		});
	});

	test('a live runtime answers metadata from memory with real timestamps instead of a 1970 placeholder', async () => {
		const sessionStore = createTestSessionStore();
		const session = AgentSession.uri('codex', 'live-session');
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file('/repo/live');
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore });
		const peer = disposables.add(createTestPeer());
		connect(agent, peer);

		const before = Date.now();
		await materializeSession(agent, peer, session, chat, folder, 'live-thread');

		// No app-server traffic: the codex app-server cannot answer
		// `thread/read` for a thread of its own that is blocked waiting on a
		// dynamic tool call, which is exactly the state a session server
		// tool runs in.
		const metadata = await agent.getChatMetadata(chat, hostChatContext(session, chat), JSON.stringify({ sessionId: 'live-session' }));

		assert.deepStrictEqual({
			chat: metadata?.chat.toString(),
			workingDirectories: metadata?.workingDirectories?.map(directory => directory.fsPath),
			// Real clock values: `0` would date the session to 1970 and
			// invert the host's created-before / created-after filters.
			startedInThisRun: (metadata?.startTime ?? 0) >= before,
			modifiedAtOrAfterStart: (metadata?.modifiedTime ?? 0) >= (metadata?.startTime ?? 0),
		}, {
			chat: chat.toString(),
			workingDirectories: [folder.fsPath],
			startedInThisRun: true,
			modifiedAtOrAfterStart: true,
		});
	});

	test('a live provisional runtime answers metadata without reading a nonexistent thread', async () => {
		const agent = await createAgent(disposables);
		const session = AgentSession.uri('codex', 'live-provisional-metadata');
		const chat = URI.parse(buildDefaultChatUri(session));
		const context = hostChatContext(session, chat);
		const before = Date.now();
		const created = await createSessionBackedChat(agent, chat, context);
		let reads = 0;
		agent['_readSession'] = async () => {
			reads++;
			throw new Error('provisional metadata must not read an app-server thread');
		};

		const metadata = await agent.getChatMetadata(chat, context, created.providerData);

		assert.deepStrictEqual({
			reads,
			chat: metadata?.chat.toString(),
			startedInThisRun: (metadata?.startTime ?? 0) >= before,
			workingDirectories: metadata?.workingDirectories,
			model: metadata?.model,
		}, {
			reads: 0,
			chat: chat.toString(),
			startedInThisRun: true,
			workingDirectories: undefined,
			model: { id: COPILOT_TEST_MODEL },
		});
	});

	test('a restored runtime preserves its thread summary in subsequent live metadata lookups', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore: createTestSessionStore() });
		const peer = disposables.add(createTestPeer());
		connect(agent, peer);

		const session = AgentSession.uri('codex', 'named-session');
		const chat = URI.parse(buildDefaultChatUri(session));
		const context = hostChatContext(session, chat);
		const providerData = JSON.stringify({ sessionId: 'named-session' });
		const restoring = agent.getChatMetadata(chat, context, providerData);
		const read = await readNextRequest(peer.outbound);
		assert.strictEqual(read.method, 'thread/read');
		assert.strictEqual(read.params.includeTurns, false);
		peer.push({
			id: read.id,
			result: {
				thread: {
					id: 'named-thread',
					name: 'Investigate session title loss',
					cwd: '/repo/named',
					createdAt: 1_700_000_000,
					updatedAt: 1_700_000_100,
					turns: [],
				},
			},
		});

		const coldMetadata = await restoring;
		// The first lookup registers a live runtime. The second must retain
		// the title without another app-server request: that server may be
		// blocked waiting on the very dynamic tool call requesting metadata.
		const liveMetadata = await agent.getChatMetadata(chat, context, providerData);

		assert.deepStrictEqual({
			coldSummary: coldMetadata?.summary,
			liveSummary: liveMetadata?.summary,
			liveStartTime: liveMetadata?.startTime,
			liveModifiedTime: liveMetadata?.modifiedTime,
			pendingAppServerBytes: peer.outbound.readableLength,
		}, {
			coldSummary: 'Investigate session title loss',
			liveSummary: 'Investigate session title loss',
			liveStartTime: 1_700_000_000_000,
			liveModifiedTime: 1_700_000_100_000,
			pendingAppServerBytes: 0,
		});
	});

	test('live peer metadata resolves the peer backing instead of the owning default chat', async () => {
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore: createTestSessionStore() });
		const session = AgentSession.uri('codex', 'metadata-owner');
		const defaultChat = URI.parse(buildDefaultChatUri(session));
		const peerChat = URI.parse(buildChatUri(session, 'metadata-peer'));
		await agent.materializeChat(defaultChat, hostChatContext(session, defaultChat), JSON.stringify({ sessionId: 'default-runtime', model: { id: 'gpt-test' } }));
		await agent.materializeChat(peerChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(session), resource: peerChat }, JSON.stringify({ sessionId: 'peer-runtime', model: { id: 'gpt-test' } }));
		agent['_sessions'].get('default-runtime')!.workingDirectory = URI.file('/repo/default');
		agent['_sessions'].get('peer-runtime')!.workingDirectory = URI.file('/repo/peer');

		const metadata = await agent.getChatMetadata(
			peerChat,
			{ sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(session), resource: peerChat },
			JSON.stringify({ sessionId: 'peer-runtime', model: { id: 'gpt-test' } }),
		);

		assert.deepStrictEqual({
			chat: metadata?.chat.toString(),
			workingDirectories: metadata?.workingDirectories?.map(directory => directory.fsPath),
		}, {
			chat: peerChat.toString(),
			workingDirectories: [URI.file('/repo/peer').fsPath],
		});
	});

	test('a forked session hands back its backing on creation, since it never emits a first-send materialize receipt', async () => {
		const sessionStore = createTestSessionStore();
		const agent = await createAgent(disposables, { sdkResolvableWithoutDownload: true, sessionStore });
		const peer = disposables.add(createTestPeer());
		connect(agent, peer);

		const source = AgentSession.uri('codex', 'fork-source');
		const sourceChat = URI.parse(buildDefaultChatUri(source));
		const folder = URI.file('/repo/fork-backing');
		await materializeSession(agent, peer, source, sourceChat, folder, 'source-thread');

		const forkSession = AgentSession.uri('codex', 'fork-target');
		const forkChat = URI.parse(buildDefaultChatUri(forkSession));
		const forking = createSessionBackedChat(agent, forkChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(forkSession), resource: forkChat }, {
			fork: { source: sourceChat, turnId: 'turn-1', turnIndex: 0 },
		});
		const read = await readNextRequest(peer.outbound);
		peer.push({ id: read.id, result: { thread: { id: 'source-thread', cwd: folder.fsPath, historyMode: 'legacy', turns: [] } } });
		const historyRead = await readNextRequest(peer.outbound);
		peer.push({ id: historyRead.id, result: { thread: { id: 'source-thread', cwd: folder.fsPath, historyMode: 'legacy', turns: [{ id: 'turn-1' }] } } });
		const fork = await readNextRequest(peer.outbound);
		peer.push({ id: fork.id, result: { thread: { id: 'forked-thread', cwd: folder.fsPath }, cwd: folder.fsPath } });
		const forked = await forking;

		assert.deepStrictEqual({
			session: forked.session.toString(),
			// The fork is materialized on return, so `onDidMaterializeChat`
			// never fires for it — the create result is the host's only
			// chance to persist a backing it can restore from. The blob names
			// the runtime's own durable id, the thread id is decoupled into
			// the metadata overlay, and the thread itself is reported as the
			// exact backing so the host can mark it internal.
			backingSessionId: forked.providerData ? JSON.parse(forked.providerData).sessionId : undefined,
			backingSession: forked.backingSession?.toString(),
			runtimeSessionUri: agent['_sessions'].get('fork-target')?.sessionUri.toString(),
			runtimeThreadId: agent['_sessions'].get('fork-target')?.threadId,
		}, {
			session: forkSession.toString(),
			backingSessionId: 'fork-target',
			backingSession: AgentSession.uri('codex', 'forked-thread').toString(),
			runtimeSessionUri: forkSession.toString(),
			runtimeThreadId: 'forked-thread',
		});
	});
});

suite('CodexAgent live approvals', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	async function setup(preset: CodexPermissionsPreset = 'default', id = 'live-approvals', existing?: { agent: CodexAgent; peer: ITestPeer; stateManager: AgentHostStateManager }) {
		const stateManager = existing?.stateManager ?? disposables.add(new AgentHostStateManager(new NullLogService()));
		const agent = existing?.agent ?? await createAgent(disposables, { stateManager });
		const peer = existing?.peer ?? disposables.add(createTestPeer());
		if (!existing) {
			connectPeer(agent, peer);
			agent['_refreshMcpInventory'] = async () => { };
			const connection = agent['_connection'];
			assert.ok(connection.kind === 'ready');
			peer.disposables.add(connection.client.onNotification('turn/started', params => agent['_dispatchByThread'](params.threadId, session => agent['_handleTurnStartedNotification'](session, params))));
			peer.disposables.add(connection.client.onNotification('turn/completed', params => agent['_dispatchTurnCompleted'](params)));
			peer.disposables.add(connection.client.onNotification('item/started', params => agent['_dispatchByThread'](params.threadId, session => agent['_handleItemStarted'](session, params))));
		}
		const session = AgentSession.uri('codex', id);
		const chat = URI.parse(buildDefaultChatUri(session));
		const folder = URI.file(`/workspace/${id}`);
		const threadId = `thread-${id}`;
		const owner = disposables.add(new TestChatOwnerRef(session));
		const context = { ...hostChatContext(session, chat), owner };
		stateManager.createSession({ resource: session.toString(), provider: 'codex', title: id, status: SessionStatus.Idle, createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(), defaultChat: chat.toString() });
		const config = { [CodexSessionConfigKey.PermissionsPreset]: preset };
		stateManager.setSessionConfig(session.toString(), await agent.resolveChatConfig({ config }));
		await createSessionBackedChat(agent, chat, context, { workingDirectories: [folder], model: { id: COPILOT_TEST_MODEL }, config });
		let sequence = 0;
		let appTurnId = '';
		const select = (value: CodexPermissionsPreset) => stateManager.dispatchClientAction(chat.toString(), { type: ActionType.ChatConfigChanged, config: { [CodexSessionConfigKey.PermissionsPreset]: value } }, { clientId: 'test-client', clientSeq: ++sequence });
		const notifyTurn = (status: 'inProgress' | 'completed') => peer.push({ method: status === 'inProgress' ? 'turn/started' : 'turn/completed', params: { threadId, turn: { id: appTurnId, items: [], itemsView: 'full', status, error: null, startedAt: 1, completedAt: status === 'completed' ? 2 : null, durationMs: null } } });
		const start = async (suffix: string, { notify = true, agentMergeTurn = false }: { notify?: boolean; agentMergeTurn?: boolean } = {}) => {
			appTurnId = `app-${suffix}`;
			const sending = agent.chats.sendMessage(chat, 'Continue', [folder], undefined, `host-${suffix}`, undefined, undefined, { ...context, agentMergeTurn });
			for (; ;) {
				const request = await readNextRequest(peer.outbound);
				peer.push({ id: request.id, result: request.method === 'thread/start' || request.method === 'thread/resume' ? { thread: { id: threadId, cwd: folder.fsPath } } : {} });
				if (request.method === 'turn/start') {
					await sending;
					if (notify) {
						notifyTurn('inProgress');
					}
					return request;
				}
			}
		};
		const steer = async () => {
			const pending = readNextRequest(peer.outbound);
			assert.ok(agent.setPendingMessages(chat, { id: 'steering-message', message: { text: 'Keep going', origin: { kind: MessageKind.User } } }, []));
			const request = await pending;
			peer.push({ id: request.id, result: { turnId: appTurnId } });
			peer.push({ method: 'item/started', params: { threadId, turnId: appTurnId, item: { id: 'steering-message', type: 'userMessage', clientId: 'steering-message', content: [{ type: 'text', text: 'Keep going', text_elements: [] }] } } });
			await timeout(0);
		};
		return { agent, peer, stateManager, chat, session, owner, threadId, start, select, notifyTurn, steer };
	}

	for (const [initial, selected, reviewer] of [['default', 'auto-review', 'auto_review'], ['auto-review', 'default', 'user']] as const) {
		for (const agentMergeTurn of [false, true]) {
			test(`changes ${initial} to ${selected} ${agentMergeTurn ? 'during Agent Merge with networking enabled' : 'on the active native turn'}`, async () => {
				const harness = await setup(initial);
				if (agentMergeTurn) {
					const config = { [CodexSessionConfigKey.PermissionsPreset]: initial, [CodexSessionConfigKey.NetworkAccessEnabled]: true };
					harness.stateManager.setSessionConfig(harness.session.toString(), await harness.agent.resolveChatConfig({ config }));
				}
				const turn = await harness.start('first', { agentMergeTurn });
				const next = readNextRequest(harness.peer.outbound);
				harness.select(selected);
				const request = await next;
				harness.peer.push({ id: request.id, result: { status: 'applied' } });
				assert.deepStrictEqual({ permissions: turn.params.permissions, method: request.method, params: request.params }, {
					permissions: 'vscode-workspace',
					method: 'turn/settings/update',
					params: { threadId: harness.threadId, turnId: 'app-first', approvalsReviewer: reviewer },
				});
			});
		}
	}

	test('applies a selection made before the native turn-start notification', async () => {
		const harness = await setup();
		await harness.start('first', { notify: false });
		harness.select('auto-review');
		const next = readNextRequest(harness.peer.outbound);
		harness.notifyTurn('inProgress');
		const request = await next;
		harness.peer.push({ id: request.id, result: { status: 'applied' } });
		assert.deepStrictEqual(request.params, { threadId: harness.threadId, turnId: 'app-first', approvalsReviewer: 'auto_review' });
	});

	test('serializes rapid changes without losing a switch back to the original reviewer', async () => {
		const harness = await setup();
		await harness.start('first');
		const firstUpdate = readNextRequest(harness.peer.outbound);
		harness.select('auto-review');
		const first = await firstUpdate;
		harness.select('default');
		const secondUpdate = readNextRequest(harness.peer.outbound);
		harness.peer.push({ id: first.id, result: { status: 'applied' } });
		const second = await secondUpdate;
		harness.peer.push({ id: second.id, result: { status: 'applied' } });
		assert.deepStrictEqual([first.params, second.params], [
			{ threadId: harness.threadId, turnId: 'app-first', approvalsReviewer: 'auto_review' },
			{ threadId: harness.threadId, turnId: 'app-first', approvalsReviewer: 'user' },
		]);
	});

	test('keeps live reviewer updates on the same native turn after steering', async () => {
		const harness = await setup();
		await harness.start('first');
		await harness.steer();
		const pending = readNextRequest(harness.peer.outbound);
		harness.select('auto-review');
		const request = await pending;
		harness.peer.push({ id: request.id, result: { status: 'applied' } });
		assert.deepStrictEqual(request.params, { threadId: harness.threadId, turnId: 'app-first', approvalsReviewer: 'auto_review' });
	});

	for (const [initial, selected, approvalPolicy, fullAccess, approvalsReviewer] of [
		['default', 'full-access', 'never', true, 'user'],
		['full-access', 'auto-review', 'on-request', false, 'auto_review'],
	] as const) {
		test(`defers ${initial} to ${selected} until the next turn`, async () => {
			const harness = await setup(initial);
			await harness.start('first');
			const duringTurn: string[] = [];
			const record = (chunk: Buffer) => duringTurn.push(chunk.toString());
			harness.peer.outbound.on('data', record);
			harness.select(selected);
			await timeout(0);
			harness.peer.outbound.off('data', record);
			harness.notifyTurn('completed');
			const next = await harness.start('second');
			assert.deepStrictEqual({ duringTurn, approvalPolicy: next.params.approvalPolicy, fullAccess: next.params.permissions === ':danger-full-access', approvalsReviewer: next.params.approvalsReviewer }, { duringTurn: [], approvalPolicy, fullAccess, approvalsReviewer });
		});
	}

	test('downgrades the reviewer under a managed restriction after the saved permissions changed during the turn', async () => {
		const harness = await setup('auto-review');
		const turn = await harness.start('first');
		// Network access changes the sandbox profile, so the selection cannot change the running turn.
		harness.stateManager.setSessionConfig(harness.session.toString(), await harness.agent.resolveChatConfig({ config: { [CodexSessionConfigKey.PermissionsPreset]: 'auto-review', [CodexSessionConfigKey.NetworkAccessEnabled]: true } }));
		harness.select('full-access');
		await timeout(0);
		const pending = readNextRequest(harness.peer.outbound);
		harness.agent['_configurationService'].updateRootConfig({ [AgentHostAutoApprovePolicyRestrictedConfigKey]: true });
		const request = await pending;
		harness.peer.push({ id: request.id, result: { status: 'applied' } });
		assert.deepStrictEqual({ permissions: turn.params.permissions, reviewer: turn.params.approvalsReviewer, method: request.method, params: request.params }, {
			permissions: 'vscode-workspace',
			reviewer: 'auto_review',
			method: 'turn/settings/update',
			params: { threadId: harness.threadId, turnId: 'app-first', approvalsReviewer: 'user' },
		});
	});

	test('does not send a queued update to a replacement turn', async () => {
		const harness = await setup();
		await harness.start('first');
		const pending = readNextRequest(harness.peer.outbound);
		harness.select('auto-review');
		const request = await pending;
		harness.select('default');
		harness.notifyTurn('completed');
		const next = await harness.start('second');
		const extra: string[] = [];
		const record = (chunk: Buffer) => extra.push(chunk.toString());
		harness.peer.outbound.on('data', record);
		harness.peer.push({ id: request.id, result: { status: 'applied' } });
		await timeout(0);
		harness.peer.outbound.off('data', record);
		assert.deepStrictEqual({ extra, nextReviewer: next.params.approvalsReviewer }, { extra: [], nextReviewer: 'user' });
	});

	test('does not retry a turn that is no longer available', async () => {
		const harness = await setup();
		await harness.start('first');
		const pending = readNextRequest(harness.peer.outbound);
		harness.select('auto-review');
		const request = await pending;
		harness.peer.push({ id: request.id, result: { status: 'targetUnavailable' } });
		await timeout(0);
		harness.notifyTurn('completed');
		const next = await harness.start('second');
		assert.deepStrictEqual({ method: next.method, reviewer: next.params.approvalsReviewer }, { method: 'turn/start', reviewer: 'auto_review' });
	});

	for (const [initial, selected, allowed] of [['default', 'full-access', false], ['full-access', 'default', true]] as const) {
		test(`keeps host tools on ${initial} permissions after steering and selecting ${selected}`, async () => {
			const harness = await setup(initial);
			const definitions = [{ name: PEER_TEST_TOOL_NAME, description: 'test', inputSchema: { type: 'object' as const } }];
			let executions = 0;
			harness.agent.setServerToolHost({
				...createRecordingServerToolHost([]),
				definitions,
				toolNames: [PEER_TEST_TOOL_NAME],
				getDefinitionsForSession: () => definitions,
				requiresConfirmation: () => true,
				executeTool: () => { executions++; return 'tool result'; },
			});
			await harness.start('first');
			await harness.steer();
			harness.select(selected);
			const response = readNextMessage(harness.peer.outbound);
			harness.peer.push({ id: 9000, method: 'item/tool/call', params: { threadId: harness.threadId, turnId: 'app-first', callId: 'unapproved-call', namespace: null, tool: PEER_TEST_TOOL_NAME, arguments: {} } });
			const result = await response;
			assert.deepStrictEqual({ executions, allowed: result.result?.success }, { executions: allowed ? 1 : 0, allowed });
		});
	}

	test('reports a rejected live update without completing the turn', async () => {
		const harness = await setup();
		await harness.start('first');
		const notifications: string[] = [];
		disposables.add(harness.agent.onDidChatProgress(signal => {
			if (signal.kind === 'action' && signal.action.type === ActionType.ChatResponsePart && signal.action.part.kind === ResponsePartKind.SystemNotification) {
				notifications.push(typeof signal.action.part.content === 'string' ? signal.action.part.content : signal.action.part.content.markdown);
			}
		}));
		const pending = readNextRequest(harness.peer.outbound);
		harness.select('auto-review');
		const request = await pending;
		harness.peer.push({ id: request.id, error: { code: -32602, message: 'Reviewer is not allowed' } });
		await timeout(0);
		assert.deepStrictEqual(notifications, ['Could not change approvals for the current turn. It will keep its previous permissions. Reviewer is not allowed']);
	});

	test('targets only the chat whose configuration changed on a shared connection', async () => {
		const first = await setup();
		await first.start('first');
		const second = await setup('default', 'other-chat', first);
		await second.start('second');
		const pending = readNextRequest(first.peer.outbound);
		first.select('auto-review');
		const request = await pending;
		first.peer.push({ id: request.id, result: { status: 'applied' } });
		assert.deepStrictEqual(request.params, { threadId: first.threadId, turnId: 'app-first', approvalsReviewer: 'auto_review' });
	});

	test('reads permission changes from the current owner after moving a running session', async () => {
		const moved = await setup();
		await moved.start('first');
		const target = await setup('default', 'target', moved);
		moved.owner.set(target.session);
		moved.stateManager.transferSession(moved.session.toString(), target.session.toString(), [moved.chat.toString()], undefined, true);
		const pending = readNextRequest(moved.peer.outbound);
		moved.select('auto-review');
		const request = await pending;
		moved.peer.push({ id: request.id, result: { status: 'applied' } });
		assert.deepStrictEqual(request.params, { threadId: moved.threadId, turnId: 'app-first', approvalsReviewer: 'auto_review' });
	});
});

/**
 * Connects a fresh agent to a test peer and starts native turn `app-turn` on a new chat,
 * routing the turn and item notifications that turn-level tests drive.
 */
async function startNativeTurn(disposables: Pick<DisposableStore, 'add'>, id: string) {
	const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
	const agent = await createAgent(disposables, { stateManager });
	const peer = disposables.add(createTestPeer());
	connectPeer(agent, peer);
	agent['_refreshMcpInventory'] = async () => { };
	const connection = agent['_connection'];
	assert.ok(connection.kind === 'ready');
	peer.disposables.add(connection.client.onNotification('turn/started', params => agent['_dispatchByThread'](params.threadId, session => agent['_handleTurnStartedNotification'](session, params))));
	peer.disposables.add(connection.client.onNotification('turn/completed', params => agent['_dispatchTurnCompleted'](params)));
	peer.disposables.add(connection.client.onNotification('item/started', params => agent['_dispatchByThread'](params.threadId, session => agent['_handleItemStarted'](session, params))));
	peer.disposables.add(connection.client.onNotification('item/completed', params => agent['_dispatchItemCompleted'](params)));
	peer.disposables.add(connection.client.onNotification('item/agentMessage/delta', params => agent['_dispatchByThread'](params.threadId, session => mapAgentMessageDelta(session.mapState, agent['_withHostTurnId'](session, params)))));
	const session = AgentSession.uri('codex', id);
	const chat = URI.parse(buildDefaultChatUri(session));
	const folder = URI.file(`/workspace/${id}`);
	const threadId = `thread-${id}`;
	const context = { ...hostChatContext(session, chat), owner: disposables.add(new TestChatOwnerRef(session)) };
	stateManager.createSession({ resource: session.toString(), provider: 'codex', title: id, status: SessionStatus.Idle, createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(), defaultChat: chat.toString() });
	await createSessionBackedChat(agent, chat, context, { workingDirectories: [folder], model: { id: COPILOT_TEST_MODEL } });
	const sending = agent.chats.sendMessage(chat, 'Continue', [folder], undefined, 'host-turn', undefined, undefined, context);
	for (; ;) {
		const request = await readNextRequest(peer.outbound);
		peer.push({ id: request.id, result: request.method === 'thread/start' || request.method === 'thread/resume' ? { thread: { id: threadId, cwd: folder.fsPath } } : {} });
		if (request.method === 'turn/start') {
			break;
		}
	}
	await sending;
	const notifyTurn = (status: 'inProgress' | 'completed') => peer.push({ method: status === 'inProgress' ? 'turn/started' : 'turn/completed', params: { threadId, turn: { id: 'app-turn', items: [], itemsView: 'full', status, error: null, startedAt: 1, completedAt: status === 'completed' ? 2 : null, durationMs: null } } });
	notifyTurn('inProgress');
	await timeout(0);
	return { agent, peer, chat, context, folder, threadId, notifyTurn };
}

suite('CodexAgent late steering', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const steering = { id: 'steering-message', message: { text: 'Keep going', origin: { kind: MessageKind.User } } };

	/** Starts a native turn and sends steering for it, returning the unanswered `turn/steer` request. */
	async function steerRunningTurn() {
		const harness = await startNativeTurn(disposables, 'late-steering');
		const request = readNextRequest(harness.peer.outbound);
		const handoff = harness.agent.sendSteeringMessage(harness.chat, steering);
		return { ...harness, handoff, request: await request };
	}

	test('hands steering back when codex rejects it because the turn ended', async () => {
		const harness = await steerRunningTurn();
		harness.peer.push({ id: harness.request.id, error: { code: -32600, message: 'no active turn to steer' } });
		const sent = await harness.handoff;
		assert.deepStrictEqual({ method: harness.request.method, sent, retry: harness.agent.sendSteeringMessage(harness.chat, steering) }, { method: 'turn/steer', sent: false, retry: false });
	});

	test('leaves steering codex has not answered to that answer when the turn completes', async () => {
		const harness = await steerRunningTurn();
		harness.notifyTurn('completed');
		await timeout(0);
		harness.peer.push({ id: harness.request.id, error: { code: -32600, message: 'no active turn to steer' } });
		assert.strictEqual(await harness.handoff, false);
	});

	test('clears steering codex accepted but never echoed when the turn completes', async () => {
		const harness = await steerRunningTurn();
		const consumed = Event.toPromise(Event.filter(harness.agent.onDidChatProgress, signal => signal.kind === 'steering_consumed'));
		harness.peer.push({ id: harness.request.id, result: { turnId: 'app-turn' } });
		const sent = await harness.handoff;
		harness.notifyTurn('completed');
		const signal = await consumed;
		assert.deepStrictEqual({ sent, consumed: signal.kind === 'steering_consumed' ? { chat: signal.chat.toString(), id: signal.id } : undefined }, { sent: true, consumed: { chat: harness.chat.toString(), id: steering.id } });
	});
});

suite('CodexAgent early subagent events', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	async function startParentTurn(id: string) {
		const harness = await startNativeTurn(disposables, id);
		const spawn = (itemId: string, status: 'inProgress' | 'completed', child?: string, threadId = harness.threadId) => harness.peer.push({
			method: status === 'inProgress' ? 'item/started' : 'item/completed',
			params: {
				threadId, turnId: threadId === harness.threadId ? 'app-turn' : `${threadId}-turn`, startedAtMs: 0, completedAtMs: 0,
				item: { type: 'collabAgentToolCall', id: itemId, tool: 'spawnAgent', status, senderThreadId: threadId, receiverThreadIds: child ? [child] : [], prompt: 'Edit the file', model: null, reasoningEffort: null, agentsStates: {} },
			},
		});
		const edit = (child: string, status: 'inProgress' | 'completed' = 'completed') => harness.peer.push({
			method: status === 'inProgress' ? 'item/started' : 'item/completed',
			params: {
				threadId: child, turnId: `${child}-turn`, startedAtMs: 0, completedAtMs: 0,
				item: { type: 'fileChange', id: `${child}-edit`, status, changes: [{ path: URI.joinPath(harness.folder, 'edit.txt').fsPath, kind: { type: 'update', move_path: null }, diff: '' }] },
			},
		});
		return { ...harness, spawn, edit };
	}

	test('replays child events that arrive before the spawnAgent call completes', async () => {
		const harness = await startParentTurn('early-child');
		const childActions: string[] = [];
		disposables.add(harness.agent.onDidChatProgress(signal => {
			if (signal.kind === 'action' && signal.parentToolCallId !== undefined) {
				childActions.push(signal.action.type);
			}
		}));
		harness.spawn('spawn', 'inProgress');
		harness.edit('child-thread', 'inProgress');
		harness.edit('child-thread');
		harness.spawn('spawn', 'completed', 'child-thread');
		await timeout(0);
		assert.deepStrictEqual(childActions, [ActionType.ChatToolCallStart, ActionType.ChatToolCallDelta, ActionType.ChatToolCallReady, ActionType.ChatToolCallContentChanged, ActionType.ChatToolCallComplete]);
	});

	test('a replayed child edit keeps its arrival order before a sibling edit to the same file', async () => {
		const harness = await startParentTurn('interleaved-children');
		harness.spawn('spawn-first', 'inProgress');
		harness.spawn('spawn-second', 'inProgress');
		harness.edit('first-child');
		harness.spawn('spawn-second', 'completed', 'second-child');
		harness.edit('second-child');
		harness.spawn('spawn-first', 'completed', 'first-child');
		await timeout(0);
		const owner = [...harness.agent['_sessions'].values()].find(session => session.threadId === harness.threadId)!;
		const turns = harness.agent['_turnDiffs'].get(owner)!['_nativeTurns'];
		const lastEdit = (child: string) => turns.get(`${child}-turn`)!.fileSequences.get(URI.joinPath(harness.folder, 'edit.txt').fsPath)!.last;
		assert.deepStrictEqual(['second-child', 'first-child'].sort((a, b) => lastEdit(a) - lastEdit(b)), ['first-child', 'second-child']);
	});

	test('a reused child that finishes while a spawn is in flight still completes its turn edits', async () => {
		const harness = await startParentTurn('reused-child');
		const owner = [...harness.agent['_sessions'].values()].find(session => session.threadId === harness.threadId)!;
		const stored: string[][] = [];
		const tracker = disposables.add(new CodexTurnDiffTracker(async captures => { stored.push(captures.map(capture => capture.notification.turnId).sort()); }));
		harness.agent['_turnDiffs'].set(owner, tracker);
		tracker.start(harness.threadId, 'app-turn', 'host-turn');
		// A child whose subagent conversation completed in an earlier turn, given more work in this one.
		harness.agent['_childTurnDiffOwners'].set('reused-child', { parentSessionId: owner.sessionId, hostTurnId: 'host-turn' });
		harness.spawn('spawn', 'inProgress');
		harness.agent['_detachedChildTurnDiffs']('reused-child', 'reused-child-turn');
		harness.edit('reused-child');
		harness.peer.push({ method: 'turn/completed', params: { threadId: 'reused-child', turn: { id: 'reused-child-turn', items: [], itemsView: 'full', status: 'completed', error: null, startedAt: 1, completedAt: 2, durationMs: null } } });
		harness.spawn('spawn', 'completed');
		harness.notifyTurn('completed');
		await timeout(0);
		assert.deepStrictEqual(stored, [['app-turn', 'reused-child-turn']]);
	});

	async function startCompletedChild(id: string, initialUserMessage = 'Edit the file') {
		const harness = await startParentTurn(id);
		const childThreadId = `${id}-thread`;
		const signals: AgentSignal[] = [];
		disposables.add(harness.agent.onDidChatProgress(signal => signals.push(signal)));
		harness.spawn('spawn', 'inProgress');
		harness.spawn('spawn', 'completed', childThreadId);
		const startTurn = (turnId: string) => harness.peer.push({ method: 'turn/started', params: { threadId: childThreadId, turn: { id: turnId, rootTurnId: null, items: [], itemsView: 'notLoaded', status: 'inProgress', error: null, startedAt: 1, completedAt: null, durationMs: null } } });
		const completeTurn = (turnId: string) => harness.peer.push({ method: 'turn/completed', params: { threadId: childThreadId, turn: { id: turnId, rootTurnId: null, items: [], itemsView: 'notLoaded', status: 'completed', error: null, startedAt: 1, completedAt: 2, durationMs: 1000 } } });
		const startUserMessage = (turnId: string, itemId: string, text: string) => harness.peer.push({ method: 'item/started', params: { threadId: childThreadId, turnId, startedAtMs: 0, item: { type: 'userMessage', id: itemId, clientId: null, content: [{ type: 'text', text, text_elements: [] }] } } });
		const startAgentMessage = (turnId: string, itemId: string, text: string) => harness.peer.push({ method: 'item/started', params: { threadId: childThreadId, turnId, startedAtMs: 0, item: { type: 'agentMessage', id: itemId, text, phase: null, memoryCitation: null, delivery: null, questions: null } } });
		const sendInput = (prompt: string) => {
			const item = { type: 'collabAgentToolCall', id: `send-input-${prompt}`, tool: 'sendInput', status: 'inProgress', senderThreadId: harness.threadId, receiverThreadIds: [childThreadId], prompt, model: null, reasoningEffort: null, agentsStates: {} };
			harness.peer.push({ method: 'item/started', params: { threadId: harness.threadId, turnId: 'app-turn', startedAtMs: 0, item } });
			harness.peer.push({ method: 'item/completed', params: { threadId: harness.threadId, turnId: 'app-turn', completedAtMs: 0, item: { ...item, status: 'completed' } } });
		};
		startTurn('child-turn-1');
		startUserMessage('child-turn-1', 'child-turn-1-user', initialUserMessage);
		completeTurn('child-turn-1');
		await timeout(0);
		const started = signals.find((signal): signal is Extract<AgentSignal, { kind: 'subagent_started' }> => signal.kind === 'subagent_started');
		assert.ok(started);
		return { ...harness, childThreadId, signals, started, startTurn, completeTurn, startUserMessage, startAgentMessage, sendInput };
	}

	test('delivers a later child prompt only when its item arrives on the original spawn route', async () => {
		const harness = await startCompletedChild('resumed-child-chat');
		harness.sendInput('Edit the file');
		harness.startTurn('child-turn-2');
		await timeout(0);
		const resumedBeforeDelivery = harness.signals.filter(signal => signal.kind === 'subagent_resumed').length;

		harness.startUserMessage('child-turn-2', 'child-turn-2-user', 'Edit the file');
		harness.startAgentMessage('child-turn-2', 'child-turn-2-answer', 'Follow-up answer');
		await timeout(0);

		assert.deepStrictEqual({
			resumedBeforeDelivery,
			childActions: harness.signals.flatMap(signal => signal.kind === 'action' && signal.parentToolCallId !== undefined ? [{ type: signal.action.type, toolCallId: signal.parentToolCallId }] : []),
			spawns: harness.signals.filter(signal => signal.kind === 'subagent_started').length,
			completed: harness.signals.filter(signal => signal.kind === 'subagent_completed').length,
			resumed: harness.signals.flatMap(signal => signal.kind === 'subagent_resumed' ? [{ toolCallId: signal.toolCallId, message: signal.message }] : []),
		}, {
			resumedBeforeDelivery: 0,
			childActions: [{ type: ActionType.ChatResponsePart, toolCallId: harness.started.toolCallId }],
			spawns: 1,
			completed: 1,
			resumed: [{ toolCallId: harness.started.toolCallId, message: { text: 'Edit the file', origin: { kind: MessageKind.User } } }],
		});
	});

	test('keeps a buffered subagent reply in its original visible turn', async () => {
		const harness = await startCompletedChild('buffered-child-reply');
		const threadId = harness.childThreadId;
		const turnId = 'child-turn-2';
		harness.startTurn(turnId);
		harness.startUserMessage(turnId, 'assignment', 'Run the command');
		await timeout(0);
		harness.signals.length = 0;

		const command = {
			type: 'commandExecution', id: 'cmd', command: 'echo old', cwd: harness.folder.fsPath, processId: null,
			source: 'agent', status: 'inProgress', commandActions: [], aggregatedOutput: null, exitCode: null, durationMs: null,
		};
		harness.peer.push({ method: 'item/started', params: { threadId, turnId, startedAtMs: 0, item: command } });
		harness.startAgentMessage(turnId, 'old-reply', 'Old reply:');
		harness.peer.push({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'old-reply', delta: ' streamed text' } });
		harness.startUserMessage(turnId, 'follow-up', 'Follow up');
		harness.startAgentMessage(turnId, 'new-reply', 'New reply');
		harness.peer.push({ method: 'item/completed', params: { threadId, turnId, completedAtMs: 1, item: { ...command, status: 'completed', aggregatedOutput: 'old\n', exitCode: 0, durationMs: 1 } } });
		await timeout(0);

		const events = harness.signals.flatMap(signal => {
			if (signal.kind === 'subagent_completed' || signal.kind === 'subagent_resumed') {
				return [signal.kind];
			}
			if (signal.kind !== 'action' || !signal.parentToolCallId) {
				return [];
			}
			const { action } = signal;
			if (action.type === ActionType.ChatToolCallComplete) {
				return ['tool complete'];
			}
			if (action.type === ActionType.ChatDelta) {
				return [action.content];
			}
			return action.type === ActionType.ChatResponsePart && action.part.kind === ResponsePartKind.Markdown
				? [action.part.content.trim()] : [];
		});
		assert.deepStrictEqual(events, ['tool complete', 'Old reply:', ' streamed text', 'subagent_completed', 'subagent_resumed', 'New reply']);
	});

	test('keeps subagent usage and model calls with their visible turns across a queued follow-up', async () => {
		const harness = await startParentTurn('same-native-child-usage');
		const childThreadId = 'same-native-child-usage-thread';
		const childTurnId = 'same-native-child-turn';
		const signals: AgentSignal[] = [];
		disposables.add(harness.agent.onDidChatProgress(signal => signals.push(signal)));
		const connection = harness.agent['_connection'];
		assert.ok(connection.kind === 'ready');
		harness.peer.disposables.add(connection.client.onNotification('thread/tokenUsage/updated', params => harness.agent['_dispatchTokenUsageUpdated'](params)));

		harness.spawn('spawn', 'inProgress');
		harness.spawn('spawn', 'completed', childThreadId);
		harness.peer.push({ method: 'turn/started', params: { threadId: childThreadId, turn: { id: childTurnId, rootTurnId: null, items: [], itemsView: 'notLoaded', status: 'inProgress', error: null, startedAt: 1, completedAt: null, durationMs: null } } });
		harness.peer.push({ method: 'item/started', params: { threadId: childThreadId, turnId: childTurnId, startedAtMs: 0, item: { type: 'userMessage', id: 'initial-child-message', clientId: null, content: [{ type: 'text', text: 'Edit the file', text_elements: [] }] } } });
		const breakdown = (tokens: number) => ({ inputTokens: tokens, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: tokens });
		const notifyUsage = (total: number, last: number) => harness.peer.push({
			method: 'thread/tokenUsage/updated',
			params: { threadId: childThreadId, turnId: childTurnId, tokenUsage: { last: breakdown(last), total: breakdown(total), modelContextWindow: 200000 } },
		});
		const commandItem = {
			type: 'commandExecution', id: 'old-tool', command: 'echo old', cwd: harness.folder.fsPath, processId: null,
			source: 'agent', status: 'inProgress', commandActions: [], aggregatedOutput: null, exitCode: null, durationMs: null,
		};
		notifyUsage(100, 100);
		harness.peer.push({ method: 'item/started', params: { threadId: childThreadId, turnId: childTurnId, startedAtMs: 0, item: commandItem } });
		harness.peer.push({ method: 'item/started', params: { threadId: childThreadId, turnId: childTurnId, startedAtMs: 0, item: { type: 'userMessage', id: 'follow-up-child-message', clientId: null, content: [{ type: 'text', text: 'Follow up', text_elements: [] }] } } });
		// Codex also emits token usage for rate-limit refreshes without a new model call.
		notifyUsage(100, 100);
		notifyUsage(140, 40);
		await timeout(0);
		assert.strictEqual(signals.filter(signal => signal.kind === 'model_call_completed' && signal.parentToolCallId).length, 1);
		harness.peer.push({ method: 'item/completed', params: { threadId: childThreadId, turnId: childTurnId, completedAtMs: 1, item: { ...commandItem, status: 'completed', aggregatedOutput: 'old\n', exitCode: 0, durationMs: 1 } } });
		await timeout(0);

		const events = signals.flatMap((signal): (string | { totals: number[] | undefined; directTotals: number[] | undefined })[] => {
			if (signal.kind === 'subagent_resumed') {
				return ['resumed'];
			}
			if (signal.kind === 'model_call_completed' && signal.parentToolCallId) {
				return ['model-call-complete'];
			}
			if (signal.kind !== 'action' || !signal.parentToolCallId) {
				return [];
			}
			if (signal.action.type === ActionType.ChatUsage) {
				const { turnTokenTotals, directTurnTokenTotals } = readUsageInfoMeta(signal.action.usage);
				return [{ totals: turnTokenTotals?.map(total => total.inputTokens), directTotals: directTurnTokenTotals?.map(total => total.inputTokens) }];
			}
			return signal.action.type === ActionType.ChatToolCallComplete ? ['tool-complete'] : [];
		});
		assert.deepStrictEqual(events, [
			{ totals: [100], directTotals: [100] },
			'model-call-complete',
			'tool-complete',
			'resumed',
			{ totals: [40], directTotals: [40] },
			'model-call-complete',
		]);
	});

	test('unwraps delegated child prompts before skipping the opening echo and showing follow-ups', async () => {
		const wrap = (input: string) => `<codex_delegation><source_thread_id>parent-thread</source_thread_id><input>${input}</input></codex_delegation>`;
		const harness = await startCompletedChild('delegated-child', wrap('Edit the file'));
		harness.startTurn('child-turn-2');
		harness.startUserMessage('child-turn-2', 'child-turn-2-user', wrap('Check &lt;main&gt; &amp; report'));
		await timeout(0);

		assert.deepStrictEqual(harness.signals.flatMap(signal => signal.kind === 'subagent_resumed' ? [signal.message?.text] : []), ['Check <main> & report']);
	});

	test('attributes a reused child turn to the parent turn that sent it more work', async () => {
		const harness = await startCompletedChild('reused-child-diff-owner');
		const parent = [...harness.agent['_sessions'].values()].find(session => session.threadId === harness.threadId)!;
		parent.hostTurnIdByAppTurnId.set('app-turn', 'followup-parent-turn');
		harness.sendInput('Follow up');
		harness.startTurn('child-turn-2');
		await timeout(0);
		assert.deepStrictEqual({
			owner: harness.agent['_childTurnDiffOwners'].get(harness.childThreadId)?.hostTurnId,
			turn: harness.agent['_turnDiffs'].get(parent)!['_nativeTurns'].get('child-turn-2')?.hostTurnId,
		}, { owner: 'followup-parent-turn', turn: 'followup-parent-turn' });
	});

	test('disposing the session settles spawns its children started', async () => {
		const harness = await startParentTurn('disposed-spawner');
		harness.spawn('spawn', 'inProgress');
		harness.spawn('spawn', 'completed', 'child-thread');
		harness.spawn('nested-spawn', 'inProgress', undefined, 'child-thread');
		await timeout(0);
		const disposing = harness.agent.chats.disposeChat(harness.chat, harness.context);
		const answering = (async () => {
			for (; ;) {
				const request = await Promise.race([readNextRequest(harness.peer.outbound), disposing.then(() => undefined)]);
				if (!request) {
					return;
				}
				harness.peer.push({ id: request.id, result: {} });
			}
		})();
		await disposing;
		await answering;
		assert.deepStrictEqual({ spawns: [...harness.agent['_spawnsInFlight'].keys()], children: [...harness.agent['_subagentsByThreadId'].keys()] }, { spawns: [], children: [] });
	});
});

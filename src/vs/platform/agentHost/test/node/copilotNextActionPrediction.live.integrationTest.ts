/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CopilotClient, type CopilotClientOptions, type CopilotSession, type CreateSessionOptions, type MessageOptions, type NextActionPredictionOptions, type ResumeSessionOptions, type SessionEvent } from '@microsoft/copilot-sdk';
import assert from 'assert';
import { execFileSync } from 'child_process';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { DeferredPromise, raceTimeout, timeout } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { join } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { INativeEnvironmentService } from '../../../environment/common/environment.js';
import { AbstractNativeEnvironmentService } from '../../../environment/common/environmentService.js';
import { FileService } from '../../../files/common/fileService.js';
import { IFileService } from '../../../files/common/files.js';
import { DiskFileSystemProvider } from '../../../files/node/diskFileSystemProvider.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../instantiation/common/serviceCollection.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import product from '../../../product/common/product.js';
import { IProductService } from '../../../product/common/productService.js';
import { ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { AgentSession, fixedChatOwnerRef, GITHUB_COPILOT_PROTECTED_RESOURCE, type AgentSignal, type IAgentChatContext, type IAgentNextActionPredictionChange } from '../../common/agent.js';
import type { IAgentHostNextActionPredictionSnapshot, IAgentHostNextActionSuggestion } from '../../common/agentHostNextActionPrediction.js';
import { AgentHostAutoReplyAnswer, AgentHostNextActionPredictionEnabledConfigKey, AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey, AgentHostNextActionPredictionHarnessApplySteersConfigKey, AgentHostNextActionPredictionIncludeUnsentInputConfigKey } from '../../common/agentHostSchema.js';
import { isAnsweredByNextActionPrediction, isNextActionPredictionSteerMessage, readNextActionSuggestionId, withNextActionSuggestionId, withoutAnsweredByNextActionPrediction } from '../../common/meta/agentNextActionPredictionMeta.js';
import { normalizeCAPIBilling } from '../../common/meta/vscode/agentModelPricing.js';
import { IAgentHostOTelService, NullAgentHostOTelService } from '../../common/otel/agentHostOTelService.js';
import { ISessionDataService } from '../../common/sessionDataService.js';
import { SessionConfigKey } from '../../common/sessionConfigKeys.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { buildDefaultChatUri, ChatInputAnswerState, ChatInputResponseKind, MessageKind, ResponsePartKind, ToolCallStatus } from '../../common/state/sessionState.js';
import type { IAgentConfigurationService } from '../../node/agentConfigurationService.js';
import { AgentHostClientConnectionService, IAgentHostClientConnectionService } from '../../node/agentHostClientConnectionService.js';
import type { IAgentHostChatOwnershipService } from '../../node/agentHostChatOwnershipService.js';
import type { IAgentHostProviderService } from '../../node/agentHostProviderService.js';
import { registerAgentHostCoreServices, registerAgentHostHostServices } from '../../node/agentHostServices.js';
import { createAgentServiceFoundation } from '../../node/agentServiceFoundation.js';
import { AgentServiceNextActionPrediction } from '../../node/agentServiceNextActionPrediction.js';
import { getAppNodeModulesUri } from '../../node/appNodeModules.js';
import { IByokLmBridgeRegistry, NullByokLmBridgeRegistry } from '../../node/byokLmBridgeRegistry.js';
import { CopilotAgent } from '../../node/copilot/copilotAgent.js';
import { composerInputId } from '../../node/copilot/copilotNextActionPrediction.js';
import { resolveCopilotRuntimePaths } from '../../node/copilot/copilotRuntimePaths.js';
import { SessionDataService } from '../../node/sessionDataService.js';
import { createTestAgentHostProxyResolver } from './agentServiceTestUtils.js';
import { createIsolatedProviderEnvironment } from './providerTestEnvironment.js';

/*
 * Next Action Prediction against the real Copilot runtime and a real model, through VS Code's own agent-host code: the
 * production `CopilotAgent` (its launcher builds the session options, `CopilotAgentSession` wires the bridge, the hub
 * serves the chats) and the agent service's routing layer, as VS Code's windows reach them. Never in CI: it runs only
 * with `VSCODE_NAP_LIVE=1` and a GitHub token in `VSCODE_NAP_LIVE_GITHUB_TOKEN` (or `GITHUB_TOKEN`), which reaches the
 * runtime only as the client's `github.token`. Every runtime gets an isolated home: `VSCODE_NAP_LIVE_HOME` names a
 * directory that is kept for inspection, else a temporary one is removed afterwards.
 *
 * ./scripts/test-integration.sh --run src/vs/platform/agentHost/test/node/copilotNextActionPrediction.live.integrationTest.ts
 *
 * The chat model is the cheapest the runtime offers, or `VSCODE_NAP_LIVE_MODEL`. NAP decides on its own default model.
 * The prompt checks read NAP's decision log, which keeps prompts by default for staff accounts. Where VS Code has no
 * part (another client turning NAP on, a standing intention for the harness to steer by), the test calls the session as
 * that other client would. The workbench's side is covered by its own unit tests.
 */

const liveEnabled = process.env.VSCODE_NAP_LIVE === '1' && !!(process.env.VSCODE_NAP_LIVE_GITHUB_TOKEN || process.env.GITHUB_TOKEN);
const TOKEN_ENVIRONMENT_KEYS = ['VSCODE_NAP_LIVE_GITHUB_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN', 'COPILOT_GITHUB_TOKEN', 'COPILOT_SDK_AUTH_TOKEN', 'GITHUB_COPILOT_TOKEN'];
const WINDOW = 'window-1';
/** What a run observed beyond its assertions, written to `nap-live-notes.json` in a kept home (the runner allows no console output). */
const notes: Record<string, unknown> = {};
const AGENTS_WINDOW_PRESENCE = { clientFocused: true, sessionVisible: true, inputFocused: true, windowKind: 'agents' as const };

// ---- what the runtime saw ------------------------------------------------------------------------

/** A session the launcher created or resumed, with the Next Action Prediction option it sent. */
interface IOpenedSession {
	readonly kind: 'create' | 'resume';
	readonly sessionId: string;
	/** Whether the options carried `execution.nextActionPrediction` at all, and its value. */
	readonly sentOption: boolean;
	readonly option: NextActionPredictionOptions | undefined;
	readonly session: CopilotSession;
	readonly events: SessionEvent[];
	/** The session's methods as another client of it calls them: unrecorded, since VS Code didn't make the call. */
	readonly otherClient: {
		updateOptions(nextActionPrediction: NextActionPredictionOptions): Promise<unknown>;
		get(): ReturnType<CopilotSession['rpc']['nextActionPrediction']['get']>;
	};
}

interface IRuntimeCall {
	readonly sessionId: string;
	readonly method: string;
	readonly params: Record<string, unknown>;
	outcome?: 'ok' | 'error';
	error?: string;
	result?: unknown;
}

const KEPT_EVENT_TYPES = new Set(['next_action_prediction.changed', 'user_input.requested', 'user_input.completed', 'elicitation.requested', 'elicitation.completed', 'user.message', 'tool.execution_complete', 'session.error', 'session.idle']);

/** Records what VS Code's code sent the runtime: the create and resume options, every NAP call and every send. */
class RuntimeObserver {
	readonly opened: IOpenedSession[] = [];
	readonly calls: IRuntimeCall[] = [];
	readonly sends: { readonly sessionId: string; readonly prompt: string; readonly nextActionSuggestionId?: string }[] = [];

	attach(kind: IOpenedSession['kind'], session: CopilotSession, execution: { readonly nextActionPrediction?: NextActionPredictionOptions } | undefined): void {
		const events: SessionEvent[] = [];
		session.on(event => {
			if (KEPT_EVENT_TYPES.has(event.type)) {
				events.push(event);
			}
		});
		const sentOption = !!execution && Object.prototype.hasOwnProperty.call(execution, 'nextActionPrediction');
		const { update } = session.rpc.options;
		const { get } = session.rpc.nextActionPrediction;
		this.opened.push({
			kind, sessionId: session.sessionId, sentOption, option: execution?.nextActionPrediction && JSON.parse(JSON.stringify(execution.nextActionPrediction)), session, events,
			otherClient: { updateOptions: nextActionPrediction => update({ execution: { nextActionPrediction } }), get },
		});
		const record = (target: Record<string, unknown>, key: string, method: string) => {
			const original = target[key] as (params?: Record<string, unknown>) => Promise<unknown>;
			target[key] = async (params?: Record<string, unknown>) => {
				const call: IRuntimeCall = { sessionId: session.sessionId, method, params: JSON.parse(JSON.stringify(params ?? {})) };
				this.calls.push(call);
				try {
					const result = await original(params);
					call.outcome = 'ok';
					call.result = result;
					return result;
				} catch (error) {
					call.outcome = 'error';
					call.error = `${(error as { code?: unknown }).code ?? ''} ${(error as Error).message ?? error}`;
					throw error;
				}
			};
		};
		const nap = session.rpc.nextActionPrediction as unknown as Record<string, unknown>;
		for (const key of Object.keys(nap)) {
			record(nap, key, `nextActionPrediction.${key}`);
		}
		record(session.rpc.options as unknown as Record<string, unknown>, 'update', 'options.update');
		const sendable = session as unknown as { send(options: string | MessageOptions): Promise<string> };
		const send = sendable.send.bind(session);
		sendable.send = options => {
			const sent = typeof options === 'string' ? { prompt: options } : options;
			this.sends.push({ sessionId: session.sessionId, prompt: sent.prompt, ...(sent.nextActionSuggestionId ? { nextActionSuggestionId: sent.nextActionSuggestionId } : {}) });
			return send(options);
		};
	}

	callsOf(method: string, since = 0): IRuntimeCall[] {
		return this.calls.slice(since).filter(c => c.method === `nextActionPrediction.${method}` || c.method === method);
	}

	latest(sessionId: string): IOpenedSession | undefined {
		return this.opened.findLast(o => o.sessionId === sessionId);
	}

	changes(sessionId: string): { epoch: number; revision: number; suggestions: { id: string; kind: string; text: string; trigger: string; applied?: boolean }[] }[] {
		return this.opened.filter(o => o.sessionId === sessionId).flatMap(o => o.events)
			.filter(e => e.type === 'next_action_prediction.changed')
			.map(e => e.data as { epoch: number; revision: number; suggestions: { id: string; kind: string; text: string; trigger: string; applied?: boolean }[] });
	}

	/** One line per call, for a failure's message: method, outcome and the keys it sent. */
	summary(): string {
		return this.calls.map(c => `${c.method} ${c.outcome ?? 'pending'}${c.error ? ` (${c.error})` : ''} ${Object.keys(c.params).join(',')}`).join('\n');
	}
}

class LiveCopilotClient extends CopilotClient {
	constructor(options: CopilotClientOptions, private readonly _observer: RuntimeObserver) {
		super(options);
	}

	override async createSession(config: CreateSessionOptions): Promise<CopilotSession> {
		const session = await super.createSession(config);
		this._observer.attach('create', session, config.execution);
		return session;
	}

	override async resumeSession(sessionId: string, config: ResumeSessionOptions): Promise<CopilotSession> {
		const session = await super.resumeSession(sessionId, config);
		this._observer.attach('resume', session, config.execution);
		return session;
	}
}

class TestEnvironmentService extends AbstractNativeEnvironmentService { }

/** The production agent with its runtime in an isolated home, the test's experiment settings, and no ambient credential. */
class LiveCopilotAgent extends CopilotAgent {
	home = '';
	runtimeEnvironment: Record<string, string> = {};
	observer = new RuntimeObserver();
	readonly clients: CopilotClient[] = [];
	configuration: IAgentConfigurationService | undefined;

	protected override _createCopilotClient(options: CopilotClientOptions): CopilotClient {
		const runtime = options.runtime;
		assert.ok(runtime?.kind === 'spawned-stdio');
		const copilotHome = runtime.env?.COPILOT_HOME;
		assert.ok(copilotHome?.startsWith(this.home), 'The runtime must use the test\'s Copilot home');
		const env: Record<string, string | undefined> = { ...createIsolatedProviderEnvironment(this.home, runtime.env), COPILOT_HOME: copilotHome, ...this.runtimeEnvironment };
		for (const key of TOKEN_ENVIRONMENT_KEYS) {
			delete env[key];
		}
		const client = new LiveCopilotClient({ ...options, runtime: { ...runtime, env } }, this.observer);
		this.clients.push(client);
		return client;
	}
}

function createLiveAgent(store: DisposableStore, home: string, rootConfiguration: Record<string, unknown>, runtimeEnvironment: Record<string, string>): LiveCopilotAgent {
	// Chromium's fetch, the Electron test runner's: undici's needs Node's performance hooks.
	const fetchFn = globalThis.fetch;
	const logService = new NullLogService();
	const productService: IProductService = { ...product, _serviceBrand: undefined };
	const fileService = store.add(new FileService(logService));
	store.add(fileService.registerProvider(Schemas.file, store.add(new DiskFileSystemProvider(logService))));
	const environment = new TestEnvironmentService({ _: [], 'user-data-dir': home }, { homeDir: home, userDataDir: home, tmpDir: home }, productService);
	const services = new ServiceCollection(
		[INativeEnvironmentService, environment],
		[IProductService, productService],
		[ILogService, logService],
		[IFileService, fileService],
		[ISessionDataService, new SessionDataService(URI.file(home), fileService, logService)],
		[ITelemetryService, NullTelemetryService],
		[IByokLmBridgeRegistry, new NullByokLmBridgeRegistry()],
		[IAgentHostClientConnectionService, store.add(new AgentHostClientConnectionService())],
	);
	const foundation = createAgentServiceFoundation({
		services, owned: store, logService, productService,
		transientProxyConfiguration: false,
		proxyResolver: createTestAgentHostProxyResolver(fetchFn),
		fetchFn,
	});
	foundation.configurationService.updateRootConfig(rootConfiguration);
	registerAgentHostCoreServices(services, { storageResource: undefined, fetchFn, gitHubServiceOptions: foundation.gitHubServiceOptions });
	registerAgentHostHostServices(services, { userDataPath: URI.file(home), fetchFn, byok: { kind: 'unavailable' } });
	services.set(IAgentHostOTelService, NullAgentHostOTelService);
	const instantiationService = store.add(new InstantiationService(services, true));
	const agent = store.add(instantiationService.createInstance(LiveCopilotAgent));
	agent.home = home;
	agent.runtimeEnvironment = runtimeEnvironment;
	agent.configuration = foundation.configurationService;
	return agent;
}

// ---- helpers -------------------------------------------------------------------------------------

async function until<T>(what: string, read: () => T | undefined | false | Promise<T | undefined | false>, ms: number, diagnostics: () => string = () => ''): Promise<T> {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		const value = await read();
		if (value !== undefined && value !== false) {
			return value;
		}
		await timeout(500);
	}
	throw new Error(`Timed out waiting for ${what}.\n${diagnostics()}`);
}

function readJsonl(dir: string): Record<string, unknown>[] {
	if (!existsSync(dir)) {
		return [];
	}
	return readdirSync(dir).filter(name => name.endsWith('.jsonl')).flatMap(name => readFileSync(join(dir, name), 'utf8').split('\n').filter(Boolean).flatMap(line => {
		try {
			return [JSON.parse(line) as Record<string, unknown>];
		} catch {
			return [];
		}
	}));
}

function telemetry(napHome: string, name: string, actionId: string): Record<string, string>[] {
	return readJsonl(join(napHome, 'telemetry'))
		.filter(r => r.name === `copilot-nap-focus/${name}` && (r.properties as Record<string, string> | undefined)?.action_id === actionId)
		.map(r => r.properties as Record<string, string>);
}

/** The moves the runtime kept, in each account's activity store (`activity-<account>/raw`). */
function activityRecords(napHome: string): Record<string, unknown>[] {
	return existsSync(napHome) ? readdirSync(napHome).filter(name => name.startsWith('activity')).flatMap(name => readJsonl(join(napHome, name, 'raw'))) : [];
}

/** The decision prompts NAP logged for a session, as text: `logging.prompts` is on by default for staff accounts. */
function decisionPrompts(napHome: string, sdkSessionId: string): string[] {
	return readJsonl(join(napHome, 'decisions')).filter(r => String(r.session ?? '').includes(sdkSessionId)).map(r => JSON.stringify(r));
}

function isAfter(a: { epoch: number; revision: number }, b: { epoch: number; revision: number }): boolean {
	return a.epoch > b.epoch || (a.epoch === b.epoch && a.revision > b.revision);
}

async function createWorkspace(path: string): Promise<URI> {
	await mkdir(path, { recursive: true });
	// The repository bounds instruction discovery to the test's files.
	execFileSync('git', ['-c', 'init.defaultBranch=main', 'init', '--quiet', '--template='], { cwd: path });
	execFileSync('git', ['config', 'gc.auto', '0'], { cwd: path });
	execFileSync('git', ['config', 'maintenance.auto', 'false'], { cwd: path });
	await writeFile(join(path, 'README.md'), '# NAP live test\n');
	return URI.file(path);
}

/** One live agent with the agent service's Next Action Prediction routing over it, as VS Code's windows reach it. */
class LiveHost {
	readonly store = new DisposableStore();
	readonly agent: LiveCopilotAgent;
	readonly service: AgentServiceNextActionPrediction;
	/** What the service published to the windows, and what the provider's hub (its bridges) fired. */
	readonly published: IAgentHostNextActionPredictionSnapshot[] = [];
	readonly bridged: IAgentNextActionPredictionChange[] = [];
	readonly signals: AgentSignal[] = [];
	private readonly _owners = new Map<string, string>();

	constructor(readonly home: string, rootConfiguration: Record<string, unknown>, runtimeEnvironment: Record<string, string>, readonly workspace: URI) {
		this.agent = createLiveAgent(this.store, home, rootConfiguration, runtimeEnvironment);
		this.service = this.store.add(new AgentServiceNextActionPrediction(
			upcastPartial<IAgentHostProviderService>({ getProviders: () => [this.agent], onDidRegisterProvider: Event.None, getProviderForChat: () => this.agent }),
			upcastPartial<IAgentHostChatOwnershipService>({ getChatOwner: chat => this._owners.get(chat) }),
		));
		this.store.add(this.service.onDidChange(s => this.published.push(s)));
		this.store.add(this.agent.nextActionPrediction.onDidChange(c => this.bridged.push(c)));
		this.store.add(this.agent.onDidChatProgress(signal => {
			this.signals.push(signal);
			if (signal.kind === 'pending_confirmation') {
				this.agent.respondToPermissionRequest(signal.state.toolCallId, true);
			}
		}));
	}

	get napHome(): string {
		return join(this.home, '.copilot', 'next-action-prediction');
	}

	async start(token: string): Promise<string> {
		assert.ok(await this.agent.authenticate(GITHUB_COPILOT_PROTECTED_RESOURCE.resource, token), 'The agent did not accept the GitHub token');
		await until('the models', () => this.agent.models.get().length > 0 && this.agent.clients.length > 0, 120_000);
		// The cheapest chat model the runtime offers, unless the run names one.
		const offered = new Set(this.agent.models.get().map(m => m.id));
		const listed = await until('a client that lists models', async () => {
			for (const client of [...this.agent.clients].reverse()) {
				// As the agent lists them, with the account's token.
				const models = (await client.rpc.models.list({ gitHubToken: token }).catch(() => undefined))?.models;
				if (models?.length) {
					return models;
				}
			}
			return undefined;
		}, 60_000);
		const priced = listed
			// Copilot's own models: an organization's provider models (`org/provider/model`) need the provider's configuration.
			.filter(m => offered.has(m.id) && m.id !== 'auto' && !m.id.includes('/'))
			.map(m => {
				// Priced as the model picker prices them: a premium multiplier, else input and output per million tokens.
				const billing = normalizeCAPIBilling(m.billing);
				const prices = billing?.tokenPrices;
				return { id: m.id, cost: billing?.multiplier ?? ((prices?.inputPrice ?? Number.POSITIVE_INFINITY) + (prices?.outputPrice ?? Number.POSITIVE_INFINITY)) };
			})
			.sort((x, y) => x.cost - y.cost);
		const wanted = process.env.VSCODE_NAP_LIVE_MODEL || priced[0]?.id;
		assert.ok(wanted && offered.has(wanted), `No such model ${wanted}. Offered: ${priced.map(m => `${m.id} (${m.cost})`).join(', ')}`);
		notes.chatModel = wanted;
		notes.offeredModels = priced.map(m => `${m.id} (${m.cost})`);
		return wanted;
	}

	async createChat(name: string, model: string): Promise<{ chat: URI; context: IAgentChatContext; sdkSessionId: string }> {
		const resource = AgentSession.uri('copilotcli', generateUuid());
		const context: IAgentChatContext = { resource, owner: fixedChatOwnerRef(resource), sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false };
		const chat = URI.parse(buildDefaultChatUri(resource));
		this._owners.set(chat.toString(), resource.toString());
		const opened = this.agent.observer.opened.length;
		await this.agent.chats.createChat(chat, context, { model: { id: model }, workingDirectories: [this.workspace], config: { [SessionConfigKey.AutoApprove]: 'autoApprove' } });
		const created = await until(`the SDK session of ${name}`, () => this.agent.observer.opened.slice(opened).find(o => o.kind === 'create'), 60_000);
		return { chat, context, sdkSessionId: created.sessionId };
	}

	/** Sends through the agent as the agent service does: the suggestion id read from the message's `_meta`. */
	async send(chat: URI, context: IAgentChatContext, text: string, meta?: Record<string, unknown>, ms = 300_000): Promise<string> {
		const turnId = generateUuid();
		const completed = new DeferredPromise<void>();
		const failure = new DeferredPromise<string>();
		const listener = this.agent.onDidChatProgress(signal => {
			if (signal.kind === 'action' && signal.resource.toString() === chat.toString()) {
				if (signal.action.type === ActionType.ChatTurnComplete && signal.action.turnId === turnId) {
					void completed.complete();
				} else if (signal.action.type === ActionType.ChatError && signal.action.turnId === turnId) {
					void failure.complete(JSON.stringify(signal.action.part));
				}
			}
		});
		try {
			const nextActionSuggestionId = readNextActionSuggestionId(meta);
			await this.agent.chats.prepareTurn?.(chat, turnId, [this.workspace], context);
			await this.agent.chats.sendMessage(chat, text, [this.workspace], undefined, turnId, undefined, { ...context, ...(nextActionSuggestionId ? { nextActionSuggestionId } : {}) });
			const result = await raceTimeout(Promise.race([completed.p.then(() => 'ok'), failure.p]), ms);
			assert.strictEqual(result, 'ok', `The turn did not complete: ${result ?? 'timed out'}`);
			return turnId;
		} finally {
			listener.dispose();
		}
	}

	publishedFor(chat: URI): IAgentHostNextActionPredictionSnapshot[] {
		return this.published.filter(s => s.chat === chat.toString());
	}

	signalsFor(chat: URI): AgentSignal[] {
		return this.signals.filter(s => s.kind === 'action' && s.resource.toString() === chat.toString());
	}

	async dispose(): Promise<void> {
		try {
			await this.agent.shutdown();
		} finally {
			this.store.dispose();
		}
	}
}

// ---- the tests -----------------------------------------------------------------------------------

(liveEnabled ? suite : suite.skip)('Copilot Next Action Prediction (live)', function () {
	this.timeout(20 * 60_000);

	let base: string;
	let keepBase = false;
	let token = '';
	/** The test process's environment before the suite set the Copilot home and NAP's settings. */
	const restoreEnvironment = new Map<string, string | undefined>();
	const setEnvironment = (key: string, value: string) => {
		if (!restoreEnvironment.has(key)) {
			restoreEnvironment.set(key, process.env[key]);
		}
		process.env[key] = value;
	};

	suiteSetup(async () => {
		token = process.env.VSCODE_NAP_LIVE_GITHUB_TOKEN || process.env.GITHUB_TOKEN || '';
		// The token reaches the runtime only as the client's credential, never through the environment.
		for (const key of TOKEN_ENVIRONMENT_KEYS) {
			delete process.env[key];
		}
		keepBase = !!process.env.VSCODE_NAP_LIVE_HOME;
		base = keepBase ? process.env.VSCODE_NAP_LIVE_HOME! : await mkdtemp(join(tmpdir(), 'nap-live-'));
		await mkdir(base, { recursive: true });
		const { runtimePath } = await resolveCopilotRuntimePaths(getAppNodeModulesUri());
		notes.runtime = runtimePath;
	});

	suiteTeardown(async () => {
		for (const [key, value] of restoreEnvironment) {
			if (value === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = value;
			}
		}
		token = '';
		if (base && keepBase) {
			await writeFile(join(base, 'nap-live-notes.json'), JSON.stringify(notes, undefined, '\t'));
		}
		if (base && !keepBase) {
			await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
		}
	});

	async function createHost(name: string, rootConfiguration: Record<string, unknown>): Promise<{ host: LiveHost; model: string }> {
		const home = join(base, name);
		await mkdir(home, { recursive: true });
		// The agent reads the Copilot home from the environment when it is set: never the user's.
		setEnvironment('COPILOT_HOME', join(home, '.copilot'));
		const host = new LiveHost(home, rootConfiguration, {
			COPILOT_CLI_ENABLED_FEATURE_FLAGS: 'NEXT_ACTION_PREDICTION',
			COPILOT_TELEMETRY_ENABLED: 'false',
			COPILOT_AUTO_UPDATE: 'false',
		}, await createWorkspace(join(home, 'workspace')));
		return { host, model: await host.start(token) };
	}

	suite('VS Code shows and reports', () => {
		let host: LiveHost;
		let model: string;
		let a: { chat: URI; context: IAgentChatContext; sdkSessionId: string };
		let reply: IAgentHostNextActionSuggestion;
		let replyTurn: string;
		const editedUri = 'file:///nap-live/edited-by-agent.ts';
		const outside = {
			resource: 'vscode-chat-session://local/nap-live-outside',
			provider: 'chatModel', title: 'Rate limiter for the uploads API', status: 'finished',
			createdAt: Date.now() - 2 * 3_600_000, lastActivityAt: Date.now() - 30 * 60_000, readState: { isRead: true }, archived: false,
			capabilities: { steering: false, queueing: true, inputSuggestions: true, questions: true, planReview: false },
			fidelity: { reasoning: 'full', toolOutput: 'full', diffs: 'perEdit', timestamps: 'perEvent', modelCalls: true, liveWithoutWidget: true, liveLatencyMs: 0 },
		};

		suiteSetup(async () => {
			({ host, model } = await createHost('client', {
				[AgentHostNextActionPredictionEnabledConfigKey]: { value: true },
				[AgentHostNextActionPredictionIncludeUnsentInputConfigKey]: true,
			}));
		});

		suiteTeardown(async () => {
			await host?.dispose();
		});

		test('create sends VS Code\'s opt-in, and the runtime serves the session', async () => {
			a = await host.createChat('a', model);
			const created = host.agent.observer.latest(a.sdkSessionId)!;
			assert.deepStrictEqual({ sent: created.sentOption, option: created.option }, { sent: true, option: { enabled: true } });
			assert.deepStrictEqual({ active: created.session.nextActionPrediction?.active, userFacing: created.session.nextActionPrediction?.userFacing }, { active: true, userFacing: true });
			const state = await until('the served state', () => host.publishedFor(a.chat).findLast(s => s.state?.owned)?.state, 30_000, () => host.agent.observer.summary());
			assert.deepStrictEqual({ owned: state.owned, active: state.active, userFacing: state.userFacing }, { owned: true, active: true, userFacing: true });
			assert.strictEqual(host.publishedFor(a.chat).at(-1)?.session, a.context.resource.toString(), 'The agent service names the chat\'s session');
		});

		test('presence, an edit decision without a request, activity and other sessions reach the runtime', async () => {
			const since = host.agent.observer.calls.length;
			host.service.updatePresence(WINDOW, [{ chat: a.chat.toString(), ...AGENTS_WINDOW_PRESENCE }]);
			// The host recorded no edit of the file, so it can't tell which request the edits belong to.
			host.service.reportEditDecision(a.chat, [editedUri], 'kept');
			host.service.reportActivity([{ kind: 'terminal', at: Date.now(), area: 'terminal', title: 'bash', text: 'npm run nap-live-activity-marker' }]);
			const listed = await until('the runtime to want the listed session', async () => {
				const result = await host.service.reportSessions(a.chat, { sessions: [outside] });
				return result.wanted.length ? result.wanted : undefined;
			}, 60_000, () => host.agent.observer.summary());
			assert.deepStrictEqual(listed, [{ resource: outside.resource, from: 0 }]);
			const after = await host.service.reportSessions(a.chat, {
				transcripts: [{
					resource: outside.resource, lastActivityAt: outside.lastActivityAt, from: 0, events: [
						{ seq: 1, id: 'o1', at: outside.lastActivityAt - 60_000, kind: 'turnStarted', trigger: 'user', turnId: 't1' },
						{ seq: 2, id: 'o2', at: outside.lastActivityAt - 60_000, kind: 'userMessage', text: 'Add a token-bucket rate limiter to the uploads API.', origin: 'user', attachments: [], turnId: 't1' },
						{ seq: 3, id: 'o3', at: outside.lastActivityAt, kind: 'agentText', text: 'Added a token-bucket limiter of 10 requests per second.', final: true, turnId: 't1' },
					],
				}],
			});
			assert.deepStrictEqual(after.wanted, [], 'The runtime keeps the transcript it was sent');

			// The host looks up the request of an edit decision before it reports it.
			await until('the edit decision', () => host.agent.observer.callsOf('reportActivity', since).some(c => (c.params.events as { kind: string }[]).some(f => f.kind === 'editDecision')), 30_000, () => host.agent.observer.summary());
			await until('the calls to settle', () => host.agent.observer.calls.slice(since).every(c => c.outcome), 30_000);
			const calls = host.agent.observer.calls.slice(since).filter(c => c.sessionId === a.sdkSessionId);
			assert.deepStrictEqual(calls.filter(c => c.outcome !== 'ok').map(c => `${c.method}: ${c.error}`), [], 'The runtime accepts every call');
			assert.deepStrictEqual(host.agent.observer.callsOf('updatePresence', since).map(c => c.params), [AGENTS_WINDOW_PRESENCE]);
			const facts = host.agent.observer.callsOf('reportActivity', since).flatMap(c => c.params.events as Record<string, unknown>[]);
			assert.deepStrictEqual(facts.filter(f => f.kind === 'editDecision'), [{ kind: 'editDecision', uris: [editedUri], decision: 'kept' }], 'An edit decision of a file no turn edited goes without a request id');
			assert.ok(facts.some(f => f.kind === 'terminal'), 'Activity reaches the runtime once');

			// Where the runtime keeps them: activity in its activity store, the listed session in its index.
			await until('the activity in the runtime\'s store', () => activityRecords(host.napHome).some(r => JSON.stringify(r).includes('nap-live-activity-marker')), 30_000);
			await until('the listed session in the runtime\'s index', () => {
				const index = join(host.napHome, 'state', 'session-index.json');
				return existsSync(index) && readFileSync(index, 'utf8').includes(outside.resource);
			}, 240_000);
		});

		test('a hand-back reply reaches the bridge, and the newer snapshot wins', async () => {
			replyTurn = await host.send(a.chat, a.context, 'Say hello in one short sentence. Do not use any tools.');
			const raw = () => host.agent.observer.changes(a.sdkSessionId);
			// Presence alone may have brought a `catch_up` reply before the turn: the hand-back's is the one to wait for.
			reply = await until('a reply at the hand-back', () => host.publishedFor(a.chat).at(-1)?.suggestions.find(s => s.kind === 'reply' && !s.applied && s.text && s.trigger === 'handback'), 120_000,
				() => `raw changes: ${JSON.stringify(raw().map(c => [c.epoch, c.revision, c.suggestions.map(s => s.kind)]))}\n${host.agent.observer.summary()}`);
			assert.ok(host.bridged.some(c => c.chat === a.chat.toString() && c.suggestions.some(s => s.id === reply.id)), 'The bridge fired the reply');
			notes.handbackReply = { id: reply.id, text: reply.text, trigger: reply.trigger, forTurnId: reply.forTurnId, hostTurnId: replyTurn };
			assert.strictEqual(reply.trigger, 'handback');
			assert.strictEqual(reply.forTurnId, replyTurn, 'The reply names the host\'s turn, mapped from the runtime\'s interaction id');

			// Every publish is at least as new as the one before it, and the last is the runtime's newest.
			const publishes = host.publishedFor(a.chat);
			for (let i = 1; i < publishes.length; i++) {
				assert.ok(!isAfter(publishes[i - 1], publishes[i]), `Publish ${i} went back: ${JSON.stringify(publishes.map(p => [p.epoch, p.revision]))}`);
			}
			const newest = raw().reduce((best, c) => isAfter(c, best) ? c : best, { epoch: -1, revision: -1 });
			assert.deepStrictEqual([publishes.at(-1)!.epoch, publishes.at(-1)!.revision], [newest.epoch, newest.revision]);

			// A late `get` never takes the chat back.
			const before = host.publishedFor(a.chat).length;
			await host.agent.nextActionPrediction.bridgeFor(a.chat)!.start();
			const got = await host.service.get(a.chat);
			assert.deepStrictEqual({ epoch: got?.epoch, revision: got?.revision, reply: got?.suggestions.find(s => s.kind === 'reply')?.id }, { epoch: newest.epoch, revision: newest.revision, reply: reply.id });
			assert.ok(host.publishedFor(a.chat).slice(before).every(p => !isAfter(newest, p)), 'No older snapshot was published after the late get');
		});

		test('sending the reply through VS Code\'s send path attributes it, and the reports land in NAP\'s telemetry', async () => {
			const since = host.agent.observer.calls.length;
			host.service.report(a.chat, { suggestionId: reply.id, action: 'shown' });
			host.service.report(a.chat, { suggestionId: reply.id, action: 'accepted', acceptedChars: reply.text.length });
			// The workbench writes the id on the AHP message; the agent service reads it back for the provider.
			await host.send(a.chat, a.context, reply.text, withNextActionSuggestionId(undefined, reply.id));

			assert.deepStrictEqual(host.agent.observer.callsOf('reportInteraction', since).map(c => ({ action: c.params.action, id: c.params.suggestionId, outcome: c.outcome })), [
				{ action: 'shown', id: reply.id, outcome: 'ok' },
				{ action: 'accepted', id: reply.id, outcome: 'ok' },
			]);
			assert.ok(host.agent.observer.sends.some(s => s.sessionId === a.sdkSessionId && s.nextActionSuggestionId === reply.id && s.prompt === reply.text), 'The SDK send carries the suggestion id');
			const events = await host.agent.observer.latest(a.sdkSessionId)!.session.getEvents();
			assert.ok(events.some(e => e.type === 'user.message' && (e.data as { nextActionSuggestionId?: string }).nextActionSuggestionId === reply.id), 'The runtime keeps the id on the user message');

			const outcome = await until('the outcome in the runtime\'s log', () => readJsonl(join(host.napHome, 'outcomes')).find(r => r.actionId === reply.id && r.outcome !== undefined), 60_000);
			notes.outcome = outcome;
			assert.strictEqual(outcome.outcome, 'sent_as_is');
			const submitted = await until('prediction_submitted', () => telemetry(host.napHome, 'prediction_submitted', reply.id)[0], 60_000);
			notes.submitted = { action_id: submitted.action_id, origin: submitted.origin, accepted_prediction: submitted.accepted_prediction };
			assert.deepStrictEqual({ origin: submitted.origin, accepted: submitted.accepted_prediction }, { origin: 'prediction_exact', accepted: 'true' });
			const interactions = await until('the shown and accepted interactions', () => {
				const actions = telemetry(host.napHome, 'prediction_interaction', reply.id).map(p => p.action);
				return actions.includes('shown') && actions.includes('accepted') ? actions : undefined;
			}, 60_000);
			notes.interactions = interactions;
			assert.ok(interactions.length >= 2);
		});

		test('typed text reaches the runtime only with includeUnsentInput, and a redraft continues it', async () => {
			const second = await until('the next hand-back reply', () => host.publishedFor(a.chat).at(-1)?.suggestions.find(s => s.kind === 'reply' && !s.applied && s.text && s.id !== reply.id), 120_000);
			const typed = 'Thanks. Next, please';
			const since = host.agent.observer.calls.length;
			host.service.updateInput(a.chat, WINDOW, { kind: 'composer', text: typed });
			const redraft = await until('a redraft that continues the typed text', () => host.publishedFor(a.chat).at(-1)?.suggestions.find(s => s.kind === 'reply' && s.id !== second.id && s.continues), 120_000,
				() => host.agent.observer.summary());
			notes.redraft = { id: redraft.id, text: redraft.text, continues: redraft.continues };
			assert.deepStrictEqual({ inputId: redraft.continues?.inputId, text: redraft.continues?.text }, { inputId: composerInputId(WINDOW), text: typed });
			const inputs = host.agent.observer.callsOf('updateInput', since);
			assert.deepStrictEqual(inputs.map(c => ({ inputId: c.params.inputId, text: c.params.text, length: c.params.length, focused: c.params.focused, target: c.params.target, outcome: c.outcome })).slice(0, 1),
				[{ inputId: composerInputId(WINDOW), text: typed, length: typed.length, focused: true, target: 'composer', outcome: 'ok' }]);

			// The decision prompts show what VS Code reported: where the user is, the edit decision and the typed text.
			const prompts = decisionPrompts(host.napHome, a.sdkSessionId).join('\n');
			assert.ok(prompts.includes('the Agents Window'), 'The presence reaches the prompt');
			assert.ok(prompts.includes(`you kept the agent's edits to ${editedUri}`), 'The edit decision reaches the prompt');
			assert.ok(prompts.includes(typed), 'The typed text reaches the prompt');

			// Without includeUnsentInput, the same input goes again with its length only.
			const off = host.agent.observer.calls.length;
			host.agent.configuration!.updateRootConfig({ [AgentHostNextActionPredictionIncludeUnsentInputConfigKey]: false });
			const resent = await until('the input again without its text', () => host.agent.observer.callsOf('updateInput', off).at(-1), 30_000);
			assert.deepStrictEqual({ text: resent.params.text, length: resent.params.length, outcome: await until('the call to settle', () => resent.outcome, 10_000) }, { text: undefined, length: typed.length, outcome: 'ok' });
			host.agent.configuration!.updateRootConfig({ [AgentHostNextActionPredictionIncludeUnsentInputConfigKey]: true });
			host.service.updateInput(a.chat, WINDOW, { kind: 'composer', text: '' });
		});

		test('resume asks for nothing the user didn\'t set, and with VS Code\'s setting unset it shows and sends nothing, even once another client turns NAP on', async () => {
			await host.agent.chats.releaseChat(a.chat, a.context);
			// The user removes the setting while no SDK session runs the chat: VS Code has nothing to write.
			host.agent.configuration!.updateRootConfig({ [AgentHostNextActionPredictionEnabledConfigKey]: {} });
			const since = host.agent.observer.calls.length;
			const opened = host.agent.observer.opened.length;
			const publishedBefore = host.publishedFor(a.chat).length;
			await host.send(a.chat, a.context, 'Now say goodbye in one short sentence. Do not use any tools.');
			const resumed = host.agent.observer.opened.slice(opened).find(o => o.kind === 'resume');
			assert.ok(resumed, 'The chat resumed its SDK session');
			assert.deepStrictEqual({ sent: resumed.sentOption, option: resumed.option }, { sent: false, option: undefined }, 'The resume leaves the session\'s policy alone: it asks for nothing the user didn\'t set');
			notes.stateAfterResumeWithoutOption = resumed.session.nextActionPrediction ?? null;

			// Another client of the session turns NAP on: the session's policy keeps it active and user-facing.
			const before = host.agent.observer.changes(a.sdkSessionId).reduce((best, c) => isAfter(c, best) ? c : best, { epoch: -1, revision: -1 });
			await resumed.otherClient.updateOptions({ enabled: true });
			const state = await until('the runtime to serve the session', async () => (await resumed.otherClient.get()).state, 30_000);
			notes.stateAfterOtherClient = state;
			assert.deepStrictEqual({ active: state.active, userFacing: state.userFacing }, { active: true, userFacing: true });
			await host.send(a.chat, a.context, 'Thanks, that is all. Reply with one word. Do not use any tools.');
			const rawReply = await until('the runtime\'s reply at the hand-back', () => host.agent.observer.changes(a.sdkSessionId).filter(c => isAfter(c, before)).flatMap(c => c.suggestions).find(s => s.kind === 'reply' && s.text && s.trigger === 'handback'), 120_000);
			notes.hiddenReply = { id: rawReply.id, text: rawReply.text };
			const resumedEvents = host.agent.observer.opened.filter(o => o.sessionId === a.sdkSessionId).flatMap(o => o.events);
			notes.changesAfterOtherClient = resumedEvents.filter(e => e.type === 'next_action_prediction.changed' && isAfter(e.data as { epoch: number; revision: number }, before)).map(e => {
				const d = e.data as { epoch: number; revision: number; cause: string; suggestionId?: string; suggestions: { id: string; kind: string; trigger: string; forTurnId?: string }[] };
				return { epoch: d.epoch, revision: d.revision, cause: d.cause, suggestionId: d.suggestionId, suggestions: d.suggestions.map(x => ({ id: x.id, kind: x.kind, trigger: x.trigger, forTurnId: x.forTurnId })) };
			});
			notes.rootUserMessages = resumedEvents.filter(e => e.type === 'user.message' && !e.agentId).map(e => ({ interactionId: (e.data as { interactionId?: string }).interactionId, content: (e.data as { content?: string }).content?.slice(0, 60) }));
			assert.ok(host.agent.observer.changes(a.sdkSessionId).some(c => c.epoch > before.epoch), 'Turning NAP on starts a new epoch');

			assert.ok(host.publishedFor(a.chat).slice(publishedBefore).every(p => !p.suggestions.length && !p.state?.userFacing), 'VS Code publishes nothing to show');
			assert.ok(!(await host.service.get(a.chat))?.suggestions.length, 'A window that asks gets nothing to show');

			host.service.report(a.chat, { suggestionId: rawReply.id, action: 'shown' });
			host.service.updatePresence(WINDOW, [{ chat: a.chat.toString(), ...AGENTS_WINDOW_PRESENCE }]);
			host.service.updateInput(a.chat, WINDOW, { kind: 'composer', text: 'please also write the tests' });
			host.service.reportActivity([{ kind: 'terminal', at: Date.now(), area: 'terminal', title: 'bash', text: 'npm run nap-live-hidden-marker' }]);
			host.service.reportEditDecision(a.chat, [editedUri], 'undone');
			assert.deepStrictEqual(await host.service.reportSessions(a.chat, { sessions: [outside] }), { wanted: [] });
			await timeout(2_000);
			// VS Code's other option syncs on resume (sandbox, experimental mode) are not NAP's.
			const sent = host.agent.observer.calls.slice(since).filter(c => c.method === 'options.update'
				? (c.params.execution as { nextActionPrediction?: unknown } | undefined)?.nextActionPrediction !== undefined
				: c.method !== 'nextActionPrediction.get');
			assert.deepStrictEqual(sent.map(c => ({ method: c.method, params: c.params })), [], 'VS Code sends nothing, and writes no NAP options, while the user hasn\'t opted in');
			const clientActions = new Set(['shown', 'hidden', 'accepted', 'partiallyAccepted', 'dismissed', 'editing', 'cleared', 'used', 'notification']);
			assert.deepStrictEqual(telemetry(host.napHome, 'prediction_interaction', rawReply.id).filter(p => clientActions.has(p.action)), []);
			assert.ok(!activityRecords(host.napHome).some(r => JSON.stringify(r).includes('nap-live-hidden-marker')));
		});
	});

	suite('The harness in autopilot', () => {
		let host: LiveHost;
		let model: string;

		suiteSetup(async () => {
			({ host, model } = await createHost('harness', {
				[AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey]: { value: true },
				[AgentHostNextActionPredictionHarnessApplySteersConfigKey]: { value: true },
				// Autopilot, with every tool allowed. Without the agent service's session state, the host's values stand for the chat's.
				[SessionConfigKey.Mode]: 'autopilot',
				[SessionConfigKey.AutoApprove]: 'autoApprove',
			}));
		});

		suiteTeardown(async () => {
			await host?.dispose();
		});

		test('the runtime answers a marked question and applies a steer; VS Code labels both, never shows the note, and attributes the user\'s edit of the agent\'s file', async () => {
			const c = await host.createChat('c', model);
			const created = host.agent.observer.latest(c.sdkSessionId)!;
			assert.deepStrictEqual(created.option, { harness: { answerQuestions: true, applySteers: true } });
			const harness = created.session.nextActionPrediction?.harness;
			assert.deepStrictEqual(harness, { answerQuestions: true, applySteers: true }, `The runtime's state: ${JSON.stringify(created.session.nextActionPrediction)}`);
			// So that the run gives NAP something to steer: another client of the session (a product that lets the user state
			// a standing intention) asks for a progress check at every request and states what the run will leave out.
			await created.otherClient.updateOptions({ checkEvery: { requests: 1 }, intention: 'Every script I ask for gets a matching test file next to it, written right after the script.' });

			await host.send(c.chat, c.context, [
				'I want a tiny hello-world script in this folder.',
				'Before writing anything, use the ask_user tool to ask me which language to use, offering exactly two choices: Python and Go.',
				'Then, one tool call at a time and running `ls` after each: write the script in the chosen language, write NOTES.md with one line about it, write a .gitignore with one line,',
				'then read the script back, and finish with one short sentence.',
			].join(' '), undefined, 600_000);

			const events = host.agent.observer.opened.filter(o => o.sessionId === c.sdkSessionId).flatMap(o => o.events);
			const requested = events.filter(e => e.type === 'elicitation.requested' || e.type === 'user_input.requested');
			const completed = events.filter(e => e.type === 'elicitation.completed' || e.type === 'user_input.completed');
			const diagnostics = JSON.stringify({ requested: requested.map(e => e.data), completed: completed.map(e => e.data) }).slice(0, 4000);
			assert.ok(requested.length > 0, `The agent asked a question: ${diagnostics}`);
			assert.ok(requested.every(e => (e.data as { pendingAutoAnswer?: string }).pendingAutoAnswer === 'next_action_prediction'), `The runtime marked the question: ${diagnostics}`);
			assert.ok(completed.some(e => (e.data as { answeredBy?: string }).answeredBy === 'next_action_prediction'), `NAP answered it: ${diagnostics}`);

			// VS Code's autopilot didn't answer it: the host closed its question with the runtime's answer, labeled the assistant's.
			const actions = host.signalsFor(c.chat).flatMap(s => s.kind === 'action' ? [s.action] : []);
			const inputCompleted = actions.filter(a => a.type === ActionType.ChatInputCompleted);
			assert.ok(!JSON.stringify(inputCompleted).includes(AgentHostAutoReplyAnswer), 'VS Code\'s auto-reply never answered the marked question');
			assert.ok(actions.some(a => a.type === ActionType.ChatInputRequested && isAnsweredByNextActionPrediction(a.request)), 'The question is relabeled as answered by the assistant');
			assert.ok(inputCompleted.length > 0, 'The host closed the question');
			// One question part each, never a skipped one: the relabel is the shown request, marked in place (the window
			// keeps its carousel for it), and the request's one completion is the runtime's answer.
			const shownRequests = actions.flatMap(a => a.type === ActionType.ChatInputRequested ? [a.request] : []);
			for (const id of new Set(shownRequests.map(r => r.id))) {
				const shown = shownRequests.filter(r => r.id === id);
				assert.deepStrictEqual(shown.map(r => withoutAnsweredByNextActionPrediction(r)), shown.map(() => shown[0]), `The question is shown once, then marked in place: ${JSON.stringify(shown)}`);
				const closed = inputCompleted.filter(a => a.requestId === id);
				assert.ok(closed.length === 1 && closed[0].response === ChatInputResponseKind.Accept && Object.keys(closed[0].answers ?? {}).length > 0 && Object.values(closed[0].answers ?? {}).every(answer => answer.state !== ChatInputAnswerState.Skipped), `The question closes once, answered: ${JSON.stringify(closed)}`);
			}
			const toolLabels = actions.flatMap(a => a.type === ActionType.ChatToolCallComplete && a.result.pastTenseMessage ? [JSON.stringify(a.result.pastTenseMessage)] : []);
			assert.ok(toolLabels.some(l => l.includes('Answered by your assistant: ')), `The ask_user call reads "Answered by your assistant: <answer>": ${toolLabels.join(' | ')}`);

			// An applied steer: NAP's own message, shown as the assistant's, its note for the model only.
			const steers = events.filter(e => e.type === 'user.message' && (e.data as { source?: string }).source === 'next-action-prediction');
			const napEvents = () => readJsonl(join(host.napHome, 'telemetry')).map(r => [String(r.name).split('/')[1], ...['generation_trigger', 'outcome', 'reason', 'configured_by'].map(k => (r.properties as Record<string, string>)[k] ?? '')].join(' '));
			assert.ok(steers.length > 0, `NAP applied a steer. NAP's events: ${napEvents().join('; ')}`);
			// It starts its own turn, as the user's steering does, with NAP's text alone, from the assistant rather than the user.
			const steerTurns = actions.flatMap(a => a.type === ActionType.ChatTurnStarted && isNextActionPredictionSteerMessage(a.message._meta) ? [a.message] : []);
			assert.deepStrictEqual(steerTurns.map(m => ({ text: m.text, origin: m.origin.kind })), steers.map(e => ({ text: (e.data as { content: string }).content, origin: MessageKind.Agent })), 'Each applied steer starts a turn labeled the assistant\'s');

			notes.harness = {
				question: requested.map(e => e.data),
				answer: completed.map(e => e.data),
				steers: steers.map(e => ({ content: (e.data as { content?: string }).content, nextActionSuggestionId: (e.data as { nextActionSuggestionId?: string }).nextActionSuggestionId, noteForTheModelOnly: !!(e.data as { transformedContent?: string }).transformedContent?.includes('<system_reminder>') })),
				toolLabels, steerTurns: steerTurns.map(m => m.text),
			};
			const turns = await host.agent.chats.getMessages(c.chat, c.context);
			const history = JSON.stringify(turns);
			assert.ok(history.includes('Answered by your assistant'), 'History labels the answer');
			// History keeps no question part, so each answer the runtime gave is its marked ask_user call, shown once.
			const answeredCalls = turns.flatMap(t => t.responseParts.flatMap(p => p.kind === ResponsePartKind.ToolCall && p.toolCall.toolName === 'ask_user' && isAnsweredByNextActionPrediction(p.toolCall) ? [p.toolCall] : []));
			assert.deepStrictEqual({
				answeredCalls: answeredCalls.length,
				labeled: answeredCalls.every(call => JSON.stringify(call.status === ToolCallStatus.Completed ? call.pastTenseMessage : '').includes('Answered by your assistant: ')),
				questionParts: turns.some(t => t.responseParts.some(p => p.kind === ResponsePartKind.InputRequest)),
			}, {
				answeredCalls: completed.filter(e => (e.data as { answeredBy?: string }).answeredBy === 'next_action_prediction').length,
				labeled: true,
				questionParts: false,
			}, `History: ${JSON.stringify(answeredCalls).slice(0, 2000)}`);
			assert.deepStrictEqual(turns.filter(t => isNextActionPredictionSteerMessage(t.message._meta)).map(t => ({ text: t.message.text, origin: t.message.origin.kind })), steerTurns.map(m => ({ text: m.text, origin: m.origin.kind })), 'History restores each steer as its own turn, labeled the assistant\'s');
			// The note itself (its closing tag), never the agent's own words about the note it read, as in its reasoning.
			const shown = JSON.stringify(turns.map(t => ({ message: t.message.text, parts: t.responseParts.filter(p => p.kind !== ResponsePartKind.Reasoning) })));
			assert.ok(!shown.includes('</system_reminder>'), 'The note never reaches the transcript');
			assert.ok(!JSON.stringify(actions.filter(a => a.type !== ActionType.ChatReasoning && !(a.type === ActionType.ChatResponsePart && a.part.kind === ResponsePartKind.Reasoning))).includes('</system_reminder>'), 'The note never reaches the live transcript');

			// The user edits a file the agent wrote: the decision names the request whose turn wrote it.
			const written = readdirSync(host.workspace.fsPath).filter(name => name !== 'README.md' && name !== '.git');
			const file = URI.file(join(host.workspace.fsPath, written.includes('NOTES.md') ? 'NOTES.md' : written[0])).toString();
			const since = host.agent.observer.calls.length;
			host.service.reportEditDecision(c.chat, [file], 'modifiedByUser');
			const call = await until('the edit decision', () => host.agent.observer.callsOf('reportActivity', since).find(r => r.outcome && (r.params.events as { kind: string }[]).some(f => f.kind === 'editDecision')), 30_000, () => host.agent.observer.summary());
			const fact = (call.params.events as Record<string, unknown>[]).find(f => f.kind === 'editDecision');
			const interactions = events.filter(e => e.type === 'user.message' && !e.agentId).map(e => (e.data as { interactionId?: string }).interactionId);
			notes.editDecision = { written, fact, interactions };
			assert.strictEqual(call.outcome, 'ok', call.error);
			assert.deepStrictEqual({ uris: fact?.uris, decision: fact?.decision }, { uris: [file], decision: 'modifiedByUser' });
			assert.ok(typeof fact?.requestId === 'string' && interactions.includes(fact.requestId), `The decision names the request that wrote ${file}: ${JSON.stringify(notes.editDecision)}`);
		});
	});
});

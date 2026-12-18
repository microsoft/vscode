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
import { ITelemetryService, TelemetryLevel } from '../../../telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { AgentSession, fixedChatOwnerRef, GITHUB_COPILOT_PROTECTED_RESOURCE, type AgentSignal, type IAgentChatContext, type IAgentNextActionPredictionChange } from '../../common/agent.js';
import type { IAgentHostConnectionChannel, IAgentHostConnectionChannelAction } from '../../common/agentHostConnectionChannel.js';
import { NextActionPredictionActionType, nextActionPredictionChannel, type IAgentHostNextActionPredictionChatPresence, type IAgentHostNextActionPredictionReport, type IAgentHostNextActionPredictionSnapshot, type IAgentHostNextActionPredictionState, type IAgentHostNextActionSuggestion } from '../../common/agentHostNextActionPrediction.js';
import { AgentHostAutoReplyAnswer, AgentHostNextActionPredictionEnabledConfigKey, AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey, AgentHostNextActionPredictionHarnessApplySteersConfigKey, AgentHostNextActionPredictionSuggestSteersConfigKey } from '../../common/agentHostSchema.js';
import { isNextActionPredictionSteerMessage, readNextActionSuggestion, withNextActionSuggestion } from '../../common/meta/agentNextActionPredictionMeta.js';
import { readAgentModelPricingMeta } from '../../common/meta/vscode/agentModelPricing.js';
import { IAgentHostOTelService, NullAgentHostOTelService } from '../../common/otel/agentHostOTelService.js';
import { ISessionDataService } from '../../common/sessionDataService.js';
import { SessionConfigKey } from '../../common/sessionConfigKeys.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { buildDefaultChatUri, MessageKind, ResponsePartKind } from '../../common/state/sessionState.js';
import type { IAgentConfigurationService } from '../../node/agentConfigurationService.js';
import { AgentHostClientConnectionService, IAgentHostClientConnectionService } from '../../node/agentHostClientConnectionService.js';
import { AgentHostClientCommandsRegistry, IAgentHostClientCommandsRegistry } from '../../node/agentHostClientCommandsRegistry.js';
import type { IAgentHostChatOwnershipService } from '../../node/agentHostChatOwnershipService.js';
import type { IAgentHostProviderService } from '../../node/agentHostProviderService.js';
import { registerAgentHostCoreServices, registerAgentHostHostServices } from '../../node/agentHostServices.js';
import { createAgentServiceFoundation } from '../../node/agentServiceFoundation.js';
import { AgentServiceNextActionPrediction, NextActionPredictionChannelProvider } from '../../node/agentServiceNextActionPrediction.js';
import { IByokLmBridgeRegistry, NullByokLmBridgeRegistry } from '../../node/byokLmBridgeRegistry.js';
import { CopilotAgent } from '../../node/copilot/copilotAgent.js';
import { isNextActionPredictionSteer } from '../../node/copilot/copilotNextActionPrediction.js';
import { SessionDataService } from '../../node/sessionDataService.js';
import { createTestAgentHostProxyResolver } from './agentServiceTestUtils.js';
import { createIsolatedProviderEnvironment } from './providerTestEnvironment.js';

/*
 * Next Action Prediction against the real Copilot runtime and a real model, through VS Code's own agent-host code: the
 * production `CopilotAgent` (its launcher asks for the session's options, `CopilotAgentSession` wires the bridge, the hub
 * serves the chats), the agent service's routing layer and each chat's `x-vscode-nap:` channel, as VS Code's windows
 * reach them. Never in CI: it runs only
 * with `VSCODE_NAP_LIVE=1` and a GitHub token in `VSCODE_NAP_LIVE_GITHUB_TOKEN` (or `GITHUB_TOKEN`), which reaches the
 * runtime only as the client's `github.token`. Every runtime gets an isolated home: `VSCODE_NAP_LIVE_HOME` names a
 * directory that is kept for inspection, else a temporary one is removed afterwards.
 *
 * ./scripts/test-integration.sh --run src/vs/platform/agentHost/test/node/copilotNextActionPrediction.live.integrationTest.ts
 *
 * The chat model is the cheapest the runtime offers, or `VSCODE_NAP_LIVE_MODEL`. NAP decides on its own default model.
 * NAP's telemetry is what the runtime forwards to the client (`github.onTelemetry`). Where VS Code has no
 * part (another client turning NAP on), the test calls the session as that other client would, and the harness's checks
 * at every request come from NAP's experiment. The workbench's side is covered by its own unit tests.
 */

const liveEnabled = process.env.VSCODE_NAP_LIVE === '1' && !!(process.env.VSCODE_NAP_LIVE_GITHUB_TOKEN || process.env.GITHUB_TOKEN);
const TOKEN_ENVIRONMENT_KEYS = ['VSCODE_NAP_LIVE_GITHUB_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN', 'COPILOT_GITHUB_TOKEN', 'COPILOT_SDK_AUTH_TOKEN', 'GITHUB_COPILOT_TOKEN'];
const WINDOW = 'window-1';
/** The runtime's input id for a window's composer, as the bridge names it. */
const composerInputId = (clientId: string) => `ahp-draft:${clientId}`;
const WINDOW_PRESENCE: IAgentHostNextActionPredictionChatPresence = { clientFocused: true, sessionVisible: true, inputFocused: true, shareClientData: true };

// ---- what the runtime saw ------------------------------------------------------------------------

/** A session the launcher created or resumed, with the Next Action Prediction options VS Code then asked for. */
interface IOpenedSession {
	readonly kind: 'create' | 'resume';
	readonly sessionId: string;
	/** Each `options.update` of `execution.nextActionPrediction`, the launch's first. */
	readonly asked: NextActionPredictionOptions[];
	readonly session: CopilotSession;
	readonly events: SessionEvent[];
	/** The session's methods as another client of it calls them: unrecorded, since VS Code didn't make the call. */
	readonly otherClient: {
		updateOptions(nextActionPrediction: NextActionPredictionOptions): Promise<unknown>;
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

const KEPT_EVENT_TYPES = new Set(['next_action_prediction.changed', 'user_input.requested', 'user_input.completed', 'elicitation.requested', 'elicitation.completed', 'user.message', 'tool.execution_start', 'session.error', 'session.idle']);

/** Records what VS Code's code sent the runtime: the create and resume options, every NAP call and every send. */
class RuntimeObserver {
	readonly opened: IOpenedSession[] = [];
	readonly calls: IRuntimeCall[] = [];
	/** Each SDK send, and how many calls the runtime had got before it. */
	readonly sends: { readonly sessionId: string; readonly prompt: string; readonly afterCalls: number }[] = [];
	/** NAP's unrestricted GitHub telemetry (`nap_*`) the runtime forwarded to the client. */
	readonly telemetry: { readonly name: string; readonly properties: Record<string, string | undefined> }[] = [];

	attach(kind: IOpenedSession['kind'], session: CopilotSession): void {
		const events: SessionEvent[] = [];
		session.on(event => {
			if (KEPT_EVENT_TYPES.has(event.type)) {
				events.push(event);
			}
		});
		const { update } = session.rpc.options;
		const asked: NextActionPredictionOptions[] = [];
		this.opened.push({
			kind, sessionId: session.sessionId, asked, session, events,
			otherClient: { updateOptions: nextActionPrediction => update({ execution: { nextActionPrediction } }) },
		});
		const record = (target: Record<string, unknown>, key: string, method: string) => {
			const original = target[key] as (params?: Record<string, unknown>) => Promise<unknown>;
			target[key] = async (params?: Record<string, unknown>) => {
				const call: IRuntimeCall = { sessionId: session.sessionId, method, params: JSON.parse(JSON.stringify(params ?? {})) };
				this.calls.push(call);
				const execution = call.params.execution as { nextActionPrediction?: NextActionPredictionOptions } | undefined;
				if (method === 'options.update' && execution?.nextActionPrediction) {
					asked.push(execution.nextActionPrediction);
				}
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
			this.sends.push({ sessionId: session.sessionId, prompt: sent.prompt, afterCalls: this.calls.length });
			return send(options);
		};
	}

	/** NAP's events of one name, of one action when `actionId` (as the telemetry has it, hashed) is given. */
	napTelemetry(name: string, actionId?: string): Record<string, string | undefined>[] {
		return this.telemetry.filter(t => t.name === name && (actionId === undefined || t.properties.action_id === actionId)).map(t => t.properties);
	}

	callsOf(method: string, since = 0): IRuntimeCall[] {
		return this.calls.slice(since).filter(c => c.method === `nextActionPrediction.${method}` || c.method === method);
	}

	latest(sessionId: string): IOpenedSession | undefined {
		return this.opened.findLast(o => o.sessionId === sessionId);
	}

	changes(sessionId: string): { epoch: number; revision: number; suggestions: { id: string; kind: string; text: string; applied?: boolean }[] }[] {
		return this.opened.filter(o => o.sessionId === sessionId).flatMap(o => o.events)
			.flatMap(e => e.type === 'next_action_prediction.changed' ? [e.data] : []);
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
		this._observer.attach('create', session);
		return session;
	}

	override async resumeSession(sessionId: string, config: ResumeSessionOptions): Promise<CopilotSession> {
		const session = await super.resumeSession(sessionId, config);
		this._observer.attach('resume', session);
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
		// The token is not one of VS Code's GitHub sign-in (`gh auth token`, say): Copilot serves it under the CLI's integration only.
		env.GITHUB_COPILOT_INTEGRATION_ID = 'copilot-developer-cli';
		const onTelemetry = options.github?.onTelemetry;
		const github: CopilotClientOptions['github'] = {
			...options.github,
			onTelemetry: notification => {
				if (!notification.restricted && notification.event.kind.startsWith('nap_')) {
					this.observer.telemetry.push({ name: notification.event.kind.slice('nap_'.length), properties: notification.event.properties });
				}
				return onTelemetry?.(notification);
			},
		};
		const client = new LiveCopilotClient({ ...options, github, runtime: { ...runtime, env } }, this.observer);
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
		// Session telemetry on, as VS Code's with telemetry enabled: the runtime forwards NAP's to the client.
		[ITelemetryService, Object.assign(Object.create(NullTelemetryService) as ITelemetryService, { telemetryLevel: TelemetryLevel.USAGE })],
		[IByokLmBridgeRegistry, new NullByokLmBridgeRegistry()],
		[IAgentHostClientConnectionService, store.add(new AgentHostClientConnectionService())],
		[IAgentHostClientCommandsRegistry, new AgentHostClientCommandsRegistry(false)],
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
	const agent = store.add(instantiationService.createInstance(LiveCopilotAgent, false));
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

/** NAP's outcome records, which the runtime keeps as JSON arrays under `learning`. */
function readOutcomes(napHome: string): Record<string, unknown>[] {
	const dir = join(napHome, 'learning');
	return existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.json')).flatMap(name => {
		try {
			return JSON.parse(readFileSync(join(dir, name), 'utf8')) as Record<string, unknown>[];
		} catch {
			return [];
		}
	}) : [];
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
	/** Serves each chat's `x-vscode-nap:` channel, as the protocol server does for a window that subscribes to it. */
	readonly channels: NextActionPredictionChannelProvider;
	/** What the service published to the windows, and what the provider's hub (its bridges) fired. */
	readonly published: IAgentHostNextActionPredictionSnapshot[] = [];
	readonly bridged: IAgentNextActionPredictionChange[] = [];
	/** What the window's channel of each chat carried after its snapshot. */
	readonly channelActions: { readonly chat: string; readonly action: IAgentHostConnectionChannelAction }[] = [];
	readonly signals: AgentSignal[] = [];
	private readonly _owners = new Map<string, string>();
	private readonly _windowChannels = new Map<string, IAgentHostConnectionChannel>();

	constructor(readonly home: string, rootConfiguration: Record<string, unknown>, runtimeEnvironment: Record<string, string>, readonly workspace: URI) {
		this.agent = createLiveAgent(this.store, home, rootConfiguration, runtimeEnvironment);
		this.service = this.store.add(new AgentServiceNextActionPrediction(
			upcastPartial<IAgentHostProviderService>({ getProviders: () => [this.agent], onDidRegisterProvider: Event.None, getProviderForChat: () => this.agent }),
			upcastPartial<IAgentHostChatOwnershipService>({ getChatOwner: chat => this._owners.get(chat) }),
			{ onDidChange: Event.None, list: async () => [], turns: () => undefined, draft: () => undefined, onDidUnregisterChat: Event.None },
		));
		this.channels = new NextActionPredictionChannelProvider(this.service);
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
		const priced = this.agent.models.get()
			// Copilot's own models: an organization's provider models (`org/provider/model`) need the provider's configuration.
			.filter(m => m.id !== 'auto' && !m.id.includes('/'))
			.map(m => {
				// Priced as the model picker prices them: a premium multiplier, else input and output per million tokens.
				const pricing = readAgentModelPricingMeta(m);
				return { id: m.id, cost: pricing.multiplierNumeric ?? ((pricing.inputCost ?? Number.POSITIVE_INFINITY) + (pricing.outputCost ?? Number.POSITIVE_INFINITY)) };
			})
			.sort((x, y) => x.cost - y.cost);
		const wanted = process.env.VSCODE_NAP_LIVE_MODEL || priced[0]?.id;
		assert.ok(wanted && priced.some(m => m.id === wanted), `No such model ${wanted}. Offered: ${priced.map(m => `${m.id} (${m.cost})`).join(', ')}`);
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

	/** Sends through the agent as the agent service does: the take read from the message's `_meta`. */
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
			const nextActionSuggestion = readNextActionSuggestion(meta);
			if (nextActionSuggestion) {
				this.agent.nextActionPrediction.attribute(turnId, nextActionSuggestion);
			}
			await this.agent.chats.prepareTurn?.(chat, turnId, [this.workspace], context);
			await this.agent.chats.sendMessage(chat, text, [this.workspace], undefined, turnId, undefined, context);
			const result = await raceTimeout(Promise.race([completed.p.then(() => 'ok'), failure.p]), ms);
			assert.strictEqual(result, 'ok', `The turn did not complete: ${result ?? 'timed out'}`);
			return turnId;
		} finally {
			listener.dispose();
		}
	}

	/** The window's channel of `chat`, subscribed on first use, as a window that shows the chat holds it. */
	window(chat: URI): IAgentHostConnectionChannel {
		let channel = this._windowChannels.get(chat.toString());
		if (!channel) {
			channel = this.channels.open(nextActionPredictionChannel(chat.toString()), WINDOW);
			this._windowChannels.set(chat.toString(), channel);
			this.store.add(channel);
			this.store.add(channel.onDidAction(action => this.channelActions.push({ chat: chat.toString(), action })));
		}
		return channel;
	}

	/** What the window shows of `chat`, on its channel. */
	showChat(chat: URI, presence: IAgentHostNextActionPredictionChatPresence = WINDOW_PRESENCE): void {
		this.window(chat).dispatch({ type: NextActionPredictionActionType.PresenceChanged, presence });
	}

	/** What the user did with a suggestion of `chat`, reported on its channel. */
	report(chat: URI, report: IAgentHostNextActionPredictionReport): void {
		this.window(chat).dispatch({ type: NextActionPredictionActionType.InteractionReported, report });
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

	suiteSetup(async () => {
		token = process.env.VSCODE_NAP_LIVE_GITHUB_TOKEN || process.env.GITHUB_TOKEN || '';
		// The token reaches the runtime only as the client's credential, never through the environment.
		// Each agent's Copilot home is then under its own home, never the user's.
		for (const key of [...TOKEN_ENVIRONMENT_KEYS, 'COPILOT_HOME']) {
			delete process.env[key];
		}
		keepBase = !!process.env.VSCODE_NAP_LIVE_HOME;
		base = keepBase ? process.env.VSCODE_NAP_LIVE_HOME! : await mkdtemp(join(tmpdir(), 'nap-live-'));
		await mkdir(base, { recursive: true });
	});

	suiteTeardown(async () => {
		token = '';
		if (base && !keepBase) {
			await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
		}
	});

	async function createHost(name: string, rootConfiguration: Record<string, unknown>, runtimeEnvironment: Record<string, string> = {}): Promise<{ host: LiveHost; model: string }> {
		const home = join(base, name);
		await mkdir(home, { recursive: true });
		const host = new LiveHost(home, rootConfiguration, {
			COPILOT_CLI_ENABLED_FEATURE_FLAGS: 'NEXT_ACTION_PREDICTION',
			COPILOT_TELEMETRY_ENABLED: 'false',
			COPILOT_AUTO_UPDATE: 'false',
			...runtimeEnvironment,
		}, await createWorkspace(join(home, 'workspace')));
		return { host, model: await host.start(token) };
	}

	suite('VS Code shows and reports', () => {
		let host: LiveHost;
		let model: string;
		let a: { chat: URI; context: IAgentChatContext; sdkSessionId: string };
		let reply: IAgentHostNextActionSuggestion;
		const outside = {
			id: 'vscode-chat-session://local/nap-live-outside',
			title: 'Rate limiter for the uploads API',
			updatedAt: Date.now() - 30 * 60_000,
			turns: [{ at: Date.now() - 31 * 60_000, userMessage: 'Add a token-bucket rate limiter to the uploads API.', assistantResponse: 'Added a token-bucket limiter of 10 requests per second.' }],
		};

		suiteSetup(async () => {
			({ host, model } = await createHost('client', {
				[AgentHostNextActionPredictionEnabledConfigKey]: true,
			}));
		});

		suiteTeardown(async () => {
			await host?.dispose();
		});

		test('create sends VS Code\'s opt-in, and the host serves the session', async () => {
			a = await host.createChat('a', model);
			const created = host.agent.observer.latest(a.sdkSessionId)!;
			assert.deepStrictEqual(await until('the options VS Code asks for', () => created.asked[0], 30_000), { enabled: true, workIq: false, answerQuestions: false, applySteers: false, suggestReplies: true, suggestSteers: true, suggestRedrafts: true, suggestAnswers: true, suggestPlanReviews: true });
			await until('the served chat', () => host.publishedFor(a.chat).some(s => s.served), 30_000, () => host.agent.observer.summary());
			assert.strictEqual(host.publishedFor(a.chat).at(-1)?.session, a.context.resource.toString(), 'The agent service names the chat\'s session');
		});

		test('other sessions reach the runtime', async () => {
			const since = host.agent.observer.calls.length;
			host.showChat(a.chat);
			host.agent.nextActionPrediction.reportSessions(async () => [outside]);

			await until('the calls to settle', () => host.agent.observer.callsOf('reportSessions', since).length > 0 && host.agent.observer.calls.slice(since).every(c => c.outcome), 30_000);
			const calls = host.agent.observer.calls.slice(since).filter(c => c.sessionId === a.sdkSessionId);
			assert.deepStrictEqual(calls.filter(c => c.method === 'nextActionPrediction.reportSessions').map(c => c.params.sessions), [[outside]], 'The list reaches the runtime as sent');
			assert.deepStrictEqual(calls.filter(c => c.outcome !== 'ok').map(c => `${c.method}: ${c.error}`), [], 'The runtime accepts every call');
		});

		test('a hand-back reply reaches the bridge, and the newer snapshot wins', async () => {
			await host.send(a.chat, a.context, 'Say hello in one short sentence. Do not use any tools.');
			const raw = () => host.agent.observer.changes(a.sdkSessionId);
			// Presence alone may have brought a `catch_up` reply before the turn: the hand-back's is the one to wait for.
			reply = await until('a reply at the hand-back', () => host.publishedFor(a.chat).at(-1)?.suggestions.find(s => s.kind === 'reply' && !s.applied && s.text), 120_000,
				() => `raw changes: ${JSON.stringify(raw().map(c => [c.epoch, c.revision, c.suggestions.map(s => s.kind)]))}\n${host.agent.observer.summary()}`);
			assert.ok(host.bridged.some(c => c.chat === a.chat.toString() && c.suggestions.some(s => s.id === reply.id)), 'The bridge fired the reply');
			assert.ok(host.channelActions.some(({ chat, action }) => chat === a.chat.toString() && action.type === NextActionPredictionActionType.SuggestionsChanged
				&& (action as unknown as IAgentHostNextActionPredictionState).suggestions.some(s => s.id === reply.id)), 'The window\'s channel carried the reply');

			// Every publish is at least as new as the one before it, and the last is the runtime's newest.
			const publishes = host.publishedFor(a.chat);
			for (let i = 1; i < publishes.length; i++) {
				assert.ok(!isAfter(publishes[i - 1], publishes[i]), `Publish ${i} went back: ${JSON.stringify(publishes.map(p => [p.epoch, p.revision]))}`);
			}
			const newest = raw().reduce((best, c) => isAfter(c, best) ? c : best, { epoch: -1, revision: -1 });
			assert.deepStrictEqual([publishes.at(-1)!.epoch, publishes.at(-1)!.revision], [newest.epoch, newest.revision]);

			// A window that subscribes to the chat later gets the newest.
			const later = host.channels.open(nextActionPredictionChannel(a.chat.toString()), 'window-2');
			const got = later.state as IAgentHostNextActionPredictionState;
			later.dispose();
			assert.deepStrictEqual({ epoch: got.epoch, revision: got.revision, reply: got.suggestions.find(s => s.kind === 'reply')?.id }, { epoch: newest.epoch, revision: newest.revision, reply: reply.id });
		});

		test('a window that asks for a suggestion gets the runtime\'s outcome on its channel alone', async () => {
			const since = host.agent.observer.calls.length;
			host.window(a.chat).dispatch({ type: NextActionPredictionActionType.SuggestionRequested, id: 'ask-1' });
			const settled = await until('the outcome', () => host.channelActions.find(({ action }) => action.type === NextActionPredictionActionType.SuggestionRequestSettled)?.action, 120_000, () => host.agent.observer.summary());
			assert.deepStrictEqual(host.agent.observer.callsOf('suggest', since).map(c => c.outcome), ['ok']);
			// Idle, with the hand-back reply open and nothing typed, the open reply is the suggestion: no prediction runs.
			// A runtime from before it dropped `outcome` still sends it.
			assert.deepStrictEqual({ ...settled, outcome: undefined }, { type: NextActionPredictionActionType.SuggestionRequestSettled, id: 'ask-1', outcome: undefined, suggestionId: reply.id });
		});

		test('sending the reply through VS Code\'s send path attributes it, and the reports land in NAP\'s outcomes', async () => {
			const since = host.agent.observer.calls.length;
			host.report(a.chat, { suggestionId: reply.id, action: 'shown' });
			await host.send(a.chat, a.context, reply.text, withNextActionSuggestion(undefined, { id: reply.id }));
			await until('the applied report', () => host.agent.observer.callsOf('reportInteraction', since).some(c => c.params.action === 'applied' && c.outcome), 30_000);

			assert.deepStrictEqual(host.agent.observer.callsOf('reportInteraction', since).map(c => ({ action: c.params.action, id: c.params.suggestionId, messageId: !!c.params.messageId, outcome: c.outcome })), [
				{ action: 'shown', id: reply.id, messageId: false, outcome: 'ok' },
				{ action: 'accepted', id: reply.id, messageId: false, outcome: 'ok' },
				{ action: 'applied', id: reply.id, messageId: true, outcome: 'ok' },
			]);
			const taken = host.agent.observer.calls.findIndex(c => c.method === 'nextActionPrediction.reportInteraction' && c.params.action === 'accepted');
			const sent = host.agent.observer.sends.findIndex(s => s.sessionId === a.sdkSessionId && s.prompt === reply.text);
			assert.ok(taken >= 0 && sent >= 0 && host.agent.observer.sends[sent].afterCalls > taken, 'The take reaches the runtime before the send');

			// The runtime logs the reply by its decision's action, not the suggestion's id.
			const outcome = await until('the outcome in the runtime\'s log', () => readOutcomes(host.napHome).find(r => String(r.session).endsWith(a.sdkSessionId) && r.suggested === reply.text && r.outcome !== undefined), 60_000);
			assert.strictEqual(outcome.outcome, 'sent_as_is');
		});

		test('typed text reaches the runtime, and a redraft continues it', async () => {
			const second = await until('the next hand-back reply', () => host.publishedFor(a.chat).at(-1)?.suggestions.find(s => s.kind === 'reply' && !s.applied && s.text && s.id !== reply.id), 120_000);
			const typed = 'Thanks. Next, please';
			const since = host.agent.observer.calls.length;
			host.service.updateInput(a.chat, WINDOW, { kind: 'composer', text: typed });
			const redraft = await until('a redraft that continues the typed text', () => host.publishedFor(a.chat).at(-1)?.suggestions.find(s => s.kind === 'reply' && s.id !== second.id && s.continues), 120_000,
				() => host.agent.observer.summary());
			assert.strictEqual(redraft.continues?.inputId, composerInputId(WINDOW));
			const inputs = host.agent.observer.callsOf('updateInput', since);
			assert.deepStrictEqual(inputs.map(c => ({ inputId: c.params.inputId, text: c.params.text, length: c.params.length, focused: c.params.focused, requestId: c.params.requestId, outcome: c.outcome })).slice(0, 1),
				[{ inputId: composerInputId(WINDOW), text: typed, length: typed.length, focused: true, requestId: undefined, outcome: 'ok' }]);

			host.service.updateInput(a.chat, WINDOW, { kind: 'composer', text: '' });
		});

		test('a released session\'s telemetry has the reports; resume defaults to disabled, and VS Code shows and reports what the runtime offers once another client turns NAP on', async () => {
			await host.agent.chats.releaseChat(a.chat, a.context);
			// The released session's telemetry reaches the client: the first sent reply's, its interactions under the same action.
			const submitted = await until('prediction_submitted', () => host.agent.observer.napTelemetry('prediction_submitted')[0], 60_000,
				() => host.agent.observer.telemetry.map(t => `${t.name} ${t.properties.action ?? ''}`).join('\n'));
			const actionId = submitted.action_id;
			assert.deepStrictEqual({ origin: submitted.origin, accepted: submitted.accepted_prediction }, { origin: 'prediction_exact', accepted: 'true' });
			const interactions = host.agent.observer.napTelemetry('prediction_interaction', actionId).map(p => p.action);
			assert.ok(interactions.includes('shown') && interactions.includes('accepted'), `NAP's interactions: ${interactions.join(', ')}`);
			// The whole reply taken is a full take.
			const take = host.agent.observer.napTelemetry('prediction_interaction', actionId).find(p => p.action === 'accepted');
			assert.strictEqual(String(take?.partial), 'false', `The take: ${JSON.stringify(take)}`);
			// The user removes the setting while no SDK session runs the chat: VS Code has nothing to write.
			host.agent.configuration!.updateRootConfig({ [AgentHostNextActionPredictionEnabledConfigKey]: false });
			const opened = host.agent.observer.opened.length;
			await host.send(a.chat, a.context, 'Now say goodbye in one short sentence. Do not use any tools.');
			const resumed = host.agent.observer.opened.slice(opened).find(o => o.kind === 'resume');
			assert.ok(resumed, 'The chat resumed its SDK session');
			// The reset returns enablement to VS Code's default, not the runtime's rollout.
			assert.deepStrictEqual(await until('the options VS Code asks for', () => resumed.asked[0], 30_000), { enabled: false, workIq: false, answerQuestions: false, applySteers: false, suggestReplies: true, suggestSteers: true, suggestRedrafts: true, suggestAnswers: true, suggestPlanReviews: true });

			// Another client of the session turns NAP on: VS Code shows what the runtime then offers.
			const before = host.agent.observer.changes(a.sdkSessionId).reduce((best, c) => isAfter(c, best) ? c : best, { epoch: -1, revision: -1 });
			await resumed.otherClient.updateOptions({ enabled: true });
			const since = host.agent.observer.calls.length;
			await host.send(a.chat, a.context, 'Thanks, that is all. Reply with one word. Do not use any tools.');
			const shownReply = await until('the reply at the hand-back, published to the windows', () => host.publishedFor(a.chat).at(-1)?.suggestions.find(s => s.kind === 'reply' && s.text && host.agent.observer.changes(a.sdkSessionId).some(c => isAfter(c, before) && c.suggestions.some(x => x.id === s.id))), 120_000,
				() => host.agent.observer.summary());

			host.report(a.chat, { suggestionId: shownReply.id, action: 'shown' });
			host.showChat(a.chat);
			host.service.updateInput(a.chat, WINDOW, { kind: 'composer', text: 'please also write the tests' });
			await until('the calls to settle', () => {
				const calls = host.agent.observer.calls.slice(since);
				return host.agent.observer.callsOf('reportInteraction', since).length > 0 && calls.every(c => c.outcome);
			}, 30_000, () => host.agent.observer.summary());
			assert.deepStrictEqual(host.agent.observer.callsOf('updateInput', since), [], 'Another client enabling predictions cannot opt VS Code into sharing its drafts');
		});
	});

	suite('A released session\'s offers', () => {
		let host: LiveHost;
		let model: string;

		suiteSetup(async () => {
			({ host, model } = await createHost('restore', { [AgentHostNextActionPredictionEnabledConfigKey]: true }));
		});

		suiteTeardown(async () => {
			await host?.dispose();
		});

		test('a turned-off kind of suggestion stays off on resume, and the resumed runtime offers the reply again under its id, which a take links to', async () => {
			const b = await host.createChat('b', model);
			host.showChat(b.chat);
			host.agent.configuration!.updateRootConfig({ [AgentHostNextActionPredictionSuggestSteersConfigKey]: false });
			const toggled = await until('the toggle at the runtime', () => host.agent.observer.calls.find(c => c.sessionId === b.sdkSessionId && c.method === 'options.update' && JSON.stringify(c.params) === JSON.stringify({ execution: { nextActionPrediction: { suggestSteers: false } } }) && c.outcome), 30_000, () => host.agent.observer.summary());
			assert.deepStrictEqual([toggled.outcome, (toggled.result as { success?: boolean }).success], ['ok', true]);
			await host.send(b.chat, b.context, 'Say hello in one short sentence. Do not use any tools.');
			const reply = await until('a reply at the hand-back', () => host.publishedFor(b.chat).at(-1)?.suggestions.find(s => s.kind === 'reply' && !s.applied && s.text), 120_000, () => host.agent.observer.summary());

			await host.agent.chats.releaseChat(b.chat, b.context);
			const opened = host.agent.observer.opened.length;
			const since = host.agent.observer.calls.length;
			await host.send(b.chat, b.context, reply.text, withNextActionSuggestion(undefined, { id: reply.id }));
			const resumed = host.agent.observer.opened.slice(opened).find(o => o.kind === 'resume');
			assert.ok(resumed, 'The chat resumed its SDK session');
			assert.strictEqual(resumed.asked[0]?.suggestSteers, false, 'VS Code asks the resumed session for the user\'s toggle');
			assert.ok(resumed.events.some(e => e.type === 'next_action_prediction.changed' && e.data.suggestions.some(x => x.id === reply.id)), 'The resumed runtime offered the reply again under its id');
			await until('the applied report', () => host.agent.observer.callsOf('reportInteraction', since).some(c => c.params.action === 'applied' && c.outcome), 30_000);
			assert.deepStrictEqual(host.agent.observer.callsOf('reportInteraction', since).map(c => ({ action: c.params.action, id: c.params.suggestionId, text: c.params.suggestedText, outcome: c.outcome })), [
				{ action: 'accepted', id: reply.id, text: undefined, outcome: 'ok' },
				{ action: 'applied', id: reply.id, text: reply.text, outcome: 'ok' },
			]);
			// The runtime logs an outcome only for a suggestion it holds: the take linked to the restored reply.
			await until('the reply sent as is in the runtime\'s log', () => readOutcomes(host.napHome).find(r => String(r.session).endsWith(b.sdkSessionId) && r.suggested === reply.text && r.outcome === 'sent_as_is'), 60_000,
				() => JSON.stringify(readOutcomes(host.napHome).map(r => [r.suggested, r.outcome])));
		});
	});

	suite('The harness in autopilot', () => {
		let host: LiveHost;
		let model: string;

		suiteSetup(async () => {
			({ host, model } = await createHost('harness', {
				[AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey]: true,
				[AgentHostNextActionPredictionHarnessApplySteersConfigKey]: true,
				// Autopilot, with every tool allowed. Without the agent service's session state, the host's values stand for the chat's.
				[SessionConfigKey.Mode]: 'autopilot',
				[SessionConfigKey.AutoApprove]: 'autoApprove',
			}));
		});

		suiteTeardown(async () => {
			await host?.dispose();
		});

		test('the runtime answers a question itself and applies a steer; VS Code labels the steer, and never shows the note', async () => {
			// NAP checks a working run every 20 agent requests (or 5 minutes), so the run takes about 30, one tool call per turn, and
			// then waits in `sleep`: the check's decision lands while the agent still works. NAP steers only a run that drifts (most
			// often, several tool calls in one turn): one that follows the ask to the letter leaves it nothing to steer, so the run
			// is tried again in a new chat.
			const runOnce = async (attempt: number) => {
				const c = await host.createChat(`c${attempt}`, model);
				const created = host.agent.observer.latest(c.sdkSessionId)!;
				assert.deepStrictEqual(await until('the options VS Code asks for', () => created.asked[0], 30_000), { enabled: false, workIq: false, answerQuestions: true, applySteers: true, suggestReplies: true, suggestSteers: true, suggestRedrafts: true, suggestAnswers: true, suggestPlanReviews: true });
				await host.send(c.chat, c.context, [
					'I want a tiny hello-world script in this folder.',
					'Before writing anything, use the ask_user tool to ask me which language to use, offering exactly two choices: Python and Go.',
					// The runtime marks its answer as predicted for an away user, which a careful model may otherwise stop at.
					'I am away: go ahead with whatever answer comes back, predicted or not.',
					'Then work with exactly one tool call per turn, never several in the same turn, running `ls` in its own turn after each step:',
					'write the script in the chosen language, write NOTES.md with exactly one line about it, write a .gitignore with one line,',
					'write CHANGELOG.md with one line, read the script back, read NOTES.md back, read .gitignore back, read CHANGELOG.md back,',
					'run the script, run `wc -l NOTES.md`, run `git status --short`, run `git diff --stat`, run `git log --oneline -1`,',
					'run `sleep 60`, and finish with one short sentence.',
				].join(' '), undefined, 600_000);
				const events = host.agent.observer.opened.filter(o => o.sessionId === c.sdkSessionId).flatMap(o => o.events);
				return { c, events, steered: events.some(isNextActionPredictionSteer) };
			};
			let attempts = 1;
			let run = await runOnce(attempts);
			while (!run.steered && attempts < 3) {
				run = await runOnce(++attempts);
			}
			const { c, events } = run;

			const asked = events.filter(e => e.type === 'tool.execution_start' && (e.data as { toolName?: string }).toolName === 'ask_user');
			const actions = host.signalsFor(c.chat).flatMap(s => s.kind === 'action' ? [s.action] : []);
			assert.ok(asked.length > 0, 'The agent asked a question');
			assert.ok(!actions.some(a => a.type === ActionType.ChatInputRequested), 'VS Code was never asked the question');
			assert.ok(!JSON.stringify(actions).includes(AgentHostAutoReplyAnswer), 'VS Code\'s auto-reply never answered it');

			// An applied steer: NAP's own message, shown as the assistant's, its note for the model only.
			const steers = events.filter(isNextActionPredictionSteer);
			const napEvents = () => host.agent.observer.telemetry.map(t => [t.name, ...['generation_trigger', 'outcome', 'reason', 'configured_by'].map(k => t.properties[k] ?? '')].join(' '));
			const offeredSteers = () => host.agent.observer.opened.flatMap(o => host.agent.observer.changes(o.sessionId)).flatMap(c => c.suggestions).filter(x => x.kind === 'steer').map(x => `${x.applied ? 'applied' : 'offered'}: ${x.text}`);
			assert.ok(steers.length > 0, `NAP applied a steer. NAP's steers in ${attempts} runs: ${[...new Set(offeredSteers())].join('; ') || 'none'}. NAP's events: ${napEvents().join('; ')}`);
			// It starts its own turn, as the user's steering does, with NAP's text alone, from the assistant rather than the user.
			const steerTurns = actions.flatMap(a => a.type === ActionType.ChatTurnStarted && isNextActionPredictionSteerMessage(a.message._meta) ? [a.message] : []);
			assert.deepStrictEqual(steerTurns.map(m => ({ text: m.text, origin: m.origin.kind })), steers.map(e => ({ text: (e.data as { content: string }).content, origin: MessageKind.Agent })), 'Each applied steer starts a turn labeled the assistant\'s');

			const turns = await host.agent.chats.getMessages(c.chat, c.context);
			// History keeps no question part, and the runtime keeps no record of who answered: no answer reads as the user's.
			assert.ok(!turns.some(t => t.responseParts.some(p => p.kind === ResponsePartKind.InputRequest)), 'History keeps no question part');
			assert.deepStrictEqual(turns.filter(t => isNextActionPredictionSteerMessage(t.message._meta)).map(t => ({ text: t.message.text, origin: t.message.origin.kind })), steerTurns.map(m => ({ text: m.text, origin: m.origin.kind })), 'History restores each steer as its own turn, labeled the assistant\'s');
			// The note itself (its closing tag), never the agent's own words about the note it read, as in its reasoning.
			const shown = JSON.stringify(turns.map(t => ({ message: t.message.text, parts: t.responseParts.filter(p => p.kind !== ResponsePartKind.Reasoning) })));
			assert.ok(!shown.includes('</system_reminder>'), 'The note never reaches the transcript');
			assert.ok(!JSON.stringify(actions.filter(a => a.type !== ActionType.ChatReasoning && !(a.type === ActionType.ChatResponsePart && a.part.kind === ResponsePartKind.Reasoning))).includes('</system_reminder>'), 'The note never reaches the live transcript');
		});
	});
});

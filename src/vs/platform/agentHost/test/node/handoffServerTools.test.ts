/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import type { IAgentModelInfo } from '../../common/agent.js';
import type { IAgentHostCredentialSource } from '../../common/agentHostCredentials.js';
import { IAgentHostSessionStateStore } from '../../common/agentHostSessionStateStore.js';
import { HandoffServerToolName } from '../../common/serverToolNames.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { buildDefaultChatUri, ChatInputAnswerState, ChatInputAnswerValueKind, ChatInputQuestionKind, ChatInputResponseKind, CustomizationType, MessageKind, PendingMessageKind, PolicyState, SessionStatus, type AgentCustomization, type Message } from '../../common/state/sessionState.js';
import { AgentHostStateManager } from '../../node/agentHostStateManager.js';
import { setChatDraftAgent } from '../../node/chatContributions/chatDraft/chatDraftAgent.js';
import { AgentServerToolHost } from '../../node/shared/agentServerToolHost.js';
import { createHandoffServerToolGroup, type IHandoffToolAccessor } from '../../node/shared/handoffServerTools.js';
import { getServerToolDisplay } from '../../node/shared/serverToolGroups.js';
import { chatTurnStarted } from '../common/chatActionBuilders.js';

suite('Handoff tool', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const toolName = HandoffServerToolName.Handoff;
	const session = 'copilotcli:/session';
	const chat = buildDefaultChatUri(session);
	const plannerUri = 'file:///agents/planner.agent.md';
	const implementerUri = 'file:///agents/implementer.agent.md';

	function createStateManager(implementer: Partial<AgentCustomization> = {}) {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		stateManager.createSession({
			resource: session, provider: 'copilotcli', title: 'Plan', status: SessionStatus.Idle,
			createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(), defaultChat: chat,
		});
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		const agent = (name: string, uri: string, userInvocable?: boolean) => ({ type: CustomizationType.Agent, id: uri, uri, name, ...(userInvocable === false ? { _meta: { userInvocable } } : {}) } as const);
		stateManager.dispatchServerAction(session, {
			type: ActionType.SessionCustomizationsChanged, customizations: [{
				type: CustomizationType.Plugin, id: 'file:///agents', uri: 'file:///agents', name: 'Agents',
				children: [agent('Planner', plannerUri), { ...agent('Implementer', implementerUri), ...implementer }, agent('Hidden', 'file:///agents/hidden.agent.md', false)],
			}],
		});
		return stateManager;
	}

	function createHarness({ isEnabled = () => true, canAskUser = true, answer, cancelAfterAnswer = false, persistDraft, credentials, activeModel, implementer, getModels = async () => [] }: {
		readonly isEnabled?: () => boolean;
		readonly canAskUser?: boolean;
		readonly answer?: string;
		readonly cancelAfterAnswer?: boolean;
		readonly persistDraft?: (draft: Message | undefined) => Promise<void>;
		readonly credentials?: IAgentHostCredentialSource;
		readonly activeModel?: Message['model'];
		readonly implementer?: Partial<AgentCustomization>;
		readonly getModels?: IHandoffToolAccessor['getModels'];
	} = {}) {
		const stateManager = createStateManager(implementer);
		const turn = chatTurnStarted('turn-1', 'Plan the feature');
		stateManager.dispatchServerAction(chat, activeModel ? { ...turn, message: { ...turn.message, model: activeModel } } : turn);
		const questions: { readonly title: string | undefined; readonly message: string | undefined; readonly options: readonly string[] }[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(({ channel, action }) => {
			if (action.type !== ActionType.ChatInputRequested) {
				return;
			}
			const question = action.request.questions![0];
			questions.push({ title: question.title, message: question.message, options: question.kind === ChatInputQuestionKind.SingleSelect ? question.options.map(option => `${option.label} (${option.description})`) : [] });
			queueMicrotask(() => {
				stateManager.dispatchServerAction(channel, answer === undefined
					? { type: ActionType.ChatInputCompleted, requestId: action.request.id, response: ChatInputResponseKind.Cancel }
					: { type: ActionType.ChatInputCompleted, requestId: action.request.id, response: ChatInputResponseKind.Accept, answers: { [question.id]: { state: ChatInputAnswerState.Submitted, value: { kind: ChatInputAnswerValueKind.Selected, value: answer } } } });
				if (cancelAfterAnswer) {
					stateManager.dispatchServerAction(channel, { type: ActionType.ChatTurnCancelled, turnId: 'turn-1', duration: 0 });
				}
			});
		}));
		const sessionStateStore = upcastPartial<IAgentHostSessionStateStore>({ chatRows: upcastPartial<IAgentHostSessionStateStore['chatRows']>({ setDraft: async (_session, _chat, draft) => persistDraft?.(draft) }) });
		const group = createHandoffServerToolGroup({
			isEnabled,
			canAskUser: () => canAskUser,
			setDraftAgent: (chat, agent, model) => setChatDraftAgent(stateManager, sessionStateStore, session, chat, agent, model),
			getCredentialSource: () => credentials,
			getModels,
		});
		const host = new AgentServerToolHost(stateManager, [group]);
		/** The agent the chat's next turns use and the messages queued to run after this turn. */
		const handoff = () => {
			const state = stateManager.getChatState(chat);
			return { draftAgent: state?.draft?.agent, queued: (state?.queuedMessages ?? []).map(({ kind, message }) => ({ kind, text: message.text, agent: message.agent })) };
		};
		const run = async (args: unknown) => {
			try {
				return await host.executeTool(chat, toolName, args);
			} catch (error) {
				return `Error: ${error instanceof Error ? error.message : String(error)}`;
			}
		};
		const display = (args: unknown, result: string) => getServerToolDisplay(toolName, args, { success: true, text: result })?.pastTenseMessage;
		return { stateManager, questions, handoff, run, display, host };
	}

	const handoffs = {
		message: 'The plan is ready.',
		handoffs: [
			{ label: 'Start Implementation', agent: 'implementer', prompt: 'Implement the plan above.' },
			{ label: 'Continue Here', agent: 'agent', prompt: 'Refine the plan.' },
		],
	};
	const model: IAgentModelInfo = { provider: 'copilotcli', id: 'model-one', name: 'Model One', supportsVision: false };
	const otherModel: IAgentModelInfo = { ...model, id: 'model-two', name: 'Model Two' };

	test('enables advertisement and execution only while handoffs are enabled', async () => {
		let enabled = false;
		const { stateManager, host, run, questions, handoff } = createHarness({ isEnabled: () => enabled });
		const advertised = () => {
			host.advertise(session);
			return {
				definitions: host.definitions.map(tool => tool.name),
				session: stateManager.getSessionState(session)?.serverTools?.map(tool => tool.name),
			};
		};
		const off = { ...advertised(), result: await run(handoffs) };
		enabled = true;
		const on = advertised();
		enabled = false;
		const staleResult = await run(handoffs);
		const disabledAgain = advertised();
		assert.deepStrictEqual({ off, on, staleResult, disabledAgain, questions, ...handoff() }, {
			off: { definitions: [], session: [], result: 'Error: Server tool "request_agent_handoff" is disabled.' },
			on: { definitions: [toolName], session: [toolName] },
			staleResult: 'Error: Server tool "request_agent_handoff" is disabled.',
			disabledAgain: { definitions: [], session: [] },
			questions: [],
			draftAgent: undefined,
			queued: [],
		});
	});

	test('asks the user, switches the chat to the chosen agent and queues its prompt', async () => {
		const { run, questions, handoff, display } = createHarness({ answer: '0' });
		const prompt = 'Implement the plan above. Include tests and update the documentation to explain how the new behavior works.\n```\nPreserve the examples.';
		const args = { ...handoffs, handoffs: [{ ...handoffs.handoffs[0], prompt }, handoffs.handoffs[1]] };
		const result = await run(args);
		assert.deepStrictEqual({
			title: questions[0]?.title,
			options: questions[0]?.options,
			showsFullPrompt: questions[0]?.message?.includes(`\`\`\`\`plaintext\n${prompt}\n\`\`\`\``),
			...handoff(),
			display: display(args, result),
			endsTurn: /End this turn now/.test(result),
		}, {
			title: 'Hand Off',
			options: ['Start Implementation (Implementer)', 'Continue Here (Agent)'],
			showsFullPrompt: true,
			draftAgent: { uri: implementerUri },
			queued: [{ kind: PendingMessageKind.Queued, text: prompt, agent: { uri: implementerUri } }],
			display: 'Handoff chosen',
			endsTurn: true,
		});
	});

	test('switches to the default agent when "agent" is chosen', async () => {
		const { stateManager, run, handoff } = createHarness({ answer: '1' });
		stateManager.dispatchServerAction(chat, { type: ActionType.ChatDraftChanged, draft: { text: 'draft', origin: { kind: MessageKind.User }, agent: { uri: plannerUri } } });
		await run(handoffs);
		assert.deepStrictEqual({ ...handoff(), draftText: stateManager.getChatState(chat)?.draft?.text }, {
			draftAgent: undefined,
			queued: [{ kind: PendingMessageKind.Queued, text: 'Refine the plan.', agent: undefined }],
			draftText: 'draft',
		});
	});

	test('shows each proposed model and persists only the approved selection in the draft and queued turn', async () => {
		const credentials: IAgentHostCredentialSource = { getCredential: () => undefined };
		const catalogRequests: { session: string; chat: string; sameCredentials: boolean }[] = [];
		let persistedDraft: Message | undefined;
		let queuedCredentials: IAgentHostCredentialSource | undefined;
		const { stateManager, run, questions } = createHarness({
			answer: '0',
			credentials,
			getModels: async (session, chat, source) => {
				catalogRequests.push({ session, chat, sameCredentials: source === credentials });
				return [model, otherModel];
			},
			persistDraft: async draft => { persistedDraft = draft; },
		});
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.action.type === ActionType.ChatPendingMessageSet) {
				queuedCredentials = stateManager.getActionCredentialSource(envelope);
			}
		}));
		const draft = { text: 'My draft', origin: { kind: MessageKind.User } as const, model: { id: model.id, config: { reasoningEffort: 'high' } }, agent: { uri: plannerUri } };
		stateManager.dispatchServerAction(chat, { type: ActionType.ChatDraftChanged, draft });
		await run({ ...handoffs, handoffs: [{ ...handoffs.handoffs[0], model: otherModel.name }, { ...handoffs.handoffs[1], model: model.id }] });
		const state = stateManager.getChatState(chat);
		const updatedDraft = { text: draft.text, origin: draft.origin, agent: { uri: implementerUri }, model: { id: otherModel.id } };
		assert.deepStrictEqual({
			catalogRequests,
			options: questions[0]?.options,
			draft: state?.draft,
			persistedDraft,
			queued: state?.queuedMessages?.map(entry => entry.message),
			sameCredentials: queuedCredentials === credentials,
		}, {
			catalogRequests: [{ session, chat, sameCredentials: true }],
			options: ['Start Implementation (model: Model Two) (Implementer)', 'Continue Here (model: Model One) (Agent)'],
			draft: updatedDraft,
			persistedDraft: updatedDraft,
			queued: [{ text: handoffs.handoffs[0].prompt, origin: { kind: MessageKind.Tool }, agent: updatedDraft.agent, model: updatedDraft.model }],
			sameCredentials: true,
		});
	});

	test('preserves the draft model configuration when omitted or explicitly selecting the same model', async () => {
		const selection = { id: model.id, config: { reasoningEffort: 'high' } };
		for (const requestedModel of [undefined, model.id]) {
			let requestedCatalog = false;
			const { stateManager, run } = createHarness({
				answer: '0',
				activeModel: { id: otherModel.id },
				getModels: async () => {
					requestedCatalog = true;
					return [model];
				},
			});
			stateManager.dispatchServerAction(chat, { type: ActionType.ChatDraftChanged, draft: { text: '', origin: { kind: MessageKind.User }, model: selection } });
			const earlierModel = { id: 'queued-model' };
			stateManager.dispatchServerAction(chat, {
				type: ActionType.ChatPendingMessageSet,
				kind: PendingMessageKind.Queued,
				id: 'earlier',
				message: { text: 'Already queued', origin: { kind: MessageKind.User }, model: earlierModel },
			});
			await run({ handoffs: [{ ...handoffs.handoffs[0], model: requestedModel }] });
			const state = stateManager.getChatState(chat);
			assert.deepStrictEqual({
				requestedCatalog,
				draft: state?.draft?.model,
				queued: state?.queuedMessages?.map(entry => entry.message.model),
			}, {
				requestedCatalog: requestedModel !== undefined,
				draft: selection,
				queued: [earlierModel, selection],
			});
		}
	});

	test('uses the target agent\'s authored model unless the choice specifies one', async () => {
		const selection = { id: model.id, config: { reasoningEffort: 'high' } };
		const cases: { readonly name: string; readonly implementer: Partial<AgentCustomization>; readonly model?: string }[] = [
			{ name: 'authored model', implementer: { model: otherModel.name } },
			{ name: 'first available preference', implementer: { model: 'missing', _meta: { 'vscode.models': ['missing', `${otherModel.id} (copilot)`] } } },
			{ name: 'choice model wins', implementer: { model: otherModel.name }, model: model.id },
			{ name: 'unavailable preference', implementer: { model: 'missing' } },
			{ name: 'unavailable requirement', implementer: { model: 'missing', _meta: { 'vscode.modelPolicy': 'required' } } },
		];
		const results: Record<string, unknown> = {};
		for (const { name, implementer, model: requestedModel } of cases) {
			const { stateManager, run, questions } = createHarness({ answer: '0', implementer, getModels: async () => [model, otherModel] });
			stateManager.dispatchServerAction(chat, { type: ActionType.ChatDraftChanged, draft: { text: '', origin: { kind: MessageKind.User }, model: selection } });
			const result = await run({ handoffs: [{ ...handoffs.handoffs[0], ...(requestedModel ? { model: requestedModel } : {}) }] });
			const state = stateManager.getChatState(chat);
			results[name] = result.startsWith('Error:')
				? { result, questions: questions.length }
				: { option: questions[0]?.options[0], draft: state?.draft?.model, queued: state?.queuedMessages?.map(entry => entry.message.model) };
		}
		assert.deepStrictEqual(results, {
			'authored model': { option: 'Start Implementation (model: Model Two) (Implementer)', draft: { id: otherModel.id }, queued: [{ id: otherModel.id }] },
			'first available preference': { option: 'Start Implementation (model: Model Two) (Implementer)', draft: { id: otherModel.id }, queued: [{ id: otherModel.id }] },
			'choice model wins': { option: 'Start Implementation (model: Model One) (Implementer)', draft: selection, queued: [selection] },
			'unavailable preference': { option: 'Start Implementation (Implementer)', draft: selection, queued: [selection] },
			'unavailable requirement': { result: 'Error: Agent "Implementer" requires one of the models "missing", and none is available in this chat. Offer a different agent or specify a \'model\' for it. Nothing was offered.', questions: 0 },
		});
	});

	test('rejects unavailable, policy-disabled, and ambiguous models before offering choices', async () => {
		const disabled = { ...model, id: 'disabled-model', name: 'Disabled Model', policyState: PolicyState.Disabled };
		const { run, questions, handoff } = createHarness({
			getModels: async () => [model, { ...otherModel, name: model.name }, disabled, { ...model, id: 'model-three', name: disabled.id }],
		});
		const results = [];
		for (const reference of ['missing', disabled.id, model.name]) {
			results.push(await run({ handoffs: [handoffs.handoffs[0], { ...handoffs.handoffs[1], model: reference }] }));
		}
		assert.deepStrictEqual({ results, questions, ...handoff() }, {
			results: [
				'Error: Model "missing" is not available in this chat. Use a model available in this chat: "model-one", "model-two", "model-three", or omit \'model\'. Nothing was offered.',
				'Error: Model "disabled-model" is not available in this chat. Use a model available in this chat: "model-one", "model-two", "model-three", or omit \'model\'. Nothing was offered.',
				'Error: Model "Model One" is ambiguous. Use one of these model IDs: "model-one", "model-two". Nothing was offered.',
			],
			questions: [],
			draftAgent: undefined,
			queued: [],
		});
	});

	test('does not offer choices if the turn is stopped during model discovery', async () => {
		const catalog = new DeferredPromise<readonly IAgentModelInfo[]>();
		const { stateManager, run, questions, handoff } = createHarness({ getModels: () => catalog.p });
		const result = run({ handoffs: [{ ...handoffs.handoffs[0], model: model.id }] });
		stateManager.dispatchServerAction(chat, { type: ActionType.ChatTurnCancelled, turnId: 'turn-1', duration: 0 });
		try {
			assert.deepStrictEqual({ result: await result, questions, ...handoff() }, { result: 'Error: Canceled', questions: [], draftAgent: undefined, queued: [] });
		} finally {
			await catalog.complete([model]);
		}
	});

	test('changes nothing when the user skips', async () => {
		const { stateManager, run, handoff, display } = createHarness({ getModels: async () => [otherModel] });
		const draft = { text: '', origin: { kind: MessageKind.User } as const, model: { id: model.id } };
		stateManager.dispatchServerAction(chat, { type: ActionType.ChatDraftChanged, draft });
		const args = { handoffs: [{ ...handoffs.handoffs[0], model: otherModel.id }] };
		const result = await run(args);
		assert.deepStrictEqual({
			...handoff(),
			draft: stateManager.getChatState(chat)?.draft,
			display: display(args, result),
		}, { draftAgent: undefined, queued: [], draft, display: 'No handoff chosen' });
	});

	test('does not change the draft when the caller turn ends before the answer is handled', async () => {
		let persistDraftCalled = false;
		const { run, handoff } = createHarness({
			answer: '0',
			cancelAfterAnswer: true,
			persistDraft: async () => { persistDraftCalled = true; },
		});
		await run(handoffs);
		assert.deepStrictEqual({ ...handoff(), persistDraftCalled }, { draftAgent: undefined, queued: [], persistDraftCalled: false });
	});

	test('does not queue the prompt when the caller turn ends while the draft is persisted', async () => {
		let resolvePersistence!: () => void;
		let notifyPersistenceStarted!: () => void;
		const persistenceStarted = new Promise<void>(resolve => notifyPersistenceStarted = resolve);
		const persistence = new Promise<void>(resolve => resolvePersistence = resolve);
		const { stateManager, run, handoff } = createHarness({
			answer: '0',
			persistDraft: async () => {
				notifyPersistenceStarted();
				await persistence;
			},
		});
		const result = run(handoffs);
		await persistenceStarted;
		stateManager.dispatchServerAction(chat, { type: ActionType.ChatTurnCancelled, turnId: 'turn-1', duration: 0 });
		resolvePersistence();
		await result;
		assert.deepStrictEqual(handoff().queued, []);
	});

	test('rejects agents that are unknown or not user-invocable without asking', async () => {
		const { run, questions, handoff } = createHarness({ answer: '0' });
		const result = await run({ handoffs: [{ label: 'Hide', agent: 'Hidden', prompt: 'Do it.' }, { label: 'Review', agent: 'Reviewer', prompt: 'Review it.' }] });
		assert.deepStrictEqual({ questions, ...handoff(), result }, {
			questions: [],
			draftAgent: undefined,
			queued: [],
			result: 'Error: No agent is named "Hidden". No agent is named "Reviewer". Use one of the agents available in this chat: "agent", "Implementer", "Planner". Nothing was offered.',
		});
	});

	test('rejects malformed arguments', async () => {
		const { run } = createHarness({ answer: '0' });
		const results = await Promise.all([
			run({ handoffs: [] }),
			run({ handoffs: [{ label: 'Go', agent: 'Planner' }] }),
			run({ handoffs: [{ ...handoffs.handoffs[0], model: '  ' }] }),
			run({ ...handoffs, extra: true }),
		]);
		assert.deepStrictEqual(results.map(result => result.startsWith('Error: request_agent_handoff takes')), [true, true, true, true]);
	});

	test('does not offer a handoff when the user cannot be asked', async () => {
		const { run, questions, handoff, display } = createHarness({ canAskUser: false, answer: '0' });
		const result = await run(handoffs);
		assert.deepStrictEqual({ questions, ...handoff(), display: display(handoffs, result) }, { questions: [], draftAgent: undefined, queued: [], display: 'Handoff not offered' });
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IAgentHostSessionStateStore } from '../../common/agentHostSessionStateStore.js';
import { HandoffServerToolName } from '../../common/serverToolNames.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { buildDefaultChatUri, ChatInputAnswerState, ChatInputAnswerValueKind, ChatInputQuestionKind, ChatInputResponseKind, CustomizationType, MessageKind, PendingMessageKind, SessionStatus } from '../../common/state/sessionState.js';
import { AgentHostStateManager } from '../../node/agentHostStateManager.js';
import { setChatDraftAgent } from '../../node/chatContributions/chatDraft/chatDraftAgent.js';
import { createHandoffServerToolGroup } from '../../node/shared/handoffServerTools.js';
import { getServerToolDisplay } from '../../node/shared/serverToolGroups.js';
import { chatTurnStarted } from '../common/chatActionBuilders.js';

suite('Handoff tool', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const toolName = HandoffServerToolName.Handoff;
	const session = 'copilotcli:/session';
	const chat = buildDefaultChatUri(session);
	const plannerUri = 'file:///agents/planner.agent.md';
	const implementerUri = 'file:///agents/implementer.agent.md';

	function createStateManager() {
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
				children: [agent('Planner', plannerUri), agent('Implementer', implementerUri), agent('Hidden', 'file:///agents/hidden.agent.md', false)],
			}],
		});
		return stateManager;
	}

	function createHarness({ canAskUser = true, answer, cancelAfterAnswer = false, persistDraft }: { readonly canAskUser?: boolean; readonly answer?: string; readonly cancelAfterAnswer?: boolean; readonly persistDraft?: () => Promise<void> } = {}) {
		const stateManager = createStateManager();
		stateManager.dispatchServerAction(chat, chatTurnStarted('turn-1', 'Plan the feature'));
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
		const sessionStateStore = upcastPartial<IAgentHostSessionStateStore>({ chatRows: upcastPartial<IAgentHostSessionStateStore['chatRows']>({ setDraft: persistDraft ?? (async () => { }) }) });
		const group = createHandoffServerToolGroup({
			canAskUser: () => canAskUser,
			setDraftAgent: (chat, agent) => setChatDraftAgent(stateManager, sessionStateStore, session, chat, agent),
			getCredentialSource: () => undefined,
		});
		/** The agent the chat's next turns use and the messages queued to run after this turn. */
		const handoff = () => {
			const state = stateManager.getChatState(chat);
			return { draftAgent: state?.draft?.agent, queued: (state?.queuedMessages ?? []).map(({ kind, message }) => ({ kind, text: message.text, agent: message.agent })) };
		};
		const run = async (args: unknown) => {
			try {
				return await group.execute(stateManager, { sessionUri: session, chatUri: chat, turnId: 'turn-1' }, toolName, args);
			} catch (error) {
				return `Error: ${error instanceof Error ? error.message : String(error)}`;
			}
		};
		const display = (args: unknown, result: string) => getServerToolDisplay(toolName, args, { success: true, text: result })?.pastTenseMessage;
		return { stateManager, questions, handoff, run, display };
	}

	const handoffs = {
		message: 'The plan is ready.',
		handoffs: [
			{ label: 'Start Implementation', agent: 'implementer', prompt: 'Implement the plan above.' },
			{ label: 'Continue Here', agent: 'agent', prompt: 'Refine the plan.' },
		],
	};

	test('asks the user, switches the chat to the chosen agent and queues its prompt', async () => {
		const { run, questions, handoff, display } = createHarness({ answer: '0' });
		const result = await run(handoffs);
		assert.deepStrictEqual({ questions, ...handoff(), display: display(handoffs, result), endsTurn: /End this turn now/.test(result) }, {
			questions: [{ title: 'Hand Off', message: 'The plan is ready.', options: ['Start Implementation (Implementer: Implement the plan above.)', 'Continue Here (Agent: Refine the plan.)'] }],
			draftAgent: { uri: implementerUri },
			queued: [{ kind: PendingMessageKind.Queued, text: 'Implement the plan above.', agent: { uri: implementerUri } }],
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

	test('changes nothing when the user skips', async () => {
		const { run, handoff, display } = createHarness();
		const result = await run(handoffs);
		assert.deepStrictEqual({ ...handoff(), display: display(handoffs, result) }, { draftAgent: undefined, queued: [], display: 'No handoff chosen' });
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
			run({ ...handoffs, extra: true }),
		]);
		assert.deepStrictEqual(results.map(result => result.startsWith('Error: handoff takes')), [true, true, true]);
	});

	test('does not offer a handoff when the user cannot be asked', async () => {
		const { run, questions, handoff, display } = createHarness({ canAskUser: false, answer: '0' });
		const result = await run(handoffs);
		assert.deepStrictEqual({ questions, ...handoff(), display: display(handoffs, result) }, { questions: [], draftAgent: undefined, queued: [], display: 'Handoff not offered' });
	});
});

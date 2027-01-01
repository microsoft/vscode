/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CopilotSession, NextActionPredictionReportInteractionRequest, NextActionPredictionSuggestResult, NextActionPredictionSnapshot as NextActionPredictionChangedData, NextActionPredictionUpdateInputRequest, NextActionSuggestion } from '@microsoft/copilot-sdk';
import assert from 'assert';
import { DeferredPromise, raceTimeout, timeout } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { observableValue, type ISettableObservable } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { mock, upcastPartial } from '../../../../base/test/common/mock.js';
import { NullLogService } from '../../../log/common/log.js';
import type { IAgent, IAgentNextActionPrediction, IAgentNextActionPredictionChange, IAgentSessionMetadata } from '../../common/agent.js';
import { NextActionPredictionActionType, nextActionPredictionChannel, type IAgentHostNextActionPredictionSnapshot, type IAgentHostNextActionReportedSession } from '../../common/agentHostNextActionPrediction.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { ChatInputAnswerState, ChatInputAnswerValueKind, MessageKind, PendingMessageKind, ResponsePartKind, TurnState, withSessionGitState, type Turn } from '../../common/state/sessionState.js';
import { NextActionSuggestionIdenticalMetaKey, NextActionSuggestionIdMetaKey, readNextActionSuggestion, withNextActionSuggestion } from '../../common/meta/agentNextActionPredictionMeta.js';
import { AgentHostClientType } from '../../common/agentHostClientInfo.js';
import type { IAgentHostChatContributionContext, IOutgoingTurn } from '../../common/agentHostChatContributionsService.js';
import type { IAgentHostSessionStateStore } from '../../common/agentHostSessionStateStore.js';
import type { ISessionDatabase, ISessionDataService } from '../../common/sessionDataService.js';
import { createUnknownAgentHostClientTelemetryContext } from '../../common/agentHostTelemetry.js';
import { IAgentHostChatOwnershipService } from '../../node/agentHostChatOwnershipService.js';
import { IAgentHostProviderService } from '../../node/agentHostProviderService.js';
import type { AgentHostStateManager } from '../../node/agentHostStateManager.js';
import { AgentServiceNextActionPrediction, NextActionPredictionChannelProvider, type IAgentServiceNextActionPredictionSessions } from '../../node/agentServiceNextActionPrediction.js';
import { answerText, NextActionPredictionContribution } from '../../node/chatContributions/nextActionPrediction/nextActionPredictionContribution.js';
import { CopilotNextActionPredictionBridge, CopilotNextActionPredictionHub, nextActionPredictionOptions, nextActionPredictionOptionsUpdate, NextActionPredictionSnapshot } from '../../node/copilot/copilotNextActionPrediction.js';

const CHAT = URI.parse('agent-host-chat:/chat-1');
/** A contribution's other services, for tests that keep no reply. */
const noKeptReplies = [upcastPartial<IAgentHostChatOwnershipService>({}), upcastPartial<IAgentHostSessionStateStore>({}), upcastPartial<ISessionDataService>({}), upcastPartial<AgentHostStateManager>({}), new NullLogService()] as const;
const sharingPresence = { chat: CHAT.toString(), clientFocused: true, sessionVisible: true, inputFocused: true, shareClientData: true };
const noSessions: IAgentServiceNextActionPredictionSessions = { onDidChange: Event.None, list: async () => [], turns: () => undefined, draft: () => undefined, onDidUnregisterChat: Event.None };

/** A contribution context whose mementos live in a map the test can count. */
function createMementoContext(): { context: IAgentHostChatContributionContext; entries: Map<string, ISettableObservable<unknown>> } {
	const entries = new Map<string, ISettableObservable<unknown>>();
	const keyOf = (key: { readonly debugName: string }, resource: string, extra: readonly unknown[]) => JSON.stringify([key.debugName, resource, extra]);
	const context: IAgentHostChatContributionContext = {
		contributionId: 'nextActionPrediction',
		memento: (key, resource, ...extra) => {
			const id = keyOf(key, resource, extra);
			let entry = entries.get(id);
			if (!entry) {
				entry = observableValue<unknown>(id, key.create());
				entries.set(id, entry);
			}
			return entry as ISettableObservable<never>;
		},
		deleteMemento: (key, resource, ...extra) => { entries.delete(keyOf(key, resource, extra)); },
	};
	return { context, entries };
}

function suggestion(id: string, overrides: Partial<NextActionSuggestion> = {}): NextActionSuggestion {
	return { id, kind: 'reply', text: `text ${id}`, ...overrides };
}

class FakeSession {
	readonly reports: NextActionPredictionReportInteractionRequest[] = [];
	readonly inputs: NextActionPredictionUpdateInputRequest[] = [];
	readonly sessions: unknown[] = [];
	readonly optionUpdates: unknown[] = [];
	reportResult: Promise<void> = Promise.resolve();
	updateResult = Promise.resolve({ success: true });
	suggestResult: Promise<NextActionPredictionSuggestResult> = Promise.resolve({ outcome: 'produced', suggestionId: 'p' });
	inputResult: Promise<unknown> = Promise.resolve();
	suggests = 0;

	readonly rpc: Pick<CopilotSession['rpc'], 'nextActionPrediction' | 'options'> = {
		nextActionPrediction: {
			reportInteraction: async r => { this.reports.push(r); return this.reportResult; },
			updateInput: async r => { this.inputs.push(r); await this.inputResult; },
			reportSessions: async r => { this.sessions.push(r); },
			suggest: () => { this.suggests++; return this.suggestResult; },
		},
		options: { update: async params => { this.optionUpdates.push(params); return this.updateResult; } },
	};
}

suite('CopilotNextActionPrediction', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createBridge(session: FakeSession, options: { shareClientData?: boolean; chat?: URI; optionsApplied?: () => Promise<unknown>; installed?: boolean } = {}) {
		const changed = disposables.add(new Emitter<NextActionPredictionChangedData>());
		const bridge = disposables.add(new CopilotNextActionPredictionBridge(options.chat ?? CHAT, session.rpc, changed.event, options.shareClientData ?? true, new NullLogService(), options.optionsApplied));
		// As once the runtime session took the options: most tests start there.
		(bridge as unknown as { _installed: boolean })._installed = options.installed ?? true;
		const published: IAgentNextActionPredictionChange[] = [];
		disposables.add(bridge.onDidChange(c => published.push(c)));
		return { bridge, changed, published };
	}

	suite('NextActionPredictionSnapshot', () => {
		test('keeps the newer (epoch, revision) pair', () => {
			const snap = new NextActionPredictionSnapshot();
			assert.strictEqual(snap.accept({ epoch: 1, revision: 3, suggestions: [suggestion('a')] }), true);
			// A late change of an older revision never resurrects what a newer change withdrew.
			assert.strictEqual(snap.accept({ epoch: 1, revision: 2, suggestions: [suggestion('old')] }), false);
			assert.strictEqual(snap.accept({ epoch: 1, revision: 3, suggestions: [suggestion('same')] }), false);
			assert.deepStrictEqual(snap.suggestions.map(s => s.id), ['a']);
			// A resume's higher epoch wins over any revision of the old one.
			assert.strictEqual(snap.accept({ epoch: 2, revision: 0, suggestions: [] }), true);
			assert.strictEqual(snap.accept({ epoch: 1, revision: 99, suggestions: [suggestion('stale')] }), false);
			assert.deepStrictEqual(snap.suggestions, []);
		});
	});

	test('a settings change writes each changed option with its value, false included, false for a reset, and nothing else', () => {
		// The runtime merges the patch: an absent field keeps its value, so turning one off must say so.
		assert.deepStrictEqual(nextActionPredictionOptionsUpdate({ enabled: true }, { enabled: false }), { enabled: false });
		// The runtime reads an absent option as off.
		assert.strictEqual(nextActionPredictionOptionsUpdate({ enabled: true, workIq: false }, { enabled: true, workIq: false, applySteers: false }), undefined);
		assert.deepStrictEqual(nextActionPredictionOptionsUpdate({ enabled: true, workIq: true }, { enabled: true }), { workIq: false });
		assert.deepStrictEqual(nextActionPredictionOptionsUpdate({ enabled: true, applySteers: true }, {}), { enabled: false, applySteers: false });
		// Nothing applied yet: the whole object, an empty one included, since its presence asks for Next Action Prediction.
		assert.deepStrictEqual(nextActionPredictionOptionsUpdate(undefined, { enabled: true, answerQuestions: true }), { enabled: true, answerQuestions: true });
		assert.deepStrictEqual(nextActionPredictionOptionsUpdate(undefined, {}), {});
		assert.strictEqual(nextActionPredictionOptionsUpdate({ enabled: true, workIq: true }, { enabled: true, workIq: true }), undefined);
	});

	test('each kind of automatic suggestion is on until the user turns it off, and turning it on again says so', () => {
		const off = nextActionPredictionOptions(key => key === 'nextActionPredictionSuggestSteers' ? false : undefined);
		assert.deepStrictEqual(off, { enabled: false, workIq: false, answerQuestions: false, applySteers: false, suggestReplies: true, suggestSteers: false, suggestRedrafts: true, suggestAnswers: true, suggestPlanReviews: true });
		assert.deepStrictEqual(nextActionPredictionOptionsUpdate(off, nextActionPredictionOptions(() => undefined)), { suggestSteers: true });
		// An option the runtime was never sent is on there too.
		assert.strictEqual(nextActionPredictionOptionsUpdate({ enabled: true }, { enabled: true, suggestReplies: true }), undefined);
	});

	test('runtime option updates, including harness options and reset, do not grant sharing', async () => {
		const session = new FakeSession();
		const { bridge, published } = createBridge(session, { shareClientData: false });
		bridge.start();
		const patches = [{}, { enabled: false, workIq: true, answerQuestions: true, applySteers: true }, { enabled: false }];
		for (const options of patches) {
			await bridge.updateOptions(options);
			bridge.updatePresence('w', sharingPresence);
			bridge.updateInput('w', { kind: 'composer', text: 'not shared' });
		}
		bridge.setShareClientData(true);
		bridge.setShareClientData(false);
		assert.deepStrictEqual(session.optionUpdates, patches.map(nextActionPrediction => ({ execution: { nextActionPrediction } })));
		assert.deepStrictEqual({ states: published.map(p => p.served), inputs: session.inputs }, { states: [false, true, false], inputs: [] });
	});

	test('linking a request republishes the same (epoch, revision) with the host\'s request id', async () => {
		const session = new FakeSession();
		const { bridge, changed, published } = createBridge(session);
		bridge.start();
		changed.fire({ epoch: 1, revision: 1, suggestions: [suggestion('r', { answers: { requestId: 'rt-1', fields: [{ text: 'yes' }] } })] });
		bridge.linkRequest('rt-1', 'ahp-1', 'user_input', ['answer']);
		const [before, after] = published.slice(-2);
		assert.deepStrictEqual([before.epoch, before.revision, before.suggestions[0].answers?.requestId], [1, 1, 'rt-1']);
		assert.deepStrictEqual([after.epoch, after.revision, after.suggestions[0].answers?.requestId], [1, 1, 'ahp-1']);
	});

	test('a draft typed before the runtime session takes the options is sent once it does, and one revoked meanwhile never is', async () => {
		const sent = [];
		for (const revoke of [false, true]) {
			const session = new FakeSession();
			const { bridge } = createBridge(session, { installed: false });
			bridge.updatePresence('w', sharingPresence);
			bridge.updateInput('w', { kind: 'composer', text: 'then update the docs' });
			const beforeOptions = session.inputs.length;
			if (revoke) {
				bridge.setShareClientData(false);
			}
			await bridge.updateOptions({ enabled: true });
			sent.push({ beforeOptions, texts: session.inputs.map(input => input.text) });
		}
		assert.deepStrictEqual(sent, [{ beforeOptions: 0, texts: ['then update the docs'] }, { beforeOptions: 0, texts: [] }]);
	});

	test('a reconnecting window\'s drafts are sent again with a new version', async () => {
		const store = disposables.add(new DisposableStore());
		const hub = store.add(new CopilotNextActionPredictionHub());
		const session = new FakeSession();
		const { bridge } = createBridge(session);
		store.add(hub.register(bridge));
		const presence = sharingPresence;
		hub.updatePresence('w', [presence]);
		hub.updateInput(CHAT, 'w', { kind: 'composer', text: 'half a thought' });
		hub.clientDisconnected('w');
		assert.deepStrictEqual(session.inputs.at(-1)?.length, 0);
		hub.updatePresence('w', [presence]);
		hub.updateInput(CHAT, 'w', { kind: 'composer', text: 'half a thought' });
		const [typed, dropped, resent] = session.inputs.filter(i => i.inputId === 'ahp-draft:w');
		assert.deepStrictEqual([typed.length, dropped.length, resent.length, resent.text, resent.focused], [14, 0, 14, 'half a thought', true]);
		assert.ok(resent.version > dropped.version);
	});

	test('the composer\'s draft is the chat\'s: a window that typed before holds what another window typed since', () => {
		const store = disposables.add(new DisposableStore());
		const hub = store.add(new CopilotNextActionPredictionHub());
		const session = new FakeSession();
		const { bridge } = createBridge(session);
		store.add(hub.register(bridge));
		const away = { ...sharingPresence, clientFocused: false, inputFocused: false };
		hub.updatePresence('b', [sharingPresence]);
		hub.updateInput(CHAT, 'b', { kind: 'composer', text: 'Thanks. Next, please' });
		hub.updatePresence('b', [away]);
		hub.updatePresence('a', [sharingPresence]);
		hub.updateInput(CHAT, 'a', { kind: 'composer', text: 'Please now create' });
		hub.updatePresence('a', [away]);
		const count = session.inputs.length;
		// Window b takes focus without typing: its composer shows the draft window a typed.
		hub.updatePresence('b', [sharingPresence]);
		assert.deepStrictEqual(session.inputs.slice(count).map(i => [i.inputId, i.focused, i.text]), [['ahp-draft:b', true, 'Please now create']]);
		// Cleared in one window, it is cleared in both.
		hub.updateInput(CHAT, 'b', { kind: 'composer', text: '' });
		assert.deepStrictEqual(session.inputs.slice(-2).map(i => [i.inputId, i.length]), [['ahp-draft:a', 0], ['ahp-draft:b', 0]]);
	});

	test('offers enabled by another client can be shown and reported without sharing other sessions', async () => {
		const store = disposables.add(new DisposableStore());
		const hub = store.add(new CopilotNextActionPredictionHub());
		const session = new FakeSession();
		const { bridge, changed, published } = createBridge(session, { shareClientData: false });
		store.add(hub.register(bridge));
		bridge.start();
		// Another client enabled suggestions without granting this client data sharing.
		changed.fire({ epoch: 1, revision: 1, suggestions: [suggestion('r')] });
		assert.deepStrictEqual(published.at(-1)?.suggestions.map(s => s.id), ['r']);
		bridge.report({ suggestionId: 'r', action: 'shown' });
		let title = 'before';
		const listed = (title: string) => [{ id: `claude:/${title}`, title, updatedAt: 1, turns: [{ at: 1, userMessage: title }] }];
		hub.reportSessions(async () => listed(title));
		await timeout(0);
		title = 'allowed';
		bridge.setShareClientData(true);
		await bridge.updateOptions({ enabled: true });
		await timeout(0);
		bridge.setShareClientData(false);
		title = 'after';
		hub.reportSessions(async () => listed(title));
		await timeout(0);
		bridge.setShareClientData(true);
		bridge.setShareClientData(false);
		// Revoking sharing has the runtime forget the sessions it was told of, once.
		assert.deepStrictEqual({ reports: session.reports.length, sessions: session.sessions }, { reports: 1, sessions: [{ sessions: listed('allowed') }, { sessions: [] }] });
	});

	test('a request for a suggestion reaches the runtime once it has every input sent before it, and its options', async () => {
		const session = new FakeSession();
		// The options update that turns Next Action Prediction on, still on its way.
		const enabled = new DeferredPromise<void>();
		const { bridge } = createBridge(session, { optionsApplied: () => enabled.p });
		bridge.start();
		bridge.updatePresence('w', sharingPresence);
		const applied = new DeferredPromise<void>();
		session.inputResult = applied.p;
		bridge.updateInput('w', { kind: 'composer', text: 'then update the' });
		// A later input the runtime answers first: the request still waits for the earlier one.
		session.inputResult = Promise.resolve();
		bridge.updateInput('w', { kind: 'composer', text: 'then update the docs' });
		const outcome = bridge.suggest();
		await timeout(0);
		const before = session.suggests;
		await applied.complete();
		await timeout(0);
		const inputsApplied = session.suggests;
		await enabled.complete();
		assert.deepStrictEqual({ before, inputsApplied, outcome: await outcome, after: session.suggests }, { before: 0, inputsApplied: 0, outcome: { outcome: 'produced', suggestionId: 'p' }, after: 1 });
	});

	test('input shared before the update that turns Next Action Prediction on lands is sent again once it does, as the runtime refused it', async () => {
		const session = new FakeSession();
		const { bridge } = createBridge(session);
		bridge.start();
		bridge.updatePresence('w', sharingPresence);
		bridge.updateInput('w', { kind: 'composer', text: 'then update the docs' });
		const sent = session.inputs.length;
		await bridge.updateOptions({ suggestReplies: false });
		const afterOther = session.inputs.length;
		await bridge.updateOptions({ enabled: true });
		const resent = session.inputs.slice(sent).map(i => [i.text, i.focused, i.version > session.inputs[sent - 1].version]);
		assert.deepStrictEqual({ afterOther: afterOther - sent, resent }, { afterOther: 0, resent: [['then update the docs', true, true]] });
	});

	test('a suggestion waiting for the update that turns Next Action Prediction on reaches the runtime after the input that update sends again', async () => {
		const session = new FakeSession();
		let enabling: Promise<unknown> = Promise.resolve();
		const { bridge } = createBridge(session, { optionsApplied: () => enabling });
		bridge.start();
		bridge.updatePresence('w', sharingPresence);
		bridge.updateInput('w', { kind: 'composer', text: 'then update the docs' });
		const written = new DeferredPromise<void>();
		session.inputResult = written.p;
		enabling = bridge.updateOptions({ enabled: true });
		const outcome = bridge.suggest();
		await timeout(0);
		const before = session.suggests;
		await written.complete();
		await outcome;
		assert.deepStrictEqual({ before, after: session.suggests }, { before: 0, after: 1 });
	});

	test('revoking sharing clears existing text without waiting for the SDK option write to succeed', async () => {
		const session = new FakeSession();
		const { bridge } = createBridge(session);
		bridge.start();
		bridge.updatePresence('w', sharingPresence);
		bridge.updateInput('w', { kind: 'composer', text: 'typing' });
		assert.deepStrictEqual({ length: session.inputs.at(-1)?.length, text: session.inputs.at(-1)?.text }, { length: 6, text: 'typing' });
		const write = new DeferredPromise<{ success: boolean }>();
		session.updateResult = write.p;
		const updating = bridge.updateOptions({ enabled: false });
		bridge.setShareClientData(false);
		assert.deepStrictEqual({ length: session.inputs.at(-1)?.length, text: session.inputs.at(-1)?.text }, { length: 0, text: undefined });
		const count = session.inputs.length;
		bridge.updateInput('w', { kind: 'composer', text: 'typing more' });
		await write.complete({ success: false });
		assert.strictEqual(await updating, false);
		bridge.updatePresence('w', undefined);
		assert.strictEqual(session.inputs.length, count);
	});

	test('a settled request\'s answer boxes are dropped without a word, as the runtime drops them; the composer stays', async () => {
		const session = new FakeSession();
		const { bridge } = createBridge(session);
		bridge.start();
		bridge.linkRequest('rt-1', 'ahp-1', 'elicitation', ['color']);
		bridge.linkRequest('rt-2', 'ahp-2', 'elicitation', ['size']);
		bridge.updatePresence('w', sharingPresence);
		bridge.updateInput('w', { kind: 'composer', text: 'later' });
		bridge.updateInput('w', { kind: 'answer', requestId: 'ahp-1', questionId: 'color', text: 'blue, the darker one' });
		bridge.updateInput('w', { kind: 'answer', requestId: 'ahp-2', questionId: 'size', text: 'large' });
		const count = session.inputs.length;
		bridge.settleRequest('rt-1');
		bridge.settleRequest('rt-unknown');
		assert.strictEqual(session.inputs.length, count);
		bridge.updateInput('w', { kind: 'answer', requestId: 'ahp-1', questionId: 'color', text: 'stale' });
		assert.strictEqual(session.inputs.length, count);
		// Gone: a focus change sends the inputs that are left.
		bridge.updatePresence('w', { ...sharingPresence, focusedAnswer: { requestId: 'ahp-2', question: 0 }, inputFocused: false });
		assert.deepStrictEqual(session.inputs.slice(count).map(i => [i.requestId ?? 'composer', i.focused]), [['composer', false], ['rt-2', true]]);
	});

	test('a question\'s answer box outside a form and the plan review\'s feedback box report no field, so the runtime keeps their words', () => {
		const session = new FakeSession();
		const { bridge } = createBridge(session);
		bridge.linkRequest('rt-1', 'ahp-1', 'user_input', ['answer']);
		bridge.linkRequest('rt-2', 'ahp-2', 'exit_plan_mode', ['feedback']);
		bridge.linkRequest('rt-3', 'ahp-3', 'elicitation', ['color']);
		for (const [requestId, questionId] of [['ahp-1', 'answer'], ['ahp-2', 'feedback'], ['ahp-3', 'color']]) {
			bridge.updatePresence('w', { ...sharingPresence, inputFocused: false, focusedAnswer: { requestId, question: 0 } });
			bridge.updateInput('w', { kind: 'answer', requestId, questionId, text: 'go on' });
		}
		assert.deepStrictEqual(session.inputs.filter(i => i.text).map(i => [i.requestId, i.questionId]), [['rt-1', undefined], ['rt-2', undefined], ['rt-3', 'color']]);
	});

	test('each input reports its own focus, and only the focused one carries its text: the composer, or the answer box its window focused', () => {
		const session = new FakeSession();
		const { bridge } = createBridge(session);
		bridge.linkRequest('rt-1', 'ahp-1', 'elicitation', ['color', 'size']);
		bridge.updatePresence('w', { ...sharingPresence, inputFocused: false, focusedAnswer: { requestId: 'ahp-1', question: 1 } });
		bridge.updateInput('w', { kind: 'composer', text: 'later' });
		bridge.updateInput('w', { kind: 'answer', requestId: 'ahp-1', questionId: 'color', text: 'blue' });
		bridge.updateInput('w', { kind: 'answer', requestId: 'ahp-1', questionId: 'size', text: 'large' });
		const focus = () => session.inputs.map(i => [i.questionId ?? 'composer', i.focused, i.text]);
		assert.deepStrictEqual(focus(), [['composer', false, undefined], ['color', false, undefined], ['size', true, 'large']]);
		const count = session.inputs.length;
		// Back in the composer: both inputs whose focus changed are sent again at once.
		bridge.updatePresence('w', sharingPresence);
		assert.deepStrictEqual(focus().slice(count), [['composer', true, 'later'], ['size', false, undefined]]);
		// A window without focus has no focused input.
		bridge.updatePresence('w', { ...sharingPresence, clientFocused: false });
		assert.deepStrictEqual(focus().slice(count + 2), [['composer', false, undefined]]);
	});

	test('a composer line that is a slash command or a shell line is sent unfocused, without its text, also once presence changes', () => {
		const session = new FakeSession();
		const { bridge } = createBridge(session);
		bridge.updatePresence('w', sharingPresence);
		const sent = () => session.inputs.map(i => [i.focused, i.text, i.length]);
		for (const text of ['/compact', '  !ls -la', 'tidy up', '/clear']) {
			bridge.updateInput('w', { kind: 'composer', text });
		}
		bridge.updatePresence('w', sharingPresence);
		assert.deepStrictEqual(sent(), [[false, undefined, 8], [false, undefined, 9], [true, 'tidy up', 7], [false, undefined, 6]]);
	});

	test('an answer box\'s unsent text is read as an answer\'s text: words and numbers, never a pick', () => {
		const draft = (value: Parameters<typeof answerText>[0]) => answerText(value);
		assert.deepStrictEqual([
			draft({ state: ChatInputAnswerState.Draft, value: { kind: ChatInputAnswerValueKind.Text, value: 'blue' } }),
			draft({ state: ChatInputAnswerState.Draft, value: { kind: ChatInputAnswerValueKind.Number, value: 42 } }),
			draft({ state: ChatInputAnswerState.Draft, value: { kind: ChatInputAnswerValueKind.Selected, value: 'red' } }),
			draft({ state: ChatInputAnswerState.Draft, value: { kind: ChatInputAnswerValueKind.Selected, value: 'red', freeformValues: ['but darker'] } }),
			draft({ state: ChatInputAnswerState.Draft, value: { kind: ChatInputAnswerValueKind.SelectedMany, value: ['a', 'b'] } }),
			draft({ state: ChatInputAnswerState.Draft, value: { kind: ChatInputAnswerValueKind.Boolean, value: true } }),
			draft(undefined),
		], ['blue', '42', '', 'but darker', '', '', '']);
	});

	test('a deleted chat is no longer listed as released', async () => {
		const store = disposables.add(new DisposableStore());
		const hub = store.add(new CopilotNextActionPredictionHub());
		const first = createBridge(new FakeSession()).bridge;
		first.start();
		hub.register(first).dispose();
		assert.strictEqual(hub.snapshots().length, 1);
		hub.forgetChat(CHAT);
		assert.deepStrictEqual(hub.snapshots(), []);
		// Deleted while its session still runs: the session's teardown leaves nothing behind.
		const second = createBridge(new FakeSession()).bridge;
		second.start();
		const registration = hub.register(second);
		hub.forgetChat(CHAT);
		registration.dispose();
		assert.deepStrictEqual(hub.snapshots(), []);
	});

	test('the hub lists released chats as served, still offering their last reply, until they resume or it is turned off', async () => {
		const store = disposables.add(new DisposableStore());
		const hub = store.add(new CopilotNextActionPredictionHub());
		const { bridge, changed } = createBridge(new FakeSession());
		bridge.start();
		const registration = hub.register(bridge);
		changed.fire({ epoch: 2, revision: 3, suggestions: [suggestion('r'), suggestion('s', { kind: 'steer' })] });
		const published: IAgentNextActionPredictionChange[] = [];
		store.add(hub.onDidChange(c => published.push(c)));
		registration.dispose();
		// The same (epoch, revision), published again, so that the windows take it: only a reply outlives the session.
		const released = { chat: CHAT.toString(), epoch: 2, revision: 3, suggestions: [{ id: 'r', kind: 'reply', text: 'text r' }], served: true, kept: true };
		assert.deepStrictEqual(published, [released]);
		assert.deepStrictEqual(hub.snapshots(), [released]);

		// Turning Next Action Prediction off stops serving it, once, with nothing on offer.
		hub.stopServingReleased();
		hub.stopServingReleased();
		assert.deepStrictEqual(published.slice(1).map(c => ({ chat: c.chat, served: c.served, suggestions: c.suggestions })), [{ chat: CHAT.toString(), served: false, suggestions: [] }]);
		assert.deepStrictEqual(hub.snapshots(), []);
	});

	test('a released chat keeps only what the user took of it, not its runtime session, and nothing when it offers nothing', () => {
		const hub = disposables.add(new CopilotNextActionPredictionHub());
		const release = (chat: string, suggestions: NextActionSuggestion[], take?: string) => {
			const { bridge, changed } = createBridge(new FakeSession(), { chat: URI.parse(chat) });
			bridge.start();
			const registration = hub.register(bridge);
			changed.fire({ epoch: 1, revision: 1, suggestions });
			if (take) {
				bridge.report({ suggestionId: take, action: 'accepted' });
			}
			registration.dispose();
		};
		release('ahp-chat:/kept', [suggestion('r')], 'r');
		release('ahp-chat:/empty', []);
		assert.deepStrictEqual([...(hub as unknown as { readonly _carried: Map<unknown, unknown> })._carried.values()], [{ taken: { id: 'r' }, reports: [], requests: [] }]);
	});

	test('the host forgets what it keeps of a released chat once it evicts the chat, never of one a runtime session runs', () => {
		const hub = disposables.add(new CopilotNextActionPredictionHub());
		const agent = new class extends mock<IAgent>() { override readonly nextActionPrediction = hub; }();
		const providers = new class extends mock<IAgentHostProviderService>() {
			override readonly onDidRegisterProvider = Event.None;
			override getProviders() { return [agent]; }
		}();
		const unregistered = disposables.add(new Emitter<{ readonly chat: string }>());
		const ownership = new class extends mock<IAgentHostChatOwnershipService>() {
			override getChatOwner() { return undefined; }
			override findRetainedChatOwner() { return undefined; }
		}();
		disposables.add(new AgentServiceNextActionPrediction(providers, ownership, { ...noSessions, onDidUnregisterChat: unregistered.event }));
		const released = createBridge(new FakeSession(), { chat: URI.parse('ahp-chat:/released') });
		released.bridge.start();
		const registration = hub.register(released.bridge);
		released.changed.fire({ epoch: 1, revision: 1, suggestions: [suggestion('r')] });
		registration.dispose();
		const live = createBridge(new FakeSession(), { chat: URI.parse('ahp-chat:/live') });
		live.bridge.start();
		disposables.add(hub.register(live.bridge));
		unregistered.fire({ chat: 'ahp-chat:/released' });
		unregistered.fire({ chat: 'ahp-chat:/live' });
		assert.deepStrictEqual(hub.snapshots().map(c => c.chat), ['ahp-chat:/live']);
	});

	test('a kept reply survives a host restart, offered again on its chat\'s channel with its id, until it is sent', async () => {
		const chat = URI.parse('ahp-chat:/kept');
		const metadata = new Map<string, string>();
		const startHost = () => {
			const store = disposables.add(new DisposableStore());
			const hub = store.add(new CopilotNextActionPredictionHub());
			const agent = upcastPartial<IAgent>({ nextActionPrediction: hub });
			const ownership = upcastPartial<IAgentHostChatOwnershipService>({ getChatOwner: () => 'ahp-session:/s', findRetainedChatOwner: () => undefined, resolveChatStorageResource: session => session });
			const coordinator = store.add(new AgentServiceNextActionPrediction(upcastPartial<IAgentHostProviderService>({ getProviders: () => [agent], onDidRegisterProvider: Event.None, getProviderForSession: () => agent }), ownership, noSessions));
			const contribution = store.add(new NextActionPredictionContribution(createMementoContext().context, coordinator, ownership,
				upcastPartial<IAgentHostSessionStateStore>({ writeMetadata: async (_session, _storage, values) => Object.entries(values).forEach(([key, value]) => value === null ? metadata.delete(key) : metadata.set(key, value)) }),
				upcastPartial<ISessionDataService>({ tryOpenDatabase: async () => ({ object: upcastPartial<ISessionDatabase>({ getMetadata: async key => metadata.get(key) }), dispose: () => { } }) }),
				upcastPartial<AgentHostStateManager>({ isIdleProvisionalSession: () => false }),
				new NullLogService()));
			return { store, hub, contribution };
		};
		const before = startHost();
		const released = createBridge(new FakeSession(), { chat });
		released.bridge.start();
		const registration = before.hub.register(released.bridge);
		released.changed.fire({ epoch: 2, revision: 3, suggestions: [suggestion('r'), suggestion('s', { kind: 'steer' })] });
		registration.dispose();
		before.store.dispose();

		const after = startHost();
		await after.contribution.onHydrateChat({ session: 'ahp-session:/s', chat: chat.toString(), isDefaultChat: true, storageResource: 'ahp-session:/s' }, {});
		const channels = new NextActionPredictionChannelProvider({ onDidChange: Event.None, snapshots: () => after.hub.snapshots().map(c => ({ ...c, session: 'ahp-session:/s' })), report: () => { }, suggest: async () => ({ reason: 'ineligible' }), updatePresence: () => { }, clientDisconnected: () => { } });
		const opened = channels.open(nextActionPredictionChannel(chat.toString()), 'w');
		const offered = (opened.state as IAgentHostNextActionPredictionSnapshot).suggestions.map(s => s.id);
		opened.dispose();
		// The chat resumes and offers it until the user sends it.
		const resumed = createBridge(new FakeSession(), { chat });
		after.store.add(after.hub.register(resumed.bridge));
		resumed.bridge.start();
		const resumedWith = after.hub.snapshots().flatMap(c => c.suggestions.map(s => s.id));
		resumed.bridge.messageRecorded('m1');

		assert.deepStrictEqual({ offered, resumedWith, sent: after.hub.snapshots().flatMap(c => c.suggestions), persisted: [...metadata.keys()] }, { offered: ['r'], resumedWith: ['r'], sent: [], persisted: [] });
	});

	test('the reply the user took is marked taken for the windows, also in the kept reply a restarted host offers, and once the runtime offers it again', () => {
		const store = disposables.add(new DisposableStore());
		const hub = store.add(new CopilotNextActionPredictionHub());
		const first = createBridge(new FakeSession());
		first.bridge.start();
		const registration = hub.register(first.bridge);
		first.changed.fire({ epoch: 1, revision: 1, suggestions: [suggestion('r'), suggestion('s', { kind: 'steer' })] });
		hub.report(CHAT, { suggestionId: 'r', action: 'accepted' });
		const live = first.bridge.snapshot().suggestions.filter(s => s.taken).map(s => s.id);
		registration.dispose();
		const kept = hub.snapshots()[0];

		const restarted = store.add(new CopilotNextActionPredictionHub());
		restarted.restoreKept(kept);
		const resumed = createBridge(new FakeSession());
		store.add(restarted.register(resumed.bridge));
		resumed.bridge.start();
		resumed.changed.fire({ epoch: 2, revision: 0, suggestions: [suggestion('r')] });
		const taken = { id: 'r', kind: 'reply', text: 'text r', taken: true };
		assert.deepStrictEqual([live, kept.suggestions, resumed.bridge.snapshot().suggestions], [['r'], [taken], [taken]]);
	});

	test('a kept reply the user takes while its chat is released is marked taken, also in what the host keeps', () => {
		const store = disposables.add(new DisposableStore());
		const hub = store.add(new CopilotNextActionPredictionHub());
		const { bridge, changed } = createBridge(new FakeSession());
		bridge.start();
		const registration = hub.register(bridge);
		changed.fire({ epoch: 2, revision: 3, suggestions: [suggestion('r')] });
		registration.dispose();
		const published: IAgentNextActionPredictionChange[] = [];
		store.add(hub.onDidChange(c => published.push(c)));
		hub.report(CHAT, { suggestionId: 'r', action: 'accepted' });
		hub.report(CHAT, { suggestionId: 'r', action: 'accepted' });
		const taken = [{ id: 'r', kind: 'reply', text: 'text r', taken: true }];
		assert.deepStrictEqual([published.map(c => [c.kept, c.suggestions]), hub.snapshots().map(c => c.suggestions)], [[[true, taken]], [taken]]);
	});

	test('a steer the user takes is published to the windows at once, marked taken', () => {
		const { bridge, changed, published } = createBridge(new FakeSession());
		bridge.start();
		changed.fire({ epoch: 1, revision: 1, suggestions: [suggestion('s', { kind: 'steer' })] });
		published.length = 0;
		bridge.report({ suggestionId: 's', action: 'accepted' });
		bridge.report({ suggestionId: 's', action: 'accepted' });
		assert.deepStrictEqual(published.map(c => c.suggestions), [[{ id: 's', kind: 'steer', text: 'text s', taken: true }]]);
	});

	test('a kept reply restored while Next Action Prediction is off waits until it is turned on, unless its chat resumes first', () => {
		const store = disposables.add(new DisposableStore());
		const hub = store.add(new CopilotNextActionPredictionHub());
		const published: IAgentNextActionPredictionChange[] = [];
		store.add(hub.onDidChange(c => published.push(c)));
		const kept = (chat: URI): IAgentNextActionPredictionChange => ({ chat: chat.toString(), epoch: 2, revision: 3, suggestions: [{ id: 'r', kind: 'reply', text: 'text r' }], served: true, kept: true });
		const other = URI.parse('ahp-chat:/resumed');
		hub.setEnabled(false);
		hub.restoreKept(kept(CHAT));
		hub.restoreKept(kept(other));
		const whileOff = [published.length, hub.snapshots().length];
		// The other chat resumes before it is turned on: its runtime session offers its own.
		store.add(hub.register(createBridge(new FakeSession(), { chat: other }).bridge));
		hub.setEnabled(true);
		assert.deepStrictEqual({ whileOff, published }, { whileOff: [0, 0], published: [kept(CHAT)] });
	});

	test('a take reported before the runtime session took the options reaches its replacement once, in order, without holding up the options', async () => {
		const received = [];
		for (const recordedFirst of [false, true]) {
			const store = disposables.add(new DisposableStore());
			const hub = store.add(new CopilotNextActionPredictionHub());
			const replaced = createBridge(new FakeSession(), { installed: false });
			const registration = hub.register(replaced.bridge);
			replaced.changed.fire({ epoch: 1, revision: 1, suggestions: [suggestion('r')] });
			hub.report(CHAT, { suggestionId: 'r', action: 'accepted' });
			if (recordedFirst) {
				replaced.bridge.messageRecorded('m');
			}
			replaced.bridge.beforeSend({ id: 'r' });
			replaced.bridge.sent({ id: 'r' }, 'm');
			if (!recordedFirst) {
				replaced.bridge.messageRecorded('m');
			}
			// The runtime moved on: no suggestion or take is left to keep.
			replaced.changed.fire({ epoch: 1, revision: 2, suggestions: [] });
			registration.dispose();
			replaced.bridge.dispose();
			const session = new FakeSession();
			const unanswered = new DeferredPromise<void>();
			session.reportResult = unanswered.p;
			const { bridge } = createBridge(session, { installed: false });
			store.add(hub.register(bridge));
			const installed = await raceTimeout(bridge.updateOptions({ enabled: true }), 100);
			received.push({ installed, reports: session.reports });
			unanswered.complete();
		}
		const reports = [{ suggestionId: 'r', action: 'accepted' }, { suggestionId: 'r', action: 'applied', messageId: 'm', suggestedText: 'text r' }];
		assert.deepStrictEqual(received, [{ installed: true, reports }, { installed: true, reports }]);
	});

	test('a resumed session offers the released reply, with its take and what the user did with it meanwhile, until the chat moves on or the runtime offers its own', () => {
		const store = disposables.add(new DisposableStore());
		const hub = store.add(new CopilotNextActionPredictionHub());
		const resume = () => {
			const session = new FakeSession();
			const resumed = createBridge(session);
			const registration = store.add(hub.register(resumed.bridge));
			resumed.bridge.start();
			return { session, registration, ...resumed, ids: () => resumed.bridge.snapshot().suggestions.map(s => s.id) };
		};
		const first = createBridge(new FakeSession());
		first.bridge.start();
		const registration = hub.register(first.bridge);
		first.changed.fire({ epoch: 2, revision: 3, suggestions: [suggestion('r')] });
		hub.report(CHAT, { suggestionId: 'r', action: 'accepted' });
		registration.dispose();
		hub.report(CHAT, { suggestionId: 'r', action: 'shown' });

		const second = resume();
		second.changed.fire({ epoch: 5, revision: 0, suggestions: [] });
		second.bridge.beforeSend({ id: 'r' });
		assert.deepStrictEqual([second.ids(), second.session.reports], [['r'], [{ suggestionId: 'r', action: 'shown' }]]);
		second.bridge.messageRecorded('m1');
		assert.deepStrictEqual([second.ids(), second.published.at(-1)?.suggestions], [[], []]);

		second.changed.fire({ epoch: 5, revision: 1, suggestions: [suggestion('r2')] });
		second.registration.dispose();
		const third = resume();
		third.changed.fire({ epoch: 9, revision: 0, suggestions: [suggestion('own')] });
		third.changed.fire({ epoch: 9, revision: 1, suggestions: [] });
		assert.deepStrictEqual(third.published.map(c => c.suggestions.map(s => s.id)), [['r2'], ['own'], []]);
	});

	test('the windows learn that a released chat is no longer served after its session was evicted', async () => {
		const store = disposables.add(new DisposableStore());
		const hub = store.add(new CopilotNextActionPredictionHub());
		const provider = new class extends mock<IAgent>() { override readonly nextActionPrediction = hub; }();
		const wrongProvider = new class extends mock<IAgent>() { override readonly nextActionPrediction = store.add(new CopilotNextActionPredictionHub()); }();
		const providers = new class extends mock<IAgentHostProviderService>() {
			override readonly onDidRegisterProvider = Event.None;
			override getProviders() { return [wrongProvider, provider]; }
			override getProviderForChat() { return wrongProvider; }
		}();
		// An evicted session's chat is no longer registered; only its retained summary knows the owner.
		const ownership = new class extends mock<IAgentHostChatOwnershipService>() {
			override getChatOwner() { return undefined; }
			override findRetainedChatOwner(chat: string) { return chat === CHAT.toString() ? 'ahp-session:/s1' : undefined; }
		}();
		const service = store.add(new AgentServiceNextActionPrediction(providers, ownership, noSessions));
		const { bridge } = createBridge(new FakeSession());
		bridge.start();
		hub.register(bridge).dispose();
		assert.deepStrictEqual(service.snapshots().map(c => ({ session: c.session, served: c.served })), [{ session: 'ahp-session:/s1', served: true }]);
		const published: IAgentHostNextActionPredictionSnapshot[] = [];
		store.add(service.onDidChange(c => published.push(c)));
		hub.stopServingReleased();
		assert.deepStrictEqual(published.map(c => ({ chat: c.chat, session: c.session, served: c.served })), [{ chat: CHAT.toString(), session: 'ahp-session:/s1', served: false }]);
	});

	test('the host reports its sessions the runtime doesn\'t run, by URI, with the first and latest turns it held, never another host\'s', async () => {
		const store = disposables.add(new DisposableStore());
		let read: (() => Promise<readonly IAgentHostNextActionReportedSession[]>) | undefined;
		const copilot = new class extends mock<IAgent>() {
			override readonly nextActionPrediction = new class extends mock<IAgentNextActionPrediction>() {
				override readonly onDidChange = Event.None;
				override reportSessions(r: typeof read) { read = r; }
			}();
		}();
		const claude = new class extends mock<IAgent>() { }();
		const providers = new class extends mock<IAgentHostProviderService>() {
			override readonly onDidRegisterProvider = Event.None;
			override getProviders() { return [copilot, claude]; }
			override getProviderForSession(session: URI | string) { return ({ copilot, claude } as Record<string, IAgent | undefined>)[URI.parse(session.toString()).scheme]; }
		}();
		const now = Date.now();
		const session = (id: string, modifiedTime = now, _meta?: IAgentSessionMetadata['_meta']): IAgentSessionMetadata => ({ session: URI.parse(id), startTime: 0, modifiedTime, summary: id, _meta });
		const turn = (id: string, kind = MessageKind.User, reply?: string): Turn => ({
			id, startedAt: new Date(5).toISOString(), message: { text: id, origin: { kind } }, usage: undefined, state: TurnState.Complete,
			responseParts: reply ? [{ kind: ResponsePartKind.Markdown, id: 'm', content: reply }] : [],
		});
		const held = new Map([
			['claude:/a', [turn('a1', MessageKind.User, 'done a1'), turn('a2'), turn('a3', MessageKind.Automation, 'done a3'), turn('a4'), turn('a5'), turn('a6', MessageKind.User, 'done a6')]],
			['claude:/b', [turn('b1')]],
		]);
		const changed = store.add(new Emitter<{ session: string }>());
		store.add(new AgentServiceNextActionPrediction(providers, new class extends mock<IAgentHostChatOwnershipService>() { }(), {
			onDidChange: changed.event,
			// A session with no agent in this host, such as another host's, is never reported.
			list: async () => [session('claude:/a', now, withSessionGitState(undefined, { branchName: 'main', githubOwner: 'o', githubRepo: 'r' })), session('claude:/b'), session('claude:/c'), session('claude:/old', now - 8 * 86_400_000), session('copilot:/own'), session('remote:/x')],
			turns: s => held.get(s),
			draft: () => undefined,
			onDidUnregisterChat: Event.None,
		}));
		// The host lets a session go after it changed: it reports what the session last held, and never loads it.
		changed.fire({ session: 'claude:/a' });
		held.delete('claude:/a');
		assert.deepStrictEqual(await read!(), [
			{ id: 'claude:/a', title: 'claude:/a', updatedAt: now, repository: 'o/r', branch: 'main', turns: [{ at: 5, userMessage: 'a1', assistantResponse: 'done a1' }, { at: 5, userMessage: 'a4' }, { at: 5, userMessage: 'a5' }, { at: 5, userMessage: 'a6', assistantResponse: 'done a6' }] },
			{ id: 'claude:/b', title: 'claude:/b', updatedAt: now, turns: [{ at: 5, userMessage: 'b1' }] },
			{ id: 'claude:/c', title: 'claude:/c', updatedAt: now, turns: [] },
		]);
	});

	test('the notifier falls back to the most recently focused window', async () => {
		const store = disposables.add(new DisposableStore());
		const hub = store.add(new CopilotNextActionPredictionHub());
		const session = new FakeSession();
		const { bridge, changed, published } = createBridge(session);
		store.add(hub.register(bridge));
		bridge.start();
		// Neither window has had focus with the chat on screen.
		hub.updatePresence('a', [{ chat: CHAT.toString(), clientFocused: false, sessionVisible: false, inputFocused: false }]);
		hub.updatePresence('b', [{ chat: CHAT.toString(), clientFocused: true, sessionVisible: false, inputFocused: false }]);
		changed.fire({ epoch: 1, revision: 1, suggestions: [suggestion('s', { kind: 'steer' })] });
		assert.strictEqual(published.at(-1)?.notifier, 'b');
		// A window that had focus with it wins.
		hub.updatePresence('a', [{ chat: CHAT.toString(), clientFocused: true, sessionVisible: true, inputFocused: false }]);
		changed.fire({ epoch: 1, revision: 2, suggestions: [suggestion('s2', { kind: 'steer' })] });
		assert.strictEqual(published.at(-1)?.notifier, 'a');
	});

	test('the notifier is one of the windows that show the chat, never another chat\'s', async () => {
		const store = disposables.add(new DisposableStore());
		const hub = store.add(new CopilotNextActionPredictionHub());
		const other = URI.parse('agent-host-chat:/other');
		const { bridge, changed, published } = createBridge(new FakeSession());
		const otherBridge = createBridge(new FakeSession(), { chat: other }).bridge;
		store.add(hub.register(bridge));
		store.add(hub.register(otherBridge));
		bridge.start();
		hub.updatePresence('a', [{ chat: CHAT.toString(), clientFocused: false, sessionVisible: false, inputFocused: false }]);
		// Window b is the most recently focused, but doesn't show this chat.
		hub.updatePresence('b', [{ chat: other.toString(), clientFocused: true, sessionVisible: false, inputFocused: false }]);
		changed.fire({ epoch: 1, revision: 1, suggestions: [suggestion('s', { kind: 'steer' })] });
		assert.strictEqual(published.at(-1)?.notifier, 'a');
		hub.updatePresence('c', [{ chat: CHAT.toString(), clientFocused: false, sessionVisible: false, inputFocused: false }]);
		hub.updatePresence('a', [{ chat: CHAT.toString(), clientFocused: true, sessionVisible: false, inputFocused: false }]);
		changed.fire({ epoch: 1, revision: 2, suggestions: [suggestion('s2', { kind: 'steer' })] });
		assert.strictEqual(published.at(-1)?.notifier, 'a');
	});

	test('maps runtime request ids to the host\'s both ways', async () => {
		const session = new FakeSession();
		const { bridge, changed, published } = createBridge(session);
		bridge.start();
		bridge.linkRequest('rt-1', 'ahp-1', 'elicitation', ['color', 'size']);
		changed.fire({
			epoch: 1, revision: 1, suggestions: [suggestion('r', {
				answers: { requestId: 'rt-1', fields: [{ field: 'size', selectedOptions: ['L'] }] },
			})],
		});
		assert.deepStrictEqual(published.at(-1)?.suggestions[0].answers, { request: 'elicitation', requestId: 'ahp-1', fields: [{ field: 'size', selectedOptions: ['L'] }], questionIds: ['color', 'size'] });

		bridge.report({ suggestionId: 'r', action: 'applied', requestId: 'ahp-1' });
		bridge.report({ suggestionId: 'r', action: 'shown', requestId: 'ahp-1' });
		bridge.answerRecorded('rt-2');
		bridge.answerRecorded('rt-1');
		bridge.answerRecorded('rt-1');
		assert.deepStrictEqual(session.reports, [
			{ suggestionId: 'r', action: 'shown' },
			{ suggestionId: 'r', action: 'applied', requestId: 'rt-1', suggestedText: 'text r' },
		]);

		bridge.updatePresence('client-a', sharingPresence);
		bridge.updateInput('client-a', { kind: 'answer', requestId: 'ahp-1', questionId: 'color', text: 'blu' });
		assert.deepStrictEqual(session.inputs.at(-1), { inputId: 'ahp-answer:client-a:rt-1:color', version: session.inputs.at(-1)!.version, requestId: 'rt-1', questionId: 'color', length: 3, focused: false }, 'an unfocused box keeps its text local');
	});

	test('a send from a suggestion reports its take first, once; it is applied once recorded', () => {
		const session = new FakeSession();
		const { bridge } = createBridge(session);
		bridge.beforeSend(undefined);
		bridge.beforeSend({ id: 'r' });
		bridge.report({ suggestionId: 's', action: 'accepted' });
		bridge.beforeSend({ id: 's' });
		// The runtime gives the next message the take, so a send in between uses it up.
		bridge.report({ suggestionId: 's2', action: 'accepted' });
		bridge.beforeSend(undefined);
		bridge.beforeSend({ id: 's2' });
		assert.deepStrictEqual(session.reports.map(r => r.suggestionId), ['r', 's', 's2', 's2']);
		const count = session.reports.length;
		bridge.sent({ id: 'r' }, 'm1');
		bridge.messageRecorded('m0');
		bridge.messageRecorded('m1');
		bridge.messageRecorded('m2');
		bridge.sent({ id: 's' }, 'm2');
		bridge.sent(undefined, 'm3');
		bridge.messageRecorded('m3');
		assert.deepStrictEqual(session.reports.slice(count), [
			{ suggestionId: 'r', action: 'applied', messageId: 'm1' },
			{ suggestionId: 's', action: 'applied', messageId: 'm2' },
		]);
	});

	test('a send an older window marks as exactly a suggestion\'s words, untaken, applies nothing', () => {
		const session = new FakeSession();
		const { bridge, changed } = createBridge(session);
		bridge.start();
		changed.fire({ epoch: 1, revision: 1, suggestions: [suggestion('r')] });
		const take = readNextActionSuggestion({ [NextActionSuggestionIdMetaKey]: 'r', [NextActionSuggestionIdenticalMetaKey]: true });
		bridge.beforeSend(take);
		bridge.sent(take, 'm1');
		bridge.messageRecorded('m1');
		assert.deepStrictEqual({ take, reports: session.reports }, { take: undefined, reports: [] });
	});

	test('a kept reply the user dismisses is no longer offered, whether its session is released or resumed', () => {
		const store = disposables.add(new DisposableStore());
		const hub = store.add(new CopilotNextActionPredictionHub());
		const release = (reply: string) => {
			const { bridge, changed } = createBridge(new FakeSession());
			bridge.start();
			const registration = hub.register(bridge);
			changed.fire({ epoch: 2, revision: 3, suggestions: [suggestion(reply)] });
			registration.dispose();
		};
		const offered = () => hub.snapshots().map(c => c.suggestions.map(s => s.id));
		release('r1');
		hub.report(CHAT, { suggestionId: 'r1', action: 'dismissed', reason: 'escape' });
		const whileReleased = offered();
		const session = new FakeSession();
		const resumed = createBridge(session);
		store.add(hub.register(resumed.bridge));
		resumed.bridge.start();
		assert.deepStrictEqual([whileReleased, offered(), session.reports], [[[]], [[]], [{ suggestionId: 'r1', action: 'dismissed', reason: 'escape' }]]);

		const second = createBridge(new FakeSession(), { chat: URI.parse('agent-host-chat:/chat-2') });
		second.bridge.start();
		const registration = hub.register(second.bridge);
		second.changed.fire({ epoch: 2, revision: 3, suggestions: [suggestion('r2')] });
		registration.dispose();
		const third = createBridge(new FakeSession(), { chat: URI.parse('agent-host-chat:/chat-2') });
		store.add(hub.register(third.bridge));
		third.bridge.start();
		third.bridge.report({ suggestionId: 'r2', action: 'dismissed' });
		assert.deepStrictEqual([third.published.map(c => c.suggestions.map(s => s.id))], [[['r2'], []]]);
	});

	test('an applied report carries the text the user took, of a kept reply too, and no other report does', () => {
		const session = new FakeSession();
		const { bridge, changed } = createBridge(session);
		bridge.adopt({ chat: CHAT.toString(), epoch: 1, revision: 1, suggestions: [{ id: 'k', kind: 'reply', text: 'kept text' }], served: true, kept: true }, undefined);
		bridge.start();
		changed.fire({ epoch: 2, revision: 0, suggestions: [suggestion('r')] });
		bridge.report({ suggestionId: 'r', action: 'shown' });
		for (const [id, messageId] of [['r', 'm1'], ['k', 'm2'], ['never offered', 'm3']]) {
			bridge.sent({ id }, messageId);
			bridge.messageRecorded(messageId);
		}
		assert.deepStrictEqual(session.reports, [
			{ suggestionId: 'r', action: 'shown' },
			{ suggestionId: 'r', action: 'applied', messageId: 'm1', suggestedText: 'text r' },
			{ suggestionId: 'k', action: 'applied', messageId: 'm2', suggestedText: 'kept text' },
			{ suggestionId: 'never offered', action: 'applied', messageId: 'm3' },
		]);
	});

	test('a send the runtime never records is forgotten in time, the latest kept', () => {
		const session = new FakeSession();
		const { bridge } = createBridge(session);
		for (let i = 0; i <= 16; i++) {
			bridge.sent({ id: `s${i}` }, `m${i}`);
		}
		bridge.messageRecorded('m0');
		bridge.messageRecorded('m16');
		assert.deepStrictEqual(session.reports, [{ suggestionId: 's16', action: 'applied', messageId: 'm16' }]);
	});

	test('a message queued from a take reports it as it is queued, once, and its send later reports nothing more', () => {
		const session = new FakeSession();
		const { bridge, changed } = createBridge(session);
		changed.fire({ epoch: 1, revision: 1, suggestions: [suggestion('s', { kind: 'steer' })] });
		const coordinator = upcastPartial<AgentServiceNextActionPrediction>({ onDidChange: Event.None, report: (_chat, r) => bridge.report(r) });
		const contribution = disposables.add(new NextActionPredictionContribution(createMementoContext().context, coordinator, ...noKeptReplies));
		const set = (id: string, kind: PendingMessageKind, meta: Record<string, unknown> | undefined) => contribution.onDidApplyClientAction({
			channel: 'ahp-chat:/chat-1', session: 'ahp-session:/s', clientId: 'w', clientContext: createUnknownAgentHostClientTelemetryContext(AgentHostClientType.Unknown),
			action: { type: ActionType.ChatPendingMessageSet, kind, id, message: { text: 'Use one tool call per turn.', origin: { kind: MessageKind.User }, ...(meta ? { _meta: meta } : {}) } },
		});
		set('q1', PendingMessageKind.Queued, withNextActionSuggestion(undefined, { id: 's' }));
		// Set again (edited in the queue), a steering message (reported at its send) and one from no take: nothing more.
		set('q1', PendingMessageKind.Queued, withNextActionSuggestion(undefined, { id: 's' }));
		set('q2', PendingMessageKind.Steering, withNextActionSuggestion(undefined, { id: 's' }));
		set('q3', PendingMessageKind.Queued, undefined);
		bridge.beforeSend({ id: 's' });
		assert.deepStrictEqual(session.reports.map(r => [r.suggestionId, r.action]), [['s', 'accepted']]);
	});

	test('a turn the host sends from a take attributes the take to the turn, through the coordinator', async () => {
		const attributed: unknown[] = [];
		const coordinator = upcastPartial<AgentServiceNextActionPrediction>({ onDidChange: Event.None, attribute: (chat, turnId, take) => attributed.push([chat.toString(), turnId, take]) });
		const contribution = disposables.add(new NextActionPredictionContribution(createMementoContext().context, coordinator, ...noKeptReplies));
		const turn = (turnId: string, meta?: Record<string, unknown>) => contribution.onOutgoingTurn(upcastPartial<IOutgoingTurn>({ session: 'ahp-session:/s', chat: 'ahp-chat:/c', turnId, message: { text: 'Run the tests', origin: { kind: MessageKind.User }, _meta: meta } }));
		await turn('t1', withNextActionSuggestion(undefined, { id: 's' }));
		await turn('t2');
		assert.deepStrictEqual(attributed, [['ahp-chat:/c', 't1', { id: 's' }]]);
	});

	test('a queued take is forgotten once its message leaves the queue, and a message queued again under its id reports again', () => {
		const reports: string[] = [];
		const coordinator = upcastPartial<AgentServiceNextActionPrediction>({ onDidChange: Event.None, report: (_chat, r) => reports.push(r.suggestionId) });
		const { context, entries } = createMementoContext();
		const contribution = disposables.add(new NextActionPredictionContribution(context, coordinator, ...noKeptReplies));
		const channel = 'ahp-chat:/chat-1';
		const queue = (id: string, suggestionId: string) => contribution.onDidApplyClientAction({
			channel, session: 'ahp-session:/s', clientId: 'w', clientContext: createUnknownAgentHostClientTelemetryContext(AgentHostClientType.Unknown),
			action: { type: ActionType.ChatPendingMessageSet, kind: PendingMessageKind.Queued, id, message: { text: 'Run the tests', origin: { kind: MessageKind.User }, _meta: withNextActionSuggestion(undefined, { id: suggestionId }) } },
		});
		queue('q1', 'a');
		queue('q2', 'b');
		const queued = entries.size;
		contribution.onDidDispatchAction({ channel, session: 'ahp-session:/s', action: { type: ActionType.ChatPendingMessageRemoved, kind: PendingMessageKind.Queued, id: 'q1' } });
		contribution.onDidDispatchAction({ channel, session: 'ahp-session:/s', action: { type: ActionType.ChatTurnStarted, turnId: 't', startedAt: '2026-12-04T00:00:00.000Z', message: { text: 'Run the tests', origin: { kind: MessageKind.User } }, queuedMessageId: 'q2' } });
		const left = entries.size;
		queue('q1', 'c');
		assert.deepStrictEqual({ queued, left, reports }, { queued: 2, left: 0, reports: ['a', 'b', 'c'] });
	});

	test('a message sent while a steer is being edited, not from it, leaves the steer to end as the user\'s own message', async () => {
		const session = new FakeSession();
		const { bridge, changed } = createBridge(session);
		const steer = (id: string, revision: number) => changed.fire({ epoch: 1, revision, suggestions: [suggestion(id, { kind: 'steer' })] });
		steer('s', 1);
		bridge.report({ suggestionId: 's', action: 'accepted' });
		// A message queued before the edit goes when the turn ends.
		bridge.beforeSend(undefined);
		// The edited steer's own send keeps it.
		steer('s2', 2);
		bridge.report({ suggestionId: 's2', action: 'accepted' });
		bridge.beforeSend({ id: 's2' });
		assert.deepStrictEqual(session.reports.map(r => [r.suggestionId, r.action]), [['s', 'accepted'], ['s2', 'accepted']]);
	});

	test('a window that starts sharing a chat sends the chat\'s own draft, once, and again after it reconnects', () => {
		const hub = disposables.add(new CopilotNextActionPredictionHub());
		const session = new FakeSession();
		disposables.add(hub.register(createBridge(session).bridge));
		const agent = new class extends mock<IAgent>() { override readonly nextActionPrediction = hub; }();
		const providers = new class extends mock<IAgentHostProviderService>() {
			override readonly onDidRegisterProvider = Event.None;
			override getProviders() { return [agent]; }
			override getProviderForChat() { return agent; }
		}();
		const ownership = new class extends mock<IAgentHostChatOwnershipService>() { override getChatOwner() { return 'ahp-session:/s'; } }();
		let draft = 'half a thought';
		const service = disposables.add(new AgentServiceNextActionPrediction(providers, ownership, { ...noSessions, draft: () => draft }));
		service.updatePresence('w', [{ ...sharingPresence, shareClientData: undefined }]);
		service.updatePresence('w', [sharingPresence]);
		service.updatePresence('w', [{ ...sharingPresence, inputFocused: false }]);
		service.clientDisconnected('w');
		draft = 'a whole thought';
		service.updatePresence('w', [sharingPresence]);
		assert.deepStrictEqual(session.inputs.map(i => i.text), ['half a thought', undefined, undefined, 'a whole thought']);
	});

	test('a window\'s presence never sends composer text, so another chat\'s presence or closing never overwrites a live draft', () => {
		const hub = disposables.add(new CopilotNextActionPredictionHub());
		const session = new FakeSession();
		disposables.add(hub.register(createBridge(session, { chat: URI.parse('ahp-chat:/c') }).bridge));
		const channels = new NextActionPredictionChannelProvider({ onDidChange: Event.None, snapshots: () => [], report: () => { }, suggest: async () => ({ reason: 'ineligible' }), updatePresence: (clientId, presence) => hub.updatePresence(clientId, presence), clientDisconnected: clientId => hub.clientDisconnected(clientId) });
		const presence = { clientFocused: true, sessionVisible: true, inputFocused: true, shareClientData: true };
		const c = channels.open(nextActionPredictionChannel('ahp-chat:/c'), 'w');
		// An older window also sends its composer text with its presence.
		c.dispatch({ type: NextActionPredictionActionType.PresenceChanged, presence: { ...presence, draft: 'stale' } });
		hub.updateInput(URI.parse('ahp-chat:/c'), 'w', { kind: 'composer', text: 'live' });
		const d = channels.open(nextActionPredictionChannel('ahp-chat:/d'), 'w');
		d.dispatch({ type: NextActionPredictionActionType.PresenceChanged, presence });
		d.dispose();
		c.dispose();
		assert.deepStrictEqual(session.inputs.map(i => i.text), ['live', undefined]);
	});

	test('a window without its own grant cannot forward ordinary chat drafts or a reconnect draft', () => {
		const session = new FakeSession();
		const hub = disposables.add(new CopilotNextActionPredictionHub());
		disposables.add(hub.register(createBridge(session).bridge));
		hub.updatePresence('opted-in', [sharingPresence]);
		hub.updatePresence('other', [{ ...sharingPresence, shareClientData: undefined }]);
		hub.updateInput(CHAT, 'other', { kind: 'composer', text: 'private' });
		hub.updateInput(CHAT, 'opted-in', { kind: 'composer', text: 'shared' });
		hub.updatePresence('opted-in', []);
		hub.updateInput(CHAT, 'opted-in', { kind: 'composer', text: 'no longer shared' });
		assert.deepStrictEqual(session.inputs.map(i => [i.inputId, i.text]), [['ahp-draft:opted-in', 'shared'], ['ahp-draft:opted-in', undefined]]);
	});

	test('prefixes each client\'s inputs', async () => {
		const session = new FakeSession();
		const { bridge } = createBridge(session);
		bridge.updatePresence('a', sharingPresence);
		bridge.updatePresence('b', sharingPresence);
		bridge.updateInput('a', { kind: 'composer', text: 'from a' });
		bridge.updateInput('b', { kind: 'composer', text: 'from b' });
		assert.deepStrictEqual(session.inputs.map(i => [i.inputId, i.text, i.length]), [['ahp-draft:a', 'from a', 6], ['ahp-draft:b', 'from b', 6]]);
		assert.ok(session.inputs[1].version > session.inputs[0].version);
	});

	test('re-sends the composer when its focus changes, and empties it when its window goes', () => {
		const session = new FakeSession();
		const { bridge } = createBridge(session);
		const visible = { ...sharingPresence, inputFocused: false };
		bridge.updatePresence('a', visible);
		bridge.updateInput('a', { kind: 'composer', text: 'hi' });
		bridge.updatePresence('a', visible);
		bridge.updatePresence('a', { ...visible, inputFocused: true });
		bridge.updatePresence('a', undefined);
		assert.deepStrictEqual(session.inputs.map(i => [i.focused, i.length]), [[false, 2], [true, 2], [false, 0]]);
	});

	test('resume replays only drafts received while sharing and drops them on revocation', () => {
		const store = disposables.add(new DisposableStore());
		const hub = store.add(new CopilotNextActionPredictionHub());
		const chat = URI.parse('agent-host-chat:/4');
		hub.updatePresence('w', [{ ...sharingPresence, chat: chat.toString() }]);
		const first = new FakeSession();
		const registration = hub.register(createBridge(first, { chat }).bridge);
		assert.deepStrictEqual(first.inputs, []);
		registration.dispose();
		hub.updateInput(chat, 'w', { kind: 'composer', text: 'half a thought' });
		const session = new FakeSession();
		const resumed = hub.register(createBridge(session, { chat }).bridge);
		assert.deepStrictEqual(session.inputs.map(i => ({ inputId: i.inputId, text: i.text, focused: i.focused })), [{ inputId: 'ahp-draft:w', text: 'half a thought', focused: true }]);
		resumed.dispose();
		hub.stopServingReleased();
		hub.updateInput(chat, 'w', { kind: 'composer', text: 'while off' });
		const final = new FakeSession();
		store.add(hub.register(createBridge(final, { chat }).bridge));
		assert.deepStrictEqual(final.inputs, []);
	});

	test('serves each chat\'s suggestions on its x-vscode-nap: channel, and takes each client\'s presence and reports on it', () => {
		const changed = disposables.add(new Emitter<IAgentHostNextActionPredictionSnapshot>());
		const calls: unknown[] = [];
		const chat = (id: string) => `ahp-chat:/${id}`;
		const snapshot = (id: string, revision: number): IAgentHostNextActionPredictionSnapshot => ({ session: 'ahp-session:/s', chat: chat(id), epoch: 1, revision, suggestions: [], served: true, notifier: 'a' });
		const provider = new NextActionPredictionChannelProvider({
			onDidChange: changed.event,
			snapshots: () => [snapshot('c', 1)],
			report: (target, report) => calls.push(['report', target.toString(), report.action]),
			suggest: async () => ({ reason: 'ineligible' }),
			updatePresence: (clientId, presence) => calls.push(['presence', clientId, presence.map(p => `${p.chat} ${p.sessionVisible}`)]),
			clientDisconnected: clientId => calls.push(['disconnected', clientId]),
		});
		const actions: string[] = [];
		const open = (id: string, clientId: string) => {
			const opened = provider.open(nextActionPredictionChannel(chat(id)), clientId);
			disposables.add(opened.onDidAction(action => actions.push(`${id} ${clientId} ${action.type} ${(action as { revision?: number }).revision}`)));
			return opened;
		};
		const c = open('c', 'a');
		const d = open('d', 'a');
		const presence = { clientFocused: true, sessionVisible: true, inputFocused: false };
		c.dispatch({ type: NextActionPredictionActionType.PresenceChanged, presence });
		d.dispatch({ type: NextActionPredictionActionType.PresenceChanged, presence: { ...presence, sessionVisible: false } });
		d.dispatch({ type: NextActionPredictionActionType.PresenceChanged, presence: 'invalid' });
		c.dispatch({ type: NextActionPredictionActionType.InteractionReported, report: { suggestionId: 's', action: 'shown' } });
		changed.fire(snapshot('c', 2));
		d.dispose();
		c.dispose();
		assert.throws(() => provider.open('x-vscode-nap:/not%20a%20chat', 'a'));
		assert.deepStrictEqual({ states: [c.state, d.state], resources: [c.resource, d.resource], actions, calls }, {
			states: [snapshot('c', 1), { epoch: -1, revision: -1, suggestions: [], served: false }],
			resources: [chat('c'), chat('d')],
			actions: ['c a x-vscode-nap/suggestionsChanged 2'],
			calls: [
				['presence', 'a', [`${chat('c')} true`]],
				['presence', 'a', [`${chat('c')} true`, `${chat('d')} false`]],
				['report', chat('c'), 'shown'],
				['presence', 'a', [`${chat('c')} true`]],
				['disconnected', 'a'],
			],
		});
	});

	test('a suggestion request goes to the chat\'s runtime session, and its outcome back to the asking client\'s channel only', async () => {
		const hub = disposables.add(new CopilotNextActionPredictionHub());
		const session = new FakeSession();
		disposables.add(hub.register(createBridge(session, { chat: URI.parse('ahp-chat:/c') }).bridge));
		const provider = new NextActionPredictionChannelProvider({ onDidChange: Event.None, snapshots: () => [], report: () => { }, suggest: chat => hub.suggest(chat), updatePresence: () => { }, clientDisconnected: () => { } });
		const settled: unknown[] = [];
		const open = (chat: string, clientId: string) => {
			const opened = provider.open(nextActionPredictionChannel(chat), clientId);
			disposables.add(opened.onDidAction(action => settled.push([clientId, action])));
			return opened;
		};
		const asking = open('ahp-chat:/c', 'a');
		const other = open('ahp-chat:/c', 'b');
		const elsewhere = open('ahp-chat:/d', 'a');
		asking.dispatch({ type: NextActionPredictionActionType.SuggestionRequested, id: 'r1' });
		asking.dispatch({ type: NextActionPredictionActionType.SuggestionRequested });
		await timeout(0);
		elsewhere.dispatch({ type: NextActionPredictionActionType.SuggestionRequested, id: 'r2' });
		await timeout(0);
		session.suggestResult = Promise.reject(new Error('gone'));
		other.dispatch({ type: NextActionPredictionActionType.SuggestionRequested, id: 'r3' });
		await timeout(0);
		[asking, other, elsewhere].forEach(channel => channel.dispose());
		assert.deepStrictEqual(settled, [
			['a', { type: NextActionPredictionActionType.SuggestionRequestSettled, id: 'r1', outcome: 'produced', suggestionId: 'p' }],
			// A chat no runtime session runs has nothing to ask.
			['a', { type: NextActionPredictionActionType.SuggestionRequestSettled, id: 'r2', reason: 'ineligible' }],
			['b', { type: NextActionPredictionActionType.SuggestionRequestSettled, id: 'r3', reason: 'failed' }],
		]);
	});
});

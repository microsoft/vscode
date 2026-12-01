/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { NextActionPredictionChangedData, NextActionPredictionEffectiveState, NextActionPredictionGetResult, NextActionPredictionReportInteractionRequest, NextActionPredictionUpdateInputRequest, NextActionPredictionUpdatePresenceRequest, NextActionSuggestion } from '@microsoft/copilot-sdk';
import assert from 'assert';
import { useFakeTimers } from 'sinon';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import type { IAgentNextActionPredictionChange } from '../../common/agent.js';
import type { IFileEditRecord } from '../../common/sessionDataService.js';
import { ChatInputAnswerState, ChatInputAnswerValueKind, FileEditKind } from '../../common/state/sessionState.js';
import { AgentHostNextActionPredictionCheckEveryRequestsConfigKey, AgentHostNextActionPredictionEnabledConfigKey, AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey, AgentHostNextActionPredictionHarnessApplySteersConfigKey, AgentHostNextActionPredictionIntentionConfigKey, AgentHostNextActionPredictionModelConfigKey, AgentHostNextActionPredictionReplyConfigKey, AgentHostNextActionPredictionWorkIqConfigKey, agentHostNextActionPredictionSettingConfigKey } from '../../common/agentHostSchema.js';
import { answerText } from '../../node/chatContributions/nextActionPrediction/nextActionPredictionContribution.js';
import { CopilotNextActionPredictionBridge, CopilotNextActionPredictionHub, editDecisionRequestId, nextActionPredictionOptions, nextActionPredictionOptionsUpdate, NextActionPredictionSnapshot, type NextActionPredictionOptionConfigKey, USED_REPORT_TIMEOUT_MS, type ICopilotNextActionPredictionSession, type NextActionPredictionEditRequestResolver } from '../../node/copilot/copilotNextActionPrediction.js';

const CHAT = URI.parse('agent-host-chat:/chat-1');
const ON: NextActionPredictionEffectiveState = { active: true, userFacing: true, harness: { answerQuestions: false, applySteers: false } };

function suggestion(id: string, overrides: Partial<NextActionSuggestion> = {}): NextActionSuggestion {
	return { id, kind: 'reply', text: `text ${id}`, trigger: 'handback', model: 'm', promptVersion: 'p', createdAt: '2026-11-28T00:00:00.000Z', ...overrides };
}

class FakeSession implements ICopilotNextActionPredictionSession {
	readonly reports: NextActionPredictionReportInteractionRequest[] = [];
	readonly inputs: NextActionPredictionUpdateInputRequest[] = [];
	readonly presence: NextActionPredictionUpdatePresenceRequest[] = [];
	readonly activity: { readonly events: readonly unknown[] }[] = [];
	readonly sessions: unknown[] = [];
	readonly optionUpdates: unknown[] = [];
	getResult: NextActionPredictionGetResult = { epoch: 0, revision: 0, suggestions: [], active: true, state: ON };
	reportResult: Promise<void> = Promise.resolve();

	readonly rpc: ICopilotNextActionPredictionSession['rpc'] = {
		nextActionPrediction: {
			get: async () => this.getResult,
			suggest: async () => ({ epoch: 0, revision: 0, abstained: true }),
			reportInteraction: async r => { this.reports.push(r); return this.reportResult; },
			updateInput: async r => { this.inputs.push(r); },
			updatePresence: async r => { this.presence.push(r); },
			reportActivity: async r => { this.activity.push(r); },
			reportSessions: async r => { this.sessions.push(r); return { wanted: [] }; },
			getLog: async () => ({ path: '/home/u/.copilot/next-action-prediction/logs/1.log', text: 'line' }),
			exportLogs: async r => ({ path: `/home/u/nap-focus-exports/${r?.days ?? 7}.tar.gz`, files: 1, bytes: 2, sessions: 3, decisions: 4, counts: { decisions: 4 } }),
			getTelemetryReport: async () => ({ reports: [{ arm: 'all' }] }),
			connectGitHub: async () => ({ connected: true, account: 'octocat' }),
		},
		options: { update: async params => { this.optionUpdates.push(params); return { success: true }; } },
	};
}

suite('CopilotNextActionPrediction', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createBridge(session: FakeSession, options: { state?: NextActionPredictionEffectiveState; runtime?: object; chat?: URI; editRequestOf?: NextActionPredictionEditRequestResolver } = {}) {
		const changed = disposables.add(new Emitter<NextActionPredictionChangedData>());
		const bridge = disposables.add(new CopilotNextActionPredictionBridge(options.chat ?? CHAT, options.runtime ?? {}, session, changed.event, options.state ?? ON, new NullLogService(), options.editRequestOf));
		const published: IAgentNextActionPredictionChange[] = [];
		disposables.add(bridge.onDidChange(c => published.push(c)));
		return { bridge, changed, published };
	}

	suite('NextActionPredictionSnapshot', () => {
		test('keeps the newer (epoch, revision) pair from events and gets alike', () => {
			const snap = new NextActionPredictionSnapshot();
			assert.strictEqual(snap.accept({ epoch: 1, revision: 3, suggestions: [suggestion('a')] }), true);
			// A late `get` of an older revision never resurrects what a newer change withdrew.
			assert.strictEqual(snap.accept({ epoch: 1, revision: 2, suggestions: [suggestion('old')] }), false);
			assert.strictEqual(snap.accept({ epoch: 1, revision: 3, suggestions: [suggestion('same')] }), false);
			assert.deepStrictEqual(snap.suggestions.map(s => s.id), ['a']);
			// A resume's higher epoch wins over any revision of the old one.
			assert.strictEqual(snap.accept({ epoch: 2, revision: 0, suggestions: [] }), true);
			assert.strictEqual(snap.accept({ epoch: 1, revision: 99, suggestions: [suggestion('stale')] }), false);
			assert.deepStrictEqual(snap.suggestions, []);
		});

		test('an inactive get clears what is on offer but keeps the high-water mark', () => {
			const snap = new NextActionPredictionSnapshot();
			snap.accept({ epoch: 3, revision: 4, suggestions: [suggestion('a')] });
			assert.strictEqual(snap.accept({ epoch: 0, revision: 0, suggestions: [], active: false }), true);
			assert.deepStrictEqual(snap.suggestions, []);
			assert.strictEqual(snap.accept({ epoch: 3, revision: 4, suggestions: [suggestion('a')] }), false);
			assert.strictEqual(snap.accept({ epoch: 4, revision: 0, suggestions: [suggestion('b')] }), true);
		});
	});

	test('create and resume always ask, with only what the user set and no default of the client\'s', () => {
		const ask = (values: Partial<Record<NextActionPredictionOptionConfigKey, unknown>>) =>
			nextActionPredictionOptions(key => values[key] !== undefined ? { value: values[key] } : {});

		// Nothing set: the option is there all the same, so the runtime's experiment decides.
		assert.deepStrictEqual(ask({}), {});
		assert.deepStrictEqual(ask({
			[AgentHostNextActionPredictionEnabledConfigKey]: false,
			[AgentHostNextActionPredictionReplyConfigKey]: false,
			[AgentHostNextActionPredictionModelConfigKey]: 'gpt-6.1-terra',
			[AgentHostNextActionPredictionCheckEveryRequestsConfigKey]: 30,
			[AgentHostNextActionPredictionWorkIqConfigKey]: true,
		}), { enabled: false, actions: { reply: false }, model: 'gpt-6.1-terra', checkEvery: { requests: 30 }, workIq: true });
		assert.deepStrictEqual(ask({ [AgentHostNextActionPredictionIntentionConfigKey]: 'Ship it', [AgentHostNextActionPredictionHarnessApplySteersConfigKey]: true, [AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey]: false }), { intention: 'Ship it', harness: { applySteers: true, answerQuestions: false } });
		// Every other 0.6.7 setting goes under `settings`, by its 0.6.7 name.
		assert.deepStrictEqual(ask({
			[agentHostNextActionPredictionSettingConfigKey('triggers.typing')]: false,
			[agentHostNextActionPredictionSettingConfigKey('notifications.enabled')]: true,
			[agentHostNextActionPredictionSettingConfigKey('experiments.definitions')]: [{ name: 'x', unit: 'install', arms: [] }],
		}), { settings: { 'triggers.typing': false, 'notifications.enabled': true, 'experiments.definitions': [{ name: 'x', unit: 'install', arms: [] }] } });
	});

	test('a settings change writes each changed option with its value, false included, null for a reset, and nothing else', () => {
		// The runtime merges the patch: an absent field keeps its value, so turning one off must say so.
		assert.deepStrictEqual(nextActionPredictionOptionsUpdate({ enabled: true }, { enabled: false }), { enabled: false });
		assert.deepStrictEqual(nextActionPredictionOptionsUpdate({ enabled: true, actions: { reply: false } }, { enabled: true, actions: { reply: false, steer: false } }), { actions: { steer: false } });
		assert.deepStrictEqual(nextActionPredictionOptionsUpdate({}, { model: 'gpt-6.1-terra', checkEvery: { minutes: 3 } }), { model: 'gpt-6.1-terra', checkEvery: { minutes: 3 } });
		// A removed setting is null, which clears it back to the runtime's experiment or default.
		assert.deepStrictEqual(nextActionPredictionOptionsUpdate({ enabled: true, workIq: true, checkEvery: { requests: 30 } }, { enabled: true }), { workIq: null, checkEvery: { requests: null } });
		assert.deepStrictEqual(nextActionPredictionOptionsUpdate({ model: 'gpt-6.1-terra', intention: 'Ship it' }, {}), { model: null, intention: null });
		assert.deepStrictEqual(nextActionPredictionOptionsUpdate({ enabled: true, harness: { applySteers: true } }, {}), { enabled: null, harness: { applySteers: null } });
		assert.deepStrictEqual(nextActionPredictionOptionsUpdate(undefined, { enabled: true, harness: { answerQuestions: true } }), { enabled: true, harness: { answerQuestions: true } });
		assert.strictEqual(nextActionPredictionOptionsUpdate({ enabled: true, model: 'gpt-6.1-sol' }, { enabled: true, model: 'gpt-6.1-sol' }), undefined);
		// `settings` key by key: a changed one, a reset one, and an unchanged array left out.
		const definitions = [{ name: 'x', unit: 'install', arms: [] }];
		assert.deepStrictEqual(nextActionPredictionOptionsUpdate(
			{ settings: { 'triggers.typing': false, 'learning.enabled': false, 'experiments.definitions': definitions } },
			{ settings: { 'triggers.typing': true, 'experiments.definitions': [...definitions] } },
		), { settings: { 'triggers.typing': true, 'learning.enabled': null } });
	});

	test('a served session that is inactive still publishes its state once, and again when it changes', async () => {
		const session = new FakeSession();
		const off: NextActionPredictionEffectiveState = { active: false, reason: 'flag_off', userFacing: false, harness: { answerQuestions: false, applySteers: false } };
		session.getResult = { epoch: 0, revision: 0, suggestions: [], active: false, state: off };
		const { bridge, published } = createBridge(session, { state: off });
		await bridge.start();
		assert.deepStrictEqual(published.map(p => p.state), [{ owned: true, active: false, userFacing: false, reason: 'flag_off', harness: { answerQuestions: false, applySteers: false } }]);
		await bridge.start();
		assert.strictEqual(published.length, 1, 'an unchanged state is not published again');
		session.getResult = { epoch: 0, revision: 0, suggestions: [], active: false, state: { ...off, reason: 'policy' } };
		await bridge.start();
		assert.strictEqual(published.at(-1)?.state?.reason, 'policy');
	});

	test('a republish of the same (epoch, revision) carries a higher publish counter', async () => {
		const session = new FakeSession();
		const { bridge, changed, published } = createBridge(session);
		await bridge.start();
		changed.fire({ epoch: 1, revision: 1, cause: 'suggested', suggestions: [suggestion('r', { answers: { request: 'user_input', requestId: 'rt-1', fields: [{ text: 'yes' }] } })] });
		bridge.linkRequest('rt-1', 'ahp-1', ['answer']);
		const [before, after] = published.slice(-2);
		assert.deepStrictEqual([before.epoch, before.revision, before.suggestions[0].answers?.requestId], [1, 1, 'rt-1']);
		assert.deepStrictEqual([after.epoch, after.revision, after.suggestions[0].answers?.requestId], [1, 1, 'ahp-1']);
		assert.ok(after.seq! > before.seq!);
		assert.strictEqual(bridge.snapshot()?.seq, after.seq, 'a get reports the last publish');
	});

	test('a reconnecting window\'s drafts are sent again with a new version', async () => {
		const store = disposables.add(new DisposableStore());
		const hub = store.add(new CopilotNextActionPredictionHub());
		const session = new FakeSession();
		const { bridge } = createBridge(session);
		store.add(hub.register(bridge));
		const presence = { chat: CHAT.toString(), clientFocused: true, sessionVisible: true, inputFocused: true };
		hub.updatePresence('w', [presence]);
		hub.updateInput(CHAT, 'w', { kind: 'composer', text: 'half a thought' });
		hub.clientDisconnected('w');
		assert.deepStrictEqual(session.inputs.at(-1)?.length, 0);
		hub.updatePresence('w', [{ ...presence, draft: 'half a thought' }]);
		const [typed, dropped, resent] = session.inputs.filter(i => i.inputId === 'ahp-draft:w');
		assert.deepStrictEqual([typed.length, dropped.length, resent.length, resent.text, resent.focused], [14, 0, 14, 'half a thought', true]);
		assert.ok(resent.version > dropped.version);
	});

	test('VS Code shows and reports what the runtime offers, and sends its own data whenever the runtime runs for the session', async () => {
		const store = disposables.add(new DisposableStore());
		const hub = store.add(new CopilotNextActionPredictionHub());
		const session = new FakeSession();
		// Left to the experiment (no `enabled` set here), which turned it on.
		session.getResult = { epoch: 1, revision: 1, suggestions: [suggestion('r')], active: true, state: ON };
		const { bridge, published } = createBridge(session);
		store.add(hub.register(bridge));
		await bridge.start();
		assert.deepStrictEqual(published.at(-1)?.suggestions.map(s => s.id), ['r']);
		bridge.report({ suggestionId: 'r', action: 'shown' });
		hub.reportActivity([{ kind: 'copy', at: 1, area: 'editor', text: 'copied' }]);
		hub.reportEditDecision(CHAT, ['file:///a.ts'], 'kept');
		await hub.reportSessions(CHAT, { sessions: [] });
		assert.deepStrictEqual({ reports: session.reports.length, activity: session.activity.length, sessions: session.sessions.length }, { reports: 1, activity: 2, sessions: 1 });
		// Inactive (the experiment or the user turned it off): nothing of VS Code's own.
		const off: NextActionPredictionEffectiveState = { active: false, reason: 'not_requested', userFacing: false, harness: { answerQuestions: false, applySteers: false } };
		session.getResult = { epoch: 1, revision: 2, suggestions: [], active: false, state: off };
		await bridge.start();
		assert.strictEqual(bridge.takesClientData, false);
		hub.reportActivity([{ kind: 'copy', at: 2, area: 'editor', text: 'copied' }]);
		await hub.reportSessions(CHAT, { sessions: [] });
		assert.deepStrictEqual({ activity: session.activity.length, sessions: session.sessions.length }, { activity: 2, sessions: 1 });
	});

	test('the unsent input goes with its text whenever the runtime runs for the session, and is emptied once when it stops', async () => {
		const session = new FakeSession();
		const { bridge } = createBridge(session);
		await bridge.start();
		bridge.updateInput('w', { kind: 'composer', text: 'typing' });
		assert.deepStrictEqual({ length: session.inputs.at(-1)?.length, text: session.inputs.at(-1)?.text }, { length: 6, text: 'typing' });
		const off: NextActionPredictionEffectiveState = { active: false, reason: 'not_requested', userFacing: false, harness: { answerQuestions: false, applySteers: false } };
		session.getResult = { epoch: 1, revision: 1, suggestions: [], active: false, state: off };
		await bridge.start();
		assert.deepStrictEqual({ length: session.inputs.at(-1)?.length, text: session.inputs.at(-1)?.text }, { length: 0, text: undefined });
		const count = session.inputs.length;
		bridge.updateInput('w', { kind: 'composer', text: 'typing more' });
		bridge.clientDisconnected('w');
		assert.strictEqual(session.inputs.length, count);
	});

	test('an edit decision names the request that last edited each file, not the latest one, and none where that is unknown', async () => {
		const session = new FakeSession();
		const slowA = new DeferredPromise<string | undefined>();
		const requests: Record<string, Promise<string | undefined>> = { 'file:///a.ts': slowA.p, 'file:///b.ts': Promise.resolve('interaction-2'), 'file:///c.ts': Promise.resolve(undefined) };
		const { bridge } = createBridge(session, { editRequestOf: uri => requests[uri] });
		await bridge.start();
		bridge.recordTurn('interaction-9', 'turn-9');
		const first = bridge.reportEditDecision(['file:///a.ts', 'file:///b.ts', 'file:///c.ts'], 'modifiedByUser');
		const second = bridge.reportEditDecision(['file:///b.ts'], 'kept');
		await timeout(0);
		assert.strictEqual(session.activity.length, 0, 'the decisions wait for the first one\'s request');
		slowA.complete('interaction-1');
		await Promise.all([first, second]);
		assert.deepStrictEqual(session.activity.map(a => a.events), [
			[
				{ kind: 'editDecision', uris: ['file:///a.ts'], decision: 'modifiedByUser', requestId: 'interaction-1' },
				{ kind: 'editDecision', uris: ['file:///b.ts'], decision: 'modifiedByUser', requestId: 'interaction-2' },
				{ kind: 'editDecision', uris: ['file:///c.ts'], decision: 'modifiedByUser' },
			],
			[{ kind: 'editDecision', uris: ['file:///b.ts'], decision: 'kept', requestId: 'interaction-2' }],
		]);
	});

	test('the request of an edit decision is the turn of the file\'s last recorded edit, found by its event id from an earlier host', async () => {
		const record = (turnId: string, filePath: string): IFileEditRecord => ({ turnId, toolCallId: `call-${turnId}`, filePath, kind: FileEditKind.Edit, addedLines: 1, removedLines: 0 });
		const db = {
			getAllFileEdits: async () => [record('turn-1', '/repo/a.ts'), record('turn-old', '/repo/b.ts'), record('turn-2', '/repo/a.ts'), record('turn-lost', '/repo/d.ts')],
			getTurnEventId: async (turnId: string) => turnId === 'turn-old' ? 'event-old' : undefined,
		};
		const interactions = new Map([['turn-1', 'interaction-1'], ['turn-2', 'interaction-2'], ['event-old', 'interaction-0']]);
		const of = (path: string) => editDecisionRequestId(db, interactions, URI.file(path));
		assert.deepStrictEqual(await Promise.all(['/repo/a.ts', '/repo/b.ts', '/repo/c.ts', '/repo/d.ts'].map(of)), ['interaction-2', 'interaction-0', undefined, undefined]);
	});

	test('a settled request\'s answer boxes are no longer unsent input; the composer stays', async () => {
		const session = new FakeSession();
		const { bridge } = createBridge(session);
		await bridge.start();
		bridge.linkRequest('rt-1', 'ahp-1', ['color']);
		bridge.linkRequest('rt-2', 'ahp-2', ['size']);
		bridge.updateInput('w', { kind: 'composer', text: 'later' });
		bridge.updateInput('w', { kind: 'answer', requestId: 'ahp-1', questionId: 'color', text: 'blue, the darker one' });
		bridge.updateInput('w', { kind: 'answer', requestId: 'ahp-2', questionId: 'size', text: 'large' });
		const count = session.inputs.length;
		bridge.settleRequest('rt-1');
		bridge.settleRequest('rt-unknown');
		assert.deepStrictEqual(session.inputs.slice(count).map(i => ({ target: i.target, length: i.length, text: i.text, focused: i.focused })), [
			{ target: { requestId: 'rt-1', questionId: 'color' }, length: 0, text: undefined, focused: false },
		]);
	});

	test('an answer box\'s unsent text is what 0.6.7 read as an answer\'s text: words and numbers, never a pick', () => {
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
		await first.start();
		hub.register(first).dispose();
		assert.strictEqual(hub.snapshots().length, 1);
		hub.forgetChat(CHAT);
		assert.deepStrictEqual(hub.snapshots(), []);
		assert.strictEqual(await hub.get(CHAT), undefined);
		// Deleted while its session still runs: the session's teardown leaves nothing behind.
		const second = createBridge(new FakeSession()).bridge;
		await second.start();
		const registration = hub.register(second);
		hub.forgetChat(CHAT);
		registration.dispose();
		assert.deepStrictEqual(hub.snapshots(), []);
	});

	test('the hub lists released chats as served until they resume', async () => {
		const store = disposables.add(new DisposableStore());
		const hub = store.add(new CopilotNextActionPredictionHub());
		const session = new FakeSession();
		const { bridge } = createBridge(session);
		await bridge.start();
		const registration = hub.register(bridge);
		assert.deepStrictEqual(hub.snapshots().map(s => s.state?.active), [true]);
		registration.dispose();
		assert.deepStrictEqual(hub.snapshots().map(s => [s.chat, s.state?.owned, s.state?.active]), [[CHAT.toString(), true, false]]);
		assert.strictEqual((await hub.get(CHAT))?.state?.owned, true);
	});

	test('the notifier falls back to the most recently focused window', async () => {
		const store = disposables.add(new DisposableStore());
		const hub = store.add(new CopilotNextActionPredictionHub());
		const session = new FakeSession();
		const { bridge, changed, published } = createBridge(session);
		store.add(hub.register(bridge));
		await bridge.start();
		// Neither window has had focus with the chat on screen.
		hub.updatePresence('a', [{ chat: CHAT.toString(), clientFocused: false, sessionVisible: false, inputFocused: false }]);
		hub.updatePresence('b', [{ chat: CHAT.toString(), clientFocused: true, sessionVisible: false, inputFocused: false }]);
		changed.fire({ epoch: 1, revision: 1, cause: 'suggested', suggestionId: 's', suggestions: [suggestion('s', { kind: 'steer' })] });
		assert.strictEqual(published.at(-1)?.notifier, 'b');
		// A window that had focus with it wins.
		hub.updatePresence('a', [{ chat: CHAT.toString(), clientFocused: true, sessionVisible: true, inputFocused: false }]);
		changed.fire({ epoch: 1, revision: 2, cause: 'suggested', suggestionId: 's2', suggestions: [suggestion('s2', { kind: 'steer' })] });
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
		await bridge.start();
		hub.updatePresence('a', [{ chat: CHAT.toString(), clientFocused: false, sessionVisible: false, inputFocused: false }]);
		// Window b is the most recently focused, but doesn't show this chat.
		hub.updatePresence('b', [{ chat: other.toString(), clientFocused: true, sessionVisible: false, inputFocused: false }]);
		changed.fire({ epoch: 1, revision: 1, cause: 'suggested', suggestionId: 's', suggestions: [suggestion('s', { kind: 'steer' })] });
		assert.strictEqual(published.at(-1)?.notifier, 'a');
		hub.updatePresence('c', [{ chat: CHAT.toString(), clientFocused: false, sessionVisible: false, inputFocused: false }]);
		hub.updatePresence('a', [{ chat: CHAT.toString(), clientFocused: true, sessionVisible: false, inputFocused: false }]);
		changed.fire({ epoch: 1, revision: 2, cause: 'suggested', suggestionId: 's2', suggestions: [suggestion('s2', { kind: 'steer' })] });
		assert.strictEqual(published.at(-1)?.notifier, 'a');
	});

	test('passes on the runtime\'s one notification with the change that offers its steer, and the steer\'s mark', async () => {
		const { bridge, changed, published } = createBridge(new FakeSession());
		await bridge.start();
		const steer = suggestion('s', { kind: 'steer', reason: 'Tests were skipped', mark: 'NAP drafted a steer: Tests were skipped' });
		changed.fire({ epoch: 1, revision: 1, cause: 'suggested', suggestionId: 's', suggestions: [steer], notification: { suggestionId: 's', body: 'NAP drafted a steer: Tests were skipped', title: 'Fix the parser' } });
		assert.deepStrictEqual(published.at(-1)?.notification, { suggestionId: 's', body: 'NAP drafted a steer: Tests were skipped', title: 'Fix the parser' });
		assert.strictEqual(published.at(-1)?.suggestions[0].mark, 'NAP drafted a steer: Tests were skipped');
		// Never again: not with a later change, and not in a get.
		changed.fire({ epoch: 1, revision: 2, cause: 'resync', suggestions: [steer] });
		assert.strictEqual(published.at(-1)?.notification, undefined);
		assert.strictEqual(bridge.snapshot()?.notification, undefined);
	});

	test('subscribes before its get, so an event newer than the get result wins', async () => {
		const session = new FakeSession();
		const get = new DeferredPromise<NextActionPredictionGetResult>();
		session.rpc.nextActionPrediction.get = () => get.p;
		const { bridge, changed, published } = createBridge(session);
		const started = bridge.start();
		changed.fire({ epoch: 1, revision: 2, suggestions: [suggestion('pushed')], cause: 'suggested', suggestionId: 'pushed' });
		get.complete({ epoch: 1, revision: 1, suggestions: [suggestion('stale')], active: true, state: ON });
		await started;
		assert.deepStrictEqual(published.map(p => p.suggestions.map(s => s.id)), [['pushed']]);
		assert.strictEqual(published[0].suggestionId, 'pushed');
	});

	test('maps runtime request ids to the host\'s both ways', async () => {
		const session = new FakeSession();
		const { bridge, changed, published } = createBridge(session);
		await bridge.start();
		bridge.linkRequest('rt-1', 'ahp-1', ['color', 'size']);
		changed.fire({
			epoch: 1, revision: 1, cause: 'suggested', suggestions: [suggestion('r', {
				answers: { request: 'elicitation', requestId: 'rt-1', fields: [{ field: 'size', selectedOptions: ['L'] }] },
			})],
		});
		assert.deepStrictEqual(published.at(-1)?.suggestions[0].answers, { request: 'elicitation', requestId: 'ahp-1', fields: [{ field: 'size', selectedOptions: ['L'] }], questionIds: ['color', 'size'] });

		bridge.report({ suggestionId: 'r', action: 'used', requestId: 'ahp-1' });
		bridge.report({ suggestionId: 'r', action: 'shown', requestId: 'ahp-1' });
		assert.deepStrictEqual(session.reports, [
			{ suggestionId: 'r', action: 'used', requestId: 'rt-1' },
			{ suggestionId: 'r', action: 'shown' },
		]);

		bridge.updateInput('client-a', { kind: 'answer', requestId: 'ahp-1', questionId: 'color', text: 'blu' });
		assert.deepStrictEqual(session.inputs.at(-1)?.target, { requestId: 'rt-1', questionId: 'color' });
	});

	test('maps a reply\'s turn to the host\'s turn id, else passes it through', async () => {
		const session = new FakeSession();
		const { bridge, changed, published } = createBridge(session);
		await bridge.start();
		bridge.recordTurn('interaction-1', 'turn-1');
		changed.fire({ epoch: 1, revision: 1, cause: 'suggested', suggestions: [suggestion('a', { forTurnId: 'interaction-1' }), suggestion('b', { kind: 'steer', forTurnId: 'unknown' })] });
		assert.deepStrictEqual(published.at(-1)?.suggestions.map(s => s.forTurnId), ['turn-1', 'unknown']);
	});

	test('an answer waits for its used report, and gives up after a second', async () => {
		const clock = useFakeTimers();
		try {
			const session = new FakeSession();
			const { bridge } = createBridge(session);
			bridge.linkRequest('rt-1', 'ahp-1');
			const report = new DeferredPromise<void>();
			session.reportResult = report.p;
			bridge.report({ suggestionId: 'r', action: 'used', requestId: 'ahp-1' });
			let answered = false;
			const waiting = bridge.beforeAnswer('rt-1').then(() => { answered = true; });
			await clock.tickAsync(USED_REPORT_TIMEOUT_MS - 1);
			assert.strictEqual(answered, false);
			await clock.tickAsync(1);
			await waiting;
			assert.strictEqual(answered, true);
			// Nothing to wait for: an answer that came from no suggestion goes at once.
			await bridge.beforeAnswer('rt-2');
		} finally {
			clock.restore();
		}
	});

	test('reports nothing user-facing for a harness-only session, but keeps input for applySteers', async () => {
		const session = new FakeSession();
		const state: NextActionPredictionEffectiveState = { active: true, userFacing: false, harness: { answerQuestions: true, applySteers: true } };
		session.getResult = { epoch: 0, revision: 0, suggestions: [], active: true, state };
		const { bridge, changed, published } = createBridge(session, { state });
		await bridge.start();
		changed.fire({ epoch: 1, revision: 1, cause: 'suggested', suggestions: [suggestion('a')] });
		bridge.report({ suggestionId: 'a', action: 'shown' });
		bridge.updatePresence('client-a', { chat: CHAT.toString(), clientFocused: true, sessionVisible: true, inputFocused: true });
		bridge.updateInput('client-a', { kind: 'composer', text: 'hello' });
		assert.deepStrictEqual(published.at(-1)?.suggestions, []);
		assert.deepStrictEqual(session.reports, []);
		assert.deepStrictEqual(session.presence, []);
		assert.deepStrictEqual(session.inputs.map(i => ({ inputId: i.inputId, length: i.length, text: i.text, focused: i.focused })), [{ inputId: 'ahp-draft:client-a', length: 5, text: 'hello', focused: true }]);
	});

	test('prefixes each client\'s inputs and drops a closed client\'s', async () => {
		const session = new FakeSession();
		const { bridge } = createBridge(session);
		bridge.updateInput('a', { kind: 'composer', text: 'from a' });
		bridge.updateInput('b', { kind: 'composer', text: 'from b' });
		assert.deepStrictEqual(session.inputs.map(i => [i.inputId, i.text, i.length]), [['ahp-draft:a', 'from a', 6], ['ahp-draft:b', 'from b', 6]]);
		assert.ok(session.inputs[1].version > session.inputs[0].version);

		bridge.clientDisconnected('a');
		assert.deepStrictEqual(session.inputs.at(-1), { inputId: 'ahp-draft:a', version: session.inputs.at(-1)!.version, target: 'composer', length: 0, focused: false });
	});

	test('reports each window\'s presence with its id and surface, and closes a window that goes', () => {
		const session = new FakeSession();
		const { bridge } = createBridge(session);
		bridge.updatePresence('a', { chat: CHAT.toString(), clientFocused: false, sessionVisible: true, inputFocused: true, windowKind: 'editor', surface: 'chatEditor' });
		bridge.updatePresence('b', { chat: CHAT.toString(), clientFocused: true, sessionVisible: true, inputFocused: false, windowKind: 'agents' });
		bridge.updatePresence('b', undefined);
		assert.deepStrictEqual(session.presence, [
			{ clientFocused: false, sessionVisible: true, inputFocused: true, windowKind: 'editor', surface: 'chatEditor', windowId: 'a' },
			{ clientFocused: true, sessionVisible: true, inputFocused: false, windowKind: 'agents', windowId: 'b' },
			{ clientFocused: false, sessionVisible: false, inputFocused: false, windowId: 'b', windowClosed: true },
		]);
	});

	test('sends presence once per change and re-sends the composer when its focus changes', () => {
		const session = new FakeSession();
		const { bridge } = createBridge(session);
		const visible = { chat: CHAT.toString(), clientFocused: true, sessionVisible: true, inputFocused: false };
		bridge.updateInput('a', { kind: 'composer', text: 'hi' });
		bridge.updatePresence('a', visible);
		bridge.updatePresence('a', visible);
		assert.strictEqual(session.presence.length, 1);
		bridge.updatePresence('a', { ...visible, inputFocused: true });
		assert.deepStrictEqual(session.inputs.map(i => i.focused), [false, true]);
		bridge.clientDisconnected('a');
		assert.deepStrictEqual(session.presence.at(-1), { clientFocused: false, sessionVisible: false, inputFocused: false, windowId: 'a', windowClosed: true });
	});

	test('a settings change updates the live session\'s options, then re-reads its state', async () => {
		const session = new FakeSession();
		session.getResult = { epoch: 0, revision: 0, suggestions: [], active: false };
		const { bridge, published } = createBridge(session, { state: { active: false, reason: 'not_requested', userFacing: false, harness: { answerQuestions: false, applySteers: false } } });
		session.getResult = { epoch: 1, revision: 0, suggestions: [], active: true, state: ON };
		await bridge.updateOptions({ enabled: true });
		assert.deepStrictEqual(session.optionUpdates, [{ execution: { nextActionPrediction: { enabled: true } } }]);
		assert.deepStrictEqual(published.at(-1)?.state, { owned: true, active: true, userFacing: true, harness: { answerQuestions: false, applySteers: false } });
	});

	test('a runtime without the methods reads as not served', async () => {
		const session = new FakeSession();
		session.rpc.nextActionPrediction.get = async () => { throw Object.assign(new Error('Method not found'), { code: -32601 }); };
		const { bridge, published } = createBridge(session);
		await bridge.start();
		assert.strictEqual(bridge.owned, false);
		assert.strictEqual(published.at(-1)?.state?.owned, false);
	});

	test('the hub sends the user\'s moves once to each runtime and replays presence to a new bridge', async () => {
		const store = disposables.add(new DisposableStore());
		const hub = store.add(new CopilotNextActionPredictionHub());
		const runtime = {};
		const [s1, s2, s3] = [new FakeSession(), new FakeSession(), new FakeSession()];
		const b1 = createBridge(s1, { runtime, chat: URI.parse('agent-host-chat:/1') }).bridge;
		const b2 = createBridge(s2, { runtime, chat: URI.parse('agent-host-chat:/2') }).bridge;
		const b3 = createBridge(s3, { runtime: {}, chat: URI.parse('agent-host-chat:/3') }).bridge;
		for (const b of [b1, b2, b3]) {
			store.add(hub.register(b));
		}
		hub.reportActivity([{ kind: 'click', at: 1, area: 'editor' }]);
		assert.deepStrictEqual([s1.activity.length, s2.activity.length, s3.activity.length], [1, 0, 1]);

		hub.updatePresence('w', [{ chat: 'agent-host-chat:/4', clientFocused: true, sessionVisible: true, inputFocused: false }]);
		const s4 = new FakeSession();
		const b4 = createBridge(s4, { chat: URI.parse('agent-host-chat:/4') }).bridge;
		store.add(hub.register(b4));
		assert.deepStrictEqual(s4.presence, [{ clientFocused: true, sessionVisible: true, inputFocused: false, windowId: 'w' }]);
		await timeout(0);
	});

	test('runs 0.6.7\'s commands in the runtime for the chat\'s session, and none for a chat it doesn\'t serve', async () => {
		const store = disposables.add(new DisposableStore());
		const hub = store.add(new CopilotNextActionPredictionHub());
		const { bridge } = createBridge(new FakeSession());
		store.add(hub.register(bridge));
		assert.deepStrictEqual(await hub.command(CHAT, { command: 'getLog' }), { path: '/home/u/.copilot/next-action-prediction/logs/1.log', text: 'line' });
		assert.strictEqual((await hub.command(CHAT, { command: 'exportLogs', days: 3, parts: ['decisions'] }))?.path, '/home/u/nap-focus-exports/3.tar.gz');
		assert.deepStrictEqual(await hub.command(CHAT, { command: 'getTelemetryReport' }), { reports: [{ arm: 'all' }] });
		assert.deepStrictEqual(await hub.command(CHAT, { command: 'connectGitHub' }), { connected: true, account: 'octocat' });
		assert.strictEqual(await hub.command(URI.parse('agent-host-chat:/other'), { command: 'getLog' }), undefined);
	});
});

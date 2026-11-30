/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../../base/common/resources.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import type { IAgentHostNextActionPredictionPresence, IAgentHostNextActionPredictionReport, IAgentHostNextActionPredictionSessionsRequest, IAgentHostNextActionPredictionSnapshot, IAgentHostNextActionSuggestion } from '../../../../../../../platform/agentHost/common/agentHostNextActionPrediction.js';
import type { IAgentConnection } from '../../../../../../../platform/agentHost/common/agentService.js';
import { identityAgentHostResourceUriMapper } from '../../../../../../../platform/agentHost/common/agentHostUri.js';
import { AgentHostNextActionPredictionCapabilityMetaKey } from '../../../../../../../platform/agentHost/common/meta/agentNextActionPredictionMeta.js';
import type { IConfigurationChangeEvent } from '../../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import type { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../../../platform/log/common/log.js';
import type { IHostService } from '../../../../../../services/host/browser/host.js';
import type { IUserActivityCaptureService, IUserActivityEvent } from '../../../../../../services/userActivity/common/userActivityCapture.js';
import { AgentHostNextActionPredictionContribution, fitTranscript, isRuntimeSession, NAP_OWNER, presenceFor, replyIdForSend, reportForDraftResolution, reportForDraftState, reportForSuggestionState, reportOutsideSessions, shownInFor, toActivityEvent, toDraft, toInputSuggestion, toOutsideSessionEvent, toOutsideSessionInfo } from '../../../../browser/agentSessions/agentHost/agentHostNextActionPrediction.js';
import { agentHostNextActionPredictionRegistry } from '../../../../browser/agentSessions/agentHost/agentHostNextActionPredictionRegistry.js';
import { checkNextActionPredictionNow } from '../../../../browser/agentSessions/agentHost/agentHostNextActionPredictionActions.js';
import type { IChatWidgetService } from '../../../../browser/chat.js';
import { ChatDraftRequestService } from '../../../../browser/sessionObserver/chatDraftRequestService.js';
import { NextActionPredictionHarnessAnswerQuestionsSettingId, NextActionPredictionHarnessApplySteersSettingId } from '../../../../browser/sessionObserver/sessionObserver.contribution.js';
import { chatSessionAttentionRegistry, type IActiveChatSession, type IChatInputSuggestion, type IChatInputSuggestionEvent, type IChatInputSuggestionService, type IChatRequestSubmission, type IChatSessionAttentionService, type IChatSessionNotificationResult, type IChatSessionObservedInfo, type IChatSessionObserverService } from '../../../../common/sessionObserver/chatSessionObserver.js';

function suggestion(id: string, overrides: Partial<IAgentHostNextActionSuggestion> = {}): IAgentHostNextActionSuggestion {
	return { id, kind: 'reply', text: `text ${id}`, trigger: 'handback', createdAt: '2026-11-28T00:00:00.000Z', ...overrides };
}

suite('AgentHostNextActionPrediction', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	suite('snapshot → nap-seams shapes', () => {
		test('a plain reply is its text, for its turn', () => {
			assert.deepStrictEqual(toInputSuggestion(suggestion('r', { forTurnId: 't1' })), { id: 'r', validForTurn: 't1', text: 'text r' });
		});

		test('a legacy question\'s reply picks its options and adds its words, and an empty text never shows', () => {
			assert.deepStrictEqual(toInputSuggestion(suggestion('r', { text: '', answers: { request: 'user_input', requestId: 'ahp-1', fields: [{ selectedOptions: ['Blue'] }] } })),
				{ id: 'r', answer: { questionId: 'ahp-1', selectedOptions: ['Blue'] } });
			assert.deepStrictEqual(toInputSuggestion(suggestion('r', { answers: { request: 'user_input', requestId: 'ahp-1', fields: [{ text: 'because' }] } })),
				{ id: 'r', answer: { questionId: 'ahp-1', freeform: 'because' } });
		});

		test('a structured reply fills the carousel\'s pages by field name, in its order', () => {
			assert.deepStrictEqual(toInputSuggestion(suggestion('r', {
				answers: { request: 'elicitation', requestId: 'ahp-2', questionIds: ['color', 'size', 'note'], fields: [{ field: 'size', selectedOptions: ['L'] }, { field: 'note', text: 'thanks' }] },
			})), { id: 'r', answer: { questionId: 'ahp-2', questions: [{}, { selectedOptions: ['L'] }, { freeform: 'thanks' }] } });
			// Without the carousel's order, the runtime's (the request's property order).
			assert.deepStrictEqual(toInputSuggestion(suggestion('r', {
				answers: { request: 'elicitation', requestId: 'ahp-2', fields: [{ field: 'a', selectedOptions: ['x'] }, { field: 'b', text: 'y' }] },
			})), { id: 'r', answer: { questionId: 'ahp-2', questions: [{ selectedOptions: ['x'] }, { freeform: 'y' }] } });
		});

		test('a plan review\'s reply suggests its action and feedback', () => {
			assert.deepStrictEqual(toInputSuggestion(suggestion('r', { answers: { request: 'exit_plan_mode', requestId: 'ahp-3', fields: [{ selectedOptions: ['Approve'], text: 'go ahead' }] } })),
				{ id: 'r', answer: { reviewId: 'ahp-3', selectedOptions: ['Approve'], freeform: 'go ahead' } });
		});

		test('a steer is a NAP draft with its reason and the warning for a relayed instruction', () => {
			const session = URI.parse('agent-host-copilot:/s');
			const draft = toDraft(suggestion('s', { kind: 'steer', text: 'Run the tests', reason: 'They were skipped', externalInstruction: true }), session);
			assert.deepStrictEqual({ ...draft, session: draft.session.toString() }, {
				id: 's', owner: NAP_OWNER, session: session.toString(), text: 'Run the tests', label: 'Suggested by NAP', detail: 'They were skipped',
				warning: 'Relays someone else\'s instruction: check it before sending', createdAt: Date.parse('2026-11-28T00:00:00.000Z'),
			});
		});
	});

	suite('outcomes → reports', () => {
		const event = (state: IChatInputSuggestionEvent['state'], extra: Partial<IChatInputSuggestionEvent> = {}) => ({ id: 'r', state, ...extra });

		test('N2, the reply', () => {
			assert.deepStrictEqual(reportForSuggestionState(event('shown')), { suggestionId: 'r', action: 'shown' });
			assert.deepStrictEqual(reportForSuggestionState(event('hidden', { reason: 'userTypedFirst' })), { suggestionId: 'r', action: 'hidden', hiddenReason: 'userTypedFirst' });
			assert.deepStrictEqual(reportForSuggestionState(event('hidden', { reason: 'userTypingDisagreed' })), { suggestionId: 'r', action: 'hidden', hiddenReason: 'userTypingDisagreed' });
			assert.strictEqual(reportForSuggestionState(event('hidden', { reason: 'other' })), undefined);
			assert.deepStrictEqual(reportForSuggestionState(event('accepted', { acceptedChars: 12, selectedOptions: ['A', 'B'] })), { suggestionId: 'r', action: 'accepted', acceptedChars: 12, selectedOptions: 2 });
			assert.deepStrictEqual(reportForSuggestionState(event('partiallyAccepted', { acceptedChars: 3 })), { suggestionId: 'r', action: 'partiallyAccepted', acceptedChars: 3 });
			assert.deepStrictEqual(reportForSuggestionState(event('rejected')), { suggestionId: 'r', action: 'dismissed', reason: 'escape' });
			assert.strictEqual(reportForSuggestionState(event('superseded')), undefined);
			assert.strictEqual(reportForSuggestionState(event('invalidated')), undefined);
		});

		test('N3, the steer', () => {
			const draft = { id: 's' };
			assert.deepStrictEqual(reportForDraftState(draft, 'shown'), { suggestionId: 's', action: 'shown' });
			assert.deepStrictEqual(reportForDraftState(draft, 'editing'), { suggestionId: 's', action: 'editing' });
			assert.strictEqual(reportForDraftState(draft, 'hidden'), undefined);
			const resolved = (outcome: 'steered' | 'queued' | 'sent' | 'discarded' | 'expired', reason?: string) => reportForDraftResolution({ draft: toDraft(suggestion('s', { kind: 'steer' }), URI.parse('s:/')), outcome, ...(reason ? { reason } : {}) });
			assert.deepStrictEqual(resolved('discarded', 'escape'), { suggestionId: 's', action: 'dismissed', reason: 'escape' });
			assert.deepStrictEqual(resolved('discarded', 'too_pushy'), { suggestionId: 's', action: 'dismissed', reason: 'too_pushy' });
			assert.deepStrictEqual(resolved('discarded'), { suggestionId: 's', action: 'dismissed' });
			for (const outcome of ['steered', 'queued', 'sent', 'expired'] as const) {
				assert.strictEqual(resolved(outcome), undefined, outcome);
			}
		});

		test('presence uses 0.6.7\'s exact labels', () => {
			assert.strictEqual(shownInFor({ host: 'agentsWindow', windowKind: 'agents' }), undefined);
			assert.strictEqual(shownInFor({ host: 'chatEditor', windowKind: 'editor' }), 'open in a chat editor');
			assert.strictEqual(shownInFor({ host: 'quickChat', windowKind: 'editor' }), 'open in quick chat');
			assert.strictEqual(shownInFor({ host: 'chatView', windowKind: 'editor' }), 'open in the Chat view');
			const active: IActiveChatSession = { resource: URI.parse('s:/'), host: 'chatEditor', windowKind: 'editor', windowFocused: true, inputFocused: true };
			assert.deepStrictEqual(presenceFor('c', active, true), { chat: 'c', clientFocused: true, sessionVisible: true, inputFocused: true, windowKind: 'editor', shownIn: 'open in a chat editor' });
			assert.deepStrictEqual(presenceFor('c', undefined, false), { chat: 'c', clientFocused: false, sessionVisible: false, inputFocused: false });
		});

		test('the take-and-still-starts-with rule', () => {
			const taken = { id: 'r', inputAfterTake: 'Yes, please run   the Tests now', acceptedChars: 31 };
			assert.strictEqual(replyIdForSend('yes, please run the tests now and commit', taken), 'r');
			assert.strictEqual(replyIdForSend('Yes, please run the tests', taken), 'r');
			assert.strictEqual(replyIdForSend('No, stop', taken), undefined);
			// Only what Tab took counts, at most 20 characters of it.
			assert.strictEqual(replyIdForSend('Yes, I changed my mind', { ...taken, acceptedChars: 3 }), 'r');
			assert.strictEqual(replyIdForSend('anything', undefined), undefined);
		});
	});

	test('"Check This Session Now" asks the runtime to suggest for the session shown, and only one it serves', () => {
		const resource = URI.parse('agent-host-copilot:/check-now');
		const asked: { chat: string; request: object }[] = [];
		const connection = upcastPartial<IAgentConnection>({ nextActionPrediction: upcastPartial<NonNullable<IAgentConnection['nextActionPrediction']>>({ suggest: async (chat, request) => { asked.push({ chat: chat.toString(), request }); return undefined; } }) });
		agentHostNextActionPredictionRegistry.bind(resource, 'ahp-chat:/check-now', connection);

		assert.deepStrictEqual([checkNextActionPredictionNow(undefined), checkNextActionPredictionNow(resource), checkNextActionPredictionNow(URI.parse('agent-host-claude:/other'))], ['noSession', 'notServed', 'notServed']);
		agentHostNextActionPredictionRegistry.setServed(resource, true);
		try {
			assert.strictEqual(checkNextActionPredictionNow(resource), 'requested');
		} finally {
			agentHostNextActionPredictionRegistry.setServed(resource, false);
		}
		assert.deepStrictEqual(asked, [{ chat: 'ahp-chat:/check-now', request: {} }]);
	});

	suite('sessions the runtime doesn\'t run', () => {
		const info: IChatSessionObservedInfo = {
			resource: URI.parse('vscode-chat-session://local/1'), provider: 'local', title: 'Local', status: 'waiting', createdAt: 1, lastActivityAt: 2,
			readState: { isRead: true }, archived: false, workspace: { folder: URI.file('/repo') },
			capabilities: { steering: true, queueing: true, inputSuggestions: true, questions: true, planReview: true },
			fidelity: { reasoning: 'none', toolOutput: 'truncated', diffs: 'none', timestamps: 'perTurn', modelCalls: false, liveWithoutWidget: false, liveLatencyMs: 0 },
		};

		test('the runtime\'s own sessions are never sent', () => {
			assert.strictEqual(isRuntimeSession({ provider: 'agentHost', harness: 'copilot' }), true);
			assert.strictEqual(isRuntimeSession({ provider: 'copilotCli' }), true);
			assert.strictEqual(isRuntimeSession({ provider: 'agentHost', harness: 'claude' }), false);
			assert.strictEqual(isRuntimeSession({ provider: 'local' }), false);
			assert.strictEqual(isRuntimeSession({ provider: 'cloud' }), false);
		});

		test('infos and events are plain JSON in the session contract', () => {
			const converted = toOutsideSessionInfo(info);
			assert.strictEqual(converted.resource, 'vscode-chat-session://local/1');
			assert.deepStrictEqual(converted.workspace, { folder: URI.file('/repo').toString() });
			assert.deepStrictEqual(converted.capabilities, info.capabilities);

			const message = { seq: 1, id: 'e1', at: 3, kind: 'userMessage', text: 'hi', origin: 'user', attachments: [{ kind: 'selection', label: 'a.ts', uri: URI.file('/a.ts'), range: { startLineNumber: 2, endLineNumber: 4 } }] };
			assert.deepStrictEqual(toOutsideSessionEvent(message, true).attachments, [{ kind: 'selection', label: 'a.ts', uri: URI.file('/a.ts').toString(), range: { startLine: 2, endLine: 4 } }]);
			const input = { seq: 2, id: 'e2', at: 4, kind: 'input', textLength: 5, text: 'draft' };
			assert.deepStrictEqual(toOutsideSessionEvent(input, false), { seq: 2, id: 'e2', at: 4, kind: 'input', textLength: 5 });
			assert.deepStrictEqual(toOutsideSessionEvent(input, true), input);
		});

		test('a transcript too large for one call is sent in parts the runtime asks for in turn', () => {
			const events = [1, 2, 3, 4].map(n => ({ seq: n, id: `e${n}`, at: n * 10, kind: 'agentText', text: 'x'.repeat(1000), final: true }));
			// All of it fits: it brings the transcript to the info's time.
			assert.deepStrictEqual(fitTranscript('r', 99, 0, events, 10_000)?.events.length, 4);
			assert.strictEqual(fitTranscript('r', 99, 0, events, 10_000)?.lastActivityAt, 99);
			// A part brings it to its last event's time, so the runtime wants the rest from where it ends.
			const part = fitTranscript('r', 99, 2, events.slice(2), 2_200);
			assert.deepStrictEqual({ from: part?.from, count: part?.events.length, lastActivityAt: part?.lastActivityAt }, { from: 2, count: 1, lastActivityAt: 30 });
			assert.strictEqual(fitTranscript('r', 99, 0, events, 1_500), undefined);
			// A part is stamped before the info's time even when its last event isn't, so the runtime asks for the rest.
			assert.strictEqual(fitTranscript('r', 25, 0, events, 4_400)?.lastActivityAt, 24);
		});

		test('each part the runtime asks for is sent once per run, so a runtime that keeps asking ends the run (D)', async () => {
			const unreadable = { ...info, resource: URI.parse('vscode-chat-session://local/2') };
			const events = [{ seq: 1, id: 'e1', at: 1, kind: 'agentText', text: 'a', final: true }];
			const calls: IAgentHostNextActionPredictionSessionsRequest[] = [];
			const reads: string[] = [];
			// It holds 5 events of a log that now has 1 (an edited request): it keeps asking from 5, and for the unreadable one.
			const wanted = [{ resource: info.resource.toString(), from: 5 }, { resource: unreadable.resource.toString(), from: 0 }];
			await reportOutsideSessions(async request => { calls.push(request); return { wanted }; }, [info, unreadable], async (i, from) => {
				reads.push(`${i.resource.toString()}@${from}`);
				return isEqual(i.resource, info.resource) ? fitTranscript(i.resource.toString(), i.lastActivityAt, 0, events) : undefined;
			}, new Map());
			assert.deepStrictEqual(calls.map(c => c.sessions ? 'list' : c.transcripts?.map(t => `${t.resource}@${t.from}`)), ['list', [`${info.resource.toString()}@0`]]);
			assert.deepStrictEqual(reads, [`${info.resource.toString()}@5`, `${unreadable.resource.toString()}@0`]);
		});
	});

	test('activity kinds map as 0.6.7\'s', () => {
		const e = (kind: IUserActivityEvent['kind']): IUserActivityEvent => ({ kind, time: 5, target: { area: 'editor', uri: URI.file('/a.ts'), line: 3, label: '' }, detail: {} });
		assert.deepStrictEqual(toActivityEvent(e('selection'), 'w1'), { kind: 'select', at: 5, area: 'editor', uri: URI.file('/a.ts').toString(), line: 3, window: 'w1' });
		assert.deepStrictEqual(['openEditor', 'sessionSwitch', 'windowFocus', 'paste'].map(k => toActivityEvent(e(k as IUserActivityEvent['kind']), 'w').kind), ['editor', 'session', 'window', 'paste']);
	});

	suite('the feeder', () => {
		let resourceSeq = 0;

		class FakeSuggestions implements Partial<IChatInputSuggestionService> {
			readonly set: (IChatInputSuggestion | undefined)[] = [];
			current: (IChatInputSuggestion & { owner: string }) | undefined;
			accepts = true;
			readonly state = new Emitter<IChatInputSuggestionEvent>();
			readonly submit = new Emitter<IChatRequestSubmission>();
			readonly onDidChangeSuggestionState = this.state.event;
			readonly onDidSubmitRequest = this.submit.event;
			setSuggestion(owner: string, _session: URI, s: IChatInputSuggestion | undefined): boolean {
				if (s && !this.accepts) {
					return false;
				}
				this.set.push(s);
				this.current = s && { ...s, owner };
				return true;
			}
			getSuggestion() { return this.current; }
			dispose() { this.state.dispose(); this.submit.dispose(); }
		}

		interface ISetupOptions {
			/** The connection is the window's ambient one, watched from the start. */
			readonly ambient?: boolean;
			/** The window's agent host serves sessions it doesn't show: the chat isn't bound here. */
			readonly unbound?: boolean;
			readonly get?: () => IAgentHostNextActionPredictionSnapshot | undefined;
			readonly list?: (chat: string) => readonly IAgentHostNextActionPredictionSnapshot[];
			readonly configuration?: TestConfigurationService;
		}

		function setup(options: ISetupOptions = {}) {
			const store = disposables.add(new DisposableStore());
			const resource = URI.parse(`agent-host-copilot:/session-${++resourceSeq}`);
			const chat = `ahp-chat:/chat-${resourceSeq}`;
			const reports: IAgentHostNextActionPredictionReport[] = [];
			const presence: (readonly IAgentHostNextActionPredictionPresence[])[] = [];
			// What the window sent of its own data: the user's moves (capture started), other sessions, edit decisions.
			const ownData = { captures: 0, sessions: 0, editDecisions: 0 };
			const changes = store.add(new Emitter<IAgentHostNextActionPredictionSnapshot>());
			// What the host holds: the last snapshot it pushed, which a get or a list reads when it gets to it.
			let last: IAgentHostNextActionPredictionSnapshot | undefined;
			store.add(changes.event(snapshot => last = snapshot));
			const initialized = () => ({ protocolVersion: '1', serverSeq: 0, snapshots: [], _meta: { [AgentHostNextActionPredictionCapabilityMetaKey]: true } }) as never;
			const initializeResult = observableValue('init', initialized());
			const connection = upcastPartial<IAgentConnection>({
				clientId: 'window-1',
				initializeResult,
				resourceUris: identityAgentHostResourceUriMapper,
				nextActionPrediction: {
					onDidChange: changes.event,
					get: async () => { await Promise.resolve(); return options.get ? options.get() : last; },
					list: async () => { await Promise.resolve(); return options.list ? options.list(chat) : last ? [last] : []; },
					suggest: async () => undefined,
					report: async (_chat, r) => { reports.push(r); },
					updatePresence: async p => { presence.push(p); },
					reportActivity: async () => { },
					reportSessions: async () => { ownData.sessions++; return { wanted: [] }; },
					reportEditDecision: async () => { ownData.editDecisions++; },
				},
			});
			const connections = { ambientConnection: connection, findSessionResource: () => resource };
			const suggestions = new FakeSuggestions();
			store.add(toDisposable(() => suggestions.dispose()));
			const drafts = store.add(new ChatDraftRequestService());
			const notifications: string[] = [];
			const notify: IChatSessionNotificationResult = { shown: false, reason: 'windowFocused', clicked: Promise.resolve(false) };
			const attention = upcastPartial<IChatSessionAttentionService>({ notify: async (_owner, _session, n) => { notifications.push(n.body); return notify; } });
			const activeSessions: IActiveChatSession[] = [];
			const activeChanged = store.add(new Emitter<readonly IActiveChatSession[]>());
			const observer = upcastPartial<IChatSessionObserverService>({
				get activeSessions() { return activeSessions; },
				onDidChangeActiveSessions: activeChanged.event,
				onDidChangeSessions: Event.None,
				getSessions: async () => [],
			});
			const feeder = store.add(new AgentHostNextActionPredictionContribution(
				suggestions as unknown as IChatInputSuggestionService,
				drafts,
				attention,
				observer,
				upcastPartial<IChatWidgetService>({ getAllWidgets: () => [], onDidAddWidget: Event.None, onDidRemoveWidget: Event.None }),
				options.configuration ?? new TestConfigurationService(),
				upcastPartial<IHostService>({ hasFocus: true, onDidChangeFocus: Event.None }),
				upcastPartial<IUserActivityCaptureService>({ onDidRecord: Event.None, start: () => { ownData.captures++; return toDisposable(() => { }); } }),
				upcastPartial<IInstantiationService>({
					invokeFunction: ((fn: (accessor: { get(): unknown }) => unknown) => {
						if (!options.ambient) {
							throw new Error('no agent hosts');
						}
						return fn({ get: () => connections });
					}) as never,
				}),
				new NullLogService(),
			));
			if (!options.unbound) {
				agentHostNextActionPredictionRegistry.bind(resource, chat, connection);
			}
			let revision = 0;
			const push = (suggestions: IAgentHostNextActionSuggestion[], suggestionId?: string) => changes.fire({
				session: 'ahp-session:/s', chat, epoch: 1, revision: ++revision, suggestions,
				state: { owned: true, active: true, userFacing: true, harness: { answerQuestions: false, applySteers: false } },
				...(suggestionId ? { suggestionId } : {}),
			});
			const fire = (e: Partial<IChatInputSuggestionEvent> & Pick<IChatInputSuggestionEvent, 'id' | 'state'>) => suggestions.state.fire({ session: resource, owner: NAP_OWNER, host: 'chatView', ...e });
			store.add(toDisposable(() => chatSessionAttentionRegistry.set(NAP_OWNER, resource, undefined)));
			// A new connection to the host (a reconnect, or a restarted host).
			const reinitialize = () => initializeResult.set(initialized(), undefined);
			return { feeder, connection, ownData, resource, chat, reports, presence, suggestions, drafts, notifications, activeSessions, activeChanged, push, pushSnapshot: (snapshot: IAgentHostNextActionPredictionSnapshot) => changes.fire(snapshot), fire, reinitialize };
		}

		test('renders the reply and reports each N2 outcome once', () => {
			const { resource, reports, suggestions, push, fire } = setup();
			push([suggestion('r1')]);
			assert.deepStrictEqual(suggestions.set, [{ id: 'r1', text: 'text r1' }]);
			assert.strictEqual(agentHostNextActionPredictionRegistry.isServed(resource), true);

			fire({ id: 'r1', state: 'shown' });
			fire({ id: 'r1', state: 'shown' });
			fire({ id: 'r1', state: 'hidden', reason: 'userTypingDisagreed' });
			fire({ id: 'r1', state: 'partiallyAccepted', acceptedChars: 4 });
			fire({ id: 'r1', state: 'rejected' });
			fire({ id: 'r1', state: 'superseded' });
			fire({ id: 'other', state: 'shown', owner: 'another.owner' });
			assert.deepStrictEqual(reports, [
				{ suggestionId: 'r1', action: 'shown' },
				{ suggestionId: 'r1', action: 'hidden', hiddenReason: 'userTypingDisagreed' },
				{ suggestionId: 'r1', action: 'partiallyAccepted', acceptedChars: 4 },
				{ suggestionId: 'r1', action: 'dismissed', reason: 'escape' },
			]);

			// A reply the inputs can't take (they hold the user's words) is reported kept, and the superseded one cleared.
			suggestions.accepts = false;
			push([suggestion('r2')]);
			assert.deepStrictEqual(reports.at(-1), { suggestionId: 'r2', action: 'hidden', hiddenReason: 'client_kept_input' });
			assert.strictEqual(suggestions.set.at(-1), undefined);

			// Withdrawn: cleared from the inputs.
			suggestions.accepts = true;
			push([suggestion('r3')]);
			push([]);
			assert.deepStrictEqual(suggestions.set.slice(-2), [{ id: 'r3', text: 'text r3' }, undefined]);
		});

		test('an answer from the suggestion is linked with used before it completes the request', () => {
			const { resource, reports, suggestions, push } = setup();
			push([suggestion('q', { text: '', answers: { request: 'user_input', requestId: 'ahp-1', fields: [{ selectedOptions: ['Blue'] }] } })]);
			suggestions.submit.fire({ session: resource, requestId: 'x', text: 'Blue', kind: 'answer', host: 'chatView', fromSuggestion: { id: 'q', owner: NAP_OWNER, acceptedChars: 0 } });
			suggestions.submit.fire({ session: resource, requestId: 'y', text: 'Red', kind: 'answer', host: 'chatView' });
			assert.deepStrictEqual(reports, [{ suggestionId: 'q', action: 'used', requestId: 'ahp-1' }]);
		});

		test('a send that took the reply carries its id; one that didn\'t carries none', () => {
			const { resource, suggestions, push, fire } = setup();
			push([suggestion('r', { text: 'Run the tests' })]);
			fire({ id: 'r', state: 'accepted', acceptedChars: 13 });
			// A queued message is built before the chat service accepts it: from the services' state.
			assert.strictEqual(agentHostNextActionPredictionRegistry.attributionFor(resource, 'run the tests please', 'queue'), 'r');
			assert.strictEqual(agentHostNextActionPredictionRegistry.attributionFor(resource, 'something else', 'queue'), undefined);
			// A send is accepted first: its submission carries the suggestion.
			suggestions.submit.fire({ session: resource, requestId: 'x', text: 'Run the tests', kind: 'send', host: 'chatView', fromSuggestion: { id: 'r', owner: NAP_OWNER, acceptedChars: 13 } });
			suggestions.current = undefined;
			assert.strictEqual(agentHostNextActionPredictionRegistry.attributionFor(resource, 'Run the tests', 'send'), 'r');
			assert.strictEqual(agentHostNextActionPredictionRegistry.attributionFor(resource, 'Run the tests', 'send'), undefined);
		});

		test('renders the steer, notifies from one window, and reports each N3 outcome', async () => {
			const { resource, reports, drafts, notifications, push } = setup();
			push([suggestion('s1', { kind: 'steer', reason: 'Tests were skipped' })], 's1');
			assert.deepStrictEqual(drafts.getDrafts(resource).map(d => [d.id, d.owner, d.detail]), [['s1', NAP_OWNER, 'Tests were skipped']]);
			assert.strictEqual(chatSessionAttentionRegistry.get(resource)?.tooltip, 'NAP drafted a steer: Tests were skipped');
			await timeout(0);
			assert.deepStrictEqual(notifications, ['NAP drafted a steer: Tests were skipped']);
			assert.deepStrictEqual(reports.at(-1), { suggestionId: 's1', action: 'notification', notification: { state: 'skipped', reason: 'windowFocused' } });

			drafts.reportDraftState('s1', 'shown', 'chatView');
			drafts.reportDraftState('s1', 'editing', 'chatView');
			assert.deepStrictEqual(reports.slice(-2), [{ suggestionId: 's1', action: 'shown' }, { suggestionId: 's1', action: 'editing' }]);
			// The runtime withdraws an edited steer from every client; here it stays the input's, with its id.
			push([]);
			assert.strictEqual(drafts.editingDraft(resource)?.id, 's1');
			assert.strictEqual(agentHostNextActionPredictionRegistry.attributionFor(resource, 'Run the tests, edited', 'steer'), 's1');
			assert.strictEqual(chatSessionAttentionRegistry.get(resource), undefined);

			// A steer that's withdrawn before anyone took it expires; a discarded one reports why.
			push([suggestion('s2', { kind: 'steer' })]);
			push([]);
			assert.strictEqual(drafts.getDraft('s2'), undefined);
			push([suggestion('s3', { kind: 'steer' })]);
			drafts.resolveDraft('s3', 'discarded', { reason: 'not_now' });
			assert.deepStrictEqual(reports.at(-1), { suggestionId: 's3', action: 'dismissed', reason: 'not_now' });
			// A change that isn't about the steer, and a steer already notified, never notify.
			assert.strictEqual(notifications.length, 1);
		});

		test('reports presence for the chats it shows', async () => {
			const { resource, chat, presence, activeSessions, activeChanged, push } = setup();
			push([]);
			activeSessions.push({ resource, host: 'agentsWindow', windowKind: 'agents', windowFocused: true, inputFocused: true });
			activeChanged.fire(activeSessions);
			await timeout(80);
			assert.deepStrictEqual(presence.at(-1)?.find(p => p.chat === chat), { chat, clientFocused: true, sessionVisible: true, inputFocused: true, windowKind: 'agents' });
		});

		test('a served session reads as served while it is inactive, from its first snapshot', () => {
			const { resource, chat, suggestions, pushSnapshot } = setup();
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 0, revision: 0, suggestions: [], seq: 1, state: { owned: true, active: false, reason: 'flag_off', userFacing: false, harness: { answerQuestions: false, applySteers: false } } });
			assert.strictEqual(agentHostNextActionPredictionRegistry.isServed(resource), true);
			// The same snapshot again (a window's reconnect) changes nothing, and still reads as served.
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 0, revision: 0, suggestions: [], seq: 1, state: { owned: true, active: false, reason: 'flag_off', userFacing: false, harness: { answerQuestions: false, applySteers: false } } });
			assert.strictEqual(agentHostNextActionPredictionRegistry.isServed(resource), true);
			assert.deepStrictEqual(suggestions.set, []);
		});

		test('takes a republish of the same (epoch, revision) with a higher publish counter, and nothing older', () => {
			const { chat, suggestions, pushSnapshot } = setup();
			const state = { owned: true, active: true, userFacing: true, harness: { answerQuestions: false, applySteers: false } };
			const reply = (requestId: string) => suggestion('q', { text: '', answers: { request: 'user_input', requestId, fields: [{ selectedOptions: ['Blue'] }] } });
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 2, revision: 5, suggestions: [reply('rt-1')], seq: 10, state });
			// The host linked the runtime's request id to its own: the same pair, published again.
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 2, revision: 5, suggestions: [reply('ahp-1')], seq: 11, state });
			// A late get of the earlier publish changes nothing.
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 2, revision: 5, suggestions: [reply('rt-1')], seq: 10, state });
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 2, revision: 4, suggestions: [], seq: 12, state });
			assert.deepStrictEqual(suggestions.set.map(x => x?.answer?.questionId), ['rt-1', 'ahp-1']);
		});

		test('a window opened after the host published reads a served, inactive session it doesn\'t show as served (A)', async () => {
			const state = { owned: true, active: false, reason: 'policy', userFacing: false, harness: { answerQuestions: false, applySteers: false } };
			const { resource } = setup({ ambient: true, unbound: true, list: chat => [{ session: 'ahp-session:/s', chat, epoch: 0, revision: 0, suggestions: [], seq: 3, state }] });
			await timeout(0);
			assert.strictEqual(agentHostNextActionPredictionRegistry.isServed(resource), true);
		});

		test('after a reconnect to a restarted host, its lower publish counter is taken, and a chat it no longer serves is forgotten (B)', async () => {
			let served = true;
			const { resource, chat, suggestions, pushSnapshot, reinitialize } = setup({ list: chat => served ? [{ session: 'ahp-session:/s', chat, epoch: 2, revision: 5, suggestions: [], seq: 1, state: { owned: true, active: false, reason: 'off_arm', userFacing: false, harness: { answerQuestions: false, applySteers: false } } }] : [] });
			const on = { owned: true, active: true, userFacing: true, harness: { answerQuestions: false, applySteers: false } };
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 2, revision: 5, suggestions: [suggestion('r')], seq: 40, state: on });
			assert.deepStrictEqual(suggestions.set.map(x => x?.id), ['r']);
			// The restarted host counts from 1 again; its first snapshot says the session is now off.
			reinitialize();
			await timeout(0);
			assert.deepStrictEqual(suggestions.set.map(x => x?.id), ['r', undefined]);
			assert.strictEqual(agentHostNextActionPredictionRegistry.isServed(resource), true);
			served = false;
			reinitialize();
			await timeout(0);
			assert.strictEqual(agentHostNextActionPredictionRegistry.isServed(resource), false);
		});

		test('a get that finds no bridge clears what the window holds and the served flag (B)', async () => {
			let served = true;
			const { resource, chat, connection } = setup({
				ambient: true, unbound: true,
				get: () => undefined,
				list: chat => served ? [{ session: 'ahp-session:/s', chat, epoch: 0, revision: 0, suggestions: [], seq: 1, state: { owned: true, active: false, reason: 'policy', userFacing: false, harness: { answerQuestions: false, applySteers: false } } }] : [],
			});
			await timeout(0);
			assert.strictEqual(agentHostNextActionPredictionRegistry.isServed(resource), true);
			// The session ended in the host; the window then opens the chat and reads it.
			served = false;
			agentHostNextActionPredictionRegistry.bind(resource, chat, connection);
			await timeout(0);
			assert.strictEqual(agentHostNextActionPredictionRegistry.isServed(resource), false);
		});

		test('the window sends its own data only under VS Code\'s own opt-in, never because the runtime is active', async () => {
			const configuration = new TestConfigurationService();
			const changed = (key: string, value: boolean) => {
				configuration.setUserConfiguration(key, value);
				configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: (k: string) => k === key }));
			};
			const { resource, chat, ownData, pushSnapshot } = setup({ configuration });
			// Resumed with another client's stored policy: active, applySteers on, not shown here.
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 1, revision: 1, suggestions: [], seq: 1, state: { owned: true, active: true, userFacing: false, harness: { answerQuestions: false, applySteers: true } } });
			agentHostNextActionPredictionRegistry.reportEditDecision(resource, [URI.file('/a.ts')], 'kept');
			assert.deepStrictEqual(ownData, { captures: 0, sessions: 0, editDecisions: 0 });
			// VS Code's own setting for a harness the session doesn't run isn't an opt-in for it.
			changed(NextActionPredictionHarnessAnswerQuestionsSettingId, true);
			assert.deepStrictEqual(ownData, { captures: 0, sessions: 0, editDecisions: 0 });
			changed(NextActionPredictionHarnessApplySteersSettingId, true);
			agentHostNextActionPredictionRegistry.reportEditDecision(resource, [URI.file('/a.ts')], 'kept');
			assert.deepStrictEqual({ captures: ownData.captures, editDecisions: ownData.editDecisions }, { captures: 1, editDecisions: 1 });
		});

		test('a harness-only session renders nothing and reports nothing', () => {
			const { reports, suggestions, drafts, resource, chat, pushSnapshot, fire } = setup();
			pushSnapshot({
				session: 'ahp-session:/s', chat, epoch: 9, revision: 1, suggestions: [suggestion('r'), suggestion('s', { kind: 'steer' })], suggestionId: 's',
				state: { owned: true, active: true, userFacing: false, harness: { answerQuestions: true, applySteers: true } },
			});
			fire({ id: 'r', state: 'shown' });
			assert.deepStrictEqual(suggestions.set, []);
			assert.deepStrictEqual(drafts.getDrafts(resource), []);
			assert.deepStrictEqual(reports, []);
			assert.strictEqual(agentHostNextActionPredictionRegistry.isServed(resource), true);
		});
	});
});

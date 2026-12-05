/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../../../base/common/map.js';
import { observableValue } from '../../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../../base/common/resources.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../../../base/test/common/virtualScheduling/index.js';
import type { ITextModel } from '../../../../../../../editor/common/model.js';
import type { IAgentHostNextActionPredictionPresence, IAgentHostNextActionPredictionReport, IAgentHostNextActionPredictionSessionsRequest, IAgentHostNextActionPredictionSnapshot, IAgentHostNextActionSuggestion } from '../../../../../../../platform/agentHost/common/agentHostNextActionPrediction.js';
import type { IAgentConnection } from '../../../../../../../platform/agentHost/common/agentService.js';
import { identityAgentHostResourceUriMapper } from '../../../../../../../platform/agentHost/common/agentHostUri.js';
import { AgentHostNextActionPredictionCapabilityMetaKey } from '../../../../../../../platform/agentHost/common/meta/agentNextActionPredictionMeta.js';
import { AgentHostConfigurationSyncTarget, resolveAgentHostConfigurationSyncPatch } from '../../../../../../../platform/agentHost/common/agentHostConfigurationSync.js';
import { AgentHostNextActionPredictionEnabledConfigKey, AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey, AgentHostNextActionPredictionHarnessApplySteersConfigKey } from '../../../../../../../platform/agentHost/common/agentHostSchema.js';
import { ChatAIDisabledSettingId } from '../../../../../../../platform/chat/common/chatSettings.js';
import type { IConfigurationChangeEvent, IConfigurationService, IConfigurationValue } from '../../../../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../../../platform/configuration/common/configurationRegistry.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import type { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../../../platform/log/common/log.js';
import { Registry } from '../../../../../../../platform/registry/common/platform.js';
import { InMemoryStorageService, type IStorageService } from '../../../../../../../platform/storage/common/storage.js';
import type { ICodeEditor } from '../../../../../../../editor/browser/editorBrowser.js';
import type { ICodeEditorService } from '../../../../../../../editor/browser/services/codeEditorService.js';
import type { IHostService } from '../../../../../../services/host/browser/host.js';
import { AgentHostNextActionPredictionContribution, isRuntimeSession, NAP_OWNER, presenceFor, reportForDraftResolution, reportForDraftState, reportForSuggestionState, toDraft, toInputSuggestion, toReportedSession, turnsOf } from '../../../../browser/agentSessions/agentHost/agentHostNextActionPrediction.js';
import { agentHostNextActionPredictionRegistry } from '../../../../browser/agentSessions/agentHost/agentHostNextActionPredictionRegistry.js';
import type { IChatWidget, IChatWidgetService } from '../../../../browser/chat.js';
import { ChatDraftRequestService } from '../../../../browser/sessionObserver/chatDraftRequestService.js';
import { chatSessionAttentionRegistry, type IActiveChatSession, type IChatInputSuggestion, type IChatInputSuggestionEvent, type IChatInputSuggestionService, type IChatRequestSubmission, type IChatSessionAttentionService, type IChatSessionNotificationResult, type IChatSessionEvent, type IChatSessionObservedInfo, type IChatSessionObserverService, type IChatSessionsObservedChangeEvent, type IChatSessionTranscript, NextActionPredictionEnabledSettingId } from '../../../../common/sessionObserver/chatSessionObserver.js';
// Registers the Next Action Prediction settings the agent host mirrors.
import '../../../../browser/sessionObserver/sessionObserver.contribution.js';

function suggestion(id: string, overrides: Partial<IAgentHostNextActionSuggestion> = {}): IAgentHostNextActionSuggestion {
	return { id, kind: 'reply', text: `text ${id}`, trigger: 'handback', createdAt: '2026-11-28T00:00:00.000Z', ...overrides };
}

suite('AgentHostNextActionPrediction', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('registers a hidden, advanced, experimental, default-off setting', () => {
		const registry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
		const setting = registry.getExcludedConfigurationProperties()[NextActionPredictionEnabledSettingId];
		assert.deepStrictEqual({
			visible: registry.getConfigurationProperties()[NextActionPredictionEnabledSettingId],
			type: setting.type,
			default: setting.default,
			scope: setting.scope,
			included: setting.included,
			tags: setting.tags,
		}, { visible: undefined, type: 'boolean', default: false, scope: ConfigurationScope.APPLICATION, included: false, tags: ['experimental', 'advanced'] });
	});

	test('mirrors explicit enablement to the agent host, and leaves an unset one to the other windows on connect', () => {
		const patch = (values: Record<string, IConfigurationValue<unknown>>) => resolveAgentHostConfigurationSyncPatch({ inspect: <T>(key: string) => (values[key] ?? {}) as IConfigurationValue<T>, getValue: (key: string) => values[key]?.value, getConfigurationData: () => null } as IConfigurationService, AgentHostConfigurationSyncTarget.Local);
		const keys = [AgentHostNextActionPredictionEnabledConfigKey, AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey, AgentHostNextActionPredictionHarnessApplySteersConfigKey];
		const unset = patch({});
		assert.deepStrictEqual(keys.map(key => Object.hasOwn(unset, key)), [false, false, false]);
		const enabled = [true, false, null].map(userValue => patch({ [NextActionPredictionEnabledSettingId]: { value: userValue, userValue } })[AgentHostNextActionPredictionEnabledConfigKey]);
		assert.deepStrictEqual(enabled, [{ value: true }, { value: false }, undefined]);
		// With AI features disabled the host sees NAP off: no suggestions, and the harness neither answers nor applies.
		const aiDisabled = patch({ [ChatAIDisabledSettingId]: { value: true }, [NextActionPredictionEnabledSettingId]: { value: true, userValue: true } });
		assert.deepStrictEqual(keys.map(key => aiDisabled[key]), [{ value: false }, { value: false }, { value: false }]);
	});

	suite('snapshot → nap-seams shapes', () => {
		test('a plain reply is its text', () => {
			assert.deepStrictEqual(toInputSuggestion(suggestion('r')), { id: 'r', text: 'text r' });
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
				id: 's', owner: NAP_OWNER, session: session.toString(), text: 'Run the tests', label: 'Suggested by NAP', detail: 'They were skipped', requestMetadata: { 'copilot.nextActionSuggestionId': 's' },
				warning: 'Relays someone else\'s instruction: check it before sending', createdAt: Date.parse('2026-11-28T00:00:00.000Z'),
			});
		});
	});

	suite('outcomes → reports', () => {
		const event = (state: IChatInputSuggestionEvent['state'], extra: Partial<IChatInputSuggestionEvent> = {}) => ({ id: 'r', state, ...extra });

		test('N2, the reply', () => {
			assert.deepStrictEqual(reportForSuggestionState(event('shown')), { suggestionId: 'r', action: 'shown' });
			assert.strictEqual(reportForSuggestionState(event('hidden', { reason: 'userTypingDisagreed' })), undefined);
			// A take is reported right before the message sent from it.
			assert.strictEqual(reportForSuggestionState(event('accepted', { acceptedChars: 12 })), undefined);
			assert.strictEqual(reportForSuggestionState(event('partiallyAccepted', { acceptedChars: 3 })), undefined);
			assert.deepStrictEqual(reportForSuggestionState(event('rejected')), { suggestionId: 'r', action: 'dismissed', reason: 'escape' });
			assert.strictEqual(reportForSuggestionState(event('superseded')), undefined);
			assert.strictEqual(reportForSuggestionState(event('invalidated')), undefined);
		});

		test('N3, the steer', () => {
			const draft = { id: 's' };
			assert.deepStrictEqual(reportForDraftState(draft, 'shown'), { suggestionId: 's', action: 'shown' });
			assert.deepStrictEqual(reportForDraftState(draft, 'editing'), { suggestionId: 's', action: 'taken' });
			assert.strictEqual(reportForDraftState(draft, 'hidden'), undefined);
			const resolved = (outcome: 'steered' | 'queued' | 'sent' | 'discarded' | 'expired', reason?: string) => reportForDraftResolution({ draft: toDraft(suggestion('s', { kind: 'steer' }), URI.parse('s:/')), outcome, ...(reason ? { reason } : {}) });
			assert.deepStrictEqual(resolved('discarded', 'escape'), { suggestionId: 's', action: 'dismissed', reason: 'escape' });
			assert.deepStrictEqual(resolved('discarded', 'too_pushy'), { suggestionId: 's', action: 'dismissed', reason: 'too_pushy' });
			assert.deepStrictEqual(resolved('discarded'), { suggestionId: 's', action: 'dismissed' });
			assert.deepStrictEqual(resolved('discarded', 'unknown'), { suggestionId: 's', action: 'dismissed' });
			// A steer the user took and cleared is dismissed.
			assert.deepStrictEqual(resolved('expired', 'cleared'), { suggestionId: 's', action: 'dismissed' });
			for (const outcome of ['steered', 'queued', 'sent', 'expired'] as const) {
				assert.strictEqual(resolved(outcome), undefined, outcome);
			}
		});

		test('presence says whether the window shows the chat, and has it and its input focused', () => {
			const active: IActiveChatSession = { resource: URI.parse('s:/'), host: 'chatEditor', windowKind: 'editor', windowFocused: true, inputFocused: true };
			assert.deepStrictEqual(presenceFor('c', active, true), { chat: 'c', clientFocused: true, sessionVisible: true, inputFocused: true });
			assert.deepStrictEqual(presenceFor('c', undefined, false), { chat: 'c', clientFocused: false, sessionVisible: false, inputFocused: false });
		});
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

		test('a session is its title, activity, repository and branch, and its first and latest turns with their final replies', () => {
			let seq = 0;
			const user = (text: string, extra: Partial<{ origin: 'user' | 'autopilot'; hiddenFromTranscript: boolean }> = {}) => ({ seq: ++seq, id: `u${seq}`, at: seq * 10, kind: 'userMessage', text, origin: 'user', attachments: [], ...extra }) as IChatSessionEvent;
			const reply = (text: string, final = true) => ({ seq: ++seq, id: `a${seq}`, at: seq * 10, kind: 'agentText', text, final }) as IChatSessionEvent;
			const events = [
				user('first'), reply('working', false), reply('done first'),
				user('second'), user('from autopilot', { origin: 'autopilot' }), user('hidden', { hiddenFromTranscript: true }),
				user('third'), reply('done third'), user('fourth'), user('fifth'), reply('done fifth'),
			];
			assert.deepStrictEqual(turnsOf(events).map(t => [t.userMessage, t.assistantResponse]), [
				['first', 'done first'], ['third', 'done third'], ['fourth', undefined], ['fifth', 'done fifth'],
			]);
			assert.deepStrictEqual(toReportedSession({ ...info, repository: { remoteUrl: 'https://github.com/o/r', owner: 'o', name: 'r', branch: 'main' } }, [user('only')]), {
				id: 'vscode-chat-session://local/1', title: 'Local', updatedAt: 2, repository: 'o/r', branch: 'main', turns: [{ at: seq * 10, userMessage: 'only' }],
			});
			assert.deepStrictEqual(toReportedSession(info, []), { id: 'vscode-chat-session://local/1', title: 'Local', updatedAt: 2, turns: [] });
		});
	});

	suite('the feeder', () => {
		let resourceSeq = 0;

		class FakeSuggestions implements Partial<IChatInputSuggestionService> {
			readonly set: (IChatInputSuggestion | undefined)[] = [];
			readonly current = new ResourceMap<IChatInputSuggestion & { owner: string }>();
			readonly state = new Emitter<IChatInputSuggestionEvent>();
			readonly submit = new Emitter<IChatRequestSubmission>();
			readonly onDidChangeSuggestionState = this.state.event;
			readonly onDidSubmitRequest = this.submit.event;
			setSuggestion(owner: string, session: URI, s: IChatInputSuggestion | undefined): void {
				this.set.push(s);
				if (s) {
					this.current.set(session, { ...s, owner });
				} else {
					this.current.delete(session);
				}
			}
			getSuggestion(session: URI) { return this.current.get(session); }
			dispose() { this.state.dispose(); this.submit.dispose(); }
		}

		interface ISetupOptions {
			/** The connection is the window's ambient one, watched from the start. */
			readonly ambient?: boolean;
			/** The window's agent host serves sessions it doesn't show: the chat isn't bound here. */
			readonly unbound?: boolean;
			readonly get?: () => IAgentHostNextActionPredictionSnapshot | undefined;
			readonly list?: (chat: string) => readonly IAgentHostNextActionPredictionSnapshot[];
			/** What the OS does with a notification. */
			readonly notify?: IChatSessionNotificationResult;
			readonly enabled?: boolean | 'unset';
			readonly acknowledgePresence?: () => Promise<void>;
			readonly getSessions?: IChatSessionObserverService['getSessions'];
			readonly observe?: IChatSessionObserverService['observe'];
			readonly onDidChangeSessions?: IChatSessionObserverService['onDidChangeSessions'];
			readonly reportSessions?: (request: IAgentHostNextActionPredictionSessionsRequest) => Promise<void>;
			/** The application storage, kept across a window's reloads. */
			readonly storage?: IStorageService;
			/** The chat session resource, as a reloaded window shows it again. */
			readonly resource?: URI;
		}

		function createHost(store: DisposableStore, chat: string, options: ISetupOptions) {
			const reports: IAgentHostNextActionPredictionReport[] = [];
			const presence: (readonly IAgentHostNextActionPredictionPresence[])[] = [];
			// What the window sent of its own data: the other sessions it lists.
			const ownData = { sessions: 0 };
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
					report: async (_chat, r) => { reports.push(r); },
					updatePresence: async p => { presence.push(p); await options.acknowledgePresence?.(); },
					reportSessions: async (_chat, params) => { ownData.sessions++; await options.reportSessions?.(params); },
				},
			});
			let revision = 0;
			const push = (suggestions: IAgentHostNextActionSuggestion[], suggestionId?: string) => changes.fire({
				session: 'ahp-session:/s', chat, epoch: 1, revision: ++revision, suggestions, served: true,
				...(suggestionId ? { suggestionId } : {}),
			});
			const reinitialize = () => initializeResult.set(initialized(), undefined);
			return { connection, reports, presence, ownData, push, pushSnapshot: (snapshot: IAgentHostNextActionPredictionSnapshot) => changes.fire(snapshot), reinitialize };
		}

		function setup(options: ISetupOptions = {}) {
			const store = disposables.add(new DisposableStore());
			const resource = options.resource ?? URI.parse(`agent-host-copilot:/session-${resourceSeq + 1}`);
			resourceSeq++;
			const chat = `ahp-chat:/chat-${resourceSeq}`;
			const host = createHost(store, chat, options);
			const owners = [{ connection: host.connection, authority: 'local', resource }];
			const connections = {
				ambientConnection: host.connection, connections: owners,
				findSessionResource: (_session: URI, authority = 'local') => owners.find(owner => owner.authority === authority)?.resource,
				resolveSessionResource: (resource: URI) => ({ connection: owners.find(owner => isEqual(owner.resource, resource))?.connection, backendSession: URI.parse('ahp-session:/s') }),
			};
			const suggestions = new FakeSuggestions();
			store.add(toDisposable(() => suggestions.dispose()));
			const drafts = store.add(new ChatDraftRequestService());
			const notifications: { readonly title?: string; readonly body: string }[] = [];
			const notify: IChatSessionNotificationResult = options.notify ?? { shown: false, reason: 'windowFocused', clicked: Promise.resolve(false) };
			const configuration = new TestConfigurationService({ [NextActionPredictionEnabledSettingId]: options.enabled === 'unset' ? undefined : options.enabled ?? true });
			const clearedAttentionOwners: string[] = [];
			const attention = upcastPartial<IChatSessionAttentionService>({
				notify: async (_owner, _session, n) => { notifications.push(n); return notify; },
				clearOwner: owner => { clearedAttentionOwners.push(owner); },
			});
			const activeSessions: IActiveChatSession[] = [];
			const activeChanged = store.add(new Emitter<readonly IActiveChatSession[]>());
			const observer = upcastPartial<IChatSessionObserverService>({
				get activeSessions() { return activeSessions; },
				onDidChangeActiveSessions: activeChanged.event,
				onDidChangeSessions: options.onDidChangeSessions ?? Event.None,
				getSessions: options.getSessions ?? (async () => []),
				observe: options.observe,
			});
			const widgets: IChatWidget[] = [];
			let focusedAnswer: URI | undefined;
			const feeder = store.add(new AgentHostNextActionPredictionContribution(
				suggestions as unknown as IChatInputSuggestionService,
				drafts,
				attention,
				observer,
				upcastPartial<IChatWidgetService>({ getAllWidgets: () => widgets, onDidAddWidget: Event.None, onDidRemoveWidget: Event.None }),
				upcastPartial<IHostService>({ hasFocus: true, onDidChangeFocus: Event.None }),
				configuration,
				upcastPartial<IInstantiationService>({
					invokeFunction: ((fn: (accessor: { get(): unknown }) => unknown) => {
						if (!options.ambient) {
							throw new Error('no agent hosts');
						}
						return fn({ get: () => connections });
					}) as never,
				}),
				new NullLogService(),
				options.storage ?? store.add(new InMemoryStorageService()),
				upcastPartial<ICodeEditorService>({
					listCodeEditors: () => [], onCodeEditorAdd: Event.None, onCodeEditorRemove: Event.None,
					getFocusedCodeEditor: () => focusedAnswer ? upcastPartial<ICodeEditor>({ getModel: () => upcastPartial<ITextModel>({ uri: focusedAnswer! }) }) : null,
				}),
			));
			if (!options.unbound) {
				disposables.add(agentHostNextActionPredictionRegistry.bind(resource, chat, host.connection));
			}
			const addHost = (authority: string, options: ISetupOptions = {}) => {
				const peer = createHost(store, chat, options);
				const peerResource = resource.with({ scheme: `remote-${authority}-copilot` });
				owners.push({ connection: peer.connection, authority, resource: peerResource });
				disposables.add(agentHostNextActionPredictionRegistry.bind(peerResource, chat, peer.connection));
				return { ...peer, resource: peerResource };
			};
			const setComposer = (resource: URI, text: string) => widgets.push(upcastPartial<IChatWidget>({
				viewModel: upcastPartial<NonNullable<IChatWidget['viewModel']>>({ sessionResource: resource }),
				inputEditor: upcastPartial<IChatWidget['inputEditor']>({ getModel: () => upcastPartial<ITextModel>({ getValue: () => text }) }),
			}));
			const fire = (e: Partial<IChatInputSuggestionEvent> & Pick<IChatInputSuggestionEvent, 'state'>) => suggestions.state.fire({ session: resource, owner: NAP_OWNER, host: 'chatView', id: suggestions.getSuggestion(e.session ?? resource)!.id, ...e });
			const setEnabled = async (value: boolean | undefined) => {
				await configuration.setUserConfiguration(NextActionPredictionEnabledSettingId, value);
				configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: id => id === NextActionPredictionEnabledSettingId }));
			};
			const setAIDisabled = async (value: boolean) => {
				await configuration.setUserConfiguration(ChatAIDisabledSettingId, value);
				configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: id => id === ChatAIDisabledSettingId }));
			};
			store.add(toDisposable(() => chatSessionAttentionRegistry.set(NAP_OWNER, resource, undefined)));
			const focusAnswer = (uri: URI | undefined) => focusedAnswer = uri;
			return { feeder, ...host, configuration, resource, chat, suggestions, drafts, notifications, clearedAttentionOwners, activeSessions, activeChanged, fire, addHost, setEnabled, setAIDisabled, setComposer, connections, focusAnswer };
		}

		test('renders the reply and reports each N2 outcome once', () => {
			const { resource, connection, reports, suggestions, push, fire } = setup();
			push([suggestion('r1')]);
			assert.deepStrictEqual(suggestions.set.map(s => s?.text), ['text r1']);
			assert.strictEqual(agentHostNextActionPredictionRegistry.isServed(resource, connection), true);

			fire({ state: 'shown' });
			fire({ state: 'shown' });
			fire({ state: 'hidden', reason: 'userTypingDisagreed' });
			fire({ state: 'partiallyAccepted', acceptedChars: 4 });
			fire({ state: 'rejected' });
			fire({ state: 'superseded' });
			fire({ id: 'other', state: 'shown', owner: 'another.owner' });
			assert.deepStrictEqual(reports, [
				{ suggestionId: 'r1', action: 'shown' },
				{ suggestionId: 'r1', action: 'dismissed', reason: 'escape' },
			]);

			// Withdrawn: cleared from the inputs.
			push([suggestion('r3')]);
			push([]);
			assert.deepStrictEqual(suggestions.set.slice(-2).map(s => s?.text), ['text r3', undefined]);
		});

		test('disabling AI revokes sharing and clears offers until AI is enabled again', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const host = setup();
			host.setComposer(host.resource, 'my unsent text');
			host.push([suggestion('reply'), suggestion('steer', { kind: 'steer' })], 'steer');
			await timeout(80);
			assert.strictEqual(host.presence.at(-1)?.[0]?.shareClientData, true);
			const [draft] = host.drafts.getDrafts(host.resource);
			host.drafts.takeForEditing(draft.id, 'chatView', URI.parse('vscode-chat-input:composer'));
			assert.strictEqual(agentHostNextActionPredictionRegistry.isServed(host.resource, host.connection), true);

			await host.setAIDisabled(true);
			assert.strictEqual(agentHostNextActionPredictionRegistry.isServed(host.resource, host.connection), false);
			assert.strictEqual(host.suggestions.getSuggestion(host.resource), undefined);
			assert.deepStrictEqual(host.drafts.getDrafts(host.resource), []);
			assert.strictEqual(host.drafts.editingDraft(host.resource), undefined);
			assert.strictEqual(chatSessionAttentionRegistry.get(host.resource), undefined);
			assert.deepStrictEqual(host.clearedAttentionOwners, [NAP_OWNER]);
			assert.deepStrictEqual(host.presence.at(-1), []);
			assert.strictEqual(agentHostNextActionPredictionRegistry.attributionFor(host.connection, host.resource, 'text reply', 'send'), undefined);
			const notifications = host.notifications.length;
			host.push([suggestion('new-reply'), suggestion('new-steer', { kind: 'steer' })], 'new-steer');
			assert.strictEqual(host.suggestions.getSuggestion(host.resource), undefined);
			assert.deepStrictEqual(host.drafts.getDrafts(host.resource), []);
			assert.strictEqual(host.notifications.length, notifications);

			await host.setAIDisabled(false);
			assert.strictEqual(agentHostNextActionPredictionRegistry.isServed(host.resource, host.connection), true);
			assert.strictEqual(host.suggestions.getSuggestion(host.resource)?.text, 'text new-reply');
			assert.strictEqual(host.drafts.getDrafts(host.resource)[0]?.text, 'text new-steer');
			assert.strictEqual(host.presence.at(-1)?.[0]?.draft, 'my unsent text');
		}));

		test('an answer from the suggestion is linked with used before it completes the request', () => {
			const { resource, connection, reports, suggestions, push, fire } = setup();
			push([suggestion('q', { text: '', answers: { request: 'user_input', requestId: 'ahp-1', fields: [{ selectedOptions: ['Blue'] }] } })]);
			const submission = { session: resource, requestId: 'ahp-1', text: 'Blue', kind: 'answer', host: 'chatView', fromSuggestion: { id: suggestions.getSuggestion(resource)!.id, owner: NAP_OWNER, acceptedChars: 0 } } as const;
			fire({ state: 'accepted' });
			assert.strictEqual(agentHostNextActionPredictionRegistry.attributionFor(connection, resource, 'unrelated', 'queue'), undefined);
			suggestions.submit.fire({ ...submission, requestId: 'unrelated' });
			suggestions.submit.fire({ ...submission, kind: 'planDecision' });
			suggestions.submit.fire(submission);
			assert.deepStrictEqual(reports, [{ suggestionId: 'q', action: 'used', requestId: 'ahp-1' }]);
		});

		test('a send from an input the reply was taken into carries its take, whatever it says, with its length only for part of it; one before any take carries none', () => {
			const { resource, connection, suggestions, push, fire } = setup();
			push([suggestion('r', { text: 'Run the tests' })]);
			assert.strictEqual(agentHostNextActionPredictionRegistry.attributionFor(connection, resource, 'Run the tests', 'queue'), undefined);
			fire({ state: 'partiallyAccepted', acceptedChars: 4 });
			suggestions.submit.fire({ session: resource, requestId: 'other-question', text: 'Blue', kind: 'answer', host: 'chatView' });
			// A queued message is built before the chat service accepts it: from the services' state. The runtime decides.
			assert.deepStrictEqual(agentHostNextActionPredictionRegistry.attributionFor(connection, resource, 'run the tests please', 'queue'), { id: 'r', acceptedChars: 4 });
			assert.deepStrictEqual(agentHostNextActionPredictionRegistry.attributionFor(connection, resource, 'something else', 'queue'), { id: 'r', acceptedChars: 4 });
			// A send is accepted first: its submission carries the suggestion. The whole reply taken: a full take, no length.
			fire({ state: 'accepted', acceptedChars: 13 });
			assert.deepStrictEqual(agentHostNextActionPredictionRegistry.attributionFor(connection, resource, 'Run the tests', 'queue'), { id: 'r' });
			suggestions.submit.fire({ session: resource, requestId: 'x', text: 'Run the tests', kind: 'send', host: 'chatView', fromSuggestion: { id: suggestions.getSuggestion(resource)!.id, owner: NAP_OWNER, acceptedChars: 13 } });
			suggestions.current.delete(resource);
			assert.deepStrictEqual(agentHostNextActionPredictionRegistry.attributionFor(connection, resource, 'Run the tests', 'send'), { id: 'r' });
			assert.strictEqual(agentHostNextActionPredictionRegistry.attributionFor(connection, resource, 'Run the tests', 'send'), undefined);
		});

		test('renders the steer and marks the session with its text, notifies of it, and reports each N3 outcome', async () => {
			const { resource, connection, reports, drafts, notifications, push } = setup();
			push([suggestion('s1', { kind: 'steer', reason: 'Tests were skipped' })], 's1');
			const [draft] = drafts.getDrafts(resource);
			assert.deepStrictEqual([draft.text, draft.owner, draft.detail], ['text s1', NAP_OWNER, 'Tests were skipped']);
			assert.strictEqual(chatSessionAttentionRegistry.get(resource)?.tooltip, 'text s1');
			await timeout(0);
			// The body is the steer's text; the title is the session's own, which the notifier adds.
			assert.deepStrictEqual(notifications, [{ body: 'text s1' }]);
			assert.deepStrictEqual(reports.at(-1), { suggestionId: 's1', action: 'notificationSkipped', reason: 'windowFocused' });

			drafts.reportDraftState(draft.id, 'shown', 'chatView');
			drafts.takeForEditing(draft.id, 'chatView', URI.parse('vscode-chat-input:composer'));
			assert.deepStrictEqual(reports.slice(-2), [{ suggestionId: 's1', action: 'shown' }, { suggestionId: 's1', action: 'taken' }]);
			// The runtime withdraws an edited steer from every client; here it stays the input's, with its id.
			push([]);
			assert.strictEqual(drafts.editingDraft(resource)?.id, draft.id);
			assert.strictEqual(agentHostNextActionPredictionRegistry.attributionFor(connection, resource, 'Unrelated send during editing', 'steer'), undefined);
			assert.strictEqual(chatSessionAttentionRegistry.get(resource), undefined);

			// One that's withdrawn before anyone took it expires; an applied one is no offer, and never notifies.
			push([suggestion('s2', { kind: 'steer' })], 's2');
			push([]);
			assert.deepStrictEqual(drafts.getDrafts(resource), []);
			push([suggestion('s3', { kind: 'steer', applied: true })], 's3');
			push([suggestion('s4', { kind: 'steer' })]);
			drafts.resolveDraft(drafts.getDrafts(resource)[0].id, 'discarded', { reason: 'not_now' });
			assert.deepStrictEqual(reports.at(-1), { suggestionId: 's4', action: 'dismissed', reason: 'not_now' });
			await timeout(0);
			assert.deepStrictEqual(notifications.map(n => n.body), ['text s1', 'text s2', 'text s4']);
		});

		test('never notifies of a steer twice, across a reload or a resume, until the runtime moves on from it', async () => {
			const storage = disposables.add(new InMemoryStorageService());
			const first = setup({ storage });
			first.push([suggestion('s1', { kind: 'steer' })], 's1');
			await timeout(0);
			first.feeder.dispose();
			// The window reloads, and the resumed session offers the same steer again, in a new epoch.
			const reloaded = setup({ storage, resource: first.resource });
			const offer = (epoch: number, revision: number, suggestions: IAgentHostNextActionSuggestion[], suggestionId?: string) => reloaded.pushSnapshot({ session: 'ahp-session:/s', chat: reloaded.chat, epoch, revision, served: true, suggestions, ...(suggestionId ? { suggestionId } : {}) });
			offer(1, 1, [suggestion('s1', { kind: 'steer' })]);
			offer(2, 1, [suggestion('s1', { kind: 'steer' })], 's1');
			await timeout(0);
			assert.deepStrictEqual([first.notifications.length, reloaded.notifications.length], [1, 0]);
			// The runtime withdrew it: a later steer notifies.
			offer(2, 2, [], 's1');
			offer(2, 3, [suggestion('s2', { kind: 'steer' })], 's2');
			await timeout(0);
			assert.deepStrictEqual(reloaded.notifications.map(n => n.body), ['text s2']);
		});

		test('a steer\'s notification reports what the OS did with it, once, and none while NAP\'s notifications are off', async () => {
			const clicked = new DeferredPromise<boolean>();
			const { reports, notifications, configuration, activeSessions, resource, push } = setup({ notify: { shown: true, clicked: clicked.p } });
			const steer = (id: string) => suggestion(id, { kind: 'steer' });
			push([steer('s1')], 's1');
			push([steer('s1')], 's1');
			await timeout(0);
			assert.deepStrictEqual(reports, [{ suggestionId: 's1', action: 'notificationShown' }]);
			clicked.complete(true);
			await timeout(0);
			assert.deepStrictEqual(reports.map(r => [r.action, typeof r.afterMs]), [['notificationShown', 'undefined'], ['notificationClicked', 'number']]);
			// The session is on screen in a focused window.
			activeSessions.push({ resource, host: 'chatView', windowKind: 'editor', windowFocused: true, inputFocused: false });
			push([steer('s2')], 's2');
			await timeout(0);
			assert.deepStrictEqual(reports.at(-1), { suggestionId: 's2', action: 'notificationSkipped', reason: 'sessionShown' });
			activeSessions.length = 0;
			await configuration.setUserConfiguration('chat.nextActionPrediction.notifications.enabled', false);
			push([steer('s3')], 's3');
			await timeout(0);
			assert.strictEqual(notifications.length, 1);
			assert.strictEqual(reports.length, 3);
		});

		test('reports presence for the chats it shows, with the answer box that has focus', async () => {
			const { resource, chat, presence, activeSessions, activeChanged, push, focusAnswer } = setup();
			push([]);
			activeSessions.push({ resource, host: 'agentsWindow', windowKind: 'agents', windowFocused: true, inputFocused: true });
			activeChanged.fire(activeSessions);
			await timeout(80);
			assert.deepStrictEqual(presence.at(-1)?.find(p => p.chat === chat), { chat, clientFocused: true, sessionVisible: true, inputFocused: true, shareClientData: true });
			// An answer box of another session, then the second question of this session's request `ahp-1`.
			focusAnswer(URI.from({ scheme: 'chatQuestionAnswer', path: '/a', query: 'agent-host-copilot:/other', fragment: 'q0of2@ahp-1' }));
			activeChanged.fire(activeSessions);
			await timeout(80);
			assert.strictEqual(presence.at(-1)?.find(p => p.chat === chat)?.focusedAnswer, undefined);
			focusAnswer(URI.from({ scheme: 'chatQuestionAnswer', path: '/b', query: resource.toString(), fragment: 'q1of2@ahp-1' }));
			activeChanged.fire(activeSessions);
			await timeout(80);
			assert.deepStrictEqual(presence.at(-1)?.find(p => p.chat === chat)?.focusedAnswer, { requestId: 'ahp-1', question: 1 });
		});

		test('identical host chat, session and suggestion IDs keep independent replies, drafts, outcomes and reconnect inputs', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const local = setup();
			const remote = local.addHost('remote');
			const registry = agentHostNextActionPredictionRegistry;
			const hosts = [local, remote];
			for (const [i, host] of hosts.entries()) {
				local.setComposer(host.resource, `composer ${i}`);
				host.push([suggestion('reply', { text: `reply ${i}` }), suggestion('steer', { kind: 'steer', text: `steer ${i}` })], 'steer');
			}
			local.activeSessions.push({ resource: local.resource, host: 'chatView', windowKind: 'editor', windowFocused: true, inputFocused: true });
			await timeout(80);

			assert.deepStrictEqual(hosts.map(host => ({
				reply: local.suggestions.getSuggestion(host.resource)?.text,
				drafts: local.drafts.getDrafts(host.resource).map(d => d.text),
				presence: host.presence.at(-1),
			})), hosts.map((_, i) => ({
				reply: `reply ${i}`, drafts: [`steer ${i}`],
				presence: [{ chat: local.chat, sessionVisible: i === 0, inputFocused: i === 0, clientFocused: true, shareClientData: true, draft: `composer ${i}` }],
			})));
			assert.deepStrictEqual(local.notifications.map(n => n.body), ['steer 0', 'steer 1']);

			for (const host of hosts) {
				local.fire({ state: 'shown', session: host.resource });
			}
			local.fire({ state: 'accepted' });
			local.drafts.takeForEditing(local.drafts.getDrafts(remote.resource)[0].id, 'chatView', URI.parse('vscode-chat-input:composer'));
			assert.deepStrictEqual(hosts.map(host => host.reports.map(r => [r.suggestionId, r.action])), [
				[['steer', 'notificationSkipped'], ['reply', 'shown']],
				[['steer', 'notificationSkipped'], ['reply', 'shown'], ['steer', 'taken']],
			]);
			assert.deepStrictEqual(hosts.map(host => registry.attributionFor(host.connection, host.resource, 'edited', 'queue')), [{ id: 'reply' }, undefined]);
			assert.strictEqual(registry.attributionFor(remote.connection, local.resource, 'edited', 'queue'), undefined);
			remote.push([]);
			assert.deepStrictEqual(hosts.map(host => [local.suggestions.getSuggestion(host.resource)?.text, local.drafts.getDrafts(host.resource).length]), [['reply 0', 1], [undefined, 0]]);
		}));

		test('an unbound host session may only mark the resource resolving back to its connection', async () => {
			const local = setup({ ambient: true, unbound: true });
			const remote = local.addHost('remote');
			const unbound = (seq: number) => remote.pushSnapshot({ chat: 'opaque:/unbound', session: 'ahp-session:/s', epoch: 0, revision: 0, seq, served: true, suggestions: [] });
			const remoteCatalog = remote.resource.with({ path: '/catalog' });
			local.connections.connections[1].resource = remoteCatalog;
			await timeout(0);
			unbound(1);
			const registry = agentHostNextActionPredictionRegistry;
			assert.deepStrictEqual([registry.isServed(remoteCatalog, remote.connection), registry.isServed(local.resource, local.connection)], [true, false]);

			local.connections.findSessionResource = () => local.resource;
			unbound(2);
			assert.deepStrictEqual([registry.isServed(remoteCatalog, remote.connection), registry.isServed(local.resource, remote.connection)], [false, false]);
		});

		test('a served host only receives local drafts and transcripts after explicit opt-in, and loses its grant immediately on reset', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const host = setup({ enabled: 'unset' });
			host.setComposer(host.resource, 'unsent');
			host.push([suggestion('offered')]);
			await timeout(3_000);
			const sharing = () => ({
				served: agentHostNextActionPredictionRegistry.isServed(host.resource, host.connection),
				presence: host.presence.at(-1)?.[0],
				sessions: host.ownData.sessions,
			});
			const presence = presenceFor(host.chat, undefined, true);
			assert.deepStrictEqual(sharing(), { served: false, presence, sessions: 0 });
			assert.strictEqual(host.suggestions.getSuggestion(host.resource)?.text, 'text offered');

			await host.setEnabled(true);
			assert.deepStrictEqual(sharing(), { served: true, presence: { ...presence, shareClientData: true, draft: 'unsent' }, sessions: 0 });
			await timeout(3_000);
			await host.setEnabled(undefined);
			assert.deepStrictEqual(sharing(), { served: false, presence, sessions: 1 });
			host.reinitialize();
			await timeout(3_000);
			assert.deepStrictEqual(sharing(), { served: false, presence, sessions: 1 });
		}));

		test('outside-session reporting waits for the grant and never sends an in-flight transcript after revocation', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const acknowledged = new DeferredPromise<void>();
			const transcript = new DeferredPromise<IChatSessionTranscript>();
			const info = upcastPartial<IChatSessionObservedInfo>({ resource: URI.parse('vscode-chat-session:/outside'), provider: 'local', lastActivityAt: 1 });
			const calls: string[] = [];
			const host = setup({
				acknowledgePresence: () => acknowledged.p,
				getSessions: async () => { calls.push('list'); return [info]; },
				reportSessions: async () => { calls.push('send'); },
				observe: async () => { calls.push('observe'); return transcript.p; },
			});
			host.push([]);
			await timeout(3_000);
			assert.strictEqual(calls.length, 0);
			await acknowledged.complete();
			await timeout(0);
			await host.setEnabled(false);
			await transcript.complete(upcastPartial<IChatSessionTranscript>({ get events() { calls.push('read'); return []; }, dispose: () => calls.push('release') }));
			await timeout(0);
			assert.deepStrictEqual(calls, ['list', 'observe', 'release']);
		}));

		test('reports the sessions active this week, each list replacing the last, and reads a session again only once it was active', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const info = (n: number, lastActivityAt: number) => upcastPartial<IChatSessionObservedInfo>({ resource: URI.parse(`vscode-chat-session:/s${n}`), provider: 'local', title: `S${n}`, lastActivityAt });
			let infos = [info(1, 1), info(2, 1), upcastPartial<IChatSessionObservedInfo>({ resource: URI.parse('copilot-cli:/own'), provider: 'copilotCli' })];
			const since: number[] = [];
			const observed: string[] = [];
			const sent: IAgentHostNextActionPredictionSessionsRequest[] = [];
			const sessionsChanged = disposables.add(new Emitter<IChatSessionsObservedChangeEvent>());
			const host = setup({
				getSessions: async after => { since.push(Date.now() - (after ?? 0)); return infos; },
				observe: async resource => {
					observed.push(resource.toString());
					return upcastPartial<IChatSessionTranscript>({ events: [{ seq: 1, id: 'u', at: 5, kind: 'userMessage', text: `asked ${resource.path}`, origin: 'user', attachments: [] }], dispose: () => { } });
				},
				reportSessions: async request => { sent.push(request); },
				onDidChangeSessions: sessionsChanged.event,
			});
			host.push([]);
			await timeout(3_000);
			infos = [info(2, 9)];
			sessionsChanged.fire({ added: [], removed: [], changed: [] });
			await timeout(3_000);
			assert.deepStrictEqual({
				since: [...new Set(since)],
				observed,
				sent: sent.map(r => r.sessions.map(s => `${s.title}@${s.updatedAt}: ${s.turns.map(t => t.userMessage).join()}`)),
			}, {
				since: [7 * 86_400_000],
				observed: ['vscode-chat-session:/s1', 'vscode-chat-session:/s2', 'vscode-chat-session:/s2'],
				sent: [['S1@1: asked /s1', 'S2@1: asked /s2'], ['S2@9: asked /s2']],
			});
		}));

		test('reports changed session metadata without rereading unchanged turns', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			let info = upcastPartial<IChatSessionObservedInfo>({
				resource: URI.parse('vscode-chat-session:/metadata'), provider: 'local', title: 'Before', lastActivityAt: 1,
				repository: { remoteUrl: 'https://github.com/o/r', owner: 'o', name: 'r', branch: 'old' },
			});
			const changed = disposables.add(new Emitter<IChatSessionsObservedChangeEvent>());
			const sent: IAgentHostNextActionPredictionSessionsRequest[] = [];
			let reads = 0;
			const host = setup({
				getSessions: async () => [info],
				observe: async () => {
					reads++;
					return upcastPartial<IChatSessionTranscript>({ events: [{ seq: 1, id: 'u', at: 5, kind: 'userMessage', text: 'hello', origin: 'user', attachments: [] }], dispose: () => { } });
				},
				reportSessions: async request => { sent.push(request); },
				onDidChangeSessions: changed.event,
			});
			host.push([]);
			await timeout(3_000);
			info = { ...info, title: 'After', repository: { remoteUrl: 'https://github.com/o/r', owner: 'o', name: 'r', branch: 'new' } };
			changed.fire({ added: [], removed: [], changed: [info] });
			await timeout(3_000);
			assert.strictEqual(reads, 1);
			assert.deepStrictEqual(sent.map(request => request.sessions.map(session => [session.title, session.branch, session.turns[0]?.userMessage])), [
				[['Before', 'old', 'hello']], [['After', 'new', 'hello']],
			]);
		}));

		test('a served session reads as served from its first snapshot, while nothing is on offer', () => {
			const { resource, connection, chat, suggestions, pushSnapshot } = setup();
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 0, revision: 0, suggestions: [], seq: 1, served: true });
			assert.strictEqual(agentHostNextActionPredictionRegistry.isServed(resource, connection), true);
			// The same snapshot again (a window's reconnect) changes nothing, and still reads as served.
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 0, revision: 0, suggestions: [], seq: 1, served: true });
			assert.strictEqual(agentHostNextActionPredictionRegistry.isServed(resource, connection), true);
			assert.deepStrictEqual(suggestions.set, []);
		});

		test('takes a republish of the same (epoch, revision) with a higher publish counter, and nothing older', () => {
			const { chat, suggestions, pushSnapshot } = setup();
			const reply = (requestId: string) => suggestion('q', { text: '', answers: { request: 'user_input', requestId, fields: [{ selectedOptions: ['Blue'] }] } });
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 2, revision: 5, suggestions: [reply('rt-1')], seq: 10, served: true });
			// The host linked the runtime's request id to its own: the same pair, published again.
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 2, revision: 5, suggestions: [reply('ahp-1')], seq: 11, served: true });
			// A late get of the earlier publish changes nothing.
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 2, revision: 5, suggestions: [reply('rt-1')], seq: 10, served: true });
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 2, revision: 4, suggestions: [], seq: 12, served: true });
			assert.deepStrictEqual(suggestions.set.map(x => x?.answer?.questionId), ['rt-1', 'ahp-1']);
		});

		test('a window opened after the host published reads a served session it doesn\'t show as served (A)', async () => {
			const { resource, connection } = setup({ ambient: true, unbound: true, list: chat => [{ session: 'ahp-session:/s', chat, epoch: 0, revision: 0, suggestions: [], seq: 3, served: true }] });
			await timeout(0);
			assert.strictEqual(agentHostNextActionPredictionRegistry.isServed(resource, connection), true);
		});

		test('after a reconnect to a restarted host, its lower publish counter is taken, and a chat it no longer serves is forgotten (B)', async () => {
			let served = true;
			const { resource, connection, chat, suggestions, presence, pushSnapshot, reinitialize } = setup({ list: chat => served ? [{ session: 'ahp-session:/s', chat, epoch: 2, revision: 5, suggestions: [], seq: 1, served: true }] : [] });
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 2, revision: 5, suggestions: [suggestion('r')], seq: 40, served: true });
			assert.deepStrictEqual(suggestions.set.map(x => x?.text), ['text r']);
			// The restarted host counts from 1 again; its first snapshot has nothing on offer.
			reinitialize();
			await timeout(0);
			assert.deepStrictEqual(suggestions.set.map(x => x?.text), ['text r', undefined]);
			assert.strictEqual(agentHostNextActionPredictionRegistry.isServed(resource, connection), true);
			served = false;
			reinitialize();
			await timeout(0);
			assert.deepStrictEqual([agentHostNextActionPredictionRegistry.isServed(resource, connection), presence.at(-1)], [false, []]);
		});

		test('opening a chat shows its already published suggestions, and decides once on its steer\'s notification', async () => {
			const { resource, chat, connection, suggestions, drafts, notifications, pushSnapshot } = setup({ ambient: true, unbound: true });
			const snapshot = (seq: number) => pushSnapshot({
				session: 'ahp-session:/s', chat, epoch: 1, revision: 1, seq, served: true,
				suggestions: [suggestion('reply'), suggestion('steer', { kind: 'steer' })],
				suggestionId: 'steer',
			});
			snapshot(1);
			await timeout(0);
			assert.deepStrictEqual([suggestions.set, drafts.getDrafts(resource), notifications], [[], [], []]);

			disposables.add(agentHostNextActionPredictionRegistry.bind(resource, chat, connection));
			snapshot(2);
			await timeout(0);
			assert.deepStrictEqual({
				replies: suggestions.set.map(s => s?.text),
				drafts: drafts.getDrafts(resource).map(d => d.text),
				notifications,
			}, { replies: ['text reply'], drafts: ['text steer'], notifications: [{ body: 'text steer' }] });
		});

		test('a get that finds no bridge clears what the window holds and the served flag (B)', async () => {
			let served = true;
			const { resource, chat, connection } = setup({
				ambient: true, unbound: true,
				get: () => undefined,
				list: chat => served ? [{ session: 'ahp-session:/s', chat, epoch: 0, revision: 0, suggestions: [], seq: 1, served: true }] : [],
			});
			await timeout(0);
			assert.strictEqual(agentHostNextActionPredictionRegistry.isServed(resource, connection), true);
			// The session ended in the host; the window then opens the chat and reads it.
			served = false;
			disposables.add(agentHostNextActionPredictionRegistry.bind(resource, chat, connection));
			await timeout(0);
			assert.strictEqual(agentHostNextActionPredictionRegistry.isServed(resource, connection), false);
		});

		test('the window lists the other sessions while the chat asks for Next Action Prediction, and not while the user turned it off', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { chat, ownData, pushSnapshot } = setup();
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 1, revision: 1, suggestions: [], seq: 1, served: false });
			await timeout(3_000);
			assert.strictEqual(ownData.sessions, 0);
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 1, revision: 1, suggestions: [], seq: 2, served: true });
			await timeout(3_000);
			assert.strictEqual(ownData.sessions, 1);
		}));

		test('what the runtime applied itself is never offered', () => {
			const { suggestions, drafts, resource, connection, chat, pushSnapshot } = setup();
			pushSnapshot({
				session: 'ahp-session:/s', chat, epoch: 9, revision: 1, suggestions: [suggestion('r', { applied: true }), suggestion('s', { kind: 'steer', applied: true })], suggestionId: 's', served: true,
			});
			assert.deepStrictEqual(suggestions.set, []);
			assert.deepStrictEqual(drafts.getDrafts(resource), []);
			assert.strictEqual(agentHostNextActionPredictionRegistry.isServed(resource, connection), true);
		});
	});

	test('a chat\'s binding is released with its session, and a stale release leaves the binding that replaced it', () => {
		const registry = agentHostNextActionPredictionRegistry;
		const connection = upcastPartial<IAgentConnection>({});
		const first = URI.parse('agent-host-copilot:/released');
		const second = URI.parse('agent-host-copilot:/replaced');
		const released = registry.bind(first, 'ahp-chat:/released', connection);
		released.dispose();
		const stale = registry.bind(second, 'ahp-chat:/old', connection);
		const current = registry.bind(second, 'ahp-chat:/new', connection);
		stale.dispose();
		const kept = registry.forResource(second)?.chat;
		current.dispose();
		assert.deepStrictEqual({ released: registry.forResource(first), releasedChat: registry.forChat(connection, 'ahp-chat:/released'), kept, afterRelease: registry.forResource(second) }, { released: undefined, releasedChat: undefined, kept: 'ahp-chat:/new', afterRelease: undefined });
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../../base/common/async.js';
import { Emitter } from '../../../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../../../base/common/map.js';
import { observableValue } from '../../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../../base/common/resources.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../../../base/test/common/virtualScheduling/index.js';
import { NextActionPredictionActionType, NextActionPredictionChannelScheme, nextActionPredictionChannel, parseNextActionPredictionChannel, type IAgentHostNextActionPredictionPresence, type IAgentHostNextActionPredictionReport, type IAgentHostNextActionPredictionSnapshot, type IAgentHostNextActionSuggestion } from '../../../../../../../platform/agentHost/common/agentHostNextActionPrediction.js';
import type { IAgentHostConnectionChannelAction, IAgentHostConnectionChannelSubscription } from '../../../../../../../platform/agentHost/common/agentHostConnectionChannel.js';
import { AgentHostConnectionChannelsMetaKey } from '../../../../../../../platform/agentHost/common/meta/agentHostConnectionChannelsMeta.js';
import { NextActionPredictionSuggestCapability } from '../../../../../../../platform/agentHost/common/meta/agentNextActionPredictionMeta.js';
import type { IAgentSessionMetadata } from '../../../../../../../platform/agentHost/common/agent.js';
import type { IAgentConnection } from '../../../../../../../platform/agentHost/common/agentService.js';
import { identityAgentHostResourceUriMapper } from '../../../../../../../platform/agentHost/common/agentHostUri.js';
import { NotificationType, type INotification } from '../../../../../../../platform/agentHost/common/state/sessionActions.js';
import { SessionStatus } from '../../../../../../../platform/agentHost/common/state/sessionState.js';
import { ChatAIDisabledSettingId } from '../../../../../../../platform/chat/common/chatSettings.js';
import type { IConfigurationChangeEvent } from '../../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import type { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../../../platform/log/common/log.js';
import { CommandsRegistry, ICommandService } from '../../../../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { InMemoryStorageService, type IStorageService } from '../../../../../../../platform/storage/common/storage.js';
import type { IHostService } from '../../../../../../services/host/browser/host.js';
import { ChatSessionObserver } from '../../../../browser/sessionObserver/chatSessionObserver.js';
import type { IAgentHostConnectionsService } from '../../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { AgentHostNextActionPrediction, reportForSuggestedRequestResolution, toSuggestedRequest, toInputSuggestion } from '../../../../browser/agentSessions/agentHost/agentHostNextActionPrediction.js';
import '../../../../browser/agentSessions/agentHost/agentHostNextActionPredictionActions.js';
import { ChatSuggestedRequestService } from '../../../../browser/sessionObserver/chatSuggestedRequestService.js';
import { type IActiveChatSession, type IChatSessionAttention, type IChatInputSuggestion, type IChatInputSuggestionEvent, type IChatInputSuggestionService, type IChatRequestSubmission, type IChatSessionAttentionService, NextActionPredictionEnabledSettingId } from '../../../../common/sessionObserver/chatSessionObserver.js';

function suggestion(id: string, overrides: Partial<IAgentHostNextActionSuggestion> = {}): IAgentHostNextActionSuggestion {
	return { id, kind: 'reply', text: `text ${id}`, ...overrides };
}

suite('AgentHostNextActionPrediction', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	suite('snapshot → chat input suggestions and drafts', () => {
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

		test('a plan review\'s reply suggests its decision and feedback, in place of the runtime\'s words and action ids', () => {
			const review = (selectedOptions: string[]) => toInputSuggestion(suggestion('r', { answers: { request: 'exit_plan_mode', requestId: 'ahp-3', fields: [{ selectedOptions, text: 'go ahead' }] } }));
			assert.deepStrictEqual([review(['Approve']), review(['Request changes']), review(['Implement Plan'])], [
				{ id: 'r', answer: { reviewId: 'ahp-3', freeform: 'go ahead', decision: 'approve', approveInstead: { exit_only: 'interactive' } } },
				{ id: 'r', answer: { reviewId: 'ahp-3', freeform: 'go ahead', decision: 'reject' } },
				{ id: 'r', answer: { reviewId: 'ahp-3', selectedOptions: ['Implement Plan'], freeform: 'go ahead' } },
			]);
		});
	});

	suite('outcomes → reports', () => {
		test('the steer', () => {
			const resolved = (outcome: 'steered' | 'queued' | 'sent' | 'discarded' | 'expired', reason?: string) => reportForSuggestedRequestResolution({ draft: toSuggestedRequest(suggestion('s', { kind: 'steer' }), URI.parse('s:/')), outcome, ...(reason ? { reason } : {}) });
			assert.deepStrictEqual(resolved('discarded', 'escape'), { suggestionId: 's', action: 'dismissed', reason: 'escape' });
			assert.deepStrictEqual(resolved('discarded', 'too_pushy'), { suggestionId: 's', action: 'dismissed', reason: 'too_pushy' });
			assert.deepStrictEqual(resolved('discarded'), { suggestionId: 's', action: 'dismissed' });
			assert.deepStrictEqual(resolved('discarded', 'unknown'), { suggestionId: 's', action: 'dismissed' });
			// Clearing a steer the user took is no dismissal.
			assert.strictEqual(resolved('expired', 'cleared'), undefined);
			for (const outcome of ['steered', 'queued', 'sent', 'expired'] as const) {
				assert.strictEqual(resolved(outcome), undefined, outcome);
			}
		});
	});

	suite('the feeder', () => {
		let resourceSeq = 0;

		class FakeSuggestions implements Partial<IChatInputSuggestionService> {
			readonly set: (IChatInputSuggestion | undefined)[] = [];
			readonly current = new ResourceMap<IChatInputSuggestion>();
			readonly taken = new ResourceMap<string>();
			readonly state = new Emitter<IChatInputSuggestionEvent>();
			readonly submit = new Emitter<IChatRequestSubmission>();
			readonly onDidChangeSuggestionState = this.state.event;
			readonly onDidSubmitRequest = this.submit.event;
			readonly focused = new ResourceMap<{ readonly requestId: string; readonly question: number }>();
			readonly focusChanged = new Emitter<URI>();
			readonly onDidChangeFocusedAnswer = this.focusChanged.event;
			getFocusedAnswer(session: URI) { return this.focused.get(session); }
			setSuggestion(session: URI, s: IChatInputSuggestion | undefined): void {
				this.set.push(s);
				if (s) {
					this.current.set(session, s);
				} else {
					this.current.delete(session);
				}
			}
			getSuggestion(session: URI) { return this.current.get(session); }
			getTakenSuggestion(session: URI) { return this.taken.get(session); }
			readonly requestedShows: string[] = [];
			showRequested(_session: URI, id: string) { this.requestedShows.push(id); return false; }
			dispose() { this.state.dispose(); this.submit.dispose(); this.focusChanged.dispose(); }
		}

		interface ISetupOptions {
			/** The window knows the hosts' session resources, for the sessions it doesn't show. */
			readonly ambient?: boolean;
			/** The window's agent host serves sessions it doesn't show: the chat isn't bound here. */
			readonly unbound?: boolean;
			/** What the host has when the window subscribes to a chat; by default, what it last published. */
			readonly list?: (chat: string) => readonly IAgentHostNextActionPredictionSnapshot[];
			readonly enabled?: boolean | 'unset';
			/** The host runs a turn in the session's chat, or in these chats, when the window starts watching it. */
			readonly running?: boolean | readonly string[];
			/** The application storage, kept across a window's reloads. */
			readonly storage?: IStorageService;
			/** The chat session resource, as a reloaded window shows it again. */
			readonly resource?: URI;
			/** A host from before requested suggestions: it serves the channel but never settles a request. */
			readonly ignoresRequests?: boolean;
		}

		function createHost(store: DisposableStore, chat: string, options: ISetupOptions) {
			const reports: IAgentHostNextActionPredictionReport[] = [];
			// What the window said it shows, on each channel's update: the chat's, or none.
			const presence: (readonly IAgentHostNextActionPredictionPresence[])[] = [];
			const notificationsEmitter = store.add(new Emitter<INotification>());
			// What the host holds: the last snapshot it published for each chat, which a subscription starts from.
			const last = new Map<string, IAgentHostNextActionPredictionSnapshot>();
			const channels = new Map<string, Emitter<IAgentHostConnectionChannelAction>>();
			const snapshots = new Map<string, () => void>();
			const subscribed: string[] = [];
			const requested: string[] = [];
			const initialized = () => ({ protocolVersion: '1', serverSeq: 0, snapshots: [], _meta: { [AgentHostConnectionChannelsMetaKey]: [NextActionPredictionChannelScheme], ...(options.ignoresRequests ? {} : { [NextActionPredictionSuggestCapability]: true }) } }) as never;
			const initializeResult = observableValue('init', initialized());
			const state = ({ chat: _chat, ...snapshot }: IAgentHostNextActionPredictionSnapshot) => snapshot;
			const connection = upcastPartial<IAgentConnection>({
				clientId: 'window-1',
				initializeResult,
				resourceUris: identityAgentHostResourceUriMapper,
				onDidNotification: notificationsEmitter.event,
				listSessions: async () => options.running ? [upcastPartial<IAgentSessionMetadata>({
					session: URI.parse('ahp-session:/s'), status: SessionStatus.InProgress,
					chats: (options.running === true ? [chat] : options.running).map(running => ({ chat: URI.parse(running), kind: 'default' as const, status: SessionStatus.InProgress })),
				})] : [],
				subscribeConnectionChannel: channel => {
					const subscribedChat = parseNextActionPredictionChannel(channel)!;
					const snapshot = new Emitter<unknown>();
					const action = new Emitter<IAgentHostConnectionChannelAction>();
					channels.set(channel, action);
					subscribed.push(subscribedChat);
					// A host that answers at once: the snapshot comes as the window listens for it.
					const subscription: IAgentHostConnectionChannelSubscription = {
						onDidSnapshot: (listener, thisArgs, disposables) => {
							const listening = snapshot.event(listener, thisArgs, disposables);
							const fire = () => {
								const current = options.list ? options.list(subscribedChat).find(s => s.chat === subscribedChat) : last.get(subscribedChat);
								snapshot.fire(current ? state(current) : { epoch: -1, revision: -1, suggestions: [], served: false });
							};
							snapshots.set(channel, fire);
							fire();
							return listening;
						},
						onDidAction: action.event,
						dispatch: sent => {
							if (sent.type === NextActionPredictionActionType.PresenceChanged) {
								const p = sent.presence as Omit<IAgentHostNextActionPredictionPresence, 'chat'> | undefined;
								presence.push(p ? [{ chat: subscribedChat, ...p }] : []);
							} else if (sent.type === NextActionPredictionActionType.InteractionReported) {
								reports.push(sent.report as IAgentHostNextActionPredictionReport);
							} else if (sent.type === NextActionPredictionActionType.SuggestionRequested) {
								requested.push(sent.id as string);
							}
						},
						dispose: () => {
							if (channels.get(channel) === action) {
								channels.delete(channel);
								snapshots.delete(channel);
							}
							snapshot.dispose();
							action.dispose();
						},
					};
					return subscription;
				},
			});
			let revision = 0;
			const pushSnapshot = (snapshot: IAgentHostNextActionPredictionSnapshot) => {
				last.set(snapshot.chat, snapshot);
				channels.get(nextActionPredictionChannel(snapshot.chat))?.fire({ type: NextActionPredictionActionType.SuggestionsChanged, ...state(snapshot) });
			};
			const push = (suggestions: IAgentHostNextActionSuggestion[]) => pushSnapshot({
				session: 'ahp-session:/s', chat, epoch: 1, revision: ++revision, suggestions, served: true,
			});
			const reinitialize = () => initializeResult.set(initialized(), undefined);
			// The protocol client subscribes each channel again after a reconnect: the host sends its state afresh.
			const resubscribe = () => [...snapshots.values()].forEach(fire => fire());
			const isSubscribed = (subscribedChat = chat) => channels.has(nextActionPredictionChannel(subscribedChat));
			// The host settles the latest request the window sent, to that window only.
			const settleRequest = (outcome: object) => channels.get(nextActionPredictionChannel(chat))?.fire({ type: NextActionPredictionActionType.SuggestionRequestSettled, id: requested.at(-1), ...outcome });
			return { connection, reports, presence, push, pushSnapshot, reinitialize, resubscribe, notificationsEmitter, isSubscribed, subscribed, requested, settleRequest };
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
			const drafts = store.add(new ChatSuggestedRequestService());
			const notifications: { readonly body: string }[] = [];
			const configuration = new TestConfigurationService({ [NextActionPredictionEnabledSettingId]: options.enabled === 'unset' ? undefined : options.enabled ?? true });
			let attentionCleared = 0;
			const marks = new ResourceMap<IChatSessionAttention>();
			const attention = upcastPartial<IChatSessionAttentionService>({
				notify: async (_session, n) => { notifications.push(n); },
				clear: () => { attentionCleared++; },
				setAttention: (session, mark) => mark ? marks.set(session, mark) : marks.delete(session),
				getAttention: session => session && marks.get(session),
			});
			const activeSessions: IActiveChatSession[] = [];
			const activeChanged = store.add(new Emitter<readonly IActiveChatSession[]>());
			const observer = upcastPartial<ChatSessionObserver>({
				get activeSessions() { return activeSessions; },
				onDidChangeActiveSessions: activeChanged.event,
				dispose: () => { },
			});
			let hasFocus = true;
			const focusChanged = store.add(new Emitter<boolean>());
			const storage = options.storage ?? store.add(new InMemoryStorageService());
			// What each host's Copilot session handler creates for it.
			const createFeeder = (connection: IAgentConnection) => store.add(new AgentHostNextActionPrediction(
				connection,
				suggestions as unknown as IChatInputSuggestionService,
				drafts,
				attention,
				upcastPartial<IHostService>({ get hasFocus() { return hasFocus; }, onDidChangeFocus: focusChanged.event }),
				configuration,
				upcastPartial<IInstantiationService>({ createInstance: (() => observer) as never }),
				new NullLogService(),
				storage,
				(options.ambient ? connections : { connections: [] }) as unknown as IAgentHostConnectionsService,
			));
			const feeder = createFeeder(host.connection);
			if (!options.unbound) {
				store.add(feeder.bind(resource, chat));
			}
			const addHost = (authority: string, options: ISetupOptions = {}) => {
				const peer = createHost(store, chat, options);
				const peerResource = resource.with({ scheme: `remote-${authority}-copilot` });
				owners.push({ connection: peer.connection, authority, resource: peerResource });
				const peerFeeder = createFeeder(peer.connection);
				if (!options.unbound) {
					store.add(peerFeeder.bind(peerResource, chat));
				}
				return { ...peer, feeder: peerFeeder, resource: peerResource };
			};
			const fire = (e: Partial<IChatInputSuggestionEvent> & Pick<IChatInputSuggestionEvent, 'state'>) => {
				const current = suggestions.getSuggestion(e.session ?? resource)!;
				// Tab takes a composer reply into the composer, which holds it until it no longer starts from it.
				if (e.state === 'accepted' && !current.answer) {
					suggestions.taken.set(e.session ?? resource, current.id);
				}
				suggestions.state.fire({ session: resource, id: current.id, ...e });
			};
			const setEnabled = async (value: boolean | undefined) => {
				await configuration.setUserConfiguration(NextActionPredictionEnabledSettingId, value);
				configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: id => id === NextActionPredictionEnabledSettingId }));
			};
			const setAIDisabled = async (value: boolean) => {
				await configuration.setUserConfiguration(ChatAIDisabledSettingId, value);
				configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: id => id === ChatAIDisabledSettingId }));
			};
			const focusAnswer = (session: URI, focused: { requestId: string; question: number } | undefined) => {
				if (focused) {
					suggestions.focused.set(session, focused);
				} else {
					suggestions.focused.delete(session);
				}
				suggestions.focusChanged.fire(session);
			};
			const setFocus = (focused: boolean) => focusChanged.fire(hasFocus = focused);
			return { feeder, ...host, attention, configuration, resource, chat, suggestions, drafts, notifications, attentionCleared: () => attentionCleared, activeSessions, activeChanged, fire, addHost, setEnabled, setAIDisabled, connections, focusAnswer, setFocus };
		}

		test('renders the reply and reports each outcome once', () => {
			const { resource, feeder, reports, suggestions, push, fire } = setup();
			push([suggestion('r1')]);
			assert.deepStrictEqual(suggestions.set.map(s => s?.text), ['text r1']);
			assert.strictEqual(feeder.isServed(resource), true);

			fire({ state: 'shown' });
			fire({ state: 'shown' });
			fire({ state: 'accepted' });
			fire({ state: 'rejected' });
			fire({ id: 'other', state: 'shown' });
			assert.deepStrictEqual(reports, [
				{ suggestionId: 'r1', action: 'shown' },
				{ suggestionId: 'r1', action: 'accepted' },
				{ suggestionId: 'r1', action: 'dismissed', reason: 'escape' },
			]);

			// Withdrawn: cleared from the inputs.
			push([suggestion('r3')]);
			push([]);
			assert.deepStrictEqual(suggestions.set.slice(-2).map(s => s?.text), ['text r3', undefined]);
		});

		test('a suggestion that came while the window was in the background is reported shown once the user returns, if still on offer, once', () => {
			const { reports, push, fire, setFocus } = setup();
			setFocus(false);
			push([suggestion('withdrawn')]);
			fire({ state: 'shown' });
			push([suggestion('r')]);
			fire({ state: 'shown' });
			assert.deepStrictEqual(reports, []);
			setFocus(true);
			setFocus(false);
			setFocus(true);
			fire({ state: 'shown' });
			assert.deepStrictEqual(reports, [{ suggestionId: 'r', action: 'shown' }]);
		});

		test('disabling AI revokes sharing and clears offers until AI is enabled again', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const host = setup();
			host.push([suggestion('reply'), suggestion('steer', { kind: 'steer' })]);
			await timeout(80);
			assert.strictEqual(host.presence.at(-1)?.[0]?.shareClientData, true);
			const [draft] = host.drafts.getSuggestedRequests(host.resource);
			host.drafts.takeForEditing(draft.id);
			assert.strictEqual(host.feeder.isServed(host.resource), true);

			await host.setAIDisabled(true);
			assert.strictEqual(host.feeder.isServed(host.resource), false);
			assert.strictEqual(host.suggestions.getSuggestion(host.resource), undefined);
			assert.deepStrictEqual(host.drafts.getSuggestedRequests(host.resource), []);
			assert.strictEqual(host.drafts.editingSuggestedRequest(host.resource), undefined);
			assert.strictEqual(host.attention.getAttention(host.resource), undefined);
			assert.strictEqual(host.attentionCleared(), 1);
			assert.deepStrictEqual(host.presence.at(-1), []);
			assert.strictEqual(host.feeder.attributionFor(host.resource, 'text reply'), undefined);
			const notifications = host.notifications.length;
			host.push([suggestion('new-reply'), suggestion('new-steer', { kind: 'steer' })]);
			assert.strictEqual(host.suggestions.getSuggestion(host.resource), undefined);
			assert.deepStrictEqual(host.drafts.getSuggestedRequests(host.resource), []);
			assert.strictEqual(host.notifications.length, notifications);

			await host.setAIDisabled(false);
			assert.strictEqual(host.feeder.isServed(host.resource), true);
			assert.strictEqual(host.suggestions.getSuggestion(host.resource)?.text, 'text new-reply');
			assert.strictEqual(host.drafts.getSuggestedRequests(host.resource)[0]?.text, 'text new-steer');
			assert.strictEqual(host.presence.at(-1)?.[0]?.shareClientData, true);
		}));

		test('turning Next Action Prediction off ends the steer the user took to edit', async () => {
			const host = setup();
			host.push([suggestion('steer', { kind: 'steer' })]);
			host.drafts.takeForEditing(host.drafts.getSuggestedRequests(host.resource)[0].id);
			await host.setEnabled(false);
			assert.strictEqual(host.drafts.editingSuggestedRequest(host.resource), undefined);
		});

		test('an answer from the suggestion is reported accepted, then applied, before it completes the request', () => {
			const { resource, feeder, reports, suggestions, push, fire } = setup();
			push([suggestion('q', { text: '', answers: { request: 'user_input', requestId: 'ahp-1', fields: [{ selectedOptions: ['Blue'] }] } })]);
			const submission = { session: resource, requestId: 'ahp-1', text: 'Blue', kind: 'answer', fromSuggestion: { id: suggestions.getSuggestion(resource)!.id } } as const;
			fire({ state: 'accepted' });
			assert.strictEqual(feeder.attributionFor(resource, 'unrelated'), undefined);
			suggestions.submit.fire({ ...submission, requestId: 'unrelated' });
			suggestions.submit.fire({ ...submission, kind: 'planDecision' });
			suggestions.submit.fire(submission);
			assert.deepStrictEqual(reports, [{ suggestionId: 'q', action: 'accepted' }, { suggestionId: 'q', action: 'applied', requestId: 'ahp-1' }]);
		});

		test('an answer from a suggestion the runtime withdrew after its surface showed it is still reported accepted, then applied', () => {
			const { resource, reports, suggestions, push } = setup();
			push([suggestion('q', { text: '', answers: { request: 'user_input', requestId: 'ahp-1', fields: [{ selectedOptions: ['Blue'] }] } })]);
			const id = suggestions.getSuggestion(resource)!.id;
			push([]);
			suggestions.submit.fire({ session: resource, requestId: 'ahp-1', text: 'Blue', kind: 'answer', fromSuggestion: { id } });
			assert.deepStrictEqual(reports, [{ suggestionId: 'q', action: 'accepted' }, { suggestionId: 'q', action: 'applied', requestId: 'ahp-1' }]);
		});

		test('a reply taken with Tab is reported accepted, and a send from the composer that holds it carries its take, also once the runtime withdrew it', () => {
			const { resource, feeder, reports, suggestions, push, fire } = setup();
			push([suggestion('r', { text: 'Run the tests' })]);
			const local = suggestions.getSuggestion(resource)!.id;
			assert.strictEqual(feeder.attributionFor(resource, 'Run the tests'), undefined, 'exactly its words, untaken, are the user\'s own');
			fire({ state: 'accepted' });
			assert.deepStrictEqual(reports, [{ suggestionId: 'r', action: 'accepted' }]);
			suggestions.submit.fire({ session: resource, requestId: 'other-question', text: 'Blue', kind: 'answer' });
			// A queued message is built before the chat service accepts it: from the services' state. The runtime decides.
			assert.deepStrictEqual(feeder.attributionFor(resource, 'run the tests please', true), { id: 'r' });
			assert.strictEqual(feeder.attributionFor(resource, 'Sent by a command'), undefined, 'a send not from the composer takes nothing');
			push([]);
			assert.deepStrictEqual(feeder.attributionFor(resource, 'Run the tests again', true), { id: 'r' });
			suggestions.submit.fire({ session: resource, requestId: 'x', text: 'Run the tests again', kind: 'send', fromSuggestion: { id: local } });
			suggestions.taken.delete(resource);
			assert.deepStrictEqual(feeder.attributionFor(resource, 'x'), { id: 'r' });
			assert.strictEqual(feeder.attributionFor(resource, 'x'), undefined);
		});

		test('a composer send\'s take goes with the turn of the chat request it became, however late it starts and whatever its words, and no other turn takes it', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { resource, feeder, suggestions, push, fire } = setup();
			push([suggestion('r', { text: 'Run the tests' })]);
			fire({ state: 'accepted' });
			const id = suggestions.getSuggestion(resource)!.id;
			suggestions.submit.fire({ session: resource, requestId: 'request-1', text: 'Run the tests', kind: 'send', fromSuggestion: { id } });
			// A queued or steering one carries its take on its pending message instead: a command that queues the same words later takes nothing.
			suggestions.submit.fire({ session: resource, text: 'Run the tests', kind: 'queue', fromSuggestion: { id } });
			suggestions.submit.fire({ session: resource, text: 'Run the tests', kind: 'steer', fromSuggestion: { id } });
			await timeout(11_000);
			assert.deepStrictEqual([feeder.attributionFor(resource, 'sent-by-a-command'), feeder.attributionFor(resource, 'queued-by-a-command'), feeder.attributionFor(resource, 'request-1'), feeder.attributionFor(resource, 'request-1')], [undefined, undefined, { id: 'r' }, undefined]);
		}));

		test('renders the steer and marks the session with its text, notifies of it, and reports each outcome', async () => {
			const { resource, feeder, reports, drafts, notifications, push, attention } = setup();
			push([suggestion('s1', { kind: 'steer' })]);
			const [draft] = drafts.getSuggestedRequests(resource);
			assert.strictEqual(draft.text, 'text s1');
			assert.strictEqual(attention.getAttention(resource)?.tooltip, 'text s1');
			await timeout(0);
			// The body is the steer's text; the title is the session's own, which the notifier adds.
			assert.deepStrictEqual(notifications, [{ body: 'text s1' }]);

			drafts.reportSuggestedRequestShown(draft.id);
			drafts.takeForEditing(draft.id);
			assert.deepStrictEqual(reports.slice(-2), [{ suggestionId: 's1', action: 'shown' }, { suggestionId: 's1', action: 'accepted' }]);
			// The runtime withdraws an edited steer from every client; here it stays the input's, with its id.
			push([]);
			assert.strictEqual(drafts.editingSuggestedRequest(resource)?.id, draft.id);
			assert.strictEqual(feeder.attributionFor(resource, 'Unrelated send during editing'), undefined);
			assert.strictEqual(attention.getAttention(resource), undefined);

			// One that's withdrawn before anyone took it expires; an applied one is no offer, and never notifies.
			push([suggestion('s2', { kind: 'steer' })]);
			push([]);
			assert.deepStrictEqual(drafts.getSuggestedRequests(resource), []);
			push([suggestion('s3', { kind: 'steer', applied: true })]);
			push([suggestion('s4', { kind: 'steer' })]);
			drafts.resolveSuggestedRequest(drafts.getSuggestedRequests(resource)[0].id, 'discarded', { reason: 'not_now' });
			assert.deepStrictEqual(reports.at(-1), { suggestionId: 's4', action: 'dismissed', reason: 'not_now' });
			await timeout(0);
			assert.deepStrictEqual(notifications.map(n => n.body), ['text s1', 'text s2', 'text s4']);
		});

		test('never notifies of a steer twice, across a reload or a resume, until the runtime moves on from it', async () => {
			const storage = disposables.add(new InMemoryStorageService());
			const first = setup({ storage });
			first.push([suggestion('s1', { kind: 'steer' })]);
			await timeout(0);
			first.feeder.dispose();
			// The window reloads, and the resumed session offers the same steer again, in a new epoch.
			const reloaded = setup({ storage, resource: first.resource });
			const offer = (epoch: number, revision: number, suggestions: IAgentHostNextActionSuggestion[]) => reloaded.pushSnapshot({ session: 'ahp-session:/s', chat: reloaded.chat, epoch, revision, served: true, suggestions });
			offer(1, 1, [suggestion('s1', { kind: 'steer' })]);
			offer(2, 1, [suggestion('s1', { kind: 'steer' })]);
			await timeout(0);
			assert.deepStrictEqual([first.notifications.length, reloaded.notifications.length], [1, 0]);
			// The runtime withdrew it: a later steer notifies.
			offer(2, 2, []);
			offer(2, 3, [suggestion('s2', { kind: 'steer' })]);
			await timeout(0);
			assert.deepStrictEqual(reloaded.notifications.map(n => n.body), ['text s2']);
		});

		test('a steer notifies once, reporting nothing, and not while its session is on screen or NAP\'s notifications are off', async () => {
			const { reports, notifications, configuration, activeSessions, resource, push } = setup();
			const steer = (id: string) => suggestion(id, { kind: 'steer' });
			push([steer('s1')]);
			push([steer('s1')]);
			await timeout(0);
			// The session is on screen in a focused window.
			activeSessions.push({ resource, windowFocused: true, inputFocused: false });
			push([steer('s2')]);
			await timeout(0);
			activeSessions.length = 0;
			await configuration.setUserConfiguration('chat.nextActionPrediction.notifications.enabled', false);
			push([steer('s3')]);
			await timeout(0);
			assert.deepStrictEqual({ notified: notifications.map(n => n.body), reports }, { notified: ['text s1'], reports: [] });
		});

		test('a steer another window took never shows, marks or notifies here, also once it loses its taken mark', async () => {
			const { resource, drafts, notifications, attention, push } = setup();
			push([suggestion('s1', { kind: 'steer', taken: true })]);
			const taken = [drafts.getSuggestedRequests(resource), attention.getAttention(resource)];
			// The host's one taken mark moves on to a reply the user takes.
			push([suggestion('s1', { kind: 'steer' })]);
			await timeout(0);
			assert.deepStrictEqual({ taken, untaken: drafts.getSuggestedRequests(resource), notifications }, { taken: [[], undefined], untaken: [], notifications: [] });
		});

		test('a steer row expires, reporting nothing, once another window takes it, and never comes back', () => {
			const { resource, drafts, reports, push } = setup();
			const outcomes: string[] = [];
			disposables.add(drafts.onDidResolveSuggestedRequest(r => outcomes.push(r.outcome)));
			push([suggestion('s1', { kind: 'steer' })]);
			const shown = drafts.getSuggestedRequests(resource).length;
			push([suggestion('s1', { kind: 'steer', taken: true })]);
			const afterTake = drafts.getSuggestedRequests(resource);
			push([suggestion('s1', { kind: 'steer' })]);
			assert.deepStrictEqual({ shown, afterTake, afterMarkLost: drafts.getSuggestedRequests(resource), outcomes, dismissed: reports.filter(r => r.action === 'dismissed') },
				{ shown: 1, afterTake: [], afterMarkLost: [], outcomes: ['expired'], dismissed: [] });
		});

		test('the window editing a steer keeps it, with no row beside it, once it is marked taken, also when its chat is bound anew', () => {
			const { resource, chat, feeder, drafts, push } = setup();
			push([suggestion('s1', { kind: 'steer' })]);
			const draft = drafts.takeForEditing(drafts.getSuggestedRequests(resource)[0].id)!;
			push([suggestion('s1', { kind: 'steer', taken: true })]);
			const marked = [drafts.editingSuggestedRequest(resource)?.id, drafts.getSuggestedRequests(resource)];
			// The session handler binds the session to another chat and back: the chat's entry starts afresh.
			const elsewhere = feeder.bind(resource, 'ahp-chat:/elsewhere');
			const again = feeder.bind(resource, chat);
			const rebound = [drafts.editingSuggestedRequest(resource)?.id, drafts.getSuggestedRequests(resource)];
			again.dispose();
			elsewhere.dispose();
			assert.deepStrictEqual({ marked, rebound }, { marked: [draft.id, []], rebound: [draft.id, []] });
		});

		test('reports presence for the chats it shows, with the answer box that has focus', async () => {
			const { resource, chat, presence, activeSessions, activeChanged, push, focusAnswer } = setup();
			push([]);
			activeSessions.push({ resource, windowFocused: true, inputFocused: true });
			activeChanged.fire(activeSessions);
			await timeout(80);
			assert.deepStrictEqual(presence.at(-1)?.find(p => p.chat === chat), { chat, clientFocused: true, sessionVisible: true, inputFocused: true, shareClientData: true });
			// An answer box of another session, then the second question of this session's request `ahp-1`.
			focusAnswer(URI.parse('agent-host-copilot:/other'), { requestId: 'ahp-1', question: 0 });
			await timeout(80);
			assert.strictEqual(presence.at(-1)?.find(p => p.chat === chat)?.focusedAnswer, undefined);
			// The answer box's surface tells which question has focus: presence follows without another trigger.
			focusAnswer(resource, { requestId: 'ahp-1', question: 1 });
			await timeout(80);
			assert.deepStrictEqual(presence.at(-1)?.find(p => p.chat === chat)?.focusedAnswer, { requestId: 'ahp-1', question: 1 });
		});

		test('a suggestion the user asks for is requested on the chat\'s channel, and settles with what the host made of it', async () => {
			const { feeder, resource, push, requested, settleRequest, resubscribe } = setup();
			push([]);
			const produced = feeder.suggest(resource);
			settleRequest({ suggestionId: 'r' });
			// A reconnect loses a request the host hasn't settled.
			const lost = feeder.suggest(resource);
			resubscribe();
			assert.deepStrictEqual({ requested: requested.length, produced: await produced, lost: await lost, elsewhere: feeder.suggest(URI.parse('agent-host-copilot:/other')) }, {
				requested: 2, produced: { suggestionId: 'r' }, lost: { reason: 'cancelled' }, elsewhere: undefined,
			});
		});

		test('a suggestion the user asks for goes after the answer box they just focused, without the presence debounce', async () => {
			const { feeder, resource, chat, presence, push, focusAnswer, requested } = setup();
			push([]);
			await timeout(80);
			focusAnswer(resource, { requestId: 'ahp-1', question: 1 });
			const sent = presence.length;
			void feeder.suggest(resource);
			assert.deepStrictEqual({ focused: presence.slice(sent).at(-1)?.find(p => p.chat === chat)?.focusedAnswer, requested: requested.length }, { focused: { requestId: 'ahp-1', question: 1 }, requested: 1 });
		});

		test('a host that never settles a requested suggestion is never asked for one', () => {
			const { feeder, resource, push, requested } = setup({ ignoresRequests: true });
			push([]);
			assert.deepStrictEqual({ suggested: feeder.suggest(resource), requested }, { suggested: undefined, requested: [] });
		});

		test('a reply the user asks for shows in the composer, also one they took, and a steer or an answer shows where it goes', () => {
			const { feeder, resource, push, suggestions } = setup();
			push([suggestion('r'), suggestion('s', { kind: 'steer' })]);
			const local = suggestions.getSuggestion(resource)!.id;
			const reply = feeder.showRequested(resource, 'r');
			const steer = feeder.showRequested(resource, 's');
			push([suggestion('a', { text: '', answers: { request: 'user_input', requestId: 'ahp-1', fields: [{ selectedOptions: ['Blue'] }] } })]);
			const answer = feeder.showRequested(resource, 'a');
			assert.deepStrictEqual({ reply, steer, answer, asked: suggestions.requestedShows }, { reply: false, steer: true, answer: true, asked: [local] });
		});

		test('another host\'s draft changes leave a session\'s steer mark alone', () => {
			const local = setup();
			local.addHost('remote');
			local.push([suggestion('s1', { kind: 'steer' })]);
			local.drafts.takeForEditing(local.drafts.getSuggestedRequests(local.resource)[0].id);
			// The host moves on to another steer while the user edits the first.
			local.push([suggestion('s2', { kind: 'steer' })]);
			const offered = local.attention.getAttention(local.resource)?.tooltip;
			local.drafts.resolveSuggestedRequest(local.drafts.editingSuggestedRequest(local.resource)!.id, 'expired', { reason: 'cleared' });
			assert.deepStrictEqual([offered, local.attention.getAttention(local.resource)?.tooltip], ['text s2', 'text s2']);
		});

		test('identical host chat, session and suggestion IDs keep independent replies, drafts, outcomes and reconnect inputs', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const local = setup();
			const remote = local.addHost('remote');
			const hosts = [local, remote];
			for (const [i, host] of hosts.entries()) {
				host.push([suggestion('reply', { text: `reply ${i}` }), suggestion('steer', { kind: 'steer', text: `steer ${i}` })]);
			}
			local.activeSessions.push({ resource: local.resource, windowFocused: true, inputFocused: true });
			await timeout(80);

			assert.deepStrictEqual(hosts.map(host => ({
				reply: local.suggestions.getSuggestion(host.resource)?.text,
				drafts: local.drafts.getSuggestedRequests(host.resource).map(d => d.text),
				presence: host.presence.at(-1),
			})), hosts.map((_, i) => ({
				reply: `reply ${i}`, drafts: [`steer ${i}`],
				presence: [{ chat: local.chat, sessionVisible: i === 0, inputFocused: i === 0, clientFocused: true, shareClientData: true }],
			})));
			assert.deepStrictEqual(local.notifications.map(n => n.body), ['steer 0', 'steer 1']);

			for (const host of hosts) {
				local.fire({ state: 'shown', session: host.resource });
			}
			local.fire({ state: 'accepted' });
			local.drafts.takeForEditing(local.drafts.getSuggestedRequests(remote.resource)[0].id);
			assert.deepStrictEqual(hosts.map(host => host.reports.map(r => [r.suggestionId, r.action])), [
				[['reply', 'shown'], ['reply', 'accepted']],
				[['reply', 'shown'], ['steer', 'accepted']],
			]);
			assert.deepStrictEqual(hosts.map(host => host.feeder.attributionFor(host.resource, 'edited', true)), [{ id: 'reply' }, undefined]);
			assert.strictEqual(remote.feeder.attributionFor(local.resource, 'edited', true), undefined);
			remote.push([]);
			assert.deepStrictEqual(hosts.map(host => [local.suggestions.getSuggestion(host.resource)?.text, local.drafts.getSuggestedRequests(host.resource).length]), [['reply 0', 1], [undefined, 0]]);
		}));

		test('an unbound host session may only mark the resource resolving back to its connection', async () => {
			const local = setup({ ambient: true, unbound: true });
			const remote = local.addHost('remote', { running: ['opaque:/unbound'] });
			const unbound = () => remote.pushSnapshot({ chat: 'opaque:/unbound', session: 'ahp-session:/s', epoch: 0, revision: 0, served: true, suggestions: [] });
			const remoteCatalog = remote.resource.with({ path: '/catalog' });
			local.connections.connections[1].resource = remoteCatalog;
			await timeout(0);
			unbound();
			assert.deepStrictEqual([remote.feeder.isServed(remoteCatalog), local.feeder.isServed(local.resource)], [true, false]);

			local.connections.findSessionResource = () => local.resource;
			unbound();
			assert.deepStrictEqual([remote.feeder.isServed(remoteCatalog), remote.feeder.isServed(local.resource)], [false, false]);
		});

		test('a served host only gets the window\'s data after explicit opt-in, and loses its grant immediately on reset', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const host = setup({ enabled: 'unset' });
			host.push([suggestion('offered')]);
			await timeout(3_000);
			const sharing = () => ({
				served: host.feeder.isServed(host.resource),
				presence: host.presence.at(-1)?.[0],
			});
			const presence = { chat: host.chat, clientFocused: true, sessionVisible: false, inputFocused: false };
			assert.deepStrictEqual(sharing(), { served: false, presence });
			assert.strictEqual(host.suggestions.getSuggestion(host.resource)?.text, 'text offered');

			await host.setEnabled(true);
			assert.deepStrictEqual(sharing(), { served: true, presence: { ...presence, shareClientData: true } });
			await timeout(3_000);
			await host.setEnabled(undefined);
			assert.deepStrictEqual(sharing(), { served: false, presence });
			host.reinitialize();
			await timeout(3_000);
			assert.deepStrictEqual(sharing(), { served: false, presence });
		}));

		test('a served session reads as served from its first snapshot, while nothing is on offer', () => {
			const { resource, feeder, chat, suggestions, pushSnapshot } = setup();
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 0, revision: 0, suggestions: [], served: true });
			assert.strictEqual(feeder.isServed(resource), true);
			// The same snapshot again (a window's reconnect) changes nothing, and still reads as served.
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 0, revision: 0, suggestions: [], served: true });
			assert.strictEqual(feeder.isServed(resource), true);
			assert.deepStrictEqual(suggestions.set, []);
		});

		test('takes a republish of the same (epoch, revision)', () => {
			const { chat, suggestions, pushSnapshot } = setup();
			const reply = (requestId: string) => suggestion('q', { text: '', answers: { request: 'user_input', requestId, fields: [{ selectedOptions: ['Blue'] }] } });
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 2, revision: 5, suggestions: [reply('rt-1')], served: true });
			// The host linked the runtime's request id to its own: the same pair, published again.
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 2, revision: 5, suggestions: [reply('ahp-1')], served: true });
			assert.deepStrictEqual(suggestions.set.map(x => x?.answer?.questionId), ['rt-1', 'ahp-1']);
		});

		test('after a reconnect to a restarted host, the chat\'s one channel takes what the host sends afresh, and a chat it no longer serves loses the served flag (B)', async () => {
			let served = true;
			const { resource, feeder, chat, suggestions, presence, pushSnapshot, reinitialize, resubscribe, subscribed } = setup({ list: chat => served ? [{ session: 'ahp-session:/s', chat, epoch: 2, revision: 5, suggestions: [], served: true }] : [] });
			pushSnapshot({ session: 'ahp-session:/s', chat, epoch: 2, revision: 5, suggestions: [suggestion('r')], served: true });
			assert.deepStrictEqual(suggestions.set.map(x => x?.text), ['text r']);
			// The restarted host has nothing on offer.
			reinitialize();
			resubscribe();
			await timeout(0);
			assert.deepStrictEqual(suggestions.set.map(x => x?.text), ['text r', undefined]);
			assert.strictEqual(feeder.isServed(resource), true);
			served = false;
			reinitialize();
			resubscribe();
			await timeout(80);
			assert.deepStrictEqual([feeder.isServed(resource), presence.at(-1)?.[0]?.shareClientData, subscribed], [false, undefined, [chat]]);
		});

		test('opening a chat shows its already published suggestions, and decides once on its steer\'s notification', async () => {
			const { resource, chat, feeder, suggestions, drafts, notifications, pushSnapshot } = setup({ ambient: true, unbound: true });
			const snapshot = () => pushSnapshot({
				session: 'ahp-session:/s', chat, epoch: 1, revision: 1, served: true,
				suggestions: [suggestion('reply'), suggestion('steer', { kind: 'steer' })],
			});
			snapshot();
			await timeout(0);
			assert.deepStrictEqual([suggestions.set, drafts.getSuggestedRequests(resource), notifications], [[], [], []]);

			disposables.add(feeder.bind(resource, chat));
			snapshot();
			await timeout(0);
			assert.deepStrictEqual({
				replies: suggestions.set.map(s => s?.text),
				drafts: drafts.getSuggestedRequests(resource).map(d => d.text),
				notifications,
			}, { replies: ['text reply'], drafts: ['text steer'], notifications: [{ body: 'text steer' }] });
		});

		test('a chat that the host no longer lists after a reconnect loses the served flag (B)', async () => {
			let served = true;
			const { resource, feeder, reinitialize, resubscribe } = setup({
				ambient: true, unbound: true, running: true,
				list: chat => served ? [{ session: 'ahp-session:/s', chat, epoch: 0, revision: 0, suggestions: [], served: true }] : [],
			});
			await timeout(0);
			assert.strictEqual(feeder.isServed(resource), true);
			// The session ended in the host while the window was away.
			served = false;
			reinitialize();
			resubscribe();
			await timeout(0);
			assert.strictEqual(feeder.isServed(resource), false);
		});

		test('each chat the window shows has a channel of its own on its host, until the window stops showing it', () => {
			const { resource, chat, feeder, subscribed, isSubscribed, push, suggestions } = setup();
			push([suggestion('r')]);
			const other = URI.parse('agent-host-copilot:/other');
			const binding = feeder.bind(other, 'ahp-chat:/other');
			const both = [isSubscribed(), isSubscribed('ahp-chat:/other')];
			binding.dispose();
			disposables.add(feeder.bind(resource, 'ahp-chat:/replaced'));
			assert.deepStrictEqual({ subscribed, both, after: [isSubscribed(), isSubscribed('ahp-chat:/other'), isSubscribed('ahp-chat:/replaced')], reply: suggestions.getSuggestion(resource) }, {
				subscribed: [chat, 'ahp-chat:/other', 'ahp-chat:/replaced'], both: [true, true], after: [false, false, true], reply: undefined,
			});
		});

		test('a host is watched for steers from the start, and what it offered is withdrawn when its handler goes away', async () => {
			const local = setup({ ambient: true, unbound: true });
			const remote = local.addHost('remote', { unbound: true, running: true });
			await timeout(0);
			remote.push([suggestion('steer', { kind: 'steer' })]);
			await timeout(80);
			const offered = () => ({ subscribed: remote.isSubscribed(), drafts: local.drafts.getSuggestedRequests(remote.resource).map(d => d.text), mark: local.attention.getAttention(remote.resource)?.tooltip });
			const watched = { ...offered(), notifications: local.notifications.map(n => n.body) };
			remote.feeder.dispose();
			assert.deepStrictEqual({ watched, after: offered() }, {
				watched: { subscribed: true, drafts: ['text steer'], mark: 'text steer', notifications: ['text steer'] },
				after: { subscribed: false, drafts: [], mark: undefined },
			});
		});

		test('a running chat the window doesn\'t show gets a channel for its steer, which marks its session and notifies, until its turn ends', async () => {
			const host = setup({ ambient: true, unbound: true, running: true });
			await timeout(0);
			host.push([suggestion('reply'), suggestion('steer', { kind: 'steer' })]);
			await timeout(80);
			const shown = { subscribed: host.isSubscribed(), mark: host.attention.getAttention(host.resource)?.tooltip, reply: host.suggestions.getSuggestion(host.resource), notifications: host.notifications.map(n => n.body), presence: host.presence.at(-1) };
			host.notifications.length = 0;
			host.notificationsEmitter.fire({ type: NotificationType.SessionSummaryChanged, channel: 'ahp-root://', session: 'ahp-session:/s', changes: { status: SessionStatus.Idle, chats: [{ resource: host.chat, title: '', status: SessionStatus.Idle }] } });
			assert.deepStrictEqual({ shown, ended: { subscribed: host.isSubscribed(), mark: host.attention.getAttention(host.resource), drafts: host.drafts.getSuggestedRequests(host.resource) } }, {
				shown: { subscribed: true, mark: 'text steer', reply: undefined, notifications: ['text steer'], presence: [] },
				ended: { subscribed: false, mark: undefined, drafts: [] },
			});
		});

		test('after a host restart, the window watches what runs on the new host, not what ran on the old one', async () => {
			const running = ['ahp-chat:/old-run'];
			const host = setup({ ambient: true, unbound: true, running });
			await timeout(0);
			const before = [host.isSubscribed('ahp-chat:/old-run'), host.isSubscribed('ahp-chat:/new-run')];
			running.splice(0, 1, 'ahp-chat:/new-run');
			host.reinitialize();
			await timeout(0);
			assert.deepStrictEqual({ before, after: [host.isSubscribed('ahp-chat:/old-run'), host.isSubscribed('ahp-chat:/new-run')] }, { before: [true, false], after: [false, true] });
		});

		test('with Next Action Prediction off, the window subscribes only to the chats it shows', async () => {
			const host = setup({ ambient: true, unbound: true, running: true, enabled: 'unset' });
			await timeout(0);
			const off = host.isSubscribed();
			await host.setEnabled(true);
			await timeout(0);
			assert.deepStrictEqual([off, host.isSubscribed()], [false, true]);
		});

		test('what the runtime applied itself is never offered', () => {
			const { suggestions, drafts, resource, feeder, chat, pushSnapshot } = setup();
			pushSnapshot({
				session: 'ahp-session:/s', chat, epoch: 9, revision: 1, suggestions: [suggestion('r', { applied: true }), suggestion('s', { kind: 'steer', applied: true })], served: true,
			});
			assert.deepStrictEqual(suggestions.set, []);
			assert.deepStrictEqual(drafts.getSuggestedRequests(resource), []);
			assert.strictEqual(feeder.isServed(resource), true);
		});

		test('a chat\'s binding is released with its session, and a stale release, also of the same chat, leaves the binding that replaced it', () => {
			const { feeder, isSubscribed } = setup({ unbound: true });
			const first = URI.parse('agent-host-copilot:/released');
			const second = URI.parse('agent-host-copilot:/replaced');
			feeder.bind(first, 'ahp-chat:/released').dispose();
			const stale = feeder.bind(second, 'ahp-chat:/old');
			const replaced = feeder.bind(second, 'ahp-chat:/new');
			// The session handler binds a resource again each time it resolves its chat.
			const current = feeder.bind(second, 'ahp-chat:/new');
			stale.dispose();
			replaced.dispose();
			const kept = ['ahp-chat:/released', 'ahp-chat:/old', 'ahp-chat:/new'].map(chat => isSubscribed(chat));
			current.dispose();
			assert.deepStrictEqual({ kept, released: isSubscribed('ahp-chat:/new') }, { kept: [false, false, true], released: false });
		});
	});
});

suite('Next Action Prediction settings command', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('opens the settings with the enable switch and every sub-setting, all advanced', async () => {
		const opened: unknown[] = [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ICommandService, upcastPartial<ICommandService>({ executeCommand: async (...args: unknown[]) => { opened.push(args); return undefined; } }));
		await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand('chat.nextActionPrediction.openSettings')!.handler(accessor));
		assert.deepStrictEqual(opened, [['workbench.action.openSettings', `@tag:advanced @id:${NextActionPredictionEnabledSettingId},chat.nextActionPrediction.*`]]);
	});
});

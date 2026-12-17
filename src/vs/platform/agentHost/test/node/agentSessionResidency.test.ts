/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../base/test/common/virtualScheduling/index.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../instantiation/common/serviceCollection.js';
import { AgentSession } from '../../common/agent.js';
import { IAgentHostSubscriptionService } from '../../common/agentHostSubscriptionService.js';
import { buildAnnotationsUri } from '../../common/annotationsUri.js';
import { buildBranchChangesetUri, buildUncommittedChangesetUri, buildFolderChangesetOwnerUri } from '../../common/changesetUri.js';
import { buildNonPtyShellTerminalUri } from '../../common/nonPtyShellTerminalUri.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { chatTurnComplete, chatTurnStarted } from '../common/chatActionBuilders.js';
import { ChatOriginKind, MessageKind, PendingMessageKind, SessionStatus, buildChatUri, buildDefaultChatUri, buildSubagentSessionUri, isSessionStatusArchived, type SessionSummary } from '../../common/state/sessionState.js';
import { AgentHostStateManager, creationTimeChatStorageResource } from '../../node/agentHostStateManager.js';
import { IAgentHostChatOwnershipService } from '../../node/agentHostChatOwnershipService.js';
import { AgentHostSubscriptionService } from '../../node/agentHostSubscriptionService.js';
import { AgentSessionResidency, type IAgentSessionReleaseDelegate } from '../../node/agentSessionResidency.js';
import { createTestChatOwnershipService } from './chatOwnershipTestUtils.js';

suite('AgentSessionResidency', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const logService = new NullLogService();
	let stateManager: AgentHostStateManager;
	let releaseHold: Emitter<string>;
	let onDidEvict: Emitter<void>;
	let released: string[];
	let evicted: string[];
	let residency: AgentSessionResidency;
	let delegate: IAgentSessionReleaseDelegate;
	let subscriptions: AgentHostSubscriptionService;

	setup(() => {
		stateManager = disposables.add(new AgentHostStateManager(logService));
		releaseHold = disposables.add(new Emitter<string>());
		onDidEvict = disposables.add(new Emitter<void>());
		released = [];
		evicted = [];
		subscriptions = disposables.add(new AgentHostSubscriptionService(createTestChatOwnershipService(stateManager)));
		delegate = {
			isReleaseBlocked: () => false,
			whenSessionDataIdle: async () => { },
			getSessionChats: session => [URI.parse(buildDefaultChatUri(session))],
			createRelease: session => ({
				canRelease: async () => true,
				release: async () => { released.push(session.toString()); },
			}),
			createChatRelease: () => undefined,
			isPassiveArchive: () => false,
			evictSessionState: session => {
				evicted.push(session.toString());
				stateManager.removeSession(session.toString());
				onDidEvict.fire();
			},
			isHeldInUse: () => false,
		};
		residency = createResidency(10);
	});


	function createResidency(limit: number, releaseRetryMs = 30_000, idleReleaseMs = 10_000, holdsSession: (session: string) => boolean = () => false): AgentSessionResidency {
		const instantiationService = disposables.add(new InstantiationService(new ServiceCollection(
			[ILogService, logService],
			[IAgentHostSubscriptionService, subscriptions],
			[IAgentHostChatOwnershipService, createTestChatOwnershipService(stateManager)],
		)));
		return disposables.add(instantiationService.createInstance(
			AgentSessionResidency,
			stateManager,
			delegate,
			{
				limit,
				releaseRetryMs,
				idleReleaseMs,
				holdsSession,
				onDidReleaseHold: releaseHold.event,
			},
		));
	}

	function createUsedSession(id: string, complete = true): URI {
		const session = AgentSession.uri('copilot', id);
		const summary: SessionSummary & { readonly defaultChat: string } = {
			resource: session.toString(),
			provider: 'copilot',
			title: id,
			status: SessionStatus.Idle,
			createdAt: '2025-01-01T00:00:00.000Z',
			modifiedAt: '2025-01-01T00:00:00.000Z',
			defaultChat: buildDefaultChatUri(session.toString()),
		};
		stateManager.createSession(summary);
		const chat = buildDefaultChatUri(session);
		stateManager.dispatchServerAction(chat, chatTurnStarted(`turn-${id}`, id, '2025-01-01T00:00:00.000Z'));
		if (complete) {
			stateManager.dispatchServerAction(chat, chatTurnComplete(`turn-${id}`, 1));
		}
		residency.touch(session);
		return session;
	}

	/** Resolves once the residency has evicted `session`'s state through the delegate. */
	async function waitForEviction(session: URI): Promise<void> {
		const isEvicted = () => stateManager.getSessionState(session.toString()) === undefined;
		if (!isEvicted()) {
			await Event.toPromise(Event.filter(onDidEvict.event, isEvicted));
		}
	}

	test('keeps the most-recently-used sessions within the soft limit', async () => {
		residency.dispose();
		residency = createResidency(3);
		const first = createUsedSession('first');
		const second = createUsedSession('second');
		const third = createUsedSession('third');
		residency.touch(first);
		const fourth = createUsedSession('fourth');

		await residency.reconcile();

		assert.deepStrictEqual({
			resident: [first, second, third, fourth].map(session => stateManager.getSessionState(session.toString()) !== undefined),
			released,
			evicted,
		}, {
			resident: [true, false, true, true],
			released: [second.toString()],
			evicted: [second.toString()],
		});
	});

	test('retains the newest session when older sessions have long-lived annotations subscribers', async () => {
		const olderSessions: URI[] = [];
		for (let i = 0; i < 14; i++) {
			const session = createUsedSession(`older-${i}`);
			olderSessions.push(session);
			subscriptions.addSubscriber(URI.parse(buildAnnotationsUri(session.toString())), 'client');
			await residency.reconcile();
		}
		const recent = createUsedSession('recent');

		await residency.reconcile();

		assert.deepStrictEqual({
			olderResidents: olderSessions.filter(session => stateManager.getSessionState(session.toString())).map(session => session.toString()),
			recent: stateManager.getSessionState(recent.toString()) !== undefined,
			annotationSubscriptions: [...subscriptions.subscribedResources].length,
			released,
		}, {
			olderResidents: olderSessions.slice(5).map(session => session.toString()),
			recent: true,
			annotationSubscriptions: 14,
			released: olderSessions.slice(0, 5).map(session => session.toString()),
		});
	});

	test('touching annotations does not promote their session in the MRU', async () => {
		residency.dispose();
		residency = createResidency(2);
		const first = createUsedSession('first');
		const second = createUsedSession('second');
		residency.touch(URI.parse(buildAnnotationsUri(first.toString())));
		const third = createUsedSession('third');

		await residency.reconcile();

		assert.deepStrictEqual({
			resident: [first, second, third].map(session => stateManager.getSessionState(session.toString()) !== undefined),
			released,
		}, {
			resident: [false, true, true],
			released: [first.toString()],
		});
	});

	test('allows pinned sessions to exceed the limit and trims when one becomes idle', async () => {
		residency.dispose();
		residency = createResidency(2);
		const first = createUsedSession('first', false);
		const second = createUsedSession('second', false);
		const third = createUsedSession('third', false);

		await residency.reconcile();
		const residentWhileRunning = [first, second, third].map(session => stateManager.getSessionState(session.toString()) !== undefined);
		stateManager.dispatchServerAction(buildDefaultChatUri(first), chatTurnComplete('turn-first', 1));
		await waitForEviction(first);

		assert.deepStrictEqual({
			residentWhileRunning,
			residentAfterCompletion: [first, second, third].map(session => stateManager.getSessionState(session.toString()) !== undefined),
		}, {
			residentWhileRunning: [true, true, true],
			residentAfterCompletion: [false, true, true],
		});
	});

	test('releases archived sessions below the limit', async () => {
		const session = createUsedSession('archived');
		stateManager.dispatchServerAction(session.toString(), { type: ActionType.SessionIsArchivedChanged, isArchived: true });

		await residency.reconcile();

		assert.deepStrictEqual({
			resident: stateManager.getSessionState(session.toString()) !== undefined,
			released,
		}, {
			resident: false,
			released: [session.toString()],
		});
	});

	for (const subagent of [false, true]) {
		test(`${subagent ? 'subagent' : 'session'} annotations do not pin session residency`, async () => {
			residency.dispose();
			residency = createResidency(0);
			const session = createUsedSession('session-with-annotations');
			const owner = subagent ? buildSubagentSessionUri(session, 'tool-call') : session.toString();
			const annotations = URI.parse(buildAnnotationsUri(owner));
			subscriptions.addSubscriber(annotations, 'client');

			await residency.reconcile();

			assert.deepStrictEqual({
				resident: stateManager.getSessionState(session.toString()) !== undefined,
				hasSessionSubscribers: subscriptions.hasSessionSubscribers(session),
				released,
			}, {
				resident: false,
				hasSessionSubscribers: true,
				released: [session.toString()],
			});
		});
	}

	for (const [label, channel] of [
		['session', (session: URI) => session.toString()],
		['default chat', (session: URI) => buildDefaultChatUri(session)],
		['peer chat', (session: URI) => buildChatUri(session, 'peer')],
		['retained terminal', (session: URI) => buildNonPtyShellTerminalUri(session, session, buildDefaultChatUri(session), 'tool')],
		['branch changeset', (session: URI) => buildBranchChangesetUri(buildFolderChangesetOwnerUri(session.toString(), 'workspace'))],
		['uncommitted changeset', (session: URI) => buildUncommittedChangesetUri(session.toString())],
	] as const) {
		test(`keeps a session resident while its ${label} is subscribed`, async () => {
			residency.dispose();
			residency = createResidency(0);
			const session = createUsedSession('subscribed');
			subscriptions.addSubscriber(URI.parse(channel(session)), 'client');
			subscriptions.setSubscriptionOwner(URI.parse(channel(session)), session.toString());

			await residency.reconcile();

			assert.deepStrictEqual({
				resident: stateManager.getSessionState(session.toString()) !== undefined,
				released,
			}, {
				resident: true,
				released: [],
			});
		});
	}

	test('releases a session held in use soon after no client observes it, and keeps one that is not', async () => {
		residency.dispose();
		const held = new Set<string>();
		delegate.isHeldInUse = session => held.has(session.toString());
		residency = createResidency(10, 30_000, 0);
		const heldSession = createUsedSession('held');
		const freeSession = createUsedSession('free');
		held.add(heldSession.toString());
		const chat = URI.parse(buildDefaultChatUri(heldSession));
		subscriptions.addSubscriber(chat, 'client');
		subscriptions.setSubscriptionOwner(chat, heldSession.toString());
		await residency.reconcile();
		const residentWhileObserved = stateManager.getSessionState(heldSession.toString()) !== undefined;

		subscriptions.removeSubscriber(chat, 'client');
		await residency.reconcile();
		await waitForEviction(heldSession);

		assert.deepStrictEqual({
			residentWhileObserved,
			released,
			freeResident: stateManager.getSessionState(freeSession.toString()) !== undefined,
		}, {
			residentWhileObserved: true,
			released: [heldSession.toString()],
			freeResident: true,
		});
	});

	test('keeps a session held in use that a client observes again within the delay', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		residency.dispose();
		delegate.isHeldInUse = () => true;
		residency = createResidency(10, 30_000, 10_000);
		const session = createUsedSession('reopened');
		await residency.reconcile();
		await timeout(5_000);
		const chat = URI.parse(buildDefaultChatUri(session));
		subscriptions.addSubscriber(chat, 'client');
		subscriptions.setSubscriptionOwner(chat, session.toString());
		residency.touch(session);
		await residency.reconcile();
		await timeout(20_000);
		await residency.reconcile();

		assert.deepStrictEqual({
			resident: stateManager.getSessionState(session.toString()) !== undefined,
			released,
		}, {
			resident: true,
			released: [],
		});
	}));

	for (const limit of [0, 10]) {
		for (const target of ['default', 'peer', 'steering'] as const) {
			test(`retains disconnected ${target} pending work across ${limit === 0 ? 'residency pressure' : 'idle release'} until it is removed`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
				residency.dispose();
				delegate.isHeldInUse = () => true;
				residency = createResidency(limit);
				const session = createUsedSession('waiting-for-sponsor', false);
				const chat = target === 'peer' ? buildChatUri(session, 'peer') : buildDefaultChatUri(session);
				if (target === 'peer') {
					stateManager.addChat(session.toString(), chat, chat);
				}
				const kind = target === 'steering' ? PendingMessageKind.Steering : PendingMessageKind.Queued;
				stateManager.dispatchServerAction(chat, {
					type: ActionType.ChatPendingMessageSet, id: 'pending', kind,
					message: { text: 'unsent work', origin: { kind: MessageKind.User } },
				});
				stateManager.dispatchServerAction(buildDefaultChatUri(session), chatTurnComplete('turn-waiting-for-sponsor', 1));
				await residency.reconcile();
				await timeout(60_000);
				await residency.reconcile();
				const waiting = {
					resident: !!stateManager.getSessionState(session.toString()),
					pending: stateManager.getChatState(chat)?.queuedMessages?.map(message => message.id),
					released: [...released],
				};
				stateManager.dispatchServerAction(chat, { type: ActionType.ChatPendingMessageRemoved, id: 'pending', kind });
				await timeout(10_001);
				await residency.reconcile();
				assert.deepStrictEqual({ waiting, evicted }, {
					waiting: { resident: true, pending: ['pending'], released: [] },
					evicted: [session.toString()],
				});
			}));
		}
	}

	test('rechecks pending messages after an asynchronous release preflight', async () => {
		residency.dispose();
		const entered = new DeferredPromise<void>();
		const resume = new DeferredPromise<void>();
		delegate.createRelease = session => ({
			canRelease: async () => { entered.complete(); await resume.p; return true; },
			release: async () => { released.push(session.toString()); },
		});
		residency = createResidency(0);
		const session = createUsedSession('pending-during-release');
		await entered.p;
		stateManager.dispatchServerAction(buildDefaultChatUri(session), {
			type: ActionType.ChatPendingMessageSet, id: 'pending', kind: PendingMessageKind.Queued,
			message: { text: 'unsent work', origin: { kind: MessageKind.User } },
		});
		resume.complete();
		await residency.reconcile();
		assert.deepStrictEqual({ resident: !!stateManager.getSessionState(session.toString()), released, evicted }, {
			resident: true, released: [], evicted: [],
		});
	});

	test('retries a due release that failed after its provider let go of the session', async () => {
		residency.dispose();
		const held = new Set<string>();
		delegate.isHeldInUse = session => held.has(session.toString());
		let attempts = 0;
		delegate.createRelease = session => ({
			canRelease: async () => true,
			release: async () => {
				attempts++;
				held.delete(session.toString());
				if (attempts === 1) {
					throw new Error('transient');
				}
				released.push(session.toString());
			},
		});
		residency = createResidency(10, 10, 0);
		const session = createUsedSession('let-go');
		held.add(session.toString());

		await residency.reconcile();
		await waitForEviction(session);

		assert.deepStrictEqual({ attempts, released }, { attempts: 2, released: [session.toString()] });
	});

	test('keeps state after a failed release and retries', async () => {
		residency.dispose();
		let attempts = 0;
		delegate.createRelease = session => ({
			canRelease: async () => true,
			release: async () => {
				attempts++;
				if (attempts === 1) {
					throw new Error('transient');
				}
				released.push(session.toString());
			},
		});
		residency = createResidency(10, 10);
		const session = createUsedSession('retry');
		stateManager.dispatchServerAction(session.toString(), { type: ActionType.SessionIsArchivedChanged, isArchived: true });

		await residency.reconcile();
		const residentAfterFailure = stateManager.getSessionState(session.toString()) !== undefined;
		await waitForEviction(session);

		assert.deepStrictEqual({
			attempts,
			residentAfterFailure,
		}, {
			attempts: 2,
			residentAfterFailure: true,
		});
	});

	test('restores MRU tracking when disposal fails', async () => {
		residency.dispose();
		residency = createResidency(0);
		const session = createUsedSession('dispose-failure');

		await assert.rejects(
			() => residency.runDisposal(session, async () => { throw new Error('transient disposal failure'); }),
			/transient disposal failure/,
		);
		await waitForEviction(session);

		assert.deepStrictEqual(released, [session.toString()]);
	});

	test('keeps the disposal guard while overlapping disposals remain', async () => {
		const session = createUsedSession('overlapping-disposals');
		const firstStarted = new DeferredPromise<void>();
		const secondStarted = new DeferredPromise<void>();
		const finishFirst = new DeferredPromise<void>();
		const finishSecond = new DeferredPromise<void>();
		const first = residency.runDisposal(session, async () => {
			firstStarted.complete();
			await finishFirst.p;
		});
		await firstStarted.p;
		const second = residency.runDisposal(session, async () => {
			secondStarted.complete();
			await finishSecond.p;
		});
		await secondStarted.p;

		finishFirst.complete();
		await first;
		const guardedAfterFirst = residency.isBeingDisposed(session);
		finishSecond.complete();
		await second;

		assert.deepStrictEqual({
			guardedAfterFirst,
			guardedAfterBoth: residency.isBeingDisposed(session),
		}, {
			guardedAfterFirst: true,
			guardedAfterBoth: false,
		});
	});

	test('revalidates recency after asynchronous provider preflight', async () => {
		residency.dispose();
		const canRelease = new DeferredPromise<void>();
		let createReleaseCalls = 0;
		delegate.createRelease = session => {
			createReleaseCalls++;
			return {
				canRelease: async () => {
					await canRelease.p;
					return true;
				},
				release: async () => { released.push(session.toString()); },
			};
		};
		residency = createResidency(1);
		const first = createUsedSession('first');
		const second = createUsedSession('second');
		const reconcile = residency.reconcile();
		await timeout(0);

		residency.touch(first);
		canRelease.complete();
		await reconcile;
		await residency.reconcile();

		assert.deepStrictEqual({
			createReleaseCalls,
			resident: [first, second].map(session => stateManager.getSessionState(session.toString()) !== undefined),
		}, {
			createReleaseCalls: 2,
			resident: [true, false],
		});
	});

	test('latches a release veto even when eligibility returns before the provider finishes', async () => {
		residency.dispose();
		const checks: boolean[] = [];
		delegate.createRelease = session => ({
			canRelease: async () => true,
			release: async (_chats, canContinue) => {
				assert.ok(canContinue);
				checks.push(canContinue());
				subscriptions.addSubscriber(session, 'observer');
				checks.push(canContinue());
				subscriptions.removeSubscriber(session, 'observer');
				checks.push(canContinue());
			},
		});
		residency = createResidency(0);
		const session = createUsedSession('vetoed');

		await residency.reconcile();

		const attempts = Array.from({ length: checks.length / 3 }, (_, index) => checks.slice(index * 3, index * 3 + 3));
		assert.deepStrictEqual({
			attempted: attempts.length > 0,
			patterns: [...new Set(attempts.map(attempt => JSON.stringify(attempt)))],
			released,
			resident: stateManager.getSessionState(session.toString()) !== undefined,
		}, {
			attempted: true,
			patterns: ['[true,false,false]'],
			released: [],
			resident: true,
		});
	});

	test('does not continue release after disposal', async () => {
		residency.dispose();
		const canRelease = new DeferredPromise<void>();
		delegate.createRelease = session => ({
			canRelease: async () => {
				await canRelease.p;
				return true;
			},
			release: async () => { released.push(session.toString()); },
		});
		residency = createResidency(0, 10);
		const session = createUsedSession('disposed');
		const reconcile = residency.reconcile();
		await timeout(0);

		residency.dispose();
		canRelease.complete();
		await reconcile;
		await timeout(15);

		assert.deepStrictEqual({
			released,
			resident: stateManager.getSessionState(session.toString()) !== undefined,
		}, {
			released: [],
			resident: true,
		});
	});

	test('a session a move holds (C15) loads once, never counts towards the limit, and is dropped when the last move ends, whatever its subscribers', async () => {
		residency.dispose();
		residency = createResidency(1);
		const resident = createUsedSession('resident');
		const moved = AgentSession.uri('copilot', 'moved');
		let loads = 0;
		const load = async () => {
			loads++;
			stateManager.restoreSessionData({
				resource: moved.toString(),
				provider: 'copilot',
				title: 'moved',
				status: SessionStatus.Idle,
				createdAt: '2025-01-01T00:00:00.000Z',
				modifiedAt: '2025-01-01T00:00:00.000Z',
				defaultChat: buildDefaultChatUri(moved.toString()),
			}, (_session, chat) => chat, { title: undefined, modifiedAt: '2025-01-01T00:00:00.000Z', workingDirectories: undefined, isRead: undefined, draft: undefined, config: undefined, providerData: undefined, resolver: async () => ({ turns: [] }) });
		};
		const first = residency.holdForMove(moved, load)!;
		const second = residency.holdForMove(moved, load)!;
		await Promise.all([first.loaded, second.loaded]);
		subscriptions.addSubscriber(moved, 'client');
		residency.touch(moved);
		await residency.reconcile();
		const whileHeld = { resident: stateManager.getSessionState(resident.toString()) !== undefined, moved: stateManager.getSessionState(moved.toString()) !== undefined, held: residency.isHeldForMove(moved) };

		let waited = false;
		const wait = residency.waitForRelease(moved).then(() => { waited = true; });
		first.dispose();
		await timeout(0);
		const afterFirst = { moved: stateManager.getSessionState(moved.toString()) !== undefined, waited };
		second.dispose();
		const holdWhileDropping = residency.holdForMove(moved, load);
		await wait;

		assert.deepStrictEqual({ loads, whileHeld, afterFirst, holdWhileDropping, afterLast: { moved: stateManager.getSessionState(moved.toString()) !== undefined, held: residency.isHeldForMove(moved) }, released, evicted }, {
			loads: 1,
			whileHeld: { resident: true, moved: true, held: true },
			afterFirst: { moved: true, waited: false },
			holdWhileDropping: undefined,
			afterLast: { moved: false, held: false },
			released: [moved.toString()],
			evicted: [moved.toString()],
		});
		subscriptions.removeSubscriber(moved, 'client');
	});

	suite('archived chats', () => {
		let chatReleases: { readonly session: string; readonly chats: readonly string[] }[];
		let canReleaseChat: () => Promise<boolean>;
		let releaseChat: (canContinue: () => boolean) => Promise<boolean>;
		let releasesIndividualChats: boolean;
		let onDidReleaseChats: Emitter<void>;
		let clientSeq: number;

		setup(() => {
			chatReleases = [];
			canReleaseChat = async () => true;
			releaseChat = async () => true;
			releasesIndividualChats = true;
			onDidReleaseChats = disposables.add(new Emitter<void>());
			clientSeq = 0;
			delegate.getSessionChats = session => [URI.parse(buildDefaultChatUri(session)), URI.parse(buildChatUri(session, 'peer'))];
			delegate.createChatRelease = session => releasesIndividualChats ? {
				canRelease: () => canReleaseChat(),
				// Like a provider, the fake checks whether to continue before it releases anything.
				release: async (chats, canContinue = () => true) => {
					if (await releaseChat(canContinue) && canContinue()) {
						chatReleases.push({ session: session.toString(), chats: chats.map(chat => chat.toString()) });
						onDidReleaseChats.fire();
					}
				},
			} : undefined;
		});

		/** A used session with a peer chat; a client showing it keeps it loaded, whatever the residency limit. */
		function createSessionWithPeer(id: string, shown = true): { readonly session: URI; readonly peer: string } {
			const session = createUsedSession(id);
			const peer = buildChatUri(session, 'peer');
			stateManager.addChat(session.toString(), peer, creationTimeChatStorageResource(session.toString(), peer, buildDefaultChatUri(session)));
			if (shown) {
				subscriptions.addSubscriber(session, 'client');
				subscriptions.setSubscriptionOwner(session, session.toString());
			}
			return { session, peer };
		}

		/** Archives `chat` as a client (or a tool acting as one) requests it. */
		function archive(chat: string, isArchived = true): void {
			stateManager.dispatchClientAction(chat, { type: ActionType.ChatIsArchivedChanged, isArchived }, { clientId: 'client', clientSeq: ++clientSeq });
		}

		function startTurn(chat: string, turnId: string): void {
			stateManager.dispatchServerAction(chat, chatTurnStarted(turnId, turnId, '2025-01-01T00:00:00.000Z'));
		}

		function nextChatRelease(): Promise<void> {
			return Event.toPromise(onDidReleaseChats.event);
		}

		test('releases the runtime of a peer chat archived in a session that stays loaded, by a client or the host, once, whatever holds the session', async () => {
			residency.dispose();
			// Neither a client showing the session nor an Agent Merge hold on it keeps an archived chat's runtime.
			residency = createResidency(0, 30_000, 10_000, () => true);
			const { session, peer } = createSessionWithPeer('archived-peer');
			// Such as an archive an older build recorded, which the host imports.
			const imported = buildChatUri(session, 'imported');
			stateManager.addChat(session.toString(), imported, creationTimeChatStorageResource(session.toString(), imported, buildDefaultChatUri(session)));

			archive(peer);
			stateManager.dispatchServerAction(imported, { type: ActionType.ChatIsArchivedChanged, isArchived: true });
			await residency.reconcile();
			await residency.reconcile();

			assert.deepStrictEqual({
				chatReleases,
				loaded: stateManager.getSessionState(session.toString()) !== undefined,
				peerArchived: isSessionStatusArchived(stateManager.getChatState(peer)?.status),
				evicted,
			}, {
				chatReleases: [{ session: session.toString(), chats: [peer] }, { session: session.toString(), chats: [imported] }],
				loaded: true,
				peerArchived: true,
				evicted: [],
			});
		});

		test('releases nothing for a default chat, a rejected or passive archive, a peer unarchived before its release, or a provider that releases chats only with their session', async () => {
			const { session, peer } = createSessionWithPeer('not-released');
			const peerOf = (name: string) => {
				const chat = buildChatUri(session, name);
				stateManager.addChat(session.toString(), chat, creationTimeChatStorageResource(session.toString(), chat, buildDefaultChatUri(session)));
				return chat;
			};
			const rejected = peerOf('rejected');
			// Such as a saved chat's continuation, which archives its source without releasing it.
			const published = peerOf('published');
			const preflight = new DeferredPromise<void>();
			const resume = new DeferredPromise<void>();
			canReleaseChat = async () => {
				preflight.complete();
				await resume.p;
				return true;
			};

			archive(buildDefaultChatUri(session));
			stateManager.rejectClientAction(rejected, { type: ActionType.ChatIsArchivedChanged, isArchived: true }, { clientId: 'client', clientSeq: ++clientSeq }, 'Rejected');
			const passiveArchive = { type: ActionType.ChatIsArchivedChanged, isArchived: true } as const;
			delegate.isPassiveArchive = action => action === passiveArchive;
			stateManager.dispatchServerAction(published, passiveArchive);
			archive(peer);
			await preflight.p;
			archive(peer, false);
			resume.complete();
			await residency.reconcile();
			const withIndividualRelease = [...chatReleases];

			releasesIndividualChats = false;
			archive(peer);
			await residency.reconcile();

			assert.deepStrictEqual({ withIndividualRelease, chatReleases }, { withIndividualRelease: [], chatReleases: [] });
		});

		test('waits until no chat of its session works, such as a subagent the archived chat started', async () => {
			const { session, peer } = createSessionWithPeer('archived-while-working');
			const subagent = buildChatUri(session, 'subagent');
			stateManager.addChat(session.toString(), subagent, creationTimeChatStorageResource(session.toString(), subagent, buildDefaultChatUri(session)));
			startTurn(peer, 'peer-turn');
			startTurn(subagent, 'subagent-turn');

			archive(peer);
			stateManager.dispatchServerAction(peer, chatTurnComplete('peer-turn', 1));
			await residency.reconcile();
			const whileSubagentWorks = [...chatReleases];
			const release = nextChatRelease();
			stateManager.dispatchServerAction(subagent, chatTurnComplete('subagent-turn', 1));
			await release;

			assert.deepStrictEqual({ whileSubagentWorks, chatReleases }, {
				whileSubagentWorks: [],
				chatReleases: [{ session: session.toString(), chats: [peer] }],
			});
		});

		test('releases an archived chat whose history is read again later, such as after a restart', async () => {
			const { session } = createSessionWithPeer('restored-archived');
			const restored = buildChatUri(session, 'restored');
			stateManager.registerRestoredChatSummary(session.toString(), restored, {
				storageResource: creationTimeChatStorageResource(session.toString(), restored, buildDefaultChatUri(session)),
				archived: true,
				resolver: async () => ({ turns: [] }),
			});
			await residency.reconcile();
			const beforeRead = [...chatReleases];

			const release = nextChatRelease();
			await stateManager.resolveChatState(restored);
			await release;

			assert.deepStrictEqual({ beforeRead, chatReleases }, {
				beforeRead: [],
				chatReleases: [{ session: session.toString(), chats: [restored] }],
			});
		});

		test('releases an archived chat again when reading the transcript of a subagent it spawned starts its runtime again', async () => {
			const { session, peer } = createSessionWithPeer('archived-subagent-parent');
			archive(peer);
			await residency.reconcile();
			const subagent = buildChatUri(session, 'subagent');
			stateManager.registerRestoredChatSummary(session.toString(), subagent, {
				storageResource: creationTimeChatStorageResource(session.toString(), subagent, buildDefaultChatUri(session)),
				origin: { kind: ChatOriginKind.Tool, chat: peer, toolCallId: 'tool-call' },
				resolver: async () => ({ turns: [] }),
			});

			const release = nextChatRelease();
			await stateManager.resolveChatState(subagent);
			await release;

			assert.deepStrictEqual(chatReleases, [
				{ session: session.toString(), chats: [peer] },
				{ session: session.toString(), chats: [peer] },
			]);
		});

		test('retries an archived chat its provider refuses or fails to release, and one whose session got busy while its provider released it', async () => {
			residency.dispose();
			residency = createResidency(10, 1);
			const { session, peer } = createSessionWithPeer('archived-retry');
			const defaultChat = buildDefaultChatUri(session);
			let preflights = 0;
			let attempts = 0;
			canReleaseChat = async () => ++preflights > 1;
			releaseChat = async canContinue => {
				attempts++;
				if (attempts === 1) {
					throw new Error('transient');
				}
				if (attempts === 2) {
					// The session gets busy while the provider releases, and is idle again before it returns.
					startTurn(defaultChat, 'default-turn');
					const vetoed = !canContinue();
					stateManager.dispatchServerAction(defaultChat, chatTurnComplete('default-turn', 1));
					return !vetoed;
				}
				return true;
			};

			const release = nextChatRelease();
			archive(peer);
			await release;

			assert.deepStrictEqual({ preflights, attempts, chatReleases }, {
				preflights: 4,
				attempts: 3,
				chatReleases: [{ session: session.toString(), chats: [peer] }],
			});
		});

		test('checks an archived chat again once its session stops being busy with anything else, such as a restore', async () => {
			residency.dispose();
			let blocked = true;
			delegate.isReleaseBlocked = () => blocked;
			residency = createResidency(10, 1);
			const { session, peer } = createSessionWithPeer('archived-blocked');

			archive(peer);
			await residency.reconcile();
			await timeout(10);
			const whileBlocked = [...chatReleases];
			const release = nextChatRelease();
			blocked = false;
			await release;

			assert.deepStrictEqual({ whileBlocked, chatReleases }, {
				whileBlocked: [],
				chatReleases: [{ session: session.toString(), chats: [peer] }],
			});
		});

		test('leaves an archived chat to the release of its archived session, and to its session\'s disposal', async () => {
			const archivedSession = createSessionWithPeer('archived-with-session', false);
			archive(archivedSession.peer);
			stateManager.dispatchServerAction(archivedSession.session.toString(), { type: ActionType.SessionIsArchivedChanged, isArchived: true });
			await residency.reconcile();

			const disposedSession = createSessionWithPeer('disposed-with-chat');
			const disposing = new DeferredPromise<void>();
			const disposal = residency.runDisposal(disposedSession.session, async () => {
				await disposing.p;
				stateManager.removeSession(disposedSession.session.toString());
			});
			archive(disposedSession.peer);
			await residency.reconcile();
			disposing.complete();
			await disposal;
			await residency.reconcile();

			assert.deepStrictEqual({ chatReleases, released, evicted }, {
				chatReleases: [],
				released: [archivedSession.session.toString()],
				evicted: [archivedSession.session.toString()],
			});
		});
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../base/common/async.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { NullLogService } from '../../../log/common/log.js';
import { ActionType, NotificationType, type ActionEnvelope, type INotification } from '../../common/state/sessionActions.js';
import { chatTurnComplete, chatTurnStarted } from '../common/chatActionBuilders.js';
import { ChangesetStatus, ChatInputQuestionKind, ChatInputResponseKind, ChatInteractivity, ChatOriginKind, MessageKind, SessionSummary, ResponsePartKind, ROOT_STATE_URI, SessionLifecycle, SessionStatus, TurnState, buildChatUri, buildDefaultChatUri, buildSubagentSessionUri, buildSubagentSessionUriPrefix, createErrorResponsePart, isSessionStatusRead, isSubagentSession, mergeSessionWithDefaultChat, parseSubagentSessionUri, readHostBuildInfo, readSessionEhcliAdoptable, withSessionEhcliAdoptable, withSessionGitHubState, withSessionGitState, type ChatState, type MarkdownResponsePart, type SessionState, type Turn } from '../../common/state/sessionState.js';
import { type SessionSummaryChangedParams } from '../../common/state/protocol/notifications.js';
import { SessionOriginKind } from '../../common/state/protocol/state.js';
import { BackgroundWorkKind, type BackgroundShellWork } from '../../common/state/protocol/channels-chat/state.js';
import { AgentHostStateManager, ChatRemovalReason, creationTimeChatStorageResource } from '../../node/agentHostStateManager.js';
import { deriveLegacyDefaultChat } from '../../common/agentHostLegacyDefaultChat.js';
import { buildChangesetUri, buildSessionChangesetUri, buildTurnChangesetUri } from '../../common/changesetUri.js';
import { withAgentCustomizationSettings } from '../../common/agentCustomizationSettings.js';
import { buildAnnotationsUri } from '../../common/annotationsUri.js';
import { withEphemeralSessionMeta } from '../../common/meta/agentEphemeralSessionMeta.js';
import { ChatInputRequestPurpose, withChatInputRequestPurpose } from '../../common/meta/agentChatInputRequestMeta.js';
import { toAgentMergeMessageMeta } from '../../common/meta/agentMergeMessageMeta.js';
import { buildAgentMergePrompt } from '../../common/agentMergePrompt.js';
import { readAgentHostResources } from '../../common/meta/agentHostResources.js';
import { supportsRemoteSessions } from '../../common/meta/agentRemoteSessionMeta.js';
import { collectAgentHostResources } from '../../node/agentHostResources.js';
import { buildCanvasUri } from '../../common/canvasUri.js';
import type { CanvasState } from '../../common/state/protocol/channels-canvas/state.js';
import { CanvasRegistryStatus } from '../../common/state/protocol/channels-canvases/state.js';

suite('AgentHostStateManager', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let manager: AgentHostStateManager;
	const sessionUri = URI.from({ scheme: 'copilot', path: '/test-session' }).toString();
	const sessionChatUri = buildDefaultChatUri(sessionUri);

	function makeSessionSummary(resource?: string): SessionSummary & { readonly defaultChat: string } {
		return {
			resource: resource ?? sessionUri,
			defaultChat: buildDefaultChatUri(resource ?? sessionUri),
			provider: 'copilot',
			title: 'Test',
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
			project: { uri: 'file:///test-project', displayName: 'Test Project' },
		};
	}

	setup(() => {
		manager = disposables.add(new AgentHostStateManager(new NullLogService()));
	});

	test('createSession creates initial state with lifecycle Creating', () => {
		const state = manager.createSession(makeSessionSummary());
		assert.strictEqual(state.lifecycle, SessionLifecycle.Creating);
		const chatState = manager.getDefaultChatState(sessionUri);
		assert.strictEqual(chatState?.turns.length, 0);
		assert.strictEqual(chatState?.activeTurn, undefined);
		assert.strictEqual(manager.getSessionSummary(sessionUri)?.resource.toString(), sessionUri.toString());
	});

	test('a session restored with its data only (C15) registers its chats, its default chat unresolved, and no client sees it until it is removed', async () => {
		const peer = buildChatUri(sessionUri, 'peer');
		const resolved: string[] = [];
		manager.restoreSessionData({ ...makeSessionSummary(), workingDirectories: ['file:///repo'], chats: [{ resource: sessionChatUri, title: '', status: SessionStatus.Idle }, { resource: peer, title: 'Peer', status: SessionStatus.Idle }] }, creationTimeChatStorageResource, {
			title: 'Default',
			modifiedAt: new Date(0).toISOString(),
			workingDirectories: ['file:///repo'],
			isRead: true,
			draft: undefined,
			config: { values: { own: true } },
			providerData: 'default-backing',
			resolver: async providerData => {
				resolved.push(providerData ?? '');
				return { turns: [] };
			},
		});
		const whileLoaded = {
			dataOnly: manager.isDataOnlySession(sessionUri),
			chats: manager.getSessionState(sessionUri)?.chats.map(chat => chat.resource),
			owners: [sessionChatUri, peer].map(chat => manager.getChatOwner(chat)),
			defaultChatResolved: manager.getChatState(sessionChatUri) !== undefined,
			defaultChatFolders: manager.getSessionState(sessionUri)?.chats.find(chat => chat.resource === sessionChatUri)?.workingDirectories,
			defaultChatConfig: manager.getChatConfig(sessionChatUri)?.values,
			snapshots: [sessionUri, sessionChatUri, peer].map(resource => manager.getSnapshot(resource) !== undefined),
		};
		await manager.resolveChatState(sessionChatUri);
		const resolvedSnapshot = manager.getSnapshot(sessionChatUri) !== undefined;
		manager.removeSession(sessionUri);

		assert.deepStrictEqual({ whileLoaded, resolved, resolvedSnapshot, dataOnlyAfterRemoval: manager.isDataOnlySession(sessionUri) }, {
			whileLoaded: {
				dataOnly: true,
				chats: [sessionChatUri, peer],
				owners: [sessionUri, sessionUri],
				defaultChatResolved: false,
				defaultChatFolders: ['file:///repo'],
				defaultChatConfig: { own: true },
				snapshots: [false, false, false],
			},
			resolved: ['default-backing'],
			resolvedSnapshot: false,
			dataOnlyAfterRemoval: false,
		});
	});

	suite('Copilot head-branch PR publication', () => {
		const reference = { referenceType: 'pr', repository: 'owner/repo', number: 42, title: '', url: 'https://github.com/owner/repo/pull/42', relations: ['headBranch'] };
		const summary = () => ({
			...makeSessionSummary(),
			workingDirectories: ['file:///repo'],
			_meta: withSessionGitHubState(withSessionGitState({ unrelated: true }, { branchName: 'feature' }), 'file:///repo', {
				owner: 'owner', repo: 'repo', pullRequestUrls: [reference.url], pullRequestBranchName: 'feature',
			}),
		});

		test('publishes identical metadata in new-session state, snapshot and summary', () => {
			const state = manager.createSession(summary());
			assert.deepStrictEqual([
				state._meta?.['copilot.githubReferences'],
				(manager.getSnapshot(sessionUri)?.state as SessionState)._meta?.['copilot.githubReferences'],
				manager.getSessionSummary(sessionUri)?._meta?.['copilot.githubReferences'],
			], [[reference], [reference], [reference]]);
		});

		test('publishes restored and dormant list sessions without materializing them', () => {
			const listed = manager.prepareSessionSummariesForListing([summary()])[0];
			const state = manager.restoreSession(summary(), [], creationTimeChatStorageResource);
			assert.deepStrictEqual([listed._meta?.['copilot.githubReferences'], state._meta?.['copilot.githubReferences']], [[reference], [reference]]);
		});

		test('streams metadata changes and clears a PR when the branch changes', () => {
			manager.createSession({ ...makeSessionSummary(), workingDirectories: ['file:///repo'] });
			const metadata: unknown[] = [];
			disposables.add(manager.onDidEmitEnvelope(envelope => {
				if (envelope.action.type === ActionType.SessionMetaChanged) {
					metadata.push(envelope.action._meta?.['copilot.githubReferences']);
				}
			}));
			manager.setSessionMeta(sessionUri, summary()._meta);
			manager.setSessionMeta(sessionUri, withSessionGitState(manager.getSessionState(sessionUri)?._meta, { branchName: 'other' }));
			assert.deepStrictEqual({
				metadata,
				current: manager.getSessionSummary(sessionUri)?._meta,
			}, {
				metadata: [[reference], undefined],
				current: withSessionGitState(summary()._meta, { branchName: 'other' }),
			});
		});

		test('clears the association when the primary working directory is removed', () => {
			manager.createSession(summary());
			manager.dispatchServerAction(sessionUri, { type: ActionType.SessionWorkingDirectoryRemoved, directory: 'file:///repo' });
			assert.strictEqual(manager.getSessionSummary(sessionUri)?._meta?.['copilot.githubReferences'], undefined);
		});

		test('publishes the replacement primary checkout PR after metadata is updated', () => {
			manager.createSession(summary());
			const replacementUrl = 'https://github.com/other/repo/pull/43';
			manager.setSessionMeta(sessionUri, withSessionGitHubState(manager.getSessionState(sessionUri)?._meta, 'file:///replacement', {
				owner: 'other', repo: 'repo', pullRequestUrls: [replacementUrl], pullRequestBranchName: 'feature',
			}));
			manager.dispatchServerAction(sessionUri, { type: ActionType.SessionWorkingDirectoryReplaced, directory: 'file:///repo', replacement: 'file:///replacement' });
			assert.deepStrictEqual(manager.getSessionSummary(sessionUri)?._meta?.['copilot.githubReferences'], [{
				...reference, repository: 'other/repo', number: 43, url: replacementUrl,
			}]);
		});
	});

	test('onDidChangeSessionWorkingDirectories fires only when the working-directory set changes', () => {
		manager.createSession(makeSessionSummary());
		const fired: string[] = [];
		disposables.add(manager.onDidChangeSessionWorkingDirectories(({ session }) => fired.push(session)));

		// Adding a root changes the set -> fires.
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionWorkingDirectorySet, directory: 'file:///a' });
		// Re-adding the same root is a reducer no-op -> does not fire.
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionWorkingDirectorySet, directory: 'file:///a' });
		// Adding a second root changes the set -> fires.
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionWorkingDirectorySet, directory: 'file:///b' });
		// Removing a root changes the set -> fires.
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionWorkingDirectoryRemoved, directory: 'file:///b' });

		assert.deepStrictEqual(fired, [sessionUri, sessionUri, sessionUri]);
	});

	test('onDidChangeSessionWorkingDirectories identifies chat-owned changes', () => {
		manager.createSession(makeSessionSummary());
		const fired: string[] = [];
		disposables.add(manager.onDidChangeSessionWorkingDirectories(({ session }) => fired.push(session)));

		manager.dispatchServerAction(sessionChatUri, { type: ActionType.ChatWorkingDirectorySet, directory: 'file:///chat' });
		manager.dispatchServerAction(sessionChatUri, { type: ActionType.ChatWorkingDirectorySet, directory: 'file:///chat' });
		manager.dispatchServerAction(sessionChatUri, { type: ActionType.ChatWorkingDirectoryRemoved, directory: 'file:///chat' });

		assert.deepStrictEqual(fired, [sessionChatUri, sessionChatUri]);
	});

	test('batches chat working-directory invalidation by effective scope', () => {
		manager.createSession({ ...makeSessionSummary(), workingDirectories: ['file:///a', 'file:///b'] });
		const peer = buildChatUri(sessionUri, 'peer');
		manager.addChat(sessionUri, peer, creationTimeChatStorageResource(sessionUri, peer, buildDefaultChatUri(sessionUri)));
		const fired: string[] = [];
		const actions: string[] = [];
		disposables.add(manager.onDidChangeSessionWorkingDirectories(({ session }) => fired.push(session)));
		disposables.add(manager.onDidEmitEnvelope(envelope => {
			if (envelope.channel === peer && envelope.action.type === ActionType.ChatWorkingDirectorySet) {
				actions.push(envelope.action.directory);
			}
		}));

		manager.runWithBatchedWorkingDirectoryChanges(() => {
			manager.dispatchServerAction(peer, { type: ActionType.ChatWorkingDirectorySet, directory: 'file:///a' });
			manager.dispatchServerAction(peer, { type: ActionType.ChatWorkingDirectorySet, directory: 'file:///b' });
		});
		manager.runWithBatchedWorkingDirectoryChanges(() => {
			manager.dispatchServerAction(peer, { type: ActionType.ChatWorkingDirectoryRemoved, directory: 'file:///b' });
			manager.dispatchServerAction(peer, { type: ActionType.ChatWorkingDirectorySet, directory: 'file:///c' });
		});

		assert.deepStrictEqual({ fired, actions }, {
			fired: [peer],
			actions: ['file:///a', 'file:///b', 'file:///c'],
		});
	});

	test('getSnapshot returns undefined for unknown session', () => {
		const unknown = URI.from({ scheme: 'copilot', path: '/unknown' }).toString();
		const snapshot = manager.getSnapshot(unknown);
		assert.strictEqual(snapshot, undefined);
	});

	test('background work stays on each chat across turns and is not mirrored into the session catalog', () => {
		manager.createSession(makeSessionSummary());
		const peer = buildChatUri(sessionUri, 'peer');
		manager.addChat(sessionUri, peer, creationTimeChatStorageResource(sessionUri, peer, buildDefaultChatUri(sessionUri)));
		const shell: BackgroundShellWork = {
			kind: BackgroundWorkKind.Shell, id: 'shared-id', label: 'Run tests', command: 'npm test',
			startedAt: new Date(0).toISOString(),
		};
		manager.dispatchServerAction(sessionChatUri, { type: ActionType.ChatBackgroundWorkSet, work: shell });
		manager.dispatchServerAction(peer, { type: ActionType.ChatBackgroundWorkSet, work: { ...shell, command: 'npm run build' } });
		manager.dispatchServerAction(sessionChatUri, chatTurnStarted('turn', 'Follow-up', new Date(0).toISOString()));
		manager.dispatchServerAction(sessionChatUri, chatTurnComplete('turn', 1));
		const afterTurn = manager.getChatState(sessionChatUri)?.backgroundWork;
		manager.dispatchServerAction(sessionChatUri, { type: ActionType.ChatBackgroundWorkRemoved, id: shell.id });

		assert.deepStrictEqual({
			afterTurn,
			chats: [sessionChatUri, peer].map(chat => manager.getChatState(chat)?.backgroundWork),
			mirrored: manager.getSessionState(sessionUri)?.chats.some(chat => Object.keys(chat).includes('backgroundWork')),
		}, {
			afterTurn: [shell],
			chats: [[], [{ ...shell, command: 'npm run build' }]],
			mirrored: false,
		});
	});

	test('hosts canvas state independently of chat membership and removes dead sources', () => {
		manager.createSession(makeSessionSummary());
		const resource = 'ahp-canvas:/client.example-opaque-preview';
		const canvas: CanvasState = {
			instanceId: 'preview', extensionId: 'project:preview', canvasId: 'preview',
			uri: 'https://example.test/preview',
		};
		const actions: ActionEnvelope[] = [];
		disposables.add(manager.onDidEmitEnvelope(action => actions.push(action)));
		manager.setCanvasState(sessionChatUri, resource, canvas);
		manager.setCanvasState(sessionChatUri, resource, canvas);
		manager.dispatchServerAction(sessionChatUri, {
			type: ActionType.ChatCanvasesChanged, canvases: [{ resource }],
		});
		const ready = manager.getSnapshot(resource)?.state;
		const collection = manager.ensureCanvasCollection(sessionChatUri);
		const collectionReady = manager.getSnapshot(collection)?.state;
		const references = manager.getChatState(sessionChatUri)?.canvases;
		const { uri: _uri, ...unavailable } = canvas;
		manager.setCanvasState(sessionChatUri, resource, unavailable);
		const cleared = manager.getSnapshot(resource)?.state;
		manager.dispatchServerAction(sessionChatUri, { type: ActionType.ChatCanvasesChanged, canvases: undefined });
		const types = actions.map(action => action.action.type);
		const peer = buildChatUri(sessionUri, 'peer');
		manager.addChat(sessionUri, peer, creationTimeChatStorageResource(sessionUri, peer, buildDefaultChatUri(sessionUri)));
		assert.throws(() => manager.setCanvasState(peer, resource, canvas), /already bound to another chat/);
		assert.throws(() => manager.setCanvasState(sessionChatUri, 'ahp-canvas:/encoded%2Fidentity', canvas), /Invalid ahp-canvas channel/);
		assert.deepStrictEqual({
			ready, cleared, references, removed: manager.getSnapshot(resource), collectionReady,
			collectionEmpty: manager.getCanvasCollection(collection)?.state.canvases,
			types,
		}, {
			ready: { ...canvas, url: canvas.uri }, cleared: unavailable, references: [{ resource }], removed: undefined,
			collectionReady: { registry: { status: CanvasRegistryStatus.Uninitialized }, canvases: [{ resource }] },
			collectionEmpty: [],
			types: [ActionType.ChatCanvasesUriChanged, ActionType.CanvasStateChanged, ActionType.CanvasesCanvasSet, ActionType.ChatCanvasesChanged,
			ActionType.CanvasStateChanged, ActionType.CanvasesCanvasRemoved, ActionType.ChatCanvasesChanged],
		});
	});

	test('Canvas signals during chat registration preserve the new chat before its catalog entry is installed', () => {
		const resource = 'ahp-canvas:/registered';
		const canvas: CanvasState = { instanceId: 'registered', extensionId: 'preview', canvasId: 'preview' };
		disposables.add(manager.onDidRegisterChat(({ chat }) => {
			manager.setCanvasState(chat, resource, canvas);
			manager.dispatchServerAction(chat, { type: ActionType.ChatCanvasesChanged, canvases: [{ resource }] });
		}));
		manager.createSession(makeSessionSummary());
		const collection = manager.getChatState(sessionChatUri)?.canvasesUri;
		assert.deepStrictEqual({
			chat: manager.getChatState(sessionChatUri)?.resource,
			canvas: manager.getCanvas(resource)?.state,
			membership: collection ? manager.getCanvasCollection(collection)?.state.canvases : undefined,
		}, { chat: sessionChatUri, canvas, membership: [{ resource }] });
	});

	test('Canvas membership batches preserve staged instances through initial publication and replacement', () => {
		manager.createSession(makeSessionSummary());
		const state = (id: string): CanvasState => ({ instanceId: id, extensionId: 'preview', canvasId: 'preview' });
		const first = 'ahp-canvas:/first';
		const second = 'ahp-canvas:/second';
		const third = 'ahp-canvas:/third';
		manager.setCanvasState(sessionChatUri, first, state('first'));
		manager.setCanvasState(sessionChatUri, second, state('second'));
		manager.dispatchServerAction(sessionChatUri, {
			type: ActionType.ChatCanvasesChanged,
			canvases: [{ resource: first }, { resource: second }],
		});
		const initial = [manager.getSnapshot(first)?.state, manager.getSnapshot(second)?.state];
		manager.setCanvasState(sessionChatUri, third, state('third'));
		manager.dispatchServerAction(sessionChatUri, {
			type: ActionType.ChatCanvasesChanged,
			canvases: [{ resource: second }, { resource: third }],
		});
		assert.deepStrictEqual({
			initial,
			replacement: [manager.getSnapshot(first)?.state, manager.getSnapshot(second)?.state, manager.getSnapshot(third)?.state],
			legacy: manager.getChatState(sessionChatUri)?.canvases,
			membership: manager.getCanvasCollection(manager.ensureCanvasCollection(sessionChatUri))?.state.canvases,
		}, {
			initial: [state('first'), state('second')],
			replacement: [undefined, state('second'), state('third')],
			legacy: [{ resource: second }, { resource: third }],
			membership: [{ resource: second }, { resource: third }],
		});
	});

	test('a provider membership update keeps the live canvases the host serves', () => {
		manager.createSession(makeSessionSummary());
		const state = (id: string): CanvasState => ({ instanceId: id, extensionId: id === 'host' ? 'host:packages:preview' : 'user:preview', canvasId: 'preview' });
		const providerCanvas = 'ahp-canvas:/provider';
		const hostCanvas = 'ahp-canvas:/host';
		manager.setCanvasState(sessionChatUri, providerCanvas, state('provider'));
		manager.dispatchServerAction(sessionChatUri, { type: ActionType.ChatCanvasesChanged, canvases: [{ resource: providerCanvas }] });
		manager.setHostCanvas(sessionChatUri, hostCanvas, state('host'));
		const both = manager.getChatState(sessionChatUri)?.canvases;
		manager.dispatchServerAction(sessionChatUri, { type: ActionType.ChatCanvasesChanged, canvases: undefined });
		const afterProviderRemoval = [manager.getChatState(sessionChatUri)?.canvases, manager.getCanvas(providerCanvas)?.state, manager.getCanvas(hostCanvas)?.state];
		manager.removeHostCanvas(sessionChatUri, hostCanvas);
		assert.deepStrictEqual({ both, afterProviderRemoval, removed: [manager.getChatState(sessionChatUri)?.canvases, manager.getCanvas(hostCanvas)] }, {
			both: [{ resource: providerCanvas }, { resource: hostCanvas }],
			afterProviderRemoval: [[{ resource: hostCanvas }], undefined, state('host')],
			removed: [undefined, undefined],
		});
	});

	test('the registry merges the host extensions into a ready provider registry only', () => {
		manager.createSession(makeSessionSummary());
		const collection = manager.ensureCanvasCollection(sessionChatUri);
		const hostExtension = { id: 'host:packages:preview', canvases: [{ id: 'preview', label: 'Preview', description: 'A preview' }] };
		const providerExtension = { id: 'user:notes', canvases: [{ id: 'notes', label: 'Notes', description: 'Notes' }] };
		const impostor = { id: 'host:packages:impostor', canvases: [] };
		const registry = () => manager.getCanvasCollection(collection)?.state.registry;
		manager.setHostCanvasExtensions(sessionChatUri, [hostExtension]);
		const uninitialized = registry();
		manager.setCanvasRegistry(sessionChatUri, { status: CanvasRegistryStatus.Loading });
		const loading = registry();
		manager.setCanvasRegistry(sessionChatUri, { status: CanvasRegistryStatus.Ready, extensions: [providerExtension, impostor] });
		const merged = registry();
		manager.setHostCanvasExtensions(sessionChatUri, []);
		assert.deepStrictEqual({ uninitialized, loading, merged, withoutHost: registry(), provider: manager.getProviderCanvasRegistry(sessionChatUri) }, {
			uninitialized: { status: CanvasRegistryStatus.Uninitialized },
			loading: { status: CanvasRegistryStatus.Loading },
			merged: { status: CanvasRegistryStatus.Ready, extensions: [providerExtension, hostExtension] },
			withoutHost: { status: CanvasRegistryStatus.Ready, extensions: [providerExtension] },
			provider: { status: CanvasRegistryStatus.Ready, extensions: [providerExtension, impostor] },
		});
	});

	test('restored Canvas collection identity survives lazy chat hydration', async () => {
		manager.createSession(makeSessionSummary());
		const peer = buildChatUri(sessionUri, 'canvas-peer');
		manager.registerRestoredChatSummary(sessionUri, peer, {
			storageResource: creationTimeChatStorageResource(sessionUri, peer, sessionChatUri),
			resolver: async () => ({ turns: [] }),
		});
		const collection = manager.ensureCanvasCollection(peer);
		const unresolved = manager.getSnapshot(peer);
		const restored = await manager.resolveChatState(peer);
		assert.deepStrictEqual({
			unresolved,
			restoredCollection: restored?.canvasesUri,
			owner: manager.getCanvasCollection(collection)?.chat,
			currentCollection: manager.getChatState(peer)?.canvasesUri,
		}, { unresolved: undefined, restoredCollection: collection, owner: peer, currentCollection: collection });
	});

	test('session eviction removes owned live canvas channels', () => {
		manager.createSession(makeSessionSummary());
		const resource = buildCanvasUri(URI.parse(sessionChatUri), 'preview').toString();
		manager.setCanvasState(sessionChatUri, resource, { instanceId: 'preview', extensionId: 'project:preview', canvasId: 'preview' });
		const collection = manager.ensureCanvasCollection(sessionChatUri);
		manager.removeSession(sessionUri);
		assert.deepStrictEqual([manager.getSnapshot(resource), manager.getSnapshot(collection)], [undefined, undefined]);
	});

	test('listener-owned envelopes share global ordering without mutating or emitting host state', () => {
		const root = manager.rootState;
		const previous = manager.serverSeq;
		const hostEnvelopes: ActionEnvelope[] = [];
		disposables.add(manager.onDidEmitEnvelope(envelope => hostEnvelopes.push(envelope)));
		const action = { type: ActionType.RootConfigChanged, config: { copilot: { projects: [] } } } as const;
		const relay = manager.createServerActionEnvelope(ROOT_STATE_URI, action);
		manager.dispatchServerAction(ROOT_STATE_URI, { type: ActionType.RootActiveSessionsChanged, activeSessions: 1 });
		assert.deepStrictEqual({
			relay,
			sharedConfigPreserved: manager.rootState.config === root.config,
			hostSequences: hostEnvelopes.map(envelope => envelope.serverSeq),
			snapshotSequence: manager.getSnapshot(ROOT_STATE_URI)?.fromSeq,
		}, {
			relay: { channel: ROOT_STATE_URI, action, serverSeq: previous + 1, origin: undefined }, sharedConfigPreserved: true,
			hostSequences: [previous + 2], snapshotSequence: previous + 2,
		});
	});

	test('getSnapshot returns root snapshot', () => {
		const snapshot = manager.getSnapshot(ROOT_STATE_URI);
		assert.ok(snapshot);
		assert.strictEqual(snapshot.resource.toString(), ROOT_STATE_URI.toString());
		const root = snapshot.state as { agents: unknown[]; activeSessions: number; config?: { values?: Record<string, unknown> } };
		assert.deepStrictEqual(root.agents, []);
		assert.strictEqual(root.activeSessions, 0);
		// Host config is seeded with the platform root schema and defaults.
		assert.ok(root.config, 'root state should include a seeded config');
	});

	test('seeds host build info into root state _meta when provided', () => {
		const buildInfo = { version: '1.96.0', commit: 'abc1234', date: '2024-01-02T03:04:05Z', quality: 'insider' };
		const localManager = disposables.add(new AgentHostStateManager(new NullLogService(), { hostBuildInfo: buildInfo }));
		assert.deepStrictEqual(readHostBuildInfo(localManager.rootState), buildInfo);
	});

	test('omits host build info from root state _meta when not provided', () => {
		assert.strictEqual(readHostBuildInfo(manager.rootState), undefined);
	});

	test('seeds execution resources alongside host build metadata', () => {
		const buildInfo = { version: '1.0.0' };
		const localManager = disposables.add(new AgentHostStateManager(new NullLogService(), { hostBuildInfo: buildInfo }));
		assert.deepStrictEqual({
			resources: readAgentHostResources(localManager.rootState),
			buildInfo: readHostBuildInfo(localManager.rootState),
			snapshotState: localManager.getSnapshot(ROOT_STATE_URI)?.state,
		}, {
			resources: collectAgentHostResources(),
			buildInfo,
			snapshotState: localManager.rootState,
		});
	});

	test('advertises remote session origin support independently of resource metadata', () => {
		assert.strictEqual(supportsRemoteSessions(manager.rootState), true);
	});

	test('getSnapshot returns session snapshot after creation', () => {
		manager.createSession(makeSessionSummary());
		const snapshot = manager.getSnapshot(sessionUri);
		assert.ok(snapshot);
		assert.strictEqual(snapshot.resource.toString(), sessionUri.toString());
		assert.strictEqual((snapshot.state as SessionState).lifecycle, SessionLifecycle.Creating);
	});

	test('dispatchServerAction applies action and emits envelope', () => {
		manager.createSession(makeSessionSummary());

		const envelopes: ActionEnvelope[] = [];
		disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));

		manager.dispatchServerAction(sessionUri, {
			type: ActionType.SessionReady,
		});

		const state = manager.getSessionState(sessionUri);
		assert.ok(state);
		assert.strictEqual(state.lifecycle, SessionLifecycle.Ready);

		assert.strictEqual(envelopes.length, 1);
		assert.strictEqual(envelopes[0].action.type, ActionType.SessionReady);
		assert.strictEqual(envelopes[0].serverSeq, 1);
		assert.strictEqual(envelopes[0].origin, undefined);
	});

	test('does not mark a multi-chat session read while any chat is unread', () => {
		manager.createSession(makeSessionSummary());
		const peer = buildChatUri(sessionUri, 'peer');
		manager.addChat(sessionUri, peer, creationTimeChatStorageResource(sessionUri, peer, buildDefaultChatUri(sessionUri)));
		manager.dispatchServerAction(peer, { type: ActionType.ChatIsReadChanged, isRead: false });

		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionIsReadChanged, isRead: true });

		const state = manager.getSessionState(sessionUri)!;
		assert.deepStrictEqual({
			sessionIsRead: !!(state.status & SessionStatus.IsRead),
			defaultChatIsRead: !!(manager.getChatState(sessionChatUri)!.status & SessionStatus.IsRead),
			peerIsRead: !!(manager.getChatState(peer)!.status & SessionStatus.IsRead),
			catalog: state.chats.map(chat => ({
				resource: chat.resource,
				isRead: !!(chat.status & SessionStatus.IsRead),
			})),
		}, {
			sessionIsRead: false,
			defaultChatIsRead: false,
			peerIsRead: false,
			catalog: [
				{ resource: sessionChatUri, isRead: false },
				{ resource: peer, isRead: false },
			],
		});
	});

	test('marking a chat unread also marks its session unread', () => {
		manager.createSession(makeSessionSummary());
		const peer = buildChatUri(sessionUri, 'peer');
		manager.addChat(sessionUri, peer, creationTimeChatStorageResource(sessionUri, peer, buildDefaultChatUri(sessionUri)));
		manager.dispatchServerAction(sessionChatUri, { type: ActionType.ChatIsReadChanged, isRead: true });
		manager.dispatchServerAction(peer, { type: ActionType.ChatIsReadChanged, isRead: true });
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionIsReadChanged, isRead: true });

		manager.dispatchServerAction(peer, { type: ActionType.ChatIsReadChanged, isRead: false });

		assert.deepStrictEqual({
			sessionIsRead: isSessionStatusRead(manager.getSessionState(sessionUri)!.status),
			defaultChatIsRead: isSessionStatusRead(manager.getChatState(sessionChatUri)!.status),
			peerIsRead: isSessionStatusRead(manager.getChatState(peer)!.status),
		}, {
			sessionIsRead: false,
			defaultChatIsRead: true,
			peerIsRead: false,
		});
	});

	test('marking the sole unread chat read also marks its session read', () => {
		manager.createSession(makeSessionSummary());
		const actions: ActionEnvelope[] = [];
		disposables.add(manager.onDidEmitEnvelope(action => actions.push(action)));

		manager.dispatchServerAction(sessionChatUri, { type: ActionType.ChatIsReadChanged, isRead: true });

		assert.deepStrictEqual({
			sessionIsRead: isSessionStatusRead(manager.getSessionState(sessionUri)!.status),
			chatIsRead: isSessionStatusRead(manager.getChatState(sessionChatUri)!.status),
			actions: actions
				.filter(({ action }) => action.type === ActionType.ChatIsReadChanged || action.type === ActionType.SessionIsReadChanged)
				.map(({ channel, action }) => ({
					channel,
					type: action.type,
					isRead: action.type === ActionType.ChatIsReadChanged || action.type === ActionType.SessionIsReadChanged ? action.isRead : undefined,
				})),
		}, {
			sessionIsRead: true,
			chatIsRead: true,
			actions: [
				{ channel: sessionChatUri, type: ActionType.ChatIsReadChanged, isRead: true },
				{ channel: sessionUri, type: ActionType.SessionIsReadChanged, isRead: true },
			],
		});
	});

	test('a redundant read of a sole chat repairs a session left unread', () => {
		// Restored unread while its sole chat is read, as a session promoted from a chat was.
		manager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource, { defaultChatIsRead: true });
		const restored = {
			sessionIsRead: isSessionStatusRead(manager.getSessionState(sessionUri)!.status),
			chatIsRead: isSessionStatusRead(manager.getChatState(sessionChatUri)!.status),
		};
		const actions: ActionEnvelope[] = [];
		disposables.add(manager.onDidEmitEnvelope(action => actions.push(action)));

		manager.dispatchServerAction(sessionChatUri, { type: ActionType.ChatIsReadChanged, isRead: true });

		assert.deepStrictEqual({
			restored,
			sessionIsRead: isSessionStatusRead(manager.getSessionState(sessionUri)!.status),
			actions: actions
				.filter(({ action }) => action.type === ActionType.ChatIsReadChanged || action.type === ActionType.SessionIsReadChanged)
				.map(({ channel, action }) => ({
					channel,
					type: action.type,
					isRead: action.type === ActionType.ChatIsReadChanged || action.type === ActionType.SessionIsReadChanged ? action.isRead : undefined,
				})),
		}, {
			restored: { sessionIsRead: false, chatIsRead: true },
			sessionIsRead: true,
			actions: [
				{ channel: sessionChatUri, type: ActionType.ChatIsReadChanged, isRead: true },
				{ channel: sessionUri, type: ActionType.SessionIsReadChanged, isRead: true },
			],
		});
	});

	test('only the last unread aggregate chat promotes its session to read', () => {
		manager.createSession(makeSessionSummary());
		const peer = buildChatUri(sessionUri, 'peer');
		const hidden = buildChatUri(sessionUri, 'hidden');
		manager.addChat(sessionUri, peer, creationTimeChatStorageResource(sessionUri, peer, buildDefaultChatUri(sessionUri)));
		manager.addChat(sessionUri, hidden, creationTimeChatStorageResource(sessionUri, hidden, buildDefaultChatUri(sessionUri)), { interactivity: ChatInteractivity.Hidden });
		manager.dispatchServerAction(peer, { type: ActionType.ChatIsReadChanged, isRead: false });
		manager.dispatchServerAction(sessionChatUri, { type: ActionType.ChatIsReadChanged, isRead: true });
		manager.dispatchServerAction(hidden, { type: ActionType.ChatIsReadChanged, isRead: false });
		const actions: ActionEnvelope[] = [];
		disposables.add(manager.onDidEmitEnvelope(action => actions.push(action)));

		manager.dispatchServerAction(peer, { type: ActionType.ChatIsReadChanged, isRead: true });
		const afterLastUnreadChat = {
			session: isSessionStatusRead(manager.getSessionState(sessionUri)!.status),
			defaultChat: isSessionStatusRead(manager.getChatState(sessionChatUri)!.status),
			peer: isSessionStatusRead(manager.getChatState(peer)!.status),
			hidden: isSessionStatusRead(manager.getChatState(hidden)!.status),
		};
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionIsReadChanged, isRead: false });
		manager.dispatchServerAction(peer, { type: ActionType.ChatIsReadChanged, isRead: true });

		assert.deepStrictEqual({
			afterLastUnreadChat,
			afterRedundantRead: {
				session: isSessionStatusRead(manager.getSessionState(sessionUri)!.status),
				defaultChat: isSessionStatusRead(manager.getChatState(sessionChatUri)!.status),
				peer: isSessionStatusRead(manager.getChatState(peer)!.status),
				hidden: isSessionStatusRead(manager.getChatState(hidden)!.status),
			},
			actions: actions
				.filter(({ action }) => action.type === ActionType.ChatIsReadChanged || action.type === ActionType.SessionIsReadChanged)
				.map(({ channel, action }) => ({
					channel,
					type: action.type,
					isRead: action.type === ActionType.ChatIsReadChanged || action.type === ActionType.SessionIsReadChanged ? action.isRead : undefined,
				})),
		}, {
			afterLastUnreadChat: { session: true, defaultChat: true, peer: true, hidden: false },
			afterRedundantRead: { session: false, defaultChat: true, peer: true, hidden: false },
			actions: [
				{ channel: peer, type: ActionType.ChatIsReadChanged, isRead: true },
				{ channel: sessionUri, type: ActionType.SessionIsReadChanged, isRead: true },
				{ channel: sessionUri, type: ActionType.SessionIsReadChanged, isRead: false },
				{ channel: peer, type: ActionType.ChatIsReadChanged, isRead: true },
			],
		});
	});

	test('tool chats retain exact read state without affecting the session aggregate', () => {
		manager.createSession(makeSessionSummary());
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionIsReadChanged, isRead: true });
		const tool = buildChatUri(sessionUri, 'tool');
		manager.addChat(sessionUri, tool, creationTimeChatStorageResource(sessionUri, tool, buildDefaultChatUri(sessionUri)), {
			origin: { kind: ChatOriginKind.Tool, chat: sessionChatUri, toolCallId: 'tool-call' },
		});

		manager.dispatchServerAction(tool, { type: ActionType.ChatIsReadChanged, isRead: false });
		const afterToolUnread = {
			session: isSessionStatusRead(manager.getSessionState(sessionUri)!.status),
			defaultChat: isSessionStatusRead(manager.getChatState(sessionChatUri)!.status),
			tool: isSessionStatusRead(manager.getChatState(tool)!.status),
		};
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionIsReadChanged, isRead: false });
		const afterSessionUnread = {
			session: isSessionStatusRead(manager.getSessionState(sessionUri)!.status),
			defaultChat: isSessionStatusRead(manager.getChatState(sessionChatUri)!.status),
			tool: isSessionStatusRead(manager.getChatState(tool)!.status),
		};

		assert.deepStrictEqual({ afterToolUnread, afterSessionUnread }, {
			afterToolUnread: { session: true, defaultChat: true, tool: false },
			afterSessionUnread: { session: false, defaultChat: false, tool: false },
		});
	});

	test('hidden chats retain exact read state without affecting the session aggregate', () => {
		manager.createSession(makeSessionSummary());
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionIsReadChanged, isRead: true });
		const hidden = buildChatUri(sessionUri, 'hidden');
		manager.addChat(sessionUri, hidden, creationTimeChatStorageResource(sessionUri, hidden, buildDefaultChatUri(sessionUri)), { interactivity: ChatInteractivity.Hidden });

		manager.dispatchServerAction(hidden, { type: ActionType.ChatIsReadChanged, isRead: false });

		assert.deepStrictEqual({
			session: isSessionStatusRead(manager.getSessionState(sessionUri)!.status),
			defaultChat: isSessionStatusRead(manager.getChatState(sessionChatUri)!.status),
			hidden: isSessionStatusRead(manager.getChatState(hidden)!.status),
		}, {
			session: true,
			defaultChat: true,
			hidden: false,
		});
	});

	test('session read state synchronizes its sole default chat', () => {
		manager.createSession(makeSessionSummary());

		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionIsReadChanged, isRead: true });
		const afterRead = {
			session: isSessionStatusRead(manager.getSessionState(sessionUri)!.status),
			chat: isSessionStatusRead(manager.getChatState(sessionChatUri)!.status),
		};
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionIsReadChanged, isRead: false });

		assert.deepStrictEqual({
			afterRead,
			afterUnread: {
				session: isSessionStatusRead(manager.getSessionState(sessionUri)!.status),
				chat: isSessionStatusRead(manager.getChatState(sessionChatUri)!.status),
			},
		}, {
			afterRead: { session: true, chat: true },
			afterUnread: { session: false, chat: false },
		});
	});

	test('emits session title changes and suppresses no-op assignments', () => {
		manager.createSession(makeSessionSummary());

		const changes: Array<{ session: string; title: string }> = [];
		disposables.add(manager.onDidChangeSessionTitle(e => changes.push(e)));

		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Updated' });
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Updated' });

		assert.deepStrictEqual(changes, [{ session: sessionUri, title: 'Updated' }]);
	});

	test('serverSeq increments monotonically', () => {
		manager.createSession(makeSessionSummary());

		const envelopes: ActionEnvelope[] = [];
		disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));

		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Updated' });

		assert.strictEqual(envelopes.length, 2);
		assert.strictEqual(envelopes[0].serverSeq, 1);
		assert.strictEqual(envelopes[1].serverSeq, 2);
		assert.ok(envelopes[1].serverSeq > envelopes[0].serverSeq);
	});

	test('dispatchClientAction includes origin in envelope', () => {
		manager.createSession(makeSessionSummary());

		const envelopes: ActionEnvelope[] = [];
		disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));

		const origin = { clientId: 'renderer-1', clientSeq: 42 };
		manager.dispatchClientAction(sessionUri, { type: ActionType.SessionReady, },
			origin,
		);

		assert.strictEqual(envelopes.length, 1);
		assert.deepStrictEqual(envelopes[0].origin, origin);
	});

	test('root action that does not change state is not emitted', () => {
		const envelopes: ActionEnvelope[] = [];
		disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));

		// First dispatch: introduces a new value, should emit.
		manager.dispatchServerAction(ROOT_STATE_URI, {
			type: ActionType.RootConfigChanged,
			config: { 'my.setting': 'value-a' },
		});
		assert.strictEqual(envelopes.length, 1);
		assert.strictEqual(manager.serverSeq, 1);

		// Second dispatch with the same value: should be deduped and not emit.
		manager.dispatchServerAction(ROOT_STATE_URI, {
			type: ActionType.RootConfigChanged,
			config: { 'my.setting': 'value-a' },
		});
		assert.strictEqual(envelopes.length, 1);
		assert.strictEqual(manager.serverSeq, 1, 'serverSeq must not advance on a no-op');

		// Third dispatch with a deeply-equal but newly allocated object value:
		// should also be deduped.
		manager.dispatchServerAction(ROOT_STATE_URI, {
			type: ActionType.RootConfigChanged,
			config: { 'my.nested': { allow: ['x'], deny: [] } },
		});
		assert.strictEqual(envelopes.length, 2);
		assert.strictEqual(manager.serverSeq, 2);
		manager.dispatchServerAction(ROOT_STATE_URI, {
			type: ActionType.RootConfigChanged,
			config: { 'my.nested': { allow: ['x'], deny: [] } },
		});
		assert.strictEqual(envelopes.length, 2);
		assert.strictEqual(manager.serverSeq, 2, 'serverSeq must not advance on a no-op');

		// Real change still emits.
		manager.dispatchServerAction(ROOT_STATE_URI, {
			type: ActionType.RootConfigChanged,
			config: { 'my.setting': 'value-b' },
		});
		assert.strictEqual(envelopes.length, 3);
		assert.strictEqual(manager.serverSeq, 3);
	});

	test('root config replacement preserves provider-backed values', () => {
		const rootState = manager.rootState;
		assert.ok(rootState.config);
		rootState.config.values['codex.personality'] = 'friendly';
		rootState._meta = withAgentCustomizationSettings(rootState, [{
			provider: 'codex',
			title: 'Codex',
			description: 'Codex settings',
			settings: [{ key: 'codex.personality', group: 'Personalization' }],
		}]);

		const envelopes: ActionEnvelope[] = [];
		disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));
		manager.dispatchClientAction(ROOT_STATE_URI, {
			type: ActionType.RootConfigChanged,
			config: { someProviderSetting: 'openai' },
			replace: true,
		}, { clientId: 'renderer-1', clientSeq: 1 });

		assert.deepStrictEqual(manager.rootState.config?.values, {
			someProviderSetting: 'openai',
			'codex.personality': 'friendly',
		});
		assert.deepStrictEqual(envelopes[0].action, {
			type: ActionType.RootConfigChanged,
			config: {
				someProviderSetting: 'openai',
				'codex.personality': 'friendly',
			},
			replace: true,
		});
	});

	test('removeSession clears state without notification', () => {
		manager.createSession(makeSessionSummary());

		const notifications: INotification[] = [];
		disposables.add(manager.onDidEmitNotification(n => notifications.push(n)));

		manager.removeSession(sessionUri);

		assert.strictEqual(manager.getSessionState(sessionUri), undefined);
		assert.strictEqual(manager.getSnapshot(sessionUri), undefined);
		assert.strictEqual(notifications.length, 0);
	});

	test('deleteSession clears state and emits notification', () => {
		manager.createSession(makeSessionSummary());

		const notifications: INotification[] = [];
		disposables.add(manager.onDidEmitNotification(n => notifications.push(n)));

		manager.deleteSession(sessionUri);

		assert.strictEqual(manager.getSessionState(sessionUri), undefined);
		assert.strictEqual(manager.getSnapshot(sessionUri), undefined);
		assert.strictEqual(notifications.length, 1);
		assert.strictEqual(notifications[0].type, NotificationType.SessionRemoved);
	});

	test('onDidDeleteSession fires for every deleted session, but not for eviction or unpublishing', () => {
		const provisional = URI.from({ scheme: 'copilot', path: '/provisional-session' }).toString();
		const evicted = URI.from({ scheme: 'copilot', path: '/evicted-session' }).toString();
		const unpublished = URI.from({ scheme: 'copilot', path: '/unpublished-session' }).toString();
		manager.createSession(makeSessionSummary());
		manager.createSession(makeSessionSummary(provisional), { emitNotification: false });
		manager.createSession(makeSessionSummary(evicted));
		manager.createSession(makeSessionSummary(unpublished));
		const deleted: string[] = [];
		disposables.add(manager.onDidDeleteSession(session => deleted.push(session)));

		manager.removeSession(evicted);
		manager.setSessionSummaryPublished(unpublished, false);
		manager.deleteSession(sessionUri);
		manager.deleteSession(provisional);

		assert.deepStrictEqual(deleted, [sessionUri, provisional]);
	});

	for (const cleanup of ['delete', 'retract', 'unpublish', 'restore'] as const) {
		test(`eviction retains the physical default independently of routing until ${cleanup}`, () => {
			const physical = buildChatUri(sessionUri, 'advertised-default');
			const peer = buildDefaultChatUri(sessionUri);
			manager.createSession({ ...makeSessionSummary(), defaultChat: physical });
			manager.addChat(sessionUri, peer, creationTimeChatStorageResource(sessionUri, peer, physical));
			manager.dispatchServerAction(sessionUri, { type: ActionType.SessionDefaultChatChanged, defaultChat: peer });
			manager.removeSession(sessionUri);
			const evicted = {
				physical: manager.getDefaultChat(sessionUri),
				routing: manager.getSurfacedSessionSummary(sessionUri)?.defaultChat,
			};
			if (cleanup === 'delete') {
				manager.deleteSession(sessionUri);
			} else if (cleanup === 'retract') {
				manager.retractSurfacedSession(sessionUri);
			} else if (cleanup === 'unpublish') {
				manager.setSessionSummaryPublished(sessionUri, false);
			} else {
				manager.restoreSession({ ...makeSessionSummary(), defaultChat: peer }, [], creationTimeChatStorageResource);
			}
			assert.deepStrictEqual({ evicted, after: manager.getDefaultChat(sessionUri) }, {
				evicted: { physical, routing: peer }, after: cleanup === 'restore' ? peer : undefined,
			});
		});
	}

	suite('default chat role', () => {
		// The recorded default chat is not default-shaped, and a default-shaped peer is not the default chat.
		const recordedDefault = buildChatUri(sessionUri, 'peer-x');
		const shapedPeer = buildDefaultChatUri(sessionUri);

		function createMismatchedSession(): void {
			manager.createSession({ ...makeSessionSummary(), defaultChat: recordedDefault });
			manager.addChat(sessionUri, shapedPeer, creationTimeChatStorageResource(sessionUri, shapedPeer, manager.getDefaultChat(sessionUri)), { title: 'Peer' });
		}

		test('role decisions follow the recorded default chat, not the URI shape', () => {
			createMismatchedSession();
			manager.dispatchServerAction(recordedDefault, chatTurnStarted('default-turn', 'hi', new Date(0).toISOString()));
			const unregistered = buildDefaultChatUri(URI.from({ scheme: 'copilot', path: '/other' }).toString());

			const decisions = {
				recordedDefault: manager.getDefaultChat(sessionUri),
				isDefault: manager.isDefaultChat(sessionUri, recordedDefault),
				isShapedPeerDefault: manager.isDefaultChat(sessionUri, shapedPeer),
				defaultStorage: manager.getChatStorageResource(recordedDefault),
				shapedPeerStorage: manager.getChatStorageResource(shapedPeer),
				unregisteredShapedStorage: manager.resolveChatStorageResource(sessionUri, unregistered),
				activeTurn: manager.getActiveTurnId(sessionUri),
				defaultChatStateTurn: manager.getDefaultChatState(sessionUri)?.activeTurn?.id,
			};
			manager.removeChat(sessionUri, recordedDefault);
			manager.removeChat(sessionUri, shapedPeer);

			assert.deepStrictEqual({ ...decisions, chatsAfterRemoval: manager.getSessionState(sessionUri)?.chats.map(chat => chat.resource) }, {
				recordedDefault,
				isDefault: true,
				isShapedPeerDefault: false,
				defaultStorage: sessionUri,
				shapedPeerStorage: shapedPeer,
				unregisteredShapedStorage: unregistered,
				activeTurn: 'default-turn',
				defaultChatStateTurn: 'default-turn',
				chatsAfterRemoval: [recordedDefault],
			});
		});

		test('restore records the default chat its source records and stores only it under the session', () => {
			const storageRequests: { chat: string; defaultChat: string }[] = [];
			manager.restoreSession({
				...makeSessionSummary(),
				defaultChat: recordedDefault,
				chats: [
					{ resource: recordedDefault, title: '', origin: { kind: ChatOriginKind.User }, status: SessionStatus.Idle },
					{ resource: shapedPeer, title: 'Peer', origin: { kind: ChatOriginKind.User }, status: SessionStatus.Idle },
				],
			}, [], (session, chat, defaultChat) => {
				storageRequests.push({ chat, defaultChat });
				return creationTimeChatStorageResource(session, chat, defaultChat);
			});

			assert.deepStrictEqual({
				storageRequests,
				recordedDefault: manager.getDefaultChat(sessionUri),
				defaultStorage: manager.getChatStorageResource(recordedDefault),
				shapedPeerStorage: manager.getChatStorageResource(shapedPeer),
			}, {
				storageRequests: [{ chat: recordedDefault, defaultChat: recordedDefault }, { chat: shapedPeer, defaultChat: recordedDefault }],
				recordedDefault,
				defaultStorage: sessionUri,
				shapedPeerStorage: shapedPeer,
			});
		});

		test('an unknown session has no default chat', () => {
			assert.deepStrictEqual({
				recordedDefault: manager.getDefaultChat(sessionUri),
				isShapedDefault: manager.isDefaultChat(sessionUri, shapedPeer),
				defaultChatState: manager.getDefaultChatState(sessionUri),
			}, { recordedDefault: undefined, isShapedDefault: false, defaultChatState: undefined });
		});

		test('the legacy derivation is the default-shaped chat', () => {
			assert.strictEqual(deriveLegacyDefaultChat(sessionUri), shapedPeer);
		});
	});

	test('dedicated annotations snapshots cannot be mistaken for session state', () => {
		const session = 'ahp-session:/standard';
		const annotations = buildAnnotationsUri(session);
		manager.createSession(makeSessionSummary(session));
		const initial = manager.getSnapshot(annotations)?.state;
		const annotation = { id: 'review', origin: { session }, resource: 'file:///workspace/file.ts', resolved: false, entries: [{ id: 'entry', text: 'Review this' }] };
		manager.dispatchServerAction(session, { type: ActionType.AnnotationsRemoved, annotationId: 'missing' });
		manager.dispatchServerAction(annotations, { type: ActionType.AnnotationsSet, annotation });
		assert.deepStrictEqual({
			initial,
			summary: manager.getSessionSummary(session)?.annotations,
			annotations: manager.getSnapshot(annotations)?.state,
			session: (manager.getSnapshot(session)?.state as SessionState).lifecycle,
			misrouted: manager.getAnnotationsState(session),
		}, {
			initial: { annotations: [] },
			summary: { resource: annotations, annotationCount: 1, entryCount: 1 },
			annotations: { annotations: [annotation] },
			session: SessionLifecycle.Creating,
			misrouted: undefined,
		});
	});

	test('annotation mutations update the announced summary without restoring an evicted session', () => {
		const session = 'ahp-session:/evicted-annotations';
		const resource = buildAnnotationsUri(session);
		manager.createSession(makeSessionSummary(session));
		manager.removeSession(session);
		const notifications: INotification[] = [];
		disposables.add(manager.onDidEmitNotification(notification => notifications.push(notification)));
		const annotation = {
			id: 'review', origin: { session }, resource: 'file:///workspace/file.ts', resolved: false,
			entries: [{ id: 'comment', text: 'Review this' }, { id: 'reply', text: 'On it' }],
		};

		manager.dispatchServerAction(resource, { type: ActionType.AnnotationsSet, annotation });
		const added = manager.getSurfacedSessionSummary(session)?.annotations;
		manager.dispatchServerAction(resource, { type: ActionType.AnnotationsRemoved, annotationId: annotation.id });
		manager.flushPendingSessionSummaries();

		assert.deepStrictEqual({
			added,
			removed: manager.getSurfacedSessionSummary(session)?.annotations,
			session: manager.getSessionState(session),
			notifications,
		}, {
			added: { resource, annotationCount: 1, entryCount: 2 },
			removed: { resource, annotationCount: 0, entryCount: 0 },
			session: undefined,
			notifications: [1, 0].map(annotationCount => ({
				type: NotificationType.SessionSummaryChanged, channel: ROOT_STATE_URI, session,
				changes: { annotations: { resource, annotationCount, entryCount: annotationCount * 2 } },
			})),
		});
	});

	for (const owner of [sessionUri, 'ahp-session:/annotations-cleanup']) {
		test(`deleteSession clears parent and subagent annotations (${owner})`, () => {
			const subagent = buildSubagentSessionUri(owner, 'tool-call');
			const parentAnnotations = buildAnnotationsUri(owner);
			const subagentAnnotations = buildAnnotationsUri(subagent);
			manager.createSession(makeSessionSummary(owner));
			manager.restoreAnnotations(owner, { annotations: [] });
			manager.restoreAnnotations(subagent, { annotations: [] });

			manager.deleteSession(owner);

			assert.deepStrictEqual({
				parent: manager.getAnnotationsState(parentAnnotations),
				subagent: manager.getAnnotationsState(subagentAnnotations),
			}, {
				parent: undefined,
				subagent: undefined,
			});
		});
	}

	test('dedicated annotations isolate retained providers and do not expose old aliases', () => {
		const first = 'copilotcli:/shared';
		const second = 'claude:/shared';
		const firstChannel = buildAnnotationsUri(first);
		const secondChannel = buildAnnotationsUri(second);
		const previousChannel = `${first}/annotations`;
		manager.createSession(makeSessionSummary(first));
		manager.createSession({ ...makeSessionSummary(second), provider: 'claude' });
		const annotation = { id: 'review', origin: { session: first }, resource: 'file:///workspace/file.ts', resolved: false, entries: [{ id: 'entry', text: 'Review this' }] };
		manager.dispatchServerAction(previousChannel, { type: ActionType.AnnotationsSet, annotation });
		const oldAlias = { snapshot: manager.getSnapshot(previousChannel), mutation: manager.getAnnotationsState(firstChannel) };
		manager.dispatchServerAction(firstChannel, { type: ActionType.AnnotationsSet, annotation });
		manager.restoreAnnotations(second, { annotations: [] });
		const before = {
			advertised: manager.getSessionSummary(first)?.annotations,
			canonical: manager.getSnapshot(firstChannel)?.state,
			oldAlias,
		};
		manager.deleteSession(first);
		assert.deepStrictEqual({
			before,
			deleted: manager.getAnnotationsState(firstChannel),
			deletedAlias: manager.getAnnotationsState(previousChannel),
			otherProvider: manager.getAnnotationsState(secondChannel),
		}, {
			before: {
				advertised: { resource: firstChannel, annotationCount: 1, entryCount: 1 },
				canonical: { annotations: [annotation] },
				oldAlias: { snapshot: undefined, mutation: undefined },
			},
			deleted: undefined,
			deletedAlias: undefined,
			otherProvider: { annotations: [] },
		});
	});

	test('createSession emits sessionAdded only for non-ephemeral sessions', () => {
		const notifications: INotification[] = [];
		disposables.add(manager.onDidEmitNotification(n => notifications.push(n)));

		manager.createSession(makeSessionSummary());
		manager.createSession({
			...makeSessionSummary(URI.from({ scheme: 'copilot', path: '/ephemeral-session' }).toString()),
			_meta: withEphemeralSessionMeta(undefined, true),
		});

		assert.deepStrictEqual(notifications.map(notification => notification.type), [NotificationType.SessionAdded]);
	});

	test('default chat inherits the session working directory resolved at materialization', () => {
		// A deferred (provisional) session is created with a pre-materialization
		// working directory; materialization later resolves it to a different
		// one (e.g. a git worktree) via markSessionPersisted. The default chat
		// has no per-chat working-directory override, so getSessionState must
		// project the RESOLVED session working directory, never the stale
		// create-time value that was seeded onto the default chat.
		const workingDirectoryChanges: string[] = [];
		disposables.add(manager.onDidChangeSessionWorkingDirectories(({ session }) => workingDirectoryChanges.push(session)));
		manager.createSession({ ...makeSessionSummary(), workingDirectories: ['file:///provisional'] }, { emitNotification: false });
		manager.markSessionPersisted(sessionUri, { ...makeSessionSummary(), workingDirectories: ['file:///resolved-worktree'] });

		assert.deepStrictEqual({
			session: manager.getSessionState(sessionUri)?.workingDirectories?.[0],
			defaultChat: manager.getSessionState(sessionChatUri)?.workingDirectories?.[0],
			workingDirectoryChanges,
		}, {
			session: 'file:///resolved-worktree',
			defaultChat: 'file:///resolved-worktree',
			workingDirectoryChanges: [sessionUri.toString()],
		});
	});

	test('listed provisional session still applies the materialization upsert', () => {
		const provisional = { ...makeSessionSummary(), workingDirectories: ['file:///provisional'] };
		manager.createSession(provisional, { emitNotification: false });
		manager.dispatchServerAction(sessionChatUri, chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z'));
		manager.prepareSessionSummariesForListing([manager.getSessionSummary(sessionUri)!]);
		const notifications: INotification[] = [];
		disposables.add(manager.onDidEmitNotification(notification => notifications.push(notification)));

		const persisted = {
			...makeSessionSummary(),
			project: { uri: 'file:///resolved-worktree', displayName: 'Resolved Worktree' },
			workingDirectories: ['file:///resolved-worktree'],
		};
		manager.markSessionPersisted(sessionUri, persisted);

		const added = notifications.find(notification => notification.type === NotificationType.SessionAdded);
		assert.deepStrictEqual({
			status: manager.getSessionState(sessionUri)?.status,
			project: manager.getSessionState(sessionUri)?.project,
			workingDirectories: manager.getSessionState(sessionUri)?.workingDirectories,
			addedStatus: added?.type === NotificationType.SessionAdded ? added.summary.status : undefined,
			addedProject: added?.type === NotificationType.SessionAdded ? added.summary.project : undefined,
			addedWorkingDirectories: added?.type === NotificationType.SessionAdded ? added.summary.workingDirectories : undefined,
		}, {
			status: SessionStatus.InProgress,
			project: persisted.project,
			workingDirectories: persisted.workingDirectories,
			addedStatus: SessionStatus.InProgress,
			addedProject: persisted.project,
			addedWorkingDirectories: persisted.workingDirectories,
		});
	});

	test('project changes keep catalogue and session snapshots consistent', () => {
		manager.createSession(makeSessionSummary());
		const previous = manager.getSessionState(sessionUri);
		const project = { uri: 'file:///new-project', displayName: 'New Project' };
		manager.setSessionProject(sessionUri, project);
		const snapshot = manager.getSnapshot(sessionUri)?.state as SessionState;
		assert.deepStrictEqual({
			previous: previous?.project,
			state: manager.getSessionState(sessionUri)?.project,
			snapshot: snapshot.project,
			summary: manager.getSessionSummary(sessionUri)?.project,
		}, {
			previous: makeSessionSummary().project,
			state: project,
			snapshot: project,
			summary: project,
		});
	});

	test('getActiveTurnId returns active turn id after turnStarted', () => {
		manager.createSession(makeSessionSummary());
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });

		assert.strictEqual(manager.getActiveTurnId(sessionUri), undefined);

		manager.dispatchServerAction(sessionChatUri, chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z'));

		assert.strictEqual(manager.getActiveTurnId(sessionUri), 'turn-1');
	});

	test('root state starts with activeSessions: 0', () => {
		const snapshot = manager.getSnapshot(ROOT_STATE_URI);
		assert.ok(snapshot);
		const root = snapshot.state as { agents: unknown[]; activeSessions: number };
		assert.deepStrictEqual(root.agents, []);
		assert.strictEqual(root.activeSessions, 0);
	});

	test('turnStarted dispatches root/activeSessionsChanged with correct count', () => {
		manager.createSession(makeSessionSummary());
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });

		const envelopes: ActionEnvelope[] = [];
		disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));

		manager.dispatchServerAction(sessionChatUri, chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z'));

		const activeChanged = envelopes.filter(e => e.action.type === ActionType.RootActiveSessionsChanged);
		assert.strictEqual(activeChanged.length, 1);
		assert.strictEqual((activeChanged[0].action as { activeSessions: number }).activeSessions, 1);
		assert.strictEqual(manager.rootState.activeSessions, 1);
	});

	test('turnComplete dispatches root/activeSessionsChanged back to 0', () => {
		manager.createSession(makeSessionSummary());
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
		manager.dispatchServerAction(sessionChatUri, chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z'));

		const envelopes: ActionEnvelope[] = [];
		disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));

		manager.dispatchServerAction(sessionChatUri, chatTurnComplete('turn-1', 1000));

		const activeChanged = envelopes.filter(e => e.action.type === ActionType.RootActiveSessionsChanged);
		assert.strictEqual(activeChanged.length, 1);
		assert.strictEqual((activeChanged[0].action as { activeSessions: number }).activeSessions, 0);
		assert.strictEqual(manager.rootState.activeSessions, 0);
	});

	test('activeSessions reflects concurrent turn count across sessions', () => {
		const session2Uri = URI.from({ scheme: 'copilot', path: '/test-session-2' }).toString();
		manager.createSession(makeSessionSummary(sessionUri));
		manager.createSession(makeSessionSummary(session2Uri));
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
		manager.dispatchServerAction(session2Uri, { type: ActionType.SessionReady, });

		manager.dispatchServerAction(sessionChatUri, chatTurnStarted('turn-1', 'a', '2025-01-01T00:00:00.000Z'));
		manager.dispatchServerAction(buildDefaultChatUri(session2Uri), chatTurnStarted('turn-2', 'b', '2025-01-01T00:00:00.000Z'));
		assert.strictEqual(manager.rootState.activeSessions, 2);

		manager.dispatchServerAction(sessionChatUri, chatTurnComplete('turn-1', 1000));
		assert.strictEqual(manager.rootState.activeSessions, 1);

		manager.dispatchServerAction(buildDefaultChatUri(session2Uri), chatTurnComplete('turn-2', 1000));
		assert.strictEqual(manager.rootState.activeSessions, 0);
	});

	test('removeSession decrements active sessions when an active turn is stranded', () => {
		manager.createSession(makeSessionSummary());
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
		manager.dispatchServerAction(sessionChatUri, chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z'));
		assert.strictEqual(manager.rootState.activeSessions, 1);

		const envelopes: ActionEnvelope[] = [];
		disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));

		// Evict the session while a turn is still active. The active-sessions
		// count must drop to zero so that the server lifetime tracker (driving
		// `--enable-remote-auto-shutdown`) releases its hold.
		manager.removeSession(sessionUri);

		assert.strictEqual(manager.rootState.activeSessions, 0);
		const activeChanged = envelopes.filter(e => e.action.type === ActionType.RootActiveSessionsChanged);
		assert.strictEqual(activeChanged.length, 1);
		assert.strictEqual((activeChanged[0].action as { activeSessions: number }).activeSessions, 0);
	});

	test('removeSession does not dispatch active-sessions change when no turn is active', () => {
		manager.createSession(makeSessionSummary());
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });

		const envelopes: ActionEnvelope[] = [];
		disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));

		manager.removeSession(sessionUri);

		const activeChanged = envelopes.filter(e => e.action.type === ActionType.RootActiveSessionsChanged);
		assert.strictEqual(activeChanged.length, 0);
	});

	test('stale ChatTurnComplete (wrong turnId) does not decrement active sessions', () => {
		// The reducer's `endTurn` no-ops when the action's turnId doesn't match
		// `state.activeTurn.id`. The active-session count must follow suit so
		// the lifetime tracker doesn't release its hold while a turn is still
		// genuinely running.
		manager.createSession(makeSessionSummary());
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
		manager.dispatchServerAction(sessionChatUri, chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z'));
		assert.strictEqual(manager.rootState.activeSessions, 1);

		manager.dispatchServerAction(sessionChatUri, chatTurnComplete('stale-turn', 1000));

		assert.strictEqual(manager.rootState.activeSessions, 1);
		assert.strictEqual(manager.hasActiveSessions, true);
	});

	test('concurrent ChatTurnStarted on same session keeps active count at one', () => {
		// The reducer unconditionally overwrites `activeTurn`, so two starts
		// without an intervening complete still represent a single active turn
		// from state's point of view. The count must mirror that.
		manager.createSession(makeSessionSummary());
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
		manager.dispatchServerAction(sessionChatUri, chatTurnStarted('turn-1', 'a', '2025-01-01T00:00:00.000Z'));
		manager.dispatchServerAction(sessionChatUri, chatTurnStarted('turn-2', 'b', '2025-01-01T00:00:00.000Z'));

		assert.strictEqual(manager.rootState.activeSessions, 1);

		manager.dispatchServerAction(sessionChatUri, chatTurnComplete('turn-2', 1000));

		assert.strictEqual(manager.rootState.activeSessions, 0);
		assert.strictEqual(manager.hasActiveSessions, false);
	});

	test('active turn event follows reducer-derived active state transitions', () => {
		manager.createSession(makeSessionSummary());
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
		const events: Array<{ session: string; active: boolean }> = [];
		disposables.add(manager.onDidChangeSessionActiveTurn(e => events.push(e)));

		manager.dispatchServerAction(sessionChatUri, chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z'));
		manager.dispatchServerAction(sessionChatUri, chatTurnComplete('stale-turn', 1000));
		manager.dispatchServerAction(sessionChatUri, {
			type: ActionType.ChatError,
			turnId: 'turn-1',
			duration: 1000,
			part: createErrorResponsePart({ errorType: 'failed', message: 'boom' }),
		});

		assert.deepStrictEqual(events, [
			{ session: sessionUri, active: true },
			{ session: sessionUri, active: false },
		]);
	});

	test('active turn event covers cancellation and removal while active', () => {
		const session2Uri = URI.from({ scheme: 'copilot', path: '/test-session-2' }).toString();
		manager.createSession(makeSessionSummary(sessionUri));
		manager.createSession(makeSessionSummary(session2Uri));
		manager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });
		manager.dispatchServerAction(session2Uri, { type: ActionType.SessionReady, });
		const events: Array<{ session: string; active: boolean }> = [];
		disposables.add(manager.onDidChangeSessionActiveTurn(e => events.push(e)));

		manager.dispatchServerAction(sessionChatUri, chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z'));
		manager.dispatchServerAction(sessionChatUri, {
			type: ActionType.ChatTurnCancelled,
			turnId: 'turn-1',
			duration: 1000,
		});
		manager.dispatchServerAction(buildDefaultChatUri(session2Uri), chatTurnStarted('turn-2', 'hi', '2025-01-01T00:00:00.000Z'));
		manager.removeSession(session2Uri);

		assert.deepStrictEqual(events, [
			{ session: sessionUri, active: true },
			{ session: sessionUri, active: false },
			{ session: session2Uri, active: true },
			{ session: session2Uri, active: false },
		]);
	});

	test('restoreSession creates session in Ready state with pre-populated turns', () => {
		const turns = [
			{
				id: 'turn-1',
				message: { text: 'hello', origin: { kind: MessageKind.User } },
				responseParts: [{ kind: ResponsePartKind.Markdown, id: 'p1', content: 'world' } satisfies MarkdownResponsePart],
				usage: undefined,
				state: TurnState.Complete,
			},
		];

		const state = manager.restoreSession(makeSessionSummary(), turns, creationTimeChatStorageResource);
		assert.strictEqual(state.lifecycle, SessionLifecycle.Ready);
		const chatState = manager.getDefaultChatState(sessionUri);
		assert.strictEqual(chatState?.turns.length, 1);
		assert.strictEqual(chatState?.turns[0].message.text, 'hello');
		assert.strictEqual((chatState?.turns[0].responseParts[0] as MarkdownResponsePart).content, 'world');
	});

	test('restoreSession marks an inconsistent multi-chat aggregate unread', () => {
		const peer = buildChatUri(sessionUri, 'peer');
		const state = manager.restoreSession({
			...makeSessionSummary(),
			status: SessionStatus.Idle | SessionStatus.IsRead,
			chats: [{ resource: peer, title: 'Peer', status: SessionStatus.Idle | SessionStatus.IsRead }],
		}, [], creationTimeChatStorageResource, { defaultChatIsRead: false });

		assert.deepStrictEqual({
			sessionIsRead: isSessionStatusRead(state.status),
			defaultChatIsRead: isSessionStatusRead(manager.getChatState(sessionChatUri)!.status),
			peerIsRead: isSessionStatusRead(state.chats.find(chat => chat.resource === peer)!.status),
		}, {
			sessionIsRead: false,
			defaultChatIsRead: false,
			peerIsRead: true,
		});
	});

	test('restoreSession excludes hidden unread chats from the session aggregate', () => {
		const hidden = buildChatUri(sessionUri, 'hidden');
		const state = manager.restoreSession({
			...makeSessionSummary(),
			status: SessionStatus.Idle | SessionStatus.IsRead,
			chats: [{ resource: hidden, title: 'Hidden', interactivity: ChatInteractivity.Hidden, status: SessionStatus.Idle }],
		}, [], creationTimeChatStorageResource, { defaultChatIsRead: true });

		assert.deepStrictEqual({
			sessionIsRead: isSessionStatusRead(state.status),
			defaultChatIsRead: isSessionStatusRead(manager.getChatState(sessionChatUri)!.status),
			hiddenIsRead: isSessionStatusRead(state.chats.find(chat => chat.resource === hidden)!.status),
		}, {
			sessionIsRead: true,
			defaultChatIsRead: true,
			hiddenIsRead: false,
		});
	});

	test('restoreSession returns existing state for duplicate session', () => {
		const existing = manager.createSession(makeSessionSummary());

		const state = manager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);
		assert.strictEqual(state, existing);
	});

	test('restoreSession does not emit sessionAdded notification', () => {
		const notifications: INotification[] = [];
		disposables.add(manager.onDidEmitNotification(n => notifications.push(n)));

		manager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);

		assert.strictEqual(notifications.length, 0, 'should not emit notification for restored sessions');
	});

	test('restored unpublished sessions retain summary changes without notifying root clients', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			manager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);
			const notifications: INotification[] = [];
			disposables.add(manager.onDidEmitNotification(notification => notifications.push(notification)));

			manager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Hidden Title' });
			await new Promise(resolve => setTimeout(resolve, 150));
			const hiddenChanges = notifications.filter(notification => notification.type === NotificationType.SessionSummaryChanged);
			const retainedTitle = manager.getSessionSummary(sessionUri)?.title;

			manager.setSessionSummaryPublished(sessionUri, true);
			const added = notifications.find(notification => notification.type === NotificationType.SessionAdded);
			manager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Visible Title' });
			await new Promise(resolve => setTimeout(resolve, 150));
			const visibleChanges = notifications.filter(notification => notification.type === NotificationType.SessionSummaryChanged) as SessionSummaryChangedParams[];

			assert.deepStrictEqual({
				hiddenChangeCount: hiddenChanges.length,
				retainedTitle,
				addedTitle: added?.type === NotificationType.SessionAdded ? added.summary.title : undefined,
				visibleChanges: visibleChanges.map(change => change.changes.title),
			}, {
				hiddenChangeCount: 0,
				retainedTitle: 'Hidden Title',
				addedTitle: 'Hidden Title',
				visibleChanges: ['Visible Title'],
			});
		});
	});

	test('restoreSession emits sessionSummaryChanged clearing the adoptable marker for a previously surfaced session', () => {
		// A surfaced adoptable-legacy session is announced with the marker; adopting
		// it via restoreSession must notify clients the marker was cleared so they
		// update the entry in place instead of dropping the just-opened session.
		manager.announceSurfacedSession({ ...makeSessionSummary(), _meta: withSessionEhcliAdoptable(undefined) });

		const notifications: INotification[] = [];
		disposables.add(manager.onDidEmitNotification(n => notifications.push(n)));

		manager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);

		const changed = notifications.filter(n => n.type === NotificationType.SessionSummaryChanged) as SessionSummaryChangedParams[];
		assert.strictEqual(changed.length, 1);
		assert.strictEqual(changed[0].session, sessionUri);
		assert.strictEqual(Object.prototype.hasOwnProperty.call(changed[0].changes, '_meta'), true);
		assert.strictEqual(readSessionEhcliAdoptable(changed[0].changes._meta), false);
	});

	test('keeps automation origin across surfaced refresh and restore without re-announcing it', () => {
		const origin = { kind: SessionOriginKind.Automation, automation: 'ahp-automation:/a', run: 'ahp-automation-run:/r' } as const;
		manager.announceSurfacedSession({ ...makeSessionSummary(), origin });
		const notifications: INotification[] = [];
		disposables.add(manager.onDidEmitNotification(notification => notifications.push(notification)));
		manager.updateSurfacedSessionMetadata(sessionUri, { title: 'Renamed', modifiedAt: new Date(0).toISOString(), project: undefined, workingDirectories: undefined, _meta: undefined });
		const surfaced = manager.getSurfacedSessionSummary(sessionUri)?.origin;
		manager.restoreSession({ ...makeSessionSummary(), origin }, [], creationTimeChatStorageResource);
		const changed = notifications.filter(notification => notification.type === NotificationType.SessionSummaryChanged);
		assert.deepStrictEqual({
			surfaced, live: manager.getSessionSummary(sessionUri)?.origin,
			originNotified: changed.some(notification => Object.prototype.hasOwnProperty.call(notification.changes, 'origin')),
		}, { surfaced: origin, live: origin, originNotified: false });
	});

	test('publishing a restored session announces it to clients that never saw it', () => {
		// A legacy chat adopted after startup was never surfaced by discovery, so
		// restore records it silently and clients have no entry. Publishing is what
		// makes an adopted session appear instead of existing only on the host.
		manager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);
		const notifications: INotification[] = [];
		disposables.add(manager.onDidEmitNotification(n => notifications.push(n)));

		manager.setSessionSummaryPublished(sessionUri, true);

		assert.deepStrictEqual(
			notifications.filter(n => n.type === NotificationType.SessionAdded).map(n => (n as { summary: { resource: string } }).summary.resource),
			[sessionUri],
		);
	});

	suite('unused-draft tracking', () => {

		test('reports draft status by origin, addressable by session or chat URI', () => {
			const restoredUri = URI.from({ scheme: 'copilot', path: '/restored-session' }).toString();
			manager.createSession(makeSessionSummary());
			manager.restoreSession(makeSessionSummary(restoredUri), [], creationTimeChatStorageResource);

			assert.deepStrictEqual({
				created: manager.isUnusedDraft(sessionUri),
				createdViaChatUri: manager.isUnusedDraft(sessionChatUri),
				restored: manager.isUnusedDraft(restoredUri),
				restoredViaChatUri: manager.isUnusedDraft(buildDefaultChatUri(restoredUri)),
				unknown: manager.isUnusedDraft(URI.from({ scheme: 'copilot', path: '/nope' }).toString()),
			}, {
				created: true,
				createdViaChatUri: true,
				restored: false,
				restoredViaChatUri: false,
				unknown: undefined,
			});
		});

		test('a restored session that was first created is no longer a draft', () => {
			// `restoreSession` short-circuits when the session is already in state.
			manager.createSession(makeSessionSummary());
			manager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);

			assert.strictEqual(manager.isUnusedDraft(sessionUri), true);
		});

		test('draft status is retired by a turn and does not come back on truncate', () => {
			manager.createSession(makeSessionSummary());
			const observed: (boolean | undefined)[] = [manager.isUnusedDraft(sessionUri)];

			manager.dispatchServerAction(sessionChatUri, chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z'));
			observed.push(manager.isUnusedDraft(sessionUri));

			manager.dispatchServerAction(sessionChatUri, chatTurnComplete('turn-1', 1));
			observed.push(manager.isUnusedDraft(sessionUri));

			// Truncate-to-zero empties the chat but must not resurrect the draft.
			manager.dispatchServerAction(sessionChatUri, { type: ActionType.ChatTruncated });
			observed.push(manager.isUnusedDraft(sessionUri));

			assert.deepStrictEqual({
				observed,
				turnsAfterTruncate: manager.getDefaultChatState(sessionUri)?.turns.length,
			}, {
				observed: [true, false, false, false],
				turnsAfterTruncate: 0,
			});
		});

		test('seeding turns for a fork retires draft status', () => {
			manager.createSession(makeSessionSummary());
			manager.seedDefaultChatTurns(sessionUri, [{
				id: 'turn-1',
				message: { text: 'hello', origin: { kind: MessageKind.User } },
				responseParts: [],
				usage: undefined,
				state: TurnState.Complete,
			}]);

			assert.strictEqual(manager.isUnusedDraft(sessionUri), false);
		});
	});

	test('emits sessionSummaryChanged when summary changes', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			manager.createSession(makeSessionSummary());
			manager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });

			const notifications: INotification[] = [];
			disposables.add(manager.onDidEmitNotification(n => notifications.push(n)));

			manager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'New Title' });

			// Should not fire synchronously (debounced)
			assert.strictEqual(notifications.filter(n => n.type === NotificationType.SessionSummaryChanged).length, 0);

			// Advance past debounce
			await new Promise(r => setTimeout(r, 150));

			const changed = notifications.filter(n => n.type === NotificationType.SessionSummaryChanged);
			assert.strictEqual(changed.length, 1);
			const notification = changed[0] as SessionSummaryChangedParams;
			assert.strictEqual(notification.session, sessionUri);
			assert.strictEqual(notification.changes.title, 'New Title');
			assert.strictEqual(notification.changes.status, undefined, 'unchanged fields should be omitted');
		});
	});

	test('emits sessionSummaryChanged when compact chat status changes', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			const chat = buildChatUri(sessionUri, 'compact-status');
			manager.createSession(makeSessionSummary());
			manager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady });
			manager.addChat(sessionUri, chat, creationTimeChatStorageResource(sessionUri, chat, buildDefaultChatUri(sessionUri)), { title: 'Peer' });
			await new Promise(r => setTimeout(r, 150));

			const notifications: INotification[] = [];
			disposables.add(manager.onDidEmitNotification(notification => notifications.push(notification)));
			manager.dispatchServerAction(chat, { type: ActionType.ChatIsArchivedChanged, isArchived: true });
			await new Promise(r => setTimeout(r, 150));

			const changes = notifications
				.filter(notification => notification.type === NotificationType.SessionSummaryChanged)
				.map(notification => notification.changes);
			assert.deepStrictEqual(changes, [{
				chats: [
					{
						resource: buildDefaultChatUri(sessionUri),
						title: 'Test',
						origin: { kind: MessageKind.User },
						status: SessionStatus.Idle,
					},
					{
						resource: chat,
						title: 'Peer',
						origin: { kind: MessageKind.User },
						status: SessionStatus.Idle | SessionStatus.IsRead | SessionStatus.IsArchived,
						archived: true,
					},
				],
			}]);
		});
	});

	test('coalesces multiple summary changes into one notification', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			manager.createSession(makeSessionSummary());
			manager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });

			const notifications: INotification[] = [];
			disposables.add(manager.onDidEmitNotification(n => notifications.push(n)));

			manager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'First' });
			manager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Second' });

			await new Promise(r => setTimeout(r, 150));

			const changed = notifications.filter(n => n.type === NotificationType.SessionSummaryChanged);
			assert.strictEqual(changed.length, 1, 'should coalesce into one notification');
			assert.strictEqual((changed[0] as SessionSummaryChangedParams).changes.title, 'Second');
		});
	});

	test('does not emit sessionSummaryChanged when summary is unchanged', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			manager.createSession(makeSessionSummary());
			manager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });

			const notifications: INotification[] = [];
			disposables.add(manager.onDidEmitNotification(n => notifications.push(n)));

			// SessionReady changes lifecycle, not summary — so no summary notification
			await new Promise(r => setTimeout(r, 150));

			const changed = notifications.filter(n => n.type === NotificationType.SessionSummaryChanged);
			assert.strictEqual(changed.length, 0);
		});
	});

	test('does not emit sessionSummaryChanged for deleted session', () => {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			manager.createSession(makeSessionSummary());
			manager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });

			const notifications: INotification[] = [];
			disposables.add(manager.onDidEmitNotification(n => notifications.push(n)));

			manager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'New Title' });
			manager.deleteSession(sessionUri);

			await new Promise(r => setTimeout(r, 150));

			const changed = notifications.filter(n => n.type === NotificationType.SessionSummaryChanged);
			assert.strictEqual(changed.length, 0, 'should not emit for deleted sessions');
		});
	});

	test('removeSession flushes pending status=Idle notification before eviction', () => {
		// Regression: when residency eviction calls removeSession within the
		// 100 ms scheduler window after a turn completes, the client must still
		// receive a SessionSummaryChanged with status=Idle so the spinner clears.
		//
		// The key precondition is that _lastNotifiedSummaries already has
		// status=InProgress (the scheduler must have fired after TurnStarted so
		// the client knows the session is busy). Then TurnComplete flips the
		// summary back to Idle and schedules another flush. If removeSession
		// races with that 100 ms window the flush must happen synchronously.
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			manager.createSession(makeSessionSummary());
			manager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady, });

			// Start a turn → status becomes InProgress.
			manager.dispatchServerAction(sessionChatUri, chatTurnStarted('turn-1', 'hello', '2025-01-01T00:00:00.000Z'));

			// Let the scheduler fire so _lastNotifiedSummaries now has status=InProgress.
			await new Promise(r => setTimeout(r, 150));

			const notifications: INotification[] = [];
			disposables.add(manager.onDidEmitNotification(n => notifications.push(n)));

			// Turn completes — status flips back to Idle. This schedules a summary
			// flush 100 ms later but we will call removeSession before it fires.
			manager.dispatchServerAction(sessionChatUri, chatTurnComplete('turn-1', 1000));

			// Simulate eviction within the 100 ms debounce window.
			manager.removeSession(sessionUri);

			const changed = notifications.filter(n => n.type === NotificationType.SessionSummaryChanged) as SessionSummaryChangedParams[];
			assert.strictEqual(changed.length, 1, 'should emit SessionSummaryChanged synchronously in removeSession');
			assert.strictEqual(changed[0].changes.status, SessionStatus.Idle, 'status should be Idle so the spinner clears');
		});
	});
	test('disposeChangeset emits ChangesetCleared and removes the state', () => {
		manager.createSession(makeSessionSummary());
		const changeset = manager.registerChangeset(buildSessionChangesetUri(sessionUri));

		const envelopes: ActionEnvelope[] = [];
		disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));

		manager.disposeChangeset(changeset);

		const cleared = envelopes.filter(e => e.action.type === ActionType.ChangesetCleared);
		assert.strictEqual(cleared.length, 1, 'expected exactly one cleared envelope');
		assert.strictEqual(cleared[0].channel, changeset);
		assert.strictEqual(manager.getChangesetState(changeset), undefined, 'state should be deleted');
	});

	test('setChangesets publishes chat-owned catalogues on the chat channel', () => {
		manager.createSession(makeSessionSummary());
		const changesets = [{
			label: 'Chat Changes',
			changeKind: 'session',
			uriTemplate: buildSessionChangesetUri(sessionChatUri),
		}];
		const envelopes: ActionEnvelope[] = [];
		disposables.add(manager.onDidEmitEnvelope(envelope => envelopes.push(envelope)));

		manager.setChangesets(sessionChatUri, changesets);

		assert.deepStrictEqual({
			changesets: manager.getChatState(sessionChatUri)?.changesets,
			envelopes: envelopes.map(envelope => ({ channel: envelope.channel, type: envelope.action.type })),
		}, {
			changesets,
			envelopes: [{ channel: sessionChatUri, type: ActionType.ChatChangesetsChanged }],
		});
	});

	test('tracks completed empty changesets across errors without treating placeholders as cached', () => {
		manager.createSession(makeSessionSummary());
		const changeset = manager.registerChangeset(buildSessionChangesetUri(sessionUri));
		const completed: boolean[] = [manager.hasCompletedChangesetResult(changeset)];
		manager.dispatchServerAction(changeset, {
			type: ActionType.ChangesetStatusChanged,
			status: ChangesetStatus.Error,
			error: { errorType: 'computeFailed', message: 'Initial compute failed' },
		});
		completed.push(manager.hasCompletedChangesetResult(changeset));
		manager.dispatchServerAction(changeset, { type: ActionType.ChangesetStatusChanged, status: ChangesetStatus.Computing });
		manager.dispatchServerAction(changeset, { type: ActionType.ChangesetStatusChanged, status: ChangesetStatus.Ready });
		completed.push(manager.hasCompletedChangesetResult(changeset));
		manager.dispatchServerAction(changeset, {
			type: ActionType.ChangesetStatusChanged,
			status: ChangesetStatus.Error,
			error: { errorType: 'computeFailed', message: 'Refresh failed' },
		});
		completed.push(manager.hasCompletedChangesetResult(changeset));
		manager.disposeChangeset(changeset);
		completed.push(manager.hasCompletedChangesetResult(changeset));
		manager.registerChangeset(changeset);
		completed.push(manager.hasCompletedChangesetResult(changeset));

		assert.deepStrictEqual(completed, [false, false, true, true, false, false]);
	});

	test('evicting a completed changeset also evicts its completion marker', () => {
		const limited = disposables.add(new AgentHostStateManager(new NullLogService(), { changesetStateRetention: { softLimit: 1 } }));
		const first = limited.registerChangeset(buildSessionChangesetUri(sessionUri));
		limited.dispatchServerAction(first, { type: ActionType.ChangesetStatusChanged, status: ChangesetStatus.Ready });
		limited.registerChangeset(buildChangesetUri(sessionUri, 'second'));

		assert.deepStrictEqual({
			first: limited.getChangesetState(first),
			completed: limited.hasCompletedChangesetResult(first),
		}, { first: undefined, completed: false });
	});

	test('producer-emitted ChangesetCleared keeps the state alive (recompute path)', () => {
		manager.createSession(makeSessionSummary());
		const changeset = manager.registerChangeset(buildSessionChangesetUri(sessionUri));
		manager.dispatchServerAction(changeset, {
			type: ActionType.ChangesetFileSet,
			file: {
				id: 'file:///a.ts',
				edit: { after: { uri: 'file:///a.ts', content: { uri: 'file:///a.ts' } }, diff: { added: 1, removed: 0 } },
			},
		});
		assert.strictEqual(manager.getChangesetState(changeset)?.files.length, 1);

		manager.dispatchServerAction(changeset, {
			type: ActionType.ChangesetCleared,
		});

		const after = manager.getChangesetState(changeset);
		assert.ok(after, 'state should still exist');
		assert.strictEqual(after.files.length, 0, 'files should be cleared');
	});

	test('removeSession does NOT dispose per-session changesets (LRU eviction must not clear list-view chip)', () => {
		// Regression: residency eviction calls removeSession to drop an
		// idle session from the in-memory cache. The Agents Window list view
		// keeps a per-row changeset subscription open to render the diff
		// chip, so cascading disposeSessionChangesets here would emit a
		// ChangesetCleared envelope that empties the chip while the row is
		// still on screen. The chip then visibly vanishes and only reappears
		// when the user clicks back into the session and the list re-seeds
		// the changeset.
		manager.createSession(makeSessionSummary());
		const changeset = manager.registerChangeset(buildSessionChangesetUri(sessionUri));
		manager.dispatchServerAction(changeset, {
			type: ActionType.ChangesetFileSet,
			file: {
				id: 'file:///a.ts',
				edit: { after: { uri: 'file:///a.ts', content: { uri: 'file:///a.ts' } }, diff: { added: 1, removed: 0 } },
			},
		});

		const envelopes: ActionEnvelope[] = [];
		disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));

		manager.removeSession(sessionUri);

		const cleared = envelopes.filter(e => e.action.type === ActionType.ChangesetCleared);
		assert.strictEqual(cleared.length, 0, 'removeSession must not emit ChangesetCleared');
		assert.strictEqual(manager.getChangesetState(changeset)?.files.length, 1, 'changeset state should survive eviction');
	});

	test('deleteSession disposes per-session changesets before emitting SessionRemoved', () => {
		manager.createSession(makeSessionSummary());
		const changeset = manager.registerChangeset(buildSessionChangesetUri(sessionUri));
		manager.dispatchServerAction(changeset, {
			type: ActionType.ChangesetFileSet,
			file: {
				id: 'file:///a.ts',
				edit: { after: { uri: 'file:///a.ts', content: { uri: 'file:///a.ts' } }, diff: { added: 1, removed: 0 } },
			},
		});

		const envelopes: ActionEnvelope[] = [];
		const notifications: INotification[] = [];
		disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));
		disposables.add(manager.onDidEmitNotification(n => notifications.push(n)));

		manager.deleteSession(sessionUri);

		const cleared = envelopes.filter(e => e.action.type === ActionType.ChangesetCleared);
		const removed = notifications.filter(n => n.type === NotificationType.SessionRemoved);
		assert.strictEqual(cleared.length, 1, 'deleteSession should emit ChangesetCleared');
		assert.strictEqual(removed.length, 1, 'deleteSession should emit SessionRemoved');
		assert.strictEqual(manager.getChangesetState(changeset), undefined, 'changeset state should be gone after delete');
	});

	test('unknown changeset action is ignored without emitting an envelope', () => {
		manager.createSession(makeSessionSummary());
		const changesetUri = `${sessionUri}/changeset/missing`;

		const envelopes: ActionEnvelope[] = [];
		disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));
		const seqBefore = manager.serverSeq;

		manager.dispatchServerAction(changesetUri, {
			type: ActionType.ChangesetFileSet,
			file: {
				id: 'file:///x.ts',
				edit: { after: { uri: 'file:///x.ts', content: { uri: 'file:///x.ts' } }, diff: { added: 1, removed: 0 } }
			},
		});

		assert.deepStrictEqual(
			{
				envelopeCount: envelopes.length,
				seqAdvanced: manager.serverSeq - seqBefore,
				changesetState: manager.getChangesetState(changesetUri),
			},
			{
				envelopeCount: 0,
				seqAdvanced: 0,
				changesetState: undefined,
			},
		);

		// Sanity: registering the same URI and re-dispatching produces an
		// envelope and advances the seq, proving the early return doesn't
		// break valid changesets.
		const registered = manager.registerChangeset(buildChangesetUri(sessionUri, 'missing'));
		assert.strictEqual(registered, changesetUri);
		manager.dispatchServerAction(changesetUri, {
			type: ActionType.ChangesetFileSet,
			file: {
				id: 'file:///x.ts',
				edit: { after: { uri: 'file:///x.ts', content: { uri: 'file:///x.ts' } }, diff: { added: 1, removed: 0 } }
			},
		});
		assert.strictEqual(envelopes.length, 1, 'registered changeset action should emit an envelope');
		assert.strictEqual(manager.serverSeq - seqBefore, 1, 'serverSeq should advance for registered changeset action');
	});

	suite('multi-chat catalog', () => {
		const peerChat = buildChatUri(sessionUri, 'peer-1');

		test('addChat grows the catalog, creates chat state and emits SessionChatAdded', () => {
			manager.createSession(makeSessionSummary());
			const envelopes: ActionEnvelope[] = [];
			disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));

			const summary = manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)), { title: 'Peer' });

			assert.deepStrictEqual(
				{
					addedTitle: summary?.title,
					chatResources: manager.getSessionState(sessionUri)?.chats.map(c => c.resource.toString()).sort(),
					summaryChats: manager.getSessionSummary(sessionUri)?.chats,
					defaultChat: manager.getSessionSummary(sessionUri)?.defaultChat,
					peerTurns: manager.getChatState(peerChat)?.turns.length,
					chatAddedEvents: envelopes.filter(e => e.action.type === ActionType.SessionChatAdded).length,
				},
				{
					addedTitle: 'Peer',
					chatResources: [buildDefaultChatUri(sessionUri), peerChat].sort(),
					summaryChats: [
						{ resource: buildDefaultChatUri(sessionUri), title: 'Test', origin: { kind: MessageKind.User }, status: SessionStatus.Idle },
						{ resource: peerChat, title: 'Peer', origin: { kind: MessageKind.User }, status: SessionStatus.Idle | SessionStatus.IsRead },
					],
					defaultChat: buildDefaultChatUri(sessionUri),
					peerTurns: 0,
					chatAddedEvents: 1,
				},
			);
		});

		test('setChatSummaryChanges updates the chat catalog, the chat state and the session list summary once', () => {
			manager.createSession(makeSessionSummary());
			manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)), { title: 'Peer' });
			const envelopes: ActionEnvelope[] = [];
			disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));
			const changes = { additions: 3, deletions: 1, files: 2 };

			const changed = [
				manager.setChatSummaryChanges(peerChat, changes),
				manager.setChatSummaryChanges(peerChat, { ...changes }),
			];
			// A later chat-state update must not drop the catalog-only aggregate.
			manager.dispatchServerAction(peerChat, chatTurnStarted('t1', 'hi', new Date(0).toISOString()));

			assert.deepStrictEqual({
				changed,
				chatUpdatedEvents: envelopes.filter(e => e.action.type === ActionType.SessionChatUpdated && e.action.changes.changes !== undefined).length,
				catalog: manager.getSessionState(sessionUri)?.chats.find(chat => chat.resource === peerChat)?.changes,
				chatState: manager.getChatState(peerChat)?.changes,
				summaryChats: manager.getSessionSummary(sessionUri)?.chats?.map(chat => ({ resource: chat.resource, changes: chat.changes })),
			}, {
				changed: [true, false],
				chatUpdatedEvents: 1,
				catalog: changes,
				chatState: changes,
				summaryChats: [
					{ resource: buildDefaultChatUri(sessionUri), changes: undefined },
					{ resource: peerChat, changes },
				],
			});
		});

		test('restoreSession seeds persisted chat aggregates onto the default and peer chats', () => {
			const defaultChat = buildDefaultChatUri(sessionUri);
			manager.restoreSession({
				...makeSessionSummary(),
				chats: [
					{ resource: defaultChat, title: '', changes: { additions: 1, deletions: 0, files: 1 } },
					{ resource: peerChat, title: 'Peer', changes: { additions: 4, deletions: 2, files: 3 } },
				],
				defaultChat,
			}, [], creationTimeChatStorageResource);

			assert.deepStrictEqual({
				summaryChats: manager.getSessionSummary(sessionUri)?.chats?.map(chat => ({ resource: chat.resource, changes: chat.changes })),
				defaultChatState: manager.getChatState(defaultChat)?.changes,
			}, {
				summaryChats: [
					{ resource: defaultChat, changes: { additions: 1, deletions: 0, files: 1 } },
					{ resource: peerChat, changes: { additions: 4, deletions: 2, files: 3 } },
				],
				defaultChatState: { additions: 1, deletions: 0, files: 1 },
			});
		});

		test('restores the explicit default role instead of inferring it from a chat URI', () => {
			const oldDefault = buildDefaultChatUri(sessionUri);
			manager.restoreSession({
				...makeSessionSummary(),
				defaultChat: peerChat,
				chats: [
					{ resource: peerChat, title: 'Default', changes: { files: 0 } },
					{ resource: oldDefault, title: 'Peer' },
				],
			}, [], creationTimeChatStorageResource, { defaultChatTitle: 'Default' });
			assert.deepStrictEqual({
				defaultChat: manager.getSessionState(sessionUri)?.defaultChat,
				chats: manager.getSessionState(sessionUri)?.chats.map(chat => ({ resource: chat.resource, title: chat.title })),
				state: manager.getSessionState(sessionUri)?.turns,
				changes: manager.getChatState(peerChat)?.changes,
			}, {
				defaultChat: peerChat,
				chats: [{ resource: peerChat, title: 'Default' }, { resource: oldDefault, title: 'Peer' }],
				state: [],
				changes: { files: 0 },
			});
		});

		test('catalog-only SessionChatAdded does not create chat state', () => {
			manager.createSession(makeSessionSummary());
			manager.dispatchServerAction(sessionUri, {
				type: ActionType.SessionChatAdded,
				summary: {
					resource: peerChat,
					title: 'Catalog only',
					status: SessionStatus.Idle,
					modifiedAt: '2025-01-01T00:00:00.000Z',
				},
			});

			assert.deepStrictEqual({
				catalogTitle: manager.getSessionState(sessionUri)?.chats.find(chat => chat.resource === peerChat)?.title,
				chatState: manager.getChatState(peerChat),
			}, {
				catalogTitle: 'Catalog only',
				chatState: undefined,
			});
		});

		test('removeChat shrinks the catalog and refuses the default chat', () => {
			manager.createSession(makeSessionSummary());
			manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)));

			manager.removeChat(sessionUri, buildDefaultChatUri(sessionUri));
			const afterDefaultRemoval = manager.getSessionState(sessionUri)?.chats.length;

			manager.removeChat(sessionUri, peerChat);

			assert.deepStrictEqual(
				{
					afterDefaultRemoval,
					afterPeerRemoval: manager.getSessionState(sessionUri)?.chats.map(c => c.resource.toString()),
					peerState: manager.getChatState(peerChat),
				},
				{
					afterDefaultRemoval: 2,
					afterPeerRemoval: [buildDefaultChatUri(sessionUri)],
					peerState: undefined,
				},
			);
		});

		test('session title and default chat title stay independent once multi-chat', () => {
			manager.createSession(makeSessionSummary());
			const defaultChat = buildDefaultChatUri(sessionUri);

			// Becoming multi-chat snapshots the session title onto the default chat
			// so it stops inheriting the session title.
			manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)));
			const afterAdd = manager.getSessionState(sessionUri)?.chats.find(c => c.resource === defaultChat)?.title;

			// Rename each independently.
			manager.updateChatTitle(sessionUri, defaultChat, 'Chat A');
			manager.dispatchServerAction(sessionUri, { type: ActionType.SessionTitleChanged, title: 'Session B' });

			const state = manager.getSessionState(sessionUri);
			assert.deepStrictEqual(
				{
					afterAdd,
					sessionTitle: state?.title,
					defaultChatTitle: state?.chats.find(c => c.resource === defaultChat)?.title,
				},
				{
					afterAdd: 'Test',
					sessionTitle: 'Session B',
					defaultChatTitle: 'Chat A',
				},
			);
		});

		test('restored peer chat snapshots the inherited default chat title', () => {
			manager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);
			const defaultChat = buildDefaultChatUri(sessionUri);
			const beforeRestore = manager.getSessionState(sessionUri)?.chats.find(chat => chat.resource === defaultChat)?.title;

			manager.registerRestoredChatSummary(sessionUri, peerChat, { storageResource: creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)), title: 'Peer' });

			assert.deepStrictEqual({
				beforeRestore,
				afterRestore: manager.getSessionState(sessionUri)?.chats.find(chat => chat.resource === defaultChat)?.title,
			}, {
				beforeRestore: '',
				afterRestore: 'Test',
			});
		});

		test('a chat\'s own config is restored, changed before its state resolves, and carried into its resolved state', async () => {
			manager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource, { defaultChatConfig: { values: { mode: 'plan' } } });
			const defaultChat = buildDefaultChatUri(sessionUri);
			manager.registerRestoredChatSummary(sessionUri, peerChat, {
				storageResource: creationTimeChatStorageResource(sessionUri, peerChat, defaultChat),
				title: 'Peer',
				config: { values: { autoApprove: 'default' } },
				resolver: async () => ({ turns: [] }),
			});
			manager.dispatchServerAction(peerChat, { type: ActionType.ChatConfigChanged, config: { autoApprove: 'autoApprove' } });
			const beforeResolve = manager.getChatState(peerChat);
			const resolved = await manager.resolveChatState(peerChat);
			assert.deepStrictEqual({
				defaultChat: manager.getChatState(defaultChat)?.config,
				beforeResolve,
				own: manager.getChatConfig(peerChat),
				resolved: resolved?.config,
			}, {
				defaultChat: { values: { mode: 'plan' } },
				beforeResolve: undefined,
				own: { values: { autoApprove: 'autoApprove' } },
				resolved: { values: { autoApprove: 'autoApprove' } },
			});
		});

		test('re-registering a restored chat replaces its own config only while its state is unresolved', async () => {
			manager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);
			const storageResource = creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri));
			const register = (mode: string) => manager.registerRestoredChatSummary(sessionUri, peerChat, { storageResource, config: { values: { mode } }, resolver: async () => ({ turns: [] }) });
			register('plan');
			register('autopilot');
			const unresolved = manager.getChatConfig(peerChat);
			await manager.resolveChatState(peerChat);
			manager.dispatchServerAction(peerChat, { type: ActionType.ChatConfigChanged, config: { mode: 'interactive' } });
			// A resolved chat's values are live; a later restore of its summary must not roll them back.
			register('plan');
			assert.deepStrictEqual({ unresolved, own: manager.getChatConfig(peerChat), state: manager.getChatState(peerChat)?.config }, {
				unresolved: { values: { mode: 'autopilot' } },
				own: { values: { mode: 'interactive' } },
				state: { values: { mode: 'interactive' } },
			});
		});

		test('restore preserves a listed peer catalog in the first live summary', () => {
			const defaultChat = buildDefaultChatUri(sessionUri);
			const summary = {
				...makeSessionSummary(),
				chats: [
					{ resource: defaultChat, title: '' },
					{ resource: peerChat, title: 'Peer' },
				],
				defaultChat,
			};
			manager.prepareSessionSummariesForListing([summary]);
			const publishedChatCatalogs: string[][] = [];
			disposables.add(manager.onDidEmitNotification(notification => {
				if (notification.type === NotificationType.SessionSummaryChanged && notification.changes.chats) {
					publishedChatCatalogs.push(notification.changes.chats.map(chat => chat.resource));
				}
			}));

			manager.restoreSession(summary, [], creationTimeChatStorageResource);
			const listed = manager.prepareSessionSummariesForListing([summary])[0];

			assert.deepStrictEqual({
				state: manager.getSessionState(sessionUri)?.chats.map(chat => chat.resource),
				listed: listed.chats?.map(chat => chat.resource),
				publishedChatCatalogs,
			}, {
				state: [defaultChat, peerChat],
				listed: [defaultChat, peerChat],
				publishedChatCatalogs: [[defaultChat, peerChat]],
			});
		});

		test('adding a chat snapshots the canonical default when routing defaults to a peer', () => {
			manager.createSession(makeSessionSummary());
			const canonicalDefault = buildDefaultChatUri(sessionUri);
			const peer2 = buildChatUri(sessionUri, 'peer-2');
			manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)), { title: 'Peer' });
			manager.updateChatTitle(sessionUri, canonicalDefault, '');
			manager.updateChatTitle(sessionUri, peerChat, '');
			manager.dispatchServerAction(sessionUri, { type: ActionType.SessionDefaultChatChanged, defaultChat: peerChat });

			manager.addChat(sessionUri, peer2, creationTimeChatStorageResource(sessionUri, peer2, buildDefaultChatUri(sessionUri)), { title: 'Peer 2' });

			const state = manager.getSessionState(sessionUri);
			assert.deepStrictEqual({
				canonicalDefaultTitle: state?.chats.find(chat => chat.resource === canonicalDefault)?.title,
				routingDefaultTitle: state?.chats.find(chat => chat.resource === peerChat)?.title,
			}, {
				canonicalDefaultTitle: 'Test',
				routingDefaultTitle: '',
			});
		});

		test('a recreated catalog default stays stable when the routing default changes', () => {
			const defaultChat = `${buildDefaultChatUri(sessionUri)}?generation=recreated`;
			manager.createSession({ ...makeSessionSummary(), defaultChat });
			manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)), { title: 'Peer' });
			manager.updateChatTitle(sessionUri, defaultChat, '');
			manager.updateChatTitle(sessionUri, peerChat, '');
			manager.dispatchServerAction(sessionUri, { type: ActionType.SessionDefaultChatChanged, defaultChat: peerChat });
			manager.addChat(sessionUri, buildChatUri(sessionUri, 'peer-2'), creationTimeChatStorageResource(sessionUri, buildChatUri(sessionUri, 'peer-2'), buildDefaultChatUri(sessionUri)), { title: 'Peer 2' });

			assert.deepStrictEqual({
				catalogDefault: manager.getDefaultChat(sessionUri),
				routingDefault: manager.getSessionState(sessionUri)?.defaultChat,
				defaultTitle: manager.getSessionState(sessionUri)?.chats.find(chat => chat.resource === defaultChat)?.title,
				peerTitle: manager.getSessionState(sessionUri)?.chats.find(chat => chat.resource === peerChat)?.title,
			}, {
				catalogDefault: defaultChat, routingDefault: peerChat, defaultTitle: 'Test', peerTitle: '',
			});
		});

		test('addChat is idempotent for an existing chat URI', () => {
			manager.createSession(makeSessionSummary());
			const first = manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)), { title: 'Peer' });

			const envelopes: ActionEnvelope[] = [];
			disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));

			const second = manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)), { title: 'Ignored' });

			assert.deepStrictEqual(
				{
					sameSummary: first === second,
					title: second?.title,
					chatCount: manager.getSessionState(sessionUri)?.chats.length,
					chatAddedEvents: envelopes.filter(e => e.action.type === ActionType.SessionChatAdded).length,
				},
				{
					sameSummary: true,
					title: 'Peer',
					chatCount: 2,
					chatAddedEvents: 0,
				},
			);
		});

		test('records chat ownership, storage and parent from registration rather than the chat URI', () => {
			const owner = makeSessionSummary('copilot:/owner-b').resource;
			const foreign = 'copilot:/session-a';
			manager.restoreSession(makeSessionSummary(owner), [], creationTimeChatStorageResource);
			const peer = buildChatUri(foreign, 'peer');
			const foreignDefault = buildDefaultChatUri(foreign);
			const spawned = buildChatUri(foreign, 'spawned');
			manager.addChat(owner, peer, creationTimeChatStorageResource(owner, peer, manager.getDefaultChat(owner)));
			manager.addChat(owner, foreignDefault, creationTimeChatStorageResource(owner, foreignDefault, manager.getDefaultChat(owner)));
			manager.registerRestoredChatSummary(owner, spawned, { storageResource: creationTimeChatStorageResource(owner, spawned, manager.getDefaultChat(owner)), origin: { kind: ChatOriginKind.Tool, chat: peer, toolCallId: 'tool' } });
			const unregistered = buildChatUri(owner, 'unregistered');

			assert.deepStrictEqual({
				owners: [peer, foreignDefault, spawned, unregistered].map(chat => manager.getChatOwner(chat)),
				storage: [buildDefaultChatUri(owner), peer, foreignDefault, spawned, unregistered].map(chat => manager.getChatStorageResource(chat)),
				parents: [peer, spawned].map(chat => manager.getChatParent(chat)),
				sessionOfChat: manager.getSessionState(peer)?.title,
				sessionOfUnregistered: manager.getSessionState(unregistered),
				required: (() => { try { return manager.requireChatOwner(unregistered); } catch (error) { return (error as Error).message; } })(),
			}, {
				owners: [owner, owner, owner, undefined],
				storage: [owner, peer, foreignDefault, spawned, undefined],
				parents: [undefined, peer],
				sessionOfChat: 'Test',
				sessionOfUnregistered: undefined,
				required: `Unknown chat owner: ${unregistered}`,
			});
		});

		test('keeps recorded chat storage across re-registration and summary refresh', () => {
			const owner = 'copilot:/storage-owner';
			const peer = buildChatUri('copilot:/storage-named', 'peer');
			const defaultChat = buildDefaultChatUri('copilot:/storage-named');
			const recorded = new Map([[defaultChat, 'copilot:/default-storage'], [peer, 'copilot:/peer-storage']]);
			manager.restoreSession({
				...makeSessionSummary(owner),
				defaultChat,
				chats: [{ resource: peer, title: 'Peer', status: SessionStatus.Idle, interactivity: ChatInteractivity.Full }],
			}, [], (session, chat, defaultChat) => recorded.get(chat) ?? creationTimeChatStorageResource(session, chat, defaultChat));
			manager.registerRestoredChatSummary(owner, peer, { storageResource: 'copilot:/other-storage', title: 'Peer' });
			manager.dispatchServerAction(owner, { type: ActionType.SessionIsReadChanged, isRead: true });

			assert.deepStrictEqual([defaultChat, peer].map(chat => [manager.getChatOwner(chat), manager.getChatStorageResource(chat)]), [
				[owner, 'copilot:/default-storage'],
				[owner, 'copilot:/peer-storage'],
			]);
		});

		test('passes a restored chat its recorded storage when resolution starts, and rejects a resolution its removal invalidates', async () => {
			const owner = 'copilot:/resolver-owner';
			const peer = buildChatUri('copilot:/resolver-named', 'peer');
			const invalidated = buildChatUri(owner, 'invalidated');
			const received: [string | undefined, string][] = [];
			let release!: () => void;
			const released = new Promise<void>(resolve => release = resolve);
			manager.restoreSession(makeSessionSummary(owner), [], creationTimeChatStorageResource);
			manager.registerRestoredChatSummary(owner, peer, {
				storageResource: 'copilot:/recorded-peer-storage',
				providerData: 'peer-data',
				resolver: async (providerData, storageResource) => {
					received.push([providerData, storageResource]);
					return { turns: [] };
				},
			});
			manager.registerRestoredChatSummary(owner, invalidated, {
				storageResource: creationTimeChatStorageResource(owner, invalidated, buildDefaultChatUri(owner)),
				resolver: async () => {
					await released;
					return { turns: [] };
				},
			});

			await manager.resolveChatState(peer);
			const resolving = manager.resolveChatState(invalidated);
			manager.removeChat(owner, invalidated);
			release();

			await assert.rejects(resolving, { message: `Restored chat was invalidated while resolving: ${invalidated}` });
			assert.deepStrictEqual(received, [['peer-data', 'copilot:/recorded-peer-storage']]);
		});

		test('deleting a session disposes the changesets of chats it owns, not of the session their URIs encode', () => {
			const owner = 'copilot:/changeset-owner';
			const encoded = 'copilot:/changeset-encoded';
			manager.restoreSession(makeSessionSummary(owner), [], creationTimeChatStorageResource);
			manager.restoreSession(makeSessionSummary(encoded), [], creationTimeChatStorageResource);
			const moved = buildChatUri(encoded, 'moved');
			const stays = buildChatUri(encoded, 'stays');
			manager.addChat(owner, moved, creationTimeChatStorageResource(owner, moved, buildDefaultChatUri(owner)));
			manager.addChat(encoded, stays, creationTimeChatStorageResource(encoded, stays, buildDefaultChatUri(encoded)));
			const movedChangeset = buildTurnChangesetUri(moved, 'turn-1');
			const staysChangeset = buildTurnChangesetUri(stays, 'turn-1');
			manager.registerChangeset(movedChangeset);
			manager.registerChangeset(staysChangeset);

			manager.deleteSession(owner);

			assert.deepStrictEqual({
				moved: manager.getChangesetState(movedChangeset),
				stays: manager.getChangesetState(staysChangeset) !== undefined,
			}, { moved: undefined, stays: true });
		});

		test('retains the owner of an evicted published session default chat and of announced chats', () => {
			const owner = 'copilot:/retained-owner';
			const defaultChat = buildChatUri('copilot:/elsewhere', 'stable-default');
			manager.restoreSession({ ...makeSessionSummary(owner), defaultChat }, [], creationTimeChatStorageResource);
			manager.setSessionSummaryPublished(owner, true);
			manager.removeSession(owner);

			assert.deepStrictEqual({
				live: manager.getChatOwner(defaultChat),
				retained: manager.findRetainedChatOwner(defaultChat),
				unknown: manager.findRetainedChatOwner(buildChatUri(owner, 'unknown')),
			}, {
				live: undefined,
				retained: owner,
				unknown: undefined,
			});
		});

		test('addChat for an unknown session is a no-op', () => {
			const envelopes: ActionEnvelope[] = [];
			disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));

			const summary = manager.addChat('copilot:/missing', peerChat, creationTimeChatStorageResource('copilot:/missing', peerChat, buildDefaultChatUri('copilot:/missing')));

			assert.deepStrictEqual(
				{
					summary,
					events: envelopes.length,
				},
				{
					summary: undefined,
					events: 0,
				},
			);
		});

		test('addChat supports multiple peers and only snapshots the default title once', () => {
			manager.createSession(makeSessionSummary());
			const defaultChat = buildDefaultChatUri(sessionUri);
			const peerChat2 = buildChatUri(sessionUri, 'peer-2');

			manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)));
			// Rename the default chat away from the snapshotted session title.
			manager.updateChatTitle(sessionUri, defaultChat, 'Renamed Default');
			// Adding a second peer must not re-snapshot / clobber the default title.
			manager.addChat(sessionUri, peerChat2, creationTimeChatStorageResource(sessionUri, peerChat2, buildDefaultChatUri(sessionUri)));

			const state = manager.getSessionState(sessionUri);
			assert.deepStrictEqual(
				{
					chatResources: state?.chats.map(c => c.resource.toString()).sort(),
					defaultChatTitle: state?.chats.find(c => c.resource === defaultChat)?.title,
				},
				{
					chatResources: [defaultChat, peerChat, peerChat2].sort(),
					defaultChatTitle: 'Renamed Default',
				},
			);
		});

		test('updateChatTitle on a peer leaves the session and default titles untouched', () => {
			manager.createSession(makeSessionSummary());
			const defaultChat = buildDefaultChatUri(sessionUri);
			manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)), { title: 'Peer' });

			manager.updateChatTitle(sessionUri, peerChat, 'Peer Renamed');

			const state = manager.getSessionState(sessionUri);
			assert.deepStrictEqual(
				{
					sessionTitle: state?.title,
					defaultChatTitle: state?.chats.find(c => c.resource === defaultChat)?.title,
					peerTitle: state?.chats.find(c => c.resource === peerChat)?.title,
					peerStateTitle: manager.getChatState(peerChat)?.title,
				},
				{
					sessionTitle: 'Test',
					defaultChatTitle: 'Test',
					peerTitle: 'Peer Renamed',
					peerStateTitle: 'Peer Renamed',
				},
			);
		});

		test('chat archive action changes only the peer and emits chatUpdated', () => {
			manager.createSession(makeSessionSummary());
			manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)), { title: 'Peer' });
			const envelopes: ActionEnvelope[] = [];
			disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));

			manager.dispatchClientAction(peerChat, { type: ActionType.ChatIsArchivedChanged, isArchived: true }, { clientId: 'client', clientSeq: 1 });
			const peerSummary = manager.getSessionState(sessionUri)?.chats.find(chat => chat.resource === peerChat);
			const catalogSummary = manager.getSessionSummary(sessionUri)?.chats?.find(chat => chat.resource === peerChat);
			const chatUpdated = envelopes.find(envelope => envelope.action.type === ActionType.SessionChatUpdated);

			assert.deepStrictEqual({
				peerArchived: !!peerSummary && (peerSummary.status & SessionStatus.IsArchived) !== 0,
				peerStateArchived: ((manager.getChatState(peerChat)?.status ?? 0) & SessionStatus.IsArchived) !== 0,
				catalogSummary,
				sessionArchived: ((manager.getSessionSummary(sessionUri)?.status ?? 0) & SessionStatus.IsArchived) !== 0,
				action: chatUpdated?.action,
			}, {
				peerArchived: true,
				peerStateArchived: true,
				catalogSummary: {
					resource: peerChat,
					title: 'Peer',
					origin: { kind: ChatOriginKind.User },
					status: SessionStatus.Idle | SessionStatus.IsRead | SessionStatus.IsArchived,
					archived: true,
				},
				sessionArchived: false,
				action: {
					type: ActionType.SessionChatUpdated,
					chat: peerChat,
					changes: { status: SessionStatus.Idle | SessionStatus.IsRead | SessionStatus.IsArchived, activity: undefined },
				},
			});
		});

		test('removeChat of an unknown chat is a no-op', () => {
			manager.createSession(makeSessionSummary());

			const envelopes: ActionEnvelope[] = [];
			disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));

			manager.removeChat(sessionUri, buildChatUri(sessionUri, 'never-added'));

			assert.deepStrictEqual(
				{
					chatCount: manager.getSessionState(sessionUri)?.chats.length,
					removedEvents: envelopes.filter(e => e.action.type === ActionType.SessionChatRemoved).length,
				},
				{
					chatCount: 1,
					removedEvents: 0,
				},
			);
		});

		test('removeChat emits SessionChatRemoved for a peer', () => {
			manager.createSession(makeSessionSummary());
			manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)));

			const envelopes: ActionEnvelope[] = [];
			disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));

			manager.removeChat(sessionUri, peerChat);

			assert.deepStrictEqual(
				{
					removed: envelopes
						.filter(e => e.action.type === ActionType.SessionChatRemoved)
						.map(e => (e.action as { chat: string }).chat),
					chatState: manager.getChatState(peerChat),
				},
				{
					removed: [peerChat],
					chatState: undefined,
				},
			);
		});

		test('hasActiveTurn reflects a chat turn lifecycle', () => {
			manager.createSession(makeSessionSummary());

			const idle = manager.hasActiveTurn(sessionUri);

			manager.dispatchServerAction(sessionChatUri, chatTurnStarted('turn-1', 'a', '2025-01-01T00:00:00.000Z'));
			const afterStart = manager.hasActiveTurn(sessionUri);

			manager.dispatchServerAction(sessionChatUri, chatTurnComplete('turn-1', 1000));
			const afterComplete = manager.hasActiveTurn(sessionUri);

			assert.deepStrictEqual(
				{ idle, afterStart, afterComplete },
				{ idle: false, afterStart: true, afterComplete: false },
			);
		});

		test('active-turn event observers see the updated active-turn state', () => {
			// Operations are recomputed synchronously from the active-turn event,
			// so hasActiveTurn must already reflect the lifecycle change when that
			// event fires — otherwise operations would stay disabled at turn end.
			manager.createSession(makeSessionSummary());

			const observed: { active: boolean; hasActiveTurn: boolean }[] = [];
			disposables.add(manager.onDidChangeSessionActiveTurn(e => {
				observed.push({ active: e.active, hasActiveTurn: manager.hasActiveTurn(sessionUri) });
			}));

			manager.dispatchServerAction(sessionChatUri, chatTurnStarted('turn-1', 'a', '2025-01-01T00:00:00.000Z'));
			manager.dispatchServerAction(sessionChatUri, chatTurnComplete('turn-1', 1000));

			assert.deepStrictEqual(observed, [
				{ active: true, hasActiveTurn: true },
				{ active: false, hasActiveTurn: false },
			]);
		});

		test('hasActiveTurn stays true until all concurrent chat turns finish', () => {
			manager.createSession(makeSessionSummary());
			const defaultChat = buildDefaultChatUri(sessionUri);
			manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)), { title: 'Peer' });

			const idle = manager.hasActiveTurn(sessionUri);

			// Start a turn on the default chat, then a concurrent turn on the peer.
			manager.dispatchServerAction(defaultChat, chatTurnStarted('turn-default', 'a', '2025-01-01T00:00:00.000Z'));
			const afterDefaultStart = manager.hasActiveTurn(sessionUri);

			manager.dispatchServerAction(peerChat, chatTurnStarted('turn-peer', 'b', '2025-01-01T00:00:00.000Z'));
			const afterBothStart = manager.hasActiveTurn(sessionUri);

			// Completing the default chat must NOT clear while the peer streams.
			manager.dispatchServerAction(defaultChat, chatTurnComplete('turn-default', 1000));
			const afterDefaultComplete = manager.hasActiveTurn(sessionUri);

			// Only once the peer finishes too does the session go idle.
			manager.dispatchServerAction(peerChat, chatTurnComplete('turn-peer', 1000));
			const afterBothComplete = manager.hasActiveTurn(sessionUri);

			assert.deepStrictEqual(
				{ idle, afterDefaultStart, afterBothStart, afterDefaultComplete, afterBothComplete },
				{ idle: false, afterDefaultStart: true, afterBothStart: true, afterDefaultComplete: true, afterBothComplete: false },
			);
		});

		test('a running peer chat promotes the session summary to InProgress while the default chat is idle', () => {
			manager.createSession(makeSessionSummary());
			const defaultChat = buildDefaultChatUri(sessionUri);
			manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)), { title: 'Peer' });

			const idle = manager.getSessionState(sessionUri)?.status;

			// Only the peer (sub) chat starts streaming; the default chat stays idle.
			manager.dispatchServerAction(peerChat, chatTurnStarted('turn-peer', 'b', '2025-01-01T00:00:00.000Z'));
			const whilePeerRuns = manager.getSessionState(sessionUri)?.status;

			// Once the peer finishes the session falls back to idle.
			manager.dispatchServerAction(peerChat, chatTurnComplete('turn-peer', 1000));
			const afterPeerComplete = manager.getSessionState(sessionUri)?.status;

			assert.deepStrictEqual(
				{
					idleHasInProgress: ((idle ?? 0) & SessionStatus.InProgress) === SessionStatus.InProgress,
					whilePeerRunsHasInProgress: ((whilePeerRuns ?? 0) & SessionStatus.InProgress) === SessionStatus.InProgress,
					afterPeerCompleteHasInProgress: ((afterPeerComplete ?? 0) & SessionStatus.InProgress) === SessionStatus.InProgress,
					defaultChatStillIdle: ((manager.getChatState(defaultChat)?.status ?? SessionStatus.Idle) & SessionStatus.InProgress) === 0,
				},
				{
					idleHasInProgress: false,
					whilePeerRunsHasInProgress: true,
					afterPeerCompleteHasInProgress: false,
					defaultChatStillIdle: true,
				},
			);
		});

		for (const failedDefaultChat of [false, true]) {
			test(`session aggregation promotes input and progress, not ${failedDefaultChat ? 'default' : 'peer'} chat errors`, () => {
				manager.createSession(makeSessionSummary());
				const defaultChat = buildDefaultChatUri(sessionUri);
				const failedChat = failedDefaultChat ? defaultChat : buildChatUri(sessionUri, 'failed');
				if (!failedDefaultChat) {
					manager.addChat(sessionUri, failedChat, creationTimeChatStorageResource(sessionUri, failedChat, defaultChat), { title: 'Failed' });
				}
				manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, defaultChat), { title: 'Running' });
				const startTurn = (chat: string, turnId: string) => manager.dispatchServerAction(chat, chatTurnStarted(turnId, 'hello', '2025-01-01T00:00:00.000Z'));
				startTurn(failedChat, 'failed-turn');
				manager.dispatchServerAction(failedChat, {
					type: ActionType.ChatError,
					turnId: 'failed-turn',
					duration: 1000,
					part: createErrorResponsePart({ errorType: 'failed', message: 'boom' }),
				});
				manager.dispatchServerAction(sessionUri, { type: ActionType.SessionIsArchivedChanged, isArchived: true });
				const flags = SessionStatus.IsArchived;
				const fallback = failedDefaultChat ? SessionStatus.Error : SessionStatus.Idle;
				const snapshot = () => {
					const state = manager.getSessionState(sessionUri)!;
					return { status: state.status, activity: state.activity };
				};
				const afterError = snapshot();
				startTurn(peerChat, 'running-turn');
				manager.dispatchServerAction(peerChat, { type: ActionType.ChatActivityChanged, activity: 'Running tests' });
				const whileRunning = snapshot();
				manager.dispatchServerAction(peerChat, {
					type: ActionType.ChatInputRequested,
					request: withChatInputRequestPurpose({
						id: 'request',
						questions: [{ kind: ChatInputQuestionKind.Text, id: 'question', message: 'Continue?' }],
					}, ChatInputRequestPurpose.AskUser),
				});
				const whileWaiting = snapshot();
				manager.dispatchServerAction(peerChat, {
					type: ActionType.ChatInputCompleted,
					requestId: 'request',
					response: ChatInputResponseKind.Accept,
				});
				const afterInput = snapshot();
				manager.dispatchServerAction(peerChat, chatTurnComplete('running-turn', 1000));

				assert.deepStrictEqual({
					afterError,
					whileRunning,
					whileWaiting,
					afterInput,
					afterComplete: snapshot(),
					failedChatStatus: manager.getChatState(failedChat)!.status & ~flags,
					catalogStatus: manager.getSessionState(sessionUri)!.chats.find(chat => chat.resource === failedChat)!.status & ~flags,
					summaryStatus: manager.getSessionSummary(sessionUri)!.status,
				}, {
					afterError: { status: fallback | flags, activity: undefined },
					whileRunning: { status: SessionStatus.InProgress | flags, activity: 'Running tests' },
					whileWaiting: { status: SessionStatus.InputNeeded | flags, activity: 'Running tests' },
					afterInput: { status: SessionStatus.InProgress | flags, activity: 'Running tests' },
					afterComplete: { status: fallback | flags, activity: undefined },
					failedChatStatus: SessionStatus.Error,
					catalogStatus: SessionStatus.Error,
					summaryStatus: fallback | flags,
				});
			});
		}

		test('session aggregation describes a running Agent Merge turn while its chat reports no activity of its own', () => {
			manager.createSession(makeSessionSummary());
			const defaultChat = buildDefaultChatUri(sessionUri);
			const snapshot = () => ({
				summary: manager.getSessionSummary(sessionUri)?.activity,
				catalog: manager.getSessionState(sessionUri)?.chats.find(chat => chat.resource === defaultChat)?.activity,
			});
			manager.dispatchServerAction(defaultChat, {
				type: ActionType.ChatTurnStarted,
				turnId: 'repair',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: {
					text: buildAgentMergePrompt(['fixCI'], { pullRequestUrl: 'https://github.com/microsoft/vscode/pull/1', title: 'Fix', headSha: 'abc123', baseRef: 'main', headRef: 'fix', reviewThreads: [], reviewSummaries: [], newComments: [], failedChecks: ['Build'], behind: false, conflicting: false, commentWatermark: '' }),
					origin: { kind: MessageKind.SystemNotification },
					_meta: toAgentMergeMessageMeta(),
				},
			});
			const whileRunning = snapshot();
			manager.dispatchServerAction(defaultChat, { type: ActionType.ChatActivityChanged, activity: 'Running tests' });
			const withOwnActivity = snapshot();
			manager.dispatchServerAction(defaultChat, { type: ActionType.ChatActivityChanged, activity: undefined });
			const afterOwnActivity = snapshot();
			manager.dispatchServerAction(defaultChat, {
				type: ActionType.ChatInputRequested,
				request: withChatInputRequestPurpose({
					id: 'request',
					questions: [{ kind: ChatInputQuestionKind.Text, id: 'question', message: 'Continue?' }],
				}, ChatInputRequestPurpose.AskUser),
			});
			const whileWaiting = snapshot();
			manager.dispatchServerAction(defaultChat, chatTurnComplete('repair', 1000));

			assert.deepStrictEqual({ whileRunning, withOwnActivity, afterOwnActivity, whileWaiting, afterComplete: snapshot() }, {
				whileRunning: { summary: 'Agent Merge: Fixing CI...', catalog: undefined },
				withOwnActivity: { summary: 'Running tests', catalog: 'Running tests' },
				afterOwnActivity: { summary: 'Agent Merge: Fixing CI...', catalog: undefined },
				whileWaiting: { summary: undefined, catalog: undefined },
				afterComplete: { summary: undefined, catalog: undefined },
			});
		});

		test('a running peer chat forwards its own status to the session catalog so its tab can show progress', () => {
			manager.createSession(makeSessionSummary());
			manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)), { title: 'Peer' });

			const envelopes: ActionEnvelope[] = [];
			disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));

			const peerCatalogStatus = () => manager.getSessionState(sessionUri)?.chats.find(c => c.resource === peerChat)?.status ?? SessionStatus.Idle;
			const chatUpdatesForPeer = () => envelopes.filter(e => e.action.type === ActionType.SessionChatUpdated && (e.action as { chat: string }).chat === peerChat).length;

			const idleCatalog = peerCatalogStatus();

			manager.dispatchServerAction(peerChat, chatTurnStarted('turn-peer', 'b', '2025-01-01T00:00:00.000Z'));
			const runningCatalog = peerCatalogStatus();
			const updatesAfterStart = chatUpdatesForPeer();

			manager.dispatchServerAction(peerChat, chatTurnComplete('turn-peer', 1000));

			assert.deepStrictEqual(
				{
					idleCatalogInProgress: (idleCatalog & SessionStatus.InProgress) === SessionStatus.InProgress,
					runningCatalogInProgress: (runningCatalog & SessionStatus.InProgress) === SessionStatus.InProgress,
					finalCatalogInProgress: (peerCatalogStatus() & SessionStatus.InProgress) === SessionStatus.InProgress,
					emittedChatUpdateOnStart: updatesAfterStart >= 1,
				},
				{
					idleCatalogInProgress: false,
					runningCatalogInProgress: true,
					finalCatalogInProgress: false,
					emittedChatUpdateOnStart: true,
				},
			);
		});

		test('a main chat turn forwards its modified time to session subscribers', () => {
			const initialModifiedAt = '2025-01-01T00:00:00.000Z';
			const startedAt = '2025-01-02T00:00:00.000Z';
			manager.createSession({ ...makeSessionSummary(), modifiedAt: initialModifiedAt });
			const defaultChat = buildDefaultChatUri(sessionUri);
			const envelopes: ActionEnvelope[] = [];
			disposables.add(manager.onDidEmitEnvelope(envelope => envelopes.push(envelope)));

			manager.dispatchServerAction(defaultChat, chatTurnStarted('turn-default', 'new request', startedAt));

			const chatUpdate = envelopes.find(envelope => envelope.action.type === ActionType.SessionChatUpdated);
			assert.deepStrictEqual({
				catalogModifiedAt: manager.getSessionState(sessionUri)?.chats.find(chat => chat.resource === defaultChat)?.modifiedAt,
				action: chatUpdate?.action,
			}, {
				catalogModifiedAt: startedAt,
				action: {
					type: ActionType.SessionChatUpdated,
					chat: defaultChat,
					changes: {
						status: SessionStatus.InProgress,
						activity: undefined,
						modifiedAt: startedAt,
					},
				},
			});
		});

		test('active-turn event and active-session count flip once per session across concurrent chats', () => {
			manager.createSession(makeSessionSummary());
			const defaultChat = buildDefaultChatUri(sessionUri);
			manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)), { title: 'Peer' });

			const turnEvents: boolean[] = [];
			disposables.add(manager.onDidChangeSessionActiveTurn(e => turnEvents.push(e.active)));

			manager.dispatchServerAction(defaultChat, chatTurnStarted('turn-default', 'a', '2025-01-01T00:00:00.000Z'));

			manager.dispatchServerAction(peerChat, chatTurnStarted('turn-peer', 'b', '2025-01-01T00:00:00.000Z'));
			const activeWhileBothRun = manager.rootState.activeSessions;

			manager.dispatchServerAction(defaultChat, chatTurnComplete('turn-default', 1000));
			const activeAfterFirstCompletes = manager.rootState.activeSessions;

			manager.dispatchServerAction(peerChat, chatTurnComplete('turn-peer', 1000));

			assert.deepStrictEqual(
				{
					turnEvents,
					activeWhileBothRun,
					activeAfterFirstCompletes,
					activeAfterBothComplete: manager.rootState.activeSessions,
				},
				{
					// Exactly one true (first chat starts) and one false (last chat ends).
					turnEvents: [true, false],
					activeWhileBothRun: 1,
					activeAfterFirstCompletes: 1,
					activeAfterBothComplete: 0,
				},
			);
		});

		test('session-status event captures every lifecycle transition without debouncing', () => {
			manager.createSession(makeSessionSummary());
			const defaultChat = buildDefaultChatUri(sessionUri);
			const statuses: SessionStatus[] = [];
			disposables.add(manager.onDidChangeSessionStatus(e => statuses.push(e.status & ~(SessionStatus.IsRead | SessionStatus.IsArchived))));

			manager.dispatchServerAction(defaultChat, chatTurnStarted('turn-default', 'a', '2025-01-01T00:00:00.000Z'));
			manager.dispatchServerAction(defaultChat, {
				type: ActionType.ChatInputRequested,
				request: withChatInputRequestPurpose({
					id: 'request',
					questions: [{ kind: ChatInputQuestionKind.Text, id: 'question', message: 'Continue?' }],
				}, ChatInputRequestPurpose.AskUser),
			});
			manager.dispatchServerAction(defaultChat, {
				type: ActionType.ChatInputCompleted,
				requestId: 'request',
				response: ChatInputResponseKind.Accept,
			});
			manager.dispatchServerAction(defaultChat, chatTurnComplete('turn-default', 1000));

			assert.deepStrictEqual(statuses, [
				SessionStatus.InProgress,
				SessionStatus.InputNeeded,
				SessionStatus.InProgress,
				SessionStatus.Idle,
			]);
		});

		test('removeChat clears a peer chat that is removed mid-turn', () => {
			manager.createSession(makeSessionSummary());
			const defaultChat = buildDefaultChatUri(sessionUri);
			manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)), { title: 'Peer' });

			const turnEvents: boolean[] = [];
			disposables.add(manager.onDidChangeSessionActiveTurn(e => turnEvents.push(e.active)));

			// Both the default chat and the peer chat start a concurrent turn.
			manager.dispatchServerAction(defaultChat, chatTurnStarted('turn-default', 'a', '2025-01-01T00:00:00.000Z'));
			manager.dispatchServerAction(peerChat, chatTurnStarted('turn-peer', 'b', '2025-01-01T00:00:00.000Z'));
			const activeWhileBothRun = manager.hasActiveTurn(sessionUri);

			// Removing the peer mid-turn must not strand it in the active set:
			// the session stays active because the default chat still streams.
			manager.removeChat(sessionUri, peerChat);
			const activeAfterPeerRemoved = manager.hasActiveTurn(sessionUri);

			// Completing the default chat is now enough to flip the session idle.
			manager.dispatchServerAction(defaultChat, chatTurnComplete('turn-default', 1000));

			assert.deepStrictEqual(
				{
					turnEvents,
					activeWhileBothRun,
					activeAfterPeerRemoved,
					activeAfterDefaultComplete: manager.hasActiveTurn(sessionUri),
					activeSessions: manager.rootState.activeSessions,
				},
				{
					turnEvents: [true, false],
					activeWhileBothRun: true,
					activeAfterPeerRemoved: true,
					activeAfterDefaultComplete: false,
					activeSessions: 0,
				},
			);
		});

		test('removeChat flips the session idle when the removed peer held the last active turn', () => {
			manager.createSession(makeSessionSummary());
			manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)), { title: 'Peer' });

			const turnEvents: boolean[] = [];
			disposables.add(manager.onDidChangeSessionActiveTurn(e => turnEvents.push(e.active)));

			// Only the peer chat has an active turn.
			manager.dispatchServerAction(peerChat, chatTurnStarted('turn-peer', 'b', '2025-01-01T00:00:00.000Z'));
			const activeWhilePeerRuns = manager.hasActiveTurn(sessionUri);

			// Removing that peer is the last active chat, so the session must
			// flip back to idle instead of staying permanently active.
			manager.removeChat(sessionUri, peerChat);

			assert.deepStrictEqual(
				{
					turnEvents,
					activeWhilePeerRuns,
					activeAfterPeerRemoved: manager.hasActiveTurn(sessionUri),
					activeSessions: manager.rootState.activeSessions,
				},
				{
					turnEvents: [true, false],
					activeWhilePeerRuns: true,
					activeAfterPeerRemoved: false,
					activeSessions: 0,
				},
			);
		});
	});

	// Characterization tests (task A3): pin down the *current* catalog behavior
	// — the default-chat pointer set up by `_ensureDefaultChat`, restored peer
	// resolution, and the rolled-up session summary produced by the
	// SessionSummaryNotifier — so the upcoming `providerData` change cannot
	// silently regress them.
	suite('catalog characterization (A3)', () => {
		const peerChat = buildChatUri(sessionUri, 'peer-1');

		test('_ensureDefaultChat seeds a single inheriting default chat and points defaultChat at it on createSession', () => {
			manager.createSession(makeSessionSummary());
			const state = manager.getSessionState(sessionUri);

			assert.deepStrictEqual(
				{
					defaultChat: state?.defaultChat,
					defaultChatIsDeterministic: state?.defaultChat === buildDefaultChatUri(sessionUri),
					chatResources: state?.chats.map(c => c.resource.toString()),
					// Empty title => the default chat inherits the session title for display.
					defaultChatTitle: state?.chats[0]?.title,
					defaultChatStatePresent: manager.getDefaultChatState(sessionUri) !== undefined,
				},
				{
					defaultChat: buildDefaultChatUri(sessionUri),
					defaultChatIsDeterministic: true,
					chatResources: [buildDefaultChatUri(sessionUri)],
					defaultChatTitle: '',
					defaultChatStatePresent: true,
				},
			);
		});

		test('_ensureDefaultChat seeds the default-chat pointer on restoreSession too', () => {
			const turns = [
				{
					id: 'turn-1',
					message: { text: 'hello', origin: { kind: MessageKind.User } },
					responseParts: [{ kind: ResponsePartKind.Markdown, id: 'p1', content: 'world' } satisfies MarkdownResponsePart],
					usage: undefined,
					state: TurnState.Complete,
				},
			];
			manager.restoreSession(makeSessionSummary(), turns, creationTimeChatStorageResource);
			const state = manager.getSessionState(sessionUri);

			assert.deepStrictEqual(
				{
					defaultChat: state?.defaultChat,
					chatResources: state?.chats.map(c => c.resource.toString()),
					defaultChatTurns: manager.getDefaultChatState(sessionUri)?.turns.length,
				},
				{
					defaultChat: buildDefaultChatUri(sessionUri),
					chatResources: [buildDefaultChatUri(sessionUri)],
					defaultChatTurns: 1,
				},
			);
		});

		test('registerRestoredChatSummary and resolveChatState hydrate a peer without dispatching SessionChatAdded', async () => {
			manager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);

			const envelopes: ActionEnvelope[] = [];
			disposables.add(manager.onDidEmitEnvelope(e => envelopes.push(e)));

			const turns = [
				{
					id: 'peer-turn-1',
					message: { text: 'restored', origin: { kind: MessageKind.User } },
					responseParts: [{ kind: ResponsePartKind.Markdown, id: 'p1', content: 'history' } satisfies MarkdownResponsePart],
					usage: undefined,
					state: TurnState.Complete,
				},
			];
			const draft = { text: 'work in progress', origin: { kind: MessageKind.User } };
			const modifiedAt = new Date(42_000).toISOString();
			manager.registerRestoredChatSummary(sessionUri, peerChat, {
				storageResource: creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)),
				title: 'Restored Peer',
				modifiedAt,
				draft,
				resolver: async () => ({ turns }),
			});
			const peerState = await manager.resolveChatState(peerChat);
			assert.deepStrictEqual(
				{
					chatResources: manager.getSessionState(sessionUri)?.chats.map(c => c.resource.toString()).sort(),
					restoredTitle: manager.getSessionState(sessionUri)?.chats.find(c => c.resource === peerChat)?.title,
					restoredModifiedAt: manager.getSessionState(sessionUri)?.chats.find(c => c.resource === peerChat)?.modifiedAt,
					peerTurns: peerState?.turns.length,
					peerDraft: peerState?.draft?.text,
					chatAddedEvents: envelopes.filter(e => e.action.type === ActionType.SessionChatAdded).length,
				},
				{
					chatResources: [buildDefaultChatUri(sessionUri), peerChat].sort(),
					restoredTitle: 'Restored Peer',
					restoredModifiedAt: modifiedAt,
					peerTurns: 1,
					peerDraft: 'work in progress',
					chatAddedEvents: 0,
				},
			);
		});

		test('refreshChatHistory preserves independent modified times in a multi-chat session', async () => {
			const sessionModifiedAt = new Date(60_000).toISOString();
			const peerModifiedAt = new Date(30_000).toISOString();
			manager.restoreSession({ ...makeSessionSummary(), modifiedAt: sessionModifiedAt }, [], creationTimeChatStorageResource);
			manager.registerRestoredChatSummary(sessionUri, peerChat, {
				storageResource: creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)),
				modifiedAt: peerModifiedAt,
				resolver: async () => ({ turns: [] }),
			});
			await manager.resolveChatState(peerChat);

			manager.refreshChatHistory(peerChat, [], [{
				id: 'restored-turn',
				message: { text: 'restored', origin: { kind: MessageKind.User } },
				responseParts: [],
				usage: undefined,
				state: TurnState.Complete,
			}]);

			assert.deepStrictEqual({
				sessionModifiedAt: manager.getSessionSummary(sessionUri)?.modifiedAt,
				peerModifiedAt: manager.getSessionState(sessionUri)?.chats.find(chat => chat.resource === peerChat)?.modifiedAt,
			}, {
				sessionModifiedAt,
				peerModifiedAt,
			});
		});

		test('refreshChatHistory preserves the chat modified time in a single-chat session', () => {
			const sessionModifiedAt = new Date(60_000).toISOString();
			const chatModifiedAt = new Date(30_000).toISOString();
			const defaultChat = buildDefaultChatUri(sessionUri);
			manager.restoreSession(
				{ ...makeSessionSummary(), modifiedAt: sessionModifiedAt },
				[],
				creationTimeChatStorageResource, { defaultChatModifiedAt: chatModifiedAt },
			);

			manager.refreshChatHistory(defaultChat, [], [{
				id: 'restored-turn',
				message: { text: 'restored', origin: { kind: MessageKind.User } },
				responseParts: [],
				usage: undefined,
				state: TurnState.Complete,
			}]);

			assert.deepStrictEqual({
				sessionModifiedAt: manager.getSessionSummary(sessionUri)?.modifiedAt,
				chatModifiedAt: manager.getSessionState(sessionUri)?.chats.find(chat => chat.resource === defaultChat)?.modifiedAt,
			}, {
				sessionModifiedAt,
				chatModifiedAt,
			});
		});

		test('registerRestoredChatSummary applies archived state to a listed peer', () => {
			const defaultChat = buildDefaultChatUri(sessionUri);
			const summary = {
				...makeSessionSummary(),
				chats: [
					{ resource: defaultChat, title: '' },
					{ resource: peerChat, title: 'Peer', status: SessionStatus.Idle | SessionStatus.IsRead },
				],
				defaultChat,
			};
			manager.restoreSession(summary, [], creationTimeChatStorageResource);

			manager.registerRestoredChatSummary(sessionUri, peerChat, {
				storageResource: creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)),
				archived: true,
				resolver: async () => ({ turns: [] }),
			});

			assert.strictEqual(
				manager.getSessionState(sessionUri)?.chats.find(chat => chat.resource === peerChat)?.status,
				SessionStatus.Idle | SessionStatus.IsRead | SessionStatus.IsArchived,
			);
		});

		test('resolveChatState coalesces restored peer resolution and atomically installs its state', async () => {
			manager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);

			let resolverCalls = 0;
			manager.registerRestoredChatSummary(sessionUri, peerChat, {
				storageResource: creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)),
				title: 'Restored Peer',
				draft: { text: 'work in progress', origin: { kind: MessageKind.User } },
				resolver: async () => {
					resolverCalls++;
					return {
						turns: [{
							id: 'peer-turn-1',
							message: { text: 'restored', origin: { kind: MessageKind.User } },
							responseParts: [],
							usage: undefined,
							state: TurnState.Complete,
						}],
					};
				},
			});
			const beforeHydration = {
				summary: manager.getSessionState(sessionUri)?.chats.find(c => c.resource === peerChat)?.title,
				state: manager.getChatState(peerChat),
			};
			const [first, second] = await Promise.all([
				manager.resolveChatState(peerChat),
				manager.resolveChatState(peerChat),
			]);
			const state = manager.getChatState(peerChat);

			assert.deepStrictEqual({
				beforeHydration,
				sameState: first === second,
				resolverCalls,
				afterHydration: state && { title: state.title, turns: state.turns.map(turn => turn.id), draft: state.draft?.text },
			}, {
				beforeHydration: { summary: 'Restored Peer', state: undefined },
				sameState: true,
				resolverCalls: 1,
				afterHydration: { title: 'Restored Peer', turns: ['peer-turn-1'], draft: 'work in progress' },
			});
		});

		test('resolveChatState retries failed restored peer resolution', async () => {
			manager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);
			let resolverCalls = 0;
			manager.registerRestoredChatSummary(sessionUri, peerChat, {
				storageResource: creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)),
				resolver: async () => {
					resolverCalls++;
					if (resolverCalls === 1) {
						throw new Error('history unavailable');
					}
					return { turns: [] };
				},
			});

			await assert.rejects(() => manager.resolveChatState(peerChat), /history unavailable/);
			const state = await manager.resolveChatState(peerChat);

			assert.deepStrictEqual({
				resolverCalls,
				state: state && { title: state.title, turns: state.turns.length },
			}, {
				resolverCalls: 2,
				state: { title: '', turns: 0 },
			});
		});

		test('uses the latest unresolved summary when resolving a restored peer chat', async () => {
			manager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);
			let resolveHistory!: (state: { turns: Turn[] }) => void;
			manager.registerRestoredChatSummary(sessionUri, peerChat, {
				storageResource: creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)),
				title: 'Original title',
				resolver: () => new Promise(resolve => { resolveHistory = resolve; }),
			});

			const resolving = manager.resolveChatState(peerChat);
			manager.updateChatTitle(sessionUri, peerChat, 'Updated title');
			resolveHistory({ turns: [] });
			const state = await resolving;

			assert.deepStrictEqual({
				catalogTitle: manager.getSessionState(sessionUri)?.chats.find(c => c.resource === peerChat)?.title,
				stateTitle: state?.title,
			}, {
				catalogTitle: 'Updated title',
				stateTitle: 'Updated title',
			});
		});

		test('invalidates a pending restored peer resolver before same-URI reuse', async () => {
			manager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);
			let resolveHistory!: (state: { turns: Turn[] }) => void;
			manager.registerRestoredChatSummary(sessionUri, peerChat, {
				storageResource: creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)),
				resolver: () => new Promise(resolve => { resolveHistory = resolve; }),
			});

			const resolving = manager.resolveChatState(peerChat);
			manager.removeChat(sessionUri, peerChat);
			manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)), { title: 'Replacement' });
			resolveHistory({ turns: [] });
			await assert.rejects(() => resolving, /invalidated/);

			assert.deepStrictEqual({
				replacement: manager.getChatState(peerChat) && { title: manager.getChatState(peerChat)?.title, turns: manager.getChatState(peerChat)?.turns.length },
			}, {
				replacement: { title: 'Replacement', turns: 0 },
			});
		});

		test('registerRestoredChatSummary does not replace an already-hydrated chat URI', async () => {
			manager.createSession(makeSessionSummary());
			manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)), { title: 'Peer' });

			let resolverCalls = 0;
			manager.registerRestoredChatSummary(sessionUri, peerChat, {
				storageResource: creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)),
				title: 'Ignored',
				resolver: async () => {
					resolverCalls++;
					return { turns: [] };
				},
			});
			await manager.resolveChatState(peerChat);

			assert.deepStrictEqual(
				{
					chatCount: manager.getSessionState(sessionUri)?.chats.length,
					title: manager.getSessionState(sessionUri)?.chats.find(c => c.resource === peerChat)?.title,
					peerTurns: manager.getChatState(peerChat)?.turns.length,
					resolverCalls,
				},
				{
					chatCount: 2,
					title: 'Peer',
					peerTurns: 0,
					resolverCalls: 0,
				},
			);
		});

		test('registerRestoredChatSummary does not register a peer for an unknown session', async () => {
			const summary = manager.registerRestoredChatSummary('copilot:/missing', peerChat, {
				storageResource: creationTimeChatStorageResource('copilot:/missing', peerChat, buildDefaultChatUri('copilot:/missing')),
				resolver: async () => ({ turns: [] }),
			});

			assert.deepStrictEqual({
				summary,
				state: await manager.resolveChatState(peerChat),
			}, {
				summary: undefined,
				state: undefined,
			});
		});

		test('SessionSummaryNotifier rolls a running peer chat up onto the session summary and emits one coalesced SessionSummaryChanged', () => {
			return runWithFakedTimers({ useFakeTimers: true }, async () => {
				manager.createSession(makeSessionSummary());
				manager.dispatchServerAction(sessionUri, { type: ActionType.SessionReady });
				manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)), { title: 'Peer' });

				const notifications: INotification[] = [];
				disposables.add(manager.onDidEmitNotification(n => notifications.push(n)));

				const summaryHasInProgress = () => ((manager.getSessionSummary(sessionUri)?.status ?? 0) & SessionStatus.InProgress) === SessionStatus.InProgress;
				const idleRollup = summaryHasInProgress();

				// Only the peer chat streams; the default chat stays idle.
				manager.dispatchServerAction(peerChat, chatTurnStarted('turn-peer', 'b', '2025-01-01T00:00:00.000Z'));
				const runningRollup = summaryHasInProgress();

				await new Promise(r => setTimeout(r, 150));

				const summaryChanges = notifications.filter(n => n.type === NotificationType.SessionSummaryChanged) as SessionSummaryChangedParams[];

				assert.deepStrictEqual(
					{
						idleRollup,
						runningRollup,
						summaryChangedCount: summaryChanges.length,
						notifiedStatusHasInProgress: ((summaryChanges[0]?.changes.status ?? 0) & SessionStatus.InProgress) === SessionStatus.InProgress,
						notifiedSession: summaryChanges[0]?.session,
					},
					{
						idleRollup: false,
						runningRollup: true,
						summaryChangedCount: 1,
						notifiedStatusHasInProgress: true,
						notifiedSession: sessionUri,
					},
				);
			});
		});

		test('session summaries preserve chat interactivity', () => {
			manager.createSession(makeSessionSummary());
			manager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)), {
				title: 'Hidden peer',
				interactivity: ChatInteractivity.Hidden,
			});

			assert.deepStrictEqual(manager.getSessionSummary(sessionUri)?.chats?.map(chat => ({
				resource: chat.resource,
				title: chat.title,
				interactivity: chat.interactivity,
				status: chat.status,
			})), [
				{ resource: sessionChatUri, title: 'Test', interactivity: undefined, status: SessionStatus.Idle },
				{ resource: peerChat, title: 'Hidden peer', interactivity: ChatInteractivity.Hidden, status: SessionStatus.Idle | SessionStatus.IsRead },
			]);
		});

		test('SessionSummaryNotifier provides the previous summary to internal observers', () => {
			return runWithFakedTimers({ useFakeTimers: true }, async () => {
				manager.createSession(makeSessionSummary());
				const initial = manager.getSessionSummary(sessionUri)!;
				const previous: SessionSummary[] = [];
				disposables.add(manager.onDidChangeSessionSummary(event => previous.push(event.previous)));

				manager.dispatchServerAction(sessionUri, { type: ActionType.SessionIsReadChanged, isRead: true });
				await timeout(150);
				const read = manager.getSessionSummary(sessionUri)!;
				manager.dispatchServerAction(sessionUri, { type: ActionType.SessionActivityChanged, activity: 'Running tool' });
				await timeout(150);

				assert.deepStrictEqual(previous, [initial, read]);
			});
		});

		test('SessionSummaryNotifier serializes activity clearing as null', () => {
			return runWithFakedTimers({ useFakeTimers: true }, async () => {
				manager.createSession(makeSessionSummary());

				const notifications: INotification[] = [];
				disposables.add(manager.onDidEmitNotification(notification => notifications.push(notification)));

				manager.dispatchServerAction(sessionUri, {
					type: ActionType.SessionActivityChanged,
					activity: 'Setting up workspace',
				});
				await new Promise(resolve => setTimeout(resolve, 150));
				manager.dispatchServerAction(sessionUri, {
					type: ActionType.SessionActivityChanged,
					activity: undefined,
				});
				await new Promise(resolve => setTimeout(resolve, 150));

				const summaryChanges = notifications
					.filter(notification => notification.type === NotificationType.SessionSummaryChanged)
					.map(notification => JSON.parse(JSON.stringify(notification)) as SessionSummaryChangedParams);
				assert.deepStrictEqual(summaryChanges.map(notification => notification.changes.activity), [
					'Setting up workspace',
					null,
				]);
			});
		});
	});

	// Exercises the opaque, agent-owned `providerData` blob supplied to restored
	// peer resolvers. The StateManager must pass through the authoritative value
	// without parsing it, including after updates and retries.
	suite('providerData (G-B1)', () => {
		const peerChat = buildChatUri(sessionUri, 'peer-1');
		const peerChat2 = buildChatUri(sessionUri, 'peer-2');

		test('passes initial providerData verbatim to a restored peer resolver', async () => {
			manager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);
			const blob = '{"sdkSessionId":"abc-123","model":{"id":"x\\"y"}}';
			let received: string | undefined;
			manager.registerRestoredChatSummary(sessionUri, peerChat, {
				storageResource: creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)),
				providerData: blob,
				resolver: async providerData => {
					received = providerData;
					return { turns: [] };
				},
			});

			await manager.resolveChatState(peerChat);

			assert.strictEqual(received, blob);
		});

		test('passes providerData updated before resolution to the resolver', async () => {
			manager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);
			let received: string | undefined;
			manager.registerRestoredChatSummary(sessionUri, peerChat, {
				storageResource: creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)),
				providerData: 'v1',
				resolver: async providerData => {
					received = providerData;
					return { turns: [] };
				},
			});
			manager.updateChatProviderData(peerChat, 'v2');

			await manager.resolveChatState(peerChat);

			assert.strictEqual(received, 'v2');
		});

		test('retries resolution with current providerData', async () => {
			manager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);
			const received: Array<string | undefined> = [];
			manager.registerRestoredChatSummary(sessionUri, peerChat, {
				storageResource: creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)),
				providerData: 'v1',
				resolver: async providerData => {
					received.push(providerData);
					if (received.length === 1) {
						throw new Error('materialization failed');
					}
					return { turns: [] };
				},
			});

			await assert.rejects(() => manager.resolveChatState(peerChat), /materialization failed/);
			manager.updateChatProviderData(peerChat, 'v2');
			await manager.resolveChatState(peerChat);

			assert.deepStrictEqual(received, ['v1', 'v2']);
		});

		test('removeChat prevents an unresolved peer resolver from observing stale providerData', async () => {
			manager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);
			let resolverCalls = 0;
			manager.registerRestoredChatSummary(sessionUri, peerChat, {
				storageResource: creationTimeChatStorageResource(sessionUri, peerChat, buildDefaultChatUri(sessionUri)),
				providerData: 'blob',
				resolver: async () => {
					resolverCalls++;
					return { turns: [] };
				},
			});
			manager.removeChat(sessionUri, peerChat);

			assert.deepStrictEqual({
				state: await manager.resolveChatState(peerChat),
				resolverCalls,
			}, {
				state: undefined,
				resolverCalls: 0,
			});
		});

		test('removeSession prevents unresolved peer resolvers from observing stale providerData', async () => {
			manager.restoreSession(makeSessionSummary(), [], creationTimeChatStorageResource);
			const resolverCalls: string[] = [];
			for (const chat of [peerChat, peerChat2]) {
				manager.registerRestoredChatSummary(sessionUri, chat, {
					storageResource: creationTimeChatStorageResource(sessionUri, chat, buildDefaultChatUri(sessionUri)),
					providerData: `blob-${chat}`,
					resolver: async () => {
						resolverCalls.push(chat);
						return { turns: [] };
					},
				});
			}
			manager.removeSession(sessionUri);

			assert.deepStrictEqual(
				{
					peer1: await manager.resolveChatState(peerChat),
					peer2: await manager.resolveChatState(peerChat2),
					resolverCalls,
				},
				{
					peer1: undefined,
					peer2: undefined,
					resolverCalls: [],
				},
			);
		});
	});
	suite('transferChats (Block 4)', () => {
		const target = URI.from({ scheme: 'copilot', path: '/target-session' }).toString();
		const targetDefault = buildDefaultChatUri(target);

		function setupTwoSessions() {
			manager.createSession(makeSessionSummary());
			manager.createSession(makeSessionSummary(target));
			const peer = buildChatUri(sessionUri, 'peer');
			const sub = buildChatUri(sessionUri, 'sub');
			const other = buildChatUri(target, 'other');
			manager.addChat(sessionUri, peer, creationTimeChatStorageResource(sessionUri, peer, sessionChatUri), { title: 'Peer' });
			manager.addChat(sessionUri, sub, creationTimeChatStorageResource(sessionUri, sub, sessionChatUri), { origin: { kind: ChatOriginKind.Tool, chat: peer, toolCallId: 'call' } });
			manager.addChat(target, other, creationTimeChatStorageResource(target, other, targetDefault), { title: 'Other' });
			return { peer, sub, other };
		}

		test('moves a running chat and its subagent in one synchronous step and keeps their state', () => {
			const { peer, sub, other } = setupTwoSessions();
			manager.dispatchServerAction(peer, chatTurnStarted('turn', 'Working', new Date(0).toISOString()));
			const envelopes: string[] = [];
			const owners: string[] = [];
			disposables.add(manager.onDidEmitEnvelope(envelope => envelopes.push(`${envelope.channel === sessionUri ? 'source' : envelope.channel === target ? 'target' : envelope.channel === ROOT_STATE_URI ? 'root' : 'other'} ${envelope.action.type}`)));
			disposables.add(manager.onDidChangeChatOwner(change => owners.push(`${change.chat === peer ? 'peer' : 'sub'} ${change.current === target}`)));
			const removalReasons: ChatRemovalReason[] = [];
			disposables.add(manager.onDidEmitEnvelope(envelope => {
				if (envelope.action.type === ActionType.SessionChatRemoved) {
					removalReasons.push(manager.chatRemovalReason(envelope.channel, envelope.action.chat));
				}
			}));

			manager.transferChats(URI.parse(sessionUri).toString(), target, [peer, sub], targetDefault);

			assert.deepStrictEqual({
				envelopes,
				owners,
				removalReasons,
				sourceChats: manager.getSessionState(sessionUri)?.chats.map(chat => chat.resource),
				targetChats: manager.getSessionState(target)?.chats.map(chat => chat.resource),
				chatOwners: [peer, sub].map(chat => manager.getChatOwner(chat)),
				activeTurn: manager.getChatState(peer)?.activeTurn?.id,
				subagentKeepsState: manager.getChatState(sub) !== undefined,
				sourceStatus: manager.getSessionState(sessionUri)!.status & SessionStatus.InProgress,
				targetStatus: manager.getSessionState(target)!.status & SessionStatus.InProgress,
			}, {
				// Each moved chat, its subagent included, then tells its own subscribers its new owner.
				envelopes: ['source session/chatRemoved', 'source session/chatRemoved', 'target session/chatAdded', 'target session/chatAdded', 'target session/chatsReordered', 'other chat/moved', 'other chat/moved', 'root root/activeSessionsChanged', 'root root/activeSessionsChanged'],
				owners: ['peer true', 'sub true'],
				removalReasons: [ChatRemovalReason.Moved, ChatRemovalReason.Moved],
				sourceChats: [sessionChatUri],
				targetChats: [targetDefault, peer, sub, other],
				chatOwners: [target, target],
				activeTurn: 'turn',
				subagentKeepsState: true,
				sourceStatus: 0,
				targetStatus: SessionStatus.InProgress,
			});
			// The source is no longer active; the target is.
			manager.dispatchServerAction(peer, chatTurnComplete('turn', 1));
			assert.strictEqual(manager.getSessionState(target)!.status & SessionStatus.InProgress, 0);
		});

		test('the owner of a recorded storage follows its chat and goes with it', () => {
			const { peer } = setupTwoSessions();
			const ownerOf = (storage: string) => manager.getChatOwnerByStorage(storage);

			const created = [ownerOf(peer), ownerOf(sessionUri)];
			manager.transferChats(sessionUri, target, [peer], undefined);
			const moved = ownerOf(peer);
			manager.removeChat(target, peer);
			const removed = ownerOf(peer);
			const readded = buildChatUri(target, 'readded');
			manager.addChat(target, peer, readded);
			const readdedOwners = [ownerOf(peer), ownerOf(readded)];
			manager.removeSession(target);

			assert.deepStrictEqual({ created, moved, removed, readdedOwners, evicted: ownerOf(readded) }, {
				created: [sessionUri, sessionUri],
				moved: target,
				removed: undefined,
				readdedOwners: [undefined, target],
				evicted: undefined,
			});
		});

		test('a chat is a moved chat only while it is outside the session it was created in, and not once deleted', () => {
			const { peer, sub } = setupTwoSessions();
			const origins = () => [peer, sub].map(chat => manager.getMovedChatOrigin(chat));

			manager.transferChats(sessionUri, target, [peer, sub], undefined);
			const moved = origins();
			manager.transferChats(target, sessionUri, [peer], undefined);
			const backHome = origins();
			manager.forgetMovedChatOrigins([sub]);

			assert.deepStrictEqual({ moved, backHome, deleted: origins() }, {
				moved: [sessionUri, sessionUri],
				backHome: [undefined, sessionUri],
				deleted: [undefined, undefined],
			});
		});

		test('moves a single-chat session under another: its running default chat and subagent live on there and the session ends', () => {
			manager.createSession({ ...makeSessionSummary(), title: 'Moved session' });
			manager.markSessionPersisted(sessionUri, { ...makeSessionSummary(), title: 'Moved session' });
			manager.createSession(makeSessionSummary(target));
			const sub = buildChatUri(sessionUri, 'sub');
			manager.addChat(sessionUri, sub, creationTimeChatStorageResource(sessionUri, sub, sessionChatUri), { origin: { kind: ChatOriginKind.Tool, chat: sessionChatUri, toolCallId: 'call' } });
			manager.dispatchServerAction(sessionChatUri, chatTurnStarted('turn', 'Working', new Date(0).toISOString()));
			const published: string[] = [];
			disposables.add(manager.onDidEmitEnvelope(envelope => published.push(`${envelope.channel === sessionUri ? 'source' : envelope.channel === target ? 'target' : 'other'} ${envelope.action.type}`)));
			disposables.add(manager.onDidEmitNotification(notification => published.push(`notification ${notification.type}`)));

			manager.transferSession(sessionUri, target, [sessionChatUri, sub], undefined, true);

			assert.deepStrictEqual({
				published: published.filter(entry => !entry.includes('activeSessionsChanged') && !entry.includes('chatUpdated') && !entry.includes('sessionSummaryChanged')),
				source: manager.getSessionState(sessionUri),
				targetChats: manager.getSessionState(target)?.chats.map(chat => [chat.resource, chat.title, chat.movable ?? false]),
				movable: manager.getChatState(sessionChatUri)?.movable,
				owners: [sessionChatUri, sub].map(chat => manager.getChatOwner(chat)),
				activeTurn: manager.getChatState(sessionChatUri)?.activeTurn?.id,
				origin: manager.getMovedChatOrigin(sessionChatUri),
				targetActive: manager.getSessionState(target)!.status & SessionStatus.InProgress,
			}, {
				// The former default chat is announced as the movable peer it is now; its own state follows once the target lists it.
				published: ['target session/chatAdded', 'target session/chatAdded', 'other chat/movableChanged', 'target session/chatsReordered', 'other chat/moved', 'other chat/moved', 'notification root/sessionRemoved'],
				source: undefined,
				targetChats: [[sessionChatUri, 'Moved session', true], [sub, '', false], [targetDefault, 'Test', false]],
				movable: true,
				owners: [target, target],
				activeTurn: 'turn',
				origin: sessionUri,
				targetActive: SessionStatus.InProgress,
			});
			assert.throws(() => manager.transferSession(target, sessionUri, [targetDefault], undefined, true), /both sessions must be loaded/);
		});

		/** Marks chats read or unread as clients do: a session is read once its last unread chat is. */
		function markChatsRead(read: readonly string[], unread: readonly string[]): void {
			for (const chat of unread) {
				manager.dispatchServerAction(chat, { type: ActionType.ChatIsReadChanged, isRead: false });
			}
			for (const chat of read) {
				manager.dispatchServerAction(chat, { type: ActionType.ChatIsReadChanged, isRead: true });
			}
		}

		function sessionsRead(sessions: Record<string, string>): Record<string, boolean> {
			return Object.fromEntries(Object.entries(sessions).map(([name, session]) => [name, isSessionStatusRead(manager.getSessionState(session)!.status)]));
		}

		function recordSessionReadChanges(sessions: Record<string, string>): string[] {
			const changes: string[] = [];
			disposables.add(manager.onDidEmitEnvelope(({ channel, action }) => {
				if (action.type === ActionType.SessionIsReadChanged) {
					changes.push(`${Object.entries(sessions).find(([, session]) => session === channel)?.[0] ?? channel} ${action.isRead}`);
				}
			}));
			return changes;
		}

		test('moving an unread chat makes the source read when its remaining counted chats are, and the destination unread', () => {
			const { peer, sub, other } = setupTwoSessions();
			const stays = buildChatUri(sessionUri, 'stays');
			manager.addChat(sessionUri, stays, creationTimeChatStorageResource(sessionUri, stays, sessionChatUri));
			const hidden = buildChatUri(sessionUri, 'hidden');
			manager.addChat(sessionUri, hidden, creationTimeChatStorageResource(sessionUri, hidden, sessionChatUri), { interactivity: ChatInteractivity.Hidden });
			// Neither the subagent moving along nor the hidden chat staying counts toward either session's read state.
			markChatsRead([sessionChatUri, stays, targetDefault, other], [peer, sub, hidden]);
			const sessions = { source: sessionUri, target };
			const before = sessionsRead(sessions);
			const changes = recordSessionReadChanges(sessions);

			manager.transferChats(sessionUri, target, [peer, sub], undefined);

			assert.deepStrictEqual({ before, after: sessionsRead(sessions), changes }, {
				before: { source: false, target: true },
				after: { source: true, target: false },
				changes: ['source true', 'target false'],
			});
		});

		test('sessions marked unread as a whole stay unread when a read chat moves out of one and into the other', () => {
			const { peer, sub, other } = setupTwoSessions();
			const stays = buildChatUri(sessionUri, 'stays');
			manager.addChat(sessionUri, stays, creationTimeChatStorageResource(sessionUri, stays, sessionChatUri));
			// The unread subagent moving along does not count: only read chats move.
			markChatsRead([sessionChatUri, stays, peer, targetDefault, other], [sub]);
			// Marked unread as a whole, as Mark as Unread does: the chats of a multi-chat session stay read.
			manager.dispatchServerAction(sessionUri, { type: ActionType.SessionIsReadChanged, isRead: false });
			manager.dispatchServerAction(target, { type: ActionType.SessionIsReadChanged, isRead: false });
			const sessions = { source: sessionUri, target };
			const before = sessionsRead(sessions);
			const changes = recordSessionReadChanges(sessions);

			manager.transferChats(sessionUri, target, [peer, sub], undefined);

			assert.deepStrictEqual({ before, after: sessionsRead(sessions), changes }, {
				before: { source: false, target: false },
				after: { source: false, target: false },
				changes: [],
			});
		});

		test('moving an unread session under another makes the destination unread; moving a read one leaves it alone', () => {
			manager.createSession(makeSessionSummary(target));
			const other = buildChatUri(target, 'other');
			manager.addChat(target, other, creationTimeChatStorageResource(target, other, targetDefault));
			const readSession = URI.from({ scheme: 'copilot', path: '/read-session' }).toString();
			const unreadSession = URI.from({ scheme: 'copilot', path: '/unread-session' }).toString();
			manager.createSession(makeSessionSummary(readSession));
			manager.createSession(makeSessionSummary(unreadSession));
			const readSub = buildChatUri(readSession, 'sub');
			manager.addChat(readSession, readSub, creationTimeChatStorageResource(readSession, readSub, buildDefaultChatUri(readSession)), { origin: { kind: ChatOriginKind.Tool, chat: buildDefaultChatUri(readSession), toolCallId: 'call' } });
			markChatsRead([targetDefault, other, buildDefaultChatUri(readSession)], [readSub, buildDefaultChatUri(unreadSession)]);
			const sessions = { target };
			const before = sessionsRead(sessions);
			const changes = recordSessionReadChanges(sessions);

			manager.transferSession(readSession, target, [buildDefaultChatUri(readSession), readSub], undefined, true);
			const afterReadSession = sessionsRead(sessions);
			manager.transferSession(unreadSession, target, [buildDefaultChatUri(unreadSession)], undefined, true);

			assert.deepStrictEqual({ before, afterReadSession, afterUnreadSession: sessionsRead(sessions), changes }, {
				before: { target: true },
				afterReadSession: { target: true },
				afterUnreadSession: { target: false },
				changes: ['target false'],
			});
		});

		test('promoting the only unread chat makes the source read when all its remaining counted chats are', () => {
			const { peer, sub } = setupTwoSessions();
			const stays = buildChatUri(sessionUri, 'stays');
			manager.addChat(sessionUri, stays, creationTimeChatStorageResource(sessionUri, stays, sessionChatUri));
			markChatsRead([sessionChatUri, stays], [peer, sub]);
			const sessions = { source: sessionUri };
			const before = sessionsRead(sessions);
			const changes = recordSessionReadChanges(sessions);

			manager.promoteChats(sessionUri, { ...makeSessionSummary(URI.from({ scheme: 'copilot', path: '/promoted' }).toString()), defaultChat: peer }, undefined, [peer, sub]);

			assert.deepStrictEqual({ before, after: sessionsRead(sessions), changes }, {
				before: { source: false },
				after: { source: true },
				changes: ['source true'],
			});
		});

		test('a session marked unread as a whole stays unread when a read chat is promoted out of it', () => {
			const { peer, sub } = setupTwoSessions();
			const stays = buildChatUri(sessionUri, 'stays');
			manager.addChat(sessionUri, stays, creationTimeChatStorageResource(sessionUri, stays, sessionChatUri));
			// The unread subagent promoted along does not count: only read chats leave.
			markChatsRead([sessionChatUri, stays, peer], [sub]);
			// Marked unread as a whole, as Mark as Unread does: the chats of a multi-chat session stay read.
			manager.dispatchServerAction(sessionUri, { type: ActionType.SessionIsReadChanged, isRead: false });
			const sessions = { source: sessionUri };
			const before = sessionsRead(sessions);
			const changes = recordSessionReadChanges(sessions);

			manager.promoteChats(sessionUri, { ...makeSessionSummary(URI.from({ scheme: 'copilot', path: '/promoted' }).toString()), defaultChat: peer }, undefined, [peer, sub]);

			assert.deepStrictEqual({ before, after: sessionsRead(sessions), changes }, {
				before: { source: false },
				after: { source: false },
				changes: [],
			});
		});

		test('places the chat first without an anchor and refuses the default chat or a foreign chat', () => {
			const { peer, other } = setupTwoSessions();
			assert.throws(() => manager.transferChats(sessionUri, target, [sessionChatUri], undefined), /default chat/);
			assert.throws(() => manager.transferChats(sessionUri, target, [other], undefined), /not a chat of/);
			assert.throws(() => manager.transferChats(sessionUri, target, [peer], buildChatUri(sessionUri, 'missing')), /not a chat of/);
			manager.transferChats(sessionUri, target, [peer], undefined);
			assert.deepStrictEqual(manager.getSessionState(target)?.chats.map(chat => chat.resource), [peer, targetDefault, other]);
		});

		test('announces a promoted session with its default chat not movable', () => {
			const { peer } = setupTwoSessions();
			manager.setChatMovable(peer, true);
			const promoted = URI.from({ scheme: 'copilot', path: '/promoted' }).toString();
			const announced: (boolean | undefined)[] = [];
			disposables.add(manager.onDidEmitNotification(notification => {
				if (notification.type === NotificationType.SessionAdded && notification.summary.resource === promoted) {
					announced.push(...(manager.getSessionState(promoted)?.chats.map(chat => chat.movable) ?? []));
				}
			}));
			manager.promoteChats(sessionUri, { ...makeSessionSummary(promoted), defaultChat: peer }, undefined, [peer]);
			assert.deepStrictEqual({ announced, defaultChat: manager.getSessionState(promoted)?.defaultChat }, { announced: [false], defaultChat: peer });
		});

		test('a promoted session is read exactly when the chats it takes are', () => {
			const { peer, sub } = setupTwoSessions();
			const unreadPeer = buildChatUri(sessionUri, 'unread-peer');
			manager.addChat(sessionUri, unreadPeer, creationTimeChatStorageResource(sessionUri, unreadPeer, sessionChatUri));
			manager.dispatchServerAction(unreadPeer, { type: ActionType.ChatIsReadChanged, isRead: false });
			// A tool chat taken along does not count toward its session's read state.
			manager.dispatchServerAction(sub, { type: ActionType.ChatIsReadChanged, isRead: false });
			const promoted = URI.from({ scheme: 'copilot', path: '/promoted' }).toString();
			const promotedUnread = URI.from({ scheme: 'copilot', path: '/promoted-unread' }).toString();
			const announced: Record<string, boolean> = {};
			disposables.add(manager.onDidEmitNotification(notification => {
				if (notification.type === NotificationType.SessionAdded) {
					announced[notification.summary.resource] = isSessionStatusRead(notification.summary.status);
				}
			}));

			manager.promoteChats(sessionUri, { ...makeSessionSummary(promoted), defaultChat: peer }, undefined, [peer, sub]);
			manager.promoteChats(sessionUri, { ...makeSessionSummary(promotedUnread), defaultChat: unreadPeer }, undefined, [unreadPeer]);

			assert.deepStrictEqual({
				announced,
				state: [promoted, promotedUnread].map(session => isSessionStatusRead(manager.getSessionState(session)!.status)),
			}, {
				announced: { [promoted]: true, [promotedUnread]: false },
				state: [true, false],
			});
		});

		test('a deleted chat is removed for good', () => {
			const { other } = setupTwoSessions();
			const removalReasons: ChatRemovalReason[] = [];
			disposables.add(manager.onDidEmitEnvelope(envelope => {
				if (envelope.action.type === ActionType.SessionChatRemoved) {
					removalReasons.push(manager.chatRemovalReason(envelope.channel, envelope.action.chat));
				}
			}));
			manager.removeChat(target, other);
			assert.deepStrictEqual(removalReasons, [ChatRemovalReason.Deleted]);
		});
	});
});

suite('Subagent URI helpers', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('buildSubagentSessionUri creates correct URI', () => {
		assert.strictEqual(
			buildSubagentSessionUri('copilot:/session-1', 'tc-1'),
			'copilot:/session-1/subagent/tc-1',
		);
	});

	test('buildSubagentSessionUri preserves parent URI path shape', () => {
		assert.strictEqual(
			buildSubagentSessionUri('copilot:/session-1//nested/../kept', 'tc-1'),
			'copilot:/session-1//nested/../kept/subagent/tc-1',
		);
	});

	test('parseSubagentSessionUri extracts parent and toolCallId', () => {
		const parsed = parseSubagentSessionUri('copilot:/session-1/subagent/tc-1');
		assert.deepStrictEqual(parsed && {
			parentSession: parsed.parentSession.toString(),
			toolCallId: parsed.toolCallId,
		}, {
			parentSession: 'copilot:/session-1',
			toolCallId: 'tc-1',
		});
	});

	test('parseSubagentSessionUri handles nested subagent URIs', () => {
		const parsed = parseSubagentSessionUri('copilot:/session-1/subagent/tc-1/subagent/tc-2');
		assert.deepStrictEqual(parsed && {
			parentSession: parsed.parentSession.toString(),
			toolCallId: parsed.toolCallId,
		}, {
			parentSession: 'copilot:/session-1/subagent/tc-1',
			toolCallId: 'tc-2',
		});
	});

	test('parses legacy Copilot subagent selections without treating opaque fragments as subagents', () => {
		const addresses = [
			'copilotcli:/parent#subagent%2Fcall-1',
			URI.from({ scheme: 'copilotcli', path: '/parent', fragment: 'subagent/call-2' }),
			'copilotcli:/parent/subagent/call-path#subagent/call-fragment',
			'copilotcli:/parent#peer-chat',
			'copilotcli:/parent#subagent/',
			'copilotcli://tenant/parent#subagent/call-1',
			'copilotcli:/parent?revision=1#subagent/call-1',
			'ahp-session:/parent#subagent/call-1',
			'conversation:/parent#subagent/call-1',
		];
		assert.deepStrictEqual(addresses.map(address => {
			const parsed = parseSubagentSessionUri(address);
			return parsed && { parent: parsed.parentSession.toString(), toolCallId: parsed.toolCallId };
		}), [
			{ parent: 'copilotcli:/parent', toolCallId: 'call-1' },
			{ parent: 'copilotcli:/parent', toolCallId: 'call-2' },
			{ parent: 'copilotcli:/parent#subagent%2Fcall-fragment', toolCallId: 'call-path' },
			undefined, undefined, undefined, undefined, undefined, undefined,
		]);
	});

	test('parseSubagentSessionUri returns undefined for non-subagent URIs', () => {
		assert.strictEqual(parseSubagentSessionUri('copilot:/session-1'), undefined);
	});

	test('isSubagentSession identifies subagent URIs', () => {
		assert.strictEqual(isSubagentSession('copilot:/session-1/subagent/tc-1'), true);
		assert.strictEqual(isSubagentSession('copilot:/session-1'), false);
	});

	test('buildSubagentSessionUriPrefix creates state manager prefix', () => {
		assert.strictEqual(
			buildSubagentSessionUriPrefix('copilot:/session-1'),
			'copilot:/session-1/subagent/',
		);
	});

	test('buildSubagentSessionUriPrefix preserves parent URI path shape', () => {
		assert.strictEqual(
			buildSubagentSessionUriPrefix('copilot:/session-1//nested/../kept'),
			'copilot:/session-1//nested/../kept/subagent/',
		);
	});

	suite('mergeSessionWithDefaultChat', () => {
		function makeSessionState(workingDirectory?: string): SessionState {
			return {
				provider: 'copilot',
				title: 'Session',
				status: SessionStatus.Idle,
				lifecycle: SessionLifecycle.Ready,
				activeClients: [],
				chats: [],
				workingDirectories: workingDirectory ? [workingDirectory] : undefined,
			};
		}

		function makeChatState(workingDirectory?: string): ChatState {
			return {
				resource: 'copilot:/test-session/chat/peer',
				title: 'Peer',
				status: SessionStatus.Idle,
				modifiedAt: new Date().toISOString(),
				workingDirectories: workingDirectory ? [workingDirectory] : undefined,
				turns: [],
			};
		}

		test('resolves the per-chat working directory override over the session default', () => {
			const merged = mergeSessionWithDefaultChat(
				makeSessionState('file:///session-wd'),
				makeChatState('file:///peer-worktree'),
			);
			assert.strictEqual(merged.workingDirectories?.[0], 'file:///peer-worktree');
		});

		test('falls back to the session working directory when the chat does not override it', () => {
			const merged = mergeSessionWithDefaultChat(
				makeSessionState('file:///session-wd'),
				makeChatState(undefined),
			);
			assert.strictEqual(merged.workingDirectories?.[0], 'file:///session-wd');
		});

		test('falls back to the session working directory when no chat state is hydrated', () => {
			const merged = mergeSessionWithDefaultChat(makeSessionState('file:///session-wd'), undefined);
			assert.strictEqual(merged.workingDirectories?.[0], 'file:///session-wd');
			assert.deepStrictEqual(merged.turns, []);
		});
	});

});

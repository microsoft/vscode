/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { constObservable, IObservable, observableValue } from '../../../../../base/common/observable.js';
import { extUri } from '../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { EditSources } from '../../../../../editor/common/textModelEditSource.js';
import { createTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { ICommandEvent, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { createPullRequestChatMeta, createPullRequestOperationMeta } from '../../../../../platform/agentHost/common/meta/agentPullRequestOperationMeta.js';
import { TestConfigurationService, TestExperimentConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { NullTelemetryServiceShape } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { TelemetryLevel } from '../../../../../platform/telemetry/common/telemetry.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IFileQuery, ISearchComplete, ISearchService } from '../../../../../workbench/services/search/common/search.js';
import { IAgentFeedbackService } from '../../../../../workbench/contrib/sessions/browser/agentFeedback.js';
import { ISessionsTasksService } from '../../../chat/browser/sessionsTasksService.js';
import { ChatInteractivity, IChat, ISession, ISessionFolder, ISessionWorkspace, SessionRepositoryKind, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { ISendRequestSentEvent, ISessionsChangeEvent, ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionChangeEvent, ISessionChangesetOperationInvokedEvent, ISessionsProvider } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { ISessionsPartService } from '../../../../../workbench/services/sessions/browser/sessionsPartService.js';
import { ISessionsProvidersService, SessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsWindowUsageService } from '../../../../services/sessions/browser/sessionsWindowUsageService.js';
import { SessionsTelemetryContribution, SessionWorkspacesExperimentTriggerContribution } from '../../browser/sessionsTelemetry.contribution.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { SESSIONS_WORKSPACES_ENABLED_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { IWorkbenchAssignmentService } from '../../../../../workbench/services/assignment/common/assignmentService.js';
import { EditorChatUsage } from '../../../../../workbench/contrib/chat/common/editorChatUsage.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../../workbench/services/chat/common/chatEntitlementService.js';
import { TestChatEntitlementService, TestLifecycleService } from '../../../../../workbench/test/common/workbenchTestServices.js';
import { focusedSessionHostServiceOf, ITestSessionWithChat, testGridPanes } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';

interface IRequestSentTelemetry {
	readonly isNewSession: boolean;
	readonly isNewChat: boolean;
	readonly visibleSessionsCount: number;
	readonly nonArchivedSessionListCount: number;
	readonly isolationKind: 'worktree' | 'folder';
	readonly totalAttachementCount: number;
	readonly attachmentKinds: string;
}

interface ISessionCountsTelemetry {
	readonly currentWorkspaceInProgress: number;
	readonly currentWorkspaceUnread: number;
	readonly currentWorkspaceWaitingForInput: number;
	readonly currentWorkspaceNotDone: number;
	readonly allWorkspacesInProgress: number;
	readonly allWorkspacesUnread: number;
	readonly allWorkspacesWaitingForInput: number;
	readonly allWorkspacesNotDone: number;
}

function isRequestSentTelemetry(data: unknown): data is IRequestSentTelemetry & ISessionCountsTelemetry {
	return typeof data === 'object'
		&& data !== null
		&& typeof Reflect.get(data, 'isNewSession') === 'boolean'
		&& typeof Reflect.get(data, 'isNewChat') === 'boolean'
		&& typeof Reflect.get(data, 'visibleSessionsCount') === 'number'
		&& typeof Reflect.get(data, 'nonArchivedSessionListCount') === 'number'
		&& (Reflect.get(data, 'isolationKind') === 'worktree' || Reflect.get(data, 'isolationKind') === 'folder')
		&& typeof Reflect.get(data, 'totalAttachementCount') === 'number'
		&& typeof Reflect.get(data, 'attachmentKinds') === 'string';
}

/** Records the treatment of each `experimentTrigger` event with the assignment context the event carries. */
class AssignmentContextTelemetryService extends TestExperimentTriggerTelemetryService {
	readonly sent: string[] = [];
	/** The assignment context the window's events carry. */
	assignmentContext = '';

	override publicLog2(eventName?: string, data?: object): void {
		const count = this.triggers.length;
		super.publicLog2(eventName, data);
		if (this.triggers.length > count) {
			this.sent.push(`${this.triggers[count]} with '${this.assignmentContext}'`);
		}
	}
}

class TestTelemetryService extends NullTelemetryServiceShape {
	readonly events: { name: string; copilotSku: unknown }[] = [];
	/** The Changes actions, with which changes they ran on and the session's number of repositories. */
	readonly changesActions: { name: string; scope: unknown; repositoryCount: unknown }[] = [];
	readonly requestSentEvents: IRequestSentTelemetry[] = [];
	readonly requestSentPayloads: unknown[] = [];
	readonly sessionCounts: ISessionCountsTelemetry[] = [];
	readonly sessionSummaries: unknown[] = [];
	readonly workspaceFileCounts: number[] = [];

	constructor(telemetryLevel: TelemetryLevel) {
		super();
		Object.defineProperty(this, 'telemetryLevel', { value: telemetryLevel });
	}

	override publicLog2(eventName?: string, data?: unknown): void {
		if (eventName && typeof data === 'object' && data !== null) {
			this.events.push({ name: eventName, copilotSku: Reflect.get(data, 'copilotSku') });
			if (Object.hasOwn(data, 'scope')) {
				this.changesActions.push({ name: eventName, scope: Reflect.get(data, 'scope'), repositoryCount: Reflect.get(data, 'repositoryCount') });
			}
		}
		if (eventName === 'agents/sessionSummary') {
			this.sessionSummaries.push(data);
		}
		if (eventName === 'agents/requestSent' && isRequestSentTelemetry(data)) {
			this.requestSentPayloads.push(data);
			const workspaceFileCount = Reflect.get(data, 'workspaceFileCount');
			if (typeof workspaceFileCount === 'number') {
				this.workspaceFileCounts.push(workspaceFileCount);
			}
			this.requestSentEvents.push({
				isNewSession: data.isNewSession,
				isNewChat: data.isNewChat,
				visibleSessionsCount: data.visibleSessionsCount,
				nonArchivedSessionListCount: data.nonArchivedSessionListCount,
				isolationKind: data.isolationKind,
				totalAttachementCount: data.totalAttachementCount,
				attachmentKinds: data.attachmentKinds,
			});
			this.sessionCounts.push({
				currentWorkspaceInProgress: data.currentWorkspaceInProgress,
				currentWorkspaceUnread: data.currentWorkspaceUnread,
				currentWorkspaceWaitingForInput: data.currentWorkspaceWaitingForInput,
				currentWorkspaceNotDone: data.currentWorkspaceNotDone,
				allWorkspacesInProgress: data.allWorkspacesInProgress,
				allWorkspacesUnread: data.allWorkspacesUnread,
				allWorkspacesWaitingForInput: data.allWorkspacesWaitingForInput,
				allWorkspacesNotDone: data.allWorkspacesNotDone,
			});
		}
	}
}

const chat = {
	resource: URI.parse('test:///chat'),
	createdAt: new Date(),
	workspace: constObservable(undefined),
	title: constObservable('Chat'),
	updatedAt: constObservable(new Date()),
	status: constObservable(SessionStatus.Completed),
	changes: constObservable([]),
	changesets: constObservable([]),
	checkpoints: constObservable(undefined),
	modelId: constObservable(undefined),
	modelSource: constObservable(undefined),
	mode: constObservable(undefined),
	isArchived: constObservable(false),
	isRead: constObservable(true),
	interactivity: constObservable(ChatInteractivity.Full),
	description: constObservable(undefined),
	lastTurnEnd: constObservable(undefined),
} satisfies IChat;

const session = {
	sessionId: 'session',
	providerId: 'test',
	resource: URI.parse('test:///session'),
	sessionType: 'test',
	harness: 'copilot',
	environment: 'local',
	application: constObservable({ id: 'vscode', label: 'VS Code' }),
	icon: Codicon.vm,
	createdAt: new Date(),
	workspace: constObservable(undefined),
	title: constObservable('Session'),
	updatedAt: constObservable(new Date()),
	status: constObservable(SessionStatus.Completed),
	modelId: constObservable(undefined),
	mode: constObservable(undefined),
	loading: constObservable(false),
	isArchived: constObservable(false),
	isRead: constObservable(true),
	description: constObservable(undefined),
	lastTurnEnd: constObservable(undefined),
	chats: constObservable([chat]),
	mainChat: constObservable(chat),
	capabilities: constObservable({ supportsMultipleChats: true }),
} satisfies ISession;

function createWorkspace(uri: URI, folders: ISessionFolder[] = []): ISessionWorkspace {
	return {
		uri,
		label: 'ws',
		icon: ThemeIcon.fromId('folder'),
		folders,
		requiresWorkspaceTrust: false,
		isVirtualWorkspace: false,
	};
}

const workspace = createWorkspace(URI.parse('file:///repo'));

const LIFECYCLE_EVENTS = new Set(['agents/requestSent', 'agents/sessionSummary', 'agents/sessionArchived']);

/** The emitted session action events, and the git and pull request counters of the first session summary. */
function gitActionTelemetry(telemetryService: TestTelemetryService) {
	const summary = telemetryService.sessionSummaries[0] as Record<string, unknown>;
	return {
		events: telemetryService.events.map(e => e.name).filter(name => !LIFECYCLE_EVENTS.has(name)),
		summary: {
			commit: summary.commit,
			commitAndSync: summary.commitAndSync,
			syncChanges: summary.syncChanges,
			mergeChanges: summary.mergeChanges,
			mergePullRequest: summary.mergePullRequest,
			createPullRequest: summary.createPullRequest,
			createDraftPullRequest: summary.createDraftPullRequest,
			hasUpdatePullRequest: Object.hasOwn(summary, 'updatePullRequest'),
		},
	};
}

/** Simulates folders with known file counts; any other folder is larger than every search limit, like a home folder. */
class TestFileCountSearchService extends mock<ISearchService>() {
	readonly requests: { folders: string[]; maxResults: number | undefined }[] = [];

	constructor(private readonly _fileCounts: ReadonlyMap<string, number> = new Map()) {
		super();
	}

	override async fileSearch(query: IFileQuery): Promise<ISearchComplete> {
		const folders = query.folderQueries.map(folderQuery => folderQuery.folder.path);
		this.requests.push({ folders, maxResults: query.maxResults });
		const available = folders.reduce((sum, folder) => sum + (this._fileCounts.get(folder) ?? 100_000), 0);
		const resultCount = Math.min(available, query.maxResults ?? available);
		const resource = URI.file('/file');
		return { results: Array.from({ length: resultCount }, () => ({ resource })), messages: [], limitHit: resultCount < available };
	}
}

suite('SessionsTelemetryContribution', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(sessions: readonly ISession[], activeSession?: IObservable<ITestSessionWithChat | undefined>, visibleSessions: readonly (ITestSessionWithChat | undefined)[] = [], options: { searchService?: ISearchService; telemetryLevel?: TelemetryLevel; chatEntitlementService?: IChatEntitlementService; providersService?: ISessionsProvidersService } = {}): { telemetryService: TestTelemetryService; storageService: InMemoryStorageService; onWillSendRequest: Emitter<ISession>; onDidSendRequest: Emitter<ISendRequestSentEvent>; onDidArchiveSession: Emitter<ISession>; onModelAdded: Emitter<ITextModel>; contribution: SessionsTelemetryContribution; onDidChangeSessions: Emitter<ISessionsChangeEvent>; onDidDeleteSession: Emitter<ISession>; onDidInvokeChangesetOperation: Emitter<ISessionChangesetOperationInvokedEvent>; onDidExecuteCommand: Emitter<ICommandEvent> } {
		const onWillSendRequest = disposables.add(new Emitter<ISession>());
		const onDidSendRequest = disposables.add(new Emitter<ISendRequestSentEvent>());
		const onDidArchiveSession = disposables.add(new Emitter<ISession>());
		const onModelAdded = disposables.add(new Emitter<ITextModel>());
		const onDidChangeSessions = disposables.add(new Emitter<ISessionsChangeEvent>());
		const onDidDeleteSession = disposables.add(new Emitter<ISession>());
		const onDidInvokeChangesetOperation = disposables.add(new Emitter<ISessionChangesetOperationInvokedEvent>());
		const onDidExecuteCommand = disposables.add(new Emitter<ICommandEvent>());
		const sessionsManagementService = new class extends mock<ISessionsManagementService>() {
			override readonly onWillSendRequest = onWillSendRequest.event;
			override readonly onDidSendRequest = onDidSendRequest.event;
			override readonly onDidArchiveSession = onDidArchiveSession.event;
			override readonly onDidUnarchiveSession = Event.None;
			override readonly onDidDeleteSession = onDidDeleteSession.event;
			override readonly onDidDeleteChat = Event.None;
			override readonly onDidRenameChat = Event.None;
			override readonly onDidRenameSession = Event.None;
			override readonly onDidChangeSessions = onDidChangeSessions.event;
			override readonly onDidInvokeChangesetOperation = onDidInvokeChangesetOperation.event;
			override getSessions(): ISession[] { return [...sessions]; }
			override getSession(resource: URI): ISession | undefined { return sessions.find(s => s.resource.toString() === resource.toString()); }
		}();
		const sessionsService = new class extends mock<ISessionsService>() {
			readonly gridShown = constObservable(visibleSessions);
			override readonly slotPanes = testGridPanes(this.gridShown);
			readonly activeSession = activeSession ?? constObservable(undefined);
			override readonly onDidToggleSessionStickiness = Event.None;
		}();
		const telemetryService = new TestTelemetryService(options.telemetryLevel ?? TelemetryLevel.NONE);
		const storageService = disposables.add(new InMemoryStorageService());
		const commandService = new class extends mock<ICommandService>() {
			override readonly onDidExecuteCommand = onDidExecuteCommand.event;
		}();
		const feedbackService = new class extends mock<IAgentFeedbackService>() {
			override readonly onDidAddFeedback = Event.None;
			override readonly onDidConvertFeedback = Event.None;
			override readonly onDidAddReply = Event.None;
			override readonly onDidSubmitFeedback = Event.None;
		}();
		const sessionsPartService = new class extends mock<ISessionsPartService>() {
			override readonly onDidToggleMaximizeSession = Event.None;
		}();
		const providersService = options.providersService ?? new class extends mock<ISessionsProvidersService>() {
			override readonly onDidChangeProviders = Event.None;
			override getProviders() { return []; }
		}();
		const tasksService = new class extends mock<ISessionsTasksService>() {
			override readonly onDidRunTask = Event.None;
			override async getAllTasks() { return []; }
		}();
		const modelService = new class extends mock<IModelService>() {
			override readonly onModelAdded = onModelAdded.event;
			override readonly onModelRemoved = Event.None;
			override getModels() { return []; }
		}();

		const contribution = disposables.add(new SessionsTelemetryContribution(
			sessionsManagementService,
			sessionsService,
			focusedSessionHostServiceOf(sessionsService.activeSession),
			telemetryService,
			new class extends mock<IUriIdentityService>() {
				override readonly extUri = extUri;
			}(),
			storageService,
			options.searchService ?? new class extends mock<ISearchService>() {
				override async fileSearch() { return { results: [], messages: [], limitHit: false }; }
			}(),
			new TestConfigurationService(),
			commandService,
			feedbackService,
			sessionsPartService,
			providersService,
			tasksService,
			modelService,
			new class extends mock<ISessionsWindowUsageService>() {
				override readonly hadPriorWindowOpen = false;
				override readonly windowOpenCount = 1;
			}(),
			options.chatEntitlementService ?? new TestChatEntitlementService(),
		));

		return { telemetryService, storageService, onWillSendRequest, onDidSendRequest, onDidArchiveSession, onModelAdded, onDidInvokeChangesetOperation, onDidExecuteCommand, contribution, onDidChangeSessions, onDidDeleteSession };
	}

	function registeredDisposableCount(contribution: SessionsTelemetryContribution): number {
		return (Reflect.get(Reflect.get(contribution, '_store'), '_toDispose') as Set<object>).size;
	}

	for (const doneReason of ['deletedRemotely', 'archivedRemotely'] as const) {
		test(`releases completed ${doneReason} timers while the window remains open`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			const { contribution, onDidSendRequest, onDidChangeSessions, telemetryService } = setup([]);
			const initial = registeredDisposableCount(contribution);

			for (let i = 0; i < 3; i++) {
				const current = { ...session, sessionId: `remote-${i}`, resource: URI.parse(`test:///remote-${i}`), isArchived: constObservable(doneReason === 'archivedRemotely') };
				onDidSendRequest.fire({ session: current, chat, isNewSession: true, isNewChat: true, options: { query: 'request' } });
				onDidChangeSessions.fire({
					added: [], removed: doneReason === 'deletedRemotely' ? [current] : [],
					changed: doneReason === 'archivedRemotely' ? [current] : [],
				});
				await timeout(101);

				assert.strictEqual(registeredDisposableCount(contribution), initial);
			}

			assert.deepStrictEqual(telemetryService.sessionSummaries.map(summary => Reflect.get(summary as object, 'doneReason')), [doneReason, doneReason, doneReason]);
		}));
	}

	test('releases the deferred timer after local deletion claims the summary', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const { contribution, onDidSendRequest, onDidChangeSessions, onDidDeleteSession, telemetryService } = setup([session]);
		const initial = registeredDisposableCount(contribution);
		onDidSendRequest.fire({ session, chat, isNewSession: true, isNewChat: true, options: { query: 'request' } });
		onDidChangeSessions.fire({ added: [], removed: [session], changed: [] });
		onDidDeleteSession.fire(session);

		await timeout(101);

		assert.deepStrictEqual({
			registrations: registeredDisposableCount(contribution),
			reasons: telemetryService.sessionSummaries.map(summary => Reflect.get(summary as object, 'doneReason')),
		}, { registrations: initial, reasons: ['deleted'] });
	}));

	test('cancels pending remote summaries when the telemetry contribution is disposed', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const { contribution, onDidSendRequest, onDidChangeSessions, telemetryService } = setup([session]);
		onDidSendRequest.fire({ session, chat, isNewSession: true, isNewChat: true, options: { query: 'request' } });
		onDidChangeSessions.fire({ added: [], removed: [session], changed: [] });

		contribution.dispose();
		await timeout(101);

		assert.deepStrictEqual(telemetryService.sessionSummaries, []);
	}));

	test('reconciles delayed sessions after a same-ID provider replacement', async () => {
		const providers = disposables.add(new SessionsProvidersService(disposables.add(new TestLifecycleService())));
		const original = new class extends mock<ISessionsProvider>() {
			override readonly id = session.providerId;
			override readonly order = 0;
			override readonly onDidChangeSessions = Event.None;
			override getSessions(): ISession[] { return []; }
		}();
		const registration = disposables.add(providers.registerProvider(original));
		const { telemetryService, onDidSendRequest } = setup([session], undefined, [], { providersService: providers });
		onDidSendRequest.fire({ session, chat, isNewSession: true, isNewChat: true, options: { query: 'new session' } });
		await timeout(0);
		const changed = disposables.add(new Emitter<ISessionChangeEvent>());
		let listed: ISession[] = [];
		const replacement = new class extends mock<ISessionsProvider>() {
			override readonly id = session.providerId;
			override readonly order = 0;
			override readonly onDidChangeSessions = changed.event;
			override getSessions(): ISession[] { return listed; }
		}();
		providers.batchProviderChanges(() => {
			registration.dispose();
			disposables.add(providers.registerProvider(replacement));
		});
		listed = [{ ...session, isArchived: constObservable(true) }];
		changed.fire({ added: listed, removed: [], changed: [] });
		await timeout(0);
		assert.deepStrictEqual(telemetryService.events.map(event => event.name), ['agents/requestSent', 'agents/sessionSummary']);
	});

	test('adds the action-time SKU to requests and the current SKU to lifecycle actions and summaries', async () => {
		const chatEntitlementService = new class extends mock<IChatEntitlementService>() {
			override entitlement = ChatEntitlement.Pro;
			override sku = 'copilot_for_individual_user';
		};
		const { telemetryService, onDidSendRequest, onDidArchiveSession } = setup([session], undefined, [], { chatEntitlementService });

		onDidSendRequest.fire({ session, chat, isNewSession: true, isNewChat: true, options: { query: 'new session' } });
		chatEntitlementService.sku = 'copilot_for_individual_user_pro';
		await timeout(0);
		onDidArchiveSession.fire(session);
		await timeout(0);
		chatEntitlementService.entitlement = ChatEntitlement.Unknown;
		onDidSendRequest.fire({ session, chat, isNewSession: false, isNewChat: false, options: { query: 'signed out' } });
		await timeout(0);
		chatEntitlementService.entitlement = ChatEntitlement.Unresolved;
		onDidSendRequest.fire({ session, chat, isNewSession: false, isNewChat: false, options: { query: 'resolving' } });
		await timeout(0);

		assert.deepStrictEqual(telemetryService.events, [
			{ name: 'agents/requestSent', copilotSku: 'copilot_for_individual_user' },
			{ name: 'agents/sessionSummary', copilotSku: 'copilot_for_individual_user_pro' },
			{ name: 'agents/sessionArchived', copilotSku: 'copilot_for_individual_user_pro' },
			{ name: 'agents/requestSent', copilotSku: 'signedOut' },
			{ name: 'agents/requestSent', copilotSku: 'unknown' },
		]);
	});

	test('logs requestSent for new sessions, new chats, and follow-up messages', async () => {
		const { telemetryService, onDidSendRequest } = setup([session]);

		onDidSendRequest.fire({ session, chat, isNewSession: true, isNewChat: true, options: { query: 'new session' } });
		onDidSendRequest.fire({ session, chat, isNewSession: false, isNewChat: true, options: { query: 'new chat' } });
		onDidSendRequest.fire({
			session,
			chat,
			isNewSession: false,
			isNewChat: false,
			options: {
				query: 'follow up',
				attachedContext: [{ kind: 'generic', id: 'context', name: 'Context', value: 'value' }],
			},
		});
		await Promise.resolve();

		assert.deepStrictEqual(telemetryService.requestSentEvents, [
			{ isNewSession: true, isNewChat: true, visibleSessionsCount: 0, nonArchivedSessionListCount: 1, isolationKind: 'folder', totalAttachementCount: 0, attachmentKinds: '{}' },
			{ isNewSession: false, isNewChat: true, visibleSessionsCount: 0, nonArchivedSessionListCount: 1, isolationKind: 'folder', totalAttachementCount: 0, attachmentKinds: '{}' },
			{ isNewSession: false, isNewChat: false, visibleSessionsCount: 0, nonArchivedSessionListCount: 1, isolationKind: 'folder', totalAttachementCount: 1, attachmentKinds: '{"generic":1}' },
		]);
	});

	test('preserves the anonymous SKU on requests, lifecycle actions, and summaries', async () => {
		const chatEntitlementService = new class extends mock<IChatEntitlementService>() {
			override entitlement = ChatEntitlement.Unknown;
			override anonymous = true;
			override sku = 'no_auth_limited_copilot';
		};
		const { telemetryService, onDidSendRequest, onDidArchiveSession } = setup([session], undefined, [], { chatEntitlementService });

		onDidSendRequest.fire({ session, chat, isNewSession: true, isNewChat: true, options: { query: 'anonymous session' } });
		await timeout(0);
		onDidArchiveSession.fire(session);
		await timeout(0);
		chatEntitlementService.anonymous = false;
		onDidSendRequest.fire({ session, chat, isNewSession: false, isNewChat: false, options: { query: 'signed out' } });
		await timeout(0);

		assert.deepStrictEqual(telemetryService.events, [
			{ name: 'agents/requestSent', copilotSku: 'no_auth_limited_copilot' },
			{ name: 'agents/sessionSummary', copilotSku: 'no_auth_limited_copilot' },
			{ name: 'agents/sessionArchived', copilotSku: 'no_auth_limited_copilot' },
			{ name: 'agents/requestSent', copilotSku: 'signedOut' },
		]);
	});

	test('requestSent says what the session works in: no folder, one folder, several folders, or a workspace file', async () => {
		const folder = (path: string): ISessionFolder => ({ root: URI.file(path), workingDirectory: URI.file(path), name: 'folder', description: undefined });
		const workspaces: Record<string, ISessionWorkspace | undefined> = {
			none: undefined,
			folder: createWorkspace(URI.file('/app'), [folder('/app')]),
			folders: createWorkspace(URI.file('/app'), [folder('/app'), folder('/docs')]),
			workspaceFile: { ...createWorkspace(URI.file('/app'), [folder('/app'), folder('/docs')]), workspaceConfig: { uri: URI.file('/ws/app.code-workspace'), name: 'app', folders: [URI.file('/app'), URI.file('/docs')] } },
		};
		const kinds: Record<string, unknown[]> = {};
		for (const [name, workspace] of Object.entries(workspaces)) {
			const sent = { ...session, workspace: constObservable(workspace) };
			const { telemetryService, onDidSendRequest } = setup([sent]);
			onDidSendRequest.fire({ session: sent, chat, isNewSession: true, isNewChat: true, options: { query: 'hi' } });
			await timeout(0);
			kinds[name] = telemetryService.requestSentPayloads.map(payload => Reflect.get(payload as object, 'workspaceKind'));
		}

		assert.deepStrictEqual(kinds, { none: ['none'], folder: ['folder'], folders: ['folders'], workspaceFile: ['workspaceFile'] });
	});

	test('the workspaces experiment triggers once as the Agents window starts, with its assignments, whether it turns workspaces on or off, unless the user configured them', async () => {
		const trigger = async (configurationService: TestConfigurationService, cached: boolean) => {
			const telemetryService = new AssignmentContextTelemetryService();
			const onDidRefetchAssignments = disposables.add(new Emitter<void>());
			let experiments = cached ? ['flight'] : [];
			telemetryService.assignmentContext = experiments.join(';');
			disposables.add(new SessionWorkspacesExperimentTriggerContribution(telemetryService, configurationService, upcastPartial<IWorkbenchAssignmentService>({
				getCurrentExperiments: async () => experiments,
				onDidRefetchAssignments: onDidRefetchAssignments.event,
			})));
			// As the assignment service, which tells about fetched assignments before their context reaches telemetry
			const fetch = async (fetched: string[]) => {
				experiments = fetched;
				onDidRefetchAssignments.fire();
				telemetryService.assignmentContext = fetched.join(';');
				await timeout(0);
				return [...telemetryService.sent];
			};
			await timeout(0);
			return {
				atStart: [...telemetryService.sent],
				fetchedNone: await fetch([]),
				fetched: await fetch(['flight']),
				fetchedAgain: await fetch(['flight']),
			};
		};

		const logged = ['config.sessions.workspaces.enabled with \'flight\''];
		assert.deepStrictEqual({
			on: await trigger(new TestExperimentConfigurationService({ [SESSIONS_WORKSPACES_ENABLED_SETTING]: true }), true),
			off: await trigger(new TestExperimentConfigurationService({ [SESSIONS_WORKSPACES_ENABLED_SETTING]: false }), true),
			notYetFetched: await trigger(new TestExperimentConfigurationService({ [SESSIONS_WORKSPACES_ENABLED_SETTING]: false }), false),
			configured: await trigger(new TestExperimentConfigurationService({}, { [SESSIONS_WORKSPACES_ENABLED_SETTING]: true }), true),
		}, {
			on: { atStart: logged, fetchedNone: logged, fetched: logged, fetchedAgain: logged },
			off: { atStart: logged, fetchedNone: logged, fetched: logged, fetchedAgain: logged },
			notYetFetched: { atStart: [], fetchedNone: [], fetched: logged, fetchedAgain: logged },
			configured: { atStart: [], fetchedNone: [], fetched: [], fetchedAgain: [] },
		});
	});

	test('requestSent includes editor usage without incrementing it for Agents messages', async () => {
		const { telemetryService, storageService, onDidSendRequest } = setup([session]);
		const usage = new EditorChatUsage(storageService);
		usage.recordSubmission('local', true, true, false, Date.now() - 5000);
		onDidSendRequest.fire({ session, chat, isNewSession: true, isNewChat: true, options: { query: 'agents message' } });
		await Promise.resolve();
		const payload = telemetryService.requestSentPayloads[0];
		assert.ok(payload && typeof payload === 'object');
		assert.deepStrictEqual(Object.fromEntries(Object.entries(payload).filter(([key]) => key.startsWith('editor'))), {
			editorSessionsByProvider: '{"local":1}',
			editorMessages: 1,
			editorMessagesWithOtherSessionInProgress: 1,
			editorMessagesWithOtherSessionInProgressAcrossWindows: 1,
			editorLastMessageSecondsAgo: 5,
		});
	});

	test('requestSent snapshots the non-archived Sessions list count independently of visible grid slots', async () => {
		const secondSessionArchived = observableValue('secondSessionArchived', false);
		const secondSession = { ...session, sessionId: 'second', resource: URI.parse('test:///second'), isArchived: secondSessionArchived };
		const archivedSession = { ...session, sessionId: 'archived', resource: URI.parse('test:///archived'), isArchived: constObservable(true) };
		const automationSession = { ...session, sessionId: 'automation', resource: URI.parse('test:///automation'), isAutomation: constObservable(true) };
		const visibleSession = upcastPartial<ITestSessionWithChat>(session);
		const { telemetryService, onDidSendRequest } = setup([session, secondSession, archivedSession, automationSession], undefined, [visibleSession]);

		onDidSendRequest.fire({ session, chat, isNewSession: true, isNewChat: true, options: { query: 'new session' } });
		secondSessionArchived.set(true, undefined);
		await Promise.resolve();

		assert.deepStrictEqual(telemetryService.requestSentEvents, [{
			isNewSession: true,
			isNewChat: true,
			visibleSessionsCount: 1,
			nonArchivedSessionListCount: 2,
			isolationKind: 'folder',
			totalAttachementCount: 0,
			attachmentKinds: '{}',
		}]);
	});

	test('requestSent uses the selected isolation for new sessions and workspace state otherwise', async () => {
		const root = URI.file('/repo');
		const workTreeUri = URI.file('/repo-worktree');
		const worktreeWorkspace = createWorkspace(root, [{
			root, workingDirectory: workTreeUri, name: 'repo', description: undefined,
			gitRepository: { uri: root, workTreeUri, baseBranchName: 'main', gitHubInfo: constObservable(undefined) },
		}]);
		const { telemetryService, onDidSendRequest } = setup([]);
		const cases: { workspace: ISessionWorkspace | undefined; newSessionConfig?: ISendRequestSentEvent['newSessionConfig']; isNewSession: boolean; isNewChat: boolean }[] = [
			{ workspace: undefined, newSessionConfig: { isolation: 'worktree', providerConfig: {} }, isNewSession: true, isNewChat: true },
			{ workspace, newSessionConfig: { isolation: 'worktree', providerConfig: {} }, isNewSession: true, isNewChat: true },
			{ workspace: worktreeWorkspace, newSessionConfig: { isolation: 'folder', providerConfig: {} }, isNewSession: true, isNewChat: true },
			{ workspace: undefined, isNewSession: true, isNewChat: true },
			{ workspace: worktreeWorkspace, isNewSession: true, isNewChat: true },
			{ workspace, newSessionConfig: { isolation: 'worktree', providerConfig: {} }, isNewSession: false, isNewChat: true },
			{ workspace: worktreeWorkspace, newSessionConfig: { isolation: 'folder', providerConfig: {} }, isNewSession: false, isNewChat: false },
			{ workspace: worktreeWorkspace, newSessionConfig: { providerConfig: {} }, isNewSession: true, isNewChat: true },
			{ workspace, newSessionConfig: { isolation: 'worktree', providerConfig: { isolation: 'folder', useWorktree: true } }, isNewSession: true, isNewChat: true },
			{ workspace, newSessionConfig: { providerConfig: { isolation: 'worktree' } }, isNewSession: true, isNewChat: true },
		];
		for (const [index, entry] of cases.entries()) {
			onDidSendRequest.fire({
				...entry,
				session: { ...session, sessionId: `session-${index}`, workspace: constObservable(entry.workspace) },
				chat,
				options: { query: 'hi' },
			});
			await timeout(0);
		}

		assert.deepStrictEqual(telemetryService.requestSentEvents.map(e => e.isolationKind), [
			'worktree', 'worktree', 'folder', 'folder', 'worktree', 'folder', 'worktree', 'worktree', 'worktree', 'folder',
		]);
	});

	test('requestSent does not emit raw configuration values', async () => {
		const withPrivateValues = setup([session]);
		const withoutPrivateValues = setup([session]);
		const event = { session, chat, isNewSession: true, isNewChat: true, options: { query: 'hi' } };
		withPrivateValues.onDidSendRequest.fire({ ...event, newSessionConfig: { isolation: 'worktree', providerConfig: { branch: 'private-branch', providerOption: { privateValue: 'secret' } } } });
		withoutPrivateValues.onDidSendRequest.fire({ ...event, newSessionConfig: { isolation: 'worktree', providerConfig: {} } });
		await Promise.resolve();

		assert.deepStrictEqual({
			payloads: withPrivateValues.telemetryService.requestSentPayloads,
			count: withPrivateValues.telemetryService.requestSentPayloads.length,
		}, {
			payloads: withoutPrivateValues.telemetryService.requestSentPayloads, count: 1,
		});
	});

	test('requestSent session counts exclude the session the request was sent to', async () => {
		// The anchor is reported by a fresh session object with in-progress
		// state, mirroring what a provider hands out right after a send.
		const anchor = { ...session, status: constObservable(SessionStatus.InProgress), isRead: constObservable(false), workspace: constObservable(workspace) };
		const listedAnchor = { ...anchor };
		const otherInSameWorkspace = { ...anchor, sessionId: 'other', resource: URI.parse('test:///other') };
		const otherWorkspaceSession = { ...anchor, sessionId: 'elsewhere', resource: URI.parse('test:///elsewhere'), workspace: constObservable(createWorkspace(URI.parse('file:///other-repo'))) };
		const { telemetryService, onDidSendRequest } = setup([listedAnchor, otherInSameWorkspace, otherWorkspaceSession]);

		onDidSendRequest.fire({ session: anchor, chat, isNewSession: false, isNewChat: false, options: { query: 'hi' } });
		await Promise.resolve();

		assert.deepStrictEqual(telemetryService.sessionCounts, [{
			currentWorkspaceInProgress: 1,
			currentWorkspaceUnread: 1,
			currentWorkspaceWaitingForInput: 0,
			currentWorkspaceNotDone: 1,
			allWorkspacesInProgress: 2,
			allWorkspacesUnread: 2,
			allWorkspacesWaitingForInput: 0,
			allWorkspacesNotDone: 2,
		}]);
	});

	test('workspace file count search is bounded and runs once per set of workspace folders', async () => {
		const searchService = new TestFileCountSearchService(new Map([['/project', 5]]));
		const homeFolder: ISessionFolder = { root: URI.file('/home'), workingDirectory: URI.file('/home'), name: 'home', description: undefined };
		const projectFolder: ISessionFolder = { root: URI.file('/project'), workingDirectory: URI.file('/project'), name: 'project', description: undefined };
		const home = { ...session, workspace: constObservable(createWorkspace(URI.file('/home'), [homeFolder])) };
		const otherHome = { ...home, sessionId: 'other-home', resource: URI.parse('test:///other-home') };
		const project = { ...session, sessionId: 'project', resource: URI.parse('test:///project'), workspace: constObservable(createWorkspace(URI.file('/project'), [projectFolder])) };
		// Same workspace URI after the session gained an additional folder.
		const projectAndHome = { ...project, workspace: constObservable(createWorkspace(URI.file('/project'), [projectFolder, homeFolder])) };
		const { telemetryService, onWillSendRequest, onDidSendRequest } = setup([home, otherHome, project], undefined, [], { searchService, telemetryLevel: TelemetryLevel.USAGE });

		for (const target of [home, home, otherHome, project, projectAndHome]) {
			onWillSendRequest.fire(target);
			onDidSendRequest.fire({ session: target, chat, isNewSession: false, isNewChat: false, options: { query: 'hi' } });
			await timeout(0);
		}

		assert.deepStrictEqual({ requests: searchService.requests, workspaceFileCounts: telemetryService.workspaceFileCounts }, {
			requests: [
				{ folders: ['/home'], maxResults: 20_000 },
				{ folders: ['/project'], maxResults: 20_000 },
				{ folders: ['/project'], maxResults: 20_000 },
				{ folders: ['/home'], maxResults: 19_995 },
			],
			workspaceFileCounts: [20_000, 20_000, 20_000, 5, 20_000],
		});
	});

	test('workspace file count is not computed without usage telemetry', async () => {
		const searchService = new TestFileCountSearchService();
		const homeFolder: ISessionFolder = { root: URI.file('/home'), workingDirectory: URI.file('/home'), name: 'home', description: undefined };
		const target = { ...session, workspace: constObservable(createWorkspace(URI.file('/home'), [homeFolder])) };
		const { telemetryService, onWillSendRequest, onDidSendRequest } = setup([target], undefined, [], { searchService, telemetryLevel: TelemetryLevel.ERROR });

		onWillSendRequest.fire(target);
		onDidSendRequest.fire({ session: target, chat, isNewSession: false, isNewChat: false, options: { query: 'hi' } });
		await timeout(0);

		assert.deepStrictEqual({ requests: searchService.requests, workspaceFileCounts: telemetryService.workspaceFileCounts }, {
			requests: [],
			workspaceFileCounts: [-1],
		});
	});

	test('sessionSummary counts characters and distinct files typed in the active session working directory only', () => {
		// A worktree session: the folder root is the shared checkout, the
		// working directory is the isolated worktree the session edits.
		const worktree = URI.file('/repo/worktree');
		const folder: ISessionFolder = { root: URI.file('/repo'), workingDirectory: worktree, name: 'repo', description: undefined };
		const tracked = { ...session, workspace: constObservable(createWorkspace(worktree, [folder])) };
		const { telemetryService, onDidSendRequest, onDidArchiveSession, onModelAdded } = setup([tracked], constObservable(upcastPartial<ITestSessionWithChat>(tracked)));
		onDidSendRequest.fire({ session: tracked, chat, isNewSession: true, isNewChat: true, options: { query: 'hi' } });

		const inWorktree = disposables.add(createTextModel('', null, undefined, URI.file('/repo/worktree/file.ts')));
		const alsoInWorktree = disposables.add(createTextModel('', null, undefined, URI.file('/repo/worktree/other.ts')));
		const outsideWorktree = disposables.add(createTextModel('', null, undefined, URI.file('/repo/file.ts')));
		onModelAdded.fire(inWorktree);
		onModelAdded.fire(alsoInWorktree);
		onModelAdded.fire(outsideWorktree);
		const typed = EditSources.cursor({ kind: 'type', detailedSource: 'keyboard' });
		inWorktree.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'abc' }], false, typed);
		inWorktree.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'de' }], false, typed);
		alsoInWorktree.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'fgh' }], false, typed);
		outsideWorktree.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'ignored' }], false, typed);
		inWorktree.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'pasted' }], false, EditSources.cursor({ kind: 'paste' }));

		onDidArchiveSession.fire(tracked);

		assert.deepStrictEqual(
			telemetryService.sessionSummaries.map(s => {
				const { typedCharacters, typedFileCount, folderCount } = s as { typedCharacters: number; typedFileCount: number; folderCount: number };
				return { typedCharacters, typedFileCount, folderCount };
			}),
			[{ typedCharacters: 8, typedFileCount: 2, folderCount: 1 }],
		);
	});

	test('typing is attributed to the session that was active while it happened', () => {
		const makeSession = (id: string, worktree: URI) => ({
			...session,
			sessionId: id,
			resource: URI.parse(`test:///${id}`),
			workspace: constObservable(createWorkspace(worktree, [{ root: URI.file('/repo'), workingDirectory: worktree, name: id, description: undefined }])),
		});
		const first = makeSession('first', URI.file('/repo/wt-first'));
		const second = makeSession('second', URI.file('/repo/wt-second'));
		const active = observableValue<ITestSessionWithChat | undefined>('active', upcastPartial<ITestSessionWithChat>(first));
		const { telemetryService, onDidSendRequest, onDidArchiveSession, onModelAdded } = setup([first, second], active);
		onDidSendRequest.fire({ session: first, chat, isNewSession: true, isNewChat: true, options: { query: 'hi' } });
		onDidSendRequest.fire({ session: second, chat, isNewSession: true, isNewChat: true, options: { query: 'hi' } });

		const firstFile = disposables.add(createTextModel('', null, undefined, URI.file('/repo/wt-first/file.ts')));
		const secondFile = disposables.add(createTextModel('', null, undefined, URI.file('/repo/wt-second/file.ts')));
		onModelAdded.fire(firstFile);
		onModelAdded.fire(secondFile);
		const typed = EditSources.cursor({ kind: 'type', detailedSource: 'keyboard' });

		// Typed while `first` was active, then the user switches before the
		// buffered characters would have been reported on their own.
		firstFile.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'abcde' }], false, typed);
		active.set(upcastPartial<ITestSessionWithChat>(second), undefined);
		secondFile.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'xyz' }], false, typed);

		onDidArchiveSession.fire(first);
		onDidArchiveSession.fire(second);

		assert.deepStrictEqual(telemetryService.sessionSummaries.map(s => (s as { typedCharacters: number }).typedCharacters), [5, 3]);
	});

	test('typing survives a flush while the session workspace is still hydrating', () => {
		// Providers resolve `ISession.workspace` asynchronously, so a flush can
		// land while it is still undefined. That typing must not be dropped.
		const worktree = URI.file('/repo/worktree');
		const workspace = observableValue<ISessionWorkspace | undefined>('workspace', undefined);
		const tracked = { ...session, workspace };
		const { telemetryService, storageService, onDidSendRequest, onDidArchiveSession, onModelAdded } = setup([tracked], constObservable(upcastPartial<ITestSessionWithChat>(tracked)));
		onDidSendRequest.fire({ session: tracked, chat, isNewSession: true, isNewChat: true, options: { query: 'hi' } });

		const file = disposables.add(createTextModel('', null, undefined, URI.file('/repo/worktree/file.ts')));
		onModelAdded.fire(file);
		file.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'abcde' }], false, EditSources.cursor({ kind: 'type', detailedSource: 'keyboard' }));

		// A save-triggered flush arrives before the workspace resolves.
		void storageService.flush();
		workspace.set(createWorkspace(worktree, [{ root: URI.file('/repo'), workingDirectory: worktree, name: 'repo', description: undefined }]), undefined);

		onDidArchiveSession.fire(tracked);

		assert.deepStrictEqual(telemetryService.sessionSummaries.map(s => (s as { typedCharacters: number }).typedCharacters), [5]);
	});

	test('counts invoked changeset operations by what they do: local merge apart from pull request merge, draft from ready pull requests', async () => {
		const { telemetryService, onDidInvokeChangesetOperation, onDidArchiveSession } = setup([session]);
		const invoke = (operationId: string, metadata?: Record<string, unknown>) => onDidInvokeChangesetOperation.fire({ session, operationId, metadata });

		invoke('commit');
		invoke('sync');
		invoke('merge');
		invoke('pr-merge');
		// Create PR form, submitted ready and as draft, and the operation of hosts without the form.
		invoke('create-pr', createPullRequestOperationMeta({ title: 'Ready', description: '', draft: false, agentMerge: false }));
		invoke('create-pr', createPullRequestOperationMeta({ title: 'Draft', description: '', draft: true, agentMerge: false }));
		invoke('create-pr');
		// Variants still advertised by older hosts.
		invoke('create-pr-auto-squash');
		invoke('create-pr-agent-merge');
		invoke('create-draft-pr');
		invoke('create-draft-pr-agent-merge');
		// Operations without a counter.
		invoke('checkout');
		invoke('pr-mark-ready');
		invoke('pr-enable-auto-merge');
		await timeout(0);
		onDidArchiveSession.fire(session);
		await timeout(0);

		assert.deepStrictEqual(gitActionTelemetry(telemetryService), {
			events: [
				'agents/commit',
				'agents/syncChanges',
				'agents/mergeChanges',
				'agents/mergePullRequest',
				'agents/createPullRequest',
				'agents/createDraftPullRequest',
				'agents/createPullRequest',
				'agents/createPullRequest',
				'agents/createPullRequest',
				'agents/createDraftPullRequest',
				'agents/createDraftPullRequest',
			],
			summary: { commit: 1, commitAndSync: 0, syncChanges: 1, mergeChanges: 1, mergePullRequest: 1, createPullRequest: 4, createDraftPullRequest: 3, hasUpdatePullRequest: false },
		});
	});

	test('counts the Create PR form sent to chat as creating a ready or draft pull request', async () => {
		const { telemetryService, onDidSendRequest, onDidArchiveSession } = setup([session]);
		const send = (metadata?: Record<string, unknown>) => onDidSendRequest.fire({ session, chat, isNewSession: false, isNewChat: false, options: { query: 'Create a pull request', metadata } });

		send(createPullRequestChatMeta({ draft: false, agentMerge: false }));
		send(createPullRequestChatMeta({ draft: true, agentMerge: false }));
		send({ unrelated: true });
		send();
		await timeout(0);
		onDidArchiveSession.fire(session);
		await timeout(0);

		assert.deepStrictEqual(gitActionTelemetry(telemetryService), {
			events: ['agents/createPullRequest', 'agents/createDraftPullRequest'],
			summary: { commit: 0, commitAndSync: 0, syncChanges: 0, mergeChanges: 0, mergePullRequest: 0, createPullRequest: 1, createDraftPullRequest: 1, hasUpdatePullRequest: false },
		});
	});

	test('counts Copilot CLI git and pull request commands but no longer the hidden agent host skill buttons', async () => {
		const { telemetryService, onDidExecuteCommand, onDidArchiveSession } = setup([session]);

		for (const commandId of [
			'github.copilot.sessions.commit',
			'github.copilot.sessions.commitAndSync',
			'github.copilot.sessions.sync',
			'github.copilot.chat.mergeCopilotCLIAgentSessionChanges.merge',
			'github.copilot.chat.mergeCopilotCLIAgentSessionChanges.mergeAndSync',
			'github.copilot.chat.createPullRequestCopilotCLIAgentSession.createPR',
			'github.copilot.chat.createDraftPullRequestCopilotCLIAgentSession.createDraftPR',
			'workbench.action.agentSessions.runSkill.createPR',
			'workbench.action.agentSessions.runSkill.createDraftPR',
			'workbench.action.agentSessions.runSkill.updatePR',
			'workbench.action.agentSessions.runSkill.merge',
		]) {
			onDidExecuteCommand.fire({ commandId, args: [session.resource] });
		}
		await timeout(0);
		onDidArchiveSession.fire(session);
		await timeout(0);

		assert.deepStrictEqual(gitActionTelemetry(telemetryService), {
			events: [
				'agents/commit',
				'agents/commitAndSync',
				'agents/syncChanges',
				'agents/mergeChanges',
				'agents/mergeChanges',
				'agents/createPullRequest',
				'agents/createDraftPullRequest',
			],
			summary: { commit: 1, commitAndSync: 1, syncChanges: 1, mergeChanges: 2, mergePullRequest: 0, createPullRequest: 1, createDraftPullRequest: 1, hasUpdatePullRequest: false },
		});
	});

	test('reports which changes a Changes action ran on, and the session\'s number of repositories', async () => {
		const folder = (path: string, isRepository: boolean): ISessionFolder => ({
			root: URI.file(path),
			workingDirectory: URI.file(path),
			name: path,
			description: undefined,
			gitRepository: isRepository ? { uri: URI.file(path), workTreeUri: undefined, baseBranchName: 'main', gitHubInfo: constObservable(undefined) } : undefined,
		});
		// An agent host session reports its repositories: its folder's own and one in a subfolder
		const agentHostSession = {
			...session,
			sessionId: 'agentHost',
			resource: URI.parse('test:///agentHost'),
			workspace: constObservable<ISessionWorkspace>({
				...createWorkspace(URI.file('/mono'), [folder('/mono', true)]),
				repositories: [
					{ root: URI.file('/mono'), folder: URI.file('/mono'), kind: SessionRepositoryKind.Folder },
					{ root: URI.file('/mono/lib'), folder: URI.file('/mono'), kind: SessionRepositoryKind.Nested },
				],
			}),
		};
		// A folder whose Git information says it is not a repository
		const notARepository = (path: string): ISessionFolder => {
			const base = folder(path, true);
			return { ...base, gitRepository: { ...base.gitRepository!, isRepository: constObservable(false) } };
		};
		// A Copilot CLI session does not: its folders that are a repository count
		const cliSession = { ...session, sessionId: 'cli', resource: URI.parse('test:///cli'), workspace: constObservable(createWorkspace(URI.file('/app'), [folder('/app', true), folder('/notes', false), notARepository('/scratch')])) };
		const { telemetryService, onDidInvokeChangesetOperation, onDidExecuteCommand, onDidSendRequest } = setup([agentHostSession, cliSession]);

		onDidInvokeChangesetOperation.fire({ session: agentHostSession, operationId: 'commit', isRepositoryChangeset: true });
		onDidInvokeChangesetOperation.fire({ session: agentHostSession, operationId: 'sync' });
		onDidExecuteCommand.fire({ commandId: 'github.copilot.sessions.commit', args: [cliSession.resource] });
		onDidSendRequest.fire({ session: agentHostSession, chat, isNewSession: false, isNewChat: false, options: { query: 'Create a pull request', metadata: createPullRequestChatMeta({ draft: false, agentMerge: false }) } });
		await timeout(0);

		assert.deepStrictEqual(telemetryService.changesActions, [
			{ name: 'agents/commit', scope: 'oneRepository', repositoryCount: 2 },
			{ name: 'agents/syncChanges', scope: 'allRepositories', repositoryCount: 2 },
			{ name: 'agents/commit', scope: 'allRepositories', repositoryCount: 1 },
			{ name: 'agents/createPullRequest', scope: 'unknown', repositoryCount: 2 },
		]);
	});
});

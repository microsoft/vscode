/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Schemas } from '../../../../../../base/common/network.js';
import { URI } from '../../../../../../base/common/uri.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { constObservable, derived, ISettableObservable, observableValue } from '../../../../../../base/common/observable.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { ITextModel } from '../../../../../../editor/common/model.js';
import { IModelService } from '../../../../../../editor/common/services/model.js';
import { createTextModel } from '../../../../../../editor/test/common/testTextModel.js';
import { FileOperationError, FileOperationResult, IFileService, IFileStatWithPartialMetadata } from '../../../../../../platform/files/common/files.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { AgentFeedbackService, shouldIncludeRawPRReviewComments } from '../../../browser/agentFeedback/agentFeedbackService.js';
import { AGENT_FEEDBACK_NEW_SESSION_RESOURCE, IAgentFeedbackService } from '../../../browser/agentFeedback.js';
import { AgentFeedbackKind, AgentFeedbackState } from '../../../browser/agentFeedbackModel.js';
import { getSessionEditorComments } from '../../../browser/agentFeedback/sessionEditorComments.js';
import { IChatEditingService } from '../../../../chat/common/editing/chatEditingService.js';
import { IChatWidget, IChatWidgetService, IChatAcceptInputOptions, IChatWidgetViewModelChangeEvent } from '../../../../chat/browser/chat.js';
import { IAgentFeedbackVariableEntry } from '../../../../chat/common/attachments/chatVariableEntries.js';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { ChatRequestQueueKind, ResponseModelState } from '../../../../chat/common/chatService/chatService.js';
import { IChatResponseModel } from '../../../../chat/common/model/chatModel.js';
import { IEditorService, IVisibleEditorsChangeEvent } from '../../../../../services/editor/common/editorService.js';
import { ISendRequestOptions, ISessionsChangeEvent, ISessionsManagementService } from '../../../common/sessionsManagement.js';
import { ISessionsService } from '../../../browser/sessionsService.js';
import { ISessionGridPane } from '../../../../../services/sessions/browser/sessionGridPane.js';
import { whenChatWidgetForSession } from '../../../browser/chat/chatWidgetUtils.js';
import { ChatOriginKind, IChat, ISession, ISessionFileChange, SessionStatus } from '../../../../../services/sessions/common/session.js';
import { ISessionsProvidersChangeEvent, ISessionsProvidersService } from '../../../browser/sessionsProvidersService.js';
import { ISessionsProvider } from '../../../common/sessionsProvider.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../common/agentHostSessionsProvider.js';
import { ITestSessionWithChat, stubFocusedSessionHostFromSessionsService } from '../sessionHostTestUtils.js';

function stubFeedbackFiles(instantiationService: TestInstantiationService): void {
	instantiationService.stub(IFileService, new class extends mock<IFileService>() {
		override onDidFilesChange = Event.None;
		override hasProvider(): boolean { return false; }
	});
	instantiationService.stub(IModelService, new class extends mock<IModelService>() {
		override getModel(): ITextModel | null { return null; }
	});
}

function r(startLine: number, endLine: number = startLine): Range {
	return new Range(startLine, 1, endLine, 1);
}

function feedbackSummary(items: readonly { resourceUri: URI; range: { startLineNumber: number } }[]): string[] {
	return items.map(f => `${f.resourceUri.path}:${f.range.startLineNumber}`);
}

suite('AgentFeedbackService - PR review authority', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('includes raw PR comments until Agent Host feedback has loaded', () => {
		let loaded = false;
		const service = new class extends mock<IAgentFeedbackService>() {
			override isAgentHostSession(): boolean { return true; }
			override hasLoadedFeedback(): boolean { return loaded; }
		}();
		const session = URI.parse('vscode-agent-session://test/session');

		const beforeLoad = shouldIncludeRawPRReviewComments(service, session);
		loaded = true;

		assert.deepStrictEqual({
			beforeLoad,
			afterLoad: shouldIncludeRawPRReviewComments(service, session),
		}, {
			beforeLoad: true,
			afterLoad: false,
		});
	});
});

suite('AgentFeedbackService - Ordering', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let service: IAgentFeedbackService;
	let session: URI;
	let fileA: URI;
	let fileB: URI;
	let fileC: URI;
	let onDidDeleteSession: Emitter<ISession>;

	setup(() => {
		const instantiationService = store.add(new TestInstantiationService());
		stubFeedbackFiles(instantiationService);
		onDidDeleteSession = store.add(new Emitter<ISession>());

		instantiationService.stub(IChatEditingService, new class extends mock<IChatEditingService>() {
			override editingSessionsObs = constObservable([]);
		});
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		instantiationService.stub(IEditorService, new class extends mock<IEditorService>() {
			override onDidVisibleEditorsChange = Event.None;
			override visibleEditorPanes = [];
			override openEditor(..._args: unknown[]): Promise<undefined> { return Promise.resolve(undefined); }
		});
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override onDidDeleteSession = onDidDeleteSession.event;
			override onDidChangeSessions = Event.None;
			override getSession(_resource: URI) { return undefined; }
		});
		instantiationService.stub(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() {
			override onDidChangeProviders = Event.None;
		});
		instantiationService.stub(ISessionsService, { activeSession: observableValue<ITestSessionWithChat | undefined>('activeSession', undefined) } as unknown as ISessionsService);
		stubFocusedSessionHostFromSessionsService(instantiationService);

		service = store.add(instantiationService.createInstance(AgentFeedbackService));
		session = URI.parse('test://session/1');
		fileA = URI.parse('file:///a.ts');
		fileB = URI.parse('file:///b.ts');
		fileC = URI.parse('file:///c.ts');
	});

	test('single file - items sorted by line number', () => {
		service.addFeedback(session, fileA, r(20), 'line 20');
		service.addFeedback(session, fileA, r(5), 'line 5');
		service.addFeedback(session, fileA, r(10), 'line 10');

		assert.deepStrictEqual(feedbackSummary(service.getFeedback(session)), [
			'/a.ts:5',
			'/a.ts:10',
			'/a.ts:20',
		]);
	});

	test('multiple files - files ordered by recency, items within file sorted by line', () => {
		service.addFeedback(session, fileA, r(10), 'A:10');
		service.addFeedback(session, fileA, r(5), 'A:5');
		service.addFeedback(session, fileB, r(20), 'B:20');
		service.addFeedback(session, fileB, r(3), 'B:3');

		assert.deepStrictEqual(feedbackSummary(service.getFeedback(session)), [
			'/a.ts:5',
			'/a.ts:10',
			'/b.ts:3',
			'/b.ts:20',
		]);
	});

	test('new file appended to end', () => {
		service.addFeedback(session, fileA, r(1), 'A:1');
		service.addFeedback(session, fileB, r(1), 'B:1');
		service.addFeedback(session, fileC, r(1), 'C:1');

		assert.deepStrictEqual(feedbackSummary(service.getFeedback(session)), [
			'/a.ts:1',
			'/b.ts:1',
			'/c.ts:1',
		]);
	});

	test('adding to existing file does not change file ordering', () => {
		service.addFeedback(session, fileA, r(10), 'A:10');
		service.addFeedback(session, fileB, r(10), 'B:10');
		// Add more feedback to fileA — should stay before fileB
		service.addFeedback(session, fileA, r(5), 'A:5');
		service.addFeedback(session, fileA, r(20), 'A:20');

		assert.deepStrictEqual(feedbackSummary(service.getFeedback(session)), [
			'/a.ts:5',
			'/a.ts:10',
			'/a.ts:20',
			'/b.ts:10',
		]);
	});

	test('interleaved adds across files maintain file recency and line sort', () => {
		service.addFeedback(session, fileA, r(30), 'A:30');
		service.addFeedback(session, fileB, r(50), 'B:50');
		service.addFeedback(session, fileA, r(10), 'A:10');
		service.addFeedback(session, fileC, r(1), 'C:1');
		service.addFeedback(session, fileB, r(5), 'B:5');
		service.addFeedback(session, fileA, r(20), 'A:20');

		assert.deepStrictEqual(feedbackSummary(service.getFeedback(session)), [
			'/a.ts:10',
			'/a.ts:20',
			'/a.ts:30',
			'/b.ts:5',
			'/b.ts:50',
			'/c.ts:1',
		]);
	});

	test('navigation follows sorted order', () => {
		service.addFeedback(session, fileA, r(20), 'A:20');
		service.addFeedback(session, fileB, r(10), 'B:10');
		service.addFeedback(session, fileA, r(5), 'A:5');

		// Expected order: A:5, A:20, B:10
		const first = service.getNextFeedback(session, true)!;
		assert.strictEqual(first.resourceUri.path, '/a.ts');
		assert.strictEqual(first.range.startLineNumber, 5);

		const second = service.getNextFeedback(session, true)!;
		assert.strictEqual(second.resourceUri.path, '/a.ts');
		assert.strictEqual(second.range.startLineNumber, 20);

		const third = service.getNextFeedback(session, true)!;
		assert.strictEqual(third.resourceUri.path, '/b.ts');
		assert.strictEqual(third.range.startLineNumber, 10);

		// Wraps around
		const fourth = service.getNextFeedback(session, true)!;
		assert.strictEqual(fourth.resourceUri.path, '/a.ts');
		assert.strictEqual(fourth.range.startLineNumber, 5);
	});

	test('navigation bearings reflect sorted position', () => {
		service.addFeedback(session, fileA, r(20), 'A:20');
		service.addFeedback(session, fileA, r(5), 'A:5');
		service.addFeedback(session, fileB, r(1), 'B:1');

		// Before navigation, no anchor
		let bearing = service.getNavigationBearing(session);
		assert.strictEqual(bearing.activeIdx, -1);
		assert.strictEqual(bearing.totalCount, 3);

		// Navigate to first (A:5)
		service.getNextFeedback(session, true);
		bearing = service.getNavigationBearing(session);
		assert.strictEqual(bearing.activeIdx, 0);

		// Navigate to second (A:20)
		service.getNextFeedback(session, true);
		bearing = service.getNavigationBearing(session);
		assert.strictEqual(bearing.activeIdx, 1);

		// Navigate to third (B:1)
		service.getNextFeedback(session, true);
		bearing = service.getNavigationBearing(session);
		assert.strictEqual(bearing.activeIdx, 2);
	});

	test('passive navigation anchors keep their reveal intent across feedback changes', () => {
		const f1 = service.addFeedback(session, fileA, r(5), 'A:5');
		service.addFeedback(session, fileA, r(20), 'A:20');
		const reveals: boolean[] = [];
		store.add(service.onDidChangeNavigation(event => reveals.push(event.reveal)));

		service.setNavigationAnchor(session, f1.id, { reveal: false });
		const passiveBearing = service.getNavigationBearing(session);
		service.addFeedback(session, fileB, r(1), 'B:1');
		service.getNextFeedback(session, true);
		const revealedBearing = service.getNavigationBearing(session);

		assert.deepStrictEqual({ passiveBearing, revealedBearing, reveals }, {
			passiveBearing: { activeIdx: 0, totalCount: 2, reveal: false },
			revealedBearing: { activeIdx: 1, totalCount: 3, reveal: true },
			reveals: [false, false, true],
		});
	});

	test('revealFeedback anchors the matching session editor comment so its widget expands', async () => {
		const f1 = service.addFeedback(session, fileA, r(5), 'A:5');
		const f2 = service.addFeedback(session, fileA, r(20), 'A:20');
		const reveals: { session: string; commentId: string; resource: string }[] = [];
		store.add(service.onDidRevealSessionComment(event => reveals.push({
			session: event.sessionResource.toString(),
			commentId: event.commentId,
			resource: event.resourceUri.toString(),
		})));

		// The editor widget contribution expands the widget whose session
		// editor comment matches the navigation anchor. revealFeedback must set
		// the anchor using the prefixed session-editor-comment id (not the raw
		// feedback id) for that match to succeed.
		await service.revealFeedback(session, f2.id);

		const comments = getSessionEditorComments(session, service.getFeedback(session), undefined, service.getVisibleResolvedFeedbackIds(session));
		const bearing = service.getNavigationBearing(session, comments);
		assert.strictEqual(comments[bearing.activeIdx]?.sourceId, f2.id);

		await service.revealFeedback(session, f1.id);
		const bearingAfter = service.getNavigationBearing(session, comments);
		assert.strictEqual(comments[bearingAfter.activeIdx]?.sourceId, f1.id);
		assert.deepStrictEqual(reveals, [
			{ session: session.toString(), commentId: comments[1].id, resource: fileA.toString() },
			{ session: session.toString(), commentId: comments[0].id, resource: fileA.toString() },
		]);
	});

	test('resolved feedback is visible only after an explicit reveal', async () => {
		const feedback = service.addFeedback(
			session,
			fileA,
			r(5),
			'Resolved feedback',
			undefined,
			undefined,
			undefined,
			AgentFeedbackKind.UserReview,
			AgentFeedbackState.Resolved,
		);
		const visibleComments = () => getSessionEditorComments(
			session,
			service.getFeedback(session),
			undefined,
			service.getVisibleResolvedFeedbackIds(session),
		).map(comment => comment.sourceId);

		const beforeReveal = visibleComments();
		await service.revealFeedback(session, feedback.id);
		const afterReveal = visibleComments();

		service.setFeedbackResolved(session, feedback.id, false);
		const afterUnresolve = visibleComments();
		service.setFeedbackResolved(session, feedback.id, true);
		const afterReresolve = visibleComments();

		service.showFeedbackInEditor(session, [feedback.id]);
		const afterShow = visibleComments();
		service.hideFeedbackInEditor(session, feedback.id);
		const afterHide = visibleComments();

		assert.deepStrictEqual({
			beforeReveal,
			afterReveal,
			afterUnresolve,
			afterReresolve,
			afterShow,
			afterHide,
		}, {
			beforeReveal: [],
			afterReveal: [feedback.id],
			afterUnresolve: [feedback.id],
			afterReresolve: [],
			afterShow: [feedback.id],
			afterHide: [],
		});
	});

	test('removing feedback preserves ordering', () => {
		const f1 = service.addFeedback(session, fileA, r(30), 'A:30');
		service.addFeedback(session, fileA, r(10), 'A:10');
		service.addFeedback(session, fileA, r(20), 'A:20');

		assert.deepStrictEqual(feedbackSummary(service.getFeedback(session)), [
			'/a.ts:10',
			'/a.ts:20',
			'/a.ts:30',
		]);

		service.removeFeedback(session, f1.id);
		assert.deepStrictEqual(feedbackSummary(service.getFeedback(session)), [
			'/a.ts:10',
			'/a.ts:20',
		]);
	});

	test('same line number items are stable', () => {
		const f1 = service.addFeedback(session, fileA, r(10), 'first');
		const f2 = service.addFeedback(session, fileA, r(10), 'second');

		const items = service.getFeedback(session);
		assert.strictEqual(items[0].id, f1.id);
		assert.strictEqual(items[1].id, f2.id);
	});

	test('preserves optional feedback context fields', () => {
		const feedback = service.addFeedback(session, fileA, r(10), 'with context', undefined, {
			codeSelection: 'const value = 1;',
			diffHunks: '@@ -1,1 +1,1 @@\n-const value = 0;\n+const value = 1;',
		});

		assert.strictEqual(feedback.codeSelection, 'const value = 1;');
		assert.strictEqual(feedback.diffHunks, '@@ -1,1 +1,1 @@\n-const value = 0;\n+const value = 1;');
	});

	test('addReply appends replies to the comment thread', () => {
		const feedback = service.addFeedback(session, fileA, r(10), 'initial');
		service.addReply(session, feedback.id, 'first reply');
		service.addReply(session, feedback.id, 'second reply');

		const items = service.getFeedback(session);
		assert.deepStrictEqual({
			text: items[0].text,
			replies: items[0].replies,
		}, {
			text: 'initial',
			replies: [
				{ text: 'first reply', author: 'user' },
				{ text: 'second reply', author: 'user' },
			],
		});
	});

	test('addReply ignores unknown feedback ids', () => {
		service.addFeedback(session, fileA, r(10), 'initial');
		service.addReply(session, 'unknown', 'should not crash');

		const items = service.getFeedback(session);
		assert.strictEqual(items[0].replies, undefined);
	});

	test('deleting a session drops its per-session bookkeeping', () => {
		const feedback = service.addFeedback(session, fileA, r(10), 'comment');
		service.setNavigationAnchor(session, feedback.id);
		service.setFeedbackResolved(session, feedback.id, true);
		service.showFeedbackInEditor(session, [feedback.id]);
		assert.deepStrictEqual([...service.getVisibleResolvedFeedbackIds(session)], [feedback.id]);

		onDidDeleteSession.fire({ resource: session } as ISession);

		assert.deepStrictEqual({
			visibleResolved: [...service.getVisibleResolvedFeedbackIds(session)],
			anchoredIdx: service.getNavigationBearing(session).activeIdx,
		}, {
			visibleResolved: [],
			anchoredIdx: -1,
		});
	});

	test('deleting a session drops its in-memory feedback', () => {
		const other = URI.parse('test://session/2');
		service.addFeedback(other, fileB, r(5), 'kept session comment');
		service.addFeedback(session, fileA, r(10), 'deleted session comment');
		let changes = 0;
		store.add(service.onDidChangeFeedback(e => {
			if (e.sessionResource.toString() === session.toString()) {
				changes++;
			}
		}));

		onDidDeleteSession.fire({ resource: session } as ISession);

		assert.deepStrictEqual({
			deleted: service.getFeedback(session).map(f => f.text),
			kept: service.getFeedback(other).map(f => f.text),
			mostRecentForFile: service.getMostRecentSessionForResource(fileA)?.toString(),
			changes,
		}, {
			deleted: [],
			kept: ['kept session comment'],
			mostRecentForFile: undefined,
			changes: 1,
		});
	});
});

suite('AgentFeedbackService - getSessionForFile', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let service: IAgentFeedbackService;
	let visibleEditorsEmitter: Emitter<IVisibleEditorsChangeEvent>;
	let visiblePanes: any[];
	let activeSessionObs: ISettableObservable<ITestSessionWithChat | undefined>;
	let sessions: Map<string, ISession>;
	let sessionsChangedEmitter: Emitter<ISessionsChangeEvent>;
	let providersChangedEmitter: Emitter<ISessionsProvidersChangeEvent>;

	let sessionS1: URI;
	let sessionS2: URI;
	let fileA: URI;
	let fileB: URI;
	/** Number of `ISessionsManagementService.getSession` lookups performed so far. */
	let managementLookups: number;

	function pane(...resources: URI[]): any {
		// Single resource: a plain editor input with `.resource`.
		// Two resources: a resource-side-by-side shaped input so that
		// `EditorResourceAccessor.getOriginalUri(..., supportSideBySide: BOTH)`
		// surfaces both URIs.
		const input = resources.length === 1
			? { resource: resources[0] }
			: { primary: { resource: resources[0] }, secondary: { resource: resources[1] } };
		return { input };
	}

	function makeSession(resource: URI, status: SessionStatus = SessionStatus.InProgress, options?: { folders?: URI[]; changes?: URI[] }): ISession {
		const workspace = options?.folders
			? { folders: options.folders.map(root => ({ root, workingDirectory: root })) }
			: undefined;
		const changes = (options?.changes ?? []).map(uri => ({ modifiedUri: uri, originalUri: uri }));
		return {
			resource,
			status: observableValue<SessionStatus>('status', status),
			isCreated: observableValue('isCreated', status !== SessionStatus.Untitled),
			workspace: observableValue('workspace', workspace),
			changes: observableValue('changes', changes),
		} as unknown as ISession;
	}

	function setActiveSession(s: ISession | undefined): void {
		activeSessionObs.set(s as ITestSessionWithChat | undefined, undefined);
	}

	function setVisibleEditors(panes: any[]): void {
		visiblePanes.length = 0;
		visiblePanes.push(...panes);
		visibleEditorsEmitter.fire({} as IVisibleEditorsChangeEvent);
	}

	setup(() => {
		visibleEditorsEmitter = store.add(new Emitter<IVisibleEditorsChangeEvent>());
		visiblePanes = [];
		activeSessionObs = observableValue<ITestSessionWithChat | undefined>('activeSession', undefined);
		sessions = new Map<string, ISession>();
		sessionsChangedEmitter = store.add(new Emitter<ISessionsChangeEvent>());
		providersChangedEmitter = store.add(new Emitter<ISessionsProvidersChangeEvent>());
		managementLookups = 0;

		const instantiationService = store.add(new TestInstantiationService());
		stubFeedbackFiles(instantiationService);

		instantiationService.stub(IChatEditingService, new class extends mock<IChatEditingService>() { });
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		instantiationService.stub(IEditorService, new class extends mock<IEditorService>() {
			override onDidVisibleEditorsChange = visibleEditorsEmitter.event;
			override get visibleEditorPanes() { return visiblePanes; }
		});
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override onDidDeleteSession = Event.None;
			override onDidChangeSessions = sessionsChangedEmitter.event;
			override getSession(resource: URI) {
				managementLookups++;
				return sessions.get(resource.toString());
			}
		});
		instantiationService.stub(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() {
			override onDidChangeProviders = providersChangedEmitter.event;
		});
		instantiationService.stub(ISessionsService, { activeSession: activeSessionObs } as unknown as ISessionsService);
		stubFocusedSessionHostFromSessionsService(instantiationService);

		service = store.add(instantiationService.createInstance(AgentFeedbackService));

		sessionS1 = URI.parse('test://session/1');
		sessionS2 = URI.parse('test://session/2');
		fileA = URI.parse('file:///a.ts');
		fileB = URI.parse('file:///b.ts');

		sessions.set(sessionS1.toString(), makeSession(sessionS1));
		sessions.set(sessionS2.toString(), makeSession(sessionS2));
	});

	test('returns undefined when there is no active session and no tracked file', () => {
		assert.strictEqual(service.getSessionForFile(fileA), undefined);
	});

	test('returns changes from the active chat instead of aggregate session changes', () => {
		const aggregateChange = URI.file('/aggregate.ts');
		const activeChatChange = URI.file('/active-chat.ts');
		const activeChat = new class extends mock<IChat>() {
			override readonly changes = observableValue<readonly ISessionFileChange[]>('activeChatChanges', [{
				modifiedUri: activeChatChange,
				originalUri: activeChatChange,
				insertions: 1,
				deletions: 0,
			}]);
		}();
		const activeSession = {
			...makeSession(sessionS1, SessionStatus.InProgress, { changes: [aggregateChange] }),
			activeChat: observableValue('activeChat', activeChat),
		} as unknown as ITestSessionWithChat;
		setActiveSession(activeSession);

		assert.deepStrictEqual(service.getChatChanges(sessionS1).map(change => change.modifiedUri?.toString()), [
			activeChatChange.toString(),
		]);
	});

	test('a file in a window that shows a session of its own belongs to that session, whichever session is active or opened the file', () => {
		// S1 is active, as while its window has focus, and the file was opened while it was; the window shows S2.
		setActiveSession(sessions.get(sessionS1.toString()));
		setVisibleEditors([pane(fileA)]);
		const windowSession = sessions.get(sessionS2.toString())!;

		assert.deepStrictEqual({
			inTheWindow: service.getFeedbackSessionResource(fileA, windowSession)?.toString(),
			sessionInTheWindow: service.getSessionForFile(fileA, windowSession)?.resource.toString(),
			elsewhere: service.getFeedbackSessionResource(fileA)?.toString(),
			untitledWindow: service.getFeedbackSessionResource(fileB, makeSession(sessionS2, SessionStatus.Untitled))?.toString(),
		}, {
			inTheWindow: sessionS2.toString(),
			sessionInTheWindow: sessionS2.toString(),
			elsewhere: sessionS1.toString(),
			untitledWindow: undefined,
		});
	});

	test('uses one shared feedback scope for undefined and workspace-less drafts', () => {
		const firstDraft = makeSession(sessionS1, SessionStatus.Untitled);
		const secondDraft = makeSession(sessionS2, SessionStatus.Untitled);

		const withoutSession = service.getFeedbackSessionResource(fileA);
		setActiveSession(firstDraft);
		const withFirstDraft = service.getFeedbackSessionResource(fileA);
		setActiveSession(secondDraft);
		const withSecondDraft = service.getFeedbackSessionResource(fileA);

		assert.deepStrictEqual(
			[withoutSession, withFirstDraft, withSecondDraft].map(resource => resource?.toString()),
			Array(3).fill(AGENT_FEEDBACK_NEW_SESSION_RESOURCE.toString()),
		);
	});

	test('scopes any file a draft has open to the shared new-session resource', () => {
		setActiveSession(makeSession(sessionS1, SessionStatus.Untitled, { folders: [URI.file('/workspace')] }));

		assert.deepStrictEqual({
			inWorkspace: service.getFeedbackSessionResource(URI.file('/workspace/a.ts'))?.toString(),
			outsideWorkspace: service.getFeedbackSessionResource(URI.file('/elsewhere/a.ts'))?.toString(),
		}, {
			inWorkspace: AGENT_FEEDBACK_NEW_SESSION_RESOURCE.toString(),
			outsideWorkspace: AGENT_FEEDBACK_NEW_SESSION_RESOURCE.toString(),
		});
	});

	test('discards the shared new-session comments when the draft workspace changes', () => {
		const draftInF = makeSession(sessionS1, SessionStatus.Untitled, { folders: [URI.file('/f')] });
		const draftInG = makeSession(sessionS2, SessionStatus.Untitled, { folders: [URI.file('/g')] });

		setActiveSession(draftInF);
		service.addFeedback(AGENT_FEEDBACK_NEW_SESSION_RESOURCE, URI.file('/f/a.ts'), new Range(1, 1, 1, 2), 'Fix this');

		// Visiting a created session leaves the scope dormant, so the comments
		// survive the round trip back to the same draft workspace.
		setActiveSession(sessions.get(sessionS2.toString())!);
		setActiveSession(draftInF);
		const afterCreatedSessionRoundTrip = service.getFeedback(AGENT_FEEDBACK_NEW_SESSION_RESOURCE).length;

		setActiveSession(draftInG);

		assert.deepStrictEqual({
			afterCreatedSessionRoundTrip,
			afterWorkspaceChange: service.getFeedback(AGENT_FEEDBACK_NEW_SESSION_RESOURCE).length,
		}, {
			afterCreatedSessionRoundTrip: 1,
			afterWorkspaceChange: 0,
		});
	});

	test('lets a workspace-less draft adopt its first selection after the comments were cleared', () => {
		const draftInF = makeSession(sessionS1, SessionStatus.Untitled, { folders: [URI.file('/f')] });
		const workspacelessDraft = makeSession(sessionS2, SessionStatus.Untitled);
		const draftInG = makeSession(sessionS2, SessionStatus.Untitled, { folders: [URI.file('/g')] });

		setActiveSession(draftInF);
		const first = service.addFeedback(AGENT_FEEDBACK_NEW_SESSION_RESOURCE, URI.file('/f/a.ts'), new Range(1, 1, 1, 2), 'Fix this');
		service.removeFeedback(AGENT_FEEDBACK_NEW_SESSION_RESOURCE, first.id);

		// The set is empty again, so the binding to /f is released and the comment
		// written without a workspace adopts the next selection instead.
		setActiveSession(workspacelessDraft);
		service.addFeedback(AGENT_FEEDBACK_NEW_SESSION_RESOURCE, URI.file('/g/b.ts'), new Range(1, 1, 1, 2), 'Rename this');
		setActiveSession(draftInG);

		assert.strictEqual(service.getFeedback(AGENT_FEEDBACK_NEW_SESSION_RESOURCE).length, 1);
	});

	test('uses the created session feedback scope after leaving the new-session view', () => {
		setActiveSession(makeSession(sessionS1, SessionStatus.Untitled));
		const draftScope = service.getFeedbackSessionResource(fileA);
		setActiveSession(sessions.get(sessionS2.toString())!);
		const createdScope = service.getFeedbackSessionResource(fileA);

		assert.deepStrictEqual({
			draftScope: draftScope?.toString(),
			createdScope: createdScope?.toString(),
		}, {
			draftScope: AGENT_FEEDBACK_NEW_SESSION_RESOURCE.toString(),
			createdScope: sessionS2.toString(),
		});
	});

	test('explicit resource scope uses its supplied session and announces scope changes', () => {
		setActiveSession(sessions.get(sessionS1.toString())!);
		let scopeChanges = 0;
		store.add(service.onDidChangeFeedbackScope(() => scopeChanges++));

		const registration = service.registerFeedbackResourceScope(fileA, sessionS2);
		const registeredScope = service.getFeedbackSessionResource(fileA);
		registration.dispose();

		assert.deepStrictEqual({
			registeredScope: registeredScope?.toString(),
			scopeAfterDispose: service.getFeedbackSessionResource(fileA)?.toString(),
			scopeChanges,
		}, {
			registeredScope: sessionS2.toString(),
			scopeAfterDispose: sessionS1.toString(),
			scopeChanges: 2,
		});
	});

	test('a terminal or the output shown as an editor is in no session\'s scope, even when visible: only files fall back to the active session', () => {
		setActiveSession(sessions.get(sessionS1.toString())!);
		const terminal = URI.from({ scheme: Schemas.vscodeTerminal, path: '/1' });
		const output = URI.from({ scheme: Schemas.outputChannel, path: '/tasks' });
		setVisibleEditors([pane(terminal), pane(output)]);

		assert.deepStrictEqual([fileA, terminal, output].map(resource => ({
			session: service.getSessionForFile(resource)?.resource.toString(),
			scope: service.getFeedbackSessionResource(resource)?.toString(),
		})), [
			{ session: sessionS1.toString(), scope: sessionS1.toString() },
			{ session: undefined, scope: undefined },
			{ session: undefined, scope: undefined },
		]);
	});

	test('untracked file falls back to the active session', () => {
		setActiveSession(sessions.get(sessionS1.toString())!);
		assert.strictEqual(service.getSessionForFile(fileA)?.resource.toString(), sessionS1.toString());
	});

	test('captures active session when file becomes visible', () => {
		setActiveSession(sessions.get(sessionS1.toString())!);
		setVisibleEditors([pane(fileA)]);

		assert.strictEqual(service.getSessionForFile(fileA)?.resource.toString(), sessionS1.toString());
	});

	test('preserves captured session after active session switches without a visibility change', () => {
		setActiveSession(sessions.get(sessionS1.toString())!);
		setVisibleEditors([pane(fileA)]);

		// Switch active session without firing a visibility change
		setActiveSession(sessions.get(sessionS2.toString())!);

		assert.strictEqual(service.getSessionForFile(fileA)?.resource.toString(), sessionS1.toString());
		// Untracked file falls back to the current active session
		assert.strictEqual(service.getSessionForFile(fileB)?.resource.toString(), sessionS2.toString());
	});

	test('most recent visibility wins when the same file is seen under a different session', () => {
		setActiveSession(sessions.get(sessionS1.toString())!);
		setVisibleEditors([pane(fileA)]);

		setActiveSession(sessions.get(sessionS2.toString())!);
		setVisibleEditors([pane(fileA)]);

		assert.strictEqual(service.getSessionForFile(fileA)?.resource.toString(), sessionS2.toString());
	});

	test('distinct files captured under different active sessions retain their own mapping', () => {
		setActiveSession(sessions.get(sessionS1.toString())!);
		setVisibleEditors([pane(fileA)]);

		setActiveSession(sessions.get(sessionS2.toString())!);
		setVisibleEditors([pane(fileB)]);

		assert.strictEqual(service.getSessionForFile(fileA)?.resource.toString(), sessionS1.toString());
		assert.strictEqual(service.getSessionForFile(fileB)?.resource.toString(), sessionS2.toString());
	});

	test('multi-resource editor pane tracks every resource under the active session', () => {
		setActiveSession(sessions.get(sessionS1.toString())!);
		setVisibleEditors([pane(fileA, fileB)]);

		assert.strictEqual(service.getSessionForFile(fileA)?.resource.toString(), sessionS1.toString());
		assert.strictEqual(service.getSessionForFile(fileB)?.resource.toString(), sessionS1.toString());
	});

	test('resolves files of the active session without a management-service lookup', () => {
		setActiveSession(sessions.get(sessionS1.toString())!);
		setVisibleEditors([pane(fileA)]);

		managementLookups = 0;
		const trackedFile = service.getSessionForFile(fileA);
		const untrackedFile = service.getSessionForFile(fileB);

		assert.deepStrictEqual({
			trackedFile: trackedFile?.resource.toString(),
			untrackedFile: untrackedFile?.resource.toString(),
			managementLookups,
		}, {
			trackedFile: sessionS1.toString(),
			untrackedFile: sessionS1.toString(),
			managementLookups: 0,
		});
	});

	test('looks a non-active session up once until the sessions change', () => {
		setActiveSession(sessions.get(sessionS1.toString())!);
		setVisibleEditors([pane(fileA)]);
		setActiveSession(sessions.get(sessionS2.toString())!);

		managementLookups = 0;
		service.getSessionForFile(fileA);
		service.getSessionForFile(fileA);
		const lookupsBeforeChange = managementLookups;

		sessionsChangedEmitter.fire({ added: [], removed: [], changed: [] });
		sessions.delete(sessionS1.toString());

		assert.deepStrictEqual({
			lookupsBeforeChange,
			sessionAfterChange: service.getSessionForFile(fileA)?.resource.toString(),
			lookupsAfterChange: managementLookups - lookupsBeforeChange,
		}, {
			lookupsBeforeChange: 1,
			sessionAfterChange: undefined,
			lookupsAfterChange: 1,
		});
	});

	test('remembers that a session is unknown to the management service', () => {
		setActiveSession(sessions.get(sessionS1.toString())!);
		setVisibleEditors([pane(fileA)]);
		setActiveSession(sessions.get(sessionS2.toString())!);
		sessions.delete(sessionS1.toString());

		managementLookups = 0;
		const first = service.getSessionForFile(fileA);
		const second = service.getSessionForFile(fileA);

		assert.deepStrictEqual({
			first,
			second,
			managementLookups,
		}, {
			first: undefined,
			second: undefined,
			managementLookups: 1,
		});
	});

	test('looks a non-active session up again when providers are added or removed', () => {
		const provider = {} as ISessionsProvider;
		setActiveSession(sessions.get(sessionS1.toString())!);
		setVisibleEditors([pane(fileA)]);
		setActiveSession(sessions.get(sessionS2.toString())!);

		// A registered provider is what makes a session resolvable, so a hit must
		// not outlive its removal...
		service.getSessionForFile(fileA);
		sessions.delete(sessionS1.toString());
		providersChangedEmitter.fire({ added: [], removed: [provider] });
		const afterProviderRemoved = service.getSessionForFile(fileA);

		// ...and a miss must not outlive a provider that starts reporting it.
		sessions.set(sessionS1.toString(), makeSession(sessionS1));
		providersChangedEmitter.fire({ added: [provider], removed: [] });
		const afterProviderAdded = service.getSessionForFile(fileA);

		assert.deepStrictEqual({
			afterProviderRemoved: afterProviderRemoved?.resource.toString(),
			afterProviderAdded: afterProviderAdded?.resource.toString(),
		}, {
			afterProviderRemoved: undefined,
			afterProviderAdded: sessionS1.toString(),
		});
	});

	test('returns undefined when the active session has Untitled status', () => {
		sessions.set(sessionS1.toString(), makeSession(sessionS1, SessionStatus.Untitled));
		setActiveSession(sessions.get(sessionS1.toString())!);

		assert.strictEqual(service.getSessionForFile(fileA), undefined);
	});

	test('returns undefined when the mapped session is unknown to the management service', () => {
		setActiveSession(sessions.get(sessionS1.toString())!);
		setVisibleEditors([pane(fileA)]);
		sessions.delete(sessionS1.toString());
		setActiveSession(undefined);

		assert.strictEqual(service.getSessionForFile(fileA), undefined);
	});

	test('returns a session for files outside the session workspace folders', () => {
		const wsSession = makeSession(sessionS1, SessionStatus.InProgress, { folders: [URI.file('/workspace')] });
		sessions.set(sessionS1.toString(), wsSession);
		setActiveSession(wsSession);

		assert.deepStrictEqual({
			outsideWorkspace: service.getSessionForFile(URI.file('/home/user/settings.json'))?.resource.toString(),
			insideWorkspace: service.getSessionForFile(URI.file('/workspace/a.ts'))?.resource.toString(),
		}, {
			outsideWorkspace: sessionS1.toString(),
			insideWorkspace: sessionS1.toString(),
		});
	});

	test('does not return a session for output view resources', () => {
		const wsSession = makeSession(sessionS1, SessionStatus.InProgress, { folders: [URI.file('/workspace')] });
		sessions.set(sessionS1.toString(), wsSession);
		setActiveSession(wsSession);

		assert.strictEqual(service.getSessionForFile(URI.from({ scheme: 'output', path: '/workspace/foo' })), undefined);
	});
});

suite('AgentFeedbackService - State', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let service: IAgentFeedbackService;
	let session: URI;
	let fileA: URI;
	/** When set, getSession reports the session under this provider id. */
	let sessionProviderId: string | undefined;

	setup(() => {
		sessionProviderId = undefined;
		const instantiationService = store.add(new TestInstantiationService());
		stubFeedbackFiles(instantiationService);
		instantiationService.stub(IChatEditingService, new class extends mock<IChatEditingService>() { });
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		instantiationService.stub(IEditorService, new class extends mock<IEditorService>() {
			override onDidVisibleEditorsChange = Event.None;
			override visibleEditorPanes = [];
		});
		instantiationService.stub(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() {
			override onDidChangeProviders = Event.None;
			override getProvider<T extends ISessionsProvider>(_providerId: string): T | undefined { return undefined; }
		});
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override onDidDeleteSession = Event.None;
			override onDidChangeSessions = Event.None;
			override getSession(_resource: URI) {
				return sessionProviderId
					? { providerId: sessionProviderId, sessionId: 'session-1' } as unknown as ISession
					: undefined;
			}
		});
		instantiationService.stub(ISessionsService, { activeSession: observableValue<ITestSessionWithChat | undefined>('activeSession', undefined), visibleSessionPanes: observableValue<readonly ITestSessionWithChat[]>('visibleSessionPanes', []), panes: observableValue<readonly ISessionGridPane[]>('panes', []) } as unknown as ISessionsService);
		stubFocusedSessionHostFromSessionsService(instantiationService);

		service = store.add(instantiationService.createInstance(AgentFeedbackService));
		session = URI.parse('test://session/1');
		fileA = URI.parse('file:///a.ts');
	});

	test('feedback defaults to the accepted state', () => {
		const feedback = service.addFeedback(session, fileA, r(10), 'hello');
		assert.strictEqual(feedback.state, AgentFeedbackState.Accepted);
	});

	test('created feedback transitions to accepted on acceptFeedback', () => {
		const created = service.addFeedback(session, fileA, r(10), 'pending', undefined, undefined, undefined, AgentFeedbackKind.AgentReview, AgentFeedbackState.Created);
		assert.strictEqual(created.state, AgentFeedbackState.Created);

		service.acceptFeedback(session, created.id);
		assert.strictEqual(service.getFeedback(session)[0].state, AgentFeedbackState.Accepted);
	});

	test('backfills a missing source pull request without replacing an existing one', () => {
		const created = service.addFeedback(session, fileA, r(10), 'pending', undefined, undefined, 'thread-1', AgentFeedbackKind.PRReview, AgentFeedbackState.Created);
		const sourcePullRequest = { owner: 'owner', repo: 'repo', number: 42 };

		service.updateFeedbackSourcePullRequest(session, created.id, sourcePullRequest);
		service.updateFeedbackSourcePullRequest(session, created.id, { owner: 'owner', repo: 'repo', number: 43 });

		assert.deepStrictEqual(service.getFeedback(session)[0].sourcePullRequest, sourcePullRequest);
	});

	test('retains the PR author through acceptance and source backfilling', () => {
		const sourcePullRequest = { owner: 'owner', repo: 'repo', number: 42 };
		const created = service.addFeedback(session, fileA, r(10), 'pending', undefined, undefined, 'thread-1', AgentFeedbackKind.PRReview, AgentFeedbackState.Created, sourcePullRequest, 'reviewer');
		service.acceptFeedback(session, created.id);
		service.updateFeedbackSourcePullRequest(session, created.id, sourcePullRequest, 'other-reviewer');

		assert.deepStrictEqual({
			author: service.getFeedback(session)[0].sourcePRReviewCommentAuthor,
			state: service.getFeedback(session)[0].state,
		}, { author: 'reviewer', state: AgentFeedbackState.Accepted });
	});

	test('backfills an empty PR author when the originating pull request is already known', () => {
		const sourcePullRequest = { owner: 'owner', repo: 'repo', number: 42 };
		const created = service.addFeedback(session, fileA, r(10), 'pending', undefined, undefined, 'thread-1', AgentFeedbackKind.PRReview, AgentFeedbackState.Created, sourcePullRequest, '');
		service.updateFeedbackSourcePullRequest(session, created.id, sourcePullRequest, 'reviewer');

		assert.strictEqual(service.getFeedback(session)[0].sourcePRReviewCommentAuthor, 'reviewer');
	});

	test('markFeedbackSubmitted resolves accepted items directly for non-agent-host sessions', () => {
		const accepted = service.addFeedback(session, fileA, r(10), 'accepted');
		const created = service.addFeedback(session, fileA, r(20), 'created', undefined, undefined, undefined, AgentFeedbackKind.AgentReview, AgentFeedbackState.Created);

		service.markFeedbackSubmitted(session);

		const stateById = new Map(service.getFeedback(session).map(item => [item.id, item.state]));
		assert.deepStrictEqual({
			accepted: stateById.get(accepted.id),
			created: stateById.get(created.id),
		}, {
			accepted: AgentFeedbackState.Resolved,
			created: AgentFeedbackState.Created,
		});
	});

	test('markFeedbackSubmitted keeps accepted items submitted for agent-host sessions', () => {
		sessionProviderId = LOCAL_AGENT_HOST_PROVIDER_ID;
		service.addFeedback(session, fileA, r(10), 'accepted');

		service.markFeedbackSubmitted(session);

		assert.strictEqual(service.getFeedback(session)[0].state, AgentFeedbackState.Submitted);
	});

	test('resolving and un-resolving moves between resolved and submitted', () => {
		const feedback = service.addFeedback(session, fileA, r(10), 'feedback');
		// Non-agent-host submit resolves the comment directly.
		service.markFeedbackSubmitted(session);
		assert.strictEqual(service.getFeedback(session)[0].state, AgentFeedbackState.Resolved);

		service.setFeedbackResolved(session, feedback.id, false);
		assert.strictEqual(service.getFeedback(session)[0].state, AgentFeedbackState.Submitted);

		service.setFeedbackResolved(session, feedback.id, true);
		assert.strictEqual(service.getFeedback(session)[0].state, AgentFeedbackState.Resolved);
	});
});

suite('AgentFeedbackService - Submit (agent host)', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let service: IAgentFeedbackService;
	let session: URI;
	let fileA: URI;
	let widgetOps: string[];
	let addedEntries: IAgentFeedbackVariableEntry[];
	/** Settles `acceptInput` once the (possibly queued) request is sent, with its response, or without one if it is never sent. */
	let acceptInputSent: DeferredPromise<IChatResponseModel | undefined>;
	/** Whether the widget hands the request over to the chat service. */
	let acceptsRequest: boolean;
	let providerId: string;
	/** Whether the widget has the session's chat model loaded. */
	let sessionLoaded: boolean;
	/** Simulates the widget loading the session's chat model. */
	let loadSession: () => void;
	/** The resources a chat widget was looked up for. */
	let widgetLookups: string[];
	/** The session the focused host shows, with the chat of it the host shows. */
	let activeSession: ISettableObservable<ITestSessionWithChat | undefined>;
	/** The chats of the submitted session, its main chat first. */
	let chats: ISettableObservable<readonly IChat[]>;
	let changes: ISettableObservable<readonly ISessionFileChange[]>;
	let checkLiveFile: boolean;
	let liveFileMissing: boolean;
	let navigationModel: ITextModel | null;
	let openedOptions: unknown[];
	/** The chats a widget shows, or `undefined` when one shows any chat. */
	let widgetChats: readonly URI[] | undefined;
	/** The requests sent in the background. */
	let backgroundRequests: { chat: string; query: string; queue: ChatRequestQueueKind | undefined; attachedTexts: string[] | undefined }[];
	/** The error a background send fails with, if any. */
	let backgroundSendError: Error | undefined;

	setup(() => {
		widgetOps = [];
		addedEntries = [];
		widgetLookups = [];
		widgetChats = undefined;
		backgroundRequests = [];
		backgroundSendError = undefined;
		chats = observableValue<readonly IChat[]>('chats', []);
		changes = observableValue<readonly ISessionFileChange[]>('changes', []);
		checkLiveFile = false;
		liveFileMissing = false;
		navigationModel = null;
		openedOptions = [];
		acceptInputSent = new DeferredPromise<IChatResponseModel | undefined>();
		acceptsRequest = true;
		providerId = LOCAL_AGENT_HOST_PROVIDER_ID;
		sessionLoaded = true;
		const instantiationService = store.add(new TestInstantiationService());
		stubFeedbackFiles(instantiationService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IFileService, new class extends mock<IFileService>() {
			override onDidFilesChange = Event.None;
			override hasProvider(resource: URI): boolean { return checkLiveFile && resource.toString() === fileA.toString(); }
			override async stat(): Promise<IFileStatWithPartialMetadata> {
				if (liveFileMissing) {
					throw new FileOperationError('Missing test file', FileOperationResult.FILE_NOT_FOUND);
				}
				return { resource: fileA, name: 'a.ts', isFile: true, isDirectory: false, isSymbolicLink: false };
			}
		});
		instantiationService.stub(IModelService, new class extends mock<IModelService>() {
			override getModel(): ITextModel | null { return navigationModel; }
		});
		instantiationService.stub(IChatEditingService, new class extends mock<IChatEditingService>() { });
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		instantiationService.stub(IEditorService, new class extends mock<IEditorService>() {
			override onDidVisibleEditorsChange = Event.None;
			override visibleEditorPanes = [];
			override async openEditor(input: unknown): Promise<undefined> {
				openedOptions.push((input as { options: unknown }).options);
				return undefined;
			}
		});
		instantiationService.stub(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() {
			override onDidChangeProviders = Event.None;
			override getProvider<T extends ISessionsProvider>(_providerId: string): T | undefined { return undefined; }
		});
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override onDidDeleteSession = Event.None;
			override onDidChangeSessions = Event.None;
			override getSession(resource: URI) {
				return { resource, providerId, sessionId: 'session-1', chats, mainChat: derived(reader => chats.read(reader)[0]) } as unknown as ISession;
			}
			override async sendRequestInBackground(_session: ISession, chat: IChat, options: ISendRequestOptions): Promise<void> {
				if (backgroundSendError) {
					throw backgroundSendError;
				}
				const entry = options.attachedContext?.[0];
				backgroundRequests.push({ chat: chat.resource.toString(), query: options.query, queue: options.queue, attachedTexts: entry?.kind === 'agentFeedback' ? entry.feedbackItems.map(item => item.text) : undefined });
			}
		});
		activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', undefined);
		instantiationService.stub(ISessionsService, { activeSession, visibleSessionPanes: observableValue<readonly ITestSessionWithChat[]>('visibleSessionPanes', []), panes: observableValue<readonly ISessionGridPane[]>('panes', []) } as unknown as ISessionsService);
		stubFocusedSessionHostFromSessionsService(instantiationService);

		const onDidChangeViewModel = store.add(new Emitter<IChatWidgetViewModelChangeEvent>());
		const widget = {
			onDidChangeViewModel: onDidChangeViewModel.event,
			attachmentModel: {
				attachments: [],
				delete: (id: string) => widgetOps.push(`delete:${id}`),
				addContext: (...entries: IAgentFeedbackVariableEntry[]) => {
					addedEntries.push(...entries);
					widgetOps.push(`add:${entries[0]?.id}`);
				},
			},
			acceptInput: async (query: string, options?: IChatAcceptInputOptions) => {
				widgetOps.push(`accept:${query}`);
				if (acceptsRequest) {
					options?.onRequestAccepted?.();
				}
				const response = await acceptInputSent.p;
				widgetOps.push(`sent:${query}`);
				return response;
			},
		} as unknown as IChatWidget;
		loadSession = () => {
			sessionLoaded = true;
			onDidChangeViewModel.fire({ previousSessionResource: undefined, currentSessionResource: session });
		};
		instantiationService.stub(IChatWidgetService, new class extends mock<IChatWidgetService>() {
			override onDidAddWidget = Event.None;
			override getAllWidgets(): readonly IChatWidget[] { return [widget]; }
			override getWidgetBySessionResource(resource: URI): IChatWidget | undefined {
				widgetLookups.push(resource.toString());
				return sessionLoaded && (!widgetChats || widgetChats.some(chat => chat.toString() === resource.toString())) ? widget : undefined;
			}
		});

		service = store.add(instantiationService.createInstance(AgentFeedbackService));
		session = URI.parse('test://session/1');
		fileA = URI.parse('file:///a.ts');
		chats.set([{ resource: session, changes } as IChat], undefined);
	});

	/** Makes the focused host show `chat` of the session at `resource`. */
	function showChat(resource: URI, chat: IChat): void {
		activeSession.set({
			resource,
			providerId,
			status: constObservable(SessionStatus.InProgress),
			workspace: constObservable(undefined),
			chats,
			mainChat: derived(reader => chats.read(reader)[0]),
			activeChat: constObservable(chat),
		} as unknown as ITestSessionWithChat, undefined);
	}

	test('attaches the just-submitted feedback to the request and clears the attachment afterwards', async () => {
		service.addFeedback(session, fileA, r(10), 'Please simplify');

		await service.submitFeedback(session);

		const attachmentId = `agentFeedback:${session.toString()}`;
		assert.deepStrictEqual(widgetOps, [
			`delete:${attachmentId}`,
			`add:${attachmentId}`,
			'accept:/act-on-feedback',
			`delete:${attachmentId}`,
		]);
		assert.deepStrictEqual({
			count: addedEntries.length,
			kind: addedEntries[0]?.kind,
			texts: addedEntries[0]?.feedbackItems.map(item => item.text),
			state: service.getFeedback(session)[0].state,
		}, {
			count: 1,
			kind: 'agentFeedback',
			texts: ['Please simplify'],
			state: AgentFeedbackState.Submitted,
		});
	});

	test('leaves feedback on deleted files out of the request and retains it for review', async () => {
		const deleted = service.addFeedback(session, fileA, r(10), 'Deleted file');
		const kept = service.addFeedback(session, URI.file('/kept.ts'), r(2), 'Kept file');
		changes.set([{ uri: fileA, originalUri: fileA.with({ scheme: 'git' }), insertions: 0, deletions: 10 }], undefined);

		await service.submitFeedback(session);

		assert.deepStrictEqual({
			attachments: addedEntries.flatMap(entry => entry.feedbackItems.map(item => item.id)),
			states: service.getFeedback(session).map(item => [item.id, item.state]),
		}, {
			attachments: [kept.id],
			states: [[deleted.id, AgentFeedbackState.Accepted], [kept.id, AgentFeedbackState.Submitted]],
		});
	});

	test('does not send an empty feedback request when all selected files were deleted', async () => {
		service.addFeedback(session, fileA, r(10), 'Deleted file');
		changes.set([{ uri: fileA, originalUri: fileA.with({ scheme: 'git' }), insertions: 0, deletions: 10 }], undefined);
		assert.deepStrictEqual({ submitted: await service.submitFeedback(session), widgetOps }, { submitted: false, widgetOps: [] });
	});

	test('submits only selected feedback with a custom request', async () => {
		const first = service.addFeedback(session, fileA, r(10), 'Fix the PR comment');
		const second = service.addFeedback(session, fileA, r(20), 'Keep this for later');
		let accepted = 0;

		await service.submitFeedback(session, {
			query: '/act-on-feedback for #42',
			feedbackIds: [first.id],
			onRequestAccepted: () => accepted++,
		});

		assert.deepStrictEqual({
			accepted,
			request: widgetOps.find(operation => operation.startsWith('accept:')),
			attachedTexts: addedEntries[0]?.feedbackItems.map(item => item.text),
			states: service.getFeedback(session).map(item => ({ id: item.id, state: item.state })),
		}, {
			accepted: 1,
			request: 'accept:/act-on-feedback for #42',
			attachedTexts: ['Fix the PR comment'],
			states: [
				{ id: first.id, state: AgentFeedbackState.Submitted },
				{ id: second.id, state: AgentFeedbackState.Accepted },
			],
		});
	});

	test('sends session feedback to another chat while reading and marking it under the session', async () => {
		const first = service.addFeedback(session, fileA, r(10), 'Fix the PR comment');
		const targetChat = URI.parse('test://session/1#peer');

		const submitted = await service.submitFeedback(session, { query: '/act-on-feedback', feedbackIds: [first.id], targetChat });

		assert.deepStrictEqual({
			submitted,
			lookups: [...new Set(widgetLookups)],
			attachedTexts: addedEntries[0]?.feedbackItems.map(item => item.text),
			state: service.getFeedback(session)[0].state,
		}, {
			submitted: true,
			lookups: [targetChat.toString()],
			attachedTexts: ['Fix the PR comment'],
			state: AgentFeedbackState.Submitted,
		});
	});

	const nestedChat = URI.parse('test://session/1#nested');
	const forkChat = URI.parse('test://session/1#fork');
	const sideChat = URI.parse('test://session/1#btw');
	for (const { name, shown, targetChat, expected } of [
		{ name: 'a nested chat', shown: nestedChat, expected: nestedChat },
		{ name: 'a fork, which shares the session folder', shown: forkChat, expected: forkChat },
		{ name: 'a side chat of a nested chat', shown: sideChat, expected: nestedChat },
		{ name: 'an explicit target over the shown chat', shown: nestedChat, targetChat: forkChat, expected: forkChat },
		{ name: 'another session', shown: URI.parse('test://session/2'), expected: URI.parse('test://session/1') },
	]) {
		test(`submits to the chat that owns the work of the shown chat: ${name}`, async () => {
			chats.set([
				{ resource: session } as IChat,
				{ resource: nestedChat } as IChat,
				{ resource: forkChat, origin: { kind: ChatOriginKind.Fork, parentChat: session } } as IChat,
				{ resource: sideChat, origin: { kind: ChatOriginKind.SideChat, parentChat: nestedChat } } as IChat,
			], undefined);
			showChat(shown.fragment ? session : shown, chats.get().find(chat => chat.resource.toString() === shown.toString()) ?? { resource: shown } as IChat);
			service.addFeedback(session, fileA, r(10), 'Fix the PR comment');

			const submitted = await service.submitFeedback(session, { targetChat });

			assert.deepStrictEqual({
				submitted,
				lookups: [...new Set(widgetLookups)],
				attachedTexts: addedEntries[0]?.feedbackItems.map(item => item.text),
				state: service.getFeedback(session)[0].state,
			}, {
				submitted: true,
				lookups: [expected.toString()],
				attachedTexts: ['Fix the PR comment'],
				state: AgentFeedbackState.Submitted,
			});
		});
	}

	test('sends a side chat\'s feedback to the main chat when the chat it was started from no longer exists', async () => {
		chats.set([{ resource: session } as IChat, { resource: sideChat, origin: { kind: ChatOriginKind.SideChat, parentChat: nestedChat } } as IChat], undefined);
		showChat(session, chats.get()[1]);
		service.addFeedback(session, fileA, r(10), 'Fix the PR comment');

		await service.submitFeedback(session);

		assert.deepStrictEqual([...new Set(widgetLookups)], [session.toString()]);
	});

	for (const fails of [false, true]) {
		test(`queues the feedback in the background when no widget shows its chat: ${fails ? 'fails' : 'succeeds'}`, async () => {
			chats.set([
				{ resource: session } as IChat,
				{ resource: nestedChat } as IChat,
				{ resource: sideChat, origin: { kind: ChatOriginKind.SideChat, parentChat: nestedChat } } as IChat,
			], undefined);
			showChat(session, chats.get()[2]);
			widgetChats = [sideChat];
			backgroundSendError = fails ? new Error('The agent host is unavailable') : undefined;
			const first = service.addFeedback(session, fileA, r(10), 'Fix the PR comment');
			let accepted = 0;

			const submitted = await service.submitFeedback(session, { onRequestAccepted: () => accepted++ });
			const second = service.addFeedback(session, fileA, r(20), 'Added after the submission');

			assert.deepStrictEqual({
				submitted, accepted, widgetOps, backgroundRequests,
				states: service.getFeedback(session).map(item => ({ id: item.id, state: item.state })),
			}, {
				submitted: !fails, accepted: fails ? 0 : 1, widgetOps: [],
				backgroundRequests: fails ? [] : [{ chat: nestedChat.toString(), query: '/act-on-feedback', queue: ChatRequestQueueKind.Queued, attachedTexts: ['Fix the PR comment'] }],
				states: [
					{ id: first.id, state: fails ? AgentFeedbackState.Accepted : AgentFeedbackState.Submitted },
					{ id: second.id, state: AgentFeedbackState.Accepted },
				],
			});
		});
	}

	for (const accepted of [true, false]) {
		test(`background submission attaches selected feedback without looking up or modifying a widget: ${accepted}`, async () => {
			const first = service.addFeedback(session, fileA, r(10), 'Fix this comment');
			const second = service.addFeedback(session, fileA, r(20), 'Leave this comment');
			let request: { query: string; attachment: IAgentFeedbackVariableEntry } | undefined;
			let acknowledged = 0;
			sessionLoaded = false;
			const submitted = await service.submitFeedback(session, {
				query: '/fix-ci\n\n/act-on-feedback',
				feedbackIds: [first.id],
				backgroundSubmit: async (query, attachment) => {
					request = { query, attachment };
					return accepted;
				},
				onRequestAccepted: () => acknowledged++,
			});
			assert.deepStrictEqual({
				submitted, acknowledged, lookups: widgetLookups, widgetOps,
				query: request?.query, attached: request?.attachment.feedbackItems.map(item => item.id),
				states: service.getFeedback(session).map(item => ({ id: item.id, state: item.state })),
			}, {
				submitted: accepted, acknowledged: accepted ? 1 : 0, lookups: [], widgetOps: [],
				query: '/fix-ci\n\n/act-on-feedback', attached: [first.id],
				states: [
					{ id: first.id, state: accepted ? AgentFeedbackState.Submitted : AgentFeedbackState.Accepted },
					{ id: second.id, state: AgentFeedbackState.Accepted },
				],
			});
		});
	}

	test('non-agent-host submissions preserve the complete reactive feedback attachment', async () => {
		providerId = 'test-provider';
		const first = service.addFeedback(session, fileA, r(10), 'First');
		const second = service.addFeedback(session, fileA, r(20), 'Second');

		await service.submitFeedback(session, {
			query: '/act-on-feedback',
			feedbackIds: [first.id],
		});

		assert.deepStrictEqual(service.getFeedback(session).map(item => ({
			id: item.id,
			state: item.state,
		})), [
			{ id: first.id, state: AgentFeedbackState.Resolved },
			{ id: second.id, state: AgentFeedbackState.Resolved },
		]);
	});

	test('non-Agent-Host submission only resolves feedback included in the request', async () => {
		providerId = 'test-provider';
		const omitted = service.addFeedback(session, fileA, r(10), 'File deleted');
		const included = service.addFeedback(session, URI.file('/kept.ts'), r(2), 'File kept');
		changes.set([{ uri: fileA, originalUri: fileA.with({ scheme: 'git' }), insertions: 0, deletions: 10 }], undefined);

		assert.strictEqual(await service.submitFeedback(session), true);
		assert.deepStrictEqual(addedEntries.flatMap(entry => entry.feedbackItems.map(item => item.id)), [included.id]);
		assert.deepStrictEqual(service.getFeedback(session).map(item => [item.id, item.state]), [
			[omitted.id, AgentFeedbackState.Accepted],
			[included.id, AgentFeedbackState.Resolved],
		]);
	});

	test('omits a file created and deleted within a session even when its net diff is empty', async () => {
		checkLiveFile = true;
		changes.set([{ uri: fileA, modifiedUri: fileA, insertions: 10, deletions: 0 }], undefined);
		const feedback = service.addFeedback(session, fileA, r(10), 'New file');
		assert.strictEqual(service.isFeedbackFileDeleted(fileA, changes.get()), false);

		liveFileMissing = true;
		changes.set([], undefined);

		assert.strictEqual(await service.submitFeedback(session), false);
		assert.strictEqual(service.isFeedbackFileDeleted(fileA, changes.get()), true);
		assert.strictEqual(service.getFeedback(session).find(item => item.id === feedback.id)?.state, AgentFeedbackState.Accepted);
		assert.deepStrictEqual(widgetOps, []);
	});

	test('does not wait for an attachment when newly added feedback is on a deleted file', async () => {
		providerId = 'test-provider';
		changes.set([{ uri: fileA, originalUri: fileA.with({ scheme: 'git' }), insertions: 0, deletions: 10 }], undefined);

		await service.addFeedbackAndSubmit(session, fileA, r(10), 'Already deleted');

		assert.strictEqual(service.getFeedback(session)[0].state, AgentFeedbackState.Accepted);
		assert.deepStrictEqual(widgetOps, []);
	});

	test('opens the editor without selecting an outdated range and still anchors the comment', async () => {
		navigationModel = store.add(createTextModel('first\nrewritten'));
		const feedback = service.addFeedback(session, fileA, new Range(2, 1, 2, 10), 'Review', undefined, { codeSelection: 'old value' });
		await service.revealFeedback(session, feedback.id);
		assert.deepStrictEqual(openedOptions.map(options => (options as { selection?: unknown }).selection), [undefined]);
		const comments = getSessionEditorComments(session, service.getFeedback(session), undefined, new Set());
		assert.strictEqual(comments[service.getNavigationBearing(session, comments).activeIdx]?.sourceId, feedback.id);
	});

	test('marks feedback as submitted once the request is queued behind an in-progress request', async () => {
		service.addFeedback(session, fileA, r(10), 'Please simplify');

		// `acceptInputSent` is still pending: the request was queued and only runs
		// once the in-progress request completes.
		const submitted = await service.submitFeedback(session);

		assert.deepStrictEqual({
			submitted,
			state: service.getFeedback(session)[0].state,
			sent: widgetOps.includes('sent:/act-on-feedback'),
		}, {
			submitted: true,
			state: AgentFeedbackState.Submitted,
			sent: false,
		});
	});

	test('keeps feedback accepted when the request is not accepted by the widget', async () => {
		acceptsRequest = false;
		acceptInputSent.complete(undefined);
		service.addFeedback(session, fileA, r(10), 'Please simplify');

		const submitted = await service.submitFeedback(session);

		assert.deepStrictEqual({
			submitted,
			state: service.getFeedback(session)[0].state,
		}, {
			submitted: false,
			state: AgentFeedbackState.Accepted,
		});
	});

	test('keeps accepted feedback retryable after a send failure', async () => {
		service.addFeedback(session, fileA, r(10), 'Please simplify');
		await service.submitFeedback(session);
		await acceptInputSent.error(new Error('Host unavailable before delivery'));
		await timeout(0);

		assert.strictEqual(service.getFeedback(session)[0].state, AgentFeedbackState.Accepted);
	});

	test('keeps accepted feedback retryable when its queued request is dropped before it is sent', async () => {
		service.addFeedback(session, fileA, r(10), 'Please simplify');
		await service.submitFeedback(session);
		await acceptInputSent.complete(undefined);
		await timeout(0);

		assert.strictEqual(service.getFeedback(session)[0].state, AgentFeedbackState.Accepted);
	});

	for (const failed of [true, false]) {
		test(`restores only this request's unresolved feedback once its response fails: ${failed}`, async () => {
			const earlier = service.addFeedback(session, fileA, r(10), 'Submitted earlier');
			const resolved = service.addFeedback(session, fileA, r(20), 'Resolved by the agent');
			const unresolved = service.addFeedback(session, fileA, r(30), 'Not resolved by the agent');
			service.addFeedback(session, fileA, r(40), 'Not submitted');
			service.markFeedbackSubmitted(session, [earlier.id]);
			const response = observableValue('responseState', ResponseModelState.Pending);

			await service.submitFeedback(session, { feedbackIds: [resolved.id, unresolved.id] });
			await acceptInputSent.complete({
				get state() { return response.get(); },
				isIncomplete: response.map(state => state === ResponseModelState.Pending),
			} as unknown as IChatResponseModel);
			service.setFeedbackResolved(session, resolved.id, true);
			await timeout(0);
			response.set(failed ? ResponseModelState.Failed : ResponseModelState.Complete, undefined);
			await timeout(0);

			assert.deepStrictEqual(service.getFeedback(session).map(item => item.state), [
				AgentFeedbackState.Submitted,
				AgentFeedbackState.Resolved,
				failed ? AgentFeedbackState.Accepted : AgentFeedbackState.Submitted,
				AgentFeedbackState.Accepted,
			]);
		});
	}

	test('waits for the session model to load into the widget before submitting', async () => {
		sessionLoaded = false;
		showChat(session, chats.get()[0]);
		service.addFeedback(session, fileA, r(10), 'Please simplify');

		const pending = service.submitFeedback(session);
		await timeout(0);
		const submittedBeforeLoad = widgetOps.length > 0;

		loadSession();

		assert.deepStrictEqual({
			submittedBeforeLoad,
			submitted: await pending,
			state: service.getFeedback(session)[0].state,
			accepted: widgetOps.includes('accept:/act-on-feedback'),
		}, {
			submittedBeforeLoad: false,
			submitted: true,
			state: AgentFeedbackState.Submitted,
			accepted: true,
		});
	});
});

suite('whenChatWidgetForSession', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const session = URI.parse('test://session/1');

	/**
	 * Builds a widget service whose single widget only reports the session once `load` is
	 * called, mirroring a chat widget that has not loaded its model yet.
	 */
	function createWidgetHost(): { widget: IChatWidget; service: IChatWidgetService; load: () => void } {
		const onDidChangeViewModel = store.add(new Emitter<IChatWidgetViewModelChangeEvent>());
		const widget = { onDidChangeViewModel: onDidChangeViewModel.event } as unknown as IChatWidget;
		let loaded = false;

		const service = new class extends mock<IChatWidgetService>() {
			override onDidAddWidget = Event.None;
			override getAllWidgets(): readonly IChatWidget[] { return [widget]; }
			override getWidgetBySessionResource(_resource: URI): IChatWidget | undefined {
				return loaded ? widget : undefined;
			}
		};

		return {
			widget,
			service,
			load: () => {
				loaded = true;
				onDidChangeViewModel.fire({ previousSessionResource: undefined, currentSessionResource: session });
			},
		};
	}

	test('resolves immediately when the session is already loaded', async () => {
		const host = createWidgetHost();
		host.load();

		assert.strictEqual(await whenChatWidgetForSession(host.service, session, { timeoutMs: 0 }), host.widget);
	});

	test('resolves once a widget loads the session', async () => {
		const host = createWidgetHost();

		const pending = whenChatWidgetForSession(host.service, session, { timeoutMs: 5000 });
		await timeout(0);
		host.load();

		assert.strictEqual(await pending, host.widget);
	});

	test('resolves undefined when no widget loads the session in time', async () => {
		const host = createWidgetHost();

		assert.strictEqual(await whenChatWidgetForSession(host.service, session, { timeoutMs: 1 }), undefined);
	});

	test('resolves when a widget that already has the session is added later', async () => {
		const onDidAddWidget = store.add(new Emitter<IChatWidget>());
		const widget = { onDidChangeViewModel: Event.None } as unknown as IChatWidget;
		let widgets: IChatWidget[] = [];

		const service = new class extends mock<IChatWidgetService>() {
			override onDidAddWidget = onDidAddWidget.event;
			override getAllWidgets(): readonly IChatWidget[] { return widgets; }
			override getWidgetBySessionResource(_resource: URI): IChatWidget | undefined { return widgets[0]; }
		};

		const pending = whenChatWidgetForSession(service, session, { timeoutMs: 5000 });
		await timeout(0);
		widgets = [widget];
		onDidAddWidget.fire(widget);

		assert.strictEqual(await pending, widget);
	});
});

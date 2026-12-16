/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { timeout } from '../../../../../../base/common/async.js';
import { CancellationError, isCancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IRange, Range } from '../../../../../../editor/common/core/range.js';
import { ICodeEditor, IDiffEditor } from '../../../../../../editor/browser/editorBrowser.js';
import { ICodeEditorService } from '../../../../../../editor/browser/services/codeEditorService.js';
import { IEditorContribution } from '../../../../../../editor/common/editorCommon.js';
import { Comment, CommentMode, CommentThread, CommentThreadChangedEvent, CommentThreadCollapsibleState } from '../../../../../../editor/common/languages.js';
import { IModelService } from '../../../../../../editor/common/services/model.js';
import { ITextModel } from '../../../../../../editor/common/model.js';
import { createTextModel } from '../../../../../../editor/test/common/testTextModel.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../../platform/actions/common/actions.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { createAgentHostResourceUriMapper, LOCAL_AGENT_HOST_AUTHORITY, toAgentHostContentUri } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { agentHostConnectionKinds } from '../../../../../../platform/agentHost/test/common/testAgentHostResourceUriMappers.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationChangeEvent } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContext } from '../../../../../../platform/contextkey/common/contextkey.js';
import { ServiceCollection } from '../../../../../../platform/instantiation/common/serviceCollection.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../../../platform/quickinput/common/quickInput.js';
import { DiffEditorInput } from '../../../../../common/editor/diffEditorInput.js';
import { ChatContextKeys } from '../../../../chat/common/actions/chatContextKeys.js';
import { ICommentController, ICommentService } from '../../../../comments/browser/commentService.js';
import { CommentController } from '../../../../comments/browser/commentsController.js';
import { CommentContextKeys } from '../../../../comments/common/commentContextKeys.js';
import { AGENTS_WINDOW_EDITOR_COMMENTS_SETTING } from '../../../../comments/common/commentsConfiguration.js';
import { MultiDiffEditorInput } from '../../../../multiDiffEditor/browser/multiDiffEditorInput.js';
import { MultiDiffEditorItem } from '../../../../multiDiffEditor/browser/multiDiffSourceResolverService.js';
import { SessionChangesEditorInput } from '../../../../sessionChanges/browser/sessionChangesEditorInput.js';
import { AgentFeedbackWorkbenchCommentsContribution, registerAgentFeedbackWorkbenchCommentActions } from '../../../browser/agentFeedback/agentFeedbackWorkbenchComments.js';
import { AGENTS_WINDOW_PR_COMMENTS_SETTING } from '../../../browser/agentFeedback/agentFeedbackEditorUtils.js';
import { AGENT_FEEDBACK_NEW_SESSION_RESOURCE, IAgentFeedbackChangeEvent, IAgentFeedbackCommentRevealEvent, IAgentFeedbackContext, IAgentFeedbackService } from '../../../browser/agentFeedback.js';
import { AgentFeedbackKind, AgentFeedbackState, IAgentFeedback } from '../../../browser/agentFeedbackModel.js';
import { ICodeReviewService, ICodeReviewSuggestion, IPRReviewCommentTarget, IPRReviewState, PRReviewStateKind } from '../../../browser/codeReviewService.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService } from '../../../../../services/layout/browser/layoutService.js';
import { IGitHubPullRequestRef, ISessionFileChange } from '../../../../../services/sessions/common/session.js';
import { ISessionChangesService } from '../../../../../services/sessions/common/sessionChangesService.js';
import { TestEditorInput, workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';

suite('Agent Feedback Workbench Comments', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => sinon.restore());

	const resource = URI.parse('file:///file.ts');
	const sessionResource = URI.parse('test://session/1');

	function createCommentService(log: string[] = []) {
		const onDidDeleteDataProvider = store.add(new Emitter<string | undefined>());
		const commentChanges: CommentThreadChangedEvent<Range>[] = [];
		let registeredController: ICommentController | undefined;
		let commentingRangesUpdates = 0;
		const commentService = new class extends mock<ICommentService>() {
			override readonly onDidDeleteDataProvider = onDidDeleteDataProvider.event;
			override registerCommentController(_owner: string, controller: ICommentController): void {
				log.push('register');
				registeredController = controller;
			}
			override unregisterCommentController(): void {
				log.push('unregister');
				registeredController = undefined;
			}
			override getCommentController(): ICommentController | undefined {
				return registeredController;
			}
			override updateCommentingRanges(): void {
				commentingRangesUpdates++;
			}
			override updateComments(_owner: string, event: CommentThreadChangedEvent<Range>): void {
				commentChanges.push(event);
			}
		}();
		const unregisterAll = () => {
			log.push('unregisterAll');
			registeredController = undefined;
			onDidDeleteDataProvider.fire(undefined);
		};
		return { commentService, commentChanges, unregisterAll, getCommentingRangesUpdates: () => commentingRangesUpdates };
	}

	function createFeedbackService(initialFeedback: readonly IAgentFeedback[] = [], visibleResolvedFeedbackIds: ReadonlySet<string> = new Set(), calls: string[] = []) {
		let feedback = initialFeedback;
		const changes: ISessionFileChange[] = [];
		let isAgentHostSession = false;
		let fileSession: URI | undefined = sessionResource;
		let addedFeedbackText: string | undefined;
		let addedFeedback: { readonly range: IRange; readonly context: IAgentFeedbackContext | undefined } | undefined;
		const addedFeedbackSessions: string[] = [];
		const onDidChangeFeedback = store.add(new Emitter<IAgentFeedbackChangeEvent>());
		const onDidRevealSessionComment = store.add(new Emitter<IAgentFeedbackCommentRevealEvent>());
		const feedbackService = new class extends mock<IAgentFeedbackService>() {
			override readonly onDidChangeFeedback = onDidChangeFeedback.event;
			override readonly onDidChangeFeedbackVisibility = Event.None;
			override readonly onDidChangeFeedbackScope = Event.None;
			override readonly onDidRevealSessionComment = onDidRevealSessionComment.event;
			override getFeedbackSessionResource(): URI | undefined {
				return fileSession;
			}
			override getFeedback(): readonly IAgentFeedback[] {
				return feedback;
			}
			override getChatChanges(): readonly ISessionFileChange[] {
				return changes;
			}
			override getVisibleResolvedFeedbackIds(): ReadonlySet<string> {
				return visibleResolvedFeedbackIds;
			}
			override isAgentHostSession(): boolean {
				return isAgentHostSession;
			}
			override hasLoadedFeedback(): boolean {
				return true;
			}
			override addFeedback(addedSessionResource: URI, resourceUri: URI, range: IRange, text: string, _suggestion?: ICodeReviewSuggestion, context?: IAgentFeedbackContext): IAgentFeedback {
				addedFeedbackText = text;
				addedFeedback = { range, context };
				addedFeedbackSessions.push(`${text}: ${addedSessionResource.toString()}`);
				calls.push(`addFeedback:${text}`);
				const id = addedFeedbackSessions.length === 1 ? 'added' : `added-${addedFeedbackSessions.length}`;
				const item = { id, text, resourceUri, range, sessionResource: addedSessionResource, kind: AgentFeedbackKind.UserReview, state: AgentFeedbackState.Accepted };
				setFeedback([...feedback, item]);
				return item;
			}
			override acceptFeedback(_sessionResource: URI, feedbackId: string): void {
				calls.push(`acceptFeedback:${feedbackId}`);
			}
			override updateFeedback(_sessionResource: URI, feedbackId: string, text: string): void {
				calls.push(`updateFeedback:${feedbackId}:${text}`);
			}
			override addReply(_sessionResource: URI, feedbackId: string, text: string): void {
				calls.push(`addReply:${feedbackId}:${text}`);
			}
			override removeFeedback(_sessionResource: URI, feedbackId: string): void {
				calls.push(`removeFeedback:${feedbackId}`);
			}
			override hideFeedbackInEditor(_sessionResource: URI, feedbackId: string): void {
				calls.push(`hideFeedbackInEditor:${feedbackId}`);
			}
			override setNavigationAnchor(_sessionResource: URI, itemId: string | undefined): void {
				calls.push(`setNavigationAnchor:${itemId}`);
			}
		}();
		const setFeedback = (newFeedback: readonly IAgentFeedback[]) => {
			feedback = newFeedback;
			onDidChangeFeedback.fire({ sessionResource, feedbackItems: newFeedback });
		};
		const reveal = (commentId: string) => onDidRevealSessionComment.fire({ sessionResource, commentId, resourceUri: resource });
		const setAgentHostSession = (value: boolean) => {
			isAgentHostSession = value;
		};
		const setFileSession = (value: URI | undefined) => {
			fileSession = value;
		};
		return { feedbackService, changes, setFeedback, reveal, setAgentHostSession, setFileSession, getAddedFeedbackText: () => addedFeedbackText, getAddedFeedback: () => addedFeedback, addedFeedbackSessions };
	}

	function createCodeReviewService(calls: string[] = [], initialPullRequests: readonly IGitHubPullRequestRef[] = []) {
		const prReviewState = observableValue<IPRReviewState>('prReviewState', { kind: PRReviewStateKind.None });
		let pullRequests = initialPullRequests;
		let isNextTargetsRequestCancelled = false;
		let knownDiffLine: number | undefined;
		const prefetches: string[] = [];
		// Only the second line is part of the pull request's diff.
		const getTargets = (range: IRange, pullRequest?: Pick<IGitHubPullRequestRef, 'owner' | 'repo' | 'number'>, diffLine = 2): readonly IPRReviewCommentTarget[] => range.startLineNumber === diffLine
			? pullRequests
				.filter(candidate => !pullRequest || candidate.number === pullRequest.number)
				.map(target => ({ pullRequest: target, commitId: 'commit', path: 'file.ts', startLine: undefined, line: diffLine }))
			: [];
		const codeReviewService = new class extends mock<ICodeReviewService>() {
			override getPRReviewState() {
				return prReviewState;
			}
			override getPRReviewCommentPullRequests(): readonly IGitHubPullRequestRef[] {
				return pullRequests;
			}
			override async getPRReviewCommentTargets(_sessionResource: URI, _resource: URI, range: IRange, _currentContent: string, pullRequest?: Pick<IGitHubPullRequestRef, 'owner' | 'repo' | 'number'>): Promise<readonly IPRReviewCommentTarget[]> {
				calls.push(`getPRReviewCommentTargets:${Range.lift(range)}:#${pullRequest?.number ?? 'any'}`);
				if (isNextTargetsRequestCancelled) {
					isNextTargetsRequestCancelled = false;
					throw new CancellationError();
				}
				return getTargets(range, pullRequest);
			}
			override peekPRReviewCommentTargets(_sessionResource: URI, _resource: URI, range: IRange): readonly IPRReviewCommentTarget[] | undefined {
				return knownDiffLine === undefined ? undefined : getTargets(range, undefined, knownDiffLine);
			}
			override prefetchPRReviewCommentTargets(_sessionResource: URI, resource: URI): void {
				prefetches.push(resource.toString());
			}
			override async createPRReviewComment(target: IPRReviewCommentTarget, body: string): Promise<void> {
				calls.push(`createPRReviewComment:#${target.pullRequest.number}:${target.line}:${body}`);
			}
			override async resolvePRReviewThread(_sessionResource: URI, commentId: string): Promise<void> {
				calls.push(`resolvePRReviewThread:${commentId}`);
			}
			override markPRReviewCommentConverted(_sessionResource: URI, commentId: string): void {
				calls.push(`markPRReviewCommentConverted:${commentId}`);
			}
		}();
		const cancelNextTargetsRequest = () => {
			isNextTargetsRequestCancelled = true;
		};
		const setPullRequests = (value: readonly IGitHubPullRequestRef[]) => {
			pullRequests = value;
		};
		/** The line of the diff that what is known of GitHub's answer includes, or `undefined` when nothing is known. */
		const setKnownDiffLine = (value: number | undefined) => {
			knownDiffLine = value;
		};
		return { codeReviewService, prReviewState, cancelNextTargetsRequest, setPullRequests, setKnownDiffLine, prefetches };
	}

	const codeEditorService = new class extends mock<ICodeEditorService>() {
		override getFocusedCodeEditor(): ICodeEditor | null {
			return null;
		}
		override listCodeEditors(): readonly ICodeEditor[] {
			return [];
		}
	}();

	const modelService = new class extends mock<IModelService>() {
		override getModel(): ITextModel {
			return new class extends mock<ITextModel>() {
				override getFullModelRange(): Range {
					return new Range(1, 1, 20, 1);
				}
			}();
		}
	}();

	function createContribution(
		commentService: ICommentService,
		feedbackService: IAgentFeedbackService,
		codeReviewService: ICodeReviewService,
		configuration: TestConfigurationService,
		options: { models?: IModelService; codeEditors?: ICodeEditorService; editors?: IEditorService['editors']; connections?: IAgentHostConnectionsService } = {},
	) {
		return store.add(new AgentFeedbackWorkbenchCommentsContribution(
			commentService, feedbackService, codeReviewService, options.models ?? modelService, options.codeEditors ?? codeEditorService, configuration,
			upcastPartial<IEditorService>({ editors: options.editors ?? [], onDidEditorsChange: Event.None }),
			options.connections ?? upcastPartial<IAgentHostConnectionsService>({ getConnectionByAuthority: () => undefined }),
		));
	}

	async function addDiffFeedback(contribution: AgentFeedbackWorkbenchCommentsContribution, target: URI) {
		await contribution.createCommentThreadTemplate(target, new Range(2, 1, 2, 5));
		const [template] = (await contribution.getDocumentComments(target)).threads;
		assert.ok(template?.isTemplate);
		await contribution.submitCommentThread(template, 'Check this');
		return (await contribution.getDocumentComments(target)).threads;
	}

	test('registers the comment controller only while the setting is enabled', async () => {
		const log: string[] = [];
		const { commentService, unregisterAll } = createCommentService(log);
		const { feedbackService } = createFeedbackService();
		const { codeReviewService } = createCodeReviewService();
		const configurationService = new TestConfigurationService({ [AGENTS_WINDOW_EDITOR_COMMENTS_SETTING]: false });
		const setEnabled = (enabled: boolean) => {
			log.push(enabled ? 'enable' : 'disable');
			configurationService.setUserConfiguration(AGENTS_WINDOW_EDITOR_COMMENTS_SETTING, enabled);
			configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === AGENTS_WINDOW_EDITOR_COMMENTS_SETTING }));
		};
		const contribution = createContribution(commentService, feedbackService, codeReviewService, configurationService);

		unregisterAll();
		setEnabled(true);
		await contribution.createCommentThreadTemplate(resource, new Range(1, 1, 1, 1));
		unregisterAll();
		setEnabled(false);
		setEnabled(true);
		const reenabledCommentInfo = await contribution.getDocumentComments(resource);

		assert.deepStrictEqual({
			log,
			reenabledThreads: reenabledCommentInfo.threads,
		}, {
			log: ['unregisterAll', 'enable', 'register', 'unregisterAll', 'register', 'disable', 'unregister', 'enable', 'register'],
			reenabledThreads: [],
		});
	});

	test('adapts agent feedback to comment threads', async () => {
		const { commentService, commentChanges } = createCommentService();
		const { feedbackService, getAddedFeedbackText } = createFeedbackService([
			{
				id: 'feedback',
				text: 'Please change this',
				resourceUri: resource,
				range: new Range(2, 1, 2, 5),
				sessionResource,
				kind: AgentFeedbackKind.UserReview,
				state: AgentFeedbackState.Accepted,
				replies: [{ text: 'Fixed', author: 'agent' }],
			},
			{
				id: 'resolved',
				text: 'Hidden',
				resourceUri: resource,
				range: new Range(3, 1, 3, 5),
				sessionResource,
				kind: AgentFeedbackKind.UserReview,
				state: AgentFeedbackState.Resolved,
			},
		]);
		const { codeReviewService } = createCodeReviewService();
		const configurationService = new TestConfigurationService({ [AGENTS_WINDOW_EDITOR_COMMENTS_SETTING]: true });
		const contribution = createContribution(commentService, feedbackService, codeReviewService, configurationService);

		const commentInfo = await contribution.getDocumentComments(resource);
		await contribution.createCommentThreadTemplate(resource, new Range(5, 1, 5, 5));
		const template = (await contribution.getDocumentComments(resource)).threads.find(thread => thread.isTemplate);
		assert.ok(template);
		await contribution.submitCommentThread(template, ' Local feedback ');

		assert.deepStrictEqual({
			commentingRanges: commentInfo.commentingRanges,
			templateCanReply: template.canReply,
			threads: commentInfo.threads.map(thread => ({
				range: thread.range,
				canReply: thread.canReply,
				comments: thread.comments?.map(comment => ({ body: comment.body, userName: comment.userName })),
			})),
			addedFeedbackText: getAddedFeedbackText(),
			commentChanges: commentChanges.map(change => ({
				added: change.added.map(thread => thread.threadId),
				removed: change.removed.map(thread => thread.threadId),
			})),
		}, {
			commentingRanges: {
				resource,
				ranges: [new Range(1, 1, 20, 1)],
				fileComments: false,
				showRangeBar: false,
			},
			templateCanReply: true,
			threads: [{
				range: new Range(2, 1, 2, 5),
				canReply: true,
				comments: [
					{ body: new MarkdownString('Please change this'), userName: 'You' },
					{ body: new MarkdownString('Fixed'), userName: 'Agent' },
				],
			}],
			addedFeedbackText: 'Local feedback',
			commentChanges: [
				{ added: ['agentFeedback-template-1'], removed: [] },
				{ added: [], removed: ['agentFeedback-template-1'] },
			],
		});
	});

	test('adds feedback on a non-default Changes diff to the file and restores it on a new snapshot', async () => {
		const mapper = createAgentHostResourceUriMapper(LOCAL_AGENT_HOST_AUTHORITY);
		const snapshot = (revision: string) => toAgentHostContentUri(URI.parse(`opaque-content:/${revision}`), LOCAL_AGENT_HOST_AUTHORITY, resource);
		const original = snapshot('before');
		const modified = snapshot('after');
		const next = snapshot('next');
		const resources = observableValue('resources', [new MultiDiffEditorItem(original, modified, resource)]);
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IWorkbenchLayoutService, { onDidChangePartVisibility: Event.None, isVisible: () => true });
		instantiationService.stub(ISessionChangesService, {
			getChangesEditorFileCount: () => constObservable(1),
			getSessionResource: () => sessionResource,
			getChatResource: () => undefined,
		});
		instantiationService.stubInstance(MultiDiffEditorInput, {
			resources,
			getViewModel: async () => upcastPartial({}),
			dispose() { },
		});
		const input = store.add(instantiationService.createInstance(SessionChangesEditorInput, URI.parse('test:changes')));
		const { feedbackService, setFeedback } = createFeedbackService();
		const { codeReviewService } = createCodeReviewService();
		const configuration = new TestConfigurationService({ [AGENTS_WINDOW_EDITOR_COMMENTS_SETTING]: true });
		const contribution = createContribution(createCommentService().commentService, feedbackService, codeReviewService, configuration, { editors: [input] });
		// The tab resolves after feedback is already in use, and can change its changeset without reopening.
		await contribution.getDocumentComments(resource);
		await input.getViewModel();
		const [submitted] = await addDiffFeedback(contribution, modified);
		const [added] = feedbackService.getFeedback();
		setFeedback([{ ...added, replies: [{ author: 'agent', text: 'Done' }] }]);
		const [background] = (await contribution.getDocumentComments(modified)).threads;
		resources.set([new MultiDiffEditorItem(modified, next, resource)], undefined);
		assert.deepStrictEqual({
			file: added.resourceUri.toString(),
			sameThread: background === submitted,
			reply: background.comments?.[1].body,
			original: (await contribution.getDocumentComments(modified)).commentingRanges.ranges,
			next: (await contribution.getDocumentComments(next)).threads.map(thread => thread.resource),
		}, { file: resource.toString(), sameThread: true, reply: new MarkdownString('Done'), original: [], next: [next.toString()] });
		contribution.dispose();

		const hostResource = mapper.toAgentHost(added.resourceUri).toString();
		const restored = createFeedbackService([{ ...added, resourceUri: mapper.fromAgentHost(URI.parse(hostResource)) }]);
		restored.changes.push({ uri: resource, originalUri: original, modifiedUri: next, insertions: 1, deletions: 0 });
		const reopened = createContribution(createCommentService().commentService, restored.feedbackService, codeReviewService, configuration);
		const [fileThread] = (await reopened.getDocumentComments(resource)).threads;
		const [diffThread] = (await reopened.getDocumentComments(next)).threads;
		fileThread.collapsibleState = CommentThreadCollapsibleState.Collapsed;
		diffThread.collapsibleState = CommentThreadCollapsibleState.Collapsed;
		restored.reveal(diffThread.threadId);
		assert.deepStrictEqual([fileThread, diffThread].map(thread => [thread.resource, thread.collapsibleState]), [
			[resource.toString(), CommentThreadCollapsibleState.Collapsed],
			[next.toString(), CommentThreadCollapsibleState.Expanded],
		]);
	});

	test('offers feedback only on the modified snapshot of a standalone diff and anchors it to the file on its host', async () => {
		const hostFile = URI.parse('file:///repo/example.ts');
		const configuration = new TestConfigurationService({ [AGENTS_WINDOW_EDITOR_COMMENTS_SETTING]: true });
		const { codeReviewService } = createCodeReviewService();
		for (const { name, resourceUris, toClient } of agentHostConnectionKinds) {
			const authority = resourceUris.connectionAuthority ?? LOCAL_AGENT_HOST_AUTHORITY;
			const original = toAgentHostContentUri(URI.parse('opaque-content:/before'), authority, hostFile);
			const modified = toAgentHostContentUri(URI.parse('opaque-content:/after'), authority, hostFile);
			const diff = store.add(new DiffEditorInput(undefined, undefined,
				store.add(new TestEditorInput(original, 'test')),
				store.add(new TestEditorInput(modified, 'test')),
				undefined, upcastPartial<IEditorService>({})));
			const connections = upcastPartial<IAgentHostConnectionsService>({
				getConnectionByAuthority: candidate => candidate === authority ? upcastPartial<IAgentConnection>({ resourceUris }) : undefined,
			});
			const { feedbackService } = createFeedbackService();
			const contribution = createContribution(createCommentService().commentService, feedbackService, codeReviewService, configuration, { editors: [diff], connections });
			await contribution.createCommentThreadTemplate(original, new Range(2, 1, 2, 5));
			const after = await addDiffFeedback(contribution, modified);
			const [added] = feedbackService.getFeedback();
			const before = await contribution.getDocumentComments(original);
			assert.deepStrictEqual({
				file: added.resourceUri.toString(),
				host: resourceUris.toAgentHost(added.resourceUri).toString(),
				original: { ranges: before.commentingRanges.ranges, threads: before.threads },
				modified: after.map(thread => [thread.resource, thread.range, thread.collapsibleState, thread.comments?.[0].body]),
			}, {
				file: toClient(hostFile).toString(),
				host: hostFile.toString(),
				original: { ranges: [], threads: [] },
				modified: [[modified.toString(), new Range(2, 1, 2, 5), CommentThreadCollapsibleState.Expanded, new MarkdownString('Check this')]],
			}, name);
		}
	});

	test('a standalone multi-diff uses the file targets for edits and deletions', async () => {
		const original = URI.parse('snapshot:/file.ts?before');
		const modified = URI.parse('snapshot:/file.ts?after');
		const deleted = URI.parse('snapshot:/deleted.ts?before');
		const deletedFile = URI.file('/deleted.ts');
		const emptySide = URI.from({ scheme: Schemas.inMemory, path: '/synthetic/empty' });
		const instantiationService = workbenchInstantiationService(undefined, store);
		const input = store.add(instantiationService.createInstance(MultiDiffEditorInput, URI.parse('multi-diff-editor:test'), 'Test', [
			new MultiDiffEditorItem(original, modified, resource),
			new MultiDiffEditorItem(deleted, undefined, deletedFile),
		], false));
		const { feedbackService } = createFeedbackService();
		const configuration = new TestConfigurationService({ [AGENTS_WINDOW_EDITOR_COMMENTS_SETTING]: true });
		const contribution = createContribution(createCommentService().commentService, feedbackService, createCodeReviewService().codeReviewService, configuration, { editors: [input] });
		await addDiffFeedback(contribution, modified);
		const deletedThreads = await addDiffFeedback(contribution, deleted);
		assert.deepStrictEqual({
			original: (await contribution.getDocumentComments(original)).commentingRanges.ranges,
			empty: (await contribution.getDocumentComments(emptySide)).commentingRanges.ranges,
			files: feedbackService.getFeedback().map(item => item.resourceUri.toString()),
			deleted: deletedThreads.map(thread => thread.resource),
		}, { original: [], empty: [], files: [resource.toString(), deletedFile.toString()], deleted: [deleted.toString()] });
	});

	test('shows file feedback and review comments on the modified side, or the original for a deletion', async () => {
		const original = URI.parse('snapshot:/file.ts?before');
		const modified = URI.parse('snapshot:/file.ts?after');
		const range = new Range(1, 1, 1, 5);
		const { feedbackService, changes, setFeedback } = createFeedbackService([
			{ id: 'agent', text: 'Agent', resourceUri: resource, range, sessionResource, kind: AgentFeedbackKind.AgentReview, state: AgentFeedbackState.Created },
			{ id: 'other', text: 'Other host', resourceUri: URI.parse('other://host/file.ts'), range, sessionResource, kind: AgentFeedbackKind.UserReview, state: AgentFeedbackState.Accepted },
		]);
		const { codeReviewService, prReviewState } = createCodeReviewService();
		prReviewState.set({
			kind: PRReviewStateKind.Loaded, incompletePullRequests: [],
			comments: [{ id: 'review', pullRequest: { owner: 'owner', repo: 'repo', number: 1, uri: URI.parse('https://github.com/owner/repo/pull/1') }, uri: resource, range, body: 'Review', author: 'reviewer' }],
		}, undefined);
		const configuration = new TestConfigurationService({ [AGENTS_WINDOW_EDITOR_COMMENTS_SETTING]: true });
		const contribution = createContribution(createCommentService().commentService, feedbackService, codeReviewService, configuration);
		changes.push({ uri: resource, originalUri: original, modifiedUri: modified, insertions: 1, deletions: 1 });
		const before = await contribution.getDocumentComments(original);
		const after = (await contribution.getDocumentComments(modified)).threads;
		changes[0] = { uri: resource, originalUri: original, insertions: 0, deletions: 1 };
		const deleted = await contribution.getDocumentComments(original);
		setFeedback([]);
		const ids = ['agentFeedback:agent', 'prReview:review'];
		assert.deepStrictEqual({
			before: { threads: before.threads, ranges: before.commentingRanges.ranges },
			after: after.map(thread => thread.threadId),
			deleted: { ids: deleted.threads.map(thread => thread.threadId), ranges: deleted.commentingRanges.ranges },
			disposed: [after[0].isDisposed, deleted.threads[0].isDisposed],
		}, { before: { threads: [], ranges: [] }, after: ids, deleted: { ids, ranges: [new Range(1, 1, 20, 1)] }, disposed: [true, true] });
	});

	test('keeps a feedback thread and its collapsible state until the feedback is removed', async () => {
		const { commentService } = createCommentService();
		const feedback: IAgentFeedback = { id: 'feedback', text: 'Please change this', resourceUri: resource, range: new Range(2, 1, 2, 5), sessionResource, kind: AgentFeedbackKind.UserReview, state: AgentFeedbackState.Accepted };
		const { feedbackService, setFeedback } = createFeedbackService([feedback]);
		const { codeReviewService } = createCodeReviewService();
		const configurationService = new TestConfigurationService({ [AGENTS_WINDOW_EDITOR_COMMENTS_SETTING]: true });
		const contribution = createContribution(commentService, feedbackService, codeReviewService, configurationService);

		const [thread] = (await contribution.getDocumentComments(resource)).threads;
		const initialCollapsibleState = thread.collapsibleState;
		const collapsibleStateChanges: (CommentThreadCollapsibleState | undefined)[] = [];
		store.add(thread.onDidChangeCollapsibleState(state => collapsibleStateChanges.push(state)));
		thread.collapsibleState = CommentThreadCollapsibleState.Collapsed;
		setFeedback([{ ...feedback, text: 'Please change this instead' }]);
		const [refreshedThread] = (await contribution.getDocumentComments(resource)).threads;
		const refreshed = {
			isSameThread: refreshedThread === thread,
			collapsibleState: refreshedThread.collapsibleState,
			comments: refreshedThread.comments?.map(comment => comment.body),
		};
		setFeedback([]);

		assert.deepStrictEqual({ initialCollapsibleState, collapsibleStateChanges, refreshed, isDisposed: thread.isDisposed }, {
			initialCollapsibleState: CommentThreadCollapsibleState.Expanded,
			collapsibleStateChanges: [CommentThreadCollapsibleState.Collapsed],
			refreshed: {
				isSameThread: true,
				collapsibleState: CommentThreadCollapsibleState.Collapsed,
				comments: [new MarkdownString('Please change this instead')],
			},
			isDisposed: true,
		});
	});

	test('shows pull request review comments and expands revealed threads', async () => {
		const { commentService, getCommentingRangesUpdates } = createCommentService();
		const { feedbackService, reveal, setAgentHostSession } = createFeedbackService([
			{ id: 'open', text: 'Please change this', resourceUri: resource, range: new Range(2, 1, 2, 5), sessionResource, kind: AgentFeedbackKind.UserReview, state: AgentFeedbackState.Accepted },
			{ id: 'resolved', text: 'Done', resourceUri: resource, range: new Range(3, 1, 3, 5), sessionResource, kind: AgentFeedbackKind.UserReview, state: AgentFeedbackState.Resolved },
			// An Agent Host mirrors pull request review comments as agent feedback.
			{ id: 'mirrored', text: 'Use a helper', resourceUri: resource, range: new Range(5, 1, 5, 5), sessionResource, kind: AgentFeedbackKind.PRReview, sourcePRReviewCommentId: 'mirroredReview', sourcePRReviewCommentAuthor: 'reviewer', state: AgentFeedbackState.Created },
		], new Set(['resolved']));
		const { codeReviewService, prReviewState } = createCodeReviewService();
		const configurationService = new TestConfigurationService({ [AGENTS_WINDOW_EDITOR_COMMENTS_SETTING]: true });
		const contribution = createContribution(commentService, feedbackService, codeReviewService, configurationService);

		// Navigation reveals a comment while its editor is still opening, before its thread exists.
		reveal('agentFeedback:resolved');
		const resolvedThread = (await contribution.getDocumentComments(resource)).threads[1];
		const revealedBeforeCreation = resolvedThread.collapsibleState;
		resolvedThread.collapsibleState = CommentThreadCollapsibleState.Collapsed;
		reveal('agentFeedback:resolved');
		const revealedAfterCreation = resolvedThread.collapsibleState;
		prReviewState.set({
			kind: PRReviewStateKind.Loaded,
			incompletePullRequests: [],
			comments: [{ id: 'review', pullRequest: { owner: 'owner', repo: 'repo', number: 1, uri: URI.parse('https://github.com/owner/repo/pull/1') }, uri: resource, range: new Range(4, 1, 4, 1), body: 'Use a constant', author: 'reviewer' }],
		}, undefined);
		const commentingRangesUpdates = getCommentingRangesUpdates();
		const threads = (await contribution.getDocumentComments(resource)).threads;
		// The editor doesn't show the review comments of an Agent Host session whose feedback has loaded, which mirrors them.
		setAgentHostSession(true);
		prReviewState.set({ kind: PRReviewStateKind.Loading }, undefined);

		assert.deepStrictEqual({
			revealedBeforeCreation,
			revealedAfterCreation,
			commentingRangesUpdates,
			commentingRangesUpdatesInAgentHostSession: getCommentingRangesUpdates(),
			threads: threads.map(thread => ({
				threadId: thread.threadId,
				label: thread.label,
				canReply: thread.canReply,
				collapsibleState: thread.collapsibleState,
				comments: thread.comments?.map(comment => ({ body: comment.body, userName: comment.userName })),
			})),
		}, {
			revealedBeforeCreation: CommentThreadCollapsibleState.Expanded,
			revealedAfterCreation: CommentThreadCollapsibleState.Expanded,
			commentingRangesUpdates: 1,
			commentingRangesUpdatesInAgentHostSession: 1,
			threads: [
				{ threadId: 'agentFeedback:open', label: 'Agent Feedback', canReply: true, collapsibleState: CommentThreadCollapsibleState.Expanded, comments: [{ body: new MarkdownString('Please change this'), userName: 'You' }] },
				{ threadId: 'agentFeedback:resolved', label: 'Agent Feedback', canReply: false, collapsibleState: CommentThreadCollapsibleState.Expanded, comments: [{ body: new MarkdownString('Done'), userName: 'You' }] },
				{ threadId: 'prReview:review', label: 'Pull Request Review', canReply: true, collapsibleState: CommentThreadCollapsibleState.Expanded, comments: [{ body: new MarkdownString('Use a constant'), userName: 'reviewer' }] },
				{ threadId: 'agentFeedback:mirrored', label: 'Pull Request Review', canReply: true, collapsibleState: CommentThreadCollapsibleState.Expanded, comments: [{ body: new MarkdownString('Use a helper'), userName: 'reviewer' }] },
			],
		});
	});

	test('offers the actions of the agent feedback widget on each comment', async () => {
		store.add(registerAgentFeedbackWorkbenchCommentActions());
		const calls: string[] = [];
		const { commentService } = createCommentService();
		const feedback = (id: string, line: number, kind: AgentFeedbackKind, state: AgentFeedbackState): IAgentFeedback => ({ id, text: id, resourceUri: resource, range: new Range(line, 1, line, 5), sessionResource, kind, state });
		const { feedbackService } = createFeedbackService([
			{ ...feedback('created', 2, AgentFeedbackKind.AgentReview, AgentFeedbackState.Created), replies: [{ text: 'More', author: 'user' }] },
			feedback('accepted', 3, AgentFeedbackKind.UserReview, AgentFeedbackState.Accepted),
			feedback('resolved', 4, AgentFeedbackKind.UserReview, AgentFeedbackState.Resolved),
			feedback('submitted', 5, AgentFeedbackKind.UserReview, AgentFeedbackState.Submitted),
		], new Set(['resolved']), calls);
		const { codeReviewService, prReviewState } = createCodeReviewService(calls);
		prReviewState.set({
			kind: PRReviewStateKind.Loaded,
			incompletePullRequests: [],
			comments: [{ id: 'review', pullRequest: { owner: 'owner', repo: 'repo', number: 1, uri: URI.parse('https://github.com/owner/repo/pull/1') }, uri: resource, range: new Range(6, 1, 6, 1), body: 'Use a constant', author: 'reviewer' }],
		}, undefined);
		const configurationService = new TestConfigurationService({ [AGENTS_WINDOW_EDITOR_COMMENTS_SETTING]: true });
		const contribution = createContribution(commentService, feedbackService, codeReviewService, configurationService);
		const instantiationService = store.add(new TestInstantiationService(new ServiceCollection([ICommentService, commentService])));

		const threads = new Map((await contribution.getDocumentComments(resource)).threads.map(thread => [thread.threadId, thread]));
		const getMenu = (menuId: MenuId, comment: Comment | undefined) => {
			const values: Record<string, unknown> = {
				[ChatContextKeys.enabled.key]: true,
				[CommentContextKeys.commentControllerContext.key]: 'vscode.agentFeedback',
				[CommentContextKeys.commentContext.key]: comment?.contextValue,
			};
			const context: IContext = { getValue: <T>(key: string) => values[key] as T | undefined };
			return MenuRegistry.getMenuItems(menuId)
				.filter(isIMenuItem)
				.filter(item => item.command.id.startsWith('agentFeedback.comment.') && (item.when?.evaluate(context) ?? true))
				.sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || (a.order ?? 0) - (b.order ?? 0))
				.map(item => `${item.group}: ${typeof item.command.title === 'string' ? item.command.title : item.command.title.value}`);
		};
		const menus = Object.fromEntries([...threads].map(([threadId, thread]) => [threadId, (thread.comments ?? []).map(comment => getMenu(MenuId.CommentTitle, comment))]));
		const editMenu = getMenu(MenuId.CommentActions, threads.get('agentFeedback:accepted')?.comments?.[0]);

		const run = (id: string, threadId: string, text?: string) => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(id)!.handler(accessor, { thread: threads.get(threadId), commentUniqueId: 1, text }));
		const getMode = () => threads.get('agentFeedback:accepted')?.comments?.[0].mode;
		await run('agentFeedback.comment.share', 'agentFeedback:created');
		await run('agentFeedback.comment.edit', 'agentFeedback:accepted');
		const modeWhileEditing = getMode();
		await run('agentFeedback.comment.saveEdit', 'agentFeedback:accepted', ' Edited ');
		const modeAfterSaving = getMode();
		await contribution.submitCommentThread(threads.get('agentFeedback:accepted')!, ' Added ');
		await run('agentFeedback.comment.delete', 'agentFeedback:accepted');
		await run('agentFeedback.comment.hide', 'agentFeedback:resolved');
		await run('agentFeedback.comment.resolvePullRequestComment', 'prReview:review');
		await run('agentFeedback.comment.share', 'prReview:review');

		assert.deepStrictEqual({
			menus,
			editMenu,
			modeWhileEditing,
			modeAfterSaving,
			replyLabel: contribution.getSubmitCommentThreadLabel(threads.get('agentFeedback:accepted')!),
			calls,
		}, {
			menus: {
				'agentFeedback:created': [
					['1_modify: Edit', '2_share: Share Comment with Agent', '2_share: Delete', 'inline: Share Comment with Agent', 'inline: Delete'],
					[],
				],
				'agentFeedback:accepted': [['1_modify: Edit', '2_share: Delete', 'inline: Edit', 'inline: Delete']],
				'agentFeedback:resolved': [['inline: Hide']],
				'agentFeedback:submitted': [[]],
				'prReview:review': [['1_modify: Edit', '2_share: Share Comment with Agent', '2_share: Resolve PR Comment', 'inline: Share Comment with Agent', 'inline: Resolve PR Comment']],
			},
			editMenu: ['inline: Save', 'inline: Cancel'],
			modeWhileEditing: CommentMode.Editing,
			modeAfterSaving: CommentMode.Preview,
			replyLabel: 'Add to Comment',
			calls: [
				'acceptFeedback:created',
				'setNavigationAnchor:agentFeedback:created',
				'updateFeedback:accepted:Edited',
				'addReply:accepted:Added',
				'removeFeedback:accepted',
				'hideFeedbackInEditor:resolved',
				'resolvePRReviewThread:review',
				'addFeedback:Use a constant',
				'setNavigationAnchor:agentFeedback:added',
				'markPRReviewCommentConverted:review',
			],
		});
	});

	test('gives the agent the code of a new comment from the editor it was written in', async () => {
		const { commentService } = createCommentService();
		const { feedbackService, getAddedFeedback } = createFeedbackService();
		const { codeReviewService } = createCodeReviewService();
		const model = store.add(createTextModel('const first = 1;\nconst second = 2;\n', null, undefined, resource));
		const textModelService = new class extends mock<IModelService>() {
			override getModel(): ITextModel {
				return model;
			}
		}();
		const editor = new class extends mock<ICodeEditor>() {
			override getId(): string {
				return 'editor';
			}
			override getModel(): ITextModel {
				return model;
			}
		}();
		const editorService = new class extends mock<ICodeEditorService>() {
			override getFocusedCodeEditor(): ICodeEditor | null {
				return null;
			}
			override listCodeEditors(): readonly ICodeEditor[] {
				return [editor];
			}
			override listDiffEditors(): readonly IDiffEditor[] {
				return [];
			}
		}();
		const configurationService = new TestConfigurationService({ [AGENTS_WINDOW_EDITOR_COMMENTS_SETTING]: true });
		const contribution = createContribution(commentService, feedbackService, codeReviewService, configurationService, { models: textModelService, codeEditors: editorService });

		// Clicking the gutter of a line without a selection comments on an empty range at its start.
		await contribution.createCommentThreadTemplate(resource, new Range(2, 1, 2, 1), 'editor');
		const template = (await contribution.getDocumentComments(resource)).threads.find(thread => thread.isTemplate);
		assert.ok(template);
		await contribution.submitCommentThread(template, 'Use a constant');

		assert.deepStrictEqual(getAddedFeedback(), {
			range: new Range(2, 1, 2, 18),
			context: { codeSelection: 'const second = 2;', diffHunks: undefined },
		});
	});

	test('adds a new comment to the session its file had as it was started, also as the file moves to another session, and to none while the file has none; a comment for a new session goes with the session it becomes', async () => {
		const { commentService } = createCommentService();
		const { feedbackService, setFileSession, addedFeedbackSessions } = createFeedbackService();
		const { codeReviewService } = createCodeReviewService();
		const configurationService = new TestConfigurationService({ [AGENTS_WINDOW_EDITOR_COMMENTS_SETTING]: true });
		const contribution = createContribution(commentService, feedbackService, codeReviewService, configurationService);
		const startThenMoveFile = async (text: string, from: URI, to: URI | undefined) => {
			setFileSession(from);
			await contribution.createCommentThreadTemplate(resource, new Range(5, 1, 5, 5));
			const template = (await contribution.getDocumentComments(resource)).threads.find(thread => thread.isTemplate);
			assert.ok(template);
			setFileSession(to);
			await contribution.submitCommentThread(template, text);
		};

		// Such as when an editor window shows another chat that changed the file
		await startThenMoveFile('for a', URI.parse('test://session/a'), URI.parse('test://session/b'));
		await startThenMoveFile('for the new session', AGENT_FEEDBACK_NEW_SESSION_RESOURCE, URI.parse('test://session/created'));
		// Such as when feedback is turned off
		await startThenMoveFile('for no session', URI.parse('test://session/a'), undefined);

		assert.deepStrictEqual(addedFeedbackSessions, ['for a: test://session/a', 'for the new session: test://session/created']);
	});

	test('offers adding a new comment to a pull request on the lines of its changes when the setting offers it and no other comment provider does', async () => {
		store.add(registerAgentFeedbackWorkbenchCommentActions());
		const calls: string[] = [];
		const { commentService, commentChanges } = createCommentService();
		const { feedbackService } = createFeedbackService([], new Set(), calls);
		const pullRequest: IGitHubPullRequestRef = { owner: 'owner', repo: 'repo', number: 1, uri: URI.parse('https://github.com/owner/repo/pull/1') };
		const { codeReviewService, prReviewState, cancelNextTargetsRequest, setPullRequests } = createCodeReviewService(calls, [pullRequest]);
		const model = store.add(createTextModel('const first = 1;\nconst second = 2;\n', null, undefined, resource));
		const textModelService = new class extends mock<IModelService>() {
			override getModel(): ITextModel {
				return model;
			}
		}();
		let commentingOwners = ['vscode.agentFeedback'];
		const editor = new class extends mock<ICodeEditor>() {
			override getId(): string {
				return 'editor';
			}
			override getModel(): ITextModel {
				return model;
			}
			override getContribution<T extends IEditorContribution>(): T | null {
				return null;
			}
		}();
		sinon.stub(editor, 'getContribution').returns(new class extends mock<CommentController>() {
			override getCommentingOwners(): string[] {
				return commentingOwners;
			}
		}());
		const editorService = new class extends mock<ICodeEditorService>() {
			override getFocusedCodeEditor(): ICodeEditor | null {
				return null;
			}
			override listCodeEditors(): readonly ICodeEditor[] {
				return [editor];
			}
		}();
		const configurationService = new TestConfigurationService({ [AGENTS_WINDOW_EDITOR_COMMENTS_SETTING]: true, [AGENTS_WINDOW_PR_COMMENTS_SETTING]: false });
		const contribution = createContribution(commentService, feedbackService, codeReviewService, configurationService, { models: textModelService, codeEditors: editorService });
		const notificationService = new class extends mock<INotificationService>() {
			override warn(message: string): void {
				calls.push(`warn:${message}`);
			}
			override error(message: string): void {
				calls.push(`error:${message}`);
			}
		}();
		const instantiationService = store.add(new TestInstantiationService(new ServiceCollection(
			[ICommentService, commentService],
			[INotificationService, notificationService],
			[IQuickInputService, new class extends mock<IQuickInputService>() { }()],
		)));

		const createTemplate = async (line: number) => {
			const changeCount = commentChanges.length;
			await contribution.createCommentThreadTemplate(resource, new Range(line, 1, line, 1));
			// GitHub is asked whether the changes of the pull request include the line once the thread is shown.
			await timeout(0);
			return commentChanges[changeCount].added[0];
		};
		const isOffered = (thread: CommentThread) => {
			const values: Record<string, unknown> = {
				[ChatContextKeys.enabled.key]: true,
				[CommentContextKeys.commentControllerContext.key]: 'vscode.agentFeedback',
				[CommentContextKeys.commentThreadContext.key]: thread.contextValue,
			};
			const context: IContext = { getValue: <T>(key: string) => values[key] as T | undefined };
			return MenuRegistry.getMenuItems(MenuId.CommentThreadActions)
				.filter(isIMenuItem)
				.some(item => item.command.id === 'agentFeedback.commentThread.addPullRequestComment' && (item.when?.evaluate(context) ?? true));
		};
		// The comment widget keeps what was written when the action is cancelled.
		const addPRComment = async (thread: CommentThread, text: string) => {
			try {
				await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand('agentFeedback.commentThread.addPullRequestComment')!.handler(accessor, { thread, text }));
				return 'added';
			} catch (error) {
				return isCancellationError(error) ? 'kept' : String(error);
			}
		};

		const getTemplateState = (thread: CommentThread) => ({ label: thread.label, isOffered: isOffered(thread) });

		// The editor asks for the comments of the file before a new comment is written in it.
		await contribution.getDocumentComments(resource);
		const withoutSetting = await createTemplate(2);
		const templateWithoutSetting = getTemplateState(withoutSetting);
		contribution.deleteCommentThreadMain(withoutSetting.threadId);
		configurationService.setUserConfiguration(AGENTS_WINDOW_PR_COMMENTS_SETTING, true);
		// Right after the window loads, the session's pull request may not be known yet.
		setPullRequests([]);
		const inDiff = await createTemplate(2);
		const outsideDiff = await createTemplate(1);
		const templateBeforePullRequestIsKnown = getTemplateState(inDiff);
		// Once it is, signing in to GitHub replaces its client, which cancels the requests that it was making.
		setPullRequests([pullRequest]);
		cancelNextTargetsRequest();
		prReviewState.set({ kind: PRReviewStateKind.Loading }, undefined);
		await timeout(0);
		const templateWhileSigningIn = getTemplateState(inDiff);
		// The review comments load once GitHub answers with its new client.
		prReviewState.set({ kind: PRReviewStateKind.Loaded, comments: [], incompletePullRequests: [] }, undefined);
		await timeout(0);
		// The user picks between agent feedback and another comment provider, such as the GitHub Pull Requests extension.
		commentingOwners = ['github', 'vscode.agentFeedback'];
		const commentableByOthers = await createTemplate(2);
		const templateCommentableByOthers = getTemplateState(commentableByOthers);
		contribution.deleteCommentThreadMain(commentableByOthers.threadId);
		commentingOwners = ['vscode.agentFeedback'];
		// The comment widget updates the range of a new comment before each of its actions runs, even when it hasn't moved.
		await contribution.updateCommentThreadTemplate(inDiff.commentThreadHandle, new Range(2, 1, 2, 1));
		await timeout(0);

		assert.deepStrictEqual({
			templateWithoutSetting,
			templateBeforePullRequestIsKnown,
			templateWhileSigningIn,
			templateOutsideDiff: getTemplateState(outsideDiff),
			templateInDiff: getTemplateState(inDiff),
			templateCommentableByOthers,
			changedTemplates: commentChanges.flatMap(change => change.changed).map(thread => thread.threadId),
			inDiff: await addPRComment(inDiff, ' Use a constant '),
			remainingTemplates: (await contribution.getDocumentComments(resource)).threads.filter(thread => thread.isTemplate).map(thread => thread.threadId),
			calls,
		}, {
			templateWithoutSetting: { label: 'Agent Feedback', isOffered: false },
			templateBeforePullRequestIsKnown: { label: 'Agent Feedback', isOffered: false },
			templateWhileSigningIn: { label: 'Agent Feedback', isOffered: false },
			templateOutsideDiff: { label: 'Agent Feedback', isOffered: false },
			templateInDiff: { label: 'New Comment', isOffered: true },
			templateCommentableByOthers: { label: 'Agent Feedback', isOffered: false },
			changedTemplates: [inDiff.threadId, inDiff.threadId],
			inDiff: 'added',
			remainingTemplates: [outsideDiff.threadId],
			calls: [
				// The review comments load again after the client is replaced, which cancels the check of the comment in the diff.
				'getPRReviewCommentTargets:[2,1 -> 2,18]:#any',
				'getPRReviewCommentTargets:[1,1 -> 1,17]:#any',
				// They have loaded.
				'getPRReviewCommentTargets:[2,1 -> 2,18]:#any',
				'getPRReviewCommentTargets:[1,1 -> 1,17]:#any',
				'getPRReviewCommentTargets:[2,1 -> 2,18]:#1',
				'createPRReviewComment:#1:2:Use a constant',
			],
		});
	});

	test('opens a new comment with the pull requests that are known to take it, and asks GitHub when none are', async () => {
		const calls: string[] = [];
		const { commentService, commentChanges } = createCommentService();
		const { feedbackService } = createFeedbackService();
		const pullRequest: IGitHubPullRequestRef = { owner: 'owner', repo: 'repo', number: 1, uri: URI.parse('https://github.com/owner/repo/pull/1') };
		const { codeReviewService, prReviewState, setPullRequests, setKnownDiffLine, prefetches } = createCodeReviewService(calls, [pullRequest]);
		const model = store.add(createTextModel('const first = 1;\nconst second = 2;\n', null, undefined, resource));
		const textModelService = new class extends mock<IModelService>() {
			override getModel(): ITextModel {
				return model;
			}
		}();
		const editor = new class extends mock<ICodeEditor>() {
			override getId(): string {
				return 'editor';
			}
			override getModel(): ITextModel {
				return model;
			}
			override getContribution<T extends IEditorContribution>(): T | null {
				return null;
			}
		}();
		const editorService = new class extends mock<ICodeEditorService>() {
			override getFocusedCodeEditor(): ICodeEditor | null {
				return null;
			}
			override listCodeEditors(): readonly ICodeEditor[] {
				return [editor];
			}
		}();
		const configurationService = new TestConfigurationService({ [AGENTS_WINDOW_EDITOR_COMMENTS_SETTING]: true, [AGENTS_WINDOW_PR_COMMENTS_SETTING]: true });
		const contribution = createContribution(commentService, feedbackService, codeReviewService, configurationService, { models: textModelService, codeEditors: editorService });
		const open = (line: number) => {
			void contribution.createCommentThreadTemplate(resource, new Range(line, 1, line, 1));
			const thread = commentChanges[commentChanges.length - 1].added[0];
			return { thread, openedAs: thread.label };
		};

		// The editor asks for the comments of the file when it opens, which can be before the session's pull requests are known.
		setPullRequests([]);
		await contribution.getDocumentComments(resource);
		const prefetchesBeforePullRequestsAreKnown = [...prefetches];
		setPullRequests([pullRequest]);
		prReviewState.set({ kind: PRReviewStateKind.Loading }, undefined);
		setKnownDiffLine(2);
		const inDiff = open(2);
		const outsideDiff = open(1);
		// What is known can be from before a push that added the line to the diff.
		setKnownDiffLine(3);
		const pushed = open(2);
		await timeout(0);

		assert.deepStrictEqual({
			prefetchesBeforePullRequestsAreKnown,
			prefetches,
			openedAs: [inDiff, outsideDiff, pushed].map(({ openedAs }) => openedAs),
			onceGitHubAnswers: [inDiff, outsideDiff, pushed].map(({ thread }) => thread.label),
			calls,
		}, {
			prefetchesBeforePullRequestsAreKnown: [],
			prefetches: [resource.toString()],
			openedAs: ['New Comment', 'Agent Feedback', 'Agent Feedback'],
			onceGitHubAnswers: ['New Comment', 'Agent Feedback', 'New Comment'],
			calls: [
				'getPRReviewCommentTargets:[1,1 -> 1,17]:#any',
				'getPRReviewCommentTargets:[2,1 -> 2,18]:#any',
			],
		});
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { CancellationError, getErrorMessage } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, runOnChange } from '../../../../../base/common/observable.js';
import { getComparisonKey, isEqual } from '../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI, UriComponents } from '../../../../../base/common/uri.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { IRange, Range } from '../../../../../editor/common/core/range.js';
import { Comment, CommentMode, CommentReaction, CommentThread, CommentThreadCollapsibleState, CommentThreadState } from '../../../../../editor/common/languages.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { localize, localize2 } from '../../../../../nls.js';
import { ILocalizedString } from '../../../../../platform/action/common/action.js';
import { Action2, MenuId, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { getAgentHostContentFileUri } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { AgentFeedbackAuthorValue, authorForFeedbackKind } from '../../../../../platform/agentHost/common/meta/agentFeedbackAnnotations.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, ContextKeyExpression } from '../../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { isIChatSessionFileChange2 } from '../../../../common/chatSessionFileChange.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { ICommentController, ICommentInfo, ICommentService, INotebookCommentInfo } from '../../../comments/browser/commentService.js';
import { CommentController } from '../../../comments/browser/commentsController.js';
import { CommentContextKeys } from '../../../comments/common/commentContextKeys.js';
import { AGENTS_WINDOW_EDITOR_COMMENTS_SETTING } from '../../../comments/common/commentsConfiguration.js';
import { ICellRange } from '../../../notebook/common/notebookRange.js';
import { IAgentFeedbackService } from '../agentFeedback.js';
import { AgentFeedbackKind, AgentFeedbackState, IAgentFeedback } from '../agentFeedbackModel.js';
import { ICodeReviewService } from '../codeReviewService.js';
import { IGitHubPullRequestRef } from '../../../../services/sessions/common/session.js';
import { AGENTS_WINDOW_PR_COMMENTS_SETTING, createAgentFeedbackContext, getDraftFeedbackSessionResource, getPRCommentPullRequests, getSessionChangeForResource, isSyntheticDiffResource, observeDiffFiles } from './agentFeedbackEditorUtils.js';
import { acceptIcon, deleteIcon, editIcon, hideIcon } from './agentFeedbackEditorWidget.js';
import { shouldIncludeRawPRReviewComments } from './agentFeedbackService.js';
import { getSessionEditorComments, ISessionEditorComment, SessionEditorCommentSource, toSessionEditorCommentId } from './sessionEditorComments.js';

export const AGENT_FEEDBACK_COMMENT_CONTROLLER_ID = 'vscode.agentFeedback';

function getThreadKey(sessionResource: URI, commentId: string, resource: URI): string {
	return `${getComparisonKey(sessionResource)}\n${commentId}\n${getComparisonKey(resource)}`;
}

/**
 * What can be done with an agent feedback comment, as listed in its context value for the `when` clauses of its actions.
 */
const enum CommentCapability {
	Share = 'share',
	Edit = 'edit',
	/** Edit is offered next to the comment, besides in its More Actions menu. */
	EditInline = 'editInline',
	/** Text can be added to the comment with the reply box of its thread. */
	Reply = 'reply',
	Delete = 'delete',
	ResolvePullRequestComment = 'resolvePR',
	Hide = 'hide',
}

/**
 * Listed in the context value of a new comment thread whose comment can be added to a pull request as a review comment,
 * for the `when` clause of the action that adds it.
 */
const CAN_ADD_PULL_REQUEST_COMMENT = 'canAddPR';

/** The same actions as the agent feedback widget offers for the comment. */
function getCommentCapabilities(comment: ISessionEditorComment): readonly CommentCapability[] {
	if (comment.state === AgentFeedbackState.Submitted) {
		return [];
	}
	if (comment.state === AgentFeedbackState.Resolved) {
		return [CommentCapability.Hide];
	}
	const needsSharing = comment.canConvertToAgentFeedback || comment.state === AgentFeedbackState.Created;
	return [
		...(needsSharing ? [CommentCapability.Share] : comment.kind === AgentFeedbackKind.UserReview ? [CommentCapability.EditInline] : []),
		CommentCapability.Edit,
		CommentCapability.Reply,
		comment.source === SessionEditorCommentSource.PRReview ? CommentCapability.ResolvePullRequestComment : CommentCapability.Delete,
	];
}

class AgentFeedbackCommentThread extends Disposable implements CommentThread<IRange> {

	readonly controllerHandle = 0;
	readonly resource: string;
	readonly onDidChangeInput = Event.None;
	readonly onDidChangeLabel = Event.None;
	readonly onDidChangeInitialCollapsibleState = Event.None;
	readonly onDidChangeState = Event.None;

	private readonly _onDidChangeCollapsibleState = this._register(new Emitter<CommentThreadCollapsibleState | undefined>());
	readonly onDidChangeCollapsibleState = this._onDidChangeCollapsibleState.event;
	private readonly _onDidChangeComments = this._register(new Emitter<readonly Comment[] | undefined>());
	readonly onDidChangeComments = this._onDidChangeComments.event;
	private readonly _onDidChangeCanReply = this._register(new Emitter<boolean>());
	readonly onDidChangeCanReply = this._onDidChangeCanReply.event;

	range: IRange;
	label: string;
	contextValue: string;
	comments: readonly Comment[] = [];
	state = CommentThreadState.Unresolved;
	canReply: boolean;
	initialCollapsibleState: CommentThreadCollapsibleState | undefined;
	isDisposed = false;
	/** The comment that the thread shows, or `undefined` for a new comment that is being written. */
	comment: ISessionEditorComment | undefined;
	/** The editor that a new comment is being written in, which reveals and focuses its widget. */
	editorId: string | undefined;
	/** The pull requests that a new comment can be added to as a review comment, rather than as agent feedback. */
	pullRequests: readonly IGitHubPullRequestRef[] = [];
	/** Counts the checks of which pull requests a new comment can be added to, of which only the latest applies. */
	pullRequestsCheck = 0;
	capabilities: readonly CommentCapability[] = [];
	private _collapsibleState: CommentThreadCollapsibleState;
	private _isEditing = false;

	private constructor(
		readonly commentThreadHandle: number,
		readonly threadId: string,
		readonly sessionResource: URI,
		readonly resourceUri: URI,
		readonly fileUri: URI,
		range: IRange,
		label: string,
		contextValue: string,
		readonly isTemplate: boolean,
		collapsibleState: CommentThreadCollapsibleState,
	) {
		super();
		this.resource = resourceUri.toString();
		this.range = range;
		this.label = label;
		this.contextValue = contextValue;
		this.canReply = isTemplate;
		this.initialCollapsibleState = collapsibleState;
		this._collapsibleState = collapsibleState;
	}

	static forComment(handle: number, comment: ISessionEditorComment, resource: URI, collapsibleState: CommentThreadCollapsibleState): AgentFeedbackCommentThread {
		// An Agent Host mirrors pull request comments as agent feedback, so they are told apart by their kind rather than their source.
		const thread = comment.kind === AgentFeedbackKind.PRReview
			? new AgentFeedbackCommentThread(handle, comment.id, comment.sessionResource, resource, comment.resourceUri, comment.range, localize('agentFeedback.prReviewThreadLabel', "Pull Request Review"), 'prReviewComment', false, collapsibleState)
			: new AgentFeedbackCommentThread(handle, comment.id, comment.sessionResource, resource, comment.resourceUri, comment.range, localize('agentFeedback.commentThreadLabel', "Agent Feedback"), 'agentFeedback', false, collapsibleState);
		thread.update(comment);
		return thread;
	}

	static forTemplate(handle: number, threadId: string, sessionResource: URI, resource: URI, file: URI, range: IRange, editorId: string | undefined): AgentFeedbackCommentThread {
		const thread = new AgentFeedbackCommentThread(handle, threadId, sessionResource, resource, file, range, localize('agentFeedback.commentThreadLabel', "Agent Feedback"), 'agentFeedback', true, CommentThreadCollapsibleState.Expanded);
		thread.editorId = editorId;
		return thread;
	}

	/**
	 * Offers adding the comment being written in a new thread to pull requests as a review comment, as well as agent
	 * feedback, or only as agent feedback when there are none.
	 */
	setPullRequests(pullRequests: readonly IGitHubPullRequestRef[]): void {
		this.pullRequests = pullRequests;
		this.label = pullRequests.length
			? localize('agentFeedback.newCommentThreadLabel', "New Comment")
			: localize('agentFeedback.commentThreadLabel', "Agent Feedback");
		this.contextValue = pullRequests.length ? `agentFeedback ${CAN_ADD_PULL_REQUEST_COMMENT}` : 'agentFeedback';
	}

	get collapsibleState(): CommentThreadCollapsibleState {
		return this._collapsibleState;
	}

	set collapsibleState(collapsibleState: CommentThreadCollapsibleState | undefined) {
		if (collapsibleState !== undefined && collapsibleState !== this._collapsibleState) {
			this._collapsibleState = collapsibleState;
			this._onDidChangeCollapsibleState.fire(collapsibleState);
		}
	}

	update(comment: ISessionEditorComment): void {
		this.comment = comment;
		this.capabilities = getCommentCapabilities(comment);
		this.range = comment.range;
		this.state = comment.state === AgentFeedbackState.Resolved ? CommentThreadState.Resolved : CommentThreadState.Unresolved;
		if (!this.capabilities.includes(CommentCapability.Edit)) {
			this._isEditing = false;
		}
		this._updateComments();
		const canReply = this.capabilities.includes(CommentCapability.Reply);
		if (canReply !== this.canReply) {
			this.canReply = canReply;
			this._onDidChangeCanReply.fire(canReply);
		}
	}

	/**
	 * Shows the comment in the comment widget's editor, or back as text. The widget closes the editor itself when one
	 * of its actions runs, and only opens or closes it when the mode of the comment changes.
	 */
	setEditing(isEditing: boolean): void {
		if (!this.comment || isEditing === this._isEditing || (isEditing && !this.capabilities.includes(CommentCapability.Edit))) {
			return;
		}
		this._isEditing = isEditing;
		this._updateComments();
		this._onDidChangeComments.fire(this.comments);
	}

	isDocumentCommentThread(): this is CommentThread<IRange> {
		return true;
	}

	override dispose(): void {
		this.isDisposed = true;
		super.dispose();
	}

	private _updateComments(): void {
		const comment = this.comment;
		if (!comment) {
			return;
		}
		this.comments = [
			{
				...AgentFeedbackCommentThread._toComment(1, comment.text, comment.author ?? AgentFeedbackCommentThread._authorLabel(authorForFeedbackKind(comment.kind))),
				contextValue: ['agentFeedbackComment', ...this.capabilities].join(' '),
				mode: this._isEditing ? CommentMode.Editing : CommentMode.Preview,
			},
			...(comment.replies ?? []).map((reply, index) => AgentFeedbackCommentThread._toComment(index + 2, reply.text, AgentFeedbackCommentThread._authorLabel(reply.author))),
		];
	}

	private static _toComment(uniqueIdInThread: number, body: string, userName: string): Comment {
		return {
			uniqueIdInThread,
			// Comments can be written by agents and pull request reviewers, so their Markdown is not trusted.
			body: new MarkdownString(body),
			userName,
		};
	}

	private static _authorLabel(author: AgentFeedbackAuthorValue): string {
		switch (author) {
			case 'agent':
				return localize('agentFeedback.commentAuthor.agent', "Agent");
			case 'prReviewer':
				return localize('agentFeedback.commentAuthor.prReviewer', "Pull Request Reviewer");
			case 'user':
				return localize('agentFeedback.commentAuthor.user', "You");
			default:
				return localize('agentFeedback.commentAuthor.unknown', "Unknown");
		}
	}
}

export class AgentFeedbackWorkbenchCommentsContribution extends Disposable implements IWorkbenchContribution, ICommentController {

	static readonly ID = 'workbench.contrib.agentFeedbackWorkbenchComments';

	readonly id = AGENT_FEEDBACK_COMMENT_CONTROLLER_ID;
	readonly label = localize('agentFeedback.commentControllerLabel', "Agent Feedback");
	readonly owner = AGENT_FEEDBACK_COMMENT_CONTROLLER_ID;
	readonly features = {};
	readonly contextValue = AGENT_FEEDBACK_COMMENT_CONTROLLER_ID;

	private _activeComment: { thread: CommentThread; comment?: Comment } | undefined;
	get activeComment(): { thread: CommentThread; comment?: Comment } | undefined {
		return this._activeComment;
	}

	private readonly _commentThreads = this._register(new DisposableMap<string, AgentFeedbackCommentThread>());
	private readonly _templates = this._register(new DisposableMap<string, AgentFeedbackCommentThread>());
	private readonly _prReviewStateListeners = this._register(new DisposableMap<string>());
	private readonly _controllerRegistration = this._register(new MutableDisposable());
	private readonly _diffFiles;
	private _nextThreadHandle = 1;
	private _nextTemplateId = 1;
	/** A revealed comment whose thread has not been created yet. */
	private _pendingRevealThreadKey: string | undefined;

	constructor(
		@ICommentService private readonly _commentService: ICommentService,
		@IAgentFeedbackService private readonly _agentFeedbackService: IAgentFeedbackService,
		@ICodeReviewService private readonly _codeReviewService: ICodeReviewService,
		@IModelService private readonly _modelService: IModelService,
		@ICodeEditorService private readonly _codeEditorService: ICodeEditorService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IEditorService editorService: IEditorService,
		@IAgentHostConnectionsService private readonly _agentHostConnectionsService: IAgentHostConnectionsService,
	) {
		super();

		this._diffFiles = observeDiffFiles(editorService);
		const enabled = observableConfigValue(AGENTS_WINDOW_EDITOR_COMMENTS_SETTING, false, _configurationService);
		this._register(runOnChange(observableConfigValue(AGENTS_WINDOW_PR_COMMENTS_SETTING, false, _configurationService), () => {
			for (const template of this._templates.values()) {
				void this._updatePullRequests(template);
			}
		}));
		this._register(autorun(reader => {
			if (enabled.read(reader)) {
				this._diffFiles.keepObserved(reader.store);
				this._registerController();
			} else {
				this._controllerRegistration.clear();
			}
		}));
		this._register(this._commentService.onDidDeleteDataProvider(owner => {
			if (owner === undefined && this._controllerRegistration.value) {
				this._registerController();
			}
		}));
		this._register(this._agentFeedbackService.onDidChangeFeedback(({ sessionResource }) => {
			if (this._prReviewStateListeners.has(sessionResource.toString())) {
				this._pruneCommentThreads(sessionResource, this._getSessionComments(sessionResource));
			}
		}));
		this._register(this._agentFeedbackService.onDidRevealSessionComment(({ sessionResource, commentId, resourceUri }) => {
			if (this._controllerRegistration.value && commentId) {
				const change = getSessionChangeForResource(sessionResource, resourceUri, this._agentFeedbackService);
				this._revealCommentThread(getThreadKey(sessionResource, commentId, change?.modifiedUri ?? change?.originalUri ?? resourceUri));
			}
		}));
		this._register(Event.any(
			this._agentFeedbackService.onDidChangeFeedback,
			this._agentFeedbackService.onDidChangeFeedbackVisibility,
			this._agentFeedbackService.onDidChangeFeedbackScope,
		)(() => {
			if (this._controllerRegistration.value) {
				this._commentService.updateCommentingRanges(AGENT_FEEDBACK_COMMENT_CONTROLLER_ID);
			}
		}));
	}

	getDocumentComments(resource: URI): Promise<ICommentInfo> {
		const sessionResource = this._agentFeedbackService.getFeedbackSessionResource(resource);
		const file = sessionResource && this._getFeedbackFile(sessionResource, resource);
		const commentThreads = sessionResource && file ? this._getCommentThreads(sessionResource, resource, file) : [];
		const templateThreads = [...this._templates.values()].filter(thread => isEqual(thread.resourceUri, resource));
		const model = this._modelService.getModel(resource);
		if (sessionResource && file) {
			this._prefetchPullRequests(sessionResource, resource);
		}

		return Promise.resolve({
			uniqueOwner: AGENT_FEEDBACK_COMMENT_CONTROLLER_ID,
			label: this.label,
			threads: [...commentThreads, ...templateThreads],
			commentingRanges: {
				resource,
				ranges: file && model ? [model.getFullModelRange()] : [],
				fileComments: false,
				showRangeBar: false,
			},
		});
	}

	async getNotebookComments(): Promise<INotebookCommentInfo> {
		return {
			uniqueOwner: AGENT_FEEDBACK_COMMENT_CONTROLLER_ID,
			label: this.label,
			threads: [],
		};
	}

	createCommentThreadTemplate(resource: UriComponents, range: IRange | undefined, editorId?: string): Promise<void> {
		if (!range) {
			return Promise.resolve();
		}
		const revivedResource = URI.revive(resource);
		const sessionResource = this._agentFeedbackService.getFeedbackSessionResource(revivedResource);
		const file = sessionResource && this._getFeedbackFile(sessionResource, revivedResource);
		if (!sessionResource || !file) {
			return Promise.resolve();
		}
		const threadId = `agentFeedback-template-${this._nextTemplateId++}`;
		const thread = AgentFeedbackCommentThread.forTemplate(this._nextThreadHandle++, threadId, sessionResource, revivedResource, file, range, editorId);
		this._templates.set(threadId, thread);
		const pullRequests = this._peekPullRequestsForNewComment(thread);
		if (pullRequests.length) {
			thread.setPullRequests(pullRequests);
		}
		this._commentService.updateComments(AGENT_FEEDBACK_COMMENT_CONTROLLER_ID, {
			added: [thread],
			removed: [],
			changed: [],
			pending: [],
		});
		if (!pullRequests.length) {
			void this._updatePullRequests(thread, pullRequests);
		}
		return Promise.resolve();
	}

	updateCommentThreadTemplate(threadHandle: number, range: IRange): Promise<void> {
		const thread = [...this._templates.values()].find(thread => thread.commentThreadHandle === threadHandle);
		if (thread) {
			// The comment widget updates the range before each of its actions runs, even when it hasn't moved.
			const isMoved = !Range.equalsRange(thread.range, range);
			thread.range = range;
			this._commentService.updateComments(AGENT_FEEDBACK_COMMENT_CONTROLLER_ID, {
				added: [],
				removed: [],
				changed: [thread],
				pending: [],
			});
			if (isMoved) {
				void this._updatePullRequests(thread);
			}
		}
		return Promise.resolve();
	}

	deleteCommentThreadMain(commentThreadId: string): void {
		const thread = this._templates.deleteAndLeak(commentThreadId);
		if (!thread) {
			return;
		}
		this._commentService.updateComments(AGENT_FEEDBACK_COMMENT_CONTROLLER_ID, {
			added: [],
			removed: [thread],
			changed: [],
			pending: [],
		});
		thread.dispose();
	}

	toggleReaction(_uri: URI, _thread: CommentThread, _comment: Comment, _reaction: CommentReaction, _token: CancellationToken): Promise<void> {
		return Promise.resolve();
	}

	setActiveCommentAndThread(commentInfo: { thread: CommentThread; comment?: Comment } | undefined): Promise<void> {
		this._activeComment = commentInfo;
		return Promise.resolve();
	}

	getSubmitCommentThreadLabel(thread: CommentThread<IRange | ICellRange>): string {
		return thread.isTemplate
			? localize('agentFeedback.commentThread.submit', "Add Feedback")
			: localize('agentFeedback.commentThread.addToComment', "Add to Comment");
	}

	submitCommentThread(thread: CommentThread, body: string): Promise<void> {
		const text = body.trim();
		if (!text) {
			return Promise.resolve();
		}
		if (thread instanceof AgentFeedbackCommentThread && !thread.isTemplate && !thread.isDisposed && thread.comment && thread.canReply) {
			this._addReply(thread.comment, thread.resourceUri, text);
			return Promise.resolve();
		}

		const newComment = this._getNewComment(thread);
		if (!newComment) {
			return Promise.resolve();
		}
		const { template, sessionResource, range } = newComment;
		const resource = template.resourceUri;
		const editor = this._getEditor(resource, template.editorId);
		this._agentFeedbackService.addFeedback(sessionResource, template.fileUri, range, text, undefined, editor ? createAgentFeedbackContext(editor, this._codeEditorService, resource, range) : undefined);
		this.deleteCommentThreadMain(template.threadId);
		return Promise.resolve();
	}

	/** The pull requests that the comment being written in a new thread can be added to as a review comment. */
	getPRCommentPullRequests(thread: CommentThread): readonly IGitHubPullRequestRef[] {
		return this._templates.get(thread.threadId)?.pullRequests ?? [];
	}

	/**
	 * Adds the comment being written in a new thread to a pull request as a review comment, rather than as agent
	 * feedback. Resolves to `false` when the pull request can't take a comment on its code, and rejects when adding the
	 * comment fails. The thread is only removed once the comment is added, so that what was written isn't lost.
	 */
	async addPRComment(thread: CommentThread, body: string, pullRequest: IGitHubPullRequestRef): Promise<boolean> {
		const text = body.trim();
		const newComment = this._getNewComment(thread);
		if (!text || !newComment?.model || this._configurationService.getValue<boolean>(AGENTS_WINDOW_PR_COMMENTS_SETTING) !== true) {
			return false;
		}
		const { template, sessionResource, range, model } = newComment;
		const [target] = await this._codeReviewService.getPRReviewCommentTargets(sessionResource, template.resourceUri, range, model.getValue(), pullRequest);
		if (!target) {
			return false;
		}
		await this._codeReviewService.createPRReviewComment(target, text);
		this.deleteCommentThreadMain(template.threadId);
		return true;
	}

	/** The session that the comment being written in a new thread goes to: see {@link getDraftFeedbackSessionResource}. */
	private _getTemplateSessionResource(template: AgentFeedbackCommentThread): URI | undefined {
		return getDraftFeedbackSessionResource(this._agentFeedbackService.getFeedbackSessionResource(template.resourceUri), template.sessionResource);
	}

	/** The new thread that a comment is being written in, and the session and code that the comment is about. */
	private _getNewComment(thread: CommentThread): { template: AgentFeedbackCommentThread; sessionResource: URI; range: IRange; model: ITextModel | null } | undefined {
		const template = this._templates.get(thread.threadId);
		if (!template || !Range.isIRange(template.range)) {
			return undefined;
		}
		const sessionResource = this._getTemplateSessionResource(template);
		if (!sessionResource) {
			return undefined;
		}

		// A comment added without a selection is about its whole line, like one added with the agent feedback input.
		const model = this._modelService.getModel(template.resourceUri);
		const range = Range.isEmpty(template.range) && model
			? new Range(template.range.startLineNumber, 1, template.range.startLineNumber, model.getLineMaxColumn(template.range.startLineNumber))
			: template.range;
		return { template, sessionResource, range, model };
	}

	/**
	 * Runs an action of the comment that a thread shows, from the toolbar of the comment in the comment widget.
	 */
	runCommentAction(thread: CommentThread, action: AgentFeedbackCommentAction): void | Promise<void> {
		if (!(thread instanceof AgentFeedbackCommentThread) || thread.isDisposed || !thread.comment) {
			return;
		}
		const comment = thread.comment;
		switch (action) {
			case AgentFeedbackCommentAction.Share:
				if (comment.canConvertToAgentFeedback) {
					this._convertToAgentFeedback(comment, thread.resourceUri, comment.text);
				} else if (comment.source === SessionEditorCommentSource.AgentFeedback) {
					this._agentFeedbackService.acceptFeedback(comment.sessionResource, comment.sourceId);
					this._agentFeedbackService.setNavigationAnchor(comment.sessionResource, comment.id);
				}
				return;
			case AgentFeedbackCommentAction.Edit:
				thread.setEditing(true);
				return;
			case AgentFeedbackCommentAction.Remove:
				if (comment.source === SessionEditorCommentSource.PRReview) {
					return this._codeReviewService.resolvePRReviewThread(comment.sessionResource, comment.sourceId, comment.sourcePullRequest);
				}
				if (comment.kind === AgentFeedbackKind.PRReview && comment.sourcePRReviewCommentId) {
					this._codeReviewService.dismissPRReviewComment(comment.sessionResource, comment.sourcePRReviewCommentId);
				}
				this._agentFeedbackService.removeFeedback(comment.sessionResource, comment.sourceId);
				return;
			case AgentFeedbackCommentAction.Hide:
				this._agentFeedbackService.hideFeedbackInEditor(comment.sessionResource, comment.sourceId);
				return;
		}
	}

	/**
	 * Saves the text of a comment that is being edited in the comment widget, or discards it when `text` is `undefined`.
	 */
	finishEditing(thread: CommentThread, text: string | undefined): void {
		if (!(thread instanceof AgentFeedbackCommentThread) || !thread.comment) {
			return;
		}
		const comment = thread.comment;
		const canEdit = thread.capabilities.includes(CommentCapability.Edit);
		thread.setEditing(false);
		const newText = text?.trim();
		if (!newText || !canEdit || thread.isDisposed) {
			return;
		}
		if (comment.source === SessionEditorCommentSource.AgentFeedback) {
			this._agentFeedbackService.updateFeedback(comment.sessionResource, comment.sourceId, newText);
		} else {
			this._convertToAgentFeedback(comment, thread.resourceUri, newText);
		}
	}

	/** Pull request review comments are converted to agent feedback first, so the reply is part of the same feedback. */
	private _addReply(comment: ISessionEditorComment, resource: URI, text: string): void {
		if (comment.source === SessionEditorCommentSource.AgentFeedback) {
			this._agentFeedbackService.addReply(comment.sessionResource, comment.sourceId, text);
			return;
		}
		const feedback = this._convertToAgentFeedback(comment, resource, comment.text);
		if (feedback) {
			this._agentFeedbackService.addReply(comment.sessionResource, feedback.id, text);
		}
	}

	private _convertToAgentFeedback(comment: ISessionEditorComment, resource: URI, text: string): IAgentFeedback | undefined {
		if (!comment.canConvertToAgentFeedback) {
			return undefined;
		}
		const editor = this._getEditor(resource);
		const feedback = this._agentFeedbackService.addFeedback(
			comment.sessionResource,
			comment.resourceUri,
			comment.range,
			text,
			comment.suggestion,
			editor ? createAgentFeedbackContext(editor, this._codeEditorService, resource, comment.range) : undefined,
			comment.sourceId,
			AgentFeedbackKind.PRReview,
			undefined,
			comment.sourcePullRequest,
			comment.author,
		);
		this._agentFeedbackService.setNavigationAnchor(comment.sessionResource, toSessionEditorCommentId(SessionEditorCommentSource.AgentFeedback, feedback.id));
		this._codeReviewService.markPRReviewCommentConverted(comment.sessionResource, comment.sourceId);
		return feedback;
	}

	/**
	 * Offers adding the comment being written in a new thread to the pull requests whose changes include its code. Only
	 * GitHub knows which code that is: what is known of its answer offers them right away, and GitHub is asked when that
	 * offers none, as its answer can be from before a push that added the code. GitHub is only asked again when the
	 * inputs of its answer change, or when it couldn't answer.
	 */
	private async _updatePullRequests(template: AgentFeedbackCommentThread, knownPullRequests = this._peekPullRequestsForNewComment(template)): Promise<void> {
		const check = ++template.pullRequestsCheck;
		const pullRequests = knownPullRequests.length ? knownPullRequests : await this._getPullRequestsForNewComment(template);
		// The thread can be removed while GitHub is asked, or checked again, such as when it moves to other code.
		if (template.isDisposed || check !== template.pullRequestsCheck || (!pullRequests.length && !template.pullRequests.length)) {
			return;
		}
		template.setPullRequests(pullRequests);
		this._commentService.updateComments(AGENT_FEEDBACK_COMMENT_CONTROLLER_ID, {
			added: [],
			removed: [],
			changed: [template],
			pending: [],
		});
	}

	/**
	 * Checks again which pull requests the comments being written in the new threads of a session can be added to, for
	 * the threads that can't be added to any yet.
	 */
	private _updatePullRequestsOfNewComments(sessionResource: URI): void {
		for (const template of this._templates.values()) {
			if (!template.pullRequests.length && isEqual(this._getTemplateSessionResource(template), sessionResource)) {
				void this._updatePullRequests(template);
			}
		}
	}

	/**
	 * Loads what a new comment on a file needs to open with the pull requests whose changes include its code.
	 */
	private _prefetchPullRequests(sessionResource: URI, resource: URI): void {
		if (getPRCommentPullRequests(this._configurationService, this._codeReviewService, sessionResource, resource).length) {
			this._codeReviewService.prefetchPRReviewCommentTargets(sessionResource, resource);
		}
	}

	/** Prefetches for the files of a session that editors show, whose comments can be asked for before its pull requests are known. */
	private _prefetchPullRequestsOfOpenFiles(sessionResource: URI): void {
		for (const editor of this._codeEditorService.listCodeEditors()) {
			const resource = editor.getModel()?.uri;
			if (resource && isEqual(this._agentFeedbackService.getFeedbackSessionResource(resource), sessionResource)) {
				this._prefetchPullRequests(sessionResource, resource);
			}
		}
	}

	/**
	 * The pull requests whose changes are already known to include the code that the comment being written in a new
	 * thread is about. None when that isn't known for every pull request.
	 */
	private _peekPullRequestsForNewComment(template: AgentFeedbackCommentThread): readonly IGitHubPullRequestRef[] {
		const newComment = this._getNewPRComment(template);
		if (!newComment) {
			return [];
		}
		return this._codeReviewService.peekPRReviewCommentTargets(newComment.sessionResource, template.resourceUri, newComment.range, newComment.model.getValue())
			?.map(target => target.pullRequest) ?? [];
	}

	/**
	 * The pull requests whose changes include the code that the comment being written in a new thread is about.
	 */
	private async _getPullRequestsForNewComment(template: AgentFeedbackCommentThread): Promise<readonly IGitHubPullRequestRef[]> {
		const newComment = this._getNewPRComment(template);
		if (!newComment) {
			return [];
		}
		try {
			const targets = await this._codeReviewService.getPRReviewCommentTargets(newComment.sessionResource, template.resourceUri, newComment.range, newComment.model.getValue());
			return targets.map(target => target.pullRequest);
		} catch {
			// The comment is only offered to the pull requests that GitHub confirms can take it.
			return [];
		}
	}

	/**
	 * The comment being written in a new thread, when it can be added to pull requests. It can't when another comment
	 * controller takes comments on its code, such as the GitHub Pull Requests extension, which adds pull request comments
	 * itself, and which the user chose agent feedback over.
	 */
	private _getNewPRComment(template: AgentFeedbackCommentThread): { sessionResource: URI; range: IRange; model: ITextModel } | undefined {
		const sessionResource = this._getTemplateSessionResource(template);
		if (!sessionResource
			|| !getPRCommentPullRequests(this._configurationService, this._codeReviewService, sessionResource, template.resourceUri).length
			|| this._isCommentableByOthers(template.resourceUri, template.range, template.editorId)) {
			return undefined;
		}
		const newComment = this._getNewComment(template);
		return newComment?.model ? { sessionResource, range: newComment.range, model: newComment.model } : undefined;
	}

	/**
	 * Whether another comment controller also takes a new comment at a range, in the editor that the comment is written
	 * in, so that the user picks between it and agent feedback.
	 */
	private _isCommentableByOthers(resource: URI, range: IRange, editorId: string | undefined): boolean {
		const editor = this._getEditor(resource, editorId);
		const owners = editor && CommentController.get(editor)?.getCommentingOwners(Range.lift(range));
		return !!owners?.some(owner => owner !== AGENT_FEEDBACK_COMMENT_CONTROLLER_ID);
	}

	/**
	 * An editor that shows the file: the one with the given ID, which a new comment was written in, or else the focused
	 * one, which shows the comment widget that ran an action.
	 */
	private _getEditor(resource: URI, editorId?: string): ICodeEditor | undefined {
		const editors = this._codeEditorService.listCodeEditors().filter(editor => isEqual(editor.getModel()?.uri, resource));
		const focusedEditor = this._codeEditorService.getFocusedCodeEditor();
		return editors.find(editor => editor.getId() === editorId)
			?? editors.find(editor => editor === focusedEditor)
			?? editors[0];
	}

	private _registerController(): void {
		if (this._commentService.getCommentController(AGENT_FEEDBACK_COMMENT_CONTROLLER_ID) !== this) {
			this._commentService.registerCommentController(AGENT_FEEDBACK_COMMENT_CONTROLLER_ID, this);
		}
		if (!this._controllerRegistration.value) {
			this._controllerRegistration.value = toDisposable(() => {
				if (this._commentService.getCommentController(AGENT_FEEDBACK_COMMENT_CONTROLLER_ID) === this) {
					this._commentService.unregisterCommentController(AGENT_FEEDBACK_COMMENT_CONTROLLER_ID);
				}
				this._prReviewStateListeners.clearAndDisposeAll();
				this._commentThreads.clearAndDisposeAll();
				this._templates.clearAndDisposeAll();
				this._pendingRevealThreadKey = undefined;
			});
		}
	}

	/** The comments the agent feedback widgets would show for a session, including pull request review comments. */
	private _getSessionComments(sessionResource: URI): readonly ISessionEditorComment[] {
		return getSessionEditorComments(
			sessionResource,
			this._agentFeedbackService.getFeedback(sessionResource),
			this._codeReviewService.getPRReviewState(sessionResource).get(),
			this._agentFeedbackService.getVisibleResolvedFeedbackIds(sessionResource),
			shouldIncludeRawPRReviewComments(this._agentFeedbackService, sessionResource),
		);
	}

	/** Feedback belongs to the file on the modified side, or the original side for a deletion. */
	private _getFeedbackFile(sessionResource: URI, resource: URI): URI | undefined {
		if (isSyntheticDiffResource(resource)) {
			return undefined;
		}

		const file = this._diffFiles.get().get(resource);
		if (file) {
			return file;
		}

		const change = getSessionChangeForResource(sessionResource, resource, this._agentFeedbackService);
		const isOriginal = file === null || (isEqual(change?.originalUri, resource) && !isEqual(change?.modifiedUri, resource));
		if (isOriginal && (!change || change.modifiedUri)) {
			return undefined;
		}
		if (isIChatSessionFileChange2(change)) {
			return change.uri;
		}

		// Standalone edit diffs can display snapshots that aren't part of the chat's current changes.
		const hostFile = getAgentHostContentFileUri(resource);
		return hostFile ? this._agentHostConnectionsService.getConnectionByAuthority(resource.authority)?.resourceUris.fromAgentHost(hostFile) : resource;
	}

	private _getCommentThreads(sessionResource: URI, resource: URI, file: URI): AgentFeedbackCommentThread[] {
		const sessionKey = sessionResource.toString();
		if (!this._prReviewStateListeners.has(sessionKey)) {
			this._prReviewStateListeners.set(sessionKey, runOnChange(this._codeReviewService.getPRReviewState(sessionResource), () => {
				// An Agent Host mirrors the review comments as agent feedback, which shows them instead once it has loaded.
				if (shouldIncludeRawPRReviewComments(this._agentFeedbackService, sessionResource)) {
					this._commentService.updateCommentingRanges(AGENT_FEEDBACK_COMMENT_CONTROLLER_ID);
				}
				// The review state changes when the session's pull requests become known, and loads again once GitHub
				// answers after its client was replaced, such as when the user signs in, which cancels the checks it was
				// asked for.
				this._updatePullRequestsOfNewComments(sessionResource);
				this._prefetchPullRequestsOfOpenFiles(sessionResource);
			}));
		}

		const comments = this._getSessionComments(sessionResource);
		this._pruneCommentThreads(sessionResource, comments);
		return comments
			.filter(comment => isEqual(comment.resourceUri, resource) || isEqual(comment.resourceUri, file))
			.map(comment => this._getCommentThread(comment, resource));
	}

	private _getCommentThread(comment: ISessionEditorComment, resource: URI): AgentFeedbackCommentThread {
		const key = getThreadKey(comment.sessionResource, comment.id, resource);
		let thread = this._commentThreads.get(key);
		if (thread) {
			thread.update(comment);
			return thread;
		}

		// Open comments are shown right away, like unresolved review comments in the editor.
		const isRevealed = key === this._pendingRevealThreadKey;
		if (isRevealed) {
			this._pendingRevealThreadKey = undefined;
		}
		const collapsibleState = isRevealed || comment.state !== AgentFeedbackState.Resolved ? CommentThreadCollapsibleState.Expanded : CommentThreadCollapsibleState.Collapsed;
		thread = AgentFeedbackCommentThread.forComment(this._nextThreadHandle++, comment, resource, collapsibleState);
		this._commentThreads.set(key, thread);
		return thread;
	}

	/** Disposes threads whose comments are gone or whose diff snapshots have been released. */
	private _pruneCommentThreads(sessionResource: URI, comments: readonly ISessionEditorComment[]): void {
		const liveIds = new Set(comments.map(comment => comment.id));
		for (const [key, thread] of [...this._commentThreads]) {
			if (!isEqual(thread.sessionResource, sessionResource)) {
				continue;
			}
			if (!liveIds.has(thread.threadId) || (!isEqual(thread.resourceUri, thread.fileUri) && !this._modelService.getModel(thread.resourceUri))) {
				this._commentThreads.deleteAndDispose(key);
			}
		}
	}

	private _revealCommentThread(key: string): void {
		const thread = this._commentThreads.get(key);
		if (thread) {
			this._pendingRevealThreadKey = undefined;
			thread.collapsibleState = CommentThreadCollapsibleState.Expanded;
		} else {
			// The editor is still opening; expand the thread when the comments of its file are requested.
			this._pendingRevealThreadKey = key;
		}
	}
}

const enum AgentFeedbackCommentAction {
	Share,
	Edit,
	Remove,
	Hide,
}

interface ICommentActionContext {
	readonly thread: CommentThread;
	readonly text?: string;
}

function isCommentActionContext(context: unknown): context is ICommentActionContext {
	return typeof context === 'object' && context !== null && 'thread' in context;
}

function getContribution(accessor: ServicesAccessor): AgentFeedbackWorkbenchCommentsContribution | undefined {
	const controller = accessor.get(ICommentService).getCommentController(AGENT_FEEDBACK_COMMENT_CONTROLLER_ID);
	return controller instanceof AgentFeedbackWorkbenchCommentsContribution ? controller : undefined;
}

function whenAgentFeedbackComment(capability: CommentCapability): ContextKeyExpression | undefined {
	return ContextKeyExpr.and(
		ChatContextKeys.enabled,
		CommentContextKeys.commentControllerContext.isEqualTo(AGENT_FEEDBACK_COMMENT_CONTROLLER_ID),
		ContextKeyExpr.regex(CommentContextKeys.commentContext.key, new RegExp(`(^| )${capability}( |$)`)),
	);
}

/**
 * An action of agent feedback comments and the menu groups that it is shown in.
 */
interface IAgentFeedbackCommentActionDescriptor {
	readonly id: string;
	readonly title: ILocalizedString;
	readonly icon: ThemeIcon;
	readonly action: AgentFeedbackCommentAction;
	readonly menus: readonly { readonly capability: CommentCapability; readonly group: string; readonly order: number }[];
}

/**
 * The actions of agent feedback comments, laid out like in the agent feedback widget: the actions of the `inline` group
 * are shown next to the comment, and the others in its More Actions menu.
 */
const commentActions: readonly IAgentFeedbackCommentActionDescriptor[] = [
	{
		id: 'agentFeedback.comment.share',
		title: localize2('agentFeedback.comment.share', "Share Comment with Agent"),
		icon: acceptIcon,
		action: AgentFeedbackCommentAction.Share,
		menus: [
			{ capability: CommentCapability.Share, group: 'inline', order: 1 },
			{ capability: CommentCapability.Share, group: '2_share', order: 1 },
		],
	},
	{
		id: 'agentFeedback.comment.edit',
		title: localize2('agentFeedback.comment.edit', "Edit"),
		icon: editIcon,
		action: AgentFeedbackCommentAction.Edit,
		menus: [
			{ capability: CommentCapability.EditInline, group: 'inline', order: 2 },
			{ capability: CommentCapability.Edit, group: '1_modify', order: 1 },
		],
	},
	{
		id: 'agentFeedback.comment.hide',
		title: localize2('agentFeedback.comment.hide', "Hide"),
		icon: hideIcon,
		action: AgentFeedbackCommentAction.Hide,
		menus: [{ capability: CommentCapability.Hide, group: 'inline', order: 3 }],
	},
	{
		id: 'agentFeedback.comment.delete',
		title: localize2('agentFeedback.comment.delete', "Delete"),
		icon: deleteIcon,
		action: AgentFeedbackCommentAction.Remove,
		menus: [
			{ capability: CommentCapability.Delete, group: 'inline', order: 4 },
			{ capability: CommentCapability.Delete, group: '2_share', order: 2 },
		],
	},
	{
		id: 'agentFeedback.comment.resolvePullRequestComment',
		title: localize2('agentFeedback.comment.resolvePullRequestComment', "Resolve PR Comment"),
		icon: deleteIcon,
		action: AgentFeedbackCommentAction.Remove,
		menus: [
			{ capability: CommentCapability.ResolvePullRequestComment, group: 'inline', order: 4 },
			{ capability: CommentCapability.ResolvePullRequestComment, group: '2_share', order: 2 },
		],
	},
];

/**
 * Registers the actions of the agent feedback comments that the comment widget shows, and the Save and Cancel buttons
 * of a comment that is being edited.
 */
export function registerAgentFeedbackWorkbenchCommentActions(): IDisposable {
	const store = new DisposableStore();
	for (const { id, title, icon, action, menus } of commentActions) {
		store.add(registerAction2(class extends Action2 {
			constructor() {
				super({
					id,
					title,
					icon,
					menu: menus.map(({ capability, group, order }) => ({ id: MenuId.CommentTitle, group, order, when: whenAgentFeedbackComment(capability) })),
				});
			}

			run(accessor: ServicesAccessor, context: unknown): void | Promise<void> {
				if (isCommentActionContext(context)) {
					return getContribution(accessor)?.runCommentAction(context.thread, action);
				}
			}
		}));
	}
	for (const [id, title, order, save] of [
		['agentFeedback.comment.saveEdit', localize2('agentFeedback.comment.saveEdit', "Save"), 1, true],
		['agentFeedback.comment.cancelEdit', localize2('agentFeedback.comment.cancelEdit', "Cancel"), 2, false],
	] as const) {
		store.add(registerAction2(class extends Action2 {
			constructor() {
				super({
					id,
					title,
					menu: { id: MenuId.CommentActions, group: 'inline', order, when: whenAgentFeedbackComment(CommentCapability.Edit) },
				});
			}

			run(accessor: ServicesAccessor, context: unknown): void {
				if (isCommentActionContext(context)) {
					getContribution(accessor)?.finishEditing(context.thread, save ? context.text : undefined);
				}
			}
		}));
	}
	store.add(registerAction2(class extends Action2 {
		constructor() {
			super({
				id: 'agentFeedback.commentThread.addPullRequestComment',
				title: localize2('agentFeedback.commentThread.addPullRequestComment', "Add PR Comment"),
				precondition: CommentContextKeys.commentIsEmpty.negate(),
				menu: {
					id: MenuId.CommentThreadActions,
					group: 'inline',
					when: ContextKeyExpr.and(
						ChatContextKeys.enabled,
						CommentContextKeys.commentControllerContext.isEqualTo(AGENT_FEEDBACK_COMMENT_CONTROLLER_ID),
						ContextKeyExpr.regex(CommentContextKeys.commentThreadContext.key, new RegExp(`(^| )${CAN_ADD_PULL_REQUEST_COMMENT}( |$)`)),
					),
				},
			});
		}

		async run(accessor: ServicesAccessor, context: unknown): Promise<void> {
			const contribution = getContribution(accessor);
			const quickInputService = accessor.get(IQuickInputService);
			const notificationService = accessor.get(INotificationService);
			if (!contribution || !isCommentActionContext(context) || !context.text) {
				return;
			}

			let isAdded = false;
			const pullRequest = await pickPullRequest(quickInputService, contribution.getPRCommentPullRequests(context.thread));
			if (pullRequest) {
				try {
					isAdded = await contribution.addPRComment(context.thread, context.text, pullRequest);
					if (!isAdded) {
						notificationService.warn(localize('agentFeedback.prCommentUnavailableForLine', "A pull request comment cannot be added to this line."));
					}
				} catch (error) {
					notificationService.error(localize('agentFeedback.addPRCommentFailed', "Failed to add pull request comment: {0}", getErrorMessage(error)));
				}
			}
			if (!isAdded) {
				// The comment widget clears what was written once an action finishes, unless the action fails. A
				// cancellation keeps it without being reported as an unexpected error.
				throw new CancellationError();
			}
		}
	}));
	return store;
}

/**
 * The pull request to add a comment to: the only one there is, or the one that the user picks when there are several.
 * `undefined` when there is none, or when the user cancels.
 */
async function pickPullRequest(quickInputService: IQuickInputService, pullRequests: readonly IGitHubPullRequestRef[]): Promise<IGitHubPullRequestRef | undefined> {
	if (pullRequests.length <= 1) {
		return pullRequests[0];
	}
	const picked = await quickInputService.pick(pullRequests.map(pullRequest => ({
		label: `${pullRequest.owner}/${pullRequest.repo}#${pullRequest.number}`,
		description: pullRequest.title,
		pullRequest,
	})), { placeHolder: localize('agentFeedback.pickPullRequestForComment', "Select the pull request to add the comment to") });
	return picked?.pullRequest;
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { Disposable, DisposableMap, toDisposable } from '../../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI, UriComponents } from '../../../../../base/common/uri.js';
import { IRange, Range } from '../../../../../editor/common/core/range.js';
import { Comment, CommentMode, CommentReaction, CommentThread, CommentThreadCollapsibleState } from '../../../../../editor/common/languages.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { ICommentController, ICommentInfo, ICommentService, INotebookCommentInfo } from '../../../comments/browser/commentService.js';
import { CommentContextKeys } from '../../../comments/common/commentContextKeys.js';
import { ICellRange } from '../../../notebook/common/notebookRange.js';
import { IPlanReviewFeedbackItem, IPlanReviewFeedbackService } from './planReviewFeedbackService.js';

export const PLAN_REVIEW_COMMENT_CONTROLLER_ID = 'vscode.planReview';

/** A comment on a plan under review, or a new one that is being written (a template). */
class PlanReviewCommentThread extends Disposable implements CommentThread<IRange> {

	readonly controllerHandle = 0;
	readonly resource: string;
	readonly label = localize('planReview.commentThreadLabel', "Plan Feedback");
	readonly contextValue = undefined;
	readonly canReply: boolean;
	readonly initialCollapsibleState = CommentThreadCollapsibleState.Expanded;
	collapsibleState = CommentThreadCollapsibleState.Expanded;
	readonly onDidChangeInput = Event.None;
	readonly onDidChangeLabel = Event.None;
	readonly onDidChangeInitialCollapsibleState = Event.None;
	readonly onDidChangeState = Event.None;
	readonly onDidChangeCanReply = Event.None;

	private readonly _onDidChangeComments = this._register(new Emitter<readonly Comment[] | undefined>());
	readonly onDidChangeComments = this._onDidChangeComments.event;
	private readonly _onDidChangeCollapsibleState = this._register(new Emitter<CommentThreadCollapsibleState | undefined>());
	readonly onDidChangeCollapsibleState = this._onDidChangeCollapsibleState.event;

	comments: readonly Comment[] = [];
	isDisposed = false;
	/** The comment that the thread shows, or `undefined` for a template. */
	feedback: IPlanReviewFeedbackItem | undefined;
	private _isEditing = false;

	constructor(
		readonly commentThreadHandle: number,
		readonly threadId: string,
		readonly resourceUri: URI,
		public range: IRange,
		readonly isTemplate: boolean,
	) {
		super();
		this.resource = resourceUri.toString();
		this.canReply = isTemplate;
	}

	isDocumentCommentThread(): this is CommentThread<IRange> {
		return true;
	}

	update(feedback: IPlanReviewFeedbackItem): void {
		this.feedback = feedback;
		this.range = feedback.range;
		this._updateComments();
	}

	setEditing(isEditing: boolean): void {
		if (!this.feedback || isEditing === this._isEditing) {
			return;
		}
		this._isEditing = isEditing;
		this._updateComments();
		this._onDidChangeComments.fire(this.comments);
	}

	/** Asks editors that show the thread to reveal it. */
	reveal(): void {
		this._onDidChangeCollapsibleState.fire(CommentThreadCollapsibleState.Expanded);
	}

	override dispose(): void {
		this.isDisposed = true;
		super.dispose();
	}

	private _updateComments(): void {
		if (!this.feedback) {
			return;
		}
		this.comments = [{
			uniqueIdInThread: 1,
			// What is typed into a comment is shown as Markdown, but not trusted.
			body: new MarkdownString(this.feedback.text),
			userName: localize('planReview.commentAuthor', "You"),
			contextValue: 'planReviewFeedback',
			mode: this._isEditing ? CommentMode.Editing : CommentMode.Preview,
		}];
	}
}

/**
 * Shows the comments on the plans under review as comment threads, in code editors and in editors that render the plan
 * themselves (such as the Markdown editor), and takes new comments on them. Comments that a related feedback source
 * takes instead (see {@link IPlanReviewFeedbackService.acceptsComments}) are shown by that source's own comment controller.
 */
export class PlanReviewCommentsContribution extends Disposable implements IWorkbenchContribution, ICommentController {

	static readonly ID = 'workbench.contrib.planReviewComments';

	readonly id = PLAN_REVIEW_COMMENT_CONTROLLER_ID;
	readonly label = localize('planReview.commentControllerLabel', "Plan Feedback");
	readonly owner = PLAN_REVIEW_COMMENT_CONTROLLER_ID;
	readonly features = {};
	readonly contextValue = PLAN_REVIEW_COMMENT_CONTROLLER_ID;

	private _activeComment: { thread: CommentThread; comment?: Comment } | undefined;
	get activeComment(): { thread: CommentThread; comment?: Comment } | undefined {
		return this._activeComment;
	}

	/** The threads of the comments, by comment id. */
	private readonly _threads = this._register(new DisposableMap<string, PlanReviewCommentThread>());
	private readonly _templates = this._register(new DisposableMap<string, PlanReviewCommentThread>());
	private _nextThreadHandle = 1;
	private _nextTemplateId = 1;

	constructor(
		@ICommentService private readonly _commentService: ICommentService,
		@IPlanReviewFeedbackService private readonly _planReviewFeedbackService: IPlanReviewFeedbackService,
		@IModelService private readonly _modelService: IModelService,
	) {
		super();
		this._registerController();
		this._register(toDisposable(() => {
			if (this._commentService.getCommentController(PLAN_REVIEW_COMMENT_CONTROLLER_ID) === this) {
				this._commentService.unregisterCommentController(PLAN_REVIEW_COMMENT_CONTROLLER_ID);
			}
		}));
		// Unregistering all controllers (without an owner) also removes this one.
		this._register(this._commentService.onDidDeleteDataProvider(owner => {
			if (owner === undefined) {
				this._registerController();
			}
		}));
		this._register(Event.any(
			this._planReviewFeedbackService.onDidChangeFeedback,
			this._planReviewFeedbackService.onDidChangeRegistrations,
		)(() => {
			this._pruneThreads();
			this._commentService.updateCommentingRanges(PLAN_REVIEW_COMMENT_CONTROLLER_ID);
		}));
		this._register(this._planReviewFeedbackService.onDidRevealFeedback(({ feedbackId }) => this._threads.get(feedbackId)?.reveal()));
	}

	getDocumentComments(resource: URI): Promise<ICommentInfo> {
		const threads = this._planReviewFeedbackService.getOwnFeedback(resource).map(feedback => this._getThread(resource, feedback));
		const templates = [...this._templates.values()].filter(thread => isEqual(thread.resourceUri, resource));
		const model = this._modelService.getModel(resource);
		return Promise.resolve({
			uniqueOwner: PLAN_REVIEW_COMMENT_CONTROLLER_ID,
			label: this.label,
			threads: [...threads, ...templates],
			commentingRanges: {
				resource,
				ranges: model && this._planReviewFeedbackService.acceptsComments(resource) ? [model.getFullModelRange()] : [],
				fileComments: false,
				showRangeBar: false,
			},
		});
	}

	getNotebookComments(): Promise<INotebookCommentInfo> {
		return Promise.resolve({ uniqueOwner: PLAN_REVIEW_COMMENT_CONTROLLER_ID, label: this.label, threads: [] });
	}

	createCommentThreadTemplate(resource: UriComponents, range: IRange | undefined): Promise<void> {
		const revivedResource = URI.revive(resource);
		if (!range || !this._planReviewFeedbackService.acceptsComments(revivedResource)) {
			return Promise.resolve();
		}
		const threadId = `planReview-template-${this._nextTemplateId++}`;
		const thread = new PlanReviewCommentThread(this._nextThreadHandle++, threadId, revivedResource, range, true);
		this._templates.set(threadId, thread);
		this._commentService.updateComments(PLAN_REVIEW_COMMENT_CONTROLLER_ID, { added: [thread], removed: [], changed: [], pending: [] });
		return Promise.resolve();
	}

	updateCommentThreadTemplate(threadHandle: number, range: IRange): Promise<void> {
		const thread = [...this._templates.values()].find(thread => thread.commentThreadHandle === threadHandle);
		if (thread) {
			thread.range = range;
			this._commentService.updateComments(PLAN_REVIEW_COMMENT_CONTROLLER_ID, { added: [], removed: [], changed: [thread], pending: [] });
		}
		return Promise.resolve();
	}

	deleteCommentThreadMain(commentThreadId: string): void {
		const thread = this._templates.deleteAndLeak(commentThreadId);
		if (!thread) {
			return;
		}
		this._commentService.updateComments(PLAN_REVIEW_COMMENT_CONTROLLER_ID, { added: [], removed: [thread], changed: [], pending: [] });
		thread.dispose();
	}

	toggleReaction(_uri: URI, _thread: CommentThread, _comment: Comment, _reaction: CommentReaction, _token: CancellationToken): Promise<void> {
		return Promise.resolve();
	}

	setActiveCommentAndThread(commentInfo: { thread: CommentThread; comment?: Comment } | undefined): Promise<void> {
		this._activeComment = commentInfo;
		return Promise.resolve();
	}

	getSubmitCommentThreadLabel(thread: CommentThread<IRange | ICellRange>): string | undefined {
		return thread.isTemplate ? localize('planReview.commentThread.submit', "Add Feedback") : undefined;
	}

	submitCommentThread(thread: CommentThread, body: string): Promise<void> {
		const template = this._templates.get(thread.threadId);
		const text = body.trim();
		if (template && text && Range.isIRange(template.range)) {
			this._planReviewFeedbackService.addFeedbackForRange(template.resourceUri, template.range, text);
			this.deleteCommentThreadMain(template.threadId);
		}
		return Promise.resolve();
	}

	editComment(thread: CommentThread): void {
		if (thread instanceof PlanReviewCommentThread && !thread.isDisposed) {
			thread.setEditing(true);
		}
	}

	/** Saves the text of a comment that is being edited, or discards it when `text` is `undefined`. */
	finishEditing(thread: CommentThread, text: string | undefined): void {
		if (!(thread instanceof PlanReviewCommentThread) || !thread.feedback) {
			return;
		}
		thread.setEditing(false);
		const newText = text?.trim();
		if (newText && !thread.isDisposed) {
			this._planReviewFeedbackService.updateFeedback(thread.resourceUri, thread.feedback.id, newText);
		}
	}

	deleteComment(thread: CommentThread): void {
		if (thread instanceof PlanReviewCommentThread && thread.feedback && !thread.isDisposed) {
			this._planReviewFeedbackService.removeFeedback(thread.resourceUri, thread.feedback.id);
		}
	}

	private _registerController(): void {
		if (this._commentService.getCommentController(PLAN_REVIEW_COMMENT_CONTROLLER_ID) !== this) {
			this._commentService.registerCommentController(PLAN_REVIEW_COMMENT_CONTROLLER_ID, this);
		}
	}

	private _getThread(resource: URI, feedback: IPlanReviewFeedbackItem): PlanReviewCommentThread {
		let thread = this._threads.get(feedback.id);
		if (!thread) {
			thread = new PlanReviewCommentThread(this._nextThreadHandle++, `planReview-${feedback.id}`, resource, feedback.range, false);
			this._threads.set(feedback.id, thread);
		}
		thread.update(feedback);
		return thread;
	}

	/** Disposes the threads whose comments are gone. */
	private _pruneThreads(): void {
		for (const [id, thread] of [...this._threads]) {
			if (!this._planReviewFeedbackService.getOwnFeedback(thread.resourceUri).some(feedback => feedback.id === id)) {
				this._threads.deleteAndDispose(id);
			}
		}
	}
}

interface ICommentActionContext {
	readonly thread: CommentThread;
	readonly text?: string;
}

function isCommentActionContext(context: unknown): context is ICommentActionContext {
	return typeof context === 'object' && context !== null && 'thread' in context;
}

function getController(accessor: ServicesAccessor): PlanReviewCommentsContribution | undefined {
	const controller = accessor.get(ICommentService).getCommentController(PLAN_REVIEW_COMMENT_CONTROLLER_ID);
	return controller instanceof PlanReviewCommentsContribution ? controller : undefined;
}

const whenPlanReviewComment = CommentContextKeys.commentControllerContext.isEqualTo(PLAN_REVIEW_COMMENT_CONTROLLER_ID);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'planReviewFeedback.comment.edit',
			title: localize2('planReview.comment.edit', "Edit"),
			icon: Codicon.edit,
			menu: { id: MenuId.CommentTitle, group: 'inline', order: 1, when: whenPlanReviewComment },
		});
	}

	run(accessor: ServicesAccessor, context: unknown): void {
		if (isCommentActionContext(context)) {
			getController(accessor)?.editComment(context.thread);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'planReviewFeedback.comment.delete',
			title: localize2('planReview.comment.delete', "Delete"),
			icon: Codicon.trash,
			menu: { id: MenuId.CommentTitle, group: 'inline', order: 2, when: whenPlanReviewComment },
		});
	}

	run(accessor: ServicesAccessor, context: unknown): void {
		if (isCommentActionContext(context)) {
			getController(accessor)?.deleteComment(context.thread);
		}
	}
});

for (const [id, title, order, save] of [
	['planReviewFeedback.comment.saveEdit', localize2('planReview.comment.saveEdit', "Save"), 1, true],
	['planReviewFeedback.comment.cancelEdit', localize2('planReview.comment.cancelEdit', "Cancel"), 2, false],
] as const) {
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id,
				title,
				menu: { id: MenuId.CommentActions, group: 'inline', order, when: whenPlanReviewComment },
			});
		}

		run(accessor: ServicesAccessor, context: unknown): void {
			if (isCommentActionContext(context)) {
				getController(accessor)?.finishEditing(context.thread, save ? context.text : undefined);
			}
		}
	});
}

registerWorkbenchContribution2(PlanReviewCommentsContribution.ID, PlanReviewCommentsContribution, WorkbenchPhase.AfterRestored);

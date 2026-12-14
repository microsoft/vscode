/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { MarshalledId } from '../../../../base/common/marshallingIds.js';
import { isEqual } from '../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { isDefined } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { IRange, Range } from '../../../../editor/common/core/range.js';
import { Comment, CommentMode, CommentReaction, CommentThread, CommentThreadCollapsibleState } from '../../../../editor/common/languages.js';
import { localize } from '../../../../nls.js';
import { IMenuService, MenuId, MenuItemAction, MenuRegistry } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { CommentContextKeys } from '../common/commentContextKeys.js';
import { ICommentThreadsViewAction, ICommentThreadsViewComment, ICommentThreadsViewReaction, ICommentThreadsViewSnapshot, ICommentThreadsViewThread } from '../common/commentThreadsView.js';
import { CommentBodyRenderer } from './commentBodyRenderer.js';
import { ICommentController, ICommentInfo, ICommentService } from './commentService.js';

/** Runs an action of a thread, with the text of its reply box or of the comment being edited. */
type ActionRunner = (text: string | undefined) => Promise<unknown>;

interface IReplyAction {
	readonly label: string;
	readonly icon: string | undefined;
	readonly enabled: boolean;
	readonly run: ActionRunner;
}

const TEMPLATE_TIMEOUT_MS = 10_000;

/**
 * The comment threads that all comment controllers show for a document, for an editor that renders the document
 * itself (such as a custom editor) rather than in a code editor. Threads come with the actions that the comment
 * widget of a code editor offers for them, which run as if they were run from that widget.
 */
export class CommentThreadsView extends Disposable {

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	private readonly _onDidRevealThread = this._register(new Emitter<string>());
	/** Fires with the id of a thread that is expanded, such as by navigating to it. */
	readonly onDidRevealThread: Event<string> = this._onDidRevealThread.event;

	private _snapshot: ICommentThreadsViewSnapshot = { threads: [], canCreateThread: false };
	get snapshot(): ICommentThreadsViewSnapshot { return this._snapshot; }

	private _infos: readonly ICommentInfo[] = [];
	private _actions = new Map<string, ActionRunner>();
	private readonly _threadListeners = this._register(new DisposableStore());
	private readonly _updateScheduler = this._register(new RunOnceScheduler(() => this._update(), 0));
	private _updateSequence = 0;
	private readonly _bodyRenderer: CommentBodyRenderer;
	private _renderedBodyKeys = new Set<string>();

	constructor(
		readonly resource: URI,
		@ICommentService private readonly _commentService: ICommentService,
		@IMenuService private readonly _menuService: IMenuService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@IQuickInputService private readonly _quickInputService: IQuickInputService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		const scheduleUpdate = () => this._updateScheduler.schedule();
		this._bodyRenderer = this._register(instantiationService.createInstance(CommentBodyRenderer));
		this._register(this._bodyRenderer.onDidRender(scheduleUpdate));
		this._register(this._commentService.onDidUpdateCommentThreads(scheduleUpdate));
		this._register(this._commentService.onDidUpdateCommentingRanges(scheduleUpdate));
		this._register(this._commentService.onDidSetDataProvider(scheduleUpdate));
		this._register(this._commentService.onDidDeleteDataProvider(scheduleUpdate));
		this._register(this._commentService.onDidChangeCommentingEnabled(scheduleUpdate));
		// Actions depend on menus, which extensions contribute as they activate.
		this._register(MenuRegistry.onDidChangeMenu(e => {
			if ([MenuId.CommentThreadTitle, MenuId.CommentThreadActions, MenuId.CommentThreadAdditionalActions, MenuId.CommentTitle, MenuId.CommentActions].some(id => e.has(id))) {
				scheduleUpdate();
			}
		}));
		this._update();
	}

	/** Runs an action of the current snapshot. Does nothing when the snapshot no longer has the action. */
	async runAction(actionId: string, text: string | undefined): Promise<void> {
		await this._actions.get(actionId)?.(text);
	}

	/**
	 * Starts a thread with a first comment, the way the primary action of a new thread in a code editor would: a
	 * comment controller that takes comments at the range creates a new (template) thread, and its first reply action
	 * submits the comment. The user picks the controller when there are several.
	 */
	async createThread(range: IRange, text: string): Promise<void> {
		const infos = this._infos.filter(info => info.commentingRanges.fileComments || info.commentingRanges.ranges.some(r => Range.areIntersectingOrTouching(r, range)));
		const info = infos.length > 1
			? (await this._quickInputService.pick(infos.map(info => ({ label: info.label ?? info.uniqueOwner, info })), { placeHolder: localize('pickCommentController', "Select Comment Provider") }))?.info
			: infos[0];
		if (!info) {
			return;
		}
		const owner = info.uniqueOwner;
		const thread = await this._createTemplate(owner, range);
		try {
			const controller = this._commentService.getCommentController(owner);
			const submit = this._getReplyActions(owner, controller, thread).find(action => action.enabled);
			if (!submit) {
				throw new Error(localize('noSubmitAction', "{0} doesn't offer an action to add the comment.", info.label ?? owner));
			}
			this._commentService.logCommentAction(owner, 'startThread', 0);
			// The controller adds the comment to the template, or replaces the template with a new thread.
			await submit.run(text);
		} catch (error) {
			if (!thread.isDisposed) {
				this._commentService.disposeCommentThread(owner, thread.threadId);
			}
			throw error;
		}
	}

	private _createTemplate(owner: string, range: IRange): Promise<CommentThread<IRange>> {
		return new Promise<CommentThread<IRange>>((resolve, reject) => {
			const store = new DisposableStore();
			const timeout = setTimeout(() => {
				store.dispose();
				reject(new Error(localize('templateTimeout', "The comment couldn't be started.")));
			}, TEMPLATE_TIMEOUT_MS);
			store.add(toDisposable(() => clearTimeout(timeout)));
			// Controllers can add the template synchronously, so listen before asking for it.
			store.add(this._commentService.onDidUpdateCommentThreads(e => {
				const thread = e.uniqueOwner === owner ? e.added.find(thread => thread.isTemplate && thread.resource && isEqual(URI.parse(thread.resource), this.resource)) : undefined;
				if (thread) {
					store.dispose();
					resolve(thread);
				}
			}));
			this._commentService.createCommentThreadTemplate(owner, this.resource, Range.lift(range)).catch(error => {
				store.dispose();
				reject(error);
			});
		});
	}

	private async _update(): Promise<void> {
		const sequence = ++this._updateSequence;
		const infos = this._commentService.isCommentingEnabled
			? (await this._commentService.getDocumentComments(this.resource)).filter(isDefined)
			: [];
		if (sequence !== this._updateSequence || this._store.isDisposed) {
			return;
		}

		this._infos = infos;
		this._threadListeners.clear();
		this._actions = new Map();
		this._renderedBodyKeys = new Set();
		const threads: ICommentThreadsViewThread[] = [];
		for (const info of infos) {
			const controller = this._commentService.getCommentController(info.uniqueOwner);
			for (const thread of info.threads) {
				// Templates are new threads that are still being written; they are shown once they have a comment.
				if (thread.isDisposed || !thread.comments?.length || !thread.isDocumentCommentThread()) {
					continue;
				}
				this._listenToThread(thread, info.uniqueOwner);
				threads.push(this._toThread(info.uniqueOwner, controller, thread));
			}
		}
		this._bodyRenderer.retain(this._renderedBodyKeys);
		this._snapshot = {
			threads,
			canCreateThread: infos.some(info => info.commentingRanges.fileComments || info.commentingRanges.ranges.length > 0),
		};
		this._onDidChange.fire();
	}

	private _listenToThread(thread: CommentThread<IRange>, owner: string): void {
		const scheduleUpdate = () => this._updateScheduler.schedule();
		this._threadListeners.add(thread.onDidChangeComments(scheduleUpdate));
		this._threadListeners.add(thread.onDidChangeLabel(scheduleUpdate));
		this._threadListeners.add(thread.onDidChangeState(scheduleUpdate));
		this._threadListeners.add(thread.onDidChangeCanReply(scheduleUpdate));
		this._threadListeners.add(thread.onDidChangeCollapsibleState(state => {
			scheduleUpdate();
			if (state === CommentThreadCollapsibleState.Expanded) {
				this._onDidRevealThread.fire(getThreadId(owner, thread));
			}
		}));
	}

	private _toThread(owner: string, controller: ICommentController | undefined, thread: CommentThread<IRange>): ICommentThreadsViewThread {
		const threadId = getThreadId(owner, thread);
		const contextKeyService = this._createThreadContext(controller, thread);
		const titleActions = this._getMenuActions(MenuId.CommentThreadTitle, contextKeyService)
			.map(action => this._addAction(`${threadId}:title:${action.id}`, toActionInfo(action), () => action.run(thread)));
		const additionalActions = this._getMenuActions(MenuId.CommentThreadAdditionalActions, contextKeyService)
			.map(action => this._addAction(`${threadId}:additional:${action.id}`, toActionInfo(action), () => {
				this._commentService.logCommentAction(owner, 'threadAction', thread.comments?.length ?? 0);
				return action.run({ thread, $mid: MarshalledId.CommentThreadInstance });
			}));
		const replyActions = thread.canReply === false ? [] : this._getReplyActions(owner, controller, thread)
			.map((action, index) => this._addAction(`${threadId}:reply:${index}`, action, action.run));
		return {
			id: threadId,
			range: thread.range,
			label: thread.label,
			state: thread.state,
			collapsed: thread.collapsibleState === CommentThreadCollapsibleState.Collapsed,
			comments: (thread.comments ?? []).map(comment => this._toComment(owner, thread, comment, contextKeyService)),
			actions: [...titleActions, ...additionalActions],
			replyActions,
		};
	}

	private _toComment(owner: string, thread: CommentThread<IRange>, comment: Comment, threadContextKeyService: IContextKeyService): ICommentThreadsViewComment {
		const commentKey = `${getThreadId(owner, thread)}/${comment.uniqueIdInThread}`;
		const contextKeyService = threadContextKeyService.createOverlay([[CommentContextKeys.commentContext.key, comment.contextValue]]);
		const actions = this._menuService.getMenuActions(MenuId.CommentTitle, contextKeyService, { shouldForwardArgs: true })
			.flatMap(([group, actions]) => actions
				.filter(action => action instanceof MenuItemAction)
				.map(action => this._addAction(`${commentKey}:title:${action.id}`, toActionInfo(action), () => action.run(
					{ thread, commentUniqueId: comment.uniqueIdInThread, $mid: MarshalledId.CommentNode },
					{ commentControlHandle: thread.controllerHandle, commentThreadHandle: thread.commentThreadHandle, $mid: MarshalledId.CommentThread },
				), /^inline/.test(group))));
		const editActions = comment.mode === CommentMode.Editing
			? this._getMenuActions(MenuId.CommentActions, contextKeyService)
				.map(action => this._addAction(`${commentKey}:edit:${action.id}`, toActionInfo(action), text => action.run({ thread, commentUniqueId: comment.uniqueIdInThread, text, $mid: MarshalledId.CommentThreadNode })))
			: undefined;
		this._renderedBodyKeys.add(commentKey);
		// Like the comment widget: the reactions that someone gave, and a picker of the comment's reactions when the
		// controller handles reactions.
		const hasReactionHandler = this._commentService.hasReactionHandler(owner);
		const toReaction = (reaction: CommentReaction): ICommentThreadsViewReaction => ({
			label: reaction.label ?? '',
			icon: reaction.iconPath,
			count: reaction.count ?? 0,
			hasReacted: !!reaction.hasReacted,
			toggleActionId: reaction.canEdit || hasReactionHandler
				? this._addAction(`${commentKey}:reaction:${reaction.label}`, { label: reaction.label ?? '', icon: undefined, enabled: true }, async () => {
					this._commentService.logCommentAction(owner, 'react', thread.comments?.length ?? 0);
					await this._commentService.toggleReaction(owner, this.resource, thread, comment, reaction);
				}).id
				: undefined,
		});
		return {
			id: String(comment.uniqueIdInThread),
			body: typeof comment.body === 'string' ? comment.body : comment.body.value,
			renderedBody: this._bodyRenderer.render(commentKey, comment.body),
			openLinkActionId: this._addAction(`${commentKey}:openLink`, { label: '', icon: undefined, enabled: true }, href => href ? this._bodyRenderer.openLink(commentKey, href) : Promise.resolve()).id,
			author: comment.userName,
			authorIcon: comment.userIconPath,
			timestamp: comment.timestamp,
			actions,
			editActions,
			reactions: (comment.commentReactions ?? []).filter(reaction => !!reaction.count).map(toReaction),
			reactionPicker: hasReactionHandler ? (comment.commentReactions ?? []).map(toReaction) : [],
		};
	}

	/** The actions of the reply box of a thread, starting with the one that submits a comment. */
	private _getReplyActions(owner: string, controller: ICommentController | undefined, thread: CommentThread<IRange>): IReplyAction[] {
		const run = (submit: (text: string) => Promise<unknown>) => (text: string | undefined) => {
			this._commentService.logCommentAction(owner, 'submit', thread.comments?.length ?? 0);
			return submit(text ?? '');
		};
		const submitLabel = controller?.submitCommentThread ? controller.getSubmitCommentThreadLabel?.(thread) : undefined;
		const submit = controller?.submitCommentThread && submitLabel
			? [{ label: submitLabel, icon: undefined, enabled: true, run: run(text => controller.submitCommentThread!(thread, text)) }]
			: [];
		const menuActions = this._getMenuActions(MenuId.CommentThreadActions, this._createThreadContext(controller, thread))
			.map((action): IReplyAction => ({ ...toActionInfo(action), run: run(text => action.run({ thread, text, $mid: MarshalledId.CommentThreadReply })) }));
		return [...submit, ...menuActions];
	}

	private _createThreadContext(controller: ICommentController | undefined, thread: CommentThread<IRange>): IContextKeyService {
		return this._contextKeyService.createOverlay([
			[CommentContextKeys.commentControllerContext.key, controller?.contextValue],
			[CommentContextKeys.commentThreadContext.key, thread.contextValue],
			[CommentContextKeys.commentThreadIsEmpty.key, !thread.comments?.length],
			// Reply actions are offered for the text that is typed into the reply box.
			[CommentContextKeys.commentIsEmpty.key, false],
		]);
	}

	private _getMenuActions(menuId: MenuId, contextKeyService: IContextKeyService): MenuItemAction[] {
		return this._menuService.getMenuActions(menuId, contextKeyService, { shouldForwardArgs: true })
			.flatMap(([, actions]) => actions)
			.filter(action => action instanceof MenuItemAction);
	}

	/**
	 * Adds an action to the current snapshot. Its id is derived from what it acts on, so that it stays the same across
	 * snapshots and an editor can tell that a thread didn't change.
	 */
	private _addAction(key: string, info: Omit<ICommentThreadsViewAction, 'id' | 'inline'>, run: ActionRunner, inline = true): ICommentThreadsViewAction {
		let id = key;
		for (let i = 2; this._actions.has(id); i++) {
			id = `${key}#${i}`;
		}
		this._actions.set(id, run);
		return { id, label: info.label, icon: info.icon, enabled: info.enabled, inline };
	}
}

function toActionInfo(action: MenuItemAction): Omit<ICommentThreadsViewAction, 'id' | 'inline'> {
	const icon = action.item.icon;
	return { label: action.label, icon: ThemeIcon.isThemeIcon(icon) ? icon.id : undefined, enabled: action.enabled };
}

function getThreadId(owner: string, thread: CommentThread<IRange>): string {
	return `${owner}::${thread.threadId}`;
}

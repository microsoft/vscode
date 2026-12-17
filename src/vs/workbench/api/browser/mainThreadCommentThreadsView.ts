/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../base/common/codicons.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableMap } from '../../../base/common/lifecycle.js';
import { escape } from '../../../base/common/strings.js';
import { isEqual } from '../../../base/common/resources.js';
import { URI, UriComponents } from '../../../base/common/uri.js';
import { IRange } from '../../../editor/common/core/range.js';
import { localize } from '../../../nls.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { CommentThreadsView } from '../../contrib/comments/browser/commentThreadsView.js';
import { ICommentThreadsViewSnapshot, ICommentThreadsViewThread } from '../../contrib/comments/common/commentThreadsView.js';
import { IAgentEditorCommentsBridge } from '../../services/agentEditorComments/common/agentEditorComments.js';
import { extHostNamedCustomer, IExtHostContext } from '../../services/extensions/common/extHostCustomers.js';
import { ExtHostCommentThreadsViewShape, ExtHostContext, MainContext, MainThreadCommentThreadsViewShape } from '../common/extHost.protocol.js';

const AGENT_COMMENT_THREAD_ID_PREFIX = 'agentEditorComment::';
const DELETE_AGENT_COMMENT_ACTION_ID_PREFIX = 'agentEditorComment.delete::';

/**
 * The comment threads of a document for an extension that renders the document itself: those of the comment service,
 * and the agent feedback that the {@link IAgentEditorCommentsBridge} has and no comment controller shows yet.
 */
class ResourceCommentThreads extends Disposable {

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	private readonly _onDidRevealThread = this._register(new Emitter<string>());
	readonly onDidRevealThread: Event<string> = this._onDidRevealThread.event;

	private readonly _view: CommentThreadsView;

	constructor(
		private readonly _resource: URI,
		@IInstantiationService instantiationService: IInstantiationService,
		@IAgentEditorCommentsBridge private readonly _agentComments: IAgentEditorCommentsBridge,
	) {
		super();
		this._view = this._register(instantiationService.createInstance(CommentThreadsView, _resource));
		this._register(this._view.onDidChange(() => this._onDidChange.fire()));
		this._register(this._agentComments.onDidChangeComments(() => this._onDidChange.fire()));
		this._register(this._view.onDidRevealThread(id => this._onDidRevealThread.fire(id)));
		this._register(this._agentComments.onDidRevealComment(event => {
			if (!isEqual(event.resource, _resource)) {
				return;
			}
			// A comment controller that shows the comments gives its threads the ids of the comments.
			if (this._agentComments.isShownByCommentController(_resource)) {
				this._view.revealThread(event.id);
			} else {
				this._onDidRevealThread.fire(AGENT_COMMENT_THREAD_ID_PREFIX + event.id);
			}
		}));
	}

	get snapshot(): ICommentThreadsViewSnapshot {
		const viewSnapshot = this._view.snapshot;
		if (this._agentComments.isShownByCommentController(this._resource)) {
			return viewSnapshot;
		}
		const agentThreads = this._agentComments.getComments(this._resource).map((comment): ICommentThreadsViewThread => ({
			id: AGENT_COMMENT_THREAD_ID_PREFIX + comment.id,
			range: comment.range,
			label: undefined,
			state: undefined,
			collapsed: false,
			comments: [{
				id: comment.id,
				body: comment.body,
				renderedBody: `<span class="comment-body-plainstring">${escape(comment.body)}</span>`,
				openLinkActionId: '',
				author: localize('agentFeedbackAuthor', "Feedback"),
				authorIcon: undefined,
				timestamp: undefined,
				actions: [{ id: DELETE_AGENT_COMMENT_ACTION_ID_PREFIX + comment.id, label: localize('deleteAgentFeedback', "Delete"), icon: Codicon.trash.id, inline: true, enabled: true }],
				editActions: undefined,
				reactions: [],
				reactionPicker: [],
			}],
			actions: [],
			replyActions: [],
		}));
		return {
			threads: [...viewSnapshot.threads, ...agentThreads],
			canCreateThread: viewSnapshot.canCreateThread || this._agentComments.acceptsComments(this._resource),
		};
	}

	async createThread(range: IRange, text: string): Promise<void> {
		const takesAgentComments = this._agentComments.acceptsComments(this._resource) && !this._agentComments.isShownByCommentController(this._resource);
		await this._view.createThread(range, text, takesAgentComments ? {
			label: localize('agentFeedbackCreationTarget', "Feedback"),
			create: (range, text) => this._agentComments.addComment(this._resource, range, text),
		} : undefined);
	}

	async runAction(actionId: string, text: string | undefined): Promise<void> {
		if (actionId.startsWith(DELETE_AGENT_COMMENT_ACTION_ID_PREFIX)) {
			this._agentComments.deleteComment(this._resource, actionId.substring(DELETE_AGENT_COMMENT_ACTION_ID_PREFIX.length));
			return;
		}
		await this._view.runAction(actionId, text);
	}
}

@extHostNamedCustomer(MainContext.MainThreadCommentThreadsView)
export class MainThreadCommentThreadsView extends Disposable implements MainThreadCommentThreadsViewShape {

	private readonly _proxy: ExtHostCommentThreadsViewShape;
	private readonly _views = this._register(new DisposableMap<number, ResourceCommentThreads>());

	constructor(
		extHostContext: IExtHostContext,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) {
		super();
		this._proxy = extHostContext.getProxy(ExtHostContext.ExtHostCommentThreadsView);
	}

	async $createCommentThreadsView(handle: number, uri: UriComponents): Promise<void> {
		const view = this._instantiationService.createInstance(ResourceCommentThreads, URI.revive(uri));
		this._views.set(handle, view);
		view.onDidChange(() => this._proxy.$acceptCommentThreads(handle, view.snapshot));
		view.onDidRevealThread(id => this._proxy.$revealCommentThread(handle, id));
		this._proxy.$acceptCommentThreads(handle, view.snapshot);
	}

	async $createCommentThread(handle: number, range: IRange, text: string): Promise<void> {
		await this._views.get(handle)?.createThread(range, text);
	}

	async $runCommentThreadAction(handle: number, actionId: string, text: string | undefined): Promise<void> {
		await this._views.get(handle)?.runAction(actionId, text);
	}

	async $disposeCommentThreadsView(handle: number): Promise<void> {
		this._views.deleteAndDispose(handle);
	}
}

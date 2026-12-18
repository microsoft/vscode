/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as vscode from 'vscode';
import { Emitter } from '../../../base/common/event.js';
import { URI } from '../../../base/common/uri.js';
import { ICommentThreadsViewAction, ICommentThreadsViewReaction, ICommentThreadsViewSnapshot } from '../../contrib/comments/common/commentThreadsView.js';
import { ExtHostCommentThreadsViewShape, IMainContext, MainContext, MainThreadCommentThreadsViewShape } from './extHost.protocol.js';
import * as typeConvert from './extHostTypeConverters.js';

class ExtHostCommentThreadsViewInstance implements vscode.CommentThreadsView {

	private readonly _onDidChange = new Emitter<void>();
	readonly onDidChange = this._onDidChange.event;
	private readonly _onDidRevealThread = new Emitter<string>();
	readonly onDidRevealThread = this._onDidRevealThread.event;

	private _threads: readonly vscode.CommentThreadsViewThread[] = [];
	get threads(): readonly vscode.CommentThreadsViewThread[] { return this._threads; }

	private _canCreateThread = false;
	get canCreateThread(): boolean { return this._canCreateThread; }

	constructor(
		private readonly _handle: number,
		private readonly _proxy: MainThreadCommentThreadsViewShape,
		private readonly _onDispose: (handle: number) => void,
	) { }

	$accept(snapshot: ICommentThreadsViewSnapshot): void {
		this._threads = snapshot.threads.map(thread => Object.freeze<vscode.CommentThreadsViewThread>({
			id: thread.id,
			range: thread.range && typeConvert.Range.to(thread.range),
			label: thread.label,
			state: thread.state,
			collapsed: thread.collapsed,
			comments: thread.comments.map(comment => Object.freeze<vscode.CommentThreadsViewComment>({
				id: comment.id,
				body: comment.body,
				renderedBody: comment.renderedBody,
				openLinkActionId: comment.openLinkActionId,
				author: comment.author,
				authorIcon: comment.authorIcon && URI.revive(comment.authorIcon),
				timestamp: comment.timestamp,
				actions: comment.actions.map(toAction),
				editActions: comment.editActions?.map(toAction),
				reactions: comment.reactions.map(toReaction),
				reactionPicker: comment.reactionPicker.map(toReaction),
			})),
			actions: thread.actions.map(toAction),
			replyActions: thread.replyActions.map(toAction),
		}));
		this._canCreateThread = snapshot.canCreateThread;
		this._onDidChange.fire();
	}

	$reveal(threadId: string): void {
		this._onDidRevealThread.fire(threadId);
	}

	async createThread(range: vscode.Range, text: string): Promise<void> {
		await this._proxy.$createCommentThread(this._handle, typeConvert.Range.from(range), text);
	}

	async runAction(actionId: string, text?: string): Promise<void> {
		await this._proxy.$runCommentThreadAction(this._handle, actionId, text);
	}

	dispose(): void {
		this._proxy.$disposeCommentThreadsView(this._handle);
		this._onDidChange.dispose();
		this._onDidRevealThread.dispose();
		this._onDispose(this._handle);
	}
}

function toAction(action: ICommentThreadsViewAction): vscode.CommentThreadsViewAction {
	return Object.freeze({ ...action });
}

function toReaction(reaction: ICommentThreadsViewReaction): vscode.CommentThreadsViewReaction {
	return Object.freeze({ ...reaction, icon: reaction.icon && URI.revive(reaction.icon) });
}

export class ExtHostCommentThreadsView implements ExtHostCommentThreadsViewShape {
	private static _handlePool = 0;

	private readonly _proxy: MainThreadCommentThreadsViewShape;
	private readonly _views = new Map<number, ExtHostCommentThreadsViewInstance>();

	constructor(mainContext: IMainContext) {
		this._proxy = mainContext.getProxy(MainContext.MainThreadCommentThreadsView);
	}

	createCommentThreadsView(uri: vscode.Uri): vscode.CommentThreadsView {
		const handle = ExtHostCommentThreadsView._handlePool++;
		const view = new ExtHostCommentThreadsViewInstance(handle, this._proxy, h => this._views.delete(h));
		this._views.set(handle, view);
		this._proxy.$createCommentThreadsView(handle, uri);
		return view;
	}

	$acceptCommentThreads(handle: number, snapshot: ICommentThreadsViewSnapshot): void {
		this._views.get(handle)?.$accept(snapshot);
	}

	$revealCommentThread(handle: number, threadId: string): void {
		this._views.get(handle)?.$reveal(threadId);
	}
}

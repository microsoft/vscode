/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { UriComponents } from '../../../../base/common/uri.js';
import { IRange } from '../../../../editor/common/core/range.js';
import { CommentThreadState } from '../../../../editor/common/languages.js';

/**
 * What an editor that renders a document itself needs to show the comment threads of the document and run their
 * actions, see {@link https://github.com/microsoft/vscode/blob/main/src/vscode-dts/vscode.proposed.commentThreadsView.d.ts}.
 */
export interface ICommentThreadsViewSnapshot {
	readonly threads: readonly ICommentThreadsViewThread[];
	readonly canCreateThread: boolean;
}

export interface ICommentThreadsViewThread {
	readonly id: string;
	readonly range: IRange | undefined;
	readonly label: string | undefined;
	readonly state: CommentThreadState | undefined;
	readonly collapsed: boolean;
	readonly comments: readonly ICommentThreadsViewComment[];
	readonly actions: readonly ICommentThreadsViewAction[];
	readonly replyActions: readonly ICommentThreadsViewAction[];
}

export interface ICommentThreadsViewComment {
	readonly id: string;
	readonly body: string;
	/** The body rendered to sanitized HTML by the workbench's Markdown renderer, as the comment widget shows it. */
	readonly renderedBody: string;
	/** Opens a link of {@link renderedBody}, given as the action's text. */
	readonly openLinkActionId: string;
	readonly author: string;
	readonly authorIcon: UriComponents | undefined;
	readonly timestamp: string | undefined;
	readonly actions: readonly ICommentThreadsViewAction[];
	readonly editActions: readonly ICommentThreadsViewAction[] | undefined;
	/** The reactions that someone gave. */
	readonly reactions: readonly ICommentThreadsViewReaction[];
	/** The reactions that can be given, for a reaction picker. Empty when the comment can't be reacted to. */
	readonly reactionPicker: readonly ICommentThreadsViewReaction[];
}

export interface ICommentThreadsViewReaction {
	readonly label: string;
	readonly icon: UriComponents | undefined;
	readonly count: number;
	readonly hasReacted: boolean;
	/** Toggles the reaction, or `undefined` when it can't be toggled. */
	readonly toggleActionId: string | undefined;
}

export interface ICommentThreadsViewAction {
	readonly id: string;
	readonly label: string;
	readonly icon: string | undefined;
	readonly inline: boolean;
	readonly enabled: boolean;
}

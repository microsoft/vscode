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
	readonly author: string;
	readonly authorIcon: UriComponents | undefined;
	readonly timestamp: string | undefined;
	readonly actions: readonly ICommentThreadsViewAction[];
	readonly editActions: readonly ICommentThreadsViewAction[] | undefined;
}

export interface ICommentThreadsViewAction {
	readonly id: string;
	readonly label: string;
	readonly icon: string | undefined;
	readonly inline: boolean;
	readonly enabled: boolean;
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

declare module 'vscode' {

	/**
	 * A live, read-only view of the comment threads that all comment controllers (and the workbench itself, for
	 * example for agent feedback) show for a document. It lets an editor that renders the document itself, such as a
	 * custom editor, show the same threads as the text editor and run their actions.
	 */
	export interface CommentThreadsView extends Disposable {
		/**
		 * The threads that have at least one comment, in no particular order.
		 */
		readonly threads: readonly CommentThreadsViewThread[];

		/**
		 * Whether {@link createThread} can start a thread on the document.
		 */
		readonly canCreateThread: boolean;

		/**
		 * Fires when {@link threads} or {@link canCreateThread} change.
		 */
		readonly onDidChange: Event<void>;

		/**
		 * Fires with the {@link CommentThreadsViewThread.id id} of a thread that should be revealed, for example when
		 * the user navigates to it.
		 */
		readonly onDidRevealThread: Event<string>;

		/**
		 * Starts a thread on a range with a first comment, the way the primary action of a new thread in the text
		 * editor would. When several comment controllers can take the comment, the user is asked which one.
		 */
		createThread(range: Range, text: string): Thenable<void>;

		/**
		 * Runs one of the actions of the current {@link threads}.
		 *
		 * @param actionId The {@link CommentThreadsViewAction.id id} of the action.
		 * @param text The text typed into the reply box or the comment being edited, for actions that take it.
		 */
		runAction(actionId: string, text?: string): Thenable<void>;
	}

	export interface CommentThreadsViewThread {
		/** Identifies the thread across updates of the view. */
		readonly id: string;
		/** The range the thread is about, or `undefined` for a thread about the whole document. */
		readonly range: Range | undefined;
		readonly label: string | undefined;
		readonly state: CommentThreadState | undefined;
		/** Whether the thread is shown collapsed. */
		readonly collapsed: boolean;
		readonly comments: readonly CommentThreadsViewComment[];
		/** The actions in the title of the thread. */
		readonly actions: readonly CommentThreadsViewAction[];
		/** The actions of the reply box, which take its text. Empty when the thread can't be replied to. */
		readonly replyActions: readonly CommentThreadsViewAction[];
	}

	export interface CommentThreadsViewComment {
		/** Identifies the comment within its thread. */
		readonly id: string;
		/** The comment, as Markdown. */
		readonly body: string;
		readonly author: string;
		readonly authorIcon: Uri | undefined;
		/** When the comment was made, as an ISO 8601 date. */
		readonly timestamp: string | undefined;
		/** The actions of the comment. */
		readonly actions: readonly CommentThreadsViewAction[];
		/**
		 * When the comment is being edited, the actions that end the edit, which take the edited text.
		 * `undefined` when the comment isn't being edited.
		 */
		readonly editActions: readonly CommentThreadsViewAction[] | undefined;
	}

	export interface CommentThreadsViewAction {
		readonly id: string;
		readonly label: string;
		/** The id of the codicon of the action, if it has one. */
		readonly icon: string | undefined;
		/** Whether the action is shown next to its comment or thread, rather than in a menu. */
		readonly inline: boolean;
		readonly enabled: boolean;
	}

	export namespace comments {
		/**
		 * Creates a view of the comment threads of a document.
		 *
		 * @param uri The document. It only needs to be backed by an open {@link TextDocument}, not shown in a
		 * {@link TextEditor}.
		 */
		export function createCommentThreadsView(uri: Uri): CommentThreadsView;
	}
}

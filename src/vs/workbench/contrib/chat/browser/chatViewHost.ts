/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { IObservable } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { SessionTypeSelectionReason } from '../common/constants.js';
import { IChatWidget } from './chat.js';
import { IChatViewSessionsListProvider } from './widgetHosts/viewPane/chatViewSessionsList.js';

export const IChatViewHostService = createDecorator<IChatViewHostService>('chatViewHostService');

/** The chat that a host shows ({@link IChatViewHost.shownSession}), and why it shows it. */
export interface IChatViewHostShownSession {
	readonly resource: URI;
	/**
	 * `open` when the user brought the chat up, such as by picking it in the sessions list or starting a new chat;
	 * `commit` when the first request of a new chat made it the session it became, which the user did not pick; `restore`
	 * when the host shows a chat that it does not bring up for the user, such as the chat it last showed as the window
	 * starts, or one opened with {@link IChatViewHostOpenOptions.restore}; `keepFolder` when the user brought it up where
	 * the window's folder stays as it is, such as by a link to it in the window ({@link IChatViewHostOpenOptions.keepFolder}).
	 */
	readonly reason: 'open' | 'commit' | 'restore' | 'keepFolder';
}

/** How {@link IChatViewHost.reveal} shows the host. */
export interface IChatViewHostRevealOptions {
	/**
	 * Waits for the widget of the chat it shows while the host has none yet, such as the Chat view before its body first
	 * renders, rather than resolving to `undefined`.
	 */
	readonly waitForWidget?: boolean;
}

/** How {@link IChatViewHost.openSession} shows a session. */
export interface IChatViewHostOpenOptions {
	readonly preserveFocus?: boolean;
	readonly sessionTypeSelectionReason?: SessionTypeSelectionReason;
	/**
	 * Shows the session as one the host restores ({@link IChatViewHostShownSession.reason} `restore`) rather than one
	 * the user opens, such as the chat that was last shown where the user moved the window's folder.
	 */
	readonly restore?: boolean;
	/**
	 * Shows the session as the one that the first request of the chat it shows made of it ({@link IChatViewHostShownSession.reason}
	 * `commit`), rather than one the user opens.
	 */
	readonly commit?: boolean;
	/**
	 * Shows the session as one the user opens where the window's folder stays as it is ({@link IChatViewHostShownSession.reason}
	 * `keepFolder`), such as by a link to it in the window, rather than following it to where the session works.
	 */
	readonly keepFolder?: boolean;
}

/** Why a host shows a session that it opens with `options`. */
export function getChatViewHostOpenReason(options: IChatViewHostOpenOptions | undefined): IChatViewHostShownSession['reason'] {
	return options?.commit ? 'commit' : options?.restore ? 'restore' : options?.keepFolder ? 'keepFolder' : 'open';
}

/** What a new chat aims at, such as the folder and the session type of a new session that a sessions list starts. */
export interface IChatViewNewChatTarget {
	/** The folder the session of the new chat works in. */
	readonly folder?: URI;
	readonly providerId?: string;
	readonly sessionType?: string;
	/** The model the new chat starts with, where its session type offers it. */
	readonly modelId?: string;
	/** The mode the new chat shows, such as an agent's custom agent, where its session type offers it. */
	readonly modeId?: string;
	/** Whether the session of the new chat runs in a Dev Container. */
	readonly requireDevContainer?: boolean;
	/**
	 * Where the session of the new chat works: in a new worktree of {@link folder} (`worktree`). Unset, it works in
	 * {@link folder}.
	 */
	readonly placement?: 'worktree';
}

/** How {@link IChatViewHost.newChat} starts a new chat. */
export interface IChatViewHostNewChatOptions {
	readonly preserveFocus?: boolean;
	/**
	 * Starts the new chat in the host's own view, also where New Chat would leave it to the chat widget it acts on, such as the
	 * Chat view that shows a chat: a new session that a sessions list starts, rather than New Chat of a chat widget.
	 */
	readonly ownChat?: boolean;
	/** Cancelled once a later request supersedes the New Chat, such as an open: the host then starts no new chat. */
	readonly token?: CancellationToken;
}

/** How {@link IChatViewHost.startSession} starts a session that its caller may send a first request to. */
export interface IChatViewHostSessionStartOptions {
	/** Whether the session is a new local chat, rather than the session of the given resource. */
	readonly local: boolean;
	/** Whether its first request copies another conversation, which can take a while to show. */
	readonly importingConversation: boolean;
	/** Called once the host shows, before the session loads. */
	readonly beforeOpen?: () => void;
	/** What a new-session composer that the host shows for the start aims at, such as a new worktree of a folder. */
	readonly target?: IChatViewNewChatTarget;
}

/** A session that {@link IChatViewHost.startSession} started; disposing it ends the start without completing it. */
export interface IChatViewHostSessionStart extends IDisposable {
	/** The session moved to `sessionResource`, such as an untitled session that its first request made real. */
	moved(sessionResource: URI): Promise<void>;
	/**
	 * The start is done: its first request, if any, was sent (`sent`) or not, and the session is `sessionResource`. Resolves
	 * to whether the host shows the session, such as not a new session whose request did not run.
	 */
	complete(sessionResource: URI, sent: boolean): Promise<boolean>;
	/**
	 * A new-session composer of the session's type, to put back a first request that was not sent and that the host does not
	 * show; `undefined` when the host has none.
	 */
	createComposer(): Promise<IChatWidget | undefined>;
}

/**
 * What shows the chats of the Chat view: the Chat view itself, unless something replaces it, such as the Agents view of an
 * editor window.
 */
export interface IChatViewHost {
	/** Shows the host and resolves to the widget of the chat it shows. */
	reveal(preserveFocus?: boolean, options?: IChatViewHostRevealOptions): Promise<IChatWidget | undefined>;
	/**
	 * Shows the host and resolves to the widget of the chat of `sessionResource` when the host already holds that chat, without
	 * loading it again; to `undefined` when it does not. A host that does not implement it holds no chat to reveal this way.
	 */
	revealIfShowing?(sessionResource: URI, options?: IChatViewHostOpenOptions): Promise<IChatWidget | undefined>;
	/** Shows the chat of `sessionResource` in the host and resolves to its widget; to `undefined` when it cannot show it. */
	openSession(sessionResource: URI, options?: IChatViewHostOpenOptions): Promise<IChatWidget | undefined>;
	/** Shows the host, or hides it while it shows. Resolves to whether it shows afterwards. */
	toggle(): Promise<boolean>;
	/** Starts showing the session of `sessionResource`, which its caller may send a first request to. */
	startSession(sessionResource: URI, options: IChatViewHostSessionStartOptions): Promise<IChatViewHostSessionStart>;
	/**
	 * Whether the host shows the chat of `sessionResource`. A host that does not leaves revealing, opening and starting it to
	 * the Chat view, such as a host that shows only some kinds of chats; without it, the host shows every chat.
	 */
	canShow?(sessionResource: URI): boolean;
	/**
	 * Starts a new chat in the host, as New Chat of the Chat view does, and resolves to whether it takes it once its new chat
	 * shows, so that a request that follows goes to it. A host that does not implement it leaves New Chat to the chat widget it
	 * acts on. `target` is a hint, such as the folder and session type of a new session that a sessions list starts: a host may
	 * aim its new chat at it or ignore it. The Chat view's own host ignores it and starts its default new chat.
	 */
	newChat?(target?: IChatViewNewChatTarget, options?: IChatViewHostNewChatOptions): Promise<boolean>;
	/** The chat the host shows; a host that does not implement it reports none. */
	readonly shownSession?: IObservable<IChatViewHostShownSession | undefined>;
}

/**
 * The widget that the Chat view shows in place of its own chat while it shows a new chat, such as a feature's new-session
 * composer. The Chat view creates it ({@link IChatViewContribution.newChatComposer}) in a container of its own, where its
 * chat goes, beside or below its sessions, and shows the chat of the session it starts.
 */
export interface IChatViewNewChatComposer extends IDisposable {
	layout(width: number, height: number): void;
	focus(): void;
	setVisible(visible: boolean): void;
	/** Aims the composer at `target`, such as the folder of a new session that a sessions list starts. */
	aim(target: IChatViewNewChatTarget): void;
	/** Fires with the chat of the session that the composer started, which the Chat view then shows in its place. */
	readonly onDidStart: Event<URI>;
	/** Tells the composer that the Chat view shows `chat`, one that the composer started ({@link onDidStart}). */
	didShowStartedChat(chat: URI): void;
}

/**
 * The widget class of the Chat view's new-chat composers, with the state its widgets share as static arguments: the Chat
 * view creates each in a container of its own, aimed at a target, if any.
 */
export type ChatViewNewChatComposerDescriptor = SyncDescriptor<IChatViewNewChatComposer>;

/** What a feature contributes to the Chat view while it is registered ({@link IChatViewHostService.register}). */
export interface IChatViewContribution {
	/** A host that replaces the Chat view as where its chats show. */
	readonly host?: IChatViewHost;
	/** A sessions list that the Chat view shows in place of its own. */
	readonly sessionsList?: IChatViewSessionsListProvider;
	/** What takes what is dropped on a chat of the window, such as a session that opens there, in the Chat view or a chat editor. */
	readonly dropTarget?: IChatViewDropTargetProvider;
	/** Whether the Chat view shows only its sessions while a host replaces it ({@link IChatViewHostService.sessionsOnly}). */
	readonly sessionsOnly?: boolean;
	/** Whether the chats open elsewhere, such as in editors, so the Chat view shows only its sessions even while no host replaces it ({@link IChatViewHostService.sessionsOnly}). */
	readonly chatsOpenElsewhere?: boolean;
	/** Whether new chats open as editors and the Chat view stays sessions-only even while it holds a draft. */
	readonly newChatsOpenInEditor?: boolean;
	/** What the Chat view shows in place of its own chat while it shows a new chat, such as a new-session composer. */
	readonly newChatComposer?: ChatViewNewChatComposerDescriptor;
}

/**
 * Takes what is dropped on a chat of the window, such as the Chat view's or a chat editor's, ahead of the chat's input around
 * which it shows, which attaches what is dropped on the input itself.
 */
export interface IChatViewDropTargetProvider {
	/**
	 * Takes what is dropped on `element`, a chat, until the returned disposable is disposed. `chat` is the chat that it shows
	 * then; `open` opens the chats of what is dropped, such as of sessions, where the chat says, such as in its place or beside it.
	 */
	create(element: HTMLElement, chat: () => URI | undefined, open: (chats: readonly URI[]) => void): IDisposable;
}

/**
 * The host of the Chat view's chats, and what the Chat view shows. Everything that would show the Chat view goes through it.
 * By default the host is the Chat view, with its own sessions list; a feature changes that while its contribution is
 * registered with {@link register}.
 */
export interface IChatViewHostService extends IChatViewHost {
	readonly _serviceBrand: undefined;

	revealIfShowing(sessionResource: URI, options?: IChatViewHostOpenOptions): Promise<IChatWidget | undefined>;

	/** A new chat of its own (`ownChat`) that the host in use leaves to the Chat view starts in the Chat view. */
	newChat(target?: IChatViewNewChatTarget, options?: IChatViewHostNewChatOptions): Promise<boolean>;

	/** Whether a registered host replaces the Chat view, which then shows only the chats the host leaves to it. */
	readonly replaced: IObservable<boolean>;
	/**
	 * Counts what asked the hosts to show something: opens, starts, reveals and New Chats. Each supersedes those before it,
	 * so a caller that awaits one can tell whether a later one came meanwhile.
	 */
	readonly requests: IObservable<number>;
	/**
	 * Whether the Chat view hosts the chat that was opened or started last: it does by default, and for a chat the host that
	 * replaces it leaves to it. Then the Chat view shows that chat, not only its sessions.
	 */
	readonly chatViewHosts: IObservable<boolean>;
	/**
	 * The chat that the host that showed a chat last shows: the one that opened or started a chat last, the Chat view for the
	 * chats the host in use leaves to it, or the one that restored its chat last. None while that host does not report one
	 * ({@link IChatViewHost.shownSession}). Each report of the host is a new object, also of the chat it shows already, and
	 * passes through as it is: consumers tell reports apart by identity, so a new object only ever marks a new report.
	 */
	readonly shownSession: IObservable<IChatViewHostShownSession | undefined>;

	/** The sessions list that the Chat view shows in place of its own: of the contribution registered last that gives one. */
	readonly sessionsList: IObservable<IChatViewSessionsListProvider | undefined>;
	/** What takes what is dropped on a chat of the window: of the contribution registered last that gives one. */
	readonly dropTarget: IObservable<IChatViewDropTargetProvider | undefined>;
	/**
	 * Whether a feature is going to give the Chat view a sessions list ({@link sessionsList}) that has not registered yet, such as
	 * while the window restores. Until it does, the Chat view shows no sessions list, rather than its own that the provided one
	 * would replace.
	 */
	readonly sessionsListExpected: IObservable<boolean>;
	/**
	 * Whether the Chat view shows only its sessions, without its chat: while a contribution asks for it
	 * ({@link IChatViewContribution.sessionsOnly}) while a host replaces it and the Chat view does not host the chat shown
	 * last, or while a contribution has the chats open elsewhere ({@link IChatViewContribution.chatsOpenElsewhere}) and the
	 * Chat view does not host the chat shown last of a host that replaces it, nor a new chat that it started.
	 */
	readonly sessionsOnly: IObservable<boolean>;
	/** Whether a contribution has the chats open elsewhere, such as in editors ({@link IChatViewContribution.chatsOpenElsewhere}). */
	readonly chatsOpenElsewhere: IObservable<boolean>;
	/** Whether a contribution routes new chats to editors ({@link IChatViewContribution.newChatsOpenInEditor}). */
	readonly newChatsOpenInEditor: IObservable<boolean>;
	/** What the Chat view shows in place of its own chat while it shows a new chat ({@link IChatViewContribution.newChatComposer}). */
	readonly newChatComposer: IObservable<ChatViewNewChatComposerDescriptor | undefined>;

	/**
	 * Registers what a feature contributes to the Chat view until the returned disposable is disposed. Of each part, the
	 * contribution registered last that gives it is the one in use; disposing it gives the use back to the one before.
	 */
	register(contribution: IChatViewContribution): IDisposable;
}

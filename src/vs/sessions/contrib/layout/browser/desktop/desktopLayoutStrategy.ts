/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IObservable, IReader } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { DesktopOwnerCompositionStore } from './desktopOwnerCompositionStore.js';
import { IShownChat } from '../../../../../workbench/services/sessions/common/sessionPane.js';

/**
 * Shared controller state that desktop layout strategies read/coordinate
 * through. Implemented by the desktop layout controller; the concrete
 * services each strategy needs are injected into the strategy directly via DI.
 */
export interface IDesktopLayoutContext {
	/** `> 0` while a session-switch layout restore is in progress. */
	readonly isRestoringSessionLayout: boolean;
	/** Runs `work` while a session-switch layout restore is held. */
	withSessionLayoutRestore(work: () => void | Promise<unknown>): void;
	/** Fires when a session-switch layout restore fully settles, so strategies reconcile off the settled state rather than the transient changes during the restore. */
	readonly onDidEndSessionLayoutRestore: Event<void>;
	/** `true` while the whole side pane (editor + aux bar) is being toggled together. */
	readonly togglingSidePane: boolean;
	readonly multipleSessionsVisibleObs: IObservable<boolean>;
	readonly multipleChatsVisibleObs: IObservable<boolean>;
	/** Like {@link multipleChatsVisibleObs}, but not counting the panes a maximized pane hides. */
	readonly multipleChatsShownObs: IObservable<boolean>;
	/** Whether the grid has several panes, counting detached panes and those a maximized pane hides. */
	readonly multiplePanesVisibleObs: IObservable<boolean>;
	readonly activeSessionResourceObs: IObservable<URI | undefined>;
	hasSavedWorkingSet(sessionResource: URI): boolean;
	completeChangesEditorTransition(): void;
	chatLayoutActive(reader?: IReader): boolean;
	chatLayoutSuspended(reader?: IReader): boolean;
	readonly sharedChatLayout: boolean;
	/** The session and chat the main window shows, from its host. */
	shownByMainWindow(reader?: IReader): IShownChat | undefined;
	/** The session the main window shows, from its host. */
	readonly mainWindowSession: IObservable<ISession | undefined>;
	ownerKeyFor(shown: IShownChat, reader?: IReader): URI | undefined;
	compositionKeyFor(shown: IShownChat, reader?: IReader): URI | undefined;
	readonly compositionStore: DesktopOwnerCompositionStore;
}

/**
 * Base class for a desktop layout behaviour, owning its own disposables.
 *
 * Exactly two concrete strategies extend this — one per session lifecycle stage:
 * {@link import('./desktopDraftSessionStrategy.js').DesktopDraftSessionStrategy} (workspace-backed
 * and workspace-less drafts) and {@link import('./desktopExistingSessionStrategy.js').DesktopExistingSessionStrategy}
 * (a created, workspace-backed session). Each owns the full vertical slice of behaviour for its stage:
 * side-pane visibility, the detail-panel (Changes/Files) mapping, and — for the two workspace
 * stages — the managed docked tabs and detail-only editor-area collapse.
 *
 * Shared mechanics (the managed-tabs reconcile pipeline + editor-area collapse and the Existing
 * Editor-visibility-profile storage) live in non-strategy coordinator classes in this
 * folder — see `desktopDockedTabsCoordinator.ts`, `desktopDetailPanelCoordinator.ts`, and
 * `desktopVisibilityProfileStore.ts`. The shared detail coordinator retains content selection,
 * context publication, and transient hide state; each lifecycle strategy decides Auxiliary Bar visibility. The shared mechanics are owned by
 * {@link import('./desktopExistingSessionStrategy.js').DesktopExistingSessionStrategy}
 * (the docked-tabs coordinator, since its reconcile pipeline is shared across the New→Existing
 * submit transition) or by the controller (the visibility-profile store, since it backs one
 * combined storage blob for both workspace stages).
 */
export abstract class DesktopLayoutStrategy extends Disposable {
	constructor(protected readonly _ctx: IDesktopLayoutContext) {
		super();
	}

	protected _multipleLayoutOwnersVisible(reader?: IReader, shownOnly = false): boolean {
		const chats = shownOnly ? this._ctx.multipleChatsShownObs : this._ctx.multipleChatsVisibleObs;
		const observable = this._ctx.chatLayoutActive(reader) && !this._ctx.sharedChatLayout
			? chats
			: this._ctx.multipleSessionsVisibleObs;
		return reader ? observable.read(reader) : observable.get();
	}

	/**
	 * Whether a chat of another session is shown alongside the active one. Chats of the same
	 * session share its main editor part, and mounted sessions whose chats are not shown (e.g.
	 * while a chat is maximized) do not count.
	 */
	protected _otherSessionShown(): boolean {
		return this._ctx.multipleSessionsVisibleObs.get() && this._multipleLayoutOwnersVisible(undefined, true);
	}
}

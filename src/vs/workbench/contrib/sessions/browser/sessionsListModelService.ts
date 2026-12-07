/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { equalSets } from '../../../../base/common/collections.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, IObservable, IReader, observableFromEvent, observableSignalFromEvent, observableValue, runOnChange, transaction } from '../../../../base/common/observable.js';
import { ThemeIcon, themeColorFromId } from '../../../../base/common/themables.js';
import { isStringArray } from '../../../../base/common/types.js';
import { localize } from '../../../../nls.js';
import { CanvasesEnabledSettingId } from '../../../../platform/agentHost/common/agentService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { agentSessionNeedsInputForeground } from '../../../common/agentsColors.js';
import { AutomationSessionsListMode, SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING } from '../common/sessionConfig.js';
import { ISession, SessionStatus } from '../../../services/sessions/common/session.js';
import { ISessionsManagementService } from '../common/sessionsManagement.js';
import { getSessionInboxActivity, isSessionInboxStateCurrent, SessionInboxAction, SessionInboxState } from '../common/sessionInbox.js';
import { ISessionAttentionService } from '../common/sessionAttentionService.js';
export const enum SessionListModelChangeKind {
	Pinned = 'pinned',
	Sort = 'sort',
	/** Whether an automation session is shown in the sessions list. */
	AutomationListing = 'automationListing',
	Inbox = 'inbox',
	/** Whether a session is left out of the sessions list for a while; see {@link ISessionsListModelService.hideSessionsProvisionally}. */
	ProvisionallyHidden = 'provisionallyHidden',
	/** Whether a session whose canvas is in the sidebar is left out of the sessions list; see {@link ISessionsListModelService.hideCanvasSessions}. */
	CanvasListing = 'canvasListing',
}

/**
 * Why a session is left out of the sessions list while its canvas is in the sidebar: by `default`, as a session started
 * from the Canvases section is until the user sends a message in it, or `explicit`ly, at the user's request, which a
 * message does not change.
 */
type CanvasSessionHiddenReason = 'default' | 'explicit';

/**
 * The two sort modes the sessions list supports. Mirrors the values of the
 * (contrib-layer) `SessionsSorting` enum, kept as a plain string union here so
 * this service stays in the services layer and never imports from contrib.
 */
export type SessionSortMode = 'created' | 'updated';

export type SessionSortEntry = Pick<ISession, 'sessionId' | 'createdAt' | 'updatedAt'>;

export interface ISessionListModelChangeEvent {
	readonly changes: ReadonlyArray<{ readonly sessionId: string; readonly kind: SessionListModelChangeKind }>;
}

/**
 * Service that manages UI-only state for sessions: pinned, manual sort order, and
 * which automation sessions and sessions whose canvas is in the sidebar are shown in the sessions list.
 * The order of a session's nested chats is owned by its provider, never by the list.
 *
 * This state is purely local (persisted in storage) and not synced to providers.
 * Extracted from SessionsList so it can be consumed by any component (title bar,
 * views, actions) without going through the view.
 *
 * Note: read/unread state is **not** managed here — it is owned by the sessions
 * provider and surfaced via {@link ISession.isRead}. Marking happens through
 * {@link ISessionsManagementService}.
 */
export interface ISessionsListModelService {
	readonly _serviceBrand: undefined;

	/** Fires when a session's pinned, sort, or listing state changes. */
	readonly onDidChange: Event<ISessionListModelChangeEvent>;

	// -- Pinning --

	pinSession(session: ISession): void;
	unpinSession(session: ISession): void;
	unpinSessions(sessions: ISession[]): void;
	isSessionPinned(session: ISession): boolean;

	/**
	 * The pinned headers of the sessions list, in the order they were pinned: custom groups by
	 * their header id (`group:<id>`), and workspace, repository, or environment sections by their
	 * placement key. The list shows them in its Pinned section.
	 */
	readonly pinnedSectionIds: IObservable<readonly string[]>;
	pinSection(sectionId: string): void;
	unpinSection(sectionId: string): void;
	/**
	 * Pins `sectionId` in the place of `formerSectionId` among the pinned headers, when that is pinned and `sectionId` is not,
	 * such as a section whose id changed. `formerSectionId` stays pinned.
	 */
	adoptSectionPin(formerSectionId: string, sectionId: string): void;

	getInboxState(session: ISession, reader?: IReader): SessionInboxState | undefined;
	readonly highPrioritySessionIds: IObservable<ReadonlySet<string>>;
	setHighPriority(sessions: readonly ISession[], highPriority: boolean): void;
	/**
	 * Changes local triage state, returning an undo that does not overwrite subsequent decisions. Undoing changes latest
	 * first undoes each of them, also where they changed the same sessions.
	 */
	setInboxState(sessions: readonly ISession[], action: SessionInboxAction): () => void;

	// -- Automation sessions --

	/**
	 * Whether the session belongs in the sessions list. Every session that is not
	 * {@link hideSessionsProvisionally hidden provisionally}, not an automation
	 * session, and not {@link hideCanvasSessions hidden while its canvas is in the sidebar} does.
	 * An automation session does when the user showed it, or when
	 * {@link SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING} lists every
	 * automation session and the user did not hide it.
	 */
	isSessionListed(session: ISession, reader?: IReader): boolean;

	/**
	 * Leaves `sessions` out of the sessions list until the returned disposable is disposed, such as while deleting them
	 * can still be undone. Holds on a session add up; none is persisted.
	 */
	hideSessionsProvisionally(sessions: readonly ISession[]): IDisposable;

	/** Shows automation sessions in the sessions list too, at the user's request. They remain listed in Automations. */
	showAutomationSessions(sessions: readonly ISession[]): void;

	/**
	 * Shows an automation session in the sessions list because the user sent a
	 * message in it, unless the user chose {@link hideAutomationSessions} for it.
	 */
	showRepliedAutomationSession(session: ISession): void;

	/**
	 * Lists automation sessions only in Automations again, until the user shows them explicitly. Returns an undo that
	 * restores how the sessions were listed before, except for those the user has shown since.
	 */
	hideAutomationSessions(sessions: readonly ISession[]): () => void;

	// -- Sessions whose canvas is in the sidebar --

	/**
	 * Leaves the session `sessionId` out of the sessions list by `default` while its canvas is in the sidebar. Takes the
	 * session's ID, so a session can be left out before it is listed.
	 */
	hideCanvasSessionById(sessionId: string): void;

	/** Lists the session `sessionId` in the sessions list again, however it was left out while its canvas is in the sidebar. */
	showCanvasSessionById(sessionId: string): void;

	/** Lists `sessions` in the sessions list again, however they were left out while their canvas is in the sidebar. */
	showCanvasSessions(sessions: readonly ISession[]): void;

	/**
	 * Lists a session in the sessions list because the user sent a message in it, unless the user chose
	 * {@link hideCanvasSessions} for it.
	 */
	showRepliedCanvasSession(session: ISession): void;

	/**
	 * Leaves `sessions` out of the sessions list at the user's request while their canvas is in the sidebar, until the
	 * user shows them again. Returns an undo that restores how the sessions were listed before, except for those whose
	 * listing has changed since.
	 */
	hideCanvasSessions(sessions: readonly ISession[]): () => void;

	// -- Legacy read-state migration --

	/** One-time, per-session migration of the legacy read set into provider-owned read state. */
	migrateLegacyReadState(session: ISession): void;

	// -- Manual sort order --

	/**
	 * The effective numeric sort key for a session in the given sort mode. This
	 * is the manually assigned override when one exists, otherwise the natural
	 * timestamp (`createdAt` for `'created'`, `updatedAt` for `'updated'`).
	 * Sessions are displayed in descending order of this value.
	 */
	getSortKey(session: SessionSortEntry, mode: SessionSortMode): number;

	/** The natural (non-overridden) sort key for a session in the given mode. */
	getNaturalSortKey(session: SessionSortEntry, mode: SessionSortMode): number;

	/** Whether the session has a manual sort override in the given mode. */
	hasSortOverride(sessionId: string, mode: SessionSortMode): boolean;

	/**
	 * Apply a batch of manual sort changes for a single mode. Overrides in
	 * `set` are stored, ids in `clear` are removed (falling back to the natural
	 * key). Fires a single {@link onDidChange} for all affected sessions.
	 */
	applySortChanges(mode: SessionSortMode, set: ReadonlyMap<string, number>, clear: Iterable<string>): void;

	// -- Status icon --

	/**
	 * The status-based icon shown next to a session's title across the sessions
	 * UI (sessions list, sessions picker, session header). Centralized here so
	 * all surfaces stay in sync.
	 *
	 * Note: when motion is allowed, surfaces that host a {@link SessionStatusIcon}
	 * (sessions list, session header) render a pixel spinner for `InProgress`.
	 * Other states, including the pulsing report-question icon for `NeedsInput`, use the
	 * icon returned here. Surfaces that don't host the widget, such as the
	 * sessions picker, also use these icons.
	 */
	getStatusIcon(status: SessionStatus, isRead: boolean, isArchived: boolean, completedStateIcon?: ThemeIcon): ThemeIcon;
}

export const ISessionsListModelService = createDecorator<ISessionsListModelService>('sessionsListModelService');

const PINNED_SESSIONS_KEY = 'sessionsListControl.pinnedSessions';
const PINNED_SECTIONS_KEY = 'sessionsListControl.pinnedSections';

/** Reads stored pins for maintenance across profiles without changing profile-local list state. */
export function readSessionPinnedIds(storageService: IStorageService): readonly string[] {
	const ids = storageService.getObject(PINNED_SESSIONS_KEY, StorageScope.PROFILE, []);
	if (!isStringArray(ids)) {
		throw new Error(localize('sessionsList.invalidStoredPins', "Unable to read stored session pins."));
	}
	return ids;
}

/** How recently an unread session from before the Inbox's first use must have been modified to still be admitted. */
const UNREAD_HISTORICAL_INBOX_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function isUnreadSessionModifiedRecently(session: ISession, reader?: IReader): boolean {
	return !session.isRead.read(reader) && session.updatedAt.read(reader).getTime() >= Date.now() - UNREAD_HISTORICAL_INBOX_WINDOW_MS;
}

type StoredSessionInboxState = SessionInboxState | { readonly kind: 'resumed' };

interface ISessionInboxUndoToken {
	state: StoredSessionInboxState;
}

export class SessionsListModelService extends Disposable implements ISessionsListModelService {

	declare readonly _serviceBrand: undefined;

	private static readonly INBOX_STATE_KEY = 'sessionsListControl.inboxState';
	private static readonly HIGH_PRIORITY_KEY = 'sessionsListControl.highPrioritySessions';
	private static readonly SHOWN_AUTOMATION_SESSIONS_KEY = 'sessionsListControl.shownAutomationSessions';
	private static readonly HIDDEN_AUTOMATION_SESSIONS_KEY = 'sessionsListControl.hiddenAutomationSessions';
	private static readonly HIDDEN_CANVAS_SESSIONS_KEY = 'sessionsListControl.hiddenCanvasSessions';
	private static readonly SORT_OVERRIDES_KEY = 'sessionsListControl.sortOverrides';
	private static readonly UPDATED_DEFAULT_PLACEMENTS_KEY = 'sessionsListControl.updatedDefaultPlacements';
	/** Retired: a list-owned order of nested chats, which conflicted with the order their provider owns. */
	private static readonly RETIRED_CHAT_ORDER_KEY = 'sessionsListControl.chatOrder';
	private static readonly LEGACY_READ_SESSIONS_KEY = 'sessionsListControl.readSessions';
	private static readonly READ_MIGRATION_DONE_KEY = 'sessionsListControl.readMigrationDone';
	private static readonly UNREAD_DEFAULT_CUTOFF = new Date('2026-05-12T00:00:00.000Z');

	private readonly _onDidChange = this._register(new Emitter<ISessionListModelChangeEvent>());
	readonly onDidChange: Event<ISessionListModelChangeEvent> = this._onDidChange.event;

	private readonly _pinnedSessionIds: Set<string>;
	private readonly _pinnedSectionIds = observableValue<readonly string[]>(this, []);
	readonly pinnedSectionIds: IObservable<readonly string[]> = this._pinnedSectionIds;
	private readonly _inboxState = observableValue<ReadonlyMap<string, StoredSessionInboxState>>(this, new Map());
	readonly highPrioritySessionIds: IObservable<ReadonlySet<string>>;
	private readonly _inboxUndoTokens = new Map<string, ISessionInboxUndoToken>();
	private readonly _snoozeTimer = this._register(new RunOnceScheduler(() => this.expireSnoozes(), 0));
	private readonly _shownAutomationSessionIds = observableValue<ReadonlySet<string>>(this, new Set());
	/** Automation sessions the user hid from the list; neither a later message nor the setting shows them again. */
	private readonly _hiddenAutomationSessionIds = observableValue<ReadonlySet<string>>(this, new Set());
	/** How many holds leave each session out of the list, by session ID; see {@link hideSessionsProvisionally}. */
	private readonly _provisionallyHiddenSessionIds = observableValue<ReadonlyMap<string, number>>(this, new Map());
	/** Sessions left out of the list while their canvas is in the sidebar, and why, by session ID; see {@link hideCanvasSessions}. */
	private readonly _hiddenCanvasSessions = observableValue<ReadonlyMap<string, CanvasSessionHiddenReason>>(this, new Map());
	/** Pending Undo targets of {@link hideCanvasSessions}, kept so identity migration updates them before Undo runs. */
	private readonly _canvasListingUndoTargets = new Set<Map<string, CanvasSessionHiddenReason | undefined>>();
	private readonly _canvasesEnabled: IObservable<boolean>;
	private readonly _automationSessionsMode: IObservable<AutomationSessionsListMode>;
	private readonly _sortOverrides: Record<SessionSortMode, Map<string, number>>;
	private readonly _updatedDefaultPlacements: Map<string, number | null>;
	private readonly _legacyReadSessionIds: Set<string> | undefined;
	private readonly _migratedReadSessionIds: Set<string>;

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@IConfigurationService configurationService: IConfigurationService,
		@ISessionAttentionService private readonly sessionAttentionService: ISessionAttentionService,
	) {
		super();

		this._pinnedSessionIds = this.loadSet(PINNED_SESSIONS_KEY);
		this._pinnedSectionIds.set([...this.loadSet(PINNED_SECTIONS_KEY)], undefined);
		// Another window of the profile may pin headers too; edit the latest list so neither overwrites the other.
		this._register(this.storageService.onDidChangeValue(StorageScope.PROFILE, PINNED_SECTIONS_KEY, this._store)(e => {
			if (e.external) {
				this._pinnedSectionIds.set([...this.loadSet(PINNED_SECTIONS_KEY)], undefined);
			}
		}));
		this.highPrioritySessionIds = observableFromEvent(this, this.storageService.onDidChangeValue(StorageScope.PROFILE, SessionsListModelService.HIGH_PRIORITY_KEY, this._store), () => this.loadSet(SessionsListModelService.HIGH_PRIORITY_KEY));
		this.loadInboxState();
		this._register(this.storageService.onDidChangeValue(StorageScope.PROFILE, SessionsListModelService.INBOX_STATE_KEY, this._store)(e => {
			if (e.external) {
				this.loadInboxState();
			}
		}));
		this._shownAutomationSessionIds.set(this.loadSet(SessionsListModelService.SHOWN_AUTOMATION_SESSIONS_KEY), undefined);
		this._hiddenAutomationSessionIds.set(this.loadSet(SessionsListModelService.HIDDEN_AUTOMATION_SESSIONS_KEY), undefined);
		this._hiddenCanvasSessions.set(this.loadHiddenCanvasSessions(), undefined);
		this._canvasesEnabled = observableConfigValue(CanvasesEnabledSettingId, true, configurationService);
		this._register(runOnChange(this._canvasesEnabled, () => {
			const hiddenCanvas = this._hiddenCanvasSessions.get();
			if (hiddenCanvas.size === 0) {
				return;
			}
			this.fireChanges(this.sessionsManagementService.getSessions()
				.filter(session => !session.isAutomation?.get() && hiddenCanvas.has(session.sessionId))
				.map(session => ({ sessionId: session.sessionId, kind: SessionListModelChangeKind.CanvasListing })));
		}));
		this._automationSessionsMode = observableConfigValue(SESSIONS_LIST_SHOW_AUTOMATION_SESSIONS_SETTING, AutomationSessionsListMode.AfterReply, configurationService);
		this._register(runOnChange(this._automationSessionsMode, (mode, previous) => {
			if ((mode === AutomationSessionsListMode.Always) !== (previous === AutomationSessionsListMode.Always)) {
				const shown = this._shownAutomationSessionIds.get();
				const hidden = this._hiddenAutomationSessionIds.get();
				this.fireChanges(this.sessionsManagementService.getSessions()
					.filter(session => session.isAutomation?.get() && !shown.has(session.sessionId) && !hidden.has(session.sessionId))
					.map(session => ({ sessionId: session.sessionId, kind: SessionListModelChangeKind.AutomationListing })));
			}
		}));
		this._sortOverrides = this.loadSortOverrides();
		this._updatedDefaultPlacements = this.loadUpdatedDefaultPlacements();
		this.storageService.remove(SessionsListModelService.RETIRED_CHAT_ORDER_KEY, StorageScope.PROFILE);
		const legacyRead = this.loadSet(SessionsListModelService.LEGACY_READ_SESSIONS_KEY);
		this._legacyReadSessionIds = legacyRead.size > 0 ? legacyRead : undefined;
		this._migratedReadSessionIds = this.loadSet(SessionsListModelService.READ_MIGRATION_DONE_KEY);

		this.migratePreviousIdentities(this.sessionsManagementService.getSessions());
		// A session replaced by one with another ID, such as one its host hands off to another connection, continues as it
		this._register(this.sessionsManagementService.onDidReplaceSession(({ from, to }) => this.migrateIdentities([[from.sessionId, to.sessionId]])));
		this._register(this.sessionsManagementService.onDidChangeSessions(() => {
			const sessions = this.sessionsManagementService.getSessions();
			this.migratePreviousIdentities(sessions);
			this.updateDefaultPlacement(sessions);
		}));
		this.updateDefaultPlacement(this.sessionsManagementService.getSessions());

		// Read the sessions afresh: a replacement migrates its state before the change event, and a stale list would admit the replaced session.
		const sessionsChanged = observableSignalFromEvent(this, this.sessionsManagementService.onDidChangeSessions);
		this._register(autorun(reader => {
			sessionsChanged.read(reader);
			const sessions = new Map(this.sessionsManagementService.getSessions().map(session => [session.sessionId, session]));
			const state = this._inboxState.read(reader);
			const attention = this.sessionAttentionService.sessionAttention.read(reader);
			const next = new Map(state);
			for (const [id, value] of state) {
				if (value.kind === 'resumed') {
					continue;
				}
				const session = sessions.get(id);
				const currentAttention = attention.get(id);
				if (!isSessionInboxStateCurrent(value, session, Date.now(), reader, currentAttention)) {
					next.set(id, { kind: 'resumed' });
					continue;
				}
				const pendingInput = currentAttention?.pendingInput;
				if ((value.kind === 'done' || value.kind === 'untilActivity') && session && !session.loading.read(reader)
					&& pendingInput && pendingInput.notificationId !== pendingInput.provisionalId && value.notificationIds?.includes(pendingInput.provisionalId)) {
					// Hydration acknowledges this input, not future inputs sharing the provider timestamp.
					const hydrated = { ...value, notificationIds: value.notificationIds.map(id => id === pendingInput.provisionalId ? pendingInput.notificationId : id) };
					next.set(id, hydrated);
					const undoToken = this._inboxUndoTokens.get(id);
					if (undoToken?.state === value) {
						undoToken.state = hydrated;
					}
				}
			}
			for (const [id, session] of sessions) {
				if (!next.has(id) && attention.has(id) && !session.isArchived.read(reader)
					&& session.status.read(reader) === SessionStatus.Completed && !this.getInboxState(session, reader)) {
					next.set(id, { kind: 'resumed' });
				}
			}
			if ([...next].some(([id, value]) => state.get(id) !== value)) {
				this.saveInboxState(next);
			}
		}));

		// Only a definitive deletion discards pin, sort, and listing
		// state. A session merely dropping out of the provider's list is an
		// eviction (e.g. an agent that cannot answer `listSessions` yet reports
		// no sessions), and discarding state there would permanently unpin
		// sessions that come back on the next refresh.
		this._register(this.sessionsManagementService.onDidDeleteSession(session => {
			this.deleteSession(session);
		}));
	}

	// -- Legacy read-state migration --

	private migratePreviousIdentities(sessions: readonly ISession[]): void {
		this.migrateIdentities(sessions.flatMap(session => (session.previousIdentities ?? []).map((previous): [string, string] => [previous.sessionId, session.sessionId])));
	}

	/**
	 * Moves the list state of each `[from, to]` session ID to `to`, where `to` has none of that state of its own.
	 * An Inbox entry that records no triage, such as automatic admission before the replacement, counts as none.
	 */
	private migrateIdentities(identities: readonly (readonly [from: string, to: string])[]): void {
		if (!identities.length) {
			return;
		}
		let changed = false;
		let inboxChanged = false;
		const inbox = new Map(this._inboxState.get());
		const shown = new Set(this._shownAutomationSessionIds.get());
		const hidden = new Set(this._hiddenAutomationSessionIds.get());
		const hiddenCanvas = new Map(this._hiddenCanvasSessions.get());
		const highPriority = new Set(this.highPrioritySessionIds.get());
		const sets = [this._pinnedSessionIds, highPriority, this._migratedReadSessionIds, shown, hidden, ...(this._legacyReadSessionIds ? [this._legacyReadSessionIds] : [])];
		const move = <T>(map: Map<string, T>, from: string, to: string) => {
			if (map.has(from)) {
				if (!map.has(to)) {
					map.set(to, map.get(from)!);
				}
				map.delete(from);
				changed = true;
			}
		};
		for (const [from, to] of identities) {
			if (from === to) {
				continue;
			}
			for (const set of sets) {
				if (set.delete(from)) {
					set.add(to);
					changed = true;
				}
			}
			move(this._sortOverrides.created, from, to);
			move(this._sortOverrides.updated, from, to);
			move(this._updatedDefaultPlacements, from, to);
			move(hiddenCanvas, from, to);
			for (const undoTarget of this._canvasListingUndoTargets) {
				if (undoTarget.has(from)) {
					if (!undoTarget.has(to)) {
						undoTarget.set(to, undoTarget.get(from));
					}
					undoTarget.delete(from);
				}
			}
			const state = inbox.get(from);
			if (state) {
				if ((inbox.get(to)?.kind ?? 'resumed') === 'resumed') {
					// Acknowledged notification IDs are prefixed with the session ID.
					const prefix = `${from}:`;
					inbox.set(to, (state.kind === 'done' || state.kind === 'untilActivity') && state.notificationIds
						? { ...state, notificationIds: state.notificationIds.map(id => id.startsWith(prefix) ? `${to}:${id.slice(prefix.length)}` : id) }
						: state);
				}
				inbox.delete(from);
				changed = true;
				inboxChanged = true;
			}
		}
		if (changed) {
			transaction(tx => {
				this._shownAutomationSessionIds.set(shown, tx);
				this._hiddenAutomationSessionIds.set(hidden, tx);
				this._hiddenCanvasSessions.set(hiddenCanvas, tx);
			});
			this.saveSet(PINNED_SESSIONS_KEY, this._pinnedSessionIds);
			this.saveSet(SessionsListModelService.HIGH_PRIORITY_KEY, highPriority);
			this.saveSet(SessionsListModelService.READ_MIGRATION_DONE_KEY, this._migratedReadSessionIds);
			this.saveSet(SessionsListModelService.SHOWN_AUTOMATION_SESSIONS_KEY, shown);
			this.saveSet(SessionsListModelService.HIDDEN_AUTOMATION_SESSIONS_KEY, hidden);
			this.saveHiddenCanvasSessions(hiddenCanvas);
			this.saveSortOverrides();
			this.saveUpdatedDefaultPlacements();
			if (inboxChanged) {
				this.saveInboxState(inbox);
			}
		}
	}

	// TODO@sandy081 Remove after 2026-10-14. Additive only: never marks unread
	// (the provider already defaults to unread); the one-shot guard stops a later
	// legitimate unread from being re-flipped to read on refresh.
	migrateLegacyReadState(session: ISession): void {
		const sessionId = session.sessionId;
		if (this._migratedReadSessionIds.has(sessionId)) {
			return;
		}
		const wasRead = (this._legacyReadSessionIds?.has(sessionId) ?? false)
			|| session.updatedAt.get() < SessionsListModelService.UNREAD_DEFAULT_CUTOFF;
		if (!wasRead) {
			return;
		}
		this.sessionsManagementService.markRead(session);
		this._migratedReadSessionIds.add(sessionId);
		this.saveSet(SessionsListModelService.READ_MIGRATION_DONE_KEY, this._migratedReadSessionIds);
	}

	// -- Pinning --

	pinSession(session: ISession): void {
		if (this._pinnedSessionIds.has(session.sessionId)) {
			return;
		}
		this._pinnedSessionIds.add(session.sessionId);
		this.saveSet(PINNED_SESSIONS_KEY, this._pinnedSessionIds);
		this._onDidChange.fire({ changes: [{ sessionId: session.sessionId, kind: SessionListModelChangeKind.Pinned }] });
	}

	unpinSession(session: ISession): void {
		if (!this._pinnedSessionIds.has(session.sessionId)) {
			return;
		}
		this._pinnedSessionIds.delete(session.sessionId);
		this.saveSet(PINNED_SESSIONS_KEY, this._pinnedSessionIds);
		this._onDidChange.fire({ changes: [{ sessionId: session.sessionId, kind: SessionListModelChangeKind.Pinned }] });
	}

	unpinSessions(sessions: ISession[]): void {
		const changed: { sessionId: string; kind: SessionListModelChangeKind }[] = [];
		for (const session of sessions) {
			if (this._pinnedSessionIds.delete(session.sessionId)) {
				changed.push({ sessionId: session.sessionId, kind: SessionListModelChangeKind.Pinned });
			}
		}
		if (changed.length > 0) {
			this.saveSet(PINNED_SESSIONS_KEY, this._pinnedSessionIds);
			this._onDidChange.fire({ changes: changed });
		}
	}

	isSessionPinned(session: ISession): boolean {
		return this._pinnedSessionIds.has(session.sessionId);
	}

	pinSection(sectionId: string): void {
		const pinned = this._pinnedSectionIds.get();
		if (!pinned.includes(sectionId)) {
			this.setPinnedSectionIds([...pinned, sectionId]);
		}
	}

	unpinSection(sectionId: string): void {
		const pinned = this._pinnedSectionIds.get();
		if (pinned.includes(sectionId)) {
			this.setPinnedSectionIds(pinned.filter(id => id !== sectionId));
		}
	}

	adoptSectionPin(formerSectionId: string, sectionId: string): void {
		const pinned = this._pinnedSectionIds.get();
		const index = pinned.indexOf(formerSectionId);
		if (index !== -1 && !pinned.includes(sectionId)) {
			this.setPinnedSectionIds([...pinned.slice(0, index + 1), sectionId, ...pinned.slice(index + 1)]);
		}
	}

	private setPinnedSectionIds(ids: readonly string[]): void {
		this.saveSet(PINNED_SECTIONS_KEY, new Set(ids));
		this._pinnedSectionIds.set(ids, undefined);
	}

	setHighPriority(sessions: readonly ISession[], highPriority: boolean): void {
		const current = this.highPrioritySessionIds.get();
		if (sessions.some(session => current.has(session.sessionId) !== highPriority)) {
			const ids = new Set(current);
			for (const { sessionId } of sessions) {
				if (highPriority) {
					ids.add(sessionId);
				} else {
					ids.delete(sessionId);
				}
			}
			this.saveSet(SessionsListModelService.HIGH_PRIORITY_KEY, ids);
		}
	}

	getInboxState(session: ISession, reader?: IReader): SessionInboxState | undefined {
		const state = this._inboxState.read(reader).get(session.sessionId);
		const attention = this.sessionAttentionService.sessionAttention.read(reader).get(session.sessionId);
		if (state) {
			return state.kind !== 'resumed' && isSessionInboxStateCurrent(state, session, Date.now(), reader, attention) ? state : undefined;
		}
		if (attention?.isHistoricalCompletion) {
			if (!isUnreadSessionModifiedRecently(session, reader)) {
				return { kind: 'done', activity: getSessionInboxActivity(session, reader), notificationIds: attention.notificationIds, isHistoricalCompletion: true };
			}
		}
		return undefined;
	}

	setInboxState(sessions: readonly ISession[], action: SessionInboxAction): () => void {
		if (typeof action === 'number' && (!Number.isFinite(action) || action <= Date.now())) {
			throw new Error('Snooze time must be in the future');
		}
		const previous = new Map<string, StoredSessionInboxState | undefined>();
		const applied = new Map<string, ISessionInboxUndoToken>();
		// The undo of the change before, which undoing this one makes possible again, as when one notice undoes both.
		const previousTokens = new Map<string, ISessionInboxUndoToken | undefined>();
		const next = new Map(this._inboxState.get());
		for (const session of sessions) {
			if (session.isArchived.get() || previous.has(session.sessionId)) {
				continue;
			}
			previous.set(session.sessionId, next.get(session.sessionId));
			previousTokens.set(session.sessionId, this._inboxUndoTokens.get(session.sessionId));
			const state: StoredSessionInboxState = action === undefined ? { kind: 'resumed' }
				: typeof action === 'number' ? { kind: 'snoozed', until: action }
					: action === 'hold' ? { kind: 'hold' }
						: { kind: action, activity: getSessionInboxActivity(session), notificationIds: this.sessionAttentionService.sessionAttention.get().get(session.sessionId)?.notificationIds };
			applied.set(session.sessionId, { state });
			next.set(session.sessionId, state);
		}
		this.saveInboxState(next);
		for (const [id, token] of applied) {
			this._inboxUndoTokens.set(id, token);
		}
		return () => {
			const restored = new Map(this._inboxState.get());
			for (const [id, state] of previous) {
				const token = applied.get(id)!;
				if (this._inboxUndoTokens.get(id) === token && restored.get(id) === token.state) {
					const previousToken = previousTokens.get(id);
					if (previousToken) {
						this._inboxUndoTokens.set(id, previousToken);
					} else {
						this._inboxUndoTokens.delete(id);
					}
					if (state) {
						restored.set(id, state);
					} else {
						restored.delete(id);
					}
				}
			}
			this.saveInboxState(restored);
		};
	}

	private loadInboxState(): void {
		const state = new Map<string, StoredSessionInboxState>();
		const raw = this.storageService.get(SessionsListModelService.INBOX_STATE_KEY, StorageScope.PROFILE);
		if (raw) {
			let entries: unknown;
			try {
				entries = JSON.parse(raw);
			} catch (error) {
				onUnexpectedError(error);
				return;
			}
			if (!Array.isArray(entries)) {
				onUnexpectedError(new Error('Invalid sessions inbox state'));
				return;
			}
			for (const entry of entries) {
				// Skip malformed entries individually so one bad value cannot discard every other triage decision.
				const parsed = Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' ? parseStoredSessionInboxState(entry[1]) : undefined;
				if (parsed) {
					state.set(entry[0], parsed);
				}
			}
		}
		this.updateInboxState(state);
	}

	private saveInboxState(state: ReadonlyMap<string, StoredSessionInboxState>): void {
		this.storageService.store(SessionsListModelService.INBOX_STATE_KEY, JSON.stringify([...state]), StorageScope.PROFILE, StorageTarget.USER);
		this.updateInboxState(state);
	}

	private updateInboxState(state: ReadonlyMap<string, StoredSessionInboxState>): void {
		const previous = this._inboxState.get();
		for (const [id, token] of this._inboxUndoTokens) {
			if (token.state !== state.get(id)) {
				this._inboxUndoTokens.delete(id);
			}
		}
		this._inboxState.set(state, undefined);
		this._snoozeTimer.cancel();
		const deadlines = [...state.values()].flatMap(value => value.kind === 'snoozed' ? [value.until] : []);
		if (deadlines.length) {
			this._snoozeTimer.schedule(Math.min(0x7fffffff, Math.max(0, Math.min(...deadlines) - Date.now())));
		}
		this.fireChanges([...new Set([...previous.keys(), ...state.keys()])]
			.filter(id => previous.get(id) !== state.get(id))
			.map(sessionId => ({ sessionId, kind: SessionListModelChangeKind.Inbox })));
	}

	private expireSnoozes(): void {
		const state = new Map(this._inboxState.get());
		for (const [id, value] of state) {
			if (value.kind === 'snoozed' && value.until <= Date.now()) {
				state.set(id, { kind: 'resumed' });
			}
		}
		this.saveInboxState(state);
	}

	// -- Automation sessions --

	isSessionListed(session: ISession, reader?: IReader): boolean {
		if (this._provisionallyHiddenSessionIds.read(reader).has(session.sessionId)) {
			return false;
		}
		if (!session.isAutomation?.read(reader)) {
			return !this._canvasesEnabled.read(reader) || !this._hiddenCanvasSessions.read(reader).has(session.sessionId);
		}
		if (this._hiddenAutomationSessionIds.read(reader).has(session.sessionId)) {
			return false;
		}
		if (session.isScheduledChat?.read(reader)) {
			return true;
		}
		return this._shownAutomationSessionIds.read(reader).has(session.sessionId)
			|| this._automationSessionsMode.read(reader) === AutomationSessionsListMode.Always;
	}

	showAutomationSessions(sessions: readonly ISession[]): void {
		this.fireChanges(this.updateAutomationListing(sessions, (shown, hidden, sessionId) => {
			shown.add(sessionId);
			hidden.delete(sessionId);
		}));
	}

	showRepliedAutomationSession(session: ISession): void {
		if (!this._hiddenAutomationSessionIds.get().has(session.sessionId)) {
			this.fireChanges(this.updateAutomationListing([session], (shown, _hidden, sessionId) => shown.add(sessionId)));
		}
	}

	hideAutomationSessions(sessions: readonly ISession[]): () => void {
		const shownBefore = this._shownAutomationSessionIds.get();
		const hiddenBefore = this._hiddenAutomationSessionIds.get();
		const previous = new Map(sessions.map(session => [session.sessionId, { shown: shownBefore.has(session.sessionId), hidden: hiddenBefore.has(session.sessionId) }]));
		this.fireChanges(this.updateAutomationListing(sessions, (shown, hidden, sessionId) => {
			shown.delete(sessionId);
			hidden.add(sessionId);
		}));
		return () => {
			// A session the user has shown since keeps that choice.
			const stillHidden = sessions.filter(session => this._hiddenAutomationSessionIds.get().has(session.sessionId) && !this._shownAutomationSessionIds.get().has(session.sessionId));
			this.fireChanges(this.updateAutomationListing(stillHidden, (shown, hidden, sessionId) => {
				const { shown: wasShown, hidden: wasHidden } = previous.get(sessionId)!;
				if (wasShown) {
					shown.add(sessionId);
				}
				if (!wasHidden) {
					hidden.delete(sessionId);
				}
			}));
		};
	}

	// -- Sessions whose canvas is in the sidebar --

	hideCanvasSessionById(sessionId: string): void {
		this.fireChanges(this.updateCanvasListing(hidden => hidden.set(sessionId, 'default')));
	}

	showCanvasSessionById(sessionId: string): void {
		this.fireChanges(this.updateCanvasListing(hidden => hidden.delete(sessionId)));
	}

	showCanvasSessions(sessions: readonly ISession[]): void {
		this.fireChanges(this.updateCanvasListing(hidden => {
			for (const session of sessions) {
				hidden.delete(session.sessionId);
			}
		}));
	}

	showRepliedCanvasSession(session: ISession): void {
		if (this._hiddenCanvasSessions.get().get(session.sessionId) === 'default') {
			this.showCanvasSessionById(session.sessionId);
		}
	}

	hideCanvasSessions(sessions: readonly ISession[]): () => void {
		const before = this._hiddenCanvasSessions.get();
		const previous = new Map(sessions.map(session => [session.sessionId, before.get(session.sessionId)]));
		this.fireChanges(this.updateCanvasListing(hidden => {
			for (const sessionId of previous.keys()) {
				hidden.set(sessionId, 'explicit');
			}
		}));
		this._canvasListingUndoTargets.add(previous);
		return () => {
			this._canvasListingUndoTargets.delete(previous);
			this.fireChanges(this.updateCanvasListing(hidden => {
				for (const [sessionId, reason] of previous) {
					// A session whose listing has changed since keeps that change.
					if (hidden.get(sessionId) !== 'explicit') {
						continue;
					}
					if (reason) {
						hidden.set(sessionId, reason);
					} else {
						hidden.delete(sessionId);
					}
				}
			}));
		};
	}

	/** Applies `update` to the sessions left out of the list while their canvas is in the sidebar, persists it, and returns the sessions whose state changed. */
	private updateCanvasListing(update: (hidden: Map<string, CanvasSessionHiddenReason>) => void): ISessionListModelChangeEvent['changes'] {
		const previous = this._hiddenCanvasSessions.get();
		const hidden = new Map(previous);
		update(hidden);
		const changes = [...new Set([...previous.keys(), ...hidden.keys()])]
			.filter(sessionId => previous.get(sessionId) !== hidden.get(sessionId))
			.map(sessionId => ({ sessionId, kind: SessionListModelChangeKind.CanvasListing }));
		if (changes.length > 0) {
			for (const target of this._canvasListingUndoTargets) {
				for (const sessionId of [...target.keys()]) {
					if (hidden.get(sessionId) !== 'explicit') {
						target.delete(sessionId);
					}
				}
				if (target.size === 0) {
					this._canvasListingUndoTargets.delete(target);
				}
			}
			this._hiddenCanvasSessions.set(hidden, undefined);
			this.saveHiddenCanvasSessions(hidden);
		}
		return changes;
	}

	hideSessionsProvisionally(sessions: readonly ISession[]): IDisposable {
		const sessionIds = [...new Set(sessions.map(session => session.sessionId))];
		const update = (delta: 1 | -1) => {
			const previous = this._provisionallyHiddenSessionIds.get();
			const holds = new Map(previous);
			for (const sessionId of sessionIds) {
				const count = (holds.get(sessionId) ?? 0) + delta;
				if (count > 0) {
					holds.set(sessionId, count);
				} else {
					holds.delete(sessionId);
				}
			}
			this._provisionallyHiddenSessionIds.set(holds, undefined);
			this.fireChanges(sessionIds
				.filter(sessionId => previous.has(sessionId) !== holds.has(sessionId))
				.map(sessionId => ({ sessionId, kind: SessionListModelChangeKind.ProvisionallyHidden })));
		};
		update(1);
		return toDisposable(() => update(-1));
	}

	/** Applies `update` to each session's explicit listing state, persists it, and returns the sessions whose listing changed. */
	private updateAutomationListing(sessions: readonly ISession[], update: (shown: Set<string>, hidden: Set<string>, sessionId: string) => void): ISessionListModelChangeEvent['changes'] {
		const unique = [...new Map(sessions.map(session => [session.sessionId, session])).values()];
		const wasListed = unique.map(session => this.isSessionListed(session));
		const previousShown = this._shownAutomationSessionIds.get();
		const previousHidden = this._hiddenAutomationSessionIds.get();
		const wasExplicitlyShown = unique.map(session => previousShown.has(session.sessionId));
		const wasExplicitlyHidden = unique.map(session => previousHidden.has(session.sessionId));
		const shown = new Set(previousShown);
		const hidden = new Set(previousHidden);
		for (const session of unique) {
			update(shown, hidden, session.sessionId);
		}
		transaction(tx => {
			if (!equalSets(shown, previousShown)) {
				this._shownAutomationSessionIds.set(shown, tx);
				this.saveSet(SessionsListModelService.SHOWN_AUTOMATION_SESSIONS_KEY, shown);
			}
			if (!equalSets(hidden, previousHidden)) {
				this._hiddenAutomationSessionIds.set(hidden, tx);
				this.saveSet(SessionsListModelService.HIDDEN_AUTOMATION_SESSIONS_KEY, hidden);
			}
		});
		return unique
			.filter((session, index) =>
				this.isSessionListed(session) !== wasListed[index]
				|| shown.has(session.sessionId) !== wasExplicitlyShown[index]
				|| hidden.has(session.sessionId) !== wasExplicitlyHidden[index])
			.map(session => ({ sessionId: session.sessionId, kind: SessionListModelChangeKind.AutomationListing }));
	}

	private fireChanges(changes: ISessionListModelChangeEvent['changes']): void {
		if (changes.length > 0) {
			this._onDidChange.fire({ changes });
		}
	}

	// -- Manual sort order --

	/** Fills missing sort overrides so created sessions start beside their creator; existing overrides remain authoritative. */
	private updateDefaultPlacement(sessionsToCheck: readonly ISession[]): void {
		const sessions = this.sessionsManagementService.getSessions();
		const changedSessionIds = new Set<string>();
		let sortChanged = this.expireUpdatedDefaultPlacements(sessionsToCheck, changedSessionIds);
		for (const mode of ['created', 'updated'] as const) {
			for (const session of sessionsToCheck) {
				if (this.ensureCreatorAdjacentSortOverride(session, mode, sessions, new Set(), changedSessionIds)) {
					sortChanged = true;
				}
			}
		}
		if (sortChanged) {
			this.saveSortOverrides();
			this.saveUpdatedDefaultPlacements();
		}
		if (changedSessionIds.size > 0) {
			this._onDidChange.fire({
				changes: [...changedSessionIds].map(sessionId => ({ sessionId, kind: SessionListModelChangeKind.Sort })),
			});
		}
	}

	private ensureCreatorAdjacentSortOverride(session: ISession, mode: SessionSortMode, sessions: readonly ISession[], visiting: Set<string>, changedSessionIds: Set<string>): boolean {
		if (this._sortOverrides[mode].has(session.sessionId) || (mode === 'updated' && this._updatedDefaultPlacements.has(session.sessionId))) {
			return false;
		}
		const creatorResource = session.createdBySession?.get()?.session;
		if (!creatorResource) {
			return false;
		}
		const creator = this.sessionsManagementService.getSession(creatorResource);
		if (!creator || visiting.has(session.sessionId)) {
			return false;
		}
		visiting.add(session.sessionId);
		this.ensureCreatorAdjacentSortOverride(creator, mode, sessions, visiting, changedSessionIds);
		visiting.delete(session.sessionId);
		if (creator.createdBySession?.get() && !this._sortOverrides[mode].has(creator.sessionId)) {
			return false;
		}

		const creatorKey = this.getSortKey(creator, mode);
		const sorted = sessions
			.filter(candidate => candidate.sessionId !== session.sessionId)
			.sort((a, b) => this.getSortKey(b, mode) - this.getSortKey(a, mode));
		const creatorIndex = sorted.findIndex(candidate => candidate.sessionId === creator.sessionId);
		if (creatorIndex < 0) {
			return false;
		}
		const below = sorted[creatorIndex + 1];
		const belowKey = below ? this.getSortKey(below, mode) : undefined;
		const createdSessionKey = belowKey !== undefined && creatorKey > belowKey
			? (creatorKey + belowKey) / 2
			: creatorKey - 60_000;
		this._sortOverrides[mode].set(session.sessionId, createdSessionKey);
		if (mode === 'updated') {
			this._updatedDefaultPlacements.set(session.sessionId, this.getNaturalSortKey(session, mode));
		}
		changedSessionIds.add(session.sessionId);
		return true;
	}

	private expireUpdatedDefaultPlacements(sessionsToCheck: readonly ISession[], changedSessionIds: Set<string>): boolean {
		let changed = false;
		for (const session of sessionsToCheck) {
			const naturalKeyAtPlacement = this._updatedDefaultPlacements.get(session.sessionId);
			if (naturalKeyAtPlacement === undefined || naturalKeyAtPlacement === null || naturalKeyAtPlacement === this.getNaturalSortKey(session, 'updated')) {
				continue;
			}
			this._sortOverrides.updated.delete(session.sessionId);
			this._updatedDefaultPlacements.set(session.sessionId, null);
			changedSessionIds.add(session.sessionId);
			changed = true;
		}
		return changed;
	}

	getNaturalSortKey(session: SessionSortEntry, mode: SessionSortMode): number {
		return mode === 'updated' ? session.updatedAt.get().getTime() : session.createdAt.getTime();
	}

	getSortKey(session: SessionSortEntry, mode: SessionSortMode): number {
		const override = this._sortOverrides[mode].get(session.sessionId);
		return override ?? this.getNaturalSortKey(session, mode);
	}

	hasSortOverride(sessionId: string, mode: SessionSortMode): boolean {
		return this._sortOverrides[mode].has(sessionId);
	}

	applySortChanges(mode: SessionSortMode, set: ReadonlyMap<string, number>, clear: Iterable<string>): void {
		const map = this._sortOverrides[mode];
		const changes: { sessionId: string; kind: SessionListModelChangeKind }[] = [];
		let updatedDefaultPlacementChanged = false;
		for (const sessionId of clear) {
			if (mode === 'updated' && this._updatedDefaultPlacements.delete(sessionId)) {
				updatedDefaultPlacementChanged = true;
			}
			const session = this.sessionsManagementService.getSessions().find(session => session.sessionId === sessionId);
			if (session?.createdBySession?.get()) {
				const naturalKey = this.getNaturalSortKey(session, mode);
				if (map.get(sessionId) !== naturalKey) {
					map.set(sessionId, naturalKey);
					changes.push({ sessionId, kind: SessionListModelChangeKind.Sort });
				}
			} else if (map.delete(sessionId)) {
				changes.push({ sessionId, kind: SessionListModelChangeKind.Sort });
			}
		}
		for (const [sessionId, value] of set) {
			if (mode === 'updated' && this._updatedDefaultPlacements.delete(sessionId)) {
				updatedDefaultPlacementChanged = true;
			}
			if (map.get(sessionId) !== value) {
				map.set(sessionId, value);
				changes.push({ sessionId, kind: SessionListModelChangeKind.Sort });
			}
		}
		if (changes.length > 0) {
			this.saveSortOverrides();
			this._onDidChange.fire({ changes });
		}
		if (updatedDefaultPlacementChanged) {
			this.saveUpdatedDefaultPlacements();
		}
	}

	// -- Status icon --

	getStatusIcon(status: SessionStatus, isRead: boolean, isArchived: boolean, completedStateIcon?: ThemeIcon): ThemeIcon {
		switch (status) {
			case SessionStatus.InProgress:
				return { ...Codicon.sessionInProgress, color: themeColorFromId('textLink.foreground') };
			case SessionStatus.NeedsInput:
				return { ...Codicon.reportQuestion, color: themeColorFromId(agentSessionNeedsInputForeground) };
			case SessionStatus.Error:
				return { ...Codicon.error, color: themeColorFromId('errorForeground') };
			default:
				if (isArchived) {
					return { ...Codicon.passFilled, color: themeColorFromId('agentSessionReadIndicator.foreground') };
				}
				if (!isRead) {
					return { ...Codicon.circleFilled, color: themeColorFromId('textLink.foreground') };
				}
				if (status === SessionStatus.Completed && completedStateIcon) {
					return completedStateIcon;
				}
				return { ...Codicon.circleSmallFilled, color: themeColorFromId('agentSessionReadIndicator.foreground') };
		}
	}

	// -- Cleanup --

	private deleteSession(session: ISession): void {
		this.setHighPriority([session], false);
		this._inboxUndoTokens.delete(session.sessionId);
		if (this._inboxState.get().has(session.sessionId)) {
			const state = new Map(this._inboxState.get());
			state.delete(session.sessionId);
			this.saveInboxState(state);
		}
		const changes: { sessionId: string; kind: SessionListModelChangeKind }[] = [];
		if (this._pinnedSessionIds.delete(session.sessionId)) {
			this.saveSet(PINNED_SESSIONS_KEY, this._pinnedSessionIds);
			changes.push({ sessionId: session.sessionId, kind: SessionListModelChangeKind.Pinned });
		}
		changes.push(...this.updateAutomationListing([session], (shown, hidden, sessionId) => {
			shown.delete(sessionId);
			hidden.delete(sessionId);
		}));
		changes.push(...this.updateCanvasListing(hidden => hidden.delete(session.sessionId)));
		let sortChanged = false;
		if (this._sortOverrides.created.delete(session.sessionId)) {
			sortChanged = true;
		}
		if (this._sortOverrides.updated.delete(session.sessionId)) {
			sortChanged = true;
		}
		if (this._updatedDefaultPlacements.delete(session.sessionId)) {
			this.saveUpdatedDefaultPlacements();
		}
		if (sortChanged) {
			this.saveSortOverrides();
			changes.push({ sessionId: session.sessionId, kind: SessionListModelChangeKind.Sort });
		}
		if (changes.length > 0) {
			this._onDidChange.fire({ changes });
		}
	}

	// -- Storage helpers --

	private loadSet(key: string): Set<string> {
		const raw = this.storageService.get(key, StorageScope.PROFILE);
		if (raw) {
			try {
				const arr = JSON.parse(raw);
				if (Array.isArray(arr)) {
					return new Set(arr);
				}
			} catch {
				// ignore corrupt data
			}
		}
		return new Set();
	}

	private saveSet(key: string, set: Set<string>): void {
		if (set.size === 0) {
			this.storageService.remove(key, StorageScope.PROFILE);
		} else {
			this.storageService.store(key, JSON.stringify([...set]), StorageScope.PROFILE, StorageTarget.USER);
		}
	}

	private loadHiddenCanvasSessions(): Map<string, CanvasSessionHiddenReason> {
		const hidden = new Map<string, CanvasSessionHiddenReason>();
		const raw = this.storageService.get(SessionsListModelService.HIDDEN_CANVAS_SESSIONS_KEY, StorageScope.PROFILE);
		if (raw) {
			try {
				const entries: unknown = JSON.parse(raw);
				if (Array.isArray(entries)) {
					for (const entry of entries) {
						// Skip malformed entries individually so one bad value cannot list every other hidden session.
						if (Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && (entry[1] === 'default' || entry[1] === 'explicit')) {
							hidden.set(entry[0], entry[1]);
						}
					}
				}
			} catch {
				// ignore corrupt data
			}
		}
		return hidden;
	}

	private saveHiddenCanvasSessions(hidden: ReadonlyMap<string, CanvasSessionHiddenReason>): void {
		if (hidden.size === 0) {
			this.storageService.remove(SessionsListModelService.HIDDEN_CANVAS_SESSIONS_KEY, StorageScope.PROFILE);
		} else {
			this.storageService.store(SessionsListModelService.HIDDEN_CANVAS_SESSIONS_KEY, JSON.stringify([...hidden]), StorageScope.PROFILE, StorageTarget.MACHINE);
		}
	}

	private loadSortOverrides(): Record<SessionSortMode, Map<string, number>> {
		const result: Record<SessionSortMode, Map<string, number>> = { created: new Map(), updated: new Map() };
		const raw = this.storageService.get(SessionsListModelService.SORT_OVERRIDES_KEY, StorageScope.PROFILE);
		if (raw) {
			try {
				const parsed = JSON.parse(raw) as Partial<Record<SessionSortMode, Record<string, number>>>;
				for (const mode of ['created', 'updated'] as const) {
					const entries = parsed[mode];
					if (entries) {
						for (const [sessionId, value] of Object.entries(entries)) {
							if (typeof value === 'number') {
								result[mode].set(sessionId, value);
							}
						}
					}
				}
			} catch {
				// ignore corrupt data
			}
		}
		return result;
	}

	private saveSortOverrides(): void {
		if (this._sortOverrides.created.size === 0 && this._sortOverrides.updated.size === 0) {
			this.storageService.remove(SessionsListModelService.SORT_OVERRIDES_KEY, StorageScope.PROFILE);
			return;
		}
		const serialized = {
			created: Object.fromEntries(this._sortOverrides.created),
			updated: Object.fromEntries(this._sortOverrides.updated),
		};
		this.storageService.store(SessionsListModelService.SORT_OVERRIDES_KEY, JSON.stringify(serialized), StorageScope.PROFILE, StorageTarget.USER);
	}

	private loadUpdatedDefaultPlacements(): Map<string, number | null> {
		const result = new Map<string, number | null>();
		const raw = this.storageService.get(SessionsListModelService.UPDATED_DEFAULT_PLACEMENTS_KEY, StorageScope.PROFILE);
		if (!raw) {
			return result;
		}
		try {
			const parsed = JSON.parse(raw) as Record<string, number | null>;
			for (const [sessionId, value] of Object.entries(parsed)) {
				if (typeof value === 'number' || value === null) {
					result.set(sessionId, value);
				}
			}
		} catch {
			// ignore corrupt data
		}
		return result;
	}

	private saveUpdatedDefaultPlacements(): void {
		if (this._updatedDefaultPlacements.size === 0) {
			this.storageService.remove(SessionsListModelService.UPDATED_DEFAULT_PLACEMENTS_KEY, StorageScope.PROFILE);
			return;
		}
		this.storageService.store(
			SessionsListModelService.UPDATED_DEFAULT_PLACEMENTS_KEY,
			JSON.stringify(Object.fromEntries(this._updatedDefaultPlacements)),
			StorageScope.PROFILE,
			StorageTarget.USER,
		);
	}
}

/** Parses one persisted Inbox triage value, or returns `undefined` when it is malformed. */
function parseStoredSessionInboxState(value: unknown): StoredSessionInboxState | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const candidate = value as { kind?: unknown; until?: unknown; activity?: unknown; notificationIds?: unknown };
	switch (candidate.kind) {
		case 'snoozed':
			return typeof candidate.until === 'number' && Number.isFinite(candidate.until) ? { kind: 'snoozed', until: candidate.until } : undefined;
		case 'hold':
		case 'resumed':
			return { kind: candidate.kind };
		case 'done':
		case 'untilActivity':
			return typeof candidate.activity === 'string' && (candidate.notificationIds === undefined || isStringArray(candidate.notificationIds))
				? { kind: candidate.kind, activity: candidate.activity, notificationIds: candidate.notificationIds }
				: undefined;
		default:
			return undefined;
	}
}

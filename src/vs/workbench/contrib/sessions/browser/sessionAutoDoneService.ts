/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun, IObservable, IReader, observableValue, transaction } from '../../../../base/common/observable.js';
import { isDefined } from '../../../../base/common/types.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { ISession } from '../../../services/sessions/common/session.js';
import { evaluateSessionDone, ISessionDoneVerdict, SESSION_DONE_WHEN_VALUES, SessionDoneReason, SessionDoneWhen } from '../common/sessionAutoDone.js';
import { ISessionsManagementService } from '../common/sessionsManagement.js';
import { ISessionGroupsService } from './sessionGroupsService.js';
import { ISessionsListModelService } from './sessionsListModelService.js';
import { ISessionsNavigationService } from './sessionsNavigationService.js';
import { SESSIONS_PROTOTYPE_AUTO_DONE_IDLE_DAYS_SETTING, SESSIONS_PROTOTYPE_AUTO_DONE_MOCK_ONLY_SETTING, SESSIONS_PROTOTYPE_AUTO_DONE_SETTING } from './sessionsPrototypes.js';
import { ISessionTagsService } from './sessionTagsService.js';

/** What a session's agent or the user declared about when it is done. */
export interface ISessionDoneWhenEntry {
	readonly when: SessionDoneWhen;
	readonly source: 'agent' | 'user';
}

/** A session Auto Done moved to Done, with what restoring it needs. */
export interface ISessionAutoDoneEntry {
	readonly sessionId: string;
	readonly title: string;
	readonly reason: SessionDoneReason;
	readonly wasPinned: boolean;
	readonly priority: number | undefined;
	readonly groupId: string | undefined;
}

/** The sessions of the runs since the user last dismissed the receipt. */
export interface ISessionAutoDoneReceipt {
	readonly at: number;
	readonly entries: readonly ISessionAutoDoneEntry[];
}

/** What started a run: the window opening, the user returning after a while away, or a command. */
export type SessionAutoDoneTrigger = 'startup' | 'return' | 'command';

export const ISessionAutoDoneService = createDecorator<ISessionAutoDoneService>('sessionAutoDoneService');

/**
 * Prototype: moves finished sessions to Done on their own, by default rules or by what their agent declared,
 * and keeps a receipt to review and undo it.
 */
export interface ISessionAutoDoneService {
	readonly _serviceBrand: undefined;
	readonly enabled: IObservable<boolean>;
	readonly receipt: IObservable<ISessionAutoDoneReceipt | undefined>;
	getDoneWhen(sessionId: string, reader?: IReader): ISessionDoneWhenEntry | undefined;
	/** Declares when sessions are done; an agent never overrides what the user declared, and the result lists the sessions it kept. */
	setDoneWhen(sessionIds: readonly string[], when: SessionDoneWhen | undefined, source: 'agent' | 'user'): { readonly kept: readonly string[] };
	/** Whether a live session is done and why, or undefined when Auto Done does not consider it. */
	evaluate(session: ISession, reader: IReader | undefined): ISessionDoneVerdict | undefined;
	/** Why this window moved a session that is still in Done. */
	getMovedReason(sessionId: string, reader?: IReader): SessionDoneReason | undefined;
	/** The sessions this window moved that are still in Done, most recent first. */
	getMovedEntries(): readonly ISessionAutoDoneEntry[];
	/** Moves the sessions that are done to Done, and returns how many it moved. */
	run(trigger: SessionAutoDoneTrigger): Promise<number>;
	/** Brings sessions back from Done, into their custom groups; they stay until they change again. */
	restore(sessionIds: readonly string[]): Promise<void>;
	/** Whether the user brought the session back from Done and it has not changed since. */
	isRestored(session: ISession, reader?: IReader): boolean;
	dismissReceipt(): void;
	/** Declarations of agents for sessions that have none yet, such as from mock data. */
	seed(doneWhen: ReadonlyMap<string, SessionDoneWhen>): void;
}

/** The session type of the development mock provider; by default only its sessions move, so trying the prototype never archives real work. */
const MOCK_SESSION_TYPE = 'mock';
/** How long the window must lose focus before returning to it runs Auto Done (guess). */
const AWAY_MS = 30 * 60 * 1000;
/** Lets providers list their sessions before the run at startup: it waits until none were added for this long. */
const STARTUP_DELAY_MS = 1500;
/** How long after the window opens sessions that providers add still delay the run at startup (guess). */
const STARTUP_WINDOW_MS = 15_000;
const MAX_RESTORED_ENTRIES = 500;

class SessionAutoDoneService extends Disposable implements ISessionAutoDoneService {
	declare readonly _serviceBrand: undefined;

	private static readonly DONE_WHEN_KEY = 'sessions.prototype.autoDone.doneWhen';
	private static readonly RESTORED_KEY = 'sessions.prototype.autoDone.restored';

	readonly enabled: IObservable<boolean>;
	private readonly _idleDays: IObservable<number>;
	private readonly _mockOnly: IObservable<boolean>;
	private readonly _doneWhen = observableValue<ReadonlyMap<string, ISessionDoneWhenEntry>>(this, new Map());
	/** When the user restored each session; it stays until it changes after that. */
	private readonly _restored = observableValue<ReadonlyMap<string, number>>(this, new Map());
	/** The sessions this window moved, kept in memory: providers own whether a session is archived. */
	private readonly _moved = observableValue<ReadonlyMap<string, ISessionAutoDoneEntry>>(this, new Map());
	private readonly _receipt = observableValue<ISessionAutoDoneReceipt | undefined>(this, undefined);
	readonly receipt: IObservable<ISessionAutoDoneReceipt | undefined> = this._receipt;
	private _running = false;
	private _ranOnce = false;
	private _blurredAt: number | undefined;

	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IStorageService private readonly _storageService: IStorageService,
		@ISessionsManagementService private readonly _managementService: ISessionsManagementService,
		@ISessionsListModelService private readonly _listModelService: ISessionsListModelService,
		@ISessionTagsService private readonly _tagsService: ISessionTagsService,
		@ISessionGroupsService private readonly _groupsService: ISessionGroupsService,
		@ISessionsNavigationService private readonly _navigationService: ISessionsNavigationService,
		@IHostService hostService: IHostService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this.enabled = observableConfigValue(SESSIONS_PROTOTYPE_AUTO_DONE_SETTING, false, configurationService);
		this._idleDays = observableConfigValue(SESSIONS_PROTOTYPE_AUTO_DONE_IDLE_DAYS_SETTING, 3, configurationService);
		this._mockOnly = observableConfigValue(SESSIONS_PROTOTYPE_AUTO_DONE_MOCK_ONLY_SETTING, true, configurationService);
		this._doneWhen.set(this._readDoneWhen(), undefined);
		this._restored.set(this._readRestored(), undefined);

		// The first run happens when the window opens, or when the prototype is turned on, once providers listed their sessions.
		const firstRun = this._register(new RunOnceScheduler(() => { void this.run('startup'); }, STARTUP_DELAY_MS));
		let firstRunWindowEnd = 0;
		this._register(autorun(reader => {
			if (this.enabled.read(reader) && !this._ranOnce) {
				this._ranOnce = true;
				firstRunWindowEnd = Date.now() + STARTUP_WINDOW_MS;
				firstRun.schedule();
			}
		}));

		this._register(this._managementService.onDidChangeSessions(e => {
			if (e.added.length && Date.now() < firstRunWindowEnd) {
				firstRun.schedule();
			}
			// A moved session the user brings back, from the receipt or the Done section, stays until it changes.
			const restored = e.changed.filter(session => this._moved.get().has(session.sessionId) && !session.isArchived.get());
			if (restored.length) {
				this._markRestored(restored.map(session => session.sessionId));
			}
		}));
		this._register(hostService.onDidChangeFocus(focused => {
			if (!focused) {
				this._blurredAt = Date.now();
				return;
			}
			if (this._blurredAt !== undefined && Date.now() - this._blurredAt >= AWAY_MS) {
				void this.run('return');
			}
			this._blurredAt = undefined;
		}));
	}

	getDoneWhen(sessionId: string, reader?: IReader): ISessionDoneWhenEntry | undefined {
		return (reader ? this._doneWhen.read(reader) : this._doneWhen.get()).get(sessionId);
	}

	setDoneWhen(sessionIds: readonly string[], when: SessionDoneWhen | undefined, source: 'agent' | 'user'): { readonly kept: readonly string[] } {
		const entries = new Map(this._doneWhen.get());
		const kept: string[] = [];
		for (const sessionId of sessionIds) {
			if (source === 'agent' && entries.get(sessionId)?.source === 'user') {
				kept.push(sessionId);
			} else if (when === undefined) {
				entries.delete(sessionId);
			} else {
				entries.set(sessionId, { when, source });
			}
		}
		this._writeDoneWhen(entries);
		return { kept };
	}

	seed(doneWhen: ReadonlyMap<string, SessionDoneWhen>): void {
		const entries = new Map(this._doneWhen.get());
		for (const [sessionId, when] of doneWhen) {
			if (!entries.has(sessionId)) {
				entries.set(sessionId, { when, source: 'agent' });
			}
		}
		this._writeDoneWhen(entries);
	}

	evaluate(session: ISession, reader: IReader | undefined): ISessionDoneVerdict | undefined {
		if (!this.enabled.read(reader) || session.isArchived.read(reader) || (this._mockOnly.read(reader) && session.sessionType !== MOCK_SESSION_TYPE)) {
			return undefined;
		}
		const priority = this._tagsService.getEntry(session.sessionId, reader)?.priority;
		const pinned = this._listModelService.isSessionPinned(session);
		return evaluateSessionDone(session, {
			now: Date.now(),
			idleDays: Math.max(1, this._idleDays.read(reader)),
			declared: this.getDoneWhen(session.sessionId, reader)?.when,
			kept: pinned ? 'pinned' : priority !== undefined && priority <= 1 ? 'priority' : undefined,
			restoredAt: (reader ? this._restored.read(reader) : this._restored.get()).get(session.sessionId),
		}, reader);
	}

	getMovedReason(sessionId: string, reader?: IReader): SessionDoneReason | undefined {
		return (reader ? this._moved.read(reader) : this._moved.get()).get(sessionId)?.reason;
	}

	getMovedEntries(): readonly ISessionAutoDoneEntry[] {
		return [...this._moved.get().values()].reverse();
	}

	async run(trigger: SessionAutoDoneTrigger): Promise<number> {
		if (!this.enabled.get() || this._running) {
			return 0;
		}
		this._running = true;
		try {
			// Nothing moves under the user's eyes: a session open in a pane waits for the next run.
			const open = new Set(this._navigationService.slotPanes.get().map(pane => pane.session.get()?.sessionId).filter(isDefined));
			const candidates: { readonly session: ISession; readonly entry: ISessionAutoDoneEntry }[] = [];
			for (const session of this._managementService.getSessions()) {
				const reason = open.has(session.sessionId) ? undefined : this.evaluate(session, undefined)?.reason;
				if (reason !== undefined) {
					candidates.push({
						session,
						entry: {
							sessionId: session.sessionId,
							title: session.title.get(),
							reason,
							wasPinned: this._listModelService.isSessionPinned(session),
							priority: this._tagsService.getEntry(session.sessionId)?.priority,
							groupId: this._groupsService.getGroupOfSession(session.sessionId),
						},
					});
				}
			}
			if (!candidates.length) {
				return 0;
			}
			const results = await this._managementService.archiveSessions(candidates.map(candidate => candidate.session));
			const moved: ISessionAutoDoneEntry[] = [];
			for (const [index, result] of results.entries()) {
				if (result.status === 'fulfilled') {
					moved.push(candidates[index].entry);
				} else {
					this._logService.warn(`[SessionAutoDone] Could not move ${candidates[index].entry.sessionId} to Done`, result.reason);
				}
			}
			if (moved.length) {
				transaction(tx => {
					this._moved.set(new Map([...this._moved.get(), ...moved.map((entry): [string, ISessionAutoDoneEntry] => [entry.sessionId, entry])]), tx);
					// Runs add to a receipt that still shows, so its Undo covers all of them.
					this._receipt.set({ at: Date.now(), entries: [...(this._receipt.get()?.entries ?? []), ...moved] }, tx);
				});
				this._logService.info(`[SessionAutoDone] Moved ${moved.length} sessions to Done (${trigger})`);
			}
			return moved.length;
		} finally {
			this._running = false;
		}
	}

	async restore(sessionIds: readonly string[]): Promise<void> {
		const ids = new Set(sessionIds);
		const moved = this._moved.get();
		// Recorded first, so the list already keeps the sessions in view when they come back.
		this._markRestored(sessionIds);
		for (const session of this._managementService.getSessions().filter(candidate => ids.has(candidate.sessionId))) {
			const groupId = moved.get(session.sessionId)?.groupId;
			if (session.isArchived.get()) {
				await this._managementService.unarchiveSession(session);
			}
			if (groupId && this._groupsService.getGroup(groupId) && !this._groupsService.getGroupOfSession(session.sessionId)) {
				this._groupsService.addToGroup(session.sessionId, groupId);
			}
		}
	}

	isRestored(session: ISession, reader?: IReader): boolean {
		const restoredAt = (reader ? this._restored.read(reader) : this._restored.get()).get(session.sessionId);
		return restoredAt !== undefined && (reader ? session.updatedAt.read(reader) : session.updatedAt.get()).getTime() <= restoredAt;
	}

	dismissReceipt(): void {
		this._receipt.set(undefined, undefined);
	}

	private _markRestored(sessionIds: readonly string[]): void {
		const now = Date.now();
		const restored = new Map(this._restored.get());
		const moved = new Map(this._moved.get());
		for (const sessionId of sessionIds) {
			restored.delete(sessionId);
			restored.set(sessionId, now);
			moved.delete(sessionId);
		}
		const receipt = this._receipt.get();
		const entries = receipt?.entries.filter(entry => moved.has(entry.sessionId));
		transaction(tx => {
			this._moved.set(moved, tx);
			this._receipt.set(receipt && entries?.length ? { ...receipt, entries } : undefined, tx);
			this._restored.set(restored, tx);
		});
		this._storageService.store(SessionAutoDoneService.RESTORED_KEY, JSON.stringify([...restored].slice(-MAX_RESTORED_ENTRIES)), StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	private _readDoneWhen(): Map<string, ISessionDoneWhenEntry> {
		const result = new Map<string, ISessionDoneWhenEntry>();
		for (const item of this._readArray(SessionAutoDoneService.DONE_WHEN_KEY)) {
			if (Array.isArray(item) && typeof item[0] === 'string' && SESSION_DONE_WHEN_VALUES.includes(item[1]?.when) && (item[1].source === 'agent' || item[1].source === 'user')) {
				result.set(item[0], { when: item[1].when, source: item[1].source });
			}
		}
		return result;
	}

	private _readRestored(): Map<string, number> {
		const result = new Map<string, number>();
		for (const item of this._readArray(SessionAutoDoneService.RESTORED_KEY)) {
			if (Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'number') {
				result.set(item[0], item[1]);
			}
		}
		return result;
	}

	private _readArray(key: string): unknown[] {
		try {
			const parsed = JSON.parse(this._storageService.get(key, StorageScope.PROFILE) ?? '[]');
			return Array.isArray(parsed) ? parsed : [];
		} catch {
			return [];
		}
	}

	private _writeDoneWhen(entries: Map<string, ISessionDoneWhenEntry>): void {
		this._doneWhen.set(entries, undefined);
		this._storageService.store(SessionAutoDoneService.DONE_WHEN_KEY, JSON.stringify([...entries]), StorageScope.PROFILE, StorageTarget.MACHINE);
	}
}

registerSingleton(ISessionAutoDoneService, SessionAutoDoneService, InstantiationType.Delayed);

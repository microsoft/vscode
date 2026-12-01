/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { derived, IObservable, IReader, ISettableObservable, observableValue } from '../../../../base/common/observable.js';
import { hash } from '../../../../base/common/hash.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';

/** The tags and priority of a session. */
export interface ISessionTagsEntry {
	/** Normalized tags, see {@link normalizeSessionTag}. */
	readonly tags: readonly string[];
	/** 0 for P0 (most urgent) to 3 for P3. */
	readonly priority?: number;
}

export const ISessionTagsService = createDecorator<ISessionTagsService>('sessionTagsService');

/**
 * List-owned tags and priority of sessions, like pins: local presentation state keyed by session id that is not
 * synchronized back to the session's provider. The user sets it from the Sessions list, and agents through the list's
 * client tools.
 */
export interface ISessionTagsService {
	readonly _serviceBrand: undefined;
	/** The entry of every session that has a tag or a priority, by session id. */
	readonly entries: IObservable<ReadonlyMap<string, ISessionTagsEntry>>;
	/** Every tag in use, most used first. */
	readonly knownTags: IObservable<readonly string[]>;
	getEntry(sessionId: string, reader?: IReader): ISessionTagsEntry | undefined;
	addTags(sessionIds: readonly string[], tags: readonly string[]): void;
	removeTags(sessionIds: readonly string[], tags: readonly string[]): void;
	setTags(sessionIds: readonly string[], tags: readonly string[]): void;
	setPriority(sessionIds: readonly string[], priority: number | undefined): void;
	/** Sets the entries of sessions that have none yet, such as from a development catalog. */
	seed(entries: ReadonlyMap<string, ISessionTagsEntry>): void;
}

/** A tag as stored: lowercase, without a leading `#`, with dashes for spaces. */
export function normalizeSessionTag(tag: string): string {
	return tag.trim().replace(/^#+/, '').toLowerCase().replace(/\s+/g, '-').replace(/[,:"]/g, '');
}

const TAG_COLORS = ['charts.blue', 'charts.purple', 'charts.green', 'charts.orange', 'charts.yellow', 'charts.red', 'terminal.ansiCyan', 'terminal.ansiMagenta'] as const;

/** A theme color id for a tag, stable for its name. */
export function getSessionTagColor(tag: string): string {
	return TAG_COLORS[Math.abs(hash(tag)) % TAG_COLORS.length];
}

/** Theme color ids of priorities P0 to P3. */
export const SESSION_PRIORITY_COLORS = ['charts.red', 'charts.orange', 'charts.yellow', 'descriptionForeground'] as const;

export class SessionTagsService extends Disposable implements ISessionTagsService {

	declare readonly _serviceBrand: undefined;

	private static readonly STORAGE_KEY = 'sessions.prototype.sessionTags';

	private readonly _entries: ISettableObservable<ReadonlyMap<string, ISessionTagsEntry>>;
	readonly entries: IObservable<ReadonlyMap<string, ISessionTagsEntry>>;
	readonly knownTags: IObservable<readonly string[]>;

	constructor(
		@IStorageService private readonly _storageService: IStorageService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._entries = observableValue<ReadonlyMap<string, ISessionTagsEntry>>(this, this._read());
		this.entries = this._entries;
		this.knownTags = derived(this, reader => {
			const counts = new Map<string, number>();
			for (const entry of this._entries.read(reader).values()) {
				for (const tag of entry.tags) {
					counts.set(tag, (counts.get(tag) ?? 0) + 1);
				}
			}
			return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag]) => tag);
		});
		this._register(this._storageService.onDidChangeValue(StorageScope.PROFILE, SessionTagsService.STORAGE_KEY, this._store)(e => {
			if (e.external) {
				this._entries.set(this._read(), undefined);
			}
		}));
	}

	private _read(): ReadonlyMap<string, ISessionTagsEntry> {
		const raw = this._storageService.get(SessionTagsService.STORAGE_KEY, StorageScope.PROFILE);
		if (!raw) {
			return new Map();
		}
		try {
			const parsed: unknown = JSON.parse(raw);
			if (!Array.isArray(parsed)) {
				throw new Error('Invalid session tags.');
			}
			const result = new Map<string, ISessionTagsEntry>();
			for (const item of parsed) {
				if (Array.isArray(item) && typeof item[0] === 'string' && item[1] && Array.isArray(item[1].tags)) {
					const priority = typeof item[1].priority === 'number' && item[1].priority >= 0 && item[1].priority <= 3 ? item[1].priority : undefined;
					result.set(item[0], { tags: item[1].tags.filter((tag: unknown) => typeof tag === 'string'), ...(priority !== undefined ? { priority } : {}) });
				}
			}
			return result;
		} catch (error) {
			this._logService.warn('Unable to restore session tags.', error);
			return new Map();
		}
	}

	private _write(entries: ReadonlyMap<string, ISessionTagsEntry>): void {
		this._entries.set(entries, undefined);
		if (entries.size === 0) {
			this._storageService.remove(SessionTagsService.STORAGE_KEY, StorageScope.PROFILE);
		} else {
			this._storageService.store(SessionTagsService.STORAGE_KEY, JSON.stringify([...entries]), StorageScope.PROFILE, StorageTarget.USER);
		}
	}

	getEntry(sessionId: string, reader?: IReader): ISessionTagsEntry | undefined {
		return (reader ? this._entries.read(reader) : this._entries.get()).get(sessionId);
	}

	private _update(sessionIds: readonly string[], update: (entry: ISessionTagsEntry) => ISessionTagsEntry): void {
		const entries = new Map(this._entries.get());
		for (const sessionId of sessionIds) {
			const next = update(entries.get(sessionId) ?? { tags: [] });
			if (next.tags.length === 0 && next.priority === undefined) {
				entries.delete(sessionId);
			} else {
				entries.set(sessionId, next);
			}
		}
		this._write(entries);
	}

	addTags(sessionIds: readonly string[], tags: readonly string[]): void {
		const normalized = tags.map(normalizeSessionTag).filter(tag => tag.length > 0);
		this._update(sessionIds, entry => ({ ...entry, tags: [...new Set([...entry.tags, ...normalized])] }));
	}

	removeTags(sessionIds: readonly string[], tags: readonly string[]): void {
		const normalized = new Set(tags.map(normalizeSessionTag));
		this._update(sessionIds, entry => ({ ...entry, tags: entry.tags.filter(tag => !normalized.has(tag)) }));
	}

	setTags(sessionIds: readonly string[], tags: readonly string[]): void {
		const normalized = [...new Set(tags.map(normalizeSessionTag).filter(tag => tag.length > 0))];
		this._update(sessionIds, entry => ({ ...entry, tags: normalized }));
	}

	setPriority(sessionIds: readonly string[], priority: number | undefined): void {
		this._update(sessionIds, entry => {
			const { priority: _previous, ...rest } = entry;
			return priority === undefined ? rest : { ...rest, priority };
		});
	}

	seed(seeds: ReadonlyMap<string, ISessionTagsEntry>): void {
		const entries = new Map(this._entries.get());
		let changed = false;
		for (const [sessionId, entry] of seeds) {
			if (!entries.has(sessionId) && (entry.tags.length || entry.priority !== undefined)) {
				entries.set(sessionId, { tags: entry.tags.map(normalizeSessionTag), ...(entry.priority !== undefined ? { priority: entry.priority } : {}) });
				changed = true;
			}
		}
		if (changed) {
			this._write(entries);
		}
	}
}

registerSingleton(ISessionTagsService, SessionTagsService, InstantiationType.Delayed);

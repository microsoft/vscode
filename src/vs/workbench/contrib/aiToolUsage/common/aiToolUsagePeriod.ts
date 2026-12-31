/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler, Sequencer } from '../../../../base/common/async.js';
import { hash } from '../../../../base/common/hash.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { AiTool, AiToolEvidenceTable, AiToolSessionTable, AiToolSignal, allAiTools, IAiToolEvidence, IAiToolSnapshot, IAiToolUsageObservations, IAuthoredCharacters, isAccumulatedAiToolSignal } from './aiToolUsage.js';

const PERIOD_STORAGE_KEY = 'aiToolUsage.period';
const PERIOD_VERSION = 1;
const FLUSH_DELAY = 30 * 1000;
const MAX_SWAP_ATTEMPTS = 5;
const DAY = 24 * 60 * 60 * 1000;
/** Windows that watch the same files see the last change of a burst within this time of each other. */
const SAME_BURST_MAX_TIME_DIFFERENCE = 10 * 1000;
/** Counted bursts are remembered this long, for windows that decide the same burst later. */
const COUNTED_BURST_RETENTION = 2 * DAY;
const MAX_COUNTED_BURSTS = 200;
/** Viewing the same diff again counts once this long has passed since it was counted. */
const COUNTED_DIFF_RETENTION = DAY;
const MAX_COUNTED_DIFFS = 500;
const MAX_BURST_FILE_KEYS = 20;

/**
 * A report covers a full day of observations. Because reporting starts a new
 * period, this also limits reports to one a day.
 */
export function isAiToolUsageReportDue(now: number, periodStart: number): boolean {
	return now - periodStart >= DAY;
}

/** A burst of external changes that one window observed. */
interface IExternalChangeBurst {
	readonly tools: readonly AiTool[];
	/** Hashes of some of the changed files, to recognize the same burst observed by another window. */
	readonly fileKeys: readonly number[];
	/** When the last change of the burst happened. */
	readonly time: number;
}

interface ICountedExternalChangeBurst {
	/** The window that counted the burst. */
	readonly window: string;
	readonly fileKeys: readonly number[];
	readonly time: number;
}

/** A diff, identified by a hash of the resources it compares, and when it was viewed or counted. */
interface IDiffView {
	readonly key: number;
	readonly time: number;
}

interface IStoredAiToolUsagePeriod extends Omit<IAiToolUsageObservations, 'end'> {
	readonly version: typeof PERIOD_VERSION;
	/** Set while usage telemetry is off. A paused period stays empty and is never reported. */
	readonly paused?: boolean;
	/** When usage telemetry was last turned on, if it was seen off before. */
	readonly reportableSince?: number;
	readonly countedBursts: readonly ICountedExternalChangeBurst[];
	readonly countedDiffs: readonly IDiffView[];
}

/**
 * Observations of this window that are not yet merged into the shared period.
 */
interface IAiToolUsageDelta {
	readonly evidence: readonly IAiToolEvidence[];
	readonly sessions: AiToolSessionTable | undefined;
	readonly authoredCharacters: IAuthoredCharacters;
	readonly bursts: readonly IExternalChangeBurst[];
	readonly diffs: readonly IDiffView[];
}

const emptyCharacters: IAuthoredCharacters = { user: 0, ai: 0, external: 0 };

/**
 * A period without observations. It keeps what later periods still need from
 * `previous`: when usage telemetry was turned on, and the recently counted bursts and diffs.
 */
function emptyPeriod(start: number, previous?: IStoredAiToolUsagePeriod): IStoredAiToolUsagePeriod {
	return {
		version: PERIOD_VERSION,
		start,
		reportableSince: previous?.reportableSince,
		countedBursts: previous?.countedBursts ?? [],
		countedDiffs: previous?.countedDiffs ?? [],
		evidence: {},
		sessions: {},
		authoredCharacters: emptyCharacters,
		externalChangeBursts: 0,
		diffViews: 0,
	};
}

function isCount(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isCountedBurst(value: unknown): value is ICountedExternalChangeBurst {
	const burst = value as Partial<ICountedExternalChangeBurst> | null;
	return !!burst && typeof burst.window === 'string' && isCount(burst.time) && Array.isArray(burst.fileKeys) && burst.fileKeys.every(key => typeof key === 'number');
}

function isDiffView(value: unknown): value is IDiffView {
	const diff = value as Partial<IDiffView> | null;
	return !!diff && typeof diff.key === 'number' && isCount(diff.time);
}

function isSameBurst(counted: ICountedExternalChangeBurst, burst: IExternalChangeBurst): boolean {
	return Math.abs(counted.time - burst.time) <= SAME_BURST_MAX_TIME_DIFFERENCE && counted.fileKeys.some(key => burst.fileKeys.includes(key));
}

/**
 * Adds a window's observations to the period. Occurrence counts add up; for
 * states such as "this config file exists", the strongest observation wins. A
 * burst that another window already counted is not counted again, and neither
 * is a diff that any window counted in the last day.
 */
function mergeAiToolUsageDelta(period: IStoredAiToolUsagePeriod, delta: IAiToolUsageDelta, window: string, now: number): IStoredAiToolUsagePeriod {
	const evidence: { [T in AiTool]?: { [S in AiToolSignal]?: number } } = {};
	for (const tool of allAiTools) {
		const signals = period.evidence[tool];
		if (signals) {
			evidence[tool] = { ...signals };
		}
	}
	const addEvidence = ({ tool, signal, strength }: IAiToolEvidence) => {
		if (!(strength >= 1)) {
			return;
		}
		const signals = evidence[tool] ??= {};
		const current = signals[signal] ?? 0;
		signals[signal] = isAccumulatedAiToolSignal(signal) ? current + strength : Math.max(current, strength);
	};
	for (const item of delta.evidence) {
		addEvidence(item);
	}
	const countedBursts = period.countedBursts.filter(counted => now - counted.time <= COUNTED_BURST_RETENTION);
	let externalChangeBursts = period.externalChangeBursts;
	for (const burst of delta.bursts) {
		if (countedBursts.some(counted => counted.window !== window && isSameBurst(counted, burst))) {
			continue;
		}
		externalChangeBursts++;
		for (const tool of burst.tools) {
			addEvidence({ tool, signal: AiToolSignal.ExternalChanges, strength: 1 });
		}
		countedBursts.push({ window, fileKeys: burst.fileKeys, time: burst.time });
	}
	const countedDiffs = period.countedDiffs.filter(counted => now - counted.time < COUNTED_DIFF_RETENTION);
	let diffViews = period.diffViews;
	for (const diff of delta.diffs) {
		if (!countedDiffs.some(counted => counted.key === diff.key)) {
			diffViews++;
			countedDiffs.push(diff);
		}
	}
	return {
		version: PERIOD_VERSION,
		start: period.start,
		reportableSince: period.reportableSince,
		countedBursts: countedBursts.slice(-MAX_COUNTED_BURSTS),
		countedDiffs: countedDiffs.slice(-MAX_COUNTED_DIFFS),
		evidence,
		sessions: delta.sessions ?? period.sessions,
		authoredCharacters: {
			user: period.authoredCharacters.user + delta.authoredCharacters.user,
			ai: period.authoredCharacters.ai + delta.authoredCharacters.ai,
			external: period.authoredCharacters.external + delta.authoredCharacters.external,
		},
		externalChangeBursts,
		diffViews,
	};
}

function parsePeriod(raw: string | undefined): IStoredAiToolUsagePeriod | undefined {
	if (!raw) {
		return undefined;
	}
	try {
		const value = JSON.parse(raw) as Partial<IStoredAiToolUsagePeriod> | null;
		if (!value || value.version !== PERIOD_VERSION || !isCount(value.start)) {
			return undefined;
		}
		const evidence: { [T in AiTool]?: { [S in AiToolSignal]?: number } } = {};
		for (const tool of allAiTools) {
			const signals = value.evidence?.[tool];
			if (signals && typeof signals === 'object') {
				evidence[tool] = Object.fromEntries(Object.entries(signals).filter(([, strength]) => isCount(strength)));
			}
		}
		const characters = value.authoredCharacters;
		return {
			version: PERIOD_VERSION,
			start: value.start,
			paused: value.paused === true || undefined,
			reportableSince: isCount(value.reportableSince) ? value.reportableSince : undefined,
			countedBursts: Array.isArray(value.countedBursts) ? value.countedBursts.filter(isCountedBurst) : [],
			countedDiffs: Array.isArray(value.countedDiffs) ? value.countedDiffs.filter(isDiffView) : [],
			evidence: evidence as AiToolEvidenceTable,
			sessions: value.sessions && typeof value.sessions === 'object' ? value.sessions : {},
			authoredCharacters: {
				user: isCount(characters?.user) ? characters.user : 0,
				ai: isCount(characters?.ai) ? characters.ai : 0,
				external: isCount(characters?.external) ? characters.external : 0,
			},
			externalChangeBursts: isCount(value.externalChangeBursts) ? value.externalChangeBursts : 0,
			diffViews: isCount(value.diffViews) ? value.diffViews : 0,
		};
	} catch {
		return undefined;
	}
}

/**
 * The observations of the current reporting period, shared by all windows on
 * this machine. Each window buffers its own observations and merges them into
 * shared storage periodically and on shutdown. Merging and ending the period
 * use atomic compare-and-swap, so concurrent windows neither lose nor double
 * count observations, and only one window can end a period. Windows record
 * only while usage telemetry is on, see {@link setRecording}.
 */
export class AiToolUsagePeriod extends Disposable {

	private readonly _window = generateUuid();
	private _recording = false;
	private _evidence: IAiToolEvidence[] = [];
	private _sessions: AiToolSessionTable | undefined;
	private _characters: IAuthoredCharacters = emptyCharacters;
	private _bursts: IExternalChangeBurst[] = [];
	private _diffs: IDiffView[] = [];
	/** Diffs this window recorded in the last day, to skip viewing them again without writing to storage. */
	private readonly _recentDiffs = new Map<number, number>();

	private readonly _flushScheduler = this._register(new RunOnceScheduler(() => void this.flush(), FLUSH_DELAY));
	private readonly _sequencer = new Sequencer();

	constructor(
		private readonly _now: () => number,
		@IStorageService private readonly _storageService: IStorageService,
	) {
		super();
	}

	/**
	 * Starts or stops recording, following whether usage telemetry is on.
	 * Stopping drops this window's buffered observations and empties and pauses
	 * the shared period, so nothing observed before or while usage telemetry was
	 * off is reported. Recording again starts a new period, and lookbacks start
	 * no earlier than that.
	 */
	setRecording(recording: boolean): Promise<void> {
		this._recording = recording;
		if (!recording) {
			this._flushScheduler.cancel();
			this._takeDelta();
			this._recentDiffs.clear();
		}
		return this._sequencer.queue(async () => {
			await this._replaceShared((period, now) => {
				if (recording) {
					return period.paused ? { ...emptyPeriod(now), reportableSince: now } : undefined;
				}
				return period.paused ? undefined : { ...emptyPeriod(now), paused: true };
			});
		});
	}

	addEvidence(evidence: readonly IAiToolEvidence[]): void {
		if (this._recording && evidence.length) {
			this._evidence.push(...evidence);
			this._scheduleFlush();
		}
	}

	addSnapshot(snapshot: IAiToolSnapshot): void {
		if (!this._recording) {
			return;
		}
		this.addEvidence(snapshot.evidence);
		if (snapshot.sessions) {
			this._sessions = snapshot.sessions;
			this._scheduleFlush();
		}
	}

	addAuthoredCharacters(characters: IAuthoredCharacters): void {
		if (!this._recording) {
			return;
		}
		this._characters = {
			user: this._characters.user + Math.max(0, characters.user),
			ai: this._characters.ai + Math.max(0, characters.ai),
			external: this._characters.external + Math.max(0, characters.external),
		};
		this._scheduleFlush();
	}

	/**
	 * Records a burst of external changes to `files` whose last change happened
	 * at `time`, attributed to the tools whose CLIs were running.
	 */
	addExternalChangeBurst(tools: Iterable<AiTool>, files: Iterable<URI>, time: number): void {
		if (!this._recording) {
			return;
		}
		const fileKeys = Array.from(files).slice(0, MAX_BURST_FILE_KEYS).map(file => hash(file.toString()));
		this._bursts.push({ tools: [...tools], fileKeys, time });
		this._scheduleFlush();
	}

	/**
	 * Records viewing the diff of `resources`. A diff counts once a day: viewing
	 * it again, in any window, counts only a day after it was counted.
	 */
	addDiffView(resources: readonly URI[]): void {
		if (!this._recording) {
			return;
		}
		const now = this._now();
		for (const [key, time] of this._recentDiffs) {
			if (now - time >= COUNTED_DIFF_RETENTION) {
				this._recentDiffs.delete(key);
			}
		}
		const key = hash(resources.map(resource => resource.toString()).join('\n'));
		if (this._recentDiffs.has(key)) {
			return;
		}
		if (this._recentDiffs.size >= MAX_COUNTED_DIFFS) {
			// Maps iterate in insertion order, so this forgets the oldest diff.
			this._recentDiffs.delete(this._recentDiffs.keys().next().value!);
		}
		this._recentDiffs.set(key, now);
		this._diffs.push({ key, time: now });
		this._scheduleFlush();
	}

	/** Merges this window's buffered observations into the shared period. */
	flush(): Promise<void> {
		this._flushScheduler.cancel();
		return this._sequencer.queue(() => this._flush());
	}

	/** Everything observed in the current period, including this window's buffered observations. */
	async read(): Promise<IAiToolUsageObservations> {
		await this.flush();
		const { period } = await this._readShared();
		return toObservations(period, this._now());
	}

	/** Whether the current period covers a full day. */
	async isReportDue(): Promise<boolean> {
		const { period } = await this._readShared();
		return !period.paused && isAiToolUsageReportDue(this._now(), period.start);
	}

	/** When usage telemetry was last turned on, if it was seen off before. Lookbacks start no earlier. */
	async readReportableSince(): Promise<number | undefined> {
		const { period } = await this._readShared();
		return period.paused ? this._now() : period.reportableSince;
	}

	/**
	 * Ends the current period if it covers a full day and starts a new one.
	 * Resolves to the ended period's observations, or to `undefined` when no
	 * report is due, for example because another window just ended the period.
	 */
	async takeDueReport(): Promise<IAiToolUsageObservations | undefined> {
		await this.flush();
		return this._sequencer.queue(async () => {
			const ended = await this._replaceShared((period, now) => !period.paused && isAiToolUsageReportDue(now, period.start) ? emptyPeriod(now, period) : undefined);
			return ended && toObservations(ended.replaced, ended.now);
		});
	}

	private async _flush(): Promise<void> {
		const delta = this._takeDelta();
		if (!delta) {
			return;
		}
		for (let attempt = 0; attempt < MAX_SWAP_ATTEMPTS; attempt++) {
			let shared: { raw: string | undefined; period: IStoredAiToolUsagePeriod };
			try {
				shared = await this._readShared();
			} catch (error) {
				// Nothing was written, so the observations can be merged later.
				this._restoreDelta(delta);
				throw error;
			}
			if (shared.period.paused) {
				// Usage telemetry was turned off in the meantime.
				return;
			}
			// A rejected swap may still have been written, so its observations are not restored.
			if ((await this._storageService.compareAndSwapApplicationSharedValue(PERIOD_STORAGE_KEY, shared.raw, JSON.stringify(mergeAiToolUsageDelta(shared.period, delta, this._window, this._now())))).swapped) {
				return;
			}
		}
		this._restoreDelta(delta);
	}

	/**
	 * Atomically replaces the shared period with what `update` returns, unless it returns `undefined`.
	 * @returns The replaced period and when it was replaced, or `undefined` when nothing was replaced.
	 */
	private async _replaceShared(update: (period: IStoredAiToolUsagePeriod, now: number) => IStoredAiToolUsagePeriod | undefined): Promise<{ readonly replaced: IStoredAiToolUsagePeriod; readonly now: number } | undefined> {
		for (let attempt = 0; attempt < MAX_SWAP_ATTEMPTS; attempt++) {
			const { raw, period } = await this._readShared();
			const now = this._now();
			const next = update(period, now);
			if (!next) {
				return undefined;
			}
			if ((await this._storageService.compareAndSwapApplicationSharedValue(PERIOD_STORAGE_KEY, raw, JSON.stringify(next))).swapped) {
				return { replaced: period, now };
			}
		}
		return undefined;
	}

	private async _readShared(): Promise<{ raw: string | undefined; period: IStoredAiToolUsagePeriod }> {
		const raw = await this._storageService.readApplicationSharedValue(PERIOD_STORAGE_KEY);
		return { raw, period: parsePeriod(raw) ?? emptyPeriod(this._now()) };
	}

	private _scheduleFlush(): void {
		if (!this._flushScheduler.isScheduled()) {
			this._flushScheduler.schedule();
		}
	}

	private _takeDelta(): IAiToolUsageDelta | undefined {
		const delta: IAiToolUsageDelta = {
			evidence: this._evidence,
			sessions: this._sessions,
			authoredCharacters: this._characters,
			bursts: this._bursts,
			diffs: this._diffs,
		};
		this._evidence = [];
		this._sessions = undefined;
		this._characters = emptyCharacters;
		this._bursts = [];
		this._diffs = [];
		const isEmpty = !delta.evidence.length && !delta.sessions && !delta.bursts.length && !delta.diffs.length
			&& !delta.authoredCharacters.user && !delta.authoredCharacters.ai && !delta.authoredCharacters.external;
		return isEmpty ? undefined : delta;
	}

	/** Puts back observations that could not be merged, for the next flush, unless recording stopped meanwhile. */
	private _restoreDelta(delta: IAiToolUsageDelta): void {
		if (!this._recording) {
			return;
		}
		this._evidence.unshift(...delta.evidence);
		this._sessions ??= delta.sessions;
		this.addAuthoredCharacters(delta.authoredCharacters);
		this._bursts.unshift(...delta.bursts);
		this._diffs.unshift(...delta.diffs);
		this._scheduleFlush();
	}
}

function toObservations(period: IStoredAiToolUsagePeriod, end: number): IAiToolUsageObservations {
	return {
		start: period.start,
		end,
		evidence: period.evidence,
		sessions: period.sessions,
		authoredCharacters: period.authoredCharacters,
		externalChangeBursts: period.externalChangeBursts,
		diffViews: period.diffViews,
	};
}

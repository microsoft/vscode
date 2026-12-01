/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler, Sequencer } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { AiTool, AiToolEvidenceTable, AiToolSessionTable, AiToolSignal, allAiTools, IAiToolEvidence, IAiToolSnapshot, IAiToolUsageObservations, IAuthoredCharacters, isAccumulatedAiToolSignal } from './aiToolUsage.js';

const PERIOD_STORAGE_KEY = 'aiToolUsage.period';
const PERIOD_VERSION = 1;
const FLUSH_DELAY = 30 * 1000;
const MAX_SWAP_ATTEMPTS = 5;
const DAY = 24 * 60 * 60 * 1000;

/**
 * A report covers a full day of observations. Because reporting starts a new
 * period, this also limits reports to one a day.
 */
export function isAiToolUsageReportDue(now: number, periodStart: number): boolean {
	return now - periodStart >= DAY;
}

interface IStoredAiToolUsagePeriod extends Omit<IAiToolUsageObservations, 'end'> {
	readonly version: typeof PERIOD_VERSION;
}

/**
 * Observations of this window that are not yet merged into the shared period.
 */
interface IAiToolUsageDelta {
	readonly evidence: readonly IAiToolEvidence[];
	readonly sessions: AiToolSessionTable | undefined;
	readonly authoredCharacters: IAuthoredCharacters;
	readonly externalChangeBursts: number;
	readonly diffViews: number;
}

const emptyCharacters: IAuthoredCharacters = { user: 0, ai: 0, external: 0 };

function emptyPeriod(start: number): IStoredAiToolUsagePeriod {
	return { version: PERIOD_VERSION, start, evidence: {}, sessions: {}, authoredCharacters: emptyCharacters, externalChangeBursts: 0, diffViews: 0 };
}

function isCount(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/**
 * Adds a window's observations to the period. Occurrence counts add up; for
 * states such as "this config file exists", the strongest observation wins.
 */
function mergeAiToolUsageDelta(period: IStoredAiToolUsagePeriod, delta: IAiToolUsageDelta): IStoredAiToolUsagePeriod {
	const evidence: { [T in AiTool]?: { [S in AiToolSignal]?: number } } = {};
	for (const tool of allAiTools) {
		const signals = period.evidence[tool];
		if (signals) {
			evidence[tool] = { ...signals };
		}
	}
	for (const { tool, signal, strength } of delta.evidence) {
		if (!(strength >= 1)) {
			continue;
		}
		const signals = evidence[tool] ??= {};
		const current = signals[signal] ?? 0;
		signals[signal] = isAccumulatedAiToolSignal(signal) ? current + strength : Math.max(current, strength);
	}
	return {
		version: PERIOD_VERSION,
		start: period.start,
		evidence,
		sessions: delta.sessions ?? period.sessions,
		authoredCharacters: {
			user: period.authoredCharacters.user + delta.authoredCharacters.user,
			ai: period.authoredCharacters.ai + delta.authoredCharacters.ai,
			external: period.authoredCharacters.external + delta.authoredCharacters.external,
		},
		externalChangeBursts: period.externalChangeBursts + delta.externalChangeBursts,
		diffViews: period.diffViews + delta.diffViews,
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
 * count observations, and only one window can end a period.
 */
export class AiToolUsagePeriod extends Disposable {

	private _evidence: IAiToolEvidence[] = [];
	private _sessions: AiToolSessionTable | undefined;
	private _characters: IAuthoredCharacters = emptyCharacters;
	private _externalChangeBursts = 0;
	private _diffViews = 0;

	private readonly _flushScheduler = this._register(new RunOnceScheduler(() => void this.flush(), FLUSH_DELAY));
	private readonly _sequencer = new Sequencer();

	constructor(
		private readonly _now: () => number,
		@IStorageService private readonly _storageService: IStorageService,
	) {
		super();
	}

	addEvidence(evidence: readonly IAiToolEvidence[]): void {
		if (evidence.length) {
			this._evidence.push(...evidence);
			this._scheduleFlush();
		}
	}

	addSnapshot(snapshot: IAiToolSnapshot): void {
		this.addEvidence(snapshot.evidence);
		if (snapshot.sessions) {
			this._sessions = snapshot.sessions;
			this._scheduleFlush();
		}
	}

	addAuthoredCharacters(characters: IAuthoredCharacters): void {
		this._characters = {
			user: this._characters.user + Math.max(0, characters.user),
			ai: this._characters.ai + Math.max(0, characters.ai),
			external: this._characters.external + Math.max(0, characters.external),
		};
		this._scheduleFlush();
	}

	/** Records a burst of external workspace changes, attributed to the tools whose CLIs were running. */
	addExternalChangeBurst(tools: readonly AiTool[]): void {
		this._externalChangeBursts++;
		this.addEvidence(tools.map(tool => ({ tool, signal: AiToolSignal.ExternalChanges, strength: 1 })));
		this._scheduleFlush();
	}

	addDiffView(): void {
		this._diffViews++;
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
		return isAiToolUsageReportDue(this._now(), period.start);
	}

	/**
	 * Ends the current period if it covers a full day and starts a new one.
	 * Resolves to the ended period's observations, or to `undefined` when no
	 * report is due, for example because another window just ended the period.
	 */
	async takeDueReport(): Promise<IAiToolUsageObservations | undefined> {
		await this.flush();
		return this._sequencer.queue(async () => {
			for (let attempt = 0; attempt < MAX_SWAP_ATTEMPTS; attempt++) {
				const { raw, period } = await this._readShared();
				const now = this._now();
				if (!isAiToolUsageReportDue(now, period.start)) {
					return undefined;
				}
				if ((await this._storageService.compareAndSwapApplicationSharedValue(PERIOD_STORAGE_KEY, raw, JSON.stringify(emptyPeriod(now)))).swapped) {
					return toObservations(period, now);
				}
			}
			return undefined;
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
			// A rejected swap may still have been written, so its observations are not restored.
			if ((await this._storageService.compareAndSwapApplicationSharedValue(PERIOD_STORAGE_KEY, shared.raw, JSON.stringify(mergeAiToolUsageDelta(shared.period, delta)))).swapped) {
				return;
			}
		}
		this._restoreDelta(delta);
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
			externalChangeBursts: this._externalChangeBursts,
			diffViews: this._diffViews,
		};
		this._evidence = [];
		this._sessions = undefined;
		this._characters = emptyCharacters;
		this._externalChangeBursts = 0;
		this._diffViews = 0;
		const isEmpty = !delta.evidence.length && !delta.sessions && !delta.externalChangeBursts && !delta.diffViews
			&& !delta.authoredCharacters.user && !delta.authoredCharacters.ai && !delta.authoredCharacters.external;
		return isEmpty ? undefined : delta;
	}

	/** Puts back observations that could not be merged, for the next flush. */
	private _restoreDelta(delta: IAiToolUsageDelta): void {
		this._evidence.unshift(...delta.evidence);
		this._sessions ??= delta.sessions;
		this.addAuthoredCharacters(delta.authoredCharacters);
		this._externalChangeBursts += delta.externalChangeBursts;
		this._diffViews += delta.diffViews;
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

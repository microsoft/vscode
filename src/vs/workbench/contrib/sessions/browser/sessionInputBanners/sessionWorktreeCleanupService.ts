/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { coalesce } from '../../../../../base/common/arrays.js';
import { Limiter, raceCancellationError, RunOnceScheduler } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { CancellationError, getErrorMessage, isCancellationError } from '../../../../../base/common/errors.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { IObservable, observableValue } from '../../../../../base/common/observable.js';
import { basename, extUri, extUriBiasedIgnorePathCase } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import type { IAgentHostWorktreeCleanupStatus } from '../../../../../platform/agentHost/common/agentHostWorktreeCleanup.js';
import { isAgentWorktreeBranch } from '../../../../../platform/agentHost/common/worktreePaths.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ByteSize } from '../../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IProgress, IProgressService, IProgressStep, Progress, ProgressLocation } from '../../../../../platform/progress/common/progress.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { localize } from '../../../../../nls.js';
import { ISessionsListModelService, readSessionPinnedIds } from '../sessionsListModelService.js';
import { IUserDataProfilesService } from '../../../../../platform/userDataProfile/common/userDataProfile.js';
import { IUserDataProfileStorageService } from '../../../../../platform/userDataProfile/common/userDataProfileStorageService.js';
import { ISessionHostService } from '../../../../services/sessions/browser/sessionHost.js';
import { ISession, ISessionEnvironment, SessionStatus } from '../../../../services/sessions/common/session.js';
import { IManagedSessionWorktree, ISessionsManagementService } from '../../common/sessionsManagement.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';

export const CLEANUP_THRESHOLD_BYTES = 5 * ByteSize.GB;
export const LOW_DISK_SPACE_BYTES = 5 * ByteSize.GB;
export const CLEANUP_THRESHOLD_WORKTREES = 20;
const DEFAULT_MINIMUM_SESSION_AGE_DAYS = 15;
const DAY_MS = 24 * 60 * 60 * 1000;
const SCAN_CACHE_DURATION_MS = 60 * 60 * 1000;

export const AGENT_SESSIONS_STORAGE_CLEANUP_SUGGESTION_SETTING = 'chat.agentSessions.sessionStorageCleanupSuggestion.enabled';
export const LEGACY_AGENT_SESSIONS_WORKTREE_LIMIT_PROMPT_SETTING = 'sessions.chat.experimental.worktreeLimitPrompt';
export const MANAGE_AGENT_SESSION_WORKTREES_COMMAND_ID = 'sessions.chat.manageAgentSessionWorktrees';

type WorktreeCleanupOwner =
	| { readonly session: ISession; readonly unlinkedWorktree?: undefined }
	| { readonly session?: undefined; readonly unlinkedWorktree: IManagedSessionWorktree };

export type ISessionWorktreeCleanupCandidate = WorktreeCleanupOwner & {
	/** All sessions sharing these checkouts, including the representative session. */
	readonly sessions?: readonly ISession[];
	readonly worktreeId?: string;
	readonly sizeBytes: number | undefined;
	readonly worktreeCount: number;
	/** False for retained verification records absent from the current host inventory. */
	readonly isListedByHost?: boolean;
};

export function getWorktreeCleanupSessions(owner: WorktreeCleanupOwner & { readonly sessions?: readonly ISession[] }): readonly ISession[] {
	return owner.sessions ?? (owner.session ? [owner.session] : []);
}

export function getWorktreeCleanupLastActivity(candidate: ISessionWorktreeCleanupCandidate): Date | undefined {
	const sessions = getWorktreeCleanupSessions(candidate);
	return sessions.length ? new Date(Math.max(...sessions.map(session => session.updatedAt.get().getTime()))) : undefined;
}

function getPhysicalWorktreeId(providerId: string, repository: URI, worktree: URI): string {
	const key = (uri: URI) => (uri.scheme === Schemas.file ? extUriBiasedIgnorePathCase : extUri).getComparisonKey(extUri.removeTrailingPathSeparator(extUri.normalizePath(uri)));
	return JSON.stringify([providerId, key(repository), key(worktree)]);
}

function getSessionWorktreeIds(session: ISession): readonly string[] {
	return [...new Set(session.workspace.get()?.folders.flatMap(folder => folder.gitRepository?.workTreeUri
		? [getPhysicalWorktreeId(session.providerId, folder.gitRepository.uri, folder.gitRepository.workTreeUri)] : []) ?? [])];
}

function groupWorktreeSessions(sessions: readonly ISession[]): readonly (readonly ISession[])[] {
	// Archiving is session-scoped, so overlapping multi-folder sessions must be selected together.
	const byWorktree = new Map<string, Set<ISession>>();
	for (const session of sessions) {
		const ids = getSessionWorktreeIds(session);
		const group = new Set<ISession>([session]);
		for (const id of ids) {
			for (const member of byWorktree.get(id) ?? []) {
				group.add(member);
			}
		}
		for (const member of group) {
			for (const id of getSessionWorktreeIds(member)) {
				byWorktree.set(id, group);
			}
		}
	}
	return [...new Set(byWorktree.values())].map(group => [...group]);
}

export function isWorktreeCleanupBranchSupported(owner: WorktreeCleanupOwner): boolean {
	if (owner.unlinkedWorktree) {
		const { branch, worktree, repository } = owner.unlinkedWorktree;
		return isAgentWorktreeBranch(branch, URI.parse(worktree), URI.parse(repository));
	}
	return getWorktreeCleanupSessions(owner).every(session => session.workspace.get()?.folders.every(folder => !folder.gitRepository?.workTreeUri
		|| folder.gitRepository.branchName === undefined
		|| isAgentWorktreeBranch(folder.gitRepository.branchName, folder.gitRepository.workTreeUri, folder.gitRepository.uri)) !== false);
}

export function getWorktreeCleanupId(worktree: ISessionWorktreeCleanupCandidate): string {
	return worktree.worktreeId ?? (worktree.session ? worktree.session.sessionId : `managed:${worktree.unlinkedWorktree.providerId}:${worktree.unlinkedWorktree.worktree}`);
}

export function getWorktreeCleanupTitle(worktree: ISessionWorktreeCleanupCandidate): string {
	let title: string;
	if (worktree.sessions && worktree.sessions.length > 1) {
		title = [...new Set(worktree.sessions.flatMap(session => session.workspace.get()?.folders.flatMap(folder => folder.gitRepository?.workTreeUri
			? [folder.gitRepository.branchName || basename(folder.gitRepository.workTreeUri)] : []) ?? []))].join(', ');
	} else {
		title = worktree.session?.title.get() || (worktree.unlinkedWorktree ? worktree.unlinkedWorktree.branch || basename(URI.parse(worktree.unlinkedWorktree.worktree)) : localize('sessionWorktreeCleanup.untitled', "Untitled session"));
	}
	return title;
}

export function getWorktreeCleanupEnvironment(worktree: ISessionWorktreeCleanupCandidate, providers: ISessionsProvidersService): ISessionEnvironment {
	const providerId = worktree.session ? worktree.session.providerId : worktree.unlinkedWorktree.providerId;
	return providers.getProvider(providerId, worktree.session?.sessionId)?.environment
		?? { id: providerId, label: localize('sessionWorktreeCleanup.unknownHost', "Unavailable Host") };
}

function getWorktreeCleanupHosts(owner: WorktreeCleanupOwner): readonly string[] {
	const uris = owner.unlinkedWorktree ? [URI.parse(owner.unlinkedWorktree.worktree)]
		: getWorktreeCleanupSessions(owner).flatMap(session => session.workspace.get()?.folders.flatMap(folder => folder.gitRepository?.workTreeUri ? [folder.gitRepository.workTreeUri] : []) ?? []);
	return [...new Set(uris.filter(uri => uri.scheme !== Schemas.file).map(uri => uri.authority || uri.scheme))];
}

/** Returns a total only when every selected worktree has a displayed disk usage estimate. */
export function getWorktreeCleanupDiskUsage(worktrees: readonly ISessionWorktreeCleanupCandidate[]): number | undefined {
	let total = 0;
	for (const worktree of worktrees) {
		if ((worktree.session && getWorktreeCleanupSessions(worktree).every(session => session.isArchived.get())) || worktree.sizeBytes === undefined) {
			return undefined;
		}
		total += worktree.sizeBytes;
	}
	return total;
}

export type SessionWorktreeCleanupProgress =
	| { readonly state: 'started' }
	| { readonly state: 'scheduled'; readonly candidate: ISessionWorktreeCleanupCandidate }
	| { readonly state: 'failed'; readonly candidate: ISessionWorktreeCleanupCandidate; readonly message: string };

export interface ISessionWorktreeCleanupOperation {
	readonly candidate: ISessionWorktreeCleanupCandidate;
	readonly state: 'queued' | 'pending' | 'failed';
	readonly message?: string;
}

export interface ISessionWorktreeCleanupSuggestion {
	readonly description: string;
	manage(): Promise<void>;
	disable(): Promise<void>;
	dismiss(): void;
}

export type SessionWorktreeCleanupState = 'eligible' | 'active' | 'running' | 'needsInput' | 'pinned' | 'recent' | 'archived' | 'untitled' | 'error' | 'unavailable' | 'unlinked';

export type ISessionWorktree = ISessionWorktreeCleanupCandidate & {
	readonly cleanupUnavailableReason?: string;
	readonly isMeasuring?: boolean;
	readonly measurementFailed?: boolean;
	readonly cleanupState: SessionWorktreeCleanupState;
	readonly cleanupStatus?: IAgentHostWorktreeCleanupStatus;
	readonly cleanupStatusError?: string;
	readonly worktreeExists?: boolean;
	readonly worktreeCheckError?: string;
};

type IMeasuredSessionWorktree = Omit<ISessionWorktree, 'cleanupState'> & { readonly session: ISession; readonly unlinkedWorktree?: undefined };

export interface ISessionWorktreeMeasurementProgress {
	readonly scannedWorktrees: number;
	readonly totalWorktrees: number;
}

interface IWorktreeMeasurementProgress extends ISessionWorktreeMeasurementProgress {
	readonly worktrees: readonly IMeasuredSessionWorktree[];
}

export const ISessionWorktreeCleanupService = createDecorator<ISessionWorktreeCleanupService>('sessionWorktreeCleanupService');

export interface ISessionWorktreeCleanupService {
	readonly _serviceBrand: undefined;
	readonly suggestion: IObservable<ISessionWorktreeCleanupSuggestion | undefined>;
	readonly cleanupOperations: IObservable<readonly ISessionWorktreeCleanupOperation[]>;
	readonly isSchedulingCleanup: IObservable<boolean>;
	activate(): Promise<void>;
	refresh(): Promise<void>;
	suppressForWindow(): void;
	setAvailableDiskSpace(availableBytes: number | undefined): void;
	/** Publishes initial and measured worktrees progressively. forceRefresh bypasses cached results without starting a separate background scan. */
	getWorktrees(minimumAgeDays: number, onUpdate?: (worktrees: readonly ISessionWorktree[], progress?: ISessionWorktreeMeasurementProgress) => void, token?: CancellationToken, forceRefresh?: boolean): Promise<readonly ISessionWorktree[]>;
	refreshPendingCleanup(sessionIds: readonly string[], minimumAgeDays: number, onUpdate?: (worktrees: readonly ISessionWorktree[]) => void, token?: CancellationToken): Promise<readonly ISessionWorktree[]>;
	cleanupWorktrees(candidates: readonly ISessionWorktreeCleanupCandidate[], onProgress?: (progress: SessionWorktreeCleanupProgress) => void): Promise<boolean>;
	canForceCleanup(worktree: ISessionWorktree): boolean;
	forceCleanupWorktrees(worktrees: readonly ISessionWorktree[], onProgress?: (progress: SessionWorktreeCleanupProgress) => void): Promise<boolean>;
}

export class SessionWorktreeCleanupService extends Disposable implements ISessionWorktreeCleanupService {
	declare readonly _serviceBrand: undefined;

	private readonly _measurementCancellation = this._register(new CancellationTokenSource());
	private _lastScanAt = -Infinity;
	private _lastMeasurementAt = 0;
	private _lastMeasuredWorktrees: readonly IMeasuredSessionWorktree[] | undefined;
	private _unlinkedWorktrees: readonly ISessionWorktree[] = [];
	private readonly _requestedManagedCleanups = new Set<string>();
	private _pinnedSessionIds: ReadonlySet<string> = new Set();
	private _lastMeasuredSessionSignature = '';
	private _measurement: {
		readonly sessionSignature: string;
		readonly cancellation: CancellationTokenSource;
		consumers: number;
		readonly promise: Promise<readonly IMeasuredSessionWorktree[]>;
		readonly progressListeners: Set<(progress: IWorktreeMeasurementProgress) => void>;
		readonly getProgress: () => IWorktreeMeasurementProgress | undefined;
	} | undefined;
	private _foregroundMeasurement: Promise<void> | undefined;
	private _refreshPromise: Promise<void> | undefined;
	private readonly _refreshScheduler = this._register(new RunOnceScheduler(() => {
		if (this._activated) {
			void this._refreshIfNeeded().catch(error => this.logService.warn('[SessionWorktreeCleanupService] Failed to refresh worktree usage', error));
		}
	}, 10_000));
	private _activated = false;
	private _dismissed = false;
	private _availableDiskSpace: number | undefined;
	private readonly _suggestion = observableValue<ISessionWorktreeCleanupSuggestion | undefined>(this, undefined);
	readonly suggestion: IObservable<ISessionWorktreeCleanupSuggestion | undefined> = this._suggestion;
	private readonly _cleanupOperations = observableValue<readonly ISessionWorktreeCleanupOperation[]>(this, []);
	readonly cleanupOperations = this._cleanupOperations;
	private readonly _isSchedulingCleanup = observableValue(this, false);
	readonly isSchedulingCleanup = this._isSchedulingCleanup;

	constructor(
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@ISessionHostService private readonly sessionHostService: ISessionHostService,
		@ISessionsListModelService private readonly sessionsListModelService: ISessionsListModelService,
		@IDialogService private readonly dialogService: IDialogService,
		@ILogService private readonly logService: ILogService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IProgressService private readonly progressService: IProgressService,
		@ICommandService private readonly commandService: ICommandService,
		@IUserDataProfilesService private readonly userDataProfilesService: IUserDataProfilesService,
		@IUserDataProfileStorageService private readonly userDataProfileStorageService: IUserDataProfileStorageService,
		@ISessionsProvidersService private readonly sessionsProvidersService: ISessionsProvidersService,
	) {
		super();
		this._register(this.configurationService.onDidChangeConfiguration(event => {
			if (!event.affectsConfiguration(AGENT_SESSIONS_STORAGE_CLEANUP_SUGGESTION_SETTING)) {
				return;
			}
			this._lastScanAt = -Infinity;
			this._updateSuggestion();
			if (!this._isEnabled()) {
				this._refreshScheduler.cancel();
				this._suggestion.set(undefined, undefined);
				return;
			}
			if (this._activated) {
				void this._refreshIfNeeded().catch(error => this.logService.warn('[SessionWorktreeCleanupService] Failed to refresh worktree usage', error));
			}
		}));
		this._register(this.sessionsManagementService.onDidArchiveSession(() => {
			this._updateSuggestion();
		}));
		this._register(this.sessionsManagementService.onDidUnarchiveSession(session => {
			this._cleanupOperations.set(this._cleanupOperations.get().filter(operation => !getWorktreeCleanupSessions(operation.candidate).some(candidate => candidate.sessionId === session.sessionId)), undefined);
			this._lastMeasuredWorktrees = undefined;
			this._lastScanAt = -Infinity;
			this._updateSuggestion();
		}));
		this._register(this.sessionsManagementService.onDidChangeSessions(() => {
			this._updateSuggestion();
			this._refreshScheduler.schedule();
		}));
	}

	override dispose(): void {
		this._measurementCancellation.cancel();
		super.dispose();
	}

	activate(): Promise<void> {
		this._activated = true;
		return this._refreshIfNeeded();
	}

	refresh(): Promise<void> {
		this._lastMeasuredWorktrees = undefined;
		this._activated = true;
		this._lastScanAt = -Infinity;
		return this._refreshIfNeeded();
	}

	private _refreshIfNeeded(): Promise<void> {
		if (!this._isEnabled()) {
			return Promise.resolve();
		}
		if (this._refreshPromise) {
			return this._refreshPromise;
		}
		if (Date.now() - this._lastScanAt < SCAN_CACHE_DURATION_MS) {
			return Promise.resolve();
		}

		const refresh = this._refresh();
		this._refreshPromise = refresh;
		return refresh.finally(() => {
			if (this._refreshPromise === refresh) {
				this._refreshPromise = undefined;
			}
		});
	}

	private async _refresh(): Promise<void> {
		this._lastScanAt = Date.now();
		await this._refreshPinnedSessions();
		await this._getMeasuredWorktrees(DEFAULT_MINIMUM_SESSION_AGE_DAYS);
		if (this._store.isDisposed || !this._isEnabled()) {
			return;
		}
		this._updateSuggestion();
	}

	setAvailableDiskSpace(availableBytes: number | undefined): void {
		this._availableDiskSpace = availableBytes;
		this._updateSuggestion();
	}

	private _updateSuggestion(): void {
		if (this._store.isDisposed || !this._isEnabled() || this._dismissed) {
			this._suggestion.set(undefined, undefined);
			return;
		}
		const hasLocalWorktree = this.sessionsManagementService.getSessions({ includeHidden: true }).some(session =>
			session.workspace.get()?.folders.some(folder => folder.gitRepository?.workTreeUri?.scheme === Schemas.file)
		);
		if (hasLocalWorktree && this._availableDiskSpace !== undefined && this._availableDiskSpace < LOW_DISK_SPACE_BYTES) {
			this._suggestion.set(this._createSuggestion({
				description: localize('worktreeCleanup.nudge.lowDiskSpace', "Your disk is almost full ({0} available). Clean up agent session worktrees to free up space.", ByteSize.formatSize(this._availableDiskSpace)),
				includeRecent: true,
			}), undefined);
			return;
		}
		const measuredWorktrees = this._lastMeasuredSessionSignature === this._getWorktreeSessionSignature() ? this._lastMeasuredWorktrees : undefined;
		const worktrees = this._withCleanupState(measuredWorktrees ?? [], DEFAULT_MINIMUM_SESSION_AGE_DAYS);
		const candidates = this._getCleanupCandidates(worktrees);
		const totalBytes = candidates.reduce((total, candidate) => total + candidate.sizeBytes, 0);
		const totalWorktrees = candidates.reduce((total, candidate) => total + candidate.worktreeCount, 0);
		const thresholdReached = totalWorktrees >= CLEANUP_THRESHOLD_WORKTREES || totalBytes >= CLEANUP_THRESHOLD_BYTES;
		if (thresholdReached) {
			const description = totalWorktrees === 1
				? localize('worktreeCleanup.nudge.diskUsageOne', "1 agent session worktree has been inactive for at least 15 days and can be cleaned up. Estimated disk usage: {0}.", ByteSize.formatSize(totalBytes))
				: localize('worktreeCleanup.nudge.diskUsageMany', "{0} agent session worktrees have been inactive for at least 15 days and can be cleaned up. Estimated disk usage: {1}.", totalWorktrees, ByteSize.formatSize(totalBytes));
			this._suggestion.set(this._createSuggestion({ description }), undefined);
		} else {
			this._suggestion.set(undefined, undefined);
		}
	}

	private async _measureWorktrees(token: CancellationToken, onProgress: (progress: IWorktreeMeasurementProgress) => void): Promise<readonly IMeasuredSessionWorktree[]> {
		const worktreeSessions = this.sessionsManagementService.getSessions({ includeHidden: true }).filter(session =>
			session.workspace.get()?.folders.some(folder => folder.gitRepository?.workTreeUri) === true
			&& isWorktreeCleanupBranchSupported({ session })
		);
		const groups = groupWorktreeSessions(worktreeSessions);
		const candidates = groups.map(sessions => {
			const sorted = [...sessions].sort((a, b) => Number(a.isArchived.get()) - Number(b.isArchived.get()) || b.updatedAt.get().getTime() - a.updatedAt.get().getTime());
			const ids = [...new Set(sessions.flatMap(getSessionWorktreeIds))].sort();
			return {
				session: sorted[0],
				...(sessions.length > 1 ? { sessions, worktreeId: `worktrees:${JSON.stringify(ids)}` } : {}),
				sizeBytes: undefined,
				worktreeCount: ids.length,
				isMeasuring: sorted.some(session => !session.isArchived.get()),
			};
		});
		const totalWorktrees = candidates.reduce((total, candidate) => total + (candidate.isMeasuring ? candidate.worktreeCount : 0), 0);
		let scannedWorktrees = 0;
		const measured: (IMeasuredSessionWorktree | undefined)[] = candidates.map(candidate => candidate.isMeasuring ? candidate : undefined);
		onProgress({ scannedWorktrees, totalWorktrees, worktrees: coalesce(measured) });

		if (worktreeSessions.length === 0) {
			return [];
		}

		const limiter = new Limiter<IMeasuredSessionWorktree>(2);
		return Promise.all(candidates.map((candidate, index) => limiter.queue(async () => {
			const worktreeCount = candidate.isMeasuring ? candidate.worktreeCount : 0;
			const worktree = await this._measureWorktreeGroup(candidate, token);
			measured[index] = worktree;
			scannedWorktrees += worktreeCount;
			onProgress({ scannedWorktrees, totalWorktrees, worktrees: coalesce(measured) });
			return worktree;
		})));
	}

	private async _measureWorktreeGroup(candidate: IMeasuredSessionWorktree, token: CancellationToken): Promise<IMeasuredSessionWorktree> {
		const sessions = getWorktreeCleanupSessions(candidate);
		const measuredIds = new Set<string>();
		const results: IMeasuredSessionWorktree[] = [];
		let overlapping = false;
		for (const session of [...sessions].sort((a, b) => Number(a.isArchived.get()) - Number(b.isArchived.get()) || b.updatedAt.get().getTime() - a.updatedAt.get().getTime())) {
			const ids = getSessionWorktreeIds(session);
			if (ids.every(id => measuredIds.has(id)) && !sessions.every(session => session.isArchived.get())) {
				continue;
			}
			overlapping ||= ids.some(id => measuredIds.has(id));
			results.push(await this._measureSessionWorktree(session, token));
			ids.forEach(id => measuredIds.add(id));
		}
		const status = ['failed', 'running', 'pending', 'inUse', 'skipped', 'unknown'].flatMap(state => results.flatMap(result => result.cleanupStatus?.state === state ? [result.cleanupStatus] : []))[0];
		return {
			...candidate,
			sizeBytes: !overlapping && results.every(result => result.sizeBytes !== undefined) ? results.reduce((total, result) => total + result.sizeBytes!, 0) : undefined,
			isMeasuring: false,
			measurementFailed: results.some(result => result.measurementFailed),
			cleanupStatus: status,
			cleanupStatusError: results.find(result => result.cleanupStatusError)?.cleanupStatusError,
			worktreeExists: results.every(result => result.worktreeExists === false) ? false : results.some(result => result.worktreeExists) ? true : undefined,
			worktreeCheckError: results.find(result => result.worktreeCheckError)?.worktreeCheckError,
		};
	}

	private async _measureSessionWorktree(session: ISession, token: CancellationToken): Promise<IMeasuredSessionWorktree> {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		if (this._getCleanupUnavailableReason({ session })) {
			return { session, sizeBytes: undefined, worktreeCount: this._countWorktrees(session), isMeasuring: false };
		}
		let sizeBytes: number | undefined;
		let measurementFailed = false;
		if (!session.isArchived.get()) {
			try {
				sizeBytes = await this.sessionsManagementService.getSessionWorktreeDiskUsage?.(session, token);
				measurementFailed = sizeBytes === undefined;
			} catch (error) {
				if (token.isCancellationRequested) {
					throw error;
				}
				measurementFailed = true;
				this.logService.warn(`[SessionWorktreeCleanupService] Failed to measure worktree for session ${session.sessionId}`, error);
			}
		}
		let cleanupStatus: IAgentHostWorktreeCleanupStatus | undefined;
		let cleanupStatusError: string | undefined;
		let worktreeExists: boolean | undefined;
		let worktreeCheckError: string | undefined;
		if (session.isArchived.get()) {
			try {
				cleanupStatus = await this.sessionsManagementService.sessionWorktreeCleanup?.(session, false);
			} catch (error) {
				if (token.isCancellationRequested) {
					throw error;
				}
				cleanupStatusError = getErrorMessage(error);
				const previousStatus = this._lastMeasuredWorktrees?.find(worktree => worktree.session.sessionId === session.sessionId)?.cleanupStatus;
				if (previousStatus?.state === 'pending' || previousStatus?.state === 'running') {
					cleanupStatus = previousStatus;
				}
				this.logService.warn(`[SessionWorktreeCleanupService] Failed to read cleanup status for session ${session.sessionId}`, error);
			}
		}
		if (session.isArchived.get() || sizeBytes === 0) {
			try {
				worktreeExists = await this.sessionsManagementService.sessionWorktreeExists?.(session, token);
			} catch (error) {
				if (token.isCancellationRequested) {
					throw error;
				}
				worktreeCheckError = getErrorMessage(error);
				this.logService.warn(`[SessionWorktreeCleanupService] Failed to check worktree existence for session ${session.sessionId}`, error);
			}
			if (sizeBytes === 0 && worktreeExists === undefined) {
				sizeBytes = undefined;
				measurementFailed = true;
			}
		}
		return { session, sizeBytes: session.isArchived.get() ? undefined : sizeBytes, worktreeCount: this._countWorktrees(session), isMeasuring: false, measurementFailed: !session.isArchived.get() && measurementFailed, cleanupStatus, cleanupStatusError, worktreeExists, worktreeCheckError };
	}

	async refreshPendingCleanup(sessionIds: readonly string[], minimumAgeDays: number, onUpdate?: (worktrees: readonly ISessionWorktree[]) => void, token = CancellationToken.None): Promise<readonly ISessionWorktree[]> {
		if (sessionIds.some(id => this._unlinkedWorktrees.some(worktree => getWorktreeCleanupId(worktree) === id))) {
			await this._refreshManagedWorktrees(token);
		}
		const cached = this._lastMeasuredWorktrees;
		if (!cached) {
			return this._getWorktrees(minimumAgeDays, token);
		}
		const limiter = new Limiter<IMeasuredSessionWorktree>(2);
		const pendingIds = new Set(sessionIds);
		const updated = [...cached];
		let published = cached;
		await Promise.all(cached.map((worktree, index) => (pendingIds.has(getWorktreeCleanupId(worktree)) || pendingIds.has(worktree.session.sessionId)) && getWorktreeCleanupSessions(worktree).every(session => session.isArchived.get())
			? limiter.queue(async () => {
				updated[index] = await this._measureWorktreeGroup(worktree, token);
				// Another full scan or refresh may have superseded this snapshot while the request ran.
				if (this._lastMeasuredWorktrees === published) {
					published = [...updated];
					this._lastMeasuredWorktrees = published;
					onUpdate?.(this._withUnlinkedWorktrees(this._withCleanupState(published, minimumAgeDays)));
				}
				return updated[index];
			})
			: worktree));
		return this._withUnlinkedWorktrees(this._withCleanupState(this._lastMeasuredWorktrees ?? updated, minimumAgeDays));
	}

	private async _refreshManagedWorktrees(token: CancellationToken): Promise<void> {
		if (!this.sessionsManagementService.listManagedWorktrees) {
			return;
		}
		const inventory = await raceCancellationError(this.sessionsManagementService.listManagedWorktrees(this._unlinkedWorktrees.flatMap(worktree => worktree.unlinkedWorktree ?? [])), token);
		const linkedPaths = new Set(this.sessionsManagementService.getSessions({ includeHidden: true }).flatMap(session =>
			session.workspace.get()?.folders.flatMap(folder => folder.gitRepository?.workTreeUri
				? [`${session.providerId}:${extUri.getComparisonKey(folder.gitRepository.workTreeUri)}`] : []) ?? []));
		const seen = new Set<string>();
		const unlinked: ISessionWorktree[] = [];
		for (const worktree of inventory) {
			const path = `${worktree.providerId}:${extUri.getComparisonKey(URI.parse(worktree.worktree))}`;
			if (seen.has(path)) {
				continue;
			}
			seen.add(path);
			if (linkedPaths.has(path) || !isWorktreeCleanupBranchSupported({ unlinkedWorktree: worktree })) {
				continue;
			}
			const entry: ISessionWorktree = { unlinkedWorktree: worktree, sizeBytes: undefined, worktreeCount: 1, cleanupState: 'unlinked', cleanupStatus: worktree.cleanupStatus, worktreeExists: true, isListedByHost: true };
			unlinked.push(entry);
			if (worktree.cleanupStatus?.state === 'pending' || worktree.cleanupStatus?.state === 'running') {
				this._requestedManagedCleanups.add(getWorktreeCleanupId(entry));
			}
		}
		for (const previous of this._unlinkedWorktrees) {
			const unavailable = this._getCleanupUnavailableReason(previous) !== undefined;
			if (previous.unlinkedWorktree && isWorktreeCleanupBranchSupported(previous)
				&& (this._requestedManagedCleanups.has(getWorktreeCleanupId(previous)) || (unavailable && previous.worktreeExists !== false))
				&& !seen.has(`${previous.unlinkedWorktree.providerId}:${extUri.getComparisonKey(URI.parse(previous.unlinkedWorktree.worktree))}`)
				&& !linkedPaths.has(`${previous.unlinkedWorktree.providerId}:${extUri.getComparisonKey(URI.parse(previous.unlinkedWorktree.worktree))}`)) {
				let worktreeExists: boolean | undefined;
				let worktreeCheckError: string | undefined;
				if (!unavailable) {
					try {
						worktreeExists = await raceCancellationError(this.sessionsManagementService.managedWorktreeExists?.(previous.unlinkedWorktree) ?? Promise.resolve(undefined), token);
					} catch (error) {
						if (token.isCancellationRequested || isCancellationError(error)) {
							throw error;
						}
						worktreeCheckError = getErrorMessage(error);
						this.logService.warn('[SessionWorktreeCleanupService] Failed to verify managed worktree existence', error);
					}
				}
				unlinked.push({
					...previous,
					isListedByHost: false,
					sizeBytes: worktreeExists === false ? 0 : undefined,
					worktreeExists,
					cleanupStatus: undefined,
					worktreeCheckError,
					cleanupStatusError: worktreeExists === false || worktreeCheckError ? undefined : localize('worktreeCleanup.inventoryUnavailable', "This worktree is no longer listed by its host. Refresh after reconnecting to verify cleanup."),
				});
				if (worktreeExists !== undefined) {
					this._requestedManagedCleanups.delete(getWorktreeCleanupId(previous));
				}
			}
		}
		this._unlinkedWorktrees = unlinked;
		const retainedIds = new Set(unlinked.map(getWorktreeCleanupId));
		for (const id of this._requestedManagedCleanups) {
			if (!retainedIds.has(id)) {
				this._requestedManagedCleanups.delete(id);
			}
		}
	}

	private _withUnlinkedWorktrees(worktrees: readonly ISessionWorktree[]): readonly ISessionWorktree[] {
		const combined = [...worktrees, ...this._unlinkedWorktrees].filter(isWorktreeCleanupBranchSupported).map(worktree => {
			const cleanupUnavailableReason = this._getCleanupUnavailableReason(worktree);
			return cleanupUnavailableReason ? { ...worktree, cleanupUnavailableReason, sizeBytes: undefined, worktreeExists: undefined, isMeasuring: false } : worktree;
		});
		if (!this._isSchedulingCleanup.get()) {
			const byId = new Map(combined.map(worktree => [getWorktreeCleanupId(worktree), worktree]));
			const operations = this._cleanupOperations.get();
			const next = operations.flatMap(operation => {
				const worktree = byId.get(getWorktreeCleanupId(operation.candidate));
				if (worktree?.worktreeExists === false) {
					return [];
				}
				if (operation.state === 'pending' && (worktree?.cleanupStatus?.state === 'failed' || worktree?.cleanupStatus?.state === 'skipped' || worktree?.cleanupStatus?.state === 'inUse')) {
					return [{ ...operation, state: 'failed' as const, message: undefined }];
				}
				return [operation];
			});
			if (next.length !== operations.length || next.some((operation, index) => operation !== operations[index])) {
				this._cleanupOperations.set(next, undefined);
			}
		}
		return combined;
	}

	/** Counts the distinct worktree checkouts a session owns so the threshold measures worktrees, not sessions. */
	private _countWorktrees(session: ISession): number {
		const worktreeUris = new Set<string>();
		for (const folder of session.workspace.get()?.folders ?? []) {
			const worktreeUri = folder.gitRepository?.workTreeUri;
			if (worktreeUri) {
				worktreeUris.add(worktreeUri.toString());
			}
		}
		return worktreeUris.size;
	}

	private async _getMeasuredWorktrees(minimumAgeDays: number, token = CancellationToken.None, onProgress?: (progress: IWorktreeMeasurementProgress) => void): Promise<readonly ISessionWorktree[]> {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const measuredSessionSignature = this._getWorktreeSessionSignature();
		const measuredWorktreeSignature = this._getWorktreeSessionSignature(false);
		if (this._lastMeasuredWorktrees && this._lastMeasuredSessionSignature === measuredSessionSignature && Date.now() - this._lastMeasurementAt < SCAN_CACHE_DURATION_MS) {
			await this.refreshPendingCleanup(this._lastMeasuredWorktrees.filter(worktree => worktree.session.isArchived.get()).map(worktree => worktree.session.sessionId), minimumAgeDays, undefined, token);
			return this._withCleanupState(this._lastMeasuredWorktrees, minimumAgeDays);
		}

		let measurement = this._measurement;
		if (!measurement || measurement.cancellation.token.isCancellationRequested || measurement.sessionSignature !== measuredSessionSignature) {
			let latestProgress: IWorktreeMeasurementProgress | undefined;
			const progressListeners = new Set<(progress: IWorktreeMeasurementProgress) => void>();
			const cancellation = new CancellationTokenSource(this._measurementCancellation.token);
			measurement = {
				sessionSignature: measuredSessionSignature,
				cancellation,
				consumers: 0,
				promise: this._measureWorktrees(cancellation.token, progress => {
					latestProgress = progress;
					for (const listener of progressListeners) {
						listener(progress);
					}
				}),
				progressListeners,
				getProgress: () => latestProgress,
			};
			this._measurement = measurement;
			measurement.promise.then(
				() => {
					cancellation.dispose();
					if (this._measurement === measurement) {
						this._measurement = undefined;
					}
				},
				() => {
					cancellation.dispose();
					if (this._measurement === measurement) {
						this._measurement = undefined;
					}
				},
			);
		}

		measurement.consumers++;
		if (onProgress) {
			measurement.progressListeners.add(onProgress);
			const progress = measurement.getProgress();
			if (progress) {
				onProgress(progress);
			}
		}
		let worktrees: readonly IMeasuredSessionWorktree[];
		try {
			worktrees = await raceCancellationError(measurement.promise, token);
		} finally {
			if (onProgress) {
				measurement.progressListeners.delete(onProgress);
			}
			if (--measurement.consumers === 0 && token.isCancellationRequested) {
				measurement.cancellation.cancel();
			}
		}
		if (this._getWorktreeSessionSignature(false) !== measuredWorktreeSignature) {
			return this._getMeasuredWorktrees(minimumAgeDays, token, onProgress);
		}
		this._lastMeasuredWorktrees = worktrees;
		this._lastMeasuredSessionSignature = measuredSessionSignature;
		this._lastMeasurementAt = Date.now();
		return this._withCleanupState(worktrees, minimumAgeDays);
	}

	private _withCleanupState(worktrees: readonly IMeasuredSessionWorktree[], minimumAgeDays: number): readonly ISessionWorktree[] {
		const cutoff = Date.now() - minimumAgeDays * DAY_MS;
		return worktrees.filter(isWorktreeCleanupBranchSupported).map(worktree => {
			const cleanupUnavailableReason = this._getCleanupUnavailableReason(worktree);
			if (cleanupUnavailableReason) {
				return { ...worktree, cleanupState: 'unavailable' as const, cleanupUnavailableReason, sizeBytes: undefined, worktreeExists: undefined, isMeasuring: false };
			}
			const states = getWorktreeCleanupSessions(worktree).map(session => this._getCleanupState(session, cutoff));
			const archived = states.every(state => state === 'archived');
			const blocked = states.find(state => state === 'running' || state === 'pinned' || state === 'recent' || state === 'untitled' || state === 'error');
			const active = states.find(state => state === 'active' || state === 'needsInput');
			const hasCurrentExistenceCheck = archived || worktree.sizeBytes === 0 || worktree.measurementFailed === true;
			return {
				...worktree,
				worktreeExists: hasCurrentExistenceCheck ? worktree.worktreeExists : undefined,
				worktreeCheckError: hasCurrentExistenceCheck ? worktree.worktreeCheckError : undefined,
				...(archived ? { sizeBytes: worktree.worktreeExists === false ? 0 : undefined, isMeasuring: false, measurementFailed: false } : {}),
				cleanupState: blocked ?? (archived ? 'archived' : worktree.measurementFailed ? 'unavailable' : active ?? states.find(state => state !== 'archived') ?? 'unavailable'),
			};
		});
	}

	private _getWorktreeSessionSignature(includeActivity = true): string {
		return this.sessionsManagementService.getSessions({ includeHidden: true })
			.flatMap(session => session.workspace.get()?.folders
				.map(folder => folder.gitRepository?.workTreeUri)
				.filter(worktreeUri => worktreeUri !== undefined)
				.map(worktreeUri => includeActivity
					? `${session.sessionId}\0${worktreeUri.toString()}\0${session.updatedAt.get().getTime()}\0${session.status.get()}\0${session.isArchived.get()}\0${this._getCleanupUnavailableReason({ session }) ?? ''}`
					: `${session.sessionId}\0${worktreeUri.toString()}`) ?? [])
			.sort()
			.join('\n');
	}

	private _getCleanupState(session: ISession, cutoff: number): SessionWorktreeCleanupState {
		if (this._isSessionPinned(session)) {
			return 'pinned';
		}
		if (session.isArchived.get()) {
			return 'archived';
		}
		if (session.status.get() === SessionStatus.InProgress) {
			return 'running';
		}
		if (session.status.get() === SessionStatus.NeedsInput) {
			return 'needsInput';
		}
		if (this.sessionHostService.isShown(session.resource)) {
			return 'active';
		}
		if (session.updatedAt.get().getTime() > cutoff) {
			return 'recent';
		}
		if (session.status.get() === SessionStatus.Untitled) {
			return 'untitled';
		}
		if (session.status.get() === SessionStatus.Error) {
			return 'error';
		}
		return 'eligible';
	}

	private async _refreshPinnedSessions(): Promise<void> {
		const pins = await Promise.all(this.userDataProfilesService.profiles.map(profile =>
			this.userDataProfileStorageService.withProfileScopedStorageService(profile, async storage => readSessionPinnedIds(storage))));
		this._pinnedSessionIds = new Set(pins.flat());
	}

	private _isSessionPinned(session: ISession): boolean {
		return this.sessionsListModelService.isSessionPinned(session) || this._pinnedSessionIds.has(session.sessionId)
			|| session.previousIdentities?.some(previous => this._pinnedSessionIds.has(previous.sessionId)) === true;
	}

	private _getCleanupCandidates(worktrees: readonly ISessionWorktree[]): readonly (ISessionWorktreeCleanupCandidate & { readonly sizeBytes: number })[] {
		return worktrees
			.filter((worktree): worktree is ISessionWorktree & { readonly session: ISession; readonly sizeBytes: number } => !!worktree.session && worktree.cleanupState === 'eligible' && worktree.sizeBytes !== undefined && worktree.worktreeExists !== false && !worktree.worktreeCheckError)
			.map(worktree => ({ ...worktree }))
			.sort((a, b) => a.session.updatedAt.get().getTime() - b.session.updatedAt.get().getTime());
	}

	private _createSuggestion(options: { readonly description: string; readonly includeRecent?: boolean }): ISessionWorktreeCleanupSuggestion {
		return {
			description: options.description,
			manage: async () => {
				this.suppressForWindow();
				if (options.includeRecent) {
					await this.commandService.executeCommand(MANAGE_AGENT_SESSION_WORKTREES_COMMAND_ID, 'all');
				} else {
					await this.commandService.executeCommand(MANAGE_AGENT_SESSION_WORKTREES_COMMAND_ID);
				}
			},
			disable: async () => {
				this.suppressForWindow();
				await this.configurationService.updateValue(AGENT_SESSIONS_STORAGE_CLEANUP_SUGGESTION_SETTING, false, ConfigurationTarget.APPLICATION);
			},
			dismiss: () => this.suppressForWindow(),
		};
	}

	suppressForWindow(): void {
		this._dismissed = true;
		this._suggestion.set(undefined, undefined);
	}

	async getWorktrees(minimumAgeDays: number, onUpdate?: (worktrees: readonly ISessionWorktree[], progress?: ISessionWorktreeMeasurementProgress) => void, token = CancellationToken.None, forceRefresh = false): Promise<readonly ISessionWorktree[]> {
		await raceCancellationError(this._refreshPinnedSessions(), token);
		let latestWorktrees: readonly ISessionWorktree[] = this._withCleanupState(this._lastMeasuredWorktrees ?? [], minimumAgeDays);
		let latestProgress: ISessionWorktreeMeasurementProgress | undefined;
		const inventory = this.sessionsManagementService.listManagedWorktrees
			? this._refreshManagedWorktrees(token).then(() => onUpdate?.(this._withUnlinkedWorktrees(latestWorktrees), latestProgress))
			: undefined;
		if (forceRefresh) {
			this._lastMeasurementAt = -Infinity;
		}
		if (onUpdate) {
			const [worktrees] = await Promise.all([this._getMeasuredWorktrees(minimumAgeDays, token, progress => {
				latestWorktrees = this._withCleanupState(progress.worktrees, minimumAgeDays);
				latestProgress = {
					scannedWorktrees: progress.scannedWorktrees,
					totalWorktrees: progress.totalWorktrees,
				};
				onUpdate(this._withUnlinkedWorktrees(latestWorktrees), latestProgress);
			}), inventory]);
			const totalWorktrees = worktrees.reduce((total, worktree) => total + (worktree.session?.isArchived.get() ? 0 : worktree.worktreeCount), 0);
			const combined = this._withUnlinkedWorktrees(worktrees);
			onUpdate(combined, { scannedWorktrees: totalWorktrees, totalWorktrees });
			return combined;
		}
		const measuredSessionSignature = this._getWorktreeSessionSignature();
		if (this._lastMeasuredWorktrees
			&& this._lastMeasuredSessionSignature === measuredSessionSignature
			&& Date.now() - this._lastMeasurementAt < SCAN_CACHE_DURATION_MS
		) {
			await inventory;
			return this._getWorktrees(minimumAgeDays);
		}

		if (!this._foregroundMeasurement) {
			const cancellation = new CancellationTokenSource();
			const foregroundMeasurement = this.progressService.withProgress({
				location: ProgressLocation.Notification,
				title: localize('worktreeCleanup.measuringProgress', "Measuring agent session worktrees..."),
				delay: 300,
				cancellable: true,
			}, async progress => {
				await this._getMeasuredWorktrees(minimumAgeDays, cancellation.token, measurementProgress => {
					progress.report({
						message: localize('worktreeCleanup.measuringProgressCount', "Scanned {0} of {1} worktrees", measurementProgress.scannedWorktrees, measurementProgress.totalWorktrees),
					});
				});
			}, () => cancellation.cancel()).finally(() => cancellation.dispose());
			this._foregroundMeasurement = foregroundMeasurement;
			foregroundMeasurement.then(
				() => {
					if (this._foregroundMeasurement === foregroundMeasurement) {
						this._foregroundMeasurement = undefined;
					}
				},
				() => {
					if (this._foregroundMeasurement === foregroundMeasurement) {
						this._foregroundMeasurement = undefined;
					}
				},
			);
		}
		await Promise.all([this._foregroundMeasurement, inventory]);
		return this._getWorktrees(minimumAgeDays);
	}

	private async _getWorktrees(minimumAgeDays: number, token = CancellationToken.None, onProgress?: (progress: IWorktreeMeasurementProgress) => void): Promise<readonly ISessionWorktree[]> {
		return this._withUnlinkedWorktrees(await this._getMeasuredWorktrees(minimumAgeDays, token, onProgress));
	}

	canForceCleanup(worktree: ISessionWorktree): boolean {
		return !this._getCleanupUnavailableReason(worktree) && isWorktreeCleanupBranchSupported(worktree) && worktree.isListedByHost !== false && worktree.worktreeExists === true && !worktree.isMeasuring && !worktree.worktreeCheckError && !worktree.cleanupStatusError
			&& (worktree.cleanupStatus?.state === 'failed' || worktree.cleanupStatus?.state === 'skipped' || worktree.cleanupStatus?.state === 'inUse')
			&& (worktree.unlinkedWorktree !== undefined || worktree.session.isArchived.get())
			&& this.sessionsManagementService.canForceWorktreeCleanup?.(worktree.session ?? worktree.unlinkedWorktree) === true;
	}

	async forceCleanupWorktrees(worktrees: readonly ISessionWorktree[], onProgress?: (progress: SessionWorktreeCleanupProgress) => void): Promise<boolean> {
		if (worktrees.some(worktree => !this.canForceCleanup(worktree))) {
			throw new Error(localize('worktreeCleanup.forceUnavailable', "This worktree cannot be forcibly removed. Refresh its status and check that its host supports forced cleanup."));
		}
		return this.cleanupWorktrees(worktrees, onProgress, true);
	}

	async cleanupWorktrees(selected: readonly ISessionWorktreeCleanupCandidate[], onProgress?: (progress: SessionWorktreeCleanupProgress) => void, force = false): Promise<boolean> {
		if (selected.length === 0 || this._isSchedulingCleanup.get()) {
			return false;
		}
		this._isSchedulingCleanup.set(true, undefined);
		try {
			return await this._cleanupWorktrees(selected, onProgress, force);
		} finally {
			this._isSchedulingCleanup.set(false, undefined);
		}
	}

	private async _cleanupWorktrees(selected: readonly ISessionWorktreeCleanupCandidate[], onProgress: ((progress: SessionWorktreeCleanupProgress) => void) | undefined, force: boolean): Promise<boolean> {
		const unavailableReason = selected.map(candidate => this._getCleanupUnavailableReason(candidate)).find(reason => reason !== undefined);
		if (unavailableReason) {
			throw new Error(unavailableReason);
		}
		if (selected.some(candidate => !isWorktreeCleanupBranchSupported(candidate))) {
			throw new Error(localize('worktreeCleanup.branchUnavailable', "Only worktrees on agent-managed branches can be cleaned up."));
		}
		if (selected.some(candidate => candidate.isListedByHost === false)) {
			throw new Error(localize('worktreeCleanup.notListed', "This worktree is no longer listed by its host. Refresh the worktree inventory before cleanup."));
		}
		const pending = new Set(this._cleanupOperations.get().filter(operation => operation.state !== 'failed').map(operation => getWorktreeCleanupId(operation.candidate)));
		if (selected.some(candidate => pending.has(getWorktreeCleanupId(candidate)))) {
			throw new Error(localize('worktreeCleanup.alreadyScheduled', "Cleanup is already scheduled for a selected worktree. Refresh its status before trying again."));
		}

		const worktreeCount = selected.reduce((total, candidate) => total + candidate.worktreeCount, 0);
		const hosts = [...new Set(selected.map(candidate => getWorktreeCleanupEnvironment(candidate, this.sessionsProvidersService).label))];
		const detail = force
			? localize('worktreeCleanup.forceDetail', "This permanently deletes the selected worktrees and all uncommitted changes, including ignored and untracked files, without saving them. This cannot be undone. Worktrees will be removed even if another session or chat is using them or their branch changed since they were listed. Those sessions or chats may stop working. Committed changes, branches, and session history are kept.")
			: selected.some(candidate => candidate.unlinkedWorktree)
				? localize('worktreeCleanup.confirm.managedDetail', "Sessions will be marked as done. Changes are saved to their branches; ignored files are deleted. Worktrees without a session have no session history to restore.")
				: localize('worktreeCleanup.confirm.sessionDetail', "Sessions will be marked as done. Changes are saved to their branches; ignored files are deleted. You can restore sessions later.");
		const confirmation = await this.dialogService.confirm({
			message: force
				? worktreeCount === 1
					? localize('worktreeCleanup.forceConfirm', "Forcibly remove {0}?", getWorktreeCleanupTitle(selected[0]))
					: localize('worktreeCleanup.forceConfirmMany', "Forcibly remove {0} worktrees?", worktreeCount)
				: worktreeCount === 1
					? localize('worktreeCleanup.confirm.one', "Clean up 1 worktree?")
					: localize('worktreeCleanup.confirm.many', "Clean up {0} worktrees?", worktreeCount),
			detail: localize('worktreeCleanup.confirm.hosts', "Machines: {0}\n\n{1}", hosts.join(', '), detail),
			primaryButton: force ? localize('worktreeCleanup.forcePrimary', "Force Remove") : localize('worktreeCleanup.confirm.primary', "Clean Up"),
		});
		if (!confirmation.confirmed) {
			return false;
		}

		await this._refreshPinnedSessions();
		if (selected.some(candidate => getWorktreeCleanupSessions(candidate).some(session => this._isSessionPinned(session)))) {
			throw new Error(localize('worktreeCleanup.pinned', "A selected session is pinned in a Velocity profile. Unpin it before cleaning up its worktree."));
		}

		const selectedIds = new Set(selected.map(getWorktreeCleanupId));
		this._cleanupOperations.set([
			...this._cleanupOperations.get().filter(operation => !selectedIds.has(getWorktreeCleanupId(operation.candidate))),
			...selected.map(candidate => ({ candidate, state: 'queued' as const })),
		], undefined);
		onProgress?.({ state: 'started' });
		const failures: string[] = [];
		let failedWorktrees = 0;
		const schedule = async (progress: IProgress<IProgressStep>) => {
			let completedWorktrees = 0;
			for (const candidate of selected) {
				const id = getWorktreeCleanupId(candidate);
				const isCancelled = () => !this._cleanupOperations.get().some(operation => getWorktreeCleanupId(operation.candidate) === id);
				if (isCancelled()) {
					continue;
				}
				try {
					const unavailableReason = this._getCleanupUnavailableReason(candidate);
					if (unavailableReason) {
						throw new Error(unavailableReason);
					}
					const assertNotRunning = () => {
						if (getWorktreeCleanupSessions(candidate).some(session => session.status.get() === SessionStatus.InProgress)) {
							throw new Error(localize('worktreeCleanup.runningSession', "A session is still running. Wait for it to finish before cleaning up its worktree."));
						}
					};
					assertNotRunning();
					if (force && getWorktreeCleanupSessions(candidate).some(session => !session.isArchived.get())) {
						throw new Error(localize('worktreeCleanup.forceNotArchived', "Only sessions marked as done can have their worktrees forcibly removed."));
					}
					if (candidate.unlinkedWorktree) {
						if (!this.sessionsManagementService.cleanupManagedWorktree) {
							throw new Error(localize('worktreeCleanup.managedUnavailable', "This host does not support cleanup of worktrees without a session."));
						}
						this._requestedManagedCleanups.add(getWorktreeCleanupId(candidate));
						await this.sessionsManagementService.cleanupManagedWorktree(candidate.unlinkedWorktree, force || undefined);
						this._unlinkedWorktrees = this._unlinkedWorktrees.map(worktree => getWorktreeCleanupId(worktree) === getWorktreeCleanupId(candidate)
							? { ...worktree, cleanupStatus: { state: 'pending' } } : worktree);
					} else {
						const sessions = getWorktreeCleanupSessions(candidate);
						const alreadyArchived = sessions.every(session => session.isArchived.get());
						for (const session of sessions) {
							if (isCancelled()) {
								break;
							}
							await this.sessionsManagementService.prepareSessionWorktreeCleanup(session);
						}
						for (const session of sessions) {
							if (isCancelled()) {
								break;
							}
							if (!session.isArchived.get()) {
								assertNotRunning();
								await this.sessionsManagementService.archiveSession(session);
							}
						}
						if (!isCancelled() && this.sessionsManagementService.sessionWorktreeCleanup) {
							for (const session of sessions) {
								if (isCancelled()) {
									break;
								}
								const result = await this.sessionsManagementService.sessionWorktreeCleanup(session, true, force || undefined);
								if (!result || (!force && result.state === 'unknown' && await this.sessionsManagementService.sessionWorktreeExists?.(session) !== false)) {
									throw new Error(localize('worktreeCleanup.notScheduled', "Worktree cleanup was not confirmed. Refresh the inventory and try again."));
								}
								this._lastMeasuredWorktrees = this._lastMeasuredWorktrees?.map(worktree => getWorktreeCleanupId(worktree) === getWorktreeCleanupId(candidate)
									? { ...worktree, cleanupStatus: result, cleanupStatusError: undefined }
									: worktree);
							}
						} else if (alreadyArchived) {
							throw new Error(localize('worktreeCleanup.retryUnavailable', "Retrying worktree cleanup is unavailable for this session."));
						}
					}
				} catch (error) {
					const message = getErrorMessage(error);
					this.logService.warn('[SessionWorktreeCleanupService] Failed to schedule worktree cleanup', error);
					if (isCancelled()) {
						continue;
					}
					failures.push(localize('worktreeCleanup.sessionFailure', "{0}: {1}", getWorktreeCleanupTitle(candidate), message));
					failedWorktrees += candidate.worktreeCount;
					this._updateCleanupOperation(candidate, 'failed', message);
					onProgress?.({ state: 'failed', candidate, message });
					continue;
				}
				if (isCancelled()) {
					continue;
				}
				this._updateCleanupOperation(candidate, 'pending');
				onProgress?.({ state: 'scheduled', candidate });
				completedWorktrees += candidate.worktreeCount;
				progress.report({
					increment: candidate.worktreeCount,
					message: localize('worktreeCleanup.cleaningProgress', "{0} of {1} worktrees scheduled", completedWorktrees, worktreeCount),
				});
			}
		};
		if (onProgress) {
			await schedule(Progress.None);
		} else {
			await this.progressService.withProgress({
				location: ProgressLocation.Notification,
				title: localize('worktreeCleanup.cleaning', "Scheduling worktree cleanup..."),
				total: worktreeCount,
				delay: 300,
			}, schedule);
		}
		this._lastScanAt = 0;
		if (failures.length > 0) {
			throw new Error(localize('worktreeCleanup.schedulingFailed', "Couldn't schedule cleanup for {0} worktrees.\n{1}", failedWorktrees, failures.join('\n')));
		}
		if (!onProgress) {
			const message = worktreeCount === 1
				? localize('worktreeCleanup.archived.one', "Started cleanup for 1 worktree.")
				: localize('worktreeCleanup.archived.many', "Started cleanup for {0} worktrees.", worktreeCount);
			status(message);
		}
		return true;
	}

	private _updateCleanupOperation(candidate: ISessionWorktreeCleanupCandidate, state: ISessionWorktreeCleanupOperation['state'], message?: string): void {
		const id = getWorktreeCleanupId(candidate);
		this._cleanupOperations.set(this._cleanupOperations.get().map(operation => getWorktreeCleanupId(operation.candidate) === id
			? { candidate, state, message } : operation), undefined);
	}

	private _isEnabled(): boolean {
		return this.configurationService.getValue<boolean>(AGENT_SESSIONS_STORAGE_CLEANUP_SUGGESTION_SETTING) === true;
	}

	private _getCleanupUnavailableReason(owner: WorktreeCleanupOwner): string | undefined {
		if (getWorktreeCleanupHosts(owner).length && (owner.unlinkedWorktree
			? this.sessionsManagementService.canCleanupWorktree?.(owner.unlinkedWorktree) !== true
			: getWorktreeCleanupSessions(owner).some(session => this.sessionsManagementService.canCleanupWorktree?.(session) !== true))) {
			return localize('worktreeCleanup.remoteUnavailable', "Remote worktree cleanup requires a connected host with cleanup support. Connect or update the host, then refresh.");
		}
		return undefined;
	}
}

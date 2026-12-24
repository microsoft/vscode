/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { equals } from '../../../../../base/common/objects.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ChatSessionStatus as AgentSessionStatus } from '../../common/chatSessionsService.js';
import type { IAgentSessionsFilterExcludes } from './agentSessionsViewer.js';

export const DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES: IAgentSessionsFilterExcludes = Object.freeze({
	providers: [] as const,
	states: [] as const,
	archived: true as const /* archived are never excluded but toggle between expanded and collapsed */,
	read: false as const,
	automation: true as const,
	repositoryGroupCapped: true as const /* when true, repo groups are capped at a limit with a "show more" item */,
});

const FILTER_STORAGE_KEY = 'agentSessions.filterExcludes.agentsessionsviewerfiltersubmenu';
const LEGACY_PREVIOUS_FILTER_STORAGE_KEY = 'agentSessions.filterExcludes.previousUserFilter';

export type AgentSessionsBadgeFilter = 'unread' | 'inProgress' | 'needsInput';

const BADGE_FILTER_EXCLUDES: Record<AgentSessionsBadgeFilter, Pick<IAgentSessionsFilterExcludes, 'states' | 'archived' | 'read'>> = {
	unread: { states: [], archived: true, read: true },
	inProgress: { states: [AgentSessionStatus.Completed, AgentSessionStatus.Failed, AgentSessionStatus.NeedsInput], archived: true, read: false },
	needsInput: { states: [AgentSessionStatus.Completed, AgentSessionStatus.Failed, AgentSessionStatus.InProgress], archived: true, read: false },
};

interface IStoredAgentSessionsFilter {
	readonly excludes: IAgentSessionsFilterExcludes;
	readonly isUserFilter: boolean;
	readonly legacyBadgeFilter: AgentSessionsBadgeFilter | undefined;
	readonly isLegacyDefaultBadgeFilter: boolean;
}

export interface IAgentSessionsFilterService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	readonly badgeFilter: AgentSessionsBadgeFilter | undefined;
	getExcludes(): IAgentSessionsFilterExcludes;
	setBadgeFilter(filter: AgentSessionsBadgeFilter | undefined): void;
	/** Clears an empty badge category without changing saved preferences. */
	clearBadgeFilter(): void;
	updateExcludes(changes: Partial<IAgentSessionsFilterExcludes>): void;
	reset(): void;
}

export const IAgentSessionsFilterService = createDecorator<IAgentSessionsFilterService>('agentSessionsFilterService');

/** Shares filter state within a workbench window and keeps badge filters out of profile storage. */
export class AgentSessionsFilterService extends Disposable implements IAgentSessionsFilterService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private userExcludes: IAgentSessionsFilterExcludes;
	private storingExcludes = false;
	private unconfirmedLegacyBadge = false;
	private _badgeFilter: AgentSessionsBadgeFilter | undefined;
	get badgeFilter(): AgentSessionsBadgeFilter | undefined { return this._badgeFilter; }

	constructor(@IStorageService private readonly storageService: IStorageService) {
		super();
		const stored = this.readStoredExcludes(FILTER_STORAGE_KEY);
		this.userExcludes = stored?.excludes ?? DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES;
		if (stored) {
			this.restoreLegacyUserExcludes(stored);
		}

		this._register(this.storageService.onDidChangeValue(StorageScope.PROFILE, FILTER_STORAGE_KEY, this._store)(() => {
			if (!this.storingExcludes) {
				this.unconfirmedLegacyBadge = false;
				this.userExcludes = this.readStoredExcludes(FILTER_STORAGE_KEY)?.excludes ?? DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES;
				this._onDidChange.fire();
			}
		}));
	}

	private readStoredExcludes(key: string): IStoredAgentSessionsFilter | undefined {
		const raw = this.storageService.get(key, StorageScope.PROFILE);
		if (raw) {
			try {
				const stored = JSON.parse(raw) as Partial<IAgentSessionsFilterExcludes> & { readonly userFilter?: boolean };
				const excludes: IAgentSessionsFilterExcludes = {
					providers: Array.isArray(stored.providers) ? stored.providers : DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES.providers,
					states: Array.isArray(stored.states) ? stored.states : DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES.states,
					archived: stored.archived ?? DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES.archived,
					read: stored.read ?? DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES.read,
					automation: stored.automation ?? DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES.automation,
					repositoryGroupCapped: stored.repositoryGroupCapped ?? DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES.repositoryGroupCapped,
					...(typeof stored.worktree === 'string' ? { worktree: stored.worktree } : {}),
				};
				const legacyBadgeFilter = (['unread', 'inProgress', 'needsInput'] as const).find(filter => {
					const badgeExcludes = BADGE_FILTER_EXCLUDES[filter];
					return excludes.archived === badgeExcludes.archived && excludes.read === badgeExcludes.read
						&& excludes.worktree === undefined && equals(excludes.states, badgeExcludes.states);
				});
				return {
					excludes,
					isUserFilter: stored.userFilter === true,
					legacyBadgeFilter,
					isLegacyDefaultBadgeFilter: legacyBadgeFilter !== undefined
						&& equals(stored, { ...DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES, ...BADGE_FILTER_EXCLUDES[legacyBadgeFilter] }),
				};
			} catch {
				// Use the default excludes when stored data is invalid.
			}
		}
		return undefined;
	}

	private restoreLegacyUserExcludes(stored: IStoredAgentSessionsFilter): void {
		const previous = this.readStoredExcludes(LEGACY_PREVIOUS_FILTER_STORAGE_KEY);
		if (!stored.isUserFilter && stored.legacyBadgeFilter) {
			if (previous) {
				this.storeExcludes(previous.excludes);
			} else if (stored.isLegacyDefaultBadgeFilter) {
				// Without a backup, the exact legacy default badge value is indistinguishable from
				// a manual status selection. Keep it visible as a local badge, but leave the stored
				// value intact until the user explicitly changes the badge or their preferences.
				this._badgeFilter = stored.legacyBadgeFilter;
				this.userExcludes = DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES;
				this.unconfirmedLegacyBadge = true;
			}
		}
		if (previous) {
			this.storageService.remove(LEGACY_PREVIOUS_FILTER_STORAGE_KEY, StorageScope.PROFILE);
		}
	}

	getExcludes(): IAgentSessionsFilterExcludes {
		return this._badgeFilter ? { ...this.userExcludes, ...BADGE_FILTER_EXCLUDES[this._badgeFilter] } : this.userExcludes;
	}

	setBadgeFilter(filter: AgentSessionsBadgeFilter | undefined): void {
		if (this._badgeFilter !== filter) {
			this._badgeFilter = filter;
			if (this.unconfirmedLegacyBadge) {
				this.storeExcludes(this.userExcludes);
			} else {
				this._onDidChange.fire();
			}
		}
	}

	clearBadgeFilter(): void {
		if (this._badgeFilter !== undefined) {
			this._badgeFilter = undefined;
			this._onDidChange.fire();
		}
	}

	updateExcludes(changes: Partial<IAgentSessionsFilterExcludes>): void {
		// A manual status selection replaces the temporary badge selection. Other preferences
		// can be edited without persisting the badge's status exclusions.
		let excludes = this.userExcludes;
		if (this._badgeFilter && (changes.states !== undefined || changes.read !== undefined || changes.archived !== undefined)) {
			excludes = this.getExcludes();
			this._badgeFilter = undefined;
		}

		const { worktree, ...updatedExcludes } = { ...excludes, ...changes };
		this.storeExcludes(worktree === undefined ? updatedExcludes : { ...updatedExcludes, worktree });
	}

	reset(): void {
		this._badgeFilter = undefined;
		this.storeExcludes(DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES);
	}

	private storeExcludes(excludes: IAgentSessionsFilterExcludes): void {
		this.userExcludes = excludes;
		this.unconfirmedLegacyBadge = false;
		this.storingExcludes = true;
		try {
			if (equals(excludes, DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES)) {
				this.storageService.remove(FILTER_STORAGE_KEY, StorageScope.PROFILE);
			} else {
				// Mark explicit user selections so a later window never mistakes one for a legacy badge.
				this.storageService.store(FILTER_STORAGE_KEY, JSON.stringify({ ...excludes, userFilter: true }), StorageScope.PROFILE, StorageTarget.USER);
			}
		} finally {
			this.storingExcludes = false;
		}
		this._onDidChange.fire();
	}
}

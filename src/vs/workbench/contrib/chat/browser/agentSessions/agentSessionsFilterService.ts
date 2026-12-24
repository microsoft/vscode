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

export interface IAgentSessionsFilterService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	readonly badgeFilter: AgentSessionsBadgeFilter | undefined;
	getExcludes(): IAgentSessionsFilterExcludes;
	setBadgeFilter(filter: AgentSessionsBadgeFilter | undefined): void;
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
	private _badgeFilter: AgentSessionsBadgeFilter | undefined;
	get badgeFilter(): AgentSessionsBadgeFilter | undefined { return this._badgeFilter; }

	constructor(@IStorageService private readonly storageService: IStorageService) {
		super();
		this.userExcludes = this.readStoredExcludes(FILTER_STORAGE_KEY) ?? DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES;
		this.restoreLegacyUserExcludes();

		this._register(this.storageService.onDidChangeValue(StorageScope.PROFILE, FILTER_STORAGE_KEY, this._store)(() => {
			if (!this.storingExcludes) {
				this.userExcludes = this.readStoredExcludes(FILTER_STORAGE_KEY) ?? DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES;
				this._onDidChange.fire();
			}
		}));
	}

	private readStoredExcludes(key: string): IAgentSessionsFilterExcludes | undefined {
		const raw = this.storageService.get(key, StorageScope.PROFILE);
		if (raw) {
			try {
				const stored = JSON.parse(raw) as Partial<IAgentSessionsFilterExcludes>;
				return {
					providers: Array.isArray(stored.providers) ? stored.providers : DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES.providers,
					states: Array.isArray(stored.states) ? stored.states : DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES.states,
					archived: stored.archived ?? DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES.archived,
					read: stored.read ?? DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES.read,
					automation: stored.automation ?? DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES.automation,
					repositoryGroupCapped: stored.repositoryGroupCapped ?? DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES.repositoryGroupCapped,
					...(typeof stored.worktree === 'string' ? { worktree: stored.worktree } : {}),
				};
			} catch {
				// Use the default excludes when stored data is invalid.
			}
		}
		return undefined;
	}

	private restoreLegacyUserExcludes(): void {
		const previousExcludes = this.readStoredExcludes(LEGACY_PREVIOUS_FILTER_STORAGE_KEY);
		if (!previousExcludes) {
			return;
		}

		// Older builds persisted the temporary badge filter and saved the user's filter separately.
		// Restore the saved filter when the persisted status still matches a badge selection.
		const { states, read } = this.userExcludes;
		const isBadgeFilter = (read && states.length === 0)
			|| (!read && states.length === 3 && states.includes(AgentSessionStatus.Completed) && states.includes(AgentSessionStatus.Failed)
				&& (states.includes(AgentSessionStatus.InProgress) || states.includes(AgentSessionStatus.NeedsInput)));
		if (isBadgeFilter) {
			this.storeExcludes(previousExcludes);
		}
		this.storageService.remove(LEGACY_PREVIOUS_FILTER_STORAGE_KEY, StorageScope.PROFILE);
	}

	getExcludes(): IAgentSessionsFilterExcludes {
		switch (this._badgeFilter) {
			case 'unread':
				return { ...this.userExcludes, states: [], archived: true, read: true };
			case 'inProgress':
				return { ...this.userExcludes, states: [AgentSessionStatus.Completed, AgentSessionStatus.Failed, AgentSessionStatus.NeedsInput], archived: true, read: false };
			case 'needsInput':
				return { ...this.userExcludes, states: [AgentSessionStatus.Completed, AgentSessionStatus.Failed, AgentSessionStatus.InProgress], archived: true, read: false };
			default:
				return this.userExcludes;
		}
	}

	setBadgeFilter(filter: AgentSessionsBadgeFilter | undefined): void {
		if (this._badgeFilter !== filter) {
			this._badgeFilter = filter;
			this._onDidChange.fire();
		}
	}

	updateExcludes(changes: Partial<IAgentSessionsFilterExcludes>): void {
		// A manual status selection replaces the temporary badge selection. Other preferences
		// can be edited without persisting the badge's status exclusions.
		if (this._badgeFilter && (changes.states !== undefined || changes.read !== undefined || changes.archived !== undefined)) {
			this._badgeFilter = undefined;
		}

		const { worktree, ...updatedExcludes } = { ...this.userExcludes, ...changes };
		this.storeExcludes(worktree === undefined ? updatedExcludes : { ...updatedExcludes, worktree });
	}

	reset(): void {
		this._badgeFilter = undefined;
		this.storeExcludes(DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES);
	}

	private storeExcludes(excludes: IAgentSessionsFilterExcludes): void {
		this.userExcludes = excludes;
		this.storingExcludes = true;
		try {
			if (equals(excludes, DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES)) {
				this.storageService.remove(FILTER_STORAGE_KEY, StorageScope.PROFILE);
			} else {
				this.storageService.store(FILTER_STORAGE_KEY, JSON.stringify(excludes), StorageScope.PROFILE, StorageTarget.USER);
			}
		} finally {
			this.storingExcludes = false;
		}
		this._onDidChange.fire();
	}
}

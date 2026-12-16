/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { getGitHubRepositoryId } from '../../../../../platform/github/common/githubUrls.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { getGitHubRepositoryOfUrl, ISession } from '../../../../services/sessions/common/session.js';
import { ISessionSectionOrderService } from '../../../../services/sessions/browser/sessionSectionOrderService.js';
import { ISessionGroupsService } from '../sessionGroupsService.js';
import { getRepositorySectionId, REPOSITORY_SECTION_PREFIX } from './sessionsListHelpers.js';

const SECTION_COLLAPSE_STATE_KEY = 'sessionsListControl.sectionCollapseState';
const SESSION_COLLAPSE_STATE_KEY = 'sessionsListControl.sessionCollapseState';
/**
 * The user's last show more/show less choice per capped workspace section and
 * custom group: `true` lists every session, `false` caps the section.
 */
const SESSION_GROUP_EXPANSION_STATE_KEY = 'sessionsListControl.sessionGroupExpansionState';
/** Set once {@link migrateCloudSandboxRepositorySections} has run. */
const CLOUD_SANDBOX_REPOSITORY_SECTIONS_MIGRATED_KEY = 'sessionsListControl.cloudSandboxRepositorySectionsMigrated';

/**
 * Persists section collapse state, session collapse state, and group show more/show less state
 * for the sessions list.
 */
export class SessionsListStateStorage {
	private readonly _collapsedSessionResources: Set<string>;

	constructor(
		private readonly storageService: IStorageService,
		private readonly getHeaderStateAliases: (sectionId: string) => readonly string[],
	) {
		this._collapsedSessionResources = this.loadCollapsedSessionResources();
	}

	get collapsedSessionResources(): ReadonlySet<string> {
		return this._collapsedSessionResources;
	}

	// -- Section collapse persistence --

	getSavedCollapseState(sectionId: string, legacySectionId?: string): boolean | undefined {
		const raw = this.storageService.get(SECTION_COLLAPSE_STATE_KEY, StorageScope.PROFILE);
		if (raw) {
			try {
				const state: Record<string, boolean> = JSON.parse(raw);
				if (typeof state[sectionId] === 'boolean') {
					return state[sectionId];
				}
				if (legacySectionId && typeof state[legacySectionId] === 'boolean') {
					const collapsed = state[legacySectionId];
					delete state[legacySectionId];
					state[sectionId] = collapsed;
					this.storageService.store(SECTION_COLLAPSE_STATE_KEY, JSON.stringify(state), StorageScope.PROFILE, StorageTarget.USER);
					return collapsed;
				}
			} catch {
				// ignore corrupt data
			}
		}
		return undefined;
	}

	readSectionCollapseState(): Record<string, boolean> {
		const raw = this.storageService.get(SECTION_COLLAPSE_STATE_KEY, StorageScope.PROFILE);
		if (raw) {
			try {
				const parsed = JSON.parse(raw);
				if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
					return parsed;
				}
			} catch {
				// ignore corrupt data
			}
		}
		return {};
	}

	writeSectionCollapseState(state: Record<string, boolean>): void {
		if (Object.keys(state).length === 0) {
			this.storageService.remove(SECTION_COLLAPSE_STATE_KEY, StorageScope.PROFILE);
		} else {
			this.storageService.store(SECTION_COLLAPSE_STATE_KEY, JSON.stringify(state), StorageScope.PROFILE, StorageTarget.USER);
		}
	}

	saveSectionCollapseState(sectionId: string, collapsed: boolean): void {
		const state = this.readSectionCollapseState();
		state[sectionId] = collapsed;
		// The section's own state replaces one under a former key, such as from before its workspace file was renamed
		for (const alias of this.getHeaderStateAliases(sectionId)) {
			delete state[alias];
		}
		this.writeSectionCollapseState(state);
	}

	saveBulkCollapseState(sectionIds: Iterable<string>, collapsed: boolean): void {
		// Merge so that sections and groups the tree does not currently render keep their state.
		const state = this.readSectionCollapseState();
		for (const sectionId of sectionIds) {
			state[sectionId] = collapsed;
		}
		this.writeSectionCollapseState(state);
	}

	// -- Session collapse persistence --

	private loadCollapsedSessionResources(): Set<string> {
		const raw = this.storageService.get(SESSION_COLLAPSE_STATE_KEY, StorageScope.PROFILE);
		if (raw) {
			try {
				const resources = JSON.parse(raw);
				if (Array.isArray(resources)) {
					return new Set(resources.filter(resource => typeof resource === 'string'));
				}
			} catch {
				// Ignore corrupt persisted state.
			}
		}
		return new Set();
	}

	saveSessionCollapseState(session: Pick<ISession, 'resource'>, collapsed: boolean): void {
		const resource = session.resource.toString();
		const changed = collapsed
			? !this._collapsedSessionResources.has(resource)
			: this._collapsedSessionResources.delete(resource);
		if (!changed) {
			return;
		}
		if (collapsed) {
			this._collapsedSessionResources.add(resource);
		}
		if (this._collapsedSessionResources.size === 0) {
			this.storageService.remove(SESSION_COLLAPSE_STATE_KEY, StorageScope.PROFILE);
		} else {
			this.storageService.store(SESSION_COLLAPSE_STATE_KEY, JSON.stringify([...this._collapsedSessionResources]), StorageScope.PROFILE, StorageTarget.USER);
		}
	}

	// -- Session group show more/show less persistence --

	loadSessionGroupExpansion(): Map<string, boolean> {
		const raw = this.storageService.get(SESSION_GROUP_EXPANSION_STATE_KEY, StorageScope.PROFILE);
		if (raw) {
			try {
				const state = JSON.parse(raw);
				if (typeof state === 'object' && state !== null && !Array.isArray(state)) {
					return new Map(Object.entries(state).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'));
				}
			} catch {
				// Ignore corrupt persisted state.
			}
		}
		return new Map();
	}

	/** Records the choice by merging into the stored state, so choices saved by other windows are kept. */
	saveSessionGroupExpanded(stateId: string, expanded: boolean): void {
		const state = this.loadSessionGroupExpansion();
		state.set(stateId, expanded);
		this.storeSessionGroupExpansion(state);
	}

	storeSessionGroupExpansion(state: ReadonlyMap<string, boolean>): void {
		if (state.size === 0) {
			this.storageService.remove(SESSION_GROUP_EXPANSION_STATE_KEY, StorageScope.PROFILE);
		} else {
			this.storageService.store(SESSION_GROUP_EXPANSION_STATE_KEY, JSON.stringify(Object.fromEntries(state)), StorageScope.PROFILE, StorageTarget.USER);
		}
	}
}

// -- One-time state migration & section state adoption --

/**
 * Repository grouping showed cloud sandbox sessions in their workspace section until they joined
 * their repository's section. Once ever, this gives each such repository section the list state
 * recorded for that workspace section, unless the repository section has its own: its custom
 * group and position there, top-level position, icon and color, collapse state, and show
 * more/show less choice. Nothing is removed, as Workspace grouping still shows the workspace section.
 *
 * A Copilot cloud session's workspace section is named `<owner>/<repo>` like a cloud sandbox
 * session's, so state keyed by that name (position, icon and color) is adopted only for
 * repositories that state keyed unambiguously shows had cloud sandbox sessions: a custom group
 * placement in Repository grouping, or a collapse or show more/show less choice keyed by an
 * `https://github.com/<owner>/<repo>` workspace, which Copilot cloud sessions never have.
 */
// TODO@benibenj Remove after 2027-01-26, once profiles have run it.
export function migrateCloudSandboxRepositorySections(storageService: IStorageService, sessionGroupsService: ISessionGroupsService, sessionSectionOrderService: ISessionSectionOrderService): void {
	if (storageService.getBoolean(CLOUD_SANDBOX_REPOSITORY_SECTIONS_MIGRATED_KEY, StorageScope.PROFILE, false)) {
		return;
	}
	try {
		// Workspace section ids, by the id of the repository section that adopts their state.
		const workspaceSectionIds = new Map<string, Set<string>>();
		const addWorkspaceSection = (repositorySectionId: string, workspaceSectionId: string) => {
			let ids = workspaceSectionIds.get(repositorySectionId);
			if (!ids) {
				ids = new Set();
				workspaceSectionIds.set(repositorySectionId, ids);
			}
			ids.add(workspaceSectionId);
		};

		for (const key of [SECTION_COLLAPSE_STATE_KEY, SESSION_GROUP_EXPANSION_STATE_KEY]) {
			const state = readStoredBooleans(storageService, key);
			let changed = false;
			for (const [stateId, value] of Object.entries(state)) {
				const repository = stateId.startsWith('workspace:https:') ? getGitHubRepositoryOfUrl(URI.parse(stateId.slice('workspace:'.length))) : undefined;
				if (!repository) {
					continue;
				}
				const repositorySectionId = getRepositorySectionId({ owner: repository.owner, name: repository.repo });
				// A cloud sandbox session's workspace section is named after the repository it names by URL.
				addWorkspaceSection(repositorySectionId, `workspace:${repository.owner}/${repository.repo}`);
				if (state[repositorySectionId] === undefined) {
					state[repositorySectionId] = value;
					changed = true;
				}
			}
			if (changed) {
				storageService.store(key, JSON.stringify(state), StorageScope.PROFILE, StorageTarget.USER);
			}
		}

		// Repository grouping placed a workspace section without a repository under `repository:workspace:<name>`.
		const placements: { readonly key: string; readonly groupId: string; readonly repositorySectionId: string }[] = [];
		for (const group of sessionGroupsService.getGroups()) {
			for (const key of sessionGroupsService.getSectionIdsInGroup(group.id)) {
				if (!key.startsWith(`${REPOSITORY_SECTION_PREFIX}workspace:`)) {
					continue;
				}
				const workspaceSectionId = key.slice(REPOSITORY_SECTION_PREFIX.length);
				const [owner, name] = getGitHubRepositoryId(workspaceSectionId.slice('workspace:'.length))?.split('/') ?? [];
				if (owner && name) {
					const repositorySectionId = getRepositorySectionId({ owner, name });
					addWorkspaceSection(repositorySectionId, workspaceSectionId);
					placements.push({ key, groupId: group.id, repositorySectionId });
				}
			}
		}
		for (const { key, groupId, repositorySectionId } of placements) {
			// A promoted section was placed at the top level by the user, which `getGroupOfSection` does not record.
			if (sessionGroupsService.getGroupOfSection(repositorySectionId) === undefined && !sessionSectionOrderService.isPromoted(repositorySectionId)) {
				sessionGroupsService.moveSection(repositorySectionId, groupId, { siblingId: key, position: 'after' });
			}
		}

		for (const [repositorySectionId, ids] of workspaceSectionIds) {
			for (const workspaceSectionId of ids) {
				sessionSectionOrderService.adoptPosition(workspaceSectionId, repositorySectionId);
				const appearance = sessionGroupsService.getSectionAppearance(workspaceSectionId);
				if (appearance && !sessionGroupsService.getSectionAppearance(repositorySectionId)) {
					sessionGroupsService.setSectionIcon(repositorySectionId, appearance.icon);
					sessionGroupsService.setSectionColor(repositorySectionId, appearance.color);
				}
			}
		}
	} finally {
		storageService.store(CLOUD_SANDBOX_REPOSITORY_SECTIONS_MIGRATED_KEY, true, StorageScope.PROFILE, StorageTarget.MACHINE);
	}
}

/**
 * Gives a section's collapse and show more state to its new id, such as the section a workspace lists under by name after
 * the workspace was renamed, unless the new id has a state of its own. The former id keeps its state with `keepFormer`.
 */
export function adoptSectionState(storageService: IStorageService, formerId: string, id: string, keepFormer: boolean): void {
	for (const key of [SECTION_COLLAPSE_STATE_KEY, SESSION_GROUP_EXPANSION_STATE_KEY]) {
		const state = readStoredBooleans(storageService, key);
		const value = state[formerId];
		if (value === undefined || (keepFormer && state[id] !== undefined)) {
			continue;
		}
		state[id] ??= value;
		if (!keepFormer) {
			delete state[formerId];
		}
		storageService.store(key, JSON.stringify(state), StorageScope.PROFILE, StorageTarget.USER);
	}
}

/** A stored JSON record of booleans, without its other values. */
function readStoredBooleans(storageService: IStorageService, key: string): Record<string, boolean> {
	try {
		const parsed = JSON.parse(storageService.get(key, StorageScope.PROFILE) ?? '{}');
		if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
			return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'));
		}
	} catch {
		// Ignore corrupt persisted state.
	}
	return {};
}

/** Migrates persisted sessions list state at startup, before the list restores it. */
export class SessionsListStateMigrationContribution implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionsListStateMigration';

	constructor(
		@IStorageService storageService: IStorageService,
		@ISessionGroupsService sessionGroupsService: ISessionGroupsService,
		@ISessionSectionOrderService sessionSectionOrderService: ISessionSectionOrderService,
	) {
		migrateCloudSandboxRepositorySections(storageService, sessionGroupsService, sessionSectionOrderService);
	}
}

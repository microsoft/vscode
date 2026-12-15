/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { equals } from '../../../../base/common/arrays.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { getOrSet } from '../../../../base/common/map.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { normalizeHexColor } from '../../../common/appearanceCustomization/appearanceValue.js';
import { ISession, isSessionArchiveConfirmed } from '../../../services/sessions/common/session.js';
import { IMigratedSessionsListState, onDidChangeMachineSessionsListStateExternally, readMachineSessionsListState, storeMachineSessionsListState } from '../../../services/sessions/common/sessionsListStorage.js';
import { ISessionsManagementService } from '../common/sessionsManagement.js';
import { ISessionSectionOrderService, ISessionSectionPositions, resolveSectionOrder, restoreSectionOrderPositions, spliceSectionOrder } from '../../../services/sessions/browser/sessionSectionOrderService.js';

/** Local appearance overrides for custom groups and grouping sections. */
export interface ISessionGroupAppearance {
	/** Registered icon id or literal emoji. */
	readonly icon?: string;
	/** Color applied to the group icon and name: a theme color id or a custom `#rrggbb`. With an emoji icon it tints only the name. */
	readonly color?: string;
}

function normalizeAppearancePatch(patch: ISessionGroupAppearance): ISessionGroupAppearance {
	return {
		...(Object.hasOwn(patch, 'icon') ? { icon: patch.icon } : {}),
		...(Object.hasOwn(patch, 'color') ? { color: patch.color === undefined ? undefined : normalizeHexColor(patch.color) ?? patch.color } : {}),
	};
}

/** A user-created sessions group; membership is tracked separately by {@link ISessionGroupsService}. */
export interface ISessionGroup extends ISessionGroupAppearance {
	/** Stable identifier (uuid). */
	readonly id: string;
	/** User-provided display name. */
	readonly name: string;
	/** Creation timestamp (ms). Used as the default order (newest first). */
	readonly createdAt: number;
	/**
	 * The group this group is nested in, or `undefined` for a top-level group.
	 * Always an existing group other than the group itself or one of its subgroups.
	 */
	readonly parentId?: string;
}

export interface ISessionGroupsChangeEvent {
	/** Groups added, removed, renamed, moved or reordered. */
	readonly groupsChanged: boolean;
	/** Session ids whose group membership changed. */
	readonly membershipChanged: ReadonlySet<string>;
	/** Whether the change is another window's, which this window took from the storage they share. */
	readonly external?: boolean;
}

/** Groups and memberships removed by {@link ISessionGroupsService.deleteGroup}, which {@link ISessionGroupsService.restoreGroups} brings back. */
export interface IDeletedSessionGroups {
	/** The deleted group and its subgroups, each parent before its subgroups. */
	readonly groups: readonly ISessionGroup[];
	/** The deleted groups' sessions, mapped to the group each belonged to. */
	readonly membership: ReadonlyMap<string, string>;
	/** Grouping sections mapped to their deleted parent groups. */
	readonly sectionMembership: ReadonlyMap<string, string>;
	/** The child order of the deleted group's parent and of each deleted group. */
	readonly childOrders: ReadonlyMap<string, readonly string[]>;
	/** The deleted group's manual position among the sessions list's top-level headers. */
	readonly topLevelPosition: ISessionSectionPositions;
}

/** Where a moved child lands among its new parent's groups and grouping sections. */
export interface ISessionGroupPlacement {
	/** A subgroup id or grouping-section id of the new parent. */
	readonly siblingId: string;
	readonly position: 'before' | 'after';
}

const SESSION_GROUP_SECTION_PREFIX = 'group:';

/** The identity of a group's header in the sessions list, under which the list persists the header's state and the section order stores a top-level group's position. */
export function getSessionGroupSectionId(groupId: string): string {
	return SESSION_GROUP_SECTION_PREFIX + groupId;
}

/** The group whose header has the section id, or `undefined` for other sections. */
export function getSessionGroupIdOfSection(sectionId: string): string | undefined {
	return sectionId.startsWith(SESSION_GROUP_SECTION_PREFIX) ? sectionId.slice(SESSION_GROUP_SECTION_PREFIX.length) : undefined;
}

/**
 * The hierarchy that the {@link ISessionGroup.parentId}s of some groups describe.
 * A group whose parent is not among them counts as a top-level group.
 */
export class SessionGroupTree {

	private readonly groupsById = new Map<string, ISessionGroup>();
	private readonly subgroupsByParentId = new Map<string | undefined, readonly ISessionGroup[]>();

	/**
	 * @param orderSubgroups Puts the subgroups of the group `parentId`, or the
	 * top-level groups when it is `undefined`, into their user-managed order.
	 * They are given newest first, which is also the default order.
	 */
	constructor(groups: Iterable<ISessionGroup>, orderSubgroups: (subgroups: readonly ISessionGroup[], parentId: string | undefined) => readonly ISessionGroup[] = subgroups => subgroups) {
		for (const group of groups) {
			this.groupsById.set(group.id, group);
		}
		const subgroupsByParentId = new Map<string | undefined, ISessionGroup[]>();
		for (const group of this.groupsById.values()) {
			const parentId = group.parentId !== undefined && this.groupsById.has(group.parentId) ? group.parentId : undefined;
			let subgroups = subgroupsByParentId.get(parentId);
			if (!subgroups) {
				subgroups = [];
				subgroupsByParentId.set(parentId, subgroups);
			}
			subgroups.push(group);
		}
		for (const [parentId, subgroups] of subgroupsByParentId) {
			this.subgroupsByParentId.set(parentId, orderSubgroups(subgroups.sort((a, b) => b.createdAt - a.createdAt), parentId));
		}
	}

	/** The groups nested directly in `parentId`, or the top-level groups when it is `undefined`, in their user-managed order. */
	getSubgroups(parentId: string | undefined): readonly ISessionGroup[] {
		return this.subgroupsByParentId.get(parentId) ?? [];
	}

	/** The group and its ancestors, from its top-level group down to the group itself, or `[]` when the group is unknown. */
	getPath(groupId: string): ISessionGroup[] {
		const path: ISessionGroup[] = [];
		const visited = new Set<string>();
		let group = this.groupsById.get(groupId);
		while (group && !visited.has(group.id)) {
			visited.add(group.id);
			path.unshift(group);
			group = group.parentId === undefined ? undefined : this.groupsById.get(group.parentId);
		}
		return path;
	}

	/** The group and its subgroups at any depth, each parent before its subgroups, or `[]` when the group is unknown. */
	getSubtree(groupId: string): ISessionGroup[] {
		const subtree: ISessionGroup[] = [];
		const visited = new Set<string>();
		const visit = (group: ISessionGroup) => {
			if (visited.has(group.id)) {
				return;
			}
			visited.add(group.id);
			subtree.push(group);
			for (const subgroup of this.getSubgroups(group.id)) {
				visit(subgroup);
			}
		};
		const root = this.groupsById.get(groupId);
		if (root) {
			visit(root);
		}
		return subtree;
	}

	/**
	 * Whether a group can move into `parentId`, or to the top level when it is
	 * `undefined`. A group never moves into itself or one of its subgroups.
	 */
	canMove(groupId: string, parentId: string | undefined): boolean {
		if (!this.groupsById.has(groupId)) {
			return false;
		}
		return parentId === undefined || (this.groupsById.has(parentId) && !this.getPath(parentId).some(ancestor => ancestor.id === groupId));
	}
}

/**
 * Service that owns user-created session groups, their nesting, the order of
 * each group's subgroups and grouping sections, and the mapping of sessions to groups. State is
 * purely local: persisted to the profile's machine storage, it is neither synced to providers
 * nor roamed across devices by Settings Sync.
 * Top-level groups share their order with the sessions list's other top-level
 * headers, which the list arranges in {@link ISessionSectionOrderService}.
 *
 * Groups may nest in other groups without a depth limit. A session belongs to at
 * most one group at any depth. Pinned sessions retain their membership, while
 * archiving a session removes it from its group. A new session that a chat was
 * promoted to (the chat became its main chat) joins the existing group of the
 * session it was promoted from, unless it already has a placement of its own.
 * A session that ends because its main chat moved into another session loses
 * its membership.
 */
export interface ISessionGroupsService {
	readonly _serviceBrand: undefined;

	/** Fires when groups, appearance, nesting, child order, or membership change. */
	readonly onDidChange: Event<ISessionGroupsChangeEvent>;

	/** All groups at any depth, including currently-empty ones. */
	getGroups(): ISessionGroup[];

	/**
	 * The hierarchy of all groups, with the subgroups of each group, and the
	 * top-level groups, in their user-managed order. Besides {@link onDidChange},
	 * the order of top-level groups changes with the section order.
	 */
	getTree(): SessionGroupTree;

	/** Look up a group by id (including currently-empty groups). */
	getGroup(groupId: string): ISessionGroup | undefined;

	/**
	 * Create a new group with the given name. Returns the created group. When
	 * `memberSessionIds` are given they are added to the new group. When
	 * `parentId` names an existing group, the new group is nested in it, first
	 * among its subgroups.
	 */
	createGroup(name: string, memberSessionIds?: Iterable<string>, parentId?: string): ISessionGroup;

	/** Rename an existing group. No-op if the group does not exist. */
	renameGroup(groupId: string, name: string): void;

	/** Apply icon and color together. Omitted fields stay unchanged; explicit `undefined` clears a field. */
	setGroupAppearance(groupId: string, patch: ISessionGroupAppearance): void;

	/** Set a group's icon, or restore the default with `undefined`. */
	setGroupIcon(groupId: string, icon: string | undefined): void;

	/** Set a group's icon and name color, a theme color id or a custom `#rrggbb`, or restore the default with `undefined`. */
	setGroupColor(groupId: string, color: string | undefined): void;

	/** Appearance of a workspace, repository, or environment section, keyed by its stable section id. */
	getSectionAppearance(sectionId: string): ISessionGroupAppearance | undefined;

	/** Apply an appearance patch with the same semantics as {@link setGroupAppearance}. */
	setSectionAppearance(sectionId: string, patch: ISessionGroupAppearance): void;

	/** Set a grouping section's icon, or restore its default with `undefined`. */
	setSectionIcon(sectionId: string, icon: string | undefined): void;

	/** Set a grouping section's icon and name color, or restore its default with `undefined`. */
	setSectionColor(sectionId: string, color: string | undefined): void;

	/**
	 * Nest a group in another group, or make it a top-level group when `parentId`
	 * is `undefined`. In `parentId`, it lands next to `placement.siblingId` when
	 * that is another of its children, and first among them otherwise. At the
	 * top level, the sessions list arranges it among its other top-level headers.
	 * No-op when {@link SessionGroupTree.canMove} refuses the move.
	 */
	moveGroup(groupId: string, parentId: string | undefined, placement?: ISessionGroupPlacement): void;

	/** The custom group containing a grouping section, independent of the active grouping mode. */
	getGroupOfSection(sectionId: string): string | undefined;

	/** The grouping sections nested directly in a group, including inactive grouping modes. */
	getSectionIdsInGroup(groupId: string): string[];

	/** Subgroup ids and grouping-section ids in their shared user-managed order. */
	getChildIds(groupId: string): string[];

	/** Nest a grouping section in a custom group, or return it to the top level. */
	moveSection(sectionId: string, parentId: string | undefined, placement?: ISessionGroupPlacement): void;

	/**
	 * Gives a grouping section's placement in a custom group, and its place among the group's rows, to the section's new id,
	 * such as a workspace's after its file was renamed. A placement the new id has already stays. The groups themselves do not
	 * change, so the change notes none.
	 */
	renameSection(sectionId: string, newSectionId: string): void;

	/**
	 * Delete a group and its subgroups at any depth, removing their sessions'
	 * membership and returning their grouping sections to the top level. Returns
	 * what was deleted so that {@link restoreGroups} can bring it back, or
	 * `undefined` when the group does not exist. Automatic deletion does not record
	 * its former members as deliberately ungrouped by the user.
	 */
	deleteGroup(groupId: string, options?: { readonly automatic?: boolean }): IDeletedSessionGroups | undefined;

	/**
	 * Restore deleted groups with their ids and positions, and the membership of
	 * their sessions that are not archived and have not joined another group
	 * since. Grouping sections that have not joined another group are restored as
	 * well. A restored group whose parent no longer exists becomes a top-level group.
	 */
	restoreGroups(deleted: IDeletedSessionGroups): void;

	/** Add a session to a group (removing it from any previous group). */
	addToGroup(sessionId: string, groupId: string): void;

	/**
	 * Add multiple sessions to a group at once (removing them from any previous
	 * group), firing a single change event.
	 */
	addToGroup(sessionIds: Iterable<string>, groupId: string): void;

	/** Remove a session from its group, if any. */
	removeFromGroup(sessionId: string): void;

	/** The id of the group the session belongs to, or `undefined`. */
	getGroupOfSession(sessionId: string): string | undefined;

	/** Whether automatic placement must preserve the session's ungrouped state. */
	isExplicitlyUngrouped(sessionId: string): boolean;

	/** The session ids that belong directly to the given group, not to its subgroups. */
	getSessionIdsInGroup(groupId: string): string[];

	/**
	 * Record that the next new session started from the composer should join the
	 * given group. The intent is consumed when a new session is started (sent)
	 * and cleared if the new session is abandoned without sending. No-op when the
	 * group does not exist.
	 */
	setPendingNewSessionGroup(groupId: string | undefined): void;
	getPendingNewSessionGroup(): string | undefined;

	/**
	 * Record the group that sessions sent from the new-session draft slot with id `slotId` (see
	 * `ISessionsManagementService.createNewSessionSlot`) join, or `undefined` for none. Unlike
	 * {@link setPendingNewSessionGroup}, it applies to every send of the slot until the returned disposable is disposed,
	 * and it never takes or clears the main composer's intent.
	 */
	setDraftSlotGroup(slotId: string, groupId: string | undefined): IDisposable;

	/**
	 * Record that the new session the chat `chat` of the session `sessionId` becomes when it moves into a new session,
	 * as when it is dropped on a group, joins `groupId` instead of the group of the session it comes from. It applies to
	 * the chat's next such move until the returned disposable is disposed. No-op when the group does not exist.
	 */
	setPromotedChatGroup(sessionId: string, chat: URI, groupId: string): IDisposable;
}

export const ISessionGroupsService = createDecorator<ISessionGroupsService>('sessionGroupsService');

const EXPLICITLY_UNGROUPED_FIELD = 'explicitlyUngroupedSessionIds';

interface ISerializedState {
	readonly groups: readonly ISessionGroup[];
	/** sessionId -> groupId */
	readonly membership: Readonly<Record<string, string>>;
	readonly sectionMembership?: Readonly<Record<string, string>>;
	readonly sectionAppearance?: Readonly<Record<string, ISessionGroupAppearance>>;
	readonly [EXPLICITLY_UNGROUPED_FIELD]?: readonly string[];
	/** Mixed child order, retaining its original storage field for compatibility. */
	readonly subgroupOrders?: Readonly<Record<string, readonly string[]>>;
}

/**
 * Whether stored groups state holds anything the user made: groups or section appearance.
 * Sessions left ungrouped alone are bookkeeping that every load stores for archived sessions,
 * and that remains once the last group is deleted, so they do not make the device own its state.
 */
function isUserMadeGroupsState(state: Partial<ISerializedState> | null | undefined): boolean {
	return !!state && ((Array.isArray(state.groups) && state.groups.length > 0) || (!!state.sectionAppearance && typeof state.sectionAppearance === 'object' && Object.keys(state.sectionAppearance).length > 0));
}

function parseGroupsState(raw: string | undefined): Partial<ISerializedState> | undefined {
	if (raw === undefined) {
		return undefined;
	}
	try {
		const state: unknown = JSON.parse(raw);
		return state && typeof state === 'object' ? state as Partial<ISerializedState> : undefined;
	} catch {
		return undefined;
	}
}

function getExplicitlyUngroupedSessionIds(state: Partial<ISerializedState> | undefined): string[] {
	const sessionIds = state?.[EXPLICITLY_UNGROUPED_FIELD];
	return Array.isArray(sessionIds) ? sessionIds.filter((sessionId): sessionId is string => typeof sessionId === 'string') : [];
}

/**
 * Combines the groups state that older builds synced with this device's. Synced state the user
 * made is adopted, and sessions this device left ungrouped stay ungrouped in it. Otherwise only
 * the sessions either left ungrouped are kept, without the device owning its state: they keep
 * sessions from joining the group of the session that created them once groups exist again.
 */
function migrateSyncedGroupsState(syncedRaw: string, raw: string | undefined): IMigratedSessionsListState {
	const synced = parseGroupsState(syncedRaw);
	const local = parseGroupsState(raw);
	const localUngrouped = getExplicitlyUngroupedSessionIds(local);
	if (synced && isUserMadeGroupsState(synced)) {
		const membership: Record<string, string> = synced.membership && typeof synced.membership === 'object' ? { ...synced.membership } : {};
		for (const sessionId of localUngrouped) {
			delete membership[sessionId];
		}
		const ungrouped = [...new Set([...getExplicitlyUngroupedSessionIds(synced), ...localUngrouped])];
		return { value: JSON.stringify({ ...synced, membership, [EXPLICITLY_UNGROUPED_FIELD]: ungrouped }), userMade: true };
	}
	const ungrouped = [...new Set([...localUngrouped, ...getExplicitlyUngroupedSessionIds(synced)])];
	if (ungrouped.length === localUngrouped.length) {
		return { value: raw, userMade: false };
	}
	return { value: JSON.stringify({ groups: [], membership: {}, ...local, [EXPLICITLY_UNGROUPED_FIELD]: ungrouped }), userMade: false };
}

function getValidGroups(state: Partial<ISerializedState> | undefined): ISessionGroup[] {
	return Array.isArray(state?.groups) ? state.groups.filter((group: ISessionGroup | null | undefined): group is ISessionGroup => !!group && typeof group.id === 'string' && typeof group.name === 'string') : [];
}

function getRecord<T>(record: unknown): Record<string, T> {
	return record && typeof record === 'object' ? record as Record<string, T> : {};
}

/**
 * Adds the groups that a profile's state has to the device's. Where both place the same session,
 * section, appearance or order, the device's wins, and a session either left ungrouped stays so.
 */
function mergeGroupsState(profileRaw: string, raw: string | undefined): IMigratedSessionsListState {
	const profile = parseGroupsState(profileRaw);
	const device = parseGroupsState(raw);
	if (!profile) {
		return { value: raw, userMade: isUserMadeGroupsState(device) };
	}
	const deviceGroups = getValidGroups(device);
	const deviceGroupIds = new Set(deviceGroups.map(group => group.id));
	const profileGroups = getValidGroups(profile).filter(group => !deviceGroupIds.has(group.id));
	const ungrouped = new Set([...getExplicitlyUngroupedSessionIds(device), ...getExplicitlyUngroupedSessionIds(profile)]);
	const membership = { ...getRecord<string>(profile.membership), ...getRecord<string>(device?.membership) };
	for (const sessionId of ungrouped) {
		delete membership[sessionId];
	}
	const state: ISerializedState = {
		groups: [...deviceGroups, ...profileGroups],
		membership,
		sectionMembership: { ...getRecord<string>(profile.sectionMembership), ...getRecord<string>(device?.sectionMembership) },
		sectionAppearance: { ...getRecord<ISessionGroupAppearance>(profile.sectionAppearance), ...getRecord<ISessionGroupAppearance>(device?.sectionAppearance) },
		[EXPLICITLY_UNGROUPED_FIELD]: [...ungrouped],
		subgroupOrders: { ...getRecord<readonly string[]>(profile.subgroupOrders), ...getRecord<readonly string[]>(device?.subgroupOrders) },
	};
	return { value: JSON.stringify(state), userMade: isUserMadeGroupsState(state) };
}

export class SessionGroupsService extends Disposable implements ISessionGroupsService {

	declare readonly _serviceBrand: undefined;

	private static readonly STORAGE_KEY = 'sessionsListControl.localGroups';
	private static readonly LEGACY_SYNCED_STORAGE_KEY = 'sessionsListControl.groups';

	private readonly _onDidChange = this._register(new Emitter<ISessionGroupsChangeEvent>());
	readonly onDidChange: Event<ISessionGroupsChangeEvent> = this._onDidChange.event;

	private readonly _groups = new Map<string, ISessionGroup>();
	/**
	 * groupId -> the manual order of its subgroup and grouping-section ids. Children missing from
	 * the order, such as new ones, take their default position (newest first).
	 */
	private readonly _childOrders = new Map<string, string[]>();
	/** sessionId -> groupId */
	private readonly _membership = new Map<string, string>();
	private readonly _sectionMembership = new Map<string, string>();
	private readonly _sectionAppearance = new Map<string, ISessionGroupAppearance>();
	private _defaultChildIds: Map<string, string[]> | undefined;
	private readonly _explicitlyUngroupedSessionIds = new Set<string>();

	/**
	 * Group that the composer's in-progress new session should join once sent,
	 * or `undefined` when there is no pending intent. Set via
	 * {@link setPendingNewSessionGroup} when the user picks "New Session" on a
	 * group header, locked onto a specific draft when that draft is sent, and
	 * cleared if the new session is abandoned.
	 */
	private _pendingNewSessionGroupId: string | undefined;

	/**
	 * Sends in flight: draft (or, after graduation, committed) sessionId ->
	 * groupId. A grouped send is locked here the moment it is dispatched, so a
	 * later intent or a failed/concurrent send can never rebind it. Consumed
	 * when the session is started.
	 */
	private readonly _inFlightSessionGroups = new Map<string, string>();

	/** The groups of new-session draft slots ({@link setDraftSlotGroup}): slotId -> groupId. */
	private readonly _draftSlotGroups = new Map<string, string>();

	/**
	 * The main composer's requests that took the pending group, or found none, at their first chance, as their draft was
	 * published or sent: their later events, such as those after a preparation that outlasted the composer's draft, do not
	 * take a group the user picked since for another draft. They follow their session's replacements until the request
	 * starts or ends, or its session is no longer listed.
	 */
	private readonly _pendingGroupTakenSessionIds = new Set<string>();

	/**
	 * The {@link _inFlightSessionGroups} of sends from independent draft slots. They are kept while the request runs,
	 * also while its session is not listed, and dropped when it ends without starting.
	 */
	private readonly _slotSendSessionIds = new Set<string>();

	/** The groups that chats join when they move into new sessions ({@link setPromotedChatGroup}). */
	private readonly _promotedChatGroups = new Set<{ readonly sessionId: string; readonly chat: URI; readonly groupId: string }>();

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@ISessionSectionOrderService private readonly sectionOrderService: ISessionSectionOrderService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
	) {
		super();

		this.load();
		if (this.migratePreviousIdentities(this.sessionsManagementService.getSessions())) {
			this.save();
		}
		const archivedMembershipChanged = new Set<string>();
		const archivedStateChanged = this.removeArchivedMembership(this.sessionsManagementService.getSessions(), archivedMembershipChanged);
		this.updateDefaultPlacement(this.sessionsManagementService.getSessions(), archivedMembershipChanged);
		if (archivedStateChanged || archivedMembershipChanged.size > 0) {
			this.save();
		}

		this._register(onDidChangeMachineSessionsListStateExternally(this.storageService, SessionGroupsService.STORAGE_KEY, this._store)(() => this.reload()));

		// A session dropping out of the provider's list is an eviction, not a
		// deletion — an agent that cannot answer `listSessions` yet reports no
		// sessions, so its sessions disappear until the next refresh. Clearing
		// membership here would turn that transient gap into a permanent,
		// unrecoverable loss of the user's grouping.
		this._register(this.sessionsManagementService.onDidChangeSessions(e => {
			const identityChanges = new Set<string>();
			const identitiesChanged = this.migratePreviousIdentities([...e.added, ...e.changed], identityChanges);
			const transientMembershipChanged = new Set<string>();
			const inFlightSessionIds = new Set(this.sessionsManagementService.getInFlightNewSessionRequests().map(session => session.sessionId));
			for (const session of e.added) {
				if (inFlightSessionIds.has(session.sessionId) && this.isMainComposerSession(session.sessionId) && this.capturePendingNewSessionGroup(session.sessionId)) {
					transientMembershipChanged.add(session.sessionId);
				}
			}
			for (const session of e.removed) {
				// A send of a draft slot keeps its group until its request ends, also while its session drops out of the list.
				if (!this._slotSendSessionIds.has(session.sessionId) && this.deleteInFlightSessionGroup(session.sessionId)) {
					transientMembershipChanged.add(session.sessionId);
				}
			}
			const visibleSessionIds = new Set(this.sessionsManagementService.getSessions().map(session => session.sessionId));
			for (const sessionId of this._inFlightSessionGroups.keys()) {
				if (!visibleSessionIds.has(sessionId) && !this._slotSendSessionIds.has(sessionId)) {
					this._inFlightSessionGroups.delete(sessionId);
					transientMembershipChanged.add(sessionId);
				}
			}
			for (const sessionId of this._pendingGroupTakenSessionIds) {
				if (!visibleSessionIds.has(sessionId)) {
					this._pendingGroupTakenSessionIds.delete(sessionId);
				}
			}
			const changed = new Set(identityChanges);
			const archivedStateChanged = this.removeArchivedMembership([...e.added, ...e.changed], changed);
			this.updateDefaultPlacement(this.sessionsManagementService.getSessions(), changed);
			if (identitiesChanged || archivedStateChanged || changed.size > 0) {
				this.save();
			}
			for (const sessionId of transientMembershipChanged) {
				changed.add(sessionId);
			}
			if (identitiesChanged || changed.size > 0) {
				this._onDidChange.fire({ groupsChanged: false, membershipChanged: changed });
			}

		}));

		this._register(this.sessionsManagementService.onDidDeleteSession(session => {
			const membershipDeleted = this._membership.delete(session.sessionId);
			const ungroupedDeleted = this._explicitlyUngroupedSessionIds.delete(session.sessionId);
			if (membershipDeleted || ungroupedDeleted) {
				this.save();
			}
			if (membershipDeleted) {
				this._onDidChange.fire({ groupsChanged: false, membershipChanged: new Set([session.sessionId]) });
			}
		}));

		this._register(this.sessionsManagementService.onDidArchiveSession(session => {
			// A pending archive, which its host may still reject, ungroups the session once confirmed, see removeArchivedMembership.
			if (session.archivePending?.get()) {
				return;
			}
			const membershipDeleted = this._membership.delete(session.sessionId);
			const ungroupedAdded = this.markExplicitlyUngrouped(session.sessionId);
			if (membershipDeleted || ungroupedAdded) {
				this.save();
			}
			if (membershipDeleted) {
				this._onDidChange.fire({ groupsChanged: false, membershipChanged: new Set([session.sessionId]) });
			}
		}));

		// Lock the pending group onto the specific draft at send-dispatch, before
		// the async start completes, so a later arm or a failed/concurrent send
		// can no longer rebind it. A send into an existing session discards the
		// draft (firing the discard handler below) before this fires. A request
		// whose draft was published as it started took its group then already.
		this._register(this.sessionsManagementService.onWillSendRequest(session => {
			if (this.isMainComposerSession(session.sessionId) && this.capturePendingNewSessionGroup(session.sessionId)) {
				this._onDidChange.fire({ groupsChanged: false, membershipChanged: new Set([session.sessionId]) });
			}
		}));

		// A send from an independent draft slot takes the slot's group when it is accepted, before the slot lets go of
		// its draft, and keeps it until the request ends.
		this._register(this.sessionsManagementService.onDidAcceptNewSessionRequest(({ session, owner }) => {
			if (owner === this.sessionsManagementService.defaultNewSessionSlot) {
				return;
			}
			const groupId = this._draftSlotGroups.get(owner.id);
			if (groupId === undefined || !this._groups.has(groupId)) {
				return;
			}
			this._inFlightSessionGroups.set(session.sessionId, groupId);
			this._slotSendSessionIds.add(session.sessionId);
			this._onDidChange.fire({ groupsChanged: false, membershipChanged: new Set([session.sessionId]) });
		}));
		this._register(this.sessionsManagementService.onDidEndNewSessionRequest(({ session, started }) => {
			this._pendingGroupTakenSessionIds.delete(session.sessionId);
			if (!this._slotSendSessionIds.delete(session.sessionId) || started) {
				return;
			}
			if (this._inFlightSessionGroups.delete(session.sessionId)) {
				this._onDidChange.fire({ groupsChanged: false, membershipChanged: new Set([session.sessionId]) });
			}
		}));

		// Follow both pre-send draft replacement and committed-session graduation.
		this._register(this.sessionsManagementService.onDidReplaceNewDraftSession(({ from, to }) => this.replaceInFlightSession(from, to)));
		this._register(this.sessionsManagementService.onDidReplaceSession(({ from, to }) => {
			this.replaceInFlightSession(from, to);
			// A session replaced by one with another ID, such as one its host hands off to another connection, continues as it
			const changed = new Set<string>();
			if (this.migrateIdentities([[from.sessionId, to.sessionId]], changed)) {
				this.save();
				this._onDidChange.fire({ groupsChanged: false, membershipChanged: new Set([from.sessionId, ...changed]) });
			}
		}));

		// The started session carries the committed id; record its group now.
		this._register(this.sessionsManagementService.onDidStartSession(session => {
			this._pendingGroupTakenSessionIds.delete(session.sessionId);
			const groupId = this._inFlightSessionGroups.get(session.sessionId);
			if (groupId === undefined) {
				return;
			}
			this.deleteInFlightSessionGroup(session.sessionId);
			if (this._groups.has(groupId)) {
				this.addToGroup(session.sessionId, groupId);
			}
		}));

		// Abandoning the composer draft drops the not-yet-dispatched intent so it
		// never binds an unrelated session created later.
		this._register(this.sessionsManagementService.onDidDiscardNewSession(session => {
			if (this.isMainComposerSession(session.sessionId)) {
				this._pendingNewSessionGroupId = undefined;
			}
		}));

		this._register(this.sessionsManagementService.onDidMoveChat(({ from, to }) => this.onDidMoveChat(from.session, from.chat, to.session, to.chat)));
	}

	/**
	 * A session's main chat moves only when the session itself moves under another
	 * session, which ends it, so its membership is dropped like a deleted one's.
	 * A chat that becomes the main chat of a new session (a promotion) joins the
	 * group the user promoted it into ({@link setPromotedChatGroup}); otherwise it
	 * keeps the custom group of the session it came from, unless the new session
	 * already has a placement of its own. Moves into an existing session never land
	 * as its main chat, so they leave the destination's placement alone.
	 */
	private onDidMoveChat(source: ISession, sourceChat: URI, destination: ISession, destinationChat: URI): void {
		if (source.sessionId === destination.sessionId) {
			return;
		}
		const changed = new Set<string>();
		let stateChanged = false;
		if (isEqual(source.mainChat.get().resource, sourceChat)) {
			if (this._membership.delete(source.sessionId)) {
				changed.add(source.sessionId);
				stateChanged = true;
			}
			stateChanged = this._explicitlyUngroupedSessionIds.delete(source.sessionId) || stateChanged;
		} else if (isEqual(destination.mainChat.get().resource, destinationChat) && !destination.isArchived.get()) {
			const promotedGroupId = this.takePromotedChatGroup(source.sessionId, sourceChat);
			if (promotedGroupId !== undefined) {
				this.setMembership(destination.sessionId, promotedGroupId, changed);
				stateChanged = true;
			} else if (!this._membership.has(destination.sessionId) && !this._inFlightSessionGroups.has(destination.sessionId) && !this._explicitlyUngroupedSessionIds.has(destination.sessionId)) {
				const groupId = this._membership.get(source.sessionId);
				if (groupId !== undefined && this._groups.has(groupId)) {
					this.setMembership(destination.sessionId, groupId, changed);
					stateChanged = true;
				}
			}
		}
		if (stateChanged) {
			this.save();
		}
		if (changed.size > 0) {
			this._onDidChange.fire({ groupsChanged: false, membershipChanged: changed });
		}
	}

	/** Fills missing custom-group membership from creation provenance; explicit membership or ungrouping remains authoritative. */
	private updateDefaultPlacement(sessions: readonly ISession[], changed: Set<string>): void {
		let placed: boolean;
		do {
			placed = false;
			for (const session of sessions) {
				if (session.isArchived.get() || this._membership.has(session.sessionId) || this._inFlightSessionGroups.has(session.sessionId) || this._explicitlyUngroupedSessionIds.has(session.sessionId)) {
					continue;
				}
				const creatorResource = session.createdBySession?.get()?.session;
				const creator = creatorResource ? this.sessionsManagementService.getSession(creatorResource) : undefined;
				const creatorGroupId = creator ? this._membership.get(creator.sessionId) : undefined;
				if (creatorGroupId) {
					this.setMembership(session.sessionId, creatorGroupId, changed);
					placed = true;
				}
			}
		} while (placed);
	}

	private migratePreviousIdentities(sessions: readonly ISession[], changedSessions?: Set<string>): boolean {
		return this.migrateIdentities(sessions.flatMap(session => (session.previousIdentities ?? []).map((previous): [string, string] => [previous.sessionId, session.sessionId])), changedSessions);
	}

	/** Moves the custom-group membership of each `[from, to]` session ID to `to`, unless `to` has a placement of its own. */
	private migrateIdentities(identities: readonly (readonly [from: string, to: string])[], changedSessions?: Set<string>): boolean {
		let changed = false;
		for (const [from, to] of identities) {
			if (from === to) {
				continue;
			}
			const group = this._membership.get(from);
			if (group !== undefined) {
				if (!this._membership.has(to) && !this._explicitlyUngroupedSessionIds.has(to)) {
					this._membership.set(to, group);
				}
				this._membership.delete(from);
				changedSessions?.add(to);
				changed = true;
			}
			if (this._explicitlyUngroupedSessionIds.delete(from)) {
				changedSessions?.add(to);
				if (!this._membership.has(to)) {
					this._explicitlyUngroupedSessionIds.add(to);
				}
				changed = true;
			}
		}
		return changed;
	}

	getGroups(): ISessionGroup[] {
		return this.sortGroups([...this._groups.values()]);
	}

	getTree(): SessionGroupTree {
		return new SessionGroupTree(this._groups.values(), (subgroups, parentId) => {
			const subgroupsById = new Map(subgroups.map(group => [group.id, group]));
			const orderedIds = parentId === undefined
				? this.sectionOrderService.resolveOrder(subgroups.map(group => getSessionGroupSectionId(group.id))).flatMap(sectionId => getSessionGroupIdOfSection(sectionId) ?? [])
				: resolveSectionOrder(this._childOrders.get(parentId) ?? [], subgroups.map(group => group.id));
			return orderedIds.flatMap(id => subgroupsById.get(id) ?? []);
		});
	}

	getGroup(groupId: string): ISessionGroup | undefined {
		return this._groups.get(groupId);
	}

	createGroup(name: string, memberSessionIds?: Iterable<string>, parentId?: string): ISessionGroup {
		const group = withParent({ id: generateUuid(), name, createdAt: Date.now() }, parentId !== undefined && this._groups.has(parentId) ? parentId : undefined);
		this._groups.set(group.id, group);

		const membershipChanged = new Set<string>();
		if (memberSessionIds) {
			for (const sessionId of memberSessionIds) {
				this.setCurrentMembership(sessionId, group.id, membershipChanged);
			}
		}
		this.updateDefaultPlacement(this.sessionsManagementService.getSessions(), membershipChanged);

		this.save();
		this._onDidChange.fire({ groupsChanged: true, membershipChanged });
		return group;
	}

	renameGroup(groupId: string, name: string): void {
		const group = this._groups.get(groupId);
		if (!group || group.name === name) {
			return;
		}
		this._groups.set(groupId, { ...group, name });
		this.save();
		this._onDidChange.fire({ groupsChanged: true, membershipChanged: new Set() });
	}

	setGroupIcon(groupId: string, icon: string | undefined): void {
		this.setGroupAppearance(groupId, { icon });
	}

	setGroupColor(groupId: string, color: string | undefined): void {
		this.setGroupAppearance(groupId, { color });
	}

	setGroupAppearance(groupId: string, patch: ISessionGroupAppearance): void {
		const group = this._groups.get(groupId);
		if (!group) {
			return;
		}
		const updated = { ...group, ...normalizeAppearancePatch(patch) };
		if (group.icon === updated.icon && group.color === updated.color) {
			return;
		}
		this._groups.set(groupId, updated);
		this.save();
		this._onDidChange.fire({ groupsChanged: true, membershipChanged: new Set() });
	}

	getSectionAppearance(sectionId: string): ISessionGroupAppearance | undefined {
		return this._sectionAppearance.get(sectionId);
	}

	setSectionIcon(sectionId: string, icon: string | undefined): void {
		this.setSectionAppearance(sectionId, { icon });
	}

	setSectionColor(sectionId: string, color: string | undefined): void {
		this.setSectionAppearance(sectionId, { color });
	}

	setSectionAppearance(sectionId: string, patch: ISessionGroupAppearance): void {
		const previous = this._sectionAppearance.get(sectionId);
		const appearance = { ...previous, ...normalizeAppearancePatch(patch) };
		if (previous?.icon === appearance.icon && previous?.color === appearance.color) {
			return;
		}
		if (appearance.icon === undefined && appearance.color === undefined) {
			this._sectionAppearance.delete(sectionId);
		} else {
			this._sectionAppearance.set(sectionId, appearance);
		}
		this.save();
		this._onDidChange.fire({ groupsChanged: false, membershipChanged: new Set() });
	}

	moveGroup(groupId: string, parentId: string | undefined, placement?: ISessionGroupPlacement): void {
		const tree = this.getTree();
		const group = this._groups.get(groupId);
		if (!group || !tree.canMove(groupId, parentId)) {
			return;
		}
		const orderChanged = parentId !== undefined && this.reorderChild(groupId, parentId, placement);
		const parentChanged = group.parentId !== parentId;
		if (parentChanged) {
			this._groups.set(groupId, withParent(group, parentId));
		}
		if (parentChanged || orderChanged) {
			this.save();
			this._onDidChange.fire({ groupsChanged: true, membershipChanged: new Set() });
		}
	}

	getGroupOfSection(sectionId: string): string | undefined {
		return this._sectionMembership.get(sectionId);
	}

	getSectionIdsInGroup(groupId: string): string[] {
		return this.getDefaultChildIds(groupId).filter(id => this._sectionMembership.get(id) === groupId);
	}

	getChildIds(groupId: string): string[] {
		return resolveSectionOrder(this._childOrders.get(groupId) ?? [], this.getDefaultChildIds(groupId));
	}

	private getDefaultChildIds(groupId: string): readonly string[] {
		if (!this._defaultChildIds) {
			const children = new Map<string, string[]>();
			for (const group of this.getGroups()) {
				if (group.parentId !== undefined) {
					getOrSet(children, group.parentId, []).push(group.id);
				}
			}
			for (const [sectionId, parentId] of this._sectionMembership) {
				getOrSet(children, parentId, []).push(sectionId);
			}
			this._defaultChildIds = children;
		}
		return this._defaultChildIds.get(groupId) ?? [];
	}

	moveSection(sectionId: string, parentId: string | undefined, placement?: ISessionGroupPlacement): void {
		if (parentId !== undefined && !this._groups.has(parentId)) {
			return;
		}
		const orderChanged = parentId !== undefined && this.reorderChild(sectionId, parentId, placement);
		const parentChanged = this._sectionMembership.get(sectionId) !== parentId;
		if (!parentChanged && !orderChanged) {
			return;
		}
		if (parentId === undefined) {
			this._sectionMembership.delete(sectionId);
		} else {
			this._sectionMembership.set(sectionId, parentId);
		}
		this.save();
		this._onDidChange.fire({ groupsChanged: true, membershipChanged: new Set() });
	}

	renameSection(sectionId: string, newSectionId: string): void {
		const parentId = this._sectionMembership.get(sectionId);
		if (parentId === undefined || sectionId === newSectionId) {
			return;
		}
		this._sectionMembership.delete(sectionId);
		const order = this._childOrders.get(parentId);
		if (this._sectionMembership.has(newSectionId)) {
			if (order) {
				this._childOrders.set(parentId, order.filter(id => id !== sectionId));
			}
		} else {
			this._sectionMembership.set(newSectionId, parentId);
			if (order) {
				this._childOrders.set(parentId, order.map(id => id === sectionId ? newSectionId : id));
			}
		}
		this.save();
		this._onDidChange.fire({ groupsChanged: false, membershipChanged: new Set() });
	}

	private reorderChild(childId: string, parentId: string, placement: ISessionGroupPlacement | undefined): boolean {
		const currentOrder = this.getChildIds(parentId);
		const siblingIds = currentOrder.filter(id => id !== childId);
		const order = (placement && spliceSectionOrder(siblingIds, childId, placement.siblingId, placement.position)) ?? [childId, ...siblingIds];
		if (equals(order, currentOrder)) {
			return false;
		}
		this._childOrders.set(parentId, order);
		return true;
	}

	deleteGroup(groupId: string, options?: { readonly automatic?: boolean }): IDeletedSessionGroups | undefined {
		const groups = this.getTree().getSubtree(groupId);
		if (groups.length === 0) {
			return undefined;
		}
		const deletedIds = new Set(groups.map(group => group.id));
		const parentId = groups[0].parentId;
		const childOrders = new Map<string, readonly string[]>();
		for (const id of parentId === undefined ? deletedIds : [parentId, ...deletedIds]) {
			const order = this._childOrders.get(id);
			if (order) {
				childOrders.set(id, [...order]);
			}
		}
		// Capture the top-level position before the sessions list prunes it from the section order.
		const topLevelPosition = this.sectionOrderService.capturePositions([getSessionGroupSectionId(groupId)]);
		for (const id of deletedIds) {
			this._groups.delete(id);
			this._childOrders.delete(id);
		}
		if (this._pendingNewSessionGroupId !== undefined && deletedIds.has(this._pendingNewSessionGroupId)) {
			this._pendingNewSessionGroupId = undefined;
		}
		for (const [slotId, gid] of this._draftSlotGroups) {
			if (deletedIds.has(gid)) {
				this._draftSlotGroups.delete(slotId);
			}
		}
		for (const [sessionId, gid] of this._inFlightSessionGroups) {
			if (deletedIds.has(gid)) {
				this.deleteInFlightSessionGroup(sessionId);
			}
		}
		const membership = new Map<string, string>();
		for (const [sessionId, gid] of this._membership) {
			if (deletedIds.has(gid)) {
				membership.set(sessionId, gid);
				this._membership.delete(sessionId);
				if (!options?.automatic) {
					this.markExplicitlyUngrouped(sessionId);
				}
			}
		}
		const sectionMembership = new Map([...this._sectionMembership].filter(([, parentId]) => deletedIds.has(parentId)));
		for (const sectionId of sectionMembership.keys()) {
			this._sectionMembership.delete(sectionId);
		}
		this.save();
		this._onDidChange.fire({ groupsChanged: true, membershipChanged: new Set(membership.keys()) });
		return { groups, membership, sectionMembership, childOrders, topLevelPosition };
	}

	restoreGroups(deleted: IDeletedSessionGroups): void {
		const restoredIds = new Set<string>();
		// Parents come before their subgroups, so a subgroup finds its restored parent.
		for (const group of deleted.groups) {
			if (this._groups.has(group.id)) {
				continue;
			}
			this._groups.set(group.id, withParent(group, group.parentId !== undefined && this._groups.has(group.parentId) ? group.parentId : undefined));
			restoredIds.add(group.id);
		}
		if (restoredIds.size === 0) {
			return;
		}
		const restoredChildIds = new Set(restoredIds);
		for (const [sectionId, parentId] of deleted.sectionMembership) {
			if (restoredIds.has(parentId) && !this._sectionMembership.has(sectionId)) {
				this._sectionMembership.set(sectionId, parentId);
				restoredChildIds.add(sectionId);
			}
		}
		for (const [parentId, order] of deleted.childOrders) {
			if (this._groups.has(parentId)) {
				this._childOrders.set(parentId, restoreSectionOrderPositions(this._childOrders.get(parentId) ?? [], order, restoredChildIds));
			}
		}
		const archivedSessionIds = new Set(this.sessionsManagementService.getSessions().filter(session => session.isArchived.get()).map(session => session.sessionId));
		const membershipChanged = new Set<string>();
		for (const [sessionId, groupId] of deleted.membership) {
			if (restoredIds.has(groupId) && !archivedSessionIds.has(sessionId) && this.getGroupOfSession(sessionId) === undefined) {
				this.setMembership(sessionId, groupId, membershipChanged);
			}
		}
		this.save();
		this.sectionOrderService.restorePositions(deleted.topLevelPosition);
		this._onDidChange.fire({ groupsChanged: true, membershipChanged });
	}

	addToGroup(sessionIdOrIds: string | Iterable<string>, groupId: string): void {
		if (!this._groups.has(groupId)) {
			return;
		}
		const sessionIds = typeof sessionIdOrIds === 'string' ? [sessionIdOrIds] : sessionIdOrIds;
		const membershipChanged = new Set<string>();
		for (const sessionId of sessionIds) {
			this.setCurrentMembership(sessionId, groupId, membershipChanged);
		}
		this.updateDefaultPlacement(this.sessionsManagementService.getSessions(), membershipChanged);
		if (membershipChanged.size === 0) {
			return;
		}
		this.save();
		this._onDidChange.fire({ groupsChanged: false, membershipChanged });
	}

	removeFromGroup(sessionId: string): void {
		const membershipDeleted = this._membership.delete(sessionId);
		const transientMembershipDeleted = this.deleteInFlightSessionGroup(sessionId);
		if (!membershipDeleted && !transientMembershipDeleted) {
			return;
		}
		this.markExplicitlyUngrouped(sessionId);
		this.save();
		this._onDidChange.fire({ groupsChanged: false, membershipChanged: new Set([sessionId]) });
	}

	getGroupOfSession(sessionId: string): string | undefined {
		return this._membership.get(sessionId) ?? this._inFlightSessionGroups.get(sessionId);
	}

	isExplicitlyUngrouped(sessionId: string): boolean {
		return this._explicitlyUngroupedSessionIds.has(sessionId);
	}

	getSessionIdsInGroup(groupId: string): string[] {
		const result = new Set<string>();
		for (const [sessionId, gid] of this._membership) {
			if (gid === groupId) {
				result.add(sessionId);
			}
		}
		for (const [sessionId, gid] of this._inFlightSessionGroups) {
			if (gid === groupId) {
				result.add(sessionId);
			}
		}
		return [...result];
	}

	setPendingNewSessionGroup(groupId: string | undefined): void {
		this._pendingNewSessionGroupId = groupId && this._groups.has(groupId) ? groupId : undefined;
	}

	getPendingNewSessionGroup(): string | undefined {
		return this._pendingNewSessionGroupId;
	}

	setDraftSlotGroup(slotId: string, groupId: string | undefined): IDisposable {
		if (groupId !== undefined && this._groups.has(groupId)) {
			this._draftSlotGroups.set(slotId, groupId);
		} else {
			this._draftSlotGroups.delete(slotId);
		}
		return toDisposable(() => {
			if (this._draftSlotGroups.get(slotId) === groupId) {
				this._draftSlotGroups.delete(slotId);
			}
		});
	}

	setPromotedChatGroup(sessionId: string, chat: URI, groupId: string): IDisposable {
		if (!this._groups.has(groupId)) {
			return Disposable.None;
		}
		const intent = { sessionId, chat, groupId };
		this._promotedChatGroups.add(intent);
		return toDisposable(() => this._promotedChatGroups.delete(intent));
	}

	// -- Helpers --

	/** Consumes the latest group recorded for the chat `chat` of `sessionId` ({@link setPromotedChatGroup}) that still exists. */
	private takePromotedChatGroup(sessionId: string, chat: URI): string | undefined {
		let groupId: string | undefined;
		for (const intent of this._promotedChatGroups) {
			if (intent.sessionId === sessionId && isEqual(intent.chat, chat)) {
				this._promotedChatGroups.delete(intent);
				groupId = this._groups.has(intent.groupId) ? intent.groupId : groupId;
			}
		}
		return groupId;
	}

	/** Whether a session is not owned by an independent new-session draft slot, so the main composer's intent applies. */
	private isMainComposerSession(sessionId: string): boolean {
		const owner = this.sessionsManagementService.getNewSessionOwner(sessionId);
		return !owner || owner === this.sessionsManagementService.defaultNewSessionSlot;
	}

	private deleteInFlightSessionGroup(sessionId: string): boolean {
		this._slotSendSessionIds.delete(sessionId);
		return this._inFlightSessionGroups.delete(sessionId);
	}

	/** Gives the pending group to the main composer's request of `sessionId`, unless it had its chance already. */
	private capturePendingNewSessionGroup(sessionId: string): boolean {
		if (this._pendingGroupTakenSessionIds.has(sessionId)) {
			return false;
		}
		this._pendingGroupTakenSessionIds.add(sessionId);
		if (this._pendingNewSessionGroupId === undefined) {
			return false;
		}
		this._inFlightSessionGroups.set(sessionId, this._pendingNewSessionGroupId);
		this._pendingNewSessionGroupId = undefined;
		return true;
	}

	private replaceInFlightSession(from: ISession, to: ISession): void {
		if (from.sessionId === to.sessionId) {
			return;
		}
		if (this._pendingGroupTakenSessionIds.delete(from.sessionId)) {
			this._pendingGroupTakenSessionIds.add(to.sessionId);
		}
		const groupId = this._inFlightSessionGroups.get(from.sessionId);
		if (groupId === undefined) {
			return;
		}
		this._inFlightSessionGroups.delete(from.sessionId);
		this._inFlightSessionGroups.set(to.sessionId, groupId);
		if (this._slotSendSessionIds.delete(from.sessionId)) {
			this._slotSendSessionIds.add(to.sessionId);
		}
		this._onDidChange.fire({ groupsChanged: false, membershipChanged: new Set([from.sessionId, to.sessionId]) });
	}

	private setCurrentMembership(sessionId: string, groupId: string, changed: Set<string>): void {
		const inFlightGroupId = this._inFlightSessionGroups.get(sessionId);
		if (inFlightGroupId !== undefined) {
			if (inFlightGroupId !== groupId) {
				this._inFlightSessionGroups.set(sessionId, groupId);
				changed.add(sessionId);
			}
			return;
		}
		this.setMembership(sessionId, groupId, changed);
	}

	private setMembership(sessionId: string, groupId: string, changed: Set<string>): void {
		if (this._explicitlyUngroupedSessionIds.delete(sessionId) || this._membership.get(sessionId) !== groupId) {
			this._membership.set(sessionId, groupId);
			changed.add(sessionId);
		}
	}

	private markExplicitlyUngrouped(sessionId: string): boolean {
		const size = this._explicitlyUngroupedSessionIds.size;
		this._explicitlyUngroupedSessionIds.add(sessionId);
		return this._explicitlyUngroupedSessionIds.size !== size;
	}

	private removeArchivedMembership(sessions: readonly ISession[], changed: Set<string>): boolean {
		let stateChanged = false;
		for (const session of sessions) {
			if (isSessionArchiveConfirmed(session)) {
				if (this._membership.delete(session.sessionId)) {
					changed.add(session.sessionId);
					stateChanged = true;
				}
				stateChanged = this.markExplicitlyUngrouped(session.sessionId) || stateChanged;
			}
		}
		return stateChanged;
	}

	/**
	 * Sort groups as a stable baseline: newest first (by creation time). The
	 * user-managed order is available from {@link getTree}.
	 */
	private sortGroups(groups: ISessionGroup[]): ISessionGroup[] {
		return groups.sort((a, b) => b.createdAt - a.createdAt);
	}

	// -- Storage --

	/**
	 * Takes the groups another window stored, reconciled with this window's sessions, and drops the intents of groups
	 * it deleted. The reconciliation stays in memory: storing it would overwrite the other window's newer state. It
	 * keeps the memberships of archived sessions, which this window may not know are unarchived yet; the list shows
	 * archived sessions apart from their groups anyway.
	 */
	private reload(): void {
		const previousSessionIds = new Set([...this._membership.keys(), ...this._inFlightSessionGroups.keys()]);
		const previousGroupOfSession = new Map([...previousSessionIds].map(sessionId => [sessionId, this.getGroupOfSession(sessionId)]));
		this._groups.clear();
		this._childOrders.clear();
		this._membership.clear();
		this._sectionMembership.clear();
		this._sectionAppearance.clear();
		this._explicitlyUngroupedSessionIds.clear();
		this._defaultChildIds = undefined;
		this.load();
		if (this._pendingNewSessionGroupId !== undefined && !this._groups.has(this._pendingNewSessionGroupId)) {
			this._pendingNewSessionGroupId = undefined;
		}
		for (const [slotId, groupId] of this._draftSlotGroups) {
			if (!this._groups.has(groupId)) {
				this._draftSlotGroups.delete(slotId);
			}
		}
		for (const [sessionId, groupId] of this._inFlightSessionGroups) {
			if (!this._groups.has(groupId)) {
				this.deleteInFlightSessionGroup(sessionId);
			}
		}
		const sessions = this.sessionsManagementService.getSessions();
		this.migratePreviousIdentities(sessions);
		this.updateDefaultPlacement(sessions, new Set());
		const membershipChanged = new Set<string>();
		for (const sessionId of new Set([...previousSessionIds, ...this._membership.keys(), ...this._inFlightSessionGroups.keys()])) {
			if (previousGroupOfSession.get(sessionId) !== this.getGroupOfSession(sessionId)) {
				membershipChanged.add(sessionId);
			}
		}
		this._onDidChange.fire({ groupsChanged: true, membershipChanged, external: true });
	}

	private load(): void {
		const raw = readMachineSessionsListState(this.storageService, SessionGroupsService.STORAGE_KEY, SessionGroupsService.LEGACY_SYNCED_STORAGE_KEY, migrateSyncedGroupsState, mergeGroupsState, this.environmentService.isSessionsWindow);
		if (!raw) {
			return;
		}
		try {
			const parsed = JSON.parse(raw) as Partial<ISerializedState>;
			if (Array.isArray(parsed.groups)) {
				for (const group of parsed.groups) {
					if (group && typeof group.id === 'string' && typeof group.name === 'string') {
						this._groups.set(group.id, withParent({
							id: group.id,
							name: group.name,
							createdAt: typeof group.createdAt === 'number' ? group.createdAt : Date.now(),
							...(typeof group.icon === 'string' ? { icon: group.icon } : {}),
							...(typeof group.color === 'string' ? { color: group.color } : {}),
						}, typeof group.parentId === 'string' ? group.parentId : undefined));
					}
				}
				this.detachInvalidParents();
			}
			if (parsed.membership && typeof parsed.membership === 'object') {
				for (const [sessionId, groupId] of Object.entries(parsed.membership)) {
					if (typeof groupId === 'string' && this._groups.has(groupId)) {
						this._membership.set(sessionId, groupId);
					}
				}
			}
			if (parsed.sectionMembership && typeof parsed.sectionMembership === 'object') {
				for (const [sectionId, parentId] of Object.entries(parsed.sectionMembership)) {
					if (typeof parentId === 'string' && this._groups.has(parentId)) {
						this._sectionMembership.set(sectionId, parentId);
					}
				}
			}
			if (parsed.sectionAppearance && typeof parsed.sectionAppearance === 'object') {
				for (const [sectionId, appearance] of Object.entries(parsed.sectionAppearance)) {
					if (appearance && (typeof appearance.icon === 'string' || typeof appearance.color === 'string')) {
						this._sectionAppearance.set(sectionId, {
							...(typeof appearance.icon === 'string' ? { icon: appearance.icon } : {}),
							...(typeof appearance.color === 'string' ? { color: appearance.color } : {}),
						});
					}
				}
			}
			const explicitlyUngroupedSessionIds = parsed[EXPLICITLY_UNGROUPED_FIELD];
			if (Array.isArray(explicitlyUngroupedSessionIds)) {
				for (const sessionId of explicitlyUngroupedSessionIds) {
					if (typeof sessionId === 'string') {
						this._explicitlyUngroupedSessionIds.add(sessionId);
					}
				}
			}
			if (parsed.subgroupOrders && typeof parsed.subgroupOrders === 'object') {
				for (const [parentId, order] of Object.entries(parsed.subgroupOrders)) {
					if (this._groups.has(parentId) && Array.isArray(order)) {
						this._childOrders.set(parentId, order.filter((id): id is string => typeof id === 'string'));
					}
				}
			}
		} catch {
			// ignore corrupt data
		}
	}

	private save(): void {
		// Invalidate derived children before synchronous change listeners query the updated state.
		this._defaultChildIds = undefined;
		if (this._groups.size === 0 && this._explicitlyUngroupedSessionIds.size === 0 && this._sectionAppearance.size === 0) {
			storeMachineSessionsListState(this.storageService, SessionGroupsService.STORAGE_KEY, undefined, false);
			return;
		}
		const childOrders = this.getLiveChildOrders();
		const state: ISerializedState = {
			groups: [...this._groups.values()],
			membership: Object.fromEntries(this._membership),
			...(this._sectionMembership.size > 0 ? { sectionMembership: Object.fromEntries(this._sectionMembership) } : {}),
			...(this._sectionAppearance.size > 0 ? { sectionAppearance: Object.fromEntries(this._sectionAppearance) } : {}),
			[EXPLICITLY_UNGROUPED_FIELD]: [...this._explicitlyUngroupedSessionIds],
			...(childOrders.length > 0 ? { subgroupOrders: Object.fromEntries(childOrders) } : {}),
		};
		storeMachineSessionsListState(this.storageService, SessionGroupsService.STORAGE_KEY, JSON.stringify(state), isUserMadeGroupsState(state));
	}

	/** The child orders of existing groups, with only their current subgroups and grouping sections. */
	private getLiveChildOrders(): [string, string[]][] {
		const orders: [string, string[]][] = [];
		for (const [parentId, order] of this._childOrders) {
			const childIds = order.filter(id => this._groups.get(id)?.parentId === parentId || this._sectionMembership.get(id) === parentId);
			if (this._groups.has(parentId) && childIds.length > 0) {
				orders.push([parentId, childIds]);
			}
		}
		return orders;
	}

	/**
	 * Makes a group top-level when its stored parent no longer exists or when its
	 * stored ancestors loop back to it, so every group descends from a top-level group.
	 */
	private detachInvalidParents(): void {
		for (const { id } of [...this._groups.values()]) {
			const ancestorIds = new Set<string>();
			let current = this._groups.get(id);
			while (current?.parentId !== undefined) {
				ancestorIds.add(current.id);
				const parent = this._groups.get(current.parentId);
				if (!parent || ancestorIds.has(parent.id)) {
					this._groups.set(current.id, withParent(current, undefined));
					break;
				}
				current = parent;
			}
		}
	}
}

/** The group nested in `parentId`, or as a top-level group when it is `undefined`. */
function withParent(group: ISessionGroup, parentId: string | undefined): ISessionGroup {
	const { parentId: _, ...properties } = group;
	return parentId === undefined ? properties : { ...properties, parentId };
}

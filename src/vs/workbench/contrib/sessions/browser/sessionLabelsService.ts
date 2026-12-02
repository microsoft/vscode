/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { isDefined } from '../../../../base/common/types.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ISession } from '../../../services/sessions/common/session.js';
import { ISessionsManagementService } from '../common/sessionsManagement.js';
import { getNextSessionLabelColor } from '../common/sessionLabelColors.js';

/** A user-defined label that sessions can carry. Which sessions carry it is tracked by {@link ISessionLabelsService}. */
export interface ISessionLabel {
	/** Stable identifier (uuid). */
	readonly id: string;
	/** User-provided display name, unique among labels ignoring case. */
	readonly name: string;
	/** The `#rrggbb` color of the label's icon, one of the standard label colors or a custom one. */
	readonly color?: string;
}

export interface ISessionLabelsChangeEvent {
	/** Labels created, deleted, renamed or recolored. */
	readonly labelsChanged: boolean;
	/** Session ids whose labels changed. */
	readonly sessionsChanged: ReadonlySet<string>;
	/** Keys of the workspaces whose labels changed. */
	readonly workspacesChanged?: ReadonlySet<string>;
	/** Whether the change is another window's, which this window took from the storage they share. */
	readonly external?: boolean;
}

/** How {@link ISessionLabelsService.updateSessionLabels} changes the labels of sessions or workspaces. */
export interface ISessionLabelsUpdate {
	/** Labels the sessions get, after the labels they have. */
	readonly add?: readonly string[];
	readonly remove?: readonly string[];
	/** The label that becomes the sessions' primary label, which they get where they don't have it. */
	readonly primary?: string;
}

/** A label that {@link ISessionLabelsService.deleteLabel} deleted, which {@link ISessionLabelsService.restoreLabel} brings back. */
export interface IDeletedSessionLabel {
	readonly label: ISessionLabel;
	/** The sessions that had the label, mapped to its position among their labels. */
	readonly assignments: ReadonlyMap<string, number>;
	/** The workspaces that had the label, by key, mapped to its position among their labels. */
	readonly workspaceAssignments: ReadonlyMap<string, number>;
}

/**
 * Owns the labels of sessions and of workspaces: user-defined, client-side list state, which is not synchronized to providers.
 * A session or workspace can have any number of labels, in order; the first is its primary label. A session also has the
 * labels of its workspace, after its own: by the first of them Group by Label places it, and all of them filter it.
 */
export interface ISessionLabelsService {
	readonly _serviceBrand: undefined;

	readonly onDidChange: Event<ISessionLabelsChangeEvent>;

	/** All labels, by name. */
	getLabels(): readonly ISessionLabel[];
	/** Up to `limit` labels, the most recently used first: created, or added to sessions or made their primary label. */
	getRecentLabels(limit: number): readonly ISessionLabel[];
	getLabel(labelId: string): ISessionLabel | undefined;
	/** The label named `name`, ignoring case and surrounding whitespace. */
	findLabel(name: string): ISessionLabel | undefined;

	/**
	 * Creates a label named `name` in `color`, by default the standard color that the fewest labels have, or returns the label
	 * of that name that exists already.
	 */
	createLabel(name: string, color?: string): ISessionLabel;
	/** Renames a label, unless another label has the name already. Returns whether it did. */
	renameLabel(labelId: string, name: string): boolean;
	/** Sets the color of a label: a `#rrggbb` color, or none with `undefined`. */
	setLabelColor(labelId: string, color: string | undefined): void;
	/** Deletes a label and removes it from every session, returning what {@link restoreLabel} needs to bring it back. */
	deleteLabel(labelId: string): IDeletedSessionLabel | undefined;
	/** Brings back a deleted label and its sessions, unless a label of its name was created since. */
	restoreLabel(deleted: IDeletedSessionLabel): void;

	/** The labels of a session, its primary label first. */
	getSessionLabels(sessionId: string): readonly ISessionLabel[];
	/** Changes the labels of sessions, firing one change for all of them. */
	updateSessionLabels(sessionIds: Iterable<string>, update: ISessionLabelsUpdate): void;

	/** The labels of the workspace of `workspaceKey`, the comparison key of its workspace file or folder; its primary label first. */
	getWorkspaceLabels(workspaceKey: string): readonly ISessionLabel[];
	/** Changes the labels of workspaces, by key, firing one change for all of them. */
	updateWorkspaceLabels(workspaceKeys: Iterable<string>, update: ISessionLabelsUpdate): void;
}

export const ISessionLabelsService = createDecorator<ISessionLabelsService>('sessionLabelsService');

interface ISerializedState {
	readonly labels: readonly ISessionLabel[];
	/** sessionId -> its label ids, primary first. */
	readonly assignments: Readonly<Record<string, readonly string[]>>;
	/** workspace key -> its label ids, primary first. */
	readonly workspaceAssignments?: Readonly<Record<string, readonly string[]>>;
	/** Label ids, the most recently used first. */
	readonly recent?: readonly string[];
}

function normalizeLabelName(name: string): string {
	return name.trim().toLocaleLowerCase();
}

export class SessionLabelsService extends Disposable implements ISessionLabelsService {

	declare readonly _serviceBrand: undefined;

	/** Shared by every window on the device and kept on the device, as custom groups are. */
	private static readonly STORAGE_KEY = 'sessionsListControl.labels';

	private readonly _onDidChange = this._register(new Emitter<ISessionLabelsChangeEvent>());
	readonly onDidChange = this._onDidChange.event;

	private readonly _labels = new Map<string, ISessionLabel>();
	/** sessionId -> its label ids, primary first. */
	private readonly _assignments = new Map<string, string[]>();
	/** workspace key -> its label ids, primary first. */
	private readonly _workspaceAssignments = new Map<string, string[]>();
	/** Label ids, the most recently used first. */
	private _recent: string[] = [];

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
	) {
		super();

		this.load();
		if (this.migratePreviousIdentities(this.sessionsManagementService.getSessions()).size > 0) {
			this.save();
		}

		this._register(this.storageService.onDidChangeValue(StorageScope.APPLICATION, SessionLabelsService.STORAGE_KEY, this._store)(e => {
			if (e.external) {
				this.reload();
			}
		}));

		// A session dropping out of the provider's list is not a deletion: its labels stay until the session is deleted.
		this._register(this.sessionsManagementService.onDidChangeSessions(e => {
			const changed = this.migratePreviousIdentities([...e.added, ...e.changed]);
			if (changed.size > 0) {
				this.save();
				this._onDidChange.fire({ labelsChanged: false, sessionsChanged: changed });
			}
		}));
		this._register(this.sessionsManagementService.onDidDeleteSession(session => {
			if (this._assignments.delete(session.sessionId)) {
				this.save();
				this._onDidChange.fire({ labelsChanged: false, sessionsChanged: new Set([session.sessionId]) });
			}
		}));
		// A session replaced by one with another ID continues as it
		this._register(this.sessionsManagementService.onDidReplaceSession(({ from, to }) => {
			if (this.moveAssignment(from.sessionId, to.sessionId)) {
				this.save();
				this._onDidChange.fire({ labelsChanged: false, sessionsChanged: new Set([from.sessionId, to.sessionId]) });
			}
		}));
	}

	getLabels(): readonly ISessionLabel[] {
		return [...this._labels.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
	}

	getRecentLabels(limit: number): readonly ISessionLabel[] {
		// Labels of an older build, which did not track their use, follow by name
		const recent = this._recent.map(labelId => this._labels.get(labelId)).filter(isDefined);
		const unused = this.getLabels().filter(label => !this._recent.includes(label.id));
		return [...recent, ...unused].slice(0, limit);
	}

	getLabel(labelId: string): ISessionLabel | undefined {
		return this._labels.get(labelId);
	}

	findLabel(name: string): ISessionLabel | undefined {
		const normalized = normalizeLabelName(name);
		return [...this._labels.values()].find(label => normalizeLabelName(label.name) === normalized);
	}

	createLabel(name: string, color?: string): ISessionLabel {
		const existing = this.findLabel(name);
		if (existing) {
			return existing;
		}
		const label: ISessionLabel = { id: generateUuid(), name: name.trim(), color: color ?? getNextSessionLabelColor([...this._labels.values()].map(candidate => candidate.color)) };
		this._labels.set(label.id, label);
		this.markUsed([label.id]);
		this.save();
		this._onDidChange.fire({ labelsChanged: true, sessionsChanged: new Set() });
		return label;
	}

	renameLabel(labelId: string, name: string): boolean {
		const label = this._labels.get(labelId);
		const trimmed = name.trim();
		const existing = this.findLabel(trimmed);
		if (!label || !trimmed || existing && existing.id !== labelId) {
			return false;
		}
		if (label.name !== trimmed) {
			this._labels.set(labelId, { ...label, name: trimmed });
			this.save();
			this._onDidChange.fire({ labelsChanged: true, sessionsChanged: new Set() });
		}
		return true;
	}

	setLabelColor(labelId: string, color: string | undefined): void {
		const label = this._labels.get(labelId);
		if (!label || label.color === color) {
			return;
		}
		this._labels.set(labelId, { id: label.id, name: label.name, ...(color ? { color } : {}) });
		this.save();
		this._onDidChange.fire({ labelsChanged: true, sessionsChanged: new Set() });
	}

	deleteLabel(labelId: string): IDeletedSessionLabel | undefined {
		const label = this._labels.get(labelId);
		if (!label) {
			return undefined;
		}
		this._labels.delete(labelId);
		this._recent = this._recent.filter(id => id !== labelId);
		const assignments = this.removeLabelFrom(this._assignments, labelId);
		const workspaceAssignments = this.removeLabelFrom(this._workspaceAssignments, labelId);
		this.save();
		this._onDidChange.fire({ labelsChanged: true, sessionsChanged: new Set(assignments.keys()), workspacesChanged: new Set(workspaceAssignments.keys()) });
		return { label, assignments, workspaceAssignments };
	}

	restoreLabel(deleted: IDeletedSessionLabel): void {
		if (this._labels.has(deleted.label.id) || this.findLabel(deleted.label.name)) {
			return;
		}
		this._labels.set(deleted.label.id, deleted.label);
		this.markUsed([deleted.label.id]);
		this.insertLabelInto(this._assignments, deleted.label.id, deleted.assignments);
		this.insertLabelInto(this._workspaceAssignments, deleted.label.id, deleted.workspaceAssignments);
		this.save();
		this._onDidChange.fire({ labelsChanged: true, sessionsChanged: new Set(deleted.assignments.keys()), workspacesChanged: new Set(deleted.workspaceAssignments.keys()) });
	}

	getSessionLabels(sessionId: string): readonly ISessionLabel[] {
		return this.getAssignedLabels(this._assignments, sessionId);
	}

	updateSessionLabels(sessionIds: Iterable<string>, update: ISessionLabelsUpdate): void {
		const changed = this.updateAssignments(this._assignments, sessionIds, update);
		if (changed.size > 0) {
			this._onDidChange.fire({ labelsChanged: false, sessionsChanged: changed });
		}
	}

	getWorkspaceLabels(workspaceKey: string): readonly ISessionLabel[] {
		return this.getAssignedLabels(this._workspaceAssignments, workspaceKey);
	}

	updateWorkspaceLabels(workspaceKeys: Iterable<string>, update: ISessionLabelsUpdate): void {
		const changed = this.updateAssignments(this._workspaceAssignments, workspaceKeys, update);
		if (changed.size > 0) {
			this._onDidChange.fire({ labelsChanged: false, sessionsChanged: new Set(), workspacesChanged: changed });
		}
	}

	private getAssignedLabels(assignments: ReadonlyMap<string, readonly string[]>, key: string): readonly ISessionLabel[] {
		return (assignments.get(key) ?? []).map(labelId => this._labels.get(labelId)).filter(isDefined);
	}

	/** Changes the labels of `keys` in `assignments` and stores them, returning the keys whose labels changed. */
	private updateAssignments(assignments: Map<string, string[]>, keys: Iterable<string>, update: ISessionLabelsUpdate): Set<string> {
		const add = (update.add ?? []).filter(labelId => this._labels.has(labelId));
		const remove = new Set(update.remove ?? []);
		const primary = update.primary !== undefined && this._labels.has(update.primary) ? update.primary : undefined;
		const changed = new Set<string>();
		for (const key of keys) {
			const previous = assignments.get(key) ?? [];
			let labelIds = previous.filter(labelId => !remove.has(labelId));
			for (const labelId of add) {
				if (!labelIds.includes(labelId)) {
					labelIds.push(labelId);
				}
			}
			if (primary !== undefined) {
				labelIds = [primary, ...labelIds.filter(labelId => labelId !== primary)];
			}
			if (labelIds.length !== previous.length || labelIds.some((labelId, index) => previous[index] !== labelId)) {
				setAssignment(assignments, key, labelIds);
				changed.add(key);
			}
		}
		if (changed.size > 0) {
			// The primary label is the most recently used one
			this.markUsed([...primary !== undefined ? [primary] : [], ...add]);
			this.save();
		}
		return changed;
	}

	/** Removes a label from `assignments`, returning the keys that had it, mapped to its position among their labels. */
	private removeLabelFrom(assignments: Map<string, string[]>, labelId: string): Map<string, number> {
		const removed = new Map<string, number>();
		for (const [key, labelIds] of assignments) {
			const index = labelIds.indexOf(labelId);
			if (index !== -1) {
				removed.set(key, index);
				setAssignment(assignments, key, labelIds.filter(id => id !== labelId));
			}
		}
		return removed;
	}

	private insertLabelInto(assignments: Map<string, string[]>, labelId: string, positions: ReadonlyMap<string, number>): void {
		for (const [key, index] of positions) {
			const labelIds = [...assignments.get(key) ?? []];
			labelIds.splice(Math.min(index, labelIds.length), 0, labelId);
			setAssignment(assignments, key, labelIds);
		}
	}

	/** Moves `labelIds` to the front of the recently used labels, in their order. */
	private markUsed(labelIds: readonly string[]): void {
		const used = new Set(labelIds);
		this._recent = [...used, ...this._recent.filter(labelId => !used.has(labelId))];
	}

	/** Moves the labels of `from` to `to`, unless `to` has labels of its own. */
	private moveAssignment(from: string, to: string): boolean {
		const labelIds = this._assignments.get(from);
		if (from === to || !labelIds || this._assignments.has(to)) {
			return false;
		}
		this._assignments.delete(from);
		this._assignments.set(to, labelIds);
		return true;
	}

	private migratePreviousIdentities(sessions: readonly ISession[]): Set<string> {
		const changed = new Set<string>();
		for (const session of sessions) {
			for (const previous of session.previousIdentities ?? []) {
				if (this.moveAssignment(previous.sessionId, session.sessionId)) {
					changed.add(previous.sessionId);
					changed.add(session.sessionId);
				}
			}
		}
		return changed;
	}

	private reload(): void {
		const previousSessions = new Map(this._assignments);
		const previousWorkspaces = new Map(this._workspaceAssignments);
		this._labels.clear();
		this._assignments.clear();
		this._workspaceAssignments.clear();
		this._recent = [];
		this.load();
		this._onDidChange.fire({
			labelsChanged: true,
			sessionsChanged: getChangedKeys(previousSessions, this._assignments),
			workspacesChanged: getChangedKeys(previousWorkspaces, this._workspaceAssignments),
			external: true,
		});
	}

	private load(): void {
		const raw = this.storageService.get(SessionLabelsService.STORAGE_KEY, StorageScope.APPLICATION);
		if (!raw) {
			return;
		}
		let parsed: Partial<ISerializedState>;
		try {
			parsed = JSON.parse(raw);
		} catch {
			return;
		}
		if (Array.isArray(parsed.labels)) {
			for (const label of parsed.labels) {
				if (label && typeof label.id === 'string' && typeof label.name === 'string') {
					this._labels.set(label.id, { id: label.id, name: label.name, ...(typeof label.color === 'string' ? { color: label.color } : {}) });
				}
			}
		}
		const loadAssignments = (assignments: Map<string, string[]>, stored: unknown) => {
			if (stored && typeof stored === 'object') {
				for (const [key, labelIds] of Object.entries(stored)) {
					if (Array.isArray(labelIds)) {
						setAssignment(assignments, key, [...new Set(labelIds.filter((labelId): labelId is string => typeof labelId === 'string' && this._labels.has(labelId)))]);
					}
				}
			}
		};
		loadAssignments(this._assignments, parsed.assignments);
		loadAssignments(this._workspaceAssignments, parsed.workspaceAssignments);
		if (Array.isArray(parsed.recent)) {
			this._recent = [...new Set(parsed.recent.filter((labelId): labelId is string => typeof labelId === 'string' && this._labels.has(labelId)))];
		}
	}

	private save(): void {
		if (this._labels.size === 0) {
			this.storageService.remove(SessionLabelsService.STORAGE_KEY, StorageScope.APPLICATION);
			return;
		}
		const state: ISerializedState = {
			labels: [...this._labels.values()],
			assignments: Object.fromEntries(this._assignments),
			...(this._workspaceAssignments.size > 0 ? { workspaceAssignments: Object.fromEntries(this._workspaceAssignments) } : {}),
			recent: this._recent,
		};
		this.storageService.store(SessionLabelsService.STORAGE_KEY, JSON.stringify(state), StorageScope.APPLICATION, StorageTarget.MACHINE);
	}
}

/** Sets the labels of `key`, or removes it without labels. */
function setAssignment(assignments: Map<string, string[]>, key: string, labelIds: string[]): void {
	if (labelIds.length > 0) {
		assignments.set(key, labelIds);
	} else {
		assignments.delete(key);
	}
}

/** The keys whose labels differ between `previous` and `current`. */
function getChangedKeys(previous: ReadonlyMap<string, readonly string[]>, current: ReadonlyMap<string, readonly string[]>): Set<string> {
	const changed = new Set<string>();
	for (const key of new Set([...previous.keys(), ...current.keys()])) {
		if (previous.get(key)?.join() !== current.get(key)?.join()) {
			changed.add(key);
		}
	}
	return changed;
}

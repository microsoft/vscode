/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Schemas } from '../../../../../base/common/network.js';
import { basename, IExtUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { isSameSessionWorkspaceFolders, ISessionWorkspaceUpdate } from '../../../../services/sessions/common/sessionWorkspaces.js';
import { ISessionWorkspaceChanges } from '../../common/sessionsTelemetry.js';

/** A workspace as the Workspace editor edits it. */
export interface ISessionWorkspaceDraft {
	readonly name: string;
	/** The default folder is first. */
	readonly folders: readonly URI[];
	/** The ID of the icon, or `undefined` for the default icon. */
	readonly icon?: string;
	/** A theme color ID or a `#rrggbb` color, or `undefined` for the default color. */
	readonly color?: string;
}

/**
 * The workspace being created or edited. Until the user types a name, the name follows the default folder's name.
 */
export class SessionWorkspaceDraftModel {

	private _name: string;
	private _nameEdited: boolean;
	private _folders: URI[];
	private _icon: string | undefined;
	private _color: string | undefined;

	private readonly folderComparer: Pick<IExtUri, 'isEqual'>;

	constructor(initial: ISessionWorkspaceDraft, nameEdited: boolean, isEqual: (a: URI, b: URI) => boolean) {
		this.folderComparer = { isEqual };
		this._name = initial.name;
		this._nameEdited = nameEdited;
		this._folders = [...initial.folders];
		this._icon = initial.icon;
		this._color = initial.color;
	}

	get name(): string { return this._nameEdited ? this._name : this._folders.length ? basename(this._folders[0]) : this._name; }
	get nameEdited(): boolean { return this._nameEdited; }
	get folders(): readonly URI[] { return this._folders; }
	get icon(): string | undefined { return this._icon; }
	get color(): string | undefined { return this._color; }

	/** Whether the workspace can be saved: it has a name and a folder. */
	get isValid(): boolean { return this.name.trim().length > 0 && this._folders.length > 0; }

	get draft(): ISessionWorkspaceDraft {
		return { name: this.name.trim(), folders: [...this._folders], icon: this._icon, color: this._color };
	}

	setName(name: string): void {
		this._name = name;
		this._nameEdited = true;
	}

	/** Sets the icon, or the default icon with `undefined`. */
	setIcon(icon: string | undefined): void {
		this._icon = icon;
	}

	/** Sets the color, or the default color with `undefined`. */
	setColor(color: string | undefined): void {
		this._color = color;
	}

	/** Adds the folders that the workspace does not have yet, after its folders, and returns them. */
	addFolders(folders: readonly URI[]): URI[] {
		const added: URI[] = [];
		for (const folder of folders) {
			if (![...this._folders, ...added].some(existing => this.folderComparer.isEqual(existing, folder))) {
				added.push(folder);
			}
		}
		this._folders.push(...added);
		return added;
	}

	/** Removes the folder. Removing the default folder makes the next one the default. */
	removeFolder(folder: URI): void {
		this._folders = this._folders.filter(candidate => !this.folderComparer.isEqual(candidate, folder));
	}

	/** Makes the folder the default folder: the first. */
	setDefaultFolder(folder: URI): void {
		const index = this._folders.findIndex(candidate => this.folderComparer.isEqual(candidate, folder));
		if (index > 0) {
			this._folders.unshift(...this._folders.splice(index, 1));
		}
	}

	/** The update that turns `applied` into this draft, or `undefined` when they are the same. An empty name keeps the applied name. */
	getUpdate(applied: ISessionWorkspaceDraft): ISessionWorkspaceUpdate | undefined {
		const draft = this.draft;
		const { name: nameChanged, icon: iconChanged, color: colorChanged } = this.getChanges(applied);
		const foldersChanged = !isSameSessionWorkspaceFolders(draft.folders, applied.folders, this.folderComparer);
		if (!nameChanged && !foldersChanged && !iconChanged && !colorChanged) {
			return undefined;
		}
		return {
			name: nameChanged ? draft.name : undefined,
			folders: foldersChanged ? draft.folders : undefined,
			icon: iconChanged ? draft.icon ?? null : undefined,
			color: colorChanged ? draft.color ?? null : undefined,
		};
	}

	/**
	 * Which fields of `applied` this draft changes: its name, unless empty, which keeps the applied name; its icon and
	 * color; its set of folders, whatever their order; and its default folder.
	 */
	getChanges(applied: ISessionWorkspaceDraft): ISessionWorkspaceChanges {
		const draft = this.draft;
		const hasAll = (folders: readonly URI[], others: readonly URI[]) => folders.every(folder => others.some(other => this.folderComparer.isEqual(folder, other)));
		const firstFolder = draft.folders.at(0);
		const appliedFirstFolder = applied.folders.at(0);
		return {
			name: !!draft.name && draft.name !== applied.name,
			icon: draft.icon !== applied.icon,
			color: draft.color !== applied.color,
			folders: !hasAll(draft.folders, applied.folders) || !hasAll(applied.folders, draft.folders),
			defaultFolder: firstFolder && appliedFirstFolder ? !this.folderComparer.isEqual(firstFolder, appliedFirstFolder) : firstFolder !== appliedFirstFolder,
		};
	}

	/** Makes this draft `baseline` again, such as the workspace as opened or saved last, discarding what the user changed. */
	reset(baseline: ISessionWorkspaceDraft, nameEdited: boolean): void {
		this._name = baseline.name;
		this._nameEdited = nameEdited;
		this._folders = [...baseline.folders];
		this._icon = baseline.icon;
		this._color = baseline.color;
	}

	/**
	 * Whether this draft differs from `baseline`, such as the workspace as opened or saved last, in any field: its name,
	 * also an emptied one, its icon, its color, or its folders, including their order, which sets the default folder.
	 */
	hasChanges(baseline: ISessionWorkspaceDraft): boolean {
		const draft = this.draft;
		return draft.name !== baseline.name || draft.icon !== baseline.icon || draft.color !== baseline.color || !isSameSessionWorkspaceFolders(draft.folders, baseline.folders, this.folderComparer);
	}

	/**
	 * Takes a change made to the workspace elsewhere, from `applied` to `current`: each field that the user did not change
	 * since `applied` becomes `current`'s, and each one they did change stays theirs. Returns whether the draft changed.
	 */
	rebase(applied: ISessionWorkspaceDraft, current: ISessionWorkspaceDraft): boolean {
		const draft = this.draft;
		const changedElsewhere = <T>(get: (workspace: ISessionWorkspaceDraft) => T, same: (a: T, b: T) => boolean) =>
			same(get(draft), get(applied)) && !same(get(current), get(applied));
		const sameValue = <T>(a: T, b: T) => a === b;
		let changed = false;
		if (changedElsewhere(workspace => workspace.name, sameValue)) {
			this._name = current.name;
			this._nameEdited = true;
			changed = true;
		}
		if (changedElsewhere(workspace => workspace.folders, (a, b) => isSameSessionWorkspaceFolders(a, b, this.folderComparer))) {
			this._folders = [...current.folders];
			changed = true;
		}
		if (changedElsewhere(workspace => workspace.icon, sameValue)) {
			this._icon = current.icon;
			changed = true;
		}
		if (changedElsewhere(workspace => workspace.color, sameValue)) {
			this._color = current.color;
			changed = true;
		}
		return changed;
	}
}

/**
 * The key a folder is compared by: without its trailing separators, also a file share root's, which `extUri` keeps; a
 * drive root keeps its own. Its casing is ignored where `extUri` ignores it.
 */
function getFolderKey(folder: URI, extUri: IExtUri): string {
	for (let trimmed = extUri.removeTrailingPathSeparator(folder); trimmed !== folder; trimmed = extUri.removeTrailingPathSeparator(folder)) {
		folder = trimmed;
	}
	if (folder.scheme === Schemas.file && folder.authority && /^\/[^/]+\/$/.test(folder.path)) {
		folder = folder.with({ path: folder.path.slice(0, -1) });
	}
	return extUri.getComparisonKey(folder);
}

/**
 * The first of the workspaces, other than the one at `exclude` and those whose file is missing, whose folders are the given
 * folders, in any order: a folder matches whatever its trailing separators, and its casing where `extUri` ignores it. No
 * folders match no workspace.
 */
export function findWorkspaceWithSameFolders<T extends { readonly uri: URI; readonly folders: readonly URI[]; readonly missing?: boolean }>(folders: readonly URI[], workspaces: readonly T[], extUri: IExtUri, exclude?: URI): T | undefined {
	const toKeys = (uris: readonly URI[]) => new Set(uris.map(uri => getFolderKey(uri, extUri)));
	const keys = toKeys(folders);
	if (!keys.size) {
		return undefined;
	}
	return workspaces.find(workspace => {
		// The workspace picker cannot open a workspace whose file is missing or cannot be read
		if (workspace.missing || (exclude && extUri.isEqual(workspace.uri, exclude))) {
			return false;
		}
		const candidate = toKeys(workspace.folders);
		return candidate.size === keys.size && [...candidate].every(key => keys.has(key));
	});
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Schemas } from '../../../../base/common/network.js';
import { EditorActivation } from '../../../../platform/editor/common/editor.js';
import { EditorInputCapabilities, EditorsOrder, isEditorInputWithDiffResources, isResourceMergeEditorInput, isSideBySideEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroupView, IInternalEditorOpenOptions } from '../../../browser/parts/editor/editor.js';
import { GroupsOrder, IEditorGroup, IEditorPart } from '../../../services/editor/common/editorGroupsService.js';

/**
 * Where the editors of an editor part are: the editors of each editor group in their order, with the groups in the order in which
 * they appear in the grid, the active editor of each group, and the active group.
 */
export interface IEditorPlacement {
	readonly groups: readonly IEditorGroupPlacement[];

	/** The index of the active group in {@link groups}. */
	readonly activeGroup: number;
}

interface IEditorGroupPlacement {

	/**
	 * The editors of the group in their order, each as its key (see {@link getEditorKey}), without those that have none, which stay
	 * where they are.
	 */
	readonly editors: readonly string[];

	/** The index of the active editor of the group in {@link editors}. */
	readonly activeEditor?: number;
}

export function captureEditorPlacement(part: IEditorPart): IEditorPlacement {
	const groups = part.getGroups(GroupsOrder.GRID_APPEARANCE);

	return {
		groups: groups.map(group => {
			const editors = group.getEditors(EditorsOrder.SEQUENTIAL).flatMap(editor => {
				const key = getEditorKey(editor);
				return key !== undefined ? [{ editor, key }] : [];
			});
			const activeEditor = editors.findIndex(({ editor }) => editor === group.activeEditor);
			return { editors: editors.map(({ key }) => key), ...(activeEditor !== -1 ? { activeEditor } : {}) };
		}),
		activeGroup: groups.indexOf(part.activeGroup),
	};
}

/**
 * Moves the editors that are open in an editor part back into the editor groups that they were in, each after the editor that it
 * followed there, and makes the editors and the group that were active active again. The groups match by the order in which they
 * appear in the grid, so nothing moves when the part has another number of groups. An editor that was in more than one group is
 * copied into the groups that it is missing from. An editor that was closed since is skipped, and an editor that was opened since
 * stays where it is. So does an editor that refuses to move, and the last editor of a group, as the group could close without it.
 * A sticky editor stays sticky. Resolves once each group shows its active editor, also one that a group shows as another editor
 * moved out of it, so that what changes as an editor shows, such as the editor area showing again, has happened.
 * @param canActivateGroup whether the group that was active can become the active group again once the editors show, which brings
 * the window of the part to the front. Opening, moving and copying the editors does not bring it to the front, as the focus can move
 * to another window or another application while they open.
 */
export async function restoreEditorPlacement(part: IEditorPart, placement: IEditorPlacement, canActivateGroup: () => boolean = () => true): Promise<void> {
	// The groups of an editor part are its group views, which take the options of the editor part, such as to keep the window order
	const groups = part.getGroups(GroupsOrder.GRID_APPEARANCE) as IEditorGroupView[];
	if (groups.length !== placement.groups.length) {
		return;
	}

	const placedGroups = new Map<string, Set<IEditorGroupView>>();
	placement.groups.forEach(({ editors }, index) => {
		for (const key of editors) {
			const placed = placedGroups.get(key) ?? new Set<IEditorGroupView>();
			placed.add(groups[index]);
			placedGroups.set(key, placed);
		}
	});

	placement.groups.forEach(({ editors }, index) => {
		const target = groups[index];
		let insertIndex = 0;
		for (const key of editors) {
			if (!findEditor(target, key)) {
				placeEditor(key, target, insertIndex, groups, placedGroups.get(key)!);
			}
			const editor = findEditor(target, key);
			if (editor) {
				insertIndex = target.getIndexOfEditor(editor) + 1;
			}
		}
	});

	// Opening the editor that a group shows waits for it to show, also when the group still opens it as another editor moved out
	await Promise.all(placement.groups.map(async ({ editors, activeEditor }, index) => {
		const group = groups[index];
		const key = activeEditor !== undefined ? editors[activeEditor] : undefined;
		const editor = (key !== undefined ? findEditor(group, key) : undefined) ?? group.activeEditor;
		if (editor) {
			await group.openEditor(editor, { preserveFocus: true, activation: EditorActivation.PRESERVE }, KEEP_WINDOW_ORDER);
		}
	}));

	// A group can close while the editors open
	const activeGroup: IEditorGroupView | undefined = groups[placement.activeGroup];
	if (activeGroup && part.getGroup(activeGroup.id) === activeGroup && activeGroup !== part.activeGroup && canActivateGroup()) {
		part.activateGroup(activeGroup);
	}
}

/** Opens an editor without bringing the window of its group to the front. */
const KEEP_WINDOW_ORDER: IInternalEditorOpenOptions = { preserveWindowOrder: true };

/**
 * Moves the editor with the given key into a group, from a group that it was not in, or else copies it, so that it stays in
 * the groups that it was in.
 */
function placeEditor(key: string, target: IEditorGroupView, insertIndex: number, groups: readonly IEditorGroupView[], placedGroups: ReadonlySet<IEditorGroupView>): void {
	const sources = groups.filter(group => group !== target).flatMap(group => {
		const editor = findEditor(group, key);
		return editor ? [{ group, editor }] : [];
	});
	const moveSource = sources.find(({ group }) => !placedGroups.has(group));
	const source = moveSource ?? sources[0];
	if (!source || (moveSource && (moveSource.group.count === 1 || moveSource.editor.canMove(moveSource.group.id, target.id) !== true))) {
		return;
	}

	// An index in the range of the sticky editors makes an editor sticky, and one after it makes it not sticky
	const sticky = source.group.isSticky(source.editor);
	const options = {
		index: sticky ? Math.min(insertIndex, target.stickyCount) : Math.max(insertIndex, target.stickyCount),
		sticky,
		inactive: true,
		preserveFocus: true,
		activation: EditorActivation.PRESERVE,
	};
	if (moveSource) {
		moveSource.group.moveEditor(moveSource.editor, target, options, KEEP_WINDOW_ORDER);
	} else {
		source.group.copyEditor(source.editor, target, options, KEEP_WINDOW_ORDER);
	}
}

function findEditor(group: IEditorGroup, key: string): EditorInput | undefined {
	return group.getEditors(EditorsOrder.SEQUENTIAL).find(editor => getEditorKey(editor) === key);
}

type EditorIdentity = (string | null | EditorIdentity)[];

/**
 * Returns a key that is the same for editors of the same type, opened with the same editor, on the same resource, and for side by side
 * editors, such as diff editors, on the same sides, for editors that compare resources, on the same resources, and for merge editors,
 * on the same base, inputs and result. It does not depend on the editor instance, so it stays the same when the window restores the
 * editor. Some editors have none, as they cannot be told apart from other editors that way: editors without a resource, such as the
 * preview of a notebook output, as other editors of their type would have the same, editors whose resource the window allocates anew
 * as it restores them, such as terminals, so that another editor can get it, and editors that show more than one editor that are not
 * known here.
 */
function getEditorKey(editor: EditorInput): string | undefined {
	const identity = getEditorIdentity(editor);
	return identity ? JSON.stringify(identity) : undefined;
}

function getEditorIdentity(editor: EditorInput): EditorIdentity | undefined {
	const identity: EditorIdentity = [editor.typeId, editor.editorId ?? null];
	if (isSideBySideEditorInput(editor)) {
		const secondary = getEditorIdentity(editor.secondary);
		const primary = getEditorIdentity(editor.primary);
		return secondary && primary ? [...identity, secondary, primary] : undefined;
	}
	if (isEditorInputWithDiffResources(editor)) {
		return [...identity, editor.diffResources.original.toString(), editor.diffResources.modified.toString()];
	}
	if (editor.hasCapability(EditorInputCapabilities.MultipleEditors)) {
		const untyped = editor.toUntyped();
		return isResourceMergeEditorInput(untyped) ? [...identity, ...[untyped.base, untyped.input1, untyped.input2, untyped.result].map(({ resource }) => resource.toString())] : undefined;
	}
	return editor.resource && editor.resource.scheme !== Schemas.vscodeTerminal ? [...identity, editor.resource.toString()] : undefined;
}

/** Whether a value, read from storage, is an editor placement. */
export function isEditorPlacement(value: unknown): value is IEditorPlacement {
	const candidate = value as IEditorPlacement | undefined;
	return typeof candidate === 'object' && candidate !== null && Array.isArray(candidate.groups) && candidate.groups.every(isEditorGroupPlacement) && Number.isInteger(candidate.activeGroup);
}

function isEditorGroupPlacement(value: unknown): value is IEditorGroupPlacement {
	const candidate = value as IEditorGroupPlacement | undefined;
	return typeof candidate === 'object' && candidate !== null && Array.isArray(candidate.editors) && candidate.editors.every(editor => typeof editor === 'string') && (candidate.activeEditor === undefined || Number.isInteger(candidate.activeEditor));
}

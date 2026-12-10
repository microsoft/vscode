/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { EditorExtensions, EditorsOrder, IEditorFactoryRegistry } from '../../../../common/editor.js';
import { EditorGroupLayout, GroupOrientation, GroupsOrder, IEditorGroupsService, IEditorPart } from '../../../../services/editor/common/editorGroupsService.js';
import { createEditorParts, registerTestEditor, TestFileEditorInput, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { captureEditorPlacement, restoreEditorPlacement } from '../../browser/editorPlacement.js';

suite('Named layouts: editor placement', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const TYPE_ID = 'namedLayoutsEditorPlacementInput';
	const singleGroup: EditorGroupLayout = { orientation: GroupOrientation.HORIZONTAL, groups: [{}] };
	const twoGroups: EditorGroupLayout = { orientation: GroupOrientation.HORIZONTAL, groups: [{}, {}] };
	const threeGroups: EditorGroupLayout = { orientation: GroupOrientation.HORIZONTAL, groups: [{}, {}, {}] };

	/** Creates the main editor part of a window, which records the errors that it shows, such as when an editor refuses to move. */
	async function createPart(disposables: DisposableStore): Promise<{ part: IEditorPart; errors: string[] }> {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const errors: string[] = [];
		instantiationService.stub(IDialogService, new class extends mock<IDialogService>() {
			override async error(message: string): Promise<void> { errors.push(message); }
		}());
		disposables.add(registerTestEditor('namedLayoutsEditorPlacementEditor', [new SyncDescriptor(TestFileEditorInput)], TYPE_ID));
		instantiationService.invokeFunction(accessor => Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).start(accessor));
		const parts = await createEditorParts(instantiationService, disposables);
		instantiationService.stub(IEditorGroupsService, parts);
		return { part: parts.testMainPart, errors };
	}

	/** Creates the editors, each on the resource of its name, as the window restores them: new instances that show the same. */
	function createEditors<T extends string>(disposables: DisposableStore, ...names: T[]): Record<T, TestFileEditorInput> {
		return Object.fromEntries(names.map(name => [name, disposables.add(new TestFileEditorInput(URI.file(`/${name}`), TYPE_ID))])) as Record<T, TestFileEditorInput>;
	}

	/** The editors of each group in their order, with the groups in the order in which they appear, and what is active. */
	function getPlacement(part: IEditorPart) {
		const groups = part.getGroups(GroupsOrder.GRID_APPEARANCE);
		const name = (editor: { readonly resource?: URI } | null) => editor?.resource?.path.slice(1);
		return {
			groups: groups.map(group => group.getEditors(EditorsOrder.SEQUENTIAL).map(editor => `${name(editor)}${group.isSticky(editor) ? ' (sticky)' : ''}`)),
			activeEditors: groups.map(group => name(group.activeEditor)),
			activeGroup: groups.indexOf(part.activeGroup),
		};
	}

	test('editors move back into the groups that they were in, each after the editor that it followed, and the editors and the group that were active are active again; an editor that was opened since stays where it is', async () => {
		const disposables = store.add(new DisposableStore());
		const { part } = await createPart(disposables);
		part.applyLayout(twoGroups);
		const [left, right] = part.getGroups(GroupsOrder.GRID_APPEARANCE);
		const editors = createEditors(disposables, 'a', 'b', 'c', 'd', 'e');
		await left.openEditor(editors.a, { pinned: true });
		await left.openEditor(editors.b, { pinned: true });
		await left.openEditor(editors.a);
		await right.openEditor(editors.c, { pinned: true });
		await right.openEditor(editors.d, { pinned: true });
		part.activateGroup(right);
		const placement = captureEditorPlacement(part);

		// Another layout with one group merges the editors into it, and one is opened there; then the layout applies again
		part.applyLayout(singleGroup);
		await part.activeGroup.openEditor(editors.e, { pinned: true });
		part.applyLayout(twoGroups);
		await restoreEditorPlacement(part, placement, false);

		assert.deepStrictEqual(getPlacement(part), {
			groups: [['a', 'b', 'e'], ['c', 'd']],
			activeEditors: ['a', 'd'],
			activeGroup: 1,
		});
	});

	test('an editor that was in two groups is copied back; an editor that was closed is skipped, and an editor that refuses to move stays, without an error', async () => {
		const disposables = store.add(new DisposableStore());
		const { part, errors } = await createPart(disposables);
		part.applyLayout(threeGroups);
		const [first, second, third] = part.getGroups(GroupsOrder.GRID_APPEARANCE);
		const editors = createEditors(disposables, 'a', 'shared', 'closed', 'vetoed', 'c');
		await first.openEditor(editors.a, { pinned: true });
		await first.openEditor(editors.shared, { pinned: true });
		for (const editor of [editors.shared, editors.closed, editors.vetoed]) {
			await second.openEditor(editor, { pinned: true });
		}
		await third.openEditor(editors.c, { pinned: true });
		const placement = captureEditorPlacement(part);

		part.applyLayout(singleGroup);
		await part.activeGroup.closeEditor(editors.closed);
		editors.vetoed.setMoveDisabled('Cannot move.');
		part.applyLayout(threeGroups);
		await restoreEditorPlacement(part, placement, false);

		assert.deepStrictEqual({ groups: getPlacement(part).groups, errors }, { groups: [['a', 'shared', 'vetoed'], ['shared'], ['c']], errors: [] });
	});

	test('a sticky editor stays sticky, and an editor that moves in front of the sticky editors of its group does not become sticky', async () => {
		const disposables = store.add(new DisposableStore());
		const { part } = await createPart(disposables);
		part.applyLayout(twoGroups);
		const [left, right] = part.getGroups(GroupsOrder.GRID_APPEARANCE);
		const editors = createEditors(disposables, 'c', 'a', 'sticky', 'b');
		await left.openEditor(editors.c, { pinned: true });
		await left.openEditor(editors.a, { pinned: true });
		await right.openEditor(editors.sticky, { pinned: true, sticky: true });
		await right.openEditor(editors.b, { pinned: true });
		const placement = captureEditorPlacement(part);

		// In another layout with the same groups, the sticky editor moves to the first group and the first editor to the second
		right.moveEditor(editors.sticky, left);
		left.moveEditor(editors.c, right);
		const moved = getPlacement(part).groups;
		await restoreEditorPlacement(part, placement, false);

		assert.deepStrictEqual({ moved, restored: getPlacement(part).groups }, {
			moved: [['sticky (sticky)', 'a'], ['b', 'c']],
			restored: [['c', 'a'], ['sticky (sticky)', 'b']],
		});
	});

	test('nothing moves when the number of groups differs, and the last editor of a group stays, so that the group does not close', async () => {
		const disposables = store.add(new DisposableStore());
		const { part } = await createPart(disposables);
		part.applyLayout(twoGroups);
		const [left, right] = part.getGroups(GroupsOrder.GRID_APPEARANCE);
		const editors = createEditors(disposables, 'a', 'b');
		await left.openEditor(editors.a, { pinned: true });
		await right.openEditor(editors.b, { pinned: true });
		const placement = captureEditorPlacement(part);

		part.applyLayout(singleGroup);
		await restoreEditorPlacement(part, placement, false);
		const withFewerGroups = getPlacement(part).groups;
		part.applyLayout(threeGroups);
		await restoreEditorPlacement(part, placement, false);
		const withMoreGroups = getPlacement(part).groups;

		// The editor of the second group is the only one left in the first
		await part.activeGroup.closeEditor(editors.a);
		part.applyLayout(twoGroups);
		await restoreEditorPlacement(part, placement, false);

		assert.deepStrictEqual({ withFewerGroups, withMoreGroups, lastEditor: getPlacement(part).groups }, {
			withFewerGroups: [['a', 'b']],
			withMoreGroups: [['a', 'b'], [], []],
			lastEditor: [['b'], []],
		});
	});
});

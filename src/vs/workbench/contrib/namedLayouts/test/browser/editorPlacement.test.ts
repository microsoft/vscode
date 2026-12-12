/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { EditorExtensions, EditorInputCapabilities, EditorsOrder, IEditorFactoryRegistry, IEditorInputWithDiffResources, IResourceMergeEditorInput } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { EditorGroupLayout, GroupOrientation, GroupsOrder, IEditorGroupsService, IEditorPart } from '../../../../services/editor/common/editorGroupsService.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { createEditorParts, registerTestEditor, TestFileEditorInput, TestHostService, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { captureEditorPlacement, restoreEditorPlacement } from '../../browser/editorPlacement.js';

suite('Named layouts: editor placement', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const TYPE_ID = 'namedLayoutsEditorPlacementInput';
	const OTHER_TYPE_ID = 'namedLayoutsEditorPlacementOtherInput';
	const singleGroup: EditorGroupLayout = { orientation: GroupOrientation.HORIZONTAL, groups: [{}] };
	const twoGroups: EditorGroupLayout = { orientation: GroupOrientation.HORIZONTAL, groups: [{}, {}] };
	const threeGroups: EditorGroupLayout = { orientation: GroupOrientation.HORIZONTAL, groups: [{}, {}, {}] };

	/** An editor without a resource, such as the preview of a notebook output. */
	class PreviewEditorInput extends EditorInput {
		constructor(private readonly name: string) { super(); }
		override get typeId(): string { return OTHER_TYPE_ID; }
		override get resource(): undefined { return undefined; }
		override getName(): string { return this.name; }
	}

	/** An editor that compares two resources, such as the diff of a custom editor, with the modified one as its resource. */
	class ComparisonEditorInput extends EditorInput implements IEditorInputWithDiffResources {
		constructor(private readonly original: URI, private readonly modified: URI) { super(); }
		override get typeId(): string { return OTHER_TYPE_ID; }
		override get resource(): URI { return this.modified; }
		get diffResources() { return { original: this.original, modified: this.modified }; }
		override getName(): string { return `${this.original.path.slice(1)}-${this.modified.path.slice(1)}`; }
	}

	/** An editor that merges resources into a result, which is its resource, as the merge editor does. */
	class MergeEditorLikeInput extends EditorInput {
		constructor(private readonly input1: URI, private readonly result: URI) { super(); }
		override get typeId(): string { return OTHER_TYPE_ID; }
		override get resource(): URI { return this.result; }
		override get capabilities(): EditorInputCapabilities { return EditorInputCapabilities.MultipleEditors; }
		override toUntyped(): IResourceMergeEditorInput {
			return { base: { resource: URI.file('/base') }, input1: { resource: this.input1 }, input2: { resource: URI.file('/mine') }, result: { resource: this.result } };
		}
		override getName(): string { return `merge ${this.input1.path.slice(1)}`; }
	}

	/** An editor that shows only once `opening` resolves, while it is set. */
	class SlowEditorInput extends TestFileEditorInput {
		opening: DeferredPromise<null> | undefined;
		override resolve(): Promise<null> { return this.opening?.p ?? Promise.resolve(null); }
	}

	/** A host that counts how often a window is brought to the front. */
	class WindowOrderRecordingHostService extends TestHostService {
		windowsBroughtToFront = 0;
		override async moveTop(): Promise<void> { this.windowsBroughtToFront++; }
	}

	/**
	 * Creates the main editor part of a window, which records the errors that it shows, such as when an editor refuses to move, and
	 * how often it brings its window to the front.
	 */
	async function createPart(disposables: DisposableStore): Promise<{ part: IEditorPart; errors: string[]; hostService: WindowOrderRecordingHostService }> {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const errors: string[] = [];
		instantiationService.stub(IDialogService, new class extends mock<IDialogService>() {
			override async error(message: string): Promise<void> { errors.push(message); }
		}());
		const hostService = new WindowOrderRecordingHostService();
		instantiationService.stub(IHostService, hostService);
		disposables.add(registerTestEditor('namedLayoutsEditorPlacementEditor', [new SyncDescriptor(TestFileEditorInput), new SyncDescriptor(PreviewEditorInput), new SyncDescriptor(ComparisonEditorInput), new SyncDescriptor(MergeEditorLikeInput)], TYPE_ID));
		instantiationService.invokeFunction(accessor => Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).start(accessor));
		const parts = await createEditorParts(instantiationService, disposables);
		instantiationService.stub(IEditorGroupsService, parts);
		return { part: parts.testMainPart, errors, hostService };
	}

	/** Creates the editors, each on the resource of its name, as the window restores them: new instances that show the same. */
	function createEditors<T extends string>(disposables: DisposableStore, ...names: T[]): Record<T, TestFileEditorInput> {
		return Object.fromEntries(names.map(name => [name, disposables.add(new TestFileEditorInput(URI.file(`/${name}`), TYPE_ID))])) as Record<T, TestFileEditorInput>;
	}

	/** The editors of each group in their order, with the groups in the order in which they appear, and what is active. */
	function getPlacement(part: IEditorPart) {
		const groups = part.getGroups(GroupsOrder.GRID_APPEARANCE);
		const name = (editor: EditorInput | null) => editor instanceof TestFileEditorInput ? editor.resource.path.slice(1) : editor?.getName();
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
		await restoreEditorPlacement(part, placement);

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
		await restoreEditorPlacement(part, placement);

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
		await restoreEditorPlacement(part, placement);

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
		await restoreEditorPlacement(part, placement);
		const withFewerGroups = getPlacement(part).groups;
		part.applyLayout(threeGroups);
		await restoreEditorPlacement(part, placement);
		const withMoreGroups = getPlacement(part).groups;

		// The editor of the second group is the only one left in the first
		await part.activeGroup.closeEditor(editors.a);
		part.applyLayout(twoGroups);
		await restoreEditorPlacement(part, placement);

		assert.deepStrictEqual({ withFewerGroups, withMoreGroups, lastEditor: getPlacement(part).groups }, {
			withFewerGroups: [['a', 'b']],
			withMoreGroups: [['a', 'b'], [], []],
			lastEditor: [['b'], []],
		});
	});

	test('an editor that cannot be told apart from others stays where it is: one without a resource, such as the preview of a notebook output, and one whose resource the window allocates anew, such as a terminal; editors that compare or merge resources are told apart by all of them', async () => {
		const disposables = store.add(new DisposableStore());
		const { part } = await createPart(disposables);
		part.applyLayout(twoGroups);
		const [left, right] = part.getGroups(GroupsOrder.GRID_APPEARANCE);
		const editors = createEditors(disposables, 'a', 'b');
		const [first, second] = ['first output', 'second output'].map(name => disposables.add(new PreviewEditorInput(name)));
		const terminal = disposables.add(new TestFileEditorInput(URI.from({ scheme: Schemas.vscodeTerminal, path: '/terminal' }), TYPE_ID));
		const [withOriginal, withOther] = ['original', 'other'].map(original => disposables.add(new ComparisonEditorInput(URI.file(`/${original}`), URI.file('/modified'))));
		const [mergeTheirs, mergeOther] = ['theirs', 'other'].map(input => disposables.add(new MergeEditorLikeInput(URI.file(`/${input}`), URI.file('/result'))));
		for (const editor of [first, editors.a, withOriginal, mergeTheirs]) {
			await left.openEditor(editor, { pinned: true });
		}
		for (const editor of [second, terminal, editors.b, withOther, mergeOther]) {
			await right.openEditor(editor, { pinned: true });
		}
		const placement = captureEditorPlacement(part);

		part.applyLayout(singleGroup);
		part.applyLayout(twoGroups);
		await restoreEditorPlacement(part, placement);

		assert.deepStrictEqual(getPlacement(part).groups, [
			['first output', 'a', 'original-modified', 'merge theirs', 'second output', 'terminal'],
			['b', 'other-modified', 'merge other'],
		]);
	});

	test('a group that closes while the editors open does not become the active group', async () => {
		const disposables = store.add(new DisposableStore());
		const { part } = await createPart(disposables);
		part.applyLayout(twoGroups);
		const [left, right] = part.getGroups(GroupsOrder.GRID_APPEARANCE);
		const editors = createEditors(disposables, 'a', 'b');
		const slow = disposables.add(new SlowEditorInput(URI.file('/slow'), TYPE_ID));
		await left.openEditor(editors.a, { pinned: true });
		await left.openEditor(slow, { pinned: true });
		await right.openEditor(editors.b, { pinned: true });
		part.activateGroup(right);
		const placement = captureEditorPlacement(part);

		// The first group shows another editor, so that its active editor opens again, slowly
		await left.openEditor(editors.a);
		slow.opening = new DeferredPromise<null>();
		const restored = restoreEditorPlacement(part, placement);
		part.removeGroup(right);
		slow.opening.complete(null);
		await restored;

		assert.deepStrictEqual({ groups: getPlacement(part).groups, activeGroupInPart: part.getGroups(GroupsOrder.GRID_APPEARANCE).includes(part.activeGroup) }, {
			groups: [['a', 'slow', 'b']],
			activeGroupInPart: true,
		});
	});

	test('resolves once each group shows its active editor, also a group that shows another editor as its active editor moved out of it', async () => {
		const disposables = store.add(new DisposableStore());
		const { part } = await createPart(disposables);
		part.applyLayout(twoGroups);
		const [left, right] = part.getGroups(GroupsOrder.GRID_APPEARANCE);
		const editors = createEditors(disposables, 'a', 'b');
		await left.openEditor(editors.a, { pinned: true });
		await right.openEditor(editors.b, { pinned: true });
		part.activateGroup(right);
		const placement = captureEditorPlacement(part);

		// Merging makes the editor of the second group the active editor of the first, so that it moves out of it as it is active
		part.applyLayout(singleGroup);
		part.applyLayout(twoGroups);
		const shown: string[] = [];
		for (const group of part.getGroups(GroupsOrder.GRID_APPEARANCE)) {
			disposables.add(group.onDidActiveEditorChange(({ editor }) => shown.push(editor?.resource?.path.slice(1) ?? 'none')));
		}
		await restoreEditorPlacement(part, placement);
		const whenRestored = [...shown].sort();
		await timeout(0);

		assert.deepStrictEqual({ whenRestored, later: shown.slice(whenRestored.length), groups: getPlacement(part).groups }, {
			whenRestored: ['a', 'b'],
			later: [],
			groups: [['a'], ['b']],
		});
	});

	test('restoring does not bring the window to the front, as the focus can be in another window or application: neither by moving or copying an editor into an empty group, nor by showing the editor that was active', async () => {
		const disposables = store.add(new DisposableStore());
		const { part, hostService } = await createPart(disposables);
		part.applyLayout(threeGroups);
		const [first, second, third] = part.getGroups(GroupsOrder.GRID_APPEARANCE);
		const editors = createEditors(disposables, 'a', 'b', 'c', 'shared');
		await first.openEditor(editors.a, { pinned: true });
		await first.openEditor(editors.b, { pinned: true });
		await first.openEditor(editors.shared, { pinned: true });
		await first.openEditor(editors.a);
		await second.openEditor(editors.c, { pinned: true });
		await third.openEditor(editors.shared, { pinned: true });
		const placement = captureEditorPlacement(part);

		// Merging leaves the groups that the layout adds again empty, and the first group shows another editor than it did
		part.applyLayout(singleGroup);
		await part.activeGroup.openEditor(editors.b);
		part.applyLayout(threeGroups);
		hostService.windowsBroughtToFront = 0;
		await restoreEditorPlacement(part, placement, () => false);

		assert.deepStrictEqual({ ...getPlacement(part), windowsBroughtToFront: hostService.windowsBroughtToFront }, {
			groups: [['a', 'b', 'shared'], ['c'], ['shared']],
			activeEditors: ['a', 'c', 'shared'],
			activeGroup: 0,
			windowsBroughtToFront: 0,
		});
	});
});

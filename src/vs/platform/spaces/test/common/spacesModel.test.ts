/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { getDefaultSpaceName } from '../../common/spaces.js';
import { SpacesModel } from '../../common/spacesModel.js';

suite('SpacesModel', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let clock: number;
	let idCounter: number;

	function createModel(): SpacesModel {
		clock = 1000;
		idCounter = 0;
		return store.add(new SpacesModel(() => `space-${++idCounter}`, () => clock));
	}

	const folderA = { kind: 'folder' as const, uri: URI.file('/work/project-a') };
	const folderB = { kind: 'folder' as const, uri: URI.file('/work/project-b') };
	const workspaceC = { kind: 'workspace' as const, uri: URI.file('/work/project-c.code-workspace') };

	test('add creates inactive space with default name and is idempotent per window', () => {
		const model = createModel();

		const a = model.add({ windowId: 1, workspace: folderA });
		const activeAfterAdd = model.getActiveSpace();

		const again = model.add({ windowId: 1, workspace: folderB });

		assert.deepStrictEqual(
			{ id: a.id, name: a.name, windowId: a.windowId, state: a.state, createdAt: a.createdAt, active: activeAfterAdd, againId: again.id, spaces: model.snapshot().spaces.length },
			{ id: 'space-1', name: 'project-a', windowId: 1, state: 'inactive', createdAt: 1000, active: undefined, againId: 'space-1', spaces: 1 }
		);
	});

	test('default names for folders, workspaces and empty spaces', () => {
		const model = createModel();

		assert.deepStrictEqual(
			[
				getDefaultSpaceName(folderA, 1),
				getDefaultSpaceName(workspaceC, 1),
				getDefaultSpaceName(undefined, 3),
				getDefaultSpaceName({ kind: 'untitledWorkspace', uri: URI.file('/user-data/Workspaces/1/workspace.json') }, 1),
				model.add({ windowId: 1 }).name,
				model.add({ windowId: 2 }).name
			],
			['project-a', 'project-c', 'Empty Space 3', 'Untitled (Workspace)', 'Empty Space 1', 'Empty Space 2']
		);
	});

	test('activate is exclusive and returns previous space', () => {
		const model = createModel();
		const a = model.add({ windowId: 1, workspace: folderA });
		const b = model.add({ windowId: 2, workspace: folderB });

		const first = model.activate(a.id);

		clock = 2000;
		const second = model.activate(b.id);

		const snapshot = model.snapshot();
		assert.deepStrictEqual(
			{
				first: { previous: first?.previous, current: first?.current.id },
				second: { previous: second?.previous?.id, current: second?.current.id },
				activeSpaceId: snapshot.activeSpaceId,
				states: snapshot.spaces.map(s => [s.id, s.state]),
				lastActiveAt: [model.getSpace(a.id)?.lastActiveAt, model.getSpace(b.id)?.lastActiveAt],
				unknown: model.activate('unknown')
			},
			{
				first: { previous: undefined, current: a.id },
				second: { previous: a.id, current: b.id },
				activeSpaceId: b.id,
				states: [[a.id, 'inactive'], [b.id, 'active']],
				lastActiveAt: [2000, 2000], // a was left when b became active
				unknown: undefined
			}
		);
	});

	test('activating the active space does not fire change', () => {
		const model = createModel();
		const a = model.add({ windowId: 1 });
		model.activate(a.id);

		let changes = 0;
		store.add(model.onDidChange(() => changes++));
		const result = model.activate(a.id);
		assert.deepStrictEqual({ previous: result?.previous?.id, changes }, { previous: a.id, changes: 0 });
	});

	test('removing the active space suggests most recently active remaining space', () => {
		const model = createModel();
		const a = model.add({ windowId: 1, workspace: folderA });
		const b = model.add({ windowId: 2, workspace: folderB });
		const c = model.add({ windowId: 3, workspace: workspaceC });

		clock = 2000; model.activate(b.id);
		clock = 3000; model.activate(a.id);
		clock = 4000; model.activate(c.id);

		const removal = model.remove(c.id);
		assert.deepStrictEqual(
			{ removed: removal?.removed.id, nextActiveSpace: removal?.nextActiveSpace?.id, active: model.getActiveSpace(), byWindowId: model.getSpaceByWindowId(3) },
			{ removed: c.id, nextActiveSpace: a.id, active: undefined, byWindowId: undefined }
		);
	});

	test('removing the active space suggests the space that was left last, also when activations share a timestamp', () => {
		const model = createModel();
		const a = model.add({ windowId: 1, workspace: folderA });
		const b = model.add({ windowId: 2, workspace: folderB });
		const c = model.add({ windowId: 3, workspace: workspaceC });

		model.activate(c.id);
		model.activate(b.id);
		model.activate(a.id); // all in the same millisecond, e.g. from a keybinding that runs several commands

		assert.deepStrictEqual(model.remove(a.id)?.nextActiveSpace?.id, b.id);
	});

	test('removing an inactive space keeps active space', () => {
		const model = createModel();
		const a = model.add({ windowId: 1 });
		const b = model.add({ windowId: 2 });
		model.activate(a.id);

		const removal = model.remove(b.id);
		assert.deepStrictEqual(
			{ nextActiveSpace: removal?.nextActiveSpace, active: model.getActiveSpace()?.id, removeAgain: model.remove(b.id) },
			{ nextActiveSpace: undefined, active: a.id, removeAgain: undefined }
		);
	});

	test('removing last space leaves empty model', () => {
		const model = createModel();
		const a = model.add({ windowId: 1 });
		model.activate(a.id);

		const removal = model.remove(a.id);
		assert.deepStrictEqual(
			{ nextActiveSpace: removal?.nextActiveSpace, snapshot: model.snapshot() },
			{ nextActiveSpace: undefined, snapshot: { spaces: [], activeSpaceId: undefined } }
		);
	});

	test('rename sets custom name; blank name restores default', () => {
		const model = createModel();
		const a = model.add({ windowId: 1, workspace: folderA });

		const afterRename = { result: model.rename(a.id, '  Frontend  '), name: model.getSpace(a.id)?.name };

		model.updateWorkspace(a.id, folderB);
		const afterWorkspaceChange = model.getSpace(a.id)?.name;

		const afterBlankRename = { result: model.rename(a.id, '   '), name: model.getSpace(a.id)?.name };

		assert.deepStrictEqual(
			{ afterRename, afterWorkspaceChange, afterBlankRename, unknown: model.rename('unknown', 'x') },
			{ afterRename: { result: true, name: 'Frontend' }, afterWorkspaceChange: 'Frontend', afterBlankRename: { result: true, name: 'project-b' }, unknown: false }
		);
	});

	test('workspace change updates default name and fires change', () => {
		const model = createModel();
		const a = model.add({ windowId: 1, workspace: folderA });

		let changes = 0;
		store.add(model.onDidChange(() => changes++));

		model.updateWorkspace(a.id, workspaceC);
		const afterChange = { name: model.getSpace(a.id)?.name, kind: model.getSpace(a.id)?.workspace?.kind, changes };

		model.updateWorkspace(a.id, workspaceC);

		assert.deepStrictEqual(
			{ afterChange, changesAfterSameWorkspace: changes },
			{ afterChange: { name: 'project-c', kind: 'workspace', changes: 1 }, changesAfterSameWorkspace: 1 }
		);
	});

	test('snapshots are detached from later mutations', () => {
		const model = createModel();
		const a = model.add({ windowId: 1, workspace: folderA });
		const before = model.snapshot();

		model.activate(a.id);
		model.rename(a.id, 'Renamed');

		assert.deepStrictEqual(
			{ activeSpaceId: before.activeSpaceId, name: before.spaces[0].name, state: before.spaces[0].state },
			{ activeSpaceId: undefined, name: 'project-a', state: 'inactive' }
		);
	});

	test('attention is only recorded for inactive spaces and cleared on activation', () => {
		const model = createModel();
		const a = model.add({ windowId: 1, workspace: folderA });
		const b = model.add({ windowId: 2, workspace: folderB });
		model.activate(a.id);

		const initial = model.getSpace(b.id)?.needsAttention;
		const markActive = { result: model.setNeedsAttention(a.id), needsAttention: model.getSpace(a.id)?.needsAttention };
		const markInactive = { result: model.setNeedsAttention(b.id), needsAttention: model.getSpace(b.id)?.needsAttention, inSnapshot: model.snapshot().spaces.find(space => space.id === b.id)?.needsAttention };

		model.activate(b.id);

		assert.deepStrictEqual(
			{ initial, markActive, markInactive, afterActivation: model.getSpace(b.id)?.needsAttention, unknown: model.setNeedsAttention('unknown') },
			{ initial: false, markActive: { result: false, needsAttention: false }, markInactive: { result: true, needsAttention: true, inSnapshot: true }, afterActivation: false, unknown: false }
		);
	});

	test('attention fires change only when the marker changes', () => {
		const model = createModel();
		const a = model.add({ windowId: 1 });
		const b = model.add({ windowId: 2 });
		model.activate(a.id);

		let changes = 0;
		store.add(model.onDidChange(() => changes++));

		model.setNeedsAttention(b.id);
		model.setNeedsAttention(b.id);
		const afterMark = changes;

		model.activate(b.id);
		assert.deepStrictEqual({ afterMark, afterActivation: changes }, { afterMark: 1, afterActivation: 2 });
	});

	test('rebindWindow moves a space to a replacement window and keeps its identity', () => {
		const model = createModel();
		const a = model.add({ windowId: 1, workspace: folderA });
		const b = model.add({ windowId: 2, workspace: folderB });
		model.activate(a.id);
		model.rename(a.id, 'Frontend');

		const result = model.rebindWindow(a.id, 3);
		const rebound = model.getSpace(a.id);
		const afterRebind = { result, windowId: rebound?.windowId, name: rebound?.name, state: rebound?.state, oldWindow: model.getSpaceByWindowId(1), newWindow: model.getSpaceByWindowId(3)?.id };

		assert.deepStrictEqual(
			{ afterRebind, ontoWindowOfOtherSpace: model.rebindWindow(a.id, 2), otherSpaceWindowId: model.getSpace(b.id)?.windowId, unknown: model.rebindWindow('unknown', 4) },
			{ afterRebind: { result: true, windowId: 3, name: 'Frontend', state: 'active', oldWindow: undefined, newWindow: a.id }, ontoWindowOfOtherSpace: false, otherSpaceWindowId: 2, unknown: false }
		);
	});

	test('fires change for add, activate, rename and remove', () => {
		const model = createModel();
		let changes = 0;
		store.add(model.onDidChange(() => changes++));

		const a = model.add({ windowId: 1 });
		model.add({ windowId: 1 }); // idempotent, no event
		model.activate(a.id);
		model.rename(a.id, 'X');
		model.remove(a.id);

		assert.strictEqual(changes, 4);
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { COPY_ACTIVE_EDITOR_COMMAND_ID, MOVE_ACTIVE_EDITOR_COMMAND_ID, setup as registerEditorCommands } from '../../../../browser/parts/editor/editorCommands.js';
import { GroupDirection, GroupsOrder, IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { createEditorPart, TestEditorInput, workbenchInstantiationService } from '../../workbenchTestServices.js';

// Register the editor commands once while this file loads, like the workbench does at startup.
registerEditorCommands();

suite('Editor Commands', () => {

	const disposables = new DisposableStore();

	teardown(() => {
		disposables.clear();
	});

	async function runCenterCommand(commandId: string, groupCount: number): Promise<number[]> {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const part = await createEditorPart(instantiationService, disposables);
		instantiationService.stub(IEditorGroupsService, part);

		for (let i = 1; i < groupCount; i++) {
			part.addGroup(part.getGroups(GroupsOrder.GRID_APPEARANCE)[i - 1], GroupDirection.RIGHT);
		}

		// Keep a second editor in the source group so moving does not close it
		const firstGroup = part.getGroups(GroupsOrder.GRID_APPEARANCE)[0];
		await firstGroup.openEditor(disposables.add(new TestEditorInput(URI.parse('file://other'), 'testInput')), { pinned: true });
		await firstGroup.openEditor(disposables.add(new TestEditorInput(URI.parse('file://center'), 'testInput')), { pinned: true });
		part.activateGroup(firstGroup);

		instantiationService.invokeFunction(CommandsRegistry.getCommand(commandId)!.handler, { to: 'center', by: 'group' });

		return part.getGroups(GroupsOrder.GRID_APPEARANCE).map(group => group.count);
	}

	test('move active editor to center group', async () => {
		assert.deepStrictEqual([
			await runCenterCommand(MOVE_ACTIVE_EDITOR_COMMAND_ID, 1),
			await runCenterCommand(MOVE_ACTIVE_EDITOR_COMMAND_ID, 2),
			await runCenterCommand(MOVE_ACTIVE_EDITOR_COMMAND_ID, 3),
			await runCenterCommand(MOVE_ACTIVE_EDITOR_COMMAND_ID, 4),
			await runCenterCommand(MOVE_ACTIVE_EDITOR_COMMAND_ID, 5),
		], [
			[2],
			[2, 0],
			[1, 1, 0],
			[1, 1, 0, 0],
			[1, 0, 1, 0, 0],
		]);
	});

	test('copy active editor to center group', async () => {
		assert.deepStrictEqual([
			await runCenterCommand(COPY_ACTIVE_EDITOR_COMMAND_ID, 1),
			await runCenterCommand(COPY_ACTIVE_EDITOR_COMMAND_ID, 2),
			await runCenterCommand(COPY_ACTIVE_EDITOR_COMMAND_ID, 3),
			await runCenterCommand(COPY_ACTIVE_EDITOR_COMMAND_ID, 4),
			await runCenterCommand(COPY_ACTIVE_EDITOR_COMMAND_ID, 5),
		], [
			[2],
			[2, 0],
			[2, 1, 0],
			[2, 1, 0, 0],
			[2, 0, 1, 0, 0],
		]);
	});

	ensureNoDisposablesAreLeakedInTestSuite();
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { OperatingSystem } from '../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IKeyboardLayoutService } from '../../../../../platform/keyboardLayout/common/keyboardLayout.js';
import { TestFileService, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { WorkbenchKeybindingService } from '../../browser/keybindingService.js';
import { MacLinuxKeyboardMapper } from '../../common/macLinuxKeyboardMapper.js';

suite('WorkbenchKeybindingService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('a user Escape binding keeps its native menu accelerator when Caps Lock also produces Escape', async () => {
		const command = 'test.escape';
		const fileService = store.add(new TestFileService());
		fileService.setContent(JSON.stringify([{ key: 'ctrl+enter', command }, { key: 'ctrl+escape', command }]));
		const instantiationService = workbenchInstantiationService({ fileService: () => fileService }, store);
		instantiationService.stub(ICommandService, {});
		const escape = { value: '\x1b', withShift: '\x1b', withAltGr: '\x1b', withShiftAltGr: '\x1b' };
		const mapper = new MacLinuxKeyboardMapper(true, { CapsLock: escape, Escape: escape }, false, OperatingSystem.Linux);
		instantiationService.stub(IKeyboardLayoutService, { getKeyboardMapper: () => mapper, onDidChangeKeyboardLayout: Event.None });
		const service = store.add(instantiationService.createInstance(WorkbenchKeybindingService));
		await Event.toPromise(service.onDidUpdateKeybindings);

		const primary = service.lookupKeybinding(command);
		assert.deepStrictEqual({
			label: primary?.getLabel(),
			accelerator: primary?.getElectronMenuAccelerator(),
			bindings: service.lookupKeybindings(command).map(binding => binding.getDispatchChords()),
		}, {
			label: 'Ctrl+Escape',
			accelerator: 'Ctrl+Escape',
			bindings: [['ctrl+[Escape]'], ['ctrl+[CapsLock]'], ['ctrl+[Enter]']],
		});
	});
});

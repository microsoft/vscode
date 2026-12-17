/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../../common/views.js';
import { IWorkbenchLayoutService, Parts, Position } from '../../../../services/layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../../../services/panecomposite/browser/panecomposite.js';
import { TestLayoutService, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { Direction, ITerminalConfigurationService, ITerminalInstanceService } from '../../browser/terminal.js';
import { TerminalGroup } from '../../browser/terminalGroup.js';

suite('TerminalGroup', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('resizes the secondary side bar in the direction of its actual position', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const resizes: { part: Parts; width: number; height: number }[] = [];
		let position = Position.LEFT;
		instantiationService.stub(IWorkbenchLayoutService, new class extends TestLayoutService {
			override getAuxiliaryBarPosition() { return position; }
			override resizePart(part: Parts, width: number, height: number) { resizes.push({ part, width, height }); }
		}());
		instantiationService.stub(IViewDescriptorService, { getViewLocationById: () => ViewContainerLocation.AuxiliaryBar });
		instantiationService.stub(IPaneCompositePartService, { getPartId: () => Parts.AUXILIARYBAR_PART });
		instantiationService.stub(ITerminalConfigurationService, { getFont: () => upcastPartial<ReturnType<ITerminalConfigurationService['getFont']>>({ charWidth: 8, charHeight: 16 }) });
		instantiationService.stub(ITerminalInstanceService, new class extends mock<ITerminalInstanceService>() { }());

		const group = store.add(instantiationService.createInstance(TerminalGroup, document.createElement('div'), undefined));
		group.resizePane(Direction.Right);
		group.resizePane(Direction.Left);
		position = Position.RIGHT;
		group.resizePane(Direction.Right);
		group.resizePane(Direction.Left);
		position = Position.BOTTOM;
		group.layout(800, 600);
		group.resizePane(Direction.Up);
		group.resizePane(Direction.Down);

		assert.deepStrictEqual(resizes, [32, -32, -32, 32, 64, -64].map(amount => ({
			part: Parts.AUXILIARYBAR_PART, width: amount, height: amount,
		})));
	});
});

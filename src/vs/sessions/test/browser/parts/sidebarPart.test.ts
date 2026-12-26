/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { $, append } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IViewDescriptorService } from '../../../../workbench/common/views.js';
import { Part } from '../../../../workbench/browser/part.js';
import { ViewDescriptorService } from '../../../../workbench/services/views/browser/viewDescriptorService.js';
import { workbenchInstantiationService } from '../../../../workbench/test/browser/workbenchTestServices.js';
import { SidebarPart } from '../../../browser/parts/sidebarPart.js';

suite('Sessions - SidebarPart', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => sinon.restore());

	test('relayouts from the full grid allocation instead of the height reduced for the footer', () => {
		const instantiationService = workbenchInstantiationService({}, disposables);
		const viewDescriptorService = disposables.add(instantiationService.createInstance(ViewDescriptorService));
		instantiationService.stub(IViewDescriptorService, viewDescriptorService);
		const part = disposables.add(instantiationService.createInstance(SidebarPart));
		const container = append(mainWindow.document.body, $('.part.sidebar'));
		disposables.add(toDisposable(() => container.remove()));
		part.create(container);
		Reflect.set(part, 'getFooterHeight', () => 40);

		part.layout(240, 600, 0, 0);
		const layout = sinon.spy(part, 'layout');
		const relayout = Reflect.get(Part.prototype, 'relayout') as (this: Part) => void;
		relayout.call(part);
		relayout.call(part);

		assert.deepStrictEqual(layout.args, [
			[240, 600, 0, 0],
			[240, 600, 0, 0],
		]);
	});
});

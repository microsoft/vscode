/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { $ } from '../../../../../base/browser/dom.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IResolvedProcessInformation } from '../../../../../platform/process/common/process.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ProcessExplorerControl } from '../../browser/processExplorerControl.js';

class TestProcessExplorerControl extends ProcessExplorerControl {

	constructor(
		container: HTMLElement,
		private readonly resolve: () => Promise<IResolvedProcessInformation>,
		@IInstantiationService instantiationService: IInstantiationService,
		@IProductService productService: IProductService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@ICommandService commandService: ICommandService,
		@IClipboardService clipboardService: IClipboardService
	) {
		super(instantiationService, productService, contextMenuService, commandService, clipboardService);

		this.create(container);
	}

	protected override resolveProcesses(): Promise<IResolvedProcessInformation> {
		return this.resolve();
	}
}

suite('ProcessExplorerControl', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	let clock: sinon.SinonFakeTimers;
	let pending: DeferredPromise<IResolvedProcessInformation>[];

	setup(() => {
		clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		pending = [];
	});

	teardown(() => {
		clock.restore();
	});

	function createControl(): TestProcessExplorerControl {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IClipboardService, {});

		return disposables.add(instantiationService.createInstance(TestProcessExplorerControl, $('div'), () => {
			const deferred = new DeferredPromise<IResolvedProcessInformation>();
			pending.push(deferred);
			return deferred.p;
		}));
	}

	test('resolves the processes again after a delay', async () => {
		createControl();
		assert.strictEqual(pending.length, 1);

		pending[0].complete({ processes: [], pidToNames: [] });
		await clock.tickAsync(1000);

		assert.strictEqual(pending.length, 2);
	});

	test('memory leak: does not resolve the processes again when disposed while resolving', async () => {
		const control = createControl();
		assert.strictEqual(pending.length, 1);

		control.dispose();
		pending[0].complete({ processes: [], pidToNames: [] });
		await clock.tickAsync(1000);

		assert.strictEqual(pending.length, 1);
	});
});

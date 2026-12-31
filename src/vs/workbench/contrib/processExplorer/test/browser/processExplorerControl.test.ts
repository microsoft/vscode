/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { $ } from '../../../../../base/browser/dom.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IRemoteAgentService } from '../../../../services/remote/common/remoteAgentService.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { BrowserProcessExplorerControl } from '../../browser/processExplorerControl.js';

suite('ProcessExplorerControl', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	let clock: sinon.SinonFakeTimers;

	setup(() => {
		clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	});

	teardown(() => {
		clock.restore();
	});

	function createControl() {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const getConnection = instantiationService.stub(IRemoteAgentService, 'getConnection', null);
		const control = disposables.add(instantiationService.createInstance(BrowserProcessExplorerControl, $('div')));
		return { control, getConnection };
	}

	test('resolves the processes again after a delay', async () => {
		const { getConnection } = createControl();

		await clock.tickAsync(1000);

		assert.strictEqual(getConnection.callCount, 2);
	});

	test('memory leak: does not resolve the processes again when disposed while resolving', async () => {
		const { control, getConnection } = createControl();

		control.dispose();
		await clock.tickAsync(1000);

		assert.strictEqual(getConnection.callCount, 1);
	});
});

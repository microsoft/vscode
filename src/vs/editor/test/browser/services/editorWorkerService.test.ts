/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { WebWorkerService } from '../../../../platform/webWorker/browser/webWorkerServiceImpl.js';
import { EditorWorkerClient } from '../../../browser/services/editorWorkerService.js';
import { IModelService } from '../../../common/services/model.js';

suite('EditorWorkerClient', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('callers waiting on a worker that fails to load share one in-page fallback', async () => {
		const loading = new DeferredPromise<Worker>();
		const client = store.add(new EditorWorkerClient(loading.p, false, new class extends mock<IModelService>() { }, new WebWorkerService()));

		const proxies = Promise.all([client.workerWithSyncedResources([]), client.workerWithSyncedResources([])]);
		loading.error(new Error('worker failed to load'));
		const [first, second] = await proxies;

		assert.deepStrictEqual({ shared: first === second, ping: await first.$ping() }, { shared: true, ping: 'pong' });
	});
});

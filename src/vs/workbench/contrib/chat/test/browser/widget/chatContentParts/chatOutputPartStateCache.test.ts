/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { WillSaveStateReason } from '../../../../../../../platform/storage/common/storage.js';
import { TestStorageService } from '../../../../../../test/common/workbenchTestServices.js';
import { ChatOutputPartStateCache, IOutputPartState } from '../../../../browser/widget/chatContentParts/chatOutputPartStateCache.js';

suite('ChatOutputPartStateCache', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('restores the state of an output part in the next window session', () => {
		const storageService = disposables.add(new TestStorageService());
		const state: IOutputPartState = { height: 600, webviewState: 'state', showingSource: true, heightHold: { width: 500, contentHash: 42 } };
		new ChatOutputPartStateCache(storageService).set('key', state);
		storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);

		const restored = new ChatOutputPartStateCache(storageService).get('key');
		storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
		assert.deepStrictEqual(restored, state);
	});
});

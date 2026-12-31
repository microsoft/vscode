/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { upcastPartial } from '../../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../../base/test/common/utils.js';
import { IProductService } from '../../../../../../../../platform/product/common/productService.js';
import { InMemoryStorageService } from '../../../../../../../../platform/storage/common/storage.js';
import { getCacheBreakNotices } from '../../../../../browser/widget/input/modelPicker/modelPickerCacheNotices.js';

suite('ModelPickerCacheNotices', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('warns only while a usable prompt cache is warm, not of switching from Auto, and never again once either notice is dismissed', () => {
		const storageService = store.add(new InMemoryStorageService());
		const notices = (chat: Partial<Parameters<typeof getCacheBreakNotices>[0]> = {}) => getCacheBreakNotices({ cacheWarm: true, noModelsAvailable: false, selectedModelIsAuto: false, ...chat }, storageService, upcastPartial<IProductService>({}));
		const shown = (chat?: Parameters<typeof notices>[0]) => {
			const { listNotice, detailsNotice } = notices(chat);
			return { list: !!listNotice, details: !!detailsNotice };
		};
		const before = { warm: shown(), cold: shown({ cacheWarm: false }), empty: shown({ noModelsAvailable: true }), auto: shown({ selectedModelIsAuto: true }) };
		notices().detailsNotice?.dismiss();
		assert.deepStrictEqual({ ...before, dismissed: shown() }, {
			warm: { list: true, details: true },
			cold: { list: false, details: false },
			empty: { list: false, details: false },
			auto: { list: false, details: true },
			dismissed: { list: false, details: false },
		});
	});
});

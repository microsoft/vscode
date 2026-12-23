/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ChatLayoutService } from '../../../browser/widget/chatLayoutService.js';
import { ChatConfiguration } from '../../../common/constants.js';

suite('ChatLayoutService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('maxContentWidth follows chat.maxContentWidth, with 0 meaning no limit', async () => {
		const configurationService = new TestConfigurationService();
		const service = store.add(new ChatLayoutService(configurationService));
		const widths = [service.maxContentWidth.get()];
		for (const value of [1400, 0, 'wide']) {
			await configurationService.setUserConfiguration(ChatConfiguration.MaxContentWidth, value);
			widths.push(service.maxContentWidth.get());
		}

		assert.deepStrictEqual(widths, [950, 1400, Number.POSITIVE_INFINITY, 950]);
	});
});

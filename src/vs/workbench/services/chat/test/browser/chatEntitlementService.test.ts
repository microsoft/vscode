/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { isWeb } from '../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ChatEntitlementService } from '../../common/chatEntitlementService.js';

suite('ChatEntitlementService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	(isWeb ? test : test.skip)('keeps setup hidden in standalone web throughout policy changes', () => {
		const instantiationService = workbenchInstantiationService({
			contextKeyService: () => store.add(new ContextKeyService(new TestConfigurationService())),
		}, store);
		const service = store.add(instantiationService.createInstance(ChatEntitlementService));
		assert.strictEqual(service.context, undefined);

		const hiddenStates = [service.sentiment.hidden];
		store.add(service.onDidChangeSentiment(() => hiddenStates.push(service.sentiment.hidden)));

		service.setForceHidden(false);
		service.setForceHidden(true);
		service.setForceHidden(false);

		assert.deepStrictEqual(hiddenStates, [true]);
		assert.strictEqual(service.sentiment.hidden, true);
	});
});

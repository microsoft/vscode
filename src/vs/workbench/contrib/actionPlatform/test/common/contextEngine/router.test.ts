/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IRouteCandidate, routeTask } from '../../../common/contextEngine/router.js';

suite('ActionPlatform model router', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('picks the cheapest available model that covers the complexity', () => {
		const candidates: IRouteCandidate[] = [
			{ provider: 'p', model: 'cheap', tier: 'low', available: true, costPerMillionTokens: 1 },
			{ provider: 'p', model: 'mid', tier: 'medium', available: true, costPerMillionTokens: 3 },
			{ provider: 'p', model: 'big', tier: 'high', available: true, costPerMillionTokens: 15 },
			{ provider: 'q', model: 'offline', tier: 'high', available: false, costPerMillionTokens: 10 },
		];
		const simple = { filesTouched: 0, appsTouched: 1, descriptionTokens: 100, previousFailures: 0 };
		const hard = { filesTouched: 12, appsTouched: 1, descriptionTokens: 100, previousFailures: 1 };

		assert.deepStrictEqual([
			routeTask(simple, candidates, 1000000),
			routeTask(hard, candidates, 1000000),
			routeTask(simple, [], 1000000),
		], [
			{ provider: 'p', model: 'cheap', complexity: 'low', costEstimate: 1 },
			{ provider: 'p', model: 'big', complexity: 'high', costEstimate: 15 },
			undefined,
		]);
	});
});

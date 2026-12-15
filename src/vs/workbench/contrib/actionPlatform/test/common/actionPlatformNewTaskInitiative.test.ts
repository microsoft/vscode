/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { applyLaneOrder, ILaneOrderChoice, laneOrderError } from '../../common/actionPlatformNewTaskInitiative.js';
import { draftLane, LaneStage } from '../../common/actionPlatformTasks.js';

suite('ActionPlatform new task initiative', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('applies the order to selected lanes and rejects cycles', () => {
		const lanes = ['api', 'web', 'mcp'].map(key => draftLane({ appId: key, appName: key, appKey: key }, 'claude'));
		const order = new Map<string, ILaneOrderChoice>([
			['web', { afterKey: 'api', stage: LaneStage.Merged }],
			['mcp', { afterKey: 'gone', stage: LaneStage.PullRequest }],
		]);
		const cycle = new Map<string, ILaneOrderChoice>([
			['api', { afterKey: 'web', stage: LaneStage.Merged }],
			['web', { afterKey: 'api', stage: LaneStage.Merged }],
		]);

		assert.deepStrictEqual({
			after: applyLaneOrder(lanes, order).map(lane => lane.after),
			valid: laneOrderError(lanes, order),
			cycle: laneOrderError(lanes, cycle) !== undefined,
			single: laneOrderError(lanes.slice(0, 1), cycle),
		}, {
			after: [undefined, { appKey: 'api', stage: LaneStage.Merged }, undefined],
			valid: undefined,
			cycle: true,
			single: undefined,
		});
	});
});

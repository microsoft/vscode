/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildPipeline, PIPELINE_PRESETS, validAskStages } from '../../common/actionPlatformNewTaskPipeline.js';
import { LaneStage } from '../../common/actionPlatformTasks.js';

suite('ActionPlatform new task pipeline', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('ask stages follow the stages a preset reaches', () => {
		assert.deepStrictEqual({
			valid: PIPELINE_PRESETS.map(preset => validAskStages(preset)),
			defaults: buildPipeline('full'),
			filtered: buildPipeline('pullRequest', [LaneStage.ReleaseProd, LaneStage.PullRequest, LaneStage.Commit]),
		}, {
			valid: [
				[LaneStage.Commit, LaneStage.PullRequest, LaneStage.Merge, LaneStage.ReleaseDev, LaneStage.ReleaseProd],
				[LaneStage.Commit, LaneStage.PullRequest, LaneStage.ReleaseDev],
				[LaneStage.Commit, LaneStage.PullRequest],
				[],
			],
			defaults: { preset: 'full', ask: [] },
			filtered: { preset: 'pullRequest', ask: [LaneStage.Commit, LaneStage.PullRequest] },
		});
	});
});

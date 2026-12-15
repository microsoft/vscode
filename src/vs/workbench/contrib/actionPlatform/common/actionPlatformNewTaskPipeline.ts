/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ITaskPipeline, LANE_STAGES, LaneStage, PipelinePreset, pipelineStopsBefore } from './actionPlatformTasks.js';

export const PIPELINE_PRESETS: readonly PipelinePreset[] = ['full', 'testRelease', 'pullRequest', 'agentOnly'];

export const PIPELINE_ASK_STAGES: readonly LaneStage[] = [LaneStage.Commit, LaneStage.PullRequest, LaneStage.Merge, LaneStage.ReleaseDev, LaneStage.ReleaseProd];

export const DEFAULT_PIPELINE_PRESET: PipelinePreset = 'full';

/**
 * The preset a new task starts with: delivery stays on the pull request unless automatic deploy is on.
 */
export function defaultPipelinePreset(autoDeploy: boolean): PipelinePreset {
	return autoDeploy ? DEFAULT_PIPELINE_PRESET : 'pullRequest';
}

/**
 * The stages a preset reaches, in delivery order.
 */
export function pipelineStages(preset: PipelinePreset): readonly LaneStage[] {
	const stop = pipelineStopsBefore(preset);

	return stop ? LANE_STAGES.slice(0, LANE_STAGES.indexOf(stop)) : LANE_STAGES;
}

/**
 * The stages the user can ask to approve before, for a preset.
 */
export function validAskStages(preset: PipelinePreset): readonly LaneStage[] {
	const reached = pipelineStages(preset);

	return PIPELINE_ASK_STAGES.filter(stage => reached.includes(stage));
}

/**
 * The pipeline of a form: the ask list keeps only the stages the preset reaches, in delivery order.
 */
export function buildPipeline(preset: PipelinePreset, ask: readonly LaneStage[] = []): ITaskPipeline {
	return { preset, ask: validAskStages(preset).filter(stage => ask.includes(stage)) };
}

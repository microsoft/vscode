/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ITaskApp, LaneDependencyStage, laneKeyOf, validateLaneOrder } from './actionPlatformTasks.js';

export type InitiativeChoice = 'standalone' | 'existing' | 'new';

export interface ILaneOrderChoice {
	readonly afterKey: string;
	readonly stage: LaneDependencyStage;
}

/**
 * Sets `after` on the lanes whose choice points at another selected lane.
 */
export function applyLaneOrder(lanes: readonly ITaskApp[], order: ReadonlyMap<string, ILaneOrderChoice>): ITaskApp[] {
	const keys = new Set(lanes.map(laneKeyOf));

	return lanes.map(lane => {
		const choice = order.get(laneKeyOf(lane));

		return choice && choice.afterKey !== laneKeyOf(lane) && keys.has(choice.afterKey) ? { ...lane, after: { appKey: choice.afterKey, stage: choice.stage } } : lane;
	});
}

/**
 * Why the order of the lanes cannot be used, if it cannot; a single lane has no order.
 */
export function laneOrderError(lanes: readonly ITaskApp[], order: ReadonlyMap<string, ILaneOrderChoice>): string | undefined {
	return lanes.length > 1 ? validateLaneOrder(applyLaneOrder(lanes, order)) : undefined;
}

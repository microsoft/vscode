/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { StringSHA1 } from '../../../../../base/common/hash.js';

export interface ICheckpoint {
	readonly taskId: string;
	readonly stage: string;
	readonly inputHash: string;
	readonly state: Readonly<Record<string, string>>;
	readonly savedAt: number;
}

export interface ICheckpointPort {
	load(taskId: string, stage: string): Promise<ICheckpoint | undefined>;
	save(checkpoint: ICheckpoint): Promise<void>;
}

/**
 * Hashes stage inputs in key order, so the same inputs always give the same hash.
 */
export function hashInputs(inputs: Readonly<Record<string, string>>): string {
	const sha = new StringSHA1();

	for (const key of Object.keys(inputs).sort()) {
		sha.update(`${key}\u0000${inputs[key]}\u0000`);
	}

	return sha.digest();
}

/**
 * Builds a checkpoint for a finished stage.
 */
export function createCheckpoint(taskId: string, stage: string, inputs: Readonly<Record<string, string>>, state: Readonly<Record<string, string>>, savedAt: number): ICheckpoint {
	return { taskId, stage, inputHash: hashInputs(inputs), state, savedAt };
}

/**
 * Returns the saved state when the checkpoint matches the stage and its inputs did not change.
 */
export function restoreCheckpoint(checkpoint: ICheckpoint | undefined, stage: string, inputs: Readonly<Record<string, string>>): Readonly<Record<string, string>> | undefined {
	if (!checkpoint || checkpoint.stage !== stage || checkpoint.inputHash !== hashInputs(inputs)) {
		return undefined;
	}

	return checkpoint.state;
}

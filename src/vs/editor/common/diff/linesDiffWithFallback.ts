/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { onUnexpectedError } from '../../../base/common/errors.js';
import { StopWatch } from '../../../base/common/stopwatch.js';
import type { DiffAlgorithmName } from '../services/editorWorker.js';
import { DiffFallbackReason } from './documentDiffProvider.js';
import { ILinesDiffComputer, ILinesDiffComputerOptions, LinesDiff } from './linesDiffComputer.js';
import { linesDiffComputers } from './linesDiffComputers.js';
import { LinesDiffValidity, verifyLinesDiff } from './verifyLinesDiff.js';

export interface ILinesDiffWithFallback {
	readonly result: LinesDiff;
	readonly validity: LinesDiffValidity | undefined;
	readonly fallback: DiffFallbackReason | undefined;
}

export type LinesDiffWithFallbackComputer = (originalLines: string[], modifiedLines: string[], options: ILinesDiffComputerOptions, verify: boolean) => ILinesDiffWithFallback;

/**
 * Resolves the requested diff algorithm. The returned function computes diffs synchronously, so callers must
 * read the documents only after this promise resolves: model updates can arrive while a backend loads.
 *
 * Diffs from `@vscode/diff` are replaced by the built-in algorithm's diff if the package fails to load or throws,
 * or if `verify` is set and the diff turns out to be invalid. Verification is linear in the document size,
 * so it only happens for sampled diffs. The built-in algorithms are used as is.
 */
export async function resolveLinesDiffComputerWithFallback(
	algorithm: DiffAlgorithmName,
	resolve: (algorithm: DiffAlgorithmName) => ILinesDiffComputer | Promise<ILinesDiffComputer>,
): Promise<LinesDiffWithFallbackComputer> {
	const isPackage = algorithm === 'advanced-external' || algorithm === 'advanced-wasm';
	let computer: ILinesDiffComputer | undefined;
	try {
		computer = await resolve(algorithm);
	} catch (e) {
		if (!isPackage) {
			throw e;
		}
		onUnexpectedError(e);
	}

	return (originalLines, modifiedLines, options, verify) => {
		const stopWatch = StopWatch.create();
		const verifyDiff = (diff: LinesDiff) => verify ? verifyLinesDiff(diff, originalLines, modifiedLines, options.ignoreTrimWhitespace) : undefined;
		const computeBuiltin = (fallback: DiffFallbackReason): ILinesDiffWithFallback => {
			// The fallback only gets the time that the package left (0 means no limit).
			const remainingMs = options.maxComputationTimeMs - stopWatch.elapsed();
			const maxComputationTimeMs = options.maxComputationTimeMs === 0 ? 0 : Math.max(1, remainingMs);
			let result = linesDiffComputers.getDefault().computeDiff(originalLines, modifiedLines, { ...options, maxComputationTimeMs });
			if (options.maxComputationTimeMs !== 0 && remainingMs <= 0 && !result.hitTimeout) {
				// The package used up the time already, even if the fallback finished immediately.
				result = new LinesDiff(result.changes, result.moves, true);
			}
			return { result, validity: verifyDiff(result), fallback };
		};

		if (!computer) {
			return computeBuiltin('error');
		}
		let result: LinesDiff;
		try {
			result = computer.computeDiff(originalLines, modifiedLines, options);
		} catch (e) {
			if (!isPackage) {
				throw e;
			}
			onUnexpectedError(e);
			return computeBuiltin('error');
		}

		const validity = verifyDiff(result);
		if (isPackage && validity === 'invalid') {
			return computeBuiltin('invalid');
		}
		return { result, validity, fallback: undefined };
	};
}

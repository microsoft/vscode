/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { onUnexpectedError } from '../../../base/common/errors.js';
import { StopWatch } from '../../../base/common/stopwatch.js';
import type { DiffAlgorithmName } from '../services/editorWorker.js';
import { DiffBackend, DiffFallbackReason } from './documentDiffProvider.js';
import { ILinesDiffComputer, ILinesDiffComputerOptions, LinesDiff } from './linesDiffComputer.js';
import { linesDiffComputers } from './linesDiffComputers.js';
import { LinesDiffValidity, verifyLinesDiff } from './verifyLinesDiff.js';

export interface ILinesDiffWithFallback {
	readonly result: LinesDiff;
	readonly validity: LinesDiffValidity | undefined;
	readonly fallback: DiffFallbackReason | undefined;
	readonly backend: DiffBackend;
}

export type LinesDiffWithFallbackComputer = (originalLines: string[], modifiedLines: string[], options: ILinesDiffComputerOptions, verify: boolean) => ILinesDiffWithFallback;

/** The backends that callers resolve. The built-in algorithm is only a last resort, see {@link resolveLinesDiffComputerWithFallback}. */
export type ResolvableDiffBackend = Exclude<DiffBackend, 'builtin'>;

/**
 * Resolves the requested diff algorithm. The returned function computes diffs synchronously, so callers must
 * read the documents only after this promise resolves: model updates can arrive while a backend loads.
 *
 * `advanced` and `advanced-wasm` use `@vscode/diff` with wasm and fall back to the package's TypeScript backend
 * if wasm fails to load or throws, or if `verify` is set and the wasm diff turns out to be invalid.
 * Verification is linear in the document size, so it only happens for sampled diffs.
 * `advanced-external` uses the TypeScript backend only. The diff of the last backend is used as is: its errors propagate.
 * Only if `@vscode/diff` cannot be loaded at all, the built-in algorithm computes the diff. `legacy` is used as is.
 */
export async function resolveLinesDiffComputerWithFallback(
	algorithm: DiffAlgorithmName,
	resolve: (backend: ResolvableDiffBackend) => ILinesDiffComputer | Promise<ILinesDiffComputer>,
): Promise<LinesDiffWithFallbackComputer> {
	if (algorithm === 'legacy') {
		const computer = await resolve('legacy');
		return (originalLines, modifiedLines, options, verify) => {
			const result = computer.computeDiff(originalLines, modifiedLines, options);
			return { result, validity: verify ? verifyLinesDiff(result, originalLines, modifiedLines, options.ignoreTrimWhitespace) : undefined, fallback: undefined, backend: 'legacy' };
		};
	}

	const requested: ResolvableDiffBackend[] = algorithm === 'advanced-external' ? ['ts'] : ['wasm', 'ts'];
	const loaded = (await Promise.all(requested.map(async backend => {
		try {
			return { backend, computer: await resolve(backend) };
		} catch (e) {
			reportLoadError(e);
			return undefined;
		}
	}))).filter(b => b !== undefined);

	return (originalLines, modifiedLines, options, verify) => {
		const verifyDiff = (diff: LinesDiff) => verify ? verifyLinesDiff(diff, originalLines, modifiedLines, options.ignoreTrimWhitespace) : undefined;

		if (loaded.length === 0) {
			// TODO: remove the built-in algorithm once telemetry shows that `@vscode/diff` always loads.
			const result = linesDiffComputers.getDefault().computeDiff(originalLines, modifiedLines, options);
			return { result, validity: verifyDiff(result), fallback: 'load', backend: 'builtin' };
		}

		const stopWatch = StopWatch.create();
		let fallback: DiffFallbackReason | undefined = loaded[0].backend === requested[0] ? undefined : 'load';
		for (let i = 0; ; i++) {
			const { backend, computer } = loaded[i];
			const isLast = i === loaded.length - 1;
			// A fallback only gets the time that the previous backends left (0 means no limit).
			const remainingMs = options.maxComputationTimeMs - stopWatch.elapsed();
			const outOfTime = i > 0 && options.maxComputationTimeMs !== 0 && remainingMs <= 0;
			const backendOptions = i === 0 || options.maxComputationTimeMs === 0 ? options : { ...options, maxComputationTimeMs: Math.max(1, remainingMs) };
			let result: LinesDiff;
			try {
				result = computer.computeDiff(originalLines, modifiedLines, backendOptions);
				if (outOfTime && !result.hitTimeout) {
					// The previous backends used up the time, even if this one finished immediately.
					result = new LinesDiff(result.changes, result.moves, true);
				}
			} catch (e) {
				if (isLast) {
					throw e;
				}
				onUnexpectedError(e);
				fallback = 'compute';
				continue;
			}
			const validity = verifyDiff(result);
			if (validity === 'invalid' && !isLast) {
				fallback = 'invalid';
				continue;
			}
			return { result, validity, fallback, backend };
		}
	};
}

const reportedLoadErrors = new WeakSet<object>();

/** Backends load once, so a load error would otherwise be reported again for every diff. */
function reportLoadError(e: unknown): void {
	if (typeof e === 'object' && e !== null) {
		if (reportedLoadErrors.has(e)) {
			return;
		}
		reportedLoadErrors.add(e);
	}
	onUnexpectedError(e);
}

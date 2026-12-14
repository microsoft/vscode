/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { estimateTokens } from '../actionPlatformBriefing.js';
import { redactSecrets } from '../actionPlatformEvents.js';

export interface IOutputOptimizerOptions {
	readonly headLines: number;
	readonly tailLines: number;
	readonly maxRepeat: number;
}

export interface IOptimizedOutput {
	readonly text: string;
	readonly originalTokens: number;
	readonly optimizedTokens: number;
}

export interface IOutputBenchmark {
	readonly samples: number;
	readonly originalTokens: number;
	readonly optimizedTokens: number;
	readonly savedTokens: number;
	readonly ratio: number;
}

export const DEFAULT_OUTPUT_OPTIONS: IOutputOptimizerOptions = { headLines: 40, tailLines: 60, maxRepeat: 2 };

const ERROR_PATTERN = /\b(error|failed|failure|exception|panic|fatal|traceback|assert)/i;

function collapseRepeats(lines: readonly string[], maxRepeat: number): string[] {
	const result: string[] = [];
	let i = 0;

	while (i < lines.length) {
		let j = i;

		while (j < lines.length && lines[j] === lines[i]) {
			j++;
		}

		const run = j - i;

		for (let k = 0; k < Math.min(run, maxRepeat); k++) {
			result.push(lines[i]);
		}

		if (run > maxRepeat) {
			result.push(`[${run - maxRepeat} repeated lines omitted]`);
		}

		i = j;
	}

	return result;
}

/**
 * Shrinks tool or command output: redacts secrets, collapses repeated lines and keeps head, tail and error lines.
 */
export function optimizeOutput(text: string, options: IOutputOptimizerOptions = DEFAULT_OUTPUT_OPTIONS): IOptimizedOutput {
	const lines = collapseRepeats(redactSecrets(text).split('\n'), options.maxRepeat);
	let kept = lines;

	if (lines.length > options.headLines + options.tailLines) {
		const middle = lines.slice(options.headLines, lines.length - options.tailLines);
		const errors = middle.filter(line => ERROR_PATTERN.test(line));
		const omitted = middle.length - errors.length;
		kept = [...lines.slice(0, options.headLines), ...errors, `[${omitted} lines omitted]`, ...lines.slice(lines.length - options.tailLines)];
	}

	const optimized = kept.join('\n');

	return { text: optimized, originalTokens: estimateTokens(text), optimizedTokens: estimateTokens(optimized) };
}

/**
 * Compares estimated token counts of the given samples before and after optimization. Only an estimate on the given input.
 */
export function benchmarkOutputOptimizer(samples: readonly string[], options: IOutputOptimizerOptions = DEFAULT_OUTPUT_OPTIONS): IOutputBenchmark {
	let originalTokens = 0;
	let optimizedTokens = 0;

	for (const sample of samples) {
		const result = optimizeOutput(sample, options);
		originalTokens += result.originalTokens;
		optimizedTokens += result.optimizedTokens;
	}

	const savedTokens = originalTokens - optimizedTokens;

	return { samples: samples.length, originalTokens, optimizedTokens, savedTokens, ratio: originalTokens ? optimizedTokens / originalTokens : 1 };
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { parentPort, workerData } from 'worker_threads';
import { IArcTextReplacement } from '../../../base/common/editArcTracker.js';
import { BugIndicatingError } from '../../../base/common/errors.js';
import { FileAccess, nodeModulesPath } from '../../../base/common/network.js';
import { DateTimeout, InfiniteTimeout, type ITimeout } from '../../../editor/common/diff/defaultLinesDiffComputer/algorithms/diffAlgorithm.js';
import { DefaultLinesDiffComputer } from '../../../editor/common/diff/defaultLinesDiffComputer/defaultLinesDiffComputer.js';
import { createPackageDiffComputer, IPackageDiffComputer } from '../../../editor/common/diff/externalLinesDiffComputer.js';
import type { RangeMapping } from '../../../editor/common/diff/rangeMapping.js';
import type { IDetailedDiffResult, IDiffCountResult, IDiffHunk, IDiffHunksResult } from '../common/diffComputeService.js';

export interface IDiffWorkerData {
	readonly diffModuleUrl: string;
}

let loading: Promise<void> | undefined;
let diffPackage: IPackageDiffComputer | undefined;

export function loadDiffPackage(diffModuleUrl = FileAccess.asFileUri(`${nodeModulesPath}/@vscode/diff/dist/index.js`).toString(true)): Promise<void> {
	return loading ??= (async () => {
		const module: typeof import('@vscode/diff') = await import(diffModuleUrl);
		diffPackage = await createPackageDiffComputer(useWasm => module.createDiffComputer({ useWasm }));
	})();
}

export function computeDiffCounts(originalText: string, modifiedText: string, timeoutMs: number): IDiffCountResult {
	if (!diffPackage) {
		throw new BugIndicatingError('Call loadDiffPackage before computing diff counts.');
	}
	const startTime = Date.now();
	const { added, removed, hitTimeout } = countLineChanges(originalText, modifiedText, timeoutMs === 0 ? InfiniteTimeout.instance : new DateTimeout(timeoutMs));
	const result = diffPackage.computer.computeDiff(originalText, modifiedText, {
		mode: 'raw',
		// The line counts and the character edits share the time budget.
		maxComputationTimeMs: timeoutMs === 0 ? 0 : Math.max(1, timeoutMs - (Date.now() - startTime)),
		computeMoves: false,
	});

	const changes = result.edits.replacements.map(r => ({
		startOffset: r.range.start,
		endOffsetExclusive: r.range.endExclusive,
		newText: r.newText,
	}));
	return { added, removed, changes, hitTimeout: hitTimeout || result.hitTimeout };
}

/**
 * Counts the lines added and removed between two texts as `git diff --numstat` counts them. A line ends after
 * its line feed, so a line that gains or loses its final line break changes, and an empty text has no lines.
 * A CRLF line break counts as a line feed, as git counts it with `core.autocrlf` or `text=auto`. The counts are
 * those of a minimal diff, which git also finds, unless its heuristics cut the search short in a large or
 * repetitive text.
 */
function countLineChanges(originalText: string, modifiedText: string, timeout: ITimeout): { added: number; removed: number; hitTimeout: boolean } {
	const lineIds = new Map<string, number>();
	const getLineIds = (text: string) => (text.replace(/\r\n/g, '\n').match(/[^\n]*\n|[^\n]+$/g) ?? []).map(line => {
		let id = lineIds.get(line);
		if (id === undefined) {
			id = lineIds.size;
			lineIds.set(line, id);
		}
		return id;
	});
	const original = getLineIds(originalText);
	const modified = getLineIds(modifiedText);

	// Only the lines between the lines that start and end both texts are searched.
	let start = 0;
	while (start < original.length && start < modified.length && original[start] === modified[start]) {
		start++;
	}
	let originalEnd = original.length;
	let modifiedEnd = modified.length;
	while (originalEnd > start && modifiedEnd > start && original[originalEnd - 1] === modified[modifiedEnd - 1]) {
		originalEnd--;
		modifiedEnd--;
	}
	const n = originalEnd - start;
	const m = modifiedEnd - start;
	if (n === 0 || m === 0) {
		return { added: m, removed: n, hitTimeout: false };
	}

	// Myers' greedy search for the fewest removed and added lines, see "An O(ND) Difference Algorithm and Its
	// Variations": after d of them, `furthest[max + k]` is the furthest original line x reached on the diagonal
	// k = x - y, where y is the modified line.
	const max = n + m;
	const furthest = new Int32Array(2 * max + 2);
	for (let d = 0; ; d++) {
		if (!timeout.isValid()) {
			return { added: m, removed: n, hitTimeout: true };
		}
		for (let k = -d; k <= d; k += 2) {
			let x = k === -d || (k !== d && furthest[max + k - 1] < furthest[max + k + 1]) ? furthest[max + k + 1] : furthest[max + k - 1] + 1;
			let y = x - k;
			while (x < n && y < m && original[start + x] === modified[start + y]) {
				x++;
				y++;
			}
			furthest[max + k] = x;
			if (x >= n && y >= m) {
				const common = (n + m - d) / 2;
				return { added: m - common, removed: n - common, hitTimeout: false };
			}
		}
	}
}

export function computeDetailedDiff(originalText: string, modifiedText: string, timeoutMs: number): IDetailedDiffResult {
	const { added, removed, hunks, hitTimeout } = computeHunks(originalText, modifiedText, timeoutMs);
	let replacements = hunks.flatMap(hunk => hunk.replacements);
	// The line diff misses changes to line breaks alone, so the whole text is replaced then.
	if (applyReplacements(originalText, replacements) !== modifiedText) {
		replacements = [{ start: 0, endExclusive: originalText.length, text: modifiedText }];
	}
	return { added, removed, replacements, hitTimeout };
}

export function computeDiffHunks(originalText: string, modifiedText: string, timeoutMs: number): IDiffHunksResult {
	const { hunks, hitTimeout } = computeHunks(originalText, modifiedText, timeoutMs);
	return { hunks, hitTimeout };
}

function computeHunks(originalText: string, modifiedText: string, timeoutMs: number): IDiffHunksResult & { readonly added: number; readonly removed: number } {
	const originalLines = originalText.split(/\r\n|\r|\n/);
	const modifiedLines = modifiedText.split(/\r\n|\r|\n/);
	const diffComputer = new DefaultLinesDiffComputer();
	const result = diffComputer.computeDiff(originalLines, modifiedLines, {
		ignoreTrimWhitespace: false,
		maxComputationTimeMs: timeoutMs,
		computeMoves: false,
	});

	let added = 0;
	let removed = 0;
	const originalOffsets = new LineOffsetConverter(originalText);
	const modifiedOffsets = new LineOffsetConverter(modifiedText);
	const hunks: IDiffHunk[] = result.changes.map(change => {
		removed += change.original.length;
		added += change.modified.length;
		const mappings = change.innerChanges ?? [change.toRangeMapping2(originalLines, modifiedLines)];
		const ranges = mappings.map(mapping => toOffsetRanges(mapping, originalOffsets, modifiedOffsets));
		return {
			originalStartLineNumber: change.original.startLineNumber,
			originalEndLineNumberExclusive: change.original.endLineNumberExclusive,
			modifiedStartLineNumber: change.modified.startLineNumber,
			modifiedEndLineNumberExclusive: change.modified.endLineNumberExclusive,
			replacements: ranges.map(({ original, modified }) => ({ ...original, text: modifiedText.substring(modified.start, modified.endExclusive) })),
			reverseReplacements: ranges.map(({ original, modified }) => ({ ...modified, text: originalText.substring(original.start, original.endExclusive) })),
		};
	});

	return { added, removed, hunks, hitTimeout: result.hitTimeout };
}

/** The offsets that `mapping` maps between the original and the modified text. */
function toOffsetRanges(mapping: RangeMapping, originalOffsets: LineOffsetConverter, modifiedOffsets: LineOffsetConverter) {
	return {
		original: {
			start: originalOffsets.getOffset(mapping.originalRange.startLineNumber, mapping.originalRange.startColumn),
			endExclusive: originalOffsets.getOffset(mapping.originalRange.endLineNumber, mapping.originalRange.endColumn),
		},
		modified: {
			start: modifiedOffsets.getOffset(mapping.modifiedRange.startLineNumber, mapping.modifiedRange.startColumn),
			endExclusive: modifiedOffsets.getOffset(mapping.modifiedRange.endLineNumber, mapping.modifiedRange.endColumn),
		},
	};
}

function applyReplacements(value: string, replacements: readonly IArcTextReplacement[]): string {
	let result = '';
	let offset = 0;
	for (const replacement of replacements) {
		result += value.substring(offset, replacement.start);
		result += replacement.text;
		offset = replacement.endExclusive;
	}
	return result + value.substring(offset);
}

class LineOffsetConverter {
	private readonly _lineStarts = [0];

	constructor(private readonly _text: string) {
		const lineBreak = /\r\n|\r|\n/g;
		let match: RegExpExecArray | null;
		while ((match = lineBreak.exec(_text))) {
			this._lineStarts.push(match.index + match[0].length);
		}
	}

	getOffset(lineNumber: number, column: number): number {
		const lineStart = this._lineStarts[Math.min(Math.max(lineNumber - 1, 0), this._lineStarts.length - 1)];
		return Math.min(lineStart + Math.max(column - 1, 0), this._text.length);
	}
}

function main() {
	const port = parentPort;
	if (!port) {
		throw new Error('This module should only be used in a worker thread.');
	}

	const data: IDiffWorkerData = workerData;
	port.on('message', async ({ id, fn, args }: { id: number; fn: string; args: unknown[] }) => {
		try {
			if (fn === 'computeDiffCounts') {
				await loadDiffPackage(data.diffModuleUrl);
				const res = computeDiffCounts(args[0] as string, args[1] as string, args[2] as number);
				port.postMessage({ id, res });
			} else if (fn === 'computeDetailedDiff') {
				const res = computeDetailedDiff(args[0] as string, args[1] as string, args[2] as number);
				port.postMessage({ id, res });
			} else if (fn === 'computeDiffHunks') {
				const res = computeDiffHunks(args[0] as string, args[1] as string, args[2] as number);
				port.postMessage({ id, res });
			} else {
				port.postMessage({ id, err: { message: `Unknown function: ${fn}` } });
			}
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			const stack = err instanceof Error ? err.stack : undefined;
			port.postMessage({ id, err: { message, stack } });
		}
	});
}

if (parentPort) {
	main();
}

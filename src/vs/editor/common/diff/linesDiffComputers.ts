/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { LegacyLinesDiffComputer } from './legacyLinesDiffComputer.js';
import { DefaultLinesDiffComputer } from './defaultLinesDiffComputer/defaultLinesDiffComputer.js';
import { DiffBackend } from './documentDiffProvider.js';
import { getExternalLinesDiffComputer } from './externalLinesDiffComputer.js';
import { ILinesDiffComputer, ILinesDiffComputerOptions, LinesDiff } from './linesDiffComputer.js';
import { LinesDiffWithFallbackComputer, resolveLinesDiffComputerWithFallback } from './linesDiffWithFallback.js';

export const linesDiffComputers = {
	getLegacy: () => new LegacyLinesDiffComputer(),
	/**
	 * The built-in algorithm. Only for raw character changes (`computeDiffWithRawChanges`), which stay on it
	 * until their move to `@vscode/diff` has graduated. Everything else uses `@vscode/diff`.
	 */
	getDefault: () => new DefaultLinesDiffComputer(),
	/** The TypeScript backend of `@vscode/diff`. Rejects only if the package cannot be loaded. */
	getPackageTs: () => getExternalLinesDiffComputer(false),
	/** The wasm backend of `@vscode/diff`. Rejects if wasm cannot be loaded, e.g. with a CSP without `wasm-unsafe-eval`. */
	getPackageWasm: () => getExternalLinesDiffComputer(true),
	/**
	 * Loads `@vscode/diff` ahead of time: before tests that run on fake timers,
	 * and so that {@link computeLinesDiffIfLoaded} has a result for the first diff. Never rejects.
	 */
	preloadPackage: async (): Promise<void> => { await getAdvanced().catch(() => { }); },
} satisfies Record<string, () => ILinesDiffComputer | Promise<ILinesDiffComputer> | Promise<void>>;

export function resolveLinesDiffBackend(backend: DiffBackend): ILinesDiffComputer | Promise<ILinesDiffComputer> {
	switch (backend) {
		case 'legacy': return linesDiffComputers.getLegacy();
		case 'ts': return linesDiffComputers.getPackageTs();
		case 'wasm': return linesDiffComputers.getPackageWasm();
	}
}

let advanced: Promise<LinesDiffWithFallbackComputer> | undefined;
let loadedAdvanced: LinesDiffWithFallbackComputer | undefined;

function getAdvanced(): Promise<LinesDiffWithFallbackComputer> {
	if (!advanced) {
		advanced = resolveLinesDiffComputerWithFallback('advanced', resolveLinesDiffBackend);
		advanced.then(computer => loadedAdvanced = computer, () => { });
	}
	return advanced;
}

/**
 * Computes a diff with the `advanced` algorithm (`@vscode/diff`) on the calling thread.
 * Rejects only if `@vscode/diff` cannot be loaded. Prefer the editor worker for large documents.
 */
export async function computeLinesDiff(originalLines: string[], modifiedLines: string[], options: ILinesDiffComputerOptions): Promise<LinesDiff> {
	return (await getAdvanced())(originalLines, modifiedLines, options, false).result;
}

/**
 * Like {@link computeLinesDiff}, but synchronous: returns `undefined` while `@vscode/diff` is still loading (and starts loading it).
 * Only for callers that cannot wait and have a fallback; see {@link linesDiffComputers.preloadPackage}.
 */
export function computeLinesDiffIfLoaded(originalLines: string[], modifiedLines: string[], options: ILinesDiffComputerOptions): LinesDiff | undefined {
	getAdvanced();
	return loadedAdvanced?.(originalLines, modifiedLines, options, false).result;
}
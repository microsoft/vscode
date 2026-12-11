/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable } from '../../common/lifecycle.js';

interface RandomOverrideEntry {
	readonly generator: () => number;
}

const activeOverrides: RandomOverrideEntry[] = [];
let baseRandom: (() => number) | undefined;

/**
 * Replace `Math.random` with a seeded pseudo-random number generator
 * (mulberry32). Returns a disposable that removes this override and restores
 * the next active override (or the original `Math.random` when none remain),
 * safe for out-of-order and repeated disposal.
 */
export function pushRandomOverwrite(seed: number): IDisposable {
	if (activeOverrides.length === 0) {
		baseRandom = Math.random;
	}
	const entry: RandomOverrideEntry = { generator: mulberry32(seed) };
	activeOverrides.push(entry);
	Math.random = entry.generator;

	let disposed = false;
	return {
		dispose: () => {
			if (disposed) {
				return;
			}
			disposed = true;
			const index = activeOverrides.lastIndexOf(entry);
			if (index !== -1) {
				activeOverrides.splice(index, 1);
			}
			if (activeOverrides.length > 0) {
				Math.random = activeOverrides[activeOverrides.length - 1].generator;
			} else if (baseRandom) {
				Math.random = baseRandom;
				baseRandom = undefined;
			}
		},
	};
}

/**
 * Mulberry32 — a fast, high-quality 32-bit seeded PRNG that produces values in [0, 1).
 * TODO@hediet: Use random.ts
 */
function mulberry32(seed: number): () => number {
	let s = seed | 0;
	return () => {
		s = (s + 0x6D2B79F5) | 0;
		let t = Math.imul(s ^ (s >>> 15), 1 | s);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
	};
}

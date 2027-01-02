/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** A pair of source and rendered line starts for a navigable diff change. */
export interface DiffNavigationStop {
	readonly originalLine: number;
	readonly originalLineCount: number;
	readonly modifiedLine: number;
	readonly modifiedLineCount: number;
}

/** Returns the index of the next or previous navigation stop, wrapping at either end. */
export function findDiffNavigationTarget(stops: readonly DiffNavigationStop[], topLine: number, direction: 'next' | 'previous', lastIndex: number | undefined): number | undefined {
	if (stops.length === 0) {
		return undefined;
	}

	const currentLine = Math.round(topLine);
	if (lastIndex !== undefined && Number.isInteger(lastIndex) && lastIndex >= 0 && lastIndex < stops.length && stops[lastIndex]?.modifiedLine === currentLine) {
		return (lastIndex + (direction === 'next' ? 1 : -1) + stops.length) % stops.length;
	}

	if (direction === 'next') {
		const nextIndex = stops.findIndex(stop => stop.modifiedLine > currentLine);
		return nextIndex === -1 ? 0 : nextIndex;
	}

	for (let index = stops.length - 1; index >= 0; --index) {
		const stop = stops[index];
		if (stop && stop.modifiedLine < currentLine) {
			return index;
		}
	}
	return stops.length - 1;
}

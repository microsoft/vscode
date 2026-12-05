/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ITextBuffer, ITextSnapshot } from '../model.js';

/**
 * Whether two text buffers hold the same text, BOM and EOL, whatever their implementations.
 */
export function textBuffersEqual(a: ITextBuffer, b: ITextBuffer): boolean {
	if (a.getBOM() !== b.getBOM() || a.getEOL() !== b.getEOL() || a.getLength() !== b.getLength() || a.getLineCount() !== b.getLineCount()) {
		return false;
	}
	const snapshotA = a.createSnapshot(false);
	const snapshotB = b.createSnapshot(false);
	let chunkA = '';
	let chunkB = '';
	while (true) {
		if (chunkA.length === 0) {
			chunkA = readNonEmpty(snapshotA);
		}
		if (chunkB.length === 0) {
			chunkB = readNonEmpty(snapshotB);
		}
		if (chunkA.length === 0 || chunkB.length === 0) {
			return chunkA.length === chunkB.length;
		}
		const length = Math.min(chunkA.length, chunkB.length);
		if (chunkA.substring(0, length) !== chunkB.substring(0, length)) {
			return false;
		}
		chunkA = chunkA.substring(length);
		chunkB = chunkB.substring(length);
	}
}

/** The snapshot's next non-empty chunk, or `''` at its end. */
function readNonEmpty(snapshot: ITextSnapshot): string {
	let chunk: string | null;
	while ((chunk = snapshot.read()) !== null) {
		if (chunk.length > 0) {
			return chunk;
		}
	}
	return '';
}

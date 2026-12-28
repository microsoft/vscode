/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { LineRangeMapping } from '../../../../editor/common/diff/rangeMapping.js';
import type { IModelService } from '../../../../editor/common/services/model.js';
import type { IResourceDiffEditorInput } from '../../../common/editor.js';

export const MAX_DIFF_FILE_SIZE_BYTES = 1024 * 1024;

// Untitled names can be reused. Keep identity local to the drop without retaining the text model.
const untitledModelIds = new WeakMap<IResourceDiffEditorInput['original'], string>();

export function createDiffEditorSide(resource: URI | undefined, localModelId: string | undefined): IResourceDiffEditorInput['original'] {
	const side = { resource };
	if (localModelId) {
		untitledModelIds.set(side, localModelId);
	}
	return side;
}

export function canReopenDiffEditor(editor: IResourceDiffEditorInput, modelService: IModelService): boolean {
	return [editor.original, editor.modified].every(side => {
		const resource = side.resource;
		return !!resource && (resource.scheme !== Schemas.untitled || (untitledModelIds.has(side) && untitledModelIds.get(side) === modelService.getModel(resource)?.id));
	});
}

/** Formats line changes as unified diff hunks, merging overlapping or adjacent context. */
export function formatDiffHunks(
	changes: readonly LineRangeMapping[],
	originalLines: readonly string[],
	modifiedLines: readonly string[],
	originalEndsWithNewline: boolean,
	modifiedEndsWithNewline: boolean
): string[] {
	const contextSize = 3;
	const result: string[] = [];
	const hunkGroups: LineRangeMapping[][] = [];
	for (const change of changes) {
		const group = hunkGroups.at(-1);
		if (group && change.original.startLineNumber - group[group.length - 1].original.endLineNumberExclusive <= 2 * contextSize) {
			group.push(change);
		} else {
			hunkGroups.push([change]);
		}
	}

	for (const group of hunkGroups) {
		const firstChange = group[0];
		const lastChange = group[group.length - 1];
		const hunkOrigStart = Math.max(1, firstChange.original.startLineNumber - contextSize);
		const hunkOrigEnd = Math.min(originalLines.length, lastChange.original.endLineNumberExclusive - 1 + contextSize);
		const hunkModStart = Math.max(1, firstChange.modified.startLineNumber - contextSize);
		let origLineNum = hunkOrigStart;
		let modLineNum = hunkModStart;
		const hunkLines: string[] = [];

		const appendLine = (prefix: ' ' | '-' | '+') => {
			const line = prefix === '+' ? modifiedLines[modLineNum - 1] : originalLines[origLineNum - 1];
			hunkLines.push(prefix + line);
			if ((prefix !== '+' && origLineNum === originalLines.length && !originalEndsWithNewline) ||
				(prefix !== '-' && modLineNum === modifiedLines.length && !modifiedEndsWithNewline)) {
				hunkLines.push('\\ No newline at end of file');
			}
			if (prefix !== '+') {
				origLineNum++;
			}
			if (prefix !== '-') {
				modLineNum++;
			}
		};

		for (const change of group) {
			while (origLineNum < change.original.startLineNumber) {
				appendLine(' ');
			}
			while (origLineNum < change.original.endLineNumberExclusive) {
				appendLine('-');
			}
			while (modLineNum < change.modified.endLineNumberExclusive) {
				appendLine('+');
			}
		}
		while (origLineNum <= hunkOrigEnd) {
			appendLine(' ');
		}

		const origCount = origLineNum - hunkOrigStart;
		const modCount = modLineNum - hunkModStart;
		result.push(`@@ -${origCount ? hunkOrigStart : 0},${origCount} +${modCount ? hunkModStart : 0},${modCount} @@`);
		for (const line of hunkLines) {
			result.push(line);
		}
	}

	return result;
}

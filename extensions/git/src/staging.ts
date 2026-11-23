/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { TextDocument, Range, Selection, Uri, TextEditor, TextEditorDiffInformation } from 'vscode';
import { fromGitUri, isGitUri } from './uri';

export interface LineChange {
	readonly originalStartLineNumber: number;
	readonly originalEndLineNumber: number;
	readonly modifiedStartLineNumber: number;
	readonly modifiedEndLineNumber: number;
}

/**
 * A line-addressable view over a string, providing the subset of `TextDocument`
 * behavior that {@link applyLineChanges} relies on.
 */
class LineIndex {
	private readonly lineStarts: number[] = [0];
	private readonly lineEnds: number[] = [];

	constructor(private readonly text: string) {
		for (const match of text.matchAll(/\r\n|\r|\n/g)) {
			this.lineEnds.push(match.index);
			this.lineStarts.push(match.index + match[0].length);
		}
		this.lineEnds.push(text.length);
	}

	get lineCount(): number {
		return this.lineStarts.length;
	}

	lineLength(line: number): number {
		return this.lineEnds[line] - this.lineStarts[line];
	}

	getText(startLine: number, startCharacter: number, endLine: number, endCharacter: number): string {
		// Lines past the end clamp to the end of the content, like TextDocument.getText.
		const offset = (line: number, character: number) => line < this.lineStarts.length ? this.lineStarts[line] + character : this.text.length;
		return this.text.slice(offset(startLine, startCharacter), offset(endLine, endCharacter));
	}
}

export function applyLineChanges(original: string, modified: string, diffs: LineChange[]): string {
	const originalContent = new LineIndex(original);
	const modifiedContent = new LineIndex(modified);
	const result: string[] = [];
	let currentLine = 0;

	for (const diff of diffs) {
		const isInsertion = diff.originalEndLineNumber === 0;
		const isDeletion = diff.modifiedEndLineNumber === 0;

		let endLine = isInsertion ? diff.originalStartLineNumber : diff.originalStartLineNumber - 1;
		let endCharacter = 0;

		// if this is a deletion at the very end of the document,then we need to account
		// for a newline at the end of the last line which may have been deleted
		// https://github.com/microsoft/vscode/issues/59670
		if (isDeletion && diff.originalEndLineNumber === originalContent.lineCount) {
			endLine -= 1;
			endCharacter = originalContent.lineLength(endLine);
		}

		result.push(originalContent.getText(currentLine, 0, endLine, endCharacter));

		if (!isDeletion) {
			let fromLine = diff.modifiedStartLineNumber - 1;
			let fromCharacter = 0;

			// if this is an insertion at the very end of the document,
			// then we must start the next range after the last character of the
			// previous line, in order to take the correct eol
			if (isInsertion && diff.originalStartLineNumber === originalContent.lineCount) {
				fromLine -= 1;
				fromCharacter = modifiedContent.lineLength(fromLine);
			}

			result.push(modifiedContent.getText(fromLine, fromCharacter, diff.modifiedEndLineNumber, 0));
		}

		currentLine = isInsertion ? diff.originalStartLineNumber : diff.originalEndLineNumber;
	}

	result.push(originalContent.getText(currentLine, 0, originalContent.lineCount, 0));

	return result.join('');
}

/**
 * Returns whether replacing the lines of `original` that `changes` cover gives the lines of `modified`.
 * Lines are compared without their line endings and leading or trailing whitespace, which the diff can ignore.
 */
export function areLineChangesUpToDate(original: string, modified: string, changes: LineChange[]): boolean {
	const toLines = (text: string) => text.split(/\r\n|\r|\n/).map(line => line.trim());
	const originalLines = toLines(original);
	const modifiedLines = toLines(modified);
	const result: string[] = [];
	let currentLine = 0;

	for (const change of changes) {
		const isInsertion = change.originalEndLineNumber === 0;
		const start = isInsertion ? change.originalStartLineNumber : change.originalStartLineNumber - 1;
		const end = isInsertion ? start : change.originalEndLineNumber;

		if (start < currentLine || end > originalLines.length || change.modifiedEndLineNumber > modifiedLines.length) {
			return false;
		}

		result.push(...originalLines.slice(currentLine, start), ...modifiedLines.slice(change.modifiedStartLineNumber - 1, change.modifiedEndLineNumber));
		currentLine = end;
	}

	result.push(...originalLines.slice(currentLine));
	return result.length === modifiedLines.length && result.every((line, i) => line === modifiedLines[i]);
}

export function toLineRanges(selections: readonly Selection[], textDocument: TextDocument): Range[] {
	const lineRanges = selections.map(s => {
		const startLine = textDocument.lineAt(s.start.line);
		const endLine = textDocument.lineAt(s.end.line);
		return new Range(startLine.range.start, endLine.range.end);
	});

	lineRanges.sort((a, b) => a.start.line - b.start.line);

	const result = lineRanges.reduce((result, l) => {
		if (result.length === 0) {
			result.push(l);
			return result;
		}

		const [last, ...rest] = result;
		const intersection = l.intersection(last);

		if (intersection) {
			return [intersection, ...rest];
		}

		if (l.start.line === last.end.line + 1) {
			const merge = new Range(last.start, l.end);
			return [merge, ...rest];
		}

		return [l, ...result];
	}, [] as Range[]);

	result.reverse();

	return result;
}

export function getModifiedRange(textDocument: TextDocument, diff: LineChange): Range {
	if (diff.modifiedEndLineNumber === 0) {
		if (diff.modifiedStartLineNumber === 0) {
			return new Range(textDocument.lineAt(diff.modifiedStartLineNumber).range.end, textDocument.lineAt(diff.modifiedStartLineNumber).range.start);
		} else if (textDocument.lineCount === diff.modifiedStartLineNumber) {
			return new Range(textDocument.lineAt(diff.modifiedStartLineNumber - 1).range.end, textDocument.lineAt(diff.modifiedStartLineNumber - 1).range.end);
		} else {
			return new Range(textDocument.lineAt(diff.modifiedStartLineNumber - 1).range.end, textDocument.lineAt(diff.modifiedStartLineNumber).range.start);
		}
	} else {
		return new Range(textDocument.lineAt(diff.modifiedStartLineNumber - 1).range.start, textDocument.lineAt(diff.modifiedEndLineNumber - 1).range.end);
	}
}

export function intersectDiffWithRange(textDocument: TextDocument, diff: LineChange, range: Range): LineChange | null {
	const modifiedRange = getModifiedRange(textDocument, diff);
	const intersection = range.intersection(modifiedRange);

	if (!intersection) {
		return null;
	}

	if (diff.modifiedEndLineNumber === 0) {
		return diff;
	} else {
		const modifiedStartLineNumber = intersection.start.line + 1;
		const modifiedEndLineNumber = intersection.end.line + 1;

		// heuristic: same number of lines on both sides, let's assume line by line
		if (diff.originalEndLineNumber - diff.originalStartLineNumber === diff.modifiedEndLineNumber - diff.modifiedStartLineNumber) {
			const delta = modifiedStartLineNumber - diff.modifiedStartLineNumber;
			const length = modifiedEndLineNumber - modifiedStartLineNumber;

			return {
				originalStartLineNumber: diff.originalStartLineNumber + delta,
				originalEndLineNumber: diff.originalStartLineNumber + delta + length,
				modifiedStartLineNumber,
				modifiedEndLineNumber
			};
		} else {
			return {
				originalStartLineNumber: diff.originalStartLineNumber,
				originalEndLineNumber: diff.originalEndLineNumber,
				modifiedStartLineNumber,
				modifiedEndLineNumber
			};
		}
	}
}

export function invertLineChange(diff: LineChange): LineChange {
	return {
		modifiedStartLineNumber: diff.originalStartLineNumber,
		modifiedEndLineNumber: diff.originalEndLineNumber,
		originalStartLineNumber: diff.modifiedStartLineNumber,
		originalEndLineNumber: diff.modifiedEndLineNumber
	};
}

export function toLineChanges(diffInformation: TextEditorDiffInformation): LineChange[] {
	return diffInformation.changes.map(x => {
		let originalStartLineNumber: number;
		let originalEndLineNumber: number;
		let modifiedStartLineNumber: number;
		let modifiedEndLineNumber: number;

		if (x.original.startLineNumber === x.original.endLineNumberExclusive) {
			// Insertion
			originalStartLineNumber = x.original.startLineNumber - 1;
			originalEndLineNumber = 0;
		} else {
			originalStartLineNumber = x.original.startLineNumber;
			originalEndLineNumber = x.original.endLineNumberExclusive - 1;
		}

		if (x.modified.startLineNumber === x.modified.endLineNumberExclusive) {
			// Deletion
			modifiedStartLineNumber = x.modified.startLineNumber - 1;
			modifiedEndLineNumber = 0;
		} else {
			modifiedStartLineNumber = x.modified.startLineNumber;
			modifiedEndLineNumber = x.modified.endLineNumberExclusive - 1;
		}

		return {
			originalStartLineNumber,
			originalEndLineNumber,
			modifiedStartLineNumber,
			modifiedEndLineNumber
		};
	});
}

export function compareLineChanges(a: LineChange, b: LineChange): number {
	let result = a.modifiedStartLineNumber - b.modifiedStartLineNumber;

	if (result !== 0) {
		return result;
	}

	result = a.modifiedEndLineNumber - b.modifiedEndLineNumber;

	if (result !== 0) {
		return result;
	}

	result = a.originalStartLineNumber - b.originalStartLineNumber;

	if (result !== 0) {
		return result;
	}

	return a.originalEndLineNumber - b.originalEndLineNumber;
}

export function getIndexDiffInformation(textEditor: TextEditor): TextEditorDiffInformation | undefined {
	// Diff Editor (Index)
	return textEditor.diffInformation?.find(diff =>
		diff.original && isGitUri(diff.original) && fromGitUri(diff.original).ref === 'HEAD' &&
		diff.modified && isGitUri(diff.modified) && fromGitUri(diff.modified).ref === '');
}

export function getWorkingTreeDiffInformation(textEditor: TextEditor): TextEditorDiffInformation | undefined {
	// Working tree diff information. Diff Editor (Working Tree) -> Text Editor
	return getDiffInformation(textEditor, '~') ?? getDiffInformation(textEditor, '');
}

export function getWorkingTreeAndIndexDiffInformation(textEditor: TextEditor): TextEditorDiffInformation | undefined {
	return getDiffInformation(textEditor, 'HEAD');
}

function getDiffInformation(textEditor: TextEditor, ref: string): TextEditorDiffInformation | undefined {
	return textEditor.diffInformation?.find(diff => diff.original && isGitUri(diff.original) && fromGitUri(diff.original).ref === ref);
}

export interface DiffEditorSelectionHunkToolbarContext {
	mapping: unknown;
	/**
	 * The original text with the selected modified changes applied.
	*/
	originalWithModifiedChanges: string;

	modifiedUri: Uri;
	originalUri: Uri;
}

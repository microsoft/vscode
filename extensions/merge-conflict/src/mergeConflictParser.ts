/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as vscode from 'vscode';
import * as interfaces from './interfaces';
import { DocumentMergeConflict } from './documentMergeConflict';
import TelemetryReporter from '@vscode/extension-telemetry';

const startHeaderMarker = '<<<<<<<';
const endFooterMarker = '>>>>>>>';
const startHeaderRegex = /^(<{7,})(?: ([\s\S]*))?$/;
const commonAncestorsRegex = /^(\|{7,})(?: ([\s\S]*))?$/;
const splitterRegex = /^(={7,})$/;
const endFooterRegex = /^(>{7,})(?: ([\s\S]*))?$/;

interface IScanMergedConflict {
	markerLength: number;
	startHeader: vscode.TextLine;
	startHeaderName: string;
	commonAncestors: { line: vscode.TextLine; name: string }[];
	splitter?: vscode.TextLine;
	endFooter?: vscode.TextLine;
	endFooterName?: string;
}

export class MergeConflictParser {

	static scanDocument(document: vscode.TextDocument, telemetryReporter: TelemetryReporter): interfaces.IDocumentMergeConflict[] {

		// Scan each line in the document, we already know there is at least a <<<<<<< and
		// >>>>>> marker within the document, we need to group these into conflict ranges.
		// We initially build a scan match, that references the lines of the header, splitter
		// and footer. This is then converted into a full descriptor containing all required
		// ranges.

		let currentConflict: IScanMergedConflict | null = null;
		const conflictDescriptors: interfaces.IDocumentMergeConflictDescriptor[] = [];

		for (let i = 0; i < document.lineCount; i++) {
			const line = document.lineAt(i);

			// Ignore empty lines
			if (!line || line.isEmptyOrWhitespace) {
				continue;
			}

			// Is this a start line? <<<<<<< (7 or more '<' characters)
			const startMatch = startHeaderRegex.exec(line.text);
			if (startMatch) {
				if (currentConflict !== null) {
					// Ignore nested/shorter markers inside a conflict block that uses longer markers
					if (startMatch[1].length < currentConflict.markerLength) {
						continue;
					}

					// Error, we should not see a startMarker before we've seen an endMarker
					currentConflict = null;

					// Give up parsing, anything matched up this to this point will be decorated
					// anything after will not
					break;
				}

				// Create a new conflict starting at this line
				currentConflict = {
					markerLength: startMatch[1].length,
					startHeader: line,
					startHeaderName: startMatch[2] ?? '',
					commonAncestors: []
				};
				continue;
			}

			if (!currentConflict) {
				continue;
			}

			// Are we within a conflict block and is this a common ancestors marker? |||||||
			if (!currentConflict.splitter) {
				const commonAncestorMatch = commonAncestorsRegex.exec(line.text);
				if (commonAncestorMatch && commonAncestorMatch[1].length === currentConflict.markerLength) {
					currentConflict.commonAncestors.push({ line, name: commonAncestorMatch[2] ?? '' });
					continue;
				}

				// Are we within a conflict block and is this a splitter? =======
				const splitterMatch = splitterRegex.exec(line.text);
				if (splitterMatch && splitterMatch[1].length === currentConflict.markerLength) {
					currentConflict.splitter = line;
					continue;
				}
			}

			// Are we within a conflict block and is this a footer? >>>>>>>
			const endMatch = endFooterRegex.exec(line.text);
			if (endMatch && endMatch[1].length === currentConflict.markerLength) {
				currentConflict.endFooter = line;
				currentConflict.endFooterName = endMatch[2] ?? '';

				// Create a full descriptor from the lines that we matched. This can return
				// null if the descriptor could not be completed.
				const completeDescriptor = MergeConflictParser.scanItemTolMergeConflictDescriptor(document, currentConflict);

				if (completeDescriptor !== null) {
					conflictDescriptors.push(completeDescriptor);
				}

				// Reset the current conflict to be empty, so we can match the next
				// starting header marker.
				currentConflict = null;
			}
		}

		return conflictDescriptors
			.filter(Boolean)
			.map(descriptor => new DocumentMergeConflict(descriptor, telemetryReporter));
	}

	private static scanItemTolMergeConflictDescriptor(document: vscode.TextDocument, scanned: IScanMergedConflict): interfaces.IDocumentMergeConflictDescriptor | null {
		// Validate we have all the required lines within the scan item.
		if (!scanned.startHeader || !scanned.splitter || !scanned.endFooter) {
			return null;
		}

		const tokenAfterCurrentBlock: vscode.TextLine = scanned.commonAncestors[0]?.line || scanned.splitter;

		// Assume that descriptor.current.header, descriptor.incoming.header and descriptor.splitter
		// have valid ranges, fill in content and total ranges from these parts.
		// NOTE: We need to shift the decorator range back one character so the splitter does not end up with
		// two decoration colors (current and splitter), if we take the new line from the content into account
		// the decorator will wrap to the next line.
		return {
			current: {
				header: scanned.startHeader.range,
				decoratorContent: new vscode.Range(
					scanned.startHeader.rangeIncludingLineBreak.end,
					MergeConflictParser.shiftBackOneCharacter(document, tokenAfterCurrentBlock.range.start, scanned.startHeader.rangeIncludingLineBreak.end)),
				// Current content is range between header (shifted for linebreak) and splitter or common ancestors mark start
				content: new vscode.Range(
					scanned.startHeader.rangeIncludingLineBreak.end,
					tokenAfterCurrentBlock.range.start),
				name: scanned.startHeaderName
			},
			commonAncestors: scanned.commonAncestors.map((currentToken, index, commonAncestors) => {
				const nextTokenLine = commonAncestors[index + 1]?.line || scanned.splitter;
				return {
					header: currentToken.line.range,
					decoratorContent: new vscode.Range(
						currentToken.line.rangeIncludingLineBreak.end,
						MergeConflictParser.shiftBackOneCharacter(document, nextTokenLine.range.start, currentToken.line.rangeIncludingLineBreak.end)),
					// Each common ancestors block is range between one common ancestors token
					// (shifted for linebreak) and start of next common ancestors token or splitter
					content: new vscode.Range(
						currentToken.line.rangeIncludingLineBreak.end,
						nextTokenLine.range.start),
					name: currentToken.name
				};
			}),
			splitter: scanned.splitter.range,
			incoming: {
				header: scanned.endFooter.range,
				decoratorContent: new vscode.Range(
					scanned.splitter.rangeIncludingLineBreak.end,
					MergeConflictParser.shiftBackOneCharacter(document, scanned.endFooter.range.start, scanned.splitter.rangeIncludingLineBreak.end)),
				// Incoming content is range between splitter (shifted for linebreak) and footer start
				content: new vscode.Range(
					scanned.splitter.rangeIncludingLineBreak.end,
					scanned.endFooter.range.start),
				name: scanned.endFooterName ?? ''
			},
			// Entire range is between current header start and incoming header end (including line break)
			range: new vscode.Range(scanned.startHeader.range.start, scanned.endFooter.rangeIncludingLineBreak.end)
		};
	}

	static containsConflict(document: vscode.TextDocument): boolean {
		if (!document) {
			return false;
		}

		const text = document.getText();
		return text.includes(startHeaderMarker) && text.includes(endFooterMarker);
	}

	static mayHaveAddedConflict(event: vscode.TextDocumentChangeEvent): boolean {
		const [change] = event.contentChanges;
		if (event.contentChanges.length !== 1 || change.text.length > 256 || /[\r\n]/.test(change.text)) {
			return true;
		}

		// A new marker must overlap the inserted text or span the junction at the start of the change
		const { line, character } = change.range.start;
		const margin = startHeaderMarker.length - 1;
		const text = event.document.lineAt(line).text.slice(Math.max(0, character - margin), character + change.text.length + margin);
		return text.includes(startHeaderMarker) || text.includes(endFooterMarker);
	}

	private static shiftBackOneCharacter(document: vscode.TextDocument, range: vscode.Position, unlessEqual: vscode.Position): vscode.Position {
		if (range.isEqual(unlessEqual)) {
			return range;
		}

		let line = range.line;
		let character = range.character - 1;

		if (character < 0) {
			line--;
			character = document.lineAt(line).range.end.character;
		}

		return new vscode.Position(line, character);
	}
}

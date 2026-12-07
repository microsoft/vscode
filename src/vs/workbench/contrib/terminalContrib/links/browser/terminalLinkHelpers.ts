/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IViewportRange, IBufferRange, IBufferLine, IBuffer, IBufferCell, IBufferCellPosition } from '@xterm/xterm';
import { findFirstIdxMonotonousOrArrLen } from '../../../../../base/common/arraysFind.js';
import { IRange } from '../../../../../editor/common/core/range.js';
import { OperatingSystem } from '../../../../../base/common/platform.js';
import { IPath, posix, win32 } from '../../../../../base/common/path.js';
import { ITerminalCapabilityStore, TerminalCapability } from '../../../../../platform/terminal/common/capabilities/capabilities.js';
import { ITerminalLogService } from '../../../../../platform/terminal/common/terminal.js';

/** The text searched by one detector request and its mapping to visible buffer cells. */
export class TerminalLinkLine {
	readonly text: string;
	private readonly _rowEnds: number[] = [];

	constructor(
		private readonly _lines: readonly IBufferLine[],
		private readonly _cols: number,
		private readonly _startLine: number,
	) {
		let text = '';
		const maxRows = Math.min(_lines.length, Math.max(2048, _cols * 2) + 1);
		for (let row = 0; row < maxRows; row++) {
			const line = _lines[row];
			if (line) {
				text += getVisibleLineText(line, _cols);
				if (row < maxRows - 1 && this._rowEnds.length === row) {
					this._rowEnds.push(text.length);
				}
			}
		}
		this.text = text;
	}

	getBufferRange(range: IRange): IBufferRange {
		return {
			start: this._getPosition(range.startColumn, range.startLineNumber, false),
			end: this._getPosition(range.endColumn - 1, range.endLineNumber, true)
		};
	}

	private _cell: IBufferCell | undefined;
	private _row = -1;
	private _x = 0;
	private _column = 1;

	private _getPosition(column: number, lineNumber: number, isEnd: boolean): IBufferCellPosition {
		const row = findFirstIdxMonotonousOrArrLen(this._rowEnds, end => end >= column);
		// Ordered links can resume at the previous cell; overlaps and out-of-order links can rewind.
		if (row !== this._row || column < this._column) {
			this._row = row;
			this._x = 0;
			this._column = (row ? this._rowEnds[row - 1] : 0) + 1;
		}
		const y = this._startLine + lineNumber + row;
		const line = this._lines[row];
		while (column >= this._column && this._x < this._cols && (this._cell = line?.getCell(this._x, this._cell))) {
			const length = this._cell.getChars().length || 1;
			const width = this._cell.getWidth() || 1;
			if (column < this._column + length) {
				return { x: isEnd ? Math.min(this._x + width, this._cols) : this._x + 1, y };
			}
			this._column += length;
			this._x += width;
		}

		// Preserve the unadjusted remainder if the buffer no longer contains the requested cells.
		const offset = this._x + column - this._column;
		return { x: offset % this._cols + 1, y: y + Math.trunc(offset / this._cols) };
	}
}

export function convertBufferRangeToViewport(bufferRange: IBufferRange, viewportY: number): IViewportRange {
	return {
		start: {
			x: bufferRange.start.x - 1,
			y: bufferRange.start.y - viewportY - 1
		},
		end: {
			x: bufferRange.end.x - 1,
			y: bufferRange.end.y - viewportY - 1
		}
	};
}

export function getVisibleLineText(line: IBufferLine, cols: number): string {
	// Non-reflowing buffers can retain cells beyond the visible width after a resize.
	return line.translateToString(true, 0, cols);
}

export function getXtermRangesByAttr(buffer: IBuffer, lineStart: number, lineEnd: number, cols: number): IBufferRange[] {
	let bufferRangeStart: IBufferCellPosition | undefined = undefined;
	let lastFgAttr: number = -1;
	let lastBgAttr: number = -1;
	const ranges: IBufferRange[] = [];
	for (let y = lineStart; y <= lineEnd; y++) {
		const line = buffer.getLine(y);
		if (!line) {
			continue;
		}
		for (let x = 0; x < cols; x++) {
			const cell = line.getCell(x);
			if (!cell) {
				break;
			}
			// HACK: Re-construct the attributes from fg and bg, this is hacky as it relies
			// upon the internal buffer bit layout
			const thisFgAttr = (
				cell.isBold() |
				cell.isInverse() |
				cell.isStrikethrough() |
				cell.isUnderline()
			);
			const thisBgAttr = (
				cell.isDim() |
				cell.isItalic()
			);
			if (lastFgAttr === -1 || lastBgAttr === -1) {
				bufferRangeStart = { x, y };
			} else {
				if (lastFgAttr !== thisFgAttr || lastBgAttr !== thisBgAttr) {
					// TODO: x overflow
					const bufferRangeEnd = { x, y };
					ranges.push({
						start: bufferRangeStart!,
						end: bufferRangeEnd
					});
					bufferRangeStart = { x, y };
				}
			}
			lastFgAttr = thisFgAttr;
			lastBgAttr = thisBgAttr;
		}
	}
	return ranges;
}


// export function positionIsInRange(position: IBufferCellPosition, range: IBufferRange): boolean {
// 	if (position.y < range.start.y || position.y > range.end.y) {
// 		return false;
// 	}
// 	if (position.y === range.start.y && position.x < range.start.x) {
// 		return false;
// 	}
// 	if (position.y === range.end.y && position.x > range.end.x) {
// 		return false;
// 	}
// 	return true;
// }

/**
 * For shells with the CommandDetection capability, the cwd for a command relative to the line of
 * the particular link can be used to narrow down the result for an exact file match.
 */
export function updateLinkWithRelativeCwd(capabilities: ITerminalCapabilityStore, y: number, text: string, osPath: IPath, logService: ITerminalLogService): string[] | undefined {
	const cwd = capabilities.get(TerminalCapability.CommandDetection)?.getCwdForLine(y);
	logService.trace('terminalLinkHelpers#updateLinkWithRelativeCwd cwd', cwd);
	if (!cwd) {
		return undefined;
	}
	const result: string[] = [];
	const sep = osPath.sep;
	if (!text.includes(sep)) {
		result.push(osPath.resolve(cwd + sep + text));
	} else {
		let commonDirs = 0;
		let i = 0;
		const cwdPath = cwd.split(sep).reverse();
		const linkPath = text.split(sep);
		// Get all results as candidates, prioritizing the link with the most common directories.
		// For example if in the directory /home/common and the link is common/file, the result
		// should be: `['/home/common/common/file', '/home/common/file']`. The first is the most
		// likely as cwd detection is active.
		while (i < cwdPath.length) {
			result.push(osPath.resolve(cwd + sep + linkPath.slice(commonDirs).join(sep)));
			if (cwdPath[i] === linkPath[i]) {
				commonDirs++;
			} else {
				break;
			}
			i++;
		}
	}
	return result;
}

export function osPathModule(os: OperatingSystem): IPath {
	return os === OperatingSystem.Windows ? win32 : posix;
}

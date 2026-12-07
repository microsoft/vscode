/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import type { Terminal } from '@xterm/xterm';
import { importAMDNodeModule } from '../../../../../../amdX.js';
import { TerminalLinkLine } from '../../browser/terminalLinkHelpers.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestXtermLogger } from '../../../../../../platform/terminal/test/common/terminalTestHelpers.js';

suite('Workbench - Terminal Link Helpers', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function createTerminal(cols: number): Promise<Terminal> {
		const { Terminal } = await importAMDNodeModule<typeof import('@xterm/xterm')>('@xterm/xterm', 'lib/xterm.js');
		return store.add(new Terminal({ allowProposedApi: true, cols, logger: TestXtermLogger }));
	}

	async function getLinkLine(text: string, cols = 11): Promise<TerminalLinkLine> {
		const terminal = await createTerminal(cols);
		await new Promise<void>(resolve => terminal.write(text, resolve));
		const buffer = terminal.buffer.active;
		return new TerminalLinkLine(Array.from({ length: buffer.cursorY + 1 }, (_, i) => buffer.getLine(i)!), cols, 0);
	}

	suite('TerminalLinkLine', () => {
		teardown(() => sinon.restore());

		test('should include both cells of a wrapped Unicode 11 emoji', async () => {
			const terminal = await createTerminal(5);
			const { Unicode11Addon } = await importAMDNodeModule<typeof import('@xterm/addon-unicode11')>('@xterm/addon-unicode11', 'lib/addon-unicode11.js');
			terminal.loadAddon(new Unicode11Addon());
			terminal.unicode.activeVersion = '11';
			await new Promise<void>(resolve => terminal.write('abcd🙂x', resolve));
			const buffer = terminal.buffer.active;
			const line = new TerminalLinkLine([buffer.getLine(0)!, buffer.getLine(1)!], terminal.cols, 0);
			assert.deepStrictEqual(line.getBufferRange({ startColumn: 5, startLineNumber: 1, endColumn: 7, endLineNumber: 1 }), {
				start: { x: 1, y: 2 }, end: { x: 2, y: 2 }
			});
		});
		test('should stop at the visible edge of a wide character clipped in the alternate buffer', async () => {
			const terminal = await createTerminal(7);
			await new Promise<void>(resolve => terminal.write('\x1b[?1049habcd文Z', resolve));
			terminal.resize(5, terminal.rows);
			const line = new TerminalLinkLine([terminal.buffer.active.getLine(0)!], terminal.cols, 0);
			assert.deepStrictEqual({ text: line.text, range: line.getBufferRange({ startColumn: 5, startLineNumber: 1, endColumn: 6, endLineNumber: 1 }) }, {
				text: 'abcd文', range: { start: { x: 5, y: 1 }, end: { x: 5, y: 1 } }
			});
		});
		test('should measure wrapped rows once for multiple overlapping and out-of-order links', async () => {
			const terminal = await createTerminal(5);
			await new Promise<void>(resolve => terminal.write('abcd文xyz', resolve));
			const rows = [terminal.buffer.active.getLine(0)!, terminal.buffer.active.getLine(1)!];
			const translations = rows.map(row => sinon.spy(row, 'translateToString'));
			const line = new TerminalLinkLine(rows, terminal.cols, 0);
			const ranges = [[7, 9], [6, 8], [4, 6]].map(([startColumn, endColumn]) => line.getBufferRange({ startColumn, endColumn, startLineNumber: 1, endLineNumber: 1 }));
			assert.deepStrictEqual({ ranges, translations: translations.map(s => s.callCount) }, {
				ranges: [
					{ start: { x: 4, y: 2 }, end: { x: 5, y: 2 } },
					{ start: { x: 3, y: 2 }, end: { x: 4, y: 2 } },
					{ start: { x: 4, y: 1 }, end: { x: 2, y: 2 } }
				],
				translations: [1, 1]
			});
		});
		test('should convert ranges for ascii characters', async () => {
			const line = await getLinkLine('AA http://t.com/f/');
			const bufferRange = line.getBufferRange({ startColumn: 4, startLineNumber: 1, endColumn: 19, endLineNumber: 1 });
			assert.deepStrictEqual(bufferRange, {
				start: { x: 4, y: 1 },
				end: { x: 7, y: 2 }
			});
		});
		test('should convert ranges for wide characters before the link', async () => {
			const line = await getLinkLine('A文 http://t.com/f/');
			const bufferRange = line.getBufferRange({ startColumn: 4, startLineNumber: 1, endColumn: 19, endLineNumber: 1 });
			assert.deepStrictEqual(bufferRange, {
				start: { x: 4 + 1, y: 1 },
				end: { x: 7 + 1, y: 2 }
			});
		});
		test('should give correct range for links containing multi-character emoji', async () => {
			const line = await getLinkLine('A🙂 http://');
			const bufferRange = line.getBufferRange({ startColumn: 1, startLineNumber: 1, endColumn: 4, endLineNumber: 1 });
			assert.deepStrictEqual(bufferRange, {
				start: { x: 1, y: 1 },
				end: { x: 2, y: 1 }
			});
		});
		test('should convert ranges for combining characters before the link', async () => {
			const line = await getLinkLine('Ae\u0301 http://t.com/f/');
			const bufferRange = line.getBufferRange({ startColumn: 4 + 1, startLineNumber: 1, endColumn: 19 + 1, endLineNumber: 1 });
			assert.deepStrictEqual(bufferRange, {
				start: { x: 4, y: 1 },
				end: { x: 7, y: 2 }
			});
		});
		test('should convert ranges for wide characters inside the link', async () => {
			const line = await getLinkLine('AA http://t.com/文/');
			const bufferRange = line.getBufferRange({ startColumn: 4, startLineNumber: 1, endColumn: 19, endLineNumber: 1 });
			assert.deepStrictEqual(bufferRange, {
				start: { x: 4, y: 1 },
				end: { x: 7 + 1, y: 2 }
			});
		});
		test('should convert ranges for wide characters before and inside the link', async () => {
			const line = await getLinkLine('A文 http://t.com/文/');
			const bufferRange = line.getBufferRange({ startColumn: 4, startLineNumber: 1, endColumn: 19, endLineNumber: 1 });
			assert.deepStrictEqual(bufferRange, {
				start: { x: 4 + 1, y: 1 },
				end: { x: 7 + 2, y: 2 }
			});
		});
		test('should convert ranges for emoji before and wide inside the link', async () => {
			const line = await getLinkLine('A🙂 http://t.com/文/');
			const bufferRange = line.getBufferRange({ startColumn: 4 + 1, startLineNumber: 1, endColumn: 19 + 1, endLineNumber: 1 });
			assert.deepStrictEqual(bufferRange, {
				start: { x: 4, y: 1 },
				end: { x: 8, y: 2 }
			});
		});
		test('should convert ranges for ascii characters (link starts on wrapped)', async () => {
			const line = await getLinkLine('AAAAAAAAAAAAA http://t.com/f/');
			const bufferRange = line.getBufferRange({ startColumn: 15, startLineNumber: 1, endColumn: 30, endLineNumber: 1 });
			assert.deepStrictEqual(bufferRange, {
				start: { x: 4, y: 2 },
				end: { x: 7, y: 3 }
			});
		});
		test('should convert ranges for wide characters before the link (link starts on wrapped)', async () => {
			const line = await getLinkLine('AAAAAAAAAAAA文 http://t.com/f/');
			const bufferRange = line.getBufferRange({ startColumn: 15, startLineNumber: 1, endColumn: 30, endLineNumber: 1 });
			assert.deepStrictEqual(bufferRange, {
				start: { x: 4 + 1, y: 2 },
				end: { x: 7 + 1, y: 3 }
			});
		});
		test('regression test #147619: 获取模板 25235168 的预览图失败', async () => {
			const line = await getLinkLine('获取模板 25235168 的预览图失败', 30);
			assert.deepStrictEqual(line.getBufferRange({
				startColumn: 1,
				startLineNumber: 1,
				endColumn: 5,
				endLineNumber: 1
			}), {
				start: { x: 1, y: 1 },
				end: { x: 8, y: 1 }
			});
			assert.deepStrictEqual(line.getBufferRange({
				startColumn: 6,
				startLineNumber: 1,
				endColumn: 14,
				endLineNumber: 1
			}), {
				start: { x: 10, y: 1 },
				end: { x: 17, y: 1 }
			});
			assert.deepStrictEqual(line.getBufferRange({
				startColumn: 15,
				startLineNumber: 1,
				endColumn: 21,
				endLineNumber: 1
			}), {
				start: { x: 19, y: 1 },
				end: { x: 30, y: 1 }
			});
		});
		test('should convert ranges for wide characters inside the link (link starts on wrapped)', async () => {
			const line = await getLinkLine('AAAAAAAAAAAAA http://t.com/文/');
			const bufferRange = line.getBufferRange({ startColumn: 15, startLineNumber: 1, endColumn: 30, endLineNumber: 1 });
			assert.deepStrictEqual(bufferRange, {
				start: { x: 4, y: 2 },
				end: { x: 7 + 1, y: 3 }
			});
		});
		test('should convert ranges for wide characters before and inside the link #2', async () => {
			const line = await getLinkLine('AAAAAAAAAAAA文 http://t.com/文/');
			const bufferRange = line.getBufferRange({ startColumn: 15, startLineNumber: 1, endColumn: 30, endLineNumber: 1 });
			assert.deepStrictEqual(bufferRange, {
				start: { x: 4 + 1, y: 2 },
				end: { x: 7 + 2, y: 3 }
			});
		});
		test('should convert ranges for several wide characters before the link', async () => {
			const line = await getLinkLine('A文文AAAAAAAA文文 http://t.com/f/');
			const bufferRange = line.getBufferRange({ startColumn: 15, startLineNumber: 1, endColumn: 30, endLineNumber: 1 });
			assert.deepStrictEqual(bufferRange, {
				start: { x: 8, y: 2 },
				end: { x: 11, y: 3 }
			});
		});
		test('should convert ranges for several wide characters before and inside the link', async () => {
			const line = await getLinkLine('A文文AAAAAAAA文文 http://t.com/文文/');
			const bufferRange = line.getBufferRange({ startColumn: 15, startLineNumber: 1, endColumn: 31, endLineNumber: 1 });
			assert.deepStrictEqual(bufferRange, {
				start: { x: 8, y: 2 },
				end: { x: 3, y: 4 }
			});
		});
	});
});

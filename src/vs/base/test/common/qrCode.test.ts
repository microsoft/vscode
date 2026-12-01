/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { encodeQrCode, IQrCode, QrCodeErrorCorrection } from '../../common/qrCode.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from './utils.js';

suite('QR code', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function rows(code: IQrCode): string[] {
		const result: string[] = [];
		for (let y = 0; y < code.size; y++) {
			let row = '';
			for (let x = 0; x < code.size; x++) {
				row += code.isDark(x, y) ? '#' : '.';
			}
			result.push(row);
		}
		return result;
	}

	test('encodes a URL in the smallest symbol, with the mask that scores best', () => {
		const code = encodeQrCode('https://vscode.dev');
		assert.deepStrictEqual({ version: code.version, size: code.size, errorCorrection: code.errorCorrection, mask: code.mask, rows: rows(code) }, {
			version: 2,
			size: 25,
			errorCorrection: QrCodeErrorCorrection.Medium,
			mask: 2,
			rows: [
				'#######..####.#.#.#######',
				'#.....#...#..####.#.....#',
				'#.###.#.#.#....##.#.###.#',
				'#.###.#.#......#..#.###.#',
				'#.###.#.####.#..#.#.###.#',
				'#.....#.#..#####..#.....#',
				'#######.#.#.#.#.#.#######',
				'........##.#.#.##........',
				'#.#####..##.#.##..#####..',
				'.##..#..#.##....##.#...#.',
				'..#####...#.#..#..#.##.##',
				'...###..#..#..#.##.#....#',
				'#.#.#.##.........####.###',
				'#.###..###..###....#.#.#.',
				'#..####.##...####.####.##',
				'#.#.##.#....##.###.##...#',
				'#.##..##.##.#.#######.#..',
				'........#......##...##...',
				'#######...###...#.#.#.###',
				'#.....#.##.#..#.#...##...',
				'#.###.#.####...######.#.#',
				'#.###.#.##..####.##.#####',
				'#.###.#.###..##......##.#',
				'#.....#..##.##.###.###..#',
				'#######.#...#.#..#.######',
			],
		});
	});

	test('picks the version from the UTF-8 byte length and rejects text that does not fit', () => {
		const version = (text: string, errorCorrection?: QrCodeErrorCorrection) => {
			try {
				return encodeQrCode(text, { errorCorrection }).version;
			} catch {
				return 'too long';
			}
		};
		assert.deepStrictEqual({
			fourteenBytes: version('a'.repeat(14)),
			fifteenBytes: version('a'.repeat(15)),
			fiveCheckMarks: version('\u2713'.repeat(5)),
			largestMedium: version('a'.repeat(2331)),
			tooLongMedium: version('a'.repeat(2332)),
			largestLow: version('a'.repeat(2953), QrCodeErrorCorrection.Low),
			forcedMask: encodeQrCode('a', { mask: 5 }).mask,
		}, {
			fourteenBytes: 1,
			fifteenBytes: 2,
			fiveCheckMarks: 2,
			largestMedium: 40,
			tooLongMedium: 'too long',
			largestLow: 40,
			forcedMask: 5,
		});
	});
});

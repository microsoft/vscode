/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ILakeFrame, ILakeGrid, ILakePalette, LakeOverlay, UnwrappedLake } from '../../browser/unwrappedLake.js';
import { ILakeStoneResult, LakeStone } from '../../browser/unwrappedLakeGames.js';
import { lakeYearScene, unwrappedLakePages } from '../../browser/unwrappedLakeScenes.js';
import { unwrappedChapters } from '../../browser/unwrappedPresentation.js';
import { createUnwrappedFixtureHistory } from './unwrappedFixtureData.js';

const grid: ILakeGrid = { cols: 120, rows: 60, cellWidth: 6, cellHeight: 12, left: 0, top: 0, horizon: 36, horizonY: 432, width: 720, height: 720 };
const gray = [128, 128, 128] as const;
const palette: ILakePalette = { fg: gray, muted: gray, brand: gray, blue: gray, gold: gray, purple: gray, green: gray, orange: gray, red: gray, water: gray, glint: gray, light: false, highContrast: false };

function frame(pointer?: { x: number; y: number }): ILakeFrame {
	return { layer: 'main', grid, unit: grid.cellHeight, palette, t: 1e6, clock: 0, reduced: true, safeTop: 120, font: 'sans-serif', pointer: pointer && { ...pointer, c: Math.floor(pointer.x / grid.cellWidth), r: Math.floor(pointer.y / grid.cellHeight) } };
}

/** A lake that only keeps time and counts ripples, so the stone can be played without drawing anything. */
function stoneGame() {
	let now = 0;
	const ripples: { x: number; y: number }[] = [];
	const lake = { grid, palette, busy: false, ripple: (x: number, y: number) => ripples.push({ x, y }) } as unknown as UnwrappedLake;
	const results: ILakeStoneResult[] = [];
	const stone = new LakeStone(lake, () => now, () => { }, result => results.push(result));
	const advance = (ms: number) => {
		const overlay = new LakeOverlay(grid.cols, grid.rows);
		for (let t = 0; t < ms; t += 16) {
			now += 16;
			stone.tick();
			stone.paint(overlay, frame());
		}
	};
	const flick = (x: number, y: number, dx: number, dy: number, ms: number) => {
		stone.press(x, y);
		for (let i = 1; i <= 4; i++) {
			now += ms / 4;
			stone.move(x + dx * i / 4, y + dy * i / 4);
		}
		return stone.release(x + dx, y + dy);
	};
	return { stone, ripples, results, advance, flick };
}

suite('VS Code Reflections, immersive', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('opens on the year over the lake, then shows the year drawn from your days', () => {
		const history = createUnwrappedFixtureHistory();
		const pages = unwrappedLakePages(history.snapshot, unwrappedChapters(history.snapshot, history.github, history.blobby));
		assert.deepStrictEqual(pages.map(page => page.id), ['opening', 'year']);
		assert.strictEqual(pages[1].chapter?.id, 'year');
		assert.ok(pages[1].text.includes(pages[1].note!));
	});

	test('draws the year from saves for people without chat history', () => {
		const history = createUnwrappedFixtureHistory({ withoutChat: true });
		const pages = unwrappedLakePages(history.snapshot, unwrappedChapters(history.snapshot, history.github, history.blobby));
		assert.deepStrictEqual(pages.map(page => page.id), ['opening', 'year']);
		assert.strictEqual(pages[1].chapter?.id, 'editor');
	});

	test('says when a hovered week is part of the longest streak, so it never depends on gold alone', () => {
		const daily = Array.from({ length: 365 }, (_, day) => day >= 100 && day < 110 ? 5 : day % 7 === 0 ? 2 : 0);
		const scene = lakeYearScene({ daily, year: 2026, last: 300, describe: count => `${count} turns` });
		const weeks = Math.ceil(daily.length / 7);
		const x = (day: number) => (Math.floor(day / 7) + 0.5) * grid.width / weeks;
		assert.match(scene.describe!(frame({ x: x(104), y: 300 }))!.text, /part of your 10-day streak/);
		assert.doesNotMatch(scene.describe!(frame({ x: x(140), y: 300 }))!.text, /streak/);
		assert.strictEqual(scene.describe!(frame({ x: x(320), y: 300 })), undefined, 'weeks still ahead have nothing to read');
	});

	test('a quick press is a click, a slow drag does nothing, and an upward flick throws a stone', () => {
		const game = stoneGame();
		assert.strictEqual(game.flick(360, 600, 3, -2, 80), 'click');
		assert.strictEqual(game.flick(360, 600, 0, -60, 1000), 'none');
		assert.strictEqual(game.flick(360, 650, 10, -120, 60), 'throw');
		assert.ok(game.stone.flying);
	});

	test('a stone skips across the water, leaving a ripple at every bounce, then says where it went in', () => {
		const game = stoneGame();
		game.flick(360, 650, 0, -140, 60);
		game.advance(8000);
		assert.strictEqual(game.results.length, 1);
		const [result] = game.results;
		assert.ok(result.skips > 0, 'a fast flick skips');
		assert.strictEqual(game.ripples.length, result.crossed ? result.skips : result.skips + 1);
		assert.ok(result.y >= grid.horizonY && result.y <= grid.height, 'it goes in on the water');
		assert.ok(!game.stone.flying);
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IUnwrappedEffects, IUnwrappedGlyph, UnwrappedField, unwrappedChars, unwrappedCols, unwrappedMorphPairs, unwrappedRows } from '../../browser/unwrappedField.js';
import { unwrappedChapters } from '../../browser/unwrappedPresentation.js';
import { unwrappedDailyScene, unwrappedLongestRun, unwrappedRankingScene } from '../../browser/unwrappedScenes.js';
import { unwrappedFinaleStats, unwrappedStoryPages } from '../../browser/unwrappedStory.js';
import { IUnwrappedQuote, unwrappedQuotesForPages } from '../../browser/unwrappedQuotes.js';
import { createUnwrappedFixtureHistory } from './unwrappedFixtureData.js';
import { UnwrappedSnakeBoard, UnwrappedSnakeGame, unwrappedSnakeDown, unwrappedSnakeLeft, unwrappedSnakeRight, unwrappedSnakeRoute, unwrappedSnakeUp } from '../../browser/unwrappedSnake.js';

/** A field that ignores every effect, for checking what a toy says it did. */
const quietField = new Proxy({}, { get: () => () => undefined }) as unknown as UnwrappedField;
const quietEffects: IUnwrappedEffects = { shake: () => { }, later: () => { } };

suite('VS Code Unwrapped story', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('opens with the gift and the year, tells each chapter once, then reveals the verdict and closes', () => {
		const history = createUnwrappedFixtureHistory();
		const chapters = unwrappedChapters(history.snapshot, history.github, history.blobby);
		const ids = unwrappedStoryPages(history, chapters).map(page => page.id);
		const expected = chapters.map(chapter => chapter.id).filter(id => id !== 'summary' && id !== 'editorRhythm').flatMap(id => id === 'year' ? [id, 'snake'] : [id]);
		assert.deepStrictEqual(ids, ['gift', 'intro', ...expected, 'verdict', 'next', 'finale']);
	});

	test('keeps the editor rhythm for people without chat history', () => {
		const history = createUnwrappedFixtureHistory({ withoutChat: true });
		const chapters = unwrappedChapters(history.snapshot, history.github, history.blobby);
		const ids = unwrappedStoryPages(history, chapters).map(page => page.id);
		assert.ok(chapters.some(chapter => chapter.id === 'editorRhythm'));
		assert.ok(ids.includes('editorRhythm'));
		assert.ok(!ids.includes('rhythm'));
	});

	test('gives each page its own quote, preferring one that fits the page, and repeats only once all have been shown', () => {
		const quote = (id: string, topics: string[]): IUnwrappedQuote => ({ id, topics, text: id, name: 'Name', role: 'Role', handle: 'handle' });
		const quotes = [quote('tokens', ['tokens']), quote('next', ['next']), quote('any', [])];
		const dealt = unwrappedQuotesForPages(['gift', 'tokens', 'next', 'finale', 'extra'], quotes, () => 0).map(quote => quote.id);
		assert.deepStrictEqual(dealt, ['any', 'tokens', 'next', 'next', 'any']);
		const opening = { ...quote('opening', []), first: true };
		const withOpening = unwrappedQuotesForPages(['gift', 'tokens', 'next', 'finale', 'extra'], [...quotes, opening], () => 0).map(quote => quote.id);
		assert.deepStrictEqual(withOpening, ['opening', 'tokens', 'next', 'any', 'next']);
		assert.deepStrictEqual(unwrappedQuotesForPages(['gift'], []), []);
	});

	test('keeps project, model and tool names off the shareable finale', () => {
		const history = createUnwrappedFixtureHistory();
		const { snapshot } = history;
		const finale = unwrappedFinaleStats(history).map(stat => `${stat.label} ${stat.value} ${stat.text}`).join('\n');
		const names = [
			...snapshot.projects.map(project => project.name),
			...snapshot.models.flatMap(model => [model.id, model.displayName ?? model.id]),
			...snapshot.skills.map(skill => skill.name),
			...snapshot.mcpServers.flatMap(server => [server.name, server.displayName ?? server.name]),
		];
		assert.ok(names.length > 0);
		assert.deepStrictEqual(names.filter(name => finale.includes(name)), []);
		assert.ok(unwrappedFinaleStats(history).length <= 5);
	});

	test('says when a hovered day is part of the longest streak, so it never depends on color alone', () => {
		const daily = Array.from({ length: 365 }, (_, day) => day === 0 || (day >= 2 && day <= 4) ? 3 : 0);
		const scene = unwrappedDailyScene({ daily, year: 2026, last: 364, describe: count => `${count} turns` }, { top: 10, bottom: 50 });
		// January is the first row of the calendar and each column is a date.
		const row = 10 + Math.floor((50 - 10 - 24) / 2);
		const at = (date: number) => scene.describe?.(5 + date, row) ?? '';
		assert.ok(at(4).endsWith('3 turns, day 2 of your 3-day streak'), at(4));
		assert.ok(at(1).endsWith('3 turns') && !at(1).includes('streak'), at(1));
	});

	test('gives every page after the year a toy to play, except the ideas for next year, which are links', () => {
		const history = createUnwrappedFixtureHistory();
		const pages = unwrappedStoryPages(history, unwrappedChapters(history.snapshot, history.github, history.blobby));
		const layout = { top: 20, bottom: unwrappedRows - 3 };
		assert.deepStrictEqual(pages.filter(page => !page.scene(layout).toy?.label).map(page => page.id), ['gift', 'intro', 'next']);
	});

	test('grows ranking bars in with motion on, before anyone races them', () => {
		const scene = unwrappedRankingScene([{ name: 'TypeScript', count: 10, value: '10' }, { name: 'CSS', count: 5, value: '5' }], { top: 20, bottom: 52 });
		const out: IUnwrappedGlyph = { ch: '', a: 0, tone: 'fg' };
		const filled = (t: number) => {
			let count = 0;
			for (let r = 0; r < unwrappedRows; r++) {
				for (let c = 0; c < unwrappedCols; c++) {
					if (scene.glyph(c, r, t, out, { pointer: undefined, reduced: false }) && out.ch === unwrappedChars.half) {
						count++;
					}
				}
			}
			return count;
		};
		// Both bars are full once the scene settles: the leader across the track and the runner-up half way.
		assert.strictEqual(filled(scene.settle), 36 + 18);
		assert.ok(filled(300) < filled(scene.settle));
	});

	test('says what a toy did, so playing never depends on seeing it', () => {
		const daily = Array.from({ length: 365 }, (_, day) => day === 0 ? 2 : day >= 2 && day <= 4 ? (day === 3 ? 5 : 3) : 0);
		const year = unwrappedDailyScene({ daily, year: 2026, last: 364, describe: count => `${count} turns` }, { top: 10, bottom: 50 });
		// From the keyboard, the year pops its busiest day, which here is in the middle of the streak.
		const popped = year.toy?.play(quietField, quietEffects, 0) ?? '';
		assert.ok(popped.endsWith('5 turns, day 2 of your 3-day streak'), popped);
		const race = unwrappedRankingScene([{ name: 'TypeScript', count: 537, value: '537' }, { name: 'CSS', count: 132, value: '132' }], { top: 20, bottom: 52 });
		assert.strictEqual(race.toy?.play(quietField, quietEffects, 0), 'TypeScript wins with 537.');
	});

	test('morphs bits from one shape to the next without any appearing from nowhere', () => {
		const ring = (size: number) => [{ x: 0, y: -size }, { x: size, y: 0 }, { x: 0, y: size }, { x: -size, y: 0 }];
		// Each bit keeps its side of the shape as it grows.
		assert.deepStrictEqual(unwrappedMorphPairs(ring(1), ring(5)), { pairs: [0, 1, 2, 3], left: [] });
		// With more new bits than old ones, old bits are shared, still by side.
		assert.deepStrictEqual(unwrappedMorphPairs(ring(1), [...ring(5), ...ring(8)]), { pairs: [0, 1, 2, 3, 0, 1, 2, 3], left: [] });
		// With fewer, the extras are left over to fall away.
		assert.deepStrictEqual(unwrappedMorphPairs([...ring(1), ...ring(2)], ring(5)), { pairs: [0, 1, 2, 3], left: [4, 5, 6, 7] });
		assert.deepStrictEqual(unwrappedMorphPairs([], ring(5)), { pairs: [-1, -1, -1, -1], left: [] });
	});

	test('lets the Snake demo eat every day you showed up, in order, without crossing itself', () => {
		const daily = Array.from({ length: 365 }, (_, day) => day % 3 === 0 && day < 300 ? 2 : 0);
		const board = new UnwrappedSnakeBoard(daily, 2026, 320);
		const route = unwrappedSnakeRoute(board);
		const game = new UnwrappedSnakeGame(board, route[0], unwrappedSnakeRight);
		for (let k = 1; k < route.length; k++) {
			game.steer({ x: route[k].x - route[k - 1].x, y: route[k].y - route[k - 1].y });
			assert.ok(!game.step().crashed, `crashed at step ${k}`);
		}
		assert.deepStrictEqual({ score: game.score, days: game.daysEaten, won: game.won }, { score: board.total, days: board.activeDays, won: true });
	});

	test('ends a game of Snake when it bites its own tail, and never turns straight back', () => {
		const board = new UnwrappedSnakeBoard(Array.from({ length: 365 }, () => 1), 2026, 364);
		const game = new UnwrappedSnakeGame(board, { x: 5, y: 5 }, unwrappedSnakeRight, 8);
		for (let i = 0; i < 6; i++) {
			game.step();
		}
		assert.strictEqual(game.turn(unwrappedSnakeLeft), false);
		game.turn(unwrappedSnakeDown);
		game.step();
		game.turn(unwrappedSnakeLeft);
		game.step();
		game.turn(unwrappedSnakeUp);
		assert.strictEqual(game.step().crashed, true);
		assert.strictEqual(game.over, true);
	});

	test('finds the longest run of active days, earliest first on ties', () => {
		assert.deepStrictEqual(unwrappedLongestRun([0, 2, 1, 0, 3, 1, 4, 0, 1]), { start: 4, length: 3 });
		assert.deepStrictEqual(unwrappedLongestRun([1, 1, 0, 1, 1]), { start: 0, length: 2 });
		assert.strictEqual(unwrappedLongestRun([0, 0, 0]), undefined);
		assert.strictEqual(unwrappedLongestRun([]), undefined);
	});
});

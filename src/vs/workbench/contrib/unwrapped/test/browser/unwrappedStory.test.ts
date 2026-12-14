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
import { IUnwrappedQuote } from '../../browser/unwrappedQuotes.js';
import { createUnwrappedFixtureHistory } from './unwrappedFixtureData.js';

/** A field that ignores every effect, for checking what a toy says it did. */
const quietField = new Proxy({}, { get: () => () => undefined }) as unknown as UnwrappedField;
const quietEffects: IUnwrappedEffects = { shake: () => { }, later: () => { } };

suite('VS Code Unwrapped story', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('opens with the gift and the year, tells each chapter once, then reveals the verdict and closes', () => {
		const history = createUnwrappedFixtureHistory();
		const chapters = unwrappedChapters(history.snapshot, history.github, history.blobby);
		const ids = unwrappedStoryPages(history, chapters, { quotes: [] }).map(page => page.id);
		const expected = chapters.map(chapter => chapter.id).filter(id => id !== 'summary' && id !== 'editorRhythm');
		assert.deepStrictEqual(ids, ['gift', 'intro', ...expected, 'verdict', 'next', 'finale']);
	});

	test('picks a note from the team after a chapter it fits and a different one to close, at random', () => {
		const history = createUnwrappedFixtureHistory();
		const chapters = unwrappedChapters(history.snapshot, history.github, history.blobby);
		const quote = (id: string, topics: string[]): IUnwrappedQuote => ({ id, topics, text: id, name: 'Name', role: 'Role', handle: 'handle' });
		const quotes = [quote('both', ['models', 'thanks']), quote('models', ['models']), quote('thanks', ['thanks']), quote('unused', ['notAChapter'])];
		const story = (random: number) => unwrappedStoryPages(history, chapters, { quotes, random: () => random })
			.filter(page => page.kind === 'quote' || page.kind === 'verdict')
			.map(page => `${page.id}: ${page.quote?.id ?? ''}`);
		assert.deepStrictEqual([story(0), story(0.99)], [
			['quote-models: both', 'verdict: ', 'quote-thanks: thanks'],
			['quote-models: models', 'verdict: ', 'quote-thanks: thanks'],
		]);
		const page = unwrappedStoryPages(history, chapters, { quotes, random: () => 0 }).find(page => page.id === 'quote-models');
		assert.strictEqual(page?.text, 'From the VS Code team\nboth\nName, Role (@handle)');
	});

	test('keeps the editor rhythm for people without chat history', () => {
		const history = createUnwrappedFixtureHistory({ withoutChat: true });
		const chapters = unwrappedChapters(history.snapshot, history.github, history.blobby);
		const ids = unwrappedStoryPages(history, chapters).map(page => page.id);
		assert.ok(chapters.some(chapter => chapter.id === 'editorRhythm'));
		assert.ok(ids.includes('editorRhythm'));
		assert.ok(!ids.includes('rhythm'));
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

	test('finds the longest run of active days, earliest first on ties', () => {
		assert.deepStrictEqual(unwrappedLongestRun([0, 2, 1, 0, 3, 1, 4, 0, 1]), { start: 4, length: 3 });
		assert.deepStrictEqual(unwrappedLongestRun([1, 1, 0, 1, 1]), { start: 0, length: 2 });
		assert.strictEqual(unwrappedLongestRun([0, 0, 0]), undefined);
		assert.strictEqual(unwrappedLongestRun([]), undefined);
	});
});

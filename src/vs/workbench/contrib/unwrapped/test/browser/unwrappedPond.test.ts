/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { UnwrappedPond } from '../../browser/unwrappedPond.js';
import { IPondRound, PondGame } from '../../browser/unwrappedPondGame.js';
import { unwrappedPondPages } from '../../browser/unwrappedPondPages.js';
import { unwrappedChapters } from '../../browser/unwrappedPresentation.js';
import { unwrappedQuotes } from '../../browser/unwrappedQuotes.js';
import { createUnwrappedFixtureHistory } from './unwrappedFixtureData.js';

/** A pond that only keeps time, so the game can be played without drawing anything. */
function game() {
	let now = 0;
	const pond = { width: 378, height: 660, horizonY: 422, now: () => now, ripple: () => { }, requestDraw: () => { } } as unknown as UnwrappedPond;
	const rounds: IPondRound[] = [];
	const play = new PondGame(pond, () => { }, round => rounds.push(round));
	const advance = (seconds: number, tapEvery?: (time: number) => boolean) => {
		for (let t = 0; t < seconds; t += 0.01) {
			now += 0.01;
			if (tapEvery?.(now)) {
				play.tap();
			}
			play.tick();
		}
	};
	const pull = (x: number, y: number, dx: number, dy: number) => {
		play.press(x, y);
		for (let i = 1; i <= 4; i++) {
			now += 0.05;
			play.aim(x + dx * i / 4, y + dy * i / 4);
		}
		return play.release(x + dx, y + dy);
	};
	return { play, rounds, advance, pull, now: () => now };
}

suite('VS Code Reflections, pond', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('tells the year in the pages Reflections keeps, ending in a summary', () => {
		const history = createUnwrappedFixtureHistory();
		const pages = unwrappedPondPages(history, unwrappedChapters(history.snapshot, history.github, history.blobby));
		const ids = pages.map(page => page.id);
		assert.deepStrictEqual(ids, ['opening', 'year', 'tokens', 'rhythm', 'longest', 'models', 'languages', 'commits', 'github', 'verdict', 'next', 'finale']);
		for (const page of pages) {
			assert.ok(page.text.includes(page.title), page.id);
		}
	});

	test('gathers notes from the team on their own page before the summary', () => {
		const history = createUnwrappedFixtureHistory();
		const notes = unwrappedQuotes().slice(0, 3);
		const pages = unwrappedPondPages(history, unwrappedChapters(history.snapshot, history.github, history.blobby), { notes });
		assert.deepStrictEqual(pages.slice(-2).map(page => page.id), ['team', 'finale']);
		const team = pages[pages.length - 2];
		assert.deepStrictEqual(team.notes, notes);
		for (const note of notes) {
			assert.ok(team.text.includes(note.text));
		}
	});

	test('starts in Redmond, ends in Zurich, and alternates between them', () => {
		const history = createUnwrappedFixtureHistory();
		const pages = unwrappedPondPages(history, unwrappedChapters(history.snapshot, history.github, history.blobby));
		assert.strictEqual(pages[0].scene.shore, 'redmond');
		assert.strictEqual(pages[pages.length - 1].scene.shore, 'zurich');
		assert.strictEqual(pages[1].scene.shore, 'zurich');
		assert.strictEqual(pages[2].scene.shore, 'redmond');
	});

	test('a press that barely moves is a click, and pulling back throws', () => {
		const { pull, play } = game();
		assert.strictEqual(pull(190, 520, 2, 2), 'click');
		assert.strictEqual(play.flying, false);
		assert.strictEqual(pull(190, 520, -10, 110), 'throw');
		assert.strictEqual(play.flying, true);
	});

	test('the computer plays a quick round that crosses the lake', () => {
		const { play, rounds, advance } = game();
		play.autoPlay();
		advance(4);
		assert.strictEqual(rounds.length, 1);
		assert.strictEqual(rounds[0].auto, true);
		assert.strictEqual(rounds[0].crossed, true);
		assert.ok(rounds[0].skips >= 4, `${rounds[0].skips} skips`);
		assert.ok(rounds[0].rings > 0, 'its stone lands in the rings it set out');
	});

	test('a second click ends the round where the stone is', () => {
		const { play, rounds, advance } = game();
		play.autoPlay();
		advance(0.3);
		play.finish();
		assert.strictEqual(rounds.length, 1);
		assert.strictEqual(rounds[0].crossed, false);
		assert.ok(rounds[0].y > 422, 'it ends on the water');
	});

	test('tapping as the stone touches down keeps it skipping further', () => {
		const untimed = game();
		untimed.pull(190, 470, -10, 150);
		untimed.advance(8);
		const timed = game();
		timed.pull(190, 470, -10, 150);
		// Tapping every 10 ms is spam, so only the first tap of each skip counts; tapping just before each bounce is not.
		let last = -1;
		timed.advance(8, time => {
			const due = Math.floor(time * 100) % 7 === 0 && time - last > 0.05;
			if (due) {
				last = time;
			}
			return due;
		});
		assert.strictEqual(untimed.rounds.length, 1);
		assert.strictEqual(untimed.rounds[0].clean, 0);
		assert.strictEqual(timed.rounds.length, 1);
		assert.ok(timed.rounds[0].clean > 0, 'some skips were timed');
		assert.ok(timed.rounds[0].skips >= untimed.rounds[0].skips);
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { UnwrappedPond } from '../../browser/unwrappedPond.js';
import { IPondGameRound } from '../../browser/unwrappedPondGames.js';
import { PondFishing } from '../../browser/unwrappedPondFishing.js';

/** A pond that only keeps time, so the game can be played without drawing anything. */
function game() {
	let now = 5;
	const pond = { width: 378, height: 660, horizonY: 422, now: () => now, ripple: () => { }, requestDraw: () => { } } as unknown as UnwrappedPond;
	const rounds: IPondGameRound[] = [];
	const play = new PondFishing({ pond, done: round => rounds.push(round) });
	const advance = (seconds: number, each?: () => void) => {
		for (let t = 0; t < seconds && (!each || !rounds.length); t += 1 / 60) {
			now += 1 / 60;
			each?.();
			play.tick();
		}
	};
	/** Holds on the water to swing the cast, and lets go. */
	const cast = () => {
		play.press(190, 560);
		advance(0.5);
		return play.release(190, 560);
	};
	return { play, rounds, advance, cast };
}

suite('VS Code Reflections, Fishing', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the computer casts, hooks, reels and lands a fish in about two and a half seconds', () => {
		const { play, rounds, advance } = game();
		play.autoPlay();
		assert.strictEqual(play.autoPlaying, true);
		advance(2.3);
		assert.strictEqual(rounds.length, 0);
		advance(0.4);
		assert.strictEqual(rounds.length, 1);
		assert.strictEqual(rounds[0].auto, true);
		assert.strictEqual(rounds[0].won, true);
		assert.ok(/^Landed a \d+ lb \w+!$/.test(rounds[0].message), rounds[0].message);
		advance(2);
		assert.strictEqual(rounds.length, 1);
	});

	test('a fish that bites and is not hooked gets away', () => {
		const { rounds, advance, cast } = game();
		assert.strictEqual(cast(), 'play');
		advance(8);
		assert.strictEqual(rounds.length, 1);
		assert.deepStrictEqual([rounds[0].won, rounds[0].score, rounds[0].message], [false, 0, 'It got away.']);
	});

	test('pressing before the bobber goes under is too soon', () => {
		const { play, rounds, advance, cast } = game();
		cast();
		advance(0.9);
		assert.strictEqual(play.biting, false);
		play.press(190, 500);
		assert.strictEqual(rounds.length, 1);
		assert.strictEqual(rounds[0].won, false);
		assert.strictEqual(rounds[0].message, 'Too soon. It swam off.');
	});

	test('hooking in time and reeling without easing off snaps the line', () => {
		const { play, rounds, advance, cast } = game();
		cast();
		advance(8, () => {
			if (play.biting) {
				play.press(190, 500);
				play.release(190, 500);
				play.press(190, 500);
			}
		});
		assert.strictEqual(rounds.length, 1);
		assert.strictEqual(rounds[0].message, 'Snap! The line broke.');
	});

	test('reeling while the line is easy and easing off when it pulls tight lands the fish', () => {
		const { play, rounds, advance } = game();
		play.start();
		assert.strictEqual(play.state, 'playing');
		advance(0.6);
		assert.strictEqual(play.key('action'), true, 'Space casts');
		let reeling = false;
		advance(30, () => {
			if (play.biting) {
				play.key('action');
				reeling = true;
			} else if (reeling && play.lineTension < 0.5) {
				play.key('action');
			}
		});
		assert.strictEqual(rounds.length, 1);
		assert.strictEqual(rounds[0].won, true, rounds[0].message);
		assert.strictEqual(rounds[0].auto, false);
		assert.ok(rounds[0].score >= 10 && rounds[0].score % 10 === 0, String(rounds[0].score));
	});

	test('a quick click on the water is a click', () => {
		const { play, advance } = game();
		play.press(190, 560);
		advance(0.05);
		assert.strictEqual(play.release(190, 560), 'click');
		assert.strictEqual(play.state, 'idle');
	});

	test('reset stops the round without a result, and finish ends the computer\'s round once', () => {
		const { play, rounds, advance, cast } = game();
		cast();
		advance(1);
		play.reset();
		advance(10);
		assert.strictEqual(rounds.length, 0);
		play.autoPlay();
		advance(1.2);
		play.finish();
		play.finish();
		advance(3);
		assert.strictEqual(rounds.length, 1);
		assert.deepStrictEqual([rounds[0].won, rounds[0].auto], [true, true]);
	});
});

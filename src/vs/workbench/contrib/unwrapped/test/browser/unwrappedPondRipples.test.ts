/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { UnwrappedPond } from '../../browser/unwrappedPond.js';
import { IPondGameRound } from '../../browser/unwrappedPondGames.js';
import { PondRipples } from '../../browser/unwrappedPondRipples.js';

/** A pond that only keeps time, so the game can be played without drawing anything. */
function game() {
	let now = 5;
	const pond = { width: 378, height: 660, horizonY: 422, now: () => now, ripple: () => { }, requestDraw: () => { } } as unknown as UnwrappedPond;
	const rounds: IPondGameRound[] = [];
	const play = new PondRipples({ pond, done: round => rounds.push(round) });
	const advance = (seconds: number) => {
		for (let t = 0; t < seconds; t += 1 / 60) {
			now += 1 / 60;
			play.tick();
		}
	};
	const wait = (seconds: number) => now += seconds;
	return { play, rounds, advance, wait };
}

suite('VS Code Reflections, Ripples', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the computer drops the pebble where it lights enough, and turns the page once', () => {
		const { play, rounds, advance } = game();
		play.autoPlay();
		assert.strictEqual(play.autoPlaying, true);
		advance(2.6);
		assert.strictEqual(rounds.length, 1);
		assert.strictEqual(rounds[0].auto, true);
		assert.strictEqual(rounds[0].won, true);
		const lit = Number(/^(?:All )?(\d+)/.exec(rounds[0].message)?.[1]);
		assert.ok(lit >= play.needed, rounds[0].message);
		assert.ok(rounds[0].y > 422, 'the page turns from a lantern on the water');
		advance(2);
		assert.strictEqual(rounds.length, 1);
	});

	test('a pebble dropped far from the lanterns loses the round', () => {
		const { play, rounds, advance, wait } = game();
		assert.strictEqual(play.canStart(190, 300), false, 'the sky is not the water');
		play.press(4, 652);
		wait(0.4);
		assert.strictEqual(play.state, 'ready');
		assert.strictEqual(play.release(4, 652), 'play');
		advance(4);
		assert.strictEqual(rounds.length, 1);
		assert.strictEqual(rounds[0].auto, false);
		assert.strictEqual(rounds[0].won, false, rounds[0].message);
		assert.ok(rounds[0].message.includes(`of ${play.count} lit.`), rounds[0].message);
		assert.strictEqual(rounds[0].score, 10 * Number(/^(\d+)/.exec(rounds[0].message)?.[1]));
	});

	test('a quick click on the water is a click, and holding to aim drops the pebble', () => {
		const { play, wait } = game();
		play.press(190, 520);
		wait(0.05);
		assert.strictEqual(play.release(191, 521), 'click');
		assert.strictEqual(play.state, 'idle');
		play.press(190, 520);
		wait(0.4);
		assert.strictEqual(play.release(190, 520), 'play');
		assert.strictEqual(play.state, 'playing');
	});

	test('from the keyboard, the arrows move the aim and Space drops the pebble', () => {
		const { play, rounds, advance } = game();
		play.start();
		assert.strictEqual(play.state, 'playing');
		assert.strictEqual(play.key('left'), true);
		assert.strictEqual(play.key('up'), true);
		assert.strictEqual(play.key('action'), true);
		assert.strictEqual(play.key('right'), false, 'once the pebble is dropped, Right Arrow is the page\'s again');
		advance(5);
		assert.strictEqual(rounds.length, 1);
		assert.strictEqual(rounds[0].auto, false);
	});

	test('reset stops the round without a result', () => {
		const { play, rounds, advance } = game();
		play.start();
		play.key('action');
		advance(0.3);
		play.reset();
		advance(5);
		assert.strictEqual(rounds.length, 0);
		assert.strictEqual(play.state, 'idle');
		play.autoPlay();
		advance(0.2);
		play.reset();
		advance(5);
		assert.strictEqual(rounds.length, 0);
	});

	test('a click while the computer plays ends its round once, as a win', () => {
		const { play, rounds, advance } = game();
		play.autoPlay();
		advance(0.2);
		play.finish();
		assert.strictEqual(rounds.length, 1);
		assert.strictEqual(rounds[0].won, true);
		assert.strictEqual(rounds[0].auto, true);
		play.finish();
		advance(3);
		assert.strictEqual(rounds.length, 1);
	});

	test('every round can be won, and a pebble in the middle of the rafts wins it', () => {
		const { play, rounds, advance, wait } = game();
		for (let round = 0; round < 4; round++) {
			play.start();
			assert.strictEqual(play.plan, undefined);
			// Aim at the middle of the lanterns, as a reader would, and drop.
			const middle = play.middle();
			play.press(middle.x, middle.y);
			wait(0.3);
			play.release(middle.x, middle.y);
			advance(5);
			assert.strictEqual(rounds.length, round + 1);
			assert.strictEqual(rounds[round].won, true, `round ${round}: ${rounds[round].message}`);
			assert.ok(rounds[round].score >= 10 * play.needed);
			wait(2);
		}
	});
});

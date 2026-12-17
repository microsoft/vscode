/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { UnwrappedPond } from '../../browser/unwrappedPond.js';
import { PondFerry } from '../../browser/unwrappedPondFerry.js';
import { IPondGameRound } from '../../browser/unwrappedPondGames.js';

/** A pond that only keeps time, so the game can be played without drawing anything. */
function game() {
	let now = 5;
	const pond = { width: 378, height: 660, horizonY: 422, now: () => now, ripple: () => { }, requestDraw: () => { } } as unknown as UnwrappedPond;
	const rounds: IPondGameRound[] = [];
	const play = new PondFerry({ pond, done: round => rounds.push(round) });
	const advance = (seconds: number, each?: () => void) => {
		for (let t = 0; t < seconds && !rounds.length; t += 1 / 60) {
			now += 1 / 60;
			each?.();
			play.tick();
		}
	};
	return { play, rounds, advance, wait: (seconds: number) => now += seconds };
}

suite('VS Code Reflections, Ferry', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the computer threads the gaps and crosses in about two seconds, turning the page from the far shore', () => {
		const { play, rounds, advance } = game();
		play.autoPlay();
		assert.strictEqual(play.autoPlaying, true);
		advance(1.7);
		assert.strictEqual(rounds.length, 0);
		advance(0.5);
		assert.strictEqual(rounds.length, 1);
		assert.deepStrictEqual([rounds[0].won, rounds[0].auto, rounds[0].message], [true, true, 'Made it across!']);
		assert.strictEqual(rounds[0].score, 10 * play.laneCount + 20);
		assert.ok(rounds[0].y < 422 + 30, 'it ends at the far shore');
		advance(2);
		assert.strictEqual(rounds.length, 1);
	});

	test('every round you start has a way across from where the boat really sets off, even late in the game', () => {
		const { play } = game();
		const ferry = play as unknown as { level: number; lateral: number; pond: UnwrappedPond; findPath(start: number, duration: number, steer: number, from: number): number[] };
		let blocked = 0;
		for (let round = 0; round < 120; round++) {
			ferry.level = 2 + round % 9;
			play.start();
			if (!ferry.findPath(ferry.pond.now(), 12, 0.8 * 1.25, ferry.lateral).length) {
				blocked++;
			}
			play.reset();
		}
		assert.strictEqual(blocked, 0);
	});

	test('sailing straight ahead without steering capsizes on a lane', () => {
		let lost = 0;
		for (let round = 0; round < 6; round++) {
			const { play, rounds, advance } = game();
			for (let skip = 0; skip < round; skip++) {
				play.start();
				play.reset();
			}
			play.start();
			assert.strictEqual(play.state, 'playing');
			advance(20);
			assert.strictEqual(rounds.length, 1);
			if (!rounds[0].won) {
				lost++;
				assert.ok(/^Capsized on lane \d\.$/.test(rounds[0].message), rounds[0].message);
				assert.strictEqual(rounds[0].score, 10 * play.lanesPassed);
			}
		}
		assert.ok(lost >= 5, `${lost} of 6 straight crossings capsized`);
	});

	test('the arrows steer, Up bursts ahead, and other keys are the page\'s', () => {
		const { play, advance } = game();
		play.start();
		advance(0.5);
		assert.strictEqual(play.key('left'), true);
		assert.strictEqual(play.key('right'), true);
		assert.strictEqual(play.key('up'), true);
		assert.strictEqual(play.key('down'), false);
	});

	test('a quick click on the water is a click, and holding then letting go sets off', () => {
		const { play, wait } = game();
		assert.strictEqual(play.canStart(190, 300), false);
		play.press(190, 600);
		assert.strictEqual(play.state, 'ready');
		wait(0.05);
		assert.strictEqual(play.release(190, 600), 'click');
		assert.strictEqual(play.state, 'idle');
		play.press(190, 600);
		wait(0.4);
		assert.strictEqual(play.release(190, 600), 'play');
		assert.strictEqual(play.state, 'playing');
	});

	test('reset stops a crossing without a result, and finish ends the computer\'s crossing once', () => {
		const { play, rounds, advance } = game();
		play.start();
		advance(1);
		play.reset();
		advance(15);
		assert.strictEqual(rounds.length, 0);
		play.autoPlay();
		advance(0.6);
		play.finish();
		play.finish();
		advance(3);
		assert.strictEqual(rounds.length, 1);
		assert.deepStrictEqual([rounds[0].won, rounds[0].auto], [true, true]);
	});
});

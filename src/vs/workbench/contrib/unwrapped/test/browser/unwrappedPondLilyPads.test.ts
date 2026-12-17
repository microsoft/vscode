/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { UnwrappedPond } from '../../browser/unwrappedPond.js';
import { IPondGameRound } from '../../browser/unwrappedPondGames.js';
import { PondLilyPads } from '../../browser/unwrappedPondLilyPads.js';

/** A pond that only keeps time, so Blobby can hop without drawing anything. */
function lilyPads() {
	let now = 0;
	const pond = { width: 378, height: 660, horizonY: 422, now: () => now, ripple: () => { }, requestDraw: () => { } } as unknown as UnwrappedPond;
	const rounds: { round: IPondGameRound; at: number }[] = [];
	const play = new PondLilyPads({ pond, done: round => rounds.push({ round, at: now }) });
	const advance = (seconds: number, each?: (time: number) => void) => {
		for (let t = 0; t < seconds; t += 0.01) {
			now += 0.01;
			each?.(now);
			play.tick();
		}
	};
	return { play, rounds, advance };
}

suite('VS Code Reflections, Lily Pads', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the computer hops Blobby across in about two seconds, and calls done once', () => {
		for (let round = 0; round < 6; round++) {
			const { play, rounds, advance } = lilyPads();
			for (let i = 0; i < round; i++) {
				// Every round lays out new lanes.
				play.autoPlay();
				play.reset();
			}
			play.autoPlay();
			assert.strictEqual(play.autoPlaying, true);
			advance(5);
			assert.strictEqual(rounds.length, 1);
			const { round: result, at } = rounds[0];
			assert.strictEqual(result.auto, true);
			assert.strictEqual(result.won, true);
			assert.strictEqual(result.message, 'Blobby made it across!');
			assert.ok(at > 1.6 && at < 2.6, `the round took ${at}s`);
			assert.ok(result.y > 422 && result.y < 480, 'it ends on the far shore');
		}
	});

	test('hopping ahead without looking falls in, and the message names the lane', () => {
		const { play, rounds, advance } = lilyPads();
		play.start();
		assert.strictEqual(play.state, 'playing');
		assert.strictEqual(play.key('action'), true, 'Space hops while you play');
		advance(20, () => play.key('up'));
		assert.strictEqual(rounds.length, 1);
		assert.strictEqual(rounds[0].round.won, false);
		assert.strictEqual(rounds[0].round.auto, false);
		assert.match(rounds[0].round.message, /^Splash on lane [1-6]!$/);
	});

	test('a tap on the water is a click, and a swipe starts your round', () => {
		const { play } = lilyPads();
		play.press(190, 600);
		assert.strictEqual(play.release(191, 602), 'click');
		assert.strictEqual(play.state, 'idle');
		play.press(190, 600);
		assert.strictEqual(play.release(190, 560), 'play');
		assert.strictEqual(play.state, 'playing');
		assert.strictEqual(play.autoPlaying, false);
	});

	test('reset stops a round without a result', () => {
		const { play, rounds, advance } = lilyPads();
		play.start();
		play.key('up');
		advance(0.1);
		play.reset();
		advance(10);
		play.autoPlay();
		advance(0.5);
		play.reset();
		advance(5);
		assert.strictEqual(rounds.length, 0);
		assert.strictEqual(play.state, 'idle');
	});

	test('finish ends the computer\'s round once, where Blobby is', () => {
		const { play, rounds, advance } = lilyPads();
		play.autoPlay();
		advance(0.7);
		play.finish();
		play.finish();
		advance(5);
		assert.strictEqual(rounds.length, 1);
		assert.strictEqual(rounds[0].round.auto, true);
		assert.strictEqual(rounds[0].round.won, true);
		assert.ok(rounds[0].at < 0.8);
	});
});

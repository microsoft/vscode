/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { UnwrappedPond } from '../../browser/unwrappedPond.js';
import { IPondGameRound } from '../../browser/unwrappedPondGames.js';
import { PondKoi } from '../../browser/unwrappedPondKoi.js';

/** A pond that only keeps time, so the koi can swim without drawing anything. */
function koi() {
	let now = 0;
	const pond = { width: 378, height: 660, horizonY: 330, now: () => now, ripple: () => { }, requestDraw: () => { } } as unknown as UnwrappedPond;
	const rounds: { round: IPondGameRound; at: number }[] = [];
	const play = new PondKoi({ pond, done: round => rounds.push({ round, at: now }) });
	const advance = (seconds: number, each?: () => void) => {
		for (let t = 0; t < seconds; t += 0.01) {
			now += 0.01;
			each?.();
			play.tick();
		}
	};
	return { play, rounds, advance };
}

suite('VS Code Reflections, Koi', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the computer eats its bits and dives in about two seconds, and calls done once', () => {
		const { play, rounds, advance } = koi();
		play.autoPlay();
		assert.strictEqual(play.autoPlaying, true);
		advance(5);
		assert.strictEqual(rounds.length, 1);
		const { round, at } = rounds[0];
		assert.strictEqual(round.auto, true);
		assert.strictEqual(round.won, true);
		assert.ok(at > 1.2 && at < 2.6, `the round took ${at}s`);
		assert.ok(round.y > 330 && round.y < 660, 'it dives in the water');
		assert.strictEqual(play.state, 'idle');
	});

	test('swimming into the far shore loses the round', () => {
		const { play, rounds, advance } = koi();
		play.start();
		assert.strictEqual(play.state, 'playing');
		advance(12);
		assert.strictEqual(rounds.length, 1);
		assert.strictEqual(rounds[0].round.won, false);
		assert.strictEqual(rounds[0].round.auto, false);
		assert.ok(rounds[0].round.message.startsWith('Bonk!'), rounds[0].round.message);
	});

	test('a reader who steers to every bit wins, and every arrow is the game\'s while they play', () => {
		const { play, rounds, advance } = koi();
		play.start();
		// Turning back into yourself does nothing, but the key is still the game's, so it can't turn the page.
		assert.strictEqual(play.key('down'), true);
		assert.strictEqual(play.key('right'), true);
		advance(0.5);
		assert.strictEqual(rounds.length, 0);
		const first = play.bitAt!;
		play.press(first.x, first.y);
		advance(40, () => {
			const bit = play.bitAt;
			if (bit) {
				play.move(bit.x, bit.y);
			}
		});
		assert.strictEqual(rounds.length, 1);
		assert.strictEqual(rounds[0].round.won, true, rounds[0].round.message);
		assert.strictEqual(rounds[0].round.score, 85);
		assert.strictEqual(rounds[0].round.message, '8 bits. Your koi made it!');
	});

	test('a tap on the water is a click, and a swipe starts your round', () => {
		const { play } = koi();
		play.press(190, 600);
		assert.strictEqual(play.release(192, 601), 'click');
		assert.strictEqual(play.state, 'idle');
		play.press(190, 600);
		play.move(190, 570);
		assert.strictEqual(play.release(190, 560), 'play');
		assert.strictEqual(play.state, 'playing');
		assert.strictEqual(play.autoPlaying, false);
	});

	test('reset stops a round without a result', () => {
		const { play, rounds, advance } = koi();
		play.start();
		advance(0.5);
		play.reset();
		advance(12);
		play.autoPlay();
		advance(0.5);
		play.reset();
		advance(5);
		assert.strictEqual(rounds.length, 0);
		assert.strictEqual(play.state, 'idle');
	});

	test('finish ends the computer\'s round once, where the koi is', () => {
		const { play, rounds, advance } = koi();
		play.autoPlay();
		advance(0.4);
		play.finish();
		play.finish();
		advance(5);
		assert.strictEqual(rounds.length, 1);
		assert.strictEqual(rounds[0].round.auto, true);
		assert.strictEqual(rounds[0].round.won, true);
		assert.ok(rounds[0].at < 0.5);
	});
});

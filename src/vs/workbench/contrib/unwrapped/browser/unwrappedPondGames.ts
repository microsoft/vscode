/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { IPondFrame, PondTone, TAU, UnwrappedPond } from './unwrappedPond.js';

/**
 * The games between pages. Each page has the game that fits it; playing it is how you turn the page, and when you
 * just click next, the computer plays a quick round instead. Every game can be lost: losing keeps you on the page to
 * try again, or to click on.
 */
export type PondGameId = 'skip' | 'koi' | 'lilypads' | 'ferry' | 'fishing' | 'ripples';

/** How a round went. */
export interface IPondGameRound {
	readonly won: boolean;
	/** The computer played this round, to turn the page. It always wins. */
	readonly auto: boolean;
	/** The points the round scored, compared with your best for this game. */
	readonly score: number;
	/** A short line saying how it went, such as "7 skips, all the way across!". */
	readonly message: string;
	/** Where the round ended, in CSS pixels on the card, so the page can turn from there. */
	readonly x: number;
	readonly y: number;
}

/** What a game can reach of the story around it. */
export interface IPondGameHost {
	readonly pond: UnwrappedPond;
	/** The round is over. Called once per round. */
	done(round: IPondGameRound): void;
}

export type PondGameKey = 'up' | 'down' | 'left' | 'right' | 'action';

/** The state of a game: nothing happening, the reader lining up a round (such as aiming), or a round playing. */
export type PondGameState = 'idle' | 'ready' | 'playing';

export interface IPondGame {
	readonly id: PondGameId;
	/** The game's name, such as "Koi". */
	readonly name: string;
	/** How to play, in one short sentence. */
	readonly howTo: string;
	readonly state: PondGameState;
	/** The computer is playing the current round. */
	readonly autoPlaying: boolean;
	/** Shows the game's piece at rest, such as a stone at the water's edge, as an invitation to play. */
	invite: boolean;
	/** Whether a press at this point starts the reader's round, such as a press on the water. */
	canStart(x: number, y: number): boolean;
	/** Pointer input: starts a round when idle, and is the reader's input while they play. */
	press(x: number, y: number): void;
	move(x: number, y: number): void;
	/** `click` when the press didn't do anything for the game, so the page can treat it as a click. */
	release(x: number, y: number): 'click' | 'play' | 'none';
	/** Keyboard input while the reader plays. Returns whether the game used the key. */
	key(key: PondGameKey): boolean;
	/** Starts the reader's round from the keyboard. */
	start(): void;
	/** The computer plays a quick round, which it wins, and the page turns where it ends. */
	autoPlay(): void;
	/** Ends the computer's round now, from where it is. */
	finish(): void;
	/** Stops everything without a result, such as when the story moves to another page. */
	reset(): void;
	/** Moves the game along, once per frame, before drawing. */
	tick(): void;
	/** Draws the game over the page. */
	paint(frame: IPondFrame): void;
}

export type PondGameFactory = (host: IPondGameHost) => IPondGame;

/** The game that fits each page. Pages without one of their own play Skip. */
export function pondGameFor(pageId: string): PondGameId {
	switch (pageId) {
		case 'year':
		case 'commits':
			return 'lilypads';
		case 'tokens':
		case 'next':
			return 'ripples';
		case 'longest':
		case 'models':
			return 'fishing';
		case 'languages':
			return 'koi';
		case 'github':
		case 'team':
			return 'ferry';
		default:
			return 'skip';
	}
}

export function pondGameName(id: PondGameId): string {
	switch (id) {
		case 'skip': return localize('unwrapped.game.skip', "Skip");
		case 'koi': return localize('unwrapped.game.koi', "Koi");
		case 'lilypads': return localize('unwrapped.game.lilypads', "Lily Pads");
		case 'ferry': return localize('unwrapped.game.ferry', "Ferry");
		case 'fishing': return localize('unwrapped.game.fishing', "Fishing");
		case 'ripples': return localize('unwrapped.game.ripples', "Ripples");
	}
}

// --- Drawing helpers the games share

/** A stone in square pixels, with a lighter top, so it reads at any size. */
export function pondStone(frame: IPondFrame, x: number, y: number, size: number): void {
	const p = Math.max(1, size / 3);
	frame.dot(x, y, p * 5.6, PondTone.none, 0.9);
	for (let row = -1; row <= 1; row++) {
		const half = row === 0 ? 2 : 1;
		for (let col = -half; col <= half; col++) {
			frame.dot(x + col * p, y + row * p * 0.8, p * 1.05, row < 0 ? PondTone.bright : PondTone.mid);
		}
	}
}

/** An ellipse of glyphs lying flat on the water, such as a ring to aim through. */
export function pondRing(frame: IPondFrame, x: number, y: number, radius: number, tone: number, count: number, glyph: string): void {
	const size = Math.max(4, Math.min(12, radius * 0.5));
	for (let i = 0; i < count; i++) {
		const angle = i / count * TAU;
		const px = x + Math.cos(angle) * radius;
		const py = y + Math.sin(angle) * radius * 0.34;
		if (py > frame.horizon + 1) {
			frame.glyph(glyph, px, py, size, tone);
		}
	}
}

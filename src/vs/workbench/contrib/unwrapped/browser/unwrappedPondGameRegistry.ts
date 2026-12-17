/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IPondGame, IPondGameHost, PondGameId } from './unwrappedPondGames.js';
import { PondKoi } from './unwrappedPondKoi.js';
import { PondLilyPads } from './unwrappedPondLilyPads.js';
import { PondSkip } from './unwrappedPondSkip.js';

/** Makes a game. Games that aren't built yet play Skip. */
export function createPondGame(id: PondGameId, host: IPondGameHost): IPondGame {
	switch (id) {
		case 'koi':
			return new PondKoi(host);
		case 'lilypads':
			return new PondLilyPads(host);
		case 'skip':
		default:
			return new PondSkip(host);
	}
}

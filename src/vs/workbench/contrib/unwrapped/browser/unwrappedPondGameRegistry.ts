/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { PondFerry } from './unwrappedPondFerry.js';
import { PondFishing } from './unwrappedPondFishing.js';
import { IPondGame, IPondGameHost, PondGameId } from './unwrappedPondGames.js';
import { PondRipples } from './unwrappedPondRipples.js';
import { PondSkip } from './unwrappedPondSkip.js';

/** Makes a game. Games that aren't built yet play Skip. */
export function createPondGame(id: PondGameId, host: IPondGameHost): IPondGame {
	switch (id) {
		case 'ripples':
			return new PondRipples(host);
		case 'fishing':
			return new PondFishing(host);
		case 'ferry':
			return new PondFerry(host);
		case 'skip':
		default:
			return new PondSkip(host);
	}
}

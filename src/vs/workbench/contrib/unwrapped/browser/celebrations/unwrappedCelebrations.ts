/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { UnwrappedCelebrationId } from '../../common/unwrappedConfiguration.js';
import { IUnwrappedExperienceDescriptor } from './unwrappedCelebration.js';
import { unwrappedArcade } from './unwrappedArcade.js';
import { unwrappedCrowd } from './unwrappedCrowd.js';
import { unwrappedFireworks } from './unwrappedFireworks.js';
import { unwrappedMixtape } from './unwrappedMixtape.js';
import { unwrappedSkyline } from './unwrappedSkyline.js';

/** Every celebration, in the order the switcher lists them. */
export const unwrappedCelebrations: readonly IUnwrappedExperienceDescriptor[] = [unwrappedFireworks, unwrappedSkyline, unwrappedMixtape, unwrappedArcade, unwrappedCrowd];

export function getUnwrappedCelebration(id: UnwrappedCelebrationId): IUnwrappedExperienceDescriptor {
	return unwrappedCelebrations.find(celebration => celebration.id === id) ?? unwrappedCelebrations[0];
}

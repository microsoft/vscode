/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { defineThemedFixtureGroup } from '../../../../../test/browser/componentFixtures/fixtureUtils.js';
import { unwrappedSkyline } from '../../../browser/celebrations/unwrappedSkyline.js';
import { unwrappedCelebrationFixtures } from './unwrappedCelebrationFixtureUtils.js';

// Keep this list in step with the celebration's moments: each gets a settled still.
export default defineThemedFixtureGroup({ path: 'sessions/unwrapped/' }, unwrappedCelebrationFixtures(unwrappedSkyline, ['grid', 'rise', 'busiest', 'streak', 'hour', 'quiet', 'saves', 'commits', 'languages', 'github', 'verdict', 'finale']));

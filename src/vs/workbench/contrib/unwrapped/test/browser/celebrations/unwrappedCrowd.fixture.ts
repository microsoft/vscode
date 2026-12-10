/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { defineThemedFixtureGroup } from '../../../../../test/browser/componentFixtures/fixtureUtils.js';
import { unwrappedCrowd } from '../../../browser/celebrations/unwrappedCrowd.js';
import { unwrappedCelebrationFixtures } from './unwrappedCelebrationFixtureUtils.js';

// Keep this list in step with the celebration's moments: each gets a settled still.
export default defineThemedFixtureGroup({ path: 'sessions/unwrapped/' }, unwrappedCelebrationFixtures(unwrappedCrowd, ['first', 'crowd', 'turns', 'busiest', 'streak', 'rhythm', 'saves', 'languages', 'commits', 'github', 'verdict', 'finale']));

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { createUnwrappedYear } from '../../../browser/celebrations/unwrappedCelebration.js';
import { IUnwrappedHistory } from '../../../browser/unwrappedHistory.js';
import { unwrappedChapters } from '../../../browser/unwrappedPresentation.js';
import { aggregateUnwrapped, IUnwrappedTurn } from '../../../common/unwrapped.js';

suite('VS Code Unwrapped celebrations', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function history(days: readonly number[]): IUnwrappedHistory {
		const turns: IUnwrappedTurn[] = [];
		days.forEach((count, day) => {
			for (let i = 0; i < count; i++) {
				const startedAt = new Date(2026, 0, 1 + day, 10 + i).getTime();
				turns.push({ id: `${day}-${i}`, session: `session-${day}`, harness: 'Copilot', startedAt, endedAt: startedAt + 1000, duration: 1000, completed: true });
			}
		});
		const snapshot = aggregateUnwrapped(turns, 2026, new Date(2026, 0, 20).getTime());
		return { snapshot, github: undefined, blobby: { enabled: false, unlocked: 0, total: 12 }, sources: [], failedRecords: 0, unavailableSources: [] };
	}

	test('finds the busiest day, the longest streak and the days still ahead', () => {
		// January 2 to 4 is the longest run; January 7 is the busiest day.
		const recap = history([0, 1, 2, 1, 0, 0, 5, 1]);
		const year = createUnwrappedYear(recap, unwrappedChapters(recap.snapshot));
		assert.deepStrictEqual({
			days: year.days.length,
			today: year.today,
			busiest: year.busiestDay && { index: year.busiestDay.index, turns: year.busiestDay.turns, level: year.busiestDay.level },
			streak: year.streak,
			levels: year.days.slice(0, 8).map(day => day.level),
			future: year.days.filter(day => day.future).length,
			peakHour: year.peakHour,
			hasSummary: year.chapters.some(chapter => chapter.id === 'summary'),
		}, {
			days: 365,
			today: 19,
			busiest: { index: 6, turns: 5, level: 1 },
			streak: { start: 1, length: 3 },
			levels: [0, 0.2, 0.4, 0.2, 0, 0, 1, 0.2],
			future: 345,
			peakHour: 10,
			hasSummary: false,
		});
	});
});

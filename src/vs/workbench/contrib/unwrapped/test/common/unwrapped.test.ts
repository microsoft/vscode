/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { aggregateUnwrapped, dayOfYear, daysInYear, IUnwrappedTurn } from '../../common/unwrapped.js';

suite('VS Code Unwrapped aggregation', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const start = new Date(2026, 3, 10, 12).getTime();
	const asOf = new Date(2026, 11, 3).getTime();
	const turn = (id: string, session: string, offset: number, duration: number): IUnwrappedTurn => ({
		id, session, harness: 'Copilot', startedAt: start + offset, endedAt: start + offset + duration, duration, completed: true,
	});

	test('merges intervals within sessions and excludes touching endpoints', () => {
		const result = aggregateUnwrapped([
			turn('1', 'a', 0, 100),
			turn('2', 'a', 10, 100),
			turn('3', 'b', 110, 50),
			turn('4', 'c', 120, 10),
		], 2026, asOf);
		assert.deepStrictEqual([result.sessions, result.turns, result.peakParallelSessions, result.longestTurnMs, result.activeDays], [3, 4, 2, 100, 1]);
	});

	test('counts the longest run of consecutive active days and turns per weekday', () => {
		const day = 86_400_000;
		const result = aggregateUnwrapped([
			turn('1', 'a', 0, 10),
			turn('2', 'a', day, 10),
			turn('3', 'a', 2 * day, 10),
			turn('4', 'a', 2 * day + 1000, 10),
			turn('5', 'a', 5 * day, 10),
		], 2026, asOf);
		assert.deepStrictEqual({ streak: result.longestStreak, weekdays: result.weekdays }, { streak: 3, weekdays: [2, 0, 0, 1, 0, 1, 1] });
	});

	test('counts turns on each local day of the year, for the calendar of active days', () => {
		const day = 86_400_000;
		const result = aggregateUnwrapped([turn('1', 'a', 0, 10), turn('2', 'a', 1000, 10), turn('3', 'b', 2 * day, 10)], 2026, asOf);
		const first = dayOfYear(start, 2026);
		assert.deepStrictEqual({ length: result.daily?.length, first: result.daily?.[first], gap: result.daily?.[first + 1], third: result.daily?.[first + 2], total: result.daily?.reduce((sum, count) => sum + count, 0) }, { length: daysInYear(2026), first: 2, gap: 0, third: 1, total: 3 });
	});

	test('deduplicates copies but not identical turn IDs from different sessions', () => {
		const first = turn('1', 'a', 0, 100);
		const result = aggregateUnwrapped([first, first, turn('1', 'b', 0, 100)], 2026, asOf);
		assert.deepStrictEqual([result.sessions, result.turns, result.peakParallelSessions], [2, 2, 2]);
	});

	test('counts only whole-turn valid usage and does not add cached input twice', () => {
		const result = aggregateUnwrapped([
			{ ...turn('1', 'a', 0, 100), tokens: [{ model: 'a', inputTokens: 100, outputTokens: 20, cachedTokens: 40 }] },
			turn('2', 'a', 100, 100),
			{ ...turn('3', 'a', 200, 100), tokens: [{ model: 'a', inputTokens: NaN, outputTokens: 20, cachedTokens: 0 }] },
		], 2026, asOf);
		assert.deepStrictEqual([result.inputTokens, result.outputTokens, result.cachedTokens, result.tokenTurns, result.turns], [100, 20, 40, 1, 3]);
	});

	test('does not fabricate missing timing and excludes unfinished durations', () => {
		const result = aggregateUnwrapped([
			{ ...turn('1', 'a', 0, 100), startedAt: undefined },
			{ ...turn('2', 'a', 0, 100), endedAt: undefined, duration: NaN },
			{ ...turn('3', 'a', 0, 100), completed: false },
		], 2026, asOf);
		assert.deepStrictEqual([result.turns, result.undatedTurns, result.timedTurns, result.peakParallelSessions, result.longestTurnMs], [2, 1, 0, undefined, undefined]);
	});

	test('uses local calendar year and a fixed exclusive cutoff', () => {
		const result = aggregateUnwrapped([
			{ ...turn('1', 'a', 0, 1), startedAt: new Date(2025, 11, 31, 23, 59).getTime() },
			{ ...turn('2', 'a', 0, 1), startedAt: new Date(2026, 0, 1).getTime(), endedAt: undefined },
			{ ...turn('3', 'a', 0, 1), startedAt: asOf },
		], 2026, asOf);
		assert.deepStrictEqual([result.turns, result.activeDays, result.hours[0]], [1, 1, 1]);
	});

	test('ranks recorded models, skill references and attributed MCP calls deterministically', () => {
		const result = aggregateUnwrapped([
			{ ...turn('1', 'a', 0, 1), model: { id: 'model-a', attribution: 'selected' }, skills: ['tests', 'tests'], mcpServers: [{ name: 'server', displayName: 'Friendly Server' }, { name: 'server' }] },
			{ ...turn('2', 'a', 0, 1), model: { id: 'model-a', attribution: 'reported', displayName: 'Model' }, skills: ['tests'] },
			{ ...turn('3', 'a', 0, 1), model: { id: 'model-b', attribution: 'reported', displayName: 'Model' }, mcpServers: [{ name: 'other', displayName: 'Friendly Server' }] },
		], 2026, asOf);
		assert.deepStrictEqual([result.models, result.skills, result.mcpServers], [
			[{ id: 'model-a', attribution: 'reported', count: 1, displayName: 'Model' }, { id: 'model-a', attribution: 'selected', count: 1 }, { id: 'model-b', attribution: 'reported', count: 1, displayName: 'Model' }],
			[{ name: 'tests', count: 2 }],
			[{ name: 'server', count: 2, displayName: 'Friendly Server' }, { name: 'other', count: 1, displayName: 'Friendly Server' }],
		]);
	});

	test('falls back to recorded identities when a ranking has conflicting display names', () => {
		const result = aggregateUnwrapped([
			{ ...turn('1', 'a', 0, 1), model: { id: 'model', attribution: 'reported', displayName: 'One' }, mcpServers: [{ name: 'server', displayName: 'One' }] },
			{ ...turn('2', 'a', 0, 1), model: { id: 'model', attribution: 'reported', displayName: 'Two' }, mcpServers: [{ name: 'server', displayName: 'Two' }, { name: 'server' }] },
		], 2026, asOf);
		assert.deepStrictEqual([result.models, result.mcpServers], [
			[{ id: 'model', attribution: 'reported', count: 2 }],
			[{ name: 'server', count: 3 }],
		]);
	});

	test('ranks projects by distinct sessions rather than turns', () => {
		const result = aggregateUnwrapped([
			{ ...turn('1', 'a', 0, 1), project: 'owner/busy' },
			{ ...turn('2', 'a', 0, 1), project: 'owner/busy' },
			{ ...turn('3', 'a', 0, 1), project: 'owner/busy' },
			{ ...turn('4', 'b', 0, 1), project: 'owner/wide' },
			{ ...turn('5', 'c', 0, 1), project: 'owner/wide' },
			turn('6', 'd', 0, 1),
		], 2026, asOf);
		assert.deepStrictEqual(result.projects, [{ name: 'owner/wide', count: 2 }, { name: 'owner/busy', count: 1 }]);
	});
});

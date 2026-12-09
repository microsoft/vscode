/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { unwrappedChapters } from '../../browser/unwrappedPresentation.js';
import { unwrappedLongestRun } from '../../browser/unwrappedScenes.js';
import { unwrappedFinaleStats, unwrappedStoryPages } from '../../browser/unwrappedStory.js';
import { createUnwrappedFixtureHistory } from './unwrappedFixtureData.js';

suite('VS Code Unwrapped story', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('opens with the gift and the year, tells each chapter once, then reveals the verdict and closes', () => {
		const history = createUnwrappedFixtureHistory();
		const chapters = unwrappedChapters(history.snapshot, history.github, history.blobby);
		const ids = unwrappedStoryPages(history, chapters).map(page => page.id);
		const expected = chapters.map(chapter => chapter.id).filter(id => id !== 'summary' && id !== 'editorRhythm');
		assert.deepStrictEqual(ids, ['gift', 'intro', ...expected, 'verdict', 'finale']);
	});

	test('keeps the editor rhythm for people without chat history', () => {
		const history = createUnwrappedFixtureHistory({ withoutChat: true });
		const chapters = unwrappedChapters(history.snapshot, history.github, history.blobby);
		const ids = unwrappedStoryPages(history, chapters).map(page => page.id);
		assert.ok(chapters.some(chapter => chapter.id === 'editorRhythm'));
		assert.ok(ids.includes('editorRhythm'));
		assert.ok(!ids.includes('rhythm'));
	});

	test('keeps project, model and tool names off the shareable finale', () => {
		const history = createUnwrappedFixtureHistory();
		const { snapshot } = history;
		const finale = unwrappedFinaleStats(history).map(stat => `${stat.label} ${stat.value} ${stat.text}`).join('\n');
		const names = [
			...snapshot.projects.map(project => project.name),
			...snapshot.models.flatMap(model => [model.id, model.displayName ?? model.id]),
			...snapshot.skills.map(skill => skill.name),
			...snapshot.mcpServers.flatMap(server => [server.name, server.displayName ?? server.name]),
		];
		assert.ok(names.length > 0);
		assert.deepStrictEqual(names.filter(name => finale.includes(name)), []);
		assert.ok(unwrappedFinaleStats(history).length <= 5);
	});

	test('finds the longest run of active days, earliest first on ties', () => {
		assert.deepStrictEqual(unwrappedLongestRun([0, 2, 1, 0, 3, 1, 4, 0, 1]), { start: 4, length: 3 });
		assert.deepStrictEqual(unwrappedLongestRun([1, 1, 0, 1, 1]), { start: 0, length: 2 });
		assert.strictEqual(unwrappedLongestRun([0, 0, 0]), undefined);
		assert.strictEqual(unwrappedLongestRun([]), undefined);
	});
});

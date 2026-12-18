/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { suite, test } from 'node:test';
import { generateMarkdown } from '../screenshotDiffReport.ts';

suite('Screenshot diff report', () => {
	test('folds fixtures beyond the first expanded ones into one collapsed group per section', () => {
		const changed = Array.from({ length: 7 }, (_, i) => ({ fixtureId: `changed/${i}`, beforeHash: `b${i}`, afterHash: `a${i}`, afterPath: `a${i}.png` }));
		const added = [{ fixtureId: 'added/0', afterHash: 'n0', afterPath: 'n0.png' }];
		const markdown = generateMarkdown({ changed, added, removed: [], errored: [] }, 'https://example.com', '1'.repeat(40), '2'.repeat(40), new Map());

		const structure = markdown.split('\n').filter(line => line.startsWith('###') || line.includes('details>') || line.startsWith('<details'));
		assert.deepStrictEqual(structure, [
			'### Changed (7)',
			'<details open><summary><code>changed/0</code></summary>', '</details>',
			'<details open><summary><code>changed/1</code></summary>', '</details>',
			'<details open><summary><code>changed/2</code></summary>', '</details>',
			'<details open><summary><code>changed/3</code></summary>', '</details>',
			'<details open><summary><code>changed/4</code></summary>', '</details>',
			'<details><summary>2 more changed fixtures</summary>',
			'<details><summary><code>changed/5</code></summary>', '</details>',
			'<details><summary><code>changed/6</code></summary>', '</details>',
			'</details>',
			'### Added (1)',
			'<details open><summary><code>added/0</code></summary>', '</details>',
		]);
	});

	test('folds errored fixtures beyond the first expanded ones', () => {
		const errored = Array.from({ length: 6 }, (_, i) => ({ fixtureId: `errored/${i}`, errorMessage: 'boom' }));
		const markdown = generateMarkdown({ changed: [], added: [], removed: [], errored }, 'https://example.com', null, '2'.repeat(40), new Map());

		const structure = markdown.split('\n').filter(line => line.includes('details>') || line.startsWith('<details'));
		assert.deepStrictEqual(structure.slice(-5), [
			'</details>',
			'<details><summary>1 more errored fixture</summary>',
			'<details><summary><code>errored/5</code> — boom</summary>',
			'</details>',
			'</details>',
		]);
	});
});

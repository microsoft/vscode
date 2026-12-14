/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { contextDocument } from '../../common/actionPlatformContextEntries.js';
import { keysForSection, sectionAt, validatePlatformToml } from '../../common/actionPlatformToml.js';

const messages = {
	unknownSection: (name: string) => `section ${name}`,
	unknownKey: (key: string, section: string) => `key ${key} in ${section}`,
	arrayMismatch: (name: string, array: boolean) => `${name} array=${array}`,
};

const sample = [
	'[project]',
	'name = "api" # the [name]',
	'colour = "blue"',
	'',
	'[components.web]',
	'path = "apps/web"',
	'',
	'[[deploy.targets]]',
	'name = "pypi"',
	'stages = [',
	'  "dev",',
	'  "prod = x",',
	']',
	'',
	'[scopes]',
	'[deploy]',
	'notes = """',
	'oops = 1',
	'"""',
	'[weird]',
	'anything = 1',
].join('\n');

suite('ActionPlatform platform.toml and context', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('flags unknown sections and keys, skipping multi-line values', () => {
		assert.deepStrictEqual(validatePlatformToml(sample, messages), [
			{ line: 3, startColumn: 1, endColumn: 7, message: 'key colour in project' },
			{ line: 15, startColumn: 2, endColumn: 8, message: 'scopes array=true' },
			{ line: 17, startColumn: 1, endColumn: 6, message: 'key notes in deploy' },
			{ line: 20, startColumn: 2, endColumn: 7, message: 'section weird' }
		]);
	});

	test('completes keys of the section at the cursor', () => {
		assert.deepStrictEqual({
			section: sectionAt(sample, 9),
			keys: keysForSection(sectionAt(sample, 6)),
			none: keysForSection(undefined)
		}, { section: 'deploy.targets', keys: ['path'], none: [] });
	});

	test('renders a context entry as Markdown', () => {
		assert.strictEqual(
			contextDocument({ id: '1', title: 'Runbook', body: 'Restart it.\n', tags: ['ops', 'k8s'], updated_at: '2026-01-01' }),
			'# Runbook\n\n`ops` `k8s`\n\nRestart it.\n'
		);
	});
});

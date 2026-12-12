/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Readable } from 'stream';
import { suite, test } from 'node:test';
import { stylelintFilter } from '../../filters.ts';
import gulpstylelint, { resolveStylelintMatches, resolveStylelintSources } from '../../stylelint.ts';

suite('stylelint', () => {

	test('uses the full filter without positional arguments', () => {
		assert.deepStrictEqual(resolveStylelintSources(['node', 'build/stylelint.ts']), {
			sources: Array.from(stylelintFilter),
			explicit: false,
		});

		test('includes production extension CSS but excludes extension tests', () => {
			assert.ok(stylelintFilter.includes('extensions/**/*.css'));
			assert.ok(stylelintFilter.includes('!extensions/**/test/**'));
		});
	});

	test('resolves multiple positional and path arguments', () => {
		assert.deepStrictEqual(resolveStylelintSources([
			'node',
			'build/stylelint.ts',
			'src/vs/base',
			'--path=src/vs/editor/**/*.css',
			'-p',
			'src/vs/platform/example.css',
		]), {
			sources: [
				'src/vs/base/**/*.css',
				'src/vs/editor/**/*.css',
				'src/vs/platform/example.css',
			],
			explicit: true,
		});
	});

	test('excludes test CSS from production selector checks', async () => {
		const [source, sourceTest, sourceTestData, windowsSourceTest, extension, extensionTest] = await Promise.all([
			hasClassAttributeSubstringError('src/vs/workbench/browser/example.css'),
			hasClassAttributeSubstringError('src/vs/workbench/test/browser/componentFixtures/example.css'),
			hasClassAttributeSubstringError('src/vs/workbench/test-data/example.css'),
			hasClassAttributeSubstringError('src\\vs\\workbench\\test\\browser\\componentFixtures\\example.css'),
			hasClassAttributeSubstringError('extensions/example/browser/example.css'),
			hasClassAttributeSubstringError('extensions/example/test/example.css'),
		]);

		assert.deepStrictEqual({
			source,
			sourceTest,
			sourceTestData,
			windowsSourceTest,
			extension,
			extensionTest,
		}, {
			source: true,
			sourceTest: false,
			sourceTestData: false,
			windowsSourceTest: false,
			extension: true,
			extensionTest: false,
		});
	});

	test('rejects missing path argument values', () => {
		assert.throws(() => resolveStylelintSources([
			'node',
			'build/stylelint.ts',
			'--path',
		]), /Missing value for --path/);
	});

	test('rejects unmatched source patterns', () => {
		assert.throws(() => resolveStylelintMatches([
			'does-not-exist/**/*.css',
		]), /No CSS files matched the requested path/);
	});

	test('restricts workbench color schemes without blocking standalone styles', async () => {
		const css = '.component { & input { color-scheme: dark; } }';
		const errors = await Promise.all([
			getStylelintErrors('src/vs/workbench/browser/component.css', css),
			getStylelintErrors('src/vs/sessions/browser/component.css', css),
			getStylelintErrors('src/vs/workbench/browser/standalone.css', `/* stylelint-disable workbench-color-scheme */\n${css}`),
			getStylelintErrors('src/vs/editor/browser/component.css', css),
			getStylelintErrors('extensions/example/media/example.css', css),
			getStylelintErrors('src/vs/workbench/test/browser/component.css', css),
		]);
		assert.deepStrictEqual(errors.map(messages => messages.some(message => message.includes('inherit color-scheme'))), [true, true, false, false, false, false]);
	});

	test('rejects hardcoded scrollbar colors in nested workbench styles', async () => {
		const examples = [
			'.x::-webkit-scrollbar-thumb { background: var(--vscode-scrollbarSlider-background, transparent); &:hover { background: white; } }',
			'.x:is(.a, .b)::-webkit-scrollbar-thumb { @media (forced-colors: none) { background: white; } }',
			'.x { & > span { color: red; } scrollbar-color: var(--vscode-scrollbarSlider-background) white; }',
			'.x { scrollbar-color: var(--vscode-scrollbarSlider-background, white) transparent; }',
			'.x::-webkit-scrollbar-thumb { background: var(--vscode-scrollbarSlider-background) white; }',
			'.x::-webkit-scrollbar-thumb { background: var(--unrelated-color); }',
			'.x::-webkit-scrollbar-track { background: none; }',
			'.x { scrollbar-color: var(--vscode-scrollbarSlider-background, transparent) transparent; }',
			'.x::-webkit-scrollbar-track { background: var(--vscode-editor-background); }',
		];
		const errors = await Promise.all(examples.map(css => getStylelintErrors('src/vs/workbench/browser/component.css', css)));
		assert.deepStrictEqual(errors.map(messages => messages.some(message => message.includes('Native scrollbar colors'))), [true, true, true, true, true, true, false, false, false]);
		const exceptions = await Promise.all([
			getStylelintErrors('extensions/example/media/example.css', examples[0]),
			getStylelintErrors('src/vs/workbench/browser/standalone.css', `/* stylelint-disable native-scrollbar-color */\n${examples[0]}`),
		]);
		assert.deepStrictEqual(exceptions.map(messages => messages.some(message => message.includes('Native scrollbar colors'))), [false, false]);
	});
});

function hasClassAttributeSubstringError(relative: string): Promise<boolean> {
	return getStylelintErrors(relative, '.a[class*=x] {}')
		.then(errors => errors.some(message => message.includes('Class attribute substring selectors')));
}

function getStylelintErrors(relative: string, contents: string): Promise<string[]> {
	return new Promise((resolve, reject) => {
		const errors: string[] = [];
		const stream = gulpstylelint((message, isError) => {
			if (isError) {
				errors.push(message);
			}
		}, false, false);
		stream.on('data', () => undefined);
		stream.once('error', reject);
		stream.once('end', () => resolve(errors));
		Readable.from([{
			relative,
			contents: Buffer.from(contents),
		}]).pipe(stream);
	});
}

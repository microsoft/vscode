/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { afterEach, beforeEach, suite, test } from 'node:test';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { runInNewContext } from 'vm';
import fancyLog from 'fancy-log';
import File from 'vinyl';
import * as i18n from '../i18n.ts';
import { collectStream } from './collectStream.ts';

suite('XLF Parser Tests', () => {
	const sampleXlf = '<?xml version="1.0" encoding="utf-8"?><xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2"><file original="vs/base/common/keybinding" source-language="en" datatype="plaintext"><body><trans-unit id="key1"><source xml:lang="en">Key #1</source></trans-unit><trans-unit id="key2"><source xml:lang="en">Key #2 &amp;</source></trans-unit></body></file></xliff>';
	const sampleTranslatedXlf = '<?xml version="1.0" encoding="utf-8"?><xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2"><file original="vs/base/common/keybinding" source-language="en" target-language="ru" datatype="plaintext"><body><trans-unit id="key1"><source xml:lang="en">Key #1</source><target>Кнопка #1</target></trans-unit><trans-unit id="key2"><source xml:lang="en">Key #2 &amp;</source><target>Кнопка #2 &amp;</target></trans-unit></body></file></xliff>';
	const name = 'vs/base/common/keybinding';
	const keys = ['key1', 'key2'];
	const messages = ['Key #1', 'Key #2 &'];
	const translatedMessages = { key1: 'Кнопка #1', key2: 'Кнопка #2 &' };

	test('Keys & messages to XLF conversion', () => {
		const xlf = new i18n.XLF('vscode-workbench');
		xlf.addFile(name, keys, messages);
		const xlfString = xlf.toString();

		assert.strictEqual(xlfString.replace(/\s{2,}/g, ''), sampleXlf);
	});

	test('XLF to keys & messages conversion', () => {
		i18n.XLF.parse(sampleTranslatedXlf).then(function (resolvedFiles) {
			assert.deepStrictEqual(resolvedFiles[0].messages, translatedMessages);
			assert.strictEqual(resolvedFiles[0].name, name);
		});
	});

	test('JSON file source path to Transifex resource match', () => {
		const editorProject: string = 'vscode-editor',
			workbenchProject: string = 'vscode-workbench',
			sessionsProject: string = 'vscode-sessions';

		const platform: i18n.Resource = { name: 'vs/platform', project: editorProject },
			editorContrib = { name: 'vs/editor/contrib', project: editorProject },
			editor = { name: 'vs/editor', project: editorProject },
			base = { name: 'vs/base', project: editorProject },
			code = { name: 'vs/code', project: workbenchProject },
			workbenchParts = { name: 'vs/workbench/contrib/html', project: workbenchProject },
			workbenchServices = { name: 'vs/workbench/services/textfile', project: workbenchProject },
			workbench = { name: 'vs/workbench', project: workbenchProject },
			sessionsContrib = { name: 'vs/sessions/contrib/chat', project: sessionsProject },
			sharedSessions = { name: 'vs/workbench/contrib/sessions', project: sessionsProject },
			sessionChanges = { name: 'vs/workbench/contrib/sessionChanges', project: sessionsProject },
			sessionsServices = { name: 'vs/workbench/services/sessions', project: sessionsProject },
			sessionsPart = { name: 'vs/workbench/browser/parts/sessions', project: sessionsProject },
			sessions = { name: 'vs/sessions', project: sessionsProject };

		assert.deepStrictEqual(i18n.getResource('vs/platform/actions/browser/menusExtensionPoint'), platform);
		assert.deepStrictEqual(i18n.getResource('vs/editor/contrib/clipboard/browser/clipboard'), editorContrib);
		assert.deepStrictEqual(i18n.getResource('vs/editor/common/modes/modesRegistry'), editor);
		assert.deepStrictEqual(i18n.getResource('vs/base/common/errorMessage'), base);
		assert.deepStrictEqual(i18n.getResource('vs/code/electron-main/window'), code);
		assert.deepStrictEqual(i18n.getResource('vs/workbench/contrib/html/browser/webview'), workbenchParts);
		assert.deepStrictEqual(i18n.getResource('vs/workbench/services/textfile/node/testFileService'), workbenchServices);
		assert.deepStrictEqual(i18n.getResource('vs/workbench/browser/parts/panel/panelActions'), workbench);
		assert.deepStrictEqual(i18n.getResource('vs/sessions/contrib/chat/browser/chatWidget'), sessionsContrib);
		assert.deepStrictEqual(i18n.getResource('vs/sessions/browser/layoutActions'), sessions);
		assert.deepStrictEqual(i18n.getResource('vs/workbench/contrib/sessions/browser/sessionsService'), sharedSessions);
		assert.deepStrictEqual(i18n.getResource('vs/workbench/contrib/sessionChanges/browser/changesView'), sessionChanges);
		assert.deepStrictEqual(i18n.getResource('vs/workbench/services/sessions/common/session'), sessionsServices);
		assert.deepStrictEqual(i18n.getResource('vs/workbench/browser/parts/sessions/sessionsPart'), sessionsPart);
		assert.deepStrictEqual(i18n.getResource('vs/workbench/contrib/sessionsWelcome/browser/x'), { name: 'vs/workbench/contrib/sessionsWelcome', project: workbenchProject });
	});
});

suite('Monaco NLS bundles', () => {
	const moduleId = 'vs/editor/editor.main';
	let languageDirectory: string;

	beforeEach(() => {
		languageDirectory = mkdtempSync(join(tmpdir(), 'vscode-monaco-nls-'));
	});

	afterEach(() => {
		rmSync(languageDirectory, { recursive: true, force: true });
	});

	async function generatePortugueseBundle() {
		const stream = i18n.processNlsFiles({
			languageDirectory,
			fileHeader: '',
			languages: i18n.extraLanguages.filter(language => language.id === 'pt-br'),
		});
		const output = collectStream<File>(stream);
		stream.end(new File({
			path: join(languageDirectory, 'nls.keys.json'),
			contents: Buffer.from(JSON.stringify([
				[moduleId, ['translated']],
				['vs/editor/common/config/editorOptions', ['fallback']],
			])),
		}));

		const bundle = (await output).find(file => basename(file.path) === 'nls.messages.pt-br.js');
		assert.ok(bundle?.isBuffer(), 'Expected a Brazilian Portuguese bundle');
		const context: { _VSCODE_NLS_LANGUAGE?: string; _VSCODE_NLS_MESSAGES: (string | null)[] } = { _VSCODE_NLS_MESSAGES: [] };
		runInNewContext(bundle.contents.toString('utf8'), context);
		return { language: context._VSCODE_NLS_LANGUAGE, messages: Array.from(context._VSCODE_NLS_MESSAGES) };
	}

	test('loads Brazilian Portuguese translations without changing the published locale ID', async () => {
		const translationsDirectory = join(languageDirectory, 'vscode-language-pack-pt-BR', 'translations');
		mkdirSync(translationsDirectory, { recursive: true });
		writeFileSync(join(translationsDirectory, 'main.i18n.json'), JSON.stringify({
			version: '1.0.0',
			contents: { [moduleId]: { translated: 'A\u00e7\u00e3o' } },
		}));

		assert.deepStrictEqual(await generatePortugueseBundle(), { language: 'pt-br', messages: ['A\u00e7\u00e3o', null] });
	});

	test('warns with the case-sensitive path and preserves fallback slots when translations are missing', async t => {
		const warn = t.mock.method(fancyLog, 'warn');
		const bundle = await generatePortugueseBundle();
		const expectedFile = join(languageDirectory, 'vscode-language-pack-pt-BR', 'translations', 'main.i18n.json');

		assert.deepStrictEqual({
			bundle,
			warnings: warn.mock.calls.map(call => call.arguments[1]),
		}, {
			bundle: { language: 'pt-br', messages: [null, null] },
			warnings: [`No translations found for pt-br. Looking at ${expectedFile}`],
		});
	});
});

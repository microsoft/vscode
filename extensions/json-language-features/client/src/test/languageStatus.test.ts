/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { suite, test } from 'node:test';
import * as path from 'path';
import { createLoader } from './schemaRequestTestUtils';

type LanguageStatus = typeof import('../languageStatus');
type ShowSchemas = (input: { schemas: string[]; uri: string }) => void;

suite('JSON language status', () => {
	test('regression: the schema quick pick is disposed when it hides', () => {
		let showSchemas: ShowSchemas | undefined;
		let hide: (() => void) | undefined;
		let disposeCount = 0;
		const load = createLoader({
			vscode: {
				Uri: { parse: (value: string) => value },
				Disposable: { from() { } },
				ThemeIcon: class { },
				LanguageStatusSeverity: {},
				QuickPickItemKind: {},
				l10n: { t: (message: string) => message },
				extensions: { all: [] },
				commands: { registerCommand(_id: string, handler: ShowSchemas) { showSchemas = handler; } },
				languages: { createLanguageStatusItem: () => ({}) },
				window: {
					onDidChangeActiveTextEditor() { },
					createQuickPick: () => ({
						show() { },
						dispose() { disposeCount++; },
						onDidHide(listener: () => void) { hide = listener; },
						onDidAccept() { },
						onDidTriggerItemButton() { }
					})
				},
				workspace: {
					getWorkspaceFolder() { },
					getConfiguration: () => ({ inspect() { } })
				}
			},
			'./jsonClient': { CommandIds: {} }
		});
		const { createLanguageStatusItem } = load<LanguageStatus>(path.join(__dirname, '..', 'languageStatus.js'));
		createLanguageStatusItem('json', async () => ({ schemas: [] }));

		showSchemas?.({ schemas: [], uri: 'file:///test.json' });
		const disposedWhileOpen = disposeCount;
		hide?.();

		assert.deepStrictEqual({ disposedWhileOpen, disposedAfterHide: disposeCount }, { disposedWhileOpen: 0, disposedAfterHide: 1 });
	});
});

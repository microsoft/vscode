/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as vscode from 'vscode';
import { PickRemoteSourceOptions } from '../api/git-base';
import { Model } from '../model';
import { pickRemoteSource } from '../remoteSource';

suite('pickRemoteSource', () => {

	const createQuickPick = vscode.window.createQuickPick;
	const undisposed = new Set<vscode.QuickInput>();

	setup(() => {
		undisposed.clear();
		vscode.window.createQuickPick = <T extends vscode.QuickPickItem>() => {
			const quickPick = createQuickPick<T>();
			const dispose = quickPick.dispose;
			quickPick.dispose = () => {
				undisposed.delete(quickPick);
				dispose.call(quickPick);
			};
			undisposed.add(quickPick);
			return quickPick;
		};
	});

	teardown(() => {
		vscode.window.createQuickPick = createQuickPick;
	});

	async function pickAndClose(options: PickRemoteSourceOptions): Promise<void> {
		const model = new Model();
		model.registerRemoteSourceProvider({ name: 'test', getRemoteSources: () => [] });

		const result = pickRemoteSource(model, options);
		undisposed.forEach(quickPick => quickPick.hide());
		await result;
	}

	test('disposes the quick pick when it is closed', async () => {
		await pickAndClose({});

		assert.strictEqual(undisposed.size, 0);
	});

	test('leaves no quick pick undisposed when the provider is known', async () => {
		await pickAndClose({ providerName: 'test' });

		assert.strictEqual(undisposed.size, 0);
	});
});

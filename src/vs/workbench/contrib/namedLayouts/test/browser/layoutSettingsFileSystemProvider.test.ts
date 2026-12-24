/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileChangeType, toFileSystemProviderErrorCode } from '../../../../../platform/files/common/files.js';
import { StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { getLayoutSettingsResource, LayoutSettingsFileSystemProvider } from '../../browser/layoutSettingsFileSystemProvider.js';
import { NamedLayoutSettingsStore } from '../../browser/namedLayoutsService.js';

suite('LayoutSettingsFileSystemProvider', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('the settings file of a named layout has the settings stored with the layout, writing it stores them, another window changing or deleting the layout changes it, and a layout that does not exist has none', async () => {
		const storageService = store.add(new TestStorageService());
		const storeFromOtherWindow = (key: string, value: string) => storageService.store(`workbench.namedLayouts.layout.debug.${key}`, value, StorageScope.APPLICATION, StorageTarget.MACHINE, true);
		storeFromOtherWindow('name', 'Debug');
		const provider = store.add(new LayoutSettingsFileSystemProvider(new NamedLayoutSettingsStore(storageService)));
		const changes: string[] = [];
		store.add(provider.onDidChangeFile(fileChanges => changes.push(...fileChanges.map(change => `${change.type} ${change.resource.path}`))));
		const read = (id: string) => provider.readFile(getLayoutSettingsResource(id)).then(content => VSBuffer.wrap(content).toString(), toFileSystemProviderErrorCode);
		const write = (id: string, content: string) => provider.writeFile(getLayoutSettingsResource(id), VSBuffer.fromString(content).buffer).then(() => undefined, toFileSystemProviderErrorCode);

		const initial = await read('debug');
		await write('debug', '{ "workbench.editor.showTabs": "single" }');
		const stored = storageService.get('workbench.namedLayouts.layout.debug.settings', StorageScope.APPLICATION);
		storeFromOtherWindow('settings', '{ "workbench.editor.showTabs": "none" }');
		provider.refresh();
		const changedInOtherWindow = await read('debug');
		storageService.remove('workbench.namedLayouts.layout.debug.name', StorageScope.APPLICATION, true);
		provider.refresh();

		assert.deepStrictEqual({ initial, stored, changedInOtherWindow, deleted: await read('debug'), writeUnknown: await write('unknown', '{}'), changes }, {
			initial: '{}',
			stored: '{ "workbench.editor.showTabs": "single" }',
			changedInOtherWindow: '{ "workbench.editor.showTabs": "none" }',
			deleted: 'EntryNotFound',
			writeUnknown: 'EntryNotFound',
			changes: [`${FileChangeType.UPDATED} /debug/settings.json`, `${FileChangeType.DELETED} /debug/settings.json`],
		});
	});
});

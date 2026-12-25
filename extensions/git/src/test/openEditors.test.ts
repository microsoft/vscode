/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { Uri, workspace } from 'vscode';
import { Model } from '../model';

suite('git.autoRepositoryDetection and workspace folders', () => {
	teardown(() => sinon.restore());

	async function getOpenedFolders(autoRepositoryDetection: boolean | string, names: string[]): Promise<number> {
		const folders = names.map((name, index) => ({ name, index, uri: Uri.file(`/${name}`) }));
		sinon.stub(workspace, 'workspaceFolders').get(() => folders);
		const getConfiguration = workspace.getConfiguration;
		sinon.stub(workspace, 'getConfiguration').callsFake((section, scope) => {
			const config = getConfiguration(section, scope);
			return { ...config, get: (key: string, value?: unknown) => key === 'autoRepositoryDetection' ? autoRepositoryDetection : config.get(key, value) } as typeof config;
		});

		const openRepository = sinon.stub().resolves(undefined);
		const model = Object.assign(Object.create(Model.prototype), {
			logger: { trace: () => { }, warn: (message: string) => assert.fail(message) }, openRepositories: [],
			workspaceFolderRepositories: { getFolderLocationSwitches: () => undefined, warmRepositories: [] }, openRepository
		});
		await model.onDidChangeWorkspaceFolders({ added: folders, removed: [] });
		model.onDidChangeConfiguration({ affectsConfiguration: () => true });
		sinon.restore();
		return openRepository.callCount;
	}

	test('openEditors does not open the folders of a multi-root workspace', async () => {
		assert.deepStrictEqual({
			multiRoot: await getOpenedFolders('openEditors', ['a', 'b', 'c']),
			singleFolder: await getOpenedFolders('openEditors', ['a']),
			enabled: await getOpenedFolders(true, ['a', 'b', 'c']),
			subFolders: await getOpenedFolders('subFolders', ['a', 'b', 'c'])
		}, { multiRoot: 0, singleFolder: 2, enabled: 6, subFolders: 6 });
	});
});

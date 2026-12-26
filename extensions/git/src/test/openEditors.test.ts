/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { TextEditor, Uri, window, workspace, WorkspaceFolder } from 'vscode';
import { Model } from '../model';

suite('git.autoRepositoryDetection and workspace folders', () => {
	teardown(() => sinon.restore());

	function createModel(autoRepositoryDetection: boolean | string, names: string[]) {
		let folders = names.map((name, index): WorkspaceFolder => ({ name, index, uri: Uri.file(`/${name}`) }));
		sinon.stub(workspace, 'workspaceFolders').get(() => folders);
		const visibleTextEditors = sinon.stub(window, 'visibleTextEditors').get(() => []);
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
		return {
			openInitialFolders: () => model.onDidChangeWorkspaceFolders({ added: folders, removed: [] }),
			removeFolder: async (name: string) => {
				const removed = folders.filter(folder => folder.name === name);
				folders = folders.filter(folder => folder.name !== name);
				await model.onDidChangeWorkspaceFolders({ added: [], removed });
			},
			changeConfiguration: () => model.onDidChangeConfiguration({ affectsConfiguration: () => true }),
			showEditor: (file: string) => visibleTextEditors.get(() => [{ document: { uri: Uri.file(file) } } as TextEditor]),
			takeOpened: (): string[] => {
				const opened = openRepository.args.map(([repoPath]) => Uri.file(repoPath).path);
				openRepository.resetHistory();
				return opened;
			}
		};
	}

	async function getOpenedFolders(autoRepositoryDetection: boolean | string, names: string[]): Promise<string[][]> {
		const model = createModel(autoRepositoryDetection, names);
		await model.openInitialFolders();
		const initially = model.takeOpened();
		model.changeConfiguration();
		const afterConfigurationChange = model.takeOpened();
		sinon.restore();
		return [initially, afterConfigurationChange];
	}

	test('openEditors does not open the folders of a multi-root workspace', async () => {
		const all = ['/a', '/b', '/c'];
		assert.deepStrictEqual({
			multiRoot: await getOpenedFolders('openEditors', ['a', 'b', 'c']),
			singleFolder: await getOpenedFolders('openEditors', ['a']),
			enabled: await getOpenedFolders(true, ['a', 'b', 'c']),
			subFolders: await getOpenedFolders('subFolders', ['a', 'b', 'c'])
		}, { multiRoot: [[], []], singleFolder: [['/a'], ['/a']], enabled: [all, all], subFolders: [all, all] });
	});

	test('openEditors opens the folder that is left after the others were removed', async () => {
		const model = createModel('openEditors', ['a', 'b', 'c']);
		await model.openInitialFolders();
		await model.removeFolder('a');
		const twoLeft = model.takeOpened();
		await model.removeFolder('b');

		assert.deepStrictEqual({ twoLeft, oneLeft: model.takeOpened() }, { twoLeft: [], oneLeft: ['/c'] });
	});

	test('openEditors opens the repositories of visible editors when the configuration changes, for example when git is enabled again', async () => {
		const model = createModel('openEditors', ['a', 'b', 'c']);
		model.showEditor('/b/folder/file.txt');
		model.changeConfiguration();

		assert.deepStrictEqual(model.takeOpened(), ['/b/folder']);
	});
});

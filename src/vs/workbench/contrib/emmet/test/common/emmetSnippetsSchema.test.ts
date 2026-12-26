/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { stub } from 'sinon';
import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { Extensions as JSONExtensions, IJSONContributionRegistry } from '../../../../../platform/jsonschemas/common/jsonContributionRegistry.js';
import { IPathService } from '../../../../../platform/path/common/pathService.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IWorkspaceContextService, IWorkspaceFoldersChangeEvent, toWorkspaceFolder, Workspace } from '../../../../../platform/workspace/common/workspace.js';
import { EmmetSnippetsSchema } from '../../common/emmetSnippetsSchema.js';

suite('Emmet snippets schema', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const registry = Registry.as<IJSONContributionRegistry>(JSONExtensions.JSONContribution);
	const schemaId = 'vscode://schemas/emmet-snippets';
	const setting = 'emmet.extensionsPath';
	const home = URI.parse('vscode-remote://test/home/user');

	async function setupSchema(paths: unknown[]) {
		const config = new TestConfigurationService({ [setting]: paths });
		store.add(config.onDidChangeConfigurationEmitter);
		const changes = store.add(new Emitter<IWorkspaceFoldersChangeEvent>());
		const workspace = new Workspace('test', [toWorkspaceFolder(URI.file('/project'))], false, null, () => false);
		const context = upcastPartial<IWorkspaceContextService>({ getWorkspace: () => workspace, onDidChangeWorkspaceFolders: changes.event });
		const userHome = Promise.resolve(home);
		const pathService = upcastPartial<IPathService>({ userHome: stub().returns(userHome) });
		const contribution = store.add(new EmmetSnippetsSchema(config, context, pathService));
		await userHome;
		return { config, changes, workspace, contribution };
	}

	test('provides snippet and variable completions with string values', async () => {
		await setupSchema(['.emmet']);
		const schema = registry.getSchemaContributions().schemas[schemaId];
		assert.strictEqual(schema.allowComments, true);
		for (const name of ['html', 'css']) {
			const section = schema.properties?.[name];
			assert.deepStrictEqual(section?.required, ['snippets']);
			assert.deepStrictEqual(section?.properties?.snippets.additionalProperties, { type: 'string' });
		}
		assert.deepStrictEqual(schema.properties?.variables.additionalProperties, { type: 'string' });
	});

	test('only associates configured snippets files and removes stale associations', async () => {
		const { config } = await setupSchema([' ~/my snippets ', '/shared', null, './.emmet']);
		assert.deepStrictEqual(registry.getSchemaAssociations()[schemaId], [
			'vscode-remote://test/home/user/my snippets/snippets.json',
			'vscode-remote://test/shared/snippets.json',
			'file:///project/.emmet/snippets.json'
		]);

		await config.setUserConfiguration(setting, []);
		config.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === setting }));
		assert.strictEqual(registry.getSchemaAssociations()[schemaId], undefined);
		assert.strictEqual(registry.hasSchemaContent(schemaId), false);
	});

	test('treats folder names as literal paths in JSON schema globs', async () => {
		await setupSchema(['./[web]']);
		const [pattern] = registry.getSchemaAssociations()[schemaId];
		assert.strictEqual(pattern, 'file:///project/\\x5bweb\\x5d/snippets.json');
	});

	test('updates relative paths when workspace folders change', async () => {
		const { changes, workspace, contribution } = await setupSchema(['.emmet']);
		const added = toWorkspaceFolder(URI.parse('vscode-remote://test/other'));
		workspace.folders = [...workspace.folders, added];
		changes.fire({ added: [added], removed: [], changed: [] });
		assert.deepStrictEqual(registry.getSchemaAssociations()[schemaId], [
			'file:///project/.emmet/snippets.json',
			'vscode-remote://test/other/.emmet/snippets.json'
		]);

		contribution.dispose();
		assert.strictEqual(registry.getSchemaAssociations()[schemaId], undefined);
	});
});

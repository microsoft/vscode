/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import 'mocha';
import * as path from 'path';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { ElectronServiceConfigurationProvider } from '../../configuration/configuration.electron';

class TestElectronServiceConfigurationProvider extends ElectronServiceConfigurationProvider {
	public testReadLocalNodePathWorker(configuration: vscode.WorkspaceConfiguration): string | null {
		return this.readLocalNodePathWorker(configuration);
	}
}

suite('ElectronServiceConfigurationProvider Node Path Resolution', () => {
	let workspaceFoldersStub: sinon.SinonStub | undefined;

	const provider = new TestElectronServiceConfigurationProvider();

	teardown(() => {
		sinon.restore();
		workspaceFoldersStub = undefined;
	});

	function mockWorkspaceFolders(folders: { name: string; fsPath: string }[] | undefined) {
		const mapped = folders?.map((folder, index) => ({
			name: folder.name,
			uri: vscode.Uri.file(folder.fsPath),
			index,
		}));
		if (workspaceFoldersStub) {
			workspaceFoldersStub.value(mapped);
		} else {
			workspaceFoldersStub = sinon.stub(vscode.workspace, 'workspaceFolders').value(mapped);
		}
	}

	function mockConfiguration(inspectMap: Record<string, { workspaceValue?: string; globalValue?: string } | undefined>): vscode.WorkspaceConfiguration {
		return {
			get: <T>(_section: string, defaultValue?: T) => defaultValue as T,
			has: (section: string) => Object.prototype.hasOwnProperty.call(inspectMap, section),
			inspect: (section: string) => inspectMap[section] as vscode.WorkspaceConfiguration['inspect'] extends (s: string) => infer R ? R : undefined,
			update: () => Promise.resolve(),
		} as unknown as vscode.WorkspaceConfiguration;
	}

	test('resolves relative path without stripping first segment in single-root workspace named x', () => {
		const rootPath = path.resolve('/path/to/x');
		mockWorkspaceFolders([{ name: 'x', fsPath: rootPath }]);

		const config = mockConfiguration({
			'js/ts.tsserver.node.path': { workspaceValue: 'x/bin/node' }
		});

		assert.strictEqual(
			provider.testReadLocalNodePathWorker(config),
			path.join(rootPath, 'x', 'bin', 'node')
		);
	});

	test('resolves standard relative path in single-root workspace', () => {
		const rootPath = path.resolve('/path/to/x');
		mockWorkspaceFolders([{ name: 'x', fsPath: rootPath }]);

		const config = mockConfiguration({
			'typescript.tsserver.nodePath': { workspaceValue: 'bin/node' }
		});

		assert.strictEqual(
			provider.testReadLocalNodePathWorker(config),
			path.join(rootPath, 'bin', 'node')
		);
	});

	test('resolves ./ prefixed relative path in single-root workspace', () => {
		const rootPath = path.resolve('/path/to/x');
		mockWorkspaceFolders([{ name: 'x', fsPath: rootPath }]);

		const config = mockConfiguration({
			'js/ts.tsserver.node.path': { workspaceValue: './bin/node' }
		});

		assert.strictEqual(
			provider.testReadLocalNodePathWorker(config),
			path.join(rootPath, 'bin', 'node')
		);
	});

	test('resolves folder-prefixed path in multi-root workspace', () => {
		const clientPath = path.resolve('/path/to/client');
		const serverPath = path.resolve('/path/to/server');
		mockWorkspaceFolders([
			{ name: 'client', fsPath: clientPath },
			{ name: 'server', fsPath: serverPath }
		]);

		const config = mockConfiguration({
			'typescript.tsserver.nodePath': { workspaceValue: 'client/bin/node' }
		});

		assert.strictEqual(
			provider.testReadLocalNodePathWorker(config),
			path.join(clientPath, 'bin', 'node')
		);
	});

	test('returns null for non-matching relative path in multi-root workspace', () => {
		const clientPath = path.resolve('/path/to/client');
		const serverPath = path.resolve('/path/to/server');
		mockWorkspaceFolders([
			{ name: 'client', fsPath: clientPath },
			{ name: 'server', fsPath: serverPath }
		]);

		const config = mockConfiguration({
			'typescript.tsserver.nodePath': { workspaceValue: 'unknown/bin/node' }
		});

		assert.strictEqual(
			provider.testReadLocalNodePathWorker(config),
			null
		);
	});

	test('returns null when no workspace folders are open', () => {
		mockWorkspaceFolders([]);

		const config = mockConfiguration({
			'typescript.tsserver.nodePath': { workspaceValue: 'bin/node' }
		});

		assert.strictEqual(
			provider.testReadLocalNodePathWorker(config),
			null
		);
	});
});

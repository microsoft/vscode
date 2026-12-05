/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import 'mocha';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { TypeScriptServiceConfiguration } from '../../configuration/configuration';
import { NodeVersionManager } from '../../tsServer/nodeManager';

suite('NodeVersionManager', () => {
	teardown(() => {
		sinon.restore();
	});

	class MockMemento implements vscode.Memento {
		private readonly _map = new Map<string, any>();

		keys(): readonly string[] {
			return Array.from(this._map.keys());
		}

		get<T>(key: string, defaultValue?: T): T {
			return this._map.has(key) ? this._map.get(key) : defaultValue!;
		}

		async update(key: string, value: any): Promise<void> {
			if (value === undefined) {
				this._map.delete(key);
			} else {
				this._map.set(key, value);
			}
		}

		public set(key: string, value: any): void {
			this._map.set(key, value);
		}
	}

	function createConfig(localNodePath: string | null = null, globalNodePath: string | null = null): TypeScriptServiceConfiguration {
		return {
			localNodePath,
			globalNodePath,
		} as TypeScriptServiceConfiguration;
	}

	test('promptUserForNodeVersion allows activating workspace node path when trusted', async () => {
		sinon.stub(vscode.workspace, 'isTrusted').value(true);

		const showQuickPickStub = sinon.stub(vscode.window, 'showQuickPick');
		const memento = new MockMemento();
		const config = createConfig('/custom/workspace/node');

		// User previously dismissed/unanswered prompt
		const manager = new NodeVersionManager(config, memento);
		let didPick = false;
		manager.onDidPickNewVersion(() => {
			didPick = true;
		});

		assert.strictEqual(manager.currentVersion, undefined);

		// Mock quick pick selecting "Use Workspace Node"
		showQuickPickStub.callsFake(async (items: any) => {
			const workspaceItem = (await items).find((item: any) => item.label.includes('Use Workspace Node'));
			assert.ok(workspaceItem, 'Should find Use Workspace Node item');
			return workspaceItem;
		});

		await manager.promptUserForNodeVersion();

		assert.strictEqual(manager.currentVersion, '/custom/workspace/node');
		assert.strictEqual(memento.get('typescript.useWorkspaceNode'), true);
		assert.strictEqual(memento.get('typescript.lastKnownWorkspaceNode'), '/custom/workspace/node');
		assert.strictEqual(didPick, true);

		manager.dispose();
	});

	test('promptUserForNodeVersion refuses activating workspace node path when workspace is not trusted', async () => {
		sinon.stub(vscode.workspace, 'isTrusted').value(false);

		const showWarningStub = sinon.stub(vscode.window, 'showWarningMessage').resolves(undefined);
		const showQuickPickStub = sinon.stub(vscode.window, 'showQuickPick');
		const memento = new MockMemento();
		const config = createConfig('/custom/workspace/node');

		const manager = new NodeVersionManager(config, memento);
		let didPick = false;
		manager.onDidPickNewVersion(() => {
			didPick = true;
		});

		showQuickPickStub.callsFake(async (items: any) => {
			const workspaceItem = (await items).find((item: any) => item.label.includes('Use Workspace Node'));
			return workspaceItem;
		});

		await manager.promptUserForNodeVersion();

		assert.strictEqual(manager.currentVersion, undefined);
		assert.strictEqual(showWarningStub.calledOnce, true);
		assert.strictEqual(didPick, false);

		manager.dispose();
	});

	test('promptUserForNodeVersion allows switching back to built-in node', async () => {
		sinon.stub(vscode.workspace, 'isTrusted').value(true);

		const showQuickPickStub = sinon.stub(vscode.window, 'showQuickPick');
		const memento = new MockMemento();
		memento.set('typescript.useWorkspaceNode', true);
		memento.set('typescript.lastKnownWorkspaceNode', '/custom/workspace/node');

		const config = createConfig('/custom/workspace/node');
		const manager = new NodeVersionManager(config, memento);

		assert.strictEqual(manager.currentVersion, '/custom/workspace/node');

		showQuickPickStub.callsFake(async (items: any) => {
			const builtInItem = (await items).find((item: any) => item.label.includes('Use Built-in Node'));
			assert.ok(builtInItem, 'Should find Use Built-in Node item');
			return builtInItem;
		});

		await manager.promptUserForNodeVersion();

		assert.strictEqual(manager.currentVersion, undefined);
		assert.strictEqual(memento.get('typescript.useWorkspaceNode'), false);

		manager.dispose();
	});
});

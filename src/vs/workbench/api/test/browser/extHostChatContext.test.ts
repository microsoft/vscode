/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type * as vscode from 'vscode';
import { timeout } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IChatContextPickService } from '../../../contrib/chat/browser/attachments/chatContextPickService.js';
import { ChatContextService } from '../../../contrib/chat/browser/contextContrib/chatContextService.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { MainThreadChatContext } from '../../browser/mainThreadChatContext.js';
import { IChatContextItemDto, MainThreadChatContextShape } from '../../common/extHost.protocol.js';
import { ExtHostChatContext } from '../../common/extHostChatContext.js';
import { IExtHostCommands } from '../../common/extHostCommands.js';
import { IExtHostEditorTabs } from '../../common/extHostEditorTabs.js';
import { TextTabInput } from '../../common/extHostTypes.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';

suite('ExtHostChatContext', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const uri = URI.file('/file.txt');

	let extHost: ExtHostChatContext;
	let service: ChatContextService;
	let workspaceUpdates: IChatContextItemDto[][];
	let executedCommands: string[];

	setup(() => {
		workspaceUpdates = [];
		executedCommands = [];
		const tab = new class extends mock<vscode.Tab>() { override readonly input = new TextTabInput(uri); };
		const group = new class extends mock<vscode.TabGroup>() { override readonly tabs = [tab]; };
		const editorTabs = new class extends mock<IExtHostEditorTabs>() {
			override readonly tabGroups = new class extends mock<vscode.TabGroups>() { override readonly all = [group]; };
		};
		const commands = new class extends mock<IExtHostCommands>() {
			override async executeCommand<T>(id: string): Promise<T> {
				executedCommands.push(id);
				return undefined as T;
			}
		};
		let mainThread: MainThreadChatContext | undefined = undefined;
		const mainThreadProxy: Partial<MainThreadChatContextShape> = {
			$registerChatResourceContextProvider: (...args) => mainThread!.$registerChatResourceContextProvider(...args),
			$registerChatWorkspaceContextProvider: (...args) => mainThread!.$registerChatWorkspaceContextProvider(...args),
			$unregisterChatContextProvider: (...args) => mainThread!.$unregisterChatContextProvider(...args),
			$updateWorkspaceContextItems: (_handle, items) => { workspaceUpdates.push(items); },
		};
		extHost = store.add(new ExtHostChatContext(SingleProxyRPCProtocol(mainThreadProxy), commands, editorTabs));
		service = store.add(new ChatContextService(new class extends mock<IChatContextPickService>() { }, new class extends mock<IExtensionService>() { }));
		mainThread = store.add(new MainThreadChatContext(SingleProxyRPCProtocol(extHost), service));
	});

	async function isKept(itemHandle: number): Promise<boolean> {
		try {
			await extHost.$executeChatContextItemCommand(itemHandle);
			return true;
		} catch (error) {
			return (error as Error).message !== 'Chat context item not found';
		}
	}

	function registerTabProvider(command?: vscode.Command) {
		store.add(extHost.registerChatTabContextProvider({ uri: '*' }, 'tab', {
			provideChatTabContext: () => ({ label: 'tab', command }),
			resolveChatTabContext: item => ({ ...item, value: 'resolved' }),
		}));
	}

	test('releases a tab item when it is replaced by a newer one', async () => {
		registerTabProvider();

		const first = await service.contextForResource(uri);
		const second = await service.contextForResource(uri);

		assert.deepStrictEqual([await isKept(first!.handle), await isKept(second!.handle)], [false, true]);
		assert.strictEqual((await service.resolveChatContext(second!)).value, 'resolved');
	});

	test('keeps a replaced tab item with a command', async () => {
		registerTabProvider({ command: 'open', title: 'Open' });

		const first = await service.contextForResource(uri);
		await service.contextForResource(uri);
		await service.executeChatContextItemCommand(first!.handle);

		assert.deepStrictEqual(executedCommands, ['open']);
	});

	test('releases the workspace items when the workspace context changes', async () => {
		const onDidUpdate = store.add(new Emitter<void>());
		const provided = () => timeout(0);
		store.add(extHost.registerChatWorkspaceContextProvider('workspace', {
			onDidChangeWorkspaceChatContext: onDidUpdate.event,
			provideWorkspaceChatContext: () => [{ label: 'workspace', value: 'value' }],
		}));
		await provided();
		onDidUpdate.fire();
		await provided();

		assert.strictEqual(workspaceUpdates.length, 2);
		assert.deepStrictEqual([await isKept(workspaceUpdates[0][0].handle), await isKept(workspaceUpdates[1][0].handle)], [false, true]);
	});
});

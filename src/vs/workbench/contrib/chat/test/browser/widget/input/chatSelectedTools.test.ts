/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../../../platform/contextkey/browser/contextKeyService.js';
import { workbenchInstantiationService } from '../../../../../../test/browser/workbenchTestServices.js';
import { LanguageModelToolsService } from '../../../../browser/tools/languageModelToolsService.js';
import { IChatService } from '../../../../common/chatService/chatService.js';
import { ILanguageModelToolsService, IToolData, ToolAndToolSetEnablementMap, ToolDataSource } from '../../../../common/tools/languageModelToolsService.js';
import { MockChatService } from '../../../common/chatService/mockChatService.js';
import { ChatSelectedTools, ToolsScope } from '../../../../browser/widget/input/chatSelectedTools.js';
import { constObservable, observableValue } from '../../../../../../../base/common/observable.js';
import { Iterable } from '../../../../../../../base/common/iterator.js';
import { DisposableStore } from '../../../../../../../base/common/lifecycle.js';
import { runWithFakedTimers } from '../../../../../../../base/test/common/timeTravelScheduler.js';
import { timeout } from '../../../../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { ChatMode, CustomChatMode, IChatMode } from '../../../../common/chatModes.js';
import { IAgentSource, PromptsStorage } from '../../../../common/promptSyntax/service/promptsService.js';
import { Target } from '../../../../common/promptSyntax/promptTypes.js';
import { ExtensionIdentifier } from '../../../../../../../platform/extensions/common/extensions.js';

suite('ChatSelectedTools', () => {

	let store: DisposableStore;

	let toolsService: ILanguageModelToolsService;
	let selectedTools: ChatSelectedTools;
	const mode = observableValue<IChatMode>('mode', ChatMode.Agent);

	setup(() => {

		store = new DisposableStore();

		const instaService = workbenchInstantiationService({
			contextKeyService: () => store.add(new ContextKeyService(new TestConfigurationService)),
		}, store);
		instaService.stub(IChatService, new MockChatService());
		instaService.stub(ILanguageModelToolsService, instaService.createInstance(LanguageModelToolsService));

		store.add(instaService);
		toolsService = instaService.get(ILanguageModelToolsService);
		mode.set(ChatMode.Agent, undefined);
		selectedTools = store.add(instaService.createInstance(ChatSelectedTools, mode, constObservable(undefined)));
	});

	teardown(function () {
		store.dispose();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	const mcpSource: ToolDataSource = { type: 'mcp', label: 'MCP', collectionId: '', definitionId: '', instructions: '', serverLabel: '' };

	function createCustomMode(tools?: readonly string[], source: IAgentSource = { storage: PromptsStorage.local }): CustomChatMode {
		return new CustomChatMode({
			id: 'custom',
			uri: URI.file('/custom.agent.md'),
			name: 'Custom',
			tools,
			agentInstructions: { content: '', toolReferences: [] },
			source,
			target: Target.Undefined,
			visibility: { userInvocable: true, agentInvocable: true },
			enabled: true,
		});
	}

	for (const tools of [undefined, ['*'], [], ['t1']]) {
		test(`Custom agent tool selection: ${JSON.stringify(tools) ?? 'omitted'}`, () => runWithFakedTimers({}, async () => {
			const toolData: IToolData = {
				id: 'testTool',
				modelDescription: 'Test Tool',
				displayName: 'Test Tool',
				canBeReferencedInPrompt: true,
				toolReferenceName: 't1',
				source: ToolDataSource.Internal,
			};
			store.add(toolsService.registerToolData(toolData));
			const secondTool: IToolData = { ...toolData, id: 'secondTool', toolReferenceName: 't2' };
			store.add(toolsService.registerToolData(secondTool));
			await timeout(1000);
			const disabled = ToolAndToolSetEnablementMap.fromEntries([[toolData, false], [secondTool, false]]);
			selectedTools.set(disabled, false);
			mode.set(createCustomMode(tools), undefined);
			const agentTools = selectedTools.userSelectedTools.get();
			const agentScope = selectedTools.entriesScope;
			selectedTools.set(disabled, true);
			const sessionTools = selectedTools.userSelectedTools.get();
			selectedTools.resetSessionEnablementState();
			const resetTools = selectedTools.userSelectedTools.get();
			mode.set(ChatMode.Agent, undefined);

			assert.deepStrictEqual(
				{ agentTools, agentScope, sessionTools, resetTools, globalTools: selectedTools.userSelectedTools.get() },
				{
					agentTools: { testTool: tools?.length !== 0, secondTool: tools === undefined || tools.includes('*') },
					agentScope: ToolsScope.Agent,
					sessionTools: { testTool: false, secondTool: false },
					resetTools: { testTool: tools?.length !== 0, secondTool: tools === undefined || tools.includes('*') },
					globalTools: { testTool: false, secondTool: false },
				},
			);
		}));
	}

	test('Read-only custom agents with omitted tools store picker changes in the session', () => {
		mode.set(createCustomMode(undefined, { storage: PromptsStorage.extension, extensionId: new ExtensionIdentifier('test.extension') }), undefined);
		const agentScope = selectedTools.entriesScope;
		selectedTools.set(ToolAndToolSetEnablementMap.fromEntries([]), false);
		assert.deepStrictEqual({ agentScope, updatedScope: selectedTools.entriesScope }, {
			agentScope: ToolsScope.Agent_ReadOnly,
			updatedScope: ToolsScope.Session,
		});
	});

	test('Can\'t enable/disable MCP tools directly #18161', () => {

		return runWithFakedTimers({}, async () => {

			const toolData1: IToolData = {
				id: 'testTool1',
				modelDescription: 'Test Tool 1',
				displayName: 'Test Tool 1',
				canBeReferencedInPrompt: true,
				toolReferenceName: 't1',
				source: mcpSource,
			};

			const toolData2: IToolData = {
				id: 'testTool2',
				modelDescription: 'Test Tool 2',
				displayName: 'Test Tool 2',
				source: mcpSource,
				canBeReferencedInPrompt: true,
				toolReferenceName: 't2',
			};

			const toolData3: IToolData = {
				id: 'testTool3',
				modelDescription: 'Test Tool 3',
				displayName: 'Test Tool 3',
				source: mcpSource,
				canBeReferencedInPrompt: true,
				toolReferenceName: 't3',
			};

			const toolset = toolsService.createToolSet(
				mcpSource,
				'mcp', 'mcp'
			);

			store.add(toolsService.registerToolData(toolData1));
			store.add(toolsService.registerToolData(toolData2));
			store.add(toolsService.registerToolData(toolData3));

			store.add(toolset);
			store.add(toolset.addTool(toolData1));
			store.add(toolset.addTool(toolData2));
			store.add(toolset.addTool(toolData3));

			assert.strictEqual(Iterable.length(toolsService.getTools(undefined)), 3);

			const size = Iterable.length(toolset.getTools());
			assert.strictEqual(size, 3);

			await timeout(1000); // UGLY the tools service updates its state sync but emits the event async (750ms) delay. This affects the observable that depends on the event

			assert.strictEqual(selectedTools.entriesMap.get().size, 8); // 1 toolset (+4 vscode, execute, read, agent toolsets), 3 tools

			const toSet = ToolAndToolSetEnablementMap.fromEntries([[toolData1, true], [toolData2, false], [toolData3, false], [toolset, false]]);
			selectedTools.set(toSet, false);

			const userSelectedTools = selectedTools.userSelectedTools.get();
			assert.strictEqual(Object.keys(userSelectedTools).length, 3); // 3 tools

			assert.strictEqual(userSelectedTools[toolData1.id], true);
			assert.strictEqual(userSelectedTools[toolData2.id], false);
			assert.strictEqual(userSelectedTools[toolData3.id], false);
		});
	});

	test('Can still enable/disable user toolsets #251640', () => {
		return runWithFakedTimers({}, async () => {
			const toolData1: IToolData = {
				id: 'testTool1',
				modelDescription: 'Test Tool 1',
				displayName: 'Test Tool 1',
				canBeReferencedInPrompt: true,
				toolReferenceName: 't1',
				source: ToolDataSource.Internal,
			};

			const toolData2: IToolData = {
				id: 'testTool2',
				modelDescription: 'Test Tool 2',
				displayName: 'Test Tool 2',
				source: mcpSource,
				canBeReferencedInPrompt: true,
				toolReferenceName: 't2',
			};

			const toolData3: IToolData = {
				id: 'testTool3',
				modelDescription: 'Test Tool 3',
				displayName: 'Test Tool 3',
				source: ToolDataSource.Internal,
				canBeReferencedInPrompt: true,
				toolReferenceName: 't3',
			};

			const toolset = toolsService.createToolSet(
				{ type: 'user', label: 'User Toolset', file: URI.file('/userToolset.json') },
				'userToolset', 'userToolset'
			);

			store.add(toolsService.registerToolData(toolData1));
			store.add(toolsService.registerToolData(toolData2));
			store.add(toolsService.registerToolData(toolData3));

			store.add(toolset);
			store.add(toolset.addTool(toolData1));
			store.add(toolset.addTool(toolData2));
			store.add(toolset.addTool(toolData3));

			assert.strictEqual(Iterable.length(toolsService.getTools(undefined)), 3);

			const size = Iterable.length(toolset.getTools());
			assert.strictEqual(size, 3);

			await timeout(1000); // UGLY the tools service updates its state sync but emits the event async (750ms) delay. This affects the observable that depends on the event

			assert.strictEqual(selectedTools.entriesMap.get().size, 8); // 1 toolset (+4 vscode, execute, read, agent toolsets), 3 tools

			// Toolset is checked, tools 2 and 3 are unchecked
			const toSet = ToolAndToolSetEnablementMap.fromEntries([[toolData1, true], [toolData2, false], [toolData3, false], [toolset, true]]);
			selectedTools.set(toSet, false);

			const userSelectedTools = selectedTools.userSelectedTools.get();
			assert.strictEqual(Object.keys(userSelectedTools).length, 3); // 3 tools

			// User toolset is enabled - all tools are enabled
			assert.strictEqual(userSelectedTools[toolData1.id], true);
			assert.strictEqual(userSelectedTools[toolData2.id], true);
			assert.strictEqual(userSelectedTools[toolData3.id], true);
		});
	});

	test('Can disable a tool from a hidden tool set #324006', () => {
		return runWithFakedTimers({}, async () => {
			const toolData1: IToolData = {
				id: 'testTool1',
				modelDescription: 'Test Tool 1',
				displayName: 'Test Tool 1',
				canBeReferencedInPrompt: true,
				toolReferenceName: 't1',
				source: ToolDataSource.Internal,
			};

			const toolData2: IToolData = {
				id: 'testTool2',
				modelDescription: 'Test Tool 2',
				displayName: 'Test Tool 2',
				source: ToolDataSource.Internal,
				canBeReferencedInPrompt: true,
				toolReferenceName: 't2',
			};

			// A tool set that is hidden from the tools picker (e.g. a built-in client tool set).
			// The user can not toggle it, so it always resolves to enabled and must not force its
			// member tools back on when they are individually disabled.
			const toolset = toolsService.createToolSet(
				ToolDataSource.Internal,
				'hiddenToolSet', 'hiddenToolSet',
				{ hiddenInToolsPicker: true }
			);

			store.add(toolsService.registerToolData(toolData1));
			store.add(toolsService.registerToolData(toolData2));

			store.add(toolset);
			store.add(toolset.addTool(toolData1));
			store.add(toolset.addTool(toolData2));

			await timeout(1000); // UGLY the tools service updates its state sync but emits the event async (750ms) delay. This affects the observable that depends on the event

			// Disable tool 2 individually. The hidden tool set has no stored state (the picker
			// never surfaces it), so it defaults to enabled.
			const toSet = ToolAndToolSetEnablementMap.fromEntries([[toolData1, true], [toolData2, false]]);
			selectedTools.set(toSet, false);

			const userSelectedTools = selectedTools.userSelectedTools.get();

			// The individually disabled tool stays disabled even though its owning tool set resolves to enabled.
			assert.strictEqual(userSelectedTools[toolData1.id], true);
			assert.strictEqual(userSelectedTools[toolData2.id], false);
		});
	});
});

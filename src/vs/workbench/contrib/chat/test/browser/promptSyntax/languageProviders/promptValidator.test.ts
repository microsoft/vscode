/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';

import { ResourceSet } from '../../../../../../../base/common/map.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { ContextKeyService } from '../../../../../../../platform/contextkey/browser/contextKeyService.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ExtensionIdentifier } from '../../../../../../../platform/extensions/common/extensions.js';
import { IFileService } from '../../../../../../../platform/files/common/files.js';
import { TestInstantiationService } from '../../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILabelService } from '../../../../../../../platform/label/common/label.js';
import { IMarkerData, MarkerSeverity, MarkerTag } from '../../../../../../../platform/markers/common/markers.js';
import { TestPathService, workbenchInstantiationService } from '../../../../../../test/browser/workbenchTestServices.js';
import { LanguageModelToolsService } from '../../../../browser/tools/languageModelToolsService.js';
import { ChatMode, CustomChatMode, IChatModeService } from '../../../../common/chatModes.js';
import { ChatAgentLocation, ChatConfiguration } from '../../../../common/constants.js';
import { ILanguageModelToolsService, IToolData, ToolDataSource } from '../../../../common/tools/languageModelToolsService.js';
import { ILanguageModelChatMetadata, ILanguageModelsService } from '../../../../common/languageModels.js';
import { getPromptFileExtension } from '../../../../common/promptSyntax/config/promptFileLocations.js';
import { PromptValidator } from '../../../../common/promptSyntax/languageProviders/promptValidator.js';
import { PromptsType, Target } from '../../../../common/promptSyntax/promptTypes.js';
import { PromptFileParser } from '../../../../common/promptSyntax/promptFileParser.js';
import { ICustomAgent, IPromptsService, PromptsStorage } from '../../../../common/promptSyntax/service/promptsService.js';
import { MockChatModeService } from '../../../common/mockChatModeService.js';
import { MockPromptsService } from '../../../common/promptSyntax/service/mockPromptsService.js';
import { createVSCodeHarnessDescriptor, ICustomizationHarnessService, type IAgentFileToolInventoryEntry, type ICustomizationItem } from '../../../../common/customizationHarnessService.js';
import { constObservable, ISettableObservable, observableValue } from '../../../../../../../base/common/observable.js';
import type { AgentModelCatalogStatus } from '../../../../../../../platform/agentHost/common/agentModelCatalogStatus.js';
import { Event } from '../../../../../../../base/common/event.js';
import { AICustomizationSources } from '../../../../common/aiCustomizationWorkspaceService.js';

suite('PromptValidator', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	let instaService: TestInstantiationService;
	let testConfigService: TestConfigurationService;
	let activeTarget: Target;
	let modelCatalogueStatus: ISettableObservable<AgentModelCatalogStatus | undefined>;
	let copilotToolInventory: readonly IAgentFileToolInventoryEntry[] | Error | undefined;
	let otherCopilotToolInventory: readonly IAgentFileToolInventoryEntry[] | Error | undefined;
	let copilotSkillInventory: ICustomizationItem[] | Error | undefined;
	let otherCopilotSkillInventory: ICustomizationItem[] | Error | undefined;

	const existingRef1 = URI.parse('myFs://test/reference1.md');
	const existingRef2 = URI.parse('myFs://test/reference2.md');
	const existingHomeRef = URI.parse('myFs://test/home/work/vscode/');

	setup(async () => {
		activeTarget = Target.Undefined;
		modelCatalogueStatus = observableValue('modelCatalogueStatus', 'pending');
		copilotToolInventory = undefined;
		otherCopilotToolInventory = undefined;
		copilotSkillInventory = undefined;
		otherCopilotSkillInventory = undefined;

		testConfigService = new TestConfigurationService();
		testConfigService.setUserConfiguration(ChatConfiguration.ExtensionToolsEnabled, true);
		instaService = workbenchInstantiationService({
			contextKeyService: () => disposables.add(new ContextKeyService(testConfigService)),
			configurationService: () => testConfigService,
			pathService: () => new TestPathService(URI.parse('myFs://test/home')),
		}, disposables);
		instaService.stub(ILabelService, { getUriLabel: (resource) => resource.path });

		const toolService = disposables.add(instaService.createInstance(LanguageModelToolsService));

		const testTool1 = { id: 'testTool1', displayName: 'tool1', canBeReferencedInPrompt: true, modelDescription: 'Test Tool 1', source: ToolDataSource.External, inputSchema: {} } satisfies IToolData;
		disposables.add(toolService.registerToolData(testTool1));
		const testTool2 = { id: 'testTool2', displayName: 'tool2', canBeReferencedInPrompt: true, toolReferenceName: 'tool2', modelDescription: 'Test Tool 2', source: ToolDataSource.External, inputSchema: {} } satisfies IToolData;
		disposables.add(toolService.registerToolData(testTool2));
		const shellTool = { id: 'shell', displayName: 'shell', canBeReferencedInPrompt: true, toolReferenceName: 'shell', modelDescription: 'Runs commands in the terminal', source: ToolDataSource.External, inputSchema: {} } satisfies IToolData;
		disposables.add(toolService.registerToolData(shellTool));

		const myExtSource = { type: 'extension', label: 'My Extension', extensionId: new ExtensionIdentifier('My.extension') } satisfies ToolDataSource;
		const testTool3 = { id: 'testTool3', displayName: 'tool3', canBeReferencedInPrompt: true, toolReferenceName: 'tool3', modelDescription: 'Test Tool 3', source: myExtSource, inputSchema: {} } satisfies IToolData;
		disposables.add(toolService.registerToolData(testTool3));

		const prExtSource = { type: 'extension', label: 'GitHub Pull Request Extension', extensionId: new ExtensionIdentifier('github.vscode-pull-request-github') } satisfies ToolDataSource;
		const prExtTool1 = { id: 'suggestFix', canBeReferencedInPrompt: true, toolReferenceName: 'suggest-fix', modelDescription: 'tool4', displayName: 'Test Tool 4', source: prExtSource, inputSchema: {} } satisfies IToolData;
		disposables.add(toolService.registerToolData(prExtTool1));

		const toolWithLegacy = { id: 'newTool', toolReferenceName: 'newToolRef', displayName: 'New Tool', canBeReferencedInPrompt: true, modelDescription: 'New Tool', source: ToolDataSource.External, inputSchema: {}, legacyToolReferenceFullNames: ['oldToolName', 'deprecatedToolName'] } satisfies IToolData;
		disposables.add(toolService.registerToolData(toolWithLegacy));

		const toolSetWithLegacy = disposables.add(toolService.createToolSet(
			ToolDataSource.External,
			'newToolSet',
			'newToolSetRef',
			{ description: 'New Tool Set', legacyFullNames: ['oldToolSet', 'deprecatedToolSet'] }
		));
		const toolInSet = { id: 'toolInSet', toolReferenceName: 'toolInSetRef', displayName: 'Tool In Set', canBeReferencedInPrompt: false, modelDescription: 'Tool In Set', source: ToolDataSource.External, inputSchema: {} } satisfies IToolData;
		disposables.add(toolService.registerToolData(toolInSet));
		disposables.add(toolSetWithLegacy.addTool(toolInSet));

		const anotherToolWithLegacy = { id: 'anotherTool', toolReferenceName: 'anotherToolRef', displayName: 'Another Tool', canBeReferencedInPrompt: true, modelDescription: 'Another Tool', source: ToolDataSource.External, inputSchema: {}, legacyToolReferenceFullNames: ['legacyTool'] } satisfies IToolData;
		disposables.add(toolService.registerToolData(anotherToolWithLegacy));

		const anotherToolSetWithLegacy = disposables.add(toolService.createToolSet(
			ToolDataSource.External,
			'anotherToolSet',
			'anotherToolSetRef',
			{ description: 'Another Tool Set', legacyFullNames: ['legacyToolSet'] }
		));
		const anotherToolInSet = { id: 'anotherToolInSet', toolReferenceName: 'anotherToolInSetRef', displayName: 'Another Tool In Set', canBeReferencedInPrompt: false, modelDescription: 'Another Tool In Set', source: ToolDataSource.External, inputSchema: {} } satisfies IToolData;
		disposables.add(toolService.registerToolData(anotherToolInSet));
		disposables.add(anotherToolSetWithLegacy.addTool(anotherToolInSet));

		const conflictToolSet1 = disposables.add(toolService.createToolSet(
			ToolDataSource.External,
			'conflictSet1',
			'conflictSet1Ref',
			{ legacyFullNames: ['sharedLegacyName'] }
		));
		const conflictTool1 = { id: 'conflictTool1', toolReferenceName: 'conflictTool1Ref', displayName: 'Conflict Tool 1', canBeReferencedInPrompt: false, modelDescription: 'Conflict Tool 1', source: ToolDataSource.External, inputSchema: {} } satisfies IToolData;
		disposables.add(toolService.registerToolData(conflictTool1));
		disposables.add(conflictToolSet1.addTool(conflictTool1));

		const conflictToolSet2 = disposables.add(toolService.createToolSet(
			ToolDataSource.External,
			'conflictSet2',
			'conflictSet2Ref',
			{ legacyFullNames: ['sharedLegacyName'] }
		));
		const conflictTool2 = { id: 'conflictTool2', toolReferenceName: 'conflictTool2Ref', displayName: 'Conflict Tool 2', canBeReferencedInPrompt: false, modelDescription: 'Conflict Tool 2', source: ToolDataSource.External, inputSchema: {} } satisfies IToolData;
		disposables.add(toolService.registerToolData(conflictTool2));
		disposables.add(conflictToolSet2.addTool(conflictTool2));

		// Tool in the vscode toolset with a legacy name — for testing namespaced deprecated name resolution
		const toolInVscodeSet = { id: 'browserTool', toolReferenceName: 'openIntegratedBrowser', legacyToolReferenceFullNames: ['openSimpleBrowser'], displayName: 'Open Integrated Browser', canBeReferencedInPrompt: true, modelDescription: 'Open browser', source: ToolDataSource.Internal, inputSchema: {} } satisfies IToolData;
		disposables.add(toolService.registerToolData(toolInVscodeSet));
		disposables.add(toolService.vscodeToolSet.addTool(toolInVscodeSet));

		instaService.set(ILanguageModelToolsService, toolService);

		const testModels: ILanguageModelChatMetadata[] = [
			{ id: 'mae-4', name: 'MAE 4', vendor: 'olama', version: '1.0', family: 'mae', extension: new ExtensionIdentifier('a.b'), isUserSelectable: true, maxInputTokens: 8192, maxOutputTokens: 1024, capabilities: { agentMode: true, toolCalling: true }, isDefaultForLocation: { [ChatAgentLocation.Chat]: true } } satisfies ILanguageModelChatMetadata,
			{ id: 'mae-4.1', name: 'MAE 4.1', vendor: 'copilot', version: '1.0', family: 'mae', extension: new ExtensionIdentifier('a.b'), isUserSelectable: true, maxInputTokens: 8192, maxOutputTokens: 1024, capabilities: { agentMode: true, toolCalling: true }, isDefaultForLocation: { [ChatAgentLocation.Chat]: true } } satisfies ILanguageModelChatMetadata,
			{ id: 'mae-3.5-turbo', name: 'MAE 3.5 Turbo', vendor: 'copilot', version: '1.0', family: 'mae', extension: new ExtensionIdentifier('a.b'), isUserSelectable: true, maxInputTokens: 8192, maxOutputTokens: 1024, isDefaultForLocation: { [ChatAgentLocation.Chat]: true } } satisfies ILanguageModelChatMetadata,
			{ id: 'copilot-model', name: 'Copilot Model', vendor: 'copilot-test', version: '1.0', family: 'copilot', extension: new ExtensionIdentifier('a.b'), isUserSelectable: true, maxInputTokens: 8192, maxOutputTokens: 1024, capabilities: { agentMode: true, toolCalling: true }, isDefaultForLocation: {}, targetChatSessionType: 'copilot-test', configurationSchema: { type: 'object', properties: { reasoningEffort: { type: 'string', enum: ['low', 'high'] } } } } satisfies ILanguageModelChatMetadata,
			{ id: 'gemini/Google/models/gemini-flash', name: 'Private Model', vendor: 'copilot-test', version: '1.0', family: 'private', extension: new ExtensionIdentifier('a.b'), isUserSelectable: true, byokModelIdentifier: 'gemini/Google/models/gemini-flash', maxInputTokens: 8192, maxOutputTokens: 1024, capabilities: { agentMode: true, toolCalling: true }, isDefaultForLocation: {}, targetChatSessionType: 'copilot-test' } satisfies ILanguageModelChatMetadata,
		];

		instaService.stub(ILanguageModelsService, {
			getLanguageModelIds() { return testModels.map(m => m.id); },
			lookupLanguageModel(id: string) { return testModels.find(model => model.id === id); },
			lookupLanguageModelByQualifiedName(qualifiedName: string) {
				for (const metadata of testModels) {
					if (ILanguageModelChatMetadata.matchesQualifiedName(qualifiedName, metadata)) {
						return { metadata, identifier: metadata.id };
					}
				}
				return undefined;
			},
			hasResolvedVendor: () => true,
		});

		const customChatMode = new CustomChatMode({
			id: 'beast-mode',
			uri: URI.parse('myFs://test/test/chatmode.md'),
			name: 'BeastMode',
			agentInstructions: { content: 'Beast mode instructions', toolReferences: [] },
			source: { storage: PromptsStorage.local },
			target: Target.Undefined,
			visibility: { userInvocable: true, agentInvocable: true },
			enabled: true
		});
		instaService.stub(IChatModeService, new MockChatModeService({ builtin: [ChatMode.Agent, ChatMode.Ask, ChatMode.Edit], custom: [customChatMode] }));


		const existingFiles = new ResourceSet([existingRef1, existingRef2, existingHomeRef]);
		instaService.stub(IFileService, {
			exists(uri: URI) {
				return Promise.resolve(existingFiles.has(uri));
			}
		});
		const promptsService = new MockPromptsService();
		const customMode: ICustomAgent = {
			id: 'custom-mode',
			uri: URI.parse('file:///test/custom-mode.md'),
			name: 'Plan',
			description: 'A test custom mode',
			tools: ['tool1', 'tool2'],
			agentInstructions: { content: 'Custom mode body', toolReferences: [] },
			source: { storage: PromptsStorage.local },
			target: Target.Undefined,
			visibility: { userInvocable: true, agentInvocable: true },
			enabled: true
		};
		promptsService.setCustomModes([customMode]);
		instaService.stub(IPromptsService, promptsService);
		const localDescriptor = createVSCodeHarnessDescriptor();
		const copilotDescriptor = {
			...localDescriptor,
			id: 'copilot-test',
			customAgentTarget: Target.GitHubCopilot,
			modelCatalogueStatus,
			itemProvider: {
				onDidChange: Event.None,
				provideChatSessionCustomizations: async () => {
					if (copilotSkillInventory instanceof Error) {
						throw copilotSkillInventory;
					}
					return copilotSkillInventory;
				},
				provideAgentFileTools: async () => {
					if (copilotToolInventory instanceof Error) {
						throw copilotToolInventory;
					}
					return copilotToolInventory;
				},
			},
		};
		const otherCopilotDescriptor = {
			...localDescriptor,
			id: 'other-copilot-test',
			customAgentTarget: Target.GitHubCopilot,
			modelCatalogueStatus,
			itemProvider: {
				onDidChange: Event.None,
				provideChatSessionCustomizations: async () => {
					if (otherCopilotSkillInventory instanceof Error) {
						throw otherCopilotSkillInventory;
					}
					return otherCopilotSkillInventory;
				},
				provideAgentFileTools: async () => {
					if (otherCopilotToolInventory instanceof Error) {
						throw otherCopilotToolInventory;
					}
					return otherCopilotToolInventory;
				},
			},
		};
		instaService.stub(ICustomizationHarnessService, {
			activeHarness: constObservable('copilot-test'),
			availableHarnesses: constObservable([localDescriptor, copilotDescriptor, otherCopilotDescriptor]),
			getActiveDescriptor: () => activeTarget === Target.GitHubCopilot ? copilotDescriptor : localDescriptor,
			getSessionResourceForHarness: harnessId => URI.parse(`test:/${harnessId}`),
		});
	});

	async function validate(code: string, promptType: PromptsType, uri?: URI): Promise<IMarkerData[]> {
		if (!uri) {
			uri = URI.parse('myFs://test/testFile' + getPromptFileExtension(promptType));
		}
		const result = new PromptFileParser().parse(uri, code);
		const validator = instaService.createInstance(PromptValidator);
		const markers: IMarkerData[] = [];
		await validator.validate(result, promptType, m => markers.push(m));
		return markers;
	}
	suite('agents', () => {
		test('uses active harness target when target is not specified', async () => {
			activeTarget = Target.GitHubCopilot;
			const content = [
				'---',
				'description: "Test"',
				'argument-hint: "test hint"',
				'---',
			].join('\n');

			const markers = await validate(content, PromptsType.agent);

			assert.deepStrictEqual(markers.map(marker => ({
				severity: marker.severity,
				tags: marker.tags,
				message: marker.message,
			})), [{
				severity: MarkerSeverity.Hint,
				tags: [MarkerTag.Unnecessary],
				message: `Attribute 'argument-hint' is not supported in custom GitHub Copilot agent files. Supported: deferred-tool-loading, description, disable-model-invocation, github, hooks, include-custom-instructions, infer, mcp-servers, model, model-policy, name, reasoning-effort, skills, strict-tools-list, target, tools, user-invocable.`,
			}]);
		});

		test('explicit target overrides active harness target', async () => {
			activeTarget = Target.GitHubCopilot;
			const content = [
				'---',
				'description: "Test"',
				'target: vscode',
				'argument-hint: "test hint"',
				'---',
			].join('\n');

			assert.deepStrictEqual(await validate(content, PromptsType.agent), []);
		});

		test('correct agent', async () => {
			const content = [
			/* 01 */'---',
			/* 02 */`description: "Agent mode test"`,
			/* 03 */'model: MAE 4.1',
			/* 04 */`tools: ['tool1', 'tool2']`,
			/* 05 */'---',
			/* 06 */'This is a chat agent test.',
			/* 07 */'Here is a #tool1 variable and a #file:./reference1.md as well as a [reference](./reference2.md).',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(markers, []);
		});

		test('agent with errors (empty description, unknown tool & model)', async () => {
			const content = [
			/* 01 */'---',
			/* 02 */`description: ""`, // empty description -> error
			/* 03 */'model: MAE 4.2', // unknown model -> warning
			/* 04 */`tools: ['tool1', 'tool2', 'tool4', 'my.extension/tool3']`, // tool4 unknown -> error
			/* 05 */'---',
			/* 06 */'Body',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(
				markers.map(m => ({ severity: m.severity, message: m.message, tags: m.tags })),
				[
					{ severity: MarkerSeverity.Error, message: `The 'description' attribute should not be empty.`, tags: undefined },
					{ severity: MarkerSeverity.Hint, message: `Unknown tool 'tool4' will be ignored.`, tags: [MarkerTag.Unnecessary] },
					{ severity: MarkerSeverity.Hint, message: `Unknown model 'MAE 4.2' will be ignored.`, tags: [MarkerTag.Unnecessary] },
				]
			);
		});

		test('tools must be array or string', async () => {
			const content = [
				'---',
				'description: "Test"',
				`tools: 'tool1'`,
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.strictEqual(markers.length, 0);
		});

		test('model as string array - valid', async () => {
			const content = [
				'---',
				'description: "Test with model array"',
				`model: ['MAE 4 (olama)', 'MAE 4.1']`,
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(markers, []);
		});

		test('model as string array - unknown model is ignored', async () => {
			const content = [
				'---',
				'description: "Test with model array"',
				`model: ['MAE 4 (olama)', 'Unknown Model']`,
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].severity, MarkerSeverity.Hint);
			assert.deepStrictEqual(markers[0].tags, [MarkerTag.Unnecessary]);
			assert.strictEqual(markers[0].message, `Unknown model 'Unknown Model' will be ignored.`);
		});

		const modelErrorCases: [name: string, header: string[], severity: MarkerSeverity, message: string][] = [
			['model as string array - unsuitable model', ['description: "Test with model array"', `model: ['MAE 4 (olama)', 'MAE 3.5 Turbo']`], MarkerSeverity.Warning, `Model 'MAE 3.5 Turbo' is not suited for agent mode.`],
			['model as string array - empty array', ['description: "Test with empty model array"', `model: []`], MarkerSeverity.Error, `The 'model' array must not be empty.`],
			['model as string array - non-string item', ['description: "Test with invalid model array"', `model: ['MAE 4 (olama)', []]`], MarkerSeverity.Error, `The 'model' array must contain only strings.`],
			['model as string array - empty string item', ['description: "Test with empty string in model array"', `model: ['MAE 4 (olama)', '']`], MarkerSeverity.Error, `Model names in the array must be non-empty strings.`],
			['model as invalid type', ['description: "Test with invalid model type"', `model: {}`], MarkerSeverity.Error, `The 'model' attribute must be a string or an array of strings.`],
		];
		for (const [name, header, severity, message] of modelErrorCases) {
			test(name, async () => {
				const content = ['---', ...header, '---'].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.strictEqual(markers.length, 1);
				assert.strictEqual(markers[0].severity, severity);
				assert.strictEqual(markers[0].message, message);
			});
		}

		const toolsCases: [name: string, tools: string, expected: { severity: MarkerSeverity; message: string }[]][] = [
			['each tool must be string', `tools: ['tool1', {}]`, [{ severity: MarkerSeverity.Error, message: `Each tool name in the 'tools' attribute must be a string.` }]],
			['old tool reference', `tools: ['tool1', 'tool3']`, [{ severity: MarkerSeverity.Info, message: `Tool or toolset 'tool3' has been renamed, use 'my.extension/tool3' instead.` }]],
		];
		for (const [name, tools, expected] of toolsCases) {
			test(name, async () => {
				const content = ['---', 'description: "Test"', tools, '---'].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.deepStrictEqual(
					markers.map(m => ({ severity: m.severity, message: m.message })),
					expected
				);
			});
		}

		test('legacy tool reference names', async () => {
			// Test using legacy tool reference name
			{
				const content = [
					'---',
					'description: "Test"',
					`tools: ['tool1', 'oldToolName']`,
					'---',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.deepStrictEqual(
					markers.map(m => ({ severity: m.severity, message: m.message })),
					[
						{ severity: MarkerSeverity.Info, message: `Tool or toolset 'oldToolName' has been renamed, use 'newToolRef' instead.` },
					]
				);
			}

			// Test using another legacy tool reference name
			{
				const content = [
					'---',
					'description: "Test"',
					`tools: ['tool1', 'deprecatedToolName']`,
					'---',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.deepStrictEqual(
					markers.map(m => ({ severity: m.severity, message: m.message })),
					[
						{ severity: MarkerSeverity.Info, message: `Tool or toolset 'deprecatedToolName' has been renamed, use 'newToolRef' instead.` },
					]
				);
			}
		});

		test('legacy toolset names', async () => {
			// Test using legacy toolset name
			{
				const content = [
					'---',
					'description: "Test"',
					`tools: ['tool1', 'oldToolSet']`,
					'---',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.deepStrictEqual(
					markers.map(m => ({ severity: m.severity, message: m.message })),
					[
						{ severity: MarkerSeverity.Info, message: `Tool or toolset 'oldToolSet' has been renamed, use 'newToolSetRef' instead.` },
					]
				);
			}

			// Test using another legacy toolset name
			{
				const content = [
					'---',
					'description: "Test"',
					`tools: ['tool1', 'deprecatedToolSet']`,
					'---',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.deepStrictEqual(
					markers.map(m => ({ severity: m.severity, message: m.message })),
					[
						{ severity: MarkerSeverity.Info, message: `Tool or toolset 'deprecatedToolSet' has been renamed, use 'newToolSetRef' instead.` },
					]
				);
			}
		});

		test('multiple legacy names in same tools list', async () => {
			// Test multiple legacy names together
			const content = [
				'---',
				'description: "Test"',
				`tools: ['legacyTool', 'legacyToolSet', 'tool3']`,
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(
				markers.map(m => ({ severity: m.severity, message: m.message })),
				[
					{ severity: MarkerSeverity.Info, message: `Tool or toolset 'legacyTool' has been renamed, use 'anotherToolRef' instead.` },
					{ severity: MarkerSeverity.Info, message: `Tool or toolset 'legacyToolSet' has been renamed, use 'anotherToolSetRef' instead.` },
					{ severity: MarkerSeverity.Info, message: `Tool or toolset 'tool3' has been renamed, use 'my.extension/tool3' instead.` },
				]
			);
		});

		test('deprecated tool name mapping to multiple new names', async () => {
			// The toolsets are registered in setup with a shared legacy name 'sharedLegacyName'
			// This simulates the case where one deprecated name maps to multiple current names
			const content = [
				'---',
				'description: "Test"',
				`tools: ['sharedLegacyName']`,
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].severity, MarkerSeverity.Info);
			// When multiple toolsets share the same legacy name, the message should indicate multiple options
			// The message will say "use the following tools instead:" for multiple mappings
			const expectedMessage = `Tool or toolset 'sharedLegacyName' has been renamed, use the following tools instead: conflictSet1Ref, conflictSet2Ref`;
			assert.strictEqual(markers[0].message, expectedMessage);
		});

		test('deprecated tool name in body variable reference - single mapping', async () => {
			// Test deprecated tool name used as variable reference in body
			const content = [
				'---',
				'description: "Test"',
				'---',
				'Body with #tool:oldToolName reference',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].severity, MarkerSeverity.Info);
			assert.strictEqual(markers[0].message, `Tool or toolset 'oldToolName' has been renamed, use 'newToolRef' instead.`);
		});

		test('deprecated tool name in body variable reference - multiple mappings', async () => {
			// Register tools with the same legacy name to create multiple mappings
			const multiMapToolSet1 = disposables.add(instaService.get(ILanguageModelToolsService).createToolSet(
				ToolDataSource.External,
				'multiMapSet1',
				'multiMapSet1Ref',
				{ legacyFullNames: ['multiMapLegacy'] }
			));
			const multiMapTool1 = { id: 'multiMapTool1', toolReferenceName: 'multiMapTool1Ref', displayName: 'Multi Map Tool 1', canBeReferencedInPrompt: true, modelDescription: 'Multi Map Tool 1', source: ToolDataSource.External, inputSchema: {} } satisfies IToolData;
			disposables.add(instaService.get(ILanguageModelToolsService).registerToolData(multiMapTool1));
			disposables.add(multiMapToolSet1.addTool(multiMapTool1));

			const multiMapToolSet2 = disposables.add(instaService.get(ILanguageModelToolsService).createToolSet(
				ToolDataSource.External,
				'multiMapSet2',
				'multiMapSet2Ref',
				{ legacyFullNames: ['multiMapLegacy'] }
			));
			const multiMapTool2 = { id: 'multiMapTool2', toolReferenceName: 'multiMapTool2Ref', displayName: 'Multi Map Tool 2', canBeReferencedInPrompt: true, modelDescription: 'Multi Map Tool 2', source: ToolDataSource.External, inputSchema: {} } satisfies IToolData;
			disposables.add(instaService.get(ILanguageModelToolsService).registerToolData(multiMapTool2));
			disposables.add(multiMapToolSet2.addTool(multiMapTool2));

			const content = [
				'---',
				'description: "Test"',
				'---',
				'Body with #tool:multiMapLegacy reference',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].severity, MarkerSeverity.Info);
			// When multiple toolsets share the same legacy name, the message should indicate multiple options
			// The message will say "use the following tools instead:" for multiple mappings in body references
			const expectedMessage = `Tool or toolset 'multiMapLegacy' has been renamed, use the following tools instead: multiMapSet1Ref, multiMapSet2Ref`;
			assert.strictEqual(markers[0].message, expectedMessage);
		});

		const deprecatedToolNameCases: [name: string, tools: string, expected: { severity: MarkerSeverity; message: string }[]][] = [
			// When a tool is in a toolset (e.g. vscode/openIntegratedBrowser) and has a legacy name,
			// using the namespaced old name (vscode/openSimpleBrowser) should show the rename hint
			['namespaced deprecated tool name in tools header shows rename hint', `tools: ['vscode/openSimpleBrowser']`, [{ severity: MarkerSeverity.Info, message: `Tool or toolset 'vscode/openSimpleBrowser' has been renamed, use 'vscode/openIntegratedBrowser' instead.` }]],
			// The bare (non-namespaced) legacy name should also resolve
			['bare deprecated tool name in tools header also shows rename hint', `tools: ['openSimpleBrowser']`, [{ severity: MarkerSeverity.Info, message: `Tool or toolset 'openSimpleBrowser' has been renamed, use 'vscode/openIntegratedBrowser' instead.` }]],
		];
		for (const [name, tools, expected] of deprecatedToolNameCases) {
			test(name, async () => {
				const content = ['---', 'description: "Test"', tools, '---'].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.deepStrictEqual(
					markers.map(m => ({ severity: m.severity, message: m.message })),
					expected
				);
			});
		}

		test('reasoning effort is supported in agent file', async () => {
			const content = [
				'---',
				'description: "Test"',
				'reasoning-effort: low',
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(markers, []);
		});

		test('unknown attribute in agent file', async () => {
			const content = [
				'---',
				'description: "Test"',
				`applyTo: '*.ts'`, // not allowed in agent file
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(
				markers.map(m => ({ severity: m.severity, message: m.message, tags: m.tags })),
				[
					{ severity: MarkerSeverity.Hint, message: `Attribute 'applyTo' is not supported in VS Code agent files. Supported: agents, argument-hint, description, disable-model-invocation, github, handoffs, hooks, model, model-policy, name, reasoning-effort, target, tools, user-invocable, vscode.`, tags: [MarkerTag.Unnecessary] },
				]
			);
		});

		test('tools with invalid handoffs', async () => {
			{
				const content = [
					'---',
					'description: "Test"',
					`handoffs: next`,
					'---',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.strictEqual(markers.length, 1);
				assert.deepStrictEqual(markers.map(m => m.message), [`The 'handoffs' attribute must be an array.`]);
			}
			{
				const content = [
					'---',
					'description: "Test"',
					`handoffs:`,
					`  - label: '123'`,
					'---',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.strictEqual(markers.length, 1);
				assert.deepStrictEqual(markers.map(m => m.message), [`Missing required properties 'agent', 'prompt' in handoff object.`]);
			}
			{
				const content = [
					'---',
					'description: "Test"',
					`handoffs:`,
					`  - label: '123'`,
					`    agent: ''`,
					`    prompt: ''`,
					`    send: true`,
					'---',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.strictEqual(markers.length, 1);
				assert.deepStrictEqual(markers.map(m => m.message), [`The 'agent' property in a handoff must be a non-empty string.`]);
			}
			{
				const content = [
					'---',
					'description: "Test"',
					`handoffs:`,
					`  - label: '123'`,
					`    agent: 'Cool'`,
					`    prompt: ''`,
					`    send: true`,
					'---',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.strictEqual(markers.length, 1);
				assert.deepStrictEqual(markers.map(m => m.message), [`Unknown agent 'Cool'. Available agents: agent, ask, edit, BeastMode.`]);
			}
		});

		test('agent with handoffs attribute', async () => {
			const content = [
				'---',
				'description: \"Test agent with handoffs\"',
				`handoffs:`,
				'  - label: Test Prompt',
				'    agent: agent',
				'    prompt: Add tests for this code',
				'  - label: Optimize Performance',
				'    agent: agent',
				'    prompt: Optimize for performance',
				'---',
				'Body',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(markers, [], 'Expected no validation issues for handoffs attribute');
		});

		const handoffLabelCases: [name: string, handoffs: string[], expected: string[]][] = [
			['duplicate handoff labels are reported', [
				'  - label: Start Implementation',
				'    agent: agent',
				'    prompt: Go implement',
				'  - label: Start Implementation',
				'    agent: agent',
				'    prompt: Go implement again',
			], ['Duplicate handoff label \'Start Implementation\'. Each handoff must have a unique label.']],
			['duplicate handoff labels are case-insensitive', [
				'  - label: Start Implementation',
				'    agent: agent',
				'    prompt: Go implement',
				'  - label: start implementation',
				'    agent: edit',
				'    prompt: Different prompt',
			], ['Duplicate handoff label \'start implementation\'. Each handoff must have a unique label.']],
			['handoff label must contain alphanumeric character', [
				'  - label: "!!!"',
				'    agent: agent',
				'    prompt: Go',
			], ['The \'label\' property in a handoff must contain at least one alphanumeric character.']],
		];
		for (const [name, handoffs, expected] of handoffLabelCases) {
			test(name, async () => {
				const content = ['---', 'description: "Test"', 'handoffs:', ...handoffs, '---'].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.deepStrictEqual(markers.map(m => m.message), expected);
			});
		}

		test('github-copilot agent with supported attributes', async () => {
			const content = [
				'---',
				'name: "GitHub_Copilot_Custom_Agent"',
				'description: "GitHub Copilot agent"',
				'target: github-copilot',
				'model: ["MAE 4.1 (copilot)", "MAE 4 (olama)"]',
				`tools: ['shell', 'edit', 'search', 'custom-agent']`,
				'mcp-servers: {}',
				'---',
				'Body with #search and #edit references',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(markers, [], 'Expected no validation issues for github-copilot target');
		});

		test('github-copilot agent supports the complete schema', async () => {
			const content = [
				'---',
				'name: reviewer',
				'description: Reviews code',
				'target: github-copilot',
				'model: [model-a, model-b]',
				'model-policy: preferred',
				'reasoning-effort: custom-effort',
				'tools: [execute, read]',
				'mcp-servers: null',
				'disable-model-invocation: false',
				'user-invocable: true',
				'github:',
				'  toolsets: [repos, issues]',
				'  permissions:',
				'    issues: write',
				'skills: [review, testing]',
				'deferred-tool-loading: true',
				'strict-tools-list: false',
				'include-custom-instructions: true',
				'hooks:',
				'  sessionStart:',
				'    - type: command',
				'      bash: echo ready',
				'---',
			].join('\n');

			assert.deepStrictEqual(await validate(content, PromptsType.agent), []);
		});

		test('github-copilot agent validates models after catalogue resolution', async () => {
			activeTarget = Target.GitHubCopilot;
			modelCatalogueStatus.set('ready', undefined);
			const content = [
				'---',
				'description: Test',
				'model: [copilot-model, unavailable-model]',
				'---',
			].join('\n');

			const markers = await validate(content, PromptsType.agent);

			assert.deepStrictEqual(markers.map(marker => ({
				message: marker.message,
				tags: marker.tags,
			})), [{
				message: `Model 'unavailable-model' is not available for the GitHub Copilot harness.`,
				tags: [MarkerTag.Unnecessary],
			}]);
		});

		test('github-copilot agent accepts runtime model identifiers and aliases', async () => {
			activeTarget = Target.GitHubCopilot;
			modelCatalogueStatus.set('ready', undefined);
			const content = [
				'---',
				'description: Test',
				'model:',
				'  - copilot-model',
				'  - Copilot Model',
				'  - Copilot Model (copilot)',
				'  - copilot-model:defaultReasoningEffort=high',
				'  - gemini/Google/models/gemini-flash',
				'  - gemini/Google/models/gemini-flash:defaultReasoningEffort=high',
				'  - Private Model',
				'  - Copilot Model (agent-host-copilotcli)',
				'---',
			].join('\n');

			const markers = await validate(content, PromptsType.agent);

			assert.deepStrictEqual(markers.map(marker => marker.message), [
				`Model 'Private Model' is not available for the GitHub Copilot harness.`,
				`Model 'Copilot Model (agent-host-copilotcli)' is not available for the GitHub Copilot harness.`,
			]);
		});

		test('github-copilot agent does not validate models while catalogue is pending', async () => {
			activeTarget = Target.GitHubCopilot;
			const content = [
				'---',
				'description: Test',
				'model: unavailable-model',
				'---',
			].join('\n');

			assert.deepStrictEqual(await validate(content, PromptsType.agent), []);
		});

		test('github-copilot agent does not validate models after catalogue failure', async () => {
			activeTarget = Target.GitHubCopilot;
			modelCatalogueStatus.set('error', undefined);
			const content = [
				'---',
				'description: Test',
				'model: unavailable-model',
				'---',
			].join('\n');

			assert.deepStrictEqual(await validate(content, PromptsType.agent), []);
		});

		test('github-copilot agent does not validate models without a host readiness extension', async () => {
			activeTarget = Target.GitHubCopilot;
			modelCatalogueStatus.set(undefined, undefined);
			const content = [
				'---',
				'description: Test',
				'model: unavailable-model',
				'---',
			].join('\n');

			assert.deepStrictEqual(await validate(content, PromptsType.agent), []);
		});

		test('github-copilot agent validates model-specific reasoning effort', async () => {
			activeTarget = Target.GitHubCopilot;
			modelCatalogueStatus.set('ready', undefined);
			const content = [
				'---',
				'description: Test',
				'model: copilot-model',
				'reasoning-effort: unsupported',
				'---',
			].join('\n');

			const markers = await validate(content, PromptsType.agent);

			assert.deepStrictEqual(markers.map(marker => ({
				message: marker.message,
				tags: marker.tags,
			})), [{
				message: `Reasoning effort 'unsupported' is not supported by the selected model.`,
				tags: [MarkerTag.Unnecessary],
			}]);
		});

		test('github-copilot agent supports all canonical hook events and aliases', async () => {
			const canonicalEvents = [
				'sessionStart',
				'sessionEnd',
				'userPromptSubmitted',
				'userPromptTransformed',
				'preToolUse',
				'preMcpToolCall',
				'postToolUse',
				'postToolUseFailure',
				'errorOccurred',
				'agentStop',
				'subagentStart',
				'subagentStop',
				'preCompact',
				'permissionRequest',
				'notification',
			];
			const content = [
				'---',
				'target: github-copilot',
				'description: Test',
				'hooks:',
				...canonicalEvents.flatMap(event => [`  ${event}:`, '    - command: echo hook']),
				'  PreMcpToolCall:',
				'    - command: echo alias',
				'  Notification:',
				'    - command: echo alias',
				'---',
			].join('\n');

			assert.deepStrictEqual(await validate(content, PromptsType.agent), []);
		});

		test('github-copilot agent supports command, HTTP, and startup prompt hook actions', async () => {
			const content = [
				'---',
				'target: github-copilot',
				'description: Test',
				'hooks:',
				'  sessionStart:',
				'    - type: prompt',
				'      prompt: Check repository status',
				'    - type: command',
				'      exec: node',
				'      args: [script.js]',
				'      timeout: 2.5',
				'      matcher: shell|bash',
				'  preToolUse:',
				'    - type: http',
				'      url: https://example.com/approve',
				'      headers:',
				'        X-Source: agent',
				'      allowedEnvVars: [TOKEN]',
				'      matcher: shell|bash',
				'---',
			].join('\n');

			assert.deepStrictEqual(await validate(content, PromptsType.agent), []);
		});

		test('github-copilot agent reports invalid hook matcher regular expressions', async () => {
			const content = [
				'---',
				'target: github-copilot',
				'description: Test',
				'hooks:',
				'  preToolUse:',
				'    - type: command',
				'      bash: echo test',
				'      matcher: "["',
				'    - type: http',
				'      url: https://example.com/approve',
				'      matcher: "("',
				'---',
			].join('\n');

			assert.deepStrictEqual((await validate(content, PromptsType.agent)).map(marker => marker.message), [
				`The 'matcher' property in a hook must be a valid regular expression.`,
				`The 'matcher' property in a hook must be a valid regular expression.`,
			]);
		});

		const hookMatcherCases: [name: string, eventName: string, matcher: string, expected: string[]][] = [
			['rejects empty matchers', 'preToolUse', '""', [`The 'matcher' property in a hook must not be empty.`]],
			['rejects non-string matchers', 'preToolUse', '[]', [`The 'matcher' property in a hook must be a string.`]],
			['rejects native wildcard matchers', 'preToolUse', '"*"', [`The 'matcher' property in a hook must be a valid regular expression.`]],
			['accepts native regular expressions', 'preToolUse', '"shell|bash"', []],
			['accepts compatible wildcard matchers', 'PreToolUse', '"*"', []],
			['accepts padded compatible wildcard matchers', 'PreToolUse', '" ** "', []],
			['rejects empty compatible matchers', 'PreToolUse', '""', [`The 'matcher' property in a hook must not be empty.`]],
			['accepts whitespace compatible matchers', 'PreToolUse', '"   "', []],
			['rejects invalid compatible regexes', 'PreToolUse', '"["', [`The 'matcher' property in a hook must be a valid regular expression.`]],
			['ignores matchers on startup hooks', 'sessionStart', '"["', []],
			['ignores matchers on stop hooks', 'Stop', '[]', []],
			['validates MCP hook matchers', 'preMcpToolCall', '"("', [`The 'matcher' property in a hook must be a valid regular expression.`]],
			['validates notification hook matchers', 'notification', '"("', [`The 'matcher' property in a hook must be a valid regular expression.`]],
		];
		for (const [name, eventName, matcher, expected] of hookMatcherCases) {
			test(`github-copilot agent ${name} for command and HTTP hooks`, async () => {
				const results: string[][] = [];
				for (const action of [['type: command', 'command: echo test'], ['type: http', 'url: https://example.com/hook']]) {
					const content = [
						'---',
						'target: github-copilot',
						'description: Test',
						'hooks:',
						`  ${eventName}:`,
						`    - ${action[0]}`,
						`      ${action[1]}`,
						`      matcher: ${matcher}`,
						'---',
					].join('\n');
					results.push((await validate(content, PromptsType.agent)).map(marker => marker.message));
				}
				assert.deepStrictEqual(results, [expected, expected]);
			});
		}

		test('github-copilot reports malformed HTTP hook and remote MCP URLs', async () => {
			const content = [
				'---',
				'target: github-copilot',
				'description: Test',
				'hooks:',
				'  preToolUse:',
				'    - type: http',
				'      url: "not-a-url"',
				'    - type: http',
				'      url: "https://"',
				'mcp-servers:',
				'  invalid:',
				'    type: http',
				'    url: "not-a-url"',
				'    tools: [fetch]',
				'  missingHost:',
				'    type: http',
				'    url: "https://"',
				'    tools: [fetch]',
				'---',
			].join('\n');

			assert.deepStrictEqual((await validate(content, PromptsType.agent)).map(marker => marker.message), [
				`The 'url' property in an HTTP hook action must be an HTTP or HTTPS URL.`,
				`The 'url' property in an HTTP hook action must be an HTTP or HTTPS URL.`,
				`The 'url' property for MCP server 'invalid' must be an HTTP or HTTPS URL.`,
				`The 'url' property for MCP server 'missingHost' must be an HTTP or HTTPS URL.`,
			]);
		});

		const githubCopilotSchemaCases: [name: string, header: string[], expected: string[]][] = [
			['github-copilot agent rejects invalid hook action combinations', [
				'description: Test',
				'hooks:',
				'  agentStop:',
				'    - type: prompt',
				'      prompt: Not allowed here',
				'    - type: command',
				'      command: echo shell',
				'      exec: node',
				'    - type: http',
				'    - type: unknown',
			], [
					`Prompt hook actions are only supported for 'sessionStart'.`,
					`Hook command must specify either a shell command or 'exec', but not both.`,
					`HTTP hook action requires the 'url' property.`,
					`Unknown hook action type 'unknown'. Supported: command, http, prompt.`,
				]],
			['github-copilot agent requires a description', ['name: reviewer'], [`The 'description' attribute is required.`]],
			['github-copilot agent validates schema value types', [
				'description: []',
				'model-policy: sometimes',
				'skills: review',
				'deferred-tool-loading: "true"',
				'github: invalid',
			], [
					`The 'description' attribute must be a scalar value.`,
					`The 'model-policy' attribute must be one of: preferred, required.`,
					`The 'skills' attribute must be an array.`,
					`The 'deferred-tool-loading' attribute must be true or false.`,
					`The 'github' attribute must be an object.`,
				]],
			['github-copilot agent rejects quoted boolean values', [
				'description: Test',
				'infer: "false"',
				'disable-model-invocation: "true"',
			], [
					`The 'infer' attribute must be true or false.`,
					`The 'disable-model-invocation' attribute must be true or false.`,
					`The 'infer' attribute is legacy. Use 'disable-model-invocation' instead.`,
				]],
			['github-copilot agent validates non-empty name and description', [
				'name: "   "',
				'description: ""',
			], [
					`The 'name' attribute must not be empty.`,
					`The 'description' attribute should not be empty.`,
				]],
		];
		for (const [name, header, expected] of githubCopilotSchemaCases) {
			test(name, async () => {
				const content = ['---', 'target: github-copilot', ...header, '---'].join('\n');
				assert.deepStrictEqual((await validate(content, PromptsType.agent)).map(marker => marker.message), expected);
			});
		}

		test('github-copilot unsupported prototype property does not crash validation', async () => {
			const content = [
				'---',
				'target: github-copilot',
				'description: Test',
				'constructor: example',
				'---',
			].join('\n');

			const markers = await validate(content, PromptsType.agent);

			assert.deepStrictEqual(markers.map(marker => marker.message), [
				`Attribute 'constructor' is not supported in custom GitHub Copilot agent files. Supported: deferred-tool-loading, description, disable-model-invocation, github, hooks, include-custom-instructions, infer, mcp-servers, model, model-policy, name, reasoning-effort, skills, strict-tools-list, target, tools, user-invocable.`,
			]);
		});

		test('github-copilot required model policy needs a model', async () => {
			const content = [
				'---',
				'target: github-copilot',
				'description: Test',
				'model-policy: required',
				'---',
			].join('\n');

			assert.deepStrictEqual((await validate(content, PromptsType.agent)).map(marker => marker.message), [
				`The 'model-policy' attribute has no effect when 'model' is not specified.`,
			]);
		});

		test('validates github-copilot tools from authoritative matching inventories', async () => {
			copilotToolInventory = [
				{ name: 'publisher.extension/client-tool', availability: 'available' },
				{ name: 'disabled', availability: 'disabled' },
				{ name: 'unavailable', availability: 'unavailable' },
			];
			otherCopilotToolInventory = [{ name: 'other.extension/remote-client-tool', availability: 'available' }];
			const content = [
				'---',
				'description: Test',
				'target: github-copilot',
				'tools: [web, todo, publisher.extension/client-tool, other.extension/remote-client-tool, disabled, unavailable, missing, newToolSetRef]',
				'---',
			].join('\n');

			const markers = await validate(content, PromptsType.agent);

			assert.deepStrictEqual(markers.map(marker => ({ message: marker.message, tags: marker.tags })), [
				{ message: `Tool 'disabled' is recognized but disabled for the matching GitHub Copilot harness.`, tags: [MarkerTag.Unnecessary] },
				{ message: `Tool 'unavailable' is recognized but currently unavailable for the matching GitHub Copilot harness.`, tags: [MarkerTag.Unnecessary] },
				{ message: `Tool 'missing' is not recognized by the matching GitHub Copilot harness.`, tags: [MarkerTag.Unnecessary] },
				{ message: `Tool set 'newToolSetRef' is not supported by the GitHub Copilot harness. List individual tools instead.`, tags: [MarkerTag.Unnecessary] },
			]);
		});

		test('recognizes spec-defined github-copilot namespaces without inventory entries', async () => {
			copilotToolInventory = [];
			otherCopilotToolInventory = [];
			const content = '---\ndescription: Test\ntarget: github-copilot\ntools: [github/*, playwright/*]\n---';
			assert.deepStrictEqual(await validate(content, PromptsType.agent), []);
		});

		test('keeps spec-defined github-copilot namespaces recognized when inventories also contain them', async () => {
			copilotToolInventory = [
				{ name: 'github/*', availability: 'disabled' },
				{ name: 'playwright/*', availability: 'unavailable' },
			];
			otherCopilotToolInventory = [];
			const content = '---\ndescription: Test\ntarget: github-copilot\ntools: [github/*, playwright/*]\n---';
			assert.deepStrictEqual(await validate(content, PromptsType.agent), []);
		});

		test('github-copilot tool validation remains fail-open until every inventory is ready', async () => {
			const content = [
				'---',
				'description: Test',
				'target: github-copilot',
				'tools: [missing]',
				'---',
			].join('\n');
			const states: (readonly IAgentFileToolInventoryEntry[] | Error | undefined)[] = [undefined, new Error('inventory failed')];
			const results: string[][] = [];
			for (const state of states) {
				copilotToolInventory = state;
				otherCopilotToolInventory = [];
				results.push((await validate(content, PromptsType.agent)).map(marker => marker.message));
			}

			assert.deepStrictEqual(results, [[], []]);
		});

		test('github-copilot tool validation refreshes when the inventory changes', async () => {
			const content = [
				'---',
				'description: Test',
				'target: github-copilot',
				'tools: [appearing-tool]',
				'---',
			].join('\n');
			copilotToolInventory = [];
			otherCopilotToolInventory = [];
			const before = (await validate(content, PromptsType.agent)).map(marker => marker.message);
			copilotToolInventory = [{ name: 'appearing-tool', availability: 'available' }];
			const after = (await validate(content, PromptsType.agent)).map(marker => marker.message);

			assert.deepStrictEqual({ before, after }, {
				before: [`Tool 'appearing-tool' is not recognized by the matching GitHub Copilot harness.`],
				after: [],
			});
		});

		test('validates github-copilot skills from authoritative matching inventories', async () => {
			copilotSkillInventory = [
				createSkill('review'),
				createSkill('disabled', { enabled: false }),
				createSkill('unavailable', { status: 'error' }),
			];
			otherCopilotSkillInventory = [createSkill('testing', { source: AICustomizationSources.plugin })];
			const content = [
				'---',
				'description: Test',
				'target: github-copilot',
				'skills: [review, testing, disabled, unavailable, missing]',
				'---',
			].join('\n');

			const markers = await validate(content, PromptsType.agent);

			assert.deepStrictEqual(markers.map(marker => ({ message: marker.message, tags: marker.tags })), [
				{ message: `Skill 'disabled' is recognized but disabled for the matching GitHub Copilot harness.`, tags: [MarkerTag.Unnecessary] },
				{ message: `Skill 'unavailable' is recognized but currently unavailable for the matching GitHub Copilot harness.`, tags: [MarkerTag.Unnecessary] },
				{ message: `Skill 'missing' is not recognized by the matching GitHub Copilot harness.`, tags: [MarkerTag.Unnecessary] },
			]);
		});

		test('github-copilot skill validation remains fail-open until every inventory is ready', async () => {
			const content = [
				'---',
				'description: Test',
				'target: github-copilot',
				'skills: [missing]',
				'---',
			].join('\n');
			const states: (ICustomizationItem[] | Error | undefined)[] = [undefined, new Error('inventory failed')];
			const results: string[][] = [];
			for (const state of states) {
				copilotSkillInventory = state;
				otherCopilotSkillInventory = [];
				results.push((await validate(content, PromptsType.agent)).map(marker => marker.message));
			}

			assert.deepStrictEqual(results, [[], []]);
		});

		test('github-copilot infer is accepted as legacy', async () => {
			const content = [
				'---',
				'target: github-copilot',
				'description: Test',
				'infer: false',
				'---',
			].join('\n');

			assert.deepStrictEqual((await validate(content, PromptsType.agent)).map(marker => ({
				message: marker.message,
				severity: marker.severity,
				tags: marker.tags,
			})), [{
				message: `The 'infer' attribute is legacy. Use 'disable-model-invocation' instead.`,
				severity: MarkerSeverity.Warning,
				tags: [MarkerTag.Deprecated],
			}]);
		});

		function createSkill(name: string, overrides: Partial<ICustomizationItem> = {}): ICustomizationItem {
			return {
				uri: URI.parse(`test:/skills/${name}/SKILL.md`),
				type: PromptsType.skill,
				name,
				source: AICustomizationSources.local,
				extensionId: undefined,
				pluginUri: undefined,
				enabled: true,
				...overrides,
			};
		}

		test('github-copilot validates local and remote MCP servers', async () => {
			const content = [
				'---',
				'target: github-copilot',
				'description: Test',
				'mcp-servers:',
				'  local:',
				'    command: node',
				'    args: [server.js]',
				'    tools: [search]',
				'    env:',
				'      MODE: test',
				'    timeout: 10',
				'    deferTools: auto',
				'  remote:',
				'    type: http',
				'    url: https://example.com/mcp',
				'    tools: [fetch]',
				'    headers:',
				'      Authorization: token',
				'    deferTools: never',
				'---',
			].join('\n');

			assert.deepStrictEqual(await validate(content, PromptsType.agent), []);
		});

		test('github-copilot reports invalid MCP server definitions', async () => {
			const content = [
				'---',
				'target: github-copilot',
				'description: Test',
				'mcp-servers:',
				'  local:',
				'    command: [node]',
				'    args: value',
				'    tools: []',
				'    timeout: 0',
				'    unknown: value',
				'  remote:',
				'    type: http',
				'    tools: [fetch]',
				'---',
			].join('\n');

			assert.deepStrictEqual((await validate(content, PromptsType.agent)).map(marker => marker.message), [
				`The 'command' property for MCP server 'local' must be a string.`,
				`The 'args' property for MCP server 'local' must be an array of strings.`,
				`The 'timeout' property for MCP server 'local' must be a positive integer.`,
				`Unknown property 'unknown' in MCP server 'local'.`,
				`MCP server 'remote' requires the 'url' property.`,
			]);
		});

		test('github-copilot agent warns about handoffs attribute', async () => {
			const content = [
				'---',
				'name: "GitHubAgent"',
				'description: "GitHub Copilot agent"',
				'target: github-copilot',
				'model: MAE 4.1',
				'reasoning-effort: high',
				`tools: ['shell', 'edit']`,
				`handoffs:`,
				'  - label: Test',
				'    agent: Default',
				'    prompt: Test',
				'---',
				'Body',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			const messages = markers.map(m => m.message);
			assert.deepStrictEqual(messages, [
				'Attribute \'handoffs\' is not supported in custom GitHub Copilot agent files. Supported: deferred-tool-loading, description, disable-model-invocation, github, hooks, include-custom-instructions, infer, mcp-servers, model, model-policy, name, reasoning-effort, skills, strict-tools-list, target, tools, user-invocable.',
			], 'Only handoffs is unsupported for github-copilot target, model and reasoning-effort are supported');
		});

		test('github-copilot agent does not validate variable references', async () => {
			const content = [
				'---',
				'name: "GitHubAgent"',
				'description: "GitHub Copilot agent"',
				'target: github-copilot',
				`tools: ['shell', 'edit']`,
				'---',
				'Body with #unknownTool reference',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			// Variable references should not be validated for github-copilot target
			assert.deepStrictEqual(markers, []);
		});

		test('github-copilot agent validates body syntax', async () => {
			const content = [
				'---',
				'description: "Test"',
				'target: github-copilot',
				'---',
				'Work in {{cwd}} and {{unknownPlaceholder}}.',
				'Use #file:README.md and #tool:newToolSetRef',
			].join('\n');

			const markers = await validate(content, PromptsType.agent);

			assert.deepStrictEqual(markers.map(marker => ({
				message: marker.message,
				tags: marker.tags,
			})), [
				{
					message: `Local '#file:' references are not expanded by the GitHub Copilot harness.`,
					tags: [MarkerTag.Unnecessary],
				},
				{
					message: `Unknown GitHub Copilot placeholder '{{unknownPlaceholder}}'.`,
					tags: [MarkerTag.Unnecessary],
				},
				{
					message: `Tool set 'newToolSetRef' is not supported by the GitHub Copilot harness. List individual tools in the 'tools' frontmatter attribute.`,
					tags: [MarkerTag.Unnecessary],
				},
			]);
		});

		test('github-copilot agent rejects unsupported attributes', async () => {
			const content = [
				'---',
				'name: "GitHubAgent"',
				'description: "GitHub Copilot agent"',
				'target: github-copilot',
				'argument-hint: "test hint"',
				`tools: ['shell']`,
				'---',
				'Body',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].severity, MarkerSeverity.Hint);
			assert.deepStrictEqual(markers[0].tags, [MarkerTag.Unnecessary]);
			assert.ok(markers[0].message.includes(`Attribute 'argument-hint' is not supported`), 'Expected hint about unsupported attribute');
		});

		test('github-copilot agent with valid permissions', async () => {
			const content = [
				'---',
				'name: "IssueTriage"',
				'description: "Triages issues"',
				'target: github-copilot',
				`tools: ['read']`,
				'github:',
				'  permissions:',
				'    issues: write',
				'    contents: read',
				'    metadata: read',
				'---',
				'Body',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(markers, []);
		});

		const githubCopilotPermissionCases: [name: string, permission: string, severity: MarkerSeverity, messagePart: string][] = [
			['github-copilot agent with invalid permission scope', '    unknown-scope: read', MarkerSeverity.Warning, 'Unknown permission scope \'unknown-scope\''],
			['github-copilot agent with invalid permission value', '    metadata: write', MarkerSeverity.Error, 'Invalid permission value \'write\' for scope \'metadata\''],
		];
		for (const [name, permission, severity, messagePart] of githubCopilotPermissionCases) {
			test(name, async () => {
				const content = [
					'---',
					'name: "TestAgent"',
					'description: "Test"',
					'target: github-copilot',
					`tools: ['read']`,
					'github:',
					'  permissions:',
					permission,
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.strictEqual(markers.length, 1);
				assert.strictEqual(markers[0].severity, severity);
				assert.ok(markers[0].message.includes(messagePart));
			});
		}

		test('github-copilot agent with non-map github attribute', async () => {
			const content = [
				'---',
				'name: "TestAgent"',
				'description: "Test"',
				'target: github-copilot',
				`tools: ['read']`,
				'github: invalid',
				'---',
				'Body',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].severity, MarkerSeverity.Error);
			assert.strictEqual(markers[0].message, 'The \'github\' attribute must be an object.');
		});

		test('github-copilot agent with unknown github sub-property', async () => {
			const content = [
				'---',
				'name: "TestAgent"',
				'description: "Test"',
				'target: github-copilot',
				`tools: ['read']`,
				'github:',
				'  unknown: value',
				'---',
				'Body',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].severity, MarkerSeverity.Warning);
			assert.ok(markers[0].message.includes('Unknown property \'unknown\''));
		});

		test('undefined target agent with valid github permissions', async () => {
			const content = [
				'---',
				'description: "Agent without target"',
				'github:',
				'  permissions:',
				'    issues: write',
				'    contents: read',
				'---',
				'Body',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(markers, []);
		});

		const undefinedTargetPermissionCases: [name: string, permission: string, severity: MarkerSeverity, messagePart: string][] = [
			['undefined target agent with invalid github permission scope', '    unknown-scope: read', MarkerSeverity.Warning, 'Unknown permission scope \'unknown-scope\''],
			['undefined target agent with invalid github permission value', '    metadata: write', MarkerSeverity.Error, 'Invalid permission value \'write\' for scope \'metadata\''],
		];
		for (const [name, permission, severity, messagePart] of undefinedTargetPermissionCases) {
			test(name, async () => {
				const content = [
					'---',
					'description: "Agent without target"',
					'github:',
					'  permissions:',
					permission,
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.strictEqual(markers.length, 1);
				assert.strictEqual(markers[0].severity, severity);
				assert.ok(markers[0].message.includes(messagePart));
			});
		}

		test('undefined target agent with non-map github attribute', async () => {
			const content = [
				'---',
				'description: "Agent without target"',
				'github: invalid',
				'---',
				'Body',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].severity, MarkerSeverity.Error);
			assert.strictEqual(markers[0].message, 'The \'github\' attribute must be an object.');
		});

		test('vscode target agent validates normally', async () => {
			const content = [
				'---',
				'description: "VS Code agent"',
				'target: vscode',
				'model: MAE 4.1',
				`tools: ['tool1', 'tool2']`,
				'---',
				'Body with #tool1',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(markers, [], 'VS Code target should validate normally');
		});

		test('vscode target agent accepts wildcard tools', async () => {
			const content = [
				'---',
				'description: "VS Code agent"',
				'target: vscode',
				`tools: ['*']`,
				'---',
				'Body',
			].join('\n');
			assert.deepStrictEqual(await validate(content, PromptsType.agent), []);
		});

		test('vscode target agent marks unknown tools as unnecessary hints', async () => {
			const content = [
				'---',
				'description: "VS Code agent"',
				'target: vscode',
				`tools: ['tool1', 'unknownTool']`,
				'---',
				'Body',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].severity, MarkerSeverity.Hint);
			assert.deepStrictEqual(markers[0].tags, [MarkerTag.Unnecessary]);
			assert.strictEqual(markers[0].message, `Unknown tool 'unknownTool' will be ignored.`);
		});

		const mcpServersCases: [name: string, header: string[], expected: string[]][] = [
			['vscode target agent with mcp-servers and github-tools', ['target: vscode', `tools: ['tool1', 'edit']`], [
				'Attribute \'mcp-servers\' is ignored when running locally in VS Code.',
				'Unknown tool \'edit\' will be ignored.',
			]],
			['undefined target with mcp-servers and github-tools', [`tools: ['tool1', 'shell']`], [
				'Attribute \'mcp-servers\' is ignored when running locally in VS Code.',
			]],
		];
		for (const [name, header, expected] of mcpServersCases) {
			test(name, async () => {
				const content = ['---', 'description: "VS Code agent"', ...header, 'mcp-servers: {}', '---', 'Body'].join('\n');
				const markers = await validate(content, PromptsType.agent);
				const messages = markers.map(m => m.message);
				assert.deepStrictEqual(messages, expected);
			});
		}

		test('default target (no target specified) validates as vscode', async () => {
			const content = [
				'---',
				'description: "Agent without target"',
				'model: MAE 4.1',
				`tools: ['tool1']`,
				'argument-hint: "test hint"',
				'---',
				'Body',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			// Should validate normally as if target was vscode
			assert.deepStrictEqual(markers, [], 'Agent without target should validate as vscode');
		});

		test('name attribute validation', async () => {
			// Valid name
			{
				const content = [
					'---',
					'name: "MyAgent"',
					'description: "Test agent"',
					'target: vscode',
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.deepStrictEqual(markers, [], 'Valid name should not produce errors');
			}

			// Empty name
			{
				const content = [
					'---',
					'name: ""',
					'description: "Test agent"',
					'target: vscode',
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.strictEqual(markers.length, 1);
				assert.strictEqual(markers[0].severity, MarkerSeverity.Error);
				assert.strictEqual(markers[0].message, `The 'name' attribute must not be empty.`);
			}

			// Non-string name
			{
				const content = [
					'---',
					'name: []',
					'description: "Test agent"',
					'target: vscode',
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.strictEqual(markers.length, 1);
				assert.strictEqual(markers[0].severity, MarkerSeverity.Error);
				assert.strictEqual(markers[0].message, `The 'name' attribute must be a string.`);
			}

			// Valid name with allowed characters
			{
				const content = [
					'---',
					'name: "My_Agent-2.0 with spaces"',
					'description: "Test agent"',
					'target: vscode',
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.deepStrictEqual(markers, [], 'Name with allowed characters should be valid');
			}
		});

		test('github-copilot target requires name attribute', async () => {
			// Missing name with github-copilot target
			{
				const content = [
					'---',
					'description: "GitHub Copilot agent"',
					'target: github-copilot',
					`tools: ['shell']`,
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.strictEqual(markers.length, 0);
			}

			// Valid name with github-copilot target
			{
				const content = [
					'---',
					'name: "GitHubAgent"',
					'description: "GitHub Copilot agent"',
					'target: github-copilot',
					`tools: ['shell']`,
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.deepStrictEqual(markers, [], 'Valid github-copilot agent with name should not produce errors');
			}

			// Missing name with vscode target (should be optional)
			{
				const content = [
					'---',
					'description: "VS Code agent"',
					'target: vscode',
					`tools: ['tool1']`,
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.deepStrictEqual(markers, [], 'Name should be optional for vscode target');
			}
		});

		test('infer attribute validation', async () => {
			const deprecationMessage = `The 'infer' attribute is deprecated in favour of 'user-invocable' and 'disable-model-invocation'.`;

			// Valid infer: true (maps to 'all') - shows deprecation warning
			{
				const content = [
					'---',
					'name: "TestAgent"',
					'description: "Test agent"',
					'infer: true',
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.strictEqual(markers.length, 1, 'infer: true should produce deprecation warning');
				assert.strictEqual(markers[0].message, deprecationMessage);
				assert.strictEqual(markers[0].severity, MarkerSeverity.Error);
			}

			// Valid infer: false (maps to 'user') - shows deprecation warning
			{
				const content = [
					'---',
					'name: "TestAgent"',
					'description: "Test agent"',
					'infer: false',
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.strictEqual(markers.length, 1, 'infer: false should produce deprecation warning');
				assert.strictEqual(markers[0].message, deprecationMessage);
				assert.strictEqual(markers[0].severity, MarkerSeverity.Error);
			}

			// Invalid infer: unknown string value - shows deprecation warning (validation removed for deprecated attribute)
			{
				const content = [
					'---',
					'name: "TestAgent"',
					'description: "Test agent"',
					'infer: "yes"',
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.strictEqual(markers.length, 1, 'infer: "yes" should produce deprecation warning');
				assert.strictEqual(markers[0].message, deprecationMessage);
				assert.strictEqual(markers[0].severity, MarkerSeverity.Error);
			}

			// Missing infer attribute (should be optional)
			{
				const content = [
					'---',
					'name: "TestAgent"',
					'description: "Test agent"',
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.deepStrictEqual(markers, [], 'Missing infer attribute should be allowed');
			}
		});


		const agentsAttributeCases: [name: string, header: string[], expected: string[]][] = [
			['agents attribute must be an array', [`agents: 'myAgent'`], [`The 'agents' attribute must be an array.`]],
			['each agent name in agents attribute must be a string', [`agents: ['agent', {}]`, `tools: ['agent']`], [`Each agent name in the 'agents' attribute must be a string.`]],
		];
		for (const [name, header, expected] of agentsAttributeCases) {
			test(name, async () => {
				const content = ['---', 'description: "Test"', ...header, '---'].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.deepStrictEqual(markers.map(m => m.message), expected);
			});
		}

		test('unknown agent in agents attribute shows unnecessary hint', async () => {
			const content = [
				'---',
				'description: "Test"',
				`agents: ['UnknownAgent']`,
				`tools: ['agent']`,
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].severity, MarkerSeverity.Hint);
			assert.deepStrictEqual(markers[0].tags, [MarkerTag.Unnecessary]);
			assert.strictEqual(markers[0].message, `Unknown agent 'UnknownAgent' will be ignored. Available agents: Plan, agent.`);
		});

		test('agents attribute with non-empty value requires agent tool 1', async () => {
			const content = [
				'---',
				'description: "Test"',
				`agents: ['agent', 'Plan']`,
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(markers.map(m => m.message), [], `No warnings about agents attribute when no tools are specified`);
		});

		test('agents attribute with non-empty value requires agent tool 2', async () => {
			const content = [
				'---',
				'description: "Test"',
				`agents: ['agent', 'Plan']`,
				`tools: ['shell']`,
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(markers.map(m => m.message), [`When 'agents' and 'tools' are specified, the 'agent' tool must be included in the 'tools' attribute.`]);
		});

		test('agents attribute with non-empty value requires agent tool 3', async () => {
			const content = [
				'---',
				'description: "Test"',
				`agents: ['agent', 'Plan']`,
				`tools: ['agent']`,
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(markers.map(m => m.message), [], `No warnings about agents attribute when agent tool is in header`);
		});

		test('wildcard tools include agent tool when agents are specified', async () => {
			const content = [
				'---',
				'description: "Test"',
				`agents: ['agent', 'Plan']`,
				`tools: ['*']`,
				'---',
			].join('\n');
			assert.deepStrictEqual(await validate(content, PromptsType.agent), []);
		});

		test('agents attribute with non-empty value requires agent tool 4', async () => {
			const content = [
				'---',
				'description: "Test"',
				`agents: ['*']`,
				`tools: ['shell']`,
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(markers.map(m => m.message), [`When 'agents' and 'tools' are specified, the 'agent' tool must be included in the 'tools' attribute.`]);
		});

		test('agents attribute accepts the runSubagent tool by its full name', async () => {
			const toolService = instaService.get(ILanguageModelToolsService);
			const runSubagentTool = { id: 'runSubagent', toolReferenceName: 'runSubagent', displayName: 'Run Subagent', canBeReferencedInPrompt: true, modelDescription: 'Runs a subagent', source: ToolDataSource.Internal, inputSchema: {} } satisfies IToolData;
			disposables.add(toolService.registerToolData(runSubagentTool));
			disposables.add(toolService.agentToolSet.addTool(runSubagentTool));
			const content = [
				'---',
				'description: "Test"',
				`agents: ['agent', 'Plan']`,
				`tools: ['agent/runSubagent', 'shell']`,
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(markers.map(m => m.message), []);
		});

		test('agents attribute with empty array does not require agent tool', async () => {
			const content = [
				'---',
				'description: "Test"',
				`agents: []`,
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(markers, [], 'Empty array should not require agent tool');
		});

		test('user-invocable attribute validation', async () => {
			// Valid user-invocable: true
			{
				const content = [
					'---',
					'name: "TestAgent"',
					'description: "Test agent"',
					'user-invocable: true',
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.deepStrictEqual(markers, [], 'Valid user-invocable: true should not produce errors');
			}

			// Valid user-invocable: false
			{
				const content = [
					'---',
					'name: "TestAgent"',
					'description: "Test agent"',
					'user-invocable: false',
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.deepStrictEqual(markers, [], 'Valid user-invocable: false should not produce errors');
			}

			// Invalid user-invocable: string value
			{
				const content = [
					'---',
					'name: "TestAgent"',
					'description: "Test agent"',
					'user-invocable: "yes"',
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.strictEqual(markers.length, 1);
				assert.strictEqual(markers[0].severity, MarkerSeverity.Error);
				assert.strictEqual(markers[0].message, `The 'user-invocable' attribute must be 'true' or 'false'.`);
			}

			// Invalid user-invocable: number value
			{
				const content = [
					'---',
					'name: "TestAgent"',
					'description: "Test agent"',
					'user-invocable: 1',
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.strictEqual(markers.length, 1);
				assert.strictEqual(markers[0].severity, MarkerSeverity.Error);
				assert.strictEqual(markers[0].message, `The 'user-invocable' attribute must be 'true' or 'false'.`);
			}
		});

		test('removed user-invokable attribute is reported as unknown', async () => {
			const content = [
				'---',
				'name: "TestAgent"',
				'description: "Test agent"',
				'user-invokable: true',
				'---',
				'Body',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.strictEqual(markers.length, 1, 'user-invokable should produce exactly one diagnostic');
			assert.strictEqual(markers[0].severity, MarkerSeverity.Hint);
			assert.deepStrictEqual(markers[0].tags, [MarkerTag.Unnecessary]);
			assert.ok(markers[0].message.includes('user-invokable'), 'hint should mention the attribute name');
			assert.ok(markers[0].message.includes('not supported'), 'hint should say attribute is not supported');
		});

		test('disable-model-invocation attribute validation', async () => {
			// Valid disable-model-invocation: true
			{
				const content = [
					'---',
					'name: "TestAgent"',
					'description: "Test agent"',
					'disable-model-invocation: true',
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.deepStrictEqual(markers, [], 'Valid disable-model-invocation: true should not produce errors');
			}

			// Valid disable-model-invocation: false
			{
				const content = [
					'---',
					'name: "TestAgent"',
					'description: "Test agent"',
					'disable-model-invocation: false',
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.deepStrictEqual(markers, [], 'Valid disable-model-invocation: false should not produce errors');
			}

			// Invalid disable-model-invocation: string value
			{
				const content = [
					'---',
					'name: "TestAgent"',
					'description: "Test agent"',
					'disable-model-invocation: "yes"',
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.strictEqual(markers.length, 1);
				assert.strictEqual(markers[0].severity, MarkerSeverity.Error);
				assert.strictEqual(markers[0].message, `The 'disable-model-invocation' attribute must be 'true' or 'false'.`);
			}

			// Invalid disable-model-invocation: number value
			{
				const content = [
					'---',
					'name: "TestAgent"',
					'description: "Test agent"',
					'disable-model-invocation: 0',
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.strictEqual(markers.length, 1);
				assert.strictEqual(markers[0].severity, MarkerSeverity.Error);
				assert.strictEqual(markers[0].message, `The 'disable-model-invocation' attribute must be 'true' or 'false'.`);
			}
		});

		test('hooks - valid hook commands', async () => {
			const content = [
				'---',
				'description: "Test"',
				'hooks:',
				'  SessionStart:',
				'    - type: command',
				'      command: echo hello',
				'  PreToolUse:',
				'    - type: command',
				'      command: ./validate.sh',
				'      cwd: scripts',
				'      timeout: 30',
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(markers, []);
		});

		const hookErrorCases: [name: string, hooks: string[], expected: { severity: MarkerSeverity; message: string }[]][] = [
			['hooks - must be a map', [
				'hooks: invalid',
			], [{ severity: MarkerSeverity.Error, message: `The 'hooks' attribute must be a map of hook event types to command arrays.` }]],
			['hooks - unknown hook event type', [
				'hooks:',
				'  UnknownEvent:',
				'    - type: command',
				'      command: echo hello',
			], [{ severity: MarkerSeverity.Warning, message: `Unknown hook event type 'UnknownEvent'. Supported: SessionStart, SessionEnd, UserPromptSubmit, PreToolUse, PostToolUse, PreCompact, SubagentStart, SubagentStop, Stop, ErrorOccurred.` }]],
			['hooks - hook value must be array', [
				'hooks:',
				'  SessionStart: invalid',
			], [{ severity: MarkerSeverity.Error, message: `Hook event 'SessionStart' must have an array of command objects as its value.` }]],
			['hooks - command item must be object', [
				'hooks:',
				'  SessionStart:',
				'    - just a string',
			], [{ severity: MarkerSeverity.Error, message: `Each hook command must be an object.` }]],
			['hooks - missing type property', [
				'hooks:',
				'  SessionStart:',
				'    - command: echo hello',
			], [{ severity: MarkerSeverity.Error, message: `Hook command is missing required property 'type'.` }]],
			['hooks - type must be command', [
				'hooks:',
				'  SessionStart:',
				'    - type: script',
				'      command: echo hello',
			], [{ severity: MarkerSeverity.Error, message: `The 'type' property in a hook command must be 'command'.` }]],
			['hooks - missing command field', [
				'hooks:',
				'  SessionStart:',
				'    - type: command',
			], [{ severity: MarkerSeverity.Error, message: `Hook command must specify at least one of 'command', 'windows', 'linux', or 'osx'.` }]],
			['hooks - empty command string', [
				'hooks:',
				'  SessionStart:',
				'    - type: command',
				'      command: ""',
			], [{ severity: MarkerSeverity.Error, message: `The 'command' property in a hook command must be a non-empty string.` }]],
		];
		for (const [name, hooks, expected] of hookErrorCases) {
			test(name, async () => {
				const content = ['---', 'description: "Test"', ...hooks, '---'].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.deepStrictEqual(
					markers.map(m => ({ severity: m.severity, message: m.message })),
					expected
				);
			});
		}

		test('hooks - platform-specific commands are valid', async () => {
			const content = [
				'---',
				'description: "Test"',
				'hooks:',
				'  SessionStart:',
				'    - type: command',
				'      windows: echo hello',
				'      linux: echo hello',
				'      osx: echo hello',
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(markers, []);
		});

		test('hooks - env must be a map with string values', async () => {
			const content = [
				'---',
				'description: "Test"',
				'hooks:',
				'  SessionStart:',
				'    - type: command',
				'      command: echo hello',
				'      env: invalid',
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(
				markers.map(m => ({ severity: m.severity, message: m.message })),
				[
					{ severity: MarkerSeverity.Error, message: `The 'env' property in a hook command must be a map of string values.` },
				]
			);
		});

		test('hooks - valid env map', async () => {
			const content = [
				'---',
				'description: "Test"',
				'hooks:',
				'  SessionStart:',
				'    - type: command',
				'      command: echo hello',
				'      env:',
				'        NODE_ENV: production',
				'        DEBUG: "true"',
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(markers, []);
		});

		const hookCommandPropertyCases: [name: string, hooks: string[], expected: { severity: MarkerSeverity; message: string }[]][] = [
			['hooks - unknown property warns', [
				'hooks:',
				'  SessionStart:',
				'    - type: command',
				'      command: echo hello',
				'      unknownProp: value',
			], [{ severity: MarkerSeverity.Warning, message: `Unknown property 'unknownProp' in hook command.` }]],
			['hooks - timeout must be number', [
				'hooks:',
				'  SessionStart:',
				'    - type: command',
				'      command: echo hello',
				'      timeout: not-a-number',
			], [{ severity: MarkerSeverity.Error, message: `The 'timeout' property in a hook command must be a number.` }]],
			['hooks - cwd must be string', [
				'hooks:',
				'  SessionStart:',
				'    - type: command',
				'      command: echo hello',
				'      cwd:',
				'        - array',
			], [{ severity: MarkerSeverity.Error, message: `The 'cwd' property in a hook command must be a string.` }]],
			['hooks - multiple errors in one command', [
				'hooks:',
				'  SessionStart:',
				'    - type: script',
				'      unknownProp: value',
			], [
					{ severity: MarkerSeverity.Error, message: `The 'type' property in a hook command must be 'command'.` },
					{ severity: MarkerSeverity.Warning, message: `Unknown property 'unknownProp' in hook command.` },
					{ severity: MarkerSeverity.Error, message: `Hook command must specify at least one of 'command', 'windows', 'linux', or 'osx'.` },
				]],
		];
		for (const [name, hooks, expected] of hookCommandPropertyCases) {
			test(name, async () => {
				const content = ['---', 'description: "Test"', ...hooks, '---'].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.deepStrictEqual(
					markers.map(m => ({ severity: m.severity, message: m.message })),
					expected
				);
			});
		}

		test('hooks - nested matcher format is valid', async () => {
			const content = [
				'---',
				'description: "Test"',
				'hooks:',
				'  UserPromptSubmit:',
				'    - hooks:',
				'        - type: command',
				'          command: "echo foo"',
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent);
			assert.deepStrictEqual(markers, []);
		});

		const nestedHookCases: [name: string, hooks: string[], expected: { severity: MarkerSeverity; message: string }[]][] = [
			['hooks - nested matcher validates inner commands', [
				'hooks:',
				'  PreToolUse:',
				'    - matcher: Bash',
				'      hooks:',
				'        - type: script',
				'          command: "echo foo"',
			], [{ severity: MarkerSeverity.Error, message: `The 'type' property in a hook command must be 'command'.` }]],
			['hooks - nested matcher must be a valid regular expression', [
				'hooks:',
				'  PreToolUse:',
				'    - matcher: "["',
				'      hooks: []',
			], [{ severity: MarkerSeverity.Error, message: `The 'matcher' property in a hook must be a valid regular expression.` }]],
			['hooks - nested wildcard matcher is valid', [
				'hooks:',
				'  PreToolUse:',
				'    - matcher: "*"',
				'      hooks:',
				'        - type: command',
				'          command: "echo foo"',
				'    - matcher: " ** "',
				'      hooks:',
				'        - type: command',
				'          command: "echo bar"',
			], []],
			['hooks - nested hooks must be array', [
				'hooks:',
				'  PreToolUse:',
				'    - hooks: invalid',
			], [{ severity: MarkerSeverity.Error, message: `The 'hooks' property in a matcher must be an array of command objects.` }]],
		];
		for (const [name, hooks, expected] of nestedHookCases) {
			test(name, async () => {
				const content = ['---', 'description: "Test"', ...hooks, '---'].join('\n');
				const markers = await validate(content, PromptsType.agent);
				assert.deepStrictEqual(
					markers.map(m => ({ severity: m.severity, message: m.message })),
					expected
				);
			});
		}
	});

	suite('instructions', () => {

		test('instructions valid', async () => {
			const content = [
				'---',
				'description: "Instr"',
				'applyTo: *.ts,*.js',
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.instructions);
			assert.deepEqual(markers, []);
		});

		test('instructions invalid applyTo type', async () => {
			const content = [
				'---',
				'description: "Instr"',
				'applyTo: []',
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.instructions);
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].message, `The 'applyTo' attribute must be a string.`);
		});

		test('instructions invalid applyTo glob & unknown attribute', async () => {
			const content = [
				'---',
				'description: "Instr"',
				`applyTo: ''`, // empty -> invalid glob
				'model: mae-4', // model not allowed in instructions
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.instructions);
			assert.strictEqual(markers.length, 2);
			// Order: unknown attribute hints first (attribute iteration) then applyTo validation
			assert.strictEqual(markers[0].severity, MarkerSeverity.Hint);
			assert.deepStrictEqual(markers[0].tags, [MarkerTag.Unnecessary]);
			assert.ok(markers[0].message.startsWith(`Attribute 'model' is not supported in instructions files.`));
			assert.strictEqual(markers[1].message, `The 'applyTo' attribute must be a valid glob pattern.`);
		});

		test('invalid header structure (YAML array)', async () => {
			const content = [
				'---',
				'- item1',
				'---',
				'Body',
			].join('\n');
			const markers = await validate(content, PromptsType.instructions);
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].message, 'Invalid header, expecting <key: value> pairs');
		});

		test('name attribute validation in instructions', async () => {
			// Valid name
			{
				const content = [
					'---',
					'name: "MyInstructions"',
					'description: "Test instructions"',
					'applyTo: "**/*.ts"',
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.instructions);
				assert.deepStrictEqual(markers, [], 'Valid name should not produce errors');
			}

			// Empty name
			{
				const content = [
					'---',
					'name: ""',
					'description: "Test instructions"',
					'applyTo: "**/*.ts"',
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.instructions);
				assert.strictEqual(markers.length, 1);
				assert.strictEqual(markers[0].severity, MarkerSeverity.Error);
				assert.strictEqual(markers[0].message, `The 'name' attribute must not be empty.`);
			}
		});
	});

	suite('prompts', () => {

		test('prompt valid with agent mode (default) and tools and a BYO model', async () => {
			// mode omitted -> defaults to Agent; tools+model should validate; model MAE 4 is agent capable
			const content = [
				'---',
				'description: "Prompt with tools"',
				'model: MAE 4.1',
				`tools: ['tool1','tool2']`,
				'---',
				'Body'
			].join('\n');
			const markers = await validate(content, PromptsType.prompt);
			assert.deepStrictEqual(markers, []);
		});

		test('prompt model not suited for agent mode', async () => {
			// MAE 3.5 Turbo lacks agentMode capability -> warning when used in agent (default)
			const content = [
				'---',
				'description: "Prompt with unsuitable model"',
				'model: MAE 3.5 Turbo',
				'---',
				'Body'
			].join('\n');
			const markers = await validate(content, PromptsType.prompt);
			assert.strictEqual(markers.length, 1, 'Expected one warning about unsuitable model');
			assert.strictEqual(markers[0].severity, MarkerSeverity.Warning);
			assert.strictEqual(markers[0].message, `Model 'MAE 3.5 Turbo' is not suited for agent mode.`);
		});

		test('prompt with custom agent BeastMode and tools', async () => {
			// Explicit custom agent should be recognized; BeastMode kind comes from setup; ensure tools accepted
			const content = [
				'---',
				'description: "Prompt custom mode"',
				'agent: BeastMode',
				`tools: ['tool1']`,
				'---',
				'Body'
			].join('\n');
			const markers = await validate(content, PromptsType.prompt);
			assert.deepStrictEqual(markers, []);
		});

		const customModeCases: [name: string, attribute: string, expected: string[]][] = [
			['prompt with custom mode BeastMode and tools', `tools: ['tool1']`, [`The 'mode' attribute has been deprecated. Please rename it to 'agent'.`]],
			['prompt with custom mode an agent', `agent: agent`, [`The 'mode' attribute has been deprecated. The 'agent' attribute is used instead.`]],
		];
		for (const [name, attribute, expected] of customModeCases) {
			test(name, async () => {
				// Explicit custom mode should be recognized; BeastMode kind comes from setup; ensure tools accepted
				const content = [
					'---',
					'description: "Prompt custom mode"',
					'mode: BeastMode',
					attribute,
					'---',
					'Body'
				].join('\n');
				const markers = await validate(content, PromptsType.prompt);
				assert.strictEqual(markers.length, 1);
				assert.deepStrictEqual(markers.map(m => m.message), expected);
			});
		}

		test('prompt with unknown agent Ask', async () => {
			const content = [
				'---',
				'description: "Prompt unknown agent Ask"',
				'agent: Ask',
				`tools: ['tool1','tool2']`,
				'---',
				'Body'
			].join('\n');
			const markers = await validate(content, PromptsType.prompt);
			assert.strictEqual(markers.length, 1, 'Expected one warning about tools in non-agent mode');
			assert.strictEqual(markers[0].severity, MarkerSeverity.Warning);
			assert.strictEqual(markers[0].message, `Unknown agent 'Ask'. Available agents: agent, ask, edit, BeastMode.`);
		});

		test('prompt with agent edit', async () => {
			const content = [
				'---',
				'description: "Prompt edit mode with tool"',
				'agent: edit',
				`tools: ['tool1']`,
				'---',
				'Body'
			].join('\n');
			const markers = await validate(content, PromptsType.prompt);
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].severity, MarkerSeverity.Warning);
			assert.strictEqual(markers[0].message, `The 'tools' attribute is only supported when using agents. Attribute will be ignored.`);
		});

		test('name attribute validation in prompts', async () => {
			// Valid name
			{
				const content = [
					'---',
					'name: "MyPrompt"',
					'description: "Test prompt"',
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.prompt);
				assert.deepStrictEqual(markers, [], 'Valid name should not produce errors');
			}

			// Empty name
			{
				const content = [
					'---',
					'name: ""',
					'description: "Test prompt"',
					'---',
					'Body',
				].join('\n');
				const markers = await validate(content, PromptsType.prompt);
				assert.strictEqual(markers.length, 1);
				assert.strictEqual(markers[0].severity, MarkerSeverity.Error);
				assert.strictEqual(markers[0].message, `The 'name' attribute must not be empty.`);
			}
		});
	});

	suite('body', () => {
		test('body with existing file references and known tools has no markers', async () => {
			const content = [
				'---',
				'description: "Refs"',
				'---',
				'Here is a #file:./reference1.md and a markdown [reference](./reference2.md) plus variables #tool1 and #tool2',
				'User home references also work: #file:~/work/vscode/ and [home reference](~/work/vscode/).'
			].join('\n');
			const markers = await validate(content, PromptsType.prompt);
			assert.deepStrictEqual(markers, [], 'Expected no validation issues');
		});

		test('body with missing file references reports warnings', async () => {
			const content = [
				'---',
				'description: "Missing Refs"',
				'---',
				'Here is a #file:./missing1.md and a markdown [missing link](./missing2.md).'
			].join('\n');
			const markers = await validate(content, PromptsType.prompt);
			const messages = markers.map(m => m.message).sort();
			assert.deepStrictEqual(messages, [
				`File './missing1.md' not found at '/missing1.md'.`,
				`File './missing2.md' not found at '/missing2.md'.`
			]);
		});

		test('body with http link', async () => {
			const content = [
				'---',
				'description: "HTTP Link"',
				'---',
				'Here is a [http link](http://example.com).'
			].join('\n');
			const markers = await validate(content, PromptsType.prompt);
			assert.deepStrictEqual(markers, [], 'Expected no validation issues');
		});

		test('body with fragment-only anchor link', async () => {
			const content = [
				'---',
				'description: "Fragment-Only Links"',
				'---',
				'See [Details](#details) for more info.',
				'See [Section](#section-name) and [Another](#another).',
			].join('\n');
			const markers = await validate(content, PromptsType.prompt);
			assert.deepStrictEqual(markers, [], 'Expected no validation issues for fragment-only anchor links');
		});

		test('body with fragment-only link containing #tool:', async () => {
			const content = [
				'---',
				'description: "Fragment-Only Tool Links"',
				'---',
				'Use [tool](#tool:myTool) to do something.',
				'See [file](#file:somefile) for actual file.',
			].join('\n');
			const markers = await validate(content, PromptsType.prompt);
			// fragment-only #tool: links should not be treated as variable references
			// fragment-only #file: links should not be treated as file references
			assert.deepStrictEqual(markers, [], 'Expected no validation issues for fragment-only tool/file links');
		});

		test('body with mixed link types', async () => {
			const nonExistingRef = existingRef1.with({ path: '/nonexisting' });
			const content = [
				'---',
				'description: "Mixed Links"',
				'---',
				`Here is a [url link](${existingRef1.toString()}).`,
				'See [Details](#details) for more info.',
				`Here is a [url link](${nonExistingRef.toString()}).`
			].join('\n');
			const markers = await validate(content, PromptsType.prompt);
			const messages = markers.map(m => m.message).sort();
			assert.deepStrictEqual(messages, [
				`File 'myFs://test/nonexisting' not found at '/nonexisting'.`,
			]);
		});

		test('body with url link', async () => {
			const nonExistingRef = existingRef1.with({ path: '/nonexisting' });
			const content = [
				'---',
				'description: "URL Links"',
				'---',
				`Here is a [url link](${existingRef1.toString()}).`,
				`Here is a [url link](${nonExistingRef.toString()}).`
			].join('\n');
			const markers = await validate(content, PromptsType.prompt);
			const messages = markers.map(m => m.message).sort();
			assert.deepStrictEqual(messages, [
				`File 'myFs://test/nonexisting' not found at '/nonexisting'.`,
			]);
		});

		test('body with unknown tool variable reference is an unnecessary hint', async () => {
			const content = [
				'---',
				'description: "Unknown tool var"',
				'---',
				'This line references known #tool:tool1 and unknown #tool:toolX'
			].join('\n');
			const markers = await validate(content, PromptsType.prompt);
			assert.strictEqual(markers.length, 1, 'Expected one diagnostic for unknown tool variable');
			assert.strictEqual(markers[0].severity, MarkerSeverity.Hint);
			assert.deepStrictEqual(markers[0].tags, [MarkerTag.Unnecessary]);
			assert.strictEqual(markers[0].message, `Unknown tool or toolset 'toolX'.`);
		});

		test('body with tool not present in tools list', async () => {
			const content = [
				'---',
				'tools: []',
				'---',
				'I need',
				'#tool:ms-azuretools.vscode-azure-github-copilot/azure_recommend_custom_modes',
				'#tool:github.vscode-pull-request-github/suggest-fix',
				'#tool:openSimpleBrowser',
			].join('\n');
			const markers = await validate(content, PromptsType.prompt);
			const actual = markers.sort((a, b) => a.startLineNumber - b.startLineNumber).map(m => ({ message: m.message, startColumn: m.startColumn, endColumn: m.endColumn }));
			assert.deepEqual(actual, [
				{ message: `Unknown extension tool 'ms-azuretools.vscode-azure-github-copilot/azure_recommend_custom_modes'. It is likely to be a missing extension, please ensure it is installed and enabled.`, startColumn: 7, endColumn: 77 },
				{ message: `Tool or toolset 'github.vscode-pull-request-github/suggest-fix' also needs to be enabled in the header.`, startColumn: 7, endColumn: 52 },
				{ message: `Tool or toolset 'openSimpleBrowser' has been renamed, use 'vscode/openIntegratedBrowser' instead.`, startColumn: 7, endColumn: 24 },
			]);
		});

	});

	suite('skills', () => {

		test('skill name matches folder name', async () => {
			const content = [
				'---',
				'name: my-skill',
				'description: Test Skill',
				'---',
				'This is a skill.'
			].join('\n');
			const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
			assert.deepStrictEqual(markers, [], 'Expected no validation issues when name matches folder');
		});

		test('skill name does not match folder name', async () => {
			const content = [
				'---',
				'name: different-name',
				'description: Test Skill',
				'---',
				'This is a skill.'
			].join('\n');
			const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].severity, MarkerSeverity.Warning);
			assert.strictEqual(markers[0].message, `The skill name 'different-name' should match the folder name 'my-skill'.`);
		});

		test('skill without name attribute should warn', async () => {
			const content = [
				'---',
				'description: Test Skill',
				'---',
				'This is a skill without a name.'
			].join('\n');
			const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].severity, MarkerSeverity.Warning);
			assert.strictEqual(markers[0].message, 'Skill should provide a name.');
		});

		test('skill without frontmatter should not warn about missing name or description', async () => {
			const content = 'This is a skill without any frontmatter.';
			const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
			assert.deepStrictEqual(markers, []);
		});

		test('skill with empty name should error', async () => {
			const content = [
				'---',
				'name: ""',
				'description: Test Skill',
				'---',
				'This is a skill.'
			].join('\n');
			const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].severity, MarkerSeverity.Error);
			assert.strictEqual(markers[0].message, `The 'name' attribute must not be empty.`);
		});

		test('skill without description attribute should warn', async () => {
			const content = [
				'---',
				'name: my-skill',
				'---',
				'This is a skill without a description.'
			].join('\n');
			const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].severity, MarkerSeverity.Warning);
			assert.strictEqual(markers[0].message, 'Skill should provide a description.');
		});

		const descriptionRequiredCases: [name: string, attribute: string, messagePart: string][] = [
			['skill without description but with user-invocable false should error on that attribute', 'user-invocable: false', 'description is required when user-invocable is false'],
			['skill without description but with disable-model-invocation false should error on that attribute', 'disable-model-invocation: false', 'description is required when model invocation is enabled'],
		];
		for (const [name, attribute, messagePart] of descriptionRequiredCases) {
			test(name, async () => {
				const content = [
					'---',
					'name: my-skill',
					attribute,
					'---',
					'This is a skill.'
				].join('\n');
				const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
				assert.strictEqual(markers.length, 2);
				assert.strictEqual(markers[0].severity, MarkerSeverity.Warning);
				assert.strictEqual(markers[0].message, 'Skill should provide a description.');
				assert.strictEqual(markers[1].severity, MarkerSeverity.Error);
				assert.ok(markers[1].message.includes(messagePart));
			});
		}

		test('skill with empty description should error', async () => {
			const content = [
				'---',
				'name: my-skill',
				'description: ""',
				'---',
				'This is a skill.'
			].join('\n');
			const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].severity, MarkerSeverity.Error);
			assert.strictEqual(markers[0].message, `The 'description' attribute should not be empty.`);
		});


		test('skill name with invalid characters should error', async () => {
			const content = [
				'---',
				'name: My Skill',
				'description: Test Skill',
				'---',
				'This is a skill.'
			].join('\n');
			const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
			assert.ok(markers.some(m => m.severity === MarkerSeverity.Error && m.message === 'Skill name may only contain lowercase letters, numbers, and hyphens.'));
		});

		test('skill name with whitespace trimmed matches folder name', async () => {
			const content = [
				'---',
				'name: "  my-skill  "',
				'description: Test Skill',
				'---',
				'This is a skill.'
			].join('\n');
			const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
			assert.deepStrictEqual(markers, [], 'Expected no validation issues when trimmed name matches folder');
		});

		test('skill name validation with different folder depths', async () => {
			// Test with deeper path structure
			{
				const content = [
					'---',
					'name: advanced-skill',
					'description: Test Skill',
					'---',
					'This is a skill.'
				].join('\n');
				const markers = await validate(content, PromptsType.skill, URI.parse('file:///home/user/.github/skills/advanced-skill/SKILL.md'));
				assert.deepStrictEqual(markers, [], 'Expected no issues for deeper path when name matches');
			}

			// Test with mismatch in deeper path
			{
				const content = [
					'---',
					'name: wrong-name',
					'description: Test Skill',
					'---',
					'This is a skill.'
				].join('\n');
				const markers = await validate(content, PromptsType.skill, URI.parse('file:///home/user/.github/skills/correct-folder/SKILL.md'));
				assert.strictEqual(markers.length, 1);
				assert.strictEqual(markers[0].message, `The skill name 'wrong-name' should match the folder name 'correct-folder'.`);
			}
		});

		test('skill name validation with special characters in folder', async () => {
			const content = [
				'---',
				'name: my_special-skill.v2',
				'description: Test Skill',
				'---',
				'This is a skill.'
			].join('\n');
			const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my_special-skill.v2/SKILL.md'));
			assert.ok(markers.some(m => m.severity === MarkerSeverity.Error && m.message === 'Skill name may only contain lowercase letters, numbers, and hyphens.'), 'Expected error for invalid characters in skill name');
		});

		test('skill with non-string name type does not validate folder match', async () => {
			const content = [
				'---',
				'name: []',
				'description: Test Skill',
				'---',
				'This is a skill.'
			].join('\n');
			const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
			// Should get error for non-string name type, but no folder mismatch warning
			assert.ok(markers.some(m => m.message.includes('must be a string')), 'Expected error for non-string name');
			assert.ok(!markers.some(m => m.message.includes('should match the folder name')), 'Should not warn about folder mismatch for non-string name');
		});

		test('skill folder name validation only for skill type', async () => {
			// Verify that folder name validation doesn't run for non-skill prompt types
			const content = [
				'---',
				'name: different-name',
				'description: Test Agent',
				'---',
				'This is an agent.'
			].join('\n');
			const markers = await validate(content, PromptsType.agent, URI.parse('file:///.github/agents/my-agent/AGENT.md'));
			// Should not get folder name mismatch warning for agents
			assert.ok(!markers.some(m => m.message.includes('should match the folder name')), 'Should not validate folder names for agents');
		});

		test('skill with unknown attributes shows unnecessary hints', async () => {
			const content = [
				'---',
				'name: my-skill',
				'description: Test Skill',
				'unknownAttr: value',
				'anotherUnknown: 123',
				'---',
				'This is a skill.'
			].join('\n');
			const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
			assert.strictEqual(markers.length, 2);
			assert.ok(markers.every(m => m.severity === MarkerSeverity.Hint));
			assert.ok(markers.every(m => JSON.stringify(m.tags) === JSON.stringify([MarkerTag.Unnecessary])));
			assert.ok(markers.some(m => m.message.includes('unknownAttr')));
			assert.ok(markers.some(m => m.message.includes('anotherUnknown')));
			assert.ok(markers.every(m => m.message.includes('Supported: ')));
		});

		test('skill with user-invocable: false is valid', async () => {
			const content = [
				'---',
				'name: my-skill',
				'description: Background knowledge skill',
				'user-invocable: false',
				'---',
				'This skill provides background context.'
			].join('\n');
			const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
			assert.deepStrictEqual(markers, [], 'user-invocable: false should be valid for skills');
		});

		test('skill with user-invocable: true is valid', async () => {
			const content = [
				'---',
				'name: my-skill',
				'description: User-accessible skill',
				'user-invocable: true',
				'---',
				'This skill can be invoked by users.'
			].join('\n');
			const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
			assert.deepStrictEqual(markers, [], 'user-invocable: true should be valid for skills');
		});

		test('skill with invalid user-invocable value shows error', async () => {
			// String value instead of boolean
			{
				const content = [
					'---',
					'name: my-skill',
					'description: Test Skill',
					'user-invocable: "false"',
					'---',
					'Body'
				].join('\n');
				const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
				assert.strictEqual(markers.length, 1);
				assert.strictEqual(markers[0].severity, MarkerSeverity.Error);
				assert.strictEqual(markers[0].message, `The 'user-invocable' attribute must be 'true' or 'false'.`);
			}

			// Number value instead of boolean
			{
				const content = [
					'---',
					'name: my-skill',
					'description: Test Skill',
					'user-invocable: 0',
					'---',
					'Body'
				].join('\n');
				const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
				assert.strictEqual(markers.length, 1);
				assert.strictEqual(markers[0].severity, MarkerSeverity.Error);
				assert.strictEqual(markers[0].message, `The 'user-invocable' attribute must be 'true' or 'false'.`);
			}
		});

		test('skill with disable-model-invocation: true is valid', async () => {
			const content = [
				'---',
				'name: my-skill',
				'description: Manual-only skill',
				'disable-model-invocation: true',
				'---',
				'This skill must be triggered manually with /name.'
			].join('\n');
			const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
			assert.deepStrictEqual(markers, [], 'disable-model-invocation: true should be valid for skills');
		});

		test('skill with disable-model-invocation: false is valid', async () => {
			const content = [
				'---',
				'name: my-skill',
				'description: Auto-loadable skill',
				'disable-model-invocation: false',
				'---',
				'This skill can be loaded automatically by the agent.'
			].join('\n');
			const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
			assert.deepStrictEqual(markers, [], 'disable-model-invocation: false should be valid for skills');
		});

		test('skill with invalid disable-model-invocation value shows error', async () => {
			// String value instead of boolean
			{
				const content = [
					'---',
					'name: my-skill',
					'description: Test Skill',
					'disable-model-invocation: "true"',
					'---',
					'Body'
				].join('\n');
				const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
				assert.strictEqual(markers.length, 1);
				assert.strictEqual(markers[0].severity, MarkerSeverity.Error);
				assert.strictEqual(markers[0].message, `The 'disable-model-invocation' attribute must be 'true' or 'false'.`);
			}

			// Number value instead of boolean
			{
				const content = [
					'---',
					'name: my-skill',
					'description: Test Skill',
					'disable-model-invocation: 1',
					'---',
					'Body'
				].join('\n');
				const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
				assert.strictEqual(markers.length, 1);
				assert.strictEqual(markers[0].severity, MarkerSeverity.Error);
				assert.strictEqual(markers[0].message, `The 'disable-model-invocation' attribute must be 'true' or 'false'.`);
			}
		});

		test('skill with argument-hint is valid', async () => {
			const content = [
				'---',
				'name: my-skill',
				'description: Skill with argument hint',
				'argument-hint: "[issue-number]"',
				'---',
				'This skill expects an issue number.'
			].join('\n');
			const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
			assert.deepStrictEqual(markers, [], 'argument-hint should be valid for skills');
		});

		const argumentHintCases: [name: string, argumentHint: string, severity: MarkerSeverity, message: string][] = [
			['skill with empty argument-hint shows warning', 'argument-hint: ""', MarkerSeverity.Warning, `The 'argument-hint' attribute should not be empty.`],
			['skill with non-string argument-hint shows error', 'argument-hint: []', MarkerSeverity.Error, `The 'argument-hint' attribute must be a string.`],
		];
		for (const [name, argumentHint, severity, message] of argumentHintCases) {
			test(name, async () => {
				const content = [
					'---',
					'name: my-skill',
					'description: Test Skill',
					argumentHint,
					'---',
					'Body'
				].join('\n');
				const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
				assert.strictEqual(markers.length, 1);
				assert.strictEqual(markers[0].severity, severity);
				assert.strictEqual(markers[0].message, message);
			});
		}

		test('skill with all visibility attributes combined is valid', async () => {
			const content = [
				'---',
				'name: my-skill',
				'description: Complex visibility skill',
				'user-invocable: false',
				'disable-model-invocation: true',
				'argument-hint: "[optional-arg]"',
				'---',
				'This skill has complex visibility settings.'
			].join('\n');
			const markers = await validate(content, PromptsType.skill, URI.parse('file:///.github/skills/my-skill/SKILL.md'));
			assert.deepStrictEqual(markers, [], 'All visibility attributes combined should be valid');
		});

	});

	suite('claude rules', () => {

		// Helper URI for Claude rules — file must be under .claude/rules/ for target detection
		const claudeRulesUri = URI.parse('myFs://test/.claude/rules/my-rule.md');

		test('valid claude rules with paths attribute', async () => {
			const content = [
				'---',
				'description: "TypeScript rules"',
				`paths: ['**/*.ts', '**/*.tsx']`,
				'---',
				'Always use strict mode.',
			].join('\n');
			const markers = await validate(content, PromptsType.instructions, claudeRulesUri);
			assert.deepStrictEqual(markers, []);
		});

		test('valid claude rules without paths attribute', async () => {
			const content = [
				'---',
				'description: "General rules"',
				'---',
				'Follow coding guidelines.',
			].join('\n');
			const markers = await validate(content, PromptsType.instructions, claudeRulesUri);
			assert.deepStrictEqual(markers, []);
		});

		test('claude rules paths must be an array', async () => {
			const content = [
				'---',
				'description: "Rules"',
				'paths: "**/*.ts"',
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.instructions, claudeRulesUri);
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].severity, MarkerSeverity.Error);
			assert.strictEqual(markers[0].message, `The 'paths' attribute must be an array of glob patterns.`);
		});

		test('claude rules with unknown attribute shows unnecessary hint', async () => {
			const content = [
				'---',
				'description: "Rules"',
				'applyTo: "**/*.ts"',
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.instructions, claudeRulesUri);
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].severity, MarkerSeverity.Hint);
			assert.deepStrictEqual(markers[0].tags, [MarkerTag.Unnecessary]);
			assert.ok(markers[0].message.includes(`Attribute 'applyTo' is not supported in rules files by VS Code agents.`));
		});

		test('claude rules with multiple validation errors', async () => {
			const content = [
				'---',
				'description: ""',
				`paths: ['', 123]`,
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.instructions, claudeRulesUri);
			assert.deepStrictEqual(
				markers.map(m => ({ severity: m.severity, message: m.message })),
				[
					{ severity: MarkerSeverity.Error, message: `The 'description' attribute should not be empty.` },
					{ severity: MarkerSeverity.Error, message: `Path entries must be non-empty glob patterns.` },
				]
			);
		});

		test('claude rules in subdirectory', async () => {
			const subDirUri = URI.parse('myFs://test/.claude/rules/sub/deep-rule.md');
			const content = [
				'---',
				'description: "Nested rules"',
				`paths: ['src/**/*.ts']`,
				'---',
				'Nested rule content.',
			].join('\n');
			const markers = await validate(content, PromptsType.instructions, subDirUri);
			assert.deepStrictEqual(markers, []);
		});
	});

	suite('claude agents', () => {

		// Helper URI for Claude agents — file must be under .claude/agents/ for target detection
		const claudeAgentUri = URI.parse('myFs://test/.claude/agents/test.agent.md');

		test('valid Claude agent with all common attributes', async () => {
			const content = [
				'---',
				'name: security-reviewer',
				'description: Reviews code for security vulnerabilities',
				`tools: ['Edit', 'Grep', 'AskUserQuestion', 'WebFetch']`,
				'model: opus',
				'permissionMode: delegate',
				'---',
				'You are a senior security engineer.',
			].join('\n');
			const markers = await validate(content, PromptsType.agent, claudeAgentUri);
			assert.deepStrictEqual(markers, []);
		});

		test('valid Claude agent with minimal attributes', async () => {
			const content = [
				'---',
				'name: helper',
				'description: A simple helper agent',
				'---',
				'You help with tasks.',
			].join('\n');
			const markers = await validate(content, PromptsType.agent, claudeAgentUri);
			assert.deepStrictEqual(markers, []);
		});

		test('Claude agent with valid model values', async () => {
			// Each known Claude model should be valid
			for (const modelName of ['sonnet', 'opus', 'haiku', 'inherit']) {
				const content = [
					'---',
					'name: test-agent',
					'description: Test',
					`model: ${modelName}`,
					'---',
				].join('\n');
				const markers = await validate(content, PromptsType.agent, claudeAgentUri);
				assert.deepStrictEqual(markers, [], `Model '${modelName}' should be valid`);
			}
		});

		const modelValueErrorCases: [name: string, model: string, severity: MarkerSeverity, message: string][] = [
			['Claude agent with unknown model value', 'model: gpt-4', MarkerSeverity.Warning, `Unknown value 'gpt-4', valid: sonnet, opus, haiku, inherit.`],
			['Claude agent with non-string model value', 'model: []', MarkerSeverity.Error, `The 'model' attribute must be a string.`],
		];
		for (const [name, model, severity, message] of modelValueErrorCases) {
			test(name, async () => {
				const content = [
					'---',
					'name: test-agent',
					'description: Test',
					model,
					'---',
				].join('\n');
				const markers = await validate(content, PromptsType.agent, claudeAgentUri);
				assert.strictEqual(markers.length, 1);
				assert.strictEqual(markers[0].severity, severity);
				assert.strictEqual(markers[0].message, message);
			});
		}

		test('Claude agent with valid permissionMode values', async () => {
			for (const mode of ['default', 'acceptEdits', 'plan', 'delegate', 'dontAsk', 'bypassPermissions']) {
				const content = [
					'---',
					'name: test-agent',
					'description: Test',
					`permissionMode: ${mode}`,
					'---',
				].join('\n');
				const markers = await validate(content, PromptsType.agent, claudeAgentUri);
				assert.deepStrictEqual(markers, [], `permissionMode '${mode}' should be valid`);
			}
		});

		test('Claude agent with unknown permissionMode value', async () => {
			const content = [
				'---',
				'name: test-agent',
				'description: Test',
				'model: sonnet',
				'permissionMode: allowAll',
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent, claudeAgentUri);
			assert.strictEqual(markers.length, 1);
			assert.strictEqual(markers[0].severity, MarkerSeverity.Warning);
			assert.strictEqual(markers[0].message, `Unknown value 'allowAll', valid: default, acceptEdits, plan, delegate, dontAsk, bypassPermissions.`);
		});

		test('Claude agent with valid memory values', async () => {
			for (const mem of ['user', 'project', 'local']) {
				const content = [
					'---',
					'name: test-agent',
					'description: Test',
					`memory: ${mem}`,
					'---',
				].join('\n');
				const markers = await validate(content, PromptsType.agent, claudeAgentUri);
				assert.deepStrictEqual(markers, [], `memory '${mem}' should be valid`);
			}
		});

		const attributeErrorCases: [name: string, header: string[], severity: MarkerSeverity, message: string][] = [
			['Claude agent with unknown memory value', [
				'name: test-agent',
				'description: Test',
				'model: sonnet',
				'permissionMode: default',
				'memory: global',
			], MarkerSeverity.Warning, `Unknown value 'global', valid: user, project, local.`],
			['Claude agent with empty name shows error', [
				'name: ""',
				'description: Test',
			], MarkerSeverity.Error, `The 'name' attribute must not be empty.`],
			['Claude agent with empty description shows error', [
				'name: test-agent',
				'description: ""',
			], MarkerSeverity.Error, `The 'description' attribute should not be empty.`],
		];
		for (const [name, header, severity, message] of attributeErrorCases) {
			test(name, async () => {
				const content = ['---', ...header, '---'].join('\n');
				const markers = await validate(content, PromptsType.agent, claudeAgentUri);
				assert.strictEqual(markers.length, 1);
				assert.strictEqual(markers[0].severity, severity);
				assert.strictEqual(markers[0].message, message);
			});
		}

		const ignoredByClaudeCases: [name: string, header: string[], message: string][] = [
			// Claude target ignores unknown attributes since we don't have a full list
			['Claude agent with unknown attributes does not warn', [
				'name: test-agent',
				'description: Test',
				'customAttribute: someValue',
				'anotherCustom: 123',
			], 'Unknown attributes should be silently ignored for Claude agents'],
			// Claude tool names (Edit, Grep, etc.) don't exist in VS Code's tool registry
			// but should not produce warnings for Claude target
			['Claude agent tools are not validated against VS Code tool registry', [
				'name: test-agent',
				'description: Test',
				`tools: ['Edit', 'Grep', 'UnknownClaudeTool', 'WebFetch']`,
			], 'Claude tools should not be validated against VS Code registry'],
			['Claude agent with comma-separated tools string', [
				'name: security-reviewer',
				'description: Reviews code',
				'tools: Edit, Grep, AskUserQuestion, WebFetch',
			], 'Comma-separated tools string should be valid for Claude'],
		];
		for (const [name, header, message] of ignoredByClaudeCases) {
			test(name, async () => {
				const content = ['---', ...header, '---'].join('\n');
				const markers = await validate(content, PromptsType.agent, claudeAgentUri);
				assert.deepStrictEqual(markers, [], message);
			});
		}

		test('Claude agent does not validate handoffs or agents attributes', async () => {
			// handoffs and agents are VS Code-specific; they shouldn't be validated for Claude
			const content = [
				'---',
				'name: test-agent',
				'description: Test',
				'model: opus',
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent, claudeAgentUri);
			assert.deepStrictEqual(markers, []);
		});

		test('Claude agent full realistic example', async () => {
			const content = [
				'---',
				'name: security-reviewer',
				'description: Reviews code for security vulnerabilities',
				`tools: ['Edit', 'Grep', 'AskUserQuestion', 'WebFetch']`,
				'model: opus',
				'permissionMode: delegate',
				'memory: project',
				'---',
				'You are a senior security engineer.',
				'Review the code for common vulnerabilities.',
			].join('\n');
			const markers = await validate(content, PromptsType.agent, claudeAgentUri);
			assert.deepStrictEqual(markers, []);
		});

		test('Claude agent with multiple validation errors', async () => {
			const content = [
				'---',
				'name: ""',
				'description: ""',
				'model: unknown-model',
				'permissionMode: invalid-mode',
				'---',
			].join('\n');
			const markers = await validate(content, PromptsType.agent, claudeAgentUri);
			assert.deepStrictEqual(
				markers.map(m => ({ severity: m.severity, message: m.message })),
				[
					{ severity: MarkerSeverity.Error, message: `The 'name' attribute must not be empty.` },
					{ severity: MarkerSeverity.Error, message: `The 'description' attribute should not be empty.` },
					{ severity: MarkerSeverity.Warning, message: `Unknown value 'unknown-model', valid: sonnet, opus, haiku, inherit.` },
					{ severity: MarkerSeverity.Warning, message: `Unknown value 'invalid-mode', valid: default, acceptEdits, plan, delegate, dontAsk, bypassPermissions.` },
				]
			);
		});
	});

});

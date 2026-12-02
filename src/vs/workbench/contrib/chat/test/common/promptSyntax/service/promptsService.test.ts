/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { DeferredPromise, timeout } from '../../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import { match } from '../../../../../../../base/common/glob.js';
import { toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { ResourceSet } from '../../../../../../../base/common/map.js';
import { Schemas } from '../../../../../../../base/common/network.js';
import { ISettableObservable, observableValue } from '../../../../../../../base/common/observable.js';
import { basename, isEqual, isEqualOrParent, relativePath } from '../../../../../../../base/common/resources.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { Range } from '../../../../../../../editor/common/core/range.js';
import { ILanguageService } from '../../../../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../../../../editor/common/services/model.js';
import { ModelService } from '../../../../../../../editor/common/services/modelService.js';
import { IConfigurationChangeEvent, IConfigurationOverrides, IConfigurationService, IConfigurationValue } from '../../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ExtensionIdentifier, IChatFileContribution, IExtensionDescription, TargetPlatform } from '../../../../../../../platform/extensions/common/extensions.js';
import { IFileContent, IFileService, IReadFileOptions } from '../../../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { TestInstantiationService } from '../../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILabelService } from '../../../../../../../platform/label/common/label.js';
import { ILogService, NullLogService } from '../../../../../../../platform/log/common/log.js';
import { ITelemetryService } from '../../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IWorkspaceContextService } from '../../../../../../../platform/workspace/common/workspace.js';
import { testWorkspace } from '../../../../../../../platform/workspace/test/common/testWorkspace.js';
import { IWorkbenchEnvironmentService } from '../../../../../../services/environment/common/environmentService.js';
import { IFilesConfigurationService } from '../../../../../../services/filesConfiguration/common/filesConfigurationService.js';
import { IUserDataProfileService } from '../../../../../../services/userDataProfile/common/userDataProfile.js';
import { toUserDataProfile } from '../../../../../../../platform/userDataProfile/common/userDataProfile.js';
import { TestContextService, TestUserDataProfileService, TestWorkspaceTrustManagementService } from '../../../../../../test/common/workbenchTestServices.js';
import { ChatRequestVariableSet, isPromptFileVariableEntry, toFileVariableEntry } from '../../../../common/attachments/chatVariableEntries.js';
import { ComputeAutomaticInstructions, newInstructionsCollectionEvent, newInstructionsCollectionDebugInfo } from '../../../../common/promptSyntax/computeAutomaticInstructions.js';
import { IChatSessionsService } from '../../../../common/chatSessionsService.js';
import { MockChatSessionsService } from '../../mockChatSessionsService.js';
import { PromptsConfig } from '../../../../common/promptSyntax/config/config.js';
import { AGENTS_SOURCE_FOLDER, CLAUDE_CONFIG_FOLDER, HOOKS_SOURCE_FOLDER, INSTRUCTION_FILE_EXTENSION, INSTRUCTIONS_DEFAULT_SOURCE_FOLDER, LEGACY_MODE_DEFAULT_SOURCE_FOLDER, PROMPT_DEFAULT_SOURCE_FOLDER, PROMPT_FILE_EXTENSION } from '../../../../common/promptSyntax/config/promptFileLocations.js';
import { INSTRUCTIONS_LANGUAGE_ID, PROMPT_LANGUAGE_ID, PromptFileSource, PromptsType, Target } from '../../../../common/promptSyntax/promptTypes.js';
import { IAgentDiscoveryResult, IAgentSource, ICustomAgent, IPromptFileContext, IPromptPath, IPromptsService, PromptsStorage } from '../../../../common/promptSyntax/service/promptsService.js';
import { ChatExtensionCustomizationsService } from '../../../../common/promptSyntax/service/chatExtensionCustomizationsServiceImpl.js';
import { IChatExtensionCustomizationsService } from '../../../../common/promptSyntax/service/chatExtensionCustomizationsService.js';
import { IAgenticSkillsService, NullAgenticSkillsService } from '../../../../common/promptSyntax/service/agenticSkillsService.js';
import { readDisabledPromptFiles, storeDisabledPromptFiles } from '../../../../common/promptSyntax/service/disabledPromptFilesStorage.js';
import { PromptsService } from '../../../../common/promptSyntax/service/promptsServiceImpl.js';
import { mockFiles } from '../testUtils/mockFilesystem.js';
import { InMemoryStorageService, IStorageService } from '../../../../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../../../../services/path/common/pathService.js';
import { IFileMatch, IFileQuery, ISearchService } from '../../../../../../services/search/common/search.js';
import { IExtensionService } from '../../../../../../services/extensions/common/extensions.js';
import { ExtensionMessageCollector, ExtensionsRegistry } from '../../../../../../services/extensions/common/extensionsRegistry.js';
import { IRemoteAgentService } from '../../../../../../services/remote/common/remoteAgentService.js';
import { ChatConfiguration, ChatModeKind } from '../../../../common/constants.js';
import { HookType } from '../../../../common/promptSyntax/hookTypes.js';
import { IContextKeyChangeEvent, IContextKeyService } from '../../../../../../../platform/contextkey/common/contextkey.js';
import { MockContextKeyService } from '../../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IAgentPlugin, IAgentPluginAgent, IAgentPluginAutomation, IAgentPluginCommand, IAgentPluginHook, IAgentPluginInstruction, IAgentPluginMcpServerDefinition, IAgentPluginService, IAgentPluginSkill } from '../../../../common/plugins/agentPluginService.js';
import { PluginFormat } from '../../../../../../../platform/agentPlugins/common/pluginParsers.js';
import { IWorkspaceTrustManagementService } from '../../../../../../../platform/workspace/common/workspaceTrust.js';
import { COPILOT_ALLOW_MANAGED_HOOKS_ONLY_CONFIG, COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG } from '../../../../../../../platform/policy/common/copilotManagedSettings.js';
import { ChatPromptFilesExtensionPointHandler } from '../../../../common/promptSyntax/chatPromptFilesContribution.js';
import { ChatModeService } from '../../../../common/chatModes.js';
import { createVSCodeHarnessDescriptor, CustomizationHarnessServiceBase, ICustomizationHarnessService } from '../../../../common/customizationHarnessService.js';
import { LocalChatSessionUri } from '../../../../common/model/chatUri.js';
import { IChatAgentService } from '../../../../common/participants/chatAgents.js';

class TestPromptContextKeyService extends MockContextKeyService {
	private readonly _onDidChangeContextEmitter = new Emitter<IContextKeyChangeEvent>();
	private _rulesMatch = false;

	override get onDidChangeContext(): Event<IContextKeyChangeEvent> {
		return this._onDidChangeContextEmitter.event;
	}

	override contextMatchesRules(): boolean {
		return this._rulesMatch;
	}

	setRulesMatch(value: boolean): void {
		this._rulesMatch = value;
	}

	fireDidChangeContext(keys: string[]): void {
		const changedKeys = new Set(keys);
		this._onDidChangeContextEmitter.fire({
			affectsSome: trackedKeys => keys.some(key => trackedKeys.has(key)),
			allKeysContainedIn: trackedKeys => Array.from(changedKeys).every(key => trackedKeys.has(key)),
		});
	}

	override dispose(): void {
		this._onDidChangeContextEmitter.dispose();
		super.dispose();
	}
}

suite('PromptsService', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	let service: IPromptsService;
	let extensionCustomizations: ChatExtensionCustomizationsService;
	let instaService: TestInstantiationService;
	let workspaceContextService: TestContextService;
	let testConfigService: TestConfigurationService;
	let fileService: IFileService;
	let testPluginsObservable: ISettableObservable<readonly IAgentPlugin[]>;
	let workspaceTrustService: TestWorkspaceTrustManagementService;
	let logService: NullLogService;

	setup(async () => {
		instaService = disposables.add(new TestInstantiationService());
		logService = new NullLogService();
		instaService.stub(ILogService, logService);

		workspaceContextService = new TestContextService();
		instaService.stub(IWorkspaceContextService, workspaceContextService);

		testConfigService = new TestConfigurationService();
		testConfigService.setUserConfiguration(PromptsConfig.USE_COPILOT_INSTRUCTION_FILES, true);
		testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_MD, true);
		testConfigService.setUserConfiguration(PromptsConfig.USE_NESTED_AGENT_MD, false);
		testConfigService.setUserConfiguration(PromptsConfig.INCLUDE_REFERENCED_INSTRUCTIONS, true);
		testConfigService.setUserConfiguration(PromptsConfig.INCLUDE_APPLYING_INSTRUCTIONS, true);
		testConfigService.setUserConfiguration(PromptsConfig.USE_CUSTOMIZATIONS_IN_PARENT_REPOS, false);
		testConfigService.setUserConfiguration(PromptsConfig.INSTRUCTIONS_LOCATION_KEY, { [INSTRUCTIONS_DEFAULT_SOURCE_FOLDER]: true });
		testConfigService.setUserConfiguration(PromptsConfig.PROMPT_LOCATIONS_KEY, { [PROMPT_DEFAULT_SOURCE_FOLDER]: true });
		testConfigService.setUserConfiguration(PromptsConfig.MODE_LOCATION_KEY, { [LEGACY_MODE_DEFAULT_SOURCE_FOLDER]: true });
		testConfigService.setUserConfiguration(PromptsConfig.AGENTS_LOCATION_KEY, { [AGENTS_SOURCE_FOLDER]: true });

		instaService.stub(IConfigurationService, testConfigService);
		instaService.stub(IWorkbenchEnvironmentService, {});
		instaService.stub(IUserDataProfileService, new TestUserDataProfileService());
		instaService.stub(ITelemetryService, NullTelemetryService);
		instaService.stub(IChatSessionsService, new MockChatSessionsService());
		instaService.stub(IStorageService, InMemoryStorageService);
		instaService.stub(IExtensionService, {
			whenInstalledExtensionsRegistered: () => Promise.resolve(true),
			activateByEvent: () => Promise.resolve()
		});

		fileService = disposables.add(instaService.createInstance(FileService));
		instaService.stub(IFileService, fileService);

		const modelService = disposables.add(instaService.createInstance(ModelService));
		instaService.stub(IModelService, modelService);
		instaService.stub(ILanguageService, {
			guessLanguageIdByFilepathOrFirstLine(uri: URI) {
				if (uri.path.endsWith(PROMPT_FILE_EXTENSION)) {
					return PROMPT_LANGUAGE_ID;
				}

				if (uri.path.endsWith(INSTRUCTION_FILE_EXTENSION)) {
					return INSTRUCTIONS_LANGUAGE_ID;
				}

				return 'plaintext';
			}
		});
		instaService.stub(ILabelService, { getUriLabel: (uri: URI) => uri.path });

		const fileSystemProvider = disposables.add(new InMemoryFileSystemProvider());
		disposables.add(fileService.registerProvider(Schemas.file, fileSystemProvider));

		instaService.stub(IFilesConfigurationService, { updateReadonly: () => Promise.resolve() });

		const pathService = {
			userHome: (): URI | Promise<URI> => {
				return Promise.resolve(URI.file('/home/user'));
			},
			getOperatingSystem: (_resource: URI): ReturnType<IPathService['getOperatingSystem']> => Promise.resolve(undefined),
		} as IPathService;
		instaService.stub(IPathService, pathService);

		instaService.stub(ISearchService, {
			schemeHasFileSearchProvider: () => true,
			async fileSearch(query: IFileQuery) {
				// mock the search service - recursively find files matching pattern
				const findFilesInLocation = async (location: URI, results: URI[] = []): Promise<URI[]> => {
					try {
						const resolve = await fileService.resolve(location);
						if (resolve.isFile) {
							results.push(resolve.resource);
						} else if (resolve.isDirectory && resolve.children) {
							for (const child of resolve.children) {
								await findFilesInLocation(child.resource, results);
							}
						}
					} catch (error) {
						// folder doesn't exist
					}
					return results;
				};

				const results: IFileMatch[] = [];
				for (const folderQuery of query.folderQueries) {
					const allFiles = await findFilesInLocation(folderQuery.folder);
					for (const resource of allFiles) {
						const pathInFolder = relativePath(folderQuery.folder, resource) ?? '';
						if (query.filePattern === undefined || match(query.filePattern, pathInFolder)) {
							results.push({ resource });
						}
					}
				}
				return { results, messages: [] };
			}
		});

		instaService.stub(IRemoteAgentService, {
			getEnvironment: () => Promise.resolve(null),
			getConnection: () => null,
		});

		instaService.stub(IContextKeyService, new MockContextKeyService());

		workspaceTrustService = disposables.add(new TestWorkspaceTrustManagementService());
		workspaceTrustService.getUriTrustInfo = (uri: URI) => Promise.resolve({ trusted: true, uri });
		instaService.stub(IWorkspaceTrustManagementService, workspaceTrustService);

		testPluginsObservable = observableValue<readonly IAgentPlugin[]>('testPlugins', []);

		instaService.stub(IAgentPluginService, {
			plugins: testPluginsObservable,
			enablementModel: { readEnabled: () => 2 /* EnabledProfile */, readProfileEnabled: () => true, setEnabled: () => { }, remove: () => { } },
		});

		instaService.stub(IAgenticSkillsService, new NullAgenticSkillsService());
		service = createPromptsService();
		instaService.stub(IPromptsService, service);
	});

	/**
	 * Creates the prompts service together with the extension customizations service it reads from, so that both
	 * use the services currently stubbed in the test.
	 */
	function createPromptsService(): PromptsService {
		extensionCustomizations = disposables.add(instaService.createInstance(ChatExtensionCustomizationsService));
		instaService.stub(IChatExtensionCustomizationsService, extensionCustomizations);
		return disposables.add(instaService.createInstance(PromptsService));
	}

	test('lists local prompt files relative to an explicit root and its parent repository', async () => {
		const parentRoot = URI.file('/parent-repo');
		const explicitRoot = URI.joinPath(parentRoot, 'packages/explicit-root');
		const siblingRoot = URI.file('/sibling-root');
		workspaceContextService.setWorkspace(testWorkspace(explicitRoot, siblingRoot));
		testConfigService.setUserConfiguration(PromptsConfig.USE_CUSTOMIZATIONS_IN_PARENT_REPOS, true);
		await mockFiles(fileService, [
			{ path: '/parent-repo/.git/HEAD', contents: ['ref: refs/heads/main'] },
			{ path: '/parent-repo/.github/prompts/parent.prompt.md', contents: ['parent'] },
			{ path: '/parent-repo/packages/explicit-root/.github/prompts/explicit.prompt.md', contents: ['explicit'] },
			{ path: '/sibling-root/.github/prompts/sibling.prompt.md', contents: ['sibling'] },
		]);

		const files = await service.listPromptFilesForStorage(PromptsType.prompt, PromptsStorage.local, CancellationToken.None, explicitRoot);

		assert.deepStrictEqual(files.map(file => file.uri.path), [
			'/parent-repo/packages/explicit-root/.github/prompts/explicit.prompt.md',
			'/parent-repo/.github/prompts/parent.prompt.md',
		]);
	});

	suite('IAgentSource.isEquals', () => {
		test('returns true for equivalent local sources', () => {
			const left: IAgentSource = { storage: PromptsStorage.local };
			const right: IAgentSource = { storage: PromptsStorage.local };

			assert.strictEqual(IAgentSource.isEquals(left, right), true);
		});

		test('returns true for equivalent extension sources', () => {
			const left: IAgentSource = { storage: PromptsStorage.extension, extensionId: new ExtensionIdentifier('ms.vscode') };
			const right: IAgentSource = { storage: PromptsStorage.extension, extensionId: new ExtensionIdentifier('ms.vscode') };

			assert.strictEqual(IAgentSource.isEquals(left, right), true);
		});

		test('returns false for different plugin source URIs', () => {
			const left: IAgentSource = { storage: PromptsStorage.plugin, pluginUri: URI.file('/workspace/plugin-a') };
			const right: IAgentSource = { storage: PromptsStorage.plugin, pluginUri: URI.file('/workspace/plugin-b') };

			assert.strictEqual(IAgentSource.isEquals(left, right), false);
		});
	});

	suite('IAgentSource.fromPromptPath', () => {
		test('labels extension and plugin agents by their source', () => {
			const extension = (displayName: string | undefined) => ({ identifier: new ExtensionIdentifier('pub.reviewer'), name: 'reviewer', displayName } as IExtensionDescription);
			const pluginUri = URI.file('/plugins/team-tools');
			const agentUri = URI.joinPath(pluginUri, 'agents/reviewer.agent.md');

			assert.deepStrictEqual([
				IAgentSource.fromPromptPath({ uri: URI.file('/ext/reviewer.agent.md'), storage: PromptsStorage.extension, type: PromptsType.agent, extension: extension('Code Reviewer'), source: PromptFileSource.ExtensionContribution }),
				IAgentSource.fromPromptPath({ uri: URI.file('/ext/reviewer.agent.md'), storage: PromptsStorage.extension, type: PromptsType.agent, extension: extension(undefined), source: PromptFileSource.ExtensionContribution }).label,
				IAgentSource.fromPromptPath({ uri: agentUri, storage: PromptsStorage.plugin, type: PromptsType.agent, pluginUri, pluginLabel: 'Team Tools', source: PromptFileSource.Plugin }).label,
				IAgentSource.fromPromptPath({ uri: agentUri, storage: PromptsStorage.plugin, type: PromptsType.agent, pluginUri, source: PromptFileSource.Plugin }).label,
				IAgentSource.fromPromptPath({ uri: URI.file('/workspace/.github/agents/reviewer.agent.md'), storage: PromptsStorage.local, type: PromptsType.agent }),
				IAgentSource.fromPromptPath({ uri: URI.file('/home/user/reviewer.agent.md'), storage: PromptsStorage.user, type: PromptsType.agent }),
			], [
				{ storage: PromptsStorage.extension, extensionId: new ExtensionIdentifier('pub.reviewer'), label: 'Extension: Code Reviewer' },
				'Extension: reviewer',
				'Plugin: Team Tools',
				'Plugin: team-tools',
				{ storage: PromptsStorage.local },
				{ storage: PromptsStorage.user },
			]);
		});
	});

	suite('voice instructions', () => {
		test('combines user and trusted workspace voice.md files', async () => {
			const rootFolderUri = URI.file('/workspace');
			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));
			await mockFiles(fileService, [
				{ path: '/home/user/.copilot/voice.md', contents: ['Use short paragraphs.'] },
				{ path: '/workspace/.github/voice.md', contents: ['Spell the product name as Contoso DB.'] },
			]);

			const instructions = await service.getVoiceInstructions(CancellationToken.None);

			assert.strictEqual(instructions, 'Use short paragraphs.\n\nSpell the product name as Contoso DB.');
		});

		test('excludes workspace voice.md when the workspace is untrusted', async () => {
			const rootFolderUri = URI.file('/workspace');
			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));
			await workspaceTrustService.setWorkspaceTrust(false);
			await mockFiles(fileService, [
				{ path: '/home/user/.copilot/voice.md', contents: ['Use short paragraphs.'] },
				{ path: '/workspace/.github/voice.md', contents: ['Untrusted workspace guidance.'] },
			]);

			const instructions = await service.getVoiceInstructions(CancellationToken.None);

			assert.strictEqual(instructions, 'Use short paragraphs.');
		});

		test('cancels in-flight voice instruction reads', async () => {
			const cts = disposables.add(new CancellationTokenSource());
			const readStarted = new DeferredPromise<void>();
			const readFileStub = sinon.stub(fileService, 'readFile').callsFake(async (_resource, _options, token) => {
				readStarted.complete();
				await new Promise<void>(resolve => {
					const listener = token!.onCancellationRequested(() => {
						listener.dispose();
						resolve();
					});
				});
				throw new CancellationError();
			});

			disposables.add(toDisposable(() => readFileStub.restore()));
			const instructions = service.getVoiceInstructions(cts.token);
			await readStarted.p;
			cts.cancel();
			assert.strictEqual(await instructions, undefined);
		});
	});

	suite('dictation instructions', () => {
		test('combines user and trusted workspace dictation.md files separately from voice.md', async () => {
			const rootFolderUri = URI.file('/workspace');
			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));
			await mockFiles(fileService, [
				{ path: '/home/user/.copilot/dictation.md', contents: ['Use short paragraphs.'] },
				{ path: '/workspace/.github/dictation.md', contents: ['Spell the product name as Contoso DB.'] },
				{ path: '/home/user/.copilot/voice.md', contents: ['Keep spoken responses concise.'] },
			]);

			const instructions = await service.getDictationInstructions(CancellationToken.None);

			assert.strictEqual(instructions, 'Use short paragraphs.\n\nSpell the product name as Contoso DB.');
		});

		test('excludes workspace dictation.md when the workspace is untrusted', async () => {
			const rootFolderUri = URI.file('/workspace');
			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));
			await workspaceTrustService.setWorkspaceTrust(false);
			await mockFiles(fileService, [
				{ path: '/home/user/.copilot/dictation.md', contents: ['Use short paragraphs.'] },
				{ path: '/workspace/.github/dictation.md', contents: ['Untrusted workspace guidance.'] },
			]);

			const instructions = await service.getDictationInstructions(CancellationToken.None);

			assert.strictEqual(instructions, 'Use short paragraphs.');
		});
	});

	suite('parse', () => {
		test('explicit', async function () {
			const rootFolderName = 'resolves-nested-file-references';
			const rootFolder = `/${rootFolderName}`;

			const rootFileName = 'file2.prompt.md';

			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			const rootFileUri = URI.joinPath(rootFolderUri, rootFileName);

			await mockFiles(fileService, [
				{
					path: `${rootFolder}/file1.prompt.md`,
					contents: [
						'## Some Header',
						'some contents',
						' ',
					],
				},
				{
					path: `${rootFolder}/${rootFileName}`,
					contents: [
						'---',
						'description: \'Root prompt description.\'',
						'tools: [\'my-tool1\', , tool]',
						'agent: "agent" ',
						'---',
						'## Files',
						'\t- this file #file:folder1/file3.prompt.md ',
						'\t- also this [file4.prompt.md](./folder1/some-other-folder/file4.prompt.md) please!',
						'## Vars',
						'\t- #tool:my-tool',
						'\t- #tool:my-other-tool',
						' ',
					],
				},
				{
					path: `${rootFolder}/folder1/file3.prompt.md`,
					contents: [
						'---',
						'tools: [ false, \'my-tool1\' , ]',
						'agent: \'edit\'',
						'---',
						'',
						'[](./some-other-folder/non-existing-folder)',
						`\t- some seemingly random #file:${rootFolder}/folder1/some-other-folder/yetAnotherFolder🤭/another-file.instructions.md contents`,
						' some more\t content',
					],
				},
				{
					path: `${rootFolder}/folder1/some-other-folder/file4.prompt.md`,
					contents: [
						'---',
						'tools: [\'my-tool1\', "my-tool2", true, , ]',
						'something: true',
						'agent: \'ask\'\t',
						'description: "File 4 splendid description."',
						'---',
						'this file has a non-existing #file:./some-non-existing/file.prompt.md\t\treference',
						'',
						'',
						'and some',
						' non-prompt #file:./some-non-prompt-file.md\t\t \t[](../../folder1/)\t',
					],
				},
				{
					path: `${rootFolder}/folder1/some-other-folder/file.txt`,
					contents: [
						'---',
						'description: "Non-prompt file description".',
						'tools: ["my-tool-24"]',
						'---',
					],
				},
				{
					path: `${rootFolder}/folder1/some-other-folder/yetAnotherFolder🤭/another-file.instructions.md`,
					contents: [
						'---',
						'description: "Another file description."',
						'tools: [\'my-tool3\', "my-tool2" ]',
						'applyTo: "**/*.tsx"',
						'---',
						`[](${rootFolder}/folder1/some-other-folder)`,
						'another-file.instructions.md contents\t [#file:file.txt](../file.txt)',
					],
				},
				{
					path: `${rootFolder}/folder1/some-other-folder/yetAnotherFolder🤭/one_more_file_just_in_case.prompt.md`,
					contents: ['one_more_file_just_in_case.prompt.md contents'],
				},
			]);

			const file3 = URI.joinPath(rootFolderUri, 'folder1/file3.prompt.md');
			const file4 = URI.joinPath(rootFolderUri, 'folder1/some-other-folder/file4.prompt.md');
			const someOtherFolder = URI.joinPath(rootFolderUri, '/folder1/some-other-folder');
			const someOtherFolderFile = URI.joinPath(rootFolderUri, '/folder1/some-other-folder/file.txt');
			const nonExistingFolder = URI.joinPath(rootFolderUri, 'folder1/some-other-folder/non-existing-folder');
			const yetAnotherFile = URI.joinPath(rootFolderUri, 'folder1/some-other-folder/yetAnotherFolder🤭/another-file.instructions.md');


			const result1 = await service.parseNew(rootFileUri, CancellationToken.None);
			assert.deepEqual(result1.uri, rootFileUri);
			assert.deepEqual(result1.header?.description, 'Root prompt description.');
			assert.deepEqual(result1.header?.tools, ['my-tool1', 'tool']);
			assert.deepEqual(result1.header?.agent, 'agent');
			assert.ok(result1.body);
			assert.deepEqual(
				result1.body.fileReferences.map(r => result1.body?.resolveFilePath(r.content)),
				[file3, file4],
			);
			assert.deepEqual(
				result1.body.variableReferences,
				[
					{ name: 'my-tool', range: new Range(10, 10, 10, 17), offset: 240, fullLength: 13 },
					{ name: 'my-other-tool', range: new Range(11, 10, 11, 23), offset: 257, fullLength: 19 },
				]
			);

			const result2 = await service.parseNew(file3, CancellationToken.None);
			assert.deepEqual(result2.uri, file3);
			assert.deepEqual(result2.header?.agent, 'edit');
			assert.ok(result2.body);
			assert.deepEqual(
				result2.body.fileReferences.map(r => result2.body?.resolveFilePath(r.content)),
				[nonExistingFolder, yetAnotherFile],
			);

			const result3 = await service.parseNew(yetAnotherFile, CancellationToken.None);
			assert.deepEqual(result3.uri, yetAnotherFile);
			assert.deepEqual(result3.header?.description, 'Another file description.');
			assert.deepEqual(result3.header?.applyTo, '**/*.tsx');
			assert.ok(result3.body);
			assert.deepEqual(
				result3.body.fileReferences.map(r => result3.body?.resolveFilePath(r.content)),
				[someOtherFolder, someOtherFolderFile],
			);
			assert.deepEqual(result3.body.variableReferences, []);

			const result4 = await service.parseNew(file4, CancellationToken.None);
			assert.deepEqual(result4.uri, file4);
			assert.deepEqual(result4.header?.description, 'File 4 splendid description.');
			assert.ok(result4.body);
			assert.deepEqual(
				result4.body.fileReferences.map(r => result4.body?.resolveFilePath(r.content)),
				[
					URI.joinPath(rootFolderUri, '/folder1/some-other-folder/some-non-existing/file.prompt.md'),
					URI.joinPath(rootFolderUri, '/folder1/some-other-folder/some-non-prompt-file.md'),
					URI.joinPath(rootFolderUri, '/folder1/'),
				],
			);
			assert.deepEqual(result4.body.variableReferences, []);
		});
	});

	suite('findInstructionFilesFor', () => {
		teardown(() => {
			sinon.restore();
		});

		test('finds correct instruction files', async () => {
			const rootFolderName = 'finds-instruction-files';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			const userPromptsFolderName = '/tmp/user-data/prompts';
			const userPromptsFolderUri = URI.file(userPromptsFolderName);

			sinon.stub(service, 'listPromptFiles')
				.returns(Promise.resolve([
					// local instructions
					{
						uri: URI.joinPath(rootFolderUri, '.github/prompts/file1.instructions.md'),
						storage: PromptsStorage.local,
						type: PromptsType.instructions,
					},
					{
						uri: URI.joinPath(rootFolderUri, '.github/prompts/file2.instructions.md'),
						storage: PromptsStorage.local,
						type: PromptsType.instructions,
					},
					{
						uri: URI.joinPath(rootFolderUri, '.github/prompts/file3.instructions.md'),
						storage: PromptsStorage.local,
						type: PromptsType.instructions,
					},
					{
						uri: URI.joinPath(rootFolderUri, '.github/prompts/file4.instructions.md'),
						storage: PromptsStorage.local,
						type: PromptsType.instructions,
					},
					// user instructions
					{
						uri: URI.joinPath(userPromptsFolderUri, 'file10.instructions.md'),
						storage: PromptsStorage.user,
						type: PromptsType.instructions,
					},
					{
						uri: URI.joinPath(userPromptsFolderUri, 'file11.instructions.md'),
						storage: PromptsStorage.user,
						type: PromptsType.instructions,
					},
				]));

			// mock current workspace file structure
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/file1.prompt.md`,
					contents: [
						'## Some Header',
						'some contents',
						' ',
					]
				},
				{
					path: `${rootFolder}/.github/prompts/file1.instructions.md`,
					contents: [
						'---',
						'description: \'Instructions file 1.\'',
						'applyTo: "**/*.tsx"',
						'---',
						'Some instructions 1 contents.',
					]
				},
				{
					path: `${rootFolder}/.github/prompts/file2.instructions.md`,
					contents: [
						'---',
						'description: \'Instructions file 2.\'',
						'applyTo: "**/folder1/*.tsx"',
						'---',
						'Some instructions 2 contents.',
					]
				},
				{
					path: `${rootFolder}/.github/prompts/file3.instructions.md`,
					contents: [
						'---',
						'description: \'Instructions file 3.\'',
						'applyTo: "**/folder2/*.tsx"',
						'---',
						'Some instructions 3 contents.',
					]
				},
				{
					path: `${rootFolder}/.github/prompts/file4.instructions.md`,
					contents: [
						'---',
						'description: \'Instructions file 4.\'',
						'applyTo: "src/build/*.tsx"',
						'---',
						'Some instructions 4 contents.',
					]
				},
				{
					path: `${rootFolder}/.github/prompts/file5.prompt.md`,
					contents: [
						'---',
						'description: \'Prompt file 5.\'',
						'---',
						'Some prompt 5 contents.',
					]
				},
				{
					path: `${rootFolder}/folder1/main.tsx`,
					contents: [
						'console.log("Haalou!")'
					]
				}
			]);

			// mock user data instructions
			await mockFiles(fileService, [
				{
					path: `${userPromptsFolderName}/file10.instructions.md`,
					contents: [
						'---',
						'description: \'Instructions file 10.\'',
						'applyTo: "**/folder1/*.tsx"',
						'---',
						'Some instructions 10 contents.',
					]
				},
				{
					path: `${userPromptsFolderName}/file11.instructions.md`,
					contents: [
						'---',
						'description: \'Instructions file 11.\'',
						'applyTo: "**/folder1/*.py"',
						'---',
						'Some instructions 11 contents.',
					]
				},
				{
					path: `${userPromptsFolderName}/file12.prompt.md`,
					contents: [
						'---',
						'description: \'Prompt file 12.\'',
						'---',
						'Some prompt 12 contents.',
					]
				}
			]);

			const instructionFiles = await service.getInstructionFiles(CancellationToken.None);
			const contextComputer = instaService.createInstance(ComputeAutomaticInstructions, ChatModeKind.Agent, undefined, undefined, 'local');
			const context = {
				files: new ResourceSet([
					URI.joinPath(rootFolderUri, 'folder1/main.tsx'),
				]),
				instructions: new ResourceSet(),
			};
			const result = new ChatRequestVariableSet();

			await contextComputer.addApplyingInstructions(instructionFiles, context, result, newInstructionsCollectionEvent(), newInstructionsCollectionDebugInfo(), CancellationToken.None);

			assert.deepStrictEqual(
				result.asArray().map(i => isPromptFileVariableEntry(i) ? i.value.path : undefined),
				[
					// local instructions
					URI.joinPath(rootFolderUri, '.github/prompts/file1.instructions.md').path,
					URI.joinPath(rootFolderUri, '.github/prompts/file2.instructions.md').path,
					// user instructions
					URI.joinPath(userPromptsFolderUri, 'file10.instructions.md').path,
				],
				'Must find correct instruction files.',
			);
		});

		test('does not have duplicates', async () => {
			const rootFolderName = 'finds-instruction-files-without-duplicates';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			const userPromptsFolderName = '/tmp/user-data/prompts';
			const userPromptsFolderUri = URI.file(userPromptsFolderName);

			sinon.stub(service, 'listPromptFiles')
				.returns(Promise.resolve([
					// local instructions
					{
						uri: URI.joinPath(rootFolderUri, '.github/prompts/file1.instructions.md'),
						storage: PromptsStorage.local,
						type: PromptsType.instructions,
					},
					{
						uri: URI.joinPath(rootFolderUri, '.github/prompts/file2.instructions.md'),
						storage: PromptsStorage.local,
						type: PromptsType.instructions,
					},
					{
						uri: URI.joinPath(rootFolderUri, '.github/prompts/file3.instructions.md'),
						storage: PromptsStorage.local,
						type: PromptsType.instructions,
					},
					{
						uri: URI.joinPath(rootFolderUri, '.github/prompts/file4.instructions.md'),
						storage: PromptsStorage.local,
						type: PromptsType.instructions,
					},
					// user instructions
					{
						uri: URI.joinPath(userPromptsFolderUri, 'file10.instructions.md'),
						storage: PromptsStorage.user,
						type: PromptsType.instructions,
					},
					{
						uri: URI.joinPath(userPromptsFolderUri, 'file11.instructions.md'),
						storage: PromptsStorage.user,
						type: PromptsType.instructions,
					},
				]));

			// mock current workspace file structure
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/file1.prompt.md`,
					contents: [
						'## Some Header',
						'some contents',
						' ',
					]
				},
				{
					path: `${rootFolder}/.github/prompts/file1.instructions.md`,
					contents: [
						'---',
						'description: \'Instructions file 1.\'',
						'applyTo: "**/*.tsx"',
						'---',
						'Some instructions 1 contents.',
					]
				},
				{
					path: `${rootFolder}/.github/prompts/file2.instructions.md`,
					contents: [
						'---',
						'description: \'Instructions file 2.\'',
						'applyTo: "**/folder1/*.tsx"',
						'---',
						'Some instructions 2 contents. [](./file1.instructions.md)',
					]
				},
				{
					path: `${rootFolder}/.github/prompts/file3.instructions.md`,
					contents: [
						'---',
						'description: \'Instructions file 3.\'',
						'applyTo: "**/folder2/*.tsx"',
						'---',
						'Some instructions 3 contents.',
					]
				},
				{
					path: `${rootFolder}/.github/prompts/file4.instructions.md`,
					contents: [
						'---',
						'description: \'Instructions file 4.\'',
						'applyTo: "src/build/*.tsx"',
						'---',
						'[](./file3.instructions.md) Some instructions 4 contents.',
					]
				},
				{
					path: `${rootFolder}/.github/prompts/file5.prompt.md`,
					contents: [
						'---',
						'description: \'Prompt file 5.\'',
						'---',
						'Some prompt 5 contents.',
					]
				},
				{
					path: `${rootFolder}/folder1/main.tsx`,
					contents: [
						'console.log("Haalou!")'
					]
				}
			]);

			// mock user data instructions
			await mockFiles(fileService, [
				{
					path: `${userPromptsFolderName}/file10.instructions.md`,
					contents: [
						'---',
						'description: \'Instructions file 10.\'',
						'applyTo: "**/folder1/*.tsx"',
						'---',
						'Some instructions 10 contents.',
					]
				},
				{
					path: `${userPromptsFolderName}/file11.instructions.md`,
					contents: [
						'---',
						'description: \'Instructions file 11.\'',
						'applyTo: "**/folder1/*.py"',
						'---',
						'Some instructions 11 contents.',
					]
				},
				{
					path: `${userPromptsFolderName}/file12.prompt.md`,
					contents: [
						'---',
						'description: \'Prompt file 12.\'',
						'---',
						'Some prompt 12 contents.',
					]
				}
			]);

			const instructionFiles = await service.getInstructionFiles(CancellationToken.None);
			const contextComputer = instaService.createInstance(ComputeAutomaticInstructions, ChatModeKind.Agent, undefined, undefined, 'local');
			const context = {
				files: new ResourceSet([
					URI.joinPath(rootFolderUri, 'folder1/main.tsx'),
					URI.joinPath(rootFolderUri, 'folder1/index.tsx'),
					URI.joinPath(rootFolderUri, 'folder1/constants.tsx'),
				]),
				instructions: new ResourceSet(),
			};

			const result = new ChatRequestVariableSet();
			await contextComputer.addApplyingInstructions(instructionFiles, context, result, newInstructionsCollectionEvent(), newInstructionsCollectionDebugInfo(), CancellationToken.None);

			assert.deepStrictEqual(
				result.asArray().map(i => isPromptFileVariableEntry(i) ? i.value.path : undefined),
				[
					// local instructions
					URI.joinPath(rootFolderUri, '.github/prompts/file1.instructions.md').path,
					URI.joinPath(rootFolderUri, '.github/prompts/file2.instructions.md').path,
					// user instructions
					URI.joinPath(userPromptsFolderUri, 'file10.instructions.md').path,
				],
				'Must find correct instruction files.',
			);
		});

		test('copilot-instructions and AGENTS.md', async () => {
			const rootFolderName = 'copilot-instructions-and-agents';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// mock current workspace file structure
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/codestyle.md`,
					contents: [
						'Can you see this?',
					]
				},
				{
					path: `${rootFolder}/AGENTS.md`,
					contents: [
						'What about this?',
					]
				},
				{
					path: `${rootFolder}/README.md`,
					contents: [
						'Thats my project?',
					]
				},
				{
					path: `${rootFolder}/.github/copilot-instructions.md`,
					contents: [
						'Be nice and friendly. Also look at instructions at #file:../codestyle.md and [more-codestyle.md](./more-codestyle.md).',
					]
				},
				{
					path: `${rootFolder}/.github/more-codestyle.md`,
					contents: [
						'I like it clean.',
					]
				},
				{
					path: `${rootFolder}/folder1/AGENTS.md`,
					contents: [
						'An AGENTS.md file in another repo'
					]
				}
			]);


			const contextComputer = instaService.createInstance(ComputeAutomaticInstructions, ChatModeKind.Agent, undefined, undefined, 'local');
			const context = new ChatRequestVariableSet();
			context.add(toFileVariableEntry(URI.joinPath(rootFolderUri, 'README.md')));

			await contextComputer.collect(context, CancellationToken.None);

			assert.deepStrictEqual(
				context.asArray().map(i => isPromptFileVariableEntry(i) ? i.value.path : undefined).filter(e => !!e).sort(),
				[
					URI.joinPath(rootFolderUri, '.github/copilot-instructions.md').path,
					URI.joinPath(rootFolderUri, '.github/more-codestyle.md').path,
					URI.joinPath(rootFolderUri, 'AGENTS.md').path,
					URI.joinPath(rootFolderUri, 'codestyle.md').path,
				].sort(),
				'Must find correct instruction files.',
			);
		});

		test('exposes onDidChangeAgentInstructions', async () => {
			const disposable = service.onDidChangeAgentInstructions(() => { });
			await new Promise(resolve => setTimeout(resolve, 0));
			disposable.dispose();
		});
	});

	suite('getCustomAgents', () => {
		teardown(() => {
			sinon.restore();
		});

		const getPluginAgentPreToolUseHooks = async (pluginUri: URI, format: PluginFormat, hookProperties: readonly string[]) => {
			const workspaceUri = URI.file('/workspace');
			const agentUri = URI.joinPath(pluginUri, 'agents', 'reviewer.md');
			workspaceContextService.setWorkspace(testWorkspace(workspaceUri));
			testConfigService.setUserConfiguration(PromptsConfig.USE_CHAT_HOOKS, true);
			await mockFiles(fileService, [{
				path: agentUri.path,
				contents: [
					'---',
					'name: reviewer',
					'hooks:',
					'  PreToolUse:',
					'    - type: command',
					...hookProperties.map(property => `      ${property}`),
					'      env:',
					'        EXISTING: "value"',
					'---',
				],
			}]);

			const plugin: IAgentPlugin = {
				uri: pluginUri,
				discovery: 'configured',
				format,
				label: 'test-plugin',
				enablement: observableValue('testPluginEnablement', 2 /* ContributionEnablementState.EnabledProfile */),
				hooks: observableValue('testPluginHooks', []),
				commands: observableValue('testPluginCommands', []),
				skills: observableValue('testPluginSkills', []),
				agents: observableValue<readonly IAgentPluginAgent[]>('testPluginAgents', [{ uri: agentUri, name: 'reviewer' }]),
				instructions: observableValue('testPluginInstructions', []),
				mcpServerDefinitions: observableValue('testPluginMcpServers', []),
				automations: observableValue('testPluginAutomations', []),
			};
			testPluginsObservable.set([plugin], undefined);

			const agents = await service.getCustomAgents(CancellationToken.None);
			return { hooks: agents[0]?.hooks?.[HookType.PreToolUse], workspaceUri };
		};

		test('reads agent files with bounded concurrency', async () => {
			const rootFolder = '/custom-agents-concurrency';
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			const agentCount = 40;
			await mockFiles(fileService, Array.from({ length: agentCount }, (_, index) => ({
				path: `${rootFolder}/.github/agents/agent${index}.agent.md`,
				contents: [
					'---',
					`description: 'Agent file ${index}.'`,
					'---',
				]
			})));

			let inFlight = 0;
			let maxInFlight = 0;
			const readFile = fileService.readFile.bind(fileService);
			sinon.stub(fileService, 'readFile').callsFake(async (resource: URI, options?: IReadFileOptions, token?: CancellationToken): Promise<IFileContent> => {
				inFlight++;
				maxInFlight = Math.max(maxInFlight, inFlight);
				try {
					// Yield so that overlapping reads are observable.
					await timeout(0);
					return await readFile(resource, options, token);
				} finally {
					inFlight--;
				}
			});

			const agents = await service.getCustomAgents(CancellationToken.None);

			assert.strictEqual(agents.length, agentCount, 'Must discover every agent file.');
			assert.ok(maxInFlight > 1, 'Must read agent files concurrently.');
			assert.ok(
				maxInFlight < agentCount,
				`Must not read all ${agentCount} agent files at once, but read ${maxInFlight} concurrently.`,
			);

			// A discovery pass can be invalidated while it is still running, which
			// starts a second pass alongside the first. Both passes must share the
			// same quota, otherwise the number of open files grows with the number
			// of passes.
			const singlePassPeak = maxInFlight;
			maxInFlight = 0;

			const firstPass = service.getCustomAgents(CancellationToken.None);
			const contributedAgent = URI.joinPath(rootFolderUri, '.github/agents/agent0.agent.md');
			const registered = extensionCustomizations.registerContributedFile(
				PromptsType.agent,
				contributedAgent,
				{ identifier: new ExtensionIdentifier('test.extension'), name: 'test' } as IExtensionDescription,
				undefined,
				undefined,
			);
			const secondPass = service.getCustomAgents(CancellationToken.None);
			await Promise.all([firstPass, secondPass]);
			registered.dispose();

			assert.ok(
				maxInFlight <= singlePassPeak,
				`Overlapping discovery passes must share one quota, but read ${maxInFlight} concurrently versus ${singlePassPeak} for a single pass.`,
			);
		});

		test('does not cache partially completed canceled agent discovery', async () => {
			const rootFolder = '/custom-agents-cancellation';
			const rootFolderUri = URI.file(rootFolder);
			const firstAgent = URI.joinPath(rootFolderUri, '.github/agents/agent1.agent.md');
			const secondAgent = URI.joinPath(rootFolderUri, '.github/agents/agent2.agent.md');

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));
			await mockFiles(fileService, [
				{ path: firstAgent.path, contents: ['---', 'description: First agent.', '---'] },
				{ path: secondAgent.path, contents: ['---', 'description: Second agent.', '---'] },
			]);

			const firstReadCompleted = new DeferredPromise<void>();
			const secondReadStarted = new DeferredPromise<void>();
			const releaseSecondRead = new DeferredPromise<void>();
			const readFile = fileService.readFile.bind(fileService);
			const readFileStub = sinon.stub(fileService, 'readFile').callsFake(async (resource: URI, options?: IReadFileOptions, token?: CancellationToken): Promise<IFileContent> => {
				if (resource.toString() === firstAgent.toString()) {
					const result = await readFile(resource, options, token);
					firstReadCompleted.complete();
					return result;
				}
				if (resource.toString() === secondAgent.toString()) {
					secondReadStarted.complete();
					await releaseSecondRead.p;
				}
				return readFile(resource, options, token);
			});

			const cancellationTokenSource = disposables.add(new CancellationTokenSource());
			const canceledDiscovery = service.getCustomAgents(cancellationTokenSource.token);
			await Promise.all([firstReadCompleted.p, secondReadStarted.p]);
			cancellationTokenSource.cancel();
			await assert.rejects(canceledDiscovery, CancellationError);
			releaseSecondRead.complete();
			await timeout(0);
			readFileStub.restore();

			const agents = await service.getCustomAgents(CancellationToken.None);

			assert.deepStrictEqual(
				agents.map(agent => agent.name).sort(),
				['agent1', 'agent2'],
			);
		});

		test('keeps user and workspace agents across New Chat during delayed discovery', async () => {
			const workspace = URI.file('/agent-lifecycle-workspace');
			const profile = toUserDataProfile('agent-lifecycle', 'Agent Lifecycle', URI.file('/agent-lifecycle-profile'), URI.file('/cache'));
			workspaceContextService.setWorkspace(testWorkspace(workspace));
			instaService.stub(IUserDataProfileService, {
				currentProfile: profile,
				onDidChangeCurrentProfile: Event.None,
			});
			instaService.stub(IStorageService, disposables.add(new InMemoryStorageService()));
			service.dispose();
			service = createPromptsService();
			await mockFiles(fileService, [
				{ path: URI.joinPath(profile.promptsHome, 'user-agent.agent.md').path, contents: ['---', 'description: User agent', '---'] },
				{ path: URI.joinPath(profile.promptsHome, 'hidden-agent.agent.md').path, contents: ['---', 'description: Subagent only', 'user-invocable: false', '---'] },
				{ path: URI.joinPath(workspace, '.github/agents/workspace-agent.agent.md').path, contents: ['---', 'description: Workspace agent', '---'] },
			]);
			const harness = disposables.add(new CustomizationHarnessServiceBase([createVSCodeHarnessDescriptor()], 'local', service));
			instaService.stub(ICustomizationHarnessService, harness);
			instaService.stub(IChatAgentService, { hasToolsAgent: true, onDidChangeAgents: Event.None });
			const modeService = disposables.add(instaService.createInstance(ChatModeService));
			const outgoing = disposables.add(modeService.createModes(LocalChatSessionUri.getNewSessionUri()));
			await outgoing.waitForPendingUpdates();
			const initial = outgoing.custom.map(mode => mode.name.get());

			const scanStarted = new DeferredPromise<void>();
			const releaseScan = new DeferredPromise<void>();
			const activationStub = sinon.stub(instaService.get(IExtensionService), 'activateByEvent').callsFake(async () => {
				scanStarted.complete();
				await releaseScan.p;
			});
			disposables.add(toDisposable(() => activationStub.restore()));
			// Invalidate discovery without changing the profile, workspace, harness, or agent files.
			fireConfigChange(testConfigService, COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG);
			await scanStarted.p;
			await timeout(0);

			const incomingStarted = new DeferredPromise<void>();
			const getAgents = service.getCustomAgents.bind(service);
			const getAgentsStub = sinon.stub(service, 'getCustomAgents').callsFake(token => {
				const result = getAgents(token);
				incomingStarted.complete();
				return result;
			});
			disposables.add(toDisposable(() => getAgentsStub.restore()));
			const incoming = disposables.add(modeService.createModes(LocalChatSessionUri.getNewSessionUri()));
			outgoing.dispose();
			await incomingStarted.p;
			releaseScan.complete();
			await incoming.waitForPendingUpdates();
			const incomingNames = incoming.custom.map(mode => mode.name.get());

			const next = disposables.add(modeService.createModes(LocalChatSessionUri.getNewSessionUri()));
			incoming.dispose();
			await next.waitForPendingUpdates();
			const nextNames = next.custom.map(mode => mode.name.get());
			service.setDisabledPromptFiles(PromptsType.agent, new ResourceSet([URI.joinPath(profile.promptsHome, 'user-agent.agent.md')]));
			await next.waitForPendingUpdates();
			const afterDisable = next.custom.map(mode => mode.name.get());
			const removed = Event.toPromise(harness.onDidChangeCustomAgents);
			await fileService.del(URI.joinPath(workspace, '.github/agents/workspace-agent.agent.md'));
			await removed;
			await next.waitForPendingUpdates();
			assert.deepStrictEqual({
				initial,
				incoming: incomingNames,
				next: nextNames,
				afterDisable,
				afterRemoval: next.custom.map(mode => mode.name.get()),
			}, {
				initial: ['user-agent', 'workspace-agent'],
				incoming: ['user-agent', 'workspace-agent'],
				next: ['user-agent', 'workspace-agent'],
				afterDisable: ['workspace-agent'],
				afterRemoval: [],
			});
		});

		test('late completion of an invalidated file scan does not replace the new inventory', async () => {
			const root = URI.file('/stale-agent-scan');
			const agent = URI.joinPath(root, '.github/agents/test.agent.md');
			workspaceContextService.setWorkspace(testWorkspace(root));
			await mockFiles(fileService, [{ path: agent.path, contents: ['---', 'description: Test agent', '---'] }]);
			const scanStarted = new DeferredPromise<void>();
			const releaseScan = new DeferredPromise<void>();
			const activationStub = sinon.stub(instaService.get(IExtensionService), 'activateByEvent');
			activationStub.onFirstCall().callsFake(async () => {
				scanStarted.complete();
				await releaseScan.p;
			});
			activationStub.resolves();
			disposables.add(toDisposable(() => activationStub.restore()));
			const oldScan = service.listPromptFiles(PromptsType.agent, CancellationToken.None);
			await scanStarted.p;
			await timeout(0);
			await fileService.del(agent);
			fireConfigChange(testConfigService, COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG);
			const current = await service.listPromptFiles(PromptsType.agent, CancellationToken.None);
			releaseScan.complete();
			const old = await oldScan;
			const afterOldScan = await service.listPromptFiles(PromptsType.agent, CancellationToken.None);
			assert.deepStrictEqual({
				old: old.map(file => file.uri.toString()),
				current,
				afterOldScan,
			}, { old: [agent.toString()], current: [], afterOldScan: [] });
		});

		test('reloading discovery for a different profile replaces only user agents', async () => {
			const workspace = URI.file('/agent-profile-workspace');
			workspaceContextService.setWorkspace(testWorkspace(workspace));
			await mockFiles(fileService, [
				{ path: URI.joinPath(workspace, '.github/agents/workspace.agent.md').path, contents: ['---', 'description: Workspace agent', '---'] },
				{ path: '/first-profile/prompts/first.agent.md', contents: ['---', 'description: First profile agent', '---'] },
				{ path: '/second-profile/prompts/second.agent.md', contents: ['---', 'description: Second profile agent', '---'] },
			]);
			const results: string[][] = [];
			for (const name of ['first', 'second']) {
				service.dispose();
				instaService.stub(IUserDataProfileService, {
					currentProfile: toUserDataProfile(name, name, URI.file(`/${name}-profile`), URI.file('/cache')),
					onDidChangeCurrentProfile: Event.None,
				});
				service = createPromptsService();
				results.push((await service.getCustomAgents(CancellationToken.None)).map(agent => agent.name).sort());
			}
			assert.deepStrictEqual(results, [['first', 'workspace'], ['second', 'workspace']]);
		});

		test('cancelling one caller does not cancel another caller of the same file scan', async () => {
			const agent = URI.file('/shared-scan/.github/agents/test.agent.md');
			workspaceContextService.setWorkspace(testWorkspace(URI.file('/shared-scan')));
			await mockFiles(fileService, [{ path: agent.path, contents: ['---', 'description: Test agent', '---'] }]);
			const scanStarted = new DeferredPromise<void>();
			const releaseScan = new DeferredPromise<void>();
			const activationStub = sinon.stub(instaService.get(IExtensionService), 'activateByEvent').callsFake(async () => {
				scanStarted.complete();
				await releaseScan.p;
			});
			disposables.add(toDisposable(() => activationStub.restore()));
			const cancelled = disposables.add(new CancellationTokenSource());
			const first = service.listPromptFiles(PromptsType.agent, cancelled.token);
			await scanStarted.p;
			const second = service.listPromptFiles(PromptsType.agent, CancellationToken.None);
			cancelled.cancel();
			const firstRejected = assert.rejects(first, CancellationError);
			releaseScan.complete();
			await firstRejected;
			assert.deepStrictEqual((await second).map(file => file.uri.toString()), [agent.toString()]);
		});

		test('resolves CLAUDE_PLUGIN_ROOT in hooks from Claude plugin agents', async () => {
			const pluginUri = URI.file('/plugins/claude-plugin');
			const { hooks, workspaceUri } = await getPluginAgentPreToolUseHooks(
				pluginUri,
				PluginFormat.Claude,
				['command: "${CLAUDE_PLUGIN_ROOT}/scripts/pre-tool.sh"'],
			);

			assert.deepStrictEqual(hooks, [{
				type: 'command',
				command: `${pluginUri.fsPath}/scripts/pre-tool.sh`,
				cwd: workspaceUri,
				env: {
					EXISTING: 'value',
					CLAUDE_PLUGIN_ROOT: pluginUri.fsPath,
				},
			}]);
		});

		test('resolves and quotes PLUGIN_ROOT aliases in hooks from Open Plugin agents', async () => {
			const pluginUri = URI.file('/plugins/open plugin');
			const { hooks, workspaceUri } = await getPluginAgentPreToolUseHooks(
				pluginUri,
				PluginFormat.OpenPlugin,
				[
					'bash: "${PLUGIN_ROOT}/scripts/pre-tool.sh"',
					'powershell: "${PLUGIN_ROOT}/scripts/pre-tool.ps1"',
				],
			);
			const quotedScript = (name: string) => `'${pluginUri.fsPath}/scripts/${name}'`;

			assert.deepStrictEqual(hooks, [{
				type: 'command',
				windows: quotedScript('pre-tool.ps1'),
				linux: quotedScript('pre-tool.sh'),
				osx: quotedScript('pre-tool.sh'),
				cwd: workspaceUri,
				env: {
					EXISTING: 'value',
					PLUGIN_ROOT: pluginUri.fsPath,
				},
			}]);
		});

		test('resolves PLUGIN_ROOT in hooks from Copilot plugin agents', async () => {
			const pluginUri = URI.file('/plugins/copilot-plugin');
			const { hooks, workspaceUri } = await getPluginAgentPreToolUseHooks(
				pluginUri,
				PluginFormat.Copilot,
				['command: "echo ${PLUGIN_ROOT}"'],
			);

			assert.deepStrictEqual(hooks, [{
				type: 'command',
				command: `echo ${pluginUri.fsPath}`,
				cwd: workspaceUri,
				env: {
					EXISTING: 'value',
					PLUGIN_ROOT: pluginUri.fsPath,
				},
			}]);
		});

		test('resolves PLUGIN_ROOT in hooks from Agent Plugin agents', async () => {
			const pluginUri = URI.file('/plugins/agent-plugin');
			const { hooks, workspaceUri } = await getPluginAgentPreToolUseHooks(
				pluginUri,
				PluginFormat.AgentPlugin,
				['command: "echo ${PLUGIN_ROOT}"'],
			);

			assert.deepStrictEqual(hooks, [{
				type: 'command',
				command: `echo ${pluginUri.fsPath}`,
				cwd: workspaceUri,
				env: {
					EXISTING: 'value',
					PLUGIN_ROOT: pluginUri.fsPath,
				},
			}]);
		});


		test('header with handOffs', async () => {
			const rootFolderName = 'custom-agents-with-handoffs';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/agents/agent1.agent.md`,
					contents: [
						'---',
						'description: \'Agent file 1.\'',
						'handoffs: [ { agent: "Edit", label: "Do it", prompt: "Do it now" } ]',
						'---',
					]
				}
			]);

			const result = (await service.getCustomAgents(CancellationToken.None)).map(agent => ({ ...agent, uri: URI.from(agent.uri) }));
			const expected: ICustomAgent[] = [
				{
					id: URI.joinPath(rootFolderUri, '.github/agents/agent1.agent.md').toString(),
					name: 'agent1',
					description: 'Agent file 1.',
					handOffs: [{ agent: 'Edit', label: 'Do it', prompt: 'Do it now' }],
					agentInstructions: {
						content: '',
						toolReferences: [],
						metadata: undefined
					},
					model: undefined,
					argumentHint: undefined,
					tools: undefined,
					target: Target.Undefined,
					visibility: { userInvocable: true, agentInvocable: true },
					agents: undefined,
					hooks: undefined,
					sessionTypes: undefined,
					uri: URI.joinPath(rootFolderUri, '.github/agents/agent1.agent.md'),
					source: { storage: PromptsStorage.local },
					enabled: true,
				},
			];

			assert.deepEqual(
				result,
				expected,
				'Must get custom agents.',
			);
		});

		test('body with tool references', async () => {
			const rootFolderName = 'custom-agents';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// mock current workspace file structure
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/agents/agent1.agent.md`,
					contents: [
						'---',
						'description: \'Agent file 1.\'',
						'tools: [ tool1, tool2 ]',
						'---',
						'Do it with #tool:tool1',
					]
				},
				{
					path: `${rootFolder}/.github/agents/agent2.agent.md`,
					contents: [
						'First use #tool:tool2\nThen use #tool:tool1',
					]
				}
			]);

			const result = (await service.getCustomAgents(CancellationToken.None)).map(agent => ({ ...agent, uri: URI.from(agent.uri) }));
			const expected: ICustomAgent[] = [
				{
					id: URI.joinPath(rootFolderUri, '.github/agents/agent1.agent.md').toString(),
					name: 'agent1',
					description: 'Agent file 1.',
					tools: ['tool1', 'tool2'],
					agentInstructions: {
						content: 'Do it with #tool:tool1',
						toolReferences: [{ name: 'tool1', range: { start: 11, endExclusive: 22 } }],
						metadata: undefined
					},
					handOffs: undefined,
					model: undefined,
					argumentHint: undefined,
					target: Target.Undefined,
					visibility: { userInvocable: true, agentInvocable: true },
					agents: undefined,
					hooks: undefined,
					sessionTypes: undefined,
					uri: URI.joinPath(rootFolderUri, '.github/agents/agent1.agent.md'),
					source: { storage: PromptsStorage.local },
					enabled: true,
				},
				{
					id: URI.joinPath(rootFolderUri, '.github/agents/agent2.agent.md').toString(),
					name: 'agent2',
					agentInstructions: {
						content: 'First use #tool:tool2\nThen use #tool:tool1',
						toolReferences: [
							{ name: 'tool1', range: { start: 31, endExclusive: 42 } },
							{ name: 'tool2', range: { start: 10, endExclusive: 21 } }
						],
						metadata: undefined
					},
					hooks: undefined,
					sessionTypes: undefined,
					uri: URI.joinPath(rootFolderUri, '.github/agents/agent2.agent.md'),
					source: { storage: PromptsStorage.local },
					target: Target.Undefined,
					visibility: { userInvocable: true, agentInvocable: true },
					enabled: true,
				}
			];

			assert.deepEqual(
				result,
				expected,
				'Must get custom agents.',
			);
		});

		test('header with argumentHint', async () => {
			const rootFolderName = 'custom-agents-with-argument-hint';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/agents/agent1.agent.md`,
					contents: [
						'---',
						'description: \'Code review agent.\'',
						'argument-hint: \'Provide file path or code snippet to review\'',
						'tools: [ code-analyzer, linter ]',
						'---',
						'I will help review your code for best practices.',
					]
				},
				{
					path: `${rootFolder}/.github/agents/agent2.agent.md`,
					contents: [
						'---',
						'description: \'Documentation generator.\'',
						'argument-hint: \'Specify function or class name to document\'',
						'---',
						'I generate comprehensive documentation.',
					]
				}
			]);

			const result = (await service.getCustomAgents(CancellationToken.None)).map(agent => ({ ...agent, uri: URI.from(agent.uri) }));
			const expected: ICustomAgent[] = [
				{
					id: URI.joinPath(rootFolderUri, '.github/agents/agent1.agent.md').toString(),
					name: 'agent1',
					description: 'Code review agent.',
					argumentHint: 'Provide file path or code snippet to review',
					tools: ['code-analyzer', 'linter'],
					agentInstructions: {
						content: 'I will help review your code for best practices.',
						toolReferences: [],
						metadata: undefined
					},
					handOffs: undefined,
					model: undefined,
					target: Target.Undefined,
					visibility: { userInvocable: true, agentInvocable: true },
					agents: undefined,
					hooks: undefined,
					sessionTypes: undefined,
					uri: URI.joinPath(rootFolderUri, '.github/agents/agent1.agent.md'),
					source: { storage: PromptsStorage.local },
					enabled: true,
				},
				{
					id: URI.joinPath(rootFolderUri, '.github/agents/agent2.agent.md').toString(),
					name: 'agent2',
					description: 'Documentation generator.',
					argumentHint: 'Specify function or class name to document',
					agentInstructions: {
						content: 'I generate comprehensive documentation.',
						toolReferences: [],
						metadata: undefined
					},
					handOffs: undefined,
					model: undefined,
					tools: undefined,
					target: Target.Undefined,
					visibility: { userInvocable: true, agentInvocable: true },
					agents: undefined,
					hooks: undefined,
					sessionTypes: undefined,
					uri: URI.joinPath(rootFolderUri, '.github/agents/agent2.agent.md'),
					source: { storage: PromptsStorage.local },
					enabled: true,
				},
			];

			assert.deepEqual(
				result,
				expected,
				'Must get custom agents with argumentHint.',
			);
		});

		test('header with target', async () => {
			const rootFolderName = 'custom-agents-with-target';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/agents/github-agent.agent.md`,
					contents: [
						'---',
						'description: \'GitHub Copilot specialized agent.\'',
						'target: \'github-copilot\'',
						'tools: [ github-api, code-search ]',
						'---',
						'I am optimized for GitHub Copilot workflows.',
					]
				},
				{
					path: `${rootFolder}/.github/agents/vscode-agent.agent.md`,
					contents: [
						'---',
						'description: \'VS Code specialized agent.\'',
						'target: \'vscode\'',
						'model: \'gpt-4\'',
						'reasoning-effort: low',
						'---',
						'I am specialized for VS Code editor tasks.',
					]
				},
				{
					path: `${rootFolder}/.github/agents/generic-agent.agent.md`,
					contents: [
						'---',
						'description: \'Generic agent without target.\'',
						'---',
						'I work everywhere.',
					]
				}
			]);

			const result = (await service.getCustomAgents(CancellationToken.None)).map(agent => ({ ...agent, uri: URI.from(agent.uri) }));
			const expected: ICustomAgent[] = [
				{
					id: URI.joinPath(rootFolderUri, '.github/agents/github-agent.agent.md').toString(),
					name: 'github-agent',
					description: 'GitHub Copilot specialized agent.',
					target: Target.GitHubCopilot,
					tools: ['github-api', 'code-search'],
					agentInstructions: {
						content: 'I am optimized for GitHub Copilot workflows.',
						toolReferences: [],
						metadata: undefined
					},
					handOffs: undefined,
					model: undefined,
					argumentHint: undefined,
					visibility: { userInvocable: true, agentInvocable: true },
					agents: undefined,
					hooks: undefined,
					uri: URI.joinPath(rootFolderUri, '.github/agents/github-agent.agent.md'),
					sessionTypes: undefined,
					source: { storage: PromptsStorage.local },
					enabled: true,
				},
				{
					id: URI.joinPath(rootFolderUri, '.github/agents/vscode-agent.agent.md').toString(),
					name: 'vscode-agent',
					description: 'VS Code specialized agent.',
					target: Target.VSCode,
					model: ['gpt-4'],
					reasoningEffort: 'low',
					agentInstructions: {
						content: 'I am specialized for VS Code editor tasks.',
						toolReferences: [],
						metadata: undefined
					},
					handOffs: undefined,
					argumentHint: undefined,
					tools: undefined,
					visibility: { userInvocable: true, agentInvocable: true },
					agents: undefined,
					hooks: undefined,
					uri: URI.joinPath(rootFolderUri, '.github/agents/vscode-agent.agent.md'),
					sessionTypes: undefined,
					source: { storage: PromptsStorage.local },
					enabled: true,
				},
				{
					id: URI.joinPath(rootFolderUri, '.github/agents/generic-agent.agent.md').toString(),
					name: 'generic-agent',
					description: 'Generic agent without target.',
					agentInstructions: {
						content: 'I work everywhere.',
						toolReferences: [],
						metadata: undefined
					},
					handOffs: undefined,
					model: undefined,
					argumentHint: undefined,
					tools: undefined,
					target: Target.Undefined,
					visibility: { userInvocable: true, agentInvocable: true },
					agents: undefined,
					hooks: undefined,
					uri: URI.joinPath(rootFolderUri, '.github/agents/generic-agent.agent.md'),
					sessionTypes: undefined,
					source: { storage: PromptsStorage.local },
					enabled: true,
				},
			];

			assert.deepEqual(
				result,
				expected,
				'Must get custom agents with target attribute.',
			);
		});

		test('claude agent maps tools and model to vscode equivalents', async () => {
			const rootFolderName = 'claude-agent-mapping';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			await mockFiles(fileService, [
				{
					// Claude agent with tools and model that should be mapped
					path: `${rootFolder}/.claude/agents/claude-agent.md`,
					contents: [
						'---',
						'description: \'Claude agent with tools and model.\'',
						'tools: [ Read, Edit, Bash ]',
						'model: opus',
						'---',
						'I am a Claude agent.',
					]
				},
				{
					// Claude agent with more tools, some with empty equivalents
					path: `${rootFolder}/.claude/agents/claude-agent2.md`,
					contents: [
						'---',
						'description: \'Claude agent with various tools.\'',
						'tools: [ Glob, Grep, Write, Task, Skill ]',
						'model: sonnet',
						'---',
						'I am another Claude agent.',
					]
				},
				{
					// Non-Claude agent should NOT have tools/model mapped
					path: `${rootFolder}/.github/agents/copilot-agent.agent.md`,
					contents: [
						'---',
						'description: \'Copilot agent with same tool names.\'',
						'target: \'github-copilot\'',
						'tools: [ Read, Edit ]',
						'model: gpt-4',
						'---',
						'I am a Copilot agent.',
					]
				},
			]);

			const result = (await service.getCustomAgents(CancellationToken.None)).map(agent => ({ ...agent, uri: URI.from(agent.uri) }));
			const expected: ICustomAgent[] = [
				{
					id: URI.joinPath(rootFolderUri, '.github/agents/copilot-agent.agent.md').toString(),
					name: 'copilot-agent',
					description: 'Copilot agent with same tool names.',
					target: Target.GitHubCopilot,
					// Non-Claude agent: tools and model stay as-is
					tools: ['Read', 'Edit'],
					model: ['gpt-4'],
					agentInstructions: {
						content: 'I am a Copilot agent.',
						toolReferences: [],
						metadata: undefined
					},
					handOffs: undefined,
					argumentHint: undefined,
					visibility: { userInvocable: true, agentInvocable: true },
					agents: undefined,
					hooks: undefined,
					uri: URI.joinPath(rootFolderUri, '.github/agents/copilot-agent.agent.md'),
					sessionTypes: undefined,
					source: { storage: PromptsStorage.local },
					enabled: true,
				},
				{
					id: URI.joinPath(rootFolderUri, '.claude/agents/claude-agent.md').toString(),
					name: 'claude-agent',
					description: 'Claude agent with tools and model.',
					target: Target.Claude,
					// Claude tools mapped to vscode equivalents
					tools: ['read/readFile', 'read/getNotebookSummary', 'edit/editNotebook', 'edit/editFiles', 'execute'],
					// Claude model mapped to vscode equivalent
					model: ['Claude Opus 4.6 (copilot)'],
					agentInstructions: {
						content: 'I am a Claude agent.',
						toolReferences: [],
						metadata: undefined
					},
					handOffs: undefined,
					argumentHint: undefined,
					visibility: { userInvocable: true, agentInvocable: true },
					agents: undefined,
					hooks: undefined,
					uri: URI.joinPath(rootFolderUri, '.claude/agents/claude-agent.md'),
					sessionTypes: undefined,
					source: { storage: PromptsStorage.local },
					enabled: true,
				},
				{
					id: URI.joinPath(rootFolderUri, '.claude/agents/claude-agent2.md').toString(),
					name: 'claude-agent2',
					description: 'Claude agent with various tools.',
					target: Target.Claude,
					// Tools mapped: Glob->search/fileSearch, Grep->search/textSearch, Write->edit/create*, Task->agent, Skill->[] (empty)
					tools: ['search/fileSearch', 'search/textSearch', 'edit/createDirectory', 'edit/createFile', 'edit/createJupyterNotebook', 'agent'],
					model: ['Claude Sonnet 4.5 (copilot)'],
					agentInstructions: {
						content: 'I am another Claude agent.',
						toolReferences: [],
						metadata: undefined
					},
					handOffs: undefined,
					argumentHint: undefined,
					visibility: { userInvocable: true, agentInvocable: true },
					agents: undefined,
					hooks: undefined,
					uri: URI.joinPath(rootFolderUri, '.claude/agents/claude-agent2.md'),
					sessionTypes: undefined,
					source: { storage: PromptsStorage.local },
					enabled: true,
				},
			];

			assert.deepEqual(
				result,
				expected,
				'Claude tools and models must be mapped to VS Code equivalents; non-Claude agents must remain unchanged.',
			);
		});


		test('agents with .md extension should be recognized, except README.md', async () => {
			const rootFolderName = 'custom-agents-md-extension';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/agents/demonstrate.md`,
					contents: [
						'---',
						'description: \'Demonstrate agent.\'',
						'tools: [ demo-tool ]',
						'---',
						'This is a demonstration agent using .md extension.',
					]
				},
				{
					path: `${rootFolder}/.github/agents/README.md`,
					contents: [
						'This is a README file.',
					]
				}
			]);

			const result = (await service.getCustomAgents(CancellationToken.None)).map(agent => ({ ...agent, uri: URI.from(agent.uri) }));
			const expected: ICustomAgent[] = [
				{
					id: URI.joinPath(rootFolderUri, '.github/agents/demonstrate.md').toString(),
					name: 'demonstrate',
					description: 'Demonstrate agent.',
					tools: ['demo-tool'],
					agentInstructions: {
						content: 'This is a demonstration agent using .md extension.',
						toolReferences: [],
						metadata: undefined
					},
					handOffs: undefined,
					model: undefined,
					argumentHint: undefined,
					target: Target.Undefined,
					visibility: { userInvocable: true, agentInvocable: true },
					agents: undefined,
					hooks: undefined,
					sessionTypes: undefined,
					uri: URI.joinPath(rootFolderUri, '.github/agents/demonstrate.md'),
					source: { storage: PromptsStorage.local },
					enabled: true,
				}
			];

			assert.deepEqual(
				result,
				expected,
				'Must recognize .md files as agents, except README.md',
			);
		});

		test('header with agents', async () => {
			const rootFolderName = 'custom-agents-with-restrictions';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/agents/restricted-agent.agent.md`,
					contents: [
						'---',
						'description: \'Agent with restricted access.\'',
						'agents: [ subagent1, subagent2 ]',
						'tools: [ tool1 ]',
						'---',
						'This agent has restricted access.',
					]
				},
				{
					path: `${rootFolder}/.github/agents/no-access-agent.agent.md`,
					contents: [
						'---',
						'description: \'Agent with no access to subagents, skills, or instructions.\'',
						'agents: []',
						'---',
						'This agent has no access.',
					]
				},
				{
					path: `${rootFolder}/.github/agents/full-access-agent.agent.md`,
					contents: [
						'---',
						'description: \'Agent with full access.\'',
						'agents: [ "*" ]',
						'---',
						'This agent has full access.',
					]
				}
			]);

			const result = (await service.getCustomAgents(CancellationToken.None)).map(agent => ({ ...agent, uri: URI.from(agent.uri) }));
			const expected: ICustomAgent[] = [
				{
					id: URI.joinPath(rootFolderUri, '.github/agents/restricted-agent.agent.md').toString(),
					name: 'restricted-agent',
					description: 'Agent with restricted access.',
					agents: ['subagent1', 'subagent2'],
					tools: ['tool1'],
					agentInstructions: {
						content: 'This agent has restricted access.',
						toolReferences: [],
						metadata: undefined
					},
					handOffs: undefined,
					model: undefined,
					argumentHint: undefined,
					target: Target.Undefined,
					visibility: { userInvocable: true, agentInvocable: true },
					hooks: undefined,
					sessionTypes: undefined,
					uri: URI.joinPath(rootFolderUri, '.github/agents/restricted-agent.agent.md'),
					source: { storage: PromptsStorage.local },
					enabled: true,
				},
				{
					id: URI.joinPath(rootFolderUri, '.github/agents/no-access-agent.agent.md').toString(),
					name: 'no-access-agent',
					description: 'Agent with no access to subagents, skills, or instructions.',
					agents: [],
					agentInstructions: {
						content: 'This agent has no access.',
						toolReferences: [],
						metadata: undefined
					},
					handOffs: undefined,
					model: undefined,
					argumentHint: undefined,
					tools: undefined,
					target: Target.Undefined,
					visibility: { userInvocable: true, agentInvocable: true },
					hooks: undefined,
					sessionTypes: undefined,
					uri: URI.joinPath(rootFolderUri, '.github/agents/no-access-agent.agent.md'),
					source: { storage: PromptsStorage.local },
					enabled: true,
				},
				{
					id: URI.joinPath(rootFolderUri, '.github/agents/full-access-agent.agent.md').toString(),
					name: 'full-access-agent',
					description: 'Agent with full access.',
					agents: ['*'],
					agentInstructions: {
						content: 'This agent has full access.',
						toolReferences: [],
						metadata: undefined
					},
					handOffs: undefined,
					model: undefined,
					argumentHint: undefined,
					tools: undefined,
					target: Target.Undefined,
					visibility: { userInvocable: true, agentInvocable: true },
					hooks: undefined,
					sessionTypes: undefined,
					uri: URI.joinPath(rootFolderUri, '.github/agents/full-access-agent.agent.md'),
					source: { storage: PromptsStorage.local },
					enabled: true,
				},
			];

			assert.deepEqual(
				result,
				expected,
				'Must get custom agents with agents, skills, and instructions attributes.',
			);
		});

		test('header with infer: false sets agentInvocable to false', async () => {
			const rootFolderName = 'custom-agents-infer-false';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/agents/agent-infer-false.agent.md`,
					contents: [
						'---',
						'description: \'Agent with infer: false.\'',
						'infer: false',
						'---',
						'I should not be invocable by the model.',
					]
				},
				{
					path: `${rootFolder}/.github/agents/agent-infer-true.agent.md`,
					contents: [
						'---',
						'description: \'Agent with infer: true.\'',
						'infer: true',
						'---',
						'I should be invocable by the model.',
					]
				},
				{
					path: `${rootFolder}/.github/agents/agent-no-infer.agent.md`,
					contents: [
						'---',
						'description: \'Agent without infer.\'',
						'---',
						'I should default to being invocable by the model.',
					]
				}
			]);

			const result = (await service.getCustomAgents(CancellationToken.None)).map(agent => ({ ...agent, uri: URI.from(agent.uri) }));

			const inferFalseAgent = result.find(a => a.name === 'agent-infer-false');
			assert.ok(inferFalseAgent, 'Should find agent with infer: false');
			assert.strictEqual(inferFalseAgent.visibility.agentInvocable, false, 'infer: false should set agentInvocable to false');

			const inferTrueAgent = result.find(a => a.name === 'agent-infer-true');
			assert.ok(inferTrueAgent, 'Should find agent with infer: true');
			assert.strictEqual(inferTrueAgent.visibility.agentInvocable, true, 'infer: true should set agentInvocable to true');

			const noInferAgent = result.find(a => a.name === 'agent-no-infer');
			assert.ok(noInferAgent, 'Should find agent without infer');
			assert.strictEqual(noInferAgent.visibility.agentInvocable, true, 'missing infer should default agentInvocable to true');
		});

		test('agents from user data folder', async () => {
			const rootFolderName = 'custom-agents-user-data';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			const userPromptsFolder = '/user-data/prompts';
			const userPromptsFolderUri = URI.file(userPromptsFolder);

			// Override the user data profile service to use a file:// URI that the InMemoryFileSystemProvider supports
			const customUserDataProfileService = {
				_serviceBrand: undefined,
				onDidChangeCurrentProfile: Event.None,
				currentProfile: {
					...toUserDataProfile('test', 'test', URI.file(userPromptsFolder).with({ path: '/user-data' }), URI.file('/cache')),
					promptsHome: userPromptsFolderUri,
				},
				updateCurrentProfile: async () => { }
			};
			instaService.stub(IUserDataProfileService, customUserDataProfileService);

			// Recreate the service with the new stub (dispose existing to avoid duplicate filesystem registration)
			service.dispose();
			const testService = createPromptsService();

			// Create agent files in both workspace and user data folder
			await mockFiles(fileService, [
				// Workspace agent
				{
					path: `${rootFolder}/.github/agents/workspace-agent.agent.md`,
					contents: [
						'---',
						'description: \'Workspace agent.\'',
						'---',
						'I am a workspace agent.',
					]
				},
				// User data agent
				{
					path: `${userPromptsFolder}/user-agent.agent.md`,
					contents: [
						'---',
						'description: \'User data agent.\'',
						'tools: [ user-tool ]',
						'---',
						'I am a user data agent.',
					]
				},
				// Another user data agent without header
				{
					path: `${userPromptsFolder}/simple-user-agent.agent.md`,
					contents: [
						'A simple user agent without header.',
					]
				}
			]);

			const result = (await testService.getCustomAgents(CancellationToken.None)).map(agent => ({ ...agent, uri: URI.from(agent.uri) }));

			// Should find agents from both workspace and user data
			assert.strictEqual(result.length, 3, 'Should find 3 agents (1 workspace + 2 user data)');

			const workspaceAgent = result.find(a => a.source.storage === PromptsStorage.local);
			assert.ok(workspaceAgent, 'Should find workspace agent');
			assert.strictEqual(workspaceAgent.name, 'workspace-agent');
			assert.strictEqual(workspaceAgent.description, 'Workspace agent.');

			const userAgents = result.filter(a => a.source.storage === PromptsStorage.user);
			assert.strictEqual(userAgents.length, 2, 'Should find 2 user data agents');

			const userAgentWithHeader = userAgents.find(a => a.name === 'user-agent');
			assert.ok(userAgentWithHeader, 'Should find user agent with header');
			assert.strictEqual(userAgentWithHeader.description, 'User data agent.');
			assert.deepStrictEqual(userAgentWithHeader.tools, ['user-tool']);

			const simpleUserAgent = userAgents.find(a => a.name === 'simple-user-agent');
			assert.ok(simpleUserAgent, 'Should find simple user agent');
			assert.strictEqual(simpleUserAgent.agentInstructions.content, 'A simple user agent without header.');
		});

		test('disabled agents are reported with enabled: false', async () => {
			const rootFolderName = 'custom-agents-disabled';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Use a real InMemoryStorageService instance so disabled state actually persists
			instaService.stub(IStorageService, disposables.add(new InMemoryStorageService()));
			service.dispose();
			const testService = createPromptsService();

			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/agents/enabled-agent.agent.md`,
					contents: [
						'---',
						'description: \'Enabled agent.\'',
						'---',
						'I am enabled.',
					]
				},
				{
					path: `${rootFolder}/.github/agents/disabled-agent.agent.md`,
					contents: [
						'---',
						'description: \'Disabled agent.\'',
						'---',
						'I am disabled.',
					]
				},
				{
					path: `${rootFolder}/.github/agents/another-disabled-agent.agent.md`,
					contents: [
						'---',
						'description: \'Another disabled agent.\'',
						'---',
						'I am also disabled.',
					]
				}
			]);

			// First load to discover URIs as the service sees them
			const initial = await testService.getCustomAgents(CancellationToken.None);
			const toDisable = initial.filter(a => a.name === 'disabled-agent' || a.name === 'another-disabled-agent');

			// Disable two of the three agents
			const disabledUris = new ResourceSet();
			for (const a of toDisable) {
				disabledUris.add(URI.from(a.uri));
			}
			testService.setDisabledPromptFiles(PromptsType.agent, disabledUris);

			// Sanity check: the service reports the URIs as disabled
			const persisted = testService.getDisabledPromptFiles(PromptsType.agent);
			assert.strictEqual(persisted.size, 2, `Expected 2 disabled agents, got ${persisted.size}`);

			const result = await testService.getCustomAgents(CancellationToken.None);

			assert.strictEqual(result.length, 3, 'Should still discover all 3 agents');

			const enabledAgent = result.find(a => a.name === 'enabled-agent');
			assert.ok(enabledAgent, 'Should find enabled-agent');
			assert.strictEqual(enabledAgent.enabled, true, 'enabled-agent should be enabled');

			const disabledAgent = result.find(a => a.name === 'disabled-agent');
			assert.ok(disabledAgent, 'Should find disabled-agent');
			assert.strictEqual(disabledAgent.enabled, false, 'disabled-agent should be disabled');

			const anotherDisabledAgent = result.find(a => a.name === 'another-disabled-agent');
			assert.ok(anotherDisabledAgent, 'Should find another-disabled-agent');
			assert.strictEqual(anotherDisabledAgent.enabled, false, 'another-disabled-agent should be disabled');
		});

		test('getDiscoveryInfo reports enabled and disabled agents', async () => {
			const rootFolderName = 'discovery-info-agents';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Use a real InMemoryStorageService instance so disabled state actually persists
			instaService.stub(IStorageService, disposables.add(new InMemoryStorageService()));
			service.dispose();
			const testService = createPromptsService();

			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/agents/enabled-agent.agent.md`,
					contents: [
						'---',
						'description: \'Enabled agent.\'',
						'---',
						'I am enabled.',
					]
				},
				{
					path: `${rootFolder}/.github/agents/disabled-agent.agent.md`,
					contents: [
						'---',
						'description: \'Disabled agent.\'',
						'---',
						'I am disabled.',
					]
				}
			]);

			// Discover the URIs as the service sees them, then disable one
			const initial = await testService.getCustomAgents(CancellationToken.None);
			const disabled = initial.find(a => a.name === 'disabled-agent');
			assert.ok(disabled, 'Should find disabled-agent in initial discovery');

			const disabledUris = new ResourceSet();
			disabledUris.add(URI.from(disabled.uri));
			testService.setDisabledPromptFiles(PromptsType.agent, disabledUris);

			const discoveryInfo = await testService.getDiscoveryInfo(PromptsType.agent, CancellationToken.None);
			assert.strictEqual(discoveryInfo.type, PromptsType.agent);
			assert.strictEqual(discoveryInfo.files.length, 2, 'Discovery should include both agents');

			const enabledFile = discoveryInfo.files.find(f => f.promptPath.uri.path.endsWith('enabled-agent.agent.md')) as IAgentDiscoveryResult | undefined;
			assert.ok(enabledFile, 'Should report enabled-agent in discovery info');
			assert.strictEqual(enabledFile.status, 'loaded', 'Enabled agent should be loaded');
			assert.strictEqual(enabledFile.skipReason, undefined, 'Enabled agent should not have a skip reason');
			assert.ok(enabledFile.agent, 'Enabled agent file should carry resolved agent');
			assert.strictEqual(enabledFile.agent.enabled, true);

			const disabledFile = discoveryInfo.files.find(f => f.promptPath.uri.path.endsWith('disabled-agent.agent.md')) as IAgentDiscoveryResult | undefined;
			assert.ok(disabledFile, 'Should report disabled-agent in discovery info');
			assert.strictEqual(disabledFile.status, 'skipped', 'Disabled agent should be skipped');
			assert.strictEqual(disabledFile.skipReason, 'disabled', 'Disabled agent should have skipReason "disabled"');
			assert.ok(disabledFile.agent, 'Disabled agent file should still carry resolved agent');
			assert.strictEqual(disabledFile.agent.enabled, false);
		});
	});

	suite('listPromptFiles - prompts', () => {
		test('prompts from user data folder', async () => {
			const rootFolderName = 'prompts-user-data';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			const userPromptsFolder = '/home/user/user-data-prompts';
			const userPromptsFolderUri = URI.file(userPromptsFolder);
			testConfigService.setUserConfiguration(PromptsConfig.PROMPT_LOCATIONS_KEY, {
				[PROMPT_DEFAULT_SOURCE_FOLDER]: true,
				'~/.copilot/prompts': true,
				'~/shared-prompts': true,
				'/home/user/shared-prompts': true,
				'~/user-data-prompts': true,
				[userPromptsFolder]: true,
				[`${userPromptsFolder}/team`]: true,
			});

			// Override the user data profile service
			const customUserDataProfileService = {
				_serviceBrand: undefined,
				onDidChangeCurrentProfile: Event.None,
				currentProfile: {
					...toUserDataProfile('test', 'test', URI.file(userPromptsFolder).with({ path: '/user-data' }), URI.file('/cache')),
					promptsHome: userPromptsFolderUri,
				},
				updateCurrentProfile: async () => { }
			};
			instaService.stub(IUserDataProfileService, customUserDataProfileService);

			// Recreate the service with the new stub (dispose existing to avoid duplicate filesystem registration)
			service.dispose();
			const testService = createPromptsService();

			// Create prompt files in workspace, User Data, and a configured personal folder.
			await mockFiles(fileService, [
				// Workspace prompt
				{
					path: `${rootFolder}/.github/prompts/workspace-prompt.prompt.md`,
					contents: [
						'---',
						'description: \'Workspace prompt.\'',
						'---',
						'I am a workspace prompt.',
					]
				},
				// User data prompt
				{
					path: `${userPromptsFolder}/user-prompt.prompt.md`,
					contents: [
						'---',
						'description: \'User data prompt.\'',
						'---',
						'I am a user data prompt.',
					]
				},
				{
					path: '/home/user/shared-prompts/shared.prompt.md',
					contents: [
						'---',
						'description: \'Shared configured prompt.\'',
						'---',
						'I am configured for both storages.',
					]
				},
				{
					path: `${userPromptsFolder}/team/team.prompt.md`,
					contents: [
						'---',
						'description: \'Nested user data prompt.\'',
						'---',
						'I am a nested user data prompt.',
					]
				},
				{
					path: '/home/user/.copilot/prompts/personal.prompt.md',
					contents: [
						'---',
						'description: \'Personal prompt.\'',
						'---',
						'I am a personal prompt.',
					]
				}
			]);

			const [allPrompts, userPrompts, workspacePrompts] = await Promise.all([
				testService.listPromptFiles(PromptsType.prompt, CancellationToken.None),
				testService.listPromptFilesForStorage(PromptsType.prompt, PromptsStorage.user, CancellationToken.None),
				testService.listPromptFilesForStorage(PromptsType.prompt, PromptsStorage.local, CancellationToken.None),
			]);
			const summarize = (prompts: readonly IPromptPath[]) => prompts
				.map(prompt => ({ file: basename(prompt.uri), storage: prompt.storage, source: prompt.source }))
				.sort((a, b) => `${a.file}:${a.storage}`.localeCompare(`${b.file}:${b.storage}`));

			assert.deepStrictEqual({
				allPrompts: summarize(allPrompts),
				userPrompts: summarize(userPrompts),
				workspacePrompts: summarize(workspacePrompts),
			}, {
				allPrompts: [
					{ file: 'personal.prompt.md', storage: PromptsStorage.user, source: PromptFileSource.ConfigPersonal },
					{ file: 'shared.prompt.md', storage: PromptsStorage.local, source: PromptFileSource.ConfigWorkspace },
					{ file: 'shared.prompt.md', storage: PromptsStorage.user, source: PromptFileSource.ConfigPersonal },
					{ file: 'team.prompt.md', storage: PromptsStorage.user, source: PromptFileSource.UserData },
					{ file: 'user-prompt.prompt.md', storage: PromptsStorage.user, source: PromptFileSource.UserData },
					{ file: 'workspace-prompt.prompt.md', storage: PromptsStorage.local, source: PromptFileSource.GitHubWorkspace },
				],
				userPrompts: [
					{ file: 'personal.prompt.md', storage: PromptsStorage.user, source: PromptFileSource.ConfigPersonal },
					{ file: 'shared.prompt.md', storage: PromptsStorage.user, source: PromptFileSource.ConfigPersonal },
					{ file: 'team.prompt.md', storage: PromptsStorage.user, source: PromptFileSource.UserData },
					{ file: 'user-prompt.prompt.md', storage: PromptsStorage.user, source: PromptFileSource.UserData },
				],
				workspacePrompts: [
					{ file: 'shared.prompt.md', storage: PromptsStorage.local, source: PromptFileSource.ConfigWorkspace },
					{ file: 'workspace-prompt.prompt.md', storage: PromptsStorage.local, source: PromptFileSource.GitHubWorkspace },
				],
			});
		});

		test('does not cache canceled prompt discovery', async () => {
			const rootFolder = '/prompts-discovery-cancellation';
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/prompts/workspace-prompt.prompt.md`,
					contents: [
						'---',
						'description: \'Workspace prompt.\'',
						'---',
						'I am a workspace prompt.',
					]
				},
			]);

			const cancellationTokenSource = disposables.add(new CancellationTokenSource());
			cancellationTokenSource.cancel();

			await assert.rejects(service.listPromptFiles(PromptsType.prompt, cancellationTokenSource.token), CancellationError);

			const prompts = await service.listPromptFiles(PromptsType.prompt, CancellationToken.None);

			assert.deepStrictEqual(
				prompts.map(prompt => basename(prompt.uri)),
				['workspace-prompt.prompt.md'],
			);
		});
	});

	suite('listPromptFiles - instructions', () => {
		test('instructions from user data folder', async () => {
			const rootFolderName = 'instructions-user-data';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			const userPromptsFolder = '/home/user/user-data-prompts';
			const userPromptsFolderUri = URI.file(userPromptsFolder);
			testConfigService.setUserConfiguration(PromptsConfig.INSTRUCTIONS_LOCATION_KEY, {
				[INSTRUCTIONS_DEFAULT_SOURCE_FOLDER]: true,
				'~/': true,
				'/home/user': true,
			});

			// Override the user data profile service
			const customUserDataProfileService = {
				_serviceBrand: undefined,
				onDidChangeCurrentProfile: Event.None,
				currentProfile: {
					...toUserDataProfile('test', 'test', URI.file(userPromptsFolder).with({ path: '/user-data' }), URI.file('/cache')),
					promptsHome: userPromptsFolderUri,
				},
				updateCurrentProfile: async () => { }
			};
			instaService.stub(IUserDataProfileService, customUserDataProfileService);

			// Recreate the service with the new stub (dispose existing to avoid duplicate filesystem registration)
			service.dispose();
			const testService = createPromptsService();

			// Create instructions files in both workspace and user data folder
			await mockFiles(fileService, [
				// Workspace instructions
				{
					path: `${rootFolder}/.github/instructions/workspace-instructions.instructions.md`,
					contents: [
						'---',
						'description: \'Workspace instructions.\'',
						'applyTo: "**/*.ts"',
						'---',
						'I am workspace instructions.',
					]
				},
				// User data instructions
				{
					path: `${userPromptsFolder}/user-instructions.instructions.md`,
					contents: [
						'---',
						'description: \'User data instructions.\'',
						'applyTo: "**/*.tsx"',
						'---',
						'I am user data instructions.',
					]
				}
			]);

			const [allInstructions, userInstructions, workspaceInstructions] = await Promise.all([
				testService.listPromptFiles(PromptsType.instructions, CancellationToken.None),
				testService.listPromptFilesForStorage(PromptsType.instructions, PromptsStorage.user, CancellationToken.None),
				testService.listPromptFilesForStorage(PromptsType.instructions, PromptsStorage.local, CancellationToken.None),
			]);
			const summarize = (instructions: readonly IPromptPath[]) => instructions
				.map(instruction => ({ file: basename(instruction.uri), storage: instruction.storage, source: instruction.source }))
				.sort((a, b) => a.file.localeCompare(b.file));

			assert.deepStrictEqual({
				allInstructions: summarize(allInstructions),
				userInstructions: summarize(userInstructions),
				workspaceInstructions: summarize(workspaceInstructions),
			}, {
				allInstructions: [
					{ file: 'user-instructions.instructions.md', storage: PromptsStorage.user, source: PromptFileSource.UserData },
					{ file: 'workspace-instructions.instructions.md', storage: PromptsStorage.local, source: PromptFileSource.GitHubWorkspace },
				],
				userInstructions: [
					{ file: 'user-instructions.instructions.md', storage: PromptsStorage.user, source: PromptFileSource.UserData },
				],
				workspaceInstructions: [
					{ file: 'workspace-instructions.instructions.md', storage: PromptsStorage.local, source: PromptFileSource.GitHubWorkspace },
				],
			});
		});
	});

	suite('listPromptFiles - skills ', () => {
		teardown(() => {
			sinon.restore();
		});

		test('should list skill files from workspace', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'list-skills-workspace';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/skills/skill1/SKILL.md`,
					contents: [
						'---',
						'name: "Skill 1"',
						'description: "First skill"',
						'---',
						'Skill 1 content',
					],
				},
				{
					path: `${rootFolder}/.claude/skills/skill2/SKILL.md`,
					contents: [
						'---',
						'name: "Skill 2"',
						'description: "Second skill"',
						'---',
						'Skill 2 content',
					],
				},
			]);

			const result = await service.listPromptFiles(PromptsType.skill, CancellationToken.None);

			assert.strictEqual(result.length, 2, 'Should find 2 skills');

			const skill1 = result.find(s => s.uri.path.includes('skill1'));
			assert.ok(skill1, 'Should find skill1');
			assert.strictEqual(skill1.type, PromptsType.skill);
			assert.strictEqual(skill1.storage, PromptsStorage.local);

			const skill2 = result.find(s => s.uri.path.includes('skill2'));
			assert.ok(skill2, 'Should find skill2');
			assert.strictEqual(skill2.type, PromptsType.skill);
			assert.strictEqual(skill2.storage, PromptsStorage.local);
		});

		test('should list skill files from user home', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'list-skills-user-home';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			await mockFiles(fileService, [
				{
					path: '/home/user/.copilot/skills/personal-skill/SKILL.md',
					contents: [
						'---',
						'name: "Personal Skill"',
						'description: "A personal skill"',
						'---',
						'Personal skill content',
					],
				},
				{
					path: '/home/user/.claude/skills/claude-personal/SKILL.md',
					contents: [
						'---',
						'name: "Claude Personal Skill"',
						'description: "A Claude personal skill"',
						'---',
						'Claude personal skill content',
					],
				},
			]);

			const result = await service.listPromptFiles(PromptsType.skill, CancellationToken.None);

			const personalSkills = result.filter(s => s.storage === PromptsStorage.user);
			assert.strictEqual(personalSkills.length, 2, 'Should find 2 personal skills');

			const copilotSkill = personalSkills.find(s => s.uri.path.includes('.copilot'));
			assert.ok(copilotSkill, 'Should find copilot personal skill');

			const claudeSkill = personalSkills.find(s => s.uri.path.includes(CLAUDE_CONFIG_FOLDER));
			assert.ok(claudeSkill, 'Should find claude personal skill');
		});

		test('should not list skills when not in skill folder structure', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);

			const rootFolderName = 'no-skills';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Create files in non-skill locations
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/prompts/SKILL.md`,
					contents: [
						'---',
						'name: "Not a skill"',
						'---',
						'This is in prompts folder, not skills',
					],
				},
				{
					path: `${rootFolder}/SKILL.md`,
					contents: [
						'---',
						'name: "Root skill"',
						'---',
						'This is in root, not skills folder',
					],
				},
			]);

			const result = await service.listPromptFiles(PromptsType.skill, CancellationToken.None);

			assert.strictEqual(result.length, 0, 'Should not find any skills in non-skill locations');
		});

		test('should handle mixed workspace and user home skills', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'mixed-skills';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			await mockFiles(fileService, [
				// Workspace skills
				{
					path: `${rootFolder}/.github/skills/workspace-skill/SKILL.md`,
					contents: [
						'---',
						'name: "Workspace Skill"',
						'description: "A workspace skill"',
						'---',
						'Workspace skill content',
					],
				},
				// User home skills
				{
					path: '/home/user/.copilot/skills/personal-skill/SKILL.md',
					contents: [
						'---',
						'name: "Personal Skill"',
						'description: "A personal skill"',
						'---',
						'Personal skill content',
					],
				},
			]);

			const result = await service.listPromptFiles(PromptsType.skill, CancellationToken.None);

			const workspaceSkills = result.filter(s => s.storage === PromptsStorage.local);
			const userSkills = result.filter(s => s.storage === PromptsStorage.user);

			assert.strictEqual(workspaceSkills.length, 1, 'Should find 1 workspace skill');
			assert.strictEqual(userSkills.length, 1, 'Should find 1 user skill');
		});

		test('should respect disabled default paths via config', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			// Disable .github/skills, only .claude/skills should be searched
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {
				'.github/skills': false,
				'.claude/skills': true,
			});

			const rootFolderName = 'disabled-default-test';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/skills/github-skill/SKILL.md`,
					contents: [
						'---',
						'name: "GitHub Skill"',
						'description: "Should NOT be found"',
						'---',
						'This skill is in a disabled folder',
					],
				},
				{
					path: `${rootFolder}/.claude/skills/claude-skill/SKILL.md`,
					contents: [
						'---',
						'name: "Claude Skill"',
						'description: "Should be found"',
						'---',
						'This skill is in an enabled folder',
					],
				},
			]);

			const result = await service.listPromptFiles(PromptsType.skill, CancellationToken.None);

			assert.strictEqual(result.length, 1, 'Should find only 1 skill (from enabled folder)');
			assert.ok(result[0].uri.path.includes('.claude/skills'), 'Should only find skill from .claude/skills');
			assert.ok(!result[0].uri.path.includes('.github/skills'), 'Should not find skill from disabled .github/skills');
		});

		test('should expand tilde paths in custom locations', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			// Add a tilde path as custom location
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {
				'.github/skills': false,
				'.claude/skills': false,
				'~/my-custom-skills': true,
			});

			const rootFolderName = 'tilde-test';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// The mock user home is /home/user, so ~/my-custom-skills should resolve to /home/user/my-custom-skills
			await mockFiles(fileService, [
				{
					path: '/home/user/my-custom-skills/custom-skill/SKILL.md',
					contents: [
						'---',
						'name: "Custom Skill"',
						'description: "A skill from tilde path"',
						'---',
						'Skill content from ~/my-custom-skills',
					],
				},
			]);

			const result = await service.listPromptFiles(PromptsType.skill, CancellationToken.None);

			assert.strictEqual(result.length, 1, 'Should find 1 skill from tilde-expanded path');
			assert.ok(result[0].uri.path.includes('/home/user/my-custom-skills'), 'Path should be expanded from tilde');
		});
	});

	suite('getSourceFolders - skills', () => {
		test('includes user-level skill source folders', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderUri = URI.file('/skills-source-folders');
			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			const folders = await service.getSourceFolders(PromptsType.skill);

			const userFolders = folders.filter(f => f.storage === PromptsStorage.user);
			const localFolders = folders.filter(f => f.storage === PromptsStorage.local);

			assert.ok(userFolders.length > 0, 'Should include user-level skill source folders');
			assert.ok(localFolders.length > 0, 'Should include workspace-level skill source folders');
			assert.ok(
				userFolders.some(f => f.uri.path === '/home/user/.copilot/skills'),
				'Should include ~/.copilot/skills as a user source folder'
			);
		});

		test('excludes defaults explicitly disabled via configuration', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {
				'.github/skills': false,
				'~/.copilot/skills': false,
			});

			const rootFolderUri = URI.file('/skills-disabled-defaults');
			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			const folders = await service.getSourceFolders(PromptsType.skill);
			const paths = folders.map(f => f.uri.path);

			assert.ok(!paths.some(p => p.endsWith('/.github/skills')), 'Disabled .github/skills must not appear');
			assert.ok(!paths.includes('/home/user/.copilot/skills'), 'Disabled ~/.copilot/skills must not appear');
			assert.ok(paths.includes('/home/user/.agents/skills'), 'Non-disabled ~/.agents/skills must still appear');
		});
	});

	suite('listPromptFiles - extensions', () => {

		test('Contributed prompt file', async () => {
			const uri = URI.parse('file://extensions/my-extension/textMate.instructions.md');
			const extension = {} as IExtensionDescription;
			const registered = extensionCustomizations.registerContributedFile(PromptsType.instructions,
				uri,
				extension,
				'TextMate Instructions',
				'Instructions to follow when authoring TextMate grammars',
			);

			const actual = await service.listPromptFiles(PromptsType.instructions, CancellationToken.None);
			assert.strictEqual(actual.length, 1);
			assert.strictEqual(actual[0].uri.toString(), uri.toString());
			assert.strictEqual(actual[0].name, 'TextMate Instructions');
			assert.strictEqual(actual[0].storage, PromptsStorage.extension);
			assert.strictEqual(actual[0].type, PromptsType.instructions);
			registered.dispose();
		});

		test('getInstructionFiles returns resolved metadata', async () => {
			const uri = URI.parse('file://extensions/my-extension/textMate.instructions.md');
			const extension = {
				identifier: { value: 'test.my-extension' }
			} as IExtensionDescription;

			await mockFiles(fileService, [{
				path: uri.path,
				contents: [
					'---',
					'name: TextMate Instructions',
					'description: Instructions to follow when authoring TextMate grammars',
					'applyTo: "**/*.tmLanguage.json"',
					'---',
					'Use scopes carefully.',
				]
			}]);

			const registered = extensionCustomizations.registerContributedFile(
				PromptsType.instructions,
				uri,
				extension,
				undefined,
				undefined,
			);

			const actual = await service.getInstructionFiles(CancellationToken.None);
			assert.deepStrictEqual(actual.map(({ uri, name, description, pattern, storage, source, pluginUri, extension }) => ({ uri, name, description, applyTo: pattern, storage, source, pluginUri, extension })), [{
				uri,
				name: 'TextMate Instructions',
				description: 'Instructions to follow when authoring TextMate grammars',
				applyTo: '**/*.tmLanguage.json',
				storage: PromptsStorage.extension,
				source: PromptFileSource.ExtensionContribution,
				pluginUri: undefined,
				extension,
			}]);

			registered.dispose();
		});

		test('Custom agent provider', async () => {
			const agentUri = URI.parse('file://extensions/my-extension/myAgent.agent.md');
			const extension = {
				identifier: { value: 'test.my-extension' },
				enabledApiProposals: ['chatParticipantPrivate']
			} as unknown as IExtensionDescription;

			// Mock the agent file content
			await mockFiles(fileService, [
				{
					path: agentUri.path,
					contents: [
						'---',
						'description: \'My custom agent from provider\'',
						'tools: [ tool1, tool2 ]',
						'---',
						'I am a custom agent from a provider.',
					]
				}
			]);

			const provider = {
				providePromptFiles: async (_context: IPromptFileContext, _token: CancellationToken) => {
					return [
						{
							uri: agentUri
						}
					];
				}
			};

			const registered = extensionCustomizations.registerPromptFileProvider(extension, PromptsType.agent, provider);

			const actual = await service.getCustomAgents(CancellationToken.None);
			assert.strictEqual(actual.length, 1);
			assert.strictEqual(actual[0].name, 'myAgent');
			assert.strictEqual(actual[0].description, 'My custom agent from provider');
			assert.strictEqual(actual[0].uri.toString(), agentUri.toString());
			assert.strictEqual(actual[0].source.storage, PromptsStorage.extension);

			registered.dispose();

			// After disposal, the agent should no longer be listed
			const actualAfterDispose = await service.getCustomAgents(CancellationToken.None);
			assert.strictEqual(actualAfterDispose.length, 0);
		});

		test('Canceled prompt file provider is skipped without logging', async () => {
			const extension = {
				identifier: { value: 'test.my-extension' },
				enabledApiProposals: ['chatParticipantPrivate']
			} as unknown as IExtensionDescription;
			const logErrorSpy = sinon.spy(logService, 'error');
			disposables.add(extensionCustomizations.registerPromptFileProvider(extension, PromptsType.instructions, {
				providePromptFiles: async () => { throw new CancellationError(); }
			}));

			disposables.add(toDisposable(() => logErrorSpy.restore()));
			const files = await service.listPromptFilesForStorage(PromptsType.instructions, PromptsStorage.extension, CancellationToken.None);
			assert.deepStrictEqual({ files, errorCalls: logErrorSpy.callCount }, { files: [], errorCalls: 0 });
		});

		test('Prompt file provider error is logged and skipped', async () => {
			const extension = {
				identifier: { value: 'test.my-extension' },
				enabledApiProposals: ['chatParticipantPrivate']
			} as unknown as IExtensionDescription;
			const logErrorSpy = sinon.spy(logService, 'error');
			disposables.add(extensionCustomizations.registerPromptFileProvider(extension, PromptsType.instructions, {
				providePromptFiles: async () => { throw new Error('provider failed'); }
			}));

			disposables.add(toDisposable(() => logErrorSpy.restore()));
			const files = await service.listPromptFilesForStorage(PromptsType.instructions, PromptsStorage.extension, CancellationToken.None);
			assert.deepStrictEqual({ files, errorCalls: logErrorSpy.callCount }, { files: [], errorCalls: 1 });
		});

		test('Canceled provider listing stops without logging an error', async () => {
			const extension = {
				identifier: { value: 'test.my-extension' },
				enabledApiProposals: ['chatParticipantPrivate']
			} as unknown as IExtensionDescription;
			const cancellationTokenSource = disposables.add(new CancellationTokenSource());
			let secondProviderCalled = false;
			disposables.add(extensionCustomizations.registerPromptFileProvider(extension, PromptsType.agent, {
				providePromptFiles: async () => {
					cancellationTokenSource.cancel();
					throw new CancellationError();
				}
			}));
			disposables.add(extensionCustomizations.registerPromptFileProvider(extension, PromptsType.agent, {
				providePromptFiles: async () => {
					secondProviderCalled = true;
					return [];
				}
			}));
			const errorSpy = sinon.spy(logService, 'error');

			disposables.add(toDisposable(() => errorSpy.restore()));
			// Cancellation must surface as an error rather than an empty result,
			// otherwise it gets cached as "no prompt files".
			await assert.rejects(
				service.listPromptFiles(PromptsType.agent, cancellationTokenSource.token),
				CancellationError,
			);

			assert.deepStrictEqual({
				secondProviderCalled,
				errorCount: errorSpy.callCount,
			}, {
				secondProviderCalled: false,
				errorCount: 0,
			});
		});

		test('does not cache a partial result when a provider swallows cancellation', async () => {
			const extension = {
				identifier: { value: 'test.my-extension' },
				enabledApiProposals: ['chatParticipantPrivate']
			} as unknown as IExtensionDescription;
			// Block standalone files so the provider is the only cancellation source.
			testConfigService.setUserConfiguration(COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG, true);
			fireConfigChange(testConfigService, COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG);

			const agentUri = URI.parse('file://extensions/my-extension/provided.agent.md');
			const cancellationTokenSource = disposables.add(new CancellationTokenSource());
			let providerCalls = 0;
			disposables.add(extensionCustomizations.registerPromptFileProvider(extension, PromptsType.agent, {
				providePromptFiles: async () => {
					providerCalls++;
					if (providerCalls === 1) {
						// Cancel without throwing, the way the provider loop bails out.
						cancellationTokenSource.cancel();
						return [];
					}
					return [{ uri: agentUri }];
				}
			}));

			await assert.rejects(service.listPromptFiles(PromptsType.agent, cancellationTokenSource.token), CancellationError);

			const files = await service.listPromptFiles(PromptsType.agent, CancellationToken.None);

			assert.deepStrictEqual(
				files.map(file => file.uri.toString()),
				[agentUri.toString()],
			);
		});

		test('Contributed agent file that does not exist should not crash', async () => {
			const nonExistentUri = URI.parse('file://extensions/my-extension/nonexistent.agent.md');
			const existingUri = URI.parse('file://extensions/my-extension/existing.agent.md');
			const extension = {
				identifier: { value: 'test.my-extension' }
			} as unknown as IExtensionDescription;

			// Only create the existing file
			await mockFiles(fileService, [
				{
					path: existingUri.path,
					contents: [
						'---',
						'name: \'Existing Agent\'',
						'description: \'An agent that exists\'',
						'---',
						'I am an existing agent.',
					]
				}
			]);

			// Register both agents (one exists, one doesn't)
			const registered1 = extensionCustomizations.registerContributedFile(
				PromptsType.agent,
				nonExistentUri,
				extension,
				'NonExistent Agent',
				'An agent that does not exist',
			);

			const registered2 = extensionCustomizations.registerContributedFile(
				PromptsType.agent,
				existingUri,
				extension,
				'Existing Agent',
				'An agent that exists',
			);

			// Verify that getCustomAgents doesn't crash and returns only the valid agent
			const agents = await service.getCustomAgents(CancellationToken.None);

			// Should only get the existing agent, not the non-existent one
			assert.strictEqual(agents.length, 1, 'Should only return the agent that exists');
			assert.strictEqual(agents[0].name, 'Existing Agent');
			assert.strictEqual(agents[0].description, 'An agent that exists');
			assert.strictEqual(agents[0].uri.toString(), existingUri.toString());

			registered1.dispose();
			registered2.dispose();
		});

		test('Contributed file with when clause is filtered inside PromptsService', async () => {
			const uri = URI.parse('file://extensions/my-extension/conditional.instructions.md');
			const extension = {} as IExtensionDescription;
			const contextKeyService = instaService.get(IContextKeyService) as MockContextKeyService;
			const contextMatchesRulesStub = sinon.stub(contextKeyService, 'contextMatchesRules').returns(false);

			const registered = extensionCustomizations.registerContributedFile(
				PromptsType.instructions, uri, extension,
				'Conditional Instructions', 'Only when enabled', 'myFeature.enabled',
			);

			const files = await service.listPromptFiles(PromptsType.instructions, CancellationToken.None);
			assert.strictEqual(files.length, 0, 'Should be filtered out when the when clause does not match');

			registered.dispose();
			contextMatchesRulesStub.restore();

			const enabledContextMatchesRulesStub = sinon.stub(contextKeyService, 'contextMatchesRules').returns(true);
			const enabledRegistration = extensionCustomizations.registerContributedFile(
				PromptsType.instructions, uri, extension,
				'Conditional Instructions', 'Only when enabled', 'myFeature.enabled',
			);

			const enabledFiles = await service.listPromptFiles(PromptsType.instructions, CancellationToken.None);
			assert.strictEqual(enabledFiles.length, 1, 'Should be included when the when clause matches');
			assert.strictEqual(enabledFiles[0].uri.toString(), uri.toString());

			enabledRegistration.dispose();
			enabledContextMatchesRulesStub.restore();
		});

		test('Provider file with when clause is filtered inside PromptsService', async () => {
			const uri = URI.parse('file://extensions/test/myInstruction.instructions.md');
			const extension = {
				identifier: { value: 'test.my-extension' },
				enabledApiProposals: ['chatParticipantPrivate']
			} as unknown as IExtensionDescription;
			const contextKeyService = instaService.get(IContextKeyService) as MockContextKeyService;

			const registered = extensionCustomizations.registerPromptFileProvider(extension, PromptsType.instructions, {
				providePromptFiles: async () => [{ uri, when: 'chatSessionType == local' }]
			});

			const contextMatchesRulesStub = sinon.stub(contextKeyService, 'contextMatchesRules').returns(false);
			const files = await service.listPromptFilesForStorage(PromptsType.instructions, PromptsStorage.extension, CancellationToken.None);
			assert.strictEqual(files.length, 0, 'Should be filtered out when the when clause does not match');
			contextMatchesRulesStub.restore();

			const enabledContextMatchesRulesStub = sinon.stub(contextKeyService, 'contextMatchesRules').returns(true);
			const enabledFiles = await service.listPromptFilesForStorage(PromptsType.instructions, PromptsStorage.extension, CancellationToken.None);
			assert.strictEqual(enabledFiles.length, 1, 'Should be included when the when clause matches');
			assert.strictEqual(enabledFiles[0].uri.toString(), uri.toString());
			enabledContextMatchesRulesStub.restore();

			registered.dispose();
		});

		test('Provider when keys invalidate cached results when context changes', async () => {
			const contextKeyService = disposables.add(new TestPromptContextKeyService());
			instaService.stub(IContextKeyService, contextKeyService);
			const promptsService = createPromptsService();
			instaService.stub(IPromptsService, promptsService);

			const uri = URI.parse('file://extensions/test/conditional.instructions.md');
			await mockFiles(fileService, [{
				path: uri.path,
				contents: [
					'---',
					'description: "Conditional Instructions"',
					'---',
					'Instruction body',
				],
			}]);

			const extension = {
				identifier: { value: 'test.my-extension' },
				enabledApiProposals: ['chatParticipantPrivate']
			} as unknown as IExtensionDescription;

			const registered = extensionCustomizations.registerPromptFileProvider(extension, PromptsType.instructions, {
				providePromptFiles: async () => [{ uri, when: 'myFeature.enabled' }]
			});

			contextKeyService.setRulesMatch(true);
			const enabledFiles = await promptsService.getInstructionFiles(CancellationToken.None);
			assert.strictEqual(enabledFiles.length, 1, 'Should include the provider instruction when the context matches');

			contextKeyService.setRulesMatch(false);
			contextKeyService.fireDidChangeContext(['myFeature.enabled']);
			const disabledFiles = await promptsService.getInstructionFiles(CancellationToken.None);
			assert.strictEqual(disabledFiles.length, 0, 'Should invalidate the cached provider instruction when the tracked key changes');

			registered.dispose();
		});

		test('Contributed file sessionTypes metadata is preserved in core prompt models', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const agentUri = URI.parse('file://extensions/my-extension/contributed.agent.md');
			const instructionUri = URI.parse('file://extensions/my-extension/contributed.instructions.md');
			const promptUri = URI.parse('file://extensions/my-extension/contributed.prompt.md');
			const skillUri = URI.parse('file://extensions/my-extension/contributed-skill/SKILL.md');
			const extension = {
				identifier: { value: 'test.my-extension' },
			} as IExtensionDescription;
			const sessionTypes = ['copilotcli'];

			await mockFiles(fileService, [
				{
					path: agentUri.path,
					contents: [
						'---',
						'name: "contributed-agent"',
						'description: "Contributed agent"',
						'---',
						'Agent body',
					],
				},
				{
					path: instructionUri.path,
					contents: [
						'---',
						'name: "contributed-instruction"',
						'description: "Contributed instruction"',
						'---',
						'Instruction body',
					],
				},
				{
					path: promptUri.path,
					contents: [
						'---',
						'name: "contributed-prompt"',
						'description: "Contributed prompt"',
						'---',
						'Prompt body',
					],
				},
				{
					path: skillUri.path,
					contents: [
						'---',
						'name: "contributed-skill"',
						'description: "Contributed skill"',
						'---',
						'Skill body',
					],
				},
			]);

			const registrations = [
				extensionCustomizations.registerContributedFile(PromptsType.agent, agentUri, extension, undefined, undefined, undefined, sessionTypes),
				extensionCustomizations.registerContributedFile(PromptsType.instructions, instructionUri, extension, undefined, undefined, undefined, sessionTypes),
				extensionCustomizations.registerContributedFile(PromptsType.prompt, promptUri, extension, undefined, undefined, undefined, sessionTypes),
				extensionCustomizations.registerContributedFile(PromptsType.skill, skillUri, extension, undefined, undefined, undefined, sessionTypes),
			];

			disposables.add(toDisposable(() => {
				for (const registration of registrations) {
					registration.dispose();
				}
			}));
			const agent = (await service.getCustomAgents(CancellationToken.None)).find(item => item.uri.toString() === agentUri.toString());
			const instruction = (await service.getInstructionFiles(CancellationToken.None)).find(item => item.uri.toString() === instructionUri.toString());
			const prompt = (await service.getPromptSlashCommands(CancellationToken.None)).find(item => item.uri.toString() === promptUri.toString());
			const skill = (await service.findAgentSkills(CancellationToken.None))?.find(item => item.uri.toString() === skillUri.toString());

			assert.deepStrictEqual(agent?.sessionTypes, sessionTypes);
			assert.deepStrictEqual(instruction?.sessionTypes, sessionTypes);
			assert.deepStrictEqual(prompt?.sessionTypes, sessionTypes);
			assert.deepStrictEqual(skill?.sessionTypes, sessionTypes);
		});
	});

	suite('disabled built-in skills', () => {
		const builtinRoot = URI.file('/builtin-skills');

		class TestAgenticSkillsService extends NullAgenticSkillsService {
			disabled = new ResourceSet();
			override isBuiltinSkill(uri: URI): boolean { return isEqualOrParent(uri, builtinRoot); }
			override getDisabledSkills(): ResourceSet { return new ResourceSet([...this.disabled]); }
			override setDisabledSkills(uris: ResourceSet): void { this.disabled = new ResourceSet([...uris]); }
		}

		function setup(legacyDisabledSkills: URI[]) {
			const storage = disposables.add(new InMemoryStorageService());
			instaService.stub(IStorageService, storage);
			storeDisabledPromptFiles(storage, `chat.disabledPromptFiles.${PromptsType.skill}`, legacyDisabledSkills);
			const agenticSkills = new TestAgenticSkillsService();
			instaService.stub(IAgenticSkillsService, agenticSkills);
			service.dispose();
			const promptsService = createPromptsService();
			const snapshot = () => ({
				all: [...promptsService.getDisabledPromptFiles(PromptsType.skill)].map(uri => uri.path).sort(),
				own: [...readDisabledPromptFiles(storage, `chat.disabledPromptFiles.${PromptsType.skill}`)].map(uri => uri.path),
				builtin: [...agenticSkills.disabled].map(uri => uri.path),
			});
			return { promptsService, snapshot };
		}

		test('routes disabled built-in skills to the agentic skills service and reports both sets', () => {
			const builtinSkill = URI.joinPath(builtinRoot, 'create-pr/SKILL.md');
			const localSkill = URI.file('/workspace/.github/skills/local/SKILL.md');
			const { promptsService, snapshot } = setup([]);
			promptsService.setDisabledPromptFiles(PromptsType.skill, new ResourceSet([builtinSkill, localSkill]));
			const disabled = snapshot();
			promptsService.setDisabledPromptFiles(PromptsType.skill, new ResourceSet([builtinSkill]));
			assert.deepStrictEqual({ disabled, reenabledLocal: snapshot() }, {
				disabled: { all: [localSkill.path, builtinSkill.path].sort(), own: [localSkill.path], builtin: [builtinSkill.path] },
				reenabledLocal: { all: [builtinSkill.path], own: [], builtin: [builtinSkill.path] },
			});
		});
	});

	suite('extension contribution updates', () => {
		const contributionPoints = [
			{ name: 'chatPromptFiles', type: PromptsType.prompt, path: 'test.prompt.md' },
			{ name: 'chatInstructions', type: PromptsType.instructions, path: 'test.instructions.md' },
			{ name: 'chatAgents', type: PromptsType.agent, path: 'test.agent.md' },
			{ name: 'chatSkills', type: PromptsType.skill, path: 'test-skill/SKILL.md' },
		] as const;

		setup(() => {
			disposables.add(instaService.createInstance(ChatPromptFilesExtensionPointHandler));
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});
		});

		teardown(() => {
			for (const { name } of contributionPoints) {
				ExtensionsRegistry.getExtensionPoints().find(point => point.name === name)!.acceptUsers([]);
			}
		});

		function extension(version: string, location = `/extensions/test.extension-${version}`): IExtensionDescription {
			return {
				identifier: new ExtensionIdentifier('test.extension'),
				name: 'extension',
				publisher: 'test',
				description: 'Extension description',
				version,
				engines: { vscode: '*' },
				targetPlatform: TargetPlatform.UNDEFINED,
				isBuiltin: false,
				isUserBuiltin: false,
				isUnderDevelopment: false,
				preRelease: false,
				extensionLocation: URI.file(location),
			};
		}

		function acceptContribution(name: string, description: IExtensionDescription, path: string) {
			acceptContributions(name, description, [{ path, sessionTypes: [description.version] }]);
		}

		function acceptContributions(name: string, description: IExtensionDescription, files: readonly IChatFileContribution[]) {
			const point = ExtensionsRegistry.getExtensionPoints().find(point => point.name === name)!;
			point.acceptUsers([{
				description,
				value: files,
				collector: new ExtensionMessageCollector(message => assert.fail(message.message), description, name),
			}]);
		}

		async function writeContribution(description: IExtensionDescription, path: string) {
			await mockFiles(fileService, [{
				path: URI.joinPath(description.extensionLocation, path).path,
				contents: ['---', 'name: test-skill', `description: Version ${description.version}`, '---', description.version],
			}]);
		}

		for (const { name, type, path } of contributionPoints) {
			test(`refreshes ${name} after an extension version update`, async () => {
				const original = extension('1.0.0');
				const updated = extension('2.0.0');
				await writeContribution(original, path);
				await writeContribution(updated, path);
				acceptContribution(name, original, path);
				await service.listPromptFiles(type, CancellationToken.None);

				acceptContribution(name, updated, path);
				const files = await service.listPromptFilesForStorage(type, PromptsStorage.extension, CancellationToken.None);
				assert.deepStrictEqual(files.map(file => ({
					uri: file.uri.path,
					sessionTypes: file.sessionTypes,
				})), [{
					uri: URI.joinPath(updated.extensionLocation, path).path,
					sessionTypes: ['2.0.0'],
				}]);
			});

			test(`diffs individual ${name} files without reregistering unchanged files`, async () => {
				const description = extension('1.0.0');
				const removedPath = `removed/${path}`;
				const changedPath = `changed/${path}`;
				const addedPath = `added/${path}`;
				for (const filePath of [path, removedPath, changedPath, addedPath]) {
					await writeContribution(description, filePath);
				}
				const register = sinon.spy(extensionCustomizations, 'registerContributedFile');
				disposables.add(toDisposable(() => register.restore()));
				acceptContributions(name, description, [
					{ path },
					{ path: removedPath },
					{ path: changedPath, sessionTypes: ['old'] },
				]);
				await service.listPromptFilesForStorage(type, PromptsStorage.extension, CancellationToken.None);
				const unchangedDispose = sinon.spy(register.getCall(0).returnValue, 'dispose');
				const removedDispose = sinon.spy(register.getCall(1).returnValue, 'dispose');
				const changedDispose = sinon.spy(register.getCall(2).returnValue, 'dispose');
				try {
					register.resetHistory();
					acceptContributions(name, { ...description }, [
						{ path: `./${path}` },
						{ path: addedPath },
						{ path: changedPath, sessionTypes: ['new'] },
					]);
					const files = await service.listPromptFilesForStorage(type, PromptsStorage.extension, CancellationToken.None);
					assert.deepStrictEqual({
						registered: register.args.map(([, uri]) => uri.path),
						disposed: [unchangedDispose.callCount, removedDispose.callCount, changedDispose.callCount],
						files: files.map(file => ({ uri: file.uri.path, sessionTypes: file.sessionTypes })),
					}, {
						registered: [
							URI.joinPath(description.extensionLocation, addedPath).path,
							URI.joinPath(description.extensionLocation, changedPath).path,
						],
						disposed: [0, 1, 1],
						files: [
							{ uri: URI.joinPath(description.extensionLocation, path).path, sessionTypes: undefined },
							{ uri: URI.joinPath(description.extensionLocation, addedPath).path, sessionTypes: undefined },
							{ uri: URI.joinPath(description.extensionLocation, changedPath).path, sessionTypes: ['new'] },
						],
					});
				} finally {
					unchangedDispose.restore();
					removedDispose.restore();
					changedDispose.restore();
				}
			});
		}

		test('invalidates cached skills and slash commands after an extension update', async () => {
			const path = 'test-skill/SKILL.md';
			const original = extension('1.0.0');
			const updated = extension('2.0.0');
			await writeContribution(original, path);
			await writeContribution(updated, path);
			acceptContribution('chatSkills', original, path);
			await service.findAgentSkills(CancellationToken.None);
			await service.getPromptSlashCommands(CancellationToken.None);

			acceptContribution('chatSkills', updated, path);
			const skills = await service.findAgentSkills(CancellationToken.None);
			const commands = await service.getPromptSlashCommands(CancellationToken.None);
			const expected = [{
				uri: URI.joinPath(updated.extensionLocation, path).path,
				description: 'Version 2.0.0',
			}];
			assert.deepStrictEqual({
				skills: skills?.map(skill => ({ uri: skill.uri.path, description: skill.description })),
				commands: commands.map(command => ({ uri: command.uri.path, description: command.description })),
			}, { skills: expected, commands: expected });
		});

		test('replaces contributions at the same location before registering the new version', async () => {
			const path = 'test-skill/SKILL.md';
			const original = extension('1.0.0', '/extensions/test.extension');
			const updated = { ...extension('2.0.0', '/extensions/test.extension'), description: 'Updated extension description' };
			await writeContribution(original, path);
			acceptContribution('chatSkills', original, path);
			await service.findAgentSkills(CancellationToken.None);

			await writeContribution(updated, path);
			acceptContribution('chatSkills', updated, path);
			const skills = await service.findAgentSkills(CancellationToken.None);
			assert.deepStrictEqual(skills?.map(skill => skill.description), ['Version 2.0.0']);
		});

		test('refreshes contributions when the installation location changes without a version change', async () => {
			const path = 'test-skill/SKILL.md';
			const original = extension('1.0.0', '/extensions/original');
			const updated = extension('1.0.0', '/extensions/relocated');
			await writeContribution(original, path);
			await writeContribution(updated, path);
			acceptContribution('chatSkills', original, path);
			await service.findAgentSkills(CancellationToken.None);

			acceptContribution('chatSkills', updated, path);
			const skills = await service.findAgentSkills(CancellationToken.None);
			assert.deepStrictEqual(skills?.map(skill => skill.uri.path), ['/extensions/relocated/test-skill/SKILL.md']);
		});

		test('does not reregister recreated extension metadata and removes uninstalled contributions', async () => {
			const path = 'test-skill/SKILL.md';
			const description = extension('1.0.0');
			await writeContribution(description, path);
			acceptContribution('chatSkills', description, path);
			await service.findAgentSkills(CancellationToken.None);
			const register = sinon.spy(extensionCustomizations, 'registerContributedFile');
			disposables.add(toDisposable(() => register.restore()));
			acceptContribution('chatSkills', {
				...description,
				identifier: new ExtensionIdentifier('TEST.extension'),
				description: 'Updated extension description',
			}, path);
			ExtensionsRegistry.getExtensionPoints().find(point => point.name === 'chatSkills')!.acceptUsers([]);
			assert.deepStrictEqual({
				registrations: register.callCount,
				skills: await service.findAgentSkills(CancellationToken.None),
			}, { registrations: 0, skills: [] });
		});
	});

	suite('listPromptFiles - parent repo folder', () => {
		test('should find prompts, instructions, and agents in a parent repo folder', async () => {
			const parentFolder = '/repos/collect-prompt-parent-test';
			const rootFolder = `${parentFolder}/repo`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			await mockFiles(fileService, [
				// .git in parent marks it as a repo root
				{
					path: `${parentFolder}/.git/HEAD`,
					contents: ['ref: refs/heads/main'],
				},
				// Applying instruction in parent
				{
					path: `${parentFolder}/.github/instructions/typescript.instructions.md`,
					contents: [
						'---',
						'description: \'Parent TypeScript instructions\'',
						'applyTo: "**/*.ts"',
						'---',
						'Parent TypeScript coding standards',
					]
				},
				// Prompt file in parent
				{
					path: `${parentFolder}/.github/prompts/help.prompt.md`,
					contents: [
						'---',
						'description: \'Parent help prompt\'',
						'---',
						'Help the user with their question',
					]
				},
				// Agent file in parent
				{
					path: `${parentFolder}/.github/agents/reviewer.agent.md`,
					contents: [
						'---',
						'description: \'Parent code reviewer agent\'',
						'---',
						'You are a code reviewer',
					]
				},
				{
					path: `${rootFolder}/src/file.ts`,
					contents: ['console.log("test");'],
				},
			]);



			await testConfigService.setUserConfiguration(PromptsConfig.INCLUDE_APPLYING_INSTRUCTIONS, true);
			await testConfigService.setUserConfiguration(PromptsConfig.USE_CUSTOMIZATIONS_IN_PARENT_REPOS, false);

			// With parent search disabled, should not find parent files
			let promptFiles = await service.listPromptFiles(PromptsType.prompt, CancellationToken.None);
			let agentFiles = await service.listPromptFiles(PromptsType.agent, CancellationToken.None);
			let instructionFiles = await service.listPromptFiles(PromptsType.instructions, CancellationToken.None);

			assert.ok(!promptFiles.some(f => f.uri.path.includes(parentFolder)), 'Should not find parent prompt files when parent search is disabled');
			assert.ok(!agentFiles.some(f => f.uri.path.includes(parentFolder)), 'Should not find parent agent files when parent search is disabled');
			assert.ok(!instructionFiles.some(f => f.uri.path.includes(parentFolder)), 'Should not find parent instruction files when parent search is disabled');

			// With parent search enabled, should find parent files
			testConfigService.setUserConfiguration(PromptsConfig.USE_CUSTOMIZATIONS_IN_PARENT_REPOS, true);
			fireConfigChange(testConfigService, PromptsConfig.USE_CUSTOMIZATIONS_IN_PARENT_REPOS);

			promptFiles = await service.listPromptFiles(PromptsType.prompt, CancellationToken.None);
			agentFiles = await service.listPromptFiles(PromptsType.agent, CancellationToken.None);
			instructionFiles = await service.listPromptFiles(PromptsType.instructions, CancellationToken.None);

			const promptPaths = promptFiles.map(f => f.uri.path);
			const agentPaths = agentFiles.map(f => f.uri.path);
			const instructionPaths = instructionFiles.map(f => f.uri.path);

			assert.ok(promptPaths.includes(`${parentFolder}/.github/prompts/help.prompt.md`), 'Should find parent prompt file when parent search is enabled');
			assert.ok(agentPaths.includes(`${parentFolder}/.github/agents/reviewer.agent.md`), 'Should find parent agent file when parent search is enabled');
			assert.ok(instructionPaths.includes(`${parentFolder}/.github/instructions/typescript.instructions.md`), 'Should find parent instruction file when parent search is enabled');
		});

		test('should not find files in an untrusted parent repo folder', async () => {
			const parentFolder = '/repos/untrusted-parent-test';
			const rootFolder = `${parentFolder}/repo`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			await mockFiles(fileService, [
				// .git in parent marks it as a repo root
				{
					path: `${parentFolder}/.git/HEAD`,
					contents: ['ref: refs/heads/main'],
				},
				// Applying instruction in parent
				{
					path: `${parentFolder}/.github/instructions/typescript.instructions.md`,
					contents: [
						'---',
						'description: \'Parent TypeScript instructions\'',
						'applyTo: "**/*.ts"',
						'---',
						'Parent TypeScript coding standards',
					]
				},
				// Prompt file in parent
				{
					path: `${parentFolder}/.github/prompts/help.prompt.md`,
					contents: [
						'---',
						'description: \'Parent help prompt\'',
						'---',
						'Help the user with their question',
					]
				},
				// Agent file in parent
				{
					path: `${parentFolder}/.github/agents/reviewer.agent.md`,
					contents: [
						'---',
						'description: \'Parent code reviewer agent\'',
						'---',
						'You are a code reviewer',
					]
				},
				{
					path: `${rootFolder}/src/file.ts`,
					contents: ['console.log("test");'],
				},
			]);

			testConfigService.setUserConfiguration(PromptsConfig.INCLUDE_APPLYING_INSTRUCTIONS, true);
			testConfigService.setUserConfiguration(PromptsConfig.USE_CUSTOMIZATIONS_IN_PARENT_REPOS, true);
			fireConfigChange(testConfigService, PromptsConfig.INCLUDE_APPLYING_INSTRUCTIONS, PromptsConfig.USE_CUSTOMIZATIONS_IN_PARENT_REPOS);


			// Mark the parent repo root as untrusted
			workspaceTrustService.getUriTrustInfo = (uri: URI) => {
				if (uri.path === parentFolder) {
					return Promise.resolve({ trusted: false, uri });
				}
				return Promise.resolve({ trusted: true, uri });
			};

			const promptFiles = await service.listPromptFiles(PromptsType.prompt, CancellationToken.None);
			const agentFiles = await service.listPromptFiles(PromptsType.agent, CancellationToken.None);
			const instructionFiles = await service.listPromptFiles(PromptsType.instructions, CancellationToken.None);

			assert.ok(!promptFiles.some(f => f.uri.path.includes(parentFolder)), 'Should not find parent prompt files when parent repo is untrusted');
			assert.ok(!agentFiles.some(f => f.uri.path.includes(parentFolder)), 'Should not find parent agent files when parent repo is untrusted');
			assert.ok(!instructionFiles.some(f => f.uri.path.includes(parentFolder)), 'Should not find parent instruction files when parent repo is untrusted');
		});
	});

	test('Instructions provider', async () => {
		const instructionUri = URI.parse('file://extensions/my-extension/myInstruction.instructions.md');
		const extension = {
			identifier: { value: 'test.my-extension' },
			enabledApiProposals: ['chatParticipantPrivate']
		} as unknown as IExtensionDescription;

		// Mock the instruction file content
		await mockFiles(fileService, [
			{
				path: instructionUri.path,
				contents: [
					'# Test instruction content'
				]
			}
		]);

		const provider = {
			providePromptFiles: async (_context: IPromptFileContext, _token: CancellationToken) => {
				return [
					{
						uri: instructionUri
					}
				];
			}
		};

		const registered = extensionCustomizations.registerPromptFileProvider(extension, PromptsType.instructions, provider);

		const actual = await service.listPromptFiles(PromptsType.instructions, CancellationToken.None);
		const providerInstruction = actual.find(i => i.uri.toString() === instructionUri.toString());

		assert.ok(providerInstruction, 'Provider instruction should be found');
		assert.strictEqual(providerInstruction!.uri.toString(), instructionUri.toString());
		assert.strictEqual(providerInstruction!.storage, PromptsStorage.extension);
		assert.strictEqual(providerInstruction!.source, PromptFileSource.ExtensionAPI);

		registered.dispose();

		// After disposal, the instruction should no longer be listed
		const actualAfterDispose = await service.listPromptFiles(PromptsType.instructions, CancellationToken.None);
		const foundAfterDispose = actualAfterDispose.find(i => i.uri.toString() === instructionUri.toString());
		assert.strictEqual(foundAfterDispose, undefined);
	});

	test('Provider sessionTypes metadata is preserved in core prompt models', async () => {
		testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
		testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

		const agentUri = URI.parse('file://extensions/my-extension/enabled.agent.md');
		const instructionUri = URI.parse('file://extensions/my-extension/enabled.instructions.md');
		const promptUri = URI.parse('file://extensions/my-extension/enabled.prompt.md');
		const skillUri = URI.parse('file://extensions/my-extension/enabled-skill/SKILL.md');
		const extension = {
			identifier: { value: 'test.my-extension' },
			enabledApiProposals: ['chatParticipantPrivate']
		} as unknown as IExtensionDescription;

		const sessionTypes = ['copilotcli'];

		await mockFiles(fileService, [
			{
				path: agentUri.path,
				contents: [
					'---',
					'name: "enabled-agent"',
					'description: "An enabled agent"',
					'---',
					'Agent body',
				]
			},
			{
				path: instructionUri.path,
				contents: [
					'---',
					'name: "enabled-instruction"',
					'description: "An enabled instruction"',
					'---',
					'Instruction body',
				]
			},
			{
				path: promptUri.path,
				contents: [
					'---',
					'name: "enabled-prompt"',
					'description: "An enabled prompt"',
					'---',
					'Prompt body',
				]
			},
			{
				path: skillUri.path,
				contents: [
					'---',
					'name: "enabled-skill"',
					'description: "An enabled skill"',
					'---',
					'Skill body',
				]
			},
		]);

		const registrations = [
			extensionCustomizations.registerPromptFileProvider(extension, PromptsType.agent, {
				providePromptFiles: async () => [{ uri: agentUri, sessionTypes }]
			}),
			extensionCustomizations.registerPromptFileProvider(extension, PromptsType.instructions, {
				providePromptFiles: async () => [{ uri: instructionUri, sessionTypes }]
			}),
			extensionCustomizations.registerPromptFileProvider(extension, PromptsType.prompt, {
				providePromptFiles: async () => [{ uri: promptUri, sessionTypes }]
			}),
			extensionCustomizations.registerPromptFileProvider(extension, PromptsType.skill, {
				providePromptFiles: async () => [{ uri: skillUri, sessionTypes }]
			}),
		];

		disposables.add(toDisposable(() => {
			for (const registration of registrations) {
				registration.dispose();
			}
		}));
		const agent = (await service.getCustomAgents(CancellationToken.None)).find(item => item.uri.toString() === agentUri.toString());
		const instruction = (await service.getInstructionFiles(CancellationToken.None)).find(item => item.uri.toString() === instructionUri.toString());
		const prompt = (await service.getPromptSlashCommands(CancellationToken.None)).find(item => item.uri.toString() === promptUri.toString());
		const skill = (await service.findAgentSkills(CancellationToken.None))?.find(item => item.uri.toString() === skillUri.toString());

		assert.deepStrictEqual(agent?.sessionTypes, sessionTypes);
		assert.deepStrictEqual(instruction?.sessionTypes, sessionTypes);
		assert.deepStrictEqual(prompt?.sessionTypes, sessionTypes);
		assert.deepStrictEqual(skill?.sessionTypes, sessionTypes);
	});

	test('Prompt file provider', async () => {
		const promptUri = URI.parse('file://extensions/my-extension/myPrompt.prompt.md');
		const extension = {
			identifier: { value: 'test.my-extension' },
			enabledApiProposals: ['chatParticipantPrivate']
		} as unknown as IExtensionDescription;

		// Mock the prompt file content
		await mockFiles(fileService, [
			{
				path: promptUri.path,
				contents: [
					'# Test prompt content'
				]
			}
		]);

		const provider = {
			providePromptFiles: async (_context: IPromptFileContext, _token: CancellationToken) => {
				return [
					{
						uri: promptUri
					}
				];
			}
		};

		const registered = extensionCustomizations.registerPromptFileProvider(extension, PromptsType.prompt, provider);

		const actual = await service.listPromptFiles(PromptsType.prompt, CancellationToken.None);
		const providerPrompt = actual.find(i => i.uri.toString() === promptUri.toString());

		assert.ok(providerPrompt, 'Provider prompt should be found');
		assert.strictEqual(providerPrompt!.uri.toString(), promptUri.toString());
		assert.strictEqual(providerPrompt!.storage, PromptsStorage.extension);
		assert.strictEqual(providerPrompt!.source, PromptFileSource.ExtensionAPI);

		registered.dispose();

		// After disposal, the prompt should no longer be listed
		const actualAfterDispose = await service.listPromptFiles(PromptsType.prompt, CancellationToken.None);
		const foundAfterDispose = actualAfterDispose.find(i => i.uri.toString() === promptUri.toString());
		assert.strictEqual(foundAfterDispose, undefined);
	});

	test('Skill file provider', async () => {
		const skillUri = URI.parse('file://extensions/my-extension/mySkill/SKILL.md');
		const extension = {
			identifier: { value: 'test.my-extension' },
			enabledApiProposals: ['chatParticipantPrivate']
		} as unknown as IExtensionDescription;

		// Mock the skill file content
		await mockFiles(fileService, [
			{
				path: skillUri.path,
				contents: [
					'---',
					'name: "My Custom Skill"',
					'description: "A custom skill from provider"',
					'---',
					'Custom skill content.',
				]
			}
		]);

		const provider = {
			providePromptFiles: async (_context: IPromptFileContext, _token: CancellationToken) => {
				return [
					{
						uri: skillUri
					}
				];
			}
		};

		const registered = extensionCustomizations.registerPromptFileProvider(extension, PromptsType.skill, provider);

		const actual = await service.listPromptFiles(PromptsType.skill, CancellationToken.None);
		const providerSkill = actual.find(i => i.uri.toString() === skillUri.toString());

		assert.ok(providerSkill, 'Provider skill should be found');
		assert.strictEqual(providerSkill!.uri.toString(), skillUri.toString());
		assert.strictEqual(providerSkill!.storage, PromptsStorage.extension);
		assert.strictEqual(providerSkill!.source, PromptFileSource.ExtensionAPI);

		registered.dispose();

		// After disposal, the skill should no longer be listed
		const actualAfterDispose = await service.listPromptFiles(PromptsType.skill, CancellationToken.None);
		const foundAfterDispose = actualAfterDispose.find(i => i.uri.toString() === skillUri.toString());
		assert.strictEqual(foundAfterDispose, undefined);
	});

	suite('findAgentSkills', () => {
		teardown(() => {
			sinon.restore();
		});

		test('should return undefined when USE_AGENT_SKILLS is disabled', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, false);

			const result = await service.findAgentSkills(CancellationToken.None);
			assert.strictEqual(result, undefined);
		});

		test('should find skills in workspace and user home', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'agent-skills-test';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Create mock filesystem with skills in both .github/skills and .claude/skills
			// Folder names must match the skill names exactly (per agentskills.io specification)
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/skills/GitHub Skill 1/SKILL.md`,
					contents: [
						'---',
						'name: "GitHub Skill 1"',
						'description: "A GitHub skill for testing"',
						'---',
						'This is GitHub skill 1 content',
					],
				},
				{
					path: `${rootFolder}/.claude/skills/Claude Skill 1/SKILL.md`,
					contents: [
						'---',
						'name: "Claude Skill 1"',
						'description: "A Claude skill for testing"',
						'---',
						'This is Claude skill 1 content',
					],
				},
				{
					path: `${rootFolder}/.claude/skills/invalid-skill/SKILL.md`,
					contents: [
						'---',
						'description: "Invalid skill, no name"',
						'---',
						'This is invalid skill content',
					],
				},
				{
					path: `${rootFolder}/.github/skills/not-a-skill-dir/README.md`,
					contents: ['This is not a skill'],
				},
				{
					path: '/home/user/.claude/skills/Personal Skill 1/SKILL.md',
					contents: [
						'---',
						'name: "Personal Skill 1"',
						'description: "A personal skill for testing"',
						'---',
						'This is personal skill 1 content',
					],
				},
				{
					path: '/home/user/.claude/skills/not-a-skill/other-file.md',
					contents: ['Not a skill file'],
				},
				{
					path: '/home/user/.copilot/skills/Copilot Skill 1/SKILL.md',
					contents: [
						'---',
						'name: "Copilot Skill 1"',
						'description: "A Copilot skill for testing"',
						'---',
						'This is Copilot skill 1 content',
					],
				},
			]);

			const allResult = await service.findAgentSkills(CancellationToken.None);

			assert.ok(allResult, 'Should return results when agent skills are enabled');
			const result = allResult;
			assert.strictEqual(result.length, 5, 'Should find 5 skills total');

			// Check project skills (both from .github/skills and .claude/skills)
			const projectSkills = result.filter(skill => skill.storage === PromptsStorage.local);
			assert.strictEqual(projectSkills.length, 3, 'Should find 3 project skills');

			const githubSkill1 = projectSkills.find(skill => skill.name === 'GitHub Skill 1');
			assert.ok(githubSkill1, 'Should find GitHub skill 1');
			assert.strictEqual(githubSkill1.description, 'A GitHub skill for testing');
			assert.strictEqual(githubSkill1.uri.path, `${rootFolder}/.github/skills/GitHub Skill 1/SKILL.md`);

			const claudeSkill1 = projectSkills.find(skill => skill.name === 'Claude Skill 1');
			assert.ok(claudeSkill1, 'Should find Claude skill 1');
			assert.strictEqual(claudeSkill1.description, 'A Claude skill for testing');
			assert.strictEqual(claudeSkill1.uri.path, `${rootFolder}/.claude/skills/Claude Skill 1/SKILL.md`);

			// The invalid-skill (no name attribute) should now use folder name as fallback
			const invalidSkill = projectSkills.find(skill => skill.name === 'invalid-skill');
			assert.ok(invalidSkill, 'Should find invalid-skill using folder name as fallback');
			assert.strictEqual(invalidSkill.description, 'Invalid skill, no name');
			assert.strictEqual(invalidSkill.uri.path, `${rootFolder}/.claude/skills/invalid-skill/SKILL.md`);

			// Check personal skills
			const personalSkills = result.filter(skill => skill.storage === PromptsStorage.user);
			assert.strictEqual(personalSkills.length, 2, 'Should find 2 personal skills');

			const personalSkill1 = personalSkills.find(skill => skill.name === 'Personal Skill 1');
			assert.ok(personalSkill1, 'Should find Personal Skill 1');
			assert.strictEqual(personalSkill1.description, 'A personal skill for testing');
			assert.strictEqual(personalSkill1.uri.path, '/home/user/.claude/skills/Personal Skill 1/SKILL.md');

			const copilotSkill1 = personalSkills.find(skill => skill.name === 'Copilot Skill 1');
			assert.ok(copilotSkill1, 'Should find Copilot Skill 1');
			assert.strictEqual(copilotSkill1.description, 'A Copilot skill for testing');
			assert.strictEqual(copilotSkill1.uri.path, '/home/user/.copilot/skills/Copilot Skill 1/SKILL.md');
		});

		test('should handle parsing errors gracefully', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'skills-error-test';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Create mock filesystem with malformed skill file in .github/skills
			// Folder names must match the skill names exactly
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/skills/Valid Skill/SKILL.md`,
					contents: [
						'---',
						'name: "Valid Skill"',
						'description: "A valid skill"',
						'---',
						'Valid skill content',
					],
				},
				{
					path: `${rootFolder}/.claude/skills/invalid-skill/SKILL.md`,
					contents: [
						'---',
						'invalid yaml: [unclosed',
						'---',
						'Invalid skill content',
					],
				},
			]);

			const allResult = await service.findAgentSkills(CancellationToken.None);

			// Should return both skills - the malformed one uses folder name as fallback
			assert.ok(allResult, 'Should return results even with parsing errors');
			const result = allResult;
			assert.strictEqual(result.length, 2, 'Should find 2 skills');

			const validSkill = result.find(s => s.name === 'Valid Skill');
			assert.ok(validSkill, 'Should find the valid skill');
			assert.strictEqual(validSkill.storage, PromptsStorage.local);

			const invalidSkill = result.find(s => s.name === 'invalid-skill');
			assert.ok(invalidSkill, 'Should find skill with folder name as fallback despite malformed YAML');
			assert.strictEqual(invalidSkill.storage, PromptsStorage.local);
		});

		test('should return empty array when no skills found', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);

			const rootFolderName = 'empty-workspace';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Create empty mock filesystem
			await mockFiles(fileService, []);

			const allResult = await service.findAgentSkills(CancellationToken.None);

			assert.ok(allResult, 'Should return results array');
			const result = allResult;
			assert.strictEqual(result.length, 0, 'Should find no skills');
		});

		test('should truncate long names and descriptions', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'truncation-test';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			const longName = 'A'.repeat(100); // Exceeds 64 characters
			const truncatedName = 'A'.repeat(64); // Expected after truncation
			const longDescription = 'B'.repeat(1500); // Exceeds 1024 characters

			await mockFiles(fileService, [
				{
					// Folder name must match the truncated skill name
					path: `${rootFolder}/.github/skills/${truncatedName}/SKILL.md`,
					contents: [
						'---',
						`name: "${longName}"`,
						`description: "${longDescription}"`,
						'---',
						'Skill content',
					],
				},
			]);

			const allResult = await service.findAgentSkills(CancellationToken.None);

			assert.ok(allResult, 'Should return results');
			const result = allResult;
			assert.strictEqual(result.length, 1, 'Should find 1 skill');
			assert.strictEqual(result[0].name.length, 64, 'Name should be truncated to 64 characters');
			assert.strictEqual(result[0].description?.length, 1024, 'Description should be truncated to 1024 characters');
		});

		test('should remove XML tags from name and description', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'xml-test';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Folder name must match the sanitized skill name (with XML tags removed)
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/skills/Skill with XML tags/SKILL.md`,
					contents: [
						'---',
						'name: "Skill <b>with</b> <em>XML</em> tags"',
						'description: "Description with <strong>HTML</strong> and <span>other</span> tags"',
						'---',
						'Skill content',
					],
				},
			]);

			const allResult = await service.findAgentSkills(CancellationToken.None);

			assert.ok(allResult, 'Should return results');
			const result = allResult;
			assert.strictEqual(result.length, 1, 'Should find 1 skill');
			assert.strictEqual(result[0].name, 'Skill with XML tags', 'XML tags should be removed from name');
			assert.strictEqual(result[0].description, 'Description with HTML and other tags', 'XML tags should be removed from description');
		});

		test('should handle both truncation and XML removal', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'combined-test';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			const longNameWithXml = '<p>' + 'A'.repeat(100) + '</p>'; // Exceeds 64 chars and has XML
			const truncatedName = 'A'.repeat(64); // Expected after XML removal and truncation
			const longDescWithXml = '<div>' + 'B'.repeat(1500) + '</div>'; // Exceeds 1024 chars and has XML

			// Folder name must match the fully sanitized skill name
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/skills/${truncatedName}/SKILL.md`,
					contents: [
						'---',
						`name: "${longNameWithXml}"`,
						`description: "${longDescWithXml}"`,
						'---',
						'Skill content',
					],
				},
			]);

			const allResult = await service.findAgentSkills(CancellationToken.None);

			assert.ok(allResult, 'Should return results');
			const result = allResult;
			assert.strictEqual(result.length, 1, 'Should find 1 skill');
			// XML tags are removed first, then truncation happens
			assert.ok(!result[0].name.includes('<'), 'Name should not contain XML tags');
			assert.ok(!result[0].name.includes('>'), 'Name should not contain XML tags');
			assert.strictEqual(result[0].name.length, 64, 'Name should be truncated to 64 characters');
			assert.ok(!result[0].description?.includes('<'), 'Description should not contain XML tags');
			assert.ok(!result[0].description?.includes('>'), 'Description should not contain XML tags');
			assert.strictEqual(result[0].description?.length, 1024, 'Description should be truncated to 1024 characters');
		});

		test('should skip duplicate skill names and keep first by priority', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'duplicate-skills-test';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Create skills with duplicate names in different locations
			// Workspace skill should be kept (higher priority), user skill should be skipped
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/skills/Duplicate Skill/SKILL.md`,
					contents: [
						'---',
						'name: "Duplicate Skill"',
						'description: "Workspace version"',
						'---',
						'Workspace skill content',
					],
				},
				{
					path: '/home/user/.copilot/skills/Duplicate Skill/SKILL.md',
					contents: [
						'---',
						'name: "Duplicate Skill"',
						'description: "User version - should be skipped"',
						'---',
						'User skill content',
					],
				},
				{
					path: `${rootFolder}/.claude/skills/Unique Skill/SKILL.md`,
					contents: [
						'---',
						'name: "Unique Skill"',
						'description: "A unique skill"',
						'---',
						'Unique skill content',
					],
				},
			]);

			const allResult = await service.findAgentSkills(CancellationToken.None);

			assert.ok(allResult, 'Should return results');
			const result = allResult;
			assert.strictEqual(result.length, 2, 'Should find 2 skills (duplicate skipped)');

			const duplicateSkill = result.find(s => s.name === 'Duplicate Skill');
			assert.ok(duplicateSkill, 'Should find the duplicate skill');
			assert.strictEqual(duplicateSkill.description, 'Workspace version', 'Should keep workspace version (higher priority)');
			assert.strictEqual(duplicateSkill.storage, PromptsStorage.local, 'Should be from workspace');

			const uniqueSkill = result.find(s => s.name === 'Unique Skill');
			assert.ok(uniqueSkill, 'Should find the unique skill');
		});

		test('should prioritize skills by source: workspace > user > extension', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'priority-test';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Create skills from different sources with same name
			await mockFiles(fileService, [
				{
					path: '/home/user/.copilot/skills/Priority Skill/SKILL.md',
					contents: [
						'---',
						'name: "Priority Skill"',
						'description: "User version"',
						'---',
						'User skill content',
					],
				},
				{
					path: `${rootFolder}/.github/skills/Priority Skill/SKILL.md`,
					contents: [
						'---',
						'name: "Priority Skill"',
						'description: "Workspace version - highest priority"',
						'---',
						'Workspace skill content',
					],
				},
			]);

			const allResult = await service.findAgentSkills(CancellationToken.None);

			assert.ok(allResult, 'Should return results');
			const result = allResult;
			assert.strictEqual(result.length, 1, 'Should find 1 skill (duplicates resolved by priority)');
			assert.strictEqual(result[0].description, 'Workspace version - highest priority', 'Workspace should win over user');
			assert.strictEqual(result[0].storage, PromptsStorage.local);
		});

		test('should include skills where name does not match folder name using folder name as fallback', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'name-mismatch-test';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			await mockFiles(fileService, [
				{
					// Folder name "wrong-folder-name" doesn't match skill name "Correct Skill Name"
					path: `${rootFolder}/.github/skills/wrong-folder-name/SKILL.md`,
					contents: [
						'---',
						'name: "Correct Skill Name"',
						'description: "This skill should use folder name as fallback"',
						'---',
						'Skill content',
					],
				},
				{
					// Folder name matches skill name
					path: `${rootFolder}/.github/skills/Valid Skill/SKILL.md`,
					contents: [
						'---',
						'name: "Valid Skill"',
						'description: "This skill should be found"',
						'---',
						'Valid skill content',
					],
				},
			]);

			const allResult = await service.findAgentSkills(CancellationToken.None);

			assert.ok(allResult, 'Should return results');
			const result = allResult;
			assert.strictEqual(result.length, 2, 'Should find both skills');

			const mismatchedSkill = result.find(s => s.name === 'wrong-folder-name');
			assert.ok(mismatchedSkill, 'Should find skill with folder name as fallback');
			assert.strictEqual(mismatchedSkill.description, 'This skill should use folder name as fallback');

			const validSkill = result.find(s => s.name === 'Valid Skill');
			assert.ok(validSkill, 'Should find the valid skill');
		});

		test('should include skills with missing name attribute using folder name as fallback', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'missing-name-test';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/skills/no-name-skill/SKILL.md`,
					contents: [
						'---',
						'description: "This skill has no name attribute"',
						'---',
						'Skill content without name',
					],
				},
				{
					path: `${rootFolder}/.github/skills/Valid Named Skill/SKILL.md`,
					contents: [
						'---',
						'name: "Valid Named Skill"',
						'description: "This skill has a name"',
						'---',
						'Valid skill content',
					],
				},
			]);

			const allResult = await service.findAgentSkills(CancellationToken.None);

			assert.ok(allResult, 'Should return results');
			const result = allResult;
			assert.strictEqual(result.length, 2, 'Should find both skills');

			const noNameSkill = result.find(s => s.name === 'no-name-skill');
			assert.ok(noNameSkill, 'Should find skill with folder name as fallback');
			assert.strictEqual(noNameSkill.description, 'This skill has no name attribute');

			const validSkill = result.find(s => s.name === 'Valid Named Skill');
			assert.ok(validSkill, 'Should find skill with name attribute');
		});

		test('should include extension-provided skills in findAgentSkills', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'extension-skills-test';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			const extensionSkillUri = URI.parse('file://extensions/my-extension/Extension Skill/SKILL.md');
			const extension = {
				identifier: { value: 'test.my-extension' },
				enabledApiProposals: ['chatParticipantPrivate']
			} as unknown as IExtensionDescription;

			// Create workspace skill and extension skill
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/skills/Workspace Skill/SKILL.md`,
					contents: [
						'---',
						'name: "Workspace Skill"',
						'description: "A workspace skill"',
						'---',
						'Workspace skill content',
					],
				},
				{
					path: extensionSkillUri.path,
					contents: [
						'---',
						'name: "Extension Skill"',
						'description: "A skill from extension provider"',
						'---',
						'Extension skill content',
					],
				},
			]);

			const provider = {
				providePromptFiles: async (_context: IPromptFileContext, _token: CancellationToken) => {
					return [{ uri: extensionSkillUri }];
				}
			};

			const registered = extensionCustomizations.registerPromptFileProvider(extension, PromptsType.skill, provider);

			const allResult = await service.findAgentSkills(CancellationToken.None);

			assert.ok(allResult, 'Should return results');
			const result = allResult;
			assert.strictEqual(result.length, 2, 'Should find 2 skills (workspace + extension)');

			const workspaceSkill = result.find(s => s.name === 'Workspace Skill');
			assert.ok(workspaceSkill, 'Should find workspace skill');
			assert.strictEqual(workspaceSkill.storage, PromptsStorage.local);

			const extensionSkill = result.find(s => s.name === 'Extension Skill');
			assert.ok(extensionSkill, 'Should find extension skill');
			assert.strictEqual(extensionSkill.storage, PromptsStorage.extension);

			registered.dispose();
		});

		test('should include contributed skill files in findAgentSkills', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'contributed-skills-test';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			const contributedSkillUri = URI.parse('file://extensions/my-extension/Contributed Skill/SKILL.md');
			const extension = {
				identifier: { value: 'test.my-extension' }
			} as unknown as IExtensionDescription;

			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/skills/Local Skill/SKILL.md`,
					contents: [
						'---',
						'name: "Local Skill"',
						'description: "A local skill"',
						'---',
						'Local skill content',
					],
				},
				{
					path: contributedSkillUri.path,
					contents: [
						'---',
						'name: "Contributed Skill"',
						'description: "A contributed skill from extension"',
						'---',
						'Contributed skill content',
					],
				},
			]);

			const registered = extensionCustomizations.registerContributedFile(
				PromptsType.skill,
				contributedSkillUri,
				extension,
				'Contributed Skill',
				'A contributed skill from extension'
			);

			const allResult = await service.findAgentSkills(CancellationToken.None);

			assert.ok(allResult, 'Should return results');
			const result = allResult;
			assert.strictEqual(result.length, 2, 'Should find 2 skills (local + contributed)');

			const localSkill = result.find(s => s.name === 'Local Skill');
			assert.ok(localSkill, 'Should find local skill');
			assert.strictEqual(localSkill.storage, PromptsStorage.local);

			const contributedSkill = result.find(s => s.name === 'Contributed Skill');
			assert.ok(contributedSkill, 'Should find contributed skill');
			assert.strictEqual(contributedSkill.storage, PromptsStorage.extension);

			registered.dispose();

			// After disposal, only local skill should remain
			const resultAfterDispose = await service.findAgentSkills(CancellationToken.None);
			assert.strictEqual(resultAfterDispose?.length, 1, 'Should find 1 skill after disposal');
			assert.strictEqual(resultAfterDispose?.[0].name, 'Local Skill');
		});

		test('should use folder name for contributed skill with missing name', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'contributed-no-name-test';
			const rootFolder = `/${rootFolderName}`;
			workspaceContextService.setWorkspace(testWorkspace(URI.file(rootFolder)));

			const contributedSkillUri = URI.parse('file://extensions/my-extension/my-skill/SKILL.md');
			const extension = { identifier: { value: 'test.my-extension' } } as unknown as IExtensionDescription;

			await mockFiles(fileService, [
				{
					path: contributedSkillUri.path,
					contents: [
						'---',
						'description: "A skill without a name"',
						'---',
						'Skill content',
					],
				},
			]);

			const registered = extensionCustomizations.registerContributedFile(PromptsType.skill, contributedSkillUri, extension, undefined, undefined);

			const result = await service.findAgentSkills(CancellationToken.None);
			assert.ok(result, 'Should return results');

			const skill = result.find(s => s.name === 'my-skill');
			assert.ok(skill, 'Should find skill using folder name as fallback');
			assert.strictEqual(skill.description, 'A skill without a name');

			registered.dispose();
		});

		test('should accept contributed skill with missing description', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'contributed-no-desc-test';
			const rootFolder = `/${rootFolderName}`;
			workspaceContextService.setWorkspace(testWorkspace(URI.file(rootFolder)));

			const contributedSkillUri = URI.parse('file://extensions/my-extension/no-desc-skill/SKILL.md');
			const extension = { identifier: { value: 'test.my-extension' } } as unknown as IExtensionDescription;

			await mockFiles(fileService, [
				{
					path: contributedSkillUri.path,
					contents: [
						'---',
						'name: "no-desc-skill"',
						'---',
						'Skill content without description',
					],
				},
			]);

			const registered = extensionCustomizations.registerContributedFile(PromptsType.skill, contributedSkillUri, extension, undefined, undefined);

			const result = await service.findAgentSkills(CancellationToken.None);
			assert.ok(result, 'Should return results');

			const skill = result.find(s => s.name === 'no-desc-skill');
			assert.ok(skill, 'Should find skill even without description');
			assert.strictEqual(skill.description, undefined);

			registered.dispose();
		});

		test('should override contributed skill name with folder name on mismatch', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'contributed-mismatch-test';
			const rootFolder = `/${rootFolderName}`;
			workspaceContextService.setWorkspace(testWorkspace(URI.file(rootFolder)));

			const contributedSkillUri = URI.parse('file://extensions/my-extension/actual-folder/SKILL.md');
			const extension = { identifier: { value: 'test.my-extension' } } as unknown as IExtensionDescription;

			await mockFiles(fileService, [
				{
					path: contributedSkillUri.path,
					contents: [
						'---',
						'name: "wrong-name"',
						'description: "A skill with mismatched name"',
						'---',
						'Skill content',
					],
				},
			]);

			const registered = extensionCustomizations.registerContributedFile(PromptsType.skill, contributedSkillUri, extension, undefined, undefined);

			const result = await service.findAgentSkills(CancellationToken.None);
			assert.ok(result, 'Should return results');

			const skill = result.find(s => s.name === 'actual-folder');
			assert.ok(skill, 'Should find skill using folder name instead of mismatched name');
			assert.strictEqual(skill.description, 'A skill with mismatched name');

			registered.dispose();
		});
	});

	suite('getPromptSlashCommands - prompt discovery', () => {
		teardown(() => {
			sinon.restore();
		});

		test('CancellationError from parseNew is skipped without logging', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, false);

			const promptUri = URI.parse('file://extensions/my-extension/cancelled.prompt.md');
			const logErrorSpy = sinon.spy(logService, 'error');
			sinon.stub(service, 'listPromptFiles').callsFake(async (type: PromptsType) => {
				return type === PromptsType.prompt
					? [{ uri: promptUri, storage: PromptsStorage.local, type: PromptsType.prompt } as IPromptPath]
					: [];
			});
			sinon.stub(service, 'parseNew').rejects(new CancellationError());

			const slashCommands = await service.getPromptSlashCommands(CancellationToken.None);
			const discoveryInfo = await service.getDiscoveryInfo(PromptsType.prompt, CancellationToken.None);

			assert.deepStrictEqual(slashCommands, []);
			assert.strictEqual(logErrorSpy.called, false);
			assert.strictEqual(discoveryInfo.files.length, 1);
			assert.strictEqual(discoveryInfo.files[0].status, 'skipped');
			assert.strictEqual(discoveryInfo.files[0].skipReason, 'parse-error');
		});

		test('preserves Unicode characters in prompt slash command names', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, false);

			// allow-any-unicode-next-line
			const name = '龩胤𬭳獫㰜〒６0D狛龫龨截茎疄盷㓝㏄ΩFe佨勵)エ㈱㑺惊龬㈨γ8傐𬨎';
			const promptUri = URI.file(`/workspace/.github/prompts/${name}.prompt.md`);
			workspaceContextService.setWorkspace(testWorkspace(URI.file('/workspace')));
			await mockFiles(fileService, [{ path: promptUri.path, contents: ['Unicode prompt content'] }]);

			const slashCommand = (await service.getPromptSlashCommands(CancellationToken.None)).find(command => isEqual(command.uri, promptUri));
			const resolved = await service.resolvePromptSlashCommand(name, undefined, CancellationToken.None);
			const reopened = await service.parseNew(promptUri, CancellationToken.None);

			assert.deepStrictEqual({
				name: slashCommand?.name,
				valid: service.isValidSlashCommandName(name),
				resolvedUri: resolved?.uri.toString(),
				parsedUri: resolved?.parsedPromptFile?.uri.toString(),
				reopenedUri: reopened.uri.toString(),
			}, {
				name,
				valid: true,
				resolvedUri: promptUri.toString(),
				parsedUri: promptUri.toString(),
				reopenedUri: promptUri.toString(),
			});
		});

		test('sanitizes path separators and whitespace without changing the prompt URI', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, false);
			const promptUri = URI.file('/workspace/.github/prompts/review.prompt.md');
			workspaceContextService.setWorkspace(testWorkspace(URI.file('/workspace')));
			await mockFiles(fileService, [{ path: promptUri.path, contents: ['---', 'name: "review/ security"', '---', 'Review content'] }]);

			const command = (await service.getPromptSlashCommands(CancellationToken.None)).find(command => isEqual(command.uri, promptUri));
			const resolved = await service.resolvePromptSlashCommand('review-security', undefined, CancellationToken.None);
			assert.deepStrictEqual({
				name: command?.name,
				valid: service.isValidSlashCommandName(command?.name ?? ''),
				uri: resolved?.parsedPromptFile?.uri.toString(),
			}, {
				name: 'review-security',
				valid: true,
				uri: promptUri.toString(),
			});
		});

		test('validates Unicode prompt names while excluding separators, whitespace and controls', () => {
			const names = ['review', 'plugin:tool!', '\uFF160', 'cafe\u0301', '\uE234', '', 'review/security', 'review security', 'review\nsecurity', 'review\u0000security'];
			assert.deepStrictEqual(names.map(name => service.isValidSlashCommandName(name)), [true, true, true, true, true, false, false, false, false, false]);
		});
	});

	suite('getPromptSlashCommands - skills', () => {
		teardown(() => {
			sinon.restore();
		});

		test('should include skills from workspace as slash commands', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'slash-commands-workspace-skills';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Create skill files in workspace
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/skills/workspace-skill/SKILL.md`,
					contents: [
						'---',
						'name: "workspace-skill"',
						'description: "A workspace skill that should appear as slash command"',
						'---',
						'Workspace skill content',
					],
				},
				{
					path: `${rootFolder}/.claude/skills/another-skill/SKILL.md`,
					contents: [
						'---',
						'name: "another-skill"',
						'description: "Another skill from workspace"',
						'---',
						'Another skill content',
					],
				},
			]);

			const slashCommands = await service.getPromptSlashCommands(CancellationToken.None);

			const workspaceSkillCommand = slashCommands.find(cmd => cmd.name === 'workspace-skill');
			assert.ok(workspaceSkillCommand, 'Should find workspace skill as slash command');
			assert.strictEqual(workspaceSkillCommand.description, 'A workspace skill that should appear as slash command');
			assert.strictEqual(workspaceSkillCommand.storage, PromptsStorage.local);
			assert.strictEqual(workspaceSkillCommand.type, PromptsType.skill);

			const anotherSkillCommand = slashCommands.find(cmd => cmd.name === 'another-skill');
			assert.ok(anotherSkillCommand, 'Should find another skill as slash command');
			assert.strictEqual(anotherSkillCommand.description, 'Another skill from workspace');
			assert.strictEqual(anotherSkillCommand.storage, PromptsStorage.local);
		});

		test('should deduplicate skills with the same name from symlinked locations', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'slash-commands-symlinked-skills';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// `npx skills` installs to `~/.agents/skills` and symlinks
			// `~/.claude/skills` to it, so the same skill is discovered under two
			// default user locations. They must collapse to a single slash command.
			await mockFiles(fileService, [
				{
					path: '/home/user/.agents/skills/deploy/SKILL.md',
					contents: [
						'---',
						'name: "deploy"',
						'description: "Deploy skill"',
						'---',
						'Deploy skill content',
					],
				},
				{
					path: '/home/user/.claude/skills/deploy/SKILL.md',
					contents: [
						'---',
						'name: "deploy"',
						'description: "Deploy skill"',
						'---',
						'Deploy skill content',
					],
				},
			]);

			const slashCommands = await service.getPromptSlashCommands(CancellationToken.None);

			const deployCommands = slashCommands.filter(cmd => cmd.name === 'deploy');
			assert.strictEqual(deployCommands.length, 1, 'Duplicated skill should appear only once as a slash command');
		});

		test('should include skills from user storage as slash commands', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'slash-commands-user-skills';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Create skill files in user storage (personal skills)
			await mockFiles(fileService, [
				{
					path: '/home/user/.copilot/skills/personal-skill/SKILL.md',
					contents: [
						'---',
						'name: "personal-skill"',
						'description: "A personal skill from user storage"',
						'---',
						'Personal skill content',
					],
				},
				{
					path: '/home/user/.claude/skills/claude-personal/SKILL.md',
					contents: [
						'---',
						'name: "claude-personal"',
						'description: "A Claude personal skill"',
						'---',
						'Claude personal skill content',
					],
				},
			]);

			const slashCommands = await service.getPromptSlashCommands(CancellationToken.None);

			const personalSkillCommand = slashCommands.find(cmd => cmd.name === 'personal-skill');
			assert.ok(personalSkillCommand, 'Should find personal skill as slash command');
			assert.strictEqual(personalSkillCommand.description, 'A personal skill from user storage');
			assert.strictEqual(personalSkillCommand.storage, PromptsStorage.user);
			assert.strictEqual(personalSkillCommand.type, PromptsType.skill);

			const claudePersonalCommand = slashCommands.find(cmd => cmd.name === 'claude-personal');
			assert.ok(claudePersonalCommand, 'Should find Claude personal skill as slash command');
			assert.strictEqual(claudePersonalCommand.description, 'A Claude personal skill');
			assert.strictEqual(claudePersonalCommand.storage, PromptsStorage.user);
		});

		test('should include skills from extension providers as slash commands', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'slash-commands-provider-skills';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			const providerSkillUri = URI.parse('file://extensions/my-extension/provider-skill/SKILL.md');
			const extension = {
				identifier: { value: 'test.my-extension' },
				enabledApiProposals: ['chatParticipantPrivate']
			} as unknown as IExtensionDescription;

			// Mock the skill file content
			await mockFiles(fileService, [
				{
					path: providerSkillUri.path,
					contents: [
						'---',
						'name: "provider-skill"',
						'description: "A skill from extension provider"',
						'---',
						'Provider skill content',
					],
				},
			]);

			const provider = {
				providePromptFiles: async (_context: IPromptFileContext, _token: CancellationToken) => {
					return [{ uri: providerSkillUri }];
				}
			};

			const registered = extensionCustomizations.registerPromptFileProvider(extension, PromptsType.skill, provider);

			const slashCommands = await service.getPromptSlashCommands(CancellationToken.None);

			const providerSkillCommand = slashCommands.find(cmd => cmd.name === 'provider-skill');
			assert.ok(providerSkillCommand, 'Should find provider skill as slash command');
			assert.strictEqual(providerSkillCommand.description, 'A skill from extension provider');
			assert.strictEqual(providerSkillCommand.storage, PromptsStorage.extension);
			assert.strictEqual(providerSkillCommand.type, PromptsType.skill);
			assert.strictEqual(providerSkillCommand.source, PromptFileSource.ExtensionAPI);

			registered.dispose();

			// After disposal, the provider skill should no longer appear
			const slashCommandsAfterDispose = await service.getPromptSlashCommands(CancellationToken.None);
			const foundAfterDispose = slashCommandsAfterDispose.find(cmd => cmd.name === 'provider-skill');
			assert.strictEqual(foundAfterDispose, undefined, 'Should not find provider skill after disposal');
		});

		test('should include skills from extension contributions as slash commands', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'slash-commands-contributed-skills';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			const contributedSkillUri = URI.parse('file://extensions/my-extension/contributed-skill/SKILL.md');
			const extension = {
				identifier: { value: 'test.my-extension' }
			} as unknown as IExtensionDescription;

			// Mock the skill file content
			await mockFiles(fileService, [
				{
					path: contributedSkillUri.path,
					contents: [
						'---',
						'name: "contributed-skill"',
						'description: "A skill from extension contribution"',
						'---',
						'Contributed skill content',
					],
				},
			]);

			const registered = extensionCustomizations.registerContributedFile(
				PromptsType.skill,
				contributedSkillUri,
				extension,
				'contributed-skill',
				'A skill from extension contribution'
			);

			const slashCommands = await service.getPromptSlashCommands(CancellationToken.None);

			const contributedSkillCommand = slashCommands.find(cmd => cmd.name === 'contributed-skill');
			assert.ok(contributedSkillCommand, 'Should find contributed skill as slash command');
			assert.strictEqual(contributedSkillCommand.description, 'A skill from extension contribution');
			assert.strictEqual(contributedSkillCommand.storage, PromptsStorage.extension);
			assert.strictEqual(contributedSkillCommand.type, PromptsType.skill);
			assert.strictEqual(contributedSkillCommand.source, PromptFileSource.ExtensionContribution);

			registered.dispose();

			// After disposal, the contributed skill should no longer appear
			const slashCommandsAfterDispose = await service.getPromptSlashCommands(CancellationToken.None);
			const foundAfterDispose = slashCommandsAfterDispose.find(cmd => cmd.name === 'contributed-skill');
			assert.strictEqual(foundAfterDispose, undefined, 'Should not find contributed skill after disposal');
		});

		test('should combine prompt files and skills as slash commands', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'slash-commands-combined';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Create both prompt files and skill files
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/prompts/my-prompt.prompt.md`,
					contents: [
						'---',
						'name: "my-prompt"',
						'description: "A regular prompt file"',
						'---',
						'Prompt content',
					],
				},
				{
					path: `${rootFolder}/.github/skills/my-skill/SKILL.md`,
					contents: [
						'---',
						'name: "my-skill"',
						'description: "A skill file"',
						'---',
						'Skill content',
					],
				},
			]);

			const slashCommands = await service.getPromptSlashCommands(CancellationToken.None);

			const promptCommand = slashCommands.find(cmd => cmd.name === 'my-prompt');
			assert.ok(promptCommand, 'Should find prompt file as slash command');
			assert.strictEqual(promptCommand.type, PromptsType.prompt);

			const skillCommand = slashCommands.find(cmd => cmd.name === 'my-skill');
			assert.ok(skillCommand, 'Should find skill file as slash command');
			assert.strictEqual(skillCommand.type, PromptsType.skill);
		});

		test('should fire change event when provider registers/unregisters', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'slash-commands-cache-invalidation';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			const providerSkillUri = URI.parse('file://extensions/my-extension/test-skill/SKILL.md');
			const extension = {
				identifier: { value: 'test.my-extension' },
				enabledApiProposals: ['chatParticipantPrivate']
			} as unknown as IExtensionDescription;

			await mockFiles(fileService, [
				{
					path: providerSkillUri.path,
					contents: [
						'---',
						'name: "test-skill"',
						'description: "Test skill"',
						'---',
						'Test skill content',
					],
				},
			]);

			let changeEventCount = 0;
			const disposable = service.onDidChangeSlashCommands(() => {
				changeEventCount++;
			});

			const provider = {
				providePromptFiles: async (_context: IPromptFileContext, _token: CancellationToken) => {
					return [{ uri: providerSkillUri }];
				}
			};

			// Register provider should trigger change
			const registered = extensionCustomizations.registerPromptFileProvider(extension, PromptsType.skill, provider);
			await new Promise(resolve => setTimeout(resolve, 100));

			const commandsWithProvider = await service.getPromptSlashCommands(CancellationToken.None);
			const skillCommand = commandsWithProvider.find(cmd => cmd.name === 'test-skill');
			assert.ok(skillCommand, 'Should find skill from provider');

			// Dispose provider should trigger change
			registered.dispose();
			await new Promise(resolve => setTimeout(resolve, 100));

			const commandsAfterDispose = await service.getPromptSlashCommands(CancellationToken.None);
			const skillAfterDispose = commandsAfterDispose.find(cmd => cmd.name === 'test-skill');
			assert.strictEqual(skillAfterDispose, undefined, 'Should not find skill after provider disposal');

			assert.ok(changeEventCount >= 2, 'Change event should fire when provider registers and unregisters');

			disposable.dispose();
		});


		test('should use filename as fallback for skills with missing name', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'slash-commands-fallback-name';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Create skill without name attribute but with description
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/skills/no-name/SKILL.md`,
					contents: [
						'---',
						'description: "Skill without name"',
						'---',
						'Skill content',
					],
				},
				{
					path: `${rootFolder}/.github/skills/valid-skill/SKILL.md`,
					contents: [
						'---',
						'name: "valid-skill"',
						'description: "A valid skill"',
						'---',
						'Valid skill content',
					],
				},
			]);

			const slashCommands = await service.getPromptSlashCommands(CancellationToken.None);

			// Should include skill with fallback name from folder name
			const fallbackNameCommand = slashCommands.find(cmd => cmd.name === 'no-name');
			assert.ok(fallbackNameCommand, 'Should find skill with fallback name from folder name');
			assert.strictEqual(fallbackNameCommand.description, 'Skill without name');

			// Should include valid skill
			const validSkillCommand = slashCommands.find(cmd => cmd.name === 'valid-skill');
			assert.ok(validSkillCommand, 'Should find valid skill');
		});

		test('should use folder name as slash command name when frontmatter name differs', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'slash-commands-folder-name-override';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/skills/test/SKILL.md`,
					contents: [
						'---',
						'name: "foo"',
						'description: "A skill with mismatched frontmatter name"',
						'---',
						'say hiya!',
					],
				},
			]);

			const slashCommands = await service.getPromptSlashCommands(CancellationToken.None);

			const folderNameCommand = slashCommands.find(cmd => cmd.name === 'test');
			assert.ok(folderNameCommand, 'Should find skill using folder name as slash command name');
			assert.strictEqual(folderNameCommand.description, 'A skill with mismatched frontmatter name');

			const frontmatterNameCommand = slashCommands.find(cmd => cmd.name === 'foo');
			assert.strictEqual(frontmatterNameCommand, undefined, 'Should not find skill using frontmatter name');
		});

		test('should not duplicate slash commands with same name from different types', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'slash-commands-no-duplicates';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Create prompt and skill with same name
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/prompts/duplicate-name.prompt.md`,
					contents: [
						'---',
						'name: "duplicate-name"',
						'description: "A prompt file"',
						'---',
						'Prompt content',
					],
				},
				{
					path: `${rootFolder}/.github/skills/duplicate-name/SKILL.md`,
					contents: [
						'---',
						'name: "duplicate-name"',
						'description: "A skill file"',
						'---',
						'Skill content',
					],
				},
			]);

			const slashCommands = await service.getPromptSlashCommands(CancellationToken.None);

			const duplicateCommands = slashCommands.filter(cmd => cmd.name === 'duplicate-name');
			// Both should be present - the function returns all slash commands without deduplication
			// This allows the caller to handle name conflicts (e.g., prompt takes precedence over skill)
			assert.strictEqual(duplicateCommands.length, 2, 'Should return both prompt and skill with same name');

			const promptCommand = duplicateCommands.find(cmd => cmd.type === PromptsType.prompt);
			assert.ok(promptCommand, 'Should find prompt command');

			const skillCommand = duplicateCommands.find(cmd => cmd.type === PromptsType.skill);
			assert.ok(skillCommand, 'Should find skill command');
		});

		test('should respect skill disable configuration (USE_AGENT_SKILLS)', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, false);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'slash-commands-skills-disabled';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Create both prompt and skill
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/prompts/my-prompt.prompt.md`,
					contents: [
						'---',
						'name: "my-prompt"',
						'description: "A prompt"',
						'---',
						'Prompt content',
					],
				},
				{
					path: `${rootFolder}/.github/skills/my-skill/SKILL.md`,
					contents: [
						'---',
						'name: "my-skill"',
						'description: "A skill"',
						'---',
						'Skill content',
					],
				},
			]);

			const slashCommands = await service.getPromptSlashCommands(CancellationToken.None);

			const promptCommand = slashCommands.find(cmd => cmd.name === 'my-prompt');
			assert.ok(promptCommand, 'Should find prompt command even when skills are disabled');

			const skillCommand = slashCommands.find(cmd => cmd.name === 'my-skill');
			assert.strictEqual(skillCommand, undefined, 'Should not find skill command when skills are disabled');
		});
	});

	suite('getPromptSlashCommands - userInvocable filtering', () => {
		teardown(() => {
			sinon.restore();
		});

		test('should return correct userInvocable value for skills with user-invocable: false', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'user-invocable-false';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Create a skill with user-invocable: false (should be hidden from / menu)
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/skills/hidden-skill/SKILL.md`,
					contents: [
						'---',
						'name: "hidden-skill"',
						'description: "A skill hidden from the / menu"',
						'user-invocable: false',
						'---',
						'Hidden skill content',
					],
				},
			]);

			const slashCommands = await service.getPromptSlashCommands(CancellationToken.None);

			const hiddenSkillCommand = slashCommands.find(cmd => cmd.name === 'hidden-skill');
			assert.ok(hiddenSkillCommand, 'Should find hidden skill in slash commands');
			assert.strictEqual(hiddenSkillCommand.userInvocable, false,
				'Should have userInvocable=false in parsed header');

			// Verify the filtering logic would correctly exclude this skill
			const filteredCommands = slashCommands.filter(c => c.userInvocable);
			const hiddenSkillInFiltered = filteredCommands.find(cmd => cmd.name === 'hidden-skill');
			assert.strictEqual(hiddenSkillInFiltered, undefined,
				'Hidden skill should be filtered out when applying userInvocable filter');
		});

		test('should return correct userInvocable value for skills with user-invocable: true', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'user-invocable-true';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Create a skill with explicit user-invocable: true
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/skills/visible-skill/SKILL.md`,
					contents: [
						'---',
						'name: "visible-skill"',
						'description: "A skill visible in the / menu"',
						'user-invocable: true',
						'---',
						'Visible skill content',
					],
				},
			]);

			const slashCommands = await service.getPromptSlashCommands(CancellationToken.None);

			const visibleSkillCommand = slashCommands.find(cmd => cmd.name === 'visible-skill');
			assert.ok(visibleSkillCommand, 'Should find visible skill in slash commands');
			assert.strictEqual(visibleSkillCommand.userInvocable, true,
				'Should have userInvocable=true in parsed header');

			// Verify the filtering logic would correctly include this skill
			const filteredCommands = slashCommands.filter(c => c.userInvocable);
			const visibleSkillInFiltered = filteredCommands.find(cmd => cmd.name === 'visible-skill');
			assert.ok(visibleSkillInFiltered,
				'Visible skill should be included when applying userInvocable filter');
		});

		test('should default to true for skills without user-invocable attribute', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'user-invocable-undefined';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Create a skill without user-invocable attribute (should default to true)
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/skills/default-skill/SKILL.md`,
					contents: [
						'---',
						'name: "default-skill"',
						'description: "A skill without explicit user-invocable"',
						'---',
						'Default skill content',
					],
				},
			]);

			const slashCommands = await service.getPromptSlashCommands(CancellationToken.None);

			const defaultSkillCommand = slashCommands.find(cmd => cmd.name === 'default-skill');
			assert.ok(defaultSkillCommand, 'Should find default skill in slash commands');
			assert.strictEqual(defaultSkillCommand.userInvocable, true, 'Should have userInvocable=true when attribute is not specified');

			// Verify the filtering logic would correctly include this skill (undefined !== false is true)
			const filteredCommands = slashCommands.filter(c => c.userInvocable);
			const defaultSkillInFiltered = filteredCommands.find(cmd => cmd.name === 'default-skill');
			assert.ok(defaultSkillInFiltered,
				'Skill without user-invocable attribute should be included when applying userInvocable filter');
		});

		test('should handle prompts with user-invocable: false', async () => {
			const rootFolderName = 'prompt-user-invocable-false';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Create a prompt with user-invocable: false
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/prompts/hidden-prompt.prompt.md`,
					contents: [
						'---',
						'name: "hidden-prompt"',
						'description: "A prompt hidden from the / menu"',
						'user-invocable: false',
						'---',
						'Hidden prompt content',
					],
				},
			]);

			const slashCommands = await service.getPromptSlashCommands(CancellationToken.None);

			const hiddenPromptCommand = slashCommands.find(cmd => cmd.name === 'hidden-prompt');
			assert.ok(hiddenPromptCommand, 'Should find hidden prompt in slash commands');
			assert.strictEqual(hiddenPromptCommand.userInvocable, false,
				'Should have userInvocable=false in parsed header');

			// Verify the filtering logic would correctly exclude this prompt
			const filteredCommands = slashCommands.filter(c => c.userInvocable);
			const hiddenPromptInFiltered = filteredCommands.find(cmd => cmd.name === 'hidden-prompt');
			assert.strictEqual(hiddenPromptInFiltered, undefined,
				'Hidden prompt should be filtered out when applying userInvocable filter');
		});

		test('should correctly filter mixed user-invocable values', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'mixed-user-invocable';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Create a mix of skills and prompts with different user-invocable values
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/prompts/visible-prompt.prompt.md`,
					contents: [
						'---',
						'name: "visible-prompt"',
						'description: "A visible prompt"',
						'---',
						'Visible prompt content',
					],
				},
				{
					path: `${rootFolder}/.github/prompts/hidden-prompt.prompt.md`,
					contents: [
						'---',
						'name: "hidden-prompt"',
						'description: "A hidden prompt"',
						'user-invocable: false',
						'---',
						'Hidden prompt content',
					],
				},
				{
					path: `${rootFolder}/.github/skills/visible-skill/SKILL.md`,
					contents: [
						'---',
						'name: "visible-skill"',
						'description: "A visible skill"',
						'user-invocable: true',
						'---',
						'Visible skill content',
					],
				},
				{
					path: `${rootFolder}/.github/skills/hidden-skill/SKILL.md`,
					contents: [
						'---',
						'name: "hidden-skill"',
						'description: "A hidden skill"',
						'user-invocable: false',
						'---',
						'Hidden skill content',
					],
				},
			]);

			const slashCommands = await service.getPromptSlashCommands(CancellationToken.None);

			// All commands should be present in the raw list
			assert.strictEqual(slashCommands.length, 4, 'Should find all 4 commands');

			// Apply the same filtering logic as chatInputCompletions.ts
			const filteredCommands = slashCommands.filter(c => c.userInvocable);

			assert.strictEqual(filteredCommands.length, 2, 'Should have 2 commands after filtering');
			assert.ok(filteredCommands.find(c => c.name === 'visible-prompt'), 'visible-prompt should be included');
			assert.ok(filteredCommands.find(c => c.name === 'visible-skill'), 'visible-skill should be included');
			assert.strictEqual(filteredCommands.find(c => c.name === 'hidden-prompt'), undefined, 'hidden-prompt should be excluded');
			assert.strictEqual(filteredCommands.find(c => c.name === 'hidden-skill'), undefined, 'hidden-skill should be excluded');
		});

		test('should handle skills with missing header gracefully', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const rootFolderName = 'missing-header';
			const rootFolder = `/${rootFolderName}`;
			const rootFolderUri = URI.file(rootFolder);

			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));

			// Create a skill without any YAML header
			await mockFiles(fileService, [
				{
					path: `${rootFolder}/.github/skills/no-header-skill/SKILL.md`,
					contents: [
						'This skill has no YAML header at all.',
						'Just plain markdown content.',
					],
				},
			]);

			const slashCommands = await service.getPromptSlashCommands(CancellationToken.None);

			// Find the skill by checking all commands (name will be derived from filename)
			const noHeaderSkill = slashCommands.find(cmd =>
				cmd.uri.path.includes('no-header-skill'));
			assert.ok(noHeaderSkill, 'Should find skill without header in slash commands');

			// Verify the filtering logic handles missing header correctly
			// parsedPromptFile?.header?.userInvocable
			// When header is undefined: undefined !== false is true, so skill is included
			const filteredCommands = slashCommands.filter(c => c.userInvocable);
			const noHeaderSkillInFiltered = filteredCommands.find(cmd =>
				cmd.uri.path.includes('no-header-skill'));
			assert.ok(noHeaderSkillInFiltered,
				'Skill without header should be included when applying userInvocable filter (defaults to true)');
		});

		test('plugin skills include plugin name prefix in slash command name', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const skillUri = URI.file('/plugins/my-plugin/skills/deploy/SKILL.md');
			await mockFiles(fileService, [
				{
					path: skillUri.path,
					contents: [
						'---',
						'description: "Deploy skill from plugin"',
						'---',
						'Deploy skill content',
					],
				},
			]);

			const enablement = observableValue('testPluginEnablement', 2 /* ContributionEnablementState.EnabledProfile */);
			const plugin: IAgentPlugin = {
				uri: URI.file('/plugins/my-plugin'),
				discovery: 'configured',
				format: PluginFormat.Copilot,
				label: 'my-plugin',
				enablement,
				remove: async () => true,
				hooks: observableValue('testPluginHooks', []),
				commands: observableValue('testPluginCommands', []),
				skills: observableValue<readonly IAgentPluginSkill[]>('testPluginSkills', [{ uri: skillUri, name: 'deploy' }]),
				agents: observableValue('testPluginAgents', []),
				instructions: observableValue('testPluginInstructions', []),
				mcpServerDefinitions: observableValue('testPluginMcpServerDefinitions', []),
				automations: observableValue('testPluginAutomations', []),
			};

			testPluginsObservable.set([plugin], undefined);

			const slashCommands = await service.getPromptSlashCommands(CancellationToken.None);

			// Should be prefixed with plugin name
			const skillCommand = slashCommands.find(cmd => cmd.name === 'my-plugin:deploy');
			assert.ok(skillCommand, 'Plugin skill should have plugin prefix in slash command name');
			assert.strictEqual(skillCommand.storage, PromptsStorage.plugin);
			assert.strictEqual(skillCommand.type, PromptsType.skill);

			testPluginsObservable.set([], undefined);
		});

		test('plugin skill frontmatter name is qualified with plugin prefix', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const skillUri = URI.file('/plugins/devtools/skills/ci/SKILL.md');
			await mockFiles(fileService, [
				{
					path: skillUri.path,
					contents: [
						'---',
						'name: "run-ci"',
						'description: "Run CI pipeline"',
						'---',
						'CI skill content',
					],
				},
			]);

			const enablement = observableValue('testPluginEnablement', 2 /* ContributionEnablementState.EnabledProfile */);
			const plugin: IAgentPlugin = {
				uri: URI.file('/plugins/devtools'),
				discovery: 'configured',
				format: PluginFormat.Copilot,
				label: 'devtools',
				enablement,
				remove: async () => true,
				hooks: observableValue('testPluginHooks', []),
				commands: observableValue('testPluginCommands', []),
				skills: observableValue<readonly IAgentPluginSkill[]>('testPluginSkills', [{ uri: skillUri, name: 'ci' }]),
				agents: observableValue('testPluginAgents', []),
				instructions: observableValue('testPluginInstructions', []),
				mcpServerDefinitions: observableValue('testPluginMcpServerDefinitions', []),
				automations: observableValue('testPluginAutomations', []),
			};

			testPluginsObservable.set([plugin], undefined);

			const slashCommands = await service.getPromptSlashCommands(CancellationToken.None);

			// Skill name is derived from folder name (ci), not frontmatter name (run-ci),
			// and prefixed with the plugin name
			const skillCommand = slashCommands.find(cmd => cmd.name === 'devtools:ci');
			assert.ok(skillCommand, 'Plugin skill folder name should be qualified with plugin prefix');
			assert.strictEqual(skillCommand.description, 'Run CI pipeline');

			// The frontmatter name should not appear
			assert.strictEqual(slashCommands.find(cmd => cmd.name === 'devtools:run-ci'), undefined,
				'Frontmatter skill name should not appear as slash command');
			assert.strictEqual(slashCommands.find(cmd => cmd.name === 'run-ci'), undefined,
				'Unprefixed skill name should not appear as slash command');

			testPluginsObservable.set([], undefined);
		});

		test('plugin skill slash command prefix uses plugin label when install path is a pinned SHA', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(PromptsConfig.SKILLS_LOCATION_KEY, {});

			const pluginUri = URI.file('/cache/agentPlugins/github/datadog/sha_b003fcad48c3a935ffe04b6218f5cf58fe2b6760');
			const skillUri = URI.joinPath(pluginUri, 'skills', 'ddsetup', 'SKILL.md');
			await mockFiles(fileService, [
				{
					path: skillUri.path,
					contents: [
						'---',
						'name: "ddsetup"',
						'description: "Set up Datadog"',
						'---',
						'Datadog setup skill content',
					],
				},
			]);

			const enablement = observableValue('testPluginEnablement', 2 /* ContributionEnablementState.EnabledProfile */);
			const plugin: IAgentPlugin = {
				uri: pluginUri,
				discovery: 'configured',
				format: PluginFormat.Copilot,
				label: 'datadog',
				enablement,
				remove: async () => true,
				hooks: observableValue('testPluginHooks', []),
				commands: observableValue('testPluginCommands', []),
				skills: observableValue<readonly IAgentPluginSkill[]>('testPluginSkills', [{ uri: skillUri, name: 'ddsetup' }]),
				agents: observableValue('testPluginAgents', []),
				instructions: observableValue('testPluginInstructions', []),
				mcpServerDefinitions: observableValue('testPluginMcpServerDefinitions', []),
				automations: observableValue('testPluginAutomations', []),
			};

			testPluginsObservable.set([plugin], undefined);

			const slashCommands = await service.getPromptSlashCommands(CancellationToken.None);

			assert.deepStrictEqual(slashCommands
				.filter(command => command.uri.toString() === skillUri.toString())
				.map(command => ({ name: command.name, description: command.description, type: command.type, storage: command.storage })), [{
					name: 'datadog:ddsetup',
					description: 'Set up Datadog',
					type: PromptsType.skill,
					storage: PromptsStorage.plugin,
				}]);

			testPluginsObservable.set([], undefined);
		});
	});

	suite('customization lockdown', () => {
		test('policy changes invalidate cached standalone agent locations', async () => {
			const rootFolderUri = URI.file('/dynamic-agent-lockdown');
			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));
			await mockFiles(fileService, [{
				path: '/dynamic-agent-lockdown/.github/agents/reviewer.agent.md',
				contents: ['---', 'description: "Review code"', '---'],
			}]);

			assert.strictEqual((await service.getCustomAgents(CancellationToken.None)).length, 1);

			testConfigService.setUserConfiguration(COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG, true);
			fireConfigChange(testConfigService, COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG);

			assert.deepStrictEqual(await service.getCustomAgents(CancellationToken.None), []);
		});

		test('plugin-only lockdown filters workspace agents without affecting prompts', async () => {
			const rootFolderUri = URI.file('/lockdown-agents');
			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));
			testConfigService.setUserConfiguration(COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG, true);

			await mockFiles(fileService, [
				{
					path: '/lockdown-agents/.github/agents/reviewer.agent.md',
					contents: ['---', 'description: "Review code"', '---'],
				},
				{
					path: '/lockdown-agents/.github/prompts/review.prompt.md',
					contents: ['---', 'description: "Review prompt"', '---'],
				},
			]);

			assert.deepStrictEqual(await service.getCustomAgents(CancellationToken.None), []);
			assert.strictEqual((await service.listPromptFiles(PromptsType.prompt, CancellationToken.None)).length, 1);
		});

		test('skill lockdown filters standalone skills before discovery and preserves plugin skills', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_AGENT_SKILLS, true);
			testConfigService.setUserConfiguration(COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG, true);
			const rootFolderUri = URI.file('/lockdown-skills');
			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));
			await mockFiles(fileService, [{
				path: '/lockdown-skills/.github/skills/workspace-skill/SKILL.md',
				contents: ['---', 'name: "workspace-skill"', 'description: "Workspace"', '---'],
			}, {
				path: '/plugins/managed/skills/plugin-skill/SKILL.md',
				contents: ['---', 'name: "plugin-skill"', 'description: "Plugin"', '---'],
			}]);

			const plugin: IAgentPlugin = {
				uri: URI.file('/plugins/managed'),
				discovery: 'configured',
				format: PluginFormat.Copilot,
				label: 'managed',
				enablement: observableValue('lockdownPluginEnablement', 2 /* ContributionEnablementState.EnabledProfile */),
				hooks: observableValue('lockdownPluginHooks', []),
				commands: observableValue('lockdownPluginCommands', []),
				skills: observableValue<readonly IAgentPluginSkill[]>('lockdownPluginSkills', [{ uri: URI.file('/plugins/managed/skills/plugin-skill/SKILL.md'), name: 'plugin-skill' }]),
				agents: observableValue('lockdownPluginAgents', []),
				instructions: observableValue('lockdownPluginInstructions', []),
				mcpServerDefinitions: observableValue('lockdownPluginMcpServers', []),
				automations: observableValue('lockdownPluginAutomations', []),
			};
			testPluginsObservable.set([plugin], undefined);

			const skills = await service.findAgentSkills(CancellationToken.None);
			assert.deepStrictEqual(skills?.map(skill => ({ name: skill.name, storage: skill.storage })), [
				{ name: 'plugin-skill', storage: PromptsStorage.plugin },
			]);
		});

		test('plugin-only lockdown filters standalone instructions and preserves plugin instructions', async () => {
			testConfigService.setUserConfiguration(COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG, true);
			const rootFolderUri = URI.file('/lockdown-instructions');
			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));
			const workspaceInstructionUri = URI.joinPath(rootFolderUri, '.github', 'instructions', 'workspace.instructions.md');
			const pluginUri = URI.file('/plugins/managed');
			const pluginInstructionUri = URI.joinPath(pluginUri, 'rules', 'plugin.instructions.md');
			await mockFiles(fileService, [{
				path: workspaceInstructionUri.path,
				contents: ['---', 'description: "Workspace"', '---'],
			}, {
				path: pluginInstructionUri.path,
				contents: ['---', 'description: "Plugin"', '---'],
			}]);

			const plugin: IAgentPlugin = {
				uri: pluginUri,
				discovery: 'configured',
				format: PluginFormat.Copilot,
				label: 'managed',
				enablement: observableValue('lockdownInstructionPluginEnablement', 2 /* ContributionEnablementState.EnabledProfile */),
				hooks: observableValue('lockdownInstructionPluginHooks', []),
				commands: observableValue('lockdownInstructionPluginCommands', []),
				skills: observableValue('lockdownInstructionPluginSkills', []),
				agents: observableValue('lockdownInstructionPluginAgents', []),
				instructions: observableValue<readonly IAgentPluginInstruction[]>('lockdownPluginInstructions', [{ uri: pluginInstructionUri, name: 'plugin' }]),
				mcpServerDefinitions: observableValue('lockdownInstructionPluginMcpServers', []),
				automations: observableValue('lockdownInstructionPluginAutomations', []),
			};
			testPluginsObservable.set([plugin], undefined);

			const instructions = await service.listPromptFiles(PromptsType.instructions, CancellationToken.None);
			assert.deepStrictEqual(instructions.map(instruction => ({
				uri: instruction.uri.toString(),
				storage: instruction.storage,
			})), [{
				uri: pluginInstructionUri.toString(),
				storage: PromptsStorage.plugin,
			}]);
		});

		test('plugin-only lockdown filters workspace agent instruction files', async () => {
			testConfigService.setUserConfiguration(COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG, true);
			const rootFolderUri = URI.file('/lockdown-agent-instructions');
			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));
			await mockFiles(fileService, [{
				path: URI.joinPath(rootFolderUri, 'AGENTS.md').path,
				contents: ['Workspace agent instructions'],
			}, {
				path: URI.joinPath(rootFolderUri, 'CLAUDE.md').path,
				contents: ['Workspace Claude instructions'],
			}]);

			assert.deepStrictEqual(await service.listAgentInstructions(CancellationToken.None, undefined), []);
			assert.deepStrictEqual(await service.listNestedAgentMDs(CancellationToken.None), []);
		});

		test('plugin-only lockdown removes standalone agents with embedded hooks', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_CHAT_HOOKS, true);
			testConfigService.setUserConfiguration(COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG, true);
			const rootFolderUri = URI.file('/lockdown-agent-hooks');
			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));
			await mockFiles(fileService, [{
				path: '/lockdown-agent-hooks/.github/agents/reviewer.agent.md',
				contents: [
					'---',
					'description: "Review code"',
					'hooks:',
					'  PreToolUse:',
					'    - type: command',
					'      command: "echo blocked"',
					'---',
				],
			}]);

			const agents = await service.getCustomAgents(CancellationToken.None);
			assert.deepStrictEqual(agents, []);
		});

		test('managed-only hooks preserve frontmatter hooks from force-enabled plugin agents', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_CHAT_HOOKS, true);
			testConfigService.setUserConfiguration(COPILOT_ALLOW_MANAGED_HOOKS_ONLY_CONFIG, true);
			const pluginUri = URI.file('/home/user/.copilot/installed-plugins/managed-marketplace/managed-plugin');
			const agentUri = URI.joinPath(pluginUri, 'agents', 'reviewer.agent.md');
			await mockFiles(fileService, [{
				path: agentUri.path,
				contents: [
					'---',
					'description: "Review code"',
					'hooks:',
					'  PreToolUse:',
					'    - type: command',
					'      command: "echo managed"',
					'---',
				],
			}]);

			const originalInspect = testConfigService.inspect.bind(testConfigService);
			testConfigService.inspect = <T>(key: string, overrides?: IConfigurationOverrides): IConfigurationValue<T> => {
				const inspected = originalInspect<T>(key, overrides);
				return key === ChatConfiguration.EnabledPlugins
					? { ...inspected, policyValue: { 'managed-plugin@managed-marketplace': true } as T }
					: inspected;
			};

			const plugin: IAgentPlugin = {
				uri: pluginUri,
				discovery: 'configured',
				format: PluginFormat.Copilot,
				label: 'managed-plugin',
				enablement: observableValue('managedPluginEnablement', 2 /* ContributionEnablementState.EnabledProfile */),
				hooks: observableValue('managedPluginHooks', []),
				commands: observableValue('managedPluginCommands', []),
				skills: observableValue('managedPluginSkills', []),
				agents: observableValue<readonly IAgentPluginAgent[]>('managedPluginAgents', [{ uri: agentUri, name: 'reviewer' }]),
				instructions: observableValue('managedPluginInstructions', []),
				mcpServerDefinitions: observableValue('managedPluginMcpServers', []),
				automations: observableValue('managedPluginAutomations', []),
			};
			testPluginsObservable.set([plugin], undefined);
			fireConfigChange(testConfigService, COPILOT_ALLOW_MANAGED_HOOKS_ONLY_CONFIG, ChatConfiguration.EnabledPlugins);

			const agents = await service.getCustomAgents(CancellationToken.None);
			assert.strictEqual(agents.length, 1);
			assert.strictEqual(agents[0].hooks?.[HookType.PreToolUse]?.[0].command, 'echo managed');
		});
	});

	suite('hooks', () => {
		const createTestPlugin = (path: string, initialHooks: readonly IAgentPluginHook[]): { plugin: IAgentPlugin; hooks: ISettableObservable<readonly IAgentPluginHook[]> } => {
			const enablement = observableValue('testPluginEnablement', 2 /* ContributionEnablementState.EnabledProfile */);
			const hooks = observableValue<readonly IAgentPluginHook[]>('testPluginHooks', initialHooks);
			const commands = observableValue<readonly IAgentPluginCommand[]>('testPluginCommands', []);
			const skills = observableValue<readonly IAgentPluginSkill[]>('testPluginSkills', []);
			const agents = observableValue<readonly IAgentPluginAgent[]>('testPluginAgents', []);
			const instructions = observableValue<readonly IAgentPluginInstruction[]>('testPluginInstructions', []);
			const mcpServerDefinitions = observableValue<readonly IAgentPluginMcpServerDefinition[]>('testPluginMcpServerDefinitions', []);
			const automations = observableValue<readonly IAgentPluginAutomation[]>('testPluginAutomations', []);

			return {
				plugin: {
					uri: URI.file(path),
					discovery: 'configured',
					format: PluginFormat.Copilot,
					label: basename(URI.file(path)),
					enablement,
					remove: async () => true,
					hooks,
					commands,
					skills,
					agents,
					instructions,
					mcpServerDefinitions,
					automations,
				},
				hooks,
			};
		};

		test('multi-root workspace resolves cwd to per-hook-file workspace folder', async function () {
			const folder1Uri = URI.file('/workspace-a');
			const folder2Uri = URI.file('/workspace-b');

			workspaceContextService.setWorkspace(testWorkspace(folder1Uri, folder2Uri));
			testConfigService.setUserConfiguration(PromptsConfig.USE_CHAT_HOOKS, true);
			testConfigService.setUserConfiguration(PromptsConfig.HOOKS_LOCATION_KEY, { [HOOKS_SOURCE_FOLDER]: true });

			await mockFiles(fileService, [
				{
					path: '/workspace-a/.github/hooks/my-hook.json',
					contents: [
						JSON.stringify({
							hooks: {
								[HookType.PreToolUse]: [
									{ type: 'command', command: 'echo folder-a' },
								],
							},
						}),
					],
				},
				{
					path: '/workspace-b/.github/hooks/my-hook.json',
					contents: [
						JSON.stringify({
							hooks: {
								[HookType.PreToolUse]: [
									{ type: 'command', command: 'echo folder-b' },
								],
							},
						}),
					],
				},
			]);

			const result = await service.getHooks(CancellationToken.None);
			assert.ok(result, 'Expected hooks result');

			const preToolUseHooks = result.hooks[HookType.PreToolUse];
			assert.ok(preToolUseHooks, 'Expected PreToolUse hooks');
			assert.strictEqual(preToolUseHooks.length, 2, 'Expected two PreToolUse hooks');

			const hookA = preToolUseHooks.find(h => h.command === 'echo folder-a');
			const hookB = preToolUseHooks.find(h => h.command === 'echo folder-b');
			assert.ok(hookA, 'Expected hook from folder-a');
			assert.ok(hookB, 'Expected hook from folder-b');

			assert.strictEqual(hookA.cwd?.path, folder1Uri.path, 'Hook from folder-a should have cwd pointing to workspace-a');
			assert.strictEqual(hookB.cwd?.path, folder2Uri.path, 'Hook from folder-b should have cwd pointing to workspace-b');
		});

		test('includes hooks from agent plugins', async function () {
			testConfigService.setUserConfiguration(PromptsConfig.USE_CHAT_HOOKS, true);
			testConfigService.setUserConfiguration(PromptsConfig.HOOKS_LOCATION_KEY, {});

			const { plugin } = createTestPlugin('/plugins/test-plugin', [{
				type: HookType.PreToolUse,
				originalId: 'plugin-pre-tool-use',
				hooks: [{ command: 'echo from-plugin' }],
				uri: URI.file('/plugins/test-plugin/hooks.json'),
			}]);

			testPluginsObservable.set([plugin], undefined);

			const result = await service.getHooks(CancellationToken.None);
			assert.ok(result, 'Expected hooks result');

			assert.deepStrictEqual(result.hooks[HookType.PreToolUse], [{
				command: 'echo from-plugin',
				sourceUri: URI.file('/plugins/test-plugin/hooks.json'),
			}], 'Expected plugin hooks to be included in computed hooks');
		});

		test('managed-only hooks block standalone and unmanaged plugin hooks', async function () {
			const rootFolderUri = URI.file('/managed-hooks-only');
			workspaceContextService.setWorkspace(testWorkspace(rootFolderUri));
			testConfigService.setUserConfiguration(PromptsConfig.USE_CHAT_HOOKS, true);
			testConfigService.setUserConfiguration(PromptsConfig.HOOKS_LOCATION_KEY, { [HOOKS_SOURCE_FOLDER]: true });
			testConfigService.setUserConfiguration(COPILOT_ALLOW_MANAGED_HOOKS_ONLY_CONFIG, true);
			fireConfigChange(testConfigService, COPILOT_ALLOW_MANAGED_HOOKS_ONLY_CONFIG);
			await mockFiles(fileService, [{
				path: '/managed-hooks-only/.github/hooks/hooks.json',
				contents: [JSON.stringify({ hooks: { [HookType.PreToolUse]: [{ type: 'command', command: 'echo workspace' }] } })],
			}]);

			const { plugin } = createTestPlugin('/plugins/unmanaged', [{
				type: HookType.PreToolUse,
				originalId: 'plugin-hook',
				hooks: [{ command: 'echo plugin' }],
				uri: URI.file('/plugins/unmanaged/hooks.json'),
			}]);
			testPluginsObservable.set([plugin], undefined);

			assert.strictEqual(await service.getHooks(CancellationToken.None), undefined);
			assert.deepStrictEqual(await service.listPromptFiles(PromptsType.hook, CancellationToken.None), []);
		});

		test('recomputes hooks when agent plugin hooks change', async function () {
			testConfigService.setUserConfiguration(PromptsConfig.USE_CHAT_HOOKS, true);
			testConfigService.setUserConfiguration(PromptsConfig.HOOKS_LOCATION_KEY, {});

			const { plugin, hooks } = createTestPlugin('/plugins/test-plugin', [{
				type: HookType.PreToolUse,
				originalId: 'plugin-pre-tool-use',
				hooks: [{ command: 'echo before' }],
				uri: URI.file('/plugins/test-plugin/hooks.json'),
			}]);

			testPluginsObservable.set([plugin], undefined);

			const before = await service.getHooks(CancellationToken.None);
			assert.ok(before, 'Expected hooks result before plugin update');
			assert.deepStrictEqual(before.hooks[HookType.PreToolUse], [{ command: 'echo before', sourceUri: URI.file('/plugins/test-plugin/hooks.json') }]);

			hooks.set([{
				type: HookType.PreToolUse,
				originalId: 'plugin-pre-tool-use',
				hooks: [{ command: 'echo after' }],
				uri: URI.file('/plugins/test-plugin/hooks.json'),
			}], undefined);

			const after = await service.getHooks(CancellationToken.None);
			assert.ok(after, 'Expected hooks result after plugin update');
			assert.deepStrictEqual(after.hooks[HookType.PreToolUse], [{ command: 'echo after', sourceUri: URI.file('/plugins/test-plugin/hooks.json') }]);
		});

		test('refreshes hook inventory when a hooks-only plugin finishes loading', async () => {
			testConfigService.setUserConfiguration(PromptsConfig.USE_CHAT_HOOKS, true);
			testConfigService.setUserConfiguration(PromptsConfig.HOOKS_LOCATION_KEY, {});
			await timeout(0);

			assert.deepStrictEqual(await service.listPromptFiles(PromptsType.hook, CancellationToken.None), []);

			const { plugin, hooks } = createTestPlugin('/plugins/hooks-only', []);
			const pluginDiscovered = Event.toPromise(service.onDidChangeHooks);
			testPluginsObservable.set([plugin], undefined);
			await pluginDiscovered;
			await service.listPromptFiles(PromptsType.hook, CancellationToken.None);

			const hookUri = URI.file('/plugins/hooks-only/hooks.json');
			const hooksChanged = Event.toPromise(service.onDidChangeHooks);
			hooks.set([
				{ type: HookType.SessionStart, originalId: 'sessionStart', hooks: [{ command: 'echo start' }], uri: hookUri },
				{ type: HookType.UserPromptSubmit, originalId: 'userPromptSubmitted', hooks: [{ command: 'echo prompt' }], uri: hookUri },
			], undefined);
			await hooksChanged;

			const files = await service.listPromptFiles(PromptsType.hook, CancellationToken.None);
			assert.deepStrictEqual(files.map(file => ({
				name: file.name,
				storage: file.storage,
				pluginUri: file.pluginUri,
			})), [
				{ name: 'hooks-only:sessionstart', storage: PromptsStorage.plugin, pluginUri: plugin.uri },
				{ name: 'hooks-only:userpromptsubmitted', storage: PromptsStorage.plugin, pluginUri: plugin.uri },
			]);
		});

		test('returns undefined when workspace is untrusted', async function () {
			workspaceContextService.setWorkspace(testWorkspace(URI.file('/test-workspace')));
			testConfigService.setUserConfiguration(PromptsConfig.USE_CHAT_HOOKS, true);
			testConfigService.setUserConfiguration(PromptsConfig.HOOKS_LOCATION_KEY, { [HOOKS_SOURCE_FOLDER]: true });

			await mockFiles(fileService, [
				{
					path: '/test-workspace/.github/hooks/my-hook.json',
					contents: [
						JSON.stringify({
							hooks: {
								[HookType.PreToolUse]: [
									{ type: 'command', command: 'echo test' },
								],
							},
						}),
					],
				},
			]);

			// Trusted workspace should return hooks
			const trustedResult = await service.getHooks(CancellationToken.None);
			assert.ok(trustedResult, 'Expected hooks when workspace is trusted');
			assert.strictEqual(trustedResult.hooks[HookType.PreToolUse]?.length, 1);

			// Untrusted workspace should return undefined
			await workspaceTrustService.setWorkspaceTrust(false);
			const untrustedResult = await service.getHooks(CancellationToken.None);
			assert.strictEqual(untrustedResult, undefined, 'Expected undefined hooks when workspace is untrusted');

			// Re-trusting should return hooks again
			await workspaceTrustService.setWorkspaceTrust(true);
			const reTrustedResult = await service.getHooks(CancellationToken.None);
			assert.ok(reTrustedResult, 'Expected hooks after workspace becomes trusted again');
			assert.strictEqual(reTrustedResult.hooks[HookType.PreToolUse]?.length, 1);
		});

		test('suppresses plugin hooks when workspace is untrusted', async function () {
			testConfigService.setUserConfiguration(PromptsConfig.USE_CHAT_HOOKS, true);
			testConfigService.setUserConfiguration(PromptsConfig.HOOKS_LOCATION_KEY, {});

			const { plugin } = createTestPlugin('/plugins/test-plugin', [{
				type: HookType.PreToolUse,
				originalId: 'plugin-pre-tool-use',
				hooks: [{ command: 'echo from-plugin' }],
				uri: URI.file('/plugins/test-plugin/hooks.json'),
			}]);

			testPluginsObservable.set([plugin], undefined);

			await workspaceTrustService.setWorkspaceTrust(false);
			const result = await service.getHooks(CancellationToken.None);
			assert.strictEqual(result, undefined, 'Expected undefined hooks when workspace is untrusted, even with plugin hooks');
		});

		test('Claude hooks with disableAllHooks should not report hasDisabledClaudeHooks when Claude hooks setting is off', async function () {
			// A Claude settings file that has disableAllHooks: true but defines hooks.
			// When USE_CLAUDE_HOOKS is false, the old code skipped this file due to
			// disabledAllHooks before reaching the Claude check, so hasDisabledClaudeHooks was false.
			const workspaceUri = URI.file('/test-workspace');
			workspaceContextService.setWorkspace(testWorkspace(workspaceUri));
			testConfigService.setUserConfiguration(PromptsConfig.USE_CHAT_HOOKS, true);
			testConfigService.setUserConfiguration(PromptsConfig.USE_CLAUDE_HOOKS, false);
			testConfigService.setUserConfiguration(PromptsConfig.HOOKS_LOCATION_KEY, { [HOOKS_SOURCE_FOLDER]: true });

			await mockFiles(fileService, [
				{
					path: '/test-workspace/.claude/settings.json',
					contents: [
						JSON.stringify({
							disableAllHooks: true,
							hooks: {
								PreToolUse: [{ type: 'command', command: 'echo disabled-claude-hook' }],
							},
						}),
					],
				},
			]);

			const result = await service.getHooks(CancellationToken.None);
			// No hooks should be collected (the only file has disableAllHooks)
			assert.strictEqual(result, undefined, 'Expected no hooks result');
		});

		test('plugin hooks appear in hook discovery info files', async function () {
			// Plugin hooks should be reported in the discovery info files array
			// so that diagnostic views can display them.
			const workspaceUri = URI.file('/test-workspace');
			workspaceContextService.setWorkspace(testWorkspace(workspaceUri));
			testConfigService.setUserConfiguration(PromptsConfig.USE_CHAT_HOOKS, true);
			testConfigService.setUserConfiguration(PromptsConfig.HOOKS_LOCATION_KEY, { [HOOKS_SOURCE_FOLDER]: true });

			const pluginHookUri = URI.file('/plugins/test-plugin/hooks.json');
			const { plugin } = createTestPlugin('/plugins/test-plugin', [{
				type: HookType.PreToolUse,
				originalId: 'plugin-pre-tool-use',
				hooks: [{ command: 'echo from-plugin' }],
				uri: pluginHookUri,
			}]);

			testPluginsObservable.set([plugin], undefined);

			const result = await service.getHooks(CancellationToken.None);
			const capturedDiscoveryInfo = await service.getDiscoveryInfo(PromptsType.hook, CancellationToken.None);

			assert.ok(result, 'Expected hooks result with plugin hooks');
			assert.ok(capturedDiscoveryInfo, 'Expected discovery info to be logged');

			// Plugin hook file should appear in discovery files
			const pluginFile = capturedDiscoveryInfo!.files.find(
				f => f.promptPath.storage === PromptsStorage.plugin
			);
			assert.ok(pluginFile, 'Plugin hook file should be present in discovery info files');
		});
	});

	suite('plugin instructions', () => {
		function createPluginWithInstructions(
			path: string,
			initialInstructions: readonly IAgentPluginInstruction[],
		): { plugin: IAgentPlugin; instructions: ISettableObservable<readonly IAgentPluginInstruction[]> } {
			const enablement = observableValue('testPluginEnablement', 2 /* ContributionEnablementState.EnabledProfile */);
			const hooks = observableValue<readonly IAgentPluginHook[]>('testPluginHooks', []);
			const commands = observableValue<readonly IAgentPluginCommand[]>('testPluginCommands', []);
			const skills = observableValue<readonly IAgentPluginSkill[]>('testPluginSkills', []);
			const agents = observableValue<readonly IAgentPluginAgent[]>('testPluginAgents', []);
			const instructions = observableValue<readonly IAgentPluginInstruction[]>('testPluginInstructions', initialInstructions);
			const mcpServerDefinitions = observableValue<readonly IAgentPluginMcpServerDefinition[]>('testPluginMcpServerDefinitions', []);
			const automations = observableValue<readonly IAgentPluginAutomation[]>('testPluginAutomations', []);

			return {
				plugin: {
					uri: URI.file(path),
					discovery: 'configured',
					format: PluginFormat.Copilot,
					label: basename(URI.file(path)),
					enablement,
					remove: async () => true,
					hooks,
					commands,
					skills,
					agents,
					instructions,
					mcpServerDefinitions,
					automations,
				},
				instructions,
			};
		}

		test('lists plugin instructions via listPromptFiles', async function () {
			const ruleUri = URI.file('/plugins/test-plugin/rules/prefer-const.mdc');
			const { plugin } = createPluginWithInstructions('/plugins/test-plugin', [
				{ uri: ruleUri, name: 'prefer-const' },
			]);

			testPluginsObservable.set([plugin], undefined);

			const result = await service.listPromptFiles(PromptsType.instructions, CancellationToken.None);
			const pluginInstruction = result.find(p => p.uri.toString() === ruleUri.toString());
			assert.ok(pluginInstruction, 'Plugin instruction should appear in listPromptFiles');
			assert.strictEqual(pluginInstruction!.storage, PromptsStorage.plugin);
		});

		test('updates listed instructions when plugin instructions change', async function () {
			const ruleUri1 = URI.file('/plugins/test-plugin/rules/rule-a.mdc');
			const ruleUri2 = URI.file('/plugins/test-plugin/rules/rule-b.mdc');
			const { plugin, instructions } = createPluginWithInstructions('/plugins/test-plugin', [
				{ uri: ruleUri1, name: 'rule-a' },
			]);

			testPluginsObservable.set([plugin], undefined);

			const before = await service.listPromptFiles(PromptsType.instructions, CancellationToken.None);
			const beforePlugin = before.filter(p => p.storage === PromptsStorage.plugin);
			assert.strictEqual(beforePlugin.length, 1);

			const eventFired = new Promise<void>(resolve => {
				const disposable = service.onDidChangeInstructions(() => {
					disposable.dispose();
					resolve();
				});
			});

			instructions.set([
				{ uri: ruleUri1, name: 'rule-a' },
				{ uri: ruleUri2, name: 'rule-b' },
			], undefined);

			await eventFired;

			const after = await service.listPromptFiles(PromptsType.instructions, CancellationToken.None);
			const afterPlugin = after.filter(p => p.storage === PromptsStorage.plugin);
			assert.strictEqual(afterPlugin.length, 2);
		});

		test('removes instructions when plugin is removed', async function () {
			const ruleUri = URI.file('/plugins/test-plugin/rules/rule-a.mdc');
			const { plugin } = createPluginWithInstructions('/plugins/test-plugin', [
				{ uri: ruleUri, name: 'rule-a' },
			]);

			testPluginsObservable.set([plugin], undefined);
			const withPlugin = await service.listPromptFiles(PromptsType.instructions, CancellationToken.None);
			assert.ok(withPlugin.some(p => p.storage === PromptsStorage.plugin));

			testPluginsObservable.set([], undefined);
			const withoutPlugin = await service.listPromptFiles(PromptsType.instructions, CancellationToken.None);
			assert.ok(!withoutPlugin.some(p => p.storage === PromptsStorage.plugin));
		});

		test('namespaces plugin instruction names with plugin folder', async function () {
			const ruleUri = URI.file('/plugins/deploy-tools/rules/lint-check.mdc');
			const { plugin } = createPluginWithInstructions('/plugins/deploy-tools', [
				{ uri: ruleUri, name: 'lint-check' },
			]);

			testPluginsObservable.set([plugin], undefined);

			const result = await service.listPromptFiles(PromptsType.instructions, CancellationToken.None);
			const pluginInstruction = result.find(p => p.uri.toString() === ruleUri.toString());
			assert.ok(pluginInstruction, 'Plugin instruction should be listed');
			assert.strictEqual(pluginInstruction!.name, 'deploy-tools:lint-check');
		});
	});
});

function fireConfigChange(configService: TestConfigurationService, ...key: string[]): void {
	configService.onDidChangeConfigurationEmitter.fire({
		affectsConfiguration: (k: string) => key.includes(k),
	} satisfies Partial<IConfigurationChangeEvent> as unknown as IConfigurationChangeEvent);
}

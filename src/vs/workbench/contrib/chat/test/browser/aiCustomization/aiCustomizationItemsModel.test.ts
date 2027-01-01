/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceSet } from '../../../../../../base/common/map.js';
import { autorun, constObservable, derived, IObservable, ISettableObservable, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { PluginFormat } from '../../../../../../platform/agentPlugins/common/pluginParsers.js';
import { CustomizationMarketplaceMediaType, getCustomizationMarketplaceIconUri, getCustomizationMarketplaceResourceKey, ICustomizationMarketplaceResource } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ColorScheme } from '../../../../../../platform/theme/common/theme.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { AICustomizationItemsModel } from '../../../browser/aiCustomization/aiCustomizationItemsModel.js';
import { AICustomizationManagementSection, AICustomizationScopes, AICustomizationSources, BUILTIN_STORAGE, IAICustomizationWorkspaceService } from '../../../common/aiCustomizationWorkspaceService.js';
import { ICustomizationHarnessService, ICustomizationItem, ICustomizationItemProvider, ICustomizationSectionNotice, ICustomizationSyncProvider, IHarnessDescriptor } from '../../../common/customizationHarnessService.js';
import { ICustomizationHarnessOperations } from '../../../common/customizationHarness/customizationHarness.js';
import { ICustomizationInventory } from '../../../common/customizationHarness/customizationHarnessTypes.js';
import { ICustomizationPlugin, ICustomizationPluginOperations } from '../../../common/customizationHarness/customizationPluginOperations.js';
import { ContributionEnablementState } from '../../../common/enablement.js';
import { createCustomizationMarketplaceInstallationSnapshot, CustomizationMarketplaceInstallState, emptyCustomizationMarketplaceInstallationSnapshot, ICustomizationMarketplaceInstallationSnapshot, ICustomizationMarketplaceInstallService, RecordedCustomizationMarketplaceInstallState } from '../../../common/customizationMarketplaceInstallService.js';
import { IAgentPluginService, type IAgentPlugin } from '../../../common/plugins/agentPluginService.js';
import { PromptFileSource, PromptsType, Target } from '../../../common/promptSyntax/promptTypes.js';
import { IAgentSource, ICustomAgent, IPromptPath, IPromptsService, PromptsStorage } from '../../../common/promptSyntax/service/promptsService.js';
import { getChatSessionType, LocalChatSessionUri } from '../../../common/model/chatUri.js';
import { basename } from '../../../../../../base/common/resources.js';

suite('AICustomizationItemsModel', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function createEmptyMarketplaceInstallService(): ICustomizationMarketplaceInstallService {
		return new class extends mock<ICustomizationMarketplaceInstallService>() {
			override readonly onDidChange = Event.None;
			override readonly installations = observableValue('marketplaceInstallations', emptyCustomizationMarketplaceInstallationSnapshot);
			override getInstallState(): CustomizationMarketplaceInstallState { return { kind: 'available' }; }
		}();
	}

	/** The operations of a harness whose installed plugins are `inventory`. */
	function createHarnessOperations(sessionResource: URI, inventory: IObservable<ICustomizationInventory<ICustomizationPlugin>>): ICustomizationHarnessOperations {
		return {
			sessionResource,
			plugins: constObservable(new class extends mock<ICustomizationPluginOperations>() {
				override readonly plugins = inventory;
			}()),
			marketplaces: constObservable(undefined),
			mcpServers: constObservable(undefined),
			catalog: constObservable(undefined),
		};
	}

	function harnessPlugin(name: string, effective = true, label = name): ICustomizationPlugin {
		return {
			id: name,
			label,
			scope: AICustomizationScopes.user,
			contentUri: URI.parse(`plugin-test:///${name}`),
			enablement: { effective, global: effective },
			removable: true,
		};
	}

	suite('basics', () => {

		let disposables: DisposableStore;
		let instaService: TestInstantiationService;
		let activeSessionResource: ISettableObservable<URI>;
		let activeHarness: IObservable<string>;
		let availableHarnesses: ISettableObservable<readonly IHarnessDescriptor[]>;
		let descriptorA: IHarnessDescriptor;
		let descriptorB: IHarnessDescriptor;
		let providerA_didChange: Emitter<void>;
		let hooksDidChange: Emitter<void>;
		let providerA_callCount: number;
		let providerA_items: ICustomizationItem[];
		let providerA_hookNotices: ICustomizationSectionNotice[];
		let plugins: ISettableObservable<readonly IAgentPlugin[]>;
		let harnessPlugins: ISettableObservable<ICustomizationInventory<ICustomizationPlugin>>;
		let operationsLifecycle: string[];
		let listPromptFilesResult: Awaited<ReturnType<IPromptsService['listPromptFiles']>>;
		let disabledPromptFilesResult: ResourceSet;
		let marketplaceStates: Map<string, RecordedCustomizationMarketplaceInstallState>;
		let marketplaceInstallations: ISettableObservable<ICustomizationMarketplaceInstallationSnapshot>;
		let marketplaceInstallStateLookups: number;

		function createDescriptor(id: string, provider: ICustomizationItemProvider | undefined, syncProvider?: ICustomizationSyncProvider): IHarnessDescriptor {
			return {
				id,
				label: id,
				icon: Codicon.settingsGear,
				itemProvider: provider,
				syncProvider,
			};
		}

		setup(() => {
			disposables = new DisposableStore();
			providerA_didChange = disposables.add(new Emitter<void>());
			hooksDidChange = disposables.add(new Emitter<void>());
			providerA_callCount = 0;
			providerA_items = [];
			providerA_hookNotices = [];
			listPromptFilesResult = [];
			disabledPromptFilesResult = new ResourceSet();
			marketplaceStates = new Map();
			marketplaceInstallations = observableValue('marketplaceInstallations', emptyCustomizationMarketplaceInstallationSnapshot);
			marketplaceInstallStateLookups = 0;

			const providerA: ICustomizationItemProvider = {
				onDidChange: providerA_didChange.event,
				provideChatSessionCustomizations: (sessionResource: URI, token: CancellationToken) => {
					providerA_callCount++;
					return Promise.resolve(providerA_items.slice());
				},
				provideSectionNotices: (_sessionResource: URI, type: PromptsType) => Promise.resolve(type === PromptsType.hook ? providerA_hookNotices.slice() : []),
			};
			const providerB: ICustomizationItemProvider = {
				onDidChange: Event.None,
				provideChatSessionCustomizations: (sessionResource: URI, token: CancellationToken) => Promise.resolve([]),
			};
			descriptorA = createDescriptor('A', providerA);
			descriptorB = createDescriptor('B', providerB);

			activeSessionResource = observableValue('activeSessionResource', URI.parse(`A:///session`));
			activeHarness = derived(reader => getChatSessionType(activeSessionResource.read(reader)));
			availableHarnesses = observableValue<readonly IHarnessDescriptor[]>('availableHarnesses', [descriptorA, descriptorB]);
			plugins = observableValue<readonly IAgentPlugin[]>('plugins', []);
			harnessPlugins = observableValue<ICustomizationInventory<ICustomizationPlugin>>('harnessPlugins', { resolved: true, items: [] });
			operationsLifecycle = [];

			instaService = workbenchInstantiationService({}, disposables);
			instaService.stub(ICustomizationMarketplaceInstallService, new class extends mock<ICustomizationMarketplaceInstallService>() {
				override readonly onDidChange = Event.None;
				override readonly installations = marketplaceInstallations;
				override getInstallState(resource: ICustomizationMarketplaceResource): CustomizationMarketplaceInstallState {
					marketplaceInstallStateLookups++;
					return marketplaceStates.get(getCustomizationMarketplaceResourceKey(resource)) ?? { kind: 'available' };
				}
			}());

			function customAgentFromPromptPath(promptFile: IPromptPath): ICustomAgent {
				return {
					id: promptFile.uri.toString(),
					uri: promptFile.uri,
					name: promptFile.name ?? basename(promptFile.uri),
					description: promptFile.description,
					target: Target.VSCode,
					visibility: { agentInvocable: true, userInvocable: true },
					enabled: !disabledPromptFilesResult.has(promptFile.uri),
					source: IAgentSource.fromPromptPath(promptFile),
					agentInstructions: { content: '', toolReferences: [] },
				};
			}

			instaService.stub(IPromptsService, {
				onDidChangeCustomAgents: Event.None,
				onDidChangeSlashCommands: Event.None,
				onDidChangeSkills: Event.None,
				onDidChangeHooks: hooksDidChange.event,
				onDidChangeInstructions: Event.None,
				onDidChangeAgentInstructions: Event.None,
				listPromptFiles: async (type: PromptsType) => listPromptFilesResult.filter(f => f.type === type),
				listPromptFilesForStorage: async () => [],
				getCustomAgents: async () => listPromptFilesResult.filter(f => f.type === PromptsType.agent).map(customAgentFromPromptPath),
				findAgentSkills: async () => [],
				getHooks: async () => undefined,
				getInstructionFiles: async () => [],
				getPromptSlashCommands: async () => [],
				listAgentInstructions: async () => [],
				getDisabledPromptFiles: () => disabledPromptFilesResult,
			});

			instaService.stub(IAICustomizationWorkspaceService, {
				activeProjectRoot: observableValue('test', undefined),
				activeProjectLabel: observableValue('test', undefined),
				getActiveProjectRoot: () => undefined,
				managementSections: [AICustomizationManagementSection.Agents],
				isSessionsWindow: false,
				welcomePageFeatures: { showGettingStartedBanner: false },
				getSkillUIIntegrations: () => new Map(),
				hasOverrideProjectRoot: observableValue('test', false),
				commitFiles: async () => true,
				deleteFiles: async () => true,
				generateCustomization: async () => { },
				setOverrideProjectRoot: () => { },
				clearOverrideProjectRoot: () => { },
			});

			instaService.stub(ICustomizationHarnessService, {
				activeSessionResource,
				activeHarness,
				availableHarnesses,
				activeOperations: derived(reader => {
					operationsLifecycle.push('acquire');
					reader.store.add(toDisposable(() => operationsLifecycle.push('release')));
					return createHarnessOperations(activeSessionResource.read(reader), harnessPlugins);
				}),
				getActiveDescriptor: () => availableHarnesses.get().find(d => d.id === activeHarness.get())!,
				findHarnessById: (id: string) => availableHarnesses.get().find(d => d.id === id),
				registerExternalHarness: () => ({ dispose() { } }),
			});

			instaService.stub(IAgentPluginService, {
				plugins,
				enablementModel: {
					readEnabled: () => ContributionEnablementState.EnabledProfile,
					readProfileEnabled: () => true,
					setEnabled: () => { },
					remove: () => { },
				},
			});
		});

		function createLocalPlugin(name: string): IAgentPlugin {
			return {
				uri: URI.parse(`plugin-test://${name}`),
				discovery: 'configured',
				format: PluginFormat.Copilot,
				label: name,
				enablement: observableValue('pluginEnablement', ContributionEnablementState.EnabledProfile),
				remove: async () => true,
				hooks: observableValue('pluginHooks', []),
				commands: observableValue('pluginCommands', []),
				skills: observableValue('pluginSkills', []),
				agents: observableValue('pluginAgents', []),
				instructions: observableValue('pluginInstructions', []),
				mcpServerDefinitions: observableValue('pluginMcpServerDefinitions', []),
				automations: observableValue('pluginAutomations', []),
			};
		}

		teardown(() => disposables.dispose());

		test('exposes per-section observables for all prompts-based sections', () => {
			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			assert.ok(model.getItems(AICustomizationManagementSection.Agents));
			assert.ok(model.getItems(AICustomizationManagementSection.Skills));
			assert.ok(model.getItems(AICustomizationManagementSection.Instructions));
			assert.ok(model.getItems(AICustomizationManagementSection.Prompts));
			assert.ok(model.getItems(AICustomizationManagementSection.Hooks));
		});

		test('links recorded marketplace metadata to its exact installed skill', async () => {
			const uri = URI.parse('agent-host://t/skills/review/SKILL.md');
			const resource: ICustomizationMarketplaceResource = {
				sourceId: 'testSource',
				identifier: 'review',
				displayName: 'Review',
				description: 'Review changes',
				mediaType: CustomizationMarketplaceMediaType.Skill,
				tags: [],
				capabilities: [],
				representativeQueries: [],
				icon: URI.parse('https://example.com/review.png'),
			};
			providerA_items = [{
				uri,
				type: PromptsType.skill,
				name: 'Review',
				source: AICustomizationSources.plugin,
				extensionId: undefined,
				pluginUri: undefined,
				userInvocable: true,
			}];
			const key = getCustomizationMarketplaceResourceKey(resource);
			marketplaceStates.set(key, { kind: 'installed', target: { kind: 'skill', uri } });
			marketplaceInstallations.set(createCustomizationMarketplaceInstallationSnapshot([
				{ resource, state: marketplaceStates.get(key)! },
			]), undefined);
			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			const items = model.getItems(AICustomizationManagementSection.Skills);
			await model.whenSectionLoaded(AICustomizationManagementSection.Skills);
			const installed = items.get()[0]?.marketplace;

			marketplaceStates.set(key, { kind: 'uninstalling', target: { kind: 'skill', uri } });
			marketplaceInstallations.set(createCustomizationMarketplaceInstallationSnapshot([
				{ resource, state: marketplaceStates.get(key)! },
			]), undefined);
			const uninstalling = items.get()[0]?.marketplace;

			assert.deepStrictEqual({
				installed: installed && { identifier: installed.resource.identifier, icon: getCustomizationMarketplaceIconUri(installed.resource.icon, ColorScheme.LIGHT)?.toString(), state: installed.state.kind },
				uninstalling: uninstalling?.state.kind,
				installStateLookups: marketplaceInstallStateLookups,
			}, {
				installed: { identifier: 'review', icon: 'https://example.com/review.png', state: 'installed' },
				uninstalling: 'uninstalling',
				installStateLookups: 0,
			});
		});

		test('does not fetch on construction (lazy)', async () => {
			disposables.add(instaService.createInstance(AICustomizationItemsModel));
			await timeout(0);
			assert.strictEqual(providerA_callCount, 0);
		});

		test('first read of a section triggers a fetch', async () => {
			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			model.getItems(AICustomizationManagementSection.Agents);
			await timeout(0);
			assert.strictEqual(providerA_callCount, 1);
			// Reading a different section does not trigger, as the items are cached
			model.getItems(AICustomizationManagementSection.Skills);
			await timeout(0);
			assert.strictEqual(providerA_callCount, 1);

			providerA_didChange.fire();
			await timeout(0);
			assert.strictEqual(providerA_callCount, 2);
			model.getItems(AICustomizationManagementSection.Agents);
			assert.strictEqual(providerA_callCount, 2);
		});

		test('session-scoped models keep discovery and counts separate from the active harness', async () => {
			providerA_items = [{
				uri: URI.file('/active/SKILL.md'), type: PromptsType.skill, name: 'Active Skill',
				source: AICustomizationSources.plugin, extensionId: undefined, pluginUri: undefined, userInvocable: true,
			}];
			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			await model.whenSectionLoaded(AICustomizationManagementSection.Skills);
			const resource = URI.parse('B:///other-session');
			const scope = disposables.add(model.createSessionModel(resource));
			await scope.model.whenSectionLoaded(AICustomizationManagementSection.Skills);
			assert.deepStrictEqual({
				activeSession: activeSessionResource.get().toString(),
				activeCount: model.getCount(AICustomizationManagementSection.Skills).get(),
				scopedSession: scope.model.getActiveItemSource().sessionResource.toString(),
				scopedCount: scope.model.getCount(AICustomizationManagementSection.Skills).get(),
			}, { activeSession: 'A:/session', activeCount: 1, scopedSession: resource.toString(), scopedCount: 0 });
		});

		test('section notices are fetched with their section and refreshed when the provider changes', async () => {
			providerA_hookNotices = [{ severity: 'warning', title: 'Some hook files could not be loaded', message: 'Invalid hook configuration in a.json' }];
			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			await model.whenSectionLoaded(AICustomizationManagementSection.Hooks);
			const loaded = model.getSectionNotices(AICustomizationManagementSection.Hooks).get();
			providerA_hookNotices = [];
			providerA_didChange.fire();
			await model.whenSectionLoaded(AICustomizationManagementSection.Hooks);
			assert.deepStrictEqual({
				loaded,
				skills: model.getSectionNotices(AICustomizationManagementSection.Skills).get(),
				fixed: model.getSectionNotices(AICustomizationManagementSection.Hooks).get(),
			}, {
				loaded: [{ severity: 'warning', title: 'Some hook files could not be loaded', message: 'Invalid hook configuration in a.json' }],
				skills: [],
				fixed: [],
			});
		});

		test('source.onDidChange refetches only previously-observed sections', async () => {
			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			model.getItems(AICustomizationManagementSection.Agents);
			await timeout(0);
			const before = providerA_callCount;
			providerA_didChange.fire();
			await timeout(0);
			// One refetch for the one observed section — not 5.
			assert.strictEqual(providerA_callCount, before + 1);
		});

		for (const section of [AICustomizationManagementSection.Skills, AICustomizationManagementSection.Plugins] as const) {
			test(`${section} readiness waits for a replacement fetch after a stale result settles`, async () => {
				const first = new DeferredPromise<ICustomizationItem[]>();
				const replacement = new DeferredPromise<ICustomizationItem[]>();
				let pending = first.p;
				const provider = {
					onDidChange: providerA_didChange.event,
					provideChatSessionCustomizations: () => pending,
				};
				availableHarnesses.set([createDescriptor('A', provider), descriptorB], undefined);
				const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
				const count = section === AICustomizationManagementSection.Plugins ? model.getPluginCount() : model.getCount(section);
				let loaded = false;
				const ready = model.whenSectionLoaded(section).then(() => { loaded = true; });

				pending = replacement.p;
				providerA_didChange.fire();
				await timeout(0);
				await first.complete([]);
				await timeout(0);
				const loadedBeforeReplacement = loaded;

				const item: ICustomizationItem = {
					type: section === AICustomizationManagementSection.Plugins ? 'plugin' : PromptsType.skill,
					uri: URI.parse('test:///customizations/Example'),
					name: 'Example',
					source: AICustomizationSources.plugin,
					extensionId: undefined,
					pluginUri: undefined,
				};
				await replacement.complete([item]);
				await ready;
				assert.deepStrictEqual({ loadedBeforeReplacement, count: count.get() }, { loadedBeforeReplacement: false, count: 1 });
			});
		}

		test('unrelated harness changes do not refetch observed sections', async () => {
			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			model.getItems(AICustomizationManagementSection.Agents);
			await timeout(0);
			const before = providerA_callCount;

			availableHarnesses.set([...availableHarnesses.get(), createDescriptor('C', descriptorA.itemProvider)], undefined);
			await timeout(0);

			assert.strictEqual(providerA_callCount, before);
		});

		test('switching harness re-binds and refetches observed sections', async () => {
			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			model.getItems(AICustomizationManagementSection.Agents);
			await timeout(0);
			const sourceA = model.getActiveItemSource();
			activeSessionResource.set(URI.parse('B://session'), undefined);
			await timeout(0);
			const sourceB = model.getActiveItemSource();
			assert.notStrictEqual(sourceA, sourceB);
		});

		test('reuses an empty source until its harness is registered', async () => {
			activeSessionResource.set(URI.parse('C:///session'), undefined);
			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			model.getItems(AICustomizationManagementSection.Agents);
			await model.whenSectionLoaded(AICustomizationManagementSection.Agents);

			const missingSource = model.getActiveItemSource();
			const repeatedMissingSource = model.getActiveItemSource();
			availableHarnesses.set([...availableHarnesses.get(), createDescriptor('C', descriptorA.itemProvider)], undefined);
			await timeout(0);
			await model.whenSectionLoaded(AICustomizationManagementSection.Agents);

			assert.deepStrictEqual({
				reusedMissingSource: repeatedMissingSource === missingSource,
				replacedAfterRegistration: model.getActiveItemSource() !== missingSource,
				providerCallCount: providerA_callCount,
			}, {
				reusedMissingSource: true,
				replacedAfterRegistration: true,
				providerCallCount: 1,
			});
		});

		test('preserves provider-supplied plugin storage when pluginUri is omitted', async () => {
			providerA_items = [{
				uri: URI.parse('agent-host://test-authority/plugins/my-plugin/skills/my-skill/SKILL.md'),
				type: PromptsType.skill,
				name: 'My Skill',
				source: PromptsStorage.plugin,
				extensionId: undefined,
				pluginUri: undefined,
				userInvocable: true,
			}];

			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			const items = model.getItems(AICustomizationManagementSection.Skills);
			await model.whenSectionLoaded(AICustomizationManagementSection.Skills);

			assert.deepStrictEqual(items.get().map(item => ({
				name: item.name,
				source: item.source,
			})), [{
				name: 'My Skill',
				source: AICustomizationSources.plugin,
			}]);
		});

		test('preserves provider-supplied builtin storage when groupKey is omitted', async () => {
			providerA_items = [{
				uri: URI.parse('agent-host://test-authority/builtin/skills/github/SKILL.md'),
				type: PromptsType.skill,
				name: 'Built-in Skill',
				source: AICustomizationSources.builtin,
				extensionId: undefined,
				pluginUri: undefined,
				userInvocable: true,
			}];

			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			const items = model.getItems(AICustomizationManagementSection.Skills);
			await model.whenSectionLoaded(AICustomizationManagementSection.Skills);

			assert.deepStrictEqual(items.get().map(item => ({
				name: item.name,
				source: item.source,
				groupKey: item.groupKey,
				isBuiltin: item.isBuiltin,
			})), [{
				name: 'Built-in Skill',
				source: AICustomizationSources.builtin,
				groupKey: BUILTIN_STORAGE,
				isBuiltin: true,
			}]);
		});

		test('preserves builtin grouping when only groupKey is set (no storage/extensionId/pluginUri)', async () => {
			// Repro of "Agents app built-in shown as User": the Agents app
			// customization provider declares its built-in agents only via
			// `groupKey: BUILTIN_STORAGE` — without `storage`, `extensionId`,
			// `pluginUri`, or a workspace-anchored URI. The URI-sniffing
			// fallback in the normalizer must preserve groupKey/isBuiltin so
			// the list widget renders them under "Built-in" instead of "User".
			providerA_items = [{
				uri: URI.parse('agent-app://builtin/coder.agent.md'),
				type: PromptsType.agent,
				name: 'Coder',
				groupKey: BUILTIN_STORAGE,
				enabled: true,
				extensionId: undefined,
				pluginUri: undefined,
				source: AICustomizationSources.builtin, // Ignored, should be overridden by groupKey
			}];

			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			const items = model.getItems(AICustomizationManagementSection.Agents);
			await model.whenSectionLoaded(AICustomizationManagementSection.Agents);

			assert.deepStrictEqual(items.get().map(item => ({
				name: item.name,
				groupKey: item.groupKey,
				isBuiltin: item.isBuiltin,
			})), [{
				name: 'Coder',
				groupKey: BUILTIN_STORAGE,
				isBuiltin: true,
			}]);
		});

		test('prompt service items preserve storage grouping, metadata, and disabled state without sync provider', async () => {
			availableHarnesses.set([createDescriptor('A', undefined), descriptorB], undefined);
			activeSessionResource.set(URI.parse('A:///session2'), undefined);
			listPromptFilesResult = [{
				uri: URI.parse('file:///workspace/agents/team-agent.agent.md'),
				storage: PromptsStorage.local,
				type: PromptsType.agent,
				name: 'Team Agent',
				description: 'Workspace agent description',
			}];
			disabledPromptFilesResult = new ResourceSet([listPromptFilesResult[0].uri]);

			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			const items = model.getItems(AICustomizationManagementSection.Agents);
			await model.whenSectionLoaded(AICustomizationManagementSection.Agents);

			assert.deepStrictEqual(items.get().map(item => ({
				id: item.id,
				uri: item.uri.toString(),
				name: item.name,
				description: item.description,
				source: item.source,
				disabled: item.disabled,
				groupKey: item.groupKey,
				syncable: item.syncable,
				synced: item.synced,
			})), [{
				id: 'file:///workspace/agents/team-agent.agent.md',
				uri: 'file:///workspace/agents/team-agent.agent.md',
				name: 'Team Agent',
				description: 'Workspace agent description',
				source: AICustomizationSources.local,
				disabled: true,
				groupKey: undefined,
				syncable: undefined,
				synced: undefined,
			}]);
		});

		test('refreshes Local hook inventory without another plugin contribution changing', async () => {
			availableHarnesses.set([createDescriptor('local', undefined)], undefined);
			activeSessionResource.set(LocalChatSessionUri.forSession('hooks-only'), undefined);
			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			const section = AICustomizationManagementSection.Hooks;
			const items = model.getItems(section);
			const count = model.getCount(section);
			await timeout(0);
			await model.whenSectionLoaded(section);
			const snapshots = [items.get().map(item => item.name)];

			const plugin = createLocalPlugin('hooks-only');
			plugins.set([plugin], undefined);
			listPromptFilesResult = ['sessionStart', 'userPromptSubmitted'].map(name => ({
				uri: URI.parse('file:///plugins/hooks-only/hooks.json'),
				name,
				type: PromptsType.hook,
				storage: PromptsStorage.plugin,
				pluginUri: plugin.uri,
				source: PromptFileSource.Plugin,
			}));
			hooksDidChange.fire();
			await timeout(0);
			await model.whenSectionLoaded(section);
			snapshots.push(items.get().map(item => item.name));

			assert.deepStrictEqual({ snapshots, count: count.get() }, {
				snapshots: [[], ['sessionStart', 'userPromptSubmitted']],
				count: 2,
			});
		});

		test('plugin count includes the plugins the harness reports for the session', async () => {
			providerA_items = [
				{
					uri: URI.parse('agent-host://test-authority/plugins/remote-one'),
					type: 'plugin',
					name: 'Remote One',
					source: AICustomizationSources.plugin,
					extensionId: undefined,
					pluginUri: undefined,
					userInvocable: undefined,
				},
				{
					uri: URI.parse('agent-host://test-authority/plugins/remote-two'),
					type: AICustomizationManagementSection.Plugins,
					name: 'Remote Two',
					source: AICustomizationSources.plugin,
					extensionId: undefined,
					pluginUri: undefined,
					userInvocable: undefined,
				},
				{
					uri: URI.parse('agent-host://test-authority/plugins/remote-two/skills/my-skill/SKILL.md'),
					type: PromptsType.skill,
					name: 'My Skill',
					source: AICustomizationSources.plugin,
					extensionId: undefined,
					pluginUri: undefined,
					userInvocable: true,
				},
				{
					uri: URI.parse('agent-host://test-authority/plugins/local-synced'),
					type: 'plugin',
					name: 'Local Synced',
					source: AICustomizationSources.plugin,
					groupKey: 'remote-client',
					extensionId: undefined,
					pluginUri: undefined,
					userInvocable: undefined,
				},
			];

			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			const count = model.getPluginCount();
			await timeout(0);

			assert.strictEqual(count.get(), 3, 'plugin rows of both types count, including the one VS Code provides to the session; the skill does not');
		});

		test('section count excludes disabled items and contributions from disabled plugins', async () => {
			const plugin = createLocalPlugin('parent');
			const pluginEnablement = observableValue('parentPluginEnablement', ContributionEnablementState.DisabledProfile);
			plugins.set([{ ...plugin, enablement: pluginEnablement }], undefined);
			providerA_items = [
				{
					uri: URI.parse('file:///workspace/skills/enabled/SKILL.md'),
					type: PromptsType.skill,
					name: 'Enabled',
					source: AICustomizationSources.local,
					enabled: true,
					extensionId: undefined,
					pluginUri: undefined,
					userInvocable: true,
				},
				{
					uri: URI.parse('file:///workspace/skills/disabled/SKILL.md'),
					type: PromptsType.skill,
					name: 'Disabled',
					source: AICustomizationSources.local,
					enabled: false,
					extensionId: undefined,
					pluginUri: undefined,
					userInvocable: true,
				},
				{
					uri: URI.parse('plugin-test://parent/skills/plugin-skill/SKILL.md'),
					type: PromptsType.skill,
					name: 'Plugin Skill',
					source: AICustomizationSources.plugin,
					enabled: true,
					extensionId: undefined,
					pluginUri: plugin.uri,
					userInvocable: true,
				},
			];

			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			const count = model.getCount(AICustomizationManagementSection.Skills);
			await model.whenSectionLoaded(AICustomizationManagementSection.Skills);
			const disabledCount = count.get();

			pluginEnablement.set(ContributionEnablementState.EnabledProfile, undefined);

			assert.deepStrictEqual({ disabledCount, enabledCount: count.get() }, { disabledCount: 1, enabledCount: 2 });
		});

		test('plugin count excludes disabled installed and session plugins', async () => {
			harnessPlugins.set({ resolved: true, items: [harnessPlugin('installed-disabled', false)] }, undefined);
			providerA_items = [{
				uri: URI.parse('agent-host://test-authority/plugins/remote-disabled'),
				type: 'plugin',
				name: 'Remote Disabled',
				source: AICustomizationSources.plugin,
				enabled: false,
				extensionId: undefined,
				pluginUri: undefined,
				userInvocable: undefined,
			}];

			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			const count = model.getPluginCount();
			await timeout(0);
			const disabledCount = count.get();

			harnessPlugins.set({ resolved: true, items: [harnessPlugin('installed-disabled', true)] }, undefined);

			assert.deepStrictEqual({ disabledCount, enabledCount: count.get() }, { disabledCount: 0, enabledCount: 1 });
		});

		test('installed plugin changes update plugin count without refetching provider customizations', async () => {
			providerA_items = [{
				uri: URI.parse('agent-host://test-authority/plugins/remote-one'),
				type: 'plugin',
				name: 'Remote One',
				source: AICustomizationSources.plugin,
				extensionId: undefined,
				pluginUri: undefined,
				userInvocable: undefined,
			}];

			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			const count = model.getPluginCount();
			await timeout(0);
			const callsAfterInitialCount = providerA_callCount;

			harnessPlugins.set({ resolved: true, items: [harnessPlugin('installed-one')] }, undefined);
			await timeout(0);

			assert.deepStrictEqual({
				count: count.get(),
				providerA_callCount,
			}, {
				count: 2,
				providerA_callCount: callsAfterInitialCount,
			});
		});

		test('plugin count dedupes session plugins that are also installed', async () => {
			providerA_items = [{
				uri: URI.parse('agent-host://test-authority/plugins/model-council'),
				type: 'plugin',
				name: 'model-council',
				source: AICustomizationSources.plugin,
				extensionId: undefined,
				pluginUri: undefined,
				userInvocable: undefined,
			}];

			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			const count = model.getPluginCount();
			await timeout(0);
			assert.strictEqual(count.get(), 1, 'before install: only the session plugin counts');

			harnessPlugins.set({ resolved: true, items: [harnessPlugin('model-council')] }, undefined);
			await timeout(0);

			assert.strictEqual(count.get(), 1, 'after install: the session plugin is folded into the installed one');
		});

		test('plugins section loads once the harness reports its installed plugins', async () => {
			harnessPlugins.set({ resolved: false, items: [] }, undefined);
			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			const count = model.getPluginCount();
			let loaded = false;
			const whenLoaded = model.whenSectionLoaded(AICustomizationManagementSection.Plugins).then(() => loaded = true);
			await timeout(0);
			const loadedBeforeInventory = loaded;

			harnessPlugins.set({ resolved: true, items: [harnessPlugin('installed-one')] }, undefined);
			await whenLoaded;

			assert.deepStrictEqual({ loadedBeforeInventory, count: count.get() }, { loadedBeforeInventory: false, count: 1 });
		});

		test('plugins section loads when the harness fails to report its installed plugins', async () => {
			harnessPlugins.set({ resolved: false, items: [] }, undefined);
			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			const whenLoaded = model.whenSectionLoaded(AICustomizationManagementSection.Plugins);

			harnessPlugins.set({ resolved: false, items: [], error: 'The plugins could not be loaded.' }, undefined);
			await whenLoaded;
		});

		test('reading the plugin count keeps the harness operations acquired until the model is disposed', async () => {
			const model = instaService.createInstance(AICustomizationItemsModel);
			model.getPluginCount().get();
			model.getPluginCount().get();
			const whileObserved = [...operationsLifecycle];
			model.dispose();

			assert.deepStrictEqual({ whileObserved, afterDispose: operationsLifecycle }, {
				whileObserved: ['acquire'],
				afterDispose: ['acquire', 'release'],
			});
		});

		test('does not double-count local syncable items when itemProvider and syncProvider are both present', async () => {
			// Regression: ProviderCustomizationItemSource.fetchItems used to unconditionally
			// append fetchLocalSyncableItems even when an itemProvider was present, causing
			// items reported by the provider to also show up via local enumeration.
			const syncProvider_didChange = disposables.add(new Emitter<void>());
			const syncProvider: ICustomizationSyncProvider = {
				onDidChange: syncProvider_didChange.event,
				isDisabled: () => false,
				setDisabled: () => { },
			};
			const providerWithSync: ICustomizationItemProvider = {
				onDidChange: providerA_didChange.event,
				provideChatSessionCustomizations: (sessionResource: URI, token: CancellationToken) => {
					providerA_callCount++;
					return Promise.resolve(providerA_items.slice());
				},
			};
			availableHarnesses.set([createDescriptor('A', providerWithSync, syncProvider), descriptorB], undefined);

			providerA_items = [{
				uri: URI.parse('agent-host://test-authority/agents/coder.agent.md'),
				type: PromptsType.agent,
				name: 'Coder',
				source: AICustomizationSources.user,
				extensionId: undefined,
				pluginUri: undefined,
			}];
			listPromptFilesResult = [{
				uri: URI.parse('file:///user/agents/coder.agent.md'),
				storage: PromptsStorage.user,
				type: PromptsType.agent,
			}];

			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			const items = model.getItems(AICustomizationManagementSection.Agents);
			await model.whenSectionLoaded(AICustomizationManagementSection.Agents);

			assert.deepStrictEqual(items.get().map(i => i.name), ['Coder']);
		});

		test('syncProvider.onDidChange does not refetch when itemProvider is present', async () => {
			// The data path early-returns to provider items only when itemProvider exists,
			// so subscribing to syncProvider/promptsService events would cause duplicate
			// refreshes for providers that already forward those underlying events.
			const syncProvider_didChange = disposables.add(new Emitter<void>());
			const syncProvider: ICustomizationSyncProvider = {
				onDidChange: syncProvider_didChange.event,
				isDisabled: () => false,
				setDisabled: () => { },
			};
			const providerWithSync: ICustomizationItemProvider = {
				onDidChange: providerA_didChange.event,
				provideChatSessionCustomizations: (sessionResource: URI, token: CancellationToken) => {
					providerA_callCount++;
					return Promise.resolve(providerA_items.slice());
				},
			};
			availableHarnesses.set([createDescriptor('A', providerWithSync, syncProvider), descriptorB], undefined);

			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			model.getItems(AICustomizationManagementSection.Agents);
			await timeout(0);
			const before = providerA_callCount;

			syncProvider_didChange.fire();
			await timeout(0);

			assert.strictEqual(providerA_callCount, before, 'syncProvider events must not trigger refetches when itemProvider owns the data path');
		});
	});

	suite('data sources', () => {

		let disposables: DisposableStore;
		let instaService: TestInstantiationService;

		let providerDidChange: Emitter<void>;
		let providerItems: ICustomizationItem[];
		let plugins: ISettableObservable<readonly IAgentPlugin[]>;
		let harnessPlugins: ISettableObservable<ICustomizationInventory<ICustomizationPlugin>>;

		setup(() => {
			disposables = new DisposableStore();
			providerDidChange = disposables.add(new Emitter<void>());
			providerItems = [];
			plugins = observableValue<readonly IAgentPlugin[]>('plugins', []);
			harnessPlugins = observableValue<ICustomizationInventory<ICustomizationPlugin>>('harnessPlugins', { resolved: true, items: [] });

			const provider: ICustomizationItemProvider = {
				onDidChange: providerDidChange.event,
				provideChatSessionCustomizations: (sessionResource: URI, token: CancellationToken) => Promise.resolve(providerItems.slice()),
			};
			const descriptor: IHarnessDescriptor = {
				id: 'A',
				label: 'A',
				icon: Codicon.settingsGear,
				itemProvider: provider,
			};
			const sessionResource = URI.parse('A:///active-session');
			const availableHarnesses = observableValue<readonly IHarnessDescriptor[]>('availableHarnesses', [descriptor]);

			instaService = workbenchInstantiationService({}, disposables);
			instaService.stub(ICustomizationMarketplaceInstallService, createEmptyMarketplaceInstallService());
			instaService.stub(IPromptsService, {
				onDidChangeCustomAgents: Event.None,
				onDidChangeSlashCommands: Event.None,
				onDidChangeSkills: Event.None,
				onDidChangeHooks: Event.None,
				onDidChangeInstructions: Event.None,
				onDidChangeAgentInstructions: Event.None,
				listPromptFiles: async () => [],
				listPromptFilesForStorage: async () => [],
				getCustomAgents: async () => [],
				findAgentSkills: async () => [],
				getHooks: async () => undefined,
				getInstructionFiles: async () => [],
				getDisabledPromptFiles: () => new ResourceSet(),
			});
			instaService.stub(IAICustomizationWorkspaceService, {
				activeProjectRoot: observableValue('test', undefined),
				activeProjectLabel: observableValue('test', undefined),
				getActiveProjectRoot: () => undefined,
				managementSections: [AICustomizationManagementSection.Agents],
				isSessionsWindow: false,
				welcomePageFeatures: { showGettingStartedBanner: false },
				getSkillUIIntegrations: () => new Map(),
				hasOverrideProjectRoot: observableValue('test', false),
				commitFiles: async () => true,
				deleteFiles: async () => true,
				generateCustomization: async () => { },
				setOverrideProjectRoot: () => { },
				clearOverrideProjectRoot: () => { },
			});
			const activeSessionResource = observableValue('activeSessionResource', sessionResource);
			const activeHarness = derived(reader => getChatSessionType(activeSessionResource.read(reader)));
			instaService.stub(ICustomizationHarnessService, {
				activeSessionResource,
				activeHarness,
				availableHarnesses,
				activeOperations: derived(reader => createHarnessOperations(activeSessionResource.read(reader), harnessPlugins)),
				getActiveDescriptor: () => availableHarnesses.get().find(d => d.id === activeHarness.get())!,
				findHarnessById: (id: string) => availableHarnesses.get().find(d => d.id === id),
				registerExternalHarness: () => ({ dispose() { } }),
			});
			instaService.stub(IAgentPluginService, {
				plugins,
				enablementModel: {
					readEnabled: () => ContributionEnablementState.EnabledProfile,
					readProfileEnabled: () => true,
					setEnabled: () => { },
					remove: () => { },
				},
			});
		});

		teardown(() => disposables.dispose());

		function harnessPluginRow(name: string, overrides: Partial<ICustomizationItem> = {}): ICustomizationItem {
			return {
				uri: URI.parse(`agent-host://t/plugins/${name}`),
				type: 'plugin',
				name,
				source: AICustomizationSources.plugin,
				extensionId: undefined,
				pluginUri: undefined,
				userInvocable: undefined,
				...overrides,
			};
		}

		function providerSkill(name: string, uri: string = `agent-host://t/skills/${name}/SKILL.md`): ICustomizationItem {
			return {
				uri: URI.parse(uri),
				type: PromptsType.skill,
				name,
				source: AICustomizationSources.plugin,
				extensionId: undefined,
				pluginUri: undefined,
				userInvocable: true,
			};
		}

		function providerOfType(type: PromptsType, name: string): ICustomizationItem {
			return {
				uri: URI.parse(`agent-host://t/${type}/${name}`),
				type,
				name,
				// Hooks pre-expanded items are kept under `plugin` storage; using
				// plugin storage uniformly avoids the file-system expansion path
				// in tests for non-hook types as well.
				source: AICustomizationSources.plugin,
				extensionId: undefined,
				pluginUri: undefined,
				userInvocable: true,
			};
		}

		const sectionsByType = [
			[AICustomizationManagementSection.Agents, PromptsType.agent],
			[AICustomizationManagementSection.Skills, PromptsType.skill],
			[AICustomizationManagementSection.Instructions, PromptsType.instructions],
			[AICustomizationManagementSection.Prompts, PromptsType.prompt],
			[AICustomizationManagementSection.Hooks, PromptsType.hook],
		] as const;

		for (const [section, type] of sectionsByType) {
			test(`getCount(${section}) mirrors provider items filtered by type=${type}`, async () => {
				providerItems = [
					providerOfType(type, 'a'),
					providerOfType(type, 'b'),
					providerOfType(PromptsType.agent, 'unrelated-1'),
					providerOfType(PromptsType.skill, 'unrelated-2'),
				];

				const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
				const count = model.getCount(section);
				await model.whenSectionLoaded(section);

				const expected = providerItems.filter(i => i.type === type).length;
				assert.strictEqual(count.get(), expected, `${section} count should equal provider items where type === ${type}`);
			});
		}

		test('getCount reacts to provider onDidChange for observed sections', async () => {
			providerItems = [providerSkill('one')];

			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			const count = model.getCount(AICustomizationManagementSection.Skills);
			await model.whenSectionLoaded(AICustomizationManagementSection.Skills);
			assert.strictEqual(count.get(), 1, 'initial fetch reflects provider state');

			providerItems = [providerSkill('one'), providerSkill('two')];
			providerDidChange.fire();
			await timeout(0);

			assert.strictEqual(count.get(), 2, 'count refetches after provider change');
		});

		test('getPluginCount returns the installed plugin count when the harness reports no other plugins', async () => {
			providerItems = [providerSkill('not-a-plugin-row')];
			harnessPlugins.set({ resolved: true, items: [harnessPlugin('installed-a'), harnessPlugin('installed-b')] }, undefined);

			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			const count = model.getPluginCount();
			await timeout(0);

			assert.strictEqual(count.get(), 2);
		});

		test('getPluginCount returns the session plugin count when nothing is installed', async () => {
			providerItems = [
				harnessPluginRow('x'),
				harnessPluginRow('y', { type: AICustomizationManagementSection.Plugins }),
				harnessPluginRow('synced', { groupKey: 'remote-client' }),
			];

			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			const count = model.getPluginCount();
			await model.whenSectionLoaded(AICustomizationManagementSection.Plugins);

			assert.strictEqual(count.get(), 3, 'both internal "plugin" and API "plugins" types count, as does the plugin VS Code provides');
		});

		test('getPluginCount sums installed plugins and unique session plugins', async () => {
			providerItems = [
				harnessPluginRow('dup'),
				harnessPluginRow('uniq'),
			];
			harnessPlugins.set({ resolved: true, items: [harnessPlugin('dup'), harnessPlugin('installed-only')] }, undefined);

			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			const count = model.getPluginCount();
			await timeout(0);

			assert.strictEqual(count.get(), 3, 'dup is counted once as installed; uniq adds, installed-only adds');
		});

		test('getPluginCount dedups against the folder name when an installed plugin has no label', async () => {
			// The Plugins section shows an unlabeled plugin under its folder name and dedups session plugins against it.
			providerItems = [harnessPluginRow('basename-match')];
			harnessPlugins.set({ resolved: true, items: [harnessPlugin('basename-match', true, '')] }, undefined);

			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			const count = model.getPluginCount();
			await timeout(0);

			assert.strictEqual(count.get(), 1, 'the session plugin is folded into the unlabeled installed plugin');
		});
	});

	// Regression coverage for the agent-host harness path
	// (`PureItemProviderItemSource`). The item-source caches the provider's
	// items and applies each section's `promptType` filter at fetch time,
	// so reading one section (e.g. Agents) must not poison the cached
	// items for any other section (e.g. Instructions).
	suite('agent host item source caches all types', () => {

		let disposables: DisposableStore;
		let instaService: TestInstantiationService;
		let providerItems: ICustomizationItem[];
		let onDidChangeProvider: Emitter<void>;
		let onDidProvide: Emitter<void>;
		let pendingProvides: DeferredPromise<ICustomizationItem[]>[];

		setup(() => {
			disposables = new DisposableStore();
			providerItems = [];
			onDidChangeProvider = disposables.add(new Emitter<void>());
			onDidProvide = disposables.add(new Emitter<void>());
			pendingProvides = [];

			const sessionType = 'agent-host-test';
			const provider: ICustomizationItemProvider = {
				onDidChange: onDidChangeProvider.event,
				provideChatSessionCustomizations: () => {
					const pending = pendingProvides.shift();
					onDidProvide.fire();
					return pending?.p ?? Promise.resolve(providerItems.slice());
				},
			};
			const descriptor: IHarnessDescriptor = {
				id: sessionType,
				label: 'Agent Host Test',
				icon: Codicon.settingsGear,
				itemProvider: provider,
			};
			const sessionResource = URI.parse(`${sessionType}:///active-session`);
			const availableHarnesses = observableValue<readonly IHarnessDescriptor[]>('availableHarnesses', [descriptor]);

			instaService = workbenchInstantiationService({}, disposables);
			instaService.stub(ICustomizationMarketplaceInstallService, createEmptyMarketplaceInstallService());
			instaService.stub(IPromptsService, {
				onDidChangeCustomAgents: Event.None,
				onDidChangeSlashCommands: Event.None,
				onDidChangeSkills: Event.None,
				onDidChangeHooks: Event.None,
				onDidChangeInstructions: Event.None,
				onDidChangeAgentInstructions: Event.None,
				listPromptFiles: async () => [],
				listPromptFilesForStorage: async () => [],
				getCustomAgents: async () => [],
				findAgentSkills: async () => [],
				getHooks: async () => undefined,
				getInstructionFiles: async () => [],
				getDisabledPromptFiles: () => new ResourceSet(),
			});
			instaService.stub(IAICustomizationWorkspaceService, {
				activeProjectRoot: observableValue('test', undefined),
				activeProjectLabel: observableValue('test', undefined),
				getActiveProjectRoot: () => undefined,
				managementSections: [AICustomizationManagementSection.Agents],
				isSessionsWindow: false,
				welcomePageFeatures: { showGettingStartedBanner: false },
				getSkillUIIntegrations: () => new Map(),
				hasOverrideProjectRoot: observableValue('test', false),
				commitFiles: async () => true,
				deleteFiles: async () => true,
				generateCustomization: async () => { },
				setOverrideProjectRoot: () => { },
				clearOverrideProjectRoot: () => { },
			});
			const activeSessionResource = observableValue('activeSessionResource', sessionResource);
			const activeHarness = derived(reader => getChatSessionType(activeSessionResource.read(reader)));
			instaService.stub(ICustomizationHarnessService, {
				activeSessionResource,
				activeHarness,
				availableHarnesses,
				activeOperations: constObservable(undefined),
				getActiveDescriptor: () => availableHarnesses.get().find(d => d.id === activeHarness.get())!,
				findHarnessById: (id: string) => availableHarnesses.get().find(d => d.id === id),
				registerExternalHarness: () => ({ dispose() { } }),
			});
			instaService.stub(IAgentPluginService, {
				plugins: observableValue<readonly IAgentPlugin[]>('plugins', []),
				enablementModel: {
					readEnabled: () => ContributionEnablementState.EnabledProfile,
					readProfileEnabled: () => true,
					setEnabled: () => { },
					remove: () => { },
				},
			});
		});

		teardown(() => disposables.dispose());

		test('observing one section does not hide items of other sections', async () => {
			providerItems = [
				{ uri: URI.parse('agent-host://t/agents/coder.agent.md'), type: PromptsType.agent, name: 'coder', source: AICustomizationSources.plugin, extensionId: undefined, pluginUri: undefined, userInvocable: true },
				{ uri: URI.parse('agent-host://t/rules/style.instructions.md'), type: PromptsType.instructions, name: 'style', source: AICustomizationSources.plugin, extensionId: undefined, pluginUri: undefined, userInvocable: undefined },
				{ uri: URI.parse('agent-host://t/skills/repo/SKILL.md'), type: PromptsType.skill, name: 'repo', source: AICustomizationSources.plugin, extensionId: undefined, pluginUri: undefined, userInvocable: true },
			];

			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			// Observe the Agents section first — this primes the underlying
			// cache. Then observe Instructions on the same model; the bug
			// caused this second observation to see an empty list because
			// the cache had already been normalized for `PromptsType.agent`.
			const agentItems = model.getItems(AICustomizationManagementSection.Agents);
			await model.whenSectionLoaded(AICustomizationManagementSection.Agents);
			const instructionItems = model.getItems(AICustomizationManagementSection.Instructions);
			await model.whenSectionLoaded(AICustomizationManagementSection.Instructions);

			assert.deepStrictEqual(
				{
					agents: agentItems.get().map(i => i.name).sort(),
					instructions: instructionItems.get().map(i => i.name).sort(),
				},
				{
					agents: ['coder'],
					instructions: ['style'],
				},
			);
		});

		test('a change while the provider resolves does not show an empty list', async () => {
			const skill = (name: string): ICustomizationItem => ({ uri: URI.parse(`agent-host://t/skills/${name}/SKILL.md`), type: PromptsType.skill, name, source: AICustomizationSources.plugin, extensionId: undefined, pluginUri: undefined, userInvocable: true });
			providerItems = [skill('commit'), skill('review')];
			const model = disposables.add(instaService.createInstance(AICustomizationItemsModel));
			const items = model.getItems(AICustomizationManagementSection.Skills);
			await model.whenSectionLoaded(AICustomizationManagementSection.Skills);
			const shown: string[][] = [];
			disposables.add(autorun(reader => { shown.push(items.read(reader).map(item => item.name)); }));

			// The first refetch is still waiting for the provider when a second change invalidates its result.
			const first = new DeferredPromise<ICustomizationItem[]>();
			const second = new DeferredPromise<ICustomizationItem[]>();
			pendingProvides.push(first, second);
			const firstRequested = Event.toPromise(onDidProvide.event);
			onDidChangeProvider.fire();
			await firstRequested;
			onDidChangeProvider.fire();
			await first.complete(providerItems.slice());
			// Let the first refetch finish before the refetch scheduled by the second change starts.
			await timeout(0);
			await second.complete([...providerItems, skill('triage')]);
			await model.whenSectionLoaded(AICustomizationManagementSection.Skills);

			assert.deepStrictEqual(shown, [
				['commit', 'review'],
				['commit', 'review', 'triage'],
			]);
		});
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../../base/common/errors.js';
import { Event } from '../../../../../../base/common/event.js';
import { autorun, constObservable, derived, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { InMemoryStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IExtensionService } from '../../../../../services/extensions/common/extensions.js';
import { IWorkbenchMcpManagementService, LocalMcpServerScope } from '../../../../../services/mcp/common/mcpWorkbenchManagementService.js';
import { IMcpWorkspaceInstallTargetService } from '../../../../../services/mcp/common/mcpWorkspaceInstallTargetService.js';
import { IMcpServer, IMcpService, IMcpWorkbenchService, IWorkbenchMcpServer, McpCollectionDefinition, McpCollectionProvenance, McpConnectionState, McpServerDefinition } from '../../../../mcp/common/mcpTypes.js';
import { ExtensionIdentifier, IExtensionDescription } from '../../../../../../platform/extensions/common/extensions.js';
import { LocalCustomizationHarness } from '../../../browser/aiCustomization/localCustomizationHarness.js';
import { ChatConfiguration } from '../../../common/constants.js';
import { CollisionEnablementModel, ContributionEnablementState, EnablementModel, IEnablementModel } from '../../../common/enablement.js';
import { IAgentPlugin, IAgentPluginMcpServerDefinition, IAgentPluginService, IAgentPluginSkill } from '../../../common/plugins/agentPluginService.js';
import { IAgentPluginRepositoryService } from '../../../common/plugins/agentPluginRepositoryService.js';
import { parseAutomationBlueprint } from '../../../common/automations/automationBlueprint.js';
import { IMarketplaceReference, parseMarketplaceReference } from '../../../common/plugins/marketplaceReference.js';
import { IInstallPluginFromSourceResult, IPluginInstallService } from '../../../common/plugins/pluginInstallService.js';
import { IFetchMarketplacePluginsOptions, IMarketplaceInstalledPlugin, IMarketplacePlugin, IPluginMarketplaceService, MarketplaceType, PluginSourceKind } from '../../../common/plugins/pluginMarketplaceService.js';
import { createCustomizationMarketplaceInstallationSnapshot, ICustomizationMarketplaceInstallService, IRecordedCustomizationMarketplaceResource } from '../../../common/customizationMarketplaceInstallService.js';
import { HookType } from '../../../common/promptSyntax/hookTypes.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { ICustomizationMarketplaceResource } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { createInMemoryFileService } from '../../../../../../platform/files/test/common/inMemoryFileService.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { IPathService } from '../../../../../services/path/common/pathService.js';

/** A plugin that contains nothing unless a test says otherwise. */
class TestAgentPlugin extends mock<IAgentPlugin>() {
	override readonly hooks: IAgentPlugin['hooks'] = constObservable([]);
	override readonly commands: IAgentPlugin['commands'] = constObservable([]);
	override readonly skills: IAgentPlugin['skills'] = constObservable([]);
	override readonly agents: IAgentPlugin['agents'] = constObservable([]);
	override readonly instructions: IAgentPlugin['instructions'] = constObservable([]);
	override readonly mcpServerDefinitions: IAgentPlugin['mcpServerDefinitions'] = constObservable([]);
	override readonly automations: IAgentPlugin['automations'] = constObservable([]);
}

suite('LocalCustomizationHarness', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	interface IHarnessOptions {
		readonly mcpEnablement?: IEnablementModel;
		readonly mcpServers?: readonly IMcpServer[];
		readonly workbenchMcpServers?: readonly IWorkbenchMcpServer[];
		readonly extensions?: readonly IExtensionDescription[];
		/** Records the removals the harness delegates. */
		readonly calls?: string[];
		readonly pluginEnablement?: IEnablementModel;
		readonly plugins?: readonly IAgentPlugin[];
		readonly installService?: IPluginInstallService;
		readonly marketplaceService?: IPluginMarketplaceService;
		readonly configurationService?: TestConfigurationService;
		readonly repositoryService?: IAgentPluginRepositoryService;
		readonly fileService?: IFileService;
		readonly installations?: readonly IRecordedCustomizationMarketplaceResource[];
	}

	function createHarness(options: IHarnessOptions): LocalCustomizationHarness {
		const instantiationService = disposables.add(new TestInstantiationService());
		const configurationService = options.configurationService ?? new TestConfigurationService();
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IMcpService, new class extends mock<IMcpService>() {
			override readonly servers = constObservable(options.mcpServers ?? []);
			override readonly enablementModel = options.mcpEnablement!;
		}());
		instantiationService.stub(IMcpWorkbenchService, new class extends mock<IMcpWorkbenchService>() {
			override readonly local = options.workbenchMcpServers ?? [];
			override readonly onChange = Event.None;
			override readonly onReset = Event.None;
			override readonly whenInitialLocalMcpServersLoaded = Promise.resolve();
			override async uninstall(server: IWorkbenchMcpServer) {
				options.calls?.push(`uninstall ${server.id}`);
			}
		}());
		instantiationService.stub(IExtensionService, new class extends mock<IExtensionService>() {
			override readonly extensions = options.extensions ?? [];
			override readonly onDidChangeExtensions = Event.None;
		}());
		instantiationService.stub(IWorkbenchMcpManagementService, new class extends mock<IWorkbenchMcpManagementService>() { }());
		instantiationService.stub(IMcpWorkspaceInstallTargetService, new class extends mock<IMcpWorkspaceInstallTargetService>() {
			override getTargets() {
				return [];
			}
		}());
		instantiationService.stub(IAgentPluginService, new class extends mock<IAgentPluginService>() {
			override readonly plugins = constObservable(options.plugins ?? []);
			override readonly enablementModel = options.pluginEnablement ?? disposables.add(new EnablementModel('test.pluginEnablement', disposables.add(new InMemoryStorageService())));
		}());
		instantiationService.stub(IPluginInstallService, options.installService ?? new class extends mock<IPluginInstallService>() { }());
		instantiationService.stub(IPluginMarketplaceService, options.marketplaceService ?? new class extends mock<IPluginMarketplaceService>() { }());
		instantiationService.stub(IAgentPluginRepositoryService, options.repositoryService ?? new class extends mock<IAgentPluginRepositoryService>() {
			override getRepositoryUri(marketplace: IMarketplaceReference) { return URI.file(`/cache/${marketplace.cacheSegments.join('/')}`); }
		}());
		instantiationService.stub(ICustomizationMarketplaceInstallService, new class extends mock<ICustomizationMarketplaceInstallService>() {
			override readonly installations = constObservable(createCustomizationMarketplaceInstallationSnapshot(options.installations ?? []));
			override async uninstall(resource: ICustomizationMarketplaceResource) {
				options.calls?.push(`uninstall ${resource.identifier} from its catalog`);
			}
		}());
		instantiationService.stub(IFileService, options.fileService ?? new class extends mock<IFileService>() { }());
		instantiationService.stub(IPathService, new class extends mock<IPathService>() {
			override userHome(): URI;
			override userHome(): Promise<URI>;
			override userHome(): URI | Promise<URI> { return URI.file('/home/test'); }
		}());
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IWorkspaceContextService, new class extends mock<IWorkspaceContextService>() {
			override readonly onDidChangeWorkbenchState = Event.None;
			override readonly onDidChangeWorkspaceFolders = Event.None;
			override getWorkbenchState() {
				return WorkbenchState.FOLDER;
			}
		}());
		instantiationService.stub(IWorkbenchEnvironmentService, new class extends mock<IWorkbenchEnvironmentService>() { }());
		return disposables.add(instantiationService.createInstance(LocalCustomizationHarness));
	}

	test('changes one MCP enablement level at a time without touching colliding servers', async () => {
		const base = disposables.add(new EnablementModel('test.mcpEnablement', disposables.add(new InMemoryStorageService())));
		const collisionGroup = ['other', 'server'];
		const enablementModel = new CollisionEnablementModel(base, constObservable(new Map([['server', collisionGroup], ['other', collisionGroup]])));
		const reference = createHarness({ mcpEnablement: enablementModel }).acquire(URI.parse('vscode-chat-session://local/session'));
		const mcpServers = reference.object.mcpServers.get()!;

		enablementModel.setEnabled('server', ContributionEnablementState.DisabledWorkspace);
		await mcpServers.setEnabled('server', 'workspace', null);
		const afterInherit = [base.readEnabled('server'), base.readEnabled('other')];
		enablementModel.setEnabled('server', ContributionEnablementState.DisabledWorkspace);
		await mcpServers.setEnabled('server', 'global', false);
		const afterGlobalDisable = [base.readEnabled('server'), base.readProfileEnabled('server')];
		await mcpServers.setEnabled('server', 'global', true);
		const afterGlobalEnable = [base.readWorkspaceEnabled('server'), base.readProfileEnabled('server'), base.readEnabled('other')];
		await assert.rejects(mcpServers.setEnabled('server', 'session', false));
		reference.dispose();

		assert.deepStrictEqual({ afterInherit, afterGlobalDisable, afterGlobalEnable, scopes: mcpServers.enablementScopes }, {
			afterInherit: [ContributionEnablementState.EnabledProfile, ContributionEnablementState.EnabledProfile],
			afterGlobalDisable: [ContributionEnablementState.DisabledWorkspace, false],
			afterGlobalEnable: [false, true, ContributionEnablementState.EnabledProfile],
			scopes: ['global', 'workspace'],
		});
	});

	test('reports where each MCP server comes from, and removes a server installed from a catalog through its installation', async () => {
		const calls: string[] = [];
		const mcpEnablement = disposables.add(new EnablementModel('test.mcpEnablement', disposables.add(new InMemoryStorageService())));
		const collection = (id: string, provenance: McpCollectionProvenance, source?: ExtensionIdentifier) => new class extends mock<McpCollectionDefinition>() {
			override readonly id = id;
			override readonly provenance = provenance;
			override readonly source = source;
		}();
		const runtimeServer = (id: string, label: string, definitions: McpCollectionDefinition) => new class extends mock<IMcpServer>() {
			override readonly definition = new class extends mock<McpServerDefinition>() {
				override readonly id = id;
				override readonly label = label;
			}();
			override readonly collection = { id: definitions.id, label: 'collection', order: 0 };
			override readonly connectionState = constObservable<McpConnectionState>({ state: McpConnectionState.Kind.Stopped });
			override readDefinitions() {
				return constObservable({ server: undefined, collection: definitions });
			}
		}();
		const reference = createHarness({
			mcpEnablement,
			calls,
			mcpServers: [
				runtimeServer('fetch', 'fetch', collection('mcp.config.usrlocal', McpCollectionProvenance.UserProfile)),
				runtimeServer('docs', 'docs', collection('plugin.file:///plugins/docs', McpCollectionProvenance.Plugin)),
				runtimeServer('acme', 'acme', collection('acme.tools/servers', McpCollectionProvenance.Extension, new ExtensionIdentifier('acme.tools'))),
				runtimeServer('github', 'github', collection('github.copilot-chat/github', McpCollectionProvenance.Extension, new ExtensionIdentifier('GitHub.copilot-chat'))),
			],
			workbenchMcpServers: [new class extends mock<IWorkbenchMcpServer>() {
				override readonly id = 'fetch';
				override readonly name = 'fetch';
				override readonly label = 'fetch';
				override readonly description = 'Fetches pages';
				override readonly local = new class extends mock<NonNullable<IWorkbenchMcpServer['local']>>() {
					override readonly scope = LocalMcpServerScope.User;
					override readonly mcpResource = URI.file('/home/test/mcp.json');
				}();
			}()],
			installations: [{
				resource: new class extends mock<ICustomizationMarketplaceResource>() {
					override readonly identifier = 'fetch-catalog';
					override readonly icon = URI.parse('https://example.com/fetch.png');
				}(),
				state: { kind: 'installed', target: { kind: 'mcp', id: 'fetch' } },
			}],
			extensions: [new class extends mock<IExtensionDescription>() {
				override readonly identifier = new ExtensionIdentifier('acme.tools');
				override readonly displayName = 'Acme Tools';
			}()],
		}).acquire(URI.parse('vscode-chat-session://local/session'));
		const mcpServers = reference.object.mcpServers.get()!;

		const servers = mcpServers.servers.get().items.map(server => ({
			id: server.id,
			scope: server.scope,
			...(server.pluginId ? { pluginId: server.pluginId } : {}),
			...(server.supplier ? { supplier: server.supplier } : {}),
			...(server.description ? { description: server.description } : {}),
			...(server.icon ? { icon: server.icon.toString() } : {}),
			...(server.definitionUri ? { definitionUri: server.definitionUri.path } : {}),
			removable: server.removable,
		}));
		await mcpServers.uninstall('fetch');
		reference.dispose();

		assert.deepStrictEqual({ servers, calls }, {
			servers: [
				{ id: 'fetch', scope: 'user', description: 'Fetches pages', icon: 'https://example.com/fetch.png', definitionUri: '/home/test/mcp.json', removable: true },
				{ id: 'docs', scope: 'user', pluginId: 'file:///plugins/docs', removable: false },
				{ id: 'acme', scope: 'user', supplier: { kind: 'extension', id: 'acme.tools', label: 'Acme Tools' }, removable: false },
				{ id: 'github', scope: 'application', supplier: { kind: 'extension', id: 'GitHub.copilot-chat' }, removable: false },
			],
			calls: ['uninstall fetch-catalog from its catalog'],
		});
	});

	test('enabling a plugin globally that a colliding plugin blocks selects it', async () => {
		const base = disposables.add(new EnablementModel('test.pluginEnablement', disposables.add(new InMemoryStorageService())));
		const [first, second] = [URI.file('/plugins/first'), URI.file('/plugins/second')];
		const group = [first.toString(), second.toString()];
		const enablementModel = new CollisionEnablementModel(base, constObservable(new Map(group.map(key => [key, group]))));
		const createPlugin = (uri: URI) => new class extends TestAgentPlugin {
			override readonly uri = uri;
			override readonly label = 'tools';
			override readonly enablement = derived(reader => enablementModel.readEnabled(uri.toString(), reader));
		}();
		const reference = createHarness({ plugins: [createPlugin(first), createPlugin(second)], pluginEnablement: enablementModel }).acquire(URI.parse('vscode-chat-session://local/session'));
		const plugins = reference.object.plugins.get()!;
		const describe = () => plugins.plugins.get().items.map(item => ({ global: item.enablement.global, effective: item.enablement.effective }));

		// Both are enabled globally, so the first plugin of the group blocks the second.
		const before = describe();
		await plugins.setEnabled(second.toString(), 'global', true);
		const after = describe();
		reference.dispose();

		assert.deepStrictEqual({ before, after }, {
			before: [{ global: true, effective: true }, { global: true, effective: false }],
			after: [{ global: true, effective: false }, { global: true, effective: true }],
		});
	});

	test('does not uninstall a plugin the organization requires', async () => {
		let removed = false;
		const plugin = new class extends TestAgentPlugin {
			override readonly uri = URI.file('/plugins/required');
			override readonly label = 'Required';
			override readonly enablement = constObservable(ContributionEnablementState.EnabledProfile);
			override readonly policyEnablement = constObservable(true);
			override async remove() {
				removed = true;
				return true;
			}
		}();
		const reference = createHarness({ plugins: [plugin] }).acquire(URI.parse('vscode-chat-session://local/session'));
		const plugins = reference.object.plugins.get()!;

		const removable = plugins.plugins.get().items.map(item => item.removable);
		await assert.rejects(plugins.uninstall(plugin.uri.toString()));
		reference.dispose();

		assert.deepStrictEqual({ removable, removed }, { removable: [false], removed: false });
	});

	test('reports what a plugin contains and follows changes to its contents', () => {
		const pluginUri = URI.file('/plugins/tools');
		const agentUri = URI.joinPath(pluginUri, 'agents/reviewer.agent.md');
		const skillUri = URI.joinPath(pluginUri, 'skills/deploy/SKILL.md');
		const hooksUri = URI.joinPath(pluginUri, 'hooks.json');
		const mcpUri = URI.joinPath(pluginUri, '.mcp.json');
		const automationUri = URI.joinPath(pluginUri, 'automations/triage.automation.md');
		const skills = observableValue<IAgentPluginSkill[]>('skills', []);
		const plugin = new class extends TestAgentPlugin {
			override readonly uri = pluginUri;
			override readonly label = 'Tools';
			override readonly enablement = constObservable(ContributionEnablementState.EnabledProfile);
			override readonly agents = constObservable([{ uri: agentUri, name: 'reviewer', description: 'Reviews changes' }]);
			override readonly skills = skills;
			override readonly hooks = constObservable([{ type: HookType.SessionStart, hooks: [{ command: 'one' }, { command: 'two' }], uri: hooksUri, originalId: 'sessionStart' }]);
			override readonly mcpServerDefinitions = constObservable([new class extends mock<IAgentPluginMcpServerDefinition>() {
				override readonly name = 'tracker';
				override readonly uri = mcpUri;
			}()]);
			override readonly automations: IAgentPlugin['automations'] = constObservable([{ uri: automationUri, blueprint: parseAutomationBlueprint('---\nversion: 2\nid: triage\nname: Nightly triage\ndescription: Triages new issues\nschedule:\n  kind: manual\n---\nTriage.') }]);
		}();
		const reference = createHarness({ plugins: [plugin] }).acquire(URI.parse('vscode-chat-session://local/session'));
		const plugins = reference.object.plugins.get()!;
		const readContents = () => plugins.plugins.get().items[0].contents;

		const initial = readContents();
		skills.set([{ uri: skillUri, name: 'deploy' }], undefined);
		const afterSkillAdded = readContents()?.skills;
		reference.dispose();

		assert.deepStrictEqual({ initial, afterSkillAdded }, {
			initial: {
				agents: [{ name: 'reviewer', description: 'Reviews changes', uri: agentUri }],
				skills: [],
				commands: [],
				instructions: [],
				hooks: [{ name: 'sessionStart', uri: hooksUri, commandCount: 2 }],
				mcpServers: [{ name: 'tracker', uri: mcpUri }],
				automations: [{ name: 'Nightly triage', description: 'Triages new issues', uri: automationUri }],
			},
			afterSkillAdded: [{ name: 'deploy', uri: skillUri }],
		});
	});

	test('updates one plugin to the current marketplace descriptor and rejects cancelled installs', async () => {
		const marketplaceReference = parseMarketplaceReference('owner/marketplace')!;
		const marketplacePlugin = (version: string) => new class extends mock<IMarketplacePlugin>() {
			override readonly name = 'tools';
			override readonly version = version;
			override readonly marketplaceReference = marketplaceReference;
		}();
		const plugin = new class extends TestAgentPlugin {
			override readonly uri = URI.file('/plugins/tools');
			override readonly label = 'Tools';
			override readonly enablement = constObservable(ContributionEnablementState.EnabledProfile);
			override readonly fromMarketplace = marketplacePlugin('1');
		}();
		const calls: string[] = [];
		const reference = createHarness({
			plugins: [plugin],
			marketplaceService: new class extends mock<IPluginMarketplaceService>() {
				override async fetchMarketplacePlugins(_token: CancellationToken, _ids?: ReadonlySet<string>, options?: IFetchMarketplacePluginsOptions) {
					calls.push(`fetch refresh=${options?.refresh}`);
					return [marketplacePlugin('2')];
				}
			}(),
			installService: new class extends mock<IPluginInstallService>() {
				override async updatePlugin(updated: IMarketplacePlugin) {
					calls.push(`update ${updated.version}`);
					return true;
				}
				override async installPluginFromSource(): Promise<IInstallPluginFromSourceResult> {
					calls.push('install');
					return { success: true };
				}
			}(),
		}).acquire(URI.parse('vscode-chat-session://local/session'));
		const plugins = reference.object.plugins.get()!;

		await plugins.update!(plugin.uri.toString());
		await assert.rejects(plugins.install({ kind: 'source', source: 'owner/plugin' }, CancellationToken.Cancelled), isCancellationError);
		reference.dispose();

		assert.deepStrictEqual(calls, ['fetch refresh=true', 'update 2']);
	});

	test('serializes marketplace edits and lists the marketplaces a workspace provides', async () => {
		const configurationService = new class extends TestConfigurationService {
			// Like the real service, a write is visible only after it completes.
			override async updateValue(key: string, value: unknown): Promise<void> {
				await timeout(0);
				await this.setUserConfiguration(key, value);
			}
		}();
		const workspaceMarketplace = parseMarketplaceReference('workspace/marketplace')!;
		const reference = createHarness({
			configurationService,
			marketplaceService: new class extends mock<IPluginMarketplaceService>() {
				override readonly onDidChangeMarketplaces = Event.None;
				override readonly recommendedPlugins = constObservable(new Set<string>());
				override isStrictMarketplacePolicyActive() {
					return false;
				}
				override getMarketplaceReferences() {
					return [workspaceMarketplace];
				}
			}(),
		}).acquire(URI.parse('vscode-chat-session://local/session'));
		const marketplaces = reference.object.marketplaces.get()!;

		await Promise.all([marketplaces.add('owner/one'), marketplaces.add('owner/two')]);
		const listed = marketplaces.marketplaces.get().items.map(marketplace => `${marketplace.source}${marketplace.workspaceProvided ? ' (workspace)' : ''}`);
		await assert.rejects(marketplaces.remove(workspaceMarketplace.canonicalId));
		reference.dispose();

		assert.deepStrictEqual({ configured: configurationService.getValue(ChatConfiguration.PluginMarketplaces), listed }, {
			configured: ['owner/one', 'owner/two'],
			listed: ['owner/one', 'owner/two', 'workspace/marketplace (workspace)'],
		});
	});

	test('marks the marketplace plugins the workspace recommends by the label they were fetched with or their marketplace\'s manifest name, and reports a new inventory when the recommendations change', async () => {
		const marketplaceReference = parseMarketplaceReference('owner/marketplace')!;
		// The workspace's `extraKnownMarketplaces` also lists the configured marketplace, as `team`, and the
		// marketplace's manifest names it `team-plugins`.
		const createMarketplacePlugin = (name: string): IMarketplacePlugin => ({
			name,
			description: '',
			version: '1.0.0',
			source: name,
			sourceDescriptor: { kind: PluginSourceKind.RelativePath, path: name },
			marketplace: 'team',
			marketplaceName: 'team-plugins',
			marketplaceReference,
			marketplaceType: MarketplaceType.Copilot,
		});
		const recommendedPlugins = observableValue<ReadonlySet<string>>('recommendedPlugins', new Set(['tools@team', 'docs@other']));
		const reference = createHarness({
			configurationService: new TestConfigurationService({ [ChatConfiguration.PluginMarketplaces]: ['owner/marketplace'] }),
			marketplaceService: new class extends mock<IPluginMarketplaceService>() {
				override readonly onDidChangeMarketplaces = Event.None;
				override readonly recommendedPlugins = recommendedPlugins;
				override isStrictMarketplacePolicyActive() { return false; }
				override getMarketplaceReferences() { return [marketplaceReference]; }
				override async queryMarketplacePlugins() { return { items: [createMarketplacePlugin('tools'), createMarketplacePlugin('docs')], errors: [] }; }
			}(),
		}).acquire(URI.parse('vscode-chat-session://local/session'));
		const marketplaces = reference.object.marketplaces.get()!;
		const queryRecommended = async () => (await marketplaces.query(marketplaceReference.canonicalId, {}, CancellationToken.None)).items.map(item => `${item.displayName}: ${item.recommendation?.source ?? 'none'}`);
		let reportedInventories = 0;
		const observer = autorun(reader => {
			marketplaces.marketplaces.read(reader);
			reportedInventories++;
		});

		const before = await queryRecommended();
		// The Copilot CLI and Claude Code name a marketplace by its manifest name.
		recommendedPlugins.set(new Set(['docs@team-plugins']), undefined);
		const after = await queryRecommended();
		observer.dispose();
		reference.dispose();

		assert.deepStrictEqual({ before, reportedInventories, after }, {
			before: ['tools: workspace', 'docs: none'],
			reportedInventories: 2,
			after: ['tools: none', 'docs: workspace'],
		});
	});

	test('reports where an installed plugin comes from: its marketplace, its name there, and its repository', () => {
		const marketplaceReference = parseMarketplaceReference('owner/marketplace')!;
		const fromMarketplace = new class extends mock<IMarketplacePlugin>() {
			override readonly name = 'tools';
			override readonly marketplaceReference = marketplaceReference;
			override readonly sourceDescriptor = { kind: PluginSourceKind.GitHub, repo: 'octo/tools' } as const;
		}();
		const createPlugin = (path: string, marketplacePlugin?: IMarketplacePlugin) => new class extends TestAgentPlugin {
			override readonly uri = URI.file(path);
			override readonly label = path;
			override readonly enablement = constObservable(ContributionEnablementState.EnabledProfile);
			override readonly fromMarketplace = marketplacePlugin;
		}();
		const catalogInstalled = URI.file('/plugins/catalog');
		const reference = createHarness({
			plugins: [createPlugin('/plugins/tools', fromMarketplace), createPlugin(catalogInstalled.path), createPlugin('/plugins/local')],
			installations: [{
				resource: new class extends mock<ICustomizationMarketplaceResource>() { override readonly repository = URI.parse('https://github.com/octo/catalog'); }(),
				state: { kind: 'installed', target: { kind: 'plugin', uri: catalogInstalled } },
			}],
		}).acquire(URI.parse('vscode-chat-session://local/session'));

		const provenance = reference.object.plugins.get()!.plugins.get().items.map(({ marketplaceId, marketplacePlugin, repositoryUri }) => ({ marketplaceId, marketplacePlugin, repository: repositoryUri?.toString() }));
		reference.dispose();

		assert.deepStrictEqual(provenance, [
			{ marketplaceId: marketplaceReference.canonicalId, marketplacePlugin: 'tools', repository: 'https://github.com/octo/tools' },
			{ marketplaceId: undefined, marketplacePlugin: undefined, repository: 'https://github.com/octo/catalog' },
			{ marketplaceId: undefined, marketplacePlugin: undefined, repository: undefined },
		]);
	});

	test('installs from a source or a marketplace, resolves with the installed plugin\'s ID, and validates sources', async () => {
		const marketplaceReference = parseMarketplaceReference('owner/marketplace')!;
		const createMarketplacePlugin = (name: string) => new class extends mock<IMarketplacePlugin>() {
			override readonly name = name;
			override readonly marketplaceReference = marketplaceReference;
		}();
		const installedPlugins = observableValue<readonly IMarketplaceInstalledPlugin[]>('installedPlugins', []);
		const calls: string[] = [];
		const reference = createHarness({
			marketplaceService: new class extends mock<IPluginMarketplaceService>() {
				override readonly installedPlugins = installedPlugins;
				override async fetchMarketplacePlugins() { return [createMarketplacePlugin('tools'), createMarketplacePlugin('broken')]; }
			}(),
			installService: new class extends mock<IPluginInstallService>() {
				override async installPluginFromSource(source: string): Promise<IInstallPluginFromSourceResult> {
					calls.push(`installPluginFromSource ${source}`);
					return { success: true, installedUri: URI.file('/plugins/from-source') };
				}
				override async installPlugin(plugin: IMarketplacePlugin) {
					calls.push(`installPlugin ${plugin.name}`);
					// Like the real service, it resolves without recording a plugin that failed to install.
					if (plugin.name !== 'broken') {
						installedPlugins.set([...installedPlugins.get(), { pluginUri: this.getPluginInstallUri(plugin), plugin }], undefined);
					}
				}
				override getPluginInstallUri(plugin: IMarketplacePlugin) {
					return URI.file(`/plugins/${plugin.name}`);
				}
				override validatePluginSource(source: string) {
					return source === 'invalid' ? 'Invalid source' : undefined;
				}
			}(),
		}).acquire(URI.parse('vscode-chat-session://local/session'));
		const plugins = reference.object.plugins.get()!;

		const ids = [
			await plugins.install({ kind: 'source', source: 'owner/plugin' }, CancellationToken.None),
			await plugins.install({ kind: 'marketplace', marketplaceId: marketplaceReference.canonicalId, plugin: 'tools' }, CancellationToken.None),
		];
		await assert.rejects(plugins.install({ kind: 'marketplace', marketplaceId: marketplaceReference.canonicalId, plugin: 'broken' }, CancellationToken.None), /could not be installed/);
		const validation = [plugins.validateSource?.('invalid'), plugins.validateSource?.('owner/plugin')];
		reference.dispose();

		assert.deepStrictEqual({ ids, validation, calls }, {
			ids: [URI.file('/plugins/from-source').toString(), URI.file('/plugins/tools').toString()],
			validation: ['Invalid source', undefined],
			calls: ['installPluginFromSource owner/plugin', 'installPlugin tools', 'installPlugin broken'],
		});
	});

	test('reports where marketplaces are downloaded and reads what a marketplace plugin contains before it is installed', async () => {
		const marketplaceReference = parseMarketplaceReference('owner/marketplace')!;
		const pluginUri = URI.from({ scheme: Schemas.inMemory, path: '/plugins/example' });
		const fileService = createInMemoryFileService(disposables, Schemas.inMemory);
		const writeFile = (path: string, content: string) => fileService.writeFile(URI.joinPath(pluginUri, path), VSBuffer.fromString(content));
		await writeFile('.plugin/plugin.json', JSON.stringify({ name: 'example' }));
		await writeFile('skills/deploy/SKILL.md', '---\nname: deploy\ndescription: Deploy safely\n---');
		await writeFile('agents/reviewer.agent.md', '---\nname: reviewer\ndescription: Reviews changes\n---');
		await writeFile('commands/release.md', '# Release');
		await writeFile('.mcp.json', JSON.stringify({ mcpServers: { example: { command: 'node' } } }));
		const marketplacePlugin = new class extends mock<IMarketplacePlugin>() {
			override readonly name = 'example';
			override readonly marketplaceReference = marketplaceReference;
		}();
		const ensured: string[] = [];
		const reference = createHarness({
			configurationService: new TestConfigurationService({ [ChatConfiguration.PluginMarketplaces]: ['owner/marketplace'] }),
			fileService,
			marketplaceService: new class extends mock<IPluginMarketplaceService>() {
				override readonly onDidChangeMarketplaces = Event.None;
				override readonly recommendedPlugins = constObservable(new Set<string>());
				override isStrictMarketplacePolicyActive() { return false; }
				override getMarketplaceReferences() { return [marketplaceReference]; }
				override async fetchMarketplacePlugins() { return [marketplacePlugin]; }
			}(),
			repositoryService: new class extends mock<IAgentPluginRepositoryService>() {
				override getRepositoryUri() { return URI.file('/cache/owner/marketplace'); }
				override async ensurePluginSource(plugin: IMarketplacePlugin) {
					ensured.push(plugin.name);
					return pluginUri;
				}
				override getPluginInstallUri() { return pluginUri; }
			}(),
		}).acquire(URI.parse('vscode-chat-session://local/session'));
		const marketplaces = reference.object.marketplaces.get()!;

		const contentUris = marketplaces.marketplaces.get().items.map(marketplace => marketplace.contentUri?.toString());
		const contents = await marketplaces.resolvePluginContents!(marketplaceReference.canonicalId, 'example', CancellationToken.None);
		const missing = await marketplaces.resolvePluginContents!(marketplaceReference.canonicalId, 'missing', CancellationToken.None);
		reference.dispose();

		assert.deepStrictEqual({
			contentUris,
			contents: contents && Object.entries(contents).map(([kind, items]) => [kind, items.map((item: { readonly name: string }) => item.name)]),
			missing,
			ensured,
		}, {
			contentUris: [URI.file('/cache/owner/marketplace').toString()],
			contents: [['agents', ['reviewer']], ['skills', ['deploy']], ['commands', ['release']], ['instructions', []], ['hooks', []], ['mcpServers', ['example']], ['automations', []]],
			missing: undefined,
			ensured: ['example'],
		});
	});
});
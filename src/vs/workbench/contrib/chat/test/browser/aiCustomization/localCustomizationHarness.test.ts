/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../../base/common/errors.js';
import { Event } from '../../../../../../base/common/event.js';
import { constObservable, derived } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { InMemoryStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IWorkbenchMcpManagementService } from '../../../../../services/mcp/common/mcpWorkbenchManagementService.js';
import { IMcpWorkspaceInstallTargetService } from '../../../../../services/mcp/common/mcpWorkspaceInstallTargetService.js';
import { IMcpService, IMcpWorkbenchService } from '../../../../mcp/common/mcpTypes.js';
import { LocalCustomizationHarness } from '../../../browser/aiCustomization/localCustomizationHarness.js';
import { ChatConfiguration } from '../../../common/constants.js';
import { CollisionEnablementModel, ContributionEnablementState, EnablementModel, IEnablementModel } from '../../../common/enablement.js';
import { IAgentPlugin, IAgentPluginService } from '../../../common/plugins/agentPluginService.js';
import { parseMarketplaceReference } from '../../../common/plugins/marketplaceReference.js';
import { IInstallPluginFromSourceResult, IPluginInstallService } from '../../../common/plugins/pluginInstallService.js';
import { IFetchMarketplacePluginsOptions, IMarketplacePlugin, IPluginMarketplaceService } from '../../../common/plugins/pluginMarketplaceService.js';

suite('LocalCustomizationHarness', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	interface IHarnessOptions {
		readonly mcpEnablement?: IEnablementModel;
		readonly pluginEnablement?: IEnablementModel;
		readonly plugins?: readonly IAgentPlugin[];
		readonly installService?: IPluginInstallService;
		readonly marketplaceService?: IPluginMarketplaceService;
		readonly configurationService?: TestConfigurationService;
	}

	function createHarness(options: IHarnessOptions): LocalCustomizationHarness {
		const instantiationService = disposables.add(new TestInstantiationService());
		const configurationService = options.configurationService ?? new TestConfigurationService();
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IMcpService, new class extends mock<IMcpService>() {
			override readonly servers = constObservable([]);
			override readonly enablementModel = options.mcpEnablement!;
		}());
		instantiationService.stub(IMcpWorkbenchService, new class extends mock<IMcpWorkbenchService>() {
			override readonly local = [];
			override readonly onChange = Event.None;
			override readonly onReset = Event.None;
			override readonly whenInitialLocalMcpServersLoaded = Promise.resolve();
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

	test('enabling a plugin globally that a colliding plugin blocks selects it', async () => {
		const base = disposables.add(new EnablementModel('test.pluginEnablement', disposables.add(new InMemoryStorageService())));
		const [first, second] = [URI.file('/plugins/first'), URI.file('/plugins/second')];
		const group = [first.toString(), second.toString()];
		const enablementModel = new CollisionEnablementModel(base, constObservable(new Map(group.map(key => [key, group]))));
		const createPlugin = (uri: URI) => new class extends mock<IAgentPlugin>() {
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
		const plugin = new class extends mock<IAgentPlugin>() {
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

	test('updates one plugin to the current marketplace descriptor and rejects cancelled installs', async () => {
		const marketplaceReference = parseMarketplaceReference('owner/marketplace')!;
		const marketplacePlugin = (version: string) => new class extends mock<IMarketplacePlugin>() {
			override readonly name = 'tools';
			override readonly version = version;
			override readonly marketplaceReference = marketplaceReference;
		}();
		const plugin = new class extends mock<IAgentPlugin>() {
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
});
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../../base/common/event.js';
import { constObservable } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { InMemoryStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IWorkbenchMcpManagementService } from '../../../../../services/mcp/common/mcpWorkbenchManagementService.js';
import { IMcpWorkspaceInstallTargetService } from '../../../../../services/mcp/common/mcpWorkspaceInstallTargetService.js';
import { IMcpService, IMcpWorkbenchService } from '../../../../mcp/common/mcpTypes.js';
import { LocalCustomizationHarness } from '../../../browser/aiCustomization/localCustomizationHarness.js';
import { CollisionEnablementModel, ContributionEnablementState, EnablementModel, IEnablementModel } from '../../../common/enablement.js';
import { IAgentPlugin, IAgentPluginService } from '../../../common/plugins/agentPluginService.js';
import { IPluginInstallService } from '../../../common/plugins/pluginInstallService.js';
import { IPluginMarketplaceService } from '../../../common/plugins/pluginMarketplaceService.js';

suite('LocalCustomizationHarness', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createHarness(options: { readonly mcpEnablement?: IEnablementModel; readonly plugins?: readonly IAgentPlugin[] }): LocalCustomizationHarness {
		const instantiationService = disposables.add(new TestInstantiationService());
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
			override readonly enablementModel = disposables.add(new EnablementModel('test.pluginEnablement', disposables.add(new InMemoryStorageService())));
		}());
		instantiationService.stub(IPluginInstallService, new class extends mock<IPluginInstallService>() { }());
		instantiationService.stub(IPluginMarketplaceService, new class extends mock<IPluginMarketplaceService>() { }());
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
});
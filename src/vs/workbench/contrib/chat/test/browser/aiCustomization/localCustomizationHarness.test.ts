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
import { CollisionEnablementModel, ContributionEnablementState, EnablementModel } from '../../../common/enablement.js';

suite('LocalCustomizationHarness', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('changes one MCP enablement level at a time without touching colliding servers', async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		const base = disposables.add(new EnablementModel('test.mcpEnablement', storageService));
		const collisionGroup = ['other', 'server'];
		const enablementModel = new CollisionEnablementModel(base, constObservable(new Map([['server', collisionGroup], ['other', collisionGroup]])));
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IMcpService, new class extends mock<IMcpService>() {
			override readonly servers = constObservable([]);
			override readonly enablementModel = enablementModel;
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
		instantiationService.stub(IWorkspaceContextService, new class extends mock<IWorkspaceContextService>() {
			override readonly onDidChangeWorkbenchState = Event.None;
			override readonly onDidChangeWorkspaceFolders = Event.None;
			override getWorkbenchState() {
				return WorkbenchState.FOLDER;
			}
		}());
		instantiationService.stub(IWorkbenchEnvironmentService, new class extends mock<IWorkbenchEnvironmentService>() { }());
		const harness = disposables.add(instantiationService.createInstance(LocalCustomizationHarness));
		const reference = harness.acquire(URI.parse('vscode-chat-session://local/session'));
		const mcpServers = reference.object.mcpServers!;

		enablementModel.setEnabled('server', ContributionEnablementState.DisabledWorkspace);
		await mcpServers.setEnabled('server', 'workspace', null);
		const afterInherit = [base.readEnabled('server'), base.readEnabled('other')];
		enablementModel.setEnabled('server', ContributionEnablementState.DisabledWorkspace);
		await mcpServers.setEnabled('server', 'global', false);
		const afterGlobal = [base.readEnabled('server'), base.readProfileEnabled('server')];
		await assert.rejects(mcpServers.setEnabled('server', 'session', false));
		reference.dispose();

		assert.deepStrictEqual({ afterInherit, afterGlobal, scopes: mcpServers.enablementScopes }, {
			afterInherit: [ContributionEnablementState.EnabledProfile, ContributionEnablementState.EnabledProfile],
			afterGlobal: [ContributionEnablementState.DisabledWorkspace, false],
			scopes: ['global', 'workspace'],
		});
	});
});

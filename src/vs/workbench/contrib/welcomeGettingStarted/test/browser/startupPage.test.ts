/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { Configuration, ConfigurationModel, ConfigurationModelParser, ConfigurationParseOptions } from '../../../../../platform/configuration/common/configurationModels.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService, UNKNOWN_EMPTY_WINDOW_WORKSPACE } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { testWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IExtensionService, NullExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { ILifecycleService, LifecyclePhase } from '../../../../services/lifecycle/common/lifecycle.js';
import { IUserDataProfileService } from '../../../../services/userDataProfile/common/userDataProfile.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { TestLifecycleService, TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IOnboardingService } from '../../../welcomeOnboarding/common/onboardingService.js';
import { IReadmeStartupEditorContext, isReadmeStartupEditor, restoreWalkthroughsConfigurationKey, StartupPageRunnerContribution } from '../../browser/startupPage.js';

suite('StartupPageRunnerContribution in Agents mode', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function opened(isAgentsMode: boolean): Promise<number> {
		let opens = 0;
		const storageService = store.add(new TestStorageService());
		// A walkthrough to restore in this window, which opens whatever the startup editor setting is
		storageService.store(restoreWalkthroughsConfigurationKey, JSON.stringify({ folder: UNKNOWN_EMPTY_WINDOW_WORKSPACE.id, category: 'c', step: 's' }), StorageScope.PROFILE, StorageTarget.MACHINE);
		const lifecycleService = store.add(new TestLifecycleService());
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(IEditorService, { onDidCloseEditor: Event.None, openEditor: async () => { opens++; return undefined; } });
		instantiationService.stub(IFileService, {});
		instantiationService.stub(IWorkspaceContextService, { getWorkspace: () => testWorkspace() });
		instantiationService.stub(ILifecycleService, lifecycleService);
		instantiationService.stub(IWorkbenchLayoutService, { hasFocus: () => false });
		instantiationService.stub(IProductService, {});
		instantiationService.stub(ICommandService, {});
		instantiationService.stub(IWorkbenchEnvironmentService, { skipWelcome: true });
		instantiationService.stub(IExtensionService, new NullExtensionService());
		instantiationService.stub(IStorageService, storageService);
		instantiationService.stub(INotificationService, {});
		instantiationService.stub(IContextKeyService, new MockContextKeyService());
		instantiationService.stub(IOnboardingService, {});
		instantiationService.stub(IChatEntitlementService, {});
		instantiationService.stub(IAgentsModeService, { isSupported: true, isActive: isAgentsMode });
		instantiationService.stub(IWorkspaceTrustManagementService, { workspaceTrustInitialized: Promise.resolve(), isWorkspaceTrusted: () => true });
		instantiationService.stub(IUserDataProfileService, {});

		store.add(instantiationService.createInstance(StartupPageRunnerContribution));
		lifecycleService.phase = LifecyclePhase.Restored;
		await timeout(0);
		return opens;
	}

	test('opens no startup editor in the mode, where it would outside it', async () => {
		assert.deepStrictEqual({ inMode: await opened(true), outsideMode: await opened(false) }, { inMode: 0, outsideMode: 1 });
	});
});

suite('StartupPageRunnerContribution onboarding', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const desktopTest = isWeb ? test.skip : test;
	teardown(() => sinon.restore());

	function start() {
		const registration = new DeferredPromise<boolean>();
		const sentiment = { hidden: false };
		const show = sinon.spy();
		const instantiationService = workbenchInstantiationService(undefined, store);
		const configuration = new TestConfigurationService({ 'workbench.welcomePage.experimentalOnboarding': true });
		store.add(configuration.onDidChangeConfigurationEmitter);
		instantiationService.stub(IConfigurationService, configuration);
		instantiationService.stub(IStorageService, 'isNew', true);
		instantiationService.stub(IExtensionService, { whenInstalledExtensionsRegistered: () => registration.p });
		instantiationService.stub(IChatEntitlementService, { sentiment });
		instantiationService.stub(IOnboardingService, { show, onDidDismiss: Event.None });
		const runner = store.add(instantiationService.createInstance(StartupPageRunnerContribution));
		return { registration, sentiment, show, runner };
	}

	desktopTest('shows onboarding only after extensions register', async () => {
		const { registration, show } = start();
		assert.strictEqual(show.callCount, 0);
		await registration.complete(true);
		assert.strictEqual(show.callCount, 1);
	});

	desktopTest('honors AI being hidden during extension registration', async () => {
		const { registration, sentiment, show } = start();
		sentiment.hidden = true;
		await registration.complete(true);
		assert.strictEqual(show.callCount, 0);
	});

	for (const type of ['keydown', 'pointerdown']) {
		desktopTest(`skips onboarding after ${type} during extension registration`, async () => {
			const { registration, show } = start();
			mainWindow.document.body.dispatchEvent(type === 'keydown' ? new KeyboardEvent(type, { key: 'a' }) : new PointerEvent(type));
			await registration.complete(true);
			assert.strictEqual(show.callCount, 0);
		});
	}

	desktopTest('does not show onboarding after disposal', async () => {
		const { registration, show, runner } = start();
		runner.dispose();
		await registration.complete(true);
		assert.strictEqual(show.callCount, 0);
	});
});

suite('isReadmeStartupEditor', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const key = 'workbench.startupEditor';
	const logService = new NullLogService();

	interface ISettings {
		readonly default?: string;
		readonly policy?: string;
		readonly application?: string;
		readonly userLocal?: string;
		readonly userRemote?: string;
		readonly workspace?: string;
		/** Excluded like a profile's own value of a setting that applies to all profiles */
		readonly isUserLocalExcluded?: boolean;
		/** Excluded like a restricted setting in an untrusted workspace */
		readonly isWorkspaceExcluded?: boolean;
	}

	function parse(value: string | undefined, options?: ConfigurationParseOptions): ConfigurationModel {
		const parser = new ConfigurationModelParser('test', logService);
		parser.parse(JSON.stringify(value === undefined ? {} : { [key]: value }), options);
		return parser.configurationModel;
	}

	function isReadme(settings: ISettings, context: IReadmeStartupEditorContext): boolean {
		const configuration = new Configuration(
			parse(settings.default ?? 'welcomePage'),
			parse(settings.policy),
			parse(settings.application),
			parse(settings.userLocal, settings.isUserLocalExcluded ? { exclude: [key] } : undefined),
			parse(settings.userRemote),
			parse(settings.workspace, settings.isWorkspaceExcluded ? { exclude: [key] } : undefined),
			new ResourceMap(),
			ConfigurationModel.createEmptyModel(logService),
			new ResourceMap(),
			logService
		);
		return isReadmeStartupEditor(configuration.inspect<string>(key, {}, testWorkspace()), context);
	}

	test('honors readme only when it does not come from workspace settings', () => {
		const trusted = { isWorkspaceTrusted: true, isSharedFromDefaultProfile: false };
		const untrusted = { isWorkspaceTrusted: false, isSharedFromDefaultProfile: false };
		const shared = { isWorkspaceTrusted: true, isSharedFromDefaultProfile: true };
		assert.deepStrictEqual({
			defaultReadme: isReadme({ default: 'readme' }, trusted),
			userReadme: isReadme({ userLocal: 'readme' }, trusted),
			policyReadme: isReadme({ policy: 'readme', workspace: 'welcomePage' }, trusted),
			workspaceReadme: isReadme({ userLocal: 'welcomePage', workspace: 'readme' }, trusted),
			workspaceRepeatsUserReadme: isReadme({ userLocal: 'readme', workspace: 'readme' }, trusted),
			remoteUserOverridesLocalReadme: isReadme({ userLocal: 'readme', userRemote: 'none', workspace: 'readme' }, trusted),
			untrustedIgnoredWorkspaceNone: isReadme({ userLocal: 'readme', workspace: 'none', isWorkspaceExcluded: true }, untrusted),
			untrustedIgnoredWorkspaceReadme: isReadme({ userLocal: 'welcomePage', workspace: 'readme', isWorkspaceExcluded: true }, untrusted),
			sharedReadme: isReadme({ application: 'readme', userLocal: 'none', isUserLocalExcluded: true }, shared),
			workspaceRepeatsSharedReadme: isReadme({ application: 'readme', userLocal: 'none', isUserLocalExcluded: true, workspace: 'readme' }, shared),
			workspaceRepeatsIgnoredProfileReadme: isReadme({ application: 'none', userLocal: 'readme', isUserLocalExcluded: true, workspace: 'readme' }, shared),
		}, {
			defaultReadme: true,
			userReadme: true,
			policyReadme: true,
			workspaceReadme: false,
			workspaceRepeatsUserReadme: true,
			remoteUserOverridesLocalReadme: false,
			untrustedIgnoredWorkspaceNone: true,
			untrustedIgnoredWorkspaceReadme: false,
			sharedReadme: true,
			workspaceRepeatsSharedReadme: true,
			workspaceRepeatsIgnoredProfileReadme: false,
		});
	});
});

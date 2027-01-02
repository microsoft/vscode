/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as sinon from 'sinon';
import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { runWithFakedTimers } from '../../../../../base/test/common/virtualScheduling/index.js';
import { ExtensionState, AutoCheckUpdatesConfigurationKey, AutoUpdateConfigurationKey, AutoUpdateDelayConfigurationKey, ExtensionRuntimeActionType, AutoUpdateConfigurationValue, IExtensionsWorkbenchService } from '../../common/extensions.js';
import { Extension, ExtensionsWorkbenchService } from '../../browser/extensionsWorkbenchService.js';
import '../../browser/extensions.contribution.js';
import {
	IExtensionManagementService, IExtensionGalleryService, ILocalExtension, IGalleryExtension,
	DidUninstallExtensionEvent, InstallExtensionEvent, IGalleryExtensionAssets, InstallOperation, IExtensionTipsService, InstallExtensionResult, getTargetPlatform, IExtensionsControlManifest, UninstallExtensionEvent, Metadata, ExtensionBlockingOrigin, ExtensionBlockingScope, IExtensionInfo, IExtensionQueryOptions, ExtensionManagementError, ExtensionManagementErrorCode, IDeprecationInfo, MarketplaceDeprecationConfigKey
} from '../../../../../platform/extensionManagement/common/extensionManagement.js';
import { IWorkbenchExtensionEnablementService, EnablementState, IExtensionManagementServerService, IExtensionManagementServer, IProfileAwareExtensionManagementService, IWorkbenchExtensionManagementService } from '../../../../services/extensionManagement/common/extensionManagement.js';
import { IExtensionRecommendationsService } from '../../../../services/extensionRecommendations/common/extensionRecommendations.js';
import { getGalleryExtensionId } from '../../../../../platform/extensionManagement/common/extensionManagementUtil.js';
import { anExtensionManagementServerService, TestExtensionEnablementService } from '../../../../services/extensionManagement/test/browser/extensionEnablementService.test.js';
import { ExtensionGalleryService } from '../../../../../platform/extensionManagement/common/extensionGalleryService.js';
import { IURLService } from '../../../../../platform/url/common/url.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { Event, Emitter } from '../../../../../base/common/event.js';
import { IPager } from '../../../../../base/common/paging.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { TestExtensionTipsService, TestSharedProcessService } from '../../../../test/electron-browser/workbenchTestServices.js';
import { ConfigurationTarget, IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IProgressService } from '../../../../../platform/progress/common/progress.js';
import { ProgressService } from '../../../../services/progress/browser/progressService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { NativeURLService } from '../../../../../platform/url/common/urlService.js';
import { URI } from '../../../../../base/common/uri.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ExtensionType, ExtensionIdentifier, TargetPlatform, IExtensionDescription } from '../../../../../platform/extensions/common/extensions.js';
import { ExtensionKind } from '../../../../../platform/environment/common/environment.js';
import { IRemoteAgentService } from '../../../../services/remote/common/remoteAgentService.js';
import { RemoteAgentService } from '../../../../services/remote/electron-browser/remoteAgentService.js';
import { ISharedProcessService } from '../../../../../platform/ipc/electron-browser/services.js';
import { TestContextService, TestProductService } from '../../../../test/common/workbenchTestServices.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { ILifecycleService } from '../../../../services/lifecycle/common/lifecycle.js';
import { TestLifecycleService } from '../../../../test/browser/workbenchTestServices.js';
import { Schemas } from '../../../../../base/common/network.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { platform } from '../../../../../base/common/platform.js';
import { arch } from '../../../../../base/common/process.js';
import { IExtensionService, toExtensionDescription } from '../../../../services/extensions/common/extensions.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Mutable } from '../../../../../base/common/types.js';
import { IUpdateService, State } from '../../../../../platform/update/common/update.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { UserDataProfileService } from '../../../../services/userDataProfile/common/userDataProfileService.js';
import { IUserDataProfileService } from '../../../../services/userDataProfile/common/userDataProfile.js';
import { toUserDataProfile } from '../../../../../platform/userDataProfile/common/userDataProfile.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IMeteredConnectionService } from '../../../../../platform/meteredConnection/common/meteredConnection.js';
import { ExtensionGalleryManifestStatus, ExtensionGalleryServiceUrlConfigKey, IExtensionGalleryManifestService } from '../../../../../platform/extensionManagement/common/extensionGalleryManifest.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ExtensionsInput } from '../../common/extensionsInput.js';

suite('ExtensionsWorkbenchServiceTest', () => {

	let instantiationService: TestInstantiationService;
	let testObject: ExtensionsWorkbenchService;
	const disposableStore = ensureNoDisposablesAreLeakedInTestSuite();

	let installEvent: Emitter<InstallExtensionEvent>,
		didInstallEvent: Emitter<readonly InstallExtensionResult[]>,
		uninstallEvent: Emitter<UninstallExtensionEvent>,
		didUninstallEvent: Emitter<DidUninstallExtensionEvent>;

	setup(async () => {
		disposableStore.add(toDisposable(() => sinon.restore()));
		installEvent = disposableStore.add(new Emitter<InstallExtensionEvent>());
		didInstallEvent = disposableStore.add(new Emitter<readonly InstallExtensionResult[]>());
		uninstallEvent = disposableStore.add(new Emitter<UninstallExtensionEvent>());
		didUninstallEvent = disposableStore.add(new Emitter<DidUninstallExtensionEvent>());

		instantiationService = disposableStore.add(new TestInstantiationService());
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		instantiationService.stub(ILogService, NullLogService);
		instantiationService.stub(IFileService, disposableStore.add(new FileService(new NullLogService())));
		instantiationService.stub(IProgressService, ProgressService);
		instantiationService.stub(IProductService, TestProductService);
		instantiationService.stub(IEditorService, { editors: [] });

		instantiationService.stub(IExtensionGalleryService, ExtensionGalleryService);
		instantiationService.stub(IExtensionGalleryManifestService, {
			onDidChangeExtensionGalleryManifest: Event.None,
			onDidChangeExtensionGalleryManifestStatus: Event.None,
			extensionGalleryManifestStatus: ExtensionGalleryManifestStatus.Unavailable,
			async getExtensionGalleryManifest() { return null; }
		});
		instantiationService.stub(IURLService, NativeURLService);
		instantiationService.stub(ISharedProcessService, TestSharedProcessService);
		instantiationService.stub(IContextKeyService, new MockContextKeyService());

		instantiationService.stub(IWorkspaceContextService, new TestContextService());
		stubConfiguration();

		instantiationService.stub(IRemoteAgentService, RemoteAgentService);
		instantiationService.stub(IUserDataProfileService, disposableStore.add(new UserDataProfileService(toUserDataProfile('test', 'test', URI.file('foo'), URI.file('cache')))));

		instantiationService.stub(IWorkbenchExtensionManagementService, {
			onDidInstallExtensions: didInstallEvent.event,
			// eslint-disable-next-line local/code-no-any-casts
			onInstallExtension: installEvent.event as any,
			// eslint-disable-next-line local/code-no-any-casts
			onUninstallExtension: uninstallEvent.event as any,
			// eslint-disable-next-line local/code-no-any-casts
			onDidUninstallExtension: didUninstallEvent.event as any,
			onDidUpdateExtensionMetadata: Event.None,
			onDidChangeProfile: Event.None,
			onProfileAwareDidInstallExtensions: Event.None,
			async getInstalled() { return []; },
			async getInstalledWorkspaceExtensions() { return []; },
			async getExtensionsControlManifest() { return { malicious: [], deprecated: {}, search: [], publisherMapping: {} }; },
			async updateMetadata(local: Mutable<ILocalExtension>, metadata: Partial<Metadata>) {
				local.identifier.uuid = metadata.id;
				local.publisherDisplayName = metadata.publisherDisplayName!;
				local.publisherId = metadata.publisherId!;
				return local;
			},
			async canInstall() { return true; },
			getTargetPlatform: async () => getTargetPlatform(platform, arch),
			async resetPinnedStateForAllUserExtensions(pinned: boolean) { }
		});

		instantiationService.stub(IExtensionManagementServerService, anExtensionManagementServerService({
			id: 'local',
			label: 'local',
			extensionManagementService: instantiationService.get(IExtensionManagementService) as IProfileAwareExtensionManagementService,
		}, null, null));

		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));

		instantiationService.stub(ILifecycleService, disposableStore.add(new TestLifecycleService()));
		instantiationService.stub(IExtensionTipsService, disposableStore.add(instantiationService.createInstance(TestExtensionTipsService)));
		instantiationService.stub(IExtensionRecommendationsService, {});

		instantiationService.stub(INotificationService, { prompt: () => null! });

		instantiationService.stub(IExtensionService, {
			onDidChangeExtensions: Event.None,
			extensions: [],
			canAddExtension(extension: any) { return false; },
			canRemoveExtension(extension: any) { return false; },
			async whenInstalledExtensionsRegistered() { return true; }
		});

		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', []);
		instantiationService.stub(IExtensionGalleryService, 'isEnabled', true);
		instantiationService.stubPromise(IExtensionGalleryService, 'query', aPage());
		instantiationService.stubPromise(IExtensionGalleryService, 'getExtensions', []);
		instantiationService.stubPromise(INotificationService, 'prompt', 0);
		(<TestExtensionEnablementService>instantiationService.get(IWorkbenchExtensionEnablementService)).reset();
		instantiationService.stub(IUpdateService, { onStateChange: Event.None, state: State.Uninitialized });
		instantiationService.stub(IMeteredConnectionService, { isConnectionMetered: false, onDidChangeIsConnectionMetered: Event.None });
	});

	test('test gallery extension', async () => {
		const expected = aGalleryExtension('expectedName', {
			displayName: 'expectedDisplayName',
			version: '1.5.0',
			publisherId: 'expectedPublisherId',
			publisher: 'expectedPublisher',
			publisherDisplayName: 'expectedPublisherDisplayName',
			description: 'expectedDescription',
			installCount: 1000,
			rating: 4,
			ratingCount: 100
		}, {
			dependencies: ['pub.1', 'pub.2'],
		}, {
			manifest: { uri: 'uri:manifest', fallbackUri: 'fallback:manifest' },
			readme: { uri: 'uri:readme', fallbackUri: 'fallback:readme' },
			changelog: { uri: 'uri:changelog', fallbackUri: 'fallback:changlog' },
			download: { uri: 'uri:download', fallbackUri: 'fallback:download' },
			icon: { uri: 'uri:icon', fallbackUri: 'fallback:icon' },
			license: { uri: 'uri:license', fallbackUri: 'fallback:license' },
			repository: { uri: 'uri:repository', fallbackUri: 'fallback:repository' },
			signature: { uri: 'uri:signature', fallbackUri: 'fallback:signature' },
			coreTranslations: []
		});

		testObject = await aWorkbenchService();
		instantiationService.stubPromise(IExtensionGalleryService, 'query', aPage(expected));

		return testObject.queryGallery(CancellationToken.None).then(pagedResponse => {
			assert.strictEqual(1, pagedResponse.firstPage.length);
			const actual = pagedResponse.firstPage[0];

			assert.strictEqual(ExtensionType.User, actual.type);
			assert.strictEqual('expectedName', actual.name);
			assert.strictEqual('expectedDisplayName', actual.displayName);
			assert.strictEqual('expectedpublisher.expectedname', actual.identifier.id);
			assert.strictEqual('expectedPublisher', actual.publisher);
			assert.strictEqual('expectedPublisherDisplayName', actual.publisherDisplayName);
			assert.strictEqual('1.5.0', actual.version);
			assert.strictEqual('1.5.0', actual.latestVersion);
			assert.strictEqual('expectedDescription', actual.description);
			assert.strictEqual('uri:icon', actual.iconUrl);
			assert.strictEqual('fallback:icon', actual.iconUrlFallback);
			assert.strictEqual('uri:license', actual.licenseUrl);
			assert.strictEqual(ExtensionState.Uninstalled, actual.state);
			assert.strictEqual(1000, actual.installCount);
			assert.strictEqual(4, actual.rating);
			assert.strictEqual(100, actual.ratingCount);
			assert.strictEqual(false, actual.outdated);
			assert.deepStrictEqual(['pub.1', 'pub.2'], actual.dependencies);
		});
	});

	test('test for empty installed extensions', async () => {
		testObject = await aWorkbenchService();

		assert.deepStrictEqual([], testObject.local);
	});

	test('test for installed extensions', async () => {
		const expected1 = aLocalExtension('local1', {
			publisher: 'localPublisher1',
			version: '1.1.0',
			displayName: 'localDisplayName1',
			description: 'localDescription1',
			icon: 'localIcon1',
			extensionDependencies: ['pub.1', 'pub.2'],
		}, {
			type: ExtensionType.User,
			readmeUrl: 'localReadmeUrl1',
			changelogUrl: 'localChangelogUrl1',
			location: URI.file('localPath1')
		});
		const expected2 = aLocalExtension('local2', {
			publisher: 'localPublisher2',
			version: '1.2.0',
			displayName: 'localDisplayName2',
			description: 'localDescription2',
		}, {
			type: ExtensionType.System,
			readmeUrl: 'localReadmeUrl2',
			changelogUrl: 'localChangelogUrl2',
		});
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [expected1, expected2]);
		testObject = await aWorkbenchService();

		const actuals = testObject.local;
		assert.strictEqual(2, actuals.length);

		let actual = actuals[0];
		assert.strictEqual(ExtensionType.User, actual.type);
		assert.strictEqual('local1', actual.name);
		assert.strictEqual('localDisplayName1', actual.displayName);
		assert.strictEqual('localpublisher1.local1', actual.identifier.id);
		assert.strictEqual('localPublisher1', actual.publisher);
		assert.strictEqual('1.1.0', actual.version);
		assert.strictEqual('1.1.0', actual.latestVersion);
		assert.strictEqual('localDescription1', actual.description);
		assert.ok(actual.iconUrl === 'file:///localPath1/localIcon1' || actual.iconUrl === 'vscode-file://vscode-app/localPath1/localIcon1');
		assert.ok(actual.iconUrlFallback === undefined);
		assert.strictEqual(undefined, actual.licenseUrl);
		assert.strictEqual(ExtensionState.Installed, actual.state);
		assert.strictEqual(undefined, actual.installCount);
		assert.strictEqual(undefined, actual.rating);
		assert.strictEqual(undefined, actual.ratingCount);
		assert.strictEqual(false, actual.outdated);
		assert.deepStrictEqual(['pub.1', 'pub.2'], actual.dependencies);

		actual = actuals[1];
		assert.strictEqual(ExtensionType.System, actual.type);
		assert.strictEqual('local2', actual.name);
		assert.strictEqual('localDisplayName2', actual.displayName);
		assert.strictEqual('localpublisher2.local2', actual.identifier.id);
		assert.strictEqual('localPublisher2', actual.publisher);
		assert.strictEqual('1.2.0', actual.version);
		assert.strictEqual('1.2.0', actual.latestVersion);
		assert.strictEqual('localDescription2', actual.description);
		assert.strictEqual(undefined, actual.licenseUrl);
		assert.strictEqual(ExtensionState.Installed, actual.state);
		assert.strictEqual(undefined, actual.installCount);
		assert.strictEqual(undefined, actual.rating);
		assert.strictEqual(undefined, actual.ratingCount);
		assert.strictEqual(false, actual.outdated);
		assert.deepStrictEqual([], actual.dependencies);
	});

	test('test installed extensions get syncs with gallery', async () => {
		const local1 = aLocalExtension('local1', {
			publisher: 'localPublisher1',
			version: '1.1.0',
			displayName: 'localDisplayName1',
			description: 'localDescription1',
			icon: 'localIcon1',
			extensionDependencies: ['pub.1', 'pub.2'],
		}, {
			type: ExtensionType.User,
			readmeUrl: 'localReadmeUrl1',
			changelogUrl: 'localChangelogUrl1',
			location: URI.file('localPath1')
		});
		const local2 = aLocalExtension('local2', {
			publisher: 'localPublisher2',
			version: '1.2.0',
			displayName: 'localDisplayName2',
			description: 'localDescription2',
		}, {
			type: ExtensionType.System,
			readmeUrl: 'localReadmeUrl2',
			changelogUrl: 'localChangelogUrl2',
		});
		const gallery1 = aGalleryExtension(local1.manifest.name, {
			identifier: local1.identifier,
			displayName: 'expectedDisplayName',
			version: '1.5.0',
			publisherId: 'expectedPublisherId',
			publisher: local1.manifest.publisher,
			publisherDisplayName: 'expectedPublisherDisplayName',
			description: 'expectedDescription',
			installCount: 1000,
			rating: 4,
			ratingCount: 100
		}, {
			dependencies: ['pub.1'],
		}, {
			manifest: { uri: 'uri:manifest', fallbackUri: 'fallback:manifest' },
			readme: { uri: 'uri:readme', fallbackUri: 'fallback:readme' },
			changelog: { uri: 'uri:changelog', fallbackUri: 'fallback:changlog' },
			download: { uri: 'uri:download', fallbackUri: 'fallback:download' },
			icon: { uri: 'uri:icon', fallbackUri: 'fallback:icon' },
			license: { uri: 'uri:license', fallbackUri: 'fallback:license' },
			repository: { uri: 'uri:repository', fallbackUri: 'fallback:repository' },
			signature: { uri: 'uri:signature', fallbackUri: 'fallback:signature' },
			coreTranslations: []
		});
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local1, local2]);
		instantiationService.stubPromise(IExtensionGalleryService, 'query', aPage(gallery1));
		instantiationService.stubPromise(IExtensionGalleryService, 'getCompatibleExtension', gallery1);
		instantiationService.stubPromise(IExtensionGalleryService, 'getExtensions', [gallery1]);
		testObject = await aWorkbenchService();
		await testObject.queryLocal();

		return Event.toPromise(testObject.onChange).then(() => {
			const actuals = testObject.local;
			assert.strictEqual(2, actuals.length);

			let actual = actuals[0];
			assert.strictEqual(ExtensionType.User, actual.type);
			assert.strictEqual('local1', actual.name);
			assert.strictEqual('expectedDisplayName', actual.displayName);
			assert.strictEqual('localpublisher1.local1', actual.identifier.id);
			assert.strictEqual('localPublisher1', actual.publisher);
			assert.strictEqual('1.1.0', actual.version);
			assert.strictEqual('1.5.0', actual.latestVersion);
			assert.strictEqual('expectedDescription', actual.description);
			assert.strictEqual('uri:icon', actual.iconUrl);
			assert.strictEqual('fallback:icon', actual.iconUrlFallback);
			assert.strictEqual(ExtensionState.Installed, actual.state);
			assert.strictEqual('uri:license', actual.licenseUrl);
			assert.strictEqual(1000, actual.installCount);
			assert.strictEqual(4, actual.rating);
			assert.strictEqual(100, actual.ratingCount);
			assert.strictEqual(true, actual.outdated);
			assert.deepStrictEqual(['pub.1'], actual.dependencies);

			actual = actuals[1];
			assert.strictEqual(ExtensionType.System, actual.type);
			assert.strictEqual('local2', actual.name);
			assert.strictEqual('localDisplayName2', actual.displayName);
			assert.strictEqual('localpublisher2.local2', actual.identifier.id);
			assert.strictEqual('localPublisher2', actual.publisher);
			assert.strictEqual('1.2.0', actual.version);
			assert.strictEqual('1.2.0', actual.latestVersion);
			assert.strictEqual('localDescription2', actual.description);
			assert.strictEqual(undefined, actual.licenseUrl);
			assert.strictEqual(ExtensionState.Installed, actual.state);
			assert.strictEqual(undefined, actual.installCount);
			assert.strictEqual(undefined, actual.rating);
			assert.strictEqual(undefined, actual.ratingCount);
			assert.strictEqual(false, actual.outdated);
			assert.deepStrictEqual([], actual.dependencies);
		});
	});

	test('test same-version blocking metadata changes are refreshed before returning gallery results', async () => {
		const local = aLocalExtension('blocked', { version: '1.0.0' });
		let gallery = aGalleryExtension(local.manifest.name, { version: local.manifest.version });
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		instantiationService.stub(IExtensionGalleryService, 'query', async () => aPage(gallery));
		instantiationService.stubPromise(IExtensionGalleryService, 'isExtensionCompatible', true);
		testObject = await aWorkbenchService();

		await testObject.queryGallery(CancellationToken.None);
		gallery = aGalleryExtension(local.manifest.name, {
			version: local.manifest.version,
			blockingInfo: { origin: ExtensionBlockingOrigin.Policy, scope: ExtensionBlockingScope.Extension }
		});
		const blockedByPolicy = await testObject.queryGallery(CancellationToken.None);
		const blockingOrigins = [blockedByPolicy.firstPage[0].blockingInfo?.origin];
		gallery = aGalleryExtension(local.manifest.name, {
			version: local.manifest.version,
			blockingInfo: { origin: ExtensionBlockingOrigin.Service, scope: ExtensionBlockingScope.Extension }
		});
		const blockedByMarketplace = await testObject.queryGallery(CancellationToken.None);
		blockingOrigins.push(blockedByMarketplace.firstPage[0].blockingInfo?.origin);
		gallery = aGalleryExtension(local.manifest.name, { version: local.manifest.version });
		const unblocked = await testObject.queryGallery(CancellationToken.None);
		blockingOrigins.push(unblocked.firstPage[0].blockingInfo?.origin);

		assert.deepStrictEqual(blockingOrigins, [ExtensionBlockingOrigin.Policy, ExtensionBlockingOrigin.Service, undefined]);
	});

	test('Setting gallery sets Marketplace deprecation, which can be overridden and follows the setting', async () => {
		const local = aLocalExtension('deprecated');
		const legacy: IDeprecationInfo = { additionalInfo: 'Legacy message' };
		const marketplace: IDeprecationInfo = { source: 'marketplace', additionalInfo: 'Publisher message' };
		const override: IDeprecationInfo = { source: 'marketplace', additionalInfo: 'Latest message' };
		const gallery = aGalleryExtension('deprecated', {
			deprecationInfo: marketplace,
			blockingInfo: { origin: ExtensionBlockingOrigin.Service, scope: ExtensionBlockingScope.Extension }
		});
		const configurationService = instantiationService.get(IConfigurationService);
		const extension = instantiationService.createInstance(Extension, () => ExtensionState.Installed, () => undefined, undefined, local, undefined, undefined);
		extension.setExtensionsControlManifest({ malicious: [], search: [], deprecated: { 'pub.deprecated': legacy } });
		extension.gallery = gallery;
		const afterGallery = { deprecation: extension.deprecationInfo, blocking: extension.blockingInfo, installedBlocking: extension.installedBlockingInfo };
		extension.setMarketplaceDeprecationInfo(override);
		const overridden = extension.deprecationInfo;
		await configurationService.updateValue(MarketplaceDeprecationConfigKey, false);
		const disabled = extension.deprecationInfo;
		await configurationService.updateValue(MarketplaceDeprecationConfigKey, true);
		extension.gallery = aGalleryExtension('deprecated');
		assert.deepStrictEqual(
			{ afterGallery, overridden, disabled, afterRefresh: extension.deprecationInfo },
			{ afterGallery: { deprecation: marketplace, blocking: gallery.blockingInfo, installedBlocking: gallery.blockingInfo }, overridden: override, disabled: legacy, afterRefresh: legacy });
	});

	test('Marketplace deprecation selects whole records and preserves operational migrations', () => {
		const marketplace: IDeprecationInfo = { source: 'marketplace', additionalInfo: 'Publisher message' };
		const legacy: IDeprecationInfo = { disallowInstall: true, extension: { id: 'pub.legacy', displayName: 'Legacy' }, settings: ['legacy.setting'] };
		const migration: IDeprecationInfo = { ...legacy, extension: { id: 'pub.migration', displayName: 'Migration', autoMigrate: { storage: true }, preRelease: true } };
		const extension = instantiationService.createInstance(Extension, () => ExtensionState.Uninstalled, () => undefined, undefined, undefined, aGalleryExtension('deprecated'), undefined);
		extension.setMarketplaceDeprecationInfo(marketplace);
		const states: (IDeprecationInfo | undefined)[] = [];
		for (const record of [legacy, migration, undefined]) {
			extension.setExtensionsControlManifest({ malicious: [], search: [], deprecated: record ? { 'pub.deprecated': record } : {} });
			states.push(extension.deprecationInfo);
		}
		extension.setExtensionsControlManifest({ malicious: [], search: [], deprecated: { 'pub.deprecated': legacy } });
		const changed = extension.setMarketplaceDeprecationInfo(undefined);
		assert.deepStrictEqual({ states, changed, fallback: extension.deprecationInfo }, { states: [marketplace, migration, marketplace], changed: true, fallback: legacy });
	});

	test('Marketplace deprecation refreshes same-version returned models without replacing their gallery', async () => {
		const local = aLocalExtension('deprecated');
		let gallery = aGalleryExtension(local.manifest.name);
		const initialGallery = gallery;
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		instantiationService.stub(IExtensionGalleryService, 'query', async () => aPage(gallery));
		instantiationService.stubPromise(IExtensionGalleryService, 'isExtensionCompatible', true);
		testObject = await aWorkbenchService();
		const initialSync = Event.toPromise(Event.filter(testObject.onChange, extension => extension?.gallery === initialGallery));
		await testObject.queryGallery(CancellationToken.None);
		await initialSync;

		const records: (IDeprecationInfo | undefined)[] = [
			{ source: 'marketplace', additionalInfo: 'First' },
			{ source: 'marketplace', extension: { id: 'pub.replacement', displayName: 'Replacement' }, additionalInfo: 'Updated' },
			undefined
		];
		const observed: (IDeprecationInfo | undefined)[] = [];
		for (const deprecationInfo of records) {
			gallery = aGalleryExtension(local.manifest.name, { deprecationInfo });
			gallery.identifier = initialGallery.identifier;
			const result = await testObject.queryGallery(CancellationToken.None);
			observed.push(result.firstPage[0].deprecationInfo);
		}
		assert.deepStrictEqual({ observed, sameGallery: testObject.local[0].gallery === initialGallery }, { observed: records, sameGallery: true });
	});

	test('Marketplace deprecation from a different version is available before compatibility resolution', async () => {
		const local = aLocalExtension('deprecated');
		const deprecationInfo: IDeprecationInfo = { source: 'marketplace', additionalInfo: 'Retired' };
		const gallery = aGalleryExtension(local.manifest.name, { version: '2.0.0', deprecationInfo });
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		instantiationService.stubPromise(IExtensionGalleryService, 'getExtensions', [gallery]);
		instantiationService.stubPromise(IExtensionGalleryService, 'isExtensionCompatible', false);
		instantiationService.stubPromise(IExtensionGalleryService, 'getCompatibleExtension', null);
		testObject = await aWorkbenchService();
		const [extension] = await testObject.getExtensions([{ id: local.identifier.id }], CancellationToken.None);
		assert.deepStrictEqual({ deprecation: extension.deprecationInfo, version: extension.version }, { deprecation: deprecationInfo, version: '1.0.0' });
	});

	test('Marketplace deprecation switch applies immediately without refreshing gallery metadata', async () => {
		const marketplace: IDeprecationInfo = { source: 'marketplace', additionalInfo: 'Publisher message' };
		const legacy: IDeprecationInfo = { additionalInfo: 'Legacy message' };
		let queries = 0;
		instantiationService.stub(IExtensionGalleryService, 'query', async () => {
			queries++;
			return aPage(aGalleryExtension('deprecated', { deprecationInfo: marketplace }));
		});
		instantiationService.stubPromise(IWorkbenchExtensionManagementService, 'getExtensionsControlManifest', { malicious: [], search: [], deprecated: { 'pub.deprecated': legacy } });
		await instantiationService.get(IConfigurationService).updateValue(MarketplaceDeprecationConfigKey, false);
		testObject = await aWorkbenchService();
		const [extension] = (await testObject.queryGallery(CancellationToken.None)).firstPage;
		const states = [extension.deprecationInfo];
		const invalidations: (IDeprecationInfo | undefined)[] = [];
		disposableStore.add(testObject.onChange(e => { if (!e) { invalidations.push(extension.deprecationInfo); } }));
		for (const enabled of [true, false]) {
			await instantiationService.get(IConfigurationService).updateValue(MarketplaceDeprecationConfigKey, enabled);
			states.push(extension.deprecationInfo);
		}
		assert.deepStrictEqual({ states, invalidations, queries }, { states: [legacy, marketplace, legacy], invalidations: [marketplace, legacy], queries: 1 });
	});

	for (const installed of [false, true]) {
		for (const removed of [false, true]) {
			test(`${installed ? 'installed' : 'open gallery'} deprecation applies the setting immediately after ${removed ? 'removal' : 'updates'} while disabled`, async () => {
				const configuration = instantiationService.get(IConfigurationService);
				const legacy: IDeprecationInfo = { additionalInfo: 'Legacy advice' };
				const latest: IDeprecationInfo | undefined = removed ? undefined : { source: 'marketplace', additionalInfo: 'Updated advice' };
				const local = aLocalExtension('deprecated');
				let gallery = aGalleryExtension('deprecated', { deprecationInfo: { source: 'marketplace', additionalInfo: 'Initial advice' } });
				const selectedGallery = gallery;
				let requests = 0;
				const editors: ExtensionsInput[] = [];
				instantiationService.stub(IEditorService, { editors });
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', installed ? [local] : []);
				instantiationService.stubPromise(IWorkbenchExtensionManagementService, 'getExtensionsControlManifest', { malicious: [], search: [], deprecated: { 'pub.deprecated': legacy } });
				instantiationService.stubPromise(IExtensionGalleryService, 'isExtensionCompatible', true);
				instantiationService.stub(IExtensionGalleryService, 'getExtensions', async () => {
					requests++;
					return [gallery];
				});
				instantiationService.stub(IExtensionGalleryService, 'query', async () => {
					requests++;
					return aPage(gallery);
				});
				testObject = await aWorkbenchService();
				const refresh = async () => {
					if (installed) {
						await testObject.checkForUpdates();
					} else {
						await testObject.queryGallery(CancellationToken.None);
					}
				};
				const extension = installed ? testObject.local[0] : (await testObject.queryGallery(CancellationToken.None)).firstPage[0];
				if (installed) {
					await refresh();
				} else {
					editors.push(disposableStore.add(new ExtensionsInput(extension)));
				}
				await configuration.updateValue(MarketplaceDeprecationConfigKey, false);
				gallery = { ...gallery, version: '2.0.0', deprecationInfo: latest };
				await refresh();
				const whileDisabled = extension.deprecationInfo;
				const requestsBeforeEnabling = requests;
				await configuration.updateValue(MarketplaceDeprecationConfigKey, true);
				const afterEnabling = extension.deprecationInfo;
				const refetchedOnToggle = requests !== requestsBeforeEnabling;
				await refresh();
				assert.deepStrictEqual({
					whileDisabled,
					afterEnabling,
					afterRefresh: extension.deprecationInfo,
					refetchedOnToggle,
					retainedGallery: installed || extension.gallery === selectedGallery
				}, { whileDisabled: legacy, afterEnabling: latest ?? legacy, afterRefresh: latest ?? legacy, refetchedOnToggle: false, retainedGallery: true });
			});
		}
	}

	test('installed deprecation applies setting changes immediately and preserves control-file refreshes', async () => {
		const local = aLocalExtension('Deprecated', {}, { identifier: { id: 'PUB.Deprecated' } });
		const marketplace: IDeprecationInfo = { source: 'marketplace', additionalInfo: 'Publisher advice' };
		const legacy: IDeprecationInfo = { additionalInfo: 'Legacy advice', disallowInstall: true };
		const updatedLegacy: IDeprecationInfo = { additionalInfo: 'Updated legacy advice' };
		let report: IExtensionsControlManifest = { malicious: [], search: [], deprecated: { 'pub.deprecated': legacy } };
		const gallery = aGalleryExtension(local.manifest.name, { deprecationInfo: marketplace });
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		instantiationService.stub(IWorkbenchExtensionManagementService, 'getExtensionsControlManifest', async () => report);
		instantiationService.stubPromise(IExtensionGalleryService, 'getExtensions', [gallery]);
		instantiationService.stubPromise(IExtensionGalleryService, 'isExtensionCompatible', true);
		await instantiationService.get(IConfigurationService).updateValue(MarketplaceDeprecationConfigKey, false);
		testObject = await aWorkbenchService();
		const extension = testObject.local[0];
		const states = [extension.deprecationInfo];
		await testObject.checkForUpdates();
		states.push(extension.deprecationInfo);

		report = { ...report, deprecated: { 'pub.deprecated': updatedLegacy } };
		await testObject.queryLocal();
		states.push(extension.deprecationInfo);
		await instantiationService.get(IConfigurationService).updateValue(MarketplaceDeprecationConfigKey, true);
		states.push(extension.deprecationInfo);
		await testObject.checkForUpdates();
		states.push(extension.deprecationInfo);
		report = { ...report, deprecated: {} };
		await testObject.queryLocal();
		states.push(extension.deprecationInfo);
		await instantiationService.get(IConfigurationService).updateValue(MarketplaceDeprecationConfigKey, false);
		states.push(extension.deprecationInfo);
		await testObject.checkForUpdates();
		states.push(extension.deprecationInfo);
		await instantiationService.get(IConfigurationService).updateValue(MarketplaceDeprecationConfigKey, true);
		states.push(extension.deprecationInfo);
		await testObject.checkForUpdates();
		states.push(extension.deprecationInfo);

		assert.deepStrictEqual({ states, retainedModel: testObject.local[0] === extension }, {
			states: [legacy, legacy, updatedLegacy, marketplace, marketplace, marketplace, undefined, undefined, marketplace, marketplace],
			retainedModel: true
		});
	});

	test('failed and omitted gallery lookups preserve deprecation without duplicate equivalent notifications', async () => {
		const local = aLocalExtension('deprecated');
		const marketplace: IDeprecationInfo = { source: 'marketplace', additionalInfo: 'Publisher advice' };
		const gallery = aGalleryExtension(local.manifest.name, { deprecationInfo: marketplace });
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		instantiationService.stubPromise(IExtensionGalleryService, 'getExtensions', [gallery]);
		instantiationService.stubPromise(IExtensionGalleryService, 'isExtensionCompatible', true);
		testObject = await aWorkbenchService();
		await testObject.checkForUpdates();
		const extension = testObject.local[0];
		let changes = 0;
		disposableStore.add(testObject.onChange(e => { if (e === extension) { changes++; } }));
		const equivalent = aGalleryExtension(local.manifest.name, { deprecationInfo: { ...marketplace } });
		equivalent.identifier = gallery.identifier;
		instantiationService.stubPromise(IExtensionGalleryService, 'getExtensions', [equivalent]);
		await testObject.checkForUpdates();
		instantiationService.stubPromise(IExtensionGalleryService, 'getExtensions', []);
		await testObject.getExtensions([{ id: local.identifier.id }], CancellationToken.None);
		const afterOmitted = extension.deprecationInfo;
		instantiationService.stub(IExtensionGalleryService, 'getExtensions', async () => { throw new Error('Gallery unavailable'); });
		await assert.rejects(testObject.getExtensions([{ id: local.identifier.id }], CancellationToken.None), /Gallery unavailable/);
		assert.deepStrictEqual({ afterOmitted, afterFailure: extension.deprecationInfo, changes }, { afterOmitted: marketplace, afterFailure: marketplace, changes: 0 });
	});

	for (const hasCompatibleVersion of [false, true]) {
		test(`background incompatible response updates deprecation with compatible version ${hasCompatibleVersion}`, async () => {
			const identifier = { id: 'pub.deprecated', uuid: 'deprecated-uuid' };
			const local = aLocalExtension('deprecated', {}, { identifier });
			const marketplace: IDeprecationInfo = { source: 'marketplace', additionalInfo: 'Retired' };
			const latest = aGalleryExtension(local.manifest.name, { version: '2.0.0', deprecationInfo: marketplace });
			latest.identifier = identifier;
			const compatible = aGalleryExtension(local.manifest.name);
			compatible.identifier = identifier;
			instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
			instantiationService.stubPromise(IExtensionGalleryService, 'isExtensionCompatible', false);
			instantiationService.stub(IExtensionGalleryService, 'getExtensions', async (_infos: IExtensionInfo[], options: IExtensionQueryOptions) =>
				options.queryAllVersions ? hasCompatibleVersion ? [compatible] : [] : [latest]);
			testObject = await aWorkbenchService();
			const previousGallery = hasCompatibleVersion ? aGalleryExtension(local.manifest.name, { version: '0.9.0' }) : compatible;
			(testObject.local[0] as Extension).gallery = previousGallery;
			const changes: (IDeprecationInfo | undefined)[] = [];
			disposableStore.add(testObject.onChange(e => { if (e === testObject.local[0]) { changes.push(e.deprecationInfo); } }));
			await testObject.checkForUpdates();

			assert.deepStrictEqual({
				deprecation: testObject.local[0].deprecationInfo,
				galleryVersion: testObject.local[0].gallery?.version,
				changes
			}, {
				deprecation: marketplace,
				galleryVersion: '1.0.0',
				changes: [marketplace]
			});
		});
	}

	test('deprecation refresh survives compatible-version lookup failure without duplicate retry notifications', async () => {
		const identifier = { id: 'pub.deprecated', uuid: 'deprecated-uuid' };
		const local = aLocalExtension('deprecated', {}, { identifier });
		let latest = aGalleryExtension(local.manifest.name, { version: '2.0.0' });
		latest.identifier = identifier;
		const compatible = aGalleryExtension(local.manifest.name);
		compatible.identifier = identifier;
		let failCompatibleLookup = false;
		let failedLookups = 0;
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		instantiationService.stubPromise(IExtensionGalleryService, 'isExtensionCompatible', false);
		instantiationService.stub(IExtensionGalleryService, 'getExtensions', async (_infos: IExtensionInfo[], options: IExtensionQueryOptions) => {
			if (options.queryAllVersions) {
				if (failCompatibleLookup) {
					failedLookups++;
					throw new Error('Compatible-version lookup unavailable');
				}
				return [compatible];
			}
			return [latest];
		});
		testObject = await aWorkbenchService();
		const query = async () => {
			await testObject.getExtensions([{ id: identifier.id }], CancellationToken.None);
			// Let the fire-and-forget synchronization finish before inspecting notifications.
			await timeout(0);
		};
		await query();
		const extension = testObject.local[0];
		const initiallyCompatible = extension.gallery === compatible;
		const notifications: (IDeprecationInfo | undefined)[] = [];
		disposableStore.add(testObject.onChange(e => { if (e === extension) { notifications.push(e.deprecationInfo); } }));
		const marketplace: IDeprecationInfo = { source: 'marketplace', additionalInfo: 'Retired' };
		latest = aGalleryExtension(local.manifest.name, { version: '2.0.0', deprecationInfo: marketplace });
		latest.identifier = identifier;
		failCompatibleLookup = true;
		await query();
		const afterFailure = { deprecation: extension.deprecationInfo, notifications: [...notifications] };
		failCompatibleLookup = false;
		await query();

		assert.deepStrictEqual({
			initiallyCompatible,
			failedLookups,
			afterFailure,
			notifications,
			retainedGallery: extension.gallery === compatible
		}, {
			initiallyCompatible: true,
			failedLookups: 1,
			afterFailure: { deprecation: marketplace, notifications: [marketplace] },
			notifications: [marketplace],
			retainedGallery: true
		});
	});

	test('operational migrations survive Marketplace changes and rollout toggles on installed models', async () => {
		const local = aLocalExtension('deprecated');
		const migration: IDeprecationInfo = { disallowInstall: true, extension: { id: 'pub.migrated', displayName: 'Migrated', preRelease: true, autoMigrate: { storage: true } } };
		const gallery = aGalleryExtension(local.manifest.name, { deprecationInfo: { source: 'marketplace', extension: { id: 'pub.publisher', displayName: 'Publisher replacement' } } });
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		instantiationService.stubPromise(IWorkbenchExtensionManagementService, 'getExtensionsControlManifest', { malicious: [], search: [], deprecated: { 'pub.deprecated': migration } });
		instantiationService.stubPromise(IExtensionGalleryService, 'getExtensions', [gallery]);
		instantiationService.stubPromise(IExtensionGalleryService, 'isExtensionCompatible', true);
		testObject = await aWorkbenchService();
		await testObject.checkForUpdates();
		const states = [testObject.local[0].deprecationInfo];
		for (const enabled of [false, true]) {
			await instantiationService.get(IConfigurationService).updateValue(MarketplaceDeprecationConfigKey, enabled);
			const response = aGalleryExtension(local.manifest.name, { deprecationInfo: enabled ? undefined : { source: 'marketplace', additionalInfo: 'Changed' } });
			response.identifier = gallery.identifier;
			instantiationService.stubPromise(IExtensionGalleryService, 'getExtensions', [response]);
			await testObject.checkForUpdates();
			states.push(testObject.local[0].deprecationInfo);
		}
		assert.deepStrictEqual(states, [migration, migration, migration]);
	});

	test('deprecation and installed-version blocking changes emit one combined refresh', async () => {
		const identifier = { id: 'pub.deprecated', uuid: 'deprecated-uuid' };
		const local = aLocalExtension('deprecated', {}, { identifier });
		let gallery = aGalleryExtension(local.manifest.name, { version: '2.0.0', identifier });
		let installedGallery = aGalleryExtension(local.manifest.name, { identifier });
		await instantiationService.get(IConfigurationService).updateValue(ExtensionGalleryServiceUrlConfigKey, 'https://marketplace.example.com');
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		instantiationService.stubPromise(IExtensionGalleryService, 'isExtensionCompatible', true);
		instantiationService.stub(IExtensionGalleryService, 'getExtensions', async (_infos: IExtensionInfo[], options: IExtensionQueryOptions) =>
			options.includeBlockedVersions ? [installedGallery] : [gallery]);
		testObject = await aWorkbenchService();
		await testObject.checkForUpdates();
		const marketplace: IDeprecationInfo = { source: 'marketplace', additionalInfo: 'Retired' };
		const installedBlockingInfo = { origin: ExtensionBlockingOrigin.Policy, scope: ExtensionBlockingScope.Version };
		const galleryIdentifier = gallery.identifier;
		gallery = aGalleryExtension(local.manifest.name, { version: '2.0.0', deprecationInfo: marketplace });
		gallery.identifier = galleryIdentifier;
		installedGallery = aGalleryExtension(local.manifest.name, { blockingInfo: installedBlockingInfo });
		installedGallery.identifier = galleryIdentifier;
		let changes = 0;
		disposableStore.add(testObject.onChange(e => { if (e === testObject.local[0]) { changes++; } }));
		await testObject.checkForUpdates();
		assert.deepStrictEqual({
			deprecation: testObject.local[0].deprecationInfo,
			installedBlockingInfo: testObject.local[0].installedBlockingInfo,
			changes
		}, { deprecation: marketplace, installedBlockingInfo, changes: 1 });
	});

	test('test same-version blocking metadata refresh preserves the server gallery and fires a change', async () => {
		const local = aLocalExtension('blocked', { version: '1.0.0' });
		const targetPlatform = getTargetPlatform(platform, arch);
		const otherTargetPlatform = targetPlatform === TargetPlatform.WIN32_X64 ? TargetPlatform.LINUX_X64 : TargetPlatform.WIN32_X64;
		let gallery = aGalleryExtension(local.manifest.name, { version: local.manifest.version }, { targetPlatform });
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		instantiationService.stub(IExtensionGalleryService, 'query', async () => aPage(gallery));
		instantiationService.stubPromise(IExtensionGalleryService, 'isExtensionCompatible', true);
		testObject = await aWorkbenchService();

		const initialSync = Event.toPromise(Event.filter(testObject.onChange, extension => extension?.gallery === gallery));
		await testObject.queryGallery(CancellationToken.None);
		await initialSync;
		const extension = testObject.local[0];

		gallery = aGalleryExtension(local.manifest.name, {
			version: local.manifest.version,
			blockingInfo: { origin: ExtensionBlockingOrigin.Policy, scope: ExtensionBlockingScope.Extension }
		}, { targetPlatform: otherTargetPlatform });
		const blockingChange = Event.toPromise(Event.filter(testObject.onChange, changed => changed === extension && changed.blockingInfo?.origin === ExtensionBlockingOrigin.Policy));
		const result = await testObject.queryGallery(CancellationToken.None);
		const changedExtension = await blockingChange;

		assert.deepStrictEqual({
			returnedBlockingInfo: result.firstPage[0].blockingInfo,
			changedBlockingInfo: changedExtension?.blockingInfo,
			galleryTargetPlatform: extension.gallery?.properties.targetPlatform,
		}, {
			returnedBlockingInfo: { origin: ExtensionBlockingOrigin.Policy, scope: ExtensionBlockingScope.Extension },
			changedBlockingInfo: { origin: ExtensionBlockingOrigin.Policy, scope: ExtensionBlockingScope.Extension },
			galleryTargetPlatform: targetPlatform,
		});
	});

	test('test gallery queries do not wait for installed extension synchronization', async () => {
		const local = aLocalExtension('background-sync', { version: '1.0.0' });
		const gallery = aGalleryExtension(local.manifest.name, { version: '2.0.0' });
		const compatibility = new DeferredPromise<boolean>();
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		instantiationService.stubPromise(IExtensionGalleryService, 'query', aPage(gallery));
		instantiationService.stub(IExtensionGalleryService, 'isExtensionCompatible', () => compatibility.p);
		testObject = await aWorkbenchService();

		const page = await testObject.queryGallery(CancellationToken.None);
		assert.strictEqual(page.firstPage[0].identifier.id, local.identifier.id);

		compatibility.complete(true);
		await timeout(0);
		assert.strictEqual(testObject.local[0].gallery?.version, gallery.version);
	});

	test('test installed version blocking metadata is preserved when an older version is permitted', async () => {
		const local = aLocalExtension('blocked', { version: '2.0.0' });
		const gallery = aGalleryExtension(local.manifest.name, { version: '1.0.0' });
		const installedGallery = aGalleryExtension(local.manifest.name, {
			version: local.manifest.version,
			blockingInfo: { origin: ExtensionBlockingOrigin.Policy, scope: ExtensionBlockingScope.Version }
		});
		await instantiationService.get(IConfigurationService).updateValue(ExtensionGalleryServiceUrlConfigKey, 'https://marketplace.example.com');
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		instantiationService.stubPromise(IExtensionGalleryService, 'query', aPage(gallery));
		instantiationService.stubPromise(IExtensionGalleryService, 'isExtensionCompatible', true);
		instantiationService.stub(IExtensionGalleryService, 'getExtensions', async (_extensionInfos: ReadonlyArray<IExtensionInfo>, options: CancellationToken | IExtensionQueryOptions) =>
			CancellationToken.isCancellationToken(options) ? [gallery] : options.includeBlockedVersions ? [installedGallery] : [gallery]);
		testObject = await aWorkbenchService();

		await testObject.checkForUpdates();
		const extension = testObject.local[0];
		(extension as Extension).local = aLocalExtension(local.manifest.name, { version: local.manifest.version }, { identifier: local.identifier, publisherDisplayName: 'Publisher' });

		assert.deepStrictEqual({
			version: extension.version,
			blockingInfo: extension.blockingInfo,
			installedBlockingInfo: extension.installedBlockingInfo,
			autoUpdate: testObject.isAutoUpdateEnabledFor(extension)
		}, {
			version: '2.0.0',
			blockingInfo: undefined,
			installedBlockingInfo: { origin: ExtensionBlockingOrigin.Policy, scope: ExtensionBlockingScope.Version },
			autoUpdate: true
		});
	});

	test('test a blocked installed version does not block a permitted update', async () => {
		const local = aLocalExtension('blocked', { version: '1.0.0' });
		const gallery = aGalleryExtension(local.manifest.name, { version: '2.0.0' });
		const installedGallery = aGalleryExtension(local.manifest.name, {
			version: local.manifest.version,
			blockingInfo: { origin: ExtensionBlockingOrigin.Policy, scope: ExtensionBlockingScope.Version }
		});
		await instantiationService.get(IConfigurationService).updateValue(ExtensionGalleryServiceUrlConfigKey, 'https://marketplace.example.com');
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		instantiationService.stubPromise(IExtensionGalleryService, 'isExtensionCompatible', true);
		instantiationService.stub(IExtensionGalleryService, 'getExtensions', async (_extensionInfos: ReadonlyArray<IExtensionInfo>, options: CancellationToken | IExtensionQueryOptions) =>
			CancellationToken.isCancellationToken(options) ? [gallery] : options.includeBlockedVersions ? [installedGallery] : [gallery]);
		testObject = await aWorkbenchService();

		await testObject.checkForUpdates();
		const extension = testObject.local[0];

		assert.deepStrictEqual({
			blockingInfo: extension.blockingInfo,
			installedBlockingInfo: extension.installedBlockingInfo,
			autoUpdate: testObject.isAutoUpdateEnabledFor(extension),
			canInstall: await testObject.canInstall(extension)
		}, {
			blockingInfo: undefined,
			installedBlockingInfo: { origin: ExtensionBlockingOrigin.Policy, scope: ExtensionBlockingScope.Version },
			autoUpdate: true,
			canInstall: true
		});
	});

	test('test public gallery update checks do not request installed version blocking metadata', async () => {
		const local = aLocalExtension('public', { version: '1.0.0' });
		const gallery = aGalleryExtension(local.manifest.name, { version: '2.0.0' });
		let exactVersionRequests = 0;
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		instantiationService.stubPromise(IExtensionGalleryService, 'isExtensionCompatible', true);
		instantiationService.stub(IExtensionGalleryService, 'getExtensions', async (_extensionInfos: ReadonlyArray<IExtensionInfo>, options: CancellationToken | IExtensionQueryOptions) => {
			if (!CancellationToken.isCancellationToken(options) && options.includeBlockedVersions) {
				exactVersionRequests++;
			}
			return [gallery];
		});
		testObject = await aWorkbenchService();

		await testObject.checkForUpdates();

		assert.deepStrictEqual({
			galleryVersion: testObject.local[0].gallery?.version,
			exactVersionRequests,
		}, {
			galleryVersion: '2.0.0',
			exactVersionRequests: 0,
		});
	});

	test('test missing installed version blocking metadata preserves the known state', async () => {
		const local = aLocalExtension('blocked', { version: '1.0.0' });
		const gallery = aGalleryExtension(local.manifest.name, { version: '2.0.0' });
		let exactVersionRequestCount = 0;
		await instantiationService.get(IConfigurationService).updateValue(ExtensionGalleryServiceUrlConfigKey, 'https://marketplace.example.com');
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		instantiationService.stubPromise(IExtensionGalleryService, 'isExtensionCompatible', true);
		instantiationService.stub(IExtensionGalleryService, 'getExtensions', async (_extensionInfos: ReadonlyArray<IExtensionInfo>, options: CancellationToken | IExtensionQueryOptions) => {
			if (!CancellationToken.isCancellationToken(options) && options.includeBlockedVersions) {
				exactVersionRequestCount++;
				if (exactVersionRequestCount === 1) {
					return [];
				}
				throw new Error('Unavailable');
			}
			return [gallery];
		});
		testObject = await aWorkbenchService();
		const blockingInfo = { origin: ExtensionBlockingOrigin.Policy, scope: ExtensionBlockingScope.Version };
		(testObject.local[0] as Extension).setInstalledBlockingInfo(blockingInfo);

		await testObject.checkForUpdates();
		const afterMissingResult = testObject.local[0].installedBlockingInfo;
		await testObject.checkForUpdates();

		assert.deepStrictEqual({
			galleryVersion: testObject.local[0].gallery?.version,
			afterMissingResult,
			afterFailure: testObject.local[0].installedBlockingInfo
		}, {
			galleryVersion: '2.0.0',
			afterMissingResult: blockingInfo,
			afterFailure: blockingInfo
		});
	});

	test('test returned installed version metadata can clear a known block', async () => {
		const local = aLocalExtension('blocked', { version: '1.0.0' });
		const gallery = aGalleryExtension(local.manifest.name, { version: '2.0.0' });
		const installedGallery = aGalleryExtension(local.manifest.name, { version: local.manifest.version });
		await instantiationService.get(IConfigurationService).updateValue(ExtensionGalleryServiceUrlConfigKey, 'https://marketplace.example.com');
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		instantiationService.stubPromise(IExtensionGalleryService, 'isExtensionCompatible', true);
		instantiationService.stub(IExtensionGalleryService, 'getExtensions', async (_extensionInfos: ReadonlyArray<IExtensionInfo>, options: CancellationToken | IExtensionQueryOptions) =>
			CancellationToken.isCancellationToken(options) ? [gallery] : options.includeBlockedVersions ? [installedGallery] : [gallery]);
		testObject = await aWorkbenchService();
		(testObject.local[0] as Extension).setInstalledBlockingInfo({ origin: ExtensionBlockingOrigin.Policy, scope: ExtensionBlockingScope.Version });

		await testObject.checkForUpdates();

		assert.strictEqual(testObject.local[0].installedBlockingInfo, undefined);
	});

	test('test blocked extensions are not reported as outdated or auto updated', async () => {
		const local = aLocalExtension('blocked', { version: '1.0.0' });
		let gallery = aGalleryExtension(local.manifest.name, { version: '2.0.0' });
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		instantiationService.stub(IExtensionGalleryService, 'query', async () => aPage(gallery));
		instantiationService.stubPromise(IExtensionGalleryService, 'isExtensionCompatible', true);
		testObject = await aWorkbenchService();

		const initialSync = Event.toPromise(Event.filter(testObject.onChange, extension => extension?.gallery === gallery));
		await testObject.queryGallery(CancellationToken.None);
		await initialSync;
		const wasOutdated = testObject.local[0].outdated;

		gallery = aGalleryExtension(local.manifest.name, {
			version: '2.0.0',
			blockingInfo: { origin: ExtensionBlockingOrigin.Policy, scope: ExtensionBlockingScope.Extension }
		});
		const extension = (await testObject.queryGallery(CancellationToken.None)).firstPage[0];

		assert.deepStrictEqual({
			wasOutdated,
			outdated: extension.outdated,
			outdatedCount: testObject.outdated.length,
			autoUpdate: testObject.isAutoUpdateEnabledFor(extension)
		}, {
			wasOutdated: true,
			outdated: false,
			outdatedCount: 0,
			autoUpdate: false
		});
	});

	test('test blocked extensions are rejected by direct and cross-server install paths', async () => {
		const local = aLocalExtension('blocked');
		const gallery = aGalleryExtension(local.manifest.name);
		const extension = instantiationService.createInstance(Extension, () => ExtensionState.Installed, () => undefined, undefined, local, gallery, undefined);
		extension.setBlockingInfo({ origin: ExtensionBlockingOrigin.Policy, scope: ExtensionBlockingScope.Extension });
		const installFromGallery = sinon.spy(async () => local);
		instantiationService.stub(IWorkbenchExtensionManagementService, 'installFromGallery', installFromGallery);
		testObject = await aWorkbenchService();
		const server = instantiationService.get(IExtensionManagementServerService).localExtensionManagementServer!;

		for (const install of [
			() => testObject.install(extension),
			() => testObject.installInServer(extension, server),
		]) {
			await assert.rejects(install, error => error instanceof ExtensionManagementError
				&& error.code === ExtensionManagementErrorCode.NotAllowed
				&& error.message === 'This extension is not allowed by your organization.');
		}

		assert.strictEqual(installFromGallery.callCount, 0);
	});

	test('install with enable does not wait for registration when Restricted Mode disables the extension', async () => {
		const local = aLocalExtension('viewer');
		const gallery = aGalleryExtension('viewer');
		instantiationService.stub(IProgressService, { withProgress: (_options, task) => task({ report() { } }) });
		instantiationService.stub(IExtensionService, 'canAddExtension', () => true);
		instantiationService.stub(IWorkbenchExtensionEnablementService, 'getEnablementState', () => EnablementState.DisabledByTrustRequirement);
		instantiationService.stub(IWorkbenchExtensionManagementService, 'installFromGallery', async () => {
			didInstallEvent.fire([{ identifier: local.identifier, source: gallery, local, operation: InstallOperation.Install, profileLocation: null! }]);
			return local;
		});
		testObject = await aWorkbenchService();
		instantiationService.stubPromise(IExtensionGalleryService, 'query', aPage(gallery));
		const [viewer] = (await testObject.queryGallery(CancellationToken.None)).firstPage;

		const installed = await testObject.install(viewer, { enable: true });
		assert.strictEqual(installed.enablementState, EnablementState.DisabledByTrustRequirement);
	});

	test('test extension state computation', async () => {
		const gallery = aGalleryExtension('gallery1');
		testObject = await aWorkbenchService();
		instantiationService.stubPromise(IExtensionGalleryService, 'query', aPage(gallery));

		return testObject.queryGallery(CancellationToken.None).then(page => {
			const extension = page.firstPage[0];
			assert.strictEqual(ExtensionState.Uninstalled, extension.state);

			const identifier = gallery.identifier;

			// Installing
			installEvent.fire({ identifier, source: gallery, profileLocation: null! });
			const local = testObject.local;
			assert.strictEqual(1, local.length);
			const actual = local[0];
			assert.strictEqual(`${gallery.publisher}.${gallery.name}`, actual.identifier.id);
			assert.strictEqual(ExtensionState.Installing, actual.state);

			// Installed
			didInstallEvent.fire([{ identifier, source: gallery, operation: InstallOperation.Install, local: aLocalExtension(gallery.name, gallery, { identifier }), profileLocation: null! }]);
			assert.strictEqual(ExtensionState.Installed, actual.state);
			assert.strictEqual(1, testObject.local.length);

			testObject.uninstall(actual);

			// Uninstalling
			uninstallEvent.fire({ identifier, profileLocation: null! });
			assert.strictEqual(ExtensionState.Uninstalling, actual.state);

			// Uninstalled
			didUninstallEvent.fire({ identifier, profileLocation: null! });
			assert.strictEqual(ExtensionState.Uninstalled, actual.state);

			assert.strictEqual(0, testObject.local.length);
		});
	});

	test('test extension doesnot show outdated for system extensions', async () => {
		const local = aLocalExtension('a', { version: '1.0.1' }, { type: ExtensionType.System });
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		instantiationService.stubPromise(IExtensionGalleryService, 'query', aPage(aGalleryExtension(local.manifest.name, { identifier: local.identifier, version: '1.0.2' })));
		testObject = await aWorkbenchService();
		await testObject.queryLocal();

		assert.ok(!testObject.local[0].outdated);
	});

	test('test isAutoUpdateDelayed returns true for a recently published version', async () => {
		testObject = await anOutdatedExtensionWorkbenchService(Date.now() - (1000 * 60 * 60) /* 1 hour ago */);

		assert.strictEqual(testObject.local[0].outdated, true);
		assert.strictEqual(testObject.isAutoUpdateDelayed(testObject.local[0]), true);
	});

	test('test isAutoUpdateDelayed returns true for a recently published signed version', async () => {
		testObject = await anOutdatedExtensionWorkbenchService(Date.now() - (1000 * 60 * 60) /* 1 hour ago */, true);

		assert.strictEqual(testObject.local[0].outdated, true);
		assert.strictEqual(testObject.isAutoUpdateDelayed(testObject.local[0]), true);
	});

	test('test isAutoUpdateDelayed returns false for a version published more than 2 hours ago', async () => {
		testObject = await anOutdatedExtensionWorkbenchService(Date.now() - (1000 * 60 * 60 * 3) /* 3 hours ago */);

		assert.strictEqual(testObject.local[0].outdated, true);
		assert.strictEqual(testObject.isAutoUpdateDelayed(testObject.local[0]), false);
	});

	test('test isAutoUpdateDelayed returns false for a version with a future published timestamp', async () => {
		testObject = await anOutdatedExtensionWorkbenchService(Date.now() + (1000 * 60 * 60) /* 1 hour in the future */);

		assert.strictEqual(testObject.local[0].outdated, true);
		assert.strictEqual(testObject.isAutoUpdateDelayed(testObject.local[0]), false);
	});

	test('test isAutoUpdateDelayed returns false when auto update is disabled', async () => {
		stubConfiguration(false);
		testObject = await anOutdatedExtensionWorkbenchService(Date.now() - (1000 * 60 * 60) /* 1 hour ago */);

		assert.strictEqual(testObject.local[0].outdated, true);
		assert.strictEqual(testObject.isAutoUpdateDelayed(testObject.local[0]), false);
	});

	test('test getAutoUpdateDelayRemaining returns remaining time within the delay window', async () => {
		testObject = await anOutdatedExtensionWorkbenchService(Date.now() - (1000 * 60 * 60) /* 1 hour ago */);

		const remaining = testObject.getAutoUpdateDelayRemaining(testObject.local[0]);
		// Published 1 hour ago, so ~1 hour of the 2 hour window remains.
		assert.ok(remaining > (1000 * 60 * 30) && remaining <= (1000 * 60 * 60), `unexpected remaining time ${remaining}`);
	});

	test('test getAutoUpdateDelayRemaining returns remaining time regardless of signing', async () => {
		testObject = await anOutdatedExtensionWorkbenchService(Date.now() - (1000 * 60 * 60) /* 1 hour ago */, false);

		const remaining = testObject.getAutoUpdateDelayRemaining(testObject.local[0]);
		assert.ok(remaining > (1000 * 60 * 30) && remaining <= (1000 * 60 * 60), `unexpected remaining time ${remaining}`);
	});

	test('test getAutoUpdateDelayRemaining returns 0 when the published timestamp is missing', async () => {
		testObject = await anOutdatedExtensionWorkbenchService(undefined);

		assert.strictEqual(testObject.getAutoUpdateDelayRemaining(testObject.local[0]), 0);
	});

	test('test getAutoUpdateDelayRemaining returns 0 for a trusted publisher', async () => {
		instantiationService.stub(IProductService, { ...TestProductService, trustedExtensionPublishers: ['pub'] });
		testObject = await anOutdatedExtensionWorkbenchService(Date.now() - (1000 * 60 * 60) /* 1 hour ago */);

		assert.strictEqual(testObject.getAutoUpdateDelayRemaining(testObject.local[0]), 0);
		assert.strictEqual(testObject.isAutoUpdateDelayed(testObject.local[0]), false);
	});

	test('test delayed auto update does not reschedule the marketplace update check', () => runWithFakedTimers({ useFakeTimers: true, startTime: 1000 * 60 * 60 * 3 }, async () => {
		const local = aLocalExtension('a', { version: '1.0.1' });
		const gallery = aGalleryExtension(local.manifest.name, {
			identifier: local.identifier,
			version: '1.0.2',
			lastUpdated: Date.now() - (1000 * 60 * 60)
		});
		let updateCheckCount = 0;
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		instantiationService.stub(IExtensionGalleryService, 'getExtensions', async () => {
			updateCheckCount++;
			return [gallery];
		});

		testObject = await aWorkbenchService();
		await testObject.checkForUpdates();
		await timeout(1001);
		const updateCheckCountBeforeQuarantineExpires = updateCheckCount;

		await timeout(1000 * 60 * 60);

		assert.strictEqual(updateCheckCount, updateCheckCountBeforeQuarantineExpires);
		testObject.dispose();
	}));

	test('test getAutoUpdateValue normalizes legacy and migrated values', async () => {
		const expected = new Map<unknown, AutoUpdateConfigurationValue>([
			['on', 'on'],
			['off', 'off'],
			['delayed', 'on'],
			['onlySelectedExtensions', 'off'],
			[true, 'on'],
			[false, 'off'],
			['onlyEnabledExtensions', 'on'],
		]);
		for (const [configured, normalized] of expected) {
			stubConfiguration(configured);
			testObject = await aWorkbenchService();
			assert.strictEqual(testObject.getAutoUpdateValue(), normalized, `unexpected value for ${String(configured)}`);
		}
	});

	test('test canInstall returns false for extensions with out gallery', async () => {
		const local = aLocalExtension('a', { version: '1.0.1' }, { type: ExtensionType.System });
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		testObject = await aWorkbenchService();
		const target = testObject.local[0];
		testObject.uninstall(target);
		uninstallEvent.fire({ identifier: local.identifier, profileLocation: null! });
		didUninstallEvent.fire({ identifier: local.identifier, profileLocation: null! });

		assert.ok(await testObject.canInstall(target) !== true);
	});

	test('test canInstall returns false for a system extension', async () => {
		const local = aLocalExtension('a', { version: '1.0.1' }, { type: ExtensionType.System });
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		instantiationService.stubPromise(IExtensionGalleryService, 'query', aPage(aGalleryExtension(local.manifest.name, { identifier: local.identifier })));
		testObject = await aWorkbenchService();
		const target = testObject.local[0];

		assert.ok(await testObject.canInstall(target) !== true);
	});

	test('test canInstall returns true for extensions with gallery', async () => {
		const local = aLocalExtension('a', { version: '1.0.1' }, { type: ExtensionType.User });
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		const gallery = aGalleryExtension(local.manifest.name, { identifier: local.identifier });
		instantiationService.stubPromise(IExtensionGalleryService, 'query', aPage(gallery));
		instantiationService.stubPromise(IExtensionGalleryService, 'getCompatibleExtension', gallery);
		instantiationService.stubPromise(IExtensionGalleryService, 'getExtensions', [gallery]);
		testObject = await aWorkbenchService();
		const target = testObject.local[0];

		await Event.toPromise(Event.filter(testObject.onChange, e => !!e?.gallery));
		assert.equal(await testObject.canInstall(target), true);
	});

	test('test canInstall rejects blocked extensions', async () => {
		const gallery = aGalleryExtension('blocked', {
			blockingInfo: { origin: ExtensionBlockingOrigin.Policy, scope: ExtensionBlockingScope.Extension }
		});
		instantiationService.stubPromise(IExtensionGalleryService, 'query', aPage(gallery));
		testObject = await aWorkbenchService();

		const extension = (await testObject.queryGallery(CancellationToken.None)).firstPage[0];
		const result = await testObject.canInstall(extension);

		assert.strictEqual(result === true ? undefined : result.value, 'This extension is not allowed by your organization.');
	});

	test('Marketplace advice allows installation and auto updates while legacy restrictions remain effective on fallback', async () => {
		let gallery = aGalleryExtension('deprecated', { deprecationInfo: { source: 'marketplace', additionalInfo: 'Publisher advice' } });
		instantiationService.stub(IExtensionGalleryService, 'query', async () => aPage(gallery));
		instantiationService.stubPromise(IWorkbenchExtensionManagementService, 'getExtensionsControlManifest', {
			malicious: [], search: [], deprecated: { 'pub.deprecated': { disallowInstall: true, additionalInfo: 'Legacy restriction' } }
		});
		testObject = await aWorkbenchService();
		const states: { installable: boolean; autoUpdate: boolean }[] = [];
		for (const enabled of [true, false, true]) {
			await instantiationService.get(IConfigurationService).updateValue(MarketplaceDeprecationConfigKey, enabled);
			const [extension] = (await testObject.queryGallery(CancellationToken.None)).firstPage;
			states.push({ installable: await testObject.canInstall(extension) === true, autoUpdate: testObject.isAutoUpdateEnabledFor(extension) });
		}
		gallery = aGalleryExtension('deprecated');
		const [refreshed] = (await testObject.queryGallery(CancellationToken.None)).firstPage;
		states.push({ installable: await testObject.canInstall(refreshed) === true, autoUpdate: testObject.isAutoUpdateEnabledFor(refreshed) });
		assert.deepStrictEqual({ states, fallback: refreshed.deprecationInfo }, {
			states: [
				{ installable: true, autoUpdate: true },
				{ installable: false, autoUpdate: false },
				{ installable: true, autoUpdate: true },
				{ installable: false, autoUpdate: false }
			],
			fallback: { disallowInstall: true, additionalInfo: 'Legacy restriction' }
		});
	});

	suite('installExtension waits for installed inventory', () => {
		for (const { name, version, preRelease, disabled } of [
			{ name: 'newer pre-release', version: '1.26.54', preRelease: true, disabled: false },
			{ name: 'newer release', version: '1.26.54', preRelease: false, disabled: false },
			{ name: 'same release', version: '1.26.53', preRelease: false, disabled: false },
			{ name: 'older release', version: '1.26.52', preRelease: false, disabled: false },
			{ name: 'disabled pre-release', version: '1.26.54', preRelease: true, disabled: true },
			{ name: 'missing extension', version: undefined, preRelease: false, disabled: false }
		]) {
			test(name, async () => {
				const gallery = aGalleryExtension('a', { version: '1.26.53' }, { isPreReleaseVersion: false });
				const local = version ? aLocalExtension('a', { version }, {
					isPreReleaseVersion: preRelease, preRelease, installedTimestamp: 1000
				}) : undefined;
				const inventory = new DeferredPromise<ILocalExtension[]>();
				instantiationService.stub(IExtensionManagementService, 'getInstalled', async () => [...await inventory.p]);
				instantiationService.stubPromise(IExtensionGalleryService, 'getExtensions', [gallery]);
				instantiationService.stub(IProgressService, {
					withProgress: (_options, task) => task({ report() { } })
				});
				const installFromGallery = sinon.spy(async (extension: IGalleryExtension) => {
					const installed = aLocalExtension(extension.name, { version: extension.version }, {
						isPreReleaseVersion: extension.properties.isPreReleaseVersion, installedTimestamp: 2000
					});
					didInstallEvent.fire([{
						identifier: installed.identifier, source: extension, local: installed,
						operation: InstallOperation.Install, profileLocation: null!
					}]);
					return installed;
				});
				instantiationService.stub(IWorkbenchExtensionManagementService, 'installFromGallery', installFromGallery);
				instantiationService.stub(IWorkbenchExtensionManagementService, 'updateFromGallery', installFromGallery);
				if (local && disabled) {
					await instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([local], EnablementState.DisabledGlobally);
				}
				testObject = disposableStore.add(instantiationService.createInstance(ExtensionsWorkbenchService));
				instantiationService.stub(IExtensionsWorkbenchService, testObject);
				const install = sinon.spy(testObject, 'install');
				const command = CommandsRegistry.getCommand('workbench.extensions.installExtension');
				assert.ok(command);

				const pending = instantiationService.invokeFunction(command.handler, gallery.identifier.id, { enable: true });
				const installedBeforeInventoryLoaded = install.called;
				await inventory.complete(local ? [local] : []);
				await pending;

				assert.deepStrictEqual({
					installedBeforeInventoryLoaded,
					installCount: installFromGallery.callCount,
					version: testObject.local[0].version,
					preRelease: testObject.local[0].local?.isPreReleaseVersion,
					installedTimestamp: testObject.local[0].local?.installedTimestamp,
					enablement: testObject.local[0].enablementState
				}, {
					installedBeforeInventoryLoaded: false,
					installCount: local ? 0 : 1,
					version: version ?? gallery.version,
					preRelease,
					installedTimestamp: local ? 1000 : 2000,
					enablement: EnablementState.EnabledGlobally
				});
			});
		}
	});

	test('test onchange event is triggered while installing', async () => {
		const gallery = aGalleryExtension('gallery1');
		testObject = await aWorkbenchService();
		instantiationService.stubPromise(IExtensionGalleryService, 'query', aPage(gallery));

		const page = await testObject.queryGallery(CancellationToken.None);
		const extension = page.firstPage[0];
		assert.strictEqual(ExtensionState.Uninstalled, extension.state);

		installEvent.fire({ identifier: gallery.identifier, source: gallery, profileLocation: null! });
		const promise = Event.toPromise(testObject.onChange);

		// Installed
		didInstallEvent.fire([{ identifier: gallery.identifier, source: gallery, operation: InstallOperation.Install, local: aLocalExtension(gallery.name, gallery, gallery), profileLocation: null! }]);

		await promise;
	});

	test('test onchange event is triggered when installation is finished', async () => {
		const gallery = aGalleryExtension('gallery1');
		testObject = await aWorkbenchService();
		instantiationService.stubPromise(IExtensionGalleryService, 'query', aPage(gallery));
		const target = sinon.spy();

		return testObject.queryGallery(CancellationToken.None).then(page => {
			const extension = page.firstPage[0];
			assert.strictEqual(ExtensionState.Uninstalled, extension.state);

			disposableStore.add(testObject.onChange(target));

			// Installing
			installEvent.fire({ identifier: gallery.identifier, source: gallery, profileLocation: null! });

			assert.ok(target.calledOnce);
		});
	});

	test('test onchange event is triggered while uninstalling', async () => {
		const local = aLocalExtension('a', {}, { type: ExtensionType.System });
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		testObject = await aWorkbenchService();
		const target = sinon.spy();

		testObject.uninstall(testObject.local[0]);
		disposableStore.add(testObject.onChange(target));
		uninstallEvent.fire({ identifier: local.identifier, profileLocation: null! });

		assert.ok(target.calledOnce);
	});

	test('test onchange event is triggered when uninstalling is finished', async () => {
		const local = aLocalExtension('a', {}, { type: ExtensionType.System });
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		testObject = await aWorkbenchService();
		const target = sinon.spy();

		testObject.uninstall(testObject.local[0]);
		uninstallEvent.fire({ identifier: local.identifier, profileLocation: null! });
		disposableStore.add(testObject.onChange(target));
		didUninstallEvent.fire({ identifier: local.identifier, profileLocation: null! });

		assert.ok(target.calledOnce);
	});

	test('test uninstalled extensions are always enabled', async () => {
		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([aLocalExtension('b')], EnablementState.DisabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([aLocalExtension('c')], EnablementState.DisabledWorkspace))
			.then(async () => {
				testObject = await aWorkbenchService();
				instantiationService.stubPromise(IExtensionGalleryService, 'query', aPage(aGalleryExtension('a')));
				return testObject.queryGallery(CancellationToken.None).then(pagedResponse => {
					const actual = pagedResponse.firstPage[0];
					assert.strictEqual(actual.enablementState, EnablementState.EnabledGlobally);
				});
			});
	});

	test('test enablement state installed enabled extension', async () => {
		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([aLocalExtension('b')], EnablementState.DisabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([aLocalExtension('c')], EnablementState.DisabledWorkspace))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [aLocalExtension('a')]);
				testObject = await aWorkbenchService();

				const actual = testObject.local[0];

				assert.strictEqual(actual.enablementState, EnablementState.EnabledGlobally);
			});
	});

	test('test workspace disabled extension', async () => {
		const extensionA = aLocalExtension('a');
		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([aLocalExtension('b')], EnablementState.DisabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([aLocalExtension('d')], EnablementState.DisabledGlobally))
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionA], EnablementState.DisabledWorkspace))
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([aLocalExtension('e')], EnablementState.DisabledWorkspace))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extensionA]);
				testObject = await aWorkbenchService();

				const actual = testObject.local[0];

				assert.strictEqual(actual.enablementState, EnablementState.DisabledWorkspace);
			});
	});

	test('test globally disabled extension', async () => {
		const localExtension = aLocalExtension('a');
		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([localExtension], EnablementState.DisabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([aLocalExtension('d')], EnablementState.DisabledGlobally))
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([aLocalExtension('c')], EnablementState.DisabledWorkspace))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [localExtension]);
				testObject = await aWorkbenchService();

				const actual = testObject.local[0];

				assert.strictEqual(actual.enablementState, EnablementState.DisabledGlobally);
			});
	});

	test('test enablement state is updated for user extensions', async () => {
		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([aLocalExtension('c')], EnablementState.DisabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([aLocalExtension('b')], EnablementState.DisabledWorkspace))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [aLocalExtension('a')]);
				testObject = await aWorkbenchService();
				return testObject.setEnablement(testObject.local[0], EnablementState.DisabledWorkspace)
					.then(() => {
						const actual = testObject.local[0];
						assert.strictEqual(actual.enablementState, EnablementState.DisabledWorkspace);
					});
			});
	});

	test('test enable extension globally when extension is disabled for workspace', async () => {
		const localExtension = aLocalExtension('a');
		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([localExtension], EnablementState.DisabledWorkspace)
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [localExtension]);
				testObject = await aWorkbenchService();
				return testObject.setEnablement(testObject.local[0], EnablementState.EnabledGlobally)
					.then(() => {
						const actual = testObject.local[0];
						assert.strictEqual(actual.enablementState, EnablementState.EnabledGlobally);
					});
			});
	});

	test('test disable extension globally', async () => {
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [aLocalExtension('a')]);
		testObject = await aWorkbenchService();

		return testObject.setEnablement(testObject.local[0], EnablementState.DisabledGlobally)
			.then(() => {
				const actual = testObject.local[0];
				assert.strictEqual(actual.enablementState, EnablementState.DisabledGlobally);
			});
	});

	test('test system extensions can be disabled', async () => {
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [aLocalExtension('a', {}, { type: ExtensionType.System })]);
		testObject = await aWorkbenchService();

		return testObject.setEnablement(testObject.local[0], EnablementState.DisabledGlobally)
			.then(() => {
				const actual = testObject.local[0];
				assert.strictEqual(actual.enablementState, EnablementState.DisabledGlobally);
			});
	});

	test('test enablement state is updated on change from outside', async () => {
		const localExtension = aLocalExtension('a');
		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([aLocalExtension('c')], EnablementState.DisabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([aLocalExtension('b')], EnablementState.DisabledWorkspace))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [localExtension]);
				testObject = await aWorkbenchService();

				return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([localExtension], EnablementState.DisabledGlobally)
					.then(() => {
						const actual = testObject.local[0];
						assert.strictEqual(actual.enablementState, EnablementState.DisabledGlobally);
					});
			});
	});

	test('test disable extension with dependencies disable only itself', async () => {
		const extensionA = aLocalExtension('a', { extensionDependencies: ['pub.b'] });
		const extensionB = aLocalExtension('b');
		const extensionC = aLocalExtension('c');

		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionA], EnablementState.EnabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionB], EnablementState.EnabledGlobally))
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionC], EnablementState.EnabledGlobally))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extensionA, extensionB, extensionC]);
				testObject = await aWorkbenchService();

				return testObject.setEnablement(testObject.local[0], EnablementState.DisabledGlobally)
					.then(() => {
						assert.strictEqual(testObject.local[0].enablementState, EnablementState.DisabledGlobally);
						assert.strictEqual(testObject.local[1].enablementState, EnablementState.EnabledGlobally);
					});
			});
	});

	test('test disable extension pack disables the pack', async () => {
		const extensionA = aLocalExtension('a', { extensionPack: ['pub.b'] });
		const extensionB = aLocalExtension('b');
		const extensionC = aLocalExtension('c');

		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionA], EnablementState.EnabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionB], EnablementState.EnabledGlobally))
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionC], EnablementState.EnabledGlobally))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extensionA, extensionB, extensionC]);
				testObject = await aWorkbenchService();

				return testObject.setEnablement(testObject.local[0], EnablementState.DisabledGlobally)
					.then(() => {
						assert.strictEqual(testObject.local[0].enablementState, EnablementState.DisabledGlobally);
						assert.strictEqual(testObject.local[1].enablementState, EnablementState.DisabledGlobally);
					});
			});
	});

	test('test disable extension pack disable all', async () => {
		const extensionA = aLocalExtension('a', { extensionPack: ['pub.b'] });
		const extensionB = aLocalExtension('b');
		const extensionC = aLocalExtension('c');

		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionA], EnablementState.EnabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionB], EnablementState.EnabledGlobally))
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionC], EnablementState.EnabledGlobally))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extensionA, extensionB, extensionC]);
				testObject = await aWorkbenchService();

				return testObject.setEnablement(testObject.local[0], EnablementState.DisabledGlobally)
					.then(() => {
						assert.strictEqual(testObject.local[0].enablementState, EnablementState.DisabledGlobally);
						assert.strictEqual(testObject.local[1].enablementState, EnablementState.DisabledGlobally);
					});
			});
	});

	test('test disable extension fails if extension is a dependent of other', async () => {
		const extensionA = aLocalExtension('a', { extensionDependencies: ['pub.b'] });
		const extensionB = aLocalExtension('b');
		const extensionC = aLocalExtension('c');

		instantiationService.stub(INotificationService, {
			prompt(severity, message, choices, options) {
				options!.onCancel!();
				return null!;
			}
		});
		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionA], EnablementState.EnabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionB], EnablementState.EnabledGlobally))
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionC], EnablementState.EnabledGlobally))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extensionA, extensionB, extensionC]);
				testObject = await aWorkbenchService();
				return testObject.setEnablement(testObject.local[1], EnablementState.DisabledGlobally).then(() => assert.fail('Should fail'), error => assert.ok(true));
			});
	});

	test('test disable extension disables all dependents when chosen to disable all', async () => {
		const extensionA = aLocalExtension('a', { extensionDependencies: ['pub.b'] });
		const extensionB = aLocalExtension('b');
		const extensionC = aLocalExtension('c');

		instantiationService.stub(IDialogService, {
			prompt() {
				return Promise.resolve({ result: true });
			}
		});
		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionA], EnablementState.EnabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionB], EnablementState.EnabledGlobally))
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionC], EnablementState.EnabledGlobally))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extensionA, extensionB, extensionC]);
				testObject = await aWorkbenchService();
				await testObject.setEnablement(testObject.local[1], EnablementState.DisabledGlobally);
				assert.strictEqual(testObject.local[0].enablementState, EnablementState.DisabledGlobally);
				assert.strictEqual(testObject.local[1].enablementState, EnablementState.DisabledGlobally);
			});
	});

	test('test disable extension when extension is part of a pack', async () => {
		const extensionA = aLocalExtension('a', { extensionPack: ['pub.b'] });
		const extensionB = aLocalExtension('b');
		const extensionC = aLocalExtension('c');

		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionA], EnablementState.EnabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionB], EnablementState.EnabledGlobally))
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionC], EnablementState.EnabledGlobally))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extensionA, extensionB, extensionC]);
				testObject = await aWorkbenchService();
				return testObject.setEnablement(testObject.local[1], EnablementState.DisabledGlobally)
					.then(() => {
						assert.strictEqual(testObject.local[1].enablementState, EnablementState.DisabledGlobally);
					});
			});
	});

	test('test disable both dependency and dependent do not promot and do not fail', async () => {
		const extensionA = aLocalExtension('a', { extensionDependencies: ['pub.b'] });
		const extensionB = aLocalExtension('b');
		const extensionC = aLocalExtension('c');

		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionA], EnablementState.EnabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionB], EnablementState.EnabledGlobally))
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionC], EnablementState.EnabledGlobally))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extensionA, extensionB, extensionC]);
				const target = sinon.spy();
				testObject = await aWorkbenchService();

				return testObject.setEnablement([testObject.local[1], testObject.local[0]], EnablementState.DisabledGlobally)
					.then(() => {
						assert.ok(!target.called);
						assert.strictEqual(testObject.local[0].enablementState, EnablementState.DisabledGlobally);
						assert.strictEqual(testObject.local[1].enablementState, EnablementState.DisabledGlobally);
					});
			});
	});

	test('test enable both dependency and dependent do not promot and do not fail', async () => {
		const extensionA = aLocalExtension('a', { extensionDependencies: ['pub.b'] });
		const extensionB = aLocalExtension('b');
		const extensionC = aLocalExtension('c');

		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionA], EnablementState.DisabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionB], EnablementState.DisabledGlobally))
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionC], EnablementState.DisabledGlobally))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extensionA, extensionB, extensionC]);
				const target = sinon.spy();
				testObject = await aWorkbenchService();

				return testObject.setEnablement([testObject.local[1], testObject.local[0]], EnablementState.EnabledGlobally)
					.then(() => {
						assert.ok(!target.called);
						assert.strictEqual(testObject.local[0].enablementState, EnablementState.EnabledGlobally);
						assert.strictEqual(testObject.local[1].enablementState, EnablementState.EnabledGlobally);
					});
			});
	});

	test('test disable extension does not fail if its dependency is a dependent of other but chosen to disable only itself', async () => {
		const extensionA = aLocalExtension('a', { extensionDependencies: ['pub.b'] });
		const extensionB = aLocalExtension('b');
		const extensionC = aLocalExtension('c', { extensionDependencies: ['pub.b'] });

		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionA], EnablementState.EnabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionB], EnablementState.EnabledGlobally))
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionC], EnablementState.EnabledGlobally))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extensionA, extensionB, extensionC]);
				testObject = await aWorkbenchService();

				return testObject.setEnablement(testObject.local[0], EnablementState.DisabledGlobally)
					.then(() => {
						assert.strictEqual(testObject.local[0].enablementState, EnablementState.DisabledGlobally);
					});
			});
	});

	test('test disable extension if its dependency is a dependent of other disabled extension', async () => {
		const extensionA = aLocalExtension('a', { extensionDependencies: ['pub.b'] });
		const extensionB = aLocalExtension('b');
		const extensionC = aLocalExtension('c', { extensionDependencies: ['pub.b'] });

		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionA], EnablementState.EnabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionB], EnablementState.EnabledGlobally))
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionC], EnablementState.DisabledGlobally))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extensionA, extensionB, extensionC]);
				testObject = await aWorkbenchService();

				return testObject.setEnablement(testObject.local[0], EnablementState.DisabledGlobally)
					.then(() => {
						assert.strictEqual(testObject.local[0].enablementState, EnablementState.DisabledGlobally);
					});
			});
	});

	test('test disable extension if its dependencys dependency is itself', async () => {
		const extensionA = aLocalExtension('a', { extensionDependencies: ['pub.b'] });
		const extensionB = aLocalExtension('b', { extensionDependencies: ['pub.a'] });
		const extensionC = aLocalExtension('c');

		instantiationService.stub(INotificationService, {
			prompt(severity, message, choices, options) {
				options!.onCancel!();
				return null!;
			}
		});
		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionA], EnablementState.EnabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionB], EnablementState.EnabledGlobally))
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionC], EnablementState.EnabledGlobally))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extensionA, extensionB, extensionC]);
				testObject = await aWorkbenchService();

				return testObject.setEnablement(testObject.local[0], EnablementState.DisabledGlobally)
					.then(() => assert.fail('An extension with dependent should not be disabled'), () => null);
			});
	});

	test('test disable extension if its dependency is dependent and is disabled', async () => {
		const extensionA = aLocalExtension('a', { extensionDependencies: ['pub.b'] });
		const extensionB = aLocalExtension('b');
		const extensionC = aLocalExtension('c', { extensionDependencies: ['pub.b'] });

		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionA], EnablementState.EnabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionB], EnablementState.DisabledGlobally))
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionC], EnablementState.EnabledGlobally))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extensionA, extensionB, extensionC]);

				testObject = await aWorkbenchService();

				return testObject.setEnablement(testObject.local[0], EnablementState.DisabledGlobally)
					.then(() => assert.strictEqual(testObject.local[0].enablementState, EnablementState.DisabledGlobally));
			});
	});

	test('test disable extension with cyclic dependencies', async () => {
		const extensionA = aLocalExtension('a', { extensionDependencies: ['pub.b'] });
		const extensionB = aLocalExtension('b', { extensionDependencies: ['pub.c'] });
		const extensionC = aLocalExtension('c', { extensionDependencies: ['pub.a'] });

		instantiationService.stub(INotificationService, {
			prompt(severity, message, choices, options) {
				options!.onCancel!();
				return null!;
			}
		});
		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionA], EnablementState.EnabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionB], EnablementState.EnabledGlobally))
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionC], EnablementState.EnabledGlobally))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extensionA, extensionB, extensionC]);
				testObject = await aWorkbenchService();
				return testObject.setEnablement(testObject.local[0], EnablementState.DisabledGlobally)
					.then(() => assert.fail('An extension with dependent should not be disabled'), () => null);
			});
	});

	function stubExtensionRestart(running: IExtensionDescription[] = [], veto = false) {
		let stopped = false;
		const stop = sinon.stub<[string, boolean?], Promise<boolean>>().callsFake(async () => {
			stopped = !veto;
			return stopped;
		});
		const start = sinon.stub<Parameters<IExtensionService['startExtensionHosts']>, Promise<void>>().resolves();
		instantiationService.stub(IExtensionService, {
			onDidChangeExtensions: Event.None,
			extensions: running,
			canAddExtension: () => stopped,
			canRemoveExtension: () => stopped,
			whenInstalledExtensionsRegistered: async () => true,
			stopExtensionHosts: stop,
			startExtensionHosts: start,
		});
		return { stop, start };
	}

	test('restart extensions keeps the current hosts when inventory queries fail', async () => {
		stubConfiguration(false, false);
		const healthy = aLocalExtension('healthy');
		const error = new Error('inventory query failed');
		const { stop, start } = stubExtensionRestart([toExtensionDescription(healthy)]);
		instantiationService.stub(IExtensionManagementService, 'getInstalled', async () => { throw error; });
		testObject = disposableStore.add(instantiationService.createInstance(ExtensionsWorkbenchService));
		await testObject.whenInitialized;

		await assert.rejects(testObject.restartExtensions(), err => err === error);
		assert.deepStrictEqual({ stop: stop.callCount, start: start.callCount }, { stop: 0, start: 0 });
	});

	test('restart extensions retries a failed initial inventory before reconciling running extensions', async () => {
		stubConfiguration(false, false);
		const installed = aLocalExtension('a', { version: '2.0.0' }, { location: URI.file('/extensions/pub.a-2.0.0') });
		const running = toExtensionDescription(aLocalExtension('a', { version: '1.0.0' }, { location: URI.file('/extensions/pub.a-1.0.0') }));
		const healthy = aLocalExtension('healthy');
		const getInstalled = sinon.stub<[], Promise<ILocalExtension[]>>().resolves([installed, healthy]);
		getInstalled.onFirstCall().rejects(new Error('initial inventory query failed'));
		const { stop, start } = stubExtensionRestart([running, toExtensionDescription(healthy)]);
		instantiationService.stub(IExtensionManagementService, 'getInstalled', getInstalled);
		testObject = disposableStore.add(instantiationService.createInstance(ExtensionsWorkbenchService));
		await testObject.whenInitialized;

		await testObject.restartExtensions();

		assert.deepStrictEqual({
			queries: getInstalled.callCount,
			updates: start.firstCall.args[0],
			stoppedFirst: stop.calledBefore(start),
		}, { queries: 2, updates: { toAdd: [installed], toRemove: [running.identifier.value] }, stoppedFirst: true });
	});

	test('restart extensions removes an uninstalled extension after a successful empty inventory query', async () => {
		const running = toExtensionDescription(aLocalExtension('removed'));
		const { start } = stubExtensionRestart([running]);
		testObject = await aWorkbenchService();

		await testObject.restartExtensions();

		assert.deepStrictEqual(start.firstCall.args[0], { toAdd: [], toRemove: [running.identifier.value] });
	});

	test('restart extensions waits for the initial inventory before reconciling running extensions', async () => {
		const installed = aLocalExtension('a', { version: '2.0.0' }, { location: URI.file('/extensions/pub.a-2.0.0') });
		const running = toExtensionDescription(aLocalExtension('a', { version: '1.0.0' }, { location: URI.file('/extensions/pub.a-1.0.0') }));
		const healthy = aLocalExtension('healthy');
		const inventory = new DeferredPromise<ILocalExtension[]>();
		const inventoryRequested = new DeferredPromise<void>();
		const { stop, start } = stubExtensionRestart([running, toExtensionDescription(healthy)]);
		instantiationService.stub(IExtensionManagementService, 'getInstalled', async () => {
			await inventoryRequested.complete();
			return [...await inventory.p];
		});
		testObject = disposableStore.add(instantiationService.createInstance(ExtensionsWorkbenchService));
		await inventoryRequested.p;

		const pending = testObject.restartExtensions('Changing workspace folders');
		const beforeInventoryLoaded = { stop: stop.callCount, start: start.callCount };
		await inventory.complete([installed, healthy]);
		await pending;
		await testObject.whenInitialized;

		assert.deepStrictEqual({
			beforeInventoryLoaded,
			stop: stop.callCount,
			start: start.callCount,
			updates: start.firstCall.args[0],
		}, {
			beforeInventoryLoaded: { stop: 0, start: 0 },
			stop: 1,
			start: 1,
			updates: { toAdd: [installed], toRemove: [running.identifier.value] },
		});
	});

	test('restart extensions captures the installed update before stopping the active version', async () => {
		const installed = aLocalExtension('a', { version: '2.0.0' }, { location: URI.file('/extensions/pub.a-2.0.0') });
		const running = toExtensionDescription(aLocalExtension('a', { version: '1.0.0' }, { location: URI.file('/extensions/pub.a-1.0.0') }));
		const { stop, start } = stubExtensionRestart([running]);
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [installed]);
		testObject = await aWorkbenchService();

		await testObject.restartExtensions('Changing workspace folders');

		assert.deepStrictEqual({
			stop: stop.firstCall.args,
			updates: start.firstCall.args[0],
			stoppedFirst: stop.calledBefore(start),
		}, { stop: ['Changing workspace folders', false], updates: { toAdd: [installed], toRemove: [running.identifier.value] }, stoppedFirst: true });
	});

	test('restart extensions restarts without pending changes while updateRunningExtensions remains a no-op', async () => {
		const { stop, start } = stubExtensionRestart();
		testObject = await aWorkbenchService();
		await testObject.updateRunningExtensions();
		const updateOnly = { stop: stop.callCount, start: start.callCount };
		await testObject.restartExtensions();
		assert.deepStrictEqual({ updateOnly, stop: stop.callCount, start: start.callCount, updates: start.firstCall.args[0] }, {
			updateOnly: { stop: 0, start: 0 }, stop: 1, start: 1, updates: { toAdd: [], toRemove: [] }
		});
	});

	test('restart extensions respects a stop veto', async () => {
		const { stop, start } = stubExtensionRestart([], true);
		testObject = await aWorkbenchService();
		await testObject.restartExtensions();
		assert.deepStrictEqual({ stop: stop.callCount, start: start.callCount }, { stop: 1, start: 0 });
	});

	test('restart extensions removes a disabled running extension without adding it back', async () => {
		const installed = aLocalExtension('a');
		const running = toExtensionDescription(installed);
		const { start } = stubExtensionRestart([running]);
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [installed]);
		testObject = await aWorkbenchService();
		await testObject.setEnablement(testObject.local[0], EnablementState.DisabledGlobally);
		await testObject.restartExtensions();
		assert.deepStrictEqual(start.firstCall.args[0], { toAdd: [], toRemove: [running.identifier.value] });
	});

	test('test reload prompt when disabling running extension', async () => {
		const localExtension = aLocalExtension('my_extension', {}, { identifier: { id: 'my_publisher.my_extension' } });
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [localExtension]);

		// Mock a running extension (not under development)
		const runningExtension = {
			identifier: new ExtensionIdentifier('my_publisher.my_extension'),
			name: 'my_extension',
			publisher: 'my_publisher',
			version: '1.0.0',
			engines: { vscode: '*' },
			extensionLocation: localExtension.location,
			isBuiltin: false,
			isUserBuiltin: false,
			isUnderDevelopment: false,
			targetPlatform: getTargetPlatform(platform, arch),
			preRelease: false
		};
		instantiationService.stub(IExtensionService, {
			onDidChangeExtensions: Event.None,
			extensions: [runningExtension],
			canAddExtension() { return false; },
			canRemoveExtension() { return false; },
			async whenInstalledExtensionsRegistered() { return true; }
		});

		testObject = await aWorkbenchService();
		const extension = testObject.local[0];

		// Extension should require reload action when disabling
		await testObject.setEnablement(extension, EnablementState.DisabledGlobally);
		assert.strictEqual(extension.runtimeState?.action, ExtensionRuntimeActionType.RestartExtensions);
	});

	test('test no reload prompt when disabling extension under development', async () => {
		const localExtension = aLocalExtension('my_extension', {}, { identifier: { id: 'my_publisher.my_extension' } });
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [localExtension]);

		// Mock a running extension under development
		const runningExtension = {
			identifier: new ExtensionIdentifier('my_publisher.my_extension'),
			name: 'my_extension',
			publisher: 'my_publisher',
			version: '1.0.0',
			engines: { vscode: '*' },
			extensionLocation: localExtension.location,
			isBuiltin: false,
			isUserBuiltin: false,
			isUnderDevelopment: true,
			targetPlatform: getTargetPlatform(platform, arch),
			preRelease: false
		};
		instantiationService.stub(IExtensionService, {
			onDidChangeExtensions: Event.None,
			extensions: [runningExtension],
			canAddExtension() { return false; },
			canRemoveExtension() { return false; },
			async whenInstalledExtensionsRegistered() { return true; }
		});

		testObject = await aWorkbenchService();
		const extension = testObject.local[0];

		// Extension should have no reload action required when disabling
		await testObject.setEnablement(extension, EnablementState.DisabledGlobally);
		assert.strictEqual(extension.runtimeState, undefined);
	});

	test('test enable extension with dependencies enable all', async () => {
		const extensionA = aLocalExtension('a', { extensionDependencies: ['pub.b'] });
		const extensionB = aLocalExtension('b');
		const extensionC = aLocalExtension('c');

		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionA], EnablementState.DisabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionB], EnablementState.DisabledGlobally))
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionC], EnablementState.DisabledGlobally))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extensionA, extensionB, extensionC]);
				testObject = await aWorkbenchService();

				return testObject.setEnablement(testObject.local[0], EnablementState.EnabledGlobally)
					.then(() => {
						assert.strictEqual(testObject.local[0].enablementState, EnablementState.EnabledGlobally);
						assert.strictEqual(testObject.local[1].enablementState, EnablementState.EnabledGlobally);
					});
			});
	});

	test('test enable extension with dependencies does not prompt if dependency is enabled already', async () => {
		const extensionA = aLocalExtension('a', { extensionDependencies: ['pub.b'] });
		const extensionB = aLocalExtension('b');
		const extensionC = aLocalExtension('c');

		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionA], EnablementState.DisabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionB], EnablementState.EnabledGlobally))
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionC], EnablementState.DisabledGlobally))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extensionA, extensionB, extensionC]);
				const target = sinon.spy();
				testObject = await aWorkbenchService();

				return testObject.setEnablement(testObject.local[0], EnablementState.EnabledGlobally)
					.then(() => {
						assert.ok(!target.called);
						assert.strictEqual(testObject.local[0].enablementState, EnablementState.EnabledGlobally);
					});
			});
	});

	test('test enable extension with dependency does not prompt if both are enabled', async () => {
		const extensionA = aLocalExtension('a', { extensionDependencies: ['pub.b'] });
		const extensionB = aLocalExtension('b');
		const extensionC = aLocalExtension('c');

		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionA], EnablementState.DisabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionB], EnablementState.DisabledGlobally))
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionC], EnablementState.DisabledGlobally))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extensionA, extensionB, extensionC]);
				const target = sinon.spy();
				testObject = await aWorkbenchService();

				return testObject.setEnablement([testObject.local[1], testObject.local[0]], EnablementState.EnabledGlobally)
					.then(() => {
						assert.ok(!target.called);
						assert.strictEqual(testObject.local[0].enablementState, EnablementState.EnabledGlobally);
						assert.strictEqual(testObject.local[1].enablementState, EnablementState.EnabledGlobally);
					});
			});
	});

	test('test enable extension with cyclic dependencies', async () => {
		const extensionA = aLocalExtension('a', { extensionDependencies: ['pub.b'] });
		const extensionB = aLocalExtension('b', { extensionDependencies: ['pub.c'] });
		const extensionC = aLocalExtension('c', { extensionDependencies: ['pub.a'] });

		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionA], EnablementState.DisabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionB], EnablementState.DisabledGlobally))
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([extensionC], EnablementState.DisabledGlobally))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extensionA, extensionB, extensionC]);

				testObject = await aWorkbenchService();

				return testObject.setEnablement(testObject.local[0], EnablementState.EnabledGlobally)
					.then(() => {
						assert.strictEqual(testObject.local[0].enablementState, EnablementState.EnabledGlobally);
						assert.strictEqual(testObject.local[1].enablementState, EnablementState.EnabledGlobally);
						assert.strictEqual(testObject.local[2].enablementState, EnablementState.EnabledGlobally);
					});
			});
	});

	test('test change event is fired when disablement flags are changed', async () => {
		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([aLocalExtension('c')], EnablementState.DisabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([aLocalExtension('b')], EnablementState.DisabledWorkspace))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [aLocalExtension('a')]);
				testObject = await aWorkbenchService();
				const target = sinon.spy();
				disposableStore.add(testObject.onChange(target));

				return testObject.setEnablement(testObject.local[0], EnablementState.DisabledGlobally)
					.then(() => assert.ok(target.calledOnce));
			});
	});

	test('test change event is fired when disablement flags are changed from outside', async () => {
		const localExtension = aLocalExtension('a');
		return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([aLocalExtension('c')], EnablementState.DisabledGlobally)
			.then(() => instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([aLocalExtension('b')], EnablementState.DisabledWorkspace))
			.then(async () => {
				instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [localExtension]);
				testObject = await aWorkbenchService();
				const target = sinon.spy();
				disposableStore.add(testObject.onChange(target));

				return instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([localExtension], EnablementState.DisabledGlobally)
					.then(() => assert.ok(target.calledOnce));
			});
	});

	test('test updating an extension does not re-eanbles it when disabled globally', async () => {
		testObject = await aWorkbenchService();
		const local = aLocalExtension('pub.a');
		await instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([local], EnablementState.DisabledGlobally);
		didInstallEvent.fire([{ local, identifier: local.identifier, operation: InstallOperation.Update, profileLocation: null! }]);
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		const actual = await testObject.queryLocal();
		assert.strictEqual(actual[0].enablementState, EnablementState.DisabledGlobally);
	});

	test('test updating an extension does not re-eanbles it when workspace disabled', async () => {
		testObject = await aWorkbenchService();
		const local = aLocalExtension('pub.a');
		await instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([local], EnablementState.DisabledWorkspace);
		didInstallEvent.fire([{ local, identifier: local.identifier, operation: InstallOperation.Update, profileLocation: null! }]);
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		const actual = await testObject.queryLocal();
		assert.strictEqual(actual[0].enablementState, EnablementState.DisabledWorkspace);
	});

	test('test user extension is preferred when the same extension exists as system and user extension', async () => {
		testObject = await aWorkbenchService();
		const userExtension = aLocalExtension('pub.a');
		const systemExtension = aLocalExtension('pub.a', {}, { type: ExtensionType.System });
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [systemExtension, userExtension]);

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, userExtension);
	});

	test('test user extension is disabled when the same extension exists as system and user extension and system extension is disabled', async () => {
		testObject = await aWorkbenchService();
		const systemExtension = aLocalExtension('pub.a', {}, { type: ExtensionType.System });
		await instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([systemExtension], EnablementState.DisabledGlobally);
		const userExtension = aLocalExtension('pub.a');
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [systemExtension, userExtension]);

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, userExtension);
		assert.strictEqual(actual[0].enablementState, EnablementState.DisabledGlobally);
	});

	test('Test local ui extension is chosen if it exists only in local server', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['ui'];
		const localExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService([localExtension]), createExtensionManagementService([]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, localExtension);
	});

	test('Test local workspace extension is chosen if it exists only in local server', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['workspace'];
		const localExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService([localExtension]), createExtensionManagementService([]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, localExtension);
	});

	test('Test local web extension is chosen if it exists only in local server', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['web'];
		const localExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService([localExtension]), createExtensionManagementService([]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, localExtension);
	});

	test('Test local ui,workspace extension is chosen if it exists only in local server', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['ui', 'workspace'];
		const localExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService([localExtension]), createExtensionManagementService([]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, localExtension);
	});

	test('Test local workspace,ui extension is chosen if it exists only in local server', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['workspace', 'ui'];
		const localExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService([localExtension]), createExtensionManagementService([]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, localExtension);
	});

	test('Test local ui,workspace,web extension is chosen if it exists only in local server', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['ui', 'workspace', 'web'];
		const localExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService([localExtension]), createExtensionManagementService([]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, localExtension);
	});

	test('Test local ui,web,workspace extension is chosen if it exists only in local server', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['ui', 'web', 'workspace'];
		const localExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService([localExtension]), createExtensionManagementService([]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, localExtension);
	});

	test('Test local web,ui,workspace extension is chosen if it exists only in local server', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['web', 'ui', 'workspace'];
		const localExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService([localExtension]), createExtensionManagementService([]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, localExtension);
	});

	test('Test local web,workspace,ui extension is chosen if it exists only in local server', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['web', 'workspace', 'ui'];
		const localExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService([localExtension]), createExtensionManagementService([]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, localExtension);
	});

	test('Test local workspace,web,ui extension is chosen if it exists only in local server', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['workspace', 'web', 'ui'];
		const localExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService([localExtension]), createExtensionManagementService([]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, localExtension);
	});

	test('Test local workspace,ui,web extension is chosen if it exists only in local server', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['workspace', 'ui', 'web'];
		const localExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService([localExtension]), createExtensionManagementService([]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, localExtension);
	});

	test('Test local UI extension is chosen if it exists in both servers', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['ui'];
		const localExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`) });
		const remoteExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`).with({ scheme: Schemas.vscodeRemote }) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService([localExtension]), createExtensionManagementService([remoteExtension]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, localExtension);
	});

	test('Test local ui,workspace extension is chosen if it exists in both servers', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['ui', 'workspace'];
		const localExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`) });
		const remoteExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`).with({ scheme: Schemas.vscodeRemote }) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService([localExtension]), createExtensionManagementService([remoteExtension]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, localExtension);
	});

	test('Test remote workspace extension is chosen if it exists in remote server', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['workspace'];
		const remoteExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`).with({ scheme: Schemas.vscodeRemote }) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService(), createExtensionManagementService([remoteExtension]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, remoteExtension);
	});

	test('Test remote workspace extension is chosen if it exists in both servers', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['workspace'];
		const localExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`) });
		const remoteExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`).with({ scheme: Schemas.vscodeRemote }) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService([localExtension]), createExtensionManagementService([remoteExtension]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, remoteExtension);
	});

	test('Test remote workspace extension is chosen if it exists in both servers and local is disabled', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['workspace'];
		const localExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`) });
		const remoteExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`).with({ scheme: Schemas.vscodeRemote }) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService([localExtension]), createExtensionManagementService([remoteExtension]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		await instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([remoteExtension], EnablementState.DisabledGlobally);
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, remoteExtension);
		assert.strictEqual(actual[0].enablementState, EnablementState.DisabledGlobally);
	});

	test('Test remote workspace extension is chosen if it exists in both servers and remote is disabled in workspace', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['workspace'];
		const localExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`) });
		const remoteExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`).with({ scheme: Schemas.vscodeRemote }) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService([localExtension]), createExtensionManagementService([remoteExtension]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		await instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([remoteExtension], EnablementState.DisabledWorkspace);
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, remoteExtension);
		assert.strictEqual(actual[0].enablementState, EnablementState.DisabledWorkspace);
	});

	test('Test local ui, workspace extension is chosen if it exists in both servers and local is disabled', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['ui', 'workspace'];
		const localExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`) });
		const remoteExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`).with({ scheme: Schemas.vscodeRemote }) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService([localExtension]), createExtensionManagementService([remoteExtension]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		await instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([localExtension], EnablementState.DisabledGlobally);
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, localExtension);
		assert.strictEqual(actual[0].enablementState, EnablementState.DisabledGlobally);
	});

	test('Test local ui, workspace extension is chosen if it exists in both servers and local is disabled in workspace', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['ui', 'workspace'];
		const localExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`) });
		const remoteExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`).with({ scheme: Schemas.vscodeRemote }) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService([localExtension]), createExtensionManagementService([remoteExtension]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		await instantiationService.get(IWorkbenchExtensionEnablementService).setEnablement([localExtension], EnablementState.DisabledWorkspace);
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, localExtension);
		assert.strictEqual(actual[0].enablementState, EnablementState.DisabledWorkspace);
	});

	test('Test local web extension is chosen if it exists in both servers', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['web'];
		const localExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`) });
		const remoteExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`).with({ scheme: Schemas.vscodeRemote }) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService([localExtension]), createExtensionManagementService([remoteExtension]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, localExtension);
	});

	test('Test remote web extension is chosen if it exists only in remote', async () => {
		// multi server setup
		const extensionKind: ExtensionKind[] = ['web'];
		const remoteExtension = aLocalExtension('a', { extensionKind }, { location: URI.file(`pub.a`).with({ scheme: Schemas.vscodeRemote }) });

		const extensionManagementServerService = aMultiExtensionManagementServerService(instantiationService, createExtensionManagementService([]), createExtensionManagementService([remoteExtension]));
		instantiationService.stub(IExtensionManagementServerService, extensionManagementServerService);
		instantiationService.stub(IWorkbenchExtensionEnablementService, disposableStore.add(new TestExtensionEnablementService(instantiationService)));
		testObject = await aWorkbenchService();

		const actual = await testObject.queryLocal();

		assert.strictEqual(actual.length, 1);
		assert.strictEqual(actual[0].local, remoteExtension);
	});

	test('Test disable autoupdate for extension when auto update is enabled for all', async () => {
		const extension1 = aLocalExtension('a');
		const extension2 = aLocalExtension('b');
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extension1, extension2]);
		instantiationService.stub(IExtensionManagementService, 'updateMetadata', (local: Mutable<ILocalExtension>, metadata: Partial<Metadata>) => {
			local.pinned = !!metadata.pinned;
			return local;
		});
		testObject = await aWorkbenchService();

		assert.strictEqual(testObject.local[0].local?.pinned, undefined);
		assert.strictEqual(testObject.local[1].local?.pinned, undefined);

		await testObject.updateAutoUpdateEnablementFor(testObject.local[0], false);

		assert.strictEqual(testObject.local[0].local?.pinned, undefined);
		assert.strictEqual(testObject.local[1].local?.pinned, undefined);

		assert.deepStrictEqual(testObject.getEnabledAutoUpdateExtensions(), []);
		assert.deepStrictEqual(testObject.getDisabledAutoUpdateExtensions(), ['pub.a']);
	});

	test('Test disable autoupdate for extension when auto update is enabled for enabled extensions', async () => {
		stubConfiguration('onlyEnabledExtensions');

		const extension1 = aLocalExtension('a');
		const extension2 = aLocalExtension('b');
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extension1, extension2]);
		instantiationService.stub(IExtensionManagementService, 'updateMetadata', (local: Mutable<ILocalExtension>, metadata: Partial<Metadata>) => {
			local.pinned = !!metadata.pinned;
			return local;
		});
		testObject = await aWorkbenchService();

		assert.strictEqual(testObject.local[0].local?.pinned, undefined);
		assert.strictEqual(testObject.local[1].local?.pinned, undefined);

		await testObject.updateAutoUpdateEnablementFor(testObject.local[0], false);

		assert.strictEqual(testObject.local[0].local?.pinned, undefined);
		assert.strictEqual(testObject.local[1].local?.pinned, undefined);

		assert.deepStrictEqual(testObject.getEnabledAutoUpdateExtensions(), []);
		assert.deepStrictEqual(testObject.getDisabledAutoUpdateExtensions(), ['pub.a']);
	});

	test('Test enable autoupdate for extension when auto update is enabled for all', async () => {
		const extension1 = aLocalExtension('a');
		const extension2 = aLocalExtension('b');
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extension1, extension2]);
		instantiationService.stub(IExtensionManagementService, 'updateMetadata', (local: Mutable<ILocalExtension>, metadata: Partial<Metadata>) => {
			local.pinned = !!metadata.pinned;
			return local;
		});
		testObject = await aWorkbenchService();

		assert.strictEqual(testObject.local[0].local?.pinned, undefined);
		assert.strictEqual(testObject.local[1].local?.pinned, undefined);

		await testObject.updateAutoUpdateEnablementFor(testObject.local[0], false);
		await testObject.updateAutoUpdateEnablementFor(testObject.local[0], true);

		assert.strictEqual(testObject.local[0].local?.pinned, undefined);
		assert.strictEqual(testObject.local[1].local?.pinned, undefined);

		assert.deepStrictEqual(testObject.getEnabledAutoUpdateExtensions(), []);
		assert.deepStrictEqual(testObject.getDisabledAutoUpdateExtensions(), []);
	});

	test('Test enable autoupdate for pinned extension when auto update is enabled', async () => {
		const extension1 = aLocalExtension('a', undefined, { pinned: true });
		const extension2 = aLocalExtension('b');
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extension1, extension2]);
		instantiationService.stub(IExtensionManagementService, 'updateMetadata', (local: Mutable<ILocalExtension>, metadata: Partial<Metadata>) => {
			local.pinned = !!metadata.pinned;
			return local;
		});
		testObject = await aWorkbenchService();

		assert.strictEqual(testObject.local[0].local?.pinned, true);
		assert.strictEqual(testObject.local[1].local?.pinned, undefined);

		await testObject.updateAutoUpdateEnablementFor(testObject.local[0], true);

		assert.strictEqual(testObject.local[0].local?.pinned, false);
		assert.strictEqual(testObject.local[1].local?.pinned, undefined);

		assert.deepStrictEqual(testObject.getEnabledAutoUpdateExtensions(), []);
		assert.deepStrictEqual(testObject.getDisabledAutoUpdateExtensions(), []);
	});

	test('Test updateAutoUpdateEnablementFor throws error when auto update is disabled', async () => {
		stubConfiguration(false);

		const extension1 = aLocalExtension('a');
		const extension2 = aLocalExtension('b');
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extension1, extension2]);
		testObject = await aWorkbenchService();

		try {
			await testObject.updateAutoUpdateEnablementFor(testObject.local[0], true);
			assert.fail('error expected');
		} catch (error) {
			// expected
		}
	});

	test('Test updateAutoUpdateEnablementFor throws error for publisher when auto update is enabled', async () => {
		const extension1 = aLocalExtension('a');
		const extension2 = aLocalExtension('b');
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extension1, extension2]);
		testObject = await aWorkbenchService();

		try {
			await testObject.updateAutoUpdateEnablementFor(testObject.local[0].publisher, true);
			assert.fail('error expected');
		} catch (error) {
			// expected
		}
	});

	test('Test enable autoupdate for extension when auto update is disabled', async () => {
		stubConfiguration(false);

		const extension1 = aLocalExtension('a', undefined, { pinned: true });
		const extension2 = aLocalExtension('b', undefined, { pinned: true });
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extension1, extension2]);
		instantiationService.stub(IExtensionManagementService, 'updateMetadata', (local: Mutable<ILocalExtension>, metadata: Partial<Metadata>) => {
			local.pinned = !!metadata.pinned;
			return local;
		});
		testObject = await aWorkbenchService();

		assert.strictEqual(testObject.local[0].local?.pinned, true);
		assert.strictEqual(testObject.local[1].local?.pinned, true);

		await testObject.updateAutoUpdateEnablementFor(testObject.local[0], true);

		assert.strictEqual(testObject.local[0].local?.pinned, true);
		assert.strictEqual(testObject.local[1].local?.pinned, true);

		assert.deepStrictEqual(testObject.getEnabledAutoUpdateExtensions(), ['pub.a']);
		assert.deepStrictEqual(testObject.getDisabledAutoUpdateExtensions(), []);
	});

	test('Test reset autoupdate extensions state when auto update is disabled', async () => {
		instantiationService.stub(IDialogService, {
			confirm: () => Promise.resolve({ confirmed: true })
		});

		const extension1 = aLocalExtension('a', undefined, { pinned: true });
		const extension2 = aLocalExtension('b', undefined, { pinned: true });
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extension1, extension2]);
		instantiationService.stub(IExtensionManagementService, 'updateMetadata', (local: Mutable<ILocalExtension>, metadata: Partial<Metadata>) => {
			local.pinned = !!metadata.pinned;
			return local;
		});
		testObject = await aWorkbenchService();

		await testObject.updateAutoUpdateEnablementFor(testObject.local[0], false);

		assert.deepStrictEqual(testObject.getEnabledAutoUpdateExtensions(), []);
		assert.deepStrictEqual(testObject.getDisabledAutoUpdateExtensions(), ['pub.a']);

		await testObject.updateAutoUpdateForAllExtensions(false);

		assert.deepStrictEqual(testObject.getEnabledAutoUpdateExtensions(), []);
		assert.deepStrictEqual(testObject.getDisabledAutoUpdateExtensions(), []);
	});

	test('Test reset autoupdate extensions state when auto update is enabled', async () => {
		stubConfiguration(false);
		instantiationService.stub(IDialogService, {
			confirm: () => Promise.resolve({ confirmed: true })
		});

		const extension1 = aLocalExtension('a', undefined, { pinned: true });
		const extension2 = aLocalExtension('b', undefined, { pinned: true });
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [extension1, extension2]);
		instantiationService.stub(IExtensionManagementService, 'updateMetadata', (local: Mutable<ILocalExtension>, metadata: Partial<Metadata>) => {
			local.pinned = !!metadata.pinned;
			return local;
		});
		testObject = await aWorkbenchService();

		await testObject.updateAutoUpdateEnablementFor(testObject.local[0], true);

		assert.deepStrictEqual(testObject.getEnabledAutoUpdateExtensions(), ['pub.a']);
		assert.deepStrictEqual(testObject.getDisabledAutoUpdateExtensions(), []);

		await testObject.updateAutoUpdateForAllExtensions(true);

		assert.deepStrictEqual(testObject.getEnabledAutoUpdateExtensions(), []);
		assert.deepStrictEqual(testObject.getDisabledAutoUpdateExtensions(), []);
	});

	async function aWorkbenchService(): Promise<ExtensionsWorkbenchService> {
		const workbenchService: ExtensionsWorkbenchService = disposableStore.add(instantiationService.createInstance(ExtensionsWorkbenchService));
		await workbenchService.queryLocal();
		return workbenchService;
	}

	async function anOutdatedExtensionWorkbenchService(lastUpdated: number | undefined, isSigned: boolean = true): Promise<ExtensionsWorkbenchService> {
		const local = aLocalExtension('a', { version: '1.0.1' });
		const gallery = aGalleryExtension(local.manifest.name, { identifier: local.identifier, version: '1.0.2', lastUpdated, isSigned });
		instantiationService.stubPromise(IExtensionManagementService, 'getInstalled', [local]);
		instantiationService.stubPromise(IExtensionGalleryService, 'query', aPage(gallery));
		instantiationService.stubPromise(IExtensionGalleryService, 'getCompatibleExtension', gallery);
		instantiationService.stubPromise(IExtensionGalleryService, 'getExtensions', [gallery]);
		const workbenchService = await aWorkbenchService();
		await workbenchService.checkForUpdates();
		return workbenchService;
	}

	function stubConfiguration(autoUpdateValue?: any, autoCheckUpdatesValue?: any): void {
		const values: any = {
			[MarketplaceDeprecationConfigKey]: true,
			[AutoUpdateConfigurationKey]: autoUpdateValue ?? true,
			[AutoUpdateDelayConfigurationKey]: 2,
			[AutoCheckUpdatesConfigurationKey]: autoCheckUpdatesValue ?? true
		};
		const emitter = disposableStore.add(new Emitter<IConfigurationChangeEvent>());
		instantiationService.stub(IConfigurationService, {
			onDidChangeConfiguration: emitter.event,
			getValue: (key?: any) => {
				return key ? values[key] : undefined;
			},
			updateValue: async (key: string, value: any) => {
				values[key] = value;
				emitter.fire({
					affectedKeys: new Set([key]),
					source: ConfigurationTarget.USER,
					change: { keys: [], overrides: [] },
					affectsConfiguration(configuration, overrides) {
						return configuration === key;
					},
				});
			},
			inspect: (key: string) => {
				return {};
			}
		});
	}

	function aLocalExtension(name: string = 'someext', manifest: any = {}, properties: any = {}): ILocalExtension {
		manifest = { name, publisher: 'pub', version: '1.0.0', ...manifest };
		properties = {
			type: ExtensionType.User,
			location: URI.file(`pub.${name}`),
			identifier: { id: getGalleryExtensionId(manifest.publisher, manifest.name) },
			...properties,
			isValid: properties.isValid ?? true,
		};
		return <ILocalExtension>Object.create({ manifest, ...properties });
	}

	const noAssets: IGalleryExtensionAssets = {
		changelog: null,
		download: null!,
		icon: null!,
		license: null,
		manifest: null,
		readme: null,
		repository: null,
		signature: null,
		coreTranslations: []
	};

	function aGalleryExtension(name: string, properties: any = {}, galleryExtensionProperties: any = {}, assets: IGalleryExtensionAssets = noAssets): IGalleryExtension {
		const targetPlatform = getTargetPlatform(platform, arch);
		const galleryExtension = <IGalleryExtension>Object.create({ name, publisher: 'pub', version: '1.0.0', allTargetPlatforms: [targetPlatform], properties: {}, assets: {}, isSigned: true, ...properties });
		galleryExtension.properties = { ...galleryExtension.properties, dependencies: [], targetPlatform, ...galleryExtensionProperties };
		galleryExtension.assets = { ...galleryExtension.assets, ...assets };
		galleryExtension.identifier = { id: getGalleryExtensionId(galleryExtension.publisher, galleryExtension.name), uuid: generateUuid() };
		return <IGalleryExtension>galleryExtension;
	}

	function aPage<T>(...objects: T[]): IPager<T> {
		return { firstPage: objects, total: objects.length, pageSize: objects.length, getPage: () => null! };
	}

	function aMultiExtensionManagementServerService(instantiationService: TestInstantiationService, localExtensionManagementService?: IProfileAwareExtensionManagementService, remoteExtensionManagementService?: IProfileAwareExtensionManagementService): IExtensionManagementServerService {
		const localExtensionManagementServer: IExtensionManagementServer = {
			id: 'vscode-local',
			label: 'local',
			extensionManagementService: localExtensionManagementService || createExtensionManagementService(),
		};
		const remoteExtensionManagementServer: IExtensionManagementServer = {
			id: 'vscode-remote',
			label: 'remote',
			extensionManagementService: remoteExtensionManagementService || createExtensionManagementService(),
		};
		return anExtensionManagementServerService(localExtensionManagementServer, remoteExtensionManagementServer, null);
	}

	function createExtensionManagementService(installed: ILocalExtension[] = []): IProfileAwareExtensionManagementService {
		return <IProfileAwareExtensionManagementService>{
			onInstallExtension: Event.None,
			onDidInstallExtensions: Event.None,
			onUninstallExtension: Event.None,
			onDidUninstallExtension: Event.None,
			onDidChangeProfile: Event.None,
			onDidUpdateExtensionMetadata: Event.None,
			onProfileAwareDidInstallExtensions: Event.None,
			getInstalled: () => Promise.resolve<ILocalExtension[]>(installed),
			installFromGallery: (extension: IGalleryExtension) => Promise.reject(new Error('not supported')),
			updateMetadata: async (local: Mutable<ILocalExtension>, metadata: Partial<Metadata>, profileLocation: URI) => {
				local.identifier.uuid = metadata.id;
				local.publisherDisplayName = metadata.publisherDisplayName!;
				local.publisherId = metadata.publisherId!;
				return local;
			},
			getTargetPlatform: async () => getTargetPlatform(platform, arch),
			async getExtensionsControlManifest() { return <IExtensionsControlManifest>{ malicious: [], deprecated: {}, search: [], publisherMapping: {} }; },
			async resetPinnedStateForAllUserExtensions(pinned: boolean) { }
		};
	}
});

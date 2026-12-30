/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import Severity from '../../../../../base/common/severity.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestDialogService } from '../../../../../platform/dialogs/test/common/testDialogService.js';
import { ExtensionKind, IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { ExtensionIdentifier, IExtension, IExtensionDescription } from '../../../../../platform/extensions/common/extensions.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { TestInstantiationService, createServices } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import product from '../../../../../platform/product/common/product.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { RemoteAuthorityResolverService } from '../../../../../platform/remote/browser/remoteAuthorityResolverService.js';
import { IRemoteAuthorityResolverService, RemoteAuthorityResolverError, RemoteAuthorityResolverErrorCode, ResolverResult, WebSocketRemoteConnection } from '../../../../../platform/remote/common/remoteAuthorityResolver.js';
import { IRemoteExtensionsScannerService } from '../../../../../platform/remote/common/remoteExtensionsScanner.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { UriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentityService.js';
import { IUserDataProfilesService, UserDataProfilesService } from '../../../../../platform/userDataProfile/common/userDataProfile.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustEnablementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IWorkbenchEnvironmentService } from '../../../environment/common/environmentService.js';
import { EnablementState, IWebExtensionsScannerService, IWorkbenchExtensionEnablementService, IWorkbenchExtensionManagementService } from '../../../extensionManagement/common/extensionManagement.js';
import { BrowserExtensionHostFactory, BrowserExtensionHostKindPicker } from '../../browser/extensionService.js';
import { IWebWorkerExtensionHostDataProvider } from '../../browser/webWorkerExtensionHost.js';
import { AbstractExtensionService, ExtensionStatus, IExtensionHostFactory, ResolvedExtensions } from '../../common/abstractExtensionService.js';
import { IReadOnlyExtensionDescriptionRegistry } from '../../common/extensionDescriptionRegistry.js';
import { ExtensionHostKind, ExtensionRunningPreference } from '../../common/extensionHostKind.js';
import { IExtensionHostManager } from '../../common/extensionHostManagers.js';
import { ExtensionManifestPropertiesService, IExtensionManifestPropertiesService } from '../../common/extensionManifestPropertiesService.js';
import { ExtensionRunningLocation, LocalWebWorkerRunningLocation } from '../../common/extensionRunningLocation.js';
import { ExtensionRunningLocationTracker } from '../../common/extensionRunningLocationTracker.js';
import { ActivationKind, IExtensionHost, IExtensionService, IWillActivateEvent } from '../../common/extensions.js';
import { ExtensionsProposedApi } from '../../common/extensionsProposedApi.js';
import { ILifecycleService, IWillShutdownEventJoiner, ShutdownReason } from '../../../lifecycle/common/lifecycle.js';
import { IRemoteAgentConnection, IRemoteAgentService } from '../../../remote/common/remoteAgentService.js';
import { IUserDataProfileService } from '../../../userDataProfile/common/userDataProfile.js';
import { WorkspaceTrustEnablementService } from '../../../workspaces/common/workspaceTrust.js';
import { TestEnvironmentService, TestLifecycleService, TestRemoteAgentService, TestRemoteExtensionsScannerService, TestWebExtensionsScannerService, TestWorkbenchExtensionEnablementService, TestWorkbenchExtensionManagementService } from '../../../../test/browser/workbenchTestServices.js';
import { TestContextService, TestFileService, TestUserDataProfileService } from '../../../../test/common/workbenchTestServices.js';

suite('BrowserExtensionService', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('pickRunningLocation', () => {
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation([], false, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation([], false, true, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation([], true, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation([], true, true, ExtensionRunningPreference.None), null);

		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['ui'], false, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['ui'], false, true, ExtensionRunningPreference.None), ExtensionHostKind.Remote);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['ui'], true, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['ui'], true, true, ExtensionRunningPreference.None), ExtensionHostKind.Remote);

		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['workspace'], false, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['workspace'], false, true, ExtensionRunningPreference.None), ExtensionHostKind.Remote);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['workspace'], true, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['workspace'], true, true, ExtensionRunningPreference.None), ExtensionHostKind.Remote);

		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['web'], false, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['web'], false, true, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['web'], true, false, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['web'], true, true, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);


		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['ui', 'workspace'], false, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['ui', 'workspace'], false, true, ExtensionRunningPreference.None), ExtensionHostKind.Remote);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['ui', 'workspace'], true, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['ui', 'workspace'], true, true, ExtensionRunningPreference.None), ExtensionHostKind.Remote);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['workspace', 'ui'], false, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['workspace', 'ui'], false, true, ExtensionRunningPreference.None), ExtensionHostKind.Remote);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['workspace', 'ui'], true, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['workspace', 'ui'], true, true, ExtensionRunningPreference.None), ExtensionHostKind.Remote);

		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['web', 'workspace'], false, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['web', 'workspace'], false, true, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['web', 'workspace'], true, false, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['web', 'workspace'], true, true, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['workspace', 'web'], false, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['workspace', 'web'], false, true, ExtensionRunningPreference.None), ExtensionHostKind.Remote);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['workspace', 'web'], true, false, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['workspace', 'web'], true, true, ExtensionRunningPreference.None), ExtensionHostKind.Remote);

		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['ui', 'web'], false, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['ui', 'web'], false, true, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['ui', 'web'], true, false, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['ui', 'web'], true, true, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['web', 'ui'], false, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['web', 'ui'], false, true, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['web', 'ui'], true, false, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['web', 'ui'], true, true, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);


		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['ui', 'web', 'workspace'], false, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['ui', 'web', 'workspace'], false, true, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['ui', 'web', 'workspace'], true, false, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['ui', 'web', 'workspace'], true, true, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['ui', 'workspace', 'web'], false, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['ui', 'workspace', 'web'], false, true, ExtensionRunningPreference.None), ExtensionHostKind.Remote);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['ui', 'workspace', 'web'], true, false, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['ui', 'workspace', 'web'], true, true, ExtensionRunningPreference.None), ExtensionHostKind.Remote);

		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['web', 'ui', 'workspace'], false, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['web', 'ui', 'workspace'], false, true, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['web', 'ui', 'workspace'], true, false, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['web', 'ui', 'workspace'], true, true, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['web', 'workspace', 'ui'], false, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['web', 'workspace', 'ui'], false, true, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['web', 'workspace', 'ui'], true, false, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['web', 'workspace', 'ui'], true, true, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);

		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['workspace', 'ui', 'web'], false, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['workspace', 'ui', 'web'], false, true, ExtensionRunningPreference.None), ExtensionHostKind.Remote);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['workspace', 'ui', 'web'], true, false, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['workspace', 'ui', 'web'], true, true, ExtensionRunningPreference.None), ExtensionHostKind.Remote);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['workspace', 'web', 'ui'], false, false, ExtensionRunningPreference.None), null);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['workspace', 'web', 'ui'], false, true, ExtensionRunningPreference.None), ExtensionHostKind.Remote);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['workspace', 'web', 'ui'], true, false, ExtensionRunningPreference.None), ExtensionHostKind.LocalWebWorker);
		assert.deepStrictEqual(BrowserExtensionHostKindPicker.pickRunningLocation(['workspace', 'web', 'ui'], true, true, ExtensionRunningPreference.None), ExtensionHostKind.Remote);
	});

	test('initial web worker extensions exclude extensions that will run remotely', async () => {
		const logService = new NullLogService();
		const extensionKinds: Record<string, ExtensionKind[]> = {
			'pub.uiAndWorkspace': ['ui', 'workspace', 'web'],
			'pub.ui': ['ui', 'web'],
		};
		const createExtension = (id: string, scheme: string) => <IExtensionDescription>{
			identifier: new ExtensionIdentifier(id),
			extensionLocation: URI.from({ scheme, path: `/extensions/${id}` }),
			publisher: 'pub',
			name: id.substring('pub.'.length),
			version: '1.0.0',
			engines: { vscode: '*' },
			isBuiltin: true,
		};
		const localExtensions = Object.keys(extensionKinds).map(id => createExtension(id, Schemas.http));
		const remoteExtensions = Object.keys(extensionKinds).map(id => createExtension(id, Schemas.vscodeRemote));

		const runningLocations = new ExtensionRunningLocationTracker(
			{ getAllExtensionDescriptions: () => [] } as unknown as IReadOnlyExtensionDescriptionRegistry,
			new BrowserExtensionHostKindPicker(logService),
			<IWorkbenchEnvironmentService>{ extensionDevelopmentKind: undefined },
			new TestConfigurationService(),
			logService,
			new class extends mock<IExtensionManifestPropertiesService>() {
				override getExtensionKind(extension: IExtensionDescription): ExtensionKind[] { return extensionKinds[extension.identifier.value]; }
			}
		);
		const extensionEnablementService = new class extends mock<IWorkbenchExtensionEnablementService>() {
			override getEnablementStates(extensions: IExtension[]): EnablementState[] { return extensions.map(() => EnablementState.EnabledGlobally); }
			override isEnabledEnablementState(): boolean { return true; }
		};
		const extensionsProposedApi = new class extends mock<ExtensionsProposedApi>() {
			override updateEnabledApiProposals(): void { }
		};

		const getInitialWebWorkerExtensions = async (scannedRemoteExtensions: IExtensionDescription[]) => {
			let dataProvider: IWebWorkerExtensionHostDataProvider | undefined;
			const instantiationService = new class extends mock<IInstantiationService>() {
				override createInstance<T>(_ctor: unknown, ...args: unknown[]): T {
					dataProvider = args[2] as IWebWorkerExtensionHostDataProvider;
					return <T>{};
				}
			};
			const factory = new BrowserExtensionHostFactory(
				extensionsProposedApi,
				async () => localExtensions,
				async () => scannedRemoteExtensions,
				async () => { throw new Error('Not expected'); },
				instantiationService,
				new (mock<IRemoteAgentService>())(),
				new (mock<IRemoteAuthorityResolverService>())(),
				extensionEnablementService,
				logService
			);
			factory.createExtensionHost(runningLocations, new LocalWebWorkerRunningLocation(0), true);
			const { extensions } = await dataProvider!.getInitData();
			return extensions.myExtensions.map(id => id.value);
		};

		assert.deepStrictEqual({
			withRemoteExtensions: await getInitialWebWorkerExtensions(remoteExtensions),
			withoutRemoteExtensions: await getInitialWebWorkerExtensions([]),
		}, {
			withRemoteExtensions: ['pub.ui'],
			withoutRemoteExtensions: ['pub.uiAndWorkspace', 'pub.ui'],
		});
	});
});

suite('ExtensionStatus', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps a message that is reported again only once', () => {
		const extensionId = new ExtensionIdentifier('test.extension');
		const status = new ExtensionStatus(extensionId);
		const report = (extensionPointId: string, message: string, type = Severity.Error) => status.addMessage({ type, message, extensionId, extensionPointId });

		for (let i = 0; i < 3; i++) {
			report('menus', 'first');
			report('menus', 'second');
			report('commands', 'first');
			report('menus', 'first', Severity.Warning);
		}

		assert.deepStrictEqual(status.messages.map(({ type, extensionPointId, message }) => [type, extensionPointId, message]), [
			[Severity.Error, 'menus', 'first'],
			[Severity.Error, 'menus', 'second'],
			[Severity.Error, 'commands', 'first'],
			[Severity.Warning, 'menus', 'first'],
		]);
	});
});

suite('ExtensionService', () => {

	class MyTestExtensionService extends AbstractExtensionService {

		constructor(
			@IInstantiationService instantiationService: IInstantiationService,
			@INotificationService notificationService: INotificationService,
			@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
			@ITelemetryService telemetryService: ITelemetryService,
			@IWorkbenchExtensionEnablementService extensionEnablementService: IWorkbenchExtensionEnablementService,
			@IFileService fileService: IFileService,
			@IProductService productService: IProductService,
			@IWorkbenchExtensionManagementService extensionManagementService: IWorkbenchExtensionManagementService,
			@IWorkspaceContextService contextService: IWorkspaceContextService,
			@IConfigurationService configurationService: IConfigurationService,
			@IExtensionManifestPropertiesService extensionManifestPropertiesService: IExtensionManifestPropertiesService,
			@ILogService logService: ILogService,
			@IRemoteAgentService remoteAgentService: IRemoteAgentService,
			@IRemoteExtensionsScannerService remoteExtensionsScannerService: IRemoteExtensionsScannerService,
			@ILifecycleService lifecycleService: ILifecycleService,
			@IRemoteAuthorityResolverService remoteAuthorityResolverService: IRemoteAuthorityResolverService,
		) {
			const extensionsProposedApi = instantiationService.createInstance(ExtensionsProposedApi);
			const extensionHostFactory = new class implements IExtensionHostFactory {
				createExtensionHost(runningLocations: ExtensionRunningLocationTracker, runningLocation: ExtensionRunningLocation, isInitialStart: boolean): IExtensionHost | null {
					return new class extends mock<IExtensionHost>() {
						override runningLocation = runningLocation;
					};
				}
			};
			super(
				{ allowRemoteExtensionsInLocalWebWorker: false, hasLocalProcess: true },
				extensionsProposedApi,
				extensionHostFactory,
				null!,
				instantiationService,
				notificationService,
				environmentService,
				telemetryService,
				extensionEnablementService,
				fileService,
				productService,
				extensionManagementService,
				contextService,
				configurationService,
				extensionManifestPropertiesService,
				logService,
				remoteAgentService,
				remoteExtensionsScannerService,
				lifecycleService,
				remoteAuthorityResolverService,
				new TestDialogService()
			);

			this._initializeIfNeeded();
		}

		private _extHostId = 0;
		public readonly order: string[] = [];
		public readonly stopSteps: string[] = [];
		public readonly activationEvents: { event: string; activationKind: ActivationKind; kind: ExtensionHostKind }[] = [];
		public remoteExtHostIsReady = true;
		public localExtHostIsReady = true;
		protected _pickExtensionHostKind(extensionId: ExtensionIdentifier, extensionKinds: ExtensionKind[], isInstalledLocally: boolean, isInstalledRemotely: boolean, preference: ExtensionRunningPreference): ExtensionHostKind | null {
			throw new Error('Method not implemented.');
		}
		protected override _doCreateExtensionHostManager(extensionHost: IExtensionHost, initialActivationEvents: string[]): IExtensionHostManager {
			const order = this.order;
			const stopSteps = this.stopSteps;
			const activationEvents = this.activationEvents;
			const extService = this;
			const extensionHostId = ++this._extHostId;
			const extHostKind = extensionHost.runningLocation.kind;
			order.push(`create ${extensionHostId}`);
			return new class extends mock<IExtensionHostManager>() {
				override onDidExit = Event.None;
				override onDidChangeResponsiveState = Event.None;
				override kind = extHostKind;
				override get isReady() { return extHostKind === ExtensionHostKind.Remote ? extService.remoteExtHostIsReady : extService.localExtHostIsReady; }
				override drainExtensionLocks() {
					stopSteps.push(`drain locks ${extensionHostId}`);
					return Promise.resolve();
				}
				override disconnect() {
					stopSteps.push(`disconnect ${extensionHostId}`);
					return Promise.resolve();
				}
				override start(): Promise<void> {
					return Promise.resolve();
				}
				override dispose(): void {
					order.push(`dispose ${extensionHostId}`);
				}
				override representsRunningLocation(runningLocation: ExtensionRunningLocation): boolean {
					return extensionHost.runningLocation.equals(runningLocation);
				}
				override activateByEvent(event: string, activationKind: ActivationKind): Promise<void> {
					activationEvents.push({ event, activationKind, kind: extHostKind });
					return Promise.resolve();
				}
				override ready(): Promise<void> {
					return Promise.resolve();
				}
			};
		}
		protected async *_resolveExtensions(): AsyncIterable<ResolvedExtensions> {
			// Return empty iterable - no extensions to resolve in tests
		}
		protected _scanSingleExtension(extension: IExtension): Promise<IExtensionDescription | null> {
			throw new Error('Method not implemented.');
		}
		protected _onExtensionHostExit(code: number): Promise<void> {
			throw new Error('Method not implemented.');
		}
		public readonly resolveAuthorityResults: (ResolverResult | Error)[] = [];
		public resolveAuthorityAttempts = 0;
		protected async _resolveAuthority(remoteAuthority: string): Promise<ResolverResult> {
			this.resolveAuthorityAttempts++;
			const result = this.resolveAuthorityResults.shift();
			if (!result || result instanceof Error) {
				throw result ?? new Error('Method not implemented.');
			}
			return result;
		}
		public resolveAuthorityInitial(remoteAuthority: string): Promise<ResolverResult> {
			return this._resolveAuthorityInitial(remoteAuthority);
		}
	}

	let disposables: DisposableStore;
	let instantiationService: TestInstantiationService;
	let extService: MyTestExtensionService;

	setup(() => {
		disposables = new DisposableStore();
		const testProductService = { _serviceBrand: undefined, ...product };
		disposables.add(instantiationService = createServices(disposables, [
			// custom
			[IExtensionService, MyTestExtensionService],
			// default
			[ILifecycleService, TestLifecycleService],
			[IWorkbenchExtensionManagementService, TestWorkbenchExtensionManagementService],
			[INotificationService, TestNotificationService],
			[IRemoteAgentService, TestRemoteAgentService],
			[ILogService, NullLogService],
			[IWebExtensionsScannerService, TestWebExtensionsScannerService],
			[IExtensionManifestPropertiesService, ExtensionManifestPropertiesService],
			[IConfigurationService, TestConfigurationService],
			[IWorkspaceContextService, TestContextService],
			[IProductService, testProductService],
			[IFileService, TestFileService],
			[IWorkbenchExtensionEnablementService, TestWorkbenchExtensionEnablementService],
			[ITelemetryService, NullTelemetryService],
			[IEnvironmentService, TestEnvironmentService],
			[IWorkspaceTrustEnablementService, WorkspaceTrustEnablementService],
			[IUserDataProfilesService, UserDataProfilesService],
			[IUserDataProfileService, TestUserDataProfileService],
			[IUriIdentityService, UriIdentityService],
			[IRemoteExtensionsScannerService, TestRemoteExtensionsScannerService],
			[IRemoteAuthorityResolverService, new RemoteAuthorityResolverService(false, undefined, undefined, undefined, testProductService, new NullLogService())]
		]));
		extService = <MyTestExtensionService>instantiationService.get(IExtensionService);
	});

	teardown(async () => {
		disposables.dispose();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	test('issue #152204: Remote extension host not disposed after closing vscode client', async () => {
		await extService.stopExtensionHosts('foo');
		assert.deepStrictEqual(extService.order, (['create 1', 'create 2', 'create 3', 'dispose 3', 'dispose 2', 'dispose 1']));
	});

	test('Extension locks are drained in all extension hosts before any extension host is disconnected', async () => {
		await extService.stopExtensionHosts('foo');
		assert.deepStrictEqual(extService.stopSteps, [
			'drain locks 1',
			'drain locks 2',
			'drain locks 3',
			'disconnect 3',
			'disconnect 2',
			'disconnect 1',
		]);
	});

	test('In a remote window, extension locks are drained before the joiners that stop the extension hosts last', async () => {
		const remoteAgentService = <TestRemoteAgentService>instantiationService.get(IRemoteAgentService);
		remoteAgentService.getConnection = () => new class extends mock<IRemoteAgentConnection>() {
			override dispose() { }
		};
		const joiners: Promise<void>[] = [];
		const lastJoiners: (() => Promise<void>)[] = [];

		(<TestLifecycleService>instantiationService.get(ILifecycleService)).fireWillShutdown({
			reason: ShutdownReason.CLOSE,
			token: CancellationToken.None,
			joiners: () => [],
			force: () => { },
			join(promiseOrPromiseFn: Promise<void> | (() => Promise<void>)) {
				if (typeof promiseOrPromiseFn === 'function') {
					lastJoiners.push(promiseOrPromiseFn);
				} else {
					joiners.push(promiseOrPromiseFn);
				}
			},
		});
		await Promise.all(joiners);
		const stopStepsBeforeLastJoiners = [...extService.stopSteps];
		await Promise.all(lastJoiners.map(lastJoiner => lastJoiner()));

		assert.deepStrictEqual({ stopStepsBeforeLastJoiners, disconnected: extService.stopSteps.filter(step => step.startsWith('disconnect')) }, {
			stopStepsBeforeLastJoiners: ['drain locks 1', 'drain locks 2', 'drain locks 3'],
			disconnected: ['disconnect 3', 'disconnect 2', 'disconnect 1'],
		});
	});

	test('A window that is closing waits for the extension locks under a label of its own', () => {
		const joinerIds: string[] = [];

		(<TestLifecycleService>instantiationService.get(ILifecycleService)).fireWillShutdown({
			reason: ShutdownReason.CLOSE,
			token: CancellationToken.None,
			joiners: () => [],
			force: () => { },
			join(_promiseOrPromiseFn: Promise<void> | (() => Promise<void>), joiner: IWillShutdownEventJoiner) {
				joinerIds.push(joiner.id);
			},
		});

		assert.deepStrictEqual(joinerIds, ['join.drainExtensionLocks', 'join.stopExtensionHosts']);
	});

	test('Extension host disposed when awaited', async () => {
		await extService.stopExtensionHosts('foo');
		assert.deepStrictEqual(extService.order, (['create 1', 'create 2', 'create 3', 'dispose 3', 'dispose 2', 'dispose 1']));
	});

	test('Extension host not disposed when vetoed (sync)', async () => {

		disposables.add(extService.onWillStop(e => e.veto(true, 'test 1')));
		disposables.add(extService.onWillStop(e => e.veto(false, 'test 2')));

		await extService.stopExtensionHosts('foo');
		assert.deepStrictEqual(extService.order, (['create 1', 'create 2', 'create 3']));
	});

	test('Extension host not disposed when vetoed (async)', async () => {

		disposables.add(extService.onWillStop(e => e.veto(false, 'test 1')));
		disposables.add(extService.onWillStop(e => e.veto(Promise.resolve(true), 'test 2')));
		disposables.add(extService.onWillStop(e => e.veto(Promise.resolve(false), 'test 3')));

		await extService.stopExtensionHosts('foo');
		assert.deepStrictEqual(extService.order, (['create 1', 'create 2', 'create 3']));
	});

	test('onWillActivateByEvent includes activationKind for Normal activation', async () => {

		const events: IWillActivateEvent[] = [];
		disposables.add(extService.onWillActivateByEvent(e => events.push(e)));

		await extService.activateByEvent('onTest', ActivationKind.Normal);

		assert.strictEqual(events.length, 1);
		assert.strictEqual(events[0].event, 'onTest');
		assert.strictEqual(events[0].activationKind, ActivationKind.Normal);
	});

	test('onWillActivateByEvent includes activationKind for Immediate activation', async () => {

		const events: IWillActivateEvent[] = [];
		disposables.add(extService.onWillActivateByEvent(e => events.push(e)));

		await extService.activateByEvent('onTest', ActivationKind.Immediate);

		assert.strictEqual(events.length, 1);
		assert.strictEqual(events[0].event, 'onTest');
		assert.strictEqual(events[0].activationKind, ActivationKind.Immediate);
	});

	test('Immediate activation includes ready remote extension hosts (issue #297019)', async () => {
		extService.activationEvents.length = 0; // Clear any initial activations

		await extService.activateByEvent('onTest', ActivationKind.Immediate);

		// When remote host is ready, Immediate activation should include it
		const activatedKinds = extService.activationEvents.map(e => e.kind);
		assert.ok(activatedKinds.includes(ExtensionHostKind.LocalProcess), 'Should activate on LocalProcess');
		assert.ok(activatedKinds.includes(ExtensionHostKind.LocalWebWorker), 'Should activate on LocalWebWorker');
		assert.ok(activatedKinds.includes(ExtensionHostKind.Remote), 'Should activate on ready Remote host');
	});

	test('Immediate activation excludes not-ready remote extension hosts', async () => {
		extService.remoteExtHostIsReady = false;
		extService.activationEvents.length = 0; // Clear any initial activations

		await extService.activateByEvent('onTest', ActivationKind.Immediate);

		// When remote host is not ready, Immediate activation should skip it
		const activatedKinds = extService.activationEvents.map(e => e.kind);
		assert.ok(activatedKinds.includes(ExtensionHostKind.LocalProcess), 'Should activate on LocalProcess');
		assert.ok(activatedKinds.includes(ExtensionHostKind.LocalWebWorker), 'Should activate on LocalWebWorker');
		assert.ok(!activatedKinds.includes(ExtensionHostKind.Remote), 'Should NOT activate on not-ready Remote host');
	});

	test('Immediate activation still activates local extension hosts even when not ready', async () => {
		extService.localExtHostIsReady = false;
		extService.activationEvents.length = 0; // Clear any initial activations

		await extService.activateByEvent('onTest', ActivationKind.Immediate);

		// Local hosts should always be activated for Immediate, regardless of isReady
		const activatedKinds = extService.activationEvents.map(e => e.kind);
		assert.ok(activatedKinds.includes(ExtensionHostKind.LocalProcess), 'Should activate on LocalProcess even when not ready');
		assert.ok(activatedKinds.includes(ExtensionHostKind.LocalWebWorker), 'Should activate on LocalWebWorker even when not ready');
	});

	test('Normal activation activates all extension hosts', async () => {
		extService.activationEvents.length = 0; // Clear any initial activations

		await extService.activateByEvent('onTest', ActivationKind.Normal);

		// Should activate on all hosts
		const activatedKinds = extService.activationEvents.map(e => e.kind);
		assert.ok(activatedKinds.includes(ExtensionHostKind.LocalProcess), 'Should activate on LocalProcess');
		assert.ok(activatedKinds.includes(ExtensionHostKind.LocalWebWorker), 'Should activate on LocalWebWorker');
		assert.ok(activatedKinds.includes(ExtensionHostKind.Remote), 'Should activate on Remote');
	});

	test('Initial authority resolution retries temporary failures', async () => {
		const resolverResult: ResolverResult = { authority: { authority: 'test+remote', connectTo: new WebSocketRemoteConnection('localhost', 8080), connectionToken: undefined } };
		extService.resolveAuthorityResults.push(
			new RemoteAuthorityResolverError('test', RemoteAuthorityResolverErrorCode.TemporarilyNotAvailable),
			new Error('test'),
			resolverResult,
		);

		const result = await extService.resolveAuthorityInitial('test+remote');

		assert.deepStrictEqual({ attempts: extService.resolveAuthorityAttempts, result }, { attempts: 3, result: resolverResult });
	});

	test('Initial authority resolution stops retrying after five failures', async () => {
		extService.resolveAuthorityResults.push(...Array.from({ length: 6 }, (_, i) => new RemoteAuthorityResolverError(`attempt ${i + 1}`, RemoteAuthorityResolverErrorCode.TemporarilyNotAvailable)));

		const error = await extService.resolveAuthorityInitial('test+remote').catch(err => err);

		assert.deepStrictEqual({ attempts: extService.resolveAuthorityAttempts, message: error.message }, { attempts: 5, message: 'attempt 5' });
	});

	test('Initial authority resolution does not retry when not available', async () => {
		extService.resolveAuthorityResults.push(new RemoteAuthorityResolverError('test', RemoteAuthorityResolverErrorCode.NotAvailable, true));

		const error = await extService.resolveAuthorityInitial('test+remote').catch(err => err);

		assert.deepStrictEqual({ attempts: extService.resolveAuthorityAttempts, notAvailable: RemoteAuthorityResolverError.isNotAvailable(error) }, { attempts: 1, notAvailable: true });
	});
});

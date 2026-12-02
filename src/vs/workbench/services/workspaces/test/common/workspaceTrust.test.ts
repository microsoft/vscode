/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { getSingletonServiceDescriptors } from '../../../../../platform/instantiation/common/extensions.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IRemoteAuthorityResolverService, WebSocketRemoteConnection } from '../../../../../platform/remote/common/remoteAuthorityResolver.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService, toWorkspaceFolder, Workspace as BaseWorkspace, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustEnablementService, IWorkspaceTrustInfo, IWorkspaceTrustManagementService, WorkspaceTrustUriResponse } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { Workspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { Memento } from '../../../../common/memento.js';
import { IWorkbenchEnvironmentService } from '../../../environment/common/environmentService.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { UriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentityService.js';
import { WorkspaceTrustEnablementService, WorkspaceTrustManagementService, WorkspaceTrustRequestService, WORKSPACE_TRUST_STORAGE_KEY } from '../../common/workspaceTrust.js';
import { AGENT_HOST_SCHEME, toAgentHostContentUri, toAgentHostUri } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { TestContextService, TestStorageService, TestWorkspaceTrustEnablementService } from '../../../../test/common/workbenchTestServices.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Mutable } from '../../../../../base/common/types.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { ICanonicalUriService } from '../../../../../platform/workspace/common/canonicalUri.js';
import { CanonicalUriService } from '../../common/canonicalUriService.js';
import { encodeHex, VSBuffer } from '../../../../../base/common/buffer.js';
import { INotificationService, NotificationMessage } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';

/**
 * A window that shows another workspace in place under its own workspace id, as an editor window in Agents mode does.
 */
class ShowingTestContextService extends TestContextService implements IDisposable {

	private readonly workspaceNameEmitter = new Emitter<void>();
	override get onDidChangeWorkspaceName(): Event<void> { return this.workspaceNameEmitter.event; }

	/** Shows `workspace`, which has the same folders and state as the workspace shown: only its name changes. */
	show(workspace: Workspace): void {
		this.setWorkspace(workspace);
		this.workspaceNameEmitter.fire();
	}

	dispose(): void {
		this.workspaceNameEmitter.dispose();
	}
}

suite('Workspace Trust', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let instantiationService: TestInstantiationService;
	let configurationService: TestConfigurationService;
	let environmentService: Mutable<IWorkbenchEnvironmentService>;
	let canonicalUriService: CanonicalUriService;
	let notifications: NotificationMessage[];

	setup(async () => {
		instantiationService = store.add(new TestInstantiationService());

		configurationService = new TestConfigurationService();
		instantiationService.stub(IConfigurationService, configurationService);

		environmentService = {} as IWorkbenchEnvironmentService;
		instantiationService.stub(IWorkbenchEnvironmentService, environmentService);

		const fileService = store.add(new FileService(new NullLogService()));
		const uriIdentityService = store.add(new UriIdentityService(fileService));

		instantiationService.stub(IFileService, fileService);
		instantiationService.stub(IUriIdentityService, uriIdentityService);
		instantiationService.stub(IRemoteAuthorityResolverService, new class extends mock<IRemoteAuthorityResolverService>() { });
		canonicalUriService = store.add(new CanonicalUriService());
		instantiationService.stub(ICanonicalUriService, canonicalUriService);
		instantiationService.stub(ILogService, new NullLogService());
		notifications = [];
		instantiationService.stub(INotificationService, new class extends TestNotificationService {
			override error(error: NotificationMessage) {
				notifications.push(error);
				return super.error(error);
			}
		});
	});

	suite('Enablement', () => {
		test('workspace trust enabled', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, true));
			const testObject = store.add(instantiationService.createInstance(WorkspaceTrustEnablementService));

			assert.strictEqual(testObject.isWorkspaceTrustEnabled(), true);
		});

		test('workspace trust disabled (user setting)', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(false, true));
			const testObject = store.add(instantiationService.createInstance(WorkspaceTrustEnablementService));

			assert.strictEqual(testObject.isWorkspaceTrustEnabled(), false);
		});

		test('workspace trust stays enabled when the setting value is missing or not a boolean', async () => {
			const settings = [
				{ workspace: { trust: undefined } },
				{ workspace: { trust: 'x' } },
				{ workspace: 'x' },
				{ workspace: { trust: { enabled: 'x' } } },
				{ workspace: { trust: { enabled: 0 } } },
				{ workspace: { trust: { enabled: null } } },
				{ workspace: { trust: { enabled: { x: 1 } } } }
			];
			for (const value of settings) {
				await configurationService.setUserConfiguration('security', value);
				const testObject = store.add(instantiationService.createInstance(WorkspaceTrustEnablementService));

				assert.strictEqual(testObject.isWorkspaceTrustEnabled(), true, JSON.stringify(value));
			}
		});

		test('workspace trust disabled (--disable-workspace-trust)', () => {
			instantiationService.stub(IWorkbenchEnvironmentService, { ...environmentService, disableWorkspaceTrust: true });
			const testObject = store.add(instantiationService.createInstance(WorkspaceTrustEnablementService));

			assert.strictEqual(testObject.isWorkspaceTrustEnabled(), false);
		});
	});

	suite('Management', () => {
		let storageService: TestStorageService;
		let workspaceService: TestContextService;

		teardown(() => {
			Memento.clear(StorageScope.WORKSPACE);
		});

		setup(() => {
			storageService = store.add(new TestStorageService());
			instantiationService.stub(IStorageService, storageService);

			workspaceService = new TestContextService();
			instantiationService.stub(IWorkspaceContextService, workspaceService);

			instantiationService.stub(IWorkspaceTrustEnablementService, new TestWorkspaceTrustEnablementService());
		});

		test('workbench startup retains the canonical URI service used by workspace trust', () => {
			const services = new ServiceCollection([ICanonicalUriService, canonicalUriService]);
			for (const [id, descriptor] of getSingletonServiceDescriptors()) {
				services.set(id, descriptor);
			}
			const workbenchInstantiationService = store.add(new InstantiationService(services, true));

			assert.strictEqual(workbenchInstantiationService.invokeFunction(accessor => accessor.get(ICanonicalUriService)), canonicalUriService);
		});

		test('empty workspace - trusted', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, true));
			workspaceService.setWorkspace(new Workspace('empty-workspace'));
			const testObject = await initializeTestObject();

			assert.strictEqual(true, testObject.isWorkspaceTrusted());
		});

		test('empty workspace - untrusted', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, false));
			workspaceService.setWorkspace(new Workspace('empty-workspace'));
			const testObject = await initializeTestObject();

			assert.strictEqual(false, testObject.isWorkspaceTrusted());
		});

		test('workspace without folders and workspace file - untrusted like an empty window', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, false));
			workspaceService.setWorkspace(new Workspace('agents-mode-workspace'));
			workspaceService.getWorkbenchState = () => WorkbenchState.WORKSPACE;
			const testObject = await initializeTestObject();

			assert.strictEqual(false, testObject.isWorkspaceTrusted());
		});

		test('workspace without folders and workspace file - trusted like an empty window', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, true));
			workspaceService.setWorkspace(new Workspace('agents-mode-workspace'));
			workspaceService.getWorkbenchState = () => WorkbenchState.WORKSPACE;
			const testObject = await initializeTestObject();

			assert.strictEqual(true, testObject.isWorkspaceTrusted());
		});

		test('workspace file without folders - not trusted like an empty window', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, true));
			environmentService.untitledWorkspacesHome = URI.file('/untitled-workspaces');
			workspaceService.setWorkspace(new Workspace('saved-workspace', [], URI.file('/saved.code-workspace')));
			workspaceService.getWorkbenchState = () => WorkbenchState.WORKSPACE;
			const testObject = await initializeTestObject();

			assert.strictEqual(false, testObject.isWorkspaceTrusted());
		});

		test('a resources trust request for the folders and the saved file of a workspace trusts that workspace as an editor window does', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, true));
			environmentService.untitledWorkspacesHome = URI.file('/untitled-workspaces');
			const alpha = URI.file('/ws/alpha');
			const beta = URI.file('/ws/beta');
			const workspaceFile = URI.file('/ws/ab.code-workspace');
			workspaceService.setWorkspace(new Workspace('saved-workspace', [toWorkspaceFolder(alpha), toWorkspaceFolder(beta)], workspaceFile));
			workspaceService.getWorkbenchState = () => WorkbenchState.WORKSPACE;
			const testObject = await initializeTestObject();
			instantiationService.stub(IWorkspaceTrustManagementService, testObject);
			const requests = store.add(instantiationService.createInstance(WorkspaceTrustRequestService));
			// What the dialog is asked to show: the folders not yet trusted, and the workspace file while it is not
			const trust = async (file: URI | undefined) => {
				const shown = Event.toPromise(requests.onDidInitiateResourcesTrustRequest);
				const request = requests.requestResourcesTrust({ uri: alpha, uris: [alpha, beta], workspaceFile: file });
				const options = await shown;
				await requests.completeResourcesTrustRequest(options.uri, WorkspaceTrustUriResponse.Open);
				await request;
				return { shown: { uris: options.uris?.map(uri => uri.path), workspaceFile: options.workspaceFile?.path }, workspaceTrusted: testObject.isWorkspaceTrusted() };
			};

			assert.deepStrictEqual({ foldersOnly: await trust(undefined), withWorkspaceFile: await trust(workspaceFile) }, {
				foldersOnly: { shown: { uris: ['/ws/alpha', '/ws/beta'], workspaceFile: undefined }, workspaceTrusted: false },
				withWorkspaceFile: { shown: { uris: [], workspaceFile: '/ws/ab.code-workspace' }, workspaceTrusted: true },
			});
		});

		test('showing another workspace file with the same folders checks the workspace file\'s trust again', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, false));
			const folder = URI.file('/repo');
			const trustedWorkspace = new Workspace('window', [toWorkspaceFolder(folder)], URI.file('/trusted.code-workspace'));
			const contextService = store.add(new ShowingTestContextService(trustedWorkspace));
			instantiationService.stub(IWorkspaceContextService, contextService);
			instantiationService.stub(IWorkbenchEnvironmentService, { ...environmentService, untitledWorkspacesHome: URI.file('/untitled-workspaces') });
			const testObject = await initializeTestObject();
			await testObject.setUrisTrust([folder, URI.file('/trusted.code-workspace')], true);
			const isTrustedBefore = testObject.isWorkspaceTrusted();
			const trustChanged = Event.toPromise(testObject.onDidChangeTrust);

			contextService.show(new Workspace('window', [toWorkspaceFolder(folder)], URI.file('/other.code-workspace')));

			const notCheckedAgain = timeout(50);
			const trustAfterShowing = await Promise.race([trustChanged, notCheckedAgain.then(() => 'not checked again')]);
			notCheckedAgain.cancel();
			assert.deepStrictEqual({ isTrustedBefore, trustAfterShowing, isTrusted: testObject.isWorkspaceTrusted() }, { isTrustedBefore: true, trustAfterShowing: false, isTrusted: false });
		});

		suite('virtual repository source trust', () => {
			const base = URI.from({ scheme: 'vscode-vfs', authority: 'github', path: '/microsoft/project' });
			const fork = base.with({ path: '/fork-owner/project' });
			const pullRequest = base.with({
				authority: `github+${encodeHex(VSBuffer.fromString(JSON.stringify({ v: 1, ref: { type: 3, id: '1887' } })))}`,
			});

			setup(() => {
				workspaceService.setWorkspace(new Workspace('pull-request', [toWorkspaceFolder(pullRequest)]));
				const trustInfo: IWorkspaceTrustInfo = { uriTrustInfo: [{ uri: base, trusted: true }] };
				storageService.store(WORKSPACE_TRUST_STORAGE_KEY, JSON.stringify(trustInfo), StorageScope.APPLICATION_SHARED, StorageTarget.MACHINE);
			});

			function registerSource(source: URI) {
				return store.add(canonicalUriService.registerCanonicalUriProvider({
					scheme: 'vscode-vfs',
					provideCanonicalUri: async uri => source.with({ path: source.path + URI.revive(uri).path.slice(base.path.length) }),
				}));
			}

			test('does not inherit base trust before the source provider is available', async () => {
				const testObject = await initializeTestObject();

				assert.deepStrictEqual({
					trusted: testObject.isWorkspaceTrusted(),
					canTrust: testObject.canSetWorkspaceTrust(),
					baseTrusted: (await testObject.getUriTrustInfo(base)).trusted,
					prTrusted: (await testObject.getUriTrustInfo(pullRequest)).trusted,
				}, {
					trusted: false,
					canTrust: false,
					baseTrusted: true,
					prTrusted: false,
				});
				await assert.rejects(testObject.setWorkspaceTrust(true), /source of this workspace could not be determined/);
			});

			test('an unresolved workspace trust request completes and can be requested again', async () => {
				const testObject = await initializeTestObject();
				instantiationService.stub(IWorkspaceTrustManagementService, testObject);
				const requests = store.add(instantiationService.createInstance(WorkspaceTrustRequestService));
				let prompts = 0;
				store.add(requests.onDidInitiateWorkspaceTrustRequest(() => prompts++));

				const request = requests.requestWorkspaceTrust();
				await requests.completeWorkspaceTrustRequest(true);
				const result = await request;
				const secondRequest = requests.requestWorkspaceTrust();
				requests.cancelWorkspaceTrustRequest();

				assert.deepStrictEqual({
					result,
					secondResult: await secondRequest,
					prompts,
					trusted: testObject.isWorkspaceTrusted(),
					errors: notifications.map(String),
				}, {
					result: undefined,
					secondResult: undefined,
					prompts: 2,
					trusted: false,
					errors: ['Error: The source of this workspace could not be determined. Continue in Restricted Mode until its source can be verified.'],
				});
			});

			test('an unresolved resource trust request completes and can be requested again', async () => {
				const testObject = await initializeTestObject();
				instantiationService.stub(IWorkspaceTrustManagementService, testObject);
				const requests = store.add(instantiationService.createInstance(WorkspaceTrustRequestService));
				let prompts = 0;
				store.add(requests.onDidInitiateResourcesTrustRequest(() => prompts++));

				const firstPrompt = Event.toPromise(requests.onDidInitiateResourcesTrustRequest);
				const request = requests.requestResourcesTrust({ uri: pullRequest });
				await firstPrompt;
				await requests.completeResourcesTrustRequest(pullRequest, WorkspaceTrustUriResponse.Open);
				const result = await request;

				const nextPrompt = Event.toPromise(requests.onDidInitiateResourcesTrustRequest);
				const secondRequest = requests.requestResourcesTrust({ uri: pullRequest });
				await nextPrompt;
				await requests.completeResourcesTrustRequest(pullRequest, WorkspaceTrustUriResponse.Cancel);

				assert.deepStrictEqual({
					result,
					secondResult: await secondRequest,
					prompts,
					trusted: testObject.isWorkspaceTrusted(),
					errors: notifications.map(String),
				}, {
					result: undefined,
					secondResult: false,
					prompts: 2,
					trusted: false,
					errors: ['Error: The source of this workspace could not be determined. Continue in Restricted Mode until its source can be verified.'],
				});
			});

			test('remains restricted while the source is being resolved', async () => {
				const source = new DeferredPromise<URI | undefined>();
				store.add(canonicalUriService.registerCanonicalUriProvider({
					scheme: 'vscode-vfs',
					provideCanonicalUri: () => source.p,
				}));
				const testObject = store.add(instantiationService.createInstance(WorkspaceTrustManagementService));
				const trustChanges: boolean[] = [];
				store.add(testObject.onDidChangeTrust(trusted => trustChanges.push(trusted)));

				assert.strictEqual(testObject.isWorkspaceTrusted(), false);
				await source.complete(fork);
				await testObject.workspaceTrustInitialized;

				assert.deepStrictEqual({
					trusted: testObject.isWorkspaceTrusted(),
					trustChanges,
					source: (await testObject.getUriTrustInfo(pullRequest)).uri.toString(),
				}, {
					trusted: false,
					trustChanges: [],
					source: fork.toString(),
				});
			});

			test('resolves a late provider without inheriting base trust', async () => {
				const testObject = await initializeTestObject();
				const updated = Event.toPromise(testObject.onDidChangeTrustedFolders);
				registerSource(fork);
				await updated;

				assert.deepStrictEqual({
					trusted: testObject.isWorkspaceTrusted(),
					canTrust: testObject.canSetWorkspaceTrust(),
					source: (await testObject.getUriTrustInfo(pullRequest)).uri.toString(),
				}, {
					trusted: false,
					canTrust: true,
					source: fork.toString(),
				});
			});

			test('preserves trust for a verified same-repository pull request', async () => {
				registerSource(base);
				const testObject = await initializeTestObject();

				assert.deepStrictEqual({
					trusted: testObject.isWorkspaceTrusted(),
					source: (await testObject.getUriTrustInfo(pullRequest)).uri.toString(),
				}, {
					trusted: true,
					source: base.toString(),
				});
			});

			test('an already-approved fork is enabled only after a late source lookup', async () => {
				const testObject = await initializeTestObject();
				await testObject.setUrisTrust([fork], true);
				const beforeResolution = testObject.isWorkspaceTrusted();
				const trustChanges: boolean[] = [];
				store.add(testObject.onDidChangeTrust(trusted => trustChanges.push(trusted)));
				const updated = Event.toPromise(testObject.onDidChangeTrustedFolders);
				registerSource(fork);
				await updated;

				assert.deepStrictEqual({
					beforeResolution,
					trusted: testObject.isWorkspaceTrusted(),
					trustChanges,
				}, {
					beforeResolution: false,
					trusted: true,
					trustChanges: [true],
				});
			});

			test('retry without a provider remains restricted and refreshes the trust UI', async () => {
				const testObject = await initializeTestObject();
				let updates = 0;
				store.add(testObject.onDidChangeTrustedFolders(() => updates++));
				await testObject.resolveWorkspaceTrust();

				assert.deepStrictEqual({
					trusted: testObject.isWorkspaceTrusted(),
					resolved: testObject.isWorkspaceTrustSourceResolved(),
					canTrust: testObject.canSetWorkspaceTrust(),
					updates,
					trustedUris: testObject.getTrustedUris().map(uri => uri.toString()),
				}, {
					trusted: false,
					resolved: false,
					canTrust: false,
					updates: 1,
					trustedUris: [base.toString()],
				});
			});

			test('retry recovers from a temporary lookup error without a reload', async () => {
				let failed = true;
				store.add(canonicalUriService.registerCanonicalUriProvider({
					scheme: 'vscode-vfs',
					provideCanonicalUri: async () => {
						if (failed) {
							throw new Error('Sign in required');
						}
						return base;
					},
				}));
				const testObject = await initializeTestObject();
				const trustChanges: boolean[] = [];
				store.add(testObject.onDidChangeTrust(trusted => trustChanges.push(trusted)));
				await testObject.resolveWorkspaceTrust();
				assert.strictEqual(testObject.isWorkspaceTrustSourceResolved(), false);
				assert.strictEqual(testObject.isWorkspaceTrusted(), false);

				failed = false;
				await testObject.resolveWorkspaceTrust();

				assert.deepStrictEqual({
					trusted: testObject.isWorkspaceTrusted(),
					resolved: testObject.isWorkspaceTrustSourceResolved(),
					trustChanges,
				}, {
					trusted: true,
					resolved: true,
					trustChanges: [true],
				});
			});

			test('retry makes an untrusted source approvable without approving it', async () => {
				let available = false;
				store.add(canonicalUriService.registerCanonicalUriProvider({
					scheme: 'vscode-vfs',
					provideCanonicalUri: async () => available ? fork : undefined,
				}));
				const testObject = await initializeTestObject();
				available = true;
				await testObject.resolveWorkspaceTrust();

				assert.deepStrictEqual({
					trusted: testObject.isWorkspaceTrusted(),
					resolved: testObject.isWorkspaceTrustSourceResolved(),
					canTrust: testObject.canSetWorkspaceTrust(),
					trustedUris: testObject.getTrustedUris().map(uri => uri.toString()),
				}, {
					trusted: false,
					resolved: true,
					canTrust: true,
					trustedUris: [base.toString()],
				});
				await testObject.setWorkspaceTrust(true);
				assert.strictEqual(testObject.isWorkspaceTrusted(), true);
				assert.deepStrictEqual(testObject.getTrustedUris().map(uri => uri.toString()), [base.toString(), fork.toString()]);
			});

			test('a successful resource lookup also updates the canonical workspace and its trust', async () => {
				let available = false;
				store.add(canonicalUriService.registerCanonicalUriProvider({
					scheme: 'vscode-vfs',
					provideCanonicalUri: async () => available ? fork : undefined,
				}));
				const testObject = await initializeTestObject();
				await testObject.setUrisTrust([fork], true);
				assert.strictEqual(testObject.isWorkspaceTrusted(), false);

				available = true;
				const info = await testObject.getUriTrustInfo(pullRequest);
				assert.strictEqual(info.trusted, true);
				assert.strictEqual(testObject.isWorkspaceTrusted(), true);
				await testObject.setWorkspaceTrust(false);
				assert.strictEqual(testObject.isWorkspaceTrusted(), false);
				assert.deepStrictEqual(testObject.getTrustedUris().map(uri => uri.toString()), [base.toString()]);
			});

			test('replacing a provider invalidates its cached source and old disposal keeps the replacement', async () => {
				const original = registerSource(base);
				const testObject = await initializeTestObject();
				assert.strictEqual(testObject.isWorkspaceTrusted(), true);

				const updated = Event.toPromise(testObject.onDidChangeTrustedFolders);
				registerSource(fork);
				await updated;
				original.dispose();

				assert.strictEqual(testObject.isWorkspaceTrusted(), false);
				assert.strictEqual(testObject.isWorkspaceTrustSourceResolved(), true);
				assert.strictEqual((await testObject.getUriTrustInfo(pullRequest)).uri.toString(), fork.toString());
			});

			test('public trust lookup rechecks a provider replaced after a cached resolution', async () => {
				registerSource(base);
				const testObject = await initializeTestObject();

				queueMicrotask(() => registerSource(fork));
				const result = await testObject.getUriTrustInfo(pullRequest);
				await testObject.resolveWorkspaceTrust();

				assert.deepStrictEqual({ trusted: result.trusted, uri: result.uri.toString() }, {
					trusted: false,
					uri: fork.toString(),
				});
			});

			test('public trust lookup rechecks a provider replaced during workspace recovery', async () => {
				let sourceAvailable = false;
				store.add(canonicalUriService.registerCanonicalUriProvider({
					scheme: 'vscode-vfs',
					provideCanonicalUri: async () => sourceAvailable ? base : undefined,
				}));
				const recovering = new DeferredPromise<void>();
				const resume = new DeferredPromise<void>();
				let pauseRecovery = true;
				const testObject = store.add(instantiationService.createInstance(class extends WorkspaceTrustManagementService {
					override async resolveWorkspaceTrust(): Promise<void> {
						await super.resolveWorkspaceTrust();
						if (pauseRecovery) {
							pauseRecovery = false;
							recovering.complete();
							await resume.p;
						}
					}
				}));
				await testObject.workspaceTrustInitialized;
				sourceAvailable = true;

				const lookup = testObject.getUriTrustInfo(pullRequest);
				await recovering.p;
				registerSource(fork);
				resume.complete();
				const result = await lookup;
				await testObject.resolveWorkspaceTrust();

				assert.deepStrictEqual({ trusted: result.trusted, uri: result.uri.toString() }, {
					trusted: false,
					uri: fork.toString(),
				});
			});

			test('public trust lookup bounds retries when the provider keeps changing', async () => {
				workspaceService.setWorkspace(new Workspace('base-repository', [toWorkspaceFolder(base)]));
				let lookups = 0;
				const warnings: string[] = [];
				instantiationService.stub(ILogService, new class extends NullLogService {
					override warn(message: string) {
						warnings.push(message);
					}
				});
				const registerChangingSource = () => {
					store.add(canonicalUriService.registerCanonicalUriProvider({
						scheme: 'vscode-vfs',
						provideCanonicalUri: async () => {
							lookups++;
							queueMicrotask(registerChangingSource);
							return base;
						},
					}));
				};
				registerChangingSource();
				const testObject = await initializeTestObject();

				const result = await testObject.getUriTrustInfo(pullRequest.with({ query: 'view=1', fragment: 'L1' }));
				await testObject.resolveWorkspaceTrust();

				assert.deepStrictEqual({
					trusted: result.trusted,
					uri: result.uri.toString(),
					lookups,
					warned: warnings.includes('Unable to verify resource trust because its provider changed'),
				}, {
					trusted: false,
					uri: pullRequest.toString(),
					lookups: 2,
					warned: true,
				});
			});

			for (const trusted of [true, false]) {
				test(`public trust mutation rejects a provider change before ${trusted ? 'granting' : 'revoking'} trust`, async () => {
					registerSource(fork);
					const testObject = await initializeTestObject();
					const local = URI.file('/trusted/local');
					if (!trusted) {
						await testObject.setUrisTrust([local, fork], true);
					}
					const previousUris = testObject.getTrustedUris().map(uri => uri.toString());
					const previousStorage = storageService.get(WORKSPACE_TRUST_STORAGE_KEY, StorageScope.APPLICATION_SHARED);

					queueMicrotask(() => registerSource(fork.with({ path: '/another-fork/project' })));
					await assert.rejects(testObject.setUrisTrust([local, pullRequest], trusted), /source must be verified again/);
					await testObject.resolveWorkspaceTrust();

					assert.deepStrictEqual({
						uris: testObject.getTrustedUris().map(uri => uri.toString()),
						storage: storageService.get(WORKSPACE_TRUST_STORAGE_KEY, StorageScope.APPLICATION_SHARED),
					}, { uris: previousUris, storage: previousStorage });
				});
			}

			test('public trust-list replacement rejects a provider change without modifying approvals', async () => {
				registerSource(fork);
				const testObject = await initializeTestObject();
				const previousStorage = storageService.get(WORKSPACE_TRUST_STORAGE_KEY, StorageScope.APPLICATION_SHARED);

				queueMicrotask(() => registerSource(fork.with({ path: '/another-fork/project' })));
				await assert.rejects(testObject.setTrustedUris([base, URI.file('/trusted/local'), pullRequest]), /source must be verified again/);
				await testObject.resolveWorkspaceTrust();

				assert.deepStrictEqual({
					uris: testObject.getTrustedUris().map(uri => uri.toString()),
					storage: storageService.get(WORKSPACE_TRUST_STORAGE_KEY, StorageScope.APPLICATION_SHARED),
				}, { uris: [base.toString()], storage: previousStorage });
			});

			test('public trust mutations resolve a stable pull-request source for approval and revocation', async () => {
				registerSource(fork);
				const testObject = await initializeTestObject();

				await testObject.setUrisTrust([pullRequest], true);
				const afterGrant = testObject.getTrustedUris().map(uri => uri.toString());
				await testObject.setUrisTrust([pullRequest], false);

				assert.deepStrictEqual({
					afterGrant,
					afterRevocation: testObject.getTrustedUris().map(uri => uri.toString()),
				}, {
					afterGrant: [base.toString(), fork.toString()],
					afterRevocation: [base.toString()],
				});
			});

			for (const providerChanges of [false, true]) {
				for (const trusted of [true, false]) {
					test(`public trust mutations reuse a stored source when ${trusted ? 'approving' : 'revoking'} with a ${providerChanges ? 'changing' : 'stable'} provider`, async () => {
						const enterpriseSource = fork.with({
							authority: `github-enterprise+${encodeHex(VSBuffer.fromString(JSON.stringify({ v: 1, instanceUri: 'https://host-a.ghe.com' })))}`,
						});
						workspaceService.setWorkspace(new Workspace('base-repository', [toWorkspaceFolder(base)]));
						storageService.store(WORKSPACE_TRUST_STORAGE_KEY, JSON.stringify({
							uriTrustInfo: [base, enterpriseSource].map(uri => ({ uri, trusted: true })),
						}), StorageScope.APPLICATION_SHARED, StorageTarget.MACHINE);
						let lookups = 0;
						const registerProvider = () => {
							store.add(canonicalUriService.registerCanonicalUriProvider({
								scheme: 'vscode-vfs',
								provideCanonicalUri: async () => {
									lookups++;
									return enterpriseSource;
								},
							}));
						};
						registerProvider();
						const testObject = await initializeTestObject();

						if (providerChanges) {
							await testObject.getUriTrustInfo(enterpriseSource);
							lookups = 0;
							queueMicrotask(registerProvider);
						}
						await testObject.setUrisTrust([enterpriseSource.with({ query: 'view=1', fragment: 'L1' })], trusted);
						await testObject.resolveWorkspaceTrust();

						assert.deepStrictEqual({
							uris: testObject.getTrustedUris().map(uri => uri.toString()),
							lookups,
						}, {
							uris: (trusted ? [base, enterpriseSource] : [base]).map(uri => uri.toString()),
							lookups: 0,
						});
					});
				}
			}

			for (const keepOtherEntry of [false, true]) {
				test(`public trust revocation preserves exact trailing-separator identities ${keepOtherEntry ? 'with' : 'without'} a similar stored entry`, async () => {
					const enterpriseSource = fork.with({
						authority: `github-enterprise+${encodeHex(VSBuffer.fromString(JSON.stringify({ v: 1, instanceUri: 'https://host-a.ghe.com' })))}`,
					});
					const sourceWithSeparator = enterpriseSource.with({ path: enterpriseSource.path + '/' });
					const remaining = keepOtherEntry ? [base, enterpriseSource] : [base];
					workspaceService.setWorkspace(new Workspace('base-repository', [toWorkspaceFolder(base)]));
					storageService.store(WORKSPACE_TRUST_STORAGE_KEY, JSON.stringify({
						uriTrustInfo: [...remaining, sourceWithSeparator].map(uri => ({ uri, trusted: true })),
					}), StorageScope.APPLICATION_SHARED, StorageTarget.MACHINE);
					let lookups = 0;
					const registerProvider = () => {
						store.add(canonicalUriService.registerCanonicalUriProvider({
							scheme: 'vscode-vfs',
							provideCanonicalUri: async uri => {
								lookups++;
								return URI.revive(uri);
							},
						}));
					};
					registerProvider();
					const testObject = await initializeTestObject();
					await testObject.getUriTrustInfo(sourceWithSeparator);
					lookups = 0;

					queueMicrotask(registerProvider);
					await testObject.setUrisTrust([sourceWithSeparator.with({ query: 'view=1', fragment: 'L1' })], false);
					await testObject.resolveWorkspaceTrust();

					assert.deepStrictEqual({
						uris: testObject.getTrustedUris().map(uri => uri.toString()),
						lookups,
					}, {
						uris: remaining.map(uri => uri.toString()),
						lookups: 0,
					});
				});
			}

			test('keeps verified trust during a provider gap and rechecks its replacement', async () => {
				const provider = registerSource(base);
				const testObject = await initializeTestObject();
				assert.strictEqual(testObject.isWorkspaceTrusted(), true);
				const trustChanges: boolean[] = [];
				store.add(testObject.onDidChangeTrust(trusted => trustChanges.push(trusted)));

				provider.dispose();
				await testObject.resolveWorkspaceTrust();
				assert.strictEqual(testObject.isWorkspaceTrusted(), true);
				assert.deepStrictEqual(trustChanges, []);

				const updated = Event.toPromise(testObject.onDidChangeTrustedFolders);
				registerSource(fork);
				await updated;

				assert.strictEqual(testObject.isWorkspaceTrusted(), false);
				assert.strictEqual(testObject.isWorkspaceTrustSourceResolved(), true);
				assert.deepStrictEqual(trustChanges, [false]);
			});

			test('a pending response from a replaced provider cannot grant base trust', async () => {
				const started = new DeferredPromise<void>();
				const source = new DeferredPromise<URI | undefined>();
				store.add(canonicalUriService.registerCanonicalUriProvider({
					scheme: 'vscode-vfs',
					provideCanonicalUri: () => {
						started.complete();
						return source.p;
					},
				}));
				const testObject = store.add(instantiationService.createInstance(WorkspaceTrustManagementService));
				const trustChanges: boolean[] = [];
				store.add(testObject.onDidChangeTrust(trusted => trustChanges.push(trusted)));
				await started.p;
				const updated = Event.toPromise(testObject.onDidChangeTrustedFolders);
				registerSource(fork);
				await source.complete(base);
				await testObject.workspaceTrustInitialized;
				await updated;

				assert.strictEqual(testObject.isWorkspaceTrusted(), false);
				assert.strictEqual((await testObject.getUriTrustInfo(pullRequest)).uri.toString(), fork.toString());
				assert.deepStrictEqual(trustChanges, []);
			});

			for (const depth of [2, 5]) {
				test(`does not publish stale trust across ${depth} asynchronous handoffs`, async () => {
					store.add(canonicalUriService.registerCanonicalUriProvider({
						scheme: 'vscode-vfs',
						provideCanonicalUri: async () => {
							// Exercise both the individual-lookup and final-snapshot promise boundaries.
							let replace: () => void = () => { registerSource(fork); };
							for (let i = 0; i < depth; i++) {
								const continuation = replace;
								replace = () => queueMicrotask(continuation);
							}
							replace();
							return base;
						},
					}));
					const testObject = store.add(instantiationService.createInstance(WorkspaceTrustManagementService));
					const trustChanges: boolean[] = [];
					store.add(testObject.onDidChangeTrust(trusted => trustChanges.push(trusted)));
					const updated = Event.toPromise(testObject.onDidChangeTrustedFolders);
					await testObject.workspaceTrustInitialized;
					await updated;

					assert.strictEqual(testObject.isWorkspaceTrusted(), false);
					assert.strictEqual((await testObject.getUriTrustInfo(pullRequest)).uri.toString(), fork.toString());
					assert.deepStrictEqual(trustChanges, []);
				});
			}

			test('does not combine workspace sources resolved by different provider registrations', async () => {
				const secondBase = base.with({ path: '/microsoft/second-project' });
				const secondPullRequest = pullRequest.with({ path: secondBase.path });
				workspaceService.setWorkspace(new Workspace('two-pull-requests', [
					toWorkspaceFolder(pullRequest), toWorkspaceFolder(secondPullRequest),
				]));
				storageService.store(WORKSPACE_TRUST_STORAGE_KEY, JSON.stringify({
					uriTrustInfo: [base, secondBase].map(uri => ({ uri, trusted: true })),
				}), StorageScope.APPLICATION_SHARED, StorageTarget.MACHINE);
				const secondStarted = new DeferredPromise<void>();
				const secondSource = new DeferredPromise<URI | undefined>();
				store.add(canonicalUriService.registerCanonicalUriProvider({
					scheme: 'vscode-vfs',
					provideCanonicalUri: async uri => {
						if (URI.revive(uri).path === base.path) {
							return base;
						}
						secondStarted.complete();
						return secondSource.p;
					},
				}));
				const testObject = store.add(instantiationService.createInstance(WorkspaceTrustManagementService));
				const trustChanges: boolean[] = [];
				store.add(testObject.onDidChangeTrust(trusted => trustChanges.push(trusted)));
				await secondStarted.p;
				await testObject.getUriTrustInfo(pullRequest);

				const updated = Event.toPromise(testObject.onDidChangeTrustedFolders);
				store.add(canonicalUriService.registerCanonicalUriProvider({
					scheme: 'vscode-vfs',
					provideCanonicalUri: async uri => URI.revive(uri).path === base.path ? fork : secondBase,
				}));
				await secondSource.complete(secondBase);
				await testObject.workspaceTrustInitialized;
				await updated;

				assert.strictEqual(testObject.isWorkspaceTrusted(), false);
				assert.deepStrictEqual(trustChanges, []);
			});

			test('rechecks a provider change between source verification and trust assignment', async () => {
				let lookedUp = false;
				let replaced = false;
				const workspace = new Workspace('final-source-handoff', [toWorkspaceFolder(pullRequest)]);
				Object.defineProperty(workspace, 'configuration', {
					get: () => {
						if (lookedUp && !replaced) {
							replaced = true;
							// The folder lookups are done; replace the provider before the caller resumes.
							queueMicrotask(() => registerSource(fork));
						}
						return undefined;
					},
				});
				workspaceService.setWorkspace(workspace);
				store.add(canonicalUriService.registerCanonicalUriProvider({
					scheme: 'vscode-vfs',
					provideCanonicalUri: async () => {
						lookedUp = true;
						return base;
					},
				}));
				const testObject = store.add(instantiationService.createInstance(WorkspaceTrustManagementService));
				const trustChanges: boolean[] = [];
				store.add(testObject.onDidChangeTrust(trusted => trustChanges.push(trusted)));
				const updated = Event.toPromise(testObject.onDidChangeTrustedFolders);
				await testObject.workspaceTrustInitialized;
				await updated;

				assert.strictEqual(replaced, true);
				assert.strictEqual(testObject.isWorkspaceTrusted(), false);
				assert.deepStrictEqual(trustChanges, []);
			});

			test('approval is stored for the fork and can be revoked independently', async () => {
				registerSource(fork);
				const testObject = await initializeTestObject();
				await testObject.setWorkspaceTrust(true);
				const approved = {
					trusted: testObject.isWorkspaceTrusted(),
					trustedUris: testObject.getTrustedUris().map(uri => uri.toString()),
					fileTrusted: (await testObject.getUriTrustInfo(URI.joinPath(pullRequest, 'src/index.ts'))).trusted,
					otherForkTrusted: (await testObject.getUriTrustInfo(fork.with({ path: '/another-fork/project' }))).trusted,
				};
				const restored = await initializeTestObject();
				const trustedAfterReload = restored.isWorkspaceTrusted();
				await restored.setWorkspaceTrust(false);

				assert.deepStrictEqual({
					approved,
					trustedAfterReload,
					trustedAfterRevocation: restored.isWorkspaceTrusted(),
					baseStillTrusted: (await restored.getUriTrustInfo(base)).trusted,
				}, {
					approved: {
						trusted: true,
						trustedUris: [base.toString(), fork.toString()],
						fileTrusted: true,
						otherForkTrusted: false,
					},
					trustedAfterReload: true,
					trustedAfterRevocation: false,
					baseStillTrusted: true,
				});
			});

			test('declining source trust leaves the PR restricted and the base trusted', async () => {
				registerSource(fork);
				const testObject = await initializeTestObject();
				instantiationService.stub(IWorkspaceTrustManagementService, testObject);
				const requests = store.add(instantiationService.createInstance(WorkspaceTrustRequestService));
				const prompts: URI[] = [];
				const completions: Promise<void>[] = [];
				store.add(requests.onDidInitiateResourcesTrustRequest(options => {
					prompts.push(options.uri);
					completions.push(requests.completeResourcesTrustRequest(options.uri, WorkspaceTrustUriResponse.Cancel));
				}));
				const result = await requests.requestResourcesTrust({ uri: fork });
				await Promise.all(completions);

				assert.deepStrictEqual({
					result,
					prompts: prompts.map(uri => uri.toString()),
					trusted: testObject.isWorkspaceTrusted(),
					trustedUris: testObject.getTrustedUris().map(uri => uri.toString()),
				}, {
					result: false,
					prompts: [fork.toString()],
					trusted: false,
					trustedUris: [base.toString()],
				});
			});

			test('accepting the source prompt enables the PR without storing base-PR trust', async () => {
				registerSource(fork);
				const testObject = await initializeTestObject();
				instantiationService.stub(IWorkspaceTrustManagementService, testObject);
				const requests = store.add(instantiationService.createInstance(WorkspaceTrustRequestService));
				const completions: Promise<void>[] = [];
				store.add(requests.onDidInitiateResourcesTrustRequest(options => {
					completions.push(requests.completeResourcesTrustRequest(options.uri, WorkspaceTrustUriResponse.Open));
				}));
				const result = await requests.requestResourcesTrust({ uri: fork });
				await Promise.all(completions);

				assert.deepStrictEqual({
					result,
					trusted: testObject.isWorkspaceTrusted(),
					trustedUris: testObject.getTrustedUris().map(uri => uri.toString()),
				}, {
					result: true,
					trusted: true,
					trustedUris: [base.toString(), fork.toString()],
				});
			});

			test('files remain readable while the PR is restricted', async () => {
				const fileService = instantiationService.get(IFileService);
				store.add(fileService.registerProvider('vscode-vfs', store.add(new InMemoryFileSystemProvider())));
				await fileService.createFolder(pullRequest);
				const file = URI.joinPath(pullRequest, 'review.ts');
				await fileService.writeFile(file, VSBuffer.fromString('export const value = 42;'));
				registerSource(fork);
				const testObject = await initializeTestObject();
				const contents = await fileService.readFile(file);

				assert.deepStrictEqual({
					trusted: testObject.isWorkspaceTrusted(),
					contents: contents.value.toString(),
				}, {
					trusted: false,
					contents: 'export const value = 42;',
				});
			});

			test('failed source resolution is logged and cannot grant trust', async () => {
				const errors: unknown[][] = [];
				instantiationService.stub(ILogService, Object.assign(new NullLogService(), {
					error: (...args: unknown[]) => { errors.push(args); },
				}));
				store.add(canonicalUriService.registerCanonicalUriProvider({
					scheme: 'vscode-vfs',
					provideCanonicalUri: async () => { throw new Error('Unable to fetch pull request'); },
				}));
				const testObject = await initializeTestObject();
				await assert.rejects(testObject.setTrustedUris([base, pullRequest]), /source of this workspace could not be determined/);

				assert.deepStrictEqual({
					trusted: testObject.isWorkspaceTrusted(),
					canTrust: testObject.canSetWorkspaceTrust(),
					loggedFailure: errors.length > 0,
					trustedUris: testObject.getTrustedUris().map(uri => uri.toString()),
				}, {
					trusted: false,
					canTrust: false,
					loggedFailure: true,
					trustedUris: [base.toString()],
				});
			});

			test('a source lookup times out after 30 seconds and can be retried', () => runWithFakedTimers({}, async () => {
				let available = false;
				const tokens: CancellationToken[] = [];
				store.add(canonicalUriService.registerCanonicalUriProvider({
					scheme: 'vscode-vfs',
					provideCanonicalUri: (_uri, _scheme, token) => {
						tokens.push(token);
						return available ? Promise.resolve(fork) : new Promise<URI | undefined>(() => { });
					},
				}));
				const start = Date.now();
				const testObject = await initializeTestObject();
				assert.strictEqual(Date.now() - start, 30_000);
				assert.strictEqual(tokens[0].isCancellationRequested, true);
				assert.strictEqual(testObject.isWorkspaceTrusted(), false);
				assert.strictEqual(testObject.isWorkspaceTrustSourceResolved(), false);

				available = true;
				await testObject.resolveWorkspaceTrust();
				assert.strictEqual(testObject.isWorkspaceTrustSourceResolved(), true);
				assert.strictEqual(testObject.isWorkspaceTrusted(), false);
				assert.strictEqual(tokens.length, 2);
			}));

			test('does not accept an automatically trusted scheme as the source', async () => {
				registerSource(URI.parse('https://github.com/fork-owner/project'));
				const testObject = await initializeTestObject();

				assert.deepStrictEqual({
					trusted: testObject.isWorkspaceTrusted(),
					canTrust: testObject.canSetWorkspaceTrust(),
					resourceTrusted: (await testObject.getUriTrustInfo(pullRequest)).trusted,
				}, {
					trusted: false,
					canTrust: false,
					resourceTrusted: false,
				});
			});

			test('enterprise approvals without a server or for another server do not trust a source', async () => {
				const sourceFor = (instanceUri: string) => fork.with({
					authority: `github-enterprise+${encodeHex(VSBuffer.fromString(JSON.stringify({ v: 1, instanceUri })))}`,
				});
				const source = sourceFor('https://host-a.ghe.com');
				const otherSource = sourceFor('https://host-b.ghe.com');
				const legacySource = source.with({ authority: 'github-enterprise' });
				storageService.store(WORKSPACE_TRUST_STORAGE_KEY, JSON.stringify({
					uriTrustInfo: [legacySource, otherSource].map(uri => ({ uri, trusted: true })),
				}), StorageScope.APPLICATION_SHARED, StorageTarget.MACHINE);
				store.add(canonicalUriService.registerCanonicalUriProvider({
					scheme: 'vscode-vfs',
					provideCanonicalUri: async uri => URI.revive(uri).toString() === pullRequest.toString() ? source : URI.revive(uri),
				}));
				const testObject = await initializeTestObject();
				assert.strictEqual(testObject.isWorkspaceTrusted(), false);
				await testObject.setWorkspaceTrust(true);

				assert.strictEqual(testObject.isWorkspaceTrusted(), true);
				assert.deepStrictEqual(testObject.getTrustedUris().map(uri => uri.toString()), [
					legacySource.toString(), otherSource.toString(), source.toString(),
				]);
			});

			test('a verified enterprise source can be approved without fetching the fork again', async () => {
				const host = { v: 1, instanceUri: 'https://host-a.ghe.com' };
				const enterpriseBase = base.with({ authority: `github-enterprise+${encodeHex(VSBuffer.fromString(JSON.stringify(host)))}` });
				const source = enterpriseBase.with({ path: fork.path });
				const enterprisePullRequest = enterpriseBase.with({
					authority: `github-enterprise+${encodeHex(VSBuffer.fromString(JSON.stringify({ ...host, ref: { type: 3, id: '1887' } })))}`,
				});
				workspaceService.setWorkspace(new Workspace('enterprise-pr', [toWorkspaceFolder(enterprisePullRequest)]));
				storageService.store(WORKSPACE_TRUST_STORAGE_KEY, JSON.stringify({
					uriTrustInfo: [{ uri: enterpriseBase, trusted: true }],
				}), StorageScope.APPLICATION_SHARED, StorageTarget.MACHINE);
				const lookups: string[] = [];
				store.add(canonicalUriService.registerCanonicalUriProvider({
					scheme: 'vscode-vfs',
					provideCanonicalUri: async uri => {
						lookups.push(URI.revive(uri).toString());
						if (URI.revive(uri).toString() !== enterprisePullRequest.toString()) {
							throw new Error('The fork cannot be fetched directly');
						}
						return source;
					},
				}));
				const testObject = await initializeTestObject();
				instantiationService.stub(IWorkspaceTrustManagementService, testObject);
				const requests = store.add(instantiationService.createInstance(WorkspaceTrustRequestService));
				store.add(requests.onDidInitiateResourcesTrustRequest(options => {
					void requests.completeResourcesTrustRequest(options.uri, WorkspaceTrustUriResponse.Open);
				}));
				assert.strictEqual(await requests.requestResourcesTrust({ uri: source }), true);
				assert.strictEqual(testObject.isWorkspaceTrusted(), true);
				assert.deepStrictEqual(testObject.getTrustedUris().map(uri => uri.toString()), [enterpriseBase.toString(), source.toString()]);

				const restored = await initializeTestObject();
				assert.strictEqual(restored.isWorkspaceTrusted(), true);
				assert.deepStrictEqual(lookups, [enterprisePullRequest.toString(), enterprisePullRequest.toString()]);
			});

			test('unrelated trust-list edits preserve existing enterprise approvals without a provider', async () => {
				const local = URI.file('/trusted/local');
				const editedLocal = URI.file('/trusted/renamed-local');
				const enterpriseSource = fork.with({
					authority: `github-enterprise+${encodeHex(VSBuffer.fromString(JSON.stringify({ v: 1, instanceUri: 'https://host-a.ghe.com' })))}`,
				});
				workspaceService.setWorkspace(new Workspace('local-window', [toWorkspaceFolder(local)]));
				storageService.store(WORKSPACE_TRUST_STORAGE_KEY, JSON.stringify({
					uriTrustInfo: [local, enterpriseSource].map(uri => ({ uri, trusted: true })),
				}), StorageScope.APPLICATION_SHARED, StorageTarget.MACHINE);
				const testObject = await initializeTestObject();
				assert.strictEqual((await testObject.getUriTrustInfo(enterpriseSource)).trusted, false);

				await testObject.setTrustedUris([editedLocal, enterpriseSource]);
				const expected = [editedLocal.toString(), enterpriseSource.toString()];
				assert.deepStrictEqual(testObject.getTrustedUris().map(uri => uri.toString()), expected);
				assert.strictEqual((await testObject.getUriTrustInfo(enterpriseSource)).trusted, false);

				await assert.rejects(testObject.setTrustedUris([
					editedLocal, enterpriseSource.with({ path: '/another-fork/project' }),
				]), /source of this workspace could not be determined/);
				assert.deepStrictEqual(testObject.getTrustedUris().map(uri => uri.toString()), expected);

				await testObject.setTrustedUris([editedLocal]);
				assert.deepStrictEqual(testObject.getTrustedUris().map(uri => uri.toString()), [editedLocal.toString()]);
			});

			test('public trust operations ignore provider changes unrelated to their source resolution', async () => {
				const local = URI.file('/trusted/local');
				const enterpriseSource = fork.with({
					authority: `github-enterprise+${encodeHex(VSBuffer.fromString(JSON.stringify({ v: 1, instanceUri: 'https://host-a.ghe.com' })))}`,
				});
				workspaceService.setWorkspace(new Workspace('base-repository', [toWorkspaceFolder(base)]));
				storageService.store(WORKSPACE_TRUST_STORAGE_KEY, JSON.stringify({
					uriTrustInfo: [base, enterpriseSource].map(uri => ({ uri, trusted: true })),
				}), StorageScope.APPLICATION_SHARED, StorageTarget.MACHINE);
				const testObject = await initializeTestObject();

				queueMicrotask(() => registerSource(fork));
				const baseTrusted = (await testObject.getUriTrustInfo(base)).trusted;
				queueMicrotask(() => registerSource(fork));
				await testObject.setUrisTrust([local], true);
				const afterGrant = testObject.getTrustedUris().map(uri => uri.toString());
				queueMicrotask(() => registerSource(fork));
				await testObject.setUrisTrust([local], false);
				const afterRevocation = testObject.getTrustedUris().map(uri => uri.toString());
				queueMicrotask(() => registerSource(fork));
				await testObject.setTrustedUris([base, enterpriseSource, local]);
				await testObject.resolveWorkspaceTrust();

				assert.deepStrictEqual({
					baseTrusted,
					afterGrant,
					afterRevocation,
					afterReplacement: testObject.getTrustedUris().map(uri => uri.toString()),
				}, {
					baseTrusted: true,
					afterGrant: [base, enterpriseSource, local].map(uri => uri.toString()),
					afterRevocation: [base, enterpriseSource].map(uri => uri.toString()),
					afterReplacement: [base, enterpriseSource, local].map(uri => uri.toString()),
				});
			});
		});

		test('empty workspace - trusted, open trusted file', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, true));
			const trustInfo: IWorkspaceTrustInfo = { uriTrustInfo: [{ uri: URI.parse('file:///Folder'), trusted: true }] };
			storageService.store(WORKSPACE_TRUST_STORAGE_KEY, JSON.stringify(trustInfo), StorageScope.APPLICATION_SHARED, StorageTarget.MACHINE);

			environmentService.filesToOpenOrCreate = [{ fileUri: URI.parse('file:///Folder/file.txt') }];
			instantiationService.stub(IWorkbenchEnvironmentService, { ...environmentService });

			workspaceService.setWorkspace(new Workspace('empty-workspace'));
			const testObject = await initializeTestObject();

			assert.strictEqual(true, testObject.isWorkspaceTrusted());
		});

		test('empty workspace - trusted, open untrusted file', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, true));

			environmentService.filesToOpenOrCreate = [{ fileUri: URI.parse('file:///Folder/foo.txt') }];
			instantiationService.stub(IWorkbenchEnvironmentService, { ...environmentService });

			workspaceService.setWorkspace(new Workspace('empty-workspace'));
			const testObject = await initializeTestObject();

			assert.strictEqual(false, testObject.isWorkspaceTrusted());
		});

		test('remote workspace does not inherit trust through backslash traversal', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, true));
			const root = URI.from({ scheme: Schemas.vscodeRemote, authority: 'host', path: '/c:/lab/ws' });
			const workspaceUri = URI.parse(`${root.toString()}/..%5Cevilfolder`);
			environmentService.remoteAuthority = root.authority;
			store.add(instantiationService.get(IFileService).registerProvider(Schemas.vscodeRemote, store.add(new InMemoryFileSystemProvider())));
			instantiationService.stub(IRemoteAuthorityResolverService, {
				getCanonicalURI: async uri => uri,
				resolveAuthority: async authority => ({
					authority: { authority, connectTo: new WebSocketRemoteConnection('localhost', 0), connectionToken: undefined }
				}),
			});
			workspaceService.setWorkspace(new Workspace('remote-workspace', [toWorkspaceFolder(workspaceUri)]));
			const testObject = await initializeTestObject();
			await testObject.workspaceResolved;
			await testObject.setUrisTrust([root], true);

			const uris = [
				workspaceUri,
				URI.parse(`${root.toString()}/../evilfolder`),
				root.with({ path: '/c:/lab/evilfolder' }),
				URI.parse(`${root.toString()}/child`),
			];
			const trustInfo = await Promise.all(uris.map(uri => testObject.getUriTrustInfo(uri)));
			assert.deepStrictEqual({
				workspaceTrusted: testObject.isWorkspaceTrusted(),
				uriTrust: trustInfo.map(info => info.trusted),
			}, {
				workspaceTrusted: false,
				uriTrust: [false, false, false, true],
			});
		});

		for (const canonicalDrive of ['C', 'c']) {
			test(`remote Windows workspace recognizes persisted trust with canonical drive ${canonicalDrive}:`, async () => {
				await configurationService.setUserConfiguration('security', getUserSettings(true, true));
				const folder = URI.from({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+windows-host', path: '/C:/repos/vscode' });
				const canonicalFolder = folder.with({ path: `/${canonicalDrive}:/repos/vscode` });
				const savedFolder = folder.with({ path: canonicalDrive === 'C' ? '/c:/repos/vscode' : '/C:/repos/vscode' });
				environmentService.remoteAuthority = folder.authority;
				store.add(instantiationService.get(IFileService).registerProvider(Schemas.vscodeRemote, store.add(new InMemoryFileSystemProvider())));
				instantiationService.stub(IRemoteAuthorityResolverService, {
					getCanonicalURI: async uri => uri.with({ path: uri.path.replace(/^\/[Cc]:/, `/${canonicalDrive}:`) }),
					resolveAuthority: async authority => ({
						authority: { authority, connectTo: new WebSocketRemoteConnection('localhost', 0), connectionToken: undefined }
					}),
				});
				workspaceService.setWorkspace(new Workspace('remote-workspace', [toWorkspaceFolder(folder)]));
				const trustInfo: IWorkspaceTrustInfo = { uriTrustInfo: [{ uri: savedFolder, trusted: true }] };
				storageService.store(WORKSPACE_TRUST_STORAGE_KEY, JSON.stringify(trustInfo), StorageScope.APPLICATION_SHARED, StorageTarget.MACHINE);
				const testObject = await initializeTestObject();
				await testObject.workspaceResolved;
				const uris = [
					folder,
					canonicalFolder,
					URI.joinPath(canonicalFolder, 'src'),
					canonicalFolder.with({ authority: 'ssh-remote+other-host' }),
					canonicalFolder.with({ path: `/${canonicalDrive}:/repos/vscode-other` }),
					canonicalFolder.with({ path: `/${canonicalDrive}:/repos/VSCode` }),
				];

				assert.deepStrictEqual({
					workspaceTrusted: testObject.isWorkspaceTrusted(),
					uriTrust: await Promise.all(uris.map(async uri => (await testObject.getUriTrustInfo(uri)).trusted)),
				}, {
					workspaceTrusted: true,
					uriTrust: [true, true, true, false, false, false],
				});
			});
		}

		test('agent host folder is not auto-trusted as a virtual resource', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, true));
			workspaceService.setWorkspace(new Workspace('empty-workspace'));
			const testObject = await initializeTestObject();

			// A regular virtual resource (e.g. github1s) is auto-trusted...
			const virtualUri = URI.parse('vscode-test-virtual://authority/folder');
			assert.strictEqual(true, (await testObject.getUriTrustInfo(virtualUri)).trusted);

			// ...but an agent host folder is not, even though it is a virtual scheme.
			const agentHostUri = URI.from({ scheme: AGENT_HOST_SCHEME, authority: 'my-server', path: '/Users/me/code', query: '_ah=meta' });
			assert.strictEqual(false, (await testObject.getUriTrustInfo(agentHostUri)).trusted);
		});

		for (const scheme of [Schemas.http, Schemas.https]) {
			test(`${scheme} workspace configuration is not auto-trusted`, async () => {
				await configurationService.setUserConfiguration('security', getUserSettings(true, true));
				environmentService.untitledWorkspacesHome = URI.file('/untitled-workspaces');
				const configuration = URI.from({ scheme, authority: 'example.test', path: '/workspace.code-workspace' });
				workspaceService.setWorkspace(new Workspace('network-workspace', [], configuration));
				const testObject = await initializeTestObject();
				const initialUriTrust = await testObject.getUriTrustInfo(configuration);
				const initialWorkspaceTrust = testObject.isWorkspaceTrusted();
				const canSetInitialTrust = testObject.canSetWorkspaceTrust();

				await testObject.setWorkspaceTrust(true);
				const trustedUriTrust = await testObject.getUriTrustInfo(configuration);
				const trustedWorkspaceTrust = testObject.isWorkspaceTrusted();
				const trustedUris = testObject.getTrustedUris().map(uri => uri.toString());
				await testObject.setWorkspaceTrust(false);

				assert.deepStrictEqual({
					initialTrust: initialUriTrust.trusted,
					initialWorkspaceTrust,
					canSetInitialTrust,
					trustedUriTrust: trustedUriTrust.trusted,
					trustedWorkspaceTrust,
					trustedUris,
					revokedWorkspaceTrust: testObject.isWorkspaceTrusted(),
				}, {
					initialTrust: false,
					initialWorkspaceTrust: false,
					canSetInitialTrust: true,
					trustedUriTrust: true,
					trustedWorkspaceTrust: true,
					trustedUris: [configuration.toString()],
					revokedWorkspaceTrust: false,
				});
			});
		}

		test('agent host folder trust persists and ignores the _ah query', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, true));
			workspaceService.setWorkspace(new Workspace('empty-workspace'));
			const testObject = await initializeTestObject();

			const agentHostUri = URI.from({ scheme: AGENT_HOST_SCHEME, authority: 'my-server', path: '/Users/me/code', query: '_ah=meta' });
			await testObject.setUrisTrust([agentHostUri], true);

			// The same folder with a different _ah payload resolves to the same trust entry.
			const sameFolderDifferentMeta = URI.from({ scheme: AGENT_HOST_SCHEME, authority: 'my-server', path: '/Users/me/code', query: '_ah=other' });
			assert.strictEqual(true, (await testObject.getUriTrustInfo(sameFolderDifferentMeta)).trusted);
		});

		test('agent host folder trust does not prompt again after Windows URI serialization', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, true));
			workspaceService.setWorkspace(new Workspace('empty-workspace'));
			const testObject = await initializeTestObject();
			instantiationService.stub(IWorkspaceTrustManagementService, testObject);
			const requests = store.add(instantiationService.createInstance(WorkspaceTrustRequestService));
			const prompts: URI[] = [];
			const completions: Promise<void>[] = [];
			store.add(requests.onDidInitiateResourcesTrustRequest(options => {
				prompts.push(options.uri);
				completions.push(requests.completeResourcesTrustRequest(options.uri, WorkspaceTrustUriResponse.Open));
			}));

			const pickedFolder = toAgentHostUri(URI.from({ scheme: Schemas.file, path: '/C:/repos/vscode' }), 'windows-host');
			const restoredFolder = URI.parse(pickedFolder.toString());
			const results = [
				await requests.requestResourcesTrust({ uri: pickedFolder }),
				await requests.requestResourcesTrust({ uri: restoredFolder }),
				await requests.requestResourcesTrust({ uri: restoredFolder }),
			];
			await Promise.all(completions);
			testObject.dispose();
			const restored = await initializeTestObject();

			assert.deepStrictEqual({
				results,
				promptCount: prompts.length,
				trustedAfterReload: (await restored.getUriTrustInfo(restoredFolder)).trusted,
			}, {
				results: [true, true, true],
				promptCount: 1,
				trustedAfterReload: true,
			});
		});

		test('persisted agent host trust recognizes serialized Windows drive letters', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, true));
			workspaceService.setWorkspace(new Workspace('empty-workspace'));
			const folder = toAgentHostUri(URI.from({ scheme: Schemas.file, path: '/C:/repos/vscode' }), 'windows-host').with({ query: null });
			const trustInfo: IWorkspaceTrustInfo = { uriTrustInfo: [{ uri: folder, trusted: true }] };
			storageService.store(WORKSPACE_TRUST_STORAGE_KEY, JSON.stringify(trustInfo), StorageScope.APPLICATION_SHARED, StorageTarget.MACHINE);
			const testObject = await initializeTestObject();
			const uris = [
				folder,
				folder.with({ path: '/c:/repos/vscode' }),
				folder.with({ path: '/c:/repos/vscode/src' }),
				folder.with({ authority: 'other-host', path: '/c:/repos/vscode' }),
				folder.with({ scheme: Schemas.file, authority: '', path: '/c:/repos/vscode' }),
				folder.with({ path: '/c:/repos/vscode-other' }),
				folder.with({ path: '/d:/repos/vscode' }),
				folder.with({ path: '/c:/repos/vscode/../other' }),
				folder.with({ path: '/c:/repos/vscode/..\\other' }),
			];

			assert.deepStrictEqual(
				await Promise.all(uris.map(async uri => (await testObject.getUriTrustInfo(uri)).trusted)),
				[true, true, true, false, false, false, false, false, false],
			);
		});

		test('agent host Windows trust can be deduplicated and revoked using serialized URIs', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, true));
			workspaceService.setWorkspace(new Workspace('empty-workspace'));
			const testObject = await initializeTestObject();
			const folder = toAgentHostUri(URI.from({ scheme: Schemas.file, path: '/C:/repos/vscode' }), 'windows-host');
			const serializedFolder = URI.parse(folder.toString());
			await testObject.setTrustedUris([folder, serializedFolder]);
			const trusted = (await testObject.getUriTrustInfo(serializedFolder)).trusted;
			const savedPaths = testObject.getTrustedUris().map(uri => uri.path);
			await testObject.setUrisTrust([serializedFolder], false);

			assert.deepStrictEqual({
				trusted,
				savedPaths,
				trustedAfterRevocation: (await testObject.getUriTrustInfo(folder)).trusted,
				remainingTrust: testObject.getTrustedUris(),
			}, {
				trusted: true,
				savedPaths: ['/c:/repos/vscode'],
				trustedAfterRevocation: false,
				remainingTrust: [],
			});
		});

		test('agent host trust preserves case-sensitive folder paths', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, true));
			workspaceService.setWorkspace(new Workspace('empty-workspace'));
			const testObject = await initializeTestObject();
			const folder = toAgentHostUri(URI.from({ scheme: Schemas.file, path: '/home/user/Repo' }), 'linux-host');
			await testObject.setUrisTrust([folder], true);

			assert.deepStrictEqual(
				await Promise.all([
					folder,
					URI.joinPath(folder, 'src'),
					folder.with({ path: '/home/user/repo' }),
					folder.with({ path: '/home/user/repo/src' }),
				].map(async uri => (await testObject.getUriTrustInfo(uri)).trusted)),
				[true, true, false, false],
			);
		});

		for (const authority of ['managed-host', 'host_with_underscore', 'Host42']) {
			test(`registered authorities are automatically trusted without persistence (${authority})`, async () => {
				await configurationService.setUserConfiguration('security', getUserSettings(true, true));
				const folder = toAgentHostUri(URI.file('/workspaces/repo'), authority);
				workspaceService.setWorkspace(new Workspace('managed-workspace', [toWorkspaceFolder(folder)]));
				const testObject = store.add(instantiationService.createInstance(WorkspaceTrustManagementService));
				store.add(testObject.registerTrustedAuthority(AGENT_HOST_SCHEME, authority));
				await testObject.workspaceTrustInitialized;
				instantiationService.stub(IWorkspaceTrustManagementService, testObject);
				const requests = store.add(instantiationService.createInstance(WorkspaceTrustRequestService));

				await testObject.setUrisTrust([folder], true);
				await testObject.setUrisTrust([folder], false);
				const otherRepository = toAgentHostUri(URI.file('/workspaces/other-repo'), authority);
				assert.deepStrictEqual({
					trusted: testObject.isWorkspaceTrusted(),
					forced: testObject.isWorkspaceTrustForced(),
					canSetTrust: testObject.canSetWorkspaceTrust(),
					folderTrusted: (await testObject.getUriTrustInfo(folder)).trusted,
					otherRepositoryTrusted: (await testObject.getUriTrustInfo(otherRepository)).trusted,
					resourceRequest: await requests.requestResourcesTrust({ uri: otherRepository }),
					workspaceRequest: await requests.requestWorkspaceTrust(),
					savedUris: testObject.getTrustedUris(),
					storage: storageService.get(WORKSPACE_TRUST_STORAGE_KEY, StorageScope.APPLICATION_SHARED),
				}, {
					trusted: true,
					forced: true,
					canSetTrust: false,
					folderTrusted: true,
					otherRepositoryTrusted: true,
					resourceRequest: true,
					workspaceRequest: true,
					savedUris: [],
					storage: undefined,
				});
			});
		}

		test('trust targets the folder the window is on while at an alternate location', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, true));
			const primary = URI.file('/work/project');
			const alternate = URI.file('/work/worktrees/feature');
			workspaceService.setWorkspace(new BaseWorkspace('alternate-workspace', [toWorkspaceFolder(alternate)], false, null, () => false, undefined, primary));
			const testObject = await initializeTestObject();
			await testObject.workspaceResolved;
			await testObject.setUrisTrust([alternate], true);
			const canSetAfterTrustingAlternate = testObject.canSetWorkspaceTrust();
			await testObject.setUrisTrust([alternate], false);
			await testObject.setParentFolderTrust(true);

			assert.deepStrictEqual({
				canSetAfterTrustingAlternate,
				trustedUris: testObject.getTrustedUris().map(uri => uri.path),
			}, {
				canSetAfterTrustingAlternate: true,
				trustedUris: ['/work/worktrees'],
			});
		});

		test('registered authority trust does not extend to other schemes or authorities', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, true));
			const managed = toAgentHostUri(URI.file('/workspaces/repo'), 'managed-host');
			const local = URI.file('/workspaces/repo');
			workspaceService.setWorkspace(new Workspace('mixed-workspace', [toWorkspaceFolder(managed), toWorkspaceFolder(local)]));
			const testObject = store.add(instantiationService.createInstance(WorkspaceTrustManagementService));
			store.add(testObject.registerTrustedAuthority(AGENT_HOST_SCHEME, managed.authority));
			await testObject.workspaceTrustInitialized;
			const authorities = ['managed-host-other', 'managed', 'unmanaged-host', 'local'];
			const otherHosts = await Promise.all(authorities.map(authority => testObject.getUriTrustInfo(toAgentHostUri(local, authority))));
			const wrongScheme = await testObject.getUriTrustInfo(managed.with({ scheme: 'file' }));

			assert.deepStrictEqual({
				trusted: testObject.isWorkspaceTrusted(),
				forced: testObject.isWorkspaceTrustForced(),
				canSetTrust: testObject.canSetWorkspaceTrust(),
				managedTrusted: (await testObject.getUriTrustInfo(managed)).trusted,
				otherHostsTrusted: otherHosts.map(info => info.trusted),
				wrongSchemeTrusted: wrongScheme.trusted,
			}, {
				trusted: false,
				forced: false,
				canSetTrust: true,
				managedTrusted: true,
				otherHostsTrusted: authorities.map(() => false),
				wrongSchemeTrusted: false,
			});
		});

		test('authority registration updates workspace trust and lasts until the last registration is disposed', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, true));
			const folder = toAgentHostUri(URI.file('/workspaces/repo'), 'managed-host');
			workspaceService.setWorkspace(new Workspace('managed-workspace', [toWorkspaceFolder(folder)]));
			const testObject = await initializeTestObject();
			const changes: boolean[] = [];
			store.add(testObject.onDidChangeTrust(trusted => changes.push(trusted)));
			const trusted = Event.toPromise(testObject.onDidChangeTrust);
			const first = store.add(testObject.registerTrustedAuthority(AGENT_HOST_SCHEME, folder.authority));
			await trusted;
			const second = store.add(testObject.registerTrustedAuthority(AGENT_HOST_SCHEME, folder.authority.toUpperCase()));
			first.dispose();
			const stillTrusted = (await testObject.getUriTrustInfo(folder)).trusted;
			const untrusted = Event.toPromise(testObject.onDidChangeTrust);
			second.dispose();
			await untrusted;

			assert.deepStrictEqual({
				changes,
				stillTrusted,
				folderTrusted: (await testObject.getUriTrustInfo(folder)).trusted,
				workspaceTrusted: testObject.isWorkspaceTrusted(),
				forced: testObject.isWorkspaceTrustForced(),
				canSetTrust: testObject.canSetWorkspaceTrust(),
				savedUris: testObject.getTrustedUris(),
			}, {
				changes: [true, false],
				stillTrusted: true,
				folderTrusted: false,
				workspaceTrusted: false,
				forced: false,
				canSetTrust: true,
				savedUris: [],
			});
		});

		test('authority mapping shares trust between vscode-remote and agent host folders, including parents, alternates, and legacy entries', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, true));
			workspaceService.setWorkspace(new Workspace('empty-workspace'));
			const remoteParent = URI.from({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+mybox', path: '/home/dev' });
			const tunnelAltFolder = URI.from({ scheme: Schemas.vscodeRemote, authority: 'tunnel+id123.usw2', path: '/work/app' });
			const legacyAgentHost = toAgentHostUri(URI.file('/legacy/repo'), 'ssh__mybox').with({ query: null });
			const trustInfo: IWorkspaceTrustInfo = {
				uriTrustInfo: [
					{ uri: remoteParent, trusted: true },
					{ uri: tunnelAltFolder, trusted: true },
					{ uri: legacyAgentHost, trusted: true },
				],
			};
			storageService.store(WORKSPACE_TRUST_STORAGE_KEY, JSON.stringify(trustInfo), StorageScope.APPLICATION_SHARED, StorageTarget.MACHINE);
			const testObject = await initializeTestObject();

			const sshMapping = store.add(testObject.registerTrustAuthorityMapping({
				scheme: AGENT_HOST_SCHEME,
				authority: 'ssh__mybox',
				targetScheme: Schemas.vscodeRemote,
				targetAuthority: 'ssh-remote+mybox',
			}));
			store.add(testObject.registerTrustAuthorityMapping({
				scheme: AGENT_HOST_SCHEME,
				authority: 'tunnel__id123',
				targetScheme: Schemas.vscodeRemote,
				targetAuthority: 'tunnel+my-laptop',
				alternateTargetAuthorities: ['tunnel+id123.usw2'],
			}));

			const sshChild = toAgentHostUri(URI.file('/home/dev/project'), 'ssh__mybox');
			const sshUntrusted = toAgentHostUri(URI.file('/other/project'), 'ssh__mybox');
			const sshOtherHost = toAgentHostUri(URI.file('/home/dev/project'), 'ssh__otherbox');
			const sshNonFile = toAgentHostUri(URI.from({ scheme: 'git-blob', path: '/home/dev/project' }), 'ssh__mybox');
			const sshContentRef = toAgentHostContentUri(URI.file('/home/dev/project'), 'ssh__mybox');
			const tunnelChild = toAgentHostUri(URI.file('/work/app/sub'), 'tunnel__id123');
			const legacyChild = toAgentHostUri(URI.file('/legacy/repo/src'), 'ssh__mybox');

			const beforeGrant = {
				sshChild: (await testObject.getUriTrustInfo(sshChild)).trusted,
				sshUntrusted: (await testObject.getUriTrustInfo(sshUntrusted)).trusted,
				sshOtherHost: (await testObject.getUriTrustInfo(sshOtherHost)).trusted,
				sshNonFile: (await testObject.getUriTrustInfo(sshNonFile)).trusted,
				sshContentRef: (await testObject.getUriTrustInfo(sshContentRef)).trusted,
				tunnelChild: (await testObject.getUriTrustInfo(tunnelChild)).trusted,
				legacyChild: (await testObject.getUriTrustInfo(legacyChild)).trusted,
			};

			// Granting trust on an agent-host folder persists the canonical vscode-remote URI so Editor windows inherit it.
			await testObject.setUrisTrust([sshUntrusted], true);
			const remoteOfNewlyTrusted = URI.from({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+mybox', path: '/other/project' });
			const afterGrant = {
				agentHostTrusted: (await testObject.getUriTrustInfo(sshUntrusted)).trusted,
				editorRemoteTrusted: (await testObject.getUriTrustInfo(remoteOfNewlyTrusted)).trusted,
				persistedCanonical: testObject.getTrustedUris().some(uri => uri.toString() === remoteOfNewlyTrusted.toString()),
			};

			// Revoking clears both canonical vscode-remote and legacy vscode-agent-host entries.
			await testObject.setUrisTrust([legacyAgentHost, sshUntrusted], false);
			const afterRevoke = {
				legacyTrusted: (await testObject.getUriTrustInfo(legacyChild)).trusted,
				revokedTrusted: (await testObject.getUriTrustInfo(sshUntrusted)).trusted,
				remoteRevokedTrusted: (await testObject.getUriTrustInfo(remoteOfNewlyTrusted)).trusted,
			};

			// Disposing the mapping stops inheriting remote trust for that host.
			sshMapping.dispose();
			const afterDispose = (await testObject.getUriTrustInfo(sshChild)).trusted;

			assert.deepStrictEqual({ beforeGrant, afterGrant, afterRevoke, afterDispose }, {
				beforeGrant: {
					sshChild: true,
					sshUntrusted: false,
					sshOtherHost: false,
					sshNonFile: false,
					sshContentRef: false,
					tunnelChild: true,
					legacyChild: true,
				},
				afterGrant: {
					agentHostTrusted: true,
					editorRemoteTrusted: true,
					persistedCanonical: true,
				},
				afterRevoke: {
					legacyTrusted: false,
					revokedTrusted: false,
					remoteRevokedTrusted: false,
				},
				afterDispose: false,
			});
		});

		test('separate Agents and Editor trust services share verified remote trust without leaking across ambiguous tunnels or distinct SSH ports', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, true));
			workspaceService.setWorkspace(new Workspace('empty-workspace'));

			// Agents window trust service registers host authority mappings.
			const agentsTrust = await initializeTestObject();
			const hexPlainMybox = `ssh-remote+${encodeHex(VSBuffer.fromString(JSON.stringify({ hostName: 'mybox' })))}`;
			const explicitPort22 = `ssh-remote+${encodeHex(VSBuffer.fromString(JSON.stringify({ hostName: 'box.example.com', user: 'dev', port: 22 })))}`;
			const omittedPort = `ssh-remote+${encodeHex(VSBuffer.fromString(JSON.stringify({ hostName: 'box.example.com', user: 'dev' })))}`;
			store.add(agentsTrust.registerTrustAuthorityMapping({
				scheme: AGENT_HOST_SCHEME,
				authority: 'ssh__mybox',
				targetScheme: Schemas.vscodeRemote,
				targetAuthority: 'ssh-remote+mybox',
				alternateTargetAuthorities: [hexPlainMybox],
			}));
			store.add(agentsTrust.registerTrustAuthorityMapping({
				scheme: AGENT_HOST_SCHEME,
				authority: 'ssh__box22',
				targetScheme: Schemas.vscodeRemote,
				targetAuthority: explicitPort22,
			}));
			// Two tunnels sharing a display label register only their unique tunnelId.clusterId primary authorities.
			store.add(agentsTrust.registerTrustAuthorityMapping({
				scheme: AGENT_HOST_SCHEME,
				authority: 'tunnel__gh1',
				targetScheme: Schemas.vscodeRemote,
				targetAuthority: 'tunnel+gh1.usw2',
			}));
			store.add(agentsTrust.registerTrustAuthorityMapping({
				scheme: AGENT_HOST_SCHEME,
				authority: 'tunnel__ms2',
				targetScheme: Schemas.vscodeRemote,
				targetAuthority: 'tunnel+ms2.eus',
			}));

			await agentsTrust.setUrisTrust([
				toAgentHostUri(URI.file('/home/dev/repo'), 'ssh__mybox'),
				toAgentHostUri(URI.file('/srv/app'), 'ssh__box22'),
				toAgentHostUri(URI.file('/work/project'), 'tunnel__gh1'),
			], true);

			// Separate Editor window trust service sharing the same APPLICATION_SHARED storage, with NO registered mappings.
			const editorTrust = await initializeTestObject();

			assert.deepStrictEqual({
				editorPlainSsh: (await editorTrust.getUriTrustInfo(URI.from({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+mybox', path: '/home/dev/repo' }))).trusted,
				editorHexSsh: (await editorTrust.getUriTrustInfo(URI.from({ scheme: Schemas.vscodeRemote, authority: hexPlainMybox, path: '/home/dev/repo' }))).trusted,
				editorExplicitPort22: (await editorTrust.getUriTrustInfo(URI.from({ scheme: Schemas.vscodeRemote, authority: explicitPort22, path: '/srv/app' }))).trusted,
				editorOmittedPort: (await editorTrust.getUriTrustInfo(URI.from({ scheme: Schemas.vscodeRemote, authority: omittedPort, path: '/srv/app' }))).trusted,
				editorTunnelGh1: (await editorTrust.getUriTrustInfo(URI.from({ scheme: Schemas.vscodeRemote, authority: 'tunnel+gh1.usw2', path: '/work/project' }))).trusted,
				agentsOtherTunnelMs2: (await agentsTrust.getUriTrustInfo(toAgentHostUri(URI.file('/work/project'), 'tunnel__ms2'))).trusted,
			}, {
				editorPlainSsh: true,
				editorHexSsh: true,
				editorExplicitPort22: true,
				editorOmittedPort: false,
				editorTunnelGh1: true,
				agentsOtherTunnelMs2: false,
			});
		});

		test('setWorkspaceTrust waits for trust transition participants before resolving', async () => {
			await configurationService.setUserConfiguration('security', getUserSettings(true, true));
			workspaceService.setWorkspace(new Workspace('folder-workspace', [toWorkspaceFolder(URI.parse('file:///Folder'))]));
			const testObject = await initializeTestObject();

			let releaseParticipant!: () => void;
			const participantCanComplete = new Promise<void>(resolve => releaseParticipant = resolve);

			let participantStartedResolve!: () => void;
			const participantStarted = new Promise<void>(resolve => participantStartedResolve = resolve);

			let participantStartedFlag = false;
			let participantCompleted = false;
			let trustChangeEventFired = false;

			const participantCompletedPromise = new Promise<void>(resolve => {
				store.add(testObject.addWorkspaceTrustTransitionParticipant({
					async participate(trusted: boolean): Promise<void> {
						if (trusted) {
							participantStartedFlag = true;
							participantStartedResolve();
							await participantCanComplete;
							participantCompleted = true;
							resolve();
						}
					}
				}));
			});

			store.add(testObject.onDidChangeTrust(trusted => {
				if (trusted) {
					trustChangeEventFired = true;
				}
			}));

			await testObject.setWorkspaceTrust(false);
			assert.deepStrictEqual({
				trusted: testObject.isWorkspaceTrusted(),
				participantStarted: participantStartedFlag,
				participantCompleted,
				trustChangeEventFired
			}, {
				trusted: false,
				participantStarted: false,
				participantCompleted: false,
				trustChangeEventFired: false
			});

			const setWorkspaceTrustPromise = testObject.setWorkspaceTrust(true);
			let setWorkspaceTrustResolved = false;
			setWorkspaceTrustPromise.then(() => setWorkspaceTrustResolved = true);

			try {
				await participantStarted;
				await Promise.resolve();

				assert.deepStrictEqual({
					setWorkspaceTrustResolved,
					trusted: testObject.isWorkspaceTrusted(),
					participantStarted: participantStartedFlag,
					participantCompleted,
					trustChangeEventFired
				}, {
					setWorkspaceTrustResolved: false,
					trusted: true,
					participantStarted: true,
					participantCompleted: false,
					trustChangeEventFired: false
				});
			} finally {
				releaseParticipant();
				await participantCompletedPromise;
			}

			await setWorkspaceTrustPromise;
			await Promise.resolve();

			assert.deepStrictEqual({
				setWorkspaceTrustResolved,
				trusted: testObject.isWorkspaceTrusted(),
				participantCompleted,
				trustChangeEventFired
			}, {
				setWorkspaceTrustResolved: true,
				trusted: true,
				participantCompleted: true,
				trustChangeEventFired: true
			});
		});

		async function initializeTestObject(): Promise<WorkspaceTrustManagementService> {
			const workspaceTrustManagementService = store.add(instantiationService.createInstance(WorkspaceTrustManagementService));
			await workspaceTrustManagementService.workspaceTrustInitialized;

			return workspaceTrustManagementService;
		}
	});

	suite('Resources trust request', () => {
		test('asks for the untrusted resources of a request together, and trusts or not all of them in one change', async () => {
			const trusted = URI.file('/trusted');
			const alpha = URI.file('/alpha');
			const beta = URI.file('/beta');
			const changes: { uris: string[]; trusted: boolean }[] = [];
			const trustedPaths = new Set<string>([trusted.path]);
			instantiationService.stub(IWorkspaceTrustManagementService, new class extends mock<IWorkspaceTrustManagementService>() {
				override async getUriTrustInfo(uri: URI) { return { uri, trusted: trustedPaths.has(uri.path) }; }
				override async setUrisTrust(uris: URI[], value: boolean) {
					changes.push({ uris: uris.map(uri => uri.path), trusted: value });
					for (const uri of uris) {
						if (value) {
							trustedPaths.add(uri.path);
						}
					}
				}
			});
			const requests = store.add(instantiationService.createInstance(WorkspaceTrustRequestService));
			const asked: { uri: string; uris: string[] | undefined }[] = [];
			store.add(requests.onDidInitiateResourcesTrustRequest(options => asked.push({ uri: options.uri.path, uris: options.uris?.map(uri => uri.path) })));
			const answer = async (response: WorkspaceTrustUriResponse) => {
				trustedPaths.clear();
				trustedPaths.add(trusted.path);
				const request = requests.requestResourcesTrust({ uri: trusted, uris: [trusted, alpha, beta] });
				await Event.toPromise(requests.onDidInitiateResourcesTrustRequest);
				await requests.completeResourcesTrustRequest(alpha, response);
				return request;
			};

			assert.deepStrictEqual({
				accepted: await answer(WorkspaceTrustUriResponse.Open),
				declined: await answer(WorkspaceTrustUriResponse.Cancel),
				allTrusted: await requests.requestResourcesTrust({ uri: trusted, uris: [trusted] }),
				asked,
				changes,
			}, {
				accepted: true,
				declined: false,
				allTrusted: true,
				asked: [{ uri: '/alpha', uris: ['/alpha', '/beta'] }, { uri: '/alpha', uris: ['/alpha', '/beta'] }],
				changes: [{ uris: ['/alpha', '/beta'], trusted: true }, { uris: ['/alpha', '/beta'], trusted: false }],
			});
		});
	});

	suite('Resources trust requests at the same time', () => {
		const alpha = URI.file('/alpha');
		const beta = URI.file('/beta');
		const gamma = URI.file('/gamma');

		/** Runs the requests at once, answering each dialog shown, in turn, as `answers` says; `undefined` when trusting fails. */
		async function requestTogether(requests: readonly (readonly URI[])[], answers: readonly (boolean | undefined)[], lastShownAnswersFirst = false) {
			const trusted = new Set<string>();
			let failNext = false;
			instantiationService.stub(IWorkspaceTrustManagementService, new class extends mock<IWorkspaceTrustManagementService>() {
				override async getUriTrustInfo(uri: URI) { return { uri, trusted: trusted.has(uri.path) }; }
				override async setUrisTrust(uris: URI[], value: boolean) {
					if (failNext) {
						failNext = false;
						throw new Error('Could not trust');
					}
					for (const uri of uris) {
						if (value) {
							trusted.add(uri.path);
						}
					}
				}
			});
			const service = store.add(instantiationService.createInstance(WorkspaceTrustRequestService));
			const shown: string[][] = [];
			const remaining = [...answers];
			store.add(service.onDidInitiateResourcesTrustRequest(options => {
				shown.push((options.uris ?? [options.uri]).map(uri => uri.path));
				const answer = remaining.shift();
				failNext = answer === undefined;
				// As the dialog answers once it is shown, or the dialog shown last answers first
				const delay = lastShownAnswersFirst ? (answers.length - shown.length) * 10 : 0;
				setTimeout(() => service.completeResourcesTrustRequest(options.uri, answer !== false ? WorkspaceTrustUriResponse.Open : WorkspaceTrustUriResponse.Cancel), delay);
			}));
			const results = await Promise.all(requests.map(uris => service.requestResourcesTrust({ uri: uris[0], uris })));
			return { results, shown, trusted: [...trusted].sort() };
		}

		test('a request is answered only for what its dialog showed', async () => {
			assert.deepStrictEqual({
				singleThenBoth: await requestTogether([[alpha], [alpha, beta]], [true, true]),
				bothThenSingle: await requestTogether([[alpha, beta], [alpha]], [true]),
				sameTwice: await requestTogether([[alpha, beta], [alpha, beta]], [true]),
				overlapping: await requestTogether([[alpha, beta], [alpha, gamma]], [true, true]),
				singleDeclinedThenBoth: await requestTogether([[alpha], [alpha, beta]], [false]),
				singleFailedThenBoth: await requestTogether([[alpha], [alpha, beta]], [undefined, true]),
				// The second dialog is refused first: the batch waits for both and asks for neither again
				twoSinglesThenBoth: await requestTogether([[alpha], [beta], [alpha, beta]], [true, false], true),
			}, {
				// The batch waits for the dialog of the one folder, then asks for the folder that is still untrusted
				singleThenBoth: { results: [true, true], shown: [['/alpha'], ['/beta']], trusted: ['/alpha', '/beta'] },
				bothThenSingle: { results: [true, true], shown: [['/alpha', '/beta']], trusted: ['/alpha', '/beta'] },
				sameTwice: { results: [true, true], shown: [['/alpha', '/beta']], trusted: ['/alpha', '/beta'] },
				overlapping: { results: [true, true], shown: [['/alpha', '/beta'], ['/gamma']], trusted: ['/alpha', '/beta', '/gamma'] },
				// The batch needs the folder the user just refused: it is not asked for again
				singleDeclinedThenBoth: { results: [false, false], shown: [['/alpha']], trusted: [] },
				// A request that ended without an answer is not a decline: the batch asks for both folders
				singleFailedThenBoth: { results: [undefined, true], shown: [['/alpha'], ['/alpha', '/beta']], trusted: ['/alpha', '/beta'] },
				twoSinglesThenBoth: { results: [true, false, false], shown: [['/alpha'], ['/beta']], trusted: ['/alpha'] },
			});
		});
	});

	test('a request sharing the dialog of the folders it asks for checks its other folders again once that dialog is answered', async () => {
		const alpha = URI.file('/alpha');
		const beta = URI.file('/beta');
		const trusted = new Set<string>(['/alpha']);
		instantiationService.stub(IWorkspaceTrustManagementService, new class extends mock<IWorkspaceTrustManagementService>() {
			override async getUriTrustInfo(uri: URI) { return { uri, trusted: trusted.has(uri.path) }; }
			override async setUrisTrust(uris: URI[], value: boolean) {
				for (const uri of uris) {
					if (value) {
						trusted.add(uri.path);
					}
				}
			}
		});
		const service = store.add(instantiationService.createInstance(WorkspaceTrustRequestService));
		const shown: string[][] = [];
		store.add(service.onDidInitiateResourcesTrustRequest(options => shown.push((options.uris ?? [options.uri]).map(uri => uri.path))));

		// Beta is asked for, and the request for both shares its dialog, alpha being trusted
		const single = service.requestResourcesTrust({ uri: beta, uris: [beta] });
		await Event.toPromise(service.onDidInitiateResourcesTrustRequest);
		const both = service.requestResourcesTrust({ uri: alpha, uris: [alpha, beta] });
		await timeout(0);
		// Alpha is no longer trusted when beta's dialog is answered
		trusted.delete('/alpha');
		const alphaAsked = Event.toPromise(service.onDidInitiateResourcesTrustRequest);
		await service.completeResourcesTrustRequest(beta, WorkspaceTrustUriResponse.Open);
		await alphaAsked;
		await service.completeResourcesTrustRequest(alpha, WorkspaceTrustUriResponse.Cancel);

		assert.deepStrictEqual({ single: await single, both: await both, shown }, {
			single: true,
			both: false,
			shown: [['/beta'], ['/alpha']],
		});
	});

	test('a request checks the resources it did not show again once its dialog is answered', async () => {
		const alpha = URI.file('/alpha');
		const beta = URI.file('/beta');
		const trusted = new Set<string>(['/alpha']);
		instantiationService.stub(IWorkspaceTrustManagementService, new class extends mock<IWorkspaceTrustManagementService>() {
			override async getUriTrustInfo(uri: URI) { return { uri, trusted: trusted.has(uri.path) }; }
			override async setUrisTrust(uris: URI[], value: boolean) {
				for (const uri of uris) {
					if (value) {
						trusted.add(uri.path);
					}
				}
			}
		});
		const service = store.add(instantiationService.createInstance(WorkspaceTrustRequestService));
		const shown: string[][] = [];
		store.add(service.onDidInitiateResourcesTrustRequest(options => shown.push((options.uris ?? [options.uri]).map(uri => uri.path))));

		// Only beta is shown, alpha being trusted, which it is no longer when beta's dialog is answered
		const request = service.requestResourcesTrust({ uri: alpha, uris: [alpha, beta] });
		await Event.toPromise(service.onDidInitiateResourcesTrustRequest);
		trusted.delete('/alpha');
		const alphaAsked = Event.toPromise(service.onDidInitiateResourcesTrustRequest);
		await service.completeResourcesTrustRequest(beta, WorkspaceTrustUriResponse.Open);
		await alphaAsked;
		await service.completeResourcesTrustRequest(alpha, WorkspaceTrustUriResponse.Open);

		assert.deepStrictEqual({ result: await request, shown, trusted: [...trusted].sort() }, {
			result: true,
			shown: [['/beta'], ['/alpha']],
			trusted: ['/alpha', '/beta'],
		});
	});

	test('a request waiting for a dialog of some of its resources checks all of them again once that dialog is answered', async () => {
		const alpha = URI.file('/alpha');
		const gamma = URI.file('/gamma');
		const xray = URI.file('/xray');
		const trusted = new Set<string>(['/xray']);
		instantiationService.stub(IWorkspaceTrustManagementService, new class extends mock<IWorkspaceTrustManagementService>() {
			override async getUriTrustInfo(uri: URI) { return { uri, trusted: trusted.has(uri.path) }; }
			override async setUrisTrust(uris: URI[], value: boolean) {
				for (const uri of uris) {
					if (value) {
						trusted.add(uri.path);
					}
				}
			}
		});
		const service = store.add(instantiationService.createInstance(WorkspaceTrustRequestService));
		const shown: string[][] = [];
		store.add(service.onDidInitiateResourcesTrustRequest(options => shown.push((options.uris ?? [options.uri]).map(uri => uri.path))));

		// Alpha is asked for; the request for alpha, gamma and xray, xray being trusted, waits for that dialog
		const single = service.requestResourcesTrust({ uri: alpha, uris: [alpha] });
		await Event.toPromise(service.onDidInitiateResourcesTrustRequest);
		const waiting = service.requestResourcesTrust({ uri: alpha, uris: [alpha, gamma, xray] });
		await timeout(0);
		// Xray is no longer trusted when alpha's dialog is answered
		trusted.delete('/xray');
		const restAsked = Event.toPromise(service.onDidInitiateResourcesTrustRequest);
		await service.completeResourcesTrustRequest(alpha, WorkspaceTrustUriResponse.Open);
		await restAsked;
		await service.completeResourcesTrustRequest(gamma, WorkspaceTrustUriResponse.Open);

		assert.deepStrictEqual({ single: await single, waiting: await waiting, shown, trusted: [...trusted].sort() }, {
			single: true,
			waiting: true,
			shown: [['/alpha'], ['/gamma', '/xray']],
			trusted: ['/alpha', '/gamma', '/xray'],
		});
	});

	function getUserSettings(enabled: boolean, emptyWindow: boolean) {
		return { workspace: { trust: { emptyWindow, enabled } } };
	}
});

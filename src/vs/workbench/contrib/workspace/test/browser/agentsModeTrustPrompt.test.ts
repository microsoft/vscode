/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Event } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationNode, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { IConfirmation, IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { NullPolicyService } from '../../../../../platform/policy/common/policy.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { UriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentityService.js';
import { FileUserDataProvider } from '../../../../../platform/userData/common/fileUserDataProvider.js';
import { UserDataProfilesService } from '../../../../../platform/userDataProfile/common/userDataProfile.js';
import { IWorkspaceTrustEnablementService, IWorkspaceTrustManagementService, IWorkspaceTrustRequestService, IWorkspaceTrustUriInfo } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { AgentsModeService } from '../../../../services/agentsMode/browser/agentsModeService.js';
import { IBannerService } from '../../../../services/banner/browser/bannerService.js';
import { WorkspaceService } from '../../../../services/configuration/browser/configurationService.js';
import { IConfigurationCache } from '../../../../services/configuration/common/configuration.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { RemoteAgentService } from '../../../../services/remote/browser/remoteAgentService.js';
import { IRemoteAgentService } from '../../../../services/remote/common/remoteAgentService.js';
import { IStatusbarService } from '../../../../services/statusbar/browser/statusbar.js';
import { UserDataProfileService } from '../../../../services/userDataProfile/common/userDataProfileService.js';
import { TestEnvironmentService, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { WorkspaceTrustUXHandler } from '../../browser/workspace.contribution.js';

const ROOT = URI.file('tests').with({ scheme: 'vscode-tests' });

suite('Workspace trust prompt in Agents mode', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const configurationCache: IConfigurationCache = { needsCaching: () => false, read: async () => '', write: async () => { }, remove: async () => { } };
	const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
	const restrictedKey = 'agentsModeTrustPrompt.test.restrictedSetting';
	const configurationNode: IConfigurationNode = {
		id: '_test_agentsModeTrustPrompt',
		type: 'object',
		properties: { [restrictedKey]: { type: 'string', default: 'default', scope: ConfigurationScope.RESOURCE, restricted: true } }
	};

	suiteSetup(() => configurationRegistry.registerConfiguration(configurationNode));
	suiteTeardown(() => configurationRegistry.deregisterConfigurations([configurationNode]));

	/** An editor window on its folder `/window`, with the workbench's prompt to trust folders added to a trusted window. */
	async function createWindow(trusted: readonly URI[]) {
		const logService = new NullLogService();
		const fileService = disposables.add(new FileService(logService));
		const fileSystemProvider = disposables.add(new InMemoryFileSystemProvider());
		disposables.add(fileService.registerProvider(ROOT.scheme, fileSystemProvider));
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const environmentService = TestEnvironmentService;
		const uriIdentityService = disposables.add(new UriIdentityService(fileService));
		const userDataProfilesService = disposables.add(new UserDataProfilesService(environmentService, fileService, uriIdentityService, logService));
		disposables.add(fileService.registerProvider(Schemas.vscodeUserData, disposables.add(new FileUserDataProvider(ROOT.scheme, fileSystemProvider, Schemas.vscodeUserData, userDataProfilesService, uriIdentityService, logService))));
		const userDataProfileService = disposables.add(new UserDataProfileService(userDataProfilesService.defaultProfile));
		const remoteAgentService = disposables.add(instantiationService.createInstance(RemoteAgentService));
		const windowFolder = joinPath(ROOT, 'window');
		await fileService.createFolder(windowFolder);
		const workspaceService = disposables.add(new WorkspaceService({ configurationCache }, environmentService, userDataProfileService, userDataProfilesService, fileService, remoteAgentService, uriIdentityService, logService, new NullPolicyService()));
		await workspaceService.initialize({ id: 'window', uri: windowFolder });
		const agentsModeService = disposables.add(new AgentsModeService(workspaceService, fileService, uriIdentityService, environmentService, logService));
		const trustedUris = new Set(trusted.map(uri => uri.toString()));
		agentsModeService.setTrustResolver(async uris => uris.every(uri => trustedUris.has(uri.toString())));

		const prompts: string[] = [];
		const trustChanges: string[][] = [];
		// The window is trusted: the trust it had before the workspace it shows changed
		const workspaceTrust = new class extends mock<IWorkspaceTrustManagementService>() {
			override readonly onDidChangeTrust = Event.None;
			override readonly onDidChangeTrustedFolders = Event.None;
			override readonly workspaceTrustInitialized = Promise.resolve();
			override isWorkspaceTrusted() { return true; }
			override async getUriTrustInfo(uri: URI): Promise<IWorkspaceTrustUriInfo> { return { uri, trusted: trustedUris.has(uri.toString()) }; }
			override async setUrisTrust(uris: URI[], trusted: boolean) {
				trustChanges.push(uris.map(uri => uri.path));
				for (const uri of uris) {
					if (trusted) {
						trustedUris.add(uri.toString());
					} else {
						trustedUris.delete(uri.toString());
					}
				}
			}
		};
		disposables.add(new WorkspaceTrustUXHandler(
			new class extends mock<IDialogService>() {
				override async confirm(confirmation: IConfirmation) {
					prompts.push(confirmation.message);
					return { confirmed: false };
				}
			},
			workspaceService,
			new class extends mock<IWorkspaceTrustEnablementService>() { override isWorkspaceTrustEnabled() { return true; } },
			workspaceTrust,
			new class extends mock<IConfigurationService>() { },
			new class extends mock<IStatusbarService>() { override addEntry() { return { dispose() { }, update() { } }; } },
			new class extends mock<IStorageService>() { override store() { } },
			new class extends mock<IWorkspaceTrustRequestService>() {
				override readonly onDidInitiateWorkspaceTrustRequestOnStartup = Event.None;
				override readonly onDidInitiateOpenFilesTrustRequest = Event.None;
				override readonly onDidInitiateResourcesTrustRequest = Event.None;
				override readonly onDidInitiateWorkspaceTrustRequest = Event.None;
			},
			new class extends mock<IBannerService>() { override show() { } override hide() { } },
			new class extends mock<ILabelService>() { },
			new class extends mock<IHostService>() { override readonly hasFocus = false; override readonly onDidChangeFocus = Event.None; },
			new class extends mock<IProductService>() { override readonly nameShort = 'Code'; },
			new class extends mock<IRemoteAgentService>() { },
			new class extends mock<IWorkbenchEnvironmentService>() { },
			new class extends mock<IFileService>() { },
		));
		return { fileService, workspaceService, workspaceTrust, agentsModeService, prompts, trustChanges };
	}

	test('never prompts for nor sets the trust of an untrusted folder a session shows, nor of the window\'s own untrusted folder shown again on leaving', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const session = joinPath(ROOT, 'session');
		const untrustedSession = joinPath(ROOT, 'untrusted-session');
		const { fileService, workspaceService, workspaceTrust, agentsModeService, prompts, trustChanges } = await createWindow([session]);
		await fileService.createFolder(session);
		await fileService.writeFile(joinPath(untrustedSession, '.vscode', 'settings.json'), VSBuffer.fromString(JSON.stringify({ [restrictedKey]: 'untrusted' })));
		await agentsModeService.setActive(true);

		// A session that does not require trust shows its untrusted folder: the window stays in Restricted Mode for it
		await agentsModeService.showWorkspace({ folders: [{ uri: untrustedSession }] }, () => true);
		const untrustedShown = { restricted: workspaceService.getValue(restrictedKey), trusted: (await workspaceTrust.getUriTrustInfo(untrustedSession)).trusted };
		await agentsModeService.showWorkspace({ folders: [{ uri: session }] }, () => true);
		// The window's own folder is not trusted
		await agentsModeService.setActive(false);

		assert.deepStrictEqual({ prompts, trustChanges, untrustedShown }, { prompts: [], trustChanges: [], untrustedShown: { restricted: 'default', trusted: false } });
	}));
});

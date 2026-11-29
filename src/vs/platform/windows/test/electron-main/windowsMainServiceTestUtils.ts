/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mkdtemp, stat, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import sinon from 'sinon';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { join } from '../../../../base/common/path.js';
import { extUri } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { Promises } from '../../../../base/node/pfs.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { IAuxiliaryWindowsMainService } from '../../../auxiliaryWindow/electron-main/auxiliaryWindows.js';
import { IBackupMainService } from '../../../backup/electron-main/backup.js';
import { IWorkspaceBackupInfo } from '../../../backup/common/backup.js';
import { IConfigurationService } from '../../../configuration/common/configuration.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { ICSSDevelopmentService } from '../../../cssDev/node/cssDevService.js';
import { IDialogMainService } from '../../../dialogs/electron-main/dialogMainService.js';
import { IEnvironmentMainService } from '../../../environment/electron-main/environmentMainService.js';
import { IFileService } from '../../../files/common/files.js';
import { IGlobalKeybindingsMainService } from '../../../globalKeybindings/electron-main/globalKeybindingsMainService.js';
import { IGPUProcessMainService } from '../../../gpu/electron-main/gpuProcessMainService.js';
import { SyncDescriptor } from '../../../instantiation/common/descriptors.js';
import { TestInstantiationService } from '../../../instantiation/test/common/instantiationServiceMock.js';
import { ILifecycleMainService } from '../../../lifecycle/electron-main/lifecycleMainService.js';
import { ILogService, LogLevel, NullLogService } from '../../../log/common/log.js';
import { ILoggerMainService } from '../../../log/electron-main/loggerService.js';
import { IProxyAuthService } from '../../../native/electron-main/auth.js';
import { NativeHostMainService } from '../../../native/electron-main/nativeHostMainService.js';
import { IPolicyService, NullPolicyService } from '../../../policy/common/policy.js';
import { IProductService } from '../../../product/common/productService.js';
import { IProtocolMainService } from '../../../protocol/electron-main/protocol.js';
import { IRequestService } from '../../../request/common/request.js';
import { IStateService } from '../../../state/node/state.js';
import { IApplicationStorageMainService } from '../../../storage/electron-main/storageMainService.js';
import { InMemoryTestStateMainService } from '../../../test/electron-main/workbenchTestServices.js';
import { IThemeMainService } from '../../../theme/electron-main/themeMainService.js';
import { toUserDataProfile } from '../../../userDataProfile/common/userDataProfile.js';
import { IUserDataProfilesMainService } from '../../../userDataProfile/electron-main/userDataProfile.js';
import { INativeWindowConfiguration, IWindowOpenable } from '../../../window/common/window.js';
import { isSingleFolderWorkspaceIdentifier, isWorkspaceIdentifier, WorkspaceFolder } from '../../../workspace/common/workspace.js';
import { ICodeWindow } from '../../../window/electron-main/window.js';
import { getSingleFolderWorkspaceIdentifier } from '../../../workspaces/node/workspaces.js';
import { IWorkspacesHistoryMainService } from '../../../workspaces/electron-main/workspacesHistoryMainService.js';
import { IWorkspacesManagementMainService } from '../../../workspaces/electron-main/workspacesManagementMainService.js';
import { IFolderLocationsMainService } from '../../electron-main/folderLocationsMainService.js';
import { CodeWindow } from '../../electron-main/windowImpl.js';
import { IWindowsMainService } from '../../electron-main/windows.js';
import { WindowsMainService } from '../../electron-main/windowsMainService.js';

/** Opens a target through the native main-process services without creating a browser window. */
export async function openWindowForAgentsModeTest(kind: 'folder' | 'workspace' | 'remoteFolder' | 'virtualFolder' | 'mixedWorkspace', startInAgentsMode?: boolean, chatSessionToOpen?: string, reuseExistingWindow = false) {
	const store = new DisposableStore();
	const testDir = await mkdtemp(join(tmpdir(), 'openWindowAgentsMode-'));
	function registerWorkspaceBackup(workspaceInfo: IWorkspaceBackupInfo): string;
	function registerWorkspaceBackup(workspaceInfo: IWorkspaceBackupInfo, migrateFrom: string): Promise<string>;
	function registerWorkspaceBackup(_workspaceInfo: IWorkspaceBackupInfo, migrateFrom?: string): string | Promise<string> {
		return migrateFrom === undefined ? testDir : Promise.resolve(testDir);
	}
	try {
		const isWorkspace = kind === 'workspace' || kind === 'mixedWorkspace';
		const target = isWorkspace ? URI.file(join(testDir, 'project.code-workspace'))
			: kind === 'remoteFolder' ? URI.from({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+test', path: '/work/repo' })
				: kind === 'virtualFolder' ? URI.from({ scheme: 'test-virtual', authority: 'test', path: '/work/repo' })
					: URI.file(testDir);
		if (isWorkspace) {
			await writeFile(target.fsPath, '{"folders": []}');
		}
		const openable: IWindowOpenable = isWorkspace ? { workspaceUri: target } : { folderUri: target };
		const services = store.add(new TestInstantiationService());
		const home = URI.file(testDir);
		const defaultProfile = toUserDataProfile('default', 'Default', home, home);
		const configurationService = new TestConfigurationService();
		store.add(configurationService.onDidChangeConfigurationEmitter);
		services.stub(IConfigurationService, configurationService);
		services.stub(ILogService, store.add(new NullLogService()));
		services.stub(ILoggerMainService, { getLogLevel: () => LogLevel.Info, getGlobalLoggers: () => [] });
		services.stub(IStateService, new InMemoryTestStateMainService());
		services.stub(IPolicyService, new NullPolicyService());
		services.stub(IEnvironmentMainService, { args: { _: [] }, userHome: home, tmpDir: home, logsHome: home });
		services.stub(IUserDataProfilesMainService, { defaultProfile, profiles: [defaultProfile], profilesHome: home, getProfileForWorkspace: () => undefined, setProfileForWorkspace: async () => { } });
		services.stub(ILifecycleMainService, { onBeforeCloseWindow: Event.None, onBeforeShutdown: Event.None, onWillShutdown: Event.None, onWillLoadWindow: Event.None, registerWindow: () => { } });
		services.stub(IBackupMainService, { registerFolderBackup: () => testDir, registerWorkspaceBackup });
		services.stub(IWorkspacesHistoryMainService, {});
		services.stub(IWorkspacesManagementMainService, {
			onDidEnterWorkspace: Event.None, resolveLocalWorkspace: async configPath => ({
				id: 'workspace', configPath, folders: kind === 'mixedWorkspace' ? [new WorkspaceFolder({ uri: URI.parse('test-virtual:/folder'), name: 'virtual', index: 0 })] : [],
			})
		});
		services.stub(IDialogMainService, {});
		services.stub(IFileService, {});
		services.stub(IProtocolMainService, {});
		services.stub(IThemeMainService, { getColorScheme: () => ({ dark: false, highContrast: false }), onDidChangeColorScheme: Event.None });
		services.stub(IAuxiliaryWindowsMainService, {
			getWindowByWebContents: () => undefined,
			onDidTriggerSystemContextMenu: Event.None, onDidMaximizeWindow: Event.None, onDidUnmaximizeWindow: Event.None,
			onDidChangeFullScreen: Event.None, onDidChangeAlwaysOnTop: Event.None,
		});
		services.stub(ICSSDevelopmentService, { isEnabled: false });
		services.stub(IFolderLocationsMainService, { getFolderLocation: () => undefined });
		services.stub(IProductService, {});
		services.stub(IRequestService, {});
		services.stub(IProxyAuthService, {});
		services.stub(IGlobalKeybindingsMainService, {});
		services.stub(IGPUProcessMainService, { onDidUpdateFeatureStatus: Event.None });
		services.stub(IApplicationStorageMainService, {});

		const windowsMainService = store.add(services.createInstance(WindowsMainService, '', '', '', {}));
		services.stub(IWindowsMainService, windowsMainService);

		const onDidClose = store.add(new Emitter<void>());
		const webContents: Electron.WebContents = upcastPartial<Electron.WebContents>({
			on: () => webContents,
			removeListener: () => webContents,
			removeAllListeners: () => webContents,
		});
		let configuration: INativeWindowConfiguration | undefined;
		let openedChat: string | undefined;
		let providerAware = false;
		let focused = false;
		const sendWhenReady: ICodeWindow['sendWhenReady'] = (channel, _token, resource, handoff) => {
			if (channel === 'vscode:openFiles') {
				return;
			}
			assert.strictEqual(channel, 'vscode:openChatSession');
			assert.ok(typeof resource === 'string');
			openedChat = resource;
			providerAware = handoff === true;
		};
		services.stubInstance(CodeWindow, {
			id: 1,
			onDidSignalReady: Event.None, onDidClose: onDidClose.event, onDidDestroy: Event.None,
			onDidMaximize: Event.None, onDidUnmaximize: Event.None,
			onDidEnterFullScreen: Event.None, onDidLeaveFullScreen: Event.None, onDidChangeAlwaysOnTop: Event.None, onDidTriggerSystemContextMenu: Event.None,
			win: upcastPartial<Electron.BrowserWindow>({ webContents }),
			load: value => configuration = value,
			sendWhenReady,
		});
		if (reuseExistingWindow) {
			const existing = upcastPartial<ICodeWindow>({
				id: 2, openedWorkspace: isWorkspace ? { id: 'workspace', configPath: target } : getSingleFolderWorkspaceIdentifier(target, await stat(target.fsPath)),
				isReady: true, isExtensionDevelopmentHost: false,
				config: upcastPartial<INativeWindowConfiguration>({ agentsMode: false }),
				sendWhenReady,
				focus: () => focused = true,
			});
			const stub = sinon.stub(windowsMainService, 'getWindows').returns([existing]);
			store.add(toDisposable(() => stub.restore()));
		}

		const nativeHost = store.add(services.createInstance<NativeHostMainService>(new SyncDescriptor(NativeHostMainService)));
		try {
			const options = { forceNewWindow: true, noRecentEntry: true, startInAgentsMode, chatSessionToOpen: chatSessionToOpen ? URI.parse(chatSessionToOpen) : undefined };
			await nativeHost.openWindow(undefined, [openable], options);
			if (reuseExistingWindow) {
				return { loaded: !!configuration, focused, agentsMode: windowsMainService.getWindows()[0].config?.agentsMode, openedChat, providerAware };
			}
			assert.ok(configuration, 'The requested window was loaded');
			const workspace = configuration.workspace;
			const openedTarget = isWorkspaceIdentifier(workspace) ? workspace.configPath : isSingleFolderWorkspaceIdentifier(workspace) ? workspace.uri : undefined;
			return {
				targetMatches: extUri.isEqual(openedTarget, target),
				remoteAuthority: configuration.remoteAuthority,
				agentsMode: configuration.agentsMode,
				openedChat,
			};
		} finally {
			onDidClose.fire();
		}
	} finally {
		store.dispose();
		await Promises.rm(testDir);
	}
}

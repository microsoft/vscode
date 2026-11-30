/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { join } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { Promises } from '../../../../base/node/pfs.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { IAuxiliaryWindowsMainService } from '../../../auxiliaryWindow/electron-main/auxiliaryWindows.js';
import { IBackupMainService } from '../../../backup/electron-main/backup.js';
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
import { INativeWindowConfiguration } from '../../../window/common/window.js';
import { IWorkspacesHistoryMainService } from '../../../workspaces/electron-main/workspacesHistoryMainService.js';
import { IWorkspacesManagementMainService } from '../../../workspaces/electron-main/workspacesManagementMainService.js';
import { IFolderLocationsMainService } from '../../electron-main/folderLocationsMainService.js';
import { CodeWindow } from '../../electron-main/windowImpl.js';
import { IWindowsMainService, OpenContext } from '../../electron-main/windows.js';
import { WindowsMainService } from '../../electron-main/windowsMainService.js';

/**
 * Opens an empty window through the native main-process services without creating a browser window,
 * optionally scoped in Agents mode to `agentsModeScope` or to `agentsModeSession`, and returns the configuration the window loads with.
 * With `restoreEmptyWindowBackup`, the window opens on startup by restoring an empty window backup instead.
 */
export async function openEmptyWindowForAgentsModeTest(agentsModeScope?: string, agentsModeSession?: { readonly session: string; readonly chat?: string }, restoreEmptyWindowBackup?: boolean) {
	const store = new DisposableStore();
	const testDir = await mkdtemp(join(tmpdir(), 'openWindowAgentsMode-'));
	try {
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
		services.stub(IEnvironmentMainService, { args: { _: [] }, userHome: home, tmpDir: home, logsHome: home, backupHome: testDir });
		services.stub(IUserDataProfilesMainService, { defaultProfile, profiles: [defaultProfile], profilesHome: home, getProfileForWorkspace: () => undefined, setProfileForWorkspace: async () => { } });
		services.stub(ILifecycleMainService, { onBeforeCloseWindow: Event.None, onBeforeShutdown: Event.None, onWillShutdown: Event.None, onWillLoadWindow: Event.None, registerWindow: () => { } });
		services.stub(IBackupMainService, { registerEmptyWindowBackup: () => testDir, getEmptyWindowBackups: () => restoreEmptyWindowBackup ? [{ backupFolder: 'restored' }] : [] });
		services.stub(IWorkspacesHistoryMainService, { addRecentlyOpened: async () => { } });
		services.stub(IWorkspacesManagementMainService, { onDidEnterWorkspace: Event.None, getUntitledWorkspaces: () => [] });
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
		services.stubInstance(CodeWindow, {
			id: 1,
			onDidSignalReady: Event.None, onDidClose: onDidClose.event, onDidDestroy: Event.None,
			onDidMaximize: Event.None, onDidUnmaximize: Event.None,
			onDidEnterFullScreen: Event.None, onDidLeaveFullScreen: Event.None, onDidChangeAlwaysOnTop: Event.None, onDidTriggerSystemContextMenu: Event.None,
			win: upcastPartial<Electron.BrowserWindow>({ webContents }),
			load: value => configuration = value,
		});

		const nativeHost = store.add(services.createInstance<NativeHostMainService>(new SyncDescriptor(NativeHostMainService)));
		try {
			const agentsModeOptions = {
				agentsModeScope: agentsModeScope ? URI.parse(agentsModeScope) : undefined,
				agentsModeSession: agentsModeSession && { session: URI.parse(agentsModeSession.session), chat: agentsModeSession.chat ? URI.parse(agentsModeSession.chat) : undefined },
			};
			if (restoreEmptyWindowBackup) {
				await windowsMainService.open({ context: OpenContext.API, cli: { _: [] }, forceNewWindow: true, initialStartup: true, ...agentsModeOptions });
			} else {
				await nativeHost.openWindow(undefined, agentsModeOptions);
			}
			assert.ok(configuration, 'The requested window was loaded');
			return {
				empty: !configuration.workspace,
				agentsMode: configuration.agentsMode,
				agentsModeScope: configuration.agentsModeScope ? URI.revive(configuration.agentsModeScope).toString() : undefined,
				agentsModeSession: configuration.agentsModeSession && {
					session: URI.revive(configuration.agentsModeSession.session).toString(),
					chat: configuration.agentsModeSession.chat ? URI.revive(configuration.agentsModeSession.chat).toString() : undefined,
				},
			};
		} finally {
			onDidClose.fire();
		}
	} finally {
		store.dispose();
		await Promises.rm(testDir);
	}
}

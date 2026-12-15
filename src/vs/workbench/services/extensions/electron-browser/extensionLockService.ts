/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { IExtensionLockService, ipcExtensionLockChannelName } from '../../../../platform/extensions/common/extensionLock.js';
import { registerMainProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';

// The locks live in the main process. Every call tells it which window asks, so that it can take
// back what the window held when the window goes away.
registerMainProcessRemoteService(IExtensionLockService, ipcExtensionLockChannelName, { proxyOptions: { context: mainWindow.vscodeWindowId } });

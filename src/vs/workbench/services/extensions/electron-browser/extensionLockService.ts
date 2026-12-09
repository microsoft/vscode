/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { IExtensionLockService, ipcExtensionLockChannelName } from '../../../../platform/extensions/common/extensionLock.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';

/**
 * The locks live in the main process, which is told the window that asks so that it can take
 * back what the window held when the window goes away.
 */
class NativeExtensionLockService implements IExtensionLockService {

	declare readonly _serviceBrand: undefined;

	private readonly proxy: IExtensionLockService;

	constructor(
		@IMainProcessService mainProcessService: IMainProcessService,
		@INativeHostService nativeHostService: INativeHostService,
	) {
		this.proxy = ProxyChannel.toService<IExtensionLockService>(mainProcessService.getChannel(ipcExtensionLockChannelName), { context: nativeHostService.windowId });
	}

	acquire(requestId: string, extensionId: string): Promise<void> {
		return this.proxy.acquire(requestId, extensionId);
	}

	release(requestId: string): Promise<void> {
		return this.proxy.release(requestId);
	}
}

registerSingleton(IExtensionLockService, NativeExtensionLockService, InstantiationType.Delayed);

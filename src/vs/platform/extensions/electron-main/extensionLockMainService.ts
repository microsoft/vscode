/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../base/common/lifecycle.js';
import { SetMap } from '../../../base/common/map.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { ILifecycleMainService } from '../../lifecycle/electron-main/lifecycleMainService.js';
import { ILogService } from '../../log/common/log.js';
import { IWindowsMainService } from '../../windows/electron-main/windows.js';
import { ExtensionLockQueue } from '../common/extensionLock.js';

export const IExtensionLockMainService = createDecorator<IExtensionLockMainService>('extensionLockMainService');

/**
 * The main process side of {@link IExtensionLockService}. Each call carries the id of the window
 * that makes it.
 */
export interface IExtensionLockMainService {

	readonly _serviceBrand: undefined;

	acquire(windowId: number, requestId: string, extensionId: string): Promise<void>;

	release(windowId: number, requestId: string): Promise<void>;
}

/**
 * The main process outlives every window and sees all of them, so it is the one place that can
 * make an extension's lock exclusive across windows and take it back from a window that is gone.
 */
export class ExtensionLockMainService extends Disposable implements IExtensionLockMainService {

	declare readonly _serviceBrand: undefined;

	private readonly queue = this._register(new ExtensionLockQueue());
	private readonly requestsByWindow = new SetMap<number, string>();

	constructor(
		@IWindowsMainService windowsMainService: IWindowsMainService,
		@ILifecycleMainService lifecycleMainService: ILifecycleMainService,
		@ILogService private readonly logService: ILogService,
	) {
		super();

		// The extension hosts a window asked for are gone when the window closes, when its
		// renderer process is gone, and when it loads again. A window whose renderer crashed
		// stays until the user answered a dialog, which nobody else should have to wait for.
		this._register(lifecycleMainService.onBeforeCloseWindow(window => this.releaseWindow(window.id)));
		this._register(windowsMainService.onDidRenderProcessGone(window => this.releaseWindow(window.id)));
		this._register(windowsMainService.onDidDestroyWindow(window => this.releaseWindow(window.id)));
		this._register(lifecycleMainService.onWillLoadWindow(e => this.releaseWindow(e.window.id)));
	}

	async acquire(windowId: number, requestId: string, extensionId: string): Promise<void> {
		this.logService.trace(`[ExtensionLock] window ${windowId} waits for the lock of ${extensionId} (${requestId})`);
		this.requestsByWindow.add(windowId, requestId);
		await this.queue.acquire(requestId, extensionId);
		this.logService.trace(`[ExtensionLock] window ${windowId} holds the lock of ${extensionId} (${requestId})`);
	}

	async release(windowId: number, requestId: string): Promise<void> {
		if (this.requestsByWindow.get(windowId).has(requestId)) {
			this.logService.trace(`[ExtensionLock] window ${windowId} releases ${requestId}`);
			this.requestsByWindow.delete(windowId, requestId);
			this.queue.release(requestId);
		}
	}

	private releaseWindow(windowId: number): void {
		for (const requestId of [...this.requestsByWindow.get(windowId)]) {
			void this.release(windowId, requestId);
		}
	}
}

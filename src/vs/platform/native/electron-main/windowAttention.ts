/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { LRUCache } from '../../../base/common/map.js';
import type { IBaseWindow } from '../../window/electron-main/window.js';
import { FocusMode, IWindowFocusOptions } from '../common/native.js';

export class WindowAttention {
	private readonly acknowledged = new LRUCache<string, number>(100);

	focus(window: IBaseWindow, options?: IWindowFocusOptions): void {
		// Another window may have handled this event while the sender was waiting to notify.
		if (options?.mode === FocusMode.Notify && options.notifyKey && options.notifyTimestamp !== undefined) {
			const acknowledged = this.acknowledged.get(options.notifyKey);
			if (acknowledged !== undefined && options.notifyTimestamp < acknowledged) {
				return;
			}
		}
		window.focus(options);
	}

	clear(windows: readonly IBaseWindow[], keys: readonly string[]): void {
		const now = Date.now();
		for (const key of keys) {
			this.acknowledged.set(key, now);
		}
		for (const window of windows) {
			window.clearWindowAttention(keys);
		}
	}
}

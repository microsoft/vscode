/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { LRUCache } from '../../../base/common/map.js';
import type { IBaseWindow } from '../../window/electron-main/window.js';
import { FocusMode, IWindowFocusOptions } from '../common/native.js';

export class WindowAttention {
	private readonly acknowledged = new LRUCache<string, number>(100);
	private readonly events = new LRUCache<string, number | 'acknowledged'>(100);

	focus(window: IBaseWindow, options?: IWindowFocusOptions): void {
		if (options?.mode === FocusMode.Notify && options.notifyKey && options.notifyTimestamp !== undefined) {
			let timestamp = options.notifyTimestamp;
			// Live renderers can receive the same turn at different times. Reuse the first
			// timestamp even if the second renderer saw it only after acknowledgment.
			if (options.notifyEventId !== undefined) {
				const event = JSON.stringify([options.notifyKey, options.notifyEventId]);
				const firstSeen = this.events.get(event);
				if (firstSeen === 'acknowledged') {
					return;
				}
				timestamp = Math.min(firstSeen ?? timestamp, timestamp);
				this.events.set(event, timestamp);
			}
			const acknowledged = this.acknowledged.get(options.notifyKey);
			if (acknowledged !== undefined && timestamp <= acknowledged) {
				return;
			}
			options = { ...options, notifyTimestamp: timestamp };
		}
		window.focus(options);
	}

	clear(windows: readonly IBaseWindow[], keys: readonly string[], through: number, eventId?: string): void {
		for (const key of keys) {
			if (eventId !== undefined) {
				// Resolving a particular request says nothing about other requests seen before this renderer received it.
				this.events.set(JSON.stringify([key, eventId]), 'acknowledged');
			} else {
				this.acknowledged.set(key, Math.max(this.acknowledged.get(key) ?? through, through));
			}
		}
		for (const window of windows) {
			window.clearWindowAttention(keys, through, eventId);
		}
	}
}

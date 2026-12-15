/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { LRUCache } from '../../../base/common/map.js';
import type { IBaseWindow } from '../../window/electron-main/window.js';
import { FocusMode, IWindowFocusOptions } from '../common/native.js';

interface IAttentionEvent {
	readonly key: string;
	readonly id: string;
	readonly timestamp: number;
	readonly catalogTimestamp?: number;
	readonly acknowledged?: boolean;
}

export class WindowAttention {
	private readonly acknowledged = new LRUCache<string, number>(100);
	private readonly events = new LRUCache<string, IAttentionEvent>(100);
	private readonly unmatchedCompletions = new LRUCache<string, number>(100);

	constructor(private readonly getWindows: () => readonly IBaseWindow[]) { }

	focus(window: IBaseWindow, options?: IWindowFocusOptions): void {
		if (options?.mode === FocusMode.Notify && options.notifyKey && options.notifyTimestamp !== undefined) {
			const { notifyKey: key, notifyTimestamp: timestamp, notifySince } = options;
			let id = options.notifyEventId;
			if (id === undefined && notifySince !== undefined) {
				// A catalog without shared IDs can still match a live completion during this operation.
				id = [...this.events.values()].findLast(event => event.key === key && event.timestamp >= notifySince && event.timestamp <= timestamp)?.id;
				if (id === undefined) {
					this.unmatchedCompletions.set(key, timestamp);
				}
			}
			const through = this.acknowledged.get(key);
			if (id !== undefined) {
				const event = JSON.stringify([key, id]);
				const previous = this.events.get(event);
				if (previous?.acknowledged) {
					return;
				}
				let catalogTimestamp = previous?.catalogTimestamp;
				const catalog = this.unmatchedCompletions.peek(key);
				if (!previous && notifySince !== undefined && catalog !== undefined && catalog >= notifySince && catalog <= timestamp) {
					// The catalog arrived first. Only this overlapping operation can claim its timestamp.
					catalogTimestamp = catalog;
					this.unmatchedCompletions.delete(key);
				}
				const earliest = Math.min(previous?.timestamp ?? timestamp, timestamp, catalogTimestamp ?? timestamp);
				this.events.set(event, { key, id, timestamp: earliest, catalogTimestamp });
				if (through !== undefined && earliest <= through) {
					// A delayed copy can reveal that an already flashing event predates the visit.
					if (previous && previous.timestamp > through) {
						this.clear([key], through, id);
					}
					return;
				}
				options = { ...options, notifyEventId: id, notifyTimestamp: earliest };
			} else if (through !== undefined && timestamp <= through) {
				return;
			}
		}
		window.focus(options);
	}

	clear(keys: readonly string[], through: number, eventId?: string): void {
		const windows = this.getWindows();
		for (const key of keys) {
			let catalogTimestamp: number | undefined;
			if (eventId !== undefined) {
				const event = JSON.stringify([key, eventId]);
				const previous = this.events.peek(event);
				catalogTimestamp = previous?.catalogTimestamp;
				this.events.set(event, { key, id: eventId, timestamp: previous?.timestamp ?? through, catalogTimestamp, acknowledged: true });
			} else {
				this.acknowledged.set(key, Math.max(this.acknowledged.get(key) ?? through, through));
			}
			for (const window of windows) {
				window.clearWindowAttention(key, (id, timestamp) => {
					if (eventId !== undefined) {
						return id === eventId || (id === undefined && timestamp === catalogTimestamp);
					}
					const event = id === undefined ? undefined : this.events.peek(JSON.stringify([key, id]));
					return event?.acknowledged || (event?.timestamp ?? timestamp) <= through;
				});
			}
		}
	}
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer } from '../../../base/common/async.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { ILogService } from '../../log/common/log.js';
import type { BrowserViewDebugger } from './browserViewDebugger.js';

/** Keeps Viz drawing an undrawn surface only while a hidden view has active automation leases. */
export class BrowserViewFrameCapture {
	private readonly leases = new Set<string>();
	private readonly commands = new Sequencer();
	private capturing = false;
	private disposed = false;

	constructor(
		private readonly debuggerSession: Pick<BrowserViewDebugger, 'sendCommand'>,
		private readonly isVisible: () => boolean,
		private readonly logService: ILogService,
	) { }

	acquire(leaseId: string): Promise<void> {
		if (!this.disposed) {
			this.leases.add(leaseId);
		}
		return this.update();
	}

	async release(leaseId: string): Promise<void> {
		if (this.leases.delete(leaseId) && this.leases.size === 0) {
			await this.update();
		}
	}

	update(): Promise<void> {
		return this.commands.queue(async () => {
			// Destroying the private debugger session also stops its screencast.
			if (this.disposed) {
				return;
			}
			const capture = this.leases.size > 0 && !this.isVisible();
			if (capture === this.capturing) {
				return;
			}
			try {
				if (capture) {
					// Use only the private root session and never ack frames, bounding JPEG delivery.
					await this.debuggerSession.sendCommand('Page.startScreencast', { format: 'jpeg', quality: 1, maxWidth: 32, maxHeight: 32 });
				} else {
					await this.debuggerSession.sendCommand('Page.stopScreencast');
				}
				this.capturing = capture;
			} catch (error) {
				if (!this.disposed) {
					this.logService.warn(`Browser view failed to ${capture ? 'start' : 'stop'} frame capture`, error);
				}
			}
		});
	}

	dispose(): void {
		this.disposed = true;
		this.leases.clear();
	}
}

/** Owns one group's leases without interfering with other groups using the same view. */
export class BrowserViewGroupFrameCapture {
	private readonly leases = new Map<string, BrowserViewFrameCapture>();
	private disposed = false;

	async acquire(capture: BrowserViewFrameCapture): Promise<string | undefined> {
		if (this.disposed) {
			return undefined;
		}
		const id = generateUuid();
		this.leases.set(id, capture);
		await capture.acquire(id);
		return this.leases.has(id) ? id : undefined;
	}

	async release(id: string): Promise<void> {
		const capture = this.leases.get(id);
		if (capture) {
			this.leases.delete(id);
			await capture.release(id);
		}
	}

	removeView(capture: BrowserViewFrameCapture): void {
		for (const [id, leasedCapture] of this.leases) {
			if (leasedCapture === capture) {
				void this.release(id);
			}
		}
	}

	dispose(): void {
		this.disposed = true;
		for (const id of this.leases.keys()) {
			void this.release(id);
		}
	}
}

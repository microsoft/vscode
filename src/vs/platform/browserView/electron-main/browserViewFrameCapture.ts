/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer } from '../../../base/common/async.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { ILogService } from '../../log/common/log.js';
import type { BrowserViewDebugger } from './browserViewDebugger.js';

/** Keeps Viz drawing a hidden view's surface while automation is active, so its frames aren't throttled. */
export class BrowserViewFrameCapture extends Disposable {
	private readonly commands = new Sequencer();
	private capturing = false;
	private disposed = false;

	constructor(
		private readonly debuggerSession: Pick<BrowserViewDebugger, 'sendCommand' | 'isAutomationActive' | 'onDidChangeAutomationActive'>,
		private readonly isVisible: () => boolean,
		private readonly logService: ILogService,
	) {
		super();
		this._register(debuggerSession.onDidChangeAutomationActive(() => this.update()));
	}

	update(): Promise<void> {
		return this.commands.queue(async () => {
			// Destroying the private debugger session also stops its screencast.
			if (this.disposed) {
				return;
			}
			const capture = this.debuggerSession.isAutomationActive && !this.isVisible();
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

	override dispose(): void {
		this.disposed = true;
		super.dispose();
	}
}

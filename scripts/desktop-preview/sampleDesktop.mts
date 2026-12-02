/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { DesktopChannel } from '@novnc/novnc';

const width = 640;
const height = 360;
const encoder = new TextEncoder();
const version = encoder.encode('RFB 003.008\n');
const colors = ['#204060', '#306048'];

/** A network-free RFB 3.8 peer. Only the sample controls can change its framebuffer. */
export class SampleDesktop implements DesktopChannel {
	protocol = 'binary';
	binaryType = 'arraybuffer';
	readyState = 'open';
	onopen = null;
	onmessage: DesktopChannel['onmessage'] = null;
	onerror = null;
	onclose: DesktopChannel['onclose'] = null;

	#phase = 'version';
	#frame = 1;
	#requested = false;
	#dirty = true;
	#onFrame: (frame: number) => void;

	constructor(onFrame: (frame: number) => void) {
		this.#onFrame = onFrame;
		this.#deliver(version);
	}

	#deliver(bytes: Uint8Array<ArrayBuffer>) {
		queueMicrotask(() => {
			if (this.readyState === 'open') {
				this.onmessage?.({ data: bytes.buffer });
			}
		});
	}

	send(bytes: Uint8Array) {
		switch (this.#phase) {
			case 'version':
				if (bytes.length !== version.length || !version.every((v, i) => v === bytes[i])) {
					throw new Error('Unsupported RFB version.');
				}
				this.#phase = 'security';
				this.#deliver(Uint8Array.of(1, 1));
				return;
			case 'security':
				if (bytes.length !== 1 || bytes[0] !== 1) {
					throw new Error('Unexpected sample handshake.');
				}
				this.#phase = 'init';
				this.#deliver(new Uint8Array(4));
				return;
			case 'init': {
				const name = encoder.encode('Local sample');
				const init = new Uint8Array(24 + name.length);
				const header = new DataView(init.buffer);
				header.setUint16(0, width);
				header.setUint16(2, height);
				init.set([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16], 4);
				header.setUint32(20, name.length);
				init.set(name, 24);
				this.#phase = 'watching';
				this.#deliver(init);
				return;
			}
		}

		switch (bytes[0]) {
			case 0: // SetPixelFormat
			case 2: // SetEncodings
				return;
			case 3: // FramebufferUpdateRequest
				this.#requested = true;
				this.#flushFrame();
				return;
			default:
				this.close();
				throw new Error(`Unexpected client message on the read-only sample: ${bytes[0]}`);
		}
	}

	advance() {
		this.#frame++;
		this.#dirty = true;
		this.#flushFrame();
	}

	#flushFrame() {
		if (!this.#requested || !this.#dirty || this.readyState !== 'open') {
			return;
		}
		this.#requested = false;
		this.#dirty = false;
		const ctx = new OffscreenCanvas(width, height).getContext('2d');
		if (!ctx) {
			throw new Error('Could not create the sample framebuffer.');
		}
		ctx.fillStyle = colors[(this.#frame - 1) % colors.length];
		ctx.fillRect(0, 0, width, height);
		ctx.fillStyle = 'white';
		ctx.font = '26px sans-serif';
		ctx.fillText('Local sample desktop', 32, 70);
		ctx.font = '18px monospace';
		ctx.fillText(`Frame ${this.#frame}`, 32, 114);
		const update = new Uint8Array(16 + width * height * 4);
		const header = new DataView(update.buffer);
		header.setUint16(2, 1); // One raw rectangle at (0, 0).
		header.setUint16(8, width);
		header.setUint16(10, height);
		update.set(ctx.getImageData(0, 0, width, height).data, 16);
		this.#deliver(update);
		this.#onFrame(this.#frame);
	}

	close() {
		if (this.readyState !== 'closed') {
			this.readyState = 'closed';
			queueMicrotask(() => this.onclose?.({ code: 1000, wasClean: true }));
		}
	}
}

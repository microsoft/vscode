/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IRectangle } from '../../../../platform/window/common/window.js';

const MAX_CAPTURE_SIZE = 8192;
const CAPTURE_FPS = 30;

type DesktopMediaTrackConstraints = MediaTrackConstraints & {
	readonly mandatory: {
		readonly chromeMediaSource: 'desktop';
		readonly chromeMediaSourceId: string;
		readonly maxWidth: number;
		readonly maxHeight: number;
	};
};

export interface IGlobalScreenRecorderOptions {
	readonly sourceId: string;
	readonly displayBounds: IRectangle;
	/** Selection rect in DIP coordinates relative to {@link displayBounds}. */
	readonly rect: IRectangle;
}

export interface IGlobalScreenRecorderOutput {
	readonly webm: VSBuffer;
	readonly durationMs: number;
	readonly width: number;
	readonly height: number;
}

function selectSupportedWebmMimeType(): string {
	const candidates = [
		'video/webm;codecs=vp9',
		'video/webm;codecs=vp8',
		'video/webm',
	];
	for (const candidate of candidates) {
		if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(candidate)) {
			return candidate;
		}
	}
	return 'video/webm';
}

/**
 * Pure Electron/Chromium screen-region WebM recorder using `getUserMedia` + offscreen canvas crop + `MediaRecorder`.
 */
export class GlobalScreenCaptureRecorder extends Disposable {

	private readonly _stream: MediaStream;
	private readonly _video: HTMLVideoElement;
	private readonly _cropCanvas: HTMLCanvasElement;
	private readonly _cropCtx: CanvasRenderingContext2D;
	private readonly _mediaRecorder: MediaRecorder;
	private readonly _chunks: Blob[] = [];

	private readonly _cropSrcX: number;
	private readonly _cropSrcY: number;
	private readonly _cropSrcW: number;
	private readonly _cropSrcH: number;

	private _drawTimer: ReturnType<typeof setInterval> | undefined;
	private _paused = false;
	private _stopped = false;
	private _startedAt = 0;
	private _accumulatedMs = 0;

	private constructor(
		stream: MediaStream,
		video: HTMLVideoElement,
		cropCanvas: HTMLCanvasElement,
		cropCtx: CanvasRenderingContext2D,
		mediaRecorder: MediaRecorder,
		cropSrc: IRectangle,
	) {
		super();
		this._stream = stream;
		this._video = video;
		this._cropCanvas = cropCanvas;
		this._cropCtx = cropCtx;
		this._mediaRecorder = mediaRecorder;
		this._cropSrcX = cropSrc.x;
		this._cropSrcY = cropSrc.y;
		this._cropSrcW = cropSrc.width;
		this._cropSrcH = cropSrc.height;

		this._mediaRecorder.ondataavailable = e => {
			if (e.data && e.data.size > 0) {
				this._chunks.push(e.data);
			}
		};

		this._startedAt = performance.now();
		this._mediaRecorder.start(250);
		this._drawFrame();
		// Use setInterval instead of requestAnimationFrame so recording continues even when the VS Code window is hidden.
		this._drawTimer = setInterval(() => this._drawFrame(), Math.round(1000 / CAPTURE_FPS));
	}

	static async start(options: IGlobalScreenRecorderOptions): Promise<GlobalScreenCaptureRecorder> {
		const videoConstraints: DesktopMediaTrackConstraints = {
			mandatory: {
				chromeMediaSource: 'desktop',
				chromeMediaSourceId: options.sourceId,
				maxWidth: MAX_CAPTURE_SIZE,
				maxHeight: MAX_CAPTURE_SIZE,
			},
		};
		const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: videoConstraints });

		try {
			const video = document.createElement('video');
			video.srcObject = stream;
			video.muted = true;
			await new Promise<void>((resolve, reject) => {
				video.onloadedmetadata = () => resolve();
				video.onerror = () => reject(new Error('Failed to load desktop capture video stream'));
			});
			await video.play();

			const scaleX = options.displayBounds.width > 0 ? video.videoWidth / options.displayBounds.width : 1;
			const scaleY = options.displayBounds.height > 0 ? video.videoHeight / options.displayBounds.height : 1;
			const cropSrcX = Math.max(0, Math.min(video.videoWidth - 1, Math.round(options.rect.x * scaleX)));
			const cropSrcY = Math.max(0, Math.min(video.videoHeight - 1, Math.round(options.rect.y * scaleY)));
			const cropSrcW = Math.max(2, Math.min(video.videoWidth - cropSrcX, Math.round(options.rect.width * scaleX)));
			const cropSrcH = Math.max(2, Math.min(video.videoHeight - cropSrcY, Math.round(options.rect.height * scaleY)));

			const cropCanvas = document.createElement('canvas');
			cropCanvas.width = cropSrcW;
			cropCanvas.height = cropSrcH;
			const cropCtx = cropCanvas.getContext('2d');
			if (!cropCtx) {
				throw new Error('Failed to create 2D context for crop canvas');
			}

			const canvasStream = cropCanvas.captureStream(CAPTURE_FPS);
			const mimeType = selectSupportedWebmMimeType();
			const mediaRecorder = new MediaRecorder(canvasStream, {
				mimeType,
				videoBitsPerSecond: 4_000_000,
			});

			return new GlobalScreenCaptureRecorder(
				stream,
				video,
				cropCanvas,
				cropCtx,
				mediaRecorder,
				{ x: cropSrcX, y: cropSrcY, width: cropSrcW, height: cropSrcH },
			);
		} catch (error) {
			for (const track of stream.getTracks()) {
				track.stop();
			}
			throw error;
		}
	}

	get paused(): boolean {
		return this._paused;
	}

	get elapsedMs(): number {
		if (this._paused || this._stopped) {
			return this._accumulatedMs;
		}
		return this._accumulatedMs + (performance.now() - this._startedAt);
	}

	pause(): void {
		if (this._paused || this._stopped) {
			return;
		}
		this._accumulatedMs += performance.now() - this._startedAt;
		this._paused = true;
		if (this._mediaRecorder.state === 'recording') {
			this._mediaRecorder.pause();
		}
	}

	resume(): void {
		if (!this._paused || this._stopped) {
			return;
		}
		this._paused = false;
		this._startedAt = performance.now();
		if (this._mediaRecorder.state === 'paused') {
			this._mediaRecorder.resume();
		}
	}

	async stop(): Promise<IGlobalScreenRecorderOutput> {
		if (this._stopped) {
			throw new Error('Recorder already stopped');
		}
		this._drawFrame();
		const durationMs = Math.round(this.elapsedMs);
		this._stopped = true;
		this._clearDrawTimer();

		const webmBlob = await new Promise<Blob>((resolve, reject) => {
			if (this._mediaRecorder.state === 'inactive') {
				resolve(new Blob(this._chunks, { type: 'video/webm' }));
				return;
			}
			this._mediaRecorder.onstop = () => resolve(new Blob(this._chunks, { type: 'video/webm' }));
			this._mediaRecorder.onerror = e => reject(new Error(`MediaRecorder error: ${String(e)}`));
			this._mediaRecorder.stop();
		});

		const webmBuffer = VSBuffer.wrap(new Uint8Array(await webmBlob.arrayBuffer()));
		const width = this._cropCanvas.width;
		const height = this._cropCanvas.height;
		this._cleanupMedia();
		return { webm: webmBuffer, durationMs, width, height };
	}

	cancel(): void {
		if (this._stopped) {
			return;
		}
		this._stopped = true;
		this._clearDrawTimer();
		if (this._mediaRecorder.state !== 'inactive') {
			try {
				this._mediaRecorder.stop();
			} catch { }
		}
		this._cleanupMedia();
	}

	override dispose(): void {
		this.cancel();
		super.dispose();
	}

	private _drawFrame(): void {
		if (this._paused || this._stopped || this._video.readyState < 2) {
			return;
		}
		this._cropCtx.drawImage(
			this._video,
			this._cropSrcX, this._cropSrcY, this._cropSrcW, this._cropSrcH,
			0, 0, this._cropCanvas.width, this._cropCanvas.height
		);
	}

	private _clearDrawTimer(): void {
		if (this._drawTimer !== undefined) {
			clearInterval(this._drawTimer);
			this._drawTimer = undefined;
		}
	}

	private _cleanupMedia(): void {
		for (const track of this._stream.getTracks()) {
			track.stop();
		}
		this._video.srcObject = null;
		this._chunks.length = 0;
	}
}

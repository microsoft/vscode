/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../base/common/buffer.js';
import { IRectangle } from '../../window/common/window.js';

export type GlobalScreenCaptureMode = 'quick' | 'frame';

export type GlobalScreenCaptureImmediateAction = 'screenshot' | 'video';

export interface IGlobalScreenCaptureSelectionOptions {
	readonly mode: GlobalScreenCaptureMode;
	readonly immediateAction?: GlobalScreenCaptureImmediateAction;
	readonly hideTriggerWindow?: boolean;
	readonly targetWindowId?: number;
}

export interface IGlobalScreenCaptureBounds extends IRectangle {
	readonly scaleFactor: number;
}

export type IGlobalScreenCaptureSelectionResult =
	| {
		readonly kind: 'screenshot';
		readonly mode: GlobalScreenCaptureMode;
		readonly immediateAction: GlobalScreenCaptureImmediateAction;
		readonly imagePng: VSBuffer;
		readonly bounds: IGlobalScreenCaptureBounds;
		readonly displayId: string;
		readonly sourceId: string;
		readonly wasTriggerWindowHidden: boolean;
	}
	| {
		readonly kind: 'record';
		readonly mode: GlobalScreenCaptureMode;
		readonly immediateAction: GlobalScreenCaptureImmediateAction;
		readonly bounds: IGlobalScreenCaptureBounds;
		readonly displayId: string;
		readonly sourceId: string;
		readonly displayBounds: IRectangle;
		/** Selection rectangle in DIP coordinates relative to {@link displayBounds}. */
		readonly rect: IRectangle;
		readonly wasTriggerWindowHidden: boolean;
	}
	| {
		readonly kind: 'cancelled';
		readonly mode: GlobalScreenCaptureMode;
		readonly immediateAction: GlobalScreenCaptureImmediateAction;
		readonly wasTriggerWindowHidden: boolean;
	};

export interface IGlobalScreenCaptureRecordingOverlayOptions {
	readonly displayId: string;
	readonly displayBounds: IRectangle;
	/** Captured rectangle in DIP coordinates relative to {@link displayBounds}. */
	readonly rect: IRectangle;
	readonly targetWindowId?: number;
	readonly restoreTriggerWindowOnStop?: boolean;
}

export interface IGlobalScreenCaptureRecordingOverlayState {
	readonly elapsedMs: number;
	readonly paused: boolean;
}

export type GlobalScreenCaptureControlAction = 'stop' | 'pause' | 'resume' | 'cancel';

export interface IGlobalScreenCaptureControlEvent {
	readonly sessionId: string;
	readonly action: GlobalScreenCaptureControlAction;
}

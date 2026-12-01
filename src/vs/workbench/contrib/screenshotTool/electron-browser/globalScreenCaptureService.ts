/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getActiveWindow } from '../../../../base/browser/dom.js';
import { DeferredPromise } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { basename } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { GlobalScreenCaptureImmediateAction, GlobalScreenCaptureMode, IGlobalScreenCaptureBounds } from '../../../../platform/native/common/globalScreenCapture.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { INotificationService, NeverShowAgainScope, Severity } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { INativeWorkbenchEnvironmentService } from '../../../services/environment/electron-browser/environmentService.js';
import { IChatWidgetService } from '../../chat/browser/chat.js';
import { IChatRequestVariableEntry } from '../../chat/common/attachments/chatVariableEntries.js';

export const IGlobalScreenCaptureService = createDecorator<IGlobalScreenCaptureService>('globalScreenCaptureService');

const LAST_MODE_STORAGE_KEY = 'globalScreenCapture.lastMode';
const LAST_IMMEDIATE_ACTION_STORAGE_KEY = 'globalScreenCapture.lastImmediateAction';

export interface IGlobalScreenCaptureOptions {
	readonly mode?: GlobalScreenCaptureMode;
	readonly immediateAction?: GlobalScreenCaptureImmediateAction;
	readonly hideTriggerWindow?: boolean;
	/** Automatically attach the resulting capture to the last focused Chat widget if open. */
	readonly attachToChatIfOpen?: boolean;
}

export interface IGlobalScreenCaptureResult {
	readonly kind: 'image' | 'video';
	readonly mimeType: 'image/png' | 'video/webm';
	readonly data: VSBuffer;
	readonly bounds: IGlobalScreenCaptureBounds;
	readonly durationMs?: number;
	readonly fileUri?: URI;
}

export interface IGlobalScreenCaptureService {
	readonly _serviceBrand: undefined;

	/** Runs an interactive global screen capture (PNG screenshot or WebM video). Returns `undefined` if cancelled. */
	capture(options?: IGlobalScreenCaptureOptions): Promise<IGlobalScreenCaptureResult | undefined>;

	/** Copies the result to clipboard, saves to temp folder, optionally attaches to Chat, and offers quick actions. */
	captureAndDeliver(options?: IGlobalScreenCaptureOptions): Promise<IGlobalScreenCaptureResult | undefined>;
}

function createTimestampSlug(): string {
	const d = new Date();
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export class GlobalScreenCaptureService extends Disposable implements IGlobalScreenCaptureService {

	declare readonly _serviceBrand: undefined;

	private _inProgress = false;

	constructor(
		@INativeHostService private readonly _nativeHostService: INativeHostService,
		@IFileService private readonly _fileService: IFileService,
		@INativeWorkbenchEnvironmentService private readonly _environmentService: INativeWorkbenchEnvironmentService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IStorageService private readonly _storageService: IStorageService,
		@IEditorService private readonly _editorService: IEditorService,
		@IChatWidgetService private readonly _chatWidgetService: IChatWidgetService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
	}

	async capture(options: IGlobalScreenCaptureOptions = {}): Promise<IGlobalScreenCaptureResult | undefined> {
		if (this._inProgress) {
			this._notificationService.info(localize('globalScreenCapture.alreadyActive', "A screen capture is already in progress."));
			return undefined;
		}
		this._inProgress = true;
		const targetWindowId = getActiveWindow().vscodeWindowId;

		const storedMode = this._storageService.get(LAST_MODE_STORAGE_KEY, StorageScope.APPLICATION);
		const initialMode: GlobalScreenCaptureMode = options.mode
			?? (storedMode === 'quick' || storedMode === 'frame' ? storedMode : 'frame');

		const storedAction = this._storageService.get(LAST_IMMEDIATE_ACTION_STORAGE_KEY, StorageScope.APPLICATION);
		const initialImmediateAction: GlobalScreenCaptureImmediateAction = options.immediateAction
			?? (storedAction === 'video' || storedAction === 'screenshot' ? storedAction : 'screenshot');

		try {
			const selection = await this._nativeHostService.startGlobalScreenCaptureSelection({
				mode: initialMode,
				immediateAction: initialImmediateAction,
				hideTriggerWindow: options.hideTriggerWindow,
				targetWindowId,
			});

			if (!options.mode) {
				this._storageService.store(LAST_MODE_STORAGE_KEY, selection.mode, StorageScope.APPLICATION, StorageTarget.USER);
			}
			if (!options.immediateAction) {
				this._storageService.store(LAST_IMMEDIATE_ACTION_STORAGE_KEY, selection.immediateAction, StorageScope.APPLICATION, StorageTarget.USER);
			}

			if (selection.kind === 'cancelled') {
				return undefined;
			}

			if (selection.kind === 'screenshot') {
				const fileUri = await this._saveCaptureFile(`screenshot-${createTimestampSlug()}.png`, selection.imagePng);
				return {
					kind: 'image',
					mimeType: 'image/png',
					data: selection.imagePng,
					bounds: selection.bounds,
					fileUri,
				};
			}

			// Record mode: dynamically import the recorder module so screenshot-only usage never loads it.
			const { GlobalScreenCaptureRecorder } = await import('./globalScreenCaptureRecorder.js');

			const sessionId = await this._nativeHostService.startGlobalScreenCaptureRecordingOverlay({
				displayId: selection.displayId,
				displayBounds: selection.displayBounds,
				rect: selection.rect,
				targetWindowId,
				restoreTriggerWindowOnStop: selection.wasTriggerWindowHidden,
			});

			const recorder = await GlobalScreenCaptureRecorder.start({
				sourceId: selection.sourceId,
				displayBounds: selection.displayBounds,
				rect: selection.rect,
			});

			const store = new DisposableStore();
			const done = new DeferredPromise<'stop' | 'cancel'>();
			const timer = setInterval(() => {
				void this._nativeHostService.updateGlobalScreenCaptureRecordingOverlay(sessionId, {
					elapsedMs: recorder.elapsedMs,
					paused: recorder.paused,
				});
			}, 250);

			store.add(this._nativeHostService.onDidGlobalScreenCaptureControl(e => {
				if (e.sessionId !== sessionId) {
					return;
				}
				if (e.action === 'pause') {
					recorder.pause();
					void this._nativeHostService.updateGlobalScreenCaptureRecordingOverlay(sessionId, {
						elapsedMs: recorder.elapsedMs,
						paused: true,
					});
				} else if (e.action === 'resume') {
					recorder.resume();
					void this._nativeHostService.updateGlobalScreenCaptureRecordingOverlay(sessionId, {
						elapsedMs: recorder.elapsedMs,
						paused: false,
					});
				} else if (e.action === 'stop') {
					void done.complete('stop');
				} else if (e.action === 'cancel') {
					void done.complete('cancel');
				}
			}));

			let outcome: 'stop' | 'cancel' = 'cancel';
			try {
				outcome = await done.p;
			} finally {
				clearInterval(timer);
				store.dispose();
				await this._nativeHostService.stopGlobalScreenCaptureRecordingOverlay(sessionId);
			}

			if (outcome === 'cancel') {
				recorder.cancel();
				return undefined;
			}

			const recorded = await recorder.stop();
			const webmUri = await this._saveCaptureFile(`recording-${createTimestampSlug()}.webm`, recorded.webm);

			return {
				kind: 'video',
				mimeType: 'video/webm',
				data: recorded.webm,
				bounds: selection.bounds,
				durationMs: recorded.durationMs,
				fileUri: webmUri,
			};
		} catch (error) {
			this._logService.error('[GlobalScreenCapture] Capture failed:', error);
			await this._nativeHostService.restoreGlobalScreenCaptureTriggerWindow({ targetWindowId }).catch(() => { });
			this._notificationService.error(localize('globalScreenCapture.failed', "Screen capture failed: {0}", error instanceof Error ? error.message : String(error)));
			return undefined;
		} finally {
			this._inProgress = false;
		}
	}

	async captureAndDeliver(options: IGlobalScreenCaptureOptions = {}): Promise<IGlobalScreenCaptureResult | undefined> {
		const result = await this.capture(options);
		if (!result) {
			return undefined;
		}

		if (result.mimeType === 'image/png') {
			await this._nativeHostService.writeImage(result.data);
		} else if (result.fileUri) {
			await this._nativeHostService.writeClipboardText(result.fileUri.fsPath);
		}

		let attachedToChat = false;
		if (options.attachToChatIfOpen) {
			attachedToChat = await this._attachToChat(result, false);
		}

		const actions: { label: string; run: () => void }[] = [];

		if (!attachedToChat && (result.mimeType === 'image/png' || result.fileUri)) {
			actions.push({
				label: localize('globalScreenCapture.attachToChat', "Attach to Chat"),
				run: () => { void this._attachToChat(result, true); },
			});
		}

		if (result.fileUri) {
			const fileUri = result.fileUri;
			actions.push({
				label: result.mimeType === 'image/png'
					? localize('globalScreenCapture.openPreview', "Open Preview")
					: localize('globalScreenCapture.revealFile', "Reveal Video"),
				run: () => {
					if (result.mimeType === 'image/png') {
						void this._editorService.openEditor({ resource: fileUri });
					} else {
						void this._nativeHostService.showItemInFolder(fileUri.fsPath);
					}
				},
			});
		}

		const dims = `${result.bounds.width}×${result.bounds.height}`;
		const dur = result.durationMs !== undefined ? ` (${(result.durationMs / 1000).toFixed(1)}s)` : '';
		const message = result.kind === 'image'
			? (attachedToChat
				? localize('globalScreenCapture.imageAttached', "Screenshot ({0}) copied to clipboard & attached to Chat.", dims)
				: localize('globalScreenCapture.imageReady', "Screenshot ({0}) copied to clipboard.", dims))
			: (attachedToChat
				? localize('globalScreenCapture.videoAttached', "Video ({0}{1}) saved, path copied & attached to Chat.", dims, dur)
				: localize('globalScreenCapture.videoReady', "Video ({0}{1}) saved and path copied to clipboard.", dims, dur));

		this._notificationService.prompt(Severity.Info, message, actions, {
			neverShowAgain: {
				id: 'globalScreenCapture.capturedNotification',
				isSecondary: true,
				scope: NeverShowAgainScope.APPLICATION,
			},
		});
		return result;
	}

	private async _attachToChat(result: IGlobalScreenCaptureResult, revealIfNeeded: boolean): Promise<boolean> {
		let widget = this._chatWidgetService.lastFocusedWidget;
		if (!widget && revealIfNeeded) {
			widget = await this._chatWidgetService.revealWidget() ?? this._chatWidgetService.lastFocusedWidget;
		}
		if (!widget || !widget.viewModel) {
			return false;
		}
		if (result.mimeType === 'image/png') {
			if (!widget.attachmentCapabilities.supportsImageAttachments) {
				return false;
			}
			const name = localize('globalScreenCapture.screenshotName', "Screen Capture");
			const entry: IChatRequestVariableEntry = {
				id: generateUuid(),
				kind: 'image',
				name,
				fullName: name,
				value: result.data.buffer,
				mimeType: 'image/png',
			};
			widget.attachmentModel.addContext(entry);
			widget.focusInput();
			return true;
		}
		if (result.fileUri) {
			const name = basename(result.fileUri);
			const entry: IChatRequestVariableEntry = {
				id: result.fileUri.toString(),
				kind: 'file',
				name,
				fullName: result.fileUri.fsPath,
				value: result.fileUri,
			};
			widget.attachmentModel.addContext(entry);
			widget.focusInput();
			return true;
		}
		return false;
	}

	private async _saveCaptureFile(fileName: string, data: VSBuffer): Promise<URI | undefined> {
		try {
			const folder = URI.joinPath(this._environmentService.tmpDir, 'vscode-captures');
			const target = URI.joinPath(folder, fileName);
			await this._fileService.writeFile(target, data);
			return target;
		} catch (error) {
			this._logService.warn('[GlobalScreenCapture] Failed to save capture file:', error);
			return undefined;
		}
	}
}

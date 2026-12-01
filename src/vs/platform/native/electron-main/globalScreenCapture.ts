/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { BrowserWindow, desktopCapturer, Display, globalShortcut, NativeImage, screen } from 'electron';
import { DeferredPromise, timeout } from '../../../base/common/async.js';
import { VSBuffer } from '../../../base/common/buffer.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { autorun, observableValue } from '../../../base/common/observable.js';
import { isMacintosh, isWindows } from '../../../base/common/platform.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { ILogService } from '../../log/common/log.js';
import { IRectangle } from '../../window/common/window.js';
import { GlobalScreenCaptureControlAction, GlobalScreenCaptureImmediateAction, GlobalScreenCaptureMode, IGlobalScreenCaptureControlEvent, IGlobalScreenCaptureRecordingOverlayOptions, IGlobalScreenCaptureRecordingOverlayState, IGlobalScreenCaptureSelectionOptions, IGlobalScreenCaptureSelectionResult } from '../common/globalScreenCapture.js';
import { RECORDING_OVERLAY_HTML, SELECTION_OVERLAY_HTML } from './globalScreenCaptureOverlayHtml.js';
import { clipWindowRectsToDisplay, getOwnElectronWindowRects } from './globalScreenCaptureWindows.js';

const WINDOW_HIDE_SETTLE_MS = 180;
const WARM_OVERLAY_IDLE_MS = 3 * 60 * 1000;

interface IDisplaySnapshot {
	readonly display: Display;
	readonly displayId: string;
	sourceId: string;
	thumbnail: NativeImage | undefined;
	dataUrl: string;
	scaleX: number;
	scaleY: number;
}

interface ISelectionOverlayMessage {
	readonly type: 'capture' | 'record' | 'cancel' | 'selection-started' | 'mode-changed' | 'immediate-action-changed' | 'set-ignore-mouse' | 'set-shape' | 'placed-changed' | 'dragging-changed';
	readonly rect?: IRectangle;
	readonly shapeRects?: readonly IRectangle[];
	readonly immediateAction?: GlobalScreenCaptureImmediateAction;
	readonly frozen?: boolean;
	readonly ignore?: boolean;
	readonly placed?: boolean;
	readonly dragging?: boolean;
	readonly mode?: GlobalScreenCaptureMode;
}

interface IRecordingOverlayMessage {
	readonly type: 'set-ignore-mouse' | 'control';
	readonly ignore?: boolean;
	readonly action?: GlobalScreenCaptureControlAction;
}

interface IActiveRecordingOverlay {
	readonly window: BrowserWindow;
	readonly disposed: DeferredPromise<void>;
	readonly triggeringWindow: BrowserWindow | undefined;
	readonly restoreTriggerWindowOnStop: boolean;
}

interface IWarmOverlayEntry {
	readonly window: BrowserWindow;
	readonly displayId: string;
	readonly boundsKey: string;
}

interface ISelectionOverlayInstance {
	readonly window: BrowserWindow;
	readonly disposed: DeferredPromise<void>;
	readonly reused: boolean;
	snapshot: IDisplaySnapshot;
}

const activeRecordingOverlays = new Map<string, IActiveRecordingOverlay>();
const warmSelectionOverlays = new Map<string, IWarmOverlayEntry>();
let warmOverlayCleanupTimer: ReturnType<typeof setTimeout> | undefined;

function boundsKeyOf(b: IRectangle): string {
	return `${b.x},${b.y},${b.width},${b.height}`;
}

function clearWarmOverlays(): void {
	if (warmOverlayCleanupTimer) {
		clearTimeout(warmOverlayCleanupTimer);
		warmOverlayCleanupTimer = undefined;
	}
	for (const entry of warmSelectionOverlays.values()) {
		if (!entry.window.isDestroyed()) {
			entry.window.destroy();
		}
	}
	warmSelectionOverlays.clear();
}

function scheduleWarmOverlayCleanup(): void {
	if (warmOverlayCleanupTimer) {
		clearTimeout(warmOverlayCleanupTimer);
	}
	warmOverlayCleanupTimer = setTimeout(() => clearWarmOverlays(), WARM_OVERLAY_IDLE_MS);
}

export function restoreGlobalScreenCaptureTriggerWindow(triggeringWindow: BrowserWindow | undefined): void {
	if (!triggeringWindow || triggeringWindow.isDestroyed()) {
		return;
	}
	if (triggeringWindow.isMinimized()) {
		triggeringWindow.restore();
	}
	triggeringWindow.show();
	triggeringWindow.focus();
}

async function hideTriggeringWindow(triggeringWindow: BrowserWindow | undefined): Promise<boolean> {
	if (!triggeringWindow || triggeringWindow.isDestroyed() || !triggeringWindow.isVisible()) {
		return false;
	}
	triggeringWindow.hide();
	await timeout(WINDOW_HIDE_SETTLE_MS);
	return true;
}

async function captureAllDisplays(logService: ILogService): Promise<IDisplaySnapshot[]> {
	const displays = screen.getAllDisplays();
	const maxPhysicalWidth = Math.max(1, ...displays.map(d => Math.ceil(d.size.width * d.scaleFactor)));
	const maxPhysicalHeight = Math.max(1, ...displays.map(d => Math.ceil(d.size.height * d.scaleFactor)));

	const sources = await desktopCapturer.getSources({
		types: ['screen'],
		thumbnailSize: { width: maxPhysicalWidth, height: maxPhysicalHeight },
	});

	const snapshots: IDisplaySnapshot[] = [];
	for (let i = 0; i < displays.length; i++) {
		const display = displays[i];
		const displayId = String(display.id);
		const source = sources.find(s => s.display_id && s.display_id === displayId) ?? sources[i] ?? sources[0];
		if (!source) {
			logService.warn(`[GlobalScreenCapture] No desktopCapturer source found for display ${displayId}`);
			continue;
		}
		const thumbSize = source.thumbnail.getSize();
		const scaleX = display.bounds.width > 0 ? thumbSize.width / display.bounds.width : display.scaleFactor;
		const scaleY = display.bounds.height > 0 ? thumbSize.height / display.bounds.height : display.scaleFactor;
		// Lossless PNG so text stays razor-sharp in the frozen overlay and final capture.
		const previewUrl = source.thumbnail.toDataURL();
		snapshots.push({
			display,
			displayId,
			sourceId: source.id,
			thumbnail: source.thumbnail,
			dataUrl: previewUrl,
			scaleX,
			scaleY,
		});
	}
	return snapshots;
}

async function resolveDisplaySourceIds(snapshots: readonly IDisplaySnapshot[]): Promise<void> {
	const sources = await desktopCapturer.getSources({
		types: ['screen'],
		thumbnailSize: { width: 0, height: 0 },
	});
	for (let i = 0; i < snapshots.length; i++) {
		const snap = snapshots[i];
		if (snap.sourceId) {
			continue;
		}
		const source = sources.find(s => s.display_id && s.display_id === snap.displayId) ?? sources[i] ?? sources[0];
		if (source) {
			snap.sourceId = source.id;
		}
	}
}

function cropDisplaySnapshot(snapshot: IDisplaySnapshot, rect: IRectangle): VSBuffer {
	if (!snapshot.thumbnail) {
		throw new Error('No display thumbnail available to crop');
	}
	const thumbSize = snapshot.thumbnail.getSize();
	const x = Math.max(0, Math.min(thumbSize.width - 1, Math.round(rect.x * snapshot.scaleX)));
	const y = Math.max(0, Math.min(thumbSize.height - 1, Math.round(rect.y * snapshot.scaleY)));
	const width = Math.max(1, Math.min(thumbSize.width - x, Math.round(rect.width * snapshot.scaleX)));
	const height = Math.max(1, Math.min(thumbSize.height - y, Math.round(rect.height * snapshot.scaleY)));
	return VSBuffer.wrap(snapshot.thumbnail.crop({ x, y, width, height }).toPNG());
}

function createOverlayBrowserWindow(bounds: IRectangle, focusable: boolean): BrowserWindow {
	const win = new BrowserWindow({
		x: bounds.x,
		y: bounds.y,
		width: bounds.width,
		height: bounds.height,
		...(isMacintosh ? { type: 'panel' } : {}),
		show: false,
		frame: false,
		transparent: true,
		backgroundColor: '#00000000',
		hasShadow: false,
		resizable: false,
		movable: false,
		minimizable: false,
		maximizable: false,
		fullscreenable: false,
		focusable,
		skipTaskbar: true,
		alwaysOnTop: true,
		hiddenInMissionControl: true,
		enableLargerThanScreen: true,
		webPreferences: {
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			spellcheck: false,
			backgroundThrottling: false,
		},
	});
	win.setBounds(bounds);
	// Exclude overlay windows from OS screen capture (Win32 WDA_EXCLUDEFROMCAPTURE / macOS NSWindowSharingNone)
	// so we never have to hide/flicker the overlay when grabbing clean desktop pixels.
	win.setContentProtection(true);
	win.setAlwaysOnTop(true, 'screen-saver');
	win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
	if (isMacintosh) {
		win.excludedFromShownWindowsMenu = true;
	}
	return win;
}

export async function startGlobalScreenCaptureSelection(
	triggeringWindow: BrowserWindow | undefined,
	options: IGlobalScreenCaptureSelectionOptions,
	logService: ILogService
): Promise<IGlobalScreenCaptureSelectionResult> {
	if (warmOverlayCleanupTimer) {
		clearTimeout(warmOverlayCleanupTimer);
		warmOverlayCleanupTimer = undefined;
	}

	const sessionDisposables = new DisposableStore();
	const modeObs = observableValue<GlobalScreenCaptureMode>('capture.mode', options.mode === 'quick' ? 'quick' : 'frame');
	const immediateActionObs = observableValue<GlobalScreenCaptureImmediateAction>('capture.immediateAction', options.immediateAction === 'video' ? 'video' : 'screenshot');
	const placedObs = observableValue<boolean>('capture.placed', false);
	const draggingObs = observableValue<boolean>('capture.dragging', false);

	let wasTriggerWindowHidden = false;
	let settled = false;
	let inFlightSnapshotCapture: Promise<IDisplaySnapshot[]> | undefined;
	const overlays: ISelectionOverlayInstance[] = [];
	const resultDeferred = new DeferredPromise<IGlobalScreenCaptureSelectionResult>();

	const finish = (result: IGlobalScreenCaptureSelectionResult, restoreWindow: boolean) => {
		if (settled) {
			return;
		}
		settled = true;
		sessionDisposables.dispose();
		for (const overlay of overlays) {
			void overlay.disposed.complete();
			if (!overlay.window.isDestroyed()) {
				overlay.window.hide();
				if (isWindows) {
					overlay.window.setShape([]);
				}
				overlay.window.setIgnoreMouseEvents(false);
				void overlay.window.webContents.executeJavaScript('window.__reset && window.__reset()').catch(() => { });
				warmSelectionOverlays.set(overlay.snapshot.displayId, {
					window: overlay.window,
					displayId: overlay.snapshot.displayId,
					boundsKey: boundsKeyOf(overlay.snapshot.display.bounds),
				});
			}
		}
		overlays.length = 0;
		scheduleWarmOverlayCleanup();
		if (restoreWindow && wasTriggerWindowHidden) {
			restoreGlobalScreenCaptureTriggerWindow(triggeringWindow);
		}
		void resultDeferred.complete(result);
	};

	const tStart = Date.now();

	try {
		if (options.hideTriggerWindow) {
			wasTriggerWindowHidden = await hideTriggeringWindow(triggeringWindow);
		}

		const displays = screen.getAllDisplays();
		if (displays.length === 0) {
			finish({
				kind: 'cancelled',
				mode: modeObs.get(),
				immediateAction: immediateActionObs.get(),
				wasTriggerWindowHidden,
			}, true);
			return resultDeferred.p;
		}

		const cursorPoint = screen.getCursorScreenPoint();
		const primaryCursorDisplay = screen.getDisplayNearestPoint(cursorPoint);

		const snapshots: IDisplaySnapshot[] = displays.map(display => ({
			display,
			displayId: String(display.id),
			sourceId: '',
			thumbnail: undefined,
			dataUrl: '',
			scaleX: display.scaleFactor,
			scaleY: display.scaleFactor,
		}));

		for (const snapshot of snapshots) {
			const bKey = boundsKeyOf(snapshot.display.bounds);
			const cached = warmSelectionOverlays.get(snapshot.displayId);
			let win: BrowserWindow;
			let reused = false;
			if (cached && !cached.window.isDestroyed() && cached.boundsKey === bKey) {
				warmSelectionOverlays.delete(snapshot.displayId);
				win = cached.window;
				win.setBounds(snapshot.display.bounds);
				if (isWindows) {
					win.setShape([]);
				}
				win.setIgnoreMouseEvents(false);
				reused = true;
			} else {
				if (cached && !cached.window.isDestroyed()) {
					cached.window.destroy();
				}
				warmSelectionOverlays.delete(snapshot.displayId);
				win = createOverlayBrowserWindow(snapshot.display.bounds, true);
			}
			const disposed = new DeferredPromise<void>();
			overlays.push({ window: win, disposed, reused, snapshot });
			win.once('closed', () => {
				void disposed.complete();
				if (!settled) {
					finish({
						kind: 'cancelled',
						mode: modeObs.get(),
						immediateAction: immediateActionObs.get(),
						wasTriggerWindowHidden,
					}, true);
				}
			});
		}

		const overlayWinSet = new Set(overlays.map(o => o.window));
		const immediateWindowRects = getOwnElectronWindowRects(overlayWinSet);
		const pageUrl = `data:text/html;charset=utf-8,${encodeURIComponent(SELECTION_OVERLAY_HTML)}`;

		// Always load & show overlays immediately (never block on desktopCapturer — even in immediate screenshot mode!).
		// Because overlays use setContentProtection(true), screen capture excludes them without hiding/flickering the UI.
		const startParallelSnapshotCapture = (): Promise<IDisplaySnapshot[]> => {
			const run = (async () => {
				const fresh = await captureAllDisplays(logService);
				if (!settled) {
					for (const o of overlays) {
						const match = fresh.find(s => s.displayId === o.snapshot.displayId);
						if (match) {
							o.snapshot = match;
							if (!o.window.isDestroyed()) {
								void o.window.webContents.executeJavaScript(`window.__updateSnapshot(${JSON.stringify(match.dataUrl)})`).catch(() => { });
							}
						}
					}
				}
				return fresh;
			})();
			inFlightSnapshotCapture = run;
			void run.finally(() => {
				if (inFlightSnapshotCapture === run) {
					inFlightSnapshotCapture = undefined;
				}
			});
			return run;
		};

		// In immediate screenshot mode, kick off the screen snapshot in parallel with showing the overlay!
		const initialImmediateScreenshot = modeObs.get() === 'quick' && immediateActionObs.get() === 'screenshot';
		if (initialImmediateScreenshot) {
			void startParallelSnapshotCapture().catch(() => { });
		}

		await Promise.all(overlays.map(overlay => overlay.reused ? Promise.resolve() : overlay.window.loadURL(pageUrl)));
		await Promise.all(overlays.map(async overlay => {
			if (overlay.window.isDestroyed()) {
				return;
			}
			const initPayload = {
				displayId: overlay.snapshot.displayId,
				width: overlay.snapshot.display.bounds.width,
				height: overlay.snapshot.display.bounds.height,
				scaleFactor: overlay.snapshot.display.scaleFactor,
				scaleX: overlay.snapshot.scaleX,
				scaleY: overlay.snapshot.scaleY,
				initialMode: modeObs.get(),
				initialImmediateAction: immediateActionObs.get(),
				useWindowShape: isWindows,
				showHud: overlay.snapshot.display.id === primaryCursorDisplay.id,
				snapshotDataUrl: overlay.snapshot.dataUrl,
				windowRects: clipWindowRectsToDisplay(immediateWindowRects, overlay.snapshot.display.bounds),
			};
			await overlay.window.webContents.executeJavaScript(`window.__init(${JSON.stringify(initPayload)})`);
		}));

		for (const overlay of overlays) {
			if (overlay.window.isDestroyed()) {
				continue;
			}
			if (overlay.snapshot.display.id === primaryCursorDisplay.id) {
				overlay.window.show();
				overlay.window.moveTop();
				overlay.window.focus();
			} else {
				overlay.window.showInactive();
			}
		}
		logService.info(`[GlobalScreenCapture] Overlay shown in ${Date.now() - tStart}ms (mode=${modeObs.get()}, reused=${overlays.every(o => o.reused)}, displays=${overlays.length})`);

		if (!initialImmediateScreenshot) {
			void resolveDisplaySourceIds(snapshots).catch(() => { });
		}

		// Declarative global shortcuts driven by VS Code observables:
		// 1. Escape: ONLY active when NOT placed, OR while actively dragging, OR in immediate mode.
		//    When a frame is placed and idle, Escape passes through to underlying apps!
		sessionDisposables.add(autorun(reader => {
			const isPlaced = placedObs.read(reader);
			const isDragging = draggingObs.read(reader);
			const isImmediate = modeObs.read(reader) === 'quick';
			const shouldHandleEsc = !isPlaced || isDragging || isImmediate;
			if (!shouldHandleEsc) {
				return;
			}
			try {
				if (globalShortcut.register('Escape', () => {
					if (!settled) {
						finish({
							kind: 'cancelled',
							mode: modeObs.get(),
							immediateAction: immediateActionObs.get(),
							wasTriggerWindowHidden,
						}, true);
					}
				})) {
					reader.delayedStore.add({ dispose: () => { try { globalShortcut.unregister('Escape'); } catch { } } });
				}
			} catch { }
		}));

		// 2. Ctrl+I: toggle immediate mode at any moment before a frame is placed.
		sessionDisposables.add(autorun(reader => {
			const isPlaced = placedObs.read(reader);
			if (isPlaced) {
				return;
			}
			try {
				if (globalShortcut.register('CommandOrControl+I', () => {
					if (settled) {
						return;
					}
					const next: GlobalScreenCaptureMode = modeObs.get() === 'frame' ? 'quick' : 'frame';
					modeObs.set(next, undefined);
					for (const o of overlays) {
						if (!o.window.isDestroyed()) {
							void o.window.webContents.executeJavaScript(`window.__syncMode(${JSON.stringify(next)})`).catch(() => { });
						}
					}
					if (next === 'quick' && immediateActionObs.get() === 'screenshot' && overlays.some(o => !o.snapshot.thumbnail) && !inFlightSnapshotCapture) {
						void startParallelSnapshotCapture().catch(() => { });
					}
				})) {
					reader.delayedStore.add({ dispose: () => { try { globalShortcut.unregister('CommandOrControl+I'); } catch { } } });
				}
			} catch { }
		}));

		// 3. Ctrl+S (screenshot) & Ctrl+R (record): active once a frame is placed.
		sessionDisposables.add(autorun(reader => {
			const isPlaced = placedObs.read(reader);
			if (!isPlaced) {
				return;
			}
			try {
				if (globalShortcut.register('CommandOrControl+S', () => {
					if (!settled) {
						for (const o of overlays) {
							if (!o.window.isDestroyed()) {
								void o.window.webContents.executeJavaScript('window.__triggerScreenshot && window.__triggerScreenshot()').catch(() => { });
							}
						}
					}
				})) {
					reader.delayedStore.add({ dispose: () => { try { globalShortcut.unregister('CommandOrControl+S'); } catch { } } });
				}
			} catch { }
			try {
				if (globalShortcut.register('CommandOrControl+R', () => {
					if (!settled) {
						for (const o of overlays) {
							if (!o.window.isDestroyed()) {
								void o.window.webContents.executeJavaScript('window.__triggerRecord && window.__triggerRecord()').catch(() => { });
							}
						}
					}
				})) {
					reader.delayedStore.add({ dispose: () => { try { globalShortcut.unregister('CommandOrControl+R'); } catch { } } });
				}
			} catch { }
		}));

		for (const overlay of overlays) {
			void pumpSelectionOverlayMessages(overlay, async msg => {
				if (settled) {
					return;
				}
				switch (msg.type) {
					case 'cancel':
						finish({
							kind: 'cancelled',
							mode: modeObs.get(),
							immediateAction: immediateActionObs.get(),
							wasTriggerWindowHidden,
						}, true);
						return;

					case 'set-ignore-mouse':
						if (!overlay.window.isDestroyed()) {
							if (msg.ignore) {
								overlay.window.setIgnoreMouseEvents(true, { forward: true });
							} else {
								overlay.window.setIgnoreMouseEvents(false);
							}
						}
						return;

					case 'set-shape':
						if (isWindows && !overlay.window.isDestroyed()) {
							const rects = (msg.shapeRects ?? []).map(r => ({
								x: Math.round(r.x),
								y: Math.round(r.y),
								width: Math.max(1, Math.round(r.width)),
								height: Math.max(1, Math.round(r.height)),
							}));
							overlay.window.setShape(rects);
						}
						return;

					case 'dragging-changed':
						draggingObs.set(!!msg.dragging, undefined);
						return;

					case 'placed-changed':
						placedObs.set(!!msg.placed, undefined);
						if (!overlay.window.isDestroyed()) {
							if (msg.placed) {
								overlay.window.blur();
							} else {
								if (isWindows) {
									overlay.window.setShape([]);
								}
								overlay.window.setIgnoreMouseEvents(false);
								overlay.window.focus();
							}
						}
						return;

					case 'mode-changed':
						if (msg.mode) {
							modeObs.set(msg.mode, undefined);
							for (const other of overlays) {
								if (other !== overlay && !other.window.isDestroyed()) {
									void other.window.webContents.executeJavaScript(`window.__syncMode(${JSON.stringify(msg.mode)})`).catch(() => { });
								}
							}
							if (msg.mode === 'quick' && immediateActionObs.get() === 'screenshot' && overlays.some(o => !o.snapshot.thumbnail) && !inFlightSnapshotCapture) {
								void startParallelSnapshotCapture().catch(() => { });
							}
						}
						return;

					case 'immediate-action-changed':
						if (msg.immediateAction) {
							immediateActionObs.set(msg.immediateAction, undefined);
							for (const other of overlays) {
								if (other !== overlay && !other.window.isDestroyed()) {
									void other.window.webContents.executeJavaScript(`window.__syncImmediateAction(${JSON.stringify(msg.immediateAction)})`).catch(() => { });
								}
							}
							if (modeObs.get() === 'quick' && msg.immediateAction === 'screenshot' && overlays.some(o => !o.snapshot.thumbnail) && !inFlightSnapshotCapture) {
								void startParallelSnapshotCapture().catch(() => { });
							}
						}
						return;

					case 'selection-started':
						for (const other of overlays) {
							if (other !== overlay && !other.window.isDestroyed()) {
								void other.window.webContents.executeJavaScript('window.__clearSelection()').catch(() => { });
							}
						}
						return;

					case 'capture':
						if (msg.rect) {
							let snapshotToCrop = overlay.snapshot;
							if (msg.frozen && inFlightSnapshotCapture) {
								const fresh = await inFlightSnapshotCapture;
								snapshotToCrop = fresh.find(s => s.displayId === overlay.snapshot.displayId) ?? overlay.snapshot;
							} else if (msg.frozen === false || !snapshotToCrop.thumbnail) {
								const fresh = await captureAllDisplays(logService);
								snapshotToCrop = fresh.find(s => s.displayId === overlay.snapshot.displayId) ?? overlay.snapshot;
							}
							const imagePng = cropDisplaySnapshot(snapshotToCrop, msg.rect);
							const db = snapshotToCrop.display.bounds;
							finish({
								kind: 'screenshot',
								mode: modeObs.get(),
								immediateAction: immediateActionObs.get(),
								imagePng,
								bounds: {
									x: db.x + Math.round(msg.rect.x),
									y: db.y + Math.round(msg.rect.y),
									width: Math.round(msg.rect.width),
									height: Math.round(msg.rect.height),
									scaleFactor: snapshotToCrop.display.scaleFactor,
								},
								displayId: snapshotToCrop.displayId,
								sourceId: snapshotToCrop.sourceId,
								wasTriggerWindowHidden,
							}, true);
						}
						return;

					case 'record':
						if (msg.rect) {
							if (!overlay.snapshot.sourceId) {
								await resolveDisplaySourceIds(overlays.map(o => o.snapshot));
							}
							const db = overlay.snapshot.display.bounds;
							finish({
								kind: 'record',
								mode: modeObs.get(),
								immediateAction: immediateActionObs.get(),
								bounds: {
									x: db.x + Math.round(msg.rect.x),
									y: db.y + Math.round(msg.rect.y),
									width: Math.round(msg.rect.width),
									height: Math.round(msg.rect.height),
									scaleFactor: overlay.snapshot.display.scaleFactor,
								},
								displayId: overlay.snapshot.displayId,
								sourceId: overlay.snapshot.sourceId,
								displayBounds: db,
								rect: {
									x: Math.round(msg.rect.x),
									y: Math.round(msg.rect.y),
									width: Math.round(msg.rect.width),
									height: Math.round(msg.rect.height),
								},
								wasTriggerWindowHidden,
							}, false);
						}
						return;
				}
			}, logService);
		}
	} catch (error) {
		logService.error('[GlobalScreenCapture] Selection failed:', error);
		finish({
			kind: 'cancelled',
			mode: modeObs.get(),
			immediateAction: immediateActionObs.get(),
			wasTriggerWindowHidden,
		}, true);
	}

	return resultDeferred.p;
}

async function pumpSelectionOverlayMessages(
	overlay: ISelectionOverlayInstance,
	onMessage: (msg: ISelectionOverlayMessage) => Promise<void>,
	logService: ILogService
): Promise<void> {
	while (!overlay.disposed.isSettled && !overlay.window.isDestroyed()) {
		try {
			const msg = await Promise.race([
				overlay.window.webContents.executeJavaScript('window.__nextMessage()') as Promise<ISelectionOverlayMessage | null>,
				overlay.disposed.p.then(() => undefined),
			]);
			if (!msg || overlay.disposed.isSettled) {
				break;
			}
			await onMessage(msg);
		} catch (error) {
			if (!overlay.disposed.isSettled && !overlay.window.isDestroyed()) {
				logService.trace('[GlobalScreenCapture] Overlay message pump ended:', error);
			}
			break;
		}
	}
}

export async function startGlobalScreenCaptureRecordingOverlay(
	triggeringWindow: BrowserWindow | undefined,
	options: IGlobalScreenCaptureRecordingOverlayOptions,
	onControl: (event: IGlobalScreenCaptureControlEvent) => void,
	logService: ILogService
): Promise<string> {
	const sessionId = generateUuid();
	const win = createOverlayBrowserWindow(options.displayBounds, false);
	const disposed = new DeferredPromise<void>();
	const active: IActiveRecordingOverlay = {
		window: win,
		disposed,
		triggeringWindow,
		restoreTriggerWindowOnStop: !!options.restoreTriggerWindowOnStop,
	};
	activeRecordingOverlays.set(sessionId, active);

	win.setIgnoreMouseEvents(true, { forward: true });
	win.on('closed', () => {
		void disposed.complete();
		activeRecordingOverlays.delete(sessionId);
	});

	const pageUrl = `data:text/html;charset=utf-8,${encodeURIComponent(RECORDING_OVERLAY_HTML)}`;
	await win.loadURL(pageUrl);
	if (!win.isDestroyed()) {
		await win.webContents.executeJavaScript(`window.__init(${JSON.stringify({
			displayWidth: options.displayBounds.width,
			displayHeight: options.displayBounds.height,
			rect: options.rect,
		})})`);
		win.showInactive();
		void pumpRecordingOverlayMessages(sessionId, active, onControl, logService);
	}

	return sessionId;
}

async function pumpRecordingOverlayMessages(
	sessionId: string,
	active: IActiveRecordingOverlay,
	onControl: (event: IGlobalScreenCaptureControlEvent) => void,
	logService: ILogService
): Promise<void> {
	while (!active.disposed.isSettled && !active.window.isDestroyed()) {
		try {
			const msg = await Promise.race([
				active.window.webContents.executeJavaScript('window.__nextMessage()') as Promise<IRecordingOverlayMessage>,
				active.disposed.p.then(() => undefined),
			]);
			if (!msg || active.disposed.isSettled) {
				break;
			}
			if (msg.type === 'set-ignore-mouse' && !active.window.isDestroyed()) {
				if (msg.ignore) {
					active.window.setIgnoreMouseEvents(true, { forward: true });
				} else {
					active.window.setIgnoreMouseEvents(false);
				}
			} else if (msg.type === 'control' && msg.action) {
				onControl({ sessionId, action: msg.action });
			}
		} catch (error) {
			if (!active.disposed.isSettled && !active.window.isDestroyed()) {
				logService.trace('[GlobalScreenCapture] Recording overlay message pump ended:', error);
			}
			break;
		}
	}
}

export async function updateGlobalScreenCaptureRecordingOverlay(sessionId: string, state: IGlobalScreenCaptureRecordingOverlayState): Promise<void> {
	const active = activeRecordingOverlays.get(sessionId);
	if (!active || active.window.isDestroyed()) {
		return;
	}
	await active.window.webContents.executeJavaScript(`window.__update(${JSON.stringify(state)})`).catch(() => { });
}

export async function stopGlobalScreenCaptureRecordingOverlay(sessionId: string): Promise<void> {
	const active = activeRecordingOverlays.get(sessionId);
	if (!active) {
		return;
	}
	activeRecordingOverlays.delete(sessionId);
	void active.disposed.complete();
	if (!active.window.isDestroyed()) {
		active.window.destroy();
	}
	if (active.restoreTriggerWindowOnStop) {
		restoreGlobalScreenCaptureTriggerWindow(active.triggeringWindow);
	}
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/browser.css';
import { $, addDisposableListener, DragAndDropObserver, EventType, registerExternalFocusChecker } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { registerOverlayAnchor } from '../../../../base/browser/overlayLayoutElement.js';
import type { CodeWindow } from '../../../../base/browser/window.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { equalSets } from '../../../../base/common/collections.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IBrowserViewKeyDownEvent } from '../../../../platform/browserView/common/browserView.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { BrowserDimOverlaySettingId, IBrowserViewModel } from '../common/browserView.js';
import { BrowserOverlayManager, BrowserOverlayType } from './overlayManager.js';
import { BrowserDialogs } from './browserDialogs.js';
import { registerInputDropTarget } from '../../../browser/dnd.js';

/** How long a drag holds over the drop target of a paused page before the page resumes to take the drop. */
const DRAG_RESUME_DELAY = 1000;

/** How long after the last drag event over the window a drag counts as over: none fire while it is outside the window. */
const DRAG_END_DELAY = 1000;

/** How long after a drag leaves the window's DOM, such as for another window, the drag counts as over there. */
const DRAG_LEAVE_DELAY = 100;

const originalHtmlElementFocus = HTMLElement.prototype.focus;

export function focusWebContentsViewContainer(container: HTMLElement): void {
	originalHtmlElementFocus.call(container);
	container.ownerDocument.getSelection()?.removeAllRanges();
}

/** Native browser content presentation without browser chrome or editor ownership. */
export class WebContentsViewHost extends Disposable {

	private _container: HTMLElement | undefined;
	private _model: IBrowserViewModel | undefined;
	private _editorVisible = false;
	/** The types of the overlays that overlap the page. */
	private _overlayTypes: ReadonlySet<BrowserOverlayType> = new Set();
	private _hiddenAsAnchor = false;
	/** Whether a drag over the window pauses the page, which covers the workbench's drop targets otherwise. */
	private _dragPaused = false;
	/** Whether the page resumed for the drag to drop into it: drags over the page's container do not pause it again. */
	private _dragResumed = false;

	private readonly _placeholderScreenshot = $('.browser-placeholder-screenshot');
	private readonly _overlayPauseElement = $('.browser-overlay-paused');
	private readonly _dropTargetElement = $('.browser-overlay-drop-target');
	private readonly _dragEndScheduler = this._register(new RunOnceScheduler(() => this._endDrag(), DRAG_END_DELAY));
	private readonly _dragResumeScheduler = this._register(new RunOnceScheduler(() => this._resumeForDrop(), DRAG_RESUME_DELAY));
	private readonly _overlayManager: BrowserOverlayManager;
	private readonly _dialogs: BrowserDialogs;
	private readonly _modelStore = this._register(new DisposableStore());
	private readonly _screenshotHandle = this._register(new MutableDisposable());
	private _focusTimeout: ReturnType<typeof setTimeout> | undefined;
	private _screenshotSequence = 0;

	get screenshotElement(): HTMLElement { return this._placeholderScreenshot; }
	get pauseElement(): HTMLElement { return this._overlayPauseElement; }

	/** Whether overlays overlap the page, which hides it behind its placeholder. */
	private get _obscured(): boolean {
		return this._overlayTypes.size > 0 || this._dragPaused;
	}

	/** Whether only the screenshot tool's overlay overlaps the page, which hides it without pausing it. */
	private get _screenshotToolOnly(): boolean {
		return !this._dragPaused && this._overlayTypes.size === 1 && this._overlayTypes.has(BrowserOverlayType.ScreenshotTool);
	}

	constructor(
		private readonly targetWindow: CodeWindow,
		private readonly ensureBrowserFocus: () => void,
		@ILogService private readonly logService: ILogService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._dialogs = this._register(instantiationService.createInstance(BrowserDialogs));

		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(BrowserDimOverlaySettingId)) {
				this._refresh();
			}
		}));

		this._overlayManager = this._register(new BrowserOverlayManager(targetWindow));
		const message = $('.browser-overlay-paused-message');
		const heading = $('.browser-overlay-paused-heading');
		const detail = $('.browser-overlay-paused-detail');
		heading.textContent = localize('browser.overlayPauseHeading.notification', "Paused due to Notification");
		detail.textContent = localize('browser.overlayPauseDetail.notification', "Dismiss the notification to continue using the browser.");
		message.appendChild(heading);
		message.appendChild(detail);
		this._overlayPauseElement.appendChild(message);
		this._createDropTarget();
		this._registerDragListeners();

		this._register(this._overlayManager.onDidChangeOverlayState(() => this._refreshOverlayObscured()));
		this._refresh();
	}

	onContainerCreated(container: HTMLElement): void {
		this._container = container;
		// What moves the container by transforms, such as a card dragged in a window, hides the page meanwhile: it does not move with it
		this._register(registerOverlayAnchor(container, {
			setHidden: hidden => {
				this._hiddenAsAnchor = hidden;
				this._refresh(false, true);
			}
		}));
		this._register(addDisposableListener(container, EventType.FOCUS, () => this.tryFocus()));
		this._register(addDisposableListener(container, EventType.BLUR, () => this._cancelFocusTimeout()));
		this._register(registerExternalFocusChecker(() => ({
			hasFocus: this._model?.focused ?? false,
			window: this._model?.focused ? this.targetWindow : undefined,
		})));
		this._refreshOverlayObscured();
	}

	/**
	 * Shows or hides the page with its container. A hide waits a frame so the screenshot
	 * placeholder can take over, unless `immediate`, because the container itself is
	 * hidden and nothing would bridge that frame.
	 */
	setVisible(visible: boolean, immediate = false): void {
		if (this._editorVisible !== visible) {
			this._editorVisible = visible;
			this._refresh(false, immediate);
			this._dialogs.setVisible(visible);
		} else if (!visible && immediate) {
			// A hide requested earlier in this frame still waits for that frame, so hide now.
			this._refresh(false, true);
		}
	}

	layout(): void {
		this._refreshOverlayObscured();
	}

	tryFocus(): boolean {
		if (!this._model?.url) {
			return false;
		}
		this._container?.focus();
		if (this._focusTimeout || !this._model) {
			return true;
		}
		this._focusTimeout = setTimeout(() => {
			this._focusTimeout = undefined;
			const targetDocument = this.targetWindow.document;
			if (!targetDocument.hasFocus() || targetDocument.activeElement !== this._container) {
				return;
			}
			if (this._model?.visible) {
				void this._model.focus();
			} else {
				this.ensureBrowserFocus();
			}
		}, 10);
		return true;
	}

	setModel(model: IBrowserViewModel | undefined): void {
		if (model === this._model) {
			return;
		}
		this._detachModel();
		if (!model) {
			return;
		}
		this._model = model;
		this._dialogs.setModel(model);
		this._setBackgroundImage(model.screenshot);
		this._modelStore.add(model.onDidChangeVisibility(() => void this._captureScreenshot()));
		this._modelStore.add(model.onDidKeyCommand(event => void this._handleKeyEvent(event)));
		this._modelStore.add(model.onDidNavigate(() => this._refresh(true)));
		this._modelStore.add(model.onDidChangeLoadingState(() => this._refresh(true)));
		this._modelStore.add(model.onWillDispose(() => this._detachModel(true)));
		this._refresh();
		void this._captureScreenshot();
	}

	private _detachModel(modelDisposing = false): void {
		this._screenshotSequence++;
		const model = this._model;
		if (model && !modelDisposing) {
			void model.setVisible(false).catch(error => this.logService.error('Failed to hide detached browser view', error));
		}
		this._model = undefined;
		this._dialogs.setModel(undefined);
		this._modelStore.clear();
		this._screenshotHandle.clear();
		this._cancelFocusTimeout();
		this._setBackgroundImage(undefined);
		this._refresh();
	}

	override dispose(): void {
		this._detachModel();
		super.dispose();
	}

	private _shouldShowPage(): boolean {
		return this._editorVisible
			&& !this._obscured
			&& !this._hiddenAsAnchor
			&& !!this._model?.url
			&& !this._model.error;
	}

	private _refresh(restartScreenshot = false, hideImmediately = false): void {
		if (restartScreenshot) {
			this._screenshotSequence++;
		}
		if (this._model?.error) {
			this._screenshotHandle.clear();
			this._setBackgroundImage(undefined);
		}
		const placeholderActive = !!this._model?.url && !this._model.error;
		this._placeholderScreenshot.style.display = placeholderActive ? '' : 'none';
		const pauseActive = !!this._model?.url && this._editorVisible && this._obscured && !this._screenshotToolOnly;
		// Notifications and drags always dim the page and show the banner; the setting covers other overlays.
		const dim = pauseActive && (this._dragPaused || this._overlayTypes.has(BrowserOverlayType.Notification) || this.configurationService.getValue<boolean>(BrowserDimOverlaySettingId) !== false);
		this._overlayPauseElement.classList.toggle('visible', dim);
		this._overlayPauseElement.classList.toggle('show-drop-target', pauseActive && this._dragPaused);
		if (!this._model) {
			return;
		}
		const show = this._shouldShowPage();
		if (show === this._model.visible) {
			if (show && restartScreenshot) {
				void this._captureScreenshot();
			}
			return;
		}
		if (show) {
			void this._model.setVisible(true);
			const targetDocument = this.targetWindow.document;
			if (targetDocument.hasFocus() && targetDocument.activeElement === this._container) {
				this.tryFocus();
			}
		} else {
			void this._captureScreenshot();
			if (hideImmediately) {
				void this._model.setVisible(false);
				return;
			}
			this.targetWindow.requestAnimationFrame(() => {
				if (this._model && !this._shouldShowPage()) {
					void this._model.setVisible(false);
				}
			});
		}
	}

	private _createDropTarget(): void {
		const heading = $('.browser-overlay-drop-target-heading');
		const detail = $('.browser-overlay-drop-target-detail');
		const headingText = localize('browser.dropTargetHeading', "Drag here to drop into the page");
		heading.textContent = headingText;
		detail.textContent = localize('browser.dropTargetDetail', "The page is paused while you drag. Hold here for a moment to resume it.");
		this._dropTargetElement.append(heading, detail);
		this._overlayPauseElement.appendChild(this._dropTargetElement);

		// Editor drop overlays over the page's group give the drag to the drop target where it shows, labelled as the target is.
		this._register(registerInputDropTarget(this._dropTargetElement, {
			accepts: () => this._dragPaused,
			getHint: () => headingText,
		}));
		this._register(new DragAndDropObserver(this._dropTargetElement, {
			onDragEnter: () => {
				this._dropTargetElement.classList.add('drag-over');
				this._dragResumeScheduler.schedule();
			},
			onDragOver: e => {
				// Nothing drops here: the page takes the drop once it resumes.
				if (e.dataTransfer) {
					e.dataTransfer.dropEffect = 'none';
				}
			},
			onDragLeave: () => this._resetDropTarget(),
			onDrop: () => this._resetDropTarget(),
			onDragEnd: () => this._resetDropTarget(),
		}));
	}

	private _registerDragListeners(): void {
		const onDrag = (e: DragEvent) => this._onWindowDrag(e);
		this._register(addDisposableListener(this.targetWindow, EventType.DRAG_ENTER, onDrag, true));
		this._register(addDisposableListener(this.targetWindow, EventType.DRAG_OVER, onDrag, true));
		this._register(addDisposableListener(this.targetWindow, EventType.DRAG_LEAVE, (e: DragEvent) => {
			if (!e.relatedTarget) {
				this._dragEndScheduler.schedule(DRAG_LEAVE_DELAY);
			}
		}, true));
		this._register(addDisposableListener(this.targetWindow, EventType.DROP, () => this._endDrag(), true));
		this._register(addDisposableListener(this.targetWindow, EventType.DRAG_END, () => this._endDrag(), true));
	}

	private _onWindowDrag(e: DragEvent): void {
		this._dragEndScheduler.schedule(DRAG_END_DELAY);
		if (this._dragResumed && this._isOverContainer(e)) {
			// The page resumed under the drag; the window sees the drag until the page shows.
			return;
		}
		this._dragResumed = false;
		this._setDragPaused(true);
	}

	private _isOverContainer(e: DragEvent): boolean {
		const bounds = this._container?.getBoundingClientRect();
		return !!bounds && e.clientX >= bounds.left && e.clientX <= bounds.right && e.clientY >= bounds.top && e.clientY <= bounds.bottom;
	}

	private _resumeForDrop(): void {
		this._dragResumed = true;
		this._setDragPaused(false);
	}

	private _endDrag(): void {
		this._dragEndScheduler.cancel();
		this._dragResumed = false;
		this._setDragPaused(false);
	}

	private _setDragPaused(paused: boolean): void {
		if (this._dragPaused === paused) {
			return;
		}
		this._dragPaused = paused;
		if (!paused) {
			this._resetDropTarget();
		}
		this._refresh();
	}

	private _resetDropTarget(): void {
		this._dragResumeScheduler.cancel();
		this._dropTargetElement.classList.remove('drag-over');
	}

	private _refreshOverlayObscured(): void {
		if (!this._container) {
			return;
		}
		const types = new Set(this._overlayManager.getOverlappingOverlays(this._container).map(overlay => overlay.type));
		this._overlayPauseElement.classList.toggle('show-message', types.has(BrowserOverlayType.Notification));
		if (!equalSets(types, this._overlayTypes)) {
			this._overlayTypes = types;
			this._refresh();
		}
	}

	private async _captureScreenshot(): Promise<void> {
		this._screenshotHandle.clear();
		const model = this._model;
		const sequence = this._screenshotSequence;
		if (!model?.url || model.error || !model.visible) {
			return;
		}
		try {
			const screenshot = await model.captureScreenshot({ quality: 80, includeDevTools: true });
			if (this._model === model && sequence === this._screenshotSequence && !model.error) {
				this._setBackgroundImage(screenshot);
			}
		} catch (error) {
			if (this._model === model && model.visible && !this._store.isDisposed) {
				this.logService.error('Failed to capture browser view screenshot', error);
			}
		}
		if (this._model === model && sequence === this._screenshotSequence && !model.error && !this._store.isDisposed) {
			const handle = setTimeout(() => void this._captureScreenshot(), 1000);
			this._screenshotHandle.value = toDisposable(() => clearTimeout(handle));
		}
	}

	private _setBackgroundImage(buffer: VSBuffer | undefined): void {
		this._placeholderScreenshot.style.backgroundImage = buffer
			? `url('data:image/jpeg;base64,${encodeBase64(buffer)}')`
			: '';
	}

	private async _handleKeyEvent(keyEvent: IBrowserViewKeyDownEvent): Promise<void> {
		if (!this._container) {
			return;
		}
		try {
			const event = new StandardKeyboardEvent(new KeyboardEvent('keydown', keyEvent));
			this.keybindingService.dispatchEvent(event, this._container);
		} catch (error) {
			this.logService.error('Failed to dispatch browser view key event', error);
		}
	}

	private _cancelFocusTimeout(): void {
		if (this._focusTimeout) {
			clearTimeout(this._focusTimeout);
			this._focusTimeout = undefined;
		}
	}
}

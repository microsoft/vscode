/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import electron from 'electron';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore } from '../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../base/common/platform.js';
import { AddFirstParameterToFunctions } from '../../../base/common/types.js';
import { URI, UriComponents } from '../../../base/common/uri.js';
import { IAuxiliaryWindow } from '../../auxiliaryWindow/electron-main/auxiliaryWindow.js';
import { IAuxiliaryWindowsMainService } from '../../auxiliaryWindow/electron-main/auxiliaryWindows.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { IDialogMainService } from '../../dialogs/electron-main/dialogMainService.js';
import { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { ILifecycleMainService } from '../../lifecycle/electron-main/lifecycleMainService.js';
import { ILogService } from '../../log/common/log.js';
import { IWindowSettings } from '../../window/common/window.js';
import { IBaseWindow, ICodeWindow } from '../../window/electron-main/window.js';
import { IWindowsMainService, OpenContext } from '../../windows/electron-main/windows.js';
import { ISingleFolderWorkspaceIdentifier, isSingleFolderWorkspaceIdentifier, isUntitledWorkspace, isWorkspaceIdentifier, IWorkspaceIdentifier } from '../../workspace/common/workspace.js';
import { ICommonSpacesService, ISpaceOperationResult, ISpacesSnapshot, ISpaceWorkspace, SPACES_ENABLED_SETTING, SpaceOperationResult } from '../common/spaces.js';
import { SpacesModel } from '../common/spacesModel.js';

export const ISpacesMainService = createDecorator<ISpacesMainService>('spacesMainService');

/**
 * Main process side of `ICommonSpacesService`: every method first takes the id
 * of the calling window (`undefined` when called from the main process).
 */
export interface ISpacesMainService extends AddFirstParameterToFunctions<ICommonSpacesService, Promise<unknown> /* only methods, not events */, number | undefined /* window ID */> { }

/** The on-screen frame that the Spaces share: the active Space's normal bounds and whether it is maximized. */
interface ISpaceFrame {
	readonly bounds: electron.Rectangle;
	readonly maximized: boolean;
}

/** A Space whose window is being destroyed after its renderer crashed, waiting for the window that replaces it. */
interface IDestroyedSpace {
	readonly spaceId: string;
	readonly workspaceId: string | undefined;
	readonly remoteAuthority: string | undefined;
	readonly frame: ISpaceFrame | undefined;
}

/**
 * Hosts Spaces as regular code windows that share one on-screen frame: the active Space is shown
 * and the others are hidden with `BrowserWindow.hide()`, which runs none of the unload/load lifecycle,
 * so their extension hosts, terminals and workbench state stay alive. Windows that are minimized or in
 * full screen do not share the frame and are not hidden; neither are the other Spaces while the active
 * Space is in full screen.
 */
export class SpacesMainService extends Disposable implements ISpacesMainService {

	declare readonly _serviceBrand: undefined;

	private readonly model = this._register(new SpacesModel());

	private readonly _onDidChangeSpaces = this._register(new Emitter<ISpacesSnapshot>());
	readonly onDidChangeSpaces = this._onDidChangeSpaces.event;

	private readonly windowListeners = this._register(new DisposableMap<number, DisposableStore>());

	/** Frame of the most recently visible Space, used when the active Space window is gone. */
	private lastFrame: ISpaceFrame | undefined;

	/** Auxiliary windows (e.g. editors moved into a new window) hidden together with their Space, by Space window id. */
	private readonly hiddenAuxiliaryWindows = new Map<number, number[]>();

	/** Focus and attention listeners on the auxiliary windows of inactive Spaces, by Space window id and auxiliary window id. */
	private readonly auxiliaryWindowListeners = this._register(new DisposableMap<number, DisposableMap<number, DisposableStore>>());

	/** By crashed window id. After "Reopen", the replacement window opens before the crashed window closes. */
	private readonly destroyedSpaces = new Map<number, IDestroyedSpace>();

	/** Load listeners on windows opened while `destroyedSpaces` wait for their replacement. */
	private readonly replacementCandidates = this._register(new DisposableStore());

	/** Inactive Spaces that showed a dialog, which quitting may wait for. */
	private readonly spacesWithDialog = new Set<string>();

	/** Set when a hidden Space was shown for a prompt while quitting, so that the next Space is shown when it closes. */
	private revealedDuringQuit = false;

	/** Windows that Spaces hid. On macOS `show` is also emitted when a window is uncovered, so it only counts for these. */
	private readonly windowsHiddenBySpaces = new WeakSet<electron.BrowserWindow>();

	/** Cleared while other Spaces stay visible next to an active Space in full screen. */
	private inactiveSpacesHidden = true;

	/** Windows created while native tabs were on can be tabbed until the next restart. */
	private readonly nativeTabsAtStartup: boolean;

	constructor(
		@IWindowsMainService private readonly windowsMainService: IWindowsMainService,
		@IAuxiliaryWindowsMainService private readonly auxiliaryWindowsMainService: IAuxiliaryWindowsMainService,
		@IEnvironmentMainService private readonly environmentMainService: IEnvironmentMainService,
		@ILifecycleMainService private readonly lifecycleMainService: ILifecycleMainService,
		@IDialogMainService private readonly dialogMainService: IDialogMainService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ILogService private readonly logService: ILogService
	) {
		super();

		this.nativeTabsAtStartup = this.isNativeTabsEnabled();

		this._register(this.model.onDidChange(() => this._onDidChangeSpaces.fire(this.model.snapshot())));
		this._register(this.windowsMainService.onDidOpenWindow(window => this.onDidOpenWindow(window)));
		this._register(this.windowsMainService.onDidSignalReadyWindow(window => this.onDidSignalReadyWindow(window)));
		this._register(this.auxiliaryWindowsMainService.onDidAssignParent(auxiliaryWindow => this.onDidAssignAuxiliaryWindowParent(auxiliaryWindow)));
		this._register(this.lifecycleMainService.onBeforeShutdown(() => this.revealedDuringQuit = false)); // every quit attempt starts over
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(SPACES_ENABLED_SETTING) && !this.isEnabled()) {
				this.dissolve();
			}
		}));
	}

	async getSpaces(windowId: number | undefined): Promise<ISpacesSnapshot> {
		return this.model.snapshot();
	}

	async addCurrentWindowAsSpace(windowId: number | undefined): Promise<ISpaceOperationResult> {
		if (!this.isEnabled()) {
			return { result: SpaceOperationResult.Disabled };
		}

		const window = this.getSupportedWindow(windowId);
		if (!window) {
			return { result: SpaceOperationResult.UnsupportedWindow };
		}

		const activeWindow = this.getActiveSpaceWindow();
		const blocked = this.getBlockingResult(activeWindow !== window ? [activeWindow, window] : []);
		if (blocked) {
			return { result: blocked };
		}

		return this.adoptAsActiveSpace(window);
	}

	async createEmptySpace(windowId: number | undefined): Promise<ISpaceOperationResult> {
		return this.openAsSpace(windowId, () => this.windowsMainService.openEmptyWindow({
			context: OpenContext.API,
			contextWindowId: windowId
		}));
	}

	async openFolderAsSpace(windowId: number | undefined, folderUri: UriComponents): Promise<ISpaceOperationResult> {
		return this.openAsSpace(windowId, () => this.windowsMainService.open({
			context: OpenContext.API,
			contextWindowId: windowId,
			cli: this.environmentMainService.args,
			urisToOpen: [{ folderUri: URI.revive(folderUri) }],
			forceNewWindow: true
		}));
	}

	async openWorkspaceAsSpace(windowId: number | undefined, workspaceUri: UriComponents): Promise<ISpaceOperationResult> {
		return this.openAsSpace(windowId, () => this.windowsMainService.open({
			context: OpenContext.API,
			contextWindowId: windowId,
			cli: this.environmentMainService.args,
			urisToOpen: [{ workspaceUri: URI.revive(workspaceUri) }],
			forceNewWindow: true
		}));
	}

	async switchToSpace(windowId: number | undefined, spaceId: string): Promise<ISpaceOperationResult> {
		if (!this.isEnabled()) {
			return { result: SpaceOperationResult.Disabled };
		}

		return this.activate(spaceId);
	}

	async closeSpace(windowId: number | undefined, spaceId: string): Promise<ISpaceOperationResult> {
		const space = this.model.getSpace(spaceId);
		const window = space ? this.windowsMainService.getWindowById(space.windowId) : undefined;
		if (!space || !window?.win) {
			return { result: SpaceOperationResult.UnknownSpace };
		}

		// Show the Space first so that a veto dialog (e.g. unsaved changes) is visible
		const activation = this.activate(spaceId);
		if (activation.result !== SpaceOperationResult.Ok) {
			return activation;
		}

		// May be vetoed; `onDidCloseWindow` removes the Space
		window.close();

		return { result: SpaceOperationResult.Ok, space };
	}

	async renameSpace(windowId: number | undefined, spaceId: string, name: string): Promise<ISpaceOperationResult> {
		if (!this.model.rename(spaceId, name)) {
			return { result: SpaceOperationResult.UnknownSpace };
		}

		return { result: SpaceOperationResult.Ok, space: this.model.getSpace(spaceId) };
	}

	async revealCurrentSpace(windowId: number | undefined): Promise<void> {
		const space = typeof windowId === 'number' ? this.model.getSpaceByWindowId(windowId) : undefined;
		if (space && space.state !== 'active') {
			if (this.lifecycleMainService.quitRequested) {
				this.revealedDuringQuit = true;
			}

			this.activate(space.id, { reveal: true });
		}
	}

	async revealCurrentSpaceIfNoneActive(windowId: number | undefined): Promise<void> {
		if (!this.model.getActiveSpace()) {
			await this.revealCurrentSpace(windowId);
		}
	}

	async requestAttention(windowId: number | undefined): Promise<void> {
		const space = typeof windowId === 'number' ? this.model.getSpaceByWindowId(windowId) : undefined;
		if (space && space.state !== 'active') {
			this.spacesWithDialog.add(space.id);
			this.markNeedsAttention(space.id);
		}
	}

	private markNeedsAttention(spaceId: string): void {
		if (this.model.setNeedsAttention(spaceId)) {
			this.logService.trace(`[spaces] Space ${spaceId} needs attention`);
		}
	}

	private async openAsSpace(callerWindowId: number | undefined, open: () => Promise<ICodeWindow[]>): Promise<ISpaceOperationResult> {
		if (!this.isEnabled()) {
			return { result: SpaceOperationResult.Disabled };
		}

		// Both the active Space and the calling window are hidden once the new Space is shown
		const callerWindow = this.getSupportedWindow(callerWindowId);
		const blocked = this.getBlockingResult([this.getActiveSpaceWindow(), callerWindow]);
		if (blocked) {
			return { result: blocked };
		}

		// New windows would open in full screen
		if (this.getWindowSettings()?.newWindowDimensions === 'fullscreen') {
			return { result: SpaceOperationResult.NewWindowFullScreen };
		}

		// The window that runs the first Spaces command becomes a Space itself
		if (callerWindow) {
			const adoption = this.adoptAsActiveSpace(callerWindow);
			if (adoption.result !== SpaceOperationResult.Ok) {
				return adoption;
			}
		}

		const [window] = await open();
		if (!this.isEnabled()) {
			return { result: SpaceOperationResult.Disabled }; // turned off while the window was opening
		}

		if (!window?.win || !this.isSupportedWindow(window)) {
			return { result: SpaceOperationResult.OpenFailed };
		}

		// `open` may return an existing window, and the active Space may have changed meanwhile
		const isNewSpace = !this.model.getSpaceByWindowId(window.id);
		if (isNewSpace) {
			const blockedAfterOpen = this.getBlockingResult([this.getActiveSpaceWindow(), window]);
			if (blockedAfterOpen) {
				return { result: blockedAfterOpen };
			}
		}

		const space = this.adopt(window);

		return this.activate(space.id, { takeFrame: isNewSpace });
	}

	/**
	 * Returns why the operation cannot change the Space group right now, if it cannot.
	 * @param windows the windows that the operation would hide or make the active Space
	 */
	private getBlockingResult(windows: ReadonlyArray<ICodeWindow | undefined>): SpaceOperationResult | undefined {

		// Native tabs group windows in one OS frame themselves
		if (this.nativeTabsAtStartup || this.isNativeTabsEnabled()) {
			return SpaceOperationResult.NativeTabs;
		}

		if (windows.some(window => window && this.isInFullScreen(window))) {
			return SpaceOperationResult.FullScreen;
		}

		return undefined;
	}

	/**
	 * Adds the window as Space and makes it the active one. A window that joins
	 * keeps its own frame; a hidden Space takes over the frame of the active Space.
	 */
	private adoptAsActiveSpace(window: ICodeWindow): ISpaceOperationResult {
		const isNewSpace = !this.model.getSpaceByWindowId(window.id);
		const space = this.adopt(window);

		return this.activate(space.id, { keepTargetFrame: isNewSpace });
	}

	private adopt(window: ICodeWindow) {
		const existing = this.model.getSpaceByWindowId(window.id);
		if (existing) {
			return existing;
		}

		const space = this.model.add({ windowId: window.id, workspace: this.toSpaceWorkspace(window.openedWorkspace) });
		this.logService.trace(`[spaces] window ${window.id} added as Space '${space.name}' (${space.id})`);

		this.registerWindowListeners(window, space.id);

		return space;
	}

	private registerWindowListeners(window: ICodeWindow, spaceId: string): void {
		const disposables = new DisposableStore();
		this.windowListeners.set(window.id, disposables);

		this.registerVisibilityListeners(window, window.id, disposables);

		const win = window.win;
		if (win) {

			// Remember the frame before the window is destroyed so the next Space can take its place
			disposables.add(Event.fromNodeEventEmitter(win, 'close')(() => {
				if (this.model.getSpaceByWindowId(window.id)?.state === 'active' && !win.isDestroyed()) {
					this.lastFrame = captureFrame(window, win);
				}
			}));

			// The window shows a dialog to reopen or close it, which has to be seen (as in `CodeWindow.onWindowError`)
			disposables.add(Event.fromNodeEventEmitter(win, 'unresponsive')(() => {
				if (!win.webContents.isDevToolsOpened()) {
					this.onDidRevealWindow(window.id, window);
				}
			}));
			disposables.add(Event.fromNodeEventEmitter(win.webContents, 'render-process-gone')(() => this.onDidRevealWindow(window.id, window)));
		}

		disposables.add(window.onDidDestroy(() => this.destroyedSpaces.set(window.id, {
			spaceId,
			workspaceId: window.openedWorkspace?.id,
			remoteAuthority: window.remoteAuthority,
			frame: win && !win.isDestroyed() ? captureFrame(window, win) : undefined
		})));
		disposables.add(window.onWillLoad(e => this.model.updateWorkspace(spaceId, this.toSpaceWorkspace(e.workspace))));
		disposables.add(window.onDidClose(() => this.onDidCloseWindow(window.id)));
	}

	/**
	 * A hidden Space whose main or auxiliary window gets focused or shown by any
	 * route becomes the active Space; attention requests mark it in the Spaces UI.
	 */
	private registerVisibilityListeners(window: IBaseWindow, spaceWindowId: number, disposables: DisposableStore): void {
		disposables.add(window.onWillFocus(() => this.onDidRevealWindow(spaceWindowId, window))); // programmatic focus of a hidden window emits no Electron events on macOS
		disposables.add(window.onDidRequestAttention(() => this.onDidRequestAttention(spaceWindowId)));
		disposables.add(window.onDidLeaveFullScreen(() => this.onDidLeaveFullScreen()));

		const win = window.win;
		if (win) {
			disposables.add(Event.fromNodeEventEmitter(win, 'focus')(() => {
				if (!win.isDestroyed() && win.isVisible()) {
					this.onDidRevealWindow(spaceWindowId, window); // ignore a late event of a window that was hidden again
				}
			}));
			disposables.add(Event.fromNodeEventEmitter(win, 'show')(() => {
				if (!win.isDestroyed() && win.isVisible() && this.windowsHiddenBySpaces.delete(win)) {
					this.onDidShowHiddenWindow(spaceWindowId, window); // shown by code other than Spaces
				}
			}));
		}
	}

	/**
	 * Shows the Space in the shared frame and hides the previously active Space.
	 * @param options.keepTargetFrame the target keeps its own bounds, e.g. a window that joins
	 * @param options.takeFrame the target takes the shared frame although it is visible, e.g. a window that just opened
	 * @param options.reveal the Space has to be seen, e.g. it was focused or shows a prompt;
	 * unlike a Spaces command, this is not refused when the previous Space is in full screen
	 * @param options.focusWindow the window to focus instead of the target's main window, e.g. the auxiliary window that revealed it
	 * @param options.focus `false` when the window that revealed the Space was shown without focus
	 */
	private activate(spaceId: string, options?: { keepTargetFrame?: boolean; takeFrame?: boolean; reveal?: boolean; focusWindow?: IBaseWindow; focus?: boolean }): ISpaceOperationResult {
		const target = this.model.getSpace(spaceId);
		const targetWindow = target ? this.windowsMainService.getWindowById(target.windowId) : undefined;
		const targetWin = targetWindow?.win;
		if (!target || !targetWindow || !targetWin || targetWin.isDestroyed()) {
			return { result: SpaceOperationResult.UnknownSpace };
		}

		const previousWindow = this.getActiveSpaceWindow();
		if (previousWindow === targetWindow) {
			if (!targetWin.isVisible()) {
				showWindow(targetWin);
				this.showAuxiliaryWindows(targetWindow.id);
			}
			targetWindow.focus();

			return { result: SpaceOperationResult.Ok, space: target };
		}

		if (previousWindow && !options?.reveal && this.isInFullScreen(previousWindow)) {
			return { result: SpaceOperationResult.FullScreen };
		}

		const previousWin = previousWindow?.win && !previousWindow.win.isDestroyed() ? previousWindow.win : undefined;

		// Update the model first: the events fired below re-enter `onDidRevealWindow`
		const activation = this.model.activate(target.id);
		this.spacesWithDialog.delete(target.id);
		this.logService.trace(`[spaces] switching from '${activation?.previous?.name}' to '${target.name}'`);

		// A target left visible next to a Space in full screen keeps its frame; one kept visible for a dialog does not
		const wasHidden = !targetWin.isVisible() || targetWin.isMinimized();
		const takeFrame = wasHidden || options?.takeFrame || this.inactiveSpacesHidden;
		this.windowsHiddenBySpaces.delete(targetWin);
		if (targetWin.isMinimized()) {
			targetWin.restore(); // before applying the frame: Windows reports a minimized window as not maximized
		}

		if (takeFrame && !options?.keepTargetFrame && !targetWindow.isFullScreen) {
			const frame = previousWindow && previousWin ? captureFrame(previousWindow, previousWin) : this.lastFrame;
			if (frame) {
				applyFrame(targetWin, frame); // `maximize()` shows the window
			}
		}

		// Before hiding other Spaces, so that no other window takes the focus; `show()` also updates `lastFocusTime`
		const focusWindow = options?.focusWindow ?? targetWindow;
		if (wasHidden) {
			if (options?.focus === false || (focusWindow !== targetWindow && focusWindow.isFullScreen)) {
				targetWin.showInactive(); // do not take the focus, or switch to the desktop of the main window and back
			} else {
				targetWin.show();
			}
		}
		this.showAuxiliaryWindows(targetWindow.id);
		if (options?.focus !== false) {
			focusWindow.focus();
		}

		if (previousWindow) {
			if (previousWin && !targetWindow.isFullScreen && !previousWindow.isFullScreen && !previousWin.isMinimized()) {
				this.lastFrame = captureFrame(previousWindow, previousWin);
			}
			this.deactivateAuxiliaryWindows(previousWindow.id, false);
		}
		if (targetWindow.isFullScreen) {
			this.inactiveSpacesHidden = false;
		} else {
			this.hideInactiveSpaces();
		}

		return { result: SpaceOperationResult.Ok, space: this.model.getSpace(target.id) };
	}

	/** Hides the windows of inactive Spaces that share the frame, which excludes minimized windows and windows in full screen. */
	private hideInactiveSpaces(): void {
		this.inactiveSpacesHidden = true;
		for (const { id } of this.model.snapshot().spaces) {
			const space = this.model.getSpace(id);
			const window = space?.state === 'inactive' ? this.windowsMainService.getWindowById(space.windowId) : undefined;
			const win = window?.win;
			if (!window || !win || win.isDestroyed()) {
				continue;
			}

			this.deactivateAuxiliaryWindows(window.id, true);
			if (!window.isFullScreen && !win.isMinimized() && !this.keepsDialogVisible(window.id, win)) {
				this.hideWindow(win); // also when not reported as visible, e.g. while the application is hidden on macOS
			}
		}
	}

	private hideWindow(win: electron.BrowserWindow): void {
		win.hide();
		this.windowsHiddenBySpaces.add(win);
	}

	/**
	 * Hiding a window ends its macOS sheet as if cancelled and elsewhere leaves its dialog without the window,
	 * so a window with a dialog stays visible and its Space is marked; answering the dialog focuses the window.
	 */
	private keepsDialogVisible(spaceWindowId: number, win: electron.BrowserWindow): boolean {
		const space = this.model.getSpaceByWindowId(spaceWindowId);
		if (!space || !this.dialogMainService.hasOpenDialogs(win)) {
			return false;
		}

		this.spacesWithDialog.add(space.id);
		this.markNeedsAttention(space.id);

		return true;
	}

	/** A window that leaves full screen shares the frame again, unless the active Space is still in full screen. */
	private onDidLeaveFullScreen(): void {
		const activeWindow = this.getActiveSpaceWindow();
		if (activeWindow && !activeWindow.isFullScreen) {
			this.hideInactiveSpaces();
		}
	}

	/**
	 * Turns every Space back into a regular, visible window, e.g. when the
	 * setting is turned off.
	 */
	private dissolve(): void {
		const spaces = this.model.snapshot().spaces;
		if (spaces.length === 0) {
			return;
		}

		for (const space of spaces) {
			this.windowListeners.deleteAndDispose(space.windowId);
			this.showAuxiliaryWindows(space.windowId);

			const win = this.windowsMainService.getWindowById(space.windowId)?.win;
			if (win && !win.isDestroyed() && !win.isVisible() && !win.isMinimized()) {
				this.windowsHiddenBySpaces.delete(win);
				win.showInactive();
			}

			this.model.remove(space.id);
		}

		this.lastFrame = undefined;
		this.inactiveSpacesHidden = true;
		this.spacesWithDialog.clear();
		this.destroyedSpaces.clear();
		this.replacementCandidates.clear();
		this.revealedDuringQuit = false;
		this.logService.info(`[spaces] Spaces turned off, ${spaces.length} window(s) shown again`);
	}

	/**
	 * Auxiliary windows are independent Electron windows (not child windows),
	 * so they have to follow the visibility of their Space explicitly.
	 */
	private deactivateAuxiliaryWindows(spaceWindowId: number, hide: boolean): void {
		for (const auxiliaryWindow of this.getAuxiliaryWindows(spaceWindowId)) {
			this.deactivateAuxiliaryWindow(auxiliaryWindow, spaceWindowId, hide);
		}
	}

	/**
	 * Routes focus and attention requests of an auxiliary window of an inactive Space through the Space,
	 * and hides the window if asked to, unless it is minimized or in full screen.
	 */
	private deactivateAuxiliaryWindow(auxiliaryWindow: IAuxiliaryWindow, spaceWindowId: number, hide: boolean): void {
		let listeners = this.auxiliaryWindowListeners.get(spaceWindowId);
		if (!listeners) {
			listeners = new DisposableMap<number, DisposableStore>();
			this.auxiliaryWindowListeners.set(spaceWindowId, listeners);
		}

		if (!listeners.has(auxiliaryWindow.id)) {
			const disposables = new DisposableStore();
			listeners.set(auxiliaryWindow.id, disposables);
			this.registerVisibilityListeners(auxiliaryWindow, spaceWindowId, disposables);
			disposables.add(Event.once(auxiliaryWindow.onDidClose)(() => this.forgetAuxiliaryWindow(spaceWindowId, auxiliaryWindow.id)));
		}

		const win = auxiliaryWindow.win;
		const hidden = this.hiddenAuxiliaryWindows.get(spaceWindowId) ?? [];
		if (hide && win && !win.isDestroyed() && !win.isMinimized() && !auxiliaryWindow.isFullScreen && !hidden.includes(auxiliaryWindow.id) && !this.keepsDialogVisible(spaceWindowId, win)) {
			this.hideWindow(win);
			hidden.push(auxiliaryWindow.id);
			this.hiddenAuxiliaryWindows.set(spaceWindowId, hidden);
		}
	}

	private showAuxiliaryWindows(spaceWindowId: number): void {
		const hidden = this.forgetAuxiliaryWindows(spaceWindowId);
		if (!hidden?.length) {
			return;
		}

		for (const auxiliaryWindow of this.auxiliaryWindowsMainService.getWindows()) {
			const win = hidden.includes(auxiliaryWindow.id) ? auxiliaryWindow.win : null;
			if (win && !win.isDestroyed()) {
				this.windowsHiddenBySpaces.delete(win); // also when another route showed it already
				if (!win.isVisible()) {
					win.showInactive(); // keep focus on the Space's main window
				}
			}
		}
	}

	private forgetAuxiliaryWindow(spaceWindowId: number, auxiliaryWindowId: number): void {
		this.auxiliaryWindowListeners.get(spaceWindowId)?.deleteAndDispose(auxiliaryWindowId);

		const hidden = this.hiddenAuxiliaryWindows.get(spaceWindowId);
		const index = hidden?.indexOf(auxiliaryWindowId) ?? -1;
		if (hidden && index >= 0) {
			hidden.splice(index, 1);
		}
	}

	/** Stops tracking the auxiliary windows of a Space and returns the ids of those that were hidden. */
	private forgetAuxiliaryWindows(spaceWindowId: number): number[] | undefined {
		const hidden = this.hiddenAuxiliaryWindows.get(spaceWindowId);
		this.hiddenAuxiliaryWindows.delete(spaceWindowId);
		this.auxiliaryWindowListeners.deleteAndDispose(spaceWindowId);

		return hidden;
	}

	/** Hides an auxiliary window that an inactive Space opens, e.g. to restore editors that were in their own window. */
	private onDidAssignAuxiliaryWindowParent(auxiliaryWindow: IAuxiliaryWindow): void {
		const space = this.model.getSpaceByWindowId(auxiliaryWindow.parentId);
		if (space?.state === 'inactive') {
			const spaceWin = this.windowsMainService.getWindowById(space.windowId)?.win;
			this.deactivateAuxiliaryWindow(auxiliaryWindow, space.windowId, this.inactiveSpacesHidden || !spaceWin?.isVisible());
		}
	}

	/** The window that was focused or shown, the main window or an auxiliary window, gets the focus. */
	private onDidRevealWindow(spaceWindowId: number, window: IBaseWindow): void {
		const space = this.model.getSpaceByWindowId(spaceWindowId);
		if (space && space.state !== 'active') {
			this.activate(space.id, { reveal: true, focusWindow: window });
		}
	}

	/** A window that Spaces hid and other code showed, e.g. with `BrowserWindow.show()`, takes the shared frame; focus stays where it is. */
	private onDidShowHiddenWindow(spaceWindowId: number, window: IBaseWindow): void {
		const space = this.model.getSpaceByWindowId(spaceWindowId);
		if (space && space.state !== 'active') {
			this.activate(space.id, { reveal: true, takeFrame: true, focusWindow: window, focus: false });
		}
	}

	private onDidRequestAttention(spaceWindowId: number): void {
		const space = this.model.getSpaceByWindowId(spaceWindowId);
		if (space) {
			this.markNeedsAttention(space.id);
		}
	}

	/** Entering a workspace, e.g. with Add Folder to Workspace or Save Workspace As, does not load the window again. */
	private onDidSignalReadyWindow(window: ICodeWindow): void {
		const space = this.model.getSpaceByWindowId(window.id);
		if (space) {
			this.model.updateWorkspace(space.id, this.toSpaceWorkspace(window.openedWorkspace));
		}
	}

	/**
	 * "Reopen" after a renderer crash replaces the window (`CodeWindow.destroyWindow`). The
	 * replacement takes over the Space when it loads the crashed window's workspace and remote authority.
	 */
	private onDidOpenWindow(window: ICodeWindow): void {
		if (this.destroyedSpaces.size > 0) {
			this.replacementCandidates.add(Event.once(window.onWillLoad)(e => this.onDidLoadReplacementCandidate(window, e.workspace)));
		}
	}

	private onDidLoadReplacementCandidate(window: ICodeWindow, workspace: IWorkspaceIdentifier | ISingleFolderWorkspaceIdentifier | undefined): void {
		if (!this.isSupportedWindow(window)) {
			return;
		}

		const [crashedWindowId, destroyed] = [...this.destroyedSpaces].find(([, candidate]) => workspace?.id === candidate.workspaceId && window.remoteAuthority === candidate.remoteAuthority) ?? [];
		if (crashedWindowId === undefined || !destroyed) {
			return;
		}

		this.deleteDestroyedSpace(crashedWindowId);

		const space = this.model.getSpace(destroyed.spaceId);
		if (!space || space.windowId !== crashedWindowId || !this.model.rebindWindow(space.id, window.id)) {
			return;
		}

		this.windowListeners.deleteAndDispose(crashedWindowId);
		this.forgetAuxiliaryWindows(crashedWindowId);
		this.registerWindowListeners(window, space.id);
		this.logService.info(`[spaces] Space '${space.name}' (${space.id}) moved from crashed window ${crashedWindowId} to window ${window.id}`);

		if (space.state === 'active') {
			if (destroyed.frame && window.win && !window.isFullScreen) {
				applyFrame(window.win, destroyed.frame);
			}
			if (!window.isFullScreen) {
				this.hideInactiveSpaces(); // e.g. Spaces that were visible next to the crashed window in full screen
			}
		} else {
			this.activate(space.id, { reveal: true, takeFrame: true }); // the replacement window opens visible
		}
	}

	private deleteDestroyedSpace(crashedWindowId: number): void {
		this.destroyedSpaces.delete(crashedWindowId);
		if (this.destroyedSpaces.size === 0) {
			this.replacementCandidates.clear();
		}
	}

	private onDidCloseWindow(windowId: number): void {
		this.windowListeners.deleteAndDispose(windowId);
		this.forgetAuxiliaryWindows(windowId);
		const destroyed = this.destroyedSpaces.get(windowId);
		if (destroyed) {
			if (destroyed.frame && this.model.getSpace(destroyed.spaceId)?.state === 'active') {
				this.lastFrame = destroyed.frame; // `destroy()` emits no `close` event, which captures the frame otherwise
			}
			this.deleteDestroyedSpace(windowId); // closed instead of reopened, or the replacement did not load
		}

		const space = this.model.getSpaceByWindowId(windowId);
		if (!space) {
			return;
		}

		const removal = this.model.remove(space.id);
		this.spacesWithDialog.delete(space.id);
		this.logService.trace(`[spaces] Space '${space.name}' (${space.id}) closed`);

		const quitting = this.lifecycleMainService.quitRequested;
		if (!quitting) {
			this.revealedDuringQuit = false;
		}

		// While quitting, show another Space only when hidden Spaces may wait with a prompt
		const next = !quitting || this.revealedDuringQuit ? removal?.nextActiveSpace : removal?.nextActiveSpace && this.model.snapshot().spaces.find(space => this.spacesWithDialog.has(space.id));
		if (next) {
			this.activate(next.id);
		}
	}

	private getAuxiliaryWindows(spaceWindowId: number): IAuxiliaryWindow[] {
		return this.auxiliaryWindowsMainService.getWindows().filter(auxiliaryWindow => auxiliaryWindow.parentId === spaceWindowId);
	}

	/**
	 * Whether the window or one of its auxiliary windows is in full screen. Such a window does
	 * not follow the shared frame, and hiding it on macOS leaves an empty desktop behind.
	 */
	private isInFullScreen(window: ICodeWindow): boolean {
		return window.isFullScreen || this.getAuxiliaryWindows(window.id).some(auxiliaryWindow => auxiliaryWindow.isFullScreen);
	}

	private getActiveSpaceWindow(): ICodeWindow | undefined {
		const active = this.model.getActiveSpace();

		return active ? this.windowsMainService.getWindowById(active.windowId) : undefined;
	}

	private getSupportedWindow(windowId: number | undefined): ICodeWindow | undefined {
		const window = typeof windowId === 'number' ? this.windowsMainService.getWindowById(windowId) : undefined;

		return window && this.isSupportedWindow(window) ? window : undefined;
	}

	private isSupportedWindow(window: ICodeWindow): boolean {
		return !!window.win
			&& !window.config?.isSessionsWindow
			&& !window.isExtensionDevelopmentHost
			&& !window.isExtensionTestHost;
	}

	private isNativeTabsEnabled(): boolean {
		return isMacintosh && this.getWindowSettings()?.nativeTabs === true;
	}

	private getWindowSettings(): IWindowSettings | undefined {
		return this.configurationService.getValue<IWindowSettings | undefined>('window');
	}

	private isEnabled(): boolean {
		return this.configurationService.getValue<boolean>(SPACES_ENABLED_SETTING) === true;
	}

	private toSpaceWorkspace(workspace: IWorkspaceIdentifier | ISingleFolderWorkspaceIdentifier | undefined): ISpaceWorkspace | undefined {
		if (isSingleFolderWorkspaceIdentifier(workspace)) {
			return { kind: 'folder', uri: workspace.uri };
		}

		if (isWorkspaceIdentifier(workspace)) {
			return { kind: isUntitledWorkspace(workspace.configPath, this.environmentMainService) ? 'untitledWorkspace' : 'workspace', uri: workspace.configPath };
		}

		return undefined;
	}
}


/** Electron reports a minimized window as not maximized; `IBaseWindow.isMaximized` keeps the state. */
function captureFrame(window: IBaseWindow, win: electron.BrowserWindow): ISpaceFrame {
	return { bounds: win.getNormalBounds(), maximized: win.isMinimized() ? window.isMaximized : win.isMaximized() };
}

/** Shows a window, restoring it if it is minimized. */
function showWindow(win: electron.BrowserWindow): void {
	if (win.isMinimized()) {
		win.restore();
	} else {
		win.show();
	}
}

/** Moves the window into the frame, setting the normal bounds before maximizing and after unmaximizing. */
function applyFrame(win: electron.BrowserWindow, frame: ISpaceFrame): void {
	if (frame.maximized) {
		win.setBounds(frame.bounds);
		if (!win.isMaximized()) {
			win.maximize();
		}
	} else {
		if (win.isMaximized()) {
			win.unmaximize();
		}
		win.setBounds(frame.bounds);
	}
}

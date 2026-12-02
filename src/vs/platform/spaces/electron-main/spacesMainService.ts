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

interface ISpaceFrame {
	readonly bounds: electron.Rectangle;
	readonly maximized: boolean;
}

/**
 * Hosts Spaces as regular code windows that share one on-screen frame: the active Space is
 * shown and the others are hidden with `BrowserWindow.hide()` (unless minimized or in full
 * screen), which runs none of the unload/load lifecycle, so their extension hosts, terminals
 * and workbench state stay alive. Turning `workbench.spaces.enabled` off shows them all again.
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

	/**
	 * Space whose window is being destroyed after its renderer crashed. When the
	 * user picks "Reopen", the replacement window opens before the crashed
	 * window closes and takes over the Space.
	 */
	private destroyedSpace: {
		readonly spaceId: string;
		readonly windowId: number;
		readonly workspaceId: string | undefined;
		readonly remoteAuthority: string | undefined;
		readonly frame: ISpaceFrame | undefined;
	} | undefined;

	/** Load listeners on windows opened while `destroyedSpace` waits for its replacement. */
	private readonly replacementCandidates = this._register(new DisposableStore());

	/** Inactive Spaces that showed a dialog, which quitting may wait for. */
	private readonly spacesWithDialog = new Set<string>();

	/** Set when a hidden Space was shown for a prompt while quitting, so that the next Space is shown when it closes. */
	private revealedDuringQuit = false;

	/** Windows created while native tabs were on can be tabbed until the next restart. */
	private readonly nativeTabsAtStartup: boolean;

	constructor(
		@IWindowsMainService private readonly windowsMainService: IWindowsMainService,
		@IAuxiliaryWindowsMainService private readonly auxiliaryWindowsMainService: IAuxiliaryWindowsMainService,
		@IEnvironmentMainService private readonly environmentMainService: IEnvironmentMainService,
		@ILifecycleMainService private readonly lifecycleMainService: ILifecycleMainService,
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
		if (!this.model.getSpaceByWindowId(window.id)) {
			const blockedAfterOpen = this.getBlockingResult([this.getActiveSpaceWindow(), window]);
			if (blockedAfterOpen) {
				return { result: blockedAfterOpen };
			}
		}

		const space = this.adopt(window);

		return this.activate(space.id);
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
					this.lastFrame = this.captureFrame(win);
				}
			}));
		}

		disposables.add(window.onDidDestroy(() => {
			this.replacementCandidates.clear();
			this.destroyedSpace = {
				spaceId,
				windowId: window.id,
				workspaceId: window.openedWorkspace?.id,
				remoteAuthority: window.remoteAuthority,
				frame: win && !win.isDestroyed() ? this.captureFrame(win) : undefined
			};
		}));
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

		const win = window.win;
		if (win) {
			disposables.add(Event.fromNodeEventEmitter(win, 'focus')(() => this.onDidRevealWindow(spaceWindowId, window)));
			disposables.add(Event.fromNodeEventEmitter(win, 'show')(() => {
				if (!win.isDestroyed() && win.isVisible()) {
					this.onDidRevealWindow(spaceWindowId, window); // ignore a late `show` of a window that was hidden again
				}
			}));
		}
	}

	/**
	 * Shows the Space in the shared frame and hides the previously active Space.
	 * @param options.keepTargetFrame the target keeps its own bounds, e.g. a window that joins
	 * @param options.reveal the Space has to be seen, e.g. it was focused or shows a prompt;
	 * unlike a Spaces command, this is not refused when the previous Space is in full screen
	 * @param options.focusWindow the window to focus instead of the target's main window, e.g. the auxiliary window that revealed it
	 */
	private activate(spaceId: string, options?: { keepTargetFrame?: boolean; reveal?: boolean; focusWindow?: IBaseWindow }): ISpaceOperationResult {
		const target = this.model.getSpace(spaceId);
		const targetWindow = target ? this.windowsMainService.getWindowById(target.windowId) : undefined;
		const targetWin = targetWindow?.win;
		if (!target || !targetWindow || !targetWin || targetWin.isDestroyed()) {
			return { result: SpaceOperationResult.UnknownSpace };
		}

		const previousWindow = this.getActiveSpaceWindow();
		if (previousWindow === targetWindow) {
			if (!targetWin.isVisible()) {
				targetWin.show();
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

		if (!options?.keepTargetFrame && !targetWindow.isFullScreen) {
			const frame = previousWin ? this.captureFrame(previousWin) : this.lastFrame;
			if (frame) {
				applyFrame(targetWin, frame);
			}
		}

		// Show and focus the target before hiding the previous Space, so that no other window takes the focus
		const focusWindow = options?.focusWindow ?? targetWindow;
		if (!targetWin.isVisible()) {
			if (focusWindow === targetWindow) {
				targetWin.show();
			} else {
				targetWin.showInactive();
			}
		}
		this.showAuxiliaryWindows(targetWindow.id);
		focusWindow.focus();

		if (previousWindow) {
			this.deactivateAuxiliaryWindows(previousWindow.id);
			if (previousWin && !previousWindow.isFullScreen && !previousWin.isMinimized()) {
				this.lastFrame = this.captureFrame(previousWin);
				previousWin.hide(); // also when not reported as visible, e.g. while the application is hidden on macOS
			}
		}

		return { result: SpaceOperationResult.Ok, space: this.model.getSpace(target.id) };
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
				win.showInactive();
			}

			this.model.remove(space.id);
		}

		this.lastFrame = undefined;
		this.spacesWithDialog.clear();
		this.clearDestroyedSpace();
		this.revealedDuringQuit = false;
		this.logService.info(`[spaces] Spaces turned off, ${spaces.length} window(s) shown again`);
	}

	/**
	 * Auxiliary windows are independent Electron windows (not child windows),
	 * so they have to follow the visibility of their Space explicitly.
	 */
	private deactivateAuxiliaryWindows(spaceWindowId: number): void {
		for (const auxiliaryWindow of this.getAuxiliaryWindows(spaceWindowId)) {
			this.deactivateAuxiliaryWindow(auxiliaryWindow, spaceWindowId);
		}
	}

	/**
	 * Hides an auxiliary window of an inactive Space, unless it is minimized or
	 * in full screen. Focus and attention requests can target the window
	 * directly, so those are routed through its Space.
	 */
	private deactivateAuxiliaryWindow(auxiliaryWindow: IAuxiliaryWindow, spaceWindowId: number): void {
		let listeners = this.auxiliaryWindowListeners.get(spaceWindowId);
		if (!listeners) {
			listeners = new DisposableMap<number, DisposableStore>();
			this.auxiliaryWindowListeners.set(spaceWindowId, listeners);
		}

		if (listeners.has(auxiliaryWindow.id)) {
			return; // already deactivated
		}

		const disposables = new DisposableStore();
		listeners.set(auxiliaryWindow.id, disposables);
		this.registerVisibilityListeners(auxiliaryWindow, spaceWindowId, disposables);

		const win = auxiliaryWindow.win;
		if (win && !win.isDestroyed() && !win.isMinimized() && !auxiliaryWindow.isFullScreen) {
			win.hide();

			const hidden = this.hiddenAuxiliaryWindows.get(spaceWindowId) ?? [];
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
			if (win && !win.isDestroyed() && !win.isVisible()) {
				win.showInactive(); // keep focus on the Space's main window
			}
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
			this.deactivateAuxiliaryWindow(auxiliaryWindow, space.windowId);
		}
	}

	/** The window that was focused or shown, the main window or an auxiliary window, gets the focus. */
	private onDidRevealWindow(spaceWindowId: number, window: IBaseWindow): void {
		const space = this.model.getSpaceByWindowId(spaceWindowId);
		if (space && space.state !== 'active') {
			this.activate(space.id, { reveal: true, focusWindow: window });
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
		if (this.destroyedSpace) {
			this.replacementCandidates.add(Event.once(window.onWillLoad)(e => this.onDidLoadReplacementCandidate(window, e.workspace)));
		}
	}

	private onDidLoadReplacementCandidate(window: ICodeWindow, workspace: IWorkspaceIdentifier | ISingleFolderWorkspaceIdentifier | undefined): void {
		const destroyed = this.destroyedSpace;
		if (!destroyed || workspace?.id !== destroyed.workspaceId || window.remoteAuthority !== destroyed.remoteAuthority || !this.isSupportedWindow(window)) {
			return;
		}

		this.clearDestroyedSpace();

		const space = this.model.getSpace(destroyed.spaceId);
		if (!space || space.windowId !== destroyed.windowId) {
			return;
		}

		this.windowListeners.deleteAndDispose(destroyed.windowId);
		this.forgetAuxiliaryWindows(destroyed.windowId);
		this.model.rebindWindow(space.id, window.id);
		this.registerWindowListeners(window, space.id);
		this.logService.info(`[spaces] Space '${space.name}' (${space.id}) moved from crashed window ${destroyed.windowId} to window ${window.id}`);

		if (space.state === 'active') {
			if (destroyed.frame && window.win && !window.isFullScreen) {
				applyFrame(window.win, destroyed.frame);
			}
		} else {
			this.activate(space.id, { reveal: true }); // the replacement window opens visible
		}
	}

	private clearDestroyedSpace(): void {
		this.destroyedSpace = undefined;
		this.replacementCandidates.clear();
	}

	private onDidCloseWindow(windowId: number): void {
		this.windowListeners.deleteAndDispose(windowId);
		this.forgetAuxiliaryWindows(windowId);
		const destroyed = this.destroyedSpace?.windowId === windowId ? this.destroyedSpace : undefined;
		if (destroyed) {
			if (destroyed.frame && this.model.getSpace(destroyed.spaceId)?.state === 'active') {
				this.lastFrame = destroyed.frame; // `destroy()` emits no `close` event, which captures the frame otherwise
			}
			this.clearDestroyedSpace(); // closed instead of reopened, or the replacement did not load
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

	/** A minimized window keeps its normal bounds but is not reported as maximized. */
	private captureFrame(win: electron.BrowserWindow): ISpaceFrame {
		return { bounds: win.getNormalBounds(), maximized: win.isMinimized() ? !!this.lastFrame?.maximized : win.isMaximized() };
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

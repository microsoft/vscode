/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IAuxiliaryWindowsMainService } from '../../../auxiliaryWindow/electron-main/auxiliaryWindows.js';
import { IDialogMainService } from '../../../dialogs/electron-main/dialogMainService.js';
import { ConfigurationTarget, IConfigurationChangeEvent } from '../../../configuration/common/configuration.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { IEnvironmentMainService } from '../../../environment/electron-main/environmentMainService.js';
import { ILifecycleMainService } from '../../../lifecycle/electron-main/lifecycleMainService.js';
import { NullLogService } from '../../../log/common/log.js';
import { FocusMode } from '../../../native/common/native.js';
import { ILoadEvent, LoadReason } from '../../../window/electron-main/window.js';
import { IOpenConfiguration, IWindowsMainService } from '../../../windows/electron-main/windows.js';
import { ISingleFolderWorkspaceIdentifier, IWorkspaceIdentifier } from '../../../workspace/common/workspace.js';
import { ISpace, ISpacesSnapshot, SPACES_ENABLED_SETTING, SpaceOperationResult } from '../../common/spaces.js';
import { SpacesMainService } from '../../electron-main/spacesMainService.js';

interface IBounds { x: number; y: number; width: number; height: number }

/** Minimal Node event emitter, as used by `Event.fromNodeEventEmitter`. */
class FakeEventEmitter {
	private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();

	on(event: string, listener: (...args: unknown[]) => void): this {
		let set = this.listeners.get(event);
		if (!set) {
			set = new Set();
			this.listeners.set(event, set);
		}
		set.add(listener);
		return this;
	}

	removeListener(event: string, listener: (...args: unknown[]) => void): this {
		this.listeners.get(event)?.delete(listener);
		return this;
	}

	emit(event: string): void {
		for (const listener of [...this.listeners.get(event) ?? []]) {
			listener();
		}
	}

	listenerCount(event: string): number {
		return this.listeners.get(event)?.size ?? 0;
	}
}

class FakeWebContents extends FakeEventEmitter {
	isDevToolsOpened(): boolean { return false; }
}

/**
 * Minimal `BrowserWindow` stand-in. Like Electron on macOS, programmatic
 * `show()`, `hide()` and `focus()` emit no events and `focus()` does not show
 * a hidden window.
 */
class FakeBrowserWindow extends FakeEventEmitter {
	visible = true;
	minimized = false;
	maximized = false;
	destroyed = false;
	focused = false;
	bounds: IBounds;
	readonly webContents = new FakeWebContents();

	constructor(bounds: IBounds) {
		super();
		this.bounds = { ...bounds };
	}

	shownWith: 'show' | 'showInactive' | 'restore' | undefined;

	isVisible(): boolean { return this.visible && !this.minimized; } // like Electron on macOS and Windows
	isMinimized(): boolean { return this.minimized; }
	isMaximized(): boolean { return this.maximized && !this.minimized; } // like Electron
	isDestroyed(): boolean { return this.destroyed; }
	show(): void { this.visible = true; this.shownWith = 'show'; }
	showInactive(): void { this.visible = true; this.shownWith = 'showInactive'; }
	restore(): void { this.minimized = false; this.visible = true; this.shownWith = 'restore'; }
	hide(): void { this.visible = false; }
	focus(): void { this.focused = true; }
	maximize(): void { this.maximized = true; this.visible = true; this.emit('maximize'); } // like Electron, also shows the window
	unmaximize(): void { this.maximized = false; this.emit('unmaximize'); }
	getNormalBounds(): IBounds { return { ...this.bounds }; }
	setBounds(bounds: IBounds): void { this.bounds = { ...bounds }; }
}

class FakeCodeWindow {
	readonly win: FakeBrowserWindow;
	readonly isExtensionDevelopmentHost: boolean;
	readonly isExtensionTestHost = false;
	readonly config = { isSessionsWindow: false };
	remoteAuthority: string | undefined = undefined;
	isFullScreen = false;
	openedWorkspace: IWorkspaceIdentifier | ISingleFolderWorkspaceIdentifier | undefined;
	focusCalls = 0;
	closeCalls = 0;

	private readonly _onWillFocus: Emitter<void>;
	readonly onWillFocus;
	private readonly _onDidRequestAttention: Emitter<void>;
	readonly onDidRequestAttention;
	private readonly _onDidClose: Emitter<void>;
	readonly onDidClose;
	private readonly _onDidDestroy: Emitter<void>;
	readonly onDidDestroy;
	private readonly _onWillLoad: Emitter<ILoadEvent>;
	readonly onWillLoad;
	private readonly _onDidLeaveFullScreen: Emitter<void>;
	readonly onDidLeaveFullScreen;

	/** Like `BaseWindow.isMaximized`: follows the maximize events, so it stays set while minimized. */
	isMaximized = false;

	constructor(readonly id: number, folder: string | undefined, bounds: IBounds, store: Pick<DisposableStore, 'add'>, options?: { extensionDevelopmentHost?: boolean }) {
		this.win = new FakeBrowserWindow(bounds);
		this.openedWorkspace = folder ? { id: folder, uri: URI.file(folder) } : undefined;
		this.isExtensionDevelopmentHost = !!options?.extensionDevelopmentHost;
		this._onWillFocus = store.add(new Emitter<void>());
		this.onWillFocus = this._onWillFocus.event;
		this._onDidRequestAttention = store.add(new Emitter<void>());
		this.onDidRequestAttention = this._onDidRequestAttention.event;
		this._onDidClose = store.add(new Emitter<void>());
		this.onDidClose = this._onDidClose.event;
		this._onDidDestroy = store.add(new Emitter<void>());
		this.onDidDestroy = this._onDidDestroy.event;
		this._onWillLoad = store.add(new Emitter<ILoadEvent>());
		this.onWillLoad = this._onWillLoad.event;

		this._onDidLeaveFullScreen = store.add(new Emitter<void>());
		this.onDidLeaveFullScreen = this._onDidLeaveFullScreen.event;

		// Like `BaseWindow`, forward the native events
		this.win.on('maximize', () => this.isMaximized = true);
		this.win.on('unmaximize', () => this.isMaximized = false);
	}

	leaveFullScreen(): void {
		this.isFullScreen = false;
		this._onDidLeaveFullScreen.fire();
	}

	/** Mirrors `BaseWindow.focus`. */
	focus(options?: { mode: FocusMode }): void {
		if (options?.mode === FocusMode.Notify) {
			this._onDidRequestAttention.fire();
			return;
		}

		this._onWillFocus.fire();
		this.focusCalls++;
		this.win.focus();
	}

	/** Records the request; the test decides whether the window really closes. */
	close(): void {
		this.closeCalls++;
	}

	fireDidClose(): void {
		this.win.emit('close');
		this.win.destroyed = true;
		this._onDidClose.fire();
	}

	fireDidDestroy(): void {
		this._onDidDestroy.fire();
	}

	fireWillLoad(folder: string | undefined): void {
		this.openedWorkspace = folder ? { id: folder, uri: URI.file(folder) } : undefined;
		this._onWillLoad.fire({ workspace: this.openedWorkspace, reason: LoadReason.LOAD });
	}
}

class FakeWindowsMainService {
	private readonly _onDidOpenWindow: Emitter<FakeCodeWindow>;
	readonly onDidOpenWindow;
	readonly onDidSignalReadyWindowEmitter: Emitter<FakeCodeWindow>;
	readonly onDidSignalReadyWindow;

	readonly windows = new Map<number, FakeCodeWindow>();
	readonly openCalls: IOpenConfiguration[] = [];

	/** Invoked by `open`/`openEmptyWindow`; returns the windows the real service would use. */
	onOpen: (config: IOpenConfiguration) => FakeCodeWindow[] = () => [];

	constructor(private readonly store: Pick<DisposableStore, 'add'>) {
		this._onDidOpenWindow = store.add(new Emitter<FakeCodeWindow>());
		this.onDidOpenWindow = this._onDidOpenWindow.event;
		this.onDidSignalReadyWindowEmitter = store.add(new Emitter<FakeCodeWindow>());
		this.onDidSignalReadyWindow = this.onDidSignalReadyWindowEmitter.event;
	}

	createWindow(id: number, folder: string | undefined, bounds: IBounds = { x: 10 * id, y: 10 * id, width: 1000, height: 700 }, options?: { extensionDevelopmentHost?: boolean }): FakeCodeWindow {
		const window = new FakeCodeWindow(id, folder, bounds, this.store, options);
		this.windows.set(id, window);
		this._onDidOpenWindow.fire(window);
		return window;
	}

	/** Mirrors `WindowsMainService.onWindowDestroyed`: removed from the service, then `onDidDestroy`. */
	destroyWindow(window: FakeCodeWindow): void {
		this.windows.delete(window.id);
		window.fireDidDestroy();
	}

	/** Mirrors window close: removed from the service, then `onDidClose`. */
	closeWindow(window: FakeCodeWindow): void {
		this.windows.delete(window.id);
		window.fireDidClose();
	}

	async open(config: IOpenConfiguration): Promise<FakeCodeWindow[]> {
		this.openCalls.push(config);
		return this.onOpen(config);
	}

	async openEmptyWindow(config: IOpenConfiguration): Promise<FakeCodeWindow[]> {
		return this.open(config);
	}

	getWindowById(id: number): FakeCodeWindow | undefined {
		return this.windows.get(id);
	}
}

class FakeAuxiliaryWindow {
	readonly win: FakeBrowserWindow;
	isFullScreen = false;

	private readonly _onWillFocus: Emitter<void>;
	readonly onWillFocus;
	private readonly _onDidRequestAttention: Emitter<void>;
	readonly onDidRequestAttention;
	private readonly _onDidClose: Emitter<void>;
	readonly onDidClose;
	private readonly _onDidLeaveFullScreen: Emitter<void>;
	readonly onDidLeaveFullScreen;

	/** `parentId` is -1 until the window registered with its main window. */
	constructor(readonly id: number, public parentId: number, store: Pick<DisposableStore, 'add'>) {
		this.win = new FakeBrowserWindow({ x: 0, y: 0, width: 400, height: 300 });
		this._onWillFocus = store.add(new Emitter<void>());
		this.onWillFocus = this._onWillFocus.event;
		this._onDidRequestAttention = store.add(new Emitter<void>());
		this.onDidRequestAttention = this._onDidRequestAttention.event;
		this._onDidClose = store.add(new Emitter<void>());
		this.onDidClose = this._onDidClose.event;
		this._onDidLeaveFullScreen = store.add(new Emitter<void>());
		this.onDidLeaveFullScreen = this._onDidLeaveFullScreen.event;
	}

	fireDidClose(): void {
		this.win.destroyed = true;
		this._onDidClose.fire();
	}

	leaveFullScreen(): void {
		this.isFullScreen = false;
		this._onDidLeaveFullScreen.fire();
	}

	/** Mirrors `BaseWindow.focus`. */
	focus(options?: { mode: FocusMode }): void {
		if (options?.mode === FocusMode.Notify) {
			this._onDidRequestAttention.fire();
			return;
		}

		this._onWillFocus.fire();
		this.win.focus();
	}
}

suite('SpacesMainService', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let windowsMainService: FakeWindowsMainService;
	let auxiliaryWindows: FakeAuxiliaryWindow[];
	let auxiliaryWindowParentAssigned: Emitter<FakeAuxiliaryWindow>;
	let windowsWithDialog: Set<FakeBrowserWindow>;
	let beforeShutdown: Emitter<void>;
	let lifecycleMainService: { quitRequested: boolean; readonly onBeforeShutdown: Event<void> };
	let configurationService: TestConfigurationService;
	let service: SpacesMainService;
	let changes: ISpacesSnapshot[];

	setup(() => {
		windowsMainService = new FakeWindowsMainService(store);
		auxiliaryWindows = [];
		auxiliaryWindowParentAssigned = store.add(new Emitter<FakeAuxiliaryWindow>());
		windowsWithDialog = new Set();
		beforeShutdown = store.add(new Emitter<void>());
		lifecycleMainService = { quitRequested: false, onBeforeShutdown: beforeShutdown.event };
		configurationService = new TestConfigurationService({ [SPACES_ENABLED_SETTING]: true });
		changes = [];

		service = store.add(new SpacesMainService(
			windowsMainService as unknown as IWindowsMainService,
			{ getWindows: () => auxiliaryWindows, onDidAssignParent: auxiliaryWindowParentAssigned.event } as unknown as IAuxiliaryWindowsMainService,
			upcastPartial<IEnvironmentMainService>({ args: { _: [] }, untitledWorkspacesHome: URI.file('/user-data/Workspaces') }),
			upcastPartial<ILifecycleMainService>(lifecycleMainService),
			{ hasOpenDialogs: (window?: FakeBrowserWindow) => !!window && windowsWithDialog.has(window) } as unknown as IDialogMainService,
			configurationService,
			new NullLogService()
		));
		store.add(service.onDidChangeSpaces(snapshot => changes.push(snapshot)));
	});

	async function spaceOf(window: FakeCodeWindow): Promise<ISpace> {
		const space = (await service.getSpaces(undefined)).spaces.find(space => space.windowId === window.id);
		assert.ok(space, `window ${window.id} is not a space`);
		return space;
	}

	async function activeWindowId(): Promise<number | undefined> {
		const snapshot = await service.getSpaces(undefined);
		return snapshot.spaces.find(space => space.id === snapshot.activeSpaceId)?.windowId;
	}

	/** Window 1 (caller, project-a) and window 2 (project-b, active). */
	async function createTwoSpaces(): Promise<{ a: FakeCodeWindow; b: FakeCodeWindow }> {
		const a = windowsMainService.createWindow(1, '/work/project-a', { x: 100, y: 100, width: 1200, height: 800 });
		let b: FakeCodeWindow | undefined;
		windowsMainService.onOpen = () => [b = windowsMainService.createWindow(2, '/work/project-b')];

		const result = await service.openFolderAsSpace(a.id, URI.file('/work/project-b'));
		assert.strictEqual(result.result, SpaceOperationResult.Ok);
		assert.ok(b);

		return { a, b };
	}

	test('adopts the calling window as the active space', async () => {
		const a = windowsMainService.createWindow(1, '/work/project-a');

		const result = await service.addCurrentWindowAsSpace(a.id);

		const snapshot = await service.getSpaces(a.id);
		assert.deepStrictEqual(
			{ result: result.result, spaces: snapshot.spaces.map(space => [space.windowId, space.name, space.state]), visible: a.win.visible, lastChangeActiveSpaceId: changes.at(-1)?.activeSpaceId },
			{ result: SpaceOperationResult.Ok, spaces: [[1, 'project-a', 'active']], visible: true, lastChangeActiveSpaceId: snapshot.spaces[0].id }
		);
	});

	test('does not adopt extension development host windows', async () => {
		const host = windowsMainService.createWindow(1, '/work/extension', undefined, { extensionDevelopmentHost: true });

		assert.deepStrictEqual(
			{ result: (await service.addCurrentWindowAsSpace(host.id)).result, spaces: (await service.getSpaces(host.id)).spaces.length },
			{ result: SpaceOperationResult.UnsupportedWindow, spaces: 0 }
		);
	});

	test('opening a folder as space opens a new window in the same frame and hides the caller', async () => {
		const { a, b } = await createTwoSpaces();

		assert.deepStrictEqual(
			{
				openCalls: windowsMainService.openCalls.map(config => ({ forceNewWindow: config.forceNewWindow, urisToOpen: config.urisToOpen?.length })),
				spaces: (await service.getSpaces(a.id)).spaces.map(space => space.name),
				active: await activeWindowId(),
				visible: [a.win.visible, b.win.visible],
				focused: b.focusCalls > 0,
				bounds: b.win.bounds
			},
			{ openCalls: [{ forceNewWindow: true, urisToOpen: 1 }], spaces: ['project-a', 'project-b'], active: b.id, visible: [false, true], focused: true, bounds: a.win.bounds }
		);
	});

	test('switching hides the previous space and shows and focuses the target', async () => {
		const { a, b } = await createTwoSpaces();
		const focusCallsBefore = a.focusCalls;

		const result = await service.switchToSpace(b.id, (await spaceOf(a)).id);

		assert.deepStrictEqual(
			{ result: result.result, active: await activeWindowId(), visible: [a.win.visible, b.win.visible], focused: a.focusCalls > focusCallsBefore, states: [(await spaceOf(a)).state, (await spaceOf(b)).state] },
			{ result: SpaceOperationResult.Ok, active: a.id, visible: [true, false], focused: true, states: ['active', 'inactive'] }
		);
	});

	test('closing the active space reveals the most recently active space in the same frame', async () => {
		const { a, b } = await createTwoSpaces();
		b.win.setBounds({ x: 5, y: 6, width: 900, height: 600 });

		windowsMainService.closeWindow(b);

		assert.deepStrictEqual(
			{ spaces: (await service.getSpaces(a.id)).spaces.map(space => space.windowId), active: await activeWindowId(), visible: a.win.visible, bounds: a.win.bounds },
			{ spaces: [a.id], active: a.id, visible: true, bounds: { x: 5, y: 6, width: 900, height: 600 } }
		);
	});

	test('closing an inactive space does not affect the active space', async () => {
		const { a, b } = await createTwoSpaces();
		const focusCallsBefore = b.focusCalls;

		windowsMainService.closeWindow(a);

		assert.deepStrictEqual(
			{ spaces: (await service.getSpaces(b.id)).spaces.map(space => space.windowId), active: await activeWindowId(), visible: b.win.visible, focusCalls: b.focusCalls },
			{ spaces: [b.id], active: b.id, visible: true, focusCalls: focusCallsBefore }
		);
	});

	test('programmatic focus of a hidden space activates and reveals it', async () => {
		const { a, b } = await createTwoSpaces();

		a.focus(); // e.g. Switch Window, `code <folder>`, opening a file into that window

		assert.deepStrictEqual({ active: await activeWindowId(), visible: [a.win.visible, b.win.visible] }, { active: a.id, visible: [true, false] });
	});

	test('native focus of a hidden space that the system showed activates it, a late focus of a hidden window does not', async () => {
		const { a, b } = await createTwoSpaces();

		a.win.emit('focus'); // late event: the window is hidden
		const afterLateFocus = await activeWindowId();
		a.win.visible = true; // e.g. picked in the window switcher
		a.win.emit('focus');

		assert.deepStrictEqual(
			{ afterLateFocus, active: await activeWindowId(), visible: [a.win.visible, b.win.visible] },
			{ afterLateFocus: b.id, active: a.id, visible: [true, false] }
		);
	});

	test('opening a folder that already belongs to a hidden space switches to it instead of duplicating', async () => {
		const { a, b } = await createTwoSpaces();

		// The windows service finds the existing window and focuses it
		windowsMainService.onOpen = () => {
			a.focus();
			return [a];
		};
		const result = await service.openFolderAsSpace(b.id, URI.file('/work/project-a'));

		assert.deepStrictEqual(
			{ result: result.result, spaces: (await service.getSpaces(b.id)).spaces.length, active: await activeWindowId(), visible: [a.win.visible, b.win.visible] },
			{ result: SpaceOperationResult.Ok, spaces: 2, active: a.id, visible: [true, false] }
		);
	});

	test('auxiliary windows are hidden and restored with their space', async () => {
		const { a, b } = await createTwoSpaces();
		const auxiliary = new FakeAuxiliaryWindow(100, b.id, store);
		const minimizedAuxiliary = new FakeAuxiliaryWindow(101, b.id, store);
		minimizedAuxiliary.win.minimized = true;
		const otherAuxiliary = new FakeAuxiliaryWindow(102, 99, store);
		auxiliaryWindows.push(auxiliary, minimizedAuxiliary, otherAuxiliary);

		await service.switchToSpace(b.id, (await spaceOf(a)).id);
		const afterHide = [auxiliary.win.visible, minimizedAuxiliary.win.visible, otherAuxiliary.win.visible]; // minimized auxiliary windows are left alone

		await service.switchToSpace(a.id, (await spaceOf(b)).id);

		assert.deepStrictEqual(
			{ afterHide, afterRestore: { visible: auxiliary.win.visible, focused: auxiliary.win.focused } },
			{ afterHide: [false, true, true], afterRestore: { visible: true, focused: false } }
		);
	});

	test('does not reveal another space while the application quits', async () => {
		const { a, b } = await createTwoSpaces();
		lifecycleMainService.quitRequested = true;

		windowsMainService.closeWindow(b);

		assert.deepStrictEqual({ visible: a.win.visible, active: await activeWindowId() }, { visible: false, active: undefined });
	});

	test('revealCurrentSpace shows a hidden space, e.g. for a save prompt during shutdown', async () => {
		const { a, b } = await createTwoSpaces();

		await service.revealCurrentSpace(a.id);

		assert.deepStrictEqual({ active: await activeWindowId(), visible: [a.win.visible, b.win.visible] }, { active: a.id, visible: [true, false] });
	});

	test('a space revealed for a prompt while quitting hands over to the next space when it closes', async () => {
		const { a, b } = await createTwoSpaces();
		lifecycleMainService.quitRequested = true;

		await service.revealCurrentSpace(a.id);
		windowsMainService.closeWindow(a);

		assert.deepStrictEqual({ active: await activeWindowId(), visible: b.win.visible }, { active: b.id, visible: true });
	});

	test('when the active space closes while quitting, a hidden space that showed a dialog is shown', async () => {
		const { a, b } = await createTwoSpaces();
		const c = windowsMainService.createWindow(3, '/work/project-c');
		await service.addCurrentWindowAsSpace(c.id);
		a.focus({ mode: FocusMode.Notify }); // needs attention without a dialog, e.g. chat waiting for input
		await service.requestAttention(b.id); // e.g. its unsaved changes prompt was open when it was hidden
		lifecycleMainService.quitRequested = true;

		windowsMainService.closeWindow(c);

		assert.deepStrictEqual(
			{ active: await activeWindowId(), visible: [a.win.visible, b.win.visible] },
			{ active: b.id, visible: [false, true] }
		);
	});

	test('a cancelled quit does not make the next quit reveal hidden spaces', async () => {
		const { a, b } = await createTwoSpaces();

		// First quit: hidden space a is revealed for a prompt, then the quit is cancelled
		beforeShutdown.fire();
		lifecycleMainService.quitRequested = true;
		await service.revealCurrentSpace(a.id);
		lifecycleMainService.quitRequested = false;

		// Second quit without prompts: closing the active space must not reveal space b
		beforeShutdown.fire();
		lifecycleMainService.quitRequested = true;
		windowsMainService.closeWindow(a);

		assert.deepStrictEqual({ active: await activeWindowId(), visible: b.win.visible }, { active: undefined, visible: false });
	});

	test('a hidden space window that is shown directly becomes the active space in the frame without taking the focus, a late show of a hidden window does not', async () => {
		const { a, b } = await createTwoSpaces();
		const focusCallsBefore = a.focusCalls;

		a.win.emit('show'); // late event: the window is hidden
		const afterLateShow = await activeWindowId();

		a.win.visible = true; // shown by code that does not go through focus()
		a.win.emit('show');

		assert.deepStrictEqual(
			{ afterLateShow, active: await activeWindowId(), visible: [a.win.visible, b.win.visible], focusCalls: a.focusCalls - focusCallsBefore, bounds: a.win.bounds },
			{ afterLateShow: b.id, active: a.id, visible: [true, false], focusCalls: 0, bounds: b.win.getNormalBounds() }
		);
	});

	test('an auxiliary window of a hidden space that other code shows reveals the space without moving the focus to its main window', async () => {
		const { a, b } = await createTwoSpaces();
		const auxiliary = new FakeAuxiliaryWindow(100, b.id, store);
		auxiliaryWindows.push(auxiliary);
		await service.switchToSpace(b.id, (await spaceOf(a)).id);
		const focusCallsBefore = b.focusCalls;

		auxiliary.win.visible = true; // e.g. `BrowserWindow.show()` on the auxiliary window
		auxiliary.win.emit('show');

		assert.deepStrictEqual(
			{ active: await activeWindowId(), visible: [a.win.visible, b.win.visible, auxiliary.win.visible], mainWindowShownWith: b.win.shownWith, mainWindowFocusCalls: b.focusCalls - focusCallsBefore },
			{ active: b.id, visible: [false, true, true], mainWindowShownWith: 'showInactive', mainWindowFocusCalls: 0 }
		);
	});

	test('a space that stayed visible for its dialog takes the shared frame when it becomes active', async () => {
		const { a, b } = await createTwoSpaces();
		windowsWithDialog.add(b.win);
		a.focus(); // b stays visible behind a
		a.win.setBounds({ x: 5, y: 6, width: 900, height: 600 }); // the user moves the shared frame

		await service.switchToSpace(a.id, (await spaceOf(b)).id);

		assert.deepStrictEqual({ active: await activeWindowId(), bounds: b.win.bounds }, { active: b.id, bounds: { x: 5, y: 6, width: 900, height: 600 } });
	});

	test('an auxiliary window that shows a dialog stays visible when its space is hidden, and the space is marked', async () => {
		const { a, b } = await createTwoSpaces();
		const auxiliary = new FakeAuxiliaryWindow(100, b.id, store);
		auxiliaryWindows.push(auxiliary);
		windowsWithDialog.add(auxiliary.win);

		await service.switchToSpace(b.id, (await spaceOf(a)).id);

		assert.deepStrictEqual(
			{ active: await activeWindowId(), visible: [b.win.visible, auxiliary.win.visible], needsAttention: (await spaceOf(b)).needsAttention },
			{ active: a.id, visible: [false, true], needsAttention: true }
		);
	});

	test('an auxiliary window that revealed its space is no longer treated as hidden by spaces', async () => {
		const { a, b } = await createTwoSpaces();
		const auxiliary = new FakeAuxiliaryWindow(100, b.id, store);
		auxiliaryWindows.push(auxiliary);
		await service.switchToSpace(b.id, (await spaceOf(a)).id);
		auxiliary.win.visible = true; // e.g. picked in App Exposé
		auxiliary.win.emit('focus');
		windowsWithDialog.add(auxiliary.win);
		await service.switchToSpace(b.id, (await spaceOf(a)).id); // the auxiliary window stays visible for its dialog

		auxiliary.win.emit('show'); // on macOS also emitted when the window is uncovered

		assert.deepStrictEqual({ active: await activeWindowId(), visible: [a.win.visible, b.win.visible, auxiliary.win.visible] }, { active: a.id, visible: [true, false, true] });
	});

	test('a show event of a space that is visible next to an active full screen space does not activate it', async () => {
		const { a, b } = await createTwoSpaces();
		b.isFullScreen = true;
		a.focus();
		b.win.emit('focus'); // b is active again, a stays visible next to it

		a.win.emit('show'); // on macOS also emitted when the window is uncovered, e.g. on switching desktops

		assert.deepStrictEqual({ active: await activeWindowId(), visible: [a.win.visible, b.win.visible] }, { active: b.id, visible: [true, true] });
	});

	test('a space whose window shows a dialog stays visible and is marked when another space is revealed, and is shown when the active space closes while quitting', async () => {
		const { a, b } = await createTwoSpaces();
		windowsWithDialog.add(b.win); // e.g. a sheet on macOS, which hiding the window would end as cancelled

		a.focus();
		const afterReveal = { active: await activeWindowId(), visible: [a.win.visible, b.win.visible], needsAttention: (await spaceOf(b)).needsAttention };
		lifecycleMainService.quitRequested = true;
		windowsMainService.closeWindow(a);

		assert.deepStrictEqual(
			{ afterReveal, active: await activeWindowId() },
			{ afterReveal: { active: a.id, visible: [true, true], needsAttention: true }, active: b.id }
		);
	});

	test('closing a hidden space reveals it before closing it through the window lifecycle', async () => {
		const { a, b } = await createTwoSpaces();

		const result = await service.closeSpace(b.id, (await spaceOf(a)).id);

		assert.deepStrictEqual(
			{ result: result.result, active: await activeWindowId(), visible: [a.win.visible, b.win.visible], closeCalls: [a.closeCalls, b.closeCalls] },
			{ result: SpaceOperationResult.Ok, active: a.id, visible: [true, false], closeCalls: [1, 0] }
		);
	});

	test('rejects operations while the setting is off', async () => {
		await configurationService.setUserConfiguration(SPACES_ENABLED_SETTING, false);
		const a = windowsMainService.createWindow(1, '/work/project-a');

		assert.deepStrictEqual(
			{
				add: (await service.addCurrentWindowAsSpace(a.id)).result,
				open: (await service.openFolderAsSpace(a.id, URI.file('/work/project-b'))).result,
				openCalls: windowsMainService.openCalls.length,
				spaces: (await service.getSpaces(a.id)).spaces.length
			},
			{ add: SpaceOperationResult.Disabled, open: SpaceOperationResult.Disabled, openCalls: 0, spaces: 0 }
		);
	});

	test('turning the setting off shows every space window again and empties the group', async () => {
		const { a, b } = await createTwoSpaces();
		const auxiliary = new FakeAuxiliaryWindow(10, b.id, store);
		auxiliaryWindows.push(auxiliary);
		await service.switchToSpace(b.id, (await spaceOf(a)).id);
		const afterSwitch = [a.win.visible, b.win.visible, auxiliary.win.visible];

		await configurationService.setUserConfiguration(SPACES_ENABLED_SETTING, false);
		const change: IConfigurationChangeEvent = {
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([SPACES_ENABLED_SETTING]),
			change: { keys: [SPACES_ENABLED_SETTING], overrides: [] },
			affectsConfiguration: key => key === SPACES_ENABLED_SETTING
		};
		configurationService.onDidChangeConfigurationEmitter.fire(change);

		assert.deepStrictEqual(
			{ afterSwitch, visible: [a.win.visible, b.win.visible, auxiliary.win.visible], spaces: (await service.getSpaces(a.id)).spaces.length },
			{ afterSwitch: [true, false, false], visible: [true, true, true], spaces: 0 }
		);
	});

	test('refuses to open a space next to a full screen window that is not a space yet', async () => {
		const a = windowsMainService.createWindow(1, '/work/project-a');
		a.isFullScreen = true;

		const result = await service.openFolderAsSpace(a.id, URI.file('/work/project-b'));

		assert.deepStrictEqual(
			{ result: result.result, openCalls: windowsMainService.openCalls.length, spaces: (await service.getSpaces(a.id)).spaces.length },
			{ result: SpaceOperationResult.FullScreen, openCalls: 0, spaces: 0 }
		);
	});

	test('refuses to switch away from or open next to a full screen space', async () => {
		const { a, b } = await createTwoSpaces();
		b.isFullScreen = true;

		const switchAway = { result: (await service.switchToSpace(b.id, (await spaceOf(a)).id)).result, visible: [a.win.visible, b.win.visible] };

		const openCallsBefore = windowsMainService.openCalls.length;
		const openNext = (await service.openFolderAsSpace(b.id, URI.file('/work/project-c'))).result;

		assert.deepStrictEqual(
			{ switchAway, openNext, openCalls: windowsMainService.openCalls.length },
			{ switchAway: { result: SpaceOperationResult.FullScreen, visible: [false, true] }, openNext: SpaceOperationResult.FullScreen, openCalls: openCallsBefore }
		);
	});

	test('a space that has to be seen is shown next to a full screen space, which stays visible; switching back keeps both visible', async () => {
		const { a, b } = await createTwoSpaces();
		b.isFullScreen = true;

		const fullScreenBounds = { ...b.win.bounds };

		a.focus(); // e.g. `code <file>` for a file in that space, or a notification of that space
		const afterReveal = { active: await activeWindowId(), visible: [a.win.visible, b.win.visible] };

		a.win.setBounds({ x: 1, y: 2, width: 800, height: 500 });
		const switchBack = (await service.switchToSpace(a.id, (await spaceOf(b)).id)).result;

		assert.deepStrictEqual(
			{ afterReveal, switchBack, active: await activeWindowId(), visible: [a.win.visible, b.win.visible], fullScreenBounds: b.win.bounds },
			{ afterReveal: { active: a.id, visible: [true, true] }, switchBack: SpaceOperationResult.Ok, active: b.id, visible: [true, true], fullScreenBounds }
		);
	});

	test('focusing a full screen space that stayed visible, or one of its auxiliary windows, switches back to it', async () => {
		const { a, b } = await createTwoSpaces();
		const auxiliary = new FakeAuxiliaryWindow(100, b.id, store);
		auxiliaryWindows.push(auxiliary);
		b.isFullScreen = true;
		a.focus(); // reveal a next to the full screen space b, whose windowed auxiliary window is hidden

		auxiliary.focus({ mode: FocusMode.Notify });
		const afterAttention = { needsAttention: (await spaceOf(b)).needsAttention, auxiliaryVisible: auxiliary.win.visible };
		auxiliary.focus();
		const afterAuxiliaryFocus = { active: await activeWindowId(), auxiliaryVisible: auxiliary.win.visible };

		a.focus();
		b.win.emit('focus'); // the user clicks the full screen window

		assert.deepStrictEqual(
			{ afterAttention, afterAuxiliaryFocus, active: await activeWindowId(), visible: [a.win.visible, b.win.visible, auxiliary.win.visible] },
			{ afterAttention: { needsAttention: true, auxiliaryVisible: false }, afterAuxiliaryFocus: { active: b.id, auxiliaryVisible: true }, active: b.id, visible: [true, true, true] }
		);
	});

	test('a full screen space that becomes active leaves the other space visible until it leaves full screen', async () => {
		const { a, b } = await createTwoSpaces();
		b.isFullScreen = true;
		a.focus(); // e.g. `code <file>` for a file in space a

		b.win.emit('focus'); // the user goes to the desktop of the full screen space
		const afterFocus = { active: await activeWindowId(), visible: [a.win.visible, b.win.visible] };
		b.leaveFullScreen();

		assert.deepStrictEqual(
			{ afterFocus, active: await activeWindowId(), visible: [a.win.visible, b.win.visible] },
			{ afterFocus: { active: b.id, visible: [true, true] }, active: b.id, visible: [false, true] }
		);
	});

	test('an auxiliary window in full screen blocks switching like its space; a space that has to be seen is shown and only the full screen window stays visible', async () => {
		const { a, b } = await createTwoSpaces();
		const auxiliary = new FakeAuxiliaryWindow(100, b.id, store);
		auxiliary.isFullScreen = true; // e.g. an editor moved into its own window, in macOS native full screen
		auxiliaryWindows.push(auxiliary);

		const switchAway = (await service.switchToSpace(b.id, (await spaceOf(a)).id)).result;
		const openNext = (await service.openFolderAsSpace(b.id, URI.file('/work/project-c'))).result;
		a.focus();

		assert.deepStrictEqual(
			{ switchAway, openNext, active: await activeWindowId(), visible: [a.win.visible, b.win.visible, auxiliary.win.visible] },
			{ switchAway: SpaceOperationResult.FullScreen, openNext: SpaceOperationResult.FullScreen, active: a.id, visible: [true, false, true] }
		);
	});

	test('a hidden space whose window stops responding or whose renderer is gone is shown for the dialog that asks to reopen it', async () => {
		const { a, b } = await createTwoSpaces();

		a.win.emit('unresponsive');
		const afterUnresponsive = await activeWindowId();
		b.win.webContents.emit('render-process-gone');

		assert.deepStrictEqual(
			{ afterUnresponsive, active: await activeWindowId(), visible: [a.win.visible, b.win.visible] },
			{ afterUnresponsive: a.id, active: b.id, visible: [false, true] }
		);
	});

	test('an auxiliary window that closes while its space is hidden is forgotten', async () => {
		const { a, b } = await createTwoSpaces();
		const auxiliary = new FakeAuxiliaryWindow(100, b.id, store);
		auxiliaryWindows.push(auxiliary);
		await service.switchToSpace(b.id, (await spaceOf(a)).id);

		const listenersBefore = [auxiliary.win.listenerCount('focus'), auxiliary.win.listenerCount('show')];

		auxiliary.fireDidClose();
		auxiliaryWindows.splice(auxiliaryWindows.indexOf(auxiliary), 1);

		assert.deepStrictEqual(
			{ listenersBefore, listenersAfter: [auxiliary.win.listenerCount('focus'), auxiliary.win.listenerCount('show')] },
			{ listenersBefore: [1, 1], listenersAfter: [0, 0] }
		);
	});

	test('an auxiliary window that a hidden space opens is hidden with the space and shown when the space becomes active', async () => {
		const { a, b } = await createTwoSpaces();
		await service.switchToSpace(b.id, (await spaceOf(a)).id);

		// Opened visible; the parent is known once the window registered with its main window
		const ofHiddenSpace = new FakeAuxiliaryWindow(100, -1, store);
		const ofActiveSpace = new FakeAuxiliaryWindow(101, -1, store);
		const inFullScreen = new FakeAuxiliaryWindow(102, -1, store);
		inFullScreen.isFullScreen = true;
		auxiliaryWindows.push(ofHiddenSpace, ofActiveSpace, inFullScreen);
		for (const [auxiliary, parent] of [[ofHiddenSpace, b], [ofActiveSpace, a], [inFullScreen, b]] as const) {
			auxiliary.parentId = parent.id;
			auxiliaryWindowParentAssigned.fire(auxiliary);
		}
		const afterOpen = [ofHiddenSpace.win.visible, ofActiveSpace.win.visible, inFullScreen.win.visible];

		ofHiddenSpace.focus();

		assert.deepStrictEqual(
			{ afterOpen, active: await activeWindowId(), visible: [a.win.visible, b.win.visible, ofHiddenSpace.win.visible] },
			{ afterOpen: [false, true, true], active: b.id, visible: [false, true, true] }
		);
	});

	test('refuses to open a space while new windows open in full screen', async () => {
		const a = windowsMainService.createWindow(1, '/work/project-a');
		await configurationService.setUserConfiguration('window', { newWindowDimensions: 'fullscreen' });

		assert.deepStrictEqual(
			{ result: (await service.createEmptySpace(a.id)).result, openCalls: windowsMainService.openCalls.length, spaces: (await service.getSpaces(a.id)).spaces.length },
			{ result: SpaceOperationResult.NewWindowFullScreen, openCalls: 0, spaces: 0 }
		);
	});

	test('refuses to add a full screen window as a space', async () => {
		const { a, b } = await createTwoSpaces();
		const c = windowsMainService.createWindow(3, '/work/project-c');
		c.isFullScreen = true;

		assert.deepStrictEqual(
			{ result: (await service.addCurrentWindowAsSpace(c.id)).result, spaces: (await service.getSpaces(c.id)).spaces.length, visible: [a.win.visible, b.win.visible] },
			{ result: SpaceOperationResult.FullScreen, spaces: 2, visible: [false, true] }
		);
	});

	test('refuses to adopt an existing full screen window returned for the folder to open', async () => {
		const { b } = await createTwoSpaces();
		const c = windowsMainService.createWindow(3, '/work/project-c');
		c.isFullScreen = true;
		windowsMainService.onOpen = () => [c]; // the folder is open in that window already

		assert.deepStrictEqual(
			{ result: (await service.openFolderAsSpace(b.id, URI.file('/work/project-c'))).result, spaces: (await service.getSpaces(b.id)).spaces.map(space => space.windowId), active: await activeWindowId() },
			{ result: SpaceOperationResult.FullScreen, spaces: [1, 2], active: b.id }
		);
	});

	test('attention request of a hidden space marks it until it becomes active', async () => {
		const { a, b } = await createTwoSpaces();

		a.focus({ mode: FocusMode.Notify });
		const afterHiddenRequest = { needsAttention: (await spaceOf(a)).needsAttention, visible: a.win.visible };

		b.focus({ mode: FocusMode.Notify });
		const afterActiveRequest = (await spaceOf(b)).needsAttention;

		await service.switchToSpace(b.id, (await spaceOf(a)).id);

		assert.deepStrictEqual(
			{ afterHiddenRequest, afterActiveRequest, afterSwitch: (await spaceOf(a)).needsAttention },
			{ afterHiddenRequest: { needsAttention: true, visible: false }, afterActiveRequest: false, afterSwitch: false }
		);
	});

	test('loading another folder in a space updates its name', async () => {
		const { b } = await createTwoSpaces();

		b.fireWillLoad('/work/project-c');

		assert.strictEqual((await spaceOf(b)).name, 'project-c');
	});

	test('focus and attention requests of an auxiliary window of a hidden space go through the space', async () => {
		const { a, b } = await createTwoSpaces();
		const auxiliary = new FakeAuxiliaryWindow(100, b.id, store);
		auxiliaryWindows.push(auxiliary);
		await service.switchToSpace(b.id, (await spaceOf(a)).id);

		auxiliary.focus({ mode: FocusMode.Notify }); // e.g. a task finished in an editor of that window
		const afterAttention = { needsAttention: (await spaceOf(b)).needsAttention, visible: [a.win.visible, b.win.visible, auxiliary.win.visible] };

		auxiliary.focus();

		assert.deepStrictEqual(
			{ afterAttention, active: await activeWindowId(), visible: [a.win.visible, b.win.visible, auxiliary.win.visible] },
			{ afterAttention: { needsAttention: true, visible: [true, false, false] }, active: b.id, visible: [false, true, true] }
		);
	});

	test('native focus of an auxiliary window of a hidden space reveals the space and leaves the focus in that window', async () => {
		const { a, b } = await createTwoSpaces();
		const auxiliary = new FakeAuxiliaryWindow(100, b.id, store);
		auxiliaryWindows.push(auxiliary);
		await service.switchToSpace(b.id, (await spaceOf(a)).id);
		const focusCallsBefore = b.focusCalls;

		auxiliary.win.visible = true; // e.g. picked in App Exposé
		auxiliary.win.emit('focus');

		assert.deepStrictEqual(
			{ active: await activeWindowId(), visible: [a.win.visible, b.win.visible, auxiliary.win.visible], mainWindowFocusCalls: b.focusCalls - focusCallsBefore, mainWindowShownWith: b.win.shownWith },
			{ active: b.id, visible: [false, true, true], mainWindowFocusCalls: 0, mainWindowShownWith: 'show' } // `show()` makes it the last active window for files opened from outside
		);
	});

	test('entering a workspace without loading the window updates the space', async () => {
		const { b } = await createTwoSpaces();

		b.openedWorkspace = { id: 'team', configPath: URI.file('/work/team.code-workspace') }; // e.g. Save Workspace As
		windowsMainService.onDidSignalReadyWindowEmitter.fire(b);

		assert.deepStrictEqual(
			{ name: (await spaceOf(b)).name, workspace: (await spaceOf(b)).workspace?.kind },
			{ name: 'team', workspace: 'workspace' }
		);
	});

	test('a space that enters an untitled workspace is named like one', async () => {
		const { b } = await createTwoSpaces();

		b.openedWorkspace = { id: '1700000000000', configPath: URI.file('/user-data/Workspaces/1700000000000/workspace.json') }; // e.g. Add Folder to Workspace
		windowsMainService.onDidSignalReadyWindowEmitter.fire(b);

		assert.deepStrictEqual(
			{ name: (await spaceOf(b)).name, workspace: (await spaceOf(b)).workspace?.kind },
			{ name: 'Untitled (Workspace)', workspace: 'untitledWorkspace' }
		);
	});

	test('reopening a crashed active space keeps the space in the replacement window', async () => {
		const { a, b } = await createTwoSpaces();
		const spaceA = await spaceOf(a);
		const spaceB = await spaceOf(b);
		b.win.setBounds({ x: 7, y: 8, width: 1100, height: 750 });

		// Order in `CodeWindow.destroyWindow(reopen: true)`: destroy event, replacement window opens, crashed window closes
		windowsMainService.destroyWindow(b);
		windowsMainService.windows.delete(b.id);
		const replacement = windowsMainService.createWindow(3, '/work/project-b');
		replacement.fireWillLoad('/work/project-b');
		replacement.focus();
		b.fireDidClose();

		const snapshot = await service.getSpaces(undefined);
		const afterReopen = {
			spaces: snapshot.spaces.map(space => [space.id, space.windowId]),
			activeSpaceId: snapshot.activeSpaceId,
			visible: [a.win.visible, replacement.win.visible], // no second space is revealed next to the replacement
			bounds: replacement.win.bounds
		};

		// The replacement behaves like any other space window afterwards
		a.focus();
		const afterFocusingOther = replacement.win.visible;
		windowsMainService.closeWindow(a);

		assert.deepStrictEqual(
			{ afterReopen, afterFocusingOther, afterClosingOther: replacement.win.visible },
			{
				afterReopen: { spaces: [[spaceA.id, a.id], [spaceB.id, replacement.id]], activeSpaceId: spaceB.id, visible: [false, true], bounds: { x: 7, y: 8, width: 1100, height: 750 } },
				afterFocusingOther: false,
				afterClosingOther: true
			}
		);
	});

	test('reopening a crashed hidden space activates the replacement window', async () => {
		const { a, b } = await createTwoSpaces();
		const spaceA = await spaceOf(a);

		windowsMainService.destroyWindow(a);
		windowsMainService.windows.delete(a.id);
		const replacement = windowsMainService.createWindow(3, '/work/project-a');
		replacement.fireWillLoad('/work/project-a');
		a.fireDidClose();

		assert.deepStrictEqual(
			{ activeSpaceId: (await service.getSpaces(undefined)).activeSpaceId, replacementSpaceId: (await spaceOf(replacement)).id, visible: [replacement.win.visible, b.win.visible] },
			{ activeSpaceId: spaceA.id, replacementSpaceId: spaceA.id, visible: [true, false] }
		);
	});

	test('a window opened for another workspace while a crashed space reopens does not take over the space', async () => {
		const { a, b } = await createTwoSpaces();
		const spaceB = await spaceOf(b);

		windowsMainService.destroyWindow(b);
		windowsMainService.windows.delete(b.id);
		const newWindow = windowsMainService.createWindow(4, undefined); // e.g. New Window or `code -n` at the same moment
		const remoteWindow = windowsMainService.createWindow(5, undefined);
		remoteWindow.remoteAuthority = 'ssh-remote+host'; // same folder path on another machine
		const replacement = windowsMainService.createWindow(3, '/work/project-b');
		newWindow.fireWillLoad(undefined);
		remoteWindow.fireWillLoad('/work/project-b');
		replacement.fireWillLoad('/work/project-b');
		b.fireDidClose();

		assert.deepStrictEqual(
			(await service.getSpaces(undefined)).spaces.map(space => [space.id, space.windowId]),
			[[(await spaceOf(a)).id, a.id], [spaceB.id, replacement.id]]
		);
	});

	test('closing a crashed active space instead of reopening it shows the next space in the frame of the crashed window', async () => {
		const { a, b } = await createTwoSpaces();
		b.win.setBounds({ x: 5, y: 6, width: 900, height: 600 }); // moved after the last switch

		windowsMainService.destroyWindow(b);
		b.win.destroyed = true; // `destroy()` emits no `close` event while the window is alive
		windowsMainService.closeWindow(b);

		assert.deepStrictEqual(
			{ active: await activeWindowId(), visible: a.win.visible, bounds: a.win.bounds },
			{ active: a.id, visible: true, bounds: { x: 5, y: 6, width: 900, height: 600 } }
		);
	});

	test('switching away from a minimized space leaves it minimized and keeps whether it was maximized', async () => {
		const { a, b } = await createTwoSpaces(); // the frame of the group, last captured from a, is not maximized
		b.win.maximize();
		b.win.minimized = true; // Windows and Linux then report it as not maximized

		await service.switchToSpace(b.id, (await spaceOf(a)).id);

		assert.deepStrictEqual(
			{ active: await activeWindowId(), visible: [a.win.visible, b.win.visible], maximized: a.win.maximized },
			{ active: a.id, visible: [true, true], maximized: true }
		);
	});

	test('switching to a minimized space restores it before applying the frame', async () => {
		const { a, b } = await createTwoSpaces(); // the frame of b is not maximized
		a.win.maximize();
		a.win.minimized = true; // Windows and Linux then report it as not maximized, so the frame could not unmaximize it

		await service.switchToSpace(b.id, (await spaceOf(a)).id);

		assert.deepStrictEqual(
			{ active: await activeWindowId(), minimized: a.win.minimized, visible: a.win.isVisible(), maximized: a.win.maximized, bounds: a.win.bounds },
			{ active: a.id, minimized: false, visible: true, maximized: false, bounds: b.win.getNormalBounds() }
		);
	});

	test('a space revealed through an auxiliary window is shown, also when the maximized frame already showed it', async () => {
		const { a, b } = await createTwoSpaces();
		const auxiliary = new FakeAuxiliaryWindow(100, b.id, store);
		auxiliaryWindows.push(auxiliary);
		await service.switchToSpace(b.id, (await spaceOf(a)).id);
		a.win.maximize();
		b.win.shownWith = undefined;

		auxiliary.win.visible = true; // e.g. picked in App Exposé
		auxiliary.win.emit('focus');

		assert.deepStrictEqual(
			{ active: await activeWindowId(), maximized: b.win.maximized, shownWith: b.win.shownWith },
			{ active: b.id, maximized: true, shownWith: 'show' } // `show()` makes it the last active window for files opened from outside
		);
	});

	test('a space that stayed visible next to an active full screen space keeps its own frame when it becomes active again', async () => {
		const { a, b } = await createTwoSpaces();
		b.isFullScreen = true;
		a.focus();
		b.win.emit('focus'); // b is active again, a stays visible next to it
		a.win.setBounds({ x: 1, y: 2, width: 800, height: 500 }); // the user moves a

		a.win.emit('focus');

		assert.deepStrictEqual({ active: await activeWindowId(), bounds: a.win.bounds }, { active: a.id, bounds: { x: 1, y: 2, width: 800, height: 500 } });
	});

	test('an auxiliary window that a hidden space opens after the active space entered full screen is hidden', async () => {
		const { a, b } = await createTwoSpaces();
		b.isFullScreen = true; // a stays hidden

		const auxiliary = new FakeAuxiliaryWindow(100, -1, store);
		auxiliaryWindows.push(auxiliary);
		auxiliary.parentId = a.id;
		auxiliaryWindowParentAssigned.fire(auxiliary);

		assert.deepStrictEqual({ active: await activeWindowId(), visible: [a.win.visible, auxiliary.win.visible] }, { active: b.id, visible: [false, false] });
	});

	test('an auxiliary window of an inactive space that leaves full screen is hidden', async () => {
		const { a, b } = await createTwoSpaces();
		const auxiliary = new FakeAuxiliaryWindow(100, b.id, store);
		auxiliary.isFullScreen = true;
		auxiliaryWindows.push(auxiliary);
		a.focus(); // b is hidden, its auxiliary window stays visible in full screen

		auxiliary.leaveFullScreen();

		assert.deepStrictEqual({ active: await activeWindowId(), visible: [b.win.visible, auxiliary.win.visible] }, { active: a.id, visible: [false, false] });
	});

	test('an auxiliary window that a space opens while it is visible next to an active full screen space stays visible', async () => {
		const { a, b } = await createTwoSpaces();
		b.isFullScreen = true;
		a.focus();
		b.win.emit('focus'); // b is active again, a stays visible next to it

		const auxiliary = new FakeAuxiliaryWindow(100, -1, store);
		auxiliaryWindows.push(auxiliary);
		auxiliary.parentId = a.id;
		auxiliaryWindowParentAssigned.fire(auxiliary);

		assert.deepStrictEqual({ active: await activeWindowId(), visible: [a.win.visible, auxiliary.win.visible] }, { active: b.id, visible: [true, true] });
	});

	test('an auxiliary window that a minimized space opens next to an active full screen space is hidden', async () => {
		const { a, b } = await createTwoSpaces();
		b.isFullScreen = true;
		a.focus();
		b.win.emit('focus'); // b is active again, a stays next to it
		a.win.minimized = true;

		const auxiliary = new FakeAuxiliaryWindow(100, -1, store);
		auxiliaryWindows.push(auxiliary);
		auxiliary.parentId = a.id;
		auxiliaryWindowParentAssigned.fire(auxiliary);

		assert.deepStrictEqual({ active: await activeWindowId(), visible: auxiliary.win.visible }, { active: b.id, visible: false });
	});

	test('an auxiliary window that a full screen space opens while another space is active is hidden', async () => {
		const { a, b } = await createTwoSpaces();
		b.isFullScreen = true;
		a.focus(); // a is active, b stays visible in full screen

		const auxiliary = new FakeAuxiliaryWindow(100, -1, store);
		auxiliaryWindows.push(auxiliary);
		auxiliary.parentId = b.id;
		auxiliaryWindowParentAssigned.fire(auxiliary);

		assert.deepStrictEqual({ active: await activeWindowId(), visible: [a.win.visible, b.win.visible, auxiliary.win.visible] }, { active: a.id, visible: [true, true, false] });
	});

	test('reopening a crashed full screen space in a windowed replacement hides the space that was visible next to it', async () => {
		const { a, b } = await createTwoSpaces();
		b.isFullScreen = true;
		a.focus();
		b.win.emit('focus'); // b is active again, a stays visible next to it

		windowsMainService.destroyWindow(b);
		const replacement = windowsMainService.createWindow(3, undefined);
		replacement.fireWillLoad('/work/project-b');

		assert.deepStrictEqual({ active: await activeWindowId(), visible: [a.win.visible, replacement.win.visible] }, { active: replacement.id, visible: [false, true] });
	});

	test('two crashed spaces that are reopened at the same time each keep their space', async () => {
		const { a, b } = await createTwoSpaces();
		const [spaceA, spaceB] = [await spaceOf(a), await spaceOf(b)];

		windowsMainService.destroyWindow(a);
		windowsMainService.destroyWindow(b);
		const replacementA = windowsMainService.createWindow(3, undefined);
		const replacementB = windowsMainService.createWindow(4, undefined);
		replacementB.fireWillLoad('/work/project-b');
		replacementA.fireWillLoad('/work/project-a');
		a.win.destroyed = b.win.destroyed = true; // `destroy()` emits no `close` event while the window is alive
		windowsMainService.closeWindow(a);
		windowsMainService.closeWindow(b);

		assert.deepStrictEqual(
			(await service.getSpaces(undefined)).spaces.map(space => [space.id, space.windowId]),
			[[spaceA.id, replacementA.id], [spaceB.id, replacementB.id]]
		);
	});

	test('after a quit is cancelled, a hidden space is shown only if no space is active', async () => {
		const { a, b } = await createTwoSpaces();
		await service.revealCurrentSpaceIfNoneActive(a.id);
		const whileActive = await activeWindowId();

		lifecycleMainService.quitRequested = true;
		windowsMainService.closeWindow(b); // the active space closes while quitting, nothing else is shown
		lifecycleMainService.quitRequested = false; // space a vetoed
		await service.revealCurrentSpaceIfNoneActive(a.id);

		assert.deepStrictEqual({ whileActive, active: await activeWindowId(), visible: a.win.visible }, { whileActive: b.id, active: a.id, visible: true });
	});

	test('closing a crashed space instead of reopening it removes the space', async () => {
		const { a, b } = await createTwoSpaces();

		windowsMainService.destroyWindow(b);
		windowsMainService.windows.delete(b.id);
		b.fireDidClose();

		const afterClose = { spaces: (await service.getSpaces(undefined)).spaces.map(space => space.windowId), visible: a.win.visible };

		// A window opened later is not mistaken for a replacement
		windowsMainService.createWindow(4, '/work/project-b').fireWillLoad('/work/project-b');

		assert.deepStrictEqual(
			{ afterClose, spacesAfterLaterWindow: (await service.getSpaces(undefined)).spaces.length },
			{ afterClose: { spaces: [a.id], visible: true }, spacesAfterLaterWindow: 1 }
		);
	});
});

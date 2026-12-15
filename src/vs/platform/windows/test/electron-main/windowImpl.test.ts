/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type { BrowserWindow, BrowserWindowConstructorOptions, MessageBoxOptions, MessageBoxReturnValue, WebContents } from 'electron';
import sinon from 'sinon';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { isLinux, isMacintosh, isWindows } from '../../../../base/common/platform.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../configuration/common/configuration.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { DialogMainService } from '../../../dialogs/electron-main/dialogMainService.js';
import { IEnvironmentMainService } from '../../../environment/electron-main/environmentMainService.js';
import { TestInstantiationService } from '../../../instantiation/test/common/instantiationServiceMock.js';
import { NullLogService } from '../../../log/common/log.js';
import { IProductService } from '../../../product/common/productService.js';
import { InMemoryTestStateMainService } from '../../../test/electron-main/workbenchTestServices.js';
import { IThemeMainService } from '../../../theme/electron-main/themeMainService.js';
import { DEFAULT_CUSTOM_TITLEBAR_HEIGHT, getMacOSWindowControlsPosition, INativeWindowConfiguration } from '../../../window/common/window.js';
import { ICodeWindow, ILoadEvent, IWindowState, LoadReason, WindowMode } from '../../../window/electron-main/window.js';
import { URI } from '../../../../base/common/uri.js';
import { NativeParsedArgs } from '../../../environment/common/argv.js';
import { FocusMode } from '../../../native/common/native.js';
import { WindowAttention } from '../../../native/electron-main/windowAttention.js';
import { release } from 'os';
import { BaseWindow } from '../../electron-main/windowImpl.js';
import { defaultBrowserWindowOptions, getAuxiliaryWindowRestoreMode, getClaimedAuxiliaryWindowMode, isBackgroundThrottlingAllowed, isHiddenWindowMode, runWindowRecovery } from '../../electron-main/windows.js';

const displayBounds = { x: 0, y: 0, width: 1440, height: 900 };
const workArea = { x: 0, y: 25, width: 1440, height: 875 };

class TestWindow extends BaseWindow {
	readonly id = 1;
	notifying = false;

	protected override showNotifyFocus(disposables: DisposableStore): void {
		this.notifying = true;
		disposables.add(toDisposable(() => this.notifying = false));
	}

	override setWin(win: BrowserWindow, options?: BrowserWindowConstructorOptions): void {
		super.setWin(win, options);
	}

	override applyState(state: IWindowState, hasMultipleDisplays?: boolean, minimized?: boolean): void {
		super.applyState(state, hasMultipleDisplays, minimized);
	}

	protected override getDisplayArea(mode: WindowMode.Maximized | WindowMode.Fullscreen) {
		return mode === WindowMode.Fullscreen ? displayBounds : workArea;
	}

	matches(_webContents: WebContents): boolean {
		return false;
	}
}

suite('Window recovery', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createWindow(onWillLoad: Event<ILoadEvent> = Event.None): ICodeWindow {
		return upcastPartial<ICodeWindow>({ win: upcastPartial<BrowserWindow>({ id: 1, isDestroyed: () => false }), onWillLoad, onDidClose: Event.None, onDidDestroy: Event.None });
	}

	const close = { response: 1, checkboxChecked: false };

	test('only Linux waits for the previous dialog, but not for the window to reopen', async () => {
		const firstShown = new DeferredPromise<void>();
		const answer = new DeferredPromise<MessageBoxReturnValue>();
		const reopen = new DeferredPromise<void>();
		const events: string[] = [];
		const first = runWindowRecovery(createWindow(), () => {
			events.push('first dialog');
			firstShown.complete();
			return answer.p;
		}, () => {
			events.push('reopening');
			return reopen.p;
		}).then(() => events.push('first recovery done'));
		const second = runWindowRecovery(createWindow(), async () => {
			events.push('second dialog');
			return close;
		}, async () => { });

		await firstShown.p;
		await timeout(0);
		events.push('answer first');
		await answer.complete({ response: 0, checkboxChecked: false });
		await timeout(0);
		events.push('finish reopen');
		await reopen.complete();
		await Promise.all([first, second]);
		assert.deepStrictEqual(events, isLinux
			? ['first dialog', 'answer first', 'reopening', 'second dialog', 'finish reopen', 'first recovery done']
			: ['first dialog', 'second dialog', 'answer first', 'reopening', 'finish reopen', 'first recovery done']);
	});

	if (isLinux) {
		test('skips a recovery dialog invalidated in the per-window dialog queue', async () => {
			const willLoad = store.add(new Emitter<ILoadEvent>());
			const window = createWindow(willLoad.event);
			const answer = new DeferredPromise<MessageBoxReturnValue>();
			const queued = new DeferredPromise<void>();
			const events: string[] = [];
			const dialogs = new class extends DialogMainService {
				protected override doShowMessageBox(options: MessageBoxOptions): Promise<MessageBoxReturnValue> {
					events.push(options.message);
					return answer.p;
				}
			}(store.add(new NullLogService()), upcastPartial<IProductService>({ nameLong: 'Test' }));

			const existing = dialogs.showMessageBox({ message: 'existing' }, window.win!);
			const recovery = runWindowRecovery(window, token => {
				const result = dialogs.showMessageBox({ message: 'recovery' }, window.win!, token);
				queued.complete();
				return result;
			}, async () => { events.push('recover'); });

			await queued.p;
			willLoad.fire({ workspace: undefined, reason: LoadReason.RELOAD });
			await answer.complete(close);
			await Promise.all([existing, recovery]);
			assert.deepStrictEqual(events, ['existing']);
		});

		test('ignores the answer when the window starts loading while its recovery dialog is open', async () => {
			const willLoad = store.add(new Emitter<ILoadEvent>());
			const shown = new DeferredPromise<void>();
			const answer = new DeferredPromise<MessageBoxReturnValue>();
			const recovery = runWindowRecovery(createWindow(willLoad.event), () => {
				shown.complete();
				return answer.p;
			}, async () => assert.fail('should not destroy the replacement renderer'));

			await shown.p;
			willLoad.fire({ workspace: undefined, reason: LoadReason.RELOAD });
			await answer.complete(close);
			await recovery;
		});

		test('skips windows closed or reloaded while waiting for recovery', async () => {
			const answer = new DeferredPromise<MessageBoxReturnValue>();
			const first = runWindowRecovery(createWindow(), () => answer.p, async () => { });
			const closed = { ...createWindow() };
			const reloaded = { ...createWindow(), config: upcastPartial<INativeWindowConfiguration>({}) };
			const willLoad = store.add(new Emitter<ILoadEvent>());
			const events: string[] = [];
			const queue = (window: ICodeWindow, name: string) => runWindowRecovery(window, async () => {
				events.push(`show ${name}`);
				return close;
			}, async () => {
				events.push(`close ${name}`);
			});
			const pending = [
				queue(closed, 'closed'),
				queue(reloaded, 'reloaded'),
				queue(createWindow(willLoad.event), 'reloading'),
				queue(createWindow(), 'next')
			];

			closed.win = null;
			reloaded.config = upcastPartial<INativeWindowConfiguration>({});
			willLoad.fire({ workspace: undefined, reason: LoadReason.RELOAD });
			await answer.complete(close);
			await Promise.all([first, ...pending]);
			assert.deepStrictEqual(events, ['show next', 'close next']);
		});
	}
});

suite('Window options - always on top', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createOptions(alwaysOnTop: boolean | undefined, override?: boolean) {
		const configurationService = new TestConfigurationService({ window: { titleBarStyle: 'native' } });
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IEnvironmentMainService, { appRoot: '', isBuilt: false, args: { _: [] } });
		instantiationService.stub(IProductService, { nameLong: 'Test' });
		instantiationService.stub(IThemeMainService, { getBackgroundColor: () => '#000000' });

		return instantiationService.invokeFunction(defaultBrowserWindowOptions, { alwaysOnTop }, { alwaysOnTop: override });
	}

	test('restores saved always-on-top state while older state defaults to off', () => {
		assert.deepStrictEqual([true, false, undefined].map(value => !!createOptions(value).alwaysOnTop), [true, false, false]);
	});

	test('explicit window options take precedence over restored state', () => {
		assert.deepStrictEqual([
			!!createOptions(false, true).alwaysOnTop,
			!!createOptions(true, false).alwaysOnTop
		], [true, false]);
	});
});

suite('BaseWindow - window controls overlay', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => sinon.restore());

	function createWindow() {
		const configurationService = new TestConfigurationService({ window: { titleBarStyle: 'custom' } });
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const window = store.add(new TestWindow(
			configurationService,
			new InMemoryTestStateMainService(),
			upcastPartial<IEnvironmentMainService>({ args: { _: [] } }),
			store.add(new NullLogService())
		));
		const setTitleBarOverlay = sinon.stub();
		const setWindowButtonPosition = sinon.stub();
		const on = sinon.stub();
		const removeListener = sinon.stub();
		const nativeWindow = upcastPartial<BrowserWindow>({
			on,
			removeListener,
			setSheetOffset: sinon.stub(),
			setWindowButtonPosition,
			setTitleBarOverlay,
		});
		return { window, nativeWindow, configurationService, setTitleBarOverlay, setWindowButtonPosition };
	}

	const windowsWithoutOverlay: { name: string; options?: BrowserWindowConstructorOptions }[] = [
		{ name: 'unknown constructor options' },
		{ name: 'native titlebar', options: {} },
		{ name: 'frameless', options: { frame: false } },
		{ name: 'explicitly disabled overlay', options: { titleBarStyle: 'hidden', titleBarOverlay: false } },
	];

	for (const { name, options } of windowsWithoutOverlay) {
		test(`does not initialize controls for ${name}`, () => {
			const { window, nativeWindow } = createWindow();
			const updateWindowControls = sinon.spy(window, 'updateWindowControls');
			window.setWin(nativeWindow, options);

			assert.deepStrictEqual(updateWindowControls.args, []);
		});
	}

	for (const titleBarOverlay of [true, { height: 29 }]) {
		test(`initializes controls for ${typeof titleBarOverlay} overlay options`, () => {
			const { window, nativeWindow } = createWindow();
			const updateWindowControls = sinon.spy(window, 'updateWindowControls');
			window.setWin(nativeWindow, { titleBarStyle: 'hidden', titleBarOverlay });

			assert.deepStrictEqual(updateWindowControls.args, [[{ height: DEFAULT_CUSTOM_TITLEBAR_HEIGHT }]]);
		});
	}

	for (const enabled of [false, true]) {
		(isMacintosh ? test.skip : test)(`preserves the creation-time overlay capability (${enabled}) after settings change`, async () => {
			const { window, nativeWindow, configurationService, setTitleBarOverlay } = createWindow();
			window.setWin(nativeWindow, { titleBarStyle: 'hidden', titleBarOverlay: enabled });
			setTitleBarOverlay.resetHistory();

			await configurationService.setUserConfiguration('window', { titleBarStyle: 'custom', controlsStyle: enabled ? 'custom' : 'native' });
			window.updateWindowControls({ height: 40, backgroundColor: '#ffffff', foregroundColor: '#000000' });

			assert.deepStrictEqual(setTitleBarOverlay.args, enabled ? [[{ color: '#ffffff', symbolColor: '#000000', height: 39 }]] : []);
		});
	}

	(isMacintosh ? test : test.skip)('honors a fixed horizontal inset when the title-bar height changes', () => {
		const { window, nativeWindow, setWindowButtonPosition } = createWindow();
		window.setWin(nativeWindow, { titleBarStyle: 'hidden' });
		setWindowButtonPosition.resetHistory();
		const horizontalInset = getMacOSWindowControlsPosition(DEFAULT_CUSTOM_TITLEBAR_HEIGHT, release())!.x;

		for (const height of [35, 44, 35]) {
			window.updateWindowControls({ height, horizontalInset });
		}

		assert.deepStrictEqual(setWindowButtonPosition.args, [35, 44, 35].map(height => [{
			x: horizontalInset,
			y: getMacOSWindowControlsPosition(height, release())!.y,
		}]));
	});
});

suite('BaseWindow - restoring a window state', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function restore(mode: WindowMode, minimized = false): string[] {
		const configurationService = new TestConfigurationService({ window: { titleBarStyle: 'custom' } });
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const window = store.add(new TestWindow(
			configurationService,
			new InMemoryTestStateMainService(),
			upcastPartial<IEnvironmentMainService>({ args: { _: [] } }),
			store.add(new NullLogService())
		));

		const calls: string[] = [];
		const on = sinon.stub();
		const removeListener = sinon.stub();
		const setSheetOffset = sinon.stub();
		window.setWin(upcastPartial<BrowserWindow>({
			on,
			removeListener,
			setSheetOffset,
			isVisible: () => false,
			show: () => calls.push('show'),
			showInactive: () => calls.push('showInactive'),
			maximize: () => calls.push('maximize'),
			minimize: () => calls.push('minimize'),
		}));

		window.applyState({ mode }, false, minimized);

		return calls;
	}

	test('restores minimized windows without taking focus', () => {
		assert.deepStrictEqual({
			maximized: restore(WindowMode.Maximized),
			minimized: restore(WindowMode.Normal, true),
			maximizedMinimized: restore(WindowMode.Maximized, true),
		}, {
			maximized: ['maximize', 'show'],
			minimized: ['showInactive', 'minimize'],
			maximizedMinimized: ['maximize', 'showInactive', 'minimize'],
		});
	});
});

suite('BaseWindow - window visibility and focus', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => sinon.restore());

	function environment(args: Partial<NativeParsedArgs>, extensionTests: boolean): IEnvironmentMainService {
		return upcastPartial<IEnvironmentMainService>({
			args: { _: [], ...args },
			extensionTestsLocationURI: extensionTests ? URI.file('/tests') : undefined
		});
	}

	test('isHiddenWindowMode requires --hidden-window together with --extensionTestsPath', () => {
		assert.deepStrictEqual([
			isHiddenWindowMode(environment({}, false)),
			isHiddenWindowMode(environment({}, true)),
			isHiddenWindowMode(environment({ 'hidden-window': true }, false)),
			isHiddenWindowMode(environment({ 'hidden-window': true }, true)),
		], [false, false, false, true]);
	});

	function createWindow(hidden: boolean) {
		const configurationService = new TestConfigurationService();
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const window = store.add(new TestWindow(
			configurationService,
			new InMemoryTestStateMainService(),
			environment({ 'hidden-window': hidden }, true),
			store.add(new NullLogService())
		));
		const on = sinon.stub();
		const removeListener = sinon.stub();
		const maximize = sinon.stub();
		const show = sinon.stub();
		const focus = sinon.stub();
		const focusWebContents = sinon.stub();
		const setBounds = sinon.stub();
		const nativeWindow = upcastPartial<BrowserWindow>({
			on,
			removeListener,
			setSheetOffset: sinon.stub(),
			isMinimized: () => false,
			maximize,
			show,
			focus,
			setBounds,
			webContents: upcastPartial<WebContents>({ focus: focusWebContents }),
		});
		window.setWin(nativeWindow);
		return { window, maximize, show, focus, focusWebContents, setBounds };
	}

	for (const hidden of [false, true]) {
		test(`applyState ${hidden ? 'sizes to the work area without maximizing or showing' : 'maximizes and shows'} a maximized window (hidden: ${hidden})`, () => {
			const { window, maximize, show, setBounds } = createWindow(hidden);
			window.applyState({ mode: WindowMode.Maximized }, false);

			assert.deepStrictEqual([maximize.callCount, show.callCount, setBounds.args], hidden ? [0, 0, [[workArea]]] : [1, 1, []]);
		});

		test(`focus ${hidden ? 'is ignored' : 'focuses the window'} (hidden: ${hidden})`, () => {
			const { window, focus, focusWebContents } = createWindow(hidden);
			window.focus({ mode: FocusMode.Transfer });

			assert.deepStrictEqual([focus.callCount, focusWebContents.callCount], hidden ? [0, 0] : [1, 1]);
		});
	}

	test('applyState sizes a hidden fullscreen window to the display without maximizing, entering fullscreen or showing', () => {
		const { window, maximize, show, setBounds } = createWindow(true);
		const setFullScreen = sinon.stub(window as unknown as { setFullScreen(fullscreen: boolean, fromRestore: boolean): void }, 'setFullScreen');
		window.applyState({ mode: WindowMode.Fullscreen }, false);

		assert.deepStrictEqual([maximize.callCount, setFullScreen.callCount, show.callCount, setBounds.args], [0, 0, 0, [[displayBounds]]]);
	});

	test('background throttling cannot be re-enabled at runtime when hidden', () => {
		assert.deepStrictEqual([
			isBackgroundThrottlingAllowed(environment({}, true), true),
			isBackgroundThrottlingAllowed(environment({}, true), false),
			isBackgroundThrottlingAllowed(environment({ 'hidden-window': true }, true), true),
			isBackgroundThrottlingAllowed(environment({ 'hidden-window': true }, true), false),
		], [true, false, false, false]);
	});

	test('auxiliary windows restore the requested mode, not the visibility', () => {
		assert.deepStrictEqual(
			[undefined, WindowMode.Normal, WindowMode.Maximized, WindowMode.Fullscreen].map(getAuxiliaryWindowRestoreMode),
			[WindowMode.Normal, WindowMode.Normal, WindowMode.Maximized, WindowMode.Maximized]
		);
	});

	test('a claimed auxiliary window uses the requested mode, not the visibility', () => {
		assert.deepStrictEqual([
			getClaimedAuxiliaryWindowMode(WindowMode.Normal, { show: false }),
			getClaimedAuxiliaryWindowMode(WindowMode.Maximized, { show: false }),
			getClaimedAuxiliaryWindowMode(undefined, { show: false }),
			getClaimedAuxiliaryWindowMode(undefined, {}),
		], [WindowMode.Normal, WindowMode.Maximized, WindowMode.Maximized, WindowMode.Normal]);
	});

	test('a normal hidden auxiliary window keeps its bounds and is neither maximized nor shown', () => {
		const { window, maximize, show } = createWindow(true);
		const setBounds = sinon.stub();
		Object.assign(window.win!, { setBounds });
		const bounds = { x: 10, y: 20, width: 800, height: 600 };
		window.applyState({ ...bounds, mode: getAuxiliaryWindowRestoreMode(WindowMode.Normal) }, true);

		assert.deepStrictEqual([setBounds.args, maximize.callCount, show.callCount], [isMacintosh || isWindows ? [[bounds]] : [], 0, 0]);
	});

	for (const hidden of [false, true]) {
		test(`toggleFullScreen ${hidden ? 'does not change' : 'changes'} fullscreen (hidden: ${hidden})`, () => {
			const { window } = createWindow(hidden);
			const setFullScreen = sinon.stub(window as unknown as { setFullScreen(fullscreen: boolean, fromRestore: boolean): void }, 'setFullScreen');
			sinon.stub(window, 'isFullScreen').get(() => false);
			window.toggleFullScreen();

			assert.deepStrictEqual(setFullScreen.args, hidden ? [] : [[true, false]]);
		});
	}

	function createAttention() {
		const editor = createWindow(false).window;
		const agents = createWindow(false).window;
		const attention = new WindowAttention(() => [editor, agents]);
		const notify = (window: TestWindow, notifyEventId: string, notifyTimestamp: number) =>
			attention.focus(window, { mode: FocusMode.Notify, notifyKey: 'shared', notifyEventId, notifyTimestamp });
		return { editor, agents, attention, notify };
	}

	test('acknowledging a shared notification preserves other attention and allows repeat notifications', () => {
		const { editor, agents, attention } = createAttention();
		for (const window of [editor, agents]) {
			attention.focus(window, { mode: FocusMode.Notify, notifyKey: 'shared' });
		}
		attention.focus(agents, { mode: FocusMode.Notify, notifyKey: 'other' });
		attention.clear(['shared'], 100);
		const afterShared = [editor.notifying, agents.notifying];
		attention.clear(['other'], 100);
		const afterOther = agents.notifying;
		attention.focus(agents, { mode: FocusMode.Notify, notifyKey: 'shared', notifyTimestamp: 101 });
		assert.deepStrictEqual({ afterShared, afterOther, repeated: agents.notifying }, {
			afterShared: [false, true], afterOther: false, repeated: true
		});
	});

	test('ignores delayed attention only for the acknowledged event', () => {
		const { window } = createWindow(false);
		const attention = new WindowAttention(() => [window]);
		attention.clear(['shared'], 100);
		attention.focus(window, { mode: FocusMode.Notify, notifyKey: 'shared', notifyTimestamp: 99 });
		const delayed = window.notifying;
		attention.focus(window, { mode: FocusMode.Notify, notifyKey: 'shared', notifyTimestamp: 100 });
		const simultaneous = window.notifying;
		attention.focus(window, { mode: FocusMode.Notify, notifyKey: 'other', notifyTimestamp: 99 });
		const unrelated = window.notifying;
		attention.clear(['other'], 100);
		attention.focus(window, { mode: FocusMode.Notify, notifyKey: 'shared', notifyTimestamp: 101 });
		assert.deepStrictEqual({ delayed, simultaneous, unrelated, repeated: window.notifying }, { delayed: false, simultaneous: false, unrelated: true, repeated: true });
	});

	test('uses the earliest copy in both windows even if it arrives after the visit', () => {
		const { editor, agents, attention, notify } = createAttention();
		notify(editor, 'first', 110);
		notify(agents, 'first', 90);
		attention.clear(['shared'], 100);
		const before = [editor.notifying, agents.notifying];
		notify(editor, 'second', 210);
		attention.clear(['shared'], 200);
		const pending = editor.notifying;
		notify(agents, 'second', 190);
		assert.deepStrictEqual({ before, pending, after: [editor.notifying, agents.notifying] }, {
			before: [false, false], pending: true, after: [false, false],
		});
	});

	test('a delayed catalog completion without a shared ID matches only the current operation', () => {
		const { editor, agents, attention, notify } = createAttention();
		notify(editor, 'request', 90);
		attention.clear(['shared'], 100, 'request');
		attention.focus(agents, { mode: FocusMode.Notify, notifyKey: 'shared', notifySince: 80, notifyTimestamp: 110 });
		const duplicate = agents.notifying;
		attention.focus(agents, { mode: FocusMode.Notify, notifyKey: 'shared', notifySince: 120, notifyTimestamp: 140 });
		assert.deepStrictEqual([duplicate, agents.notifying], [false, true]);
	});

	test('a catalog completion arriving first matches only the overlapping live operation', () => {
		const { editor, agents, attention } = createAttention();
		const complete = (window: TestWindow, notifySince: number, notifyTimestamp: number, notifyEventId?: string) =>
			attention.focus(window, { mode: FocusMode.Notify, notifyKey: 'shared', notifySince, notifyTimestamp, notifyEventId });
		complete(agents, 70, 90);
		attention.clear(['shared'], 100);
		complete(editor, 80, 110, 'first');
		const delayed = editor.notifying;
		complete(agents, 120, 150);
		complete(editor, 130, 160, 'second');
		attention.clear(['shared'], 160, 'second');
		const paired = [editor.notifying, agents.notifying];
		complete(agents, 180, 190);
		attention.clear(['shared'], 200);
		complete(editor, 210, 230, 'later');
		assert.deepStrictEqual([delayed, paired, editor.notifying], [false, [false, false], true]);
	});

	test('a late copy of the same turn and a late acknowledgment cannot supersede a newer turn', () => {
		const { editor, agents, attention, notify } = createAttention();
		notify(editor, 'first', 90);
		attention.clear(['shared'], 100);
		notify(agents, 'first', 110);
		const duplicate = agents.notifying;
		notify(agents, 'second', 120);
		attention.clear(['shared'], 90);
		const newer = agents.notifying;
		attention.clear(['shared'], 120);
		attention.clear(['shared'], 100);
		notify(editor, 'second', 130);
		assert.deepStrictEqual({ duplicate, newer, final: [editor.notifying, agents.notifying] }, {
			duplicate: false, newer: true, final: [false, false],
		});
	});

	test('resolving an input matches its identity in either arrival order, not a renderer cutoff', () => {
		const { editor, agents, attention, notify } = createAttention();
		notify(editor, 'A', 90);
		notify(agents, 'B', 100);
		notify(agents, 'A', 110);
		attention.clear(['shared'], 110, 'A');
		const resolved = [editor.notifying, agents.notifying];
		notify(editor, 'A', 120);
		attention.clear(['shared'], 80, 'B');
		const earlier = [editor.notifying, agents.notifying];
		attention.clear(['shared'], 130, 'C');
		notify(editor, 'C', 140);
		notify(agents, 'D', 125);
		assert.deepStrictEqual({ resolved, earlier, late: [editor.notifying, agents.notifying] }, {
			resolved: [false, true], earlier: [false, false], late: [false, true],
		});
	});

	test('an unkeyed attention request survives a chat acknowledgment', () => {
		const { window } = createWindow(false);
		window.focus({ mode: FocusMode.Notify });
		window.focus({ mode: FocusMode.Notify, notifyKey: 'chat' });
		new WindowAttention(() => [window]).clear(['chat'], 100);
		assert.strictEqual(window.notifying, true);
	});

	for (const [mode, name] of [[FocusMode.Notify, 'Notify'], [FocusMode.Force, 'Force']] as const) {
		test(`focus with mode ${name} touches neither window nor application when hidden`, () => {
			const { window, show, focus } = createWindow(true);
			window.focus({ mode });

			assert.deepStrictEqual([window.notifying, show.callCount, focus.callCount], [false, 0, 0]);
		});
	}
});

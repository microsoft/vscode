/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import electron from 'electron';
import type { BrowserWindow, BrowserWindowConstructorOptions, MessageBoxOptions, MessageBoxReturnValue, WebContents } from 'electron';
import sinon from 'sinon';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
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
import { release } from 'os';
import { BaseWindow, CodeWindow } from '../../electron-main/windowImpl.js';
import { defaultBrowserWindowOptions, getAuxiliaryWindowRestoreMode, getClaimedAuxiliaryWindowMode, isBackgroundThrottlingAllowed, isHiddenWindowMode, runWindowRecovery } from '../../electron-main/windows.js';

const displayBounds = { x: 0, y: 0, width: 1440, height: 900 };
const workArea = { x: 0, y: 25, width: 1440, height: 875 };

class TestWindow extends BaseWindow {
	readonly id = 1;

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

suite('BaseWindow - hidden window mode', () => {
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

	for (const [mode, name] of [[FocusMode.Notify, 'Notify'], [FocusMode.Force, 'Force']] as const) {
		test(`focus with mode ${name} touches neither window nor application when hidden`, () => {
			const { window, show, focus } = createWindow(true);
			const notifyFocus = sinon.spy(window as unknown as { showNotifyFocus(): void }, 'showNotifyFocus');
			window.focus({ mode });

			assert.deepStrictEqual([notifyFocus.callCount, show.callCount, focus.callCount], [0, 0, 0]);
		});
	}
});


suite('CodeWindow - http.noProxy', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const savedNoProxy = process.env['no_proxy'];
	const savedNoProxyUpper = process.env['NO_PROXY'];

	setup(() => {
		delete process.env['no_proxy'];
		delete process.env['NO_PROXY'];
	});

	teardown(() => {
		sinon.restore();
		if (savedNoProxy === undefined) {
			delete process.env['no_proxy'];
		} else {
			process.env['no_proxy'] = savedNoProxy;
		}
		if (savedNoProxyUpper === undefined) {
			delete process.env['NO_PROXY'];
		} else {
			process.env['NO_PROXY'] = savedNoProxyUpper;
		}
	});

	function applyProxySettings(noProxy: unknown): string[] {
		const bypassRules: string[] = [];
		sinon.stub(electron.app, 'setProxy').resolves();
		const window = Object.create(CodeWindow.prototype) as {
			configurationService: IConfigurationService;
			logService: NullLogService;
			_win: { webContents: { session: { setProxy(options: { proxyBypassRules: string }): Promise<void> } } };
			onConfigurationUpdated(e?: { affectsConfiguration(key: string): boolean }): void;
		};
		window.configurationService = new TestConfigurationService({ 'http.proxy': 'http://proxy.example:8080', 'http.noProxy': noProxy });
		window.logService = new NullLogService();
		window._win = {
			webContents: {
				session: {
					setProxy: async options => { bypassRules.push(options.proxyBypassRules); }
				}
			}
		};
		window.onConfigurationUpdated({ affectsConfiguration: key => key === 'http.proxy' || key === 'http.noProxy' });
		return bypassRules;
	}

	test('accepts a comma-separated string', () => {
		assert.deepStrictEqual(applyProxySettings('localhost, example.com'), ['localhost,example.com,<local>']);
	});

	test('keeps a valid array', () => {
		assert.deepStrictEqual(applyProxySettings(['localhost', ' example.com ']), ['localhost,example.com,<local>']);
	});

	test('ignores non-array invalid values', () => {
		assert.deepStrictEqual(applyProxySettings(42), ['<local>']);
		assert.deepStrictEqual(applyProxySettings({ host: 'localhost' }), ['<local>']);
	});

	test('ignores non-string array entries', () => {
		assert.deepStrictEqual(applyProxySettings(['localhost', 1, ' example.com ', null]), ['localhost,example.com,<local>']);
	});

	test('falls back to the environment when the setting has no usable entries', () => {
		process.env['no_proxy'] = 'env.example';
		assert.deepStrictEqual(applyProxySettings(42), ['env.example,<local>']);
		assert.deepStrictEqual(applyProxySettings(''), ['env.example,<local>']);
	});
});

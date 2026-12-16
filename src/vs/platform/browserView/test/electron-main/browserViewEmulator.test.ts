/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { EventEmitter } from 'events';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IBrowserViewColorScheme } from '../../common/browserView.js';
import type { BrowserView } from '../../electron-main/browserView.js';
import type { BrowserViewDebugger, CDPCommandInterceptor } from '../../electron-main/browserViewDebugger.js';
import { BrowserViewEmulator } from '../../electron-main/browserViewEmulator.js';

const DEFAULT_UA = 'Mozilla/5.0 Code/1.0 Electron/1.0';
const CUSTOM_UA = 'Mozilla/5.0 Chrome/150.0.0.0 Safari/537.36';

suite('BrowserViewEmulator', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createEmulator() {
		let userAgent = DEFAULT_UA;
		let url = '';
		const webContentsEvents = new EventEmitter<Record<string, []>>();
		const webContents: Electron.WebContents = upcastPartial<Electron.WebContents>({
			getUserAgent: () => userAgent,
			setUserAgent: (ua: string) => { userAgent = ua; },
			getURL: () => url,
			isDestroyed: () => false,
			disableDeviceEmulation: () => { },
			enableDeviceEmulation: () => { },
			on: (event: string, listener: (...args: never[]) => void) => {
				webContentsEvents.on(event, listener);
				return webContents;
			},
			removeListener: (event: string, listener: (...args: never[]) => void) => {
				webContentsEvents.removeListener(event, listener);
				return webContents;
			},
		});
		let intercept: CDPCommandInterceptor | undefined;
		const commands: { method: string; params: unknown }[] = [];
		const browser = upcastPartial<BrowserView>({
			webContents,
			debugger: upcastPartial<BrowserViewDebugger>({
				registerCommandInterceptor: listener => {
					intercept = listener;
					return Disposable.None;
				},
				sendCommandRaw: async (method, params) => { commands.push({ method, params }); },
			}),
		});
		const onDidChange = disposables.add(new Emitter<void>());
		const nativeColorScheme = { shouldUseDarkColors: false, onDidChange: onDidChange.event };
		const emulator = disposables.add(new BrowserViewEmulator(browser, new NullLogService(), nativeColorScheme));
		return {
			emulator,
			getUserAgent: () => userAgent,
			navigate: () => {
				url = 'https://example.com/';
				webContentsEvents.emit('did-navigate');
			},
			setNativeDark: (dark: boolean) => {
				nativeColorScheme.shouldUseDarkColors = dark;
				onDidChange.fire();
			},
			emulateMedia: (params: { media?: string; features?: { name: string; value: string }[] }) => {
				assert.ok(intercept);
				return intercept('Emulation.setEmulatedMedia', params, undefined);
			},
			commands,
			mediaCommands: () => commands.filter(command => command.method === 'Emulation.setEmulatedMedia').map(command => command.params),
		};
	}

	test('base user agent is applied, overridden by a device, and restored', async () => {
		const { emulator, getUserAgent } = createEmulator();
		const seen: string[] = [];

		emulator.setBaseUserAgent(CUSTOM_UA);
		seen.push(getUserAgent());

		await emulator.setDevice({ userAgent: 'Mobile UA' });
		seen.push(getUserAgent());

		await emulator.setDevice(undefined);
		seen.push(getUserAgent());

		emulator.setBaseUserAgent(undefined);
		seen.push(getUserAgent());

		assert.deepStrictEqual(seen, [CUSTOM_UA, 'Mobile UA', CUSTOM_UA, DEFAULT_UA]);
	});

	test('an override takes precedence over the view default, then the window scheme', async () => {
		const { emulator, setNativeDark, navigate, mediaCommands } = createEmulator();
		const changes: IBrowserViewColorScheme[] = [];
		disposables.add(emulator.onDidChangeColorScheme(scheme => changes.push(scheme)));

		emulator.setWindowColorScheme('system', true);
		emulator.setDefaultColorScheme('theme');
		assert.deepStrictEqual(mediaCommands(), [], 'defer media emulation until the first navigation');
		navigate();
		await emulator.setColorScheme('light');
		await emulator.setColorScheme('system');
		await emulator.setColorScheme(undefined);
		emulator.setWindowColorScheme('system', false);
		emulator.setDefaultColorScheme(undefined);
		setNativeDark(true);

		assert.deepStrictEqual({ changes, media: mediaCommands() }, {
			changes: [
				{ override: undefined, dark: true, defaultDark: true },
				{ override: 'light', dark: false, defaultDark: true },
				{ override: 'system', dark: false, defaultDark: true },
				{ override: undefined, dark: true, defaultDark: true },
				{ override: undefined, dark: false, defaultDark: false },
				{ override: undefined, dark: true, defaultDark: true },
			],
			media: [
				{ media: '', features: [{ name: 'prefers-color-scheme', value: 'dark' }] },
				{ media: '', features: [] },
				{ media: '', features: [{ name: 'prefers-color-scheme', value: 'dark' }] },
				{ media: '', features: [] },
			],
		});
	});

	test('keeps the debugger idle when the effective scheme matches the native theme', async () => {
		const { emulator, commands, navigate, setNativeDark } = createEmulator();
		navigate();
		emulator.setWindowColorScheme('light', true);
		await emulator.setColorScheme('light');
		emulator.setWindowColorScheme('theme', false);
		await emulator.setColorScheme(undefined);
		emulator.setWindowColorScheme('system', false);
		setNativeDark(true);
		navigate();

		assert.deepStrictEqual(commands, []);
	});

	test('combines mobile pointer and external media with the view color scheme', async () => {
		const { emulator, emulateMedia, mediaCommands, navigate } = createEmulator();
		const motion = { name: 'prefers-reduced-motion', value: 'reduce' };
		const dark = { name: 'prefers-color-scheme', value: 'dark' };
		const pointer = { name: 'pointer', value: 'coarse' };
		navigate();
		await emulator.setDevice({ mobile: true });

		await emulateMedia({ media: 'print', features: [dark, motion] });
		const external = emulator.colorScheme;
		emulator.setWindowColorScheme('light', true);
		await emulateMedia({ media: 'print', features: [motion] });
		const cleared = emulator.colorScheme;
		await emulateMedia({ features: [dark] });
		await emulateMedia({ features: [{ ...dark, value: '' }] });

		assert.deepStrictEqual({ external, cleared, final: emulator.colorScheme, media: mediaCommands() }, {
			external: { override: 'dark', dark: true, defaultDark: false },
			cleared: { override: undefined, dark: false, defaultDark: false },
			final: { override: undefined, dark: false, defaultDark: false },
			media: [
				{ media: '', features: [pointer] },
				{ media: 'print', features: [pointer, dark, motion] },
				{ media: 'print', features: [pointer, motion] },
				{ media: '', features: [pointer, dark] },
				{ media: '', features: [pointer] },
			],
		});
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { readFileSync } from 'fs';
import { createHash } from 'crypto';
import { FileAccess } from '../../../../../base/common/network.js';
import { join, resolve } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { WebviewMouseActivity } from '../../common/webview.js';

suite('Webview shell messaging', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('sends host messages through startup-captured primitives', () => {
		const compiledDir = FileAccess.asFileUri('vs/workbench/contrib/webview/test/node').fsPath;
		const sourceDir = resolve(compiledDir).replaceAll('\\', '/').replace('/out/vs/workbench/', '/src/vs/workbench/');
		const html = readFileSync(join(sourceDir, '../../browser/pre/index.html'), 'utf8');
		const portSend = html.match(/postMessage\(channel, data, transfer\) \{\r?\n\t+(.+)/)?.[1];
		const readySend = html.match(/invoke\(sendToParent, window\.parent, (\{.+\}), parentOrigin/)?.[1];

		assert.deepStrictEqual({
			capturesInvokeBeforePort: html.indexOf('const invoke = Function.prototype.bind.call(nativeCall, nativeCall);') < html.indexOf('class HostMessaging'),
			portSend,
			readySend,
			portPropertyCall: html.includes('.postMessage.call('),
			readyPropertyPostMessage: html.includes('window.parent.postMessage('),
		}, {
			capturesInvokeBeforePort: true,
			portSend: 'invoke(nativePortPostMessage, this.channel.port1, { channel, data }, transfer);',
			readySend: '{ target: ID, channel: \'webview-ready\', data: { keyEventToken, mountId: searchParams.get(\'mountId\') } }',
			portPropertyCall: false,
			readyPropertyPostMessage: false,
		});
	});

	test('ignores a delayed focus message after focus has left the webview', () => {
		const compiledDir = FileAccess.asFileUri('vs/workbench/contrib/webview/test/node').fsPath;
		const sourceDir = resolve(compiledDir).replaceAll('\\', '/').replace('/out/vs/workbench/', '/src/vs/workbench/');
		const html = readFileSync(join(sourceDir, '../../browser/pre/index.html'), 'utf8');
		const handler = html.match(/hostMessaging\.onMessage\('focus',[\s\S]*?\r?\n\t{3}\}\);/)?.[0];
		assert.ok(handler);
		const calls: string[] = [];
		const frame = { contentWindow: { focus: () => calls.push('content') } };
		let hasFocus = true;
		let activeFrame: typeof frame | undefined = frame;
		let receiveFocus: (() => void) | undefined;
		new Function('hostMessaging', 'document', 'window', 'getActiveFrame', handler)(
			{ onMessage: (_channel: string, callback: () => void) => { receiveFocus = callback; } },
			{ hasFocus: () => hasFocus },
			{ focus: () => calls.push('shell') },
			() => activeFrame,
		);
		assert.ok(receiveFocus);

		receiveFocus();
		hasFocus = false;
		receiveFocus();
		activeFrame = undefined;
		receiveFocus();

		assert.deepStrictEqual(calls, ['content']);
	});

	test('restores the last editable before native commands, independent of context-menu dismissal', () => {
		const compiledDir = FileAccess.asFileUri('vs/workbench/contrib/webview/test/node').fsPath;
		const sourceDir = resolve(compiledDir).replaceAll('\\', '/').replace('/out/vs/workbench/', '/src/vs/workbench/');
		const html = readFileSync(join(sourceDir, '../../browser/pre/index.html'), 'utf8');
		const commandHandler = html.match(/hostMessaging\.onMessage\('execCommand',[\s\S]*?\r?\n\t{3}\}\);/)?.[0];
		assert.ok(commandHandler);
		const lastFocusedElements = new WeakMap<Document, HTMLElement>();
		const body = upcastPartial<HTMLElement>({});
		let activeElement: Element = body;
		let selection: Selection | null = null;
		let targetAtCommand: Element | undefined;
		const calls: string[] = [];
		const contentDocument = upcastPartial<Document>({
			body,
			get activeElement() { return activeElement; },
			hasFocus: () => true,
			getSelection: () => selection,
			execCommand: command => {
				targetAtCommand = activeElement;
				calls.push(command);
				return true;
			},
		});
		const textarea = upcastPartial<HTMLElement>({
			isConnected: true,
			ownerDocument: contentDocument,
			focus: () => { activeElement = textarea; calls.push('focus'); },
		});
		lastFocusedElements.set(contentDocument, textarea);
		let execute: ((_event: undefined, command: string) => void) | undefined;
		new Function('hostMessaging', 'getActiveFrame', 'assertIsDefined', 'lastFocusedElements', commandHandler)(
			{ onMessage: (_channel: string, handler: typeof execute) => { execute = handler; } },
			() => ({ contentDocument }),
			<T>(value: T): T => value,
			lastFocusedElements,
		);
		assert.ok(execute);
		execute(undefined, 'paste');
		assert.deepStrictEqual({ calls, correctTarget: targetAtCommand === textarea }, { calls: ['focus', 'paste'], correctTarget: true });

		activeElement = body;
		selection = upcastPartial<Selection>({ rangeCount: 1, isCollapsed: true });
		calls.length = 0;
		execute(undefined, 'copy');
		assert.deepStrictEqual({ calls, correctTarget: targetAtCommand === textarea }, { calls: ['focus', 'copy'], correctTarget: true });

		const input = upcastPartial<HTMLElement>({});
		activeElement = input;
		execute(undefined, 'copy');
		assert.strictEqual(targetAtCommand, input);

		activeElement = body;
		lastFocusedElements.set(contentDocument, upcastPartial<HTMLElement>({ isConnected: false }));
		execute(undefined, 'paste');
		assert.strictEqual(targetAtCommand, body);
	});

	test('coalesces trusted mouse activity, including presses and releases, and captures events in both shell and content windows', () => {
		const compiledDir = FileAccess.asFileUri('vs/workbench/contrib/webview/test/node').fsPath;
		const sourceDir = resolve(compiledDir).replaceAll('\\', '/').replace('/out/vs/workbench/', '/src/vs/workbench/');
		const html = readFileSync(join(sourceDir, '../../browser/pre/index.html'), 'utf8');
		const startMarker = '// #region Mouse activity forwarding';
		const endMarker = '// #endregion Mouse activity forwarding';
		const start = html.indexOf(startMarker);
		const end = html.indexOf(endMarker, start + startMarker.length);
		assert.ok(start !== -1 && end > start, 'Mouse activity forwarding markers must delimit the preload handler');
		const handler = html.slice(start + startMarker.length, end);
		const frames: FrameRequestCallback[] = [];
		const messages: { channel: string; data: WebviewMouseActivity }[] = [];
		const handleMouseActivity: (event: MouseEvent) => void = new Function('window', 'hostMessaging', `${handler}\nreturn handleMouseActivity;`)(
			{ requestAnimationFrame: (callback: FrameRequestCallback) => frames.push(callback) },
			{ postMessage: (channel: string, data: WebviewMouseActivity) => messages.push({ channel, data }) },
		);
		const event = (screenX: number, isTrusted = true, buttons = 1) => upcastPartial<MouseEvent>({
			isTrusted, screenX, screenY: 50, clientX: screenX - 10, clientY: 40,
			button: 0, buttons, altKey: false, ctrlKey: true, metaKey: false, shiftKey: true
		});
		handleMouseActivity(event(100));
		handleMouseActivity(event(101));
		assert.strictEqual(frames.length, 1);
		frames.shift()!(0);
		handleMouseActivity(event(101));
		handleMouseActivity(event(200, false));
		const ignoredFrames = frames.length;
		handleMouseActivity(event(102));
		assert.strictEqual(frames.length, 1);
		frames.shift()!(0);
		// A release without moving.
		handleMouseActivity(event(102, true, 0));
		frames.shift()!(0);
		const capture = (target: string) => ['mousemove', 'mousedown', 'mouseup'].every(type => html.includes(`${target}.addEventListener('${type}', handleMouseActivity, true);`));
		assert.deepStrictEqual({
			ignoredFrames,
			messages,
			shellCapture: capture('window'),
			contentCapture: capture('contentWindow'),
		}, {
			ignoredFrames: 0,
			messages: [[101, 1], [102, 1], [102, 0]].map(([screenX, buttons]) => ({
				channel: 'did-mouse-move',
				data: { screenX, screenY: 50, buttons }
			})),
			shellCapture: true,
			contentCapture: true,
		});
	});

	test('opted-in intrinsic height fits fractional content and native scrollbars without changing other webviews', () => {
		const compiledDir = FileAccess.asFileUri('vs/workbench/contrib/webview/test/node').fsPath;
		const sourceDir = resolve(compiledDir).replaceAll('\\', '/').replace('/out/vs/workbench/', '/src/vs/workbench/');
		const html = readFileSync(join(sourceDir, '../../browser/pre/index.html'), 'utf8');
		const reporter = html.match(/const postSize = \(\) => \{[\s\S]*?\r?\n\t+\};/)?.[0];
		assert.ok(reporter);
		const sizes: { width: number; height: number }[] = [];
		for (const [includeHorizontalScrollbarInContentHeight, clientHeight] of [[false, 184], [true, 184], [false, 200], [true, 200]] as const) {
			new Function('docEl', 'contentWindow', 'options', 'hostMessaging', `${reporter}\npostSize();`)(
				{ offsetWidth: 440, offsetHeight: 200, clientHeight, getBoundingClientRect: () => ({ height: 200.45 }) },
				{ innerHeight: 200 },
				{ includeHorizontalScrollbarInContentHeight },
				{ postMessage: (_channel: string, data: typeof sizes[number]) => sizes.push(data) },
			);
		}
		assert.deepStrictEqual(sizes, [200, 217, 200, 201].map(height => ({ width: 440, height })));
	});

	test('only delegates recognized network permissions while preserving script and browser restrictions', () => {
		const compiledDir = FileAccess.asFileUri('vs/workbench/contrib/webview/test/node').fsPath;
		const sourceDir = resolve(compiledDir).replaceAll('\\', '/').replace('/out/vs/workbench/', '/src/vs/workbench/');
		const html = readFileSync(join(sourceDir, '../../browser/pre/index.html'), 'utf8');
		const allow = html.match(/const allowRules = \[[\s\S]*?newFrame\.setAttribute\('allow',[\s\S]*?\);/)?.[0];
		assert.ok(allow);
		const cases = [
			{ features: [], allowScripts: false, isFirefox: false },
			{ features: ['local-network-access'], allowScripts: false, isFirefox: false },
			{ features: [], allowScripts: true, isFirefox: false },
			{ features: undefined, allowScripts: true, isFirefox: true },
		];
		const policies = cases.map(testCase => {
			let policy: string | undefined;
			new Function('newFrame', 'isFirefox', 'options', allow)(
				{
					featurePolicy: testCase.features ? { features: () => testCase.features } : undefined,
					setAttribute: (_name: string, value: string) => { policy = value; },
				},
				testCase.isFirefox,
				{ allowScripts: testCase.allowScripts },
			);
			return policy;
		});
		assert.deepStrictEqual(policies, [
			'cross-origin-isolated; autoplay;',
			'cross-origin-isolated; autoplay; local-network-access;',
			'cross-origin-isolated; autoplay; clipboard-read; clipboard-write;',
			'cross-origin-isolated; autoplay;',
		]);
	});

	for (const command of ['copy', 'cut', 'paste']) {
		for (const activeRoot of ['body', 'documentElement'] as const) {
			test(`preserves the document selection for ${command} with ${activeRoot} focused`, () => {
				const compiledDir = FileAccess.asFileUri('vs/workbench/contrib/webview/test/node').fsPath;
				const sourceDir = resolve(compiledDir).replaceAll('\\', '/').replace('/out/vs/workbench/', '/src/vs/workbench/');
				const html = readFileSync(join(sourceDir, '../../browser/pre/index.html'), 'utf8');
				const commandHandler = html.match(/hostMessaging\.onMessage\('execCommand',[\s\S]*?\r?\n\t{3}\}\);/)?.[0];
				assert.ok(commandHandler);
				const lastFocusedElements = new WeakMap<Document, HTMLElement>();
				const body = upcastPartial<HTMLElement>({});
				const documentElement = upcastPartial<HTMLElement>({});
				let activeElement: Element = activeRoot === 'body' ? body : documentElement;
				let selectedText = 'Selected webview response';
				const calls: { command: string; selectedText: string }[] = [];
				const contentDocument = upcastPartial<Document>({
					body,
					documentElement,
					get activeElement() { return activeElement; },
					hasFocus: () => true,
					getSelection: () => upcastPartial<Selection>({
						rangeCount: 1,
						isCollapsed: !selectedText,
					}),
					execCommand: command => {
						calls.push({ command, selectedText });
						return true;
					},
				});
				const textarea = upcastPartial<HTMLElement>({
					isConnected: true,
					ownerDocument: contentDocument,
					focus: () => {
						activeElement = textarea;
						selectedText = '';
					},
				});
				lastFocusedElements.set(contentDocument, textarea);
				let execute: ((_event: undefined, command: string) => void) | undefined;
				new Function('hostMessaging', 'getActiveFrame', 'assertIsDefined', 'lastFocusedElements', commandHandler)(
					{ onMessage: (_channel: string, handler: typeof execute) => { execute = handler; } },
					() => ({ contentDocument }),
					<T>(value: T): T => value,
					lastFocusedElements,
				);
				assert.ok(execute);
				execute(undefined, command);

				assert.deepStrictEqual(calls, [{ command, selectedText: 'Selected webview response' }]);
			});
		}
	}

	test('focuses an unfocused content window before native commands, then restores the last editable only without a selection', () => {
		const compiledDir = FileAccess.asFileUri('vs/workbench/contrib/webview/test/node').fsPath;
		const sourceDir = resolve(compiledDir).replaceAll('\\', '/').replace('/out/vs/workbench/', '/src/vs/workbench/');
		const html = readFileSync(join(sourceDir, '../../browser/pre/index.html'), 'utf8');
		const commandHandler = html.match(/hostMessaging\.onMessage\('execCommand',[\s\S]*?\r?\n\t{3}\}\);/)?.[0];
		assert.ok(commandHandler);
		const results = (['copy', 'paste'] as const).map(command => {
			const isCopy = command === 'copy';
			const body = upcastPartial<HTMLElement>({});
			let activeElement: Element = body;
			let hasFocus = false;
			const calls: string[] = [];
			const contentDocument = upcastPartial<Document>({
				body,
				get activeElement() { return activeElement; },
				hasFocus: () => hasFocus,
				// Rendered text is selected for copy; nothing is selected for paste.
				getSelection: () => upcastPartial<Selection>({ rangeCount: 1, isCollapsed: !isCopy }),
				execCommand: command => {
					calls.push(`${command} in ${activeElement === body ? 'body' : 'textarea'} (focused: ${hasFocus})`);
					return hasFocus;
				},
			});
			const textarea = upcastPartial<HTMLElement>({
				isConnected: true,
				ownerDocument: contentDocument,
				focus: () => { activeElement = textarea; calls.push('focus textarea'); },
			});
			const contentWindow = upcastPartial<Window>({
				focus: () => { hasFocus = true; calls.push('focus window'); },
			});
			const lastFocusedElements = new WeakMap<Document, HTMLElement>([[contentDocument, textarea]]);
			let execute: ((_event: undefined, command: string) => void) | undefined;
			new Function('hostMessaging', 'getActiveFrame', 'assertIsDefined', 'lastFocusedElements', commandHandler)(
				{ onMessage: (_channel: string, handler: typeof execute) => { execute = handler; } },
				() => ({ contentDocument, contentWindow }),
				<T>(value: T): T => value,
				lastFocusedElements,
			);
			assert.ok(execute);
			execute(undefined, command);
			execute(undefined, command);
			return calls;
		});

		assert.deepStrictEqual(results, [
			['focus window', 'copy in body (focused: true)', 'copy in body (focused: true)'],
			['focus window', 'focus textarea', 'paste in textarea (focused: true)', 'paste in textarea (focused: true)'],
		]);
	});

	test('leaves edit commands to a frame nested in the content while it has focus', () => {
		const compiledDir = FileAccess.asFileUri('vs/workbench/contrib/webview/test/node').fsPath;
		const sourceDir = resolve(compiledDir).replaceAll('\\', '/').replace('/out/vs/workbench/', '/src/vs/workbench/');
		const html = readFileSync(join(sourceDir, '../../browser/pre/index.html'), 'utf8');
		const commandHandler = html.match(/hostMessaging\.onMessage\('execCommand',[\s\S]*?\r?\n\t{3}\}\);/)?.[0];
		assert.ok(commandHandler);
		// The frame keeps focus within the content after the window loses focus to a host menu.
		const results = [true, false].map(hasFocus => {
			const calls: string[] = [];
			const iframe = upcastPartial<HTMLElement>({ tagName: 'IFRAME' });
			const contentDocument = upcastPartial<Document>({
				body: upcastPartial<HTMLElement>({}),
				activeElement: iframe,
				hasFocus: () => hasFocus,
				getSelection: () => upcastPartial<Selection>({ rangeCount: 0, isCollapsed: true }),
				execCommand: command => {
					calls.push(command);
					return true;
				},
			});
			const contentWindow = upcastPartial<Window>({ focus: () => { calls.push('focus window'); } });
			let execute: ((_event: undefined, command: string) => void) | undefined;
			new Function('hostMessaging', 'getActiveFrame', 'assertIsDefined', 'lastFocusedElements', commandHandler)(
				{ onMessage: (_channel: string, handler: typeof execute) => { execute = handler; } },
				() => ({ contentDocument, contentWindow }),
				<T>(value: T): T => value,
				new WeakMap<Document, HTMLElement>(),
			);
			assert.ok(execute);
			execute(undefined, 'selectAll');
			return calls;
		});

		assert.deepStrictEqual(results, [[], ['focus window', 'selectAll']]);
	});

	test('leaves context menus to the browser on touch-primary web devices, except for a mouse right-click', () => {
		const compiledDir = FileAccess.asFileUri('vs/workbench/contrib/webview/test/node').fsPath;
		const sourceDir = resolve(compiledDir).replaceAll('\\', '/').replace('/out/vs/workbench/', '/src/vs/workbench/');
		const html = readFileSync(join(sourceDir, '../../browser/pre/index.html'), 'utf8');
		const handler = html.match(/contentWindow\.addEventListener\('contextmenu', (?<handler>e => \{[\s\S]*?\r?\n\t{5}\})\);/)?.groups?.handler;
		assert.ok(handler);
		const dispatchContextMenu = (onElectron: boolean, touchOnly: boolean, button: number, defaultPrevented = false) => {
			let posted = false;
			let prevented = false;
			new Function('onElectron', 'touchOnly', 'hostMessaging', `return ${handler};`)(onElectron, { matches: touchOnly }, { postMessage: () => { posted = true; } })(
				{ defaultPrevented, button, clientX: 0, clientY: 0, target: null, preventDefault: () => { prevented = true; } });
			return { posted, prevented };
		};

		assert.deepStrictEqual({
			// A long-press, a selection-handle release and a keyboard menu all report `button: -1`.
			touchDeviceLongPressOrHandleRelease: dispatchContextMenu(false, true, -1),
			touchDevicePrimaryButton: dispatchContextMenu(false, true, 0),
			touchDeviceMiddleButton: dispatchContextMenu(false, true, 1),
			touchDeviceRightClick: dispatchContextMenu(false, true, 2),
			desktopBrowserRightClick: dispatchContextMenu(false, false, 2),
			desktopBrowserKeyboardOrTouch: dispatchContextMenu(false, false, -1),
			electronOnTouchDevice: dispatchContextMenu(true, true, -1),
			handledByContent: dispatchContextMenu(false, false, 2, true),
		}, {
			touchDeviceLongPressOrHandleRelease: { posted: false, prevented: false },
			touchDevicePrimaryButton: { posted: false, prevented: false },
			touchDeviceMiddleButton: { posted: false, prevented: false },
			touchDeviceRightClick: { posted: true, prevented: true },
			desktopBrowserRightClick: { posted: true, prevented: true },
			desktopBrowserKeyboardOrTouch: { posted: true, prevented: true },
			electronOnTouchDevice: { posted: true, prevented: true },
			handledByContent: { posted: false, prevented: false },
		});
	});

	test('forwards wheel ticks alongside pixel deltas unless the frame is scrolling', () => {
		const compiledDir = FileAccess.asFileUri('vs/workbench/contrib/webview/test/node').fsPath;
		const sourceDir = resolve(compiledDir).replaceAll('\\', '/').replace('/out/vs/workbench/', '/src/vs/workbench/');
		const html = readFileSync(join(sourceDir, '../../browser/pre/index.html'), 'utf8');
		const handler = html.match(/const handleWheel = \(event\) => \{[\s\S]*?\r?\n\t{2}\};/)?.[0];
		assert.ok(handler);
		const posted: unknown[] = [];
		const hostMessaging = { postMessage: (channel: string, data: unknown) => posted.push({ channel, data }) };
		const tick = { type: 'wheel', shiftKey: true, altKey: true, deltaMode: 0, deltaX: 0, deltaY: 100, deltaZ: 0, wheelDelta: -120, wheelDeltaX: 0, wheelDeltaY: -120, detail: 0 };
		const handle = new Function('hostMessaging', 'isHandlingScroll', 'event', `${handler}\nhandleWheel(event);`);
		handle(hostMessaging, true, tick);
		assert.deepStrictEqual(posted, []);
		handle(hostMessaging, false, tick);
		assert.deepStrictEqual(posted, [{ channel: 'did-scroll-wheel', data: tick }]);
	});

	test('matches the preload script CSP hash', () => {
		const compiledDir = FileAccess.asFileUri('vs/workbench/contrib/webview/test/node').fsPath;
		const sourceDir = resolve(compiledDir).replaceAll('\\', '/').replace('/out/vs/workbench/', '/src/vs/workbench/');
		const html = readFileSync(join(sourceDir, '../../browser/pre/index.html'), 'utf8');
		const script = html.match(/<script async type="module">([\s\S]*?)<\/script>/)?.[1];
		assert.ok(script);
		const hash = createHash('sha256').update(script.replace(/\r\n/g, '\n')).digest('base64');
		assert.ok(html.includes(`'sha256-${hash}'`));
	});
});

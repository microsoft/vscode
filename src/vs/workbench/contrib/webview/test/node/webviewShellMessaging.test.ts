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

	test('coalesces trusted mouse movement and captures events in both shell and content windows', () => {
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
		const handleMouseMove: (event: MouseEvent) => void = new Function('window', 'hostMessaging', `${handler}\nreturn handleMouseMove;`)(
			{ requestAnimationFrame: (callback: FrameRequestCallback) => frames.push(callback) },
			{ postMessage: (channel: string, data: WebviewMouseActivity) => messages.push({ channel, data }) },
		);
		const event = (screenX: number, isTrusted = true) => upcastPartial<MouseEvent>({
			isTrusted, screenX, screenY: 50, clientX: screenX - 10, clientY: 40,
			button: 0, buttons: 1, altKey: false, ctrlKey: true, metaKey: false, shiftKey: true
		});
		handleMouseMove(event(100));
		handleMouseMove(event(101));
		assert.strictEqual(frames.length, 1);
		frames.shift()!(0);
		handleMouseMove(event(101));
		handleMouseMove(event(200, false));
		const ignoredFrames = frames.length;
		handleMouseMove(event(102));
		assert.strictEqual(frames.length, 1);
		frames.shift()!(0);
		assert.deepStrictEqual({
			ignoredFrames,
			messages,
			shellCapture: html.includes('window.addEventListener(\'mousemove\', handleMouseMove, true);'),
			contentCapture: html.includes('contentWindow.addEventListener(\'mousemove\', handleMouseMove, true);'),
		}, {
			ignoredFrames: 0,
			messages: [101, 102].map(screenX => ({
				channel: 'did-mouse-move',
				data: { screenX, screenY: 50 }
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

	test('keeps the native text-selection menu for touch gestures and the workbench menu for mouse and keyboard', () => {
		const compiledDir = FileAccess.asFileUri('vs/workbench/contrib/webview/test/node').fsPath;
		const sourceDir = resolve(compiledDir).replaceAll('\\', '/').replace('/out/vs/workbench/', '/src/vs/workbench/');
		const html = readFileSync(join(sourceDir, '../../browser/pre/index.html'), 'utf8');
		const keydownHandler = html.match(/const handleInnerKeydown = \(e\) => \{[\s\S]*?\r?\n\t\t\};(?=\r?\n\t\t\/\*\*)/)?.[0];
		assert.ok(keydownHandler);
		const contextmenuHandler = html.match(/contentWindow\.addEventListener\('contextmenu', (e => \{[\s\S]*?\r?\n\t\t\t\t\t\})\);/)?.[1];
		assert.ok(contextmenuHandler);

		const createHarness = () => {
			const messages: { channel: string; data: unknown }[] = [];
			const touchOnly = { matches: true };
			const clock = { now: 100000 };
			const hostMessaging = { postMessage: (channel: string, data: unknown) => { messages.push({ channel, data }); } };
			const { handleInnerKeydown, contextmenuHandler: dispatch } = new Function('isUndoRedo', 'isPrint', 'isFindEvent', 'isSaveEvent', 'isCopyPasteOrCut', 'isCloseTab', 'isNewWindow', 'isHelp', 'isRefresh', 'onElectron', 'forwardKeyEvent', 'hostMessaging', 'touchOnly', 'clock', `
				const Date = { now: () => clock.now };
				let lastKeyboardContextMenuRequest = 0;
				${keydownHandler}
				const contextmenuHandler = ${contextmenuHandler};
				return { handleInnerKeydown, contextmenuHandler };
			`)(() => false, () => false, () => false, () => false, () => false, () => false, () => false, () => false, () => false, false, () => { }, hostMessaging, touchOnly, clock) as {
				handleInnerKeydown: (e: { key: string; shiftKey: boolean; preventDefault: () => void }) => void;
				contextmenuHandler: (e: { defaultPrevented: boolean; pointerType: string; button: number; clientX: number; clientY: number; target: null; preventDefault: () => void }) => void;
			};
			const dispatchContextMenu = (event: { pointerType: string; button: number; defaultPrevented?: boolean }) => {
				let prevented = false;
				messages.length = 0;
				dispatch({ defaultPrevented: event.defaultPrevented ?? false, pointerType: event.pointerType, button: event.button, clientX: 0, clientY: 0, target: null, preventDefault: () => { prevented = true; } });
				return { prevented, posted: messages.some(message => message.channel === 'did-context-menu') };
			};
			const dispatchKeydown = (key: string, shiftKey: boolean) => {
				handleInnerKeydown({ key, shiftKey, preventDefault: () => { } });
			};
			return { touchOnly, clock, dispatchKeydown, dispatchContextMenu };
		};

		// A touch long-press keeps the native menu.
		{
			const harness = createHarness();
			harness.touchOnly.matches = true;
			assert.deepStrictEqual(harness.dispatchContextMenu({ pointerType: 'touch', button: -1 }), { prevented: false, posted: false });
		}
		// A dragged selection-handle release keeps the native menu: it reports
		// `pointerType: 'mouse'` and `button: -1`, so only the media query tells it apart.
		{
			const harness = createHarness();
			harness.touchOnly.matches = true;
			assert.deepStrictEqual(harness.dispatchContextMenu({ pointerType: 'mouse', button: -1 }), { prevented: false, posted: false });
		}
		// A real right-click from a mouse on a touch-primary device shows the workbench menu.
		{
			const harness = createHarness();
			harness.touchOnly.matches = true;
			assert.deepStrictEqual(harness.dispatchContextMenu({ pointerType: 'mouse', button: 2 }), { prevented: true, posted: true });
		}
		// A desktop right-click shows the workbench menu.
		{
			const harness = createHarness();
			harness.touchOnly.matches = false;
			assert.deepStrictEqual(harness.dispatchContextMenu({ pointerType: 'mouse', button: 2 }), { prevented: true, posted: true });
		}
		// A keyboard-invoked menu (Shift+F10, then the ContextMenu key) shows the workbench menu.
		for (const [key, shiftKey] of [['F10', true], ['ContextMenu', false]] as const) {
			const harness = createHarness();
			harness.touchOnly.matches = true;
			harness.dispatchKeydown(key, shiftKey);
			harness.clock.now += 1;
			assert.deepStrictEqual(harness.dispatchContextMenu({ pointerType: 'mouse', button: -1 }), { prevented: true, posted: true });
		}
		// A touch long-press right after a keyboard request still keeps the native menu.
		{
			const harness = createHarness();
			harness.touchOnly.matches = true;
			harness.dispatchKeydown('F10', true);
			harness.clock.now += 1;
			assert.deepStrictEqual(harness.dispatchContextMenu({ pointerType: 'touch', button: -1 }), { prevented: false, posted: false });
		}
		// A handle release that follows that long-press still keeps the native menu:
		// the touch gesture forgets the pending keyboard request instead of
		// leaving it to misclassify the release as keyboard input.
		{
			const harness = createHarness();
			harness.touchOnly.matches = true;
			harness.dispatchKeydown('F10', true);
			harness.clock.now += 500;
			assert.deepStrictEqual(harness.dispatchContextMenu({ pointerType: 'touch', button: -1 }), { prevented: false, posted: false });
			harness.clock.now += 300;
			assert.deepStrictEqual(harness.dispatchContextMenu({ pointerType: 'mouse', button: -1 }), { prevented: false, posted: false });
		}
		// Once the keyboard menu has been served, a handle release that follows keeps the native menu.
		{
			const harness = createHarness();
			harness.touchOnly.matches = true;
			harness.dispatchKeydown('F10', true);
			harness.clock.now += 1;
			assert.deepStrictEqual(harness.dispatchContextMenu({ pointerType: 'mouse', button: -1 }), { prevented: true, posted: true });
			harness.clock.now += 1;
			assert.deepStrictEqual(harness.dispatchContextMenu({ pointerType: 'mouse', button: -1 }), { prevented: false, posted: false });
		}
		// An extension-handled keyboard menu also forgets the pending keyboard
		// request, so a handle release that follows keeps the native menu.
		{
			const harness = createHarness();
			harness.touchOnly.matches = true;
			harness.dispatchKeydown('F10', true);
			harness.clock.now += 1;
			assert.deepStrictEqual(harness.dispatchContextMenu({ pointerType: 'mouse', button: -1, defaultPrevented: true }), { prevented: false, posted: false });
			harness.clock.now += 1;
			assert.deepStrictEqual(harness.dispatchContextMenu({ pointerType: 'mouse', button: -1 }), { prevented: false, posted: false });
		}
		// A keyboard request older than a second no longer keeps the workbench menu for a handle release.
		{
			const harness = createHarness();
			harness.touchOnly.matches = true;
			harness.dispatchKeydown('F10', true);
			harness.clock.now += 5000;
			assert.deepStrictEqual(harness.dispatchContextMenu({ pointerType: 'mouse', button: -1 }), { prevented: false, posted: false });
		}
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

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IDecoration, IDecorationOptions, Terminal } from '@xterm/xterm';
import { deepStrictEqual, ok, strictEqual } from 'assert';
import { importAMDNodeModule } from '../../../../../../amdX.js';
import { timeout } from '../../../../../../base/common/async.js';
import { Color, RGBA } from '../../../../../../base/common/color.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { ImmortalReference, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../../base/common/platform.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IEditorOptions } from '../../../../../../editor/common/config/editorOptions.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IConfigurationChangeEvent } from '../../../../../../platform/configuration/common/configuration.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ITerminalCommand, TerminalCapability } from '../../../../../../platform/terminal/common/capabilities/capabilities.js';
import { CommandDetectionCapability } from '../../../../../../platform/terminal/common/capabilities/commandDetectionCapability.js';
import { PartialCommandDetectionCapability } from '../../../../../../platform/terminal/common/capabilities/partialCommandDetectionCapability.js';
import { TerminalLocation } from '../../../../../../platform/terminal/common/terminal.js';
import { TerminalCapabilityStore } from '../../../../../../platform/terminal/common/capabilities/terminalCapabilityStore.js';
import { IThemeService } from '../../../../../../platform/theme/common/themeService.js';
import { TestColorTheme, TestThemeService } from '../../../../../../platform/theme/test/common/testThemeService.js';
import { MODERN_SIDE_BAR_BACKGROUND, PANEL_BACKGROUND, SIDE_BAR_BACKGROUND } from '../../../../../common/theme.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../../../common/views.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { LayoutSettings } from '../../../../../services/layout/browser/layoutService.js';
import { ILifecycleService } from '../../../../../services/lifecycle/common/lifecycle.js';
import { TerminalInstanceColorProvider } from '../../../browser/terminalInstance.js';
import { XtermTerminal } from '../../../browser/xterm/xtermTerminal.js';
import { ITerminalConfiguration } from '../../../common/terminal.js';
import { registerColors, TERMINAL_BACKGROUND_COLOR, TERMINAL_CURSOR_BACKGROUND_COLOR, TERMINAL_CURSOR_FOREGROUND_COLOR, TERMINAL_FOREGROUND_COLOR, TERMINAL_INACTIVE_SELECTION_BACKGROUND_COLOR, TERMINAL_SELECTION_BACKGROUND_COLOR, TERMINAL_SELECTION_FOREGROUND_COLOR } from '../../../common/terminalColorRegistry.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { TestLifecycleService } from '../../../../../test/common/workbenchTestServices.js';
import { TestViewDescriptorService, TestWebglAddon, TestXtermAddonImporter } from './xtermTestUtils.js';
import { registerEdgeScrollbar } from '../../../../modernUI/browser/edgeScrollbar.js';
import { stub } from 'sinon';
import { registerTestIframe } from '../../../../../../base/test/browser/testWindow.js';

registerColors();

const defaultTerminalConfig: Partial<ITerminalConfiguration> = {
	enableImages: false,
	fontFamily: 'monospace',
	fontRendering: 'inherit',
	fontWeight: 'normal',
	fontWeightBold: 'normal',
	gpuAcceleration: 'off',
	scrollback: 10,
	fastScrollSensitivity: 2,
	mouseWheelScrollSensitivity: 1,
	unicodeVersion: '6',
	shellIntegration: {
		enabled: true,
		decorationsEnabled: 'both'
	}
};

function listenerCount<T>(emitter: Emitter<T>): number {
	return (emitter as unknown as { _size: number })._size ?? 0;
}

suite('XtermTerminal', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let instantiationService: TestInstantiationService;
	let configurationService: TestConfigurationService;
	let themeService: TestThemeService;
	let xterm: XtermTerminal;
	let XTermBaseCtor: typeof Terminal;
	let capabilityStore: TerminalCapabilityStore;
	let onWillShutdown: Emitter<unknown>;
	let lifecycleListenerCountBeforeXterm: number;

	function write(data: string): Promise<void> {
		return new Promise<void>((resolve) => {
			xterm.write(data, resolve);
		});
	}

	setup(async () => {
		configurationService = new TestConfigurationService({
			editor: {
				fastScrollSensitivity: 2,
				mouseWheelScrollSensitivity: 1
			} as Partial<IEditorOptions>,
			files: {},
			terminal: {
				integrated: defaultTerminalConfig
			}
		});

		instantiationService = workbenchInstantiationService({
			configurationService: () => configurationService
		}, store);
		themeService = instantiationService.get(IThemeService) as TestThemeService;
		const lifecycleService = instantiationService.get(ILifecycleService) as TestLifecycleService;
		onWillShutdown = (lifecycleService as unknown as { _onWillShutdown: Emitter<unknown> })._onWillShutdown;
		lifecycleListenerCountBeforeXterm = listenerCount(onWillShutdown);

		XTermBaseCtor = (await importAMDNodeModule<typeof import('@xterm/xterm')>('@xterm/xterm', 'lib/xterm.js')).Terminal;

		capabilityStore = store.add(new TerminalCapabilityStore());
		xterm = store.add(instantiationService.createInstance(XtermTerminal, undefined, XTermBaseCtor, {
			cols: 80,
			rows: 30,
			xtermColorProvider: { getBackgroundColor: () => undefined },
			capabilities: capabilityStore,
			disableShellIntegrationReporting: true,
			xtermAddonImporter: new TestXtermAddonImporter(),
		}, undefined));

		TestWebglAddon.shouldThrow = false;
		TestWebglAddon.isEnabled = false;
		TestWebglAddon.customGlyphOptions.length = 0;
	});

	test('should use fallback dimensions of 80x30', () => {
		strictEqual(xterm.raw.cols, 80);
		strictEqual(xterm.raw.rows, 30);
	});

	suite('ConPTY cursor line reflow', () => {
		setup(() => {
			xterm.raw.options.windowsPty = { backend: 'conpty', buildNumber: 26300 };
			xterm.raw.options.reflowCursorLine = true;
		});

		test('processes a queued cursor query and echo before reflowing the prediction', async () => {
			await write(`PS> $test\x1b[2m${'1'.repeat(200)}\x1b[0m\x1b[1;10H`);
			const reports: string[] = [];
			store.add(xterm.raw.onData(data => reports.push(data)));

			xterm.write('\x1b[6nX');
			xterm.resize(40, 30);
			await write('\x1b[6n');

			deepStrictEqual({
				reports,
				input: xterm.raw.buffer.active.getLine(0)?.translateToString(true, 0, 11)
			}, {
				reports: ['\x1b[1;10R', '\x1b[1;11R'],
				input: 'PS> $testX1'
			});
		});

		test('tracks the end of a command without a prediction, including a pending wrap', async () => {
			const command = `PS> ${'a'.repeat(100)}`;
			await write(command);
			const buffer = xterm.raw.buffer.active;
			xterm.resize(60, 30);
			const narrow = [buffer.cursorX, buffer.cursorY];
			xterm.resize(120, 30);
			const wide = [buffer.cursorX, buffer.cursorY];
			xterm.resize(52, 30);
			await write('X');

			deepStrictEqual({
				narrow,
				wide,
				text: [0, 1, 2].map(i => buffer.getLine(i)?.translateToString(true)).join('')
			}, {
				narrow: [44, 1],
				wide: [104, 0],
				text: `${command}X`
			});
		});

		for (const { length, scrollback, cursorX, retained } of [
			{ length: 250, scrollback: 0, cursorX: 10, retained: 70 },
			{ length: 240, scrollback: 2, cursorX: 20, retained: 100 }
		]) {
			test(`appends to a ${length}-cell command after reflow trims its start with ${scrollback} lines of scrollback`, async () => {
				xterm.raw.options.scrollback = scrollback;
				xterm.resize(80, 4);
				const command = 'a'.repeat(length);
				await write(command);

				xterm.resize(20, 4);
				const buffer = xterm.raw.buffer.active;
				const cursor = [buffer.cursorX, buffer.cursorY];
				await write('X');

				deepStrictEqual({
					cursor,
					scrollback: xterm.raw.options.scrollback,
					text: Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i)?.translateToString(true)).join('')
				}, {
					cursor: [cursorX, 3],
					scrollback,
					text: `${command.slice(-retained)}X`
				});
			});
		}

		test('reports the cursor after the typed prefix when history and an inline prediction both wrap', async () => {
			const prefix = 'PS> $test';
			const prediction = `bug='${'1'.repeat(240)}'`;
			await write(`${prefix}${prediction}\r\n${prefix}\x1b[97;2;3m${prediction}\x1b[0m\x1b[5;10H`);
			const reports: string[] = [];
			store.add(xterm.raw.onData(data => reports.push(data)));

			xterm.resize(40, 30);
			await write('\x1b[6nX');
			xterm.resize(80, 30);
			await write('\x1b[6n');

			deepStrictEqual({
				reports,
				input: xterm.raw.buffer.active.getLine(4)?.translateToString(true, 0, 13)
			}, {
				reports: ['\x1b[8;10R', '\x1b[5;11R'],
				input: 'PS> $testXug='
			});
		});

		test('keeps a prediction at the bottom of the viewport when the prefix wraps at a wide character', async () => {
			const prediction = '1'.repeat(71);
			await write(`\x1b[29;1HPS> $test界\x1b[2m${prediction}\x1b[0m\x1b[29;12H`);
			const buffer = xterm.raw.buffer.active;

			xterm.resize(10, 30);
			const narrow = [buffer.cursorX, buffer.cursorY];
			xterm.resize(80, 30);

			deepStrictEqual({
				narrow,
				wide: [buffer.cursorX, buffer.cursorY],
				text: buffer.getLine(28)!.translateToString(true) + buffer.getLine(29)!.translateToString(true)
			}, {
				narrow: [2, 22],
				wide: [11, 28],
				text: `PS> $test界${prediction}`
			});
		});

		test('preserves the prompt and prediction when widening and reducing rows without scrollback', async () => {
			xterm.raw.options.scrollback = 0;
			xterm.resize(20, 16);
			const prefix = 'PS> $test';
			const prediction = '1'.repeat(250 - prefix.length);
			await write(`${prefix}\x1b[2m${prediction}\x1b[0m\x1b[1;10H`);

			xterm.resize(80, 4);
			const buffer = xterm.raw.buffer.active;
			const cursor = [buffer.cursorX, buffer.cursorY];
			await write('X');

			deepStrictEqual({
				cursor,
				scrollback: xterm.raw.options.scrollback,
				text: Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i)?.translateToString(true)).join('')
			}, {
				cursor: [prefix.length, 0],
				scrollback: 0,
				text: `${prefix}X${prediction.slice(1)}`
			});
		});

		test('keeps the prompt visible when the prediction would overflow a buffer without scrollback', async () => {
			xterm.raw.options.scrollback = 0;
			xterm.resize(80, 4);
			const commandDetection = store.add(instantiationService.createInstance(CommandDetectionCapability, xterm.raw));
			capabilityStore.add(TerminalCapability.CommandDetection, commandDetection);
			commandDetection.handlePromptStart();
			await write('PS> ');
			commandDetection.handleCommandStart();
			await write('$tes');
			await write(`t\x1b[97;2;3m${'1'.repeat(110)}\x1b[0m\x1b[1;10H`);
			xterm.resize(30, 4);
			xterm.resize(8, 4);
			const buffer = xterm.raw.buffer.active;
			const visible = Array.from({ length: 4 }, (_, i) => buffer.getLine(i)?.translateToString(true)).join('');
			await write('X');
			xterm.resize(80, 4);

			deepStrictEqual({
				visible,
				scrollback: xterm.raw.options.scrollback,
				cursor: [buffer.cursorX, buffer.cursorY],
				input: buffer.getLine(buffer.baseY)?.translateToString(true, 0, 10)
			}, {
				visible: `PS> $test${'1'.repeat(23)}`,
				scrollback: 0,
				cursor: [10, 0],
				input: 'PS> $testX'
			});
		});

		test('does not clip wrapped output styled like a prediction', async () => {
			xterm.resize(80, 4);
			const output = '1'.repeat(110);
			await write(`Output: \x1b[97;2;3m${output}\x1b[0m\x1b[1;9H`);
			xterm.resize(24, 4);

			const buffer = xterm.raw.buffer.active;
			strictEqual(Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i)?.translateToString(true)).join(''), `Output: ${output}`);
		});
	});

	for (const buffer of ['normal', 'alternate'] as const) {
		test(`setBufferLineWrapped updates the active ${buffer} buffer`, async () => {
			xterm.raw.resize(5, 3);
			if (buffer === 'alternate') {
				await write('\x1b[?1049h');
			}
			await write('12345678901');
			const before = Array.from({ length: 3 }, (_, lineIndex) => xterm.raw.buffer.active.getLine(lineIndex)?.isWrapped);
			xterm.setBufferLineWrapped(1, false);
			const after = Array.from({ length: 3 }, (_, lineIndex) => xterm.raw.buffer.active.getLine(lineIndex)?.isWrapped);
			deepStrictEqual({
				activeBuffer: xterm.raw.buffer.active.type,
				before,
				after
			}, {
				activeBuffer: buffer,
				before: [false, true, true],
				after: [false, false, true]
			});
		});
	}

	for (const buffer of ['normal', 'alternate'] as const) {
		test(`clearBuffer should ${buffer === 'normal' ? 'clear rich and partial command history including scrollback' : 'preserve normal-buffer command history and decorations when clearing the alternate buffer'}`, async () => {
			class TestTerminal extends XTermBaseCtor {
				override registerDecoration(options: IDecorationOptions): IDecoration | undefined {
					const disposeListeners = new Set<() => unknown>();
					let isDisposed = false;
					return {
						marker: options.marker,
						options,
						get isDisposed() { return isDisposed; },
						dispose: () => {
							isDisposed = true;
							for (const listener of disposeListeners) {
								listener();
							}
							disposeListeners.clear();
						},
						onDispose: (listener: () => unknown) => {
							disposeListeners.add(listener);
							return { dispose: () => disposeListeners.delete(listener) };
						},
						onRender: (listener: (element: HTMLElement) => unknown) => {
							listener(document.createElement('div'));
							return { dispose() { } };
						}
					} as unknown as IDecoration;
				}
			}
			capabilityStore = store.add(new TerminalCapabilityStore());
			xterm = store.add(instantiationService.createInstance(XtermTerminal, undefined, TestTerminal, {
				cols: 80,
				rows: 30,
				xtermColorProvider: { getBackgroundColor: () => undefined },
				capabilities: capabilityStore,
				disableShellIntegrationReporting: true,
				xtermAddonImporter: new TestXtermAddonImporter(),
			}, undefined));
			const commandDetection = store.add(instantiationService.createInstance(CommandDetectionCapability, xterm.raw));
			const onDidExecuteText = store.add(new Emitter<void>());
			const partialCommandDetection = store.add(new PartialCommandDetectionCapability(xterm.raw, onDidExecuteText.event));
			capabilityStore.add(TerminalCapability.CommandDetection, commandDetection);
			capabilityStore.add(TerminalCapability.PartialCommandDetection, partialCommandDetection);

			xterm.raw.registerMarker(0);
			commandDetection.handlePromptStart();
			await write('$ ');
			commandDetection.handleCommandStart();
			await write('echo test');
			commandDetection.handleCommandExecuted();
			await write('\r\noutput\r\n');
			commandDetection.handleCommandFinished(0);

			await write('partial');
			xterm.raw.input('\r');
			await write('\r\n');
			await write('line\r\n'.repeat(xterm.raw.rows));
			commandDetection.handlePromptStart();
			await write('$ ');
			commandDetection.handleCommandStart();

			strictEqual(xterm.raw.buffer.active.baseY > 0, true);
			strictEqual(commandDetection.commands.length, 1);
			strictEqual(partialCommandDetection.commands.length, 1);
			const decorations = (xterm.decorationAddon as unknown as { _decorations: Map<number, unknown> })._decorations;
			const clearedCommandMarkerId = commandDetection.commands[0].marker!.id;
			strictEqual(decorations.has(clearedCommandMarkerId), true);
			const invalidatedCommands: ITerminalCommand[] = [];
			store.add(commandDetection.onCommandInvalidated(commands => invalidatedCommands.push(...commands)));

			const command = commandDetection.commands[0];
			const partialMarker = partialCommandDetection.commands[0];
			const decoration = decorations.get(clearedCommandMarkerId);
			const normalBufferLines = Array.from({ length: xterm.raw.buffer.normal.length }, (_, i) => xterm.raw.buffer.normal.getLine(i)!.translateToString());
			const currentCommandStartMarker = commandDetection.currentCommand.commandStartMarker;
			ok(currentCommandStartMarker);
			if (buffer === 'alternate') {
				await write('\x1b[?1049h');
				await write('alternate output\r\n');
				strictEqual(xterm.raw.buffer.active.type, 'alternate');
			}

			xterm.clearBuffer();

			if (buffer === 'alternate') {
				strictEqual(xterm.raw.buffer.active.cursorY, 0);
				await write('\x1b[?1049l');
				strictEqual(xterm.raw.buffer.active.type, 'normal');
				deepStrictEqual(Array.from({ length: xterm.raw.buffer.normal.length }, (_, i) => xterm.raw.buffer.normal.getLine(i)!.translateToString()), normalBufferLines);
				strictEqual(commandDetection.commands.length, 1);
				strictEqual(commandDetection.commands[0], command);
				strictEqual(partialCommandDetection.commands.length, 1);
				strictEqual(partialCommandDetection.commands[0], partialMarker);
				deepStrictEqual(invalidatedCommands, []);
				strictEqual(command.marker!.isDisposed, false);
				strictEqual(partialMarker.isDisposed, false);
				strictEqual(decorations.get(clearedCommandMarkerId), decoration);
				strictEqual(commandDetection.currentCommand.commandStartMarker, currentCommandStartMarker);
				return;
			}

			deepStrictEqual(commandDetection.commands, []);
			deepStrictEqual(partialCommandDetection.commands, []);
			deepStrictEqual(invalidatedCommands.map(e => e.command), ['echo test']);
			strictEqual(decorations.has(clearedCommandMarkerId), false);
		});
	}

	function createEdgeScrollbarFixture(): { root: HTMLElement; terminalContainer: HTMLElement } {
		const root = document.createElement('div');
		root.className = 'monaco-workbench modern-ui floating-panels';
		root.style.cssText = 'position: fixed; left: 10px; top: 10px; width: 400px; height: 200px;';
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));
		store.add(registerEdgeScrollbar(root));

		const cell = document.createElement('div');
		cell.style.cssText = 'position: relative; width: 100%; height: 100%;';
		root.appendChild(cell);
		const part = document.createElement('div');
		part.className = 'part panel floating-part-outer-right';
		part.style.cssText = 'position: relative; width: calc(100% - 4px); height: 100%; border: 1px solid black;';
		cell.appendChild(part);
		const terminalContainer = document.createElement('div');
		terminalContainer.style.cssText = 'width: 100%; height: 100%;';
		part.appendChild(terminalContainer);
		return { root, terminalContainer };
	}

	test('supports dragging and track clicks from the outer gutter', async () => {
		const { root, terminalContainer } = createEdgeScrollbarFixture();
		xterm.attachToElement(terminalContainer, { enableGpu: false });
		xterm.raw.resize(80, 5);
		await write(Array.from({ length: 60 }, (_, i) => `Line ${i}`).join('\r\n'));
		xterm.raw.scrollToTop();

		const track = xterm.raw.element!.querySelector<HTMLElement>('.xterm-scrollbar.xterm-vertical');
		ok(track);
		const bounds = root.getBoundingClientRect();
		const x = bounds.right - 0.5;
		const y = bounds.top + 10;
		const edgeTarget = document.elementFromPoint(x, y);
		ok(edgeTarget);
		edgeTarget.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: x, clientY: y }));
		await timeout(10);
		const revealed = track.classList.contains('xterm-visible');

		const slider = track.querySelector<HTMLElement>('.xterm-slider');
		ok(slider);
		const thumbY = slider.getBoundingClientRect().bottom - 1;
		const beforeGrab = xterm.raw.buffer.active.viewportY;
		const down = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 1, button: 0, buttons: 1, clientX: x, clientY: thumbY });
		edgeTarget.dispatchEvent(down);
		const afterGrab = xterm.raw.buffer.active.viewportY;
		slider.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', pointerId: 1, button: 0, buttons: 1, clientX: x, clientY: thumbY + 5 }));
		slider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse', pointerId: 1, button: 0, buttons: 0, clientX: x, clientY: thumbY + 5 }));
		const afterDrag = xterm.raw.buffer.active.viewportY;

		const trackY = track.getBoundingClientRect().bottom - 1;
		const trackDown = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 1, button: 0, buttons: 1, clientX: x, clientY: trackY });
		edgeTarget.dispatchEvent(trackDown);
		const paged = xterm.raw.buffer.active.viewportY > afterDrag;
		track.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse', pointerId: 1, button: 0, buttons: 0, clientX: x, clientY: trackY }));

		deepStrictEqual({ revealed, trackClickHandled: trackDown.defaultPrevented, paged, dragHandled: down.defaultPrevented, jumped: afterGrab !== beforeGrab, scrolled: afterDrag > afterGrab }, { revealed: true, trackClickHandled: true, paged: true, dragHandled: true, jumped: false, scrolled: true });
	});

	test('keeps the terminal scrollbar visible when moving from the edge into terminal content', async () => {
		const { root, terminalContainer } = createEdgeScrollbarFixture();
		xterm.attachToElement(terminalContainer, { enableGpu: false });
		xterm.raw.resize(80, 5);
		await write(Array.from({ length: 60 }, (_, i) => `Line ${i}`).join('\r\n'));

		const track = xterm.raw.element!.querySelector<HTMLElement>('.xterm-scrollbar.xterm-vertical');
		ok(track);
		const scrollable = track.parentElement;
		ok(scrollable);
		const bounds = root.getBoundingClientRect();
		const x = bounds.right - 0.5;
		const y = bounds.top + 10;
		const edgeTarget = document.elementFromPoint(x, y);
		ok(edgeTarget);
		edgeTarget.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: x, clientY: y }));
		await timeout(10);
		const overEdge = track.classList.contains('xterm-visible');
		root.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse', clientX: bounds.right + 1, clientY: y }));
		const afterEdgeLeave = track.classList.contains('xterm-invisible');
		edgeTarget.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: x, clientY: y }));
		await timeout(10);

		const contentBounds = scrollable.getBoundingClientRect();
		const contentX = contentBounds.right - 20;
		const contentY = contentBounds.top + 10;
		const contentTarget = document.elementFromPoint(contentX, contentY);
		ok(contentTarget);
		contentTarget.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		contentTarget.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: contentX, clientY: contentY }));
		const overContent = track.classList.contains('xterm-visible');
		scrollable.dispatchEvent(new MouseEvent('mouseleave'));
		const afterLeave = track.classList.contains('xterm-invisible');

		deepStrictEqual({ overEdge, afterEdgeLeave, overContent, afterLeave }, { overEdge: true, afterEdgeLeave: true, overContent: true, afterLeave: true });
	});

	test('does not intercept an empty terminal scrollbar', () => {
		const { root, terminalContainer } = createEdgeScrollbarFixture();
		xterm.attachToElement(terminalContainer, { enableGpu: false });
		xterm.raw.resize(80, 5);

		const bounds = root.getBoundingClientRect();
		const x = bounds.right - 0.5;
		const y = bounds.top + 10;
		const edgeTarget = document.elementFromPoint(x, y);
		ok(edgeTarget);
		const down = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 1, button: 0, buttons: 1, clientX: x, clientY: y });
		edgeTarget.dispatchEvent(down);

		deepStrictEqual(down.defaultPrevented, false);
	});

	suite('fontRendering', () => {
		async function setTerminalConfiguration(configuration: Partial<ITerminalConfiguration>): Promise<void> {
			await configurationService.setUserConfiguration('terminal.integrated', {
				...defaultTerminalConfig,
				...configuration
			});
			configurationService.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
				override affectsConfiguration(section: string): boolean {
					return section.startsWith('terminal.integrated');
				}
			});
		}

		function setFontRendering(fontRendering: ITerminalConfiguration['fontRendering']): Promise<void> {
			return setTerminalConfiguration({ fontRendering });
		}

		function attach(terminal: XtermTerminal = xterm): HTMLElement {
			const container = document.createElement('div');
			document.body.appendChild(container);
			store.add(toDisposable(() => container.remove()));
			terminal.attachToElement(container, { enableGpu: false });
			return container;
		}

		test('inherits the workbench font policy by default', () => {
			attach();
			deepStrictEqual({
				grayscaleClass: xterm.raw.element!.classList.contains('terminal-font-rendering-grayscale'),
				allowTransparency: xterm.raw.options.allowTransparency
			}, {
				grayscaleClass: false,
				allowTransparency: false
			});
		});

		test('applies the configured policy when the terminal is opened', async () => {
			await setFontRendering('grayscale');
			attach();
			deepStrictEqual({
				grayscaleClass: xterm.raw.element!.classList.contains('terminal-font-rendering-grayscale'),
				allowTransparency: xterm.raw.options.allowTransparency
			}, {
				grayscaleClass: isMacintosh,
				allowTransparency: false
			});
		});

		test('restores the inherited policy when the optional setting is unset', async () => {
			await setFontRendering('grayscale');
			attach();
			const initiallyGrayscale = xterm.raw.element!.classList.contains('terminal-font-rendering-grayscale');
			await setFontRendering(undefined);
			deepStrictEqual({
				initiallyGrayscale,
				grayscaleClass: xterm.raw.element!.classList.contains('terminal-font-rendering-grayscale'),
				allowTransparency: xterm.raw.options.allowTransparency
			}, {
				initiallyGrayscale: isMacintosh,
				grayscaleClass: false,
				allowTransparency: false
			});
		});

		test('updates the CSS class and clears glyph bitmaps without changing font options', async () => {
			attach();
			const initialOptions = {
				fontFamily: xterm.raw.options.fontFamily,
				fontSize: xterm.raw.options.fontSize,
				fontWeight: xterm.raw.options.fontWeight,
				theme: xterm.raw.options.theme
			};
			const statesAtRedraw: boolean[] = [];
			const listener = stub(xterm.raw, 'clearTextureAtlas').callsFake(() => {
				statesAtRedraw.push(xterm.raw.element!.classList.contains('terminal-font-rendering-grayscale'));
			});
			store.add(toDisposable(() => listener.restore()));
			await setFontRendering('grayscale');
			await setFontRendering('grayscale');
			await setFontRendering('inherit');
			deepStrictEqual({
				statesAtRedraw,
				allowTransparency: xterm.raw.options.allowTransparency,
				fontFamily: xterm.raw.options.fontFamily,
				fontSize: xterm.raw.options.fontSize,
				fontWeight: xterm.raw.options.fontWeight,
				theme: xterm.raw.options.theme
			}, {
				statesAtRedraw: isMacintosh ? [true, false] : [],
				allowTransparency: false,
				...initialOptions
			});
		});

		test('keeps transparency controlled by images rather than font rendering', async () => {
			const transparencyStates: (boolean | undefined)[] = [];
			for (const enableImages of [false, true]) {
				for (const fontRendering of ['grayscale', 'inherit'] as const) {
					await setTerminalConfiguration({ enableImages, fontRendering });
					transparencyStates.push(xterm.raw.options.allowTransparency);
				}
			}
			deepStrictEqual(transparencyStates, [false, false, true, true]);
		});

		test('applies configuration changes when a detached terminal is updated', async () => {
			const terminal = store.add(instantiationService.createInstance(XtermTerminal, undefined, XTermBaseCtor, {
				cols: 80,
				rows: 30,
				xtermColorProvider: { getBackgroundColor: () => undefined },
				capabilities: store.add(new TerminalCapabilityStore()),
				disableShellIntegrationReporting: true,
				xtermAddonImporter: new TestXtermAddonImporter(),
				detached: true
			}, undefined));
			attach(terminal);
			await setFontRendering('grayscale');
			terminal.updateConfig();
			deepStrictEqual({
				grayscaleClass: terminal.raw.element!.classList.contains('terminal-font-rendering-grayscale'),
				allowTransparency: terminal.raw.options.allowTransparency
			}, {
				grayscaleClass: isMacintosh,
				allowTransparency: false
			});
			await setFontRendering('inherit');
			terminal.updateConfig();
			deepStrictEqual({
				grayscaleClass: terminal.raw.element!.classList.contains('terminal-font-rendering-grayscale'),
				allowTransparency: terminal.raw.options.allowTransparency
			}, {
				grayscaleClass: false,
				allowTransparency: false
			});
		});
	});

	test('detached terminals do not register decoration shutdown listeners', () => {
		const listenerCountAfterRegularXterm = listenerCount(onWillShutdown);
		for (let index = 0; index < 50; index++) {
			const capabilityStore = store.add(new TerminalCapabilityStore());
			store.add(instantiationService.createInstance(XtermTerminal, undefined, XTermBaseCtor, {
				cols: 80,
				rows: 30,
				xtermColorProvider: { getBackgroundColor: () => undefined },
				capabilities: capabilityStore,
				disableShellIntegrationReporting: true,
				xtermAddonImporter: new TestXtermAddonImporter(),
				detached: true,
			}, undefined));
		}

		deepStrictEqual({
			regularXtermListeners: listenerCountAfterRegularXterm - lifecycleListenerCountBeforeXterm,
			detachedXtermListeners: listenerCount(onWillShutdown) - listenerCountAfterRegularXterm,
		}, {
			regularXtermListeners: 1,
			detachedXtermListeners: 0,
		});
	});

	test('keeps a scrollback override when the configuration changes', async () => {
		const detached = store.add(instantiationService.createInstance(XtermTerminal, undefined, XTermBaseCtor, {
			cols: 80,
			rows: 30,
			xtermColorProvider: { getBackgroundColor: () => undefined },
			capabilities: store.add(new TerminalCapabilityStore()),
			disableShellIntegrationReporting: true,
			xtermAddonImporter: new TestXtermAddonImporter(),
			detached: true,
			scrollback: 5000,
		}, undefined));
		const initial = { configured: xterm.raw.options.scrollback, overridden: detached.raw.options.scrollback };
		await configurationService.setUserConfiguration('terminal.integrated', {
			...defaultTerminalConfig,
			scrollback: 20,
		});
		configurationService.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
			override affectsConfiguration(section: string): boolean {
				return section.startsWith('terminal.integrated');
			}
		});
		xterm.updateConfig();
		detached.updateConfig();

		deepStrictEqual({
			initial,
			updated: { configured: xterm.raw.options.scrollback, overridden: detached.raw.options.scrollback },
		}, {
			initial: { configured: 10, overridden: 5000 },
			updated: { configured: 20, overridden: 5000 },
		});
	});

	test('keeps custom glyphs enabled when moved out of an auxiliary window', async () => {
		await configurationService.setUserConfiguration('terminal.integrated', {
			...defaultTerminalConfig,
			gpuAcceleration: 'on',
			customGlyphs: true,
		});
		configurationService.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
			override affectsConfiguration(section: string): boolean {
				return section.startsWith('terminal.integrated');
			}
		});

		const iframe = document.createElement('iframe');
		document.body.appendChild(iframe);
		store.add(toDisposable(() => iframe.remove()));
		store.add(registerTestIframe(iframe));
		const auxiliaryDocument = iframe.contentDocument!;
		const auxiliaryContainer = document.createElement('div');
		auxiliaryDocument.body.appendChild(auxiliaryContainer);
		const createElement = auxiliaryDocument.createElement;
		auxiliaryDocument.createElement = () => {
			throw new Error('Not allowed to create elements in child window JavaScript context.');
		};
		store.add(toDisposable(() => auxiliaryDocument.createElement = createElement));

		xterm.attachToElement(auxiliaryContainer);
		await timeout(0);

		const mainContainer = document.createElement('div');
		document.body.appendChild(mainContainer);
		store.add(toDisposable(() => mainContainer.remove()));
		mainContainer.appendChild(xterm.raw.element!);
		xterm.raw.open(xterm.raw.element!);
		xterm.refresh();
		await timeout(0);

		deepStrictEqual(TestWebglAddon.customGlyphOptions, [true]);
	});

	test('keeps custom glyphs enabled when moved during addon import', async () => {
		await configurationService.setUserConfiguration('terminal.integrated', {
			...defaultTerminalConfig,
			gpuAcceleration: 'on',
			customGlyphs: true,
		});
		configurationService.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
			override affectsConfiguration(section: string): boolean {
				return section.startsWith('terminal.integrated');
			}
		});

		const mainContainer = document.createElement('div');
		document.body.appendChild(mainContainer);
		store.add(toDisposable(() => mainContainer.remove()));
		xterm.attachToElement(mainContainer);

		const iframe = document.createElement('iframe');
		document.body.appendChild(iframe);
		store.add(toDisposable(() => iframe.remove()));
		store.add(registerTestIframe(iframe));
		const auxiliaryDocument = iframe.contentDocument!;
		const auxiliaryContainer = document.createElement('div');
		auxiliaryDocument.body.appendChild(auxiliaryContainer);
		const createElement = auxiliaryDocument.createElement;
		auxiliaryDocument.createElement = () => {
			throw new Error('Not allowed to create elements in child window JavaScript context.');
		};
		store.add(toDisposable(() => auxiliaryDocument.createElement = createElement));

		auxiliaryContainer.appendChild(xterm.raw.element!);
		xterm.raw.open(xterm.raw.element!);
		xterm.refresh();
		await timeout(0);

		deepStrictEqual(TestWebglAddon.customGlyphOptions, [true]);
	});

	test('recreates the WebGL renderer once the terminal shows in another window, whose canvas loses its context', async () => {
		await configurationService.setUserConfiguration('terminal.integrated', { ...defaultTerminalConfig, gpuAcceleration: 'on' });
		configurationService.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
			override affectsConfiguration(section: string): boolean {
				return section.startsWith('terminal.integrated');
			}
		});
		const mainContainer = document.createElement('div');
		document.body.appendChild(mainContainer);
		store.add(toDisposable(() => mainContainer.remove()));
		xterm.attachToElement(mainContainer);
		await timeout(0);
		const created = TestWebglAddon.customGlyphOptions.length;

		const iframe = document.createElement('iframe');
		document.body.appendChild(iframe);
		store.add(toDisposable(() => iframe.remove()));
		store.add(registerTestIframe(iframe));
		const auxiliaryContainer = document.createElement('div');
		iframe.contentDocument!.body.appendChild(auxiliaryContainer);
		auxiliaryContainer.appendChild(xterm.raw.element!);
		xterm.raw.open(xterm.raw.element!);
		xterm.updateGpuRendererWindow();
		await timeout(0);
		const afterMove = TestWebglAddon.customGlyphOptions.length;
		xterm.updateGpuRendererWindow();
		await timeout(0);

		deepStrictEqual({ created, afterMove, inTheSameWindow: TestWebglAddon.customGlyphOptions.length, enabled: TestWebglAddon.isEnabled }, { created: 1, afterMove: 2, inTheSameWindow: 2, enabled: true });
	});

	suite('getContentsAsText', () => {
		test('should return all buffer contents when no markers provided', async () => {
			await write('line 1\r\nline 2\r\nline 3\r\nline 4\r\nline 5');

			const result = xterm.getContentsAsText();
			strictEqual(result.startsWith('line 1\nline 2\nline 3\nline 4\nline 5'), true, 'Should include the content plus empty lines up to buffer length');
			const lines = result.split('\n');
			strictEqual(lines.length, xterm.raw.buffer.active.length, 'Should end with empty lines (total buffer size is 30 rows)');
		});

		test('should return contents from start marker to end', async () => {
			await write('line 1\r\n');
			const startMarker = xterm.raw.registerMarker(0)!;
			await write('line 2\r\nline 3\r\nline 4\r\nline 5');

			const result = xterm.getContentsAsText(startMarker);
			strictEqual(result.startsWith('line 2\nline 3\nline 4\nline 5'), true, 'Should start with line 2 and include empty lines');
		});

		test('should return contents from start to end marker', async () => {
			await write('line 1\r\n');
			const startMarker = xterm.raw.registerMarker(0)!;
			await write('line 2\r\nline 3\r\n');
			const endMarker = xterm.raw.registerMarker(0)!;
			await write('line 4\r\nline 5');

			const result = xterm.getContentsAsText(startMarker, endMarker);
			strictEqual(result, 'line 2\nline 3\nline 4');
		});

		test('should return single line when start and end markers are the same', async () => {
			await write('line 1\r\nline 2\r\n');
			const marker = xterm.raw.registerMarker(0)!;
			await write('line 3\r\nline 4\r\nline 5');

			const result = xterm.getContentsAsText(marker, marker);
			strictEqual(result, 'line 3');
		});

		test('should return empty string when start marker is beyond end marker', async () => {
			await write('line 1\r\n');
			const endMarker = xterm.raw.registerMarker(0)!;
			await write('line 2\r\nline 3\r\n');
			const startMarker = xterm.raw.registerMarker(0)!;
			await write('line 4\r\nline 5');

			const result = xterm.getContentsAsText(startMarker, endMarker);
			strictEqual(result, '');
		});

		test('should handle empty buffer', async () => {
			const result = xterm.getContentsAsText();
			const lines = result.split('\n');
			strictEqual(lines.length, xterm.raw.buffer.active.length, 'Empty terminal should have empty lines equal to buffer length');
			strictEqual(lines.every(line => line === ''), true, 'All lines should be empty');
		});

		test('should handle mixed content with spaces and special characters', async () => {
			await write('hello world\r\n  indented line\r\nline with $pecial chars!@#\r\n\r\nempty line above');

			const result = xterm.getContentsAsText();
			strictEqual(result.startsWith('hello world\n  indented line\nline with $pecial chars!@#\n\nempty line above'), true, 'Should handle spaces and special characters correctly');
		});

		test('should fall back to line 0 when startMarker is disposed (line === -1)', async () => {
			await write('line 1\r\n');
			const disposedMarker = xterm.raw.registerMarker(0)!;
			await write('line 2\r\nline 3\r\nline 4\r\nline 5');

			disposedMarker.dispose();

			const result = xterm.getContentsAsText(disposedMarker);
			// Should return content from line 0 (including line 1) instead of throwing
			ok(result.startsWith('line 1\nline 2\nline 3\nline 4\nline 5'), `Unexpected result: ${result}`);
		});

		test('should throw error when endMarker is disposed (line === -1)', async () => {
			await write('line 1\r\n');
			const startMarker = xterm.raw.registerMarker(0)!;
			await write('line 2\r\n');
			const disposedEndMarker = xterm.raw.registerMarker(0)!;
			await write('line 3\r\nline 4\r\nline 5');

			disposedEndMarker.dispose();

			try {
				xterm.getContentsAsText(startMarker, disposedEndMarker);
				throw new Error('Expected error was not thrown');
			} catch (error: any) {
				strictEqual(error.message, 'Cannot get contents of a disposed endMarker');
			}
		});

		test('should handle markers at buffer boundaries', async () => {
			const startMarker = xterm.raw.registerMarker(0)!;
			await write('line 1\r\nline 2\r\nline 3\r\nline 4\r\n');
			const endMarker = xterm.raw.registerMarker(0)!;
			await write('line 5');

			const result = xterm.getContentsAsText(startMarker, endMarker);
			strictEqual(result, 'line 1\nline 2\nline 3\nline 4\nline 5', 'Should handle markers at buffer boundaries correctly');
		});

		test('should handle terminal escape sequences properly', async () => {
			await write('\x1b[31mred text\x1b[0m\r\n\x1b[32mgreen text\x1b[0m');

			const result = xterm.getContentsAsText();
			strictEqual(result.startsWith('red text\ngreen text'), true, 'ANSI escape sequences should be filtered out, but there will be trailing empty lines');
		});
	});

	suite('getBufferReverseIterator', () => {
		test('should get text properly within scrollback limit', async () => {
			const text = 'line 1\r\nline 2\r\nline 3\r\nline 4\r\nline 5';
			await write(text);

			const result = [...xterm.getBufferReverseIterator()].reverse().join('\r\n');
			strictEqual(text, result, 'Should equal original text');
		});
		test('should get text properly when exceed scrollback limit', async () => {
			// max buffer lines(40) = rows(30) + scrollback(10)
			const text = 'line 1\r\nline 2\r\nline 3\r\nline 4\r\nline 5\r\n'.repeat(8).trim();
			await write(text);
			await write('\r\nline more');

			const result = [...xterm.getBufferReverseIterator()].reverse().join('\r\n');
			const expect = text.slice(8) + '\r\nline more';
			strictEqual(expect, result, 'Should equal original text without line 1');
		});
	});

	suite('theme', () => {
		test('sidebar background follows Modern UI and preserves terminal and other location colors', async () => {
			const viewDescriptorService = new TestViewDescriptorService();
			instantiationService.stub(IViewDescriptorService, viewDescriptorService);
			const target = new ImmortalReference<TerminalLocation | undefined>(TerminalLocation.Panel);
			const provider = instantiationService.createInstance(TerminalInstanceColorProvider, target);
			const theme = new TestColorTheme({
				[PANEL_BACKGROUND]: '#112233',
				[SIDE_BAR_BACKGROUND]: '#101010',
				[MODERN_SIDE_BAR_BACKGROUND]: '#ff000080',
				'editor.background': '#abcdef',
			});
			themeService.setTheme(theme);
			xterm = store.add(instantiationService.createInstance(XtermTerminal, undefined, XTermBaseCtor, {
				cols: 80,
				rows: 30,
				xtermAddonImporter: new TestXtermAddonImporter(),
				xtermColorProvider: provider,
				capabilities: store.add(new TerminalCapabilityStore()),
				disableShellIntegrationReporting: true,
			}, undefined));
			const read = () => xterm.raw.options.theme?.background;
			const panel = read();
			viewDescriptorService.moveTerminalToLocation(ViewContainerLocation.Sidebar);
			xterm.updateTheme();
			const legacy = read();
			await configurationService.setUserConfiguration(LayoutSettings.MODERN_UI, true);
			configurationService.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
				override affectsConfiguration(section: string): boolean {
					return section === LayoutSettings.MODERN_UI;
				}
			});
			const modern = read();
			themeService.setTheme(new TestColorTheme({ [SIDE_BAR_BACKGROUND]: '#101010' }));
			const unset = read();
			themeService.setTheme(theme);
			instantiationService.stub(IWorkbenchEnvironmentService, { isSessionsWindow: true });
			const sessionsProvider = instantiationService.createInstance(TerminalInstanceColorProvider, target);
			const sessions = sessionsProvider.getBackgroundColor(theme)?.toString();
			viewDescriptorService.moveTerminalToLocation(ViewContainerLocation.AuxiliaryBar);
			xterm.updateTheme();
			const auxiliary = read();
			target.object = TerminalLocation.Editor;
			xterm.updateTheme();
			const editor = read();
			target.object = TerminalLocation.Panel;
			themeService.setTheme(new TestColorTheme({ [TERMINAL_BACKGROUND_COLOR]: '#123456', [MODERN_SIDE_BAR_BACKGROUND]: '#ffffff' }));
			const explicitTerminal = read();
			themeService.setTheme(theme);
			await configurationService.setUserConfiguration(LayoutSettings.MODERN_UI, false);
			configurationService.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
				override affectsConfiguration(section: string): boolean {
					return section === LayoutSettings.MODERN_UI;
				}
			});
			deepStrictEqual({ panel, legacy, modern, unset, sessions, auxiliary, editor, explicitTerminal, restored: read() }, {
				panel: '#112233',
				legacy: '#101010',
				modern: '#870707',
				unset: '#101010',
				sessions: '#101010',
				auxiliary: '#870707',
				editor: '#abcdef',
				explicitTerminal: '#123456',
				restored: '#101010',
			});
		});

		test('should apply correct background color based on getBackgroundColor', () => {
			themeService.setTheme(new TestColorTheme({
				[PANEL_BACKGROUND]: '#ff0000',
				[SIDE_BAR_BACKGROUND]: '#00ff00'
			}));
			xterm = store.add(instantiationService.createInstance(XtermTerminal, undefined, XTermBaseCtor, {
				cols: 80,
				rows: 30,
				xtermAddonImporter: new TestXtermAddonImporter(),
				xtermColorProvider: { getBackgroundColor: () => new Color(new RGBA(255, 0, 0)) },
				capabilities: store.add(new TerminalCapabilityStore()),
				disableShellIntegrationReporting: true,
			}, undefined));
			strictEqual(xterm.raw.options.theme?.background, '#ff0000');
		});
		test('should react to and apply theme changes', () => {
			themeService.setTheme(new TestColorTheme({
				[TERMINAL_BACKGROUND_COLOR]: '#000100',
				[TERMINAL_FOREGROUND_COLOR]: '#000200',
				[TERMINAL_CURSOR_FOREGROUND_COLOR]: '#000300',
				[TERMINAL_CURSOR_BACKGROUND_COLOR]: '#000400',
				[TERMINAL_SELECTION_BACKGROUND_COLOR]: '#000500',
				[TERMINAL_INACTIVE_SELECTION_BACKGROUND_COLOR]: '#000600',
				[TERMINAL_SELECTION_FOREGROUND_COLOR]: undefined,
				'terminal.ansiBlack': '#010000',
				'terminal.ansiRed': '#020000',
				'terminal.ansiGreen': '#030000',
				'terminal.ansiYellow': '#040000',
				'terminal.ansiBlue': '#050000',
				'terminal.ansiMagenta': '#060000',
				'terminal.ansiCyan': '#070000',
				'terminal.ansiWhite': '#080000',
				'terminal.ansiBrightBlack': '#090000',
				'terminal.ansiBrightRed': '#100000',
				'terminal.ansiBrightGreen': '#110000',
				'terminal.ansiBrightYellow': '#120000',
				'terminal.ansiBrightBlue': '#130000',
				'terminal.ansiBrightMagenta': '#140000',
				'terminal.ansiBrightCyan': '#150000',
				'terminal.ansiBrightWhite': '#160000',
			}));
			xterm = store.add(instantiationService.createInstance(XtermTerminal, undefined, XTermBaseCtor, {
				cols: 80,
				rows: 30,
				xtermAddonImporter: new TestXtermAddonImporter(),
				xtermColorProvider: { getBackgroundColor: () => undefined },
				capabilities: store.add(new TerminalCapabilityStore()),
				disableShellIntegrationReporting: true
			}, undefined));
			deepStrictEqual(xterm.raw.options.theme, {
				background: undefined,
				foreground: '#000200',
				cursor: '#000300',
				cursorAccent: '#000400',
				selectionBackground: '#000500',
				selectionInactiveBackground: '#000600',
				selectionForeground: undefined,
				overviewRulerBorder: undefined,
				scrollbarSliderActiveBackground: undefined,
				scrollbarSliderBackground: undefined,
				scrollbarSliderHoverBackground: undefined,
				black: '#010000',
				green: '#030000',
				red: '#020000',
				yellow: '#040000',
				blue: '#050000',
				magenta: '#060000',
				cyan: '#070000',
				white: '#080000',
				brightBlack: '#090000',
				brightRed: '#100000',
				brightGreen: '#110000',
				brightYellow: '#120000',
				brightBlue: '#130000',
				brightMagenta: '#140000',
				brightCyan: '#150000',
				brightWhite: '#160000',
			});
			themeService.setTheme(new TestColorTheme({
				[TERMINAL_BACKGROUND_COLOR]: '#00010f',
				[TERMINAL_FOREGROUND_COLOR]: '#00020f',
				[TERMINAL_CURSOR_FOREGROUND_COLOR]: '#00030f',
				[TERMINAL_CURSOR_BACKGROUND_COLOR]: '#00040f',
				[TERMINAL_SELECTION_BACKGROUND_COLOR]: '#00050f',
				[TERMINAL_INACTIVE_SELECTION_BACKGROUND_COLOR]: '#00060f',
				[TERMINAL_SELECTION_FOREGROUND_COLOR]: '#00070f',
				'terminal.ansiBlack': '#01000f',
				'terminal.ansiRed': '#02000f',
				'terminal.ansiGreen': '#03000f',
				'terminal.ansiYellow': '#04000f',
				'terminal.ansiBlue': '#05000f',
				'terminal.ansiMagenta': '#06000f',
				'terminal.ansiCyan': '#07000f',
				'terminal.ansiWhite': '#08000f',
				'terminal.ansiBrightBlack': '#09000f',
				'terminal.ansiBrightRed': '#10000f',
				'terminal.ansiBrightGreen': '#11000f',
				'terminal.ansiBrightYellow': '#12000f',
				'terminal.ansiBrightBlue': '#13000f',
				'terminal.ansiBrightMagenta': '#14000f',
				'terminal.ansiBrightCyan': '#15000f',
				'terminal.ansiBrightWhite': '#16000f',
			}));
			deepStrictEqual(xterm.raw.options.theme, {
				background: undefined,
				foreground: '#00020f',
				cursor: '#00030f',
				cursorAccent: '#00040f',
				selectionBackground: '#00050f',
				selectionInactiveBackground: '#00060f',
				selectionForeground: '#00070f',
				overviewRulerBorder: undefined,
				scrollbarSliderActiveBackground: undefined,
				scrollbarSliderBackground: undefined,
				scrollbarSliderHoverBackground: undefined,
				black: '#01000f',
				green: '#03000f',
				red: '#02000f',
				yellow: '#04000f',
				blue: '#05000f',
				magenta: '#06000f',
				cyan: '#07000f',
				white: '#08000f',
				brightBlack: '#09000f',
				brightRed: '#10000f',
				brightGreen: '#11000f',
				brightYellow: '#12000f',
				brightBlue: '#13000f',
				brightMagenta: '#14000f',
				brightCyan: '#15000f',
				brightWhite: '#16000f',
			});
		});
	});
});

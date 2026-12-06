/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual, strictEqual } from 'assert';
import { equals } from '../../../../../../base/common/arrays.js';
import { isLinux } from '../../../../../../base/common/platform.js';
import { IEditorOptions } from '../../../../../../editor/common/config/editorOptions.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextMenuService } from '../../../../../../platform/contextview/browser/contextMenuService.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import type { IShellLaunchConfig } from '../../../../../../platform/terminal/common/terminal.js';
import { IThemeService } from '../../../../../../platform/theme/common/themeService.js';
import { TestThemeService } from '../../../../../../platform/theme/test/common/testThemeService.js';
import { IViewDescriptorService } from '../../../../../common/views.js';
import { IDetectedLinks, TerminalLinkManager } from '../../browser/terminalLinkManager.js';
import { TerminalCapabilityStore } from '../../../../../../platform/terminal/common/capabilities/terminalCapabilityStore.js';
import { ITerminalConfiguration, ITerminalProcessInfo, ITerminalProcessManager } from '../../../../terminal/common/terminal.js';
import { TestViewDescriptorService } from '../../../../terminal/test/browser/xterm/xtermTestUtils.js';
import { TestProductService, TestStorageService } from '../../../../../test/common/workbenchTestServices.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import type { ILink, Terminal } from '@xterm/xterm';
import { IXtermCore } from '../../../../terminal/browser/xterm-private.js';
import { ITerminalConfigurationService } from '../../../../terminal/browser/terminal.js';
import { TerminalLinkResolver } from '../../browser/terminalLinkResolver.js';
import { importAMDNodeModule } from '../../../../../../amdX.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestXtermLogger } from '../../../../../../platform/terminal/test/common/terminalTestHelpers.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { timeout } from '../../../../../../base/common/async.js';
import { IDisposable } from '../../../../../../base/common/lifecycle.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { IMarkdownString, MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { renderMarkdown } from '../../../../../../base/browser/markdownRenderer.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { ILinkHoverTargetOptions } from '../../../../terminal/browser/widgets/terminalHoverWidget.js';
import { TerminalWidgetManager } from '../../../../terminal/browser/widgets/widgetManager.js';
import { TerminalLink } from '../../browser/terminalLink.js';
import { isMacintosh } from '../../../../../../base/common/platform.js';

const defaultTerminalConfig: Partial<ITerminalConfiguration> = {
	fontFamily: 'monospace',
	fontWeight: 'normal',
	fontWeightBold: 'normal',
	gpuAcceleration: 'off',
	scrollback: 1000,
	fastScrollSensitivity: 2,
	mouseWheelScrollSensitivity: 1,
	unicodeVersion: '11',
	wordSeparators: ' ()[]{}\',"`─‘’“”'
};

class TestLinkManager extends TerminalLinkManager {
	private _links: IDetectedLinks | undefined;
	protected override async _getLinksForType(y: number, type: 'word' | 'url' | 'localFile'): Promise<ILink[] | undefined> {
		switch (type) {
			case 'word':
				return this._links?.wordLinks?.[y] ? [this._links?.wordLinks?.[y]] : undefined;
			case 'url':
				return this._links?.webLinks?.[y] ? [this._links?.webLinks?.[y]] : undefined;
			case 'localFile':
				return this._links?.fileLinks?.[y] ? [this._links?.fileLinks?.[y]] : undefined;
		}
	}
	setLinks(links: IDetectedLinks): void {
		this._links = links;
	}
	getDetectedWords(line: number): Promise<ILink[] | undefined> {
		return super._getLinksForType(line, 'word');
	}
}

suite('TerminalLinkManager', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let instantiationService: TestInstantiationService;
	let configurationService: TestConfigurationService;
	let themeService: TestThemeService;
	let viewDescriptorService: TestViewDescriptorService;
	let xterm: Terminal;
	let linkManager: TestLinkManager;
	let openedUrls: string[];

	setup(async () => {
		configurationService = new TestConfigurationService({
			editor: {
				fastScrollSensitivity: 2,
				mouseWheelScrollSensitivity: 1
			} as Partial<IEditorOptions>,
			terminal: {
				integrated: defaultTerminalConfig
			}
		});
		themeService = new TestThemeService();
		viewDescriptorService = new TestViewDescriptorService();

		instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IContextMenuService, store.add(instantiationService.createInstance(ContextMenuService)));
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.set(IProductService, TestProductService);
		openedUrls = [];
		instantiationService.stub(IOpenerService, { open: async target => { openedUrls.push(target.toString()); return true; } });
		instantiationService.stub(ITerminalConfigurationService, { config: upcastPartial<ITerminalConfiguration>({ allowedLinkSchemes: ['https'] }) });
		instantiationService.stub(IStorageService, store.add(new TestStorageService()));
		instantiationService.stub(IThemeService, themeService);
		instantiationService.stub(IViewDescriptorService, viewDescriptorService);

		const TerminalCtor = (await importAMDNodeModule<typeof import('@xterm/xterm')>('@xterm/xterm', 'lib/xterm.js')).Terminal;
		xterm = store.add(new TerminalCtor({ allowProposedApi: true, cols: 80, rows: 30, logger: TestXtermLogger }));
		linkManager = createLinkManager(upcastPartial<ITerminalProcessManager>({ initialCwd: '', write: async () => { } }), {});
	});

	function createLinkManager(processInfo: ITerminalProcessInfo, shellLaunchConfig: IShellLaunchConfig | undefined): TestLinkManager {
		return store.add(instantiationService.createInstance(TestLinkManager, xterm, processInfo, store.add(new TerminalCapabilityStore()), instantiationService.createInstance(TerminalLinkResolver), shellLaunchConfig));
	}

	(isLinux ? test : test.skip)('only integrated terminals delegate middle-click selection paste to the clipboard contribution', async () => {
		await new Promise<void>(resolve => xterm.write('printed', resolve));
		const middleClick = async (manager: TestLinkManager) => {
			const [word] = (await manager.getDetectedWords(1))!;
			const event = new MouseEvent('mouseup', { button: 1, cancelable: true });
			word.activate(event, word.text);
			return event.defaultPrevented;
		};
		const detached = createLinkManager(upcastPartial<ITerminalProcessInfo>({ initialCwd: '' }), undefined);
		deepStrictEqual([await middleClick(linkManager), await middleClick(detached)], [false, true]);
	});

	(isLinux ? test : test.skip)('Ctrl+middle-click on an OSC 8 link does not also open it', async () => {
		const range = { start: { x: 1, y: 1 }, end: { x: 4, y: 1 } };
		const handler = xterm.options.linkHandler!;
		await handler.activate(new MouseEvent('mouseup', { ctrlKey: true, button: 1 }), 'https://example.com/middle', range);
		await handler.activate(new MouseEvent('mouseup', { ctrlKey: true, button: 0 }), 'https://example.com/left', range);
		deepStrictEqual(openedUrls, ['https://example.com/left']);
	});

	suite('registerExternalLinkProvider', () => {
		test('should not leak disposables if the link manager is already disposed', () => {
			linkManager.externalProvideLinksCb = async () => undefined;
			linkManager.dispose();
			linkManager.externalProvideLinksCb = async () => undefined;
		});
	});

	// eslint-disable-next-line ts-eslint-js/naming-convention
	type TestableLinkManager = { _showHover: (...args: unknown[]) => IDisposable | undefined };

	function overrideXtermEvent<T>(terminal: Terminal, eventName: string, handler: (listener: (e: T) => void) => IDisposable): IDisposable {
		const originalDescriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(terminal), eventName);
		Object.defineProperty(terminal, eventName, { value: handler, configurable: true });
		return {
			dispose: () => {
				if (originalDescriptor) {
					Object.defineProperty(terminal, eventName, originalDescriptor);
				} else {
					delete (terminal as unknown as Record<string, unknown>)[eventName];
				}
			}
		};
	}

	function mockXtermCoreRenderService(): IDisposable {
		interface XtermWithCore extends Terminal { _core: IXtermCore }
		const xtermWithCore = xterm as unknown as XtermWithCore;
		const origRenderService = xtermWithCore._core?._renderService;
		if (!xtermWithCore._core) { (xtermWithCore as XtermWithCore)._core = {} as IXtermCore; }
		xtermWithCore._core._renderService = { dimensions: { css: { cell: { width: 8, height: 16 } } }, _renderer: {} };
		return {
			dispose: () => { xtermWithCore._core._renderService = origRenderService!; }
		};
	}

	suite('OSC 8 hover', () => {
		test('should cancel delayed tooltip when leave happens before hover delay', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			await configurationService.setUserConfiguration('workbench.hover.delay', 10);
			const linkHandler = xterm.options.linkHandler;
			if (!linkHandler?.hover || !linkHandler.leave) {
				throw new Error('Expected linkHandler with hover/leave callbacks');
			}
			let hoverShownCount = 0;
			const testableLinkManager = linkManager as unknown as TestableLinkManager;
			const originalShowHover = testableLinkManager._showHover;
			testableLinkManager._showHover = () => {
				hoverShownCount++;
				return undefined;
			};
			const range: Parameters<typeof linkHandler.hover>[2] = { start: { x: 1, y: 1 }, end: { x: 10, y: 1 } };
			const event = new MouseEvent('mousemove');
			try {
				linkHandler.hover(event, 'http://example.com', range);
				linkHandler.leave(event, 'http://example.com', range);
				await timeout(0);
				strictEqual(hoverShownCount, 0);
			} finally {
				testableLinkManager._showHover = originalShowHover;
			}
		}));

		/**
		 * Triggers the hover callback, flushes the 0ms scheduler, then
		 * fires the given xterm event and asserts the hover was disposed.
		 */
		async function assertHoverDismissedOnEvent(
			overrideEvent: (setFireEvent: (fn: () => void) => void) => IDisposable,
		): Promise<void> {
			await configurationService.setUserConfiguration('workbench.hover.delay', 0);
			const linkHandler = xterm.options.linkHandler;
			if (!linkHandler?.hover) {
				throw new Error('Expected linkHandler with hover callback');
			}
			let hoverDisposed = false;
			const testableLinkManager = linkManager as unknown as TestableLinkManager;
			const originalShowHover = testableLinkManager._showHover;
			testableLinkManager._showHover = () => ({
				dispose: () => { hoverDisposed = true; }
			});
			const renderServiceRestore = mockXtermCoreRenderService();
			const range: Parameters<typeof linkHandler.hover>[2] = { start: { x: 1, y: 1 }, end: { x: 10, y: 1 } };
			let fireEvent: (() => void) | undefined;
			const eventRestore = overrideEvent(fn => { fireEvent = fn; });
			try {
				linkHandler.hover(new MouseEvent('mousemove'), 'http://example.com', range);
				await timeout(0);
				strictEqual(hoverDisposed, false);
				fireEvent?.();
				strictEqual(hoverDisposed, true);
			} finally {
				eventRestore.dispose();
				renderServiceRestore.dispose();
				testableLinkManager._showHover = originalShowHover;
			}
		}

		test('should dismiss shown tooltip on scroll', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			await assertHoverDismissedOnEvent(setFire => {
				return overrideXtermEvent<number>(xterm, 'onScroll', listener => {
					setFire(() => listener(1));
					return { dispose: () => { } };
				});
			});
		}));

		test('should dismiss shown tooltip on render', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			await assertHoverDismissedOnEvent(setFire => {
				return overrideXtermEvent<{ start: number; end: number }>(xterm, 'onRender', listener => {
					setFire(() => listener({ start: 0, end: 5 }));
					return { dispose: () => { } };
				});
			});
		}));

		test('hover links to the exact URL', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			await configurationService.setUserConfiguration('workbench.hover.delay', 0);
			const linkHandler = xterm.options.linkHandler;
			if (!linkHandler?.hover) {
				throw new Error('Expected linkHandler with hover callback');
			}
			const hovers: IMarkdownString[] = [];
			const testableLinkManager = linkManager as unknown as TestableLinkManager;
			const originalShowHover = testableLinkManager._showHover;
			testableLinkManager._showHover = (...args: unknown[]) => {
				hovers.push(args[1] as IMarkdownString);
				return undefined;
			};
			const renderServiceRestore = mockXtermCoreRenderService();
			const range: Parameters<typeof linkHandler.hover>[2] = { start: { x: 1, y: 1 }, end: { x: 10, y: 1 } };
			const urls = ['https://example.com/search?q=a>b', 'https://github.com/a/b#readme', 'https://x.y/foo_bar(1)', 'https://x.y/a\\b'];
			try {
				for (const url of urls) {
					linkHandler.hover(new MouseEvent('mousemove'), url, range);
					await timeout(0);
				}
			} finally {
				renderServiceRestore.dispose();
				testableLinkManager._showHover = originalShowHover;
			}
			const hrefs = hovers.map(hover => {
				const rendered = renderMarkdown(hover);
				const href = rendered.element.querySelector('a')?.dataset.href;
				rendered.dispose();
				return href;
			});
			deepStrictEqual(hrefs, urls);
		}));
	});

	suite('link hover invalidation', () => {
		type ShowHover = (
			targetOptions: ILinkHoverTargetOptions,
			text: MarkdownString,
			actions: undefined,
			linkHandler: (url: string) => void,
			link?: TerminalLink
		) => IDisposable | undefined;

		test('replacing or invalidating a link hover disposes the previous hover and its invalidation listener', () => {
			instantiationService.stub(IHoverService, upcastPartial<IHoverService>({}));

			// Fake widget manager that records disposal of each attached hover and disposes the widget
			const disposedAttached: boolean[] = [];
			linkManager.setWidgetManager(upcastPartial<TerminalWidgetManager>({
				attachWidget: widget => {
					const index = disposedAttached.push(false) - 1;
					return { dispose: () => { disposedAttached[index] = true; widget.dispose(); } };
				}
			}));

			const showHover = (linkManager as unknown as { _showHover: ShowHover })._showHover.bind(linkManager);
			const onInvalidated1 = store.add(new Emitter<void>());
			const onInvalidated2 = store.add(new Emitter<void>());
			const link1 = upcastPartial<TerminalLink>({ onInvalidated: onInvalidated1.event });
			const link2 = upcastPartial<TerminalLink>({ onInvalidated: onInvalidated2.event });
			const targetOptions = upcastPartial<ILinkHoverTargetOptions>({});

			// Showing a second link hover should dispose the first, then invalidating the second disposes it
			showHover(targetOptions, new MarkdownString('hover'), undefined, () => { }, link1);
			showHover(targetOptions, new MarkdownString('hover'), undefined, () => { }, link2);
			onInvalidated2.fire();

			deepStrictEqual(disposedAttached, [true, true]);
		});
	});

	suite('getLinks and open recent link', () => {
		test('should return no links', async () => {
			const links = await linkManager.getLinks();
			equals(links.viewport.webLinks, []);
			equals(links.viewport.wordLinks, []);
			equals(links.viewport.fileLinks, []);
			const webLink = await linkManager.openRecentLink('url');
			strictEqual(webLink, undefined);
			const fileLink = await linkManager.openRecentLink('localFile');
			strictEqual(fileLink, undefined);
		});
		test('should return word links in order', async () => {
			const link1 = {
				range: {
					start: { x: 1, y: 1 }, end: { x: 14, y: 1 }
				},
				text: '1_我是学生.txt',
				activate: () => Promise.resolve('')
			};
			const link2 = {
				range: {
					start: { x: 1, y: 1 }, end: { x: 14, y: 1 }
				},
				text: '2_我是学生.txt',
				activate: () => Promise.resolve('')
			};
			linkManager.setLinks({ wordLinks: [link1, link2] });
			const links = await linkManager.getLinks();
			deepStrictEqual(links.viewport.wordLinks?.[0].text, link2.text);
			deepStrictEqual(links.viewport.wordLinks?.[1].text, link1.text);
			const webLink = await linkManager.openRecentLink('url');
			strictEqual(webLink, undefined);
			const fileLink = await linkManager.openRecentLink('localFile');
			strictEqual(fileLink, undefined);
		});
		test('should return web links in order', async () => {
			const link1 = {
				range: { start: { x: 5, y: 1 }, end: { x: 40, y: 1 } },
				text: 'https://foo.bar/[this is foo site 1]',
				activate: () => Promise.resolve('')
			};
			const link2 = {
				range: { start: { x: 5, y: 2 }, end: { x: 40, y: 2 } },
				text: 'https://foo.bar/[this is foo site 2]',
				activate: () => Promise.resolve('')
			};
			linkManager.setLinks({ webLinks: [link1, link2] });
			const links = await linkManager.getLinks();
			deepStrictEqual(links.viewport.webLinks?.[0].text, link2.text);
			deepStrictEqual(links.viewport.webLinks?.[1].text, link1.text);
			const webLink = await linkManager.openRecentLink('url');
			strictEqual(webLink, link2);
			const fileLink = await linkManager.openRecentLink('localFile');
			strictEqual(fileLink, undefined);
		});
		test('should return file links in order', async () => {
			const link1 = {
				range: { start: { x: 1, y: 1 }, end: { x: 32, y: 1 } },
				text: 'file:///C:/users/test/file_1.txt',
				activate: () => Promise.resolve('')
			};
			const link2 = {
				range: { start: { x: 1, y: 2 }, end: { x: 32, y: 2 } },
				text: 'file:///C:/users/test/file_2.txt',
				activate: () => Promise.resolve('')
			};
			linkManager.setLinks({ fileLinks: [link1, link2] });
			const links = await linkManager.getLinks();
			deepStrictEqual(links.viewport.fileLinks?.[0].text, link2.text);
			deepStrictEqual(links.viewport.fileLinks?.[1].text, link1.text);
			const webLink = await linkManager.openRecentLink('url');
			strictEqual(webLink, undefined);
			linkManager.setLinks({ fileLinks: [link2] });
			const fileLink = await linkManager.openRecentLink('localFile');
			strictEqual(fileLink, link2);
		});
	});

	suite('Link activation event propagation', () => {
		test('OSC 8 activate - should call stopImmediatePropagation when modifier is down', async () => {
			await configurationService.setUserConfiguration('editor', { multiCursorModifier: 'alt' });
			const linkHandler = xterm.options.linkHandler;
			if (!linkHandler?.activate) {
				throw new Error('Expected linkHandler with activate callback');
			}

			let stopImmediatePropagationCalled = false;
			let preventDefaultCalled = false;
			const event = {
				altKey: false,
				ctrlKey: !isMacintosh,
				metaKey: isMacintosh,
				stopImmediatePropagation: () => { stopImmediatePropagationCalled = true; },
				preventDefault: () => { preventDefaultCalled = true; }
			} as any;

			await linkHandler.activate(event, 'http://example.com');
			strictEqual(stopImmediatePropagationCalled, true);
		});

		test('OSC 8 activate - should not call stopImmediatePropagation when modifier is not down', async () => {
			await configurationService.setUserConfiguration('editor', { multiCursorModifier: 'alt' });
			const linkHandler = xterm.options.linkHandler;
			if (!linkHandler?.activate) {
				throw new Error('Expected linkHandler with activate callback');
			}

			let stopImmediatePropagationCalled = false;
			const event = {
				altKey: false,
				ctrlKey: false,
				metaKey: false,
				stopImmediatePropagation: () => { stopImmediatePropagationCalled = true; }
			} as any;

			await linkHandler.activate(event, 'http://example.com');
			strictEqual(stopImmediatePropagationCalled, false);
		});

		test('Detector link activate - should call stopImmediatePropagation when modifier is down', async () => {
			await configurationService.setUserConfiguration('editor', { multiCursorModifier: 'alt' });
			
			const mockDetector = {
				xterm,
				maxLinkLength: 100,
				detect: () => []
			} as any;
			const adapter = (linkManager as any)._setupLinkDetector('test-detector', mockDetector);

			let stopImmediatePropagationCalled = false;
			let preventDefaultCalled = false;
			const event = {
				altKey: false,
				ctrlKey: !isMacintosh,
				metaKey: isMacintosh,
				stopImmediatePropagation: () => { stopImmediatePropagationCalled = true; },
				preventDefault: () => { preventDefaultCalled = true; }
			} as any;

			const mockLink = {
				type: 'url',
				text: 'http://example.com',
				activate: () => {}
			};

			(adapter as any)._onDidActivateLink.fire({ link: mockLink, event });
			strictEqual(preventDefaultCalled, true);
			strictEqual(stopImmediatePropagationCalled, true);
		});

		test('Detector link activate - should not call stopImmediatePropagation when modifier is not down', async () => {
			await configurationService.setUserConfiguration('editor', { multiCursorModifier: 'alt' });

			const mockDetector = {
				xterm,
				maxLinkLength: 100,
				detect: () => []
			} as any;
			const adapter = (linkManager as any)._setupLinkDetector('test-detector', mockDetector);

			let stopImmediatePropagationCalled = false;
			let preventDefaultCalled = false;
			const event = {
				altKey: false,
				ctrlKey: false,
				metaKey: false,
				stopImmediatePropagation: () => { stopImmediatePropagationCalled = true; },
				preventDefault: () => { preventDefaultCalled = true; }
			} as any;

			const mockLink = {
				type: 'url',
				text: 'http://example.com',
				activate: () => {}
			};

			(adapter as any)._onDidActivateLink.fire({ link: mockLink, event });
			strictEqual(preventDefaultCalled, true);
			strictEqual(stopImmediatePropagationCalled, false);
		});
	});
});
function upcastPartial<T>(v: Partial<T>): T {
	return v as T;
}

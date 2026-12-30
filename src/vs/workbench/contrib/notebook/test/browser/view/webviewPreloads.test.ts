/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { timeout } from '../../../../../../base/common/async.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { RenderOutputType } from '../../../browser/notebookBrowser.js';
import { ICodeBlockHighlightRequest, ToWebviewMessage } from '../../../browser/view/renderers/webviewMessages.js';
import { preloadsScriptStr } from '../../../browser/view/renderers/webviewPreloads.js';

interface IPostedWebviewMessage {
	__vscode_notebook_message: boolean;
	type: string;
	codeBlocks?: readonly ICodeBlockHighlightRequest[];
}

interface ITestWebviewWindow extends Window {
	acquireVsCodeApi?: () => {
		getState(): Record<string, unknown>;
		setState(data: Record<string, unknown>): void;
		postMessage(msg: IPostedWebviewMessage): void;
	};
	Date: DateConstructor;
	MessageEvent: typeof MessageEvent;
	WheelEvent: typeof WheelEvent;
}

interface IFakeClock {
	tick(ms: number): void;
}

interface IWebviewHarness {
	readonly doc: Document;
	readonly clock: IFakeClock;
	readonly postedMessages: readonly IPostedWebviewMessage[];
	createOutputCell(cellId: string): HTMLElement;
	createScrollableBox(parent: HTMLElement, id: string, overflowY: string, scrollHeight: number, clientHeight: number, scrollTop: number): HTMLElement;
	dispatchWheel(target: Element, deltaY: number, preventDefault?: boolean): number;
	sendMessage(message: ToWebviewMessage): Promise<void>;
}

function installIframeClock(win: ITestWebviewWindow): IFakeClock {
	let now = 1_000_000;
	let nextId = 1;
	const timers = new Map<number, { callback: () => void; fireAt: number }>();

	win.Date.now = () => now;
	win.setTimeout = ((callback: () => void, delay?: number): number => {
		const id = nextId++;
		timers.set(id, { callback, fireAt: now + Math.max(0, delay ?? 0) });
		return id;
	}) as typeof win.setTimeout;
	win.clearTimeout = ((id?: number): void => {
		if (id !== undefined) {
			timers.delete(id);
		}
	}) as typeof win.clearTimeout;

	return {
		tick(ms: number): void {
			const target = now + ms;
			while (true) {
				let nextEntry: [number, { callback: () => void; fireAt: number }] | undefined;
				for (const entry of timers.entries()) {
					if (entry[1].fireAt <= target && (!nextEntry || entry[1].fireAt < nextEntry[1].fireAt)) {
						nextEntry = entry;
					}
				}
				if (!nextEntry) {
					break;
				}
				const [id, timer] = nextEntry;
				timers.delete(id);
				now = timer.fireAt;
				timer.callback();
			}
			now = target;
		}
	};
}

suite('Notebook Webview Preloads Wheel Scrolling', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	async function setupWebview(): Promise<IWebviewHarness> {
		const postedMessages: IPostedWebviewMessage[] = [];
		const iframe = mainWindow.document.createElement('iframe');
		iframe.style.width = '600px';
		iframe.style.height = '400px';
		mainWindow.document.body.appendChild(iframe);
		disposables.add(toDisposable(() => iframe.remove()));

		assert.ok(iframe.contentWindow, 'Expected test iframe to have a contentWindow');
		const win = iframe.contentWindow as ITestWebviewWindow;
		const doc = win.document;
		doc.open();
		doc.write('<!DOCTYPE html><html><body><div id="container"></div><div id="_defaultColorPalatte"></div></body></html>');
		doc.close();

		let resolveInit!: () => void;
		let rejectInit!: (err: unknown) => void;
		const initialized = new Promise<void>((resolve, reject) => {
			resolveInit = resolve;
			rejectInit = reject;
		});

		const onError = (e: ErrorEvent) => rejectInit(e.error ?? new Error(e.message));
		const onRejection = (e: PromiseRejectionEvent) => rejectInit(e.reason ?? new Error('Unhandled rejection in webview preload'));
		win.addEventListener('error', onError);
		win.addEventListener('unhandledrejection', onRejection);
		disposables.add(toDisposable(() => {
			win.removeEventListener('error', onError);
			win.removeEventListener('unhandledrejection', onRejection);
		}));

		win.acquireVsCodeApi = () => ({
			getState: () => ({}),
			setState: () => { },
			postMessage: (msg: IPostedWebviewMessage) => {
				postedMessages.push(msg);
				if (msg.__vscode_notebook_message && msg.type === 'initialized') {
					resolveInit();
				}
			}
		});

		const clock = installIframeClock(win);

		const script = preloadsScriptStr(
			{ outputNodePadding: 8, outputNodeLeftPadding: 8, tokenizationCss: '' },
			{ dragAndDropEnabled: false },
			{ lineLimit: 30, outputScrolling: false, outputWordWrap: false, linkifyFilePaths: false, minimalError: false },
			[],
			[],
			true,
			'test-nonce'
		);

		const scriptEl = doc.createElement('script');
		scriptEl.textContent = script;
		doc.body.appendChild(scriptEl);

		await initialized;

		return {
			doc,
			clock,
			postedMessages,
			createOutputCell(cellId: string): HTMLElement {
				const container = doc.getElementById('container')!;
				const cell = doc.createElement('div');
				cell.id = cellId;
				cell.className = 'cell_container';
				const outputContainer = doc.createElement('div');
				outputContainer.className = 'output_container';
				const output = doc.createElement('div');
				output.className = 'output';
				outputContainer.appendChild(output);
				cell.appendChild(outputContainer);
				container.appendChild(cell);
				return output;
			},
			createScrollableBox(parent: HTMLElement, id: string, overflowY: string, scrollHeight: number, clientHeight: number, scrollTop: number): HTMLElement {
				const box = doc.createElement('div');
				box.id = id;
				box.style.overflowY = overflowY;
				box.style.height = `${clientHeight}px`;
				Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => scrollHeight });
				Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => clientHeight });
				let currentScrollTop = scrollTop;
				Object.defineProperty(box, 'scrollTop', {
					configurable: true,
					get: () => currentScrollTop,
					set: (v: number) => { currentScrollTop = v; }
				});
				const child = doc.createElement('div');
				child.className = 'inner-child';
				box.appendChild(child);
				parent.appendChild(box);
				return box;
			},
			dispatchWheel(target: Element, deltaY: number, preventDefault = false): number {
				const before = postedMessages.filter(m => m.type === 'did-scroll-wheel').length;
				const event = new win.WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true });
				if (preventDefault) {
					event.preventDefault();
				}
				target.dispatchEvent(event);
				return postedMessages.filter(m => m.type === 'did-scroll-wheel').length - before;
			},
			async sendMessage(message: ToWebviewMessage): Promise<void> {
				win.dispatchEvent(new win.MessageEvent('message', { data: message }));
				await timeout(0);
			}
		};
	}

	test('wheeling over another output clears recent scroll state immediately and never leaks it', async () => {
		const wv = await setupWebview();
		const out1 = wv.createOutputCell('cell-1');
		const out2 = wv.createOutputCell('cell-2');
		const table = wv.createScrollableBox(out1, 'df-a', 'auto', 600, 150, 100);
		const img = wv.doc.createElement('img');
		out2.appendChild(img);

		const initialInner = wv.dispatchWheel(table.firstElementChild!, 50);
		wv.clock.tick(50);
		const onNeighborImage = wv.dispatchWheel(img, 50);

		// Returning to table at its boundary within 300ms forwards immediately because outer scrolling cleared state.
		table.scrollTop = 450;
		wv.clock.tick(50);
		const immediateReturn = wv.dispatchWheel(table.firstElementChild!, 100);

		// Also stays unlocked well past the 300ms timer.
		wv.clock.tick(700);
		const afterTimeout = wv.dispatchWheel(table.firstElementChild!, 100);

		assert.deepStrictEqual(
			{ initialInner, onNeighborImage, immediateReturn, afterTimeout },
			{ initialInner: 0, onNeighborImage: 1, immediateReturn: 1, afterTimeout: 1 }
		);
	});

	test('scrolling a second scrollable output replaces timer ownership without leaking the first', async () => {
		const wv = await setupWebview();
		const out1 = wv.createOutputCell('cell-1');
		const out2 = wv.createOutputCell('cell-2');
		const tableA = wv.createScrollableBox(out1, 'df-a', 'auto', 600, 150, 100);
		const tableB = wv.createScrollableBox(out2, 'df-b', 'auto', 600, 150, 100);

		const scrollA = wv.dispatchWheel(tableA.firstElementChild!, 50);
		wv.clock.tick(200);
		const scrollB = wv.dispatchWheel(tableB.firstElementChild!, 50);

		// Past tableA's original 300ms deadline (t=350ms) but within tableB's 300ms window: tableB stays protected.
		tableB.scrollTop = 450;
		wv.clock.tick(150);
		const tableBProtected = wv.dispatchWheel(tableB.firstElementChild!, 20);

		// After timeout expires, tableA at boundary must not have leaked recent-scroll state.
		wv.clock.tick(700);
		tableA.scrollTop = 450;
		const tableAFreed = wv.dispatchWheel(tableA.firstElementChild!, 100);

		assert.deepStrictEqual(
			{ scrollA, scrollB, tableBProtected, tableAFreed },
			{ scrollA: 0, scrollB: 0, tableBProtected: 0, tableAFreed: 1 }
		);
	});

	test('downward inertia preserves 400ms window, jitter threshold, zero-delta baseline, 50ms tail timeout, and breakout', async () => {
		const wv = await setupWebview();
		const out = wv.createOutputCell('cell-1');
		const box = wv.createScrollableBox(out, 'stream', 'auto', 600, 150, 400);
		const child = box.firstElementChild!;

		const scrollInner = wv.dispatchWheel(child, 30);
		box.scrollTop = 449.5; // fractional subpixel remaining (< 2px)

		// Within 400ms, even a delta increase stays swallowed.
		wv.clock.tick(100);
		const within400First = wv.dispatchWheel(child, 10);
		wv.clock.tick(100);
		const within400Spike = wv.dispatchWheel(child, 30);

		// Past 400ms: decelerating tail with a deltaY === 0 frame (14 -> 0 -> 10) and jitter <= 8 (10 -> 18) stay swallowed.
		wv.clock.tick(250);
		const after400Decel14 = wv.dispatchWheel(child, 14);
		wv.clock.tick(20);
		const after400Zero = wv.dispatchWheel(child, 0);
		wv.clock.tick(20);
		const after400Decel10 = wv.dispatchWheel(child, 10);
		wv.clock.tick(20);
		const after400Jitter18 = wv.dispatchWheel(child, 18);

		// Stronger fresh flick (> 18 + 8) breaks out to the outer notebook.
		wv.clock.tick(20);
		const breakout = wv.dispatchWheel(child, 27);

		// Separate cycle: after 400ms, a 60ms pause expires the shortened 50ms tail timeout.
		box.scrollTop = 400;
		const secondScroll = wv.dispatchWheel(child, 20);
		box.scrollTop = 450;
		wv.clock.tick(250);
		const keepAlive = wv.dispatchWheel(child, 10);
		wv.clock.tick(200); // > 400ms since secondScroll
		const tailEvent = wv.dispatchWheel(child, 5);
		wv.clock.tick(60); // > 50ms tail timeout, < 300ms
		const afterShortTimeout = wv.dispatchWheel(child, 2);

		assert.deepStrictEqual(
			{ scrollInner, within400First, within400Spike, after400Decel14, after400Zero, after400Decel10, after400Jitter18, breakout, secondScroll, keepAlive, tailEvent, afterShortTimeout },
			{ scrollInner: 0, within400First: 0, within400Spike: 0, after400Decel14: 0, after400Zero: 0, after400Decel10: 0, after400Jitter18: 0, breakout: 1, secondScroll: 0, keepAlive: 0, tailEvent: 0, afterShortTimeout: 1 }
		);
	});

	test('upward scrolling handles inner scroll, preserves zero-delta inertia, and breaks out on stronger negative flick', async () => {
		const wv = await setupWebview();
		const out = wv.createOutputCell('cell-1');
		const box = wv.createScrollableBox(out, 'stream-up', 'auto', 600, 150, 100);
		const child = box.firstElementChild!;

		const scrollUpInner = wv.dispatchWheel(child, -30);
		box.scrollTop = 0; // reached top boundary

		wv.clock.tick(250);
		const within400Up = wv.dispatchWheel(child, -14);
		wv.clock.tick(200); // > 400ms since scrollUpInner
		const after400Zero = wv.dispatchWheel(child, 0);
		wv.clock.tick(20);
		const after400Decel = wv.dispatchWheel(child, -10); // decelerating (-14 -> 0 -> -10) stays swallowed
		wv.clock.tick(20);
		const after400Jitter = wv.dispatchWheel(child, -18); // diff -8 (not < -18) stays swallowed
		wv.clock.tick(20);
		const upwardBreakout = wv.dispatchWheel(child, -27); // < -18 - 8 breaks out

		assert.deepStrictEqual(
			{ scrollUpInner, within400Up, after400Zero, after400Decel, after400Jitter, upwardBreakout },
			{ scrollUpInner: 0, within400Up: 0, after400Zero: 0, after400Decel: 0, after400Jitter: 0, upwardBreakout: 1 }
		);
	});

	test('non-scrollable overflow hidden, visible, and clip elements never trap scroll up or scroll down', async () => {
		const wv = await setupWebview();
		const out = wv.createOutputCell('cell-1');
		const hiddenBox = wv.createScrollableBox(out, 'hidden-box', 'hidden', 600, 150, 40);
		const visibleBox = wv.createScrollableBox(out, 'visible-box', 'visible', 600, 150, 40);
		const clipBox = wv.createScrollableBox(out, 'clip-box', 'clip', 600, 150, 40);

		assert.deepStrictEqual(
			{
				hiddenUp: wv.dispatchWheel(hiddenBox.firstElementChild!, -50),
				hiddenDown: wv.dispatchWheel(hiddenBox.firstElementChild!, 50),
				visibleUp: wv.dispatchWheel(visibleBox.firstElementChild!, -50),
				visibleDown: wv.dispatchWheel(visibleBox.firstElementChild!, 50),
				clipUp: wv.dispatchWheel(clipBox.firstElementChild!, -50),
				clipDown: wv.dispatchWheel(clipBox.firstElementChild!, 50),
			},
			{ hiddenUp: 1, hiddenDown: 1, visibleUp: 1, visibleDown: 1, clipUp: 1, clipDown: 1 }
		);
	});

	test('preventDefault wheel events in interactive outputs are not forwarded', async () => {
		const wv = await setupWebview();
		const out = wv.createOutputCell('cell-1');
		const widget = wv.doc.createElement('div');
		out.appendChild(widget);

		assert.strictEqual(wv.dispatchWheel(widget, 50, true), 0);
	});

	test('nested scrollable regions swallow inner inertia before handing off ownership to outer region', async () => {
		const wv = await setupWebview();
		const out = wv.createOutputCell('cell-1');
		const outer = wv.createScrollableBox(out, 'outer-scroll', 'auto', 500, 200, 0);
		const inner = wv.createScrollableBox(outer, 'inner-scroll', 'auto', 400, 100, 250);
		const innerChild = inner.firstElementChild!;
		const outerSibling = outer.firstElementChild!;

		// Scroll inner to bottom -> inner owns recentScroll.
		const innerScroll = wv.dispatchWheel(innerChild, 30);
		inner.scrollTop = 300;

		// At t=100ms, inner swallows inertia even if outer is at its boundary (proving inner, not outer, handled it).
		outer.scrollTop = 300;
		wv.clock.tick(100);
		const innerSwallows = wv.dispatchWheel(innerChild, 20);

		// Restore outer scroll room, wait past 300ms timeout, then wheel on innerChild -> ownership transfers to outer.
		outer.scrollTop = 0;
		wv.clock.tick(300);
		const outerScrolls = wv.dispatchWheel(innerChild, 30);

		// Now move outer to bottom and wheel outerSibling within 100ms -> outer owns recentScroll and swallows it.
		outer.scrollTop = 300;
		wv.clock.tick(100);
		const outerSwallows = wv.dispatchWheel(outerSibling, 20);

		// After outer's 300ms timeout expires, wheel forwards to the notebook.
		wv.clock.tick(300);
		const notebookScrolls = wv.dispatchWheel(innerChild, 30);

		assert.deepStrictEqual(
			{ innerScroll, innerSwallows, outerScrolls, outerSwallows, notebookScrolls },
			{ innerScroll: 0, innerSwallows: 0, outerScrolls: 0, outerSwallows: 0, notebookScrolls: 1 }
		);
	});

	function renderCodeBlock(wv: IWebviewHarness, outputId: string, cellId = 'cell-1'): Promise<void> {
		return wv.sendMessage({
			type: 'html',
			content: { type: RenderOutputType.Html, htmlContent: '<div class="vscode-code-block" data-vscode-code-block-lang="js">code</div>' },
			cellId,
			outputId,
			cellTop: 0,
			outputOffset: 0,
			left: 0,
			requiredPreloads: [],
			createOnIdle: false
		});
	}

	test('a code block is released once it is highlighted', async () => {
		const wv = await setupWebview();
		await renderCodeBlock(wv, 'output-1');
		const codeBlock = wv.doc.querySelector('.vscode-code-block')!;
		const requests = wv.postedMessages.flatMap(message => message.codeBlocks ?? []);
		assert.strictEqual(requests.length, 1);

		await wv.sendMessage({ type: 'tokenizedCodeBlock', codeBlockId: requests[0].id, html: '<span>first</span>' });
		const highlighted = codeBlock.innerHTML;
		await wv.sendMessage({ type: 'tokenizedCodeBlock', codeBlockId: requests[0].id, html: '<span>second</span>' });

		assert.deepStrictEqual(
			{ highlighted, afterSecondReply: codeBlock.innerHTML },
			{ highlighted: '<span>first</span>', afterSecondReply: '<span>first</span>' }
		);
	});

	test('code blocks of cells that render in the same millisecond get their own highlighted text', async () => {
		const wv = await setupWebview();
		await renderCodeBlock(wv, 'output-1');
		await renderCodeBlock(wv, 'output-2');
		const requests = wv.postedMessages.flatMap(message => message.codeBlocks ?? []);

		await wv.sendMessage({ type: 'tokenizedCodeBlock', codeBlockId: requests[0].id, html: '<span>first</span>' });
		await wv.sendMessage({ type: 'tokenizedCodeBlock', codeBlockId: requests[1].id, html: '<span>second</span>' });

		assert.deepStrictEqual(
			Array.from(wv.doc.querySelectorAll('.vscode-code-block'), codeBlock => codeBlock.innerHTML),
			['<span>first</span>', '<span>second</span>']
		);
	});

	test('a hidden code block that waits for its highlighted text is kept when another cell renders', async () => {
		const wv = await setupWebview();
		await renderCodeBlock(wv, 'output-1');
		await wv.sendMessage({ type: 'hideOutput', outputId: 'output-1', cellId: 'cell-1' });
		await renderCodeBlock(wv, 'output-2', 'cell-2');
		const requests = wv.postedMessages.flatMap(message => message.codeBlocks ?? []);

		await wv.sendMessage({ type: 'tokenizedCodeBlock', codeBlockId: requests[0].id, html: '<span>first</span>' });

		assert.deepStrictEqual(
			Array.from(wv.doc.querySelectorAll('.vscode-code-block'), codeBlock => codeBlock.innerHTML),
			['<span>first</span>', 'code']
		);
	});

	test('a removed code block that was never highlighted is released', async () => {
		const wv = await setupWebview();
		await renderCodeBlock(wv, 'output-1');
		const removed = wv.doc.querySelector('.vscode-code-block')!;
		const removedId = wv.postedMessages.flatMap(message => message.codeBlocks ?? [])[0].id;
		removed.remove();
		wv.clock.tick(1);
		await renderCodeBlock(wv, 'output-2');

		await wv.sendMessage({ type: 'tokenizedCodeBlock', codeBlockId: removedId, html: '<span>late</span>' });

		assert.strictEqual(removed.innerHTML, 'code');
	});
});

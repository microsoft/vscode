/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { isSafari } from '../../../../../base/browser/browser.js';
import { DataTransfers } from '../../../../../base/browser/dnd.js';
import { $, addDisposableListener, append, registerWindow } from '../../../../../base/browser/dom.js';
import { Orientation, Sash } from '../../../../../base/browser/ui/sash/sash.js';
import { ensureCodeWindow, mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Action } from '../../../../../base/common/actions.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { errorHandler, setUnexpectedErrorHandler } from '../../../../../base/common/errors.js';
import { Event, setGlobalLeakWarningThreshold } from '../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { FileAccess, Schemas } from '../../../../../base/common/network.js';
import { isElectron, OperatingSystem } from '../../../../../base/common/platform.js';
import { newWriteableStream, WriteableStream } from '../../../../../base/common/stream.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { MenuId } from '../../../../../platform/actions/common/actions.js';
import { CodeDataTransfers } from '../../../../../platform/dnd/browser/dnd.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ExtensionIdentifier } from '../../../../../platform/extensions/common/extensions.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { FileSystemProviderCapabilities, IFileReadStreamOptions, IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IRemoteAgentEnvironment } from '../../../../../platform/remote/common/remoteAgentEnvironment.js';
import { IRemoteAuthorityResolverService } from '../../../../../platform/remote/common/remoteAuthorityResolver.js';
import { ITunnelService } from '../../../../../platform/tunnel/common/tunnel.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { UriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentityService.js';
import { allowWebviewDrop } from '../../../../browser/dnd.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IRemoteAgentConnection, IRemoteAgentService } from '../../../../services/remote/common/remoteAgentService.js';
import { TestFileService } from '../../../../test/common/workbenchTestServices.js';
import { SASH_GRIPPERS_HIDDEN_ATTRIBUTE, SashGrippersController } from '../../../sash/browser/sash.js';
import { WebviewThemeDataProvider } from '../../browser/themeing.js';
import { WebviewElement } from '../../browser/webviewElement.js';
import { IWebviewService, WebviewOptions } from '../../browser/webview.js';
import { WebviewUnattendedRestartParticipant } from '../../browser/webviewUnattendedRestart.js';
import { UnattendedRestartService } from '../../../../services/lifecycle/common/unattendedRestart.js';
import { FromWebviewMessage, ToWebviewMessage } from '../../browser/webviewMessages.js';
import { WebviewWindowDragMonitor } from '../../browser/webviewWindowDragMonitor.js';
import { asWebviewUri, WebviewMouseActivity, webviewMouseActivityEvent, webviewRootResourceAuthority } from '../../common/webview.js';

suite('WebviewElement', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	type WebviewMessage = { [K in keyof ToWebviewMessage]: { channel: K; args: ToWebviewMessage[K] } }[keyof ToWebviewMessage];

	teardown(() => sinon.restore());

	test('enables native fullscreen requests only for a host that delegates them', async () => {
		const standard = await createWebview();
		const delegated = await createWebview(undefined, 'electron', true, mainWindow, undefined, { allowFullscreen: true });
		assert.deepStrictEqual({
			standard: standard.frame.allow.includes('fullscreen'),
			delegated: delegated.frame.allow.includes('fullscreen'),
		}, { standard: false, delegated: true });
	});

	test('restorable retained editors do not block unattended restarts but other retained webviews do', async () => {
		const restorable = await createWebview(undefined, 'browser', true, mainWindow, undefined, { retainContextWhenHidden: true, canRestoreOnRestart: true });
		const retained = await createWebview(undefined, 'browser', true, mainWindow, undefined, { retainContextWhenHidden: true });
		const regular = await createWebview();
		const webviews = new Set([restorable.webview, regular.webview]);
		const service = new UnattendedRestartService(store.add(new NullLogService()));
		store.add(new WebviewUnattendedRestartParticipant(service, upcastPartial<IWebviewService>({ webviews })));
		const results = [await service.canRestartUnattended()];
		webviews.add(retained.webview);
		results.push(await service.canRestartUnattended());
		webviews.delete(retained.webview);
		results.push(await service.canRestartUnattended());
		assert.deepStrictEqual(results, [
			{ blockers: [] },
			{ blockers: ['webview.retainedContext'] },
			{ blockers: [] },
		]);
	});

	async function createWebview(extensionId?: string, platform = 'browser', connect = true, targetWindow = mainWindow, hashParentOrigin?: (parentOrigin: string, defaultHash: () => Promise<string>) => Promise<string>, options: WebviewOptions = {}) {
		let initialized = new DeferredPromise<string>();
		class TestWebviewElement extends WebviewElement {
			public override get element(): HTMLIFrameElement | undefined { return super.element; }

			protected override get platform(): string { return platform; }

			protected override hashParentOrigin(parentOrigin: string): Promise<string> {
				const defaultHash = () => super.hashParentOrigin(parentOrigin);
				return hashParentOrigin ? hashParentOrigin(parentOrigin, defaultHash) : defaultHash();
			}

			protected override webviewContentEndpoint(encodedWebviewOrigin: string): string {
				const origin = `https://${encodedWebviewOrigin}.invalid`;
				initialized.complete(origin);
				return origin;
			}
		}

		const instantiationService = store.add(new TestInstantiationService());
		const configurationService = new TestConfigurationService();
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const errorNotification = sinon.stub();
		const contextMenus: (Parameters<IContextMenuService['showContextMenu']>[0] & { menuId?: MenuId })[] = [];
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IContextMenuService, { onDidHideContextMenu: Event.None, showContextMenu: delegate => { contextMenus.push(delegate); } });
		instantiationService.stub(INotificationService, { error: errorNotification });
		instantiationService.stub(IWorkbenchEnvironmentService, {});
		instantiationService.stub(ILogService, store.add(new NullLogService()));
		instantiationService.stub(IRemoteAuthorityResolverService, {});
		instantiationService.stub(IRemoteAgentService, {
			getConnection: () => null,
			getEnvironment: async () => null,
		});
		instantiationService.stub(ITunnelService, {});
		instantiationService.stub(IAccessibilityService, {
			onDidChangeReducedMotion: Event.None,
			onDidChangeScreenReaderOptimized: Event.None,
			isMotionReduced: () => false,
			isScreenReaderOptimized: () => false,
		});

		const webview = store.add(instantiationService.createInstance(TestWebviewElement, {
			title: 'Test view',
			options,
			contentOptions: {},
			extension: extensionId ? { id: new ExtensionIdentifier(extensionId) } : undefined,
		}, upcastPartial<WebviewThemeDataProvider>({
			onThemeDataChanged: Event.None,
			getWebviewThemeData: () => ({ styles: {}, activeTheme: 'vscode-dark', themeLabel: 'Dark', themeId: 'test' }),
		})));
		const container = document.createElement('div');
		const addListener = sinon.spy(container, 'addEventListener');
		const removeListener = sinon.spy(container, 'removeEventListener');
		targetWindow.document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		assert.ok(webview.element);
		const frame = webview.element;
		const connectedWhenSourceAssigned: boolean[] = [];
		// Capture the shell URL without navigating away from the test document.
		const setSource = sinon.stub(frame, 'setAttribute').withArgs('src', sinon.match.string);
		setSource.callsFake(() => { connectedWhenSourceAssigned.push(frame.isConnected); });
		webview.mountTo(container, targetWindow);
		const origin = await initialized.p;

		const channel = new MessageChannel();
		store.add(toDisposable(() => {
			channel.port1.close();
			channel.port2.close();
		}));
		const createReadyEvent = (port = channel.port1, keyEventToken = 'shell-key-token') => ({
			origin,
			source: frame.contentWindow,
			data: {
				target: container.id,
				channel: 'webview-ready',
				data: { mountId: new URL(setSource.lastCall.args[1]).searchParams.get('mountId'), keyEventToken },
			},
			ports: [port],
		});
		if (connect) {
			targetWindow.dispatchEvent(new MessageEvent('message', createReadyEvent()));
		}
		channel.port2.start();
		return {
			webview, instantiationService, port: channel.port2, errorNotification, contextMenus, frame, container, configurationService, createReadyEvent, setSource, connectedWhenSourceAssigned,
			activeMountListeners: () => addListener.callCount - removeListener.callCount,
			remount: async () => {
				initialized = new DeferredPromise<string>();
				webview.reinitializeAfterDismount();
				await initialized.p;
			},
		};
	}

	const mouseMove: FromWebviewMessage['did-mouse-move'] = {
		screenX: 120, screenY: 80, buttons: 0,
	};

	async function sendWebviewMessage<K extends keyof FromWebviewMessage>(webview: WebviewElement, port: MessagePort, channel: K, data: FromWebviewMessage[K]): Promise<void> {
		const disposables = new DisposableStore();
		try {
			const drained = Event.toPromise(webview.onMessage, disposables);
			port.postMessage({ channel, data });
			port.postMessage({ channel: 'onmessage', data: { message: 'done' } });
			await drained;
		} finally {
			disposables.dispose();
		}
	}

	async function sendMouseMove(webview: WebviewElement, port: MessagePort, event = mouseMove): Promise<void> {
		await sendWebviewMessage(webview, port, 'did-mouse-move', event);
	}

	test('adds host-owned context actions only to the opted-in webview and retains the standard menu', async () => {
		const action = store.add(new Action('test.preview', 'Preview'));
		const customized = await createWebview(undefined, 'browser', true, mainWindow, undefined, { getContextMenuActions: () => [action] });
		const ordinary = await createWebview();
		const result = [];
		for (const { webview, port, contextMenus } of [customized, ordinary]) {
			webview.setContextKeyService(store.add(new MockContextKeyService()));
			await sendWebviewMessage(webview, port, 'did-context-menu', { clientX: 20, clientY: 30, context: {} });
			const menu = contextMenus[0];
			result.push({
				menuId: menu.menuId,
				actions: menu.getActions?.().map(action => action.id),
			});
		}
		assert.deepStrictEqual(result, [
			{ menuId: MenuId.WebviewContext, actions: ['test.preview'] },
			{ menuId: MenuId.WebviewContext, actions: undefined },
		]);
	});

	test('only retains webview focus while a context menu is open, including overlapping menus', async () => {
		const { webview, port, contextMenus } = await createWebview();
		webview.setContextKeyService(store.add(new MockContextKeyService()));
		const visibility: (boolean | 'still open')[] = [];
		const drained = new DeferredPromise<void>();
		store.add(addDisposableListener(port, 'message', (event: MessageEvent<WebviewMessage>) => {
			const message = event.data;
			if (message.channel === 'set-context-menu-visible') {
				visibility.push(message.args.visible);
			} else if (message.channel === 'message' && message.args.message === 'still open') {
				visibility.push('still open');
			} else if (message.channel === 'message' && message.args.message === 'done') {
				drained.complete();
			}
		}));

		await sendWebviewMessage(webview, port, 'did-context-menu', { clientX: 20, clientY: 30, context: { preventDefaultContextMenuItems: true } });
		await sendWebviewMessage(webview, port, 'did-context-menu', { clientX: 20, clientY: 30, context: {} });
		contextMenus[1].onShow?.();
		await sendWebviewMessage(webview, port, 'did-context-menu', { clientX: 40, clientY: 50, context: {} });
		contextMenus[2].onShow?.();
		contextMenus[1].onHide?.(true);
		await webview.postMessage('still open');
		contextMenus[2].onHide?.(true);
		await webview.postMessage('done');
		await drained.p;

		assert.deepStrictEqual(visibility, [true, 'still open', false]);
	});

	const treeType = 'application/vnd.code.tree.example';

	async function createDragHost() {
		const { webview, frame, container, port, remount } = await createWebview(undefined, 'electron');
		const dataTransfer = new DataTransfer();
		Object.defineProperty(dataTransfer, 'dropEffect', { value: 'none', writable: true });
		const drag = (types: string[], init?: DragEventInit) => {
			for (const type of types) {
				container.dispatchEvent(new DragEvent(type, { view: mainWindow, dataTransfer, shiftKey: true, bubbles: true, cancelable: true, ...init }));
			}
		};
		const registerSource = (tree?: Parameters<typeof allowWebviewDrop>[1]) => store.add(addDisposableListener(container, 'dragstart', e => allowWebviewDrop(e, tree)));
		const messages: ToWebviewMessage['drag'][] = [];
		const listeners = store.add(new DisposableStore());
		const onMessage = Event.fromDOMEventEmitter(port, 'message', (e: MessageEvent<WebviewMessage>) => e.data);
		listeners.add(onMessage(message => {
			if (message.channel === 'drag') {
				messages.push(message.args);
			}
		}));
		const lastDragId = async () => {
			const drained = Event.toPromise(Event.filter(onMessage, m => m.channel === 'message'), listeners);
			await webview.postMessage('done');
			await drained;
			return messages.at(-1)!.id;
		};
		const reply = (channel: 'did-drag-over' | 'did-drop', id: number, accepted: boolean) => sendWebviewMessage(webview, port, channel, { id, accepted });
		return { webview, frame, remount, dataTransfer, drag, registerSource, messages, lastDragId, reply };
	}

	(isElectron ? test : test.skip)('only forwards opted-in same-window Shift drags and reads public data only on drop', async () => {
		const { webview, frame, dataTransfer, drag, registerSource, messages, lastDragId, reply } = await createDragHost();
		dataTransfer.setData(DataTransfers.INTERNAL_URI_LIST, 'file:///a\r\nfile:///b');
		dataTransfer.setData('text/plain', 'a, b');
		dataTransfer.setData(CodeDataTransfers.EDITORS, 'private');
		dataTransfer.setData(CodeDataTransfers.MARKERS, 'diagnostics');
		const source = registerSource();
		drag(['dragstart']);
		// A tab can be activated while a drag is in progress.
		store.add(new WebviewWindowDragMonitor(mainWindow, () => webview));
		drag(['drag']);
		const duringDrag = frame.style.pointerEvents;
		drag(['dragover'], { shiftKey: false });
		drag(['dragover']);
		drag(['dragover'], { shiftKey: false });
		drag(['dragover', 'drop', 'dragend']);
		source.dispose();

		// Identical MIME types from a different window or a different workbench source are not opted in.
		allowWebviewDrop(new DragEvent('dragstart', { view: frame.contentWindow, dataTransfer }));
		drag(['dragover', 'drop']);
		drag(['dragstart', 'drag']);
		const otherDrag = frame.style.pointerEvents;
		drag(['dragover', 'drop', 'dragend']);

		dataTransfer.clearData();
		dataTransfer.setData(treeType, 'private tree handles');
		dataTransfer.setData('application/x-example', 'private tree data');
		const outcomes: boolean[] = [];
		registerSource({ mimeType: treeType, dragMimeTypes: ['application/x-example'], onDrop: async result => { outcomes.push(await result); } });
		drag(['dragstart', 'drop', 'dragover', 'drop', 'drop', 'dragend']);

		const id = await lastDragId();
		assert.deepStrictEqual(messages.filter(m => m.confirmDrop).map(m => m.id), [id]);
		await reply('did-drop', id - 1, true);
		assert.deepStrictEqual(outcomes, []);
		await reply('did-drop', id, false);
		const types = [['text/uri-list', ''], ['text/plain', '']];
		assert.deepStrictEqual({ duringDrag, otherDrag, afterDrag: frame.style.pointerEvents, outcomes, messages: messages.map(m => [m.type, m.items]) }, {
			duringDrag: 'none', otherDrag: 'auto', afterDrag: 'auto', outcomes: [false],
			messages: [
				['dragover', types],
				['dragleave', types],
				['dragover', types],
				['drop', [['text/uri-list', 'file:///a\r\nfile:///b'], ['text/plain', 'a, b']]],
				['dragover', [[treeType, ''], ['application/x-example', '']]],
				['drop', [[treeType, ''], ['application/x-example', '']]],
			],
		});
	});

	(isElectron ? test : test.skip)('only the latest hover can reject a tree drop and remount cancels an unconfirmed drop', async () => {
		const { dataTransfer, drag, registerSource, lastDragId, reply, remount } = await createDragHost();
		const results: Promise<boolean>[] = [];
		dataTransfer.setData(treeType, '');
		dataTransfer.setData(DataTransfers.INTERNAL_URI_LIST, 'file:///a');
		const getData = sinon.spy(dataTransfer, 'getData');
		registerSource({ mimeType: treeType, onDrop: result => results.push(result) });
		drag(['dragstart', 'dragover']);
		const first = await lastDragId();
		await reply('did-drag-over', first, false);
		drag(['drop']);
		const rejected = dataTransfer.dropEffect;
		drag(['dragend']);
		const reads = getData.callCount;

		drag(['dragstart', 'dragover']);
		const second = await lastDragId();
		await reply('did-drag-over', second, false);
		// Move to an accepting target and drop before its feedback arrives.
		drag(['dragover'], { clientX: 50 });
		const cursor = dataTransfer.dropEffect;
		await reply('did-drag-over', second, false);
		await reply('did-drag-over', first, false);
		drag(['drop', 'dragend'], { clientX: 50 });
		await remount();
		assert.deepStrictEqual({ rejected, reads, cursor, nextReads: getData.callCount, results: await Promise.all(results) }, {
			rejected: 'none', reads: 0, cursor: 'copy', nextReads: 1, results: [false, false],
		});
	});

	async function createDragRelay() {
		const response = await fetch(FileAccess.asBrowserUri('vs/workbench/contrib/webview/browser/pre/index.html').toString(true));
		assert.ok(response.ok);
		const handler = (await response.text()).match(/let dragTarget = null;[\s\S]*?\r?\n\t{3}\}\);/)?.[0];
		assert.ok(handler);

		const drops: string[] = [];
		const feedback: boolean[] = [];
		const outcomes: boolean[] = [];
		const createFrame = () => {
			const frame = document.body.appendChild(document.createElement('iframe'));
			store.add(toDisposable(() => frame.remove()));
			const doc = frame.contentDocument!;
			const root = doc.body.attachShadow({ mode: 'open' });
			const target = root.appendChild(doc.createElement('div'));
			target.style.height = '100px';
			store.add(addDisposableListener(target, 'drop', e => drops.push(e.dataTransfer!.getData('text/uri-list'))));
			return { frame, target };
		};
		let active = createFrame();
		let receive: ((_event: undefined, data: ToWebviewMessage['drag']) => void) | undefined;
		new Function('hostMessaging', 'getActiveFrame', handler)(
			{
				onMessage: (_channel: string, callback: typeof receive) => { receive = callback; },
				postMessage: (channel: string, data: FromWebviewMessage['did-drag-over']) => (channel === 'did-drop' ? outcomes : feedback).push(data.accepted),
			},
			() => active.frame,
		);
		assert.ok(receive);
		let id = 0;
		const send = (type: ToWebviewMessage['drag']['type'], value = '', confirmDrop = type === 'drop') => receive!(undefined, {
			id: type === 'dragover' ? ++id : id, type, confirmDrop, clientX: 15, clientY: 15, shiftKey: true, altKey: false, ctrlKey: false, metaKey: false,
			effectAllowed: 'copyMove', items: [['text/uri-list', value]],
		});
		return { send, drops, feedback, outcomes, target: active.target, replaceFrame: () => { active = createFrame(); } };
	}

	(isElectron ? test : test.skip)('the preload supports drop-only shadow targets but not a replacement document', async () => {
		const { send, drops, outcomes, replaceFrame } = await createDragRelay();
		send('dragover');
		replaceFrame();
		send('drop', 'file:///stale');
		send('dragover');
		send('drop', 'file:///current');
		send('dragover');
		send('drop', 'file:///explorer', false);
		assert.deepStrictEqual({ drops, outcomes }, { drops: ['file:///current', 'file:///explorer'], outcomes: [false, true] });
	});

	(isElectron ? test : test.skip)('the latest dragover can reject a drop without affecting subsequent drags', async () => {
		const { send, drops, feedback, outcomes, target } = await createDragRelay();
		const effects: string[] = [];
		let reject = false;
		store.add(addDisposableListener(target, 'dragover', e => {
			e.preventDefault();
			e.dataTransfer!.dropEffect = reject ? 'none' : 'move';
		}));
		store.add(addDisposableListener(target, 'drop', e => effects.push(e.dataTransfer!.effectAllowed, e.dataTransfer!.dropEffect)));
		store.add(addDisposableListener(target, 'dragleave', e => effects.push(`leave:${e.dataTransfer!.getData('text/uri-list')}`)));
		send('dragover');
		reject = true;
		send('dragover');
		send('dragover');
		send('drop', 'file:///rejected');
		reject = false;
		send('dragover');
		send('dragleave');
		send('drop', 'file:///cancelled');
		send('dragover');
		send('drop', 'file:///accepted');
		assert.deepStrictEqual({ drops, effects, feedback, outcomes }, {
			drops: ['file:///accepted'], effects: ['leave:', 'leave:', 'copyMove', 'move'], feedback: [true, false, false, true, true], outcomes: [false, false, true],
		});
	});

	(isElectron ? test : test.skip)('the preload rechecks an overlay appearing after dragover without exposing values', async () => {
		const { send, drops, outcomes, target } = await createDragRelay();
		const hovers: string[] = [];
		for (const reject of [true, false]) {
			send('dragover');
			const overlay = target.appendChild(target.ownerDocument.createElement('div'));
			overlay.style.height = '100%';
			store.add(addDisposableListener(overlay, 'dragover', e => {
				hovers.push(e.dataTransfer!.getData('text/uri-list'));
				if (reject) {
					e.dataTransfer!.dropEffect = 'none';
				}
			}));
			send('drop', reject ? 'file:///rejected' : 'file:///accepted');
			overlay.remove();
		}
		assert.deepStrictEqual({ hovers, drops, outcomes }, { hovers: ['', ''], drops: ['file:///accepted'], outcomes: [false, true] });
	});

	test('assigns the isolated shell URL before attaching or remounting its iframe', async () => {
		const { frame, container, connectedWhenSourceAssigned, remount } = await createWebview();
		await remount();
		assert.deepStrictEqual({
			connectedWhenSourceAssigned,
			parent: frame.parentElement === container,
			sandbox: [...frame.sandbox],
		}, {
			connectedWhenSourceAssigned: [false, false],
			parent: true,
			sandbox: ['allow-scripts', 'allow-same-origin', 'allow-forms', 'allow-pointer-lock', 'allow-downloads'],
		});
	});

	test('a remount before the previous remount attaches the iframe still attaches it to its container', async () => {
		const { webview, frame, container, remount, activeMountListeners } = await createWebview();
		webview.reinitializeAfterDismount();
		await remount();
		assert.deepStrictEqual({ parent: frame.parentElement === container, listeners: activeMountListeners() }, { parent: true, listeners: 4 });
	});

	test('hands focus from the mount container to the ready webview only in the foreground', async () => {
		const { webview, container, frame, createReadyEvent } = await createWebview(undefined, 'browser', false);
		webview.focus();
		const heldFocus = document.activeElement === container;
		// Browser tests run in a focused page; the Electron runner can have a background window.
		const expectedFocus = document.hasFocus() ? frame : container;
		mainWindow.dispatchEvent(new MessageEvent('message', createReadyEvent()));
		assert.deepStrictEqual({ heldFocus, keptWindowFocus: document.activeElement === expectedFocus }, { heldFocus: true, keptWindowFocus: true });
	});

	test('a webview becoming ready does not take focus back from a newer input', async () => {
		const { webview, container, createReadyEvent } = await createWebview(undefined, 'browser', false);
		const input = append(document.body, $<HTMLInputElement>('input'));
		store.add(toDisposable(() => input.remove()));

		webview.focus();
		const heldFocus = document.activeElement === container;
		input.focus();
		mainWindow.dispatchEvent(new MessageEvent('message', createReadyEvent()));
		assert.deepStrictEqual([heldFocus, document.activeElement === input], [true, true]);
	});

	test('repeated remounts replace their DOM listeners and disposal releases them', async () => {
		const { webview, remount, activeMountListeners } = await createWebview();
		const counts = [activeMountListeners()];
		for (let index = 0; index < 8; index++) {
			await remount();
			counts.push(activeMountListeners());
		}
		webview.dispose();
		assert.deepStrictEqual({ counts, disposed: activeMountListeners() }, { counts: Array(9).fill(4), disposed: 0 });
	});

	test('reports webview activity without synthesizing mouse input', async () => {
		const { webview, port } = await createWebview();
		const activities: WebviewMouseActivity[] = [];
		let mouseInputEvents = 0;
		store.add(addDisposableListener(mainWindow, webviewMouseActivityEvent, (event: CustomEvent<WebviewMouseActivity>) => {
			activities.push(event.detail);
		}));
		store.add(addDisposableListener(mainWindow, 'mousemove', () => mouseInputEvents++));
		await sendMouseMove(webview, port);
		assert.deepStrictEqual({ activities, mouseInputEvents }, { activities: [mouseMove], mouseInputEvents: 0 });
	});

	for (const autoHideGrippers of [false, true]) {
		test(`queued webview movement cannot resize an active sash (auto-hide ${autoHideGrippers})`, async () => {
			const { webview, port, frame, container, configurationService } = await createWebview();
			await configurationService.setUserConfiguration('workbench.sash.autoHideGrippers', autoHideGrippers);
			await configurationService.setUserConfiguration('workbench.sash.autoHideGrippersDelay', 100);
			store.add(new SashGrippersController(configurationService, upcastPartial<ILayoutService>({
				containers: [container],
				onDidAddContainer: Event.None,
			})));
			const sash = store.add(new Sash(container, { getVerticalSashLeft: () => 500 }, { orientation: Orientation.VERTICAL }));
			const sashElement = container.querySelector<HTMLElement>('.monaco-sash');
			assert.ok(sashElement);
			const changes: { startX: number; currentX: number }[] = [];
			store.add(sash.onDidChange(({ startX, currentX }) => changes.push({ startX, currentX })));
			const endDrag = store.add(toDisposable(() => {
				mainWindow.dispatchEvent(new MouseEvent('mouseup', { clientX: 510 }));
			}));

			const queuedMovement = { ...mouseMove, clientX: 250, clientY: 0, buttons: 0 };
			const delivered = sendMouseMove(webview, port, queuedMovement);
			sashElement.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, buttons: 1, clientX: 500 }));
			await delivered;
			const afterQueuedMovement = {
				changes: changes.slice(),
				dragging: sashElement.classList.contains('active'),
				iframeBlocked: frame.classList.contains('pointer-events-disabled'),
			};
			mainWindow.dispatchEvent(new MouseEvent('mousemove', { clientX: 510, buttons: 1 }));
			endDrag.dispose();

			assert.deepStrictEqual({ afterQueuedMovement, afterRealMovement: changes }, {
				afterQueuedMovement: { changes: [], dragging: true, iframeBlocked: true },
				afterRealMovement: [{ startX: 500, currentX: 510 }],
			});
		});
	}

	test('webview mouse movement reveals grippers and resets only the owning window idle timer', async () => {
		const auxiliaryFrame = append(document.body, $<HTMLIFrameElement>('iframe'));
		store.add(toDisposable(() => auxiliaryFrame.remove()));
		const targetWindow = auxiliaryFrame.contentWindow;
		assert.ok(targetWindow);
		ensureCodeWindow(targetWindow, 1001);
		store.add(registerWindow(targetWindow));
		const main = await createWebview();
		const auxiliary = await createWebview(undefined, 'browser', true, targetWindow);
		await main.configurationService.setUserConfiguration('workbench.sash.autoHideGrippers', true);
		await main.configurationService.setUserConfiguration('workbench.sash.autoHideGrippersDelay', 100);
		store.add(new SashGrippersController(main.configurationService, upcastPartial<ILayoutService>({
			containers: [main.container, auxiliary.container],
			onDidAddContainer: Event.None,
		})));
		const hidden = () => [main.container, auxiliary.container].map(container => container.hasAttribute(SASH_GRIPPERS_HIDDEN_ATTRIBUTE));
		await timeout(120);
		const idle = hidden();
		await sendMouseMove(main.webview, main.port);
		const mainMoving = hidden();
		await timeout(60);
		await sendMouseMove(main.webview, main.port, { ...mouseMove, screenX: mouseMove.screenX + 1 });
		await timeout(60);
		const mainStillMoving = hidden();
		await timeout(60);
		const idleAgain = hidden();
		await sendMouseMove(auxiliary.webview, auxiliary.port);
		assert.deepStrictEqual({ idle, mainMoving, mainStillMoving, idleAgain, auxiliaryMoving: hidden() }, {
			idle: [true, true],
			mainMoving: [false, true],
			mainStillMoving: [false, true],
			idleAgain: [true, true],
			auxiliaryMoving: [true, false],
		});
	});

	for (const invalid of [
		{ name: 'wrong target', envelope: { target: 'another-webview' } },
		{ name: 'wrong origin', event: { origin: 'https://another.invalid' } },
		{ name: 'wrong source', event: { source: mainWindow } },
		{ name: 'missing source', event: { source: null } },
		{ name: 'missing port', event: { ports: [] } },
		{ name: 'stale mount', data: { mountId: 'old-mount' } },
		{ name: 'missing mount', data: { mountId: undefined } },
		{ name: 'empty token', data: { keyEventToken: '' } },
		{ name: 'missing token', data: { keyEventToken: undefined } },
		{ name: 'non-string token', data: { keyEventToken: 42 } },
	]) {
		test(`rejects ready handshake with ${invalid.name}`, async () => {
			const { frame, createReadyEvent } = await createWebview(undefined, 'browser', false);
			const ready = createReadyEvent();
			const originMismatchLog = invalid.name === 'wrong origin' ? sinon.stub(console, 'log') : undefined;
			mainWindow.dispatchEvent(new MessageEvent('message', {
				...ready,
				...invalid.event,
				data: { ...ready.data, ...invalid.envelope, data: { ...ready.data.data, ...invalid.data } },
			}));
			const acceptedInvalid = frame.classList.contains('ready');
			if (originMismatchLog) {
				assert.ok(originMismatchLog.calledOnceWith(sinon.match('Skipped renderer receiving message due to mismatched origins:')));
				originMismatchLog.restore();
			}
			mainWindow.dispatchEvent(new MessageEvent('message', ready));

			assert.deepStrictEqual({ acceptedInvalid, acceptedValid: frame.classList.contains('ready') }, {
				acceptedInvalid: false,
				acceptedValid: true,
			});
		});
	}

	test('does not replace an accepted channel and clears it on disposal', async () => {
		const { webview, createReadyEvent } = await createWebview();
		const originalPort = createReadyEvent().ports[0];
		const channel = new MessageChannel();
		store.add(toDisposable(() => {
			channel.port1.close();
			channel.port2.close();
		}));
		mainWindow.dispatchEvent(new MessageEvent('message', createReadyEvent(channel.port1, 'replacement-token')));
		const keptOriginal = originalPort.onmessage !== null && channel.port1.onmessage === null;
		webview.dispose();
		mainWindow.dispatchEvent(new MessageEvent('message', createReadyEvent(channel.port1)));

		assert.deepStrictEqual({ keptOriginal, originalHandler: originalPort.onmessage, replacementHandler: channel.port1.onmessage }, {
			keptOriginal: true,
			originalHandler: null,
			replacementHandler: null,
		});
	});

	for (const forwardUntrustedKeypressEvents of [false, true]) {
		for (const type of ['keydown', 'keyup'] as const) {
			test(`${type} authenticates the shell before applying untrusted forwarding (${forwardUntrustedKeypressEvents})`, async () => {
				const { webview, port, frame, createReadyEvent } = await createWebview();
				webview.contentOptions = { forwardUntrustedKeypressEvents };
				frame.contentWindow!.focus();
				assert.strictEqual(document.activeElement, frame);
				const forwarded: string[] = [];
				store.add(addDisposableListener(mainWindow, type, (event: KeyboardEvent) => {
					if (event.target === frame) {
						forwarded.push(event.key);
					}
				}));
				const keyEventToken = createReadyEvent().data.data.keyEventToken;
				for (const event of [
					{ key: 'trusted', keyEventToken, isTrusted: true },
					{ key: 'untrusted', keyEventToken, isTrusted: false },
					{ key: 'forged', keyEventToken: 'forged', isTrusted: true },
					{ key: 'missing-token', isTrusted: true },
					{ key: 'empty-token', keyEventToken: '', isTrusted: true },
				]) {
					port.postMessage({ channel: `did-${type}`, data: event });
				}
				const drained = Event.toPromise(webview.onMessage, store.add(new DisposableStore()));
				port.postMessage({ channel: 'onmessage', data: { message: 'done' } });
				await drained;

				assert.deepStrictEqual(forwarded, forwardUntrustedKeypressEvents ? ['trusted', 'untrusted'] : ['trusted']);
			});
		}
	}

	test('ignores an earlier mount whose origin hash finishes after a remount', async () => {
		const firstHash = new DeferredPromise<string>();
		const secondHash = new DeferredPromise<string>();
		let delayedHashes: DeferredPromise<string>[] = [];
		const { webview, container, setSource, createReadyEvent } = await createWebview(undefined, 'browser', false, mainWindow, (_origin, defaultHash) => {
			const delayed = delayedHashes.shift();
			return delayed ? delayed.p : defaultHash();
		});
		delayedHashes = [firstHash, secondHash];
		const before = setSource.callCount;

		webview.mountTo(container, mainWindow);
		webview.mountTo(container, mainWindow);
		secondHash.complete('current-origin');
		await secondHash.p;
		await timeout(0);
		const afterSecondMount = setSource.callCount - before;
		firstHash.complete('stale-origin');
		await firstHash.p;
		await timeout(0);
		// The stale hash must not replace the origin that the current mount's shell is checked against.
		const channel = new MessageChannel();
		store.add(toDisposable(() => {
			channel.port1.close();
			channel.port2.close();
		}));
		mainWindow.dispatchEvent(new MessageEvent('message', { ...createReadyEvent(channel.port1), origin: 'https://current-origin.invalid' }));

		assert.deepStrictEqual({ afterSecondMount, afterStaleCompletion: setSource.callCount - before, acceptedCurrentOrigin: channel.port1.onmessage !== null }, {
			afterSecondMount: 1,
			afterStaleCompletion: 1,
			acceptedCurrentOrigin: true,
		});
	});

	test('remount rejects the old handshake and key token', async () => {
		const { webview, frame, createReadyEvent, remount } = await createWebview();
		const oldReady = createReadyEvent();
		await remount();
		const channel = new MessageChannel();
		store.add(toDisposable(() => {
			channel.port1.close();
			channel.port2.close();
		}));
		const ready = createReadyEvent(channel.port1, 'new-shell-token');
		// Keep the current source window so rejection specifically tests the stale mount id.
		mainWindow.dispatchEvent(new MessageEvent('message', { ...ready, data: oldReady.data }));
		const rejectedStaleMount = channel.port1.onmessage === null;
		mainWindow.dispatchEvent(new MessageEvent('message', ready));
		const acceptedNewMount = channel.port1.onmessage !== null;
		frame.contentWindow!.focus();
		const forwarded: string[] = [];
		store.add(addDisposableListener(mainWindow, 'keydown', (event: KeyboardEvent) => {
			if (event.target === frame) {
				forwarded.push(event.key);
			}
		}));
		for (const keyEventToken of [oldReady.data.data.keyEventToken, ready.data.data.keyEventToken]) {
			channel.port2.postMessage({ channel: 'did-keydown', data: { key: keyEventToken, keyEventToken, isTrusted: true } });
		}
		const drained = Event.toPromise(webview.onMessage, store.add(new DisposableStore()));
		channel.port2.postMessage({ channel: 'onmessage', data: { message: 'done' } });
		await drained;

		assert.deepStrictEqual({ rejectedStaleMount, acceptedNewMount, forwarded }, {
			rejectedStaleMount: true,
			acceptedNewMount: true,
			forwarded: ['new-shell-token'],
		});
	});

	for (const extensionId of [undefined, 'publisher.extension']) {
		test(`reports errors ${extensionId ? 'with the owning extension' : 'without an extension owner'}`, async () => {
			const { webview, port, errorNotification } = await createWebview(extensionId);
			const fatalError = Event.toPromise(webview.onFatalError, store.add(new DisposableStore()));
			port.postMessage({ channel: 'fatal-error', data: { message: 'Could not register service worker' } });

			assert.deepStrictEqual({
				error: await fatalError,
				notifications: errorNotification.args,
			}, {
				error: { message: 'Could not register service worker' },
				notifications: [[extensionId
					? `Error loading webview provided by '${extensionId}': Could not register service worker`
					: 'Error loading webview: Could not register service worker']],
			});
		});
	}

	suite('remote resource loading', () => {
		async function loadRemoteResource(connectionAuthority: string | null, os: OperatingSystem | null, root: URI, resource: URI) {
			const { webview, instantiationService, port } = await createWebview();
			const remoteAgentService = instantiationService.get(IRemoteAgentService);
			sinon.stub(remoteAgentService, 'getConnection').returns(connectionAuthority === null ? null : upcastPartial<IRemoteAgentConnection>({ remoteAuthority: connectionAuthority }));
			const getEnvironment = sinon.stub(remoteAgentService, 'getEnvironment').resolves(os === null ? null : upcastPartial<IRemoteAgentEnvironment>({ os }));
			const fileService = store.add(new TestFileService());
			instantiationService.stub(IFileService, fileService);
			instantiationService.stub(IUriIdentityService, store.add(new UriIdentityService(fileService)));
			const readFileStream = sinon.spy(fileService, 'readFileStream');
			webview.contentOptions = { localResourceRoots: [root] };

			const response = new DeferredPromise<ToWebviewMessage['did-load-resource']>();
			store.add(addDisposableListener(port, 'message', (event: MessageEvent<WebviewMessage>) => {
				if (event.data.channel === 'did-load-resource') {
					response.complete(event.data.args);
				}
			}));
			const url = new URL(asWebviewUri(resource).toString());
			const isRawAuthority = !url.hostname.endsWith(`.${webviewRootResourceAuthority}`);
			port.postMessage({
				channel: 'load-resource',
				data: {
					id: 1,
					scheme: resource.scheme,
					authority: isRawAuthority ? url.host : url.hostname.slice(resource.scheme.length + 1, -(webviewRootResourceAuthority.length + 1)),
					isRawAuthority,
					path: url.pathname,
					query: url.search.slice(1),
				},
			});
			const result = await response.p;
			if ((result.status === 200 || result.status === 206) && result.stream) {
				await new Response(result.stream).text();
			}
			return {
				status: result.status,
				environmentRequests: getEnvironment.callCount,
				readResources: readFileStream.getCalls().map(call => call.args[0].toString()),
			};
		}

		test('preserves a raw HTTPS authority containing a hyphen followed by four hex digits', async () => {
			const root = URI.parse('https://tf-0f55.example.com:8443/media');
			const resource = URI.joinPath(root, 'welcome.svg');

			assert.deepStrictEqual(await loadRemoteResource(root.authority, null, root, resource), {
				status: 200,
				environmentRequests: 0,
				readResources: [resource.toString()],
			});
		});

		for (const { authority, os } of [
			{ authority: 'wsl+Ubuntu', os: OperatingSystem.Linux },
			{ authority: 'wsl+Ubuntu-24.04', os: OperatingSystem.Linux },
			{ authority: 'wsl+Ubuntu-26.04', os: OperatingSystem.Linux },
			{ authority: 'wsl+FedoraLinux-44', os: OperatingSystem.Linux },
			{ authority: 'wsl+ubuntu', os: OperatingSystem.Linux },
			{ authority: 'ssh-remote+WindowsHost', os: OperatingSystem.Windows },
			{ authority: 'ssh-remote+MacHost', os: OperatingSystem.Macintosh },
		]) {
			test(`loads resources from ${authority} after the browser normalizes the hostname`, async () => {
				const root = URI.from({ scheme: Schemas.vscodeRemote, authority, path: os === OperatingSystem.Windows ? '/c:/Project' : '/home/user/Project' });
				const resource = URI.joinPath(root, 'media', 'Index.js');

				assert.deepStrictEqual(await loadRemoteResource(authority, os, root, resource), {
					status: 200,
					environmentRequests: 1,
					readResources: [URI.from({
						scheme: Schemas.vscodeRemote,
						authority: authority.toLowerCase(),
						path: '/vscode-resource',
						query: JSON.stringify({ requestResourcePath: resource.path }),
					}).toString()],
				});
			});
		}

		const root = URI.from({ scheme: Schemas.vscodeRemote, authority: 'wsl+ubuntu', path: '/home/user/Project' });
		const resource = URI.joinPath(root, 'media', 'Index.js');
		for (const testCase of [
			{ name: 'a different connection authority', authority: 'wsl+debian', os: OperatingSystem.Linux, root, resource, environmentRequests: 0 },
			{ name: 'no remote connection', authority: null, os: OperatingSystem.Linux, root, resource, environmentRequests: 0 },
			{ name: 'an unknown remote OS', authority: root.authority, os: null, root, resource, environmentRequests: 1 },
			{ name: 'a different root authority', authority: root.authority, os: OperatingSystem.Linux, root: root.with({ authority: 'wsl+debian' }), resource, environmentRequests: 1 },
			{ name: 'a path outside the allowed root', authority: root.authority, os: OperatingSystem.Linux, root, resource: resource.with({ path: '/home/user/Other/Index.js' }), environmentRequests: 1 },
		]) {
			test(`denies resources with ${testCase.name}`, async () => {
				assert.deepStrictEqual(await loadRemoteResource(testCase.authority, testCase.os, testCase.root, testCase.resource), {
					status: 401,
					environmentRequests: testCase.environmentRequests,
					readResources: [],
				});
			});
		}
	});

	async function createResourceWebview(platform = 'electron') {
		const { webview, instantiationService, port } = await createWebview(undefined, platform);
		const reads: { stream: WriteableStream<Uint8Array>; token: CancellationToken }[] = [];
		const provider = store.add(new class extends InMemoryFileSystemProvider {
			override get capabilities(): FileSystemProviderCapabilities {
				return super.capabilities | FileSystemProviderCapabilities.FileReadStream;
			}

			override readFileStream(_resource: URI, _options?: IFileReadStreamOptions, token?: CancellationToken): WriteableStream<Uint8Array> {
				assert.ok(token);
				const stream = newWriteableStream<Uint8Array>(chunks => chunks[0]);
				reads.push({ stream, token });
				store.add(toDisposable(() => stream.end()));
				return stream;
			}
		}());
		const fileService = store.add(new FileService(instantiationService.get(ILogService)));
		const readFileStream = sinon.spy(fileService, 'readFileStream');
		store.add(fileService.registerProvider('test', provider));
		instantiationService.stub(IFileService, fileService);
		instantiationService.stub(IUriIdentityService, store.add(new UriIdentityService(fileService)));
		webview.contentOptions = { localResourceRoots: [URI.parse('test:///')] };

		const pending = new Map<number, DeferredPromise<ToWebviewMessage['did-load-resource']>>();
		const bodies = new Map<number, { chunks: VSBuffer[]; result: DeferredPromise<string> }>();
		store.add(addDisposableListener(port, 'message', (event: MessageEvent<WebviewMessage>) => {
			const message = event.data;
			switch (message.channel) {
				case 'did-load-resource':
					pending.get(message.args.id)?.complete(message.args);
					pending.delete(message.args.id);
					break;
				case 'did-load-resource-chunk':
					bodies.get(message.args.id)?.chunks.push(VSBuffer.wrap(message.args.data));
					break;
				case 'did-load-resource-end': {
					const body = bodies.get(message.args.id);
					if (body && !body.result.isSettled) {
						if (message.args.error) {
							body.result.error(new Error('resource stream failed'));
						} else {
							body.result.complete(VSBuffer.concat(body.chunks).toString());
						}
					}
					break;
				}
			}
		}));
		let nextId = 0;
		async function loadResource() {
			const id = nextId++;
			const resource = URI.parse(`test:///resource-${id}.txt`);
			await provider.writeFile(resource, VSBuffer.fromString('data').buffer, { create: true, overwrite: true, unlock: false, atomic: false });
			const response = new DeferredPromise<ToWebviewMessage['did-load-resource']>();
			pending.set(id, response);
			bodies.set(id, { chunks: [], result: new DeferredPromise<string>() });
			port.postMessage({ channel: 'load-resource', data: { id, scheme: resource.scheme, authority: '', path: resource.path, query: '' } });
			return response.p;
		}

		function readBody(response: ToWebviewMessage['did-load-resource']): Promise<string> {
			assert.ok(response.status === 200 || response.status === 206);
			if (response.stream) {
				return new Response(response.stream).text();
			}
			const body = bodies.get(response.id);
			assert.ok(body);
			return body.result.p;
		}

		function activeRequestCount(): number {
			return readFileStream.args.filter(([, , token]) => token && !token.isCancellationRequested).length;
		}

		return { webview, reads, loadResource, readBody, activeRequestCount };
	}

	for (const platform of ['browser', 'electron']) {
		test(`parallel resource reads do not exceed the cancellation listener limit (${platform})`, async () => {
			store.add(setGlobalLeakWarningThreshold(175));
			const errors: Error[] = [];
			const previousHandler = errorHandler.getUnexpectedErrorHandler();
			setUnexpectedErrorHandler(error => errors.push(error));
			try {
				const { reads, loadResource, readBody, activeRequestCount } = await createResourceWebview(platform);
				const batches = [];
				for (let i = 0; i < 3; i++) {
					const responses = await Promise.all(Array.from({ length: 200 }, () => loadResource()));
					const activeRequests = activeRequestCount();
					for (const { stream } of reads.slice(-200)) {
						stream.end(VSBuffer.fromString('data').buffer);
					}
					const contents = await Promise.all(responses.map(readBody));
					batches.push({
						activeRequests,
						completedReads: contents.length,
						contents: [...new Set(contents)],
						remainingActiveRequests: activeRequestCount(),
					});
				}

				assert.deepStrictEqual({
					errors: errors.map(error => error.message),
					batches,
				}, {
					errors: [],
					batches: Array(3).fill({
						activeRequests: 200,
						completedReads: 200,
						contents: ['data'],
						remainingActiveRequests: 0,
					}),
				});
			} finally {
				setUnexpectedErrorHandler(previousHandler);
			}
		});

		test(`resource stream errors release the request (${platform})`, async () => {
			const { reads, loadResource, readBody, activeRequestCount } = await createResourceWebview(platform);
			const response = await loadResource();
			const rejected = assert.rejects(readBody(response));
			reads[0].stream.error(new Error('stream failed'));
			reads[0].stream.end();
			await rejected;

			assert.strictEqual(activeRequestCount(), 0);
		});

		test(`transferring resource chunks preserves sibling buffer views (${platform})`, async () => {
			const { reads, loadResource, readBody, activeRequestCount } = await createResourceWebview(platform);
			const responses = await Promise.all([loadResource(), loadResource()]);
			const data = VSBuffer.fromString('firstsecond');

			reads[0].stream.end(data.buffer.subarray(0, 5));
			reads[1].stream.end(data.buffer.subarray(5));

			assert.deepStrictEqual({
				contents: await Promise.all(responses.map(readBody)),
				originalData: data.toString(),
				activeRequests: activeRequestCount(),
			}, {
				contents: ['first', 'second'],
				originalData: 'firstsecond',
				activeRequests: 0,
			});
		});

		(isSafari ? test.skip : test)(`disposing the webview cancels reads and closes resource streams (${platform})`, async () => {
			const { webview, reads, loadResource, readBody, activeRequestCount } = await createResourceWebview(platform);
			const responses = await Promise.all([loadResource(), loadResource()]);

			webview.dispose();
			for (const { stream } of reads) {
				stream.end();
			}

			assert.deepStrictEqual({
				cancelled: reads.map(read => read.token.isCancellationRequested),
				contents: await Promise.all(responses.map(readBody)),
				activeRequests: activeRequestCount(),
			}, {
				cancelled: [true, true],
				contents: ['', ''],
				activeRequests: 0,
			});
		});
	}

	(isSafari ? test.skip : test)('cancelling a resource stream cancels its file read without cancelling other reads', async () => {
		const { reads, loadResource, readBody, activeRequestCount } = await createResourceWebview();
		const first = await loadResource();
		const second = await loadResource();
		assert.ok(first.status === 200 && first.stream);

		const cancellation = new DeferredPromise<void>();
		store.add(reads[0].token.onCancellationRequested(() => cancellation.complete()));
		await first.stream.cancel();
		await cancellation.p;
		const cancelled = reads.map(read => read.token.isCancellationRequested);
		for (const { stream } of reads) {
			stream.end(VSBuffer.fromString('data').buffer);
		}

		assert.deepStrictEqual({
			cancelled,
			remainingContent: await readBody(second),
			activeRequests: activeRequestCount(),
		}, {
			cancelled: [true, false],
			remainingContent: 'data',
			activeRequests: 0,
		});
	});
});

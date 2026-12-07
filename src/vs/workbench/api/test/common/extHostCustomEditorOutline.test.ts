/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type * as vscode from 'vscode';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { SymbolKind as LanguageSymbolKind } from '../../../../editor/common/languages.js';
import { ICustomEditorOutlineUpdate } from '../../../contrib/customEditor/common/customEditorOutline.js';
import { nullExtensionDescription } from '../../../services/extensions/common/extensions.js';
import { MainThreadCustomEditorsShape } from '../../common/extHost.protocol.js';
import { ExtHostCustomEditors } from '../../common/extHostCustomEditors.js';
import { ExtHostDocuments } from '../../common/extHostDocuments.js';
import { SymbolKind } from '../../common/extHostTypes.js';
import { ExtHostWebview, ExtHostWebviews } from '../../common/extHostWebview.js';
import { ExtHostWebviewPanels } from '../../common/extHostWebviewPanels.js';
import { SingleProxyRPCProtocol } from './testRPCProtocol.js';

suite('ExtHostCustomEditorOutline', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const resource = URI.file('/test/document.pdf');
	const viewType = 'test.outline';
	const extension = { ...nullExtensionDescription, enabledApiProposals: ['customEditorOutline'] };

	function setup() {
		const changes: ICustomEditorOutlineUpdate[] = [];
		const revealed: { name: string; preserveFocus: boolean }[] = [];
		const panelDisposed = store.add(new Emitter<void>());
		const outlineChanged = store.add(new Emitter<void>());
		let disposeCount = 0;
		const introduction: vscode.CustomEditorOutlineSymbol = { name: 'Introduction', detail: 'Page 1', kind: SymbolKind.String };
		const background: vscode.CustomEditorOutlineSymbol = { name: 'Background', kind: SymbolKind.String };
		const methods: vscode.CustomEditorOutlineSymbol = { name: 'Methods', kind: SymbolKind.Module, children: [background] };
		const controller = {
			symbols: [introduction, methods] as vscode.CustomEditorOutlineSymbol[],
			activeSymbol: background as vscode.CustomEditorOutlineSymbol | undefined,
			onDidChange: outlineChanged.event,
			revealSymbol: (symbol: vscode.CustomEditorOutlineSymbol, options: vscode.CustomEditorOutlineRevealOptions, _token: vscode.CancellationToken): Thenable<void> | void => { revealed.push({ name: symbol.name, preserveFocus: options.preserveFocus }); },
			dispose: () => { disposeCount++; },
		};
		type Panel = ReturnType<ExtHostWebviewPanels['createNewWebviewPanel']>;
		const panels = new Map<string, Panel>();
		const proxy = new class extends mock<MainThreadCustomEditorsShape>() {
			override $registerCustomEditorProvider(): void { }
			override $unregisterEditorProvider(): void { }
			override $onDidChangeCustomEditorOutline(_handle: string, update: ICustomEditorOutlineUpdate): void { changes.push(update); }
		};
		const webviews = new class extends mock<ExtHostWebviews>() {
			override createNewWebview(): ExtHostWebview { return new class extends mock<ExtHostWebview>() { }; }
			override ensureDefaultContentOptions(): void { }
		};
		const webviewPanels = new class extends mock<ExtHostWebviewPanels>() {
			override createNewWebviewPanel(handle: string): Panel {
				const panel = new class extends mock<Panel>() { override onDidDispose = panelDisposed.event; };
				panels.set(handle, panel);
				return panel;
			}
			override getWebviewPanel(handle: string): Panel | undefined { return panels.get(handle); }
		};
		const editors = new ExtHostCustomEditors(SingleProxyRPCProtocol(proxy), new class extends mock<ExtHostDocuments>() { }, undefined, webviews, webviewPanels);
		const registration = store.add(editors.registerCustomEditorProvider(extension, viewType, {
			openCustomDocument: uri => ({ uri, dispose: () => { } }),
			resolveCustomEditor: () => { },
			resolveCustomEditorOutline: () => controller,
		}, {}));
		async function open() {
			await editors.$createCustomDocument(resource, viewType, undefined, undefined, CancellationToken.None);
			await editors.$resolveCustomEditor(resource, 'panel', viewType, { title: '', contentOptions: {}, options: {}, active: true }, 0, CancellationToken.None);
			return editors.$resolveCustomEditorOutline('panel', viewType, resource, CancellationToken.None);
		}
		return { editors, open, registration, controller, changes, revealed, outlineChanged, panelDisposed, introduction, methods, disposeCount: () => disposeCount };
	}

	test('sends the symbols in document order with the active one and reveals them by id', async () => {
		const fixture = setup();
		assert.deepStrictEqual(await fixture.open(), {
			version: 1,
			activeSymbol: 2,
			symbols: [
				{ id: 0, name: 'Introduction', detail: 'Page 1', kind: LanguageSymbolKind.String, children: undefined },
				{ id: 1, name: 'Methods', detail: undefined, kind: LanguageSymbolKind.Module, children: [{ id: 2, name: 'Background', detail: undefined, kind: LanguageSymbolKind.String, children: undefined }] },
			],
		});
		await fixture.editors.$revealCustomEditorOutlineSymbol('panel', 1, 2, true, CancellationToken.None);
		assert.deepStrictEqual(fixture.revealed, [{ name: 'Background', preserveFocus: true }]);
		await fixture.editors.$disposeCustomEditorOutline('panel');
		await fixture.editors.$disposeCustomDocument(resource, viewType);
	});

	test('a change of the active symbol keeps the version, new symbols have a new one, and ids of an older version are not revealed', async () => {
		const fixture = setup();
		await fixture.open();
		fixture.controller.activeSymbol = fixture.introduction;
		fixture.outlineChanged.fire();
		fixture.outlineChanged.fire();
		await fixture.editors.$revealCustomEditorOutlineSymbol('panel', 1, 2, false, CancellationToken.None);
		fixture.controller.symbols = [fixture.methods];
		fixture.controller.activeSymbol = fixture.methods;
		fixture.outlineChanged.fire();
		await fixture.editors.$revealCustomEditorOutlineSymbol('panel', 1, 0, false, CancellationToken.None);
		await fixture.editors.$revealCustomEditorOutlineSymbol('panel', 2, 0, false, CancellationToken.None);
		assert.deepStrictEqual({
			changes: fixture.changes.map(({ version, activeSymbol, symbols }) => ({ version, activeSymbol, names: symbols?.map(symbol => symbol.name) })),
			revealed: fixture.revealed,
		}, {
			changes: [{ version: 1, activeSymbol: 0, names: undefined }, { version: 2, activeSymbol: 0, names: ['Methods'] }],
			revealed: [{ name: 'Background', preserveFocus: false }, { name: 'Methods', preserveFocus: false }],
		});
		await fixture.editors.$disposeCustomEditorOutline('panel');
		await fixture.editors.$disposeCustomDocument(resource, viewType);
	});

	test('a reveal ends when it is cancelled, also when the extension does not stop', async () => {
		const fixture = setup();
		await fixture.open();
		const revealing = new DeferredPromise<void>();
		const tokens: vscode.CancellationToken[] = [];
		fixture.controller.revealSymbol = (_symbol, _options, token) => {
			tokens.push(token);
			return revealing.p;
		};
		const cts = new CancellationTokenSource();
		let settled = false;
		const reveal = fixture.editors.$revealCustomEditorOutlineSymbol('panel', 1, 0, false, cts.token).then(() => { settled = true; });
		await timeout(0);
		const settledBeforeCancellation = settled;
		cts.cancel();
		await timeout(0);
		const settledOnCancellation = settled;
		revealing.complete();
		await reveal;
		cts.dispose();
		assert.deepStrictEqual({ settledBeforeCancellation, settledOnCancellation, cancelled: tokens.map(token => token.isCancellationRequested) }, {
			settledBeforeCancellation: false,
			settledOnCancellation: true,
			cancelled: [true],
		});
		await fixture.editors.$disposeCustomEditorOutline('panel');
		await fixture.editors.$disposeCustomDocument(resource, viewType);
	});

	test('panel and provider disposal dispose the outline once and stop updates', async () => {
		const fixture = setup();
		await fixture.open();
		fixture.panelDisposed.fire();
		fixture.outlineChanged.fire();
		fixture.registration.dispose();
		assert.deepStrictEqual({ disposed: fixture.disposeCount(), changes: fixture.changes }, { disposed: 1, changes: [] });
		await fixture.editors.$disposeCustomDocument(resource, viewType);
	});

	test('the outline requires the proposal', () => {
		const editors = new ExtHostCustomEditors(SingleProxyRPCProtocol(new class extends mock<MainThreadCustomEditorsShape>() { }),
			new class extends mock<ExtHostDocuments>() { }, undefined, new class extends mock<ExtHostWebviews>() { }, new class extends mock<ExtHostWebviewPanels>() { });
		assert.throws(() => editors.registerCustomEditorProvider(nullExtensionDescription, viewType, {
			openCustomDocument: uri => ({ uri, dispose: () => { } }),
			resolveCustomEditor: () => { },
			resolveCustomEditorOutline: () => { throw new Error('not reached'); },
		}, {}), /customEditorOutline/);
	});
});

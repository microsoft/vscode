/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type * as vscode from 'vscode';
import { CancellationToken } from '../../../../base/common/cancellation.js';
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

	test('sends the symbols with ids in document order, with a new version only when they change, reveals ids of the latest version and disposes the outline once', async () => {
		const changes: ICustomEditorOutlineUpdate[] = [];
		const revealed: string[] = [];
		const panelDisposed = store.add(new Emitter<void>());
		const outlineChanged = store.add(new Emitter<void>());
		let disposed = 0;
		const introduction: vscode.CustomEditorOutlineSymbol = { name: 'Introduction', detail: 'Page 1', kind: SymbolKind.String };
		const methods: vscode.CustomEditorOutlineSymbol = { name: 'Methods', kind: SymbolKind.Module, children: [{ name: 'Background', kind: SymbolKind.String }] };
		const controller = {
			symbols: [introduction, methods],
			activeSymbol: methods.children![0] as vscode.CustomEditorOutlineSymbol | undefined,
			onDidChange: outlineChanged.event,
			revealSymbol: (symbol: vscode.CustomEditorOutlineSymbol) => { revealed.push(symbol.name); },
			dispose: () => { disposed++; },
		};
		type Panel = ReturnType<ExtHostWebviewPanels['createNewWebviewPanel']>;
		const panel = new class extends mock<Panel>() { override onDidDispose = panelDisposed.event; };
		const editors = new ExtHostCustomEditors(SingleProxyRPCProtocol(new class extends mock<MainThreadCustomEditorsShape>() {
			override $registerCustomEditorProvider(): void { }
			override $unregisterEditorProvider(): void { }
			override $onDidChangeCustomEditorOutline(_handle: string, update: ICustomEditorOutlineUpdate): void { changes.push(update); }
		}), new class extends mock<ExtHostDocuments>() { }, undefined, new class extends mock<ExtHostWebviews>() {
			override createNewWebview(): ExtHostWebview { return new class extends mock<ExtHostWebview>() { }; }
			override ensureDefaultContentOptions(): void { }
		}, new class extends mock<ExtHostWebviewPanels>() {
			override createNewWebviewPanel(): Panel { return panel; }
			override getWebviewPanel(): Panel { return panel; }
		});
		const registration = store.add(editors.registerCustomEditorProvider({ ...nullExtensionDescription, enabledApiProposals: ['customEditorOutline'] }, viewType, {
			openCustomDocument: uri => ({ uri, dispose: () => { } }),
			resolveCustomEditor: () => { },
			resolveCustomEditorOutline: () => controller,
		}, {}));
		await editors.$createCustomDocument(resource, viewType, undefined, undefined, CancellationToken.None);
		await editors.$resolveCustomEditor(resource, 'panel', viewType, { title: '', contentOptions: {}, options: {}, active: true }, 0, CancellationToken.None);
		await editors.$resolveCustomEditorOutline('panel', viewType, resource, CancellationToken.None);

		await editors.$revealCustomEditorOutlineSymbol('panel', 1, 2, true, CancellationToken.None);
		controller.activeSymbol = introduction;
		outlineChanged.fire();
		outlineChanged.fire();
		controller.symbols = [methods];
		outlineChanged.fire();
		await editors.$revealCustomEditorOutlineSymbol('panel', 1, 0, false, CancellationToken.None);
		await editors.$revealCustomEditorOutlineSymbol('panel', 2, 0, false, CancellationToken.None);
		// Disposing the panel disposes the outline, which the provider then doesn't dispose again
		panelDisposed.fire();
		outlineChanged.fire();
		registration.dispose();
		assert.deepStrictEqual({ changes, revealed, disposed }, {
			changes: [
				{
					version: 1, activeSymbol: 2, symbols: [
						{ id: 0, name: 'Introduction', detail: 'Page 1', kind: LanguageSymbolKind.String, children: undefined },
						{ id: 1, name: 'Methods', detail: undefined, kind: LanguageSymbolKind.Module, children: [{ id: 2, name: 'Background', detail: undefined, kind: LanguageSymbolKind.String, children: undefined }] },
					]
				},
				{ version: 1, activeSymbol: 0, symbols: undefined },
				{ version: 2, activeSymbol: undefined, symbols: [{ id: 0, name: 'Methods', detail: undefined, kind: LanguageSymbolKind.Module, children: [{ id: 1, name: 'Background', detail: undefined, kind: LanguageSymbolKind.String, children: undefined }] }] },
			],
			revealed: ['Background', 'Methods'],
			disposed: 1,
		});
		await editors.$disposeCustomDocument(resource, viewType);
	});

	test('the outline requires the proposal', () => {
		const editors = new ExtHostCustomEditors(SingleProxyRPCProtocol(new class extends mock<MainThreadCustomEditorsShape>() { }),
			new class extends mock<ExtHostDocuments>() { }, undefined, new class extends mock<ExtHostWebviews>() { }, new class extends mock<ExtHostWebviewPanels>() { });
		assert.throws(() => editors.registerCustomEditorProvider(nullExtensionDescription, viewType, {
			openCustomDocument: uri => ({ uri, dispose: () => { } }),
			resolveCustomEditor: () => { },
			resolveCustomEditorOutline: () => undefined,
		}, {}), /customEditorOutline/);
	});
});

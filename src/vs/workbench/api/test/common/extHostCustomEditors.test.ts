/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import type * as vscode from 'vscode';
import { DeferredPromise } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { basename } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { SymbolKind as LanguageSymbolKind } from '../../../../editor/common/languages.js';
import { ICustomEditorOutlineSymbol } from '../../../contrib/customEditor/common/customEditor.js';
import { nullExtensionDescription } from '../../../services/extensions/common/extensions.js';
import { CustomEditorProviderCapabilities, MainThreadCustomEditorsShape } from '../../common/extHost.protocol.js';
import { ExtHostCustomEditors } from '../../common/extHostCustomEditors.js';
import { ExtHostDocuments } from '../../common/extHostDocuments.js';
import { IExtensionStoragePaths } from '../../common/extHostStoragePaths.js';
import { CustomTextEditorInitialMode, SymbolKind } from '../../common/extHostTypes.js';
import { ExtHostWebview, ExtHostWebviews } from '../../common/extHostWebview.js';
import { ExtHostWebviewPanels } from '../../common/extHostWebviewPanels.js';
import { SingleProxyRPCProtocol } from './testRPCProtocol.js';

suite('ExtHostCustomEditors document disposal', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let editors: ExtHostCustomEditors;

	setup(() => {
		const proxy = new class extends mock<MainThreadCustomEditorsShape>() {
			override $registerCustomEditorProvider(): void { }
			override $registerTextEditorProvider(): void { }
			override $unregisterEditorProvider(): void { }
		};
		editors = new ExtHostCustomEditors(SingleProxyRPCProtocol(proxy), new class extends mock<ExtHostDocuments>() { }, undefined,
			new class extends mock<ExtHostWebviews>() { }, new class extends mock<ExtHostWebviewPanels>() { });
	});

	const viewType = 'custom-document-test';
	const resource = URI.file('/test/document');

	function register(document: vscode.CustomDocument): vscode.Disposable {
		return store.add(editors.registerCustomEditorProvider(nullExtensionDescription, viewType, {
			openCustomDocument: () => document,
			resolveCustomEditor: () => { }
		}, {}));
	}

	function open(): Promise<{ editable: boolean }> {
		return editors.$createCustomDocument(resource, viewType, undefined, undefined, CancellationToken.None);
	}

	test('disposes the document after its provider has been unregistered', async () => {
		let disposed = 0;
		const registration = register({ uri: resource, dispose: () => disposed++ });
		await open();
		registration.dispose();
		await editors.$disposeCustomDocument(resource, viewType);
		assert.strictEqual(disposed, 1);
	});

	test('removes the old document so a replacement provider can reopen its resource', async () => {
		const disposed: string[] = [];
		const registration = register({ uri: resource, dispose: () => disposed.push('old') });
		await open();
		registration.dispose();
		await editors.$disposeCustomDocument(resource, viewType);
		register({ uri: resource, dispose: () => disposed.push('new') });
		await open();
		await editors.$disposeCustomDocument(resource, viewType);
		assert.deepStrictEqual(disposed, ['old', 'new']);
	});

	test('does not require a replacement provider to be a custom document provider', async () => {
		let disposed = 0;
		const registration = register({ uri: resource, dispose: () => disposed++ });
		await open();
		registration.dispose();
		store.add(editors.registerCustomEditorProvider(nullExtensionDescription, viewType, { resolveCustomTextEditor: () => { } }, {}));
		await editors.$disposeCustomDocument(resource, viewType);
		assert.strictEqual(disposed, 1);
	});

	test('still disposes documents while their provider is registered', async () => {
		let disposed = 0;
		register({ uri: resource, dispose: () => disposed++ });
		await open();
		await editors.$disposeCustomDocument(resource, viewType);
		assert.strictEqual(disposed, 1);
	});

	test('removes the entry before invoking a throwing document dispose callback', async () => {
		const error = new Error('expected document disposal failure');
		const registration = register({ uri: resource, dispose: () => { throw error; } });
		await open();
		registration.dispose();
		await assert.rejects(editors.$disposeCustomDocument(resource, viewType), error);
		register({ uri: resource, dispose: () => { } });
		await open();
		await editors.$disposeCustomDocument(resource, viewType);
	});

	test('uses the stored resource key when the document URI has changed', async () => {
		let currentUri = resource;
		let disposed = 0;
		const registration = register({ get uri() { return currentUri; }, dispose: () => disposed++ });
		await open();
		currentUri = URI.file('/test/renamed');
		registration.dispose();
		await editors.$disposeCustomDocument(resource, viewType);
		register({ uri: resource, dispose: () => disposed++ });
		await open();
		await editors.$disposeCustomDocument(resource, viewType);
		assert.strictEqual(disposed, 2);
	});

	test('forwards initialMode to resolveCustomTextEditor only when customEditorInitialMode proposal is enabled', async () => {
		const proxy = new class extends mock<MainThreadCustomEditorsShape>() {
			override $registerTextEditorProvider(): void { }
			override $unregisterEditorProvider(): void { }
		};
		const documents = new class extends mock<ExtHostDocuments>() {
			override getDocument(): vscode.TextDocument { return new class extends mock<vscode.TextDocument>() { override uri = resource; }; }
		};
		const webviews = new class extends mock<ExtHostWebviews>() {
			override createNewWebview(): ExtHostWebview { return new class extends mock<ExtHostWebview>() { }; }
			override ensureDefaultContentOptions(): void { }
		};
		type Panel = ReturnType<ExtHostWebviewPanels['createNewWebviewPanel']>;
		const webviewPanels = new class extends mock<ExtHostWebviewPanels>() {
			override createNewWebviewPanel(): Panel { return new class extends mock<Panel>() { }; }
		};
		const textEditors = new ExtHostCustomEditors(SingleProxyRPCProtocol(proxy), documents, undefined, webviews, webviewPanels);
		const received: Array<vscode.CustomTextEditorOpenContext | undefined> = [];

		store.add(textEditors.registerCustomEditorProvider(
			{ ...nullExtensionDescription, enabledApiProposals: ['customEditorInitialMode'] },
			'with-proposal',
			{ resolveCustomTextEditor: (_doc, _panel, _token, openContext?: vscode.CustomTextEditorOpenContext) => { received.push(openContext); } },
			{}
		));
		store.add(textEditors.registerCustomEditorProvider(
			nullExtensionDescription,
			'without-proposal',
			{ resolveCustomTextEditor: (_doc, _panel, _token, openContext?: vscode.CustomTextEditorOpenContext) => { received.push(openContext); } },
			{}
		));

		const editInitData = { title: 'Test', contentOptions: {}, options: {}, active: true, initialMode: 'edit' as const };
		const readInitData = { title: 'Test', contentOptions: {}, options: {}, active: true, initialMode: 'read' as const };
		const defaultInitData = { title: 'Test', contentOptions: {}, options: {}, active: true };
		await textEditors.$resolveCustomEditor(resource, 'h1', 'with-proposal', editInitData, 1, CancellationToken.None);
		await textEditors.$resolveCustomEditor(resource, 'h2', 'with-proposal', readInitData, 1, CancellationToken.None);
		await textEditors.$resolveCustomEditor(resource, 'h3', 'with-proposal', defaultInitData, 1, CancellationToken.None);
		await textEditors.$resolveCustomEditor(resource, 'h4', 'without-proposal', editInitData, 1, CancellationToken.None);

		assert.deepStrictEqual(received, [
			{ initialMode: CustomTextEditorInitialMode.Edit },
			{ initialMode: CustomTextEditorInitialMode.Read },
			undefined,
			undefined,
		]);
	});
});

suite('ExtHostCustomEditors Save As filters', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const enabled of [false, true]) {
		test(`requires the API proposal before forwarding Save As filters (enabled=${enabled})`, () => {
			let capabilities: CustomEditorProviderCapabilities | undefined;
			const proxy = new class extends mock<MainThreadCustomEditorsShape>() {
				override $registerCustomEditorProvider(...args: Parameters<MainThreadCustomEditorsShape['$registerCustomEditorProvider']>): void { capabilities = args[3]; }
				override $unregisterEditorProvider(): void { }
			}();
			const editors = new ExtHostCustomEditors(SingleProxyRPCProtocol(proxy), new class extends mock<ExtHostDocuments>() { }, undefined,
				new class extends mock<ExtHostWebviews>() { }, new class extends mock<ExtHostWebviewPanels>() { });
			const provider: vscode.CustomReadonlyEditorProvider = {
				saveAsFilters: { 'PNG image': ['png'], 'JPEG image': ['jpg', 'jpeg'] },
				openCustomDocument: () => ({ uri: URI.file('/image'), dispose: () => {} }),
				resolveCustomEditor: () => {}
			};
			const extension = { ...nullExtensionDescription, enabledApiProposals: enabled ? ['customEditorSaveAsFilters'] : [] };
			if (enabled) {
				store.add(editors.registerCustomEditorProvider(extension, 'save-filters-test', provider, {}));
				assert.deepStrictEqual(capabilities?.saveAsFilters, [
					{ name: 'PNG image', extensions: ['png'] },
					{ name: 'JPEG image', extensions: ['jpg', 'jpeg'] }
				]);
			} else {
				assert.throws(() => editors.registerCustomEditorProvider(extension, 'save-filters-test', provider, {}), /customEditorSaveAsFilters/);
				assert.strictEqual(capabilities, undefined);
			}
		});
	}
});

suite('ExtHostCustomEditors backups', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const viewType = 'custom-document-backup-test';
	const resource = URI.file('/test/document');

	let editors: ExtHostCustomEditors;
	let backups: { readonly destination: string; readonly result: DeferredPromise<vscode.CustomDocumentBackup> }[];
	let deleted: string[];

	setup(() => {
		backups = [];
		deleted = [];
		const proxy = new class extends mock<MainThreadCustomEditorsShape>() {
			override $registerCustomEditorProvider(): void { }
			override $unregisterEditorProvider(): void { }
		};
		const storagePaths = new class extends mock<IExtensionStoragePaths>() {
			override workspaceValue() { return URI.file('/test/backups'); }
		};
		editors = new ExtHostCustomEditors(SingleProxyRPCProtocol(proxy), new class extends mock<ExtHostDocuments>() { }, storagePaths,
			new class extends mock<ExtHostWebviews>() { }, new class extends mock<ExtHostWebviewPanels>() { });
		const provider: vscode.CustomEditorProvider = {
			onDidChangeCustomDocument: Event.None,
			openCustomDocument: uri => ({ uri, dispose: () => { } }),
			resolveCustomEditor: () => { },
			saveCustomDocument: async () => { },
			saveCustomDocumentAs: async () => { },
			revertCustomDocument: async () => { },
			backupCustomDocument: (_document, context) => {
				const result = new DeferredPromise<vscode.CustomDocumentBackup>();
				backups.push({ destination: context.destination.toString(), result });
				return result.p;
			},
		};
		store.add(editors.registerCustomEditorProvider(nullExtensionDescription, viewType, provider, {}));
	});

	function completeBackup(index: number, id: string): void {
		backups[index].result.complete({ id, delete: () => deleted.push(id) });
	}

	test('discards a cancelled backup that finishes after a newer backup', async () => {
		await editors.$createCustomDocument(resource, viewType, undefined, undefined, CancellationToken.None);
		const cancellation = store.add(new CancellationTokenSource());
		const first = editors.$backup(resource, viewType, cancellation.token);
		cancellation.cancel();
		const second = editors.$backup(resource, viewType, CancellationToken.None);

		completeBackup(1, 'B');
		const secondId = await second;
		completeBackup(0, 'A');
		const firstResult = await first.then(id => id, error => isCancellationError(error) ? 'cancelled' : error);
		const deletedBeforeSave = [...deleted];
		await editors.$onSave(resource, viewType, CancellationToken.None);
		await editors.$disposeCustomDocument(resource, viewType);

		assert.deepStrictEqual({ firstResult, secondId, deletedBeforeSave, deletedAfterSave: deleted }, {
			firstResult: 'cancelled',
			secondId: 'B',
			deletedBeforeSave: ['A'],
			deletedAfterSave: ['A', 'B'],
		});
	});

	test('suggests a new UUID destination for every backup, also after reopening', async () => {
		for (let i = 0; i < 2; i++) {
			await editors.$createCustomDocument(resource, viewType, undefined, undefined, CancellationToken.None);
			const backup = editors.$backup(resource, viewType, CancellationToken.None);
			completeBackup(i, `backup-${i}`);
			await backup;
			await editors.$disposeCustomDocument(resource, viewType);
		}

		// A counter would restart in a new extension host and reuse the destination of a restored backup
		const names = backups.map(backup => basename(URI.parse(backup.destination)));
		assert.deepStrictEqual({ uuids: names.map(isUUID), distinct: names[0] !== names[1] }, { uuids: [true, true], distinct: true });
	});
});

suite('ExtHostCustomEditors outline', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const viewType = 'custom-document-outline-test';
	const resource = URI.file('/test/document');

	test('sends the symbols with ids in document order, and reveals only ids of the latest version', async () => {
		const changes: { version: number; symbols: ICustomEditorOutlineSymbol[] | undefined; activeSymbol: number }[] = [];
		const revealed: { name: string; preserveFocus: boolean }[] = [];
		const outlineChanged = store.add(new Emitter<void>());
		const introduction: vscode.CustomEditorOutlineSymbol = { name: 'Introduction', detail: 'Page 1', kind: SymbolKind.String };
		const methods: vscode.CustomEditorOutlineSymbol = { name: 'Methods', kind: SymbolKind.String, children: [{ name: 'Background', kind: SymbolKind.String }] };
		const outline = {
			symbols: [introduction, methods],
			activeSymbol: methods.children![0],
			onDidChange: outlineChanged.event,
			revealSymbol: ({ name }: vscode.CustomEditorOutlineSymbol, { preserveFocus }: { preserveFocus: boolean }) => { revealed.push({ name, preserveFocus }); },
		};
		const panel = new class extends mock<NonNullable<ReturnType<ExtHostWebviewPanels['getWebviewPanel']>>>() { override onDidDispose = Event.None; };
		const editors = new ExtHostCustomEditors(SingleProxyRPCProtocol(new class extends mock<MainThreadCustomEditorsShape>() {
			override $registerCustomEditorProvider(): void { }
			override $unregisterEditorProvider(): void { }
			override $onDidChangeCustomEditorOutline(_handle: string, version: number, symbols: ICustomEditorOutlineSymbol[] | undefined, activeSymbol: number): void {
				changes.push({ version, symbols, activeSymbol });
			}
		}), new class extends mock<ExtHostDocuments>() { }, undefined, new class extends mock<ExtHostWebviews>() { }, new class extends mock<ExtHostWebviewPanels>() {
			override getWebviewPanel() { return panel; }
		});
		const registration = store.add(editors.registerCustomEditorProvider({ ...nullExtensionDescription, enabledApiProposals: ['customEditorOutline'] }, viewType, {
			openCustomDocument: uri => ({ uri, dispose: () => { } }),
			resolveCustomEditor: () => { },
			resolveCustomEditorOutline: () => outline,
		}, {}));
		await editors.$createCustomDocument(resource, viewType, undefined, undefined, CancellationToken.None);
		await editors.$resolveCustomEditorOutline('panel', viewType, resource, CancellationToken.None);

		outline.activeSymbol = introduction;
		outlineChanged.fire();
		outlineChanged.fire();
		outline.symbols = [methods];
		outlineChanged.fire();
		await editors.$revealCustomEditorOutlineSymbol('panel', 1, 0, false);
		await editors.$revealCustomEditorOutlineSymbol('panel', 2, 1, true);
		// Unregistering the provider stops the outline, like disposing the panel
		registration.dispose();
		outline.activeSymbol = methods;
		outlineChanged.fire();
		await editors.$disposeCustomDocument(resource, viewType);

		const background = { id: 2, name: 'Background', detail: undefined, kind: LanguageSymbolKind.String, children: undefined };
		assert.deepStrictEqual({ changes, revealed }, {
			changes: [
				{
					version: 1, activeSymbol: 2, symbols: [
						{ id: 0, name: 'Introduction', detail: 'Page 1', kind: LanguageSymbolKind.String, children: undefined },
						{ id: 1, name: 'Methods', detail: undefined, kind: LanguageSymbolKind.String, children: [background] },
					]
				},
				{ version: 1, activeSymbol: 0, symbols: undefined },
				{ version: 2, activeSymbol: -1, symbols: [{ id: 0, name: 'Methods', detail: undefined, kind: LanguageSymbolKind.String, children: [{ ...background, id: 1 }] }] },
			],
			revealed: [{ name: 'Background', preserveFocus: true }],
		});
	});
});

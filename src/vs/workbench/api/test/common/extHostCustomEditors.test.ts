/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import type * as vscode from 'vscode';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { URI } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { nullExtensionDescription } from '../../../services/extensions/common/extensions.js';
import { MainThreadCustomEditorsShape } from '../../common/extHost.protocol.js';
import { ExtHostCustomEditors } from '../../common/extHostCustomEditors.js';
import { ExtHostDocuments } from '../../common/extHostDocuments.js';
import { CustomTextEditorInitialMode } from '../../common/extHostTypes.js';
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

		const initData = { title: 'Test', contentOptions: {}, options: {}, active: true, initialMode: 'edit' as const };
		await textEditors.$resolveCustomEditor(resource, 'h1', 'with-proposal', initData, 1, CancellationToken.None);
		await textEditors.$resolveCustomEditor(resource, 'h2', 'without-proposal', initData, 1, CancellationToken.None);

		assert.deepStrictEqual(received, [{ initialMode: CustomTextEditorInitialMode.Edit }, undefined]);
	});
});

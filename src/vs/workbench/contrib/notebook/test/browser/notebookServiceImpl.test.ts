/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { notebooksExtensionPoint } from '../../browser/notebookExtensionPoint.js';
import { NotebookProviderInfoStore } from '../../browser/services/notebookServiceImpl.js';
import { NotebookTextModel } from '../../common/model/notebookTextModel.js';
import { IResolvedNotebookEditorModel } from '../../common/notebookCommon.js';
import { INotebookEditorModelResolverService } from '../../common/notebookEditorModelResolverService.js';
import { NotebookProviderInfo } from '../../common/notebookProvider.js';
import { INotebookService } from '../../common/notebookService.js';
import { EditorResolverService } from '../../../../services/editor/browser/editorResolverService.js';
import { EditorInputFactoryObject, IEditorResolverService, RegisteredEditorPriority } from '../../../../services/editor/common/editorResolverService.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { IExtensionService, nullExtensionDescription } from '../../../../services/extensions/common/extensions.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';

suite('NotebookProviderInfoStore', function () {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite() as Pick<DisposableStore, 'add'>;

	test('Can\'t open untitled notebooks in test #119363', function () {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const store = new NotebookProviderInfoStore(
			new class extends mock<IStorageService>() {
				override get() { return ''; }
				override store() { }
				override getObject() { return {}; }
			},
			new class extends mock<IExtensionService>() {
				override onDidRegisterExtensions = Event.None;
			},
			disposables.add(instantiationService.createInstance(EditorResolverService)),
			new TestConfigurationService(),
			new class extends mock<IAccessibilityService>() {
				override onDidChangeScreenReaderOptimized: Event<void> = Event.None;
			},
			instantiationService,
			new class extends mock<IFileService>() {
				override hasProvider() { return true; }
			},
			new class extends mock<INotebookEditorModelResolverService>() { },
			new class extends mock<IUriIdentityService>() { }
		);
		disposables.add(store);

		const fooInfo = new NotebookProviderInfo({
			extension: nullExtensionDescription.identifier,
			id: 'foo',
			displayName: 'foo',
			selectors: [{ filenamePattern: '*.foo' }],
			priority: RegisteredEditorPriority.default,
			providerDisplayName: 'foo',
		});
		const barInfo = new NotebookProviderInfo({
			extension: nullExtensionDescription.identifier,
			id: 'bar',
			displayName: 'bar',
			selectors: [{ filenamePattern: '*.bar' }],
			priority: RegisteredEditorPriority.default,
			providerDisplayName: 'bar',
		});

		store.add(fooInfo);
		store.add(barInfo);

		assert.ok(store.get('foo'));
		assert.ok(store.get('bar'));
		assert.ok(!store.get('barfoo'));

		let providers = store.getContributedNotebook(URI.parse('file:///test/nb.foo'));
		assert.strictEqual(providers.length, 1);
		assert.strictEqual(providers[0] === fooInfo, true);

		providers = store.getContributedNotebook(URI.parse('file:///test/nb.bar'));
		assert.strictEqual(providers.length, 1);
		assert.strictEqual(providers[0] === barInfo, true);

		providers = store.getContributedNotebook(URI.parse('untitled:///Untitled-1'));
		assert.strictEqual(providers.length, 2);
		assert.strictEqual(providers[0] === fooInfo, true);
		assert.strictEqual(providers[1] === barInfo, true);

		providers = store.getContributedNotebook(URI.parse('untitled:///test/nb.bar'));
		assert.strictEqual(providers.length, 1);
		assert.strictEqual(providers[0] === barInfo, true);
	});

	for (const closeEditor of [true, false]) {
		test(`releases an untitled notebook when ${closeEditor ? 'its editor is closed' : 'it is disposed'}`, async function () {
			const resource = URI.parse('untitled:Untitled-1.foo');
			const onWillDisposeNotebook = disposables.add(new Emitter<void>());
			let references = 0;
			const modelResolverService = new class extends mock<INotebookEditorModelResolverService>() {
				override async resolve() {
					references++;
					return {
						object: upcastPartial<IResolvedNotebookEditorModel>({
							resource,
							notebook: upcastPartial<NotebookTextModel>({ onWillDispose: onWillDisposeNotebook.event })
						}),
						dispose: () => references--
					};
				}
			};
			// The handler of an extension point can only be set once
			const setHandler = sinon.stub(notebooksExtensionPoint, 'setHandler').returns(Disposable.None);
			disposables.add(toDisposable(() => setHandler.restore()));
			const factories: EditorInputFactoryObject[] = [];
			const instantiationService = workbenchInstantiationService(undefined, disposables);
			instantiationService.stub(INotebookService, new class extends mock<INotebookService>() {
				override onDidAddNotebookDocument = Event.None;
			});
			instantiationService.stub(INotebookEditorModelResolverService, modelResolverService);
			const store = disposables.add(new NotebookProviderInfoStore(
				new class extends mock<IStorageService>() {
					override get() { return ''; }
					override store() { }
					override getObject() { return {}; }
				},
				new class extends mock<IExtensionService>() {
					override onDidRegisterExtensions = Event.None;
				},
				new class extends mock<IEditorResolverService>() {
					override bufferChangeEvents(callback: Function) { callback(); }
					override registerEditor(...args: Parameters<IEditorResolverService['registerEditor']>) {
						factories.push(args[3]);
						return Disposable.None;
					}
				},
				new TestConfigurationService(),
				new class extends mock<IAccessibilityService>() {
					override onDidChangeScreenReaderOptimized: Event<void> = Event.None;
				},
				instantiationService,
				new class extends mock<IFileService>() { },
				modelResolverService,
				new class extends mock<IUriIdentityService>() { }
			));
			store.add(new NotebookProviderInfo({
				extension: nullExtensionDescription.identifier,
				id: 'foo',
				displayName: 'foo',
				selectors: [{ filenamePattern: '*.foo' }],
				priority: RegisteredEditorPriority.default,
				providerDisplayName: 'foo',
			}));

			const { editor } = await factories[0].createUntitledEditorInput!({ resource, forceUntitled: true }, upcastPartial<IEditorGroup>({}));
			disposables.add(editor);
			const referencesWhileOpen = references;
			if (closeEditor) {
				editor.dispose();
			} else {
				onWillDisposeNotebook.fire();
			}

			assert.deepStrictEqual({ referencesWhileOpen, references }, { referencesWhileOpen: 1, references: 0 });
		});
	}
});

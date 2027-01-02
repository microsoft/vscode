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

	async function openUntitledNotebook(isDirty = false) {
		const references = { acquired: 0, released: 0 };
		const onWillDispose = disposables.add(new Emitter<void>());
		const factories: EditorInputFactoryObject[] = [];
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(INotebookService, { onDidAddNotebookDocument: Event.None });
		instantiationService.stub(INotebookEditorModelResolverService, {
			async resolve() {
				references.acquired++;
				return {
					object: upcastPartial<IResolvedNotebookEditorModel>({
						resource: URI.parse('untitled:Untitled-1.foo'),
						isDirty: () => isDirty,
						notebook: upcastPartial<NotebookTextModel>({ onWillDispose: onWillDispose.event })
					}),
					dispose: () => references.released++
				};
			}
		});
		instantiationService.stub(IEditorResolverService, {
			bufferChangeEvents() { }, // don't load the notebook types of other tests
			registerEditor(...args: Parameters<IEditorResolverService['registerEditor']>) {
				factories.push(args[3]);
				return Disposable.None;
			}
		});
		// The handler of an extension point can only be set once
		const setHandler = sinon.stub(notebooksExtensionPoint, 'setHandler').returns(Disposable.None);
		disposables.add(toDisposable(() => setHandler.restore()));
		const store = disposables.add(instantiationService.createInstance(NotebookProviderInfoStore));
		store.add(new NotebookProviderInfo({
			extension: nullExtensionDescription.identifier,
			id: 'foo',
			displayName: 'foo',
			selectors: [{ filenamePattern: '*.foo' }],
			priority: RegisteredEditorPriority.default,
			providerDisplayName: 'foo',
		}));
		const open = async () => {
			const { editor } = await factories[0].createUntitledEditorInput!({ resource: undefined }, upcastPartial<IEditorGroup>({}));
			return disposables.add(editor);
		};
		return { references, onWillDispose, editor: await open(), open };
	}

	test('releases an untitled notebook when its editor is closed', async function () {
		const { references, editor } = await openUntitledNotebook();
		editor.dispose();
		assert.deepStrictEqual(references, { acquired: 1, released: 1 });
	});

	test('releases an untitled notebook when it is disposed', async function () {
		const { references, editor, onWillDispose, open } = await openUntitledNotebook();
		onWillDispose.fire();
		assert.deepStrictEqual(references, { acquired: 1, released: 1 });
		assert.notStrictEqual(await open(), editor);
	});

	test('keeps an untitled notebook with unsaved changes when its editor is closed', async function () {
		const { references, editor, onWillDispose } = await openUntitledNotebook(true);
		editor.dispose();
		assert.deepStrictEqual(references, { acquired: 1, released: 0 });
		onWillDispose.fire();
		assert.deepStrictEqual(references, { acquired: 1, released: 1 });
	});

	test('releases an untitled notebook that was opened twice when its editor is closed', async function () {
		const { references, editor, open } = await openUntitledNotebook();
		assert.strictEqual(await open(), editor);
		editor.dispose();
		assert.deepStrictEqual(references, { acquired: 2, released: 2 });
		assert.notStrictEqual(await open(), editor);
	});
});

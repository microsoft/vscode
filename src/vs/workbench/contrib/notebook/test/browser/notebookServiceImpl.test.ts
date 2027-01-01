/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { INotebookEditorContribution, notebooksExtensionPoint } from '../../browser/notebookExtensionPoint.js';
import { NotebookProviderInfoStore } from '../../browser/services/notebookServiceImpl.js';
import { INotebookEditorModelResolverService } from '../../common/notebookEditorModelResolverService.js';
import { NotebookProviderInfo } from '../../common/notebookProvider.js';
import { EditorResolverService } from '../../../../services/editor/browser/editorResolverService.js';
import { IEditorResolverService, RegisteredEditorPriority } from '../../../../services/editor/common/editorResolverService.js';
import { Memento } from '../../../../common/memento.js';
import { IExtensionService, nullExtensionDescription } from '../../../../services/extensions/common/extensions.js';
import { ExtensionPointUserDelta, IExtensionPointUser } from '../../../../services/extensions/common/extensionsRegistry.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';

suite('NotebookProviderInfoStore', function () {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite() as Pick<DisposableStore, 'add'>;

	teardown(() => {
		sinon.restore();
		Memento.clear(StorageScope.PROFILE);
	});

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

	test('does not keep the previous notebook types when the extensions change', function () {
		// The handler of an extension point can only be set once
		const setHandler = sinon.stub(notebooksExtensionPoint, 'setHandler');
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const store = disposables.add(instantiationService.createInstance(NotebookProviderInfoStore));
		const builtin = store.add(new NotebookProviderInfo({
			id: 'builtin',
			displayName: 'builtin',
			selectors: [],
			priority: RegisteredEditorPriority.default,
			providerDisplayName: 'builtin',
		}));
		const users = [upcastPartial<IExtensionPointUser<INotebookEditorContribution[]>>({
			description: nullExtensionDescription,
			value: [{ type: 'foo', displayName: 'foo' }]
		})];
		const getIds = () => Array.from(store, info => info.id);

		setHandler.firstCall.args[0](users, new ExtensionPointUserDelta(users, []));
		const afterChange = getIds();
		// The registration still works after the notebook types were added again
		builtin.dispose();
		const afterDispose = getIds();

		// Every registration that is still kept saves the memento when the store is disposed
		const saveMemento = sinon.spy(Memento.prototype, 'saveMemento');
		store.dispose();
		assert.deepStrictEqual(
			{ afterChange, afterDispose, saves: saveMemento.callCount },
			{ afterChange: ['builtin', 'foo'], afterDispose: ['foo'], saves: 0 }
		);
	});

	test('removes the editors together with the notebook type', function () {
		sinon.stub(notebooksExtensionPoint, 'setHandler');
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const store = disposables.add(instantiationService.createInstance(NotebookProviderInfoStore));
		const hasEditor = () => instantiationService.get(IEditorResolverService).getEditors().some(editor => editor.id === 'foo');

		const registration = store.add(new NotebookProviderInfo({
			extension: nullExtensionDescription.identifier,
			id: 'foo',
			displayName: 'foo',
			selectors: [{ filenamePattern: '*.foo' }],
			priority: RegisteredEditorPriority.default,
			providerDisplayName: 'foo',
		}));
		const beforeDispose = hasEditor();
		registration.dispose();

		assert.deepStrictEqual({ beforeDispose, afterDispose: hasEditor() }, { beforeDispose: true, afterDispose: false });
	});

	test('disposing a registration twice does not remove a new notebook type with the same id', function () {
		sinon.stub(notebooksExtensionPoint, 'setHandler');
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const store = disposables.add(instantiationService.createInstance(NotebookProviderInfoStore));
		const createInfo = () => new NotebookProviderInfo({
			id: 'foo',
			displayName: 'foo',
			selectors: [],
			priority: RegisteredEditorPriority.default,
			providerDisplayName: 'foo',
		});

		const registration = store.add(createInfo());
		registration.dispose();
		store.add(createInfo());
		registration.dispose();

		assert.deepStrictEqual(Array.from(store, info => info.id), ['foo']);
	});
});

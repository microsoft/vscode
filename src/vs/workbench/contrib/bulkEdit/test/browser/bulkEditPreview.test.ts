/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { AsyncDataTree } from '../../../../../base/browser/ui/tree/asyncDataTree.js';
import { Event } from '../../../../../base/common/event.js';
import { FuzzyScore } from '../../../../../base/common/filters.js';
import { Schemas } from '../../../../../base/common/network.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { mock } from '../../../../test/common/workbenchTestServices.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { URI } from '../../../../../base/common/uri.js';
import { BulkEditPreviewProvider, BulkFileOperations } from '../../browser/preview/bulkEditPreview.js';
import { BulkEditAccessibilityProvider, BulkEditDataSource, BulkEditDelegate, BulkEditElement, BulkEditIdentityProvider, CategoryElement, CategoryElementRenderer } from '../../browser/preview/bulkEditTree.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { ResourceFileEdit, ResourceTextEdit } from '../../../../../editor/browser/services/bulkEditService.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

suite('BulkEditPreview', function () {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let instaService: IInstantiationService;

	setup(function () {

		const fileService: IFileService = new class extends mock<IFileService>() {
			override onDidFilesChange = Event.None;
			override async exists() {
				return true;
			}
		};

		const modelService: IModelService = new class extends mock<IModelService>() {
			override getModel() {
				return null;
			}
			override getModels() {
				return [];
			}
		};

		instaService = new InstantiationService(new ServiceCollection(
			[IFileService, fileService],
			[IModelService, modelService],
		));
	});

	test('one needsConfirmation unchecks all of file', async function () {

		const edits = [
			new ResourceFileEdit(undefined, URI.parse('some:///uri1'), undefined, { label: 'cat1', needsConfirmation: true }),
			new ResourceFileEdit(URI.parse('some:///uri1'), URI.parse('some:///uri2'), undefined, { label: 'cat2', needsConfirmation: false }),
		];

		const ops = await instaService.invokeFunction(BulkFileOperations.create, edits);
		store.add(ops);
		assert.strictEqual(ops.fileOperations.length, 1);
		assert.strictEqual(ops.checked.isChecked(edits[0]), false);
	});

	test('has categories', async function () {

		const edits = [
			new ResourceFileEdit(undefined, URI.parse('some:///uri1'), undefined, { label: 'uri1', needsConfirmation: true }),
			new ResourceFileEdit(undefined, URI.parse('some:///uri2'), undefined, { label: 'uri2', needsConfirmation: false }),
		];


		const ops = await instaService.invokeFunction(BulkFileOperations.create, edits);
		store.add(ops);
		assert.strictEqual(ops.categories.length, 2);
		assert.strictEqual(ops.categories[0].metadata.label, 'uri1'); // unconfirmed!
		assert.strictEqual(ops.categories[1].metadata.label, 'uri2');
	});

	function textEdit(file: string, label: string) {
		return new ResourceTextEdit(URI.from({ scheme: Schemas.inMemory, path: `/${file}` }), { text: label, range: new Range(1, 1, 1, 1) }, undefined, { label, needsConfirmation: true });
	}

	test('clicking a collapsed category completes partial selection and only toggles its own edits', async () => {
		const edits = [textEdit('one', 'Imports'), textEdit('two', 'Imports'), textEdit('one', 'References')];
		const ops = store.add(await instaService.invokeFunction(BulkFileOperations.create, edits));
		ops.checked.updateChecked(edits[0], true);
		const services = workbenchInstantiationService(undefined, store);
		const source = services.createInstance(BulkEditDataSource);
		source.groupByFile = false;
		const container = document.createElement('div');
		const tree = store.add(new AsyncDataTree<BulkFileOperations, BulkEditElement, FuzzyScore>('test', container, new BulkEditDelegate(), [services.createInstance(CategoryElementRenderer)], source, {
			accessibilityProvider: services.createInstance(BulkEditAccessibilityProvider),
			identityProvider: new BulkEditIdentityProvider(),
		}));
		tree.layout(200);
		await tree.setInput(ops);
		const row = (label: string) => container.querySelector<HTMLElement>(`.monaco-list-row[aria-label="${label}"]`)!;
		const checkbox = (label: string) => row(label).querySelector<HTMLElement>('.edit-checkbox')!;
		assert.deepStrictEqual([row('Imports').ariaExpanded, row('Imports').ariaChecked, checkbox('Imports').ariaHidden], ['false', 'mixed', 'true']);
		checkbox('Imports').click();
		await tree.updateChildren();
		assert.deepStrictEqual([row('Imports').ariaChecked, ops.getWorkspaceEdit()], ['true', edits.slice(0, 2)]);
		checkbox('References').click();
		checkbox('Imports').click();
		assert.deepStrictEqual(ops.getWorkspaceEdit(), [edits[2]]);
	});

	test('categories skip unavailable edits and clear edits that depend on a deselected file creation', async () => {
		const text = textEdit('new', 'Text');
		const create = new ResourceFileEdit(undefined, text.resource, undefined, { label: 'Create', needsConfirmation: true });
		const ops = store.add(await instaService.invokeFunction(BulkFileOperations.create, [create, text]));
		const [files, changes] = ops.categories.map(category => new CategoryElement(ops, category));
		changes.setChecked(true);
		assert.deepStrictEqual([changes.getCheckState(), ops.getWorkspaceEdit()], [undefined, []]);
		files.setChecked(true);
		assert.deepStrictEqual([changes.getCheckState(), ops.getWorkspaceEdit()], [false, [create]]);
		changes.setChecked(true);
		assert.deepStrictEqual(ops.getWorkspaceEdit(), [create, text]);
		files.setChecked(false);
		assert.deepStrictEqual([changes.getCheckState(), ops.getWorkspaceEdit()], [undefined, []]);
	});

	test('a category toggle refreshes every affected preview model in one batch', async () => {
		const services = workbenchInstantiationService(undefined, store);
		const edits = [textEdit('one', 'Imports'), textEdit('two', 'Imports')];
		for (const edit of edits) {
			store.add(services.get(IModelService).createModel('', null, edit.resource));
		}
		const ops = store.add(await services.invokeFunction(BulkFileOperations.create, edits));
		const provider = store.add(services.createInstance(BulkEditPreviewProvider, ops));
		const models = await Promise.all(edits.map(edit => provider.provideTextContent(provider.asPreviewUri(edit.resource))));
		const group = new CategoryElement(ops, ops.categories[0]);
		const batches: number[] = [];
		store.add(ops.checked.onDidChange(changes => batches.push(changes.length)));
		const toggle = async (checked: boolean) => {
			const updates = models.map(model => Event.toPromise(listener => model!.onDidChangeContent(listener)));
			group.setChecked(checked);
			await Promise.all(updates);
			return models.map(model => model!.getValue());
		};
		const selected = await toggle(true);
		const cleared = await toggle(false);
		const released = Promise.all(models.map(model => Event.toPromise(model!.onWillDispose)));
		provider.dispose();
		await released;
		assert.deepStrictEqual({ selected, cleared, batches }, { selected: ['Imports', 'Imports'], cleared: ['', ''], batches: [2, 2] });
	});

	test('has not categories', async function () {

		const edits = [
			new ResourceFileEdit(undefined, URI.parse('some:///uri1'), undefined, { label: 'uri1', needsConfirmation: true }),
			new ResourceFileEdit(undefined, URI.parse('some:///uri2'), undefined, { label: 'uri1', needsConfirmation: false }),
		];

		const ops = await instaService.invokeFunction(BulkFileOperations.create, edits);
		store.add(ops);
		assert.strictEqual(ops.categories.length, 1);
		assert.strictEqual(ops.categories[0].metadata.label, 'uri1'); // unconfirmed!
		assert.strictEqual(ops.categories[0].metadata.label, 'uri1');
	});

	test('category selection', async function () {

		const edits = [
			new ResourceFileEdit(undefined, URI.parse('some:///uri1'), undefined, { label: 'C1', needsConfirmation: false }),
			new ResourceTextEdit(URI.parse('some:///uri2'), { text: 'foo', range: new Range(1, 1, 1, 1) }, undefined, { label: 'C2', needsConfirmation: false }),
		];


		const ops = await instaService.invokeFunction(BulkFileOperations.create, edits);
		store.add(ops);

		assert.strictEqual(ops.checked.isChecked(edits[0]), true);
		assert.strictEqual(ops.checked.isChecked(edits[1]), true);

		assert.ok(edits === ops.getWorkspaceEdit());

		// NOT taking to create, but the invalid text edit will
		// go through
		ops.checked.updateChecked(edits[0], false);
		const newEdits = ops.getWorkspaceEdit();
		assert.ok(edits !== newEdits);

		assert.strictEqual(edits.length, 2);
		assert.strictEqual(newEdits.length, 1);
	});

	test('fix bad metadata', async function () {

		// bogous edit that wants creation to be confirmed, but not it's textedit-child...

		const edits = [
			new ResourceFileEdit(undefined, URI.parse('some:///uri1'), undefined, { label: 'C1', needsConfirmation: true }),
			new ResourceTextEdit(URI.parse('some:///uri1'), { text: 'foo', range: new Range(1, 1, 1, 1) }, undefined, { label: 'C2', needsConfirmation: false })
		];

		const ops = await instaService.invokeFunction(BulkFileOperations.create, edits);
		store.add(ops);

		assert.strictEqual(ops.checked.isChecked(edits[0]), false);
		assert.strictEqual(ops.checked.isChecked(edits[1]), false);
	});
});

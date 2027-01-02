/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ResourceTextEdit } from '../../../../../editor/browser/services/bulkEditService.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { IResolvedTextEditorModel, ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { createModelServices, instantiateTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { IUndoRedoService, UndoRedoGroup } from '../../../../../platform/undoRedo/common/undoRedo.js';
import { BulkTextEdits } from '../../browser/bulkTextEdits.js';

suite('BulkTextEdits', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let services: ReturnType<typeof createModelServices>;
	setup(() => {
		services = createModelServices(store.add(new DisposableStore()));
	});

	function prepare(resolve: ITextModelService['createModelReference'], token = CancellationToken.None) {
		const undoRedo = services.get(IUndoRedoService);
		const edits = Array.from({ length: 70 }, (_, i) => new ResourceTextEdit(URI.file('/' + i), { range: new Range(1, 1, 1, 4), text: 'new' }));
		return new BulkTextEdits('Replace', 'test', undefined, UndoRedoGroup.None, undefined, { report() { } }, token,
			edits, true, true, upcastPartial({}), upcastPartial({}), upcastPartial<ITextModelService>({ createModelReference: resolve }), undoRedo);
	}

	test('bounds concurrent opens and still applies the entire edit in one undo step', async () => {
		const models = Array.from({ length: 70 }, (_, i) => store.add(instantiateTextModel(services, 'old', null, undefined, URI.file('/' + i))));
		let active = 0;
		let peak = 0;
		let disposed = 0;
		const edits = prepare(async uri => {
			peak = Math.max(peak, ++active);
			await Promise.resolve();
			active--;
			return { object: upcastPartial<IResolvedTextEditorModel>({ textEditorModel: models[Number(uri.path.slice(1))] }), dispose: () => disposed++ };
		});
		const resources = await edits.apply();
		assert.strictEqual(resources.length, models.length);
		assert.strictEqual(disposed, models.length);
		assert.strictEqual(peak, 32);
		assert.ok(models.every(model => model.getValue() === 'new'));
		await models[0].undo();
		assert.ok(models.every(model => model.getValue() === 'old'));
		await models[0].redo();
		assert.ok(models.every(model => model.getValue() === 'new'));
	});

	test('disposes even late references if another resolution fails', async () => {
		let resolved = 0;
		let disposed = 0;
		const edits = prepare(async uri => {
			if (uri.path === '/1') {
				throw new Error('Failed to open');
			}
			await Promise.resolve();
			resolved++;
			return { object: upcastPartial<IResolvedTextEditorModel>({ textEditorModel: upcastPartial<ITextModel>({ uri }) }), dispose: () => disposed++ };
		});
		await assert.rejects(edits.apply(), /Failed to open/);
		assert.ok(resolved > 0);
		assert.strictEqual(disposed, resolved);
	});

	test('cancellation skips queued opens and disposes in-flight references without applying', async () => {
		const source = store.add(new CancellationTokenSource());
		let opened = 0;
		let disposed = 0;
		const edits = prepare(async uri => {
			opened++;
			await Promise.resolve();
			source.cancel();
			return { object: upcastPartial<IResolvedTextEditorModel>({ textEditorModel: upcastPartial<ITextModel>({ uri }) }), dispose: () => disposed++ };
		}, source.token);
		assert.deepStrictEqual(await edits.apply(), []);
		assert.strictEqual(opened, 32);
		assert.strictEqual(disposed, opened);
	});
});

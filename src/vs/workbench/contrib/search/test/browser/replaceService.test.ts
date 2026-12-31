/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceSet } from '../../../../../base/common/map.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/virtualScheduling/index.js';
import { IBulkEditService } from '../../../../../editor/browser/services/bulkEditService.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { IFilesConfigurationService } from '../../../../services/filesConfiguration/common/filesConfigurationService.js';
import { ITextFileEditorModel, ITextFileEditorModelManager, ITextFileService } from '../../../../services/textfile/common/textfiles.js';
import { NotebookTextModel } from '../../../notebook/common/model/notebookTextModel.js';
import { CellUri, IResolvedNotebookEditorModel } from '../../../notebook/common/notebookCommon.js';
import { INotebookEditorModelResolverService } from '../../../notebook/common/notebookEditorModelResolverService.js';
import { INotebookService } from '../../../notebook/common/notebookService.js';
import { ReplaceService } from '../../browser/replaceService.js';
import { ISearchTreeFileMatch, ISearchTreeMatch, MATCH_PREFIX } from '../../browser/searchTreeModel/searchTreeCommon.js';

suite('ReplaceService', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function file(resource: URI, count = 1): ISearchTreeFileMatch {
		const result: ISearchTreeFileMatch = upcastPartial<ISearchTreeFileMatch>({
			resource,
			count: () => count,
			matches: () => Array.from({ length: count }, (_, i) => upcastPartial<ISearchTreeMatch>({
				id: () => MATCH_PREFIX + i,
				parent: () => result,
				replaceString: 'new',
				range: () => new Range(i + 1, 1, i + 1, 4)
			}))
		});
		return result;
	}

	function service(
		get: (uri: URI) => ITextFileEditorModel | undefined,
		notebooks = upcastPartial<INotebookEditorModelResolverService>({}),
		getNotebookTextModel: INotebookService['getNotebookTextModel'] = () => undefined
	) {
		const applied: number[] = [];
		const autoSaveDisabled = new ResourceSet();
		const bulkEditorService = upcastPartial<IBulkEditService>({
			apply: async edits => {
				assert.ok(Array.isArray(edits));
				applied.push(edits.length);
				return { isApplied: true, ariaSummary: '' };
			}
		});
		const replaceService = new ReplaceService(
			upcastPartial<ITextFileService>({ files: upcastPartial<ITextFileEditorModelManager>({ get }) }),
			upcastPartial({}), upcastPartial({}),
			bulkEditorService,
			upcastPartial({}), notebooks, upcastPartial<INotebookService>({ getNotebookTextModel }),
			upcastPartial<IFilesConfigurationService>({
				disableAutoSave: resource => {
					assert.ok(URI.isUri(resource));
					assert.ok(!autoSaveDisabled.has(resource));
					autoSaveDisabled.add(resource);
					return toDisposable(() => autoSaveDisabled.delete(resource));
				}
			})
		);
		return { replaceService, bulkEditorService, applied, autoSaveDisabled };
	}

	test('applies one bulk edit and limits concurrent saves across distinct files', async () => {
		let active = 0;
		let peak = 0;
		const saved: string[] = [];
		const { replaceService, applied } = service(uri => upcastPartial<ITextFileEditorModel>({
			textEditorModel: upcastPartial<ITextModel>({ isDisposed: () => false, getVersionId: () => 1 }),
			save: async options => {
				assert.strictEqual(options?.source, 'searchReplace.source');
				saved.push(uri.toString());
				peak = Math.max(peak, ++active);
				await Promise.resolve();
				active--;
				return true;
			}
		}));
		const files = Array.from({ length: 50 }, (_, i) => file(URI.file('/' + i), 3));
		await replaceService.replace(files);
		assert.deepStrictEqual(applied, [150]);
		assert.strictEqual(peak, 16);
		assert.deepStrictEqual(saved, files.map(f => f.resource.toString()));
	});

	test('overlaps writes while bounding both save participants and pending saves', () => runWithFakedTimers({}, async () => {
		const writes = timeout(10);
		let active = 0;
		let peak = 0;
		let formatting = 0;
		let peakFormatting = 0;
		let completed = 0;
		const { replaceService, autoSaveDisabled } = service(uri => upcastPartial<ITextFileEditorModel>({
			textEditorModel: upcastPartial<ITextModel>({ isDisposed: () => false, getVersionId: () => 1 }),
			save: async options => {
				peak = Math.max(peak, ++active);
				peakFormatting = Math.max(peakFormatting, ++formatting);
				await Promise.resolve();
				formatting--;
				options?.onWillWrite?.();
				await writes;
				assert.ok(autoSaveDisabled.has(uri));
				active--;
				completed++;
				if (uri.path === '/0') {
					throw new Error('Write failed');
				}
				return true;
			}
		}));
		const files = Array.from({ length: 150 }, (_, i) => file(URI.file('/' + i)));
		await assert.rejects(replaceService.replace(files), /Write failed/);
		assert.strictEqual(peakFormatting, 16);
		assert.strictEqual(peak, 128);
		assert.strictEqual(completed, files.length);
		assert.strictEqual(autoSaveDisabled.size, 0);
	}));

	test('keeps a queued file dirty for format on save when earlier saves exceed the auto-save delay', () => runWithFakedTimers({}, async () => {
		const queued = URI.file('/queued');
		let dirty = true;
		let formatted = false;
		const { replaceService, autoSaveDisabled } = service(uri => upcastPartial<ITextFileEditorModel>({
			textEditorModel: upcastPartial<ITextModel>({ isDisposed: () => false, getVersionId: () => 1 }),
			save: async () => {
				if (uri.path === queued.path) {
					formatted = dirty;
					dirty = false;
				} else {
					await timeout(20);
				}
				return true;
			}
		}));

		const files = Array.from({ length: 16 }, (_, i) => file(URI.file('/' + i)));
		const replacing = replaceService.replace([...files, file(queued)]);
		await timeout(10);
		assert.ok(dirty, 'The last file should still be waiting for a save slot');
		if (!autoSaveDisabled.has(queued)) {
			dirty = false; // Auto-save skips formatting and a subsequent explicit save skips clean files.
		}
		await replacing;
		assert.ok(formatted);
		assert.strictEqual(autoSaveDisabled.size, 0);
	}));

	test('restores auto-save when applying the replacements fails', async () => {
		const target = URI.file('/target');
		const { replaceService, bulkEditorService, autoSaveDisabled } = service(() => undefined);
		let disabledDuringEdit = false;
		bulkEditorService.apply = async () => {
			disabledDuringEdit = autoSaveDisabled.has(target);
			throw new Error('Edit failed');
		};

		await assert.rejects(replaceService.replace([file(target)]), /Edit failed/);
		assert.ok(disabledDuringEdit);
		assert.strictEqual(autoSaveDisabled.size, 0);
	});

	test('does not save subsequent user edits while a file waits for its turn', async () => {
		let version = 1;
		const saved: string[] = [];
		const { replaceService } = service(uri => upcastPartial<ITextFileEditorModel>({
			textEditorModel: upcastPartial<ITextModel>({ isDisposed: () => false, getVersionId: () => uri.path === '/16' ? version : 1 }),
			save: async () => {
				saved.push(uri.path);
				await Promise.resolve();
				if (uri.path === '/0') {
					version++;
				}
				return true;
			}
		}));
		await replaceService.replace(Array.from({ length: 18 }, (_, i) => file(URI.file('/' + i))));
		assert.strictEqual(saved.length, 17);
		assert.ok(saved.includes('/17'));
		assert.ok(!saved.includes('/16'));
	});

	test('skips a notebook reopened while resolving it and releases the reference', async () => {
		const notebook = upcastPartial<NotebookTextModel>({ versionId: 1 });
		let disposed = false;
		const { replaceService } = service(() => undefined, upcastPartial<INotebookEditorModelResolverService>({
			resolve: async () => ({
				object: upcastPartial<IResolvedNotebookEditorModel>({
					notebook: upcastPartial<NotebookTextModel>({ versionId: 1 }),
					save: async () => assert.fail('A reopened notebook must not be saved')
				}),
				dispose: () => { disposed = true; }
			})
		}), () => notebook);
		await replaceService.replace([file(CellUri.generate(URI.file('/book.ipynb'), 1))]);
		assert.ok(disposed);
	});

	test('drains queued saves before reporting an error', async () => {
		let completed = 0;
		const { replaceService, autoSaveDisabled } = service(() => upcastPartial<ITextFileEditorModel>({
			textEditorModel: upcastPartial<ITextModel>({ isDisposed: () => false, getVersionId: () => 1 }),
			save: async () => {
				await Promise.resolve();
				if (++completed === 1) {
					throw new Error('Text save failed');
				}
				return true;
			}
		}));
		await assert.rejects(replaceService.replace(Array.from({ length: 50 }, (_, i) => file(URI.file('/' + i)))), /Text save failed/);
		assert.strictEqual(completed, 50);
		assert.strictEqual(autoSaveDisabled.size, 0);
	});

	test('saves a notebook once across cells and releases it on failure', async () => {
		const notebook = URI.file('/book.ipynb');
		let disposed = 0;
		let saves = 0;
		const { replaceService, applied, autoSaveDisabled } = service(() => undefined, upcastPartial<INotebookEditorModelResolverService>({
			resolve: async resource => {
				assert.ok(autoSaveDisabled.has(notebook));
				assert.strictEqual(resource.toString(), notebook.toString());
				return {
					object: upcastPartial<IResolvedNotebookEditorModel>({
						save: async () => {
							saves++;
							throw new Error('Notebook save failed');
						}
					}),
					dispose: () => disposed++
				};
			}
		}));
		await assert.rejects(replaceService.replace([
			file(CellUri.generate(notebook, 1), 2), file(CellUri.generate(notebook, 2))
		]), /Notebook save failed/);
		assert.deepStrictEqual(applied, [3]);
		assert.strictEqual(saves, 1);
		assert.strictEqual(disposed, 1);
		assert.strictEqual(autoSaveDisabled.size, 0);
	});
});

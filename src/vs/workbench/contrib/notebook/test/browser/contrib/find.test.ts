/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spy } from 'sinon';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { EndOfLinePreference, FindMatch, ITextBuffer, ValidAnnotatedEditOperation } from '../../../../../../editor/common/model.js';
import { USUAL_WORD_SEPARATORS } from '../../../../../../editor/common/core/wordHelper.js';
import { ILanguageService } from '../../../../../../editor/common/languages/language.js';
import { FindReplaceState } from '../../../../../../editor/contrib/find/browser/findState.js';
import { IConfigurationService, IConfigurationValue } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../../platform/hover/test/browser/nullHoverService.js';
import { IWorkspaceTrustManagementService } from '../../../../../../platform/workspace/common/workspaceTrust.js';
import { IWebviewElement } from '../../../../webview/browser/webview.js';
import { NotebookFindFilters } from '../../../browser/contrib/find/findFilters.js';
import { CellFindMatchModel, FindModel } from '../../../browser/contrib/find/findModel.js';
import { NotebookFindContrib } from '../../../browser/contrib/find/notebookFindWidget.js';
import { IActiveNotebookEditor, ICellModelDecorations, ICellModelDeltaDecorations } from '../../../browser/notebookBrowser.js';
import { BackLayerWebView, INotebookDelegateForWebview } from '../../../browser/view/renderers/backLayerWebView.js';
import { IDidFindMessage, IFindMatch, IFindMessage } from '../../../browser/view/renderers/webviewMessages.js';
import { NotebookViewModel } from '../../../browser/viewModel/notebookViewModelImpl.js';
import { CellEditType, CellKind } from '../../../common/notebookCommon.js';
import { TestCell, withTestNotebook } from '../testNotebookEditor.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';

suite('Notebook Find', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const configurationValue: IConfigurationValue<any> = {
		value: USUAL_WORD_SEPARATORS
	};
	const configurationService = new class extends TestConfigurationService {
		override inspect() {
			return configurationValue;
		}
	}();

	const setupEditorForTest = (editor: IActiveNotebookEditor, viewModel: NotebookViewModel) => {
		editor.changeModelDecorations = (callback) => {
			return callback({
				deltaDecorations: (oldDecorations: ICellModelDecorations[], newDecorations: ICellModelDeltaDecorations[]) => {
					const ret: ICellModelDecorations[] = [];
					newDecorations.forEach(dec => {
						const cell = viewModel.viewCells.find(cell => cell.handle === dec.ownerId);
						const decorations = cell?.deltaModelDecorations([], dec.decorations) ?? [];

						if (decorations.length > 0) {
							ret.push({ ownerId: dec.ownerId, decorations: decorations });
						}
					});

					return ret;
				}
			});
		};
	};

	test('Update find matches basics', async function () {
		await withTestNotebook(
			[
				['# header 1', 'markdown', CellKind.Markup, [], {}],
				['paragraph 1', 'markdown', CellKind.Markup, [], {}],
				['paragraph 2', 'markdown', CellKind.Markup, [], {}],
			],
			async (editor, viewModel, _ds, accessor) => {
				accessor.stub(IConfigurationService, configurationService);
				const state = disposables.add(new FindReplaceState<NotebookFindFilters>());
				const model = disposables.add(new FindModel(editor, state, accessor.get(IConfigurationService)));

				const found = new Promise<boolean>(resolve => disposables.add(state.onFindReplaceStateChange(e => {
					if (e.matchesCount) { resolve(true); }
				})));
				state.change({ isRevealed: true }, true);
				state.change({ searchString: '1' }, true);
				await found;
				assert.strictEqual(model.findMatches.length, 2);
				assert.strictEqual(model.currentMatch, 0);
				model.find({ previous: false });
				assert.strictEqual(model.currentMatch, 1);
				model.find({ previous: false });
				assert.strictEqual(model.currentMatch, 0);
				model.find({ previous: false });
				assert.strictEqual(model.currentMatch, 1);

				assert.strictEqual(editor.textModel.length, 3);

				const found2 = new Promise<boolean>(resolve => disposables.add(state.onFindReplaceStateChange(e => {
					if (e.matchesCount) { resolve(true); }
				})));
				editor.textModel.applyEdits([{
					editType: CellEditType.Replace, index: 3, count: 0, cells: [
						disposables.add(new TestCell(viewModel.viewType, 3, '# next paragraph 1', 'markdown', CellKind.Code, [], accessor.get(ILanguageService))),
					]
				}], true, undefined, () => undefined, undefined, true);
				await found2;
				assert.strictEqual(editor.textModel.length, 4);
				assert.strictEqual(model.findMatches.length, 3);
				assert.strictEqual(model.currentMatch, 1);
			});
	});

	test('Update find matches basics 2', async function () {
		await withTestNotebook(
			[
				['# header 1', 'markdown', CellKind.Markup, [], {}],
				['paragraph 1.1', 'markdown', CellKind.Markup, [], {}],
				['paragraph 1.2', 'markdown', CellKind.Markup, [], {}],
				['paragraph 1.3', 'markdown', CellKind.Markup, [], {}],
				['paragraph 2', 'markdown', CellKind.Markup, [], {}],
			],
			async (editor, viewModel, _ds, accessor) => {
				setupEditorForTest(editor, viewModel);
				accessor.stub(IConfigurationService, configurationService);
				const state = disposables.add(new FindReplaceState<NotebookFindFilters>());
				const model = disposables.add(new FindModel(editor, state, accessor.get(IConfigurationService)));
				const found = new Promise<boolean>(resolve => disposables.add(state.onFindReplaceStateChange(e => {
					if (e.matchesCount) { resolve(true); }
				})));
				state.change({ isRevealed: true }, true);
				state.change({ searchString: '1' }, true);
				await found;
				// find matches is not necessarily find results
				assert.strictEqual(model.findMatches.length, 4);
				assert.strictEqual(model.currentMatch, 0);
				model.find({ previous: false });
				assert.strictEqual(model.currentMatch, 1);
				model.find({ previous: false });
				assert.strictEqual(model.currentMatch, 2);
				model.find({ previous: false });
				assert.strictEqual(model.currentMatch, 3);

				const found2 = new Promise<boolean>(resolve => disposables.add(state.onFindReplaceStateChange(e => {
					if (e.matchesCount) { resolve(true); }
				})));
				editor.textModel.applyEdits([{
					editType: CellEditType.Replace, index: 2, count: 1, cells: []
				}], true, undefined, () => undefined, undefined, true);
				await found2;
				assert.strictEqual(model.findMatches.length, 3);

				assert.strictEqual(model.currentMatch, 0);
				model.find({ previous: true });
				assert.strictEqual(model.currentMatch, 3);
				model.find({ previous: false });
				assert.strictEqual(model.currentMatch, 0);
				model.find({ previous: false });
				assert.strictEqual(model.currentMatch, 1);
				model.find({ previous: false });
				assert.strictEqual(model.currentMatch, 2);
			});
	});

	test('Update find matches basics 3', async function () {
		await withTestNotebook(
			[
				['# header 1', 'markdown', CellKind.Markup, [], {}],
				['paragraph 1.1', 'markdown', CellKind.Markup, [], {}],
				['paragraph 1.2', 'markdown', CellKind.Markup, [], {}],
				['paragraph 1.3', 'markdown', CellKind.Markup, [], {}],
				['paragraph 2', 'markdown', CellKind.Markup, [], {}],
			],
			async (editor, viewModel, _ds, accessor) => {
				setupEditorForTest(editor, viewModel);
				accessor.stub(IConfigurationService, configurationService);
				const state = disposables.add(new FindReplaceState<NotebookFindFilters>());
				const model = disposables.add(new FindModel(editor, state, accessor.get(IConfigurationService)));
				const found = new Promise<boolean>(resolve => disposables.add(state.onFindReplaceStateChange(e => {
					if (e.matchesCount) { resolve(true); }
				})));
				state.change({ isRevealed: true }, true);
				state.change({ searchString: '1' }, true);
				await found;
				// find matches is not necessarily find results
				assert.strictEqual(model.findMatches.length, 4);
				assert.strictEqual(model.currentMatch, 0);
				model.find({ previous: true });
				assert.strictEqual(model.currentMatch, 4);

				const found2 = new Promise<boolean>(resolve => disposables.add(state.onFindReplaceStateChange(e => {
					if (e.matchesCount) { resolve(true); }
				})));
				editor.textModel.applyEdits([{
					editType: CellEditType.Replace, index: 2, count: 1, cells: []
				}], true, undefined, () => undefined, undefined, true);
				await found2;
				assert.strictEqual(model.findMatches.length, 3);
				assert.strictEqual(model.currentMatch, 0);
				model.find({ previous: true });
				assert.strictEqual(model.currentMatch, 3);
				model.find({ previous: true });
				assert.strictEqual(model.currentMatch, 2);
			});
	});

	test('Update find matches, #112748', async function () {
		await withTestNotebook(
			[
				['# header 1', 'markdown', CellKind.Markup, [], {}],
				['paragraph 1.1', 'markdown', CellKind.Markup, [], {}],
				['paragraph 1.2', 'markdown', CellKind.Markup, [], {}],
				['paragraph 1.3', 'markdown', CellKind.Markup, [], {}],
				['paragraph 2', 'markdown', CellKind.Markup, [], {}],
			],
			async (editor, viewModel, _ds, accessor) => {
				setupEditorForTest(editor, viewModel);
				accessor.stub(IConfigurationService, configurationService);
				const state = disposables.add(new FindReplaceState<NotebookFindFilters>());
				const model = disposables.add(new FindModel(editor, state, accessor.get(IConfigurationService)));
				const found = new Promise<boolean>(resolve => disposables.add(state.onFindReplaceStateChange(e => {
					if (e.matchesCount) { resolve(true); }
				})));
				state.change({ isRevealed: true }, true);
				state.change({ searchString: '1' }, true);
				await found;
				// find matches is not necessarily find results
				assert.strictEqual(model.findMatches.length, 4);
				assert.strictEqual(model.currentMatch, 0);
				model.find({ previous: false });
				model.find({ previous: false });
				model.find({ previous: false });
				assert.strictEqual(model.currentMatch, 3);
				const found2 = new Promise<boolean>(resolve => disposables.add(state.onFindReplaceStateChange(e => {
					if (e.matchesCount) { resolve(true); }
				})));
				(viewModel.viewCells[1].textBuffer as ITextBuffer).applyEdits([
					new ValidAnnotatedEditOperation(null, new Range(1, 1, 1, 14), '', false, false, false)
				], false, true);
				// cell content updates, recompute
				model.research();
				await found2;
				assert.strictEqual(model.currentMatch, 1);
			});
	});

	test('Reset when match not found, #127198', async function () {
		await withTestNotebook(
			[
				['# header 1', 'markdown', CellKind.Markup, [], {}],
				['paragraph 1', 'markdown', CellKind.Markup, [], {}],
				['paragraph 2', 'markdown', CellKind.Markup, [], {}],
			],
			async (editor, viewModel, _ds, accessor) => {
				accessor.stub(IConfigurationService, configurationService);
				const state = disposables.add(new FindReplaceState<NotebookFindFilters>());
				const model = disposables.add(new FindModel(editor, state, accessor.get(IConfigurationService)));
				const found = new Promise<boolean>(resolve => disposables.add(state.onFindReplaceStateChange(e => {
					if (e.matchesCount) { resolve(true); }
				})));
				state.change({ isRevealed: true }, true);
				state.change({ searchString: '1' }, true);
				await found;
				assert.strictEqual(model.findMatches.length, 2);
				assert.strictEqual(model.currentMatch, 0);
				model.find({ previous: false });
				assert.strictEqual(model.currentMatch, 1);
				model.find({ previous: false });
				assert.strictEqual(model.currentMatch, 0);
				model.find({ previous: false });
				assert.strictEqual(model.currentMatch, 1);

				assert.strictEqual(editor.textModel.length, 3);

				const found2 = new Promise<boolean>(resolve => disposables.add(state.onFindReplaceStateChange(e => {
					if (e.matchesCount) { resolve(true); }
				})));
				state.change({ searchString: '3' }, true);
				await found2;
				assert.strictEqual(model.currentMatch, -1);
				assert.strictEqual(model.findMatches.length, 0);
			});
	});

	test('Replace All uses the current query when notebook search is pending', async () => {
		await withTestNotebook([
			['\\[a\\] and \\(b\\)', 'markdown', CellKind.Markup, [], {}],
			['\\[c\\]', 'python', CellKind.Code, [], {}],
		], async (editor, viewModel, store, accessor) => {
			accessor.stub(IHoverService, NullHoverService);
			const container = mainWindow.document.createElement('div');
			editor.getDomNode = () => container;
			editor.addClassName = name => container.classList.add(name);
			editor.removeClassName = name => container.classList.remove(name);
			const widget = store.add(accessor.createInstance(NotebookFindContrib, editor)).widget;
			const edited = new DeferredPromise<string[][]>();
			viewModel.replaceAll = async matches => {
				await edited.complete(matches.map(({ cell, contentMatches }) =>
					contentMatches.map(match => cell.textBuffer.getValueInRange(match.range, EndOfLinePreference.TextDefined))));
			};

			widget.replace('\\', '$$');
			await widget.findModel.research();
			widget.replace('\\]', '$$');
			const replaceAll = container.querySelector<HTMLElement>('[aria-label="Replace All"]')!;
			replaceAll.click();
			const replaced = await edited.p;
			await widget.findModel.research();
			assert.deepStrictEqual(replaced, [['\\]'], ['\\]']]);

			// The enabled button still refers to source-only results when the next search starts.
			editor.find = async (query, options) => {
				const matches = viewModel.find(query, options);
				matches[1].webviewMatches.push({ index: 0 });
				return matches;
			};
			const findMatches = spy(widget.findModel, 'getMatchesForReplaceAll');
			const edit = spy(viewModel, 'replaceAll');
			try {
				widget.replace('\\[', '$$');
				replaceAll.click();
				const mixed = await findMatches.firstCall.returnValue;
				assert.deepStrictEqual([mixed[1].webviewMatches.length, edit.callCount], [1, 0]);
			} finally {
				findMatches.restore();
				edit.restore();
			}
		});
	});

	test('A pending Replace All is superseded by a new search or another Replace All', async () => {
		await withTestNotebook([['\\[a\\]', 'markdown', CellKind.Markup, [], {}]], async (editor, _viewModel, store) => {
			const state = store.add(new FindReplaceState<NotebookFindFilters>());
			const model = store.add(new FindModel(editor, state, configurationService));
			state.change({ isRevealed: true, searchString: '\\' }, false);
			const previousQuery = model.getMatchesForReplaceAll();
			state.change({ searchString: '\\]' }, false);
			assert.strictEqual((await previousQuery).length, 0);

			state.change({ searchString: '\\[' }, false);
			const firstClick = model.getMatchesForReplaceAll();
			const secondClick = model.getMatchesForReplaceAll();
			const matches = await Promise.all([firstClick, secondClick]);
			assert.deepStrictEqual(matches.map(result => result.flatMap(cell => cell.contentMatches.map(match => match.range))), [
				[], [new Range(1, 1, 1, 3)],
			]);
		});
	});

	test('Overlapping rendered searches keep their own matches', async () => {
		await withTestNotebook([], async (editor, viewModel, store, accessor) => {
			accessor.stub(IWorkspaceTrustManagementService, { onDidChangeTrust: Event.None });
			const layer = store.add(accessor.createInstance(BackLayerWebView, new (mock<INotebookDelegateForWebview>())(),
				editor.getId(), viewModel.viewType, editor.textModel.uri, { ...editor.notebookOptions.computeWebviewOptions(), fontFamily: 'monospace' }, undefined));
			const received = store.add(new Emitter<{ message: IDidFindMessage }>());
			const disposed = store.add(new Emitter<void>());
			const requests: IFindMessage[] = [];
			layer.webview = new class extends mock<IWebviewElement>() {
				override readonly onMessage = received.event;
				override readonly onDidDispose = disposed.event;
				override async postMessage(message: IFindMessage) { requests.push(message); return true; }
				override dispose() { disposed.fire(); }
			};
			const find = (query: string, token = CancellationToken.None) => layer.find(query, {
				ownerID: editor.getId(), includeMarkup: true, includeOutput: true, shouldGetSearchPreviewInfo: false, findIds: [],
			}, token);
			const reply = (request: IFindMessage, matches: IFindMatch[]) => received.fire({
				message: { __vscode_notebook_message: true, type: 'didFind', requestId: request.requestId, matches },
			});
			const sourceOnly = find('print');
			const mixed = find('fixture');
			const output: IFindMatch = { type: 'output', id: 'output', cellId: 'cell', index: 0 };
			reply(requests[0], []);
			reply(requests[1], [output]);
			assert.deepStrictEqual(await Promise.all([sourceOnly, mixed]), [[], [output]]);

			const source = store.add(new CancellationTokenSource());
			const cancelled = find('cancelled', source.token);
			source.cancel();
			assert.strictEqual(await cancelled, undefined);
			const closed = find('closed');
			layer.dispose();
			assert.strictEqual(await closed, undefined);
		});
	});

	test('CellFindMatchModel', async function () {
		await withTestNotebook(
			[
				['# header 1', 'markdown', CellKind.Markup, [], {}],
				['print(1)', 'typescript', CellKind.Code, [], {}],
			],
			async (editor) => {
				const mdCell = editor.cellAt(0);
				const mdModel = new CellFindMatchModel(mdCell, 0, [], []);
				assert.strictEqual(mdModel.length, 0);

				mdModel.contentMatches.push(new FindMatch(new Range(1, 1, 1, 2), []));
				assert.strictEqual(mdModel.length, 1);
				mdModel.webviewMatches.push({
					index: 0,
					searchPreviewInfo: {
						line: '',
						range: {
							start: 0,
							end: 0,
						}
					}
				}, {
					index: 1,
					searchPreviewInfo: {
						line: '',
						range: {
							start: 0,
							end: 0,
						}
					}
				});

				assert.strictEqual(mdModel.length, 3);
				assert.strictEqual(mdModel.getMatch(0), mdModel.contentMatches[0]);
				assert.strictEqual(mdModel.getMatch(1), mdModel.webviewMatches[0]);
				assert.strictEqual(mdModel.getMatch(2), mdModel.webviewMatches[1]);
			});
	});
});

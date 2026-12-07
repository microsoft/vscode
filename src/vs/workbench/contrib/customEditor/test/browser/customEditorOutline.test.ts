/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { TreeVisibility } from '../../../../../base/browser/ui/tree/tree.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/virtualScheduling/runWithFakedTimers.js';
import { SymbolKind } from '../../../../../editor/common/languages.js';
import { ITextResourceConfigurationService } from '../../../../../editor/common/services/textResourceConfiguration.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { IEditorPane, ITextDiffEditorPane } from '../../../../common/editor.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { IOutlineService, OutlineChangeEvent, OutlineTarget } from '../../../../services/outline/browser/outline.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { IOverlayWebview } from '../../../webview/browser/webview.js';
import { IWebviewWorkbenchService } from '../../../webviewPanel/browser/webviewWorkbenchService.js';
import { CustomEditorInput } from '../../browser/customEditorInput.js';
import { CustomEditorOutlineCreator, CustomEditorOutlineModel } from '../../browser/customEditorOutline.js';
import { ICustomEditorService } from '../../common/customEditor.js';
import { ICustomEditorOutline, ICustomEditorOutlineSymbol } from '../../common/customEditorOutline.js';

const background: ICustomEditorOutlineSymbol = { id: 2, name: 'Background', detail: 'Page 2', kind: SymbolKind.String };
const methods: ICustomEditorOutlineSymbol = { id: 1, name: 'Methods', detail: 'Page 2', kind: SymbolKind.Module, children: [background] };
const introduction: ICustomEditorOutlineSymbol = { id: 0, name: 'Introduction', detail: 'Page 1', kind: SymbolKind.String };

class TestOutline extends Disposable implements ICustomEditorOutline {
	readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	readonly disposed = this._register(new Emitter<void>());
	readonly onDidDispose = this.disposed.event;
	readonly revealed: { name: string; preserveFocus: boolean }[] = [];
	symbols: readonly ICustomEditorOutlineSymbol[] = [introduction, methods];
	activeSymbol: ICustomEditorOutlineSymbol | undefined = background;
	/** Until when the extension takes to reveal a symbol, if it doesn't at once. */
	waitForReveal: ((token: CancellationToken) => Promise<unknown>) | undefined;
	async revealSymbol(symbol: ICustomEditorOutlineSymbol, preserveFocus: boolean, token: CancellationToken): Promise<void> {
		this.revealed.push({ name: symbol.name, preserveFocus });
		await this.waitForReveal?.(token);
	}
}

suite('CustomEditorOutlineModel', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function configuration(values: Record<string, unknown>): ITextResourceConfigurationService {
		return new class extends mock<ITextResourceConfigurationService>() {
			override onDidChangeConfiguration = Event.None;
			override getValue<T>(_resource: URI | undefined, section?: unknown): T {
				return values[section as string] as T;
			}
		};
	}

	test('shows the path to the active symbol in the breadcrumbs, up to a kind they hide, and all symbols in Go to Symbol', () => {
		const outline = store.add(new TestOutline());
		const model = new CustomEditorOutlineModel(outline, undefined, OutlineTarget.Breadcrumbs, undefined, undefined, configuration({ 'breadcrumbs.showStrings': false }));
		assert.deepStrictEqual({
			breadcrumbs: model.config.breadcrumbsDataSource.getBreadcrumbElements().map(element => element.label),
			quickPick: model.config.quickPickDataSource.getQuickPickElements().map(({ label, description, ariaLabel }) => ({ label, description, ariaLabel })),
		}, {
			breadcrumbs: ['Methods'],
			quickPick: [
				{ label: '$(symbol-string) Introduction', description: 'Page 1', ariaLabel: 'Introduction, Page 1' },
				{ label: '$(symbol-module) Methods', description: 'Page 2', ariaLabel: 'Methods, Page 2' },
				{ label: '$(symbol-string) Background', description: 'Page 2', ariaLabel: 'Background, Page 2' },
			],
		});
		model.dispose();
	});

	test('follows the Outline settings, tells when only the active symbol changes, and reveals in the editor or to the side', async () => {
		const outline = store.add(new TestOutline());
		const aside: { name: string; options: IEditorOptions }[] = [];
		const model = new CustomEditorOutlineModel(outline, undefined, OutlineTarget.OutlinePane, async (entry, options) => { aside.push({ name: entry.symbol.name, options }); return true; }, undefined, configuration({ 'outline.collapseItems': 'alwaysCollapse', 'outline.showModules': false }));
		const shown = model.allEntries.filter(entry => model.config.options.filter?.filter(entry, TreeVisibility.Visible)).map(entry => entry.symbol.name);
		const events: OutlineChangeEvent[] = [];
		store.add(model.onDidChange(event => events.push(event)));
		outline.activeSymbol = introduction;
		outline.changed.fire();
		outline.symbols = [introduction];
		outline.changed.fire();
		await model.reveal(model.entries[0], { preserveFocus: true }, false, false);
		await model.reveal(model.entries[0], { pinned: true }, true, false);
		assert.deepStrictEqual({ collapseByDefault: model.config.options.collapseByDefault, shown, events, active: model.activeElement?.symbol.name, revealed: outline.revealed, aside }, {
			collapseByDefault: true,
			shown: ['Introduction', 'Background'],
			events: [{ affectOnlyActiveElement: true }, {}],
			active: 'Introduction',
			revealed: [{ name: 'Introduction', preserveFocus: true }],
			aside: [{ name: 'Introduction', options: { pinned: true } }],
		});
		model.dispose();
	});

	test('pins the editor before a reveal in place that asks to, also when it cannot reveal to the side', async () => {
		const outline = store.add(new TestOutline());
		// How many symbols were revealed when the editor was pinned
		const pins: number[] = [];
		const model = new CustomEditorOutlineModel(outline, undefined, OutlineTarget.OutlinePane, async () => false, () => pins.push(outline.revealed.length), configuration({}));
		await model.reveal(model.entries[0], { preserveFocus: true }, false, false);
		await model.reveal(model.entries[1], { pinned: true }, false, false);
		await model.reveal(model.entries[0], { pinned: true, preserveFocus: true }, true, false);
		assert.deepStrictEqual({ pins, revealed: outline.revealed }, {
			pins: [1, 2],
			revealed: [
				{ name: 'Introduction', preserveFocus: true },
				{ name: 'Methods', preserveFocus: false },
				{ name: 'Introduction', preserveFocus: true },
			],
		});
		model.dispose();
	});

	test('finds an entry once the outline has it, and stops when the outline is disposed or the token is cancelled', async () => {
		const outline = store.add(new TestOutline());
		outline.symbols = [];
		const model = new CustomEditorOutlineModel(outline, undefined, OutlineTarget.QuickPick, undefined, undefined, configuration({}));
		const found = model.findEntry('/0:"Methods"/0:"Background"', CancellationToken.None);
		// The editor publishes the symbols over time
		outline.symbols = [introduction];
		outline.changed.fire();
		outline.symbols = [introduction, methods];
		outline.changed.fire();
		const cts = store.add(new CancellationTokenSource());
		const cancelled = model.findEntry('/0:"Appendix"', cts.token);
		cts.cancel();
		const disposed = model.findEntry('/0:"Appendix"', CancellationToken.None);
		outline.disposed.fire();
		assert.deepStrictEqual({
			found: (await found)?.symbol.name,
			cancelled: await cancelled,
			disposed: await disposed,
			afterDisposal: await model.findEntry('/0:"Introduction"', CancellationToken.None),
		}, {
			found: 'Background',
			cancelled: undefined,
			disposed: undefined,
			afterDisposal: undefined,
		});
		model.dispose();
	});

	test('identifies symbols, whatever their names, by their place among siblings of the same name, which symbols added before them do not change', () => {
		const outline = store.add(new TestOutline());
		const model = new CustomEditorOutlineModel(outline, undefined, OutlineTarget.OutlinePane, undefined, undefined, configuration({}));
		const before = model.allEntries.map(entry => entry.id);
		outline.symbols = [
			{ id: 0, name: 'Abstract', kind: SymbolKind.String },
			{ ...introduction, id: 1 },
			{ ...methods, id: 2, children: [{ ...background, id: 3 }] },
			{ id: 4, name: 'Methods', kind: SymbolKind.Module },
			// An unpaired surrogate
			{ id: 5, name: '\uD800', kind: SymbolKind.String },
		];
		outline.changed.fire();
		assert.deepStrictEqual({ before, after: model.allEntries.map(entry => entry.id) }, {
			before: ['/0:"Introduction"', '/0:"Methods"', '/0:"Methods"/0:"Background"'],
			after: ['/0:"Abstract"', '/0:"Introduction"', '/0:"Methods"', '/0:"Methods"/0:"Background"', '/1:"Methods"', '/0:"\\ud800"'],
		});
		model.dispose();
	});
});

suite('CustomEditorOutlineCreator', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	class TestCustomEditorInput extends CustomEditorInput {
		override async resolve(): Promise<null> {
			return null;
		}
	}

	/**
	 * Returns the outline of a custom editor whose symbols open to the side in another editor of the
	 * document, which `open` returns, with the outline of that editor.
	 */
	async function createOutlines(open: (sidePane: ITextDiffEditorPane) => Promise<ITextDiffEditorPane | undefined>) {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(ICustomEditorService, new class extends mock<ICustomEditorService>() {
			override getCustomEditorCapabilities() {
				return { supportsMultipleEditorsPerDocument: true };
			}
		}());
		instantiationService.stub(IWebviewWorkbenchService, new class extends mock<IWebviewWorkbenchService>() { }());
		const createInput = (outline: ICustomEditorOutline) => {
			const webview = new class extends mock<IOverlayWebview>() {
				override setTitle(): void { }
				override dispose(): void { }
			}();
			const input = store.add(instantiationService.createInstance(TestCustomEditorInput, { resource: URI.file('/document.pdf'), viewType: 'test', webviewTitle: undefined, preferredName: undefined, iconPath: undefined }, webview, {}));
			input.outline = outline;
			return input;
		};
		const outline = store.add(new TestOutline());
		const sideOutline = store.add(new TestOutline());
		sideOutline.symbols = [];
		const sidePane = new class extends mock<ITextDiffEditorPane>() {
			override readonly input = createInput(sideOutline);
		};
		const creator = store.add(new CustomEditorOutlineCreator(
			new class extends mock<IOutlineService>() {
				override registerOutlineCreator() { return Disposable.None; }
			},
			new class extends mock<IEditorService>() {
				override readonly activeEditorPane = sidePane;
				override openEditor() { return open(sidePane); }
			},
			new class extends mock<IEditorGroupsService>() {
				override readonly supportsSplitting = true;
			},
			new class extends mock<IWorkbenchLayoutService>() {
				override hasFocus() { return true; }
			},
			instantiationService,
		));
		const pane = new class extends mock<IEditorPane>() {
			override readonly input = createInput(outline);
		};
		const model = await creator.createOutline(pane, OutlineTarget.OutlinePane, CancellationToken.None);
		assert.ok(model instanceof CustomEditorOutlineModel);
		return { model, outline, sidePane, sideOutline };
	}

	test('reveals in the editor to the side only the symbol that was opened there last, once the editor has it', async () => {
		const { model, outline, sideOutline } = await createOutlines(async sidePane => sidePane);
		const revealing = [model.reveal(model.entries[1].children[0], {}, true, false), model.reveal(model.entries[0], {}, true, false)];
		// Both wait for the editor to the side, which finds the symbols over time
		await timeout(0);
		sideOutline.symbols = [introduction];
		sideOutline.changed.fire();
		sideOutline.symbols = [introduction, methods];
		sideOutline.changed.fire();
		await Promise.all(revealing);
		assert.deepStrictEqual({ revealed: outline.revealed, revealedAside: sideOutline.revealed }, {
			revealed: [],
			revealedAside: [{ name: 'Introduction', preserveFocus: false }],
		});
		model.dispose();
	});

	test('stops opening a symbol to the side at a deadline, also while the editor opens or the extension reveals the symbol', () => runWithFakedTimers({}, async () => {
		const opened = new DeferredPromise<ITextDiffEditorPane | undefined>();
		let open = (_sidePane: ITextDiffEditorPane) => opened.p;
		const { model, outline, sidePane, sideOutline } = await createOutlines(pane => open(pane));
		sideOutline.symbols = [introduction, methods];
		// The extension reveals a symbol only once the reveal is cancelled
		sideOutline.waitForReveal = token => new Promise(resolve => {
			const listener = token.onCancellationRequested(() => {
				listener.dispose();
				resolve(undefined);
			});
		});
		// The editor to the side opens after the deadline
		const late = model.reveal(model.entries[0], {}, true, false);
		await timeout(31_000);
		opened.complete(sidePane);
		await late;
		// The editor to the side opens at once, but the extension doesn't reveal the symbol before the deadline
		open = async pane => pane;
		await model.reveal(model.entries[0], {}, true, false);
		assert.deepStrictEqual({ revealed: outline.revealed, revealedAside: sideOutline.revealed }, {
			revealed: [],
			revealedAside: [{ name: 'Introduction', preserveFocus: false }],
		});
		model.dispose();
	}));
});

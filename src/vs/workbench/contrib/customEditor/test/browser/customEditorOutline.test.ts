/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { TreeVisibility } from '../../../../../base/browser/ui/tree/tree.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { SymbolKind } from '../../../../../editor/common/languages.js';
import { ITextResourceConfigurationChangeEvent, ITextResourceConfigurationService } from '../../../../../editor/common/services/textResourceConfiguration.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { OutlineChangeEvent, OutlineTarget } from '../../../../services/outline/browser/outline.js';
import { CustomEditorOutlineModel } from '../../browser/customEditorOutline.js';
import { ICustomEditorOutline, ICustomEditorOutlineSymbol } from '../../common/customEditorOutline.js';

const background: ICustomEditorOutlineSymbol = { id: 2, name: 'Background', detail: 'Page 2', kind: SymbolKind.String };
const methods: ICustomEditorOutlineSymbol = { id: 1, name: 'Methods', detail: 'Page 2', kind: SymbolKind.Module, children: [background] };
const introduction: ICustomEditorOutlineSymbol = { id: 0, name: 'Introduction', detail: 'Page 1', kind: SymbolKind.String };

class TestOutline extends Disposable implements ICustomEditorOutline {
	readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	readonly revealed: { name: string; preserveFocus: boolean }[] = [];
	symbols: readonly ICustomEditorOutlineSymbol[] = [introduction, methods];
	activeSymbol: ICustomEditorOutlineSymbol | undefined = background;
	async revealSymbol(symbol: ICustomEditorOutlineSymbol, preserveFocus: boolean): Promise<void> {
		this.revealed.push({ name: symbol.name, preserveFocus });
	}
}

suite('CustomEditorOutlineModel', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createModel(outline: TestOutline, target: OutlineTarget, willReveal: (options: IEditorOptions) => void = () => { }) {
		const configurationChanged = store.add(new Emitter<ITextResourceConfigurationChangeEvent>());
		const configuration = new class extends mock<ITextResourceConfigurationService>() {
			override onDidChangeConfiguration = configurationChanged.event;
			override getValue<T>(_resource: URI | undefined, section?: unknown): T {
				return ({ 'outline.collapseItems': 'alwaysCollapse', 'breadcrumbs.showStrings': false } as Record<string, unknown>)[section as string] as T;
			}
		};
		return { model: new CustomEditorOutlineModel(outline, undefined, target, willReveal, configuration), configurationChanged };
	}

	test('hides the kinds of symbols that the breadcrumbs are set to hide, but not in Go to Symbol', () => {
		const { model } = createModel(store.add(new TestOutline()), OutlineTarget.Breadcrumbs);
		assert.deepStrictEqual({
			shown: model.config.quickPickDataSource.getQuickPickElements().filter(({ element }) => model.config.options.filter?.filter(element, TreeVisibility.Visible)).map(({ element }) => element.symbol.name),
			breadcrumbs: model.config.breadcrumbsDataSource.getBreadcrumbElements().map(element => element.label),
			quickPick: model.config.quickPickDataSource.getQuickPickElements().map(({ label, description, ariaLabel }) => ({ label, description, ariaLabel })),
		}, {
			shown: ['Methods'],
			breadcrumbs: ['Methods'],
			quickPick: [
				{ label: '$(symbol-string) Introduction', description: 'Page 1', ariaLabel: 'Introduction, Page 1' },
				{ label: '$(symbol-module) Methods', description: 'Page 2', ariaLabel: 'Methods, Page 2' },
				{ label: '$(symbol-string) Background', description: 'Page 2', ariaLabel: 'Background, Page 2' },
			],
		});
		model.dispose();
	});

	test('tells when only the active symbol changes, refreshes when the settings change, and reveals symbols in the editor, also when asked to the side', async () => {
		const outline = store.add(new TestOutline());
		const prepared: IEditorOptions[] = [];
		const { model, configurationChanged } = createModel(outline, OutlineTarget.OutlinePane, options => prepared.push(options));
		const events: OutlineChangeEvent[] = [];
		store.add(model.onDidChange(event => events.push(event)));
		outline.activeSymbol = introduction;
		outline.changed.fire();
		outline.symbols = [introduction];
		outline.changed.fire();
		configurationChanged.fire({ affectedKeys: new Set(['outline.icons']), affectsConfiguration: (_resource, section) => section === 'outline' });
		const [entry] = model.config.quickPickDataSource.getQuickPickElements().map(element => element.element);
		await model.reveal(entry, { preserveFocus: true }, false, false);
		await model.reveal(entry, { pinned: true }, true, false);
		assert.deepStrictEqual({ collapseByDefault: model.config.options.collapseByDefault, events, active: model.activeElement?.symbol.name, prepared, revealed: outline.revealed }, {
			collapseByDefault: true,
			events: [{ affectOnlyActiveElement: true }, {}, {}],
			active: 'Introduction',
			prepared: [{ preserveFocus: true }, { pinned: true }],
			revealed: [{ name: 'Introduction', preserveFocus: true }, { name: 'Introduction', preserveFocus: false }],
		});
		model.dispose();
	});
});

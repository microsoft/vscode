/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { TreeVisibility } from '../../../../../base/browser/ui/tree/tree.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { SymbolKind } from '../../../../../editor/common/languages.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { OutlineChangeEvent, OutlineTarget } from '../../../../services/outline/browser/outline.js';
import { CustomEditorOutline, CustomEditorOutlineModel } from '../../browser/customEditorOutline.js';

suite('CustomEditorOutline', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('shows the symbols of the extension and reveals only those of the latest version', async () => {
		const revealed: { version: number; id: number; preserveFocus: boolean }[] = [];
		const outline = store.add(new CustomEditorOutline(async (version, id, preserveFocus) => { revealed.push({ version, id, preserveFocus }); }));
		const willReveal: IEditorOptions[] = [];
		const model = store.add(new CustomEditorOutlineModel(outline, URI.file('/test.pdf'), OutlineTarget.QuickPick, options => willReveal.push(options), new TestConfigurationService()));
		const breadcrumbsModel = store.add(new CustomEditorOutlineModel(outline, URI.file('/test.pdf'), OutlineTarget.Breadcrumbs, () => { }, new TestConfigurationService({ breadcrumbs: { showStrings: false } })));
		const events: OutlineChangeEvent[] = [];
		store.add(model.onDidChange(event => events.push(event)));

		outline.update(1, [
			{ id: 0, name: 'Introduction', detail: 'Page 1', kind: SymbolKind.String },
			{ id: 1, name: 'Methods', kind: SymbolKind.Module, children: [{ id: 2, name: 'Background', kind: SymbolKind.String }] },
		], 2);
		const quickPick = model.config.quickPickDataSource.getQuickPickElements().map(({ label, description, ariaLabel }) => ({ label, description, ariaLabel }));
		const breadcrumbs = model.config.breadcrumbsDataSource.getBreadcrumbElements().map(({ label }) => label);
		// The breadcrumbs hide the kinds of symbols that their settings hide, but not Go to Symbol
		const withoutStrings = { path: breadcrumbsModel.config.breadcrumbsDataSource.getBreadcrumbElements().map(({ label }) => label), shown: outline.allSymbols.filter(symbol => breadcrumbsModel.config.options.filter?.filter(symbol, TreeVisibility.Visible)).map(({ name }) => name) };
		const background = model.activeElement!;
		outline.update(1, undefined, 0);
		const active = model.activeElement?.name;
		// The document reloads while a picker shows the symbols of the first version
		outline.update(2, [{ id: 0, name: 'Abstract', kind: SymbolKind.String }], -1);
		await model.reveal(background, { pinned: true }, false);
		await model.reveal(outline.symbols[0], { pinned: true }, false);
		await model.reveal(outline.symbols[0], { pinned: true, preserveFocus: true }, true);

		assert.deepStrictEqual({ quickPick, breadcrumbs, withoutStrings, active, events, revealed, willReveal }, {
			quickPick: [
				{ label: '$(symbol-string) Introduction', description: 'Page 1', ariaLabel: 'Introduction, Page 1' },
				{ label: '$(symbol-module) Methods', description: undefined, ariaLabel: 'Methods' },
				{ label: '$(symbol-string) Background', description: undefined, ariaLabel: 'Background' },
			],
			breadcrumbs: ['Methods', 'Background'],
			withoutStrings: { path: ['Methods'], shown: ['Methods'] },
			active: 'Introduction',
			events: [{}, { affectOnlyActiveElement: true }, {}],
			revealed: [{ version: 2, id: 0, preserveFocus: false }, { version: 2, id: 0, preserveFocus: true }],
			willReveal: [{ pinned: true }, { pinned: false, preserveFocus: true }],
		});
	});
});

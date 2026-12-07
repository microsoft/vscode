/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { SymbolKind } from '../../../../../editor/common/languages.js';
import { OutlineChangeEvent, OutlineTarget } from '../../../../services/outline/browser/outline.js';
import { CustomEditorOutlineModel } from '../../browser/customEditorOutline.js';
import { CustomEditorOutline } from '../../common/customEditorOutline.js';

suite('CustomEditorOutline', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('shows the symbols of the extension and reveals only those of the latest version', async () => {
		const revealed: { version: number; id: number }[] = [];
		const outline = store.add(new CustomEditorOutline(async (version, id) => { revealed.push({ version, id }); }));
		let focused = 0;
		const model = new CustomEditorOutlineModel(outline, URI.file('/test.pdf'), OutlineTarget.QuickPick, () => focused++);
		const events: OutlineChangeEvent[] = [];
		store.add(model.onDidChange(event => events.push(event)));

		outline.update(1, [
			{ id: 0, name: 'Introduction', detail: 'Page 1', kind: SymbolKind.String },
			{ id: 1, name: 'Methods', kind: SymbolKind.String, children: [{ id: 2, name: 'Background', kind: SymbolKind.String }] },
		], 2);
		const quickPick = model.config.quickPickDataSource.getQuickPickElements().map(({ label, description, ariaLabel }) => ({ label, description, ariaLabel }));
		const breadcrumbs = model.config.breadcrumbsDataSource.getBreadcrumbElements().map(({ label }) => label);
		const background = model.activeElement!;
		outline.update(1, undefined, 0);
		const active = model.activeElement?.name;
		// The document reloads while a picker shows the symbols of the first version
		outline.update(2, [{ id: 0, name: 'Abstract', kind: SymbolKind.String }], -1);
		await model.reveal(background, { preserveFocus: true });
		await model.reveal(outline.symbols[0], {});

		assert.deepStrictEqual({ quickPick, breadcrumbs, active, events, revealed, focused }, {
			quickPick: [
				{ label: '$(symbol-string) Introduction', description: 'Page 1', ariaLabel: 'Introduction, Page 1' },
				{ label: '$(symbol-string) Methods', description: undefined, ariaLabel: 'Methods' },
				{ label: '$(symbol-string) Background', description: undefined, ariaLabel: 'Background' },
			],
			breadcrumbs: ['Methods', 'Background'],
			active: 'Introduction',
			events: [{}, { affectOnlyActiveElement: true }, {}],
			revealed: [{ version: 2, id: 0 }],
			focused: 1,
		});
	});
});

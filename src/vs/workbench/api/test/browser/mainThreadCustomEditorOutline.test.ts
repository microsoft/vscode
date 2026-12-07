/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { SymbolKind } from '../../../../editor/common/languages.js';
import { MainThreadCustomEditorOutline } from '../../browser/mainThreadCustomEditorOutline.js';
import { ExtHostCustomEditorsShape } from '../../common/extHost.protocol.js';

suite('MainThreadCustomEditorOutline', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('takes the symbols and the active symbol, and reveals only symbols of the latest version', async () => {
		const revealed: { version: number; id: number }[] = [];
		const proxy = new class extends mock<ExtHostCustomEditorsShape>() {
			override async $revealCustomEditorOutlineSymbol(_handle: string, version: number, id: number): Promise<void> {
				revealed.push({ version, id });
			}
			override $disposeCustomEditorOutline(): void { }
		};
		const outline = store.add(new MainThreadCustomEditorOutline('panel', proxy));
		outline.update({ version: 1, symbols: [{ id: 0, name: 'Introduction', kind: SymbolKind.String }], activeSymbol: undefined });
		const introduction = outline.symbols[0];
		outline.update({ version: 2, symbols: [{ id: 0, name: 'Appendix', kind: SymbolKind.String }, { id: 1, name: 'Index', kind: SymbolKind.String }], activeSymbol: undefined });
		outline.update({ version: 2, symbols: undefined, activeSymbol: 1 });
		// A picker that was open during the update still has the symbol of the first version, whose id is now the appendix
		await outline.revealSymbol(introduction, true);
		await outline.revealSymbol(outline.symbols[0], true);
		assert.deepStrictEqual({ names: outline.symbols.map(symbol => symbol.name), active: outline.activeSymbol?.name, revealed }, {
			names: ['Appendix', 'Index'],
			active: 'Index',
			revealed: [{ version: 2, id: 0 }],
		});
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { SymbolKind } from '../../../../editor/common/languages.js';

/** A symbol in the outline that an extension provides for a custom editor. */
export interface ICustomEditorOutlineSymbol {
	/** The position of the symbol in document order, in its version of the outline. */
	readonly id: number;
	readonly name: string;
	readonly detail?: string;
	readonly kind: SymbolKind;
	readonly children?: readonly ICustomEditorOutlineSymbol[];
}

/** The outline that an extension provides for a custom editor. */
export class CustomEditorOutline extends Disposable {

	private readonly _onDidChange = this._register(new Emitter<{ readonly affectOnlyActiveElement?: true }>());
	readonly onDidChange = this._onDidChange.event;
	private _version = 0;
	symbols: readonly ICustomEditorOutlineSymbol[] = [];
	/** The symbols and their descendants, in document order. */
	allSymbols: readonly ICustomEditorOutlineSymbol[] = [];
	activeSymbol: ICustomEditorOutlineSymbol | undefined;

	constructor(private readonly _reveal: (version: number, id: number, preserveFocus: boolean) => Promise<void>) {
		super();
	}

	/** Takes new symbols, which come with a new version, and the id of the active symbol. */
	update(version: number, symbols: readonly ICustomEditorOutlineSymbol[] | undefined, activeSymbol: number): void {
		if (symbols) {
			const flatten = (level: readonly ICustomEditorOutlineSymbol[]): ICustomEditorOutlineSymbol[] => level.flatMap(symbol => [symbol, ...flatten(symbol.children ?? [])]);
			this._version = version;
			this.symbols = symbols;
			this.allSymbols = flatten(symbols);
		}
		this.activeSymbol = this.allSymbols.find(symbol => symbol.id === activeSymbol);
		this._onDidChange.fire(symbols ? {} : { affectOnlyActiveElement: true });
	}

	async revealSymbol(symbol: ICustomEditorOutlineSymbol, preserveFocus: boolean): Promise<void> {
		// Not the symbols of an earlier version, e.g. in a picker that was open when they changed
		if (this.allSymbols.includes(symbol)) {
			await this._reveal(this._version, symbol.id, preserveFocus);
		}
	}
}

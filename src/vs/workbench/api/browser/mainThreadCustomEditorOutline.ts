/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationTokenSource } from '../../../base/common/cancellation.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { ICustomEditorOutline, ICustomEditorOutlineSymbol, ICustomEditorOutlineUpdate } from '../../contrib/customEditor/common/customEditorOutline.js';
import { ExtHostCustomEditorsShape, WebviewHandle } from '../common/extHost.protocol.js';

/**
 * The outline that an extension provides for one custom editor panel.
 */
export class MainThreadCustomEditorOutline extends Disposable implements ICustomEditorOutline {

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;
	private readonly _lifetime = new CancellationTokenSource();
	private _version = 0;
	/** The symbols by their ids. */
	private readonly _ids = new Map<number, ICustomEditorOutlineSymbol>();
	symbols: readonly ICustomEditorOutlineSymbol[] = [];
	activeSymbol: ICustomEditorOutlineSymbol | undefined;

	constructor(
		private readonly _handle: WebviewHandle,
		private readonly _proxy: ExtHostCustomEditorsShape,
	) {
		super();
		this._register(toDisposable(() => {
			this._lifetime.dispose(true);
			this._proxy.$disposeCustomEditorOutline(this._handle);
		}));
	}

	update({ version, symbols, activeSymbol }: ICustomEditorOutlineUpdate): void {
		this._version = version;
		if (symbols) {
			this.symbols = symbols;
			this._ids.clear();
			const add = (symbol: ICustomEditorOutlineSymbol) => {
				this._ids.set(symbol.id, symbol);
				symbol.children?.forEach(add);
			};
			symbols.forEach(add);
		}
		this.activeSymbol = activeSymbol === undefined ? undefined : this._ids.get(activeSymbol);
		this._onDidChange.fire();
	}

	async revealSymbol(symbol: ICustomEditorOutlineSymbol, preserveFocus: boolean): Promise<void> {
		// The ids of other versions can belong to other symbols
		if (this._ids.get(symbol.id) === symbol) {
			await this._proxy.$revealCustomEditorOutlineSymbol(this._handle, this._version, symbol.id, preserveFocus, this._lifetime.token);
		}
	}
}

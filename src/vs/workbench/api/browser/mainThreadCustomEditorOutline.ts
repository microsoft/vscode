/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { isCancellationError, onUnexpectedError } from '../../../base/common/errors.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { ICustomEditorOutline, ICustomEditorOutlineData, ICustomEditorOutlineSymbol, ICustomEditorOutlineUpdate } from '../../contrib/customEditor/common/customEditorOutline.js';
import { ExtHostCustomEditorsShape, WebviewHandle } from '../common/extHost.protocol.js';

/**
 * The outline that an extension provides for one custom editor panel.
 */
export class MainThreadCustomEditorOutline extends Disposable implements ICustomEditorOutline {

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;
	private readonly _onDidDispose = this._register(new Emitter<void>());
	readonly onDidDispose = this._onDidDispose.event;
	private readonly _lifetime = new CancellationTokenSource();
	private _data: ICustomEditorOutlineData;
	private _activeSymbol: ICustomEditorOutlineSymbol | undefined;
	private _disposed = false;

	constructor(
		data: ICustomEditorOutlineData,
		private readonly _handle: WebviewHandle,
		private readonly _proxy: ExtHostCustomEditorsShape,
		private readonly _focus: () => void,
	) {
		super();
		this._data = data;
		this._activeSymbol = findSymbol(data.symbols, data.activeSymbol);
	}

	get symbols(): readonly ICustomEditorOutlineSymbol[] {
		return this._data.symbols;
	}

	get activeSymbol(): ICustomEditorOutlineSymbol | undefined {
		return this._activeSymbol;
	}

	update(update: ICustomEditorOutlineUpdate): void {
		if (this._disposed) {
			return;
		}
		if (update.symbols) {
			if (update.version > this._data.version) {
				this._data = { version: update.version, symbols: update.symbols, activeSymbol: update.activeSymbol };
				this._activeSymbol = findSymbol(update.symbols, update.activeSymbol);
				this._onDidChange.fire();
			}
		} else if (update.version === this._data.version && update.activeSymbol !== this._data.activeSymbol) {
			this._data = { ...this._data, activeSymbol: update.activeSymbol };
			this._activeSymbol = findSymbol(this._data.symbols, update.activeSymbol);
			this._onDidChange.fire();
		}
	}

	async revealSymbol(symbol: ICustomEditorOutlineSymbol, preserveFocus: boolean, token: CancellationToken): Promise<void> {
		// The ids of other versions of the symbols can belong to other symbols
		if (this._disposed || token.isCancellationRequested || findSymbol(this._data.symbols, symbol.id) !== symbol) {
			return;
		}
		const cancellation = new CancellationTokenSource(this._lifetime.token);
		const listener = token.onCancellationRequested(() => cancellation.cancel());
		// Before the extension reveals the symbol, so that focusing something else meanwhile is kept
		if (!preserveFocus) {
			this._focus();
		}
		try {
			await this._proxy.$revealCustomEditorOutlineSymbol(this._handle, this._data.version, symbol.id, preserveFocus, cancellation.token);
		} catch (error) {
			if (!isCancellationError(error)) {
				onUnexpectedError(error);
			}
		} finally {
			listener.dispose();
			cancellation.dispose();
		}
	}

	override dispose(): void {
		if (this._disposed) {
			return;
		}
		this._disposed = true;
		this._lifetime.dispose(true);
		this._proxy.$disposeCustomEditorOutline(this._handle);
		this._onDidDispose.fire();
		super.dispose();
	}
}

function findSymbol(symbols: readonly ICustomEditorOutlineSymbol[], id: number | undefined): ICustomEditorOutlineSymbol | undefined {
	if (id === undefined) {
		return undefined;
	}
	for (const symbol of symbols) {
		const found = symbol.id === id ? symbol : findSymbol(symbol.children ?? [], id);
		if (found) {
			return found;
		}
	}
	return undefined;
}

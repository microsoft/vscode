/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { SymbolKind } from '../../../../editor/common/languages.js';

/**
 * A symbol in the outline of a custom editor, such as a section of a document.
 */
export interface ICustomEditorOutlineSymbol {
	/** Identifies the symbol in the {@link ICustomEditorOutlineData data} that contains it. */
	readonly id: number;
	readonly name: string;
	readonly detail?: string;
	readonly kind: SymbolKind;
	readonly children?: readonly ICustomEditorOutlineSymbol[];
}

/**
 * A change of the outline of a custom editor that the extension host sends: new symbols with a new
 * version, or only another active symbol among the symbols of the current version.
 */
export interface ICustomEditorOutlineUpdate {
	/** Increases when the symbols change, so that a symbol is only revealed with the symbols it comes from. */
	readonly version: number;
	/** The new symbols, or `undefined` when only the active symbol changed. */
	readonly symbols: readonly ICustomEditorOutlineSymbol[] | undefined;
	/** The id of the innermost symbol that contains what the editor shows. */
	readonly activeSymbol: number | undefined;
}

/**
 * The symbols of a custom editor that the extension host sends.
 */
export interface ICustomEditorOutlineData extends ICustomEditorOutlineUpdate {
	readonly symbols: readonly ICustomEditorOutlineSymbol[];
}

/**
 * The outline that an extension provides for one custom editor panel, which shows in the Outline view,
 * in the breadcrumbs and in Go to Symbol in Editor.
 */
export interface ICustomEditorOutline extends IDisposable {
	/** The top-level symbols, which are a new array when the symbols change. */
	readonly symbols: readonly ICustomEditorOutlineSymbol[];
	readonly activeSymbol: ICustomEditorOutlineSymbol | undefined;
	/** Fires when the symbols or the active symbol change. */
	readonly onDidChange: Event<void>;
	readonly onDidDispose: Event<void>;
	revealSymbol(symbol: ICustomEditorOutlineSymbol, preserveFocus: boolean, token: CancellationToken): Promise<void>;
}

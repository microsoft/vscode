/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { SymbolKind } from '../../../../editor/common/languages.js';

/** A symbol in the outline of a custom editor, such as a section of a document. */
export interface ICustomEditorOutlineSymbol {
	/** Identifies the symbol within its version of the outline. */
	readonly id: number;
	readonly name: string;
	readonly detail?: string;
	readonly kind: SymbolKind;
	readonly children?: readonly ICustomEditorOutlineSymbol[];
}

/**
 * A change of the outline of a custom editor: new symbols with a new version, or only another active
 * symbol of the current version.
 */
export interface ICustomEditorOutlineUpdate {
	readonly version: number;
	readonly symbols: readonly ICustomEditorOutlineSymbol[] | undefined;
	readonly activeSymbol: number | undefined;
}

/** The outline that an extension provides for one custom editor panel. */
export interface ICustomEditorOutline extends IDisposable {
	readonly symbols: readonly ICustomEditorOutlineSymbol[];
	readonly activeSymbol: ICustomEditorOutlineSymbol | undefined;
	readonly onDidChange: Event<void>;
	revealSymbol(symbol: ICustomEditorOutlineSymbol, preserveFocus: boolean): Promise<void>;
}

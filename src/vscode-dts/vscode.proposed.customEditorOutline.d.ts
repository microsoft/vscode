/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

declare module 'vscode' {

	// https://github.com/microsoft/vscode/issues/351276

	export interface CustomReadonlyEditorProvider<T extends CustomDocument = CustomDocument> {
		/** Resolve the outline of a custom editor after {@link CustomReadonlyEditorProvider.resolveCustomEditor resolveCustomEditor}, for the Outline view, the breadcrumbs and Go to Symbol in Editor. */
		resolveCustomEditorOutline?(document: T, webviewPanel: WebviewPanel, token: CancellationToken): ProviderResult<CustomEditorOutline>;
	}

	/** A symbol in the outline of a custom editor, such as a section of a document. */
	export interface CustomEditorOutlineSymbol {
		/** The name of the symbol, such as the title of a section. */
		readonly name: string;
		/** More detail for the symbol, such as the page that it starts on. */
		readonly detail?: string;
		/** The kind of the symbol, which determines its icon. */
		readonly kind: SymbolKind;
		/** The symbols that this symbol contains, in document order. */
		readonly children?: readonly CustomEditorOutlineSymbol[];
	}

	/** The outline of one custom editor panel. */
	export interface CustomEditorOutline {
		/** The top-level symbols, in document order. A new array tells that the symbols changed. */
		readonly symbols: readonly CustomEditorOutlineSymbol[];
		/** The innermost symbol at the position of the editor, such as the section at the top of the view. */
		readonly activeSymbol: CustomEditorOutlineSymbol | undefined;
		/** Fires when the symbols or the active symbol change. */
		readonly onDidChange: Event<void>;
		/** Reveal a symbol in this panel, and unless `preserveFocus`, like when the Outline view only previews it, move the focus to it. */
		revealSymbol(symbol: CustomEditorOutlineSymbol, options: { readonly preserveFocus: boolean }): Thenable<void> | void;
	}
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

declare module 'vscode' {

	// https://github.com/microsoft/vscode/issues/351276

	export interface CustomReadonlyEditorProvider<T extends CustomDocument = CustomDocument> {
		/**
		 * Resolve the outline of a custom editor after {@link CustomReadonlyEditorProvider.resolveCustomEditor resolveCustomEditor}
		 * completes. Its symbols show in the Outline view, in the breadcrumbs and in Go to Symbol in Editor.
		 */
		resolveCustomEditorOutline?(document: T, webviewPanel: WebviewPanel, token: CancellationToken): ProviderResult<CustomEditorOutline>;
	}

	/** A symbol in the outline of a custom editor, such as a section of a document. */
	export interface CustomEditorOutlineSymbol {
		readonly name: string;
		readonly detail?: string;
		readonly kind: SymbolKind;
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
		/** Reveal a symbol in this panel. */
		revealSymbol(symbol: CustomEditorOutlineSymbol): Thenable<void> | void;
	}
}
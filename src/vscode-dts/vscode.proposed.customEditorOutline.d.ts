/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

declare module 'vscode' {

	// https://github.com/microsoft/vscode/issues/351276

	export interface CustomReadonlyEditorProvider<T extends CustomDocument = CustomDocument> {
		/**
		 * Resolve the outline of an individual custom editor after {@link CustomReadonlyEditorProvider.resolveCustomEditor resolveCustomEditor}
		 * completes.
		 *
		 * The symbols of the outline show in the Outline view, in the breadcrumbs and in Go to Symbol in
		 * Editor, like the symbols of a text editor. Symbols are always revealed in this panel, also when
		 * the user opens them to the side. This method is not called for custom diff editors.
		 *
		 * The returned outline is disposed when the panel or the provider is disposed.
		 */
		resolveCustomEditorOutline?(document: T, webviewPanel: WebviewPanel, token: CancellationToken): Thenable<CustomEditorOutline | undefined> | CustomEditorOutline | undefined;
	}

	/**
	 * A symbol in the outline of a custom editor, such as a section of a document.
	 */
	export interface CustomEditorOutlineSymbol {
		readonly name: string;

		/**
		 * More detail for the symbol, such as the page that it starts on.
		 */
		readonly detail?: string;

		/**
		 * The kind of the symbol, which determines its icon.
		 */
		readonly kind: SymbolKind;

		readonly children?: readonly CustomEditorOutlineSymbol[];
	}

	/**
	 * The outline of one custom editor panel.
	 */
	export interface CustomEditorOutline extends Disposable {
		/**
		 * The top-level symbols, in document order. A new array tells that the symbols changed.
		 */
		readonly symbols: readonly CustomEditorOutlineSymbol[];

		/**
		 * The innermost symbol that contains what the panel shows, for example the section at the top of
		 * the view. It must be one of {@link CustomEditorOutline.symbols symbols} or their descendants.
		 */
		readonly activeSymbol: CustomEditorOutlineSymbol | undefined;

		/**
		 * Fires when {@link CustomEditorOutline.symbols symbols} or {@link CustomEditorOutline.activeSymbol activeSymbol}
		 * change.
		 */
		readonly onDidChange: Event<void>;

		/**
		 * Reveal a symbol in this panel.
		 */
		revealSymbol(symbol: CustomEditorOutlineSymbol, options: CustomEditorOutlineRevealOptions, token: CancellationToken): Thenable<void> | void;
	}

	export interface CustomEditorOutlineRevealOptions {
		/**
		 * Whether the panel keeps the focus where it is.
		 */
		readonly preserveFocus: boolean;
	}
}

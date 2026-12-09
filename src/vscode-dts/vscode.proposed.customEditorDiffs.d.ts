/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

declare module 'vscode' {

	/**
	 * The pair of documents being compared in a custom editor diff.
	 */
	export interface CustomEditorDiffDocuments<T> {
		/**
		 * The original (left-hand side) document of the diff.
		 */
		readonly original: T;

		/**
		 * The modified (right-hand side) document of the diff.
		 */
		readonly modified: T;
	}

	/**
	 * The pair of webview panels used to render a side-by-side custom editor diff.
	 */
	export interface CustomEditorSideBySideDiffWebviewPanels {
		/**
		 * The webview panel used to display the original (left-hand side) document of the diff.
		 */
		readonly original: WebviewPanel;

		/**
		 * The webview panel used to display the modified (right-hand side) document of the diff.
		 */
		readonly modified: WebviewPanel;
	}

	/** The direction in which to navigate between the changes of a custom editor diff. */
	export enum CustomEditorDiffChangeDirection {
		/** Navigate to the next change. */
		Next = 1,
		/** Navigate to the previous change. */
		Previous = 2
	}

	export interface CustomReadonlyEditorProvider<T extends CustomDocument = CustomDocument> {

		/**
		 * Resolve a custom editor that shows the diff between two documents using a single webview.
		 *
		 * @param documents Original and modified documents for the diff editor.
		 * @param webviewPanel The webview panel used to display the editor UI for this diff.
		 * @param token A cancellation token that indicates the result is no longer needed.
		 *
		 * @returns Thenable indicating that the custom diff editor has been resolved.
		 */
		resolveCustomEditorInlineDiff?(documents: CustomEditorDiffDocuments<T>, webviewPanel: WebviewPanel, token: CancellationToken): Thenable<void> | void;

		/**
		 * Resolve a side-by-side custom editor diff between two custom documents.
		 *
		 * @param documents Original and modified documents for the diff editor.
		 * @param webviewPanels The webview panels used to display the original and modified sides of the diff.
		 * @param token A cancellation token that indicates the result is no longer needed.
		 *
		 * @returns Thenable indicating that the custom diff editor has been resolved.
		 */
		resolveCustomEditorSideBySideDiff?(documents: CustomEditorDiffDocuments<T>, webviewPanels: CustomEditorSideBySideDiffWebviewPanels, token: CancellationToken): Thenable<void> | void;
	}

	export interface CustomTextEditorProvider {

		/**
		 * Resolve a custom editor for a diff between two text resources using a single webview.
		 *
		 * @param documents Original and modified documents for the diff editor.
		 * @param webviewPanel The webview panel used to display the editor UI for this diff.
		 * @param token A cancellation token that indicates the result is no longer needed.
		 *
		 * @returns Thenable indicating that the custom diff editor has been resolved.
		 */
		resolveCustomTextEditorInlineDiff?(documents: CustomEditorDiffDocuments<TextDocument>, webviewPanel: WebviewPanel, token: CancellationToken): Thenable<void> | void;

		/**
		 * Resolve a side-by-side custom editor diff between two text resources.
		 *
		 * @param documents Original and modified documents for the diff editor.
		 * @param webviewPanels The webview panels used to display the original and modified sides of the diff.
		 * @param token A cancellation token that indicates the result is no longer needed.
		 *
		 * @returns Thenable indicating that the custom diff editor has been resolved.
		 */
		resolveCustomTextEditorSideBySideDiff?(documents: CustomEditorDiffDocuments<TextDocument>, webviewPanels: CustomEditorSideBySideDiffWebviewPanels, token: CancellationToken): Thenable<void> | void;

		/**
		 * Navigate to the next or previous change of a custom editor diff, e.g. via Go to Next Change.
		 * @param webviewPanel The panel of the diff: the inline diff's panel, or the modified panel of a side-by-side diff.
		 */
		// eslint-disable-next-line local/vscode-dts-provider-naming
		navigateCustomTextEditorDiffChange?(webviewPanel: WebviewPanel, direction: CustomEditorDiffChangeDirection, token: CancellationToken): Thenable<void> | void;
	}
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

declare module 'vscode' {

	export enum CustomTextEditorInitialMode {
		/**
		 * Open in reading mode.
		 */
		Read = 1,

		/**
		 * Open in editing mode.
		 */
		Edit = 2,
	}

	export interface CustomTextEditorOpenContext {
		/**
		 * Optional hint for the initial mode of the editor requested by the opener,
		 * without changing the user's persisted default. Passed only when initially
		 * resolving the editor; reused open editors keep their current mode.
		 */
		readonly initialMode?: CustomTextEditorInitialMode;
	}

	export interface CustomTextEditorProvider {
		resolveCustomTextEditor(document: TextDocument, webviewPanel: WebviewPanel, token: CancellationToken, openContext?: CustomTextEditorOpenContext): Thenable<void> | void;
	}
}

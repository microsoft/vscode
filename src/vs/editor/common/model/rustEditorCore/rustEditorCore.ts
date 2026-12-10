/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { resolveAmdNodeModulePath } from '../../../../amdX.js';
import { IEditorCore, typeScriptEditorCore } from '../editorCore.js';
import { RustBracketPairsTree } from './rustBracketPairsTree.js';
import { RustDecorationsTrees } from './rustDecorationsTrees.js';
import { RustEditorCore, RustEditorCoreModule } from './rustEditorCoreTypes.js';
import { RustMonospaceLineBreaksComputerFactory } from './rustLineBreaks.js';
import { RustTextBuffer, RustTextBufferBuilder } from './rustTextBuffer.js';
import { RustContiguousTokensStore, RustSparseTokensStore } from './rustTokensStores.js';
import { RustTreeSitterTokenStore } from './rustTreeSitterTokenStore.js';
import { RustLinesLayout } from './rustLinesLayout.js';
import { RustViewModelLines } from './rustViewModelLines.js';

/**
 * The editor core backed by the Rust/WASM data structures of `@vscode/editor-view`, using VS
 * Code's own for what the package does not provide.
 */
export function createRustEditorCore(core: RustEditorCore): IEditorCore {
	const createViewModelLines: IEditorCore['createViewModelLines'] = core.createViewModelLines && ((...args) => new RustViewModelLines(core, ...args));
	const createTreeSitterTokenStore = core.createTreeSitterTokenStore?.bind(core);
	const createLinesLayout = core.createLinesLayout?.bind(core);
	const createBracketPairsTree = core.createBracketPairsTree?.bind(core);
	const cursorCore = core.createCursorConfig && { createCursorConfig: core.createCursorConfig.bind(core) };
	return {
		...typeScriptEditorCore,
		id: 'rust',
		createTextBufferBuilder: () => new RustTextBufferBuilder(core.createTextBufferBuilder(), cursorCore),
		isOwnTextBuffer: textBuffer => textBuffer instanceof RustTextBuffer,
		createDecorationsTrees: () => new RustDecorationsTrees(core.createDecorationsTrees()),
		createContiguousTokensStore: languageIdCodec => new RustContiguousTokensStore(core.createContiguousTokensStore(), languageIdCodec),
		createSparseTokensStore: languageIdCodec => new RustSparseTokensStore(core.createSparseTokensStore(), languageIdCodec),
		createMonospaceLineBreaksComputerFactory: (breakBeforeChars, breakAfterChars) => new RustMonospaceLineBreaksComputerFactory(core.createMonospaceLineBreaks(breakBeforeChars, breakAfterChars)),
		createViewModelLines,
		...(createTreeSitterTokenStore ? { createTreeSitterTokenStore: textModel => new RustTreeSitterTokenStore(createTreeSitterTokenStore(textModel.getValueLength()), textModel) } : {}),
		...(createLinesLayout ? { createLinesLayout: (...args) => new RustLinesLayout({ createLinesLayout }, ...args) } : {}),
		...(createBracketPairsTree ? {
			createBracketPairsTree: (textModel, languageIdCodec, getLanguageConfiguration) => textModel.getTextBuffer() instanceof RustTextBuffer
				? new RustBracketPairsTree({ createBracketPairsTree }, textModel, languageIdCodec, getLanguageConfiguration)
				: undefined
		} : {}),
	};
}

let rustEditorCore: Promise<IEditorCore> | undefined;

/** Load `@vscode/editor-view`'s WASM module, shared with its renderer, and make its editor core. */
export function loadRustEditorCore(): Promise<IEditorCore> {
	if (!rustEditorCore) {
		const pending = (async () => {
			const url = resolveAmdNodeModulePath('@vscode/editor-view', 'dist/index.js');
			// Runtime-computed URL to keep bundlers from rewriting the import (same as @vscode/diff).
			const module = await import(/* webpackIgnore: true */ /* @vite-ignore */ `${url}`) as RustEditorCoreModule;
			if (typeof module.loadEditorCore !== 'function') {
				throw new Error('@vscode/editor-view has no editor core');
			}
			return createRustEditorCore(await module.loadEditorCore());
		})();
		rustEditorCore = pending;
		pending.catch(() => {
			if (rustEditorCore === pending) {
				rustEditorCore = undefined;
			}
		});
	}
	return rustEditorCore;
}

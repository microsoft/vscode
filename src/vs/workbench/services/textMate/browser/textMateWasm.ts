/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as vscodeTextmate from 'vscode-textmate';
import { importAMDNodeModule, resolveAmdNodeModulePath } from '../../../../amdX.js';
import { FileAccess, nodeModulesAsarUnpackedPath, nodeModulesPath } from '../../../../base/common/network.js';
import { isWeb } from '../../../../base/common/platform.js';
import { parse as parsePList } from '../../themes/common/plistParser.js';

type VSCodeTextmate = typeof vscodeTextmate;

const textMateWasmPath = 'release/wasm/vscode-textmate.wasm';

/**
 * The URI of the `.wasm` of `vscode-textmate/wasm`, the WebAssembly build of vscode-textmate.
 * Like `onig.wasm`, it is unpacked from the ASAR archive of built desktop products.
 */
export function getTextMateWasmUri(isBuilt: boolean): string {
	if (isWeb) {
		return resolveAmdNodeModulePath('vscode-textmate', textMateWasmPath);
	}
	return FileAccess.asBrowserUri(`${isBuilt ? nodeModulesAsarUnpackedPath : nodeModulesPath}/vscode-textmate/${textMateWasmPath}`).toString(true);
}

/**
 * Loads `vscode-textmate/wasm` with the `.wasm` at `wasmUri`. Each call makes a new instance.
 */
export async function loadTextMateWasm(wasmUri: string): Promise<VSCodeTextmate> {
	const [textMateWasm, response] = await Promise.all([
		importAMDNodeModule<typeof import('vscode-textmate/wasm')>('vscode-textmate', 'release/wasm/main.js'),
		fetch(wasmUri)
	]);
	if (!response.ok) {
		throw new Error(`Failed to load ${wasmUri}: ${response.status} ${response.statusText}`);
	}
	// Compiling from the response only works if the server sends the MIME type 'application/wasm', so pass the bytes.
	const data = await response.arrayBuffer();
	const textMate = await textMateWasm.loadWASM({ data, printErr: text => console.error(text) });
	const result: typeof textMate = {
		...textMate,
		// The WebAssembly build parses a grammar when its registry adds it, after `RegistryOptions.loadGrammar` returns,
		// and a grammar that fails to parse there fails the grammars that include it. Parse it here as well, so that a
		// malformed grammar throws inside the error handling of `loadGrammar`, like with the JavaScript build.
		parseRawGrammar: (content, filePath) => {
			if (filePath && /\.json$/.test(filePath)) {
				JSON.parse(content);
			} else {
				parsePList(content);
			}
			return textMate.parseRawGrammar(content, filePath);
		}
	};
	// The WebAssembly build has the API of vscode-textmate that VS Code uses, without its enums and metadata helpers.
	return result as unknown as VSCodeTextmate;
}

let rendererTextMateWasm: Promise<VSCodeTextmate> | undefined;

/**
 * The WebAssembly build of this window. Grammars and states of one instance can't be used with another,
 * so the tokenization support and the background tokenizers of the window share this one.
 */
export function getTextMateWasm(isBuilt: boolean): Promise<VSCodeTextmate> {
	if (!rendererTextMateWasm) {
		rendererTextMateWasm = loadTextMateWasm(getTextMateWasmUri(isBuilt));
		rendererTextMateWasm.catch(() => {
			rendererTextMateWasm = undefined;
		});
	}
	return rendererTextMateWasm;
}

/**
 * The WebAssembly build brings its own Oniguruma and never calls `RegistryOptions.onigLib`.
 */
export function createTextMateWasmOnigLib(): Promise<vscodeTextmate.IOnigLib> {
	return Promise.resolve({
		createOnigScanner: () => { throw new Error('The WebAssembly build of vscode-textmate uses its own Oniguruma'); },
		createOnigString: () => { throw new Error('The WebAssembly build of vscode-textmate uses its own Oniguruma'); },
	});
}

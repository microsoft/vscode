/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as vscodeTextmate from 'vscode-textmate';
import { AppResourcePath, FileAccess } from '../../../../base/common/network.js';

/**
 * The exports of the WebAssembly build of the Rust port of vscode-textmate (`rust/wasm` in microsoft/vscode-textmate#315),
 * which is vendored in `./wasm`.
 */
interface ITextMateWasmModule {
	readonly HEAPU8: Uint8Array;
	readonly HEAPU32: Uint32Array;
	_malloc(size: number): number;
	_free(ptr: number): void;
	_tm_out_ptr(): number;
	_tm_out_len(): number;
	_tm_state_free(state: number): void;
	_tm_state_depth(state: number): number;
	_tm_state_equals(a: number, b: number): number;
	_tm_grammar_free(grammar: number): void;
	_tm_grammar_tokenize_line(grammar: number, linePtr: number, lineLen: number, prevState: number, timeLimit: number): number;
	_tm_grammar_tokenize_line2(grammar: number, linePtr: number, lineLen: number, prevState: number, timeLimit: number): number;
	_tm_registry_new(): number;
	_tm_registry_free(registry: number): void;
	_tm_registry_set_theme(registry: number, themePtr: number, themeLen: number, colorMapPtr: number, colorMapLen: number): number;
	_tm_registry_get_color_map(registry: number): void;
	_tm_registry_add_source(registry: number, scopePtr: number, scopeLen: number, pathPtr: number, pathLen: number, contentPtr: number, contentLen: number, injectionsPtr: number, injectionsLen: number): number;
	_tm_registry_probe(registry: number, scopePtr: number, scopeLen: number): number;
	_tm_registry_load_grammar(registry: number, scopePtr: number, scopeLen: number, initialLanguage: number, configurationPtr: number, configurationLen: number): number;
	_tm_diff_state_stacks(first: number, second: number): void;
	_tm_apply_state_stack_diff(state: number, diffPtr: number, diffLen: number): number;
}

interface ITextMateWasmLoader {
	default(options: { print(text: string): void; printErr(text: string): void }): Promise<ITextMateWasmModule>;
}

type VSCodeTextmate = typeof vscodeTextmate;

type FontTuple = [startIndex: number, endIndex: number, fontFamily: string | null, fontSizeMultiplier: number | null, lineHeightMultiplier: number | null];

const textMateWasmLoaderPath: AppResourcePath = 'vs/workbench/services/textMate/browser/wasm/vscode-textmate-wasm.js';

export function getTextMateWasmLoaderUri(): string {
	return FileAccess.asBrowserUri(textMateWasmLoaderPath).toString(true);
}

let rendererTextMateWasm: Promise<VSCodeTextmate> | undefined;

/**
 * The WebAssembly build of this window. Grammars and states of one instance can't be used with another,
 * so the tokenization support and the background tokenizers of the window share this one.
 */
export function getTextMateWasm(): Promise<VSCodeTextmate> {
	if (!rendererTextMateWasm) {
		rendererTextMateWasm = createTextMateWasm(getTextMateWasmLoaderUri());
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

const RAW = Symbol('rawGrammar');

interface IRawGrammarSource {
	readonly content: string;
	readonly path: string;
}

/**
 * Loads the WebAssembly build from the ES module at `loaderUri`, which embeds the wasm binary, and returns the vscode-textmate API on top of it.
 * States and grammars live in wasm memory: they are released when their JavaScript objects are collected.
 */
export async function createTextMateWasm(loaderUri: string): Promise<VSCodeTextmate> {
	const loader = await import(/* webpackIgnore: true */ /* @vite-ignore */ loaderUri) as ITextMateWasmLoader;
	const M = await loader.default({ print: () => { }, printErr: text => console.error(text) });

	const encoder = new TextEncoder();
	const decoder = new TextDecoder();

	/** The text that the last call wrote to the out buffer. */
	function out(): string {
		const p = M._tm_out_ptr() >>> 0;
		const l = M._tm_out_len() >>> 0;
		return l === 0 ? '' : decoder.decode(M.HEAPU8.subarray(p, p + l));
	}

	/** Calls `fn` with a (pointer, length) pair of UTF-8 in wasm memory per string. */
	function withStrings<T>(strs: readonly string[], fn: (...args: number[]) => T): T {
		const ptrs: number[] = [];
		const args: number[] = [];
		try {
			for (const s of strs) {
				if (!s) {
					args.push(0, 0);
					continue;
				}
				const cap = s.length * 3 + 1;
				const p = M._malloc(cap) >>> 0;
				ptrs.push(p);
				const { written } = encoder.encodeInto(s, M.HEAPU8.subarray(p, p + cap));
				args.push(p, written);
			}
			return fn(...args);
		} finally {
			for (const p of ptrs) {
				M._free(p);
			}
		}
	}

	let lineBuf = 0;
	let lineCap = 0;
	/** Writes a line to the persistent line buffer and returns its UTF-8 length. */
	function putLine(s: string): number {
		const need = s.length * 3 + 1;
		if (need > lineCap) {
			if (lineBuf) {
				M._free(lineBuf);
			}
			lineCap = Math.max(need, 2 * lineCap, 4096);
			lineBuf = M._malloc(lineCap) >>> 0;
		}
		return encoder.encodeInto(s, M.HEAPU8.subarray(lineBuf, lineBuf + lineCap)).written;
	}

	function fontsFrom(list: FontTuple[]): vscodeTextmate.IFontInfo[] {
		return list.map(([startIndex, endIndex, fontFamily, fontSizeMultiplier, lineHeightMultiplier]) => ({ startIndex, endIndex, fontFamily, fontSizeMultiplier, lineHeightMultiplier }));
	}

	const states = new FinalizationRegistry<number>(h => M._tm_state_free(h));

	class StateStack implements vscodeTextmate.StateStack {
		_stackElementBrand: void = undefined;

		constructor(readonly handle: number) {
			if (handle) {
				states.register(this, handle);
			}
		}

		get depth(): number {
			return M._tm_state_depth(this.handle);
		}

		clone(): StateStack {
			return this;
		}

		equals(other: vscodeTextmate.StateStack): boolean {
			return other instanceof StateStack && (other.handle === this.handle || M._tm_state_equals(this.handle, other.handle) === 1);
		}
	}

	const INITIAL = new StateStack(0);

	function asState(state: vscodeTextmate.StateStack | null): StateStack {
		if (!state) {
			return INITIAL;
		}
		if (!(state instanceof StateStack)) {
			throw new Error('The state comes from another instance of vscode-textmate');
		}
		return state;
	}

	/** Wraps a returned state handle, which holds one reference. */
	function wrapState(h: number, prev: StateStack): StateStack {
		h = h >>> 0;
		if (h === prev.handle) {
			if (h) {
				M._tm_state_free(h);
			}
			return prev;
		}
		return h ? new StateStack(h) : INITIAL;
	}

	const grammars = new FinalizationRegistry<number>(h => M._tm_grammar_free(h));

	class Grammar implements vscodeTextmate.IGrammar {
		constructor(private readonly _handle: number) {
			grammars.register(this, _handle);
		}

		tokenizeLine(lineText: string, prevState: vscodeTextmate.StateStack | null, timeLimit = 0): vscodeTextmate.ITokenizeLineResult {
			const prev = asState(prevState);
			const len = putLine(lineText);
			const p = (M._tm_grammar_tokenize_line(this._handle, lineBuf, len, prev.handle, timeLimit >>> 0) >>> 0) >>> 2;
			const H = M.HEAPU32;
			const state = H[p];
			const stoppedEarly = H[p + 1] !== 0;
			const o: { tokens: [number, number, string[]][]; fonts: FontTuple[] } = JSON.parse(out());
			return {
				tokens: o.tokens.map(([startIndex, endIndex, scopes]) => ({ startIndex, endIndex, scopes })),
				ruleStack: wrapState(state, prev),
				stoppedEarly,
				fonts: fontsFrom(o.fonts),
			};
		}

		tokenizeLine2(lineText: string, prevState: vscodeTextmate.StateStack | null, timeLimit = 0): vscodeTextmate.ITokenizeLineResult2 {
			const prev = asState(prevState);
			const len = putLine(lineText);
			const p = (M._tm_grammar_tokenize_line2(this._handle, lineBuf, len, prev.handle, timeLimit >>> 0) >>> 0) >>> 2;
			const H = M.HEAPU32;
			const state = H[p];
			const stoppedEarly = H[p + 1] !== 0;
			const fontCount = H[p + 2];
			const n = H[p + 3];
			const tokens = H.slice(p + 4, p + 4 + n);
			return {
				tokens,
				ruleStack: wrapState(state, prev),
				stoppedEarly,
				fonts: fontCount ? fontsFrom(JSON.parse(out())) : [],
			};
		}
	}

	class Registry {
		private _handle: number;
		private readonly _asked = new Set<string>();

		constructor(private readonly _options: vscodeTextmate.RegistryOptions) {
			this._handle = M._tm_registry_new() >>> 0;
			if (_options.theme) {
				this.setTheme(_options.theme, _options.colorMap);
			}
		}

		dispose(): void {
			if (this._handle) {
				M._tm_registry_free(this._handle);
				this._handle = 0;
			}
		}

		setTheme(theme: vscodeTextmate.IRawTheme, colorMap?: string[]): void {
			// The workbench's color map starts with a hole at index 0, which JSON turns into null: keep every color at its index.
			const colors = colorMap ? JSON.stringify(Array.from(colorMap, c => typeof c === 'string' ? c : '')) : '';
			const ok = withStrings([JSON.stringify(theme), colors], (tp, tl, cp, cl) => M._tm_registry_set_theme(this._handle, tp, tl, cp, cl));
			if (!ok) {
				throw new Error(out());
			}
		}

		getColorMap(): string[] {
			M._tm_registry_get_color_map(this._handle);
			return JSON.parse(out());
		}

		loadGrammar(scopeName: string): Promise<vscodeTextmate.IGrammar | null> {
			return this._load(scopeName, 0, '');
		}

		loadGrammarWithConfiguration(scopeName: string, initialLanguage: number, configuration: vscodeTextmate.IGrammarConfiguration): Promise<vscodeTextmate.IGrammar | null> {
			return this._load(scopeName, initialLanguage, JSON.stringify(configuration || {}));
		}

		/** Asks the host for the grammar of a scope and adds it. */
		private async _ask(scopeName: string): Promise<void> {
			this._asked.add(scopeName);
			const raw = await this._options.loadGrammar(scopeName);
			if (!raw) {
				return;
			}
			const injections = this._options.getInjections?.(scopeName);
			const source = (raw as unknown as { [RAW]?: IRawGrammarSource })[RAW] ?? { content: JSON.stringify(raw), path: 'grammar.json' };
			const ok = withStrings([scopeName, source.path, source.content, Array.isArray(injections) ? JSON.stringify(injections) : ''],
				(sp, sl, pp, pl, tp, tl, ip, il) => M._tm_registry_add_source(this._handle, sp, sl, pp, pl, tp, tl, ip, il));
			if (!ok) {
				throw new Error(out());
			}
		}

		private async _load(scopeName: string, initialLanguage: number, configuration: string): Promise<vscodeTextmate.IGrammar | null> {
			while (true) {
				const missing = withStrings([scopeName], (sp, sl) => M._tm_registry_probe(this._handle, sp, sl));
				const toAsk: string[] = missing ? (JSON.parse(out()) as string[]).filter(s => !this._asked.has(s)) : [];
				if (toAsk.length === 0) {
					break;
				}
				for (const s of toAsk) {
					await this._ask(s);
				}
			}
			const g = withStrings([scopeName, configuration], (sp, sl, cp, cl) => M._tm_registry_load_grammar(this._handle, sp, sl, initialLanguage >>> 0, cp, cl)) >>> 0;
			if (g === 0) {
				const e = out();
				if (e) {
					throw new Error(e);
				}
				return null;
			}
			return new Grammar(g);
		}
	}

	/** Defers parsing to the module, which parses the content as JSON or plist by the file extension, as vscode-textmate does. */
	function parseRawGrammar(content: string, filePath?: string): vscodeTextmate.IRawGrammar {
		const source: IRawGrammarSource = { content, path: filePath || '' };
		return { [RAW]: source } as unknown as vscodeTextmate.IRawGrammar;
	}

	function diffStateStacksRefEq(first: vscodeTextmate.StateStack, second: vscodeTextmate.StateStack): vscodeTextmate.StackDiff {
		M._tm_diff_state_stacks(asState(first).handle, asState(second).handle);
		return JSON.parse(out());
	}

	function applyStateStackDiff(stack: vscodeTextmate.StateStack | null, diff: vscodeTextmate.StackDiff): vscodeTextmate.StateStack {
		const h = withStrings([JSON.stringify(diff)], (p, l) => M._tm_apply_state_stack_diff(asState(stack).handle, p, l)) >>> 0;
		return h ? new StateStack(h) : INITIAL;
	}

	const api = { Registry, INITIAL, parseRawGrammar, diffStateStacksRefEq, applyStateStackDiff };
	return api as unknown as VSCodeTextmate;
}

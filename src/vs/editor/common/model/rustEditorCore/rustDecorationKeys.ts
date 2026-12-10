/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ModelDecorationOptions } from '../textModel.js';

/**
 * Keys of decoration options for the Rust editor core: equal for options that a view paints alike
 * (the same classes, z-index, geometry flags, visibility rules and overview ruler color), so that the
 * decorations trees store a key per node and a renderer of the same module resolves each key once,
 * rather than each decoration's options crossing to it. Options made per decoration with the same
 * paint (diagnostics, find matches) share a key. Keys are never reused: there are as many as there
 * are distinct paints.
 */
class DecorationOptionsKeys {
	private readonly _keys = new WeakMap<ModelDecorationOptions, number>();
	private readonly _keysBySignature = new Map<string, number>();
	/** An options object of each key; key 0 is none. */
	private readonly _options: (ModelDecorationOptions | undefined)[] = [undefined];

	public keyOf(options: ModelDecorationOptions): number {
		let key = this._keys.get(options);
		if (key === undefined) {
			const signature = DecorationOptionsKeys._signature(options);
			key = this._keysBySignature.get(signature);
			if (key === undefined) {
				key = this._options.length;
				this._options.push(options);
				this._keysBySignature.set(signature, key);
			}
			this._keys.set(options, key);
		}
		return key;
	}

	/** Options with the paint of `key`, or `undefined` for a key this registry didn't give. */
	public optionsOf(key: number): ModelDecorationOptions | undefined {
		return this._options[key];
	}

	private static _signature(options: ModelDecorationOptions): string {
		const ruler = options.overviewRuler;
		return JSON.stringify([
			options.className,
			options.zIndex,
			options.isWholeLine,
			options.shouldFillLineOnLineBreak,
			options.showIfCollapsed,
			options.firstLineDecorationClassName,
			options.lineNumberClassName,
			options.inlineClassName,
			options.inlineClassNameAffectsLetterSpacing,
			options.beforeContentClassName,
			options.afterContentClassName,
			options.hideInCommentTokens,
			options.hideInStringTokens,
			ruler ? [ruler.color, ruler.darkColor, ruler.position] : null,
		]);
	}
}

export const decorationOptionsKeys = new DecorationOptionsKeys();

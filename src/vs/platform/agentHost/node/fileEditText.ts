/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Converts recorded file contents to text for line-based diffs and merges, and back. */
export interface IFileEditTextCodec {
	/** Whether the contents are UTF-8 text, rather than mapped one character per byte. */
	readonly isUtf8: boolean;
	decode(content: Uint8Array): string;
	encode(text: string): Uint8Array;
}

/**
 * The codec for line-based diffs and merges of `contents`. UTF-8 contents are
 * decoded as UTF-8 text. When any of them isn't UTF-8, such as a file saved in
 * Windows-1252 or Shift JIS, every content maps to one character per byte
 * instead: such encodings keep a line break as its own byte, so a line-based
 * merge keeps the exact bytes of every line. Returns `undefined` for binary
 * contents, which have a NUL byte.
 *
 * @param keepBom Whether UTF-8 text keeps its byte order mark.
 */
export function getFileEditTextCodec(contents: readonly Uint8Array[], keepBom: boolean): IFileEditTextCodec | undefined {
	if (contents.some(content => content.includes(0))) {
		return undefined;
	}
	if (contents.every(isUtf8)) {
		return {
			isUtf8: true,
			decode: content => new TextDecoder('utf-8', { ignoreBOM: keepBom }).decode(content),
			encode: text => new TextEncoder().encode(text),
		};
	}
	return BYTE_CODEC;
}

/**
 * Decodes the two sides of a file's diff to compare them and count changed
 * lines, a missing file as empty. UTF-8 decodes as with `TextDecoder`; content
 * in another encoding, like Windows-1252, maps one character per byte, so
 * different bytes, like an accent that changed, never decode to the same text.
 */
export function decodeFileEditDiffTexts(before: Uint8Array | undefined, after: Uint8Array | undefined): [string, string] {
	const contents = [before ?? new Uint8Array(), after ?? new Uint8Array()];
	const codec = getFileEditTextCodec(contents, false);
	const decode = (content: Uint8Array) => codec ? codec.decode(content) : new TextDecoder().decode(content);
	return [decode(contents[0]), decode(contents[1])];
}

const BYTE_CODEC: IFileEditTextCodec = {
	isUtf8: false,
	decode: content => {
		let text = '';
		for (let i = 0; i < content.length; i += 0x2000) {
			text += String.fromCharCode(...content.subarray(i, i + 0x2000));
		}
		return text;
	},
	encode: text => {
		const content = new Uint8Array(text.length);
		for (let i = 0; i < text.length; i++) {
			content[i] = text.charCodeAt(i);
		}
		return content;
	},
};

function isUtf8(content: Uint8Array): boolean {
	try {
		new TextDecoder('utf-8', { fatal: true }).decode(content);
		return true;
	} catch {
		return false;
	}
}

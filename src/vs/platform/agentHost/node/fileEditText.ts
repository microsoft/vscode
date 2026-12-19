/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Converts recorded file contents to text for line-based diffs and merges, and back. */
interface IFileEditTextCodec {
	/** Whether the contents are UTF-8 text, rather than mapped one character per byte. */
	readonly isUtf8: boolean;
	decode(content: Uint8Array): string;
	encode(text: string): Uint8Array;
}

/**
 * The codec for line-based diffs and merges of `contents`. UTF-8 contents are
 * decoded as UTF-8 text. When some of them aren't UTF-8, such as a file saved
 * in Windows-1252 or Shift JIS, every content maps to one character per byte
 * instead: such encodings keep a line break as its own byte, so a line-based
 * merge keeps the exact bytes of every line. Returns `undefined` for binary
 * contents, which have a NUL byte or, when some contents aren't UTF-8, other
 * control characters than whitespace, and when contents that aren't UTF-8
 * come with UTF-8 text that isn't ASCII, as they are in different encodings.
 *
 * @param keepBom Whether UTF-8 text keeps its byte order mark.
 */
export function getFileEditTextCodec(contents: readonly Uint8Array[], keepBom: boolean): IFileEditTextCodec | undefined {
	if (contents.some(content => content.includes(0))) {
		return undefined;
	}
	if (contents.every(content => isUtf8(content))) {
		return {
			isUtf8: true,
			decode: content => new TextDecoder('utf-8', { ignoreBOM: keepBom }).decode(content),
			encode: text => new TextEncoder().encode(text),
		};
	}
	if (contents.some(content => (!isAscii(content) && isUtf8(content)) || hasControlCharacters(content))) {
		return undefined;
	}
	return {
		isUtf8: false,
		decode: decodeOneCharacterPerByte,
		encode: text => Buffer.from(text, 'latin1'),
	};
}

/**
 * Decodes the two sides of a file's diff to compare them and count changed
 * lines, a missing file as empty. UTF-8 decodes as with `TextDecoder`; when a
 * side isn't UTF-8, like text in Windows-1252 or binary content, both sides map
 * one character per byte, so different bytes, like an accent that changed,
 * never decode to the same text. Unlike merging, comparing needs no text.
 *
 * @param keepBom Whether UTF-8 text keeps its byte order mark.
 */
export function decodeFileEditDiffTexts(before: Uint8Array | undefined, after: Uint8Array | undefined, keepBom = false): [string, string] {
	const contents = [before ?? new Uint8Array(), after ?? new Uint8Array()];
	const decode = contents.every(content => isUtf8(content)) ? (content: Uint8Array) => new TextDecoder('utf-8', { ignoreBOM: keepBom }).decode(content) : decodeOneCharacterPerByte;
	return [decode(contents[0]), decode(contents[1])];
}

function decodeOneCharacterPerByte(content: Uint8Array): string {
	return Buffer.from(content.buffer, content.byteOffset, content.byteLength).toString('latin1');
}

/** Whether `content` is valid UTF-8. */
export function isUtf8(content: Uint8Array): boolean {
	try {
		new TextDecoder('utf-8', { fatal: true }).decode(content);
		return true;
	} catch {
		return false;
	}
}

/** Whether `content` has only ASCII bytes, the same text in UTF-8 and in encodings like Windows-1252. */
export function isAscii(content: Uint8Array): boolean {
	return content.every(byte => byte < 0x80);
}

/** Whether `content` has control characters other than tabs, line breaks and the like, which text rarely has. */
function hasControlCharacters(content: Uint8Array): boolean {
	return content.some(byte => byte < 0x20 && (byte < 0x09 || byte > 0x0D));
}

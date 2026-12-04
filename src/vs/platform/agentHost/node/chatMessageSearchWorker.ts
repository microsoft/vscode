/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as marked from '../../../base/common/marked/marked.js';
import { createRegExp, isHighSurrogate, isLowSurrogate } from '../../../base/common/strings.js';
import { hasKey } from '../../../base/common/types.js';
import type { SearchMatch, SearchQuery } from '../common/state/protocol/channels-search/state.js';

export interface IChatSearchText {
	readonly turnId: string;
	readonly text: string;
	readonly markdown: boolean;
}

export interface IChatSearchWork {
	readonly pattern: Pick<SearchQuery, 'text' | 'matchCase' | 'wholeWord' | 'isRegex'>;
	readonly parts: readonly IChatSearchText[];
	readonly limit: number;
}

export interface IChatSearchHit {
	readonly turnId: string;
	readonly match: SearchMatch;
}

const entities: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', apos: '\'', quot: '"', nbsp: '\u00a0' };

function decodeText(text: string): string {
	return text.replace(/&(?<entity>amp|lt|gt|apos|quot|nbsp|#\d+|#x[\da-f]+);/gi, (match, entity: string) => {
		if (!entity.startsWith('#')) {
			return entities[entity.toLowerCase()] ?? match;
		}
		const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
		return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '\ufffd';
	});
}

/** Project only rendered prose and code, never Markdown link destinations, definitions or HTML attributes. */
function visibleText(tokens: readonly marked.Token[], separator: string): string {
	const pieces: string[] = [];
	let hidden = false;
	for (const entry of tokens) {
		const token = entry as marked.MarkedToken;
		if (token.type === 'html') {
			if (/^<(?:script|style)\b/i.test(token.raw)) {
				hidden = !/<\/(?:script|style)>/i.test(token.raw);
			} else if (/^<\/(?:script|style)>/i.test(token.raw)) {
				hidden = false;
			} else if (!hidden && /^<br\s*\/?>$/i.test(token.raw)) {
				pieces.push('\n');
			}
		} else if (!hidden) {
			switch (token.type) {
				case 'paragraph': case 'heading': case 'link': case 'strong': case 'em': case 'del':
					pieces.push(visibleText(token.tokens, ''));
					break;
				case 'list':
					pieces.push(...token.items.map(item => visibleText(item.tokens, '\n')));
					break;
				case 'blockquote':
					pieces.push(visibleText(token.tokens, '\n'));
					break;
				case 'table':
					for (const row of [token.header, ...token.rows]) {
						pieces.push(row.map(cell => visibleText(cell.tokens, '')).join('\t'));
					}
					break;
				case 'text':
					pieces.push(!hasKey(token, { inRawBlock: true }) && token.tokens ? visibleText(token.tokens, '') : decodeText(token.text));
					break;
				case 'codespan': case 'code': case 'escape':
					pieces.push(token.text);
					break;
				case 'br':
					pieces.push('\n');
					break;
			}
		}
	}
	return pieces.join(separator);
}

function snippet(text: string, index: number, length: number): SearchMatch {
	let start = Math.max(0, index - 48);
	let end = Math.min(text.length, index + Math.min(length, 160) + 48);
	if (isLowSurrogate(text.charCodeAt(start))) {
		start = Math.max(0, start - 1);
	}
	if (isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))) {
		end++;
	}
	return { text: text.slice(start, end), highlights: [{ rangeStart: index - start, rangeEnd: Math.min(end, index + length) - start }] };
}

process.on('message', ({ pattern, parts, limit }: IChatSearchWork) => {
	const hits: IChatSearchHit[] = [];
	const regex = createRegExp(pattern.text, !!pattern.isRegex, { matchCase: pattern.matchCase, wholeWord: pattern.wholeWord, global: true, unicode: true });
	for (const part of parts) {
		const text = part.markdown ? visibleText(marked.lexer(part.text), '\n') : part.text;
		for (const match of text.matchAll(regex)) {
			if (match[0].length) {
				hits.push({ turnId: part.turnId, match: snippet(text, match.index, match[0].length) });
				if (hits.length === limit) {
					break;
				}
			}
		}
		if (hits.length === limit) {
			break;
		}
	}
	process.send!(hits);
});

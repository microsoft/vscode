/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../../../base/common/uri.js';

/**
 * Minimal session view the title matcher needs. Kept structural so both the
 * workbench chat input (`IChatSessionsService` items) and the Agents window
 * (`ISessionsManagementService` sessions) can feed it without pulling in a
 * service dependency, which keeps the matcher unit-testable in isolation.
 */
export interface ISessionTitleCandidate {
	readonly title: string;
	readonly resource: URI;
}

export const enum SessionTitleMatchKind {
	/** Exactly one session matched the typed title. */
	Resolved = 1,
	/** Several distinct sessions matched; the caller must not guess. */
	Ambiguous = 2,
	/** No session matched. */
	NotFound = 3,
}

export interface ISessionTitleMatch {
	readonly kind: SessionTitleMatchKind;
	/** Present only when kind is `Resolved`. */
	readonly resource?: URI;
}

/**
 * Normalize a session title or typed token for comparison: case-fold and
 * collapse runs of whitespace. Mirrors the normalization the Agents-window
 * `#session` completion already applies (`replace(/\s+/g, ' ').trim()`), so a
 * title typed in full matches the same way the completion list filters.
 */
export function normalizeSessionTitle(value: string): string {
	return value.toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Resolve a `#session:<title>` token (only the `<title>` part is passed in,
 * after the `#session:` prefix) to a single session.
 *
 * Matching is longest-wins against normalized titles:
 *   1. an exact normalized match always wins;
 *   2. otherwise a typed value that is a whitespace-boundary prefix of exactly
 *      one session title resolves to it; a prefix shared by several titles is
 *      ambiguous;
 *   3. anything else is {@link SessionTitleMatchKind.NotFound}.
 *
 * The current session is excluded by the caller (pass a filtered candidate
 * list), which keeps this function free of widget state.
 */
export function matchSessionByTitle(
	typedTitle: string,
	candidates: readonly ISessionTitleCandidate[]
): ISessionTitleMatch {
	const needle = normalizeSessionTitle(typedTitle);
	if (!needle) {
		return { kind: SessionTitleMatchKind.NotFound };
	}

	const normalized = candidates.map(candidate => ({
		resource: candidate.resource,
		title: normalizeSessionTitle(candidate.title)
	}));

	// 1. exact matches.
	const exact = normalized.filter(candidate => candidate.title === needle);
	if (exact.length === 1) {
		return { kind: SessionTitleMatchKind.Resolved, resource: exact[0].resource };
	}
	if (exact.length > 1) {
		return { kind: SessionTitleMatchKind.Ambiguous };
	}

	// 2. prefix matches, longest typed prefix first is implied by exact-only
	//    prefixes here: a candidate title matches when the needle is a whole
	//    leading sequence of its words.
	const wordsOf = (title: string): string[] => title.split(' ').filter(Boolean);
	const prefixMatches = normalized.filter(candidate => {
		const titleWords = wordsOf(candidate.title);
		const needleWords = wordsOf(needle);
		if (needleWords.length === 0 || needleWords.length >= titleWords.length) {
			return false;
		}
		return titleWords.slice(0, needleWords.length).every((word, i) => word === needleWords[i]);
	});
	if (prefixMatches.length === 1) {
		return { kind: SessionTitleMatchKind.Resolved, resource: prefixMatches[0].resource };
	}
	if (prefixMatches.length > 1) {
		return { kind: SessionTitleMatchKind.Ambiguous };
	}

	return { kind: SessionTitleMatchKind.NotFound };
}

/** `#session:` completion token prefix, shared by the completion and the matcher. */
export const sessionReferenceTokenPrefix = '#session:';

const SESSION_TOKEN_LINE = new RegExp(`${sessionReferenceTokenPrefix}([^\\n]*)`, 'gi');

export interface ISessionTitleToken {
	/** Raw text after `#session:` up to the line end, not trimmed by the matcher rule. */
	readonly rawTitle: string;
	/** Absolute start index of the whole `#session:...` token in the text. */
	readonly start: number;
	/** Absolute end index (exclusive) of the matched token span. */
	readonly end: number;
}

/**
 * Find fully-typed `#session:<title>` tokens in a submitted message. The title
 * run extends to the end of the line; callers resolve each with
 * {@link matchSessionByTitle}. This is intentionally line-scoped so a session
 * title never swallows the following sentence: the longest token whose resolved
 * session exists wins because the resolver only returns whole-word prefixes.
 */
export function findSessionTitleTokens(text: string): ISessionTitleToken[] {
	const tokens: ISessionTitleToken[] = [];
	SESSION_TOKEN_LINE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = SESSION_TOKEN_LINE.exec(text)) !== null) {
		const rawTitle = match[1];
		// Strip trailing punctuation/space that ends a reference inside prose.
		const trimmedTitle = rawTitle.replace(/\s+$/, '');
		if (!trimmedTitle) {
			continue;
		}

		tokens.push({
			rawTitle: trimmedTitle,
			start: match.index,
			end: match.index + sessionReferenceTokenPrefix.length + rawTitle.length
		});
	}
	return tokens;
}

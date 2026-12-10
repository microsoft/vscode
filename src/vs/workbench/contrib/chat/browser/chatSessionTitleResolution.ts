/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IChatRequestVariableEntry } from '../common/attachments/chatVariableEntries.js';
import { findSessionTitleTokens, ISessionTitleCandidate, matchSessionByTitle, SessionTitleMatchKind } from './widget/input/editor/sessionTitleMatcher.js';

/**
 * A source of sessions whose titles a fully typed `#session:<title>` token can
 * resolve against. Each window registers the sessions it can see (the workbench
 * registers `IChatSessionsService` items, the Agents window registers
 * `ISessionsManagementService` sessions), so the widget sending the request
 * never has to know which services a given window happens to expose.
 */
export interface IChatSessionTitleProvider {
	/** Human readable session titles paired with their stable resources. */
	getSessionTitleCandidates(cancel: CancellationToken): Promise<ISessionTitleCandidate[]>;
}

export const enum SessionTitleResolutionKind {
	Resolved = 1,
	/** Several sessions matched the typed title. */
	Ambiguous = 2,
	/** No session matched. */
	NotFound = 3,
	/** No provider is registered in this window. */
	Unavailable = 4,
}

export interface ISessionTitleResolution {
	readonly kind: SessionTitleResolutionKind;
	/** Present only when kind is {@link SessionTitleResolutionKind.Resolved}. */
	readonly resource?: URI;
}

const providers = new Map<string, IChatSessionTitleProvider>();

/**
 * Register a session title provider under a window-unique handle. Re-registering
 * under the same handle replaces the previous provider. The returned disposable
 * unregisters it again.
 */
export function registerSessionTitleProvider(handle: string, provider: IChatSessionTitleProvider): { dispose(): void } {
	providers.set(handle, provider);
	return toDisposable(() => {
		if (providers.get(handle) === provider) {
			providers.delete(handle);
		}
	});
}

/**
 * Resolve a typed `#session:<title>` value across all registered providers.
 * Candidates are deduplicated by resource so the same session surfaced by two
 * providers does not make an otherwise exact title ambiguous.
 */
export async function resolveSessionTitleReference(typedTitle: string, cancel: CancellationToken): Promise<ISessionTitleResolution> {
	if (providers.size === 0) {
		return { kind: SessionTitleResolutionKind.Unavailable };
	}
	const byResource = new Map<string, ISessionTitleCandidate>();
	for (const provider of providers.values()) {
		const candidates = await provider.getSessionTitleCandidates(cancel);
		for (const candidate of candidates) {
			const resourceString = candidate.resource.toString();
			if (!byResource.has(resourceString)) {
				byResource.set(resourceString, candidate);
			}
		}
	}
	const match = matchSessionByTitle(typedTitle, Array.from(byResource.values()));
	switch (match.kind) {
		case SessionTitleMatchKind.Resolved:
			return { kind: SessionTitleResolutionKind.Resolved, resource: match.resource };
		case SessionTitleMatchKind.Ambiguous:
			return { kind: SessionTitleResolutionKind.Ambiguous };
		default:
			return { kind: SessionTitleResolutionKind.NotFound };
	}
}

export interface IResolvedSessionTitleAttachments {
	/** `sessionReference` entries for tokens that resolved unambiguously. */
	readonly attachments: IChatRequestVariableEntry[];
	/** Typed titles that matched zero or several sessions; their text stays as typed. */
	readonly unresolvedTitles: string[];
}

/**
 * Build a `sessionReference` entry for every fully typed `#session:<title>`
 * token in a submitted message that resolves to a single session. The entries
 * carry the session resource, exactly the shape the `#session:` completion
 * produces when a suggestion is accepted, so downstream consumers do not
 * distinguish a resolved token from an accepted completion. Tokens resolving to
 * zero or several sessions are not attached and are reported in
 * {@link IResolvedSessionTitleAttachments.unresolvedTitles} so a caller can
 * warn: nothing is guessed and the current session is never attached. The
 * providers are consulted only when the text actually carries `#session:`.
 */
export async function resolveSessionTitleReferencesInText(
	text: string,
	alreadyAttached: readonly IChatRequestVariableEntry[],
	currentSessionResource: URI | undefined,
	cancel: CancellationToken
): Promise<IResolvedSessionTitleAttachments> {
	const attachments: IChatRequestVariableEntry[] = [];
	const unresolvedTitles: string[] = [];
	const attachedStrings = new Set(alreadyAttached.map(entry => entry.id));
	for (const tokenMatch of findSessionTitleTokens(text)) {
		if (cancel.isCancellationRequested) {
			break;
		}
		const resolution = await resolveSessionTitleReference(tokenMatch.rawTitle, cancel);
		if (resolution.kind === SessionTitleResolutionKind.Resolved && resolution.resource) {
			if (currentSessionResource && resolution.resource.toString() === currentSessionResource.toString()) {
				continue;
			}
			const resourceString = resolution.resource.toString();
			if (attachedStrings.has(resourceString)) {
				continue;
			}
			attachedStrings.add(resourceString);
			attachments.push({
				kind: 'sessionReference',
				// The attachment identifier is the session resource, shared with the completion path.
				id: resourceString,
				name: tokenMatch.rawTitle,
				fullName: tokenMatch.rawTitle,
				value: resolution.resource,
			});
		} else if (resolution.kind === SessionTitleResolutionKind.Ambiguous || resolution.kind === SessionTitleResolutionKind.NotFound) {
			unresolvedTitles.push(tokenMatch.rawTitle);
		}
	}
	return { attachments, unresolvedTitles };
}

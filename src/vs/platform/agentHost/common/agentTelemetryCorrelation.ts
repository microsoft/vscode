/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { toErrorMessage } from '../../../base/common/errorMessage.js';
import { getErrorCode } from '../../../base/common/errors.js';
import { hash, StringSHA1 } from '../../../base/common/hash.js';
import { escapeRegExpCharacters } from '../../../base/common/strings.js';
import type { URI } from '../../../base/common/uri.js';
import { AgentSession } from './agent.js';
import { DEFAULT_CHAT_ID, getAgentHostChatId, parseChatUri } from './state/sessionState.js';

/** Owning Agent Host session and optional session-scoped hashed chat identifier for telemetry. */
export interface ITelemetryChatIdentity {
	readonly agentSessionId: string;
	readonly chatSessionId?: string;
}

/** Correlates migration diagnostics without emitting the backend session URI. */
export function getTelemetryMigrationSessionId(session: URI): string {
	const hash = new StringSHA1();
	hash.update(session.toString());
	return hash.digest();
}

/** Removes the migrating session's identifiers before the telemetry service applies its general error cleaning. */
export function getTelemetryMigrationErrorMessage(error: unknown, session: URI): string | undefined {
	if (error === undefined) {
		return undefined;
	}
	const sessionId = session.path.startsWith('/') ? session.path.substring(1) : session.path;
	const message = toErrorMessage(error);
	const code = getErrorCode(error);
	// Escaped or truncated invalid arguments cannot be safely redacted by matching the complete identifier.
	if (!sessionId || /[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(sessionId)
		|| code === 'ERR_INVALID_ARG_VALUE' || code === 'ERR_INVALID_ARG_TYPE'
		|| message.includes('without null bytes') || /(?:argument ['"]path['"]|['"]path['"] argument)/i.test(message)) {
		return 'Migration error details redacted: invalid session identifier or argument.';
	}
	const identifiers = new Set([session.toString(), session.toString(true), sessionId, encodeURIComponent(sessionId)]);
	const alternatives = [...identifiers].filter(value => value.length > 0).sort((a, b) => b.length - a.length).map(escapeRegExpCharacters).join('|');
	// Frontend and backend schemes differ, but carry the same session identifier.
	return message.replace(new RegExp(`(?:[a-z][a-z0-9+.-]*:\\/+)?(?:${alternatives})`, 'gi'), '[REDACTED: session]');
}

/**
 * The chat identifier within its session, derived from the URI alone so the host and the client agree:
 * a shaped default chat is `default`, any other chat uses its client chat id. An opaque default chat
 * is indistinguishable from an opaque peer here and reports its uuid.
 */
export function getTelemetryChatId(chat: string | URI): string {
	return parseChatUri(chat)?.chatId === DEFAULT_CHAT_ID ? DEFAULT_CHAT_ID : getAgentHostChatId(chat);
}

/** Hashes the chat identifier within its owning session; correlate it with the session identifier, not on its own. */
export function getTelemetryChatSessionId(chat: string | URI): string {
	return String(hash(getTelemetryChatId(chat)));
}

/** Resolves the owning session ID and optional hashed chat ID; omits chatSessionId if no chat URI is given. */
export function getTelemetryChatIdentity(ownerSessionUri: URI | undefined, chatUri?: string | URI): ITelemetryChatIdentity | undefined {
	if (!ownerSessionUri) {
		return undefined;
	}
	const agentSessionId = AgentSession.id(ownerSessionUri);
	if (!agentSessionId) {
		return undefined;
	}
	const chatSessionId = chatUri ? getTelemetryChatSessionId(chatUri) : undefined;
	return chatSessionId ? { agentSessionId, chatSessionId } : { agentSessionId };
}

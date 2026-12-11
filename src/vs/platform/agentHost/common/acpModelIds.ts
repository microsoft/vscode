/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { MODEL_ROUTER_MODEL_ID_PREFIX } from './modelRouter.js';

/**
 * The catalog id of the host's own "Agent Default" entry, which selects the model a session started on.
 * A peer's model ids are data in the peer's namespace, so this id cannot be one the peer sends: the
 * `acp:` prefix is reserved for the host and {@link encodeAcpModelId} escapes any peer id that has it.
 */
export const ACP_AGENT_DEFAULT_MODEL_ID = 'acp:default';

const NATIVE_PREFIX = 'acp:native:';
const HOST_PREFIX = 'acp:';
/** What the workbench model picker presents as the Copilot Auto model, for any provider. */
const AUTO_MODEL_ID = 'auto';
/** Before the synthetic entry had its own id it was `default`; stored selections still hold that. */
const LEGACY_AGENT_DEFAULT_MODEL_ID = 'default';

function isReservedPeerModelId(id: string): boolean {
	return id === AUTO_MODEL_ID || id.startsWith(HOST_PREFIX) || id.startsWith(MODEL_ROUTER_MODEL_ID_PREFIX);
}

/**
 * The catalog id for a model the peer offers. Ids the host or the workbench give a meaning to are escaped,
 * so no catalog entry can share an id with another or be mistaken for a host entry. Every other id is
 * unchanged, so selections that were stored for ordinary models stay valid.
 */
export function encodeAcpModelId(peerModelId: string): string {
	return isReservedPeerModelId(peerModelId) ? NATIVE_PREFIX + peerModelId : peerModelId;
}

export type AcpModelSelection =
	/** The host's "Agent Default" entry: the model the session started on. */
	| { readonly kind: 'startingModel' }
	/** A model the peer offers, by the exact value to send to it. */
	| { readonly kind: 'peer'; readonly id: string };

/**
 * Reads a selected catalog id. The inverse of {@link encodeAcpModelId}, plus the earlier spelling of Agent
 * Default (`default`), which means Agent Default only while the peer does not offer a model of that name.
 */
export function decodeAcpModelId(id: string, peerOffers: ReadonlySet<string>): AcpModelSelection {
	if (id === ACP_AGENT_DEFAULT_MODEL_ID || (id === LEGACY_AGENT_DEFAULT_MODEL_ID && !peerOffers.has(id))) {
		return { kind: 'startingModel' };
	}
	return { kind: 'peer', id: id.startsWith(NATIVE_PREFIX) ? id.slice(NATIVE_PREFIX.length) : id };
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { vBoolean, vEnum, vLiteral, vNumber, vObj, vOptionalProp, vString, vUnion } from '../../../base/common/validation.js';
import type { RemoteAgentHostLocationPreference } from './remoteAgentHostLocationPreference.js';

/**
 * Schema version for the shared local agent-host endpoint registry under
 * `<userDataPath>/agent-host/local-endpoint/`. Each running agent host owns
 * one entry file at `entries/<sha256hex>.json`, re-published every
 * {@link AGENT_HOST_ENDPOINT_REFRESH_INTERVAL_MS}; readers additionally
 * merge any legacy `metadata.json` array left by older builds (read-only). This
 * schema is shared with the Rust CLI
 * (`cli/src/tunnels/agent_host_registry.rs`); field renames or removals MUST be
 * coordinated across both languages.
 *
 * Version 1 was the editor-only, socket-path-only schema
 * (`ILocalAgentHostEndpointMetadata` in `node/localAgentHostMetadata.ts`).
 * Version 2 generalizes the registry to hold both editor (socket/pipe) and
 * standalone CLI (TCP) endpoints so every locally running agent host is
 * discoverable from one place. Changing the on-disk container (one file per
 * instance vs. the historical single shared array) did not change this
 * serialized entry shape or `AGENT_HOST_ENDPOINT_REGISTRY_SCHEMA_VERSION`.
 */
export const AGENT_HOST_ENDPOINT_REGISTRY_SCHEMA_VERSION = 2;

/**
 * How often a live owner re-publishes its own entry file, so that readers
 * which cannot check its PID (a `foreign` entry, see
 * {@link classifyAgentHostEndpointOrigin}) can tell it still has an owner.
 * Matches `ENTRY_REFRESH_INTERVAL` in the Rust CLI.
 */
export const AGENT_HOST_ENDPOINT_REFRESH_INTERVAL_MS = 60 * 60 * 1000;

/**
 * A `foreign` entry whose file has not been re-published for this long has
 * lost its owner (an earlier boot, a restarted container, a machine that is
 * gone) and is deleted by readers. It spans many refresh intervals, so a
 * briefly stalled owner keeps its entry, and an entry deleted in error returns
 * at the owner's next refresh. Matches `FOREIGN_ENTRY_EXPIRY` in the Rust CLI.
 */
export const AGENT_HOST_FOREIGN_ENTRY_EXPIRY_MS = 24 * 60 * 60 * 1000;

/**
 * Kind of process that owns an agent host endpoint. Controls
 * ownership/default-selection policy on the client; it is not by itself a
 * measure of trust or of registry identity (see {@link IAgentHostEndpointIdentity}).
 */
export type AgentHostServerType = 'editor' | 'standalone';

/**
 * How to physically connect to an endpoint. Editor endpoints are always a
 * Unix domain socket or Windows named pipe; the standalone Rust CLI
 * currently only ever publishes a TCP endpoint.
 */
export type AgentHostEndpointAddress =
	| { readonly type: 'socket'; readonly path: string }
	| { readonly type: 'tcp'; readonly host: string; readonly port: number };

/**
 * One entry of the shared local agent-host endpoint registry. Each live
 * agent host serializes exactly one of these as its own
 * `entries/<sha256hex>.json` file; a legacy `metadata.json` (and the
 * `code agent endpoints` SSH inventory) instead carries a JSON array of them.
 */
export interface IAgentHostEndpointMetadata {
	readonly schemaVersion: typeof AGENT_HOST_ENDPOINT_REGISTRY_SCHEMA_VERSION;
	readonly type: AgentHostServerType;
	readonly pid: number;
	readonly instanceId: string;
	readonly protocolVersion: string;
	readonly connectionToken: string;
	readonly endpoint: AgentHostEndpointAddress;
	readonly quality?: string;
	readonly tunnelName?: string;
	/**
	 * Set while scheduled Automations are the only reason this host stays
	 * alive and it is the only host in the registry. A starting VS Code
	 * server replaces such a host instead of sharing it.
	 */
	readonly automationOnly?: true;
	/**
	 * Opaque value naming the PID namespace {@link pid} belongs to (the machine,
	 * boot and container that issued it), when the OS provides one. Registries on a shared
	 * file system (e.g. an NFS `$HOME`) are read by several machines whose PIDs
	 * are unrelated; this lets a reader recognise entries it cannot judge.
	 * Readers only compare it for equality. Absent on platforms that provide
	 * none and in entries written by older builds. Not part of entry identity.
	 */
	readonly machineNonce?: string;
}

/**
 * The subset of {@link IAgentHostEndpointMetadata} that identifies a unique
 * registry entry/owner: `(type, pid, instanceId)`. `instanceId` makes
 * identity safe across PID reuse and rapid process replacement; `pid` alone
 * is not a safe key because operating systems recycle PIDs.
 */
export interface IAgentHostEndpointIdentity {
	readonly type: AgentHostServerType;
	readonly pid: number;
	readonly instanceId: string;
}

const endpointAddressValidator = vUnion(
	vObj({ type: vLiteral('socket'), path: vString() }),
	vObj({ type: vLiteral('tcp'), host: vString(), port: vNumber() }),
);

const entryValidator = vObj({
	schemaVersion: vNumber(),
	type: vEnum('editor', 'standalone'),
	pid: vNumber(),
	instanceId: vString(),
	protocolVersion: vString(),
	connectionToken: vString(),
	endpoint: endpointAddressValidator,
	quality: vOptionalProp(vString()),
	tunnelName: vOptionalProp(vString()),
	automationOnly: vOptionalProp(vBoolean()),
	machineNonce: vOptionalProp(vString()),
});

/**
 * Structurally validates one raw registry entry and returns it typed, or
 * `undefined` if it is malformed or its `schemaVersion` is not the one this
 * build understands. Every field is treated as untrusted input.
 */
export function parseAgentHostEndpointMetadataEntry(raw: unknown): IAgentHostEndpointMetadata | undefined {
	const { content, error } = entryValidator.validate(raw);
	if (error) {
		return undefined;
	}
	if (content.schemaVersion !== AGENT_HOST_ENDPOINT_REGISTRY_SCHEMA_VERSION) {
		// Unsupported (older/newer) schema version: ignore rather than reject
		// the whole registry, so a foreign writer's entry cannot hide every
		// other live writer's endpoint.
		return undefined;
	}
	if (!Number.isSafeInteger(content.pid) || content.pid <= 0) {
		return undefined;
	}
	if (content.endpoint.type === 'tcp' && (!Number.isSafeInteger(content.endpoint.port) || content.endpoint.port <= 0 || content.endpoint.port > 65535)) {
		return undefined;
	}

	return {
		schemaVersion: AGENT_HOST_ENDPOINT_REGISTRY_SCHEMA_VERSION,
		type: content.type,
		pid: content.pid,
		instanceId: content.instanceId,
		protocolVersion: content.protocolVersion,
		connectionToken: content.connectionToken,
		endpoint: content.endpoint,
		quality: content.quality,
		tunnelName: content.tunnelName,
		...(content.automationOnly === true ? { automationOnly: true } : {}),
		machineNonce: content.machineNonce,
	};
}

/**
 * Whose PID namespace an entry's `pid` belongs to, relative to the reading process:
 * - `local`: issued on this machine in this boot, or the entry or reader carries
 *   no machine nonce (older builds, non-Linux): a PID liveness check is valid.
 * - `foreign`: written under a different machine nonce: another machine sharing
 *   the registry (e.g. an NFS `$HOME`), another container on this one, or an
 *   earlier boot. Its PID means nothing here, so the entry is never trusted,
 *   and is deleted only once its file is {@link AGENT_HOST_FOREIGN_ENTRY_EXPIRY_MS}
 *   old. Mirrors `classify_entry_origin` in the Rust CLI.
 */
export type AgentHostEndpointOrigin = 'local' | 'foreign';

export function classifyAgentHostEndpointOrigin(entry: Pick<IAgentHostEndpointMetadata, 'machineNonce'>, localMachineNonce: string | undefined): AgentHostEndpointOrigin {
	return entry.machineNonce && localMachineNonce && entry.machineNonce !== localMachineNonce ? 'foreign' : 'local';
}

/**
 * Parses an array-shaped registry payload (`AgentHostEndpointMetadata[]`) —
 * a legacy `metadata.json` file or the `code agent endpoints` SSH inventory.
 * Every entry is validated independently: malformed entries and entries with
 * an unsupported `schemaVersion` are dropped rather than failing the entire
 * read. A non-array top-level value yields an empty registry.
 */
export function parseAgentHostEndpointRegistry(raw: unknown): IAgentHostEndpointMetadata[] {
	if (!Array.isArray(raw)) {
		return [];
	}
	const entries: IAgentHostEndpointMetadata[] = [];
	for (const item of raw) {
		const entry = parseAgentHostEndpointMetadataEntry(item);
		if (entry) {
			entries.push(entry);
		}
	}
	return entries;
}

/**
 * Whether a VS Code server or Agents Window remote connection of `quality`
 * should share the agent host of `entry` rather than start its own. Only
 * `standalone` hosts are shared; `editor` hosts belong to a running VS Code
 * window. The `protocolVersion` of entries published by the CLI is a fixed
 * placeholder, so protocol compatibility is left to the connection handshake.
 */
export function isShareableAgentHostEndpoint(entry: IAgentHostEndpointMetadata, quality: string | undefined): boolean {
	return entry.type === 'standalone' && (!entry.quality || !quality || entry.quality === quality);
}

/** Selects the first matching endpoint in the newest-first order produced by registry readers and `code agent endpoints`. */
export function selectAgentHostEndpoint(entries: readonly IAgentHostEndpointMetadata[], quality: string | undefined, preference: RemoteAgentHostLocationPreference | undefined): IAgentHostEndpointMetadata | undefined {
	if (preference === 'editor') {
		const editor = entries.find(entry => entry.type === 'editor');
		if (editor) {
			return editor;
		}
	}
	return entries.find(entry => isShareableAgentHostEndpoint(entry, quality));
}

/** Stable string key for `(type, pid, instanceId)`, suitable for use as a Map key. */
export function getAgentHostEndpointIdentityKey(identity: IAgentHostEndpointIdentity): string {
	return `${identity.type}:${identity.pid}:${identity.instanceId}`;
}

/**
 * Canonical UTF-8 input hashed to derive an identity's `<sha256hex>.json` entry
 * file name. The `\0` separators are unambiguous (no field contains NUL) and the
 * encoding is shared byte-for-byte with the Rust CLI; it MUST NOT change without
 * a coordinated update on both sides.
 */
export function getAgentHostEndpointIdentityHashInput(identity: IAgentHostEndpointIdentity): string {
	return `${identity.type}\0${identity.pid}\0${identity.instanceId}`;
}

export function isSameAgentHostEndpointIdentity(a: IAgentHostEndpointIdentity, b: IAgentHostEndpointIdentity): boolean {
	return a.type === b.type && a.pid === b.pid && a.instanceId === b.instanceId;
}

/**
 * Deduplicates entries by `(type, pid, instanceId)`. If a duplicate identity
 * appears more than once (for example a legacy `metadata.json` entry and a
 * newer per-instance entry file both describe the same owner), the entry
 * encountered later in `entries` wins, since it is presumed to be the most
 * recently written copy.
 */
export function dedupeAgentHostEndpointMetadata(entries: readonly IAgentHostEndpointMetadata[]): IAgentHostEndpointMetadata[] {
	const byIdentity = new Map<string, IAgentHostEndpointMetadata>();
	for (const entry of entries) {
		byIdentity.set(getAgentHostEndpointIdentityKey(entry), entry);
	}
	return [...byIdentity.values()];
}

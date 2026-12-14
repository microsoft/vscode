/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ACP_AGENT_PROVIDER_PREFIX, type AgentProvider } from './agent.js';
import { ACP_TELEMETRY_PROVIDER } from './agentHostTelemetryProvider.js';

const LOCAL_AGENT_HOST_SESSION_TYPE_PREFIX = 'agent-host-';
export const REMOTE_AGENT_HOST_SESSION_TYPE_PREFIX = 'remote-';
export const CLOUD_SANDBOX_TASK_SCHEME = 'cloud-sandbox-task';

/** Identifies the Copilot agent family without changing the host's provider ID or implying runtime capabilities. */
export function isCopilotAgentHostProvider(provider: AgentProvider | undefined): boolean {
	return provider === 'copilotcli' || provider === 'copilot';
}

/** Identifies local and remote Copilot agent-host session types, preserving their existing URI schemes. */
export function isCopilotAgentHostSessionType(sessionType: string): boolean {
	if (sessionType === CLOUD_SANDBOX_TASK_SCHEME) {
		return true;
	}
	const provider = parseAgentHostHarness(sessionType);
	return provider !== undefined && isCopilotAgentHostProvider(provider)
		&& (!isRemoteAgentHostSessionType(sessionType) || parseRemoteAgentHostSessionTypeAuthority(sessionType, provider) !== undefined);
}

/**
 * Builds the unique per-connection identifier for a remote agent host.
 *
 * This string is used as the resource URI scheme registered via
 * `registerChatSessionContentProvider` and as the language model vendor /
 * `targetChatSessionType` published by `AgentHostLanguageModelProvider`.
 */
export function remoteAgentHostSessionTypeId(connectionAuthority: string, agentProvider: AgentProvider): string {
	return `${remoteAgentHostSessionTypeAuthorityPrefix(connectionAuthority)}${agentProvider}`;
}

/**
 * Builds the authority-specific prefix for remote agent host session types.
 */
export function remoteAgentHostSessionTypeAuthorityPrefix(connectionAuthority: string): string {
	return `${REMOTE_AGENT_HOST_SESSION_TYPE_PREFIX}${connectionAuthority}-`;
}

/**
 * Returns whether the given session type uses the remote agent host scheme.
 */
export function isRemoteAgentHostSessionType(sessionType: string): boolean {
	return sessionType.startsWith(REMOTE_AGENT_HOST_SESSION_TYPE_PREFIX);
}

/**
 * Finds the best matching remote agent host authority from a known candidate set.
 *
 * Remote session types are formatted as `remote-{authority}-{provider}` and
 * authorities may contain `-`, so callers should match against the full set of
 * known authorities instead of splitting the session type.
 */
export function findRemoteAgentHostSessionTypeAuthority(sessionType: string, connectionAuthorities: Iterable<string>): string | undefined {
	if (!isRemoteAgentHostSessionType(sessionType)) {
		return undefined;
	}

	let bestMatch: string | undefined;
	for (const authority of connectionAuthorities) {
		if (isRemoteAgentHostSessionTypeForAuthority(sessionType, authority) && (!bestMatch || authority.length > bestMatch.length)) {
			bestMatch = authority;
		}
	}
	return bestMatch;
}

function isRemoteAgentHostSessionTypeForAuthority(sessionType: string, connectionAuthority: string): boolean {
	return !!connectionAuthority && sessionType.startsWith(remoteAgentHostSessionTypeAuthorityPrefix(connectionAuthority));
}

/**
 * Extracts the harness/provider suffix from a remote agent host session type.
 *
 * Remote session types are formatted as `remote-{authority}-{provider}`. The
 * authority may contain `-`, but provider names do not, so the harness is the
 * final `-`-delimited segment. Returns `undefined` for non-remote session types.
 */
export function parseRemoteAgentHostHarness(sessionType: string): string | undefined {
	if (!isRemoteAgentHostSessionType(sessionType)) {
		return undefined;
	}
	const lastDash = sessionType.lastIndexOf('-');
	const harness = sessionType.slice(lastDash + 1);
	return harness || undefined;
}

/**
 * Extracts the logical harness/provider from a local or remote agent-host session type.
 */
export function parseAgentHostHarness(sessionType: string): string | undefined {
	if (sessionType.startsWith(LOCAL_AGENT_HOST_SESSION_TYPE_PREFIX)) {
		return sessionType.slice(LOCAL_AGENT_HOST_SESSION_TYPE_PREFIX.length) || undefined;
	}
	return parseRemoteAgentHostHarness(sessionType);
}

/**
 * Translates the session type of a window's own agent host to the session type
 * of another window that connects to the same host as the remote agent host
 * with `connectionAuthority`. An editor window of a VS Code remote reaches the
 * agent host on its remote machine as its own agent host, while the Agents
 * Window connects to that host as a remote agent host.
 */
export function toRemoteAgentHostSessionType(sessionType: string, connectionAuthority: string): string | undefined {
	const provider = sessionType.startsWith(LOCAL_AGENT_HOST_SESSION_TYPE_PREFIX) ? sessionType.slice(LOCAL_AGENT_HOST_SESSION_TYPE_PREFIX.length) : undefined;
	return provider ? remoteAgentHostSessionTypeId(connectionAuthority, provider) : undefined;
}

/** The inverse of {@link toRemoteAgentHostSessionType}. */
export function toLocalAgentHostSessionType(sessionType: string, connectionAuthority: string): string | undefined {
	const prefix = remoteAgentHostSessionTypeAuthorityPrefix(connectionAuthority);
	const provider = connectionAuthority && sessionType.startsWith(prefix) ? sessionType.slice(prefix.length) : undefined;
	return provider ? `${LOCAL_AGENT_HOST_SESSION_TYPE_PREFIX}${provider}` : undefined;
}

/**
 * Extracts the connection authority from a remote agent host session type when the provider is known.
 */
export function parseRemoteAgentHostSessionTypeAuthority(sessionType: string, agentProvider: AgentProvider): string | undefined {
	if (!isRemoteAgentHostSessionType(sessionType)) {
		return undefined;
	}

	const providerSuffix = `-${agentProvider}`;
	if (!sessionType.endsWith(providerSuffix)) {
		return undefined;
	}

	const authority = sessionType.slice(REMOTE_AGENT_HOST_SESSION_TYPE_PREFIX.length, sessionType.length - providerSuffix.length);
	return authority || undefined;
}

/**
 * Whether the session type serves a user-configured ACP agent: the bare provider id (`acp-<id>`, which the Agents
 * window uses) or the local session type (`agent-host-acp-<id>`). A remote session type is not recognised: its
 * authority and the user-typed agent id can both contain `-`, so the provider cannot be separated reliably, and
 * callers collapse remote types before reporting them.
 */
export function isAcpAgentHostSessionType(sessionType: string): boolean {
	if (isRemoteAgentHostSessionType(sessionType)) {
		return false;
	}
	return sessionType.startsWith(ACP_AGENT_PROVIDER_PREFIX) || !!parseAgentHostHarness(sessionType)?.startsWith(ACP_AGENT_PROVIDER_PREFIX);
}

/** Provider ids that VS Code defines, the only harnesses a remote session type is reported as. */
const KNOWN_TELEMETRY_HARNESSES: ReadonlySet<string> = new Set(['copilotcli', 'copilot', 'claude', 'codex']);

/**
 * The harness to report on telemetry for a local or remote session type: `acp` for a configured local ACP agent.
 * A remote session type ends in a provider id whose own `-` cannot be told from the authority's, so it is reported
 * only when its last segment is a provider VS Code defines, and as `other` otherwise.
 */
export function getAgentHostHarnessForTelemetry(sessionType: string): string | undefined {
	if (isAcpAgentHostSessionType(sessionType)) {
		return ACP_TELEMETRY_PROVIDER;
	}
	const harness = parseAgentHostHarness(sessionType);
	if (harness === undefined) {
		return undefined;
	}
	return isRemoteAgentHostSessionType(sessionType) && !KNOWN_TELEMETRY_HARNESSES.has(harness) ? 'other' : harness;
}

/** The session type to report on telemetry: a configured ACP agent loses the user-typed agent id. */
export function getAgentHostSessionTypeForTelemetry(sessionType: string): string {
	if (!isAcpAgentHostSessionType(sessionType)) {
		return sessionType;
	}
	return sessionType.startsWith(ACP_AGENT_PROVIDER_PREFIX) ? ACP_TELEMETRY_PROVIDER : `${LOCAL_AGENT_HOST_SESSION_TYPE_PREFIX}${ACP_TELEMETRY_PROVIDER}`;
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ACP_AGENT_PROVIDER_PREFIX } from './agent.js';

/** Telemetry value for every user-configured ACP agent. */
export const ACP_TELEMETRY_PROVIDER = 'acp';

/**
 * Whether the provider's identity and its catalog values are defined by VS Code. A user-configured ACP agent
 * is not: its id is typed by the user and its models, modes and tools are supplied by the peer process.
 */
export function isCodeOwnedAgentProvider(provider: string): boolean {
	return !provider.startsWith(ACP_AGENT_PROVIDER_PREFIX);
}

/** The provider to report on telemetry: ACP agents collapse to their family, since their ids are user-supplied. */
export function toAgentHostTelemetryProvider(provider: string): string;
export function toAgentHostTelemetryProvider(provider: string | undefined): string | undefined;
export function toAgentHostTelemetryProvider(provider: string | undefined): string | undefined {
	return provider !== undefined && !isCodeOwnedAgentProvider(provider) ? ACP_TELEMETRY_PROVIDER : provider;
}

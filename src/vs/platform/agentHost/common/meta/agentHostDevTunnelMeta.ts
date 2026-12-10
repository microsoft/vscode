/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { vBoolean, vObj, vOptionalProp, vString } from '../../../../base/common/validation.js';

/**
 * Present when a client that reaches the host through its GitHub environment can ask the host to also share itself
 * through a Dev Tunnel. Its value is the host's current {@link IAgentHostDevTunnelStatus}.
 */
export const AgentHostDevTunnelCapabilityMetaKey = 'vscode.devTunnel';

/** A Dev Tunnel the host is shared through. */
export interface IAgentHostDevTunnel {
	/** The tunnel's name, which names its VS Code remote authority `tunnel+<name>`. */
	readonly name: string;
	readonly tunnelId: string;
}

/**
 * Whether a host is shared through a Dev Tunnel next to its GitHub environment.
 */
export interface IAgentHostDevTunnelStatus {
	/** The host is shared through a Dev Tunnel next to its GitHub environment, also while that tunnel reconnects. */
	readonly shared?: boolean;
	/** The tunnel, while it is connected. */
	readonly tunnel?: IAgentHostDevTunnel;
}

export const agentHostDevTunnelValidator = vObj({
	name: vString(),
	tunnelId: vString(),
});

export const agentHostDevTunnelStatusValidator = vObj({
	shared: vOptionalProp(vBoolean()),
	tunnel: vOptionalProp(agentHostDevTunnelValidator),
});

/**
 * Returns the Dev Tunnel status a host advertised in its initialize result, or `undefined` if it cannot share itself
 * through a Dev Tunnel for this connection.
 */
export function getAgentHostDevTunnelStatus(result: { readonly _meta?: Readonly<Record<string, unknown>> } | undefined): IAgentHostDevTunnelStatus | undefined {
	const value = result?._meta?.[AgentHostDevTunnelCapabilityMetaKey];
	return value === undefined ? undefined : agentHostDevTunnelStatusValidator.validate(value).content;
}

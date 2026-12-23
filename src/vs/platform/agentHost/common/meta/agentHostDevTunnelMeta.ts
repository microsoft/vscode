/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isObject } from '../../../../base/common/types.js';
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

const agentHostDevTunnelErrorReasons = [
	/** The host is not shared as a GitHub environment. */
	'notShared',
	/** No window of the host's application took the request, so none is open. */
	'noWindow',
	/** The tunnel didn't connect in time. */
	'timedOut',
	/** The host is shutting down. */
	'shuttingDown',
	/** The host's application has no Dev Tunnels. */
	'unsupported',
	/** The host's application has no Dev Tunnels sign-in for the GitHub account of the GitHub environment. */
	'signInRequired',
	/** Dev Tunnels rejected the sign-in the host's application has for that account. */
	'signInRejected',
	/** The tunnel didn't start for another reason, which the host logs. */
	'failed',
] as const;

/**
 * Why a host couldn't share itself through a Dev Tunnel or stop sharing, so that clients can explain it in their own
 * words and name the host as they list it. It is the `reason` in the `data` of the error the host responds with.
 */
export type AgentHostDevTunnelErrorReason = typeof agentHostDevTunnelErrorReasons[number];

/** The `data` of an error a host responds with when it couldn't share itself through a Dev Tunnel or stop sharing. */
export interface IAgentHostDevTunnelErrorData {
	readonly reason: AgentHostDevTunnelErrorReason;
	/**
	 * The host accepts `vscode/requestDevTunnelSignIn`, which asks the user of the host's application to sign in to
	 * Dev Tunnels. Set for the `signInRequired` and `signInRejected` reasons.
	 */
	readonly canRequestSignIn?: boolean;
}

export function isAgentHostDevTunnelErrorReason(value: unknown): value is AgentHostDevTunnelErrorReason {
	return (agentHostDevTunnelErrorReasons as readonly unknown[]).includes(value);
}

/** Returns the reason in the `data` of a host's Dev Tunnel error, or `undefined` for other errors and unknown reasons. */
export function getAgentHostDevTunnelErrorReason(data: unknown): AgentHostDevTunnelErrorReason | undefined {
	const reason = isObject(data) ? (data as { readonly reason?: unknown }).reason : undefined;
	return isAgentHostDevTunnelErrorReason(reason) ? reason : undefined;
}

/** Returns whether the `data` of a host's Dev Tunnel error says that the host can be asked to sign in to Dev Tunnels. */
export function canRequestAgentHostDevTunnelSignIn(data: unknown): boolean {
	return isObject(data) && (data as { readonly canRequestSignIn?: unknown }).canRequestSignIn === true;
}

/**
 * Returns the Dev Tunnel status a host advertised in its initialize result, or `undefined` if it cannot share itself
 * through a Dev Tunnel for this connection.
 */
export function getAgentHostDevTunnelStatus(result: { readonly _meta?: Readonly<Record<string, unknown>> } | undefined): IAgentHostDevTunnelStatus | undefined {
	const value = result?._meta?.[AgentHostDevTunnelCapabilityMetaKey];
	return value === undefined ? undefined : agentHostDevTunnelStatusValidator.validate(value).content;
}

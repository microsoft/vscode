/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Event } from '../../../base/common/event.js';
import type { IDisposable } from '../../../base/common/lifecycle.js';

// Channels with a scheme of their own, served over AHP's `subscribe`, `dispatchAction`, `action` and `unsubscribe`
// outside the protocol's channel types. AHP reserves `x-` names for such implementation-defined channel schemes and
// action types, which peers use by agreement (`docs/specification/overview.md`, Extensions).

/** An action on a custom channel. Its `type` names the channel's scheme, as in `x-example/changed`. */
export interface IAgentHostCustomChannelAction {
	readonly type: string;
	readonly [key: string]: unknown;
}

/** Serves one custom channel scheme on a host. */
export interface IAgentHostCustomChannelProvider {
	/**
	 * Opens `channel` for one client connection. Throws a `ProtocolError` to refuse it. The host closes it when the
	 * client unsubscribes, subscribes to it again, or disconnects.
	 */
	open(channel: string, clientId: string): IAgentHostCustomChannel;
}

/** A custom channel the host opened for one client connection. */
export interface IAgentHostCustomChannel extends IDisposable {
	/** The chat or session the channel shows. The client must be able to see it, as when it subscribes to it. */
	readonly resource?: string;
	/** The channel's state when it opens, sent as the `subscribe` snapshot. */
	readonly state: object;
	/** The host's actions, sent to the client after the snapshot. */
	readonly onDidAction: Event<IAgentHostCustomChannelAction>;
	/** An action the client dispatched on the channel. */
	dispatch(action: IAgentHostCustomChannelAction): void;
}

/** A client's subscription to a custom channel. It subscribes again whenever its connection reconnects. */
export interface IAgentHostCustomChannelSubscription extends IDisposable {
	/**
	 * The channel's state, each time the host sends it: when subscribed, and again after a reconnect. The host has
	 * then forgotten what the client sent on the channel before.
	 */
	readonly onDidSnapshot: Event<unknown>;
	/** The host's actions after the latest snapshot. */
	readonly onDidAction: Event<IAgentHostCustomChannelAction>;
	/** Sends an action on the channel. Dropped until the channel is subscribed, and while the connection is down. */
	dispatch(action: IAgentHostCustomChannelAction): void;
}

/** `InitializeResult._meta` key listing the custom channel schemes a host serves to the client. */
export const AgentHostCustomChannelsMetaKey = 'vscode.customChannels';

export function getCustomChannelScheme(channel: string): string | undefined {
	const colon = channel.indexOf(':');
	return colon > 0 ? channel.slice(0, colon) : undefined;
}

export function servesAgentHostCustomChannel(result: { readonly _meta?: Readonly<Record<string, unknown>> } | undefined, scheme: string): boolean {
	const schemes = result?._meta?.[AgentHostCustomChannelsMetaKey];
	return Array.isArray(schemes) && schemes.includes(scheme);
}

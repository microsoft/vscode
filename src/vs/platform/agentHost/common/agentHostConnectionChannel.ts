/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Event } from '../../../base/common/event.js';
import type { IDisposable } from '../../../base/common/lifecycle.js';

// Connection channels: channels a host serves to one client connection at a time over AHP's `subscribe`,
// `dispatchAction`, `action` and `unsubscribe`, outside the replicated state every client shares. Each subscription
// has its own state and actions, which the host does not keep for replay. They include protocol-defined channels such
// as `ahp-search:` and implementation-defined ones, whose `x-` schemes and action types peers use by agreement
// (`docs/specification/overview.md`, Extensions).

/** An action on a connection channel, as in `search/queryChanged` or `x-example/changed`. */
export interface IAgentHostConnectionChannelAction {
	readonly type: string;
	readonly [key: string]: unknown;
}

/** Serves one connection channel scheme on a host. */
export interface IAgentHostConnectionChannelProvider {
	/**
	 * Opens `channel` for one client connection. Throws a `ProtocolError` to refuse it. The host closes it when the
	 * client unsubscribes, subscribes to it again, or disconnects.
	 */
	open(channel: string, clientId: string): IAgentHostConnectionChannel;
}

/** A connection channel the host opened for one client connection. */
export interface IAgentHostConnectionChannel extends IDisposable {
	/** The chat or session the channel shows. The client must be able to see it, as when it subscribes to it. */
	readonly resource?: string;
	/** The channel's state when it opens, sent as the `subscribe` snapshot. */
	readonly state: object;
	/** The host's actions, sent to the client after the snapshot. */
	readonly onDidAction: Event<IAgentHostConnectionChannelAction>;
	/** An action the client dispatched on the channel. */
	dispatch(action: IAgentHostConnectionChannelAction): void;
}

/** A client's subscription to a connection channel. It subscribes again whenever its connection reconnects. */
export interface IAgentHostConnectionChannelSubscription extends IDisposable {
	/**
	 * The channel's state, each time the host sends it: when subscribed, and again after a reconnect. The host has
	 * then forgotten what the client sent on the channel before.
	 */
	readonly onDidSnapshot: Event<unknown>;
	/** The host's actions after the latest snapshot. */
	readonly onDidAction: Event<IAgentHostConnectionChannelAction>;
	/** Sends an action on the channel. Dropped until the channel is subscribed, and while the connection is down. */
	dispatch(action: IAgentHostConnectionChannelAction): void;
}

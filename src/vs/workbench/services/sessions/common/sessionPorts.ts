/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { IObservable, IReader } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

export const SESSION_DESKTOP_ENABLED_SETTING = 'sessions.sessionDesktop.enabled';
export const OPEN_SANDBOX_DESKTOP_COMMAND_ID = 'sessions.ports.openSandboxDesktop';

/** A port forwarded to an address that a browser can open. */
export interface ISessionPort {
	readonly port: number;
	readonly url: string;
}

/** A forwarded port of the {@link ISessionPorts} with {@link portsId}. */
export interface ISessionPortItem extends ISessionPort {
	/** The {@link ISessionPorts.id} of the ports the port belongs to. */
	readonly portsId: string;
}

export type SessionPortsState =
	/** The ports are being read. */
	| { readonly kind: 'loading' }
	| { readonly kind: 'loaded'; readonly ports: readonly ISessionPortItem[] }
	/** Port forwarding isn't available for the session or the account. */
	| { readonly kind: 'unavailable' }
	| { readonly kind: 'error' };

export type SessionPortOperationResult<T> =
	| { readonly kind: 'done'; readonly value: T }
	/** Port forwarding isn't available for the session or the account. */
	| { readonly kind: 'unavailable' }
	/** The operation may have applied; the ports are read again to find out. */
	| { readonly kind: 'uncertain' }
	| { readonly kind: 'failed' }
	| { readonly kind: 'cancelled' };

/** A WebSocket to a forwarded port that the window can open without credentials. Dispose it to close the connection. */
export interface ISessionPortWebSocket extends IDisposable {
	/** A one-time `ws:` address that accepts a single connection. */
	readonly url: string;
}

/** Control is available only on a desktop that can also be viewed. */
export type SessionDesktopSupport = 'loading' | 'error' | 'preview' | 'control';

export function supportsSessionDesktopPreview(ports: ISessionPorts | undefined, reader: IReader | undefined): boolean {
	if (!ports || ports.state.read(reader).kind === 'unavailable') {
		return false;
	}
	const support = ports.desktopSupport?.read(reader);
	return support === 'preview' || support === 'control';
}

export type SessionPortWebSocketResult =
	| { readonly kind: 'done'; readonly value: ISessionPortWebSocket }
	/** There's no credential to send; signing in may help. */
	| { readonly kind: 'signInRequired' }
	/** The forwarded port rejected the credential. */
	| { readonly kind: 'unauthorized' }
	/** The port isn't forwarded. */
	| { readonly kind: 'notForwarded' }
	/** The port is forwarded, but nothing on the machine accepted the connection. */
	| { readonly kind: 'notListening' }
	/** This window can't open WebSockets to forwarded ports. */
	| { readonly kind: 'unsupported' }
	| { readonly kind: 'failed' }
	| { readonly kind: 'cancelled' };

/**
 * The forwarded ports of the machine a session runs on. Sessions that run on the same machine share them.
 *
 * The ports are read on {@link refresh}, which {@link ISessionPortsService} calls when a session opens.
 * After that they are only read again on {@link refresh}, or after an operation that may have failed.
 * Never on a timer, and not when a Ports view is shown.
 */
export interface ISessionPorts {
	/** Identifies the machine whose ports these are, such as a sandbox environment. */
	readonly id: string;
	readonly state: IObservable<SessionPortsState>;
	readonly desktopSupport?: IObservable<SessionDesktopSupport | undefined>;
	/** Whether a read or an operation is in flight. */
	readonly busy: IObservable<boolean>;

	/** Reads the ports again, replacing a read in flight. */
	refresh(): void;
	/** Forwards a port privately, or returns its existing forwarding. */
	forwardPort(port: number): Promise<SessionPortOperationResult<ISessionPortItem>>;
	/** Stops forwarding a port without stopping the server that listens on it. */
	stopForwardingPort(port: number): Promise<SessionPortOperationResult<void>>;
	/**
	 * Opens a WebSocket to a forwarded port with the credentials the port requires, which a browser WebSocket can't
	 * send. When supplied, `sameMachineAs` pins the connection to the machine of an already opened port.
	 */
	openWebSocket?(item: ISessionPortItem, protocols: readonly string[], token: CancellationToken, sameMachineAs?: ISessionPortItem): Promise<SessionPortWebSocketResult>;
}

/** Provides the forwarded ports of the sessions that run on machines it can forward ports of. */
export interface ISessionPortsProvider {
	/**
	 * The ports of the session with the given resource, or `undefined` when the provider can't forward its ports.
	 * Returns the same object for every session on the same machine, so switching between them keeps
	 * listing the known ports while they are read again.
	 */
	getPorts(sessionResource: URI, reader: IReader | undefined): ISessionPorts | undefined;
}

export const ISessionPortsService = createDecorator<ISessionPortsService>('sessionPortsService');

/**
 * The forwarded ports of the current session of a window, from the first {@link ISessionPortsProvider}
 * that provides them. Each window registers its own implementation, which knows its current session.
 */
export interface ISessionPortsService {
	readonly _serviceBrand: undefined;

	/** The ports of the current session, read once each time a session opens. */
	readonly current: IObservable<ISessionPorts | undefined>;

	/** Resolves the session's machine independently of the focused chat. */
	getPorts(sessionResource: URI, reader: IReader | undefined): ISessionPorts | undefined;
	registerProvider(provider: ISessionPortsProvider): IDisposable;
}

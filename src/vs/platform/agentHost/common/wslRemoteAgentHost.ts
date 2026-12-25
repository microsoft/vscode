/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { IDisposable } from '../../../base/common/lifecycle.js';
import { localize } from '../../../nls.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import type { IRelayMessage } from './relayTransport.js';

/**
 * IPC channel name for the main-process WSL service.
 */
export const WSL_REMOTE_AGENT_HOST_CHANNEL = 'wslRemoteAgentHost';

export const WSL_INSTALL_DOCS_URL = 'https://aka.ms/vscode-agent-wsl';

/**
 * Prefix for WSL display addresses (`wsl:<distro>`). This is NOT a `ws://`
 * URL — it identifies a managed WSL connection and must never be funneled
 * into the raw WebSocket connect path.
 */
export const WSL_ADDRESS_PREFIX = 'wsl:';

/** Controls whether opening a chat automatically starts its stopped WSL host. */
export const WslAutoStartSettingId = 'chat.agentHost.wsl.autoStart';

/**
 * Libraries the server's Node.js needs that musl distributions such as Alpine
 * don't install by default. Connection errors name the missing ones verbatim.
 */
export const WSL_MUSL_SERVER_LIBRARIES: readonly string[] = ['libstdc++.so.6', 'libgcc_s.so.1'];

/** Installs {@link WSL_MUSL_SERVER_LIBRARIES} with Alpine's `apk`; `libstdc++` depends on `libgcc`. */
export const WSL_INSTALL_SERVER_LIBRARIES_COMMAND = 'apk add --update-cache libstdc++';

/** A system library that the server's Node.js couldn't use, from the dynamic loader's error. */
export interface IWSLServerLibraryError {
	/** `missing` when the library isn't installed, `outdated` when it lacks a symbol or symbol version. */
	readonly kind: 'missing' | 'outdated';
	/** `libstdc++`, `libgcc` or `glibc` when the error tells which library it is. */
	readonly library: string | undefined;
	/** The library file, symbol or symbol version that wasn't found, verbatim. */
	readonly detail: string;
}

/**
 * Explains why the server can't run in a distribution. Connection errors include this message,
 * which troubleshooting recognizes in the language it was localized in.
 */
export function formatWSLServerLibraryError(distro: string, error: IWSLServerLibraryError): string {
	if (error.kind === 'missing') {
		return localize('wslServerLibraryMissing', "The Velocity server can't run in '{0}' because {1} is missing. Install the package that provides it in the distribution as root, then connect again.", distro, error.detail);
	}
	return error.library
		? localize('wslServerLibraryOutdated', "The Velocity server can't run in '{0}' because the distribution's {1} is too old ({2} not found). Update the distribution's packages, upgrading to a newer release if needed, then connect again.", distro, error.library, error.detail)
		: localize('wslServerLibrariesOutdated', "The Velocity server can't run in '{0}' because the distribution's system libraries are too old ({1} not found). Update the distribution's packages, upgrading to a newer release if needed, then connect again.", distro, error.detail);
}

/**
 * A WSL distribution discovered via `wsl --list`. Only WSL 2 distros are
 * surfaced — WSL 1 lacks the kernel features needed to host the agent.
 */
export interface IWSLDistro {
	readonly name: string;
	readonly isDefault: boolean;
	readonly isRunning: boolean;
	readonly version: 2;
}

export interface IWSLAgentHostConfig {
	readonly distro: string;
	/** Display name (defaults to the distro name in callers). */
	readonly name: string;
	/** Dev override: custom command to start the remote agent host. See SSH equivalent. */
	readonly remoteAgentHostCommand?: string;
	/** Whether an explicit user action initiated the connection. */
	readonly userInitiated?: boolean;
}

export interface IWSLConnectProgress {
	readonly connectionKey: string;
	readonly message: string;
}

export interface IWSLConnectResult {
	readonly connectionId: string;
	/** Display address: `wsl:<distro>`. NOT the underlying ws:// URL. */
	readonly address: string;
	readonly distro: string;
	readonly name: string;
	readonly connectionToken: string | undefined;
}

export interface IWSLAgentHostConnection extends IDisposable {
	readonly distro: string;
	readonly localAddress: string;
	readonly name: string;
	readonly onDidClose: Event<void>;
}

/**
 * A WSL distro the user has connected to during this or a previous window.
 * Persisted by {@link IWSLRemoteAgentHostService} so its connection factory
 * can supply startup entries. This is the WSL analogue of the tunnel
 * service's cached-tunnels list — WSL connections are managed in-memory and
 * are never written to the remote agent hosts setting.
 */
export interface IWSLCachedDistro {
	readonly distro: string;
	readonly name: string;
}

export const IWSLRemoteAgentHostService = createDecorator<IWSLRemoteAgentHostService>('wslRemoteAgentHostService');

/**
 * Manages WSL-bootstrapped connections to remote agent host processes.
 *
 * Each connection enters a WSL 2 distro, ensures the VS Code CLI is
 * available inside the distro, starts `code agent-host`, and creates a
 * stdio relay through the shared process.
 */
export interface IWSLRemoteAgentHostService {
	readonly _serviceBrand: undefined;

	readonly onDidChangeConnections: Event<void>;
	readonly onDidReportConnectProgress: Event<IWSLConnectProgress>;
	readonly connections: readonly IWSLAgentHostConnection[];

	isWSLAvailable(): Promise<boolean>;
	listDistros(): Promise<IWSLDistro[]>;
	listRunningDistros(): Promise<string[]>;
	/** Stops every process in a distribution, like `wsl --terminate`, so its next connection starts it again. */
	terminateDistro(distro: string): Promise<void>;
	connect(config: IWSLAgentHostConfig): Promise<IWSLAgentHostConnection>;
	/**
	 * Disconnect a distro. Forgets the cached distro unless `keepEntry` is set,
	 * in which case the distro stays cached but marked as disconnected and is
	 * not dialed until the user connects again.
	 */
	disconnect(distro: string, options?: { readonly keepEntry?: boolean }): Promise<void>;
	/** Whether the user disconnected a cached distro and has not connected it again. */
	isDisconnected(distro: string): boolean;
	/** Reconnect a cached distro, optionally as an automatic recovery attempt. */
	reconnect(distro: string, name: string, userInitiated?: boolean): Promise<IWSLAgentHostConnection>;
	/**
	 * Distros the user has connected to, persisted across windows. Drives the
	 * remote agent host service's startup auto-connect. WSL connections
	 * themselves live in-memory, mirroring how tunnels are handled.
	 */
	getCachedDistros(): readonly IWSLCachedDistro[];
	/** Register a distro for the location picker without explicitly connecting. */
	cacheDistro(distro: IWSLCachedDistro): void;
}

export const IWSLRemoteAgentHostMainService = createDecorator<IWSLRemoteAgentHostMainService>('wslRemoteAgentHostMainService');

/**
 * Main-process service that performs the actual WSL work. The renderer
 * calls this over IPC; the renderer-side WSL connection factory owns protocol
 * client creation and registration with {@link IRemoteAgentHostService}.
 */
export interface IWSLRemoteAgentHostMainService {
	readonly _serviceBrand: undefined;

	readonly onDidChangeConnections: Event<void>;
	readonly onDidCloseConnection: Event<string /* connectionId */>;
	readonly onDidReportConnectProgress: Event<IWSLConnectProgress>;

	readonly onDidRelayMessage: Event<IRelayMessage>;
	readonly onDidRelayActivity: Event<string /* connectionId */>;
	readonly onDidRelayClose: Event<string /* connectionId */>;
	relaySend(connectionId: string, message: string): Promise<void>;
	/** Release one renderer-owned relay lease; the shared WSL bootstrap stops after its final lease is released. */
	releaseRelay(connectionId: string): Promise<void>;

	isWSLAvailable(): Promise<boolean>;
	listDistros(): Promise<IWSLDistro[]>;
	listRunningDistros(): Promise<string[]>;
	/** Closes the distribution's connections, then stops every process in it, like `wsl --terminate`. */
	terminateDistro(distro: string): Promise<void>;
	connect(config: IWSLAgentHostConfig): Promise<IWSLConnectResult>;
	disconnect(distro: string): Promise<void>;
	reconnect(distro: string, name: string, remoteAgentHostCommand?: string, userInitiated?: boolean, expectedConnectionId?: string): Promise<IWSLConnectResult>;
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { encodeHex, VSBuffer } from '../../../base/common/buffer.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { Disposable, DisposableMap } from '../../../base/common/lifecycle.js';
import { localize } from '../../../nls.js';
import { IAgentHostConnectionsService } from '../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IGitHubEnvironmentServer } from '../../../platform/agentHost/common/agentService.js';
import { IAgentHostTcpConnection } from '../../../platform/agentHost/common/agentHostTcpConnection.js';
import { cloudSandboxAddress } from '../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IMissionControlEnvironmentService } from '../../../platform/agentHost/common/missionControlEnvironment.js';
import { IRemoteAgentHostService } from '../../../platform/agentHost/common/remoteAgentHostService.js';
import { AhpErrorCodes, JsonRpcErrorCodes, ProtocolError } from '../../../platform/agentHost/common/state/sessionProtocol.js';
import { IBrowserViewWorkbenchService } from '../../contrib/browserView/common/browserView.js';
import { IWorkbenchEnvironmentService } from '../../services/environment/common/environmentService.js';
import { IExtHostContext, extHostNamedCustomer } from '../../services/extensions/common/extHostCustomers.js';
import { ExtensionHostKind } from '../../services/extensions/common/extensionHostKind.js';
import { ExtHostBrowserTunnelProxyShape, ExtHostContext, MainContext, MainThreadBrowserTunnelProxyShape } from '../common/extHost.protocol.js';

/**
 * Renderer-side bridge for the browser proxies the local extension host runs,
 * one per remote network browsers use (see {@link IBrowserViewWorkbenchService.registerNetworkProxyProvider}).
 * Proxies of agent host networks open their destination connections here, as
 * TCP streams on the renderer's agent host connections. The resolver of a window
 * on a GitHub Environment opens its connections to the VS Code Server the same way.
 */
@extHostNamedCustomer(MainContext.MainThreadBrowserTunnelProxy)
export class MainThreadBrowserTunnelProxy extends Disposable implements MainThreadBrowserTunnelProxyShape {

	private readonly _proxy: ExtHostBrowserTunnelProxyShape;
	/** Only the local extension host runs browser proxies, so only it may open connections on agent host networks. */
	private readonly _isProxyHost: boolean;
	private _gitHubEnvironmentServer: IGitHubEnvironmentServer | undefined;
	/** Destination connections opened on agent host networks. The extension host closes each when its proxy no longer uses it. */
	private readonly _networkConnections = this._register(new DisposableMap<number, IAgentHostTcpConnection>());
	private _nextNetworkConnectionId = 0;

	constructor(
		extHostContext: IExtHostContext,
		@IBrowserViewWorkbenchService private readonly _browserViewWorkbenchService: IBrowserViewWorkbenchService,
		@IAgentHostConnectionsService private readonly _agentHostConnectionsService: IAgentHostConnectionsService,
		@IWorkbenchEnvironmentService private readonly _environmentService: IWorkbenchEnvironmentService,
		@IMissionControlEnvironmentService private readonly _environments: IMissionControlEnvironmentService,
		@IRemoteAgentHostService private readonly _hosts: IRemoteAgentHostService,
	) {
		super();
		this._proxy = extHostContext.getProxy(ExtHostContext.ExtHostBrowserTunnelProxy);
		this._isProxyHost = extHostContext.extensionHostKind === ExtensionHostKind.LocalProcess;

		if (this._isProxyHost) {
			this._register(this._browserViewWorkbenchService.registerNetworkProxyProvider({
				acquire: authority => this._proxy.$acquireNetworkProxy(authority),
				release: authority => this._proxy.$releaseNetworkProxy(authority),
			}));
		}
	}

	async $openNetworkConnection(authority: string, host: string, port: number): Promise<number> {
		if (!this._isProxyHost) {
			throw new Error('Only the local extension host can open browser network connections');
		}
		const connection = this._agentHostConnectionsService.getConnectionByAuthority(authority);
		if (!connection) {
			throw new Error(`Agent host network ${authority} is not connected`);
		}
		if (!connection.openTcpConnection) {
			throw new Error(`Agent host network ${authority} does not support TCP connections`);
		}
		return this._addNetworkConnection(await connection.openTcpConnection({ host, port }));
	}

	private _addNetworkConnection(stream: IAgentHostTcpConnection): number {
		if (this._store.isDisposed) {
			stream.dispose();
			throw new Error('Browser network connection closed');
		}
		const id = this._nextNetworkConnectionId++;
		this._networkConnections.set(id, stream);
		return id;
	}

	async $resolveGitHubEnvironment(authority: string, token: CancellationToken): Promise<{ readonly connectionToken: string } | { readonly refused: string }> {
		if (authority !== this._environmentService.remoteAuthority) {
			return { refused: localize('ghenv.otherWindow', "A window can only connect to its own GitHub Environment.") };
		}
		if (!this._environments.enabled) {
			return { refused: localize('ghenv.disabled', "GitHub Environments is disabled. Check that GitHub Environments and remote agent host connections are enabled and allowed by your organization.") };
		}
		// Also disconnects an environment that the account can no longer access.
		await this._environments.refresh(token);
		if (!this._environments.accountKey) {
			return { refused: localize('ghenv.signIn', "Sign in to GitHub with the account that shared this environment and try again.") };
		}
		const host = this._environments.hosts.get().find(host => `ghenv+${encodeHex(VSBuffer.fromString(host.id))}` === authority);
		if (!host) {
			return { refused: localize('ghenv.unavailable', "This GitHub Environment is unavailable. Check that it is still shared with your GitHub account and try again.") };
		}
		if (host.id === this._environments.ownEnvironmentId.get()) {
			return { refused: localize('ghenv.self', "This GitHub Environment is on this computer. Open the folder locally instead.") };
		}
		if (host.status !== 'online') {
			throw new Error(localize('ghenv.offline', "This GitHub Environment is not online. Start the application sharing it and try again."));
		}
		await this._environments.connect(host.id, token);
		try {
			this._gitHubEnvironmentServer = await this._hosts.getConnection(cloudSandboxAddress(host.id))?.acquireGitHubEnvironmentServer?.(token);
		} catch (error) {
			// The host refused, or is too old to offer a server. Anything else, such as a lost connection, can pass.
			if (!(error instanceof ProtocolError) || (error.code !== AhpErrorCodes.PermissionDenied && error.code !== JsonRpcErrorCodes.MethodNotFound)) {
				throw error;
			}
			this._gitHubEnvironmentServer = undefined;
		}
		return this._gitHubEnvironmentServer
			? { connectionToken: this._gitHubEnvironmentServer.connectionToken }
			: { refused: localize('ghenv.refused', "This GitHub Environment did not give access to its VS Code Server.") };
	}

	async $openGitHubEnvironmentConnection(): Promise<number> {
		if (!this._gitHubEnvironmentServer) {
			throw new Error('No access to a VS Code Server');
		}
		return this._addNetworkConnection(await this._gitHubEnvironmentServer.openStream());
	}

	$readNetworkConnection(id: number): Promise<VSBuffer | undefined> {
		return this._getNetworkConnection(id).read();
	}

	$writeNetworkConnection(id: number, data: VSBuffer): Promise<void> {
		return this._getNetworkConnection(id).write(data);
	}

	async $endNetworkConnection(id: number): Promise<void> {
		const connection = this._getNetworkConnection(id);
		await connection.end();
		// Keep the stream subscribed until the host has received the final data.
		await connection.drain();
	}

	$closeNetworkConnection(id: number): void {
		this._networkConnections.deleteAndDispose(id);
	}

	private _getNetworkConnection(id: number): IAgentHostTcpConnection {
		const connection = this._networkConnections.get(id);
		if (!connection) {
			throw new Error('Browser network connection is closed');
		}
		return connection;
	}
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Disposable, DisposableMap } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { AGENT_HOST_SCHEME, agentHostAuthority } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { IAgentConnection } from '../../../../../platform/agentHost/common/agentService.js';
import { cloudSandboxAddress } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IRemoteAgentHostService, RemoteAgentHostConnectionStatus } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IVirtualWorkspaceConnectionStatusService } from '../../../../services/remote/common/virtualWorkspaceConnectionStatus.js';
import { IAgentHostEntry, IAgentHostEntryRegistration, IAgentHostTerminalService } from '../../../terminal/browser/agentHostTerminalService.js';
import { ITerminalProfileService } from '../../../terminal/common/terminal.js';
import { getGitHubEnvironmentWorkspaceFolders, IGitHubEnvironmentWorkspaceService } from './gitHubEnvironmentWorkspaceConnector.js';

/**
 * Registers terminal profiles for connected remote agent hosts with
 * {@link IAgentHostTerminalService}.
 *
 * The Agents window registers every connected host. An editor window registers
 * the GitHub Environments that its workspace folders are on, whether or not it
 * is connected to them: their terminals start in that folder, and a new
 * terminal opens a shell on the environment of the first such folder that is
 * connected or connecting, or else of the first such folder, instead of on
 * this computer. A terminal requested on an environment waits for the
 * window's connection to it, and connects again if the last attempt failed or
 * the connection was lost; if that fails too, no terminal opens.
 */
export class RemoteAgentHostTerminalContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.remoteAgentHostTerminal';

	private readonly _remoteEntries = this._register(new DisposableMap<string, IAgentHostEntryRegistration>());
	private readonly _isSessionsWindow: boolean;
	/** In an editor window, the workspace folder on each GitHub Environment. */
	private _workspaceFolders = new Map<string, URI>();
	/** The registered host that new terminals open on, if not this computer. */
	private readonly _defaultHost = observableValue<string | undefined>(this, undefined);

	constructor(
		@IRemoteAgentHostService private readonly _remoteAgentHostService: IRemoteAgentHostService,
		@IAgentHostTerminalService private readonly _agentHostTerminalService: IAgentHostTerminalService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@ITerminalProfileService terminalProfileService: ITerminalProfileService,
		@IGitHubEnvironmentWorkspaceService private readonly _gitHubEnvironmentWorkspaceService: IGitHubEnvironmentWorkspaceService,
		@IVirtualWorkspaceConnectionStatusService private readonly _connectionStatusService: IVirtualWorkspaceConnectionStatusService,
		@ILabelService private readonly _labelService: ILabelService,
	) {
		super();
		this._isSessionsWindow = environmentService.isSessionsWindow;

		this._register(this._remoteAgentHostService.onDidChangeConnections(() => this._reconcileRemote()));
		this._register(this._remoteAgentHostService.onDidChangeDisplayName(() => this._reconcileRemote()));

		if (!this._isSessionsWindow) {
			this._register(this._workspaceContextService.onDidChangeWorkspaceFolders(() => this._reconcileRemote()));
			this._register(this._connectionStatusService.onDidChangeStatus(e => {
				if (e.scheme === AGENT_HOST_SCHEME) {
					this._reconcileRemote();
				}
			}));

			// With several hosts, the service collapses unused ones into a
			// single picker profile; asking for the host's profile names it.
			const defaultProfile = derived(this, reader => {
				const address = this._defaultHost.read(reader);
				if (address === undefined) {
					return undefined;
				}
				const profiles = this._agentHostTerminalService.profiles.read(reader);
				return profiles.find(p => p.address === address) ?? this._agentHostTerminalService.getProfileForConnection(address);
			});
			this._register(autorun(reader => {
				const profile = defaultProfile.read(reader);
				if (profile) {
					reader.store.add(terminalProfileService.overrideDefaultProfile(profile.extensionIdentifier, profile.profileId));
				}
			}));
		}

		this._reconcileRemote();
	}

	private _reconcileRemote(): void {
		let workspaceFolders: Map<string, URI> | undefined;
		if (!this._isSessionsWindow) {
			workspaceFolders = new Map();
			for (const [environmentId, folder] of getGitHubEnvironmentWorkspaceFolders(this._workspaceContextService)) {
				workspaceFolders.set(cloudSandboxAddress(environmentId), folder);
			}
		}
		this._workspaceFolders = workspaceFolders ?? new Map();
		const registeredAddresses = new Set<string>();

		if (workspaceFolders) {
			for (const address of workspaceFolders.keys()) {
				registeredAddresses.add(address);
				this._registerEntry(address, this._getWorkspaceEnvironmentName(address), () => this._remoteAgentHostService.getConnection(address), {
					waitForConnection: async () => await this._gitHubEnvironmentWorkspaceService.connect(agentHostAuthority(address), CancellationToken.None) ? this._remoteAgentHostService.getConnection(address) : undefined,
					getDefaultCwd: () => this._workspaceFolders.get(address),
				});
			}
		} else {
			for (const info of this._remoteAgentHostService.connections) {
				if (!RemoteAgentHostConnectionStatus.isConnected(info.status)) {
					continue;
				}
				const connection = this._remoteAgentHostService.getConnection(info.address);
				if (!connection) {
					continue;
				}
				registeredAddresses.add(info.address);
				this._registerEntry(info.address, info.name || info.address, () => connection);
			}
		}

		// Remove entries for disconnected hosts
		for (const address of [...this._remoteEntries.keys()]) {
			if (!registeredAddresses.has(address)) {
				this._remoteEntries.deleteAndDispose(address);
			}
		}

		const workspaceAddresses = [...this._workspaceFolders.keys()];
		this._defaultHost.set(workspaceAddresses.find(address => this._isWorkspaceEnvironmentAvailable(address)) ?? workspaceAddresses[0], undefined);
	}

	private _registerEntry(address: string, name: string, getConnection: () => IAgentConnection | undefined, options?: Pick<IAgentHostEntry, 'waitForConnection' | 'getDefaultCwd'>): void {
		const registration = this._remoteEntries.get(address);
		if (registration) {
			registration.setName(name);
		} else {
			this._remoteEntries.set(address, this._agentHostTerminalService.registerEntry({ name, address, getConnection, ...options }));
		}
	}

	/**
	 * Whether this window is connected to the GitHub Environment of a
	 * workspace folder or is still connecting to it.
	 */
	private _isWorkspaceEnvironmentAvailable(address: string): boolean {
		const info = this._remoteAgentHostService.connections.find(connection => connection.address === address);
		if (info && RemoteAgentHostConnectionStatus.isConnected(info.status) && this._remoteAgentHostService.getConnection(address)) {
			return true;
		}
		const status = this._connectionStatusService.getStatus(AGENT_HOST_SCHEME, agentHostAuthority(address));
		return !!status && status.state !== 'disconnected';
	}

	/** The name of the GitHub Environment of a workspace folder. */
	private _getWorkspaceEnvironmentName(address: string): string {
		const info = this._remoteAgentHostService.connections.find(connection => connection.address === address);
		if (info?.name) {
			return info.name;
		}
		const authority = agentHostAuthority(address);
		const hostLabel = this._labelService.getHostLabel(AGENT_HOST_SCHEME, authority);
		return hostLabel && hostLabel !== authority ? hostLabel : address;
	}
}

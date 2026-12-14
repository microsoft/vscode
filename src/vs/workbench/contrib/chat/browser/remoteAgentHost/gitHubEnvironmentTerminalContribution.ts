/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Disposable, DisposableMap } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { IAgentConnection } from '../../../../../platform/agentHost/common/agentService.js';
import { AGENT_HOST_SCHEME, agentHostAuthority } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { cloudSandboxAddress } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IRemoteAgentHostService } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { IVirtualWorkspaceConnectionStatusService } from '../../../../services/remote/common/virtualWorkspaceConnectionStatus.js';
import { IAgentHostEntryRegistration, IAgentHostTerminalService } from '../../../terminal/browser/agentHostTerminalService.js';
import { ITerminalProfileService } from '../../../terminal/common/terminal.js';
import { getGitHubEnvironmentWorkspaceFolders, IGitHubEnvironmentWorkspaceService } from './gitHubEnvironmentWorkspaceConnector.js';

/**
 * Registers terminal profiles with {@link IAgentHostTerminalService} for the
 * GitHub Environments that the workspace folders of an editor window are on,
 * whether or not the window is connected to them: their terminals start in
 * that folder, and a new terminal opens a shell on the environment of the
 * first such folder that is connected or connecting, or else of the first such
 * folder, instead of on this computer. A terminal requested on an environment
 * waits for the window's connection to it, and connects again if the last
 * attempt failed or the connection was lost; if that fails too, no terminal
 * opens.
 */
export class GitHubEnvironmentTerminalContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.gitHubEnvironmentTerminal';

	private readonly _entries = this._register(new DisposableMap<string, IAgentHostEntryRegistration>());
	/** The workspace folder on each GitHub Environment. */
	private _workspaceFolders = new Map<string, URI>();
	/** The registered environment that new terminals open on, if not this computer. */
	private readonly _defaultHost = observableValue<string | undefined>(this, undefined);

	constructor(
		@IRemoteAgentHostService private readonly _remoteAgentHostService: IRemoteAgentHostService,
		@IAgentHostTerminalService private readonly _agentHostTerminalService: IAgentHostTerminalService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@ITerminalProfileService terminalProfileService: ITerminalProfileService,
		@IGitHubEnvironmentWorkspaceService private readonly _gitHubEnvironmentWorkspaceService: IGitHubEnvironmentWorkspaceService,
		@IVirtualWorkspaceConnectionStatusService private readonly _connectionStatusService: IVirtualWorkspaceConnectionStatusService,
		@ILabelService private readonly _labelService: ILabelService,
	) {
		super();

		this._register(this._remoteAgentHostService.onDidChangeConnections(() => this._reconcile()));
		this._register(this._remoteAgentHostService.onDidChangeDisplayName(() => this._reconcile()));
		this._register(this._workspaceContextService.onDidChangeWorkspaceFolders(() => this._reconcile()));
		this._register(this._connectionStatusService.onDidChangeStatus(e => {
			if (e.scheme === AGENT_HOST_SCHEME) {
				this._reconcile();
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

		this._reconcile();
	}

	private _reconcile(): void {
		this._workspaceFolders = getGitHubEnvironmentWorkspaceFolders(this._workspaceContextService);
		const addresses: string[] = [];
		for (const environmentId of this._workspaceFolders.keys()) {
			const address = cloudSandboxAddress(environmentId);
			addresses.push(address);
			const name = this._getEnvironmentName(address);
			const registration = this._entries.get(address);
			if (registration) {
				registration.setName(name);
			} else {
				this._entries.set(address, this._agentHostTerminalService.registerEntry({
					name,
					address,
					getConnection: () => this._getConnection(address),
					waitForConnection: () => this._waitForConnection(address),
					getDefaultCwd: () => this._workspaceFolders.get(environmentId),
				}));
			}
		}

		for (const address of [...this._entries.keys()]) {
			if (!addresses.includes(address)) {
				this._entries.deleteAndDispose(address);
			}
		}

		this._defaultHost.set(addresses.find(address => this._isEnvironmentAvailable(address)) ?? addresses[0], undefined);
	}

	/**
	 * The connection to the GitHub Environment of a workspace folder, once
	 * Mission Control admitted this window: a connection that another part of
	 * the window made doesn't open terminals before that.
	 */
	private _getConnection(address: string): IAgentConnection | undefined {
		return this._gitHubEnvironmentWorkspaceService.isConnected(agentHostAuthority(address)) ? this._remoteAgentHostService.getConnection(address) : undefined;
	}

	/**
	 * Connects this window to the GitHub Environment of a workspace folder
	 * again if needed, for a terminal requested on it, and waits until a
	 * dropped transport is restored.
	 */
	private async _waitForConnection(address: string): Promise<IAgentConnection | undefined> {
		if (!await this._gitHubEnvironmentWorkspaceService.connect(agentHostAuthority(address), CancellationToken.None)) {
			return undefined;
		}
		if (!this._getConnection(address)) {
			try {
				await this._remoteAgentHostService.waitForConnection(address);
			} catch {
				// The connector reports a connection that doesn't come back.
				return undefined;
			}
		}
		return this._getConnection(address);
	}

	/**
	 * Whether this window is connected to the GitHub Environment of a
	 * workspace folder or is still connecting to it.
	 */
	private _isEnvironmentAvailable(address: string): boolean {
		const status = this._connectionStatusService.getStatus(AGENT_HOST_SCHEME, agentHostAuthority(address));
		return !!status && status.state !== 'disconnected';
	}

	/** The name of the GitHub Environment of a workspace folder. */
	private _getEnvironmentName(address: string): string {
		const info = this._remoteAgentHostService.connections.find(connection => connection.address === address);
		if (info?.name) {
			return info.name;
		}
		const authority = agentHostAuthority(address);
		const hostLabel = this._labelService.getHostLabel(AGENT_HOST_SCHEME, authority);
		return hostLabel && hostLabel !== authority ? hostLabel : address;
	}
}

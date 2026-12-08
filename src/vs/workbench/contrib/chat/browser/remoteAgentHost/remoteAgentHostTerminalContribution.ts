/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { cloudSandboxAddress } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IRemoteAgentHostService, RemoteAgentHostConnectionStatus } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IAgentHostEntryRegistration, IAgentHostTerminalService } from '../../../terminal/browser/agentHostTerminalService.js';
import { ITerminalProfileService } from '../../../terminal/common/terminal.js';
import { getGitHubEnvironmentWorkspaceFolders } from './gitHubEnvironmentWorkspaceConnector.js';

/**
 * Registers terminal profiles for connected remote agent hosts with
 * {@link IAgentHostTerminalService}.
 *
 * The Agents window registers every connected host. An editor window registers
 * only the GitHub Environments that its workspace folders are on: their
 * terminals start in that folder, and a new terminal opens a shell on the
 * environment of the first such folder instead of on this computer.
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
	) {
		super();
		this._isSessionsWindow = environmentService.isSessionsWindow;

		this._register(this._remoteAgentHostService.onDidChangeConnections(() => this._reconcileRemote()));
		this._register(this._remoteAgentHostService.onDidChangeDisplayName(() => this._reconcileRemote()));

		if (!this._isSessionsWindow) {
			this._register(this._workspaceContextService.onDidChangeWorkspaceFolders(() => this._reconcileRemote()));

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
		const connectedAddresses = new Set<string>();

		for (const info of this._remoteAgentHostService.connections) {
			if (!RemoteAgentHostConnectionStatus.isConnected(info.status)) {
				continue;
			}
			if (workspaceFolders && !workspaceFolders.has(info.address)) {
				continue;
			}
			const connection = this._remoteAgentHostService.getConnection(info.address);
			if (!connection) {
				continue;
			}
			connectedAddresses.add(info.address);
			const address = info.address;
			const name = info.name || address;
			const registration = this._remoteEntries.get(address);
			if (registration) {
				registration.setName(name);
			} else {
				this._remoteEntries.set(address, this._agentHostTerminalService.registerEntry({
					name,
					address,
					getConnection: () => connection,
					getDefaultCwd: workspaceFolders ? () => this._workspaceFolders.get(address) : undefined,
				}));
			}
		}

		// Remove entries for disconnected hosts
		for (const address of [...this._remoteEntries.keys()]) {
			if (!connectedAddresses.has(address)) {
				this._remoteEntries.deleteAndDispose(address);
			}
		}

		this._defaultHost.set([...this._workspaceFolders.keys()].find(address => this._remoteEntries.has(address)), undefined);
	}
}

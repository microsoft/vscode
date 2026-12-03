/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap } from '../../../../../base/common/lifecycle.js';
import { IAgentConnection } from '../../../../../platform/agentHost/common/agentService.js';
import { IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { assignHostSandboxProfile, readHostSandboxProfile, shouldPushSandboxProfileToHost } from '../../../../../platform/agentHost/common/sandboxProfiles.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { readSandboxProfiles } from '../../../../../platform/sandbox/common/sandboxProfiles.js';
import { AgentSandboxSettingId } from '../../../../../platform/sandbox/common/settings.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';

/**
 * Updates the sandbox profile assigned to each connected agent host when this
 * machine has a newer copy of that profile. It checks once when a host first
 * reports its assignment, and again when sandbox profiles are turned on.
 *
 * It never writes the host's default sandbox values: those belong to the host,
 * and each chat carries its own profile's settings.
 */
export class AgentHostSandboxProfileSync extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.agentHostSandboxProfileSync';

	/** Connections still waiting for the host to report its assignment. */
	private readonly _pending = this._register(new DisposableMap<IAgentConnection>());
	private readonly _known = new Set<IAgentConnection>();

	constructor(
		@IAgentHostConnectionsService private readonly _connectionsService: IAgentHostConnectionsService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ILogService private readonly _logService: ILogService,
		@IStorageService private readonly _storageService: IStorageService,
	) {
		super();
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AgentSandboxSettingId.AgentSandboxProfilesEnabled)) {
				for (const connection of this._known) {
					this._trySync(connection);
				}
			}
		}));
		this._register(this._connectionsService.onDidChangeConnections(() => this._syncConnections()));
		this._syncConnections();
	}

	private _syncConnections(): void {
		const live = new Set<IAgentConnection>();
		for (const info of this._connectionsService.connections) {
			if (info.connection) {
				live.add(info.connection);
			}
		}
		for (const connection of [...this._known]) {
			if (!live.has(connection)) {
				this._known.delete(connection);
				this._pending.deleteAndDispose(connection);
			}
		}
		for (const connection of live) {
			if (this._known.has(connection)) {
				continue;
			}
			this._known.add(connection);
			if (!this._trySync(connection)) {
				this._pending.set(connection, connection.rootState.onDidChange(() => {
					if (this._trySync(connection)) {
						this._pending.deleteAndDispose(connection);
					}
				}));
			}
		}
	}

	/** Returns `false` while the host has not yet reported whether a profile is assigned. */
	private _trySync(connection: IAgentConnection): boolean {
		const hostProfile = readHostSandboxProfile(connection);
		if (hostProfile === undefined) {
			return false;
		}
		// While sandbox profiles are off, hosts keep applying their assigned profile but don't receive this machine's edits.
		if (!hostProfile || this._configurationService.getValue<boolean>(AgentSandboxSettingId.AgentSandboxProfilesEnabled) !== true) {
			return true;
		}
		const localProfile = readSandboxProfiles(this._storageService).find(profile => profile.id === hostProfile.id);
		if (localProfile && shouldPushSandboxProfileToHost(hostProfile, localProfile)) {
			this._logService.info(`[AgentHostSandboxProfileSync] Syncing updated sandbox profile '${localProfile.name}' (${localProfile.id}) to host`);
			assignHostSandboxProfile(connection, localProfile);
		}
		return true;
	}
}

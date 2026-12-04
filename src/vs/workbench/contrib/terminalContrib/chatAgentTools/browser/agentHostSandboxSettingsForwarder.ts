/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap } from '../../../../../base/common/lifecycle.js';
import { equals } from '../../../../../base/common/objects.js';
import { IAgentConnection } from '../../../../../platform/agentHost/common/agentService.js';
import { IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { AgentHostSandboxConfigKey } from '../../../../../platform/agentHost/common/sandboxConfigSchema.js';
import { ActionType } from '../../../../../platform/agentHost/common/state/protocol/actions.js';
import { ROOT_STATE_URI } from '../../../../../platform/agentHost/common/state/sessionState.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { readAgentHostSandboxValues, SANDBOX_SETTING_KEYS } from '../common/sandboxSettingsReader.js';

/**
 * Keeps an older agent host, which has one set of sandbox values for all of
 * its chats, applying this window's sandbox settings as it did before chats
 * kept their own. A host that keeps its own defaults (it advertises
 * `sandboxDefaults`) never receives them: each of its chats carries the
 * settings of the window that created it.
 *
 * It pushes when a connection first reports the host's schema and when a
 * sandbox setting changes, never in response to the host's state, so
 * another window's push does not start a push-back loop.
 */
export class AgentHostSandboxSettingsForwarder extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.agentHostSandboxSettingsForwarder';

	/** Connections still waiting for the host to report its schema. */
	private readonly _pending = this._register(new DisposableMap<IAgentConnection>());
	private readonly _known = new Set<IAgentConnection>();
	private _desired: Record<string, unknown> | undefined;

	constructor(
		@IAgentHostConnectionsService private readonly _connectionsService: IAgentHostConnectionsService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (SANDBOX_SETTING_KEYS.some(key => e.affectsConfiguration(key))) {
				this._desired = undefined;
				for (const connection of this._known) {
					if (!this._pending.has(connection)) {
						this._tryPush(connection);
					}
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
			if (!this._tryPush(connection)) {
				this._pending.set(connection, connection.rootState.onDidChange(() => {
					if (this._tryPush(connection)) {
						this._pending.deleteAndDispose(connection);
					}
				}));
			}
		}
	}

	/** Returns `false` while the host has not yet reported its schema. */
	private _tryPush(connection: IAgentConnection): boolean {
		const root = connection.rootState.value;
		const config = root && !(root instanceof Error) ? root.config : undefined;
		if (!config) {
			return false;
		}
		if (!config.schema.properties[AgentHostSandboxConfigKey.Sandbox] || config.schema.properties[AgentHostSandboxConfigKey.SandboxDefaults]) {
			return true;
		}
		this._desired ??= readAgentHostSandboxValues(this._configurationService, this._logService);
		if (!equals(config.values[AgentHostSandboxConfigKey.Sandbox] ?? {}, this._desired)) {
			connection.dispatch(ROOT_STATE_URI, {
				type: ActionType.RootConfigChanged,
				config: { [AgentHostSandboxConfigKey.Sandbox]: this._desired },
			});
		}
		return true;
	}
}

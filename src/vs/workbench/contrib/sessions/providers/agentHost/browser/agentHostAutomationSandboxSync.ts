/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { ActionType } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { ROOT_STATE_URI } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { affectsSandboxSettings, AgentHostSandboxSettingsSource, getAutomationSandboxUpdate } from '../../../../chat/common/agentHostSandboxPreferences.js';
import type { AgentHostAutomationStore, IAgentHostAutomationConnection, IAgentHostAutomationSandboxTarget } from './agentHostAutomationStore.js';

/**
 * Keeps each Automation's sandbox entry on the host current with this client's settings: when this client saves an
 * Automation, and when its sandbox settings or VS Code policy change. Runs start on the host without a client, so they
 * can only use what is stored there. Any connected client may write an entry; the last write wins.
 */
export class AgentHostAutomationSandboxSync extends Disposable {

	private readonly _source: AgentHostSandboxSettingsSource;
	private _queue: Promise<void> = Promise.resolve();

	constructor(
		automations: AgentHostAutomationStore,
		private readonly _connection: IAgentHostAutomationConnection,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._source = instantiationService.createInstance(AgentHostSandboxSettingsSource);
		this._register(automations.onDidSaveAutomation(automation => this.sync([automation])));
		this._register(_configurationService.onDidChangeConfiguration(e => {
			if (affectsSandboxSettings(e)) {
				this.sync(automations.getSandboxTargets());
			}
		}));
	}

	/** Replaces the entries of `automations`. A failure is logged; their runs keep the previous entry or the host baseline. */
	sync(automations: readonly IAgentHostAutomationSandboxTarget[]): Promise<void> {
		this._queue = this._queue.then(async () => {
			const root = this._connection.rootState?.value;
			if (this._store.isDisposed || !automations.length || !root || root instanceof Error) {
				return;
			}
			const config = await getAutomationSandboxUpdate(this._configurationService, this._source, this._connection.clientConnectionKind, root.config, automations);
			if (config && !this._store.isDisposed) {
				this._connection.dispatch(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config });
			}
		}).catch(error => this._logService.error('[AgentHostAutomationSandboxSync] Failed to save the sandbox settings of Automations', error));
		return this._queue;
	}
}

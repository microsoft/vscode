/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { equals } from '../../../../base/common/objects.js';
import type { IAgentHostManagedSettingsPermissions } from '../../common/agentHostManagedSettings.js';
import { DEFAULT_COPILOT_EXECUTION_SUBAGENT_MODEL, type CopilotPolicyHelperFailureMode, type CopilotSdkLogLevelSetting } from '../../common/copilotCliConfig.js';

export class CopilotAgentStartupConfig {
	constructor(
		readonly rubberDuck: boolean,
		readonly claudeAdvisor: boolean,
		readonly localMemory: boolean,
		readonly skillCharBudget: number,
		readonly copilotSdkLogLevel: CopilotSdkLogLevelSetting,
		readonly runtimePath: string | undefined,
		readonly enterpriseHost: string | undefined,
		readonly systemProxy: boolean,
		readonly githubMcpServer: boolean,
		readonly managedSettingsPermissions: IAgentHostManagedSettingsPermissions,
		readonly localIndexEnabled: boolean,
		readonly legacyApprovalRestricted = false,
		readonly searchSubagentModel = '',
		/** `chat.copilot.localModel.enabled`: the request handler can only be installed when the client starts. */
		readonly localModel = false,
		readonly executionSubagent = false,
		readonly executionSubagentModel = DEFAULT_COPILOT_EXECUTION_SUBAGENT_MODEL,
		/** `chat.agentHost.computerUse.enabled`: built-in plugins can only be registered before any session exists. */
		readonly computerUse = false,
		readonly policyHelper: string | undefined = undefined,
		/** `chat.agentHost.browserUse.enabled`: built-in plugins can only be registered before any session exists. */
		readonly browserUse = false,
		/** `chat.copilot.modelRouter.enabled`: routers' model source and tools are registered only when the client starts. */
		readonly modelRouter = false,
		/** `clientDecisions.*`: whether clients may ask decision models through the host. */
		readonly clientDecisions = false,
		readonly policyHelperFailureMode: CopilotPolicyHelperFailureMode | undefined = undefined,
		/** `chat.copilot.indexedSearch.enabled`: the runtime reads `USE_TGREP` only when it starts. */
		readonly indexedSearch = true,
	) { }

	/**
	 * Model routers and client decisions both ask a decision model, which needs the runtime's DECISIONS_API flag. Each is
	 * still its own field, so turning on routers restarts the client even while client decisions already set the flag.
	 */
	get decisionsApi(): boolean {
		return this.modelRouter || this.clientDecisions;
	}

	equals(other: CopilotAgentStartupConfig): boolean {
		return this.changedKeysFrom(other).length === 0;
	}

	proxyTargetChangedFrom(other: CopilotAgentStartupConfig): boolean {
		return this.enterpriseHost !== other.enterpriseHost || this.systemProxy !== other.systemProxy;
	}

	describeChangesFrom(other: CopilotAgentStartupConfig): string {
		const values = new Map(Object.entries(this));
		return this.changedKeysFrom(other)
			.map(key => key === 'managedSettingsPermissions' || key === 'policyHelper' ? key : `${key}=${String(values.get(key))}`)
			.join(', ');
	}

	private changedKeysFrom(other: CopilotAgentStartupConfig): string[] {
		const otherEntries = new Map(Object.entries(other));
		return Object.entries(this)
			.filter(([key, value]) => key === 'managedSettingsPermissions'
				? !equals(value, otherEntries.get(key))
				// Client decisions only matter at startup through the DECISIONS_API flag, so they restart the client only when that changes.
				: key === 'clientDecisions'
					? this.decisionsApi !== other.decisionsApi
					: value !== otherEntries.get(key))
			.map(([key]) => key);
	}
}

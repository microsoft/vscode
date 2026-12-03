/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { context } from '../../../../base/parts/sandbox/electron-browser/globals.js';
import { IAgentHostEnablementService } from '../../../../platform/agentHost/common/agentHostEnablementService.js';
import { IAgentHostService } from '../../../../platform/agentHost/common/agentService.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { getAgentHostProviderTool, getLaunchEnvironmentTools } from '../common/aiToolFingerprints.js';
import { AiTool, AiToolSignal, IAiToolEvidence, IAiToolSessionActivity, IAiToolSnapshot, IAiToolSnapshotCollector, IAiToolSnapshotOptions } from '../common/aiToolUsage.js';

/**
 * Whether this window was opened by `code` running inside an AI coding tool,
 * based on the environment of that `code` invocation.
 */
export class LaunchEnvironmentCollector implements IAiToolSnapshotCollector {

	async collect(): Promise<IAiToolSnapshot> {
		const env = context.configuration()?.userEnv ?? {};
		return { evidence: getLaunchEnvironmentTools(env).map(tool => ({ tool, signal: AiToolSignal.LaunchEnvironment, strength: 1 })) };
	}
}

/**
 * Recent sessions of the tools the local agent host knows, including sessions
 * that were created outside VS Code with the tools' own CLIs and apps.
 */
export class AgentHostSessionCollector implements IAiToolSnapshotCollector {

	constructor(
		@IAgentHostService private readonly _agentHostService: IAgentHostService,
		@IAgentHostEnablementService private readonly _agentHostEnablementService: IAgentHostEnablementService,
		@IWorkbenchEnvironmentService private readonly _environmentService: IWorkbenchEnvironmentService,
	) { }

	async collect({ since }: IAiToolSnapshotOptions): Promise<IAiToolSnapshot> {
		// Only the local agent host knows this machine's sessions. It is started by
		// the agent host prewarmer when enabled; this collector never starts it.
		if (this._environmentService.remoteAuthority || !this._agentHostEnablementService.enabled.get() || !this._agentHostService.getSessionActivity) {
			return { evidence: [] };
		}
		const evidence: IAiToolEvidence[] = [];
		const sessions: { [T in AiTool]?: IAiToolSessionActivity } = {};
		for (const activity of await this._agentHostService.getSessionActivity(since)) {
			const tool = getAgentHostProviderTool(activity.provider);
			if (!tool) {
				continue;
			}
			sessions[tool] = { created7d: activity.created7d, active1d: activity.active1d, active7d: activity.active7d, external7d: activity.external7d };
			if (activity.external7d > 0) {
				evidence.push({ tool, signal: AiToolSignal.ExternalSessions, strength: activity.external7d });
			}
			const vscodeSessions = activity.active7d - activity.external7d;
			if (vscodeSessions > 0) {
				evidence.push({ tool, signal: AiToolSignal.VSCodeSessions, strength: vscodeSessions });
			}
		}
		return { evidence, sessions };
	}
}

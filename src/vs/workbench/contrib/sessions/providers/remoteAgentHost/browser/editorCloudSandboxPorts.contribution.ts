/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../../../../chat/browser/remoteAgentHost/remoteAgentHost.contribution.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { isWeb } from '../../../../../../base/common/platform.js';
import { CLOUD_SANDBOX_ON_DEMAND_ENVIRONMENT_ID } from '../../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { ICloudSandboxPortRelayService } from '../../../../../../platform/agentHost/common/cloudSandboxPortRelay.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { getWorkbenchContribution, IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../common/contributions.js';
import { EditorCloudSandboxContribution } from '../../../../chat/browser/remoteAgentHost/editorCloudSandboxContribution.js';
import { ISessionPortsService } from '../../../../../services/sessions/common/sessionPorts.js';
import { CloudSandboxPortsProvider } from './cloudSandboxPorts.js';

/** Provides the forwarded ports of the cloud sandbox a chat of an editor window runs in. */
class EditorCloudSandboxPortsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.editorCloudSandboxPorts';

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@ISessionPortsService portsService: ISessionPortsService,
		@ICloudSandboxPortRelayService relay: ICloudSandboxPortRelayService,
	) {
		super();
		const sandboxSessions = getWorkbenchContribution<EditorCloudSandboxContribution>(EditorCloudSandboxContribution.ID).sandboxSessions;
		if (!sandboxSessions) {
			return;
		}
		const provider = this._register(instantiationService.createInstance(CloudSandboxPortsProvider, (sessionResource, reader) => {
			const environmentId = sandboxSessions.getChatEnvironmentId(sessionResource, reader);
			return environmentId !== CLOUD_SANDBOX_ON_DEMAND_ENVIRONMENT_ID ? environmentId : undefined;
		}, isWeb ? undefined : relay));
		this._register(portsService.registerProvider(provider));
	}
}

registerWorkbenchContribution2(EditorCloudSandboxPortsContribution.ID, EditorCloudSandboxPortsContribution, WorkbenchPhase.AfterRestored);

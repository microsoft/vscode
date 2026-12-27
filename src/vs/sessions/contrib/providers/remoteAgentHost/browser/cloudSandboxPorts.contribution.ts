/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { ICloudSandboxPortRelayService } from '../../../../../platform/agentHost/common/cloudSandboxPortRelay.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../workbench/common/contributions.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionPortsService } from '../../../../../workbench/services/sessions/common/sessionPorts.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { CloudSandboxPortsProvider, createCloudSandboxEnvironmentResolver } from '../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/cloudSandboxPorts.js';

/** Provides the forwarded ports of the cloud sandbox a session of the Agents window runs in. */
class CloudSandboxPortsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'sessions.contrib.cloudSandboxPorts';

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@ISessionPortsService portsService: ISessionPortsService,
		@ISessionsManagementService sessionsManagementService: ISessionsManagementService,
		@ISessionsProvidersService providersService: ISessionsProvidersService,
		@ICloudSandboxPortRelayService relay: ICloudSandboxPortRelayService,
	) {
		super();
		const resolveEnvironment = createCloudSandboxEnvironmentResolver(sessionsManagementService, providersService, this);
		const provider = this._register(instantiationService.createInstance(CloudSandboxPortsProvider, resolveEnvironment, isWeb ? undefined : relay));
		this._register(portsService.registerProvider(provider));
	}
}

registerWorkbenchContribution2(CloudSandboxPortsContribution.ID, CloudSandboxPortsContribution, WorkbenchPhase.AfterRestored);

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { COPILOT_CLI_AGENT_PROVIDER_ID } from '../../../../../platform/agentHost/common/agent.js';
import { AgentHostResumeSessionsAfterRestartSettingId } from '../../../../../platform/agentHost/common/agentService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { INativeHostService } from '../../../../../platform/native/common/native.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../workbench/common/contributions.js';
import { confirmSessionShutdown, getEffectiveSessionShutdownReason } from '../../../../../workbench/contrib/chat/electron-browser/chatLifecycle.js';
import { IChatEntitlementService } from '../../../../../workbench/services/chat/common/chatEntitlementService.js';
import { INativeWorkbenchEnvironmentService } from '../../../../../workbench/services/environment/electron-browser/environmentService.js';
import { ILifecycleService, ShutdownReason } from '../../../../../workbench/services/lifecycle/common/lifecycle.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { isActiveSessionStatus } from '../../../../../workbench/services/sessions/common/session.js';

export class LocalAgentHostLifecycleContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'sessions.contrib.localAgentHostLifecycle';

	constructor(
		@ILifecycleService lifecycleService: ILifecycleService,
		@ISessionsProvidersService private readonly sessionsProvidersService: ISessionsProvidersService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@IDialogService private readonly dialogService: IDialogService,
		@INativeHostService private readonly nativeHostService: INativeHostService,
		@INativeWorkbenchEnvironmentService private readonly environmentService: INativeWorkbenchEnvironmentService,
		@IChatEntitlementService private readonly chatEntitlementService: IChatEntitlementService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super();

		this._register(lifecycleService.onBeforeShutdown(event => {
			event.veto(this.shouldVetoShutdown(event.reason), 'veto.sessions.localAgentHost');
		}));
	}

	private hasActiveSession(): boolean {
		if (this.sessionsManagementService.getInFlightNewSessionRequests().some(session => session.providerId === LOCAL_AGENT_HOST_PROVIDER_ID)) {
			return true;
		}

		// The Agent Host continues Copilot sessions on its own once VS Code has started again.
		const resumesCopilotSessions = this.configurationService.getValue<boolean>(AgentHostResumeSessionsAfterRestartSettingId) === true;
		const provider = this.sessionsProvidersService.getProvider(LOCAL_AGENT_HOST_PROVIDER_ID);
		return provider?.getSessions().some(session => !session.isArchived.get() && isActiveSessionStatus(session.status.get())
			&& !(resumesCopilotSessions && session.sessionType === COPILOT_CLI_AGENT_PROVIDER_ID)) === true;
	}

	private async shouldVetoShutdown(reason: ShutdownReason): Promise<boolean> {
		if (this.environmentService.enableSmokeTestDriver || this.chatEntitlementService.sentiment.hidden) {
			return false;
		}

		const windowCount = reason === ShutdownReason.CLOSE ? await this.nativeHostService.getWindowCount() : 0;
		const effectiveReason = getEffectiveSessionShutdownReason(reason, windowCount, isMacintosh);
		if (effectiveReason !== ShutdownReason.QUIT || !this.hasActiveSession()) {
			return false;
		}

		return !await confirmSessionShutdown(this.dialogService, effectiveReason);
	}
}

registerWorkbenchContribution2(LocalAgentHostLifecycleContribution.ID, LocalAgentHostLifecycleContribution, WorkbenchPhase.AfterRestored);

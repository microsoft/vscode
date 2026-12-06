/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { INativeHostService } from '../../../../../platform/native/common/native.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../workbench/common/contributions.js';
import { confirmSessionShutdown, getEffectiveSessionShutdownReason, willLocalAgentHostResumeWorkingChats } from '../../../../../workbench/contrib/chat/electron-browser/chatLifecycle.js';
import { IChatService } from '../../../../../workbench/contrib/chat/common/chatService/chatService.js';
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
		@IAgentHostService private readonly agentHostService: IAgentHostService,
		@IChatService private readonly chatService: IChatService,
	) {
		super();

		this._register(lifecycleService.onBeforeShutdown(event => {
			event.veto(this.shouldVetoShutdown(event.reason, event.willRestart === true), 'veto.sessions.localAgentHost');
		}));
	}

	private hasInFlightNewSession(): boolean {
		return this.sessionsManagementService.getInFlightNewSessionRequests().some(session => session.providerId === LOCAL_AGENT_HOST_PROVIDER_ID);
	}

	private hasActiveSession(): boolean {
		const provider = this.sessionsProvidersService.getProvider(LOCAL_AGENT_HOST_PROVIDER_ID);
		return provider?.getSessions().some(session => !session.isArchived.get() && isActiveSessionStatus(session.status.get())) === true;
	}

	private async shouldVetoShutdown(reason: ShutdownReason, willRestart: boolean): Promise<boolean> {
		if (this.environmentService.enableSmokeTestDriver || this.chatEntitlementService.sentiment.hidden) {
			return false;
		}

		const windowCount = reason === ShutdownReason.CLOSE ? await this.nativeHostService.getWindowCount() : 0;
		const effectiveReason = getEffectiveSessionShutdownReason(reason, windowCount, isMacintosh);
		const hasNewSession = this.hasInFlightNewSession();
		if (effectiveReason !== ShutdownReason.QUIT || (!hasNewSession && !this.hasActiveSession())) {
			return false;
		}
		// A new session is not on the Agent Host yet, so the Agent Host cannot continue it.
		if (!hasNewSession && await willLocalAgentHostResumeWorkingChats(this.configurationService, this.agentHostService, this.chatService.getInFlightRequests(), willRestart)) {
			return false;
		}

		return !await confirmSessionShutdown(this.dialogService, effectiveReason);
	}
}

registerWorkbenchContribution2(LocalAgentHostLifecycleContribution.ID, LocalAgentHostLifecycleContribution, WorkbenchPhase.AfterRestored);

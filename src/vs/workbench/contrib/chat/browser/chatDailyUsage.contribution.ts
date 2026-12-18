/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout, IntervalTimer, raceCancellation } from '../../../../base/common/async.js';
import { cancelOnDispose } from '../../../../base/common/cancellation.js';
import { asGitHubAccount, IDefaultAccount } from '../../../../base/common/defaultAccount.js';
import { isCancellationError, onUnexpectedError } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { MessageKind } from '../../../../platform/agentHost/common/state/protocol/state.js';
import { IDefaultAccountService } from '../../../../platform/defaultAccount/common/defaultAccount.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService, TelemetryLevel, telemetryLevelEnabled } from '../../../../platform/telemetry/common/telemetry.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IAuthenticationService } from '../../../services/authentication/common/authentication.js';
import { ChatEntitlement, getQuotaUsage, IChatEntitlementService, isProUser, parseQuotas, QuotaUsageKind } from '../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchGitHubService } from '../../../services/github/common/githubService.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { ILifecycleService, LifecyclePhase } from '../../../services/lifecycle/common/lifecycle.js';
import { IChatService } from '../common/chatService/chatService.js';
import { ChatDailyUsage, IChatDailyUsageTelemetry } from '../common/chatDailyUsage.js';
import { canRequestCopilotSeat, getAccountEntitlement, getSeatRequestKey, isUnpaidCopilotUser } from './planAwareness/chatSeatRequests.js';

interface ICreditUsage {
	readonly creditsUsed: number | undefined;
	readonly creditsTotal: number | undefined;
}

type ChatDailyUsageEvent = IChatDailyUsageTelemetry & ICreditUsage & {
	readonly plan: string;
	readonly aiFeaturesDisabled: boolean;
	readonly canRequestCopilotSeat: boolean | undefined;
};

type ChatDailyUsageClassification = {
	plan: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Resolved ChatEntitlement of the signed-in user, including Available and Unavailable for users without a plan.' };
	canRequestCopilotSeat: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether a signed-in user without a paid plan can request a Copilot seat from at least one organization. Absent for paid plans and when eligibility is unknown.' };
	aiFeaturesDisabled: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether built-in AI features are disabled and hidden in the window that sent this event, e.g. by the chat.disableAIFeatures setting or an account policy. Same as chatHidden in chatEntitlements. The setting can differ per workspace.' };
	creditsUsed: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Included AI credits the user consumed in the current billing period, as last reported to this window. Only for users on usage-based billing. Excludes additional spend. Absent when unknown.' };
	creditsTotal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Included AI credits of the user for the current billing period, as last reported to this window. Only for users on usage-based billing. Excludes additional spend. Absent for unlimited organization plans and when unknown. creditsTotal minus creditsUsed is the remaining credits.' };
	messagesLast7Days: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Chat messages the user sent on this machine during the current and previous 6 UTC days.' };
	messagesLast30Days: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Chat messages the user sent on this machine during the current and previous 29 UTC days.' };
	messagesTotal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Chat messages the user sent on this machine. Starts from editor chat messages and Agents Window session starts recorded before tracking began, so it is a lower bound.' };
	sessionsLast7Days: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Chats and sessions the user started on this machine, by sending their first message, during the current and previous 6 UTC days.' };
	sessionsLast30Days: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Chats and sessions the user started on this machine, by sending their first message, during the current and previous 29 UTC days.' };
	sessionsTotal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Chats and sessions the user started on this machine. Starts from editor chat and Agents Window sessions recorded before tracking began.' };
	activeDaysLast7Days: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'UTC days, among the current and previous 6, on which the user sent at least one chat message on this machine.' };
	activeDaysLast30Days: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'UTC days, among the current and previous 29, on which the user sent at least one chat message on this machine.' };
	activeDaysTotal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'UTC days on which the user sent at least one chat message on this machine since it started recording daily chat usage. Unlike the message and session totals, it does not include usage from before tracking began.' };
	minutesSinceLastMessage: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Minutes since the user last sent a chat message on this machine. Like the message counts, excludes messages sent by agents, tools or automations. Before tracking began, falls back to the last editor chat message or Agents Window session start recorded by older counters. Absent when no usage was recorded.' };
	trackedDays: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'UTC days since this machine started recording daily chat usage, capped at 30. The 7 and 30 day counts cover all of their days once this reaches 7 and 30.' };
	owner: 'benibenj';
	comment: 'Daily summary of chat activity across all windows on this machine, included AI credits and seat request eligibility. Sent at most once per UTC day for signed-in users with a resolved entitlement, including users who disabled AI features.';
};

const reportCheckInterval = 60 * 60 * 1000;
const seatLookupTimeout = 5_000;

/**
 * Included AI credits of users on usage-based billing, from the quota the Copilot status dashboard shows as credits.
 * Unlimited organization plans only report credits used.
 */
export function getCreditUsage(entitlement: ChatEntitlement, quotas: IChatEntitlementService['quotas']): ICreditUsage {
	if (!quotas.usageBasedBilling || (entitlement !== ChatEntitlement.Free && !isProUser(entitlement))) {
		return { creditsUsed: undefined, creditsTotal: undefined };
	}
	// Copilot Free counts its credits in the chat quota rather than the premium one.
	const usage = getQuotaUsage(entitlement === ChatEntitlement.Free ? quotas.chat : quotas.premiumChat);
	switch (usage?.kind) {
		case QuotaUsageKind.Percentage:
			return { creditsUsed: usage.used, creditsTotal: usage.total };
		case QuotaUsageKind.CreditsUsed:
			return { creditsUsed: usage.creditsUsed, creditsTotal: undefined };
		default:
			return { creditsUsed: undefined, creditsTotal: undefined };
	}
}

/** Records the user's chat messages and reports recent usage once per UTC day for signed-in users. */
export class ChatDailyUsageContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.chatDailyUsage';
	private readonly disposed = cancelOnDispose(this._store);

	constructor(
		@IChatService chatService: IChatService,
		@IStorageService private readonly storageService: IStorageService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IHostService hostService: IHostService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@IChatEntitlementService private readonly chatEntitlementService: IChatEntitlementService,
		@IDefaultAccountService private readonly defaultAccountService: IDefaultAccountService,
		@IAuthenticationService private readonly authenticationService: IAuthenticationService,
		@IWorkbenchGitHubService private readonly gitHubService: IWorkbenchGitHubService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		const usage = new ChatDailyUsage(this.storageService);
		usage.startTracking();
		this._register(chatService.onDidAcceptRequest(event => {
			// Messages an agent, tool or automation produced are not the user's own activity.
			if (!event.agentHostMessageOrigin || event.agentHostMessageOrigin.kind === MessageKind.User) {
				usage.recordMessage(event.isNewSession);
			}
		}));

		let startupCompleted = false;
		const report = async () => {
			// Only a focused window tries to claim the day's report, and the atomic claim lets at most one window send it.
			if (!startupCompleted || !hostService.hasFocus || !telemetryLevelEnabled(telemetryService, TelemetryLevel.USAGE)) {
				return;
			}
			const account = defaultAccountService.currentDefaultAccount;
			const entitlement = chatEntitlementService.entitlement;
			const unpaid = isUnpaidCopilotUser(entitlement);
			if (!account || (!unpaid && !isProUser(entitlement))) {
				return;
			}
			// The cached entitlement can briefly belong to the previous account during sign-in.
			if (!account.entitlementsData || getAccountEntitlement(account) !== entitlement || chatEntitlementService.simulatedEntitlementObs?.get() !== undefined) {
				return;
			}
			const aiFeaturesDisabled = chatEntitlementService.sentiment.hidden === true;
			const trackingId = account.entitlementsData.analytics_tracking_id;
			const quotas = trackingId && trackingId === chatEntitlementService.quotaCopilotTrackingId ? chatEntitlementService.quotas : parseQuotas(account.entitlementsData);
			const credits = getCreditUsage(entitlement, quotas);
			const telemetry = await usage.takeDailyReport();
			if (!telemetry || this.disposed.isCancellationRequested) {
				return;
			}
			const eligibility = unpaid && !aiFeaturesDisabled ? await this.checkSeatEligibility(account, entitlement) : undefined;
			if (!this.disposed.isCancellationRequested) {
				telemetryService.publicLog2<ChatDailyUsageEvent, ChatDailyUsageClassification>('chatDailyUsage', { plan: ChatEntitlement[entitlement], aiFeaturesDisabled, canRequestCopilotSeat: eligibility, ...credits, ...telemetry });
			}
		};
		const reportIfDue = () => {
			report().catch(onUnexpectedError);
		};
		this._register(hostService.onDidChangeFocus(focused => {
			if (focused) {
				reportIfDue();
			}
		}));
		this._register(chatEntitlementService.onDidChangeEntitlement(reportIfDue));
		this._register(defaultAccountService.onDidChangeDefaultAccount(reportIfDue));
		this._register(new IntervalTimer()).cancelAndSet(reportIfDue, reportCheckInterval);
		Promise.all([lifecycleService.when(LifecyclePhase.Eventually), defaultAccountService.getDefaultAccount()]).then(() => {
			if (!this._store.isDisposed) {
				startupCompleted = true;
				reportIfDue();
			}
		});
	}

	private async checkSeatEligibility(account: IDefaultAccount, entitlement: ChatEntitlement): Promise<boolean | undefined> {
		const github = asGitHubAccount(account);
		const storageKey = github && getSeatRequestKey(github, this.defaultAccountService);
		const sentiment = this.chatEntitlementService.sentiment;
		if (!github || !storageKey || sentiment.hidden || sentiment.disabled || sentiment.disabledInWorkspace
			|| account !== this.defaultAccountService.currentDefaultAccount || entitlement !== this.chatEntitlementService.entitlement) {
			return undefined;
		}

		// A slow lookup or a sign-out must not lose the already claimed usage report.
		const lifetime = new DisposableStore();
		const token = cancelOnDispose(lifetime);
		lifetime.add(this.disposed.onCancellationRequested(() => lifetime.dispose()));
		lifetime.add(this.defaultAccountService.onDidChangeDefaultAccount(() => lifetime.dispose()));
		const deadline = Date.now() + seatLookupTimeout;
		disposableTimeout(() => lifetime.dispose(), seatLookupTimeout, lifetime);
		try {
			const result = await raceCancellation(canRequestCopilotSeat(this.authenticationService, this.gitHubService, this.storageService, this.logService, { github, storageKey, token, deadline }), token);
			return this.chatEntitlementService.entitlement === entitlement ? result : undefined;
		} catch (error) {
			if (!isCancellationError(error)) {
				this.logService.debug('[chatDailyUsage] Could not check Copilot seat eligibility', error);
			}
			return undefined;
		} finally {
			lifetime.dispose();
		}
	}
}

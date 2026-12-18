/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { IDefaultAccount } from '../../../../../base/common/defaultAccount.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { mockObject, upcastPartial } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { MessageKind } from '../../../../../platform/agentHost/common/state/protocol/state.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IGitHubAccountClient } from '../../../../../platform/github/common/account/account.js';
import { CopilotSeatOrganization, CopilotSeatRequests, IOrganizationsClient } from '../../../../../platform/github/common/core/organizations.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryData, ITelemetryService, TelemetryLevel } from '../../../../../platform/telemetry/common/telemetry.js';
import { IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { ChatEntitlement, IChatEntitlementService, SimulatedChatEntitlement, simulateEntitlementsData } from '../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchGitHubService } from '../../../../services/github/common/githubService.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { LifecyclePhase } from '../../../../services/lifecycle/common/lifecycle.js';
import { TestLifecycleService } from '../../../../test/common/workbenchTestServices.js';
import { ChatDailyUsageContribution, getCreditUsage } from '../../browser/chatDailyUsage.contribution.js';
import { ChatDailyUsage } from '../../common/chatDailyUsage.js';
import { IChatRequestAcceptedEvent, IChatService } from '../../common/chatService/chatService.js';

suite('ChatDailyUsageContribution', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const hour = 60 * 60 * 1000;
	const day = 24 * hour;
	const account: IDefaultAccount = { authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false }, enterprise: false, accountId: '1', accountName: 'octocat', sessionId: 'selected' };
	const session = { id: account.sessionId, account: { id: '1', label: account.accountName }, scopes: ['read:org'], accessToken: 'test-token' };
	const requestable: CopilotSeatOrganization = { id: 1, login: 'org', name: 'Organization', copilot_seat_status: 'requestable', requested_at: null };

	function createContribution(telemetryLevel = TelemetryLevel.USAGE) {
		const storage = disposables.add(new InMemoryStorageService());
		const requests = disposables.add(new Emitter<IChatRequestAcceptedEvent>());
		const focus = disposables.add(new Emitter<boolean>());
		const entitlementChanged = disposables.add(new Emitter<void>());
		const accountChanged = disposables.add(new Emitter<IDefaultAccount | null>());
		const lifecycle = disposables.add(new TestLifecycleService());
		lifecycle.usePhases = true;
		const state: { hasFocus: boolean; account: IDefaultAccount | null; entitlement: ChatEntitlement; aiHidden: boolean; quotas: IChatEntitlementService['quotas'] } = {
			hasFocus: true,
			account: {
				...account, entitlementsData: {
					...simulateEntitlementsData(ChatEntitlement.Pro, undefined), analytics_tracking_id: 'first', token_based_billing: true,
					quota_snapshots: { premium_interactions: { unlimited: false, percent_remaining: 75, entitlement: '1000', quota_remaining: 750, overage_count: 0, overage_entitlement: 0, overage_permitted: false } },
				}
			},
			entitlement: ChatEntitlement.Pro,
			aiHidden: false,
			quotas: { usageBasedBilling: true, premiumChat: { percentRemaining: 75, unlimited: false, entitlement: 1000, quotaRemaining: 750 } },
		};
		const events: ITelemetryData[] = [];
		const auth = mockObject<IAuthenticationService>()({ _serviceBrand: undefined });
		auth.getSessions.resolves([session]);
		const api = mockObject<IOrganizationsClient>()();
		api.listCopilotSeatRequests.resolves({ total_count: 1, organizations: [requestable] });
		const client = upcastPartial<IGitHubAccountClient>({ organizations: api, onDidInvalidate: Event.None, dispose() { } });
		const contribution = disposables.add(new ChatDailyUsageContribution(
			upcastPartial<IChatService>({ onDidAcceptRequest: requests.event }),
			storage,
			upcastPartial<ITelemetryService>({ telemetryLevel, publicLog2: (eventName: string, data?: object) => { events.push({ eventName, ...data }); } }),
			upcastPartial<IHostService>({ get hasFocus() { return state.hasFocus; }, onDidChangeFocus: focus.event }),
			lifecycle,
			upcastPartial<IChatEntitlementService>({ get entitlement() { return state.entitlement; }, get sentiment() { return { hidden: state.aiHidden }; }, get quotas() { return state.quotas; }, quotaCopilotTrackingId: 'first', onDidChangeEntitlement: entitlementChanged.event }),
			upcastPartial<IDefaultAccountService>({ get currentDefaultAccount() { return state.account; }, getDefaultAccount: async () => state.account, onDidChangeDefaultAccount: accountChanged.event }),
			upcastPartial<IAuthenticationService>({ getSessions: auth.getSessions }),
			upcastPartial<IWorkbenchGitHubService>({ acquireAccountApiClient: async () => client }),
			new NullLogService(),
		));
		const setPlan = (entitlement: SimulatedChatEntitlement) => {
			state.entitlement = entitlement;
			state.account = { ...account, entitlementsData: simulateEntitlementsData(entitlement, undefined) };
		};
		return { contribution, storage, requests, focus, entitlementChanged, accountChanged, lifecycle, state, events, auth, api, setPlan };
	}

	test('reports once per UTC day after startup from a focused window, without checking seats for paid plans or hidden AI', () => runWithFakedTimers({ useFakeTimers: true, startTime: 10 * day + 22 * hour }, async () => {
		const { contribution, requests, focus, entitlementChanged, lifecycle, state, events, auth, setPlan } = createContribution();
		const chatSessionResource = URI.parse('local:/session');
		requests.fire({ chatSessionResource, isNewSession: true });
		requests.fire({ chatSessionResource, isNewSession: false });
		focus.fire(true);
		const beforeStartup = events.length;
		state.hasFocus = false;
		lifecycle.phase = LifecyclePhase.Eventually;
		await timeout(0);
		const unfocused = events.length;
		state.hasFocus = true;
		state.entitlement = ChatEntitlement.Unresolved;
		focus.fire(true);
		await timeout(0);
		const unresolved = events.length;
		// Concurrent attempts from the same window still claim the day once.
		state.entitlement = ChatEntitlement.Pro;
		entitlementChanged.fire();
		focus.fire(true);
		setPlan(ChatEntitlement.Free);
		state.aiHidden = true;
		state.quotas = { usageBasedBilling: false, chat: { percentRemaining: 50, unlimited: false, entitlement: 50, quotaRemaining: 25 } };
		entitlementChanged.fire();
		// Hourly checks at 23:00 and 00:00 UTC; only the new day reports.
		await timeout(2.5 * hour);
		contribution.dispose();
		assert.deepStrictEqual({ beforeStartup, unfocused, unresolved, lookups: auth.getSessions.callCount, events }, {
			beforeStartup: 0,
			unfocused: 0,
			unresolved: 0,
			lookups: 0,
			events: [
				{ eventName: 'chatDailyUsage', plan: 'Pro', aiFeaturesDisabled: false, canRequestCopilotSeat: undefined, creditsUsed: 250, creditsTotal: 1000, messagesLast7Days: 2, messagesLast30Days: 2, messagesTotal: 2, sessionsLast7Days: 1, sessionsLast30Days: 1, sessionsTotal: 1, activeDaysLast7Days: 1, activeDaysLast30Days: 1, activeDaysTotal: 1, minutesSinceLastMessage: 0, trackedDays: 0 },
				{ eventName: 'chatDailyUsage', plan: 'Free', aiFeaturesDisabled: true, canRequestCopilotSeat: undefined, creditsUsed: undefined, creditsTotal: undefined, messagesLast7Days: 2, messagesLast30Days: 2, messagesTotal: 2, sessionsLast7Days: 1, sessionsLast30Days: 1, sessionsTotal: 1, activeDaysLast7Days: 1, activeDaysLast30Days: 1, activeDaysTotal: 1, minutesSinceLastMessage: 120, trackedDays: 1 },
			],
		});
	}));

	test('checks only the signed-in account once per day and reports just eligibility for all unpaid entitlements', () => runWithFakedTimers({ useFakeTimers: true, startTime: 10 * day + 22 * hour }, async () => {
		const { state, lifecycle, accountChanged, entitlementChanged, focus, events, auth, api, contribution, setPlan } = createContribution();
		state.account = null;
		state.entitlement = ChatEntitlement.Free;
		lifecycle.phase = LifecyclePhase.Eventually;
		await timeout(0);
		const signedOut = [events.length, auth.getSessions.callCount];
		setPlan(ChatEntitlement.Free);
		const pending: CopilotSeatOrganization = { ...requestable, id: 2, login: 'other', copilot_seat_status: 'requested' };
		api.listCopilotSeatRequests.onFirstCall().resolves({ total_count: 2, organizations: [pending, requestable] });
		api.listCopilotSeatRequests.onSecondCall().resolves({ total_count: 1, organizations: [pending] });
		accountChanged.fire(state.account);
		entitlementChanged.fire();
		focus.fire(true);
		await timeout(0);
		setPlan(ChatEntitlement.Available);
		await timeout(2.5 * hour);
		setPlan(ChatEntitlement.Unavailable);
		await timeout(day);
		contribution.dispose();
		assert.deepStrictEqual({
			signedOut, checks: api.listCopilotSeatRequests.callCount,
			reports: events.map(event => [event.plan, event.canRequestCopilotSeat, event.creditsUsed]),
		}, {
			signedOut: [0, 0], checks: 2,
			reports: [['Free', true, undefined], ['Available', true, undefined], ['Unavailable', false, undefined]],
		});
	}));

	test('reports live credit changes for the same account on the next UTC day', () => runWithFakedTimers({ useFakeTimers: true, startTime: 10 * day + 23 * hour }, async () => {
		const { state, lifecycle, events, contribution } = createContribution();
		lifecycle.phase = LifecyclePhase.Eventually;
		await timeout(0);
		state.quotas = { usageBasedBilling: true, premiumChat: { percentRemaining: 60, unlimited: false, entitlement: 1000, quotaRemaining: 600 } };
		await timeout(hour + 1);
		contribution.dispose();
		assert.deepStrictEqual(events.map(event => [event.creditsUsed, event.creditsTotal]), [[250, 1000], [400, 1000]]);
	}));

	test('a new UTC day cannot bypass the session lookup retry delay', () => runWithFakedTimers({ useFakeTimers: true, startTime: 11 * day - 60_000 }, async () => {
		const { lifecycle, focus, events, contribution, auth, setPlan } = createContribution();
		setPlan(ChatEntitlement.Free);
		auth.getSessions.rejects(new Error('offline'));
		lifecycle.phase = LifecyclePhase.Eventually;
		await timeout(60_001);
		focus.fire(true);
		await timeout(0);
		contribution.dispose();
		assert.deepStrictEqual([auth.getSessions.callCount, events.map(event => event.canRequestCopilotSeat)], [1, [undefined, undefined]]);
	}));

	test('uses the new account quota even if the previous account had the same plan', async () => {
		const { state, lifecycle, accountChanged, events } = createContribution();
		state.account = null;
		lifecycle.phase = LifecyclePhase.Eventually;
		await timeout(0);
		state.account = { ...account, accountId: '2', sessionId: 'new', entitlementsData: { ...simulateEntitlementsData(ChatEntitlement.Pro, undefined), analytics_tracking_id: 'second' } };
		accountChanged.fire(state.account);
		await timeout(0);
		assert.deepStrictEqual(events.map(event => [event.plan, event.creditsUsed, event.creditsTotal]), [['Pro', undefined, undefined]]);
	});

	test('waits for matching account data before claiming the day and omits conflicting seat evidence', async () => {
		const { state, lifecycle, accountChanged, events, auth, api, setPlan } = createContribution();
		state.entitlement = ChatEntitlement.Free;
		lifecycle.phase = LifecyclePhase.Eventually;
		await timeout(0);
		for (const entitlementsData of [undefined, null]) {
			state.account = { ...account, sessionId: 'switching', entitlementsData };
			accountChanged.fire(state.account);
			await timeout(0);
		}
		const before = [events.length, auth.getSessions.callCount];
		api.listCopilotSeatRequests.resolves({ total_count: 1, organizations: [{ ...requestable, copilot_seat_status: 'has_seat' }] });
		setPlan(ChatEntitlement.Free);
		accountChanged.fire(state.account);
		await timeout(0);
		assert.deepStrictEqual([before, api.listCopilotSeatRequests.callCount, events.map(event => [event.plan, event.canRequestCopilotSeat])],
			[[0, 0], 1, [['Free', undefined]]]);
	});

	test('skips the lookup when usage telemetry is off and never borrows a grant from another account', async () => {
		const disabled = createContribution(TelemetryLevel.ERROR);
		const noGrant = createContribution();
		noGrant.auth.getSessions.resolves([{ ...session, scopes: [] }, { ...session, id: 'other', account: { id: '2', label: 'other' } }]);
		for (const fixture of [disabled, noGrant]) {
			fixture.setPlan(ChatEntitlement.Free);
			fixture.lifecycle.phase = LifecyclePhase.Eventually;
		}
		await timeout(0);
		assert.deepStrictEqual({
			disabled: [disabled.auth.getSessions.callCount, disabled.events.length],
			noGrant: [noGrant.api.listCopilotSeatRequests.callCount, noGrant.events.map(event => event.canRequestCopilotSeat)],
		}, { disabled: [0, 0], noGrant: [0, [undefined]] });
	});

	test('still reports usage without eligibility on failure, timeout or account change', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const failed = createContribution();
		const slow = createContribution();
		const switched = createContribution();
		const stale = new DeferredPromise<CopilotSeatRequests>();
		failed.api.listCopilotSeatRequests.rejects(new Error('offline'));
		slow.api.listCopilotSeatRequests.callsFake(async () => {
			await timeout(10_000);
			return { total_count: 1, organizations: [requestable] };
		});
		switched.api.listCopilotSeatRequests.returns(stale.p);
		const fixtures = [failed, slow, switched];
		for (const fixture of fixtures) {
			fixture.setPlan(ChatEntitlement.Free);
			fixture.lifecycle.phase = LifecyclePhase.Eventually;
		}
		await timeout(0);
		switched.state.account = null;
		switched.accountChanged.fire(null);
		await stale.complete({ total_count: 1, organizations: [requestable] });
		await timeout(6_000);
		const timedOut = slow.events.length;
		await timeout(5_000);
		for (const fixture of fixtures) {
			fixture.contribution.dispose();
		}
		assert.deepStrictEqual({ timedOut, reports: fixtures.map(fixture => fixture.events.map(event => event.canRequestCopilotSeat)) },
			{ timedOut: 1, reports: [[undefined], [undefined], [undefined]] });
	}));

	test('reports included credits from the quota the status dashboard shows as credits, only on usage-based billing', () => {
		const limited = { percentRemaining: 75, unlimited: false, entitlement: 1000, quotaRemaining: 750 };
		const freeChat = { percentRemaining: 50, unlimited: false, entitlement: 50 };
		assert.deepStrictEqual({
			paid: getCreditUsage(ChatEntitlement.Business, { usageBasedBilling: true, chat: freeChat, premiumChat: limited }),
			free: getCreditUsage(ChatEntitlement.Free, { usageBasedBilling: true, chat: freeChat, premiumChat: limited }),
			unlimited: getCreditUsage(ChatEntitlement.Enterprise, { usageBasedBilling: true, premiumChat: { percentRemaining: 100, unlimited: true, creditsUsed: 42.5 } }),
			noEntitlement: getCreditUsage(ChatEntitlement.Pro, { usageBasedBilling: true, premiumChat: { percentRemaining: 60, unlimited: false } }),
			premiumRequests: getCreditUsage(ChatEntitlement.Pro, { usageBasedBilling: false, premiumChat: limited }),
			unknown: getCreditUsage(ChatEntitlement.Pro, {}),
		}, {
			paid: { creditsUsed: 250, creditsTotal: 1000 },
			free: { creditsUsed: 25, creditsTotal: 50 },
			unlimited: { creditsUsed: 42.5, creditsTotal: undefined },
			noEntitlement: { creditsUsed: undefined, creditsTotal: undefined },
			premiumRequests: { creditsUsed: undefined, creditsTotal: undefined },
			unknown: { creditsUsed: undefined, creditsTotal: undefined },
		});
	});

	test('does not count messages that an agent, tool or automation sent on the user\'s behalf', () => {
		const { storage, requests } = createContribution();
		const chatSessionResource = URI.parse('local:/session');
		requests.fire({ chatSessionResource, isNewSession: true });
		requests.fire({ chatSessionResource, isNewSession: false, agentHostMessageOrigin: { kind: MessageKind.User } });
		for (const kind of [MessageKind.Agent, MessageKind.Tool, MessageKind.Automation, MessageKind.SystemNotification]) {
			requests.fire({ chatSessionResource: URI.parse(`local:/${kind}`), isNewSession: true, agentHostMessageOrigin: { kind } });
		}
		const { messagesTotal, sessionsTotal } = new ChatDailyUsage(storage).getTelemetry();
		assert.deepStrictEqual({ messagesTotal, sessionsTotal }, { messagesTotal: 2, sessionsTotal: 1 });
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IDefaultAccount, IEntitlementsData } from '../../../../../base/common/defaultAccount.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyChangeEvent } from '../../../../../platform/contextkey/common/contextkey.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IRequestService } from '../../../../../platform/request/common/request.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IAuthenticationService, AuthenticationSession } from '../../../../services/authentication/common/authentication.js';
import { ChatEntitlement, ChatEntitlementContext, ChatEntitlementContextKeys, ChatEntitlementRequests, ChatEntitlementService, getChatEntitlement, getQuotaReset, getQuotaUsage, parseQuotas, QuotaUsageKind, SIMULATABLE_CHAT_ENTITLEMENTS, simulateEntitlementsData } from '../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { ILifecycleService } from '../../../../services/lifecycle/common/lifecycle.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';

suite('parseQuotas', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function makeEntitlementsData(overrides: Partial<IEntitlementsData>): IEntitlementsData {
		return {
			access_type_sku: 'plus_monthly_subscriber_quota',
			chat_enabled: true,
			assigned_date: '2026-04-17T12:53:45-07:00',
			can_signup_for_limited: false,
			copilot_plan: 'individual_pro',
			organization_login_list: [],
			analytics_tracking_id: 'test',
			...overrides,
		};
	}

	test('reads token_based_billing from top-level, not from quota snapshot', () => {
		const data = makeEntitlementsData({
			token_based_billing: true,
			quota_snapshots: {
				premium_interactions: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: true,
					percent_remaining: 97.4,
					unlimited: false,
					// no token_based_billing here — paid users don't have it per-snapshot
				},
			},
		});

		const quotas = parseQuotas(data);
		assert.strictEqual(quotas.premiumChat?.usageBasedBilling, true);
	});

	test('usageBasedBilling is undefined when top-level token_based_billing is absent', () => {
		const data = makeEntitlementsData({
			quota_snapshots: {
				premium_interactions: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 80,
					unlimited: false,
				},
			},
		});

		const quotas = parseQuotas(data);
		assert.strictEqual(quotas.premiumChat?.usageBasedBilling, undefined);
	});

	test('all quota types receive top-level token_based_billing', () => {
		const data = makeEntitlementsData({
			token_based_billing: true,
			quota_snapshots: {
				chat: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 100,
					unlimited: true,
				},
				completions: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 100,
					unlimited: true,
				},
				premium_interactions: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: true,
					percent_remaining: 97.4,
					unlimited: false,
				},
			},
		});

		const quotas = parseQuotas(data);
		assert.strictEqual(quotas.usageBasedBilling, true);
		assert.strictEqual(quotas.chat?.usageBasedBilling, true);
		assert.strictEqual(quotas.completions?.usageBasedBilling, true);
		assert.strictEqual(quotas.premiumChat?.usageBasedBilling, true);
	});

	test('parses paid user response correctly (top-level token_based_billing only)', () => {
		const data = makeEntitlementsData({
			quota_reset_date: '2026-06-01',
			quota_reset_date_utc: '2026-06-01T00:00:00.000Z',
			token_based_billing: true,
			quota_snapshots: {
				chat: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 100,
					unlimited: true,
					entitlement: '0',
				},
				completions: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 100,
					unlimited: true,
					entitlement: '0',
				},
				premium_interactions: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: true,
					percent_remaining: 97.4,
					unlimited: false,
					entitlement: '3900',
				},
			},
		});

		const quotas = parseQuotas(data);
		assert.deepStrictEqual(quotas, {
			resetDate: '2026-06-01T00:00:00.000Z',
			resetDateHasTime: true,
			usageBasedBilling: true,
			canUpgradePlan: undefined,
			chat: {
				percentRemaining: 100,
				unlimited: true,
				hasQuota: undefined,
				usageBasedBilling: true,
				resetAt: undefined,
				entitlement: 0,
				quotaRemaining: undefined,
				creditsUsed: undefined,
			},
			completions: {
				percentRemaining: 100,
				unlimited: true,
				hasQuota: undefined,
				usageBasedBilling: true,
				resetAt: undefined,
				entitlement: 0,
				quotaRemaining: undefined,
				creditsUsed: undefined,
			},
			premiumChat: {
				percentRemaining: 97.4,
				unlimited: false,
				hasQuota: undefined,
				usageBasedBilling: true,
				resetAt: undefined,
				entitlement: 3900,
				quotaRemaining: undefined,
				creditsUsed: undefined,
			},
			additionalUsageEnabled: true,
			additionalUsageCount: 0,
			additionalUsageEntitlement: 0,
		});
	});

	test('parses free user CFI response with per-snapshot token_based_billing', () => {
		const data = makeEntitlementsData({
			access_type_sku: 'free_limited_copilot',
			copilot_plan: 'free',
			token_based_billing: true,
			quota_snapshots: {
				chat: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 98.7,
					unlimited: false,
				},
				completions: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 100,
					unlimited: false,
				},
				premium_interactions: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 0,
					unlimited: false,
				},
			},
		});

		const quotas = parseQuotas(data);
		assert.strictEqual(quotas.chat?.usageBasedBilling, true);
		assert.strictEqual(quotas.completions?.usageBasedBilling, true);
		assert.strictEqual(quotas.premiumChat?.usageBasedBilling, true);
		assert.strictEqual(quotas.premiumChat?.percentRemaining, 0);
		assert.strictEqual(quotas.additionalUsageEnabled, false);
	});

	test('keeps TBB snapshots: unlimited with zero entitlement and finite with nonzero entitlement (has_quota is always false)', () => {
		const data = makeEntitlementsData({
			access_type_sku: 'monthly_subscriber_quota',
			copilot_plan: 'individual',
			token_based_billing: true,
			quota_snapshots: {
				chat: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 100,
					unlimited: true,
					entitlement: '0',
					has_quota: false,
				},
				completions: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 100,
					unlimited: true,
					entitlement: '0',
					has_quota: false,
				},
				premium_interactions: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 5.5,
					unlimited: false,
					entitlement: '1000',
					has_quota: false,
				},
			},
		});

		const quotas = parseQuotas(data);
		assert.strictEqual(quotas.chat?.percentRemaining, 100);
		assert.strictEqual(quotas.chat?.unlimited, true);
		assert.strictEqual(quotas.completions?.percentRemaining, 100);
		assert.strictEqual(quotas.completions?.unlimited, true);
		assert.strictEqual(quotas.premiumChat?.percentRemaining, 5.5);
		assert.strictEqual(quotas.premiumChat?.entitlement, 1000);
	});

	test('keeps all snapshots for CB/CE users where all categories are unlimited', () => {
		const data = makeEntitlementsData({
			access_type_sku: 'copilot_enterprise_seat_multi_quota',
			copilot_plan: 'enterprise',
			token_based_billing: true,
			quota_snapshots: {
				chat: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 100,
					unlimited: true,
					entitlement: '0',
					has_quota: false,
				},
				completions: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 100,
					unlimited: true,
					entitlement: '0',
					has_quota: false,
				},
				premium_interactions: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 100,
					unlimited: true,
					entitlement: '0',
					has_quota: false,
				},
			},
		});

		const quotas = parseQuotas(data);
		assert.strictEqual(quotas.chat?.unlimited, true);
		assert.strictEqual(quotas.completions?.unlimited, true);
		assert.strictEqual(quotas.premiumChat?.unlimited, true);
	});

	test('skips quota snapshots with zero entitlement and not unlimited (e.g. free tier premium_interactions)', () => {
		const data = makeEntitlementsData({
			access_type_sku: 'free_limited_copilot',
			copilot_plan: 'free',
			token_based_billing: true,
			quota_snapshots: {
				chat: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 98.7,
					unlimited: false,
					entitlement: '200',
					has_quota: false,
				},
				completions: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 100,
					unlimited: false,
					entitlement: '4000',
					has_quota: false,
				},
				premium_interactions: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 0,
					unlimited: false,
					entitlement: '0',
					has_quota: false,
				},
			},
		});

		const quotas = parseQuotas(data);
		assert.strictEqual(quotas.chat?.percentRemaining, 98.7);
		assert.strictEqual(quotas.chat?.entitlement, 200);
		assert.strictEqual(quotas.completions?.percentRemaining, 100);
		assert.strictEqual(quotas.completions?.entitlement, 4000);
		assert.strictEqual(quotas.premiumChat, undefined);
	});

	test('pooled entitlements exhausted when has_quota is false and overages are disabled', () => {
		const data = makeEntitlementsData({
			access_type_sku: 'copilot_enterprise_seat_multi_quota',
			copilot_plan: 'enterprise',
			token_based_billing: true,
			quota_snapshots: {
				chat: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 100,
					unlimited: true,
					entitlement: '0',
					has_quota: false,
				},
				completions: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 100,
					unlimited: true,
					entitlement: '0',
					has_quota: false,
				},
				premium_interactions: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 0,
					unlimited: true,
					entitlement: '0',
					has_quota: false,
				},
			},
		});

		const quotas = parseQuotas(data);
		assert.strictEqual(quotas.premiumChat?.hasQuota, false);
		assert.strictEqual(quotas.premiumChat?.unlimited, true);
		assert.strictEqual(quotas.additionalUsageEnabled, false);
	});

	test('pooled entitlements not exhausted when has_quota is true', () => {
		const data = makeEntitlementsData({
			access_type_sku: 'copilot_enterprise_seat_multi_quota',
			copilot_plan: 'enterprise',
			token_based_billing: true,
			quota_snapshots: {
				premium_interactions: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 50,
					unlimited: true,
					entitlement: '0',
					has_quota: true,
				},
			},
		});

		const quotas = parseQuotas(data);
		assert.strictEqual(quotas.premiumChat?.hasQuota, true);
		assert.strictEqual(quotas.premiumChat?.unlimited, true);
		assert.strictEqual(quotas.additionalUsageEnabled, false);
	});

	test('parses quota_remaining from snapshot data', () => {
		const data = makeEntitlementsData({
			token_based_billing: true,
			quota_snapshots: {
				premium_interactions: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					credits_used: 499,
					percent_remaining: 7.5,
					unlimited: false,
					entitlement: '20000',
					quota_remaining: 1501,
				},
			},
		});

		const quotas = parseQuotas(data);
		assert.strictEqual(quotas.premiumChat?.quotaRemaining, 1501);
		assert.strictEqual(quotas.premiumChat?.entitlement, 20000);
		assert.strictEqual(quotas.premiumChat?.creditsUsed, 499);
	});

	test('quotaRemaining is undefined when not present in snapshot', () => {
		const data = makeEntitlementsData({
			quota_snapshots: {
				premium_interactions: {
					overage_count: 0,
					overage_entitlement: 0,
					overage_permitted: false,
					percent_remaining: 50,
					unlimited: false,
					entitlement: '1000',
				},
			},
		});

		const quotas = parseQuotas(data);
		assert.strictEqual(quotas.premiumChat?.quotaRemaining, undefined);
	});

	test('pooled entitlements not exhausted when overages are enabled even if has_quota is false', () => {
		const data = makeEntitlementsData({
			access_type_sku: 'copilot_enterprise_seat_multi_quota',
			copilot_plan: 'enterprise',
			token_based_billing: true,
			quota_snapshots: {
				premium_interactions: {
					overage_count: 5,
					overage_entitlement: 0,
					overage_permitted: true,
					percent_remaining: 0,
					unlimited: true,
					entitlement: '0',
					has_quota: false,
				},
			},
		});

		const quotas = parseQuotas(data);
		assert.strictEqual(quotas.premiumChat?.hasQuota, false);
		assert.strictEqual(quotas.additionalUsageEnabled, true);
	});

	test('parses overage_entitlement from premium_interactions snapshot', () => {
		const data = makeEntitlementsData({
			token_based_billing: true,
			quota_snapshots: {
				premium_interactions: {
					overage_count: 3,
					overage_entitlement: 50,
					overage_permitted: true,
					percent_remaining: 0,
					unlimited: false,
					entitlement: '3900',
				},
			},
		});

		const quotas = parseQuotas(data);
		assert.strictEqual(quotas.additionalUsageEntitlement, 50);
		assert.strictEqual(quotas.additionalUsageCount, 3);
		assert.strictEqual(quotas.additionalUsageEnabled, true);
	});
});

suite('getQuotaUsage', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('derives usage for every quota shape', () => {
		assert.deepStrictEqual({
			missing: getQuotaUsage(undefined),
			unlimitedWithCredits: getQuotaUsage({ percentRemaining: 100, unlimited: true, creditsUsed: 206141 }),
			unlimitedWithoutCredits: getQuotaUsage({ percentRemaining: 100, unlimited: true }),
			unlimitedPooledDepleted: getQuotaUsage({ percentRemaining: 0, unlimited: true, hasQuota: false, creditsUsed: 500 }),
			cappedWithRemaining: getQuotaUsage({ percentRemaining: 25, unlimited: false, entitlement: 400, quotaRemaining: 100 }),
			cappedIgnoresCreditsUsed: getQuotaUsage({ percentRemaining: 6.2, unlimited: false, entitlement: 13000, quotaRemaining: 807.7, creditsUsed: 14517 }),
			cappedWithoutRemaining: getQuotaUsage({ percentRemaining: 25, unlimited: false, entitlement: 400 }),
			cappedWithoutEntitlement: getQuotaUsage({ percentRemaining: 25, unlimited: false }),
			cappedZeroEntitlement: getQuotaUsage({ percentRemaining: 25, unlimited: false, entitlement: 0 }),
		}, {
			missing: undefined,
			unlimitedWithCredits: { kind: QuotaUsageKind.CreditsUsed, creditsUsed: 206141 },
			unlimitedWithoutCredits: undefined,
			unlimitedPooledDepleted: undefined,
			cappedWithRemaining: { kind: QuotaUsageKind.Percentage, usedPercentage: 75, used: 300, total: 400 },
			cappedIgnoresCreditsUsed: { kind: QuotaUsageKind.Percentage, usedPercentage: 93.8, used: 12192.3, total: 13000 },
			cappedWithoutRemaining: { kind: QuotaUsageKind.Percentage, usedPercentage: 75, used: 300, total: 400 },
			cappedWithoutEntitlement: { kind: QuotaUsageKind.Percentage, usedPercentage: 75, used: undefined, total: undefined },
			cappedZeroEntitlement: { kind: QuotaUsageKind.Percentage, usedPercentage: 75, used: undefined, total: undefined },
		});
	});
});

suite('getQuotaReset', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const account = { resetDate: '2026-09-01T00:00:00Z', resetDateHasTime: true };
	const snapshotResetAt = Math.floor(Date.UTC(2026, 7, 20, 14, 0, 0) / 1000);

	test('prefers the snapshot reset over the account reset', () => {
		assert.deepStrictEqual({
			snapshotWins: getQuotaReset({ percentRemaining: 50, unlimited: false, resetAt: snapshotResetAt }, account),
			fallsBackToAccount: getQuotaReset({ percentRemaining: 50, unlimited: false }, account),
			accountWithoutTime: getQuotaReset(undefined, { resetDate: '2026-09-01T00:00:00Z' }),
			malformedAccountDate: getQuotaReset(undefined, { resetDate: 'not-a-date' }),
			noSnapshotNoAccount: getQuotaReset(undefined, {}),
		}, {
			snapshotWins: { date: new Date(snapshotResetAt * 1000), hasTime: true },
			fallsBackToAccount: { date: new Date('2026-09-01T00:00:00Z'), hasTime: true },
			accountWithoutTime: { date: new Date('2026-09-01T00:00:00Z'), hasTime: false },
			malformedAccountDate: undefined,
			noSnapshotNoAccount: undefined,
		});
	});
});

suite('simulateEntitlementsData', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('every simulated entitlement resolves to itself and keeps the account identity', () => {
		const actual: IEntitlementsData = {
			access_type_sku: 'copilot_enterprise_seat_quota',
			chat_enabled: true,
			assigned_date: '2026-04-17T12:53:45-07:00',
			can_signup_for_limited: false,
			copilot_plan: 'enterprise',
			organization_login_list: ['microsoft'],
			is_staff: true,
			analytics_tracking_id: 'tracking-id',
		};

		const simulated = SIMULATABLE_CHAT_ENTITLEMENTS.map(entitlement => {
			const data = simulateEntitlementsData(entitlement, actual);
			const quotas = parseQuotas(data);
			return { entitlement: getChatEntitlement(data), organisations: data.organization_login_list, isStaff: data.is_staff, trackingId: data.analytics_tracking_id, limitedChat: quotas.chat?.unlimited === false, premiumChat: quotas.premiumChat !== undefined };
		});

		const expected = (entitlement: ChatEntitlement, limitedChat: boolean, premiumChat: boolean) => ({ entitlement, organisations: ['microsoft'], isStaff: true, trackingId: 'tracking-id', limitedChat, premiumChat });
		assert.deepStrictEqual(simulated, [
			expected(ChatEntitlement.Available, false, false),
			expected(ChatEntitlement.Unavailable, false, false),
			expected(ChatEntitlement.Free, true, false),
			expected(ChatEntitlement.EDU, false, true),
			expected(ChatEntitlement.Pro, false, true),
			expected(ChatEntitlement.ProPlus, false, true),
			expected(ChatEntitlement.Max, false, true),
			expected(ChatEntitlement.Business, false, true),
			expected(ChatEntitlement.Enterprise, false, true),
		]);
	});
});

suite('ChatEntitlementService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	class ChangeEmittingContextKeyService extends MockContextKeyService {
		private readonly _onDidChangeContext = store.add(new Emitter<IContextKeyChangeEvent>());
		override get onDidChangeContext() { return this._onDidChangeContext.event; }

		fireChange(key: string): void {
			this._onDidChangeContext.fire({
				affectsSome: keys => keys.has(key),
				allKeysContainedIn: keys => keys.has(key),
			});
		}
	}

	function createService(contextKeyService = store.add(new MockContextKeyService())): ChatEntitlementService {
		return store.add(new ChatEntitlementService(
			store.add(new TestInstantiationService()),
			new class extends mock<IProductService>() { },
			new class extends mock<IWorkbenchEnvironmentService>() { },
			contextKeyService,
			new TestConfigurationService(),
			NullTelemetryService,
			new NullLogService(),
			store.add(new TestStorageService()),
		));
	}

	test('distinguishes a resolved account without access from an unresolved one', async () => {
		const keys = store.add(new ChangeEmittingContextKeyService());
		const service = createService(keys);
		const context = store.add(new ChatEntitlementContext(keys, store.add(new TestStorageService()), new NullLogService(), new TestConfigurationService(), NullTelemetryService));
		const seen: ChatEntitlement[] = [];
		store.add(service.onDidChangeEntitlement(() => seen.push(service.entitlement)));
		for (const entitlement of [ChatEntitlement.Unresolved, ChatEntitlement.Unavailable, ChatEntitlement.Unresolved]) {
			await context.update({ entitlement, organisations: undefined, isStaff: undefined, sku: undefined, copilotTrackingId: undefined });
			keys.fireChange(ChatEntitlementContextKeys.Entitlement.unavailable.key);
		}
		assert.deepStrictEqual(seen, [ChatEntitlement.Unresolved, ChatEntitlement.Unavailable, ChatEntitlement.Unresolved]);
	});

	test('signals sentiment changes for every setup key that sentiment reads', () => {
		const contextKeyService = store.add(new ChangeEmittingContextKeyService());
		const service = createService(contextKeyService);
		const fired: string[] = [];
		const keys = [
			ChatEntitlementContextKeys.Setup.hidden.key,
			ChatEntitlementContextKeys.Setup.disabled.key,
			ChatEntitlementContextKeys.Setup.disabledInWorkspace.key,
			ChatEntitlementContextKeys.chatAnonymous.key,
		];
		for (const key of keys) {
			const listener = service.onDidChangeSentiment(() => fired.push(key));
			contextKeyService.fireChange(key);
			listener.dispose();
		}

		assert.deepStrictEqual(fired, [
			ChatEntitlementContextKeys.Setup.hidden.key,
			ChatEntitlementContextKeys.Setup.disabled.key,
			ChatEntitlementContextKeys.Setup.disabledInWorkspace.key,
		]);
	});

	(isWeb ? test : test.skip)('preserves environment-hidden setup when force hidden is cleared', () => {
		const service = createService();

		assert.strictEqual(service.context, undefined);
		assert.strictEqual(service.sentiment.hidden, true);

		service.setForceHidden(false);

		assert.strictEqual(service.sentiment.hidden, true);
	});

	test('signals changed usage when only consumed credits move on an unlimited plan', () => {
		const service = createService();
		const fired: string[] = [];
		service.acceptQuotas({ premiumChat: { percentRemaining: 100, unlimited: true, creditsUsed: 100 } });
		store.add(service.onDidChangeQuotaRemaining(() => fired.push('remaining')));

		service.acceptQuotas({ premiumChat: { percentRemaining: 100, unlimited: true, creditsUsed: 250 } });
		const afterCreditsChange = [...fired];

		service.acceptQuotas({ premiumChat: { percentRemaining: 100, unlimited: true, creditsUsed: 250 } });

		assert.deepStrictEqual({ afterCreditsChange, afterNoChange: fired }, {
			afterCreditsChange: ['remaining'],
			afterNoChange: ['remaining'],
		});
	});

	const availabilityChanges: { name: string; before: ChatEntitlementService['quotas']; after: ChatEntitlementService['quotas'] }[] = [
		{
			name: 'additional usage permission',
			before: { premiumChat: { percentRemaining: 0, unlimited: false }, additionalUsageEnabled: true },
			after: { premiumChat: { percentRemaining: 0, unlimited: false }, additionalUsageEnabled: false },
		},
		{
			name: 'pooled allowance availability',
			before: { premiumChat: { percentRemaining: 100, unlimited: true, hasQuota: true } },
			after: { premiumChat: { percentRemaining: 100, unlimited: true, hasQuota: false } },
		},
		{
			name: 'premium allowance becomes limited',
			before: { premiumChat: { percentRemaining: 0, unlimited: true } },
			after: { premiumChat: { percentRemaining: 0, unlimited: false } },
		},
		{
			name: 'session rate limit becomes limited',
			before: { sessionRateLimit: { percentRemaining: 0, unlimited: true } },
			after: { sessionRateLimit: { percentRemaining: 0, unlimited: false } },
		},
		{
			name: 'weekly rate limit becomes limited',
			before: { weeklyRateLimit: { percentRemaining: 0, unlimited: true } },
			after: { weeklyRateLimit: { percentRemaining: 0, unlimited: false } },
		},
	];
	for (const { name, before, after } of availabilityChanges) {
		test(`signals quota availability changes without a percentage change: ${name}`, () => {
			const service = createService();
			service.acceptQuotas(before);
			let changes = 0;
			store.add(service.onDidChangeQuotaRemaining(() => changes++));

			service.acceptQuotas(after);
			const afterChange = changes;
			service.acceptQuotas(after);
			const afterIdenticalSnapshot = changes;
			service.acceptQuotas(before);

			assert.deepStrictEqual({ afterChange, afterIdenticalSnapshot, afterRecovery: changes }, {
				afterChange: 1, afterIdenticalSnapshot: 1, afterRecovery: 2,
			});
		});
	}

	test('merges defined snapshot fields until the snapshot is removed', () => {
		const service = createService();
		service.acceptQuotas({
			premiumChat: {
				percentRemaining: 90,
				unlimited: true,
				hasQuota: true,
				resetAt: 100,
				usageBasedBilling: true,
				entitlement: 1000,
				quotaRemaining: 900,
				creditsUsed: 100,
			},
		});

		service.acceptQuotas({
			premiumChat: {
				percentRemaining: 80,
				unlimited: true,
				hasQuota: undefined,
				resetAt: undefined,
				usageBasedBilling: undefined,
				entitlement: undefined,
				quotaRemaining: undefined,
				creditsUsed: undefined,
			},
		});
		const merged = service.quotas.premiumChat;

		service.acceptQuotas({
			premiumChat: {
				percentRemaining: 70,
				unlimited: false,
				hasQuota: false,
				resetAt: 200,
				usageBasedBilling: false,
				entitlement: 2000,
				quotaRemaining: 1300,
				creditsUsed: 700,
			},
		});
		const updated = service.quotas.premiumChat;

		service.acceptQuotas({});

		assert.deepStrictEqual({ merged, updated, removed: service.quotas.premiumChat }, {
			merged: {
				percentRemaining: 80,
				unlimited: true,
				hasQuota: true,
				resetAt: 100,
				usageBasedBilling: true,
				entitlement: 1000,
				quotaRemaining: 900,
				creditsUsed: 100,
			},
			updated: {
				percentRemaining: 70,
				unlimited: false,
				hasQuota: false,
				resetAt: 200,
				usageBasedBilling: false,
				entitlement: 2000,
				quotaRemaining: 1300,
				creditsUsed: 700,
			},
			removed: undefined,
		});
	});
});

suite('ChatEntitlementRequests with a Microsoft default account', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const microsoftAccount: IDefaultAccount = {
		authenticationProvider: { id: 'microsoft', name: 'Microsoft', enterprise: false },
		accountName: 'alice',
		sessionId: 'ms-session',
		enterprise: false,
	};

	function githubSession(id: string): AuthenticationSession {
		return { id, accessToken: 'token', account: { id: `id-${id}`, label: id }, scopes: [] };
	}

	function createRequests(defaultAccount: IDefaultAccount | null) {
		const contextKeyService = store.add(new MockContextKeyService());
		const instantiationService = store.add(new TestInstantiationService());
		const storageService = store.add(new TestStorageService());
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IRequestService, {});
		instantiationService.stub(IDialogService, {});
		instantiationService.stub(IOpenerService, {});
		instantiationService.stub(ILifecycleService, {});
		instantiationService.stub(IStorageService, storageService);
		instantiationService.stub(IDefaultAccountService, {
			getDefaultAccount: async () => defaultAccount,
			currentDefaultAccount: defaultAccount,
			onDidChangeDefaultAccount: Event.None,
			getDefaultAccountAuthenticationProvider: () => ({ id: 'github', name: 'GitHub', enterprise: false }),
		});
		instantiationService.stub(IAuthenticationService, {
			getSessions: async () => [githubSession('g1'), githubSession('g2')],
		});
		const context = store.add(new ChatEntitlementContext(contextKeyService, storageService, new NullLogService(), new TestConfigurationService(), NullTelemetryService));
		const requests = store.add(instantiationService.createInstance(ChatEntitlementRequests, context, { clearQuotas: () => { }, acceptQuotas: () => { } }));
		const internals = requests as unknown as { getSessions(): Promise<AuthenticationSession[]>; signUpFree(): Promise<unknown>; resolve(): Promise<void>; state: { entitlement: ChatEntitlement } };
		return { internals, contextKeyService };
	}

	test('sessions of the window are not used for a default account that is not a GitHub account', async () => {
		const microsoft = createRequests(microsoftAccount);
		const signedOut = createRequests(null);

		assert.deepStrictEqual({
			microsoft: (await microsoft.internals.getSessions()).map(session => session.id),
			signedOut: (await signedOut.internals.getSessions()).map(session => session.id),
		}, {
			microsoft: [],
			signedOut: ['g1', 'g2'],
		});
	});

	test('a Microsoft account whose linked GitHub session is gone does not sign up with the session of another GitHub account', async () => {
		const linkedTo = (sessionId: string): IDefaultAccount => ({ ...microsoftAccount, linkedGitHubAccount: { authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false }, accountName: 'octocat', sessionId, enterprise: false } });
		const held = createRequests(linkedTo('g1'));
		const gone = createRequests(linkedTo('gone'));

		assert.deepStrictEqual({
			held: (await held.internals.getSessions()).map(session => session.id),
			gone: (await gone.internals.getSessions()).map(session => session.id),
			signUp: await gone.internals.signUpFree(),
		}, {
			held: ['g1'],
			gone: [],
			signUp: undefined,
		});
	});

	// Pins existing behaviour: resolve() already treats an account without entitlement data as unresolved.
	test('a Microsoft account without entitlement data leaves the entitlement unresolved, not signed out', async () => {
		const { internals, contextKeyService } = createRequests(microsoftAccount);
		await internals.resolve();

		assert.deepStrictEqual({
			entitlement: internals.state.entitlement,
			signedOut: contextKeyService.getContextKeyValue(ChatEntitlementContextKeys.Entitlement.signedOut.key),
		}, {
			entitlement: ChatEntitlement.Unresolved,
			signedOut: false,
		});
	});
});

suite('ChatEntitlementContext', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function resolveInternal(organisations: string[], isStaff: boolean | undefined): Promise<boolean | undefined> {
		const contextKeyService = store.add(new MockContextKeyService());
		const context = store.add(new ChatEntitlementContext(
			contextKeyService,
			store.add(new TestStorageService()),
			new NullLogService(),
			new TestConfigurationService(),
			NullTelemetryService,
		));

		await context.update({ entitlement: ChatEntitlement.Pro, organisations, isStaff, sku: undefined, copilotTrackingId: undefined });

		return contextKeyService.getContextKeyValue(ChatEntitlementContextKeys.Entitlement.internal.key);
	}

	test('treats staff and internal organisation members as internal', async () => {
		assert.deepStrictEqual({
			external: await resolveInternal(['contoso'], false),
			staff: await resolveInternal(['contoso'], true),
			internalOrg: await resolveInternal(['microsoft'], false),
			unknownStaff: await resolveInternal(['contoso'], undefined),
		}, {
			external: false,
			staff: true,
			internalOrg: true,
			unknownStaff: false,
		});
	});
});

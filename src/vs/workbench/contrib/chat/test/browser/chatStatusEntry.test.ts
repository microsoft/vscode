/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { restore, stub } from 'sinon';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IInlineCompletionsService } from '../../../../../editor/browser/services/inlineCompletionsService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyExpression, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IMarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import product from '../../../../../platform/product/common/product.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IActivity, IActivityService } from '../../../../services/activity/common/activity.js';
import { ChatEntitlement, IChatEntitlementService, IChatSentiment } from '../../../../services/chat/common/chatEntitlementService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ILifecycleService, LifecyclePhase } from '../../../../services/lifecycle/common/lifecycle.js';
import { IStatusbarEntry, IStatusbarEntryAccessor, IStatusbarService, ToggleTooltipCommand } from '../../../../services/statusbar/browser/statusbar.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { TestLifecycleService } from '../../../../test/common/workbenchTestServices.js';
import { InEditorZenModeContext } from '../../../../common/contextkeys.js';
import { ChatQuotaResumeState, ChatStatusBarEntry, computeQuotaResumeState } from '../../browser/chatStatus/chatStatusEntry.js';
import { IChatStatusItemService } from '../../browser/chatStatus/chatStatusItemService.js';
import { ChatStatusPromo } from '../../browser/chatStatus/chatStatusPromo.js';
import { UpdateTitleBarChatInProgressContext, UpdateTitleBarContext, UpdateTitleBarEditorVisibleContext } from '../../../update/common/update.js';
import { CHAT_SETUP_ACTION_ID } from '../../browser/actions/chatActions.js';
import { ChatConfiguration } from '../../common/constants.js';

type Quotas = IChatEntitlementService['quotas'];

const exhausted = { percentRemaining: 0, unlimited: false } as const;
const available = { percentRemaining: 100, unlimited: false } as const;
const pooledDepleted = { percentRemaining: 0, unlimited: true, hasQuota: false } as const;
const pooledAvailable = { percentRemaining: 100, unlimited: true, hasQuota: true } as const;

const RESUME_STATE_KEY = 'chat.quotaResumeState';

class TestContextKeyService extends MockContextKeyService {
	override contextMatchesRules(rules: ContextKeyExpression): boolean {
		return rules.evaluate({ getValue: key => this.getContextKeyValue(key) });
	}
}

suite('ChatStatusBarEntry - computeQuotaResumeState', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	interface IScenario {
		readonly name: string;
		readonly previous: ChatQuotaResumeState;
		readonly entitlement: ChatEntitlement;
		readonly quotas: Quotas;
		readonly expected: ChatQuotaResumeState;
	}

	const scenarios: IScenario[] = [
		// Free: enter blocked when premium chat is exhausted
		{ name: 'free not blocked stays none', previous: 'none', entitlement: ChatEntitlement.Free, quotas: { premiumChat: available }, expected: 'none' },
		{ name: 'free premium exhausted becomes blocked', previous: 'none', entitlement: ChatEntitlement.Free, quotas: { premiumChat: exhausted }, expected: 'blocked' },

		// Free: reset after blocked surfaces "resumed"
		{ name: 'free reset after blocked becomes resumed', previous: 'blocked', entitlement: ChatEntitlement.Free, quotas: { premiumChat: available }, expected: 'resumed' },
		{ name: 'free still exhausted stays blocked', previous: 'blocked', entitlement: ChatEntitlement.Free, quotas: { premiumChat: exhausted }, expected: 'blocked' },

		// Offline / unresolved quota: do not falsely resume, keep blocked until fresh data
		{ name: 'free no quota data keeps blocked', previous: 'blocked', entitlement: ChatEntitlement.Free, quotas: {}, expected: 'blocked' },

		// Additional spend: never blocked, and never surfaces resumed
		{ name: 'free exhausted with additional spend not blocked', previous: 'none', entitlement: ChatEntitlement.Free, quotas: { premiumChat: exhausted, additionalUsageEnabled: true }, expected: 'none' },
		{ name: 'blocked then additional spend clears to none', previous: 'blocked', entitlement: ChatEntitlement.Free, quotas: { premiumChat: exhausted, additionalUsageEnabled: true }, expected: 'none' },

		// Resumed persists until dismissed
		{ name: 'resumed persists while not blocked', previous: 'resumed', entitlement: ChatEntitlement.Free, quotas: { premiumChat: available }, expected: 'resumed' },
		{ name: 'resumed overridden when blocked again', previous: 'resumed', entitlement: ChatEntitlement.Free, quotas: { premiumChat: exhausted }, expected: 'blocked' },

		// Pooled Business/Enterprise
		{ name: 'business pooled depleted becomes blocked', previous: 'none', entitlement: ChatEntitlement.Business, quotas: { premiumChat: pooledDepleted }, expected: 'blocked' },
		{ name: 'enterprise pooled depleted becomes blocked', previous: 'none', entitlement: ChatEntitlement.Enterprise, quotas: { premiumChat: pooledDepleted }, expected: 'blocked' },
		{ name: 'business pooled depleted with additional spend not blocked', previous: 'none', entitlement: ChatEntitlement.Business, quotas: { premiumChat: pooledDepleted, additionalUsageEnabled: true }, expected: 'none' },
		{ name: 'business reset after blocked becomes resumed', previous: 'blocked', entitlement: ChatEntitlement.Business, quotas: { premiumChat: pooledAvailable }, expected: 'resumed' },

		// Paid individual plans (Pro/Pro+/EDU): tracked via premium chat quota
		{ name: 'pro premium exhausted becomes blocked', previous: 'none', entitlement: ChatEntitlement.Pro, quotas: { premiumChat: exhausted }, expected: 'blocked' },
		{ name: 'pro plus premium exhausted becomes blocked', previous: 'none', entitlement: ChatEntitlement.ProPlus, quotas: { premiumChat: exhausted }, expected: 'blocked' },
		{ name: 'edu premium exhausted becomes blocked', previous: 'none', entitlement: ChatEntitlement.EDU, quotas: { premiumChat: exhausted }, expected: 'blocked' },
		{ name: 'pro reset after blocked becomes resumed', previous: 'blocked', entitlement: ChatEntitlement.Pro, quotas: { premiumChat: available }, expected: 'resumed' },
		{ name: 'pro premium with additional spend not blocked', previous: 'none', entitlement: ChatEntitlement.Pro, quotas: { premiumChat: exhausted, additionalUsageEnabled: true }, expected: 'none' },
		{ name: 'pro no quota data keeps blocked', previous: 'blocked', entitlement: ChatEntitlement.Pro, quotas: {}, expected: 'blocked' },

		// Untracked audience (signed out / unresolved / not entitled): never tracked
		{ name: 'unresolved while blocked clears to none', previous: 'blocked', entitlement: ChatEntitlement.Unresolved, quotas: {}, expected: 'none' },
		{ name: 'unavailable resumed clears to none', previous: 'resumed', entitlement: ChatEntitlement.Unavailable, quotas: {}, expected: 'none' },
	];

	test('state transitions', () => {
		const actual = scenarios.map(s => ({ name: s.name, state: computeQuotaResumeState(s.previous, s.entitlement, s.quotas) }));
		const expected = scenarios.map(s => ({ name: s.name, state: s.expected }));
		assert.deepStrictEqual(actual, expected);
	});
});

suite('ChatStatusBarEntry', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => {
		assert.ok(product.defaultChatAgent);
		stub(product, 'defaultChatAgent').value({
			...product.defaultChatAgent,
			completionsEnablementSetting: 'github.copilot.enable',
		});
	});

	teardown(() => restore());

	function createEntitlement(opts: { quotas?: Quotas; entitlement?: ChatEntitlement; sentiment?: IChatSentiment }) {
		const quotaExceeded = store.add(new Emitter<void>());
		const quotaRemaining = store.add(new Emitter<void>());
		const sentimentChanged = store.add(new Emitter<void>());
		const entitlementChanged = store.add(new Emitter<void>());

		return {
			_serviceBrand: undefined,
			quotas: (opts.quotas ?? {}) as Quotas,
			entitlement: opts.entitlement ?? ChatEntitlement.Free,
			sentiment: (opts.sentiment ?? { completed: true }) as IChatSentiment,
			onDidChangeQuotaExceeded: quotaExceeded.event,
			onDidChangeQuotaRemaining: quotaRemaining.event,
			onDidChangeSentiment: sentimentChanged.event,
			onDidChangeEntitlement: entitlementChanged.event,
			update: () => Promise.resolve(),
			fireQuotaExceeded: () => quotaExceeded.fire(),
			fireQuotaRemaining: () => quotaRemaining.fire(),
			fireSentiment: () => sentimentChanged.fire(),
			fireEntitlement: () => entitlementChanged.fire(),
		};
	}

	function createEntry(opts: { quotas?: Quotas; entitlement?: ChatEntitlement; persisted?: ChatQuotaResumeState; updateTitleBar?: boolean; updateTitleBarChatInProgress?: boolean; inDebugMode?: boolean; inZenMode?: boolean; sentiment?: IChatSentiment; snoozed?: boolean; promo?: boolean; completionsEnablement?: Record<string, boolean>; languageId?: string; entryPoint?: string }) {
		const instantiationService = workbenchInstantiationService({
			contextKeyService: () => new TestContextKeyService(),
		}, store);
		if (opts.completionsEnablement || opts.entryPoint !== undefined) {
			const setting = product.defaultChatAgent?.completionsEnablementSetting;
			assert.ok(setting);
			instantiationService.stub(IConfigurationService, new TestConfigurationService({
				...opts.completionsEnablement ? { [setting]: opts.completionsEnablement } : {},
				...opts.entryPoint !== undefined ? { [ChatConfiguration.CopilotEntryPoint]: opts.entryPoint } : {},
			}));
		}
		if (opts.languageId) {
			instantiationService.stub(IEditorService, {
				activeTextEditorLanguageId: opts.languageId,
				onDidActiveEditorChange: Event.None,
			});
		}
		const svc = createEntitlement(opts);
		const lifecycle = store.add(new TestLifecycleService());
		lifecycle.usePhases = true;
		instantiationService.stub(ILifecycleService, lifecycle);
		const promoChanged = store.add(new Emitter<void>());
		const promo = { showPip: true, ariaLabel: 'Sale', tooltip: { content: 'Sale', commands: [] } };
		const promoQueries: boolean[] = [];
		instantiationService.stubInstance(ChatStatusPromo, {
			onDidChange: promoChanged.event,
			getEntryProps: visible => {
				promoQueries.push(visible);
				return opts.promo && visible ? promo : undefined;
			},
			dispose() { },
		});

		const visibility = store.add(new Emitter<{ id: string; visible: boolean }>());
		const statusbar = {
			current: undefined as IStatusbarEntry | undefined,
			visible: true,
			isEntryVisible: () => statusbar.visible,
			onDidChangeEntryVisibility: visibility.event,
			addEntry(entry: IStatusbarEntry): IStatusbarEntryAccessor {
				statusbar.current = entry;
				return { update: (e: IStatusbarEntry) => { statusbar.current = e; }, dispose: () => { statusbar.current = undefined; } };
			}
		};

		instantiationService.stub(IChatEntitlementService, svc);
		instantiationService.stub(IStatusbarService, statusbar);
		instantiationService.stub(IInlineCompletionsService, {
			_serviceBrand: undefined,
			onDidChangeIsSnoozing: Event.None,
			isSnoozing: () => opts.snoozed ?? false,
			snoozeTimeLeft: 0,
			snooze: () => { },
			cancelSnooze: () => { },
		});
		instantiationService.stub(IChatStatusItemService, {
			_serviceBrand: undefined,
			onDidChange: Event.None,
			getEntries: () => [],
			setOrUpdateEntry: () => { },
			deleteEntry: () => { },
		});
		instantiationService.stub(IMarkdownRendererService, { _serviceBrand: undefined });
		const accountsBadges = new Set<{ readonly description: string }>();
		instantiationService.stub(IActivityService, new class extends mock<IActivityService>() {
			override showAccountsActivity(activity: IActivity): IDisposable {
				const shown = { description: activity.badge.getDescription() };
				accountsBadges.add(shown);
				return toDisposable(() => accountsBadges.delete(shown));
			}
		}());
		// The dashboard's actions run commands that these tests don't register
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
			override executeCommand<R>(): Promise<R | undefined> {
				return Promise.resolve(undefined);
			}
		}());
		const telemetry: { eventName: string; data: unknown }[] = [];
		instantiationService.stub(ITelemetryService, new class extends mock<ITelemetryService>() {
			override publicLog2(eventName: string, data?: unknown): void {
				telemetry.push({ eventName, data });
			}
		}());
		const contextKeyService = instantiationService.get(IContextKeyService);
		UpdateTitleBarContext.bindTo(contextKeyService).set(opts.updateTitleBar ?? false);
		UpdateTitleBarChatInProgressContext.bindTo(contextKeyService).set(opts.updateTitleBarChatInProgress ?? false);
		contextKeyService.createKey<boolean>('inDebugMode', false).set(opts.inDebugMode ?? false);
		InEditorZenModeContext.bindTo(contextKeyService).set(opts.inZenMode ?? false);

		const storageService = instantiationService.get(IStorageService);
		if (opts.persisted) {
			storageService.store(RESUME_STATE_KEY, opts.persisted, StorageScope.PROFILE, StorageTarget.MACHINE);
		}

		const entry = store.add(instantiationService.createInstance(ChatStatusBarEntry));
		return {
			entry,
			svc,
			statusbar,
			storageService,
			lifecycle, promo, promoQueries, promoChanged, visibility, telemetry,
			accountsBadges: () => Array.from(accountsBadges, badge => badge.description),
			updateTitleBarVisible: contextKeyService.contextMatchesRules(UpdateTitleBarEditorVisibleContext),
		};
	}

	function persistedState(storageService: IStorageService): string | undefined {
		return storageService.get(RESUME_STATE_KEY, StorageScope.PROFILE);
	}

	function flushTimers(): Promise<void> {
		return new Promise<void>(resolve => setTimeout(resolve, 0));
	}

	test('keeps the Copilot icon when inline suggestions are disabled globally or for the active language', () => {
		const configurations: Record<string, boolean>[] = [
			{ '*': false },
			{ '*': true, markdown: false },
		];
		const actual = configurations.map(completionsEnablement => {
			const { statusbar } = createEntry({ completionsEnablement, languageId: 'markdown' });
			return { text: statusbar.current?.text, ariaLabel: statusbar.current?.ariaLabel, command: statusbar.current?.command };
		});

		assert.deepStrictEqual(actual, configurations.map(() => ({
			text: '$(copilot)',
			ariaLabel: 'Inline suggestions disabled',
			command: ToggleTooltipCommand,
		})));
	});

	test('leaves the status bar while Copilot\'s plan and usage live in the Accounts panel or the activity bar', () => {
		const signedIn = { entitlement: ChatEntitlement.Pro, quotas: { premiumChat: available } };

		assert.deepStrictEqual({
			statusBar: createEntry({ ...signedIn, entryPoint: 'statusBar' }).statusbar.current?.text,
			unknownValue: createEntry({ ...signedIn, entryPoint: 'somewhereElse' }).statusbar.current?.text,
			accountsPanel: createEntry({ ...signedIn, entryPoint: 'accountsPanel' }).statusbar.current,
			activityBar: createEntry({ ...signedIn, entryPoint: 'activityBar' }).statusbar.current,
			signedOut: createEntry({ entitlement: ChatEntitlement.Unknown, entryPoint: 'accountsPanel' }).statusbar.current,
		}, {
			statusBar: '$(copilot)',
			unknownValue: '$(copilot)',
			accountsPanel: undefined,
			activityBar: undefined,
			signedOut: undefined,
		});
	});

	test('keeps the unavailable icon when Copilot is disabled or untrusted', () => {
		const sentiments: IChatSentiment[] = [
			{ completed: true, disabled: true },
			{ completed: true, untrusted: true },
		];
		const actual = sentiments.map(sentiment => {
			const { statusbar } = createEntry({ sentiment, completionsEnablement: { '*': false }, languageId: 'markdown' });
			return { text: statusbar.current?.text, ariaLabel: statusbar.current?.ariaLabel };
		});

		assert.deepStrictEqual(actual, sentiments.map(() => ({
			text: '$(copilot-unavailable)',
			ariaLabel: 'Copilot disabled',
		})));
	});

	test('defers promo initialization until the workbench is restored', async () => {
		const active = createEntry({ promo: true });
		const disposed = createEntry({ promo: true });
		const before = active.promoQueries.length;
		disposed.entry.dispose();
		active.lifecycle.phase = disposed.lifecycle.phase = LifecyclePhase.Restored;
		await flushTimers();
		assert.deepStrictEqual({
			before, after: active.promoQueries, disposed: disposed.promoQueries, text: active.statusbar.current?.text,
		}, { before: 0, after: [true], disposed: [], text: '$(copilot-dot)' });
	});

	test('normal operational states take precedence over promos without enrolling', async () => {
		const cases: Parameters<typeof createEntry>[0][] = [
			{ entitlement: ChatEntitlement.Unknown },
			{ quotas: { premiumChat: exhausted } },
			{ persisted: 'resumed', quotas: { premiumChat: available } },
			{ sentiment: { completed: true, disabled: true } },
			{ sentiment: { completed: true, untrusted: true } },
			{ sentiment: { completed: true, hidden: true } },
			{ snoozed: true },
		];
		const fixtures = cases.map(options => createEntry({ ...options, promo: true }));
		const before = fixtures.map(f => f.statusbar.current);
		for (const fixture of fixtures) {
			fixture.lifecycle.phase = LifecyclePhase.Restored;
		}
		await flushTimers();
		assert.deepStrictEqual({
			entries: fixtures.map(f => f.statusbar.current),
			queries: fixtures.map(f => f.promoQueries.length),
		}, { entries: before, queries: cases.map(() => 0) });
	});

	test('updates pip properties without replacing its tooltip and restores current quota status', async () => {
		const fixture = createEntry({ promo: true });
		fixture.lifecycle.phase = LifecyclePhase.Restored;
		await flushTimers();
		const tooltip = fixture.statusbar.current?.tooltip;
		fixture.promo.showPip = false;
		fixture.promoChanged.fire();
		const seen = fixture.statusbar.current;
		fixture.svc.quotas = { premiumChat: exhausted };
		fixture.svc.fireQuotaExceeded();
		assert.deepStrictEqual({
			seen: { text: seen?.text, sameTooltip: seen?.tooltip === tooltip },
			blocked: { text: fixture.statusbar.current?.text, label: fixture.statusbar.current?.ariaLabel },
		}, {
			seen: { text: '$(copilot)', sameTooltip: true },
			blocked: { text: '$(copilot-warning) Quota reached', label: 'Quota reached' },
		});
	});

	test('uses status-entry visibility rather than DOM presence', async () => {
		const fixture = createEntry({ promo: true });
		fixture.statusbar.visible = false;
		fixture.lifecycle.phase = LifecyclePhase.Restored;
		await flushTimers();
		fixture.statusbar.visible = true;
		fixture.visibility.fire({ id: 'chat.statusBarEntry', visible: true });
		assert.deepStrictEqual(fixture.promoQueries, [false, true]);
	});

	test('toggles the dashboard while preserving the sign-in command', () => {
		const signedIn = createEntry({ entitlement: ChatEntitlement.Free, quotas: { premiumChat: available } });
		const signedOut = createEntry({ entitlement: ChatEntitlement.Unknown });

		assert.deepStrictEqual({
			signedIn: signedIn.statusbar.current?.command,
			signedOut: signedOut.statusbar.current?.command,
		}, {
			signedIn: ToggleTooltipCommand,
			signedOut: CHAT_SETUP_ACTION_ID,
		});
	});

	test('renders the blocked quota state and persists it', () => {
		const { statusbar, storageService } = createEntry({ entitlement: ChatEntitlement.Free, quotas: { premiumChat: exhausted } });

		assert.strictEqual(statusbar.current?.text, '$(copilot-warning) Quota reached');
		assert.strictEqual(persistedState(storageService), 'blocked');
	});

	test('keeps Sign In visible in the status bar only while Update owns the title bar', () => {
		const withoutUpdate = createEntry({ entitlement: ChatEntitlement.Unknown });
		const withUpdate = createEntry({ entitlement: ChatEntitlement.Unknown, updateTitleBar: true });
		const whileDebugging = createEntry({ entitlement: ChatEntitlement.Unknown, updateTitleBar: true, inDebugMode: true });
		const whileChatInProgress = createEntry({ entitlement: ChatEntitlement.Unknown, updateTitleBar: true, updateTitleBarChatInProgress: true });
		const inZenMode = createEntry({ entitlement: ChatEntitlement.Unknown, updateTitleBar: true, inZenMode: true });
		const defaultStatusText = isWeb ? '$(copilot) Sign In' : '$(copilot)';

		assert.deepStrictEqual({
			text: {
				withoutUpdate: withoutUpdate.statusbar.current?.text,
				withUpdate: withUpdate.statusbar.current?.text,
				whileDebugging: whileDebugging.statusbar.current?.text,
				whileChatInProgress: whileChatInProgress.statusbar.current?.text,
				inZenMode: inZenMode.statusbar.current?.text,
			},
			visibility: {
				withoutUpdate: withoutUpdate.updateTitleBarVisible,
				withUpdate: withUpdate.updateTitleBarVisible,
				whileDebugging: whileDebugging.updateTitleBarVisible,
				whileChatInProgress: whileChatInProgress.updateTitleBarVisible,
				inZenMode: inZenMode.updateTitleBarVisible,
			},
		}, {
			text: {
				withoutUpdate: defaultStatusText,
				withUpdate: '$(copilot) Sign In',
				whileDebugging: defaultStatusText,
				whileChatInProgress: defaultStatusText,
				inZenMode: '$(copilot) Sign In',
			},
			visibility: {
				withoutUpdate: false,
				withUpdate: true,
				whileDebugging: false,
				whileChatInProgress: false,
				inZenMode: false,
			},
		});
	});

	test('transitions to resumed when the limit resets while running', () => {
		const { svc, statusbar, storageService } = createEntry({ entitlement: ChatEntitlement.Free, quotas: { premiumChat: exhausted } });
		assert.strictEqual(persistedState(storageService), 'blocked');

		svc.quotas = { premiumChat: available };
		svc.fireQuotaExceeded();

		assert.strictEqual(statusbar.current?.text, '$(copilot) Copilot Resumed');
		assert.strictEqual(persistedState(storageService), 'resumed');
	});

	test('restores resumed on launch when previously blocked and now reset', async () => {
		const { statusbar, storageService } = createEntry({ entitlement: ChatEntitlement.Free, quotas: { premiumChat: available }, persisted: 'blocked' });

		await flushTimers();

		assert.strictEqual(statusbar.current?.text, '$(copilot) Copilot Resumed');
		assert.strictEqual(persistedState(storageService), 'resumed');
	});

	test('does not surface resumed when unblocked via additional spend', async () => {
		const { statusbar, storageService } = createEntry({ entitlement: ChatEntitlement.Business, quotas: { premiumChat: pooledAvailable, additionalUsageEnabled: true }, persisted: 'blocked' });

		await flushTimers();

		assert.notStrictEqual(statusbar.current?.text, '$(copilot) Copilot Resumed');
		assert.strictEqual(persistedState(storageService), undefined);
	});

	test('clears resumed when the dashboard is opened', async () => {
		const { statusbar, storageService } = createEntry({ entitlement: ChatEntitlement.Free, quotas: { premiumChat: available }, persisted: 'blocked' });
		await flushTimers();
		assert.strictEqual(statusbar.current?.text, '$(copilot) Copilot Resumed');

		// Opening the dashboard happens through the status entry tooltip element factory.
		const tooltip = statusbar.current?.tooltip as { element: (token: CancellationToken) => HTMLElement };
		const cts = new CancellationTokenSource();
		tooltip.element(cts.token);
		await flushTimers();
		cts.dispose(true);

		assert.strictEqual(statusbar.current?.text, '$(copilot)');
		assert.strictEqual(persistedState(storageService), undefined);
	});

	test('tells telemetry when the dashboard opens and which of the plan\'s actions run, to compare with the other entry points', async () => {
		const { statusbar, telemetry } = createEntry({ entitlement: ChatEntitlement.Free, quotas: { premiumChat: available, canUpgradePlan: true } });
		const tooltip = statusbar.current?.tooltip as { element: (token: CancellationToken) => HTMLElement };
		const cts = new CancellationTokenSource();
		const dashboard = tooltip.element(cts.token);
		dashboard.querySelector<HTMLElement>('.header-cta-button:not(.secondary)')?.click();
		await flushTimers();
		cts.dispose(true);

		assert.deepStrictEqual(telemetry.filter(event => event.eventName.startsWith('copilotEntryPoint.')), [
			{ eventName: 'copilotEntryPoint.opened', data: { entryPoint: 'statusBar', trigger: 'command', showsCopilot: true } },
			{ eventName: 'copilotEntryPoint.action', data: { entryPoint: 'statusBar', action: 'upgrade' } },
		]);
	});

	test('badges the Accounts item when Copilot needs a sign in or reached its limit, only while the Accounts panel shows its plan', () => {
		const signIn = 'Sign in to use GitHub Copilot';
		const limit = 'Copilot quota reached';
		const reached = { entitlement: ChatEntitlement.Free, quotas: { premiumChat: exhausted } };

		assert.deepStrictEqual({
			signedOut: createEntry({ entitlement: ChatEntitlement.Unknown, entryPoint: 'accountsPanel' }).accountsBadges(),
			signedOutWhileUpdateOwnsTitleBar: createEntry({ entitlement: ChatEntitlement.Unknown, entryPoint: 'accountsPanel', updateTitleBar: true }).accountsBadges(),
			limitReached: createEntry({ ...reached, entryPoint: 'accountsPanel' }).accountsBadges(),
			available: createEntry({ entitlement: ChatEntitlement.Free, quotas: { premiumChat: available }, entryPoint: 'accountsPanel' }).accountsBadges(),
			aiFeaturesOff: createEntry({ ...reached, entryPoint: 'accountsPanel', sentiment: { completed: true, hidden: true } }).accountsBadges(),
			statusBar: createEntry({ ...reached, entryPoint: 'statusBar' }).accountsBadges(),
			activityBar: createEntry({ ...reached, entryPoint: 'activityBar' }).accountsBadges(),
		}, {
			// The title bar asks to sign in on desktop
			signedOut: isWeb ? [signIn] : [],
			signedOutWhileUpdateOwnsTitleBar: [signIn],
			limitReached: [limit],
			available: [],
			aiFeaturesOff: [],
			statusBar: [],
			activityBar: [],
		});
	});

	test('logs the trigger of the entry point experiment once Copilot shows, unless the setting is set by hand', () => {
		const triggers = (opts: Parameters<typeof createEntry>[0]) => createEntry(opts).telemetry
			.filter(event => event.eventName === 'experimentTrigger')
			.map(event => (event.data as { treatmentName: string }).treatmentName);

		assert.deepStrictEqual({
			shown: triggers({ entitlement: ChatEntitlement.Pro, quotas: { premiumChat: available } }),
			aiFeaturesOff: triggers({ entitlement: ChatEntitlement.Pro, quotas: { premiumChat: available }, sentiment: { completed: true, hidden: true } }),
			setByHand: triggers({ entitlement: ChatEntitlement.Pro, quotas: { premiumChat: available }, entryPoint: 'accountsPanel' }),
		}, {
			shown: [`config.${ChatConfiguration.CopilotEntryPoint}`],
			aiFeaturesOff: [],
			setByHand: [],
		});
	});

	test('forgets that Copilot resumed while its plan and usage live in the Accounts panel', async () => {
		const { statusbar, storageService } = createEntry({ entitlement: ChatEntitlement.Free, quotas: { premiumChat: available }, persisted: 'blocked', entryPoint: 'accountsPanel' });

		await flushTimers();

		assert.deepStrictEqual({ entry: statusbar.current, persisted: persistedState(storageService) }, { entry: undefined, persisted: undefined });
	});

	test('resumed is overridden when the user becomes blocked again', () => {
		const { svc, statusbar, storageService } = createEntry({ entitlement: ChatEntitlement.Free, quotas: { premiumChat: available }, persisted: 'resumed' });
		assert.strictEqual(statusbar.current?.text, '$(copilot) Copilot Resumed');

		svc.quotas = { premiumChat: exhausted };
		svc.fireQuotaExceeded();

		assert.strictEqual(statusbar.current?.text, '$(copilot-warning) Quota reached');
		assert.strictEqual(persistedState(storageService), 'blocked');
	});
});

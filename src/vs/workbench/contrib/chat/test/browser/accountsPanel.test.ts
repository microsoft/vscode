/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { restore, stub } from 'sinon';
import { $ } from '../../../../../base/browser/dom.js';
import { IHoverOptions, IHoverWidget } from '../../../../../base/browser/ui/hover/hover.js';
import { HoverPosition } from '../../../../../base/browser/ui/hover/hoverWidget.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { IAction, Separator, SubmenuAction, toAction } from '../../../../../base/common/actions.js';
import { IDefaultAccount } from '../../../../../base/common/defaultAccount.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IMarkdownString } from '../../../../../base/common/htmlContent.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IInlineCompletionsService } from '../../../../../editor/browser/services/inlineCompletionsService.js';
import { AgentHostCodexAgentEnabledSettingId, CodexPreferAgentHostEditorSettingId } from '../../../../../platform/agentHost/common/agentService.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IMarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import product from '../../../../../platform/product/common/product.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { ACCOUNT_SIGN_OUT_ACTION_ID, AccountSubmenuAction, AccountsPanels, MANAGE_TRUSTED_EXTENSIONS_ACTION_ID, MANAGE_TRUSTED_MCP_SERVERS_ACTION_ID } from '../../../../browser/parts/globalCompositeBar.js';
import { ICodexAccountService, ICodexAccountViewInfo } from '../../../../services/agentHost/browser/codexAccountService.js';
import { ACCOUNTS_AVATAR_SETTING, IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { ChatEntitlement, IChatEntitlementService, IChatSentiment } from '../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchLayoutService, Parts, Position } from '../../../../services/layout/browser/layoutService.js';
import { IStatusbarEntry, IStatusbarEntryAccessor, IStatusbarService } from '../../../../services/statusbar/browser/statusbar.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ChatConfiguration } from '../../common/constants.js';
import { AccountsPanel, AccountsPanelContribution, findShownAccount, getAccountsPanelLines, getAccountsPanelPosition } from '../../browser/chatStatus/accountsPanel.js';
import { getCopilotPlanAction, getCopilotPlanNote } from '../../browser/chatStatus/copilotAccountPanel.js';
import { ChatStatusEntry, IChatStatusItemService } from '../../browser/chatStatus/chatStatusItemService.js';
import { InlineSuggestionsStatusBarEntry } from '../../browser/chatStatus/inlineSuggestionsStatusEntry.js';

type Quotas = IChatEntitlementService['quotas'];

suite('AccountsPanel', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => restore());

	function attach<T extends HTMLElement>(element: T): T {
		mainWindow.document.body.appendChild(element);
		store.add(toDisposable(() => element.remove()));
		return element;
	}

	const action = (id: string, label: string) => toAction({ id, label, run: () => { } });

	/** Today's Accounts menu for someone signed in to GitHub and Microsoft, with every kind of line. */
	function createMenu(githubActions: IAction[] = [action(MANAGE_TRUSTED_EXTENSIONS_ACTION_ID, 'Manage Trusted Extensions'), action(MANAGE_TRUSTED_MCP_SERVERS_ACTION_ID, 'Manage Trusted MCP Servers'), action(ACCOUNT_SIGN_OUT_ACTION_ID, 'Sign Out')]): IAction[] {
		return [
			new AccountSubmenuAction('github', 'eli-w-king', 'eli-w-king (GitHub)', githubActions),
			new AccountSubmenuAction('microsoft', 'eli@contoso.com', 'eli@contoso.com (Microsoft)', [action(MANAGE_TRUSTED_EXTENSIONS_ACTION_ID, 'Manage Trusted Extensions'), action(ACCOUNT_SIGN_OUT_ACTION_ID, 'Sign Out')]),
			new Separator(),
			action('workbench.userDataSync.actions.turnOn', 'Backup and Sync Settings...'),
			new Separator(),
			action('workbench.editSessions.actions.signIn', 'Turn on Cloud Changes...'),
			new Separator(),
			action('workbench.remoteTunnel.actions.turnOn', 'Turn on Remote Tunnel Access...'),
			new Separator(),
			action('github:demo.pr-pinger:signIn', 'Sign in with GitHub to use PR Pinger (1)'),
			new Separator(),
			action('workbench.action.manageAccountPreferencesForExtension', 'Manage Extension Account Preferences...'),
			action('workbench.action.chat.manage', 'Manage Language Model Access...'),
		];
	}

	const github: IDefaultAccount = { authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false }, accountName: 'eli-w-king', sessionId: 'github-session', enterprise: false };

	function createPanel(opts: { entitlement?: ChatEntitlement; quotas?: Quotas; sentiment?: IChatSentiment; anonymous?: boolean; statusBarVisible?: boolean; codexAccount?: ICodexAccountViewInfo; configuration?: Record<string, unknown>; statusEntries?: ChatStatusEntry[]; defaultAccount?: IDefaultAccount } = {}) {
		const quotaChanged = store.add(new Emitter<void>());
		const entitlementService = new class extends mock<IChatEntitlementService>() {
			override quotas: Quotas = opts.quotas ?? {};
			override readonly entitlement = opts.entitlement ?? ChatEntitlement.ProPlus;
			override readonly sentiment = opts.sentiment ?? { completed: true };
			override readonly anonymous = opts.anonymous ?? false;
			override readonly hasByokModels = false;
			override readonly onDidChangeQuotaRemaining = quotaChanged.event;
			override readonly onDidChangeQuotaExceeded = Event.None;
			override readonly onDidChangeEntitlement = Event.None;
			override readonly onDidChangeSentiment = Event.None;
			override update(): Promise<void> {
				return Promise.resolve();
			}
		}();
		const inlineSuggestionsItem = $('div.statusbar-item', undefined, $('a.statusbar-item-label', { tabindex: '-1' }, 'Inline Suggestions'));
		const statusBar = attach($('div', undefined, inlineSuggestionsItem));
		if (opts.statusBarVisible === false) {
			statusBar.style.display = 'none';
		}
		const hovers: IHoverOptions[] = [];
		const managedHovers: HTMLElement[] = [];
		let open: IHoverWidget | undefined;
		const hoverService = new class extends mock<IHoverService>() {
			override showInstantHover(options: IHoverOptions): IHoverWidget {
				hovers.push(options);
				const hover: IHoverWidget = new class extends mock<IHoverWidget>() {
					override dispose(): void {
						if (open === hover) {
							open = undefined;
							options.onDidHide?.();
						}
					}
				}();
				return open = hover;
			}
			override getStickyHover(target: HTMLElement): IHoverWidget | undefined {
				return hovers[hovers.length - 1]?.target === target ? open : undefined;
			}
			override setupDelayedHover(): IDisposable {
				return Disposable.None;
			}
			override setupManagedHover() {
				return { dispose: () => { }, show: () => { }, hide: () => { }, update: () => { } };
			}
			override showDelayedHover(): IHoverWidget | undefined {
				// Keyboard focus on an action shows its name, which these tests don't look at
				return undefined;
			}
			override showManagedHover(target: HTMLElement): void {
				managedHovers.push(target);
			}
			override hideHover(): void {
				open?.dispose();
			}
		}();
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IChatEntitlementService, entitlementService);
		instantiationService.stub(IHoverService, hoverService);
		instantiationService.stub(IWorkbenchLayoutService, new class extends mock<IWorkbenchLayoutService>() {
			override getContainer(targetWindow: Window): HTMLElement;
			override getContainer(targetWindow: Window, part: Parts): HTMLElement | undefined;
			override getContainer(): HTMLElement | undefined {
				return undefined;
			}
			override getSideBarPosition(): Position {
				return Position.LEFT;
			}
		}());
		instantiationService.stub(IInlineCompletionsService, new class extends mock<IInlineCompletionsService>() {
			override readonly onDidChangeIsSnoozing = Event.None;
			override isSnoozing(): boolean {
				return false;
			}
		}());
		instantiationService.stub(IMarkdownRendererService, new class extends mock<IMarkdownRendererService>() {
			override render(markdown: IMarkdownString) {
				return { element: $('span', undefined, markdown.value), dispose: () => { } };
			}
		}());
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ [ChatConfiguration.CopilotEntryPoint]: 'accountsPanel', [ACCOUNTS_AVATAR_SETTING]: false, 'github.copilot.enable': { '*': true }, ...opts.configuration }));
		instantiationService.stub(IDefaultAccountService, new class extends mock<IDefaultAccountService>() {
			override readonly currentDefaultAccount = opts.defaultAccount ?? null;
			override readonly onDidChangeDefaultAccount = Event.None;
		}());
		const contextMenus: IContextMenuDelegate[] = [];
		instantiationService.stub(IContextMenuService, new class extends mock<IContextMenuService>() {
			override showContextMenu(delegate: IContextMenuDelegate): void {
				contextMenus.push(delegate);
			}
		}());
		const telemetry: { eventName: string; data: unknown }[] = [];
		instantiationService.stub(ITelemetryService, new class extends mock<ITelemetryService>() {
			override publicLog2(eventName: string, data?: unknown): void {
				telemetry.push({ eventName, data });
			}
		}());
		instantiationService.stub(IAuthenticationService, new class extends mock<IAuthenticationService>() { }());
		instantiationService.stub(ICodexAccountService, new class extends mock<ICodexAccountService>() {
			override readonly account: ICodexAccountViewInfo = opts.codexAccount ?? { status: 'signedOut' };
			override readonly onDidChangeAccount = Event.None;
		}());
		instantiationService.stub(IStatusbarService, new class extends mock<IStatusbarService>() {
			override addEntry(entry: IStatusbarEntry): IStatusbarEntryAccessor {
				if (entry.content) {
					inlineSuggestionsItem.appendChild(entry.content);
				}
				return { update: () => { }, dispose: () => entry.content?.remove() };
			}
		}());
		instantiationService.stub(IChatStatusItemService, new class extends mock<IChatStatusItemService>() {
			override readonly onDidChange = Event.None;
			override getEntries() {
				return opts.statusEntries ?? [];
			}
		}());
		store.add(instantiationService.createInstance(InlineSuggestionsStatusBarEntry));
		const panel = instantiationService.createInstance(AccountsPanel);
		return {
			entitlementService, quotaChanged, hovers, managedHovers, statusBar, inlineSuggestionsItem, contextMenus, telemetry,
			open: (anchor: HTMLElement, menu: IAction[] = [], fromKeyboard = false) => panel.open(anchor, menu, fromKeyboard),
			content: () => hovers[hovers.length - 1]?.content as HTMLElement,
			close: () => open?.dispose(),
			isOpen: () => !!open,
		};
	}

	test('keeps every line of the Accounts menu in its order: each account with its actions, then the other lines', () => {
		const describe = (showsCopilot: boolean) => {
			const lines = getAccountsPanelLines([
				action('workbench.action.chat.triggerSetupFromAccounts', 'Sign in to use GitHub Copilot...'),
				new Separator(),
				action('codex.signInToChatGPT', 'Sign in to ChatGPT'),
				new Separator(),
				...createMenu(),
			], showsCopilot);
			return {
				accounts: lines.accounts.map(account => `${account.label}: ${account.actions.map(action => action.label).join(', ')}`),
				actions: lines.actions.map(action => action.label),
			};
		};

		const accounts = ['eli-w-king (GitHub): Manage Trusted Extensions, Manage Trusted MCP Servers, Sign Out', 'eli@contoso.com (Microsoft): Manage Trusted Extensions, Sign Out'];
		const actions = ['Backup and Sync Settings...', 'Turn on Cloud Changes...', 'Turn on Remote Tunnel Access...', 'Sign in with GitHub to use PR Pinger (1)', 'Manage Extension Account Preferences...', 'Manage Language Model Access...'];
		assert.deepStrictEqual({ withCopilot: describe(true), withoutCopilot: describe(false) }, {
			withCopilot: { accounts, actions },
			withoutCopilot: { accounts, actions: ['Sign in to use GitHub Copilot...', ...actions] },
		});
	});

	test('finds the account at the top among the menu\'s accounts by its provider and name, also when an older submenu does not tell', () => {
		const { accounts } = getAccountsPanelLines([...createMenu(), new SubmenuAction('activitybar.submenu', 'someone (Other)', [])], true);
		assert.deepStrictEqual({
			github: findShownAccount(accounts, { providerId: 'github', accountName: 'eli-w-king' })?.label,
			microsoft: findShownAccount(accounts, { providerId: 'microsoft', accountName: 'eli@contoso.com' })?.label,
			sameNameOtherProvider: findShownAccount(accounts, { providerId: 'github-enterprise', accountName: 'eli-w-king' })?.label,
			none: findShownAccount(accounts, undefined)?.label,
		}, {
			github: 'eli-w-king (GitHub)',
			microsoft: 'eli@contoso.com (Microsoft)',
			sameNameOtherProvider: undefined,
			none: undefined,
		});
	});

	test('shows each account on a row with its actions in a pill, and every other line in one list, one divider above each part', async () => {
		const home = createPanel({ sentiment: { completed: true, hidden: true } });
		const opened = home.open(attach($('a', { tabindex: '0' })), createMenu());
		const content = home.content();
		const shown = {
			accounts: Array.from(content.querySelectorAll('.accounts-panel-account'), row => ({
				label: row.querySelector('.accounts-panel-account-label')?.textContent,
				pill: row.querySelector('.copilot-account-panel-actions .actions-container')?.getAttribute('aria-label'),
				actions: Array.from(row.querySelectorAll('.action-label'), label => label.getAttribute('aria-label')),
			})),
			list: Array.from(content.querySelectorAll('.accounts-panel-list .action-label'), label => label.classList.contains('separator') ? '---' : label.textContent),
			parts: Array.from(content.children, child => child.className),
		};
		home.close();
		await opened;

		assert.deepStrictEqual(shown, {
			accounts: [
				{ label: 'eli-w-king (GitHub)', pill: 'eli-w-king (GitHub)', actions: ['Manage Trusted Extensions', 'Manage Trusted MCP Servers', 'Sign Out'] },
				{ label: 'eli@contoso.com (Microsoft)', pill: 'eli@contoso.com (Microsoft)', actions: ['Manage Trusted Extensions', 'Sign Out'] },
			],
			list: ['Backup and Sync Settings...', 'Turn on Cloud Changes...', 'Turn on Remote Tunnel Access...', 'Sign in with GitHub to use PR Pinger (1)', 'Manage Extension Account Preferences...', 'Manage Language Model Access...'],
			parts: ['accounts-panel-accounts', 'accounts-panel-list'],
		});
	});

	test('opened from the keyboard, it keeps focus in and starts on its first action, and the arrow keys move through the list, while a click only focuses the Accounts item; screen readers hear a dialog named Accounts', async () => {
		const home = createPanel({ entitlement: ChatEntitlement.Free, quotas: { chat: { percentRemaining: 75, unlimited: false }, canUpgradePlan: true } });
		const anchor = attach($('a', { tabindex: '0', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }));

		const clicked = home.open(anchor, createMenu(), false);
		attach(home.content());
		home.hovers[0]?.onDidShow?.();
		const fromClick = { trapFocus: home.hovers[0]?.trapFocus, focused: mainWindow.document.activeElement === anchor };
		home.close();
		await clicked;

		const opened = home.open(anchor, createMenu(), true);
		const hover = attach($('.monaco-hover', { role: 'tooltip' }));
		const content = hover.appendChild(home.content());
		home.hovers[1]?.onDidShow?.();
		const first = { trapFocus: home.hovers[1]?.trapFocus, focused: mainWindow.document.activeElement?.textContent, expanded: anchor.getAttribute('aria-expanded'), dialog: { role: hover.getAttribute('role'), label: hover.getAttribute('aria-label') } };

		const firstLine = content.querySelector<HTMLElement>('.accounts-panel-list .action-label');
		firstLine?.focus();
		firstLine?.dispatchEvent(new FocusEvent('focus')); // a test window may have no OS focus to fire it
		mainWindow.document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, bubbles: true }));
		const next = mainWindow.document.activeElement?.textContent;
		home.close();
		await opened;

		assert.deepStrictEqual({ fromClick, first, next, expandedAfter: anchor.getAttribute('aria-expanded') }, {
			fromClick: { trapFocus: false, focused: true },
			first: { trapFocus: true, focused: 'Upgrade', expanded: 'true', dialog: { role: 'dialog', label: 'Accounts' } },
			next: 'Turn on Cloud Changes...',
			expandedAfter: 'false',
		});
	});

	test('Copilot\'s section has the plan\'s action, then icon actions in groups, ending with Inline Suggestions, which opens their panel from their item', async () => {
		stub(product, 'defaultChatAgent').value({ ...product.defaultChatAgent, completionsEnablementSetting: 'github.copilot.enable' });
		const describeHeader = (content: HTMLElement) => ({
			planAction: content.querySelector('.copilot-account-panel-plan-action .action-label')?.textContent,
			// The Agents window is not part of every test run
			pill: Array.from(content.querySelectorAll('.copilot-account-panel-identity .copilot-account-panel-actions .action-label'), label => label.classList.contains('separator') ? '|' : label.getAttribute('aria-label')).filter(label => label !== 'Open Agents Window'),
			icon: !!content.querySelector('.copilot-account-panel-actions .drawn-icon > .codicon-keyboard-tab-above'),
		});
		const free = { entitlement: ChatEntitlement.Free, quotas: { chat: { percentRemaining: 75, unlimited: false }, canUpgradePlan: true } };

		const withoutStatusBar = createPanel({ ...free, statusBarVisible: false });
		const openedWithoutStatusBar = withoutStatusBar.open(attach($('a', { tabindex: '0' })));
		const headerWithoutStatusBar = describeHeader(withoutStatusBar.content());
		withoutStatusBar.close();
		await openedWithoutStatusBar;
		withoutStatusBar.statusBar.remove();

		const home = createPanel(free);
		const opened = home.open(attach($('a', { tabindex: '0' })));
		const content = attach(home.content());
		const header = describeHeader(content);
		content.querySelector<HTMLElement>('.copilot-account-panel-actions .action-label.drawn-icon')?.click();
		await opened;

		assert.deepStrictEqual({ header, headerWithoutStatusBar, closed: !home.isOpen(), openedOn: home.managedHovers }, {
			header: { planAction: 'Upgrade', pill: ['Open Chat', '|', 'Manage Subscription', '|', 'Inline Suggestions'], icon: true },
			headerWithoutStatusBar: { planAction: 'Upgrade', pill: ['Open Chat', '|', 'Manage Subscription'], icon: false },
			closed: true,
			openedOn: [home.inlineSuggestionsItem],
		});
	});

	test('keeps focus in the panel when the usage redraws: on Manage Budget while it stays, then on the first action once it goes', async () => {
		const home = createPanel({ quotas: { premiumChat: { percentRemaining: 20, unlimited: false } } });
		const opened = home.open(attach($('a', { tabindex: '0' })), createMenu(), true);
		attach(home.content());
		home.hovers[0]?.onDidShow?.();
		const focused = () => {
			const active = mainWindow.document.activeElement;
			return active?.getAttribute('aria-label') || active?.textContent;
		};

		const first = focused();
		home.entitlementService.quotas = { premiumChat: { percentRemaining: 10, unlimited: false } };
		home.quotaChanged.fire();
		const afterRedraw = focused();
		home.entitlementService.quotas = { premiumChat: { percentRemaining: 90, unlimited: false } };
		home.quotaChanged.fire();
		const afterActionGone = focused();
		home.close();
		await opened;

		assert.deepStrictEqual({ first, afterRedraw, afterActionGone }, {
			first: 'Manage Budget',
			afterRedraw: 'Manage Budget',
			afterActionGone: 'Open Chat',
		});
	});

	test('keeps Copilot\'s other status, such as Monitoring, under its account, while the Chat view shows Session Sync and the index', async () => {
		const home = createPanel({
			statusEntries: [
				{ id: 'copilot.otelStatus', label: 'Monitoring', description: 'Off', detail: undefined, tooltip: undefined },
				{ id: 'copilot.workspaceIndexStatus', label: 'Codebase Semantic Index', description: 'Ready', detail: undefined, tooltip: undefined },
			],
		});
		const opened = home.open(attach($('a', { tabindex: '0' })), createMenu());
		const content = home.content();
		const shown = {
			sections: Array.from(content.children, child => child.className),
			entries: Array.from(content.querySelectorAll('.copilot-account-panel-footer .contributed-section .collapsible-label'), label => label.textContent),
		};
		home.close();
		await opened;

		assert.deepStrictEqual(shown, {
			sections: ['copilot-account-panel-identities', 'copilot-account-panel-footer', 'accounts-panel-accounts', 'accounts-panel-list'],
			entries: ['Monitoring'],
		});
	});

	test('Copilot Free shows its inline suggestions limit the same way as its plan\'s, with the reset date on both', async () => {
		const home = createPanel({
			entitlement: ChatEntitlement.Free,
			quotas: { chat: { percentRemaining: 75, unlimited: false }, completions: { percentRemaining: 75, unlimited: false }, resetDate: '2027-01-01T00:00:00.000Z', resetDateHasTime: true, canUpgradePlan: true },
		});
		const opened = home.open(attach($('a', { tabindex: '0' })));
		const rows = Array.from(home.content().querySelectorAll('.copilot-account-panel-metric-row'), row => Array.from(row.children, child => child.textContent?.startsWith('Resets ') ? 'Resets <date>' : child.textContent));
		home.close();
		await opened;

		assert.deepStrictEqual(rows, [
			['Copilot Free', '25%'],
			['Resets <date>', 'Chat messages used'],
			['Inline suggestions', '25%'],
			['Resets <date>', 'Suggestions used'],
		]);
	});

	test('fills in the usage of the plan when it arrives after the panel opened, with Manage Budget once the limit is near', async () => {
		const home = createPanel();
		const opened = home.open(attach($('a', { tabindex: '0' })));
		const content = home.content();
		const describe = () => ({
			plan: content.querySelector('.copilot-account-panel-plan')?.textContent,
			used: content.querySelector('.copilot-account-panel-usage-value')?.textContent,
			label: content.querySelector('.copilot-account-panel-usage-label')?.textContent,
			action: content.querySelector('.copilot-account-panel-plan-action .action-label')?.textContent,
		});

		const before = describe();
		home.entitlementService.quotas = { premiumChat: { percentRemaining: 20, unlimited: false } };
		home.quotaChanged.fire();
		const after = describe();
		home.close();
		await opened;

		assert.deepStrictEqual({ before, after }, {
			before: { plan: 'Copilot Pro+', used: undefined, label: undefined, action: undefined },
			after: { plan: 'Copilot Pro+', used: '80%', label: 'Premium requests used', action: 'Manage Budget' },
		});
	});

	test('offers Upgrade on Copilot Free and Manage Budget near a plan\'s limit, and adds a line only where a state has no action: who manages it, or why Copilot is paused', () => {
		const exceeded = { premiumChat: { percentRemaining: 0, unlimited: false } };
		const describe = (entitlement: ChatEntitlement, quotas: Quotas) => ({ action: getCopilotPlanAction(entitlement, quotas)?.label, note: getCopilotPlanNote(entitlement, quotas) });

		assert.deepStrictEqual({
			proPlus: describe(ChatEntitlement.ProPlus, { premiumChat: { percentRemaining: 75, unlimited: false }, canUpgradePlan: true }),
			proPlusNearLimit: describe(ChatEntitlement.ProPlus, { premiumChat: { percentRemaining: 20, unlimited: false } }),
			proPlusOutOfCredits: describe(ChatEntitlement.ProPlus, exceeded),
			free: describe(ChatEntitlement.Free, { chat: { percentRemaining: 75, unlimited: false }, canUpgradePlan: true }),
			freeOutOfMessages: describe(ChatEntitlement.Free, { chat: { percentRemaining: 0, unlimited: false }, canUpgradePlan: true }),
			freeOutOfMessagesWithoutUpgrade: describe(ChatEntitlement.Free, { chat: { percentRemaining: 0, unlimited: false } }),
			business: describe(ChatEntitlement.Business, { premiumChat: { percentRemaining: 75, unlimited: false } }),
			businessOutOfCredits: describe(ChatEntitlement.Business, exceeded),
			unknownPlan: describe(ChatEntitlement.Unresolved, { premiumChat: { percentRemaining: 75, unlimited: false } }),
		}, {
			proPlus: { action: undefined, note: undefined },
			proPlusNearLimit: { action: 'Manage Budget', note: undefined },
			proPlusOutOfCredits: { action: 'Manage Budget', note: undefined },
			free: { action: 'Upgrade', note: undefined },
			freeOutOfMessages: { action: 'Upgrade', note: undefined },
			freeOutOfMessagesWithoutUpgrade: { action: undefined, note: 'Copilot is paused until the limit resets.' },
			business: { action: undefined, note: 'Managed by your organization' },
			businessOutOfCredits: { action: undefined, note: 'Copilot is paused until the limit resets. Contact your administrator for more information.' },
			unknownPlan: { action: undefined, note: 'Usage details are not available right now.' },
		});
	});

	test('names no plan while it is not known, for example offline, and offers setting up with its terms when not set up', async () => {
		const offline = createPanel({ entitlement: ChatEntitlement.Unresolved, quotas: { chat: { percentRemaining: 75, unlimited: false } } });
		const openedOffline = offline.open(attach($('a', { tabindex: '0' })));
		const unknown = {
			rows: Array.from(offline.content().querySelectorAll('.copilot-account-panel-metric-row'), row => row.textContent),
			note: offline.content().querySelector('.copilot-account-panel-note')?.textContent,
		};
		offline.close();
		await openedOffline;

		const newUser = createPanel({ entitlement: ChatEntitlement.Unknown, sentiment: {}, anonymous: true });
		const openedNewUser = newUser.open(attach($('a', { tabindex: '0' })));
		const setup = {
			action: newUser.content().querySelector('.copilot-account-panel-sign-in .action-label')?.textContent,
			terms: !!newUser.content().querySelector('.copilot-account-panel-note.terms')?.textContent?.includes('Privacy Statement'),
		};
		newUser.close();
		await openedNewUser;

		assert.deepStrictEqual({ unknown, setup }, {
			unknown: { rows: ['Copilot'], note: 'Usage details are not available right now.' },
			setup: { action: 'Use AI Features', terms: true },
		});
	});

	test('shows a signed-in ChatGPT account in a section of its own, like the Agents window', async () => {
		// Only ChatGPT: AI features hide Copilot's plan, and no one is signed in to GitHub
		const home = createPanel({
			sentiment: { hidden: true },
			configuration: { [AgentHostCodexAgentEnabledSettingId]: true, [CodexPreferAgentHostEditorSettingId]: true },
			codexAccount: {
				status: 'signedIn',
				email: 'eli@example.com',
				planType: 'plus',
				rateLimits: [{ usedPercent: 12, windowDurationMins: 7 * 24 * 60 }, { usedPercent: 40, windowDurationMins: 300 }],
			},
		});
		// Like the Accounts menu, ChatGPT shows only once the accounts it shares with the menu resolve
		const resolving = home.open(attach($('a', { tabindex: '0' })), [action('workbench.action.manageAccountPreferencesForExtension', 'Manage Extension Account Preferences...')]);
		const whileResolving = !!home.content().querySelector('section[aria-label="ChatGPT account"]');
		home.close();
		await resolving;

		const opened = home.open(attach($('a', { tabindex: '0' })), [new SubmenuAction('codex.chatgptAccount', 'eli@example.com (ChatGPT)', [action('codex.signOutOfChatGPT', 'Sign Out')])]);
		const content = home.content();
		const chatGPT = content.querySelector('section[aria-label="ChatGPT account"]');
		const shown = {
			sections: content.querySelectorAll('.copilot-account-panel-account').length,
			name: chatGPT?.querySelector('.copilot-account-panel-name')?.textContent,
			actions: Array.from(chatGPT?.querySelectorAll('.copilot-account-panel-actions .action-label') ?? [], label => label.getAttribute('aria-label')),
			rows: Array.from(chatGPT?.querySelectorAll('.copilot-account-panel-metric-row') ?? [], row => row.textContent),
		};
		home.close();
		await opened;

		assert.deepStrictEqual({ whileResolving, ...shown }, {
			whileResolving: false,
			sections: 1,
			name: 'eli@example.com',
			actions: ['Manage ChatGPT Models', 'Sign Out'],
			rows: ['ChatGPT Plus', '5-hour limit40% used', 'Weekly limit12% used'],
		});
	});

	test('the Accounts item opens the panel only while the entry point is the Accounts panel', () => {
		const configurationService = new TestConfigurationService({ [ChatConfiguration.CopilotEntryPoint]: 'statusBar' });
		const setEntryPoint = (entryPoint: string) => {
			configurationService.setUserConfiguration(ChatConfiguration.CopilotEntryPoint, entryPoint);
			configurationService.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
				override affectsConfiguration(key: string): boolean {
					return key === ChatConfiguration.CopilotEntryPoint;
				}
			}());
		};
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, store);
		instantiationService.stub(IConfigurationService, configurationService);
		store.add(instantiationService.createInstance(AccountsPanelContribution));

		const statusBar = !!AccountsPanels.current;
		setEntryPoint('accountsPanel');
		const accountsPanel = !!AccountsPanels.current;
		setEntryPoint('activityBar');

		assert.deepStrictEqual({ statusBar, accountsPanel, activityBar: !!AccountsPanels.current }, { statusBar: false, accountsPanel: true, activityBar: false });
	});

	test('lists the account at the top once: its row goes, and its name opens its actions in a menu over the panel, which close the panel first', async () => {
		const signOut = stub();
		const home = createPanel({ defaultAccount: github });
		const opened = home.open(attach($('a', { tabindex: '0' })), createMenu([action(MANAGE_TRUSTED_EXTENSIONS_ACTION_ID, 'Manage Trusted Extensions'), toAction({ id: ACCOUNT_SIGN_OUT_ACTION_ID, label: 'Sign Out', run: signOut })]));
		const content = attach(home.content());
		const button = content.querySelector<HTMLElement>('.copilot-account-panel-identity button.copilot-account-panel-account-button');
		const header = {
			name: button?.textContent,
			label: button?.getAttribute('aria-label'),
			popup: button?.getAttribute('aria-haspopup'),
			rows: Array.from(content.querySelectorAll('.accounts-panel-account-label'), label => label.textContent),
		};
		button?.click();
		const expanded = button?.getAttribute('aria-expanded');
		const menu = home.contextMenus[0];
		const hosted = { inPanel: !!menu?.domForShadowRoot && content.contains(menu.domForShadowRoot), asPopover: menu?.hostAsPopover };
		const actions = menu?.getActions().map(action => action.label);
		await menu?.getActions().find(action => action.label === 'Sign Out')?.run();
		menu?.onHide?.(true);
		await opened;

		assert.deepStrictEqual({ header, expanded, hosted, actions, closed: !home.isOpen(), signedOut: signOut.calledOnce, collapsed: button?.getAttribute('aria-expanded') }, {
			header: { name: 'eli-w-king', label: 'Account Actions for eli-w-king', popup: 'menu', rows: ['eli@contoso.com (Microsoft)'] },
			expanded: 'true',
			// Hosted in the panel, the menu shows over it rather than under it
			hosted: { inPanel: true, asPopover: true },
			actions: ['Manage Trusted Extensions', 'Sign Out'],
			closed: true,
			signedOut: true,
			collapsed: 'false',
		});
	});

	test('a Microsoft sign-in shows as its linked GitHub account, whose row goes, while the Microsoft row stays; AI features off and signed out work the same way', async () => {
		const describe = async (opts: Parameters<typeof createPanel>[0]) => {
			const home = createPanel(opts);
			const opened = home.open(attach($('a', { tabindex: '0' })), createMenu());
			const content = home.content();
			const shown = {
				button: content.querySelector('.copilot-account-panel-account-button')?.textContent ?? null,
				rows: Array.from(content.querySelectorAll('.accounts-panel-account-label'), label => label.textContent),
			};
			home.close();
			await opened;
			return shown;
		};
		const microsoft: IDefaultAccount = { authenticationProvider: { id: 'microsoft', name: 'Microsoft', enterprise: false }, accountName: 'eli@contoso.com', sessionId: 'microsoft-session', enterprise: false, linkedGitHubAccount: github };

		assert.deepStrictEqual({
			microsoft: await describe({ defaultAccount: microsoft }),
			aiFeaturesOff: await describe({ defaultAccount: github, sentiment: { completed: true, hidden: true } }),
			signedOut: await describe({ entitlement: ChatEntitlement.Unknown, sentiment: { completed: true } }),
		}, {
			microsoft: { button: 'eli-w-king', rows: ['eli@contoso.com (Microsoft)'] },
			aiFeaturesOff: { button: 'eli-w-king', rows: ['eli@contoso.com (Microsoft)'] },
			signedOut: { button: null, rows: ['eli-w-king (GitHub)', 'eli@contoso.com (Microsoft)'] },
		});
	});

	test('tells telemetry which entry point opened, how, and which actions run from it', async () => {
		const home = createPanel({ entitlement: ChatEntitlement.Free, quotas: { chat: { percentRemaining: 75, unlimited: false }, canUpgradePlan: true } });
		const clicked = home.open(attach($('a', { tabindex: '0' })), createMenu());
		attach(home.content()).querySelector<HTMLElement>('.copilot-account-panel-actions .action-label[aria-label="Open Chat"]')?.click();
		await clicked;

		const opened = home.open(attach($('a', { tabindex: '0' })), createMenu(), true);
		attach(home.content()).querySelector<HTMLElement>('.copilot-account-panel-plan-action .action-label')?.click();
		await opened;

		// While AI features are off, the panel shows only the accounts
		const accountsOnly = createPanel({ defaultAccount: github, sentiment: { completed: true, hidden: true } });
		const openedWithoutCopilot = accountsOnly.open(attach($('a', { tabindex: '0' })), createMenu());
		accountsOnly.close();
		await openedWithoutCopilot;

		assert.deepStrictEqual([...home.telemetry, ...accountsOnly.telemetry].filter(event => event.eventName.startsWith('copilotEntryPoint.')), [
			{ eventName: 'copilotEntryPoint.opened', data: { entryPoint: 'accountsPanel', trigger: 'mouse', showsCopilot: true } },
			{ eventName: 'copilotEntryPoint.action', data: { entryPoint: 'accountsPanel', action: 'openChat' } },
			{ eventName: 'copilotEntryPoint.opened', data: { entryPoint: 'accountsPanel', trigger: 'keyboard', showsCopilot: true } },
			{ eventName: 'copilotEntryPoint.action', data: { entryPoint: 'accountsPanel', action: 'upgrade' } },
			{ eventName: 'copilotEntryPoint.opened', data: { entryPoint: 'accountsPanel', trigger: 'mouse', showsCopilot: false } },
		]);
	});

	test('opens on the side away from the edge of the window', () => {
		const activityBarItem = $('li.action-item');
		const activityBar = attach($('div', undefined, activityBarItem));
		const titleBarItem = attach($('span'));
		let sideBarPosition = Position.LEFT;
		const layoutService = new class extends mock<IWorkbenchLayoutService>() {
			override getContainer(targetWindow: Window): HTMLElement;
			override getContainer(targetWindow: Window, part: Parts): HTMLElement | undefined;
			override getContainer(_targetWindow: Window, part?: Parts): HTMLElement | undefined {
				return part === Parts.ACTIVITYBAR_PART ? activityBar : undefined;
			}
			override getSideBarPosition(): Position {
				return sideBarPosition;
			}
		}();

		const sideBarLeft = getAccountsPanelPosition(activityBarItem, layoutService);
		sideBarPosition = Position.RIGHT;

		assert.deepStrictEqual({
			sideBarLeft,
			sideBarRight: getAccountsPanelPosition(activityBarItem, layoutService),
			titleBar: getAccountsPanelPosition(titleBarItem, layoutService),
		}, {
			sideBarLeft: HoverPosition.RIGHT,
			sideBarRight: HoverPosition.LEFT,
			titleBar: HoverPosition.BELOW,
		});
	});
});

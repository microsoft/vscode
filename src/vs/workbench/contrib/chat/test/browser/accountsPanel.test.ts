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
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IMarkdownString } from '../../../../../base/common/htmlContent.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IInlineCompletionsService } from '../../../../../editor/browser/services/inlineCompletionsService.js';
import { AgentHostCodexAgentEnabledSettingId, CodexPreferAgentHostEditorSettingId } from '../../../../../platform/agentHost/common/agentService.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IMarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import product from '../../../../../platform/product/common/product.js';
import { ACCOUNT_SIGN_OUT_ACTION_ID, ACCOUNT_SUBMENU_ID, AccountsPanels, MANAGE_TRUSTED_EXTENSIONS_ACTION_ID, MANAGE_TRUSTED_MCP_SERVERS_ACTION_ID } from '../../../../browser/parts/globalCompositeBar.js';
import { ICodexAccountService, ICodexAccountViewInfo } from '../../../../services/agentHost/browser/codexAccountService.js';
import { ACCOUNTS_AVATAR_SETTING, IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { ChatEntitlement, IChatEntitlementService, IChatSentiment } from '../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchLayoutService, Parts, Position } from '../../../../services/layout/browser/layoutService.js';
import { IStatusbarEntry, IStatusbarEntryAccessor, IStatusbarService } from '../../../../services/statusbar/browser/statusbar.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ChatConfiguration } from '../../common/constants.js';
import { AccountsPanel, AccountsPanelContribution, getAccountsPanelLines, getAccountsPanelPosition, MANAGE_COPILOT_SUBSCRIPTION_COMMAND_ID } from '../../browser/chatStatus/accountsPanel.js';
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
	function createMenu(): IAction[] {
		return [
			new SubmenuAction(ACCOUNT_SUBMENU_ID, 'eli-w-king (GitHub)', [action(MANAGE_TRUSTED_EXTENSIONS_ACTION_ID, 'Manage Trusted Extensions'), action(MANAGE_TRUSTED_MCP_SERVERS_ACTION_ID, 'Manage Trusted MCP Servers'), action(ACCOUNT_SIGN_OUT_ACTION_ID, 'Sign Out')]),
			new SubmenuAction(ACCOUNT_SUBMENU_ID, 'eli@contoso.com (Microsoft)', [action(MANAGE_TRUSTED_EXTENSIONS_ACTION_ID, 'Manage Trusted Extensions'), action(ACCOUNT_SIGN_OUT_ACTION_ID, 'Sign Out')]),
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

	function createPanel(opts: { entitlement?: ChatEntitlement; quotas?: Quotas; sentiment?: IChatSentiment; anonymous?: boolean; statusBarVisible?: boolean; codexAccount?: ICodexAccountViewInfo; configuration?: Record<string, unknown>; statusEntries?: ChatStatusEntry[] } = {}) {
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
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ [ChatConfiguration.AccountsPanel]: true, [ACCOUNTS_AVATAR_SETTING]: false, 'github.copilot.enable': { '*': true }, ...opts.configuration }));
		instantiationService.stub(IDefaultAccountService, new class extends mock<IDefaultAccountService>() {
			override readonly currentDefaultAccount = null;
			override readonly onDidChangeDefaultAccount = Event.None;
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
			entitlementService, quotaChanged, hovers, managedHovers, statusBar, inlineSuggestionsItem,
			open: (anchor: HTMLElement, menu: IAction[] = [], fromKeyboard = false) => panel.open(anchor, menu, fromKeyboard),
			content: () => hovers[hovers.length - 1]?.content as HTMLElement,
			close: () => open?.dispose(),
			isOpen: () => !!open,
		};
	}

	test('keeps every line of the Accounts menu in its group, with each account and its actions on one line', () => {
		const describe = (showsCopilot: boolean) => getAccountsPanelLines([
			action('workbench.action.chat.triggerSetupFromAccounts', 'Sign in to use GitHub Copilot...'),
			new Separator(),
			action('codex.signInToChatGPT', 'Sign in to ChatGPT'),
			new Separator(),
			...createMenu(),
		], showsCopilot).map(group => group.map(line => line.kind === 'account' ? `${line.label}: ${line.actions.map(action => action.label).join(', ')}` : line.action.label));

		const shared = [
			['eli-w-king (GitHub): Manage Trusted Extensions, Manage Trusted MCP Servers, Sign Out', 'eli@contoso.com (Microsoft): Manage Trusted Extensions, Sign Out'],
			['Backup and Sync Settings...'],
			['Turn on Cloud Changes...'],
			['Turn on Remote Tunnel Access...'],
			['Sign in with GitHub to use PR Pinger (1)'],
			['Manage Extension Account Preferences...', 'Manage Language Model Access...'],
		];
		assert.deepStrictEqual({ withCopilot: describe(true), withoutCopilot: describe(false) }, {
			withCopilot: shared,
			withoutCopilot: [['Sign in to use GitHub Copilot...'], ...shared],
		});
	});

	test('shows each account on a row with its actions in a pill, and every other line in one list with the menu\'s separators', async () => {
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
		};
		home.close();
		await opened;

		assert.deepStrictEqual(shown, {
			accounts: [
				{ label: 'eli-w-king (GitHub)', pill: 'eli-w-king (GitHub)', actions: ['Manage Trusted Extensions', 'Manage Trusted MCP Servers', 'Sign Out'] },
				{ label: 'eli@contoso.com (Microsoft)', pill: 'eli@contoso.com (Microsoft)', actions: ['Manage Trusted Extensions', 'Sign Out'] },
			],
			list: ['Backup and Sync Settings...', '---', 'Turn on Cloud Changes...', '---', 'Turn on Remote Tunnel Access...', '---', 'Sign in with GitHub to use PR Pinger (1)', '---', 'Manage Extension Account Preferences...', 'Manage Language Model Access...'],
		});
	});

	test('opened from the keyboard, it keeps focus in and starts on its first action, and the arrow keys move through the list, while a click leaves focus where it is', async () => {
		const home = createPanel({ entitlement: ChatEntitlement.Free, quotas: { chat: { percentRemaining: 75, unlimited: false }, canUpgradePlan: true } });
		const anchor = attach($('a', { tabindex: '0', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }));

		const clicked = home.open(anchor, createMenu(), false);
		attach(home.content());
		home.hovers[0]?.onDidShow?.();
		const fromClick = { trapFocus: home.hovers[0]?.trapFocus, focused: mainWindow.document.activeElement === anchor };
		home.close();
		await clicked;

		const opened = home.open(anchor, createMenu(), true);
		const content = attach(home.content());
		home.hovers[1]?.onDidShow?.();
		const first = { trapFocus: home.hovers[1]?.trapFocus, focused: mainWindow.document.activeElement?.textContent, expanded: anchor.getAttribute('aria-expanded') };

		const firstLine = content.querySelector<HTMLElement>('.accounts-panel-list .action-label');
		firstLine?.focus();
		firstLine?.dispatchEvent(new FocusEvent('focus')); // a test window may have no OS focus to fire it
		mainWindow.document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, bubbles: true }));
		const next = mainWindow.document.activeElement?.textContent;
		home.close();
		await opened;

		assert.deepStrictEqual({ fromClick, first, next, expandedAfter: anchor.getAttribute('aria-expanded') }, {
			fromClick: { trapFocus: false, focused: true },
			first: { trapFocus: true, focused: 'Upgrade', expanded: 'true' },
			next: 'Turn on Cloud Changes...',
			expandedAfter: 'false',
		});
	});

	test('Copilot\'s section has the plan\'s action, then icon actions in groups, starting with Inline Suggestions, which opens their panel from their item', async () => {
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
			header: { planAction: 'Upgrade', pill: ['Inline Suggestions', '|', 'Open Chat', '|', 'Manage Subscription'], icon: true },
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
			afterActionGone: 'Inline Suggestions',
		});
	});

	test('keeps Copilot\'s other status, such as Monitoring, under its account, while the inline suggestions item shows theirs', async () => {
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
			sections: ['copilot-account-panel-identities', 'copilot-account-panel-footer', 'accounts-panel-lines'],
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

	test('the Accounts item opens the panel, and Manage Copilot Subscription exists, only while the setting is on', () => {
		const configurationService = new TestConfigurationService({ [ChatConfiguration.AccountsPanel]: false });
		const setEnabled = (enabled: boolean) => {
			configurationService.setUserConfiguration(ChatConfiguration.AccountsPanel, enabled);
			configurationService.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
				override affectsConfiguration(key: string): boolean {
					return key === ChatConfiguration.AccountsPanel;
				}
			}());
		};
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, store);
		instantiationService.stub(IConfigurationService, configurationService);
		store.add(instantiationService.createInstance(AccountsPanelContribution));
		const describe = () => ({ panel: !!AccountsPanels.current, command: !!CommandsRegistry.getCommand(MANAGE_COPILOT_SUBSCRIPTION_COMMAND_ID) });

		const off = describe();
		setEnabled(true);
		const on = describe();
		setEnabled(false);

		assert.deepStrictEqual({ off, on, offAgain: describe() }, {
			off: { panel: false, command: false },
			on: { panel: true, command: true },
			offAgain: { panel: false, command: false },
		});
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

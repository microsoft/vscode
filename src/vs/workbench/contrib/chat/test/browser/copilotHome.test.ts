/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { restore, stub } from 'sinon';
import { $ } from '../../../../../base/browser/dom.js';
import { HoverPosition } from '../../../../../base/browser/ui/hover/hoverWidget.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IMarkdownString } from '../../../../../base/common/htmlContent.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IHoverOptions, IHoverWidget } from '../../../../../base/browser/ui/hover/hover.js';
import { IInlineCompletionsService } from '../../../../../editor/browser/services/inlineCompletionsService.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IMarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import product from '../../../../../platform/product/common/product.js';
import { GlobalActivityBarItems } from '../../../../browser/parts/globalCompositeBar.js';
import { ACCOUNTS_AVATAR_SETTING, IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { ChatEntitlement, IChatEntitlementService, IChatSentiment } from '../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchLayoutService, Parts, Position } from '../../../../services/layout/browser/layoutService.js';
import { IStatusbarEntry, IStatusbarEntryAccessor, IStatusbarService } from '../../../../services/statusbar/browser/statusbar.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ChatConfiguration } from '../../common/constants.js';
import { CopilotHomeMode, OPEN_COPILOT_HOME_COMMAND_ID } from '../../browser/chatStatus/chatStatus.js';
import { IChatStatusItemService } from '../../browser/chatStatus/chatStatusItemService.js';
import { COPILOT_HOME_ITEM_ID, CopilotHomeContribution, getCopilotHomeItemState, getCopilotHomePosition, getCopilotState, openCopilotHome } from '../../browser/chatStatus/copilotHome.js';
import { getCopilotPlanAction, getCopilotPlanNote } from '../../browser/chatStatus/copilotAccountPanel.js';
import { InlineSuggestionsStatusBarEntry } from '../../browser/chatStatus/inlineSuggestionsStatusEntry.js';

type Quotas = IChatEntitlementService['quotas'];

suite('CopilotHome', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => restore());

	function attach<T extends HTMLElement>(element: T): T {
		mainWindow.document.body.appendChild(element);
		store.add(toDisposable(() => element.remove()));
		return element;
	}

	function createEntitlementService(sentiment: IChatSentiment, quotas: Quotas = {}, entitlement = ChatEntitlement.Pro): IChatEntitlementService {
		return new class extends mock<IChatEntitlementService>() {
			override readonly sentiment = sentiment;
			override readonly quotas = quotas;
			override readonly entitlement = entitlement;
		}();
	}

	test('Copilot looks paused only when it cannot answer, and never because of inline suggestions', () => {
		const getState = (sentiment: IChatSentiment, quotas: Quotas) => getCopilotState(createEntitlementService(sentiment, quotas));

		assert.deepStrictEqual({
			available: getState({ completed: true }, { premiumChat: { percentRemaining: 80, unlimited: false }, completions: { percentRemaining: 0, unlimited: false } }),
			outOfCredits: getState({ completed: true }, { premiumChat: { percentRemaining: 0, unlimited: false } }),
			additionalBudget: getState({ completed: true }, { premiumChat: { percentRemaining: 0, unlimited: false }, additionalUsageEnabled: true }),
			disabled: getState({ completed: true, disabled: true }, { premiumChat: { percentRemaining: 0, unlimited: false } }),
			untrusted: getState({ completed: true, untrusted: true }, {}),
		}, {
			available: 'available',
			outOfCredits: 'paused',
			additionalBudget: 'available',
			disabled: 'unavailable',
			untrusted: 'unavailable',
		});
	});

	test('the activity bar has Copilot\'s item only while the setting puts it there and AI features are on', () => {
		const getState = (mode: CopilotHomeMode, sentiment: IChatSentiment) => getCopilotHomeItemState(mode, createEntitlementService(sentiment));

		assert.deepStrictEqual({
			off: getState('off', { completed: true }),
			activityBar: getState('activityBar', { completed: true }),
			signedOut: getState('activityBar', {}),
			aiFeaturesOff: getState('activityBar', { completed: true, hidden: true }),
		}, {
			off: undefined,
			activityBar: 'available',
			signedOut: 'available',
			aiFeaturesOff: undefined,
		});
	});

	test('adds and updates Copilot\'s item as the setting and the plan change', () => {
		const sentimentChanged = store.add(new Emitter<void>());
		const quotaChanged = store.add(new Emitter<void>());
		const entitlementService = new class extends mock<IChatEntitlementService>() {
			override sentiment: IChatSentiment = { completed: true };
			override quotas: Quotas = { premiumChat: { percentRemaining: 50, unlimited: false } };
			override readonly entitlement = ChatEntitlement.ProPlus;
			override readonly onDidChangeSentiment = sentimentChanged.event;
			override readonly onDidChangeEntitlement = sentimentChanged.event;
			override readonly onDidChangeQuotaExceeded = quotaChanged.event;
			override readonly onDidChangeQuotaRemaining = quotaChanged.event;
		}();
		const configurationService = new TestConfigurationService({ [ChatConfiguration.CopilotHome]: 'off' });
		const setMode = (mode: CopilotHomeMode) => {
			configurationService.setUserConfiguration(ChatConfiguration.CopilotHome, mode);
			configurationService.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
				override affectsConfiguration(key: string): boolean {
					return key === ChatConfiguration.CopilotHome;
				}
			}());
		};
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, store);
		instantiationService.stub(IChatEntitlementService, entitlementService);
		instantiationService.stub(IConfigurationService, configurationService);
		store.add(instantiationService.createInstance(CopilotHomeContribution));
		const item = () => {
			const current = GlobalActivityBarItems.getItem(COPILOT_HOME_ITEM_ID);
			return current ? { name: current.name, icon: current.icon.id } : undefined;
		};

		const command = () => !!CommandsRegistry.getCommand(OPEN_COPILOT_HOME_COMMAND_ID);
		const off = item();
		const commandWhileOff = command();
		setMode('activityBar');
		const shown = item();
		const commandWhileOn = command();
		entitlementService.quotas = { premiumChat: { percentRemaining: 0, unlimited: false } };
		quotaChanged.fire();
		const paused = item();
		entitlementService.sentiment = { completed: true, hidden: true };
		sentimentChanged.fire();
		const aiFeaturesOff = item();
		entitlementService.sentiment = { completed: true };
		sentimentChanged.fire();
		setMode('off');

		assert.deepStrictEqual({ off, commandWhileOff, shown, commandWhileOn, paused, aiFeaturesOff, offAgain: item(), commandOffAgain: command() }, {
			off: undefined,
			commandWhileOff: false,
			shown: { name: 'Copilot', icon: 'copilot' },
			commandWhileOn: true,
			paused: { name: 'Copilot (Limit Reached)', icon: 'copilot-warning' },
			aiFeaturesOff: undefined,
			offAgain: undefined,
			commandOffAgain: false,
		});
	});

	test('opens on the side away from the edge of the window', () => {
		const activityBarItem = $('li.action-item');
		const statusBarEntry = $('div.statusbar-item');
		const activityBar = attach($('div', undefined, activityBarItem));
		const statusBar = attach($('div', undefined, statusBarEntry));
		const titleBarItem = attach($('span'));
		let sideBarPosition = Position.LEFT;
		const layoutService = new class extends mock<IWorkbenchLayoutService>() {
			override getContainer(targetWindow: Window): HTMLElement;
			override getContainer(targetWindow: Window, part: Parts): HTMLElement | undefined;
			override getContainer(_targetWindow: Window, part?: Parts): HTMLElement | undefined {
				return part === Parts.ACTIVITYBAR_PART ? activityBar : part === Parts.STATUSBAR_PART ? statusBar : undefined;
			}
			override getSideBarPosition(): Position {
				return sideBarPosition;
			}
		}();

		const sideBarLeft = getCopilotHomePosition(activityBarItem, layoutService);
		sideBarPosition = Position.RIGHT;

		assert.deepStrictEqual({
			sideBarLeft,
			sideBarRight: getCopilotHomePosition(activityBarItem, layoutService),
			statusBar: getCopilotHomePosition(statusBarEntry, layoutService),
			titleBar: getCopilotHomePosition(titleBarItem, layoutService),
		}, {
			sideBarLeft: HoverPosition.RIGHT,
			sideBarRight: HoverPosition.LEFT,
			statusBar: HoverPosition.ABOVE,
			titleBar: HoverPosition.BELOW,
		});
	});

	function createHome(opts: { statusBarVisible?: boolean; entitlement?: ChatEntitlement; quotas?: Quotas; sentiment?: IChatSentiment; anonymous?: boolean } = {}) {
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
		const inlineSuggestionsLabel = $('a.statusbar-item-label', { tabindex: '-1' }, 'Inline Suggestions');
		const inlineSuggestionsItem = $('div.statusbar-item', undefined, inlineSuggestionsLabel);
		const statusBar = attach($('div', undefined, inlineSuggestionsItem));
		if (opts.statusBarVisible === false) {
			statusBar.style.display = 'none';
		}
		const workbench = attach($('div'));
		const layoutService = new class extends mock<IWorkbenchLayoutService>() {
			override readonly activeContainer = workbench;
			override readonly activeContainerOffset = { top: 0, quickPickTop: 40 };
			override getContainer(targetWindow: Window): HTMLElement;
			override getContainer(targetWindow: Window, part: Parts): HTMLElement | undefined;
			override getContainer(_targetWindow: Window, part?: Parts): HTMLElement | undefined {
				return part === Parts.STATUSBAR_PART ? statusBar : undefined;
			}
			override getSideBarPosition(): Position {
				return Position.LEFT;
			}
		}();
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
		instantiationService.stub(IWorkbenchLayoutService, layoutService);
		instantiationService.stub(IHoverService, hoverService);
		instantiationService.stub(IChatStatusItemService, new class extends mock<IChatStatusItemService>() {
			override readonly onDidChange = Event.None;
			override getEntries() {
				return [];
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
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ [ChatConfiguration.CopilotHome]: 'activityBar', [ACCOUNTS_AVATAR_SETTING]: false, 'github.copilot.enable': { '*': true } }));
		instantiationService.stub(IDefaultAccountService, new class extends mock<IDefaultAccountService>() {
			override readonly currentDefaultAccount = null;
			override readonly onDidChangeDefaultAccount = Event.None;
		}());
		instantiationService.stub(IAuthenticationService, new class extends mock<IAuthenticationService>() { }());
		instantiationService.stub(IStatusbarService, new class extends mock<IStatusbarService>() {
			override addEntry(entry: IStatusbarEntry): IStatusbarEntryAccessor {
				if (entry.content) {
					inlineSuggestionsItem.appendChild(entry.content);
				}
				return { update: () => { }, dispose: () => entry.content?.remove() };
			}
		}());
		store.add(instantiationService.createInstance(InlineSuggestionsStatusBarEntry));
		return {
			entitlementService, quotaChanged, hovers, managedHovers, statusBar, inlineSuggestionsItem, inlineSuggestionsLabel,
			open: (anchor?: HTMLElement, fromKeyboard?: boolean) => instantiationService.invokeFunction(accessor => openCopilotHome(accessor, anchor, fromKeyboard)),
			close: () => open?.dispose(),
			isOpen: () => !!open,
		};
	}

	test('opens from its item, closes on the next press, and tells screen readers whether it is open', async () => {
		const home = createHome();
		const item = attach($('a', { tabindex: '0', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }));

		const opened = home.open(item);
		const whileOpen = {
			expanded: item.getAttribute('aria-expanded'),
			focused: mainWindow.document.activeElement === item,
			target: home.hovers[0]?.target === item,
		};
		const pressedAgain = await home.open(item);

		assert.deepStrictEqual({ whileOpen, opened: await opened, pressedAgain, hovers: home.hovers.length, afterClose: item.getAttribute('aria-expanded') }, {
			whileOpen: { expanded: 'true', focused: true, target: true },
			opened: true,
			pressedAgain: true,
			hovers: 1,
			afterClose: 'false',
		});
	});

	test('opened from the keyboard, it keeps focus in and starts on its first action, while a click leaves focus where it is', async () => {
		const home = createHome();
		const item = attach($('a', { tabindex: '0', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }));

		// A click on the item, also while it still has focus from the keyboard
		item.focus();
		const clicked = home.open(item, false);
		const fromClick = { trapFocus: home.hovers[0]?.trapFocus };
		home.close();
		await clicked;

		const pressed = home.open(item, true);
		attach(home.hovers[1]?.content as HTMLElement);
		home.hovers[1]?.onDidShow?.();
		const fromItem = { trapFocus: home.hovers[1]?.trapFocus, focused: mainWindow.document.activeElement?.getAttribute('aria-label') };
		home.close();
		await pressed;

		const fromCommandPalette = home.open();
		attach(home.hovers[2]?.content as HTMLElement);
		home.hovers[2]?.onDidShow?.();
		const fromKeyboard = { trapFocus: home.hovers[2]?.trapFocus, focused: mainWindow.document.activeElement?.getAttribute('aria-label') };
		home.close();
		await fromCommandPalette;

		assert.deepStrictEqual({ fromClick, fromItem, fromKeyboard }, {
			fromClick: { trapFocus: false },
			fromItem: { trapFocus: true, focused: 'Inline Suggestions' },
			fromKeyboard: { trapFocus: true, focused: 'Inline Suggestions' },
		});
	});

	test('opens next to the inline suggestions item, or where the Command Palette opens, while its own item is not on screen', async () => {
		const withStatusBar = createHome();
		const opened = withStatusBar.open();
		const nextToInlineSuggestions = {
			target: withStatusBar.hovers[0]?.target === withStatusBar.inlineSuggestionsItem,
			position: withStatusBar.hovers[0]?.position?.hoverPosition,
		};
		withStatusBar.close();
		await opened;
		withStatusBar.statusBar.remove();

		const withoutStatusBar = createHome({ statusBarVisible: false });
		const openedAgain = withoutStatusBar.open();
		const anchor = withoutStatusBar.hovers[0]?.target as HTMLElement;
		const belowTitleBar = { top: anchor.style.top, position: withoutStatusBar.hovers[0]?.position?.hoverPosition, pointer: withoutStatusBar.hovers[0]?.appearance?.showPointer };
		withoutStatusBar.close();
		await openedAgain;

		assert.deepStrictEqual({ nextToInlineSuggestions, belowTitleBar, anchorRemoved: !anchor.isConnected }, {
			nextToInlineSuggestions: { target: true, position: HoverPosition.ABOVE },
			belowTitleBar: { top: '40px', position: HoverPosition.BELOW, pointer: false },
			anchorRemoved: true,
		});
	});

	test('fills in the usage of the plan when it arrives after the panel opened, with Manage Budget once the limit is near', async () => {
		const home = createHome();
		const opened = home.open();
		const content = home.hovers[0]?.content as HTMLElement;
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

	test('keeps focus in the panel when the usage redraws: on Manage Budget while it stays, then on the first action once it goes', async () => {
		const home = createHome({ quotas: { premiumChat: { percentRemaining: 20, unlimited: false } } });
		const opened = home.open(undefined, true);
		attach(home.hovers[0]?.content as HTMLElement);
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

	test('Copilot Free shows its inline suggestions limit the same way as its plan\'s, with the reset date on both', async () => {
		const home = createHome({
			entitlement: ChatEntitlement.Free,
			quotas: { chat: { percentRemaining: 75, unlimited: false }, completions: { percentRemaining: 75, unlimited: false }, resetDate: '2027-01-01T00:00:00.000Z', resetDateHasTime: true, canUpgradePlan: true },
		});
		const opened = home.open();
		const content = home.hovers[0]?.content as HTMLElement;
		const rows = Array.from(content.querySelectorAll('.copilot-account-panel-metric-row'), row => Array.from(row.children, child => child.textContent?.startsWith('Resets ') ? 'Resets <date>' : child.textContent));
		home.close();
		await opened;

		assert.deepStrictEqual(rows, [
			['Copilot Free', '25%'],
			['Resets <date>', 'Chat messages used'],
			['Inline suggestions', '25%'],
			['Resets <date>', 'Suggestions used'],
		]);
	});

	test('the header has the plan\'s action, then icon actions in groups, starting with Inline Suggestions, which opens their panel from their item, also from the keyboard', async () => {
		stub(product, 'defaultChatAgent').value({ ...product.defaultChatAgent, completionsEnablementSetting: 'github.copilot.enable' });
		const describeHeader = (content: HTMLElement) => ({
			planAction: content.querySelector('.copilot-account-panel-plan-action .action-label')?.textContent,
			// The Agents window is not part of every test run
			pill: Array.from(content.querySelectorAll('.copilot-account-panel-actions .action-label'), label => label.classList.contains('separator') ? '|' : label.getAttribute('aria-label')).filter(label => label !== 'Open Agents Window'),
			icon: !!content.querySelector('.copilot-account-panel-actions .drawn-icon > .codicon-keyboard-tab-above'),
		});

		const withoutStatusBar = createHome({ statusBarVisible: false, entitlement: ChatEntitlement.Free, quotas: { chat: { percentRemaining: 75, unlimited: false }, canUpgradePlan: true } });
		const openedWithoutStatusBar = withoutStatusBar.open();
		const headerWithoutStatusBar = describeHeader(withoutStatusBar.hovers[0]?.content as HTMLElement);
		withoutStatusBar.close();
		await openedWithoutStatusBar;
		withoutStatusBar.statusBar.remove();

		const home = createHome({ entitlement: ChatEntitlement.Free, quotas: { chat: { percentRemaining: 75, unlimited: false }, canUpgradePlan: true } });
		const opened = home.open();
		const content = attach(home.hovers[0]?.content as HTMLElement);
		const header = describeHeader(content);
		const button = content.querySelector<HTMLElement>('.copilot-account-panel-actions .action-label.drawn-icon');
		button?.focus();
		button?.dispatchEvent(new FocusEvent('focus')); // a test window may have no OS focus to fire it
		for (const type of ['keydown', 'keyup']) {
			button?.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
		}
		await opened;

		assert.deepStrictEqual({ header, headerWithoutStatusBar, closed: !home.isOpen(), openedOn: home.managedHovers }, {
			header: { planAction: 'Upgrade', pill: ['Inline Suggestions', '|', 'Open Chat', '|', 'Manage Subscription'], icon: true },
			headerWithoutStatusBar: { planAction: 'Upgrade', pill: ['Open Chat', '|', 'Manage Subscription'], icon: false },
			closed: true,
			openedOn: [home.inlineSuggestionsItem],
		});
	});

	test('names no plan while it is not known, for example offline, and says the usage is not available', async () => {
		const home = createHome({ entitlement: ChatEntitlement.Unresolved, quotas: { chat: { percentRemaining: 75, unlimited: false } } });
		const opened = home.open();
		const content = home.hovers[0]?.content as HTMLElement;
		const shown = {
			rows: Array.from(content.querySelectorAll('.copilot-account-panel-metric-row'), row => row.textContent),
			note: content.querySelector('.copilot-account-panel-note')?.textContent,
		};
		home.close();
		await opened;

		assert.deepStrictEqual(shown, { rows: ['Copilot'], note: 'Usage details are not available right now.' });
	});

	test('shows the terms next to setting up without signing in, which skips the dialog that has them', async () => {
		const home = createHome({ entitlement: ChatEntitlement.Unknown, sentiment: {}, anonymous: true });
		const opened = home.open();
		const content = home.hovers[0]?.content as HTMLElement;
		const shown = {
			action: content.querySelector('.copilot-account-panel-sign-in .action-label')?.textContent,
			terms: !!content.querySelector('.copilot-account-panel-note.terms')?.textContent?.includes('Privacy Statement'),
		};
		home.close();
		await opened;

		assert.deepStrictEqual(shown, { action: 'Use AI Features', terms: true });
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
});
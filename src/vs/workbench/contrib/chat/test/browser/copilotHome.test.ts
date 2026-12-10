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
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IMarkdownString } from '../../../../../base/common/htmlContent.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IInlineCompletionsService } from '../../../../../editor/browser/services/inlineCompletionsService.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IMarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import product from '../../../../../platform/product/common/product.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { GlobalActivityBarItems } from '../../../../browser/parts/globalCompositeBar.js';
import { ACCOUNTS_AVATAR_SETTING, IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { ChatEntitlement, IChatEntitlementService, IChatSentiment } from '../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchLayoutService, Parts, Position } from '../../../../services/layout/browser/layoutService.js';
import { IStatusbarEntry, IStatusbarEntryAccessor, IStatusbarService } from '../../../../services/statusbar/browser/statusbar.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ChatConfiguration } from '../../common/constants.js';
import { LEVEL_UP_ENABLED_SETTING_ID } from '../../common/levelUp/levelUpEntryPoints.js';
import { CopilotEntryPoint, getCopilotEntryPoint, OPEN_COPILOT_HOME_COMMAND_ID } from '../../browser/chatStatus/chatStatus.js';
import { IChatStatusItemService } from '../../browser/chatStatus/chatStatusItemService.js';
import { COPILOT_HOME_ITEM_ID, CopilotHomeContribution, getCopilotHomeItemState, getCopilotHomePosition, getCopilotState, MANAGE_COPILOT_SUBSCRIPTION_COMMAND_ID, openCopilotHome } from '../../browser/chatStatus/copilotHome.js';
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

	test('reads the entry point setting, and anything it does not know means the status bar, as today', () => {
		const read = (value: unknown) => getCopilotEntryPoint(new TestConfigurationService({ [ChatConfiguration.CopilotEntryPoint]: value }));
		assert.deepStrictEqual([read('statusBar'), read('accountsPanel'), read('activityBar'), read('somewhereElse'), read(undefined)], ['statusBar', 'accountsPanel', 'activityBar', 'statusBar', 'statusBar']);
	});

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

	test('the activity bar has Copilot\'s item only with the activity bar entry point and while AI features are on', () => {
		const getState = (entryPoint: CopilotEntryPoint, sentiment: IChatSentiment) => getCopilotHomeItemState(entryPoint, createEntitlementService(sentiment));

		assert.deepStrictEqual({
			statusBar: getState('statusBar', { completed: true }),
			accountsPanel: getState('accountsPanel', { completed: true }),
			activityBar: getState('activityBar', { completed: true }),
			signedOut: getState('activityBar', {}),
			aiFeaturesOff: getState('activityBar', { completed: true, hidden: true }),
		}, {
			statusBar: undefined,
			accountsPanel: undefined,
			activityBar: 'available',
			signedOut: 'available',
			aiFeaturesOff: undefined,
		});
	});

	test('adds and updates Copilot\'s item as the entry point and the plan change, with the commands of each entry point', () => {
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
		const configurationService = new TestConfigurationService({ [ChatConfiguration.CopilotEntryPoint]: 'statusBar' });
		const setEntryPoint = (entryPoint: CopilotEntryPoint) => {
			configurationService.setUserConfiguration(ChatConfiguration.CopilotEntryPoint, entryPoint);
			configurationService.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
				override affectsConfiguration(key: string): boolean {
					return key === ChatConfiguration.CopilotEntryPoint;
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
		const commands = () => ({ home: !!CommandsRegistry.getCommand(OPEN_COPILOT_HOME_COMMAND_ID), manage: !!CommandsRegistry.getCommand(MANAGE_COPILOT_SUBSCRIPTION_COMMAND_ID) });

		const statusBar = { item: item(), commands: commands() };
		setEntryPoint('accountsPanel');
		const accountsPanel = { item: item(), commands: commands() };
		setEntryPoint('activityBar');
		const activityBar = { item: item(), commands: commands() };
		entitlementService.quotas = { premiumChat: { percentRemaining: 0, unlimited: false } };
		quotaChanged.fire();
		const paused = item();
		entitlementService.sentiment = { completed: true, hidden: true };
		sentimentChanged.fire();
		const aiFeaturesOff = item();
		entitlementService.sentiment = { completed: true };
		sentimentChanged.fire();
		setEntryPoint('statusBar');

		assert.deepStrictEqual({ statusBar, accountsPanel, activityBar, paused, aiFeaturesOff, statusBarAgain: { item: item(), commands: commands() } }, {
			statusBar: { item: undefined, commands: { home: false, manage: false } },
			accountsPanel: { item: undefined, commands: { home: false, manage: true } },
			activityBar: { item: { name: 'Copilot', icon: 'copilot' }, commands: { home: true, manage: true } },
			paused: { name: 'Copilot (Limit Reached)', icon: 'copilot-warning' },
			aiFeaturesOff: undefined,
			statusBarAgain: { item: undefined, commands: { home: false, manage: false } },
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

	function createHome(opts: { statusBarVisible?: boolean; entitlement?: ChatEntitlement; quotas?: Quotas; sentiment?: IChatSentiment; configuration?: Record<string, unknown> } = {}) {
		const entitlementService = new class extends mock<IChatEntitlementService>() {
			override quotas: Quotas = opts.quotas ?? {};
			override readonly entitlement = opts.entitlement ?? ChatEntitlement.ProPlus;
			override readonly sentiment = opts.sentiment ?? { completed: true };
			override readonly anonymous = false;
			override readonly hasByokModels = false;
			override readonly onDidChangeQuotaRemaining = Event.None;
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
		const telemetry: { eventName: string; data: unknown }[] = [];
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IChatEntitlementService, entitlementService);
		instantiationService.stub(IWorkbenchLayoutService, layoutService);
		instantiationService.stub(IHoverService, hoverService);
		instantiationService.stub(ITelemetryService, new class extends mock<ITelemetryService>() {
			override publicLog2(eventName: string, data?: unknown): void {
				telemetry.push({ eventName, data });
			}
		}());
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
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ [ChatConfiguration.CopilotEntryPoint]: 'activityBar', [ACCOUNTS_AVATAR_SETTING]: false, 'github.copilot.enable': { '*': true }, ...opts.configuration }));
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
			hovers, managedHovers, statusBar, inlineSuggestionsItem, telemetry,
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

	test('opened from the keyboard, it keeps focus in and starts on Open Chat, while a click leaves focus where it is, and telemetry tells which', async () => {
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

		assert.deepStrictEqual({ fromClick, fromItem, fromKeyboard, triggers: home.telemetry.filter(event => event.eventName === 'copilotEntryPoint.opened').map(event => (event.data as { trigger?: string }).trigger) }, {
			fromClick: { trapFocus: false },
			fromItem: { trapFocus: true, focused: 'Open Chat' },
			fromKeyboard: { trapFocus: true, focused: 'Open Chat' },
			triggers: ['mouse', 'keyboard', 'command'],
		});
	});

	test('opened from elsewhere, such as the usage link in the chat, it opens next to its item, leaves focus where it was and returns it there', async () => {
		const home = createHome();
		const item = attach($('a', { tabindex: '0', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }));
		store.add(GlobalActivityBarItems.registerElement(COPILOT_HOME_ITEM_ID, item));
		const link = attach($('button', { type: 'button' }, 'Usage'));
		link.focus();

		const opened = home.open(undefined, false);
		const hover = attach($('.monaco-hover', { role: 'tooltip' }));
		const content = hover.appendChild(home.hovers[0]?.content as HTMLElement);
		home.hovers[0]?.onDidShow?.();
		const whileOpen = {
			target: home.hovers[0]?.target === item,
			trapFocus: home.hovers[0]?.trapFocus,
			focusStayed: mainWindow.document.activeElement === link,
			expanded: item.getAttribute('aria-expanded'),
			dialog: { role: hover.getAttribute('role'), label: hover.getAttribute('aria-label') },
		};
		const action = content.querySelector<HTMLElement>('.copilot-account-panel-actions .action-label');
		action?.focus();
		const focusMoved = mainWindow.document.activeElement === action;
		home.close();
		await opened;

		assert.deepStrictEqual({ whileOpen, focusMoved, focusReturned: mainWindow.document.activeElement === link, opened: home.telemetry.find(event => event.eventName === 'copilotEntryPoint.opened')?.data }, {
			whileOpen: { target: true, trapFocus: false, focusStayed: true, expanded: 'true', dialog: { role: 'dialog', label: 'Copilot' } },
			focusMoved: true,
			focusReturned: true,
			opened: { entryPoint: 'activityBar', trigger: 'mouse', showsCopilot: true },
		});
	});

	test('keeps the row that opens Level Up under the plan while Level Up is enabled, and logs its experiment trigger either way', async () => {
		const describe = async (enabled: boolean) => {
			const home = createHome({ configuration: { [LEVEL_UP_ENABLED_SETTING_ID]: enabled } });
			const opened = home.open(attach($('a', { tabindex: '0' })));
			const content = home.hovers[0]?.content as HTMLElement;
			const shown = {
				row: content.querySelector('.copilot-account-panel-footer .level-up-entry')?.textContent ?? null,
				trigger: home.telemetry.some(event => event.eventName === 'experimentTrigger' && (event.data as { treatmentName: string }).treatmentName === `config.${LEVEL_UP_ENABLED_SETTING_ID}`),
			};
			home.close();
			await opened;
			return shown;
		};

		assert.deepStrictEqual({ enabled: await describe(true), disabled: await describe(false) }, {
			enabled: { row: 'Work Like a Power User', trigger: true },
			disabled: { row: null, trigger: true },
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

	test('the header has the plan\'s action, then icon actions in groups, ending with Inline Suggestions, which opens their panel from their item, also from the keyboard', async () => {
		stub(product, 'defaultChatAgent').value({ ...product.defaultChatAgent, completionsEnablementSetting: 'github.copilot.enable' });
		const describeHeader = (content: HTMLElement) => ({
			planAction: content.querySelector('.copilot-account-panel-plan-action .action-label')?.textContent,
			// The Agents window is not part of every test run
			pill: Array.from(content.querySelectorAll('.copilot-account-panel-actions .action-label'), label => label.classList.contains('separator') ? '|' : label.getAttribute('aria-label')).filter(label => label !== 'Open Agents Window'),
			icon: !!content.querySelector('.copilot-account-panel-actions .drawn-icon > .codicon-keyboard-tab-above'),
			accountButton: !!content.querySelector('.copilot-account-panel-account-button'),
		});
		const free = { entitlement: ChatEntitlement.Free, quotas: { chat: { percentRemaining: 75, unlimited: false }, canUpgradePlan: true } };

		const withoutStatusBar = createHome({ statusBarVisible: false, ...free });
		const openedWithoutStatusBar = withoutStatusBar.open();
		const headerWithoutStatusBar = describeHeader(withoutStatusBar.hovers[0]?.content as HTMLElement);
		withoutStatusBar.close();
		await openedWithoutStatusBar;
		withoutStatusBar.statusBar.remove();

		const home = createHome(free);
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
			header: { planAction: 'Upgrade', pill: ['Open Chat', '|', 'Manage Subscription', '|', 'Inline Suggestions'], icon: true, accountButton: false },
			headerWithoutStatusBar: { planAction: 'Upgrade', pill: ['Open Chat', '|', 'Manage Subscription'], icon: false, accountButton: false },
			closed: true,
			openedOn: [home.inlineSuggestionsItem],
		});
	});
});

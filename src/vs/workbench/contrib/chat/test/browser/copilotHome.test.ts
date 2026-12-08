/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { HoverPosition } from '../../../../../base/browser/ui/hover/hoverWidget.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IHoverOptions, IHoverWidget } from '../../../../../base/browser/ui/hover/hover.js';
import { IInlineCompletionsService } from '../../../../../editor/browser/services/inlineCompletionsService.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IMarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { GlobalActivityBarItems } from '../../../../browser/parts/globalCompositeBar.js';
import { ChatEntitlement, IChatEntitlementService, IChatSentiment } from '../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchLayoutService, Parts, Position } from '../../../../services/layout/browser/layoutService.js';
import { IStatusbarEntry, IStatusbarEntryAccessor, IStatusbarService } from '../../../../services/statusbar/browser/statusbar.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ChatConfiguration } from '../../common/constants.js';
import { CopilotHomeMode, OPEN_COPILOT_HOME_COMMAND_ID } from '../../browser/chatStatus/chatStatus.js';
import { IChatStatusItemService } from '../../browser/chatStatus/chatStatusItemService.js';
import { COPILOT_HOME_ITEM_ID, CopilotHomeContribution, getCopilotHomeItemState, getCopilotHomePosition, getCopilotState, openCopilotHome } from '../../browser/chatStatus/copilotHome.js';
import { InlineSuggestionsStatusBarEntry } from '../../browser/chatStatus/inlineSuggestionsStatusEntry.js';

type Quotas = IChatEntitlementService['quotas'];

suite('CopilotHome', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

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

	function createHome(opts: { statusBarVisible?: boolean } = {}) {
		const quotaChanged = store.add(new Emitter<void>());
		const entitlementService = new class extends mock<IChatEntitlementService>() {
			override quotas: Quotas = {};
			override readonly entitlement = ChatEntitlement.ProPlus;
			override readonly sentiment = { completed: true };
			override readonly anonymous = false;
			override readonly hasByokModels = false;
			override readonly onDidChangeQuotaRemaining = quotaChanged.event;
			override readonly onDidChangeQuotaExceeded = Event.None;
			override readonly onDidChangeEntitlement = Event.None;
			override readonly onDidChangeSentiment = Event.None;
			override update(): Promise<void> {
				return Promise.resolve();
			}
		}();
		const inlineSuggestionsItem = $('a.statusbar-item-label', { tabindex: '-1' }, 'Inline Suggestions');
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
		instantiationService.stub(IMarkdownRendererService, new class extends mock<IMarkdownRendererService>() { }());
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ [ChatConfiguration.CopilotHome]: 'activityBar' }));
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
			entitlementService, quotaChanged, hovers, inlineSuggestionsItem,
			open: (anchor?: HTMLElement) => instantiationService.invokeFunction(accessor => openCopilotHome(accessor, anchor)),
			close: () => open?.dispose(),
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

	test('opens next to the inline suggestions item, or where the Command Palette opens, while its own item is not on screen', async () => {
		const withStatusBar = createHome();
		const opened = withStatusBar.open();
		const nextToInlineSuggestions = {
			target: withStatusBar.hovers[0]?.target === withStatusBar.inlineSuggestionsItem,
			position: withStatusBar.hovers[0]?.position?.hoverPosition,
		};
		withStatusBar.close();
		await opened;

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

	test('fills in the usage of the plan when it arrives after the home opened', async () => {
		const home = createHome();
		const opened = home.open();
		const content = home.hovers[0]?.content as HTMLElement;
		const describe = () => ({
			header: content.querySelector('.header-label')?.textContent,
			description: content.querySelector('.description')?.textContent,
			usage: Array.from(content.querySelectorAll('.quota-indicator .quota-title'), element => element.textContent),
		});

		const before = describe();
		home.entitlementService.quotas = { premiumChat: { percentRemaining: 50, unlimited: false } };
		home.quotaChanged.fire();
		const after = describe();
		home.close();
		await opened;

		assert.deepStrictEqual({ before, after }, {
			before: { header: 'Copilot Pro+', description: 'Usage details are not available right now.', usage: [] },
			after: { header: 'Copilot Pro+', description: undefined, usage: ['Premium requests'] },
		});
	});
});
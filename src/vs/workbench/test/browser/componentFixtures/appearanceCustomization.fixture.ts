/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { Menu } from '../../../../base/browser/ui/menu/menu.js';
import { Action, Separator } from '../../../../base/common/actions.js';
import { Event } from '../../../../base/common/event.js';
import { mock } from '../../../../base/test/common/mock.js';
import { IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../platform/configuration/test/common/testConfigurationService.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { HoverService } from '../../../../platform/hover/browser/hoverService.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IMarkdownRendererService, MarkdownRendererService } from '../../../../platform/markdown/browser/markdownRenderer.js';
import { defaultMenuStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { AppearanceCustomization } from '../../../browser/appearanceCustomization/appearanceCustomization.js';
import { AppearanceCustomizationLayout, AppearanceCustomizationSettings, IAppearanceMenuOptions, mixedAppearanceValue } from '../../../browser/appearanceCustomization/appearanceCustomizationModel.js';
import { APPEARANCE_OTHER_COLORS, APPEARANCE_PRESET_COLORS } from '../../../common/appearanceCustomization/appearanceValue.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, registerFixtureHoverService, registerWorkbenchServices, waitForFixtureCondition } from './fixtureUtils.js';

/** `panel` is the combined flyout with both rows collapsed; the separate layout has no such scene. */
type Scene = 'menu' | 'panel' | 'color' | 'hexEdit' | 'storedOther' | 'icons' | 'emojiSearch' | 'emojiColor' | 'terminal' | 'terminalColor' | 'terminalDefaultColor' | 'mixed';

/** The colors session groups and terminals offer, and those that only name a stored color. */
const colors: Pick<IAppearanceMenuOptions, 'palette' | 'otherColors'> = { palette: APPEARANCE_PRESET_COLORS, otherColors: APPEARANCE_OTHER_COLORS };

function keyDown(element: HTMLElement, key: string, keyCode: number): void {
	element.dispatchEvent(new (dom.getWindow(element).KeyboardEvent)(dom.EventType.KEY_DOWN, { key, keyCode, bubbles: true, cancelable: true }));
}

async function render(ctx: ComponentFixtureContext, scene: Scene, layout: AppearanceCustomizationLayout, focus?: 'selected' | 'other' | 'grid' | 'reset'): Promise<void> {
	const { container, disposableStore, theme } = ctx;
	const combined = layout === 'combined';
	const terminal = scene === 'terminal' || scene === 'terminalColor' || scene === 'terminalDefaultColor' || scene === 'mixed';
	container.style.padding = '16px';
	container.style.width = combined ? '740px' : '620px';
	container.style.height = scene === 'menu' || scene === 'mixed' || scene === 'panel' ? '220px' : scene === 'terminalColor' || scene === 'terminalDefaultColor' ? '320px' : '520px';
	const services = createEditorServices(disposableStore, {
		colorTheme: theme,
		additionalServices: registration => {
			registerWorkbenchServices(registration);
			registration.defineInstance(IConfigurationService, new TestConfigurationService({ [AppearanceCustomizationSettings.LAYOUT]: layout }));
			registration.defineInstance(ILayoutService, new class extends mock<ILayoutService>() {
				override readonly mainContainer = container;
				override readonly activeContainer = container;
				override readonly onDidLayoutContainer = Event.None;
				override getContainer() { return container; }
			}());
			registration.defineInstance(IAccessibleViewService, new class extends mock<IAccessibleViewService>() {
				override getOpenAriaHint() { return null; }
			}());
			registration.defineInstance(IHostService, new class extends mock<IHostService>() { }());
			registration.define(IHoverService, HoverService);
			registration.define(IMarkdownRendererService, MarkdownRendererService);
		},
	});
	const finishHoverConstruction = services.invokeFunction(accessor => registerFixtureHoverService(container, accessor.get(IHoverService), disposableStore));
	const emoji = scene === 'emojiColor';
	const options: IAppearanceMenuOptions = {
		anchor: container,
		focusTarget: container,
		targetLabel: terminal ? 'PowerShell' : 'Builds',
		targetCount: scene === 'mixed' ? 3 : undefined,
		name: { value: terminal ? 'PowerShell' : 'Builds', state: 'editable', emptyValue: terminal ? '' : 'New Group' },
		appearance: {
			icon: emoji ? '\u{1f680}' : scene === 'mixed' ? mixedAppearanceValue : scene === 'menu' || scene === 'panel' || scene === 'icons' ? 'beaker' : terminal ? 'terminal' : undefined,
			// Normal ANSI colors aren't presets, but a stored one stays current
			color: scene === 'mixed' ? mixedAppearanceValue : scene === 'color' || scene === 'hexEdit' ? '#60a5fa' : scene === 'storedOther' ? 'terminal.ansiCyan' : scene === 'terminalColor' ? 'terminal.ansiBrightCyan' : scene === 'menu' || scene === 'panel' || emoji ? 'terminal.ansiBrightGreen' : undefined,
		},
		capabilities: { name: !terminal, customColor: !terminal, emoji: !terminal },
		...colors,
		apply: patch => container.dataset.lastPatch = JSON.stringify(patch),
		reset: () => container.dataset.reset = 'all',
		resetProperty: property => container.dataset.reset = property,
		onClose: summary => container.dataset.summary = JSON.stringify(summary),
	};
	const menuHost = dom.append(container, dom.$('.context-view.monaco-menu-container'));
	menuHost.style.width = 'max-content';
	let menu: Menu;
	try {
		const customization = disposableStore.add(services.createInstance(AppearanceCustomization));
		// Change Color and Change Icon, or one Appearance item
		const appearanceActions = customization.createMenuActions(() => options).map(action => disposableStore.add(action));
		menu = disposableStore.add(new Menu(menuHost, [
			disposableStore.add(new Action('rename', terminal ? 'Rename...' : 'Rename Group...')),
			new Separator(),
			...appearanceActions,
			new Separator(),
			disposableStore.add(new Action('delete', terminal ? 'Kill Terminal' : 'Delete Group')),
		], {}, defaultMenuStyles));
	} finally {
		finishHoverConstruction();
	}
	await container.ownerDocument.fonts.load('16px codicon');
	await container.ownerDocument.fonts.ready;
	const iconPanel = scene === 'icons' || scene === 'emojiSearch' || scene === 'terminal';
	// Rename (0), a separator (1), then Change Color (2) and Change Icon (3), or Appearance (2)
	if (scene !== 'menu' && scene !== 'mixed') {
		menu.trigger(iconPanel && !combined ? 3 : 2);
	} else {
		menu.focus(2);
	}
	if (combined && scene !== 'menu' && scene !== 'panel') {
		// More expands the custom color or the icon search below the rows
		const row = container.querySelector<HTMLElement>(iconPanel ? '.appearance-icon-presets' : '.appearance-swatches')!;
		row.querySelector<HTMLElement>('.appearance-more')!.click();
	}
	if (scene === 'hexEdit') {
		// Enter on the hex color edits it, with the current value selected
		keyDown(container.querySelector<HTMLElement>('.appearance-hex-header')!, 'Enter', 13);
	}
	if (scene === 'emojiSearch') {
		// One emoji typed or pasted in the search is offered first in the grid
		const input = container.querySelector<HTMLInputElement>('.icon-select-input-container input')!;
		input.focus();
		input.value = '\u{1f680}';
		input.dispatchEvent(new (dom.getWindow(input).Event)('input', { bubbles: true }));
	}
	await waitForFixtureCondition(() => {
		const panel = container.querySelector<HTMLElement>('.appearance-panel');
		const grid = container.querySelector<HTMLElement>('.icon-select-icons-container');
		// The panel's Reset to Default row is also a menu item; count only the context menu's rows
		const menuItems = [...container.querySelectorAll('.action-menu-item')].filter(item => !item.closest('.appearance-panel'));
		return menuItems.length === (combined ? 3 : 4)
			&& (scene === 'menu' || scene === 'mixed' || (iconPanel && !combined) || container.querySelectorAll('.appearance-swatches .appearance-swatch').length === 8)
			&& (!combined || scene === 'menu' || container.querySelectorAll('.appearance-icon-presets .appearance-icon-preset').length === 8)
			&& (scene === 'menu' || scene === 'mixed' || !!panel?.getClientRects().length)
			&& (!iconPanel || (grid?.clientHeight ?? 0) > 0)
			&& (scene !== 'hexEdit' || !!container.querySelector('.appearance-color-editor.editing'))
			&& (scene !== 'emojiSearch' || !!grid?.querySelector('.icon-select-text'));
	}, 'Appearance customization menu did not finish rendering');
	if (focus === 'reset') {
		const reset = container.querySelector<HTMLButtonElement>('.appearance-menu-row')!;
		ctx.focus(reset);
		reset.click();
		if (!reset.matches(':focus-visible') || reset.getAttribute('aria-disabled') !== 'true' || container.dataset.reset !== 'color') {
			throw new Error('Reset to Default did not retain focus after clearing the color');
		}
	} else if (focus === 'grid') {
		const input = container.querySelector<HTMLInputElement>('.icon-select-input-container input')!;
		ctx.focus(input);
		keyDown(input, 'ArrowDown', 40);
		const grid = container.querySelector<HTMLElement>('.icon-select-icons-container')!;
		if (!grid.matches(':focus-visible') || !grid.querySelector('.icon-container.focused:not(.current)')) {
			throw new Error('Appearance grid did not receive focus independently of its current icon');
		}
	} else if (focus) {
		const row = container.querySelector<HTMLElement>('.appearance-swatches')!;
		const selected = row.querySelector<HTMLElement>('[aria-checked="true"]')!;
		ctx.focus(selected);
		if (focus === 'other') {
			keyDown(selected, 'ArrowRight', 39);
		}
		const focused = row.ownerDocument.activeElement;
		if (!(focused instanceof dom.getWindow(row).HTMLElement)
			|| !row.contains(focused)
			|| !focused.matches(':focus-visible')
			|| (focused === selected) !== (focus === 'selected')) {
			throw new Error('Appearance selection/focus scene did not reach its named state');
		}
	}
}

function fixture(scene: Scene, layout: AppearanceCustomizationLayout = 'separate', focus?: 'selected' | 'other' | 'grid') {
	return defineComponentFixture({
		themes: ['light'],
		additionalThemes: ['darkModern', 'darkHighContrast', 'lightHighContrast'],
		render: ctx => render(ctx, scene, layout, focus),
	});
}

export default defineThemedFixtureGroup({ path: 'appearanceCustomization/' }, {
	// Change Color and Change Icon, each opening its own flyout
	Menu: fixture('menu'),
	MenuMixed: fixture('mixed'),
	ColorPanel: fixture('color'),
	HexEditColorPanel: fixture('hexEdit'),
	StoredOtherColorPanel: fixture('storedOther'),
	IconPanel: fixture('icons'),
	TypedEmojiSearch: fixture('emojiSearch'),
	EmojiColorPanel: fixture('emojiColor'),
	TerminalIconPanel: fixture('terminal'),
	TerminalColorPanel: fixture('terminalColor'),
	TerminalDefaultColorPanel: fixture('terminalDefaultColor'),
	TerminalResetFocused: defineComponentFixture({
		themes: ['dark'],
		additionalThemes: ['light2026', 'darkHighContrast', 'lightHighContrast'],
		render: ctx => render(ctx, 'terminalColor', 'separate', 'reset'),
	}),
	// One Appearance item, whose flyout has a color row and an icon row, each with More below them
	CombinedMenu: fixture('menu', 'combined'),
	CombinedPanel: fixture('panel', 'combined'),
	CombinedNarrowFocused: defineComponentFixture({
		themes: ['dark'],
		additionalThemes: ['light2026', 'darkHighContrast', 'lightHighContrast'],
		render: async ctx => {
			await render(ctx, 'panel', 'combined');
			const panel = ctx.container.querySelector<HTMLElement>('.appearance-panel')!;
			panel.style.maxWidth = '260px';
			const first = panel.querySelector<HTMLElement>('.appearance-swatches .appearance-choice')!;
			const more = panel.querySelector<HTMLElement>('.appearance-swatches .appearance-more')!;
			ctx.focus(first);
			keyDown(first, 'End', 35);
			await waitForFixtureCondition(() => {
				const panelBounds = panel.getBoundingClientRect();
				const bounds = more.getBoundingClientRect();
				return more.matches(':focus-visible') && panel.scrollLeft > 0 && bounds.left >= panelBounds.left && bounds.right <= panelBounds.right;
			}, 'The narrow Appearance panel did not reveal its focused More Colors button');
		},
	}),
	CombinedSelectedAndFocused: fixture('panel', 'combined', 'selected'),
	CombinedSelectedBesideFocus: fixture('panel', 'combined', 'other'),
	CombinedMoreColors: fixture('color', 'combined'),
	CombinedShortMoreColors: defineComponentFixture({
		themes: ['dark'],
		additionalThemes: ['light2026', 'darkHighContrast', 'lightHighContrast'],
		render: async ctx => {
			await render(ctx, 'color', 'combined');
			ctx.container.style.height = '300px';
			const panel = ctx.container.querySelector<HTMLElement>('.appearance-panel')!;
			const picker = panel.querySelector<HTMLElement>('.colorpicker-body')!;
			panel.style.maxHeight = '180px';
			panel.scrollTop = panel.scrollHeight;
			await waitForFixtureCondition(() => {
				const bottom = panel.getBoundingClientRect().top + panel.clientTop + panel.clientHeight;
				return panel.scrollTop > 0 && picker.getBoundingClientRect().bottom <= bottom + 1;
			}, 'The short Appearance panel did not reveal the complete color picker');
		},
	}),
	CombinedHexEdit: fixture('hexEdit', 'combined'),
	CombinedMoreIcons: fixture('icons', 'combined'),
	CombinedIconGridFocus: fixture('icons', 'combined', 'grid'),
	CombinedTypedEmojiSearch: fixture('emojiSearch', 'combined'),
	CombinedTerminalMoreIcons: fixture('terminal', 'combined'),
});

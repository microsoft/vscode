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
import { IAppearanceMenuOptions, mixedAppearanceValue } from '../../../browser/appearanceCustomization/appearanceCustomizationModel.js';
import { APPEARANCE_OTHER_COLORS, APPEARANCE_PRESET_COLORS } from '../../../common/appearanceCustomization/appearanceValue.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, registerFixtureHoverService, registerWorkbenchServices, waitForFixtureCondition } from './fixtureUtils.js';

/** `panel` is the Appearance flyout with both rows collapsed. */
type Scene = 'menu' | 'panel' | 'color' | 'hexEdit' | 'storedOther' | 'icons' | 'emojiSearch' | 'emojiColor' | 'terminal' | 'terminalColor' | 'terminalDefaultColor' | 'mixed';

/** The colors session groups and terminals offer, and those that only name a stored color. */
const colors: Pick<IAppearanceMenuOptions, 'palette' | 'otherColors'> = { palette: APPEARANCE_PRESET_COLORS, otherColors: APPEARANCE_OTHER_COLORS };

function keyDown(element: HTMLElement, key: string, keyCode: number): void {
	element.dispatchEvent(new (dom.getWindow(element).KeyboardEvent)(dom.EventType.KEY_DOWN, { key, keyCode, bubbles: true, cancelable: true }));
}

async function render(ctx: ComponentFixtureContext, scene: Scene, focus?: 'selected' | 'other' | 'grid' | 'reset'): Promise<void> {
	const { container, disposableStore, theme } = ctx;
	const terminal = scene === 'terminal' || scene === 'terminalColor' || scene === 'terminalDefaultColor' || scene === 'mixed';
	container.style.padding = '16px';
	container.style.width = '740px';
	container.style.height = scene === 'menu' || scene === 'mixed' || scene === 'panel' ? '220px' : scene === 'terminalColor' || scene === 'terminalDefaultColor' ? '320px' : '520px';
	const services = createEditorServices(disposableStore, {
		colorTheme: theme,
		additionalServices: registration => {
			registerWorkbenchServices(registration);
			registration.defineInstance(IConfigurationService, new TestConfigurationService());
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
		// One Appearance item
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
	// Rename (0), a separator (1), then Appearance (2)
	if (scene !== 'menu' && scene !== 'mixed') {
		menu.trigger(2);
	} else {
		menu.focus(2);
	}
	if (scene !== 'menu' && scene !== 'mixed' && scene !== 'panel' && scene !== 'storedOther' && scene !== 'emojiColor' && scene !== 'terminalColor' && scene !== 'terminalDefaultColor') {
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
		const menuItems = [...container.querySelectorAll('.action-menu-item')].filter(item => !item.closest('.appearance-panel'));
		return menuItems.length === 3
			&& (scene === 'menu' || scene === 'mixed' || container.querySelectorAll('.appearance-swatches .appearance-swatch').length === 8)
			&& (scene === 'menu' || scene === 'mixed' || container.querySelectorAll('.appearance-icon-presets .appearance-icon-preset').length === 8)
			&& (scene === 'menu' || scene === 'mixed' || !!panel?.getClientRects().length)
			&& (!iconPanel || (grid?.clientHeight ?? 0) > 0)
			&& (scene !== 'hexEdit' || !!container.querySelector('.appearance-color-editor.editing'))
			&& (scene !== 'emojiSearch' || !!grid?.querySelector('.icon-select-text'));
	}, 'Appearance customization menu did not finish rendering');
	if (focus === 'reset') {
		const reset = container.querySelector<HTMLButtonElement>('.appearance-swatches .appearance-reset')!;
		ctx.focus(reset);
		reset.click();
		if (!reset.matches(':focus-visible') || container.dataset.reset !== 'color') {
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

function fixture(scene: Scene, focus?: 'selected' | 'other' | 'grid') {
	return defineComponentFixture({
		themes: ['light'],
		additionalThemes: ['darkModern', 'darkHighContrast', 'lightHighContrast'],
		render: ctx => render(ctx, scene, focus),
	});
}

export default defineThemedFixtureGroup({ path: 'appearanceCustomization/' }, {
	// One Appearance item, whose flyout has a color row and an icon row, each with More below them
	CombinedMenu: fixture('menu'),
	CombinedMenuMixed: fixture('mixed'),
	CombinedPanel: fixture('panel'),
	CombinedStoredOtherColor: fixture('storedOther'),
	CombinedEmojiColor: fixture('emojiColor'),
	CombinedTerminalColor: fixture('terminalColor'),
	CombinedTerminalDefaultColor: fixture('terminalDefaultColor'),
	CombinedTerminalResetFocused: defineComponentFixture({
		themes: ['dark'],
		additionalThemes: ['light2026', 'darkHighContrast', 'lightHighContrast'],
		render: ctx => render(ctx, 'terminalColor', 'reset'),
	}),
	CombinedNarrowFocused: defineComponentFixture({
		themes: ['dark'],
		additionalThemes: ['light2026', 'darkHighContrast', 'lightHighContrast'],
		render: async ctx => {
			await render(ctx, 'panel');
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
	CombinedSelectedAndFocused: fixture('panel', 'selected'),
	CombinedSelectedBesideFocus: fixture('panel', 'other'),
	CombinedMoreColors: fixture('color'),
	CombinedShortMoreColors: defineComponentFixture({
		themes: ['dark'],
		additionalThemes: ['light2026', 'darkHighContrast', 'lightHighContrast'],
		render: async ctx => {
			await render(ctx, 'color');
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
	CombinedHexEdit: fixture('hexEdit'),
	CombinedMoreIcons: fixture('icons'),
	CombinedIconGridFocus: fixture('icons', 'grid'),
	CombinedTypedEmojiSearch: fixture('emojiSearch'),
	CombinedTerminalMoreIcons: fixture('terminal'),
});

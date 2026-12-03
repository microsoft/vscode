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
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { HoverService } from '../../../../platform/hover/browser/hoverService.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IMarkdownRendererService, MarkdownRendererService } from '../../../../platform/markdown/browser/markdownRenderer.js';
import { defaultMenuStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { AppearanceCustomization } from '../../../browser/appearanceCustomization/appearanceCustomization.js';
import { IAppearanceMenuOptions, mixedAppearanceValue } from '../../../browser/appearanceCustomization/appearanceCustomizationModel.js';
import { ansiColorIdentifiers } from '../../../contrib/terminal/common/terminalColorRegistry.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, registerFixtureHoverService, registerWorkbenchServices, waitForFixtureCondition } from './fixtureUtils.js';

type Scene = 'menu' | 'color' | 'storedBright' | 'icons' | 'emojiSearch' | 'emojiColor' | 'terminal' | 'terminalColor' | 'terminalDefaultColor' | 'mixed';

async function render(ctx: ComponentFixtureContext, scene: Scene): Promise<void> {
	const { container, disposableStore, theme } = ctx;
	const terminal = scene === 'terminal' || scene === 'terminalColor' || scene === 'terminalDefaultColor' || scene === 'mixed';
	container.style.padding = '16px';
	container.style.width = '620px';
	container.style.height = scene === 'menu' || scene === 'mixed' ? '220px' : scene === 'terminalColor' || scene === 'terminalDefaultColor' ? '320px' : '520px';
	const services = createEditorServices(disposableStore, {
		colorTheme: theme,
		additionalServices: registration => {
			registerWorkbenchServices(registration);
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
			icon: emoji ? '\u{1f680}' : scene === 'mixed' ? mixedAppearanceValue : scene === 'menu' || scene === 'icons' ? 'beaker' : terminal ? 'terminal' : undefined,
			// Bright ANSI colors are no longer offered, but a stored one stays current
			color: scene === 'mixed' ? mixedAppearanceValue : scene === 'color' ? '#60a5fa' : scene === 'terminalColor' || scene === 'storedBright' ? 'terminal.ansiBrightCyan' : scene === 'menu' || emoji ? 'terminal.ansiGreen' : undefined,
		},
		capabilities: { name: !terminal, customColor: !terminal, emoji: !terminal },
		palette: ansiColorIdentifiers.map(id => ({ id, label: id.replace('terminal.ansi', '').replace('Bright', 'Bright ') })),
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
		const [icon, color] = customization.createMenuActions(() => options).map(action => disposableStore.add(action));
		menu = disposableStore.add(new Menu(menuHost, [
			disposableStore.add(new Action('rename', terminal ? 'Rename...' : 'Rename Group...')),
			new Separator(),
			color,
			icon,
			new Separator(),
			disposableStore.add(new Action('delete', terminal ? 'Kill Terminal' : 'Delete Group')),
		], {}, defaultMenuStyles));
	} finally {
		finishHoverConstruction();
	}
	await container.ownerDocument.fonts.load('16px codicon');
	await container.ownerDocument.fonts.ready;
	const iconPanel = scene === 'icons' || scene === 'emojiSearch' || scene === 'terminal';
	if (scene !== 'menu' && scene !== 'mixed') {
		menu.trigger(iconPanel ? 2 : 3);
	} else {
		menu.focus(2);
	}
	if (scene === 'emojiSearch') {
		// One emoji typed or pasted in the search is offered first in the grid
		const input = container.querySelector<HTMLInputElement>('.icon-select-input-container input')!;
		input.value = '\u{1f680}';
		input.dispatchEvent(new (dom.getWindow(input).Event)('input', { bubbles: true }));
	}
	await waitForFixtureCondition(() => {
		const panel = container.querySelector<HTMLElement>('.appearance-panel');
		const grid = container.querySelector<HTMLElement>('.icon-select-icons-container');
		return container.querySelectorAll('.action-menu-item').length === 4
			&& (scene === 'menu' || scene === 'mixed' || container.querySelectorAll('.appearance-swatches .appearance-swatch').length === 8 || iconPanel)
			&& (scene === 'menu' || scene === 'mixed' || !!panel?.getClientRects().length)
			&& (!iconPanel || (grid?.clientHeight ?? 0) > 0)
			&& (scene !== 'emojiSearch' || !!grid?.querySelector('.icon-select-text'));
	}, 'Appearance customization menu did not finish rendering');
}

function fixture(scene: Scene) {
	return defineComponentFixture({
		themes: ['light'],
		additionalThemes: ['darkModern', 'darkHighContrast', 'lightHighContrast'],
		render: ctx => render(ctx, scene),
	});
}

export default defineThemedFixtureGroup({ path: 'appearanceCustomization/' }, {
	Menu: fixture('menu'),
	MenuMixed: fixture('mixed'),
	ColorPanel: fixture('color'),
	StoredBrightColorPanel: fixture('storedBright'),
	IconPanel: fixture('icons'),
	TypedEmojiSearch: fixture('emojiSearch'),
	EmojiColorPanel: fixture('emojiColor'),
	TerminalIconPanel: fixture('terminal'),
	TerminalColorPanel: fixture('terminalColor'),
	TerminalDefaultColorPanel: fixture('terminalDefaultColor'),
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Event } from '../../../../base/common/event.js';
import { mock } from '../../../../base/test/common/mock.js';
import { IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../platform/configuration/test/common/testConfigurationService.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { HoverService } from '../../../../platform/hover/browser/hoverService.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IMarkdownRendererService, MarkdownRendererService } from '../../../../platform/markdown/browser/markdownRenderer.js';
import { IAppearanceCustomizationOptions, mixedAppearanceValue } from '../../../browser/appearanceCustomization/appearanceCustomizationModel.js';
import { AppearanceEditor, AppearanceEditorInput } from '../../../browser/appearanceCustomization/appearanceEditor.js';
import { APPEARANCE_OTHER_COLORS, APPEARANCE_PRESET_COLORS } from '../../../common/appearanceCustomization/appearanceValue.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, registerFixtureHoverService, registerWorkbenchServices, waitForFixtureCondition } from './fixtureUtils.js';

type Scene = 'group' | 'color' | 'hexEdit' | 'storedOther' | 'icons' | 'emojiSearch' | 'emojiColor' | 'terminal' | 'terminalColor' | 'terminalDefaultColor' | 'mixed';
type Focus = 'selected' | 'other' | 'grid' | 'reset';

function keyDown(element: HTMLElement, key: string, keyCode: number): void {
	element.dispatchEvent(new (dom.getWindow(element).KeyboardEvent)(dom.EventType.KEY_DOWN, { key, keyCode, bubbles: true, cancelable: true }));
}

async function render(ctx: ComponentFixtureContext, scene: Scene, focus?: Focus, short = false): Promise<void> {
	const { container, disposableStore, theme } = ctx;
	const terminal = scene === 'terminal' || scene === 'terminalColor' || scene === 'terminalDefaultColor' || scene === 'mixed';
	container.style.width = '396px';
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
	const options: IAppearanceCustomizationOptions = {
		anchor: container,
		focusTarget: container,
		targetLabel: terminal ? 'PowerShell' : 'Builds',
		targetCount: scene === 'mixed' ? 3 : undefined,
		name: { value: terminal ? 'PowerShell' : 'Builds', state: scene === 'mixed' ? 'mixed' : 'editable', emptyValue: terminal ? '' : 'New Group' },
		appearance: {
			icon: emoji ? '\u{1f680}' : scene === 'mixed' ? mixedAppearanceValue : scene === 'group' || scene === 'icons' ? 'beaker' : terminal ? 'terminal' : undefined,
			color: scene === 'mixed' ? mixedAppearanceValue : scene === 'color' || scene === 'hexEdit' ? '#60a5fa' : scene === 'storedOther' ? 'terminal.ansiCyan' : scene === 'terminalColor' ? 'terminal.ansiBrightCyan' : scene === 'group' || emoji ? 'terminal.ansiBrightGreen' : undefined,
		},
		capabilities: { name: true, customColor: !terminal, emoji: !terminal },
		palette: APPEARANCE_PRESET_COLORS,
		otherColors: APPEARANCE_OTHER_COLORS,
		apply: () => { },
		reset: () => { },
		onClose: summary => container.dataset.summary = JSON.stringify(summary),
	};
	const group = new class extends mock<IEditorGroup>() {
		override async closeEditor() { editor.clearInput(); return true; }
	}();
	const editor = disposableStore.add(services.createInstance(AppearanceEditor, group));
	const input = disposableStore.add(new AppearanceEditorInput({
		title: terminal ? 'Edit Terminal Tab' : 'Edit Group',
		namePlaceholder: terminal ? 'Terminal name' : 'Group name',
		nameAriaLabel: terminal ? 'Terminal Name' : 'Group Name',
		defaultIcon: terminal ? Codicon.terminal : Codicon.folder,
		appearance: options,
		save: async state => { container.dataset.saved = JSON.stringify(state); },
	}));
	try {
		editor.create(container);
		await editor.setInput(input, undefined, {}, CancellationToken.None);
	} finally {
		finishHoverConstruction();
	}
	await container.ownerDocument.fonts.load('16px codicon');
	await container.ownerDocument.fonts.ready;
	const iconPanel = scene === 'icons' || scene === 'emojiSearch' || scene === 'terminal';
	const colorPanel = scene === 'color' || scene === 'hexEdit';
	if (iconPanel || colorPanel) {
		container.querySelector<HTMLElement>(`${iconPanel ? '.appearance-icon-presets' : '.appearance-swatches'} .appearance-more`)!.click();
	}
	if (scene === 'hexEdit') {
		keyDown(container.querySelector<HTMLElement>('.appearance-hex-header')!, 'Enter', 13);
	}
	if (scene === 'emojiSearch') {
		const search = container.querySelector<HTMLInputElement>('.icon-select-input-container input')!;
		search.value = '\u{1f680}';
		search.dispatchEvent(new (dom.getWindow(search).Event)('input', { bubbles: true }));
	}
	const size = editor.preferredContentSize!;
	const height = short ? 240 : size.height;
	container.style.width = `${size.width}px`;
	container.style.height = `${height}px`;
	editor.layout(new dom.Dimension(size.width, height));
	await waitForFixtureCondition(() => {
		const panel = container.querySelector<HTMLElement>('.appearance-panel');
		const grid = container.querySelector<HTMLElement>('.icon-select-icons-container');
		return !!panel?.getClientRects().length
			&& container.querySelectorAll('.appearance-swatches .appearance-swatch').length === 8
			&& container.querySelectorAll('.appearance-icon-presets .appearance-icon-preset').length === 8
			&& container.querySelectorAll('.appearance-editor-footer .monaco-button').length === 3
			&& (!iconPanel || (grid?.clientHeight ?? 0) > 0)
			&& (scene !== 'hexEdit' || !!container.querySelector('.appearance-color-editor.editing'))
			&& (scene !== 'emojiSearch' || !!grid?.querySelector('.icon-select-text'));
	}, 'Appearance editor did not finish rendering');
	if (short) {
		const content = container.querySelector<HTMLElement>('.appearance-editor-content')!;
		content.scrollTop = content.scrollHeight;
		content.dispatchEvent(new (dom.getWindow(content).Event)('scroll'));
		await waitForFixtureCondition(() => {
			const picker = container.querySelector<HTMLElement>('.colorpicker-body')!;
			return content.scrollTop > 0 && picker.getBoundingClientRect().bottom <= content.getBoundingClientRect().bottom + 1;
		}, 'The short Appearance editor did not reveal its color picker');
	}
	if (focus === 'reset') {
		const reset = [...container.querySelectorAll<HTMLElement>('.appearance-editor-footer .monaco-button')].find(button => button.textContent === 'Reset to Default')!;
		ctx.focus(reset);
		reset.click();
		const name = container.querySelector<HTMLInputElement>('.appearance-editor-name-field input')!;
		if (!name.matches(':focus-visible') || !reset.classList.contains('disabled')) {
			throw new Error('Reset to Default did not clear the appearance and return focus to the name');
		}
	} else if (focus === 'grid') {
		const search = container.querySelector<HTMLInputElement>('.icon-select-input-container input')!;
		ctx.focus(search);
		keyDown(search, 'ArrowDown', 40);
		const grid = container.querySelector<HTMLElement>('.icon-select-icons-container')!;
		if (!grid.matches(':focus-visible') || !grid.querySelector('.icon-container.focused.current')) {
			throw new Error('The appearance grid did not select its focused draft icon');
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
			|| focused.getAttribute('aria-checked') !== 'true'
			|| (focused === selected) !== (focus === 'selected')) {
			throw new Error('The appearance draft did not select its focused color');
		}
	}
}

function fixture(scene: Scene, focus?: Focus) {
	return defineComponentFixture({
		themes: ['light'],
		additionalThemes: ['darkModern', 'darkHighContrast', 'lightHighContrast'],
		render: ctx => render(ctx, scene, focus),
	});
}

export default defineThemedFixtureGroup({ path: 'appearanceCustomization/' }, {
	EditGroup: fixture('group'),
	EditTabsMixed: fixture('mixed'),
	StoredOtherColor: fixture('storedOther'),
	EmojiColor: fixture('emojiColor'),
	TerminalColor: fixture('terminalColor'),
	TerminalDefaultColor: fixture('terminalDefaultColor'),
	TerminalResetToDefault: defineComponentFixture({
		themes: ['dark'],
		additionalThemes: ['light2026', 'darkHighContrast', 'lightHighContrast'],
		render: ctx => render(ctx, 'terminalColor', 'reset'),
	}),
	SelectedColorFocused: fixture('group', 'selected'),
	KeyboardSelectsColor: fixture('group', 'other'),
	MoreColors: fixture('color'),
	ShortMoreColors: defineComponentFixture({
		themes: ['dark'],
		additionalThemes: ['light2026', 'darkHighContrast', 'lightHighContrast'],
		render: ctx => render(ctx, 'color', undefined, true),
	}),
	HexEdit: fixture('hexEdit'),
	MoreIcons: fixture('icons'),
	IconGridFocus: fixture('icons', 'grid'),
	TypedEmojiSearch: fixture('emojiSearch'),
	TerminalMoreIcons: fixture('terminal'),
});

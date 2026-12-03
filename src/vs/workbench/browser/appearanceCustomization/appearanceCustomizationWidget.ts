/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../base/browser/keyboardEvent.js';
import { PixelRatio } from '../../../base/browser/pixelRatio.js';
import { status } from '../../../base/browser/ui/aria/aria.js';
import { HoverStyle } from '../../../base/browser/ui/hover/hover.js';
import { IconSelectBox } from '../../../base/browser/ui/icons/iconSelectBox.js';
import { InputBox, MessageType } from '../../../base/browser/ui/inputbox/inputBox.js';
import { IMenuContent, IMenuContentDelegate } from '../../../base/browser/ui/menu/menu.js';
import { Color } from '../../../base/common/color.js';
import { KeyCode } from '../../../base/common/keyCodes.js';
import { Disposable, DisposableStore } from '../../../base/common/lifecycle.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { ColorPickerModel } from '../../../editor/contrib/colorPicker/browser/colorPickerModel.js';
import { ColorPickerWidgetType } from '../../../editor/contrib/colorPicker/browser/colorPickerParticipantUtils.js';
import { ColorPickerWidget } from '../../../editor/contrib/colorPicker/browser/colorPickerWidget.js';
import { localize } from '../../../nls.js';
import { AccessibleViewType } from '../../../platform/accessibility/browser/accessibleView.js';
import { IHoverService } from '../../../platform/hover/browser/hover.js';
import { defaultInputBoxStyles } from '../../../platform/theme/browser/defaultStyles.js';
import { asCssVariable } from '../../../platform/theme/common/colorRegistry.js';
import { getIconRegistry } from '../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { getAppearanceIconKind, normalizeHexColor, toSingleEmoji } from '../../common/appearanceCustomization/appearanceValue.js';
import { getPickableIcons } from '../../services/userDataProfile/browser/iconPicker.js';
import { AppearanceCustomizationModel, AppearanceCustomizationProperty, mixedAppearanceValue } from './appearanceCustomizationModel.js';
import './appearanceCustomization.css';

export interface IAppearanceCustomizationDelegate {
	showAccessibleView(type: AccessibleViewType): void;
	readonly accessibilityHint?: string;
	/** The operating system emoji picker, offered in the icon search of panels that support emoji. */
	readonly emojiPicker?: IAppearanceEmojiPicker;
}

export interface IAppearanceEmojiPicker {
	/** The keyboard shortcut that opens the picker, as a keybinding label. */
	readonly shortcut: string;
}

interface IAppearanceServices {
	readonly hoverService: IHoverService;
	readonly themeService: IThemeService;
}

/** Size of an icon option and of a color swatch. */
const iconSize = 24;
/** The normal ANSI colors offered as swatches above the color picker. */
const swatchCount = 8;

/** What a detail panel needs to show again as it was, for example after the accessible view closes it. */
export interface IAppearancePanelState {
	/** Index of the focused control among the panel's focusable controls, or -1. */
	readonly focusIndex: number;
	readonly search?: string;
	/** Index of the active option in the filtered icon grid. */
	readonly activeIcon?: number;
	/** Hex text that differs from the applied color. */
	readonly hexDraft?: string;
	/** Index of the swatch that is the tab stop of the theme colors. */
	readonly swatch?: number;
}
/** Height of six rows of the icon grid. */
const iconGridHeight = iconSize * 6;
/** {@link IconSelectBox.layout} reserves this height for its search field. */
const iconSearchHeight = 40;

class AppearanceIconSelectBox extends IconSelectBox {
	get searchBox(): InputBox {
		if (!this.inputBox) {
			throw new Error('Icon search input is not initialized');
		}
		return this.inputBox;
	}

	override layout(dimension: dom.Dimension): void {
		super.layout(dimension);
		// The select box sizes its grid; its outer element follows the content so only the grid scrolls,
		// including when a search or a new current icon lays it out again
		this.domNode.style.height = '';
	}
}

function createChoice(container: HTMLElement, label: string, className: string, role: string, services: IAppearanceServices, store: DisposableStore, groupId: string): HTMLButtonElement {
	const element = dom.append(container, dom.$<HTMLButtonElement>(`button.appearance-choice.${className}`, { type: 'button', role, tabindex: '-1', 'aria-label': label }));
	store.add(services.hoverService.setupDelayedHover(element, { content: label, style: HoverStyle.Pointer }, { groupId }));
	return element;
}

function createMenuRow(container: HTMLElement, label: string): HTMLButtonElement {
	const actionItem = dom.append(container, dom.$('.action-item'));
	const element = dom.append(actionItem, dom.$<HTMLButtonElement>('button.action-menu-item.appearance-menu-row', { type: 'button' }));
	dom.append(element, dom.$('span.action-label', undefined, label));
	return element;
}

/** Disables a footer row the way the menu disables its own items, so it reuses the menu's disabled styling. */
function setMenuRowEnabled(row: HTMLElement, enabled: boolean): void {
	row.setAttribute('aria-disabled', `${!enabled}`);
	row.tabIndex = enabled ? 0 : -1;
	row.parentElement?.classList.toggle('disabled', !enabled);
}

function appendInk(element: HTMLElement, colorId: string): void {
	const ink = dom.append(element, dom.$('span.appearance-swatch-ink', { 'aria-hidden': 'true' }));
	ink.style.backgroundColor = asCssVariable(colorId);
}

function isDisabled(element: HTMLElement): boolean {
	return element.getAttribute('aria-disabled') === 'true';
}

function handleAccessibilityKeys(e: KeyboardEvent, delegate: IAppearanceCustomizationDelegate): void {
	const event = new StandardKeyboardEvent(e);
	if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (event.keyCode === KeyCode.F1 || event.keyCode === KeyCode.F2)) {
		dom.EventHelper.stop(e, true);
		delegate.showAccessibleView(event.keyCode === KeyCode.F1 ? AccessibleViewType.Help : AccessibleViewType.View);
	}
}

function describe(element: HTMLElement, description: string | undefined): void {
	if (description) {
		element.setAttribute('aria-description', description);
	} else {
		element.removeAttribute('aria-description');
	}
}

abstract class AppearancePanel extends Disposable implements IMenuContent {
	readonly domNode: HTMLElement;
	protected readonly id = generateUuid();
	protected readonly groupId = generateUuid();
	protected readonly resetRow: HTMLButtonElement;
	protected readonly footer: HTMLElement;
	protected readonly footerActionsContainer: HTMLElement;
	private restoredFocus: number | undefined;

	constructor(
		readonly property: AppearanceCustomizationProperty,
		container: HTMLElement,
		label: string,
		protected readonly model: AppearanceCustomizationModel,
		protected readonly delegate: IAppearanceCustomizationDelegate,
		protected readonly menu: IMenuContentDelegate,
		protected readonly services: IAppearanceServices,
	) {
		super();
		this.domNode = dom.append(container, dom.$(`.appearance-panel.appearance-${property}-panel`, { role: 'dialog', 'aria-label': label, tabindex: '-1' }));
		this.domNode.dataset.appearanceProperty = property;
		if (delegate.accessibilityHint) {
			this.domNode.setAttribute('aria-description', delegate.accessibilityHint);
		}
		this.footer = dom.$('.appearance-footer');
		dom.append(this.footer, dom.$('.appearance-separator', { role: 'separator' }));
		const footerMenu = dom.append(this.footer, dom.$('.monaco-menu.appearance-footer-menu'));
		const actions = dom.append(footerMenu, dom.$('.monaco-action-bar.vertical.appearance-footer-actions'));
		this.footerActionsContainer = dom.append(actions, dom.$('.actions-container'));
		// Mark the focused row's item as the menu marks its own, so the menu's selection border paints it in high contrast
		for (const [type, focused] of [[dom.EventType.FOCUS_IN, true], [dom.EventType.FOCUS_OUT, false]] as const) {
			this._register(dom.addDisposableListener(this.footerActionsContainer, type, e => {
				if (dom.isHTMLElement(e.target) && e.target.classList.contains('appearance-menu-row')) {
					e.target.parentElement?.classList.toggle('focused', focused);
				}
			}));
		}
		this.resetRow = createMenuRow(this.footerActionsContainer, localize('resetToDefault', "Reset to Default"));
		this._register(dom.addDisposableListener(this.resetRow, dom.EventType.CLICK, e => {
			if (!isDisabled(this.resetRow)) {
				model.interact(e);
				model.resetProperty(property);
			}
		}));
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.KEY_DOWN, e => this.onKeyDown(e)));
		this._register(model.onDidChange(() => this.update()));
		this._register(services.themeService.onDidColorThemeChange(() => this.update()));
	}

	protected onKeyDown(e: KeyboardEvent): void {
		handleAccessibilityKeys(e, this.delegate);
		if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) {
			return;
		}
		if (e.key === 'Tab') {
			const focusable = this.getFocusable();
			const index = focusable.indexOf(dom.getActiveElement() as HTMLElement);
			if (focusable.length && (e.shiftKey ? index <= 0 : index === focusable.length - 1)) {
				dom.EventHelper.stop(e, true);
				focusable[e.shiftKey ? focusable.length - 1 : 0].focus();
			}
		} else if (e.key === 'ArrowLeft' && !e.shiftKey && e.target === this.resetRow) {
			// Like a submenu, Left returns to the item of the first menu that opened the panel
			dom.EventHelper.stop(e, true);
			this.menu.close();
		}
	}

	/** Moves focus to the focusable control {@link offset} places from {@link from}, wrapping around. */
	protected focusSibling(from: HTMLElement, offset: 1 | -1): void {
		const focusable = this.getFocusable();
		if (focusable.length) {
			const index = focusable.indexOf(from);
			focusable[(index + offset + focusable.length) % focusable.length].focus();
		}
	}

	private getFocusable(): HTMLElement[] {
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- the panel owns this subtree, including focusables created by the reused icon picker
		return Array.from(this.domNode.querySelectorAll<HTMLElement>('button, input, [tabindex="0"]')).filter(element =>
			element.tabIndex >= 0 && !(element as HTMLButtonElement).disabled && !isDisabled(element) && element.getClientRects().length > 0);
	}

	/** Captures the focused control and unapplied input, so the panel can be shown again as it was. */
	saveState(): IAppearancePanelState {
		return { ...this.saveControls(), focusIndex: this.getFocusable().indexOf(dom.getActiveElement() as HTMLElement) };
	}

	/** Restores {@link saveState}; the next {@link focus} returns to the saved control. */
	restoreState(state: IAppearancePanelState): void {
		this.restoreControls(state);
		this.restoredFocus = state.focusIndex;
	}

	protected saveControls(): Omit<IAppearancePanelState, 'focusIndex'> {
		return {};
	}

	protected restoreControls(_state: IAppearancePanelState): void { }

	/** Focuses the control saved by {@link saveState}, once. */
	protected focusRestored(): boolean {
		const index = this.restoredFocus;
		this.restoredFocus = undefined;
		const target = index === undefined ? undefined : this.getFocusable()[index];
		target?.focus();
		return !!target;
	}

	protected updateReset(disabled: boolean): void {
		setMenuRowEnabled(this.resetRow, !disabled);
	}

	protected createValidation(input: InputBox, name: string): (message: string | undefined) => void {
		const error = dom.append(input.element.parentElement!, dom.$('.appearance-validation', { id: `${this.id}-${name}-error` }));
		error.hidden = true;
		input.inputElement.setAttribute('aria-describedby', error.id);
		let previous: string | undefined;
		return message => {
			error.hidden = !message;
			error.textContent = message ?? '';
			if (message) {
				input.inputElement.setAttribute('aria-invalid', 'true');
				input.showMessage({ type: MessageType.ERROR, content: message });
				if (message !== previous) {
					status(message);
				}
			} else {
				input.inputElement.removeAttribute('aria-invalid');
				input.hideMessage();
			}
			previous = message;
		};
	}

	/** Reports changes outside an IME composition. */
	protected listenToInput(input: InputBox, onChange: () => void): void {
		let composing = false;
		// Partial input method text is not judged until the composition ends
		this._register(dom.addDisposableListener(input.inputElement, 'compositionstart', () => { composing = true; }));
		this._register(dom.addDisposableListener(input.inputElement, 'compositionend', () => {
			composing = false;
			onChange();
		}));
		this._register(input.onDidChange(() => {
			if (!composing) {
				onChange();
			}
		}));
	}

	abstract focus(selectFirst?: boolean): void;
	abstract layout(): void;
	protected abstract update(): void;

	retainOnWindowBlur(): boolean {
		return false;
	}

	override dispose(): void {
		super.dispose();
		this.domNode.remove();
	}
}

/**
 * The color choices: the eight normal ANSI colors as swatches, then the editor color picker with an editable hex
 * value when custom colors are supported, then Reset to Default.
 */
export class AppearanceColorPanel extends AppearancePanel {
	private readonly swatchGroup: HTMLElement;
	private readonly swatches: HTMLButtonElement[] = [];
	private restoredSwatch: number | undefined;
	private readonly custom: { readonly picker: ColorPickerWidget; readonly pickerModel: ColorPickerModel; readonly input: InputBox; readonly validate: (message: string | undefined) => void } | undefined;
	private synchronizing = false;

	constructor(container: HTMLElement, model: AppearanceCustomizationModel, delegate: IAppearanceCustomizationDelegate, menu: IMenuContentDelegate, services: IAppearanceServices) {
		super('color', container, localize('color', "Color"), model, delegate, menu, services);
		this.swatchGroup = dom.append(this.domNode, dom.$('.appearance-swatches', { role: 'radiogroup', 'aria-label': localize('themeColors', "Theme Colors") }));
		for (const color of model.options.palette.slice(0, swatchCount)) {
			const swatch = createChoice(this.swatchGroup, color.label, 'appearance-swatch', 'radio', services, this._store, this.groupId);
			appendInk(swatch, color.id);
			this._register(dom.addDisposableListener(swatch, dom.EventType.CLICK, e => {
				// Choosing applies immediately and keeps the menu open, so the user can go on to the icon
				swatch.focus();
				model.interact(e);
				model.apply({ color: color.id });
			}));
			this._register(dom.addDisposableListener(swatch, dom.EventType.KEY_DOWN, e => this.onSwatchKeyDown(e, swatch)));
			// The focused swatch is the group's tab stop
			this._register(dom.addDisposableListener(swatch, dom.EventType.FOCUS, () => this.setSwatchTabStop(this.swatches.indexOf(swatch))));
			this.swatches.push(swatch);
		}

		if (model.options.capabilities.customColor) {
			const pickerContainer = dom.append(this.domNode, dom.$('.appearance-picker', { 'aria-hidden': 'true' }));
			const initial = this.currentColor() ?? Color.white;
			const pickerModel = this._register(new ColorPickerModel(initial, [{ label: Color.Format.CSS.formatHex(initial) }], 0));
			const picker = this._register(new ColorPickerWidget(pickerContainer, pickerModel, PixelRatio.getInstance(dom.getWindow(container)).value, services.themeService, ColorPickerWidgetType.Hover));
			picker.header.pickedColorNode.inert = true;
			const hexRow = dom.append(this.domNode, dom.$('.appearance-hex'));
			dom.append(hexRow, dom.$('label.appearance-field-label', { for: `${this.id}-hex` }, localize('hex', "Hex")));
			const input = this._register(new InputBox(dom.append(hexRow, dom.$('.appearance-hex-input')), undefined, { ariaLabel: localize('hexColor', "Hex color"), inputBoxStyles: defaultInputBoxStyles }));
			input.inputElement.id = `${this.id}-hex`;
			input.value = Color.Format.CSS.formatHex(initial);
			const validate = this.createValidation(input, 'hex');
			this.custom = { picker, pickerModel, input, validate };
			this._register(pickerModel.onDidChangeColor(color => {
				if (this.synchronizing) {
					return;
				}
				const hex = Color.Format.CSS.formatHex(color);
				this.synchronizing = true;
				pickerModel.colorPresentations = [{ label: hex }];
				input.value = hex;
				this.synchronizing = false;
				validate(undefined);
				model.usedCustomColor = true;
				model.apply({ color: hex });
			}));
			this._register(dom.addDisposableListener(pickerContainer, dom.EventType.POINTER_DOWN, e => model.interact(e)));
			this.listenToInput(input, () => {
				if (this.synchronizing) {
					return;
				}
				const hex = normalizeHexColor(input.value);
				validate(hex ? undefined : localize('invalidHexColor', "Enter a color as # followed by six hexadecimal digits."));
				if (hex) {
					model.usedCustomColor = true;
					model.apply({ color: hex });
				}
			});
			this._register(dom.addDisposableListener(input.inputElement, dom.EventType.KEY_DOWN, e => {
				if (e.isComposing || e.key !== 'Enter') {
					return;
				}
				dom.EventHelper.stop(e, true);
				const hex = normalizeHexColor(input.value);
				if (hex) {
					model.interact(e);
					model.usedCustomColor = true;
					model.apply({ color: hex });
					// Back to the first menu, which stays open
					menu.close();
				}
			}));
		}
		dom.append(this.domNode, this.footer);
		this.update();
	}

	private onSwatchKeyDown(e: KeyboardEvent, swatch: HTMLButtonElement): void {
		if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) {
			return;
		}
		const index = this.swatches.indexOf(swatch);
		let target: number;
		switch (e.key) {
			case 'ArrowRight': target = Math.min(index + 1, this.swatches.length - 1); break;
			case 'ArrowLeft':
				if (index === 0) {
					// Like a submenu, Left from the first choice returns to the item of the first menu
					dom.EventHelper.stop(e, true);
					this.menu.close();
					return;
				}
				target = index - 1;
				break;
			case 'Home': target = 0; break;
			case 'End': target = this.swatches.length - 1; break;
			case 'ArrowDown':
			case 'ArrowUp':
				dom.EventHelper.stop(e, true);
				this.focusSibling(swatch, e.key === 'ArrowDown' ? 1 : -1);
				return;
			case 'Enter':
			case ' ':
				dom.EventHelper.stop(e, true);
				swatch.click();
				return;
			default:
				return;
		}
		dom.EventHelper.stop(e, true);
		this.focusSwatch(target);
	}

	private focusSwatch(index: number): void {
		this.setSwatchTabStop(index);
		this.swatches[index]?.focus();
	}

	private setSwatchTabStop(index: number): void {
		for (const [i, swatch] of this.swatches.entries()) {
			swatch.tabIndex = i === index ? 0 : -1;
		}
	}

	private currentColor(): Color | undefined {
		const value = this.model.color;
		if (typeof value !== 'string') {
			return undefined;
		}
		return normalizeHexColor(value) ? Color.fromHex(value) : this.services.themeService.getColorTheme().getColor(value);
	}

	protected update(): void {
		const { model } = this;
		describe(this.swatchGroup, model.color === mixedAppearanceValue ? localize('mixedColors', "The selected items use different colors.") : undefined);
		const active = dom.getActiveElement();
		for (const [index, swatch] of this.swatches.entries()) {
			swatch.setAttribute('aria-checked', `${model.color === model.options.palette[index].id}`);
		}
		// One swatch is in the tab order: the focused one, else the checked one, else the first
		const focused = this.swatches.findIndex(swatch => swatch === active);
		const checked = this.swatches.findIndex(swatch => swatch.getAttribute('aria-checked') === 'true');
		const tabStop = focused >= 0 ? focused : Math.max(0, checked);
		for (const [index, swatch] of this.swatches.entries()) {
			swatch.tabIndex = index === tabStop ? 0 : -1;
		}
		if (this.custom) {
			const { input, pickerModel, validate } = this.custom;
			const color = this.currentColor();
			const hex = color ? Color.Format.CSS.formatHex(color) : '';
			const cleared = model.color === undefined && !!pickerModel.presentation.label;
			this.synchronizing = true;
			if (!color || Color.Format.CSS.formatHex(pickerModel.color) !== hex) {
				pickerModel.color = color ?? Color.white;
			}
			// Without a color, such as after Reset to Default, the header and field show no stale value
			pickerModel.colorPresentations = [{ label: hex }];
			// Keep what the user is typing; the picker still follows each valid value
			if (active !== input.inputElement || cleared) {
				input.value = hex;
				validate(undefined);
			}
			this.synchronizing = false;
		}
		this.updateReset(model.isDefaultProperty('color'));
	}

	protected override saveControls(): Omit<IAppearancePanelState, 'focusIndex'> {
		const input = this.custom?.input;
		const color = this.currentColor();
		return {
			hexDraft: input && input.value !== (color ? Color.Format.CSS.formatHex(color) : '') ? input.value : undefined,
			swatch: this.swatches.findIndex(swatch => swatch === dom.getActiveElement()),
		};
	}

	protected override restoreControls(state: IAppearancePanelState): void {
		this.restoredSwatch = state.swatch;
		if (this.custom && state.hexDraft !== undefined) {
			const { input, validate } = this.custom;
			// Restoring shows the draft as it was; it must not apply a color the user did not commit
			this.synchronizing = true;
			input.value = state.hexDraft;
			this.synchronizing = false;
			validate(normalizeHexColor(state.hexDraft) ? undefined : localize('invalidHexColor', "Enter a color as # followed by six hexadecimal digits."));
		}
	}

	focus(selectFirst?: boolean): void {
		this.custom?.picker.layout();
		if (selectFirst === false) {
			this.domNode.focus();
			return;
		}
		// The saved focus index counts the focused swatch as the group's tab stop
		if (this.restoredSwatch !== undefined && this.restoredSwatch >= 0) {
			this.setSwatchTabStop(this.restoredSwatch);
		}
		this.restoredSwatch = undefined;
		if (this.focusRestored()) {
			return;
		}
		(this.swatches.find(swatch => swatch.tabIndex === 0) ?? this.domNode).focus();
	}

	layout(): void {
		this.custom?.picker.layout();
	}
}

/** Searchable codicons; when supported, one emoji typed or pasted in the search. */
export class AppearanceIconPanel extends AppearancePanel {
	private readonly picker: AppearanceIconSelectBox;
	private readonly iconsPanel: HTMLElement;

	constructor(container: HTMLElement, model: AppearanceCustomizationModel, delegate: IAppearanceCustomizationDelegate, menu: IMenuContentDelegate, services: IAppearanceServices) {
		super('icon', container, localize('icon', "Icon"), model, delegate, menu, services);
		const emoji = model.options.capabilities.emoji;
		const emojiPicker = emoji ? delegate.emojiPicker : undefined;
		this.iconsPanel = dom.append(this.domNode, dom.$('.appearance-icons'));
		this.picker = this._register(new AppearanceIconSelectBox({
			icons: getPickableIcons(),
			resolveAlias: id => {
				const icon = getIconRegistry().getIcon(id);
				return id !== 'blank' && icon?.id === id ? icon : undefined;
			},
			iconSize,
			inputBoxStyles: defaultInputBoxStyles,
			placeholder: emoji ? localize('searchIconsOrEmoji', "Search Codicons or enter an emoji") : localize('searchIcons', "Search Codicons"),
			// The placeholder already says what the search does
			tooltip: '',
			hoverDelegate: services.hoverService,
			hoverLifecycleOptions: { groupId: this.groupId },
			// One emoji in the search is offered first; an empty search leads with the current emoji
			getTextItems: (filter, current) => {
				if (!emoji) {
					return [];
				}
				const text = toSingleEmoji(filter) ?? (!filter && current !== undefined && getAppearanceIconKind(current) === 'emoji' ? current : undefined);
				return text ? [{ text, label: localize('emojiOption', "Emoji: {0}", text) }] : [];
			},
		}));
		dom.append(this.iconsPanel, this.picker.domNode);
		this._register(this.picker.searchBox.onDidChange(value => model.usedIconFilter ||= value.length > 0));
		this._register(this.picker.onDidSelect(icon => model.apply({ icon: icon.id })));
		this._register(this.picker.onDidSelectText(item => model.apply({ icon: item.text })));
		this._register(dom.addDisposableListener(this.picker.domNode, dom.EventType.CLICK, e => {
			if (dom.isHTMLElement(e.target) && e.target.closest('[role="option"]')) {
				model.interact(e);
			}
		}, true));
		this._register(dom.addDisposableListener(this.picker.domNode, dom.EventType.KEY_DOWN, e => {
			if (e.isComposing || e.keyCode === 229) {
				// The input method owns Enter and Escape until the composition ends
				e.stopPropagation();
				return;
			}
			if (this.picker.getFocus().length && (e.key === 'Enter' || e.key === ' ' && !this.picker.searchBox.hasFocus())) {
				model.interact(e);
			}
		}, true));

		if (emoji) {
			const hint = dom.append(this.domNode, dom.$('.appearance-description.appearance-emoji-hint', { id: `${this.id}-emoji-hint` },
				emojiPicker ? localize('emojiPickerHint', "Press {0} to open the emoji picker.", emojiPicker.shortcut) : localize('emojiPasteHint', "Paste an emoji to use it as the icon.")));
			this.picker.searchBox.inputElement.setAttribute('aria-describedby', hint.id);
		}
		if (emoji) {
			this.listenForEmoji();
		}

		dom.append(this.domNode, this.footer);
		this.update();
	}

	/**
	 * One emoji entered in the search, as an operating system emoji picker or a paste inserts it, is applied at once,
	 * even after typed search text. The search clears and focus moves to the grid, where the emoji is now the current
	 * option, so the picker closes while the menu stays open.
	 */
	private listenForEmoji(): void {
		const search = this.picker.searchBox;
		const apply = (inserted: string | null | undefined) => {
			// Inserted text still in the search is judged on its own, so earlier typing does not hide an emoji
			const emoji = (inserted && search.value.includes(inserted) ? toSingleEmoji(inserted) : undefined) ?? toSingleEmoji(search.value);
			// Digits, # and * are emoji characters too, but typed bare they are a search
			if (!emoji || ![...emoji].some(character => character.codePointAt(0)! > 0x7f)) {
				return;
			}
			this.model.apply({ icon: emoji });
			search.value = '';
			this.picker.focusOptions();
		};
		let composing = false;
		// Partial input method text is not judged until the composition ends
		this._register(dom.addDisposableListener(search.inputElement, 'compositionstart', () => { composing = true; }));
		this._register(dom.addDisposableListener(search.inputElement, 'compositionend', (e: CompositionEvent) => {
			composing = false;
			apply(e.data);
		}));
		this._register(dom.addDisposableListener(search.inputElement, dom.EventType.INPUT, e => {
			if (!composing) {
				apply((e as InputEvent).data);
			}
		}));
	}

	protected update(): void {
		const icon = this.model.icon;
		this.picker.setCurrent(typeof icon === 'string' ? icon : undefined);
		this.updateReset(this.model.isDefaultProperty('icon'));
	}

	override retainOnWindowBlur(): boolean {
		// An operating system emoji picker can take window focus while it inserts into the search
		return this.model.options.capabilities.emoji && dom.getActiveElement() === this.picker.searchBox.inputElement;
	}

	protected override saveControls(): Omit<IAppearancePanelState, 'focusIndex'> {
		return {
			search: this.picker.searchBox.value,
			activeIcon: this.picker.getFocus()[0],
		};
	}

	protected override restoreControls(state: IAppearancePanelState): void {
		if (state.search) {
			this.picker.searchBox.value = state.search;
		}
		if (state.activeIcon !== undefined) {
			this.picker.setFocus(state.activeIcon);
		}
	}

	focus(selectFirst?: boolean): void {
		this.layout();
		if (selectFirst === false) {
			this.domNode.focus();
		} else if (!this.focusRestored()) {
			this.picker.focus();
		}
	}

	layout(): void {
		if (!this.domNode.isConnected) {
			return;
		}
		const width = this.iconsPanel.clientWidth;
		if (!width) {
			return;
		}
		const targetWindow = dom.getWindow(this.domNode);
		const zoom = dom.getDomNodeZoomLevel(this.domNode);
		const others = this.domNode.offsetHeight - this.picker.domNode.offsetHeight;
		const available = Math.floor(targetWindow.innerHeight / zoom) - others - iconSearchHeight;
		const gridHeight = Math.max(36, Math.min(iconGridHeight, available));
		this.picker.layout(new dom.Dimension(width, gridHeight + iconSearchHeight));
	}
}

export function getAppearanceAccessibleContent(model: AppearanceCustomizationModel, type: AccessibleViewType): string {
	if (type === AccessibleViewType.Help) {
		return [
			localize('appearanceHelp', "Change the color and icon of this item."),
			localize('appearanceHelpMenu', "Change Color and Change Icon open their choices beside the menu. Press Right, Enter or Space on the item, or hover it. Escape or Left returns to the menu."),
			localize('appearanceHelpApply', "Choices apply immediately and the menu stays open, so you can change the color and then the icon. Escape on the menu closes it."),
			model.options.capabilities.customColor
				? localize('appearanceHelpColor', "Change Color offers eight theme colors; use the Left and Right arrow keys to move between them. Below them, type a hex color or pick one in the color picker. Reset to Default clears only the color.")
				: localize('appearanceHelpColorTheme', "Change Color offers eight theme colors; use the Left and Right arrow keys to move between them. Reset to Default clears only the color."),
			model.options.capabilities.emoji
				? localize('appearanceHelpIcons', "Change Icon lets you search icons and choose one from the grid. Type or paste one emoji in the search to use it right away. Reset to Default clears only the icon. With an emoji icon, the color applies to the label.")
				: localize('appearanceHelpIconsOnly', "Change Icon lets you search icons and choose one from the grid. Reset to Default clears only the icon."),
		].join('\n');
	}
	const icon = model.icon === mixedAppearanceValue ? localize('mixed', "Mixed") : model.icon ?? localize('defaultIcon', "Default");
	const color = model.color === mixedAppearanceValue ? localize('mixed', "Mixed")
		: model.options.palette.find(color => color.id === model.color)?.label ?? model.color ?? localize('defaultColor', "Default");
	return [
		localize('appearanceColorValue', "Color: {0}", color),
		localize('appearanceIconValue', "Icon: {0}", icon),
	].join('\n');
}

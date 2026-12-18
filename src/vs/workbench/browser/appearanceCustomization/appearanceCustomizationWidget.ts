/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../base/browser/dom.js';
import { PixelRatio } from '../../../base/browser/pixelRatio.js';
import { status } from '../../../base/browser/ui/aria/aria.js';
import { HoverStyle } from '../../../base/browser/ui/hover/hover.js';
import { renderIcon } from '../../../base/browser/ui/iconLabel/iconLabels.js';
import { IconSelectBox, IIconSelectBoxOptions } from '../../../base/browser/ui/icons/iconSelectBox.js';
import { InputBox } from '../../../base/browser/ui/inputbox/inputBox.js';
import { Codicon } from '../../../base/common/codicons.js';
import { Color, HSVA } from '../../../base/common/color.js';
import { KeyCode } from '../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable } from '../../../base/common/lifecycle.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { ColorPickerModel } from '../../../editor/contrib/colorPicker/browser/colorPickerModel.js';
import { ColorPickerWidgetType } from '../../../editor/contrib/colorPicker/browser/colorPickerParticipantUtils.js';
import { ColorPickerWidget } from '../../../editor/contrib/colorPicker/browser/colorPickerWidget.js';
import { localize } from '../../../nls.js';
import { AccessibleViewType } from '../../../platform/accessibility/browser/accessibleView.js';
import { IContextKey, IContextKeyService, RawContextKey } from '../../../platform/contextkey/common/contextkey.js';
import { IHoverService } from '../../../platform/hover/browser/hover.js';
import { KeybindingsRegistry, KeybindingWeight } from '../../../platform/keybinding/common/keybindingsRegistry.js';
import { defaultInputBoxStyles } from '../../../platform/theme/browser/defaultStyles.js';
import { asCssVariable, iconForeground } from '../../../platform/theme/common/colorRegistry.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { getAppearanceIconKind, normalizeHexColor, toSingleEmoji } from '../../common/appearanceCustomization/appearanceValue.js';
import { getPickableIcons, resolvePickableIcon } from '../../services/userDataProfile/browser/iconPicker.js';
import { getCodiconSearchTerms } from '../../services/userDataProfile/browser/iconSelectBox.js';
import { AppearanceCustomizationModel, AppearanceCustomizationProperty, mixedAppearanceValue } from './appearanceCustomizationModel.js';
import './appearanceCustomization.css';

export interface IAppearanceCustomizationDelegate {
	showAccessibleView(type: AccessibleViewType): void;
	/** The view that {@link e} opens through the user's Open Accessibility Help or Open Accessible View keybinding, if any. */
	getAccessibleViewType(e: KeyboardEvent): AccessibleViewType | undefined;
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
	readonly contextKeyService: IContextKeyService;
}

const hexInputFocused = new RawContextKey<boolean>('appearanceCustomizationHexInputFocus', false);
// Let the field handle Escape before its containing modal's close command.
KeybindingsRegistry.registerKeybindingRule({
	id: '',
	primary: KeyCode.Escape,
	when: hexInputFocused,
	weight: KeybindingWeight.WorkbenchContrib + 20,
});
const customColorShown = new RawContextKey<boolean>('appearanceCustomizationCustomColorShown', false);
// While the custom color picker shows, Escape returns to the icons rather than closing the containing modal.
KeybindingsRegistry.registerKeybindingRule({
	id: '',
	primary: KeyCode.Escape,
	when: customColorShown,
	weight: KeybindingWeight.WorkbenchContrib + 20,
});

/** Size of an icon option in the icon grid. */
const iconSize = 32;
const iconGap = 4;
/** Size of a color preset, which is smaller so that the row of presets takes little height. */
const presetSize = 28;

/** The columns of the icon grid that the panel's preferred width fits. */
const iconColumns = 8;
/** Height of four rows of the icon grid. */
const iconGridHeight = (iconSize + iconGap) * 4;
/** {@link IconSelectBox.layout} reserves this height for its search field. */
const iconSearchHeight = 40;

class AppearanceIconSelectBox extends IconSelectBox {
	/** Moving through the grid selects a draft choice; searching only focuses results. */
	constructor(options: IIconSelectBoxOptions) {
		super(options);
		const isGrid = (element: Element | null) => element?.getAttribute('role') === 'listbox' && this.domNode.contains(element);
		let previous: number | undefined;
		const selectFocused = () => {
			const [index] = this.getFocus();
			if (index !== undefined && index !== previous && isGrid(dom.getActiveElement())) {
				previous = index;
				this.setSelection(index);
			}
		};
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.FOCUS_IN, e => {
			if (isGrid(e.target as Element)) {
				previous = undefined;
				selectFocused();
			}
		}));
		// Runs after the select box has moved focus for the key
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.KEY_DOWN, selectFocused));
	}

	get searchBox(): InputBox {
		if (!this.inputBox) {
			throw new Error('Icon search input is not initialized');
		}
		return this.inputBox;
	}

	get searchRow(): HTMLElement {
		if (!this.inputContainer) {
			throw new Error('Icon search row is not initialized');
		}
		return this.inputContainer;
	}

	get viewportWidth(): number {
		if (!this.scrollableElement) {
			throw new Error('Icon viewport is not initialized');
		}
		return this.scrollableElement.getDomNode().clientWidth;
	}

	override layout(dimension: dom.Dimension): void {
		super.layout(dimension);
		// The select box sizes its grid; its outer element follows the content so only the grid scrolls,
		// including when a search or a new current icon lays it out again
		this.domNode.style.height = '';
	}
}

/** A preset cell named {@link label}; its hover shows {@link hover}, which can be shorter where the row gives context. */
function createChoice(container: HTMLElement, label: string, className: string, role: string | undefined, services: IAppearanceServices, store: DisposableStore, groupId: string, hover = label): HTMLButtonElement {
	const element = dom.append(container, dom.$<HTMLButtonElement>(`button.appearance-choice.${className}`, { type: 'button', role, tabindex: '-1', 'aria-label': label }));
	store.add(services.hoverService.setupDelayedHover(element, { content: hover, style: HoverStyle.Pointer }, { groupId }));
	return element;
}

function appendInk(element: HTMLElement, colorId: string): void {
	const ink = dom.append(element, dom.$('span.appearance-swatch-ink', { 'aria-hidden': 'true' }));
	ink.style.backgroundColor = asCssVariable(colorId);
}

function hasModifier(e: KeyboardEvent): boolean {
	return e.altKey || e.ctrlKey || e.metaKey || e.shiftKey;
}

export function handleAccessibilityKeys(e: KeyboardEvent, delegate: IAppearanceCustomizationDelegate): void {
	const type = delegate.getAccessibleViewType(e);
	if (type !== undefined) {
		dom.EventHelper.stop(e, true);
		delegate.showAccessibleView(type);
	}
}

function describe(element: HTMLElement, description: string | undefined): void {
	if (description) {
		element.setAttribute('aria-description', description);
	} else {
		element.removeAttribute('aria-description');
	}
}

function resetAppearanceProperty(model: AppearanceCustomizationModel, property: AppearanceCustomizationProperty): void {
	if (model.options.resetProperty) {
		model.options.resetProperty(property);
		model.sync({
			icon: property === 'icon' ? undefined : model.icon,
			color: property === 'color' ? undefined : model.color,
		});
	}
}

/** Where focus goes for the arrow keys a row of presets does not handle itself. */
interface IAppearancePresetNavigation {
	/** Up or Down on {@link element}. */
	moveVertically(element: HTMLElement, offset: 1 | -1): void;
}

/**
 * A row of presets: a radio group whose choices apply at once, with one of them in the tab order. Left and Right
 * select within the row, Home and End move to its ends, and passive focus does not change the selection.
 */
class AppearancePresetRow extends Disposable {
	readonly domNode: HTMLElement;
	readonly group: HTMLElement;
	readonly choices: HTMLElement;
	private readonly cells: HTMLButtonElement[] = [];
	private readonly checked = new Map<HTMLButtonElement, () => boolean>();
	private readonly select = new Map<HTMLButtonElement, (event: globalThis.Event) => void>();
	/** A button after the choices that holds the current value when no choice is checked, such as Custom Color. */
	selectedOutsideChoices: (() => HTMLButtonElement | undefined) | undefined;

	constructor(
		container: HTMLElement,
		label: string,
		className: string,
		private readonly services: IAppearanceServices,
		private readonly groupId: string,
		private readonly navigation: IAppearancePresetNavigation,
	) {
		super();
		this.domNode = dom.append(container, dom.$(`.appearance-presets.${className}`));
		this.choices = dom.append(this.domNode, dom.$('.appearance-row-choices'));
		this.group = dom.append(this.choices, dom.$('.appearance-preset-group', { role: 'radiogroup', 'aria-label': label }));
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.KEY_DOWN, e => this.onKeyDown(e)));
	}

	get elements(): readonly HTMLButtonElement[] {
		return this.cells.filter(cell => !cell.hidden);
	}

	/** Adds a choice that is checked while {@link isChecked} holds and calls {@link run} when chosen. */
	addRadio(label: string, className: string, isChecked: () => boolean, run: (e: globalThis.Event) => void, hover?: string): HTMLButtonElement {
		const cell = this.addCell(createChoice(this.group, label, className, 'radio', this.services, this._store, this.groupId, hover), run);
		this.checked.set(cell, isChecked);
		this.select.set(cell, run);
		return cell;
	}

	/** Adds a button with its own tab stop after the choices. */
	addButton(label: string, hover: string, className: string, run: (e: MouseEvent) => void): HTMLButtonElement {
		return this.addCell(createChoice(this.choices, label, className, undefined, this.services, this._store, this.groupId, hover), run, true);
	}

	private addCell(cell: HTMLButtonElement, run: (e: MouseEvent) => void, independent = false): HTMLButtonElement {
		cell.tabIndex = independent ? 0 : -1;
		this._register(dom.addDisposableListener(cell, dom.EventType.CLICK, e => {
			cell.focus();
			run(e);
		}));
		// The focused cell is the row's tab stop
		this._register(dom.addDisposableListener(cell, dom.EventType.FOCUS, () => {
			if (!independent) {
				this.setTabStop(cell);
			}
			cell.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		}));
		if (!independent) {
			this.cells.push(cell);
		}
		return cell;
	}

	private onKeyDown(e: KeyboardEvent): void {
		const cells = this.elements;
		const index = cells.indexOf(e.target as HTMLButtonElement);
		if (index < 0 || hasModifier(e)) {
			return;
		}
		let target: number;
		switch (e.key) {
			case 'ArrowRight': target = Math.min(index + 1, cells.length - 1); break;
			case 'ArrowLeft': target = Math.max(0, index - 1); break;
			case 'Home': target = 0; break;
			case 'End': target = cells.length - 1; break;
			case 'ArrowDown':
			case 'ArrowUp':
				dom.EventHelper.stop(e, true);
				// Coming back to the row returns to the cell it was left from
				this.setTabStop(cells[index]);
				this.navigation.moveVertically(cells[index], e.key === 'ArrowDown' ? 1 : -1);
				return;
			case 'Enter':
			case ' ':
				dom.EventHelper.stop(e, true);
				cells[index].click();
				return;
			default:
				return;
		}
		dom.EventHelper.stop(e, true);
		this.setTabStop(cells[target]);
		cells[target].focus();
		// Focus can stay on the same cell after the user scrolls it out of view.
		cells[target].scrollIntoView({ block: 'nearest', inline: 'nearest' });
		if (target !== index) {
			this.select.get(cells[target])?.(e);
		}
	}

	setTabStop(cell: HTMLElement | undefined): void {
		for (const element of this.cells) {
			element.tabIndex = element === cell ? 0 : -1;
		}
	}

	update(): void {
		for (const [cell, isChecked] of this.checked) {
			cell.setAttribute('aria-checked', `${isChecked()}`);
		}
		// One cell is in the tab order: the focused one, else the checked one, else the first
		const active = dom.getActiveElement();
		this.setTabStop(this.elements.find(cell => cell === active) ?? this.elements.find(cell => cell.getAttribute('aria-checked') === 'true') ?? this.elements[0]);
	}

	focus(): void {
		const checked = this.elements.some(cell => cell.getAttribute('aria-checked') === 'true');
		((checked ? undefined : this.selectedOutsideChoices?.()) ?? this.elements.find(cell => cell.tabIndex === 0))?.focus();
	}
}

/**
 * A custom color: a header filled with the current color that shows its hex value, above the editor's color picker.
 * Double-click, Enter, Space or F2 turns the header into a text field; Enter or leaving the field applies a valid hex
 * color, Escape cancels, and other text reverts.
 */
class AppearanceColorEditor extends Disposable {
	readonly domNode: HTMLElement;
	private readonly header: HTMLElement;
	private readonly headerValue: HTMLElement;
	private readonly input: HTMLInputElement;
	private readonly pickerModel: ColorPickerModel;
	private readonly picker: ColorPickerWidget;
	private synchronizing = false;
	private editing = false;
	/** Accessible View must not commit an unfinished hex edit when it takes focus. */
	private applyOnBlur = true;

	constructor(
		container: HTMLElement,
		private readonly model: AppearanceCustomizationModel,
		private readonly services: IAppearanceServices,
		focusPresets: () => void,
	) {
		super();
		this.domNode = dom.append(container, dom.$('.appearance-color-editor'));
		this.header = dom.append(this.domNode, dom.$('.appearance-hex-header', { role: 'button', tabindex: '0' }));
		this.header.setAttribute('aria-description', localize('hexColorEditHint', "Press Enter or F2 to edit."));
		const icon = dom.append(this.header, renderIcon(Codicon.colorMode));
		icon.setAttribute('aria-hidden', 'true');
		this.headerValue = dom.append(this.header, dom.$('span.appearance-hex-value'));
		const inputBox = this._register(new InputBox(this.domNode, undefined, {
			inputBoxStyles: defaultInputBoxStyles,
			ariaLabel: localize('hexColor', "Hex color"),
		}));
		inputBox.element.classList.add('appearance-hex-input-container');
		this.input = inputBox.inputElement;
		this.input.classList.add('appearance-hex-input');
		this.input.autocomplete = 'off';
		const inputContext = this._register(services.contextKeyService.createScoped(this.input));
		hexInputFocused.bindTo(inputContext).set(true);

		const pickerContainer = dom.append(this.domNode, dom.$('.appearance-picker'));
		const initial = this.shownColor() ?? Color.white;
		this.pickerModel = this._register(new ColorPickerModel(initial, [{ label: Color.Format.CSS.formatHex(initial) }], 0));
		this.picker = this._register(new ColorPickerWidget(pickerContainer, this.pickerModel, PixelRatio.getInstance(dom.getWindow(container)).value, services.themeService, ColorPickerWidgetType.Hover));
		this.configurePickerKeyboard();
		this._register(this.pickerModel.onDidChangeColor(color => {
			if (!this.synchronizing) {
				model.usedCustomColor = true;
				model.apply({ color: Color.Format.CSS.formatHex(color) });
			}
		}));
		this._register(dom.addDisposableListener(pickerContainer, dom.EventType.POINTER_DOWN, e => {
			model.interact(e);
			// Apply the typed color before the picker changes it
			this.endEdit(true, true, e);
		}));

		this._register(dom.addDisposableListener(this.header, dom.EventType.DBLCLICK, () => this.startEdit()));
		this._register(dom.addDisposableListener(this.header, dom.EventType.KEY_DOWN, e => {
			if (hasModifier(e)) {
				return;
			}
			if (e.key === 'Enter' || e.key === ' ' || e.key === 'F2') {
				dom.EventHelper.stop(e, true);
				this.startEdit();
			} else if (e.key === 'ArrowDown') {
				dom.EventHelper.stop(e, true);
				this.picker.body.saturationBox.domNode.focus();
			} else if (e.key === 'ArrowUp') {
				dom.EventHelper.stop(e, true);
				focusPresets();
			}
		}));
		this._register(dom.addDisposableListener(this.input, dom.EventType.KEY_DOWN, e => {
			if (e.isComposing || e.keyCode === 229) {
				// The input method owns Enter and Escape until the composition ends
				e.stopPropagation();
				return;
			}
			if (e.key === 'Enter' || e.key === 'Escape') {
				// Escape cancels only the edit, not the host form.
				dom.EventHelper.stop(e, true);
				this.endEdit(e.key === 'Enter', true, e);
			} else if (e.key === 'Tab') {
				// Apply from the header, so Tab moves on from where the field was
				this.endEdit(true, true, e);
			}
		}));
		this._register(dom.addDisposableListener(this.input, dom.EventType.FOCUS, () => this.applyOnBlur = true));
		this._register(dom.addDisposableListener(this.input, dom.EventType.BLUR, e => {
			if (this.applyOnBlur) {
				this.endEdit(true, false, e);
			}
		}));
	}

	private configurePickerKeyboard(): void {
		const saturation = this.picker.body.saturationBox.domNode;
		// The strip keeps its element protected; it is the body's one hue-strip child
		const hue = [...this.picker.body.domNode.children].find(child => child.classList.contains('hue-strip')) as HTMLElement;
		const update = () => {
			const { h, s, v } = this.pickerModel.color.hsva;
			saturation.setAttribute('aria-valuenow', String(Math.round(s * 100)));
			saturation.setAttribute('aria-valuetext', localize('saturationBrightnessValue', "{0}% saturation, {1}% brightness", Math.round(s * 100), Math.round(v * 100)));
			hue.setAttribute('aria-valuenow', String(Math.round(h)));
			hue.setAttribute('aria-valuetext', localize('hueValue', "{0} degrees", Math.round(h)));
		};
		for (const [element, label, max] of [
			[saturation, localize('saturationBrightness', "Saturation and brightness"), 100],
			[hue, localize('hue', "Hue"), 360],
		] as const) {
			element.tabIndex = 0;
			element.setAttribute('role', 'slider');
			element.setAttribute('aria-label', label);
			element.setAttribute('aria-valuemin', '0');
			element.setAttribute('aria-valuemax', String(max));
			element.setAttribute('aria-orientation', element === hue ? 'vertical' : 'horizontal');
			this._register(dom.addDisposableListener(element, dom.EventType.KEY_DOWN, e => {
				if (e.altKey || e.ctrlKey || e.metaKey) {
					return;
				}
				let { h, s, v, a } = this.pickerModel.color.hsva;
				const step = e.shiftKey ? 10 : 1;
				if (element === hue) {
					// Hue increases from the top of the strip to the bottom.
					switch (e.key) {
						case 'ArrowRight':
						case 'ArrowDown': h = Math.min(360, h + step); break;
						case 'ArrowLeft':
						case 'ArrowUp': h = Math.max(0, h - step); break;
						case 'Home': h = 0; break;
						case 'End': h = 360; break;
						default: return;
					}
				} else {
					switch (e.key) {
						case 'ArrowRight': s = Math.min(1, s + step / 100); break;
						case 'ArrowLeft': s = Math.max(0, s - step / 100); break;
						case 'ArrowUp': v = Math.min(1, v + step / 100); break;
						case 'ArrowDown': v = Math.max(0, v - step / 100); break;
						case 'Home': s = 0; break;
						case 'End': s = 1; break;
						default: return;
					}
				}
				dom.EventHelper.stop(e, true);
				this.model.interact(e);
				this.pickerModel.color = new Color(new HSVA(h, s, v, a));
			}));
		}
		describe(saturation, localize('saturationBrightnessKeys', "Left and Right change saturation; Up and Down change brightness. Hold Shift for larger steps."));
		this._register(this.pickerModel.onDidChangeColor(update));
		update();
	}

	private currentColor(): Color | undefined {
		const value = this.model.color;
		if (typeof value !== 'string') {
			return undefined;
		}
		return normalizeHexColor(value) ? Color.fromHex(value) : this.services.themeService.getColorTheme().getColor(value);
	}

	/** The current color, or the default's theme color when none is set, so the editor starts from what the target shows. */
	private shownColor(): Color | undefined {
		return this.currentColor() ?? (this.model.color === undefined ? this.services.themeService.getColorTheme().getColor(this.model.options.defaultColor ?? iconForeground) : undefined);
	}

	private startEdit(): void {
		this.editing = true;
		this.applyOnBlur = true;
		const shown = this.shownColor();
		this.input.value = shown ? Color.Format.CSS.formatHex(shown) : '';
		this.domNode.classList.add('editing');
		this.input.focus();
		this.input.select();
	}

	private endEdit(apply: boolean, refocus: boolean, e: globalThis.Event): void {
		if (!this.editing) {
			return;
		}
		this.editing = false;
		const text = this.input.value.trim();
		const hex = normalizeHexColor(text.startsWith('#') ? text : `#${text}`);
		// The field starts from the shown color, which for Default is the theme's; leaving it unchanged keeps Default
		const shown = this.shownColor();
		const current = shown && Color.Format.CSS.formatHex(shown);
		if (apply && hex && hex !== current) {
			this.model.interact(e);
			this.model.usedCustomColor = true;
			this.model.apply({ color: hex });
		} else if (apply && !hex && text && text !== current) {
			status(localize('invalidHexColor', "Enter a color as # followed by six hexadecimal digits."));
		}
		this.domNode.classList.remove('editing');
		if (refocus) {
			this.header.focus();
		}
		this.update();
	}

	setAccessibleViewOpen(open: boolean): void {
		this.applyOnBlur = !open;
	}

	update(): void {
		const color = this.shownColor();
		const isDefault = this.model.color === undefined;
		const hex = color && Color.Format.CSS.formatHex(color);
		this.synchronizing = true;
		if (!color || Color.Format.CSS.formatHex(this.pickerModel.color) !== hex) {
			this.pickerModel.color = color ?? Color.white;
		}
		this.synchronizing = false;
		const mixed = this.model.color === mixedAppearanceValue;
		this.header.classList.toggle('empty', !color);
		// Dark text on light colors and light text on dark ones, whichever contrasts more with the color
		this.header.classList.toggle('light', !!color && color.getContrastRatio(Color.black) > color.getContrastRatio(Color.white));
		this.header.style.backgroundColor = hex ?? '';
		this.headerValue.textContent = hex ?? (mixed ? localize('mixed', "Mixed") : localize('hexColorPlaceholder', "Hex Color"));
		this.header.setAttribute('aria-label', hex ? (isDefault ? localize('hexColorDefault', "Hex color {0}, default", hex) : localize('hexColorValue', "Hex color {0}", hex)) : mixed ? localize('hexColorMixed', "Hex color, mixed") : localize('hexColorNotSet', "Hex color, not set"));
	}

	/** Focuses the hex color, or its text field while it is being edited. */
	focus(): void {
		(this.editing ? this.input : this.header).focus();
	}

	layout(): void {
		this.picker.layout();
	}
}

/**
 * Searchable codicons; when supported, one emoji typed or pasted in the search, which describes the operating system's
 * emoji picker to screen readers.
 */
class AppearanceIconSearch extends Disposable {
	readonly domNode: HTMLElement;
	/** Hosts the select box, which insets its search and grid. */
	readonly iconsElement: HTMLElement;
	readonly picker: AppearanceIconSelectBox;

	constructor(container: HTMLElement, private readonly model: AppearanceCustomizationModel, delegate: IAppearanceCustomizationDelegate, services: IAppearanceServices, groupId: string) {
		super();
		const emoji = model.options.capabilities.emoji;
		this.domNode = dom.append(container, dom.$('.appearance-icon-search'));
		this.iconsElement = dom.append(this.domNode, dom.$('.appearance-icons'));
		const defaultIcon = model.options.defaultIcon;
		const icons = getPickableIcons();
		this.picker = this._register(new AppearanceIconSelectBox({
			// The default icon is always offered, even one the picker does not otherwise list
			icons: defaultIcon && !icons.some(icon => icon.id === defaultIcon.id) ? [defaultIcon, ...icons] : icons,
			resolveAlias: id => resolvePickableIcon(id, services.themeService.getProductIconTheme()),
			getIconSearchTerms: getCodiconSearchTerms,
			iconSize,
			iconGap,
			fixedIconGap: true,
			inputBoxStyles: defaultInputBoxStyles,
			placeholder: emoji ? localize('searchIconsOrEmoji', "Search icons or enter an emoji") : localize('searchIcons', "Search icons"),
			// The placeholder already says what the search does
			tooltip: '',
			hoverDelegate: services.hoverService,
			hoverLifecycleOptions: { groupId },
			// The default icon leads, then one emoji in the search, or the current emoji in an empty search
			leadingIconId: model.options.defaultIcon?.id,
			getTextItems: (filter, current) => {
				if (!emoji) {
					return [];
				}
				const text = toSingleEmoji(filter) ?? (!filter && current !== undefined && getAppearanceIconKind(current) === 'emoji' ? current : undefined);
				return text ? [{ text, label: localize('emojiOption', "Emoji: {0}", text) }] : [];
			},
		}));
		dom.append(this.iconsElement, this.picker.domNode);
		this._register(services.themeService.onDidProductIconThemeChange(() => this.picker.refresh()));
		this._register(this.picker.searchBox.onDidChange(value => model.usedIconFilter ||= value.length > 0));
		this._register(this.picker.onDidSelect(icon => {
			if (icon.id === model.options.defaultIcon?.id) {
				resetAppearanceProperty(model, 'icon');
			} else {
				model.apply({ icon: icon.id });
			}
		}));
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

		const emojiPicker = emoji ? delegate.emojiPicker : undefined;
		if (emojiPicker) {
			// Told to screen readers only, so the picker ends with its icons
			this.picker.searchBox.inputElement.setAttribute('aria-description', localize('emojiPickerHint', "Emoji picker: {0}", emojiPicker.shortcut));
		}
		if (emoji) {
			this.listenForEmoji();
		}
	}

	/** Applies inserted emoji immediately, waiting for converting input methods to commit, without disrupting native input state. */
	private listenForEmoji(): void {
		const search = this.picker.searchBox;
		const hasNonAscii = (text: string) => [...text].some(character => character.codePointAt(0)! > 0x7f);
		/** Applies the emoji the search holds, if any, and returns whether it holds one. */
		const apply = (inserted: string | null | undefined): boolean => {
			// Inserted text still in the search is judged on its own, so earlier typing does not hide an emoji
			const emoji = (inserted && search.value.includes(inserted) ? toSingleEmoji(inserted) : undefined) ?? toSingleEmoji(search.value);
			// Digits, # and * are emoji characters too, but typed bare they are a search
			if (!emoji || !hasNonAscii(emoji)) {
				return false;
			}
			if (this.model.icon !== emoji) {
				this.model.apply({ icon: emoji });
				// Focus stays in the search, so nothing else says the icon changed
				status(localize('emojiApplied', "Icon set to {0}", emoji));
			}
			return true;
		};
		let replaceOnInput = false;
		const replaceCommittedText = () => {
			if (replaceOnInput) {
				search.select();
				replaceOnInput = false;
			}
		};
		// Changing text or selection at commit interrupts Windows' emoji picker; wait for an ordinary edit.
		this._register(dom.addDisposableListener(search.inputElement, dom.EventType.KEY_DOWN, e => {
			if (!e.isComposing && e.keyCode !== 229 && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete')) {
				replaceCommittedText();
			}
		}));
		this._register(dom.addDisposableListener(search.inputElement, dom.EventType.PASTE, replaceCommittedText));
		let composition: { converting: boolean } | undefined;
		this._register(dom.addDisposableListener(search.inputElement, 'compositionstart', () => { composition = { converting: false }; }));
		this._register(dom.addDisposableListener(search.inputElement, 'compositionupdate', (e: CompositionEvent) => {
			// Non-ASCII text that is not an emoji is an input method's own script
			if (composition && e.data && !toSingleEmoji(e.data) && hasNonAscii(e.data)) {
				composition.converting = true;
			}
		}));
		this._register(dom.addDisposableListener(search.inputElement, 'compositionend', (e: CompositionEvent) => {
			composition = undefined;
			replaceOnInput = apply(e.data);
		}));
		this._register(dom.addDisposableListener(search.inputElement, dom.EventType.INPUT, e => {
			if (!composition) {
				replaceOnInput = apply((e as InputEvent).data);
			} else if (!composition.converting) {
				apply((e as InputEvent).data);
			}
		}));
	}

	update(): void {
		const icon = this.model.icon ?? this.model.options.defaultIcon?.id;
		this.picker.setCurrent(typeof icon === 'string' ? icon : undefined);
	}

	focus(): void {
		this.picker.focus();
	}

	/** Lays out the catalog across its host row, accounting for the select box's internal gutters. */
	layout(gridBottom?: number): void {
		const width = this.picker.viewportWidth;
		if (width) {
			// Whole rows only, so that revealing the selected icon in the last row never clips the first one
			const rowHeight = iconSize + iconGap;
			const gridHeight = gridBottom === undefined ? iconGridHeight : Math.max(1, Math.floor((gridBottom - this.picker.searchRow.getBoundingClientRect().bottom) / rowHeight)) * rowHeight;
			this.picker.layout(new dom.Dimension(width + 30, gridHeight + iconSearchHeight));
		}
	}
}

type AppearanceDetailView = 'icon' | 'color';

/**
 * Appearance choices embedded in the host's form: a row of color presets above one area that shows either the icon
 * search or the custom color picker. Both occupy the same space, so switching between them keeps the form steady.
 */
export class AppearanceCombinedPanel extends Disposable {
	readonly domNode: HTMLElement;
	private readonly groupId = generateUuid();
	private readonly colorRow: AppearancePresetRow;
	private readonly customColor: HTMLButtonElement | undefined;
	private readonly customColorShown: IContextKey<boolean> | undefined;
	/** While the custom color picker shows, returns to the icons on a press outside of it. */
	private readonly outsidePress = this._register(new MutableDisposable());
	private readonly backToIcons: HTMLButtonElement | undefined;
	private readonly iconSection: HTMLElement;
	private readonly colorSection: HTMLElement | undefined;
	private readonly search: AppearanceIconSearch;
	private readonly editor: AppearanceColorEditor | undefined;
	private view: AppearanceDetailView = 'icon';

	constructor(
		container: HTMLElement,
		private readonly model: AppearanceCustomizationModel,
		private readonly delegate: IAppearanceCustomizationDelegate,
		private readonly services: IAppearanceServices,
	) {
		super();
		this.domNode = dom.append(container, dom.$('.appearance-panel.appearance-combined-panel.embedded', { id: generateUuid(), role: 'group', 'aria-label': localize('appearance', "Appearance") }));
		this.domNode.dataset.appearanceProperty = 'combined';
		if (delegate.accessibilityHint) {
			this.domNode.setAttribute('aria-description', delegate.accessibilityHint);
		}
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.KEY_DOWN, e => handleAccessibilityKeys(e, delegate)));
		this._register(model.onDidChange(() => this.update()));
		this._register(services.themeService.onDidColorThemeChange(() => this.update()));
		this.colorRow = this._register(new AppearancePresetRow(this.domNode, localize('color', "Color"), 'appearance-swatches', services, this.groupId, {
			moveVertically: (_element, offset) => {
				if (offset === 1) {
					this.focusDetail();
				}
			},
		}));
		if (model.options.defaultIcon) {
			appendInk(this.colorRow.addRadio(localize('defaultColor', "Default"), 'appearance-swatch', () => model.color === undefined, e => this.resetProperty('color', e)), model.options.defaultColor ?? iconForeground);
		}
		for (const color of model.options.palette) {
			appendInk(this.colorRow.addRadio(color.label, 'appearance-swatch', () => model.color === color.id, e => {
				if (e.type !== 'focus') {
					model.interact(e);
				}
				model.apply({ color: color.id });
			}), color.id);
		}

		const detail = dom.append(this.domNode, dom.$('.appearance-detail'));
		const views = dom.append(detail, dom.$('.appearance-detail-views'));
		this.iconSection = this.createSection(views, 'appearance-icon-section', localize('icon', "Icon"));
		this.search = this.createSearch();
		if (model.options.capabilities.customColor) {
			const label = localize('customColor', "Custom Color");
			this.colorSection = this.createSection(views, 'appearance-color-section', label);
			this.editor = this._register(new AppearanceColorEditor(this.colorSection, this.model, this.services, () => this.colorRow.focus()));
			this.customColor = this.colorRow.addButton(label, label, 'appearance-custom-color', () => this.showView(this.view === 'color' ? 'icon' : 'color', false));
			this.colorRow.selectedOutsideChoices = () => this.customColor?.classList.contains('checked') ? this.customColor : undefined;
			dom.append(this.customColor, renderIcon(Codicon.symbolColor)).setAttribute('aria-hidden', 'true');
			// Only while the color picker shows, the button after Custom Color returns to the icons
			const backLabel = localize('appearanceBackToIcons', "Back to Icons");
			this.backToIcons = this.colorRow.addButton(backLabel, backLabel, 'appearance-back-to-icons', () => this.dismissCustomColor());
			dom.append(this.backToIcons, renderIcon(Codicon.arrowLeft)).setAttribute('aria-hidden', 'true');
			this.customColor.setAttribute('aria-controls', this.colorSection.id);
			this.customColorShown = customColorShown.bindTo(this._register(services.contextKeyService.createScoped(this.domNode)));
			// Escape from the color picker returns to the icons, on the Custom Color button that showed it
			this._register(dom.addDisposableListener(this.domNode, dom.EventType.KEY_DOWN, e => {
				if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && !hasModifier(e) && this.dismissCustomColor()) {
					dom.EventHelper.stop(e, true);
				}
			}));
			this._register(dom.addDisposableListener(this.customColor, dom.EventType.KEY_DOWN, e => {
				if (hasModifier(e)) {
					return;
				}
				if (e.key === 'Enter' || e.key === ' ') {
					dom.EventHelper.stop(e, true);
					this.customColor?.click();
				} else if (e.key === 'ArrowDown') {
					dom.EventHelper.stop(e, true);
					this.showView('color', false);
					this.editor?.focus();
				} else if (e.key === 'ArrowLeft') {
					dom.EventHelper.stop(e, true);
					// The checked color, else, with a custom color, the color just before Custom Color
					const cells = this.colorRow.elements;
					(cells.find(cell => cell.getAttribute('aria-checked') === 'true') ?? cells.at(-1))?.focus();
				}
			}));
		}
		this.showView('icon', false);
		this.update();
		this.layout();
	}

	private createSection(container: HTMLElement, className: string, label: string): HTMLElement {
		return dom.append(container, dom.$(`.appearance-section.${className}`, { id: generateUuid(), role: 'group', 'aria-label': label }));
	}

	private createSearch(): AppearanceIconSearch {
		const search = this._register(new AppearanceIconSearch(this.iconSection, this.model, this.delegate, this.services, this.groupId));
		this._register(dom.addDisposableListener(search.domNode, dom.EventType.KEY_DOWN, e => {
			if (e.key === 'ArrowUp' && !hasModifier(e) && !e.isComposing && dom.getActiveElement() === search.picker.searchBox.inputElement) {
				dom.EventHelper.stop(e, true);
				this.colorRow.focus();
			}
		}, true));
		search.update();
		return search;
	}

	/** Shows the icon search or the custom color picker in the shared area, optionally moving focus into it. */
	private showView(view: AppearanceDetailView, focus: boolean): void {
		const active = dom.getActiveElement();
		const hiding = view === 'icon' ? this.colorSection : this.iconSection;
		const focusWasHidden = !!active && !!hiding?.contains(active);
		this.view = view;
		this.domNode.classList.toggle('custom-color', view === 'color');
		this.customColorShown?.set(view === 'color');
		this.outsidePress.value = view === 'color' ? this.onPressOutsideColor() : undefined;
		this.customColor?.setAttribute('aria-expanded', `${view === 'color'}`);
		if (this.backToIcons) {
			this.backToIcons.hidden = view !== 'color';
		}
		for (const [section, shown] of [[this.iconSection, view === 'icon'], [this.colorSection, view === 'color']] as const) {
			if (section) {
				section.inert = !shown;
				section.classList.toggle('inactive', !shown);
			}
		}
		if (view === 'color') {
			this.editor?.layout();
		}
		if (focus || focusWasHidden) {
			this.focusDetail();
		}
	}

	private onPressOutsideColor(): IDisposable {
		// Let the buttons that dismiss the picker handle their own click before hiding it.
		return dom.addDisposableListener(dom.getWindow(this.domNode).document, dom.EventType.POINTER_DOWN, e => {
			const target = e.target as Node | null;
			if (this.colorSection?.contains(target) || this.customColor?.contains(target) || this.backToIcons?.contains(target)) {
				return;
			}
			const active = dom.getActiveElement();
			if (this.colorSection?.contains(active)) {
				this.dismissCustomColor();
			} else {
				this.showIcons();
			}
		}, true);
	}

	/** Focuses the shown area: the icon search, or the custom color picker. */
	private focusDetail(): void {
		if (this.view === 'color') {
			this.editor?.focus();
		} else {
			this.search.focus();
		}
	}

	/** Returns to the icon search, for example when the host shows the choices again. */
	showIcons(): void {
		this.showView('icon', false);
	}

	dismissCustomColor(): boolean {
		if (this.view !== 'color') {
			return false;
		}
		this.customColor?.focus();
		this.showIcons();
		return true;
	}

	private update(): void {
		const { model } = this;
		describe(this.colorRow.group, model.color === mixedAppearanceValue ? localize('mixedColors', "The selected items use different colors.") : undefined);
		this.colorRow.update();
		if (this.customColor) {
			// Any single color outside the presets is a custom color
			const color = model.color;
			const custom = typeof color === 'string' && !model.options.palette.some(preset => preset.id === color);
			this.customColor.classList.toggle('checked', custom);
			// No color in the radio group is checked then, so the button says that it holds the current color
			describe(this.customColor, custom ? localize('customColorSelected', "Selected: {0}", color) : undefined);
		}
		this.editor?.update();
		this.search.update();
	}

	private resetProperty(property: AppearanceCustomizationProperty, event: globalThis.Event | undefined): void {
		const reset = this.model.options.resetProperty;
		if (!reset) {
			return;
		}
		this.model.interact(event);
		resetAppearanceProperty(this.model, property);
		this.focusRow(property);
	}

	setAccessibleViewOpen(open: boolean): void {
		this.editor?.setAccessibleViewOpen(open);
	}

	/** Focuses the control of {@link property}, for example when its label is clicked. */
	focusRow(property: AppearanceCustomizationProperty): void {
		if (property === 'icon') {
			this.showView('icon', true);
		} else {
			this.colorRow.focus();
		}
	}

	get preferredWidth(): number {
		// The color presets, with Default, Custom Color and Back to Icons, over whole columns of icons that leave no gap
		// before the scrollbar
		const presets = (this.model.options.palette.length + (this.customColor ? 3 : 1)) * (presetSize + iconGap);
		const icons = Math.max(Math.ceil(presets / (iconSize + iconGap)), iconColumns) * (iconSize + iconGap);
		return Math.max(presets, icons);
	}

	/** While disabled, for example while the host saves, the choices can be neither focused nor used. */
	setEnabled(enabled: boolean): void {
		this.domNode.inert = !enabled;
		this.domNode.classList.toggle('disabled', !enabled);
	}

	layout(iconGridBottom?: number): void {
		this.search.layout(iconGridBottom);
		this.editor?.layout();
	}

	override dispose(): void {
		super.dispose();
		this.domNode.remove();
	}
}

export function getAppearanceAccessibleContent(model: AppearanceCustomizationModel, type: AccessibleViewType): string {
	if (type === AccessibleViewType.Help) {
		const { customColor, emoji } = model.options.capabilities;
		return [
			localize('appearanceHelp', "Change the color and icon of this item."),
			localize('appearanceFormHelp', "The form opens on the selected color; Shift+Tab reaches the name. Use Tab to move through the form, and the arrow keys within the color presets or the icon grid to select a choice in the draft. Save or Create applies it. The first color and the first icon are the defaults."),
			...customColor ? [localize('appearanceFormColorHelp', "Custom Color shows the color picker in place of the icons. Activate Back to Icons, after Custom Color, or press Escape to return to the icons. Press Enter or F2 on the hex color to edit it, then Enter to apply or Escape to cancel. Tab reaches the color field: Left and Right change saturation, Up and Down change brightness. At the next Tab stop, Up and Down move the hue dial up and down.")] : [],
			...emoji ? [localize('appearanceFormIconHelp', "Enter one emoji in the icon search to use it immediately. With an emoji, the color applies to the label.")] : [],
		].join('\n');
	}
	const icon = model.icon === mixedAppearanceValue ? localize('mixed', "Mixed") : model.icon ?? localize('defaultIcon', "Default");
	const color = model.color === mixedAppearanceValue ? localize('mixed', "Mixed")
		: [...model.options.palette, ...model.options.otherColors ?? []].find(color => color.id === model.color)?.label ?? model.color ?? localize('defaultColor', "Default");
	return [
		localize('appearanceColorValue', "Color: {0}", color),
		localize('appearanceIconValue', "Icon: {0}", icon),
	].join('\n');
}

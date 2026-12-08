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
import { IMenuContent, IMenuContentDelegate } from '../../../base/browser/ui/menu/menu.js';
import { Codicon } from '../../../base/common/codicons.js';
import { Color, HSVA } from '../../../base/common/color.js';
import { KeyCode } from '../../../base/common/keyCodes.js';
import { Disposable, DisposableStore } from '../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../base/common/themables.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { ColorPickerModel } from '../../../editor/contrib/colorPicker/browser/colorPickerModel.js';
import { ColorPickerWidgetType } from '../../../editor/contrib/colorPicker/browser/colorPickerParticipantUtils.js';
import { ColorPickerWidget } from '../../../editor/contrib/colorPicker/browser/colorPickerWidget.js';
import { localize } from '../../../nls.js';
import { AccessibleViewType } from '../../../platform/accessibility/browser/accessibleView.js';
import { IContextKeyService, RawContextKey } from '../../../platform/contextkey/common/contextkey.js';
import { IHoverService } from '../../../platform/hover/browser/hover.js';
import { KeybindingsRegistry, KeybindingWeight } from '../../../platform/keybinding/common/keybindingsRegistry.js';
import { defaultInputBoxStyles } from '../../../platform/theme/browser/defaultStyles.js';
import { asCssVariable } from '../../../platform/theme/common/colorRegistry.js';
import { getIconRegistry } from '../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { getAppearanceIconKind, normalizeHexColor, toSingleEmoji } from '../../common/appearanceCustomization/appearanceValue.js';
import { getPickableIcons } from '../../services/userDataProfile/browser/iconPicker.js';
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

/** Size of an icon option and of a preset. */
const iconSize = 32;
const iconGap = 2;

/** What the panel needs to show again as it was, for example after the accessible view closes it. */
export interface IAppearancePanelState {
	/** Index of the focused control among the panel's focusable controls, or -1. */
	readonly focusIndex: number;
	readonly search?: string;
	/** Index of the active option in the filtered icon grid. */
	readonly activeIcon?: number;
	/** Hex text that was being edited and is not applied. */
	readonly hexDraft?: string;
	/** The section the combined panel shows below its rows. */
	readonly expanded?: AppearanceCustomizationProperty;
	/** The focused preset of the combined panel, which is the tab stop of its row. */
	readonly preset?: { readonly row: AppearanceCustomizationProperty; readonly index: number };
}

/** Icons offered as presets in the combined panel; More Icons searches all of them. */
const presetIcons: readonly ThemeIcon[] = [Codicon.githubAlt, Codicon.lightbulb, Codicon.bell, Codicon.beaker, Codicon.book, Codicon.symbolMethod, Codicon.heart, Codicon.globe];
/** Height of six rows of the icon grid. */
const iconGridHeight = (iconSize + iconGap) * 6;
/** {@link IconSelectBox.layout} reserves this height for its search field. */
const iconSearchHeight = 40;

class AppearanceIconSelectBox extends IconSelectBox {
	/**
	 * With {@link selectionFollowsFocus}, moving through the icon grid selects the focused icon, as in a form
	 * whose own Save applies the choice. Moving through results from the search field only focuses them.
	 */
	constructor(options: IIconSelectBoxOptions, selectionFollowsFocus: boolean) {
		super(options);
		if (!selectionFollowsFocus) {
			return;
		}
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

function appendIcon(element: HTMLElement, icon: ThemeIcon): void {
	dom.append(element, renderIcon(icon)).setAttribute('aria-hidden', 'true');
}

function appendInk(element: HTMLElement, colorId: string): void {
	const ink = dom.append(element, dom.$('span.appearance-swatch-ink', { 'aria-hidden': 'true' }));
	ink.style.backgroundColor = asCssVariable(colorId);
}

function isDisabled(element: HTMLElement): boolean {
	return element.getAttribute('aria-disabled') === 'true';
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

/** Where focus goes for the arrow keys a row of presets does not handle itself. */
interface IAppearancePresetNavigation {
	/** Left on the first preset; like a submenu, it returns to the menu. */
	leave(): void;
	/** Up or Down on {@link element}. */
	moveVertically(element: HTMLElement, offset: 1 | -1): void;
}

/**
 * A row of presets: a radio group whose choices apply at once, with one of them in the tab order. Left and Right
 * move within the row, Home and End to its ends.
 */
class AppearancePresetRow extends Disposable {
	readonly domNode: HTMLElement;
	readonly group: HTMLElement;
	readonly header: HTMLElement | undefined;
	private readonly cells: HTMLButtonElement[] = [];
	private readonly checked = new Map<HTMLButtonElement, () => boolean>();
	private presetsVisible = true;

	constructor(
		container: HTMLElement,
		label: string,
		className: string,
		private readonly services: IAppearanceServices,
		private readonly groupId: string,
		private readonly navigation: IAppearancePresetNavigation,
		private readonly embedded = false,
	) {
		super();
		this.domNode = dom.append(container, dom.$(`.appearance-presets.${className}`));
		if (embedded) {
			this.header = dom.append(this.domNode, dom.$('.appearance-row-header'));
			dom.append(this.header, dom.$('span.appearance-row-label', undefined, label));
		}
		this.group = dom.append(this.domNode, dom.$('.appearance-preset-group', { role: 'radiogroup', 'aria-label': label }));
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.KEY_DOWN, e => this.onKeyDown(e)));
	}

	get elements(): readonly HTMLButtonElement[] {
		return this.cells.filter(cell => this.presetsVisible || cell.parentElement !== this.group);
	}

	setPresetsVisible(visible: boolean): void {
		this.presetsVisible = visible;
		dom.setVisibility(visible, this.group);
		this.update();
	}

	/** Adds a choice that is checked while {@link isChecked} holds and calls {@link run} when chosen. */
	addRadio(label: string, className: string, isChecked: () => boolean, run: (e: globalThis.Event) => void, hover?: string): HTMLButtonElement {
		const cell = this.addCell(createChoice(this.group, label, className, 'radio', this.services, this._store, this.groupId, hover), run);
		this.checked.set(cell, isChecked);
		if (this.embedded) {
			this._register(dom.addDisposableListener(cell, dom.EventType.FOCUS, run));
		}
		return cell;
	}

	/** Adds a button after the radio group, reached with the same arrow keys as the choices. */
	addButton(label: string, hover: string, className: string, run: (e: MouseEvent) => void): HTMLButtonElement {
		return this.addCell(createChoice(this.domNode, label, className, undefined, this.services, this._store, this.groupId, hover), run, this.embedded);
	}

	private addCell(cell: HTMLButtonElement, run: (e: MouseEvent) => void, independent = false): HTMLButtonElement {
		cell.tabIndex = independent ? 0 : -1;
		this._register(dom.addDisposableListener(cell, dom.EventType.CLICK, e => {
			// Choosing applies immediately and keeps the menu open, so the user can go on to the other property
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
			case 'ArrowLeft':
				if (index === 0) {
					dom.EventHelper.stop(e, true);
					this.navigation.leave();
					return;
				}
				target = index - 1;
				break;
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
		this.elements.find(cell => cell.tabIndex === 0)?.focus();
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
	/** Whether leaving the field applies it; not while the panel closes for the accessible view and keeps the draft. */
	private applyOnBlur = true;

	constructor(
		container: HTMLElement,
		private readonly model: AppearanceCustomizationModel,
		private readonly services: IAppearanceServices,
		moveVertically: (element: HTMLElement, offset: 1 | -1) => void,
	) {
		super();
		this.domNode = dom.append(container, dom.$('.appearance-color-editor'));
		this.header = dom.append(this.domNode, dom.$('.appearance-hex-header', { role: 'button', tabindex: '0' }));
		this.header.setAttribute('aria-description', localize('hexColorEditHint', "Press Enter or F2 to edit."));
		const icon = dom.append(this.header, renderIcon(Codicon.colorMode));
		icon.setAttribute('aria-hidden', 'true');
		this.headerValue = dom.append(this.header, dom.$('span.appearance-hex-value'));
		this.input = dom.append(this.domNode, dom.$<HTMLInputElement>('input.appearance-hex-input', { type: 'text', spellcheck: 'false', autocomplete: 'off' }));
		this.input.setAttribute('aria-label', localize('hexColor', "Hex color"));
		const inputContext = this._register(services.contextKeyService.createScoped(this.input));
		hexInputFocused.bindTo(inputContext).set(true);

		const pickerContainer = dom.append(this.domNode, dom.$('.appearance-picker'));
		const initial = this.currentColor() ?? Color.white;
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
			} else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
				dom.EventHelper.stop(e, true);
				moveVertically(this.header, e.key === 'ArrowDown' ? 1 : -1);
			}
		}));
		this._register(dom.addDisposableListener(this.input, dom.EventType.KEY_DOWN, e => {
			if (e.isComposing || e.keyCode === 229) {
				// The input method owns Enter and Escape until the composition ends
				e.stopPropagation();
				return;
			}
			if (e.key === 'Enter' || e.key === 'Escape') {
				// Escape cancels only the edit; the menu stays open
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
					switch (e.key) {
						case 'ArrowRight':
						case 'ArrowUp': h = Math.min(360, h + step); break;
						case 'ArrowLeft':
						case 'ArrowDown': h = Math.max(0, h - step); break;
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

	private currentHex(): string | undefined {
		const color = this.currentColor();
		return color && Color.Format.CSS.formatHex(color);
	}

	/** Turns the header into a text field showing {@link draft}, or the current hex color. */
	startEdit(draft?: string, focus = true): void {
		this.editing = true;
		this.applyOnBlur = true;
		this.input.value = draft ?? this.currentHex() ?? '';
		this.domNode.classList.add('editing');
		if (focus) {
			this.input.focus();
			this.input.select();
		}
	}

	private endEdit(apply: boolean, refocus: boolean, e: globalThis.Event): void {
		if (!this.editing) {
			return;
		}
		this.editing = false;
		const text = this.input.value.trim();
		const hex = normalizeHexColor(text.startsWith('#') ? text : `#${text}`);
		const current = this.currentHex();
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

	/** The text being edited, which leaving the field will then not apply, for the panel to show again. */
	keepDraft(): string | undefined {
		if (!this.editing) {
			return undefined;
		}
		this.applyOnBlur = false;
		return this.input.value;
	}

	update(): void {
		const color = this.currentColor();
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
		this.header.setAttribute('aria-label', hex ? localize('hexColorValue', "Hex color {0}", hex) : mixed ? localize('hexColorMixed', "Hex color, mixed") : localize('hexColorNotSet', "Hex color, not set"));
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
 * Searchable codicons; when supported, one emoji typed or pasted in the search, with a hint where the operating
 * system has an emoji picker.
 */
class AppearanceIconSearch extends Disposable {
	readonly domNode: HTMLElement;
	/** Hosts the select box, which insets its search and grid. */
	readonly iconsElement: HTMLElement;
	readonly picker: AppearanceIconSelectBox;

	constructor(container: HTMLElement, private readonly model: AppearanceCustomizationModel, delegate: IAppearanceCustomizationDelegate, services: IAppearanceServices, groupId: string, embedded: boolean) {
		super();
		const emoji = model.options.capabilities.emoji;
		this.domNode = dom.append(container, dom.$('.appearance-icon-search'));
		this.iconsElement = dom.append(this.domNode, dom.$('.appearance-icons'));
		this.picker = this._register(new AppearanceIconSelectBox({
			icons: getPickableIcons(),
			resolveAlias: id => {
				const icon = getIconRegistry().getIcon(id);
				return id !== 'blank' && icon?.id === id ? icon : undefined;
			},
			// Icons match by their metadata too, such as "alarm" for bell, as in the other icon pickers
			getIconSearchTerms: getCodiconSearchTerms,
			iconSize,
			iconGap,
			inputBoxStyles: defaultInputBoxStyles,
			placeholder: emoji ? localize('searchIconsOrEmoji', "Search icons or enter an emoji") : localize('searchIcons', "Search icons"),
			// The placeholder already says what the search does
			tooltip: '',
			hoverDelegate: services.hoverService,
			hoverLifecycleOptions: { groupId },
			// One emoji in the search is offered first; an empty search leads with the current emoji
			getTextItems: (filter, current) => {
				if (!emoji) {
					return [];
				}
				const text = toSingleEmoji(filter) ?? (!filter && current !== undefined && getAppearanceIconKind(current) === 'emoji' ? current : undefined);
				return text ? [{ text, label: localize('emojiOption', "Emoji: {0}", text) }] : [];
			},
		}, embedded));
		dom.append(this.iconsElement, this.picker.domNode);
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

		const emojiPicker = emoji ? delegate.emojiPicker : undefined;
		if (emojiPicker) {
			const hint = dom.append(this.domNode, dom.$('.appearance-description.appearance-emoji-hint', { id: `${generateUuid()}-emoji-hint` },
				localize('emojiPickerHint', "Emoji picker: {0}", emojiPicker.shortcut)));
			this.picker.searchBox.inputElement.setAttribute('aria-describedby', hint.id);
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
		const icon = this.model.icon;
		this.picker.setCurrent(typeof icon === 'string' ? icon : undefined);
	}

	/** Whether an operating system emoji picker may be inserting into the search. */
	retainOnWindowBlur(): boolean {
		const input = this.picker.searchBox.inputElement;
		return this.model.options.capabilities.emoji && dom.getActiveElement(input.ownerDocument) === input;
	}

	saveState(): Pick<IAppearancePanelState, 'search' | 'activeIcon'> {
		return {
			search: this.picker.searchBox.value,
			activeIcon: this.picker.getFocus()[0],
		};
	}

	restoreState(state: IAppearancePanelState): void {
		if (state.search) {
			this.picker.searchBox.value = state.search;
		}
		if (state.activeIcon !== undefined) {
			this.picker.setFocus(state.activeIcon);
		}
	}

	focus(): void {
		this.picker.focus();
	}

	/** Lays out the search and a grid of at most {@link gridHeight}. */
	layout(gridHeight: number): void {
		const width = this.iconsElement.clientWidth;
		if (width) {
			this.picker.layout(new dom.Dimension(width, gridHeight + iconSearchHeight));
		}
	}
}

/** Lays out {@link search} so that, within the window, its grid shows up to six rows. */
function layoutIconSearch(panel: HTMLElement, search: AppearanceIconSearch): void {
	if (!panel.isConnected) {
		return;
	}
	const zoom = dom.getDomNodeZoomLevel(panel);
	const others = panel.offsetHeight - search.picker.domNode.offsetHeight;
	const available = Math.floor(dom.getWindow(panel).innerHeight / zoom) - others - iconSearchHeight;
	search.layout(Math.max(36, Math.min(iconGridHeight, available)));
}

abstract class AppearancePanel extends Disposable implements IMenuContent {
	readonly domNode: HTMLElement;
	protected readonly groupId = generateUuid();
	private restoredFocus: number | undefined;

	constructor(
		container: HTMLElement,
		label: string,
		protected readonly model: AppearanceCustomizationModel,
		protected readonly delegate: IAppearanceCustomizationDelegate,
		protected readonly menu: IMenuContentDelegate,
		protected readonly services: IAppearanceServices,
		readonly embedded: boolean,
	) {
		super();
		// Embedded in a host's form, the panel is one of its groups of fields; in a menu, it is a dialog of its own
		this.domNode = dom.append(container, dom.$('.appearance-panel.appearance-combined-panel', { role: embedded ? 'group' : 'dialog', 'aria-label': label, tabindex: embedded ? undefined : '-1' }));
		this.domNode.classList.toggle('embedded', embedded);
		this.domNode.dataset.appearanceProperty = 'combined';
		if (delegate.accessibilityHint) {
			this.domNode.setAttribute('aria-description', delegate.accessibilityHint);
		}
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.KEY_DOWN, e => this.onKeyDown(e)));
		this._register(model.onDidChange(() => this.update()));
		this._register(services.themeService.onDidColorThemeChange(() => this.update()));
	}

	protected onKeyDown(e: KeyboardEvent): void {
		handleAccessibilityKeys(e, this.delegate);
		if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) {
			return;
		}
		// A menu's panel keeps Tab within it; an embedded panel's controls are in its host's tab order
		if (e.key === 'Tab' && !this.embedded) {
			const focusable = this.getFocusable();
			const index = focusable.indexOf(dom.getActiveElement() as HTMLElement);
			if (focusable.length && (index < 0 || (e.shiftKey ? index === 0 : index === focusable.length - 1))) {
				dom.EventHelper.stop(e, true);
				focusable[e.shiftKey ? focusable.length - 1 : 0].focus();
			}
		}
	}

	private getFocusable(): HTMLElement[] {
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- the panel owns this subtree, including focusables created by the reused icon picker
		return Array.from(this.domNode.querySelectorAll<HTMLElement>('button, input, [tabindex="0"]')).filter(element =>
			element.tabIndex >= 0 && !(element as HTMLButtonElement).disabled && !isDisabled(element) && element.getClientRects().length > 0);
	}

	/**
	 * Captures the focused control and unapplied input, so the panel can be shown again as it was. The panel is about
	 * to close: a hex color being edited is kept as a draft rather than applied when focus leaves it.
	 */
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
 * Both properties in one panel: a row of preset colors above a row of preset icons. Each row ends with Reset to Default
 * for its property and, where there are more choices, More, which expands them below the rows: the hex color and the
 * editor color picker, or the icon search. One section is expanded at a time.
 */
export class AppearanceCombinedPanel extends AppearancePanel {
	private readonly colorRow: AppearancePresetRow;
	private readonly iconRow: AppearancePresetRow;
	private readonly divider: HTMLElement;
	private readonly colorSection: HTMLElement | undefined;
	private readonly colorMore: HTMLButtonElement | undefined;
	private readonly iconSection: HTMLElement;
	private readonly iconMore: HTMLButtonElement;
	private editor: AppearanceColorEditor | undefined;
	private search: AppearanceIconSearch | undefined;
	private expanded: AppearanceCustomizationProperty | undefined;
	private restoredPreset: IAppearancePanelState['preset'];

	/**
	 * @param embedded Whether the panel is part of a host's form, such as the Group editor's, rather than a menu's flyout:
	 * it is a group in the host's tab order, and Left on the first preset stays put.
	 */
	constructor(container: HTMLElement, model: AppearanceCustomizationModel, delegate: IAppearanceCustomizationDelegate, menu: IMenuContentDelegate, services: IAppearanceServices, embedded = false) {
		super(container, localize('appearance', "Appearance"), model, delegate, menu, services, embedded);
		const resetHover = localize('resetToDefault', "Reset to Default");
		const moreHover = localize('more', "More");

		this.colorRow = this._register(new AppearancePresetRow(this.domNode, localize('color', "Color"), 'appearance-swatches', services, this.groupId, {
			leave: () => embedded ? undefined : menu.close(),
			moveVertically: (element, offset) => {
				if (offset === 1) {
					if (embedded && this.expanded === 'color') {
						this.editor?.focus();
					} else {
						this.focusPreset(this.iconRow, this.colorRow.elements.indexOf(element as HTMLButtonElement));
					}
				}
			},
		}, embedded));
		for (const color of model.options.palette) {
			appendInk(this.colorRow.addRadio(color.label, 'appearance-swatch', () => model.color === color.id, e => {
				if (e.type !== 'focus') {
					model.interact(e);
				}
				model.apply({ color: color.id });
			}), color.id);
		}
		if (!embedded) {
			appendIcon(this.colorRow.addRadio(localize('resetColor', "Reset Color to Default"), 'appearance-reset', () => model.isDefaultProperty('color'), e => {
				model.interact(e);
				model.resetProperty('color');
			}, resetHover), Codicon.circleSlash);
		}

		this.iconRow = this._register(new AppearancePresetRow(this.domNode, localize('icon', "Icon"), 'appearance-icon-presets', services, this.groupId, {
			leave: () => embedded ? undefined : menu.close(),
			moveVertically: (element, offset) => {
				if (offset === -1) {
					this.focusPreset(this.colorRow, this.iconRow.elements.indexOf(element as HTMLButtonElement));
				} else if (!embedded && this.expanded === 'color') {
					this.editor?.focus();
				} else if (this.expanded === 'icon') {
					this.search?.focus();
				}
			},
		}, embedded));
		for (const icon of presetIcons) {
			appendIcon(this.iconRow.addRadio(icon.id, 'appearance-icon-preset', () => model.icon === icon.id, e => {
				if (e.type !== 'focus') {
					model.interact(e);
				}
				model.apply({ icon: icon.id });
			}), icon);
		}
		if (!embedded) {
			appendIcon(this.iconRow.addRadio(localize('resetIcon', "Reset Icon to Default"), 'appearance-reset', () => model.isDefaultProperty('icon'), e => {
				model.interact(e);
				model.resetProperty('icon');
			}, resetHover), Codicon.circleSlash);
		}

		this.divider = dom.append(this.domNode, dom.$('.appearance-divider', { 'aria-hidden': 'true' }));
		if (model.options.capabilities.customColor) {
			const label = localize('moreColors', "More Colors");
			this.colorSection = this.createSection('appearance-color-section', label);
			if (embedded) {
				this.colorRow.domNode.after(this.colorSection);
			}
			this.colorMore = this.createMore(this.colorRow, 'color', this.colorSection, label, moreHover);
		}
		const label = localize('moreIcons', "More Icons");
		this.iconSection = this.createSection('appearance-icon-section', label);
		this.iconMore = this.createMore(this.iconRow, 'icon', this.iconSection, label, moreHover);
		this.setExpanded(undefined);
		this.update();
	}

	private createSection(className: string, label: string): HTMLElement {
		return dom.append(this.domNode, dom.$(`.appearance-section.${className}`, { id: generateUuid(), role: 'group', 'aria-label': label }));
	}

	private createMore(row: AppearancePresetRow, property: AppearanceCustomizationProperty, section: HTMLElement, label: string, hover: string): HTMLButtonElement {
		const more = row.addButton(label, hover, 'appearance-more', e => {
			this.toggle(property);
			// After a click, typing and the OS emoji picker go to the search; from the keyboard (a click with no click
			// count), focus stays on the disclosure button
			if (e.detail > 0 && this.expanded === 'icon') {
				this.search?.focus();
			}
		});
		if (this.embedded) {
			row.header!.appendChild(more);
			dom.append(more, dom.$('span', undefined, label));
		}
		appendIcon(more, this.embedded ? Codicon.chevronDown : Codicon.ellipsis);
		more.setAttribute('aria-controls', section.id);
		if (this.embedded) {
			this._register(dom.addDisposableListener(more, dom.EventType.KEY_DOWN, e => {
				if (hasModifier(e)) {
					return;
				}
				if (e.key === 'Enter' || e.key === ' ') {
					dom.EventHelper.stop(e, true);
					more.click();
				} else if (e.key === 'ArrowDown') {
					dom.EventHelper.stop(e, true);
					if (this.expanded !== property) {
						this.toggle(property);
					}
					if (property === 'color') {
						this.editor?.focus();
					} else {
						this.search?.focus();
					}
				}
			}));
		}
		return more;
	}

	/** Focuses the preset in {@link row} at {@link index}, or its last one, so Up and Down keep the column. */
	private focusPreset(row: AppearancePresetRow, index: number): void {
		const cell = row.elements[Math.max(0, Math.min(index, row.elements.length - 1))];
		row.setTabStop(cell);
		cell?.focus();
	}

	private toggle(property: AppearanceCustomizationProperty): void {
		this.setExpanded(this.expanded === property ? undefined : property);
		// The panel grows or shrinks; the menu lays it out again so it stays within the window
		if (this.menu.layout) {
			this.menu.layout();
		} else {
			this.layout();
		}
	}

	private setExpanded(property: AppearanceCustomizationProperty | undefined): void {
		this.expanded = property;
		if (property === 'color' && this.colorSection && !this.editor) {
			this.editor = this._register(new AppearanceColorEditor(this.colorSection, this.model, this.services, (_element, offset) => {
				if (offset === -1) {
					(this.embedded ? this.colorRow : this.iconRow).focus();
				} else if (this.embedded) {
					this.iconRow.focus();
				}
			}));
			this.editor.update();
		} else if (property === 'icon' && !this.search) {
			this.search = this.createSearch();
		}
		this.colorMore?.setAttribute('aria-expanded', `${property === 'color'}`);
		this.iconMore.setAttribute('aria-expanded', `${property === 'icon'}`);
		dom.setVisibility(!this.embedded && property !== undefined, this.divider);
		if (this.embedded) {
			this.iconRow.setPresetsVisible(property !== 'icon');
		}
		if (this.colorSection) {
			dom.setVisibility(property === 'color', this.colorSection);
		}
		dom.setVisibility(property === 'icon', this.iconSection);
	}

	private createSearch(): AppearanceIconSearch {
		const search = this._register(new AppearanceIconSearch(this.iconSection, this.model, this.delegate, this.services, this.groupId, this.embedded));
		// The search is the top of its section; Up returns to the icon presets above it, as Up from the grid returns to the search
		this._register(dom.addDisposableListener(search.domNode, dom.EventType.KEY_DOWN, e => {
			if (e.key === 'ArrowUp' && !hasModifier(e) && !e.isComposing && dom.getActiveElement() === search.picker.searchBox.inputElement) {
				dom.EventHelper.stop(e, true);
				(this.embedded ? this.iconMore : this.iconRow).focus();
			}
		}, true));
		search.update();
		return search;
	}

	protected update(): void {
		const { model } = this;
		describe(this.colorRow.group, model.color === mixedAppearanceValue ? localize('mixedColors', "The selected items use different colors.") : undefined);
		describe(this.iconRow.group, model.icon === mixedAppearanceValue ? localize('mixedIcons', "The selected items use different icons.") : undefined);
		this.colorRow.update();
		this.iconRow.update();
		this.editor?.update();
		this.search?.update();
	}

	override retainOnWindowBlur(): boolean {
		return this.expanded === 'icon' && !!this.search?.retainOnWindowBlur();
	}

	protected override saveControls(): Omit<IAppearancePanelState, 'focusIndex'> {
		const active = dom.getActiveElement() as HTMLButtonElement;
		const row = this.colorRow.elements.includes(active) ? 'color' : this.iconRow.elements.includes(active) ? 'icon' : undefined;
		return {
			expanded: this.expanded,
			hexDraft: this.editor?.keepDraft(),
			...this.search?.saveState(),
			preset: row && { row, index: this.getRow(row).elements.indexOf(active) },
		};
	}

	protected override restoreControls(state: IAppearancePanelState): void {
		this.restoredPreset = state.preset;
		this.setExpanded(state.expanded);
		if (state.hexDraft !== undefined) {
			// Restoring shows the draft as it was; it must not apply a color the user did not commit
			this.editor?.startEdit(state.hexDraft, false);
		}
		this.search?.restoreState(state);
	}

	private getRow(property: AppearanceCustomizationProperty): AppearancePresetRow {
		return property === 'color' ? this.colorRow : this.iconRow;
	}

	/** Focuses the presets of {@link property}, for example when a host's label for the row is clicked. */
	focusRow(property: AppearanceCustomizationProperty): void {
		if (this.embedded && property === 'icon' && this.expanded === 'icon') {
			this.search?.focus();
		} else {
			this.getRow(property).focus();
		}
	}

	get preferredWidth(): number {
		const columns = Math.max(this.model.options.palette.length, presetIcons.length);
		return columns * iconSize + (columns - 1) * iconGap;
	}

	/** While disabled, for example while the host saves, the choices can be neither focused nor used. */
	setEnabled(enabled: boolean): void {
		this.domNode.inert = !enabled;
		this.domNode.classList.toggle('disabled', !enabled);
	}

	focus(selectFirst?: boolean): void {
		this.layout();
		if (selectFirst === false) {
			this.domNode.focus();
			return;
		}
		// The saved focus index counts the focused preset as its row's tab stop
		const preset = this.restoredPreset;
		this.restoredPreset = undefined;
		if (preset) {
			this.getRow(preset.row).setTabStop(this.getRow(preset.row).elements[preset.index]);
		}
		if (!this.focusRestored()) {
			this.getRow(this.model.options.initialControl === 'icon' ? 'icon' : 'color').focus();
		}
	}

	layout(): void {
		if (this.expanded === 'color') {
			this.editor?.layout();
		} else if (this.expanded === 'icon' && this.search) {
			if (this.embedded) {
				this.search.layout(iconGridHeight);
			} else {
				layoutIconSearch(this.domNode, this.search);
			}
		}
	}
}

export function getAppearanceAccessibleContent(model: AppearanceCustomizationModel, type: AccessibleViewType, embedded = false): string {
	if (type === AccessibleViewType.Help) {
		const { customColor, emoji } = model.options.capabilities;
		return [
			localize('appearanceHelp', "Change the color and icon of this item."),
			...embedded ? [
				localize('appearanceFormHelp', "Use Tab to move through the form, and the arrow keys within a preset row or icon grid. Moving focus selects a choice in the draft; Save or Create applies it. More Icons expands the icon search. Reset to Default clears both color and icon."),
				...customColor ? [localize('appearanceFormColorHelp', "More Colors expands the color picker. Press Enter or F2 on the hex color to edit it, then Enter to apply or Escape to cancel. Tab reaches the color field: Left and Right change saturation, Up and Down change brightness. The next Tab stop adjusts hue with the arrow keys.")] : [],
				...emoji ? [localize('appearanceFormIconHelp', "Enter one emoji in the icon search to use it immediately. With an emoji, the color applies to the label.")] : [],
			] : [
				localize('appearanceCombinedHelpMenu', "In a menu, Appearance opens its choices beside the menu. Press Right, Enter or Space on the item, or hover it. Escape, or Left on the first choice of a row, returns to the menu. Commands and native menus open the choices on their own, and Escape closes them."),
				localize('appearanceCombinedHelpRows', "The first row offers preset colors and the second preset icons. Use the Left and Right arrow keys to move within a row and the Up and Down arrow keys to move between rows. Choices apply immediately and stay open. Each row ends with Reset to Default, which clears only that property, and More where there are more choices."),
				...customColor ? [localize('appearanceCombinedHelpColor', "More Colors shows the hex color and the color picker below the rows; press Down or Tab to reach them. Press Enter or F2 on the hex color to type a hex color, then Enter to apply it or Escape to cancel.")] : [],
				emoji
					? localize('appearanceCombinedHelpIcons', "More Icons shows an icon search below the rows: search icons and choose one from the grid, or type or paste one emoji to use it right away. With an emoji icon, the color applies to the label.")
					: localize('appearanceCombinedHelpIconsOnly', "More Icons shows an icon search below the rows: search icons and choose one from the grid."),
			],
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

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './iconSelectBox.css';
import * as dom from '../../dom.js';
import { StandardKeyboardEvent } from '../../keyboardEvent.js';
import { status } from '../aria/aria.js';
import { IInputBoxStyles, InputBox } from '../inputbox/inputBox.js';
import { DomScrollableElement } from '../scrollbar/scrollableElement.js';
import { Emitter } from '../../../common/event.js';
import { equals } from '../../../common/arrays.js';
import { IDisposable, DisposableStore, Disposable, MutableDisposable } from '../../../common/lifecycle.js';
import { ThemeIcon } from '../../../common/themables.js';
import { localize } from '../../../../nls.js';
import { IMatch } from '../../../common/filters.js';
import { ScrollbarVisibility } from '../../../common/scrollable.js';
import { HighlightedLabel } from '../highlightedlabel/highlightedLabel.js';
import { KeyCode } from '../../../common/keyCodes.js';
import { HoverStyle, IHoverDelegate2, IHoverLifecycleOptions } from '../hover/hover.js';

export interface IIconSelectBoxOptions {
	readonly icons: ThemeIcon[];
	/** Allows a stored or explicitly searched alias without duplicating glyphs in the browsing catalog. */
	readonly resolveAlias?: (id: string) => ThemeIcon | undefined;
	readonly inputBoxStyles: IInputBoxStyles;
	/** Placeholder of the search field. Defaults to "Search icons". */
	readonly placeholder?: string;
	/** Hover of the search field. Defaults to the placeholder; an empty string shows no hover. */
	readonly tooltip?: string;
	readonly showIconInfo?: boolean;
	readonly hoverDelegate?: Pick<IHoverDelegate2, 'setupDelayedHover'>;
	readonly hoverLifecycleOptions?: IHoverLifecycleOptions;
	/** Width and height of each icon option in pixels. Defaults to 36. */
	readonly iconSize?: number;
	/** Minimum spacing between icon options, with half that space at the grid edges. Defaults to zero. */
	readonly iconGap?: number;
	/**
	 * Returns text options, such as an emoji typed in the search, to show before the icons that match `filter`.
	 * `current` is the identifier passed to {@link IconSelectBox.setCurrent}. Selecting a text option fires
	 * {@link IconSelectBox.onDidSelectText} rather than {@link IconSelectBox.onDidSelect}.
	 */
	readonly getTextItems?: (filter: string, current: string | undefined) => readonly IIconSelectBoxTextItem[];
	/** Additional searchable terms for an icon, without highlighting those terms in the icon name. */
	readonly getIconSearchTerms?: (icon: ThemeIcon) => readonly string[] | undefined;
}

/** A text glyph, such as an emoji, offered as an option alongside the icons. */
export interface IIconSelectBoxTextItem {
	/** The glyph shown by the option; it is also the identifier that {@link IconSelectBox.setCurrent} matches. */
	readonly text: string;
	/** The accessible name and hover of the option. */
	readonly label: string;
}

type IconSelectBoxItem =
	| { readonly icon: ThemeIcon; readonly text?: undefined; readonly highlightMatches?: IMatch[] }
	| { readonly icon?: undefined; readonly text: IIconSelectBoxTextItem; readonly highlightMatches?: undefined };

type IRenderedIconItem = IconSelectBoxItem & { readonly element: HTMLElement };

function getItemId(item: IconSelectBoxItem): string {
	return item.icon ? item.icon.id : item.text.text;
}

export class IconSelectBox extends Disposable {

	private static InstanceCount = 0;
	readonly domId = `icon_select_box_id_${++IconSelectBox.InstanceCount}`;

	readonly domNode: HTMLElement;

	private _onDidSelect = this._register(new Emitter<ThemeIcon>());
	readonly onDidSelect = this._onDidSelect.event;

	private _onDidSelectText = this._register(new Emitter<IIconSelectBoxTextItem>());
	/** Fires when a text option from {@link IIconSelectBoxOptions.getTextItems} is selected. */
	readonly onDidSelectText = this._onDidSelectText.event;

	private renderedIcons: IRenderedIconItem[] = [];

	private focusedItemIndex: number = 0;
	private currentIconId: string | undefined;
	private currentAlias: ThemeIcon | undefined;
	private readonly iconsDisposables = this._register(new MutableDisposable<IDisposable>());
	private numberOfElementsPerRow: number = 1;
	private dimension: dom.Dimension | undefined;

	protected inputBox: InputBox | undefined;
	private scrollableElement: DomScrollableElement | undefined;
	private iconsContainer: HTMLElement | undefined;
	private iconIdElement: HighlightedLabel | undefined;
	private readonly iconContainerWidth: number;
	private readonly iconContainerHeight: number;

	constructor(
		private readonly options: IIconSelectBoxOptions,
	) {
		super();
		this.iconContainerWidth = this.iconContainerHeight = options.iconSize ?? 36;
		this.domNode = dom.$('.icon-select-box');
		this._register(this.create());
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.KEY_DOWN, event => this.onKeyDown(event)));
	}

	private onKeyDown(event: KeyboardEvent): void {
		const key = new StandardKeyboardEvent(event).keyCode;
		const inputFocused = this.inputBox?.hasFocus();
		if (inputFocused && (key === KeyCode.LeftArrow || key === KeyCode.RightArrow || key === KeyCode.Home || key === KeyCode.End)) {
			event.stopPropagation();
			return;
		}
		if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
			return;
		}
		if (inputFocused && key !== KeyCode.DownArrow && key !== KeyCode.UpArrow && key !== KeyCode.Enter) {
			return;
		}
		switch (key) {
			case KeyCode.DownArrow: this.focusNextRow(); break;
			case KeyCode.UpArrow: this.focusPreviousRow(); break;
			case KeyCode.RightArrow: this.focusNext(); break;
			case KeyCode.LeftArrow: this.focusPrevious(); break;
			case KeyCode.Home: this.focusFirst(); break;
			case KeyCode.End: this.focusLast(); break;
			case KeyCode.Enter:
			case KeyCode.Space:
				if (this.focusedItemIndex >= 0) {
					this.setSelection(this.focusedItemIndex);
				}
				break;
			default: return;
		}
		dom.EventHelper.stop(event, true);
	}

	private create(): IDisposable {
		const disposables = new DisposableStore();

		const iconSelectBoxContainer = dom.append(this.domNode, dom.$('.icon-select-box-container'));
		iconSelectBoxContainer.style.margin = '10px 15px';

		const iconSelectInputContainer = dom.append(iconSelectBoxContainer, dom.$('.icon-select-input-container'));
		iconSelectInputContainer.style.paddingBottom = '10px';
		this.inputBox = disposables.add(new InputBox(iconSelectInputContainer, undefined, {
			placeholder: this.options.placeholder ?? localize('iconSelect.placeholder', "Search icons"),
			tooltip: this.options.tooltip,
			ariaLabel: localize('iconSelect.search', "Search icons"),
			inputBoxStyles: this.options.inputBoxStyles,
		}));

		const iconsContainer = this.iconsContainer = dom.$('.icon-select-icons-container', { id: `${this.domId}_icons` });
		iconsContainer.role = 'listbox';
		iconsContainer.ariaLabel = localize('iconSelect.icons', "Icons");
		iconsContainer.tabIndex = 0;
		if (this.options.iconGap) {
			iconsContainer.classList.add('spaced');
			iconsContainer.style.gap = `${this.options.iconGap}px`;
			iconsContainer.style.paddingBlock = `${this.options.iconGap / 2}px`;
		}
		this.scrollableElement = disposables.add(new DomScrollableElement(iconsContainer, {
			useShadows: false,
			horizontal: ScrollbarVisibility.Hidden,
		}));
		dom.append(iconSelectBoxContainer, this.scrollableElement.getDomNode());

		if (this.options.showIconInfo) {
			this.iconIdElement = this._register(new HighlightedLabel(dom.append(dom.append(iconSelectBoxContainer, dom.$('.icon-select-id-container')), dom.$('.icon-select-id-label'))));
		}

		this.filterIcons();
		disposables.add(this.inputBox.onDidChange(() => this.filterIcons()));

		this.inputBox.inputElement.role = 'combobox';
		this.inputBox.inputElement.ariaHasPopup = 'listbox';
		this.inputBox.inputElement.ariaAutoComplete = 'list';
		this.inputBox.inputElement.ariaExpanded = 'true';
		this.inputBox.inputElement.setAttribute('aria-controls', iconsContainer.id);

		return disposables;
	}

	private filterIcons(): void {
		const filter = this.inputBox?.value ?? '';
		const icons: ThemeIcon[] = [];
		const matches: IMatch[][] = [];
		for (const icon of this.options.icons) {
			const match = this.matchesContiguous(filter, icon.id);
			if (match || this.options.getIconSearchTerms?.(icon)?.some(term => this.matchesContiguous(filter, term))) {
				icons.push(icon);
				matches.push(match ?? []);
			}
		}
		for (const alias of [this.currentAlias, filter ? this.options.resolveAlias?.(filter.toLowerCase()) : undefined]) {
			if (alias && !icons.some(icon => icon.id === alias.id)) {
				const match = this.matchesContiguous(filter, alias.id);
				if (match) {
					icons.push(alias);
					matches.push(match);
				}
			}
		}
		const items: IconSelectBoxItem[] = [
			...this.getTextItems(filter).map(text => ({ text })),
			...icons.map((icon, index) => ({ icon, highlightMatches: matches[index] })),
		];
		this.iconsDisposables.value = this.renderIcons(items, this.iconsContainer!);
		if (this.dimension) {
			this.layout(this.dimension);
		} else {
			this.scrollableElement?.scanDomNode();
		}
	}

	private getTextItems(filter: string): readonly IIconSelectBoxTextItem[] {
		return this.options.getTextItems?.(filter, this.currentIconId) ?? [];
	}

	private renderIcons(items: IconSelectBoxItem[], container: HTMLElement): IDisposable {
		const disposables = new DisposableStore();
		dom.clearNode(container);
		const focusedItem = this.renderedIcons[this.focusedItemIndex];
		let focusedIconIndex = 0;
		const renderedIcons: IRenderedIconItem[] = [];
		if (items.length) {
			for (let index = 0; index < items.length; index++) {
				const item = items[index];
				const { icon, text } = item;
				const iconContainer = dom.append(container, dom.$('.icon-container', { id: `${this.domId}_icons_${index}` }));
				iconContainer.style.width = `${this.iconContainerWidth}px`;
				iconContainer.style.height = `${this.iconContainerHeight}px`;
				if (this.options.hoverDelegate) {
					disposables.add(this.options.hoverDelegate.setupDelayedHover(iconContainer, {
						content: text ? text.label : localize('iconSelect.iconName', "Icon name: {0}", icon.id),
						style: HoverStyle.Pointer,
					}, this.options.hoverLifecycleOptions));
				} else {
					iconContainer.title = text ? text.label : icon.id;
				}
				iconContainer.role = 'option';
				iconContainer.ariaLabel = text ? text.label : icon.id;
				iconContainer.ariaSelected = 'false';
				iconContainer.setAttribute('aria-setsize', `${items.length}`);
				iconContainer.setAttribute('aria-posinset', `${index + 1}`);
				this.renderCurrent(iconContainer, getItemId(item));
				if (text) {
					dom.append(iconContainer, dom.$('span.icon-select-text', undefined, text.text)).ariaHidden = 'true';
				} else {
					dom.append(iconContainer, dom.$(ThemeIcon.asCSSSelector(icon))).ariaHidden = 'true';
				}
				renderedIcons.push({ ...item, element: iconContainer });

				disposables.add(dom.addDisposableListener(iconContainer, dom.EventType.CLICK, (e: MouseEvent) => {
					e.stopPropagation();
					this.setSelection(index);
				}));

				if (focusedItem && (text ? focusedItem.text?.text === text.text : icon === focusedItem.icon)) {
					focusedIconIndex = index;
				}
			}
		} else {
			const noResults = localize('iconSelect.noResults', "No results");
			dom.append(container, dom.$('.icon-no-results', undefined, noResults));
			if (this.renderedIcons.length > 0) {
				status(noResults);
			}
		}

		this.renderedIcons.splice(0, this.renderedIcons.length, ...renderedIcons);
		this.focusIcon(focusedIconIndex);

		return disposables;
	}

	private focusIcon(index: number): void {
		const existing = this.renderedIcons[this.focusedItemIndex];
		if (existing) {
			existing.element.classList.remove('focused');
			existing.element.ariaSelected = 'false';
		}

		index = this.renderedIcons.length === 0 ? -1 : Math.max(0, Math.min(index, this.renderedIcons.length - 1));
		this.focusedItemIndex = index;
		const renderedItem = this.renderedIcons[index];

		if (renderedItem) {
			renderedItem.element.classList.add('focused');
			renderedItem.element.ariaSelected = 'true';
		}
		if (this.iconsContainer) {
			if (renderedItem) {
				this.iconsContainer.setAttribute('aria-activedescendant', renderedItem.element.id);
			} else {
				this.iconsContainer.removeAttribute('aria-activedescendant');
			}
		}

		if (this.inputBox) {
			if (renderedItem) {
				this.inputBox.inputElement.setAttribute('aria-activedescendant', renderedItem.element.id);
			} else {
				this.inputBox.inputElement.removeAttribute('aria-activedescendant');
			}
		}

		if (this.iconIdElement) {
			if (renderedItem?.text) {
				this.iconIdElement.set(renderedItem.text.label);
			} else if (renderedItem?.icon) {
				const label = localize('iconSelect.iconName', "Icon name: {0}", renderedItem.icon.id);
				const offset = label.indexOf(renderedItem.icon.id);
				this.iconIdElement.set(label, renderedItem.highlightMatches?.map(match => ({ start: match.start + offset, end: match.end + offset })));
			} else {
				this.iconIdElement.set('');
			}
		}

		this.reveal(index);
	}

	private reveal(index: number): void {
		if (!this.scrollableElement) {
			return;
		}
		if (index < 0 || index >= this.renderedIcons.length) {
			return;
		}
		const element = this.renderedIcons[index].element;
		if (!element) {
			return;
		}
		const { height } = this.scrollableElement.getScrollDimensions();
		const { scrollTop } = this.scrollableElement.getScrollPosition();
		const padding = (this.options.iconGap ?? 0) / 2;
		const top = element.offsetTop - padding;
		const bottom = element.offsetTop + this.iconContainerHeight + padding;
		if (bottom > scrollTop + height) {
			this.scrollableElement.setScrollPosition({ scrollTop: bottom - height });
		} else if (top < scrollTop) {
			this.scrollableElement.setScrollPosition({ scrollTop: top });
		}
	}

	private matchesContiguous(word: string, wordToMatchAgainst: string): IMatch[] | null {
		const matchIndex = wordToMatchAgainst.toLowerCase().indexOf(word.toLowerCase());
		if (matchIndex !== -1) {
			return [{ start: matchIndex, end: matchIndex + word.length }];
		}
		return null;
	}

	layout(dimension: dom.Dimension): void {
		this.dimension = dimension;
		this.domNode.style.width = `${dimension.width}px`;
		this.domNode.style.height = `${dimension.height}px`;

		const gap = this.options.iconGap ?? 0;
		const iconsContainerWidth = dimension.width - 30 - gap;
		this.numberOfElementsPerRow = Math.floor((iconsContainerWidth + gap) / (this.iconContainerWidth + gap));
		if (this.numberOfElementsPerRow === 0) {
			throw new Error('Insufficient width');
		}

		const extraSpace = iconsContainerWidth - this.numberOfElementsPerRow * this.iconContainerWidth - (this.numberOfElementsPerRow - 1) * gap;
		const iconElementMargin = Math.floor(extraSpace / this.numberOfElementsPerRow);
		for (const { element } of this.renderedIcons) {
			element.style.marginRight = `${iconElementMargin}px`;
		}

		const containerPadding = extraSpace % this.numberOfElementsPerRow;
		if (this.iconsContainer) {
			this.iconsContainer.style.paddingLeft = `${Math.floor(containerPadding / 2) + gap / 2}px`;
			this.iconsContainer.style.paddingRight = `${Math.ceil(containerPadding / 2) + gap / 2}px`;
		}

		if (this.scrollableElement) {
			this.scrollableElement.getDomNode().style.height = `${this.iconIdElement ? dimension.height - 80 : dimension.height - 40}px`;
			this.scrollableElement.scanDomNode();
		}
		this.reveal(this.focusedItemIndex);
	}

	getFocus(): number[] {
		return this.focusedItemIndex < 0 ? [] : [this.focusedItemIndex];
	}

	/** Makes the icon at {@link index} the active option without selecting it. */
	setFocus(index: number): void {
		this.focusIcon(index);
	}

	setSelection(index: number): void {
		if (index < 0 || index >= this.renderedIcons.length) {
			throw new Error(`Invalid index ${index}`);
		}
		this.focusIcon(index);
		const item = this.renderedIcons[index];
		if (item.icon) {
			this._onDidSelect.fire(item.icon);
		} else {
			this._onDidSelectText.fire(item.text);
		}
	}

	clearInput(): void {
		if (this.inputBox) {
			this.inputBox.value = '';
		}
	}

	/**
	 * Marks the icon or text option with {@link id} as the current value, independently of the focused option.
	 * Matching is by exact identifier, so an alias marks only itself. Pass `undefined` when there is no single current
	 * value.
	 */
	setCurrent(id: string | undefined): void {
		if (id === this.currentIconId) {
			return;
		}
		this.currentIconId = id;
		const alias = id && this.options.resolveAlias && !this.options.icons.some(icon => icon.id === id) ? this.options.resolveAlias(id) : undefined;
		const renderedTextItems = this.renderedIcons.flatMap(item => item.text ? [item.text] : []);
		// The text options may depend on the current value; only a changed set of options is rendered again
		if (this.currentAlias?.id !== alias?.id || !equals(this.getTextItems(this.inputBox?.value ?? ''), renderedTextItems, (a, b) => a.text === b.text && a.label === b.label)) {
			this.currentAlias = alias;
			this.filterIcons();
			return;
		}
		for (const item of this.renderedIcons) {
			this.renderCurrent(item.element, getItemId(item));
		}
	}

	private renderCurrent(element: HTMLElement, id: string): void {
		const current = id === this.currentIconId;
		element.classList.toggle('current', current);
		if (current) {
			element.setAttribute('aria-current', 'true');
		} else {
			element.removeAttribute('aria-current');
		}
	}

	/** Focuses the search field, with the current option, or else the first option, as the active option. */
	focus(): void {
		this.inputBox?.focus();
		this.focusIcon(Math.max(0, this.renderedIcons.findIndex(item => getItemId(item) === this.currentIconId)));
	}

	focusNext(): void {
		this.focusIcon(this.focusedItemIndex + 1);
	}

	focusPrevious(): void {
		this.focusIcon(this.focusedItemIndex - 1);
	}

	focusNextRow(): void {
		if (this.renderedIcons.length > 0 && this.inputBox?.hasFocus()) {
			this.iconsContainer?.focus();
			return;
		}
		this.focusIcon(this.focusedItemIndex + this.numberOfElementsPerRow);
	}

	focusPreviousRow(): void {
		if (this.focusedItemIndex < this.numberOfElementsPerRow) {
			this.inputBox?.focus();
			return;
		}
		this.focusIcon(this.focusedItemIndex - this.numberOfElementsPerRow);
	}

	focusFirst(): void {
		this.focusIcon(0);
	}

	focusLast(): void {
		this.focusIcon(this.renderedIcons.length - 1);
	}

	/** The focused icon, or `undefined` when no option or a text option is focused. */
	getFocusedIcon(): ThemeIcon | undefined {
		return this.renderedIcons[this.focusedItemIndex]?.icon;
	}

}

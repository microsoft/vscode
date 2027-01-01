/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as dom from '../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../base/browser/keyboardEvent.js';
import { StandardMouseEvent } from '../../../base/browser/mouseEvent.js';
import { renderMarkdown } from '../../../base/browser/markdownRenderer.js';
import { EventType as TouchEventType } from '../../../base/browser/touch.js';
import { ActionBar } from '../../../base/browser/ui/actionbar/actionbar.js';
import { ActionViewItem } from '../../../base/browser/ui/actionbar/actionViewItems.js';
import { getAnchorRect, IAnchor, IContextViewCloseAnimation } from '../../../base/browser/ui/contextview/contextview.js';
import { KeybindingLabel } from '../../../base/browser/ui/keybindingLabel/keybindingLabel.js';
import { HoverStyle, IHoverAction } from '../../../base/browser/ui/hover/hover.js';
import { HoverAction } from '../../../base/browser/ui/hover/hoverWidget.js';
import { DomScrollableElement } from '../../../base/browser/ui/scrollbar/scrollableElement.js';
import { Switch } from '../../../base/browser/ui/toggle/switch.js';
import { IListEvent, IListMouseEvent, IListRenderer, IListVirtualDelegate } from '../../../base/browser/ui/list/list.js';
import { IListAccessibilityProvider, List } from '../../../base/browser/ui/list/listWidget.js';
import { IAction, SubmenuAction, toAction } from '../../../base/common/actions.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { Codicon } from '../../../base/common/codicons.js';
import { Emitter } from '../../../base/common/event.js';
import { IMarkdownString, isMarkdownString, MarkdownString } from '../../../base/common/htmlContent.js';
import { ResolvedKeybinding } from '../../../base/common/keybindings.js';
import { KeyCode } from '../../../base/common/keyCodes.js';
import { AnchorPosition, layout as layoutAlongAxis, LayoutAnchorPosition } from '../../../base/common/layout.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { IObservable } from '../../../base/common/observable.js';
import { OS } from '../../../base/common/platform.js';
import { ScrollbarVisibility } from '../../../base/common/scrollable.js';
import { ThemeIcon } from '../../../base/common/themables.js';
import { URI } from '../../../base/common/uri.js';
import { generateUuid } from '../../../base/common/uuid.js';
import './actionWidget.css';
import { localize } from '../../../nls.js';
import { IContextViewService } from '../../contextview/browser/contextView.js';
import { IKeybindingService } from '../../keybinding/common/keybinding.js';
import { ResultKind } from '../../keybinding/common/keybindingResolver.js';
import { IOpenerService } from '../../opener/common/opener.js';
import { Link } from '../../opener/browser/link.js';
import { defaultListStyles } from '../../theme/browser/defaultStyles.js';
import { asCssVariable } from '../../theme/common/colorRegistry.js';
import { ILayoutService } from '../../layout/browser/layoutService.js';
import { IInstantiationService } from '../../instantiation/common/instantiation.js';
import { IHoverService } from '../../hover/browser/hover.js';
import { ACTION_WIDGET_ANIMATED_CLASS, finishActionWidgetOpeningAnimation } from './actionWidgetMotion.js';

export const acceptSelectedActionCommand = 'acceptSelectedCodeAction';
export const previewSelectedActionCommand = 'previewSelectedCodeAction';
const actionWidgetKeybindingCommands = new Set([acceptSelectedActionCommand, previewSelectedActionCommand, 'toggleSectionCodeAction']);

/** Action ID of the auto-appended toolbar action created from {@link IActionListItem.onRemove}. */
const removeToolbarActionId = 'actionList.remove';

export interface IActionListDelegate<T> {
	onHide(didCancel?: boolean): void;
	onSelect(action: T, preview?: boolean): void;
	onFilter?(filter: string, cancellationToken: CancellationToken): Promise<readonly IActionListItem<T>[]>;
	onHover?(action: T, cancellationToken: CancellationToken): Promise<{ canPreview: boolean } | void>;
	onFocus?(action: T | undefined): void;
}

/**
 * Optional hover configuration shown when focusing/hovering over an action list item.
 */
export interface IActionListItemHover {
	/**
	 * Content to display in the hover. Pass a function to build the content the first
	 * time the panel opens, for content that is expensive to construct.
	 */
	readonly content?: string | IMarkdownString | HTMLElement | (() => HTMLElement);
	/** Releases an HTMLElement created by {@link content} when a preservation probe does not use it. */
	readonly disposeContent?: (content: HTMLElement) => void;
	/** Actions rendered in the standard hover footer below the content. */
	readonly actions?: readonly IHoverAction[];
	/**
	 * Optional disposable associated with the hover content (e.g. from rendered markdown).
	 */
	readonly disposable?: IDisposable;
	/**
	 * Enables keyboard access and a clickable row chevron for the hover panel.
	 * The chevron can be hidden with {@link IActionListItemHover.showIndicator}.
	 */
	readonly expandable?: boolean;
	/** Whether to show the expandable hover's row chevron. Defaults to true. */
	readonly showIndicator?: boolean;
	/**
	 * Includes the focused row's toolbar actions and hover-panel controls in one
	 * Tab sequence while the list retains Up/Down navigation ownership.
	 */
	readonly tabThroughPanel?: boolean;
	/** Interactive elements owned by the hover content, in forward Tab order. */
	readonly getTabbableElements?: () => readonly HTMLElement[];
	/** Whether the hover content supplies its own inset from the panel boundary. */
	readonly contentOwnsPadding?: boolean;
	/**
	 * CSS class set on the hover panel while this item's hover is showing, so a
	 * consumer can style the panel without reaching for the content inside it.
	 */
	readonly panelClassName?: string;
	/** Align the panel's adjoining edge with the outer action widget rather than its inset list. */
	readonly alignToParent?: boolean;
	/** Align the panel's bottom with the parent popup, keeping content above its trigger. */
	readonly alignToParentBottom?: boolean;
	/** Keep the initial top edge as content or rows change, scrolling at the viewport edge. */
	readonly preserveVerticalPosition?: boolean;
	/** Align the panel's top edge with the row that opened it. */
	readonly alignToAnchorTop?: boolean;
	/** Align the panel's top edge with the top of the popup that holds the row. */
	readonly alignToParentTop?: boolean;
}

export interface IActionListUpdateOptions {
	/** Retain the open hover or submenu when its replacement item has the same id. */
	readonly preserveHover?: boolean;
	/** Keep the current viewport when items are refreshed in place. */
	readonly preserveScrollPosition?: boolean;
	/** Return DOM focus to the filter when focusing an updated item. */
	readonly focusFilter?: boolean;
	/** Animate a visible focused item's move. The caller must respect reduced motion. */
	readonly animateItemMove?: boolean;
}

/**
 * Optional inline toggle switch rendered inside an action list item, shown on its
 * own row below the label/detail. Useful for an always-visible boolean sub-control
 * (e.g. a sandbox toggle) that is independent from selecting the item itself.
 */
export interface IActionListItemInlineToggle {
	/** Label shown to the left of the switch. */
	readonly label: string;
	/** Current checked state of the switch. */
	readonly checked: boolean;
	/** Live checked state for the standalone row's accessible name, if it can change in place. */
	readonly checkedObservable?: IObservable<boolean>;
	/** Invoked when the user flips the switch. */
	readonly onChange: (checked: boolean) => void | Promise<void>;
	/** Optional accessible/hover title for the switch. Defaults to {@link label}. */
	readonly title?: string;
	/** Show an information icon after the label to draw attention to the hover. */
	readonly showInfoIcon?: boolean;
	/** Whether the switch is read-only. */
	readonly disabled?: boolean;
}

export interface IActionListItem<T> {
	readonly item?: T;
	readonly kind: ActionListItemKind;
	readonly group?: { kind?: unknown; icon?: ThemeIcon; title: string };
	readonly disabled?: boolean;
	/** Let users navigate to an unavailable action to hear why it is disabled. */
	readonly focusableWhenDisabled?: boolean;
	readonly label?: string;
	/** Icon beside the label, separate from the selection indicator. */
	readonly labelIcon?: ThemeIcon;
	/**
	 * Optional detail text displayed as a second line below the label.
	 */
	readonly detail?: string;
	/** Optional link shown at the end of {@link detail}, reached with Tab from the focused item. */
	readonly detailLink?: IActionListHeaderLink;
	/**
	 * Optional inline toggle switch rendered on its own row inside the item.
	 */
	readonly inlineToggle?: IActionListItemInlineToggle;
	/**
	 * Optional toggle switch rendered on the same row as the label.
	 */
	readonly standaloneToggle?: IActionListItemInlineToggle;
	readonly description?: string | IMarkdownString;
	/** Additional nonvisual text matched by the built-in filter. */
	readonly filterText?: string;
	/**
	 * Optional accessible description used in place of {@link description} for
	 * screen reader labels. Useful when the visual description contains icons
	 * or other non-textual content.
	 */
	readonly ariaDescription?: string;
	/**
	 * Announces that the row opens a dialog, e.g. from a key its owner handles. Rows
	 * with an expandable hover or submenu announce their popup without this.
	 */
	readonly opensDialog?: boolean;
	/**
	 * Optional hover configuration shown when focusing/hovering over the item.
	 */
	readonly hover?: IActionListItemHover;
	/**
	 * Optional actions shown in a nested submenu panel, triggered by a chevron
	 * indicator on the right side of the item. When set, hovering or clicking
	 * the chevron opens an inline submenu with these actions.
	 */
	readonly submenuActions?: IAction[];
	/** Open a submenu or expandable hover on row activation instead of selecting the item. */
	readonly openSubmenuOnClick?: boolean;
	/** Options for the action list rendered in the nested submenu panel. */
	readonly submenuOptions?: IActionListOptions;
	/** A button in place of the submenu chevron. Only it or the keyboard opens the submenu, which then takes focus and stays open until dismissed. */
	readonly submenuButton?: { readonly icon: ThemeIcon; readonly label: string };
	/** Items that replace this item when the parent list is filtered. */
	readonly filterItems?: readonly IActionListItem<T>[];
	readonly keybinding?: ResolvedKeybinding;
	canPreview?: boolean | undefined;
	readonly hideIcon?: boolean;
	/**
	 * CSS classes rendered in the item's icon slot, for icons that are not
	 * codicons (e.g. themed file icons). Takes precedence over `group.icon`.
	 */
	readonly iconClasses?: readonly string[];
	readonly tooltip?: string;
	/** Called after scrolling makes this item part of the visible virtualized range. */
	readonly onDidBecomeVisible?: () => void;
	/**
	 * Optional toolbar actions shown when the item is focused or hovered.
	 */
	readonly toolbarActions?: IAction[];
	/** Show toolbar action labels instead of icons. */
	readonly toolbarLabels?: boolean;
	/** IDs of {@link toolbarActions} that open a dialog, so screen readers announce the popup. */
	readonly toolbarDialogActionIds?: readonly string[];
	/**
	 * Optional section identifier. Items with the same section belong to the same
	 * collapsible group. Only meaningful when the ActionList is created with
	 * collapsible sections.
	 */
	readonly section?: string;
	/**
	 * When true, clicking this item toggles the section's collapsed state
	 * instead of selecting it.
	 */
	readonly isSectionToggle?: boolean;
	/**
	 * Optional CSS class names to add to the row container, separated by spaces.
	 */
	readonly className?: string;
	/**
	 * Height of the row as a multiple of a single action row's, e.g. 2 for a row
	 * twice as tall. Overrides the height the item's kind and content would give it;
	 * values below 1 or that are not finite are ignored.
	 */
	readonly heightInLines?: number;
	/**
	 * Optional badge text to display after the label (e.g., "New").
	 */
	readonly badge?: string;
	/** Displays the badge before the label instead of after it. */
	readonly badgeBeforeLabel?: boolean;
	/** Badges displayed alongside {@link badge}, each with an optional single CSS class and hover. */
	readonly additionalBadges?: readonly {
		readonly label: string;
		readonly className?: string;
		readonly tooltip?: string;
	}[];
	/**
	 * When true, this item is always shown when filtering produces no other results.
	 */
	readonly showAlways?: boolean;
	/**
	 * Optional callback invoked when the item is removed via the built-in remove button.
	 * When set, a close button is automatically added to the item toolbar.
	 */
	readonly onRemove?: () => void | Promise<void>;
}

interface IActionMenuTemplateData {
	readonly container: HTMLElement;
	readonly icon: HTMLElement;
	readonly labelIcon: HTMLElement;
	readonly text: HTMLElement;
	readonly detail: HTMLElement;
	readonly badge: HTMLElement;
	readonly additionalBadges: HTMLElement;
	readonly description?: HTMLElement;
	readonly groupTitle: HTMLElement;
	readonly keybinding: KeybindingLabel;
	readonly toolbar: HTMLElement;
	readonly submenuIndicator: HTMLElement;
	readonly inlineToggleContainer: HTMLElement;
	readonly elementDisposables: DisposableStore;
	previousClassNames?: readonly string[];
}

export const enum ActionListItemKind {
	Action = 'action',
	Header = 'header',
	Separator = 'separator'
}

interface IHeaderTemplateData {
	readonly container: HTMLElement;
	readonly text: HTMLElement;
}

class HeaderRenderer<T> implements IListRenderer<IActionListItem<T>, IHeaderTemplateData> {

	get templateId(): string { return ActionListItemKind.Header; }

	renderTemplate(container: HTMLElement): IHeaderTemplateData {
		container.classList.add('group-header');

		const text = document.createElement('span');
		container.append(text);

		return { container, text };
	}

	renderElement(element: IActionListItem<T>, _index: number, templateData: IHeaderTemplateData): void {
		templateData.text.textContent = element.group?.title ?? element.label ?? '';
	}

	disposeTemplate(_templateData: IHeaderTemplateData): void {
		// noop
	}
}

interface ISeparatorTemplateData {
	readonly container: HTMLElement;
	readonly text: HTMLElement;
	readonly detail: HTMLElement;
	readonly badges: HTMLElement;
	readonly elementDisposables: DisposableStore;
}

class SeparatorRenderer<T> implements IListRenderer<IActionListItem<T>, ISeparatorTemplateData> {

	get templateId(): string { return ActionListItemKind.Separator; }

	constructor(@IHoverService private readonly _hoverService: IHoverService) { }

	renderTemplate(container: HTMLElement): ISeparatorTemplateData {
		container.classList.add('separator');

		const text = document.createElement('span');
		container.append(text);
		const badges = dom.append(container, dom.$('span.action-item-additional-badges', { 'aria-hidden': 'true' }));
		const detail = dom.append(container, dom.$('span.detail'));

		return { container, text, detail, badges, elementDisposables: new DisposableStore() };
	}

	renderElement(element: IActionListItem<T>, _index: number, templateData: ISeparatorTemplateData): void {
		templateData.container.classList.toggle('has-label', !!element.label);
		templateData.text.textContent = element.label ?? '';
		templateData.container.classList.toggle('has-detail', !!element.detail);
		templateData.detail.textContent = element.detail ?? '';
		templateData.detail.style.display = element.detail ? '' : 'none';
		templateData.elementDisposables.clear();
		renderAdditionalBadges(element.additionalBadges, templateData.badges, templateData.elementDisposables, this._hoverService);
	}

	disposeTemplate(templateData: ISeparatorTemplateData): void {
		templateData.elementDisposables.dispose();
	}
}

function renderAdditionalBadges(
	badges: IActionListItem<never>['additionalBadges'],
	container: HTMLElement,
	disposables: DisposableStore,
	hoverService: IHoverService,
): void {
	dom.clearNode(container);
	for (const badge of badges ?? []) {
		const label = dom.append(container, dom.$('span.action-item-badge', undefined, badge.label));
		if (badge.className) {
			label.classList.add(badge.className);
		}
		if (badge.tooltip) {
			label.title = '';
			disposables.add(hoverService.setupDelayedHover(label, { content: badge.tooltip }));
		}
	}
	container.style.display = badges?.length ? '' : 'none';
}

/** Whether the row exposes a submenu or keyboard-accessible hover panel; a submenu is always advertised, since ArrowRight opens it. */
function hasExpandablePanel<T>(item: IActionListItem<T>): boolean {
	return !!item.submenuActions?.length || !!item.hover?.expandable;
}

function hasSubmenuIndicator<T>(item: IActionListItem<T>): boolean {
	return hasExpandablePanel(item) && item.hover?.showIndicator !== false;
}

/** A row toolbar action that opens a dialog. */
class DialogActionViewItem extends ActionViewItem {
	override render(container: HTMLElement): void {
		super.render(container);
		this.label?.setAttribute('aria-haspopup', 'dialog');
	}
}

class ActionItemRenderer<T> implements IListRenderer<IActionListItem<T>, IActionMenuTemplateData> {

	get templateId(): string { return ActionListItemKind.Action; }

	constructor(
		private readonly _supportsPreview: boolean,
		private readonly _onRemoveItem: ((item: IActionListItem<T>) => void) | undefined,
		private readonly _onClickSubmenuIndicator: ((item: IActionListItem<T>) => void) | undefined,
		private readonly _reservesSubmenuSpace: () => boolean,
		private readonly _groupTitleByIndex: ReadonlyMap<number, string>,
		private readonly _linkHandler: ((uri: URI, item: IActionListItem<T>) => void) | undefined,
		private readonly _hideDefaultKeybindingTooltip: boolean,
		private readonly _stopToolbarPointerPropagation: boolean,
		private readonly _registerStandaloneToggle: (item: IActionListItem<T>, toggle: Switch) => IDisposable,
		private readonly _registerToolbar: (item: IActionListItem<T>, toolbar: ActionBar) => IDisposable,
		private readonly _registerDetailLinks: (item: IActionListItem<T>, links: readonly HTMLElement[]) => IDisposable,
		@IKeybindingService private readonly _keybindingService: IKeybindingService,
		@IOpenerService private readonly _openerService: IOpenerService,
		@IHoverService private readonly _hoverService: IHoverService,
	) { }

	renderTemplate(container: HTMLElement): IActionMenuTemplateData {
		container.classList.add(this.templateId);

		const icon = document.createElement('div');
		icon.className = 'icon';
		icon.ariaHidden = 'true';
		container.append(icon);

		const labelIcon = dom.append(container, dom.$('span.action-list-label-icon', { 'aria-hidden': 'true' }));
		const text = document.createElement('span');
		text.className = 'title';
		container.append(text);

		const badge = document.createElement('span');
		badge.className = 'action-item-badge';
		badge.ariaHidden = 'true';
		container.append(badge);

		const additionalBadges = dom.append(container, dom.$('span.action-item-additional-badges', { 'aria-hidden': 'true' }));

		const description = document.createElement('span');
		description.className = 'description';
		container.append(description);

		const groupTitle = document.createElement('span');
		groupTitle.className = 'group-title';
		container.append(groupTitle);

		const detail = document.createElement('span');
		detail.className = 'detail';
		container.append(detail);

		const keybinding = new KeybindingLabel(container, OS);

		const toolbar = document.createElement('div');
		toolbar.className = 'action-list-item-toolbar';
		container.append(toolbar);

		const submenuIndicator = document.createElement('div');
		submenuIndicator.className = 'action-list-submenu-indicator';
		submenuIndicator.ariaHidden = 'true';
		container.append(submenuIndicator);

		const inlineToggleContainer = document.createElement('div');
		inlineToggleContainer.className = 'action-list-item-inline-toggle';
		container.append(inlineToggleContainer);

		const elementDisposables = new DisposableStore();

		return { container, icon, labelIcon, text, detail, badge, additionalBadges, description, groupTitle, keybinding, toolbar, submenuIndicator, inlineToggleContainer, elementDisposables };
	}

	renderElement(element: IActionListItem<T>, _index: number, data: IActionMenuTemplateData): void {
		// Clear previous element disposables
		data.elementDisposables.clear();

		if (element.iconClasses?.length) {
			data.icon.className = ['icon', ...element.iconClasses].join(' ');
			data.icon.style.color = '';
		} else if (element.group?.icon) {
			data.icon.className = ThemeIcon.asClassName(element.group.icon);
			data.icon.style.color = element.group.icon.color ? asCssVariable(element.group.icon.color.id) : '';
		} else {
			data.icon.className = ThemeIcon.asClassName(Codicon.lightBulb);
			data.icon.style.color = 'var(--vscode-editorLightBulb-foreground)';
		}

		if ((!element.item && !element.standaloneToggle) || !element.label) {
			return;
		}

		data.icon.style.display = element.hideIcon ? 'none' : '';
		data.labelIcon.className = element.labelIcon
			? `action-list-label-icon ${ThemeIcon.asClassName(element.labelIcon)}`
			: 'action-list-label-icon';
		data.labelIcon.style.display = element.labelIcon ? '' : 'none';

		// Set aria-expanded for section toggle items
		if (element.isSectionToggle) {
			const expanded = element.group?.icon === Codicon.chevronDown;
			data.container.setAttribute('aria-expanded', String(expanded));
		} else {
			data.container.removeAttribute('aria-expanded');
		}

		// Apply optional className - clean up previous to avoid stale classes
		// from virtualized row reuse
		if (data.previousClassNames?.length) {
			data.container.classList.remove(...data.previousClassNames);
		}
		const classNames = element.className?.split(/\s+/).filter(name => name.length > 0) ?? [];
		data.container.classList.toggle('action-list-custom', classNames.length > 0);
		if (classNames.length) {
			data.container.classList.add(...classNames);
		}
		data.previousClassNames = classNames;

		data.text.textContent = stripNewlines(element.label);
		data.container.insertBefore(data.badge, element.badgeBeforeLabel ? data.text : data.text.nextSibling);

		// Render optional badge
		if (element.badge) {
			data.badge.textContent = element.badge;
			data.badge.style.display = '';
		} else {
			data.badge.textContent = '';
			data.badge.style.display = 'none';
		}
		renderAdditionalBadges(element.additionalBadges, data.additionalBadges, data.elementDisposables, this._hoverService);

		if (element.keybinding) {
			data.description!.textContent = element.keybinding.getLabel();
			data.description!.style.display = 'inline';
			data.description!.style.letterSpacing = '0.5px';
		} else if (element.description) {
			dom.clearNode(data.description!);
			if (typeof element.description === 'string') {
				data.description!.textContent = stripNewlines(element.description);
			} else {
				const rendered = renderMarkdown(element.description, {
					actionHandler: (content: string) => {
						const uri = URI.parse(content);
						if (this._linkHandler) {
							this._linkHandler(uri, element);
						} else {
							void this._openerService.open(uri, { allowCommands: true });
						}
					}
				});
				data.elementDisposables.add(rendered);
				data.description!.appendChild(rendered.element);
			}
			data.description!.style.display = 'inline';
		} else {
			data.description!.textContent = '';
			data.description!.style.display = 'none';
		}

		// Render group title (shown to the right, separate from description)
		const groupTitleText = this._groupTitleByIndex.get(_index);
		if (groupTitleText) {
			data.groupTitle.textContent = groupTitleText;
			data.groupTitle.style.display = '';
		} else {
			data.groupTitle.textContent = '';
			data.groupTitle.style.display = 'none';
		}

		// Render optional detail (shown as second line below the label)
		if (element.detail) {
			data.detail.textContent = stripNewlines(element.detail);
			data.detail.style.display = '';
			if (element.detailLink) {
				const { label, uri } = element.detailLink;
				const linkHandler = this._linkHandler;
				data.elementDisposables.add(new Link(data.detail, { label, href: uri.toString(true) }, { opener: linkHandler && (() => linkHandler(uri, element)) }, this._hoverService, this._openerService));
				const link = data.detail.lastElementChild;
				if (dom.isHTMLElement(link)) {
					// Placed before the text so it floats to the end of the last visible line.
					data.detail.prepend(link);
					link.tabIndex = -1;
					data.elementDisposables.add(this._registerDetailLinks(element, [link]));
				}
			}
		} else {
			data.detail.textContent = '';
			data.detail.style.display = 'none';
		}
		data.container.classList.toggle('has-detail', !!element.detail);
		data.detail.classList.toggle('has-link', !!element.detail && !!element.detailLink);

		// Render optional inline toggle (shown as its own row below the detail)
		dom.clearNode(data.inlineToggleContainer);
		const toggleConfig = element.standaloneToggle ?? element.inlineToggle;
		if (toggleConfig) {
			const toggleLabel = document.createElement('span');
			toggleLabel.className = 'action-list-item-inline-toggle-label';
			toggleLabel.textContent = stripNewlines(toggleConfig.label);
			if (toggleConfig.showInfoIcon) {
				const labelContainer = element.standaloneToggle ? data.text : toggleLabel;
				labelContainer.replaceChildren(dom.$('span.action-list-item-toggle-label-text', undefined, labelContainer.textContent ?? ''));
				const infoIcon = dom.append(labelContainer, dom.$('span.action-list-item-toggle-info'));
				infoIcon.classList.add(...ThemeIcon.asClassNameArray(Codicon.info));
				infoIcon.ariaHidden = 'true';
			}
			if (!element.standaloneToggle) {
				data.inlineToggleContainer.append(toggleLabel);
			}
			data.inlineToggleContainer.style.display = '';
			data.container.classList.toggle('has-inline-toggle', !!element.inlineToggle);
			data.container.classList.toggle('has-standalone-toggle', !!element.standaloneToggle);
			const toggle = data.elementDisposables.add(new Switch({
				// Callers use `title` to say why a switch is unavailable, so it names the
				// control for a screen reader too rather than only appearing on hover.
				ariaLabel: toggleConfig.title ?? toggleConfig.label,
				// A standalone toggle's row hover already explains the switch, so a
				// second hover on the switch would show the same text twice.
				title: element.standaloneToggle && element.hover?.content ? false : undefined,
				checked: toggleConfig.checked,
				disabled: toggleConfig.disabled,
			}));
			data.inlineToggleContainer.append(toggle.domNode);
			if (element.standaloneToggle) {
				data.elementDisposables.add(this._registerStandaloneToggle(element, toggle));
			}
			data.elementDisposables.add(toggle.onChange(() => toggleConfig.onChange(toggle.checked)));
			// Keep clicks on the toggle row from selecting the item.
			data.elementDisposables.add(dom.addDisposableListener(data.inlineToggleContainer, dom.EventType.CLICK, e => e.stopPropagation()));
		} else {
			data.inlineToggleContainer.style.display = 'none';
			data.container.classList.remove('has-inline-toggle');
			data.container.classList.remove('has-standalone-toggle');
		}

		const actionTitle = this._keybindingService.lookupKeybinding(acceptSelectedActionCommand)?.getLabel();
		const previewTitle = this._keybindingService.lookupKeybinding(previewSelectedActionCommand)?.getLabel();
		data.container.classList.toggle('option-disabled', !!element.disabled);
		data.container.classList.toggle('option-focusable-disabled', !!element.disabled && element.focusableWhenDisabled === true);
		data.container.ariaDisabled = element.disabled || element.standaloneToggle?.disabled ? 'true' : null;
		if (element.hover !== undefined) {
			// Don't show tooltip when hover content is configured - the rich hover will show instead
			data.container.title = '';
		} else if (element.tooltip) {
			data.container.title = element.tooltip;
		} else if (element.disabled) {
			data.container.title = element.label;
		} else if (element.standaloneToggle) {
			data.container.title = '';
		} else if (this._hideDefaultKeybindingTooltip) {
			data.container.title = '';
		} else if (actionTitle && previewTitle) {
			if (this._supportsPreview && element.canPreview) {
				data.container.title = localize({ key: 'label-preview', comment: ['placeholders are keybindings, e.g "F2 to Apply, Shift+F2 to Preview"'] }, "{0} to Apply, {1} to Preview", actionTitle, previewTitle);
			} else {
				data.container.title = localize({ key: 'label', comment: ['placeholder is a keybinding, e.g "F2 to Apply"'] }, "{0} to Apply", actionTitle);
			}
		} else {
			data.container.title = '';
		}

		// Clear and render toolbar actions
		dom.clearNode(data.toolbar);
		const toolbarActions = [...(element.toolbarActions ?? [])];
		if (element.onRemove) {
			toolbarActions.push(toAction({
				id: removeToolbarActionId,
				label: localize('actionList.remove', "Remove"),
				class: ThemeIcon.asClassName(Codicon.closeSmall),
				run: async () => {
					await element.onRemove!();
					this._onRemoveItem?.(element);
				},
			}));
		}
		data.container.classList.toggle('has-toolbar', toolbarActions.length > 0);
		if (toolbarActions.length > 0) {
			const dialogActionIds = element.toolbarDialogActionIds;
			const actionBar = new ActionBar(data.toolbar, dialogActionIds?.length ? {
				actionViewItemProvider: (action, options) => dialogActionIds.includes(action.id) ? new DialogActionViewItem(undefined, action, options) : undefined,
			} : undefined);
			data.elementDisposables.add(actionBar);
			if (this._stopToolbarPointerPropagation) {
				data.elementDisposables.add(dom.addDisposableGenericMouseDownListener(data.toolbar, e => {
					e.preventDefault();
					e.stopPropagation();
				}));
				data.elementDisposables.add(dom.addDisposableListener(data.toolbar, dom.EventType.CLICK, e => e.stopPropagation()));
				data.elementDisposables.add(dom.addDisposableListener(data.toolbar, TouchEventType.Tap, e => e.stopPropagation()));
			} else {
				data.elementDisposables.add(dom.addDisposableGenericMouseDownListener(data.toolbar, e => e.preventDefault()));
			}
			actionBar.push(toolbarActions, { icon: !element.toolbarLabels, label: !!element.toolbarLabels });
			data.elementDisposables.add(this._registerToolbar(element, actionBar));
		}

		data.submenuIndicator.removeAttribute('title');
		if (hasSubmenuIndicator(element)) {
			const button = element.submenuButton;
			data.submenuIndicator.className = `action-list-submenu-indicator has-submenu${button ? ' submenu-button' : ''} ${ThemeIcon.asClassName(button?.icon ?? Codicon.chevronRight)}`;
			data.submenuIndicator.style.display = '';
			data.submenuIndicator.style.visibility = '';
			if (button) {
				// An empty title keeps the row's native tooltip from showing over the button's.
				data.submenuIndicator.title = '';
				data.elementDisposables.add(this._hoverService.setupDelayedHover(data.submenuIndicator, { content: button.label, style: HoverStyle.Pointer }));
			}
			data.elementDisposables.add(dom.addDisposableListener(data.submenuIndicator, dom.EventType.CLICK, (e) => {
				e.stopPropagation();
				this._onClickSubmenuIndicator?.(element);
			}));
		} else if (this._reservesSubmenuSpace()) {
			// Reserve space for alignment when other items have submenus
			data.submenuIndicator.className = 'action-list-submenu-indicator';
			data.submenuIndicator.style.display = '';
			data.submenuIndicator.style.visibility = 'hidden';
		} else {
			data.submenuIndicator.className = 'action-list-submenu-indicator';
			data.submenuIndicator.style.display = 'none';
		}

		// Keyboard and screen-reader access remain available when the chevron is hidden.
		if (hasExpandablePanel(element)) {
			data.container.setAttribute('aria-haspopup', element.hover?.expandable ? 'dialog' : 'menu');
			data.container.setAttribute('aria-expanded', 'false');
		} else {
			if (element.opensDialog) {
				data.container.setAttribute('aria-haspopup', 'dialog');
			} else {
				data.container.removeAttribute('aria-haspopup');
			}
			if (!element.isSectionToggle) {
				data.container.removeAttribute('aria-expanded');
			}
		}
	}

	disposeTemplate(templateData: IActionMenuTemplateData): void {
		templateData.keybinding.dispose();
		templateData.elementDisposables.dispose();
	}
}

class AcceptSelectedEvent extends UIEvent {
	constructor() { super('acceptSelectedAction'); }
}

class PreviewSelectedEvent extends UIEvent {
	constructor() { super('previewSelectedAction'); }
}

function getKeyboardNavigationLabel<T>(item: IActionListItem<T>): string | undefined {
	// Filter out header vs. action vs. separator
	if (item.kind === 'action') {
		return item.label;
	}
	return undefined;
}

/**
 * A "Learn more" style link rendered inline in the action list header banner.
 */
export interface IActionListHeaderLink {
	/** Visible link text (e.g. "Learn more"). Should be localized. */
	readonly label: string;
	/** Target opened via the opener service when the link is activated. */
	readonly uri: URI;
}

export type IActionListCloseAnimation = IContextViewCloseAnimation;

/**
 * Options for configuring the action list.
 */
export interface IActionListOptions {
	/**
	 * Visible heading for presentations that show one, such as the phone
	 * action sheet. The desktop popup does not render it.
	 */
	readonly title?: string;

	/**
	 * Short explanation shown under {@link title} where it is rendered.
	 */
	readonly description?: string;

	/**
	 * When true, shows a filter input.
	 */
	readonly showFilter?: boolean;

	/**
	 * Placeholder text for the filter input.
	 */
	readonly filterPlaceholder?: string;

	/** Initial text for the filter input. */
	readonly initialFilterValue?: string;

	/** Keep focus in the filter while navigating and accepting results, using combobox semantics. */
	readonly filterAsCombobox?: boolean;

	/** Reveals a filter when printable text is typed in a list without a filter input. */
	readonly onType?: (text: string) => void;

	/** Called when the user changes the filter text, but not when it is cleared programmatically. */
	readonly onDidChangeFilter?: (text: string) => void;

	/**
	 * Optional actions shown in the filter row, to the right of the input.
	 */
	readonly filterActions?: readonly IAction[];

	/**
	 * Section IDs that should be collapsed by default.
	 */
	readonly collapsedByDefault?: ReadonlySet<string>;

	/**
	 * Minimum width for the action list.
	 */
	readonly minWidth?: number;

	/**
	 * Maximum width for the action list. When set, items wider than this are
	 * truncated rather than expanding the popup.
	 */
	readonly maxWidth?: number;

	/**
	 * Maximum number of action rows shown before the list scrolls. Headers and
	 * separators between them still count toward the height. Ignored when the
	 * list is laid out with a fixed content height.
	 */
	readonly maxVisibleItems?: number;

	/**
	 * Optional handler for markdown links activated in item descriptions or hovers.
	 * When unset, links open via the opener service with command links allowed.
	 */
	readonly linkHandler?: (uri: URI, item: IActionListItem<unknown>) => void;

	/**
	 * Optional callback fired when a section's collapsed state changes.
	 */
	readonly onDidToggleSection?: (section: string, collapsed: boolean) => void;

	/**
	 * When true, descriptions are rendered inline right after the label
	 * instead of aligned to the right.
	 */
	readonly inlineDescription?: boolean;

	/**
	 * Height (in px) used for action items that have a `detail` line.
	 * Defaults to 48.
	 */
	readonly detailItemHeight?: number;

	/** Wrap detail text and measure each row at the available width. */
	readonly wrapDetails?: boolean;

	/**
	 * Height (in px) used for action items that have an `inlineToggle`.
	 * Defaults to 70.
	 */
	readonly inlineToggleItemHeight?: number;

	/**
	 * When true, the group title is shown on the first item of each group
	 * in the description area (aligned to the right).
	 */
	readonly showGroupTitleOnFirstItem?: boolean;

	/**
	 * When true and filtering is enabled, focuses the filter input when the list opens.
	 */
	readonly focusFilterOnOpen?: boolean;

	/** Let the owner lay out the list before calling focus, so initial focus does not scroll past section headings. */
	readonly deferInitialFocus?: boolean;

	/** Controls List range selection independently of checked items. Defaults to true. */
	readonly multipleSelectionSupport?: boolean;

	/** Prevents the List's synthetic double-click selection from activating an item. */
	readonly suppressDoubleClickActivation?: boolean;

	/** Exposes multiple checked options without enabling List range selection. */
	readonly ariaMultiselectable?: boolean;

	/** Optional action item id to focus when the list opens. */
	readonly initialFocusItemId?: string;

	/** Show immediate, persistent previews for the focused or hovered row. */
	readonly persistentHover?: boolean;

	/** Preserve the open submenu while the pointer travels diagonally toward it. */
	readonly submenuPointerIntent?: boolean;

	/** Delay in milliseconds before showing a submenu on pointer hover. Defaults to 500. */
	readonly submenuHoverDelay?: number;

	/**
	 * Controls the gutter kept for the submenu chevron on items that have none.
	 * - `true` (default): kept while some item shows a chevron.
	 * - `'always'`: kept regardless, for lists whose items gain and lose their chevron
	 *   while the popup stays open, where a collapsing gutter would shift every row.
	 * - `false`: never kept.
	 */
	readonly reserveSubmenuSpace?: boolean | 'always';

	/**
	 * When true, items without an explicit `tooltip` or `hover` do not get a
	 * default "{keybinding} to Apply" tooltip. Useful for non-code-action lists
	 * where this hint is misleading.
	 */
	readonly hideDefaultKeybindingTooltip?: boolean;
	/**
	 * Stops toolbar pointer events from bubbling to row selection handlers.
	 * Use for submenus where toolbar actions mutate the list in place.
	 */
	readonly stopToolbarPointerPropagation?: boolean;
	/** Includes the focused row's toolbar in keyboard navigation without requiring a hover panel. */
	readonly tabThroughItemActions?: boolean;

	/**
	 * Optional label shown on the right side of the filter row.
	 */
	readonly secondaryHeading?: string;

	/**
	 * Optional text shown below the action list as a footer.
	 */
	readonly footerText?: string;
	/** Replaces its label in footerText with an independently focusable action link. */
	readonly footerAction?: IAction;

	/**
	 * Optional text shown above the action list as a header banner. When set, it is
	 * rendered at the top of the widget, optionally prefixed by {@link headerIcon}.
	 */
	readonly headerText?: string;

	/**
	 * Optional icon shown to the left of {@link headerText} in the header banner.
	 */
	readonly headerIcon?: ThemeIcon;

	/** Optional "Learn more" link rendered inline after {@link headerText}, opened via the opener service. */
	readonly headerLink?: IActionListHeaderLink;

	/** Replaces its label in {@link headerText} with an independently focusable action link, reached with Shift+Tab from the list. */
	readonly headerAction?: IAction;

	/** Optional dismiss ("x") button on the header banner; invoked on click, and the banner is removed. */
	readonly headerDismiss?: () => void;

	/**
	 * Optional CSS class name added to the action list container, for scoped styling.
	 */
	readonly className?: string;

	/**
	 * Optional CSS class name added to the containing action widget.
	 */
	readonly widgetClassName?: string;

	/**
	 * Optional CSS class and duration used to animate the containing action widget
	 * before the context view is hidden.
	 */
	readonly closeAnimation?: IActionListCloseAnimation;

	/**
	 * Optional fixed side of the anchor where the action list should render.
	 */
	readonly anchorPosition?: AnchorPosition;
	/** Preferred side, falling back when needed and locking the resolved direction on first layout. `anchorPosition` takes precedence. */
	readonly preferredAnchorPosition?: AnchorPosition;
	/** Uses the available height instead of the usual fractional viewport cap. */
	readonly useFullHeight?: boolean;
	/**
	 * Measures everything the containing popup shows besides the list's rows, including the
	 * list's own filter, header and footer and anything the popup adds around them, such as
	 * tabs. Placement then fits the whole popup beside the anchor, while the viewport cap
	 * still applies to the list and its own chrome. Defaults to the list's own chrome plus
	 * the action widget's padding and border.
	 */
	readonly getPopupChromeHeight?: (listElement: HTMLElement) => number;
}

/**
 * A standalone action list widget that handles core list rendering, filtering,
 * hover, submenu, and section management without depending on IContextViewService
 * or anchor-based positioning. Suitable for embedding directly in any container.
 */
export class ActionListWidget<T> extends Disposable {

	public readonly domNode: HTMLElement;

	private readonly _list: List<IActionListItem<T>>;
	private readonly _measuredItemHeights = new WeakMap<IActionListItem<T>, number>();
	private _initialFocusItemId: string | undefined;

	protected readonly _actionLineHeight: number;
	protected readonly _headerLineHeight = 24;
	protected readonly _separatorLineHeight = 8;

	protected _allMenuItems: IActionListItem<T>[];

	private readonly cts = this._register(new CancellationTokenSource());

	private readonly _submenuDisposables = this._register(new DisposableStore());
	private readonly _submenuContainer: HTMLElement;
	private _submenuHideTimeout: ReturnType<typeof setTimeout> | undefined;
	private _submenuShowTimeout: ReturnType<typeof setTimeout> | undefined;
	private _pendingSubmenuElement: IActionListItem<T> | undefined;
	private _currentSubmenuWidget: ActionListWidget<IAction> | undefined;
	private _currentSubmenuElement: IActionListItem<T> | undefined;
	private _submenuHoverActionElements: HTMLElement[] = [];
	private _submenuPanelClassName: string | undefined;
	private _layoutSubmenu: (() => void) | undefined;
	private readonly _itemMoveAnimation = this._register(new MutableDisposable());
	private _submenuSide: 'left' | 'right' | undefined;
	private _submenuPointerOrigin: { readonly x: number; readonly y: number } | undefined;
	private _submenuPointerGraceDeadline: number | undefined;
	private _panelAnchor: HTMLElement | undefined;

	private readonly _collapsedSections = new Set<string>();
	private _filterText = '';
	private _imeSessionInProgress = false;
	private _isMeasuringWidth = false;
	private _suppressHover = false;
	private _hoverEnabled = true;
	private _ignoreInitialHover = true;
	private _keyboardNavigation: boolean | undefined;
	private _hasLaidOut = false;
	private readonly _filterInput: HTMLInputElement | undefined;
	private readonly _filterContainer: HTMLElement | undefined;
	private readonly _footerContainer: HTMLElement | undefined;
	private _headerContainer: HTMLElement | undefined;
	private readonly _filterCts = this._register(new MutableDisposable<CancellationTokenSource>());
	private readonly _groupTitleByIndex = new Map<number, string>();
	private readonly _standaloneToggles = new Map<IActionListItem<T>, Switch>();
	private readonly _itemToolbars = new Map<IActionListItem<T>, ActionBar>();
	private readonly _itemDetailLinks = new Map<IActionListItem<T>, readonly HTMLElement[]>();
	private _visibleMenuItems: readonly IActionListItem<T>[];

	private readonly _onDidRequestLayout = this._register(new Emitter<void>());

	/**
	 * Fired when the widget's visible item set changes and the parent should
	 * re-layout (e.g. after filtering or collapsing a section).
	 */
	readonly onDidRequestLayout = this._onDidRequestLayout.event;

	constructor(
		user: string,
		protected readonly _supportsPreview: boolean,
		items: readonly IActionListItem<T>[],
		protected readonly _delegate: IActionListDelegate<T>,
		accessibilityProvider: Partial<IListAccessibilityProvider<IActionListItem<T>>> | undefined,
		protected readonly _options: IActionListOptions | undefined,
		@IKeybindingService private readonly _keybindingService: IKeybindingService,
		@IOpenerService private readonly _openerService: IOpenerService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IHoverService private readonly _hoverService: IHoverService,
	) {
		super();
		this._visibleMenuItems = items;
		this._initialFocusItemId = this._options?.initialFocusItemId;
		this._filterText = this._options?.showFilter ? this._options.initialFilterValue ?? '' : '';
		this.domNode = document.createElement('div');
		this.domNode.classList.add('actionList');
		if (this._options?.inlineDescription) {
			this.domNode.classList.add('inline-description');
		}
		this.domNode.classList.toggle('wrap-details', this._options?.wrapDetails === true);
		if (this._options?.className) {
			const classNames = this._options.className.split(/\s+/).filter(className => className.length > 0);
			if (classNames.length > 0) {
				this.domNode.classList.add(...classNames);
			}
		}
		this._actionLineHeight = 24;

		// Create submenu container appended to domNode
		this._submenuContainer = document.createElement('div');
		this._submenuContainer.className = 'action-list-submenu-panel action-widget';
		this._submenuContainer.style.display = 'none';
		if (this._options?.persistentHover) {
			this._submenuContainer.style.boxSizing = 'border-box';
		}
		// Make focusable so clicking the hover panel keeps focus inside the
		// tracked element instead of moving it to document.body (which would
		// trigger the blur handler and dismiss the widget).
		this._submenuContainer.tabIndex = -1;
		this.domNode.append(this._submenuContainer);

		// A panel showing only hover content has no inner list to own the keyboard, so
		// the way back to the row it belongs to lives here. A panel that does have a
		// submenu list stops these keys before they reach this handler.
		this._register(dom.addDisposableListener(this._submenuContainer, 'keydown', (e: KeyboardEvent) => {
			if ((e.key === 'Enter' || e.key === ' ') && this._currentSubmenuElement?.hover?.tabThroughPanel) {
				const target = dom.isHTMLElement(e.target) ? e.target : undefined;
				if (target && this._currentSubmenuElement.hover.getTabbableElements?.().includes(target)) {
					e.stopPropagation();
					return;
				}
			}
			if (e.key !== 'ArrowLeft' && e.key !== 'Escape') {
				return;
			}
			dom.EventHelper.stop(e, true);
			const dismissWidget = e.key === 'Escape' && this._currentSubmenuWidget !== undefined;
			this._hideSubmenu();
			if (dismissWidget) {
				this.hide();
				return;
			}
			this._setKeyboardNavigation(true);
			this._list.domFocus();
		}));

		this._register(dom.addDisposableListener(this._submenuContainer, 'mouseenter', () => {
			this._cancelSubmenuHide();
			if (this._usesSubmenuPointerIntent()) {
				this._cancelSubmenuShow();
				this._resetSubmenuPointer();
			}
		}));
		this._register(dom.addDisposableListener(this._submenuContainer, 'mouseleave', () => {
			this._scheduleSubmenuHide();
		}));
		// A panel scheduled while crossing a row must not pop up after the pointer has left.
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.MOUSE_LEAVE, () => {
			this._cancelSubmenuShow();
			this._resetSubmenuPointer();
		}));
		if (this._usesSubmenuPointerIntent()) {
			this._register(dom.addDisposableListener(this.domNode, dom.EventType.MOUSE_MOVE, event => {
				if (dom.isHTMLElement(event.target) && this._panelAnchor?.contains(event.target)) {
					this._updateSubmenuPointer(event);
				}
			}));
		}
		this._register(toDisposable(() => {
			this._cancelSubmenuHide();
			this._cancelSubmenuShow();
		}));

		// Initialize collapsed sections
		if (this._options?.collapsedByDefault) {
			for (const section of this._options.collapsedByDefault) {
				this._collapsedSections.add(section);
			}
		}

		const virtualDelegate: IListVirtualDelegate<IActionListItem<T>> = {
			getHeight: element => {
				return this._getItemHeight(element);
			},
			getTemplateId: element => element.kind,
			hasDynamicHeight: element => this._options?.wrapDetails === true && !!element.detail,
			setDynamicHeight: (element, height) => this._measuredItemHeights.set(element, height),
		};


		// Read on every render: whether any item opens a panel can change when the items
		// are rebuilt in place, and a stale answer shifts every row by a chevron's width.
		const reservesSubmenuSpace = () => {
			const reserve = this._options?.reserveSubmenuSpace ?? true;
			// A submenu button shows on its own row's hover, as a row toolbar does, so other rows keep no room for it.
			return reserve === 'always' || (reserve && this._allMenuItems.some(item => hasSubmenuIndicator(item) && !item.submenuButton));
		};

		this._list = this._register(new List(user, this.domNode, virtualDelegate, [
			new ActionItemRenderer<T>(this._supportsPreview, (item) => this._removeItem(item), (item) => this._onClickSubmenuIndicator(item), reservesSubmenuSpace, this._groupTitleByIndex, this._options?.linkHandler, this._options?.hideDefaultKeybindingTooltip ?? false, this._options?.stopToolbarPointerPropagation ?? false, (item, toggle) => {
				this._standaloneToggles.set(item, toggle);
				return toDisposable(() => {
					if (this._standaloneToggles.get(item) === toggle) {
						this._standaloneToggles.delete(item);
					}
				});
			}, (item, toolbar) => {
				this._itemToolbars.set(item, toolbar);
				this._updateToolbarFocusability();
				return toDisposable(() => {
					if (this._itemToolbars.get(item) === toolbar) {
						this._itemToolbars.delete(item);
					}
				});
			}, (item, links) => {
				this._itemDetailLinks.set(item, links);
				return toDisposable(() => {
					if (this._itemDetailLinks.get(item) === links) {
						this._itemDetailLinks.delete(item);
					}
				});
			}, this._keybindingService, this._openerService, this._hoverService),
			new HeaderRenderer(),
			new SeparatorRenderer(this._hoverService),
		], {
			supportDynamicHeights: this._options?.wrapDetails,
			// This optimization's rows layer clips a device pixel off the right and bottom edges of the
			// rows' focus outline at fractional device pixel ratios, such as in a zoomed window.
			transformOptimization: false,
			keyboardSupport: false,
			multipleSelectionSupport: this._options?.multipleSelectionSupport ?? true,
			typeNavigationEnabled: !this._options?.showFilter && !this._options?.onType,
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel },
			accessibilityProvider: {
				getAriaLabel: element => {
					if (element.kind === ActionListItemKind.Action) {
						const withSubmenuHint = (label: string) => element.submenuActions?.length
							? localize('actionList.submenuHint', "{0}, use right arrow to access options", label)
							: label;
						const standaloneToggle = element.standaloneToggle;
						if (standaloneToggle) {
							let name = stripNewlines(standaloneToggle.label);
							if (element.badge) {
								name = element.badgeBeforeLabel
									? stripNewlines(element.badge) + ', ' + name
									: name + ', ' + stripNewlines(element.badge);
							}
							const getLabel = (checked: boolean) => {
								let label = checked
									? localize('actionList.standaloneToggle.on', "{0}, on", name)
									: localize('actionList.standaloneToggle.off', "{0}, off", name);
								if (standaloneToggle.disabled && standaloneToggle.title) {
									label = localize('actionList.standaloneToggle.disabledReason', "{0}, {1}", label, stripNewlines(standaloneToggle.title));
								}
								if (element.ariaDescription) {
									label = label + ', ' + stripNewlines(element.ariaDescription);
								}
								return withSubmenuHint(label);
							};
							return standaloneToggle.checkedObservable?.map(getLabel) ?? getLabel(standaloneToggle.checked);
						}
						let label = element.label ? stripNewlines(element?.label) : '';
						if (element.badge) {
							label = element.badgeBeforeLabel
								? stripNewlines(element.badge) + ', ' + label
								: label + ', ' + stripNewlines(element.badge);
						}
						for (const badge of element.additionalBadges ?? []) {
							label = label + ', ' + stripNewlines(badge.label);
						}
						if (element.detail) {
							label = label + ', ' + stripNewlines(element.detail);
						}
						if (element.ariaDescription) {
							label = label + ', ' + stripNewlines(element.ariaDescription);
						} else if (element.description) {
							const descText = typeof element.description === 'string' ? element.description : element.description.value;
							label = label + ', ' + stripNewlines(descText);
						}
						if (element.hover?.content && !element.ariaDescription && !element.description) {
							const hoverContent = element.hover.content;
							const hoverText = typeof hoverContent === 'string' ? hoverContent : isMarkdownString(hoverContent) ? hoverContent.value : dom.isHTMLElement(hoverContent) ? hoverContent.textContent ?? undefined : undefined; if (hoverText && (!element.detail || stripNewlines(element.detail) !== stripNewlines(hoverText))) {
								label = label + ', ' + stripNewlines(hoverText);
							}
						}
						if (element.group?.title) {
							label = label + ', ' + element.group.title;
						}
						const toggleConfig = element.inlineToggle;
						if (toggleConfig) {
							label = label + ', ' + (toggleConfig.checked
								? localize('actionList.inlineToggle.on', "{0}, on", toggleConfig.label)
								: localize('actionList.inlineToggle.off', "{0}, off", toggleConfig.label));
						}
						return withSubmenuHint(label);
					}
					return null;
				},
				getWidgetAriaLabel: () => localize({ key: 'customQuickFixWidget', comment: [`An action widget option`] }, "Action Widget"),
				getSetSize: () => this._visibleMenuItems.filter(item => item.kind === ActionListItemKind.Action).length,
				getPosInSet: (_element, index) => Math.max(
					this._visibleMenuItems.slice(0, index + 1).filter(item => item.kind === ActionListItemKind.Action).length,
					1
				),
				getRole: (e) => {
					switch (e.kind) {
						case ActionListItemKind.Action:
							return 'option';
						case ActionListItemKind.Separator:
							return 'separator';
						default:
							return 'separator';
					}
				},
				getWidgetRole: () => 'listbox',
				...accessibilityProvider
			},
		}));

		this._list.style(defaultListStyles);
		if (this._options?.ariaMultiselectable !== undefined) {
			this._list.getHTMLElement().setAttribute('aria-multiselectable', String(this._options.ariaMultiselectable));
		}

		this._register(this._list.onKeyDown(() => this._setKeyboardNavigation(true)));
		this._register(dom.addDisposableListener(this._list.getHTMLElement(), dom.EventType.MOUSE_MOVE, (e: MouseEvent) => {
			const target = dom.isHTMLElement(e.target) ? e.target.closest('.monaco-list-row.action:not(.option-disabled)') : null;
			if ((e.movementX !== 0 || e.movementY !== 0) && target && this._list.getHTMLElement().contains(target)) {
				this._setKeyboardNavigation(false);
			}
		}));
		this._register(this._list.onMouseClick(e => this.onListClick(e)));
		// Ignore the initial mouseover when a keyboard-invoked menu appears beneath a stationary pointer,
		// so the item under the pointer does not take keyboard focus.
		this._register(this._list.onMouseOver(e => {
			if (!this._ignoreInitialHover) {
				this.onListHover(e);
			}
		}));
		const initialMouseMove = this._register(new MutableDisposable());
		initialMouseMove.value = this._list.onMouseMove(e => {
			if (e.browserEvent.movementX !== 0 || e.browserEvent.movementY !== 0) {
				initialMouseMove.clear();
				this._ignoreInitialHover = false;
				this.onListHover(e);
			}
		});
		this._register(this._list.onMouseDown(e => {
			initialMouseMove.clear();
			this._ignoreInitialHover = false;
			if (e.element?.item && this.focusCondition(e.element)) {
				this._setKeyboardNavigation(false);
			}
		}));
		this._register(this._list.onDidChangeFocus(() => {
			this._updateToolbarFocusability();
			this.onFocus();
		}));
		this._register(this._list.onDidChangeSelection(e => this.onListSelection(e)));
		let canPrefetchVisibleItems = false;
		let visibleItems = new Set<string | IActionListItem<T>>();
		const identity = (item: IActionListItem<T>) => (item.item as { id?: string } | undefined)?.id ?? item;
		const getVisibleItems = () => {
			const first = Math.max(0, this._list.firstVisibleIndex);
			const last = Math.min(this._visibleMenuItems.length - 1, this._list.lastVisibleIndex);
			return this._visibleMenuItems.slice(first, last + 1);
		};
		const visibleItemsUpdate = this._register(new MutableDisposable());
		this._register(dom.scheduleAtNextAnimationFrame(dom.getWindow(this.domNode), () => {
			canPrefetchVisibleItems = true;
		}));
		this._register(this._list.onDidScroll(event => {
			if (!this._isMeasuringWidth) {
				this._layoutSubmenu?.();
			}
			if (canPrefetchVisibleItems && !this._isMeasuringWidth && event.scrollTopChanged && !visibleItemsUpdate.value) {
				visibleItemsUpdate.value = dom.scheduleAtNextAnimationFrame(dom.getWindow(this.domNode), () => {
					visibleItemsUpdate.clear();
					const items = getVisibleItems();
					const previous = visibleItems;
					visibleItems = new Set(items.map(identity));
					for (const item of items) {
						if (!previous.has(identity(item))) {
							item.onDidBecomeVisible?.();
						}
					}
				});
			}
		}));

		this._allMenuItems = [...items];

		// Create filter input and/or secondary heading
		if (this._options?.showFilter || this._options?.secondaryHeading) {
			this._filterContainer = document.createElement('div');
			this._filterContainer.className = 'action-list-filter';
			const filterRow = dom.append(this._filterContainer, dom.$('.action-list-filter-row'));

			if (this._options?.showFilter) {
				this._filterInput = document.createElement('input');
				this._filterInput.type = 'text';
				this._filterInput.className = 'action-list-filter-input';
				this._filterInput.placeholder = this._options?.filterPlaceholder ?? localize('actionList.filter.placeholder', "Search...");
				this._filterInput.value = this._filterText;
				this._filterInput.setAttribute('aria-label', localize('actionList.filter.ariaLabel', "Filter items"));
				filterRow.appendChild(this._filterInput);
				this._register(dom.addDisposableListener(this._filterInput, dom.EventType.KEY_DOWN, e => {
					this._setKeyboardNavigation(true);
					if (e.isComposing || !this._filterInput?.closest('.action-list-submenu-panel')) {
						return;
					}
					const keybinding = this._keybindingService.softDispatch(new StandardKeyboardEvent(e), this._filterInput);
					const isActionWidgetKeybinding = keybinding.kind === ResultKind.KbFound
						&& keybinding.commandId !== null
						&& actionWidgetKeybindingCommands.has(keybinding.commandId);
					// The caret keys edit the filter's text: ArrowLeft only returns from the submenu once the caret is at the start.
					const filterInput = this._filterInput;
					const movesCaret = e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End'
						|| (e.key === 'ArrowLeft' && (filterInput.selectionStart !== 0 || filterInput.selectionEnd !== 0));
					if (isActionWidgetKeybinding || movesCaret || (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey)) {
						e.stopPropagation();
					}
				}));
				if (this._options.tabThroughItemActions) {
					this._register(dom.addDisposableListener(this._filterInput, 'keydown', e => this._handleTabThroughPanelKeyDown(e), true));
				}

				if (this._options.filterAsCombobox) {
					const listElement = this._list.getHTMLElement();
					listElement.id = this._list.domId;
					this._filterInput.setAttribute('role', 'combobox');
					this._filterInput.setAttribute('aria-label', this._filterInput.placeholder);
					this._filterInput.setAttribute('aria-autocomplete', 'list');
					this._filterInput.setAttribute('aria-expanded', 'true');
					this._filterInput.setAttribute('aria-controls', listElement.id);
					this._register(this._list.onDidChangeFocus(() => this._updateFilterActiveDescendant()));
					this._register(dom.addDisposableListener(this._filterInput, 'focus', () => this._updateFilterActiveDescendant()));
					this._register(dom.addDisposableListener(this._filterInput, 'blur', () => this._updateFilterActiveDescendant()));
					this._register(dom.addStandardDisposableListener(this._filterInput, 'keydown', e => {
						const isComposing = this._imeSessionInProgress || e.browserEvent.isComposing || e.keyCode === KeyCode.KEY_IN_COMPOSITION;
						if (isComposing || e.keyCode === KeyCode.LeftArrow || e.keyCode === KeyCode.RightArrow || e.keyCode === KeyCode.Home || e.keyCode === KeyCode.End) {
							e.stopPropagation();
							return;
						}
						const isNavigation = e.keyCode === KeyCode.UpArrow || e.keyCode === KeyCode.DownArrow;
						if (!isNavigation && e.keyCode !== KeyCode.Enter) {
							return;
						}
						if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) {
							if (isNavigation) {
								e.stopPropagation();
							}
							return;
						}
						dom.EventHelper.stop(e, true);
						if (e.keyCode === KeyCode.UpArrow) {
							this.focusPrevious();
						} else if (e.keyCode === KeyCode.DownArrow) {
							this.focusNext();
						} else {
							this.acceptSelected();
						}
					}));
				}

				const filterActions = this._options?.filterActions ?? [];
				if (filterActions.length > 0) {
					const filterActionsContainer = dom.append(filterRow, dom.$('.action-list-filter-actions'));
					const filterActionBar = this._register(new ActionBar(filterActionsContainer));
					filterActionBar.push(filterActions, { icon: true, label: false });
				}

				// While an IME composition is running the input holds intermediate text (e.g. pinyin)
				// which must not drive the filter: re-filtering splices the list, re-highlights a row and
				// re-layouts the popup, all of which disrupt the composition and the IME candidate window.
				// Filter once the composition commits instead.
				const onFilterValueChanged = () => {
					const value = this._filterInput!.value;
					// Restart cancelled compositions without duplicating the trailing input event's live request.
					if (this._imeSessionInProgress || value === this._filterText && !this._filterCts.value?.token.isCancellationRequested) {
						return;
					}
					this._filterText = value;
					this._applyOrUpdateFilter();
					this._options?.onDidChangeFilter?.(value);
				};

				this._register(dom.addDisposableListener(this._filterInput, 'compositionstart', () => {
					this._imeSessionInProgress = true;
					// A dynamic filter request issued for the previous value can still be in flight.
					// Letting it resolve now would splice and re-layout the list underneath the IME
					// candidate window - the very disruption this guard exists to prevent. The
					// committed value starts a fresh request from `compositionend`.
					this._filterCts.value?.cancel();
				}));
				this._register(dom.addDisposableListener(this._filterInput, 'compositionend', () => {
					this._imeSessionInProgress = false;
					onFilterValueChanged();
				}));
				this._register(dom.addDisposableListener(this._filterInput, 'input', onFilterValueChanged));
			}

			if (this._options?.secondaryHeading) {
				const filterLabelEl = dom.append(filterRow, dom.$('.action-list-filter-label'));
				filterLabelEl.textContent = this._options.secondaryHeading;
			}
		}

		// Create footer text
		const describedBy: string[] = [];
		if (this._options?.footerText) {
			this._footerContainer = document.createElement('div');
			this._footerContainer.className = 'action-list-footer';
			this._footerContainer.id = `action-list-footer-${generateUuid()}`;
			describedBy.push(this._footerContainer.id);
			this._renderTextWithActionLink(this._footerContainer, this._options.footerText, this._options.footerAction, 'after');
		}

		// Create header banner
		if (this._options?.headerText) {
			this._headerContainer = document.createElement('div');
			this._headerContainer.className = 'action-list-header';
			if (this._options.headerIcon) {
				const icon = dom.append(this._headerContainer, dom.$('span.action-list-header-icon'));
				icon.classList.add(...ThemeIcon.asClassNameArray(this._options.headerIcon));
				// Decorative: the header text already conveys the meaning.
				icon.setAttribute('aria-hidden', 'true');
			}
			const text = dom.append(this._headerContainer, dom.$('span.action-list-header-text'));
			if (this._options.headerAction) {
				// The link announces its action rather than the linked text, so the list announces the banner text.
				text.id = `action-list-header-${generateUuid()}`;
				describedBy.unshift(text.id);
			}
			this._renderTextWithActionLink(text, this._options.headerText, this._options.headerAction, 'before');

			// The banner is chrome, not an item: pointing at it dismisses a row's hover panel.
			this._register(dom.addDisposableListener(this._headerContainer, dom.EventType.MOUSE_ENTER, () => {
				if (this._options?.persistentHover) {
					this._cancelSubmenuShow();
					this._resetSubmenuPointer();
				} else if (!this._isSubmenuPinned()) {
					this._hideSubmenu();
				}
			}));

			if (this._options.headerLink) {
				const { label, uri } = this._options.headerLink;
				// Trailing space so the link reads as a continuation of the banner text.
				text.append(' ');
				this._register(this._instantiationService.createInstance(Link, text, { label, href: uri.toString(true) }, {}));
			}

			if (this._options.headerDismiss) {
				const onDismiss = this._options.headerDismiss;
				const dismissButton = dom.append(this._headerContainer, dom.$('span.action-list-header-dismiss'));
				dismissButton.appendChild(dom.$(ThemeIcon.asCSSSelector(Codicon.close)));
				dismissButton.tabIndex = 0;
				dismissButton.setAttribute('role', 'button');
				dismissButton.setAttribute('aria-label', localize('actionList.header.dismiss', "Dismiss"));
				const dismiss = () => {
					onDismiss();
					// Refocus the widget first so removing the focused button doesn't trip close-on-blur.
					this.focus();
					this._headerContainer?.remove();
					// Drop the reference so the banner no longer reserves header height, then
					// request a re-layout so the popup shrinks to fit the remaining content.
					this._headerContainer = undefined;
					this._onDidRequestLayout.fire();
				};
				// Generic mouse-up maps to pointer events on iOS, so tap/pen activation
				// works without extra gesture plumbing (raw 'click' is unreliable there).
				this._register(dom.addDisposableGenericMouseUpListener(dismissButton, () => dismiss()));
				this._register(dom.addDisposableListener(dismissButton, dom.EventType.KEY_DOWN, (e: KeyboardEvent) => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault();
						dismiss();
					}
				}));
			}
		}
		if (describedBy.length) {
			this._list.getHTMLElement().setAttribute('aria-describedby', describedBy.join(' '));
		}

		this._applyFilter();

		if (this._list.length && !this._options?.deferInitialFocus) {
			this._focusCheckedOrFirst();
		}

		// ArrowRight opens submenu for the focused item and moves focus into it
		this._register(dom.addDisposableListener(this.domNode, 'keydown', (e: KeyboardEvent) => {
			if (e.key === 'ArrowRight' && !e.isComposing && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
				const focused = this._list.getFocus();
				if (focused.length > 0) {
					const element = this._list.element(focused[0]);
					if (element?.submenuActions?.length || element?.hover?.expandable) {
						dom.EventHelper.stop(e, true);
						const rowElement = this._getRowElement(focused[0]);
						if (rowElement) {
							this._showSubmenuForElement(element, rowElement);
							if (element.hover?.tabThroughPanel) {
								this._focusFirstTabThroughPanelControl(element, rowElement);
							} else {
								this._focusSubmenu();
							}
						}
					}
				}
			}
		}));
		this._register(dom.addDisposableListener(this.domNode, 'keydown', e => this._handleTabThroughPanelKeyDown(e), true));

		if (this._filterInput || this._options?.onType) {
			this._register(dom.addDisposableListener(this.domNode, 'keydown', (e: KeyboardEvent) => {
				const target = e.target;
				if ((this._options?.onType || this._options?.filterAsCombobox) && dom.isHTMLElement(target)
					&& (dom.isEditableElement(target) || target.closest('button, a, [contenteditable="true"], .action-list-submenu-panel'))) {
					return;
				}
				if ((!this._filterInput || !dom.isActiveElement(this._filterInput))
					&& !e.isComposing && e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
					e.preventDefault();
					e.stopPropagation();
					if (this._filterInput) {
						this._filterInput.focus();
						this._filterInput.value = e.key;
						this._filterText = e.key;
						this._applyOrUpdateFilter();
						this._options?.onDidChangeFilter?.(e.key);
					} else {
						this._options?.onType?.(e.key);
					}
				}
			}));
		}
	}

	private _toggleSection(section: string): void {
		const expanding = this._collapsedSections.has(section);
		if (expanding) {
			this._collapsedSections.delete(section);
		} else {
			this._collapsedSections.add(section);
			const focusedItem = this.getFocusedElement();
			if (focusedItem?.section === section && !focusedItem.isSectionToggle) {
				const toggleIndex = this._visibleMenuItems.findIndex(item => item.section === section && item.isSectionToggle);
				if (toggleIndex >= 0) {
					this._list.setFocus([toggleIndex]);
				}
			}
		}
		this._options?.onDidToggleSection?.(section, this._collapsedSections.has(section));
		this._applyFilter();
		if (expanding) {
			// A popup that keeps one height cannot grow, so the new rows would sit unseen
			// below the fold.
			this._revealFirstItemOfSection(section);
		}
	}

	private _revealFirstItemOfSection(section: string): void {
		for (let index = 0; index < this._list.length; index++) {
			const item = this._list.element(index);
			if (item.section === section && !item.isSectionToggle) {
				this._list.reveal(index);
				return;
			}
		}
	}

	private _applyOrUpdateFilter(): void {
		if (!this._delegate.onFilter) {
			this._applyFilter();
			return;
		}

		const filterText = this._filterText;
		this._filterCts.value?.cancel();
		const cts = new CancellationTokenSource();
		this._filterCts.value = cts;
		this._delegate.onFilter(filterText, cts.token).then(items => {
			if (cts.token.isCancellationRequested) {
				return;
			}
			this._allMenuItems = [...items];
			this._applyFilter(true);
		}).catch(() => { /* best-effort */ }).finally(() => {
			// Retain cancelled requests so an interrupted IME search can restart with unchanged text.
			if (this._filterCts.value === cts && !cts.token.isCancellationRequested) {
				this._filterCts.clear();
			}
		});
	}

	private _applyFilter(skipTextFilter = false, fireLayout = true, focusItemId?: string): void {
		this._itemMoveAnimation.clear();
		const filterLower = skipTextFilter ? '' : this._filterText.toLowerCase();
		const isFiltering = !skipTextFilter && filterLower.length > 0;
		const visible: IActionListItem<T>[] = [];

		// Remember the focused item before splice
		const focusedIndexes = this._list.getFocus();
		let focusedItem: IActionListItem<T> | undefined;
		if (focusedIndexes.length > 0) {
			focusedItem = this._list.element(focusedIndexes[0]);
		}

		if (isFiltering) {
			let pendingSeparator: IActionListItem<T> | undefined;
			let filteredSectionItems: IActionListItem<T>[] = [];
			let hasMatchingActionInSection = false;

			const flushFilteredSection = () => {
				if (pendingSeparator && hasMatchingActionInSection) {
					visible.push(pendingSeparator);
				}
				visible.push(...filteredSectionItems);
				pendingSeparator = undefined;
				filteredSectionItems = [];
				hasMatchingActionInSection = false;
			};

			const matchesFilter = (item: IActionListItem<T>) => {
				const label = (item.label ?? '').toLowerCase();
				const descValue = typeof item.description === 'string' ? item.description : (item.description?.value ?? '');
				const filterText = item.filterText?.toLowerCase() ?? '';
				return label.includes(filterLower)
					|| descValue.toLowerCase().includes(filterLower)
					|| filterText.includes(filterLower)
					|| (!!item.toolbarLabels && (item.toolbarActions?.some(action => action.label.toLowerCase().includes(filterLower)) ?? false));
			};

			for (const item of this._allMenuItems) {
				if (item.kind === ActionListItemKind.Header) {
					continue;
				}

				if (item.kind === ActionListItemKind.Separator) {
					flushFilteredSection();
					pendingSeparator = item.label ? item : undefined;
					continue;
				}

				if (item.showAlways) {
					filteredSectionItems.push(item);
					continue;
				}

				if (item.isSectionToggle) {
					continue;
				}

				if (item.filterItems) {
					const matchingFilterItems = matchesFilter(item) ? item.filterItems : item.filterItems.filter(matchesFilter);
					if (matchingFilterItems.length > 0) {
						hasMatchingActionInSection = true;
						filteredSectionItems.push(...matchingFilterItems);
					}
					continue;
				}

				if (matchesFilter(item)) {
					hasMatchingActionInSection = true;
					filteredSectionItems.push(item);
				}
			}

			flushFilteredSection();
		} else {
			for (const item of this._allMenuItems) {
				if (item.kind === ActionListItemKind.Header) {
					visible.push(item);
					continue;
				}

				if (item.kind === ActionListItemKind.Separator) {
					if (item.section && this._collapsedSections.has(item.section)) {
						continue;
					}
					visible.push(item);
					continue;
				}

				// Update icon for section toggle items based on collapsed state
				if (item.isSectionToggle && item.section) {
					const collapsed = this._collapsedSections.has(item.section);
					visible.push({
						...item,
						group: { ...item.group!, icon: collapsed ? Codicon.chevronRight : Codicon.chevronDown },
					});
					continue;
				}
				// Not filtering - check collapsed sections
				if (item.section && this._collapsedSections.has(item.section)) {
					continue;
				}
				visible.push(item);
			}
		}

		// Remove orphaned separators while keeping labeled separators that act as
		// section headers above their following action items.
		const hasActionBefore: boolean[] = [];
		let seenAction = false;
		for (let i = 0; i < visible.length; i++) {
			hasActionBefore[i] = seenAction;
			if (visible[i].kind === ActionListItemKind.Action) {
				seenAction = true;
			}
		}

		const hasActionBeforeNextSeparator: boolean[] = [];
		let seenActionInSection = false;
		for (let i = visible.length - 1; i >= 0; i--) {
			if (visible[i].kind === ActionListItemKind.Action) {
				seenActionInSection = true;
				continue;
			}
			if (visible[i].kind !== ActionListItemKind.Separator) {
				continue;
			}
			hasActionBeforeNextSeparator[i] = seenActionInSection;
			seenActionInSection = false;
		}

		for (let i = visible.length - 1; i >= 0; i--) {
			const item = visible[i];
			if (item.kind !== ActionListItemKind.Separator) {
				continue;
			}
			const hasFollowingActionInSection = hasActionBeforeNextSeparator[i];
			const isLeadingUnlabeledDivider = !item.label && !hasActionBefore[i];
			if (!hasFollowingActionInSection || isLeadingUnlabeledDivider) {
				visible.splice(i, 1);
			}
		}

		// Recompute group title positions based on visible items
		if (this._options?.showGroupTitleOnFirstItem) {
			this._recomputeGroupTitles(visible);
		}

		// Capture whether the filter input currently has focus before splice
		// which may cause DOM changes that shift focus.
		const filterInputHasFocus = this._filterInput && dom.isActiveElement(this._filterInput);
		// Focus is only ours to restore if the list had it. Something outside the list,
		// like a footer control, can rebuild the items while keeping focus itself.
		const listHasFocus = dom.isAncestorOfActiveElement(this._list.getHTMLElement());

		this._visibleMenuItems = visible;
		this._list.splice(0, this._list.length, visible);

		// Notify the parent that a re-layout is needed
		if (fireLayout) {
			this._onDidRequestLayout.fire();
		}

		const restoreItemFocus = (): boolean => {
			const itemId = focusItemId ?? (focusedItem?.item as { id?: string } | undefined)?.id;
			if (!itemId) {
				return false;
			}
			for (let i = 0; i < this._list.length; i++) {
				const element = this._list.element(i);
				if ((element.item as { id?: string } | undefined)?.id === itemId) {
					this._list.setFocus([i]);
					this._list.reveal(i);
					return true;
				}
			}
			return false;
		};

		// Restore focus after splice destroyed DOM elements,
		// otherwise the blur handler in ActionWidgetService closes the widget.
		// Keep focus on the filter input if the user is typing a filter.
		if (filterInputHasFocus) {
			this._filterInput?.focus();
			// Keep a highlighted item in the list so Enter works without pressing DownArrow first
			if (!restoreItemFocus()) {
				this._focusCheckedOrFirst();
			}
		} else if (this._hasLaidOut) {
			// Restore focus to the previously focused item
			if (focusedItem || focusItemId) {
				const restored = restoreItemFocus();
				if (listHasFocus) {
					if (!restored) {
						// The focused row or its toolbar may have been removed by the update.
						this._focusCheckedOrFirst();
					}
					this._list.domFocus();
				}
			}
		}
	}

	/**
	 * Returns the filter container element, if filter is enabled.
	 * The caller is responsible for appending it to the widget DOM.
	 */
	get filterContainer(): HTMLElement | undefined {
		return this._filterContainer;
	}

	get footerContainer(): HTMLElement | undefined {
		return this._footerContainer;
	}

	get headerContainer(): HTMLElement | undefined {
		return this._headerContainer;
	}

	/**
	 * Renders `text`, replacing the last occurrence of the action's label with an independently
	 * focusable link. Keyboard users reach the link from the list with Tab when it is rendered
	 * `after` the list, or with Shift+Tab when it is rendered `before` it.
	 */
	private _renderTextWithActionLink(container: HTMLElement, text: string, action: IAction | undefined, position: 'before' | 'after'): void {
		const nameIndex = action ? text.lastIndexOf(action.label) : -1;
		if (!action || nameIndex < 0) {
			container.append(text);
			return;
		}
		container.append(text.slice(0, nameIndex));
		const label = dom.$('span', undefined, action.label);
		const link = this._register(this._instantiationService.createInstance(Link, container, {
			label,
			href: '#',
			title: action.tooltip,
		}, { opener: () => { void action.run(); } }));
		link.enabled = action.enabled;
		const linkElement = label.parentElement!;
		linkElement.setAttribute('aria-label', action.tooltip || action.label);
		linkElement.setAttribute('aria-haspopup', 'dialog');
		container.append(text.slice(nameIndex + action.label.length));
		const isPlainTab = (e: KeyboardEvent, shiftKey: boolean) => e.key === 'Tab' && e.shiftKey === shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
		this._register(dom.addDisposableListener(this.domNode, 'keydown', e => {
			if (isPlainTab(e, position === 'before') && action.enabled && dom.getActiveElement() === this._list.getHTMLElement()) {
				dom.EventHelper.stop(e, true);
				linkElement.focus();
			}
		}, true));
		this._register(dom.addDisposableListener(linkElement, 'keydown', e => {
			if (e.key === 'Escape') {
				dom.EventHelper.stop(e, true);
				this.hide(true);
			} else if (isPlainTab(e, position === 'after')) {
				dom.EventHelper.stop(e, true);
				this._list.domFocus();
			}
		}));
	}

	get filterInput(): HTMLInputElement | undefined {
		return this._filterInput;
	}

	get closeAnimation(): IActionListCloseAnimation | undefined {
		return this._options?.closeAnimation;
	}

	private focusCondition(element: IActionListItem<unknown>): boolean {
		return element.kind === ActionListItemKind.Action && (!element.disabled || element.focusableWhenDisabled === true);
	}

	private _setKeyboardNavigation(keyboardNavigation: boolean | undefined): void {
		if (this._keyboardNavigation === keyboardNavigation) {
			return;
		}
		this._keyboardNavigation = keyboardNavigation;
		const listElement = this._list.getHTMLElement();
		listElement.classList.toggle('keyboard-navigation', keyboardNavigation === true);
		listElement.classList.toggle('mouse-navigation', keyboardNavigation === false);
	}

	private _updateFilterActiveDescendant(): void {
		if (!this._filterInput) {
			return;
		}
		const [focused] = this._list.getFocus();
		if (dom.isActiveElement(this._filterInput) && focused !== undefined) {
			this._filterInput.setAttribute('aria-activedescendant', this._list.getElementID(focused));
		} else {
			this._filterInput.removeAttribute('aria-activedescendant');
		}
	}

	focus(): void {
		this._setKeyboardNavigation(undefined);
		if (this._filterInput && this._options?.focusFilterOnOpen) {
			this._filterInput.focus();
			// Highlight the first item so Enter works immediately
			this._focusCheckedOrFirst();
			return;
		}
		this._list.domFocus();
		this._focusCheckedOrFirst();
	}

	clearFocus(): void {
		this._list.setFocus([]);
	}

	getFocusedElement(): IActionListItem<T> | undefined {
		const focused = this._list.getFocus();
		if (focused.length > 0) {
			return this._list.element(focused[0]);
		}
		return undefined;
	}

	/** Suspends hover panels while their anchor is hidden or moving, restoring persistent previews when enabled. */
	setHoverEnabled(enabled: boolean): void {
		if (this._hoverEnabled === enabled) {
			return;
		}
		this._hoverEnabled = enabled;
		if (!enabled) {
			this._hideSubmenu();
		} else if (this._options?.persistentHover) {
			const [index] = this._list.getFocus();
			if (index !== undefined) {
				this._showHoverForElement(this._list.element(index), index);
			}
		}
	}

	/** Shows the checked item's hover, falling back to the focused item for persistent previews. */
	showHoverForCheckedItem(): void {
		const element = this._allMenuItems.find(item => item.kind === ActionListItemKind.Action && (item.item as { checked?: boolean } | undefined)?.checked)
			?? (this._options?.persistentHover ? this.getFocusedElement() : undefined);
		if (!element) {
			return;
		}
		if (element.section && this._collapsedSections.has(element.section)) {
			this._toggleSection(element.section);
		}
		const index = this._list.indexOf(element);
		if (index >= 0) {
			this._list.setFocus([index]);
			this._list.reveal(index);
			this._showHoverForElement(element, index);
		}
	}

	/**
	 * Replaces the items in the list in place, preserving the current filter,
	 * without closing the widget. When {@link focusItemId} is provided, that item
	 * ({@link IActionListItem.item}'s `id`) is focused; otherwise the previously
	 * focused item is preserved (matched by id). The widget only re-measures when
	 * the number of visible rows changed.
	 */
	updateItems(items: readonly IActionListItem<T>[], focusItemId?: string, options?: IActionListUpdateOptions): void {
		if (this._pendingSubmenuElement) {
			const pendingId = (this._pendingSubmenuElement.item as { id?: string } | undefined)?.id;
			const pendingItem = options?.preserveHover && pendingId
				? items.find(item => (item.item as { id?: string } | undefined)?.id === pendingId)
				: undefined;
			if (pendingItem) {
				this._pendingSubmenuElement = pendingItem;
			} else {
				this._cancelSubmenuShow();
			}
		}
		const scrollTop = options?.preserveScrollPosition ? this._list.scrollTop : undefined;
		const expandedItemId = (this._currentSubmenuElement?.item as { id?: string } | undefined)?.id;
		const preservedItem = options?.preserveHover && expandedItemId
			? items.find(item => (item.item as { id?: string } | undefined)?.id === (focusItemId ?? expandedItemId))
			: undefined;
		const content = preservedItem?.hover?.content;
		const preservedContent = typeof content === 'function' ? content() : content;
		const preserveHover = !this._currentSubmenuWidget && dom.isHTMLElement(preservedContent) && this._submenuContainer.contains(preservedContent);
		const preserveSubmenu = !!this._currentSubmenuWidget && !!preservedItem?.submenuActions?.length;
		const preservePanel = preserveHover || preserveSubmenu;
		if (!preserveHover && typeof content === 'function' && dom.isHTMLElement(preservedContent)) {
			preservedItem?.hover?.disposeContent?.(preservedContent);
		}
		const previousRow = options?.animateItemMove && preservePanel && this._currentSubmenuElement
			? this._getRowElement(this._list.indexOf(this._currentSubmenuElement))?.getBoundingClientRect()
			: undefined;

		this._allMenuItems = [...items];
		if (preservePanel && preservedItem) {
			this._currentSubmenuElement = preservedItem;
			if (preservedItem.label && preservedItem.hover?.expandable) {
				this._submenuContainer.setAttribute('aria-label', preservedItem.label);
			}
			if (preservedItem.section) {
				this._collapsedSections.delete(preservedItem.section);
			}
		} else if ((options?.preserveHover || this._options?.persistentHover) && this._currentSubmenuElement && !this._allMenuItems.includes(this._currentSubmenuElement)) {
			this._hideSubmenu();
		}
		const previousVisibleCount = this._visibleMenuItems.length;
		// Re-layout only when the number of rows changed. Holding the widget still
		// otherwise keeps it from re-anchoring against a trigger that the same action
		// just re-rendered.
		const suppressHover = this._suppressHover;
		this._suppressHover ||= preservePanel || (!this._currentSubmenuElement && !this._options?.persistentHover);
		try {
			// Restoring focus after a passive refresh must not open an unrequested hover.
			// An explicitly requested focusItemId (e.g. refocusing a row a caller just
			// toggled) is honored unconditionally; only the fallback to the previously
			// expanded hover/submenu's item is gated on actually preserving that panel.
			this._applyFilter(false, false, focusItemId ?? (preservePanel ? expandedItemId : undefined));
		} finally {
			this._suppressHover = suppressHover;
		}
		if (preserveSubmenu && preservedItem) {
			this._currentSubmenuWidget!.updateItems(this._createSubmenuItems(preservedItem.submenuActions!));
		}
		if (this._visibleMenuItems.length !== previousVisibleCount) {
			this._onDidRequestLayout.fire();
		}
		if (preservePanel) {
			this._layoutSubmenu?.();
			if (previousRow && preservedItem) {
				this._animateItemMove(preservedItem, previousRow);
			}
		} else if (focusItemId !== undefined) {
			this.focusItemById(focusItemId, options);
		}
		if (scrollTop !== undefined) {
			this._list.scrollTop = scrollTop;
		}
	}

	private _animateItemMove(item: IActionListItem<T>, previous: DOMRect): void {
		if (this.domNode.closest('.monaco-reduce-motion') || dom.getWindow(this.domNode).matchMedia('(prefers-reduced-motion: reduce)').matches) {
			return;
		}
		const row = this._getRowElement(this._list.indexOf(item));
		if (!row) {
			return;
		}
		const current = row.getBoundingClientRect();
		const bounds = this._list.getHTMLElement().getBoundingClientRect();
		if (previous.top < bounds.top || previous.bottom > bounds.bottom || current.top < bounds.top || current.bottom > bounds.bottom || Math.abs(previous.top - current.top) < 1) {
			return;
		}
		const zoom = dom.getDomNodeZoomLevel(row);
		const background = dom.getComputedStyle(row).backgroundColor;
		// Keep the moving row opaque while it crosses other rows.
		const frame = { zIndex: 1, backgroundColor: asCssVariable('menu.background'), backgroundImage: `linear-gradient(${background}, ${background})` };
		const animation = row.animate([
			{ ...frame, transform: `translateY(${(previous.top - current.top) / zoom}px)` },
			{ ...frame, transform: 'translateY(0)' },
		], { duration: 160, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
		this._itemMoveAnimation.value = toDisposable(() => animation.cancel());
	}

	/**
	 * Focuses an item by id, reapplying focus after the current pointer event.
	 * Preserving scroll also retains active combobox focus.
	 */
	focusItemById(itemId: string, options?: IActionListUpdateOptions): void {
		const focusFilter = !!this._filterInput && (options?.focusFilter || options?.preserveScrollPosition && this._options?.filterAsCombobox && dom.isActiveElement(this._filterInput));
		const focusItem = () => {
			for (let i = 0; i < this._list.length; i++) {
				const el = this._list.element(i);
				if ((el.item as { id?: string })?.id === itemId) {
					this._list.setFocus([i]);
					if (!options?.preserveScrollPosition) {
						this._list.reveal(i);
					}
					if (focusFilter) {
						this._filterInput?.focus();
					} else {
						this._list.domFocus();
					}
					break;
				}
			}
		};
		focusItem();
		// Re-apply after the current event finishes: when triggered by a mouse
		// click, the list's own pointer handling can reset focus after our
		// callback returns, which would otherwise drop the focus highlight.
		queueMicrotask(() => {
			if (this.domNode.isConnected) {
				focusItem();
			}
		});
	}

	/** Restores focus to an item action without scheduling a later list focus. */
	focusItemAction(itemId: string, actionId: string): boolean {
		const item = this._allMenuItems.find(item => (item.item as { id?: string } | undefined)?.id === itemId);
		if (!item) {
			return false;
		}
		if (item.section && this._collapsedSections.has(item.section)) {
			this._toggleSection(item.section);
		}
		const index = this._list.indexOf(item);
		if (index < 0) {
			return false;
		}
		this._list.setFocus([index]);
		this._list.reveal(index);
		const toolbar = this._itemToolbars.get(item);
		const actionIndex = toolbar?.viewItems.findIndex(item => item.action.id === actionId) ?? -1;
		if (!toolbar || actionIndex < 0) {
			return false;
		}
		toolbar.focus(actionIndex);
		return dom.isAncestorOfActiveElement(toolbar.domNode);
	}

	private _updateToolbarFocusability(): void {
		if (!this._options?.tabThroughItemActions) {
			return;
		}
		const [index] = this._list.getFocus();
		const focused = index !== undefined && index < this._list.length ? this._list.element(index) : undefined;
		for (const [item, toolbar] of this._itemToolbars) {
			toolbar.setFocusable(item === focused);
		}
	}

	private _focusCheckedOrFirst(): void {
		const suppressHover = this._suppressHover;
		this._suppressHover = true;
		try {
			const initialFocusItemId = this._initialFocusItemId;
			this._initialFocusItemId = undefined;
			if (initialFocusItemId) {
				for (let i = 0; i < this._list.length; i++) {
					const element = this._list.element(i);
					if (this.focusCondition(element) && (element.item as { id?: string })?.id === initialFocusItemId) {
						this._list.setFocus([i]);
						this._revealOnceLaidOut(i);
						return;
					}
				}
			}
			const [focusedIndex] = this._list.getFocus();
			if (focusedIndex !== undefined) {
				const focusedElement = this._list.element(focusedIndex);
				if (focusedElement && this.focusCondition(focusedElement)) {
					this._revealOnceLaidOut(focusedIndex);
					return;
				}
			}
			// Try to focus the checked item first
			for (let i = 0; i < this._list.length; i++) {
				const element = this._list.element(i);
				if (this.focusCondition(element) && (element.item as { checked?: boolean })?.checked) {
					this._list.setFocus([i]);
					this._revealOnceLaidOut(i);
					return;
				}
			}
			// Set focus on the first focusable item without moving DOM focus
			this._list.focusFirst(undefined, this.focusCondition);
			const focused = this._list.getFocus();
			if (focused.length > 0) {
				this._revealOnceLaidOut(focused[0]);
			}
		} finally {
			this._suppressHover = suppressHover;
			if (this._options?.filterAsCombobox) {
				// The focused row may be unchanged when the filter regains DOM focus.
				this._updateFilterActiveDescendant();
			}
		}
	}

	hide(didCancel?: boolean): void {
		this._delegate.onHide(didCancel);
		this.cts.cancel();
		this._filterCts.value?.cancel();
		this._filterCts.clear();
		this._hideSubmenu();
	}

	/** Update an open searchable list without closing its owning picker. */
	setFilter(value: string, focusItemId?: string): void {
		if (!this._filterInput) { return; }
		this._filterInput.value = value;
		this._filterText = value;
		this._applyOrUpdateFilter();
		if (focusItemId) { this.focusItemById(focusItemId); }
		this._filterInput.focus();
	}

	clearFilter(): boolean {
		if (this._filterInput && this._filterText) {
			this._filterInput.value = '';
			this._filterText = '';
			this._applyOrUpdateFilter();
			this._options?.onDidChangeFilter?.('');
			return true;
		}
		return false;
	}

	/**
	 * Whether this widget uses dynamic height (has filter or collapsible sections).
	 */
	get hasDynamicHeight(): boolean {
		if (this._options?.showFilter) {
			return true;
		}
		return this._allMenuItems.some(item => item.isSectionToggle);
	}

	/**
	 * The height of a single action row in pixels.
	 */
	get lineHeight(): number {
		return this._actionLineHeight;
	}

	/**
	 * Returns the height for an action item, using a taller line height
	 * for items with a detail (second line).
	 */
	protected _getItemHeight(item: IActionListItem<T>): number {
		return this._options?.wrapDetails ? this._measuredItemHeights.get(item) ?? this._itemHeightWith(item, this._options) : this._itemHeightWith(item, this._options);
	}

	/** Row heights depend on the options of the tab the items belong to, not the shown one. */
	private _itemHeightWith(item: IActionListItem<T>, options: IActionListOptions | undefined): number {
		if (item.heightInLines !== undefined && Number.isFinite(item.heightInLines) && item.heightInLines >= 1) {
			return Math.round(item.heightInLines * this._actionLineHeight);
		}
		switch (item.kind) {
			case ActionListItemKind.Header:
				return this._headerLineHeight;
			case ActionListItemKind.Separator:
				return item.detail ? (options?.detailItemHeight ?? 48) : item.label ? this._actionLineHeight : this._separatorLineHeight;
			default:
				if (item.inlineToggle) {
					return options?.inlineToggleItemHeight ?? 70;
				}
				return item.detail ? (options?.detailItemHeight ?? 48) : this._actionLineHeight;
		}
	}

	/**
	 * Computes the total height of all items (including collapsed/filtered items).
	 */
	computeFullHeight(): number {
		return this.computeHeightForItems(this._allMenuItems, undefined, this._options);
	}

	/** Height the list would need for `items`, leaving out anything in a collapsed section. */
	computeHeightForItems(items: readonly IActionListItem<T>[], collapsedSections: ReadonlySet<string> | undefined, options: IActionListOptions | undefined): number {
		let height = 0;
		for (const item of items) {
			// The toggle is the row that reopens its own section, so it stays on screen.
			if (collapsedSections && item.section && !item.isSectionToggle && collapsedSections.has(item.section)) {
				continue;
			}
			height += this._itemHeightWith(item, options);
		}
		return height;
	}

	/**
	 * Computes the total height of visible items in the list.
	 */
	computeListHeight(): number {
		const visibleCount = this._list.length;
		let listHeight = 0;
		for (let i = 0; i < visibleCount; i++) {
			const element = this._list.element(i);
			listHeight += this._getItemHeight(element);
		}
		return listHeight;
	}

	private computeMaxVisibleItemsHeightFor(items: readonly IActionListItem<T>[]): number {
		const maxVisibleItems = this._options?.maxVisibleItems;
		if (maxVisibleItems === undefined) {
			return Number.POSITIVE_INFINITY;
		}
		let height = 0;
		let actionCount = 0;
		for (const item of items) {
			if (actionCount >= maxVisibleItems) {
				break;
			}
			height += this._itemHeightWith(item, this._options);
			if (item.kind === ActionListItemKind.Action) {
				actionCount++;
			}
		}
		return height;
	}

	/**
	 * Computes the height of the visible rows through the
	 * {@link IActionListOptions.maxVisibleItems}th action row, or
	 * `Number.POSITIVE_INFINITY` when the list is not capped.
	 */
	computeMaxVisibleItemsHeight(): number {
		return this.computeMaxVisibleItemsHeightFor(this._visibleMenuItems);
	}

	/**
	 * Computes the full list height capped through the configured maximum
	 * number of visible action rows.
	 */
	computeMaxFullHeight(): number {
		return Math.min(this.computeFullHeight(), this.computeMaxVisibleItemsHeightFor(this._allMenuItems));
	}

	/**
	 * Reveals the item at `index` once the list has its height: before, the list would take any item to be out of view, and
	 * scroll it to the top, hiding the items above it, such as a list's first items above its checked one.
	 */
	private _revealOnceLaidOut(index: number): void {
		if (this._hasLaidOut) {
			this._list.reveal(index);
		}
	}

	/**
	 * Lays out the list widget with the given explicit dimensions.
	 */
	layout(height: number, width?: number): void {
		const firstLayout = !this._hasLaidOut;
		this._hasLaidOut = true;
		if (this._options?.wrapDetails) {
			this.domNode.style.width = width === undefined ? '' : `${width}px`;
		}
		this._list.layout(height, width);
		this.domNode.style.height = `${height}px`;
		// What was focused before the list had its height shows now, scrolling only where it is out of view
		const [focused] = firstLayout ? this._list.getFocus() : [];
		if (focused !== undefined && focused < this._list.length) {
			this._list.reveal(focused);
		}

		// Keep the filter above the list. Skipped when the caller mounted the filter
		// somewhere else entirely (e.g. inside a tab bar), where it has no list to sit above.
		// Moving it unnecessarily would blur the focused search input.
		const listParent = this.domNode.parentElement;
		if (listParent && this._filterContainer?.parentElement === listParent && this._filterContainer.nextSibling !== this.domNode) {
			listParent.insertBefore(this._filterContainer, this.domNode);
		}
		this._layoutSubmenu?.();
	}

	computeMaxWidth(minWidth: number): number {
		const visibleCount = this._list.length;
		const effectiveMinWidth = Math.max(minWidth, this._options?.minWidth ?? 0);
		const rawMaxWidthCap = this._options?.maxWidth ?? Number.POSITIVE_INFINITY;
		const maxWidthCap = Math.max(rawMaxWidthCap, effectiveMinWidth);
		const clamp = (w: number) => Math.min(Math.max(w, effectiveMinWidth), maxWidthCap);
		const totalItemCount = this._allMenuItems.length;
		if (totalItemCount >= 50) {
			return clamp(380);
		}

		if (totalItemCount > visibleCount) {
			// Temporarily splice in all items to measure widths,
			// preventing width jumps when expanding/collapsing sections.
			const visibleItems: IActionListItem<T>[] = [];
			for (let i = 0; i < visibleCount; i++) {
				visibleItems.push(this._list.element(i));
			}
			const height = this._list.renderHeight;
			const scrollTop = this._list.scrollTop;
			const focus = this._list.getFocus();
			const wasMeasuringWidth = this._isMeasuringWidth;
			this._isMeasuringWidth = true;
			try {
				const allItems = [...this._allMenuItems];
				this._list.splice(0, visibleCount, allItems);
				let allItemsHeight = 0;
				for (const item of allItems) {
					allItemsHeight += this._getItemHeight(item);
				}
				this._list.layout(allItemsHeight);

				const itemWidths = this._measureItemWidths(allItems);
				return clamp(Math.max(...itemWidths));
			} finally {
				try {
					this._list.splice(0, this._list.length, visibleItems);
					this._list.layout(height);
					this._list.scrollTop = scrollTop;
					const suppressHover = this._suppressHover;
					this._suppressHover = true;
					try {
						this._list.setFocus(focus);
					} finally {
						this._suppressHover = suppressHover;
					}
				} finally {
					this._isMeasuringWidth = wasMeasuringWidth;
				}
			}
		}

		// All items are visible, measure them directly
		const visibleItems: IActionListItem<T>[] = [];
		for (let i = 0; i < visibleCount; i++) {
			visibleItems.push(this._list.element(i));
		}
		const itemWidths = this._measureItemWidths(visibleItems);
		return clamp(Math.max(...itemWidths));
	}

	focusPrevious() {
		this._setKeyboardNavigation(true);
		if (this._focusFilterResult('previous')) {
			return;
		}
		if (this._filterInput && dom.isActiveElement(this._filterInput)) {
			this._list.domFocus();
			// An item is already highlighted; advance from it instead of jumping to last
			const current = this._list.getFocus();
			if (current.length > 0) {
				this._list.focusPrevious(1, false, undefined, this.focusCondition);
				const focused = this._list.getFocus();
				// If we couldn't move (already at first), go to filter
				if (focused.length > 0 && focused[0] >= current[0]) {
					this._filterInput.focus();
				} else if (focused.length > 0) {
					this._list.reveal(focused[0]);
				}
			} else {
				this._list.focusLast(undefined, this.focusCondition);
				const focused = this._list.getFocus();
				if (focused.length > 0) {
					this._list.reveal(focused[0]);
				}
			}
			return;
		}
		const previousFocus = this._list.getFocus();
		this._list.focusPrevious(1, true, undefined, this.focusCondition);
		const focused = this._list.getFocus();
		if (focused.length > 0) {
			// If focus wrapped (was at first focusable, now at last), move to filter instead
			if (this._filterInput && previousFocus.length > 0 && focused[0] > previousFocus[0]) {
				this._list.setFocus([]);
				this._filterInput.focus();
				return;
			}
			this._list.reveal(focused[0]);
		}
	}

	focusNext() {
		this._setKeyboardNavigation(true);
		if (this._focusFilterResult('next')) {
			return;
		}
		if (this._filterInput && dom.isActiveElement(this._filterInput)) {
			this._list.domFocus();
			// An item is already highlighted; advance from it instead of jumping to first
			const current = this._list.getFocus();
			if (current.length > 0) {
				this._list.focusNext(1, false, undefined, this.focusCondition);
				const focused = this._list.getFocus();
				if (focused.length > 0) {
					this._list.reveal(focused[0]);
				}
			} else {
				this._list.focusFirst(undefined, this.focusCondition);
				const focused = this._list.getFocus();
				if (focused.length > 0) {
					this._list.reveal(focused[0]);
				}
			}
			return;
		}
		const previousFocus = this._list.getFocus();
		this._list.focusNext(1, true, undefined, this.focusCondition);
		const focused = this._list.getFocus();
		if (focused.length > 0) {
			// If focus wrapped (was at last focusable, now at first), move to filter instead
			if (this._filterInput && previousFocus.length > 0 && focused[0] < previousFocus[0]) {
				this._list.setFocus([]);
				this._filterInput.focus();
				return;
			}
			this._list.reveal(focused[0]);
		}
	}

	private _focusFilterResult(direction: 'previous' | 'next'): boolean {
		if (!this._options?.filterAsCombobox || !this._filterInput || !dom.isActiveElement(this._filterInput)) {
			return false;
		}
		if (direction === 'previous') {
			this._list.focusPrevious(1, true, undefined, this.focusCondition);
		} else {
			this._list.focusNext(1, true, undefined, this.focusCondition);
		}
		const [focused] = this._list.getFocus();
		if (focused !== undefined) {
			this._list.reveal(focused);
		}
		return true;
	}

	/** Collapses the section containing the focused row, returning whether it was expanded. */
	collapseFocusedSection(): boolean {
		const section = this._getFocusedSection();
		if (section && !this._collapsedSections.has(section)) {
			this._toggleSection(section);
			return true;
		}
		return false;
	}

	/** Expands the section containing the focused row, returning whether it was collapsed. */
	expandFocusedSection(): boolean {
		const section = this._getFocusedSection();
		if (section && this._collapsedSections.has(section)) {
			this._toggleSection(section);
			return true;
		}
		return false;
	}

	toggleFocusedSection(): boolean {
		const focused = this._list.getFocus();
		if (focused.length === 0) {
			return false;
		}
		const element = this._list.element(focused[0]);
		if (element.isSectionToggle && element.section) {
			this._toggleSection(element.section);
			return true;
		}
		return false;
	}

	/** The focused row's section, if that section has a toggle that can expand it again. */
	private _getFocusedSection(): string | undefined {
		const section = this.getFocusedElement()?.section;
		return section && this._allMenuItems.some(item => item.section === section && item.isSectionToggle) ? section : undefined;
	}

	acceptSelected(preview?: boolean) {
		const focused = this._list.getFocus();
		if (focused.length === 0) {
			return;
		}

		const focusIndex = focused[0];
		const element = this._list.element(focusIndex);
		if (element.disabled || element.kind !== ActionListItemKind.Action) {
			return;
		}

		const event = preview ? new PreviewSelectedEvent() : new AcceptSelectedEvent();
		this._list.setSelection([focusIndex], event);
	}

	private onListSelection(e: IListEvent<IActionListItem<T>>): void {
		if (!e.elements.length) {
			return;
		}
		if (this._options?.suppressDoubleClickActivation && e.browserEvent?.type === dom.EventType.DBLCLICK) {
			this._list.setSelection([]);
			return;
		}

		const element = e.elements[0];
		if (element.disabled) {
			this._list.setSelection([]);
			return;
		}
		if (element.standaloneToggle) {
			this._list.setSelection([]);
			const toggle = this._standaloneToggles.get(element);
			if (toggle && !toggle.disabled) {
				toggle.checked = !toggle.checked;
				element.standaloneToggle.onChange(toggle.checked);
			}
			return;
		}
		if (element.isSectionToggle && element.section) {
			this._list.setSelection([]);
			const section = element.section;
			queueMicrotask(() => {
				this._toggleSection(section);
			});
			return;
		}
		const isPointerActivation = dom.isMouseEvent(e.browserEvent) || e.browserEvent?.type === TouchEventType.Tap;
		if (isPointerActivation) {
			const target = e.browserEvent.target;
			if (dom.isHTMLElement(target) && (target.closest('.action-list-item-toolbar') || target.closest('.action-list-submenu-indicator') || target.closest('.action-list-item-inline-toggle'))) {
				this._list.setSelection([]);
				return;
			}
		}
		if (element.openSubmenuOnClick && (element.submenuActions?.length || element.hover?.expandable) && (isPointerActivation || e.browserEvent instanceof AcceptSelectedEvent)) {
			this._list.setSelection([]);
			this._showSubmenuForItem(element);
			if (!isPointerActivation) {
				this._focusSubmenu();
			}
			return;
		}
		if (element.item && element.kind === ActionListItemKind.Action) {
			const isPreviewEvent = e.browserEvent instanceof PreviewSelectedEvent;
			this._delegate.onSelect(element.item, isPreviewEvent && this._supportsPreview);
		} else {
			this._list.setSelection([]);
		}
	}

	private onFocus() {
		const focused = this._list.getFocus();
		if (focused.length === 0) {
			return;
		}
		const focusIndex = focused[0];
		const element = this._list.element(focusIndex);
		this._delegate.onFocus?.(element.item);

		// Show hover on focus change (suppress during programmatic initial focus)
		if (!this._suppressHover) {
			if (this._options?.persistentHover) {
				this._cancelSubmenuShow();
				this._resetSubmenuPointer();
				this._list.reveal(focusIndex);
			}
			this._showHoverForElement(element, focusIndex);
		}
	}

	private _removeItem(item: IActionListItem<T>): void {
		const index = this._allMenuItems.indexOf(item);
		if (index >= 0) {
			this._allMenuItems.splice(index, 1);
			this._applyFilter();
		}
	}

	private _recomputeGroupTitles(items: readonly IActionListItem<T>[]): void {
		this._groupTitleByIndex.clear();
		const seenTitles = new Set<string>();
		for (let i = 0; i < items.length; i++) {
			const item = items[i];
			if (item.kind === ActionListItemKind.Action && item.group?.title && !seenTitles.has(item.group.title)) {
				seenTitles.add(item.group.title);
				this._groupTitleByIndex.set(i, item.group.title);
			}
		}
	}

	private _measureItemWidths(items: readonly IActionListItem<T>[]): number[] {
		const rows: { element: HTMLElement; item: IActionListItem<T> }[] = [];
		for (let i = 0; i < items.length; i++) {
			const element = this._getRowElement(i);
			if (element) {
				element.style.width = 'auto';
				rows.push({ element, item: items[i] });
			}
		}

		try {
			return rows.map(({ element, item }) => element.getBoundingClientRect().width + (item.detail ? 0 : this._computeToolbarWidth(item)));
		} finally {
			for (const { element } of rows) {
				element.style.width = '';
			}
		}
	}

	private _computeToolbarWidth(item: IActionListItem<T>): number {
		let actionCount = item.toolbarActions?.length ?? 0;
		if (item.onRemove) {
			actionCount++;
		}
		if (actionCount === 0) {
			return 0;
		}
		if (item.toolbarLabels) {
			const toolbar = this._itemToolbars.get(item);
			if (toolbar) {
				return toolbar.domNode.scrollWidth + 16;
			}
		}
		// Each toolbar action button is ~22px (16px icon + padding), plus a 6px row gap and 10px trailing margin.
		const actionButtonWidth = 22;
		return actionCount * actionButtonWidth + 6 + 10;
	}

	private _getRowElement(index: number): HTMLElement | null {
		if (index < 0) {
			return null;
		}
		// eslint-disable-next-line eslint-js/no-restricted-syntax
		return this.domNode.ownerDocument.getElementById(this._list.getElementID(index));
	}

	private _getTabThroughPanelControls(element: IActionListItem<T>, row: HTMLElement): { readonly toolbar: ActionBar | undefined; readonly panelControls: readonly HTMLElement[] } {
		if (element.hover?.tabThroughPanel && this._currentSubmenuElement !== element) {
			this._showSubmenuForElement(element, row);
		}
		return {
			toolbar: this._itemToolbars.get(element),
			panelControls: [
				...this._itemDetailLinks.get(element) ?? [],
				...element.hover?.getTabbableElements?.() ?? [],
				...this._submenuHoverActionElements,
			],
		};
	}

	private _focusFirstTabThroughPanelControl(element: IActionListItem<T>, row: HTMLElement): void {
		const controls = this._getTabThroughPanelControls(element, row);
		if (controls.toolbar?.length()) {
			controls.toolbar.focus(0);
		} else {
			(controls.panelControls[0] ?? this._list.getHTMLElement()).focus();
		}
	}

	private _handleTabThroughPanelKeyDown(event: KeyboardEvent): void {
		if (event.isComposing) {
			return;
		}
		const focused = this._list.getFocus();
		if (focused.length === 0) {
			return;
		}
		const index = focused[0];
		const element = this._list.element(index);
		const detailLinks = this._itemDetailLinks.get(element) ?? [];
		if (!element.hover?.tabThroughPanel && !this._options?.tabThroughItemActions && !detailLinks.length) {
			return;
		}
		const row = this._getRowElement(index);
		const activeElement = dom.getActiveElement();
		if (!row || !dom.isHTMLElement(activeElement)) {
			return;
		}
		const inToolbar = this._itemToolbars.get(element)?.isFocused() ?? false;
		const inPanel = this._submenuContainer.contains(activeElement) || detailLinks.includes(activeElement);

		if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && (inToolbar || inPanel)) {
			dom.EventHelper.stop(event, true);
			this._list.domFocus();
			if (event.key === 'ArrowUp') {
				this.focusPrevious();
			} else {
				this.focusNext();
			}
			return;
		}

		// Ctrl/Meta/Alt+Tab are editor- and OS-level shortcuts (e.g. editor group
		// navigation); only plain Tab and Shift+Tab drive panel traversal.
		if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey) {
			return;
		}

		const controls = this._getTabThroughPanelControls(element, row);
		let target: HTMLElement | undefined;
		if (event.shiftKey) {
			if (inPanel) {
				const panelControlIndex = controls.panelControls.indexOf(activeElement);
				if (panelControlIndex > 0) {
					target = controls.panelControls[panelControlIndex - 1];
				} else if (controls.toolbar?.length()) {
					dom.EventHelper.stop(event, true);
					controls.toolbar.focus(controls.toolbar.length() - 1);
					return;
				} else {
					target = this._list.getHTMLElement();
				}
			} else if (controls.toolbar?.isFocused()) {
				const toolbarIndex = controls.toolbar.viewItems.findIndex((_, actionIndex) => controls.toolbar?.isFocused(actionIndex));
				if (toolbarIndex > 0) {
					dom.EventHelper.stop(event, true);
					controls.toolbar.focus(toolbarIndex - 1);
					return;
				}
				target = this._options?.filterAsCombobox ? this._filterInput : this._list.getHTMLElement();
			}
		} else if (activeElement === this._list.getHTMLElement() || activeElement === this._filterInput) {
			if (controls.toolbar?.length()) {
				dom.EventHelper.stop(event, true);
				controls.toolbar.focus(0);
				return;
			}
			target = controls.panelControls[0];
		} else {
			if (controls.toolbar?.isFocused()) {
				const toolbarIndex = controls.toolbar.viewItems.findIndex((_, actionIndex) => controls.toolbar?.isFocused(actionIndex));
				if (toolbarIndex + 1 < controls.toolbar.length()) {
					dom.EventHelper.stop(event, true);
					controls.toolbar.focus(toolbarIndex + 1);
					return;
				}
				target = controls.panelControls[0];
			} else {
				const panelControlIndex = controls.panelControls.indexOf(activeElement);
				if (panelControlIndex >= 0) {
					target = controls.panelControls[panelControlIndex + 1] ?? this._list.getHTMLElement();
				}
			}
		}

		if (target) {
			dom.EventHelper.stop(event, true);
			target.focus();
		}
	}

	private _showHoverForElement(element: IActionListItem<T>, index: number): void {
		if (this._currentSubmenuElement === element) {
			this._cancelSubmenuHide();
			return;
		}

		const hasHoverContent = !!element.hover?.content;
		const hasSubmenuActions = !!element.submenuActions?.length;

		if ((hasHoverContent || hasSubmenuActions) && !element.submenuButton) {
			const rowElement = this._getRowElement(index);
			if (rowElement) {
				this._showSubmenuForElement(element, rowElement);
			}
			return;
		}

		if (!this._options?.persistentHover) {
			this._hideSubmenu();
		}
	}

	/** Shows the submenu of `item` from its chevron, or toggles it from its submenu button, focusing it as it opens. */
	private _onClickSubmenuIndicator(item: IActionListItem<T>): void {
		if (!item.submenuButton) {
			this._showSubmenuForItem(item);
		} else if (this._currentSubmenuElement === item) {
			this._hideSubmenu();
		} else {
			this._showSubmenuForItem(item);
			if (this._currentSubmenuElement === item) {
				this._focusSubmenu();
			}
		}
	}

	private _focusSubmenu(): void {
		if (this._currentSubmenuWidget) {
			this._currentSubmenuWidget.focus();
		} else {
			this._submenuContainer.focus();
		}
	}

	private _showSubmenuForItem(item: IActionListItem<T>): void {
		const index = this._list.indexOf(item);
		if (index >= 0) {
			const rowElement = this._getRowElement(index);
			if (rowElement) {
				this._showSubmenuForElement(item, rowElement);
			}
		}
	}

	private _showSubmenuForElement(element: IActionListItem<T>, anchor: HTMLElement): void {
		if (!this._hoverEnabled) {
			return;
		}
		this._cancelSubmenuHide();
		if (this._currentSubmenuElement === element) {
			return;
		}

		const parentWidget = this.domNode.closest<HTMLElement>('.action-widget');
		if (parentWidget) {
			finishActionWidgetOpeningAnimation(parentWidget);
		}
		this._currentSubmenuElement = element;
		this._clearSubmenuContainer();

		this._setPanelAnchor(anchor, element);

		// Set after clearing, which is what removes the previous item's class.
		this._submenuPanelClassName = element.hover?.panelClassName;
		if (this._submenuPanelClassName) {
			this._submenuContainer.classList.add(this._submenuPanelClassName);
		}

		const preserveVerticalPosition = element.hover?.preserveVerticalPosition;
		const hasSubmenuActions = !!element.submenuActions?.length;
		const scrollableContent = preserveVerticalPosition || element.hover?.alignToParentBottom || (!hasSubmenuActions && !this._options?.persistentHover && !element.hover?.alignToParent);
		const content = scrollableContent ? dom.$('.action-list-submenu-content') : this._submenuContainer;
		const viewport = scrollableContent ? dom.$('.action-list-submenu-viewport', undefined, content) : undefined;
		const scrollbar = viewport && !hasSubmenuActions ? this._submenuDisposables.add(new DomScrollableElement(viewport, {
			horizontal: ScrollbarVisibility.Hidden,
			vertical: ScrollbarVisibility.Auto,
			consumeMouseWheelIfScrollbarIsNeeded: true,
			useShadows: false,
		})) : undefined;
		if (scrollbar && viewport) {
			this._submenuContainer.appendChild(scrollbar.getDomNode());
			this._submenuDisposables.add(dom.addDisposableListener(viewport, dom.EventType.SCROLL, () => scrollbar.scanDomNode()));
			this._submenuDisposables.add(dom.addDisposableListener(this._submenuContainer, dom.EventType.KEY_DOWN, e => {
				const event = new StandardKeyboardEvent(e);
				if (event.equals(KeyCode.PageDown) || event.equals(KeyCode.PageUp)) {
					dom.EventHelper.stop(e, true);
					scrollbar.setScrollPosition({
						scrollTop: scrollbar.getScrollPosition().scrollTop + (event.equals(KeyCode.PageDown) ? 1 : -1) * viewport.clientHeight,
					});
				}
			}));
		} else if (viewport) {
			this._submenuContainer.appendChild(viewport);
		}

		// When the item has hover content, render it as a header
		let hoverHeader: HTMLElement | undefined;
		const hoverContent = typeof element.hover?.content === 'function' ? element.hover.content() : element.hover?.content;
		if (hoverContent) {
			if (dom.isHTMLElement(hoverContent)) {
				hoverHeader = hoverContent;
				// The hover element is owned by the caller and reused across shows,
				// so its disposable must NOT be tied to the per-navigation submenu
				// store (which is cleared every time the submenu switches). Tearing
				// it down there would destroy reused content — e.g. Button widgets
				// remove their DOM on dispose, leaving an empty hover. Track it for
				// the widget's lifetime instead.
				if (element.hover?.disposable) {
					this._register(element.hover.disposable);
				}
			} else {
				const markdown = typeof hoverContent === 'string' ? new MarkdownString(hoverContent) : hoverContent;
				const linkHandler = this._options?.linkHandler;
				const rendered = renderMarkdown(markdown, {
					actionHandler: (url: string) => {
						const uri = URI.parse(url);
						if (linkHandler) {
							linkHandler(uri, element);
						} else {
							this._openerService.open(uri, { allowCommands: true });
						}
					},
				});
				this._submenuDisposables.add(rendered);
				hoverHeader = rendered.element;
			}
			hoverHeader.classList.add('action-list-submenu-hover-header');
			hoverHeader.classList.toggle('content-owns-padding', element.hover?.contentOwnsPadding === true);
			if (element.submenuActions?.length) {
				hoverHeader.classList.add('has-submenu');
			}
			content.appendChild(hoverHeader);
		}

		if (element.hover?.actions?.length) {
			const statusBarElement = dom.$('.hover-row.status-bar');
			const actionsElement = dom.append(statusBarElement, dom.$('.actions'));
			for (const action of element.hover.actions) {
				const keybinding = this._keybindingService.lookupKeybinding(action.commandId);
				const hoverAction = this._submenuDisposables.add(HoverAction.render(actionsElement, {
					label: action.label,
					commandId: action.commandId,
					run: target => action.run(target),
					iconClass: action.iconClass,
				}, keybinding?.getLabel() ?? null));
				this._submenuHoverActionElements.push(hoverAction.actionContainer);
			}
			this._submenuContainer.appendChild(statusBarElement);
		}

		// Show container before creating widget so List can measure during construction
		this._submenuContainer.style.display = '';
		this._submenuContainer.style.position = 'absolute';
		// An expandable hover panel is a named region the user travels into, so it says
		// what it is. A panel carrying a submenu list leaves the semantics to that list.
		if (element.hover?.expandable) {
			this._submenuContainer.setAttribute('role', 'dialog');
			if (element.label) {
				this._submenuContainer.setAttribute('aria-label', element.label);
			}
		} else {
			this._submenuContainer.removeAttribute('role');
		}

		const targetWindow = dom.getWindow(this.domNode);

		let totalHeight = 0;
		let maxWidth = hoverHeader ? Math.ceil(hoverHeader.getBoundingClientRect().width / dom.getDomNodeZoomLevel(hoverHeader)) : 0;
		let submenuWidget: ActionListWidget<IAction> | undefined;

		if (hasSubmenuActions) {
			const submenuItems = this._createSubmenuItems(element.submenuActions!);

			const submenuDelegate: IActionListDelegate<IAction> = {
				onHide: () => { },
				onSelect: (action) => {
					action.run();
					const parentItem = this._currentSubmenuElement?.item;
					this._hideSubmenu();
					if (parentItem) {
						this._delegate.onSelect(parentItem);
					}
					this.hide();
				},
			};

			const createdSubmenuWidget = this._submenuDisposables.add(this._instantiationService.createInstance(
				ActionListWidget<IAction>,
				'submenu',
				false,
				submenuItems,
				submenuDelegate,
				undefined,
				element.submenuOptions,
			));
			submenuWidget = createdSubmenuWidget;
			if (createdSubmenuWidget.headerContainer) {
				content.appendChild(createdSubmenuWidget.headerContainer);
			}
			if (createdSubmenuWidget.filterContainer) {
				content.appendChild(createdSubmenuWidget.filterContainer);
			}
			content.appendChild(createdSubmenuWidget.domNode);
			if (createdSubmenuWidget.footerContainer) {
				content.appendChild(createdSubmenuWidget.footerContainer);
			}
			this._currentSubmenuWidget = createdSubmenuWidget;

			// The submenu widget's constructor focuses its first item by
			// default; clear that until the user actually navigates into
			// the submenu (via ArrowRight) so it doesn't render as if
			// selected while the parent list still has focus.
			createdSubmenuWidget.clearFocus();

			const computeSubmenuHeight = () => Math.min(createdSubmenuWidget.computeListHeight(), createdSubmenuWidget.computeMaxVisibleItemsHeight());
			totalHeight = computeSubmenuHeight();
			createdSubmenuWidget.layout(totalHeight);
			const submenuMaxWidth = createdSubmenuWidget.computeMaxWidth(0);
			maxWidth = Math.max(maxWidth, submenuMaxWidth, createdSubmenuWidget.footerContainer?.offsetWidth ?? 0);
			createdSubmenuWidget.layout(totalHeight, maxWidth);
			createdSubmenuWidget.domNode.style.width = `${maxWidth}px`;
			if (element.submenuOptions) {
				this._submenuContainer.style.boxSizing = 'border-box';
				this._submenuContainer.style.width = `${maxWidth + 10}px`;
			}
			this._submenuDisposables.add(createdSubmenuWidget.onDidRequestLayout(() => {
				totalHeight = computeSubmenuHeight();
				createdSubmenuWidget.layout(totalHeight, maxWidth);
				this._layoutSubmenu?.();
			}));

			// Keyboard navigation in submenu
			this._submenuDisposables.add(dom.addDisposableListener(content, 'keydown', (e: KeyboardEvent) => {
				if (e.key === 'Escape') {
					dom.EventHelper.stop(e, true);
					this._hideSubmenu();
					this.hide();
				} else if (e.key === 'ArrowLeft') {
					dom.EventHelper.stop(e, true);
					this._hideSubmenu();
					this._setKeyboardNavigation(true);
					this._list.domFocus();
				} else if (e.key === 'Enter' || e.key === ' ') {
					dom.EventHelper.stop(e, true);
					createdSubmenuWidget.acceptSelected();
				} else if (e.key === 'ArrowDown') {
					dom.EventHelper.stop(e, true);
					createdSubmenuWidget.focusNext();
				} else if (e.key === 'ArrowUp') {
					dom.EventHelper.stop(e, true);
					createdSubmenuWidget.focusPrevious();
				}
			}));
		}

		let openingPanelHeight: number | undefined;
		let openingPanelTop: number | undefined;
		const layout = () => {
			const currentElement = this._currentSubmenuElement;
			if (!currentElement || this._layoutSubmenu !== layout) {
				return;
			}
			finishActionWidgetOpeningAnimation(this._submenuContainer);
			// Width measurement and virtualization can replace or recycle the original row.
			const index = this._list.indexOf(currentElement);
			const row = index >= 0 ? this._getRowElement(index) : null;
			const persistent = this._options?.persistentHover;
			if (!row && (!persistent || !this._allMenuItems.includes(currentElement))) {
				this._hideSubmenu();
				return;
			}
			this._setPanelAnchor(row ?? undefined, currentElement);
			const parentRect = this.domNode.getBoundingClientRect();
			const alignToParent = persistent || currentElement.hover?.alignToParent || currentElement.hover?.alignToParentBottom;
			const edgeRect = alignToParent
				? this.domNode.parentElement?.closest('.action-widget')?.getBoundingClientRect() ?? parentRect
				: parentRect;
			const anchorRect = row?.getBoundingClientRect() ?? edgeRect;
			const zoom = alignToParent || preserveVerticalPosition ? dom.getDomNodeZoomLevel(this.domNode) : 1;
			if (persistent) {
				this._submenuContainer.style.width = `${edgeRect.width / zoom}px`;
			}
			let panelRect = this._submenuContainer.getBoundingClientRect();
			let panelWidth = alignToParent ? panelRect.width : maxWidth + 10;
			const gap = alignToParent ? 0 : 4;
			const viewportMargin = 4;
			const spaceRight = targetWindow.innerWidth - viewportMargin - edgeRect.right - gap;
			const spaceLeft = edgeRect.left - viewportMargin - gap;

			if (!alignToParent && !hasSubmenuActions) {
				// Keep previews beside their row while retaining a readable content width.
				const minimumPanelWidth = Math.min(panelWidth, 240);
				const availableSideWidth = Math.max(spaceRight, spaceLeft);
				if (availableSideWidth >= minimumPanelWidth) {
					panelWidth = Math.min(panelWidth, availableSideWidth);
				}
			}

			// On a narrow viewport (e.g. a phone) neither side may have room for the
			// panel next to its anchor. Clamp its width to what actually fits
			// on-screen so it can be reflowed into the viewport rather than
			// overflowing off one edge.
			if (!alignToParent) {
				const availableWidth = targetWindow.innerWidth - 2 * viewportMargin;
				if (panelWidth > availableWidth) {
					panelWidth = Math.max(availableWidth, 0);
				}
				this._submenuContainer.style.boxSizing = 'border-box';
				this._submenuContainer.style.width = `${panelWidth}px`;
			}

			let showRight = spaceRight >= panelWidth || spaceRight >= spaceLeft;
			if (persistent && this._submenuSide && (this._submenuSide === 'right' ? spaceRight : spaceLeft) >= panelWidth) {
				showRight = this._submenuSide === 'right';
			}
			if (persistent) {
				this._submenuSide = showRight ? 'right' : 'left';
			}
			let left = showRight
				? edgeRect.right - parentRect.left + gap
				: edgeRect.left - parentRect.left - panelWidth - gap;

			// Clamp the final position so the panel always renders fully
			// on-screen, which the width clamp above alone cannot guarantee once
			// the anchor itself sits close to a viewport edge.
			const pageLeft = parentRect.left + left;
			if (pageLeft < viewportMargin) {
				left += viewportMargin - pageLeft;
			} else if (pageLeft + panelWidth > targetWindow.innerWidth - viewportMargin) {
				left -= (pageLeft + panelWidth) - (targetWindow.innerWidth - viewportMargin);
			}

			panelRect = this._submenuContainer.getBoundingClientRect();
			// The scroll viewport still has its previous height when content changes.
			const panelHeight = viewport && scrollbar && !preserveVerticalPosition
				? content.getBoundingClientRect().height + panelRect.height - scrollbar.getDomNode().getBoundingClientRect().height
				: panelRect.height;
			this._submenuContainer.style.left = `${left / zoom}px`;
			this._submenuContainer.style.transformOrigin = showRight ? 'top left' : 'top right';
			if (preserveVerticalPosition) {
				openingPanelHeight ??= panelHeight / zoom;
			}
			const anchorHeight = openingPanelHeight !== undefined ? openingPanelHeight * zoom : panelHeight;
			const bottomBoundary = currentElement.hover?.alignToParentBottom ? Math.min(edgeRect.bottom, targetWindow.innerHeight) : targetWindow.innerHeight;
			let top = currentElement.hover?.alignToParentBottom
				? bottomBoundary - parentRect.top - anchorHeight
				: openingPanelTop !== undefined
					? openingPanelTop * zoom
					: row && currentElement.hover?.alignToParentTop
						? (this.domNode.parentElement?.closest('.action-widget')?.getBoundingClientRect().top ?? parentRect.top) - parentRect.top
						: row && currentElement.hover?.alignToAnchorTop
							? anchorRect.top - parentRect.top
							: row
								? anchorRect.top - parentRect.top + (anchorRect.height - anchorHeight) / 2
								: panelRect.top - parentRect.top;
			if (preserveVerticalPosition && currentElement.hover?.alignToAnchorTop && viewport && submenuWidget) {
				const outerChromeHeight = panelRect.height - viewport.getBoundingClientRect().height;
				const submenuChromeHeight = (submenuWidget.headerContainer?.offsetHeight ?? 0)
					+ (submenuWidget.filterContainer?.offsetHeight ?? 0)
					+ (submenuWidget.footerContainer?.offsetHeight ?? 0);
				const desiredPanelHeight = outerChromeHeight + (submenuChromeHeight + totalHeight) * zoom;
				top = Math.min(top, targetWindow.innerHeight - parentRect.top - desiredPanelHeight - 8);
			}
			const panelBottom = parentRect.top + top + anchorHeight;
			if (panelBottom > bottomBoundary && !(preserveVerticalPosition && currentElement.hover?.alignToAnchorTop)) {
				top -= panelBottom - bottomBoundary + 8;
			}
			if (parentRect.top + top < 0) {
				top = -parentRect.top;
			}
			this._submenuContainer.style.left = `${left / zoom}px`;
			if (preserveVerticalPosition) {
				openingPanelTop ??= top / zoom;
			}
			const availablePanelHeight = currentElement.hover?.alignToParentBottom
				? bottomBoundary - 8
				: targetWindow.innerHeight - parentRect.top - top - 8;
			if (viewport && scrollbar) {
				const chromeHeight = (panelRect.height - scrollbar.getDomNode().getBoundingClientRect().height) / zoom;
				const availableHeight = Math.max(0, availablePanelHeight / zoom - chromeHeight);
				viewport.style.height = `${Math.min(content.getBoundingClientRect().height / zoom, availableHeight)}px`;
				scrollbar.scanDomNode();
			} else if (viewport && submenuWidget) {
				const chromeHeight = (panelRect.height - viewport.getBoundingClientRect().height) / zoom;
				const availableHeight = Math.max(0, availablePanelHeight / zoom - chromeHeight);
				const submenuChromeHeight = (submenuWidget.headerContainer?.offsetHeight ?? 0)
					+ (submenuWidget.filterContainer?.offsetHeight ?? 0)
					+ (submenuWidget.footerContainer?.offsetHeight ?? 0);
				const submenuHeight = totalHeight === 0 ? 0 : Math.max(this._actionLineHeight, Math.min(totalHeight, availableHeight - submenuChromeHeight));
				submenuWidget.layout(submenuHeight, maxWidth);
				viewport.style.height = `${submenuChromeHeight + submenuHeight}px`;
			}
			if (currentElement.hover?.alignToParentBottom) {
				top = Math.max(0, bottomBoundary - this._submenuContainer.getBoundingClientRect().height) - parentRect.top;
			}
			this._submenuContainer.style.top = `${top / zoom}px`;
		};
		this._layoutSubmenu = layout;
		layout();
		this._submenuContainer.classList.toggle(ACTION_WIDGET_ANIMATED_CLASS, hasSubmenuActions);
		// tabThroughPanel content (e.g. a GitHub reference hover) can grow when
		// focus reveals bounded text, in which case the panel must reposition
		// itself, not just the row that measured it before the content changed.
		if ((this._options?.persistentHover || element.hover?.alignToParent || element.hover?.tabThroughPanel || preserveVerticalPosition || element.hover?.alignToParentBottom) && this._currentSubmenuElement === element) {
			if (!submenuWidget) {
				const scheduledLayout = this._submenuDisposables.add(new MutableDisposable());
				const observer = this._submenuDisposables.add(new dom.DisposableResizeObserver('ActionListWidget.hoverPanel', () => {
					if (!scheduledLayout.value) {
						// Layout can resize the observed panel, so run it outside resize observation.
						scheduledLayout.value = dom.scheduleAtNextAnimationFrame(targetWindow, () => {
							scheduledLayout.clear();
							layout();
						});
					}
				}, targetWindow));
				this._submenuDisposables.add(observer.observe(viewport ? content : this._submenuContainer, { box: 'border-box' }));
			}
		}
		if (this._currentSubmenuElement === element) {
			this._submenuDisposables.add(dom.addDisposableListener(targetWindow, dom.EventType.RESIZE, () => {
				this._cancelSubmenuShow();
				this._resetSubmenuPointer();
				layout();
			}));
		}
	}

	private _createSubmenuItems(submenuActions: readonly IAction[]): IActionListItem<IAction>[] {
		const submenuItems: IActionListItem<IAction>[] = [];
		const submenuGroups = submenuActions.filter((action): action is SubmenuAction => action instanceof SubmenuAction);
		const groupsWithActions = submenuGroups.filter(group => group.actions.length > 0);
		for (let groupIndex = 0; groupIndex < groupsWithActions.length; groupIndex++) {
			const group = groupsWithActions[groupIndex];
			if (group.label) {
				submenuItems.push({
					kind: ActionListItemKind.Header,
					group: { title: group.label },
					label: group.label,
				});
			}
			for (const child of group.actions) {
				const extendedChild = child as IAction & { icon?: ThemeIcon; hoverContent?: string; onRemove?: () => void };
				const icon = extendedChild.icon
					?? ThemeIcon.fromId(child.checked ? Codicon.check.id : Codicon.blank.id);
				const hoverContent = extendedChild.hoverContent;
				const hover = hoverContent
					? new MarkdownString().appendText(`${child.label}\n`).appendMarkdown(hoverContent)
					: undefined;
				submenuItems.push({
					item: child,
					kind: ActionListItemKind.Action,
					label: child.label,
					description: child.tooltip && child.tooltip !== child.label ? child.tooltip : undefined,
					group: { title: '', icon },
					disabled: !child.enabled,
					hideIcon: false,
					hover: hover ? { content: hover } : undefined,
					tooltip: child.tooltip || child.label,
					onRemove: extendedChild.onRemove,
					submenuActions: child instanceof SubmenuAction ? [new SubmenuAction(child.id, '', child.actions)] : undefined,
				});
			}
			if (groupIndex < groupsWithActions.length - 1) {
				submenuItems.push({ kind: ActionListItemKind.Separator, label: '' });
			}
		}
		for (const action of submenuActions) {
			if (!(action instanceof SubmenuAction)) {
				const extendedAction = action as IAction & { icon?: ThemeIcon; hoverContent?: string; onRemove?: () => void };
				const icon = extendedAction.icon
					?? ThemeIcon.fromId(action.checked ? Codicon.check.id : Codicon.blank.id);
				const hoverContent = extendedAction.hoverContent;
				const hover = hoverContent
					? new MarkdownString().appendText(`${action.label}\n`).appendMarkdown(hoverContent)
					: undefined;
				submenuItems.push({
					item: action,
					kind: ActionListItemKind.Action,
					label: action.label,
					description: action.tooltip && action.tooltip !== action.label ? action.tooltip : undefined,
					group: { title: '', icon },
					disabled: !action.enabled,
					hideIcon: false,
					hover: hover ? { content: hover } : undefined,
					tooltip: action.tooltip || action.label,
					onRemove: extendedAction.onRemove,
				});
			}
		}
		return submenuItems;
	}

	private _setPanelAnchor(row?: HTMLElement, element?: IActionListItem<T>): void {
		if (this._panelAnchor !== row) {
			this._panelAnchor?.classList.remove('panel-anchor');
			if (this._panelAnchor?.hasAttribute('aria-haspopup') && this._panelAnchor.ariaExpanded === 'true') {
				this._panelAnchor.ariaExpanded = 'false';
			}
			this._panelAnchor = row;
		}
		row?.classList.add('panel-anchor');
		if (row && element && hasExpandablePanel(element) && row.ariaExpanded !== 'true') {
			row.ariaExpanded = 'true';
		}
	}

	private _hideSubmenu(): void {
		this._cancelSubmenuHide();
		this._cancelSubmenuShow();
		this._currentSubmenuElement = undefined;
		this._submenuSide = undefined;
		this._clearSubmenuContainer();
		this._submenuContainer.style.display = 'none';
	}

	/**
	 * Clears the submenu/hover panel. If focus currently lives inside the panel
	 * (e.g. the user clicked a button in the hover content), focus is first moved
	 * back to the list. Otherwise clearing the panel would drop focus to <body>,
	 * which blurs the action widget and dismisses it.
	 */
	private _clearSubmenuContainer(): void {
		this._cancelSubmenuHide();
		this._cancelSubmenuShow();
		this._layoutSubmenu = undefined;
		this._submenuContainer.classList.remove(ACTION_WIDGET_ANIMATED_CLASS);
		this._resetSubmenuPointer();
		if (this._submenuContainer.contains(dom.getActiveElement())) {
			this._list.domFocus();
		}
		this._submenuDisposables.clear();
		this._currentSubmenuWidget = undefined;
		this._submenuHoverActionElements = [];
		if (this._submenuPanelClassName) {
			this._submenuContainer.classList.remove(this._submenuPanelClassName);
			this._submenuPanelClassName = undefined;
		}
		this._submenuContainer.removeAttribute('role');
		this._submenuContainer.removeAttribute('aria-label');
		this._setPanelAnchor();
		dom.clearNode(this._submenuContainer);
		this._submenuContainer.style.width = '';
		this._submenuContainer.style.boxSizing = this._options?.persistentHover ? 'border-box' : '';
	}

	private _scheduleSubmenuHide(): void {
		this._cancelSubmenuHide();
		if (this._options?.persistentHover || this._isSubmenuPinned()) {
			return;
		}
		this._submenuHideTimeout = setTimeout(() => {
			this._hideSubmenu();
		}, 300);
	}

	/** Whether the open submenu came from a submenu button, so it stays open wherever the pointer goes until dismissed. */
	private _isSubmenuPinned(): boolean {
		return !!this._currentSubmenuElement?.submenuButton;
	}

	private _cancelSubmenuHide(): void {
		if (this._submenuHideTimeout !== undefined) {
			clearTimeout(this._submenuHideTimeout);
			this._submenuHideTimeout = undefined;
		}
	}

	private _scheduleSubmenuShow(element: IActionListItem<T>, pointer: MouseEvent): void {
		this._cancelSubmenuShow();
		this._pendingSubmenuElement = element;
		let delay = this._options?.submenuHoverDelay ?? 500;
		if (this._usesSubmenuPointerIntent()) {
			delay = 0;
			const origin = this._submenuPointerOrigin;
			if (origin && pointer.clientX !== origin.x && this._currentSubmenuElement && new dom.SafeTriangle(origin.x, origin.y, this._submenuContainer).contains(pointer.clientX, pointer.clientY)) {
				// Give a diagonal path into the current card a bounded grace period.
				const now = Date.now();
				this._submenuPointerGraceDeadline ??= now + 200;
				delay = Math.max(0, this._submenuPointerGraceDeadline - now);
			}
		}
		const show = () => {
			this._submenuShowTimeout = undefined;
			const pendingElement = this._pendingSubmenuElement;
			this._pendingSubmenuElement = undefined;
			if (!pendingElement) {
				return;
			}
			const index = this._list.indexOf(pendingElement);
			const rowElement = index >= 0 ? this._getRowElement(index) : null;
			if (rowElement) {
				this._showSubmenuForElement(pendingElement, rowElement);
				if (this._usesSubmenuPointerIntent()) {
					this._updateSubmenuPointer(pointer);
				}
			}
		};
		if (delay === 0) {
			show();
		} else {
			this._submenuShowTimeout = setTimeout(show, delay);
		}
	}

	private _updateSubmenuPointer(event: MouseEvent): void {
		this._submenuPointerOrigin = { x: event.clientX, y: event.clientY };
		this._submenuPointerGraceDeadline = undefined;
	}

	private _resetSubmenuPointer(): void {
		this._submenuPointerOrigin = undefined;
		this._submenuPointerGraceDeadline = undefined;
	}

	private _usesSubmenuPointerIntent(): boolean {
		return this._options?.persistentHover === true || this._options?.submenuPointerIntent === true;
	}

	private _cancelSubmenuShow(): void {
		this._pendingSubmenuElement = undefined;
		if (this._submenuShowTimeout !== undefined) {
			clearTimeout(this._submenuShowTimeout);
			this._submenuShowTimeout = undefined;
		}
	}

	private _restoreListFocusBeforeHidingToolbar(nextIndex: number | undefined): void {
		const activeElement = dom.getActiveElement();
		if (this._options?.tabThroughItemActions && this._list.getFocus()[0] !== nextIndex
			&& dom.isHTMLElement(activeElement) && this.domNode.contains(activeElement) && activeElement.closest('.action-list-item-toolbar')) {
			this._list.domFocus();
		}
	}

	private async onListHover(e: IListMouseEvent<IActionListItem<T>>) {
		const element = e.element;

		if (element && element.item && this.focusCondition(element)) {
			this._setKeyboardNavigation(false);
			const focus = typeof e.index === 'number' ? [e.index] : [];
			this._restoreListFocusBeforeHidingToolbar(e.index);
			// Check if the hover target is inside a toolbar - if so, skip the splice
			// to avoid re-rendering which would destroy the element mid-hover.
			// But still maintain submenu state for items with submenu actions.
			const isHoveringToolbar = dom.isHTMLElement(e.browserEvent.target) && e.browserEvent.target.closest('.action-list-item-toolbar') !== null;
			if (isHoveringToolbar) {
				if (!element.submenuActions?.length) {
					this._cancelSubmenuShow();
				}
				this._list.setFocus(this._options?.tabThroughItemActions ? focus : []);
				return;
			}

			// Set focus immediately for responsive hover feedback
			const isCurrent = this._currentSubmenuElement === element;
			const keepsSubmenu = !isCurrent && this._isSubmenuPinned();
			// A submenu button, not hovering, opens its row's submenu.
			const hasPanel = !!(element.submenuActions?.length || element.hover?.content) && (isCurrent || !element.submenuButton);
			const suppressHover = this._suppressHover;
			if (hasPanel || keepsSubmenu || this._usesSubmenuPointerIntent()) {
				this._suppressHover = true;
			}
			try {
				this._list.setFocus(focus);
			} finally {
				this._suppressHover = suppressHover;
			}

			if (keepsSubmenu) {
				return;
			}

			if (hasPanel) {
				if (isCurrent) {
					this._cancelSubmenuHide();
					this._cancelSubmenuShow();
					if (this._usesSubmenuPointerIntent()) {
						this._updateSubmenuPointer(e.browserEvent);
					}
				} else {
					if (!this._usesSubmenuPointerIntent()) {
						this._hideSubmenu();
					}
					this._scheduleSubmenuShow(element, e.browserEvent);
				}
				return;
			}

			if (this._currentSubmenuElement === element) {
				this._cancelSubmenuHide();
			} else {
				this._cancelSubmenuShow();
				if (this._options?.submenuPointerIntent) {
					this._scheduleSubmenuHide();
				} else if (!this._options?.persistentHover) {
					this._hideSubmenu();
				}
			}

			if (this._delegate.onHover && !element.disabled && element.kind === ActionListItemKind.Action && this._currentSubmenuElement !== element) {
				const result = await this._delegate.onHover(element.item, this.cts.token);
				if (this._store.isDisposed || this.cts.token.isCancellationRequested || typeof e.index !== 'number'
					|| this._visibleMenuItems[e.index] !== element || this._list.getFocus()[0] !== e.index) {
					return;
				}
				const canPreview = result ? result.canPreview : undefined;
				if (canPreview !== element.canPreview) {
					element.canPreview = canPreview;
					this._list.splice(e.index, 1, [element]);
					this._list.setFocus([e.index]);
				}
			}
		} else if (element && element.hover?.content && typeof e.index === 'number') {
			this._restoreListFocusBeforeHidingToolbar(e.index);
			this._list.setFocus([]);
			if (this._currentSubmenuElement === element) {
				this._cancelSubmenuHide();
				this._cancelSubmenuShow();
			} else if (!this._isSubmenuPinned() && !element.submenuButton) {
				if (!this._options?.persistentHover) {
					this._hideSubmenu();
				}
				this._scheduleSubmenuShow(element, e.browserEvent);
			}
		}
	}

	private onListClick(e: IListMouseEvent<IActionListItem<T>>): void {
		if (e.element && this.focusCondition(e.element)) {
			this._list.setFocus([]);
		}
	}
}

/**
 * An action list that wraps {@link ActionListWidget} with context-view positioning
 * and anchor-based height computation.
 */
export class ActionList<T> extends Disposable {

	private readonly _widget: ActionListWidget<T>;

	private readonly _anchor: HTMLElement | StandardMouseEvent | IAnchor;
	private _lastMinWidth = 0;
	private _cachedMaxWidth: number | undefined;
	private _hasLaidOut = false;
	private _showAbove: boolean | undefined;
	/** Height to size against instead of the current contents. Survives re-layouts. */
	private _fixedContentHeight: number | undefined;
	private readonly _anchorPosition: AnchorPosition | undefined;
	private readonly _preferredAnchorPosition: AnchorPosition | undefined;
	private readonly _useFullHeight: boolean;
	private readonly _wrapDetails: boolean;
	private readonly _getPopupChromeHeight: ((listElement: HTMLElement) => number) | undefined;
	private readonly _widgetClassName: string | undefined;

	get domNode(): HTMLElement {
		return this._widget.domNode;
	}

	get filterContainer(): HTMLElement | undefined {
		return this._widget.filterContainer;
	}

	get footerContainer(): HTMLElement | undefined {
		return this._widget.footerContainer;
	}

	get headerContainer(): HTMLElement | undefined {
		return this._widget.headerContainer;
	}

	get filterInput(): HTMLInputElement | undefined {
		return this._widget.filterInput;
	}

	get closeAnimation(): IActionListCloseAnimation | undefined {
		return this._widget.closeAnimation;
	}

	get widgetClassName(): string | undefined {
		return this._widgetClassName;
	}

	get viewportMaxHeight(): number {
		const height = dom.getWindow(this.domNode).innerHeight;
		return this._useFullHeight ? height : Math.floor(height * 0.6);
	}

	/**
	 * Returns the resolved anchor position after the first layout.
	 * Used by the context view delegate to lock the dropdown direction.
	 */
	get anchorPosition(): AnchorPosition | undefined {
		if (this._anchorPosition !== undefined) {
			return this._anchorPosition;
		}
		if (this._showAbove === undefined) {
			return undefined;
		}
		return this._showAbove ? AnchorPosition.ABOVE : AnchorPosition.BELOW;
	}

	constructor(
		user: string,
		preview: boolean,
		items: readonly IActionListItem<T>[],
		_delegate: IActionListDelegate<T>,
		accessibilityProvider: Partial<IListAccessibilityProvider<IActionListItem<T>>> | undefined,
		options: IActionListOptions | undefined,
		anchor: HTMLElement | StandardMouseEvent | IAnchor,
		@IContextViewService private readonly _contextViewService: IContextViewService,
		@ILayoutService private readonly _layoutService: ILayoutService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._anchor = anchor;
		this._anchorPosition = options?.anchorPosition;
		this._preferredAnchorPosition = options?.preferredAnchorPosition;
		this._wrapDetails = options?.wrapDetails === true;
		this._useFullHeight = options?.useFullHeight ?? false;
		this._getPopupChromeHeight = options?.getPopupChromeHeight;
		this._widgetClassName = options?.widgetClassName;

		this._widget = this._register(instantiationService.createInstance(
			ActionListWidget<T>,
			user,
			preview,
			items,
			_delegate,
			accessibilityProvider,
			options,
		));

		this._register(this._widget.onDidRequestLayout(() => {
			if (this._hasLaidOut) {
				this.layout(this._lastMinWidth);
				this._contextViewService.layout();
			}
		}));
	}

	focus(): void {
		this._widget.focus();
	}

	showHoverForCheckedItem(): void {
		this._widget.showHoverForCheckedItem();
	}

	setHoverEnabled(enabled: boolean): void {
		this._widget.setHoverEnabled(enabled);
	}

	hide(didCancel?: boolean, hideContextView = true): void {
		this._widget.hide(didCancel);
		if (hideContextView) {
			this._contextViewService.hideContextView();
		}
	}

	setFilter(value: string, focusItemId?: string): void {
		this._widget.setFilter(value, focusItemId);
	}

	clearFilter(): boolean {
		return this._widget.clearFilter();
	}

	focusPrevious(): void {
		this._widget.focusPrevious();
	}

	focusNext(): void {
		this._widget.focusNext();
	}

	collapseFocusedSection(): boolean {
		return this._widget.collapseFocusedSection();
	}

	expandFocusedSection(): boolean {
		return this._widget.expandFocusedSection();
	}

	toggleFocusedSection(): boolean {
		return this._widget.toggleFocusedSection();
	}

	acceptSelected(preview?: boolean): void {
		this._widget.acceptSelected(preview);
	}

	updateItems(items: readonly IActionListItem<T>[], focusItemId?: string, options?: IActionListUpdateOptions): void {
		this._widget.updateItems(items, focusItemId, options);
	}

	getFocusedElement(): IActionListItem<T> | undefined {
		return this._widget.getFocusedElement();
	}

	/** Height the list would need for `items`, for a caller sizing against other contents. */
	computeHeightForItems(items: readonly IActionListItem<T>[], collapsedSections: ReadonlySet<string> | undefined, options: IActionListOptions | undefined): number {
		return this._widget.computeHeightForItems(items, collapsedSections, options);
	}

	focusItemById(itemId: string): void {
		this._widget.focusItemById(itemId);
	}

	focusItemAction(itemId: string, actionId: string): boolean {
		return this._widget.focusItemAction(itemId, actionId);
	}

	private hasDynamicHeight(): boolean {
		return this._widget.hasDynamicHeight;
	}

	private computeActionWidgetVerticalChromeHeight(): number {
		const widgetContainer = this.domNode.parentElement?.closest('.action-widget');
		if (!widgetContainer) {
			return 0;
		}

		const style = dom.getWindow(widgetContainer).getComputedStyle(widgetContainer);
		const toPixels = (value: string): number => Number.parseFloat(value) || 0;
		return toPixels(style.paddingTop) + toPixels(style.paddingBottom) + toPixels(style.borderTopWidth) + toPixels(style.borderBottomWidth);
	}

	private computeHeight(): number {
		const maxVisibleItemsHeight = this._widget.computeMaxVisibleItemsHeight();
		const listHeight = this._fixedContentHeight ?? Math.min(this._widget.computeListHeight(), maxVisibleItemsHeight);

		// A filter mounted in the tab bar replaces the tabs instead of taking a row from the list.
		const filter = this._widget.filterContainer;
		const filterHeight = filter && filter.parentElement === this.domNode.parentElement ? 36 : 0;
		const footerHeight = this._widget.footerContainer ? this._widget.footerContainer.offsetHeight || 32 : 0;
		const headerHeight = this._widget.headerContainer && !this._widget.headerContainer.hidden ? this._widget.headerContainer.offsetHeight || 36 : 0;
		const chromeHeight = filterHeight + footerHeight + headerHeight;
		// Space the popup takes up around the list and its own chrome, e.g. its padding, border
		// or tabs. It counts toward fitting beside the anchor but not toward the viewport cap.
		const popupChromeHeight = this._getPopupChromeHeight?.(this.domNode);
		const outerChromeHeight = popupChromeHeight === undefined ? this.computeActionWidgetVerticalChromeHeight() : Math.max(0, popupChromeHeight - chromeHeight);
		const targetWindow = dom.getWindow(this.domNode);
		const viewportMaxHeight = this.viewportMaxHeight;
		let availableHeight;

		if (this.hasDynamicHeight() || this._anchorPosition !== undefined || this._preferredAnchorPosition !== undefined) {
			const viewportHeight = targetWindow.innerHeight;
			const anchorRect = getAnchorRect(this._anchor);
			const anchorTopInViewport = anchorRect.top - targetWindow.pageYOffset;
			const bottomGap = 30;
			const spaceBelow = viewportHeight - anchorTopInViewport - anchorRect.height - bottomGap;
			const spaceAbove = anchorTopInViewport;

			// Keep the resolved direction stable when filtering changes the visible item count.
			if (this._showAbove === undefined) {
				// A pinned height decides the direction too, so a later tab cannot flip it.
				const fullHeight = this._fixedContentHeight ?? this._widget.computeMaxFullHeight();
				if (this._anchorPosition !== undefined) {
					this._showAbove = this._anchorPosition === AnchorPosition.ABOVE;
				} else if (this._preferredAnchorPosition !== undefined) {
					const preferAbove = this._preferredAnchorPosition === AnchorPosition.ABOVE;
					const desiredHeight = Math.min(chromeHeight + fullHeight, viewportMaxHeight) + outerChromeHeight;
					// Reflect above preferences so both directions use the same flip policy.
					const placement = layoutAlongAxis(viewportHeight - bottomGap, desiredHeight, {
						offset: preferAbove ? viewportHeight - bottomGap - anchorTopInViewport - anchorRect.height : anchorTopInViewport,
						size: anchorRect.height,
						position: LayoutAnchorPosition.Before,
					});
					this._showAbove = placement.result === 'overlap'
						? spaceAbove > spaceBelow
						: placement.result === 'ok' ? preferAbove : !preferAbove;
				} else {
					this._showAbove = chromeHeight + fullHeight > spaceBelow && spaceAbove > spaceBelow;
				}
			}
			availableHeight = Math.max(0, (this._showAbove ? spaceAbove : spaceBelow) - outerChromeHeight);
		} else {
			const padding = 10;
			const windowHeight = this._layoutService.getContainer(targetWindow).clientHeight;
			const widgetTop = this.domNode.getBoundingClientRect().top;
			availableHeight = widgetTop > 0 ? windowHeight - widgetTop - padding : windowHeight * 0.7;
		}

		const actionLineHeight = this._widget.lineHeight;
		if (this._anchorPosition !== undefined || this._preferredAnchorPosition !== undefined) {
			// ContextView measures integer offsetHeight. Rounding up a fractional fit
			// would make it overflow the anchor's space and fall back to its side.
			const maxHeight = Math.floor(Math.min(availableHeight, viewportMaxHeight));
			const height = Math.min(listHeight + chromeHeight, Math.max(0, maxHeight));
			return Math.max(0, height - chromeHeight);
		}
		const maxHeight = Math.min(Math.max(availableHeight, actionLineHeight * 3 + chromeHeight), viewportMaxHeight);
		const height = Math.min(listHeight + chromeHeight, maxHeight);
		return height - chromeHeight;
	}

	layout(minWidth: number, fixedContentHeight?: number): number {
		this._hasLaidOut = true;
		this._lastMinWidth = minWidth;
		if (fixedContentHeight !== undefined) {
			this._fixedContentHeight = fixedContentHeight;
		}

		const listHeight = this.computeHeight();
		this._widget.layout(listHeight);

		const computedWidth = this._widget.computeMaxWidth(minWidth);
		this._cachedMaxWidth = computedWidth;
		this._widget.layout(listHeight, this._cachedMaxWidth);
		if (this._wrapDetails) {
			this._widget.layout(this.computeHeight(), this._cachedMaxWidth);
		}

		return this._cachedMaxWidth;
	}
}

function stripNewlines(str: string): string {
	return str.replace(/\r\n|\r|\n/g, ' ');
}

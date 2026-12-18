/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../base/browser/dom.js';
import { Button } from '../../../base/browser/ui/button/button.js';
import { renderIcon } from '../../../base/browser/ui/iconLabel/iconLabels.js';
import { HoverStyle } from '../../../base/browser/ui/hover/hover.js';
import { InputBox } from '../../../base/browser/ui/inputbox/inputBox.js';
import { Color } from '../../../base/common/color.js';
import { KeyCode, KeyMod } from '../../../base/common/keyCodes.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { isMacintosh, isWindows } from '../../../base/common/platform.js';
import { ThemeIcon } from '../../../base/common/themables.js';
import { isDefined } from '../../../base/common/types.js';
import { localize } from '../../../nls.js';
import { IContextKeyService, RawContextKey } from '../../../platform/contextkey/common/contextkey.js';
import { IHoverService } from '../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../platform/instantiation/common/serviceCollection.js';
import { KeybindingsRegistry, KeybindingWeight } from '../../../platform/keybinding/common/keybindingsRegistry.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../platform/theme/browser/defaultStyles.js';
import { asCssVariable } from '../../../platform/theme/common/colorUtils.js';
import { editorBackground, toolbarHoverBackground } from '../../../platform/theme/common/colors/editorColors.js';
import { inputBackground } from '../../../platform/theme/common/colors/inputColors.js';
import { isHighContrast } from '../../../platform/theme/common/theme.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { getAppearanceIconKind, normalizeHexColor } from '../../common/appearanceCustomization/appearanceValue.js';
import { AppearanceCustomization, IEmbeddedAppearance } from './appearanceCustomization.js';
import { AppearanceCustomizationValue, IAppearanceCustomizationOptions } from './appearanceCustomizationModel.js';

export interface IAppearanceEditorState {
	readonly name: string;
	readonly icon: AppearanceCustomizationValue;
	readonly color: AppearanceCustomizationValue;
	readonly submitting: boolean;
	readonly canSubmit: boolean;
}

export interface IAppearanceEditorOptions {
	readonly namePlaceholder: string;
	readonly nameAriaLabel: string;
	readonly nameRequired?: boolean;
	readonly nameDescriptionIds?: string;
	readonly submitDescriptionId?: string;
	readonly defaultIcon: ThemeIcon;
	readonly submitLabel: string;
	readonly keyboardScope: HTMLElement;
	readonly formAccessibility?: boolean;
	/** Shows the name as the item's title rather than as a labeled field, after a preview of its icon. */
	readonly titleStyle?: boolean;
	/** Places the appearance choices elsewhere in the host, such as after its other fields, instead of under the name. */
	readonly placeChoices?: (choices: HTMLElement) => void;
	/**
	 * With {@link placeChoices} and {@link titleStyle}, shows the choices only while the avatar, which then is a button,
	 * toggles them open. Escape, or the avatar again, closes them.
	 */
	readonly swap?: IAppearanceEditorSwap;
	readonly resolveColor?: (color: string) => string | undefined;
	readonly appearance: Omit<IAppearanceCustomizationOptions, 'anchor' | 'focusTarget' | 'onClose'> & Partial<Pick<IAppearanceCustomizationOptions, 'onClose'>>;
	readonly onNameChange: (name: string) => void;
	readonly onSubmit: () => void;
	readonly onCancel: () => void;
	readonly onDidChangeHeight: () => void;
}

export interface IAppearanceEditorSwap {
	readonly layoutContainer?: HTMLElement;
	/** Shows or hides the host's area that holds the choices as they open or close. */
	readonly onDidChangeVisibility: (visible: boolean) => void;
}

const dismissibleChoicesVisible = new RawContextKey<boolean>('appearanceEditorDismissibleChoicesVisible', false);
// Let a swapped page close itself on Escape before its containing modal's close command.
KeybindingsRegistry.registerKeybindingRule({
	id: '',
	primary: KeyCode.Escape,
	when: dismissibleChoicesVisible,
	weight: KeybindingWeight.WorkbenchContrib + 20,
});

export const appearanceEditorSubmitKeyLabel = isMacintosh
	? localize('appearanceEditor.submitKeyMac', "Command+Enter")
	: localize('appearanceEditor.submitKey', "Ctrl+Enter");

/** The shared name, appearance choices and actions for an editable identity. */
export class AppearanceEditorWidget extends Disposable {
	readonly domNode: HTMLElement;
	readonly footer: HTMLElement;
	private readonly nameInput: InputBox;
	private readonly iconPreview: HTMLElement;
	private readonly avatar: HTMLElement | undefined;
	/** The avatar, as the button that opens and closes the choices, when they do not always show. */
	private readonly trigger: HTMLElement | undefined;
	private readonly choices: HTMLElement;
	private readonly updateSwapVisibility: ((visible: boolean) => void) | undefined;
	private readonly appearance: IEmbeddedAppearance;
	private readonly cancelButton: Button;
	private readonly submitButton: Button;
	private state: IAppearanceEditorState | undefined;

	constructor(
		body: HTMLElement,
		footer: HTMLElement,
		private readonly options: IAppearanceEditorOptions,
		@IInstantiationService instantiationService: IInstantiationService,
		@IThemeService private readonly themeService: IThemeService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IHoverService hoverService: IHoverService,
	) {
		super();
		this.domNode = DOM.append(body, DOM.$('.appearance-editor-fields'));
		const nameRow = DOM.append(this.domNode, DOM.$('.appearance-editor-name'));
		if (options.titleStyle) {
			nameRow.classList.add('title');
		} else {
			DOM.append(nameRow, DOM.$('.appearance-editor-label', undefined, localize('name', "Name")));
		}
		this.nameInput = this._register(new InputBox(nameRow, undefined, {
			// A title has no field chrome until it is hovered or focused
			inputBoxStyles: options.titleStyle ? { ...defaultInputBoxStyles, inputBackground: undefined, inputBorder: 'transparent' } : defaultInputBoxStyles,
			placeholder: options.namePlaceholder,
			ariaLabel: options.nameAriaLabel,
		}));
		this.nameInput.element.classList.add('appearance-editor-name-field');
		if (options.nameRequired) {
			this.nameInput.inputElement.setAttribute('aria-required', 'true');
		}
		if (options.nameDescriptionIds) {
			this.nameInput.inputElement.setAttribute('aria-describedby', options.nameDescriptionIds);
		}
		this.nameInput.inputElement.readOnly = !options.appearance.capabilities.name || options.appearance.name?.state === 'disabled';
		if (this.nameInput.inputElement.readOnly && options.titleStyle) {
			// A title that cannot change reads as plain text rather than as a field
			nameRow.classList.add('read-only');
			this.nameInput.inputElement.tabIndex = -1;
		}
		if (options.titleStyle) {
			const label = localize('appearanceEditor.editAppearance', "Edit Appearance");
			// Where the choices do not always show, the avatar opens them; elsewhere it only previews the look
			const avatar = this.avatar = options.swap && options.placeChoices
				? DOM.$('.appearance-editor-icon.appearance-editor-avatar.trigger', { role: 'button', tabindex: '0', 'aria-label': label })
				: DOM.$('.appearance-editor-icon.appearance-editor-avatar', { 'aria-hidden': 'true' });
			this.iconPreview = avatar;
			DOM.prepend(nameRow, avatar);
			if (options.swap && options.placeChoices) {
				this.trigger = avatar;
				this._register(hoverService.setupDelayedHover(avatar, { content: label, style: HoverStyle.Pointer }));
				this._register(DOM.addDisposableListener(avatar, DOM.EventType.CLICK, () => this.toggleAppearance()));
				this._register(DOM.addStandardDisposableListener(avatar, DOM.EventType.KEY_DOWN, event => {
					if (event.equals(KeyCode.Enter) || event.equals(KeyCode.Space)) {
						DOM.EventHelper.stop(event, true);
						this.toggleAppearance();
					}
				}));
			}
		} else {
			this.iconPreview = DOM.$('.appearance-editor-icon', { 'aria-hidden': 'true' });
			DOM.prepend(this.nameInput.element, this.iconPreview);
		}
		this._register(this.nameInput.onDidChange(value => options.onNameChange(value)));
		this._register(DOM.addStandardDisposableListener(this.nameInput.inputElement, DOM.EventType.KEY_DOWN, event => {
			if (event.browserEvent.isComposing || event.browserEvent.keyCode === 229) {
				return;
			}
			if (event.equals(KeyCode.Enter)) {
				options.onSubmit();
			} else if (event.equals(KeyCode.DownArrow)) {
				DOM.EventHelper.stop(event, true);
				this.focusAppearance('color');
			}
		}));

		const panel = this.choices = DOM.$('.appearance-editor-choices');
		let choicesInstantiationService = instantiationService;
		if (options.placeChoices) {
			panel.classList.add('placed');
			if (options.swap) {
				this.trigger?.setAttribute('aria-expanded', 'false');
				const scoped = this._register(contextKeyService.createScoped(options.keyboardScope));
				const visible = dismissibleChoicesVisible.bindTo(scoped);
				choicesInstantiationService = this._register(instantiationService.createChild(new ServiceCollection([IContextKeyService, scoped])));
				this.updateSwapVisibility = shown => visible.set(shown);
				// A press on blank space would otherwise move focus to the document, outside this scope, where Escape reaches
				// neither the page nor its containing modal.
				const scope = options.keyboardScope;
				this._register(DOM.addDisposableListener(scope, DOM.EventType.MOUSE_DOWN, e => {
					const focusable = DOM.isHTMLElement(e.target) ? e.target.closest('a, button, input, textarea, select, [tabindex]') : null;
					if (!focusable || !scope.contains(focusable)) {
						e.preventDefault();
					}
				}));
				this._register(DOM.addDisposableListener(scope, DOM.EventType.KEY_DOWN, e => {
					if (this.isAppearanceVisible() && e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && !(e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)) {
						DOM.EventHelper.stop(e, true);
						if (!this.appearance.dismissCustomColor()) {
							this.setAppearanceVisible(false);
						}
					}
				}));
			}
			options.placeChoices(panel);
		} else {
			DOM.append(this.domNode, panel);
		}
		const customization = this._register(choicesInstantiationService.createInstance(AppearanceCustomization));
		this.appearance = this._register(customization.embed(panel, {
			...options.appearance,
			defaultIcon: options.defaultIcon,
			focusTarget: this.nameInput.inputElement,
		}, options.appearance.onClose, options.formAccessibility ? [this.nameInput.inputElement, footer] : []));
		if (this.isSwap) {
			this.trigger?.setAttribute('aria-controls', this.appearance.domNode.id);
			this.setAppearanceVisible(false, false);
		} else if (options.titleStyle) {
			// Without a swap, the choices always show, with the full icon picker
			this.appearance.showIcons();
			this.appearance.layout();
		}
		if (options.formAccessibility) {
			for (const element of [this.nameInput.inputElement, footer]) {
				this._register(DOM.addDisposableListener(element, DOM.EventType.KEY_DOWN, event => this.appearance.handleAccessibilityKey(event)));
			}
		}

		this.footer = DOM.append(footer, DOM.$('.appearance-editor-footer'));
		this.cancelButton = this._register(new Button(this.footer, { ...defaultButtonStyles, secondary: true }));
		this.cancelButton.label = localize('cancel', "Cancel");
		this._register(this.cancelButton.onDidClick(() => options.onCancel()));
		this.submitButton = this._register(new Button(this.footer, defaultButtonStyles));
		this.submitButton.label = options.submitLabel;
		this.submitButton.setTitle(localize('appearanceEditor.submitTooltip', "{0} ({1})", options.submitLabel, appearanceEditorSubmitKeyLabel));
		this._register(DOM.addStandardDisposableListener(options.keyboardScope, DOM.EventType.KEY_DOWN, event => {
			const browserEvent = event.browserEvent;
			if (browserEvent.defaultPrevented || browserEvent.isComposing || browserEvent.keyCode === 229 || !event.equals(KeyMod.CtrlCmd | KeyCode.Enter)) {
				return;
			}
			DOM.EventHelper.stop(event, true);
			if (this.submitButton.enabled && !browserEvent.repeat) {
				// Moving focus commits an in-progress hex edit just as clicking the button does.
				this.submitButton.focus();
				options.onSubmit();
			}
		}, true));
		if (options.submitDescriptionId) {
			this.submitButton.element.setAttribute('aria-describedby', options.submitDescriptionId);
		}
		this._register(this.submitButton.onDidClick(() => options.onSubmit()));
		if (isWindows) {
			this.footer.insertBefore(this.submitButton.element, this.cancelButton.element);
		}
		this._register(this.themeService.onDidColorThemeChange(() => {
			if (this.state) {
				this.updatePreview(this.state);
			}
		}));
	}

	/** The width the form needs, including its inset. */
	get preferredWidth(): number {
		const style = DOM.getComputedStyle(this.domNode);
		return Math.max(480, this.appearance.preferredWidth + parseFloat(style.paddingInlineStart) + parseFloat(style.paddingInlineEnd));
	}

	update(state: IAppearanceEditorState): void {
		this.state = state;
		if (this.nameInput.value !== state.name) {
			this.nameInput.value = state.name;
		}
		this.appearance.update({ icon: state.icon, color: state.color, name: state.name });
		this.updatePreview(state);
		this.nameInput.setEnabled(!state.submitting);
		this.appearance.setEnabled(!state.submitting);
		this.trigger?.setAttribute('aria-disabled', String(state.submitting));
		this.cancelButton.enabled = !state.submitting;
		this.submitButton.enabled = !state.submitting && state.canSubmit;
		for (const button of [this.cancelButton, this.submitButton]) {
			button.element.tabIndex = button.enabled ? 0 : -1;
		}
	}

	private updatePreview(state: IAppearanceEditorState): void {
		DOM.clearNode(this.iconPreview);
		const icon = typeof state.icon === 'string' ? state.icon : undefined;
		const kind = getAppearanceIconKind(icon);
		const glyph = kind === 'emoji' ? DOM.$('span', undefined, icon!) : renderIcon(kind === 'codicon' ? ThemeIcon.fromId(icon!) : this.options.defaultIcon);
		glyph.setAttribute('aria-hidden', 'true');
		const color = typeof state.color === 'string' ? normalizeHexColor(state.color) ?? asCssVariable(state.color) : '';
		const theme = this.themeService.getColorTheme();
		const value = typeof state.color === 'string' ? normalizeHexColor(state.color) : undefined;
		const foreground = value ? Color.fromHex(value) : typeof state.color === 'string' ? theme.getColor(state.color) : undefined;
		const editor = theme.getColor(editorBackground);
		const onEditor = (surface: Color | undefined) => surface && editor && !surface.isOpaque() ? surface.makeOpaque(editor) : surface;
		// A title has no field chrome, so it sits on the editor background, or on the hover background over it
		const surfaces = (this.options.titleStyle ? [editor, onEditor(theme.getColor(toolbarHoverBackground))] : [onEditor(theme.getColor(inputBackground))]).filter(isDefined);
		let nameColor = color;
		if (foreground && surfaces.length) {
			let textColor = foreground.makeOpaque(surfaces[0]);
			for (const surface of surfaces) {
				if (textColor.getContrastRatio(surface) < 4.5) {
					textColor = surface.ensureConstrast(textColor, 4.5);
					nameColor = textColor.toString();
				}
			}
		}
		const previewColor = isHighContrast(theme.type) && typeof state.color === 'string' && this.options.resolveColor ? this.options.resolveColor(state.color) ?? '' : nameColor;
		const defaultColor = this.options.appearance.defaultColor;
		glyph.style.color = kind === 'emoji' ? '' : previewColor || (defaultColor ? asCssVariable(defaultColor) : '');
		if (this.avatar) {
			this.avatar.classList.toggle('has-color', !!previewColor);
			this.avatar.style.setProperty('--appearance-editor-avatar-color', previewColor);
		}
		DOM.append(this.iconPreview, glyph);
		this.nameInput.inputElement.style.color = previewColor;
	}

	focus(): void {
		if (this.nameInput.inputElement.tabIndex < 0) {
			this.focusAppearance('color');
		} else {
			this.nameInput.focus();
		}
	}

	focusSubmit(): void {
		this.submitButton.focus();
	}

	isSubmitFocused(): boolean {
		return DOM.isAncestorOfActiveElement(this.submitButton.element);
	}

	hasFocus(): boolean {
		return DOM.isAncestorOfActiveElement(this.domNode) || DOM.isAncestorOfActiveElement(this.choices) || DOM.isAncestorOfActiveElement(this.footer);
	}

	focusAppearance(property: 'color' | 'icon'): void {
		this.setAppearanceVisible(true);
		this.appearance.focus(property);
	}

	private get isSwap(): boolean {
		return !!this.options.swap && !!this.options.placeChoices;
	}

	/** Whether the choices show; they always do unless they take the place of other content of the host. */
	private isAppearanceVisible(): boolean {
		return !this.isSwap || !this.choices.classList.contains('inactive');
	}

	/** Opens the choices without disturbing them if they are already open. */
	showAppearance(): void {
		if (!this.isAppearanceVisible()) {
			this.focusAppearance('icon');
		}
	}

	/** The avatar that opens and closes the choices, for the host to place them by. */
	get appearanceTrigger(): HTMLElement | undefined {
		return this.trigger;
	}

	/** The width that the choices need, without the form's inset. */
	get choicesPreferredWidth(): number {
		return this.appearance.preferredWidth;
	}

	get appearanceVisible(): boolean {
		return this.isSwap && this.isAppearanceVisible();
	}

	private toggleAppearance(): void {
		if (this.state?.submitting) {
			return;
		}
		if (this.isAppearanceVisible()) {
			this.setAppearanceVisible(false);
		} else {
			this.focusAppearance('icon');
		}
	}

	hideAppearance(focusTrigger = false): void {
		if (focusTrigger && this.isAppearanceVisible()) {
			this.trigger?.focus();
		}
		this.setAppearanceVisible(false);
	}

	private setAppearanceVisible(visible: boolean, notify = true): void {
		if (!this.isSwap || (this.isAppearanceVisible() === visible && notify)) {
			return;
		}
		if (!visible && DOM.isAncestorOfActiveElement(this.choices)) {
			this.trigger?.focus();
		}
		// The page keeps its place while hidden, so that the host keeps its height as it swaps
		this.choices.classList.toggle('inactive', !visible);
		this.choices.inert = !visible;
		this.updateSwapVisibility?.(visible);
		this.options.swap?.onDidChangeVisibility(visible);
		this.trigger?.setAttribute('aria-expanded', String(visible));
		if (visible) {
			this.appearance.showIcons();
			this.layout();
		}
		if (notify) {
			this.options.onDidChangeHeight();
		}
	}

	layout(): void {
		this.appearance.layout(this.options.swap?.layoutContainer?.getBoundingClientRect().bottom);
	}

	override dispose(): void {
		super.dispose();
		this.domNode.remove();
		this.choices.remove();
		this.footer.remove();
	}
}

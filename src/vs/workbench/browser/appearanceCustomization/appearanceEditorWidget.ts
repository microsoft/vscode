/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../base/browser/dom.js';
import { Button } from '../../../base/browser/ui/button/button.js';
import { renderIcon } from '../../../base/browser/ui/iconLabel/iconLabels.js';
import { InputBox } from '../../../base/browser/ui/inputbox/inputBox.js';
import { Color } from '../../../base/common/color.js';
import { KeyCode } from '../../../base/common/keyCodes.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { isWindows } from '../../../base/common/platform.js';
import { ThemeIcon } from '../../../base/common/themables.js';
import { localize } from '../../../nls.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../platform/theme/browser/defaultStyles.js';
import { asCssVariable } from '../../../platform/theme/common/colorUtils.js';
import { editorBackground } from '../../../platform/theme/common/colors/editorColors.js';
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
	readonly defaultIcon: ThemeIcon;
	readonly submitLabel: string;
	readonly formAccessibility?: boolean;
	readonly resolveColor?: (color: string) => string | undefined;
	readonly appearance: Omit<IAppearanceCustomizationOptions, 'anchor' | 'focusTarget' | 'onClose'> & Partial<Pick<IAppearanceCustomizationOptions, 'onClose'>>;
	readonly onNameChange: (name: string) => void;
	readonly onReset: () => void;
	readonly onSubmit: () => void;
	readonly onCancel: () => void;
	readonly onDidChangeHeight: () => void;
}

/** The shared name, appearance choices and actions for an editable identity. */
export class AppearanceEditorWidget extends Disposable {
	readonly domNode: HTMLElement;
	readonly footer: HTMLElement;
	private readonly nameInput: InputBox;
	private readonly iconPreview: HTMLElement;
	private readonly appearance: IEmbeddedAppearance;
	private readonly resetButton: Button;
	private readonly cancelButton: Button;
	private readonly submitButton: Button;
	private state: IAppearanceEditorState | undefined;

	constructor(
		body: HTMLElement,
		footer: HTMLElement,
		private readonly options: IAppearanceEditorOptions,
		@IInstantiationService instantiationService: IInstantiationService,
		@IThemeService private readonly themeService: IThemeService,
	) {
		super();
		this.domNode = DOM.append(body, DOM.$('.appearance-editor-fields'));
		const nameRow = DOM.append(this.domNode, DOM.$('.appearance-editor-name'));
		DOM.append(nameRow, DOM.$('.appearance-editor-label', undefined, localize('name', "Name")));
		this.nameInput = this._register(new InputBox(nameRow, undefined, {
			inputBoxStyles: defaultInputBoxStyles,
			placeholder: options.namePlaceholder,
			ariaLabel: options.nameAriaLabel,
		}));
		this.nameInput.element.classList.add('appearance-editor-name-field');
		this.nameInput.inputElement.readOnly = !options.appearance.capabilities.name || options.appearance.name?.state === 'disabled';
		this.iconPreview = DOM.$('.appearance-editor-icon', { 'aria-hidden': 'true' });
		DOM.prepend(this.nameInput.element, this.iconPreview);
		this._register(this.nameInput.onDidChange(value => options.onNameChange(value)));
		this._register(DOM.addStandardDisposableListener(this.nameInput.inputElement, DOM.EventType.KEY_DOWN, event => {
			if (event.browserEvent.isComposing || event.browserEvent.keyCode === 229) {
				return;
			}
			if (event.equals(KeyCode.Enter)) {
				options.onSubmit();
			} else if (event.equals(KeyCode.DownArrow)) {
				DOM.EventHelper.stop(event, true);
				this.appearance.focus('color');
			}
		}));

		const customization = this._register(instantiationService.createInstance(AppearanceCustomization));
		const panel = DOM.append(this.domNode, DOM.$('.appearance-editor-choices'));
		this.appearance = this._register(customization.embed(panel, {
			...options.appearance,
			focusTarget: this.nameInput.inputElement,
		}, options.onDidChangeHeight, options.appearance.onClose, options.formAccessibility ? [this.nameInput.inputElement, footer] : []));
		if (options.formAccessibility) {
			for (const element of [this.nameInput.inputElement, footer]) {
				this._register(DOM.addDisposableListener(element, DOM.EventType.KEY_DOWN, event => this.appearance.handleAccessibilityKey(event)));
			}
		}

		this.footer = DOM.append(footer, DOM.$('.appearance-editor-footer'));
		this.resetButton = this._register(new Button(this.footer, { ...defaultButtonStyles, secondary: true }));
		this.resetButton.label = localize('resetToDefault', "Reset to Default");
		this._register(this.resetButton.onDidClick(() => {
			this.nameInput.focus();
			options.onReset();
		}));
		this.cancelButton = this._register(new Button(this.footer, { ...defaultButtonStyles, secondary: true }));
		this.cancelButton.label = localize('cancel', "Cancel");
		this._register(this.cancelButton.onDidClick(() => options.onCancel()));
		this.submitButton = this._register(new Button(this.footer, defaultButtonStyles));
		this.submitButton.label = options.submitLabel;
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
		return this.appearance.preferredWidth + parseFloat(style.paddingInlineStart) + parseFloat(style.paddingInlineEnd);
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
		this.resetButton.enabled = !state.submitting && (state.icon !== undefined || state.color !== undefined);
		this.cancelButton.enabled = !state.submitting;
		this.submitButton.enabled = !state.submitting && state.canSubmit;
		for (const button of [this.resetButton, this.cancelButton, this.submitButton]) {
			button.element.tabIndex = button.enabled ? 0 : -1;
		}
	}

	private updatePreview(state: IAppearanceEditorState): void {
		DOM.clearNode(this.iconPreview);
		const icon = typeof state.icon === 'string' ? state.icon : undefined;
		const kind = getAppearanceIconKind(icon);
		const glyph = kind === 'emoji' ? DOM.$('span', undefined, icon!) : renderIcon(kind === 'codicon' ? ThemeIcon.fromId(icon!) : this.options.defaultIcon);
		const color = typeof state.color === 'string' ? normalizeHexColor(state.color) ?? asCssVariable(state.color) : '';
		const theme = this.themeService.getColorTheme();
		const value = typeof state.color === 'string' ? normalizeHexColor(state.color) : undefined;
		const foreground = value ? Color.fromHex(value) : typeof state.color === 'string' ? theme.getColor(state.color) : undefined;
		let background = theme.getColor(inputBackground);
		const editor = theme.getColor(editorBackground);
		if (background && editor && !background.isOpaque()) {
			background = background.makeOpaque(editor);
		}
		const textColor = foreground && background ? foreground.makeOpaque(background) : undefined;
		const nameColor = textColor && background && textColor.getContrastRatio(background) < 4.5 ? background.ensureConstrast(textColor, 4.5).toString() : color;
		const previewColor = isHighContrast(theme.type) && typeof state.color === 'string' && this.options.resolveColor ? this.options.resolveColor(state.color) ?? '' : nameColor;
		glyph.style.color = kind === 'emoji' ? '' : previewColor;
		DOM.append(this.iconPreview, glyph);
		this.nameInput.inputElement.style.color = previewColor;
	}

	focus(): void {
		this.nameInput.focus();
	}

	focusSubmit(): void {
		this.submitButton.focus();
	}

	isSubmitFocused(): boolean {
		return DOM.isAncestorOfActiveElement(this.submitButton.element);
	}

	focusAppearance(property: 'color' | 'icon'): void {
		this.appearance.focus(property);
	}

	layout(): void {
		this.appearance.layout();
	}

	override dispose(): void {
		super.dispose();
		this.domNode.remove();
		this.footer.remove();
	}
}

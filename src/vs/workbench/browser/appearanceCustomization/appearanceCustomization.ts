/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../base/browser/keyboardEvent.js';
import { KeyCode, KeyCodeUtils } from '../../../base/common/keyCodes.js';
import { UILabelProvider } from '../../../base/common/keybindingLabels.js';
import { Disposable, IDisposable, MutableDisposable } from '../../../base/common/lifecycle.js';
import { isMacintosh, isWeb, isWindows, OperatingSystem } from '../../../base/common/platform.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, IAccessibleViewService } from '../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../platform/contextkey/common/contextkey.js';
import { IHoverService } from '../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../platform/keybinding/common/keybinding.js';
import { ResultKind } from '../../../platform/keybinding/common/keybindingResolver.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { AppearanceCustomizationModel, AppearanceCustomizationProperty, AppearanceCustomizationSettings, IAppearanceCustomizationOptions } from './appearanceCustomizationModel.js';
import { AppearanceCombinedPanel, getAppearanceAccessibleContent, handleAccessibilityKeys, IAppearanceCustomizationDelegate, IAppearanceEmojiPicker } from './appearanceCustomizationWidget.js';

export { mixedAppearanceValue } from './appearanceCustomizationModel.js';
export type { AppearanceCustomizationControl, AppearanceCustomizationProperty, AppearanceCustomizationValue, IAppearanceCustomizationOptions, IAppearanceCustomizationPatch, IAppearanceCustomizationSummary } from './appearanceCustomizationModel.js';

export const appearanceCustomizationVerbositySettingKey = 'accessibility.verbosity.appearanceCustomization';
export const accessibilityHelpCommandId = 'editor.action.accessibilityHelp';
const accessibleViewCommandId = 'editor.action.accessibleView';

/** Own one controller per consumer and dispose it with that consumer. */
export class AppearanceCustomization extends Disposable {
	private readonly active = this._register(new MutableDisposable<EmbeddedAppearance>());

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super();
	}

	get enabled(): boolean {
		return this.configurationService.getValue(AppearanceCustomizationSettings.ENABLED) === true;
	}

	/** Renders appearance choices in a host's form; the host owns saving, dismissal and layout. */
	embed(container: HTMLElement, options: Omit<IAppearanceCustomizationOptions, 'anchor' | 'onClose'>, onClose?: IAppearanceCustomizationOptions['onClose'], accessibilityScopes: readonly HTMLElement[] = []): IEmbeddedAppearance {
		const embedded = this.instantiationService.createInstance(EmbeddedAppearance, container, { ...options, anchor: container, onClose: onClose ?? (() => { }) }, accessibilityScopes, () => {
			if (this.active.value === embedded) {
				this.active.clearAndLeak();
			}
		});
		this.active.value = embedded;
		return embedded;
	}
}

/** An inline Appearance panel; see {@link AppearanceCustomization.embed}. */
export interface IEmbeddedAppearance extends IDisposable {
	readonly domNode: HTMLElement;
	readonly preferredWidth: number;
	/** Updates the choices after the host changed its values, for example after an external edit. */
	update(appearance: IAppearanceCustomizationOptions['appearance'] & { readonly name?: string }): void;
	setEnabled(enabled: boolean): void;
	handleAccessibilityKey(event: KeyboardEvent): void;
	/** Focuses the color presets, or the icon search for {@link property} `icon`. */
	focus(property: AppearanceCustomizationProperty): void;
	/** Shows the icon search again after the custom color picker took its place. */
	showIcons(): void;
	dismissCustomColor(): boolean;
	layout(iconGridBottom?: number): void;
}

/** The operating system emoji picker of the desktop app on Windows and macOS. */
function getEmojiPicker(): IAppearanceEmojiPicker | undefined {
	if (isWeb || !(isWindows || isMacintosh)) {
		return undefined;
	}
	const chord = isMacintosh
		? { ctrlKey: true, shiftKey: false, altKey: false, metaKey: true, keyCode: KeyCode.Space }
		: { ctrlKey: false, shiftKey: false, altKey: false, metaKey: true, keyCode: KeyCode.Period };
	const shortcut = UILabelProvider.toLabel(isMacintosh ? OperatingSystem.Macintosh : OperatingSystem.Windows, [chord], chord => KeyCodeUtils.toString(chord.keyCode));
	return shortcut ? { shortcut } : undefined;
}

class EmbeddedAppearance extends Disposable implements IEmbeddedAppearance {
	private readonly model: AppearanceCustomizationModel;
	private readonly panel: AppearanceCombinedPanel;
	private readonly delegate: IAppearanceCustomizationDelegate;
	private readonly accessibleProvider = this._register(new MutableDisposable<AccessibleContentProvider>());
	private closed = false;

	constructor(
		container: HTMLElement,
		options: IAppearanceCustomizationOptions,
		private readonly accessibilityScopes: readonly HTMLElement[],
		private readonly onWillDispose: () => void,
		@IAccessibleViewService private readonly accessibleViewService: IAccessibleViewService,
		@IHoverService hoverService: IHoverService,
		@IThemeService themeService: IThemeService,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		this.model = new AppearanceCustomizationModel(options);
		this.delegate = {
			showAccessibleView: type => {
				const provider = this.createAccessibleProvider(type);
				if (provider) {
					this.accessibleViewService.show(provider);
				}
			},
			getAccessibleViewType: e => {
				const event = new StandardKeyboardEvent(e);
				const resolved = keybindingService.softDispatch(event, event.target);
				const commandId = resolved.kind === ResultKind.KbFound ? resolved.commandId : undefined;
				return commandId === accessibilityHelpCommandId ? AccessibleViewType.Help : commandId === accessibleViewCommandId ? AccessibleViewType.View : undefined;
			},
			accessibilityHint: this.accessibleViewService.getOpenAriaHint(appearanceCustomizationVerbositySettingKey) ?? undefined,
			emojiPicker: getEmojiPicker(),
		};
		this.panel = this._register(new AppearanceCombinedPanel(container, this.model, this.delegate, { hoverService, themeService, contextKeyService }));
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				name: 'appearanceCustomization',
				type,
				priority: 120,
				getProvider: () => this.createAccessibleProvider(type),
			}));
		}
	}

	get domNode(): HTMLElement {
		return this.panel.domNode;
	}

	get preferredWidth(): number {
		return this.panel.preferredWidth;
	}

	update(appearance: IAppearanceCustomizationOptions['appearance'] & { readonly name?: string }): void {
		this.model.sync(appearance);
	}

	setEnabled(enabled: boolean): void {
		this.panel.setEnabled(enabled);
	}

	handleAccessibilityKey(event: KeyboardEvent): void {
		handleAccessibilityKeys(event, this.delegate);
	}

	focus(property: AppearanceCustomizationProperty): void {
		this.panel.focusRow(property);
	}

	showIcons(): void {
		this.panel.showIcons();
	}

	dismissCustomColor(): boolean {
		return this.panel.dismissCustomColor();
	}

	layout(iconGridBottom?: number): void {
		this.panel.layout(iconGridBottom);
	}

	private createAccessibleProvider(type: AccessibleViewType): AccessibleContentProvider | undefined {
		const active = dom.getActiveElement(this.domNode.ownerDocument);
		if (this.closed || !dom.isHTMLElement(active) || ![this.domNode, ...this.accessibilityScopes].some(scope => dom.isAncestor(active, scope))) {
			return undefined;
		}
		const content = getAppearanceAccessibleContent(this.model, type);
		let returning = false;
		const provider = new AccessibleContentProvider(
			AccessibleViewProviderId.AppearanceCustomization,
			{ type },
			() => content,
			() => {
				returning = true;
				queueMicrotask(() => {
					if (!this.closed) {
						if (active.isConnected) {
							active.focus();
						}
						this.panel.setAccessibleViewOpen(false);
					}
				});
			},
			appearanceCustomizationVerbositySettingKey,
		);
		provider.onDispose = () => {
			if (!returning && !this.closed) {
				this.panel.setAccessibleViewOpen(false);
			}
		};
		this.accessibleProvider.value = provider;
		this.panel.setAccessibleViewOpen(true);
		return provider;
	}

	override dispose(): void {
		if (this.closed) {
			return;
		}
		this.closed = true;
		this.onWillDispose();
		try {
			super.dispose();
		} finally {
			this.model.close();
		}
	}
}

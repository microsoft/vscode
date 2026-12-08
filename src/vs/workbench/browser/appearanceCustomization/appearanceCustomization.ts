/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../base/browser/keyboardEvent.js';
import { IMenuContent, IMenuContentDelegate, Menu, MenuContentAction } from '../../../base/browser/ui/menu/menu.js';
import { KeyCode, KeyCodeUtils } from '../../../base/common/keyCodes.js';
import { UILabelProvider } from '../../../base/common/keybindingLabels.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { isMacintosh, isWeb, isWindows, OperatingSystem } from '../../../base/common/platform.js';
import { localize } from '../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, IAccessibleViewService } from '../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../platform/contextkey/common/contextkey.js';
import { IContextViewService } from '../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../platform/keybinding/common/keybinding.js';
import { ResultKind } from '../../../platform/keybinding/common/keybindingResolver.js';
import { defaultMenuStyles } from '../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { AppearanceCustomizationModel, AppearanceCustomizationProperty, AppearanceCustomizationSettings, IAppearanceCustomizationOptions, IAppearanceMenuOptions } from './appearanceCustomizationModel.js';
import { AppearanceCombinedPanel, getAppearanceAccessibleContent, handleAccessibilityKeys, IAppearanceCustomizationDelegate, IAppearanceEmojiPicker, IAppearancePanelState } from './appearanceCustomizationWidget.js';

export { mixedAppearanceValue } from './appearanceCustomizationModel.js';
export type { AppearanceCustomizationControl, AppearanceCustomizationProperty, AppearanceCustomizationValue, IAppearanceCustomizationOptions, IAppearanceCustomizationPatch, IAppearanceCustomizationSummary, IAppearanceMenuOptions } from './appearanceCustomizationModel.js';

export const appearanceCustomizationVerbositySettingKey = 'accessibility.verbosity.appearanceCustomization';
const appearanceActionId = 'appearanceCustomization.appearance';
export const accessibilityHelpCommandId = 'editor.action.accessibilityHelp';
const accessibleViewCommandId = 'editor.action.accessibleView';

/** Own one controller per consumer and dispose it with that consumer. */
export class AppearanceCustomization extends Disposable {
	protected readonly active = this._register(new MutableDisposable<AppearanceCustomizationSession>());

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super();
	}

	/**
	 * Whether session groups, sections and terminals offer the Appearance item; read when a menu opens. Without it, they
	 * keep their own Change Icon and Change Color pickers.
	 */
	get enabled(): boolean {
		return this.configurationService.getValue(AppearanceCustomizationSettings.ENABLED) === true;
	}

	/**
	 * The Appearance item of a context menu. A custom menu shows its panel as a flyout that stays open while it is used;
	 * a native menu opens the same panel on its own when the item is chosen. {@link getOptions} is read when the menu
	 * first opens the flyout. Dispose the actions when the menu hides: one close summary is reported then, regardless of
	 * how many times the flyout was opened.
	 */
	createMenuActions(getOptions: () => IAppearanceMenuOptions): MenuContentAction[] {
		let session: AppearanceCustomizationSession | undefined;
		// Closing and reopening the flyout keeps the session while the menu is open
		const menuHold = new MutableDisposable();
		const getSession = () => {
			if (!session || session.isClosed) {
				session = this.createSession(getOptions());
				menuHold.value = session.hold();
			}
			return session;
		};
		return [new AppearanceMenuAction(getSession, () => {
			menuHold.clear();
			session = undefined;
			this.show(getOptions());
		}, () => menuHold.dispose())];
	}

	/**
	 * Opens the Appearance panel at {@link IAppearanceCustomizationOptions.anchor}, with the presets of
	 * {@link IAppearanceCustomizationOptions.initialControl} focused.
	 */
	show(options: IAppearanceCustomizationOptions): IDisposable {
		const session = this.createSession(options);
		session.showPanel();
		return session;
	}

	/**
	 * Renders the Appearance panel inline in {@link container}, as part of a host's form such as the Group editor's. Its
	 * choices call {@link IAppearanceCustomizationOptions.apply} immediately; the host decides when they take effect.
	 * The host calls {@link IEmbeddedAppearance.layout} when its size changes; the panel calls {@link onDidChangeHeight}
	 * when it expands or collapses a section.
	 */
	embed(container: HTMLElement, options: Omit<IAppearanceCustomizationOptions, 'anchor' | 'onClose'>, onDidChangeHeight: () => void, onClose?: IAppearanceCustomizationOptions['onClose'], accessibilityScopes: readonly HTMLElement[] = []): IEmbeddedAppearance {
		const session = this.createSession({ ...options, anchor: container, onClose: onClose ?? (() => { }) });
		return session.renderEmbedded(container, onDidChangeHeight, accessibilityScopes);
	}

	private createSession(options: IAppearanceCustomizationOptions): AppearanceCustomizationSession {
		const session = this.instantiationService.createInstance(AppearanceCustomizationSession, options, () => {
			if (this.active.value === session) {
				this.active.clearAndLeak();
			}
		});
		this.active.value = session;
		return session;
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
	/** Focuses the presets of {@link property}. */
	focus(property: AppearanceCustomizationProperty): void;
	layout(): void;
}

class AppearanceMenuAction extends MenuContentAction {
	private disposed = false;

	constructor(getSession: () => AppearanceCustomizationSession, run: () => void, private readonly onDidDispose: () => void) {
		super(
			appearanceActionId,
			localize('appearance', "Appearance"),
			(container, delegate) => getSession().renderPanel(container, delegate),
			async () => run(),
			// A native menu cannot show the panel beside it; its item opens the panel, so it asks for more input
			localize('appearanceEllipsis', "Appearance..."),
		);
	}

	override dispose(): void {
		if (!this.disposed) {
			this.disposed = true;
			this.onDidDispose();
		}
		super.dispose();
	}
}

/** The operating system emoji picker of the desktop app on Windows and macOS; browsers and Linux cannot open one. */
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

class AppearanceCustomizationSession extends Disposable {
	private readonly model: AppearanceCustomizationModel;
	private readonly delegate: IAppearanceCustomizationDelegate;
	private readonly accessibleProvider = this._register(new MutableDisposable<AccessibleContentProvider>());
	/** The panels, by the element whose focus belongs to the session. */
	private readonly panels = new Map<AppearanceCombinedPanel, readonly HTMLElement[]>();
	private pendingRestore: IAppearancePanelState | undefined;
	private hosts = 0;
	private suspended = false;
	private standaloneOpen = false;
	private closed = false;

	constructor(
		private readonly options: IAppearanceCustomizationOptions,
		private readonly onWillDispose: () => void,
		@IAccessibleViewService private readonly accessibleViewService: IAccessibleViewService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IHoverService private readonly hoverService: IHoverService,
		@IThemeService private readonly themeService: IThemeService,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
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
				// The panels keep keys from the workbench; resolve the user's keybindings of the two views here
				const event = new StandardKeyboardEvent(e);
				const resolved = keybindingService.softDispatch(event, event.target);
				const commandId = resolved.kind === ResultKind.KbFound ? resolved.commandId : undefined;
				return commandId === accessibilityHelpCommandId ? AccessibleViewType.Help : commandId === accessibleViewCommandId ? AccessibleViewType.View : undefined;
			},
			accessibilityHint: this.accessibleViewService.getOpenAriaHint(appearanceCustomizationVerbositySettingKey) ?? undefined,
			emojiPicker: getEmojiPicker(),
		};
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				name: 'appearanceCustomization',
				type,
				priority: 120,
				getProvider: () => this.createAccessibleProvider(type),
			}));
		}
	}

	get isClosed(): boolean {
		return this.closed;
	}

	private get services() {
		return { hoverService: this.hoverService, themeService: this.themeService, contextKeyService: this.contextKeyService };
	}

	renderPanel(container: HTMLElement, menu: IMenuContentDelegate): IMenuContent {
		const panel = new AppearanceCombinedPanel(container, this.model, this.delegate, menu, this.services);
		const pending = this.pendingRestore;
		this.pendingRestore = undefined;
		if (pending) {
			panel.restoreState(pending);
		}
		const release = this.acquire(panel);
		return {
			focus: selectFirst => panel.focus(selectFirst),
			layout: () => panel.layout(),
			retainOnWindowBlur: () => panel.retainOnWindowBlur(),
			dispose: () => {
				panel.dispose();
				release.dispose();
			},
		};
	}

	renderEmbedded(container: HTMLElement, onDidChangeHeight: () => void, accessibilityScopes: readonly HTMLElement[] = []): IEmbeddedAppearance {
		const layout = () => {
			panel.layout();
			onDidChangeHeight();
		};
		// The host's form owns dismissal; Escape and Left do not close an embedded panel
		const panel = new AppearanceCombinedPanel(container, this.model, this.delegate, { close: () => { }, closeAll: () => { }, layout }, this.services, true);
		const release = this.acquire(panel, accessibilityScopes);
		return {
			domNode: panel.domNode,
			preferredWidth: panel.preferredWidth,
			update: appearance => this.model.sync(appearance),
			setEnabled: enabled => panel.setEnabled(enabled),
			handleAccessibilityKey: event => handleAccessibilityKeys(event, this.delegate),
			focus: property => panel.focusRow(property),
			layout: () => panel.layout(),
			dispose: () => {
				panel.dispose();
				release.dispose();
			},
		};
	}

	/** Shows the panel on its own, hosted like the flyout of its menu item, as it was in {@link restore} when given. */
	showPanel(restore?: IAppearancePanelState): void {
		this.pendingRestore = restore;
		this.standaloneOpen = true;
		let content: IMenuContent | undefined;
		let host: HTMLElement | undefined;
		const close = () => {
			if (this.standaloneOpen) {
				this.contextViewService.hideContextView();
			}
		};
		this.contextViewService.showContextView({
			getAnchor: () => this.options.anchor,
			// The panel grows when it expands a section and is positioned again
			canRelayout: true,
			layout: () => content?.layout?.(),
			render: container => {
				host = container;
				const store = new DisposableStore();
				// The panel's surface and focus styles come from the menu container and stylesheet
				Menu.ensureGlobalStyleSheet(defaultMenuStyles);
				container.classList.add('monaco-menu-container');
				const element = dom.append(container, dom.$('.monaco-menu-content'));
				content = store.add(this.renderPanel(element, { close, closeAll: close, layout: () => this.contextViewService.layout() }));
				// Like the flyout, keep keys and pointer events within the panel
				for (const type of [dom.EventType.KEY_DOWN, dom.EventType.KEY_UP, dom.EventType.KEY_PRESS, dom.EventType.MOUSE_DOWN, dom.EventType.CLICK, dom.EventType.WHEEL]) {
					store.add(dom.addDisposableListener(element, type, e => e.stopPropagation()));
				}
				store.add(dom.addDisposableListener(element, dom.EventType.KEY_DOWN, e => {
					if (new StandardKeyboardEvent(e).equals(KeyCode.Escape)) {
						dom.EventHelper.stop(e, true);
						close();
					}
				}));
				const targetWindow = dom.getWindow(container);
				store.add(dom.addDisposableListener(targetWindow, dom.EventType.BLUR, () => {
					// An operating system emoji picker can take window focus while it inserts into the icon search
					if (!content?.retainOnWindowBlur?.()) {
						close();
					}
				}));
				store.add(dom.addDisposableListener(targetWindow, dom.EventType.MOUSE_DOWN, e => {
					if (!e.defaultPrevented && e.button !== 2 && !dom.isAncestor(e.target as Node | null, container)) {
						close();
					}
				}));
				const focusTracker = store.add(dom.trackFocus(container));
				store.add(focusTracker.onDidBlur(() => {
					// Window blur is handled above; here, focus moved elsewhere in the window
					if (!dom.isAncestor(dom.getActiveElement(container.ownerDocument), container)) {
						close();
					}
				}));
				content.layout?.();
				return store;
			},
			focus: () => content?.focus(true),
			onHide: () => {
				this.standaloneOpen = false;
				if (host && dom.isAncestor(dom.getActiveElement(host.ownerDocument), host) && this.options.focusTarget.isConnected) {
					this.options.focusTarget.focus();
				}
				host = undefined;
			},
		});
	}

	/** Keeps the session open while its menu is open, between showings of its flyout. */
	hold(): IDisposable {
		return this.acquire(undefined);
	}

	private acquire(panel: AppearanceCombinedPanel | undefined, accessibilityScopes: readonly HTMLElement[] = []): IDisposable {
		this.hosts++;
		if (panel) {
			this.panels.set(panel, [panel.domNode, ...accessibilityScopes]);
		}
		return toDisposable(() => {
			if (panel) {
				this.panels.delete(panel);
			}
			this.hosts--;
			if (this.hosts === 0 && !this.suspended) {
				this.dispose();
			}
		});
	}

	private createAccessibleProvider(type: AccessibleViewType): AccessibleContentProvider | undefined {
		const active = dom.getActiveElement();
		const panel = dom.isHTMLElement(active) ? [...this.panels].find(([, scopes]) => scopes.some(scope => dom.isAncestor(active, scope)))?.[0] : undefined;
		if (!panel || this.closed) {
			return undefined;
		}
		// The menu closes while the view shows; remember the panel so the user returns to the same control and input
		const panelState = panel.saveState();
		const content = getAppearanceAccessibleContent(this.model, type, panel.embedded);
		let returning = false;
		this.suspended = true;
		const provider = new AccessibleContentProvider(
			AccessibleViewProviderId.AppearanceCustomization,
			{ type },
			() => content,
			() => {
				returning = true;
				queueMicrotask(() => {
					if (!this.closed) {
						this.suspended = false;
						if (this.hosts === 0) {
							this.showPanel(panelState);
						} else if (panel.embedded && dom.isHTMLElement(active) && active.isConnected) {
							active.focus();
						}
					}
				});
			},
			appearanceCustomizationVerbositySettingKey,
		);
		provider.onDispose = () => {
			if (!returning && !this.closed) {
				this.suspended = false;
				if (this.hosts === 0) {
					this.dispose();
				}
			}
		};
		this.accessibleProvider.value = provider;
		return provider;
	}

	override dispose(): void {
		try {
			if (!this.closed) {
				this.closed = true;
				this.onWillDispose();
				if (this.standaloneOpen) {
					this.contextViewService.hideContextView();
				}
				this.model.close();
			}
		} finally {
			super.dispose();
		}
	}
}

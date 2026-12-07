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
import { IContextViewService } from '../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../platform/keybinding/common/keybinding.js';
import { ResultKind } from '../../../platform/keybinding/common/keybindingResolver.js';
import { defaultMenuStyles } from '../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { AppearanceCustomizationLayout, AppearanceCustomizationModel, AppearanceCustomizationProperty, AppearanceCustomizationSettings, IAppearanceCustomizationOptions, IAppearanceMenuOptions } from './appearanceCustomizationModel.js';
import { AppearanceColorPanel, AppearanceCombinedPanel, AppearanceIconPanel, getAppearanceAccessibleContent, IAppearanceCustomizationDelegate, IAppearanceEmojiPicker, IAppearancePanelState } from './appearanceCustomizationWidget.js';

export { mixedAppearanceValue } from './appearanceCustomizationModel.js';
export type { AppearanceCustomizationControl, AppearanceCustomizationProperty, AppearanceCustomizationValue, IAppearanceCustomizationOptions, IAppearanceCustomizationPatch, IAppearanceCustomizationSummary, IAppearanceMenuOptions } from './appearanceCustomizationModel.js';

const verbositySettingKey = 'accessibility.verbosity.appearanceCustomization';
const colorActionId = 'appearanceCustomization.color';
const iconActionId = 'appearanceCustomization.icon';
const appearanceActionId = 'appearanceCustomization.appearance';
const accessibilityHelpCommandId = 'editor.action.accessibilityHelp';
const accessibleViewCommandId = 'editor.action.accessibleView';

/** A panel of one property, or the combined panel of both. */
type AppearancePanelKind = AppearanceCustomizationProperty | 'combined';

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
	 * Whether session groups, sections and terminals offer the appearance items; read when a menu opens. Without it, they
	 * keep their own Change Icon and Change Color pickers.
	 */
	get enabled(): boolean {
		return this.configurationService.getValue(AppearanceCustomizationSettings.ENABLED) === true;
	}

	/** Whether menus offer one Appearance item; read when a menu or panel opens. */
	private get layout(): AppearanceCustomizationLayout {
		return this.configurationService.getValue(AppearanceCustomizationSettings.LAYOUT) === 'separate' ? 'separate' : 'combined';
	}

	/**
	 * The appearance items of a context menu: one Appearance item, or Change Color and Change Icon with the `separate`
	 * layout. A custom menu shows each item's panel as a flyout that stays open while it is used; a native menu opens the
	 * same panel on its own when the item is chosen. {@link getOptions} is read when the menu first opens a flyout.
	 * Dispose the actions when the menu hides: one close summary is reported then, regardless of how many flyouts were opened.
	 */
	createMenuActions(getOptions: () => IAppearanceMenuOptions): MenuContentAction[] {
		const layout = this.layout;
		let session: AppearanceCustomizationSession | undefined;
		// Moving between the two flyouts closes one before the other opens; the menu keeps the session meanwhile
		const menuHold = new MutableDisposable();
		const getSession = () => {
			if (!session || session.isClosed) {
				session = this.createSession(getOptions(), layout);
				menuHold.value = session.hold();
			}
			return session;
		};
		const kinds: readonly AppearancePanelKind[] = layout === 'combined' ? ['combined'] : ['color', 'icon'];
		let alive = kinds.length;
		const onDidDispose = () => {
			if (--alive === 0) {
				menuHold.dispose();
			}
		};
		return kinds.map(kind => new AppearanceMenuAction(kind, getSession, () => {
			menuHold.clear();
			session = undefined;
			this.showPanel(getOptions(), layout, kind);
		}, onDidDispose));
	}

	/**
	 * Opens the Appearance panel at {@link IAppearanceCustomizationOptions.anchor}, with the presets of
	 * {@link IAppearanceCustomizationOptions.initialControl} focused. With the `separate` layout, opens the Color panel,
	 * or the Icon panel for `icon`.
	 */
	show(options: IAppearanceCustomizationOptions): IDisposable {
		const layout = this.layout;
		return this.showPanel(options, layout, layout === 'combined' ? 'combined' : options.initialControl === 'icon' ? 'icon' : 'color');
	}

	private createSession(options: IAppearanceCustomizationOptions, layout: AppearanceCustomizationLayout): AppearanceCustomizationSession {
		const session = this.instantiationService.createInstance(AppearanceCustomizationSession, options, layout, () => {
			if (this.active.value === session) {
				this.active.clearAndLeak();
			}
		});
		this.active.value = session;
		return session;
	}

	private showPanel(options: IAppearanceCustomizationOptions, layout: AppearanceCustomizationLayout, kind: AppearancePanelKind): IDisposable {
		const session = this.createSession(options, layout);
		session.showPanel(kind);
		return session;
	}
}

class AppearanceMenuAction extends MenuContentAction {
	private disposed = false;

	constructor(kind: AppearancePanelKind, getSession: () => AppearanceCustomizationSession, run: () => void, private readonly onDidDispose: () => void) {
		super(
			kind === 'combined' ? appearanceActionId : kind === 'color' ? colorActionId : iconActionId,
			kind === 'combined' ? localize('appearance', "Appearance") : kind === 'color' ? localize('changeColor', "Change Color") : localize('changeIcon', "Change Icon"),
			(container, delegate) => getSession().renderPanel(kind, container, delegate),
			async () => run(),
			// A native menu cannot show the panel beside it; its item opens the panel, so it asks for more input
			kind === 'combined' ? localize('appearanceEllipsis', "Appearance...") : kind === 'color' ? localize('changeColorEllipsis', "Change Color...") : localize('changeIconEllipsis', "Change Icon..."),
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
	/** Elements whose focus belongs to the session, each with its panel. */
	private readonly roots = new Map<HTMLElement, AppearancePanelKind>();
	private readonly panels = new Map<HTMLElement, AppearanceColorPanel | AppearanceIconPanel | AppearanceCombinedPanel>();
	private pendingRestore: { readonly kind: AppearancePanelKind; readonly state: IAppearancePanelState } | undefined;
	private hosts = 0;
	private suspended = false;
	private standaloneOpen = false;
	private closed = false;

	constructor(
		private readonly options: IAppearanceCustomizationOptions,
		layout: AppearanceCustomizationLayout,
		onDidDispose: () => void,
		@IAccessibleViewService private readonly accessibleViewService: IAccessibleViewService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IHoverService private readonly hoverService: IHoverService,
		@IThemeService private readonly themeService: IThemeService,
		@IKeybindingService keybindingService: IKeybindingService,
	) {
		super();
		this._register(toDisposable(onDidDispose));
		this.model = new AppearanceCustomizationModel(options);
		this.model.layout = layout;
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
			accessibilityHint: this.accessibleViewService.getOpenAriaHint(verbositySettingKey) ?? undefined,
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
		return { hoverService: this.hoverService, themeService: this.themeService };
	}

	renderPanel(kind: AppearancePanelKind, container: HTMLElement, menu: IMenuContentDelegate): IMenuContent {
		const panel = kind === 'combined'
			? new AppearanceCombinedPanel(container, this.model, this.delegate, menu, this.services)
			: kind === 'color'
				? new AppearanceColorPanel(container, this.model, this.delegate, menu, this.services)
				: new AppearanceIconPanel(container, this.model, this.delegate, menu, this.services);
		const pending = this.pendingRestore;
		this.pendingRestore = undefined;
		if (pending?.kind === kind) {
			panel.restoreState(pending.state);
		}
		this.panels.set(panel.domNode, panel);
		const release = this.acquire(new Map([[panel.domNode, kind]]));
		return {
			focus: selectFirst => panel.focus(selectFirst),
			layout: () => panel.layout(),
			retainOnWindowBlur: () => panel.retainOnWindowBlur(),
			dispose: () => {
				this.panels.delete(panel.domNode);
				panel.dispose();
				release.dispose();
			},
		};
	}

	/**
	 * Shows the {@link kind} panel on its own, hosted like the flyout of its menu item, as it was in
	 * {@link restore} when given.
	 */
	showPanel(kind: AppearancePanelKind, restore?: IAppearancePanelState): void {
		this.pendingRestore = restore && { kind, state: restore };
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
			// The combined panel grows when it expands a section and is positioned again; the others keep their size
			canRelayout: kind === 'combined',
			layout: () => content?.layout?.(),
			render: container => {
				host = container;
				const store = new DisposableStore();
				// The panel's surface, footer rows and focus styles come from the menu container and stylesheet
				Menu.ensureGlobalStyleSheet(defaultMenuStyles);
				container.classList.add('monaco-menu-container');
				const element = dom.append(container, dom.$('.monaco-menu-content'));
				content = store.add(this.renderPanel(kind, element, { close, closeAll: close, layout: () => this.contextViewService.layout() }));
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

	/** Keeps the session open while its menu is open, between its flyouts. */
	hold(): IDisposable {
		return this.acquire(new Map());
	}

	private acquire(roots: ReadonlyMap<HTMLElement, AppearancePanelKind>): IDisposable {
		this.hosts++;
		for (const [root, kind] of roots) {
			this.roots.set(root, kind);
		}
		return toDisposable(() => {
			for (const root of roots.keys()) {
				this.roots.delete(root);
			}
			this.hosts--;
			if (this.hosts === 0 && !this.suspended) {
				this.dispose();
			}
		});
	}

	private createAccessibleProvider(type: AccessibleViewType): AccessibleContentProvider | undefined {
		const active = dom.getActiveElement();
		const root = dom.isHTMLElement(active) ? [...this.roots.keys()].find(root => dom.isAncestor(active, root)) : undefined;
		const kind = root && this.roots.get(root);
		if (!root || !kind || this.closed) {
			return undefined;
		}
		// The menu closes while the view shows; remember the panel so the user returns to the same control and input
		const panelState = this.panels.get(root)?.saveState();
		const content = getAppearanceAccessibleContent(this.model, type);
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
							this.showPanel(kind, panelState);
						}
					}
				});
			},
			verbositySettingKey,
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

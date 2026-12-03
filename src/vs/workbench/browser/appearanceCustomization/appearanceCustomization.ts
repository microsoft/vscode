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
import { IContextViewService } from '../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { defaultMenuStyles } from '../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { AppearanceCustomizationModel, AppearanceCustomizationProperty, IAppearanceCustomizationOptions, IAppearanceMenuOptions } from './appearanceCustomizationModel.js';
import { AppearanceColorPanel, AppearanceIconPanel, getAppearanceAccessibleContent, IAppearanceCustomizationDelegate, IAppearanceEmojiPicker, IAppearancePanelState } from './appearanceCustomizationWidget.js';

export { mixedAppearanceValue } from './appearanceCustomizationModel.js';
export type { AppearanceCustomizationControl, AppearanceCustomizationProperty, AppearanceCustomizationValue, IAppearanceCustomizationOptions, IAppearanceCustomizationPatch, IAppearanceCustomizationSummary, IAppearanceMenuOptions } from './appearanceCustomizationModel.js';

const verbositySettingKey = 'accessibility.verbosity.appearanceCustomization';
const colorActionId = 'appearanceCustomization.color';
const iconActionId = 'appearanceCustomization.icon';

/** Own one controller per consumer and dispose it with that consumer. */
export class AppearanceCustomization extends Disposable {
	private readonly active = this._register(new MutableDisposable<AppearanceCustomizationSession>());

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
	}

	/**
	 * The Change Color and Change Icon items of a context menu. A custom menu shows each item's panel as a flyout that
	 * stays open while it is used; a native menu opens the same panel on its own when the item is chosen.
	 * {@link getOptions} is read when the menu first opens a flyout. Dispose the actions when the menu hides: one close
	 * summary is reported then, regardless of how many flyouts were opened.
	 */
	createMenuActions(getOptions: () => IAppearanceMenuOptions): MenuContentAction[] {
		let session: AppearanceCustomizationSession | undefined;
		// Moving between the two flyouts closes one before the other opens; the menu keeps the session meanwhile
		const menuHold = new MutableDisposable();
		const getSession = () => {
			if (!session || session.isClosed) {
				session = this.instantiationService.createInstance(AppearanceCustomizationSession, getOptions());
				this.active.value = session;
				menuHold.value = session.hold();
			}
			return session;
		};
		let alive = 2;
		const onDidDispose = () => {
			if (--alive === 0) {
				menuHold.dispose();
			}
		};
		return (['color', 'icon'] as const).map(property => new AppearanceMenuAction(property, getSession, () => {
			menuHold.clear();
			session = undefined;
			this.showPanel(getOptions(), property);
		}, onDidDispose));
	}

	/** Opens the Color panel, or the Icon panel for {@link IAppearanceCustomizationOptions.initialControl} `icon`, at {@link IAppearanceCustomizationOptions.anchor}. */
	show(options: IAppearanceCustomizationOptions): IDisposable {
		return this.showPanel(options, options.initialControl === 'icon' ? 'icon' : 'color');
	}

	private showPanel(options: IAppearanceCustomizationOptions, property: AppearanceCustomizationProperty): IDisposable {
		const session = this.instantiationService.createInstance(AppearanceCustomizationSession, options);
		this.active.value = session;
		session.showPanel(property);
		return session;
	}
}

class AppearanceMenuAction extends MenuContentAction {
	private disposed = false;

	constructor(property: AppearanceCustomizationProperty, getSession: () => AppearanceCustomizationSession, run: () => void, private readonly onDidDispose: () => void) {
		const isColor = property === 'color';
		super(
			isColor ? colorActionId : iconActionId,
			isColor ? localize('changeColor', "Change Color") : localize('changeIcon', "Change Icon"),
			(container, delegate) => getSession().renderPanel(property, container, delegate),
			async () => run(),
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
	/** Elements whose focus belongs to the session, each with its property. */
	private readonly roots = new Map<HTMLElement, AppearanceCustomizationProperty>();
	private readonly panels = new Map<HTMLElement, AppearanceColorPanel | AppearanceIconPanel>();
	private pendingRestore: { readonly property: AppearanceCustomizationProperty; readonly state: IAppearancePanelState } | undefined;
	private hosts = 0;
	private suspended = false;
	private standaloneOpen = false;
	private closed = false;

	constructor(
		private readonly options: IAppearanceCustomizationOptions,
		@IAccessibleViewService private readonly accessibleViewService: IAccessibleViewService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IHoverService private readonly hoverService: IHoverService,
		@IThemeService private readonly themeService: IThemeService,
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

	renderPanel(property: AppearanceCustomizationProperty, container: HTMLElement, menu: IMenuContentDelegate): IMenuContent {
		const panel = property === 'color'
			? new AppearanceColorPanel(container, this.model, this.delegate, menu, this.services)
			: new AppearanceIconPanel(container, this.model, this.delegate, menu, this.services);
		const pending = this.pendingRestore;
		this.pendingRestore = undefined;
		if (pending?.property === property) {
			panel.restoreState(pending.state);
		}
		this.panels.set(panel.domNode, panel);
		const release = this.acquire(new Map([[panel.domNode, property]]));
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
	 * Shows the {@link property} panel on its own, hosted like the flyout of its menu item, as it was in
	 * {@link restore} when given.
	 */
	showPanel(property: AppearanceCustomizationProperty, restore?: IAppearancePanelState): void {
		this.pendingRestore = restore && { property, state: restore };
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
			canRelayout: false,
			render: container => {
				host = container;
				const store = new DisposableStore();
				// The panel's surface, footer rows and focus styles come from the menu container and stylesheet
				Menu.ensureGlobalStyleSheet(defaultMenuStyles);
				container.classList.add('monaco-menu-container');
				const element = dom.append(container, dom.$('.monaco-menu-content'));
				content = store.add(this.renderPanel(property, element, { close, closeAll: close }));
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
					if (!dom.isAncestor(dom.getActiveElement(), container)) {
						close();
					}
				}));
				content.layout?.();
				return store;
			},
			focus: () => content?.focus(true),
			onHide: () => {
				this.standaloneOpen = false;
				if (host && dom.isAncestor(dom.getActiveElement(), host) && this.options.focusTarget.isConnected) {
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

	private acquire(roots: ReadonlyMap<HTMLElement, AppearanceCustomizationProperty>): IDisposable {
		this.hosts++;
		for (const [root, property] of roots) {
			this.roots.set(root, property);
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
		const property = root && this.roots.get(root);
		if (!root || !property || this.closed) {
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
							this.showPanel(property, panelState);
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

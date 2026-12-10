/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../base/browser/dom.js';
import { Separator, toAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { MutableDisposable } from '../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { AbstractCustomView } from '../../sessions/browser/customView.js';
import { getUnwrappedExperience, unwrappedExperienceIds, unwrappedExperienceSetting, UnwrappedExperienceId } from '../common/unwrappedConfiguration.js';
import { getUnwrappedCelebration } from './celebrations/unwrappedCelebrations.js';
import { UnwrappedCelebrationView } from './celebrations/unwrappedCelebrationView.js';
import { UnwrappedView } from './unwrappedView.js';

function experienceLabel(id: UnwrappedExperienceId): string {
	return id === 'story' ? localize('unwrapped.experience.story', "Story") : getUnwrappedCelebration(id).label;
}

/**
 * Shows VS Code Unwrapped the way `workbench.unwrapped.experience` asks: one of the celebrations, or the story. A small
 * switcher in the corner changes that setting, and so do the [ and ] keys.
 */
export class UnwrappedHost extends AbstractCustomView {
	readonly title = constObservable(localize('unwrapped.title', "VS Code Unwrapped"));
	override readonly maxWidth = 4096;
	private readonly view = this._register(new MutableDisposable<UnwrappedView | UnwrappedCelebrationView>());
	private readonly viewportObserver = this._register(new MutableDisposable<DOM.DisposableResizeObserver>());
	private root!: HTMLElement;
	private body!: HTMLElement;
	private switcher!: HTMLButtonElement;
	private switcherLabel!: HTMLElement;
	private current: UnwrappedExperienceId | undefined;
	private size: { readonly width: number; readonly height: number } | undefined;
	private visible = true;

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
	) {
		super();
	}

	render(container: HTMLElement): void {
		const root = this.root = DOM.append(container, DOM.$('.unwrapped-host'));
		this.body = DOM.append(root, DOM.$('.unwrapped-host-body'));
		const switcher = this.switcher = DOM.append(root, DOM.$<HTMLButtonElement>('button.unwrapped-switcher'));
		switcher.type = 'button';
		switcher.setAttribute('aria-haspopup', 'menu');
		DOM.append(switcher, DOM.$(ThemeIcon.asCSSSelector(Codicon.beaker), { 'aria-hidden': 'true' }));
		this.switcherLabel = DOM.append(switcher, DOM.$('span.unwrapped-switcher-label'));
		DOM.append(switcher, DOM.$(ThemeIcon.asCSSSelector(Codicon.chevronDown), { 'aria-hidden': 'true' }));
		this._register(DOM.addDisposableListener(switcher, DOM.EventType.CLICK, () => this.showMenu()));
		this._register(DOM.addDisposableListener(root, DOM.EventType.KEY_DOWN, e => {
			// Some keyboard layouts type brackets with Option or AltGr, which reports Ctrl as well.
			if ((e.key !== '[' && e.key !== ']') || e.metaKey || (e.ctrlKey && !e.getModifierState('AltGraph')) || this.keybindingService.inChordMode || DOM.isHTMLInputElement(e.target) || DOM.isHTMLTextAreaElement(e.target)) {
				return;
			}
			DOM.EventHelper.stop(e, true);
			this.step(e.key === ']' ? 1 : -1);
		}));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(unwrappedExperienceSetting)) {
				// A change from the switcher keeps focus here; a change from anywhere else leaves focus where it is.
				this.mount(DOM.isAncestorOfActiveElement(this.root));
			}
		}));
		const viewport = container.parentElement;
		if (viewport?.classList.contains('custom-view-scroll-content')) {
			// A restored view can render before the Agents window lays it out.
			const observer = this.viewportObserver.value = new DOM.DisposableResizeObserver('unwrappedHost', () => this.layout(viewport.clientWidth, viewport.clientHeight), DOM.getWindow(viewport));
			observer.observe(viewport);
		}
		this.mount(false);
	}

	private mount(focus: boolean): void {
		const id = getUnwrappedExperience(this.configurationService);
		if (id === this.current && this.view.value) {
			return;
		}
		this.current = id;
		this.view.clear();
		DOM.clearNode(this.body);
		const view = this.view.value = id === 'story'
			? this.instantiationService.createInstance(UnwrappedView)
			: this.instantiationService.createInstance(UnwrappedCelebrationView, getUnwrappedCelebration(id));
		view.render(this.body);
		view.setVisible(this.visible);
		if (this.size) {
			view.layout(this.size.width, this.size.height);
		}
		const label = experienceLabel(id);
		this.switcherLabel.textContent = label;
		this.switcher.setAttribute('aria-label', localize('unwrapped.switcher', "Celebration: {0}. Choose another", label));
		this.root.dataset.experience = id;
		if (focus) {
			view.focus();
		}
	}

	private step(direction: 1 | -1): void {
		const count = unwrappedExperienceIds.length;
		const index = this.current ? unwrappedExperienceIds.indexOf(this.current) : 0;
		this.choose(unwrappedExperienceIds[(index + direction + count) % count]);
	}

	private choose(id: UnwrappedExperienceId): void {
		if (id !== this.current) {
			void this.configurationService.updateValue(unwrappedExperienceSetting, id, ConfigurationTarget.USER);
		}
	}

	private showMenu(): void {
		this.contextMenuService.showContextMenu({
			getAnchor: () => this.switcher,
			getActions: () => {
				const actions = unwrappedExperienceIds.map(id => toAction({
					id: `unwrapped.experience.${id}`,
					label: experienceLabel(id),
					checked: id === this.current,
					run: () => this.choose(id),
				}));
				// The story has its own Refresh; a celebration fills the editor, so it lives here.
				const view = this.view.value;
				if (view instanceof UnwrappedCelebrationView) {
					return [...actions, new Separator(), toAction({ id: 'unwrapped.refresh', label: localize('unwrapped.switcher.refresh', "Refresh"), run: () => view.refresh() })];
				}
				return actions;
			},
			onHide: didCancel => {
				if (didCancel) {
					this.switcher.focus();
				}
			},
		});
	}

	/** Plays the current celebration, or the story, from the beginning. */
	restart(): void {
		this.view.value?.restart();
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		this.view.value?.setVisible(visible);
	}

	override focus(): void {
		this.view.value?.focus();
	}

	layout(width: number, height: number): void {
		// The Agents window pads its views, so the experience gets the space inside the padding.
		const parent = this.root?.parentElement;
		if (parent) {
			const style = DOM.getWindow(parent).getComputedStyle(parent);
			width -= parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) || 0;
			height -= parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) || 0;
		}
		this.size = { width: Math.max(0, width), height: Math.max(0, height) };
		this.view.value?.layout(this.size.width, this.size.height);
	}
}

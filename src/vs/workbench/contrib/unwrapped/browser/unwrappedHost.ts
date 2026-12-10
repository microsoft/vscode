/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../base/browser/dom.js';
import { toAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { MutableDisposable } from '../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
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
			if ((e.key !== '[' && e.key !== ']') || e.ctrlKey || e.metaKey || e.altKey || DOM.isHTMLInputElement(e.target) || DOM.isHTMLTextAreaElement(e.target)) {
				return;
			}
			DOM.EventHelper.stop(e, true);
			this.step(e.key === ']' ? 1 : -1);
		}));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(unwrappedExperienceSetting)) {
				this.mount(true);
			}
		}));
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
			getActions: () => unwrappedExperienceIds.map(id => toAction({
				id: `unwrapped.experience.${id}`,
				label: experienceLabel(id),
				checked: id === this.current,
				run: () => this.choose(id),
			})),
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
		this.size = { width, height };
		this.view.value?.layout(width, height);
	}
}

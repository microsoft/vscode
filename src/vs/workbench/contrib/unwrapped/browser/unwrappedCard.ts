/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/unwrappedCard.css';
import { pauseCSSAnimationsWhenHidden } from '../../../../base/browser/animationSync.js';
import { $, addDisposableListener, animate, DisposableResizeObserver, EventType, getWindow, isAncestorOfActiveElement } from '../../../../base/browser/dom.js';
import { PixelRatio } from '../../../../base/browser/pixelRatio.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { FileAccess } from '../../../../base/common/network.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { affectsUnwrappedEnabled, isUnwrappedEnabled, isUnwrappedImmersive, unwrappedImmersiveSetting } from '../common/unwrappedConfiguration.js';
import { UnwrappedMirage } from './unwrappedMirage.js';
import { UnwrappedWater } from './unwrappedWater.js';

export const OPEN_UNWRAPPED_COMMAND_ID = 'workbench.action.openReflections';

export function renderUnwrappedCard(
	container: HTMLElement,
	commandService: ICommandService,
	configurationService: IConfigurationService,
	instantiationService: IInstantiationService,
	restoreFocus: () => void,
	onRender?: (card: HTMLElement, store: DisposableStore) => void,
): IDisposable {
	const store = new DisposableStore();
	const cardStore = store.add(new DisposableStore());
	let card: HTMLElement | undefined;
	let immersive = false;
	const update = () => {
		const enabled = isUnwrappedEnabled(configurationService);
		const showBanner = isUnwrappedImmersive(configurationService);
		if (card && (!enabled || immersive !== showBanner)) {
			if (isAncestorOfActiveElement(card)) {
				restoreFocus();
			}
			cardStore.clear();
			card = undefined;
		}
		if (enabled && !card) {
			immersive = showBanner;
			if (immersive) {
				card = cardStore.add(instantiationService.createInstance(UnwrappedBanner, container, OPEN_UNWRAPPED_COMMAND_ID)).element;
			} else {
				const element = card = createUnwrappedCard(commandService, cardStore);
				container.prepend(element);
				cardStore.add(toDisposable(() => element.remove()));
			}
			onRender?.(card, cardStore);
		}
	};
	store.add(configurationService.onDidChangeConfiguration(event => {
		if (affectsUnwrappedEnabled(event) || event.affectsConfiguration(unwrappedImmersiveSetting)) {
			update();
		}
	}));
	update();
	return store;
}

/** The scene, logo and copy form one keyboard and pointer target. */
export class UnwrappedBanner extends Disposable {
	readonly element: HTMLButtonElement;

	constructor(
		container: HTMLElement,
		commandId: string,
		@IInstantiationService instantiationService: IInstantiationService,
		@IThemeService themeService: IThemeService,
		@IAccessibilityService accessibilityService: IAccessibilityService,
	) {
		super();
		const water = this._register(new UnwrappedWater(themeService.getColorTheme(), () => accessibilityService.isMotionReduced(), 'banner'));
		const logo = $<HTMLImageElement>('img.unwrapped-water-logo', { alt: '' });
		logo.src = FileAccess.asBrowserUri('vs/workbench/contrib/unwrapped/browser/media/vscode-icon.svg').toString(true);
		const button = this.element = $<HTMLButtonElement>('button.unwrapped-water-banner', {
			type: 'button', 'aria-label': localize('unwrapped.card.open', "Open VS Code Reflections"),
		}, water.canvas, logo, $('span.unwrapped-water-copy', {},
			$('span.unwrapped-water-title', {}, localize('unwrapped.card.title', "VS Code Reflections")),
			$('span.unwrapped-water-caption', {}, localize('unwrapped.card.caption', "Your 2026, reflected.")),
		));
		container.prepend(button);
		this._register(toDisposable(() => button.remove()));
		this._register(instantiationService.createInstance(UnwrappedMirage, button, logo, commandId));

		const targetWindow = getWindow(button);
		const loop = this._register(new MutableDisposable());
		let visible = false;
		let pointer: { x: number; y: number } | undefined;
		const draw = () => {
			const reduced = accessibilityService.isMotionReduced();
			water.draw(reduced ? 0 : targetWindow.performance.now(), reduced ? undefined : pointer);
		};
		const updateMotion = () => {
			loop.clear();
			water.setVisible(visible);
			if (!visible) {
				return;
			}
			draw();
			if (!accessibilityService.isMotionReduced()) {
				let lastFrame = targetWindow.performance.now();
				loop.value = animate(targetWindow, () => {
					const now = targetWindow.performance.now();
					if (now - lastFrame >= (pointer ? 32 : 72)) {
						lastFrame = now;
						water.draw(now, pointer);
					}
				});
			}
		};
		this._register(pauseCSSAnimationsWhenHidden(button, {
			pausedClass: 'unwrapped-water-paused',
			onDidChangeVisibility: shown => {
				visible = shown;
				updateMotion();
			},
		}));
		this._register(accessibilityService.onDidChangeReducedMotion(updateMotion));
		this._register(themeService.onDidColorThemeChange(theme => {
			water.setTheme(theme);
			draw();
		}));
		this._register(PixelRatio.getInstance(targetWindow).onDidChange(draw));
		const observer = this._register(new DisposableResizeObserver('unwrappedBanner', ([entry]) => {
			water.resize(entry.contentRect.width, entry.contentRect.height);
			draw();
		}, targetWindow));
		this._register(observer.observe(water.canvas));
		this._register(addDisposableListener(button, EventType.POINTER_MOVE, event => {
			if (!accessibilityService.isMotionReduced()) {
				const rect = button.getBoundingClientRect();
				pointer = { x: event.clientX - rect.left, y: event.clientY - rect.top };
			}
		}));
		this._register(addDisposableListener(button, EventType.POINTER_LEAVE, () => pointer = undefined));
	}
}

/**
 * Creates the card that invites the user to open VS Code Reflections. The button and
 * its listener are added to `store`.
 */
function createUnwrappedCard(commandService: ICommandService, store: DisposableStore): HTMLElement {
	const copy = $('.welcome-unwrapped-card-copy', {},
		$('p.welcome-unwrapped-card-kicker', {}, localize('unwrapped.card.kicker', "Your Year in Review")),
		$('h2.welcome-unwrapped-card-title', {}, localize('unwrapped.card.title', "VS Code Reflections")),
		$('p.welcome-unwrapped-card-description', {}, localize('unwrapped.card.description', "Rediscover your busiest hours, favorite languages, and go-to tools.")),
	);
	const button = store.add(new Button(copy, defaultButtonStyles));
	button.label = localize('unwrapped.card.open', "Open VS Code Reflections");
	store.add(button.onDidClick(() => {
		commandService.executeCommand(OPEN_UNWRAPPED_COMMAND_ID).catch(onUnexpectedError);
	}));

	return $('section.welcome-unwrapped-card', {},
		$('.welcome-unwrapped-card-layout', {}, copy,
			$('.welcome-unwrapped-card-art', { 'aria-hidden': 'true' },
				$('span' + ThemeIcon.asCSSSelector(Codicon.gift)),
				$('span' + ThemeIcon.asCSSSelector(Codicon.sparkle)),
			),
		),
	);
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/unwrappedMirage.css';
import * as DOM from '../../../../base/browser/dom.js';
import { DeferredPromise, disposableTimeout } from '../../../../base/common/async.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { clamp } from '../../../../base/common/numbers.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import { UnwrappedWater } from './unwrappedWater.js';

const activeWindows = new WeakSet<HTMLElement>();

function ease(value: number): number {
	const t = clamp(value, 0, 1);
	return t * t * (3 - 2 * t);
}

/** Break the advancing edge into ripples, settling exactly on each of the three rectangles, placed at `left` and `top`. */
function waterline(left: number, top: number, width: number, height: number, fill: number, spread: number): string {
	const vertical = 32 * Math.sin(Math.PI * fill);
	const horizontal = 48 * Math.sin(Math.PI * spread);
	const edge: string[] = [];
	for (let side = 0; side < 4; side++) {
		for (let i = 0; i <= 36; i++) {
			const t = i / 36;
			const wave = Math.sin(t * Math.PI) * (1 + 0.6 * Math.sin(17 * t + 7 * (fill + spread)) + 0.2 * Math.cos(39 * t));
			switch (side) {
				case 0: edge.push(`${left + width * t}px ${top + vertical * wave * 0.35}px`); break;
				case 1: edge.push(`${left + width - horizontal * wave}px ${top + height * t}px`); break;
				case 2: edge.push(`${left + width * (1 - t)}px ${top + height - vertical * wave}px`); break;
				case 3: edge.push(`${left + horizontal * wave}px ${top + height * (1 - t)}px`); break;
			}
		}
	}
	return `polygon(${edge.join(',')})`;
}

function shimmer(panel: HTMLElement, overlay: HTMLElement, store: DisposableStore): (elapsed: number) => void {
	const id = `unwrapped-mirage-${generateUuid()}`;
	const drift = DOM.$.SVG('feOffset', { in: 'noise', result: 'drift' });
	const distortion = DOM.$.SVG('feDisplacementMap', { in: 'SourceGraphic', in2: 'drift', xChannelSelector: 'R', yChannelSelector: 'G', scale: 0 });
	const filter = DOM.$.SVG('filter', { id },
		DOM.$.SVG('feTurbulence', { type: 'fractalNoise', baseFrequency: '0.004 0.085', numOctaves: 2, result: 'noise' }),
		drift, distortion);
	const svg = DOM.$.SVG('svg', { width: 0, height: 0 }, DOM.$.SVG('defs', {}, filter));
	overlay.appendChild(svg);
	const previous = panel.style.filter;
	panel.style.filter = `url("#${id}")`;
	const applied = panel.style.filter;
	store.add(toDisposable(() => {
		if (panel.style.filter === applied) {
			panel.style.filter = previous;
		}
		svg.remove();
	}));
	return elapsed => {
		drift.setAttribute('dy', String(-elapsed * 0.048));
		distortion.setAttribute('scale', String(36 * Math.sin(Math.PI * clamp(elapsed / 650, 0, 1))));
	};
}

/** Keeps the flood attached to its source until the command takes over the window. */
export class UnwrappedMirage extends Disposable {
	private readonly pending = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		button: HTMLButtonElement,
		logo: HTMLImageElement,
		commandId: string,
		@ICommandService commandService: ICommandService,
		@IThemeService private readonly themeService: IThemeService,
		@IAccessibilityService private readonly accessibilityService: IAccessibilityService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
	) {
		super();
		this._register(DOM.addDisposableListener(button, DOM.EventType.CLICK, event => {
			event.stopPropagation();
			this.run(button, logo, () => commandService.executeCommand<void>(commandId, { entrance: 'mirage' })).catch(onUnexpectedError);
		}));
		// Chat otherwise consumes Enter for Edit Request before the browser activates the button.
		this._register(DOM.addStandardDisposableListener(button, DOM.EventType.KEY_DOWN, event => {
			if (event.equals(KeyCode.Enter)) {
				event.preventDefault();
				event.stopPropagation();
				if (!event.browserEvent.repeat) {
					button.click();
				}
			}
		}));
	}

	private async run(button: HTMLButtonElement, logo: HTMLImageElement, open: () => Promise<void>): Promise<void> {
		const targetWindow = DOM.getWindow(button);
		const root = this.layoutService.getContainer(targetWindow);
		if (activeWindows.has(root)) {
			return;
		}
		activeWindows.add(root);
		const store = this.pending.value = new DisposableStore();
		store.add(toDisposable(() => activeWindows.delete(root)));
		store.add(DOM.addDisposableListener(targetWindow, 'pagehide', () => store.dispose()));
		store.add(DOM.addDisposableListener(targetWindow.document, 'visibilitychange', () => {
			if (targetWindow.document.hidden) {
				store.dispose();
			}
		}));
		store.add(DOM.addDisposableListener(targetWindow, 'keydown', event => {
			if (event.key === 'Escape') {
				store.dispose();
			}
		}, true));
		// A stalled editor resolver must never leave an input-blocking layer over the window.
		store.add(disposableTimeout(() => store.dispose(), 4000));
		const handoff = async () => {
			if (!store.isDisposed) {
				// Opening the editor may synchronously dispose the banner. The finally block now owns the overlay.
				this.pending.clearAndLeak();
				await open();
			}
		};
		try {
			const panel = button.closest<HTMLElement>('.part');
			if (!panel || !button.offsetWidth) {
				await handoff();
				return;
			}
			if (this.accessibilityService.isMotionReduced()) {
				const transition = targetWindow.document.startViewTransition?.(handoff);
				if (transition) {
					store.add(toDisposable(() => transition.skipTransition()));
					await transition.finished;
				} else {
					await handoff();
				}
				return;
			}
			const overlay = DOM.append(root, DOM.$('.unwrapped-mirage', { 'aria-hidden': 'true' }));
			store.add(toDisposable(() => overlay.remove()));
			await this.flood(button, logo, panel, overlay, store);
			await handoff();
			if (!store.isDisposed && overlay.isConnected) {
				const fade = overlay.animate([{ opacity: 1 }, { opacity: 0 }], { delay: 45, duration: 280, easing: 'ease-out', fill: 'both' });
				store.add(toDisposable(() => fade.cancel()));
				await fade.finished.catch(() => undefined);
			}
		} finally {
			store.dispose();
		}
	}

	private flood(button: HTMLButtonElement, logo: HTMLImageElement, panel: HTMLElement, overlay: HTMLElement, store: DisposableStore): Promise<void> {
		const targetWindow = DOM.getWindow(button);
		const origin = button.getBoundingClientRect();
		const badge = logo.getBoundingClientRect();
		const part = panel.getBoundingClientRect();
		const full = overlay.getBoundingClientRect();
		const motion = store.add(new DisposableStore());
		// The lake is laid out once for the whole window, the same lake the story opens on, and the flood reveals it.
		const water = store.add(new UnwrappedWater(this.themeService.getColorTheme(), () => this.accessibilityService.isMotionReduced(), 'window'));
		water.resize(full.width, full.height);
		const scene = DOM.append(overlay, DOM.$('.unwrapped-mirage-scene', {}, water.canvas));
		water.draw(targetWindow.performance.now());
		const mark = DOM.append(overlay, DOM.$('img.unwrapped-water-logo', { src: logo.src, alt: '' }));
		const haze = motion.add(new DisposableStore());
		const distort = shimmer(panel, overlay, haze);
		const done = new DeferredPromise<void>();
		motion.add(toDisposable(() => done.complete()));
		const frame = motion.add(new MutableDisposable());
		const start = targetWindow.performance.now();
		const tick = () => {
			if (!button.isConnected || !button.offsetWidth || targetWindow.document.hidden) {
				store.dispose();
				return;
			}
			if (this.accessibilityService.isMotionReduced()) {
				overlay.remove();
				motion.dispose();
				return;
			}
			const now = targetWindow.performance.now();
			const elapsed = now - start;
			const fill = ease((elapsed - 80) / 590);
			const spread = ease((elapsed - 670) / 520);
			const expansion = fill * 0.5 + spread * 0.5;
			const mix = (key: 'left' | 'top' | 'width' | 'height') => origin[key] + (part[key] - origin[key]) * fill + (full[key] - part[key]) * spread;
			const left = mix('left') - full.left;
			const top = mix('top') - full.top;
			const width = mix('width');
			const height = mix('height');
			if (elapsed < 650) {
				distort(elapsed);
			} else {
				haze.dispose();
			}
			scene.style.opacity = String(ease(elapsed / 200));
			scene.style.clipPath = waterline(left, top, width, height, fill, spread);
			mark.style.transform = `translate(${left + badge.left - origin.left}px, ${top + badge.top - origin.top}px) scale(${1 + expansion * 0.5})`;
			if (spread < 1) {
				frame.value = DOM.scheduleAtNextAnimationFrame(targetWindow, tick);
			} else {
				motion.dispose();
			}
		};
		tick();
		return done.p;
	}
}

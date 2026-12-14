/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/customizationCountWidget.css';
import * as DOM from '../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';

/** Rolls only changed customization-count digits, without delaying the accessible value. */
export class CustomizationCountWidget extends Disposable {
	private readonly value: HTMLElement;
	private readonly displayValue: HTMLElement;
	private readonly digits: HTMLElement;
	private readonly animations: Animation[] = [];
	private readonly countUpdate = this._register(new RunOnceScheduler(() => this.renderCount(true), 150));
	private count: number | undefined;
	private displayedCount: number | undefined;
	private visible = false;

	constructor(
		private readonly container: HTMLElement,
		@IAccessibilityService private readonly accessibilityService: IAccessibilityService,
	) {
		super();
		container.classList.add('customization-count');
		this.value = DOM.append(container, DOM.$('span.customization-count-value'));
		this.displayValue = DOM.append(container, DOM.$('span.customization-count-display', { 'aria-hidden': 'true' }));
		this.digits = DOM.append(container, DOM.$('span.customization-count-digits', { 'aria-hidden': 'true' }));
		this._register(toDisposable(() => this.stopAnimation()));
		const observer = new (DOM.getWindow(container).IntersectionObserver)(entries => {
			this.visible = entries[entries.length - 1].intersectionRatio > 0;
			if (!this.visible) {
				this.renderCount(false);
			}
		}, { threshold: Number.EPSILON });
		this._register(toDisposable(() => observer.disconnect()));
		observer.observe(container);
		this._register(DOM.addDisposableListener(container.ownerDocument, 'visibilitychange', () => {
			if (container.ownerDocument.hidden) {
				this.renderCount(false);
			}
		}));
		this._register(accessibilityService.onDidChangeReducedMotion(() => {
			if (accessibilityService.isMotionReduced()) {
				if (this.count === 0 && this.countUpdate.isScheduled()) {
					this.stopAnimation();
				} else {
					this.renderCount(false);
				}
			}
		}));
	}

	setCount(count: number, animate = true): void {
		if (animate && count === this.count) {
			return;
		}
		this.count = count;
		this.value.textContent = count > 0 ? String(count) : '';

		if (!animate || !this.displayedCount || !this.isVisible() || (count !== 0 && this.accessibilityService.isMotionReduced())) {
			this.renderCount(false);
		} else if (count === this.displayedCount) {
			this.countUpdate.cancel();
		} else {
			// Inventory sources can publish brief dips before their refresh converges.
			this.countUpdate.schedule();
		}
	}

	private isVisible(): boolean {
		return this.visible
			&& this.container.ownerDocument.visibilityState === 'visible' && this.container.getClientRects().length > 0;
	}

	private renderCount(animate: boolean): void {
		this.countUpdate.cancel();
		const count = this.count;
		const previous = this.displayedCount;
		const interrupted = this.animations.some(animation => animation.playState === 'running');
		this.displayedCount = count;
		this.stopAnimation();

		if (!animate || interrupted || !previous || !count || previous === count || !this.isVisible() || this.accessibilityService.isMotionReduced()) {
			return;
		}

		const oldValue = String(previous);
		const newValue = String(count);
		const width = Math.max(oldValue.length, newValue.length);
		const oldDigits = oldValue.padStart(width);
		const newDigits = newValue.padStart(width);
		const direction = count > previous ? 1 : -1;
		if (oldValue.length > newValue.length) {
			this.renderDisplayDigits(oldValue);
		}
		for (let index = 0; index < width; index++) {
			const digit = DOM.append(this.digits, DOM.$('span.customization-count-digit'));
			const rail = DOM.append(digit, DOM.$('span.customization-count-rail'));
			const oldDigit = oldDigits[index];
			const newDigit = newDigits[index];
			const [first, last] = direction > 0 ? [oldDigit, newDigit] : [newDigit, oldDigit];
			const cells = first === last ? [first] : first === ' ' || last === ' ' ? [first, last] : Array.from(
				{ length: (Number(last) - Number(first) + 10) % 10 + 1 },
				(_, step) => String((Number(first) + step) % 10),
			);
			for (const cell of cells) {
				DOM.append(rail, DOM.$('span', undefined, cell));
			}
			const steps = cells.length - 1;
			if (steps > 0) {
				const offset = `${-100 * steps / (steps + 1)}%`;
				const start = direction > 0 ? '0' : offset;
				const end = direction > 0 ? offset : '0';
				rail.style.transform = `translateY(${end})`;
				this.animations.push(rail.animate([
					{ transform: `translateY(${start})` },
					{ transform: `translateY(${end})` },
				], { duration: 360, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)', fill: 'both' }));
			}
		}
		if (this.animations.length > 0) {
			this.container.classList.add('rolling');
			this.animations[this.animations.length - 1].onfinish = () => this.stopAnimation();
		} else {
			DOM.clearNode(this.digits);
		}
	}

	private renderStaticValue(): void {
		this.renderDisplayDigits(this.displayedCount ? String(this.displayedCount) : '');
		this.container.classList.toggle('empty', !this.displayedCount);
	}

	private renderDisplayDigits(value: string): void {
		DOM.reset(this.displayValue, ...Array.from(value, digit => DOM.$('span.customization-count-digit', undefined, digit)));
	}

	private stopAnimation(): void {
		for (const animation of this.animations) {
			animation.onfinish = null;
			animation.cancel();
		}
		this.animations.length = 0;
		this.container.classList.remove('rolling');
		DOM.clearNode(this.digits);
		this.renderStaticValue();
	}
}

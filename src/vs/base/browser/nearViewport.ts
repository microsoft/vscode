/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, IDisposable, toDisposable } from '../common/lifecycle.js';
import { getWindow } from './dom.js';

/**
 * How far outside the window an element counts as near it. Scroll containers such as the chat
 * list clip what they scrolled away, so inside them an element is near once it is scrolled in.
 */
const NEAR_VIEWPORT_MARGIN = '1000px';

/**
 * The smallest share of an element that counts as some of it being shown. It is tiny, so that it
 * holds for an element that is far larger than what shows it, and large enough to remain more
 * than nothing at the precision that the browser keeps thresholds in.
 */
const SHOWN_THRESHOLD = 1e-30;

class NearViewportObserver {

	private readonly callbacks = new Map<Element, Set<() => void>>();
	private readonly observer: IntersectionObserver;

	constructor(intersectionObserverCtor: typeof IntersectionObserver) {
		this.observer = new intersectionObserverCtor(entries => {
			for (const entry of entries) {
				const callbacks = isShown(entry) ? this.callbacks.get(entry.target) : undefined;
				if (callbacks) {
					this.callbacks.delete(entry.target);
					this.observer.unobserve(entry.target);
					for (const callback of callbacks) {
						callback();
					}
				}
			}
		}, {
			rootMargin: NEAR_VIEWPORT_MARGIN,
			// The second threshold reports an element that goes from fully clipped to shown, see `isShown`
			threshold: [0, SHOWN_THRESHOLD],
		});
	}

	observe(element: Element, callback: () => void): IDisposable {
		let callbacks = this.callbacks.get(element);
		if (!callbacks) {
			callbacks = new Set();
			this.callbacks.set(element, callbacks);
			this.observer.observe(element);
		}
		// A wrapper, so that registering the same function twice calls it twice.
		const entry = () => callback();
		callbacks.add(entry);
		return toDisposable(() => {
			if (callbacks.delete(entry) && !callbacks.size && this.callbacks.get(element) === callbacks) {
				this.callbacks.delete(element);
				this.observer.unobserve(element);
			}
		});
	}
}

/**
 * An element also intersects when it only touches what is visible, as inside a section that is
 * collapsed to no height. Such an element has a size, but none of it is left unclipped.
 */
function isShown(entry: IntersectionObserverEntry): boolean {
	if (!entry.isIntersecting) {
		return false;
	}
	const { width, height } = entry.boundingClientRect;
	return entry.intersectionRatio > 0 || width === 0 || height === 0;
}

/** One observer per window and implementation, shared by the images of that window. */
const observers = new WeakMap<typeof IntersectionObserver, NearViewportObserver>();

/**
 * Calls `callback` once, when `element` first is rendered in or near the visible area of its
 * window. That is not the case while the element is detached, hidden, inside a collapsed
 * section, or scrolled away, so work for an image that nobody sees can wait until then.
 *
 * @param intersectionObserverCtor The observer to use, for tests. Defaults to the one of the
 * element's window. An element that is still detached counts as part of the main window, which
 * is fine: the observer follows it into the window that it is rendered in.
 * @returns A disposable that cancels a call that has not happened yet.
 */
export function runWhenNearViewport(element: Element, callback: () => void, intersectionObserverCtor: typeof IntersectionObserver | undefined = getWindow(element).IntersectionObserver): IDisposable {
	if (typeof intersectionObserverCtor !== 'function') {
		callback();
		return Disposable.None;
	}
	let observer = observers.get(intersectionObserverCtor);
	if (!observer) {
		observer = new NearViewportObserver(intersectionObserverCtor);
		observers.set(intersectionObserverCtor, observer);
	}
	return observer.observe(element, callback);
}

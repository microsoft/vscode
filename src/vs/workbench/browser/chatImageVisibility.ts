/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getWindow } from '../../base/browser/dom.js';
import { Disposable, IDisposable, toDisposable } from '../../base/common/lifecycle.js';

/**
 * How far outside the visible area an element counts as near it, so that its image is ready
 * by the time it scrolls into view.
 */
const NEAR_VIEWPORT_MARGIN = '1000px';

class NearViewportObserver {

	private readonly callbacks = new Map<Element, Set<() => void>>();
	private readonly observer: IntersectionObserver;

	constructor(intersectionObserverCtor: typeof IntersectionObserver) {
		this.observer = new intersectionObserverCtor(entries => {
			for (const entry of entries) {
				const callbacks = entry.isIntersecting ? this.callbacks.get(entry.target) : undefined;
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
			// The root margin does not reach into scroll containers such as the chat list, which clip what they scrolled away.
			scrollMargin: NEAR_VIEWPORT_MARGIN,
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

/** One observer per window and implementation, shared by the images of that window. */
const observers = new WeakMap<typeof IntersectionObserver, NearViewportObserver>();

/**
 * Calls `callback` once, when `element` first is rendered in or near the visible area of its
 * window. That is not the case while the element is detached, hidden, inside a collapsed
 * section, or scrolled far away, so work for an image that nobody sees can wait until then.
 *
 * @param intersectionObserverCtor The observer to use, for tests. Defaults to the one of the
 * element's window. An element that is still detached counts as part of the main window, which
 * is fine: the observer follows it into the window that it is rendered in.
 * @returns A disposable that cancels a call that has not happened yet.
 */
export function runWhenNearViewport(element: HTMLElement, callback: () => void, intersectionObserverCtor: typeof IntersectionObserver | undefined = getWindow(element).IntersectionObserver): IDisposable {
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

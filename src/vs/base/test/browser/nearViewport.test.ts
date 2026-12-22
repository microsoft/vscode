/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../browser/dom.js';
import { runWhenNearViewport } from '../../browser/nearViewport.js';
import { mainWindow } from '../../browser/window.js';
import { DeferredPromise, timeout } from '../../common/async.js';
import { toDisposable } from '../../common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../common/utils.js';

suite('runWhenNearViewport', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createObserver() {
		const observed = new Set<Element>();
		let notify: IntersectionObserverCallback = () => { };
		let options: IntersectionObserverInit | undefined;
		const ctor = class implements IntersectionObserver {
			readonly root = null;
			readonly rootMargin = '';
			readonly scrollMargin = '';
			readonly thresholds = [];
			constructor(callback: IntersectionObserverCallback, init?: IntersectionObserverInit) {
				notify = callback;
				options = init;
			}
			observe(target: Element) { observed.add(target); }
			unobserve(target: Element) { observed.delete(target); }
			disconnect() { observed.clear(); }
			takeRecords() { return []; }
		};
		return {
			ctor,
			observed,
			options: () => options,
			/** Reports a 10 x 10 element, or with `size: 0` one without a size, of which `intersectionRatio` is left unclipped. */
			report: (target: Element, isIntersecting: boolean, intersectionRatio = isIntersecting ? 1 : 0, size = 10) => notify([{ target, isIntersecting, intersectionRatio, boundingClientRect: new DOMRect(0, 0, size, size) } as IntersectionObserverEntry], undefined!),
		};
	}

	test('runs each callback once when its element comes near the viewport, unless it was disposed before', () => {
		const observer = createObserver();
		const [far, near, cancelled, collapsed, empty] = [$('div'), $('div'), $('div'), $('div'), $('div')];
		const calls: string[] = [];
		store.add(runWhenNearViewport(far, () => calls.push('far'), observer.ctor));
		store.add(runWhenNearViewport(collapsed, () => calls.push('collapsed'), observer.ctor));
		store.add(runWhenNearViewport(empty, () => calls.push('empty'), observer.ctor));
		store.add(runWhenNearViewport(near, () => calls.push('near'), observer.ctor));
		store.add(runWhenNearViewport(near, () => calls.push('near again'), observer.ctor));
		const cancel = runWhenNearViewport(cancelled, () => calls.push('cancelled'), observer.ctor);
		const observedAtFirst = observer.observed.size;

		observer.report(far, false);
		observer.report(near, false);
		// Inside a section without height, an element touches the visible area with nothing of it shown
		observer.report(collapsed, true, 0);
		observer.report(empty, false, 0, 0);
		const callsWhileAway = [...calls];
		observer.report(collapsed, true, 1);
		observer.report(empty, true, 0, 0);
		cancel.dispose();
		observer.report(cancelled, true);
		observer.report(near, true);
		observer.report(near, true);

		assert.deepStrictEqual({
			margins: observer.options(),
			observedAtFirst,
			callsWhileAway,
			calls,
			stillObserved: [...observer.observed].map(element => element === far ? 'far' : 'other'),
		}, {
			margins: { rootMargin: '1000px', threshold: [0, 1e-30] },
			observedAtFirst: 5,
			callsWhileAway: [],
			calls: ['collapsed', 'empty', 'near', 'near again'],
			stillObserved: ['far'],
		});
	});

	test('runs the callback for a large element of which a collapsed section shows only a sliver once it is expanded', async () => {
		const section = mainWindow.document.body.appendChild($('div'));
		store.add(toDisposable(() => section.remove()));
		section.style.cssText = 'height: 0; overflow: hidden;';
		const element = section.appendChild($('div'));
		element.style.height = '100000px';
		const shown = new DeferredPromise<void>();
		store.add(runWhenNearViewport(element, () => shown.complete()));

		await timeout(100);
		const shownWhileCollapsed = shown.isSettled;
		section.style.height = '100px';
		await shown.p;

		assert.strictEqual(shownWhileCollapsed, false);
	});

	test('runs the callback at once without an observer to wait for', () => {
		const calls: string[] = [];
		store.add(runWhenNearViewport($('div'), () => calls.push('ran'), null!));
		assert.deepStrictEqual(calls, ['ran']);
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../base/browser/dom.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { runWhenNearViewport } from '../../browser/chatImageVisibility.js';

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
			report: (target: Element, isIntersecting: boolean) => notify([{ target, isIntersecting } as IntersectionObserverEntry], undefined!),
		};
	}

	test('runs each callback once when its element comes near the viewport, unless it was disposed before', () => {
		const observer = createObserver();
		const [far, near, cancelled] = [$('div'), $('div'), $('div')];
		const calls: string[] = [];
		store.add(runWhenNearViewport(far, () => calls.push('far'), observer.ctor));
		store.add(runWhenNearViewport(near, () => calls.push('near'), observer.ctor));
		store.add(runWhenNearViewport(near, () => calls.push('near again'), observer.ctor));
		const cancel = runWhenNearViewport(cancelled, () => calls.push('cancelled'), observer.ctor);
		const observedAtFirst = observer.observed.size;

		observer.report(far, false);
		observer.report(near, false);
		const callsWhileAway = [...calls];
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
			margins: { rootMargin: '1000px', scrollMargin: '1000px' },
			observedAtFirst: 3,
			callsWhileAway: [],
			calls: ['near', 'near again'],
			stillObserved: ['far'],
		});
	});

	test('runs the callback at once without an observer to wait for', () => {
		const calls: string[] = [];
		store.add(runWhenNearViewport($('div'), () => calls.push('ran'), null!));
		assert.deepStrictEqual(calls, ['ran']);
	});
});

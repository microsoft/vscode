/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Orientation, Sash } from '../../../../browser/ui/sash/sash.js';
import { mainWindow } from '../../../../browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';

suite('Sash', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps leased and pre-existing classes until their owners release them', () => {
		const container = document.createElement('div');
		const sash = store.add(new Sash(container, { getVerticalSashLeft: () => 0 }, { orientation: Orientation.VERTICAL }));
		const firstLease = store.add(sash.addClass('leased'));
		const secondLease = store.add(sash.addClass('leased'));
		const preExistingClassLease = store.add(sash.addClass('vertical'));
		const sashElement = container.querySelector('.monaco-sash');
		const leasedClassStates = [sashElement?.classList.contains('leased')];

		firstLease.dispose();
		leasedClassStates.push(sashElement?.classList.contains('leased'));

		secondLease.dispose();
		leasedClassStates.push(sashElement?.classList.contains('leased'));

		preExistingClassLease.dispose();

		assert.deepStrictEqual({
			leasedClassStates,
			preExistingClassAfterRelease: sashElement?.classList.contains('vertical'),
		}, {
			leasedClassStates: [true, true, false],
			preExistingClassAfterRelease: true,
		});
	});

	test('disposing mid-drag releases the iframe shield (#231311)', () => {
		const container = mainWindow.document.body.appendChild(document.createElement('div'));
		const iframe = mainWindow.document.body.appendChild(document.createElement('iframe'));
		const sash = store.add(new Sash(container, { getVerticalSashLeft: () => 0 }, { orientation: Orientation.VERTICAL }));

		try {
			container.querySelector('.monaco-sash')!.dispatchEvent(new MouseEvent('mousedown', { clientX: 10, bubbles: true }));
			const shieldedDuringDrag = iframe.classList.contains('pointer-events-disabled');
			sash.dispose();

			assert.deepStrictEqual({ shieldedDuringDrag, shieldedAfterDispose: iframe.classList.contains('pointer-events-disabled') }, { shieldedDuringDrag: true, shieldedAfterDispose: false });
		} finally {
			iframe.remove();
			container.remove();
		}
	});

	test('disposing the dragged sash ends the drag of its linked sash (#231311)', () => {
		const container = mainWindow.document.body.appendChild(document.createElement('div'));
		const draggedSash = store.add(new Sash(container, { getVerticalSashLeft: () => 0 }, { orientation: Orientation.VERTICAL }));
		const linkedSash = store.add(new Sash(container, { getVerticalSashLeft: () => 0 }, { orientation: Orientation.VERTICAL }));
		draggedSash.linkedSash = linkedSash;
		linkedSash.linkedSash = draggedSash;

		const linkedSashEvents: string[] = [];
		store.add(linkedSash.onDidStart(() => linkedSashEvents.push('start')));
		store.add(linkedSash.onDidEnd(() => linkedSashEvents.push('end')));

		try {
			container.querySelector('.monaco-sash')!.dispatchEvent(new MouseEvent('mousedown', { clientX: 10, bubbles: true }));
			draggedSash.dispose();
			mainWindow.dispatchEvent(new MouseEvent('mouseup', { clientX: 20 }));

			assert.deepStrictEqual(linkedSashEvents, ['start', 'end']);
		} finally {
			container.remove();
		}
	});
});

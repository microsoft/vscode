/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IUnwrappedMotif, IUnwrappedMotifContext, unwrappedGhostMotif, unwrappedPaletteMotif, unwrappedProposedEditMotif } from '../../browser/unwrappedMotifs.js';

suite('VS Code Unwrapped motifs', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => sinon.restore());

	function context(reduced: boolean, value?: string) {
		const document = mainWindow.document;
		const root = document.createElement('div');
		const text = root.appendChild(document.createElement('div'));
		const heading = text.appendChild(document.createElement('h2'));
		heading.tabIndex = -1;
		const title = heading.appendChild(document.createElement('span'));
		let valueElement: HTMLElement | undefined;
		if (value !== undefined) {
			valueElement = text.appendChild(document.createElement('span'));
			valueElement.textContent = value;
		}
		const stage = root.appendChild(document.createElement('div'));
		const pageStore = store.add(new DisposableStore());
		const calls = { next: 0, announced: [] as string[] };
		const result: IUnwrappedMotifContext = {
			stage, text, title, value: valueElement, stats: [], reduced, store: pageStore,
			after: (ms, run) => {
				const handle = setTimeout(run, ms);
				pageStore.add(toDisposable(() => clearTimeout(handle)));
			},
			animate: () => { },
			announce: message => calls.announced.push(message),
			describe: () => { },
			next: () => calls.next++,
		};
		return { context: result, calls, root, stage, text, heading, value: valueElement };
	}

	function tab(motif: IUnwrappedMotif | void, ctrlKey = false): boolean {
		return !!motif?.onKeyDown?.(new StandardKeyboardEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', keyCode: 9, ctrlKey })));
	}

	test('Tab accepts an inline suggestion only while one is offered', () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const { context: motifContext, value } = context(false, '1,873');
		const motif = unwrappedGhostMotif({ year: 2026, today: 300, describe: count => String(count) })(motifContext);
		const states: (string | boolean)[] = [tab(motif)];
		clock.tick(600);
		states.push(value!.firstElementChild!.className, tab(motif, true), tab(motif), value!.firstElementChild!.className, tab(motif));
		assert.deepStrictEqual(states, [false, 'unwrapped-ghost-line shown', false, true, 'unwrapped-ghost-line shown accepted', false]);
	});

	test('the palette filters like the Command Palette and only runs a matching command', () => {
		const { context: motifContext, calls, stage } = context(true);
		unwrappedPaletteMotif({ state: 'ready', command: 'Help: Open VS Code Unwrapped', query: 'unwrap' })(motifContext);
		const input = stage.getElementsByTagName('input')[0];
		const row = stage.getElementsByTagName('button')[0];
		const typeAndRun = (query: string) => {
			input.value = query;
			input.dispatchEvent(new Event('input'));
			input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
			return { hidden: row.hidden, runs: calls.next };
		};
		assert.deepStrictEqual([typeAndRun('zzz'), typeAndRun('unwr')], [{ hidden: true, runs: 0 }, { hidden: false, runs: 1 }]);
	});

	test('Keep settles the proposed edit once and leaves focus on the page', () => {
		const { context: motifContext, calls, root, stage, text, heading } = context(true);
		mainWindow.document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));
		unwrappedProposedEditMotif({ removed: 'So... who were you this year?' })(motifContext);
		const keep = stage.getElementsByClassName('unwrapped-keep')[0] as HTMLElement;
		const before = text.className;
		keep.focus();
		keep.click();
		keep.click();
		assert.deepStrictEqual(
			{ before, after: text.className, announced: calls.announced, focusOnHeading: mainWindow.document.activeElement === heading },
			{ before: 'unwrapped-diff proposed', after: 'unwrapped-diff proposed kept', announced: ['Kept.'], focusOnHeading: true },
		);
	});
});

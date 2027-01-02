/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { ITerminalInstance } from '../../../../terminal/browser/terminal.js';
import { TerminalFindWidget } from '../../browser/terminalFindWidget.js';

suite('TerminalFindWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('reveal does not accumulate selection change listeners', async () => {
		const container = document.createElement('div');
		container.className = 'monaco-workbench';
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));

		const selectionChangeEmitter = store.add(new Emitter<void>());
		let activeSelectionListeners = 0;
		const onDidChangeSelection: Event<void> = (listener, thisArgs, disposables) => {
			activeSelectionListeners++;
			const subscription = selectionChangeEmitter.event(listener, thisArgs);
			const disposable = toDisposable(() => {
				activeSelectionListeners--;
				subscription.dispose();
			});
			if (Array.isArray(disposables)) {
				disposables.push(disposable);
			} else {
				disposables?.add(disposable);
			}
			return disposable;
		};
		let clearActiveSearchDecorationCalls = 0;
		const xterm = upcastPartial<NonNullable<ITerminalInstance['xterm']>>({
			onBeforeSearch: Event.None,
			onAfterSearch: Event.None,
			onDidChangeSelection,
			findPrevious: async () => true,
			findNext: async () => true,
			clearActiveSearchDecoration: () => {
				clearActiveSearchDecorationCalls++;
			},
			clearSearchDecorations: () => { },
		});
		const instance = upcastPartial<ITerminalInstance>({
			hasSelection: () => true,
			selection: 'needle',
			xterm,
			focus: () => { },
			getContribution: () => null,
		});

		const instantiationService = workbenchInstantiationService(undefined, store);
		const widget = store.add(instantiationService.createInstance(TerminalFindWidget, instance));
		container.appendChild(widget.getDomNode());

		widget.reveal();
		widget.reveal();
		widget.reveal();
		await timeout(0);

		const listenersAfterReveals = activeSelectionListeners;
		clearActiveSearchDecorationCalls = 0;
		selectionChangeEmitter.fire();

		assert.deepStrictEqual({
			listenersAfterReveals,
			clearActiveSearchDecorationCalls,
			listenersAfterSelectionChange: activeSelectionListeners,
		}, {
			listenersAfterReveals: 1,
			clearActiveSearchDecorationCalls: 1,
			listenersAfterSelectionChange: 0,
		});
	});
});

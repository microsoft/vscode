/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../../../base/browser/window.js';
import { toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { observableValue } from '../../../../../../../base/common/observable.js';
import { workbenchInstantiationService } from '../../../../../../test/browser/workbenchTestServices.js';
import { ChatContextUsageDetails, IChatContextUsageData } from '../../../../browser/widgetHosts/viewPane/chatContextUsageDetails.js';

suite('ChatContextUsageDetails', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function data(overrides: Partial<IChatContextUsageData> = {}): IChatContextUsageData {
		return {
			usedTokens: 50_000,
			completionTokens: 4_000,
			totalContextWindow: 100_000,
			percentage: 50,
			...overrides,
		};
	}

	function tokenText(details: ChatContextUsageDetails): string | null | undefined {
		return details.domNode.querySelector('.quota-value')?.textContent;
	}

	function createDetails(initial: IChatContextUsageData | undefined) {
		const instaService = workbenchInstantiationService(undefined, disposables);
		const observable = observableValue<IChatContextUsageData | undefined>('test', initial);
		const details = disposables.add(instaService.createInstance(ChatContextUsageDetails, undefined, observable));
		return { details, observable };
	}

	test('renders the initial data on construction', () => {
		const { details } = createDetails(data({ percentage: 42 }));
		assert.strictEqual(tokenText(details), '42%');
	});

	test('joins the usage bar to the output buffer only while it is visible', () => {
		const { details, observable } = createDetails(data());
		mainWindow.document.body.appendChild(details.domNode);
		disposables.add(toDisposable(() => details.domNode.remove()));
		const usage = details.domNode.querySelector('.quota-bit:not(.output-buffer)')!;
		const buffer = details.domNode.querySelector('.quota-bit.output-buffer')!;
		const appearance = () => ({
			rounded: mainWindow.getComputedStyle(usage).borderTopRightRadius !== '0px',
			visible: mainWindow.getComputedStyle(buffer).display !== 'none',
		});

		const initial = appearance();
		observable.set(data({ outputBufferPercentage: 20 }), undefined);
		const reserved = appearance();
		observable.set(data({ outputBufferPercentage: 0 }), undefined);

		assert.deepStrictEqual({ initial, reserved, cleared: appearance() }, {
			initial: { rounded: true, visible: false },
			reserved: { rounded: false, visible: true },
			cleared: { rounded: true, visible: false },
		});
	});

	test('groups session cost digits and refreshes the value in place', () => {
		const { details, observable } = createDetails(data({ sessionCost: 12268 }));
		const initialCost = details.domNode.querySelector('.session-cost-value')?.textContent;

		observable.set(data({ sessionCost: 12345.67 }), undefined);

		assert.deepStrictEqual({
			initialCost,
			updatedCost: details.domNode.querySelector('.session-cost-value')?.textContent,
			display: details.domNode.querySelector<HTMLElement>('.session-cost-section')?.style.display,
		}, {
			initialCost: '12,268 credits',
			updatedCost: '12,345.7 credits',
			display: '',
		});
	});

	test('re-renders in place when the observable changes (open-popover refresh)', () => {
		const { details, observable } = createDetails(data({ percentage: 80 }));
		assert.strictEqual(tokenText(details), '80%');

		// Simulate a mid-session change (e.g. after /compact) while the popover instance stays alive.
		observable.set(data({ percentage: 15 }), undefined);
		assert.strictEqual(tokenText(details), '15%');
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { GettingStartedPage } from '../../browser/gettingStarted.js';
import { GettingStartedAccessibleProvider } from '../../browser/gettingStartedAccessibleView.js';
import { IResolvedWalkthrough, IResolvedWalkthroughStep, parseDescription } from '../../browser/gettingStartedService.js';

suite('Getting started accessible view', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('step description includes link labels', () => {
		const step = upcastPartial<IResolvedWalkthroughStep>({
			id: 'step',
			title: 'Step title',
			description: parseDescription('Use [Chat](command:chat.open) to generate code.\n[Read the docs](https://example.com)'),
		});
		const walkthrough = upcastPartial<IResolvedWalkthrough>({
			id: 'walkthrough',
			title: 'Walkthrough title',
			description: 'Walkthrough description',
			steps: [step],
		});
		const provider = store.add(new GettingStartedAccessibleProvider(
			store.add(new MockContextKeyService()),
			upcastPartial<ICommandService>({}),
			upcastPartial<IOpenerService>({}),
			upcastPartial<GettingStartedPage>({}),
			walkthrough,
			step.id,
		));

		assert.strictEqual(provider.provideContent(), [
			'Title: Walkthrough title',
			'Description: Walkthrough description',
			'Step title',
			'Use Chat to generate code.',
			'Read the docs (https://example.com)',
		].join('\n'));
	});
});

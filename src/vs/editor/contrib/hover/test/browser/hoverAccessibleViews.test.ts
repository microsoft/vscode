/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ContentHoverController } from '../../browser/contentHoverController.js';
import { HoverAccessibilityHelpProvider } from '../../browser/hoverAccessibleViews.js';

suite('Hover accessible views', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('does not add another listener each time the provider is shown', () => {
		const onHoverContentsChanged = store.add(new Emitter<void>());
		const provider = store.add(new HoverAccessibilityHelpProvider(new class extends mock<ContentHoverController>() {
			override readonly onHoverContentsChanged = onHoverContentsChanged.event;
			override focusedHoverPartIndex() { return -1; }
		}));
		let changeCount = 0;
		store.add(provider.onDidChangeContent(() => changeCount++));

		// the accessible view disposes the result of onOpen before it shows the provider again
		for (let i = 0; i < 3; i++) {
			const listener = provider.onOpen();
			onHoverContentsChanged.fire();
			listener?.dispose();
		}
		assert.strictEqual(changeCount, 3);
	});
});

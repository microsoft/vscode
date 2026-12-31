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

	test('updates and keeps no listener when it is shown again', () => {
		const onHoverContentsChanged = store.add(new Emitter<void>());
		const provider = new HoverAccessibilityHelpProvider(new class extends mock<ContentHoverController>() {
			override readonly onHoverContentsChanged = onHoverContentsChanged.event;
			override focusedHoverPartIndex() { return -1; }
		});
		// the accessible view disposes the provider when it opens the help, and shows it again afterwards
		provider.dispose();
		provider.onOpen();
		let changeCount = 0;
		const listener = provider.onDidChangeContent(() => changeCount++);

		onHoverContentsChanged.fire();
		listener.dispose();

		assert.deepStrictEqual({ changeCount, hasListeners: onHoverContentsChanged.hasListeners() }, { changeCount: 1, hasListeners: false });
	});
});

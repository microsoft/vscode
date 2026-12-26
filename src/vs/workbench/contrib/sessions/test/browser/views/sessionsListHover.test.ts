/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestAccessibilityService } from '../../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { HoverWidget } from '../../../../../../platform/hover/browser/hoverWidget.js';
import { MockKeybindingService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IMarkdownRendererService } from '../../../../../../platform/markdown/browser/markdownRenderer.js';
import { withSessionsListHoverPresentation } from '../../../browser/views/sessionsListRenderers.js';

suite('Sessions list hover', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const side of ['left', 'right'] as const) {
		test(`lays out the summary beside a sessions list docked on the ${side}`, () => {
			const container = document.createElement('div');
			document.body.appendChild(container);
			store.add(toDisposable(() => container.remove()));
			const row = document.createElement('div');
			Object.assign(row.style, { position: 'fixed', [side]: '0', top: '100px', width: '240px', height: '24px' });
			container.appendChild(row);

			const content = document.createElement('div');
			content.style.width = '200px';
			content.textContent = 'Session details';
			const hover = store.add(new HoverWidget({
				...withSessionsListHoverPresentation(row, { content }),
				target: row,
			}, new MockKeybindingService(), new TestConfigurationService(), new class extends mock<IMarkdownRendererService>() { }, new TestAccessibilityService()));

			hover.render(container);
			const rowBounds = row.getBoundingClientRect();
			const hoverWidth = hover.domNode.getBoundingClientRect().width;
			assert.ok(hoverWidth >= 200);
			if (side === 'right') {
				assert.ok(hover.x >= 0 && hover.x + hoverWidth <= rowBounds.left);
			} else {
				assert.ok(hover.x >= rowBounds.right && hover.x + hoverWidth <= document.documentElement.clientWidth);
			}
		});
	}
});

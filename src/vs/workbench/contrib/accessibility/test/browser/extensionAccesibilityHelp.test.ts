/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { Extensions, IViewDescriptor, IViewsRegistry, ViewContainer } from '../../../../common/views.js';
import { ExtensionAccessibilityHelpDialogContribution } from '../../browser/extensionAccesibilityHelp.contribution.js';

suite('ExtensionAccessibilityHelpDialogContribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('registers the accessibility help of a view while the view is registered', () => {
		const viewsRegistry = Registry.as<IViewsRegistry>(Extensions.ViewsRegistry);
		const container = upcastPartial<ViewContainer>({ id: 'test.accessibilityHelpContainer' });
		const view = upcastPartial<IViewDescriptor>({ id: 'test.accessibilityHelpView', accessibilityHelpContent: new MarkdownString('help') });
		const getRegistrationCount = () => AccessibleViewRegistry.getImplementations().filter(implementation => implementation.name === view.id).length;
		store.add(new ExtensionAccessibilityHelpDialogContribution());
		store.add(toDisposable(() => viewsRegistry.deregisterViews([view], container)));

		viewsRegistry.registerViews([view], container);
		const registered = getRegistrationCount();
		viewsRegistry.deregisterViews([view], container);
		const deregistered = getRegistrationCount();
		viewsRegistry.registerViews([view], container);

		assert.deepStrictEqual([registered, deregistered, getRegistrationCount()], [1, 0, 1]);
	});
});

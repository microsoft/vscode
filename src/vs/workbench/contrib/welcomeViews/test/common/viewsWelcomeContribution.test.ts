/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ExtensionIdentifier, IExtensionDescription } from '../../../../../platform/extensions/common/extensions.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { Extensions, IViewsRegistry } from '../../../../common/views.js';
import { ExtensionMessageCollector, ExtensionPoint, IExtensionPointUser } from '../../../../services/extensions/common/extensionsRegistry.js';
import { ViewsWelcomeContribution } from '../../common/viewsWelcomeContribution.js';
import { ViewsWelcomeExtensionPoint } from '../../common/viewsWelcomeExtensionPoint.js';

suite('ViewsWelcomeContribution', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('removes the welcome contents of removed extensions', () => {
		const viewId = 'viewsWelcomeContribution.test';
		const extensionPoint = new ExtensionPoint<ViewsWelcomeExtensionPoint>('viewsWelcome', undefined);
		const contribution = store.add(new ViewsWelcomeContribution(extensionPoint));
		const createUser = (): IExtensionPointUser<ViewsWelcomeExtensionPoint> => ({
			description: new class extends mock<IExtensionDescription>() {
				override identifier = new ExtensionIdentifier('test.extension');
			},
			value: [{ view: viewId, contents: 'hello', when: '', group: '', enablement: '' }],
			collector: new class extends mock<ExtensionMessageCollector>() { }
		});
		const getState = () => ({
			registered: Registry.as<IViewsRegistry>(Extensions.ViewsRegistry).getViewWelcomeContent(viewId).length,
			retained: (contribution as unknown as { viewWelcomeContents: Map<unknown, unknown> }).viewWelcomeContents.size
		});

		const states = [];
		for (let i = 0; i < 3; i++) {
			extensionPoint.acceptUsers([createUser()]); // enable the extension
			states.push(getState());
			extensionPoint.acceptUsers([]); // disable the extension
			states.push(getState());
		}

		const enabled = { registered: 1, retained: 1 };
		const disabled = { registered: 0, retained: 0 };
		assert.deepStrictEqual(states, [enabled, disabled, enabled, disabled, enabled, disabled]);
	});
});

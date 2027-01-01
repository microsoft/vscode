/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { nullExtensionDescription } from '../../../../services/extensions/common/extensions.js';
import { ExtensionPoint, IExtensionPointUser } from '../../../../services/extensions/common/extensionsRegistry.js';
import { ViewsWelcomeContribution } from '../../common/viewsWelcomeContribution.js';
import { ViewsWelcomeExtensionPoint } from '../../common/viewsWelcomeExtensionPoint.js';

suite('ViewsWelcomeContribution', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('removes the welcome contents of a removed extension', () => {
		const extensionPoint = new ExtensionPoint<ViewsWelcomeExtensionPoint>('viewsWelcome', undefined);
		const contribution = store.add(new ViewsWelcomeContribution(extensionPoint));
		const { viewWelcomeContents } = contribution as unknown as { viewWelcomeContents: ReadonlyMap<unknown, unknown> };
		const user = upcastPartial<IExtensionPointUser<ViewsWelcomeExtensionPoint>>({
			description: nullExtensionDescription,
			value: [{ view: 'viewsWelcomeContribution.test', contents: 'hello', when: '', group: '', enablement: '' }]
		});

		extensionPoint.acceptUsers([user]);
		const enabled = viewWelcomeContents.size;
		extensionPoint.acceptUsers([]);

		assert.deepStrictEqual({ enabled, disabled: viewWelcomeContents.size }, { enabled: 1, disabled: 0 });
	});
});

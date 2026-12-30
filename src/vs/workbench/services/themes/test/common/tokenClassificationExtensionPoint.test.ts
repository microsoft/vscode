/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { getTokenClassificationRegistry } from '../../../../../platform/theme/common/tokenClassificationRegistry.js';
import { nullExtensionDescription } from '../../../extensions/common/extensions.js';
import { ExtensionPoint, ExtensionsRegistry, IExtensionPointUser } from '../../../extensions/common/extensionsRegistry.js';
import { TokenClassificationExtensionPoints } from '../../common/tokenClassificationExtensionPoint.js';

suite('TokenClassificationExtensionPoints', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('removes the token style defaults of an extension that is removed', () => {
		new TokenClassificationExtensionPoints();
		const extensionPoint = ExtensionsRegistry.getExtensionPoints().find(point => point.name === 'semanticTokenScopes') as ExtensionPoint<object[]>;
		const getSelectors = () => getTokenClassificationRegistry().getTokenStylingDefaultRules().map(rule => rule.selector.id);
		const defaultSelectors = getSelectors();
		// VS Code itself has a default for the first selector, it must stay
		assert.ok(defaultSelectors.includes('variable.readonly'));
		const user = upcastPartial<IExtensionPointUser<object[]>>({
			description: nullExtensionDescription,
			value: [{ scopes: { 'variable.readonly': ['test.a'] } }, { language: 'test', scopes: { 'property': ['test.b'] } }]
		});

		for (let i = 0; i < 2; i++) {
			extensionPoint.acceptUsers([user]);
			assert.deepStrictEqual(getSelectors(), [...defaultSelectors, 'variable.readonly', 'property:test']);

			extensionPoint.acceptUsers([]);
			assert.deepStrictEqual(getSelectors(), defaultSelectors);
		}
	});
});

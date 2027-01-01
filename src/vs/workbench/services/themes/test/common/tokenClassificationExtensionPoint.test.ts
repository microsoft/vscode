/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { getTokenClassificationRegistry } from '../../../../../platform/theme/common/tokenClassificationRegistry.js';
import { nullExtensionDescription } from '../../../extensions/common/extensions.js';
import { ExtensionsRegistry, IExtensionPointUser } from '../../../extensions/common/extensionsRegistry.js';
import { TokenClassificationExtensionPoints } from '../../common/tokenClassificationExtensionPoint.js';

suite('TokenClassificationExtensionPoints', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('removes the token style defaults of an extension that is removed', () => {
		new TokenClassificationExtensionPoints();
		const extensionPoint = ExtensionsRegistry.getExtensionPoints().find(point => point.name === 'semanticTokenScopes')!;
		const getSelectors = () => getTokenClassificationRegistry().getTokenStylingDefaultRules().map(rule => rule.selector.id);
		const before = getSelectors();

		extensionPoint.acceptUsers([upcastPartial<IExtensionPointUser<unknown>>({
			description: nullExtensionDescription,
			// VS Code itself has a default for the first selector, it must stay
			value: [{ scopes: { 'variable.readonly': ['test.a'] } }, { language: 'test', scopes: { 'property': ['test.b'] } }]
		})]);
		const added = getSelectors();
		extensionPoint.acceptUsers([]);

		assert.deepStrictEqual({ added, removed: getSelectors() }, { added: [...before, 'variable.readonly', 'property:test'], removed: before });
	});
});

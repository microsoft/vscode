/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ExtensionIdentifier, ExtensionIdentifierSet, IExtensionDescription, TargetPlatform } from '../../../../../platform/extensions/common/extensions.js';
import { ExtensionMessageCollector, ExtensionPoint, IExtensionPointUser } from '../../common/extensionsRegistry.js';

suite('ExtensionPoint', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('delivers an updated extension as removed, then added', () => {
		const a1 = user('a', '1.0.0', ['t1']);
		const a2 = user('a', '2.0.0', ['t1', 't2']);
		const c = user('c', '1.0.0', ['c']);

		const calls: string[] = [];
		const label = (users: readonly IExtensionPointUser<string[]>[]) => users.map(u => `${u.description.identifier.value}@${u.description.version}`).join(',');
		const extensionPoint = new ExtensionPoint<string[]>('test', undefined);
		extensionPoint.setHandler((extensions, delta) => calls.push(`all=[${label(extensions)}] added=[${label(delta.added)}] removed=[${label(delta.removed)}] updated=[${label(delta.updated)}]`));
		extensionPoint.acceptUsers([a1, user('b', '1.0.0', ['b'])]);
		extensionPoint.acceptUsers([user('b', '1.0.0', ['b']), a2, c], new ExtensionIdentifierSet(['a']));
		extensionPoint.acceptUsers([user('b', '1.0.0', ['b']), a2]);

		assert.deepStrictEqual(calls, [
			'all=[a@1.0.0,b@1.0.0] added=[a@1.0.0,b@1.0.0] removed=[] updated=[]',
			'all=[b@1.0.0,c@1.0.0] added=[c@1.0.0] removed=[a@1.0.0] updated=[a@2.0.0]',
			'all=[b@1.0.0,a@2.0.0,c@1.0.0] added=[a@2.0.0] removed=[] updated=[a@2.0.0]',
			'all=[b@1.0.0,a@2.0.0] added=[] removed=[c@1.0.0] updated=[]',
		]);
	});

	function user(id: string, version: string, value: string[]): IExtensionPointUser<string[]> {
		const description: IExtensionDescription = {
			name: id,
			publisher: 'test',
			version,
			engines: { vscode: '^1.0.0' },
			identifier: new ExtensionIdentifier(id),
			extensionLocation: URI.parse(`nothing://nowhere/${id}`),
			isBuiltin: false,
			isUnderDevelopment: false,
			isUserBuiltin: false,
			targetPlatform: TargetPlatform.UNDEFINED,
			extensionDependencies: [],
			enabledApiProposals: undefined,
			preRelease: false,
		};
		return { description, value, collector: new ExtensionMessageCollector(() => { }, description, 'test') };
	}
});

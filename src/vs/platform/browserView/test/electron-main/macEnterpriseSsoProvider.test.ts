/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { MacEnterpriseSsoProvider } from '../../electron-main/macEnterpriseSsoProvider.js';

suite('MacEnterpriseSsoProvider', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('continues without creating an authorization request when no extension can authorize', async () => {
		type Runtime = ConstructorParameters<typeof MacEnterpriseSsoProvider>[0];
		const calls: string[] = [];
		const runtime = upcastPartial<Runtime>({
			koffi: upcastPartial<Runtime['koffi']>({
				pointer: () => upcastPartial<ReturnType<Runtime['koffi']['pointer']>>({}),
				proto: () => upcastPartial<ReturnType<Runtime['koffi']['proto']>>({}),
				register: () => 6n,
			}),
			cls: () => 1n,
			bool: (_target, selector) => selector === 'isMainThread',
			withAutoreleasePool: callback => callback(),
			allocateClassPair: () => 2n,
			addMethod: () => true,
			sel: () => 3n,
			getProtocol: () => null,
			registerClassPair: () => { },
			string: () => 4n,
			object1: () => 5n,
			object: (_target, selector) => {
				calls.push(selector);
				throw new Error('Unexpected authorization request');
			},
		});
		const provider = store.add(new MacEnterpriseSsoProvider(runtime, new NullLogService()));
		assert.deepStrictEqual({
			outcome: await provider.acquire('https://login.microsoftonline.com/', CancellationToken.None),
			calls,
		}, {
			outcome: {
				result: { headers: {}, cookies: {}, rejected: [] },
				details: 'No macOS SSO extension can perform authorization for this URL',
			},
			calls: [],
		});
	});
});

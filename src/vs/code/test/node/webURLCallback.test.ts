/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';

suite('Web URL callback', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('rejects predictable request IDs without blocking opaque callback IDs', () => {
		const html = readFileSync(fileURLToPath(new URL('../../../../../src/vs/code/browser/workbench/callback.html', import.meta.url)), 'utf8');
		const script = /<script>\s*([\s\S]*?)<\/script>/.exec(html)?.[1];
		assert.ok(script);
		const runCallback = new Function('window', 'localStorage', script) as (
			callbackWindow: { location: { href: string } },
			callbackStorage: { setItem: (key: string, value: string) => void }
		) => void;

		const invokeCallback = (id: string) => {
			const writes: [string, string][] = [];
			let error: string | undefined;
			try {
				runCallback(
					{ location: { href: `http://127.0.0.1/callback?vscode-reqid=${id}&vscode-scheme=vscode-insiders&vscode-authority=test.ha-poc-ext&vscode-path=%2Fpwn&proof=HA` } },
					{ setItem: (key: string, value: string) => writes.push([key, value]) }
				);
			} catch (caught) {
				error = String(caught);
			}
			return { error, writes };
		};

		const id = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';
		assert.deepStrictEqual({
			forged: invokeCallback('1'),
			valid: invokeCallback(id)
		}, {
			forged: { error: 'Error: Invalid callback request id', writes: [] },
			valid: {
				error: undefined,
				writes: [[`vscode-web.url-callbacks[${id}]`, '{"scheme":"vscode-insiders","authority":"test.ha-poc-ext","path":"/pwn","query":"proof=HA"}']]
			}
		});
	});
});

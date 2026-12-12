/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import 'mocha';
import { ExtensionContext, extensions } from 'vscode';
import { delay } from '../utils';

suite('vscode API - ExtensionContext.withLock', () => {

	let extensionContext: ExtensionContext;
	suiteSetup(async () => {
		// Trigger extension activation and grab the context as some tests depend on it
		await extensions.getExtension('vscode.vscode-api-tests')?.activate();
		extensionContext = global.testExtensionContext;
	});

	test('resolves with the result of the task', async () => {
		const result = await extensionContext.withLock(async token => ({ value: 42, isCancellationRequested: token.isCancellationRequested }));

		assert.deepStrictEqual(result, { value: 42, isCancellationRequested: false });
	});

	test('rejects with the error of the task and releases the lock', async () => {
		const rejected = new Error('rejected');
		const thrown = new Error('thrown');

		const outcomes = await Promise.allSettled([
			extensionContext.withLock(async () => { throw rejected; }),
			extensionContext.withLock(() => { throw thrown; }),
			extensionContext.withLock(async () => 'runs after both failed'),
		]);

		assert.deepStrictEqual(outcomes, [
			{ status: 'rejected', reason: rejected },
			{ status: 'rejected', reason: thrown },
			{ status: 'fulfilled', value: 'runs after both failed' },
		]);
	});

	test('concurrent calls run one at a time, in the order they were made', async () => {
		const log: string[] = [];

		const results = await Promise.all(['first', 'second', 'third'].map(name => extensionContext.withLock(async () => {
			log.push(`${name} starts`);
			await delay(50);
			log.push(`${name} ends`);
			return name;
		})));

		assert.deepStrictEqual({ results, log }, {
			results: ['first', 'second', 'third'],
			log: [
				'first starts',
				'first ends',
				'second starts',
				'second ends',
				'third starts',
				'third ends',
			]
		});
	});
});

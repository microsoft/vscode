/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { asGitHubAccount, asShownAccount, IDefaultAccount } from '../../common/defaultAccount.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from './utils.js';

suite('asGitHubAccount', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function account(providerId: string): IDefaultAccount {
		return {
			authenticationProvider: { id: providerId, name: providerId, enterprise: false },
			accountName: 'alice',
			sessionId: 'session',
			enterprise: false,
		};
	}

	test('only GitHub accounts are returned', () => {
		assert.deepStrictEqual({
			none: asGitHubAccount(null),
			missing: asGitHubAccount(undefined),
			microsoft: asGitHubAccount(account('microsoft')),
			linked: asGitHubAccount({ ...account('microsoft'), linkedGitHubAccount: account('github') }),
			github: asGitHubAccount(account('github'))?.authenticationProvider.id,
			enterprise: asGitHubAccount(account('github-enterprise'))?.authenticationProvider.id,
		}, {
			none: undefined,
			missing: undefined,
			microsoft: undefined,
			linked: account('github'),
			github: 'github',
			enterprise: 'github-enterprise',
		});
	});

	test('a default account is shown as its GitHub account when it has one', () => {
		assert.deepStrictEqual({
			none: asShownAccount(null),
			github: asShownAccount(account('github')),
			enterprise: asShownAccount(account('github-enterprise')),
			microsoft: asShownAccount(account('microsoft')),
			linked: asShownAccount({ ...account('microsoft'), linkedGitHubAccount: account('github') }),
		}, {
			none: undefined,
			github: account('github'),
			enterprise: account('github-enterprise'),
			microsoft: account('microsoft'),
			linked: account('github'),
		});
	});
});

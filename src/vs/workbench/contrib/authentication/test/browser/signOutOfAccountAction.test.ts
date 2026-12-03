/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { IDefaultAccount, IGitHubDefaultAccount } from '../../../../../base/common/defaultAccount.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAuthenticationAccessService } from '../../../../services/authentication/browser/authenticationAccessService.js';
import { IAuthenticationUsageService } from '../../../../services/authentication/browser/authenticationUsageService.js';
import { AuthenticationSession, IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { signOutOfAccount } from '../../browser/actions/signOutOfAccountAction.js';

suite('signOutOfAccount', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const linkedGitHubAccount: IGitHubDefaultAccount = { authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false }, accountName: 'octocat', sessionId: 'g1', enterprise: false };
	const microsoftDefault: IDefaultAccount = { authenticationProvider: { id: 'microsoft', name: 'Microsoft', enterprise: false }, accountName: 'me@contoso.com', sessionId: 'm1', enterprise: false, linkedGitHubAccount };

	function session(id: string, label: string): AuthenticationSession {
		return { id, accessToken: 'token', account: { id: label, label }, scopes: [] };
	}

	function fixture(failRemovalOf?: string) {
		const events: string[] = [];
		const sessions = new Map<string, AuthenticationSession[]>([
			['github', [session('g1', 'octocat'), session('g2', 'other')]],
			['microsoft', [session('m1', 'me@contoso.com'), session('m2', 'other@contoso.com')]],
		]);
		const services = {
			authenticationService: upcastPartial<IAuthenticationService>({
				getSessions: async providerId => sessions.get(providerId) ?? [],
				removeSession: async (providerId, sessionId) => {
					events.push(`remove ${providerId} ${sessionId}`);
					await timeout(0);
					if (sessionId === failRemovalOf) {
						throw new Error('removal failed');
					}
					events.push(`removed ${providerId} ${sessionId}`);
				},
			}),
			authenticationUsageService: upcastPartial<IAuthenticationUsageService>({ removeAccountUsage: (providerId, accountName) => { events.push(`usage ${providerId} ${accountName}`); } }),
			authenticationAccessService: upcastPartial<IAuthenticationAccessService>({ removeAllowedExtensions: (providerId, accountName) => { events.push(`access ${providerId} ${accountName}`); } }),
		};
		return { events, services };
	}

	test('signing out of the Microsoft default account signs its linked GitHub account out first', async () => {
		const f = fixture();
		await signOutOfAccount(f.services, 'microsoft', 'me@contoso.com', microsoftDefault);
		assert.deepStrictEqual(f.events, [
			'remove github g1', 'removed github g1', 'usage github octocat', 'access github octocat',
			'remove microsoft m1', 'removed microsoft m1', 'usage microsoft me@contoso.com', 'access microsoft me@contoso.com',
		]);
	});

	test('signs out only the requested account when it is not a Microsoft default account with a link', async () => {
		const cases: [string, string, string, IDefaultAccount | null][] = [
			['a GitHub default account', 'github', 'octocat', { ...linkedGitHubAccount }],
			['a Microsoft default account without a link', 'microsoft', 'me@contoso.com', { ...microsoftDefault, linkedGitHubAccount: undefined }],
			['another account than the default', 'github', 'other', microsoftDefault],
			['another Microsoft account than the default', 'microsoft', 'other@contoso.com', microsoftDefault],
			['no default account', 'microsoft', 'me@contoso.com', null],
		];
		const results: Record<string, string[]> = {};
		for (const [name, providerId, accountLabel, defaultAccount] of cases) {
			const f = fixture();
			await signOutOfAccount(f.services, providerId, accountLabel, defaultAccount);
			results[name] = f.events;
		}
		assert.deepStrictEqual(results, {
			'a GitHub default account': ['remove github g1', 'removed github g1', 'usage github octocat', 'access github octocat'],
			'a Microsoft default account without a link': ['remove microsoft m1', 'removed microsoft m1', 'usage microsoft me@contoso.com', 'access microsoft me@contoso.com'],
			'another account than the default': ['remove github g2', 'removed github g2', 'usage github other', 'access github other'],
			'another Microsoft account than the default': ['remove microsoft m2', 'removed microsoft m2', 'usage microsoft other@contoso.com', 'access microsoft other@contoso.com'],
			'no default account': ['remove microsoft m1', 'removed microsoft m1', 'usage microsoft me@contoso.com', 'access microsoft me@contoso.com'],
		});
	});

	test('a linked GitHub account whose removal fails leaves the Microsoft account signed in', async () => {
		const f = fixture('g1');
		const failure = await signOutOfAccount(f.services, 'microsoft', 'me@contoso.com', microsoftDefault).then(() => 'no failure', (e: Error) => e.message);
		assert.deepStrictEqual({ failure, events: f.events }, { failure: 'removal failed', events: ['remove github g1'] });
	});
});

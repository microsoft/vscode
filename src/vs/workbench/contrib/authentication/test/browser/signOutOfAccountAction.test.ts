/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IDefaultAccount } from '../../../../../base/common/defaultAccount.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IAuthenticationAccessService } from '../../../../services/authentication/browser/authenticationAccessService.js';
import { IAuthenticationUsageService } from '../../../../services/authentication/browser/authenticationUsageService.js';
import { IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { SignOutOfAccountAction } from '../../browser/actions/signOutOfAccountAction.js';

suite('SignOutOfAccountAction', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const defaultAccount: IDefaultAccount = { authenticationProvider: { id: 'microsoft', name: 'Microsoft', enterprise: false }, accountName: 'alice', sessionId: 'microsoft-alice', enterprise: false };

	async function signOutOf(providerId: string, accountLabel: string): Promise<string[]> {
		const steps: string[] = [];
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAuthenticationService, {
			getSessions: async (id: string) => ['alice', 'bob'].map(label => ({ id: `${id}-${label}`, accessToken: 'token', account: { id: label, label }, scopes: [] })),
			removeSession: async (id: string, sessionId: string) => { steps.push(`remove ${id} ${sessionId}`); },
		});
		instantiationService.stub(IAuthenticationUsageService, { readAccountUsages: () => [], removeAccountUsage: (id: string, label: string) => { steps.push(`usage ${id} ${label}`); } });
		instantiationService.stub(IAuthenticationAccessService, { removeAllowedExtensions: (id: string, label: string) => { steps.push(`access ${id} ${label}`); } });
		instantiationService.stub(IDialogService, { confirm: async () => ({ confirmed: true }) });
		instantiationService.stub(IDefaultAccountService, { currentDefaultAccount: defaultAccount, signOut: async () => { steps.push('default account signed out'); } });
		await instantiationService.invokeFunction(accessor => new SignOutOfAccountAction().run(accessor, { providerId, accountLabel }));
		return steps;
	}

	test('the default account is signed out by the default account service, any other account by its own steps', async () => {
		assert.deepStrictEqual({
			defaultAccount: await signOutOf('microsoft', 'alice'),
			sameNameOfAnotherProvider: await signOutOf('github', 'alice'),
			anotherAccount: await signOutOf('microsoft', 'bob'),
		}, {
			defaultAccount: ['default account signed out'],
			sameNameOfAnotherProvider: ['remove github github-alice', 'usage github alice', 'access github alice'],
			anotherAccount: ['remove microsoft microsoft-bob', 'usage microsoft bob', 'access microsoft bob'],
		});
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import Severity from '../../../../../base/common/severity.js';
import { asGitHubAccount, IDefaultAccount } from '../../../../../base/common/defaultAccount.js';
import { localize } from '../../../../../nls.js';
import { Action2 } from '../../../../../platform/actions/common/actions.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IAuthenticationAccessService } from '../../../../services/authentication/browser/authenticationAccessService.js';
import { IAuthenticationUsageService } from '../../../../services/authentication/browser/authenticationUsageService.js';
import { IAuthenticationService } from '../../../../services/authentication/common/authentication.js';

interface ISignOutServices {
	readonly authenticationService: IAuthenticationService;
	readonly authenticationUsageService: IAuthenticationUsageService;
	readonly authenticationAccessService: IAuthenticationAccessService;
}

/**
 * Removes an account's sessions and clears its extension usage and access.
 * For the current Microsoft default account, its linked GitHub account is signed out first.
 */
export async function signOutOfAccount(services: ISignOutServices, providerId: string, accountLabel: string, defaultAccount: IDefaultAccount | null): Promise<void> {
	const isDefault = defaultAccount?.authenticationProvider.id === providerId && defaultAccount.accountName === accountLabel;
	const linked = isDefault ? asGitHubAccount(defaultAccount) : undefined;
	if (linked && linked.authenticationProvider.id !== providerId) {
		await removeAccount(services, linked.authenticationProvider.id, linked.accountName);
	}
	await removeAccount(services, providerId, accountLabel);
}

async function removeAccount({ authenticationService, authenticationUsageService, authenticationAccessService }: ISignOutServices, providerId: string, accountLabel: string): Promise<void> {
	const sessions = (await authenticationService.getSessions(providerId)).filter(session => session.account.label === accountLabel);
	await Promise.all(sessions.map(session => authenticationService.removeSession(providerId, session.id)));
	authenticationUsageService.removeAccountUsage(providerId, accountLabel);
	authenticationAccessService.removeAllowedExtensions(providerId, accountLabel);
}

export class SignOutOfAccountAction extends Action2 {
	constructor() {
		super({
			id: '_signOutOfAccount',
			title: localize('signOutOfAccount', "Sign out of account"),
			f1: false
		});
	}

	override async run(accessor: ServicesAccessor, { providerId, accountLabel }: { providerId: string; accountLabel: string }): Promise<void> {
		const services: ISignOutServices = {
			authenticationService: accessor.get(IAuthenticationService),
			authenticationUsageService: accessor.get(IAuthenticationUsageService),
			authenticationAccessService: accessor.get(IAuthenticationAccessService),
		};
		const defaultAccountService = accessor.get(IDefaultAccountService);
		const dialogService = accessor.get(IDialogService);

		if (!providerId || !accountLabel) {
			throw new Error('Invalid arguments. Expected: { providerId: string; accountLabel: string }');
		}

		const accountUsages = services.authenticationUsageService.readAccountUsages(providerId, accountLabel);

		const { confirmed } = await dialogService.confirm({
			type: Severity.Info,
			message: accountUsages.length
				? localize('signOutMessage', "The account '{0}' has been used by: \n\n{1}\n\n Sign out from these extensions?", accountLabel, accountUsages.map(usage => usage.extensionName).join('\n'))
				: localize('signOutMessageSimple', "Sign out of '{0}'?", accountLabel),
			primaryButton: localize({ key: 'signOut', comment: ['&& denotes a mnemonic'] }, "&&Sign Out")
		});

		if (confirmed) {
			await signOutOfAccount(services, providerId, accountLabel, defaultAccountService.currentDefaultAccount);
		}
	}
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IDefaultAccount } from '../../../../../base/common/defaultAccount.js';
import { FileAccess } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { AuthenticationSession, IAuthenticationService } from '../../../../../workbench/services/authentication/common/authentication.js';
import { ChatEntitlement } from '../../../../../workbench/services/chat/common/chatEntitlementService.js';
import { getAccountProfileImageUrl, getAccountTitleBarBadgeKey, getAccountTitleBarState, IAccountTitleBarStateContext, resolveAccountInfo, showsGitHubCopilotDetails } from '../../../../browser/accountTitleBarState.js';

suite('Sessions - Account Title Bar State', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function createState(overrides: Partial<IAccountTitleBarStateContext> = {}): IAccountTitleBarStateContext {
		return {
			isAccountLoading: false,
			accountName: 'lee@example.com',
			accountProviderLabel: 'GitHub',
			entitlement: ChatEntitlement.Pro,
			sentiment: {},
			quotas: {},
			...overrides,
		};
	}

	test('shows low token badge for Copilot Free users', () => {
		const state = getAccountTitleBarState(createState({
			entitlement: ChatEntitlement.Free,
			quotas: { chat: { percentRemaining: 10, unlimited: false } },
		}));

		assert.deepStrictEqual({
			source: state.source,
			label: state.label,
			badge: state.badge,
			dotBadge: state.dotBadge,
			kind: state.kind,
		}, {
			source: 'copilot',
			label: 'Tokens Remaining',
			badge: '10%',
			dotBadge: 'error',
			kind: 'warning',
		});

		assert.strictEqual(getAccountTitleBarBadgeKey(state), 'copilot:error:10%');
	});

	test('shows warning dot badge for low but non-critical tokens', () => {
		const state = getAccountTitleBarState(createState({
			entitlement: ChatEntitlement.Free,
			quotas: { chat: { percentRemaining: 20, unlimited: false } },
		}));

		assert.deepStrictEqual({
			source: state.source,
			label: state.label,
			badge: state.badge,
			dotBadge: state.dotBadge,
			kind: state.kind,
		}, {
			source: 'copilot',
			label: 'Tokens Remaining',
			badge: '20%',
			dotBadge: 'warning',
			kind: 'accent',
		});
	});

	test('shows quota reached warning when free quota is exhausted', () => {
		const state = getAccountTitleBarState(createState({
			entitlement: ChatEntitlement.Free,
			quotas: { completions: { percentRemaining: 0, unlimited: false } },
		}));

		assert.deepStrictEqual({
			source: state.source,
			label: state.label,
			dotBadge: state.dotBadge,
			kind: state.kind,
		}, {
			source: 'copilot',
			label: 'Quota Reached',
			dotBadge: 'error',
			kind: 'warning',
		});

		assert.strictEqual(getAccountTitleBarBadgeKey(state), 'copilot:error:');
	});

	test('falls back to signed-in account label when no higher-priority state exists', () => {
		const state = getAccountTitleBarState(createState());

		assert.deepStrictEqual({
			source: state.source,
			label: state.label,
			kind: state.kind,
			revealLabelOnHover: state.revealLabelOnHover,
		}, {
			source: 'account',
			label: 'lee@example.com',
			kind: 'default',
			revealLabelOnHover: true,
		});
	});

	test('reveals loading account label only on hover', () => {
		const state = getAccountTitleBarState(createState({
			isAccountLoading: true,
			accountName: undefined,
			accountProviderLabel: undefined,
			entitlement: ChatEntitlement.Unknown,
		}));

		assert.deepStrictEqual({
			source: state.source,
			label: state.label,
			kind: state.kind,
			revealLabelOnHover: state.revealLabelOnHover,
		}, {
			source: 'account',
			label: 'Loading Account...',
			kind: 'default',
			revealLabelOnHover: true,
		});
	});

	test('offers a calm sign-in when signed out', () => {
		const state = getAccountTitleBarState(createState({
			accountName: undefined,
			accountProviderLabel: undefined,
			entitlement: ChatEntitlement.Unknown,
		}));

		assert.deepStrictEqual({
			source: state.source,
			label: state.label,
			kind: state.kind,
		}, {
			source: 'copilot',
			label: 'Sign In',
			kind: 'default',
		});
	});

	test('returns a GitHub profile image URL for GitHub accounts', () => {
		assert.strictEqual(
			getAccountProfileImageUrl('github', 'mona lisa'),
			'https://github.com/mona%20lisa.png?size=64'
		);
	});

	test('prefers the account icon supplied by the authentication provider', () => {
		assert.strictEqual(
			getAccountProfileImageUrl('github', 'mona lisa', URI.parse('https://avatars.githubusercontent.com/u/1?v=4')),
			'https://avatars.githubusercontent.com/u/1?v=4'
		);
		assert.strictEqual(
			getAccountProfileImageUrl('github-enterprise', 'octocat', URI.parse('https://example.com/avatar.png')),
			'https://example.com/avatar.png'
		);
	});

	test('converts a provider supplied file icon into a browser safe URL', () => {
		const icon = URI.file('/home/octocat/avatar.png');

		assert.strictEqual(
			getAccountProfileImageUrl('github', 'octocat', icon),
			FileAccess.uriToBrowserUri(icon).toString(true)
		);
	});

	test('falls back to the codicon when no GitHub profile image URL is available', () => {
		assert.strictEqual(getAccountProfileImageUrl(undefined, 'octocat'), undefined);
		assert.strictEqual(getAccountProfileImageUrl('github-enterprise', 'octocat'), undefined);
		assert.strictEqual(getAccountProfileImageUrl('github', undefined), undefined);
	});

	test('resolves the default account icon by session id, not by label', async () => {
		const sessions: AuthenticationSession[] = [
			{ id: 'stale-session', accessToken: 'token', scopes: ['scope'], account: { id: 'account', label: 'octocat', icon: URI.parse('https://example.com/stale.png') } },
			{ id: 'default-session', accessToken: 'token', scopes: ['scope'], account: { id: 'account', label: 'octocat', icon: URI.parse('https://example.com/default.png') } },
		];
		const defaultAccountService = new class extends mock<IDefaultAccountService>() {
			override async getDefaultAccount(): Promise<IDefaultAccount> {
				return {
					authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false },
					accountName: 'octocat',
					sessionId: 'default-session',
					enterprise: false,
				};
			}
		};
		const authenticationService = new class extends mock<IAuthenticationService>() {
			override async getSessions(): Promise<ReadonlyArray<AuthenticationSession>> {
				return sessions;
			}
		};

		assert.deepStrictEqual(
			await resolveAccountInfo(defaultAccountService, authenticationService),
			{
				accountName: 'octocat',
				accountProviderId: 'github',
				accountProviderLabel: 'GitHub',
				accountIcon: URI.parse('https://example.com/default.png'),
			}
		);
	});

	test('resolves a Microsoft account with a linked GitHub account as that GitHub account', async () => {
		const picture = URI.parse('https://example.com/alex_contoso.png');
		const sessions: Record<string, AuthenticationSession[]> = {
			microsoft: [{ id: 'microsoft-session', accessToken: 'token', scopes: ['scope'], account: { id: 'microsoft-account', label: 'alex@contoso.com' } }],
			github: [
				{ id: 'other-session', accessToken: 'token', scopes: ['scope'], account: { id: 'other-account', label: 'sam_contoso', icon: URI.parse('https://example.com/sam_contoso.png') } },
				{ id: 'gh-session', accessToken: 'token', scopes: ['scope'], account: { id: 'github-account', label: 'alex_contoso', icon: picture } },
			],
		};
		const authenticationService = new class extends mock<IAuthenticationService>() {
			override async getSessions(providerId: string): Promise<ReadonlyArray<AuthenticationSession>> {
				return sessions[providerId];
			}
		};
		const microsoftAccount: IDefaultAccount = { authenticationProvider: { id: 'microsoft', name: 'Microsoft', enterprise: false }, accountName: 'alex@contoso.com', sessionId: 'microsoft-session', enterprise: false };
		const resolve = (defaultAccount: IDefaultAccount) => resolveAccountInfo(new class extends mock<IDefaultAccountService>() {
			override async getDefaultAccount(): Promise<IDefaultAccount> {
				return defaultAccount;
			}
		}, authenticationService);

		assert.deepStrictEqual({
			linked: await resolve({ ...microsoftAccount, linkedGitHubAccount: { authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false }, accountName: 'alex_contoso', sessionId: 'gh-session', enterprise: false } }),
			unlinked: await resolve(microsoftAccount),
		}, {
			linked: { accountName: 'alex_contoso', accountProviderId: 'github', accountProviderLabel: 'GitHub', accountIcon: picture },
			unlinked: { accountName: 'alex@contoso.com', accountProviderId: 'microsoft', accountProviderLabel: 'Microsoft', accountIcon: undefined },
		});
	});

	test('shows the GitHub Copilot details for GitHub accounts and while no default account is known, not for a Microsoft account', () => {
		const defaultAccount = (id: string): IDefaultAccount => ({ authenticationProvider: { id, name: id, enterprise: false }, accountName: 'octocat', sessionId: 'session', enterprise: false });

		assert.deepStrictEqual({
			github: showsGitHubCopilotDetails(defaultAccount('github')),
			enterprise: showsGitHubCopilotDetails(defaultAccount('github-enterprise')),
			noAccount: showsGitHubCopilotDetails(null),
			microsoft: showsGitHubCopilotDetails(defaultAccount('microsoft')),
		}, { github: true, enterprise: true, noAccount: true, microsoft: false });
	});
});

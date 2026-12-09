/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IDefaultAccount } from '../../../../base/common/defaultAccount.js';
import { AccountsActivityActionViewItem, AccountsPanels, GlobalCompositeBar, IAccountsPanel } from '../../../browser/parts/globalCompositeBar.js';
import { AuthenticationSession, AuthenticationSessionAccount } from '../../../services/authentication/common/authentication.js';
import { ActionBar } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { Action, IAction, Separator, toAction } from '../../../../base/common/actions.js';
import { IContextMenuDelegate } from '../../../../base/browser/contextmenu.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ACCOUNTS_ACTIVITY_ID, ACCOUNTS_SHARED_SIGN_IN_GROUP, GLOBAL_ACTIVITY_ID } from '../../../common/activity.js';

interface IGlobalCompositeBarTestHarness {
	globalActivityActionBar: ActionBar;
	accountAction: Action;
	accountsVisibilityPreference: boolean;
	_onDidChange: Emitter<void>;
	getHeight: typeof GlobalCompositeBar.prototype.getHeight;
	toggleAccountsActivity(): void;
}

const toggleAccountsActivity = Reflect.get(GlobalCompositeBar.prototype, 'toggleAccountsActivity') as (this: IGlobalCompositeBarTestHarness) => void;

suite('GlobalCompositeBar', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createGlobalBar(accountsVisible: boolean): IGlobalCompositeBarTestHarness {
		const globalActivityActionBar = store.add(new ActionBar(document.createElement('div')));
		const accountAction = store.add(new Action(ACCOUNTS_ACTIVITY_ID));
		if (accountsVisible) {
			globalActivityActionBar.push(accountAction);
		}
		globalActivityActionBar.push(store.add(new Action(GLOBAL_ACTIVITY_ID)));
		return {
			globalActivityActionBar,
			accountAction,
			accountsVisibilityPreference: accountsVisible,
			_onDidChange: store.add(new Emitter<void>()),
			getHeight: GlobalCompositeBar.prototype.getHeight,
			toggleAccountsActivity,
		};
	}

	test('counts only gaps between rendered actions', () => {
		const bar = createGlobalBar(true);
		const twoActions = bar.getHeight(36, 8);
		bar.globalActivityActionBar.pull(0);
		const oneAction = bar.getHeight(36, 8);
		bar.globalActivityActionBar.clear();
		const empty = bar.getHeight(36, 8);

		assert.deepStrictEqual({ twoActions, oneAction, empty }, { twoActions: 80, oneAction: 36, empty: 0 });
	});

	test('reports size changes when Accounts is toggled, without duplicating actions', () => {
		const bar = createGlobalBar(true);
		const heights = [bar.getHeight(36, 8)];
		store.add(bar._onDidChange.event(() => heights.push(bar.getHeight(36, 8))));

		bar.toggleAccountsActivity();
		bar.accountsVisibilityPreference = false;
		bar.toggleAccountsActivity();
		bar.toggleAccountsActivity();
		bar.accountsVisibilityPreference = true;
		bar.toggleAccountsActivity();
		bar.toggleAccountsActivity();

		assert.deepStrictEqual({ heights, actions: bar.globalActivityActionBar.length() }, { heights: [80, 36, 80], actions: 2 });
	});

	test('keeps a hidden Accounts action hidden when its preference is unchanged', () => {
		const bar = createGlobalBar(false);
		const heights: number[] = [];
		store.add(bar._onDidChange.event(() => heights.push(bar.getHeight(28, 0))));

		bar.toggleAccountsActivity();

		assert.deepStrictEqual({ heights, height: bar.getHeight(28, 0), actions: bar.globalActivityActionBar.length() }, { heights: [], height: 28, actions: 1 });
	});
});

interface IUpdateAvatarTestHarness {
	avatarImg: HTMLImageElement;
	label: HTMLElement;
	configurationService: { getValue(): boolean };
	groupedAccounts: Map<string, (AuthenticationSessionAccount & { canSignOut: boolean })[]>;
	defaultAccountService: { currentDefaultAccount: IDefaultAccount | null };
	getDefaultAccountAvatarIcon(): URI | undefined;
}

interface IAddOrUpdateAccountTestHarness {
	groupedAccounts: Map<string, (AuthenticationSessionAccount & { canSignOut: boolean })[]>;
	sessionFromEmbedder: { value: Promise<undefined> };
	authenticationService: { getSessions(): Promise<readonly AuthenticationSession[]> };
}

const updateAvatar = Reflect.get(AccountsActivityActionViewItem.prototype, 'updateAvatar') as (this: IUpdateAvatarTestHarness) => void;
const getDefaultAccountAvatarIcon = Reflect.get(AccountsActivityActionViewItem.prototype, 'getDefaultAccountAvatarIcon') as (this: IUpdateAvatarTestHarness) => URI | undefined;
const addOrUpdateAccount = Reflect.get(AccountsActivityActionViewItem.prototype, 'addOrUpdateAccount') as (this: IAddOrUpdateAccountTestHarness, providerId: string, account: AuthenticationSessionAccount) => Promise<void>;
const resolveMainMenuActions = Reflect.get(AccountsActivityActionViewItem.prototype, 'resolveMainMenuActions') as (this: object, menu: object, disposables: DisposableStore) => Promise<IAction[]>;

function createDefaultAccount(providerId: string, accountName: string): IDefaultAccount {
	return {
		authenticationProvider: { id: providerId, name: providerId, enterprise: false },
		accountName,
		sessionId: 'test-session',
		enterprise: false,
	};
}

function createHarness(groupedAccounts: Map<string, (AuthenticationSessionAccount & { canSignOut: boolean })[]>, currentDefaultAccount: IDefaultAccount | null): IUpdateAvatarTestHarness {
	return {
		avatarImg: document.createElement('img'),
		label: document.createElement('div'),
		configurationService: { getValue: () => true },
		groupedAccounts,
		defaultAccountService: { currentDefaultAccount },
		getDefaultAccountAvatarIcon,
	};
}

suite('AccountsActivityActionViewItem - updateAvatar', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const firstIcon = URI.parse('https://example.com/first.png');
	const defaultIcon = URI.parse('https://example.com/default.png');

	function createGroupedAccounts(): Map<string, (AuthenticationSessionAccount & { canSignOut: boolean })[]> {
		const groupedAccounts = new Map<string, (AuthenticationSessionAccount & { canSignOut: boolean })[]>();
		groupedAccounts.set('github', [{ id: 'first-id', label: 'first-account', icon: firstIcon, canSignOut: true }]);
		groupedAccounts.set('microsoft', [{ id: 'default-id', label: 'default-account', icon: defaultIcon, canSignOut: true }]);
		return groupedAccounts;
	}

	test('prefers the current default account avatar over the first account with an icon', () => {
		const harness = createHarness(createGroupedAccounts(), createDefaultAccount('microsoft', 'default-account'));

		updateAvatar.call(harness);

		assert.deepStrictEqual(
			{ src: harness.avatarImg.src, hasAvatarClass: harness.label.classList.contains('has-avatar') },
			{ src: defaultIcon.toString(true), hasAvatarClass: true }
		);
	});

	test('falls back to the first account with an icon when there is no default account', () => {
		const harness = createHarness(createGroupedAccounts(), null);

		updateAvatar.call(harness);

		assert.deepStrictEqual(
			{ src: harness.avatarImg.src, hasAvatarClass: harness.label.classList.contains('has-avatar') },
			{ src: firstIcon.toString(true), hasAvatarClass: true }
		);
	});

	test('falls back to the first account with an icon when the matching default account has no icon', () => {
		const groupedAccounts = createGroupedAccounts();
		groupedAccounts.set('microsoft', [{ id: 'default-id', label: 'default-account', icon: undefined, canSignOut: true }]);
		const harness = createHarness(groupedAccounts, createDefaultAccount('microsoft', 'default-account'));

		updateAvatar.call(harness);

		assert.deepStrictEqual(
			{ src: harness.avatarImg.src, hasAvatarClass: harness.label.classList.contains('has-avatar') },
			{ src: firstIcon.toString(true), hasAvatarClass: true }
		);
	});
});

suite('AccountsActivityActionViewItem - addOrUpdateAccount', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function createAddOrUpdateHarness(accounts: (AuthenticationSessionAccount & { canSignOut: boolean })[]): IAddOrUpdateAccountTestHarness {
		return {
			groupedAccounts: new Map([['github', accounts]]),
			sessionFromEmbedder: { value: Promise.resolve(undefined) },
			authenticationService: { getSessions: async () => [] },
		};
	}

	test('updates the icon of an existing account, including clearing a stale one', async () => {
		const harness = createAddOrUpdateHarness([{ id: 'account-id', label: 'account', icon: URI.parse('https://example.com/stale.png'), canSignOut: true }]);

		await addOrUpdateAccount.call(harness, 'github', { id: 'account-id', label: 'account', icon: URI.parse('https://example.com/fresh.png') });
		const updated = harness.groupedAccounts.get('github')?.[0].icon;

		await addOrUpdateAccount.call(harness, 'github', { id: 'account-id', label: 'account' });
		const cleared = harness.groupedAccounts.get('github')?.[0].icon;

		assert.deepStrictEqual(
			[updated, cleared],
			[URI.parse('https://example.com/fresh.png'), undefined]
		);
	});
});

suite('AccountsActivityActionViewItem - account tiers', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createHarness(initialized: boolean) {
		return {
			initialized,
			authenticationService: {
				getProviderIds: () => [],
				isDynamicAuthenticationProvider: () => false,
			},
			groupedAccounts: new Map(),
			problematicProviders: new Set(),
			codexAccountService: {
				_serviceBrand: undefined,
				agent: 'codex',
				account: { status: 'signedOut' },
				onDidChangeAccount: Event.None,
				signIn() { },
				signOut() { },
			},
			configurationService: {
				getValue: (key: string) => key === 'chat.disableAIFeatures' ? false : true,
			},
			addAccountsFromProvider: async () => { },
		};
	}

	test('delays ChatGPT without hiding other account commands while shared accounts resolve', async () => {
		const actionDisposables = disposables.add(new DisposableStore());
		const github = disposables.add(new Action('github', 'Sign in with GitHub'));
		const manage = disposables.add(new Action('manage', 'Manage Language Model Access'));
		const menu = { getActions: () => [[ACCOUNTS_SHARED_SIGN_IN_GROUP, [github]], ['z_manage', [manage]]] };
		const actions = await resolveMainMenuActions.call(createHarness(false), menu, actionDisposables);

		assert.deepStrictEqual(actions.map(action => action instanceof Separator ? 'separator' : action.label), [
			'Loading...',
			'separator',
			'Sign in with GitHub',
			'separator',
			'Manage Language Model Access',
		]);
	});

	test('places shared sign-in before ChatGPT and unrelated account commands', async () => {
		const actionDisposables = disposables.add(new DisposableStore());
		const github = disposables.add(new Action('github', 'Sign in with GitHub'));
		const manage = disposables.add(new Action('manage', 'Manage Language Model Access'));
		const menu = { getActions: () => [[ACCOUNTS_SHARED_SIGN_IN_GROUP, [github]], ['z_manage', [manage]]] };
		const actions = await resolveMainMenuActions.call(createHarness(true), menu, actionDisposables);

		assert.deepStrictEqual(actions.map(action => action instanceof Separator ? 'separator' : action.label), [
			'Sign in with GitHub',
			'separator',
			'Sign in to ChatGPT',
			'separator',
			'Manage Language Model Access',
		]);
	});
});

suite('AccountsActivityActionViewItem - Accounts panel', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const run = Reflect.get(AccountsActivityActionViewItem.prototype, 'run') as (this: object, fromKeyboard?: boolean) => Promise<void>;
	const updatePopup = Reflect.get(AccountsActivityActionViewItem.prototype, 'updatePopup') as (this: object) => void;

	test('opens a registered panel with the lines of the Accounts menu and whether Enter or Space opened it, and the menu otherwise', async () => {
		const menu: IAction[] = [toAction({ id: 'manage', label: 'Manage Language Model Access...', run: () => { } })];
		const container = document.createElement('div');
		const opened: { anchor: boolean; lines: string[]; fromKeyboard: boolean }[] = [];
		const menus: string[][] = [];
		const harness = {
			container,
			label: container,
			resolveMenu: async () => menu,
			contextMenuAlignmentOptions: () => undefined,
			contextMenuService: {
				showContextMenu: (delegate: IContextMenuDelegate) => {
					menus.push(delegate.getActions().map(action => action.label));
					delegate.onHide?.(false);
				},
			},
		};
		const panel: IAccountsPanel = {
			open: async (anchor, actions, fromKeyboard) => {
				opened.push({ anchor: anchor === container, lines: actions.map(action => action.label), fromKeyboard });
			},
		};

		const registration = AccountsPanels.register(panel);
		await run.call(harness, true);
		await run.call(harness, false);
		registration.dispose();
		await run.call(harness, false);

		assert.deepStrictEqual({ opened, menus }, {
			opened: [
				{ anchor: true, lines: ['Manage Language Model Access...'], fromKeyboard: true },
				{ anchor: true, lines: ['Manage Language Model Access...'], fromKeyboard: false },
			],
			menus: [['Manage Language Model Access...']],
		});
	});

	test('tells screen readers that the item opens a dialog while a panel shows in place of the menu', () => {
		const container = document.createElement('div');
		container.setAttribute('aria-haspopup', 'true');
		const harness = { container };

		const registration = store.add(AccountsPanels.register({ open: async () => { } }));
		updatePopup.call(harness);
		const withPanel = container.getAttribute('aria-haspopup');
		container.setAttribute('aria-expanded', 'false');
		registration.dispose();
		updatePopup.call(harness);

		assert.deepStrictEqual({ withPanel, withoutPanel: container.getAttribute('aria-haspopup'), expanded: container.getAttribute('aria-expanded') }, {
			withPanel: 'dialog',
			withoutPanel: 'true',
			expanded: null,
		});
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	ACTION_PLATFORM_DEFAULT_SERVER,
	ActionPlatformSignInModel,
	ActionPlatformSignInState,
	resolveSignInServer,
	shouldRememberDismissal,
	shouldShowWelcome,
} from '../../common/actionPlatformSignIn.js';

suite('ActionPlatform sign-in model', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createModel() {
		const model = store.add(new ActionPlatformSignInModel());
		const kinds: string[] = [];

		store.add(model.onDidChange(state => kinds.push(state.kind)));

		return { model, kinds };
	}

	test('walks the device flow to success', () => {
		const { model, kinds } = createModel();

		model.start();
		model.codeReceived('ABCD-1234', 'https://cloud.example.io/device');
		model.succeed('dev@example.io', 'Acme');

		assert.deepStrictEqual({ kinds, state: model.state }, {
			kinds: ['waitingForCode', 'awaitingApproval', 'success'],
			state: { kind: 'success', account: 'dev@example.io', organization: 'Acme' }
		});
	});

	test('fails, cancels, retries and ignores invalid transitions', () => {
		const { model, kinds } = createModel();

		model.codeReceived('X', 'u');
		model.succeed('a', undefined);
		model.start();
		const second = model.start();
		model.fail('boom');
		model.cancel();
		model.start();
		model.cancel();
		model.reset();

		assert.deepStrictEqual({ second, kinds, busy: model.isBusy }, {
			second: false,
			kinds: ['waitingForCode', 'error', 'waitingForCode', 'cancelled', 'idle'],
			busy: false
		});
	});

	test('does not restart after success', () => {
		const { model } = createModel();

		model.start();
		model.succeed('a', undefined);

		assert.deepStrictEqual([model.start(), model.state.kind], [false, 'success']);
	});

	test('welcome visibility and dismissal rules', () => {
		const busy: ActionPlatformSignInState = { kind: 'awaitingApproval', userCode: 'X', verificationUri: 'u' };

		assert.deepStrictEqual([
			shouldShowWelcome({ signedIn: false, dismissed: false, isWeb: false, explicit: false }),
			shouldShowWelcome({ signedIn: true, dismissed: false, isWeb: false, explicit: false }),
			shouldShowWelcome({ signedIn: false, dismissed: true, isWeb: false, explicit: false }),
			shouldShowWelcome({ signedIn: false, dismissed: false, isWeb: true, explicit: false }),
			shouldShowWelcome({ signedIn: true, dismissed: true, isWeb: true, explicit: true }),
			shouldRememberDismissal({ kind: 'idle' }),
			shouldRememberDismissal(busy),
		], [true, false, false, false, true, true, false]);
	});

	test('resolves the server to sign in to', () => {
		assert.deepStrictEqual([
			resolveSignInServer(undefined, undefined),
			resolveSignInServer('', 'https://self.example.io/'),
			resolveSignInServer(' https://typed.example.io ', 'https://self.example.io'),
			resolveSignInServer('not a url', undefined),
		], [ACTION_PLATFORM_DEFAULT_SERVER, 'https://self.example.io', 'https://typed.example.io', undefined]);
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { NullLogService } from '../../../../platform/log/common/log.js';
import { TestSecretStorageService } from '../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IBrowserWorkbenchEnvironmentService } from '../../../services/environment/browser/environmentService.js';
import { ExtensionHostExtensions } from '../../../services/extensions/common/extensions.js';
import { IExtHostContext } from '../../../services/extensions/common/extHostCustomers.js';
import { MainThreadSecretState } from '../../browser/mainThreadSecretState.js';

suite('MainThreadSecretState', function () {

	const OWN_EXTENSION = 'some-publisher.own-extension';
	const OTHER_EXTENSION = 'some-publisher.other-extension';

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createSecretState(): { secretState: MainThreadSecretState; storage: TestSecretStorageService; hostExtensions: ExtensionHostExtensions } {
		const storage = disposables.add(new TestSecretStorageService());
		// Version 0 is what an extension host starts with, before extensions are registered.
		const hostExtensions = new ExtensionHostExtensions(0, [], [new ExtensionIdentifier(OWN_EXTENSION)]);
		const extHostContext = new class extends mock<IExtHostContext>() {
			override containsExtension(extensionId: ExtensionIdentifier): boolean {
				return hostExtensions.containsExtension(extensionId);
			}
			override getProxy<T>(): T {
				return { $onDidChangePassword: () => Promise.resolve() } as T;
			}
		};
		const secretState = disposables.add(new MainThreadSecretState(
			extHostContext,
			storage,
			new NullLogService(),
			new class extends mock<IBrowserWorkbenchEnvironmentService>() { }
		));
		return { secretState, storage, hostExtensions };
	}

	function storageKey(extensionId: string, key: string): string {
		return JSON.stringify({ extensionId, key });
	}

	function refused(extensionId: string): string {
		return `Extension '${extensionId}' does not run in the calling extension host.`;
	}

	function resultOrError(call: Promise<unknown>): Promise<unknown> {
		return call.catch((error: Error) => error.message);
	}

	test('serves an extension that runs in the calling extension host', async () => {
		const { secretState } = createSecretState();

		await secretState.$setPassword(OWN_EXTENSION, 'token', 'own-token');
		const stored = {
			password: await secretState.$getPassword(OWN_EXTENSION, 'token'),
			keys: await secretState.$getKeys(OWN_EXTENSION)
		};
		await secretState.$deletePassword(OWN_EXTENSION, 'token');

		assert.deepStrictEqual({ stored, afterDelete: await secretState.$getPassword(OWN_EXTENSION, 'token') }, {
			stored: { password: 'own-token', keys: ['token'] },
			afterDelete: undefined
		});
	});

	test('refuses an extension that does not run in the calling extension host', async () => {
		const { secretState, storage } = createSecretState();
		await storage.set(storageKey(OTHER_EXTENSION, 'token'), 'other-token');

		assert.deepStrictEqual({
			get: await resultOrError(secretState.$getPassword(OTHER_EXTENSION, 'token')),
			set: await resultOrError(secretState.$setPassword(OTHER_EXTENSION, 'token', 'replaced')),
			delete: await resultOrError(secretState.$deletePassword(OTHER_EXTENSION, 'token')),
			keys: await resultOrError(secretState.$getKeys(OTHER_EXTENSION)),
			stored: await storage.get(storageKey(OTHER_EXTENSION, 'token'))
		}, {
			get: refused(OTHER_EXTENSION),
			set: refused(OTHER_EXTENSION),
			delete: refused(OTHER_EXTENSION),
			keys: refused(OTHER_EXTENSION),
			stored: 'other-token'
		});
	});

	test('ignores the case of the extension identifier', async () => {
		const { secretState, storage } = createSecretState();
		const own = OWN_EXTENSION.toUpperCase();
		const other = OTHER_EXTENSION.toUpperCase();
		await storage.set(storageKey(own, 'token'), 'own-token');
		await storage.set(storageKey(other, 'token'), 'other-token');

		assert.deepStrictEqual({
			own: await resultOrError(secretState.$getPassword(own, 'token')),
			other: await resultOrError(secretState.$getPassword(other, 'token'))
		}, {
			own: 'own-token',
			other: refused(other)
		});
	});

	test('answers calls made before extensions are registered', async () => {
		const { secretState, storage, hostExtensions } = createSecretState();
		await storage.set(storageKey(OWN_EXTENSION, 'token'), 'own-token');
		await storage.set(storageKey(OTHER_EXTENSION, 'token'), 'other-token');
		const getPasswords = async () => ({
			own: await resultOrError(secretState.$getPassword(OWN_EXTENSION, 'token')),
			other: await resultOrError(secretState.$getPassword(OTHER_EXTENSION, 'token'))
		});

		const beforeRegistration = await getPasswords();
		hostExtensions.set(1, [], [new ExtensionIdentifier(OWN_EXTENSION), new ExtensionIdentifier(OTHER_EXTENSION)]);

		assert.deepStrictEqual({ beforeRegistration, afterRegistration: await getPasswords() }, {
			beforeRegistration: { own: 'own-token', other: refused(OTHER_EXTENSION) },
			afterRegistration: { own: 'own-token', other: 'other-token' }
		});
	});
});

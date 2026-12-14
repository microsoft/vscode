/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { Disposable, EventEmitter, ExtensionContext, SecretStorage, SecretStorageChangeEvent, window } from 'vscode';
import { MicrosoftAuthenticationTelemetryReporter } from '../../common/telemetryReporter';
import { UriEventHandler } from '../../UriEventHandler';
import { MsalAuthProvider } from '../authProvider';
import * as cachedPublicClientApplication from '../cachedPublicClientApplication';
import { CachedPublicClientApplicationManager } from '../publicClientCache';

suite('MsalAuthProvider', () => {
	const subscriptions: Disposable[] = [];

	teardown(() => {
		Disposable.from(...subscriptions.splice(0)).dispose();
		sinon.restore();
	});

	if (process.platform === 'linux') {
		const lookupError = new Error('Client lookup failed');

		async function createProvider(keys: SecretStorage['keys']) {
			const changes = new EventEmitter<SecretStorageChangeEvent>();
			const logger = window.createOutputChannel('msal-session-test', { log: true });
			const uriHandler = new UriEventHandler();
			subscriptions.push(changes, logger, uriHandler);
			const store = sinon.stub().resolves();
			const secrets: SecretStorage = {
				onDidChange: changes.event,
				get: async () => undefined,
				store,
				delete: async () => { },
				keys
			};
			const globalState: ExtensionContext['globalState'] = {
				get: sinon.stub().returns(true),
				keys: () => [],
				update: async () => { },
				setKeysForSync: () => { }
			};
			const context = { subscriptions, secrets, globalState } as ExtensionContext;
			const telemetry = {} as MicrosoftAuthenticationTelemetryReporter;
			sinon.stub(cachedPublicClientApplication, 'getNativeBrokerOptions').returns(undefined);
			const getOrCreate = sinon.stub(CachedPublicClientApplicationManager.prototype, 'getOrCreate').rejects(lookupError);
			const provider = await MsalAuthProvider.create(context, telemetry, logger, uriHandler);
			return { provider, getOrCreate, store };
		}

		test('getSessions with empty storage and no broker does not create a client or write secrets', async () => {
			const { provider, getOrCreate, store } = await createProvider(async () => []);
			const sessions = await provider.getSessions(['User.Read']);

			assert.deepStrictEqual({ sessions, lookups: getOrCreate.callCount, writes: store.callCount }, { sessions: [], lookups: 0, writes: 0 });
		});

		test('getSessions keeps client lookup when storage contains keys', async () => {
			const { provider } = await createProvider(async () => ['stored-client']);
			await assert.rejects(provider.getSessions(['User.Read']), lookupError);
		});

		test('getSessions falls back to client lookup when secret keys cannot be listed', async () => {
			const { provider } = await createProvider(async () => { throw new Error('Key enumeration not supported'); });
			await assert.rejects(provider.getSessions(['User.Read']), lookupError);
		});
	}
});

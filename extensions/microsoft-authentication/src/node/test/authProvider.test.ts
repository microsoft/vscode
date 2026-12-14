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
import { CachedPublicClientApplicationManager } from '../publicClientCache';

suite('MsalAuthProvider', () => {
	teardown(() => sinon.restore());

	if (process.platform === 'linux') {
		test('getSessions falls back to client lookup when secret keys cannot be listed', async () => {
			const changes = new EventEmitter<SecretStorageChangeEvent>();
			const logger = window.createOutputChannel('msal-session-test', { log: true });
			const uriHandler = new UriEventHandler();
			const subscriptions: Disposable[] = [changes, logger, uriHandler];
			const secrets: SecretStorage = {
				onDidChange: changes.event,
				get: async () => undefined,
				store: async () => { },
				delete: async () => { },
				keys: async () => { throw new Error('Key enumeration not supported'); }
			};
			const globalState: ExtensionContext['globalState'] = {
				get: sinon.stub().returns(true),
				keys: () => [],
				update: async () => { },
				setKeysForSync: () => { }
			};
			const context = { subscriptions, secrets, globalState } as ExtensionContext;
			try {
				const telemetry = {} as MicrosoftAuthenticationTelemetryReporter;
				const lookupError = new Error('Client lookup failed');
				sinon.stub(CachedPublicClientApplicationManager.prototype, 'getOrCreate').rejects(lookupError);
				const provider = await MsalAuthProvider.create(context, telemetry, logger, uriHandler);

				await assert.rejects(provider.getSessions(['User.Read']), lookupError);
			} finally {
				Disposable.from(...subscriptions).dispose();
			}
		});
	}
});

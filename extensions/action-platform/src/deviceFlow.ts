/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as os from 'node:os';
import * as vscode from 'vscode';
import { delay } from './api/client';
import { ApiError } from './api/errors';
import { httpRequest } from './api/http';
import { DeviceCode, DeviceToken, TokenIssued } from './api/types';
import { TokenScope } from './config';

const CLIENT_ID = 'action-platform-cli';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const MAX_NETWORK_FAILURES = 5;

export async function signInWithDeviceFlow(server: string, scopes: readonly TokenScope[]): Promise<TokenIssued> {
	const start = await httpRequest<DeviceCode>(server, '/api/auth/device/code', {
		method: 'POST',
		body: { client_id: CLIENT_ID, scope: scopes.join(' ') }
	});
	let verify = start.verification_uri_complete || start.verification_uri || `${server}/device`;

	if (!/^https?:/.test(verify)) {
		verify = `${server}${verify.startsWith('/') ? '' : '/'}${verify}`;
	}

	await vscode.env.clipboard.writeText(start.user_code);
	await vscode.env.openExternal(vscode.Uri.parse(verify));

	return vscode.window.withProgress({
		location: vscode.ProgressLocation.Notification,
		title: vscode.l10n.t('Confirm code {0} in the browser (copied to clipboard)', start.user_code),
		cancellable: true
	}, async (_progress, token) => {
		const access = await pollForToken(server, start, token);

		return httpRequest<TokenIssued>(server, '/api/auth/tokens', {
			method: 'POST',
			accessToken: access.access_token,
			body: { name: `${vscode.env.appName} (${os.hostname()})`, scope: (access.scope || scopes.join(' ')).replace(/,/g, ' ') },
			token
		});
	});
}

async function pollForToken(server: string, start: DeviceCode, token: vscode.CancellationToken): Promise<DeviceToken> {
	let interval = Math.max(1, start.interval || 5);
	const expires = Date.now() + (start.expires_in || 600) * 1000;
	let failures = 0;

	while (Date.now() < expires) {
		await delay(interval * 1000, token);

		try {
			return await httpRequest<DeviceToken>(server, '/api/auth/device/token', {
				method: 'POST',
				body: { grant_type: DEVICE_GRANT, device_code: start.device_code, client_id: CLIENT_ID },
				token
			});
		} catch (err) {
			if (err instanceof vscode.CancellationError) {
				throw err;
			}

			if (!(err instanceof ApiError)) {
				failures++;

				if (failures > MAX_NETWORK_FAILURES) {
					throw err;
				}

				continue;
			}

			failures = 0;

			switch (err.code) {
				case 'authorization_pending':
					continue;
				case 'slow_down':
					interval += 5;
					continue;
				case 'access_denied':
					throw new Error(vscode.l10n.t('Sign-in was denied in the browser.'));
				case 'expired_token':
					throw new Error(vscode.l10n.t('The code expired before it was confirmed. Sign in again.'));
				default:
					throw err;
			}
		}
	}

	throw new Error(vscode.l10n.t('Sign-in timed out. Sign in again.'));
}

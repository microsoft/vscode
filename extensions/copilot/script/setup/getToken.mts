/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import open from 'open';

const REQUEST1_URL = 'https://github.com/login/device/code';
const REQUEST2_URL = 'https://github.com/login/oauth/access_token';

// this is the VS Code OAuth app that the GitHub Authentication extension also uses
const CLIENT_ID = '01ab8ac9400c4e429b23';

interface DeviceCodeResponse {
	device_code?: string;
	user_code?: string;
	verification_uri?: string;
	expires_in?: number;
	interval?: number;
	error?: string;
	error_description?: string;
}

interface AccessTokenResponse {
	access_token?: string;
	error?: string;
	error_description?: string;
	interval?: number;
}

const delay = (ms: number): Promise<void> =>
	new Promise(resolve => setTimeout(resolve, ms));

const keypress = async (): Promise<void> => {
	if (process.stdin.isTTY) {
		process.stdin.setRawMode(true);
	}
	process.stdin.resume();

	return new Promise<void>(resolve =>
		process.stdin.once('data', data => {
			if (process.stdin.isTTY) {
				process.stdin.setRawMode(false);
			}
			process.stdin.pause();

			const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
			if (bytes.length > 0 && bytes[0] === 3) {
				console.log('^C');
				process.exit(1);
			}
			resolve();
		})
	);
};

function writeEnvToken(filePath: string, key: string, value: string): void {
	const raw = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
	const eol = raw.includes('\r\n') ? '\r\n' : '\n';
	const lines = raw === '' ? [] : raw.split(/\r?\n/);

	if (lines.length > 0 && lines[lines.length - 1] === '') {
		lines.pop();
	}

	const prefix = `${key}=`;
	let replaced = false;
	const updatedLines: string[] = [];

	for (const line of lines) {
		if (line.trimStart().startsWith(prefix)) {
			if (!replaced) {
				updatedLines.push(`${prefix}${value}`);
				replaced = true;
			}
		} else {
			updatedLines.push(line);
		}
	}

	if (!replaced) {
		updatedLines.push(`${prefix}${value}`);
	}

	fs.writeFileSync(filePath, `${updatedLines.join(eol)}${eol}`, { mode: 0o600 });
}

async function main(): Promise<void> {
	const requestOptions: RequestInit = {
		method: 'POST',
		body: JSON.stringify({
			client_id: CLIENT_ID,
			// Needed for codesearch to access any private repos
			scope: 'repo',
		}),
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
		},
	};

	const request1 = await fetch(REQUEST1_URL, requestOptions);
	if (!request1.ok) {
		throw new Error(`Failed to request device code: HTTP ${request1.status} ${request1.statusText}`);
	}

	const response1 = (await request1.json()) as DeviceCodeResponse;
	if (response1.error) {
		throw new Error(`Failed to request device code (${response1.error}): ${response1.error_description ?? 'No details provided.'}`);
	}
	if (!response1.device_code || !response1.user_code || !response1.verification_uri || typeof response1.expires_in !== 'number' || response1.expires_in <= 0) {
		throw new Error(`Unexpected response from device code endpoint: ${JSON.stringify(response1)}`);
	}

	const expiresAt = Date.now() + response1.expires_in * 1000;
	let pollIntervalSeconds = typeof response1.interval === 'number' && response1.interval > 0 ? response1.interval : 5;

	console.log(`Copy this code: ${response1.user_code}`);
	console.log('Then press any key to launch the authorization page, paste the code in and approve the access.');
	console.log(`It will take up to ${pollIntervalSeconds} seconds after approval for the token to be retrieved.`);
	await keypress();

	console.log(`Attempting to open ${response1.verification_uri}, if it doesn't open please manually navigate to the link and paste the code.`);
	let timeoutId: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<void>(resolve => {
		timeoutId = setTimeout(resolve, 5000);
	});
	try {
		await Promise.race([
			open(response1.verification_uri).catch(() => undefined),
			timeout,
		]);
	} finally {
		if (timeoutId !== undefined) {
			clearTimeout(timeoutId);
		}
	}

	const tokenRequestOptions: RequestInit = {
		method: 'POST',
		body: JSON.stringify({
			client_id: CLIENT_ID,
			device_code: response1.device_code,
			grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
		}),
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
		},
	};

	let accessToken: string | undefined;
	while (Date.now() < expiresAt) {
		let response2: AccessTokenResponse | undefined;
		try {
			const request2 = await fetch(REQUEST2_URL, tokenRequestOptions);
			if (request2.ok) {
				response2 = (await request2.json()) as AccessTokenResponse;
			} else {
				console.warn(`Token polling returned HTTP ${request2.status}, retrying...`);
			}
		} catch (err) {
			console.warn(`Network error while polling for token, retrying... (${err instanceof Error ? err.message : String(err)})`);
		}

		if (response2?.access_token) {
			accessToken = response2.access_token;
			break;
		}

		if (response2?.error) {
			if (response2.error === 'slow_down') {
				pollIntervalSeconds = typeof response2.interval === 'number' && response2.interval > 0
					? response2.interval
					: pollIntervalSeconds + 5;
			} else if (response2.error !== 'authorization_pending') {
				console.error(`Authorization failed (${response2.error}): ${response2.error_description ?? 'No details provided.'}`);
				process.exit(1);
			}
		}

		const remainingMs = expiresAt - Date.now();
		if (remainingMs <= 0) {
			break;
		}
		await delay(Math.min(pollIntervalSeconds * 1000, remainingMs));
	}

	if (accessToken === undefined) {
		console.log('Timed out waiting for authorization');
		process.exit(1);
	}

	writeEnvToken('.env', 'GITHUB_OAUTH_TOKEN', accessToken);
	console.log('Wrote token to .env');
	process.exit(0);
}

if (!process.stdin.isTTY) {
	console.log('Not running in a TTY environment, skipping token generation.');
	process.exit(0);
}

main().catch(err => {
	console.error(err instanceof Error ? err.message : err);
	process.exit(1);
});

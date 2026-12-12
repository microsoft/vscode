/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { toErrorMessage } from '../../../base/common/errorMessage.js';
import { Event } from '../../../base/common/event.js';
import { isUtilityProcess, MessageEvent } from '../../../base/parts/sandbox/node/electronTypes.js';
import { isWindowsWebSsoRequest, WindowsWebSsoResponse } from '../common/browserWebSso.js';

if (!isUtilityProcess(process)) {
	throw new Error('browserWebSsoWindowsMain must run in a utility process');
}

const parentPort = process.parentPort;

function respond(message: WindowsWebSsoResponse): void {
	parentPort.postMessage(message);
}

const native = import('@vscode/browser-web-sso');

Event.fromNodeEventEmitter<MessageEvent>(parentPort, 'message')(async event => {
	const request = event.data;
	if (!isWindowsWebSsoRequest(request)) {
		respond({ type: 'error', message: 'Invalid web SSO request.' });
		return;
	}
	try {
		const started = performance.now();
		const result = await (await native).getProofOfPossessionCookies(request.url);
		respond({ type: 'result', id: request.id, ...result, durationMs: Math.round(performance.now() - started) });
	} catch (error) {
		respond({ type: 'error', id: request.id, message: toErrorMessage(error) });
	}
});

native.then(
	() => respond({ type: 'ready' }),
	error => respond({ type: 'error', message: `Unable to load the Windows web account API: ${toErrorMessage(error)}` }),
);

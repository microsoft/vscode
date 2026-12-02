/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import RFB, { type DesktopChannel } from '@novnc/novnc';

/** The caller supplies an already admitted binary channel, never a URL or credentials. */
export function watchDesktop(container: HTMLElement, channel: DesktopChannel, onConnected: () => void, onClosed: (error?: string) => void): () => void {
	if (!channel || typeof channel !== 'object') {
		throw new TypeError('An established desktop channel is required.');
	}
	const rfb = new RFB(container, channel, { shared: true });
	rfb.viewOnly = true;
	rfb.focusOnClick = false;
	rfb.scaleViewport = true;
	let error: string | undefined;
	const reject = (message: string) => {
		error = message;
		rfb.disconnect();
	};
	rfb.addEventListener('credentialsrequired', () => reject('The channel requires additional credentials.'));
	rfb.addEventListener('serververification', () => reject('The channel requires server verification.'));
	rfb.addEventListener('securityfailure', () => { error = 'Desktop access was denied.'; });
	rfb.addEventListener('connect', onConnected, { once: true });
	rfb.addEventListener('disconnect', event => onClosed(error ?? (event.detail.clean ? undefined : 'The desktop connection was lost.')), { once: true });
	return () => rfb.disconnect();
}

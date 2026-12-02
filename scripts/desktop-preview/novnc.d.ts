/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

declare module '@novnc/novnc' {
	export interface DesktopChannel {
		readonly protocol: string;
		readonly readyState: string | number;
		binaryType: string;
		send(bytes: Uint8Array): void;
		close(): void;
		onopen: (() => void) | null;
		onerror: ((event: Event) => void) | null;
		onmessage: ((message: { data: ArrayBuffer }) => void) | null;
		onclose: ((event: { code: number; wasClean: boolean }) => void) | null;
	}

	export default class RFB {
		constructor(container: HTMLElement, channel: DesktopChannel, options: { shared: boolean });
		viewOnly: boolean;
		focusOnClick: boolean;
		scaleViewport: boolean;
		addEventListener(type: 'credentialsrequired' | 'serververification' | 'securityfailure' | 'connect', listener: () => void, options?: AddEventListenerOptions): void;
		addEventListener(type: 'disconnect', listener: (event: CustomEvent<{ clean: boolean }>) => void, options?: AddEventListenerOptions): void;
		disconnect(): void;
	}
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { SampleDesktop } from './sampleDesktop.mts';
import { watchDesktop } from './watchDesktop.mts';

const screen = document.getElementById('screen')!;
const status = document.getElementById('status')!;
const description = document.getElementById('description')!;
const connection = document.querySelector<HTMLButtonElement>('#connection')!;
const advance = document.querySelector<HTMLButtonElement>('#advance')!;
let sample: SampleDesktop | undefined;
let disconnect: (() => void) | undefined;

function disconnected(error?: string) {
	status.textContent = error ?? 'Sample disconnected.';
	description.textContent = 'No desktop displayed.';
	connection.textContent = 'Connect Sample';
	connection.disabled = false;
	advance.disabled = true;
	disconnect = sample = undefined;
}

function connect() {
	status.textContent = 'Connecting to the local sample...';
	connection.disabled = true;
	sample = new SampleDesktop(frame => {
		description.textContent = `Local sample desktop: frame ${frame}.`;
	});
	try {
		disconnect = watchDesktop(screen, sample, () => {
			status.textContent = 'Connected to the local sample (read-only).';
			connection.textContent = 'Disconnect Sample';
			connection.disabled = advance.disabled = false;
		}, disconnected);
	} catch (error) {
		sample.close();
		disconnected(`Could not start the sample: ${error instanceof Error ? error.message : String(error)}`);
	}
}

connection.addEventListener('click', () => {
	if (disconnect) {
		connection.disabled = advance.disabled = true;
		disconnect();
	} else {
		connect();
	}
});
advance.addEventListener('click', () => sample?.advance());
window.addEventListener('pagehide', () => disconnect?.());
connect();

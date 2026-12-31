/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { parentPort } from 'worker_threads';
import { serializeNotebookToString } from './serializers';
import { hasKey, toSerializedError, type NotebookSerializerWorkerResponse } from './common';
import type { NotebookData } from 'vscode';


if (parentPort) {
	parentPort.on('message', ({ id, data }: { id: string; data: NotebookData }) => {
		if (parentPort) {
			let response: NotebookSerializerWorkerResponse;
			try {
				const json = serializeNotebookToString(data);
				response = { id, data: new TextEncoder().encode(json) };
			} catch (error) {
				response = { id, error: toSerializedError(error) };
			}
			const transfer = hasKey(response, { data: true }) ? [response.data.buffer] : [];
			parentPort.postMessage(response, transfer);
		}
	});
}

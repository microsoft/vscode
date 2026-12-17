/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { serializeNotebookToBytes } from './serializers';
import { hasKey, toSerializedError, type NotebookSerializerWorkerResponse } from './common';
import type { NotebookData } from 'vscode';

onmessage = (e) => {
	const data = e.data as { id: string; data: NotebookData };
	let response: NotebookSerializerWorkerResponse;
	try {
		const bytes = serializeNotebookToBytes(data.data);
		response = { id: data.id, data: bytes };
	} catch (error) {
		response = { id: data.id, error: toSerializedError(error) };
	}
	const transfer = hasKey(response, { data: true }) ? [response.data.buffer] : [];
	postMessage(response, { transfer });
};

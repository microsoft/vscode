/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { serializeNotebookToString } from './serializers';
import { hasKey, toSerializedError, type NotebookSerializerWorkerResponse } from './common';
import type { NotebookData } from 'vscode';

onmessage = (e) => {
	const data = e.data as { id: string; data: NotebookData };
	let response: NotebookSerializerWorkerResponse;
	try {
		const json = serializeNotebookToString(data.data);
		response = { id: data.id, data: new TextEncoder().encode(json) };
	} catch (error) {
		response = { id: data.id, error: toSerializedError(error) };
	}
	const transfer = hasKey(response, { data: true }) ? [response.data.buffer] : [];
	postMessage(response, { transfer });
};

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import type { NotebookSerializerWorkerResponse } from './common';
import { NotebookSerializerBase } from './notebookSerializer';
import { SerializationWorkerRequests } from './serializationWorkerRequests';

export class NotebookSerializer extends NotebookSerializerBase {
	protected override startWorker(): SerializationWorkerRequests {
		const entry = vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'browser', 'notebookSerializerWorker.js');
		const worker = new Worker(entry.toString());
		const requests = new SerializationWorkerRequests(worker);
		this.requests = requests;
		worker.onmessage = (e: MessageEvent<NotebookSerializerWorkerResponse>) => requests.handleResponse(e.data);
		// Web workers have no exit event and can stay alive after an uncaught error.
		worker.onerror = error => this.onWorkerFailed(requests, `failed: ${error.message}`);
		worker.onmessageerror = () => this.onWorkerFailed(requests, 'sent an unreadable message');
		return requests;
	}
}

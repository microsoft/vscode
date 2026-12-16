/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import type { NotebookSerializerWorkerResponse } from './common';
import { NotebookSerializerBase } from './notebookSerializer';
import { SerializationWorkerRequests } from './serializationWorkerRequests';

export class NotebookSerializer extends NotebookSerializerBase {
	constructor(context: vscode.ExtensionContext, private readonly workerCtor?: typeof import('node:worker_threads').Worker) {
		super(context);
	}

	protected override async startWorker(): Promise<SerializationWorkerRequests> {
		const Worker = this.workerCtor ?? (await import('node:worker_threads')).Worker;
		this.throwIfDisposed();
		if (this.requests) {
			return this.requests;
		}
		const outputDir = getOutputDir(this.context);
		const worker = new Worker(vscode.Uri.joinPath(this.context.extensionUri, outputDir, 'notebookSerializerWorker.js').fsPath);
		const requests = new SerializationWorkerRequests(worker);
		this.requests = requests;
		worker.on('exit', exitCode => this.onWorkerFailed(requests, `exited with code ${exitCode}`));
		worker.on('message', (response: NotebookSerializerWorkerResponse) => requests.handleResponse(response));
		worker.on('error', error => this.onWorkerFailed(requests, `failed (${error.name}): ${error.message}`));
		worker.on('messageerror', () => this.onWorkerFailed(requests, 'sent an unreadable message'));
		return requests;
	}
}

function getOutputDir(context: vscode.ExtensionContext): string {
	const main = context.extension.packageJSON.main as string;
	return main.indexOf('/dist/') !== -1 ? 'dist' : 'out';
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import type { NotebookSerializerWorkerResponse } from './common';
import { SerializationWorkerRequests } from './helper';
import { NotebookSerializerBase } from './notebookSerializer';

export class NotebookSerializer extends NotebookSerializerBase {
	private experimentalSave = vscode.workspace.getConfiguration('ipynb').get('experimental.serialization', true);
	private worker?: Worker;
	private readonly requests = new SerializationWorkerRequests<Worker>();

	constructor(context: vscode.ExtensionContext) {
		super(context);
		context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('ipynb.experimental.serialization')) {
				this.experimentalSave = vscode.workspace.getConfiguration('ipynb').get('experimental.serialization', true);
			}
		}));
	}

	override dispose() {
		this.requests.rejectAll(new Error('IPynb Notebook Serializer disposed'));
		try {
			void this.worker?.terminate();
		} catch {
			//
		}
		super.dispose();
	}

	public override async serializeNotebook(data: vscode.NotebookData, token: vscode.CancellationToken): Promise<Uint8Array> {
		if (this.disposed) {
			return new Uint8Array(0);
		}

		if (this.experimentalSave) {
			return this.serializeViaWorker(data, token);
		}

		return super.serializeNotebook(data, token);
	}

	private async startWorker() {
		if (this.disposed) {
			throw new Error('Serializer disposed');
		}
		if (this.worker) {
			return this.worker;
		}
		const entry = vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'browser', 'notebookSerializerWorker.js');
		const worker = new Worker(entry.toString());
		this.worker = worker;
		worker.onmessage = (e) => this.requests.handleResponse(e.data as NotebookSerializerWorkerResponse);
		// Web workers have no exit event and stay alive after an uncaught error, so treat
		// any worker error as fatal and fail the requests that were sent to it.
		worker.onerror = (err) => {
			if (!this.disposed) {
				console.error(`IPynb Notebook Serializer Worker errored unexpectedly`, err);
			}
			this.onWorkerFailed(worker, new Error(`IPynb Notebook Serializer Worker errored: ${err.message}`));
		};
		worker.onmessageerror = () => {
			this.onWorkerFailed(worker, new Error('IPynb Notebook Serializer Worker sent a message that could not be deserialized'));
		};
		return worker;
	}

	private onWorkerFailed(worker: Worker, error: unknown) {
		if (this.worker === worker) {
			this.worker = undefined;
		}
		worker.terminate();
		this.requests.rejectWorker(worker, error);
	}

	private async serializeViaWorker(data: vscode.NotebookData, token: vscode.CancellationToken): Promise<Uint8Array> {
		const worker = await this.startWorker();
		if (token.isCancellationRequested) {
			throw new vscode.CancellationError();
		}

		const { id, result } = this.requests.add(worker, token);
		try {
			worker.postMessage({ data, id });
		} catch (error) {
			this.requests.reject(id, error);
		}
		return result;
	}
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import type { NotebookSerializerWorkerResponse } from './common';
import { SerializationWorkerRequests } from './helper';
import { NotebookSerializerBase } from './notebookSerializer';

type NodeWorker = import('node:worker_threads').Worker;

export class NotebookSerializer extends NotebookSerializerBase {
	private experimentalSave = vscode.workspace.getConfiguration('ipynb').get('experimental.serialization', true);
	private worker?: NodeWorker;
	private readonly requests = new SerializationWorkerRequests<NodeWorker>();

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
		const { Worker } = await import('node:worker_threads');
		if (this.worker) {
			return this.worker;
		}
		const outputDir = getOutputDir(this.context);
		const worker = new Worker(vscode.Uri.joinPath(this.context.extensionUri, outputDir, 'notebookSerializerWorker.js').fsPath, {});
		this.worker = worker;
		worker.on('exit', (exitCode) => {
			if (!this.disposed) {
				console.error(`IPynb Notebook Serializer Worker exited unexpectedly`, exitCode);
			}
			this.onWorkerFailed(worker, new Error(`IPynb Notebook Serializer Worker exited with code ${exitCode}`));
		});
		worker.on('message', (response: NotebookSerializerWorkerResponse) => this.requests.handleResponse(response));
		worker.on('error', (err) => {
			if (!this.disposed) {
				console.error(`IPynb Notebook Serializer Worker errored unexpectedly`, err);
			}
			this.onWorkerFailed(worker, err);
		});
		return worker;
	}

	private onWorkerFailed(worker: NodeWorker, error: unknown) {
		if (this.worker === worker) {
			this.worker = undefined;
		}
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


function getOutputDir(context: vscode.ExtensionContext): string {
	const main = context.extension.packageJSON.main as string;
	return main.indexOf('/dist/') !== -1 ? 'dist' : 'out';
}

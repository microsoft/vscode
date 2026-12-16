/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { CellOutputMimeTypes } from '../constants';
import { NotebookSerializer } from '../notebookSerializer.node';
import { serializeNotebookToString } from '../serializers';

type NodeWorker = import('node:worker_threads').Worker;

// The Node.js worker is only used by the desktop and remote extension hosts.
(vscode.env.uiKind === vscode.UIKind.Web ? suite.skip : suite)('ipynb serializer worker', () => {
	let Worker: typeof import('node:worker_threads').Worker;
	let disposables: vscode.Disposable[] = [];
	let serializer: NotebookSerializer;

	suiteSetup(async () => {
		({ Worker } = await import('node:worker_threads'));
	});
	setup(() => {
		const extension = vscode.extensions.getExtension('vscode.ipynb')!;
		const context = { extension, extensionUri: extension.extensionUri, subscriptions: disposables } as Partial<vscode.ExtensionContext> as vscode.ExtensionContext;
		serializer = new NotebookSerializer(context);
		disposables.push(serializer);
	});
	teardown(() => {
		disposables.forEach(d => d.dispose());
		disposables = [];
		sinon.restore();
	});

	function createNotebook(...outputs: vscode.NotebookCellOutput[]): vscode.NotebookData {
		const cell = new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'print(1)', 'python');
		cell.outputs = outputs;
		return new vscode.NotebookData([cell]);
	}

	function serialize(data: vscode.NotebookData, token = new vscode.CancellationTokenSource().token): Promise<Uint8Array> {
		return serializer.serializeNotebook(data, token);
	}

	function expectedBytes(data: vscode.NotebookData): Uint8Array {
		return new TextEncoder().encode(serializeNotebookToString(data));
	}

	/**
	 * Drops the next request sent to a serializer worker, as if the worker never answered it.
	 * Resolves with the worker the request was sent to.
	 */
	function dropNextRequest(): Promise<NodeWorker> {
		return new Promise(resolve => {
			const stub = sinon.stub(Worker.prototype, 'postMessage').callsFake(function (this: NodeWorker) {
				stub.restore();
				resolve(this);
			});
		});
	}

	test('Rejects when serialization throws in the worker, and later requests still succeed', async () => {
		const invalidErrorOutput = new vscode.NotebookCellOutput([new vscode.NotebookCellOutputItem(new TextEncoder().encode('not json'), CellOutputMimeTypes.error)]);
		await assert.rejects(serialize(createNotebook(invalidErrorOutput)), { name: 'SyntaxError' });

		const valid = createNotebook();
		assert.deepStrictEqual(await serialize(valid), expectedBytes(valid));
	});

	test('Rejects pending requests when the worker exits, and later requests still succeed', async () => {
		const valid = createNotebook();
		const dropped = dropNextRequest();
		const pending = serialize(valid);
		await (await dropped).terminate();
		await assert.rejects(pending, /exited/);

		assert.deepStrictEqual(await serialize(valid), expectedBytes(valid));
	});

	test('Rejects canceled requests', async () => {
		const valid = createNotebook();
		const alreadyCanceled = new vscode.CancellationTokenSource();
		alreadyCanceled.cancel();
		await assert.rejects(serialize(valid, alreadyCanceled.token), vscode.CancellationError);

		const cts = new vscode.CancellationTokenSource();
		const dropped = dropNextRequest();
		const pending = serialize(valid, cts.token);
		await dropped;
		cts.cancel();
		await assert.rejects(pending, vscode.CancellationError);
	});
});

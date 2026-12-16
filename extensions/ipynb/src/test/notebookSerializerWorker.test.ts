/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as vscode from 'vscode';
import { CellOutputMimeTypes } from '../constants';
import { NotebookSerializer } from '../notebookSerializer.node';
import { SerializationWorkerRequests } from '../serializationWorkerRequests';
import { serializeNotebookToString } from '../serializers';

type NodeWorker = import('node:worker_threads').Worker;

// The Node.js worker is only used by the desktop and remote extension hosts.
(vscode.env.uiKind === vscode.UIKind.Web ? suite.skip : suite)('ipynb serializer worker', () => {
	let Worker: typeof import('node:worker_threads').Worker;
	let disposables: vscode.Disposable[] = [];
	let serializer: NotebookSerializer | undefined;
	let context: vscode.ExtensionContext;
	let token: vscode.CancellationToken;

	suiteSetup(async () => {
		({ Worker } = await import('node:worker_threads'));
	});
	setup(() => {
		const extension = vscode.extensions.getExtension('vscode.ipynb')!;
		context = { extension, extensionUri: extension.extensionUri, subscriptions: disposables } as vscode.ExtensionContext;
		serializer = undefined;
		token = createTokenSource().token;
	});
	teardown(() => {
		disposeSubscriptions();
		disposables = [];
	});

	function disposeSubscriptions(): void {
		disposables.splice(0).forEach(d => d.dispose());
	}

	function createTokenSource(): vscode.CancellationTokenSource {
		const source = new vscode.CancellationTokenSource();
		disposables.push(source);
		return source;
	}

	function createNotebook(...outputs: vscode.NotebookCellOutput[]): vscode.NotebookData {
		const cell = new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'print(1)', 'python');
		cell.outputs = outputs;
		return new vscode.NotebookData([cell]);
	}

	function serialize(data: vscode.NotebookData, cancellationToken = token): Promise<Uint8Array> {
		serializer ??= new NotebookSerializer(context);
		return serializer.serializeNotebook(data, cancellationToken);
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
			let dropped = false;
			serializer = new NotebookSerializer(context, class extends Worker {
				override postMessage(message: unknown): void {
					if (!dropped) {
						dropped = true;
						resolve(this);
					} else {
						super.postMessage(message);
					}
				}
			});
		});
	}

	test('Identifies the cell with invalid error output and saves after clearing its outputs', async () => {
		const invalidErrorOutput = new vscode.NotebookCellOutput([new vscode.NotebookCellOutputItem(new TextEncoder().encode('not json'), CellOutputMimeTypes.error)]);
		const notebook = createNotebook(invalidErrorOutput);
		notebook.cells.unshift(new vscode.NotebookCellData(vscode.NotebookCellKind.Markup, '# Heading', 'markdown'));
		const valid = createNotebook();
		const [, bytes] = await Promise.all([
			assert.rejects(serialize(notebook), { name: 'SyntaxError', message: /^Cell 2 .*Clear Cell Outputs.*save again\.$/ }),
			serialize(valid)
		]);
		assert.deepStrictEqual(bytes, expectedBytes(valid));

		notebook.cells[1].outputs = [];
		assert.deepStrictEqual(await serialize(notebook), expectedBytes(notebook));
	});

	test('Rejects pending requests when the worker exits, and later requests still succeed', async () => {
		const valid = createNotebook();
		const dropped = dropNextRequest();
		const advice = /Try saving again.*ipynb\.experimental\.serialization/;
		const pending = assert.rejects(serialize(valid), advice);
		const worker = await dropped;
		const queued = assert.rejects(serialize(valid), advice);
		await worker.terminate();
		await Promise.all([pending, queued]);

		assert.deepStrictEqual(await serialize(valid), expectedBytes(valid));
	});

	test('Rejects saves during startup and after extension disposal', async () => {
		const pending = serialize(createNotebook());
		disposeSubscriptions();
		await assert.rejects(pending, vscode.CancellationError);
		await assert.rejects(serialize(createNotebook()), vscode.CancellationError);
	});

	test('Disposing extension subscriptions rejects active and queued saves', async () => {
		const dropped = dropNextRequest();
		const pending = serialize(createNotebook());
		await dropped;
		const queued = serialize(createNotebook());
		await Promise.resolve();
		const starting = serialize(createNotebook());
		disposeSubscriptions();
		await Promise.all([pending, queued, starting].map(save => assert.rejects(save, vscode.CancellationError)));
	});

	test('Offers recovery when the worker cannot start', async () => {
		const failing = new NotebookSerializer(context, class extends Worker {
			constructor() {
				super('invalid-worker-path');
			}
		});
		await assert.rejects(failing.serializeNotebook(createNotebook(), token), /Try saving again.*ipynb\.experimental\.serialization/);
	});

	test('Rejects canceled requests', async () => {
		const valid = createNotebook();
		const alreadyCanceled = createTokenSource();
		alreadyCanceled.cancel();
		await assert.rejects(serialize(valid, alreadyCanceled.token), vscode.CancellationError);

		const cts = createTokenSource();
		const dropped = dropNextRequest();
		const pending = serialize(valid, cts.token);
		await dropped;
		cts.cancel();
		await assert.rejects(pending, vscode.CancellationError);
	});

	test('Skips superseded snapshots while the worker is busy and ignores a late reply', async () => {
		const sent: string[] = [];
		const requests = new SerializationWorkerRequests({
			postMessage: message => sent.push(message.id),
			terminate: () => { }
		});
		disposables.push(requests);
		const source = createTokenSource();
		const first = requests.serialize(createNotebook(), source.token);
		const queued = requests.serialize(createNotebook(), source.token);
		source.cancel();
		await Promise.all([first, queued].map(save => assert.rejects(save, vscode.CancellationError)));
		const latest = requests.serialize(createNotebook(), token);
		assert.strictEqual(sent.length, 1);
		requests.handleResponse({ id: sent[0], data: new Uint8Array([1]) });
		requests.handleResponse({ id: sent[1], data: new Uint8Array([2]) });
		assert.deepStrictEqual(await latest, new Uint8Array([2]));
	});
});

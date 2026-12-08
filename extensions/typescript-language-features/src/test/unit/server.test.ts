/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as fs from 'fs';
import 'mocha';
import * as path from 'path';
import * as stream from 'stream';
import { Logger } from '../../logging/logger';
import { TelemetryReporter } from '../../logging/telemetry';
import Tracer from '../../logging/tracer';
import { NodeRequestCanceller } from '../../tsServer/cancellation.electron';
import type * as Proto from '../../tsServer/protocol/protocol';
import { SingleTsServer, TsServerProcess } from '../../tsServer/server';
import { StderrTail } from '../../tsServer/serverProcess.electron';
import { ServerType } from '../../typescriptService';
import { nulToken } from '../../utils/cancellation';


const NoopTelemetryReporter = new class implements TelemetryReporter {
	logTelemetry(): void { /* noop */ }
	logTraceEvent(): void { /* noop */ }
	dispose(): void { /* noop */ }
};

class FakeServerProcess implements TsServerProcess {
	private readonly _out: stream.PassThrough;

	private readonly writeListeners = new Set<(data: Buffer) => void>();
	public stdout: stream.PassThrough;

	constructor() {
		this._out = new stream.PassThrough();
		this.stdout = this._out;
	}

	public write(data: Proto.Request) {
		const listeners = Array.from(this.writeListeners);
		this.writeListeners.clear();

		setImmediate(() => {
			for (const listener of listeners) {
				listener(Buffer.from(JSON.stringify(data), 'utf8'));
			}
			const body = Buffer.from(JSON.stringify({ 'seq': data.seq, 'type': 'response', 'command': data.command, 'request_seq': data.seq, 'success': true }), 'utf8');
			this._out.write(Buffer.from(`Content-Length: ${body.length}\r\n\r\n${body}`, 'utf8'));
		});
	}

	onData(_handler: any) { /* noop */ }
	onError(_handler: any) { /* noop */ }
	onExit(_handler: any) { /* noop */ }

	kill(): void { /* noop */ }

	public onWrite(): Promise<any> {
		return new Promise<string>((resolve) => {
			this.writeListeners.add((data) => {
				resolve(JSON.parse(data.toString()));
			});
		});
	}
}

suite.skip('Server', () => {
	const tracer = new Tracer(new Logger());

	test('should send requests with increasing sequence numbers', async () => {
		const process = new FakeServerProcess();
		const server = new SingleTsServer('semantic', ServerType.Semantic, process, undefined, new NodeRequestCanceller('semantic', tracer), undefined!, NoopTelemetryReporter, tracer);

		const onWrite1 = process.onWrite();
		server.executeImpl('geterr', {}, { isAsync: false, token: nulToken, expectsResult: true });
		assert.strictEqual((await onWrite1).seq, 0);

		const onWrite2 = process.onWrite();
		server.executeImpl('geterr', {}, { isAsync: false, token: nulToken, expectsResult: true });
		assert.strictEqual((await onWrite2).seq, 1);
	});
});

suite('NodeRequestCanceller', () => {
	test('creates cancellation markers without truncating existing files', () => {
		const canceller = new NodeRequestCanceller('semantic', new Tracer(new Logger()));
		const existing = canceller.cancellationPipeName + '0';
		const created = canceller.cancellationPipeName + '1';
		try {
			fs.writeFileSync(existing, 'content');

			canceller.tryCancelOngoingRequest(0);
			canceller.tryCancelOngoingRequest(1);

			assert.deepStrictEqual({
				existing: fs.readFileSync(existing, 'utf8'),
				created: fs.existsSync(created),
				tempDirMode: process.platform === 'win32' ? undefined : fs.statSync(path.dirname(existing)).mode & 0o777,
			}, {
				existing: 'content',
				created: true,
				tempDirMode: process.platform === 'win32' ? undefined : 0o700,
			});
		} finally {
			fs.rmSync(existing, { force: true });
			fs.rmSync(created, { force: true });
		}
	});
});

suite('TS Server stderr', () => {
	test('keeps the fatal error of a crash without its native stack frames', async () => {
		const stderr = new stream.PassThrough();
		const tail = new StderrTail(stderr);

		stderr.write('<--- Last few GCs --->\n\nFATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n----- Native stack trace -----\n\n 1: 0x10f5d7c30 node::OOMErrorHandler(char const*, v8::OOMDetails const&) [/Applications/Code.app/Electron Framework]\n');
		stderr.write(' 2: 00007FF7B7D5A3EF node::OOMErrorHandler+114207\r\n112: 0x181af4d7c start [/usr/lib/dyld]\n');
		await new Promise(resolve => setImmediate(resolve));

		assert.strictEqual(tail.read(), '<--- Last few GCs --->\n\nFATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n----- Native stack trace -----\n\n');
	});
});


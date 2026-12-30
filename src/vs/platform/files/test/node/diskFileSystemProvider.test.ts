/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { execFile, spawn } from 'child_process';
import { once } from 'events';
import { constants, promises } from 'fs';
import { tmpdir } from 'os';
import { promisify } from 'util';
import { spy, stub } from 'sinon';
import { Barrier, DeferredPromise, timeout } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { canceled, isCancellationError } from '../../../../base/common/errors.js';
import { FileAccess, Schemas } from '../../../../base/common/network.js';
import { join } from '../../../../base/common/path.js';
import { isLinux, isWindows } from '../../../../base/common/platform.js';
import { consumeStream, newWriteableStream, WriteableStream } from '../../../../base/common/stream.js';
import { URI, UriComponents } from '../../../../base/common/uri.js';
import { BufferReader, BufferWriter, ChannelClient, ChannelServer, deserialize, serialize } from '../../../../base/parts/ipc/common/ipc.js';
import { getRandomTestPath } from '../../../../base/test/node/testUtils.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { FileSystemProviderErrorCode, FileType, toFileSystemProviderErrorCode } from '../../common/files.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DefaultURITransformer, IURITransformer } from '../../../../base/common/uriIpc.js';
import { DiskFileSystemProviderClient, READ_FILE_STREAM_ACK_BATCH_SIZE } from '../../common/diskFileSystemProviderClient.js';
import { FileService } from '../../common/fileService.js';
import { AbstractDiskFileSystemProviderChannel } from '../../node/diskFileSystemProviderServer.js';
import { DiskFileSystemProvider } from '../../node/diskFileSystemProvider.js';
import { NullLogService } from '../../../log/common/log.js';

const execFileAsync = promisify(execFile);

class TestDiskFileSystemProviderChannel extends AbstractDiskFileSystemProviderChannel<string | undefined> {
	protected override getUriTransformer(): IURITransformer {
		return DefaultURITransformer;
	}
	protected override transformIncoming(_transformer: IURITransformer, resource: UriComponents): URI {
		return URI.revive(resource);
	}
	protected override createSessionFileWatcher(): never {
		throw new Error('Watching is not used by this test channel');
	}
}

suite('DiskFileSystemProvider', function () {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let provider: DiskFileSystemProvider;
	let testDir: string;

	setup(async () => {
		provider = store.add(new DiskFileSystemProvider(new NullLogService()));
		testDir = getRandomTestPath(tmpdir(), 'vsctests', 'diskfilesystemprovider');
		await promises.mkdir(testDir, { recursive: true });
	});

	teardown(async () => {
		await promises.rm(testDir, { recursive: true, force: true });
	});

	function readWithProvider(method: string, resource: URI, token = CancellationToken.None): Promise<Uint8Array | undefined> {
		return method === 'readFile' ?
			provider.readFile(resource, undefined, token) :
			consumeStream(provider.readFileStream(resource, {}, token), chunks => VSBuffer.concat(chunks.map(chunk => VSBuffer.wrap(chunk))).buffer);
	}

	function createIpcClient(beforeAck?: () => Promise<void>, server = store.add(new TestDiskFileSystemProviderChannel(provider, new NullLogService())), context?: string): DiskFileSystemProviderClient {
		return store.add(new DiskFileSystemProviderClient({
			call: async (command, args, token) => {
				if (command === 'ackReadFileStream') {
					await beforeAck?.();
				}
				return server.call(context, command, args, token);
			},
			// Events go through the same serialization as over real IPC
			listen: <T>(event: string, args?: unknown[]) => event !== 'readFileStream' ? Event.None : Event.map(server.listen<unknown>(context, event, args ?? []), payload => {
				const writer = new BufferWriter();
				serialize(writer, payload);
				return deserialize(new BufferReader(writer.buffer)) as T;
			}),
		}, { readFileStreamBackpressure: !!beforeAck }));
	}

	function createStalledClient() {
		const requests = store.add(new Emitter<VSBuffer>());
		const responses = store.add(new Emitter<VSBuffer>());
		const pending: VSBuffer[] = [];
		const server = store.add(new ChannelServer({ onMessage: requests.event, send: message => pending.push(message) }, 'renderer'));
		server.registerChannel('disk', store.add(new TestDiskFileSystemProviderChannel(provider, new NullLogService())));
		const channel = store.add(new ChannelClient({ onMessage: responses.event, send: message => requests.fire(message) })).getChannel('disk');
		const deliver = () => {
			while (pending.length) {
				pending.splice(0).forEach(message => responses.fire(message));
			}
		};
		deliver(); // Initialize IPC, then withhold delivery of file data, not just acknowledgements.
		const client = store.add(new DiskFileSystemProviderClient({
			call: (command, args, token) => channel.call(command, args, token),
			listen: (event, args) => event === 'fileChange' ? Event.None : channel.listen(event, args)
		}, { readFileStreamBackpressure: true }));
		const sources: WriteableStream<Uint8Array>[] = [];
		const read = stub(provider, 'readFileStream').callsFake(() => {
			const source = newWriteableStream<Uint8Array>(null, { highWaterMark: 0 });
			sources.push(source);
			return source;
		});
		const queuedChunks = () => pending.filter(message => {
			const reader = new BufferReader(message);
			deserialize(reader); // Header
			return deserialize(reader) instanceof VSBuffer;
		}).length;
		return { client, sources, read, deliver, queuedChunks };
	}

	test('readdir through IPC allows the exact limit and rejects larger folders without partial results', async () => {
		const client = createIpcClient();
		const folder = URI.file(testDir);
		await promises.writeFile(join(testDir, 'one'), '');
		assert.deepStrictEqual(await client.readdir(folder, 1), [['one', FileType.File]]);
		await promises.writeFile(join(testDir, 'two'), '');
		await assert.rejects(client.readdir(folder, 1), error => error instanceof Error && toFileSystemProviderErrorCode(error) === FileSystemProviderErrorCode.FileTooLarge);
		assert.strictEqual((await client.readdir(folder)).length, 2);
	});

	test('resolve stops at an oversized single-child descendant and keeps the folder', async () => {
		const service = store.add(new FileService(new NullLogService()));
		store.add(service.registerProvider(Schemas.file, createIpcClient()));
		const folder = join(testDir, 'folder');
		await promises.mkdir(folder);
		await promises.writeFile(join(folder, 'one'), '');
		await promises.writeFile(join(folder, 'two'), '');

		const stat = await service.resolve(URI.file(testDir), { maxChildren: 1, resolveSingleChildDescendants: true });
		assert.deepStrictEqual(stat.children?.map(child => [child.name, child.children, child.childrenLimitExceeded]), [['folder', undefined, true]]);
	});

	test('readFile reads regular files', async () => {
		const filePath = join(testDir, 'file.txt');
		await promises.writeFile(filePath, 'contents');

		assert.strictEqual(Buffer.from(await provider.readFile(URI.file(filePath))).toString(), 'contents');
	});

	test('realpath reports missing paths as a filesystem error', async () => {
		await assert.rejects(
			provider.realpath(URI.file(join(testDir, 'removed-checkout'))),
			error => error instanceof Error && toFileSystemProviderErrorCode(error) === FileSystemProviderErrorCode.FileNotFound
		);
	});

	(isLinux ? test : test.skip)('realpath returns the unresolved path of a readable link it cannot resolve, unless strict', async () => {
		// A link to the descriptor of an open, deleted file cannot be resolved, but reading it succeeds.
		const deletedPath = join(testDir, 'deleted.txt');
		await promises.writeFile(deletedPath, 'contents');
		const handle = await promises.open(deletedPath, 'r');
		try {
			await promises.unlink(deletedPath);
			const link = URI.file(join(testDir, 'fd-link.txt'));
			await promises.symlink(`/proc/self/fd/${handle.fd}`, link.fsPath);

			assert.deepStrictEqual({
				realpath: await provider.realpath(link),
				strictRealpath: await provider.realpath(link, { strict: true }).catch(error => toFileSystemProviderErrorCode(error)),
				isSymbolicLink: ((await provider.stat(link)).type & FileType.SymbolicLink) !== 0,
				contents: Buffer.from(await provider.readFile(link)).toString(),
			}, {
				realpath: link.fsPath,
				strictRealpath: FileSystemProviderErrorCode.FileNotFound,
				isSymbolicLink: true,
				contents: 'contents',
			});
		} finally {
			await handle.close();
		}
	});

	test('atomic rename is forwarded through the disk provider channel', async () => {
		const server = store.add(new TestDiskFileSystemProviderChannel(provider, new NullLogService()));
		const commands: string[] = [];
		const client = store.add(new DiskFileSystemProviderClient({
			call: (command, args) => {
				commands.push(command);
				return server.call(undefined, command, args);
			},
			listen: () => Event.None,
		}, {}));
		const source = join(testDir, 'source');
		const target = join(testDir, 'target');
		await promises.writeFile(source, 'new');
		await promises.writeFile(target, 'old');
		await client.renameFileAtomic(URI.file(source), URI.file(target), { overwrite: true });
		assert.deepStrictEqual({
			commands,
			sourceExists: await promises.stat(source).then(() => true, () => false),
			target: await promises.readFile(target, 'utf8'),
		}, { commands: ['renameFileAtomic'], sourceExists: false, target: 'new' });
	});

	test('atomic rename errors cross IPC without falling back to ordinary rename', async () => {
		const server = store.add(new TestDiskFileSystemProviderChannel(provider, new NullLogService()));
		const commands: string[] = [];
		const client = store.add(new DiskFileSystemProviderClient({
			call: (command, args) => {
				commands.push(command);
				return server.call(undefined, command, args);
			},
			listen: () => Event.None,
		}, {}));
		const source = join(testDir, 'source');
		const target = join(testDir, 'target');
		await promises.writeFile(source, 'new');
		await promises.writeFile(target, 'old');
		const failure = new Error('EXDEV');
		const rename = stub(provider, 'renameFileAtomic').rejects(failure);
		try {
			await assert.rejects(client.renameFileAtomic(URI.file(source), URI.file(target), { overwrite: true }), error => error === failure);
		} finally {
			rename.restore();
		}
		assert.deepStrictEqual({
			commands,
			source: await promises.readFile(source, 'utf8'),
			target: await promises.readFile(target, 'utf8'),
		}, { commands: ['renameFileAtomic'], source: 'new', target: 'old' });
	});

	for (const sourceDirectory of [true, false]) {
		test(`atomic rename rejects ${sourceDirectory ? 'source' : 'target'} directories without deleting them`, async () => {
			const source = join(testDir, 'source');
			const target = join(testDir, 'target');
			await promises.mkdir(sourceDirectory ? source : target);
			await promises.writeFile(sourceDirectory ? target : source, 'preserved');
			await assert.rejects(provider.renameFileAtomic(URI.file(source), URI.file(target), { overwrite: true }), /only support/);
			assert.deepStrictEqual({
				sourceDirectory: (await promises.stat(source)).isDirectory(),
				targetDirectory: (await promises.stat(target)).isDirectory(),
				content: await promises.readFile(sourceDirectory ? target : source, 'utf8'),
			}, { sourceDirectory, targetDirectory: !sourceDirectory, content: 'preserved' });
		});
	}

	for (const method of ['open', 'readFile', 'readFileStream', 'writeFile']) {
		(isWindows ? test.skip : test)(`${method} rejects named pipes without a ${method === 'writeFile' ? 'reader' : 'writer'}`, async function () {
			this.timeout(10000);

			const fifoPath = join(testDir, 'named-pipe');
			await execFileAsync('mkfifo', [fifoPath]);

			// Isolate blocking reads and writes so a regression cannot leave the test runner's worker pool stuck.
			await execFileAsync(process.execPath, [
				FileAccess.asFileUri('vs/platform/files/test/node/fixtures/unconnectedNamedPipe.js').fsPath,
				method,
				fifoPath
			], {
				env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
				timeout: 5000,
				killSignal: 'SIGKILL'
			});
		});
	}

	(isWindows ? test.skip : test)('readFile rejects non-regular files', async () => {
		await assert.rejects(
			provider.readFile(URI.file('/dev/null')),
			error => error instanceof Error && toFileSystemProviderErrorCode(error) === FileSystemProviderErrorCode.Unavailable
		);
	});

	for (const method of ['readFile', 'readFileStream']) {
		(isWindows ? test.skip : test)(`${method} reads named pipes once their writer provides data`, async () => {
			const fifoPath = join(testDir, 'named-pipe');
			await execFileAsync('mkfifo', [fifoPath]);

			// A reader that never reads lets the writer open the pipe without blocking
			const idleReader = await promises.open(fifoPath, constants.O_RDONLY | constants.O_NONBLOCK);
			const writer = await promises.open(fifoPath, constants.O_WRONLY | constants.O_NONBLOCK);
			try {
				const contents = readWithProvider(method, URI.file(fifoPath));

				// Give the provider time to find the pipe empty before writing
				await timeout(50);
				await writer.write('A=1\n');
				await writer.close();

				assert.strictEqual(Buffer.from((await contents) ?? []).toString(), 'A=1\n');
			} finally {
				await writer.close();
				await idleReader.close();
			}
		});
	}

	for (const method of ['readFile', 'readFileStream']) {
		for (const closeBeforeRead of [true, false]) {
			(isWindows ? test.skip : test)(`${method} rejects named pipes whose writer closes without data ${closeBeforeRead ? 'before' : 'after'} the first read`, async () => {
				const fifoPath = join(testDir, 'named-pipe');
				await execFileAsync('mkfifo', [fifoPath]);

				// A reader that never reads lets the writer open the pipe without blocking
				const idleReader = await promises.open(fifoPath, constants.O_RDONLY | constants.O_NONBLOCK);
				const writer = await promises.open(fifoPath, constants.O_WRONLY | constants.O_NONBLOCK);
				try {
					if (closeBeforeRead) {
						await writer.close();
					}

					const contents = readWithProvider(method, URI.file(fifoPath));

					if (!closeBeforeRead) {
						// Give the provider time to find the pipe empty before closing
						await timeout(50);
						await writer.close();
					}

					await assert.rejects(contents, error => error instanceof Error && toFileSystemProviderErrorCode(error) === FileSystemProviderErrorCode.Unavailable);
				} finally {
					await writer.close();
					await idleReader.close();
				}
			});
		}
	}

	const cancellableReads: [string, (resource: URI, token: CancellationToken) => Promise<unknown>][] = [
		['readFile through the file service', (resource, token) => {
			const fileService = store.add(new FileService(new NullLogService()));
			store.add(fileService.registerProvider(Schemas.file, createIpcClient()));

			return fileService.readFile(resource, undefined, token);
		}],
		['readFileStream', (resource, token) => readWithProvider('readFileStream', resource, token)],
	];

	for (const [name, read] of cancellableReads) {
		(isWindows ? test.skip : test)(`${name} stops waiting for a named pipe when cancelled`, async () => {
			const fifoPath = join(testDir, 'named-pipe');
			await execFileAsync('mkfifo', [fifoPath]);

			// A writer that never writes keeps reads waiting
			const idleReader = await promises.open(fifoPath, constants.O_RDONLY | constants.O_NONBLOCK);
			const idleWriter = await promises.open(fifoPath, constants.O_WRONLY | constants.O_NONBLOCK);
			const cts = new CancellationTokenSource();
			try {
				const contents = read(URI.file(fifoPath), cts.token);

				await timeout(50);
				cts.cancel();
				await assert.rejects(contents, error => isCancellationError(error));

				// Without the idle reader, writing only fails once the provider closed its end of the pipe
				await idleReader.close();
				await assert.rejects(idleWriter.write('A=1\n'), { code: 'EPIPE' });
			} finally {
				cts.dispose();
				await idleWriter.close();
				await idleReader.close();
			}
		});
	}

	(isWindows ? test.skip : test)('writeFile writes to named pipes while their reader catches up', async () => {
		const fifoPath = join(testDir, 'named-pipe');
		await execFileAsync('mkfifo', [fifoPath]);

		// More than fits into the pipe, so writing has to wait for the reader
		const content = 'A=1\n'.repeat(64 * 1024);

		// A reader that never reads lets the provider open the pipe right away
		const idleReader = await promises.open(fifoPath, constants.O_RDONLY | constants.O_NONBLOCK);
		try {
			const reader = spawn('cat', [fifoPath]);
			const chunks: Buffer[] = [];
			reader.stdout.on('data', chunk => chunks.push(chunk));

			await provider.writeFile(URI.file(fifoPath), VSBuffer.fromString(content).buffer, { create: false, overwrite: true, unlock: false, atomic: false });
			await once(reader, 'close');

			assert.strictEqual(Buffer.concat(chunks).toString(), content);
		} finally {
			await idleReader.close();
		}
	});

	test('idle IPC reads do not block a small file and client disposal cancels them', async () => {
		const client = createIpcClient(async () => { });
		const read = stub(provider, 'readFileStream').callsFake((resource, _opts, token) => {
			const stream = newWriteableStream<Uint8Array>(null, { highWaterMark: 0 });
			store.add(token.onCancellationRequested(() => stream.end()));
			if (resource.path.endsWith('/small')) {
				queueMicrotask(() => stream.end(Uint8Array.of(42)));
			}
			return stream;
		});
		try {
			const readFile = (name: string) => consumeStream(client.readFileStream(URI.file(join(testDir, name)), {}, CancellationToken.None), chunks => chunks.map(chunk => chunk[0]));
			const idle = Array.from({ length: 32 }, (_, i) => assert.rejects(readFile(`pipe-${i}`), isCancellationError));
			assert.deepStrictEqual(await readFile('small'), [42]);
			client.dispose();
			await Promise.all(idle);
		} finally {
			read.restore();
		}
	});

	test('IPC backpressure bounds chunks across reads, not across renderers', async () => {
		const server = store.add(new TestDiskFileSystemProviderChannel(provider, new NullLogService()));
		const release = new Barrier();
		const client = createIpcClient(async () => { await release.wait(); }, server, 'first');
		const other = createIpcClient(async () => { }, server, 'second');
		const sources: WriteableStream<Uint8Array>[] = [];
		const read = stub(provider, 'readFileStream').callsFake(() => {
			const stream = newWriteableStream<Uint8Array>(null, { highWaterMark: 0 });
			sources.push(stream);
			return stream;
		});
		try {
			const file = URI.file(join(testDir, 'file'));
			let delivered = 0;
			const reads = Array.from({ length: 32 }, () => {
				const stream = client.readFileStream(file, {}, CancellationToken.None);
				stream.on('data', () => delivered++);
				return consumeStream(stream, chunks => chunks.map(chunk => chunk[0]));
			});
			const writes = sources.map(async stream => {
				for (let i = 0; i < 12; i++) {
					await stream.write(Uint8Array.of(i));
				}
				stream.end();
			});
			await timeout(0);
			assert.strictEqual(delivered, 256);
			const independent = consumeStream(other.readFileStream(file, {}, CancellationToken.None), chunks => chunks[0][0]);
			sources.at(-1)!.end(Uint8Array.of(42));
			assert.strictEqual(await independent, 42);
			release.open();
			await Promise.all(writes);
			assert.deepStrictEqual(await Promise.all(reads), Array(32).fill(Array.from({ length: 12 }, (_, i) => i)));
		} finally {
			release.open();
			read.restore();
		}
	});

	test('cancellation does not return credit for undelivered IPC data', async () => {
		const { client, sources, read, deliver, queuedChunks } = createStalledClient();
		const cts = new CancellationTokenSource();
		try {
			const file = URI.file(join(testDir, 'file'));
			const reads = Array.from({ length: 600 }, () => {
				const stream = client.readFileStream(file, {}, cts.token);
				return assert.rejects(consumeStream(stream, chunks => chunks.length), isCancellationError);
			});
			for (const source of sources) {
				source.end(Uint8Array.of(1));
			}
			assert.strictEqual(queuedChunks(), 256);
			cts.cancel();
			await Promise.all(reads);
			const late = consumeStream(client.readFileStream(file, {}, CancellationToken.None), chunks => chunks[0][0]);
			sources.at(-1)!.end(Uint8Array.of(42));
			await timeout(0);
			const beforeDelivery = queuedChunks();
			deliver();
			await timeout(0);
			deliver();
			assert.deepStrictEqual({ beforeDelivery, late: await late }, { beforeDelivery: 256, late: 42 });
		} finally {
			cts.dispose(true);
			read.restore();
		}
	});

	test('a throwing end listener cannot prevent cancellation of this or other IPC reads', async () => {
		const { client, sources, read, deliver } = createStalledClient();
		try {
			const file = URI.file(join(testDir, 'file'));
			const reads = Array.from({ length: 2 }, () => {
				const stream = client.readFileStream(file, {}, CancellationToken.None);
				const result = assert.rejects(consumeStream(stream, chunks => chunks.length), isCancellationError);
				stream.on('end', () => { throw canceled(); });
				return result;
			});
			for (const source of sources) {
				source.write(Uint8Array.of(1));
			}
			client.dispose();
			await Promise.all(reads);
			assert.ok(read.getCalls().every(call => call.args[2].isCancellationRequested));
			await timeout(0);
			deliver();
		} finally {
			read.restore();
		}
	});

	test('a throwing data listener cancels the IPC read and reports the failure', async () => {
		const { client, sources, read, deliver } = createStalledClient();
		try {
			const stream = client.readFileStream(URI.file(join(testDir, 'file')), {}, CancellationToken.None);
			const failure = new Error('Consumer failed');
			let received: Error | undefined;
			stream.on('error', error => received = error);
			stream.on('data', () => { throw failure; });
			sources[0].write(Uint8Array.of(1));
			deliver();
			assert.deepStrictEqual({ cancelled: read.firstCall.args[2].isCancellationRequested, received }, { cancelled: true, received: failure });
			await timeout(0);
			deliver();
		} finally {
			read.restore();
		}
	});

	test('refilling a saturated IPC window does not repeatedly pause waiting reads', async () => {
		const { client, sources, read, deliver, queuedChunks } = createStalledClient();
		try {
			const file = URI.file(join(testDir, 'file'));
			const reads = Array.from({ length: 512 }, () => consumeStream(client.readFileStream(file, {}, CancellationToken.None), chunks => chunks[0][0]));
			const pause = spy(sources.at(-1)!, 'pause');
			try {
				for (const source of sources) {
					source.end(Uint8Array.of(1));
				}
				const late = consumeStream(client.readFileStream(file, {}, CancellationToken.None), chunks => chunks[0][0]);
				sources.at(-1)!.end(Uint8Array.of(42));
				assert.strictEqual(queuedChunks(), 256);
				deliver();
				// Once at saturation and at most once more when this read itself refills the window.
				assert.ok(pause.callCount <= 2, `Last waiting read paused ${pause.callCount} times`);
				assert.strictEqual(await late, 42);
				assert.deepStrictEqual(await Promise.all(reads), Array(512).fill(1));
			} finally {
				pause.restore();
			}
		} finally {
			read.restore();
		}
	});

	test('readFileStream rejects rather than returning a truncated file on channel disposal', async () => {
		const server = store.add(new TestDiskFileSystemProviderChannel(provider, new NullLogService()));
		const release = new Barrier();
		const client = createIpcClient(async () => { await release.wait(); }, server);
		const source = newWriteableStream<Uint8Array>(null, { highWaterMark: 0 });
		const read = stub(provider, 'readFileStream').returns(source);
		try {
			const result = consumeStream(client.readFileStream(URI.file(join(testDir, 'file')), {}, CancellationToken.None), chunks => chunks.length);
			for (let i = 0; i < 2 * READ_FILE_STREAM_ACK_BATCH_SIZE; i++) {
				source.write(Uint8Array.of(i));
			}
			source.end(Uint8Array.of(42));
			server.dispose();
			await assert.rejects(result, isCancellationError);
		} finally {
			release.open();
			read.restore();
		}
	});

	for (const cancel of [false, true]) {
		test(`readFileStream bounds pending IPC chunks and ${cancel ? 'closes on cancellation' : 'resumes in order'}`, async () => {
			const windowSize = 2 * READ_FILE_STREAM_ACK_BATCH_SIZE;
			const blocked = new Barrier();
			const release = new Barrier();
			const closed = new DeferredPromise<void>();
			let batches = 0;
			const client = createIpcClient(async () => {
				if (++batches === 2) {
					blocked.open();
				}
				await release.wait();
			});

			const open = stub(provider, 'open').resolves(1);
			const read = stub(provider, 'read').callsFake(async (_fd, pos, data) => {
				const index = pos / data.length;
				if (index === windowSize + 3) {
					return 0;
				}
				data.fill(index);
				return data.length;
			});
			const close = stub(provider, 'close').callsFake(() => closed.complete());
			const cts = new CancellationTokenSource();
			try {
				const stream = client.readFileStream(URI.file(join(testDir, 'file')), {}, cts.token);
				const result = consumeStream(stream, chunks => chunks.map(chunk => chunk[0]));
				await blocked.wait();
				// Let the immediately resolved reads drain, including the one buffered while paused.
				await timeout(0);
				assert.strictEqual(read.callCount, windowSize + 1);
				if (cancel) {
					cts.cancel();
					await assert.rejects(result, isCancellationError);
				} else {
					release.open();
					assert.deepStrictEqual(await result, Array.from({ length: windowSize + 3 }, (_, i) => i));
				}
				await closed.p;
				assert.strictEqual(close.callCount, 1);
			} finally {
				cts.dispose(true);
				release.open();
				close.restore();
				read.restore();
				open.restore();
			}
		});
	}

	(isWindows ? test.skip : test)('readFileStream errors keep their message across IPC', async () => {
		const client = createIpcClient();

		await assert.rejects(
			consumeStream(client.readFileStream(URI.file('/dev/null'), {}, CancellationToken.None), () => undefined),
			error => error instanceof Error && error.message === 'File is not a regular file' && toFileSystemProviderErrorCode(error) === FileSystemProviderErrorCode.Unavailable
		);
	});

	(isWindows ? test : test.skip)('rename fails quickly when a folder is in use by another process', async function () {
		this.timeout(30000);

		const folderPath = join(testDir, 'folder');
		await promises.mkdir(folderPath);

		// On Windows, a process whose working directory is the folder prevents renaming it.
		// The child exits when its IPC channel closes so it cannot outlive the test runner.
		const child = spawn(process.execPath, ['-e', 'process.on(\'disconnect\', () => process.exit()); process.send(\'ready\'); setInterval(() => { }, 1000)'], {
			cwd: folderPath,
			env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
			stdio: ['ignore', 'ignore', 'ignore', 'ipc']
		});

		try {
			// The 'spawn' event fires before the child has finished initializing and
			// holds its working directory, so wait until the child reports it is running
			await new Promise<void>((resolve, reject) => {
				child.once('message', () => resolve());
				child.once('error', reject);
				child.once('exit', (code, signal) => reject(new Error(`Child process exited before it was ready (code: ${code}, signal: ${signal})`)));
			});

			// The retry logs an error when it gives up
			const consoleError = stub(console, 'error');
			const start = Date.now();
			try {
				await assert.rejects(provider.rename(URI.file(folderPath), URI.file(join(testDir, 'renamed')), { overwrite: false }), /in use by another application/);
			} finally {
				consoleError.restore();
			}
			assert.ok(Date.now() - start < 10000, 'renaming a folder that is in use should not retry for a long time');
		} finally {
			if (child.exitCode === null && child.signalCode === null) {
				const exit = once(child, 'exit');
				child.kill();
				await exit;
			}
		}
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { timeout } from '../../../../base/common/async.js';
import { VSBuffer, type VSBufferReadable, type VSBufferReadableStream } from '../../../../base/common/buffer.js';
import { join } from '../../../../base/common/path.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { FileService } from '../../../files/common/fileService.js';
import type { IFileContent, IReadFileOptions, IWriteFileOptions, IFileStatWithMetadata } from '../../../files/common/files.js';
import { DiskFileSystemProvider } from '../../../files/node/diskFileSystemProvider.js';
import { NullLogService } from '../../../log/common/log.js';
import type { IAgentConfigurationService } from '../../node/agentConfigurationService.js';
import { AgentHostToolFileEncodingService } from '../../node/shared/toolFileEncoding.js';

/** Lets a test act right after a file is read, or make writes fail. */
class TestFileService extends FileService {
	afterRead: (() => Promise<void>) | undefined;
	failWrites = false;

	override async readFile(resource: URI, options?: IReadFileOptions): Promise<IFileContent> {
		const content = await super.readFile(resource, options);
		const afterRead = this.afterRead;
		this.afterRead = undefined;
		await afterRead?.();
		return content;
	}

	override async writeFile(resource: URI, content: VSBuffer | VSBufferReadable | VSBufferReadableStream, options?: IWriteFileOptions): Promise<IFileStatWithMetadata> {
		if (this.failWrites) {
			throw new Error('EACCES: permission denied');
		}
		return super.writeFile(resource, content, options);
	}
}

/** Text in Windows-1252, one byte per character. */
function windows1252(text: string): VSBuffer {
	return VSBuffer.wrap(Uint8Array.from(text, character => character.charCodeAt(0)));
}

suite('AgentHostToolFileEncodingService', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let root: string;
	let fileService: TestFileService;
	let encoding: string;

	setup(async () => {
		root = await fs.mkdtemp(join(tmpdir(), 'toolFileEncoding-'));
		fileService = disposables.add(new TestFileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new DiskFileSystemProvider(new NullLogService()))));
		encoding = 'windows1252';
	});

	teardown(() => fs.rm(root, { recursive: true, force: true }));

	function createService(maxFileSize?: number): AgentHostToolFileEncodingService {
		const configuration: Partial<IAgentConfigurationService> = { getRootValue: (() => encoding) as IAgentConfigurationService['getRootValue'] };
		return new AgentHostToolFileEncodingService(maxFileSize, fileService, configuration as IAgentConfigurationService, new NullLogService());
	}

	function file(name: string): URI {
		return URI.file(join(root, name));
	}

	async function bytes(resource: URI): Promise<string> {
		return [...(await fileService.readFile(resource)).value.buffer].map(byte => byte.toString(16).padStart(2, '0')).join(' ');
	}

	function hex(content: VSBuffer): string {
		return [...content.buffer].map(byte => byte.toString(16).padStart(2, '0')).join(' ');
	}

	test('repairs what a tool read as UTF-8 from a file in the encoding, without changing the file', async () => {
		const config = file('config.txt');
		const utf8 = file('utf8.txt');
		await fileService.writeFile(config, windows1252('# configuraci\xF3n\nvalor = 2\nse\xF1al = s\xED\n'));
		await fileService.writeFile(utf8, VSBuffer.fromString('a\uFFFDb\n'));
		const { mtime } = await fileService.stat(config);
		const service = createService();
		const lossy = new TextDecoder().decode((await fileService.readFile(config)).value.buffer);
		const lossyLines = lossy.split('\n');

		assert.deepStrictEqual({
			whole: await service.fixReadResult(config, lossy),
			range: await service.fixReadResult(config, lossyLines.slice(1, 3).join('\n'), 2),
			lineNumbers: await service.fixReadResult(config, `1. ${lossyLines[0]}\n2. ${lossyLines[1]}\n3. ${lossyLines[2]}`),
			truncated: await service.fixReadResult(config, `${lossyLines[0]}\n[... 1 line omitted ...]\n${lossyLines[2]}`),
			utf8File: await service.fixReadResult(utf8, 'a\uFFFDb\n'),
			unchanged: { bytes: await bytes(config), mtime: (await fileService.stat(config)).mtime === mtime },
		}, {
			whole: '# configuración\nvalor = 2\nseñal = sí\n',
			range: 'valor = 2\nseñal = sí',
			lineNumbers: '1. # configuración\n2. valor = 2\n3. señal = sí',
			truncated: '# configuración\n[... 1 line omitted ...]\nseñal = sí',
			utf8File: undefined,
			unchanged: { bytes: hex(windows1252('# configuraci\xF3n\nvalor = 2\nse\xF1al = s\xED\n')), mtime: true },
		});
	});

	test('holds a file in UTF-8 while edit tool calls of any chat hold it, under any spelling of its path', async () => {
		await fs.mkdir(join(root, 'real'));
		await fs.symlink(join(root, 'real'), join(root, 'alias'));
		const config = file('real/config.txt');
		const alias = file('alias/config.txt');
		await fileService.writeFile(config, windows1252('se\xF1al\n'));
		const service = createService();

		const first = await service.acquireForEdit('chat-a', config);
		const second = await service.acquireForEdit('chat-b', alias);
		const seenByTools = (await fileService.readFile(alias)).value.toString();
		await fileService.writeFile(alias, VSBuffer.fromString(`${seenByTools}a\xF1o\n`));
		const snapshot = hex((await service.readFile(config)).value);
		await service.release(first!);
		const whileSecondHolds = (await fileService.readFile(config)).value.toString();
		await service.release(second!);
		await service.release(second!);

		assert.deepStrictEqual({ seenByTools, snapshot, whileSecondHolds, saved: await bytes(config) }, {
			seenByTools: 'señal\n',
			snapshot: hex(windows1252('se\xF1al\na\xF1o\n')),
			whileSecondHolds: 'señal\naño\n',
			saved: hex(windows1252('se\xF1al\na\xF1o\n')),
		});
	});

	test('saves what tools create or add to ASCII files in the encoding, unless it can not represent it, also when it grew past the size limit', async () => {
		const created = file('created.txt');
		const ascii = file('ascii.txt');
		const emoji = file('emoji.txt');
		const grown = file('grown.txt');
		await fileService.writeFile(ascii, VSBuffer.fromString('valor = 2\n'));
		await fileService.writeFile(emoji, windows1252('se\xF1al\n'));
		await fileService.writeFile(grown, windows1252('\xE9'.repeat(8)));
		const service = createService(10);

		const leases = await Promise.all([created, ascii, emoji, grown].map(resource => service.acquireForEdit('chat', resource)));
		await fileService.writeFile(created, VSBuffer.fromString('a\xF1o\n'));
		await fileService.writeFile(ascii, VSBuffer.fromString('valor = 2\na\xF1o\n'));
		await fileService.writeFile(emoji, VSBuffer.fromString('señal 🎉\n'));
		await fileService.writeFile(grown, VSBuffer.fromString(`${'\xE9'.repeat(8)}!`));
		await Promise.all(leases.map(lease => service.release(lease!)));

		assert.deepStrictEqual({
			created: await bytes(created),
			ascii: await bytes(ascii),
			emoji: (await fileService.readFile(emoji)).value.toString(),
			grown: await bytes(grown),
		}, {
			created: hex(windows1252('a\xF1o\n')),
			ascii: hex(windows1252('valor = 2\na\xF1o\n')),
			emoji: 'señal 🎉\n',
			grown: hex(windows1252(`${'\xE9'.repeat(8)}!`)),
		});
	});

	test('leaves binary, UTF-8 and unconvertible files, and every file when the encoding is UTF-8, as they are', async () => {
		const files = { binary: file('binary.bin'), utf8: file('utf8.txt'), undefinedByte: file('undefined.txt'), utf8Setting: file('setting.txt') };
		await fileService.writeFile(files.binary, VSBuffer.wrap(new Uint8Array([0x41, 0x00])));
		await fileService.writeFile(files.utf8, VSBuffer.fromString('café\n'));
		await fileService.writeFile(files.undefinedByte, VSBuffer.wrap(new Uint8Array([0x61, 0x9D, 0xE9])));
		await fileService.writeFile(files.utf8Setting, windows1252('se\xF1al\n'));
		const service = createService();

		const leases = [
			await service.acquireForEdit('chat', files.binary),
			await service.acquireForEdit('chat', files.utf8),
			await service.acquireForEdit('chat', files.undefinedByte),
		];
		encoding = 'utf8';
		leases.push(await service.acquireForEdit('chat', files.utf8Setting));

		assert.deepStrictEqual({ leases, bytes: [await bytes(files.binary), await bytes(files.utf8), await bytes(files.undefinedByte), await bytes(files.utf8Setting)] }, {
			leases: [undefined, undefined, undefined, undefined],
			bytes: ['41 00', '63 61 66 c3 a9 0a', '61 9d e9', hex(windows1252('se\xF1al\n'))],
		});
	});

	test('does not replace a change made while a file is written back', async () => {
		const config = file('config.txt');
		await fileService.writeFile(config, windows1252('se\xF1al\n'));
		const service = createService();
		const lease = await service.acquireForEdit('chat', config);
		await fileService.writeFile(config, VSBuffer.fromString('señal\naño\n'));

		fileService.afterRead = async () => {
			await timeout(20); // So the change gets a later modification time.
			await fileService.writeFile(config, VSBuffer.fromString('user save\n'));
		};
		await service.release(lease!);

		assert.strictEqual((await fileService.readFile(config)).value.toString(), 'user save\n');
	});

	test('rejects an edit of a file it can not convert, and retries writing back a file it could not', async () => {
		const readOnly = file('readonly.txt');
		const config = file('config.txt');
		await fileService.writeFile(readOnly, windows1252('se\xF1al\n'));
		await fileService.writeFile(config, windows1252('se\xF1al\n'));
		const service = createService();

		fileService.failWrites = true;
		const rejected = await service.acquireForEdit('chat', readOnly).then(() => false, () => true);
		fileService.failWrites = false;
		const lease = await service.acquireForEdit('chat', config);
		fileService.failWrites = true;
		await service.release(lease!);
		const afterFailedWrite = (await fileService.readFile(config)).value.toString();
		fileService.failWrites = false;
		await service.releaseOwner('another chat');

		assert.deepStrictEqual({ rejected, readOnly: await bytes(readOnly), afterFailedWrite, retried: await bytes(config) }, {
			rejected: true,
			readOnly: hex(windows1252('se\xF1al\n')),
			afterFailedWrite: 'señal\n',
			retried: hex(windows1252('se\xF1al\n')),
		});
	});

	test('releases only the leases of the chat that ends', async () => {
		const config = file('config.txt');
		await fileService.writeFile(config, windows1252('se\xF1al\n'));
		const service = createService();
		await service.acquireForEdit('chat-a', config);
		const other = await service.acquireForEdit('chat-b', config);

		await service.releaseOwner('chat-a');
		const whileOtherHolds = (await fileService.readFile(config)).value.toString();
		await service.release(other!);

		assert.deepStrictEqual({ whileOtherHolds, saved: await bytes(config) }, { whileOtherHolds: 'señal\n', saved: hex(windows1252('se\xF1al\n')) });
	});
});

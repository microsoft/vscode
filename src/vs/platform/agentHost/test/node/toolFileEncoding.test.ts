/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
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

/** Lets a test act right after the next read of a file, or make the next write fail part way, after emptying the file. */
class TestFileService extends FileService {
	afterRead: (() => Promise<void>) | undefined;
	failNextWrite = false;

	override async readFile(resource: URI, options?: IReadFileOptions): Promise<IFileContent> {
		const content = await super.readFile(resource, options);
		const afterRead = this.afterRead;
		this.afterRead = undefined;
		await afterRead?.();
		return content;
	}

	override async writeFile(resource: URI, content: VSBuffer | VSBufferReadable | VSBufferReadableStream, options?: IWriteFileOptions): Promise<IFileStatWithMetadata> {
		if (this.failNextWrite) {
			this.failNextWrite = false;
			await super.writeFile(resource, VSBuffer.alloc(0), options);
			throw new Error('ENOSPC: no space left on device');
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

	function createService(): AgentHostToolFileEncodingService {
		const configuration: Partial<IAgentConfigurationService> = { getRootValue: (() => encoding) as IAgentConfigurationService['getRootValue'] };
		return new AgentHostToolFileEncodingService(fileService, configuration as IAgentConfigurationService, new NullLogService());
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
		const crlf = file('crlf.txt');
		await fileService.writeFile(crlf, windows1252('caf\xE9\r\na\xF1o\r\n'));
		const accents = file('accents.txt');
		await fileService.writeFile(accents, windows1252('\xE9\n\xE8\n\xE0\n'));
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
			crlfRange: await service.fixReadResult(crlf, 'caf\uFFFD\r\na\uFFFDo', 1),
			crlfLine: await service.fixReadResult(crlf, 'a\uFFFDo', 2),
			numberedAfterOmission: await service.fixReadResult(accents, '1. \uFFFD\n[... 1 line omitted ...]\n3. \uFFFD'),
			ambiguousAfterOmission: await service.fixReadResult(accents, '\uFFFD\n[... 1 line omitted ...]\n\uFFFD'),
			unchanged: { bytes: await bytes(config), mtime: (await fileService.stat(config)).mtime === mtime },
		}, {
			whole: '# configuración\nvalor = 2\nseñal = sí\n',
			range: 'valor = 2\nseñal = sí',
			lineNumbers: '1. # configuración\n2. valor = 2\n3. señal = sí',
			truncated: '# configuración\n[... 1 line omitted ...]\nseñal = sí',
			utf8File: undefined,
			crlfRange: 'café\r\naño',
			crlfLine: 'año',
			numberedAfterOmission: '1. é\n[... 1 line omitted ...]\n3. à',
			ambiguousAfterOmission: 'é\n[... 1 line omitted ...]\n\uFFFD',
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
		await first!.release();
		const whileSecondHolds = (await fileService.readFile(config)).value.toString();
		await second!.release();
		await second!.release();

		assert.deepStrictEqual({ seenByTools, snapshot, whileSecondHolds, saved: await bytes(config) }, {
			seenByTools: 'señal\n',
			snapshot: hex(windows1252('se\xF1al\na\xF1o\n')),
			whileSecondHolds: 'señal\naño\n',
			saved: hex(windows1252('se\xF1al\na\xF1o\n')),
		});
	});

	test('saves what tools create or add to ASCII files in the encoding, unless it can not represent it', async () => {
		const created = file('created.txt');
		const ascii = file('ascii.txt');
		const emoji = file('emoji.txt');
		await fileService.writeFile(ascii, VSBuffer.fromString('valor = 2\n'));
		await fileService.writeFile(emoji, windows1252('se\xF1al\n'));
		const service = createService();

		const leases = await Promise.all([created, ascii, emoji].map(resource => service.acquireForEdit('chat', resource)));
		await fileService.writeFile(created, VSBuffer.fromString('a\xF1o\n'));
		await fileService.writeFile(ascii, VSBuffer.fromString('valor = 2\na\xF1o\n'));
		await fileService.writeFile(emoji, VSBuffer.fromString('señal 🎉\n'));
		await Promise.all(leases.map(lease => lease!.release()));

		assert.deepStrictEqual({
			created: await bytes(created),
			ascii: await bytes(ascii),
			emoji: (await fileService.readFile(emoji)).value.toString(),
		}, {
			created: hex(windows1252('a\xF1o\n')),
			ascii: hex(windows1252('valor = 2\na\xF1o\n')),
			emoji: 'señal 🎉\n',
		});
	});

	test('leaves binary and UTF-8 files, and every file when the encoding is UTF-8, as they are', async () => {
		const files = { binary: file('binary.bin'), utf8: file('utf8.txt'), utf8Setting: file('setting.txt') };
		await fileService.writeFile(files.binary, VSBuffer.wrap(new Uint8Array([0x41, 0x00])));
		await fileService.writeFile(files.utf8, VSBuffer.fromString('café\n'));
		await fileService.writeFile(files.utf8Setting, windows1252('se\xF1al\n'));
		const service = createService();

		const leases = [
			await service.acquireForEdit('chat', files.binary),
			await service.acquireForEdit('chat', files.utf8),
		];
		encoding = 'utf8';
		leases.push(await service.acquireForEdit('chat', files.utf8Setting));

		assert.deepStrictEqual({ leases, bytes: [await bytes(files.binary), await bytes(files.utf8), await bytes(files.utf8Setting)] }, {
			leases: [undefined, undefined, undefined],
			bytes: ['41 00', '63 61 66 c3 a9 0a', hex(windows1252('se\xF1al\n'))],
		});
	});

	test('decodes content that is not UTF-8 with the encoding, like the editor', async () => {
		const service = createService();

		const decoded = [await service.decodeText(windows1252('caf\xE9 \x80\n')), await service.decodeText(VSBuffer.fromString('雪 café\n'))];
		encoding = 'utf8';
		decoded.push(await service.decodeText(windows1252('caf\xE9\n')));

		assert.deepStrictEqual(decoded, ['café €\n', '雪 café\n', 'caf\uFFFD\n']);
	});

	test('leaves a file that changed or was deleted after it was read as it is', async () => {
		const converted = file('converted.txt');
		const writtenBack = file('writtenBack.txt');
		const deleted = file('deleted.txt');
		for (const resource of [converted, writtenBack, deleted]) {
			await fileService.writeFile(resource, windows1252('caf\xE9\n'));
		}
		const service = createService();

		// Another writer saves the same number of bytes right after the file was read to convert it.
		fileService.afterRead = () => fileService.writeFile(converted, VSBuffer.fromString('USER\n')).then(() => { });
		const rejected = await service.acquireForEdit('chat', converted).then(() => undefined, error => error.message);

		const writtenBackLease = await service.acquireForEdit('chat', writtenBack);
		fileService.afterRead = () => fileService.writeFile(writtenBack, VSBuffer.fromString('USER café\n')).then(() => { });
		await writtenBackLease!.release();

		const deletedLease = await service.acquireForEdit('chat', deleted);
		fileService.afterRead = () => fileService.del(deleted);
		await deletedLease!.release();

		assert.deepStrictEqual({
			rejected,
			converted: (await fileService.readFile(converted)).value.toString(),
			writtenBack: (await fileService.readFile(writtenBack)).value.toString(),
			deleted: await fileService.exists(deleted),
		}, {
			rejected: `${converted.fsPath} changed while it was converted from windows1252 for editing.`,
			converted: 'USER\n',
			writtenBack: 'USER café\n',
			deleted: false,
		});
	});

	test('rejects an edit of a file it can not convert, keeping its bytes, also when a write fails part way', async () => {
		const undefinedByte = file('undefined.txt');
		const diskFull = file('diskFull.txt');
		const writtenBack = file('writtenBack.txt');
		await fileService.writeFile(undefinedByte, VSBuffer.wrap(new Uint8Array([0x61, 0x9D, 0xE9])));
		await fileService.writeFile(diskFull, windows1252('caf\xE9\n'));
		await fileService.writeFile(writtenBack, windows1252('caf\xE9\n'));
		const service = createService();

		const undefinedRejected = await service.acquireForEdit('chat', undefinedByte).then(() => false, () => true);
		fileService.failNextWrite = true;
		const diskFullRejected = await service.acquireForEdit('chat', diskFull).then(() => false, () => true);
		const lease = await service.acquireForEdit('chat', writtenBack);
		await fileService.writeFile(writtenBack, VSBuffer.fromString('cafè\n'));
		fileService.failNextWrite = true;
		await lease!.release();

		assert.deepStrictEqual({
			undefinedRejected,
			undefinedByte: await bytes(undefinedByte),
			diskFullRejected,
			diskFull: await bytes(diskFull),
			writtenBack: (await fileService.readFile(writtenBack)).value.toString(),
		}, {
			undefinedRejected: true,
			undefinedByte: '61 9d e9',
			diskFullRejected: true,
			diskFull: hex(windows1252('caf\xE9\n')),
			// The tool's text, in UTF-8, rather than an empty file.
			writtenBack: 'cafè\n',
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
		await other!.release();

		assert.deepStrictEqual({ whileOtherHolds, saved: await bytes(config) }, { whileOtherHolds: 'señal\n', saved: hex(windows1252('se\xF1al\n')) });
	});
});

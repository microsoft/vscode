/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IFileService } from '../../../files/common/files.js';
import { createInMemoryFileService } from '../../../files/test/common/inMemoryFileService.js';
import { NullLogService } from '../../../log/common/log.js';
import { ToolFileEncodingTranscoder } from '../../node/shared/toolFileEncoding.js';

suite('ToolFileEncodingTranscoder', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let store: DisposableStore;
	let fileService: IFileService;

	setup(() => {
		store = disposables.add(new DisposableStore());
		fileService = createInMemoryFileService(store, Schemas.file);
	});

	// "# configuración\nseñal = sí\n" in Windows-1252
	const windows1252 = VSBuffer.wrap(new Uint8Array([0x23, 0x20, 0x63, 0x6F, 0x6E, 0x66, 0x69, 0x67, 0x75, 0x72, 0x61, 0x63, 0x69, 0xF3, 0x6E, 0x0A, 0x73, 0x65, 0xF1, 0x61, 0x6C, 0x20, 0x3D, 0x20, 0x73, 0xED, 0x0A]));

	async function read(resource: URI): Promise<string> {
		return [...(await fileService.readFile(resource)).value.buffer].map(byte => byte.toString(16).padStart(2, '0')).join(' ');
	}

	function hex(content: VSBuffer): string {
		return [...content.buffer].map(byte => byte.toString(16).padStart(2, '0')).join(' ');
	}

	test('tools see a Windows-1252 file as UTF-8 and their edits are written back in Windows-1252', async () => {
		const file = URI.file('/repo/config.txt');
		const utf8File = URI.file('/repo/utf8.txt');
		await fileService.writeFile(file, windows1252);
		await fileService.writeFile(utf8File, VSBuffer.fromString('año\n'));
		const transcoder = new ToolFileEncodingTranscoder(() => 'windows1252', fileService, new NullLogService());

		// A view and an edit of the file run at the same time, and a UTF-8 file is edited too.
		await transcoder.acquire(file);
		await transcoder.acquire(file);
		await transcoder.acquire(utf8File);
		const seenByTools = (await fileService.readFile(file)).value.toString();
		await fileService.writeFile(file, VSBuffer.fromString(`${seenByTools}año = 2026\n`));
		await fileService.writeFile(utf8File, VSBuffer.fromString('año\nseñal\n'));
		await transcoder.release(file);
		const whileOtherToolRuns = (await fileService.readFile(file)).value.toString();
		await transcoder.release(file);
		await transcoder.release(utf8File);

		assert.deepStrictEqual({
			seenByTools,
			whileOtherToolRuns,
			file: await read(file),
			utf8File: (await fileService.readFile(utf8File)).value.toString(),
		}, {
			seenByTools: '# configuración\nseñal = sí\n',
			whileOtherToolRuns: '# configuración\nseñal = sí\naño = 2026\n',
			file: `${hex(windows1252)} 61 f1 6f 20 3d 20 32 30 32 36 0a`,
			utf8File: 'año\nseñal\n',
		});
	});

	test('saves a file the tools create in Windows-1252, and keeps UTF-8 when it has characters Windows-1252 cannot represent', async () => {
		const created = URI.file('/repo/created.txt');
		const rewritten = URI.file('/repo/config.txt');
		await fileService.writeFile(rewritten, windows1252);
		const transcoder = new ToolFileEncodingTranscoder(() => 'windows1252', fileService, new NullLogService());

		await transcoder.acquire(created);
		await transcoder.acquire(rewritten);
		await fileService.writeFile(created, VSBuffer.fromString('año\n'));
		await fileService.writeFile(rewritten, VSBuffer.fromString('año 🎉\n'));
		await transcoder.release(created);
		await transcoder.release(rewritten);

		assert.deepStrictEqual({ created: await read(created), rewritten: (await fileService.readFile(rewritten)).value.toString() }, {
			created: '61 f1 6f 0a',
			rewritten: 'año 🎉\n',
		});
	});

	test('reads a held file in Windows-1252, so edit snapshots taken while another tool holds it keep the encoding', async () => {
		const file = URI.file('/repo/config.txt');
		await fileService.writeFile(file, windows1252);
		const transcoder = new ToolFileEncodingTranscoder(() => 'windows1252', fileService, new NullLogService());

		await transcoder.acquire(file);
		const beforeEdit = (await transcoder.readFile(file)).value;
		await fileService.writeFile(file, VSBuffer.fromString(`${(await fileService.readFile(file)).value.toString()}año\n`));
		const afterEdit = (await transcoder.readFile(file)).value;
		await transcoder.release(file);

		assert.deepStrictEqual({ beforeEdit: hex(beforeEdit), afterEdit: hex(afterEdit), file: await read(file) }, {
			beforeEdit: hex(windows1252),
			afterEdit: `${hex(windows1252)} 61 f1 6f 0a`,
			file: `${hex(windows1252)} 61 f1 6f 0a`,
		});
	});

	test('saves non-ASCII text the tools add to an ASCII file in Windows-1252', async () => {
		const file = URI.file('/repo/ascii.txt');
		await fileService.writeFile(file, VSBuffer.fromString('valor = 2\n'));
		const transcoder = new ToolFileEncodingTranscoder(() => 'windows1252', fileService, new NullLogService());

		await transcoder.acquire(file);
		await fileService.writeFile(file, VSBuffer.fromString('valor = 2\naño\n'));
		await transcoder.release(file);

		assert.strictEqual(await read(file), '76 61 6c 6f 72 20 3d 20 32 0a 61 f1 6f 0a');
	});

	test('releaseAll writes back files that tools still hold, also one an acquire still being queued converts', async () => {
		const held = URI.file('/repo/held.txt');
		const queued = URI.file('/repo/queued.txt');
		await fileService.writeFile(held, windows1252);
		await fileService.writeFile(queued, windows1252);
		const transcoder = new ToolFileEncodingTranscoder(() => 'windows1252', fileService, new NullLogService());

		await transcoder.acquire(held);
		await transcoder.acquire(held);
		const acquire = transcoder.acquire(queued);
		await transcoder.releaseAll();
		await acquire;

		assert.deepStrictEqual([await read(held), await read(queued)], [hex(windows1252), hex(windows1252)]);
	});

	test('leaves files alone that it cannot convert back exactly, and every file when the encoding is UTF-8', async () => {
		const undefinedInWindows1252 = URI.file('/repo/undefined.txt');
		const binary = URI.file('/repo/image.bin');
		const config = URI.file('/repo/config.txt');
		await fileService.writeFile(undefinedInWindows1252, VSBuffer.wrap(new Uint8Array([0x61, 0x81, 0xE9])));
		await fileService.writeFile(binary, VSBuffer.wrap(new Uint8Array([0x89, 0x00, 0xE9])));
		await fileService.writeFile(config, windows1252);
		const windowsTranscoder = new ToolFileEncodingTranscoder(() => 'windows1252', fileService, new NullLogService());
		const utf8Transcoder = new ToolFileEncodingTranscoder(() => 'utf8', fileService, new NullLogService());

		await windowsTranscoder.acquire(undefinedInWindows1252);
		await windowsTranscoder.acquire(binary);
		await utf8Transcoder.acquire(config);

		assert.deepStrictEqual([await read(undefinedInWindows1252), await read(binary), await read(config)], ['61 81 e9', '89 00 e9', hex(windows1252)]);
	});
});

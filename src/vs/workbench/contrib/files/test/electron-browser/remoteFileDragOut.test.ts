/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DataTransfers } from '../../../../../base/browser/dnd.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Schemas } from '../../../../../base/common/network.js';
import { dirname } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { withSelection } from '../../../../../platform/opener/common/opener.js';
import { RemoteFileDragOut } from '../../electron-browser/remoteFileDragOut.js';

class TestDataTransfer {
	readonly data = new Map<string, string>();

	get types(): string[] {
		return [...this.data.keys()];
	}

	setData(format: string, value: string): void {
		this.data.set(format, value);
	}
}

function dragEvent(dataTransfer = new TestDataTransfer()): DragEvent & { dataTransfer: TestDataTransfer } {
	return { dataTransfer } as unknown as DragEvent & { dataTransfer: TestDataTransfer };
}

suite('Files - Remote file drag out', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const remote = (path: string) => URI.from({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+host', path });
	const tmpDir = URI.file('/tmp');

	let fileService: FileService;
	let dragOut: RemoteFileDragOut;

	setup(async () => {
		fileService = store.add(new FileService(new NullLogService()));
		store.add(fileService.registerProvider(Schemas.vscodeRemote, store.add(new InMemoryFileSystemProvider())));
		store.add(fileService.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));

		await fileService.writeFile(remote('/home/me/project/notes.txt'), VSBuffer.fromString('remote content'));
		await fileService.createFolder(remote('/home/me/project/src'));

		dragOut = store.add(new RemoteFileDragOut(tmpDir, fileService, new NullLogService()));
	});

	function parseDownloadUrl(value: string | undefined): { mime: string; name: string; url: URI } {
		assert.ok(value, 'expected a DownloadURL');
		const [mime, name, ...url] = value.split(':');
		return { mime, name, url: URI.parse(url.join(':')) };
	}

	test('copies a remote file to a local file and offers it as download', async () => {
		const event = dragEvent();
		dragOut.setData([{ resource: remote('/home/me/project/notes.txt') }], event);

		const { mime, name, url } = parseDownloadUrl(event.dataTransfer.data.get(DataTransfers.DOWNLOAD_URL));
		assert.strictEqual(mime, 'application/octet-stream');
		assert.strictEqual(name, 'notes.txt');
		assert.strictEqual(url.scheme, Schemas.file);
		assert.ok(url.path.startsWith('/tmp/vscode-drag-out/'), url.path);

		const local = await dragOut.lastCopy;
		assert.strictEqual(local?.toString(), url.toString());
		assert.strictEqual((await fileService.readFile(url)).value.toString(), 'remote content');
	});

	test('ignores the selection of a dragged editor', async () => {
		const event = dragEvent();
		dragOut.setData([{ resource: withSelection(remote('/home/me/project/notes.txt'), { startLineNumber: 2, startColumn: 1 }) }], event);

		const { name } = parseDownloadUrl(event.dataTransfer.data.get(DataTransfers.DOWNLOAD_URL));
		assert.strictEqual(name, 'notes.txt');
		assert.ok(await dragOut.lastCopy);
	});

	test('uses the first file when folders and files are dragged', async () => {
		const event = dragEvent();
		dragOut.setData([
			{ resource: remote('/home/me/project/src'), isDirectory: true },
			{ resource: remote('/home/me/project/notes.txt') },
		], event);

		assert.strictEqual(parseDownloadUrl(event.dataTransfer.data.get(DataTransfers.DOWNLOAD_URL)).name, 'notes.txt');
		assert.ok(await dragOut.lastCopy);
	});

	test('does nothing for local files, folders or resources without a file system', () => {
		for (const resources of [
			[{ resource: URI.file('/local/file.txt') }],
			[{ resource: remote('/home/me/project/src'), isDirectory: true }],
			[{ resource: URI.from({ scheme: 'unknown', path: '/file.txt' }) }],
			[{ resource: URI.from({ scheme: Schemas.untitled, path: 'Untitled-1' }) }],
		]) {
			const event = dragEvent();
			dragOut.setData(resources, event);
			assert.deepStrictEqual(event.dataTransfer.types, [], resources[0].resource.toString());
		}

		assert.strictEqual(dragOut.lastCopy, undefined);
	});

	test('keeps a DownloadURL that is already set', () => {
		const dataTransfer = new TestDataTransfer();
		dataTransfer.setData(DataTransfers.DOWNLOAD_URL, 'existing');

		dragOut.setData([{ resource: remote('/home/me/project/notes.txt') }], dragEvent(dataTransfer));

		assert.strictEqual(dataTransfer.data.get(DataTransfers.DOWNLOAD_URL), 'existing');
		assert.strictEqual(dragOut.lastCopy, undefined);
	});

	test('does not offer a partial file when the copy fails', async () => {
		const event = dragEvent();
		dragOut.setData([{ resource: remote('/home/me/project/missing.txt') }], event);

		const { url } = parseDownloadUrl(event.dataTransfer.data.get(DataTransfers.DOWNLOAD_URL));
		assert.strictEqual(await dragOut.lastCopy, undefined);
		assert.strictEqual(await fileService.exists(url), false);
	});

	test('removes the copy of the previous drag when a new drag starts', async () => {
		const first = dragEvent();
		dragOut.setData([{ resource: remote('/home/me/project/notes.txt') }], first);
		const firstCopy = await dragOut.lastCopy;
		assert.ok(firstCopy);

		dragOut.setData([{ resource: remote('/home/me/project/notes.txt') }], dragEvent());
		const secondCopy = await dragOut.lastCopy;
		assert.ok(secondCopy);
		assert.notStrictEqual(secondCopy.toString(), firstCopy.toString());

		// deletion of the previous folder is not awaited
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.strictEqual(await fileService.exists(dirname(firstCopy)), false);
		assert.strictEqual(await fileService.exists(secondCopy), true);
	});
});

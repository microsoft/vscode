/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DataTransfers } from '../../../../../base/browser/dnd.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Schemas } from '../../../../../base/common/network.js';
import { dirname, isEqualOrParent, joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IResourceStat } from '../../../../../platform/dnd/browser/dnd.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { withSelection } from '../../../../../platform/opener/common/opener.js';
import { IRemoteFileDragOutOptions, RemoteFileDragOut } from '../../electron-browser/remoteFileDragOut.js';

/**
 * Behaves like the `DataTransfer` of Chromium, which reports types in lower case.
 */
class TestDataTransfer {
	readonly data = new Map<string, string>();

	get types(): string[] {
		return [...this.data.keys()];
	}

	setData(format: string, value: string): void {
		this.data.set(format.toLowerCase(), value);
	}

	getData(format: string): string {
		return this.data.get(format.toLowerCase()) ?? '';
	}
}

function dragEvent(dataTransfer = new TestDataTransfer()): DragEvent & { dataTransfer: TestDataTransfer } {
	return { dataTransfer } as unknown as DragEvent & { dataTransfer: TestDataTransfer };
}

suite('Files - Remote file drag out', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const remote = (path: string) => URI.from({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+host', path });
	const notes = remote('/home/me/project/notes.txt');
	const tmpDir = URI.file('/tmp');

	let fileService: FileService;
	let privateFolders: URI[];

	setup(async () => {
		fileService = store.add(new FileService(new NullLogService()));
		store.add(fileService.registerProvider(Schemas.vscodeRemote, store.add(new InMemoryFileSystemProvider())));
		store.add(fileService.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));

		await fileService.writeFile(notes, VSBuffer.fromString('remote content'));
		await fileService.createFolder(remote('/home/me/project/src'));
		await fileService.createFolder(tmpDir);

		privateFolders = [];
	});

	function createDragOut(options?: Partial<IRemoteFileDragOutOptions>): RemoteFileDragOut {
		return store.add(new RemoteFileDragOut(tmpDir, {
			createPrivateFolder: async folder => {
				privateFolders.push(folder);
				await fileService.createFolder(folder);
			},
			...options
		}, fileService, new NullLogService()));
	}

	function drag(dragOut: RemoteFileDragOut, resources: IResourceStat[], options?: { disableStandardTransfer: boolean }): URI | undefined {
		const event = dragEvent();
		dragOut.setData(resources, event, options);

		const downloadUrl = event.dataTransfer.getData(DataTransfers.DOWNLOAD_URL);
		if (!downloadUrl) {
			assert.deepStrictEqual(event.dataTransfer.types, []);
			return undefined;
		}

		const [mime, name, ...url] = downloadUrl.split(':');
		const target = URI.parse(url.join(':'));
		assert.deepStrictEqual({ mime, name }, { mime: 'application/octet-stream', name: target.path.split('/').pop() });
		return target;
	}

	test('copies a remote file into a private local folder and offers it as download', async () => {
		const dragOut = createDragOut();
		const target = drag(dragOut, [{ resource: notes }]);

		assert.ok(target);
		assert.strictEqual(target.scheme, Schemas.file);
		assert.strictEqual((await dragOut.lastCopy)?.toString(), target.toString());
		assert.strictEqual(privateFolders.length, 1);
		assert.ok(isEqualOrParent(target, privateFolders[0]));
		assert.strictEqual(dirname(privateFolders[0]).toString(), tmpDir.toString());
		assert.strictEqual((await fileService.readFile(target)).value.toString(), 'remote content');
	});

	test('creates the private folder only once', async () => {
		const dragOut = createDragOut();
		drag(dragOut, [{ resource: notes }]);
		await dragOut.lastCopy;
		drag(dragOut, [{ resource: notes }]);
		await dragOut.lastCopy;

		assert.strictEqual(privateFolders.length, 1);
	});

	test('ignores the selection of a dragged editor', async () => {
		const dragOut = createDragOut();
		const target = drag(dragOut, [{ resource: withSelection(notes, { startLineNumber: 2, startColumn: 1 }) }]);

		assert.strictEqual(target?.path.split('/').pop(), 'notes.txt');
		assert.ok(await dragOut.lastCopy);
	});

	test('uses the first file when folders and files are dragged', async () => {
		const dragOut = createDragOut();
		const target = drag(dragOut, [{ resource: remote('/home/me/project/src'), isDirectory: true }, { resource: notes }]);

		assert.strictEqual(target?.path.split('/').pop(), 'notes.txt');
		assert.ok(await dragOut.lastCopy);
	});

	test('does nothing for local files, folders, resources without a file system or unsafe names', () => {
		const dragOut = createDragOut({ isWindows: true });
		for (const resource of [
			URI.file('/local/file.txt'),
			URI.from({ scheme: 'unknown', path: '/file.txt' }),
			URI.from({ scheme: Schemas.untitled, path: 'Untitled-1' }),
			remote('/home/me/..\\..\\escape.txt'),
			remote('/home/me/con'),
			remote('/home/me/a:b.txt'),
		]) {
			assert.strictEqual(drag(dragOut, [{ resource }]), undefined, resource.toString());
		}
		assert.strictEqual(drag(dragOut, [{ resource: remote('/home/me/project/src'), isDirectory: true }]), undefined);

		assert.strictEqual(dragOut.lastCopy, undefined);
		assert.deepStrictEqual(privateFolders, []);
	});

	test('does nothing when the drag does not transfer files', () => {
		const dragOut = createDragOut();

		assert.strictEqual(drag(dragOut, [{ resource: notes }], { disableStandardTransfer: true }), undefined);
		assert.strictEqual(dragOut.lastCopy, undefined);
	});

	test('keeps a DownloadURL that is already set', () => {
		const dragOut = createDragOut();
		const dataTransfer = new TestDataTransfer();
		dataTransfer.setData(DataTransfers.DOWNLOAD_URL, 'existing');

		dragOut.setData([{ resource: notes }], dragEvent(dataTransfer));

		assert.deepStrictEqual([...dataTransfer.data], [['downloadurl', 'existing']]);
		assert.strictEqual(dragOut.lastCopy, undefined);
	});

	test('does not offer a partial file when the copy fails', async () => {
		const dragOut = createDragOut();
		const target = drag(dragOut, [{ resource: remote('/home/me/project/missing.txt') }]);

		assert.ok(target);
		assert.strictEqual(await dragOut.lastCopy, undefined);
		assert.strictEqual(await fileService.exists(target), false);
	});

	test('removes the copy of the previous drag when a new drag starts', async () => {
		const dragOut = createDragOut();
		drag(dragOut, [{ resource: notes }]);
		const firstCopy = await dragOut.lastCopy;
		assert.ok(firstCopy);

		drag(dragOut, [{ resource: notes }]);
		const secondCopy = await dragOut.lastCopy;
		assert.ok(secondCopy);

		await dragOut.whenCleanedUp;
		assert.deepStrictEqual([await fileService.exists(dirname(firstCopy)), await fileService.exists(secondCopy)], [false, true]);
	});

	test('keeps no copy of a drag that was replaced while copying', async () => {
		const dragOut = createDragOut();
		const first = drag(dragOut, [{ resource: notes }]);
		const firstCopy = dragOut.lastCopy;
		const second = drag(dragOut, [{ resource: notes }]);
		assert.ok(first && second);

		assert.strictEqual(await firstCopy, undefined);
		assert.strictEqual((await dragOut.lastCopy)?.toString(), second.toString());

		await dragOut.whenCleanedUp;
		const children = (await fileService.resolve(privateFolders[0])).children?.map(child => child.resource.toString());
		assert.deepStrictEqual(children, [dirname(second).toString()]);
	});

	test('deletes all copies on shutdown and ignores drags afterwards', async () => {
		const dragOut = createDragOut();
		drag(dragOut, [{ resource: notes }]);
		await dragOut.lastCopy;
		drag(dragOut, [{ resource: notes }]);

		await dragOut.shutdown();

		assert.strictEqual(await fileService.exists(privateFolders[0]), false);
		assert.strictEqual(drag(dragOut, [{ resource: notes }]), undefined);
	});

	test('does not delete a folder it could not create', async () => {
		const dragOut = createDragOut({
			createPrivateFolder: async folder => {
				privateFolders.push(folder);
				await fileService.writeFile(joinPath(folder, 'someone-else.txt'), VSBuffer.fromString('not ours'));
				throw new Error('EEXIST');
			}
		});
		const target = drag(dragOut, [{ resource: notes }]);
		assert.ok(target);
		assert.strictEqual(await dragOut.lastCopy, undefined);

		await dragOut.shutdown();

		assert.strictEqual(await fileService.exists(joinPath(privateFolders[0], 'someone-else.txt')), true);
	});
});

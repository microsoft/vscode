/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { ResourceSet } from '../../../../../base/common/map.js';
import { Schemas } from '../../../../../base/common/network.js';
import { basename, joinPath, relativePath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { FileType, IFileOpenOptions, IStat } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationHandle, NotificationMessage } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { parseDirectoryDiffSource, pathsToDiffToResources, pathsToDirectoryDiffEditor, toDirectoryDiffSource } from '../../../../common/editor/directoryDiff.js';
import { DirectoryMultiDiffSourceResolver } from '../../browser/directoryMultiDiffSourceResolver.js';
import { MultiDiffEditorItem } from '../../browser/multiDiffSourceResolverService.js';

class TestFileSystemProvider extends InMemoryFileSystemProvider {

	readonly unreadable = new ResourceSet();
	readonly symbolicLinks = new ResourceSet();
	readonly withoutSize = new ResourceSet();
	readonly openCounts = new Map<string, number>();
	onOpen: (() => void) | undefined;
	onDidReaddir: (() => Promise<void>) | undefined;

	override async open(resource: URI, options: IFileOpenOptions): Promise<number> {
		if (this.unreadable.has(resource)) {
			throw new Error('No permissions');
		}

		this.openCounts.set(basename(resource), (this.openCounts.get(basename(resource)) ?? 0) + 1);
		this.onOpen?.();

		return super.open(resource, options);
	}

	override async stat(resource: URI): Promise<IStat> {
		const stat = await super.stat(resource);

		return this.withoutSize.has(resource) ? { ...stat, size: 0 } : stat;
	}

	override async readdir(resource: URI): Promise<[string, FileType][]> {
		if (this.unreadable.has(resource)) {
			throw new Error('No permissions');
		}

		const entries = await super.readdir(resource);
		await this.onDidReaddir?.();

		return entries.map(([name, type]) => [name, this.symbolicLinks.has(joinPath(resource, name)) ? type | FileType.SymbolicLink : type]);
	}
}

suite('DirectoryMultiDiffSourceResolver', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const original = URI.from({ scheme: Schemas.inMemory, path: '/diff/left' });
	const modified = URI.from({ scheme: Schemas.inMemory, path: '/diff/right' });

	let fileService: FileService;
	let provider: TestFileSystemProvider;
	let warnings: NotificationMessage[];

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		provider = disposables.add(new TestFileSystemProvider());
		warnings = [];
		disposables.add(fileService.registerProvider(Schemas.inMemory, provider));
		await fileService.createFolder(original);
		await fileService.createFolder(modified);
	});

	function createResolver(): DirectoryMultiDiffSourceResolver {
		return new DirectoryMultiDiffSourceResolver(fileService, new NullLogService(), new class extends TestNotificationService {
			override warn(message: NotificationMessage): INotificationHandle {
				warnings.push(message);
				return super.warn(message);
			}
		}());
	}

	function toRelativePaths(items: readonly MultiDiffEditorItem[]): (string | undefined)[][] {
		return items.map(item => [item.originalUri && relativePath(original, item.originalUri), item.modifiedUri && relativePath(modified, item.modifiedUri)]);
	}

	async function writeFiles(directory: URI, files: Record<string, string>): Promise<void> {
		for (const [path, content] of Object.entries(files)) {
			await fileService.writeFile(joinPath(directory, path), VSBuffer.fromString(content));
		}
	}

	test('resolves the files that differ', async () => {
		await writeFiles(original, {
			'same.txt': 'same',
			'same size.txt': 'one',
			'src/changed.txt': 'before',
			'src/deleted/file.txt': 'deleted',
			'became folder': 'file',
		});
		await writeFiles(modified, {
			'same.txt': 'same',
			'same size.txt': 'two',
			'src/changed.txt': 'after the change',
			'src/added.txt': 'added',
			'became folder/file.txt': 'file',
		});

		const resolver = createResolver();
		const source = toDirectoryDiffSource({ original, modified });
		const { resources } = await resolver.resolveDiffSource(source, CancellationToken.None);

		assert.deepStrictEqual({
			canHandle: [resolver.canHandleUri(source), resolver.canHandleUri(original)],
			resources: resources.value.map(item => ({
				original: item.originalUri && relativePath(original, item.originalUri),
				modified: item.modifiedUri && relativePath(modified, item.modifiedUri),
				isRenamed: item.isRenamed,
			})),
		}, {
			canHandle: [true, false],
			resources: [
				{ original: 'became folder', modified: undefined, isRenamed: false },
				{ original: 'same size.txt', modified: 'same size.txt', isRenamed: false },
				{ original: undefined, modified: 'became folder/file.txt', isRenamed: false },
				{ original: undefined, modified: 'src/added.txt', isRenamed: false },
				{ original: 'src/changed.txt', modified: 'src/changed.txt', isRenamed: false },
				{ original: 'src/deleted/file.txt', modified: undefined, isRenamed: false },
			],
		});
	});

	test('reports files and directories that it cannot compare instead of showing them as changed', async () => {
		const files = {
			'changed.txt': 'before',
			'linked directory/file.txt': 'same',
			'linked file.txt': 'before',
			'unreadable/nested/file.txt': 'same',
			'unreadable.txt': 'same',
		};
		await writeFiles(original, { ...files, 'unreadable deleted.txt': 'deleted' });
		await writeFiles(modified, { ...files, 'changed.txt': 'after', 'linked file.txt': 'after' });
		provider.symbolicLinks.add(joinPath(original, 'linked directory'));
		provider.symbolicLinks.add(joinPath(original, 'linked file.txt'));
		provider.unreadable.add(joinPath(modified, 'unreadable'));
		provider.unreadable.add(joinPath(modified, 'unreadable.txt'));
		provider.unreadable.add(joinPath(original, 'unreadable deleted.txt'));

		const { resources } = await createResolver().resolveDiffSource(toDirectoryDiffSource({ original, modified }), CancellationToken.None);

		assert.deepStrictEqual({ resources: toRelativePaths(resources.value), warnings }, {
			resources: [['changed.txt', 'changed.txt'], ['linked file.txt', 'linked file.txt']],
			warnings: ['Some files and folders were not compared because they cannot be read or are links to folders: linked directory, unreadable, unreadable deleted.txt, unreadable.txt']
		});
	});

	test('compares large files in chunks', async () => {
		const large = 'a'.repeat(2.5 * 1024 * 1024);
		await writeFiles(original, { 'same': large, 'first chunk': large, 'last chunk': large });
		await writeFiles(modified, { 'same': large, 'first chunk': `b${large.substring(1)}`, 'last chunk': `${large.substring(1)}b` });
		provider.openCounts.clear();

		const { resources } = await createResolver().resolveDiffSource(toDirectoryDiffSource({ original, modified }), CancellationToken.None);

		assert.deepStrictEqual({
			resources: toRelativePaths(resources.value),
			opened: Object.fromEntries(provider.openCounts),
		}, {
			resources: [['first chunk', 'first chunk'], ['last chunk', 'last chunk']],
			opened: { 'same': 6, 'first chunk': 2, 'last chunk': 6 }
		});
	});

	test('compares the content of files that report no size', async () => {
		const large = 'a'.repeat(1024 * 1024);
		const files = { 'both': 'same', 'original': 'same', 'modified': 'same', 'empty': '', 'large': large };
		await writeFiles(original, { ...files, 'changed': 'before', 'became empty': 'content', 'large changed': large });
		await writeFiles(modified, { ...files, 'changed': 'after the change', 'became empty': '', 'large changed': `${large}b` });
		for (const name of ['both', 'original', 'changed', 'large', 'large changed']) {
			provider.withoutSize.add(joinPath(original, name));
		}
		for (const name of ['both', 'modified', 'changed']) {
			provider.withoutSize.add(joinPath(modified, name));
		}

		const { resources } = await createResolver().resolveDiffSource(toDirectoryDiffSource({ original, modified }), CancellationToken.None);

		assert.deepStrictEqual(toRelativePaths(resources.value), [['became empty', 'became empty'], ['changed', 'changed'], ['large changed', 'large changed']]);
	});

	test('refreshes the files that differ', async () => {
		await writeFiles(original, { 'fixed.txt': 'before', 'new.txt': 'same' });
		await writeFiles(modified, { 'fixed.txt': 'after', 'new.txt': 'same' });

		const source = await createResolver().resolveDiffSource(toDirectoryDiffSource({ original, modified }), CancellationToken.None);
		const before = toRelativePaths(source.resources.value);
		await writeFiles(modified, { 'fixed.txt': 'before', 'new.txt': 'differs' });
		await source.refresh?.();

		assert.deepStrictEqual({ before, after: toRelativePaths(source.resources.value) }, {
			before: [['fixed.txt', 'fixed.txt']],
			after: [['new.txt', 'new.txt']]
		});
	});

	test('a slow refresh does not replace the result of a later one', async () => {
		const source = await createResolver().resolveDiffSource(toDirectoryDiffSource({ original, modified }), CancellationToken.None);

		const readWithoutNewFile = new DeferredPromise<void>();
		const barrier = new DeferredPromise<void>();
		provider.onDidReaddir = () => {
			provider.onDidReaddir = undefined;
			readWithoutNewFile.complete();
			return barrier.p;
		};
		const slowRefresh = source.refresh?.();
		await readWithoutNewFile.p;
		await writeFiles(original, { 'new.txt': 'new' });
		await writeFiles(modified, { 'new.txt': 'changed' });
		const laterRefresh = source.refresh?.();
		await timeout(10);
		barrier.complete();
		await Promise.all([slowRefresh, laterRefresh]);

		assert.deepStrictEqual(toRelativePaths(source.resources.value), [['new.txt', 'new.txt']]);
	});

	test('stops comparing when cancelled', async () => {
		const files = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`${i}.txt`, 'same']));
		await writeFiles(original, files);
		await writeFiles(modified, files);
		provider.openCounts.clear();
		const cancellation = disposables.add(new CancellationTokenSource());
		provider.onOpen = () => cancellation.cancel();

		await assert.rejects(createResolver().resolveDiffSource(toDirectoryDiffSource({ original, modified }), cancellation.token), new CancellationError());

		assert.deepStrictEqual({ openedAll: provider.openCounts.size === 50, warnings }, { openedAll: false, warnings: [] });
	});

	test('fails when a directory does not exist', async () => {
		const resolver = createResolver();

		await assert.rejects(resolver.resolveDiffSource(toDirectoryDiffSource({ original, modified: joinPath(modified, 'missing') }), CancellationToken.None));
	});

	test('pathsToDirectoryDiffEditor only handles 2 directories', async () => {
		await writeFiles(original, { 'file.txt': 'file' });
		const file = joinPath(original, 'file.txt');
		const toDirectories = async (...paths: { fileUri: URI; type?: FileType }[]) => {
			const directories = parseDirectoryDiffSource((await pathsToDirectoryDiffEditor(paths, fileService))?.multiDiffSource);
			return directories && [directories.original.toString(), directories.modified.toString()];
		};

		assert.deepStrictEqual({
			unknownTypes: await toDirectories({ fileUri: original }, { fileUri: modified }),
			knownTypes: await toDirectories({ fileUri: original, type: FileType.Directory }, { fileUri: modified, type: FileType.Directory }),
			trailingSeparator: await toDirectories({ fileUri: URI.parse(`${original}/`) }, { fileUri: modified }),
			directoryAndFile: await toDirectories({ fileUri: original }, { fileUri: file }),
			directoryAndMissing: await toDirectories({ fileUri: original }, { fileUri: joinPath(original, 'missing') }),
			files: await toDirectories({ fileUri: file }, { fileUri: file }),
			oneDirectory: await toDirectories({ fileUri: original }),
		}, {
			unknownTypes: [original.toString(), modified.toString()],
			knownTypes: [original.toString(), modified.toString()],
			trailingSeparator: [original.toString(), modified.toString()],
			directoryAndFile: undefined,
			directoryAndMissing: undefined,
			files: undefined,
			oneDirectory: undefined,
		});
	});

	test('pathsToDiffToResources returns the resources of the editor that opens', async () => {
		const file = joinPath(original, 'file.txt');
		const missing = joinPath(original, 'missing');
		await writeFiles(original, { 'file.txt': 'file' });
		const toResources = async (...resources: URI[]) => (await pathsToDiffToResources(resources.map(fileUri => ({ fileUri })), fileService)).map(resource => resource.toString());

		assert.deepStrictEqual({
			directories: await toResources(original, modified),
			directoryAndFile: await toResources(modified, file),
			directoryAndMissing: await toResources(modified, missing),
			files: await toResources(file, missing),
		}, {
			directories: [toDirectoryDiffSource({ original, modified }).toString()],
			directoryAndFile: [file.toString()],
			directoryAndMissing: [missing.toString()],
			files: [file.toString(), missing.toString()],
		});
	});
});

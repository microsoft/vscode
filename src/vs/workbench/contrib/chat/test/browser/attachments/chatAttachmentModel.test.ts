/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { timeout } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { isLinux } from '../../../../../../base/common/platform.js';
import { extUriIgnorePathCase } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { isLocation } from '../../../../../../editor/common/languages.js';
import { FileChangesEvent, FileChangeType, FileSystemProviderCapabilities, IFileOpenOptions, IFileOverwriteOptions, IFileService, IFileSystemWatcher } from '../../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { UriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentityService.js';
import { ISharedWebContentExtractorService } from '../../../../../../platform/webContentExtractor/common/webContentExtractor.js';
import { IWorkingCopyFileService, WorkingCopyFileService } from '../../../../../services/workingCopy/common/workingCopyFileService.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { ChatAttachmentModel } from '../../../browser/attachments/chatAttachmentModel.js';
import { IChatAttachmentResolveService } from '../../../browser/attachments/chatAttachmentResolveService.js';
import { getMovedResource } from '../../../common/attachments/chatAttachmentMove.js';
import { IChatRequestVariableEntry } from '../../../common/attachments/chatVariableEntries.js';

suite('ChatAttachmentModel', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** A file service whose watchers report only what a test tells them to. */
	class TestFileService extends FileService {
		readonly watchers = new Map<string, Emitter<FileChangesEvent>>();

		override createWatcher(resource: URI): IFileSystemWatcher {
			const emitter = new Emitter<FileChangesEvent>();
			this.watchers.set(resource.path, emitter);
			return {
				onDidChange: emitter.event,
				dispose: () => {
					emitter.dispose();
					if (this.watchers.get(resource.path) === emitter) {
						this.watchers.delete(resource.path);
					}
				},
			};
		}

		/** Reports a resource as deleted to the watcher of `watched`, as the file watcher does when it is deleted or moved. */
		reportDeleted(watched: URI, deleted = watched): void {
			this.watchers.get(watched.path)?.fire(new FileChangesEvent([{ resource: deleted, type: FileChangeType.DELETED }], !isLinux));
		}
	}

	class TestFileSystemProvider extends InMemoryFileSystemProvider {
		failRename = false;

		constructor(private readonly _ignorePathCasing: boolean) {
			super();
		}

		override get capabilities(): FileSystemProviderCapabilities {
			return this._ignorePathCasing ? super.capabilities & ~FileSystemProviderCapabilities.PathCaseSensitive : super.capabilities;
		}

		override async rename(from: URI, to: URI, opts: IFileOverwriteOptions): Promise<void> {
			if (this.failRename) {
				throw new Error('rename failed');
			}
			return super.rename(from, to, opts);
		}
	}

	function file(path: string): URI {
		return URI.file(path);
	}

	async function createModel(files: string[], ignorePathCasing = false) {
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const fileService = disposables.add(new TestFileService(new NullLogService()));
		const provider = disposables.add(new TestFileSystemProvider(ignorePathCasing));
		disposables.add(fileService.registerProvider(Schemas.file, provider));
		for (const path of files) {
			await fileService.writeFile(file(path), VSBuffer.fromString(path));
		}
		instantiationService.stub(IFileService, fileService);
		instantiationService.stub(IUriIdentityService, disposables.add(new UriIdentityService(fileService)));
		const workingCopyFileService = disposables.add(instantiationService.createInstance(WorkingCopyFileService));
		instantiationService.stub(IWorkingCopyFileService, workingCopyFileService);
		instantiationService.stub(ISharedWebContentExtractorService, new class extends mock<ISharedWebContentExtractorService>() { });
		instantiationService.stub(IChatAttachmentResolveService, new class extends mock<IChatAttachmentResolveService>() {
			override countDirectoryImages(): Promise<number> { return new Promise(() => { }); }
		});

		const model = disposables.add(instantiationService.createInstance(ChatAttachmentModel));
		const events: string[] = [];
		disposables.add(model.onDidMoveResource(e => events.push(`renamed ${[...e.renamed].map(([from, to]) => `${from} -> ${to}`).join(', ')}`)));
		disposables.add(model.onDidChange(e => events.push(`deleted ${e.deleted.join(', ')}; added ${e.added.map(entry => entry.id).join(', ')}; updated ${e.updated.map(entry => entry.id).join(', ')}`)));
		// The model's own listeners, which were added first, know of the operation by now.
		let onWillMove: (() => void | Promise<void>) | undefined;
		disposables.add(workingCopyFileService.onWillRunWorkingCopyFileOperation(e => e.waitUntil(Promise.resolve(onWillMove?.()))));

		return {
			model,
			fileService,
			provider,
			events,
			/** Moves a resource as the Explorer does, along with any `others`. */
			move: async (source: string, target: string | URI, options?: { overwrite?: boolean; onWillMove?: () => void | Promise<void>; others?: [string | URI, URI][] }) => {
				onWillMove = options?.onWillMove;
				try {
					await workingCopyFileService.move([
						{ file: { source: file(source), target: URI.isUri(target) ? target : file(target) }, overwrite: options?.overwrite },
						...(options?.others ?? []).map(([source, target]) => ({ file: { source: URI.isUri(source) ? source : file(source), target }, overwrite: options?.overwrite })),
					], CancellationToken.None);
					return 'moved';
				} catch {
					return 'failed';
				} finally {
					onWillMove = undefined;
					// Whether what was reported as deleted is gone is checked once the move ended.
					await timeout(0);
				}
			},
			/** What each attachment sends, and the files that are watched for it. */
			state: () => ({
				attachments: model.attachments.map(describe),
				watched: [...fileService.watchers.keys()].sort(),
			}),
		};
	}

	function describe(entry: IChatRequestVariableEntry): string {
		const value = isLocation(entry.value) ? `${entry.value.uri.path}@${Range.lift(entry.value.range)}` : URI.isUri(entry.value) ? entry.value.path : String(entry.value);
		return `${entry.kind} ${entry.name} ${value} (${entry.id})${entry.range ? ' in prompt' : ''}`;
	}

	test('attached files and folders follow a move, each in its place', async () => {
		const { model, move, state, events } = await createModel(['/ws/a.ts', '/ws/dir/b.ts', '/ws/dir/c.ts', '/ws/keep.ts']);
		await model.addFile(file('/ws/a.ts'));
		await model.addFile(file('/ws/keep.ts'));
		await model.addFile(file('/ws/a.ts'), new Range(1, 1, 2, 1));
		model.addFolder(file('/ws/dir'));
		await model.addFile(file('/ws/dir/b.ts'));
		// The prompt refers to this file.
		model.addContext({ kind: 'file', id: file('/ws/dir/c.ts').toString(), name: 'file:c.ts', value: file('/ws/dir/c.ts'), range: { start: 0, endExclusive: 10 } });
		// An attachment that is not a file keeps a value that happens to be a moved resource.
		model.addContext({ kind: 'generic', id: 'generic', name: 'generic', value: file('/ws/a.ts') });

		const results = [await move('/ws/a.ts', '/ws/renamed.ts'), await move('/ws/dir', '/ws/moved')];

		assert.deepStrictEqual({ results, ...state(), events: events.slice(-4) }, {
			results: ['moved', 'moved'],
			attachments: [
				'file renamed.ts /ws/renamed.ts (file:///ws/renamed.ts)',
				'file keep.ts /ws/keep.ts (file:///ws/keep.ts)',
				'file renamed.ts /ws/renamed.ts@[1,1 -> 2,1] (file:///ws/renamed.ts[1,1 -> 2,1])',
				'directory moved /ws/moved (file:///ws/moved)',
				'file b.ts /ws/moved/b.ts (file:///ws/moved/b.ts)',
				'file file:c.ts /ws/moved/c.ts (file:///ws/moved/c.ts) in prompt',
				'generic generic /ws/a.ts (generic)',
			],
			watched: ['/ws/a.ts', '/ws/keep.ts', '/ws/moved', '/ws/moved/b.ts', '/ws/moved/c.ts', '/ws/renamed.ts'],
			events: [
				'renamed file:///ws/a.ts -> file:///ws/renamed.ts, file:///ws/a.ts[1,1 -> 2,1] -> file:///ws/renamed.ts[1,1 -> 2,1]',
				'deleted file:///ws/a.ts, file:///ws/a.ts[1,1 -> 2,1]; added file:///ws/renamed.ts, file:///ws/renamed.ts[1,1 -> 2,1]; updated ',
				'renamed file:///ws/dir -> file:///ws/moved, file:///ws/dir/b.ts -> file:///ws/moved/b.ts, file:///ws/dir/c.ts -> file:///ws/moved/c.ts',
				'deleted file:///ws/dir, file:///ws/dir/b.ts, file:///ws/dir/c.ts; added file:///ws/moved, file:///ws/moved/b.ts, file:///ws/moved/c.ts; updated ',
			],
		});
	});

	test('a move wins over the deletion that the file watcher reports first, unlike a deletion', async () => {
		const { model, fileService, move, state } = await createModel(['/ws/a.ts', '/ws/b.ts']);
		await model.addFile(file('/ws/a.ts'));
		// The selection that the prompt refers to keeps its id when its file is moved.
		model.addContext({ kind: 'file', id: 'vscode.selection', name: 'file:b.ts:1-2', value: { uri: file('/ws/b.ts'), range: new Range(1, 1, 2, 1) }, range: { start: 0, endExclusive: 10 } });

		const results = [
			await move('/ws/a.ts', '/ws/renamed.ts', { onWillMove: () => fileService.reportDeleted(file('/ws/a.ts')) }),
			await move('/ws/b.ts', '/ws/selected.ts', { onWillMove: () => fileService.reportDeleted(file('/ws/b.ts')) }),
		];
		const moved = state();
		fileService.reportDeleted(file('/ws/renamed.ts'));

		assert.deepStrictEqual({ results, moved, deleted: state() }, {
			results: ['moved', 'moved'],
			moved: {
				attachments: ['file renamed.ts /ws/renamed.ts (file:///ws/renamed.ts)', 'file file:b.ts:1-2 /ws/selected.ts@[1,1 -> 2,1] (vscode.selection) in prompt'],
				watched: ['/ws/renamed.ts', '/ws/selected.ts'],
			},
			deleted: {
				attachments: ['file file:b.ts:1-2 /ws/selected.ts@[1,1 -> 2,1] (vscode.selection) in prompt'],
				watched: ['/ws/selected.ts'],
			},
		});
	});

	test('a move that fails leaves the attachment as it is, unless the file is gone', async () => {
		const { model, fileService, provider, move, state } = await createModel(['/ws/a.ts', '/ws/b.ts']);
		await model.addFile(file('/ws/a.ts'));
		await model.addFile(file('/ws/b.ts'));
		provider.failRename = true;

		// A deletion that is reported while the move is under way counts when the file is gone.
		const kept = [await move('/ws/a.ts', '/ws/renamed.ts', { onWillMove: () => fileService.reportDeleted(file('/ws/a.ts')) }), state()];
		const gone = [await move('/ws/a.ts', '/ws/renamed.ts', {
			onWillMove: async () => {
				await fileService.del(file('/ws/a.ts'));
				fileService.reportDeleted(file('/ws/a.ts'));
			}
		}), state()];

		assert.deepStrictEqual({ kept, gone }, {
			kept: ['failed', { attachments: ['file a.ts /ws/a.ts (file:///ws/a.ts)', 'file b.ts /ws/b.ts (file:///ws/b.ts)'], watched: ['/ws/a.ts', '/ws/b.ts'] }],
			gone: ['failed', { attachments: ['file b.ts /ws/b.ts (file:///ws/b.ts)'], watched: ['/ws/b.ts'] }],
		});
	});

	test('a file that is moved onto an attached file is attached once', async () => {
		const { model, fileService, move, state, events } = await createModel(['/ws/a.ts', '/ws/b.ts']);
		await model.addFile(file('/ws/a.ts'));
		await model.addFile(file('/ws/b.ts'));

		// The file that the move replaces is reported as deleted while it is replaced.
		const result = await move('/ws/a.ts', '/ws/b.ts', { overwrite: true, onWillMove: () => fileService.reportDeleted(file('/ws/b.ts')) });
		// Attaching the moved file again does not duplicate it either.
		await model.addFile(file('/ws/b.ts'));

		assert.deepStrictEqual({ result, ...state(), events: events.slice(-2) }, {
			result: 'moved',
			attachments: ['file b.ts /ws/b.ts (file:///ws/b.ts)'],
			watched: ['/ws/b.ts'],
			events: [
				'renamed file:///ws/a.ts -> file:///ws/b.ts',
				'deleted file:///ws/a.ts; added ; updated ',
			],
		});
	});

	test('an attachment follows a move to another file system, and a folder that is spelled in another case', async () => {
		const { model, fileService, move, state } = await createModel(['/ws/a.ts', '/ws/b.ts', '/ws/c.ts']);
		// Moving to another file system copies the file and then deletes it, which fails for one of the files here.
		const other = store.add(new class extends InMemoryFileSystemProvider {
			override async open(resource: URI, opts: IFileOpenOptions): Promise<number> {
				if (resource.path === '/c.ts') {
					throw new Error('write failed');
				}
				return super.open(resource, opts);
			}
		});
		store.add(fileService.registerProvider('other', other));
		const target = (path: string) => URI.from({ scheme: 'other', path });
		await model.addFile(file('/ws/a.ts'));
		await model.addFile(file('/ws/b.ts'));
		await model.addFile(file('/ws/c.ts'));

		const results = [
			await move('/ws/a.ts', target('/a.ts')),
			await move('/ws/b.ts', target('/b.ts'), { others: [['/ws/c.ts', target('/c.ts')]] }),
		];

		assert.deepStrictEqual({
			results,
			...state(),
			otherCase: getMovedResource(file('/ws/Dir/a.ts'), file('/ws/dir'), file('/ws/moved'), extUriIgnorePathCase)?.path,
		}, {
			results: ['moved', 'failed'],
			attachments: ['file a.ts /a.ts (other:/a.ts)', 'file b.ts /b.ts (other:/b.ts)', 'file c.ts /ws/c.ts (file:///ws/c.ts)'],
			watched: ['/ws/c.ts'],
			otherCase: '/ws/moved/a.ts',
		});
	});

	test('an attachment follows a move to another file system and the moves of the same operation that come after it', async () => {
		const { model, fileService, move, state } = await createModel(['/ws/a.ts', '/ws/dir/x.ts', '/ws/dir/keep.ts']);
		store.add(fileService.registerProvider('other', store.add(new InMemoryFileSystemProvider())));
		const target = (path: string) => URI.from({ scheme: 'other', path });
		await fileService.writeFile(target('/b.ts'), VSBuffer.fromString('b'));
		await model.addFile(file('/ws/a.ts'));
		await model.addFile(file('/ws/dir/x.ts'));
		await model.addFile(file('/ws/dir/keep.ts'));

		// The file is copied onto another one that is then renamed, and a file of the copied folder is renamed in it.
		const results = [
			await move('/ws/a.ts', target('/b.ts'), { overwrite: true, others: [[target('/b.ts'), target('/c.ts')]] }),
			await move('/ws/dir', target('/dir'), { others: [[target('/dir/x.ts'), target('/dir/y.ts')]] }),
		];

		assert.deepStrictEqual({ results, ...state() }, {
			results: ['moved', 'moved'],
			attachments: ['file c.ts /c.ts (other:/c.ts)', 'file y.ts /dir/y.ts (other:/dir/y.ts)', 'file keep.ts /dir/keep.ts (other:/dir/keep.ts)'],
			watched: [],
		});
	});

	test('the moves of an operation that come after a move to another file system leave the moved file where that took it', async () => {
		const { model, fileService, move, state } = await createModel(['/ws/a.ts', '/ws/c.ts', '/ws/src/d.ts', '/ws/src/e.ts', '/ws/f.ts']);
		store.add(fileService.registerProvider('other', store.add(new InMemoryFileSystemProvider())));
		const target = (path: string) => URI.from({ scheme: 'other', path });
		await fileService.writeFile(target('/g.ts'), VSBuffer.fromString('g'));
		await fileService.writeFile(target('/x.ts'), VSBuffer.fromString('x'));
		await model.addFile(file('/ws/a.ts'));
		await model.addFile(file('/ws/c.ts'));
		await model.addFile(file('/ws/src/d.ts'));
		await model.addFile(file('/ws/f.ts'));

		const results = [
			// Another file takes the place of the one that was moved away.
			await move('/ws/a.ts', target('/b.ts'), { overwrite: true, others: [['/ws/c.ts', file('/ws/a.ts')]] }),
			// The folder that the file was in is renamed.
			await move('/ws/src/d.ts', target('/d.ts'), { others: [['/ws/src', file('/ws/archive')]] }),
			// The file moves on to the first file system, and another file takes its place on the other one.
			await move('/ws/f.ts', target('/g.ts'), { overwrite: true, others: [[target('/g.ts'), file('/ws/h.ts')], [target('/x.ts'), target('/g.ts')]] }),
		];

		assert.deepStrictEqual({ results, ...state() }, {
			results: ['moved', 'moved', 'moved'],
			attachments: ['file b.ts /b.ts (other:/b.ts)', 'file a.ts /ws/a.ts (file:///ws/a.ts)', 'file d.ts /d.ts (other:/d.ts)', 'file h.ts /ws/h.ts (file:///ws/h.ts)'],
			watched: ['/ws/a.ts', '/ws/h.ts'],
		});
	});

	test('replacing a folder keeps the attachments that the move puts a file in the place of', async () => {
		const { model, fileService, move, state } = await createModel(['/ws/src/dir/a.ts', '/ws/src/dir/kind/b.ts', '/ws/dst/dir/a.ts', '/ws/dst/dir/old.ts', '/ws/dst/dir/kind']);
		await model.addFile(file('/ws/dst/dir/a.ts'));
		await model.addFile(file('/ws/dst/dir/old.ts'));
		// The move puts a folder in the place of this file.
		await model.addFile(file('/ws/dst/dir/kind'));

		const result = await move('/ws/src/dir', '/ws/dst/dir', {
			overwrite: true,
			onWillMove: () => {
				fileService.reportDeleted(file('/ws/dst/dir/a.ts'));
				fileService.reportDeleted(file('/ws/dst/dir/old.ts'));
				fileService.reportDeleted(file('/ws/dst/dir/kind'));
			}
		});

		assert.deepStrictEqual({ result, ...state() }, {
			result: 'moved',
			attachments: ['file a.ts /ws/dst/dir/a.ts (file:///ws/dst/dir/a.ts)'],
			watched: ['/ws/dst/dir/a.ts'],
		});
	});

	test('a file that is moved onto an attached file that is spelled in another case is attached once', async () => {
		const { model, move, state } = await createModel(['/ws/src/Foo.ts', '/ws/dst/foo.ts'], true);
		await model.addFile(file('/ws/src/Foo.ts'));
		await model.addFile(file('/ws/dst/foo.ts'));

		const result = await move('/ws/src/Foo.ts', '/ws/dst/Foo.ts');
		// Attaching the file as the move spells it does not duplicate it.
		await model.addFile(file('/ws/dst/Foo.ts'));

		assert.deepStrictEqual({ result, ...state() }, {
			result: 'moved',
			attachments: ['file Foo.ts /ws/dst/Foo.ts (file:///ws/dst/Foo.ts)'],
			watched: ['/ws/dst/Foo.ts'],
		});
	});

	test('a folder that is moved onto an attached file takes its place', async () => {
		const { model, move, state } = await createModel(['/ws/src/config/a.ts', '/ws/dst/config']);
		model.addFolder(file('/ws/src/config'));
		await model.addFile(file('/ws/dst/config'));

		const result = await move('/ws/src/config', '/ws/dst/config', { overwrite: true });

		assert.deepStrictEqual({ result, ...state() }, {
			result: 'moved',
			attachments: ['directory config /ws/dst/config (file:///ws/dst/config)'],
			watched: ['/ws/dst/config'],
		});
	});

	test('what a move replaces stays attached only as what it still is', async () => {
		const { model, move, state } = await createModel(['/ws/src/config/a.ts', '/ws/dst/config', '/ws/src/logo.png', '/ws/dst/logo.png', '/ws/src/a.ts', '/ws/dst/a.ts']);
		// A folder takes the place of this file.
		await model.addFile(file('/ws/dst/config'));
		// The snapshot of an image is not the file that is moved onto the image, which takes another id.
		model.addContext({ kind: 'image', id: file('/ws/dst/logo.png').toString(), name: 'logo.png', value: new Uint8Array([1]) });
		model.addContext({ kind: 'file', id: file('/ws/src/logo.png').toString(), name: 'file:logo.png', value: file('/ws/src/logo.png'), range: { start: 0, endExclusive: 10 } });
		// A file that the prompt refers to is moved onto a file that was attached.
		model.addContext({ kind: 'file', id: file('/ws/src/a.ts').toString(), name: 'file:a.ts', value: file('/ws/src/a.ts'), range: { start: 11, endExclusive: 20 } });
		await model.addFile(file('/ws/dst/a.ts'));

		// What else refers to the moved file does not take the id of the snapshot either, nor that of one that can come back.
		const reserved: boolean[] = [];
		store.add(model.onDidMoveResource(e => reserved.push(e.isReservedId(file('/ws/dst/logo.png').toString()) && e.isReservedId('restorable'))));
		const restorable = model.registerReservedIdProvider(() => ['restorable']);

		const results = [
			await move('/ws/src/config', '/ws/dst/config', { overwrite: true }),
			await move('/ws/src/logo.png', '/ws/dst/logo.png', { overwrite: true }),
			await move('/ws/src/a.ts', '/ws/dst/a.ts', { overwrite: true }),
		];

		restorable.dispose();
		results.push(await move('/ws/dst/a.ts', '/ws/dst/b.ts'));

		assert.deepStrictEqual({ results, reserved, ...state() }, {
			results: ['moved', 'moved', 'moved', 'moved'],
			reserved: [true, true, true, false],
			attachments: [
				'image logo.png 1 (file:///ws/dst/logo.png)',
				'file file:logo.png /ws/dst/logo.png (vscode.file/file:///ws/dst/logo.png) in prompt',
				'file b.ts /ws/dst/b.ts (file:///ws/dst/b.ts)',
			],
			watched: ['/ws/dst/b.ts', '/ws/dst/logo.png'],
		});
	});
});

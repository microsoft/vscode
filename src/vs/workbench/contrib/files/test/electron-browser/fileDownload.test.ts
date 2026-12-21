/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Schemas } from '../../../../../base/common/network.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ISaveDialogOptions } from '../../../../../platform/dialogs/common/dialogs.js';
import { FileSystemProviderCapabilities, FileType, IFileCopyProgressCallback, IFileOverwriteOptions, IFileService } from '../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { UriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentityService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { WorkingCopyFileService } from '../../../../services/workingCopy/common/workingCopyFileService.js';
import { IWorkingCopyService, WorkingCopyService } from '../../../../services/workingCopy/common/workingCopyService.js';
import { IProgress, IProgressCompositeOptions, IProgressDialogOptions, IProgressNotificationOptions, IProgressOptions, IProgressService, IProgressStep, IProgressWindowOptions, ProgressLocation } from '../../../../../platform/progress/common/progress.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ResourceFileEdit } from '../../../../../editor/browser/services/bulkEditService.js';
import { FileDownload } from '../../browser/fileImportExport.js';
import { IExplorerService } from '../../browser/files.js';
import { ExplorerItem } from '../../common/explorerModel.js';
import { NullFilesConfigurationService } from '../../../../test/common/workbenchTestServices.js';
import { TestFileDialogService, TestPathService } from '../../../../test/browser/workbenchTestServices.js';

class TestTransferProgressService implements IProgressService {

	declare readonly _serviceBrand: undefined;

	readonly steps: IProgressStep[] = [];

	onDidCancel: (() => void) | undefined = undefined;

	withProgress(
		options: IProgressOptions | IProgressDialogOptions | IProgressWindowOptions | IProgressNotificationOptions | IProgressCompositeOptions,
		task: (progress: IProgress<IProgressStep>) => Promise<any>,
		onDidCancel?: () => void
	): Promise<any> {
		if (options.location === ProgressLocation.Window) {
			this.onDidCancel = onDidCancel;

			return task({ report: step => this.steps.push(step) });
		}

		return task({ report: () => { } });
	}
}

class TestDownloadFileDialogService extends TestFileDialogService {

	private saveDialogResults: (URI | undefined)[] = [];

	onSaveDialog: (() => void) | undefined = undefined;

	setSaveDialogResult(...results: (URI | undefined)[]): void {
		this.saveDialogResults = results;
	}

	override showSaveDialog(_options: ISaveDialogOptions): Promise<URI | undefined> {
		this.onSaveDialog?.();

		return Promise.resolve(this.saveDialogResults.length > 1 ? this.saveDialogResults.shift() : this.saveDialogResults[0]);
	}
}

suite('Files - FileDownload', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const sourceScheme = 'vscodedownloadtest';

	let fileService: IFileService;
	let progressService: TestTransferProgressService;
	let dialogService: TestDownloadFileDialogService;
	let download: FileDownload;

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));

		disposables.add(fileService.registerProvider(sourceScheme, disposables.add(new InMemoryFileSystemProvider())));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));

		// Forward bulk edits to the file service directly, passing the byte
		// progress along, so that the explorer specific undo and working copy
		// handling is kept out of the test.
		const explorerService = new class extends mock<IExplorerService>() {
			override async applyBulkEdit(edits: ResourceFileEdit[], options: { undoLabel: string; progressLabel: string; token?: CancellationToken; fileProgress?: IFileCopyProgressCallback }): Promise<void> {
				for (const edit of edits) {
					await fileService.copy(edit.oldResource!, edit.newResource!, edit.options?.overwrite, options.token, options.fileProgress);
				}
			}
		};

		progressService = new TestTransferProgressService();
		dialogService = new TestDownloadFileDialogService(new TestPathService());
		download = new FileDownload(fileService, explorerService, progressService, new NullLogService(), dialogService, disposables.add(new InMemoryStorageService()));

		await fileService.createFolder(URI.from({ scheme: sourceScheme, path: '/folder/sub' }));
		await fileService.writeFile(URI.from({ scheme: sourceScheme, path: '/folder/a.txt' }), VSBuffer.fromString('a'.repeat(100)));
		await fileService.writeFile(URI.from({ scheme: sourceScheme, path: '/folder/b.txt' }), VSBuffer.fromString('b'.repeat(200)));
		await fileService.writeFile(URI.from({ scheme: sourceScheme, path: '/folder/sub/c.txt' }), VSBuffer.fromString('c'.repeat(300)));
	});

	function createExplorerItem(resource: URI, isDirectory: boolean): ExplorerItem {
		return new ExplorerItem(resource, fileService, new TestConfigurationService(), NullFilesConfigurationService, undefined, isDirectory);
	}

	test('downloads a folder and reports overall progress', async () => {
		const destination = URI.file('/downloads/folder');
		dialogService.setSaveDialogResult(destination);

		await download.download([createExplorerItem(URI.from({ scheme: sourceScheme, path: '/folder' }), true)]);

		// All files have been copied to the destination
		const stat = await fileService.resolve(destination);
		assert.deepStrictEqual(stat.children?.map(child => child.name).sort(), ['a.txt', 'b.txt', 'sub']);
		assert.strictEqual((await fileService.readFile(joinPath(destination, 'sub/c.txt'))).value.toString(), 'c'.repeat(300));

		// Progress was reported with file counts and overall increments
		const lastStep = progressService.steps[progressService.steps.length - 1];
		assert.ok(typeof lastStep.message === 'string' && lastStep.message.startsWith('3 of 3 files'), `Unexpected last progress message: ${lastStep.message}`);
		assert.strictEqual(progressService.steps.reduce((sum, step) => sum + (step.increment ?? 0), 0), 100);
	});

	test('downloads a single file', async () => {
		const destination = URI.file('/downloads/a.txt');
		dialogService.setSaveDialogResult(destination);

		await download.download([createExplorerItem(URI.from({ scheme: sourceScheme, path: '/folder/a.txt' }), false)]);

		assert.strictEqual((await fileService.readFile(destination)).value.toString(), 'a'.repeat(100));

		const lastStep = progressService.steps[progressService.steps.length - 1];
		assert.strictEqual(lastStep.message, 'a.txt');
	});

	test('downloads a single large file with byte progress', async () => {
		await fileService.writeFile(URI.from({ scheme: sourceScheme, path: '/folder/large.bin' }), VSBuffer.fromString('x'.repeat(2 * 1024 * 1024)));

		const destination = URI.file('/downloads/large.bin');
		dialogService.setSaveDialogResult(destination);

		await download.download([createExplorerItem(URI.from({ scheme: sourceScheme, path: '/folder/large.bin' }), false)]);

		assert.strictEqual((await fileService.readFile(destination)).value.byteLength, 2 * 1024 * 1024);

		// A single large file reports the transferred bytes, not file counts
		const lastStep = progressService.steps[progressService.steps.length - 1];
		assert.ok(typeof lastStep.message === 'string' && /^large\.bin \(.+ of .+, .+\/s\)$/.test(lastStep.message), `Unexpected last progress message: ${lastStep.message}`);
		assert.strictEqual(progressService.steps.reduce((sum, step) => sum + (step.increment ?? 0), 0), 100);
	});

	test('downloads multiple sources with one aggregated progress', async () => {
		const destinationA = URI.file('/downloads/a.txt');
		const destinationB = URI.file('/downloads/b.txt');
		dialogService.setSaveDialogResult(destinationA, destinationB);

		await download.download([
			createExplorerItem(URI.from({ scheme: sourceScheme, path: '/folder/a.txt' }), false),
			createExplorerItem(URI.from({ scheme: sourceScheme, path: '/folder/b.txt' }), false)
		]);

		assert.strictEqual((await fileService.readFile(destinationA)).value.toString(), 'a'.repeat(100));
		assert.strictEqual((await fileService.readFile(destinationB)).value.toString(), 'b'.repeat(200));

		// Increments accumulate to exactly 100 across the whole selection,
		// not per source
		const lastStep = progressService.steps[progressService.steps.length - 1];
		assert.ok(typeof lastStep.message === 'string' && lastStep.message.startsWith('2 of 2 files'), `Unexpected last progress message: ${lastStep.message}`);
		assert.strictEqual(progressService.steps.reduce((sum, step) => sum + (step.increment ?? 0), 0), 100);
	});

	test('downloads a folder nested deeper than the resolve limit', async () => {
		let deep = URI.from({ scheme: sourceScheme, path: '/folder/deep' });
		for (let i = 0; i < 25; i++) {
			deep = joinPath(deep, `d${i}`);
		}
		await fileService.createFolder(deep);
		await fileService.writeFile(joinPath(deep, 'leaf.txt'), VSBuffer.fromString('deep'));

		const destination = URI.file('/downloads/folder');
		dialogService.setSaveDialogResult(destination);

		// must terminate: the size resolution limits concurrent resolves
		// and would deadlock on deep trees if the recursion itself were
		// queued through the limiter
		await download.download([createExplorerItem(URI.from({ scheme: sourceScheme, path: '/folder' }), true)]);

		let copiedLeaf = joinPath(destination, 'deep');
		for (let i = 0; i < 25; i++) {
			copiedLeaf = joinPath(copiedLeaf, `d${i}`);
		}
		assert.strictEqual((await fileService.readFile(joinPath(copiedLeaf, 'leaf.txt'))).value.toString(), 'deep');
	});

	test('cancelling the remaining destination prompt downloads nothing', async () => {
		const destinationA = URI.file('/downloads/a.txt');
		dialogService.setSaveDialogResult(destinationA, undefined);

		await download.download([
			createExplorerItem(URI.from({ scheme: sourceScheme, path: '/folder/a.txt' }), false),
			createExplorerItem(URI.from({ scheme: sourceScheme, path: '/folder/b.txt' }), false)
		]);

		// Cancelling any save dialog cancels the entire download (#86100),
		// also for destinations that were already picked
		assert.strictEqual(await fileService.exists(destinationA), false);
	});

	test('cancelling the download while a destination prompt is open downloads nothing', async () => {
		const destinationA = URI.file('/downloads/a.txt');
		const destinationB = URI.file('/downloads/b.txt');
		dialogService.setSaveDialogResult(destinationA, destinationB);

		let prompts = 0;
		dialogService.onSaveDialog = () => {
			prompts++;
			progressService.onDidCancel?.(); // the user cancels the download from the progress UI while the dialog is open
		};

		await download.download([
			createExplorerItem(URI.from({ scheme: sourceScheme, path: '/folder/a.txt' }), false),
			createExplorerItem(URI.from({ scheme: sourceScheme, path: '/folder/b.txt' }), false)
		]);

		assert.deepStrictEqual({
			prompts,
			downloadedA: await fileService.exists(destinationA),
			downloadedB: await fileService.exists(destinationB)
		}, {
			prompts: 1, // no further prompts after the cancellation
			downloadedA: false,
			downloadedB: false
		});
	});

	test('downloading the same source to two destinations credits its bytes exactly twice', async () => {
		const destinationA = URI.file('/downloads/a1.txt');
		const destinationB = URI.file('/downloads/a2.txt');
		dialogService.setSaveDialogResult(destinationA, destinationB);

		await download.download([
			createExplorerItem(URI.from({ scheme: sourceScheme, path: '/folder/a.txt' }), false),
			createExplorerItem(URI.from({ scheme: sourceScheme, path: '/folder/a.txt' }), false)
		]);

		assert.strictEqual((await fileService.readFile(destinationA)).value.toString(), 'a'.repeat(100));
		assert.strictEqual((await fileService.readFile(destinationB)).value.toString(), 'a'.repeat(100));

		// The repeated source must count towards the aggregate once per
		// destination: never negative and settling at exactly 100
		assert.ok(progressService.steps.every(step => (step.increment ?? 0) >= 0), 'Unexpected negative progress increment');
		assert.strictEqual(progressService.steps.reduce((sum, step) => sum + (step.increment ?? 0), 0), 100);
	});

	test('a provider-native download resolves no sizes and reports indeterminate progress', async () => {
		const nativeScheme = 'vscodedownloadnativetest';

		let sourceReaddirCalls = 0;
		const provider = disposables.add(new class extends InMemoryFileSystemProvider {
			override get capabilities() { return super.capabilities | FileSystemProviderCapabilities.FileFolderCopy; }

			async copy(from: URI, to: URI, opts: IFileOverwriteOptions): Promise<void> {
				if ((await this.stat(from)).type === FileType.Directory) {
					await this.mkdir(to);
					for (const [name] of await super.readdir(from)) {
						await this.copy(joinPath(from, name), joinPath(to, name), opts);
					}
				} else {
					await this.writeFile(to, await this.readFile(from), { create: true, overwrite: opts.overwrite, unlock: false, atomic: false });
				}
			}

			override async readdir(resource: URI): Promise<[string, FileType][]> {
				if (resource.path.startsWith('/native')) {
					sourceReaddirCalls++; // only the progress-only size resolution reads the source tree
				}

				return super.readdir(resource);
			}
		}());
		disposables.add(fileService.registerProvider(nativeScheme, provider));

		const folder = URI.from({ scheme: nativeScheme, path: '/native' });
		await fileService.createFolder(joinPath(folder, 'sub'));
		await fileService.writeFile(joinPath(folder, 'file.txt'), VSBuffer.fromString('n'.repeat(100)));

		const destination = URI.from({ scheme: nativeScheme, path: '/downloads/native' });
		dialogService.setSaveDialogResult(destination);
		sourceReaddirCalls = 0;

		await download.download([createExplorerItem(folder, true)]);

		assert.strictEqual((await fileService.readFile(joinPath(destination, 'file.txt'))).value.toString(), 'n'.repeat(100));

		// The provider copies natively: the source tree must not be walked for
		// progress-only sizing and the reported progress stays indeterminate
		assert.strictEqual(sourceReaddirCalls, 0);
		assert.ok(progressService.steps.every(step => step.increment === undefined && step.total === undefined), 'Unexpected determinate progress for a native transfer');
	});

	test('downloads through the real working copy file service and reports the same aggregate progress', async () => {
		const instantiationService = disposables.add(new InstantiationService(new ServiceCollection(
			[IFileService, fileService],
			[ILogService, new NullLogService()],
			[IConfigurationService, new TestConfigurationService()],
			[IProgressService, progressService],
			[IWorkingCopyService, disposables.add(new WorkingCopyService())],
			[IUriIdentityService, disposables.add(new UriIdentityService(fileService))]
		), true));
		const workingCopyFileService = disposables.add(instantiationService.createInstance(WorkingCopyFileService));

		// Forward bulk edits through the real working copy file service, as the
		// bulk edit service does, so the whole progress chain is exercised
		const explorerService = new class extends mock<IExplorerService>() {
			override async applyBulkEdit(edits: ResourceFileEdit[], options: { token?: CancellationToken; fileProgress?: IFileCopyProgressCallback }): Promise<void> {
				await workingCopyFileService.copy(
					edits.map(edit => ({ file: { source: edit.oldResource!, target: edit.newResource! }, overwrite: edit.options?.overwrite })),
					options.token ?? CancellationToken.None,
					undefined,
					options.fileProgress
				);
			}
		};
		const realChainDownload = new FileDownload(fileService, explorerService, progressService, new NullLogService(), dialogService, disposables.add(new InMemoryStorageService()));

		const destination = URI.file('/downloads/folder');
		dialogService.setSaveDialogResult(destination);

		await realChainDownload.download([createExplorerItem(URI.from({ scheme: sourceScheme, path: '/folder' }), true)]);

		const stat = await fileService.resolve(destination);
		assert.deepStrictEqual(stat.children?.map(child => child.name).sort(), ['a.txt', 'b.txt', 'sub']);
		assert.strictEqual((await fileService.readFile(joinPath(destination, 'sub/c.txt'))).value.toString(), 'c'.repeat(300));

		// Same aggregate output as when bulk edits route to the file service directly
		const lastStep = progressService.steps[progressService.steps.length - 1];
		assert.ok(typeof lastStep.message === 'string' && lastStep.message.startsWith('3 of 3 files'), `Unexpected last progress message: ${lastStep.message}`);
		assert.strictEqual(progressService.steps.reduce((sum, step) => sum + (step.increment ?? 0), 0), 100);
	});
});

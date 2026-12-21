/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { getFileNamesMessage, IConfirmation, IDialogService, IFileDialogService, IPromptButton } from '../../../../platform/dialogs/common/dialogs.js';
import { ByteSize, FileSystemProviderCapabilities, IFileCopyProgressCallback, IFileService, IFileStat, IFileStatWithMetadata } from '../../../../platform/files/common/files.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IProgress, IProgressService, IProgressStep, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { IExplorerService } from './files.js';
import { IFilesConfiguration, UndoConfirmLevel, VIEW_ID } from '../common/files.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { Limiter, Promises } from '../../../../base/common/async.js';
import { newWriteableBufferStream, VSBuffer } from '../../../../base/common/buffer.js';
import { basename, dirname, joinPath } from '../../../../base/common/resources.js';
import { ResourceFileEdit } from '../../../../editor/browser/services/bulkEditService.js';
import { ExplorerItem } from '../common/explorerModel.js';
import { URI } from '../../../../base/common/uri.js';
import { ResourceMap } from '../../../../base/common/map.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { extractEditorsAndFilesDropData } from '../../../../platform/dnd/browser/dnd.js';
import { IWorkspaceEditingService } from '../../../services/workspaces/common/workspaceEditing.js';
import { isWeb } from '../../../../base/common/platform.js';
import { getActiveWindow, isDragEvent, triggerDownload } from '../../../../base/browser/dom.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { FileAccess, Schemas } from '../../../../base/common/network.js';
import { listenStream } from '../../../../base/common/stream.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { createSingleCallFunction } from '../../../../base/common/functional.js';
import { coalesce } from '../../../../base/common/arrays.js';
import { canceled, CancellationError } from '../../../../base/common/errors.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { WebFileSystemAccess } from '../../../../platform/files/browser/webFileSystemAccess.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ITransferProgressMessages, TransferProgressReporter } from './transferProgressReporter.js';

//#region Browser File Upload (drag and drop, input element)

export const uploadProgressMessages: ITransferProgressMessages = {
	manySmallFiles: (filesTransferred, filesTotal, rate) => localize('uploadProgressSmallMany', "{0} of {1} files ({2}/s)", filesTransferred, filesTotal, rate),
	largeFile: (name, bytesTransferred, size, rate) => localize('uploadProgressLarge', "{0} ({1} of {2}, {3}/s)", name, bytesTransferred, size, rate)
};

interface IWebkitDataTransfer {
	items: IWebkitDataTransferItem[];
}

interface IWebkitDataTransferItem {
	webkitGetAsEntry(): IWebkitDataTransferItemEntry | null;
}

interface IWebkitDataTransferItemEntry {
	name: string | undefined;
	isFile: boolean;
	isDirectory: boolean;

	file(resolve: (file: File) => void, reject: () => void): void;
	createReader(): IWebkitDataTransferItemEntryReader;
}

interface IWebkitDataTransferItemEntryReader {
	readEntries(resolve: (file: IWebkitDataTransferItemEntry[]) => void, reject: () => void): void;
}

export class BrowserFileUpload {

	private static readonly MAX_PARALLEL_UPLOADS = 20;

	constructor(
		@IProgressService private readonly progressService: IProgressService,
		@IDialogService private readonly dialogService: IDialogService,
		@IExplorerService private readonly explorerService: IExplorerService,
		@IEditorService private readonly editorService: IEditorService,
		@IFileService private readonly fileService: IFileService
	) {
	}

	upload(target: ExplorerItem, source: DragEvent | FileList): Promise<void> {
		const cts = new CancellationTokenSource();

		// When uploading from a file list, the total number of bytes is known
		// upfront, allowing for determinate progress on the whole upload. The
		// per-file sizes allow to subtract files whose overwrite is declined.
		let totalBytes: number | undefined = undefined;
		let fileSizes: Map<string, number> | undefined = undefined;
		if (!isDragEvent(source)) {
			totalBytes = 0;
			fileSizes = new Map<string, number>();
			for (const file of source) {
				totalBytes += file.size;
				fileSizes.set(file.name, file.size);
			}
		}

		// Indicate progress globally
		const uploadPromise = this.progressService.withProgress(
			{
				location: ProgressLocation.Window,
				delay: 800,
				cancellable: true,
				title: localize('uploadingFiles', "Uploading")
			},
			async progress => this.doUpload(target, this.toTransfer(source), totalBytes, fileSizes, progress, cts.token),
			() => cts.dispose(true)
		);

		// Also indicate progress in the files view
		this.progressService.withProgress({ location: VIEW_ID, delay: 500 }, () => uploadPromise);

		return uploadPromise;
	}

	private toTransfer(source: DragEvent | FileList): IWebkitDataTransfer {
		if (isDragEvent(source)) {
			return source.dataTransfer as unknown as IWebkitDataTransfer;
		}

		const transfer: IWebkitDataTransfer = { items: [] };

		// We want to reuse the same code for uploading from
		// Drag & Drop as well as input element based upload
		// so we convert into webkit data transfer when the
		// input element approach is used (simplified).
		for (const file of source) {
			transfer.items.push({
				webkitGetAsEntry: () => {
					return {
						name: file.name,
						isDirectory: false,
						isFile: true,
						createReader: () => { throw new Error('Unsupported for files'); },
						file: resolve => resolve(file)
					};
				}
			});
		}

		return transfer;
	}

	private async doUpload(target: ExplorerItem, source: IWebkitDataTransfer, totalBytes: number | undefined, fileSizes: Map<string, number> | undefined, progress: IProgress<IProgressStep>, token: CancellationToken): Promise<void> {
		const items = source.items;

		// Somehow the items thing is being modified at random, maybe as a security
		// measure since this is a DND operation. As such, we copy the items into
		// an array we own as early as possible before using it.
		const entries: IWebkitDataTransferItemEntry[] = [];
		for (const item of items) {
			// `webkitGetAsEntry()` returns `null` for data transfer items that
			// do not represent a file system entry (e.g. dragged text/URLs).
			// Skip those so we never operate on a `null` entry later on.
			const entry = item.webkitGetAsEntry();
			if (entry) {
				entries.push(entry);
			}
		}

		const results: { isFile: boolean; resource: URI }[] = [];
		const reporter = new TransferProgressReporter(entries.filter(entry => entry.isFile).length /* folders add their files while being read */, totalBytes, uploadProgressMessages, progress);

		try {

			// Upload all entries in parallel up to a
			// certain maximum leveraging the `Limiter`
			const uploadLimiter = new Limiter(BrowserFileUpload.MAX_PARALLEL_UPLOADS);
			await Promises.settled(entries.map(entry => {
				return uploadLimiter.queue(async () => {
					if (token.isCancellationRequested) {
						return;
					}

					// Confirm overwrite as needed
					if (target && entry.name && target.getChild(entry.name)) {
						const { confirmed } = await this.dialogService.confirm(getFileOverwriteConfirm(entry.name));
						if (!confirmed) {

							// Subtract the declined entry from the planned
							// totals so that the upload can still complete
							if (entry.isFile) {
								reporter.removePlanned(1, fileSizes?.get(entry.name));
							}

							return;
						}

						await this.explorerService.applyBulkEdit([new ResourceFileEdit(joinPath(target.resource, entry.name), undefined, { recursive: true, folder: target.getChild(entry.name)?.isDirectory })], {
							undoLabel: localize('overwrite', "Overwrite {0}", entry.name),
							progressLabel: localize('overwriting', "Overwriting {0}", entry.name),
						});

						if (token.isCancellationRequested) {
							return;
						}
					}

					// Upload entry
					const result = await this.doUploadEntry(entry, target.resource, target, reporter, token);
					if (result) {
						results.push(result);
					}
				});
			}));

			// Report terminal progress on success
			if (!token.isCancellationRequested) {
				reporter.complete();
			}
		} finally {
			reporter.dispose();
		}

		// Open uploaded file in editor only if we upload just one
		const firstUploadedFile = results[0];
		if (!token.isCancellationRequested && firstUploadedFile?.isFile) {
			await this.editorService.openEditor({ resource: firstUploadedFile.resource, options: { pinned: true } });
		}
	}

	private async doUploadEntry(entry: IWebkitDataTransferItemEntry, parentResource: URI, target: ExplorerItem | undefined, reporter: TransferProgressReporter, token: CancellationToken): Promise<{ isFile: boolean; resource: URI } | undefined> {
		const entryName = entry.name;
		if (token.isCancellationRequested || !entryName || (!entry.isFile && !entry.isDirectory)) {
			return undefined;
		}

		// Report progress (only files count towards the file totals)
		let fileBytesUploaded = 0;
		const reportProgress = (fileSize: number, bytesUploaded: number): void => {
			fileBytesUploaded += bytesUploaded;

			reporter.report(entryName, fileSize, fileBytesUploaded, bytesUploaded);
		};
		if (entry.isFile) {
			reporter.startFile();
			reportProgress(0, 0);
		}

		// Handle file upload
		const resource = joinPath(parentResource, entryName);
		if (entry.isFile) {
			const file = await new Promise<File>((resolve, reject) => entry.file(resolve, reject));

			if (token.isCancellationRequested) {
				return undefined;
			}

			// Chrome/Edge/Firefox support stream method, but only use it for
			// larger files to reduce the overhead of the streaming approach
			if (typeof file.stream === 'function' && file.size > ByteSize.MB) {
				await this.doUploadFileBuffered(resource, file, reportProgress, token);
			}

			// Fallback to unbuffered upload for other browsers or small files
			else {
				await this.doUploadFileUnbuffered(resource, file, reportProgress);
			}

			return { isFile: true, resource };
		}

		// Handle folder upload
		else {

			// Create target folder
			await this.fileService.createFolder(resource);

			if (token.isCancellationRequested) {
				return undefined;
			}

			// Recursive upload files in this directory
			const dirReader = entry.createReader();
			const childEntries: IWebkitDataTransferItemEntry[] = [];
			let done = false;
			do {
				const childEntriesChunk = await new Promise<IWebkitDataTransferItemEntry[]>((resolve, reject) => dirReader.readEntries(resolve, reject));
				if (childEntriesChunk.length > 0) {
					childEntries.push(...childEntriesChunk);
				} else {
					done = true; // an empty array is a signal that all entries have been read
				}
			} while (!done && !token.isCancellationRequested);

			// Split up files from folders to upload
			const folderTarget = target?.getChild(entryName) || undefined;
			const fileChildEntries: IWebkitDataTransferItemEntry[] = [];
			const folderChildEntries: IWebkitDataTransferItemEntry[] = [];
			for (const childEntry of childEntries) {
				if (childEntry.isFile) {
					fileChildEntries.push(childEntry);
				} else if (childEntry.isDirectory) {
					folderChildEntries.push(childEntry);
				}
			}

			// Update operation total based on new file counts
			reporter.addFiles(fileChildEntries.length);

			// Upload files (up to `MAX_PARALLEL_UPLOADS` in parallel)
			const fileUploadQueue = new Limiter(BrowserFileUpload.MAX_PARALLEL_UPLOADS);
			await Promises.settled(fileChildEntries.map(fileChildEntry => {
				return fileUploadQueue.queue(() => this.doUploadEntry(fileChildEntry, resource, folderTarget, reporter, token));
			}));

			// Upload folders (sequentially give we don't know their sizes)
			for (const folderChildEntry of folderChildEntries) {
				await this.doUploadEntry(folderChildEntry, resource, folderTarget, reporter, token);
			}

			return { isFile: false, resource };
		}
	}

	private async doUploadFileBuffered(resource: URI, file: File, progressReporter: (fileSize: number, bytesUploaded: number) => void, token: CancellationToken): Promise<void> {
		const writeableStream = newWriteableBufferStream({
			// Set a highWaterMark to prevent the stream
			// for file upload to produce large buffers
			// in-memory
			highWaterMark: 10
		});
		const writeFilePromise = this.fileService.writeFile(resource, writeableStream);

		// Read the file in chunks using File.stream() web APIs
		try {
			const reader: ReadableStreamDefaultReader<Uint8Array> = file.stream().getReader();

			let res = await reader.read();
			while (!res.done) {
				if (token.isCancellationRequested) {
					break;
				}

				// Write buffer into stream but make sure to wait
				// in case the `highWaterMark` is reached
				const buffer = VSBuffer.wrap(res.value);
				await writeableStream.write(buffer);

				if (token.isCancellationRequested) {
					break;
				}

				// Report progress
				progressReporter(file.size, buffer.byteLength);

				res = await reader.read();
			}
			writeableStream.end(undefined);
		} catch (error) {
			writeableStream.error(error);
			writeableStream.end();
		}

		if (token.isCancellationRequested) {
			return undefined;
		}

		// Wait for file being written to target
		await writeFilePromise;
	}

	private doUploadFileUnbuffered(resource: URI, file: File, progressReporter: (fileSize: number, bytesUploaded: number) => void): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = async event => {
				try {
					if (event.target?.result instanceof ArrayBuffer) {
						const buffer = VSBuffer.wrap(new Uint8Array(event.target.result));
						await this.fileService.writeFile(resource, buffer);

						// Report progress
						progressReporter(file.size, buffer.byteLength);
					} else {
						throw new Error('Could not read from dropped file.');
					}

					resolve();
				} catch (error) {
					reject(error);
				}
			};

			// Start reading the file to trigger `onload`
			reader.readAsArrayBuffer(file);
		});
	}
}

//#endregion

//#region External File Import (drag and drop)

export const importProgressMessages: ITransferProgressMessages = {
	manySmallFiles: (filesTransferred, filesTotal, rate) => localize('importProgressSmallMany', "{0} of {1} files ({2}/s)", filesTransferred, filesTotal, rate),
	largeFile: (name, bytesTransferred, size, rate) => localize('importProgressLarge', "{0} ({1} of {2}, {3}/s)", name, bytesTransferred, size, rate)
};

export class ExternalFileImport {

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IHostService private readonly hostService: IHostService,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IDialogService private readonly dialogService: IDialogService,
		@IWorkspaceEditingService private readonly workspaceEditingService: IWorkspaceEditingService,
		@IExplorerService private readonly explorerService: IExplorerService,
		@IEditorService private readonly editorService: IEditorService,
		@IProgressService private readonly progressService: IProgressService,
		@INotificationService private readonly notificationService: INotificationService,
		@IInstantiationService private readonly instantiationService: IInstantiationService
	) {
	}

	async import(target: ExplorerItem, source: DragEvent, targetWindow: Window): Promise<void> {
		const cts = new CancellationTokenSource();

		// Indicate progress globally. The title is reported as a message so that
		// it can be replaced with the resources being copied once they are known.
		const importPromise = this.progressService.withProgress(
			{
				location: ProgressLocation.Window,
				delay: 800,
				cancellable: true
			},
			async progress => {
				progress.report({ message: localize('copyingFiles', "Copying...") });
				await this.doImport(target, source, targetWindow, progress, cts.token);
			},
			() => cts.dispose(true)
		);

		// Also indicate progress in the files view
		this.progressService.withProgress({ location: VIEW_ID, delay: 500 }, () => importPromise);

		return importPromise;
	}

	private async doImport(target: ExplorerItem, source: DragEvent, targetWindow: Window, progress: IProgress<IProgressStep>, token: CancellationToken): Promise<void> {

		// Activate all providers for the resources dropped
		const candidateFiles = coalesce((await this.instantiationService.invokeFunction(accessor => extractEditorsAndFilesDropData(accessor, source))).map(editor => editor.resource));
		await Promise.all(candidateFiles.map(resource => this.fileService.activateProvider(resource.scheme)));

		// Check for dropped external files to be folders
		const files = coalesce(candidateFiles.filter(resource => this.fileService.hasProvider(resource)));
		const resolvedFiles = await this.fileService.resolveAll(files.map(file => ({ resource: file })));

		if (token.isCancellationRequested) {
			return;
		}

		// Pass focus to window
		this.hostService.focus(targetWindow);

		// Handle folders by adding to workspace if we are in workspace context and if dropped on top
		const folders = resolvedFiles.filter(resolvedFile => resolvedFile.success && resolvedFile.stat?.isDirectory).map(resolvedFile => ({ uri: resolvedFile.stat!.resource }));
		if (folders.length > 0 && target.isRoot) {
			enum ImportChoice {
				Copy = 1,
				Add = 2
			}

			const buttons: IPromptButton<ImportChoice | undefined>[] = [
				{
					label: folders.length > 1 ?
						localize('copyFolders', "&&Copy Folders") :
						localize('copyFolder', "&&Copy Folder"),
					run: () => ImportChoice.Copy
				}
			];

			let message: string;

			// We only allow to add a folder to the workspace if there is already a workspace folder with that scheme
			const workspaceFolderSchemas = this.contextService.getWorkspace().folders.map(folder => folder.uri.scheme);
			if (folders.some(folder => workspaceFolderSchemas.indexOf(folder.uri.scheme) >= 0)) {
				buttons.unshift({
					label: folders.length > 1 ?
						localize('addFolders', "&&Add Folders to Workspace") :
						localize('addFolder', "&&Add Folder to Workspace"),
					run: () => ImportChoice.Add
				});
				message = folders.length > 1 ?
					localize('dropFolders', "Do you want to copy the folders or add the folders to the workspace?") :
					localize('dropFolder', "Do you want to copy '{0}' or add '{0}' as a folder to the workspace?", basename(folders[0].uri));
			} else {
				message = folders.length > 1 ?
					localize('copyfolders', "Are you sure to want to copy folders?") :
					localize('copyfolder', "Are you sure to want to copy '{0}'?", basename(folders[0].uri));
			}

			const { result } = await this.dialogService.prompt({
				type: Severity.Info,
				message,
				buttons,
				cancelButton: true
			});

			// Add folders
			if (result === ImportChoice.Add) {
				return this.workspaceEditingService.addFolders(folders);
			}

			// Copy resources
			if (result === ImportChoice.Copy) {
				return this.importResources(target, files, progress, token);
			}
		}

		// Handle dropped files (only support FileStat as target)
		else if (target instanceof ExplorerItem) {
			return this.importResources(target, files, progress, token);
		}
	}

	private async importResources(target: ExplorerItem, resources: URI[], progress: IProgress<IProgressStep>, token: CancellationToken): Promise<void> {
		if (resources && resources.length > 0) {

			// Resolve target to check for name collisions and ask user
			const targetStat = await this.fileService.resolve(target.resource);

			if (token.isCancellationRequested) {
				return;
			}

			// Check for name collisions
			const targetNames = new Set<string>();
			const caseSensitive = this.fileService.hasCapability(target.resource, FileSystemProviderCapabilities.PathCaseSensitive);
			if (targetStat.children) {
				targetStat.children.forEach(child => {
					targetNames.add(caseSensitive ? child.name : child.name.toLowerCase());
				});
			}


			let inaccessibleFileCount = 0;
			const resourcesFiltered = coalesce((await Promises.settled(resources.map(async resource => {
				const fileDoesNotExist = !(await this.fileService.exists(resource));
				if (fileDoesNotExist) {
					inaccessibleFileCount++;
					return undefined;
				}

				if (targetNames.has(caseSensitive ? basename(resource) : basename(resource).toLowerCase())) {
					const targetFile = joinPath(target.resource, basename(resource));
					if (await canMergeFolders(this.fileService, resource, targetFile)) {
						const choice = await confirmMergeOrReplace(this.dialogService, [targetFile]);
						if (choice === FolderConflictChoice.Cancel) {
							return undefined;
						}

						return { resource, merge: choice === FolderConflictChoice.Merge };
					}

					const confirmationResult = await this.dialogService.confirm(getFileOverwriteConfirm(basename(resource)));
					if (!confirmationResult.confirmed) {
						return undefined;
					}
				}

				return { resource, merge: false };
			}))));

			if (inaccessibleFileCount > 0) {
				this.notificationService.error(inaccessibleFileCount > 1 ? localize('filesInaccessible', "Some or all of the dropped files could not be accessed for import.") : localize('fileInaccessible', "The dropped file could not be accessed for import."));
			}

			// Copy resources through bulk edit API
			const resourceFileEdits = (await Promise.all(resourcesFiltered.map(async ({ resource, merge }) => {
				if (merge) {
					return getMergeFileEdits(this.fileService, [resource], target.resource, true);
				}

				const sourceFileName = basename(resource);
				const targetFile = joinPath(target.resource, sourceFileName);

				return [new ResourceFileEdit(resource, targetFile, { overwrite: true, copy: true })];
			}))).flat();

			const undoLevel = this.configurationService.getValue<IFilesConfiguration>().explorer.confirmUndo;
			const progressLabel = resourcesFiltered.length === 1 ?
				localize({ comment: ['substitution will be the name of the file that was copied'], key: 'copyingFile' }, "Copying {0}", basename(resourcesFiltered[0].resource)) :
				localize({ comment: ['substitution will be the number of files that were copied'], key: 'copyingnFile' }, "Copying {0} resources", resourcesFiltered.length);
			progress.report({ message: progressLabel });

			// Resolve the number of files and the total number of bytes to
			// copy upfront, so that determinate progress can be reported
			// while the resources are being copied. Sources the provider
			// copies natively emit no byte progress and are not sized.
			const serviceManaged = resourcesFiltered.filter(({ resource }) => !isNativeTransfer(this.fileService, resource, target.resource));
			const sizes = await resolveTransferSizes(this.fileService, serviceManaged.map(({ resource }) => resource), token);
			if (token.isCancellationRequested) {
				return;
			}

			// Only a fully sized selection can drive a determinate bar
			const determinate = sizes.complete && serviceManaged.length === resourcesFiltered.length;

			// The import notification is cancellable and shows the progress, so
			// only indicate the progress of the copy in the Explorer
			const reporter = new TransferProgressReporter(sizes.filesTotal, determinate ? sizes.totalBytes : undefined, importProgressMessages, progress);
			const tracker = trackTransferProgress(reporter, sizes.fileSizes);
			try {
				await this.explorerService.applyBulkEdit(resourceFileEdits, {
					undoLabel: resourcesFiltered.length === 1 ?
						localize({ comment: ['substitution will be the name of the file that was imported'], key: 'importFile' }, "Import {0}", basename(resourcesFiltered[0].resource)) :
						localize({ comment: ['substitution will be the number of files that were imported'], key: 'importnFile' }, "Import {0} resources", resourcesFiltered.length),
					progressLabel,
					progressLocation: ProgressLocation.Explorer,
					confirmBeforeUndo: undoLevel === UndoConfirmLevel.Verbose || undoLevel === UndoConfirmLevel.Default,
					token,
					fileProgress: tracker.callback
				});

				// Credit all planned files and bytes and report terminal
				// progress on success (the bulk edit swallows cancellation,
				// so the token has to be checked in addition)
				if (!token.isCancellationRequested) {
					tracker.settle({ files: sizes.filesTotal, bytes: sizes.totalBytes });
					reporter.complete();
				}
			} finally {
				reporter.dispose();
			}

			if (token.isCancellationRequested) {
				return;
			}

			// if we only add one file, just open it directly
			const autoOpen = this.configurationService.getValue<IFilesConfiguration>().explorer.autoOpenDroppedFile;
			if (autoOpen && resourcesFiltered.length === 1 && !resourcesFiltered[0].merge) {
				const item = this.explorerService.findClosest(resourceFileEdits[0].newResource!);
				if (item && !item.isDirectory) {
					this.editorService.openEditor({ resource: item.resource, options: { pinned: true } });
				}
			}
		}
	}
}

//#endregion

//#region Download (web, native)

export const downloadProgressMessages: ITransferProgressMessages = {
	manySmallFiles: (filesTransferred, filesTotal, rate) => localize('downloadProgressSmallMany', "{0} of {1} files ({2}/s)", filesTransferred, filesTotal, rate),
	largeFile: (name, bytesTransferred, size, rate) => localize('downloadProgressLarge', "{0} ({1} of {2}, {3}/s)", name, bytesTransferred, size, rate)
};

interface IDownloadOperation {
	readonly reporter: TransferProgressReporter;

	fileBytesDownloaded: number;
}

interface IDownloadSource {
	readonly resource: URI;
	readonly name: string;
	readonly isDirectory: boolean;
}

export class FileDownload {

	private static readonly LAST_USED_DOWNLOAD_PATH_STORAGE_KEY = 'workbench.explorer.downloadPath';

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IExplorerService private readonly explorerService: IExplorerService,
		@IProgressService private readonly progressService: IProgressService,
		@ILogService private readonly logService: ILogService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@IStorageService private readonly storageService: IStorageService
	) {
	}

	download(source: readonly IDownloadSource[]): Promise<void> {
		const cts = new CancellationTokenSource();

		// Indicate progress globally
		const downloadPromise = this.progressService.withProgress(
			{
				location: ProgressLocation.Window,
				delay: 800,
				cancellable: true,
				title: localize('downloadingFiles', "Downloading")
			},
			async progress => this.doDownload(source, progress, cts),
			() => cts.dispose(true)
		);

		// Also indicate progress in the files view
		this.progressService.withProgress({ location: VIEW_ID, delay: 500 }, () => downloadPromise);

		return downloadPromise;
	}

	private async doDownload(sources: readonly IDownloadSource[], progress: IProgress<IProgressStep>, cts: CancellationTokenSource): Promise<void> {

		// Web: use DOM APIs to download files with optional support
		// for folders and large files
		if (isWeb) {

			// Resolve all roots upfront so that one reporter can report over
			// the entire selection: when every root is a file, the total size
			// is known and drives a determinate bar, folders discover their
			// contents while downloading
			const stats: IFileStatWithMetadata[] = [];
			for (const source of sources) {
				if (cts.token.isCancellationRequested) {
					return;
				}

				stats.push(await this.fileService.resolve(source.resource, { resolveMetadata: true }));
			}

			const allFiles = stats.every(stat => stat.isFile);
			const operation: IDownloadOperation = {
				reporter: new TransferProgressReporter(
					stats.filter(stat => stat.isFile).length /* folders increment filesTotal within downloadFolder method */,
					allFiles ? stats.reduce((sum, stat) => sum + stat.size, 0) : undefined,
					downloadProgressMessages,
					progress
				),

				fileBytesDownloaded: 0
			};

			try {
				let handedOffToBrowser = false;
				for (const stat of stats) {
					if (cts.token.isCancellationRequested) {
						return;
					}

					handedOffToBrowser = await this.doDownloadBrowser(stat, operation, cts) || handedOffToBrowser;
				}

				// Report terminal progress unless a download was handed off to
				// the browser: its completion cannot be observed from here
				if (!cts.token.isCancellationRequested && !handedOffToBrowser) {
					operation.reporter.complete();
				}
			} finally {
				operation.reporter.dispose();
			}

			return;
		}

		// Native: download via explorer bulk edits. Ask for every destination
		// first so that the user is not kept waiting on size resolution between
		// dialogs, then resolve the number of files and the total number of
		// bytes across the entire selection, so that a single reporter can
		// report accurate determinate progress over all sources.
		const downloads: { source: IDownloadSource; destination: URI }[] = [];
		for (const source of sources) {
			if (cts.token.isCancellationRequested) {
				return; // e.g. cancelled from the progress UI while a dialog was pending
			}

			const destination = await this.promptForDownloadDestination(source, progress);
			if (!destination || cts.token.isCancellationRequested) {
				cts.cancel(); // User canceled a download. In case there were multiple files selected we should cancel the remainder of the prompts #86100
				return;
			}

			downloads.push({ source, destination });
		}

		// Resolve sizes upfront for determinate progress, but only for sources
		// that will stream through the file service: a provider-native copy
		// reports no byte progress and must not pay a progress-only tree walk
		const serviceManaged = downloads.filter(({ source, destination }) => !isNativeTransfer(this.fileService, source.resource, destination));
		const sizes = await resolveTransferSizes(this.fileService, serviceManaged.map(({ source }) => source.resource), cts.token);
		if (cts.token.isCancellationRequested) {
			return;
		}

		// Only a fully sized selection can drive a determinate bar
		const determinate = sizes.complete && serviceManaged.length === downloads.length;

		const reporter = new TransferProgressReporter(sizes.filesTotal, determinate ? sizes.totalBytes : undefined, downloadProgressMessages, progress);
		try {
			for (const { source, destination } of downloads) {
				if (cts.token.isCancellationRequested) {
					return;
				}

				await this.doDownloadNative(source, destination, reporter, sizes, cts);
			}

			if (!cts.token.isCancellationRequested) {
				reporter.complete();
			}
		} finally {
			reporter.dispose();
		}
	}

	private async doDownloadBrowser(stat: IFileStatWithMetadata, operation: IDownloadOperation, cts: CancellationTokenSource): Promise<boolean /* whether the download was handed off to the browser */> {
		const maxBlobDownloadSize = 32 * ByteSize.MB; // avoid to download via blob-trick >32MB to avoid memory pressure
		const preferFileSystemAccessWebApis = stat.isDirectory || stat.size > maxBlobDownloadSize;

		// Folder: use FS APIs to download files and folders if available and preferred
		const activeWindow = getActiveWindow();
		if (preferFileSystemAccessWebApis && WebFileSystemAccess.supported(activeWindow)) {
			try {
				const parentFolder: FileSystemDirectoryHandle = await activeWindow.showDirectoryPicker();

				if (stat.isDirectory) {
					const targetFolder = await parentFolder.getDirectoryHandle(stat.name, { create: true });
					await this.downloadFolderBrowser(stat, targetFolder, operation, cts.token);
				} else {
					await this.downloadFileBrowser(parentFolder, stat, operation, cts.token);
				}
			} catch (error) {
				this.logService.warn(error);
				cts.cancel(); // `showDirectoryPicker` will throw an error when the user cancels
			}
		}

		// File: use traditional download to circumvent browser limitations
		else if (stat.isFile) {
			let bufferOrUri: Uint8Array | URI;
			try {
				bufferOrUri = (await this.fileService.readFile(stat.resource, { limits: { size: maxBlobDownloadSize } }, cts.token)).value.buffer;
			} catch (error) {
				bufferOrUri = FileAccess.uriToBrowserUri(stat.resource);
			}

			if (!cts.token.isCancellationRequested) {
				triggerDownload(bufferOrUri, stat.name);

				return true;
			}
		}

		return false;
	}

	private async downloadFileBufferedBrowser(resource: URI, target: FileSystemWritableFileStream, operation: IDownloadOperation, token: CancellationToken): Promise<void> {
		const contents = await this.fileService.readFileStream(resource, undefined, token);
		if (token.isCancellationRequested) {
			target.close();
			return;
		}

		return new Promise<void>((resolve, reject) => {
			const sourceStream = contents.value;

			const disposables = new DisposableStore();
			disposables.add(toDisposable(() => target.close()));

			disposables.add(createSingleCallFunction(token.onCancellationRequested)(() => {
				disposables.dispose();
				reject(canceled());
			}));

			listenStream(sourceStream, {
				onData: data => {
					target.write(data.buffer as Uint8Array<ArrayBuffer>);
					this.reportProgress(contents.name, contents.size, data.byteLength, operation);
				},
				onError: error => {
					disposables.dispose();
					reject(error);
				},
				onEnd: () => {
					disposables.dispose();
					resolve();
				}
			}, token);
		});
	}

	private async downloadFileUnbufferedBrowser(resource: URI, target: FileSystemWritableFileStream, operation: IDownloadOperation, token: CancellationToken): Promise<void> {
		const contents = await this.fileService.readFile(resource, undefined, token);
		if (!token.isCancellationRequested) {
			target.write(contents.value.buffer as Uint8Array<ArrayBuffer>);
			this.reportProgress(contents.name, contents.size, contents.value.byteLength, operation);
		}

		target.close();
	}

	private async downloadFileBrowser(targetFolder: FileSystemDirectoryHandle, file: IFileStatWithMetadata, operation: IDownloadOperation, token: CancellationToken): Promise<void> {

		// Report progress
		operation.reporter.startFile();
		operation.fileBytesDownloaded = 0; // reset for this file
		this.reportProgress(file.name, 0, 0, operation);

		// Start to download
		const targetFile = await targetFolder.getFileHandle(file.name, { create: true });
		const targetFileWriter = await targetFile.createWritable();

		// For large files, write buffered using streams
		if (file.size > ByteSize.MB) {
			return this.downloadFileBufferedBrowser(file.resource, targetFileWriter, operation, token);
		}

		// For small files prefer to write unbuffered to reduce overhead
		return this.downloadFileUnbufferedBrowser(file.resource, targetFileWriter, operation, token);
	}

	private async downloadFolderBrowser(folder: IFileStatWithMetadata, targetFolder: FileSystemDirectoryHandle, operation: IDownloadOperation, token: CancellationToken): Promise<void> {
		if (folder.children) {
			operation.reporter.addFiles(folder.children.filter(child => child.isFile).length);

			for (const child of folder.children) {
				if (token.isCancellationRequested) {
					return;
				}

				if (child.isFile) {
					await this.downloadFileBrowser(targetFolder, child, operation, token);
				} else {
					const childFolder = await targetFolder.getDirectoryHandle(child.name, { create: true });
					const resolvedChildFolder = await this.fileService.resolve(child.resource, { resolveMetadata: true });

					await this.downloadFolderBrowser(resolvedChildFolder, childFolder, operation, token);
				}
			}
		}
	}

	private reportProgress(name: string, fileSize: number, bytesDownloaded: number, operation: IDownloadOperation): void {
		operation.fileBytesDownloaded += bytesDownloaded;

		operation.reporter.report(name, fileSize, operation.fileBytesDownloaded, bytesDownloaded);
	}

	private async promptForDownloadDestination(explorerItem: IDownloadSource, progress: IProgress<IProgressStep>): Promise<URI | undefined> {
		progress.report({ message: explorerItem.name });

		let defaultUri: URI;
		const lastUsedDownloadPath = this.storageService.get(FileDownload.LAST_USED_DOWNLOAD_PATH_STORAGE_KEY, StorageScope.APPLICATION);
		if (lastUsedDownloadPath) {
			defaultUri = joinPath(URI.file(lastUsedDownloadPath), explorerItem.name);
		} else {
			defaultUri = joinPath(
				explorerItem.isDirectory ?
					await this.fileDialogService.defaultFolderPath(Schemas.file) :
					await this.fileDialogService.defaultFilePath(Schemas.file),
				explorerItem.name
			);
		}

		const destination = await this.fileDialogService.showSaveDialog({
			availableFileSystems: [Schemas.file],
			saveLabel: localize('downloadButton', "Download"),
			title: localize('chooseWhereToDownload', "Choose Where to Download"),
			defaultUri
		});

		if (destination) {

			// Remember as last used download folder
			this.storageService.store(FileDownload.LAST_USED_DOWNLOAD_PATH_STORAGE_KEY, dirname(destination).fsPath, StorageScope.APPLICATION, StorageTarget.MACHINE);
		}

		return destination;
	}

	private async doDownloadNative(explorerItem: IDownloadSource, destination: URI, reporter: TransferProgressReporter, sizes: ITransferSizes, cts: CancellationTokenSource): Promise<void> {

		// Perform download. The download notification is cancellable and shows
		// the progress, so only indicate the progress of the copy in the Explorer
		const tracker = trackTransferProgress(reporter, sizes.fileSizes);
		await this.explorerService.applyBulkEdit([new ResourceFileEdit(explorerItem.resource, destination, { overwrite: true, copy: true })], {
			undoLabel: localize('downloadBulkEdit', "Download {0}", explorerItem.name),
			progressLabel: localize('downloadingBulkEdit', "Downloading {0}", explorerItem.name),
			progressLocation: ProgressLocation.Explorer,
			token: cts.token,
			fileProgress: tracker.callback
		});

		// Credit the planned files and bytes of this source on success so that
		// items that produced no byte progress (e.g. provider-native copies or
		// empty files) still advance the overall progress
		if (!cts.token.isCancellationRequested) {
			tracker.settle(sizes.roots.get(explorerItem.resource));
		}
	}
}

//#endregion

//#region Helpers

const MAX_PARALLEL_RESOLVES = 20;

interface ITransferSizes {

	/**
	 * Number of files and total bytes planned per transfer root.
	 */
	readonly roots: ResourceMap<{ files: number; bytes: number }>;

	readonly filesTotal: number;
	readonly totalBytes: number;
	readonly fileSizes: ResourceMap<number>;

	/**
	 * Whether the resolved totals cover the complete selection. Failed or
	 * cancelled resolves and skipped folder symlinks make the result
	 * incomplete: incomplete totals must never drive a determinate bar.
	 */
	readonly complete: boolean;
}

/**
 * Whether a transfer from `source` into the provider of `target` will be
 * performed natively by the provider (same provider with fast-copy support):
 * such transfers emit no byte progress and must not pay any progress-only
 * metadata resolution.
 */
function isNativeTransfer(fileService: IFileService, source: URI, target: URI): boolean {
	return source.scheme === target.scheme && fileService.hasCapability(source, FileSystemProviderCapabilities.FileFolderCopy);
}

async function resolveTransferSizes(fileService: IFileService, resources: readonly URI[], token: CancellationToken): Promise<ITransferSizes> {
	const fileSizes = new ResourceMap<number>();
	const roots = new ResourceMap<{ files: number; bytes: number }>();

	let filesTotal = 0;
	let totalBytes = 0;
	let complete = true;

	let root = { files: 0, bytes: 0 };
	const addFile = (resource: URI, size: number): void => {
		fileSizes.set(resource, size);
		filesTotal++;
		totalBytes += size;
		root.files++;
		root.bytes += size;
	};

	// Limit how many folders are resolved at the same time to not
	// overwhelm the (potentially remote) file system with requests.
	// Only the `resolve` calls go through the limiter, never the
	// recursion itself: a task that would await its children's
	// queued tasks while holding a slot can deadlock the limiter.
	const resolveLimiter = new Limiter<IFileStatWithMetadata>(MAX_PARALLEL_RESOLVES);
	const resolveFolder = async (stat: IFileStatWithMetadata): Promise<void> => {
		if (token.isCancellationRequested) {
			complete = false;
			return;
		}
		if (!stat.children) {
			return;
		}

		await Promises.settled(stat.children.map(async child => {
			if (child.isDirectory) {

				// Folder symbolic links are not traversed for sizing: following
				// them can revisit ancestors or walk unrelated trees, and native
				// copies preserve the link rather than its contents
				if (child.isSymbolicLink) {
					complete = false;
					return;
				}

				try {
					await resolveFolder(await resolveLimiter.queue(async () => {
						if (token.isCancellationRequested) {
							complete = false;
							throw new CancellationError();
						}

						return fileService.resolve(child.resource, { resolveMetadata: true });
					}));
				} catch {
					complete = false; // failed or cancelled resolves make the totals incomplete
				}
			} else {
				addFile(child.resource, child.size);
			}
		}));
	};

	for (const resource of resources) {
		root = { files: 0, bytes: 0 };
		roots.set(resource, root);

		if (token.isCancellationRequested) {
			complete = false;
			break;
		}

		try {
			const stat = await fileService.resolve(resource, { resolveMetadata: true });
			if (stat.isDirectory) {
				await resolveFolder(stat);
			} else {
				addFile(stat.resource, stat.size);
			}
		} catch {
			complete = false;
		}
	}

	return { roots, filesTotal, totalBytes, fileSizes, complete };
}

interface ITransferProgressTracker {

	/**
	 * The callback to pass to the file operation being tracked.
	 */
	readonly callback: IFileCopyProgressCallback;

	/**
	 * Signals that the tracked operation completed successfully, crediting
	 * the planned files and bytes that were not observed streaming (for
	 * example when the operation was performed natively by the provider).
	 * Must not be called on cancellation or failure.
	 */
	settle(planned: { files: number; bytes: number } | undefined): void;
}

/**
 * Creates a progress tracker scoped to one logical operation: the file
 * service reports the cumulative number of bytes copied per source file, so
 * the last reported value per file is tracked to compute the delta of each
 * report. A cumulative value below the last one means the same source is
 * being copied again (e.g. to a second destination) and starts a new file.
 */
function trackTransferProgress(reporter: TransferProgressReporter, fileSizes: ResourceMap<number>): ITransferProgressTracker {
	const lastBytesCopied = new ResourceMap<number>();

	let startedFiles = 0;
	let observedBytes = 0;

	return {
		callback: ({ resource, bytesCopied }) => {
			let last = lastBytesCopied.get(resource);
			if (last === undefined || bytesCopied < last) {
				reporter.startFile();
				startedFiles++;
				last = 0;
			}
			lastBytesCopied.set(resource, bytesCopied);
			observedBytes += bytesCopied - last;

			reporter.report(basename(resource), fileSizes.get(resource) ?? 0, bytesCopied, bytesCopied - last);
		},
		settle: planned => {
			if (planned) {
				reporter.completeFiles(Math.max(0, planned.files - startedFiles), Math.max(0, planned.bytes - observedBytes));
			}
		}
	};
}

export function getFileOverwriteConfirm(name: string): IConfirmation {
	return {
		message: localize('confirmOverwrite', "A file or folder with the name '{0}' already exists in the destination folder. Do you want to replace it?", name),
		detail: localize('irreversible', "This action is irreversible!"),
		primaryButton: localize({ key: 'replaceButtonLabel', comment: ['&& denotes a mnemonic'] }, "&&Replace"),
		type: 'warning'
	};
}

export function getMultipleFilesOverwriteConfirm(files: URI[]): IConfirmation {
	if (files.length > 1) {
		return {
			message: localize('confirmManyOverwrites', "The following {0} files and/or folders already exist in the destination folder. Do you want to replace them?", files.length),
			detail: getFileNamesMessage(files) + '\n' + localize('irreversible', "This action is irreversible!"),
			primaryButton: localize({ key: 'replaceButtonLabel', comment: ['&& denotes a mnemonic'] }, "&&Replace"),
			type: 'warning'
		};
	}

	return getFileOverwriteConfirm(basename(files[0]));
}

export enum FolderConflictChoice {
	Merge,
	Replace,
	Cancel
}

/**
 * Asks the user whether folders that already exist in the destination folder
 * should be merged with the folders being moved or copied, or be replaced.
 */
export async function confirmMergeOrReplace(dialogService: IDialogService, files: URI[]): Promise<FolderConflictChoice> {
	const detail = [
		localize('mergeDetail', "Merging combines the contents of the folders and replaces files with the same name."),
		localize('irreversible', "This action is irreversible!")
	];
	if (files.length > 1) {
		detail.unshift(getFileNamesMessage(files));
	}

	const { result } = await dialogService.prompt<FolderConflictChoice>({
		type: Severity.Warning,
		message: files.length > 1 ?
			localize('confirmManyMerges', "The following {0} files and/or folders already exist in the destination folder. Do you want to merge or replace them?", files.length) :
			localize('confirmMerge', "A folder with the name '{0}' already exists in the destination folder. Do you want to merge or replace it?", basename(files[0])),
		detail: detail.join('\n'),
		buttons: [
			{
				label: localize({ key: 'mergeButtonLabel', comment: ['&& denotes a mnemonic'] }, "&&Merge"),
				run: () => FolderConflictChoice.Merge
			},
			{
				label: localize({ key: 'replaceButtonLabel', comment: ['&& denotes a mnemonic'] }, "&&Replace"),
				run: () => FolderConflictChoice.Replace
			}
		],
		cancelButton: {
			run: () => FolderConflictChoice.Cancel
		}
	});

	return result;
}

/**
 * Returns whether `source` is a folder that can be merged into the existing folder `target`.
 */
export async function canMergeFolders(fileService: IFileService, source: URI, target: URI): Promise<boolean> {
	return await isExistingMergeableFolder(fileService, source) && await isExistingMergeableFolder(fileService, target);
}

/**
 * Computes the edits to move or copy `sources` into the folder `target`. Folders
 * that already exist in `target` are merged recursively instead of being replaced,
 * files that already exist are replaced. When moving, the merged source folders
 * are deleted after their contents have been moved.
 */
export async function getMergeFileEdits(fileService: IFileService, sources: readonly URI[], target: URI, copy: boolean): Promise<ResourceFileEdit[]> {
	const edits: ResourceFileEdit[] = [];
	for (const source of sources) {
		await collectMergeFileEdits(fileService, await fileService.stat(source), target, copy, edits);
	}

	return edits;
}

type MergeSource = Pick<IFileStat, 'resource' | 'name' | 'isDirectory' | 'isSymbolicLink'>;

async function collectMergeFileEdits(fileService: IFileService, source: MergeSource, target: URI, copy: boolean, edits: ResourceFileEdit[]): Promise<void> {
	const newResource = joinPath(target, source.name);
	if (isMergeableFolder(source) && await isExistingMergeableFolder(fileService, newResource)) {
		const { children } = await fileService.resolve(source.resource);
		for (const child of children ?? []) {
			await collectMergeFileEdits(fileService, child, newResource, copy, edits);
		}

		if (!copy) {
			// Not recursive so that the folder is only deleted if all of its contents have been moved
			edits.push(new ResourceFileEdit(source.resource, undefined, { folder: true, skipTrashBin: true }));
		}
	} else {
		edits.push(new ResourceFileEdit(source.resource, newResource, { overwrite: true, copy }));
	}
}

function isMergeableFolder(stat: MergeSource): boolean {
	// Symbolic links (as source or as target) are moved, copied or replaced as is
	// instead of merging the contents of the folder they point to
	return stat.isDirectory && !stat.isSymbolicLink;
}

async function isExistingMergeableFolder(fileService: IFileService, resource: URI): Promise<boolean> {
	try {
		return isMergeableFolder(await fileService.stat(resource));
	} catch {
		return false;
	}
}

//#endregion

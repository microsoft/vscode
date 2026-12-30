/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../base/common/buffer.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../base/common/errorMessage.js';
import { canceled, canceledName, onUnexpectedError } from '../../../base/common/errors.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { newWriteableStream, ReadableStreamEventPayload, ReadableStreamEvents } from '../../../base/common/stream.js';
import { URI } from '../../../base/common/uri.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { IChannel } from '../../../base/parts/ipc/common/ipc.js';
import { createFileSystemProviderError, FileSystemProviderCapabilities, FileSystemProviderErrorCode, FileType, IFileAtomicReadOptions, IFileChange, IFileDeleteOptions, IFileOpenOptions, IFileOverwriteOptions, IFileReadStreamOptions, IFileSystemProviderError, IFileSystemProviderWithFileAtomicReadCapability, IFileSystemProviderWithFileCloneCapability, IFileSystemProviderWithFileFolderCopyCapability, IFileSystemProviderWithFileReadStreamCapability, IFileSystemProviderWithFileReadWriteCapability, IFileSystemProviderWithOpenReadWriteCloseCapability, IFileWriteOptions, IStat, IWatchOptions, IFileSystemProviderWithFileAtomicRenameCapability, IFileRealpathOptions } from './files.js';
import { reviveFileChanges } from './watcher.js';

export const LOCAL_FILE_SYSTEM_CHANNEL_NAME = 'localFilesystem';
export const READ_FILE_STREAM_ACK_BATCH_SIZE = 16;

/**
 * An implementation of a local disk file system provider
 * that is backed by a `IChannel` and thus implemented via
 * IPC on a different process.
 */
export class DiskFileSystemProviderClient extends Disposable implements
	IFileSystemProviderWithFileReadWriteCapability,
	IFileSystemProviderWithOpenReadWriteCloseCapability,
	IFileSystemProviderWithFileReadStreamCapability,
	IFileSystemProviderWithFileFolderCopyCapability,
	IFileSystemProviderWithFileAtomicReadCapability,
	IFileSystemProviderWithFileAtomicRenameCapability,
	IFileSystemProviderWithFileCloneCapability {

	constructor(
		private readonly channel: IChannel,
		private readonly extraCapabilities: { trash?: boolean; pathCaseSensitive?: boolean; readFileStreamBackpressure?: boolean }
	) {
		super();

		this.registerFileChangeListeners();
	}

	//#region File Capabilities

	readonly onDidChangeCapabilities: Event<void> = Event.None;

	private _capabilities: FileSystemProviderCapabilities | undefined;
	get capabilities(): FileSystemProviderCapabilities {
		if (!this._capabilities) {
			this._capabilities =
				FileSystemProviderCapabilities.FileReadWrite |
				FileSystemProviderCapabilities.FileOpenReadWriteClose |
				FileSystemProviderCapabilities.FileReadStream |
				FileSystemProviderCapabilities.FileFolderCopy |
				FileSystemProviderCapabilities.FileWriteUnlock |
				FileSystemProviderCapabilities.FileAtomicRead |
				FileSystemProviderCapabilities.FileAtomicWrite |
				FileSystemProviderCapabilities.FileAtomicDelete |
				FileSystemProviderCapabilities.FileAtomicRename |
				FileSystemProviderCapabilities.FileAppend |
				FileSystemProviderCapabilities.FileClone |
				FileSystemProviderCapabilities.FileRealpath;

			if (this.extraCapabilities.pathCaseSensitive) {
				this._capabilities |= FileSystemProviderCapabilities.PathCaseSensitive;
			}

			if (this.extraCapabilities.trash) {
				this._capabilities |= FileSystemProviderCapabilities.Trash;
			}
		}

		return this._capabilities;
	}

	//#endregion

	//#region File Metadata Resolving

	stat(resource: URI): Promise<IStat> {
		return this.channel.call('stat', [resource]);
	}

	realpath(resource: URI, options?: IFileRealpathOptions): Promise<string> {
		return this.channel.call('realpath', [resource, options]);
	}

	readdir(resource: URI, maxChildren?: number): Promise<[string, FileType][]> {
		return this.channel.call('readdir', [resource, maxChildren]);
	}

	//#endregion

	//#region File Reading/Writing

	async readFile(resource: URI, opts?: IFileAtomicReadOptions, token?: CancellationToken): Promise<Uint8Array> {
		const { buffer } = await this.channel.call('readFile', [resource, opts], token) as VSBuffer;

		return buffer;
	}

	private readonly activeReadStreams = new Map<string, (error: Error) => void>();
	private readonly pendingReadAcks = new Map<string, number>();
	private receivedChunks = 0;

	private acknowledgeReadChunk(streamId: string): void {
		// Batch across streams so even a burst of one-chunk reads can release the shared window.
		this.pendingReadAcks.set(streamId, (this.pendingReadAcks.get(streamId) ?? 0) + 1);
		if (++this.receivedChunks === READ_FILE_STREAM_ACK_BATCH_SIZE) {
			const batch = Array.from(this.pendingReadAcks);
			this.pendingReadAcks.clear();
			this.receivedChunks = 0;
			this.channel.call('ackReadFileStream', batch).catch(error => {
				for (const [id] of batch) {
					this.activeReadStreams.get(id)?.(error);
				}
			});
		}
	}

	private async cancelReadFileStream(streamId: string, subscription: IDisposable): Promise<void> {
		try {
			// The reply follows all data already sent. Only then can unsubscribe return its remaining credit.
			await this.channel.call('cancelReadFileStream', [streamId]);
		} finally {
			subscription.dispose();
		}
	}

	readFileStream(resource: URI, opts: IFileReadStreamOptions, token: CancellationToken): ReadableStreamEvents<Uint8Array> {
		const stream = newWriteableStream<Uint8Array>(data => VSBuffer.concat(data.map(data => VSBuffer.wrap(data))).buffer);
		const streamId = this.extraCapabilities.readFileStreamBackpressure ? generateUuid() : undefined;
		const disposables = new DisposableStore();
		const subscription = disposables.add(new MutableDisposable<IDisposable>());
		const finish = (error?: Error) => {
			if (disposables.isDisposed) {
				return;
			}
			disposables.dispose();
			if (streamId) {
				this.activeReadStreams.delete(streamId);
				this.receivedChunks -= this.pendingReadAcks.get(streamId) ?? 0;
				this.pendingReadAcks.delete(streamId);
			}
			try {
				if (error) {
					stream.error(error);
				}
			} finally {
				stream.end();
			}
		};
		const cancel = (error: Error) => {
			const pending = streamId ? subscription.clearAndLeak() : undefined;
			try {
				finish(error);
			} catch (listenerError) {
				onUnexpectedError(listenerError);
			} finally {
				if (streamId && pending) {
					this.cancelReadFileStream(streamId, pending).catch(onUnexpectedError);
				}
			}
		};

		if (token.isCancellationRequested || this._store.isDisposed) {
			finish(canceled());
			return stream;
		}
		if (streamId) {
			this.activeReadStreams.set(streamId, cancel);
		}
		disposables.add(token.onCancellationRequested(() => cancel(canceled())));
		try {
			subscription.value = this.channel.listen<ReadableStreamEventPayload<VSBuffer>>('readFileStream', streamId ? [resource, opts, streamId] : [resource, opts])(data => {
				if (disposables.isDisposed) {
					return;
				}
				if (data instanceof VSBuffer) {
					try {
						stream.write(data.buffer);
					} catch (error) {
						cancel(error instanceof Error ? error : new Error(toErrorMessage(error)));
						return;
					}
					if (streamId && !disposables.isDisposed) {
						this.acknowledgeReadChunk(streamId);
					}
				} else if (data === 'end') {
					finish();
				} else if (data instanceof Error) {
					finish(data);
				} else {
					// Error events are serialized as JSON across IPC.
					const error = data as IFileSystemProviderError;
					finish(error.name === canceledName ? canceled() : createFileSystemProviderError(error.message ?? toErrorMessage(error), error.code ?? FileSystemProviderErrorCode.Unknown));
				}
			});
		} catch (error) {
			finish(error instanceof Error ? error : new Error(toErrorMessage(error)));
		}

		return stream;
	}

	override dispose(): void {
		super.dispose();
		for (const cancel of this.activeReadStreams.values()) {
			cancel(canceled());
		}
	}

	writeFile(resource: URI, content: Uint8Array, opts: IFileWriteOptions): Promise<void> {
		return this.channel.call('writeFile', [resource, VSBuffer.wrap(content), opts]);
	}

	open(resource: URI, opts: IFileOpenOptions): Promise<number> {
		return this.channel.call('open', [resource, opts]);
	}

	close(fd: number): Promise<void> {
		return this.channel.call('close', [fd]);
	}

	async read(fd: number, pos: number, data: Uint8Array, offset: number, length: number): Promise<number> {
		const [bytes, bytesRead]: [VSBuffer, number] = await this.channel.call('read', [fd, pos, length]);

		// copy back the data that was written into the buffer on the remote
		// side. we need to do this because buffers are not referenced by
		// pointer, but only by value and as such cannot be directly written
		// to from the other process.
		data.set(bytes.buffer.slice(0, bytesRead), offset);

		return bytesRead;
	}

	write(fd: number, pos: number, data: Uint8Array, offset: number, length: number): Promise<number> {
		return this.channel.call('write', [fd, pos, VSBuffer.wrap(data), offset, length]);
	}

	//#endregion

	//#region Move/Copy/Delete/Create Folder

	mkdir(resource: URI): Promise<void> {
		return this.channel.call('mkdir', [resource]);
	}

	delete(resource: URI, opts: IFileDeleteOptions): Promise<void> {
		return this.channel.call('delete', [resource, opts]);
	}

	rename(resource: URI, target: URI, opts: IFileOverwriteOptions): Promise<void> {
		return this.channel.call('rename', [resource, target, opts]);
	}

	renameFileAtomic(resource: URI, target: URI, opts: IFileOverwriteOptions): Promise<void> {
		return this.channel.call('renameFileAtomic', [resource, target, opts]);
	}

	copy(resource: URI, target: URI, opts: IFileOverwriteOptions): Promise<void> {
		return this.channel.call('copy', [resource, target, opts]);
	}

	//#endregion

	//#region Clone File

	cloneFile(resource: URI, target: URI): Promise<void> {
		return this.channel.call('cloneFile', [resource, target]);
	}

	//#endregion

	//#region File Watching

	private readonly _onDidChange = this._register(new Emitter<readonly IFileChange[]>());
	readonly onDidChangeFile = this._onDidChange.event;

	private readonly _onDidWatchError = this._register(new Emitter<string>());
	readonly onDidWatchError = this._onDidWatchError.event;

	// The contract for file watching via remote is to identify us
	// via a unique but readonly session ID. Since the remote is
	// managing potentially many watchers from different clients,
	// this helps the server to properly partition events to the right
	// clients.
	private readonly sessionId = generateUuid();

	private registerFileChangeListeners(): void {

		// The contract for file changes is that there is one listener
		// for both events and errors from the watcher. So we need to
		// unwrap the event from the remote and emit through the proper
		// emitter.
		this._register(this.channel.listen<IFileChange[] | string>('fileChange', [this.sessionId])(eventsOrError => {
			if (Array.isArray(eventsOrError)) {
				const events = eventsOrError;
				this._onDidChange.fire(reviveFileChanges(events));
			} else {
				const error = eventsOrError;
				this._onDidWatchError.fire(error);
			}
		}));
	}

	watch(resource: URI, opts: IWatchOptions): IDisposable {

		// Generate a request UUID to correlate the watcher
		// back to us when we ask to dispose the watcher later.
		const req = generateUuid();

		this.channel.call('watch', [this.sessionId, req, resource, opts]);

		return toDisposable(() => this.channel.call('unwatch', [this.sessionId, req]));
	}

	//#endregion
}

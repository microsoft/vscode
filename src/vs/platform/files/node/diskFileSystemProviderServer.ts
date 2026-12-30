/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../base/common/event.js';
import { IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import { DiskFileSystemProvider } from './diskFileSystemProvider.js';
import { Disposable, dispose, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { ILogService } from '../../log/common/log.js';
import { IURITransformer } from '../../../base/common/uriIpc.js';
import { URI, UriComponents } from '../../../base/common/uri.js';
import { VSBuffer } from '../../../base/common/buffer.js';
import { ReadableStream, ReadableStreamEventPayload, listenStream } from '../../../base/common/stream.js';
import { IStat, IFileReadStreamOptions, IFileWriteOptions, IFileOpenOptions, IFileDeleteOptions, IFileOverwriteOptions, IFileChange, IWatchOptions, FileType, IFileAtomicReadOptions, IFileRealpathOptions } from '../common/files.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { canceled, transformErrorForSerialization } from '../../../base/common/errors.js';
import { IEnvironmentService } from '../../environment/common/environment.js';
import { IRecursiveWatcherOptions } from '../common/watcher.js';
import { READ_FILE_STREAM_ACK_BATCH_SIZE } from '../common/diskFileSystemProviderClient.js';

export interface ISessionFileWatcher extends IDisposable {
	watch(req: number, resource: URI, opts: IWatchOptions): IDisposable;
}

interface IReadFileStream {
	readonly source: ReadableStream<Uint8Array>;
	readonly cts: CancellationTokenSource;
	readonly emitter: Emitter<ReadableStreamEventPayload<VSBuffer>>;
	unacknowledged: number;
}

/** Limit queued shared-memory transfers, not open reads: a named pipe may wait indefinitely for its first byte. */
class ReadFileStreamWindow {
	private static readonly MAX_PER_STREAM = 2 * READ_FILE_STREAM_ACK_BATCH_SIZE;
	private static readonly MAX_PER_CLIENT = 256; // Leave room for other descriptors even with two handles per IPC buffer.

	private readonly streams = new Map<string, IReadFileStream>();
	private readonly flowing = new Set<IReadFileStream>();
	private readonly paused = new Set<IReadFileStream>();
	private unacknowledged = 0;

	add(id: string, stream: IReadFileStream): void {
		this.streams.set(id, stream);
		if (this.unacknowledged >= ReadFileStreamWindow.MAX_PER_CLIENT) {
			this.pause(stream);
		} else {
			this.flowing.add(stream);
		}
	}

	sent(stream: IReadFileStream): void {
		stream.unacknowledged++;
		if (++this.unacknowledged >= ReadFileStreamWindow.MAX_PER_CLIENT) {
			for (const read of this.flowing) {
				this.pause(read);
			}
		} else if (stream.unacknowledged === ReadFileStreamWindow.MAX_PER_STREAM) {
			this.pause(stream);
		}
	}

	private pause(stream: IReadFileStream): void {
		this.flowing.delete(stream);
		stream.source.pause();
		this.paused.add(stream);
	}

	ended(stream: IReadFileStream): void {
		this.flowing.delete(stream);
		this.paused.delete(stream);
	}

	acknowledge(batch: readonly [string, number][]): void {
		for (const [id, count] of batch) {
			const stream = this.streams.get(id);
			if (stream && Number.isInteger(count) && count > 0 && count <= stream.unacknowledged) {
				stream.unacknowledged -= count;
				this.unacknowledged -= count;
			}
		}
		this.resume();
	}

	cancel(id: string): void {
		const stream = this.streams.get(id);
		if (stream && !stream.cts.token.isCancellationRequested) {
			this.ended(stream);
			stream.cts.cancel();
			// Release a blocked write without crediting data still in transit to the renderer.
			stream.source.resume();
		}
	}

	remove(id: string): void {
		const stream = this.streams.get(id);
		if (!stream) {
			return;
		}
		this.cancel(id);
		this.streams.delete(id);
		this.unacknowledged -= stream.unacknowledged;
		stream.emitter.dispose();
		this.resume();
	}

	private resume(): void {
		for (const stream of this.paused) {
			// Resuming can synchronously emit a buffered chunk and fill the window again.
			if (this.unacknowledged >= ReadFileStreamWindow.MAX_PER_CLIENT) {
				break;
			}
			if (stream.unacknowledged < ReadFileStreamWindow.MAX_PER_STREAM) {
				this.paused.delete(stream);
				this.flowing.add(stream);
				stream.source.resume();
			}
		}
	}

	get empty(): boolean { return this.streams.size === 0; }

	dispose(): void {
		this.paused.clear();
		for (const stream of this.streams.values()) {
			// A paused stream may already have reached EOF with a final chunk still buffered.
			stream.emitter.fire(transformErrorForSerialization(canceled()));
			stream.emitter.dispose();
		}
	}
}

/**
 * A server implementation for a IPC based file system provider client.
 */
export abstract class AbstractDiskFileSystemProviderChannel<T> extends Disposable implements IServerChannel<T> {

	constructor(
		protected readonly provider: DiskFileSystemProvider,
		protected readonly logService: ILogService
	) {
		super();
	}

	call<TResult>(ctx: T, command: string, args: unknown[], cancellationToken?: CancellationToken): Promise<TResult> {
		const uriTransformer = this.getUriTransformer(ctx);

		switch (command) {
			case 'stat': return this.stat(uriTransformer, args[0] as UriComponents) as Promise<TResult>;
			case 'realpath': return this.realpath(uriTransformer, args[0] as UriComponents, args[1] as IFileRealpathOptions | undefined) as Promise<TResult>;
			case 'readdir': return this.readdir(uriTransformer, args[0] as UriComponents, args[1] as number | undefined) as Promise<TResult>;
			case 'open': return this.open(uriTransformer, args[0] as UriComponents, args[1] as IFileOpenOptions) as Promise<TResult>;
			case 'close': return this.close(args[0] as number) as Promise<TResult>;
			case 'read': return this.read(args[0] as number, args[1] as number, args[2] as number) as Promise<TResult>;
			case 'readFile': return this.readFile(uriTransformer, args[0] as UriComponents, args[1] as IFileAtomicReadOptions, cancellationToken) as Promise<TResult>;
			case 'ackReadFileStream': return this.ackReadFileStream(ctx, args as [string, number][]) as Promise<TResult>;
			case 'cancelReadFileStream': return this.cancelReadFileStream(ctx, args[0] as string) as Promise<TResult>;
			case 'write': return this.write(args[0] as number, args[1] as number, args[2] as VSBuffer, args[3] as number, args[4] as number) as Promise<TResult>;
			case 'writeFile': return this.writeFile(uriTransformer, args[0] as UriComponents, args[1] as VSBuffer, args[2] as IFileWriteOptions) as Promise<TResult>;
			case 'rename': return this.rename(uriTransformer, args[0] as UriComponents, args[1] as UriComponents, args[2] as IFileOverwriteOptions) as Promise<TResult>;
			case 'renameFileAtomic': return this.renameFileAtomic(uriTransformer, args[0] as UriComponents, args[1] as UriComponents, args[2] as IFileOverwriteOptions) as Promise<TResult>;
			case 'copy': return this.copy(uriTransformer, args[0] as UriComponents, args[1] as UriComponents, args[2] as IFileOverwriteOptions) as Promise<TResult>;
			case 'cloneFile': return this.cloneFile(uriTransformer, args[0] as UriComponents, args[1] as UriComponents) as Promise<TResult>;
			case 'mkdir': return this.mkdir(uriTransformer, args[0] as UriComponents) as Promise<TResult>;
			case 'delete': return this.delete(uriTransformer, args[0] as UriComponents, args[1] as IFileDeleteOptions) as Promise<TResult>;
			case 'watch': return this.watch(uriTransformer, args[0] as string, args[1] as number, args[2] as UriComponents, args[3] as IWatchOptions) as Promise<TResult>;
			case 'unwatch': return this.unwatch(args[0] as string, args[1] as number) as Promise<TResult>;
		}

		throw new Error(`IPC Command ${command} not found`);
	}

	listen<TResult>(ctx: T, event: string, args: unknown[]): Event<TResult> {
		const uriTransformer = this.getUriTransformer(ctx);

		switch (event) {
			case 'fileChange': return this.onFileChange(uriTransformer, args[0] as string) as Event<TResult>;
			case 'readFileStream': return this.onReadFileStream(ctx, uriTransformer, args[0] as URI, args[1] as IFileReadStreamOptions, args[2] as string | undefined) as Event<TResult>;
		}

		throw new Error(`Unknown event ${event}`);
	}

	protected abstract getUriTransformer(ctx: T): IURITransformer;

	protected abstract transformIncoming(uriTransformer: IURITransformer, _resource: UriComponents, supportVSCodeResource?: boolean): URI;

	//#region File Metadata Resolving

	private stat(uriTransformer: IURITransformer, _resource: UriComponents): Promise<IStat> {
		const resource = this.transformIncoming(uriTransformer, _resource, true);

		return this.provider.stat(resource);
	}

	private realpath(uriTransformer: IURITransformer, _resource: UriComponents, options: IFileRealpathOptions | undefined): Promise<string> {
		const resource = this.transformIncoming(uriTransformer, _resource, true);

		return this.provider.realpath(resource, options);
	}

	private readdir(uriTransformer: IURITransformer, _resource: UriComponents, maxChildren?: number): Promise<[string, FileType][]> {
		const resource = this.transformIncoming(uriTransformer, _resource);

		return this.provider.readdir(resource, maxChildren);
	}

	//#endregion

	//#region File Reading/Writing

	private async readFile(uriTransformer: IURITransformer, _resource: UriComponents, opts?: IFileAtomicReadOptions, token?: CancellationToken): Promise<VSBuffer> {
		const resource = this.transformIncoming(uriTransformer, _resource, true);

		// The token cancels when the client goes away, which stops waiting for a named pipe
		const buffer = await this.provider.readFile(resource, opts, token);

		return VSBuffer.wrap(buffer);
	}

	private readonly readFileWindows = new Map<T, ReadFileStreamWindow>();

	private async ackReadFileStream(ctx: T, batch: readonly [string, number][]): Promise<void> {
		// The last acknowledgement can arrive after EOF or cancellation.
		this.readFileWindows.get(ctx)?.acknowledge(batch);
	}

	private async cancelReadFileStream(ctx: T, streamId: string): Promise<void> {
		this.readFileWindows.get(ctx)?.cancel(streamId);
	}

	private onReadFileStream(ctx: T, uriTransformer: IURITransformer, _resource: URI, opts: IFileReadStreamOptions, streamId?: string): Event<ReadableStreamEventPayload<VSBuffer>> {
		const resource = this.transformIncoming(uriTransformer, _resource, true);
		const cts = new CancellationTokenSource();
		const fileStream = this.provider.readFileStream(resource, opts, cts.token, streamId ? 0 : undefined);
		let readWindow = this.readFileWindows.get(ctx);
		if (streamId && !readWindow) {
			readWindow = new ReadFileStreamWindow();
			this.readFileWindows.set(ctx, readWindow);
		}

		const emitter = new Emitter<ReadableStreamEventPayload<VSBuffer>>({
			onDidRemoveLastListener: () => {
				if (streamId && readWindow) {
					readWindow.remove(streamId);
					if (readWindow.empty) {
						this.readFileWindows.delete(ctx);
					}
				} else {
					cts.cancel();
				}
			}
		});

		const read = streamId ? { source: fileStream, cts, emitter, unacknowledged: 0 } : undefined;
		listenStream(fileStream, {
			onData: chunk => {
				if (cts.token.isCancellationRequested) {
					return;
				}

				if (read) {
					readWindow?.sent(read);
				}
				emitter.fire(VSBuffer.wrap(chunk));
			},
			// Events are serialized as JSON, which would drop the message of an `Error`
			onError: error => emitter.fire(transformErrorForSerialization(error)),
			onEnd: () => {
				if (read) {
					readWindow?.ended(read);
				}
				emitter.fire('end');
				// For bounded reads the client's unsubscribe acknowledges the final partial batch.
				if (!read) {
					emitter.dispose();
				}
				cts.dispose();
			}
		});
		if (streamId && read) {
			// listenStream starts the source flowing, so pause new reads only after installing listeners.
			readWindow?.add(streamId, read);
		}

		return emitter.event;
	}

	private writeFile(uriTransformer: IURITransformer, _resource: UriComponents, content: VSBuffer, opts: IFileWriteOptions): Promise<void> {
		const resource = this.transformIncoming(uriTransformer, _resource);

		return this.provider.writeFile(resource, content.buffer, opts);
	}

	private open(uriTransformer: IURITransformer, _resource: UriComponents, opts: IFileOpenOptions): Promise<number> {
		const resource = this.transformIncoming(uriTransformer, _resource, true);

		return this.provider.open(resource, opts);
	}

	private close(fd: number): Promise<void> {
		return this.provider.close(fd);
	}

	private async read(fd: number, pos: number, length: number): Promise<[VSBuffer, number]> {
		const buffer = VSBuffer.alloc(length);
		const bufferOffset = 0; // offset is 0 because we create a buffer to read into for each call
		const bytesRead = await this.provider.read(fd, pos, buffer.buffer, bufferOffset, length);

		return [buffer, bytesRead];
	}

	private write(fd: number, pos: number, data: VSBuffer, offset: number, length: number): Promise<number> {
		return this.provider.write(fd, pos, data.buffer, offset, length);
	}

	//#endregion

	//#region Move/Copy/Delete/Create Folder

	private mkdir(uriTransformer: IURITransformer, _resource: UriComponents): Promise<void> {
		const resource = this.transformIncoming(uriTransformer, _resource);

		return this.provider.mkdir(resource);
	}

	protected delete(uriTransformer: IURITransformer, _resource: UriComponents, opts: IFileDeleteOptions): Promise<void> {
		const resource = this.transformIncoming(uriTransformer, _resource);

		return this.provider.delete(resource, opts);
	}

	private rename(uriTransformer: IURITransformer, _source: UriComponents, _target: UriComponents, opts: IFileOverwriteOptions): Promise<void> {
		const source = this.transformIncoming(uriTransformer, _source);
		const target = this.transformIncoming(uriTransformer, _target);

		return this.provider.rename(source, target, opts);
	}

	private renameFileAtomic(uriTransformer: IURITransformer, _source: UriComponents, _target: UriComponents, opts: IFileOverwriteOptions): Promise<void> {
		const source = this.transformIncoming(uriTransformer, _source);
		const target = this.transformIncoming(uriTransformer, _target);

		return this.provider.renameFileAtomic(source, target, opts);
	}

	private copy(uriTransformer: IURITransformer, _source: UriComponents, _target: UriComponents, opts: IFileOverwriteOptions): Promise<void> {
		const source = this.transformIncoming(uriTransformer, _source);
		const target = this.transformIncoming(uriTransformer, _target);

		return this.provider.copy(source, target, opts);
	}

	//#endregion

	//#region Clone File

	private cloneFile(uriTransformer: IURITransformer, _source: UriComponents, _target: UriComponents): Promise<void> {
		const source = this.transformIncoming(uriTransformer, _source);
		const target = this.transformIncoming(uriTransformer, _target);

		return this.provider.cloneFile(source, target);
	}

	//#endregion

	//#region File Watching

	private readonly sessionToWatcher = new Map<string /* session ID */, ISessionFileWatcher>();
	private readonly watchRequests = new Map<string /* session ID + request ID */, IDisposable>();

	private onFileChange(uriTransformer: IURITransformer, sessionId: string): Event<IFileChange[] | string> {

		// We want a specific emitter for the given session so that events
		// from the one session do not end up on the other session. As such
		// we create a `SessionFileWatcher` and a `Emitter` for that session.

		const emitter = new Emitter<IFileChange[] | string>({
			onWillAddFirstListener: () => {
				this.sessionToWatcher.set(sessionId, this.createSessionFileWatcher(uriTransformer, emitter));
			},
			onDidRemoveLastListener: () => {
				dispose(this.sessionToWatcher.get(sessionId));
				this.sessionToWatcher.delete(sessionId);
			}
		});

		return emitter.event;
	}

	private async watch(uriTransformer: IURITransformer, sessionId: string, req: number, _resource: UriComponents, opts: IWatchOptions): Promise<void> {
		const watcher = this.sessionToWatcher.get(sessionId);
		if (watcher) {
			const resource = this.transformIncoming(uriTransformer, _resource);
			const disposable = watcher.watch(req, resource, opts);
			this.watchRequests.set(sessionId + req, disposable);
		}
	}

	private async unwatch(sessionId: string, req: number): Promise<void> {
		const id = sessionId + req;
		const disposable = this.watchRequests.get(id);
		if (disposable) {
			dispose(disposable);
			this.watchRequests.delete(id);
		}
	}

	protected abstract createSessionFileWatcher(uriTransformer: IURITransformer, emitter: Emitter<IFileChange[] | string>): ISessionFileWatcher;

	//#endregion

	override dispose(): void {
		super.dispose();

		dispose(this.readFileWindows.values());
		this.readFileWindows.clear();

		for (const [, disposable] of this.watchRequests) {
			disposable.dispose();
		}
		this.watchRequests.clear();

		for (const [, disposable] of this.sessionToWatcher) {
			disposable.dispose();
		}
		this.sessionToWatcher.clear();
	}
}

export abstract class AbstractSessionFileWatcher extends Disposable implements ISessionFileWatcher {

	private readonly watcherRequests = new Map<number, IDisposable>();

	// To ensure we use one file watcher per session, we keep a
	// disk file system provider instantiated for this session.
	// The provider is cheap and only stateful when file watching
	// starts.
	//
	// This is important because we want to ensure that we only
	// forward events from the watched paths for this session and
	// not other clients that asked to watch other paths.
	private readonly fileWatcher: DiskFileSystemProvider;

	constructor(
		private readonly uriTransformer: IURITransformer,
		sessionEmitter: Emitter<IFileChange[] | string>,
		logService: ILogService,
		private readonly environmentService: IEnvironmentService
	) {
		super();

		this.fileWatcher = this._register(new DiskFileSystemProvider(logService));

		this.registerListeners(sessionEmitter);
	}

	private registerListeners(sessionEmitter: Emitter<IFileChange[] | string>): void {
		const localChangeEmitter = this._register(new Emitter<readonly IFileChange[]>());

		this._register(localChangeEmitter.event((events) => {
			sessionEmitter.fire(
				events.map(e => ({
					resource: this.uriTransformer.transformOutgoingURI(e.resource),
					type: e.type,
					cId: e.cId
				}))
			);
		}));

		this._register(this.fileWatcher.onDidChangeFile(events => localChangeEmitter.fire(events)));
		this._register(this.fileWatcher.onDidWatchError(error => sessionEmitter.fire(error)));
	}

	protected getRecursiveWatcherOptions(environmentService: IEnvironmentService): IRecursiveWatcherOptions | undefined {
		return undefined; // subclasses can override
	}

	protected getExtraExcludes(environmentService: IEnvironmentService, opts: IWatchOptions): string[] | undefined {
		return undefined; // subclasses can override
	}

	watch(req: number, resource: URI, opts: IWatchOptions): IDisposable {
		const extraExcludes = this.getExtraExcludes(this.environmentService, opts);
		if (Array.isArray(extraExcludes)) {
			opts.excludes = [...opts.excludes, ...extraExcludes];
		}

		this.watcherRequests.set(req, this.fileWatcher.watch(resource, opts));

		return toDisposable(() => {
			dispose(this.watcherRequests.get(req));
			this.watcherRequests.delete(req);
		});
	}

	override dispose(): void {
		for (const [, disposable] of this.watcherRequests) {
			disposable.dispose();
		}
		this.watcherRequests.clear();

		super.dispose();
	}
}

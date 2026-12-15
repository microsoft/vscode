/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { decodeBase64, encodeBase64, VSBuffer } from '../../../base/common/buffer.js';
import { disposableTimeout, Limiter } from '../../../base/common/async.js';
import { CancellationTokenSource } from '../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { type ISettableObservable, observableValue, waitForState } from '../../../base/common/observable.js';
import { URI } from '../../../base/common/uri.js';
import { localize } from '../../../nls.js';
import { createFileSystemProviderError, FileChangeType, FilePermission, FileSystemProviderCapabilities, FileSystemProviderErrorCode, FileType, IFileChange, IFileDeleteOptions, IFileOverwriteOptions, IFileSystemProvider, IFileSystemProviderWithFileRealpathCapability, IFileWriteOptions, IStat, IWatchOptions, toFileSystemProviderErrorCode } from '../../files/common/files.js';
import { AgentHostClientConnectionKind } from './agentHostTelemetry.js';
import { getAgentHostPathStyle, type IAgentHostEnvironmentConnection } from './agentHostPathStyle.js';
import { fromAgentHostUri, isAgentHostContentRefUri, toAgentHostUri } from './agentHostUri.js';
import { MCP_RESOURCE_SCHEME } from './mcpResourceUri.js';
import { AGENT_BUILTIN_CUSTOMIZATION_SCHEME, AGENT_BUILTIN_SKILL_SCHEME } from './agentHostCustomizationUri.js';
import { DEFAULT_MAX_REASSEMBLY_BYTES } from './webPubSub/chunking.js';
import { ContentEncoding, PathStyle, type CreateResourceWatchParams, type DirectoryEntry, type ResourceCopyParams, type ResourceCopyResult, type ResourceDeleteParams, type ResourceDeleteResult, type ResourceListResult, type ResourceMkdirParams, type ResourceMkdirResult, type ResourceMoveParams, type ResourceMoveResult, type ResourceReadResult, type ResourceRequestParams, type ResourceRequestResult, type ResourceResolveParams, type ResourceResolveResult, type ResourceWriteParams, type ResourceWriteResult } from './state/protocol/commands.js';
import { AhpErrorCodes } from './state/protocol/errors.js';
import { ProtocolError } from './state/sessionProtocol.js';
import { ActionType, type ActionEnvelope } from './state/sessionActions.js';
import { ROOT_STATE_URI } from './state/sessionState.js';

/**
 * Interface for performing resource operations on a remote endpoint.
 *
 * Both {@link IAgentConnection} (client→server) and client-exposed
 * filesystems (server→client) satisfy this contract.
 */
export interface IRemoteFilesystemConnection extends IAgentHostEnvironmentConnection {
	readonly clientConnectionKind?: AgentHostClientConnectionKind;
	/** Fires when the same logical connection recovers its transport or expired relay authorization. */
	readonly onDidReconnect?: Event<void>;
	resourceList(uri: URI): Promise<ResourceListResult>;
	resourceRead(uri: URI, encoding?: ContentEncoding): Promise<ResourceReadResult>;
	resourceWrite(params: ResourceWriteParams): Promise<ResourceWriteResult>;
	resourceDelete(params: ResourceDeleteParams): Promise<ResourceDeleteResult>;
	resourceMove(params: ResourceMoveParams): Promise<ResourceMoveResult>;
	/** Copy a resource on the remote endpoint. */
	resourceCopy(params: ResourceCopyParams): Promise<ResourceCopyResult>;
	/**
	 * Negotiate access to a resource the receiver mediates. Optional because
	 * not every connection in the codebase carries one — only the agent-host
	 * server-to-client direction needs to send `resourceRequest` today.
	 */
	resourceRequest?(params: ResourceRequestParams): Promise<ResourceRequestResult>;
	/** Resolve (stat + realpath) a resource on the remote endpoint. */
	resourceResolve(params: ResourceResolveParams): Promise<ResourceResolveResult>;
	/** Create a directory on the remote endpoint (mkdir -p semantics). */
	resourceMkdir(params: ResourceMkdirParams): Promise<ResourceMkdirResult>;
	/**
	 * Start a file-system watcher on the remote endpoint and return a
	 * handle whose `onDidChange` event fires for every change the remote
	 * reports under the watched root. Disposing the handle unsubscribes
	 * the watch (subject to the receiver's grace window).
	 *
	 * Optional: implementations without subscription machinery omit it; the
	 * filesystem provider degrades to a no-op `watch()` in that case.
	 */
	watchResource?(params: CreateResourceWatchParams): Promise<IRemoteWatchHandle>;
}

/**
 * Handle for a remote file-system watcher returned by
 * {@link IRemoteFilesystemConnection.watchResource}. Mirrors the shape
 * of `IFileSystemWatcher` from `../../files/common/files.js` so the FS
 * provider can plug events straight into its own `onDidChangeFile`
 * emitter.
 */
export interface IRemoteWatchHandle extends IDisposable {
	readonly onDidChange: Event<readonly IFileChange[]>;
}

const RELAY_WRITE_SIZE_LIMIT = DEFAULT_MAX_REASSEMBLY_BYTES;
const textEncoder = new TextEncoder();

/** Bytes of the JSON a relay sends for `params`, with room for the request envelope, without serializing the contents again. */
function getSerializedWriteSize(params: ResourceWriteParams, contentByteLength: number): number {
	let dataByteLength = params.data.length;
	if (params.encoding === ContentEncoding.Utf8) {
		// JSON escapes `"`, `\`, \b, \t, \n, \f and \r with two characters, and other control characters with six.
		dataByteLength = contentByteLength;
		for (let i = 0; i < params.data.length; i++) {
			const charCode = params.data.charCodeAt(i);
			if (charCode === 0x22 || charCode === 0x5C || charCode === 0x08 || charCode === 0x09 || charCode === 0x0A || charCode === 0x0C || charCode === 0x0D) {
				dataByteLength++;
			} else if (charCode < 0x20) {
				dataByteLength += 5;
			}
		}
	}
	return textEncoder.encode(JSON.stringify({ ...params, data: '' })).byteLength + dataByteLength + 1024;
}

/**
 * Shared implementation of {@link IAgentConnection.watchResource} —
 * bundles `createResourceWatch` + `subscribe` + a per-channel listener
 * on the action stream into an {@link IRemoteWatchHandle}. Used by
 * every transport that exposes those four primitives so we don't need
 * to duplicate the wire bookkeeping in each `IAgentConnection`
 * implementation.
 */
export async function createRemoteWatchHandle(
	primitives: {
		createResourceWatch(params: CreateResourceWatchParams): Promise<{ channel: string }>;
		subscribe(channel: URI): Promise<unknown>;
		unsubscribe(channel: URI): void;
		onDidAction: Event<ActionEnvelope>;
	},
	params: CreateResourceWatchParams,
): Promise<IRemoteWatchHandle> {
	const { channel } = await primitives.createResourceWatch(params);
	const channelUri = URI.parse(channel);
	await primitives.subscribe(channelUri);
	const onDidChangeEmitter = new Emitter<readonly IFileChange[]>();
	const listener = primitives.onDidAction(envelope => {
		if (envelope.channel !== channel || envelope.action.type !== ActionType.ResourceWatchChanged) {
			return;
		}
		const items = envelope.action.changes?.items ?? [];
		if (items.length === 0) {
			return;
		}
		onDidChangeEmitter.fire(items.map(item => ({
			resource: URI.parse(item.uri),
			type: item.type === 'added' ? FileChangeType.ADDED
				: item.type === 'deleted' ? FileChangeType.DELETED
					: FileChangeType.UPDATED,
		})));
	});
	let disposed = false;
	return {
		onDidChange: onDidChangeEmitter.event,
		dispose: () => {
			if (disposed) {
				return;
			}
			disposed = true;
			listener.dispose();
			onDidChangeEmitter.dispose();
			try {
				primitives.unsubscribe(channelUri);
			} catch {
				// Connection may already be gone; the server-side grace
				// timer will clean up.
			}
		},
	};
}

/**
 * Build a {@link AGENT_HOST_SCHEME} URI for a given connection authority
 * and remote path. Assumes the remote path is a `file://` resource.
 */
export function agentHostUri(authority: string, path: string): URI {
	return toAgentHostUri(URI.file(path), authority);
}

/**
 * Extract the remote filesystem path from a {@link AGENT_HOST_SCHEME} URI.
 */
export function agentHostRemotePath(uri: URI): string {
	return fromAgentHostUri(uri).path;
}

/**
 * This provider is path-case-sensitive as a whole because it also serves posix hosts,
 * but a Windows host may report a change with different casing than the watch
 * (for example a lowercased drive letter, as `URI.toString()` produces), which would never
 * match the watched resource. Re-case the event path to the watched one when they only
 * differ by case.
 */
function matchWatchedPathCase(uri: URI, watchedPath: string): URI {
	const prefix = watchedPath.endsWith('/') ? watchedPath.slice(0, -1) : watchedPath;
	const path = uri.path;
	if (path.length < prefix.length || (path.length > prefix.length && path[prefix.length] !== '/') || path.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) {
		return uri;
	}
	return uri.with({ path: prefix + path.slice(prefix.length) });
}

// ---- Abstract base ----------------------------------------------------------

interface IAuthorityEntry {
	/**
	 * All currently-registered connections for this authority, oldest
	 * first. The active connection is the last entry (most recent
	 * registration wins). Older registrations are kept so that if a
	 * caller registers `A`, then `B`, then disposes `B`, we transparently
	 * fall back to `A` instead of entering a grace window.
	 *
	 * Empty while the entry is inside the grace window.
	 */
	connections: IRemoteFilesystemConnection[];
	/**
	 * Timers of the pending {@link AHPFileSystemProvider.reserveAuthority}
	 * reservations. Non-empty only while no connection has registered yet;
	 * the first registration fulfils (and clears) all of them.
	 */
	readonly reservations: Set<IDisposable>;
	/**
	 * Incremented whenever the active connection changes, including when
	 * the entry enters the grace window or is evicted. In-flight operations
	 * wait on it, so a burst of concurrent reads adds one observer each.
	 */
	readonly activeConnectionVersion: ISettableObservable<number>;
	/**
	 * Pending eviction timer; armed while {@link connections} is empty,
	 * cleared on re-registration or eviction.
	 */
	readonly expiry: MutableDisposable<IDisposable>;
}

/**
 * {@link IFileSystemProvider} that proxies filesystem operations
 * through a {@link IRemoteFilesystemConnection}.
 *
 * URIs encode the original scheme and authority in the path so any remote
 * resource can be represented. Subclasses provide the URI decode function
 * and scheme-specific helpers.
 *
 * Individual connections are identified by the URI's authority component.
 */
export abstract class AHPFileSystemProvider extends Disposable implements IFileSystemProvider, IFileSystemProviderWithFileRealpathCapability {

	readonly capabilities =
		FileSystemProviderCapabilities.PathCaseSensitive |
		FileSystemProviderCapabilities.FileReadWrite |
		FileSystemProviderCapabilities.FileFolderCopy |
		FileSystemProviderCapabilities.FileRealpath;

	private readonly _onDidChangeCapabilities = this._register(new Emitter<void>());
	readonly onDidChangeCapabilities = this._onDidChangeCapabilities.event;

	private readonly _onDidChangeFile = this._register(new Emitter<readonly IFileChange[]>());
	readonly onDidChangeFile = this._onDidChangeFile.event;
	private readonly _onDidWatchError = this._register(new Emitter<string>());
	readonly onDidWatchError = this._onDidWatchError.event;

	/**
	 * Per-authority registration slot. We keep the slot alive for a brief
	 * grace period after the last registration is disposed, so an
	 * operation issued during a reconnection window can wait for the
	 * replacement registration instead of failing immediately.
	 */
	private readonly _authorities = new Map<string, IAuthorityEntry>();

	/**
	 * Fires the authority whose active connection has changed: added,
	 * replaced, fallen back to an older registration, entered the grace
	 * window (no active connection), or evicted. Long-lived consumers
	 * (e.g. {@link watch}) subscribe here so they continue to receive
	 * notifications across full entry eviction + later re-creation —
	 * something a per-entry emitter cannot offer.
	 */
	private readonly _onDidChangeConnection = this._register(new Emitter<string>());

	/**
	 * Grace period during which {@link _getConnection} will await a new
	 * registration after the previous one is disposed. Covers the window
	 * where a transport is briefly torn down and re-registered (e.g. an
	 * agent-host client reconnect that races a plugin sync). 5s matches
	 * the typical reconnect timeout. Consumers should still implement
	 * logical retries for longer reconnection latencies, but this is a
	 * low level, best-effort mechanism.
	 *
	 * Tests can override this via the constructor parameter.
	 */
	private static readonly _DEFAULT_CONNECTION_GRACE_MS = 5000;
	private static readonly _READ_FILE_CONCURRENCY = 10;

	private readonly _readLimiter = this._register(new Limiter<Uint8Array>(AHPFileSystemProvider._READ_FILE_CONCURRENCY));

	constructor(
		private readonly _connectionGraceMs: number = AHPFileSystemProvider._DEFAULT_CONNECTION_GRACE_MS,
	) {
		super();
	}

	protected _normalizeAuthority(authority: string): string {
		return authority;
	}

	/**
	 * Register a mapping from a URI authority to a connection.
	 * Returns a disposable that unregisters the mapping. Multiple
	 * concurrent registrations for the same authority are supported;
	 * the most recent registration wins, and disposing it falls back to
	 * the previous one (if any). After the *last* registration is
	 * disposed the entry is held open for {@link _connectionGraceMs} so
	 * that a reconnect can replace it without orphaning in-flight
	 * operations.
	 */
	registerAuthority(authority: string, connection: IRemoteFilesystemConnection): IDisposable {
		authority = this._normalizeAuthority(authority);
		let entry = this._authorities.get(authority);
		if (!entry) {
			entry = {
				connections: [connection],
				reservations: new Set(),
				activeConnectionVersion: observableValue(this, 0),
				expiry: new MutableDisposable<IDisposable>(),
			};
			this._authorities.set(authority, entry);
			this._onDidChangeConnection.fire(authority);
		} else {
			entry.expiry.clear();
			this._clearReservations(entry);
			entry.connections.push(connection);
			this._notifyActiveConnectionChanged(authority, entry);
		}
		const adopted = entry;

		return toDisposable(() => {
			const idx = adopted.connections.indexOf(connection);
			if (idx === -1) {
				return;
			}
			const wasActive = idx === adopted.connections.length - 1;
			adopted.connections.splice(idx, 1);
			if (adopted.connections.length === 0) {
				adopted.expiry.value = disposableTimeout(
					() => this._expireAuthority(authority, adopted),
					this._connectionGraceMs,
					this._store,
				);
			}

			if (wasActive) {
				this._notifyActiveConnectionChanged(authority, adopted);
			}
		});
	}

	/**
	 * Announce that a connection for `authority` is being established, so
	 * operations on it wait instead of failing with `Unavailable` (for
	 * example a window that opens a `vscode-agent-host` workspace and only
	 * then connects). The wait ends when a connection is registered, when
	 * the returned disposable is disposed, or after `timeoutMs`; in the
	 * last two cases, without a connection, waiting operations fail with
	 * `Unavailable`. Does nothing while a connection is registered.
	 */
	reserveAuthority(authority: string, timeoutMs: number): IDisposable {
		authority = this._normalizeAuthority(authority);
		let entry = this._authorities.get(authority);
		if (entry && entry.connections.length > 0) {
			return Disposable.None;
		}
		if (!entry) {
			entry = {
				connections: [],
				reservations: new Set(),
				activeConnectionVersion: observableValue(this, 0),
				expiry: new MutableDisposable<IDisposable>(),
			};
			this._authorities.set(authority, entry);
		}
		const adopted = entry;
		// The reservation replaces any grace-window expiry; it decides when
		// waiting stops.
		adopted.expiry.clear();

		const release = () => {
			if (!adopted.reservations.delete(timer)) {
				return;
			}
			timer.dispose();
			if (adopted.reservations.size === 0) {
				this._expireAuthority(authority, adopted);
			}
		};
		const timer = disposableTimeout(release, timeoutMs, this._store);
		adopted.reservations.add(timer);
		return toDisposable(release);
	}

	private _clearReservations(entry: IAuthorityEntry): void {
		for (const timer of entry.reservations) {
			timer.dispose();
		}
		entry.reservations.clear();
	}

	private _notifyActiveConnectionChanged(authority: string, entry: IAuthorityEntry): void {
		entry.activeConnectionVersion.set(entry.activeConnectionVersion.get() + 1, undefined);
		this._onDidChangeConnection.fire(authority);
	}

	private _expireAuthority(authority: string, entry: IAuthorityEntry): void {
		// A re-registration or a new reservation may have landed between
		// scheduling and firing — bail in that case.
		if (this._authorities.get(authority) !== entry || entry.connections.length > 0 || entry.reservations.size > 0) {
			return;
		}
		this._authorities.delete(authority);
		entry.expiry.dispose();
		this._notifyActiveConnectionChanged(authority, entry);
	}

	override dispose(): void {
		const authorities = [...this._authorities];
		this._authorities.clear();
		for (const [authority, entry] of authorities) {
			entry.expiry.dispose();
			this._clearReservations(entry);
			entry.connections.length = 0;
			this._notifyActiveConnectionChanged(authority, entry);
		}
		super.dispose();
	}

	/** Decode a provider URI back to the original URI for the remote endpoint. */
	protected abstract _decodeUri(resource: URI): URI;

	/** Encode a remote URI back into a provider URI with the given authority. */
	protected abstract _encodeUri(resource: URI, authority: string): URI;

	watch(resource: URI, opts: IWatchOptions): IDisposable {
		// `IFileSystemProvider.watch` is synchronous, but acquiring a
		// connection may have to wait for a (re)registration and the
		// underlying AHP `createResourceWatch` + `subscribe` round-trip
		// is itself async. Additionally, watchers are long-lived: every
		// time the active connection for `authority` changes (reconnect,
		// fallback to an older registration, eviction followed by a fresh
		// registration, ...) we tear down any existing remote handle and
		// re-attach against the new connection. The class-level
		// {@link _onDidChangeConnection} event keeps us informed across
		// the full entry-eviction cycle.
		const store = new DisposableStore();
		const handleHolder = store.add(new MutableDisposable<IDisposable>());
		const reconnectListener = store.add(new MutableDisposable<IDisposable>());
		const authority = this._normalizeAuthority(resource.authority);
		const remoteResource = this._decodeUri(resource);
		const params: CreateResourceWatchParams = {
			channel: ROOT_STATE_URI,
			uri: remoteResource.toString(),
			recursive: opts.recursive,
			...(opts.excludes.length > 0 ? { excludes: { items: [...opts.excludes] } } : {}),
			...(opts.includes && opts.includes.length > 0
				? { includes: { items: opts.includes.map(p => typeof p === 'string' ? p : p.pattern) } }
				: {}),
		};

		// Track which connection the current handle was created against
		// so we ignore spurious change events that don't represent a
		// real swap (e.g. a stale registration disposal).
		let attached: IRemoteFilesystemConnection | undefined;
		let observed: IRemoteFilesystemConnection | undefined;
		let connectionGeneration = 0;
		let attaching = false;
		let pendingReattach = false;

		const reattach = async (): Promise<void> => {
			if (store.isDisposed) {
				return;
			}
			const entry = this._authorities.get(authority);
			const next = entry?.connections.at(-1);
			if (next !== observed) {
				observed = next;
				connectionGeneration++;
				reconnectListener.value = next?.onDidReconnect?.(() => {
					connectionGeneration++;
					handleHolder.clear();
					attached = undefined;
					void reattach();
				});
			}
			if (attaching) {
				pendingReattach = true;
				return;
			}
			if (next === attached) {
				return;
			}
			handleHolder.clear();
			attached = undefined;
			const watchResource = next?.watchResource;
			if (!next || !watchResource) {
				return;
			}
			attaching = true;
			const target = next;
			const generation = connectionGeneration;
			try {
				const handle = await watchResource.call(target, params);
				if (store.isDisposed) {
					handle.dispose();
					return;
				}
				const current = this._authorities.get(authority);
				if (!current || current.connections.at(-1) !== target || generation !== connectionGeneration) {
					// A replaced or recovered connection no longer owns this result.
					handle.dispose();
					return;
				}
				const sub = handle.onDidChange(changes => {
					// Read per batch so a watch attached before the handshake picks up the host's path style.
					// Only Windows-style hosts are re-cased: re-casing is lossy and would alias distinct files
					// on case-sensitive posix volumes (including macOS). Unknown hosts stay case-sensitive.
					const caseInsensitive = getAgentHostPathStyle(target) === PathStyle.Windows;
					this._onDidChangeFile.fire(changes.map(c => ({
						resource: this._encodeUri(caseInsensitive ? matchWatchedPathCase(c.resource, remoteResource.path) : c.resource, resource.authority),
						type: c.type,
						// Correlated watchers (such as the browser's auto-reload) only receive events carrying their ID.
						...(opts.correlationId !== undefined ? { cId: opts.correlationId } : {}),
					})));
				});
				handleHolder.value = toDisposable(() => {
					sub.dispose();
					handle.dispose();
				});
				attached = target;
			} catch (err) {
				this._onDidWatchError.fire(err instanceof Error ? err.message : String(err));
			} finally {
				attaching = false;
				if (pendingReattach) {
					pendingReattach = false;
					void reattach();
				}
			}
		};

		store.add(this._onDidChangeConnection.event(a => {
			if (a === authority) {
				void reattach();
			}
		}));
		void reattach();

		return store;
	}

	/**
	 * Whether `resource` addresses a protocol `ContentRef` rather than an entry
	 * in the host's filesystem. See {@link toAgentHostContentUri}.
	 *
	 * The scheme check covers content refs minted before the marker existed,
	 * such as ones persisted in restored editor state. It can go once those
	 * have aged out — and the marker itself can go if `resourceResolve` grows
	 * a way for a host to report a resource as readable but not resolvable.
	 */
	private _isContentRef(resource: URI, decoded: URI): boolean {
		return isAgentHostContentRefUri(resource)
			|| decoded.scheme === 'session-db'
			|| decoded.scheme === 'git-blob'
			|| decoded.scheme === MCP_RESOURCE_SCHEME
			|| decoded.scheme === AGENT_BUILTIN_SKILL_SCHEME
			|| (decoded.scheme === AGENT_BUILTIN_CUSTOMIZATION_SCHEME && decoded.path.startsWith('/skill/'));
	}

	async stat(resource: URI): Promise<IStat> {
		const path = resource.path;

		// Before the synthetic-root check: a content ref whose original URI has
		// no path is wrapped as `/`, and it is a file, not the provider root.
		const decoded = this._decodeUri(resource);
		if (this._isContentRef(resource, decoded)) {
			return { type: FileType.File, mtime: 0, ctime: 0, size: 0, permissions: FilePermission.Readonly };
		}

		if (path === '/' || path === '') {
			return { type: FileType.Directory, mtime: 0, ctime: 0, size: 0, permissions: FilePermission.Readonly };
		}

		if (decoded.path === '/' || decoded.path === '') {
			return { type: FileType.Directory, mtime: 0, ctime: 0, size: 0, permissions: FilePermission.Readonly };
		}

		try {
			const resolved = await this._readFromConnection(resource.authority, connection => this._resolve(connection, decoded));

			return {
				type: resolved.type === 'directory' ? FileType.Directory
					: resolved.type === 'symlink' ? FileType.SymbolicLink
						: FileType.File,
				mtime: resolved.mtime ? Date.parse(resolved.mtime) : 0,
				ctime: resolved.ctime ? Date.parse(resolved.ctime) : 0,
				size: resolved.size ?? 0,
			};
		} catch (err) {
			throw this._mapError(err, FileSystemProviderErrorCode.FileNotFound);
		}
	}

	async realpath(resource: URI): Promise<string> {
		const path = resource.path;
		// Synthetic roots and virtual content schemes have no distinct
		// canonical path — return the input path unchanged.
		if (path === '/' || path === '') {
			return path;
		}
		const decoded = this._decodeUri(resource);
		if (this._isContentRef(resource, decoded) || decoded.path === '/' || decoded.path === '') {
			return path;
		}
		try {
			const resolved = await this._readFromConnection(resource.authority, connection => this._resolve(connection, decoded));
			// `resolved.uri` is the remote canonical (realpath) URI. Re-encode
			// it back into provider space; the file service applies the
			// returned path onto the original provider URI.
			return this._encodeUri(URI.parse(resolved.uri), resource.authority).path;
		} catch (err) {
			throw this._mapError(err, FileSystemProviderErrorCode.FileNotFound);
		}
	}

	async readdir(resource: URI): Promise<[string, FileType][]> {
		const entries = await this._listDirectory(resource.authority, resource);
		return entries.map(e => [e.name, e.type === 'directory' ? FileType.Directory : FileType.File]);
	}

	async readFile(resource: URI): Promise<Uint8Array> {
		return this._readLimiter.queue(async () => {
			try {
				const originalUri = this._decodeUri(resource);
				const result = await this._readFromConnection(resource.authority, connection => connection.resourceRead(originalUri, ContentEncoding.Base64));
				if (result.encoding === ContentEncoding.Base64) {
					return decodeBase64(result.data).buffer;
				}
				return VSBuffer.fromString(result.data).buffer;
			} catch (err) {
				throw this._mapError(err, FileSystemProviderErrorCode.FileNotFound);
			}
		});
	}

	async writeFile(resource: URI, content: Uint8Array, _opts: IFileWriteOptions): Promise<void> {
		const connection = await this._getConnection(resource.authority);
		try {
			const originalUri = this._decodeUri(resource);
			// Text as UTF-8, the smallest form, so it stays within the relay's message limit.
			// Anything else as Base64: as a string, bytes that aren't valid UTF-8 become U+FFFD
			// and corrupt binary files. `ignoreBOM` keeps a byte order mark, so it's written back.
			let data: string;
			let encoding: ContentEncoding;
			try {
				data = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content);
				encoding = ContentEncoding.Utf8;
			} catch {
				data = encodeBase64(VSBuffer.wrap(content));
				encoding = ContentEncoding.Base64;
			}
			let params: ResourceWriteParams = {
				channel: ROOT_STATE_URI,
				uri: originalUri.toString(),
				data,
				encoding,
			};
			if (connection.clientConnectionKind === AgentHostClientConnectionKind.WebPubSub || connection.clientConnectionKind === AgentHostClientConnectionKind.MissionControl) {
				if (encoding === ContentEncoding.Utf8 && getSerializedWriteSize(params, content.byteLength) > RELAY_WRITE_SIZE_LIMIT) {
					params = { ...params, data: encodeBase64(VSBuffer.wrap(content)), encoding: ContentEncoding.Base64 };
				}
				if (getSerializedWriteSize(params, content.byteLength) > RELAY_WRITE_SIZE_LIMIT) {
					throw createFileSystemProviderError(
						localize('agentHostFileSystem.writeTooLarge', "File is too large to write over the Agent Host relay."),
						FileSystemProviderErrorCode.FileTooLarge,
					);
				}
			}
			await connection.resourceWrite(params);
		} catch (err) {
			throw this._mapError(err, FileSystemProviderErrorCode.NoPermissions);
		}
	}

	async mkdir(resource: URI): Promise<void> {
		const connection = await this._getConnection(resource.authority);
		try {
			const originalUri = this._decodeUri(resource);
			await connection.resourceMkdir({ channel: ROOT_STATE_URI, uri: originalUri.toString() });
		} catch (err) {
			throw this._mapError(err, FileSystemProviderErrorCode.NoPermissions);
		}
	}

	async delete(resource: URI, opts: IFileDeleteOptions): Promise<void> {
		const connection = await this._getConnection(resource.authority);
		try {
			const originalUri = this._decodeUri(resource);
			await connection.resourceDelete({ channel: ROOT_STATE_URI, uri: originalUri.toString(), recursive: opts.recursive });
		} catch (err) {
			throw this._mapError(err, FileSystemProviderErrorCode.NoPermissions);
		}
	}

	async rename(from: URI, to: URI, opts: IFileOverwriteOptions): Promise<void> {
		const connection = await this._getConnection(from.authority);
		try {
			const originalFrom = this._decodeUri(from);
			const originalTo = this._decodeUri(to);
			await connection.resourceMove({ channel: ROOT_STATE_URI, source: originalFrom.toString(), destination: originalTo.toString(), failIfExists: !opts.overwrite });
		} catch (err) {
			throw this._mapError(err, FileSystemProviderErrorCode.NoPermissions);
		}
	}

	async copy(from: URI, to: URI, opts: IFileOverwriteOptions): Promise<void> {
		const connection = await this._getConnection(from.authority);
		try {
			const originalFrom = this._decodeUri(from);
			const originalTo = this._decodeUri(to);
			await connection.resourceCopy({ channel: ROOT_STATE_URI, source: originalFrom.toString(), destination: originalTo.toString(), failIfExists: !opts.overwrite });
		} catch (err) {
			throw this._mapError(err, FileSystemProviderErrorCode.NoPermissions);
		}
	}

	/**
	 * Negotiate access to {@link resource} with the receiver, asking for the
	 * granted modes in {@link opts}. Used after a `NoPermissions` failure to
	 * prompt the receiver to grant access; the caller can then retry.
	 *
	 * Resolves on success. Rejects if the receiver denies, the connection
	 * is missing, or the connection doesn't implement `resourceRequest`.
	 */
	async requestResourceAccess(resource: URI, opts: { readonly read?: boolean; readonly write?: boolean }): Promise<void> {
		const connection = await this._getConnection(resource.authority);
		if (!connection.resourceRequest) {
			throw createFileSystemProviderError(
				`Connection for ${resource.authority} does not support resourceRequest`,
				FileSystemProviderErrorCode.Unavailable,
			);
		}
		const originalUri = this._decodeUri(resource);
		try {
			await connection.resourceRequest({
				channel: ROOT_STATE_URI,
				uri: originalUri.toString(),
				read: opts.read,
				write: opts.write,
			});
		} catch (err) {
			throw this._mapError(err, FileSystemProviderErrorCode.NoPermissions);
		}
	}

	// ---- Internals ----------------------------------------------------------

	private async _getConnection(authority: string): Promise<IRemoteFilesystemConnection> {
		return (await this._getConnectionState(authority)).connection;
	}

	private async _getConnectionState(authority: string): Promise<{ connection: IRemoteFilesystemConnection; entry: IAuthorityEntry; version: number }> {
		authority = this._normalizeAuthority(authority);
		const entry = this._authorities.get(authority);
		if (!entry) {
			throw createFileSystemProviderError(
				`No connection for authority: ${authority}`,
				FileSystemProviderErrorCode.Unavailable,
			);
		}

		const active = entry.connections.at(-1);
		const version = entry.activeConnectionVersion.get();
		if (active) {
			return { connection: active, entry, version };
		}
		// Eviction and provider disposal also bump the version, so this settles.
		await waitForState(entry.activeConnectionVersion, v => v !== version);
		return this._getConnectionState(authority);
	}

	private async _readFromConnection<T>(authority: string, operation: (connection: IRemoteFilesystemConnection) => Promise<T>): Promise<T> {
		authority = this._normalizeAuthority(authority);
		while (true) {
			const { connection, entry, version } = await this._getConnectionState(authority);
			if (this._authorities.get(authority) !== entry || entry.activeConnectionVersion.get() !== version) {
				continue;
			}
			const stopWaiting = new CancellationTokenSource();
			try {
				const result = await Promise.race([
					operation(connection).then(value => ({ kind: 'result' as const, value })),
					waitForState(entry.activeConnectionVersion, v => v !== version, undefined, stopWaiting.token).then(() => ({ kind: 'connectionChanged' as const })),
				]);
				if (result.kind === 'result') {
					return result.value;
				}
			} catch (error) {
				const latest = this._authorities.get(authority);
				if (latest === entry && latest.activeConnectionVersion.get() === version) {
					throw error;
				}
			} finally {
				stopWaiting.dispose(true);
			}
		}
	}

	/**
	 * Translate a thrown error from a {@link IRemoteFilesystemConnection}
	 * into a {@link FileSystemProviderError}. Preserves `PermissionDenied`
	 * (-32009) as `NoPermissions` so callers can distinguish a
	 * permission failure from `NotFound` and decide whether to negotiate
	 * via {@link requestResourceAccess}.
	 */
	private _mapError(err: unknown, defaultCode: FileSystemProviderErrorCode): Error {
		if (err instanceof ProtocolError && err.code === AhpErrorCodes.AuthRequired) {
			return createFileSystemProviderError(err.message, FileSystemProviderErrorCode.Unavailable);
		}
		if (err instanceof ProtocolError && err.code === AhpErrorCodes.PermissionDenied) {
			return createFileSystemProviderError(err.message, FileSystemProviderErrorCode.NoPermissions);
		}
		if (err instanceof Error && toFileSystemProviderErrorCode(err) !== FileSystemProviderErrorCode.Unknown) {
			return err;
		}
		return createFileSystemProviderError(
			err instanceof Error ? err.message : String(err),
			defaultCode,
		);
	}

	/**
	 * Resolve a decoded resource over {@link connection}. Shared by
	 * {@link stat} and {@link realpath}.
	 */
	private _resolve(connection: IRemoteFilesystemConnection, decoded: URI): Promise<ResourceResolveResult> {
		return connection.resourceResolve({ channel: ROOT_STATE_URI, uri: decoded.toString() });
	}

	private async _listDirectory(authority: string, resource: URI): Promise<readonly DirectoryEntry[]> {
		try {
			const originalUri = this._decodeUri(resource);
			const result = await this._readFromConnection(authority, connection => connection.resourceList(originalUri));
			return result.entries;
		} catch (err) {
			throw this._mapError(err, FileSystemProviderErrorCode.Unavailable);
		}
	}
}

// ---- Agent Host filesystem (client reads agent host files) ------------------

/**
 * Filesystem provider for accessing agent host files from the
 * client side. Registered under the `vscode-agent-host` scheme.
 *
 * ```
 * vscode-agent-host://[connectionAuthority]/[originalScheme]/[originalAuthority]/[originalPath]
 * ```
 */
export class AgentHostFileSystemProvider extends AHPFileSystemProvider {
	protected override _normalizeAuthority(authority: string): string {
		return authority.toLowerCase();
	}

	protected _decodeUri(resource: URI): URI {
		return fromAgentHostUri(resource);
	}

	protected _encodeUri(resource: URI, authority: string): URI {
		return toAgentHostUri(resource, authority);
	}
}

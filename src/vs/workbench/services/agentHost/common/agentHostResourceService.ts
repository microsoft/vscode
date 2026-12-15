/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise } from '../../../../base/common/async.js';
import { VSBuffer, decodeBase64 } from '../../../../base/common/buffer.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ResourceSet } from '../../../../base/common/map.js';
import { IObservable, derived, observableValue } from '../../../../base/common/observable.js';
import { extUri } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ITextModelService } from '../../../../editor/common/services/resolverService.js';
import {
	AgentHostAccessMode,
	AgentHostLocalFilePermissionsSettingId,
	AgentHostPermissionMode,
	type AgentHostPermissionGrant,
	AgentHostPermissionsSetting,
	AgentHostResourceIdentity,
	AgentHostResourcePermissionError,
	IAgentHostResourceService,
	IPendingResourceRequest,
	IResourceListResult,
	IResourceReadResult,
	LOCAL_AGENT_HOST_RESOURCE_IDENTITY,
} from '../../../../platform/agentHost/common/agentHostResourceService.js';
import { getGlobalConfigurationValue } from '../../../../platform/agentHost/common/agentHostConfigurationSync.js';
import { normalizeRemoteAgentHostAddress } from '../../../../platform/agentHost/common/agentHostUri.js';
import {
	ContentEncoding,
	DirectoryEntry,
	ResourceCopyParams, ResourceDeleteParams, ResourceMkdirParams, ResourceMoveParams,
	ResourceRequestParams, ResourceResolveParams, ResourceResolveResult, ResourceType, ResourceWriteParams,
} from '../../../../platform/agentHost/common/state/protocol/commands.js';
import { ROOT_STATE_URI } from '../../../../platform/agentHost/common/state/sessionState.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../platform/log/common/log.js';

interface IInternalPendingRequest extends IPendingResourceRequest {
	readonly deferred: DeferredPromise<void>;
	readonly lexicalUri: URI;
}

interface IInMemoryGrant {
	readonly identity: AgentHostResourceIdentity;
	readonly uri: URI;
	/**
	 * Resolves to the realpath'd URI for the grant. Stored as a promise so
	 * `grantImplicitRead` can return synchronously while the realpath lookup
	 * is in flight; consumers in `_isCovered` await the resolved URI before
	 * comparing, so a check that happens before the lookup completes still
	 * compares against the canonical path. Always resolves (never rejects).
	 */
	readonly realpath: Promise<URI>;
	readonly mode: AgentHostAccessMode;
}

function getGrantMode(grant: AgentHostPermissionGrant | undefined): AgentHostAccessMode | undefined {
	if (grant === AgentHostAccessMode.Read || grant === AgentHostAccessMode.ReadWrite) {
		return grant;
	}
	if (typeof grant === 'object' && grant !== null && (grant.mode === AgentHostAccessMode.Read || grant.mode === AgentHostAccessMode.ReadWrite)) {
		return grant.mode;
	}
	return undefined;
}

function settled(promise: Promise<unknown>): Promise<void> {
	return promise.then(() => undefined, () => undefined);
}

/**
 * Runs exclusive tasks alone and shared tasks alongside each other, in the
 * order they were queued.
 */
class SharedExclusiveLock {
	private _lastExclusive: Promise<void> = Promise.resolve();
	private _all: Promise<void> = Promise.resolve();

	shared<T>(task: () => Promise<T>): Promise<T> {
		const result = this._lastExclusive.then(task);
		this._all = Promise.all([this._all, settled(result)]).then(() => undefined);
		return result;
	}

	exclusive<T>(task: () => Promise<T>): Promise<T> {
		const result = this._all.then(task);
		this._lastExclusive = this._all = settled(result);
		return result;
	}
}

function normalizeResourceIdentity(identity: AgentHostResourceIdentity): AgentHostResourceIdentity {
	return identity === LOCAL_AGENT_HOST_RESOURCE_IDENTITY ? identity : normalizeRemoteAgentHostAddress(identity);
}

/**
 * Default implementation of {@link IAgentHostResourceService} — the unified
 * owner of agent-host-facing filesystem operations and the permission
 * policy that gates them. Reads transparently fall back to
 * {@link ITextModelService} so virtual resources (untitled documents,
 * notebook cells, ...) work without the host having to know about them.
 *
 * Permission storage shape (in user settings):
 *
 * ```jsonc
 * "chat.agentHost.localFilePermissions": {
 *   "localhost:3000": {
 *     "file:///Users/me/.gitconfig": "r",
 *     "file:///Users/me/.agentConfig": "rw"
 *   }
 * }
 * ```
 *
 * - Keys are remote addresses normalized via
 *   {@link normalizeRemoteAgentHostAddress}.
 * - Values are URI strings → `r` | `rw`. Descendant URIs are covered by a
 *   parent grant.
 */
export class AgentHostResourceService extends Disposable implements IAgentHostResourceService {
	declare readonly _serviceBrand: undefined;

	private readonly _inMemoryGrants = new Map<string, IInMemoryGrant>();
	private readonly _pending = observableValue<readonly IInternalPendingRequest[]>('agentHostResources.pending', []);
	private readonly _remoteOperations = new Map<AgentHostResourceIdentity, SharedExclusiveLock>();

	readonly allPending: IObservable<readonly IPendingResourceRequest[]> = this._pending;

	constructor(
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IFileService private readonly _fileService: IFileService,
		@ITextModelService private readonly _textModelService: ITextModelService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
	}

	// ---- Gated FS operations ------------------------------------------------

	list(identity: AgentHostResourceIdentity, uri: URI): Promise<IResourceListResult> {
		return this._runShared(identity, async () => {
			const normalized = normalizeResourceIdentity(identity);
			const canonical = await this._canonicalize(uri);
			if (!canonical) {
				throw new AgentHostResourcePermissionError(undefined);
			}
			if (!await this._isCovered(normalized, canonical, AgentHostPermissionMode.Read)) {
				const entries = await this._getGrantedChildren(normalized, extUri.normalizePath(uri));
				if (entries) {
					return { entries };
				}
				throw new AgentHostResourcePermissionError({ channel: ROOT_STATE_URI, uri: uri.toString(), read: true });
			}
			const stat = await this._fileService.resolve(uri);
			if (!stat.isDirectory) {
				throw new Error(`Resource is not a directory: ${uri.toString()}`);
			}
			return {
				entries: (stat.children ?? []).map(c => ({
					name: c.name,
					type: c.isDirectory ? 'directory' : 'file',
				})),
			};
		});
	}

	read(identity: AgentHostResourceIdentity, uri: URI): Promise<IResourceReadResult> {
		return this._runShared(identity, async () => {
			await this._gate(identity, uri, AgentHostPermissionMode.Read, { channel: ROOT_STATE_URI, uri: uri.toString(), read: true });
			try {
				const content = await this._fileService.readFile(uri);
				return { bytes: content.value };
			} catch (err) {
				const virtual = await this._readVirtual(uri);
				if (virtual) {
					return { bytes: virtual };
				}
				throw err;
			}
		});
	}

	write(identity: AgentHostResourceIdentity, params: ResourceWriteParams): Promise<void> {
		return this._runShared(identity, async () => {
			const uri = URI.parse(params.uri);
			await this._gate(identity, uri, AgentHostPermissionMode.Write, { channel: ROOT_STATE_URI, uri: uri.toString(), write: true });
			const buf = params.encoding === ContentEncoding.Base64
				? decodeBase64(params.data)
				: VSBuffer.fromString(params.data);
			try {
				if (params.createOnly) {
					await this._fileService.createFile(uri, buf, { overwrite: false });
				} else {
					await this._fileService.writeFile(uri, buf);
				}
			} catch (err) {
				if (await this._writeVirtual(uri, buf)) {
					return;
				}
				throw err;
			}
		});
	}

	del(identity: AgentHostResourceIdentity, params: ResourceDeleteParams): Promise<void> {
		return this._runShared(identity, async () => {
			const uri = URI.parse(params.uri);
			await this._gate(identity, uri, AgentHostPermissionMode.Write, { channel: ROOT_STATE_URI, uri: uri.toString(), write: true });
			await this._fileService.del(uri, { recursive: !!params.recursive });
		});
	}

	move(identity: AgentHostResourceIdentity, params: ResourceMoveParams): Promise<void> {
		return this._runExclusive(identity, async () => {
			const source = URI.parse(params.source);
			const destination = URI.parse(params.destination);
			await this._gate(identity, source, AgentHostPermissionMode.Write, { channel: ROOT_STATE_URI, uri: source.toString(), write: true });
			await this._gate(identity, destination, AgentHostPermissionMode.Write, { channel: ROOT_STATE_URI, uri: destination.toString(), write: true });
			await this._assertNestedSymlinksReadable(identity, source);
			await this._fileService.move(source, destination, !params.failIfExists);
		});
	}

	copy(identity: AgentHostResourceIdentity, params: ResourceCopyParams): Promise<void> {
		return this._runExclusive(identity, async () => {
			const source = URI.parse(params.source);
			const destination = URI.parse(params.destination);
			await this._gate(identity, source, AgentHostPermissionMode.Read, { channel: ROOT_STATE_URI, uri: source.toString(), read: true });
			await this._gate(identity, destination, AgentHostPermissionMode.Write, { channel: ROOT_STATE_URI, uri: destination.toString(), write: true });
			await this._assertNestedSymlinksReadable(identity, source);
			await this._fileService.copy(source, destination, !params.failIfExists);
		});
	}

	resolve(identity: AgentHostResourceIdentity, params: ResourceResolveParams): Promise<ResourceResolveResult> {
		return this._runShared(identity, async () => {
			const uri = URI.parse(params.uri);
			await this._gate(identity, uri, AgentHostPermissionMode.Read, { channel: ROOT_STATE_URI, uri: uri.toString(), read: true });
			let stat;
			try {
				stat = await this._fileService.stat(uri);
			} catch (err) {
				const virtual = await this._statVirtual(uri);
				if (virtual) {
					return virtual;
				}
				throw err;
			}
			let type: ResourceType;
			if (stat.isSymbolicLink && params.followSymlinks === false) {
				type = ResourceType.Symlink;
			} else if (stat.isDirectory) {
				type = ResourceType.Directory;
			} else {
				type = ResourceType.File;
			}
			return {
				uri: uri.toString(),
				type,
				...(stat.size !== undefined ? { size: stat.size } : {}),
				...(stat.mtime !== undefined ? { mtime: new Date(stat.mtime).toISOString() } : {}),
				...(stat.ctime !== undefined ? { ctime: new Date(stat.ctime).toISOString() } : {}),
				...(stat.etag ? { etag: stat.etag } : {}),
			};
		});
	}

	mkdir(identity: AgentHostResourceIdentity, params: ResourceMkdirParams): Promise<void> {
		return this._runShared(identity, async () => {
			const uri = URI.parse(params.uri);
			await this._gate(identity, uri, AgentHostPermissionMode.Write, { channel: ROOT_STATE_URI, uri: uri.toString(), write: true });
			const existing = await this._fileService.stat(uri).catch(() => undefined);
			if (existing && !existing.isDirectory) {
				throw new Error(`Path exists and is not a directory: ${uri.toString()}`);
			}
			await this._fileService.createFolder(uri);
		});
	}

	// ---- Permission requests / observables ---------------------------------

	async check(identity: AgentHostResourceIdentity, uri: URI, mode: AgentHostPermissionMode): Promise<boolean> {
		const normalized = normalizeResourceIdentity(identity);
		if (normalized === LOCAL_AGENT_HOST_RESOURCE_IDENTITY) {
			return true;
		}
		const canonical = await this._canonicalize(uri);
		return !!canonical && this._isCovered(normalized, canonical, mode);
	}

	async request(identity: AgentHostResourceIdentity, params: ResourceRequestParams): Promise<void> {
		const normalized = normalizeResourceIdentity(identity);
		if (normalized === LOCAL_AGENT_HOST_RESOURCE_IDENTITY) {
			return;
		}
		const lexical = extUri.normalizePath(URI.parse(params.uri));
		const canonical = await this._canonicalize(lexical);
		if (!canonical) {
			throw new AgentHostResourcePermissionError(undefined);
		}
		const wantsWrite = params.write === true;
		const wantsRead = params.read === true || !wantsWrite;

		if (wantsRead && !await this._isCovered(normalized, canonical, AgentHostPermissionMode.Read)) {
			await this._enqueue(normalized, canonical, lexical, AgentHostPermissionMode.Read);
		}
		if (wantsWrite && !await this._isCovered(normalized, canonical, AgentHostPermissionMode.Write)) {
			await this._enqueue(normalized, canonical, lexical, AgentHostPermissionMode.Write);
		}
	}

	pendingFor(address: string): IObservable<readonly IPendingResourceRequest[]> {
		const normalized = normalizeRemoteAgentHostAddress(address);
		return derived(reader => this._pending.read(reader).filter(r => r.address === normalized));
	}

	findPending(id: string): IPendingResourceRequest | undefined {
		return this._pending.get().find(r => r.id === id);
	}

	grantImplicitRead(identity: AgentHostResourceIdentity, uri: URI): IDisposable {
		const handle = generateUuid();
		const lexical = extUri.normalizePath(uri);
		const realpath = this._fileService.realpath(lexical).then(
			real => real ?? lexical,
			() => lexical,
		);
		this._inMemoryGrants.set(handle, {
			identity: normalizeResourceIdentity(identity),
			uri: lexical,
			realpath,
			mode: AgentHostAccessMode.Read,
		});
		return toDisposable(() => this._inMemoryGrants.delete(handle));
	}

	connectionClosed(identity: AgentHostResourceIdentity): void {
		const normalized = normalizeResourceIdentity(identity);

		for (const [handle, grant] of this._inMemoryGrants) {
			if (grant.identity === normalized) {
				this._inMemoryGrants.delete(handle);
			}
		}

		if (normalized === LOCAL_AGENT_HOST_RESOURCE_IDENTITY) {
			return;
		}
		const cancel = new CancellationError();
		const remaining: IInternalPendingRequest[] = [];
		for (const request of this._pending.get()) {
			if (request.address === normalized) {
				request.deferred.error(cancel);
			} else {
				remaining.push(request);
			}
		}
		if (remaining.length !== this._pending.get().length) {
			this._pending.set(remaining, undefined);
		}
	}

	// ---- internals ---------------------------------------------------------

	private async _gate(
		identity: AgentHostResourceIdentity,
		uri: URI,
		mode: AgentHostPermissionMode,
		deniedRequest: ResourceRequestParams,
	): Promise<void> {
		const normalized = normalizeResourceIdentity(identity);
		if (normalized === LOCAL_AGENT_HOST_RESOURCE_IDENTITY) {
			return;
		}
		const canonical = await this._canonicalize(uri);
		if (!canonical) {
			// No grant can make an unresolvable path safe, so don't ask for one.
			throw new AgentHostResourcePermissionError(undefined);
		}
		if (!await this._isCovered(normalized, canonical, mode)) {
			throw new AgentHostResourcePermissionError(deniedRequest);
		}
	}

	private _runShared<T>(identity: AgentHostResourceIdentity, task: () => Promise<T>): Promise<T> {
		const lock = this._getRemoteOperationsLock(identity);
		return lock ? lock.shared(task) : task();
	}

	/**
	 * Moves and copies can relocate a relative symlink so that it resolves
	 * somewhere else, which would invalidate the grant checks of any
	 * operation the same host runs at the same time. Run them alone.
	 */
	private _runExclusive<T>(identity: AgentHostResourceIdentity, task: () => Promise<T>): Promise<T> {
		const lock = this._getRemoteOperationsLock(identity);
		return lock ? lock.exclusive(task) : task();
	}

	private _getRemoteOperationsLock(identity: AgentHostResourceIdentity): SharedExclusiveLock | undefined {
		const normalized = normalizeResourceIdentity(identity);
		if (normalized === LOCAL_AGENT_HOST_RESOURCE_IDENTITY) {
			return undefined;
		}
		let lock = this._remoteOperations.get(normalized);
		if (!lock) {
			lock = new SharedExclusiveLock();
			this._remoteOperations.set(normalized, lock);
		}
		return lock;
	}

	/**
	 * Recursive moves and copies can replace nested symlinks with the content
	 * they point to, e.g. when a move across devices falls back to copying or
	 * when a symlink cannot be recreated at the destination. Gating only the
	 * source and destination would then let a host copy content from outside
	 * its grants into them, so require every symlink below {@link source},
	 * including symlinks inside linked directories, to resolve to a location
	 * the host can read. Callers hold the exclusive lock, so the host cannot
	 * change the tree between this check and the operation.
	 */
	private async _assertNestedSymlinksReadable(identity: AgentHostResourceIdentity, source: URI): Promise<void> {
		const normalized = normalizeResourceIdentity(identity);
		if (normalized === LOCAL_AGENT_HOST_RESOURCE_IDENTITY) {
			return;
		}
		const visited = new ResourceSet(uri => extUri.getComparisonKey(uri));
		const pending = [source];
		let directory: URI | undefined;
		while ((directory = pending.pop())) {
			const canonicalDirectory = await this._canonicalize(directory);
			if (!canonicalDirectory) {
				throw new AgentHostResourcePermissionError(undefined);
			}
			if (visited.has(canonicalDirectory)) {
				continue;
			}
			visited.add(canonicalDirectory);
			const stat = await this._fileService.resolve(directory);
			for (const child of stat.children ?? []) {
				if (child.isSymbolicLink) {
					const target = await this._canonicalize(child.resource);
					// A dereferencing copy skips a dangling link and fails on any
					// other link it cannot resolve, so neither can leak content.
					if (target && !await this._isCovered(normalized, target, AgentHostPermissionMode.Read)) {
						throw new AgentHostResourcePermissionError({ channel: ROOT_STATE_URI, uri: child.resource.toString(), read: true });
					}
				}
				if (child.isDirectory) {
					pending.push(child.resource);
				}
			}
		}
	}

	private async _readVirtual(uri: URI): Promise<VSBuffer | undefined> {
		try {
			const ref = await this._textModelService.createModelReference(uri);
			try {
				return VSBuffer.fromString(ref.object.textEditorModel.getValue());
			} finally {
				ref.dispose();
			}
		} catch {
			return undefined;
		}
	}

	/**
	 * Write {@link bytes} as text into the resolved text model for {@link uri},
	 * if one can be resolved and is writable. Returns `true` when the model was
	 * updated, `false` otherwise (no provider, readonly, decode failure).
	 */
	private async _writeVirtual(uri: URI, bytes: VSBuffer): Promise<boolean> {
		try {
			const ref = await this._textModelService.createModelReference(uri);
			try {
				if (ref.object.isReadonly()) {
					return false;
				}
				ref.object.textEditorModel.setValue(bytes.toString());
				return true;
			} finally {
				ref.dispose();
			}
		} catch {
			return false;
		}
	}

	/**
	 * Resolve {@link uri} via {@link ITextModelService} and synthesize a
	 * {@link ResourceResolveResult} so virtual resources stat as `File` with
	 * a size matching their text content. Returns `undefined` if no model
	 * can be resolved.
	 */
	private async _statVirtual(uri: URI): Promise<ResourceResolveResult | undefined> {
		try {
			const ref = await this._textModelService.createModelReference(uri);
			try {
				const size = VSBuffer.fromString(ref.object.textEditorModel.getValue()).byteLength;
				return {
					uri: uri.toString(),
					type: ResourceType.File,
					size,
				};
			} finally {
				ref.dispose();
			}
		} catch {
			return undefined;
		}
	}

	/**
	 * Resolve {@link uri} against the local filesystem, collapsing `..`
	 * segments and following symlinks so the policy check sees the same
	 * path the OS will actually open. For URIs that don't exist (e.g. a
	 * `resourceWrite` for a new file), realpath the deepest existing
	 * ancestor and re-append the missing suffix.
	 *
	 * Returns `undefined` when a path component exists but cannot be
	 * resolved, such as a dangling symlink: writing through it would create
	 * its target wherever it points, so no grant can cover it.
	 */
	private async _canonicalize(uri: URI): Promise<URI | undefined> {
		const normalized = extUri.normalizePath(uri);
		if (!await this._fileService.canHandleResource(normalized)) {
			// Virtual resources such as untitled documents have no symlinks to resolve.
			return normalized;
		}
		const suffix: string[] = [];
		let current = normalized;
		while (true) {
			let real: URI | undefined;
			try {
				real = await this._fileService.realpath(current);
			} catch {
				if (!await this._isMissing(current)) {
					return undefined;
				}
			}
			if (real) {
				return suffix.length ? extUri.joinPath(real, ...suffix) : real;
			}
			const parent = extUri.dirname(current);
			if (extUri.isEqual(parent, current)) {
				return normalized;
			}
			suffix.unshift(extUri.basename(current));
			current = parent;
		}
	}

	private async _isMissing(uri: URI): Promise<boolean> {
		try {
			await this._fileService.stat(uri);
			return false;
		} catch (err) {
			return toFileOperationResult(err) === FileOperationResult.FILE_NOT_FOUND;
		}
	}

	private async _isCovered(identity: AgentHostResourceIdentity, canonicalUri: URI, mode: AgentHostPermissionMode): Promise<boolean> {
		if (identity === LOCAL_AGENT_HOST_RESOURCE_IDENTITY) {
			return true;
		}
		const requireWrite = mode === AgentHostPermissionMode.Write;

		for (const grant of this._readPersistedGrants(identity)) {
			if (requireWrite && grant.mode !== AgentHostAccessMode.ReadWrite) {
				continue;
			}
			if (extUri.isEqualOrParent(canonicalUri, grant.uri)) {
				return true;
			}
		}

		const candidates: Promise<URI>[] = [];
		for (const grant of this._inMemoryGrants.values()) {
			if (grant.identity !== identity) {
				continue;
			}
			if (requireWrite && grant.mode !== AgentHostAccessMode.ReadWrite) {
				continue;
			}
			candidates.push(grant.realpath);
		}
		const realpaths = await Promise.all(candidates);
		return realpaths.some(uri => extUri.isEqualOrParent(canonicalUri, uri));
	}

	private async _getGrantedChildren(identity: AgentHostResourceIdentity, directory: URI): Promise<DirectoryEntry[] | undefined> {
		if (identity === LOCAL_AGENT_HOST_RESOURCE_IDENTITY) {
			return undefined;
		}
		const grantUris = [...this._readPersistedGrants(identity)]
			.filter(grant => grant.mode === AgentHostAccessMode.Read || grant.mode === AgentHostAccessMode.ReadWrite)
			.map(grant => grant.lexicalUri);
		for (const grant of this._inMemoryGrants.values()) {
			if (grant.identity === identity) {
				grantUris.push(grant.uri);
			}
		}

		const grantedChildren = new ResourceSet(uri => extUri.getComparisonKey(uri));
		for (const grantUri of grantUris) {
			if (extUri.isEqual(directory, grantUri) || !extUri.isEqualOrParent(grantUri, directory)) {
				continue;
			}
			const relativePath = extUri.relativePath(directory, grantUri);
			const segments = relativePath?.split('/').filter(Boolean);
			if (!segments?.length) {
				continue;
			}

			const name = segments[0];
			const childUri = extUri.joinPath(directory, name);
			grantedChildren.add(childUri);
		}

		if (grantedChildren.size === 0) {
			return undefined;
		}

		const stat = await this._fileService.resolve(directory);
		if (!stat.isDirectory) {
			throw new Error(`Resource is not a directory: ${directory.toString()}`);
		}
		return (stat.children ?? [])
			.filter(child => grantedChildren.has(extUri.joinPath(directory, child.name)))
			.map(child => ({
				name: child.name,
				type: child.isDirectory ? 'directory' : 'file',
			}));
	}

	private _enqueue(address: string, canonicalUri: URI, lexicalUri: URI, mode: AgentHostPermissionMode): Promise<void> {
		const existing = this._pending.get().find(r =>
			r.address === address && r.mode === mode && extUri.isEqual(r.uri, canonicalUri));
		if (existing) {
			return existing.deferred.p;
		}

		const deferred = new DeferredPromise<void>();
		const request: IInternalPendingRequest = {
			id: generateUuid(),
			address,
			uri: canonicalUri,
			lexicalUri,
			mode,
			deferred,
			allow: () => this._resolve(request, 'memory'),
			allowAlways: () => this._resolve(request, 'persist'),
			deny: () => {
				this._dropPending(request);
				deferred.error(new CancellationError());
			},
		};
		this._pending.set([...this._pending.get(), request], undefined);
		return deferred.p;
	}

	private _resolve(request: IInternalPendingRequest, scope: 'memory' | 'persist'): void {
		const accessMode = request.mode === AgentHostPermissionMode.Write
			? AgentHostAccessMode.ReadWrite
			: AgentHostAccessMode.Read;

		this._inMemoryGrants.set(generateUuid(), {
			identity: request.address,
			uri: request.lexicalUri,
			realpath: Promise.resolve(request.uri),
			mode: accessMode,
		});

		if (scope === 'persist') {
			void this._persistGrant(request.address, request.uri, request.lexicalUri, request.mode).catch(err => {
				this._logService.warn('[AgentHostResourceService] Failed to persist grant', err);
			});
		}

		this._dropPending(request);
		request.deferred.complete();
	}

	private _dropPending(request: IInternalPendingRequest): void {
		const next = this._pending.get().filter(r => r !== request);
		if (next.length !== this._pending.get().length) {
			this._pending.set(next, undefined);
		}
	}

	private *_readPersistedGrants(address: string): Iterable<{ uri: URI; lexicalUri: URI; mode: AgentHostAccessMode }> {
		const forAddress = getGlobalConfigurationValue<AgentHostPermissionsSetting>(
			this._configurationService,
			AgentHostLocalFilePermissionsSettingId,
		)?.[address];
		if (!forAddress) {
			return;
		}
		for (const [uriStr, grant] of Object.entries(forAddress)) {
			const mode = getGrantMode(grant);
			if (!mode) {
				continue;
			}
			try {
				const uri = URI.parse(uriStr);
				let lexicalUri = uri;
				if (typeof grant === 'object' && typeof grant.lexicalUri === 'string') {
					try {
						lexicalUri = URI.parse(grant.lexicalUri);
					} catch {
						// Fall back to the canonical URI for malformed lexical metadata.
					}
				}
				yield { uri, lexicalUri, mode };
			} catch {
				// Ignore malformed URI keys.
			}
		}
	}

	private async _persistGrant(address: string, uri: URI, lexicalUri: URI, mode: AgentHostPermissionMode): Promise<void> {
		const requested: AgentHostAccessMode = mode === AgentHostPermissionMode.Write
			? AgentHostAccessMode.ReadWrite
			: AgentHostAccessMode.Read;

		for (const grant of this._readPersistedGrants(address)) {
			const covers = grant.mode === AgentHostAccessMode.ReadWrite || requested === AgentHostAccessMode.Read;
			if (covers && extUri.isEqualOrParent(uri, grant.uri)) {
				return;
			}
		}

		const { target, value } = this._inspectScopedSetting();
		const forAddress: Record<string, AgentHostPermissionGrant> = { ...(value[address] ?? {}) };
		const uriKey = uri.toString();
		const existing = forAddress[uriKey];
		if (getGrantMode(existing) === AgentHostAccessMode.ReadWrite) {
			return;
		}
		if (typeof existing === 'object') {
			forAddress[uriKey] = { mode: requested, lexicalUri: existing.lexicalUri };
		} else if (!extUri.isEqual(uri, lexicalUri)) {
			forAddress[uriKey] = { mode: requested, lexicalUri: lexicalUri.toString() };
		} else {
			forAddress[uriKey] = requested;
		}

		await this._configurationService.updateValue(
			AgentHostLocalFilePermissionsSettingId,
			{ ...value, [address]: forAddress },
			target,
		);
	}

	private _inspectScopedSetting(): { target: ConfigurationTarget; value: AgentHostPermissionsSetting } {
		const inspected = this._configurationService.inspect<AgentHostPermissionsSetting>(AgentHostLocalFilePermissionsSettingId);
		if (inspected.applicationValue !== undefined) {
			return { target: ConfigurationTarget.APPLICATION, value: inspected.applicationValue };
		}
		if (inspected.userLocalValue !== undefined) {
			return { target: ConfigurationTarget.USER_LOCAL, value: inspected.userLocalValue };
		}
		if (inspected.userRemoteValue !== undefined) {
			return { target: ConfigurationTarget.USER_REMOTE, value: inspected.userRemoteValue };
		}
		if (inspected.userValue !== undefined) {
			return { target: ConfigurationTarget.USER, value: inspected.userValue };
		}
		return { target: ConfigurationTarget.APPLICATION, value: {} };
	}
}

registerSingleton(IAgentHostResourceService, AgentHostResourceService, InstantiationType.Delayed);

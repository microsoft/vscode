/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as tar from 'tar';
import type { IRuntimePayloadIntegrity } from '../../../base/common/product.js';
import { RunOnceScheduler } from '../../../base/common/async.js';
import { VSBuffer } from '../../../base/common/buffer.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { CancellationError } from '../../../base/common/errors.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import * as path from '../../../base/common/path.js';
import { format2 } from '../../../base/common/strings.js';
import { URI } from '../../../base/common/uri.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { detectLibcSync, type LibcFamily } from '../../../base/node/libc.js';
import { sha256OfDirectory, sha256OfFile } from '../../../base/node/directoryHash.js';
import { withFilePublishLock } from '../../../base/node/filePublishLock.js';
import { INativeEnvironmentService } from '../../environment/common/environment.js';
import { FileOperationError, FileOperationResult, IFileService, toFileOperationResult } from '../../files/common/files.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { ILogService } from '../../log/common/log.js';
import { IProductService } from '../../product/common/productService.js';
import { IRequestService } from '../../request/common/request.js';
import { ITelemetryService } from '../../telemetry/common/telemetry.js';
import { IRequestContext } from '../../../base/parts/request/common/request.js';
import { IAgentHostStorageService } from './agentHostStorageService.js';
import { AGENT_SDK_CACHE_SENTINEL, removeUnusedAgentSdkVersions } from './agentSdkCache.js';
import { reportAgentSdkDownload } from './agentSdkDownloadTelemetry.js';

// #region Per-package strategy

/**
 * One agent-SDK package the downloader can fetch. Holds the per-package
 * knowledge that varies between Claude, Codex, and any future provider —
 * the package id, the env var that acts as a dev override, and one
 * boolean covering the only mapping detail that differs between SDKs
 * today (Claude has separate `linux-*-musl` SKUs; Codex's Linux binary
 * is statically musl-linked and ships as a single `linux-*` SKU).
 *
 * The downloader itself is package-agnostic: it consumes this interface and
 * never branches on `id`. Concrete `IAgentSdkPackage` instances live in
 * their owning agent module (e.g. `ClaudeSdkPackage` in
 * `claude/claudeAgentSdkService.ts`, `CodexSdkPackage` in
 * `codex/codexAgent.ts`) so Claude-specific / Codex-specific knowledge
 * stays in those modules — the downloader doesn't name the providers it
 * serves.
 *
 * Each shipped `product.json` carries one `{version, urlTemplate, integrityByTarget}` per
 * SDK. The downloader substitutes `{sdkTarget}` (resolved via
 * `resolveSdkTarget(pkg)`) into the template to get the per-target
 * tarball URL. This shape supports macOS Universal builds, where the
 * same `product.json` is shared by arm64 and x64 launches.
 */
export interface IAgentSdkPackage {
	/** Key under `product.agentSdks` — e.g. `'claude'`, `'codex'`. */
	readonly id: string;
	/**
	 * Brand display name for user-facing progress, e.g. `'Claude'`, `'Codex'`.
	 * The downloader puts this on {@link IAgentSdkDownloadProgress.displayName}
	 * so clients can build a localized "Downloading {displayName} Agent" label.
	 */
	readonly displayName: string;
	/** Env var that, when set, becomes the SDK root and short-circuits the download. */
	readonly devOverrideEnvVar: string;
	/**
	 * True iff this SDK publishes separate `linux-{x64,arm64}-musl`
	 * packages alongside the glibc default. Claude does; Codex doesn't
	 * (its Linux binary is statically musl-linked and runs on both).
	 */
	readonly hasSeparateMuslLinuxPackage: boolean;
}

/**
 * Per-host info used by `resolveSdkTarget`. Defaulted from the running
 * process; tests inject synthetic values to exercise targets the test
 * host doesn't actually run on (Universal-launch case, musl, etc.).
 */
export interface ISdkTargetHost {
	readonly platform: NodeJS.Platform;
	readonly arch: string;
	readonly libc: LibcFamily | undefined;
}

const SUPPORTED_PLATFORMS = new Set<NodeJS.Platform>(['linux', 'darwin', 'win32']);
const SUPPORTED_ARCHES = new Set<string>(['x64', 'arm64']);

/**
 * Resolves the build's `sdkTarget` suffix for the given host. Defaults
 * to the current Node process — production callers omit `host`; tests
 * pass a synthetic host to cover targets the test machine can't reach
 * (Universal launches from a single-arch host, musl Linux on macOS CI,
 * etc.).
 *
 *   - claude on glibc Linux: `linux-x64` / `linux-arm64`
 *   - claude on musl Linux:  `linux-x64-musl` / `linux-arm64-musl`
 *   - codex Linux (any libc): `linux-x64` / `linux-arm64`
 *   - everywhere else:       `<platform>-<arch>`
 *
 * Returns `undefined` when no SDK applies (`armhf`, web, etc.); the
 * downloader treats that the same as "no product config" and never
 * registers the provider.
 *
 * Mirror of the build pipeline's `getSdkTargetForBuild` (in
 * `build/agent-sdk/common.ts`) translated from build-time
 * `vscodePlatform` to runtime `process.platform` + libc detection.
 * Keep the two in sync when adding new target SKUs.
 */
export function resolveSdkTarget(
	pkg: Pick<IAgentSdkPackage, 'hasSeparateMuslLinuxPackage'>,
	host: ISdkTargetHost = { platform: process.platform, arch: process.arch, libc: detectLibcSync() },
): string | undefined {
	if (!SUPPORTED_PLATFORMS.has(host.platform) || !SUPPORTED_ARCHES.has(host.arch)) {
		return undefined;
	}
	if (host.platform === 'linux' && pkg.hasSeparateMuslLinuxPackage && host.libc === 'musl') {
		return `linux-${host.arch}-musl`;
	}
	return `${host.platform}-${host.arch}`;
}

// #endregion

// #region Service decorator

export const IAgentSdkDownloader = createDecorator<IAgentSdkDownloader>('agentSdkDownloader');

/** Lifecycle phase of a single SDK download (downloader-internal). */
export type AgentSdkDownloadPhase = 'started' | 'progress' | 'completed' | 'failed';

/**
 * A process-global download-progress sample fired on
 * {@link IAgentSdkDownloader.onDidDownloadProgress}. The downloader owns the
 * lifecycle: one `started`, throttled `progress` frames, then exactly one
 * terminal `completed` / `failed` — all sharing a `downloadId`. Concurrent
 * `loadSdkRoot` callers for the same tarball are deduped, so they observe one
 * shared download (one `downloadId`).
 */
export interface IAgentSdkDownloadProgress {
	/** Stable id for one download; coalesces frames and distinguishes concurrent fetches. */
	readonly downloadId: string;
	/** Package id, e.g. `'claude'` / `'codex'`. */
	readonly packageId: string;
	/** Brand display name, e.g. `'Claude'`. */
	readonly displayName: string;
	/** Lifecycle phase of this frame. */
	readonly phase: AgentSdkDownloadPhase;
	/** Bytes written so far. Monotonically non-decreasing within a `downloadId`. */
	readonly receivedBytes: number;
	/** Total bytes from `Content-Length`, or `undefined` when unknown (indeterminate). */
	readonly totalBytes: number | undefined;
	/** Whether a user-initiated flow explicitly requested that this download be surfaced. */
	readonly explicitlyRequested: boolean;
	/** Short, non-localized failure reason; present only when `phase: 'failed'`. */
	readonly error?: string;
}

export interface IAgentSdkDownloader {
	readonly _serviceBrand: undefined;

	/**
	 * Fires while a tarball is being fetched (cold cache only): one `started`,
	 * throttled `progress` samples, then one terminal `completed` / `failed`.
	 * Never fires for dev-override or cache-hit resolutions (no bytes move).
	 * Process-global so a single subscriber (the protocol server) can forward
	 * progress to clients regardless of which session triggered the fetch.
	 */
	readonly onDidDownloadProgress: Event<IAgentSdkDownloadProgress>;

	/** Whether the user has accepted future download-on-use for this package. */
	hasDownloadConsent(pkg: IAgentSdkPackage): boolean;

	/** Persist that the user accepted future download-on-use for this package. */
	recordDownloadConsent(pkg: IAgentSdkPackage): Promise<void>;

	/**
	 * Keep download progress visible for a user-initiated flow that does not
	 * have a session progress token, such as ChatGPT sign-in. Dispose the
	 * returned handle when the flow finishes.
	 */
	acquireDownloadProgressInterest(pkg: IAgentSdkPackage): IDisposable;

	/**
	 * Returns the absolute path of the SDK root directory — the directory that
	 * contains the package's `node_modules/` subtree. Callers resolve the
	 * package-specific entrypoint from there themselves.
	 *
	 * Resolution order:
	 *   1. dev-override env var (returned unchanged)
	 *   2. verified on-disk cache hit (`.complete` sentinel and matching tree hash)
	 *   3. download from `product.agentSdks?.[pkg.id]` with
	 *      `{sdkTarget}` substituted into the urlTemplate
	 *
	 * Repeated failures are latched for {@link LOAD_FAILURE_NEGATIVE_CACHE_MS}
	 * so a misconfigured CDN doesn't get hammered on every SDK method call.
	 */
	loadSdkRoot(pkg: IAgentSdkPackage, token: CancellationToken): Promise<string>;

	/**
	 * Cheap, synchronous gate used at startup to decide whether to register
	 * the corresponding agent provider. True iff the dev override is set, OR
	 * (`product.agentSdks?.[pkg.id]` is populated AND `pkg.currentSdkTarget()`
	 * resolves — i.e. an SDK exists for this host). Does NOT trigger a
	 * download.
	 */
	isAvailable(pkg: IAgentSdkPackage): boolean;

	/**
	 * True iff {@link loadSdkRoot} would resolve WITHOUT a network download —
	 * the dev override is set, or a completed cache for the configured version
	 * already exists on disk. False when product config is present but the
	 * cache is cold (a fetch would be required), and false when neither an
	 * override nor product config is configured.
	 *
	 * Checks the completed cache's tree hash (once per process) and never downloads.
	 * Eager / background callers (e.g. a provider listing its sessions at
	 * startup) use this to avoid kicking off a multi-second cold download
	 * before the user has asked for anything.
	 */
	isSdkResolvableWithoutDownload(pkg: IAgentSdkPackage): Promise<boolean>;

	/** Returns an existing SDK root without downloading or repairing its cache. */
	resolveInstalledSdkRoot(pkg: IAgentSdkPackage): Promise<string | undefined>;
}

// #endregion

// #region Implementation

/** How long a `loadSdkRoot` failure latches before we try again. */
const LOAD_FAILURE_NEGATIVE_CACHE_MS = 30_000;
const AGENT_SDK_DOWNLOAD_CONSENT_STORAGE_KEY = 'agentSdkDownloadConsent';

/**
 * Minimum gap between download-progress samples. A 70-95MB tarball over a fast
 * link produces thousands of chunks; without throttling we'd flood the progress
 * channel. ~250ms keeps the percentage visibly moving without spamming.
 */
const PROGRESS_EMIT_THROTTLE_MS = 250;

/** How long after startup the SDK cache cleanup runs, so it stays out of the way of startup work. */
const SDK_CACHE_CLEANUP_DELAY_MS = 30_000;

/** Minimum gap between refreshes of a cached SDK's last-used time while it keeps being used. */
const LAST_USED_REFRESH_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Parses a `Content-Length` header into a positive integer byte count, or
 * `undefined` when the header is absent, an array, or not a clean integer.
 */
function parseContentLength(header: string | string[] | undefined): number | undefined {
	if (typeof header !== 'string' || !/^\d+$/.test(header)) {
		return undefined;
	}
	const parsed = parseInt(header, 10);
	return parsed > 0 ? parsed : undefined;
}

export class AgentSdkDownloader extends Disposable implements IAgentSdkDownloader {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidDownloadProgress = this._register(new Emitter<IAgentSdkDownloadProgress>());
	readonly onDidDownloadProgress: Event<IAgentSdkDownloadProgress> = this._onDidDownloadProgress.event;

	/**
	 * In-flight downloads keyed by the destination `cacheDir` (which
	 * already encodes `<pkg>/<sdkVersion>/<sdkTarget>`). Concurrent
	 * `loadSdkRoot` calls in the same process share the same promise so
	 * we never download the same tarball twice. Universal launches that
	 * resolve to different targets get distinct entries because their
	 * cacheDirs differ.
	 */
	private readonly _pendingDownloads = new Map<string, Promise<string>>();
	/** Cache trees hashed in this process; the product's expected hash is immutable. */
	private readonly _verifiedCacheDirs = new Set<string>();
	/** Refcounted user-initiated progress interest, keyed by package id. */
	private readonly _explicitProgressInterest = new Map<string, number>();

	/**
	 * Negative cache: most recent failure per package id, with an expiry.
	 * While within the window, `loadSdkRoot` re-throws the cached error
	 * immediately instead of re-attempting the download. Without this, a
	 * broken CDN causes every SDK method call (poll-driven UIs hit this
	 * hard) to fire a fresh request.
	 *
	 * Keyed by `pkg.id` (not the finer cacheDir): CDN failures are
	 * effectively global per SDK (DNS, proxy auth, 5xx) and per-target
	 * latching wouldn't protect against the actual failure modes — the
	 * broader latch is intentional.
	 */
	private readonly _failureLatch = new Map<string, { error: Error; expiresAt: number }>();

	constructor(
		@INativeEnvironmentService private readonly _environmentService: INativeEnvironmentService,
		@IProductService private readonly _productService: IProductService,
		@IRequestService private readonly _requestService: IRequestService,
		@IFileService private readonly _fileService: IFileService,
		@ILogService private readonly _logService: ILogService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IAgentHostStorageService private readonly _storageService: IAgentHostStorageService,
	) {
		super();
		this._register(new RunOnceScheduler(() => {
			removeUnusedAgentSdkVersions(URI.file(this._cacheRoot()), this._productService.agentSdks, this._fileService, this._logService).catch(err => {
				this._logService.trace(`[AgentSdkDownloader] SDK cache cleanup failed: ${err}`);
			});
		}, SDK_CACHE_CLEANUP_DELAY_MS)).schedule();
	}

	isAvailable(pkg: IAgentSdkPackage): boolean {
		if (process.env[pkg.devOverrideEnvVar]) {
			return true;
		}
		return !!this._productService.agentSdks?.[pkg.id] && resolveSdkTarget(pkg) !== undefined;
	}

	hasDownloadConsent(pkg: IAgentSdkPackage): boolean {
		return this._readDownloadConsents().includes(pkg.id);
	}

	async recordDownloadConsent(pkg: IAgentSdkPackage): Promise<void> {
		const consented = this._readDownloadConsents();
		if (!consented.includes(pkg.id)) {
			await this._storageService.setAndFlush(AGENT_SDK_DOWNLOAD_CONSENT_STORAGE_KEY, [...consented, pkg.id]);
		}
	}

	private _readDownloadConsents(): readonly string[] {
		const stored = this._storageService.get<unknown>(AGENT_SDK_DOWNLOAD_CONSENT_STORAGE_KEY);
		return Array.isArray(stored) ? stored.filter(packageId => typeof packageId === 'string') : [];
	}

	acquireDownloadProgressInterest(pkg: IAgentSdkPackage): IDisposable {
		this._explicitProgressInterest.set(pkg.id, (this._explicitProgressInterest.get(pkg.id) ?? 0) + 1);
		return toDisposable(() => {
			const count = this._explicitProgressInterest.get(pkg.id) ?? 0;
			if (count <= 1) {
				this._explicitProgressInterest.delete(pkg.id);
			} else {
				this._explicitProgressInterest.set(pkg.id, count - 1);
			}
		});
	}

	async isSdkResolvableWithoutDownload(pkg: IAgentSdkPackage): Promise<boolean> {
		return (await this.resolveInstalledSdkRoot(pkg)) !== undefined;
	}

	async resolveInstalledSdkRoot(pkg: IAgentSdkPackage): Promise<string | undefined> {
		const override = process.env[pkg.devOverrideEnvVar];
		if (override) {
			return override;
		}
		const config = this._productService.agentSdks?.[pkg.id];
		if (!config) {
			return undefined;
		}
		const sdkTarget = resolveSdkTarget(pkg);
		if (!sdkTarget) {
			return undefined;
		}
		const integrity = this._integrityForTarget(pkg, sdkTarget);
		const root = this._cacheDir(pkg.id, config.version, sdkTarget);
		return await this._verifiedCache(root, URI.joinPath(URI.file(root), AGENT_SDK_CACHE_SENTINEL), integrity) ? root : undefined;
	}

	async loadSdkRoot(pkg: IAgentSdkPackage, token: CancellationToken): Promise<string> {
		// 1. Dev override.
		const override = process.env[pkg.devOverrideEnvVar];
		if (override) {
			this._logService.info(`[AgentSdkDownloader] ${pkg.id}: using dev override at ${override}`);
			return override;
		}

		// 2. Negative cache: a recent failure short-circuits without I/O. Not for a
		// user who asked by hand, though — the latch exists to stop background retry
		// storms, not to leave a Download button doing nothing for half a minute.
		const latched = this._failureLatch.get(pkg.id);
		if (latched && latched.expiresAt > Date.now() && !this._explicitProgressInterest.has(pkg.id)) {
			throw latched.error;
		}

		try {
			const root = await this._resolveOrDownload(pkg, token);
			this._failureLatch.delete(pkg.id);
			return root;
		} catch (err) {
			if (token.isCancellationRequested) {
				// Don't latch cancellations — user intent, not a real failure.
				throw err;
			}
			const error = err instanceof Error ? err : new Error(String(err));
			this._failureLatch.set(pkg.id, {
				error,
				expiresAt: Date.now() + LOAD_FAILURE_NEGATIVE_CACHE_MS,
			});
			throw error;
		}
	}

	private async _resolveOrDownload(pkg: IAgentSdkPackage, token: CancellationToken): Promise<string> {
		const config = this._productService.agentSdks?.[pkg.id];
		if (!config) {
			throw new Error(
				`Cannot load ${pkg.id} SDK: no \`product.agentSdks.${pkg.id}\` configured and ` +
				`no ${pkg.devOverrideEnvVar} dev override set.`,
			);
		}
		const sdkTarget = resolveSdkTarget(pkg);
		if (!sdkTarget) {
			throw new Error(
				`Cannot load ${pkg.id} SDK: no SDK target for this host ` +
				`(${process.platform}/${process.arch}). ` +
				`Set ${pkg.devOverrideEnvVar} to a local SDK root to bypass.`,
			);
		}
		const integrity = this._integrityForTarget(pkg, sdkTarget);
		const url = format2(config.urlTemplate, { sdkTarget });
		// `format2` leaves unknown `{placeholder}` segments untouched; catch
		// vscode-distro typos like `{sdkTaret}` here instead of letting the
		// CDN return a 404 against a clearly-broken URL.
		const stray = /{[^}]+}/.exec(url);
		if (stray) {
			throw new Error(
				`Cannot load ${pkg.id} SDK: \`product.agentSdks.${pkg.id}.urlTemplate\` ` +
				`contains an unknown placeholder ${stray[0]} — only {sdkTarget} is substituted. ` +
				`Template: ${config.urlTemplate}`,
			);
		}

		const cacheDir = this._cacheDir(pkg.id, config.version, sdkTarget);
		const sentinel = URI.joinPath(URI.file(cacheDir), AGENT_SDK_CACHE_SENTINEL);

		const inFlight = this._pendingDownloads.get(cacheDir);
		if (inFlight) {
			return inFlight;
		}
		const cached = await this._verifiedCache(cacheDir, sentinel, integrity);
		if (cached) {
			// Logged, not counted: a cache hit happens on every SDK method call
			// and would drown the download funnel. It matters here because "was
			// the SDK already there?" is the first question asked of a log where
			// no download was ever attempted.
			this._logService.trace(`[AgentSdkDownloader] ${pkg.id}: cache hit at ${cacheDir}`);
			await this._recordUse(sentinel, cached.mtime);
			return cacheDir;
		}
		// Download (deduped across concurrent callers in the same process).
		// cacheDir is already unique per (pkg, version, sdkTarget) — within
		// a single downloader instance userDataPath is fixed, so it serves
		// as the dedup key without an extra string allocation.
		let pending = this._pendingDownloads.get(cacheDir);
		if (!pending) {
			this._logService.info(`[AgentSdkDownloader] ${pkg.id}: cache miss for version ${config.version} (${sdkTarget}); a download is required`);
			pending = this._download(pkg, url, cacheDir, sentinel, integrity, token).finally(() => {
				this._pendingDownloads.delete(cacheDir);
			});
			this._pendingDownloads.set(cacheDir, pending);
		}
		return pending;
	}

	private _integrityForTarget(pkg: IAgentSdkPackage, sdkTarget: string): IRuntimePayloadIntegrity {
		const integrity = this._productService.agentSdks?.[pkg.id]?.integrityByTarget?.[sdkTarget];
		if (!integrity || !/^[a-f0-9]{64}$/.test(integrity.archiveSha256) || !/^[a-f0-9]{64}$/.test(integrity.treeSha256)) {
			throw new Error(`Cannot load ${pkg.id} SDK: missing or invalid SHA-256 integrity data for ${sdkTarget} in product.agentSdks.`);
		}
		return integrity;
	}

	private async _verifiedCache(cacheDir: string, sentinel: URI, integrity: IRuntimePayloadIntegrity): Promise<{ mtime: number } | undefined> {
		let cached;
		try {
			cached = await this._fileService.stat(sentinel);
		} catch (err) {
			if (toFileOperationResult(err as Error) === FileOperationResult.FILE_NOT_FOUND) {
				return undefined;
			}
			throw err;
		}
		if (!this._verifiedCacheDirs.has(cacheDir)) {
			let actual: string;
			try {
				actual = await sha256OfDirectory(path.join(cacheDir, 'node_modules'));
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
					throw err;
				}
				return undefined;
			}
			if (actual !== integrity.treeSha256) {
				this._logService.warn(`[AgentSdkDownloader] cached SDK at ${cacheDir} failed SHA-256 verification`);
				return undefined;
			}
			this._verifiedCacheDirs.add(cacheDir);
		}
		return cached;
	}

	private _cacheRoot(): string {
		return path.join(this._environmentService.userDataPath, 'agent-host', 'sdk-cache');
	}

	private _cacheDir(packageId: string, sdkVersion: string, sdkTarget: string): string {
		// `sdkTarget` is in the path so macOS Universal builds keep two
		// independent caches — one per resolved target — instead of
		// thrashing a single shared one as launches alternate.
		return path.join(this._cacheRoot(), packageId, sdkVersion, sdkTarget);
	}

	/**
	 * Refreshes the modification time of a cached SDK's sentinel, at most once per
	 * {@link LAST_USED_REFRESH_INTERVAL_MS}. {@link removeUnusedAgentSdkVersions} in
	 * any process sharing the cache, such as a remote server of another version,
	 * reads it as the SDK's last use.
	 */
	private async _recordUse(sentinel: URI, lastUsed: number): Promise<void> {
		if (Date.now() - lastUsed < LAST_USED_REFRESH_INTERVAL_MS) {
			return;
		}
		try {
			// `utimes`, not a rewrite: it fails instead of recreating a sentinel
			// for a version that another process has just removed.
			const now = new Date();
			await fs.promises.utimes(sentinel.fsPath, now, now);
		} catch (err) {
			this._logService.trace(`[AgentSdkDownloader] could not record use of ${sentinel.fsPath}: ${err}`);
		}
	}

	private async _download(
		pkg: IAgentSdkPackage,
		url: string,
		cacheDir: string,
		sentinel: URI,
		integrity: IRuntimePayloadIntegrity,
		token: CancellationToken,
	): Promise<string> {
		this._logService.info(`[AgentSdkDownloader] ${pkg.id}: downloading from ${url}`);
		const start = Date.now();
		const parent = path.dirname(cacheDir);
		await this._fileService.createFolder(URI.file(parent));

		// Extract to a unique scratch dir alongside the final cache dir, then
		// publish under a cross-process lock. A concurrent winner is accepted
		// only after its tree matches the shipped product integrity data.
		const tmpDir = `${cacheDir}.tmp.${process.pid}.${generateUuid()}`;
		const tmpDirUri = URI.file(tmpDir);
		await this._delIgnoringMissing(tmpDirUri);
		await this._fileService.createFolder(tmpDirUri);

		// Fire the download lifecycle on the process-global event so a single
		// subscriber (the protocol server) can forward it to clients. One
		// `started`, throttled `progress` from `_fetch`, then a terminal frame.
		const downloadId = generateUuid();
		let lastReceived = 0;
		let lastTotal: number | undefined;
		this._fireProgress(pkg, downloadId, start, 'started', 0, undefined);

		try {
			const tarballPath = path.join(tmpDir, 'sdk.tgz');
			await this._fetch(url, tarballPath, token, (receivedBytes, totalBytes) => {
				lastReceived = receivedBytes;
				lastTotal = totalBytes;
				this._fireProgress(pkg, downloadId, start, 'progress', receivedBytes, totalBytes);
			});
			if (await sha256OfFile(tarballPath) !== integrity.archiveSha256) {
				throw new Error('SDK archive SHA-256 does not match the shipped product integrity data.');
			}
			await this._extractTarGz(tarballPath, tmpDir);
			if (await sha256OfDirectory(path.join(tmpDir, 'node_modules')) !== integrity.treeSha256) {
				throw new Error('Extracted SDK SHA-256 does not match the shipped product integrity data.');
			}
			await this._fileService.del(URI.file(tarballPath));

			// Write the `.complete` sentinel inside the tmp dir BEFORE the
			// move so the move atomically publishes a directory that
			// already carries its sentinel — a crash between move and
			// sentinel-write can't leave a wedged cacheDir behind. Cache
			// integrity is checked against the shipped tree hash on reuse.
			await this._fileService.writeFile(
				URI.joinPath(tmpDirUri, AGENT_SDK_CACHE_SENTINEL),
				VSBuffer.fromString(''),
			);

			const usedExisting = await withFilePublishLock(`${cacheDir}.publish.lock`, token, async () => {
				this._verifiedCacheDirs.delete(cacheDir);
				const existing = await this._verifiedCache(cacheDir, sentinel, integrity);
				if (existing) {
					await this._recordUse(sentinel, existing.mtime);
					return true;
				}
				await this._delIgnoringMissing(URI.file(cacheDir));
				try {
					await this._fileService.move(tmpDirUri, URI.file(cacheDir));
				} catch (err) {
					if (await this._handleRenameLoser(err, cacheDir, sentinel, integrity)) {
						return true;
					}
					throw err;
				}
				this._verifiedCacheDirs.add(cacheDir);
				return false;
			});
			if (usedExisting) {
				await this._delIgnoringMissing(tmpDirUri);
				this._logService.info(`[AgentSdkDownloader] ${pkg.id}: lost rename race, using existing cache`);
				this._fireProgress(pkg, downloadId, start, 'completed', lastReceived, lastTotal);
				return cacheDir;
			}
			const elapsed = Math.round((Date.now() - start) / 1000);
			this._logService.info(`[AgentSdkDownloader] ${pkg.id}: downloaded ${lastTotal ?? lastReceived} bytes in ${elapsed}s`);
			this._fireProgress(pkg, downloadId, start, 'completed', lastTotal ?? lastReceived, lastTotal);
			return cacheDir;
		} catch (err) {
			await this._delIgnoringMissing(tmpDirUri);
			if (token.isCancellationRequested) {
				this._fireProgress(pkg, downloadId, start, 'failed', lastReceived, lastTotal, 'cancelled');
				throw new CancellationError();
			}
			const message = err instanceof Error ? err.message : String(err);
			this._fireProgress(pkg, downloadId, start, 'failed', lastReceived, lastTotal, message);
			throw new Error(
				`Failed to download ${pkg.id} SDK from ${url} ` +
				`(cache target: ${cacheDir}). ` +
				`Set ${pkg.devOverrideEnvVar} to a local SDK root to bypass. ` +
				`Cause: ${message}`,
			);
		}
	}

	private _fireProgress(
		pkg: IAgentSdkPackage,
		downloadId: string,
		startedAt: number,
		phase: AgentSdkDownloadPhase,
		receivedBytes: number,
		totalBytes: number | undefined,
		error?: string,
	): void {
		const progress: IAgentSdkDownloadProgress = {
			downloadId,
			packageId: pkg.id,
			displayName: pkg.displayName,
			phase,
			receivedBytes,
			totalBytes,
			explicitlyRequested: this._explicitProgressInterest.has(pkg.id),
			...(error !== undefined ? { error } : {}),
		};
		this._onDidDownloadProgress.fire(progress);
		// Endpoints only — the throttled `progress` frames would flood the funnel.
		if (phase !== 'progress') {
			reportAgentSdkDownload(this._telemetryService, this._logService, progress, Date.now() - startedAt);
		}
	}

	private async _handleRenameLoser(
		err: unknown,
		cacheDir: string,
		sentinel: URI,
		integrity: IRuntimePayloadIntegrity,
	): Promise<boolean> {
		// `IFileService.move` with default (overwrite: false) throws a
		// FileOperationError with FILE_MOVE_CONFLICT when the target exists.
		// Anything else is a real error.
		if (!(err instanceof FileOperationError) || err.fileOperationResult !== FileOperationResult.FILE_MOVE_CONFLICT) {
			return false;
		}
		if (!(await this._verifiedCache(cacheDir, sentinel, integrity))) {
			return false;
		}
		return true;
	}

	private async _fetch(
		url: string,
		dest: string,
		token: CancellationToken,
		onBytes?: (receivedBytes: number, totalBytes: number | undefined) => void,
	): Promise<void> {
		// Delegate to IRequestService (corporate proxy, strictSSL, kerberos,
		// retries, redirect follow). `fs.createWriteStream` (not
		// `IFileService.writeFile`) so that cancelling a multi-MB download
		// aborts promptly via destroy(). Manual pipe (not `stream.pipeline`)
		// because the source is a VSBufferReadableStream — not a Node
		// Readable — so node-stream utilities can't introspect it.
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const context: IRequestContext = await this._requestService.request({
			url,
			type: 'GET',
			callSite: 'agentSdkDownloader',
		}, token);
		if (token.isCancellationRequested) {
			context.stream.destroy();
			throw new CancellationError();
		}

		const statusCode = context.res.statusCode ?? 0;
		if (statusCode < 200 || statusCode >= 300) {
			context.stream.destroy();
			throw new Error(`HTTP ${statusCode} fetching ${url}`);
		}

		// The CDN sends `Content-Length` for these static tarballs, which lets
		// us report determinate percentage progress. A missing/garbled header
		// degrades gracefully to an indeterminate (byte-count only) report.
		const totalBytes = parseContentLength(context.res.headers['content-length']);

		await new Promise<void>((resolve, reject) => {
			const out = fs.createWriteStream(dest);
			let settled = false;
			// Throttle progress so a fast link doesn't fire thousands of
			// samples. The first chunk always passes (lastEmit starts at 0)
			// and 'end' forces a final sample, so consumers see a start and a
			// 100% finish regardless of chunk timing.
			let receivedBytes = 0;
			let lastEmitTime = 0;
			const emitBytes = (force: boolean) => {
				if (!onBytes) {
					return;
				}
				const now = Date.now();
				if (!force && now - lastEmitTime < PROGRESS_EMIT_THROTTLE_MS) {
					return;
				}
				lastEmitTime = now;
				onBytes(receivedBytes, totalBytes);
			};
			const settleResolve = () => {
				if (settled) { return; }
				settled = true;
				cancelSub.dispose();
				resolve();
			};
			const settleReject = (err: unknown) => {
				if (settled) { return; }
				settled = true;
				cancelSub.dispose();
				context.stream.destroy();
				out.destroy();
				reject(err);
			};
			const cancelSub = token.onCancellationRequested(() => settleReject(new CancellationError()));
			out.on('error', settleReject);
			out.on('finish', settleResolve);
			// Backpressure: tarballs are 70-95MB; if the disk is slower
			// than the network (Windows AV scan, network home dir, …) an
			// unthrottled pipe buffers the whole thing in memory. Pause the
			// source when the sink's internal buffer hits highWaterMark and
			// resume on 'drain'.
			out.on('drain', () => context.stream.resume());
			context.stream.on('data', chunk => {
				receivedBytes += chunk.byteLength;
				emitBytes(false);
				if (!out.write(chunk.buffer)) {
					context.stream.pause();
				}
			});
			context.stream.on('end', () => {
				emitBytes(true);
				out.end();
			});
			context.stream.on('error', settleReject);
		});
	}

	private async _extractTarGz(tarball: string, dest: string): Promise<void> {
		// `tar` (node-tar) is pure JS — works on every platform the agent host
		// runs on without depending on a system `tar` binary.
		await tar.x({ file: tarball, cwd: dest });
	}

	private async _delIgnoringMissing(uri: URI): Promise<void> {
		try {
			await this._fileService.del(uri, { recursive: true });
		} catch (err) {
			// `force: true` behaviour: missing path is a no-op.
			if (toFileOperationResult(err as Error) !== FileOperationResult.FILE_NOT_FOUND) {
				throw err;
			}
		}
	}
}

// #endregion

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as zlib from 'zlib';
import { raceCancellationError, timeout } from '../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { isCancellationError } from '../../../base/common/errors.js';
import * as path from '../../../base/common/path.js';
import { generateUuid } from '../../../base/common/uuid.js';
import type { IRequestContext } from '../../../base/parts/request/common/request.js';
import { ILogService } from '../../log/common/log.js';
import { asJson, IRequestService, isSuccess } from '../../request/common/request.js';
import { validateCommit, validateShellToken } from './sshRemoteAgentHostHelpers.js';

const LOG_PREFIX = '[WSLDownloadCache]';

/** Max time a download may go without receiving response headers or body bytes. */
export const DEFAULT_WSL_DOWNLOAD_INACTIVITY_TIMEOUT_MS = 60_000;

/** Absolute ceiling across all attempts so a trickling connection cannot hang indefinitely. */
export const DEFAULT_WSL_DOWNLOAD_OVERALL_TIMEOUT_MS = 60 * 60_000;

/** Minimum gap between download progress callbacks. */
const PROGRESS_THROTTLE_MS = 250;

/** Default number of cached CLI archives retained per machine. */
const MAX_CACHED_CLI_ARCHIVES = 5;

/** Default number of cached server archives retained per machine (~235 MB each). */
const MAX_CACHED_SERVER_ARCHIVES = 3;

/** Stale temp files older than this are swept during cache pruning. */
const STALE_TEMP_FILE_AGE_MS = 60 * 60_000;

/** Default retry attempts for transient download failures or stalls. */
const DEFAULT_MAX_DOWNLOAD_ATTEMPTS = 2;

/** Base retry backoff in milliseconds. */
const DEFAULT_RETRY_DELAY_MS = 1_000;

const NON_RETRYABLE_FS_ERROR_CODES = new Set(['ENOSPC', 'EACCES', 'EPERM', 'EROFS', 'ENOENT', 'EISDIR']);

export type WSLCacheKind = 'cli' | 'servers';

export interface IWSLCacheKey {
	readonly kind: WSLCacheKind;
	readonly artifact: string;
	readonly quality: string;
	readonly commit: string;
}

export type WSLDownloadProgressCallback = (receivedBytes: number, totalBytes: number | undefined) => void;

export interface IWSLDownloadOptions {
	readonly callSite: string;
	readonly onDownloadStart?: () => void;
	readonly onProgress?: WSLDownloadProgressCallback;
	readonly inactivityTimeoutMs?: number;
	readonly overallTimeoutMs?: number;
	readonly maxAttempts?: number;
	readonly retryDelayMs?: number;
}

export interface IWSLCachedArchive {
	readonly filePath: string;
	readonly fromCache: boolean;
}

interface IInFlightDownload {
	readonly promise: Promise<string>;
	readonly progressListeners: Set<WSLDownloadProgressCallback>;
}

class DownloadError extends Error {
	constructor(message: string, readonly retryable: boolean) {
		super(message);
		this.name = 'DownloadError';
	}
}

function createInactivityTimeoutError(timeoutMs: number): DownloadError {
	return new DownloadError(`timed out after ${timeoutMs / 1000}s without data`, true);
}

function createOverallTimeoutError(timeoutMs: number): DownloadError {
	return new DownloadError(`timed out after ${timeoutMs / 1000}s`, false);
}

/**
 * Parses a positive integer `Content-Length` header for identity-encoded
 * responses. When `Content-Encoding` is present, Electron/Node decompress the
 * body so decoded byte counts do not match the compressed `Content-Length`.
 */
function parseIdentityContentLength(headers: IRequestContext['res']['headers']): number | undefined {
	const encoding = headers['content-encoding'];
	const normalizedEncoding = Array.isArray(encoding) ? encoding.join(',').trim().toLowerCase() : encoding?.trim().toLowerCase();
	if (normalizedEncoding && normalizedEncoding !== 'identity') {
		return undefined;
	}
	const header = headers['content-length'];
	if (typeof header !== 'string' || !/^\d+$/.test(header)) {
		return undefined;
	}
	const parsed = Number.parseInt(header, 10);
	return parsed > 0 ? parsed : undefined;
}

/**
 * Stops reading a response and closes it. Destroying the body stream alone
 * leaves Node's underlying response downloading, so it is destroyed too.
 */
export function abortRequestResponse(context: IRequestContext): void {
	context.stream.destroy();
	const response: IRequestContext['res'] & { readonly destroy?: () => void } = context.res;
	response.destroy?.();
}

/**
 * Performs a bounded GET JSON request, aborting both headers and response body
 * if `timeoutMs` elapses. Returns `undefined` on non-2xx responses.
 */
export async function requestJsonWithTimeout<T>(
	requestService: IRequestService,
	url: string,
	callSite: string,
	timeoutMs: number,
): Promise<T | undefined> {
	const cts = new CancellationTokenSource();
	const timer = setTimeout(() => cts.cancel(), timeoutMs);
	try {
		const context = await requestService.request({ type: 'GET', url, callSite }, cts.token);
		if (!isSuccess(context)) {
			abortRequestResponse(context);
			return undefined;
		}
		const cancellation = cts.token.onCancellationRequested(() => abortRequestResponse(context));
		try {
			return (await raceCancellationError(asJson<T>(context), cts.token)) ?? undefined;
		} finally {
			cancellation.dispose();
		}
	} finally {
		clearTimeout(timer);
		cts.dispose();
	}
}

/**
 * Verifies the first two bytes of a file are the gzip magic header (`0x1f 0x8b`).
 */
async function hasGzipHeader(filePath: string): Promise<boolean> {
	let handle: fs.promises.FileHandle | undefined;
	try {
		handle = await fs.promises.open(filePath, 'r');
		const header = Buffer.alloc(2);
		const { bytesRead } = await handle.read(header, 0, 2, 0);
		return bytesRead === 2 && header[0] === 0x1f && header[1] === 0x8b;
	} catch {
		return false;
	} finally {
		await handle?.close().catch(() => { /* ignore */ });
	}
}

/**
 * Streams a file through gzip decompression to verify its gzip framing and CRC
 * integrity on the host without relying on extraction exit codes inside WSL.
 */
function verifyGzipIntegrity(filePath: string): Promise<boolean> {
	return new Promise<boolean>(resolve => {
		const input = fs.createReadStream(filePath);
		const gunzip = zlib.createGunzip();
		let settled = false;
		const finish = (valid: boolean) => {
			if (settled) {
				return;
			}
			settled = true;
			input.destroy();
			gunzip.destroy();
			resolve(valid);
		};
		input.on('error', () => finish(false));
		gunzip.on('error', () => finish(false));
		gunzip.on('end', () => finish(true));
		// Drain decompressed output so gunzip verifies the full stream + trailing CRC32.
		gunzip.resume();
		input.pipe(gunzip);
	});
}

/**
 * Host-side disk cache for WSL CLI and server `.tar.gz` archives so multiple
 * WSL distributions share one Windows-side download instead of re-downloading
 * per distro. Streams directly to disk, deduplicates concurrent downloads
 * across distros, enforces inactivity and overall deadlines, validates
 * integrity before atomic publication, and prunes old entries LRU.
 */
export class WSLDownloadCache {

	private readonly _inFlight = new Map<string, IInFlightDownload>();

	constructor(
		private readonly _cacheRoot: string,
		private readonly _requestService: IRequestService,
		private readonly _logService: ILogService,
		private readonly _limits: { readonly cli?: number; readonly servers?: number } = {},
	) { }

	getCachePath(key: IWSLCacheKey): string {
		const artifact = validateShellToken(key.artifact, 'artifact');
		const quality = validateShellToken(key.quality, 'quality');
		const commit = validateCommit(key.commit);
		return path.join(this._cacheRoot, key.kind, `${artifact}-${quality}-${commit}.tar.gz`);
	}

	async getOrDownload(key: IWSLCacheKey, url: string, options: IWSLDownloadOptions): Promise<IWSLCachedArchive> {
		const cachePath = this.getCachePath(key);

		if (await this._isValidCachedFile(cachePath)) {
			this._touchBestEffort(cachePath);
			this._logService.info(`${LOG_PREFIX} Reusing cached ${key.kind} archive at ${cachePath}`);
			return { filePath: cachePath, fromCache: true };
		}

		const existing = this._inFlight.get(cachePath);
		if (existing) {
			options.onDownloadStart?.();
			if (options.onProgress) {
				existing.progressListeners.add(options.onProgress);
			}
			try {
				const filePath = await existing.promise;
				return { filePath, fromCache: false };
			} finally {
				if (options.onProgress) {
					existing.progressListeners.delete(options.onProgress);
				}
			}
		}

		options.onDownloadStart?.();
		const progressListeners = new Set<WSLDownloadProgressCallback>();
		if (options.onProgress) {
			progressListeners.add(options.onProgress);
		}
		const notifyProgress: WSLDownloadProgressCallback = (received, total) => {
			for (const listener of progressListeners) {
				listener(received, total);
			}
		};

		const promise = this._downloadIntoCache(key, cachePath, url, { ...options, onProgress: notifyProgress })
			.finally(() => {
				this._inFlight.delete(cachePath);
			});
		this._inFlight.set(cachePath, { promise, progressListeners });

		try {
			const filePath = await promise;
			return { filePath, fromCache: false };
		} finally {
			if (options.onProgress) {
				progressListeners.delete(options.onProgress);
			}
		}
	}

	/**
	 * Downloads an unpinned archive (dev builds without a commit SHA) to a
	 * temporary file on disk without publishing it into the persistent cache.
	 * The caller owns removing the returned file once done.
	 */
	async downloadToTempFile(kind: WSLCacheKind, url: string, options: IWSLDownloadOptions): Promise<string> {
		options.onDownloadStart?.();
		const dir = path.join(this._cacheRoot, kind);
		await fs.promises.mkdir(dir, { recursive: true });
		const tmpPath = path.join(dir, `unpinned-${generateUuid()}.tmp.tar.gz`);
		try {
			await this._downloadWithRetries(url, tmpPath, options);
			return tmpPath;
		} catch (error) {
			await fs.promises.rm(tmpPath, { force: true }).catch(() => { /* ignore */ });
			throw error;
		}
	}

	/**
	 * Verifies a cached archive's gzip integrity on the host and evicts it only
	 * if it is actually corrupt. Returns `true` if the entry was evicted.
	 */
	async evictIfCorrupt(key: IWSLCacheKey): Promise<boolean> {
		const cachePath = this.getCachePath(key);
		if (await verifyGzipIntegrity(cachePath)) {
			return false;
		}
		await fs.promises.rm(cachePath, { force: true }).catch(() => { /* ignore */ });
		return true;
	}

	private async _downloadIntoCache(
		key: IWSLCacheKey,
		cachePath: string,
		url: string,
		options: IWSLDownloadOptions,
	): Promise<string> {
		const dir = path.dirname(cachePath);
		await fs.promises.mkdir(dir, { recursive: true });
		const tmpPath = `${cachePath}.tmp.${generateUuid()}`;
		try {
			await this._downloadWithRetries(url, tmpPath, options);
			await fs.promises.rename(tmpPath, cachePath);
			this._touchBestEffort(cachePath);
			void this._pruneBucket(dir, key.kind, path.basename(cachePath));
			return cachePath;
		} catch (error) {
			await fs.promises.rm(tmpPath, { force: true }).catch(() => { /* ignore */ });
			throw error;
		}
	}

	private async _downloadWithRetries(url: string, destPath: string, options: IWSLDownloadOptions): Promise<void> {
		const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_DOWNLOAD_ATTEMPTS);
		const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
		const overallTimeoutMs = options.overallTimeoutMs ?? DEFAULT_WSL_DOWNLOAD_OVERALL_TIMEOUT_MS;

		const overallCts = new CancellationTokenSource();
		const overallTimer = setTimeout(() => overallCts.cancel(), overallTimeoutMs);
		try {
			for (let attempt = 1; ; attempt++) {
				try {
					await this._downloadOnce(url, destPath, options, overallCts.token, overallTimeoutMs);
					return;
				} catch (error) {
					await fs.promises.rm(destPath, { force: true }).catch(() => { /* ignore */ });
					if (overallCts.token.isCancellationRequested) {
						throw createOverallTimeoutError(overallTimeoutMs);
					}
					if (!(error instanceof DownloadError) || !error.retryable || attempt >= maxAttempts) {
						throw error;
					}
					this._logService.warn(`${LOG_PREFIX} Download attempt ${attempt}/${maxAttempts} for ${url} failed (${error.message}); retrying...`);
					try {
						await timeout(retryDelayMs * attempt, overallCts.token);
					} catch (waitError) {
						if (overallCts.token.isCancellationRequested) {
							throw createOverallTimeoutError(overallTimeoutMs);
						}
						throw waitError;
					}
				}
			}
		} finally {
			clearTimeout(overallTimer);
			overallCts.dispose();
		}
	}

	private async _downloadOnce(
		url: string,
		destPath: string,
		options: IWSLDownloadOptions,
		overallToken: CancellationToken,
		overallTimeoutMs: number,
	): Promise<void> {
		const inactivityTimeoutMs = options.inactivityTimeoutMs ?? DEFAULT_WSL_DOWNLOAD_INACTIVITY_TIMEOUT_MS;
		// Keep a single per-attempt token alive through both headers AND body
		// streaming so cancelling it aborts the underlying Electron `net.request`
		// URL loader (destroying `IncomingMessage` alone does not).
		const attemptCts = new CancellationTokenSource(overallToken);
		let headerTimedOut = false;
		const headerTimer = setTimeout(() => {
			headerTimedOut = true;
			attemptCts.cancel();
		}, inactivityTimeoutMs);

		try {
			let context: IRequestContext;
			try {
				context = await this._requestService.request({ type: 'GET', url, callSite: options.callSite }, attemptCts.token);
			} catch (error) {
				if (overallToken.isCancellationRequested) {
					throw createOverallTimeoutError(overallTimeoutMs);
				}
				if (headerTimedOut) {
					throw createInactivityTimeoutError(inactivityTimeoutMs);
				}
				throw toDownloadError(error);
			} finally {
				clearTimeout(headerTimer);
			}

			if (overallToken.isCancellationRequested) {
				attemptCts.cancel();
				abortRequestResponse(context);
				throw createOverallTimeoutError(overallTimeoutMs);
			}
			if (headerTimedOut) {
				attemptCts.cancel();
				abortRequestResponse(context);
				throw createInactivityTimeoutError(inactivityTimeoutMs);
			}
			if (!isSuccess(context)) {
				const statusCode = context.res.statusCode ?? 0;
				attemptCts.cancel();
				abortRequestResponse(context);
				throw new DownloadError(`HTTP ${statusCode}`, statusCode === 408 || statusCode === 429 || statusCode >= 500);
			}

			const totalBytes = parseIdentityContentLength(context.res.headers);
			const receivedBytes = await this._streamToFile(context, destPath, totalBytes, {
				onProgress: options.onProgress,
				inactivityTimeoutMs,
				attemptCts,
				overallToken,
				overallTimeoutMs,
			});

			if (totalBytes !== undefined && receivedBytes !== totalBytes) {
				throw new DownloadError(`incomplete download: received ${receivedBytes} of ${totalBytes} bytes`, true);
			}
			if (receivedBytes === 0 || !(await hasGzipHeader(destPath))) {
				throw new DownloadError('downloaded archive is empty or not a valid gzip file', true);
			}
		} finally {
			clearTimeout(headerTimer);
			attemptCts.dispose();
		}
	}

	private _streamToFile(
		context: IRequestContext,
		destPath: string,
		totalBytes: number | undefined,
		options: {
			readonly onProgress?: WSLDownloadProgressCallback;
			readonly inactivityTimeoutMs: number;
			readonly attemptCts: CancellationTokenSource;
			readonly overallToken: CancellationToken;
			readonly overallTimeoutMs: number;
		},
	): Promise<number> {
		return new Promise<number>((resolve, reject) => {
			const out = fs.createWriteStream(destPath);
			const rawResponse = context.res as IRequestContext['res'] & { pause?(): void; resume?(): void };
			let settled = false;
			let receivedBytes = 0;
			let lastEmitTime = 0;
			let inactivityTimer: ReturnType<typeof setTimeout> | undefined;

			const clearInactivityTimer = () => {
				if (inactivityTimer !== undefined) {
					clearTimeout(inactivityTimer);
					inactivityTimer = undefined;
				}
			};
			const armInactivityTimer = () => {
				clearInactivityTimer();
				inactivityTimer = setTimeout(() => {
					finishReject(createInactivityTimeoutError(options.inactivityTimeoutMs));
				}, options.inactivityTimeoutMs);
			};

			const emitProgress = (force: boolean) => {
				if (!options.onProgress) {
					return;
				}
				const now = Date.now();
				if (!force && now - lastEmitTime < PROGRESS_THROTTLE_MS) {
					return;
				}
				lastEmitTime = now;
				options.onProgress(receivedBytes, totalBytes);
			};

			const afterClose = (callback: () => void) => {
				if (out.closed) {
					callback();
				} else {
					out.once('close', callback);
				}
			};

			const finishResolve = () => {
				if (settled) {
					return;
				}
				settled = true;
				clearInactivityTimer();
				overallSub.dispose();
				afterClose(() => resolve(receivedBytes));
			};

			const finishReject = (err: unknown) => {
				if (settled) {
					return;
				}
				settled = true;
				clearInactivityTimer();
				overallSub.dispose();
				options.attemptCts.cancel();
				abortRequestResponse(context);
				out.destroy();
				afterClose(() => reject(toDownloadError(err)));
			};

			const overallSub = options.overallToken.onCancellationRequested(() => {
				finishReject(createOverallTimeoutError(options.overallTimeoutMs));
			});

			out.on('error', finishReject);
			out.on('finish', finishResolve);
			out.on('drain', () => {
				if (!settled) {
					armInactivityTimer();
					rawResponse.resume?.();
					context.stream.resume();
				}
			});

			armInactivityTimer();
			context.stream.on('error', finishReject);
			context.stream.on('end', () => {
				if (!settled) {
					clearInactivityTimer();
					emitProgress(true);
					out.end();
				}
			});
			context.stream.on('data', chunk => {
				if (settled) {
					return;
				}
				receivedBytes += chunk.byteLength;
				emitProgress(false);
				if (!out.write(chunk.buffer)) {
					// Pause network timer and underlying response while waiting for slow disk flush.
					clearInactivityTimer();
					rawResponse.pause?.();
					context.stream.pause();
				} else {
					armInactivityTimer();
				}
			});
		});
	}

	private async _isValidCachedFile(filePath: string): Promise<boolean> {
		try {
			const stat = await fs.promises.stat(filePath);
			return stat.isFile() && stat.size > 0 && await hasGzipHeader(filePath);
		} catch {
			return false;
		}
	}

	private _touchBestEffort(filePath: string): void {
		const now = new Date();
		void fs.promises.utimes(filePath, now, now).catch(() => { /* ignore */ });
	}

	private async _pruneBucket(dir: string, kind: WSLCacheKind, keepFileName: string): Promise<void> {
		const limit = kind === 'cli'
			? (this._limits.cli ?? MAX_CACHED_CLI_ARCHIVES)
			: (this._limits.servers ?? MAX_CACHED_SERVER_ARCHIVES);
		try {
			const entries = await fs.promises.readdir(dir);
			const now = Date.now();
			const archives: { readonly name: string; readonly fullPath: string; readonly mtimeMs: number }[] = [];

			for (const name of entries) {
				const fullPath = path.join(dir, name);
				let stat: fs.Stats;
				try {
					stat = await fs.promises.stat(fullPath);
				} catch {
					continue;
				}
				if (!stat.isFile()) {
					continue;
				}
				if (name.includes('.tmp.')) {
					if (now - stat.mtimeMs > STALE_TEMP_FILE_AGE_MS) {
						await fs.promises.rm(fullPath, { force: true }).catch(() => { /* ignore */ });
					}
					continue;
				}
				if (name.endsWith('.tar.gz')) {
					archives.push({ name, fullPath, mtimeMs: stat.mtimeMs });
				}
			}

			const others = archives
				.filter(archive => archive.name !== keepFileName)
				.sort((a, b) => b.mtimeMs - a.mtimeMs);
			const keepOthers = Math.max(0, limit - 1);
			for (let i = keepOthers; i < others.length; i++) {
				await fs.promises.rm(others[i].fullPath, { force: true }).catch(() => { /* ignore */ });
			}
		} catch (error) {
			this._logService.trace(`${LOG_PREFIX} Failed to prune ${kind} cache bucket: ${error}`);
		}
	}
}

function toDownloadError(error: unknown): Error {
	if (error instanceof DownloadError || isCancellationError(error)) {
		return error as Error;
	}
	const code = typeof error === 'object' && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
	const message = error instanceof Error ? error.message : String(error);
	if (code && NON_RETRYABLE_FS_ERROR_CODES.has(code)) {
		return new DownloadError(message, false);
	}
	return new DownloadError(message, true);
}

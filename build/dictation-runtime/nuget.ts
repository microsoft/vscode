/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Fetches the Foundry Local native dependencies (onnxruntime +
 * onnxruntime-genai) from NuGet for an EXPLICIT RID, so a single
 * build agent can assemble a tarball for any target regardless of its own
 * `process.platform`/`process.arch`.
 *
 * This is a deliberate re-implementation of the download/extract loop in
 * `foundry-local-sdk`'s `script/install-utils.cjs`, whose `runInstall` derives
 * the RID from the RUNNING host (`os.platform()`/`os.arch()`) at module load and
 * exposes no override. VS Code's ARM64 desktop builds run on x64 pools, so the
 * host-locked installer can never produce the `linux-arm64`/`win32-arm64`
 * tarballs; extracting `runtimes/<rid>/native/*` from the same `.nupkg` files
 * for an explicit RID is host-independent and fixes that.
 *
 * Only the "standard" artifact set is supported (the two packages selected by
 * `package.ts`); the SDK installer's WinML override / `includeFiles` /
 * `removeFiles` paths are intentionally not ported.
 * Both complete `.nupkg` files must match the reviewed NuGet.org SHA-512 pins
 * in `build/checksums/dictation-nuget.txt` before opening them as ZIP archives.
 */

import { createHash } from 'crypto';
import { createRequire } from 'module';
import { Buffer } from 'buffer';
import * as fs from 'fs';
import * as https from 'https';
import * as os from 'os';
import * as path from 'path';
import { resolveSdkPackageRoot } from './common.ts';

const SCRIPT = 'nuget.ts';
const VSCODE_FEED_PREFIX = 'https://pkgs.dev.azure.com/monacotools/';
const VSS_NUGET_ACCESSTOKEN = 'VSS_NUGET_ACCESSTOKEN';
const MAX_DOWNLOAD_ATTEMPTS = 5;
const INITIAL_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 30_000;
export const VSCODE_NUGET_FEED = 'https://pkgs.dev.azure.com/monacotools/Monaco/_packaging/vscode/nuget/v3/index.json';

/**
 * `adm-zip`, resolved through `foundry-local-sdk`'s own dependency tree (it is a
 * dependency of the SDK), so we don't add a new build dependency just to unzip
 * `.nupkg` archives.
 */
function loadAdmZip(): any {
	const fromSdk = createRequire(path.join(resolveSdkPackageRoot(), 'package.json'));
	return fromSdk('adm-zip');
}

/** The authenticated VS Code NuGet feed used for native runtime packages. */
const FEEDS: readonly string[] = [
	VSCODE_NUGET_FEED,
];

function getRequestOptions(url: string): https.RequestOptions {
	if (!url.startsWith(VSCODE_FEED_PREFIX)) {
		return {};
	}
	const token = process.env[VSS_NUGET_ACCESSTOKEN];
	if (!token) {
		throw new Error(`${VSS_NUGET_ACCESSTOKEN} is required to access the VS Code NuGet feed.`);
	}
	return {
		headers: {
			Authorization: `Basic ${Buffer.from(`vscode:${token}`).toString('base64')}`,
		},
	};
}

/** The NuGet Runtime IDentifier for each supported runtime target. */
const RID_BY_TARGET: Readonly<Record<string, string>> = {
	'win32-x64': 'win-x64',
	'win32-arm64': 'win-arm64',
	'linux-x64': 'linux-x64',
	'linux-arm64': 'linux-arm64',
	'darwin-arm64': 'osx-arm64',
};

/** The shared-library file extension for a target's OS. */
function libExt(target: string): string {
	return target.startsWith('win32-') ? '.dll' : target.startsWith('darwin-') ? '.dylib' : '.so';
}

export interface INugetArtifact {
	readonly name: string;
	readonly version: string;
}

export interface IFoundryDependencyVersions {
	readonly onnxruntime: { readonly version: string };
	readonly 'onnxruntime-genai': { readonly version: string };
}

interface INugetDownloads {
	readonly toString: (url: string) => Promise<string>;
	readonly toFile: (url: string, dest: string) => Promise<void>;
}

export interface IFetchDependencyLibrariesOptions {
	readonly feeds?: readonly string[];
	/** Allows tests to exercise download and extraction without a network or global HTTPS mocks. */
	readonly downloads?: INugetDownloads;
}

export function getStandardArtifacts(dependencies: IFoundryDependencyVersions): readonly INugetArtifact[] {
	return [
		{ name: 'Microsoft.ML.OnnxRuntime', version: dependencies.onnxruntime.version },
		{ name: 'Microsoft.ML.OnnxRuntimeGenAI.Foundry', version: dependencies['onnxruntime-genai'].version },
	];
}

export function requiredDependencyLibraryNames(target: string, dependencies: IFoundryDependencyVersions): readonly string[] {
	return [
		onnxRuntimeLibraryName(target, dependencies.onnxruntime.version),
		onnxRuntimeGenAiLibraryName(target),
	];
}

function packageKey(artifact: INugetArtifact): string {
	return `${artifact.name.toLowerCase()}/${artifact.version.toLowerCase()}`;
}

function readPinnedPackageHashes(artifacts: readonly INugetArtifact[]): Map<string, string> {
	const checksumFile = path.join(import.meta.dirname, '..', 'checksums', 'dictation-nuget.txt');
	const pins = new Map<string, string>();
	for (const line of fs.readFileSync(checksumFile, 'utf8').split(/\r?\n/)) {
		if (!line.trim() || line.startsWith('#')) {
			continue;
		}
		const [sha512, reference, extra] = line.trim().split(/\s+/);
		const match = reference ? /^(?<name>[^/\s]+)\/(?<version>\d+\.\d+\.\d+(?:-[^/\s]+)?)\.nupkg$/.exec(reference) : null;
		if (!match?.groups || !/^[a-f0-9]{128}$/.test(sha512) || extra) {
			throw new Error(`[${SCRIPT}] Invalid SHA-512 entry in ${checksumFile}: ${line}`);
		}
		const key = packageKey({ name: match.groups.name, version: match.groups.version });
		if (pins.has(key)) {
			throw new Error(`[${SCRIPT}] Duplicate SHA-512 entry for ${key} in ${checksumFile}.`);
		}
		pins.set(key, sha512);
	}
	const required = new Set(artifacts.map(packageKey));
	if (required.size !== artifacts.length || pins.size !== required.size || [...required].some(key => !pins.has(key))) {
		throw new Error(`[${SCRIPT}] NuGet SHA-512 pins in ${checksumFile} must match exactly: ${[...required].join(', ')}.`);
	}
	return pins;
}

/** Verify a complete package against its reviewed SHA-512 before opening its ZIP. */
export async function verifyNugetPackageHash(nupkgPath: string, artifact: INugetArtifact, expectedSha512: string): Promise<void> {
	const hash = createHash('sha512');
	for await (const chunk of fs.createReadStream(nupkgPath)) {
		hash.update(chunk);
	}
	if (hash.digest('hex') !== expectedSha512) {
		throw new Error(`[${SCRIPT}] SHA-512 mismatch for ${artifact.name} ${artifact.version}; refusing to extract unverified NuGet package bytes.`);
	}
}

function onnxRuntimeLibraryName(target: string, version: string): string {
	const isWin = target.startsWith('win32-');
	const isDarwin = target.startsWith('darwin-');
	return isWin
		? 'onnxruntime.dll'
		: isDarwin
			? `libonnxruntime.${version.split('.')[0]}.dylib`
			: 'libonnxruntime.so.1';
}

function onnxRuntimeGenAiLibraryName(target: string): string {
	return target.startsWith('win32-')
		? 'onnxruntime-genai.dll'
		: target.startsWith('darwin-')
			? 'libonnxruntime-genai.dylib'
			: 'libonnxruntime-genai.so';
}

export function normalizeOrtLibraryName(binDir: string, target: string, version: string): void {
	let unversioned: string;
	let versioned: string;
	if (target.startsWith('linux-')) {
		unversioned = path.join(binDir, 'libonnxruntime.so');
		versioned = path.join(binDir, 'libonnxruntime.so.1');
	} else if (target.startsWith('darwin-')) {
		unversioned = path.join(binDir, 'libonnxruntime.dylib');
		versioned = path.join(binDir, `libonnxruntime.${version.split('.')[0]}.dylib`);
	} else {
		return;
	}
	if (!fs.existsSync(versioned) && fs.existsSync(unversioned)) {
		fs.renameSync(unversioned, versioned);
	}
	if (target.startsWith('darwin-') && fs.existsSync(versioned) && !fs.existsSync(unversioned)) {
		fs.symlinkSync(path.basename(versioned), unversioned);
	}
}

/**
 * Download each `artifact` `.nupkg` for `target`'s RID and extract its native
 * shared libraries into `binDir`. Throws if a package can't be fetched from any
 * feed; callers verify the resulting library set separately.
 */
export async function fetchDependencyLibraries(target: string, artifacts: readonly INugetArtifact[], binDir: string, options?: IFetchDependencyLibrariesOptions): Promise<void> {
	const rid = RID_BY_TARGET[target];
	if (!rid) {
		throw new Error(`[${SCRIPT}] No NuGet RID mapping for target '${target}'.`);
	}
	const pinnedHashes = readPinnedPackageHashes(artifacts);
	const ext = libExt(target);
	const AdmZip = loadAdmZip();
	const feeds = options?.feeds ?? FEEDS;
	const downloads = options?.downloads ?? { toString: downloadToString, toFile: downloadToFile };

	fs.mkdirSync(binDir, { recursive: true });
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dictation-nuget-'));
	const serviceIndexCache = new Map<string, unknown>();
	try {
		console.log(`[${SCRIPT}] Fetching native libraries for RID ${rid} (target ${target})...`);
		for (const artifact of artifacts) {
			const expectedSha512 = pinnedHashes.get(packageKey(artifact));
			if (!expectedSha512) {
				throw new Error(`[${SCRIPT}] Missing SHA-512 pin for ${artifact.name} ${artifact.version}.`);
			}
			await installPackage(artifact, expectedSha512, rid, ext, tempDir, binDir, AdmZip, serviceIndexCache, feeds, downloads);
		}
	} finally {
		fs.rmSync(tempDir, { recursive: true, force: true });
	}
}

async function installPackage(
	artifact: INugetArtifact,
	expectedSha512: string,
	rid: string,
	ext: string,
	tempDir: string,
	binDir: string,
	AdmZip: any,
	serviceIndexCache: Map<string, unknown>,
	feeds: readonly string[],
	downloads: INugetDownloads,
): Promise<void> {
	let lastError: unknown;
	for (let i = 0; i < feeds.length; i++) {
		const feedUrl = feeds[i];
		const feedHost = new URL(feedUrl).host;
		try {
			const baseAddress = await getBaseAddress(feedUrl, serviceIndexCache, downloads);
			const nameLower = artifact.name.toLowerCase();
			const verLower = artifact.version.toLowerCase();
			const downloadUrl = `${baseAddress}${nameLower}/${verLower}/${nameLower}.${verLower}.nupkg`;

			const nupkgPath = path.join(tempDir, `${artifact.name}.${artifact.version}.nupkg`);
			console.log(`[${SCRIPT}]   Downloading ${artifact.name} ${artifact.version} from ${feedHost}...`);
			await downloads.toFile(downloadUrl, nupkgPath);
			await verifyNugetPackageHash(nupkgPath, artifact, expectedSha512);

			const zip = new AdmZip(nupkgPath);
			const entries = nativeEntriesForRid(zip, rid, ext);
			if (entries.length === 0) {
				console.warn(`[${SCRIPT}]   No files found for RID ${rid} in ${artifact.name}.`);
			}
			for (const entry of entries) {
				zip.extractEntryTo(entry, binDir, false, true);
				console.log(`[${SCRIPT}]     Extracted ${entry.name}`);
			}
			return;
		} catch (err) {
			lastError = err;
			const reason = err instanceof Error ? err.message : String(err);
			if (i < feeds.length - 1) {
				console.warn(`[${SCRIPT}]   ${artifact.name} ${artifact.version}: download from ${feedHost} failed (${reason}); trying next feed...`);
			}
		}
	}
	const feedHosts = feeds.map(feed => new URL(feed).host).join(', ');
	throw new Error(`[${SCRIPT}] Failed to download ${artifact.name} ${artifact.version} from any feed (${feedHosts}): ${lastError instanceof Error ? lastError.message : lastError}`);
}

/**
 * The native shared-library entries in `zip` for `rid`: files ending in `ext`
 * that live under `runtimes/<rid>/native/` or directly under `runtimes/<rid>/`.
 */
function nativeEntriesForRid(zip: any, rid: string, ext: string): any[] {
	const nativePrefix = `runtimes/${rid}/native/`.toLowerCase();
	const runtimePrefix = `runtimes/${rid}/`.toLowerCase();
	return zip.getEntries().filter((e: any) => {
		const p = String(e.entryName).replace(/\\/g, '/').toLowerCase();
		if (!p.endsWith(ext.toLowerCase())) {
			return false;
		}
		if (p.startsWith(nativePrefix)) {
			return true;
		}
		if (p.startsWith(runtimePrefix)) {
			const rest = p.slice(runtimePrefix.length);
			return rest.length > 0 && !rest.includes('/');
		}
		return false;
	});
}

/** Resolve a NuGet feed's `PackageBaseAddress/3.0.0` service endpoint. */
async function getBaseAddress(feedUrl: string, cache: Map<string, unknown>, downloads: INugetDownloads): Promise<string> {
	if (!cache.has(feedUrl)) {
		cache.set(feedUrl, JSON.parse(await downloads.toString(feedUrl)));
	}
	const index = cache.get(feedUrl) as { resources?: { '@type'?: string; '@id'?: string }[] };
	const res = (index.resources ?? []).find(r => typeof r['@type'] === 'string' && r['@type']!.startsWith('PackageBaseAddress/3.0.0'));
	if (!res?.['@id']) {
		throw new Error(`[${SCRIPT}] Could not find PackageBaseAddress/3.0.0 in NuGet feed ${feedUrl}.`);
	}
	return res['@id']!.endsWith('/') ? res['@id']! : `${res['@id']}/`;
}

/** GET `url` following redirects, resolving with the response body as a string. */
function downloadToString(url: string): Promise<string> {
	return followRedirects(url, res => new Promise<string>((resolve, reject) => {
		let data = '';
		res.on('data', chunk => data += chunk);
		res.on('end', () => resolve(data));
		res.on('error', reject);
	}));
}

/** GET `url` following redirects, streaming the response body into `dest`. */
function downloadToFile(url: string, dest: string): Promise<void> {
	return followRedirects(url, res => new Promise<void>((resolve, reject) => {
		const file = fs.createWriteStream(dest);
		res.pipe(file);
		file.on('finish', () => file.close(err => err ? reject(err) : resolve()));
		file.on('error', err => { fs.rmSync(dest, { force: true }); reject(err); });
		res.on('error', reject);
	}));
}

function isRetryableStatus(status: number): boolean {
	return status === 408 || status === 429 || status >= 500;
}

function getRetryDelay(response: import('http').IncomingMessage, attempt: number): number {
	const retryAfterHeader = response.headers['retry-after'];
	const retryAfter = Array.isArray(retryAfterHeader) ? retryAfterHeader[0] : retryAfterHeader;
	if (retryAfter) {
		const seconds = Number(retryAfter);
		if (Number.isFinite(seconds)) {
			return Math.min(Math.max(seconds * 1_000, 0), MAX_RETRY_DELAY_MS);
		}

		const date = Date.parse(retryAfter);
		if (!Number.isNaN(date)) {
			return Math.min(Math.max(date - Date.now(), 0), MAX_RETRY_DELAY_MS);
		}
	}

	return Math.min(INITIAL_RETRY_DELAY_MS * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS);
}

/** Issue a GET with bounded retries, following up to 5 redirects, then hand the 200 response to `onOk`. */
function followRedirects<T>(url: string, onOk: (res: import('http').IncomingMessage) => Promise<T>): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const request = (currentUrl: string, redirectsLeft: number, attempt: number): void => {
			https.get(currentUrl, getRequestOptions(currentUrl), res => {
				const status = res.statusCode ?? 0;
				if (status >= 300 && status < 400 && res.headers.location) {
					res.resume();
					if (redirectsLeft <= 0) {
						reject(new Error(`Too many redirects downloading ${url}.`));
						return;
					}
					request(new URL(res.headers.location, currentUrl).toString(), redirectsLeft - 1, attempt);
					return;
				}
				if (status !== 200) {
					res.resume();
					if (isRetryableStatus(status) && attempt < MAX_DOWNLOAD_ATTEMPTS) {
						const delay = getRetryDelay(res, attempt);
						console.warn(`[${SCRIPT}] Download failed with status ${status}; retrying in ${delay}ms (attempt ${attempt + 1}/${MAX_DOWNLOAD_ATTEMPTS})...`);
						setTimeout(() => request(currentUrl, redirectsLeft, attempt + 1), delay);
						return;
					}
					reject(new Error(`Download failed with status ${status}: ${currentUrl}`));
					return;
				}
				onOk(res).then(resolve, reject);
			}).on('error', reject);
		};
		request(url, 5, 1);
	});
}

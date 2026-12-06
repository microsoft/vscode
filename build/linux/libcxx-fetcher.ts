/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import debug from 'debug';
import extract from 'extract-zip';
import { downloadArtifact } from '@electron/get';
import { getElectronVersion } from '../lib/electronVersion.ts';

const d = debug('libcxx-fetcher');

const RETRY_DELAYS_MS = [10_000, 20_000, 40_000];

/**
 * Retries a download that fails for a reason that may not last, such as a server error, a network error or the
 * `Response code 618 (jwt:expired)` of the signed URL of a GitHub release asset. A client error, such as a 404 for a
 * missing asset, fails at once.
 */
export async function retryTransientDownload<T>(name: string, download: () => Promise<T>, delaysMs: readonly number[] = RETRY_DELAYS_MS): Promise<T> {
	for (let attempt = 0; ; attempt++) {
		try {
			return await download();
		} catch (err) {
			const statusCode = (err as { response?: { statusCode?: unknown } } | undefined)?.response?.statusCode;
			const clientError = typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500 && statusCode !== 408 && statusCode !== 429;
			if (clientError || attempt >= delaysMs.length) {
				throw err;
			}
			console.warn(`Downloading ${name} failed (${err}), retrying in ${delaysMs[attempt] / 1000}s`);
			await new Promise(resolve => setTimeout(resolve, delaysMs[attempt]));
		}
	}
}

export async function verifyLibcxxArtifact(filePath: string, artifactName: string, checksums = fs.readFileSync(path.join(import.meta.dirname, '..', 'checksums', 'electron.txt'), 'utf8')): Promise<void> {
	const expected = checksums.split(/\r?\n/).map(line => line.trim().split(/\s+/)).find(([, name]) => name === `*${artifactName}`)?.[0];
	if (!expected || !/^[a-f0-9]{64}$/.test(expected)) {
		throw new Error(`No pinned SHA-256 for ${artifactName}`);
	}

	const hash = createHash('sha256');
	for await (const chunk of fs.createReadStream(filePath)) {
		hash.update(chunk);
	}
	const actual = hash.digest('hex');
	if (actual !== expected) {
		throw new Error(`Checksum mismatch for ${artifactName} (expected ${expected}, actual ${actual})`);
	}
}

export async function downloadLibcxxHeaders(outDir: string, electronVersion: string, lib_name: string): Promise<void> {
	if (await fs.existsSync(path.resolve(outDir, 'include'))) {
		return;
	}
	if (!await fs.existsSync(outDir)) {
		await fs.mkdirSync(outDir, { recursive: true });
	}

	d(`downloading ${lib_name}_headers`);
	const headers = await retryTransientDownload(`${lib_name}_headers`, () => downloadArtifact({
		version: electronVersion,
		isGeneric: true,
		artifactName: `${lib_name}_headers.zip`,
	}));

	await verifyLibcxxArtifact(headers, `${lib_name}_headers.zip`);
	d(`unpacking ${lib_name}_headers from ${headers}`);
	await extract(headers, { dir: outDir });
}

export async function downloadLibcxxObjects(outDir: string, electronVersion: string, targetArch: string = 'x64'): Promise<void> {
	if (await fs.existsSync(path.resolve(outDir, 'libc++.a'))) {
		return;
	}
	if (!await fs.existsSync(outDir)) {
		await fs.mkdirSync(outDir, { recursive: true });
	}

	d(`downloading libcxx-objects-linux-${targetArch}`);
	const objects = await retryTransientDownload(`libcxx-objects-linux-${targetArch}`, () => downloadArtifact({
		version: electronVersion,
		platform: 'linux',
		artifactName: 'libcxx-objects',
		arch: targetArch,
	}));

	await verifyLibcxxArtifact(objects, `libcxx-objects-v${electronVersion}-linux-${targetArch}.zip`);
	d(`unpacking libcxx-objects from ${objects}`);
	await extract(objects, { dir: outDir });
}

async function main(): Promise<void> {
	const libcxxObjectsDirPath = process.env['VSCODE_LIBCXX_OBJECTS_DIR'];
	const libcxxHeadersDownloadDir = process.env['VSCODE_LIBCXX_HEADERS_DIR'];
	const libcxxabiHeadersDownloadDir = process.env['VSCODE_LIBCXXABI_HEADERS_DIR'];
	const arch = process.env['VSCODE_ARCH'];
	const { electronVersion } = getElectronVersion();

	if (!libcxxObjectsDirPath || !libcxxHeadersDownloadDir || !libcxxabiHeadersDownloadDir) {
		throw new Error('Required build env not set');
	}

	await downloadLibcxxObjects(libcxxObjectsDirPath, electronVersion, arch);
	await downloadLibcxxHeaders(libcxxHeadersDownloadDir, electronVersion, 'libcxx');
	await downloadLibcxxHeaders(libcxxabiHeadersDownloadDir, electronVersion, 'libcxxabi');
}

if (import.meta.main) {
	main().catch(err => {
		console.error(err);
		process.exit(1);
	});
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { suite, test } from 'node:test';
import { retryTransientDownload, verifyLibcxxArtifact } from '../../linux/libcxx-fetcher.ts';

function httpError(statusCode: number, message: string): Error {
	return Object.assign(new Error(`Response code ${statusCode} (${message})`), { response: { statusCode } });
}

async function download(failures: Error[], delays: number): Promise<{ attempts: number; result?: string; error?: string }> {
	let attempts = 0;
	try {
		const result = await retryTransientDownload('libcxx-objects-linux-x64', async () => {
			const failure = failures[attempts++];
			if (failure) {
				throw failure;
			}
			return '/cache/libcxx-objects.zip';
		}, new Array(delays).fill(0));
		return { attempts, result };
	} catch (error) {
		return { attempts, error: (error as Error).message };
	}
}

suite('libcxx fetcher', () => {
	test('checks archives against the pinned digest before extraction', async t => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-libcxx-'));
		t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
		const file = path.join(dir, 'libcxx_headers.zip');
		const contents = 'expected archive contents';
		fs.writeFileSync(file, contents);
		const checksum = createHash('sha256').update(contents).digest('hex');
		const checksums = `${checksum} *libcxx_headers.zip\n`;

		await verifyLibcxxArtifact(file, 'libcxx_headers.zip', checksums);
		fs.writeFileSync(file, 'modified archive contents');
		await assert.rejects(verifyLibcxxArtifact(file, 'libcxx_headers.zip', checksums), /Checksum mismatch for libcxx_headers\.zip/);
		await assert.rejects(verifyLibcxxArtifact(file, 'libcxxabi_headers.zip', checksums), /No pinned SHA-256 for libcxxabi_headers\.zip/);
	});

	test('retries expired asset URLs, server errors and network errors until the download succeeds', async () => {
		assert.deepStrictEqual(await download([
			httpError(618, 'jwt:expired'),
			httpError(502, 'Bad Gateway'),
			Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
		], 3), { attempts: 4, result: '/cache/libcxx-objects.zip' });
	});

	test('retries rate limits and request timeouts', async () => {
		assert.deepStrictEqual(await download([httpError(429, 'Too Many Requests'), httpError(408, 'Request Timeout')], 3), { attempts: 3, result: '/cache/libcxx-objects.zip' });
	});

	test('does not retry other client errors', async () => {
		assert.deepStrictEqual(await download([httpError(404, 'Not Found')], 3), { attempts: 1, error: 'Response code 404 (Not Found)' });
	});

	test('gives up after the last retry', async () => {
		const expired = httpError(618, 'jwt:expired');
		assert.deepStrictEqual(await download([expired, expired, expired], 2), { attempts: 3, error: 'Response code 618 (jwt:expired)' });
	});
});

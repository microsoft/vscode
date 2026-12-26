/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as crypto from 'crypto';
import * as fs from 'fs';
import { createSingleCallFunction } from '../common/functional.js';

export async function checksum(path: string, sha256hash: string | undefined): Promise<void> {
	const checksumPromise = new Promise<string | undefined>((resolve, reject) => {
		const input = fs.createReadStream(path);
		const hash = crypto.createHash('sha256');
		input.pipe(hash);

		const done = createSingleCallFunction((err?: Error, result?: string) => {
			input.removeAllListeners();
			hash.removeAllListeners();
			input.destroy();

			if (err) {
				reject(err);
			} else {
				resolve(result);
			}
		});

		input.once('error', done);
		input.once('end', done);
		hash.once('error', done);
		hash.once('data', (data: Buffer) => done(undefined, data.toString('hex')));
	});

	const hash = await checksumPromise;

	if (hash !== sha256hash) {
		throw new Error('Hash mismatch');
	}
}

/**
 * Compares a secret token against a candidate value, using constant-time comparison for equal-length strings.
 * Non-string and length-mismatched inputs return early without comparing contents.
 */
export function timingSafeTokenEqual(expected: string, candidate: unknown): boolean {
	if (typeof candidate !== 'string' || candidate.length !== expected.length) {
		return false;
	}
	return crypto.timingSafeEqual(Buffer.from(expected, 'utf16le'), Buffer.from(candidate, 'utf16le'));
}

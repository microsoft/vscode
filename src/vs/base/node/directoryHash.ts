/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import * as fs from 'fs';
// Build scripts import this TypeScript module before base/common/path.js is compiled.
// eslint-disable-next-line local/code-import-patterns
import * as path from 'node:path';

export async function sha256OfFile(filePath: string): Promise<string> {
	const hash = createHash('sha256');
	for await (const chunk of fs.createReadStream(filePath)) {
		hash.update(chunk);
	}
	return hash.digest('hex');
}

export async function sha256OfDirectory(root: string): Promise<string> {
	const hash = createHash('sha256');

	const visit = async (directory: string, relativeDirectory: string): Promise<void> => {
		for (const name of (await fs.promises.readdir(directory)).sort()) {
			const relativePath = relativeDirectory ? `${relativeDirectory}/${name}` : name;
			const entryPath = path.join(directory, name);
			const stat = await fs.promises.lstat(entryPath);
			const kind = stat.isDirectory() ? 'd' : stat.isSymbolicLink() ? 'l' : stat.isFile() ? 'f' : undefined;
			if (!kind) {
				throw new Error(`Unsupported file type in ${root}: ${relativePath}`);
			}
			hash.update(`${kind}\0${Buffer.byteLength(relativePath)}\0${relativePath}\0`);
			if (kind === 'd') {
				await visit(entryPath, relativePath);
			} else if (kind === 'l') {
				const target = await fs.promises.readlink(entryPath);
				hash.update(`${Buffer.byteLength(target)}\0${target}\0`);
			} else {
				hash.update(`${stat.size}\0`);
				for await (const chunk of fs.createReadStream(entryPath)) {
					hash.update(chunk);
				}
			}
		}
	};

	await visit(root, '');
	return hash.digest('hex');
}

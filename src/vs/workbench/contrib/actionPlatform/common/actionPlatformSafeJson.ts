/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';

function sibling(resource: URI, suffix: string): URI {
	return resource.with({ path: `${resource.path}${suffix}` });
}

/**
 * Writes JSON to `<file>.tmp`, keeps the previous file as `<file>.bak` and renames the temporary file over it.
 */
export async function writeJsonSafely(fileService: IFileService, resource: URI, value: unknown): Promise<void> {
	const temporary = sibling(resource, '.tmp');

	await fileService.writeFile(temporary, VSBuffer.fromString(JSON.stringify(value, undefined, '\t')));

	if (await fileService.exists(resource)) {
		await fileService.copy(resource, sibling(resource, '.bak'), true);
	}

	await fileService.move(temporary, resource, true);
}

/**
 * Parses `<file>`, falling back to `<file>.bak` when it is missing or corrupt.
 */
export async function readJsonWithBackup(read: (resource: URI) => Promise<string>, resource: URI): Promise<unknown> {
	try {
		return JSON.parse(await read(resource));
	} catch (err) {
		try {
			return JSON.parse(await read(sibling(resource, '.bak')));
		} catch {
			throw err;
		}
	}
}

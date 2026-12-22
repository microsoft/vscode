/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../base/common/map.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { NullLogService } from '../../../log/common/log.js';
import { FileService } from '../../common/fileService.js';
import { type IFileWriteOptions, type IStat } from '../../common/files.js';
import { InMemoryFileSystemProvider } from '../../common/inMemoryFilesystemProvider.js';

/** Creates an isolated in-memory filesystem and registers its resources with `disposables`. */
export function createInMemoryFileService(disposables: Pick<DisposableStore, 'add'>, scheme: string = Schemas.inMemory): FileService {
	const fileService = disposables.add(new FileService(new NullLogService()));
	disposables.add(fileService.registerProvider(scheme, disposables.add(new InMemoryFileSystemProvider())));
	return fileService;
}

/** Gives every write a later modification time, even within the same millisecond. */
export class SequencedInMemoryFileSystemProvider extends InMemoryFileSystemProvider {
	private _clock = 0;
	private readonly _mtimes = new ResourceMap<number>();

	override async writeFile(resource: URI, content: Uint8Array, opts: IFileWriteOptions): Promise<void> {
		await super.writeFile(resource, content, opts);
		this._mtimes.set(resource, ++this._clock);
	}

	override async stat(resource: URI): Promise<IStat> {
		const stat = await super.stat(resource);
		return { ...stat, mtime: this._mtimes.get(resource) ?? stat.mtime };
	}
}

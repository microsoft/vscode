/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { unwatchFile, watchFile, type Stats } from 'fs';
import { isEqualOrParent } from '../../../../base/common/extpath.js';
import { DisposableStore, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { FileChangesEvent, FileChangeType, FileOperationResult, type IFileService, toFileOperationResult } from '../../../files/common/files.js';
import type { ILogService } from '../../../log/common/log.js';

/** Watch direct children without traversing the workspace, home or `.claude/worktrees`. */
export function watchCustomizationDirectory(fileService: IFileService, logService: ILogService, directory: URI, targets: readonly URI[], onChange: (event: FileChangesEvent) => void, macintosh = isMacintosh): IDisposable {
	const store = new DisposableStore();

	async function start(): Promise<void> {
		if (macintosh && directory.scheme === Schemas.file) {
			const realPath = await fileService.realpath(directory);
			if (store.isDisposed) {
				return;
			}
			if (isEqualOrParent((realPath ?? directory).path, '/Volumes', true, true)) {
				// Node's shallow watcher refuses mounted volumes. Only a discovery folder itself needs all its children.
				if (targets.some(target => isEqual(target, directory))) {
					store.add(fileService.watch(directory, { recursive: true, excludes: ['worktrees'] }));
				} else {
					for (const target of targets) {
						watchMountedEntry(store, target, onChange);
					}
				}
				return;
			}
		}

		// A fresh correlation ID prevents reuse of the old inode after a directory replacement.
		const watcher = store.add(fileService.createWatcher(directory, { recursive: false, excludes: [] }));
		store.add(watcher.onDidChange(onChange));
	}

	start().catch(error => {
		store.dispose();
		if (toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
			logService.warn(`[CustomizationWatcher] Failed to watch '${directory.toString()}'`, error);
		}
	});
	return store;
}

function watchMountedEntry(store: DisposableStore, resource: URI, onChange: (event: FileChangesEvent) => void): void {
	const listener = (current: Stats, previous: Stats) => {
		const missing = current.ctimeMs === 0 && current.ino === 0;
		const wasMissing = previous.ctimeMs === 0 && previous.ino === 0;
		if (store.isDisposed || (missing && wasMissing)) {
			return;
		}
		// A directory's mtime changes on unrelated writes. Only its identity matters here.
		if (current.isDirectory() && !wasMissing && current.ino === previous.ino && current.dev === previous.dev && current.birthtimeMs === previous.birthtimeMs) {
			return;
		}
		const type = missing ? FileChangeType.DELETED : wasMissing ? FileChangeType.ADDED : FileChangeType.UPDATED;
		onChange(new FileChangesEvent([{ resource, type }], true));
	};
	watchFile(resource.fsPath, { persistent: false, interval: 1000 }, listener);
	store.add(toDisposable(() => unwatchFile(resource.fsPath, listener)));
}

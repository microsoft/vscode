/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DataTransfers } from '../../../../base/browser/dnd.js';
import { DragMouseEvent } from '../../../../base/browser/mouseEvent.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { isValidBasename } from '../../../../base/common/extpath.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Mimes } from '../../../../base/common/mime.js';
import { FileAccess, Schemas } from '../../../../base/common/network.js';
import { isWindows } from '../../../../base/common/platform.js';
import { basename, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { Extensions as DragAndDropExtensions, IDragAndDropContributionRegistry, IResourceStat } from '../../../../platform/dnd/browser/dnd.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { extractSelection } from '../../../../platform/opener/common/opener.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IWorkbenchContribution, WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';
import { INativeWorkbenchEnvironmentService } from '../../../services/environment/electron-browser/environmentService.js';
import { ILifecycleService } from '../../../services/lifecycle/common/lifecycle.js';

/**
 * Data transfer key that identifies this contribution in the drag and drop
 * contribution registry. It is never written to a drag event.
 */
const REMOTE_FILE_DRAG_OUT_KEY = 'application/vnd.code.remote-file-drag-out';

export interface IRemoteFileDragOutOptions {

	/**
	 * Creates `folder`, which does not exist yet, so that only the current
	 * user can list, read or write it.
	 */
	readonly createPrivateFolder: (folder: URI) => Promise<void>;

	/**
	 * Whether local file names follow the rules of Windows.
	 * Defaults to the OS that runs the window.
	 */
	readonly isWindows?: boolean;
}

interface IDragCopy {
	readonly folder: URI;
	readonly cts: CancellationTokenSource;
	readonly copy: Promise<URI | undefined>;
}

/**
 * Lets a file from a remote or virtual file system (for example a file of a
 * Remote - SSH workspace) be dragged out of the window onto the desktop or
 * into the OS file manager.
 *
 * Chromium copies a dragged file to the drop location through the
 * `DownloadURL` data transfer, but only from a URL it can fetch. Local files
 * already use their `file:` URI (see `fillEditorsDragData`). For a file that
 * lives elsewhere, this streams the file into a local temporary folder as soon
 * as the drag starts and points `DownloadURL` at that local copy.
 *
 * The copies live in a folder that only the current user can access, because
 * the temporary folder of the OS can be shared with other users (`/tmp`).
 */
export class RemoteFileDragOut extends Disposable {

	private readonly root: URI;
	private rootCreated: Promise<void> | undefined;

	private lastDrag: IDragCopy | undefined;
	private readonly pendingDeletes = new Set<Promise<void>>();

	private isShutDown = false;

	constructor(
		tmpDir: URI,
		private readonly options: IRemoteFileDragOutOptions,
		private readonly fileService: IFileService,
		private readonly logService: ILogService,
	) {
		super();

		// A folder directly inside the temporary folder: a shared parent
		// folder could be created, and so controlled, by another user
		this.root = joinPath(tmpDir, `vscode-drag-out-${generateUuid()}`);
	}

	/**
	 * The copy started by the last drag, resolving to the local file once it
	 * is complete or to `undefined` when it failed or was cancelled. Exposed
	 * for tests.
	 */
	get lastCopy(): Promise<URI | undefined> | undefined {
		return this.lastDrag?.copy;
	}

	/**
	 * Resolves once the local copies of previous drags are deleted. Exposed
	 * for tests.
	 */
	get whenCleanedUp(): Promise<void> {
		return Promise.all(this.pendingDeletes).then(() => undefined);
	}

	setData(resources: IResourceStat[], event: DragMouseEvent | DragEvent, options?: { disableStandardTransfer: boolean }): void {
		if (options?.disableStandardTransfer || this.isShutDown) {
			return; // e.g. an editor dragged into a new window, not a file
		}

		const dataTransfer = event.dataTransfer;
		if (!dataTransfer || this.hasDownloadUrl(dataTransfer)) {
			return; // a local file already provides the download
		}

		// Like the local case, Chromium only supports a single file per drag
		const resource = resources.find(({ isDirectory, resource }) => !isDirectory && this.canDragOut(resource))?.resource;
		if (!resource) {
			return;
		}

		const source = extractSelection(resource).uri;
		const name = basename(source);
		if (!this.isSafeLocalName(name)) {
			return;
		}

		// The previous drag dropped already, so its copy is no longer needed
		this.discardLastDrag();

		const folder = joinPath(this.root, generateUuid());
		const target = joinPath(folder, name);

		dataTransfer.setData(DataTransfers.DOWNLOAD_URL, [Mimes.binary, name, target.toString()].join(':'));

		const cts = new CancellationTokenSource();
		this.lastDrag = { folder, cts, copy: this.copyToLocal(source, folder, target, cts.token) };
	}

	private hasDownloadUrl(dataTransfer: DataTransfer): boolean {
		const downloadUrl = DataTransfers.DOWNLOAD_URL.toLowerCase();

		// Chromium reports the types in lower case
		return Array.from(dataTransfer.types).some(type => type.toLowerCase() === downloadUrl);
	}

	private canDragOut(resource: URI): boolean {
		if (resource.scheme === Schemas.file || resource.scheme === Schemas.untitled) {
			return false;
		}

		if (FileAccess.uriToFileUri(resource).scheme === Schemas.file) {
			return false; // a resource that maps to the local disk is handled already
		}

		return this.fileService.hasProvider(resource);
	}

	private isSafeLocalName(name: string): boolean {

		// `:` separates the parts of `DownloadURL`
		if (name.includes(':')) {
			return false;
		}

		// The name comes from the remote, whose file names follow other rules:
		// on a Windows client, `..\file` from a Linux remote would otherwise
		// address a file outside of the folder of the drag
		return isValidBasename(name, this.options.isWindows ?? isWindows);
	}

	private async copyToLocal(source: URI, folder: URI, target: URI, token: CancellationToken): Promise<URI | undefined> {
		try {
			this.rootCreated ??= this.options.createPrivateFolder(this.root);
			await this.rootCreated;

			// Copy into a staging name first and only then rename to the name
			// the drop downloads from, so that a drop that happens before the
			// copy is complete fails rather than produce a truncated file.
			const staging = joinPath(folder, `.${generateUuid()}.part`);
			const content = await this.fileService.readFileStream(source, undefined, token);
			await this.fileService.writeFile(staging, content.value);
			if (token.isCancellationRequested) {
				return undefined;
			}

			await this.fileService.move(staging, target, true);

			return target;
		} catch (error) {
			if (!isCancellationError(error) && !token.isCancellationRequested) {
				this.logService.error(`[remote file drag out] failed to copy ${source.toString()} for dragging out of the window`, error);
			}

			return undefined;
		}
	}

	private discardLastDrag(): void {
		const drag = this.lastDrag;
		if (!drag) {
			return;
		}

		this.lastDrag = undefined;
		drag.cts.cancel();

		// Wait for the copy to stop, as it would otherwise create
		// the folder again after it has been deleted.
		const pendingDelete = drag.copy
			.then(() => this.fileService.del(drag.folder, { recursive: true }))
			.catch(() => { /* never created */ })
			.finally(() => {
				drag.cts.dispose();
				this.pendingDeletes.delete(pendingDelete);
			});
		this.pendingDeletes.add(pendingDelete);
	}

	/**
	 * Stops all copies and deletes the local copies of all drags.
	 */
	async shutdown(): Promise<void> {
		this.isShutDown = true;
		this.discardLastDrag();

		await this.whenCleanedUp;

		// Only delete the folder when it was created by us
		const rootCreated = await this.rootCreated?.then(() => true, () => false);
		if (rootCreated) {
			try {
				await this.fileService.del(this.root, { recursive: true });
			} catch (error) {
				this.logService.error('[remote file drag out] failed to delete the local copies of dragged files', error);
			}
		}
	}

	override dispose(): void {
		this.lastDrag?.cts.dispose(true);

		super.dispose();
	}
}

class RemoteFileDragOutContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.remoteFileDragOut';

	constructor(
		@IFileService fileService: IFileService,
		@INativeWorkbenchEnvironmentService environmentService: INativeWorkbenchEnvironmentService,
		@INativeHostService nativeHostService: INativeHostService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@ILogService logService: ILogService,
	) {
		super();

		const dragOut = this._register(new RemoteFileDragOut(
			environmentService.tmpDir,
			{ createPrivateFolder: folder => nativeHostService.createPrivateTempFolder(folder.fsPath) },
			fileService,
			logService
		));

		Registry.as<IDragAndDropContributionRegistry>(DragAndDropExtensions.DragAndDropContribution).register({
			dataFormatKey: REMOTE_FILE_DRAG_OUT_KEY,
			getEditorInputs: () => [],
			setData: (resources, event, options) => dragOut.setData(resources, event, options),
		});

		// Contributions are disposed after the window can no longer wait for
		// the deletion, so delete the local copies while it still waits
		this._register(lifecycleService.onWillShutdown(e => e.join(dragOut.shutdown(), {
			id: 'join.remoteFileDragOut',
			label: localize('join.remoteFileDragOut', "Deleting local copies of dragged files")
		})));
	}
}

registerWorkbenchContribution2(RemoteFileDragOutContribution.ID, RemoteFileDragOutContribution, WorkbenchPhase.AfterRestored);

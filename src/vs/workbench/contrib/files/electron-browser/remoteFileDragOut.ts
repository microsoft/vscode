/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DataTransfers } from '../../../../base/browser/dnd.js';
import { DragMouseEvent } from '../../../../base/browser/mouseEvent.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Mimes } from '../../../../base/common/mime.js';
import { FileAccess, Schemas } from '../../../../base/common/network.js';
import { basename, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { Extensions as DragAndDropExtensions, IDragAndDropContributionRegistry, IResourceStat } from '../../../../platform/dnd/browser/dnd.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { extractSelection } from '../../../../platform/opener/common/opener.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IWorkbenchContribution, WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';
import { INativeWorkbenchEnvironmentService } from '../../../services/environment/electron-browser/environmentService.js';

/**
 * Data transfer key that identifies this contribution in the drag and drop
 * contribution registry. It is never written to a drag event.
 */
const REMOTE_FILE_DRAG_OUT_KEY = 'application/vnd.code.remote-file-drag-out';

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
 */
export class RemoteFileDragOut extends Disposable {

	private readonly root: URI;
	private previousDragFolder: URI | undefined;
	private pendingCopy: Promise<URI | undefined> | undefined;

	constructor(
		tmpDir: URI,
		private readonly fileService: IFileService,
		private readonly logService: ILogService,
	) {
		super();

		this.root = joinPath(tmpDir, 'vscode-drag-out', generateUuid());
	}

	/**
	 * The copy started by the last drag, resolving to the local file once it
	 * is complete or to `undefined` when it failed. Exposed for tests.
	 */
	get lastCopy(): Promise<URI | undefined> | undefined {
		return this.pendingCopy;
	}

	setData(resources: IResourceStat[], event: DragMouseEvent | DragEvent): void {
		const dataTransfer = event.dataTransfer;
		if (!dataTransfer || dataTransfer.types.includes(DataTransfers.DOWNLOAD_URL)) {
			return; // a local file already provides the download
		}

		// Like the local case, Chromium only supports a single file per drag
		const resource = resources.find(({ isDirectory, resource }) => !isDirectory && this.canDragOut(resource))?.resource;
		if (!resource) {
			return;
		}

		const source = extractSelection(resource).uri;
		const name = basename(source);
		if (!name) {
			return;
		}

		// Remove the copy of the previous drag: its drop finished long ago
		this.deletePreviousDragFolder();

		const folder = this.previousDragFolder = joinPath(this.root, generateUuid());
		const target = joinPath(folder, name);

		dataTransfer.setData(DataTransfers.DOWNLOAD_URL, [Mimes.binary, name, target.toString()].join(':'));

		this.pendingCopy = this.copyToLocal(source, folder, target);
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

	private async copyToLocal(source: URI, folder: URI, target: URI): Promise<URI | undefined> {

		// Copy into a staging name first and only then rename to the name
		// the drop downloads from, so that a drop that happens before the
		// copy is complete fails rather than produce a truncated file.
		const staging = joinPath(folder, `.${generateUuid()}.part`);
		try {
			await this.fileService.copy(source, staging, true);
			await this.fileService.move(staging, target, true);

			return target;
		} catch (error) {
			this.logService.error(`[remote file drag out] failed to copy ${source.toString()} for dragging out of the window`, error);

			return undefined;
		}
	}

	private deletePreviousDragFolder(): void {
		const folder = this.previousDragFolder;
		if (folder) {
			this.previousDragFolder = undefined;
			this.fileService.del(folder, { recursive: true }).catch(() => { /* already gone */ });
		}
	}

	override dispose(): void {
		this.fileService.del(this.root, { recursive: true }).catch(() => { /* nothing was dragged */ });

		super.dispose();
	}
}

class RemoteFileDragOutContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.remoteFileDragOut';

	constructor(
		@IFileService fileService: IFileService,
		@INativeWorkbenchEnvironmentService environmentService: INativeWorkbenchEnvironmentService,
		@ILogService logService: ILogService,
	) {
		super();

		const dragOut = this._register(new RemoteFileDragOut(environmentService.tmpDir, fileService, logService));

		Registry.as<IDragAndDropContributionRegistry>(DragAndDropExtensions.DragAndDropContribution).register({
			dataFormatKey: REMOTE_FILE_DRAG_OUT_KEY,
			getEditorInputs: () => [],
			setData: (resources, event) => dragOut.setData(resources, event),
		});
	}
}

registerWorkbenchContribution2(RemoteFileDragOutContribution.ID, RemoteFileDragOutContribution, WorkbenchPhase.AfterRestored);

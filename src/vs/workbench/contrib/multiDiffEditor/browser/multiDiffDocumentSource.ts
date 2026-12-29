/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Throttler } from '../../../../base/common/async.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { observableValue, transaction, ValueWithChangeEventFromObservable } from '../../../../base/common/observable.js';
import { dirname } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { ITextFileService } from '../../../services/textfile/common/textfiles.js';
import { getMultiDiffDocumentName, parseMultiDiffDocument } from '../common/multiDiffDocument.js';
import { IResolvedMultiDiffSource, MultiDiffEditorItem } from './multiDiffSourceResolverService.js';

/** Owned by the input, including while the editor is hidden. */
export class MultiDiffDocumentSource extends Disposable implements IResolvedMultiDiffSource {
	private readonly _items = observableValue<readonly MultiDiffEditorItem[]>(this, []);
	private readonly _label = observableValue(this, '');
	readonly resources = new ValueWithChangeEventFromObservable(this._items);
	readonly label = new ValueWithChangeEventFromObservable(this._label);

	constructor(
		private readonly _uri: URI,
		@IFileService private readonly _fileService: IFileService,
		@ITextFileService private readonly _textFileService: ITextFileService,
		@IWorkspaceContextService private readonly _workspaceService: IWorkspaceContextService,
		@IWorkspaceTrustManagementService private readonly _trustService: IWorkspaceTrustManagementService,
		@INotificationService private readonly _notificationService: INotificationService,
	) {
		super();
	}

	async resolve(): Promise<this> {
		const throttler = this._register(new Throttler());
		const watcher = this._register(this._fileService.createWatcher(this._uri, { recursive: false, excludes: [] }));
		// Extension file systems report uncorrelated changes on the file service.
		this._register(Event.any(watcher.onDidChange, this._fileService.onDidFilesChange)(event => {
			if (event.contains(this._uri)) {
				void throttler.queue(() => this._read()).catch(error => {
					if (!this._store.isDisposed && !isCancellationError(error)) {
						this._notificationService.warn(localize('multiDiffDocument.reload', "Could not refresh {0}: {1}", getMultiDiffDocumentName(this._uri), error.message));
					}
				});
			}
		}));
		await throttler.queue(() => this._read());
		return this;
	}

	private async _read(): Promise<void> {
		const content = await this._textFileService.read(this._uri, { limits: { size: 10 * 1024 * 1024 } });
		if (this._store.isDisposed) {
			return;
		}
		const root = this._trustService.isWorkspaceTrusted() ? undefined
			: this._workspaceService.getWorkspaceFolder(this._uri)?.uri ?? dirname(this._uri.with({ query: null, fragment: null }));
		const document = parseMultiDiffDocument(content.value, this._uri, root);
		transaction(tx => {
			this._items.set(document.items.map(item => new MultiDiffEditorItem(item.original, item.modified, item.goToFile)), tx);
			this._label.set(document.title ?? getMultiDiffDocumentName(this._uri), tx);
		});
	}
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { basename, IExtUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { IChatRequestVariableEntry } from '../../../chat/common/attachments/chatVariableEntries.js';
import { WorkspacePicker } from './sessionWorkspacePicker.js';

/** The prefix of the ids of the pills of the folders the user added to a new session. */
const SESSION_FOLDER_CONTEXT_ID_PREFIX = 'session-folder:';

/** The input of a composer, which shows the pills. */
export interface ISessionFolderPillsInput {
	readonly attachments: readonly IChatRequestVariableEntry[];
	/** Fires as the attachments change, such as when the input's draft is replaced. */
	readonly onDidChangeAttachments: Event<void>;
	/** Fires when the user removes attachments, after the attachments changed. */
	readonly onDidRemoveAttachments: Event<readonly IChatRequestVariableEntry[]>;
	removeAttachment(id: string): void;
	addAttachments(...attachments: IChatRequestVariableEntry[]): void;
}

type SessionFolderPillsPicker = Pick<WorkspacePicker, 'addedSessionFolderUris' | 'isRestoringSelection' | 'onDidChangeSelection' | 'removeSessionFolder' | 'resetSessionFolders'>;

/**
 * Shows the folders the user added to the session of a picker's selection as pills in a composer's input, which the user
 * removes as attachments. The picker keeps the folders: this is the one path that updates the pills from them, and the
 * input is never touched once this is disposed with its composer.
 */
export class SessionFolderPills extends Disposable {

	private _updating = false;
	/** Whether the input is cleared for a send, which takes the pills of the folders the session is sent with. */
	private _sending = false;

	/**
	 * @param onDidRemoveFolder Called as the user removes the pill of a folder the session had, which the picker removed.
	 */
	constructor(
		private readonly _picker: SessionFolderPillsPicker,
		private readonly _input: ISessionFolderPillsInput,
		private readonly _extUri: IExtUri,
		onDidRemoveFolder: () => void,
	) {
		super();
		this._register(this._picker.onDidChangeSelection(() => this._update()));
		this._register(this._input.onDidRemoveAttachments(removed => {
			for (const pill of removed) {
				if (pill.id.startsWith(SESSION_FOLDER_CONTEXT_ID_PREFIX) && URI.isUri(pill.value)) {
					const before = this._picker.addedSessionFolderUris.length;
					this._picker.removeSessionFolder(pill.value);
					// Not for a pill of a folder the session no longer had, such as one the pills are updated to drop
					if (this._picker.addedSessionFolderUris.length < before) {
						onDidRemoveFolder();
					}
				}
			}
		}));
		// The input's attachments are replaced, such as by a restored draft: show the folders again. Once the change is
		// handled: a user's removal of a pill changes the attachments before it says which pill the user removed.
		const updateAfterAttachmentChange = this._register(new RunOnceScheduler(() => this._update(), 0));
		this._register(this._input.onDidChangeAttachments(() => updateAfterAttachmentChange.schedule()));
		this._update();
	}

	/** Keeps the pills while a send clears the input, until {@link didSend}. */
	willSend(): void {
		this._sending = true;
	}

	/**
	 * Starts the next session without the folders the user added, once a sent one has taken them. A send can end after
	 * this is disposed, such as when the session it started replaced the composer: the picker still forgets the folders in
	 * the saved selection, which the next composer and a restart restore, unless another composer saved its own since.
	 */
	didSend(accepted: boolean): void {
		this._sending = false;
		if (accepted) {
			this._picker.resetSessionFolders();
		}
		this._update();
	}

	/** Updates the pills to the folders the user added to the session of the selection, once the picker restored it. */
	private _update(): void {
		// Until then the picker does not know its folders: dropping the pills of a restored draft and adding them back once
		// it does would move them to the cursor
		if (this._store.isDisposed || this._updating || this._sending || this._picker.isRestoringSelection) {
			return;
		}
		const extUri = this._extUri;
		const folders = this._picker.addedSessionFolderUris;
		const pills = this._input.attachments.filter(attachment => attachment.id.startsWith(SESSION_FOLDER_CONTEXT_ID_PREFIX));
		const stale = pills.filter(pill => !URI.isUri(pill.value) || !folders.some(folder => extUri.isEqual(folder, pill.value as URI)));
		const missing = folders.filter(folder => !pills.some(pill => URI.isUri(pill.value) && extUri.isEqual(pill.value, folder)));
		if (!stale.length && !missing.length) {
			return;
		}
		this._updating = true;
		try {
			for (const pill of stale) {
				this._input.removeAttachment(pill.id);
			}
			if (missing.length) {
				this._input.addAttachments(...missing.map(folder => ({
					kind: 'directory' as const,
					id: `${SESSION_FOLDER_CONTEXT_ID_PREFIX}${folder.toString()}`,
					name: basename(folder),
					fullName: folder.fsPath,
					value: folder,
				})));
			}
		} finally {
			this._updating = false;
		}
	}
}

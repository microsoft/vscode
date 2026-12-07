/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { IExtUri } from '../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ConfirmResult } from '../../../../../platform/dialogs/common/dialogs.js';
import { IModalEditorOptions, IModalEditorOptionsProvider } from '../../../../../platform/editor/common/editor.js';
import { hasWorkspaceFileExtension } from '../../../../../platform/workspace/common/workspace.js';
import { EditorInputCapabilities, GroupIdentifier, IRevertOptions, IUntypedEditorInput } from '../../../../common/editor.js';
import { EditorInput, IEditorCloseHandler } from '../../../../common/editor/editorInput.js';
import { IRecentSessionWorkspace } from '../../../../services/sessions/common/sessionWorkspaces.js';
import { ISessionGroup } from '../sessionGroupsService.js';
import { SessionWorkspaceActionSource } from '../../common/sessionsTelemetry.js';

/**
 * What the Workspace editor edits: an existing workspace, a new one that it creates, a custom group of sessions, or a
 * new group that it creates. Its `source` says where the user opened the editor, for telemetry.
 */
export type SessionWorkspaceEditorTarget = (
	| { readonly kind: 'edit'; readonly workspace: IRecentSessionWorkspace }
	| { readonly kind: 'new' }
	| { readonly kind: 'group'; readonly group: ISessionGroup }
	| {
		readonly kind: 'newGroup';
		/** The sessions the new group holds once created, such as those it was created from. */
		readonly sessionIds?: readonly string[];
		/** The group the new group is nested in, or a top-level group when it is gone by then. */
		readonly parentId?: string;
	}
) & { readonly source?: SessionWorkspaceActionSource };

/** The changes of the Workspace editor that it has not saved: whether to ask about them before it closes, and how to discard them. */
export interface ISessionWorkspaceEditorChanges extends IEditorCloseHandler {
	/** Makes the fields what the editor opened with or saved last. */
	revert(): void;
}

/**
 * The input of the Workspace editor, which always opens in a modal that fits its content. Its name, the modal's title,
 * says what the editor does: create or edit a workspace or a group. A new workspace becomes the workspace that the editor
 * created, and a new group the group.
 */
export class SessionWorkspaceEditorInput extends EditorInput implements IModalEditorOptionsProvider {

	static readonly ID = 'sessions.input.workspace';

	readonly resource = undefined;

	private _target: SessionWorkspaceEditorTarget;
	private readonly _closed = new DeferredPromise<IRecentSessionWorkspace | undefined>();
	private _pendingApply: Promise<unknown> = Promise.resolve();

	/**
	 * Set by the editor while it shows this input: whether it has changes that are not saved, what to do with them before
	 * the editor closes, which every way to close it but the editor's own Cancel asks, and how to discard them.
	 */
	changesCloseHandler: ISessionWorkspaceEditorChanges | undefined;

	override readonly closeHandler: IEditorCloseHandler = {
		showConfirm: () => !!this.changesCloseHandler?.showConfirm(),
		// Close All asks once for all the editors of a type, which here each ask on their own: one Cancel keeps them all open,
		// and Don't Save reverts them all, which leaves those whose changes were saved as they are
		confirm: async editors => {
			let result = ConfirmResult.SAVE;
			for (const { editor } of editors) {
				const changes = editor instanceof SessionWorkspaceEditorInput ? editor.changesCloseHandler : undefined;
				if (changes?.showConfirm()) {
					const confirmed = await changes.confirm(editors);
					if (confirmed === ConfirmResult.CANCEL) {
						return ConfirmResult.CANCEL;
					}
					if (confirmed === ConfirmResult.DONT_SAVE) {
						result = ConfirmResult.DONT_SAVE;
					}
				}
			}
			return result;
		},
	};

	/** Discards the changes that the editor has not saved, as Don't Save does before the editor closes. */
	override async revert(_group: GroupIdentifier, _options?: IRevertOptions): Promise<void> {
		this.changesCloseHandler?.revert();
	}

	/**
	 * @param extUri compares workspace files as the workspaces service does, such as without case where paths ignore it
	 */
	constructor(target: SessionWorkspaceEditorTarget, private readonly extUri: IExtUri) {
		super();
		this._target = target;
	}

	get target(): SessionWorkspaceEditorTarget { return this._target; }

	/** The workspace that the editor edits: the one it was opened on, or the one it created. */
	get workspace(): IRecentSessionWorkspace | undefined { return this._target.kind === 'edit' ? this._target.workspace : undefined; }

	override get typeId(): string {
		return SessionWorkspaceEditorInput.ID;
	}

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.RequiresModal;
	}

	override getName(): string {
		switch (this._target.kind) {
			case 'new': return localize('workspaceEditor.newTitle', "New Workspace");
			case 'edit': return localize('workspaceEditor.editTitle', "Edit Workspace");
			case 'newGroup': return localize('workspaceEditor.newGroupTitle', "New Group");
			case 'group': return localize('workspaceEditor.editGroupTitle', "Edit Group");
		}
	}

	override getIcon(): ThemeIcon {
		return Codicon.folderLibrary;
	}

	/** Records the workspace as the editor saved it, which a new workspace becomes: the editor then edits it. */
	didApply(workspace: IRecentSessionWorkspace): void {
		const kindChanged = this._target.kind !== 'edit';
		this._target = { kind: 'edit', workspace, source: this._target.source };
		if (kindChanged) {
			this._onDidChangeLabel.fire();
		}
	}

	/** Records the group as the editor saved it, which a new group becomes: the editor then edits it. */
	didApplyGroup(group: ISessionGroup): void {
		const kindChanged = this._target.kind !== 'group';
		this._target = { kind: 'group', group, source: this._target.source };
		if (kindChanged) {
			this._onDidChangeLabel.fire();
		}
	}

	/** The group that the editor edits, as it saved it last: the one it was opened on, or the one it created. */
	get group(): ISessionGroup | undefined { return this._target.kind === 'group' ? this._target.group : undefined; }

	/** Resolves once the editor closed and a Create or Save in progress finished, with the workspace, or `undefined` if none was created. */
	whenClosed(): Promise<IRecentSessionWorkspace | undefined> {
		return this._closed.p;
	}

	/** Tracks a save that the editor still makes after it let go of this input, which {@link whenClosed} waits for. */
	trackApply(apply: Promise<unknown>): void {
		this._pendingApply = Promise.all([this._pendingApply, apply.catch(() => undefined)]);
	}

	override dispose(): void {
		if (!this._closed.isSettled) {
			// The editor can let go of this input, and track its last save, after the input is disposed in the same close
			void Promise.resolve().then(() => this._pendingApply).finally(() => this._closed.complete(this.workspace));
		}
		super.dispose();
	}

	/** Whether the workspace is saved in a workspace file, rather than being a folder of its own, even one named like a file. */
	static hasWorkspaceFile(extUri: IExtUri, workspace: IRecentSessionWorkspace): boolean {
		return hasWorkspaceFileExtension(workspace.uri) && !workspace.folders.some(folder => extUri.isEqual(folder, workspace.uri));
	}

	override matches(otherInput: EditorInput | IUntypedEditorInput): boolean {
		if (super.matches(otherInput)) {
			return true;
		}
		if (!(otherInput instanceof SessionWorkspaceEditorInput)) {
			return false;
		}
		const isGroup = (target: SessionWorkspaceEditorTarget) => target.kind === 'group' || target.kind === 'newGroup';
		if (isGroup(this._target) || isGroup(otherInput._target)) {
			// A new group is only edited by the editor that creates it
			return this._target.kind === 'group' && otherInput._target.kind === 'group' && this._target.group.id === otherInput._target.group.id;
		}
		// A new workspace is only edited by the editor that creates it
		const other = otherInput.workspace;
		return !!other && this.isFor(other);
	}

	/**
	 * Whether this editor edits the workspace: its file, now or before a rename, is the workspace's, now or before. A
	 * record taken before a rename and one taken after match either way.
	 */
	isFor(workspace: IRecentSessionWorkspace): boolean {
		const uris = (record: IRecentSessionWorkspace): readonly URI[] => [record.uri, ...record.previousUris ?? []];
		const current = this.workspace;
		return !!current && uris(current).some(uri => uris(workspace).some(other => this.extUri.isEqual(uri, other)));
	}

	/**
	 * A modal that fits its content, as a dialog does, and stays a modal: it cannot be maximized, moved into the editor
	 * area or dragged out. Its compact header shows what the editor does, such as Edit Workspace, and Close.
	 */
	getModalEditorOptions(): IModalEditorOptions {
		return {
			alwaysModal: true,
			canMoveToEditorArea: false,
			canMaximize: false,
			compactHeader: true,
			fitToContent: true,
		};
	}
}

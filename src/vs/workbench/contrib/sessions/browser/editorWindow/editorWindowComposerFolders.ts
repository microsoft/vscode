/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { derived, IObservable, observableFromEvent, observableFromEventOpts, observableValue } from '../../../../../base/common/observable.js';
import { extUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { isWorkspaceIdentifier, IWorkspaceContextService, WorkbenchMode } from '../../../../../platform/workspace/common/workspace.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { ISessionWorkspacesService } from '../../common/sessionWorkspaces.js';
import { IChatWindowComposerInit } from '../chatEditor/chatWindowComposer.js';

/** The folders new-session composers create sessions in, besides the folder each aims at, and how they show them. */
export type IEditorWindowComposerFolderOptions = Pick<IChatWindowComposerInit, 'allowedFolders' | 'getFolderPresentation' | 'allowedWorkspace' | 'offersNewWorktree' | 'offersQuickChat'> & {
	/**
	 * Whether `uri` is the allowed folder `folder`, also by another form of it, such as the real path of a folder that is
	 * offered by a link. Without it, they are the same only by their URIs.
	 */
	readonly isSameFolder?: (folder: URI, uri: URI) => boolean;
	/**
	 * Whether `uri` is inside the allowed folder `folder`, also by another form of either, such as a folder inside the real
	 * path of a folder that is offered by a link. Without it, by their paths only.
	 */
	readonly isInFolder?: (folder: URI, uri: URI) => boolean;
};

/** A new-session composer that follows its host to another folder (see `ChatWindowComposerModel.retargetFolder`). */
export interface IEditorWindowRetargetableComposer {
	retargetFolder(folderUri: URI, from?: URI): boolean;
}

export const IEditorWindowComposerFoldersService = createDecorator<IEditorWindowComposerFoldersService>('editorWindowComposerFoldersService');

/**
 * The folders that the new-session composers of an editor window offer, such as those of the chat part and of the Chat
 * view's sessions: the window's folders, unless a feature offers others, such as the worktrees of the window's folder. While
 * the window is about all sessions (Agents mode), none: its composers create sessions anywhere, as the Agents window's do.
 * Reading them shows nothing, unlike the chat part, whose creation shows its chat as the window's.
 */
export interface IEditorWindowComposerFoldersService {
	readonly _serviceBrand: undefined;

	/**
	 * The folders its composers create sessions in, and how their workspace pickers show them. Live: a composer that took
	 * them follows the provider set later and the window's folders again once no provider is set.
	 */
	getComposerFolderOptions(): IEditorWindowComposerFolderOptions;

	/**
	 * The allowed folder for a new session in `uri`, such as the folder of an existing session: the allowed folder that `uri`
	 * is, else the allowed folder `uri` is inside, each as the options' provider tells (`isSameFolder` and `isInFolder`,
	 * which know other forms of a folder, such as its real path; without them, by URI and by path only). `undefined` when
	 * it is none of them, and `uri` itself while the composers may create sessions anywhere, without allowed folders.
	 */
	toAllowedFolder(uri: URI): URI | undefined;

	/** Has the composers offer the folders `provider` gives until the returned disposable is disposed; the one set last applies. */
	setComposerFolderOptions(provider: () => IEditorWindowComposerFolderOptions): IDisposable;

	/** Counts `composer` among the window's composers that follow their host to another folder, until the returned disposable is disposed. */
	registerComposer(composer: IEditorWindowRetargetableComposer): IDisposable;

	/**
	 * Aims every registered composer still aimed at `from`, as its host aimed it, at `to`, such as the location the window's
	 * folder moved to: those of the chat part and of the Chat view alike. Not those aiming at a folder the user picked, nor
	 * those that send.
	 */
	retargetComposerFolders(to: URI, from: URI): void;
}

export class EditorWindowComposerFoldersService implements IEditorWindowComposerFoldersService {

	declare readonly _serviceBrand: undefined;

	private readonly _composers = new Set<{ readonly composer: IEditorWindowRetargetableComposer }>();

	/** One per call of {@link setComposerFolderOptions}, also of the same provider. */
	private readonly _providers = observableValue<readonly { readonly provider: () => IEditorWindowComposerFolderOptions }[]>(this, []);
	/** The options of the provider set last, if any. */
	private readonly _providedOptions: IObservable<IEditorWindowComposerFolderOptions | undefined>;
	private readonly _options: IEditorWindowComposerFolderOptions;

	constructor(
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@IAgentsModeService agentsModeService: IAgentsModeService,
		@ISessionWorkspacesService sessionWorkspacesService: ISessionWorkspacesService,
	) {
		const windowFolders = observableFromEvent(this, workspaceContextService.onDidChangeWorkspaceFolders, () => workspaceContextService.getWorkspace().folders.map(folder => folder.uri));
		// One observable for all: leaving the mode announces the new scope before the mode, which read apart would offer the
		// window's new scope, such as the file of a multi-root workspace, as the mode's folder for a moment
		const workbench = observableFromEventOpts(
			{ owner: this, equalsFn: (a, b) => a.agentsMode === b.agentsMode && extUri.isEqual(a.scope, b.scope) && extUri.isEqual(a.ownFolder, b.ownFolder) && extUri.isEqual(a.ownWorkspaceFile, b.ownWorkspaceFile) },
			Event.any<unknown>(workspaceContextService.onDidChangeWorkbenchScope, workspaceContextService.onDidChangeWorkbenchMode, agentsModeService.onDidChange),
			() => {
				const agentsMode = workspaceContextService.getWorkbenchMode() === WorkbenchMode.Agents;
				const ownWorkspace = agentsMode ? agentsModeService.getWindowWorkspace() : undefined;
				return {
					scope: workspaceContextService.getWorkbenchScope(),
					agentsMode,
					ownFolder: agentsMode ? agentsModeService.windowFolders.at(0) : undefined,
					ownWorkspaceFile: isWorkspaceIdentifier(ownWorkspace) ? ownWorkspace.configPath : undefined,
				};
			}
		);
		this._providedOptions = derived(this, reader => this._providers.read(reader).at(-1)?.provider());
		// A provider without folders lets its composers create sessions anywhere, as a window without folders does
		const allowedFolders = derived(this, reader => {
			const { scope: scopeUri, agentsMode, ownFolder } = workbench.read(reader);
			// In the Agents mode the window shows the workspace of the focused session, and so does its scope unless the
			// Sessions list sets it: new sessions start in the window's own folder, never in the one it shows. A window
			// without folders of its own, or one whose Sessions list shows all workspaces (no scope), starts them anywhere,
			// as the Agents window does
			if (agentsMode) {
				return ownFolder && scopeUri && ownFolder.scheme === Schemas.file ? [ownFolder] : [];
			}
			// The window's folder follows the focused session then, which is no folder to keep new sessions in
			if (!scopeUri) {
				return [];
			}
			const provided = this._providedOptions.read(reader);
			return provided ? provided.allowedFolders?.read(reader) ?? [] : windowFolders.read(reader);
		});
		this._options = {
			allowedFolders,
			// A multi-root window in the Agents mode creates its sessions in its own workspace, as the Agents window does in a
			// workspace picked from its Workspaces, while the Workspaces know its file with its default folder first
			allowedWorkspace: derived(this, reader => {
				const { agentsMode, ownWorkspaceFile } = workbench.read(reader);
				const defaultFolder = allowedFolders.read(reader).at(0);
				if (!agentsMode || !ownWorkspaceFile || !defaultFolder) {
					return undefined;
				}
				const workspace = sessionWorkspacesService.workspaces.read(reader).find(candidate => extUri.isEqual(candidate.uri, ownWorkspaceFile));
				return workspace && !workspace.missing && extUri.isEqual(workspace.folders.at(0), defaultFolder) ? workspace.uri : undefined;
			}),
			// In the Agents mode the composers' folder picker shows the window's own workspace alone, and the agent's isolation
			// picker offers New Worktree, as in the Agents window
			offersNewWorktree: derived(this, reader => !workbench.read(reader).agentsMode),
			// In the Agents mode the composers also offer a chat without a workspace beside the window's own workspace, as the
			// Agents window's do
			offersQuickChat: derived(this, reader => workbench.read(reader).agentsMode),
			getFolderPresentation: folderUri => this._providedOptions.get()?.getFolderPresentation?.(folderUri),
		};
	}

	getComposerFolderOptions(): IEditorWindowComposerFolderOptions {
		return this._options;
	}

	toAllowedFolder(uri: URI): URI | undefined {
		const allowed = this._options.allowedFolders?.get() ?? [];
		if (allowed.length === 0) {
			return uri;
		}
		const provided = this._providedOptions.get();
		const isSameFolder = provided?.isSameFolder ?? ((folder: URI, other: URI) => extUri.isEqual(folder, other));
		const isInFolder = provided?.isInFolder ?? ((folder: URI, other: URI) => extUri.isEqualOrParent(other, folder));
		return allowed.find(folder => isSameFolder(folder, uri)) ?? allowed.find(folder => isInFolder(folder, uri));
	}

	registerComposer(composer: IEditorWindowRetargetableComposer): IDisposable {
		const registration = { composer };
		this._composers.add(registration);
		return toDisposable(() => this._composers.delete(registration));
	}

	retargetComposerFolders(to: URI, from: URI): void {
		for (const { composer } of [...this._composers]) {
			composer.retargetFolder(to, from);
		}
	}

	setComposerFolderOptions(provider: () => IEditorWindowComposerFolderOptions): IDisposable {
		const registration = { provider };
		this._providers.set([...this._providers.get(), registration], undefined);
		return toDisposable(() => this._providers.set(this._providers.get().filter(candidate => candidate !== registration), undefined));
	}
}

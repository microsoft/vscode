/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, observableValue } from '../../../../../base/common/observable.js';
import { extUriBiasedIgnorePathCase } from '../../../../../base/common/resources.js';
import { isDefined } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { observableContextKey } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IFolderLocation, IWorkspaceFolderLocationService } from '../../../../../platform/workspace/common/folderLocations.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { ChatConfiguration } from '../../../chat/common/constants.js';
import { observeOnInAgentsMode } from '../../../chat/common/agentsModeSettings.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { IAllowedFolderPresentation } from '../chat/sessionWorkspacePicker.js';
import { IEditorWindowComposerFoldersService } from '../editorWindow/editorWindowComposerFolders.js';
import { IAgentHostWorktreeLocations } from '../../../chat/browser/agentSessions/agentHost/agentHostWorktreeLocationsService.js';

/**
 * The folders the chat part's new-session composers create their sessions in: the window's folders and, for the one local
 * folder of a window that can move, its other locations, such as its own location and the worktrees sessions work in.
 */
export class AgentHostWorktreeComposerFolders extends Disposable {

	private readonly _locations = observableValue<readonly IFolderLocation[]>(this, []);
	private readonly _folders = observableValue<readonly URI[]>(this, []);
	readonly folders: IObservable<readonly URI[]> = this._folders;

	/** Cancels the read of the locations under way, as another starts or this is disposed. */
	private readonly _refresh = this._register(new MutableDisposable());

	private readonly _onDidMoveFolder = this._register(new Emitter<{ readonly from: URI; readonly to: URI }>());
	/** Fires as the window's folder moves from one of its locations to another, such as into a worktree. */
	readonly onDidMoveFolder = this._onDidMoveFolder.event;
	/** Where the window's movable folder was, and its own location. */
	private _at: { readonly location: URI; readonly primary: URI } | undefined;

	constructor(
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IWorkspaceFolderLocationService private readonly _folderLocationService: IWorkspaceFolderLocationService,
		@IAgentHostWorktreeLocations private readonly _worktreeLocations: IAgentHostWorktreeLocations,
	) {
		super();
		this._register(_folderLocationService.onDidChangeProviders(() => this.refresh()));
		// As the folder's locations change, such as as a session comes to work in a new worktree, or its real path is known
		this._register(_folderLocationService.onDidChangeLocations(() => {
			if (this._movableFolder()) {
				this.refresh();
			}
		}));
		// The location the folder is at shows as one also before or without its provider's list
		this._register(_folderLocationService.onDidChangeLocation(() => this._update(this._locations.get())));
		// Also as the window's folders change, such as as the folder moves: the service tells whether it can move again then
		this._register(_folderLocationService.onDidChangeCanSetLocation(() => this._onDidChangeFolders()));
		this._at = this._location();
		this._update([]);
	}

	private _onDidChangeFolders(): void {
		const from = this._at;
		const to = this._at = this._location();
		const samePrimary = !!from && !!to && extUriBiasedIgnorePathCase.isEqual(from.primary, to.primary);
		// The location it moved to is offered at once, with the known locations, as they are read again
		this._update(samePrimary ? this._locations.get() : []);
		this.refresh();
		if (from && to && samePrimary && !extUriBiasedIgnorePathCase.isEqual(from.location, to.location)) {
			this._onDidMoveFolder.fire({ from: from.location, to: to.location });
		}
	}

	private _location(): { readonly location: URI; readonly primary: URI } | undefined {
		const folder = this._movableFolder();
		const primary = this._workspaceContextService.getWorkspace().uri;
		return folder && primary ? { location: folder.uri, primary } : undefined;
	}

	/**
	 * How a composer shows `folderUri`: a location of the window's folder by its name and branch, and, for a window whose
	 * folder can move, whether it is the folder's own location or a worktree of it, and whether the folder is there now.
	 */
	getPresentation(folderUri: URI): IAllowedFolderPresentation | undefined {
		const location = this._locations.get().find(candidate => extUriBiasedIgnorePathCase.isEqual(candidate.uri, folderUri));
		const folder = this._movableFolder();
		const workspace = this._workspaceContextService.getWorkspace();
		if (!folder || !workspace.uri) {
			return location;
		}
		// The folder's own location, and any other folder of the window, show as folders; its other locations as worktrees
		const isFolder = extUriBiasedIgnorePathCase.isEqual(folderUri, workspace.uri)
			|| workspace.folders.slice(1).some(windowFolder => extUriBiasedIgnorePathCase.isEqual(windowFolder.uri, folderUri));
		return {
			...location,
			kind: isFolder ? 'folder' : 'worktree',
			current: extUriBiasedIgnorePathCase.isEqual(folderUri, folder.uri),
		};
	}

	/** Reads the locations of the window's folder again, such as a worktree an agent created since. */
	refresh(): void {
		this._refresh.clear();
		const primary = this._movableFolder() && this._workspaceContextService.getWorkspace().uri;
		if (!primary) {
			this._update([]);
			return;
		}
		const source = new CancellationTokenSource();
		this._refresh.value = toDisposable(() => source.dispose(true));
		this._folderLocationService.getLocations(primary, source.token).then(locations => {
			if (!source.token.isCancellationRequested) {
				this._update(locations);
			}
		}, onUnexpectedError);
	}

	private _update(provided: readonly IFolderLocation[]): void {
		const workspace = this._workspaceContextService.getWorkspace();
		const folder = this._movableFolder();
		const atAlternate = !!folder && this._folderLocationService.isAtAlternateLocation(folder);
		const current = folder && atAlternate ? this._folderLocationService.getLocation(folder) : undefined;
		// One for each checkout, as the window names it: a location that is another form of the folder where it is, or of its
		// own location, such as its real path, is that folder
		const windowForms = [folder?.uri, workspace.uri].filter(isDefined);
		const canonical = provided
			.map(location => ({ ...location, uri: windowForms.find(form => this.isSameFolder(form, location.uri)) ?? location.uri }))
			.filter((location, index, all) => all.findIndex(other => extUriBiasedIgnorePathCase.isEqual(other.uri, location.uri)) === index);
		const locations = current && !canonical.some(location => extUriBiasedIgnorePathCase.isEqual(location.uri, current.uri))
			? [current, ...canonical]
			: canonical;
		const folders: URI[] = workspace.folders.map(windowFolder => windowFolder.uri);
		const add = (uri: URI) => {
			if (!folders.some(candidate => extUriBiasedIgnorePathCase.isEqual(candidate, uri))) {
				folders.push(uri);
			}
		};
		// The folder's own location while it is at another, then its other locations
		if (atAlternate && workspace.uri) {
			add(workspace.uri);
		}
		for (const location of locations) {
			add(location.uri);
		}
		this._locations.set(locations, undefined);
		this._folders.set(folders, undefined);
	}

	/**
	 * Whether `uri` is `folder`, however either is written: the forms of the window's folders include their real paths, such
	 * as `/private/tmp/x` of `/tmp/x` on macOS, as the agent host names them.
	 */
	isSameFolder(folder: URI, uri: URI): boolean {
		return this._forms(folder).some(form => extUriBiasedIgnorePathCase.isEqual(form, uri));
	}

	/** Whether `uri` is `folder` or inside it, however either is written ({@link isSameFolder}). */
	isInFolder(folder: URI, uri: URI): boolean {
		return this._forms(folder).some(form => extUriBiasedIgnorePathCase.isEqualOrParent(uri, form));
	}

	/** The folder the composers allow that `uri` is, as they name it, such as the window's folder of its real path; else `uri`. */
	toAllowedFolder(uri: URI): URI {
		return this._folders.get().find(folder => this.isSameFolder(folder, uri)) ?? uri;
	}

	private _forms(folder: URI): readonly URI[] {
		return this._worktreeLocations.getFolderForms(folder);
	}

	/** The window's folder, when it can move between its locations (see `IWorkspaceFolderLocationService.canSetLocation`). */
	private _movableFolder() {
		const folder = this._workspaceContextService.getWorkspace().folders[0];
		return folder && this._folderLocationService.canSetLocation(folder) ? folder : undefined;
	}
}

/**
 * While worktree support (`chat.editorWindow.enableWorktree`) and AI features are on, the editor window's new-session
 * composers, such as the chat part's and the Chat view's, also offer the locations of the window's folder, and follow the
 * folder as it moves. Neither needs nor creates the chat part.
 */
export class AgentHostWorktreeComposerFoldersContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.agentHostWorktreeComposerFolders';

	constructor(
		@IEditorWindowComposerFoldersService composerFoldersService: IEditorWindowComposerFoldersService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IAgentsModeService agentsModeService: IAgentsModeService,
	) {
		super();
		if (environmentService.isSessionsWindow) {
			return;
		}
		const settingEnabled = observeOnInAgentsMode(ChatConfiguration.EditorWindowEnableWorktree, configurationService, agentsModeService);
		const aiEnabled = observableContextKey<boolean>(ChatContextKeys.enabled.key, contextKeyService);
		const active = derived(reader => !!settingEnabled.read(reader) && !!aiEnabled.read(reader));
		this._register(autorun(reader => {
			if (!active.read(reader)) {
				return;
			}
			const folders = reader.store.add(instantiationService.createInstance(AgentHostWorktreeComposerFolders));
			reader.store.add(composerFoldersService.setComposerFolderOptions(() => {
				folders.refresh();
				return {
					allowedFolders: folders.folders,
					getFolderPresentation: folderUri => folders.getPresentation(folderUri),
					isSameFolder: (folder, uri) => folders.isSameFolder(folder, uri),
					isInFolder: (folder, uri) => folders.isInFolder(folder, uri),
				};
			}));
			// The composers aimed at where the folder was aim at where it is now, as they name it
			reader.store.add(folders.onDidMoveFolder(({ from, to }) => composerFoldersService.retargetComposerFolders(folders.toAllowedFolder(to), from)));
			folders.refresh();
		}));
	}
}

registerWorkbenchContribution2(AgentHostWorktreeComposerFoldersContribution.ID, AgentHostWorktreeComposerFoldersContribution, WorkbenchPhase.AfterRestored);

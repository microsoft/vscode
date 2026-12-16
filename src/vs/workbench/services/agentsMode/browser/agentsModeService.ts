/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Queue } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../base/common/map.js';
import { URI } from '../../../../base/common/uri.js';
import { IEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IAnyWorkspaceIdentifier, isSavedWorkspace, isSingleFolderWorkspaceIdentifier, isWorkspaceIdentifier, IWorkspace, toWorkspaceIdentifier, WorkbenchMode, WorkbenchState, WORKSPACE_EXTENSION } from '../../../../platform/workspace/common/workspace.js';
import { WorkspaceService } from '../../configuration/browser/configurationService.js';
import { AGENTS_MODE_WORKSPACE_SCHEME, IAgentsModeService, IAgentsModeWillChangeEvent, IAgentsModeWorkspace } from '../common/agentsMode.js';

/**
 * Tells whether all of `uris` are trusted; no `uris` asks for the trust of an empty window.
 */
export type AgentsModeTrustResolver = (uris: readonly URI[]) => Promise<boolean>;

/** A workspace the window shows, under the window's own workspace id. */
interface IShowTarget {
	readonly identifier: IAnyWorkspaceIdentifier;
	/** Where the single folder of a folder workspace is, when not at its own location. */
	readonly folderLocation?: URI;
	/** The resources whose trust is the trust of the workspace. */
	readonly trustUris: readonly URI[];
}

/** The window's own workspace, which it shows outside the mode. */
interface IWindowWorkspace extends IShowTarget {
	/** Its folders: the own location of a single folder. */
	readonly folders: readonly URI[];
}

/** A temporary workspace file this service wrote for several folders, and what it holds. */
interface ITransientWorkspace {
	readonly file: URI;
	readonly name: string | undefined;
	readonly content: string;
}

/**
 * Switches a local editor window into and out of Agents mode, and shows the workspaces of sessions in it while it is
 * in the mode. The window's {@link WorkspaceService} shows them in place under the window's own workspace id, so that
 * the window's storage, backups and state never move. The window's main creates it with the workspace service; windows
 * that can't switch get a `NullAgentsModeService` instead.
 */
export class AgentsModeService extends Disposable implements IAgentsModeService {

	declare readonly _serviceBrand: undefined;

	readonly isSupported = true;

	private readonly _onWillChange = this._register(new Emitter<IAgentsModeWillChangeEvent>());
	readonly onWillChange = this._onWillChange.event;

	private readonly _onDidChange = this._register(new Emitter<boolean>());
	readonly onDidChange = this._onDidChange.event;

	/** Entering and leaving the mode, and every show, run one at a time in order. */
	private readonly queue = this._register(new Queue<void>());

	private _isActive = false;
	get isActive(): boolean { return this._isActive; }

	/** The window's own workspace while it is in the mode, as it was when the window entered it. */
	private ownWorkspace: IWindowWorkspace | undefined;

	/** The window's own workspace while it shows the folder of a session outside the mode, see {@link showFolderInEditor}. */
	private editorOwnWorkspace: IWindowWorkspace | undefined;

	/** The window's own workspace as the window left the mode, for {@link reenter}. */
	private leftWorkspace: IWindowWorkspace | undefined;

	/** Counts the show requests: a show that a later one superseded is dropped. */
	private showRequest = 0;

	private trustResolver: AgentsModeTrustResolver | undefined;

	/** The temporary workspace files this service wrote and did not delete yet; the latest last. */
	private readonly transientWorkspaces: ResourceMap<ITransientWorkspace>;
	private transientWorkspaceCounter = 0;

	constructor(
		private readonly workspaceService: WorkspaceService,
		private readonly fileService: IFileService,
		private readonly uriIdentityService: IUriIdentityService,
		private readonly environmentService: IEnvironmentService,
		private readonly logService: ILogService,
	) {
		super();
		this.transientWorkspaces = new ResourceMap<ITransientWorkspace>(uri => uriIdentityService.extUri.getComparisonKey(uri));
		this._register(fileService.registerProvider(AGENTS_MODE_WORKSPACE_SCHEME, this._register(new InMemoryFileSystemProvider())));
	}

	/**
	 * Gives the service the trust of resources, which it applies to a workspace before it shows it, so that restricted
	 * settings never apply while the workspace is untrusted. Without it, every workspace is shown untrusted.
	 */
	setTrustResolver(resolver: AgentsModeTrustResolver): void {
		this.trustResolver = resolver;
	}

	get windowFolders(): readonly URI[] {
		if (this._isActive && this.ownWorkspace) {
			return this.ownWorkspace.folders;
		}
		return this.editorOwnWorkspace?.folders ?? this.getFolders(this.workspaceService.getWorkspace());
	}

	getWindowWorkspace(): IAnyWorkspaceIdentifier | undefined {
		return this._isActive ? this.ownWorkspace?.identifier : undefined;
	}

	setActive(active: boolean): Promise<void> {
		return this.queue.queue(() => active ? this.doEnter() : this.doLeave());
	}

	reenter(): Promise<void> {
		return this.queue.queue(async () => {
			const leftWorkspace = this.leftWorkspace;
			if (this._isActive || !leftWorkspace) {
				return;
			}
			// The window may have been initialized with the workspace it then did not enter
			try {
				await this.showTarget(leftWorkspace, () => false);
			} catch (error) {
				onUnexpectedError(error);
			}
			await this.doEnter();
		});
	}

	async showWorkspace(workspace: IAgentsModeWorkspace, isCurrent: () => boolean): Promise<boolean> {
		const request = ++this.showRequest;
		const isStale = () => request !== this.showRequest || !this._isActive || !isCurrent();
		let shown = false;
		await this.queue.queue(async () => {
			if (!isStale()) {
				shown = await this.doShowWorkspace(workspace, isStale);
			}
		});
		return shown;
	}

	showFolderInEditor(folder: URI): Promise<boolean> {
		let shown = false;
		return this.queue.queue(async () => {
			if (this._isActive) {
				return;
			}
			const ownWorkspace = this.editorOwnWorkspace ?? this.captureWindowWorkspace();
			if (ownWorkspace.folders.length === 1 && this.uriIdentityService.extUri.isEqual(ownWorkspace.folders[0], folder)) {
				shown = await this.showTarget(ownWorkspace, () => false);
				if (shown) {
					this.editorOwnWorkspace = undefined;
				}
				return;
			}
			shown = await this.showTarget({ identifier: { id: this.workspaceService.getWorkspace().id, uri: folder }, folderLocation: folder, trustUris: [folder] }, () => false);
			if (shown) {
				this.editorOwnWorkspace = ownWorkspace;
			}
		}).then(() => shown);
	}

	getShownWorkspace(): IAgentsModeWorkspace | undefined {
		const workspace = this.workspaceService.getWorkspace();
		const folders = workspace.folders.map(folder => ({ uri: folder.uri, name: folder.name }));
		if (!folders.length) {
			return undefined;
		}
		if (workspace.configuration) {
			const transient = this.transientWorkspaces.get(workspace.configuration);
			return transient ? { folders, name: transient.name } : { folders, workspaceFile: workspace.configuration };
		}
		return { folders: [{ ...folders[0], root: workspace.uri }] };
	}

	private async doEnter(): Promise<void> {
		if (this._isActive) {
			return;
		}
		// A window showing the folder of a session outside the mode still enters with its own workspace
		this.ownWorkspace = this.editorOwnWorkspace ?? this.captureWindowWorkspace();
		this.editorOwnWorkspace = undefined;
		this.leftWorkspace = undefined;
		this._onWillChange.fire({ active: true });
		this._isActive = true;
		await this.workspaceService.setWorkbenchMode(WorkbenchMode.Agents);
		this._onDidChange.fire(true);
	}

	private async doLeave(): Promise<void> {
		const ownWorkspace = this.ownWorkspace;
		if (!this._isActive || !ownWorkspace) {
			return;
		}
		this._onWillChange.fire({ active: false });
		this._isActive = false;
		try {
			await this.showTarget(ownWorkspace, () => false);
		} catch (error) {
			onUnexpectedError(error);
		}
		await this.workspaceService.setWorkbenchMode(WorkbenchMode.Editor);
		this.ownWorkspace = undefined;
		this.leftWorkspace = ownWorkspace;
		await this.deleteUnshownTransientWorkspaces();
		this._onDidChange.fire(false);
	}

	private captureWindowWorkspace(): IWindowWorkspace {
		const workspace = this.workspaceService.getWorkspace();
		const identifier = toWorkspaceIdentifier(workspace);
		const folder = workspace.folders[0];
		const folderLocation = isSingleFolderWorkspaceIdentifier(identifier) && folder && !this.uriIdentityService.extUri.isEqual(folder.uri, identifier.uri) ? folder.uri : undefined;
		return { identifier, folderLocation, trustUris: this.getTrustUris(workspace.folders.map(folder => folder.uri), workspace.configuration ?? undefined), folders: this.getFolders(workspace) };
	}

	private getFolders(workspace: IWorkspace): readonly URI[] {
		if (this.workspaceService.getWorkbenchState() === WorkbenchState.FOLDER && workspace.uri) {
			return [workspace.uri];
		}
		return workspace.folders.map(folder => folder.uri);
	}

	/** The resources whose trust is the trust of a workspace of `folders` and the workspace file `configuration`, as workspace trust decides it. */
	private getTrustUris(folders: readonly URI[], configuration: URI | undefined): readonly URI[] {
		return configuration && isSavedWorkspace(configuration, this.environmentService) ? [...folders, configuration] : folders;
	}

	private async doShowWorkspace(workspace: IAgentsModeWorkspace, isStale: () => boolean): Promise<boolean> {
		try {
			return await this.doShowWorkspaceTarget(workspace, isStale);
		} finally {
			await this.deleteUnshownTransientWorkspaces();
		}
	}

	private async doShowWorkspaceTarget(workspace: IAgentsModeWorkspace, isStale: () => boolean): Promise<boolean> {
		const id = this.workspaceService.getWorkspace().id;
		const folders = workspace.folders;
		if (workspace.workspaceFile) {
			try {
				return await this.showTarget({ identifier: { id, configPath: workspace.workspaceFile }, trustUris: this.getTrustUris(folders.map(folder => folder.uri), workspace.workspaceFile) }, isStale);
			} catch (error) {
				// Such as a workspace file whose settings are cached: its folders show without it
				this.logService.warn(`[AgentsMode] could not show the workspace ${workspace.workspaceFile.toString()}, showing its folders instead`, error);
			}
		}
		if (folders.length === 0) {
			return this.showTarget({ identifier: { id }, trustUris: [] }, isStale);
		}
		if (folders.length === 1) {
			const folder = folders[0];
			return this.showTarget({ identifier: { id, uri: folder.root ?? folder.uri }, folderLocation: folder.uri, trustUris: [folder.uri] }, isStale);
		}
		const configPath = await this.writeTransientWorkspace(workspace);
		if (isStale()) {
			return false;
		}
		return this.showTarget({ identifier: { id, configPath }, trustUris: folders.map(folder => folder.uri) }, isStale);
	}

	/**
	 * Shows `target` unless the window shows it already, in its trust. A single folder of the folder the window shows
	 * only moves to its location. Resolves to whether the window shows `target`.
	 */
	private async showTarget(target: IShowTarget, isStale: () => boolean): Promise<boolean> {
		const extUri = this.uriIdentityService.extUri;
		const workspace = this.workspaceService.getWorkspace();
		const state = this.workspaceService.getWorkbenchState();
		const identifier = target.identifier;
		if (isWorkspaceIdentifier(identifier) ? extUri.isEqual(workspace.configuration ?? undefined, identifier.configPath) : !isSingleFolderWorkspaceIdentifier(identifier) && state === WorkbenchState.EMPTY) {
			return true;
		}

		const trusted = await this.resolveTrust(target.trustUris);
		if (isStale()) {
			return false;
		}

		if (isSingleFolderWorkspaceIdentifier(identifier) && state === WorkbenchState.FOLDER && extUri.isEqual(workspace.uri, identifier.uri)) {
			return this.workspaceService.setFolderLocation(target.folderLocation ?? identifier.uri, { trusted, isCurrent: () => !isStale() });
		}

		this.logService.trace(`[AgentsMode] showing ${isWorkspaceIdentifier(identifier) ? identifier.configPath.toString() : isSingleFolderWorkspaceIdentifier(identifier) ? `${identifier.uri.toString()} at ${(target.folderLocation ?? identifier.uri).toString()}` : 'no folders'}`);
		// Restricted settings never apply while untrusted: an untrusted workspace is distrusted before it loads, and a
		// trusted one is trusted only once it shows, so that the workspace shown before never gets its trust
		if (!trusted) {
			this.workspaceService.updateWorkspaceTrust(false);
		}
		await this.workspaceService.showWorkspace(identifier, target.folderLocation);
		// The user may have trusted the folders when showing them prompted for it. The window can stay trusted all along,
		// so no change of the window's trust brings the settings their trust: apply the folders' trust as it is now
		this.workspaceService.updateWorkspaceTrust(trusted || await this.resolveTrust(target.trustUris));
		return true;
	}

	private async resolveTrust(uris: readonly URI[]): Promise<boolean> {
		if (!this.trustResolver) {
			return false;
		}
		try {
			return await this.trustResolver(uris);
		} catch (error) {
			onUnexpectedError(error);
			return false;
		}
	}

	/**
	 * Writes a temporary workspace file of the folders of `workspace`, named after it, so that the window is labeled
	 * by that name. A workspace of the same folders and name as the latest file keeps that file.
	 */
	private async writeTransientWorkspace(workspace: IAgentsModeWorkspace): Promise<URI> {
		const content = JSON.stringify({ folders: workspace.folders.map(folder => ({ uri: folder.uri.toString(), name: folder.name })), transient: true }, undefined, '\t');
		const latest = [...this.transientWorkspaces.values()].at(-1);
		if (latest && latest.content === content && latest.name === workspace.name) {
			return latest.file;
		}
		// Each file is new, so that the workspace file the window shows never changes under it
		const file = URI.from({ scheme: AGENTS_MODE_WORKSPACE_SCHEME, path: `/${++this.transientWorkspaceCounter}/${toFileName(workspace.name)}.${WORKSPACE_EXTENSION}` });
		await this.fileService.writeFile(file, VSBuffer.fromString(content));
		this.transientWorkspaces.set(file, { file, name: workspace.name, content });
		return file;
	}

	/** Deletes the temporary workspace files the window does not show. */
	private async deleteUnshownTransientWorkspaces(): Promise<void> {
		const shown = this.workspaceService.getWorkspace().configuration ?? undefined;
		for (const { file } of [...this.transientWorkspaces.values()]) {
			if (this.uriIdentityService.extUri.isEqual(file, shown)) {
				continue;
			}
			this.transientWorkspaces.delete(file);
			try {
				await this.fileService.del(this.uriIdentityService.extUri.dirname(file), { recursive: true });
			} catch (error) {
				this.logService.trace(`[AgentsMode] could not delete ${file.toString()}`, error);
			}
		}
	}
}

/** `name` as a file name, which names a workspace by it. */
function toFileName(name: string | undefined): string {
	const fileName = Array.from(name ?? '', char => char.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(char) ? '_' : char).join('').trim().slice(0, 100);
	return fileName || 'workspace';
}

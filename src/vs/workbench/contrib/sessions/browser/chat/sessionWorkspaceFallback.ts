/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { IReader } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { ISession, ISessionWorkspace } from '../../../../services/sessions/common/session.js';
import { isAgentHostProvider } from '../../common/agentHostSessionsProvider.js';
import { ISessionsProvider } from '../../common/sessionsProvider.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { ISessionsRecentWorkspacesService, isWorktreeWorkspaceUri } from '../sessionsRecentWorkspacesService.js';

const MAX_RECENT_SESSIONS = 15;

export function isWorkspacePickerProviderVisible(provider: ISessionsProvider | undefined, reader?: IReader): boolean {
	return provider?.supportsWorkspaceSelection !== false
		&& (!provider || !isAgentHostProvider(provider) || provider.isVisibleInEnvironmentPicker?.read(reader) !== false);
}

export function getWorkspacePickerRecents(recents: ISessionsRecentWorkspacesService, includeOlder: boolean, isVisible: (id: string) => boolean): IResolvedFolderWorkspace[] {
	return (includeOlder ? recents.getWorkspaceCatalog(true) : recents.getRecentWorkspaces(true, true))
		.filter(entry => isVisible(entry.providerId));
}

/** A workspace resolved by the provider that can create a session for it. */
export interface IResolvedFolderWorkspace {
	readonly providerId: string;
	readonly workspace: ISessionWorkspace;
	readonly isSessionWorkspace?: boolean;
}

/** Callbacks that keep provider-specific picker policy outside the fallback. */
export interface ISessionWorkspaceFallbackOptions {
	readonly canUseProvider: (providerId: string, reader?: IReader) => boolean;
	readonly isProviderUnavailable: (providerId: string) => boolean;
	readonly resolveWorkspace: (folderUri: URI, preferredProviderId: string) => IResolvedFolderWorkspace | undefined;
}

interface ISessionWorkspaceCandidate {
	readonly folderUri: URI;
	readonly providerId: string;
	readonly workspace: ISessionWorkspace;
	readonly count: number;
	readonly firstIndex: number;
}

/** Finds an existing workspace from the most recently updated provider sessions. */
export class SessionWorkspaceFallback extends Disposable {

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	private readonly _providerListeners = this._register(new DisposableStore());

	constructor(
		private readonly options: ISessionWorkspaceFallbackOptions,
		@ISessionsProvidersService private readonly sessionsProvidersService: ISessionsProvidersService,
		@IFileService private readonly fileService: IFileService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@ISessionsRecentWorkspacesService private readonly recentWorkspacesService: ISessionsRecentWorkspacesService,
	) {
		super();
		this.refreshProviders();
	}

	refreshProviders(): void {
		this._providerListeners.clear();
		for (const provider of this.sessionsProvidersService.getProviders()) {
			if (this.options.canUseProvider(provider.id)) {
				this._providerListeners.add(provider.onDidChangeSessions(() => this._onDidChange.fire()));
			}
		}
	}

	private _getSessions(reader?: IReader): ISession[] {
		return this.sessionsProvidersService.getProviders()
			.filter(provider => this.options.canUseProvider(provider.id, reader))
			.flatMap(provider => provider.getSessions())
			.filter(session => !session.isArchived.get() && !session.isExternal?.get() && !session.isQuickChat?.get() && !session.worktreePending?.get())
			.sort((a, b) => b.updatedAt.get().getTime() - a.updatedAt.get().getTime());
	}

	/** Returns undismissed workspaces known from non-archived, non-external provider sessions. */
	getWorkspaces(reader?: IReader): IResolvedFolderWorkspace[] {
		const workspaces = new Map<string, IResolvedFolderWorkspace>();
		for (const session of this._getSessions(reader)) {
			const workspace = session.workspace.get();
			if (!workspace) {
				continue;
			}
			const folder = workspace.folders[0];
			const catalogResolved = folder?.gitRepository && (folder.gitRepository.workTreeUri || isWorktreeWorkspaceUri(folder.root))
				? this.options.resolveWorkspace(folder.gitRepository.uri, session.providerId)
				: { providerId: session.providerId, workspace };
			if (!catalogResolved) {
				continue;
			}
			const catalogWorkspace = catalogResolved.workspace;
			const folderUri = catalogWorkspace.folders[0]?.root ?? catalogWorkspace.uri;
			if (this.recentWorkspacesService.isWorkspaceDismissed(folderUri)) {
				continue;
			}
			const key = this.uriIdentityService.extUri.getComparisonKey(folderUri);
			if (!workspaces.has(key)) {
				workspaces.set(key, {
					providerId: catalogResolved.providerId,
					workspace: catalogWorkspace,
					isSessionWorkspace: true,
				});
			}
		}
		return [...workspaces.values()];
	}

	/** Returns the highest-ranked existing workspace among recent sessions. */
	async findWorkspace(): Promise<IResolvedFolderWorkspace | undefined> {
		const sessions = this._getSessions().slice(0, MAX_RECENT_SESSIONS);
		const candidates = this._rankCandidates(sessions);

		for (const candidate of candidates) {
			const resolved = this.options.resolveWorkspace(candidate.folderUri, candidate.providerId);
			if (!resolved
				|| !this.options.canUseProvider(resolved.providerId)
				|| this.options.isProviderUnavailable(resolved.providerId)
				|| !this.fileService.hasProvider(candidate.folderUri)) {
				continue;
			}
			if (await this.fileService.exists(candidate.folderUri)) {
				return resolved;
			}
		}
		return undefined;
	}

	private _rankCandidates(sessions: readonly ISession[]): ISessionWorkspaceCandidate[] {
		const candidates = new Map<string, ISessionWorkspaceCandidate>();
		for (let index = 0; index < sessions.length; index++) {
			const session = sessions[index];
			const workspace = session.workspace.get();
			const folderUri = this._getWorkspaceFolder(session);
			if (!workspace || !folderUri) {
				continue;
			}
			const key = this.uriIdentityService.extUri.getComparisonKey(folderUri);
			const candidate = candidates.get(key);
			candidates.set(key, candidate
				? { ...candidate, count: candidate.count + 1 }
				: { folderUri, providerId: session.providerId, workspace, count: 1, firstIndex: index });
		}
		return [...candidates.values()].sort((a, b) => b.count - a.count || a.firstIndex - b.firstIndex);
	}

	private _getWorkspaceFolder(session: ISession): URI | undefined {
		const folder = session.workspace.get()?.folders[0];
		if (folder?.gitRepository?.workTreeUri) {
			return undefined;
		}
		const folderUri = folder?.root;
		return folderUri && !isWorktreeWorkspaceUri(folderUri) && !this.recentWorkspacesService.isWorkspaceDismissed(folderUri) ? folderUri : undefined;
	}
}

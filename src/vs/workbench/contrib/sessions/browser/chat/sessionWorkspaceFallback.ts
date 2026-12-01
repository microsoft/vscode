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

/** A workspace resolved by the provider that can create a session for it. */
export interface IResolvedFolderWorkspace {
	readonly providerId: string;
	readonly workspace: ISessionWorkspace;
	readonly isSessionWorkspace?: boolean;
}

/** Callbacks that keep provider-specific picker policy outside the fallback. */
export interface ISessionWorkspaceFallbackOptions {
	readonly canUseProvider: (providerId: string) => boolean;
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

function getEligibleSessions(providers: readonly ISessionsProvider[]): ISession[] {
	return providers.flatMap(provider => provider.getSessions())
		.filter(session => !session.isArchived.get() && !session.isExternal?.get() && !session.isQuickChat?.get() && !session.worktreePending?.get())
		.sort((a, b) => b.updatedAt.get().getTime() - a.updatedAt.get().getTime());
}

/** Read-only workspace choices shared by New Session and repository selection. */
export class SessionWorkspacePickerHistory {
	constructor(
		@ISessionsProvidersService private readonly sessionsProvidersService: ISessionsProvidersService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@ISessionsRecentWorkspacesService private readonly recentWorkspacesService: ISessionsRecentWorkspacesService,
	) { }

	isProviderVisible(providerId: string, reader?: IReader): boolean {
		const provider = this.sessionsProvidersService.getProvider(providerId);
		return provider?.supportsWorkspaceSelection !== false
			&& (!provider || !isAgentHostProvider(provider) || provider.isVisibleInEnvironmentPicker?.read(reader) !== false);
	}

	resolveFolder(folderUri: URI, preferredProviderId?: string): IResolvedFolderWorkspace | undefined {
		if (preferredProviderId) {
			const workspace = this.sessionsProvidersService.getProvider(preferredProviderId)?.resolveWorkspace(folderUri);
			if (workspace) {
				return { providerId: preferredProviderId, workspace };
			}
		}
		for (const provider of this.sessionsProvidersService.getProviders()) {
			const workspace = provider.resolveWorkspace(folderUri);
			if (workspace) {
				return { providerId: provider.id, workspace };
			}
		}
		return undefined;
	}

	getWorkspaces(includeOlder: boolean, reader?: IReader, options?: { readonly restoreFromSessions?: boolean; readonly sessionWorkspaceProviderFilter?: (id: string) => boolean }): IResolvedFolderWorkspace[] {
		const workspaces: IResolvedFolderWorkspace[] = (includeOlder
			? this.recentWorkspacesService.getWorkspaceCatalog(true)
			: this.recentWorkspacesService.getRecentWorkspaces(true, true))
			.filter(entry => this.isProviderVisible(entry.providerId, reader));
		if (options?.restoreFromSessions === false) {
			return workspaces;
		}
		const seen = new Set(workspaces.map(({ workspace }) => this.uriIdentityService.extUri.getComparisonKey(workspace.folders[0]?.root ?? workspace.uri)));
		const providers = this.sessionsProvidersService.getProviders().filter(provider => this.isProviderVisible(provider.id, reader) && (options?.sessionWorkspaceProviderFilter?.(provider.id) ?? true));
		for (const session of getEligibleSessions(providers)) {
			const workspace = session.workspace.get();
			if (!workspace) {
				continue;
			}
			const folder = workspace.folders[0];
			const catalogResolved = folder?.gitRepository && (folder.gitRepository.workTreeUri || isWorktreeWorkspaceUri(folder.root))
				? this.resolveFolder(folder.gitRepository.uri, session.providerId)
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
			if (!seen.has(key)) {
				seen.add(key);
				workspaces.push({ ...catalogResolved, isSessionWorkspace: true });
			}
		}
		return workspaces;
	}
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

	/** Returns the highest-ranked existing workspace among recent sessions. */
	async findWorkspace(): Promise<IResolvedFolderWorkspace | undefined> {
		const providers = this.sessionsProvidersService.getProviders().filter(provider => this.options.canUseProvider(provider.id));
		const sessions = getEligibleSessions(providers).slice(0, MAX_RECENT_SESSIONS);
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

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { distinct } from '../../../../../../base/common/arrays.js';
import { constObservable } from '../../../../../../base/common/observable.js';
import { basename, extUriBiasedIgnorePathCase, IExtUri } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { WORKSPACE_SUFFIX } from '../../../../../../platform/workspace/common/workspace.js';
import { readChangesetFolderFailures } from '../../../../../../platform/agentHost/common/meta/agentChangesetFolderFailuresMeta.js';
import { readSessionNonRepositoryFolders } from '../../../../../../platform/agentHost/common/meta/agentSessionNonRepositoryFoldersMeta.js';
import { readSessionRepositories } from '../../../../../../platform/agentHost/common/meta/agentSessionRepositoriesMeta.js';
import { readFolderScopeGitState, readSessionGitData, readSessionMultiRootMetadata, readWorkingDirectoryKey, readWorkingDirectoryScopeId, withSessionMultiRootMetadata, type ISessionGitState, type SessionMeta } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { ISessionChangesetFolderFailure, ISessionFolder, ISessionGitRepository, ISessionRepository, ISessionWorkspace, ISessionWorkspaceConfig, SessionRepositoryKind } from '../../../../../services/sessions/common/session.js';
import { withFolderGitState } from '../../../common/agentHostSessionWorkspace.js';
import { getRequestedSessionFolders, isDefaultFolderIndex } from '../../../common/sessionFolders.js';

/** Maps a URI between the client's and the host's URI space, with the owning connection's mapper. */
export type AgentHostUriSpaceMapper = (uri: URI) => URI;

/**
 * Client to host: the URI string the host records for a client URI in protocol actions, state and `_meta`. Without
 * a mapper, the two URI spaces are the same.
 */
export function toHostUriString(uri: URI, toHost: AgentHostUriSpaceMapper | undefined): string {
	return (toHost?.(uri) ?? uri).toString();
}

/** Host to client: the client URI of a URI string the host records in protocol state or `_meta`. */
export function toClientUri(hostUri: string, toClient: AgentHostUriSpaceMapper | undefined): URI {
	const uri = URI.parse(hostUri);
	return toClient?.(uri) ?? uri;
}

/**
 * The workspace configuration a session records in its `multiRoot` metadata, in the client's URI space. The metadata
 * records only the workspace file: the workspace is named after it and takes the session's current folders. Its own
 * name and folders are in the file, which the workspaces service reads.
 *
 * @param toClient Maps a host URI into the client's URI space.
 * @param sessionFolders The session's folders, in the client's URI space.
 */
export function readSessionWorkspaceConfig(meta: SessionMeta | undefined, toClient: AgentHostUriSpaceMapper | undefined, sessionFolders: readonly URI[]): ISessionWorkspaceConfig | undefined {
	const multiRoot = readSessionMultiRootMetadata(meta);
	if (!multiRoot) {
		return undefined;
	}
	const uri = toClientUri(multiRoot.workspaceFile, toClient);
	if (!sessionFolders.length) {
		return undefined;
	}
	const fileName = basename(uri);
	const name = fileName.endsWith(WORKSPACE_SUFFIX) ? fileName.slice(0, -WORKSPACE_SUFFIX.length) : fileName;
	return { uri, name, folders: [...sessionFolders] };
}

/**
 * Returns `meta` with the session's workspace configuration recorded as its `multiRoot` metadata: its workspace file, in
 * the host's URI space.
 *
 * @param toHost Maps a client URI into the host's URI space.
 */
export function withSessionWorkspaceConfig(meta: Record<string, unknown> | undefined, config: ISessionWorkspaceConfig, toHost: AgentHostUriSpaceMapper): Record<string, unknown> | undefined {
	return withSessionMultiRootMetadata(meta, {
		workspaceFile: toHostUriString(config.uri, toHost),
	});
}

/**
 * The folders a session is created in, each once: those requested (see {@link getRequestedSessionFolders}), of which
 * `folders` and the workspace configuration's count only when they start with the default folder.
 */
export function getSessionWorkingDirectories(defaultFolder: URI, workspaceConfig: ISessionWorkspaceConfig | undefined, folders: readonly URI[] | undefined): readonly URI[] {
	const startingWithDefaultFolder = (candidate: readonly URI[] | undefined) => candidate?.length && extUriBiasedIgnorePathCase.isEqual(candidate[0], defaultFolder) ? candidate : undefined;
	const requested = getRequestedSessionFolders(defaultFolder, startingWithDefaultFolder(folders), startingWithDefaultFolder(workspaceConfig?.folders));
	return distinct(requested, folder => extUriBiasedIgnorePathCase.getComparisonKey(folder));
}

/**
 * Whether the host records the folders of a session on their own: the Git state of a folder's scope, the repositories
 * found in its folders, or the folders in no repository. Such a host serves the scope of each.
 */
export function recordsSessionFolderScopes(meta: SessionMeta | undefined): boolean {
	return readSessionGitData(meta).size > 0 || readSessionRepositories(meta) !== undefined || readSessionNonRepositoryFolders(meta).length > 0;
}

/**
 * The scope, in the client's URI space, of the repository at `repositoryRoot` when it is one of the repositories of a
 * session of several folders or repositories; else `undefined`. A session of one folder and one repository has no
 * scope of its own for it: its changes are its chats'. The scope of a folder's own repository is the folder, which can
 * be below the repository's root; that of a repository found in a folder is its root.
 */
export function getRepositoryScope(workspace: ISessionWorkspace | undefined, repositoryRoot: URI, extUri: IExtUri): URI | undefined {
	// Without repository records, which a host has only for repositories found in folders, each folder is its own repository
	const scopes = workspace?.repositories?.map(repository => ({ root: repository.root, scope: repository.kind === SessionRepositoryKind.Nested ? repository.root : repository.folder }))
		?? workspace?.folders.map(folder => ({ root: folder.workingDirectory, scope: folder.workingDirectory }))
		?? [];
	// As the Changes list them: a session of several folders, also with one in no repository, or of several repositories
	const isSeveral = scopes.length > 1 || (workspace?.folders.length ?? 0) > 1;
	return isSeveral ? scopes.find(candidate => extUri.isEqual(candidate.root, repositoryRoot))?.scope : undefined;
}

/**
 * Adds what the host reports about the folders of a session to its workspace: each folder other than the first gets its
 * own Git state, or is marked as not being a repository, and the workspace lists the repositories found in its folders,
 * also those nested in a session's only folder. A folder the host has not read yet keeps what the workspace had; the
 * workspace lists no repositories once the host no longer records them.
 *
 * @param toHost Maps a client URI into the host's URI space, for the host's records keyed by working directory.
 * @param toClient Maps a host URI into the client's URI space.
 * @param extUri Compares repository roots in the client's URI space, as their file system compares paths.
 */
export function withSessionFolderState(workspace: ISessionWorkspace | undefined, meta: SessionMeta | undefined, toHost: AgentHostUriSpaceMapper | undefined, toClient: AgentHostUriSpaceMapper | undefined, extUri: IExtUri): ISessionWorkspace | undefined {
	if (!workspace) {
		return workspace;
	}
	const hostDirectory = (folder: URI) => toHostUriString(folder, toHost);
	const folderKey = (folder: URI) => readWorkingDirectoryKey(meta, hostDirectory(folder));
	const nonRepositoryFolders = new Set(readSessionNonRepositoryFolders(meta));
	const folders = workspace.folders.map((folder, index): ISessionFolder => {
		if (isDefaultFolderIndex(index)) {
			return folder;
		}
		const gitState = readFolderScopeGitState(meta, readWorkingDirectoryScopeId(meta, [hostDirectory(folder.workingDirectory)]));
		if (gitState) {
			return withFolderGitState(folder, gitState);
		}
		if (nonRepositoryFolders.has(folderKey(folder.workingDirectory))) {
			return { ...folder, gitRepository: { uri: folder.root, workTreeUri: undefined, baseBranchName: undefined, isRepository: constObservable(false), gitHubInfo: constObservable(undefined) } };
		}
		return folder;
	});
	const repositories = readFolderRepositories(folders, meta, folderKey, toClient, extUri, root => readFolderScopeGitState(meta, readWorkingDirectoryScopeId(meta, [hostDirectory(root)])));
	if (!repositories && !workspace.repositories && folders.every((folder, index) => folder === workspace.folders[index])) {
		return workspace;
	}
	const { repositories: _previousRepositories, ...rest } = workspace;
	return { ...rest, folders, ...(repositories ? { repositories } : {}) };
}

/** The repositories the host found for each folder, in folder order; `undefined` when it has not said. */
function readFolderRepositories(folders: readonly ISessionFolder[], meta: SessionMeta | undefined, folderKey: (folder: URI) => string, toClient: AgentHostUriSpaceMapper | undefined, extUri: IExtUri, rootGitState: (root: URI) => ISessionGitState | undefined): ISessionRepository[] | undefined {
	const repositories = readSessionRepositories(meta);
	if (!repositories) {
		return undefined;
	}
	const result: ISessionRepository[] = [];
	const roots = new Set<string>();
	for (const folder of folders) {
		for (const entry of repositories[folderKey(folder.workingDirectory)] ?? []) {
			const root = toClientUri(entry.root, toClient);
			// Two folders in one repository share it: list it once, under the first
			const rootKey = extUri.getComparisonKey(root);
			if (roots.has(rootKey)) {
				continue;
			}
			roots.add(rootKey);
			const kind = entry.kind === 'nested' ? SessionRepositoryKind.Nested : SessionRepositoryKind.Folder;
			// A folder's own repository has the folder's Git state (the session's, for its first folder); any other, its root's
			const gitRepository = kind === SessionRepositoryKind.Folder ? folder.gitRepository : toRepositoryGitState(root, rootGitState(root));
			result.push({ root, folder: folder.workingDirectory, kind, ...(gitRepository ? { gitRepository } : {}) });
		}
	}
	return result;

	function toRepositoryGitState(root: URI, gitState: ISessionGitState | undefined): ISessionGitRepository | undefined {
		return gitState ? withFolderGitState({ root, workingDirectory: root, name: basename(root), description: undefined }, gitState).gitRepository : undefined;
	}
}

/**
 * The folders a changeset could not compute the changes of, which the host records in the session's metadata by
 * changeset URI, in the client's URI space.
 */
export function readSessionChangesetFolderFailures(meta: SessionMeta | undefined, changeset: string, toClient: AgentHostUriSpaceMapper): readonly ISessionChangesetFolderFailure[] {
	return (readChangesetFolderFailures(meta)[changeset] ?? []).map(failure => ({
		workingDirectory: toClientUri(failure.folder, toClient),
		message: failure.message,
		...(failure.detail !== undefined ? { detail: failure.detail } : {}),
	}));
}

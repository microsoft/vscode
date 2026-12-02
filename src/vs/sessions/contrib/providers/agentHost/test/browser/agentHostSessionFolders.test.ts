/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { isLinux } from '../../../../../../base/common/platform.js';
import { extUri, extUriBiasedIgnorePathCase } from '../../../../../../base/common/resources.js';
import { getWorkingDirectoryKey, getWorkingDirectoryScopeId } from '../../../../../../platform/agentHost/common/agentHostWorkingDirectories.js';
import { withChangesetFolderFailures } from '../../../../../../platform/agentHost/common/meta/agentChangesetFolderFailuresMeta.js';
import { withSessionNonRepositoryFolders } from '../../../../../../platform/agentHost/common/meta/agentSessionNonRepositoryFoldersMeta.js';
import { withSessionRepositories } from '../../../../../../platform/agentHost/common/meta/agentSessionRepositoriesMeta.js';
import { readSessionMultiRootMetadata, withFolderScopeGitState, type SessionMeta } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { agentHostConnectionKinds } from '../../../../../../platform/agentHost/test/common/testAgentHostResourceUriMappers.js';
import { ISessionFolder, ISessionWorkspace } from '../../../../../../workbench/services/sessions/common/session.js';
import { getSessionWorkingDirectories, readSessionChangesetFolderFailures, readSessionWorkspaceConfig, withSessionFolderState, withSessionWorkspaceConfig } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/agentHostSessionFolders.js';

suite('agentHostSessionFolders', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const api = URI.file('/work/api');
	const web = URI.file('/work/web');
	const docs = URI.file('/work/docs');

	function folder(uri: URI): ISessionFolder {
		return { root: uri, workingDirectory: uri, name: uri.path, description: undefined };
	}

	function workspace(folders: readonly URI[]): ISessionWorkspace {
		return { uri: folders[0], label: 'api', icon: Codicon.folder, folders: folders.map(folder), requiresWorkspaceTrust: true, isVirtualWorkspace: false };
	}

	test('getSessionWorkingDirectories starts with the default folder', () => {
		const config = { uri: URI.file('/work/project.code-workspace'), name: 'project', folders: [api, web] };
		assert.deepStrictEqual({
			folders: getSessionWorkingDirectories(api, config, [api, docs, docs]).map(String),
			config: getSessionWorkingDirectories(api, config, undefined).map(String),
			// Neither starts with the default folder
			mismatch: getSessionWorkingDirectories(docs, config, [api]).map(String),
		}, {
			folders: [api, docs].map(String),
			config: [api, web].map(String),
			mismatch: [docs].map(String),
		});
	});

	test('matches Windows paths across drive-letter case and encoding as the platform compares paths', () => {
		// A drive letter's case and encoding never matter; the case of the rest of a path does on Linux
		const ignoresCase = !isLinux;
		const encoded = URI.parse('file:///c%3A/work/api');
		const upper = URI.parse('file:///C:/work/api');
		const winWeb = URI.parse('file:///c%3A/work/web');
		const hostWeb = 'file:///C:/work/web';
		let meta: SessionMeta | undefined = withFolderScopeGitState(undefined, getWorkingDirectoryScopeId([hostWeb]), { branchName: 'feature/web' }, [hostWeb]);
		meta = withSessionRepositories(meta, {
			[getWorkingDirectoryKey(hostWeb)]: [{ root: hostWeb, kind: 'folder' }, { root: 'file:///c%3A/work/WEB', kind: 'folder' }],
		});
		const result = withSessionFolderState(workspace([encoded, winWeb]), meta, uri => uri, uri => uri, extUriBiasedIgnorePathCase);
		const config = { uri: URI.parse('file:///c%3A/work/project.code-workspace'), name: 'project', folders: [upper, winWeb] };
		assert.deepStrictEqual({
			folders: getSessionWorkingDirectories(encoded, undefined, [encoded, upper, winWeb]).length,
			// The configuration's first folder differs from the default folder only in its drive letter
			configFolders: getSessionWorkingDirectories(encoded, config, undefined).length,
			webBranch: result?.folders[1].gitRepository?.branchName,
			repositories: result?.repositories?.length,
		}, {
			folders: 2,
			configFolders: 2,
			webBranch: 'feature/web',
			// The same root with its path in another case is listed once, except on Linux
			repositories: ignoresCase ? 1 : 2,
		});
	});

	for (const kind of agentHostConnectionKinds) {
		suite(kind.name, () => {
			const toHost = (uri: URI) => kind.resourceUris.toAgentHost(uri);
			const toClient = (uri: URI) => kind.resourceUris.fromAgentHost(uri);
			const clientApi = kind.toClient(api);
			const clientWeb = kind.toClient(web);
			const clientDocs = kind.toClient(docs);
			const hostKey = (uri: URI) => getWorkingDirectoryKey(uri.toString());

			test('records the workspace file, in the host URI space, with the name and description for the agent, and reads it named after the file with the session\'s folders', () => {
				const config = { uri: kind.toClient(URI.file('/work/project.code-workspace')), name: 'Project', folders: [clientApi, clientWeb] };
				const meta = withSessionWorkspaceConfig({ other: true }, config, toHost);
				const read = readSessionWorkspaceConfig(meta, toClient, [clientApi, clientDocs]);
				assert.deepStrictEqual({
					recorded: readSessionMultiRootMetadata(meta),
					recordedWithDescription: readSessionMultiRootMetadata(withSessionWorkspaceConfig(undefined, { ...config, description: 'api serves web.' }, toHost)),
					read: { uri: read?.uri.toString(), name: read?.name, folders: read?.folders.map(String) },
					// No folders: no workspace configuration to show
					withoutFolders: readSessionWorkspaceConfig(meta, toClient, []),
				}, {
					recorded: { workspaceFile: URI.file('/work/project.code-workspace').toString(), name: 'Project' },
					recordedWithDescription: { workspaceFile: URI.file('/work/project.code-workspace').toString(), name: 'Project', description: 'api serves web.' },
					read: { uri: config.uri.toString(), name: 'project', folders: [clientApi, clientDocs].map(String) },
					withoutFolders: undefined,
				});
			});

			test('adds per-folder Git state, non-repository folders and repositories', () => {
				let meta: SessionMeta | undefined = withFolderScopeGitState(undefined, 'web-scope', { branchName: 'feature/web', hasGitRemote: true }, [web.toString()]);
				meta = withSessionNonRepositoryFolders(meta, [hostKey(docs)]);
				meta = withSessionRepositories(meta, {
					[hostKey(api)]: [{ root: api.toString(), kind: 'folder' }, { root: URI.file('/work/api/lib').toString(), kind: 'nested' }],
					[hostKey(web)]: [{ root: web.toString(), kind: 'folder' }, { root: api.toString(), kind: 'folder' }],
				});
				const result = withSessionFolderState(workspace([clientApi, clientWeb, clientDocs]), meta, toHost, toClient, extUri);
				assert.deepStrictEqual({
					folders: result?.folders.map(folder => ({ folder: folder.workingDirectory.toString(), branch: folder.gitRepository?.branchName, isRepository: folder.gitRepository?.isRepository?.get() })),
					repositories: result?.repositories?.map(repository => ({ root: repository.root.toString(), folder: repository.folder.toString(), kind: repository.kind, branch: repository.gitRepository?.branchName })),
				}, {
					folders: [
						// The first folder's state is the session's, which the workspace builder adds
						{ folder: clientApi.toString(), branch: undefined, isRepository: undefined },
						{ folder: clientWeb.toString(), branch: 'feature/web', isRepository: true },
						{ folder: clientDocs.toString(), branch: undefined, isRepository: false },
					],
					repositories: [
						{ root: clientApi.toString(), folder: clientApi.toString(), kind: 'folder', branch: undefined },
						{ root: kind.toClient(URI.file('/work/api/lib')).toString(), folder: clientApi.toString(), kind: 'nested', branch: undefined },
						// The repository shared with the first folder is listed once
						{ root: clientWeb.toString(), folder: clientWeb.toString(), kind: 'folder', branch: 'feature/web' },
					],
				});
			});

			test('leaves a workspace without repository records as it is, and lists the repositories nested in its only folder', () => {
				const single = workspace([clientApi]);
				const multi = withSessionFolderState(workspace([clientApi, clientWeb]), undefined, toHost, toClient, extUri);
				const nested = withSessionFolderState(single, withSessionRepositories(undefined, {
					[hostKey(api)]: [{ root: api.toString(), kind: 'folder' }, { root: URI.file('/work/api/lib').toString(), kind: 'nested' }],
				}), toHost, toClient, extUri);
				assert.deepStrictEqual({
					single: withSessionFolderState(single, withSessionNonRepositoryFolders(undefined, [hostKey(api)]), toHost, toClient, extUri) === single,
					repositories: multi?.repositories,
					webRepository: multi?.folders[1].gitRepository,
					nested: nested?.repositories?.map(repository => [repository.root.toString(), repository.kind]),
				}, {
					single: true,
					repositories: undefined,
					webRepository: undefined,
					nested: [[clientApi.toString(), 'folder'], [kind.toClient(URI.file('/work/api/lib')).toString(), 'nested']],
				});
			});

			test('lists a repository that several folders are in once, under the first, as the host records it for each', () => {
				// The host records each folder's own repository when several folders are in Git, also a root above the folder
				const [mono, monoA, monoB, apiSub] = ['/work/mono', '/work/mono/a', '/work/mono/b', '/work/api/sub'].map(path => URI.file(path));
				const read = (folders: URI[], roots: URI[]) => withSessionFolderState(workspace(folders.map(folder => kind.toClient(folder))), withSessionRepositories(undefined,
					Object.fromEntries(folders.map((folder, index) => [hostKey(folder), [{ root: roots[index].toString(), kind: 'folder' as const }]]))), toHost, toClient, extUri)
					?.repositories?.map(repository => ({ root: repository.root.toString(), folder: repository.folder.toString() }));
				assert.deepStrictEqual({
					foldersOfOneRepository: read([monoA, monoB, web], [mono, mono, web]),
					folderAndSubfolder: read([api, apiSub, web], [api, api, web]),
				}, {
					foldersOfOneRepository: [
						{ root: kind.toClient(mono).toString(), folder: kind.toClient(monoA).toString() },
						{ root: clientWeb.toString(), folder: clientWeb.toString() },
					],
					folderAndSubfolder: [
						{ root: clientApi.toString(), folder: clientApi.toString() },
						{ root: clientWeb.toString(), folder: clientWeb.toString() },
					],
				});
			});

			test('lists roots that differ only in case separately on a case-sensitive file system, and drops repositories the host no longer records', () => {
				// Each folder is in a repository above it, and the two roots differ only in case
				const meta = withSessionRepositories(undefined, {
					[hostKey(api)]: [{ root: URI.file('/work').toString(), kind: 'folder' }],
					[hostKey(web)]: [{ root: URI.file('/Work').toString(), kind: 'folder' }],
				});
				const reported = withSessionFolderState(workspace([clientApi, clientWeb]), meta, toHost, toClient, extUri);
				// The host stops recording repositories, as when the folders turn out to be in one repository
				const cleared = withSessionFolderState(reported, withSessionNonRepositoryFolders(undefined, []), toHost, toClient, extUri);
				assert.deepStrictEqual({
					reported: reported?.repositories?.map(repository => repository.root.toString()),
					cleared: cleared && Object.keys(cleared).includes('repositories'),
				}, {
					reported: [URI.file('/work'), URI.file('/Work')].map(uri => kind.toClient(uri).toString()),
					cleared: false,
				});
			});

			test('reads a changeset\'s folder failures', () => {
				const changeset = 'copilot:/session/changeset/branch';
				const meta = withChangesetFolderFailures(undefined, changeset, [{ folder: web.toString(), message: 'Not a repository', detail: 'fatal' }]);
				assert.deepStrictEqual(readSessionChangesetFolderFailures(meta, changeset, toClient).map(failure => ({ ...failure, workingDirectory: failure.workingDirectory.toString() })), [
					{ workingDirectory: clientWeb.toString(), message: 'Not a repository', detail: 'fatal' },
				]);
				assert.deepStrictEqual(readSessionChangesetFolderFailures(meta, 'copilot:/session/changeset/other', toClient), []);
			});
		});
	}
});

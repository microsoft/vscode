/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileOperationError, FileOperationResult, IFileContent, IFileService, IFileStatWithMetadata } from '../../../../../platform/files/common/files.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IWorkspace, IWorkspaceContextService, IWorkspaceFolder, IWorkspaceFoldersChangeEvent, WorkbenchState, WorkbenchMode } from '../../../../../platform/workspace/common/workspace.js';
import { WorkspaceFolderRepositories } from '../../browser/workspaceFolderRepositories.js';
import { parseGitHubRepositoryFromGitConfig } from '../../browser/gitHubRepositoryResolver.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { ISession, ISessionWorkspace } from '../../../../services/sessions/common/session.js';
import { SessionsListingScopeFilter } from '../../browser/sessionScope.js';
import { buildTestSession, buildTestWorkspace } from '../common/testSessionBuilder.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../common/sessionWorkspaces.js';
import { TestSessionWorkspacesService } from './testSessionWorkspacesService.js';

suite('WorkspaceFolderRepositories', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** A file service over `.git` entries: a string is the content of a `.git` file, `true` a `.git` directory, `false` one that cannot be read. */
	function createFileService(entries: Record<string, string | boolean>) {
		const reads: string[] = [];
		const fileService = upcastPartial<IFileService>({
			stat: async (resource: URI) => {
				reads.push(resource.path);
				const entry = entries[resource.path];
				if (entry === false) {
					throw new FileOperationError('permission denied', FileOperationResult.FILE_PERMISSION_DENIED);
				}
				if (entry === undefined) {
					throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
				}
				return upcastPartial<IFileStatWithMetadata>({ isDirectory: entry === true });
			},
			readFile: async (resource: URI) => upcastPartial<IFileContent>({ value: VSBuffer.fromString(String(entries[resource.path])) }),
		});
		return { fileService, reads };
	}

	/** The scope of a window with `folders` over the `.git` entries of {@link createFileService}, once its reads settle. */
	async function readScope(entries: Record<string, string | boolean>, folders: readonly string[]) {
		const { fileService } = createFileService(entries);
		const warnings: string[] = [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IFileService, fileService);
		instantiationService.stub(ILogService, upcastPartial<ILogService>({ warn: (message: string) => { warnings.push(message); } }));
		instantiationService.stub(ISessionWorkspacesService, new TestSessionWorkspacesService());
		instantiationService.stub(IWorkspaceContextService, upcastPartial<IWorkspaceContextService>({
			onDidChangeWorkspaceFolders: store.add(new Emitter<IWorkspaceFoldersChangeEvent>()).event,
			onDidChangeWorkbenchMode: Event.None,
			getWorkbenchMode: () => WorkbenchMode.Editor,
			getWorkspace: () => upcastPartial<IWorkspace>({ folders: folders.map(folder => upcastPartial<IWorkspaceFolder>({ uri: URI.file(folder) })) }),
		}));
		const scope = store.add(instantiationService.createInstance(WorkspaceFolderRepositories));
		await timeout(0);
		return { repositories: scope.repositories.get().map(uri => uri.path), gitHubRepositories: scope.gitHubRepositories.get(), warnings: warnings.length };
	}

	test('reads the repository of a checkout, of a worktree and of no checkout', async () => {
		const entries = {
			'/work/vscode/.git': true,
			'/work/owners/scope/.git': 'gitdir: /work/vscode/.git/worktrees/scope\n',
			'/work/relative/.git': 'gitdir: ../vscode/.git/worktrees/relative',
			'/work/submodule/.git': 'gitdir: ../vscode/.git/modules/submodule',
			'/work/denied/.git': false,
		};
		const read = async (folder: string) => {
			const { repositories, warnings } = await readScope(entries, [folder]);
			return warnings ? 'failed' : repositories[0];
		};

		assert.deepStrictEqual({
			checkout: await read('/work/vscode'),
			worktree: await read('/work/owners/scope'),
			relativeWorktree: await read('/work/relative'),
			submodule: await read('/work/submodule'),
			plain: await read('/work/plain'),
			denied: await read('/work/denied'),
		}, {
			checkout: '/work/vscode',
			worktree: '/work/vscode',
			relativeWorktree: '/work/vscode',
			submodule: undefined,
			plain: undefined,
			denied: 'failed',
		});
	});

	test('reads each folder once as it joins, drops a folder as it leaves, and reads again after a failure', async () => {
		const entries: Record<string, string | boolean> = {
			'/work/vscode/.git': true,
			'/work/owners/scope/.git': 'gitdir: /work/vscode/.git/worktrees/scope',
			'/work/other/.git': true,
			'/work/denied/.git': false,
		};
		const { fileService, reads } = createFileService(entries);
		const onDidChangeWorkspaceFolders = store.add(new Emitter<IWorkspaceFoldersChangeEvent>());
		let folders = [URI.file('/work/owners/scope'), URI.file('/work/plain'), URI.file('/work/denied'), URI.parse('vscode-remote://host/work/remote')];
		const warnings: string[] = [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IFileService, fileService);
		instantiationService.stub(ILogService, upcastPartial<ILogService>({ warn: (message: string) => { warnings.push(message); } }));
		instantiationService.stub(ISessionWorkspacesService, new TestSessionWorkspacesService());
		instantiationService.stub(IWorkspaceContextService, upcastPartial<IWorkspaceContextService>({
			onDidChangeWorkspaceFolders: onDidChangeWorkspaceFolders.event,
			onDidChangeWorkbenchMode: Event.None,
			getWorkbenchMode: () => WorkbenchMode.Editor,
			getWorkspace: () => upcastPartial<IWorkspace>({ folders: folders.map(uri => upcastPartial<IWorkspaceFolder>({ uri })) }),
		}));
		const repositories = store.add(instantiationService.createInstance(WorkspaceFolderRepositories));
		const settled = () => timeout(0);
		const changeFolders = (next: URI[]) => {
			folders = next;
			onDidChangeWorkspaceFolders.fire({ added: [], removed: [], changed: [] });
		};
		const snapshot = () => ({ repositories: repositories.repositories.get().map(uri => uri.path), reads: reads.length, warnings: warnings.length });

		await settled();
		const initial = snapshot();
		entries['/work/denied/.git'] = true;
		changeFolders([...folders, URI.file('/work/other')]);
		await settled();
		const added = snapshot();
		changeFolders(folders.filter(folder => folder.path !== '/work/owners/scope'));
		const removedAtOnce = snapshot();

		assert.deepStrictEqual({ initial, added, removedAtOnce }, {
			// The scope worktree names its main checkout; the plain folder has no `.git`; the denied one is logged.
			initial: { repositories: ['/work/vscode'], reads: 3, warnings: 1 },
			// Only the folder that joined and the one that failed are read again.
			added: { repositories: ['/work/vscode', '/work/denied', '/work/other'], reads: 5, warnings: 1 },
			removedAtOnce: { repositories: ['/work/denied', '/work/other'], reads: 5, warnings: 1 },
		});
	});

	test('parses the GitHub repository of the origin remote', async () => {
		const gitHubOf = async (config: string) => (await readScope({ '/work/repo/.git': true, '/work/repo/.git/config': config }, ['/work/repo'])).gitHubRepositories[0];
		const origin = (url: string, remote = 'origin', headerComment = '') => gitHubOf(`[core]\n\tbare = false\n[remote "${remote}"]${headerComment}\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/${remote}/*\n`);
		assert.deepStrictEqual({
			https: await origin('https://github.com/Microsoft/VSCode.git'),
			httpsWithoutSuffix: await origin('https://github.com/microsoft/vscode'),
			httpsWithUser: await origin('https://user@github.com/microsoft/vscode.git'),
			scp: await origin('git@github.com:microsoft/vscode.git'),
			ssh: await origin('ssh://git@github.com/microsoft/vscode'),
			quoted: await origin('"https://github.com/microsoft/vscode.git"'),
			comment: await origin('https://github.com/microsoft/vscode.git # the main repository'),
			quotedWithComment: await origin('"git@github.com:microsoft/vscode.git" ; a comment'),
			headerHashComment: await origin('https://github.com/microsoft/vscode.git', 'origin', ' # the main repository'),
			headerSemicolonComment: await origin('https://github.com/microsoft/vscode.git', 'origin', '; the main repository'),
			// Only origin's URL counts, also with comments on both headers
			originAfterCommentedUpstream: await gitHubOf('[remote "upstream"] # x\n\turl = https://github.com/other/upstream.git\n[remote "origin"] ; y\n\turl = git@github.com:microsoft/vscode.git\n'),
			commentedUpstreamOnly: await gitHubOf('[remote "upstream"] # x\n\turl = https://github.com/other/upstream.git\n'),
			// The other callers of the shared parser read headers exactly as before
			otherCallersHeaderComment: parseGitHubRepositoryFromGitConfig('[remote "origin"] # comment\n\turl = https://github.com/microsoft/vscode.git\n'),
			otherHost: await origin('https://gitlab.com/microsoft/vscode.git'),
			otherRemote: await origin('https://github.com/microsoft/vscode.git', 'upstream'),
		}, {
			https: 'microsoft/vscode',
			httpsWithoutSuffix: 'microsoft/vscode',
			httpsWithUser: 'microsoft/vscode',
			scp: 'microsoft/vscode',
			ssh: 'microsoft/vscode',
			quoted: 'microsoft/vscode',
			comment: 'microsoft/vscode',
			quotedWithComment: 'microsoft/vscode',
			headerHashComment: 'microsoft/vscode',
			headerSemicolonComment: 'microsoft/vscode',
			originAfterCommentedUpstream: 'microsoft/vscode',
			commentedUpstreamOnly: undefined,
			otherCallersHeaderComment: undefined,
			otherHost: undefined,
			otherRemote: undefined,
		});
	});

	test('reads the GitHub origin of each folder\'s repository, of a worktree\'s from its main checkout, once, and again after a failure', async () => {
		const config = (url: string) => `[remote "origin"]\n\turl = ${url}\n`;
		const files: Record<string, string | boolean> = {
			'/work/vscode/.git': true,
			'/work/vscode/.git/config': config('git@github.com:microsoft/vscode.git'),
			'/work/owners/scope/.git': 'gitdir: /work/vscode/.git/worktrees/scope',
			'/work/tools/.git': true,
			'/work/tools/.git/config': false,
			'/work/local/.git': true,
		};
		const reads: string[] = [];
		const read = (resource: URI) => {
			reads.push(resource.path);
			const entry = files[resource.path];
			if (entry === false) {
				throw new FileOperationError('permission denied', FileOperationResult.FILE_PERMISSION_DENIED);
			}
			if (entry === undefined) {
				throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
			}
			return entry;
		};
		const fileService = upcastPartial<IFileService>({
			stat: async (resource: URI) => upcastPartial<IFileStatWithMetadata>({ isDirectory: read(resource) === true }),
			readFile: async (resource: URI) => upcastPartial<IFileContent>({ value: VSBuffer.fromString(String(read(resource))) }),
		});
		const onDidChangeWorkspaceFolders = store.add(new Emitter<IWorkspaceFoldersChangeEvent>());
		const folders = [URI.file('/work/owners/scope'), URI.file('/work/tools'), URI.file('/work/local')];
		const warnings: string[] = [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IFileService, fileService);
		instantiationService.stub(ILogService, upcastPartial<ILogService>({ warn: (message: string) => { warnings.push(message); } }));
		instantiationService.stub(ISessionWorkspacesService, new TestSessionWorkspacesService());
		instantiationService.stub(IWorkspaceContextService, upcastPartial<IWorkspaceContextService>({
			onDidChangeWorkspaceFolders: onDidChangeWorkspaceFolders.event,
			onDidChangeWorkbenchMode: Event.None,
			getWorkbenchMode: () => WorkbenchMode.Editor,
			getWorkspace: () => upcastPartial<IWorkspace>({ folders: folders.map(uri => upcastPartial<IWorkspaceFolder>({ uri })) }),
		}));
		const scope = store.add(instantiationService.createInstance(WorkspaceFolderRepositories));
		const settled = () => timeout(0);
		const snapshot = () => ({ repositories: scope.repositories.get().map(uri => uri.path), gitHub: scope.gitHubRepositories.get(), configReads: reads.filter(path => path.endsWith('/config')).sort(), warnings: warnings.length });

		await settled();
		const initial = snapshot();
		files['/work/tools/.git/config'] = config('https://github.com/microsoft/vscode-tools');
		onDidChangeWorkspaceFolders.fire({ added: [], removed: [], changed: [] });
		await settled();

		assert.deepStrictEqual({ initial, afterChange: snapshot() }, {
			// The worktree reads its main checkout's config; a missing config is no GitHub repository; a failed read is logged
			initial: { repositories: ['/work/vscode', '/work/tools', '/work/local'], gitHub: ['microsoft/vscode'], configReads: ['/work/local/.git/config', '/work/tools/.git/config', '/work/vscode/.git/config'], warnings: 1 },
			// Only the config that failed is read again
			afterChange: { repositories: ['/work/vscode', '/work/tools', '/work/local'], gitHub: ['microsoft/vscode', 'microsoft/vscode-tools'], configReads: ['/work/local/.git/config', '/work/tools/.git/config', '/work/tools/.git/config', '/work/vscode/.git/config'], warnings: 1 },
		});
	});

	test('drops a replaced folder\'s repository before the read of the folder replacing it settles', async () => {
		const readOfB = new DeferredPromise<void>();
		const fileService = upcastPartial<IFileService>({
			stat: async (resource: URI) => {
				if (resource.path === '/work/b/.git') {
					await readOfB.p;
				}
				return upcastPartial<IFileStatWithMetadata>({ isDirectory: true });
			},
		});
		const onDidChangeWorkspaceFolders = store.add(new Emitter<IWorkspaceFoldersChangeEvent>());
		let folders = [URI.file('/work/a')];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IFileService, fileService);
		instantiationService.stub(ILogService, upcastPartial<ILogService>({ warn: () => { } }));
		instantiationService.stub(ISessionWorkspacesService, new TestSessionWorkspacesService());
		instantiationService.stub(IWorkspaceContextService, upcastPartial<IWorkspaceContextService>({
			onDidChangeWorkspaceFolders: onDidChangeWorkspaceFolders.event,
			onDidChangeWorkbenchMode: Event.None,
			getWorkbenchMode: () => WorkbenchMode.Editor,
			getWorkspace: () => upcastPartial<IWorkspace>({ folders: folders.map(uri => upcastPartial<IWorkspaceFolder>({ uri })) }),
		}));
		const repositories = store.add(instantiationService.createInstance(WorkspaceFolderRepositories));
		const settled = () => timeout(0);
		const published = () => repositories.repositories.get().map(uri => uri.path);

		await settled();
		const beforeReplace = published();
		folders = [URI.file('/work/b')];
		onDidChangeWorkspaceFolders.fire({ added: [], removed: [], changed: [] });
		await settled();
		const whileBIsRead = published();
		readOfB.complete();
		await settled();

		assert.deepStrictEqual({ beforeReplace, whileBIsRead, afterBIsRead: published() }, {
			beforeReplace: ['/work/a'],
			whileBIsRead: [],
			afterBIsRead: ['/work/b'],
		});
	});

	test('keeps the sessions it lists as the window follows a session to another location of its folder, such as a worktree, and lists only the folders once the folder is saved as a workspace', async () => {
		const repository = URI.file('/work/repo');
		const worktree = URI.file('/work/trees/feature');
		let state = WorkbenchState.FOLDER;
		let folder = repository;
		const onDidChangeWorkspaceFolders = store.add(new Emitter<IWorkspaceFoldersChangeEvent>());
		const onDidChangeWorkbenchState = store.add(new Emitter<WorkbenchState>());
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IFileService, createFileService({}).fileService);
		instantiationService.stub(ILogService, upcastPartial<ILogService>({ warn: () => { } }));
		instantiationService.stub(ISessionWorkspacesService, new TestSessionWorkspacesService());
		instantiationService.stub(IWorkspaceContextService, upcastPartial<IWorkspaceContextService>({
			onDidChangeWorkspaceFolders: onDidChangeWorkspaceFolders.event,
			onDidChangeWorkbenchState: onDidChangeWorkbenchState.event,
			onDidChangeWorkbenchScope: Event.None,
			onDidChangeWorkbenchMode: Event.None,
			getWorkbenchMode: () => WorkbenchMode.Editor,
			getWorkbenchState: () => state,
			getWorkbenchScope: () => URI.file('/workspace'),
			getWorkspace: () => upcastPartial<IWorkspace>({ uri: state === WorkbenchState.FOLDER ? repository : URI.file('/work/repo.code-workspace'), folders: [upcastPartial<IWorkspaceFolder>({ uri: folder })] }),
		}));
		const scope = store.add(instantiationService.createInstance(WorkspaceFolderRepositories));
		const sessionOf = (id: string, workingDirectory: string, root: string): ISession => ({ ...buildTestSession({ id, title: id }).session, workspace: constObservable<ISessionWorkspace | undefined>({ ...buildTestWorkspace(id), folders: [{ root: URI.file(root), workingDirectory: URI.file(workingDirectory), name: id, description: undefined, gitRepository: undefined }] }) });
		const sessions = [sessionOf('main', '/work/repo', '/work/repo'), sessionOf('sibling', '/work/trees/other', '/work/repo'), sessionOf('followed', '/work/trees/feature', '/work/repo'), sessionOf('elsewhere', '/elsewhere', '/elsewhere')];
		const filter = store.add(new SessionsListingScopeFilter(scope, () => sessions, Event.None));
		const listed = () => filter.getSessions().map(session => session.sessionId).sort();
		const change = () => onDidChangeWorkspaceFolders.fire({ added: [], removed: [], changed: [] });
		const atRepository = listed();
		// The window follows the session into its worktree: the folder is there now, its own location stays the repository
		folder = worktree;
		change();
		const atWorktree = listed();
		// Saved as a workspace, such as by Save Workspace As, its folder and its name stay: only the workbench state changes,
		// and a workspace has no own location of a folder, so its folders are the scope
		state = WorkbenchState.WORKSPACE;
		onDidChangeWorkbenchState.fire(state);

		assert.deepStrictEqual({ atRepository, atWorktree, savedAsWorkspace: listed() }, {
			atRepository: ['followed', 'main', 'sibling'],
			atWorktree: ['followed', 'main', 'sibling'],
			savedAsWorkspace: ['followed'],
		});
	});

	test('reads no checkout while the folders follow the focused session in the Agents mode, and the folders again as it leaves', async () => {
		const { fileService, reads } = createFileService({
			'/work/a/.git': true,
			'/work/a/.git/config': '[remote "origin"]\n\turl = https://github.com/owner/a.git\n',
			'/work/b/.git': true,
		});
		let mode = WorkbenchMode.Editor;
		let folders = [URI.file('/work/a')];
		const onDidChangeWorkspaceFolders = store.add(new Emitter<IWorkspaceFoldersChangeEvent>());
		const onDidChangeWorkbenchMode = store.add(new Emitter<WorkbenchMode>());
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IFileService, fileService);
		instantiationService.stub(ILogService, upcastPartial<ILogService>({ warn: () => { } }));
		instantiationService.stub(ISessionWorkspacesService, new TestSessionWorkspacesService());
		instantiationService.stub(IWorkspaceContextService, upcastPartial<IWorkspaceContextService>({
			onDidChangeWorkspaceFolders: onDidChangeWorkspaceFolders.event,
			onDidChangeWorkbenchMode: onDidChangeWorkbenchMode.event,
			getWorkbenchMode: () => mode,
			getWorkspace: () => upcastPartial<IWorkspace>({ folders: folders.map(uri => upcastPartial<IWorkspaceFolder>({ uri })) }),
		}));
		const scope = store.add(instantiationService.createInstance(WorkspaceFolderRepositories));
		const snapshot = async () => {
			await timeout(0);
			return { repositories: scope.repositories.get().map(uri => uri.path), gitHub: scope.gitHubRepositories.get(), reads: reads.filter(path => path.endsWith('/.git')).length };
		};

		const editor = await snapshot();
		// Entering the Agents mode, whose folders then follow the focused session
		mode = WorkbenchMode.Agents;
		onDidChangeWorkbenchMode.fire(mode);
		folders = [URI.file('/work/b')];
		onDidChangeWorkspaceFolders.fire({ added: [], removed: [], changed: [] });
		const agentsMode = await snapshot();
		mode = WorkbenchMode.Editor;
		folders = [URI.file('/work/a')];
		onDidChangeWorkbenchMode.fire(mode);
		onDidChangeWorkspaceFolders.fire({ added: [], removed: [], changed: [] });

		assert.deepStrictEqual({ editor, agentsMode, left: await snapshot() }, {
			editor: { repositories: ['/work/a'], gitHub: ['owner/a'], reads: 1 },
			agentsMode: { repositories: [], gitHub: [], reads: 1 },
			// The window's folder was read before, so it is not read again
			left: { repositories: ['/work/a'], gitHub: ['owner/a'], reads: 1 },
		});
	});

	test('scopes to the window\'s workspace file only while it is a scoped workspace window, so its sessions are matched by the file they record', async () => {
		let state = WorkbenchState.FOLDER;
		let scope: URI | undefined = URI.file('/workspace');
		let mode = WorkbenchMode.Editor;
		const onDidChangeWorkbenchState = store.add(new Emitter<WorkbenchState>());
		const onDidChangeWorkbenchScope = store.add(new Emitter<URI | undefined>());
		const onDidChangeWorkbenchMode = store.add(new Emitter<WorkbenchMode>());
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IFileService, createFileService({}).fileService);
		instantiationService.stub(ILogService, upcastPartial<ILogService>({ warn: () => { } }));
		instantiationService.stub(ISessionWorkspacesService, new TestSessionWorkspacesService());
		instantiationService.stub(IWorkspaceContextService, upcastPartial<IWorkspaceContextService>({
			onDidChangeWorkspaceFolders: Event.None,
			onDidChangeWorkbenchState: onDidChangeWorkbenchState.event,
			onDidChangeWorkbenchScope: onDidChangeWorkbenchScope.event,
			onDidChangeWorkbenchMode: onDidChangeWorkbenchMode.event,
			getWorkbenchMode: () => mode,
			getWorkbenchState: () => state,
			getWorkbenchScope: () => scope,
			getWorkspace: () => upcastPartial<IWorkspace>(state === WorkbenchState.WORKSPACE
				? { configuration: URI.file('/work/team.code-workspace'), folders: [upcastPartial<IWorkspaceFolder>({ uri: URI.file('/work/repo') })] }
				: { uri: URI.file('/work/repo'), folders: [upcastPartial<IWorkspaceFolder>({ uri: URI.file('/work/repo') })] }),
		}));
		// The window's workspace file was renamed from `old-team`
		instantiationService.stub(ISessionWorkspacesService, new TestSessionWorkspacesService([upcastPartial<IRecentSessionWorkspace>({ uri: URI.file('/work/team.code-workspace'), previousUris: [URI.file('/work/old-team.code-workspace')], folders: [URI.file('/work/repo')] })]));
		const repositories = store.add(instantiationService.createInstance(WorkspaceFolderRepositories));
		const read = () => repositories.workspaceFile.get()?.path;
		const readPrevious = () => repositories.previousWorkspaceFiles.get().map(uri => uri.path);

		const folderWindow = read();
		state = WorkbenchState.WORKSPACE;
		onDidChangeWorkbenchState.fire(state);
		const workspaceWindow = read();
		const previousOfWorkspaceWindow = readPrevious();
		scope = undefined;
		onDidChangeWorkbenchScope.fire(scope);
		const allSessions = read();
		scope = URI.file('/workspace');
		onDidChangeWorkbenchScope.fire(scope);
		mode = WorkbenchMode.Agents;
		onDidChangeWorkbenchMode.fire(mode);

		assert.deepStrictEqual({ folderWindow, workspaceWindow, previousOfWorkspaceWindow, allSessions, agentsMode: read() }, {
			folderWindow: undefined,
			workspaceWindow: '/work/team.code-workspace',
			previousOfWorkspaceWindow: ['/work/old-team.code-workspace'],
			allSessions: undefined,
			agentsMode: undefined,
		});
	});

	test('lists every session while the workbench is about all sessions or in the Agents mode, such as in Agents mode, and only its folders\' sessions again after', async () => {
		let scope: URI | undefined = URI.file('/workspace');
		let mode = WorkbenchMode.Editor;
		const onDidChangeWorkbenchScope = store.add(new Emitter<URI | undefined>());
		const onDidChangeWorkbenchMode = store.add(new Emitter<WorkbenchMode>());
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IFileService, createFileService({}).fileService);
		instantiationService.stub(ILogService, upcastPartial<ILogService>({ warn: () => { } }));
		instantiationService.stub(ISessionWorkspacesService, new TestSessionWorkspacesService());
		instantiationService.stub(IWorkspaceContextService, upcastPartial<IWorkspaceContextService>({
			onDidChangeWorkspaceFolders: Event.None,
			onDidChangeWorkbenchState: Event.None,
			onDidChangeWorkbenchScope: onDidChangeWorkbenchScope.event,
			onDidChangeWorkbenchMode: onDidChangeWorkbenchMode.event,
			getWorkbenchMode: () => mode,
			getWorkbenchState: () => WorkbenchState.WORKSPACE,
			getWorkbenchScope: () => scope,
			// The folders of the focused session, as mounted in Agents mode
			getWorkspace: () => upcastPartial<IWorkspace>({ folders: [upcastPartial<IWorkspaceFolder>({ uri: URI.file('/work/repo') })] }),
		}));
		const listingScope = store.add(instantiationService.createInstance(WorkspaceFolderRepositories));
		const sessionOf = (id: string, folder: string): ISession => ({ ...buildTestSession({ id, title: id }).session, workspace: constObservable<ISessionWorkspace | undefined>({ ...buildTestWorkspace(id), folders: [{ root: URI.file(folder), workingDirectory: URI.file(folder), name: id, description: undefined, gitRepository: undefined }] }) });
		const sessions = [sessionOf('focused', '/work/repo'), sessionOf('other', '/work/other')];
		const filter = store.add(new SessionsListingScopeFilter(listingScope, () => sessions, Event.None));
		const listed = () => filter.getSessions().map(session => session.sessionId).sort();
		const setScope = (value: URI | undefined) => { scope = value; onDidChangeWorkbenchScope.fire(value); };

		const setMode = (value: WorkbenchMode) => { mode = value; onDidChangeWorkbenchMode.fire(value); };

		const workspace = listed();
		setScope(undefined);
		const all = listed();
		setScope(URI.file('/workspace'));
		const workspaceAgain = listed();
		// Scoped in the Agents mode, whose Sessions list filters by the scope it picked itself
		setMode(WorkbenchMode.Agents);
		const agentsMode = listed();
		setMode(WorkbenchMode.Editor);

		assert.deepStrictEqual({ workspace, all, workspaceAgain, agentsMode, editorMode: listed() }, {
			workspace: ['focused'],
			all: ['focused', 'other'],
			workspaceAgain: ['focused'],
			agentsMode: ['focused', 'other'],
			editorMode: ['focused'],
		});
	});
});

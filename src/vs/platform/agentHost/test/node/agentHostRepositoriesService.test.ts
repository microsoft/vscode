/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { getWorkingDirectoryKey, getWorkingDirectoryScopeId } from '../../common/agentHostWorkingDirectories.js';
import { withSessionRepositories } from '../../common/meta/agentSessionRepositoriesMeta.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { buildDefaultChatUri, SessionStatus, withFolderScopeGitState, withSessionGitState, type Repository } from '../../common/state/sessionState.js';
import { AgentHostRepositoriesService, collectSessionRepositories, SESSION_REPOSITORY_IDS_METADATA_KEY, translateRepositoryRoot } from '../../node/agentHostRepositoriesService.js';
import { AgentHostStateManager } from '../../node/agentHostStateManager.js';
import { createSessionDataService, TestSessionDatabase } from '../common/sessionTestHelpers.js';

const SESSION = 'mock:/repositories-session';
const DEFAULT_CHAT = buildDefaultChatUri(SESSION);
const API = 'file:///work/api';
const WEB = 'file:///work/web';

suite('AgentHostRepositoriesService', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createHost(db: TestSessionDatabase, store: DisposableStore) {
		const stateManager = store.add(new AgentHostStateManager(new NullLogService()));
		const service = store.add(new AgentHostRepositoriesService(stateManager, createSessionDataService(db), new NullLogService()));
		return { stateManager, service };
	}

	/** A session of `folders`, each a repository with Git state of its own. */
	async function createSession(host: ReturnType<typeof createHost>, folders: readonly string[], meta?: Record<string, unknown>): Promise<void> {
		host.stateManager.createSession({
			resource: SESSION,
			provider: 'mock',
			title: 'Test',
			status: SessionStatus.Idle,
			createdAt: new Date(0).toISOString(),
			modifiedAt: new Date(0).toISOString(),
			workingDirectories: [...folders],
			defaultChat: DEFAULT_CHAT,
		}, { emitNotification: false });
		host.stateManager.setSessionMeta(SESSION, meta ?? gitStateOf(folders));
		await host.service.whenUpdated(SESSION);
	}

	function gitStateOf(folders: readonly string[]): Record<string, unknown> | undefined {
		let meta = withSessionGitState(undefined, { branchName: 'main' });
		for (const folder of folders.slice(1)) {
			meta = withFolderScopeGitState(meta, getWorkingDirectoryScopeId([folder]), { branchName: 'main' });
		}
		return meta;
	}

	const listed = (repositories: readonly Repository[] | undefined) => repositories?.map(repository => repository.root);

	test('lists the repositories of the session in folder order with persisted ids, and the same ids after a restart', async () => {
		const db = new TestSessionDatabase();
		const first = createHost(db, disposables.add(new DisposableStore()));
		await createSession(first, [API, WEB]);
		const before = first.stateManager.getSessionState(SESSION)?.repositories;

		const restartStore = disposables.add(new DisposableStore());
		const restarted = createHost(db, restartStore);
		await createSession(restarted, [API, WEB]);

		assert.deepStrictEqual({
			roots: listed(before),
			chatRoots: listed(first.stateManager.getChatState(DEFAULT_CHAT)?.repositories),
			sameIdsInChat: first.stateManager.getChatState(DEFAULT_CHAT)?.repositories?.map(repository => repository.id),
			afterRestart: restarted.stateManager.getSessionState(SESSION)?.repositories,
			distinctIds: new Set(before?.map(repository => repository.id)).size,
		}, {
			roots: [API, WEB],
			chatRoots: [API, WEB],
			sameIdsInChat: before?.map(repository => repository.id),
			afterRestart: before,
			distinctIds: 2,
		});
	});

	test('keeps a repository\'s id when its folder moves into a worktree, and never gives a removed repository\'s id to another', async () => {
		const host = createHost(new TestSessionDatabase(), disposables.add(new DisposableStore()));
		await createSession(host, [API, WEB]);
		const [api, web] = host.stateManager.getSessionState(SESSION)!.repositories!;

		host.stateManager.dispatchServerAction(SESSION, { type: ActionType.SessionWorkingDirectoryReplaced, directory: API, replacement: 'file:///worktrees/api' });
		host.stateManager.setSessionMeta(SESSION, gitStateOf(['file:///worktrees/api', WEB]));
		await host.service.whenUpdated(SESSION);
		const moved = host.stateManager.getSessionState(SESSION)?.repositories;

		host.stateManager.dispatchServerAction(SESSION, { type: ActionType.SessionWorkingDirectoryRemoved, directory: WEB });
		await host.service.whenUpdated(SESSION);
		host.stateManager.dispatchServerAction(SESSION, { type: ActionType.SessionWorkingDirectorySet, directory: 'file:///work/docs' });
		host.stateManager.setSessionMeta(SESSION, gitStateOf(['file:///worktrees/api', 'file:///work/docs']));
		await host.service.whenUpdated(SESSION);
		const replaced = host.stateManager.getSessionState(SESSION)?.repositories;

		assert.deepStrictEqual({
			moved,
			replacedRoots: listed(replaced),
			docsHasNewId: replaced?.[1].id !== web.id && replaced?.[1].id !== api.id,
		}, {
			moved: [{ id: api.id, root: 'file:///worktrees/api' }, web],
			replacedRoots: ['file:///worktrees/api', 'file:///work/docs'],
			docsHasNewId: true,
		});
	});

	test('keeps a folder\'s repository\'s id when discovery records its root in another form', async () => {
		const host = createHost(new TestSessionDatabase(), disposables.add(new DisposableStore()));
		await createSession(host, [API, WEB]);
		const before = host.stateManager.getSessionState(SESSION)?.repositories;

		// As Git reports roots: resolved through a symbolic link
		host.stateManager.setSessionMeta(SESSION, withSessionRepositories(gitStateOf([API, WEB]), {
			[getWorkingDirectoryKey(API)]: [{ root: 'file:///private/work/api', kind: 'folder' }],
			[getWorkingDirectoryKey(WEB)]: [{ root: 'file:///private/work/web', kind: 'folder' }],
		}));
		await host.service.whenUpdated(SESSION);

		assert.deepStrictEqual(host.stateManager.getSessionState(SESSION)?.repositories, before?.map(repository => ({ id: repository.id, root: repository.root.replace('file:///work', 'file:///private/work') })));
	});

	test('lists for a chat the repositories of its own folders, with the session\'s ids', async () => {
		const host = createHost(new TestSessionDatabase(), disposables.add(new DisposableStore()));
		await createSession(host, [API, WEB]);
		const [, web] = host.stateManager.getSessionState(SESSION)!.repositories!;

		host.stateManager.dispatchServerAction(DEFAULT_CHAT, { type: ActionType.ChatWorkingDirectorySet, directory: WEB });
		await host.service.whenUpdated(SESSION);

		assert.deepStrictEqual({
			chat: host.stateManager.getChatState(DEFAULT_CHAT)?.repositories,
			session: listed(host.stateManager.getSessionState(SESSION)?.repositories),
		}, {
			chat: [web],
			session: [API, WEB],
		});
	});

	test('lists the repositories found in a folder after the folder\'s own, and persists their ids in the session database', async () => {
		const db = new TestSessionDatabase();
		const host = createHost(db, disposables.add(new DisposableStore()));
		const nested = ['file:///work/mono/app', 'file:///work/mono/lib'];
		await createSession(host, ['file:///work/mono', API], withSessionRepositories(gitStateOf(['file:///work/mono', API]), {
			[getWorkingDirectoryKey('file:///work/mono')]: nested.map(root => ({ root, kind: 'nested' as const })),
			[getWorkingDirectoryKey(API)]: [{ root: 'file:///work', kind: 'folder' }],
		}));
		const repositories = host.stateManager.getSessionState(SESSION)?.repositories;

		assert.deepStrictEqual({
			roots: listed(repositories),
			persisted: JSON.parse(await db.getMetadata(SESSION_REPOSITORY_IDS_METADATA_KEY) ?? '[]'),
		}, {
			roots: [...nested, 'file:///work'],
			// The folder a repository is in is recorded with its id
			persisted: repositories?.map(repository => repository.root === 'file:///work' ? { ...repository, folder: API } : repository),
		});
	});

	test('collects each repository once with every folder in it, and only folders with Git state when nothing is recorded', () => {
		const meta = withSessionRepositories(undefined, {
			[getWorkingDirectoryKey('file:///repo/a')]: [{ root: 'file:///repo', kind: 'folder' }],
			[getWorkingDirectoryKey('file:///repo/b')]: [{ root: 'file:///repo', kind: 'folder' }],
		});
		assert.deepStrictEqual({
			shared: collectSessionRepositories(['file:///repo/a', 'file:///repo/b'], meta),
			unrecorded: collectSessionRepositories([API, 'file:///notes', WEB], withFolderScopeGitState(withSessionGitState(undefined, { branchName: 'main' }), getWorkingDirectoryScopeId([WEB]), { branchName: 'main' })),
		}, {
			shared: [{ root: 'file:///repo', folders: ['file:///repo/a', 'file:///repo/b'], kind: 'folder' }],
			unrecorded: [{ root: API, folders: [API], kind: 'folder' }, { root: WEB, folders: [WEB], kind: 'folder' }],
		});
	});

	test('translates repository roots in and above a moved folder', () => {
		assert.deepStrictEqual([
			translateRepositoryRoot('file:///work/api', 'file:///work/api', 'file:///wt/api'),
			translateRepositoryRoot('file:///work/mono/app', 'file:///work/mono', 'file:///wt/mono'),
			translateRepositoryRoot('file:///repo', 'file:///repo/sub', 'file:///wt/repo/sub'),
			translateRepositoryRoot('file:///repo', 'file:///repo/sub', 'file:///wt/elsewhere'),
			translateRepositoryRoot('file:///other', 'file:///work/api', 'file:///wt/api'),
		], ['file:///wt/api', 'file:///wt/mono/app', 'file:///wt/repo', undefined, undefined]);
	});
});

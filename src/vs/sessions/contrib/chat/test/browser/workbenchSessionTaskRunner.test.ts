/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Schemas } from '../../../../../base/common/network.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IWorkspaceContextService, IWorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { InMemoryTask, Task, USER_TASKS_GROUP_KEY } from '../../../../../workbench/contrib/tasks/common/tasks.js';
import { ITaskRunOptions, ITaskService } from '../../../../../workbench/contrib/tasks/common/taskService.js';
import { IChat, ISession, ISessionFolder, ISessionWorkspace, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { ITaskEntry } from '../../browser/sessionsTasksService.js';
import { WorkbenchSessionTaskRunner } from '../../browser/workbenchSessionTaskRunner.js';

function makeSession(opts: { repository?: URI; worktree?: URI } = {}): ISession {
	const workspace = opts.repository ? {
		uri: opts.repository,
		label: 'test',
		icon: Codicon.folder,
		folders: [{
			root: opts.repository,
			workingDirectory: opts.worktree ?? opts.repository,
			name: 'test',
			description: undefined,
			gitRepository: { uri: opts.repository, workTreeUri: opts.worktree, baseBranchName: undefined, gitHubInfo: constObservable(undefined) },
		} satisfies ISessionFolder],
		requiresWorkspaceTrust: false,
	} : undefined;
	const chat = { resource: URI.parse('file:///session') } as IChat;
	return {
		sessionId: 'test:session',
		resource: chat.resource,
		providerId: 'test',
		sessionType: 'background',
		harness: 'copilot',
		environment: 'local',
		application: constObservable({ id: 'vscode', label: 'VS Code' }),
		icon: Codicon.copilot,
		createdAt: new Date(),
		workspace: observableValue('workspace', workspace as ISessionWorkspace | undefined),
		title: observableValue('title', 'session'),
		updatedAt: observableValue('updatedAt', new Date()),
		status: observableValue('status', SessionStatus.Untitled),
		modelId: observableValue('modelId', undefined),
		mode: observableValue('mode', undefined),
		loading: observableValue('loading', false),
		isArchived: observableValue('isArchived', false),
		isRead: observableValue('isRead', true),
		lastTurnEnd: observableValue('lastTurnEnd', undefined),
		description: observableValue('description', undefined),
		chats: observableValue('chats', [chat]),
		mainChat: constObservable(chat),
		capabilities: constObservable({ supportsMultipleChats: false }),
	};
}

function makeTask(label: string, command?: string): ITaskEntry {
	return { label, type: 'shell', command: command ?? label };
}

suite('WorkbenchSessionTaskRunner', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let runner: WorkbenchSessionTaskRunner;
	let taskService: ITaskService;
	let ranTasks: { label: string }[];
	let terminatedTasks: Task[];
	let tasksByLabel: Map<string, Task>;
	let workspaceFoldersByUri: Map<string, IWorkspaceFolder>;

	const repoUri = URI.parse('file:///repo');
	const worktreeUri = URI.parse('file:///worktree');

	setup(() => {
		ranTasks = [];
		terminatedTasks = [];
		tasksByLabel = new Map();
		workspaceFoldersByUri = new Map();

		const instantiationService = store.add(new TestInstantiationService());

		taskService = instantiationService.stub(ITaskService, new class extends mock<ITaskService>() {
			override async getTask(...[folder, alias]: Parameters<ITaskService['getTask']>) {
				const label = typeof alias === 'string' ? alias : '';
				return tasksByLabel.get(folder === USER_TASKS_GROUP_KEY ? `user:${label}` : label);
			}
			override async run(task: Task | undefined, options?: ITaskRunOptions) {
				if (task) {
					ranTasks.push({ label: task._label });
					options?.onDidSelectInstance?.(task);
				}
				return undefined;
			}
			override async terminate(task: Task) {
				terminatedTasks.push(task);
				return { success: true, task };
			}
		});

		instantiationService.stub(IWorkspaceContextService, new class extends mock<IWorkspaceContextService>() {
			override getWorkspaceFolder(resource: URI): IWorkspaceFolder | null {
				return workspaceFoldersByUri.get(resource.toString()) ?? null;
			}
		});

		runner = instantiationService.createInstance(WorkbenchSessionTaskRunner);
	});

	function registerMockTask(label: string, folder: URI): InMemoryTask {
		const task = new InMemoryTask(label, { kind: 'inMemory', label }, label, 'inMemory', {}, {});
		tasksByLabel.set(label, task);
		workspaceFoldersByUri.set(folder.toString(), { uri: folder, name: 'folder', index: 0, toResource: () => folder } as IWorkspaceFolder);
		return task;
	}

	test('canRun: false for sessions without a workspace', () => {
		assert.strictEqual(runner.canRun(makeSession()), false);
	});

	test('canRun: false for non-file schemes', () => {
		const session = makeSession({ repository: URI.parse('vscode-vfs://github/owner/repo') });
		assert.strictEqual(runner.canRun(session), false);
	});

	test('canRun: false when no workspace folder is loaded for the path', () => {
		const session = makeSession({ worktree: worktreeUri, repository: repoUri });
		assert.strictEqual(runner.canRun(session), false);
	});

	test('canRun: true for local file sessions with a loaded workspace folder', () => {
		workspaceFoldersByUri.set(worktreeUri.toString(), { uri: worktreeUri, name: 'folder', index: 0, toResource: () => worktreeUri } as IWorkspaceFolder);
		const session = makeSession({ worktree: worktreeUri, repository: repoUri });
		assert.strictEqual(runner.canRun(session), true);
	});

	test('runTask looks up by label and runs via ITaskService', async () => {
		registerMockTask('build', worktreeUri);
		const session = makeSession({ worktree: worktreeUri, repository: repoUri });

		(await runner.runTask(makeTask('build'), session))?.dispose();

		assert.deepStrictEqual(ranTasks, [{ label: 'build' }]);
	});

	test('a user task is resolved in user storage even with a matching workspace label', async () => {
		registerMockTask('build', worktreeUri);
		registerMockTask('user:build', worktreeUri);
		const session = makeSession({ worktree: worktreeUri, repository: repoUri });
		(await runner.runTask(makeTask('build'), session, undefined, 'user'))?.dispose();
		assert.deepStrictEqual(ranTasks, [{ label: 'user:build' }]);
	});

	test('returned handle terminates the task via ITaskService', async () => {
		const task = registerMockTask('build', worktreeUri);
		const session = makeSession({ worktree: worktreeUri, repository: repoUri });

		const handle = await runner.runTask(makeTask('build'), session);
		assert.deepStrictEqual(terminatedTasks, []);

		handle?.dispose();

		assert.deepStrictEqual(terminatedTasks, [task]);
	});

	test('runTask returns a stop handle for the selected instance while execution is pending', async () => {
		const instance = registerMockTask('watch', repoUri).clone();
		const completion = new DeferredPromise<undefined>();
		taskService.run = (_task, options) => {
			options?.onDidSelectInstance?.(instance);
			return completion.p;
		};

		try {
			const handle = await runner.runTask(makeTask('watch'), makeSession({ repository: repoUri }));
			handle?.dispose();
			assert.strictEqual(terminatedTasks[0], instance);
		} finally {
			await completion.complete(undefined);
		}
	});

	test('runTask reports a skipped launch when the workbench selects no instance', async () => {
		registerMockTask('watch', repoUri);
		taskService.run = async () => undefined;

		const handle = await runner.runTask(makeTask('watch'), makeSession({ repository: repoUri }));
		assert.strictEqual(handle, undefined);
	});

	test('runTask is a no-op when task is not registered', async () => {
		workspaceFoldersByUri.set(worktreeUri.toString(), { uri: worktreeUri, name: 'folder', index: 0, toResource: () => worktreeUri } as IWorkspaceFolder);
		const session = makeSession({ worktree: worktreeUri, repository: repoUri });

		await runner.runTask(makeTask('nope'), session);

		assert.strictEqual(ranTasks.length, 0);
	});

	test('runTask uses repository as cwd when worktree is not available', async () => {
		registerMockTask('build', repoUri);
		const session = makeSession({ repository: repoUri });

		(await runner.runTask(makeTask('build'), session))?.dispose();

		assert.deepStrictEqual(ranTasks, [{ label: 'build' }]);
	});

	test('priority is 0 (lowest fallback)', () => {
		assert.strictEqual(runner.priority, 0);
		// Sanity check on Schemas import usage so unused-import doesn't bite.
		assert.strictEqual(Schemas.file, 'file');
	});
});

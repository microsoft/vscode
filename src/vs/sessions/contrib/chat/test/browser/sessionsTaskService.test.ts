/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { FileChangesEvent, FileChangeType, IFileContent, IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryStorageService, IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IJSONEditingService, IJSONValue } from '../../../../../workbench/services/configuration/common/jsonEditing.js';
import { IPreferencesService } from '../../../../../workbench/services/preferences/common/preferences.js';
import { DidChangeUserDataProfileEvent, IUserDataProfileService } from '../../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { INonSessionTaskEntry, SessionsTasksService, ITaskEntry } from '../../browser/sessionsTasksService.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { ChatInteractivity, IChat, ISession, ISessionFolder, ISessionWorkspace, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ISessionTaskRunner, ISessionTaskRunnerRegistry, SessionTaskRunnerRegistry } from '../../browser/sessionTaskRunner.js';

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
		isVirtualWorkspace: false,
	} : undefined;
	const chat: IChat = {
		resource: URI.parse('file:///session'),
		createdAt: new Date(),
		workspace: constObservable(workspace),
		title: observableValue('title', 'session'),
		updatedAt: observableValue('updatedAt', new Date()),
		status: observableValue('status', SessionStatus.Untitled),
		changes: observableValue('changes', []),
		changesets: constObservable([]),
		modelId: observableValue('modelId', undefined),
		modelSource: observableValue('modelSource', undefined),
		mode: observableValue('mode', undefined),
		isArchived: observableValue('isArchived', false),
		isRead: observableValue('isRead', true),
		interactivity: observableValue('interactivity', ChatInteractivity.Full),
		checkpoints: observableValue('checkpoints', undefined),
		lastTurnEnd: observableValue('lastTurnEnd', undefined),
		description: observableValue('description', undefined),
	} satisfies IChat;
	const session = {
		sessionId: 'test:session',
		resource: chat.resource,
		providerId: 'test',
		sessionType: 'background',
		harness: 'copilot',
		environment: 'local',
		application: constObservable({ id: 'vscode', label: 'VS Code' }),
		icon: Codicon.copilot,
		createdAt: chat.createdAt,
		workspace: observableValue('workspace', workspace as ISessionWorkspace | undefined),
		title: chat.title,
		updatedAt: constObservable(chat.updatedAt.get() ?? chat.createdAt),
		status: chat.status,
		modelId: chat.modelId,
		mode: chat.mode,
		loading: observableValue('loading', false),
		isArchived: chat.isArchived,
		isRead: chat.isRead,
		lastTurnEnd: chat.lastTurnEnd,
		description: chat.description,
		chats: observableValue('chats', [chat]),
		mainChat: constObservable(chat),
		capabilities: constObservable({ supportsMultipleChats: false }),
	} satisfies ISession;
	return session;
}

function makeTask(label: string, command?: string, inAgents?: boolean): ITaskEntry {
	return { label, type: 'shell', command: command ?? label, inAgents };
}

function makeNpmTask(label: string, script: string, inAgents?: boolean): ITaskEntry {
	return { label, type: 'npm', script, inAgents };
}

function makeUnsupportedTask(label: string, inAgents?: boolean): ITaskEntry {
	return { label, type: 'gulp', command: label, inAgents };
}

function tasksJsonContent(tasks: ITaskEntry[]): string {
	return JSON.stringify({ version: '2.0.0', tasks });
}

suite('SessionsTasksService', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let service: SessionsTasksService;
	let fileContents: Map<string, string>;
	let jsonEdits: { uri: URI; values: IJSONValue[] }[];
	let ranTasks: { label: string; session: ISession; chat: IChat | undefined }[];
	let storageService: InMemoryStorageService;
	let readFileCalls: URI[];
	let activeWatches: Set<string>;
	let activeFileChangeListeners: number;
	let onDidFilesChange: Emitter<FileChangesEvent>;
	let onDidChangeCurrentProfile: Emitter<DidChangeUserDataProfileEvent>;
	let runnerCanRun: (session: ISession) => boolean;
	let launch: ISessionTaskRunner['runTask'];
	let preferencesService: IPreferencesService & { userSettingsResource: URI };

	const userSettingsUri = URI.parse('file:///user/settings.json');
	const repoUri = URI.parse('file:///repo');
	const worktreeUri = URI.parse('file:///worktree');

	setup(() => {
		fileContents = new Map();
		jsonEdits = [];
		ranTasks = [];
		readFileCalls = [];
		activeWatches = new Set();
		activeFileChangeListeners = 0;
		onDidFilesChange = store.add(new Emitter<FileChangesEvent>());
		onDidChangeCurrentProfile = store.add(new Emitter<DidChangeUserDataProfileEvent>());
		runnerCanRun = () => true;
		launch = async () => Disposable.None;

		const instantiationService = store.add(new TestInstantiationService());

		instantiationService.stub(IFileService, new class extends mock<IFileService>() {
			override async readFile(resource: URI) {
				readFileCalls.push(resource);
				const content = fileContents.get(resource.toString());
				if (content === undefined) {
					throw new Error('file not found');
				}
				return { value: VSBuffer.fromString(content) } as IFileContent;
			}
			override watch(resource: URI) {
				const key = resource.toString();
				activeWatches.add(key);
				return { dispose() { activeWatches.delete(key); } };
			}
			override onDidFilesChange: Event<FileChangesEvent> = listener => {
				activeFileChangeListeners++;
				const disposable = onDidFilesChange.event(listener);
				return toDisposable(() => {
					activeFileChangeListeners--;
					disposable.dispose();
				});
			};
		});

		instantiationService.stub(IUserDataProfileService, new class extends mock<IUserDataProfileService>() {
			override onDidChangeCurrentProfile = onDidChangeCurrentProfile.event;
		});

		instantiationService.stub(IJSONEditingService, new class extends mock<IJSONEditingService>() {
			override async write(resource: URI, values: IJSONValue[], _save: boolean) {
				jsonEdits.push({ uri: resource, values });
			}
		});

		preferencesService = new class extends mock<IPreferencesService>() {
			override userSettingsResource = userSettingsUri;
		};
		instantiationService.stub(IPreferencesService, preferencesService);

		// Real registry with a recording fake runner so we exercise the
		// dispatch path in SessionsTasksService.runTask without pulling in the
		// workbench runner's dependencies.
		const registry = new SessionTaskRunnerRegistry();
		const fakeRunner: ISessionTaskRunner = {
			id: 'fake',
			priority: 0,
			canRun: session => runnerCanRun(session),
			runTask: (task, session, chat, target) => {
				ranTasks.push({ label: task.label, session, chat });
				return launch(task, session, chat, target);
			},
		};
		store.add(registry.register(fakeRunner));
		instantiationService.stub(ISessionTaskRunnerRegistry, registry);

		storageService = store.add(new InMemoryStorageService());
		instantiationService.stub(IStorageService, storageService);

		service = store.add(instantiationService.createInstance(SessionsTasksService));
	});

	// --- getSessionTasks ---

	test('getSessionTasks of two sessions with different folders reads each tasks.json once, however often and in whatever order they are asked', async () => {
		const otherRepo = URI.parse('file:///other');
		fileContents.set('file:///repo/.vscode/tasks.json', tasksJsonContent([makeTask('a', 'a', true)]));
		fileContents.set('file:///other/.vscode/tasks.json', tasksJsonContent([makeTask('b', 'b', true)]));
		const first = makeSession({ repository: repoUri });
		const second = makeSession({ repository: otherRepo });

		const a = service.getSessionTasks(first);
		const b = service.getSessionTasks(second);
		for (let i = 0; i < 5; i++) {
			service.getSessionTasks(first);
			service.getSessionTasks(second);
		}
		await new Promise(resolve => setTimeout(resolve, 0));

		assert.deepStrictEqual({
			a: a.get().map(t => t.task.label),
			b: b.get().map(t => t.task.label),
			sameObservable: service.getSessionTasks(first) === a,
			reads: readFileCalls.map(uri => uri.toString()).sort(),
		}, {
			a: ['a'],
			b: ['b'],
			sameObservable: true,
			reads: [
				'file:///other/.vscode/tasks.json',
				'file:///repo/.vscode/tasks.json',
				'file:///user/tasks.json',
			],
		});
	});

	test('getSessionTasks keeps at most 16 folders watched, evicting the least recently used and keeping the single user tasks.json watcher', async () => {
		const sessions = Array.from({ length: 17 }, (_, i) => makeSession({ repository: URI.parse(`file:///repo${i}`) }));
		for (const session of sessions) {
			service.getSessionTasks(session);
		}
		service.getSessionTasks(sessions[0]);
		await new Promise(resolve => setTimeout(resolve, 0));

		assert.deepStrictEqual([...activeWatches].sort(), [
			'file:///repo0/.vscode/tasks.json',
			...Array.from({ length: 15 }, (_, i) => `file:///repo${i + 2}/.vscode/tasks.json`),
			'file:///user/tasks.json',
		].sort());
	});

	test('getSessionTasks updates the retained observable when its workspace tasks.json changes, without re-reading the user tasks.json', async () => {
		fileContents.set('file:///repo/.vscode/tasks.json', tasksJsonContent([makeTask('a', 'a', true)]));
		fileContents.set('file:///user/tasks.json', tasksJsonContent([makeTask('u', 'u', true)]));
		const tasks = service.getSessionTasks(makeSession({ repository: repoUri }));
		await new Promise(resolve => setTimeout(resolve, 0));
		readFileCalls = [];

		fileContents.set('file:///repo/.vscode/tasks.json', tasksJsonContent([makeTask('a2', 'a2', true)]));
		onDidFilesChange.fire(new FileChangesEvent([{ resource: URI.parse('file:///repo/.vscode/tasks.json'), type: FileChangeType.UPDATED }], false));
		await new Promise(resolve => setTimeout(resolve, 0));

		assert.deepStrictEqual({
			tasks: tasks.get().map(t => `${t.target}:${t.task.label}`),
			reads: readFileCalls.map(uri => uri.toString()),
		}, {
			tasks: ['workspace:a2', 'user:u'],
			reads: ['file:///repo/.vscode/tasks.json'],
		});
	});

	test('getSessionTasks updates all cached folders when the user tasks.json changes, without re-reading workspace tasks.json files', async () => {
		const otherRepo = URI.parse('file:///other');
		fileContents.set('file:///repo/.vscode/tasks.json', tasksJsonContent([makeTask('a', 'a', true)]));
		fileContents.set('file:///other/.vscode/tasks.json', tasksJsonContent([makeTask('b', 'b', true)]));
		fileContents.set('file:///user/tasks.json', tasksJsonContent([makeTask('u', 'u', true)]));
		const a = service.getSessionTasks(makeSession({ repository: repoUri }));
		const b = service.getSessionTasks(makeSession({ repository: otherRepo }));
		await new Promise(resolve => setTimeout(resolve, 0));
		readFileCalls = [];

		fileContents.set('file:///user/tasks.json', tasksJsonContent([makeTask('u2', 'u2', true)]));
		onDidFilesChange.fire(new FileChangesEvent([{ resource: URI.parse('file:///user/tasks.json'), type: FileChangeType.UPDATED }], false));
		await new Promise(resolve => setTimeout(resolve, 0));

		assert.deepStrictEqual({
			a: a.get().map(t => `${t.target}:${t.task.label}`),
			b: b.get().map(t => `${t.target}:${t.task.label}`),
			reads: readFileCalls.map(uri => uri.toString()),
		}, {
			a: ['workspace:a', 'user:u2'],
			b: ['workspace:b', 'user:u2'],
			reads: ['file:///user/tasks.json'],
		});
	});

	test('getSessionTasks follows the user tasks.json of the current profile after a profile switch', async () => {
		fileContents.set('file:///repo/.vscode/tasks.json', tasksJsonContent([makeTask('a', 'a', true)]));
		fileContents.set('file:///other/.vscode/tasks.json', tasksJsonContent([makeTask('b', 'b', true)]));
		fileContents.set('file:///user/tasks.json', tasksJsonContent([makeTask('u', 'u', true)]));
		fileContents.set('file:///profile/tasks.json', tasksJsonContent([makeTask('p', 'p', true)]));
		const a = service.getSessionTasks(makeSession({ repository: repoUri }));
		await new Promise(resolve => setTimeout(resolve, 0));

		preferencesService.userSettingsResource = URI.parse('file:///profile/settings.json');
		onDidChangeCurrentProfile.fire(new class extends mock<DidChangeUserDataProfileEvent>() { });
		const b = service.getSessionTasks(makeSession({ repository: URI.parse('file:///other') }));
		await new Promise(resolve => setTimeout(resolve, 0));
		readFileCalls = [];

		// The previous profile's tasks.json is no longer watched
		fileContents.set('file:///user/tasks.json', tasksJsonContent([makeTask('u2', 'u2', true)]));
		onDidFilesChange.fire(new FileChangesEvent([{ resource: URI.parse('file:///user/tasks.json'), type: FileChangeType.UPDATED }], false));
		await new Promise(resolve => setTimeout(resolve, 0));

		assert.deepStrictEqual({
			a: a.get().map(t => `${t.target}:${t.task.label}`),
			b: b.get().map(t => `${t.target}:${t.task.label}`),
			watches: [...activeWatches].sort(),
			reads: readFileCalls.map(uri => uri.toString()),
		}, {
			a: ['workspace:a', 'user:p'],
			b: ['workspace:b', 'user:p'],
			watches: ['file:///other/.vscode/tasks.json', 'file:///profile/tasks.json', 'file:///repo/.vscode/tasks.json'],
			reads: [],
		});
	});

	test('disposing the service releases all tasks.json watchers and file change listeners', async () => {
		service.getSessionTasks(makeSession({ repository: repoUri }));
		service.getSessionTasks(makeSession({ repository: URI.parse('file:///other') }));
		await new Promise(resolve => setTimeout(resolve, 0));
		const before = { watches: activeWatches.size, listeners: activeFileChangeListeners };

		service.dispose();

		assert.deepStrictEqual({ before, after: { watches: activeWatches.size, listeners: activeFileChangeListeners } }, {
			before: { watches: 3, listeners: 3 },
			after: { watches: 0, listeners: 0 },
		});
	});

	test('getSessionTasks returns tasks with inAgents: true from worktree', async () => {
		const worktreeTasksUri = URI.parse('file:///worktree/.vscode/tasks.json');
		fileContents.set(worktreeTasksUri.toString(), tasksJsonContent([
			makeTask('build', 'npm run build', true),
			makeTask('lint', 'npm run lint', false),
			makeTask('test', 'npm test', true),
			makeNpmTask('watch', 'watch', true),
			makeUnsupportedTask('gulp-task', true),
		]));
		// user tasks.json — empty
		const userTasksUri = URI.from({ scheme: userSettingsUri.scheme, path: '/user/tasks.json' });
		fileContents.set(userTasksUri.toString(), tasksJsonContent([]));

		const session = makeSession({ worktree: worktreeUri, repository: repoUri });
		const obs = service.getSessionTasks(session);

		// Let async refresh settle
		await new Promise(r => setTimeout(r, 10));
		const tasks = obs.get();

		assert.deepStrictEqual(tasks.map(t => t.task.label), ['build', 'test', 'watch', 'gulp-task']);
	});

	test('getSessionTasks reads from a chat workspace', async () => {
		const chatWorktree = URI.parse('file:///chat-worktree');
		const chatTasksUri = URI.parse('file:///chat-worktree/.vscode/tasks.json');
		fileContents.set(chatTasksUri.toString(), tasksJsonContent([
			makeTask('chat-build', 'npm run build', true),
		]));
		const userTasksUri = URI.from({ scheme: userSettingsUri.scheme, path: '/user/tasks.json' });
		fileContents.set(userTasksUri.toString(), tasksJsonContent([]));
		const chat = makeSession({ worktree: chatWorktree, repository: URI.parse('file:///chat-repo') }).mainChat.get();

		const tasks = service.getSessionTasks(chat);
		await new Promise(r => setTimeout(r, 10));

		assert.deepStrictEqual({
			labels: tasks.get().map(task => task.task.label),
			workspaceRead: readFileCalls.some(resource => resource.toString() === chatTasksUri.toString()),
		}, {
			labels: ['chat-build'],
			workspaceRead: true,
		});
	});

	test('getSessionTasks returns empty array when no worktree', async () => {
		const session = makeSession({ repository: repoUri });
		const obs = service.getSessionTasks(session);

		await new Promise(r => setTimeout(r, 10));
		assert.deepStrictEqual(obs.get(), []);
	});

	test('getSessionTasks reads from repository when no worktree', async () => {
		const repoTasksUri = URI.parse('file:///repo/.vscode/tasks.json');
		fileContents.set(repoTasksUri.toString(), tasksJsonContent([
			makeTask('serve', 'npm run serve', true),
			makeTask('lint', 'npm run lint', false),
		]));
		const userTasksUri = URI.from({ scheme: userSettingsUri.scheme, path: '/user/tasks.json' });
		fileContents.set(userTasksUri.toString(), tasksJsonContent([]));

		const session = makeSession({ repository: repoUri });
		const obs = service.getSessionTasks(session);

		await new Promise(r => setTimeout(r, 10));
		assert.deepStrictEqual(obs.get().map(t => t.task.label), ['serve']);
	});

	test('getSessionTasks does not re-read files on repeated calls for the same folder', async () => {
		const worktreeTasksUri = URI.parse('file:///worktree/.vscode/tasks.json');
		const userTasksUri = URI.from({ scheme: userSettingsUri.scheme, path: '/user/tasks.json' });
		fileContents.set(worktreeTasksUri.toString(), tasksJsonContent([
			makeTask('build', 'npm run build', true),
		]));
		fileContents.set(userTasksUri.toString(), tasksJsonContent([]));

		const session = makeSession({ worktree: worktreeUri, repository: repoUri });

		// Call getSessionTasks multiple times for the same session/folder
		service.getSessionTasks(session);
		service.getSessionTasks(session);
		service.getSessionTasks(session);

		await new Promise(r => setTimeout(r, 10));

		// _refreshSessionTasks reads two files (workspace + user tasks.json).
		// If refresh triggered more than once, we'd see > 2 reads.
		assert.strictEqual(readFileCalls.length, 2, 'should read files only once (no duplicate refresh)');
	});

	test('getSessionTasks skips workspace tasks when repository URI has no path', async () => {
		const userTasksUri = URI.from({ scheme: userSettingsUri.scheme, path: '/user/tasks.json' });
		fileContents.set(userTasksUri.toString(), tasksJsonContent([
			makeTask('userTask', 'npm run user', true),
		]));

		const session = makeSession({ repository: URI.parse('unknown://workspace') });
		const obs = service.getSessionTasks(session);

		await new Promise(r => setTimeout(r, 10));
		assert.deepStrictEqual(obs.get(), [{ task: makeTask('userTask', 'npm run user', true), target: 'user' }]);
	});

	// --- getNonSessionTasks ---

	test('getNonSessionTasks returns only tasks without inAgents', async () => {
		const worktreeTasksUri = URI.parse('file:///worktree/.vscode/tasks.json');
		fileContents.set(worktreeTasksUri.toString(), tasksJsonContent([
			makeTask('build', 'npm run build', true),
			makeTask('lint', 'npm run lint', false),
			makeTask('test', 'npm test'),
			makeNpmTask('watch', 'watch', false),
			makeUnsupportedTask('gulp-task', false),
		]));
		const userTasksUri = URI.from({ scheme: userSettingsUri.scheme, path: '/user/tasks.json' });
		fileContents.set(userTasksUri.toString(), tasksJsonContent([]));

		const session = makeSession({ worktree: worktreeUri, repository: repoUri });
		const nonSessionTasks = await service.getNonSessionTasks(session);

		assert.deepStrictEqual(nonSessionTasks.map(t => t.task.label), ['lint', 'test', 'watch', 'gulp-task']);
	});

	test('getNonSessionTasks reads from repository when no worktree', async () => {
		const repoTasksUri = URI.parse('file:///repo/.vscode/tasks.json');
		fileContents.set(repoTasksUri.toString(), tasksJsonContent([
			makeTask('build', 'npm run build', true),
			makeTask('lint', 'npm run lint', false),
		]));
		const userTasksUri = URI.from({ scheme: userSettingsUri.scheme, path: '/user/tasks.json' });
		fileContents.set(userTasksUri.toString(), tasksJsonContent([]));

		const session = makeSession({ repository: repoUri });
		const nonSessionTasks = await service.getNonSessionTasks(session);

		assert.deepStrictEqual(nonSessionTasks.map(t => t.task.label), ['lint']);
	});

	test('getNonSessionTasks preserves the source target for workspace and user tasks', async () => {
		const worktreeTasksUri = URI.parse('file:///worktree/.vscode/tasks.json');
		const userTasksUri = URI.from({ scheme: userSettingsUri.scheme, path: '/user/tasks.json' });
		fileContents.set(worktreeTasksUri.toString(), tasksJsonContent([
			makeTask('workspaceTask', 'npm run workspace'),
		]));
		fileContents.set(userTasksUri.toString(), tasksJsonContent([
			makeTask('userTask', 'npm run user'),
		]));

		const session = makeSession({ worktree: worktreeUri, repository: repoUri });
		const nonSessionTasks = await service.getNonSessionTasks(session);

		assert.deepStrictEqual(nonSessionTasks, [
			{ task: { label: 'workspaceTask', type: 'shell', command: 'npm run workspace' }, target: 'workspace' },
			{ task: { label: 'userTask', type: 'shell', command: 'npm run user' }, target: 'user' },
		] satisfies INonSessionTaskEntry[]);
	});

	test('getNonSessionTasks skips workspace tasks when repository URI has no path', async () => {
		const userTasksUri = URI.from({ scheme: userSettingsUri.scheme, path: '/user/tasks.json' });
		fileContents.set(userTasksUri.toString(), tasksJsonContent([
			makeTask('userTask', 'npm run user'),
		]));

		const session = makeSession({ repository: URI.parse('unknown://workspace') });
		const nonSessionTasks = await service.getNonSessionTasks(session);

		assert.deepStrictEqual(nonSessionTasks, [
			{ task: { label: 'userTask', type: 'shell', command: 'npm run user' }, target: 'user' },
		] satisfies INonSessionTaskEntry[]);
	});

	test('user task operations are skipped when user settings URI has no path', async () => {
		preferencesService.userSettingsResource = URI.parse('test://settings');

		const session = makeSession({ repository: repoUri });
		const task = await service.createAndAddTask(undefined, 'npm run dev', session, 'user');
		const nonSessionTasks = await service.getNonSessionTasks(session);

		assert.deepStrictEqual({ task, nonSessionTasks, jsonEdits }, { task: undefined, nonSessionTasks: [], jsonEdits: [] });
	});

	// --- addTaskToSessions ---

	test('addTaskToSessions writes inAgents: true to the matching task index', async () => {
		const worktreeTasksUri = URI.parse('file:///worktree/.vscode/tasks.json');
		fileContents.set(worktreeTasksUri.toString(), tasksJsonContent([
			makeTask('build', 'npm run build'),
			makeTask('test', 'npm test'),
		]));

		const session = makeSession({ worktree: worktreeUri, repository: repoUri });
		const task = makeTask('test', 'npm test');
		await service.addTaskToSessions(task, session, 'workspace');

		assert.strictEqual(jsonEdits.length, 1);
		assert.deepStrictEqual(jsonEdits[0].values, [{ path: ['tasks', 1, 'inAgents'], value: true }]);
	});

	test('addTaskToSessions does nothing when task label not found', async () => {
		const worktreeTasksUri = URI.parse('file:///worktree/.vscode/tasks.json');
		fileContents.set(worktreeTasksUri.toString(), tasksJsonContent([
			makeTask('build', 'npm run build'),
		]));

		const session = makeSession({ worktree: worktreeUri, repository: repoUri });
		await service.addTaskToSessions(makeTask('nonexistent'), session, 'workspace');

		assert.strictEqual(jsonEdits.length, 0);
	});

	test('addTaskToSessions writes to repository and does not commit when no worktree', async () => {
		const repoTasksUri = URI.parse('file:///repo/.vscode/tasks.json');
		fileContents.set(repoTasksUri.toString(), tasksJsonContent([
			makeTask('build', 'npm run build'),
			makeTask('test', 'npm test'),
		]));

		const session = makeSession({ repository: repoUri });
		await service.addTaskToSessions(makeTask('test', 'npm test'), session, 'workspace');

		assert.strictEqual(jsonEdits.length, 1);
		assert.strictEqual(jsonEdits[0].uri.toString(), repoTasksUri.toString());
		assert.deepStrictEqual(jsonEdits[0].values, [{ path: ['tasks', 1, 'inAgents'], value: true }]);
	});

	test('addTaskToSessions updates runOptions when provided', async () => {
		const worktreeTasksUri = URI.parse('file:///worktree/.vscode/tasks.json');
		fileContents.set(worktreeTasksUri.toString(), tasksJsonContent([
			makeTask('build', 'npm run build'),
		]));

		const session = makeSession({ worktree: worktreeUri, repository: repoUri });
		await service.addTaskToSessions(makeTask('build', 'npm run build'), session, 'workspace', { runOn: 'worktreeCreated' });

		assert.deepStrictEqual(jsonEdits[0].values, [
			{ path: ['tasks', 0, 'inAgents'], value: true },
			{ path: ['tasks', 0, 'runOptions'], value: { runOn: 'worktreeCreated' } },
		]);
	});

	test('addTaskToSessions clears runOptions when default is requested', async () => {
		const worktreeTasksUri = URI.parse('file:///worktree/.vscode/tasks.json');
		fileContents.set(worktreeTasksUri.toString(), tasksJsonContent([
			{ ...makeTask('build', 'npm run build'), runOptions: { runOn: 'worktreeCreated' } },
		]));

		const session = makeSession({ worktree: worktreeUri, repository: repoUri });
		await service.addTaskToSessions(makeTask('build', 'npm run build'), session, 'workspace', { runOn: 'default' });

		assert.deepStrictEqual(jsonEdits[0].values, [
			{ path: ['tasks', 0, 'inAgents'], value: true },
			{ path: ['tasks', 0, 'runOptions'], value: undefined },
		]);
	});

	// --- createAndAddTask ---

	test('createAndAddTask writes new task with inAgents: true', async () => {
		const worktreeTasksUri = URI.parse('file:///worktree/.vscode/tasks.json');
		fileContents.set(worktreeTasksUri.toString(), tasksJsonContent([
			makeTask('existing', 'echo hi'),
		]));

		const session = makeSession({ worktree: worktreeUri, repository: repoUri });
		await service.createAndAddTask(undefined, 'npm run dev', session, 'workspace');

		assert.strictEqual(jsonEdits.length, 1);
		const edit = jsonEdits[0];
		assert.strictEqual(edit.uri.toString(), worktreeTasksUri.toString());
		const tasksValue = edit.values.find(v => v.path[0] === 'tasks');
		assert.ok(tasksValue);
		const tasks = tasksValue!.value as ITaskEntry[];
		assert.strictEqual(tasks.length, 2);
		assert.strictEqual(tasks[1].label, 'npm run dev');
		assert.strictEqual(tasks[1].inAgents, true);
	});

	test('createAndAddTask writes to repository and does not commit when no worktree', async () => {
		const repoTasksUri = URI.parse('file:///repo/.vscode/tasks.json');
		fileContents.set(repoTasksUri.toString(), tasksJsonContent([
			makeTask('existing', 'echo hi'),
		]));

		const session = makeSession({ repository: repoUri });
		await service.createAndAddTask(undefined, 'npm run dev', session, 'workspace');

		assert.strictEqual(jsonEdits.length, 1);
		assert.strictEqual(jsonEdits[0].uri.toString(), repoTasksUri.toString());
		const tasksValue = jsonEdits[0].values.find(v => v.path[0] === 'tasks');
		assert.ok(tasksValue);
		const tasks = tasksValue!.value as ITaskEntry[];
		assert.strictEqual(tasks.length, 2);
		assert.strictEqual(tasks[1].label, 'npm run dev');
		assert.strictEqual(tasks[1].inAgents, true);
	});

	test('createAndAddTask writes worktreeCreated run option when requested', async () => {
		const worktreeTasksUri = URI.parse('file:///worktree/.vscode/tasks.json');
		fileContents.set(worktreeTasksUri.toString(), tasksJsonContent([]));

		const session = makeSession({ worktree: worktreeUri, repository: repoUri });
		await service.createAndAddTask(undefined, 'npm run dev', session, 'workspace', { runOn: 'worktreeCreated' });

		assert.strictEqual(jsonEdits.length, 1);
		const tasksValue = jsonEdits[0].values.find(v => v.path[0] === 'tasks');
		assert.ok(tasksValue);
		const tasks = tasksValue!.value as ITaskEntry[];
		assert.deepStrictEqual(tasks[0].runOptions, { runOn: 'worktreeCreated' });
	});

	test('createAndAddTask writes a custom label when provided', async () => {
		const worktreeTasksUri = URI.parse('file:///worktree/.vscode/tasks.json');
		fileContents.set(worktreeTasksUri.toString(), tasksJsonContent([]));

		const session = makeSession({ worktree: worktreeUri, repository: repoUri });
		await service.createAndAddTask('Start Dev Server', 'npm run dev', session, 'workspace');

		assert.strictEqual(jsonEdits.length, 1);
		const tasksValue = jsonEdits[0].values.find(v => v.path[0] === 'tasks');
		assert.ok(tasksValue);
		const tasks = tasksValue!.value as ITaskEntry[];
		assert.strictEqual(tasks[0].label, 'Start Dev Server');
		assert.strictEqual(tasks[0].command, 'npm run dev');
	});

	// --- removeTask ---

	test('removeTask deletes the matching task entry', async () => {
		const worktreeTasksUri = URI.parse('file:///worktree/.vscode/tasks.json');
		fileContents.set(worktreeTasksUri.toString(), tasksJsonContent([
			makeTask('build', 'npm run build', true),
			makeTask('test', 'npm test', true),
			makeTask('lint', 'npm run lint'),
		]));

		const session = makeSession({ worktree: worktreeUri, repository: repoUri });
		await service.removeTask('test', session, 'workspace');

		assert.strictEqual(jsonEdits.length, 1);
		assert.deepStrictEqual(jsonEdits[0].values, [{
			path: ['tasks'],
			value: [
				makeTask('build', 'npm run build', true),
				{ label: 'lint', type: 'shell', command: 'npm run lint' },
			],
		}]);
	});

	// --- updateTask ---

	test('updateTask replaces an existing task in place', async () => {
		const worktreeTasksUri = URI.parse('file:///worktree/.vscode/tasks.json');
		fileContents.set(worktreeTasksUri.toString(), tasksJsonContent([
			makeTask('build', 'npm run build', true),
			makeTask('test', 'npm test', true),
		]));

		const session = makeSession({ worktree: worktreeUri, repository: repoUri });
		await service.updateTask('test', {
			label: 'Test Changed',
			type: 'shell',
			command: 'pnpm test',
			inAgents: true,
			runOptions: { runOn: 'worktreeCreated' }
		}, session, 'workspace', 'workspace');

		assert.strictEqual(jsonEdits.length, 1);
		assert.deepStrictEqual(jsonEdits[0].values, [{
			path: ['tasks'],
			value: [
				makeTask('build', 'npm run build', true),
				{
					label: 'Test Changed',
					type: 'shell',
					command: 'pnpm test',
					inAgents: true,
					runOptions: { runOn: 'worktreeCreated' }
				}
			]
		}]);
	});

	test('updateTask moves a task between workspace and user storage', async () => {
		const worktreeTasksUri = URI.parse('file:///worktree/.vscode/tasks.json');
		const userTasksUri = URI.from({ scheme: userSettingsUri.scheme, path: '/user/tasks.json' });
		fileContents.set(worktreeTasksUri.toString(), tasksJsonContent([
			makeTask('build', 'npm run build', true),
		]));
		fileContents.set(userTasksUri.toString(), tasksJsonContent([
			makeTask('userExisting', 'npm run user', true),
		]));

		const session = makeSession({ worktree: worktreeUri, repository: repoUri });
		await service.updateTask('build', {
			label: 'Build Changed',
			type: 'shell',
			command: 'pnpm build',
			inAgents: true,
		}, session, 'workspace', 'user');

		assert.strictEqual(jsonEdits.length, 2);
		assert.deepStrictEqual(jsonEdits[0], {
			uri: worktreeTasksUri,
			values: [{
				path: ['tasks'],
				value: []
			}]
		});
		assert.deepStrictEqual(jsonEdits[1], {
			uri: userTasksUri,
			values: [
				{ path: ['version'], value: '2.0.0' },
				{
					path: ['tasks'],
					value: [
						makeTask('userExisting', 'npm run user', true),
						{
							label: 'Build Changed',
							type: 'shell',
							command: 'pnpm build',
							inAgents: true,
						}
					]
				}
			]
		});
	});

	// --- pinned task ---

	test('getPinnedTaskLabel returns undefined when no task is pinned', () => {
		const obs = service.getPinnedTaskLabel(repoUri);
		assert.strictEqual(obs.get(), undefined);
	});

	test('setPinnedTaskLabel stores and clears the pinned task label', () => {
		const obs = service.getPinnedTaskLabel(repoUri);

		service.setPinnedTaskLabel(repoUri, 'build');
		assert.strictEqual(obs.get(), 'build');

		service.setPinnedTaskLabel(repoUri, undefined);
		assert.strictEqual(obs.get(), undefined);
	});

	test('updateTask keeps the pinned task in sync when the label changes', async () => {
		const worktreeTasksUri = URI.parse('file:///worktree/.vscode/tasks.json');
		fileContents.set(worktreeTasksUri.toString(), tasksJsonContent([
			makeTask('build', 'npm run build', true),
		]));
		service.setPinnedTaskLabel(repoUri, 'build');

		const session = makeSession({ worktree: worktreeUri, repository: repoUri });
		await service.updateTask('build', {
			label: 'build:watch',
			type: 'shell',
			command: 'npm run watch',
			inAgents: true,
		}, session, 'workspace', 'workspace');

		assert.strictEqual(service.getPinnedTaskLabel(repoUri).get(), 'build:watch');
	});

	test('removeTask clears the pinned task when deleting the pinned entry', async () => {
		const worktreeTasksUri = URI.parse('file:///worktree/.vscode/tasks.json');
		fileContents.set(worktreeTasksUri.toString(), tasksJsonContent([
			makeTask('build', 'npm run build', true),
		]));
		service.setPinnedTaskLabel(repoUri, 'build');

		const session = makeSession({ worktree: worktreeUri, repository: repoUri });
		await service.removeTask('build', session, 'workspace');

		assert.strictEqual(service.getPinnedTaskLabel(repoUri).get(), undefined);
	});

	// --- runTask ---

	test('regular runs follow the chat repository and worktree setup does not replace them', async () => {
		const session = makeSession({ repository: URI.file('/other') });
		const chat = makeSession({ repository: repoUri, worktree: worktreeUri }).mainChat.get();
		const lastRun = service.getLastRunTask(repoUri);
		service.setPinnedTaskLabel(repoUri, 'dev');
		await service.runTask({ task: makeTask('dev'), target: 'workspace' }, session, chat);
		await service.runTask({ task: makeTask('test'), target: 'user' }, session, chat);
		await service.runTask({ task: { label: 'install', runOptions: { runOn: 'worktreeCreated' } }, target: 'workspace' }, session, chat);

		assert.deepStrictEqual([
			lastRun.get(), service.getPinnedTaskLabel(repoUri).get(), service.getLastRunTask(URI.file('/other')).get(),
		], [{ label: 'test', target: 'user' }, 'dev', undefined]);
	});

	test('late completions and skipped launches do not replace the most recent successful choice', async () => {
		const session = makeSession({ repository: repoUri });
		const pending = new DeferredPromise<void>();
		launch = async () => {
			await pending.p;
			return Disposable.None;
		};
		const slow = service.runTask({ task: makeTask('dev'), target: 'workspace' }, session);
		launch = async () => Disposable.None;
		await service.runTask({ task: makeTask('dev'), target: 'user' }, session);
		await pending.complete();
		await slow;
		launch = async () => undefined;
		await service.runTask({ task: makeTask('missing'), target: 'workspace' }, session);
		assert.deepStrictEqual(service.getLastRunTask(repoUri).get(), { label: 'dev', target: 'user' });
	});

	test('runTask delegates to the registry runner', async () => {
		const session = makeSession({ worktree: worktreeUri, repository: repoUri });
		const chat = session.mainChat.get();

		await service.runTask({ task: makeTask('build', 'npm run build'), target: 'workspace' }, session, chat);

		assert.strictEqual(ranTasks.length, 1);
		assert.strictEqual(ranTasks[0].label, 'build');
		assert.strictEqual(ranTasks[0].session, session);
		assert.strictEqual(ranTasks[0].chat, chat);
	});

	test('runTask is a no-op when no runner claims the session', async () => {
		runnerCanRun = () => false;
		const session = makeSession({ worktree: worktreeUri, repository: repoUri });

		await service.runTask({ task: makeTask('build', 'npm run build'), target: 'workspace' }, session);

		assert.strictEqual(ranTasks.length, 0);
	});
});

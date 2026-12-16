/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { autorun, constObservable, IObservable, observableValue } from '../../../../../base/common/observable.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IFileContent, IFileService, IFileStatWithMetadata, IFileSystemProviderRegistrationEvent } from '../../../../../platform/files/common/files.js';
import { IGitCommitOptions, ILocalGitService, NullLocalGitService } from '../../../../../platform/git/common/localGitService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotification, INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IPromptsService } from '../../../../../workbench/contrib/chat/common/promptSyntax/service/promptsService.js';
import { SessionsAICustomizationWorkspaceService } from '../../browser/aiCustomizationWorkspaceService.js';
import { IChat, ISession, ISessionWorkspace } from '../../../../../workbench/services/sessions/common/session.js';
import { focusedSessionHostServiceOf, ITestSessionWithChat } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsProvider } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { INewSessionComposer, INewSessionComposerService } from '../../../../../workbench/contrib/sessions/browser/newSessionComposerService.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { SessionsActiveChatSessionService } from '../../browser/activeChatSessionService.js';
import { ISessionHost, ISessionHostService } from '../../../../../workbench/services/sessions/browser/sessionHost.js';

interface ICreateServiceOptions {
	readonly activeSession?: IObservable<ITestSessionWithChat | undefined>;
	readonly hosts?: readonly ISessionHost[];
	readonly getProvider?: (providerId: string, sessionId?: string) => ISessionsProvider | undefined;
	readonly composer?: INewSessionComposer;
	readonly getSession?: (resource: URI) => ISession | undefined;
	readonly getSessionForChatResource?: (resource: URI) => { session: ISession; chat: IChat } | undefined;
	readonly localGitService?: Partial<ILocalGitService>;
	readonly configurationService?: Partial<IConfigurationService>;
	readonly logService?: Partial<ILogService>;
	readonly fileService?: Partial<IFileService>;
	readonly notificationService?: Partial<INotificationService>;
}

suite('SessionsAICustomizationWorkspaceService', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function createService(options: ICreateServiceOptions = {}): SessionsAICustomizationWorkspaceService {
		return new SessionsAICustomizationWorkspaceService(
			new SessionsActiveChatSessionService(
				focusedSessionHostServiceOf(options.activeSession ?? constObservable(undefined)),
				upcastPartial<INewSessionComposerService>({ getComposer: () => options.composer }),
				upcastPartial<ISessionsManagementService>({
					getSession: options.getSession ?? (() => undefined),
					getSessionForChatResource: options.getSessionForChatResource ?? (() => undefined),
				}),
				new class extends mock<ISessionsProvidersService>() {
					override getProvider<T extends ISessionsProvider>(providerId: string, sessionId?: string): T | undefined {
						return options.getProvider?.(providerId, sessionId) as T | undefined;
					}
				}(),
				upcastPartial<ISessionHostService>({ hosts: constObservable(options.hosts ?? []) }),
			),
			upcastPartial<IInstantiationService>({}),
			upcastPartial<IPromptsService>({}),
			upcastPartial<ILocalGitService>(options.localGitService ?? {}),
			upcastPartial<IConfigurationService>({ getValue: () => undefined, ...options.configurationService }),
			upcastPartial<ILogService>(options.logService ?? {}),
			upcastPartial<IFileService>({ hasProvider: () => true, onDidChangeFileSystemProviderRegistrations: Event.None, ...options.fileService }),
			upcastPartial<INotificationService>(options.notificationService ?? {}),
			upcastPartial<ILabelService>({}),
		);
	}

	test('uses the repository label for virtual workspaces', () => {
		const activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', undefined);
		const service = createService({ activeSession });
		const labels = [service.activeProjectLabel.get()];

		activeSession.set(createActiveSession({
			uri: URI.file('/workspace'),
			label: 'workspace',
			folders: [{
				root: URI.file('/workspace'),
				workingDirectory: URI.file('/workspace'),
				name: 'workspace',
				description: undefined,
			}],
			icon: { id: 'folder' },
			requiresWorkspaceTrust: true,
			isVirtualWorkspace: false,
		}), undefined);
		labels.push(service.activeProjectLabel.get());

		activeSession.set(createActiveSession({
			uri: URI.parse('github-remote-file://github/microsoft/vscode/HEAD'),
			label: 'microsoft/vscode',
			folders: [{
				root: URI.parse('github-remote-file://github/microsoft/vscode/HEAD'),
				workingDirectory: URI.parse('github-remote-file://github/microsoft/vscode/HEAD'),
				name: 'HEAD',
				description: undefined,
			}],
			icon: { id: 'repo' },
			requiresWorkspaceTrust: false,
			isVirtualWorkspace: true,
		}), undefined);
		labels.push(service.activeProjectLabel.get());

		assert.deepStrictEqual(labels, [undefined, 'workspace', 'microsoft/vscode']);
	});

	test('separates harness, workspace, and environment labels', () => {
		const activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', createActiveSession({
			uri: URI.file('/workspace'),
			label: 'workspace',
			folders: [{
				root: URI.file('/workspace'),
				workingDirectory: URI.file('/workspace'),
				name: 'vscode',
				description: undefined,
			}],
			icon: { id: 'folder' },
			requiresWorkspaceTrust: true,
			isVirtualWorkspace: false,
		}, {
			sessionId: 'session',
			providerId: 'cloud',
			harness: 'copilot',
			environment: 'cloud',
		}));
		const provider = upcastPartial<ISessionsProvider>({
			environment: { id: 'cloud', label: 'Cloud' },
			getHarnessPresentation: harness => harness === 'copilot' ? { label: 'Copilot', icon: { id: 'copilot' } } : undefined,
		});
		const service = createService({ activeSession, getProvider: () => provider });

		assert.deepStrictEqual(service.activeTargetLabels.get(), {
			harness: 'Copilot',
			workspace: 'vscode',
			environment: 'Cloud',
		});
	});

	test('requires a bound target even when the composer already names a remote environment', () => {
		const activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', undefined);
		const messages: Parameters<INotificationService['info']>[0][] = [];
		const service = createService({
			activeSession,
			notificationService: { info: message => { messages.push(message); } },
			composer: upcastPartial<INewSessionComposer>({
				targetLabels: constObservable({ harness: 'Copilot', environment: 'Remote Host' }),
			}),
		});
		const before = service.ensureCustomizationTarget();
		const draft = createActiveSession(undefined, { resource: URI.parse('remote-host-copilotcli:/workspaceless-chat') });
		activeSession.set(draft, undefined);
		const workspaceless = service.ensureCustomizationTarget();
		const explicitDraft = service.ensureCustomizationTarget(draft.resource);
		activeSession.set(undefined, undefined);
		const cleared = service.ensureCustomizationTarget();
		assert.deepStrictEqual({ before, workspaceless, explicitDraft, cleared, messages }, {
			before: false, workspaceless: true, explicitDraft: true, cleared: false,
			messages: Array(2).fill('Choose a workspace or a chat before managing customizations.'),
		});
	});

	test('accepts explicit existing sessions and chats without falling back from an invalid explicit target', () => {
		const session = createActiveSession(undefined, { resource: URI.parse('remote-host-copilotcli:/existing') });
		const chat = upcastPartial<IChat>({ resource: URI.parse('other-chat://host/opaque'), workspace: constObservable(undefined) });
		const activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', undefined);
		const messages: Parameters<INotificationService['info']>[0][] = [];
		const service = createService({
			activeSession,
			notificationService: { info: message => { messages.push(message); } },
			getSession: resource => isEqual(resource, session.resource) ? session : undefined,
			getSessionForChatResource: resource => isEqual(resource, chat.resource) ? { session, chat } : undefined,
		});
		const explicitSession = service.ensureCustomizationTarget(session.resource);
		const explicitChat = service.ensureCustomizationTarget(chat.resource);
		activeSession.set(session, undefined);
		const invalid = service.ensureCustomizationTarget(URI.parse('unknown:/stale'));
		assert.deepStrictEqual({ explicitSession, explicitChat, invalid, messages }, {
			explicitSession: true, explicitChat: true, invalid: false,
			messages: ['Choose a workspace or a chat before managing customizations.'],
		});
	});

	test('pins the opening draft and its workspace until the dialog binding is cleared', () => {
		const first = createActiveSession(createWorkspace('/first', 'First'), { resource: URI.parse('first:/draft') });
		const second = createActiveSession(createWorkspace('/second', 'Second'), { resource: URI.parse('second:/draft') });
		const activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', first);
		const service = createService({ activeSession });
		service.setActiveSessionResource(first.resource);
		activeSession.set(second, undefined);
		const pinned = { root: service.activeProjectRoot.get()?.path, workspace: service.activeProjectLabel.get() };
		service.setActiveSessionResource(undefined);
		assert.deepStrictEqual({ pinned, current: { root: service.activeProjectRoot.get()?.path, workspace: service.activeProjectLabel.get() } }, {
			pinned: { root: '/first', workspace: 'First' },
			current: { root: '/second', workspace: 'Second' },
		});
	});

	test('resolves a nonfocused unpublished draft and pins its own workspace instead of the focused host', () => {
		const focused = createActiveSession(createWorkspace('/focused', 'Focused'), { resource: URI.parse('local:/focused') });
		const draft = createActiveSession(createWorkspace('/remote', 'Remote'), { resource: URI.parse('remote-copilot:/draft'), environment: 'Remote Host' });
		const chat = upcastPartial<IChat>({ resource: URI.parse('remote-copilot:/draft-chat'), workspace: constObservable(createWorkspace('/chat', 'Chat')) });
		const host = upcastPartial<ISessionHost>({ session: constObservable(draft), chat: constObservable(chat) });
		const service = createService({ activeSession: constObservable(focused), hosts: [host] });
		const accepted = [draft.resource, draft.mainChat.get().resource, chat.resource].map(resource => service.ensureCustomizationTarget(resource));
		service.setActiveSessionResource(chat.resource);
		assert.deepStrictEqual({ accepted, root: service.activeProjectRoot.get()?.path, labels: service.activeTargetLabels.get() }, {
			accepted: [true, true, true],
			root: '/chat',
			labels: { harness: 'Other Harness', workspace: 'Chat', environment: 'Remote Host' },
		});
	});

	test('uses new-session picker labels before a draft exists', () => {
		const targetLabels = {
			harness: 'Copilot',
			workspace: 'vscode',
			environment: 'Cloud',
			projectRoot: URI.file('/vscode'),
		};
		const service = createService({
			composer: upcastPartial<INewSessionComposer>({ targetLabels: constObservable(targetLabels) }),
		});

		assert.deepStrictEqual({
			root: service.activeProjectRoot.get()?.path,
			project: service.activeProjectLabel.get(),
			target: service.activeTargetLabels.get(),
		}, {
			root: '/vscode',
			project: 'vscode',
			target: { harness: 'Copilot', workspace: 'vscode', environment: 'Cloud' },
		});
	});

	test('does not use new-session labels for a workspace-less existing session', () => {
		const session = createActiveSession(undefined, {
			resource: URI.parse('test:/quick-chat'),
			sessionId: 'quick-chat',
			providerId: 'local',
			harness: 'claude',
			environment: 'local',
		});
		const provider = upcastPartial<ISessionsProvider>({
			environment: { id: 'local', label: 'This Computer' },
			getHarnessPresentation: () => ({ label: 'Claude', icon: { id: 'claude' } }),
		});
		const service = createService({
			activeSession: constObservable(session),
			getProvider: () => provider,
			composer: upcastPartial<INewSessionComposer>({
				targetLabels: constObservable({ harness: 'Copilot', workspace: 'unrelated', environment: 'Cloud' }),
			}),
		});

		assert.deepStrictEqual({
			project: service.activeProjectLabel.get(),
			target: service.activeTargetLabels.get(),
		}, {
			project: undefined,
			target: { harness: 'Claude', workspace: undefined, environment: 'This Computer' },
		});
	});

	test('uses an explicit customization session without a focused session', () => {
		const target = createActiveSession(createWorkspace('/target', 'target'), {
			resource: URI.parse('test:/target'),
			sessionId: 'target',
			providerId: 'claude',
			harness: 'claude',
			environment: 'remote',
		});
		const providers = new Map<string, ISessionsProvider>([
			['claude', upcastPartial<ISessionsProvider>({
				environment: { id: 'remote', label: 'devbox-1' },
				getHarnessPresentation: () => ({ label: 'Claude', icon: { id: 'claude' } }),
			})],
		]);
		const service = createService({
			getProvider: providerId => providers.get(providerId),
			getSession: resource => resource.toString() === target.resource.toString() ? target : undefined,
		});
		service.setActiveSessionResource(target.resource);

		assert.deepStrictEqual(service.activeTargetLabels.get(), {
			harness: 'Claude',
			workspace: 'target',
			environment: 'devbox-1',
		});
		assert.strictEqual(service.activeProjectRoot.get()?.path, '/target');
	});

	test('uses only a project root the window can read, once it can', () => {
		const registered = new Set(['file']);
		const registrations = new Emitter<IFileSystemProviderRegistrationEvent>();
		const session = observableValue<ITestSessionWithChat | undefined>('session', undefined);
		const service = createService({
			activeSession: session,
			fileService: { hasProvider: resource => registered.has(resource.scheme), onDidChangeFileSystemProviderRegistrations: registrations.event },
		});
		const roots: (string | undefined)[] = [];
		const observer = autorun(reader => { roots.push(service.activeProjectRoot.read(reader)?.toString()); });
		const open = (uri: string) => {
			const root = URI.parse(uri);
			session.set(createActiveSession({ ...createWorkspace('/unused', 'vscode'), uri: root, folders: [{ root, workingDirectory: root, name: 'vscode', description: undefined }] }), undefined);
		};

		open('https://github.com/microsoft/vscode');
		open('github-remote-file://github/microsoft/vscode/HEAD');
		registered.add('github-remote-file');
		registrations.fire({ added: true, scheme: 'github-remote-file' });
		open('file:///workspace');
		observer.dispose();
		registrations.dispose();

		assert.deepStrictEqual(roots, [undefined, 'github-remote-file://github/microsoft/vscode/HEAD', 'file:///workspace']);
	});

	test('uses the explicit chat harness and workspace', () => {
		const focused = createActiveSession(createWorkspace('/focused', 'focused'), {
			resource: URI.parse('test:/focused'),
			sessionId: 'focused',
			providerId: 'provider',
			harness: 'copilot',
			environment: 'remote',
		});
		const targetSession = createActiveSession(createWorkspace('/session', 'session'), {
			resource: URI.parse('test:/session'),
			sessionId: 'session',
			providerId: 'provider',
			harness: 'copilot',
			environment: 'remote',
		});
		const targetChat = upcastPartial<IChat>({
			resource: URI.parse('test-chat:/claude'),
			harness: 'claude',
			workspace: constObservable(createWorkspace('/chat', 'chat')),
		});
		const provider = upcastPartial<ISessionsProvider>({
			environment: { id: 'remote', label: 'devbox-1' },
			getHarnessPresentation: harness => ({ label: harness === 'claude' ? 'Claude' : 'Copilot', icon: { id: harness } }),
		});
		const service = createService({
			activeSession: constObservable(focused),
			getProvider: () => provider,
			getSessionForChatResource: resource => resource.toString() === targetChat.resource.toString()
				? { session: targetSession, chat: targetChat }
				: undefined,
		});
		service.setActiveSessionResource(targetChat.resource);

		assert.deepStrictEqual({
			root: service.activeProjectRoot.get()?.path,
			project: service.activeProjectLabel.get(),
			target: service.activeTargetLabels.get(),
		}, {
			root: '/chat',
			project: 'chat',
			target: { harness: 'Claude', workspace: 'chat', environment: 'devbox-1' },
		});
	});

	test('commits against the explicit chat workspace instead of the focused workspace', async () => {
		const focused = createActiveSession(createWorkspace('/focused', 'focused'), {
			resource: URI.parse('test:/focused'),
			sessionId: 'focused',
		});
		const repositoryRoot = URI.file('/target-repository');
		const worktreeRoot = URI.file('/target-worktree');
		const targetSession = createActiveSession(createWorkspace('/session', 'session'), {
			resource: URI.parse('test:/session'),
			sessionId: 'session',
		});
		const targetChat = upcastPartial<IChat>({
			resource: URI.parse('test-chat:/target'),
			workspace: constObservable(upcastPartial<ISessionWorkspace>({
				folders: [{ root: repositoryRoot, workingDirectory: worktreeRoot, name: 'target', description: undefined }],
			})),
		});
		const committedRoots: string[] = [];
		const service = createService({
			activeSession: constObservable(focused),
			getSessionForChatResource: resource => resource.toString() === targetChat.resource.toString()
				? { session: targetSession, chat: targetChat }
				: undefined,
			localGitService: {
				commitFiles: async (_operationId, repoPath) => { committedRoots.push(repoPath); },
			},
			fileService: {
				readFile: async () => ({ value: VSBuffer.fromString('content') }) as IFileContent,
				writeFile: async () => ({}) as IFileStatWithMetadata,
				exists: async () => true,
			},
			logService: { error: () => { } },
			notificationService: { notify: () => undefined! },
		});
		service.setActiveSessionResource(targetChat.resource);

		await service.commitFiles(worktreeRoot, [URI.file('/target-worktree/.github/skills/foo.md')]);

		assert.deepStrictEqual(committedRoots, [repositoryRoot.fsPath, worktreeRoot.fsPath]);
	});

	suite('committing customizations', () => {
		const repositoryRoot = URI.file('/repo');
		const worktreeRoot = URI.file('/worktree');
		const worktreeFile = URI.file('/worktree/.github/skills/foo.md');
		const repoFile = URI.file('/repo/.github/skills/foo.md');

		function createCommitService(options: {
			repositoryRoot?: URI;
			worktreeRoot?: URI;
			localGitService?: Partial<ILocalGitService>;
			configurationService?: Partial<IConfigurationService>;
			commitFiles?: ILocalGitService['commitFiles'];
			notifications?: INotification[];
		} = {}) {
			const repoRoot = options.repositoryRoot ?? repositoryRoot;
			const wtRoot = options.worktreeRoot ?? worktreeRoot;
			const activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', createActiveSession({
				uri: repoRoot,
				label: 'repo',
				folders: [{ root: repoRoot, workingDirectory: wtRoot, name: 'repo', description: undefined }],
				icon: { id: 'folder' },
				requiresWorkspaceTrust: true,
				isVirtualWorkspace: false,
			}));
			return createService({
				activeSession,
				localGitService: options.localGitService ?? { commitFiles: options.commitFiles ?? (async () => { }) },
				configurationService: options.configurationService,
				logService: { error: () => { }, debug: () => { } },
				fileService: {
					readFile: async () => ({ value: VSBuffer.fromString('content') }) as IFileContent,
					writeFile: async () => ({}) as IFileStatWithMetadata,
					exists: async () => true,
					del: async () => { },
				},
				notificationService: { notify: notification => { options.notifications?.push(notification); return undefined!; } },
			});
		}

		test('commits a saved file to the repository and the worktree', async () => {
			const commits: { hasOperationId: boolean; root: string; files: readonly string[]; message: string; options: IGitCommitOptions | undefined }[] = [];
			const service = createCommitService({
				commitFiles: async (operationId, repoPath, filePaths, message, options) => {
					commits.push({ hasOperationId: operationId.length > 0, root: repoPath, files: filePaths, message, options });
				},
			});

			const succeeded = await service.commitFiles(worktreeRoot, [worktreeFile]);

			const options = { noVerify: true, signCommit: false, requireUserConfig: true };
			assert.deepStrictEqual({ succeeded, commits }, {
				succeeded: true,
				commits: [
					{ hasOperationId: true, root: repositoryRoot.fsPath, files: [repoFile.fsPath], message: 'Update customization: foo.md', options },
					{ hasOperationId: true, root: worktreeRoot.fsPath, files: [worktreeFile.fsPath], message: 'Update customization: foo.md', options },
				],
			});
		});

		test('forwards git.requireGitUserConfig per repository resource', async () => {
			const observed: { root: string; requireUserConfig: boolean | undefined; queriedResources: string[] }[] = [];
			const queriedResources: string[] = [];
			const service = createCommitService({
				configurationService: {
					getValue: (<T>(key?: string, overrides?: { resource?: URI }): T => {
						if (key === 'git.requireGitUserConfig') {
							if (overrides?.resource) {
								queriedResources.push(overrides.resource.toString());
							}
							return (overrides?.resource?.path === worktreeRoot.path ? false : true) as T;
						}
						return undefined as T;
					}) as IConfigurationService['getValue'],
				},
				commitFiles: async (_operationId, repoPath, _filePaths, _message, options) => {
					observed.push({ root: repoPath, requireUserConfig: options?.requireUserConfig, queriedResources: [...queriedResources] });
				},
			});

			await service.commitFiles(worktreeRoot, [worktreeFile]);

			assert.deepStrictEqual(observed, [
				{ root: repositoryRoot.fsPath, requireUserConfig: true, queriedResources: [repositoryRoot.toString()] },
				{ root: worktreeRoot.fsPath, requireUserConfig: false, queriedResources: [repositoryRoot.toString(), worktreeRoot.toString()] },
			]);
		});

		test('commits a deleted file to the repository and the worktree', async () => {
			const commits: string[] = [];
			const service = createCommitService({
				commitFiles: async (_operationId, repoPath, filePaths) => { commits.push(`${repoPath} ${filePaths.join()}`); },
			});

			await service.deleteFiles(worktreeRoot, [worktreeFile]);

			assert.deepStrictEqual(commits, [`${repositoryRoot.fsPath} ${repoFile.fsPath}`, `${worktreeRoot.fsPath} ${worktreeFile.fsPath}`]);
		});

		test('skips folders that are not git repositories', async () => {
			const notifications: INotification[] = [];
			const service = createCommitService({ notifications });

			const succeeded = await service.commitFiles(worktreeRoot, [worktreeFile]);

			assert.deepStrictEqual({ succeeded, notifications }, { succeeded: true, notifications: [] });
		});

		test('succeeds as a no-op with NullLocalGitService', async () => {
			const notifications: INotification[] = [];
			const service = createCommitService({
				localGitService: new NullLocalGitService(),
				notifications,
			});

			const commit = await service.commitFiles(worktreeRoot, [worktreeFile]);
			const deletion = await service.deleteFiles(worktreeRoot, [worktreeFile]);

			assert.deepStrictEqual({ commit, deletion, notifications }, { commit: true, deletion: true, notifications: [] });
		});

		test('does not invoke localGitService when repositoryRoot is not a file URI', async () => {
			const notifications: INotification[] = [];
			const calls: string[] = [];
			const remoteRoot = URI.parse('github-remote-file://github/microsoft/vscode/HEAD');
			const remoteFile = URI.joinPath(remoteRoot, '.github/skills/foo.md');
			const service = createCommitService({
				repositoryRoot: remoteRoot,
				worktreeRoot: remoteRoot,
				notifications,
				commitFiles: async (_operationId, repoPath) => { calls.push(repoPath); },
			});

			const commit = await service.commitFiles(remoteRoot, [remoteFile]);
			const deletion = await service.deleteFiles(remoteRoot, [remoteFile]);

			assert.deepStrictEqual({ commit, deletion, calls, notifications }, { commit: true, deletion: true, calls: [], notifications: [] });
		});

		test('reports failure when the commit to the default branch fails but still commits to the worktree', async () => {
			const notifications: INotification[] = [];
			const committedRoots: string[] = [];
			const service = createCommitService({
				notifications,
				commitFiles: async (_operationId, repoPath) => {
					committedRoots.push(repoPath);
					if (repoPath === repositoryRoot.fsPath) {
						throw new Error('conflict');
					}
				},
			});

			const succeeded = await service.commitFiles(worktreeRoot, [worktreeFile]);

			assert.deepStrictEqual({ succeeded, committedRoots, notifications: notifications.map(n => n.severity) }, {
				succeeded: false,
				committedRoots: [repositoryRoot.fsPath, worktreeRoot.fsPath],
				notifications: [Severity.Warning],
			});
		});

		test('reports failure when only the worktree commit fails', async () => {
			const service = createCommitService({
				commitFiles: async (_operationId, repoPath) => {
					if (repoPath === worktreeRoot.fsPath) {
						throw new Error('index.lock exists');
					}
				},
			});

			assert.deepStrictEqual({
				commit: await service.commitFiles(worktreeRoot, [worktreeFile]),
				deletion: await service.deleteFiles(worktreeRoot, [worktreeFile]),
			}, { commit: false, deletion: false });
		});
	});
});

function createWorkspace(path: string, name: string): ISessionWorkspace {
	const root = URI.file(path);
	return {
		uri: root,
		label: name,
		folders: [{ root, workingDirectory: root, name, description: undefined }],
		icon: { id: 'folder' },
		requiresWorkspaceTrust: true,
		isVirtualWorkspace: false,
	};
}

function createActiveSession(workspace: ISessionWorkspace | undefined, session?: Partial<ITestSessionWithChat>): ITestSessionWithChat {
	const resource = session?.resource ?? URI.parse('test:/session');
	const chat = upcastPartial<IChat>({ resource, workspace: constObservable(workspace) });
	return upcastPartial<ITestSessionWithChat>({
		resource,
		activeChat: constObservable(chat),
		mainChat: constObservable(chat),
		workspace: constObservable(workspace),
		...session,
	});
}

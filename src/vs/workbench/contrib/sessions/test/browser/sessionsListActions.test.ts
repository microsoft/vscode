/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { isIMenuItem, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ChatSessionArchiveActionWording } from '../../../../../platform/chat/common/sessionArchiveActions.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IFolderToOpen, IOpenEmptyWindowOptions, IOpenWindowOptions, isFolderToOpen, isWorkspaceToOpen, IWindowOpenable } from '../../../../../platform/window/common/window.js';
import { WorkbenchModeContext, WorkbenchScopeContext } from '../../../../common/contextkeys.js';
import { IAgentsModeService, NullAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { GITHUB_REMOTE_FILE_SCHEME, ISession, ISessionWorkspace } from '../../../../services/sessions/common/session.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { Menus } from '../../browser/menus.js';
import { getSessionsArchiveActionConstructors, registerSessionsListActions } from '../../browser/views/sessionsListActions.js';
import { ISessionSection, SessionItemContextMenuId, SessionItemHasPinnedCanvasContext, SessionItemIsAutomationContext, SessionItemIsInSessionsListContext, SessionSectionHasRootFolderContext, SessionSectionHasSessionsContext, SessionSectionOpensLocallyContext, SessionSectionTypeContext, SessionSectionWorkspaceIsLocalContext, SessionSectionWorkspaceKindContext } from '../../browser/views/sessionsListCommon.js';
import { groupByRepository, groupByWorkspace, QUICK_CHATS_SECTION_ID } from '../../browser/views/sessionsListHelpers.js';
import { HIDE_CANVAS_SESSION_FROM_LIST_COMMAND_ID, OPEN_SESSION_SECTION_FOLDER_IN_NEW_WINDOW_COMMAND_ID } from '../../common/sessionCommands.js';
import { SessionIsArchivedContext } from '../../common/contextkeys.js';
import { IPinnedCanvas, IPinnedCanvasService } from '../../browser/pinnedCanvases.js';
import { ISessionsListModelService } from '../../browser/sessionsListModelService.js';
import { ISessionsListChange, ISessionsListUndoService } from '../../browser/sessionsListUndoService.js';
import { buildTestSession } from '../common/testSessionBuilder.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../../../services/sessions/common/sessionWorkspaces.js';
import { TestSessionWorkspacesService } from './testSessionWorkspacesService.js';

suite('Sessions list actions', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createSession(id: string, root: URI, workingDirectory: URI = root, gitHubRepository?: string): ISession {
		const [owner, repo] = gitHubRepository?.split('/') ?? [];
		const gitRepository = gitHubRepository ? upcastPartial<NonNullable<ISessionWorkspace['folders'][number]['gitRepository']>>({ uri: root, gitHubInfo: constObservable({ owner, repo }) }) : undefined;
		const workspace: ISessionWorkspace = {
			uri: root, label: 'repo', icon: undefined!, requiresWorkspaceTrust: false, isVirtualWorkspace: false,
			folders: [{ root, workingDirectory, name: id, description: undefined, gitRepository }],
		};
		return { ...buildTestSession({ id, title: id }).session, workspace: constObservable(workspace) };
	}

	test('opens the root folder of a folder section in a new editor window, in a window that lists all sessions', async () => {
		const registrations = new DisposableStore();
		try {
			registrations.add(registerSessionsListActions());
			const commandId = OPEN_SESSION_SECTION_FOLDER_IN_NEW_WINDOW_COMMAND_ID;
			const context: Record<string, unknown> = { [ChatContextKeys.enabled.key]: true, [WorkbenchScopeContext.key]: 'all', [SessionSectionHasRootFolderContext.key]: true };
			const shown = (type: string, overrides: Record<string, unknown> = {}) => isSectionActionShown(commandId, { ...context, [SessionSectionTypeContext.key]: type, ...overrides });

			const opened: { folder: string; forceNewWindow: boolean | undefined }[] = [];
			const instantiationService = store.add(new TestInstantiationService());
			instantiationService.stub(IAgentsModeService, new NullAgentsModeService());
			instantiationService.stub(IHostService, upcastPartial<IHostService>({
				openWindow: async (toOpen?: unknown, options?: IOpenWindowOptions) => {
					for (const window of toOpen as IWindowOpenable[]) {
						opened.push({ folder: (window as IFolderToOpen).folderUri.toString(), forceNewWindow: options?.forceNewWindow });
					}
				},
			}));
			const repo = URI.file('/work/repo');
			const otherRepo = URI.file('/work/other');
			const worktree = createSession('w1', repo, URI.file('/work/repo.worktrees/feature'));
			const otherWorktree = createSession('w2', repo, URI.file('/work/repo.worktrees/fix'));
			const remote = createSession('remote', URI.from({ scheme: 'vscode-agent-host', path: '/work/repo' }));
			const cloud = createSession('cloud', URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/microsoft/vscode/main' }));
			const section = (...sessions: ISession[]) => groupByWorkspace(sessions)[0];
			const repositorySection = (...sessions: ISession[]) => groupByRepository(sessions)[0];
			const clone = createSession('clone', repo, repo, 'microsoft/vscode');
			const otherClone = createSession('otherClone', otherRepo, otherRepo, 'microsoft/vscode');
			const runOn = (arg: ISessionSection) => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(commandId)!.handler(accessor, arg));
			await runOn(section(createSession('a', repo), createSession('b', repo)));
			await runOn(section(worktree, otherWorktree));
			await runOn(section(createSession('a', repo), createSession('c', otherRepo)));
			await runOn(section(remote));

			assert.deepStrictEqual({
				shown: Object.fromEntries(['workspace', 'repository', 'environment', 'archived', 'quickchats', 'automations', 'canvases', 'external'].map(type => [type, shown(type)])),
				customGroup: MenuRegistry.getMenuItems(Menus.SessionGroupContext).filter(isIMenuItem).some(item => item.command.id === commandId),
				workspaceScope: shown('workspace', { [WorkbenchScopeContext.key]: 'workspace' }),
				agentsModeWorkspaceScope: shown('workspace', { [WorkbenchScopeContext.key]: 'workspace', [WorkbenchModeContext.key]: 'agents', [SessionSectionOpensLocallyContext.key]: true }),
				editorModeWorkspaceScope: shown('workspace', { [WorkbenchScopeContext.key]: 'workspace', [WorkbenchModeContext.key]: 'editor' }),
				aiDisabled: shown('workspace', { [ChatContextKeys.enabled.key]: false }),
				noRootFolder: shown('workspace', { [SessionSectionHasRootFolderContext.key]: false }),
				folders: {
					oneFolder: section(createSession('a', repo)).rootFolder?.path,
					worktree: section(worktree).rootFolder?.path,
					worktreesOfOneRepo: section(createSession('a', repo), worktree, otherWorktree).rootFolder?.path,
					differentRoots: section(createSession('a', repo), createSession('c', otherRepo)).rootFolder?.path,
					remote: section(remote).rootFolder?.path,
					cloud: section(cloud).rootFolder,
					cloudFirst: section(cloud, createSession('a', repo)).rootFolder,
					repository: [repositorySection(clone).id, repositorySection(clone).rootFolder?.path],
					repositoryClones: [repositorySection(clone, otherClone).id, repositorySection(clone, otherClone).rootFolder?.path],
				},
				opened,
			}, {
				shown: { workspace: true, repository: true, environment: false, archived: false, quickchats: false, automations: false, canvases: false, external: false },
				customGroup: false,
				workspaceScope: false,
				// In the Agents mode, a workspace scope set by the workspaces filter keeps it
				agentsModeWorkspaceScope: true,
				editorModeWorkspaceScope: false,
				aiDisabled: false,
				noRootFolder: false,
				folders: {
					oneFolder: '/work/repo', worktree: '/work/repo', worktreesOfOneRepo: '/work/repo', differentRoots: '/work/repo', remote: '/work/repo', cloud: undefined, cloudFirst: undefined,
					repository: ['repository:microsoft/vscode', '/work/repo'], repositoryClones: ['repository:microsoft/vscode', '/work/repo'],
				},
				// The root of the section's first session, never a worktree
				opened: [
					{ folder: 'file:///work/repo', forceNewWindow: true },
					{ folder: 'file:///work/repo', forceNewWindow: true },
					{ folder: 'file:///work/repo', forceNewWindow: true },
					{ folder: 'vscode-agent-host:/work/repo', forceNewWindow: true },
				],
			});
		} finally {
			registrations.dispose();
		}
	});

	function isSectionActionShown(commandId: string, context: Record<string, unknown>): boolean {
		return MenuRegistry.getMenuItems(Menus.SessionSectionContext).filter(isIMenuItem)
			.some(item => item.command.id === commandId && !!item.when?.evaluate({ getValue: <T>(key: string) => context[key] as T }));
	}

	test('offers Mark All as Done on the Chats section while it lists chats', () => {
		const registrations = new DisposableStore();
		try {
			for (const action of getSessionsArchiveActionConstructors(ChatSessionArchiveActionWording.MarkAsDone)) {
				registrations.add(registerAction2(action));
			}
			const shown = (type: string, hasSessions: boolean) => isSectionActionShown('sessionsView.sectionArchive', { [SessionSectionTypeContext.key]: type, [SessionSectionHasSessionsContext.key]: hasSessions });

			assert.deepStrictEqual({
				chats: shown(QUICK_CHATS_SECTION_ID, true),
				emptyChats: shown(QUICK_CHATS_SECTION_ID, false),
				emptyWorkspace: shown('workspace', false),
			}, { chats: true, emptyChats: false, emptyWorkspace: true });
		} finally {
			registrations.dispose();
		}
	});

	test('in an editor window in Agents mode, offers Open in New Window on rows on this computer only: folders, workspace files and repositories with a local folder', () => {
		const registrations = new DisposableStore();
		try {
			registrations.add(registerSessionsListActions());
			const row = (type: string, keys: Record<string, unknown>, mode: string) => ({
				[ChatContextKeys.enabled.key]: true, [WorkbenchModeContext.key]: mode, [WorkbenchScopeContext.key]: 'all', [SessionSectionTypeContext.key]: type, ...keys,
			});
			const rows: Record<string, [string, Record<string, unknown>]> = {
				// A folder row under the Workspaces header has no root folder of its own: it opens its folder
				folder: ['workspace', { [SessionSectionWorkspaceKindContext.key]: 'folder', [SessionSectionWorkspaceIsLocalContext.key]: true, [SessionSectionOpensLocallyContext.key]: true }],
				workspaceFile: ['workspace', { [SessionSectionWorkspaceKindContext.key]: 'known', [SessionSectionWorkspaceIsLocalContext.key]: true, [SessionSectionOpensLocallyContext.key]: true }],
				remoteFolder: ['workspace', { [SessionSectionWorkspaceKindContext.key]: 'folder', [SessionSectionOpensLocallyContext.key]: false }],
				localRepository: ['repository', { [SessionSectionHasRootFolderContext.key]: true, [SessionSectionOpensLocallyContext.key]: true }],
				cloudRepository: ['repository', { [SessionSectionOpensLocallyContext.key]: false }],
				environment: ['environment', { [SessionSectionOpensLocallyContext.key]: true }],
			};
			const offered = (mode: string) => Object.fromEntries(Object.entries(rows).map(([name, [type, keys]]) => [name, isSectionActionShown(OPEN_SESSION_SECTION_FOLDER_IN_NEW_WINDOW_COMMAND_ID, row(type, keys, mode))]));

			assert.deepStrictEqual({ agents: offered('agents'), editor: offered('editor') }, {
				agents: { folder: true, workspaceFile: true, remoteFolder: false, localRepository: true, cloudRepository: false, environment: false },
				// Outside the mode, as before: only a section with a root folder, which a row under the Workspaces header has not
				editor: { folder: false, workspaceFile: false, remoteFolder: false, localRepository: true, cloudRepository: false, environment: false },
			});
		} finally {
			registrations.dispose();
		}
	});

	test('in Agents mode, opens the folder or workspace file of a row on this computer as an ordinary new window, and nothing for a cloud-only repository row', async () => {
		const registrations = new DisposableStore();
		try {
			registrations.add(registerSessionsListActions());
			const opened: string[] = [];
			const instantiationService = store.add(new TestInstantiationService());
			instantiationService.stub(IAgentsModeService, upcastPartial<IAgentsModeService>({ isActive: true }));
			instantiationService.stub(IHostService, upcastPartial<IHostService>({
				openWindow: async (arg1?: IOpenEmptyWindowOptions | IWindowOpenable[], options?: IOpenWindowOptions) => {
					const toOpen = Array.isArray(arg1) ? arg1[0] : undefined;
					opened.push(toOpen && isFolderToOpen(toOpen) ? `folder ${toOpen.folderUri}, forceNewWindow: ${options?.forceNewWindow}`
						: toOpen && isWorkspaceToOpen(toOpen) ? `workspace ${toOpen.workspaceUri}, forceNewWindow: ${options?.forceNewWindow}`
							: 'empty');
				},
			}));
			const repo = URI.file('/work/repo');
			const worktree = createSession('w1', repo, URI.file('/work/repo.worktrees/feature'));
			const runOn = (section: ISessionSection) => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(OPEN_SESSION_SECTION_FOLDER_IN_NEW_WINDOW_COMMAND_ID)!.handler(accessor, section));
			await runOn(groupByWorkspace([worktree])[0]);
			// The rows under the Workspaces header: a workspace file and a folder, which have no root folder of their own
			await runOn({ id: 'workspace:agents', label: 'agents', sessions: [], workspace: { uri: URI.file('/work/agents.code-workspace'), known: true } });
			await runOn({ id: 'workspace:other', label: 'other', sessions: [], workspace: { uri: URI.file('/work/other'), known: false } });
			await runOn({ id: 'repository:microsoft/vscode', label: 'vscode', sessions: [worktree], rootFolder: repo });
			await runOn({ id: 'repository:microsoft/cloud', label: 'cloud', sessions: [] });

			assert.deepStrictEqual(opened, [
				// The section's folder, never a worktree
				'folder file:///work/repo, forceNewWindow: true',
				'workspace file:///work/agents.code-workspace, forceNewWindow: true',
				'folder file:///work/other, forceNewWindow: true',
				'folder file:///work/repo, forceNewWindow: true',
			]);
		} finally {
			registrations.dispose();
		}
	});

	test('opens the workspace file that a workspace section\'s sessions record as created in, rather than its folder, in and outside Agents mode, where it is now after a rename', async () => {
		const registrations = new DisposableStore();
		try {
			registrations.add(registerSessionsListActions());
			const run = async (agentsMode: boolean) => {
				const opened: string[] = [];
				const instantiationService = store.add(new TestInstantiationService());
				instantiationService.stub(IAgentsModeService, upcastPartial<IAgentsModeService>({ isActive: agentsMode }));
				// The workspace `old` was renamed to `renamed`
				instantiationService.stub(ISessionWorkspacesService, new TestSessionWorkspacesService([upcastPartial<IRecentSessionWorkspace>({ uri: URI.file('/work/renamed.code-workspace'), previousUris: [URI.file('/work/old.code-workspace')], folders: [URI.file('/work/repo')] })]));
				instantiationService.stub(IHostService, upcastPartial<IHostService>({
					openWindow: async (arg1?: IOpenEmptyWindowOptions | IWindowOpenable[]) => {
						const toOpen = Array.isArray(arg1) ? arg1[0] : undefined;
						opened.push(toOpen && isFolderToOpen(toOpen) ? `folder ${toOpen.folderUri.path}` : toOpen && isWorkspaceToOpen(toOpen) ? `workspace ${toOpen.workspaceUri.path}` : 'empty');
					},
				}));
				const repo = URI.file('/work/repo');
				const inWorkspaceFile = (id: string, workspaceFile: URI): ISession => {
					const session = createSession(id, repo);
					const workspace = session.workspace.get()!;
					return { ...session, workspace: constObservable<ISessionWorkspace | undefined>({ ...workspace, workspaceConfig: { uri: workspaceFile, name: 'team', folders: [repo] } }) };
				};
				const runOn = (section: ISessionSection) => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(OPEN_SESSION_SECTION_FOLDER_IN_NEW_WINDOW_COMMAND_ID)!.handler(accessor, section));
				await runOn(groupByWorkspace([inWorkspaceFile('team', URI.file('/work/team.code-workspace'))])[0]);
				await runOn(groupByWorkspace([inWorkspaceFile('old', URI.file('/work/old.code-workspace'))])[0]);
				// A workspace file on another host can't open here: its root folder opens, as before
				await runOn(groupByWorkspace([inWorkspaceFile('remote', URI.from({ scheme: 'vscode-agent-host', path: '/work/team.code-workspace' }))])[0]);
				await runOn(groupByWorkspace([createSession('folder', repo)])[0]);
				return opened;
			};

			assert.deepStrictEqual({ agentsMode: await run(true), editorMode: await run(false) }, {
				agentsMode: ['workspace /work/team.code-workspace', 'workspace /work/renamed.code-workspace', 'folder /work/repo', 'folder /work/repo'],
				editorMode: ['workspace /work/team.code-workspace', 'workspace /work/renamed.code-workspace', 'folder /work/repo', 'folder /work/repo'],
			});
		} finally {
			registrations.dispose();
		}
	});

	test('hides listed sessions whose canvas is in the sidebar from the Sessions list, offering to undo it', async () => {
		const registrations = new DisposableStore();
		try {
			registrations.add(registerSessionsListActions());
			const when = MenuRegistry.getMenuItems(SessionItemContextMenuId).filter(isIMenuItem).find(item => item.command.id === HIDE_CANVAS_SESSION_FROM_LIST_COMMAND_ID)?.when;
			const context: Record<string, unknown> = {
				[ChatContextKeys.enabled.key]: true,
				[SessionItemHasPinnedCanvasContext.key]: true,
				[SessionItemIsAutomationContext.key]: false,
				[SessionItemIsInSessionsListContext.key]: true,
				[SessionIsArchivedContext.key]: false,
			};
			const shown = (overrides: Record<string, unknown> = {}) => !!when?.evaluate({ getValue: <T>(key: string) => ({ ...context, ...overrides })[key] as T });

			const [pinned, unpinned, automation, archived] = ['pinned', 'unpinned', 'automation', 'archived'].map(id => buildTestSession({ id, title: id, isArchived: id === 'archived' }).session);
			const targets = [pinned, unpinned, { ...automation, isAutomation: constObservable(true) }, archived];
			const pins = [pinned, automation, archived].map(session => upcastPartial<IPinnedCanvas>({ identity: { providerId: session.providerId, session: session.resource, chat: session.mainChat.get().resource, extensionId: 'user:canvases', canvasId: 'plan', instanceId: session.sessionId } }));
			const calls: string[] = [];
			const offered: ISessionsListChange[] = [];
			const instantiationService = store.add(new TestInstantiationService());
			instantiationService.stub(IPinnedCanvasService, upcastPartial<IPinnedCanvasService>({ entries: constObservable(pins) }));
			instantiationService.stub(ISessionsListModelService, upcastPartial<ISessionsListModelService>({
				hideCanvasSessions: sessions => {
					calls.push(`hide ${sessions.map(session => session.sessionId)}`);
					return () => calls.push('undo');
				},
			}));
			instantiationService.stub(ISessionsListUndoService, upcastPartial<ISessionsListUndoService>({ offerUndo: change => { offered.push(change); return true; } }));

			await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(HIDE_CANVAS_SESSION_FROM_LIST_COMMAND_ID)!.handler(accessor, targets));
			await offered[0]?.undo();

			assert.deepStrictEqual({
				shown: {
					listed: shown(),
					withoutPinnedCanvas: shown({ [SessionItemHasPinnedCanvasContext.key]: false }),
					automation: shown({ [SessionItemIsAutomationContext.key]: true }),
					notListed: shown({ [SessionItemIsInSessionsListContext.key]: false }),
					archived: shown({ [SessionIsArchivedContext.key]: true }),
					aiDisabled: shown({ [ChatContextKeys.enabled.key]: false }),
				},
				calls,
				offered: offered.map(change => ({ kind: change.kind, count: change.count, message: change.message(change.count) })),
			}, {
				shown: { listed: true, withoutPinnedCanvas: false, automation: false, notListed: false, archived: false, aiDisabled: false },
				calls: ['hide pinned', 'undo'],
				offered: [{ kind: 'hideCanvasSessions', count: 1, message: '1 hidden from the Sessions list' }],
			});
		} finally {
			registrations.dispose();
		}
	});
});

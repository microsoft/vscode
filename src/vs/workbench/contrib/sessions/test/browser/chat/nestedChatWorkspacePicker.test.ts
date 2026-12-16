/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { constObservable } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IChat, ISession, ISessionFolder, ISessionWorkspace, ISessionWorkspaceBrowseAction, ISessionWorkspaceConfig, SessionStatus } from '../../../../../services/sessions/common/session.js';
import { DEFAULT_SESSION_WORKSPACE_ICON } from '../../../../../services/sessions/common/sessionWorkspaceAppearance.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../../../../services/sessions/common/sessionWorkspaces.js';
import { TestSessionWorkspacesService } from '../testSessionWorkspacesService.js';
import { INestedChatFolderInfo, INestedChatWorkspaceSupport } from '../../../common/sessionsProvider.js';
import { getDefaultNestedChatFolder, getNestedChatFolderMark, getNestedChatFolderOptions, getNestedChatFolders, getNestedChatSessionWorkspace, NestedChatFolderChoice, toNestedChatWorkspace } from '../../../browser/chat/nestedChatWorkspacePicker.js';

suite('NestedChatWorkspacePicker', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const repo = URI.file('/repo');
	const other = URI.file('/other');
	const browse: ISessionWorkspaceBrowseAction = { label: 'Browse...', icon: Codicon.folderOpened, providerId: 'p', run: async () => undefined };
	const git: INestedChatFolderInfo = { supportsWorktree: true, defaultBranch: 'main' };
	const plain: INestedChatFolderInfo = { supportsWorktree: false, defaultBranch: undefined };

	function support(sessionFolder: URI | undefined, multipleFolders: boolean): INestedChatWorkspaceSupport {
		return { sessionFolder, sessionFolderWorktree: undefined, multipleFolders, browseActions: [browse] };
	}

	function describe(choice: NestedChatFolderChoice): string {
		return choice.kind === 'scratch' ? 'scratch' : choice.folder.path;
	}

	test('offers the session folder, nested chats\' folders, recent folders, browsing and No Workspace per session and agent', () => {
		const cases = {
			workspaceSession: support(repo, true),
			workspacelessSession: support(undefined, true),
			singleFolderWorkspaceSession: support(repo, false),
			singleFolderWorkspacelessSession: support(undefined, false),
		};
		assert.deepStrictEqual(Object.fromEntries(Object.entries(cases).map(([name, value]) => {
			const options = getNestedChatFolderOptions(value, { chatFolders: [URI.file('/chat'), repo, URI.file('/chat')], recentFolders: [URI.file('/recent'), repo, other, URI.file('/chat')], canOpenLocalFolder: true });
			return [name, { default: describe(getDefaultNestedChatFolder(value)), choices: options.choices.map(describe), browse: options.browseActions.length, openFolder: options.openFolder }];
		})), {
			workspaceSession: { default: '/repo', choices: ['/repo', '/chat', '/recent', '/other', 'scratch'], browse: 1, openFolder: true },
			workspacelessSession: { default: 'scratch', choices: ['/chat', '/repo', '/recent', '/other', 'scratch'], browse: 1, openFolder: true },
			singleFolderWorkspaceSession: { default: '/repo', choices: ['/repo'], browse: 0, openFolder: false },
			singleFolderWorkspacelessSession: { default: 'scratch', choices: ['scratch'], browse: 0, openFolder: false },
		});
	});

	test('offers the folders the session\'s sent, unarchived nested chats work in of their own', () => {
		const chat = (name: string, status: SessionStatus, ownWorkingDirectories: readonly URI[] | undefined, isArchived = false) => upcastPartial<IChat>({
			resource: URI.parse(`test:///session#${name}`),
			status: constObservable(status),
			isArchived: constObservable(isArchived),
			...(ownWorkingDirectories ? { ownWorkingDirectories: constObservable(ownWorkingDirectories) } : {}),
		});
		const main = chat('', SessionStatus.Completed, [repo]);
		const session = upcastPartial<ISession>({
			mainChat: constObservable(main),
			chats: constObservable([
				main,
				chat('worktree', SessionStatus.Completed, [URI.file('/worktree')]),
				chat('inSessionFolder', SessionStatus.Completed, undefined),
				chat('draft', SessionStatus.Untitled, [URI.file('/draft')]),
				chat('archived', SessionStatus.Completed, [URI.file('/archived')], true),
				chat('running', SessionStatus.InProgress, [other]),
			]),
		});
		assert.deepStrictEqual(getNestedChatFolders(session).map(folder => folder.path), ['/worktree', '/other']);
	});

	test('marks only the session folder of a worktree session as the session\'s worktree', () => {
		const worktreeSupport: INestedChatWorkspaceSupport = { ...support(repo, true), sessionFolderWorktree: { branch: 'agents/fix', repositoryLabel: 'project' } };
		const unnamedBranchSupport: INestedChatWorkspaceSupport = { ...worktreeSupport, sessionFolderWorktree: { branch: undefined, repositoryLabel: undefined } };
		const mark = (value: INestedChatWorkspaceSupport, choice: NestedChatFolderChoice) => {
			const { icon, worktreeNote } = getNestedChatFolderMark(value, choice, Codicon.commentDiscussion);
			return { icon: icon.id, worktreeNote };
		};
		assert.deepStrictEqual({
			sessionWorktree: mark(worktreeSupport, { kind: 'folder', folder: repo }),
			sessionWorktreeWithoutBranch: mark(unnamedBranchSupport, { kind: 'folder', folder: repo }),
			otherFolderOfWorktreeSession: mark(worktreeSupport, { kind: 'folder', folder: other }),
			scratchOfWorktreeSession: mark(worktreeSupport, { kind: 'scratch' }),
			plainSessionFolder: mark(support(repo, true), { kind: 'folder', folder: repo }),
		}, {
			sessionWorktree: { icon: Codicon.worktreeCompact.id, worktreeNote: 'Session worktree · agents/fix' },
			sessionWorktreeWithoutBranch: { icon: Codicon.worktreeCompact.id, worktreeNote: 'Session worktree' },
			otherFolderOfWorktreeSession: { icon: Codicon.folder.id, worktreeNote: undefined },
			scratchOfWorktreeSession: { icon: Codicon.commentDiscussion.id, worktreeNote: undefined },
			plainSessionFolder: { icon: Codicon.folder.id, worktreeNote: undefined },
		});
	});

	test('a session created in a workspace presents its default as the workspace, while workspaces are enabled', () => {
		const workspaceFile = URI.file('/workspaces/product.code-workspace');
		const config = { uri: workspaceFile, name: 'product', folders: [repo, other] };
		// The session's current folders, as its provider names them: its default folder runs in a worktree
		const sessionFolders: ISessionFolder[] = [
			{ root: repo, workingDirectory: URI.file('/worktrees/repo-fix'), name: 'repo', description: undefined },
			{ root: other, workingDirectory: other, name: 'other', description: undefined },
		];
		const sessionWorkspace = (workspaceConfig: ISessionWorkspaceConfig | undefined, folders = sessionFolders) => upcastPartial<ISessionWorkspace>({ label: 'repo', folders, workspaceConfig });
		const workspaces = (enabled: boolean, known: IRecentSessionWorkspace | undefined) => new TestSessionWorkspacesService(known ? [known] : [], enabled);
		// Renamed, with another icon and a folder added after the session started, which the session does not have
		const renamed: IRecentSessionWorkspace = { uri: workspaceFile, name: 'Product', folders: [repo, other, URI.file('/added')], owned: true, icon: Codicon.rocket.id };
		const present = (workspace: ISessionWorkspace | undefined, service: ISessionWorkspacesService) => {
			const presented = getNestedChatSessionWorkspace(workspace, service, undefined);
			return presented && { ...presented, icon: presented.icon.id };
		};
		assert.deepStrictEqual({
			known: present(sessionWorkspace(config), workspaces(true, renamed)),
			removedFromWorkspaces: present(sessionWorkspace(config), workspaces(true, undefined)),
			foldersUnreported: present(sessionWorkspace(config, []), workspaces(true, renamed)),
			workspacesDisabled: present(sessionWorkspace(config), workspaces(false, renamed)),
			createdForFolders: present(sessionWorkspace(undefined), workspaces(true, renamed)),
		}, {
			known: { label: 'Product', description: 'repo, other', icon: Codicon.rocket.id },
			removedFromWorkspaces: { label: 'product', description: 'repo, other', icon: DEFAULT_SESSION_WORKSPACE_ICON.id },
			foldersUnreported: { label: 'Product', description: 'repo, other', icon: Codicon.rocket.id },
			workspacesDisabled: undefined,
			createdForFolders: undefined,
		});
	});

	test('requests a workspace only when the choice differs from the default', () => {
		const ws = support(repo, true);
		const wl = support(undefined, true);
		assert.deepStrictEqual({
			wsDefault: toNestedChatWorkspace(ws, { kind: 'folder', folder: repo }, false, git, 'main'),
			wsScratch: toNestedChatWorkspace(ws, { kind: 'scratch' }, false, undefined, undefined),
			wsOtherFolder: toNestedChatWorkspace(ws, { kind: 'folder', folder: other }, false, plain, undefined),
			wsOwnWorktree: toNestedChatWorkspace(ws, { kind: 'folder', folder: repo }, true, git, 'release'),
			wsWorktreeWithoutGit: toNestedChatWorkspace(ws, { kind: 'folder', folder: other }, true, plain, undefined),
			wsWorktreeUnresolved: toNestedChatWorkspace(ws, { kind: 'folder', folder: repo }, true, undefined, undefined),
			wlDefault: toNestedChatWorkspace(wl, { kind: 'scratch' }, false, undefined, undefined),
			wlFolder: toNestedChatWorkspace(wl, { kind: 'folder', folder: repo }, false, git, 'main'),
		}, {
			wsDefault: undefined,
			wsScratch: { kind: 'scratch' },
			wsOtherFolder: { kind: 'folder', folder: other, isolation: 'folder' },
			wsOwnWorktree: { kind: 'folder', folder: repo, isolation: 'worktree', baseBranch: 'release' },
			wsWorktreeWithoutGit: { kind: 'folder', folder: other, isolation: 'folder' },
			wsWorktreeUnresolved: undefined,
			wlDefault: undefined,
			wlFolder: { kind: 'folder', folder: repo, isolation: 'folder' },
		});
	});
});

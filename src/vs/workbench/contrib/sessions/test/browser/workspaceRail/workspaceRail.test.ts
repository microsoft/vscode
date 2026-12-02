/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Schemas } from '../../../../../../base/common/network.js';
import { constObservable } from '../../../../../../base/common/observable.js';
import { extUri } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IChat, ISession, ISessionFolder, ISessionGitRepository, ISessionWorkspace, SessionStatus } from '../../../../../services/sessions/common/session.js';
import { IRecentWorkspace } from '../../../browser/sessionsRecentWorkspacesService.js';
import { getWorkspaceFolderCandidates } from '../../../browser/workspaceRail/addSessionWorkspace.js';
import { getDefaultWorkspaceName } from '../../../common/sessionWorkspaces.js';
import { getWorkspaceInitials, getWorkspaceRailTabAttention, getWorkspaceRailTabLabel } from '../../../browser/workspaceRail/workspaceRail.js';

suite('WorkspaceRail', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a workspace without an icon shows the letters of its first two words, else its first two letters', () => {
		assert.deepStrictEqual(
			['vscode', 'my-app', 'Frontend Platform Team', 'api.server', 'x', ''].map(getWorkspaceInitials),
			['VS', 'MA', 'FP', 'AS', 'X', ''],
		);
	});

	test('a tab shows the most pressing of what its sessions have for the user, counts those that need input, and says so in its label', () => {
		let count = 0;
		const session = (status: SessionStatus, options?: { readonly unread?: boolean; readonly archived?: boolean }): ISession => {
			const mainChat = upcastPartial<IChat>({ resource: URI.parse(`test:/chat/${count}`), isRead: constObservable(!options?.unread) });
			return upcastPartial<ISession>({
				sessionId: `session-${count++}`,
				status: constObservable(status),
				isArchived: constObservable(!!options?.archived),
				mainChat: constObservable(mainChat),
				chats: constObservable([mainChat]),
			});
		};
		const failing = session(SessionStatus.Completed);
		const describe = (sessions: readonly ISession[]) => {
			const attention = getWorkspaceRailTabAttention(sessions, undefined, new Set([failing.sessionId]));
			return `${getWorkspaceRailTabLabel('Shop', '~/backend, ~/frontend', attention)} [${attention.needsInput}]`;
		};

		assert.deepStrictEqual({
			nothing: describe([session(SessionStatus.Completed), session(SessionStatus.InProgress)]),
			unread: describe([session(SessionStatus.Completed, { unread: true })]),
			failingCI: describe([session(SessionStatus.Completed, { unread: true }), failing]),
			needsInput: describe([failing, session(SessionStatus.NeedsInput)]),
			needInput: describe([session(SessionStatus.NeedsInput), session(SessionStatus.NeedsInput, { unread: true })]),
			// Done sessions show nothing, as in a collapsed section of the Sessions list
			archived: describe([session(SessionStatus.NeedsInput, { archived: true }), session(SessionStatus.Completed, { unread: true, archived: true })]),
		}, {
			nothing: 'Shop - ~/backend, ~/frontend [0]',
			unread: 'Shop, unread sessions - ~/backend, ~/frontend [0]',
			failingCI: 'Shop, a session has failing CI checks - ~/backend, ~/frontend [0]',
			needsInput: 'Shop, 1 session needs attention - ~/backend, ~/frontend [1]',
			needInput: 'Shop, 2 sessions need attention - ~/backend, ~/frontend [2]',
			archived: 'Shop - ~/backend, ~/frontend [0]',
		});
	});

	test('a new workspace is offered the folders on this computer that were worked in recently and the projects of sessions, each once', () => {
		const recent = (root: URI, label: string): IRecentWorkspace => ({
			workspace: upcastPartial<ISessionWorkspace>({ uri: root, label, folders: [upcastPartial<ISessionFolder>({ root })] }),
			providerId: 'local',
			checked: false,
			source: 'agents',
		});
		const session = (id: string, root: URI, repository?: URI, isArchived = false) => upcastPartial<ISession>({
			sessionId: id,
			isArchived: constObservable(isArchived),
			workspace: constObservable(upcastPartial<ISessionWorkspace>({
				folders: [upcastPartial<ISessionFolder>({ root, gitRepository: repository && upcastPartial<ISessionGitRepository>({ uri: repository }) })],
			})),
		});
		const candidates = getWorkspaceFolderCandidates([
			recent(URI.file('/work/client'), 'client'),
			recent(URI.from({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+host', path: '/work/remote' }), 'remote'),
			recent(URI.file('/work/client'), 'client again'),
		], [
			session('worktree', URI.file('/work/server.worktrees/fix'), URI.file('/work/server')),
			session('recent', URI.file('/work/client')),
			session('archived', URI.file('/work/docs'), undefined, true),
		], extUri);
		assert.deepStrictEqual(candidates.map(({ folder, label }) => ({ folder: folder.path, label })), [
			{ folder: '/work/client', label: 'client' },
			// The project of the session's worktree
			{ folder: '/work/server', label: 'server' },
		]);
	});

	test('a new workspace is named after its folders', () => {
		const folders = ['client', 'server', 'docs'].map(name => URI.file(`/work/${name}`));
		assert.deepStrictEqual(
			[1, 2, 3].map(count => getDefaultWorkspaceName(folders.slice(0, count))),
			['client', 'client + server', 'client + 2 more'],
		);
	});
});

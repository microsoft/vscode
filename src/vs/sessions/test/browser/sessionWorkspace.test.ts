/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Codicon } from '../../../base/common/codicons.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { autorun, constObservable, derived, observableValue } from '../../../base/common/observable.js';
import { basename, isEqual } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import { upcastPartial } from '../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { getSessionWorkspaceDisplayInfo } from '../../../workbench/services/sessions/common/sessionWorkspaceDisplay.js';
import { IChat, ISessionWorkspace, ISessionWorkspaceConfig } from '../../../workbench/services/sessions/common/session.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../../workbench/services/sessions/common/sessionWorkspaces.js';
import { ITestSessionWithChat } from '../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';

suite('Session Workspace Display Info', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function workspace(label: string, directory: URI, workTreeUri?: URI): ISessionWorkspace {
		return {
			uri: directory,
			label,
			icon: Codicon.repo,
			requiresWorkspaceTrust: false,
			isVirtualWorkspace: false,
			folders: [{ root: directory, workingDirectory: workTreeUri ?? directory, name: label, description: undefined, gitRepository: { uri: directory, workTreeUri, baseBranchName: 'main', branchName: `${label}-branch`, gitHubInfo: constObservable(undefined) } }],
		};
	}

	test('describes the active chat\'s workspace rather than the session\'s', () => {
		const tools = URI.file('/src/tools');
		const worktree = URI.file('/src/tools.worktrees/task');
		const session = upcastPartial<ITestSessionWithChat>({
			workspace: constObservable(workspace('vscode', URI.file('/src/vscode'))),
			activeChat: constObservable(upcastPartial<IChat>({ workspace: constObservable(workspace('tools', tools, worktree)) })),
		});

		const info = derived(reader => getSessionWorkspaceDisplayInfo(session, session.activeChat.read(reader), reader)).get();

		assert.deepStrictEqual({ ...info, icon: info?.icon.id }, {
			label: 'tools',
			icon: Codicon.worktreeCompact.id,
			workingDirectoryPath: worktree.fsPath,
			branch: 'tools-branch',
			worktreePending: false,
		});
	});

	test('omits the branch for a repository folder workspace', () => {
		const tools = URI.file('/src/tools');
		const session = upcastPartial<ITestSessionWithChat>({
			workspace: constObservable(workspace('vscode', URI.file('/src/vscode'))),
			activeChat: constObservable(upcastPartial<IChat>({ workspace: constObservable(workspace('tools', tools)) })),
		});

		const info = derived(reader => getSessionWorkspaceDisplayInfo(session, session.activeChat.read(reader), reader)).get();

		assert.deepStrictEqual({ ...info, icon: info?.icon.id }, {
			label: 'tools',
			icon: Codicon.folderCompact.id,
			workingDirectoryPath: tools.fsPath,
			branch: undefined,
			worktreePending: false,
		});
	});

	suite('title of a session in a workspace', () => {
		const alpha = URI.file('/src/alpha');
		const beta = URI.file('/src/beta');
		const gamma = URI.file('/src/gamma');
		const productFile = URI.file('/workspaces/product.code-workspace');
		const product: ISessionWorkspaceConfig = { uri: productFile, name: 'product', folders: [alpha, beta] };

		function folders(...uris: URI[]): ISessionWorkspace {
			const [first, ...others] = uris;
			const main = workspace(basename(first), first);
			return { ...main, folders: [...main.folders, ...others.map(uri => workspace(basename(uri), uri).folders[0])] };
		}

		function catalogue(enabled: boolean, ...known: IRecentSessionWorkspace[]) {
			const workspaces = observableValue<readonly IRecentSessionWorkspace[]>('workspaces', known);
			const service = upcastPartial<ISessionWorkspacesService>({
				enabled: constObservable(enabled),
				workspaces,
				getWorkspace: uri => workspaces.get().find(candidate => isEqual(candidate.uri, uri) || candidate.previousUris?.some(previous => isEqual(previous, uri))),
			});
			return { workspaces, service };
		}

		function titleOf(sessionWorkspace: ISessionWorkspace, workspaces: ISessionWorkspacesService | undefined): string | undefined {
			const chat = upcastPartial<IChat>({ workspace: constObservable(sessionWorkspace) });
			const session = upcastPartial<ITestSessionWithChat>({ workspace: constObservable(sessionWorkspace), activeChat: constObservable(chat) });
			return derived(reader => getSessionWorkspaceDisplayInfo(session, chat, reader, workspaces)?.label).get();
		}

		test('names the workspace the session runs in, not its default folder', () => {
			const { service } = catalogue(true, { uri: productFile, name: 'product', folders: [alpha, beta], owned: false });
			assert.strictEqual(titleOf({ ...folders(alpha, beta), workspaceConfig: product }, service), 'product');
		});

		test('names a workspace file the catalogue does not know as the session recorded it', () => {
			const { service } = catalogue(true);
			assert.strictEqual(titleOf({ ...folders(alpha, beta), workspaceConfig: product }, service), 'product');
		});

		test('follows a rename of an owned workspace, also to a new file', () => {
			const { workspaces, service } = catalogue(true, { uri: productFile, name: 'product', folders: [alpha, beta], owned: true });
			const chat = upcastPartial<IChat>({ workspace: constObservable<ISessionWorkspace>({ ...folders(alpha, beta), workspaceConfig: product }) });
			const session = upcastPartial<ITestSessionWithChat>({ workspace: chat.workspace, activeChat: constObservable(chat) });
			const titles: (string | undefined)[] = [];
			const store = new DisposableStore();
			store.add(autorun(reader => titles.push(getSessionWorkspaceDisplayInfo(session, chat, reader, service)?.label)));
			workspaces.set([{ uri: URI.file('/workspaces/platform.code-workspace'), name: 'platform', folders: [alpha, beta], owned: true, previousUris: [productFile] }], undefined);
			store.dispose();
			assert.deepStrictEqual(titles, ['product', 'platform']);
		});

		test('keeps the workspace name after a folder was added to the session', () => {
			const { service } = catalogue(true, { uri: productFile, name: 'product', folders: [alpha, beta], owned: true });
			assert.strictEqual(titleOf({ ...folders(alpha, beta, gamma), workspaceConfig: product }, service), 'product');
		});

		test('names the folder of a session created for a folder', () => {
			const { service } = catalogue(true, { uri: productFile, name: 'product', folders: [alpha, beta], owned: true });
			assert.strictEqual(titleOf(folders(alpha), service), 'alpha');
		});

		test('names the default folder of an untitled multi-root session', () => {
			const { service } = catalogue(true);
			assert.strictEqual(titleOf(folders(alpha, beta), service), 'alpha');
		});

		test('names the default folder while workspaces are disabled', () => {
			const { service } = catalogue(false, { uri: productFile, name: 'product', folders: [alpha, beta], owned: true });
			assert.strictEqual(titleOf({ ...folders(alpha, beta), workspaceConfig: product }, service), 'alpha');
		});
	});
});

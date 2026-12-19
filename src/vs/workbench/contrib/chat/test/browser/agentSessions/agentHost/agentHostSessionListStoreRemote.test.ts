/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import { Schemas } from '../../../../../../../base/common/network.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { IAgentHostConnectionsService } from '../../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { createAgentHostResourceUriMapper, toAgentHostUri } from '../../../../../../../platform/agentHost/common/agentHostUri.js';
import { IAgentSessionMetadata } from '../../../../../../../platform/agentHost/common/agentService.js';
import { type INotification } from '../../../../../../../platform/agentHost/common/state/sessionActions.js';
import { ROOT_STATE_URI, SessionStatus } from '../../../../../../../platform/agentHost/common/state/sessionState.js';
import { TestInstantiationService } from '../../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../../platform/log/common/log.js';
import { IWorkspace, IWorkspaceContextService, IWorkspaceFoldersChangeEvent, IWorkspaceFolder } from '../../../../../../../platform/workspace/common/workspace.js';
import { AgentHostSessionListStore, IAgentHostSessionListConnection } from '../../../../browser/agentSessions/agentHost/agentHostSessionListStore.js';

suite('AgentHostSessionListStore - remote host sharing the file system', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const authority = 'remote.example__8081';
	const resourceUris = createAgentHostResourceUriMapper(authority);
	/** Compares this host's `file:` working directories with the window's folders, as the remote contribution does. */
	const toWorkspaceUri = (directory: URI) => {
		const hostDirectory = resourceUris.toAgentHost(directory);
		return hostDirectory.scheme === Schemas.file ? hostDirectory : undefined;
	};

	/** A session as the protocol client lists it: its working directories and project wrapped in the client's URI space. */
	const session = (id: string, workingDirectories: readonly URI[], project?: URI): IAgentSessionMetadata => ({
		session: URI.from({ scheme: 'copilot', path: `/${id}` }),
		startTime: 0,
		modifiedTime: 0,
		workingDirectories: workingDirectories.map(directory => toAgentHostUri(directory, authority)),
		...(project ? { project: { uri: toAgentHostUri(project, authority), displayName: id } } : {}),
	});

	/** The list of a window on `folders`, whose folder is at `primary` when it is elsewhere, such as at a linked checkout. */
	function createList(sessions: readonly IAgentSessionMetadata[], options: { readonly toWorkspaceUri?: (directory: URI) => URI | undefined; readonly filterToWorkspace?: boolean; readonly folders?: URI[]; readonly primary?: URI }) {
		let folders = options.folders ?? [URI.file('/work/a')];
		const onDidChangeWorkspaceFolders = store.add(new Emitter<IWorkspaceFoldersChangeEvent>());
		const onDidNotification = store.add(new Emitter<INotification>());
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IAgentHostConnectionsService, upcastPartial<IAgentHostConnectionsService>({ registerSessionResource: (backendSession: URI) => backendSession }));
		instantiationService.stub(IWorkspaceContextService, upcastPartial<IWorkspaceContextService>({
			getWorkspace: () => upcastPartial<IWorkspace>({ uri: options.primary ?? folders[0], folders: folders.map(uri => upcastPartial<IWorkspaceFolder>({ uri })) }),
			onDidChangeWorkspaceFolders: onDidChangeWorkspaceFolders.event,
			onDidChangeWorkbenchState: Event.None,
		}));
		const connection: IAgentHostSessionListConnection = {
			onDidNotification: onDidNotification.event,
			resourceUris,
			listSessions: async () => [...sessions],
			disposeChat: async () => { },
			disposeSession: async () => { },
			dispatch: () => { },
		};
		const list = store.add(instantiationService.createInstance(AgentHostSessionListStore, connection, { connectionAuthority: authority, toWorkspaceUri: options.toWorkspaceUri, filterToWorkspace: options.filterToWorkspace }));
		return {
			list,
			shown: () => list.getSessions('copilot').map(entry => entry.rawId).sort(),
			notify: (notification: INotification) => onDidNotification.fire(notification),
			setFolders: (uris: URI[]) => {
				folders = uris;
				onDidChangeWorkspaceFolders.fire({ added: [], removed: [], changed: [] });
			},
			settle: async () => {
				await new Promise<void>(resolve => setTimeout(resolve, 0));
				await list.refresh(CancellationToken.None);
			},
		};
	}

	test('lists the sessions working in a folder of the window, also one the host adds, and not those working elsewhere', async () => {
		const { shown, notify, settle } = createList([
			session('in-folder', [URI.file('/work/a/src')]),
			session('elsewhere', [URI.file('/work/b')]),
		], { toWorkspaceUri });
		await settle();
		const listed = shown();
		const added = (id: string, directory: URI) => notify({ type: 'root/sessionAdded', channel: ROOT_STATE_URI, summary: { resource: URI.from({ scheme: 'copilot', path: `/${id}` }).toString(), provider: 'copilot', title: id, status: SessionStatus.Idle, createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(), workingDirectories: [directory.toString()] } });
		// The host announces its own `file:` paths
		added('added-in-folder', URI.file('/work/a/lib'));
		added('added-elsewhere', URI.file('/work/c'));

		assert.deepStrictEqual({ listed, afterNotifications: shown() }, {
			listed: ['in-folder'],
			afterNotifications: ['added-in-folder', 'in-folder'],
		});
	});

	test('keeps listing the sessions without a working directory it can compare with the window\'s folders', async () => {
		const { shown, settle } = createList([
			session('no-directory', []),
			// Not a path on the host's file system
			{ ...session('virtual', []), workingDirectories: [toAgentHostUri(URI.from({ scheme: 'vscode-vfs', authority: 'github', path: '/owner/repo' }), authority)] },
			// A directory of another host
			{ ...session('other-host', []), workingDirectories: [toAgentHostUri(URI.file('/work/b'), 'other.example__8081')] },
			session('elsewhere', [URI.file('/work/b')]),
		], { toWorkspaceUri });
		await settle();

		assert.deepStrictEqual(shown(), ['no-directory', 'other-host', 'virtual']);
	});

	test('lists every session of a host that does not share the file system', async () => {
		const { shown, settle } = createList([
			session('in-folder', [URI.file('/work/a/src')]),
			session('elsewhere', [URI.file('/work/b')]),
		], { filterToWorkspace: false });
		await settle();

		assert.deepStrictEqual(shown(), ['elsewhere', 'in-folder']);
	});

	test('lists the sessions of the window\'s folders again as they change', async () => {
		const { shown, setFolders, settle } = createList([
			session('in-a', [URI.file('/work/a/src')]),
			session('in-b', [URI.file('/work/b')]),
		], { toWorkspaceUri });
		await settle();
		const before = shown();
		setFolders([URI.file('/work/b')]);
		await settle();

		assert.deepStrictEqual({ before, after: shown() }, { before: ['in-a'], after: ['in-b'] });
	});

	test('while the window\'s folder is at a linked checkout, lists the sessions of its primary location by their project, not those of a repository nested in it', async () => {
		const { shown, settle } = createList([
			session('in-checkout', [URI.file('/work/a.worktrees/feature/src')]),
			session('primary', [URI.file('/work/a/src')], URI.file('/work/a')),
			// Works in the primary location, but its project is a repository inside it
			session('nested', [URI.file('/work/a/nested/src')], URI.file('/work/a/nested')),
		], { toWorkspaceUri, folders: [URI.file('/work/a.worktrees/feature')], primary: URI.file('/work/a') });
		await settle();

		assert.deepStrictEqual(shown(), ['in-checkout', 'primary']);
	});

	test('keeps the working directories of a listed session in the client\'s URI space', async () => {
		const { list, settle } = createList([session('in-folder', [URI.file('/work/a/src')])], { toWorkspaceUri });
		await settle();

		assert.deepStrictEqual(list.getSessions('copilot').map(entry => entry.summary.workingDirectories), [
			[toAgentHostUri(URI.file('/work/a/src'), authority).toString()],
		]);
	});
});

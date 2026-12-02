/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { extUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { ISession, ISessionWorkspace } from '../../../../services/sessions/common/session.js';
import { SessionWorkspaceAdoptionContribution } from '../../browser/sessionWorkspaceAdoption.contribution.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../common/sessionsManagement.js';
import { IRecentSessionWorkspace } from '../../common/sessionWorkspaces.js';
import { TestSessionWorkspacesService } from './testSessionWorkspacesService.js';

suite('SessionWorkspaceAdoptionContribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const folders = [URI.file('/work/client'), URI.file('/work/server')];
	const untitled = URI.file('/user/Workspaces/1700000000000/workspace.json');
	const app: IRecentSessionWorkspace = { uri: URI.file('/workspaces/app.code-workspace'), name: 'App', folders, owned: true };

	/** A workspaces service that records the workspace files it is asked to adopt, and answers as a test tells it to. */
	class RecordingWorkspacesService extends TestSessionWorkspacesService {
		readonly adopted: string[] = [];
		answer: (workspaceFile: URI) => IRecentSessionWorkspace | undefined = () => undefined;
		override async adoptWorkspace(workspaceFile?: URI): Promise<IRecentSessionWorkspace | undefined> {
			this.adopted.push(workspaceFile!.path);
			const workspace = this.answer(workspaceFile!);
			if (workspace) {
				this.managedWorkspaces.set([...this.managedWorkspaces.get(), workspace], undefined);
			}
			return workspace;
		}
	}

	function createSession(workspaceFile: URI | undefined, archived = false) {
		const isArchived = observableValue('isArchived', archived);
		const session = upcastPartial<ISession>({
			isArchived,
			workspace: constObservable(upcastPartial<ISessionWorkspace>({ uri: folders[0], ...(workspaceFile ? { workspaceConfig: { uri: workspaceFile, name: 'workspace', folders } } : {}) })),
		});
		return { session, isArchived };
	}

	function createWindow(managed: readonly IRecentSessionWorkspace[] = []) {
		const workspaces = new RecordingWorkspacesService(managed);
		const sessions: ISession[] = [];
		const onDidChangeSessions = store.add(new Emitter<ISessionsChangeEvent>());
		const management = upcastPartial<ISessionsManagementService>({ onDidChangeSessions: onDidChangeSessions.event, getSessions: () => sessions });
		store.add(new SessionWorkspaceAdoptionContribution(workspaces, management, upcastPartial<IUriIdentityService>({ extUri }), new NullLogService()));
		return {
			workspaces,
			/** Lists the sessions, as their providers do, and waits for the workspaces they get. */
			list: async (...added: ISession[]) => {
				sessions.push(...added);
				onDidChangeSessions.fire({ added, removed: [], changed: [] });
				await timeout(0);
			},
		};
	}

	test('gives the workspace file of a listed session a workspace once, not one the window has, one of an archived session, or one on another computer', async () => {
		const window = createWindow([{ ...app, previousUris: [URI.file('/user/Workspaces/1600000000000/workspace.json')] }]);
		window.workspaces.answer = file => ({ uri: URI.file('/owned/adopted.code-workspace'), name: 'Adopted', folders, owned: true, previousUris: [file] });
		const archived = createSession(URI.file('/work/archived.code-workspace'), true);

		await window.list(
			createSession(untitled).session,
			createSession(untitled).session,
			createSession(app.uri).session,
			createSession(URI.file('/user/Workspaces/1600000000000/workspace.json')).session,
			createSession(undefined).session,
			createSession(URI.parse('vscode-remote://ssh-remote+box/work/remote.code-workspace')).session,
			archived.session,
		);
		const listed = [...window.workspaces.adopted];
		// A session that is restored is listed as any other
		archived.isArchived.set(false, undefined);
		await timeout(0);

		assert.deepStrictEqual({ listed, restored: window.workspaces.adopted }, {
			listed: ['/user/Workspaces/1700000000000/workspace.json'],
			restored: ['/user/Workspaces/1700000000000/workspace.json', '/work/archived.code-workspace'],
		});
	});

	test('a workspace file that gets no workspace, as one the user removed, is asked for again only once the workspaces change; one that fails, never', async () => {
		const window = createWindow();
		const failing = URI.file('/work/gone.code-workspace');
		window.workspaces.adoptWorkspace = async workspaceFile => {
			window.workspaces.adopted.push(workspaceFile!.path);
			if (extUri.isEqual(workspaceFile, failing)) {
				throw new Error('Unable to read the workspace file');
			}
			return undefined;
		};

		await window.list(createSession(untitled).session, createSession(failing).session);
		await window.list(createSession(untitled).session);
		const whileUnchanged = [...window.workspaces.adopted];
		window.workspaces.managedWorkspaces.set([app], undefined);
		await timeout(0);

		assert.deepStrictEqual({ whileUnchanged, afterWorkspacesChanged: window.workspaces.adopted }, {
			whileUnchanged: ['/user/Workspaces/1700000000000/workspace.json', '/work/gone.code-workspace'],
			afterWorkspacesChanged: ['/user/Workspaces/1700000000000/workspace.json', '/work/gone.code-workspace', '/user/Workspaces/1700000000000/workspace.json'],
		});
	});

	test('gives no workspaces while workspaces are off, and those of the listed sessions as they are turned on', async () => {
		const window = createWindow();
		window.workspaces.enabled.set(false, undefined);
		await window.list(createSession(untitled).session);
		const whileOff = [...window.workspaces.adopted];
		window.workspaces.enabled.set(true, undefined);
		await timeout(0);

		assert.deepStrictEqual({ whileOff, turnedOn: window.workspaces.adopted }, { whileOff: [], turnedOn: ['/user/Workspaces/1700000000000/workspace.json'] });
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { extUri } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { ISessionHost } from '../../../../../services/sessions/browser/sessionHost.js';
import { ISessionsPartService, ISessionView } from '../../../../../services/sessions/browser/sessionsPartService.js';
import { ISessionFolder, ISessionWorkspace } from '../../../../../services/sessions/common/session.js';
import { ISelectWorkspaceOptions, WorkspaceSelectionOrigin } from '../../../../../services/sessions/common/workspaceSelection.js';
import { ISessionsService } from '../../../browser/sessionsService.js';
import { ActiveWorkspaceSessionController } from '../../../browser/workspaceRail/activeWorkspaceNewSession.js';
import { IActiveSessionWorkspaceService } from '../../../common/activeSessionWorkspace.js';
import { ISessionsManagementService } from '../../../common/sessionsManagement.js';
import { IRecentSessionWorkspace } from '../../../common/sessionWorkspaces.js';
import { ITestSessionWithChat, withCreatedStatus } from '../sessionHostTestUtils.js';
import { TestActiveSessionWorkspaceService } from '../testSessionWorkspacesService.js';

suite('ActiveWorkspaceSessionController', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const workspace = (name: string): IRecentSessionWorkspace => ({ uri: URI.file(`/workspaces/${name}.code-workspace`), name, folders: [URI.file(`/work/${name}/client`), URI.file(`/work/${name}/server`)], owned: true });
	const app = workspace('app');
	const docs = workspace('docs');

	let sessionCount = 0;
	/** A session, or a new chat that is not sent yet, of the workspace of `workspaceFile` or of a folder alone. */
	function createSession(created: boolean, workspaceFile?: URI): ITestSessionWithChat {
		return upcastPartial<ITestSessionWithChat>({
			sessionId: `session-${sessionCount++}`,
			...withCreatedStatus(constObservable(created)),
			workspace: constObservable(upcastPartial<ISessionWorkspace>({
				folders: [upcastPartial<ISessionFolder>({ root: URI.file('/work/folder') })],
				...(workspaceFile ? { workspaceConfig: { uri: workspaceFile, name: 'Workspace', folders: [] } } : {}),
			})),
		});
	}

	/** A window with the rail that knows the workspaces `app` and `docs`, with the one view of its new chat. */
	function createWindow() {
		const instantiationService = store.add(new TestInstantiationService());
		const rail = new TestActiveSessionWorkspaceService([app, docs]);
		const activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', undefined);
		const initialRestoreComplete = observableValue('restored', true);
		const selections: string[] = [];
		// As the composer does: a default leaves a folder the user chose as it is
		let userChose = false;
		let selectionId = 0;
		instantiationService.stub(IUriIdentityService, upcastPartial<IUriIdentityService>({ extUri }));
		instantiationService.stub(IActiveSessionWorkspaceService, rail);
		instantiationService.stub(ISessionsService, upcastPartial<ISessionsService>({ gridHost: upcastPartial<ISessionHost>({ session: activeSession }), initialRestoreComplete }));
		instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({ resolveWorkspace: () => ({ providerId: 'local', workspace: upcastPartial({}) }) }));
		instantiationService.stub(ISessionsPartService, upcastPartial<ISessionsPartService>({
			getSessionView: () => upcastPartial<ISessionView>({
				getWorkspaceSelectionId: () => selectionId,
				selectWorkspace: (_folder: URI, options?: ISelectWorkspaceOptions) => {
					if (options?.isDefault && userChose) {
						return 'preserved';
					}
					selectionId++;
					selections.push(`${options?.workspaceConfig?.name ?? `folder ${_folder.path}`}:${options?.selectionOrigin === WorkspaceSelectionOrigin.User ? 'user' : options?.isDefault ? 'default' : 'window'}`);
					return 'applied';
				},
			}),
		}));
		store.add(instantiationService.createInstance(ActiveWorkspaceSessionController, Promise.resolve()));
		return {
			rail, activeSession, initialRestoreComplete, selections,
			/** The user chooses another folder in the new chat, or the workspace of `workspaceFile`, which becomes a new chat of that. */
			chooseFolder: (workspaceFile?: URI) => {
				userChose = true;
				selectionId++;
				activeSession.set(createSession(false, workspaceFile), undefined);
			},
			/** Lets the new chat take what it was asked to. */
			settle: () => timeout(0),
		};
	}

	test('a new chat takes the workspace the window is switched to as the user\'s choice, and one shown later by default only', async () => {
		const window = createWindow();
		window.rail.setActiveWorkspace(app.uri);
		await window.settle();
		// The new chat is in the workspace now, and the user opens another
		window.activeSession.set(createSession(false, app.uri), undefined);
		window.activeSession.set(createSession(false), undefined);
		await window.settle();
		window.rail.setActiveWorkspace(docs.uri);
		await window.settle();

		assert.deepStrictEqual(window.selections, ['app:user', 'app:default', 'docs:user']);
	});

	test('a folder the user chooses in the new chat is kept, also in a window that was switched to a workspace it already showed', async () => {
		const run = async (shown: ITestSessionWithChat) => {
			const window = createWindow();
			window.activeSession.set(shown, undefined);
			window.rail.setActiveWorkspace(app.uri);
			await window.settle();
			window.chooseFolder();
			await window.settle();
			return window.selections;
		};

		assert.deepStrictEqual({
			newChatOfWorkspace: await run(createSession(false, app.uri)),
			sessionOfWorkspace: await run(createSession(true, app.uri)),
		}, { newChatOfWorkspace: [], sessionOfWorkspace: [] });
	});

	test('a new chat at Home is in no workspace of the rail: it takes the default folder alone of the workspace the window leaves, and of one it starts in by default, but not as the rail is turned off', async () => {
		const leave = async (leave: (window: ReturnType<typeof createWindow>) => void) => {
			const window = createWindow();
			window.rail.setActiveWorkspace(app.uri);
			window.activeSession.set(createSession(false, app.uri), undefined);
			await window.settle();
			leave(window);
			await window.settle();
			return window.selections;
		};
		const atHome = async (show: (window: ReturnType<typeof createWindow>) => void) => {
			const window = createWindow();
			show(window);
			await window.settle();
			return window.selections;
		};

		assert.deepStrictEqual({
			left: await leave(window => window.rail.setActiveWorkspace(undefined)),
			railOff: await leave(window => { window.rail.enabled.set(false, undefined); window.rail.activeWorkspace.set(undefined, undefined); }),
			// As a new chat that starts in the workspace used last
			byDefault: await atHome(window => window.activeSession.set(createSession(false, app.uri), undefined)),
			// A workspace the user chooses at Home stays: its session takes the window to that workspace
			chosen: await atHome(window => window.chooseFolder(app.uri)),
			// A workspace the window cannot be switched to is listed at Home
			notOfRail: await atHome(window => window.activeSession.set(createSession(false, URI.file('/elsewhere/other.code-workspace')), undefined)),
		}, { left: ['folder /work/folder:window'], railOff: [], byDefault: ['folder /work/folder:default'], chosen: [], notOfRail: [] });
	});

	test('a new chat stays as it is while a workspace is being added, takes the workspace once it is created, and a session the window is taken to stops adding', async () => {
		const add = async (rail: boolean, finish: (window: ReturnType<typeof createWindow>) => void) => {
			const window = createWindow();
			window.rail.enabled.set(rail, undefined);
			window.rail.setActiveWorkspace(app.uri);
			window.activeSession.set(createSession(false, app.uri), undefined);
			await window.settle();
			window.rail.startAddingWorkspace();
			await window.settle();
			const whileAdding = [...window.selections];
			finish(window);
			await window.settle();
			return { whileAdding, after: window.selections.slice(whileAdding.length), stillAdding: window.rail.isAddingWorkspace.get() };
		};

		assert.deepStrictEqual({
			// As the first folder the user chooses creates the workspace, which the window is switched to
			created: await add(true, window => window.rail.setActiveWorkspace(docs.uri)),
			cancelled: await add(true, window => window.rail.stopAddingWorkspace()),
			sent: await add(true, window => window.activeSession.set(createSession(true, app.uri), undefined)),
			withoutRail: await add(false, window => window.rail.stopAddingWorkspace()),
		}, {
			created: { whileAdding: [], after: ['docs:user'], stillAdding: false },
			cancelled: { whileAdding: [], after: [], stillAdding: false },
			sent: { whileAdding: [], after: [], stillAdding: false },
			withoutRail: { whileAdding: [], after: [], stillAdding: false },
		});
	});

	test('a workspace whose file moves is the workspace the window is in, which keeps a folder the user chose', async () => {
		const window = createWindow();
		window.rail.setActiveWorkspace(app.uri);
		await window.settle();
		window.chooseFolder();
		await window.settle();
		window.rail.activeWorkspace.set({ ...app, uri: URI.file('/workspaces/renamed.code-workspace'), previousUris: [app.uri] }, undefined);
		await window.settle();

		assert.deepStrictEqual(window.selections, ['app:user']);
	});

	test('a session the window is taken to that is not of its workspace switches the window to where that session is listed', () => {
		const window = createWindow();
		const active = () => window.rail.activeWorkspace.get()?.name ?? 'Home';
		window.rail.setActiveWorkspace(app.uri);
		window.activeSession.set(createSession(true, app.uri), undefined);
		const sessionOfWorkspace = active();
		window.activeSession.set(createSession(true, docs.uri), undefined);
		const sessionOfOtherWorkspace = active();
		window.activeSession.set(createSession(true), undefined);
		const sessionOfFolder = active();
		// Home lists the sessions of no workspace: one of a workspace takes the window to it, one of a folder leaves it at Home
		window.activeSession.set(createSession(true, app.uri), undefined);
		const fromHome = active();
		window.rail.setActiveWorkspace(undefined);
		window.activeSession.set(createSession(true), undefined);
		const atHome = active();
		// Switching the window does not take it back to the session it still shows
		window.rail.setActiveWorkspace(docs.uri);

		assert.deepStrictEqual({ sessionOfWorkspace, sessionOfOtherWorkspace, sessionOfFolder, fromHome, atHome, switched: active() }, {
			sessionOfWorkspace: 'app',
			sessionOfOtherWorkspace: 'docs',
			sessionOfFolder: 'Home',
			fromHome: 'app',
			atHome: 'Home',
			switched: 'docs',
		});
	});

	test('turning the rail on returns the window to its workspace only with a session of that workspace', () => {
		/** The rail is turned off in `app`, the window shows `shown` meanwhile, and the rail is turned on again. */
		const run = (shown: ITestSessionWithChat) => {
			const window = createWindow();
			window.rail.setActiveWorkspace(app.uri);
			// As the service does: a window without the rail is at Home, and returns to its workspace with the rail
			window.rail.enabled.set(false, undefined);
			window.rail.activeWorkspace.set(undefined, undefined);
			window.activeSession.set(shown, undefined);
			window.rail.activeWorkspace.set(app, undefined);
			window.rail.enabled.set(true, undefined);
			return window.rail.activeWorkspace.get()?.name ?? 'Home';
		};

		assert.deepStrictEqual({ sessionOfWorkspace: run(createSession(true, app.uri)), sessionOfFolder: run(createSession(true)) }, { sessionOfWorkspace: 'app', sessionOfFolder: 'Home' });
	});

	test('a window that restores what it showed stays in its workspace, also with a session that has yet to tell its workspace', () => {
		const window = createWindow();
		window.initialRestoreComplete.set(false, undefined);
		window.rail.setActiveWorkspace(app.uri);
		window.activeSession.set(createSession(true), undefined);
		window.initialRestoreComplete.set(true, undefined);
		const restored = window.rail.activeWorkspace.get()?.name;
		// A session that is still loading does not tell where it is listed
		window.activeSession.set(upcastPartial<ITestSessionWithChat>({ sessionId: 'loading', ...withCreatedStatus(constObservable(true)), workspace: constObservable(undefined) }), undefined);

		assert.deepStrictEqual({ restored, loading: window.rail.activeWorkspace.get()?.name }, { restored: 'app', loading: 'app' });
	});
});

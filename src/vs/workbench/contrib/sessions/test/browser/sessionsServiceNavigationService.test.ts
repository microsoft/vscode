/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ISessionGridPane, SessionGridPaneKind } from '../../../../services/sessions/browser/sessionGridPane.js';
import { ISessionHost, ISessionHostService } from '../../../../services/sessions/browser/sessionHost.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { ISessionsPartService, ISessionView } from '../../../../services/sessions/browser/sessionsPartService.js';
import { IChat, ISession, ISessionFolder, ISessionWorkspace } from '../../../../services/sessions/common/session.js';
import { SessionsServiceNavigationService } from '../../browser/sessionsServiceNavigationService.js';
import { ISessionsService } from '../../browser/sessionsService.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../common/sessionWorkspaces.js';
import { INewSessionComposerService } from '../../browser/newSessionComposerService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ISessionsNavigationService } from '../../browser/sessionsNavigationService.js';
import { SessionHostService } from '../../browser/sessionHostService.js';

suite('SessionsServiceNavigationService', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const session = upcastPartial<ISession>({ sessionId: 'a', resource: URI.parse('session:/a') });
	const other = upcastPartial<ISession>({ sessionId: 'b', resource: URI.parse('session:/b') });
	const chat = upcastPartial<IChat>({ resource: URI.parse('chat:/a/side') });

	/** The navigation over `sessionsService` and `sessionsPartService`, whose other services do nothing. */
	function navigation(sessionsService: ISessionsService, sessionsPartService: ISessionsPartService, sessionsManagementService = upcastPartial<ISessionsManagementService>({}), sessionWorkspacesService = upcastPartial<ISessionWorkspacesService>({ enabled: constObservable(false) })) {
		return new SessionsServiceNavigationService(sessionsService, sessionsPartService, sessionsManagementService, upcastPartial<INewSessionComposerService>({ notifyUserWorkspaceSelection: () => { } }), upcastPartial<ICommandService>({}), sessionWorkspacesService);
	}

	/** The navigation over a sessions service that records what it is asked, with the grid's active pane showing `active` and its open chats. */
	function create(active?: { readonly session: ISession; readonly openChats: readonly IChat[] }) {
		const calls: unknown[][] = [];
		const record = (name: string) => async (...args: unknown[]) => { calls.push([name, ...args]); };
		const gridHost = upcastPartial<ISessionHost>({});
		const slotPanes = constObservable<readonly ISessionGridPane[]>([]);
		const sessionsService = upcastPartial<ISessionsService>({
			gridHost,
			slotPanes,
			openSession: record('openSession'),
			openSessionToSide: record('openSessionToSide'),
			openChat: record('openChat'),
			openChatToSide: record('openChatToSide'),
			canOpenSession: async candidate => { calls.push(['canOpenSession', candidate]); return candidate === session; },
			focusActiveSession: () => { calls.push(['focusActiveSession']); },
			closeChat: record('closeChat'),
		});
		const pane = active && upcastPartial<ISessionGridPane>({ session: constObservable(active.session), tabs: upcastPartial<ISessionGridPane['tabs']>({ openChats: constObservable(active.openChats) }) });
		const sessionsPartService = upcastPartial<ISessionsPartService>({ getActiveSessionView: () => pane && upcastPartial<ISessionView>({ pane: constObservable(pane) }) });
		return { host: navigation(sessionsService, sessionsPartService), calls, gridHost, slotPanes };
	}

	test('is created with the real session host service of the Agents window, which depends on it, without a cycle', () => {
		const gridHost = upcastPartial<ISessionHost>({});
		const services = new ServiceCollection(
			[ISessionsNavigationService, new SyncDescriptor(SessionsServiceNavigationService)],
			[ISessionHostService, new SyncDescriptor(SessionHostService)],
			[ISessionsService, upcastPartial<ISessionsService>({ gridHost })],
			[ISessionsPartService, upcastPartial<ISessionsPartService>({})],
			[ISessionsManagementService, upcastPartial<ISessionsManagementService>({})],
			[INewSessionComposerService, upcastPartial<INewSessionComposerService>({})],
			[ICommandService, upcastPartial<ICommandService>({})],
			[ISessionWorkspacesService, upcastPartial<ISessionWorkspacesService>({})],
			[IEditorGroupsService, upcastPartial<IEditorGroupsService>({})],
		);
		const instantiationService = new InstantiationService(services, true);
		try {
			const created = instantiationService.invokeFunction(accessor => ({
				hostService: accessor.get(ISessionHostService),
				navigation: accessor.get(ISessionsNavigationService),
			}));
			assert.deepStrictEqual({ hostWindow: created.hostService.hosts.get()[0] === gridHost, navigationWindow: created.navigation.mainWindowHost === gridHost }, { hostWindow: true, navigationWindow: true });
		} finally {
			instantiationService.dispose();
		}
	});

	test('forwards every navigation to the sessions service of the Agents window as is', async () => {
		const { host, calls, gridHost, slotPanes } = create();
		const options = { preserveFocus: true };

		await host.openSession(session.resource, options);
		await host.openSessionToSide(session, options);
		await host.openChat(session, chat.resource, options);
		await host.openChatToSide(session, chat.resource, options);
		const canOpen = [await host.canOpenSession(session), await host.canOpenSession(other)];
		host.focusActiveSession();

		assert.deepStrictEqual({ mainWindowHost: host.mainWindowHost === gridHost, slotPanes: host.slotPanes === slotPanes, canOpen, calls }, {
			mainWindowHost: true,
			slotPanes: true,
			canOpen: [true, false],
			calls: [
				['openSession', session.resource, options],
				['openSessionToSide', session, options],
				['openChat', session, chat.resource, options],
				['openChatToSide', session, chat.resource, options],
				['canOpenSession', session],
				['canOpenSession', other],
				['focusActiveSession'],
			],
		});
	});

	test('closes an archived chat only where the grid\'s active pane shows it as an open chat of its session', async () => {
		const closed = async (active: { readonly session: ISession; readonly openChats: readonly IChat[] } | undefined) => {
			const { host, calls } = create(active);
			await host.closeArchivedChat(session, chat);
			return calls;
		};

		assert.deepStrictEqual({
			shown: await closed({ session, openChats: [upcastPartial<IChat>({ resource: chat.resource })] }),
			notOpen: await closed({ session, openChats: [] }),
			otherSession: await closed({ session: other, openChats: [chat] }),
			noPane: await closed(undefined),
		}, {
			shown: [['closeChat', session, { resource: chat.resource }, { showNewSession: true }]],
			notOpen: [],
			otherSession: [],
			noPane: [],
		});
	});

	test('closes a session with its detached panes, and leaves the grid alone when it does not show the session; Reopen Closed Chat or Session does not bring it back', async () => {
		const closed = async (panes: readonly { readonly session: ISession; readonly kind: SessionGridPaneKind }[]) => {
			const calls: string[] = [];
			const live = observableValue<readonly ISessionGridPane[]>('panes', panes.map(({ session, kind }) => upcastPartial<ISessionGridPane>({ session: constObservable(session), kind })));
			const sessionsService = upcastPartial<ISessionsService>({
				panes: live,
				// A detached pane closes by returning its chat to its session's slot, which shows when it did not.
				closePane: pane => {
					calls.push(`closePane ${pane.kind} ${pane.session.get()?.sessionId}`);
					const remaining = live.get().filter(candidate => candidate !== pane);
					const hasSlot = remaining.some(candidate => candidate.kind === SessionGridPaneKind.Slot && candidate.session.get() === pane.session.get());
					live.set(hasSlot ? remaining : [...remaining, upcastPartial<ISessionGridPane>({ session: pane.session, kind: SessionGridPaneKind.Slot })], undefined);
				},
				closeSession: (target, options) => { calls.push(`closeSession ${target?.sessionId} skipHistory=${options?.skipHistory}`); },
				forgetClosedSession: target => { calls.push(`forgetClosedSession ${target.sessionId}`); },
			});
			await navigation(sessionsService, upcastPartial<ISessionsPartService>({})).closeSession(session);
			return calls;
		};

		assert.deepStrictEqual({
			slotAndDetached: await closed([{ session, kind: SessionGridPaneKind.Slot }, { session, kind: SessionGridPaneKind.Detached }, { session: other, kind: SessionGridPaneKind.Slot }]),
			detachedOnly: await closed([{ session, kind: SessionGridPaneKind.Detached }]),
			notShown: await closed([{ session: other, kind: SessionGridPaneKind.Slot }]),
		}, {
			slotAndDetached: ['forgetClosedSession a', 'closePane detached a', 'closeSession a skipHistory=true'],
			detachedOnly: ['forgetClosedSession a', 'closePane detached a', 'closeSession a skipHistory=true'],
			notShown: ['forgetClosedSession a'],
		});
	});
	test('opens a new session like a session in the new-session view: in the workspace file it was created in, as it is now, else in its folder, or where its provider creates them, else with its environment only', async () => {
		const folder = URI.file('/b');
		const alternate = URI.parse('sandbox://host/b');
		// A workspace whose default folder changed since the session was created in it
		const workspace: IRecentSessionWorkspace = { uri: URI.file('/workspaces/ab.code-workspace'), name: 'AB', folders: [URI.file('/a'), folder], owned: true };
		const like = (sessionId: string, providerId: string, root: URI | undefined, workspaceFile?: URI) => upcastPartial<ISession>({ sessionId, providerId, sessionType: `${providerId}-type`, resource: URI.parse(`session:/${sessionId}`), workspace: constObservable(root && upcastPartial<ISessionWorkspace>({ folders: [upcastPartial<ISessionFolder>({ root })], workspaceConfig: workspaceFile && { uri: workspaceFile, name: 'AB', folders: [root] } })) });
		const opened = async (session: ISession | undefined, environmentOnly: boolean, workspacesEnabled = true) => {
			const calls: string[] = [];
			const sessionsService = upcastPartial<ISessionsService>({
				gridHost: upcastPartial<ISessionHost>({ session: constObservable(upcastPartial<ISession>({ sessionId: 'new' })) }),
				openNewSession: async () => { calls.push('openNewSession'); return undefined!; },
				focusActiveSession: () => { calls.push('focusActiveSession'); },
			});
			const sessionsPartService = upcastPartial<ISessionsPartService>({
				getSessionView: sessionId => upcastPartial<ISessionView>({
					selectWorkspace: (folderUri, options) => { calls.push(`selectWorkspace ${sessionId} ${folderUri.toString()} ${options?.providerId}${options?.workspaceConfig ? ` in ${options.workspaceConfig.uri.path} of ${options.workspaceConfig.folders.length} folders` : ''}`); return undefined!; },
					selectEnvironment: providerId => { calls.push(`selectEnvironment ${sessionId} ${providerId}`); return undefined!; },
				}),
			});
			const sessionsManagementService = upcastPartial<ISessionsManagementService>({
				getNewSessionTarget: providerId => providerId === 'cloud' ? { providerId: 'cloud', sessionTypeId: 'cloud-type', folderUri: alternate } : undefined,
				isNewSessionTargetAvailable: (_folderUri, target) => target?.providerId !== 'gone',
			});
			const sessionWorkspacesService = upcastPartial<ISessionWorkspacesService>({ enabled: constObservable(workspacesEnabled), getWorkspace: uri => uri.toString() === workspace.uri.toString() ? workspace : undefined });
			await navigation(sessionsService, sessionsPartService, sessionsManagementService, sessionWorkspacesService).openNewSessionLike(session, environmentOnly);
			return calls;
		};

		assert.deepStrictEqual({
			folder: await opened(like('s', 'local', folder), false),
			workspaceFile: await opened(like('s', 'local', folder, workspace.uri), false),
			workspaceFileWithoutWorkspaces: await opened(like('s', 'local', folder, workspace.uri), false, false),
			unknownWorkspaceFile: await opened(like('s', 'local', folder, URI.file('/workspaces/gone.code-workspace')), false),
			providerAlternate: await opened(like('s', 'cloud', folder), false),
			unavailableAgent: await opened(like('s', 'gone', folder), false),
			environmentOnly: await opened(like('s', 'jobs', undefined), true),
			none: await opened(undefined, false),
		}, {
			folder: ['openNewSession', 'selectWorkspace new file:///b local', 'focusActiveSession'],
			workspaceFile: ['openNewSession', 'selectWorkspace new file:///a local in /workspaces/ab.code-workspace of 2 folders', 'focusActiveSession'],
			workspaceFileWithoutWorkspaces: ['openNewSession', 'selectWorkspace new file:///b local', 'focusActiveSession'],
			unknownWorkspaceFile: ['openNewSession', 'selectWorkspace new file:///b local', 'focusActiveSession'],
			providerAlternate: ['openNewSession', 'selectWorkspace new sandbox://host/b cloud', 'focusActiveSession'],
			unavailableAgent: ['openNewSession', 'selectWorkspace new file:///b undefined', 'focusActiveSession'],
			environmentOnly: ['openNewSession', 'selectEnvironment new jobs', 'focusActiveSession'],
			none: ['openNewSession', 'focusActiveSession'],
		});
	});
});

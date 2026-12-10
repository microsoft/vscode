/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Separator } from '../../../../../base/common/actions.js';
import { timeout } from '../../../../../base/common/async.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuMenuDelegate, IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IsSessionsWindowContext } from '../../../../../workbench/common/contextkeys.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ISessionGroup, ISessionGroupsService } from '../../../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { ISessionsListModelService, SessionsListModelService } from '../../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { SessionsList, SessionsListSnapshotNode } from '../../../../../workbench/contrib/sessions/browser/views/sessionsList.js';
import { ISessionGroupItem, ISessionSection, NEW_SESSION_FOR_WORKSPACE_ACTION_ID, NEW_SESSION_IN_GROUP_ACTION_ID, SessionsGrouping, SessionsSorting } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { SessionWorkspaceEditorAvailableContext } from '../../../../../workbench/contrib/sessions/browser/workspaceEditor/sessionWorkspaceEditorCommands.js';
import { SessionWorkspaceRenamePlacementContribution } from '../../../../../workbench/contrib/sessions/browser/workspaceEditor/sessionWorkspaceRenamePlacement.js';
import { SessionWorkspacesEnabledContext } from '../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { SESSIONS_WORKSPACES_ENABLED_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { ISessionSectionOrderService } from '../../../../../workbench/services/sessions/browser/sessionSectionOrderService.js';
import { IRecentSessionWorkspace } from '../../../../../workbench/services/sessions/common/sessionWorkspaces.js';
import { createListHarness, createTestSession, IListHarness, IListHarnessOptions } from './sessionsListTestUtils.js';
import '../../browser/views/sessionsViewActions.js';

/**
 * How Group by Workspace identifies a workspace's row, in both layouts: while groups and workspaces are separate, by the
 * workspace's file or folder; otherwise by the name it lists under.
 */
suite('Sessions - SessionsList workspace identity', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const alpha = URI.file('/work/alpha');
	const tools = URI.file('/work/tools');
	const formerFile = URI.file('/user/AgentsWorkspaces/1/Alpha Team.code-workspace');
	const alphaTeam: IRecentSessionWorkspace = { uri: formerFile, name: 'Alpha Team', folders: [alpha], owned: true };
	const layouts = [{ separate: false, name: 'not separate' }, { separate: true, name: 'separate' }];

	function createHarness(sessions: Parameters<typeof createListHarness>[1], options: IListHarnessOptions): IListHarness {
		const harness = createListHarness(disposables, sessions, options);
		void (harness.instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
		return harness;
	}

	function createList(harness: IListHarness, separate: boolean, container = harness.createContainer(400, 1000)): SessionsList {
		const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, container, {
			grouping: () => SessionsGrouping.Workspace,
			separateGroupsAndWorkspaces: () => separate,
			sorting: () => SessionsSorting.Created,
			onSessionOpen: () => { },
		}));
		list.layout(1000, 400);
		return list;
	}

	/** The workspace rows, also those under Pinned and under the Workspaces header, with their sessions. */
	function describeRows(list: SessionsList): string[] {
		const describe = (nodes: readonly SessionsListSnapshotNode[], parent: string): string[] => nodes.flatMap(node => {
			if (node.type === 'session') {
				return [];
			}
			if (node.id === 'pinned' || node.id === 'workspaces') {
				return describe(node.children, `${node.label}/`);
			}
			if (!node.id.startsWith('workspace:')) {
				return [];
			}
			const children = node.children.map(child => child.type === 'session' ? child.session.title.get() : child.label).join(', ');
			return [`${parent}${node.label}${node.collapsed ? ' (collapsed)' : ''}: ${children || '(empty)'}`];
		});
		return describe(list.getTreeSnapshot(), '');
	}

	function findRowId(list: SessionsList, label: string): string {
		const find = (nodes: readonly SessionsListSnapshotNode[]): string | undefined => {
			for (const node of nodes) {
				if (node.type !== 'session') {
					if (node.label === label && node.id.startsWith('workspace:')) {
						return node.id;
					}
					const found = find(node.children);
					if (found) {
						return found;
					}
				}
			}
			return undefined;
		};
		const id = find(list.getTreeSnapshot());
		assert.ok(id, `no row ${label}`);
		return id;
	}

	for (const { separate, name } of layouts) {
		test(`a workspace renamed while the list shows it keeps one row and its pin, with its sessions from before and after the rename (${name})`, () => {
			const beforeRename = createTestSession('before rename', { folders: [alpha], workspaceLabel: 'alpha', workspaceFile: formerFile, recordedWorkspaceName: 'Alpha Team' }).session;
			const inTools = createTestSession('in tools', { folders: [tools], workspaceLabel: 'tools', workspaceResource: tools }).session;
			const harness = createHarness([beforeRename, inTools], { workspaces: [alphaTeam] });
			// The real pins, and the contribution that keeps a workspace's place as it is renamed, as the window has them
			harness.instantiationService.stub(ISessionsListModelService, disposables.add(harness.instantiationService.createInstance(SessionsListModelService)));
			harness.instantiationService.stub(ISessionGroupsService, 'renameSection', () => { });
			harness.instantiationService.stub(ISessionSectionOrderService, 'adoptPosition', () => { });
			disposables.add(harness.instantiationService.createInstance(SessionWorkspaceRenamePlacementContribution));
			const list = createList(harness, separate);
			list.setHeaderPinned(findRowId(list, 'Alpha Team'), true);
			const pinned = describeRows(list);

			// Renamed in the Workspace editor, which renames its file; a session then starts in the renamed workspace
			const renamedFile = URI.file('/user/AgentsWorkspaces/1/Gamma Crew.code-workspace');
			harness.workspacesService.managedWorkspaces.set([{ ...alphaTeam, uri: renamedFile, name: 'Gamma Crew', previousUris: [formerFile] }], undefined);
			list.update();
			const renamed = describeRows(list);
			harness.managementService.sessions = [beforeRename, inTools, createTestSession('after rename', { folders: [alpha], workspaceLabel: 'alpha', workspaceFile: renamedFile, recordedWorkspaceName: 'Gamma Crew' }).session];
			list.refresh();

			assert.deepStrictEqual({ pinned, renamed, withNewSession: describeRows(list) }, {
				pinned: ['Pinned/Alpha Team: before rename', `${separate ? 'Workspaces/' : ''}tools: in tools`],
				renamed: ['Pinned/Gamma Crew: before rename', `${separate ? 'Workspaces/' : ''}tools: in tools`],
				withNewSession: ['Pinned/Gamma Crew: after rename, before rename', `${separate ? 'Workspaces/' : ''}tools: in tools`],
			});
		});
	}

	test('each layout keeps the collapse state of a workspace\'s row apart, and restores it in a list created anew', () => {
		const inAlpha = createTestSession('in alpha team', { folders: [alpha], workspaceLabel: 'alpha', workspaceFile: formerFile, recordedWorkspaceName: 'Alpha Team' }).session;
		// One layout collapses the row in its list, the other layout's list expands its row, and lists created anew read the saved state
		const collapseIn = (collapsedLayout: boolean) => {
			const harness = createHarness([inAlpha], { workspaces: [alphaTeam] });
			const collapsedList = createList(harness, collapsedLayout);
			collapsedList.setHeaderCollapsed(findRowId(collapsedList, 'Alpha Team'), true);
			const otherList = createList(harness, !collapsedLayout);
			otherList.setHeaderCollapsed(findRowId(otherList, 'Alpha Team'), false);
			return { separate: describeRows(createList(harness, true)), byLabel: describeRows(createList(harness, false)) };
		};

		assert.deepStrictEqual({ collapsedSeparate: collapseIn(true), collapsedByLabel: collapseIn(false) }, {
			collapsedSeparate: { separate: ['Workspaces/Alpha Team (collapsed): in alpha team'], byLabel: ['Alpha Team: in alpha team'] },
			collapsedByLabel: { separate: ['Workspaces/Alpha Team: in alpha team'], byLabel: ['Alpha Team (collapsed): in alpha team'] },
		});
	});

	for (const { separate, name } of layouts) {
		test(`a workspace without sessions lists with a placeholder, keeps its row's pin as its first session starts, and lists that session in the row (${name})`, () => {
			const harness = createHarness([createTestSession('in tools', { folders: [tools], workspaceLabel: 'tools', workspaceResource: tools }).session], { workspaces: [alphaTeam] });
			const container = harness.createContainer(400, 1000);
			const list = createList(harness, separate, container);
			const placeholders = () => [...container.querySelectorAll('.session-placeholder-label')].map(label => label.textContent);
			const empty = { rows: describeRows(list), placeholders: placeholders() };
			const rowId = findRowId(list, 'Alpha Team');
			list.setHeaderPinned(rowId, true);
			const pinned = describeRows(list);
			harness.managementService.sessions = [...harness.managementService.sessions, createTestSession('first', { folders: [alpha], workspaceLabel: 'alpha', workspaceFile: formerFile, recordedWorkspaceName: 'Alpha Team' }).session];
			list.refresh();
			const prefix = separate ? 'Workspaces/' : '';

			assert.deepStrictEqual({ empty, pinned, firstSession: { rows: describeRows(list), placeholders: placeholders(), sameRow: findRowId(list, 'Alpha Team') === rowId } }, {
				empty: { rows: [`${prefix}Alpha Team: (empty)`, `${prefix}tools: in tools`], placeholders: ['No sessions in this workspace'] },
				pinned: ['Pinned/Alpha Team: (empty)', `${prefix}tools: in tools`],
				firstSession: { rows: ['Pinned/Alpha Team: first', `${prefix}tools: in tools`], placeholders: [], sameRow: true },
			});
		});
	}

	for (const { separate, name } of layouts) {
		test(`New Session on a workspace row, an empty workspace row, a folder row and a group row offers and runs its action with the row (${name})`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const empty: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/2/Empty.code-workspace'), name: 'Empty', folders: [URI.file('/work/notes')], owned: true };
			const release: ISessionGroup = { id: 'release', name: 'Release', createdAt: 1 };
			const inAlpha = createTestSession('in alpha team', { folders: [alpha], workspaceLabel: 'alpha', workspaceFile: formerFile, recordedWorkspaceName: 'Alpha Team' }).session;
			const inTools = createTestSession('in tools', { folders: [tools], workspaceLabel: 'tools', workspaceResource: tools }).session;
			const inRelease = createTestSession('in release', { folders: [tools], workspaceLabel: 'tools', workspaceResource: tools }).session;
			const harness = createHarness([inAlpha, inTools, inRelease], { workspaces: [alphaTeam, empty], groups: [release], memberships: new Map([[inRelease.sessionId, release.id]]) });
			const menus: string[][] = [];
			const contextKeyService = disposables.add(new ContextKeyService(harness.instantiationService.get(IConfigurationService)));
			ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
			IsSessionsWindowContext.bindTo(contextKeyService).set(true);
			SessionWorkspacesEnabledContext.bindTo(contextKeyService).set(true);
			SessionWorkspaceEditorAvailableContext.bindTo(contextKeyService).set(true);
			harness.instantiationService.stub(IContextKeyService, contextKeyService);
			harness.instantiationService.stub(IMenuService, disposables.add(harness.instantiationService.createInstance(MenuService)));
			harness.instantiationService.stub(IContextMenuService, new class extends mock<IContextMenuService>() {
				override showContextMenu(delegate: IContextMenuMenuDelegate): void {
					menus.push(delegate.getActions!().filter(action => action.id !== Separator.ID).map(action => action.label));
				}
			});
			const container = harness.createContainer(400, 1000);
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, container, {
				grouping: () => SessionsGrouping.Workspace,
				separateGroupsAndWorkspaces: () => separate,
				sorting: () => SessionsSorting.Created,
				onSessionOpen: () => { },
			}));
			list.layout(1000, 400);
			// The section toolbars update after their menus' debounced change events
			await timeout(100);
			const rowOf = (label: string) => [...container.querySelectorAll<HTMLElement>('.monaco-list-row')].find(candidate => candidate.querySelector('.session-section-label')?.textContent === label);
			const clickNewSession = (label: string) => {
				const plus = rowOf(label)?.querySelector<HTMLElement>('.codicon-plus')?.closest<HTMLElement>('.action-label');
				assert.ok(plus, `no New Session on ${label}`);
				plus.click();
			};
			for (const label of ['Alpha Team', 'Empty', 'Release']) {
				clickNewSession(label);
			}
			for (const label of ['Empty', 'tools']) {
				rowOf(label)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
			}
			// The list's own timers, such as of relative times, would keep the virtual clock running
			list.dispose();

			const describeArgument = (commandId: string, argument: unknown) => {
				if (commandId === NEW_SESSION_IN_GROUP_ACTION_ID) {
					const item = argument as ISessionGroupItem;
					return { group: item.group.id, sessions: item.subtreeSessions.map(session => session.title.get()) };
				}
				const section = argument as ISessionSection;
				return {
					section: section.label,
					sessions: section.sessions.map(session => session.title.get()),
					workspace: section.workspace?.uri.path,
					listedWorkspaces: section.listedWorkspaces?.map(uri => uri.path),
				};
			};
			assert.deepStrictEqual({
				calls: harness.commandService.calls.map(call => ({ commandId: call.commandId, argument: describeArgument(call.commandId, call.args[0]) })),
				contextMenuNewSession: menus.map(menu => menu.includes('New Session')),
			}, {
				calls: [
					{ commandId: NEW_SESSION_FOR_WORKSPACE_ACTION_ID, argument: { section: 'Alpha Team', sessions: ['in alpha team'], workspace: formerFile.path, listedWorkspaces: undefined } },
					// Not separate, a label that one workspace lists under is that workspace's
					{ commandId: NEW_SESSION_FOR_WORKSPACE_ACTION_ID, argument: { section: 'Empty', sessions: [], workspace: empty.uri.path, listedWorkspaces: separate ? undefined : [empty.uri.path] } },
					{ commandId: NEW_SESSION_IN_GROUP_ACTION_ID, argument: { group: release.id, sessions: ['in release'] } },
				],
				contextMenuNewSession: [true, true],
			});
		}));
	}
});

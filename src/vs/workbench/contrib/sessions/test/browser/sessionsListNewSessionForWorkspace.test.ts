/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem, QuickPickInput } from '../../../../../platform/quickinput/common/quickInput.js';
import { ISession, ISessionWorkspace, ISessionWorkspaceConfig } from '../../../../services/sessions/common/session.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../../../services/sessions/common/sessionWorkspaces.js';
import { ISessionsNavigationService } from '../../browser/sessionsNavigationService.js';
import { ISessionSection, NEW_SESSION_FOR_WORKSPACE_ACTION_ID } from '../../browser/views/sessionsListCommon.js';
import { registerSessionsListActions } from '../../browser/views/sessionsListActions.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { buildTestSession } from '../common/testSessionBuilder.js';
import { TestSessionWorkspacesService } from './testSessionWorkspacesService.js';

/**
 * Where New Session on a workspace section of the Sessions list starts its session: the workspace it resolves from the
 * section's sessions, or, without sessions, from the workspaces the section lists.
 */
suite('Sessions list - New Session on a workspace section', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const api = URI.file('/work/api');
	const product: IRecentSessionWorkspace = { uri: URI.file('/workspaces/product.code-workspace'), name: 'Product', folders: [api, URI.file('/work/web')], owned: true };
	// Another workspace of the same name
	const namesake: IRecentSessionWorkspace = { uri: URI.file('/other/product.code-workspace'), name: 'Product', folders: [URI.file('/other/app')], owned: true };
	const missing: IRecentSessionWorkspace = { uri: URI.file('/workspaces/gone.code-workspace'), name: 'Gone', folders: [URI.file('/work/gone')], owned: true, missing: true };
	const noFolders: IRecentSessionWorkspace = { uri: URI.file('/workspaces/hollow.code-workspace'), name: 'Hollow', folders: [], owned: true };
	const renamedFrom = URI.file('/workspaces/old-product.code-workspace');

	function createSession(id: string, root: URI, workspaceFile?: URI): ISession {
		const workspace: ISessionWorkspace = {
			uri: root, label: 'api', icon: undefined!, requiresWorkspaceTrust: false, isVirtualWorkspace: false,
			folders: [{ root, workingDirectory: root, name: id, description: undefined }],
			workspaceConfig: workspaceFile ? { uri: workspaceFile, name: 'recorded', folders: [root] } : undefined,
		};
		return { ...buildTestSession({ id, title: id }).session, workspace: constObservable(workspace) };
	}

	/**
	 * Runs New Session on each section and returns what each opened, or `nothing`.
	 * @param pick Which of the offered workspaces the user picks, by index; `undefined` cancels the pick.
	 */
	async function run(sections: readonly Partial<ISessionSection>[], options: { readonly enabled?: boolean; readonly pick?: number } = {}) {
		const registrations = new DisposableStore();
		try {
			registrations.add(registerSessionsListActions());
			const results: string[] = [];
			let opened: string | undefined;
			const describeWorkspace = (workspace: ISessionWorkspaceConfig) => `${workspace.name} ${workspace.uri.path} [${workspace.folders.map(folder => folder.path).join(', ')}]`;
			const instantiationService = store.add(new TestInstantiationService());
			const workspacesService = new TestSessionWorkspacesService([{ ...product, previousUris: [renamedFrom] }, namesake, missing, noFolders], options.enabled ?? true);
			instantiationService.stub(ISessionWorkspacesService, workspacesService);
			instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({}));
			instantiationService.stub(ILabelService, upcastPartial<ILabelService>({ getUriLabel: uri => uri.path }));
			instantiationService.stub(INotificationService, upcastPartial<INotificationService>({ warn: message => { opened = `warning: ${message}`; return undefined!; } }));
			instantiationService.stub(IQuickInputService, upcastPartial<IQuickInputService>({
				pick: async <T extends IQuickPickItem>(items: QuickPickInput<T>[] | Promise<QuickPickInput<T>[]>) => {
					const offered = (await items).filter((item): item is T => item.type !== 'separator');
					results.push(`offered: ${offered.map(item => `${item.label} ${item.description}`).join('; ')}`);
					return options.pick === undefined ? undefined : offered[options.pick];
				},
			}));
			instantiationService.stub(ISessionsNavigationService, upcastPartial<ISessionsNavigationService>({
				openNewSessionInWorkspace: async (workspace, like) => { opened = `in workspace ${describeWorkspace(workspace)}, like ${like?.sessionId ?? 'none'}`; },
				openNewSessionLike: async (like, preferEnvironment) => { opened = `like ${like?.sessionId ?? 'none'}${preferEnvironment ? ', in its environment' : ''}`; },
			}));
			for (const section of sections) {
				opened = undefined;
				await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(NEW_SESSION_FOR_WORKSPACE_ACTION_ID)!.handler(accessor, upcastPartial<ISessionSection>(section)));
				results.push(opened ?? 'nothing');
			}
			return results;
		} finally {
			registrations.dispose();
		}
	}

	test('a workspace section without sessions starts in its one available workspace, says so when it has none, and opens nothing without a workspace or while workspaces are off', async () => {
		const sections: Partial<ISessionSection>[] = [
			// The row of the separate Workspaces header is its workspace
			{ label: 'Product', sessions: [], workspace: { uri: product.uri, known: true } },
			// A row by label lists the workspaces of its label; of these, only one can start a session
			{ label: 'Product', sessions: [], listedWorkspaces: [missing.uri, product.uri] },
			// None can: missing, without folders, or no longer known
			{ label: 'Gone', sessions: [], listedWorkspaces: [missing.uri, noFolders.uri, URI.file('/workspaces/removed.code-workspace')] },
			// Nothing listed
			{ label: 'Product', sessions: [] },
			// Not a section of the grouping
			{},
		];

		assert.deepStrictEqual({ enabled: await run(sections), disabled: await run(sections, { enabled: false }) }, {
			enabled: [
				'in workspace Product /workspaces/product.code-workspace [/work/api, /work/web], like none',
				'in workspace Product /workspaces/product.code-workspace [/work/api, /work/web], like none',
				'warning: Cannot start a session in the workspace \'Gone\' because it no longer exists or has no folders.',
				'nothing',
				'nothing',
			],
			disabled: ['nothing', 'nothing', 'nothing', 'nothing', 'nothing'],
		});
	});

	test('a workspace section without sessions that lists several available workspaces starts in the one the user picks, and in none when the pick is cancelled', async () => {
		const section: Partial<ISessionSection> = { label: 'Product', sessions: [], listedWorkspaces: [product.uri, missing.uri, namesake.uri] };
		const offered = 'offered: Product /workspaces/product.code-workspace; Product /other/product.code-workspace';

		assert.deepStrictEqual({ picked: await run([section], { pick: 1 }), cancelled: await run([section]) }, {
			picked: [offered, 'in workspace Product /other/product.code-workspace [/other/app], like none'],
			cancelled: [offered, 'nothing'],
		});
	});

	test('a workspace section with sessions starts like its first session, in the workspace it was created in where it is now, else in its folder', async () => {
		const sections: Partial<ISessionSection>[] = [
			{ label: 'Product', sessions: [createSession('in-product', api, product.uri), createSession('in-namesake', URI.file('/other/app'), namesake.uri)] },
			// Created in the workspace before its file was renamed
			{ label: 'Product', sessions: [createSession('before-rename', api, renamedFrom)] },
			// Created in a workspace file the workspaces service does not know, one that is missing, or one without folders
			{ label: 'team', sessions: [createSession('in-unknown', api, URI.file('/work/team.code-workspace'))] },
			{ label: 'Gone', sessions: [createSession('in-missing', URI.file('/work/gone'), missing.uri)] },
			{ label: 'Hollow', sessions: [createSession('in-hollow', api, noFolders.uri)] },
			// Created for a folder alone
			{ label: 'api', sessions: [createSession('in-folder', api)] },
		];

		assert.deepStrictEqual({ enabled: await run(sections), disabled: await run(sections, { enabled: false }) }, {
			enabled: [
				'in workspace Product /workspaces/product.code-workspace [/work/api, /work/web], like in-product',
				'in workspace Product /workspaces/product.code-workspace [/work/api, /work/web], like before-rename',
				'like in-unknown',
				'like in-missing',
				'like in-hollow',
				'like in-folder',
			],
			disabled: ['like in-product', 'like before-rename', 'like in-unknown', 'like in-missing', 'like in-hollow', 'like in-folder'],
		});
	});
});

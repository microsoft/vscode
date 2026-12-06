/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { extUriIgnorePathCase } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { InMemoryStorageService, IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { ISession, ISessionWorkspace } from '../../../../../services/sessions/common/session.js';
import { ISessionSectionOrderService } from '../../../../../services/sessions/browser/sessionSectionOrderService.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../../../../services/sessions/common/sessionWorkspaces.js';
import { ISessionGroupPlacement, ISessionGroupsService } from '../../../browser/sessionGroupsService.js';
import { ISessionsListModelService } from '../../../browser/sessionsListModelService.js';
import { SessionWorkspaceRenamePlacementContribution } from '../../../browser/workspaceEditor/sessionWorkspaceRenamePlacement.js';
import { SESSIONS_WORKSPACES_ENABLED_SETTING } from '../../../common/sessionConfig.js';
import { ISessionsManagementService } from '../../../common/sessionsManagement.js';

suite('SessionWorkspaceRenamePlacementContribution', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const COLLAPSE_STATE_KEY = 'sessionsListControl.sectionCollapseState';

	/**
	 * The contribution, with services that record what it asks of them, and the workspaces and sessions a test sets.
	 * @param options.onDidChangeGroups Runs as a group placement changes, as a visible Sessions list rebuilds then.
	 */
	function setup(initial: readonly IRecentSessionWorkspace[], options: { readonly enabled?: boolean; readonly sessions?: readonly ISession[]; readonly sectionGroups?: ReadonlyMap<string, string>; readonly onDidChangeGroups?: (storageService: IStorageService) => void } = {}) {
		const workspaces = observableValue<readonly IRecentSessionWorkspace[]>('workspaces', initial);
		const calls: string[] = [];
		const configurationService = new TestConfigurationService({ [SESSIONS_WORKSPACES_ENABLED_SETTING]: options.enabled ?? true });
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		const storageService = disposables.add(new InMemoryStorageService());
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(ISessionWorkspacesService, new class extends mock<ISessionWorkspacesService>() {
			override readonly workspaces = workspaces;
			override getWorkspace(uri: URI) { return workspaces.get().find(workspace => [workspace.uri, ...workspace.previousUris ?? []].some(candidate => extUriIgnorePathCase.isEqual(candidate, uri))); }
		});
		instantiationService.stub(ISessionGroupsService, new class extends mock<ISessionGroupsService>() {
			override getGroupOfSection(sectionId: string) { return options.sectionGroups?.get(sectionId); }
			override renameSection(sectionId: string, newSectionId: string) {
				calls.push(`renameSection ${sectionId} -> ${newSectionId}`);
				options.onDidChangeGroups?.(storageService);
			}
			override moveSection(sectionId: string, parentId: string | undefined, placement?: ISessionGroupPlacement) {
				calls.push(`moveSection ${sectionId} -> ${parentId} ${placement?.position} ${placement?.siblingId}`);
				options.onDidChangeGroups?.(storageService);
			}
		});
		instantiationService.stub(ISessionSectionOrderService, new class extends mock<ISessionSectionOrderService>() {
			override adoptPosition(formerId: string, id: string) { calls.push(`adoptPosition ${formerId} -> ${id}`); }
		});
		instantiationService.stub(ISessionsListModelService, new class extends mock<ISessionsListModelService>() {
			override adoptSectionPin(formerSectionId: string, sectionId: string) { calls.push(`adoptSectionPin ${formerSectionId} -> ${sectionId}`); }
			override unpinSection(sectionId: string) { calls.push(`unpinSection ${sectionId}`); }
		});
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override getSessions() { return [...options.sessions ?? []]; }
		});
		instantiationService.stub(IUriIdentityService, new class extends mock<IUriIdentityService>() { override readonly extUri = extUriIgnorePathCase; });
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IProductService, new class extends mock<IProductService>() { override readonly quality = 'insider'; });
		instantiationService.stub(IStorageService, storageService);
		disposables.add(instantiationService.createInstance(SessionWorkspaceRenamePlacementContribution));
		const enable = async () => {
			await configurationService.setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
			configurationService.onDidChangeConfigurationEmitter.fire({ affectsConfiguration: () => true, affectedKeys: new Set([SESSIONS_WORKSPACES_ENABLED_SETTING]), change: { keys: [], overrides: [] }, source: ConfigurationTarget.USER });
		};
		return { workspaces, calls, storageService, enable };
	}

	test('gives a renamed workspace\'s group placement to its new row, once workspaces are enabled, but not a former file that another workspace has now, also by a name that differs only in case, nor a former file that several workspaces were renamed from', async () => {
		const workspace = (path: string, previous: string[] = []): IRecentSessionWorkspace => ({ uri: URI.file(path), name: 'A', folders: [], owned: true, previousUris: previous.map(p => URI.file(p)) });
		const { workspaces, calls, enable } = setup([workspace('/user/A.code-workspace', ['/user/Old.code-workspace'])], { enabled: false });
		const disabled = [...calls];
		await enable();
		const enabled = calls.splice(0);
		// Renamed again, and a new workspace has the first file now
		workspaces.set([workspace('/user/B.code-workspace', ['/user/Old.code-workspace', '/user/A.code-workspace']), workspace('/user/Old.code-workspace')], undefined);
		const renamedAgain = calls.splice(0);
		// The first file is another workspace's, by a name that differs only in case, which the file system ignores
		workspaces.set([workspace('/user/C.code-workspace', ['/user/B.code-workspace']), workspace('/user/b.CODE-workspace')], undefined);
		const caseVariant = calls.splice(0);
		// Two workspaces were renamed from the same file, so that it is not known to be either's
		workspaces.set([workspace('/user/D.code-workspace', ['/user/Shared.code-workspace']), workspace('/user/E.code-workspace', ['/user/Shared.code-workspace'])], undefined);

		assert.deepStrictEqual({ disabled, enabled, renamedAgain, caseVariant, shared: calls }, {
			disabled: [],
			enabled: ['renameSection workspace:file:///user/old.code-workspace -> workspace:file:///user/a.code-workspace'],
			renamedAgain: ['renameSection workspace:file:///user/a.code-workspace -> workspace:file:///user/b.code-workspace'],
			caseVariant: [],
			shared: [],
		});
	});

	test('gives the section a workspace lists under by name its group placement, order, pin and collapse state as the workspace is renamed, and keeps them for the former name while sessions or another workspace still list under it', () => {
		const formerFile = URI.file('/user/AgentsWorkspaces/1/Alpha Team.code-workspace');
		const alphaTeam: IRecentSessionWorkspace = { uri: formerFile, name: 'Alpha Team', folders: [URI.file('/work/alpha')], owned: true };
		// A workspace file of the user's, which names itself
		const team: IRecentSessionWorkspace = { uri: URI.file('/work/team.code-workspace'), name: 'Team', folders: [URI.file('/work/beta')], owned: false };
		// Named after its folder, whose own sessions list under that name too
		const tools: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/2/tools.code-workspace'), name: 'tools', folders: [URI.file('/work/tools')], owned: true };
		const inToolsFolder = upcastPartial<ISession>({ workspace: constObservable(upcastPartial<ISessionWorkspace>({ label: 'tools', uri: URI.file('/work/tools'), folders: [] })) });
		const { workspaces, calls, storageService } = setup([alphaTeam, team, tools], {
			sessions: [inToolsFolder],
			sectionGroups: new Map([['workspace:Alpha Team', 'release'], ['workspace:tools', 'release']]),
		});
		storageService.store(COLLAPSE_STATE_KEY, JSON.stringify({ 'workspace:Alpha Team': true, 'workspace:Team': false, 'workspace:tools': true }), StorageScope.PROFILE, StorageTarget.USER);
		const atStart = calls.splice(0);
		// Renamed in the Workspace editor, which renames its file; the user's file is renamed in place; the workspace named after
		// its folder is renamed
		workspaces.set([
			{ ...alphaTeam, uri: URI.file('/user/AgentsWorkspaces/1/Gamma Crew.code-workspace'), name: 'Gamma Crew', previousUris: [formerFile] },
			{ ...team, name: 'Delta' },
			{ ...tools, uri: URI.file('/user/AgentsWorkspaces/2/Omega.code-workspace'), name: 'Omega', previousUris: [tools.uri] },
		], undefined);
		const renamed = calls.splice(0).filter(call => !call.includes('file:'));
		// Another change, such as of an icon, moves nothing again
		workspaces.set(workspaces.get().map(workspace => ({ ...workspace, icon: 'rocket' })), undefined);

		assert.deepStrictEqual({ atStart, renamed, again: calls.filter(call => !call.includes('file:')), collapseState: JSON.parse(storageService.get(COLLAPSE_STATE_KEY, StorageScope.PROFILE)!) }, {
			atStart: [],
			renamed: [
				'renameSection workspace:Alpha Team -> workspace:Gamma Crew',
				'adoptPosition workspace:Alpha Team -> workspace:Gamma Crew',
				'adoptSectionPin workspace:Alpha Team -> workspace:Gamma Crew',
				'unpinSection workspace:Alpha Team',
				'renameSection workspace:Team -> workspace:Delta',
				'adoptPosition workspace:Team -> workspace:Delta',
				'adoptSectionPin workspace:Team -> workspace:Delta',
				'unpinSection workspace:Team',
				// The tools folder's sessions keep their section, in the group the new section joins after it
				'moveSection workspace:Omega -> release after workspace:tools',
				'adoptPosition workspace:tools -> workspace:Omega',
				'adoptSectionPin workspace:tools -> workspace:Omega',
			],
			again: [],
			collapseState: { 'workspace:Gamma Crew': true, 'workspace:Delta': false, 'workspace:tools': true, 'workspace:Omega': true },
		});
	});
	test('gives the section that several workspaces of one name listed under to each of their sections as they are renamed at once, and its collapse state before a group change rebuilds a list', () => {
		// Workspace files of the user's, which name themselves the same, renamed in place in one refresh
		const red: IRecentSessionWorkspace = { uri: URI.file('/work/a.code-workspace'), name: 'Team', folders: [URI.file('/work/alpha')], owned: false };
		const blue: IRecentSessionWorkspace = { uri: URI.file('/work/b.code-workspace'), name: 'Team', folders: [URI.file('/work/beta')], owned: false };
		const tools: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/2/tools.code-workspace'), name: 'tools', folders: [URI.file('/work/tools')], owned: true };
		const inToolsFolder = upcastPartial<ISession>({ workspace: constObservable(upcastPartial<ISessionWorkspace>({ label: 'tools', uri: URI.file('/work/tools'), folders: [] })) });
		const { workspaces, calls, storageService } = setup([red, blue, tools], {
			sessions: [inToolsFolder],
			sectionGroups: new Map([['workspace:Team', 'release'], ['workspace:tools', 'release']]),
			// The tools section holds only its folder's sessions now, so a list that rebuilds keeps its state under the folder's key
			onDidChangeGroups: storage => {
				const state = JSON.parse(storage.get(COLLAPSE_STATE_KEY, StorageScope.PROFILE) ?? '{}');
				if (state['workspace:tools'] !== undefined) {
					state['workspace:file:///work/tools'] = state['workspace:tools'];
					delete state['workspace:tools'];
					storage.store(COLLAPSE_STATE_KEY, JSON.stringify(state), StorageScope.PROFILE, StorageTarget.USER);
				}
			},
		});
		storageService.store(COLLAPSE_STATE_KEY, JSON.stringify({ 'workspace:Team': true, 'workspace:tools': true }), StorageScope.PROFILE, StorageTarget.USER);
		workspaces.set([
			{ ...red, name: 'Red' },
			{ ...blue, name: 'Blue' },
			{ ...tools, uri: URI.file('/user/AgentsWorkspaces/2/Omega.code-workspace'), name: 'Omega', previousUris: [tools.uri] },
		], undefined);

		assert.deepStrictEqual({ calls: calls.filter(call => !call.includes('file:')), collapseState: JSON.parse(storageService.get(COLLAPSE_STATE_KEY, StorageScope.PROFILE)!) }, {
			calls: [
				'moveSection workspace:Red -> release after workspace:Team',
				'adoptPosition workspace:Team -> workspace:Red',
				'adoptSectionPin workspace:Team -> workspace:Red',
				// The last takes the former section's place, which no one lists under now
				'renameSection workspace:Team -> workspace:Blue',
				'adoptPosition workspace:Team -> workspace:Blue',
				'adoptSectionPin workspace:Team -> workspace:Blue',
				'unpinSection workspace:Team',
				'moveSection workspace:Omega -> release after workspace:tools',
				'adoptPosition workspace:tools -> workspace:Omega',
				'adoptSectionPin workspace:tools -> workspace:Omega',
			],
			collapseState: { 'workspace:Red': true, 'workspace:Blue': true, 'workspace:Omega': true, 'workspace:file:///work/tools': true },
		});
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { constObservable } from '../../../../../base/common/observable.js';
import { extUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ConfigurationTarget } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { ISession, ISessionWorkspace } from '../../../../services/sessions/common/session.js';
import { ActiveSessionWorkspaceService } from '../../browser/activeSessionWorkspaceService.js';
import { isSessionWorkspaceDraft } from '../../common/activeSessionWorkspace.js';
import { SESSIONS_WORKSPACES_ENABLED_SETTING, SESSIONS_WORKSPACES_LAYOUT_SETTING, SessionWorkspacesLayout } from '../../common/sessionConfig.js';
import { IRecentSessionWorkspace } from '../../common/sessionWorkspaces.js';
import { TestSessionWorkspacesService } from './testSessionWorkspacesService.js';

suite('ActiveSessionWorkspaceService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const app: IRecentSessionWorkspace = { uri: URI.file('/workspaces/app.code-workspace'), name: 'App', folders: [URI.file('/work/client'), URI.file('/work/server')], owned: true };

	/** A window whose settings offer workspaces and the rail, which knows the workspaces `managed`: the Agents window, unless it is an editor window. */
	function createWindow(managed: readonly IRecentSessionWorkspace[], isSessionsWindow = true) {
		const configuration = new TestConfigurationService({ [SESSIONS_WORKSPACES_ENABLED_SETTING]: true, [SESSIONS_WORKSPACES_LAYOUT_SETTING]: SessionWorkspacesLayout.Rail });
		const storage = store.add(new InMemoryStorageService());
		const workspaces = new TestSessionWorkspacesService(managed);
		const product = upcastPartial<IProductService>({ quality: 'insider' });
		const identity = upcastPartial<IUriIdentityService>({ extUri });
		const environment = upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow });
		/** The window's service, also as the window creates it again when it reopens. */
		const open = () => store.add(new ActiveSessionWorkspaceService(configuration, product, storage, identity, workspaces, environment));
		const setRail = (enabled: boolean) => {
			configuration.setUserConfiguration(SESSIONS_WORKSPACES_LAYOUT_SETTING, enabled ? SessionWorkspacesLayout.Rail : SessionWorkspacesLayout.Sections);
			configuration.onDidChangeConfigurationEmitter.fire({ affectsConfiguration: section => section === SESSIONS_WORKSPACES_LAYOUT_SETTING, affectedKeys: new Set([SESSIONS_WORKSPACES_LAYOUT_SETTING]), change: { keys: [SESSIONS_WORKSPACES_LAYOUT_SETTING], overrides: [] }, source: ConfigurationTarget.USER });
		};
		return { open, workspaces, setRail };
	}

	test('switches to the workspaces the window knows, follows one to its new file, and is at Home without it or without the rail', () => {
		const { open, workspaces, setRail } = createWindow([app]);
		const service = open();
		const active = () => service.activeWorkspace.get()?.uri.path;

		service.setActiveWorkspace(app.uri);
		const switched = active();
		service.setActiveWorkspace(URI.file('/workspaces/unknown.code-workspace'));
		const unknown = active();
		service.setActiveWorkspace(app.uri);
		workspaces.managedWorkspaces.set([{ ...app, uri: URI.file('/workspaces/renamed.code-workspace'), previousUris: [app.uri] }], undefined);
		const renamed = active();
		setRail(false);
		const railOff = active();
		setRail(true);
		const railOn = active();
		workspaces.managedWorkspaces.set([], undefined);

		assert.deepStrictEqual({ switched, unknown, renamed, railOff, railOn, removed: active() }, {
			switched: '/workspaces/app.code-workspace',
			unknown: undefined,
			renamed: '/workspaces/renamed.code-workspace',
			railOff: undefined,
			railOn: '/workspaces/renamed.code-workspace',
			removed: undefined,
		});
	});

	test('a workspace that is being added is the workspace the window is switched to, in a window with the rail, until the window is switched or stops adding it', () => {
		const { open, setRail } = createWindow([app]);
		const service = open();
		const state = () => `${service.isAddingWorkspace.get() ? 'adding ' : ''}${isSessionWorkspaceDraft(service.activeWorkspace.get()) ? 'draft' : service.activeWorkspace.get()?.name ?? 'Home'}`;

		service.setActiveWorkspace(app.uri);
		service.startAddingWorkspace();
		const adding = state();
		setRail(false);
		const railOff = state();
		setRail(true);
		service.stopAddingWorkspace();
		const stopped = state();
		service.startAddingWorkspace();
		service.setActiveWorkspace(undefined);
		const switched = state();
		service.startAddingWorkspace();

		// Nothing is stored of a workspace that was never created: the window reopens where it was switched to
		assert.deepStrictEqual({ adding, railOff, stopped, switched, reopened: `${open().isAddingWorkspace.get()} ${open().activeWorkspace.get()?.name}` }, {
			adding: 'adding draft',
			railOff: 'adding Home',
			stopped: 'App',
			switched: 'Home',
			reopened: 'false undefined',
		});
	});

	test('the workspaces keep the order they were added in as they are used, renamed, and as the window reopens, in either layout', () => {
		const workspace = (name: string): IRecentSessionWorkspace => ({ uri: URI.file(`/workspaces/${name}.code-workspace`), name, folders: [URI.file(`/work/${name}`)], owned: true });
		const [web, api, docs] = ['web', 'api', 'docs'].map(workspace);
		// A folder that is listed as a workspace itself, as one from before workspaces always had a file
		const folder: IRecentSessionWorkspace = { uri: URI.file('/work/lib'), name: 'lib', folders: [URI.file('/work/lib')], owned: false };
		const { open, workspaces, setRail } = createWindow([web, folder, api]);
		const service = open();
		const names = (from = service) => from.workspaces.get().map(({ name }) => name);

		// Workspaces from before they had an order take one by name
		const first = names();
		// Most recently used first, as the workspaces service has them, with one added
		workspaces.managedWorkspaces.set([docs, api, web, folder], undefined);
		const added = names();
		const renamedApi: IRecentSessionWorkspace = { ...api, uri: URI.file('/workspaces/backend.code-workspace'), name: 'backend', previousUris: [api.uri] };
		workspaces.managedWorkspaces.set([renamedApi, docs, web], undefined);
		const renamed = names();
		setRail(false);
		const inSections = names();
		const reopened = names(open());
		// Removed and added again, it is added anew
		workspaces.managedWorkspaces.set([docs, web], undefined);
		workspaces.managedWorkspaces.set([renamedApi, docs, web], undefined);

		assert.deepStrictEqual({ first, added, renamed, inSections, reopened, addedAgain: names() }, {
			first: ['api', 'web'],
			added: ['api', 'web', 'docs'],
			renamed: ['backend', 'web', 'docs'],
			inSections: ['backend', 'web', 'docs'],
			reopened: ['backend', 'web', 'docs'],
			addedAgain: ['web', 'docs', 'backend'],
		});
	});

	test('a workspace that is removed leaves the window at Home, also once it is added again and when the window reopens', () => {
		const { open, workspaces } = createWindow([app]);
		const service = open();
		service.setActiveWorkspace(app.uri);
		workspaces.managedWorkspaces.set([], undefined);
		workspaces.managedWorkspaces.set([app], undefined);

		assert.deepStrictEqual({ addedAgain: service.activeWorkspace.get(), reopened: open().activeWorkspace.get() }, { addedAgain: undefined, reopened: undefined });
	});

	test('a folder that is listed as a workspace itself, as one from before workspaces always had a file, is no workspace to switch to', () => {
		const folder: IRecentSessionWorkspace = { uri: URI.file('/work/client'), name: 'client', folders: [URI.file('/work/client')], owned: false };
		const service = createWindow([folder]).open();
		service.setActiveWorkspace(folder.uri);
		assert.strictEqual(service.activeWorkspace.get(), undefined);
	});

	test('an editor window, which has no rail, is never switched to a workspace, also with the rail\'s settings on', () => {
		const service = createWindow([app], false).open();
		service.setActiveWorkspace(app.uri);
		assert.deepStrictEqual({ enabled: service.enabled.get(), active: service.activeWorkspace.get() }, { enabled: false, active: undefined });
	});

	test('a new session stays in the workspace the window is switched to; without the rail, the Agents window keeps it in the workspace of the session it starts from', () => {
		const untitled = URI.file('/user/Workspaces/1700000000000/workspace.json');
		const docs: IRecentSessionWorkspace = { uri: URI.file('/workspaces/docs.code-workspace'), name: 'Docs', folders: [URI.file('/work/docs'), URI.file('/work/site')], owned: true, previousUris: [untitled] };
		const gone: IRecentSessionWorkspace = { uri: URI.file('/workspaces/gone.code-workspace'), name: 'Gone', folders: [URI.file('/work/gone')], owned: false, missing: true };
		const sessionOf = (workspaceFile: URI | undefined) => upcastPartial<ISession>({
			workspace: constObservable(upcastPartial<ISessionWorkspace>({ uri: URI.file('/work/client'), ...(workspaceFile ? { workspaceConfig: { uri: workspaceFile, name: 'workspace', folders: [] } } : {}) })),
		});
		const newSessionWorkspaces = (window: ReturnType<typeof createWindow>, rail: boolean) => {
			const service = window.open();
			service.setActiveWorkspace(app.uri);
			window.setRail(rail);
			return {
				ofApp: service.getNewSessionWorkspace(sessionOf(app.uri))?.name,
				// A session created in an editor window's untitled workspace, which the window has a workspace for
				ofUntitled: service.getNewSessionWorkspace(sessionOf(untitled))?.name,
				ofFolder: service.getNewSessionWorkspace(sessionOf(undefined))?.name,
				ofUnknownFile: service.getNewSessionWorkspace(sessionOf(URI.file('/elsewhere/other.code-workspace')))?.name,
				ofMissingFile: service.getNewSessionWorkspace(sessionOf(gone.uri))?.name,
				none: service.getNewSessionWorkspace(undefined)?.name,
			};
		};
		const workspacesOff = createWindow([app, docs, gone]);
		workspacesOff.workspaces.enabled.set(false, undefined);

		assert.deepStrictEqual({
			rail: newSessionWorkspaces(createWindow([app, docs, gone]), true),
			list: newSessionWorkspaces(createWindow([app, docs, gone]), false),
			// An editor window starts its new session as before, as does a window whose workspaces are off
			editorWindow: newSessionWorkspaces(createWindow([app, docs, gone], false), false),
			workspacesOff: newSessionWorkspaces(workspacesOff, false),
		}, {
			rail: { ofApp: 'App', ofUntitled: 'App', ofFolder: 'App', ofUnknownFile: 'App', ofMissingFile: 'App', none: 'App' },
			list: { ofApp: 'App', ofUntitled: 'Docs', ofFolder: undefined, ofUnknownFile: undefined, ofMissingFile: undefined, none: undefined },
			editorWindow: { ofApp: undefined, ofUntitled: undefined, ofFolder: undefined, ofUnknownFile: undefined, ofMissingFile: undefined, none: undefined },
			workspacesOff: { ofApp: undefined, ofUntitled: undefined, ofFolder: undefined, ofUnknownFile: undefined, ofMissingFile: undefined, none: undefined },
		});
	});

	test('a window reopens in the workspace it was switched to, and at Home after it was switched to Home', () => {
		const { open } = createWindow([app]);
		open().setActiveWorkspace(app.uri);
		const reopened = open();
		const inWorkspace = reopened.activeWorkspace.get()?.uri.path;
		reopened.setActiveWorkspace(undefined);

		assert.deepStrictEqual({ inWorkspace, atHome: open().activeWorkspace.get()?.uri.path }, { inWorkspace: '/workspaces/app.code-workspace', atHome: undefined });
	});
});

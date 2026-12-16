/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { timeout } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { basename, joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationNode, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { NullPolicyService } from '../../../../../platform/policy/common/policy.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { UriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentityService.js';
import { FileUserDataProvider } from '../../../../../platform/userData/common/fileUserDataProvider.js';
import { UserDataProfilesService } from '../../../../../platform/userDataProfile/common/userDataProfile.js';
import { IResolvedFolderLocation } from '../../../../../platform/workspace/common/folderLocations.js';
import { IAnyWorkspaceIdentifier, WorkbenchMode, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { TestEnvironmentService, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { WorkspaceService } from '../../../configuration/browser/configurationService.js';
import { IConfigurationCache } from '../../../configuration/common/configuration.js';
import { RemoteAgentService } from '../../../remote/browser/remoteAgentService.js';
import { UserDataProfileService } from '../../../userDataProfile/common/userDataProfileService.js';
import { WorkspaceFolderLocationService } from '../../../workspaces/common/workspaceFolderLocationService.js';
import { AgentsModeFolderLocationContribution } from '../../browser/agentsModeFolderLocation.js';
import { AgentsModeService } from '../../browser/agentsModeService.js';
import { AGENTS_MODE_WORKSPACE_SCHEME, NullAgentsModeService } from '../../common/agentsMode.js';

const ROOT = URI.file('tests').with({ scheme: 'vscode-tests' });

suite('AgentsModeService', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
	const configurationCache: IConfigurationCache = { needsCaching: () => false, read: async () => '', write: async () => { }, remove: async () => { } };
	const folderKey = 'agentsModeService.test.folderSetting';
	const restrictedKey = 'agentsModeService.test.restrictedSetting';
	const configurationNode: IConfigurationNode = {
		id: '_test_agentsModeService',
		type: 'object',
		properties: {
			[folderKey]: { type: 'string', default: 'default', scope: ConfigurationScope.RESOURCE },
			[restrictedKey]: { type: 'string', default: 'default', scope: ConfigurationScope.RESOURCE, restricted: true },
		}
	};

	suiteSetup(() => configurationRegistry.registerConfiguration(configurationNode));
	suiteTeardown(() => configurationRegistry.deregisterConfigurations([configurationNode]));

	let fileService: FileService;
	let workspaceService: WorkspaceService;
	let testObject: AgentsModeService;
	let uriIdentityService: UriIdentityService;
	/** The resources the user trusts. */
	let trusted: Set<string>;
	const windowFolder = joinPath(ROOT, 'window');
	const windowWorkspace = { id: 'window', uri: windowFolder };

	/** A folder whose settings set the folder setting, and the restricted one, to `value`. */
	async function createFolder(path: string, value = path): Promise<URI> {
		const folder = joinPath(ROOT, path);
		await fileService.writeFile(joinPath(folder, '.vscode', 'settings.json'), VSBuffer.fromString(JSON.stringify({ [folderKey]: value, [restrictedKey]: value })));
		return folder;
	}

	/** A window on `workspace`, its single folder at `folderLocation` if given, whose settings set the folder setting to `own`. */
	async function createWindow(workspace: IAnyWorkspaceIdentifier, folderLocation?: string): Promise<void> {
		const logService = new NullLogService();
		fileService = disposables.add(new FileService(logService));
		const fileSystemProvider = disposables.add(new InMemoryFileSystemProvider());
		disposables.add(fileService.registerProvider(ROOT.scheme, fileSystemProvider));
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const environmentService = TestEnvironmentService;
		uriIdentityService = disposables.add(new UriIdentityService(fileService));
		const userDataProfilesService = disposables.add(new UserDataProfilesService(environmentService, fileService, uriIdentityService, logService));
		disposables.add(fileService.registerProvider(Schemas.vscodeUserData, disposables.add(new FileUserDataProvider(ROOT.scheme, fileSystemProvider, Schemas.vscodeUserData, userDataProfilesService, uriIdentityService, logService))));
		const userDataProfileService = disposables.add(new UserDataProfileService(userDataProfilesService.defaultProfile));
		const remoteAgentService = disposables.add(instantiationService.createInstance(RemoteAgentService));
		await createFolder('window');
		const location = folderLocation ? await createFolder(folderLocation, 'own') : undefined;
		workspaceService = disposables.add(new WorkspaceService({ configurationCache }, environmentService, userDataProfileService, userDataProfilesService, fileService, remoteAgentService, uriIdentityService, logService, new NullPolicyService()));
		await workspaceService.initialize(workspace, location);
		testObject = disposables.add(new AgentsModeService(workspaceService, fileService, uriIdentityService, environmentService, logService));
		trusted = new Set([windowFolder.toString()]);
		testObject.setTrustResolver(async uris => uris.every(uri => trusted.has(uri.toString())));
	}

	function snapshot() {
		const workspace = workspaceService.getWorkspace();
		return {
			id: workspace.id,
			state: workspaceService.getWorkbenchState(),
			uri: workspace.uri?.path,
			configuration: workspace.configuration ? `${workspace.configuration.scheme}:${basename(workspace.configuration)}` : undefined,
			folders: workspace.folders.map(folder => folder.uri.path),
		};
	}

	test('enters and leaves the mode under the window\'s own id, showing its own workspace again on leaving, with the mode events in order', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await createWindow(windowWorkspace);
		const session = await createFolder('session');
		trusted.add(session.toString());
		const events: string[] = [];
		disposables.add(testObject.onWillChange(e => events.push(`will:${e.active}`)));
		disposables.add(workspaceService.onDidChangeWorkbenchMode(mode => events.push(`workbenchMode:${mode}`)));
		disposables.add(testObject.onDidChange(active => events.push(`did:${active}`)));

		await testObject.setActive(true);
		const entered = { ...snapshot(), active: testObject.isActive, windowFolders: testObject.windowFolders.map(folder => folder.path), windowWorkspace: testObject.getWindowWorkspace() };
		await testObject.showWorkspace({ folders: [{ uri: session }] }, () => true);
		const shown = { ...snapshot(), windowFolders: testObject.windowFolders.map(folder => folder.path), folderSetting: workspaceService.getValue(folderKey, { resource: joinPath(session, 'a.txt') }) };
		await testObject.setActive(false);

		assert.deepStrictEqual({ entered, shown, left: { ...snapshot(), active: testObject.isActive, windowWorkspace: testObject.getWindowWorkspace() }, events }, {
			// Entering keeps the window's own workspace until a session is shown
			entered: { id: 'window', state: WorkbenchState.FOLDER, uri: windowFolder.path, configuration: undefined, folders: [windowFolder.path], active: true, windowFolders: [windowFolder.path], windowWorkspace },
			shown: { id: 'window', state: WorkbenchState.FOLDER, uri: session.path, configuration: undefined, folders: [session.path], windowFolders: [windowFolder.path], folderSetting: 'session' },
			left: { id: 'window', state: WorkbenchState.FOLDER, uri: windowFolder.path, configuration: undefined, folders: [windowFolder.path], active: false, windowWorkspace: undefined },
			events: [
				'will:true', `workbenchMode:${WorkbenchMode.Agents}`, 'did:true',
				'will:false', `workbenchMode:${WorkbenchMode.Editor}`, 'did:false',
			],
		});
	}));

	test('shows the folder of a session outside the mode in place, keeping the window\'s own workspace to show again and to enter the mode with', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await createWindow(windowWorkspace);
		const session = await createFolder('session');
		trusted.add(session.toString());

		const shown = await testObject.showFolderInEditor(session);
		const inEditor = { ...snapshot(), shown, mode: workspaceService.getWorkbenchMode(), windowFolders: testObject.windowFolders.map(folder => folder.path), folderSetting: workspaceService.getValue(folderKey, { resource: joinPath(session, 'a.txt') }) };
		await testObject.setActive(true);
		const entered = testObject.getWindowWorkspace();
		await testObject.setActive(false);
		const left = snapshot();
		await testObject.showFolderInEditor(session);
		const restored = await testObject.showFolderInEditor(windowFolder);

		assert.deepStrictEqual({ inEditor, entered, left, restored: { ...snapshot(), restored, windowFolders: testObject.windowFolders.map(folder => folder.path) } }, {
			inEditor: { id: 'window', state: WorkbenchState.FOLDER, uri: session.path, configuration: undefined, folders: [session.path], shown: true, mode: WorkbenchMode.Editor, windowFolders: [windowFolder.path], folderSetting: 'session' },
			entered: windowWorkspace,
			left: { id: 'window', state: WorkbenchState.FOLDER, uri: windowFolder.path, configuration: undefined, folders: [windowFolder.path] },
			restored: { id: 'window', state: WorkbenchState.FOLDER, uri: windowFolder.path, configuration: undefined, folders: [windowFolder.path], restored: true, windowFolders: [windowFolder.path] },
		});
	}));

	test('shows no folders, a folder at its worktree, a workspace file and several folders in a temporary workspace named after them', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await createWindow(windowWorkspace);
		const repo = await createFolder('repo');
		const worktree = await createFolder('repo.worktrees/feature');
		const other = await createFolder('other');
		const workspaceFile = joinPath(ROOT, 'project.code-workspace');
		await fileService.writeFile(workspaceFile, VSBuffer.fromString(JSON.stringify({ folders: [{ path: 'repo' }, { path: 'other' }] })));
		trusted = new Set([repo, worktree, other, workspaceFile].map(uri => uri.toString()));
		await testObject.setActive(true);

		const shows: Record<string, unknown> = {};
		await testObject.showWorkspace({ folders: [] }, () => true);
		shows.empty = snapshot();
		await testObject.showWorkspace({ folders: [{ uri: worktree, root: repo }] }, () => true);
		shows.worktree = snapshot();
		await testObject.showWorkspace({ folders: [{ uri: repo }, { uri: other }], workspaceFile }, () => true);
		shows.workspaceFile = snapshot();
		await testObject.showWorkspace({ folders: [{ uri: repo, name: 'repo' }, { uri: worktree, name: 'feature' }], name: 'My: Session' }, () => true);
		const shown = testObject.getShownWorkspace();
		shows.temporary = { ...snapshot(), shown: { folders: shown?.folders.map(folder => ({ path: folder.uri.path, name: folder.name })), name: shown?.name } };

		assert.deepStrictEqual(shows, {
			empty: { id: 'window', state: WorkbenchState.EMPTY, uri: undefined, configuration: undefined, folders: [] },
			// A folder window of the repository, at its worktree
			worktree: { id: 'window', state: WorkbenchState.FOLDER, uri: repo.path, configuration: undefined, folders: [worktree.path] },
			workspaceFile: { id: 'window', state: WorkbenchState.WORKSPACE, uri: workspaceFile.path, configuration: `${ROOT.scheme}:project.code-workspace`, folders: [repo.path, other.path] },
			temporary: {
				id: 'window', state: WorkbenchState.WORKSPACE, uri: '/1/My_ Session.code-workspace', configuration: `${AGENTS_MODE_WORKSPACE_SCHEME}:My_ Session.code-workspace`, folders: [repo.path, worktree.path],
				shown: { folders: [{ path: repo.path, name: 'repo' }, { path: worktree.path, name: 'feature' }], name: 'My: Session' },
			},
		});
	}));

	test('only moves the folder of the repository the window shows to another of its locations', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await createWindow(windowWorkspace);
		const repo = await createFolder('repo');
		const first = await createFolder('repo.worktrees/first');
		const second = await createFolder('repo.worktrees/second');
		trusted = new Set([repo, first, second].map(uri => uri.toString()));
		await testObject.setActive(true);
		const changes: { folders: string[]; isFolderLocationChange: boolean }[] = [];
		disposables.add(workspaceService.onDidChangeWorkspaceFolders(e => changes.push({ folders: e.added.map(folder => folder.uri.path), isFolderLocationChange: !!e.isFolderLocationChange })));

		await testObject.showWorkspace({ folders: [{ uri: first, root: repo }] }, () => true);
		await testObject.showWorkspace({ folders: [{ uri: second, root: repo }] }, () => true);
		await testObject.showWorkspace({ folders: [{ uri: repo }] }, () => true);

		assert.deepStrictEqual({ changes, uri: workspaceService.getWorkspace().uri?.path }, {
			changes: [
				{ folders: [first.path], isFolderLocationChange: false },
				{ folders: [second.path], isFolderLocationChange: true },
				{ folders: [repo.path], isFolderLocationChange: true },
			],
			uri: repo.path,
		});
	}));

	test('drops a show that a later one superseded or that is no longer current before it starts, and every show outside the mode', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await createWindow(windowWorkspace);
		const first = await createFolder('first');
		const second = await createFolder('second');
		trusted = new Set([first, second].map(uri => uri.toString()));
		const outsideMode = await testObject.showWorkspace({ folders: [{ uri: first }] }, () => true);
		await testObject.setActive(true);

		const results = await Promise.all([
			testObject.showWorkspace({ folders: [{ uri: first }] }, () => true),
			testObject.showWorkspace({ folders: [{ uri: second }] }, () => true),
		]);
		const notCurrent = await testObject.showWorkspace({ folders: [{ uri: first }] }, () => false);

		assert.deepStrictEqual({ outsideMode, results, notCurrent, folders: snapshot().folders }, { outsideMode: false, results: [false, true], notCurrent: false, folders: [second.path] });
	}));

	test('applies the trust of a workspace before it loads its settings, and never assumes the window\'s own workspace trusted', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await createWindow(windowWorkspace);
		const untrusted = await createFolder('untrusted');
		const trustedFolder = await createFolder('trusted');
		trusted = new Set([trustedFolder.toString()]);
		const restrictedValues: string[] = [];
		disposables.add(workspaceService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(restrictedKey)) {
				restrictedValues.push(workspaceService.getValue<string>(restrictedKey));
			}
		}));
		await testObject.setActive(true);

		await testObject.showWorkspace({ folders: [{ uri: untrusted }] }, () => true);
		const whileUntrusted = { folder: workspaceService.getValue(folderKey), restricted: workspaceService.getValue(restrictedKey) };
		await testObject.showWorkspace({ folders: [{ uri: trustedFolder }] }, () => true);
		const whileTrusted = { folder: workspaceService.getValue(folderKey), restricted: workspaceService.getValue(restrictedKey) };
		// The window's own folder is no longer trusted
		await testObject.setActive(false);

		assert.deepStrictEqual({ whileUntrusted, whileTrusted, own: { folder: workspaceService.getValue(folderKey), restricted: workspaceService.getValue(restrictedKey) }, restrictedValues }, {
			whileUntrusted: { folder: 'untrusted', restricted: 'default' },
			whileTrusted: { folder: 'trusted', restricted: 'trusted' },
			own: { folder: 'window', restricted: 'default' },
			restrictedValues: ['default', 'trusted', 'default'],
		});
	}));

	test('shows the window\'s own workspace at its own folder location again on leaving the mode', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await createWindow(windowWorkspace, 'window.worktrees/own');
		const ownLocation = joinPath(ROOT, 'window.worktrees/own');
		trusted.add(ownLocation.toString());
		const session = await createFolder('session');
		trusted.add(session.toString());
		await testObject.setActive(true);
		await testObject.showWorkspace({ folders: [{ uri: session }] }, () => true);

		await testObject.setActive(false);

		assert.deepStrictEqual({ ...snapshot(), folderSetting: workspaceService.getValue(folderKey) }, { id: 'window', state: WorkbenchState.FOLDER, uri: windowFolder.path, configuration: undefined, folders: [ownLocation.path], folderSetting: 'own' });
	}));

	test('goes back into the mode showing the window\'s own workspace when entering another workspace was declined after the configuration took it', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await createWindow(windowWorkspace);
		const session = await createFolder('session');
		const declined = await createFolder('declined');
		trusted.add(session.toString());
		await testObject.setActive(true);
		await testObject.showWorkspace({ folders: [{ uri: session }] }, () => true);
		await testObject.setActive(false);
		// As entering a workspace does before the main process declines it
		await workspaceService.initialize({ id: 'declined', uri: declined });

		await testObject.reenter();

		assert.deepStrictEqual({ ...snapshot(), active: testObject.isActive, mode: workspaceService.getWorkbenchMode() }, { id: 'window', state: WorkbenchState.FOLDER, uri: windowFolder.path, configuration: undefined, folders: [windowFolder.path], active: true, mode: WorkbenchMode.Agents });
	}));

	/** The real folder location service, with a provider that knows the worktrees of every folder, and the contribution registering locations in the mode. */
	function createFolderLocations(): WorkspaceFolderLocationService {
		const labelService = new class extends mock<ILabelService>() {
			override registerWorkspaceLabelDecorator() { return toDisposable(() => { }); }
		};
		const folderLocationService = disposables.add(new WorkspaceFolderLocationService(uriIdentityService, workspaceService, labelService));
		disposables.add(folderLocationService.registerProvider({
			id: 'worktrees',
			provideLocations: async () => [],
			resolveLocation: async (_primary, location) => location.path.includes('.worktrees/') ? { uri: location, label: `Worktree ${basename(location)}`, icon: Codicon.gitBranch } : undefined,
		}, { builtIn: true }));
		disposables.add(new AgentsModeFolderLocationContribution(testObject, workspaceService, folderLocationService, uriIdentityService));
		return folderLocationService;
	}

	function locationSnapshot(folderLocationService: WorkspaceFolderLocationService) {
		const location = folderLocationService.getLocation(workspaceService.getWorkspace().folders[0]);
		return location && { uri: location.uri.path, label: location.label };
	}

	test('registers the location of the folder a session shows at a worktree, follows it to another worktree and clears it at the repository', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await createWindow(windowWorkspace);
		const repo = await createFolder('repo');
		const first = await createFolder('repo.worktrees/first');
		const second = await createFolder('repo.worktrees/second');
		trusted = new Set([repo, first, second].map(uri => uri.toString()));
		const folderLocationService = createFolderLocations();
		await testObject.setActive(true);

		await testObject.showWorkspace({ folders: [{ uri: first, root: repo }] }, () => true);
		await timeout(0);
		const atFirst = locationSnapshot(folderLocationService);
		await testObject.showWorkspace({ folders: [{ uri: second, root: repo }] }, () => true);
		await timeout(0);
		const atSecond = locationSnapshot(folderLocationService);
		await testObject.showWorkspace({ folders: [{ uri: repo }] }, () => true);
		await timeout(0);

		assert.deepStrictEqual({ atFirst, atSecond, atRepository: locationSnapshot(folderLocationService) }, {
			atFirst: { uri: first.path, label: 'Worktree first' },
			atSecond: { uri: second.path, label: 'Worktree second' },
			atRepository: undefined,
		});
	}));

	test('registers the location of the window\'s own folder again on leaving the mode', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await createWindow(windowWorkspace, 'window.worktrees/own');
		const ownLocation = joinPath(ROOT, 'window.worktrees/own');
		const repo = await createFolder('repo');
		const worktree = await createFolder('repo.worktrees/feature');
		trusted = new Set([windowFolder, ownLocation, repo, worktree].map(uri => uri.toString()));
		const folderLocationService = createFolderLocations();
		// As the workspace editing service registered it before the window entered the mode
		const own: IResolvedFolderLocation = { uri: ownLocation, label: 'Own', icon: Codicon.gitBranch, providerId: 'worktrees', builtIn: true };
		folderLocationService.setLocation(workspaceService.getWorkspace().folders[0], own);
		await testObject.setActive(true);

		await testObject.showWorkspace({ folders: [{ uri: worktree, root: repo }] }, () => true);
		await timeout(0);
		const inMode = locationSnapshot(folderLocationService);
		await testObject.setActive(false);
		await timeout(0);

		assert.deepStrictEqual({ inMode, left: locationSnapshot(folderLocationService) }, {
			inMode: { uri: worktree.path, label: 'Worktree feature' },
			left: { uri: ownLocation.path, label: 'Own' },
		});
	}));

	test('is unsupported and inert in windows that cannot switch, as in the Agents window', async () => {
		const testObject = new NullAgentsModeService();

		await testObject.setActive();

		assert.deepStrictEqual({
			isSupported: testObject.isSupported,
			isActive: testObject.isActive,
			windowFolders: testObject.windowFolders,
			shown: await testObject.showWorkspace(),
			onDidChange: testObject.onDidChange === Event.None,
		}, {
			isSupported: false,
			isActive: false,
			windowFolders: [],
			shown: false,
			onDidChange: true,
		});
	});
});

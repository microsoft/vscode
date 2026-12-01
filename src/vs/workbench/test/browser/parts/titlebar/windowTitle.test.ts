/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IFolderLocationChangeEvent, IResolvedFolderLocation, IWorkspaceFolderLocationService } from '../../../../../platform/workspace/common/folderLocations.js';
import { IWorkspaceContextService, Workspace, WorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { Workspace as DerivedIdentityWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { defaultWindowTitle, WindowTitle } from '../../../../browser/parts/titlebar/windowTitle.js';
import { TestContextService } from '../../../common/workbenchTestServices.js';
import { TestViewsService, workbenchInstantiationService } from '../../workbenchTestServices.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IUserDataProfileService } from '../../../../services/userDataProfile/common/userDataProfile.js';
import { IUserDataProfile } from '../../../../../platform/userDataProfile/common/userDataProfile.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { LabelService } from '../../../../services/label/common/labelService.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { AgentsWorkspaceContextService } from '../../../../services/configuration/browser/agents/agentsWorkspaceContextService.js';

suite('Folder Location in Window Title and Command Center', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const primary = URI.file('/work/repo');
	const alternate = URI.file('/work/repo.worktrees/feature');

	function createLocation(description?: string): IResolvedFolderLocation {
		return { uri: alternate, label: 'feature', description, icon: Codicon.gitBranch, providerId: 'test', builtIn: true };
	}

	function createWindowTitle(windowTitleFormat: string, atAlternate = true) {
		const workspace = new Workspace('id', [new WorkspaceFolder({ uri: atAlternate ? alternate : primary, index: 0, name: 'repo' })], false, null, () => false, undefined, primary);
		const onDidChangeLocation = disposables.add(new Emitter<IFolderLocationChangeEvent>());
		const locationService = new class extends mock<IWorkspaceFolderLocationService>() {
			current: IResolvedFolderLocation | undefined = undefined;
			override readonly onDidChangeLocation = onDidChangeLocation.event;
			override getLocation() { return atAlternate ? this.current : undefined; }
		}();

		const configurationService = new TestConfigurationService({ window: { title: windowTitleFormat, titleSeparator: ' - ' } });
		const instantiationService = workbenchInstantiationService({}, disposables);
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IWorkspaceContextService, new TestContextService(workspace));
		instantiationService.stub(IWorkspaceFolderLocationService, locationService);
		instantiationService.stub(IViewsService, new TestViewsService());

		const title = disposables.add(instantiationService.createInstance(WindowTitle, mainWindow));
		return { title, locationService, onDidChangeLocation, workspace };
	}

	async function changes(title: WindowTitle, action: () => unknown): Promise<number> {
		let count = 0;
		const listener = title.onDidChange(() => count++);
		await action();
		await new Promise(resolve => setTimeout(resolve, 10));
		listener.dispose();
		return count;
	}

	test('window title fires a change on a location change even if a custom title format leaves the title text unchanged', async () => {
		const { title, locationService, onDidChangeLocation, workspace } = createWindowTitle('${rootName}');

		locationService.current = createLocation('feature-branch');
		const count = await changes(title, () => onDidChangeLocation.fire({ folder: workspace.folders[0], reason: 'programmatic' }));

		assert.deepStrictEqual({ count, info: title.folderLocationInfo?.description }, { count: 1, info: 'feature-branch' });
	});

	test('window title does not fire again when the location is unchanged', async () => {
		const { title, locationService, onDidChangeLocation, workspace } = createWindowTitle('${rootName}');

		locationService.current = createLocation('feature-branch');
		await changes(title, () => onDidChangeLocation.fire({ folder: workspace.folders[0], reason: 'programmatic' }));
		const count = await changes(title, () => onDidChangeLocation.fire({ folder: workspace.folders[0], reason: 'programmatic' }));

		assert.strictEqual(count, 0);
	});

	test('command center label is the folder name at an alternate location regardless of title format and tabs', () => {
		const { title, locationService } = createWindowTitle('constant');
		locationService.current = createLocation('feature-branch');

		assert.deepStrictEqual(
			[title.getCommandCenterLabel({ showFileName: false }), title.getCommandCenterLabel({ showFileName: true })],
			[title.workspaceName, title.workspaceName]);
	});

	test('command center label follows the custom title format at the primary location', () => {
		const { title } = createWindowTitle('constant', false);

		assert.deepStrictEqual(
			{ label: title.getCommandCenterLabel({ showFileName: false }), custom: title.getWindowTitle() },
			{ label: 'constant', custom: 'constant' });
	});

	suite('without a location, titles are identical to a default title without ${folderLocation}', () => {

		const mainDefaultWindowTitle = defaultWindowTitle.replace('${separator}${folderLocation}', '');

		function render(format: string, workspace: Workspace, options?: { dirtyEditor?: boolean; profileName?: string }): { title: string; commandCenter: string[] } {
			const locationService = new class extends mock<IWorkspaceFolderLocationService>() {
				override readonly onDidChangeLocation = Event.None;
				override getLocation() { return undefined; }
			}();
			const editor = options?.dirtyEditor ? new class extends mock<EditorInput>() {
				override get typeId() { return 'test'; }
				override get resource() { return undefined; }
				override readonly onDidChangeDirty = Event.None;
				override readonly onDidChangeLabel = Event.None;
				override getTitle() { return 'file.ts'; }
				override isDirty() { return true; }
				override isSaving() { return false; }
			}() : undefined;
			const profileName = options?.profileName;
			const instantiationService = workbenchInstantiationService({}, disposables);
			instantiationService.stub(IConfigurationService, new TestConfigurationService({ window: { title: format, titleSeparator: ' - ' } }));
			instantiationService.stub(IWorkspaceContextService, new TestContextService(workspace));
			instantiationService.stub(IWorkspaceFolderLocationService, locationService);
			instantiationService.stub(IViewsService, new TestViewsService());
			if (editor) {
				instantiationService.stub(IEditorService, new class extends mock<IEditorService>() {
					override readonly onDidActiveEditorChange = Event.None;
					override get activeEditor() { return editor; }
					override get activeTextEditorLanguageId() { return undefined; }
				}());
			}
			if (profileName) {
				instantiationService.stub(IUserDataProfileService, new class extends mock<IUserDataProfileService>() {
					override readonly onDidChangeCurrentProfile = Event.None;
					override get currentProfile() { return { isDefault: false, name: profileName } as IUserDataProfile; }
				}());
			}
			const title = disposables.add(instantiationService.createInstance(WindowTitle, mainWindow));
			return {
				title: title.getWindowTitle(),
				commandCenter: [title.getCommandCenterLabel({ showFileName: false }), title.getCommandCenterLabel({ showFileName: true }), title.workspaceName]
			};
		}

		const folder = (uri: URI, index: number) => new WorkspaceFolder({ uri, index, name: 'repo' });
		const workspaces: Record<string, () => Workspace> = {
			'single folder': () => new DerivedIdentityWorkspace('id', [folder(primary, 0)]),
			'multi-root': () => new DerivedIdentityWorkspace('id', [folder(primary, 0), folder(alternate, 1)], URI.file('/work/my.code-workspace')),
			'empty': () => new DerivedIdentityWorkspace('id', []),
		};

		for (const [name, createWorkspace] of Object.entries(workspaces)) {
			test(`default window title and command center label are unchanged for ${name} workspace`, () => {
				const options = [{}, { dirtyEditor: true }, { profileName: 'Work' }, { dirtyEditor: true, profileName: 'Work' }];

				assert.deepStrictEqual(
					options.map(option => render(defaultWindowTitle, createWorkspace(), option)),
					options.map(option => render(mainDefaultWindowTitle, createWorkspace(), option)));
			});
		}
	});

	suite('in Agents mode', () => {

		// The folder is mounted in the Agents workspace with its session folder's name: a worktree with its repository's name,
		// a plain folder with its directory's name
		// `editorWindow` names the Agents workspace as an editor window in Agents mode does: by the window's own name, if any
		async function createAgentsModeWindowTitle(uri: URI | undefined, name: string, agentsModeActive: boolean, windowTitle = '${rootName}|${rootNameShort}', editorWindow?: { readonly name: string | null }) {
			const instantiationService = workbenchInstantiationService({}, disposables);
			const identifier = { id: 'agents', configPath: URI.file('/agents/agents.code-workspace') };
			const agentsWorkspace = disposables.add(editorWindow
				? new AgentsWorkspaceContextService(identifier, instantiationService.get(IUriIdentityService), editorWindow.name)
				: new AgentsWorkspaceContextService(identifier, instantiationService.get(IUriIdentityService)));
			if (uri) {
				await agentsWorkspace.addFolders([{ uri, name }]);
			}
			instantiationService.stub(IConfigurationService, new TestConfigurationService({ window: { title: windowTitle, titleSeparator: ' - ' } }));
			instantiationService.stub(IWorkspaceContextService, agentsWorkspace);
			instantiationService.stub(IWorkspaceFolderLocationService, new class extends mock<IWorkspaceFolderLocationService>() {
				override readonly onDidChangeLocation = Event.None;
				override getLocation() { return undefined; }
			}());
			instantiationService.stub(IViewsService, new TestViewsService());
			instantiationService.stub(IAgentsModeService, new class extends mock<IAgentsModeService>() {
				override readonly onWillChange = Event.None;
				override readonly onDidChange = Event.None;
				override readonly isActive = agentsModeActive;
			}());
			const labelService = disposables.add(instantiationService.createInstance(LabelService));
			instantiationService.stub(ILabelService, labelService);
			const title = disposables.add(instantiationService.createInstance(WindowTitle, mainWindow));
			const labels = () => ({ title: title.getWindowTitle(), commandCenter: title.getCommandCenterLabel({ showFileName: false }), workspaceName: title.workspaceName });
			// Like the sessions folder management when the folder's session loads: the folder is mounted again with a new name
			const rename = (newName: string) => changes(title, () => agentsWorkspace.updateFolders(0, 1, uri ? [{ uri, name: newName }] : []));
			return { title, labels, rename, agentsWorkspace, labelService };
		}

		test('names the window by the folder\'s mounted name, also after it changes as sessions load', async () => {
			const worktree = await createAgentsModeWindowTitle(URI.file('/work/agent-host-protocol.worktrees/isolate-the-workspace'), 'isolate-the-workspace', true);
			const beforeSessionsLoad = worktree.labels();
			const count = await worktree.rename('agent-host-protocol');
			// The project of /work/vscode2 is called vscode, but a plain folder is mounted with its directory's name
			const plainFolder = await createAgentsModeWindowTitle(URI.file('/work/vscode2'), 'vscode2', true);

			assert.deepStrictEqual({ beforeSessionsLoad, count, updatedTitle: worktree.title.value, afterSessionsLoad: worktree.labels(), plainFolder: plainFolder.labels() }, {
				beforeSessionsLoad: { title: 'isolate-the-workspace|isolate-the-workspace', commandCenter: 'isolate-the-workspace|isolate-the-workspace', workspaceName: 'isolate-the-workspace' },
				count: 1,
				updatedTitle: 'agent-host-protocol|agent-host-protocol',
				afterSessionsLoad: { title: 'agent-host-protocol|agent-host-protocol', commandCenter: 'agent-host-protocol|agent-host-protocol', workspaceName: 'agent-host-protocol' },
				plainFolder: { title: 'vscode2|vscode2', commandCenter: 'vscode2|vscode2', workspaceName: 'vscode2' },
			});
		});

		test('names the window with 2 or more folders by the workspace file their session was created in, and by the Agents window otherwise', async () => {
			const window = await createAgentsModeWindowTitle(URI.file('/work/vscode'), 'vscode', true);
			await window.agentsWorkspace.addFolders([{ uri: URI.file('/work/agent-host-protocol'), name: 'agent-host-protocol' }]);
			const unnamed = window.labels();
			// Like the sessions folder management when it mounts a session created in a workspace file
			const count = await changes(window.title, () => window.agentsWorkspace.setWorkspaceName('VS Code Agent Host'));
			const named = window.labels();
			await changes(window.title, () => window.agentsWorkspace.setWorkspaceName(undefined));

			assert.deepStrictEqual({ unnamed, count, named, unnamedAgain: window.labels() }, {
				unnamed: { title: 'Agents Window|Agents Window', commandCenter: 'Agents Window|Agents Window', workspaceName: 'Agents Window' },
				count: 1,
				named: { title: 'VS Code Agent Host|VS Code Agent Host', commandCenter: 'VS Code Agent Host|VS Code Agent Host', workspaceName: 'VS Code Agent Host' },
				unnamedAgain: { title: 'Agents Window|Agents Window', commandCenter: 'Agents Window|Agents Window', workspaceName: 'Agents Window' },
			});
		});

		test('never names an editor window in Agents mode the Agents window: without a name of its own it is named like the window outside the mode', async () => {
			const template = '${rootName}|${rootNameShort}';
			// An empty window outside the mode, with the same template
			const instantiationService = workbenchInstantiationService({}, disposables);
			instantiationService.stub(IConfigurationService, new TestConfigurationService({ window: { title: template, titleSeparator: ' - ' } }));
			instantiationService.stub(IWorkspaceContextService, new TestContextService(new DerivedIdentityWorkspace('empty', [])));
			instantiationService.stub(IWorkspaceFolderLocationService, new class extends mock<IWorkspaceFolderLocationService>() {
				override readonly onDidChangeLocation = Event.None;
				override getLocation() { return undefined; }
			}());
			instantiationService.stub(IViewsService, new TestViewsService());
			instantiationService.stub(ILabelService, disposables.add(instantiationService.createInstance(LabelService)));
			const outside = disposables.add(instantiationService.createInstance(WindowTitle, mainWindow));
			const outsideLabels = { title: outside.getWindowTitle(), commandCenter: outside.getCommandCenterLabel({ showFileName: false }), workspaceName: outside.workspaceName };

			const emptyWindow = await createAgentsModeWindowTitle(undefined, '', true, template, { name: null });
			const noSession = emptyWindow.labels();
			// A session with 2 folders and no workspace file, then back to no session
			await emptyWindow.agentsWorkspace.addFolders([{ uri: URI.file('/work/vscode'), name: 'vscode' }, { uri: URI.file('/work/agent-host-protocol'), name: 'agent-host-protocol' }]);
			const twoFolders = emptyWindow.labels();
			await changes(emptyWindow.title, () => emptyWindow.agentsWorkspace.setWorkspaceName('VS Code Agent Host'));
			await changes(emptyWindow.title, () => emptyWindow.agentsWorkspace.setWorkspaceName(undefined));
			const unnamedAgain = emptyWindow.labels();
			const folderWindow = await createAgentsModeWindowTitle(undefined, '', true, template, { name: 'repo' });

			assert.deepStrictEqual({ noSession, twoFolders, unnamedAgain, folderWindow: folderWindow.labels() }, {
				noSession: outsideLabels,
				twoFolders: outsideLabels,
				unnamedAgain: outsideLabels,
				folderWindow: { title: 'repo|repo', commandCenter: 'repo|repo', workspaceName: 'repo' },
			});
		});

		test('resolves ${rootPath} to the mounted folder in an editor window in Agents mode, not to the workspace file', async () => {
			const editorWindow = await createAgentsModeWindowTitle(URI.file('/work/vscode2'), 'vscode2', true, '${rootPath}');
			// The Agents window keeps showing its workspace file
			const agentsWindow = await createAgentsModeWindowTitle(URI.file('/work/vscode2'), 'vscode2', false, '${rootPath}');

			assert.deepStrictEqual({ editorWindow: editorWindow.title.getWindowTitle(), agentsWindow: agentsWindow.title.getWindowTitle() }, {
				editorWindow: editorWindow.labelService.getUriLabel(URI.file('/work/vscode2')),
				agentsWindow: agentsWindow.labelService.getUriLabel(URI.file('/agents/agents.code-workspace')),
			});
		});

		test('names the Agents window like an editor window in Agents mode', async () => {
			// The Agents window's workspace is always the Agents workspace: the editor window's Agents mode is off there
			const singleFolder = await createAgentsModeWindowTitle(URI.file('/work/agent-host-protocol.worktrees/isolate-the-workspace'), 'agent-host-protocol', false);
			const multiRoot = await createAgentsModeWindowTitle(URI.file('/work/vscode'), 'vscode', false);
			await multiRoot.agentsWorkspace.addFolders([{ uri: URI.file('/work/agent-host-protocol'), name: 'agent-host-protocol' }]);
			const unnamed = multiRoot.labels().workspaceName;
			await changes(multiRoot.title, () => multiRoot.agentsWorkspace.setWorkspaceName('VS Code Agent Host'));

			assert.deepStrictEqual({ singleFolder: singleFolder.labels().workspaceName, unnamed, named: multiRoot.labels().workspaceName }, {
				singleFolder: 'agent-host-protocol',
				unnamed: 'Agents Window',
				named: 'VS Code Agent Host',
			});
		});
	});
});

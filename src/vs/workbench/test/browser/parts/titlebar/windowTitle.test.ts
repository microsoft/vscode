/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { IHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegate.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { CommandCenterLabel } from '../../../../browser/parts/titlebar/commandCenterLabel.js';
import '../../../../browser/media/style.css';
import '../../../../browser/parts/titlebar/media/titlebarpart.css';
import { URI } from '../../../../../base/common/uri.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IFolderLocationChangeEvent, IResolvedFolderLocation, IWorkspaceFolderLocationService } from '../../../../../platform/workspace/common/folderLocations.js';
import { IAnyWorkspaceIdentifier, IWorkspaceContextService, Workspace, WorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { Workspace as DerivedIdentityWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { defaultWindowTitle, WindowTitle } from '../../../../browser/parts/titlebar/windowTitle.js';
import { TestContextService } from '../../../common/workbenchTestServices.js';
import { TestEnvironmentService, TestViewsService, workbenchInstantiationService } from '../../workbenchTestServices.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IUserDataProfileService } from '../../../../services/userDataProfile/common/userDataProfile.js';
import { IUserDataProfile } from '../../../../../platform/userDataProfile/common/userDataProfile.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { LabelService } from '../../../../services/label/common/labelService.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { AgentsWorkspaceContextService } from '../../../../services/configuration/browser/agents/agentsWorkspaceContextService.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { IFocusedSessionHostService, ISessionHost } from '../../../../services/sessions/browser/sessionHost.js';
import { IChat, ISessionWorkspace } from '../../../../services/sessions/common/session.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../../../services/sessions/common/sessionWorkspaces.js';
import { TestColorTheme, TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { ColorScheme } from '../../../../../platform/theme/common/theme.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { timeout } from '../../../../../base/common/async.js';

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

		const repository = URI.file('/work/agent-host-protocol');
		const worktree = URI.file('/work/agent-host-protocol.worktrees/isolate-the-workspace');

		// A session that works in a worktree of a repository, as the Agents window shows it
		const sessionWorkspace: ISessionWorkspace = {
			uri: repository,
			label: 'agent-host-protocol',
			icon: Codicon.repo,
			typeIcon: Codicon.repo,
			requiresWorkspaceTrust: false,
			isVirtualWorkspace: false,
			folders: [{ root: repository, workingDirectory: worktree, name: 'agent-host-protocol', description: undefined, gitRepository: { uri: repository, workTreeUri: worktree, baseBranchName: 'main', branchName: 'agents/isolate-the-workspace', gitHubInfo: constObservable(undefined) } }],
		};

		// In the mode, every editor window shows the folder of its focused session under its own workspace id
		function createModeWindowTitle(ownWorkspace: IAnyWorkspaceIdentifier, unlisted?: IRecentSessionWorkspace) {
			const onDidChange = disposables.add(new Emitter<boolean>());
			const agentsModeService = new class extends mock<IAgentsModeService>() {
				override isActive = false;
				override readonly onDidChange = onDidChange.event;
				override getWindowWorkspace() { return this.isActive ? ownWorkspace : undefined; }
			}();
			const chat = observableValue<IChat | undefined>('chat', undefined);
			const workspaces = observableValue<readonly IRecentSessionWorkspace[]>('workspaces', []);
			const themeService = new TestThemeService();
			const host = upcastPartial<ISessionHost>({ session: constObservable(undefined), chat });
			const instantiationService = workbenchInstantiationService({}, disposables);
			instantiationService.stub(IConfigurationService, new TestConfigurationService({ window: { title: '${rootName}', titleSeparator: ' - ' } }));
			instantiationService.stub(IWorkspaceContextService, new TestContextService(new DerivedIdentityWorkspace('id', [new WorkspaceFolder({ uri: worktree, index: 0, name: 'isolate-the-workspace' })])));
			instantiationService.stub(IWorkspaceFolderLocationService, new class extends mock<IWorkspaceFolderLocationService>() {
				override readonly onDidChangeLocation = Event.None;
				override getLocation() { return undefined; }
			}());
			instantiationService.stub(IViewsService, new TestViewsService());
			instantiationService.stub(IAgentsModeService, agentsModeService);
			instantiationService.stub(IFocusedSessionHostService, upcastPartial<IFocusedSessionHostService>({ focusedHost: constObservable(host), getFocusedHost: () => host }));
			instantiationService.stub(ISessionWorkspacesService, upcastPartial<ISessionWorkspacesService>({
				workspaces,
				getWorkspace: uri => workspaces.get().find(workspace => isEqual(workspace.uri, uri)),
				resolveWorkspaceFile: uri => unlisted && isEqual(unlisted.uri, uri) ? Promise.resolve({ ...unlisted, skippedFolders: false }) : Promise.reject(new Error('not found')),
			}));
			instantiationService.stub(IThemeService, themeService);
			const title = disposables.add(instantiationService.createInstance(WindowTitle, mainWindow));
			const setActive = (active: boolean) => changes(title, () => {
				agentsModeService.isActive = active;
				onDidChange.fire(active);
			});
			const showSession = (shown: boolean) => changes(title, () => chat.set(shown ? upcastPartial<IChat>({ workspace: constObservable(sessionWorkspace) }) : undefined, undefined));
			const state = () => {
				const sessionTitle = title.sessionWorkspaceTitle;
				return { session: sessionTitle && { ...sessionTitle, icon: sessionTitle.icon?.id }, title: title.getWindowTitle() };
			};
			return { title, setActive, showSession, state, workspaces, themeService };
		}

		test('an empty window shows the workspace title of its session, and follows the session and the mode, with the window title unchanged', async () => {
			const window = createModeWindowTitle({ id: 'empty' });
			await window.setActive(false); // computes the title first
			const changed = [await window.showSession(true)];
			const outside = window.state();
			changed.push(await window.setActive(true));
			const inside = window.state();
			changed.push(await window.showSession(false));
			const noSession = window.state();
			await window.showSession(true);
			changed.push(await window.setActive(false));

			assert.deepStrictEqual({ changed, outside, inside, noSession, left: window.state() }, {
				changed: [0, 1, 1, 1],
				outside: { session: undefined, title: 'isolate-the-workspace' },
				inside: { session: { label: 'agent-host-protocol', icon: Codicon.repo.id, branch: 'agents/isolate-the-workspace' }, title: 'isolate-the-workspace' },
				noSession: { session: undefined, title: 'isolate-the-workspace' },
				left: { session: undefined, title: 'isolate-the-workspace' },
			});
		});

		test('a folder window does not show the session', async () => {
			const folderWindow = createModeWindowTitle({ id: 'folder', uri: URI.file('/work/folder') });
			await folderWindow.showSession(true);
			await folderWindow.setActive(true);

			assert.strictEqual(folderWindow.state().session, undefined);
		});

		for (const path of ['/work/Personal.code-workspace', 'C:\\work\\Personal.code-workspace']) {
			test(`a workspace window shows its own workspace appearance and follows catalogue changes: ${path}`, async () => {
				const uri = URI.file(path);
				const window = createModeWindowTitle({ id: 'workspace', configPath: uri });
				const workspace: IRecentSessionWorkspace = { uri, name: 'Personal', folders: [repository, worktree], owned: false, icon: Codicon.beaker.id, color: 'terminal.ansiBlue' };
				window.workspaces.set([workspace], undefined);
				await window.showSession(true);
				const outside = window.state().session;
				await window.setActive(true);
				const initial = window.state().session;
				const changed = await changes(window.title, () => window.workspaces.set([{ ...workspace, color: 'terminal.ansiRed' }], undefined));
				const recolored = window.state().session;
				await window.setActive(false);

				assert.deepStrictEqual({ outside, initial, changed, recolored, left: window.state().session }, {
					outside: undefined,
					initial: { label: 'Personal (Workspace)', icon: Codicon.beaker.id, color: 'var(--vscode-terminal-ansiBlue)', branch: undefined },
					changed: 1,
					recolored: { label: 'Personal (Workspace)', icon: Codicon.beaker.id, color: 'var(--vscode-terminal-ansiRed)', branch: undefined },
					left: undefined,
				});
			});
		}

		test('a window of a workspace file the session workspaces do not list, such as an untitled one, is named for the Agents by its file, in the command center with its icon and color and in the window title, not by the folders it shows', async () => {
			const uri = URI.file('/untitled/1234/workspace.json');
			const window = createModeWindowTitle({ id: 'untitled', configPath: uri }, { uri, name: 'Auth', folders: [], owned: false, icon: Codicon.tag.id, color: 'terminal.ansiBlue' });
			await window.setActive(true);
			await timeout(0);

			assert.deepStrictEqual(window.state(), {
				session: { label: 'Auth (Agents)', icon: Codicon.tag.id, color: 'var(--vscode-terminal-ansiBlue)', branch: undefined },
				title: 'Auth (Agents)',
			});
		});

		test('a workspace icon uses readable custom colors and refreshes across all four theme kinds', async () => {
			const uri = URI.file('/work/Personal.code-workspace');
			const window = createModeWindowTitle({ id: 'workspace', configPath: uri });
			window.workspaces.set([{ uri, name: 'Personal', folders: [repository, worktree], owned: false, icon: Codicon.beaker.id, color: '#0000ff' }], undefined);
			await window.setActive(true);
			const colors: (string | undefined)[] = [];
			for (const type of [ColorScheme.LIGHT, ColorScheme.DARK, ColorScheme.HIGH_CONTRAST_LIGHT, ColorScheme.HIGH_CONTRAST_DARK]) {
				const background = type === ColorScheme.LIGHT || type === ColorScheme.HIGH_CONTRAST_LIGHT ? '#ffffff' : '#000000';
				await changes(window.title, () => window.themeService.setTheme(new TestColorTheme({
					'titleBar.activeBackground': background,
					'titleBar.inactiveBackground': background,
				}, type)));
				colors.push(window.title.sessionWorkspaceTitle?.color);
			}
			await changes(window.title, () => window.workspaces.set([], undefined));

			assert.deepStrictEqual({ colors, fallbackIcon: window.title.sessionWorkspaceTitle?.icon?.id, fallbackColor: window.title.sessionWorkspaceTitle?.color }, {
				colors: ['#0000ff', undefined, undefined, undefined],
				fallbackIcon: Codicon.project.id,
				fallbackColor: undefined,
			});
		});

		test('a custom workspace icon color must be readable on the command center, not only on the title bar', async () => {
			const uri = URI.file('/work/Personal.code-workspace');
			const window = createModeWindowTitle({ id: 'workspace', configPath: uri });
			window.workspaces.set([{ uri, name: 'Personal', folders: [repository, worktree], owned: false, icon: Codicon.beaker.id, color: '#ffffff' }], undefined);
			await window.setActive(true);
			const colors: (string | undefined)[] = [];
			for (const commandCenter of [
				{ 'commandCenter.background': '#ffffff', 'commandCenter.activeBackground': '#ffffff' },
				{ 'commandCenter.background': '#ffffff1a', 'commandCenter.activeBackground': '#ffffffee' },
				{ 'commandCenter.background': '#ffffff1a', 'commandCenter.activeBackground': '#ffffff1a' },
			]) {
				await changes(window.title, () => window.themeService.setTheme(new TestColorTheme({
					'titleBar.activeBackground': '#000000',
					'titleBar.inactiveBackground': '#000000',
					...commandCenter,
				}, ColorScheme.DARK)));
				colors.push(window.title.sessionWorkspaceTitle?.color);
			}

			assert.deepStrictEqual(colors, [undefined, undefined, '#ffffff']);
		});

		test('a workspace icon whose custom color is not readable is painted in the command center foreground', async () => {
			const uri = URI.file('/work/Personal.code-workspace');
			const window = createModeWindowTitle({ id: 'workspace', configPath: uri });
			window.workspaces.set([{ uri, name: 'Personal', folders: [repository, worktree], owned: false, icon: Codicon.beaker.id, color: '#ffffff' }], undefined);
			await window.setActive(true);
			await changes(window.title, () => window.themeService.setTheme(new TestColorTheme({
				'titleBar.activeBackground': '#000000',
				'titleBar.inactiveBackground': '#000000',
				'commandCenter.background': '#ffffff',
				'commandCenter.activeBackground': '#ffffff',
			}, ColorScheme.DARK)));

			// The command center label in the workbench, where codicons are painted in the icon foreground
			const workbench = mainWindow.document.createElement('div');
			workbench.className = 'monaco-workbench';
			workbench.style.cssText = '--vscode-foreground: rgb(255, 255, 255); --vscode-icon-foreground: rgb(255, 0, 0); --vscode-commandCenter-foreground: rgb(0, 0, 0);';
			const commandCenter = ['part titlebar', 'command-center', 'command-center-quick-pick'].reduce((parent, className) => {
				const child = parent.appendChild(mainWindow.document.createElement('div'));
				child.className = className;
				return child;
			}, workbench);
			commandCenter.style.color = 'var(--vscode-commandCenter-foreground)';
			const element = commandCenter.appendChild(mainWindow.document.createElement('span'));
			element.className = 'search-label';
			mainWindow.document.body.appendChild(workbench);
			disposables.add(toDisposable(() => workbench.remove()));
			const hoverService = new class extends mock<IHoverService>() {
				override setupManagedHover() { return toDisposable(() => { }) as ReturnType<IHoverService['setupManagedHover']>; }
			}();
			const label = disposables.add(new CommandCenterLabel(element, {} as IHoverDelegate, undefined, hoverService));
			label.update('Personal', undefined, window.title.sessionWorkspaceTitle);

			assert.strictEqual(mainWindow.getComputedStyle(element.querySelector('.codicon-beaker')!).color, 'rgb(0, 0, 0)');
		});
	});

	suite('in the Agents window', () => {

		// The folder is mounted in the Agents window's workspace with its session folder's name: a worktree with its
		// repository's name, a plain folder with its directory's name
		async function createAgentsWindowTitle(uri: URI | undefined, name: string, windowTitle = '${rootName}|${rootNameShort}') {
			const instantiationService = workbenchInstantiationService({}, disposables);
			const identifier = { id: 'agents', configPath: TestEnvironmentService.agentSessionsWorkspace };
			const agentsWorkspace = disposables.add(new AgentsWorkspaceContextService(identifier, instantiationService.get(IUriIdentityService)));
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
			const labelService = disposables.add(instantiationService.createInstance(LabelService));
			instantiationService.stub(ILabelService, labelService);
			const title = disposables.add(instantiationService.createInstance(WindowTitle, mainWindow));
			const labels = () => ({ title: title.getWindowTitle(), commandCenter: title.getCommandCenterLabel({ showFileName: false }), workspaceName: title.workspaceName });
			// Like the sessions folder management when the folder's session loads: the folder is mounted again with a new name
			const rename = (newName: string) => changes(title, () => agentsWorkspace.updateFolders(0, 1, uri ? [{ uri, name: newName }] : []));
			return { title, labels, rename, agentsWorkspace, labelService };
		}

		test('names the window by the folder\'s mounted name, also after it changes as sessions load', async () => {
			const worktree = await createAgentsWindowTitle(URI.file('/work/agent-host-protocol.worktrees/isolate-the-workspace'), 'isolate-the-workspace');
			const beforeSessionsLoad = worktree.labels();
			const count = await worktree.rename('agent-host-protocol');
			// The project of /work/vscode2 is called vscode, but a plain folder is mounted with its directory's name
			const plainFolder = await createAgentsWindowTitle(URI.file('/work/vscode2'), 'vscode2');

			assert.deepStrictEqual({ beforeSessionsLoad, count, updatedTitle: worktree.title.value, afterSessionsLoad: worktree.labels(), plainFolder: plainFolder.labels() }, {
				beforeSessionsLoad: { title: 'isolate-the-workspace|isolate-the-workspace', commandCenter: 'isolate-the-workspace|isolate-the-workspace', workspaceName: 'isolate-the-workspace' },
				count: 1,
				updatedTitle: 'agent-host-protocol|agent-host-protocol',
				afterSessionsLoad: { title: 'agent-host-protocol|agent-host-protocol', commandCenter: 'agent-host-protocol|agent-host-protocol', workspaceName: 'agent-host-protocol' },
				plainFolder: { title: 'vscode2|vscode2', commandCenter: 'vscode2|vscode2', workspaceName: 'vscode2' },
			});
		});

		test('names the window with 2 or more folders by the workspace file their session was created in, and by the Agents window otherwise', async () => {
			const window = await createAgentsWindowTitle(URI.file('/work/vscode'), 'vscode');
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

		test('resolves ${rootPath} to the Agents window\'s workspace file', async () => {
			const window = await createAgentsWindowTitle(URI.file('/work/vscode2'), 'vscode2', '${rootPath}');

			assert.strictEqual(window.title.getWindowTitle(), window.labelService.getUriLabel(TestEnvironmentService.agentSessionsWorkspace));
		});
	});
});

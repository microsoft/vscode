/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { basename } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IFileDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IFileService, IFileStat, IFileStatWithPartialMetadata } from '../../../../../../platform/files/common/files.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { IPathService } from '../../../../../services/path/common/pathService.js';
import { ISessionWorkspace } from '../../../../../services/sessions/common/session.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { ISessionWorkspaceFoldersBarContext, SessionWorkspaceFoldersBar } from '../../../browser/chat/sessionWorkspaceFoldersBar.js';
import { IRecentWorkspace, ISessionsRecentWorkspacesService } from '../../../browser/sessionsRecentWorkspacesService.js';
import { SWITCH_SESSION_WORKSPACE_COMMAND_ID } from '../../../browser/workspaceRail/workspaceRailCommands.js';
import { IActiveSessionWorkspaceService } from '../../../common/activeSessionWorkspace.js';
import { ISessionsManagementService } from '../../../common/sessionsManagement.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../../common/sessionWorkspaces.js';
import { TestActiveSessionWorkspaceService, TestSessionWorkspacesService } from '../testSessionWorkspacesService.js';

suite('SessionWorkspaceFoldersBar', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const web = URI.file('/work/shop/web');
	const api = URI.file('/work/shop/api');
	const docs = URI.file('/work/shop/docs');
	const tools = URI.file('/code/tools');
	const shop: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/Shop.code-workspace'), name: 'Shop', folders: [web, api], owned: true };

	/**
	 * The bar of a new chat in `workspace`, in a window that worked in `tools` recently, where `/work/shop` has the
	 * repositories `api`, `docs` and `web` and the folder `notes`, which is no repository.
	 */
	function createBar(workspace: IRecentSessionWorkspace | undefined, { rail = true, selectedFolder, whenCloned }: { rail?: boolean; selectedFolder?: URI; whenCloned?: Promise<void> } = {}) {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const calls: string[] = [];
		const workspaces = new class extends TestSessionWorkspacesService {
			readonly onDidUpdate = disposables.add(new Emitter<void>());
			override async createWorkspace(name?: string, folders: readonly URI[] = []): Promise<IRecentSessionWorkspace> {
				calls.push(`create ${name}: ${folders.map(folder => folder.path).join(', ')}`);
				const created: IRecentSessionWorkspace = { uri: URI.file(`/user/AgentsWorkspaces/${name}.code-workspace`), name: name ?? '', folders, owned: true };
				this.managedWorkspaces.set([...this.managedWorkspaces.get(), created], undefined);
				return created;
			}
			override async updateWorkspace(uri?: URI, update?: { readonly folders?: readonly URI[] }): Promise<IRecentSessionWorkspace> {
				calls.push(`update ${basename(uri!)}: ${update?.folders?.map(folder => folder.path).join(', ')}`);
				const updated = { ...this.getWorkspace(uri!)!, folders: update?.folders ?? [] };
				this.managedWorkspaces.set(this.managedWorkspaces.get().map(candidate => candidate.uri.toString() === uri!.toString() ? updated : candidate), undefined);
				this.onDidUpdate.fire();
				return updated;
			}
		}(workspace ? [workspace] : []);
		const active = new TestActiveSessionWorkspaceService();
		active.enabled.set(rail, undefined);
		active.workspaces.set(workspaces.managedWorkspaces.get(), undefined);
		disposables.add(Event.fromObservableLight(workspaces.managedWorkspaces)(() => active.workspaces.set(workspaces.managedWorkspaces.get(), undefined)));
		instantiationService.stub(ISessionWorkspacesService, workspaces);
		instantiationService.stub(IActiveSessionWorkspaceService, active);
		instantiationService.stub(IHoverService, upcastPartial<IHoverService>({ setupDelayedHover: () => Disposable.None }));
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(IPathService, upcastPartial<IPathService>({ userHome: (async () => URI.file('/home/me')) as IPathService['userHome'] }));
		instantiationService.stub(IFileDialogService, upcastPartial<IFileDialogService>({ showOpenDialog: async () => [docs] }));
		instantiationService.stub(ISessionsRecentWorkspacesService, upcastPartial<ISessionsRecentWorkspacesService>({
			onDidChangeRecentWorkspaces: Event.None,
			getRecentWorkspaces: () => [tools, api].map(folder => upcastPartial<IRecentWorkspace>({ workspace: upcastPartial<ISessionWorkspace>({ uri: folder, label: basename(folder), folders: [] }) })),
		}));
		instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({ onDidChangeSessions: Event.None, getSessions: () => [] }));
		const existing = new Set(['/work/shop', '/work/shop/web', '/work/shop/api', '/work/shop/docs', '/work/shop/notes', '/code/tools', '/home/me/code/tools']);
		const repositories = new Set(['/work/shop/web/.git', '/work/shop/api/.git', '/work/shop/docs/.git']);
		const stat = (resource: URI) => upcastPartial<IFileStatWithPartialMetadata>({ resource, name: basename(resource), isDirectory: true });
		instantiationService.stub(IFileService, upcastPartial<IFileService>({
			exists: async resource => existing.has(resource.path) || repositories.has(resource.path),
			stat: async resource => {
				if (!existing.has(resource.path)) {
					throw new Error('Not found');
				}
				return stat(resource);
			},
			resolve: (async (resource: URI) => {
				if (resource.path !== '/work/shop') {
					throw new Error('Not found');
				}
				return upcastPartial<IFileStat>({ ...stat(resource), children: ['web', 'notes', 'docs', 'api'].map(name => upcastPartial<IFileStat>(stat(URI.file(`/work/shop/${name}`)))) });
			}) as IFileService['resolve'],
		}));
		instantiationService.stub(ICommandService, upcastPartial<ICommandService>({
			executeCommand: (async (id: string, ...args: unknown[]) => {
				calls.push(`${id} ${args.map(arg => URI.isUri(arg) ? arg.path : typeof arg === 'string' ? arg : JSON.stringify(arg)).join(' ')}`);
				if (id === SWITCH_SESSION_WORKSPACE_COMMAND_ID && URI.isUri(args[0])) {
					active.setActiveWorkspace(args[0]);
				}
				if (id !== 'git.clone') {
					return undefined;
				}
				await whenCloned;
				// The Git extension clones into a folder of the repository's name
				return `${args[1]}/tools`;
			}) as ICommandService['executeCommand'],
		}));
		const workspaceUri = observableValue<URI | undefined>('workspaceUri', workspace?.uri);
		const context: ISessionWorkspaceFoldersBarContext = {
			workspaceUri,
			selectedFolder: observableValue('selectedFolder', selectedFolder),
			visible: observableValue('visible', true),
			selectWorkspace: selected => {
				calls.push(`select ${selected.name}`);
				workspaceUri.set(selected.uri, undefined);
			},
			focusInput: () => calls.push('focus input'),
		};
		const container = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		disposables.add(toDisposable(() => container.remove()));
		disposables.add(instantiationService.createInstance(SessionWorkspaceFoldersBar, container, context));
		const bar = container.querySelector<HTMLElement>('.session-workspace-folders-bar')!;
		const texts = (selector: string) => Array.from(bar.querySelectorAll<HTMLElement>(selector), element => element.textContent);
		const state = () => bar.style.display === 'none' ? 'hidden' : {
			title: bar.querySelector('.session-workspace-folders-bar-title')?.textContent,
			// A folder that can be removed tells so
			folders: Array.from(bar.querySelectorAll<HTMLElement>('.session-workspace-folders-bar-folder'), folder => `${folder.textContent}${folder.querySelector('button') ? ' (removable)' : ''}`),
			offered: texts('.session-workspace-folders-bar-suggestion'),
			message: bar.querySelector('.session-workspace-folders-bar-message')?.textContent,
		};
		/** Resolves once the bar is rendered as `predicate` tells: what it reads and writes, such as the repositories next to its folders, takes a while. */
		const when = (predicate: () => boolean) => new Promise<void>(resolve => {
			if (predicate()) {
				return resolve();
			}
			const observer = new mainWindow.MutationObserver(() => {
				if (predicate()) {
					observer.disconnect();
					resolve();
				}
			});
			observer.observe(bar, { childList: true, subtree: true, attributes: true, characterData: true });
		});
		const folders = () => texts('.session-workspace-folders-bar-folder-label');
		const offered = () => texts('.session-workspace-folders-bar-suggestion');
		const message = () => bar.querySelector('.session-workspace-folders-bar-message')?.textContent ?? '';
		const offer = (name: string) => Array.from(bar.querySelectorAll<HTMLElement>('.session-workspace-folders-bar-suggestion')).find(candidate => candidate.textContent === name)!;
		const type = (value: string) => {
			const input = bar.querySelector<HTMLInputElement>('.session-workspace-folders-bar-input input')!;
			input.value = value;
			input.dispatchEvent(new InputEvent('input'));
			input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		};
		return { bar, active, calls, workspaces, context: { workspaceUri }, state, when, folders, offered, message, offer, type };
	}

	test('shows the folders of the chat\'s workspace, which it adds to and removes from, and offers those next to them before those worked in elsewhere', async () => {
		const { bar, calls, state, when, folders, offered, offer } = createBar(shop);
		await when(() => offered().includes('docs'));
		const shown = state();
		offer('docs').click();
		await when(() => folders().length === 3);
		const added = state();
		bar.querySelector<HTMLElement>('.session-workspace-folders-bar-folder button')!.click();
		await when(() => folders().length === 2);
		bar.querySelector<HTMLElement>('.session-workspace-folders-bar-folder button')!.click();
		await when(() => folders().length === 1);

		assert.deepStrictEqual({ shown, added, removed: state(), calls }, {
			// `notes`, which is next to them too, is no repository
			shown: { title: 'Workspace Folders', folders: ['web (removable)', 'api (removable)'], offered: ['docs', 'tools'], message: '' },
			added: { title: 'Workspace Folders', folders: ['web (removable)', 'api (removable)', 'docs (removable)'], offered: ['tools'], message: '' },
			// A workspace keeps its last folder
			removed: { title: 'Workspace Folders', folders: ['docs'], offered: ['api', 'web', 'tools'], message: '' },
			calls: [
				'update Shop.code-workspace: /work/shop/web, /work/shop/api, /work/shop/docs',
				'update Shop.code-workspace: /work/shop/api, /work/shop/docs',
				'update Shop.code-workspace: /work/shop/docs',
			],
		});
	});

	test('a workspace that is being added is created by the first folder the user chooses, named after it, and the window is switched to it or its chat selects it; cancelling adds nothing', async () => {
		const run = async (rail: boolean, finish: 'choose' | 'cancel') => {
			const { bar, active, calls, state, when, offered, offer } = createBar(undefined, { rail, selectedFolder: web });
			const before = state();
			active.startAddingWorkspace();
			await when(() => offered().includes('docs'));
			const adding = state();
			if (finish === 'cancel') {
				bar.querySelector<HTMLElement>('.session-workspace-folders-bar-actions button')!.click();
			} else {
				offer('web').click();
			}
			// With the rail, the window is switched to the workspace, whose new chat is another: this one shows no workspace
			await when(() => rail || finish === 'cancel' ? bar.style.display === 'none' : offered().includes('api') && !offered().includes('web'));
			return { before, adding, after: state(), calls, stillAdding: active.isAddingWorkspace.get() };
		};
		const created = { title: 'Workspace Folders', folders: ['web'], offered: ['api', 'docs', 'tools'], message: '' };
		// The folder the chat is in first, then those worked in recently, then the repositories next to it
		const adding = { title: 'New Workspace', folders: [], offered: ['web', 'tools', 'api', 'docs'], message: '' };

		assert.deepStrictEqual({ rail: await run(true, 'choose'), sections: await run(false, 'choose'), cancelled: await run(true, 'cancel') }, {
			rail: { before: 'hidden', adding, after: 'hidden', calls: ['create web: /work/shop/web', `${SWITCH_SESSION_WORKSPACE_COMMAND_ID} /user/AgentsWorkspaces/web.code-workspace`], stillAdding: false },
			sections: { before: 'hidden', adding, after: created, calls: ['create web: /work/shop/web', 'select web'], stillAdding: false },
			// The keyboard, which was on the folders offered, goes to the chat's input
			cancelled: { before: 'hidden', adding, after: 'hidden', calls: ['focus input'], stillAdding: false },
		});
	});

	test('a typed path adds its folder, and a repository is cloned next to the workspace\'s folders without asking where; what is no folder, or is there already, says so', async () => {
		const { calls, when, folders, message, type } = createBar(shop);
		type('docs');
		await when(() => message() !== '');
		// The example path is shown as the label service shows the user's home, which differs between platforms
		const relative = message().replace(/such as .*, or/, 'such as <path>, or');
		type('/work/shop/missing');
		await when(() => message().includes('missing'));
		const missing = message();
		// As a shell completes a folder's path, and as it is copied in quotes
		type('"~/code/tools/"');
		await when(() => folders().length === 3);
		const home = folders();
		// A folder of the repository's name that is there already may be another repository: nothing is cloned over it
		type('octo/docs');
		await when(() => message().includes('docs is already in'));
		const exists = message().replace(/in .*\. Add/, 'in <path>. Add');
		type('octo/tools');
		await when(() => folders().length === 4);

		assert.deepStrictEqual({ relative, missing, home, exists, cloned: folders(), calls }, {
			relative: 'Enter the full path of a folder, such as <path>, or a repository\'s URL.',
			missing: '/work/shop/missing is not a folder on this computer.',
			home: ['web', 'api', 'tools'],
			exists: 'docs is already in <path>. Add it by its path, or from the suggested folders.',
			cloned: ['web', 'api', 'tools', 'tools'],
			calls: [
				'update Shop.code-workspace: /work/shop/web, /work/shop/api, /home/me/code/tools',
				'git.clone https://github.com/octo/tools.git /work/shop {"postCloneAction":"none","returnRepositoryPath":true}',
				'update Shop.code-workspace: /work/shop/web, /work/shop/api, /home/me/code/tools, /work/shop/tools',
			],
		});
	});

	test('a repository that is cloned is added to the workspace it was asked for, also once the chat is in another', async () => {
		const other: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/Other.code-workspace'), name: 'Other', folders: [tools], owned: true };
		const cloning = new DeferredPromise<void>();
		const { calls, context, workspaces, when, folders, message, type } = createBar(shop, { whenCloned: cloning.p });
		workspaces.managedWorkspaces.set([shop, other], undefined);
		type('octo/tools');
		await when(() => message().startsWith('Cloning tools'));
		// The user goes to another workspace's chat meanwhile
		context.workspaceUri.set(other.uri, undefined);
		await when(() => folders().join() === 'tools');
		const updated = Event.toPromise(workspaces.onDidUpdate.event);
		cloning.complete();
		await updated;

		assert.deepStrictEqual(calls.filter(call => call.startsWith('update')), ['update Shop.code-workspace: /work/shop/web, /work/shop/api, /work/shop/tools']);
	});
});

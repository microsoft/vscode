/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Dimension } from '../../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { basename, extUri, extUriIgnorePathCase } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { CommandsRegistry, ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IDialogService, IFileDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { IListService, ListService } from '../../../../../../platform/list/browser/listService.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../../platform/quickinput/common/quickInput.js';
import { constObservable } from '../../../../../../base/common/observable.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { EditorInputCapabilities } from '../../../../../common/editor.js';
import { IActiveSessionWorkspaceService } from '../../../common/activeSessionWorkspace.js';
import { ISessionsManagementService } from '../../../common/sessionsManagement.js';
import { isIMenuItem, MenuRegistry } from '../../../../../../platform/actions/common/actions.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ChatContextKeys } from '../../../../chat/common/actions/chatContextKeys.js';
import { SessionWorkspacesEnabledContext } from '../../../common/contextkeys.js';
import { IsSessionsWindowContext, WorkbenchModeContext } from '../../../../../common/contextkeys.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { ISession, ISessionWorkspace, SessionStatus } from '../../../../../services/sessions/common/session.js';
import { IRecentWorkspace, ISessionsRecentWorkspacesService } from '../../../browser/sessionsRecentWorkspacesService.js';
import { IOpenNewSessionOptions, ISessionsService } from '../../../browser/sessionsService.js';
import { Menus } from '../../../browser/menus.js';
import { IHostService } from '../../../../../services/host/browser/host.js';
import { IOpenEmptyWindowOptions, IOpenWindowOptions, isFolderToOpen, isWorkspaceToOpen, IWindowOpenable } from '../../../../../../platform/window/common/window.js';
import { SessionSectionToolbarMenuId, SessionSectionTypeContext, SessionSectionWorkspaceIsLocalContext, SessionSectionWorkspaceKindContext } from '../../../browser/views/sessionsListCommon.js';
import { GROUPS_SECTION_ID, WORKSPACES_SECTION_ID } from '../../../browser/views/sessionsListHelpers.js';
import { ISessionGroup, ISessionGroupsService } from '../../../browser/sessionGroupsService.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService, ISessionWorkspaceUpdate, SessionWorkspaceError } from '../../../common/sessionWorkspaces.js';
import { SessionWorkspaceDraftModel } from '../../../browser/workspaceEditor/sessionWorkspaceDraft.js';
import { SessionWorkspaceEditorWidget } from '../../../browser/workspaceEditor/sessionWorkspaceEditor.js';
import '../../../browser/workspaceEditor/sessionWorkspaceEditor.contribution.js';
import { NEW_SESSION_GROUP_COMMAND_ID, NEW_SESSION_WORKSPACE_COMMAND_ID, OPEN_SESSION_WORKSPACE_IN_EDITOR_COMMAND_ID, REMOVE_SESSION_WORKSPACE_COMMAND_ID, SessionWorkspaceEditorAvailableContext } from '../../../browser/workspaceEditor/sessionWorkspaceEditorCommands.js';
import { TestActiveSessionWorkspaceService } from '../testSessionWorkspacesService.js';
import { SessionWorkspaceEditorInput, SessionWorkspaceEditorTarget } from '../../../browser/workspaceEditor/sessionWorkspaceEditorInput.js';
import { getSessionWorkspaceFolderNotes } from '../../../browser/workspaceEditor/sessionWorkspaceFolderNotes.js';
import { isWindows } from '../../../../../../base/common/platform.js';

suite('SessionWorkspaceEditor', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	/** A path label with `/` separators, which the label service shows with `\` on Windows. */
	const posixLabel = (label: string | null | undefined) => label?.replace(/\\/g, '/');
	/** The label service shows a path in the user's home with `~`, except on Windows. */
	const home = isWindows ? '' : '~';
	const vscode = URI.file('/work/vscode');
	const docs = URI.file('/work/vscode-docs');
	const agents: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/Agents.code-workspace'), name: 'Agents', folders: [vscode, docs], owned: true, color: 'terminal.ansiGreen' };
	const isEqual = (a: URI, b: URI) => a.toString() === b.toString();

	function createWidget(target: SessionWorkspaceEditorTarget, pickedFolders: URI[] = [], whenCreated?: Promise<void>, updateError?: Error, suggestedFolders: URI[] = []) {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IListService, disposables.add(new ListService()));
		instantiationService.stub(IHoverService, upcastPartial<IHoverService>({ setupDelayedHover: () => Disposable.None }));
		instantiationService.stub(IFileDialogService, upcastPartial<IFileDialogService>({ showOpenDialog: async () => pickedFolders }));
		// Folders worked in recently, which the editor offers to add
		instantiationService.stub(ISessionsRecentWorkspacesService, upcastPartial<ISessionsRecentWorkspacesService>({ getRecentWorkspaces: () => suggestedFolders.map(folder => upcastPartial<IRecentWorkspace>({ workspace: upcastPartial<ISessionWorkspace>({ uri: folder, label: basename(folder), folders: [] }) })) }));
		instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({ getSessions: () => [] }));
		const calls: string[] = [];
		const errors: string[] = [];
		instantiationService.stub(INotificationService, upcastPartial<INotificationService>({ error: message => { errors.push(String(message)); } }));
		instantiationService.stub(ILogService, new NullLogService());
		let current: IRecentSessionWorkspace | undefined = target.kind === 'edit' ? target.workspace : undefined;
		const describe = (update: ISessionWorkspaceUpdate) => JSON.stringify({ ...update, folders: update.folders?.map(folder => folder.path) });
		instantiationService.stub(ISessionGroupsService, upcastPartial<ISessionGroupsService>({
			createGroup: name => { calls.push(`createGroup ${name}`); return { id: 'created', name, createdAt: 1 }; },
			getGroup: () => undefined,
			renameGroup: (id, name) => { calls.push(`renameGroup ${id} ${name}`); },
			setGroupIcon: (id, icon) => { calls.push(`setGroupIcon ${id} ${icon}`); },
			setGroupColor: (id, color) => { calls.push(`setGroupColor ${id} ${color}`); },
		}));
		instantiationService.stub(ISessionWorkspacesService, upcastPartial<ISessionWorkspacesService>({
			createWorkspace: async (name, folders, appearance, description) => {
				calls.push(`create ${describe({ name, folders, ...appearance, description })}`);
				await whenCreated;
				return current = { uri: URI.file(`/user/AgentsWorkspaces/${name}.code-workspace`), name, folders, owned: true, ...appearance, ...(description ? { description } : {}) };
			},
			updateWorkspace: async (uri, update) => {
				calls.push(`update ${uri.path} ${describe(update)}`);
				if (updateError) {
					throw updateError;
				}
				return current = { ...current!, name: update.name ?? current!.name, folders: update.folders ?? current!.folders, color: update.color === undefined ? current!.color : update.color ?? undefined };
			},
		}));
		const container = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		disposables.add(toDisposable(() => container.remove()));
		const widget = disposables.add(instantiationService.createInstance(SessionWorkspaceEditorWidget, container, target));
		widget.layout(new Dimension(640, 600));
		const names: string[] = [target.kind === 'edit' ? target.workspace.name : target.kind === 'group' ? target.group.name : ''];
		disposables.add(widget.onDidChangeName(name => names.push(name)));
		const state = () => ({
			title: names.at(-1) || 'New Workspace',
			folders: Array.from(container.querySelectorAll('.monaco-list-row'), row => `${posixLabel(row.querySelector('.session-workspace-editor-path-label')?.textContent)}${(row.querySelector('.session-workspace-editor-default-tag') as HTMLElement).hidden ? '' : ' (default)'}`),
			message: container.querySelector('.session-workspace-editor-message')?.textContent,
		});
		const typeName = (value: string) => {
			const input = container.querySelector<HTMLInputElement>('.monaco-inputbox input')!;
			input.value = value;
			input.dispatchEvent(new Event('input'));
		};
		const button = (label: string) => Array.from(container.querySelectorAll<HTMLElement>('.monaco-button')).find(candidate => candidate.textContent === label)!;
		return { container, widget, calls, errors, state, typeName, button };
	}

	test('the draft names a new workspace after its default folder until the user names it, and diffs what changed', () => {
		const draft = new SessionWorkspaceDraftModel({ name: '', folders: [] }, false, isEqual);
		const empty = { name: draft.name, valid: draft.isValid };
		draft.addFolders([vscode, docs, vscode]);
		const withFolders = { name: draft.name, folders: draft.folders.map(folder => folder.path), valid: draft.isValid };
		draft.setDefaultFolder(docs);
		const renamedDefault = draft.name;
		draft.setName('Agents');
		draft.removeFolder(docs);
		const applied = { name: 'Agents', folders: [vscode, docs], icon: 'rocket', color: 'terminal.ansiRed' };

		assert.deepStrictEqual({
			empty, withFolders, renamedDefault, named: { name: draft.name, folders: draft.folders.map(folder => folder.path) },
			update: draft.getUpdate(applied),
			unchanged: new SessionWorkspaceDraftModel(applied, true, isEqual).getUpdate(applied),
		}, {
			empty: { name: '', valid: false },
			withFolders: { name: 'vscode', folders: ['/work/vscode', '/work/vscode-docs'], valid: true },
			renamedDefault: 'vscode-docs',
			named: { name: 'Agents', folders: ['/work/vscode'] },
			// Cleared appearance is null, unchanged fields undefined
			update: { name: undefined, folders: [vscode], icon: null, color: null },
			unchanged: undefined,
		});
	});

	test('the editor offers the folders worked in recently that the workspace does not have, each added with one click, also from the Name field, and Clone Repository', () => {
		const docs = URI.file('/work/vscode-docs');
		const { container, state } = createWidget({ kind: 'new' }, [], undefined, undefined, [vscode, docs]);
		const suggestions = () => Array.from(container.querySelectorAll<HTMLElement>('.session-workspace-editor-suggestion'), suggestion => `${suggestion.textContent}: ${posixLabel(suggestion.getAttribute('aria-label'))}`);
		const offered = suggestions();
		// The Name field, where the editor opens, shows what the workspace still needs as it loses focus, as to a
		// suggestion that is pressed, which stays to take the click
		const first = container.querySelector<HTMLElement>('.session-workspace-editor-suggestion')!;
		container.querySelector<HTMLInputElement>('.monaco-inputbox input')!.dispatchEvent(new Event('blur'));
		first.click();

		assert.deepStrictEqual({ offered, remaining: suggestions(), ...state(), focused: mainWindow.document.activeElement?.textContent }, {
			offered: ['vscode: Add Folder vscode, ~/work/vscode', 'vscode-docs: Add Folder vscode-docs, ~/work/vscode-docs'],
			remaining: ['vscode-docs: Add Folder vscode-docs, ~/work/vscode-docs'],
			title: 'vscode',
			folders: ['~/work/vscode'],
			message: '',
			// The next suggestion takes the focus of the one that is gone
			focused: 'vscode-docs',
		});
	});

	test('the description is created with a new workspace and saved as it is edited; a group and a folder that is a workspace itself have none', async () => {
		const describeField = (target: SessionWorkspaceEditorTarget) => {
			const { container } = createWidget(target);
			const field = container.querySelector<HTMLTextAreaElement>('textarea');
			return { hidden: !!field?.closest<HTMLElement>('.session-workspace-editor-row')?.hidden, maxLength: field?.maxLength, help: container.querySelector(`#${field?.getAttribute('aria-describedby')}`)?.textContent };
		};
		const type = (container: HTMLElement, value: string) => {
			const field = container.querySelector<HTMLTextAreaElement>('textarea')!;
			field.value = value;
			field.dispatchEvent(new Event('input'));
			field.dispatchEvent(new Event('blur'));
		};
		const created = createWidget({ kind: 'new' }, [vscode]);
		created.button('Add Folder...').click();
		await created.widget.flush();
		type(created.container, ' backend owns the API. ');
		created.button('Create').click();
		await created.widget.flush();
		const edited = createWidget({ kind: 'edit', workspace: { ...agents, description: 'old' } });
		const shown = edited.container.querySelector<HTMLTextAreaElement>('textarea')!.value;
		type(edited.container, '');
		await edited.widget.flush();

		assert.deepStrictEqual({
			new: describeField({ kind: 'new' }),
			existing: describeField({ kind: 'edit', workspace: agents }).help,
			group: describeField({ kind: 'newGroup' }).hidden,
			folder: describeField({ kind: 'edit', workspace: { uri: vscode, name: 'vscode', folders: [vscode], owned: true } }).hidden,
			created: created.calls,
			shown,
			edited: edited.calls,
		}, {
			new: { hidden: false, maxLength: 1000, help: 'Tell the agent how these folders relate, for example which one owns the API and which ones call it.' },
			existing: 'Tell the agent how these folders relate, for example which one owns the API and which ones call it. Sessions that have started keep the description they started with.',
			group: true,
			folder: true,
			created: ['create {"name":"vscode","folders":["/work/vscode"],"description":"backend owns the API."}'],
			shown: 'old',
			edited: [`update ${agents.uri.path} {"description":null}`],
		});
	});

	test('notes under the folders say which are of one repository, which is inside another, and which is in no Git repository, and nothing about one that is not known', () => {
		const [payments, shared, docs, notes, remote] = ['/mono/packages/payments', '/mono/packages/shared', '/mono/packages/payments/docs', '/notes', '/remote'].map(path => URI.file(path));
		const repositories = new Map<string, string | undefined | null>([[payments.path, 'mono'], [shared.path, 'mono'], [docs.path, 'mono'], [notes.path, undefined], [remote.path, null]]);
		const repositoryOf = (folder: URI) => repositories.get(folder.path);

		assert.deepStrictEqual({
			all: getSessionWorkspaceFolderNotes([payments, shared, docs, notes, remote], repositoryOf, extUri),
			separateRepositories: getSessionWorkspaceFolderNotes([payments, remote], repositoryOf, extUri),
		}, {
			all: [
				'These folders are in the same repository: payments, shared, docs.',
				'docs is already inside payments.',
				'notes is not in a Git repository: changes to it are made in place, as it cannot have a worktree.',
			],
			separateRepositories: [],
		});
	});

	test('a new workspace is created only on Create, and shows what it needs once the user tried', async () => {
		const { container, widget, calls, state, typeName, button } = createWidget({ kind: 'new' }, [vscode]);
		let closes = 0;
		disposables.add(widget.onDidRequestClose(() => closes++));
		const view = () => ({ ...state(), create: button('Create').classList.contains('disabled') ? 'disabled' : 'enabled', reason: container.querySelector('.session-workspace-editor-create-reason')?.textContent });

		const initial = view();
		button('Create').dispatchEvent(new Event('focus'));
		const tried = view();
		button('Add Folder...').click();
		await widget.flush();
		typeName('Agents');
		await widget.flush();
		const callsBeforeCreate = [...calls];
		button('Create').click();
		await widget.flush();

		assert.deepStrictEqual({ initial, tried, callsBeforeCreate, calls, closes }, {
			initial: { title: 'New Workspace', folders: [], message: '', create: 'disabled', reason: 'A workspace needs a name. Add a folder: a workspace needs at least one.' },
			tried: { title: 'New Workspace', folders: [], message: 'Add a folder: a workspace needs at least one.', create: 'disabled', reason: 'A workspace needs a name. Add a folder: a workspace needs at least one.' },
			callsBeforeCreate: [],
			calls: ['create {"name":"Agents","folders":["/work/vscode"]}'],
			closes: 1,
		});
	});

	test('an existing workspace applies each change as the user makes it, a custom color once picked, and keeps its last folder', async () => {
		const { container, widget, calls, state } = createWidget({ kind: 'edit', workspace: agents });
		const initial = state();
		const action = (label: string) => Array.from(container.querySelectorAll<HTMLElement>('.session-workspace-editor-folder-actions .action-label')).find(candidate => candidate.textContent === label || candidate.getAttribute('aria-label') === label)!;

		action('Set as Default').click();
		await widget.flush();
		const defaultSet = state();
		Array.from(container.querySelectorAll<HTMLElement>('.session-workspace-editor-swatch')).find(swatch => swatch.getAttribute('aria-label') === 'Blue')!.click();
		await widget.flush();
		// Moving through the system's color panel previews; picking applies once
		const colorInput = container.querySelector<HTMLInputElement>('.session-workspace-editor-color-input')!;
		for (const [value, type] of [['#ff0000', 'input'], ['#ff8800', 'input'], ['#ff8800', 'change']]) {
			colorInput.value = value;
			colorInput.dispatchEvent(new Event(type));
		}
		await widget.flush();
		action('Remove Folder').click();
		await widget.flush();
		const lastRemove = Array.from(container.querySelectorAll<HTMLElement>('.session-workspace-editor-folder-actions .action-label')).at(-1)!;
		const lastFolder = { ...state(), remove: `${lastRemove.getAttribute('aria-label')}${lastRemove.classList.contains('disabled') ? ' (disabled)' : ''}` };
		lastRemove.click();
		await widget.flush();

		assert.deepStrictEqual({ initial, defaultSet, lastFolder, footer: !!container.querySelector('.session-workspace-editor-footer'), calls }, {
			initial: { title: 'Agents', folders: [`${home}/work/vscode (default)`, `${home}/work/vscode-docs`], message: '' },
			defaultSet: { title: 'Agents', folders: [`${home}/work/vscode-docs (default)`, `${home}/work/vscode`], message: '' },
			lastFolder: { title: 'Agents', folders: [`${home}/work/vscode`], message: '', remove: 'Remove Folder (a workspace needs at least one folder) (disabled)' },
			footer: false,
			calls: [
				'update /user/AgentsWorkspaces/Agents.code-workspace {"folders":["/work/vscode-docs","/work/vscode"]}',
				'update /user/AgentsWorkspaces/Agents.code-workspace {"color":"terminal.ansiBlue"}',
				'update /user/AgentsWorkspaces/Agents.code-workspace {"color":"#ff8800"}',
				'update /user/AgentsWorkspaces/Agents.code-workspace {"folders":["/work/vscode"]}',
			],
		});
	});

	test('a new workspace\'s name follows its default folder until the user names it, and a previewed custom color is saved only once picked, and a preset picked meanwhile ends the preview', async () => {
		const created = createWidget({ kind: 'new' }, [vscode, docs]);
		created.button('Add Folder...').click();
		await created.widget.flush();
		const action = (container: HTMLElement, label: string) => Array.from(container.querySelectorAll<HTMLElement>('.session-workspace-editor-folder-actions .action-label')).find(candidate => candidate.textContent === label)!;
		action(created.container, 'Set as Default').click();
		await created.widget.flush();
		const nameInput = created.container.querySelector<HTMLInputElement>('.monaco-inputbox input')!;
		const named = { title: created.state().title, name: nameInput.value };
		created.button('Create').click();
		await created.widget.flush();

		// A change saved while the system's color panel previews a color keeps the workspace's color
		const edited = createWidget({ kind: 'edit', workspace: agents });
		const colorInput = edited.container.querySelector<HTMLInputElement>('.session-workspace-editor-color-input')!;
		colorInput.value = '#ff0000';
		colorInput.dispatchEvent(new Event('input'));
		action(edited.container, 'Set as Default').click();
		await edited.widget.flush();
		colorInput.dispatchEvent(new Event('change'));
		await edited.widget.flush();

		// A preset picked while the panel previews a color, which the user never picked, ends the preview
		const preset = createWidget({ kind: 'edit', workspace: agents });
		const presetInput = preset.container.querySelector<HTMLInputElement>('.session-workspace-editor-color-input')!;
		presetInput.value = '#00ff00';
		presetInput.dispatchEvent(new Event('input'));
		Array.from(preset.container.querySelectorAll<HTMLElement>('.session-workspace-editor-swatch')).find(swatch => swatch.getAttribute('aria-label') === 'Blue')!.click();
		await preset.widget.flush();
		const presetShown = {
			checked: preset.container.querySelector('.session-workspace-editor-swatch[aria-checked="true"]')?.getAttribute('aria-label'),
			custom: preset.container.querySelector<HTMLElement>('.session-workspace-editor-swatch.custom')?.hidden ? 'hidden' : 'shown',
		};

		assert.deepStrictEqual({ named, created: created.calls, edited: edited.calls, preset: preset.calls, presetShown }, {
			named: { title: 'vscode-docs', name: 'vscode-docs' },
			created: ['create {"name":"vscode-docs","folders":["/work/vscode-docs","/work/vscode"]}'],
			edited: [
				'update /user/AgentsWorkspaces/Agents.code-workspace {"folders":["/work/vscode-docs","/work/vscode"]}',
				'update /user/AgentsWorkspaces/Agents.code-workspace {"color":"#ff0000"}',
			],
			preset: ['update /user/AgentsWorkspaces/Agents.code-workspace {"color":"terminal.ansiBlue"}'],
			presetShown: { checked: 'Blue', custom: 'hidden' },
		});
	});

	test('while Create runs, Cancel is disabled and Create shows its progress; the editor closes once created, and stays open when creating fails', async () => {
		const run = async (succeed: boolean) => {
			const created = new DeferredPromise<void>();
			const { container, widget, calls, typeName, button } = createWidget({ kind: 'new' }, [vscode], created.p);
			let closes = 0;
			disposables.add(widget.onDidRequestClose(() => closes++));
			button('Add Folder...').click();
			await widget.flush();
			typeName('Agents');
			button('Create').click();
			await timeout(0);
			// Sorted, as Windows puts Create first
			const buttons = () => Array.from(container.querySelectorAll<HTMLElement>('.session-workspace-editor-footer .monaco-button'), candidate => `${candidate.textContent}${candidate.classList.contains('disabled') ? ' (disabled)' : ''}`).sort();
			const pending = buttons();
			button('Cancel').click();
			const closesWhilePending = closes;
			if (succeed) {
				created.complete();
			} else {
				created.error(new Error('disk full'));
			}
			await widget.flush();
			await timeout(0);
			return { pending, closesWhilePending, closes, after: buttons(), calls };
		};

		assert.deepStrictEqual({ success: await run(true), failure: await run(false) }, {
			// Created: the editor closes, its buttons stay disabled
			success: { pending: ['Cancel (disabled)', 'Creating... (disabled)'], closesWhilePending: 0, closes: 1, after: ['Cancel (disabled)', 'Create (disabled)'], calls: ['create {"name":"Agents","folders":["/work/vscode"]}'] },
			failure: { pending: ['Cancel (disabled)', 'Creating... (disabled)'], closesWhilePending: 0, closes: 0, after: ['Cancel', 'Create'], calls: ['create {"name":"Agents","folders":["/work/vscode"]}'] },
		});
	});

	test('a failed save shows the workspaces service\'s refusal as it is, any other error as a generic message, and nothing once the workspace was removed meanwhile', async () => {
		const save = async (error: Error) => {
			const { container, widget, errors } = createWidget({ kind: 'edit', workspace: agents }, [], undefined, error);
			Array.from(container.querySelectorAll<HTMLElement>('.session-workspace-editor-swatch')).find(swatch => swatch.getAttribute('aria-label') === 'Blue')!.click();
			await widget.flush();
			return errors;
		};

		assert.deepStrictEqual({
			refused: await save(new SessionWorkspaceError('The folders of the workspace file \'Agents.code-workspace\' were not changed.', 'foldersUnknown')),
			other: await save(new Error('EACCES: /user/AgentsWorkspaces/Agents.code-workspace')),
			// The workspace was removed while the change waited its turn
			cancelled: await save(new CancellationError()),
		}, {
			refused: ['The folders of the workspace file \'Agents.code-workspace\' were not changed.'],
			other: ['Could not save the workspace \'Agents\'. See the log for details.'],
			cancelled: [],
		});
	});

	test('a custom group edits its name and color, applied to the group as the user makes them, and has no folders', async () => {
		const release: ISessionGroup = { id: 'release', name: 'Release', createdAt: 1, color: 'terminal.ansiMagenta' };
		const { container, widget, calls, typeName } = createWidget({ kind: 'group', group: release });
		typeName('Release work');
		await widget.flush();
		Array.from(container.querySelectorAll<HTMLElement>('.session-workspace-editor-swatch')).find(swatch => swatch.getAttribute('aria-label') === 'Default')!.click();
		await widget.flush();
		typeName('');
		await widget.flush();

		assert.deepStrictEqual({
			foldersHidden: container.querySelectorAll<HTMLElement>('.session-workspace-editor-row')[3].hidden,
			footer: !!container.querySelector('.session-workspace-editor-footer'),
			calls,
		}, {
			foldersHidden: true,
			footer: false,
			// Nothing applies while the group has no name
			calls: ['renameGroup release Release work', 'setGroupColor release undefined'],
		});
	});

	test('a new group is created only on Create, with its name and color, and has no folders', async () => {
		const { container, widget, calls, typeName, button } = createWidget({ kind: 'newGroup' });
		let closes = 0;
		disposables.add(widget.onDidRequestClose(() => closes++));
		const created: string[] = [];
		disposables.add(widget.onDidCreateGroup(group => created.push(group.id)));
		const disabledWithoutName = button('Create').classList.contains('disabled');
		typeName('Release');
		Array.from(container.querySelectorAll<HTMLElement>('.session-workspace-editor-swatch')).find(swatch => swatch.getAttribute('aria-label') === 'Blue')!.click();
		await widget.flush();
		const beforeCreate = [...calls];
		button('Create').click();
		await widget.flush();
		typeName('Release work');
		await widget.flush();

		assert.deepStrictEqual({
			foldersHidden: container.querySelectorAll<HTMLElement>('.session-workspace-editor-row')[3].hidden,
			disabledWithoutName, beforeCreate, closes, created, calls,
		}, {
			foldersHidden: true,
			disabledWithoutName: true,
			beforeCreate: [],
			closes: 1,
			created: ['created'],
			calls: ['createGroup Release', 'setGroupColor created terminal.ansiBlue', 'renameGroup created Release work'],
		});
	});

	test('the input is a modal fitted to its content, titled by the name, and matches its workspace across renames', () => {
		const renamed: IRecentSessionWorkspace = { ...agents, uri: URI.file('/user/AgentsWorkspaces/Agents 2.code-workspace'), name: 'Agents 2', previousUris: [agents.uri] };
		const input = disposables.add(new SessionWorkspaceEditorInput({ kind: 'new' }, extUriIgnorePathCase));
		const newName = input.getName();
		input.didApply(agents);
		const edit = disposables.add(new SessionWorkspaceEditorInput({ kind: 'edit', workspace: renamed }, extUriIgnorePathCase));
		const other = disposables.add(new SessionWorkspaceEditorInput({ kind: 'edit', workspace: { ...agents, uri: URI.file('/user/other.code-workspace'), previousUris: undefined } }, extUriIgnorePathCase));
		const fresh = disposables.add(new SessionWorkspaceEditorInput({ kind: 'new' }, extUriIgnorePathCase));

		assert.deepStrictEqual({
			newName, name: input.getName(), modal: !!(input.capabilities & EditorInputCapabilities.RequiresModal), options: input.getModalEditorOptions(),
			matchesRenamed: edit.matches(input), matchesOther: other.matches(input),
			// Workspace files compare as the workspaces service compares them, here without case
			matchesOtherCase: disposables.add(new SessionWorkspaceEditorInput({ kind: 'edit', workspace: { ...agents, uri: URI.file('/USER/AgentsWorkspaces/Agents.code-workspace') } }, extUriIgnorePathCase)).matches(input), newMatchesNew: fresh.matches(disposables.add(new SessionWorkspaceEditorInput({ kind: 'new' }, extUriIgnorePathCase))),
		}, {
			newName: 'New Workspace', name: 'Agents', modal: true,
			options: { alwaysModal: true, canMoveToEditorArea: false, canMaximize: false, compactHeader: true, fitToContent: true },
			matchesRenamed: true, matchesOther: false, matchesOtherCase: true, newMatchesNew: false,
		});
	});

	test('Remove Workspace removes it as chosen, then moves its sessions to their folders; failures show no raw error', async () => {
		const run = async (choice: boolean | undefined, { removeError, detachError, pendingRename, renameWhileAsked }: { removeError?: Error; detachError?: Error; pendingRename?: boolean; renameWhileAsked?: boolean } = {}) => {
			const instantiationService = workbenchInstantiationService(undefined, disposables);
			const calls: string[] = [];
			let current: IRecentSessionWorkspace = { ...agents, previousUris: [URI.file('/user/AgentsWorkspaces/Old.code-workspace')] };
			// An open editor whose rename is still being saved, which moves the workspace to another file
			const input = new SessionWorkspaceEditorInput({ kind: 'edit', workspace: current }, extUriIgnorePathCase);
			const rename = new DeferredPromise<void>();
			if (pendingRename) {
				input.trackApply(rename.p.then(() => {
					calls.push('renamed');
					current = { ...current, uri: URI.file('/user/AgentsWorkspaces/Agents 2.code-workspace'), name: 'Agents 2', previousUris: [agents.uri, ...current.previousUris!] };
				}));
			}
			instantiationService.stub(ISessionWorkspacesService, upcastPartial<ISessionWorkspacesService>({
				getWorkspace: () => current,
				removeWorkspace: async (uri, options) => {
					calls.push(`remove ${uri.path} deleteFile=${options?.deleteFile}`);
					if (removeError) {
						throw removeError;
					}
				},
			}));
			instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({
				detachSessionsFromWorkspace: async files => {
					calls.push(`detach ${files.map(file => file.path).join(', ')}`);
					if (detachError) {
						throw detachError;
					}
				},
			}));
			instantiationService.stub(IDialogService, upcastPartial<IDialogService>({
				prompt: async () => {
					if (renameWhileAsked) {
						// The open editor saves a rename while the user is asked, and has another save still to make
						current = { ...current, uri: URI.file('/user/AgentsWorkspaces/Agents 2.code-workspace'), name: 'Agents 2', previousUris: [agents.uri, ...current.previousUris!] };
						input.didApply(current);
						calls.push('renamed while asked');
						input.trackApply(rename.p.then(() => calls.push('saved')));
					}
					return { result: choice } as never;
				},
			}));
			instantiationService.stub(INotificationService, upcastPartial<INotificationService>({ error: message => { calls.push(`error ${message}`); } }));
			instantiationService.stub(ILogService, new NullLogService());
			instantiationService.stub(IEditorService, upcastPartial<IEditorService>({
				getEditors: () => pendingRename || renameWhileAsked ? [{ editor: input, groupId: 0 }] : [],
				closeEditors: async editors => {
					calls.push(`close ${editors.length}`);
					input.dispose();
					// The rename finishes after the editor closed
					setTimeout(() => rename.complete(), 0);
				},
			}));
			await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(REMOVE_SESSION_WORKSPACE_COMMAND_ID)!.handler(accessor, agents.uri));
			if (!input.isDisposed()) {
				input.dispose();
			}
			return calls;
		};

		assert.deepStrictEqual({
			keepFile: await run(false),
			deleteFile: await run(true),
			cancelled: await run(undefined),
			refused: await run(true, { removeError: new Error('No trash') }),
			refusedWithReason: await run(true, { removeError: new SessionWorkspaceError('The workspace file cannot be moved to the trash.', 'noTrash') }),
			detachFailed: await run(false, { detachError: new Error('Failed to detach 1 of 1 sessions: vscode-agent-host://secret') }),
			pendingRenameKeepFile: await run(false, { pendingRename: true }),
			pendingRenameDeleteFile: await run(true, { pendingRename: true }),
			renameWhileAsked: await run(true, { renameWhileAsked: true }),
		}, {
			keepFile: ['remove /user/AgentsWorkspaces/Agents.code-workspace deleteFile=false', 'detach /user/AgentsWorkspaces/Agents.code-workspace, /user/AgentsWorkspaces/Old.code-workspace'],
			deleteFile: ['remove /user/AgentsWorkspaces/Agents.code-workspace deleteFile=true', 'detach /user/AgentsWorkspaces/Agents.code-workspace, /user/AgentsWorkspaces/Old.code-workspace'],
			cancelled: [],
			// A refused removal leaves the sessions with their workspace
			refused: ['remove /user/AgentsWorkspaces/Agents.code-workspace deleteFile=true', 'error Could not remove the workspace \'Agents\'. See the log for details.'],
			// The workspaces service's own refusals are shown as they are
			refusedWithReason: ['remove /user/AgentsWorkspaces/Agents.code-workspace deleteFile=true', 'error The workspace file cannot be moved to the trash.'],
			// The open editor closes and finishes saving its rename before the workspace, under its new file, is removed
			pendingRenameKeepFile: ['close 1', 'renamed', 'remove /user/AgentsWorkspaces/Agents 2.code-workspace deleteFile=false', 'detach /user/AgentsWorkspaces/Agents 2.code-workspace, /user/AgentsWorkspaces/Agents.code-workspace, /user/AgentsWorkspaces/Old.code-workspace'],
			pendingRenameDeleteFile: ['close 1', 'renamed', 'remove /user/AgentsWorkspaces/Agents 2.code-workspace deleteFile=true', 'detach /user/AgentsWorkspaces/Agents 2.code-workspace, /user/AgentsWorkspaces/Agents.code-workspace, /user/AgentsWorkspaces/Old.code-workspace'],
			// An editor that renamed the workspace while the user was asked still closes and saves first
			renameWhileAsked: ['renamed while asked', 'close 1', 'saved', 'remove /user/AgentsWorkspaces/Agents 2.code-workspace deleteFile=true', 'detach /user/AgentsWorkspaces/Agents 2.code-workspace, /user/AgentsWorkspaces/Agents.code-workspace, /user/AgentsWorkspaces/Old.code-workspace'],
			detachFailed: ['remove /user/AgentsWorkspaces/Agents.code-workspace deleteFile=false', 'detach /user/AgentsWorkspaces/Agents.code-workspace, /user/AgentsWorkspaces/Old.code-workspace', 'error Removed the workspace \'Agents\', but some of its sessions could not be moved to their folders. See the log for details.'],
		});
	});

	test('Remove offers to delete the workspace file only when there is one, and says when the file is the user\'s own', async () => {
		const prompt = async (workspace: IRecentSessionWorkspace) => {
			const instantiationService = workbenchInstantiationService(undefined, disposables);
			let shown: { buttons: string[] | undefined; detail: string | undefined } | undefined;
			instantiationService.stub(ISessionWorkspacesService, upcastPartial<ISessionWorkspacesService>({ getWorkspace: () => workspace }));
			instantiationService.stub(IDialogService, upcastPartial<IDialogService>({
				prompt: async prompt => {
					shown = { buttons: prompt.buttons?.map(button => button.label), detail: typeof prompt.detail === 'string' ? posixLabel(prompt.detail) : undefined };
					return { result: undefined } as never;
				},
			}));
			await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(REMOVE_SESSION_WORKSPACE_COMMAND_ID)!.handler(accessor, workspace.uri));
			return shown;
		};

		assert.deepStrictEqual({
			owned: await prompt(agents),
			usersFile: await prompt({ ...agents, uri: URI.file('/work/agents.code-workspace'), owned: false }),
			folder: await prompt({ ...agents, uri: vscode, folders: [vscode], owned: false }),
			// A folder of its own, even named like a workspace file, has no file to delete
			folderNamedLikeFile: await prompt({ ...agents, uri: URI.file('/work/x.code-workspace'), folders: [URI.file('/work/x.code-workspace')], owned: true }),
			// A workspace whose file is gone has none to delete
			missingFile: await prompt({ ...agents, missing: true }),
		}, {
			owned: { buttons: ['&&Remove Workspace', '&&Delete Workspace and File'], detail: 'Its sessions are kept and listed by their folders. Delete Workspace and File also moves its workspace file to the trash.' },
			usersFile: { buttons: ['&&Remove Workspace', '&&Delete Workspace and Its File'], detail: `Its sessions are kept and listed by their folders. Delete Workspace and Its File also moves your workspace file ${home}/work/agents.code-workspace to the trash.` },
			folder: { buttons: ['&&Remove Workspace'], detail: 'Its sessions are kept and listed by their folders.' },
			folderNamedLikeFile: { buttons: ['&&Remove Workspace'], detail: 'Its sessions are kept and listed by their folders.' },
			missingFile: { buttons: ['&&Remove Workspace'], detail: 'Its sessions are kept and listed by their folders.' },
		});
	});

	test('a workspace row offers Open in Editor Window only for a workspace on this computer, and Edit and Remove only for one the workspaces service knows', () => {
		const items = (kind: string, local: boolean, mode = 'editor') => {
			const contextKeyService = disposables.add(new ContextKeyService(new TestConfigurationService()));
			contextKeyService.createKey(WorkbenchModeContext.key, mode);
			contextKeyService.createKey(ChatContextKeys.enabled.key, true);
			contextKeyService.createKey(SessionWorkspacesEnabledContext.key, true);
			contextKeyService.createKey(SessionWorkspaceEditorAvailableContext.key, true);
			contextKeyService.createKey(SessionSectionWorkspaceKindContext.key, kind);
			contextKeyService.createKey(SessionSectionWorkspaceIsLocalContext.key, local);
			return MenuRegistry.getMenuItems(Menus.SessionSectionContext)
				.filter(isIMenuItem)
				.filter(item => item.command.id.startsWith('sessionsView.') && item.command.id.includes('Workspace') && contextKeyService.contextMatchesRules(item.when))
				.map(item => item.command.id);
		};

		assert.deepStrictEqual({ local: items('known', true), remote: items('known', false), folder: items('folder', true), remoteFolder: items('folder', false), unknown: items('', false), agentsMode: items('known', true, 'agents'), agentsModeFolder: items('folder', true, 'agents') }, {
			local: ['sessionsView.openWorkspaceInEditorWindow', 'sessionsView.editWorkspace', 'sessionsView.removeWorkspace'],
			remote: ['sessionsView.editWorkspace', 'sessionsView.removeWorkspace'],
			folder: ['sessionsView.openWorkspaceInEditorWindow'],
			remoteFolder: [],
			// The row of sessions without a folder lists no workspace
			unknown: [],
			// An editor window in Agents mode offers Open in New Window instead, as it already is an editor window
			agentsMode: ['sessionsView.editWorkspace', 'sessionsView.removeWorkspace'],
			agentsModeFolder: [],
		});
	});

	test('the sessions header\'s New menu offers New Workspace... apart from the ways to start a session, only while workspaces are on and AI features are enabled', () => {
		const items = (workspaces: boolean, ai: boolean) => {
			const contextKeyService = disposables.add(new ContextKeyService(new TestConfigurationService()));
			contextKeyService.createKey(ChatContextKeys.enabled.key, ai);
			contextKeyService.createKey(SessionWorkspacesEnabledContext.key, workspaces);
			contextKeyService.createKey(SessionWorkspaceEditorAvailableContext.key, true);
			return MenuRegistry.getMenuItems(Menus.SidebarSessionsNew)
				.filter(isIMenuItem)
				.filter(item => item.command.id === NEW_SESSION_WORKSPACE_COMMAND_ID && contextKeyService.contextMatchesRules(item.when))
				.map(item => `${item.group} ${item.command.id}`);
		};

		assert.deepStrictEqual({ on: items(true, true), workspacesOff: items(false, true), aiOff: items(true, false) }, {
			on: [`2_workspace ${NEW_SESSION_WORKSPACE_COMMAND_ID}`],
			workspacesOff: [],
			aiOff: [],
		});
	});

	test('the Groups header offers New Group... inline and in its context menu, as the Workspaces header offers New Workspace...', () => {
		const items = (section: string) => {
			const contextKeyService = disposables.add(new ContextKeyService(new TestConfigurationService()));
			contextKeyService.createKey(ChatContextKeys.enabled.key, true);
			contextKeyService.createKey(SessionWorkspacesEnabledContext.key, true);
			contextKeyService.createKey(SessionWorkspaceEditorAvailableContext.key, true);
			contextKeyService.createKey(SessionSectionTypeContext.key, section);
			return [SessionSectionToolbarMenuId, Menus.SessionSectionContext].flatMap(menu => MenuRegistry.getMenuItems(menu)
				.filter(isIMenuItem)
				.filter(item => (item.command.id === NEW_SESSION_GROUP_COMMAND_ID || item.command.id === NEW_SESSION_WORKSPACE_COMMAND_ID) && contextKeyService.contextMatchesRules(item.when))
				.map(item => `${menu === SessionSectionToolbarMenuId ? 'toolbar' : 'context'} ${item.command.id}`));
		};

		assert.deepStrictEqual({ groups: items(GROUPS_SECTION_ID), workspaces: items(WORKSPACES_SECTION_ID) }, {
			groups: [`toolbar ${NEW_SESSION_GROUP_COMMAND_ID}`, `context ${NEW_SESSION_GROUP_COMMAND_ID}`],
			workspaces: [`toolbar ${NEW_SESSION_WORKSPACE_COMMAND_ID}`, `context ${NEW_SESSION_WORKSPACE_COMMAND_ID}`],
		});
	});

	test('New Workspace... starts adding a workspace in the Agents window, whose new chat offers its folders, and opens the Workspace editor in an editor window', async () => {
		const run = async ({ agentsWindow = true, showsSession = false }: { agentsWindow?: boolean; showsSession?: boolean } = {}) => {
			const instantiationService = workbenchInstantiationService(undefined, disposables);
			const steps: string[] = [];
			const activeSessionWorkspaceService = new TestActiveSessionWorkspaceService();
			instantiationService.stub(IActiveSessionWorkspaceService, activeSessionWorkspaceService);
			const contextKeyService = disposables.add(new ContextKeyService(new TestConfigurationService()));
			contextKeyService.createKey(IsSessionsWindowContext.key, agentsWindow);
			instantiationService.stub(IContextKeyService, contextKeyService);
			// What the window shows: a new chat, which offers the folders, or a session that was sent
			const session = upcastPartial<ISession>({ status: constObservable(showsSession ? SessionStatus.Completed : SessionStatus.Untitled) });
			instantiationService.stub(ISessionsService, upcastPartial<ISessionsService>({
				gridHost: upcastPartial<ISessionsService['gridHost']>({ session: constObservable(session) }),
				openNewSession: (async (options?: IOpenNewSessionOptions) => {
					steps.push(`new session ${JSON.stringify(options)}, adding ${activeSessionWorkspaceService.isAddingWorkspace.get()}`);
					return { session };
				}) as ISessionsService['openNewSession'],
			}));
			instantiationService.stub(IEditorService, upcastPartial<IEditorService>({
				openEditor: async input => {
					const target = (input as SessionWorkspaceEditorInput).target;
					steps.push(`editor of ${target.kind} with ${target.kind === 'new' ? target.folders?.map(folder => folder.path).join(',') : undefined}`);
					(input as SessionWorkspaceEditorInput).didApply(agents);
					(input as SessionWorkspaceEditorInput).dispose();
					return undefined;
				},
			}));
			const created = await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(NEW_SESSION_WORKSPACE_COMMAND_ID)!.handler(accessor, [vscode]));
			return { steps, adding: activeSessionWorkspaceService.isAddingWorkspace.get(), created: (created as IRecentSessionWorkspace | undefined)?.name };
		};

		assert.deepStrictEqual({
			newChat: await run(),
			session: await run({ showsSession: true }),
			editorWindow: await run({ agentsWindow: false }),
		}, {
			// Nothing is created yet: the first folder the user chooses does. The window's new chat is shown first, in place
			// of a session and of what covers it.
			newChat: { steps: ['new session {"cancelRestore":true}, adding false'], adding: true, created: undefined },
			session: { steps: ['new session {"cancelRestore":true}, adding false'], adding: true, created: undefined },
			editorWindow: { steps: ['editor of new with /work/vscode'], adding: false, created: 'Agents' },
		});
	});

	test('Open in Editor Window of a row opens a workspace file as a workspace and a folder as a folder, in a new window, through Open in Editor', async () => {
		const opened: unknown[] = [];
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		// The rows' workspaces are not known to the workspaces service: they open as themselves
		instantiationService.stub(ISessionWorkspacesService, upcastPartial<ISessionWorkspacesService>({ getWorkspace: () => undefined }));
		instantiationService.stub(ICommandService, upcastPartial<ICommandService>({ executeCommand: async <R>(id: string, ...args: unknown[]) => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(id)!.handler(accessor, ...args)) as R }));
		instantiationService.stub(IHostService, upcastPartial<IHostService>({
			openWindow: async (toOpen?: IOpenEmptyWindowOptions | IWindowOpenable[], options?: IOpenWindowOptions) => {
				opened.push({ toOpen: (Array.isArray(toOpen) ? toOpen : []).map(item => isWorkspaceToOpen(item) ? { workspace: item.workspaceUri.toString(true) } : isFolderToOpen(item) ? { folder: item.folderUri.toString(true) } : item), forceNewWindow: options?.forceNewWindow });
			},
		}));
		const open = (uri: URI) => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand('sessionsView.openWorkspaceInEditorWindow')!.handler(accessor, { workspace: { uri, known: false } }));

		await open(URI.file('/Users/me/AgentsWorkspaces/Agents.code-workspace'));
		await open(URI.parse('file:///c:/Users/me/Agents.code-workspace'));
		await open(URI.parse('file://server/share/project'));
		// A remote row has nothing to open on this computer
		await open(URI.parse('vscode-agent-host://host/work/project'));

		assert.deepStrictEqual(opened, [
			{ toOpen: [{ workspace: 'file:///Users/me/AgentsWorkspaces/Agents.code-workspace' }], forceNewWindow: true },
			{ toOpen: [{ workspace: 'file:///c:/Users/me/Agents.code-workspace' }], forceNewWindow: true },
			{ toOpen: [{ folder: 'file://server/share/project' }], forceNewWindow: true },
		]);
	});

	test('Open in Editor opens a new editor window on the workspace file or a standalone folder, and refuses a missing workspace', async () => {
		const open = async (workspace: IRecentSessionWorkspace) => {
			const instantiationService = workbenchInstantiationService(undefined, disposables);
			const opened: (string | { toOpen: string[]; forceNewWindow: boolean | undefined })[] = [];
			instantiationService.stub(ISessionWorkspacesService, upcastPartial<ISessionWorkspacesService>({ getWorkspace: () => workspace }));
			instantiationService.stub(INotificationService, upcastPartial<INotificationService>({ info: message => { opened.push(`info ${message}`); } }));
			instantiationService.stub(IHostService, upcastPartial<IHostService>({
				openWindow: (async (toOpen?: IWindowOpenable[] | IOpenEmptyWindowOptions, options?: IOpenWindowOptions) => {
					const openables = Array.isArray(toOpen) ? toOpen : [];
					opened.push({
						toOpen: openables.map(openable => isWorkspaceToOpen(openable) ? `workspace ${openable.workspaceUri.path}` : isFolderToOpen(openable) ? `folder ${openable.folderUri.path}` : 'other'),
						forceNewWindow: options?.forceNewWindow,
					});
				}) as IHostService['openWindow'],
			}));
			await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(OPEN_SESSION_WORKSPACE_IN_EDITOR_COMMAND_ID)!.handler(accessor, workspace.uri));
			return opened;
		};

		const remoteFolder = URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+host', path: '/work/remote' });
		assert.deepStrictEqual({
			file: await open(agents),
			folder: await open({ ...agents, uri: vscode, folders: [vscode], owned: false }),
			// A standalone folder whose name looks like a workspace file is still a folder
			folderNamedLikeWorkspaceFile: await open({ ...agents, uri: URI.file('/work/x.code-workspace'), folders: [URI.file('/work/x.code-workspace')], owned: false }),
			missingFile: await open({ ...agents, missing: true }),
			// An editor window opens only a workspace on this computer
			remoteFile: await open({ ...agents, uri: URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+host', path: '/ws/remote.code-workspace' }), folders: [remoteFolder] }),
			remoteFolder: await open({ ...agents, uri: remoteFolder, folders: [remoteFolder], owned: false }),
		}, {
			file: [{ toOpen: ['workspace /user/AgentsWorkspaces/Agents.code-workspace'], forceNewWindow: true }],
			folder: [{ toOpen: ['folder /work/vscode'], forceNewWindow: true }],
			folderNamedLikeWorkspaceFile: [{ toOpen: ['folder /work/x.code-workspace'], forceNewWindow: true }],
			missingFile: ['info The workspace file of \'Agents\' is missing. Edit the workspace to repair it, or remove it.'],
			remoteFile: [],
			remoteFolder: [],
		});
	});

	test('Open in Editor offers only workspaces on this computer whose file is not missing', async () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const offered: string[] = [];
		const remoteFolder = URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+host', path: '/work/remote' });
		instantiationService.stub(ISessionWorkspacesService, upcastPartial<ISessionWorkspacesService>({ workspaces: constObservable([agents, { ...agents, uri: URI.file('/work/gone.code-workspace'), name: 'Gone', missing: true }, { ...agents, uri: remoteFolder, folders: [remoteFolder], name: 'Remote', owned: false }]) }));
		instantiationService.stub(IQuickInputService, upcastPartial<IQuickInputService>({
			pick: (async (items: readonly IQuickPickItem[]) => {
				offered.push(...items.map(item => item.label));
				return undefined;
			}) as IQuickInputService['pick'],
		}));
		await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(OPEN_SESSION_WORKSPACE_IN_EDITOR_COMMAND_ID)!.handler(accessor));
		assert.deepStrictEqual(offered, ['Agents']);
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { addDisposableListener, Dimension } from '../../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { extUri, extUriIgnorePathCase } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { CommandsRegistry, ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { ConfirmResult, IDialogService, IFileDialogService, IOpenDialogOptions } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { IAccessibleViewService } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { IDelayedHoverOptions } from '../../../../../../base/browser/ui/hover/hover.js';
import { IListService, ListService } from '../../../../../../platform/list/browser/listService.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IThemeService } from '../../../../../../platform/theme/common/themeService.js';
import { ColorScheme } from '../../../../../../platform/theme/common/theme.js';
import { Color } from '../../../../../../base/common/color.js';
import { TestColorTheme, TestThemeService } from '../../../../../../platform/theme/test/common/testThemeService.js';
import { IQuickInputHideEvent, IQuickInputService, IQuickPickItem, IQuickWidget, QuickInputHideReason } from '../../../../../../platform/quickinput/common/quickInput.js';
import { setARIAContainer } from '../../../../../../base/browser/ui/aria/aria.js';
import { Emitter, Event as BaseEvent } from '../../../../../../base/common/event.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { createEditorPart, workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { EditorInputCapabilities } from '../../../../../common/editor.js';
import { ISessionsManagementService } from '../../../common/sessionsManagement.js';
import { ISessionsNavigationService } from '../../../browser/sessionsNavigationService.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../../platform/actions/common/actions.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { AppearanceCustomizationSettings } from '../../../../../browser/appearanceCustomization/appearanceCustomizationModel.js';
import { ChatContextKeys } from '../../../../chat/common/actions/chatContextKeys.js';
import { SessionWorkspaceEditorColorsVisibleContext, SessionWorkspacesEnabledContext } from '../../../common/contextkeys.js';
import { WorkbenchModeContext } from '../../../../../common/contextkeys.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { Menus } from '../../../browser/menus.js';
import { IHostService } from '../../../../../services/host/browser/host.js';
import { IOpenEmptyWindowOptions, IOpenWindowOptions, isFolderToOpen, isWorkspaceToOpen, IWindowOpenable } from '../../../../../../platform/window/common/window.js';
import { SessionSectionToolbarMenuId, SessionSectionTypeContext, SessionSectionWorkspaceIsLocalContext, SessionSectionWorkspaceKindContext } from '../../../browser/views/sessionsListCommon.js';
import { GROUPS_SECTION_ID, WORKSPACES_SECTION_ID } from '../../../browser/views/sessionsListHelpers.js';
import { ISessionGroup, ISessionGroupsService } from '../../../browser/sessionGroupsService.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService, ISessionWorkspaceUpdate, SessionWorkspaceError } from '../../../../../services/sessions/common/sessionWorkspaces.js';
import { TestSessionWorkspacesService } from '../testSessionWorkspacesService.js';
import { findWorkspaceWithSameFolders, SessionWorkspaceDraftModel } from '../../../browser/workspaceEditor/sessionWorkspaceDraft.js';
import { SessionWorkspaceEditor, SessionWorkspaceEditorWidget } from '../../../browser/workspaceEditor/sessionWorkspaceEditor.js';
import { SessionGroupEditorAccessibilityHelp } from '../../../browser/workspaceEditor/sessionWorkspaceEditorAccessibilityHelp.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../../services/editor/common/editorGroupsService.js';
import { EditorService } from '../../../../../services/editor/browser/editorService.js';
import { CloseAllEditorsAction } from '../../../../../browser/parts/editor/editorActions.js';
import '../../../browser/workspaceEditor/sessionWorkspaceEditor.contribution.js';
import { INewSessionWorkspaceOptions, NEW_SESSION_GROUP_COMMAND_ID, NEW_SESSION_WORKSPACE_COMMAND_ID, OPEN_SESSION_WORKSPACE_IN_EDITOR_COMMAND_ID, REMOVE_SESSION_WORKSPACE_COMMAND_ID, SessionWorkspaceEditorAvailableContext } from '../../../browser/workspaceEditor/sessionWorkspaceEditorCommands.js';
import { SessionWorkspaceEditorInput, SessionWorkspaceEditorTarget } from '../../../browser/workspaceEditor/sessionWorkspaceEditorInput.js';
import { isWindows } from '../../../../../../base/common/platform.js';
import { EditorWindowSessionsContext, ISessionsViewLocator, SessionsView } from '../../../browser/views/sessionsView.js';
import { SessionsList } from '../../../browser/views/sessionsList.js';
import { IViewsService } from '../../../../../services/views/common/viewsService.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryServiceShape } from '../../../../../../platform/telemetry/common/telemetryUtils.js';

/** Records the payloads of the `agents/sessionWorkspaceAction` events logged through it. */
class WorkspaceActionTelemetryService extends NullTelemetryServiceShape {
	readonly actions: unknown[] = [];

	override publicLog2(eventName?: string, data?: unknown): void {
		if (eventName === 'agents/sessionWorkspaceAction') {
			this.actions.push(data);
		}
	}
}

suite('SessionWorkspaceEditor', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	/** A path label with `/` separators, which the label service shows with `\` on Windows. */
	const posixLabel = (label: string | null | undefined) => label?.replace(/\\/g, '/');
	/** The label service shows a path in the user's home with `~`, except on Windows. */
	const home = isWindows ? '' : '~';

	/** Opens the colors as the user does, with the color button in the Name field, unless they are open. */
	function openColors(container: HTMLElement): void {
		const button = container.querySelector<HTMLElement>('.session-workspace-editor-color-button')!;
		if (button.getAttribute('aria-expanded') !== 'true') {
			button.click();
		}
	}

	/** Picks a color as the user does: opens the colors, and clicks one, which closes them. */
	function pickColor(container: HTMLElement, label: string): void {
		openColors(container);
		Array.from(container.querySelectorAll<HTMLElement>('.session-workspace-editor-swatch')).find(swatch => swatch.getAttribute('aria-label') === label)!.click();
	}

	/** The color that the color button in the Name field says the workspace or group has. */
	function shownColor(container: HTMLElement): string | undefined {
		return container.querySelector('.session-workspace-editor-color-button')?.getAttribute('aria-label')?.replace(/^(Workspace|Group) Color: /, '');
	}
	const vscode = URI.file('/work/vscode');
	const docs = URI.file('/work/vscode-docs');
	const agents: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/Agents.code-workspace'), name: 'Agents', folders: [vscode, docs], owned: true, color: 'terminal.ansiGreen' };
	const isEqual = (a: URI, b: URI) => a.toString() === b.toString();

	/** The icon picker's quick widget, shown in the page as the quick input shows it. */
	function createQuickWidget(): IQuickWidget {
		const onDidHide = new Emitter<IQuickInputHideEvent>();
		const host = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		let content: HTMLElement | undefined;
		return upcastPartial<IQuickWidget>({
			set widget(widget: unknown) { content = widget as HTMLElement; },
			onDidHide: onDidHide.event,
			show: () => { host.appendChild(content!); },
			hide: () => onDidHide.fire({ reason: QuickInputHideReason.Other }),
			dispose: () => {
				host.remove();
				onDidHide.dispose();
			},
		});
	}

	/** What screen readers were last told, politely, through a live region of the page. */
	function trackAnnouncements(): () => string {
		const host = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		disposables.add(toDisposable(() => host.remove()));
		setARIAContainer(host);
		return () => Array.from(host.querySelectorAll('.monaco-status'), status => status.textContent).join('');
	}

	/**
	 * @param whenUpdated Holds each update until it resolves, as the workspaces service writes the file: the workspace is
	 * listed as saved after, and the update resolves after that.
	 */
	function createWidget(target: SessionWorkspaceEditorTarget, pickedFolders: URI[] = [], whenCreated?: Promise<void>, updateError?: Error, whenUpdated?: Promise<void>, appearanceEnabled = false) {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		(instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(AppearanceCustomizationSettings.ENABLED, appearanceEnabled);
		instantiationService.stub(IListService, disposables.add(new ListService()));
		// The Appearance choices that a group's editor embeds with the appearance setting
		instantiationService.stub(IAccessibleViewService, upcastPartial<IAccessibleViewService>({ getOpenAriaHint: () => null }));
		// The hovers the editor sets up, by their target, with their group: moving within a group skips the hover delay
		const hovers = new Map<HTMLElement, { readonly options: () => IDelayedHoverOptions; readonly groupId: string | undefined }>();
		instantiationService.stub(IHoverService, upcastPartial<IHoverService>({
			setupDelayedHover: (target, options, lifecycleOptions) => {
				hovers.set(target, { options: typeof options === 'function' ? options : () => options, groupId: lifecycleOptions?.groupId });
				return toDisposable(() => hovers.delete(target));
			},
		}));
		const hover = (target: HTMLElement) => hovers.get(target)?.options().content;
		const hoverGroup = (target: HTMLElement) => hovers.get(target)?.groupId;
		const dialogs: IOpenDialogOptions[] = [];
		// What the editor asked before closing with unsaved changes, and what the user answers
		const saveConfirms: string[] = [];
		let saveConfirmAnswer: Promise<ConfirmResult> = Promise.resolve(ConfirmResult.CANCEL);
		instantiationService.stub(IFileDialogService, upcastPartial<IFileDialogService>({
			showOpenDialog: async options => { dialogs.push(options); return pickedFolders; },
		}));
		instantiationService.stub(IDialogService, upcastPartial<IDialogService>({
			prompt: async prompt => {
				saveConfirms.push(prompt.message);
				return { result: await saveConfirmAnswer } as never;
			},
		}));
		const calls: string[] = [];
		const errors: string[] = [];
		const notices: string[] = [];
		instantiationService.stub(INotificationService, upcastPartial<INotificationService>({ error: message => { errors.push(String(message)); }, info: message => { notices.push(String(message)); } }));
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IThemeService, new TestThemeService(new TestColorTheme({ 'terminal.ansiGreen': '#0dbc79' })));
		instantiationService.stub(IQuickInputService, upcastPartial<IQuickInputService>({ createQuickWidget }));
		const telemetryService = new WorkspaceActionTelemetryService();
		instantiationService.stub(ITelemetryService, telemetryService);
		let failure = updateError;
		let current: IRecentSessionWorkspace | undefined = target.kind === 'edit' ? target.workspace : undefined;
		/** The workspaces listed after the one the editor edits or creates, such as ones created in another window. */
		let others: readonly IRecentSessionWorkspace[] = [];
		const describe = (update: ISessionWorkspaceUpdate) => JSON.stringify({ ...update, folders: update.folders?.map(folder => folder.path) });
		const workspacesService = new TestSessionWorkspacesService(current ? [current] : [], true, {
			createWorkspace: async (name, folders, appearance) => {
				calls.push(`create ${describe({ name, folders, ...appearance })}`);
				await whenCreated;
				return setWorkspace({ uri: URI.file(`/user/AgentsWorkspaces/${name}.code-workspace`), name, folders, owned: true, ...appearance });
			},
			updateWorkspace: async (uri, update) => {
				calls.push(`update ${uri.path} ${describe(update)}`);
				await whenUpdated;
				if (failure) {
					throw failure;
				}
				// Saving writes the workspace's file, also one that was missing
				const { missing: _missing, unreadable: _unreadable, ...saved } = current!;
				return setWorkspace({ ...saved, name: update.name ?? current!.name, folders: update.folders ?? current!.folders, color: update.color === undefined ? current!.color : update.color ?? undefined });
			},
			restoreWorkspaceFile: async uri => {
				calls.push(`restore ${uri.path}`);
				const { missing: _missing, unreadable: _unreadable, ...restored } = current!;
				return setWorkspace(restored);
			},
		});
		const workspaces = workspacesService.managedWorkspaces;
		const setOtherWorkspaces = (list: readonly IRecentSessionWorkspace[]) => {
			const listed = workspaces.get().filter(workspace => !others.includes(workspace));
			others = list;
			workspaces.set([...listed, ...others], undefined);
		};
		/** The workspace as the workspaces service lists it, also after a change to its file made elsewhere. */
		const setWorkspace = (workspace: IRecentSessionWorkspace) => {
			current = workspace;
			workspaces.set([workspace, ...others], undefined);
			return workspace;
		};
		/** Removes the workspace, as another window can, which then neither lists it nor finds it. */
		const removeWorkspace = () => workspaces.set([...others], undefined);
		// The groups as the groups service has them, as the editor saves them
		const groups = new Map<string, ISessionGroup>(target.kind === 'group' ? [[target.group.id, target.group]] : []);
		const updateGroup = (id: string, change: Partial<ISessionGroup>) => {
			const group = groups.get(id);
			if (group) {
				groups.set(id, { ...group, ...change });
			}
		};
		instantiationService.stub(ISessionGroupsService, upcastPartial<ISessionGroupsService>({
			createGroup: (name, sessionIds, parentId) => {
				calls.push(['createGroup', name, ...[...sessionIds ?? []].map(id => `+${id}`), ...parentId ? [`in ${parentId}`] : []].join(' '));
				const group: ISessionGroup = { id: 'created', name, createdAt: 1 };
				groups.set(group.id, group);
				return group;
			},
			getGroup: id => groups.get(id),
			getGroups: () => [...groups.values()],
			renameGroup: (id, name) => { calls.push(`renameGroup ${id} ${name}`); updateGroup(id, { name }); },
			setGroupIcon: (id, icon) => { calls.push(`setGroupIcon ${id} ${icon}`); updateGroup(id, { icon }); },
			setGroupColor: (id, color) => { calls.push(`setGroupColor ${id} ${color}`); updateGroup(id, { color }); },
		}));
		instantiationService.stub(ISessionWorkspacesService, workspacesService);
		instantiationService.stub(ICommandService, upcastPartial<ICommandService>({ executeCommand: async (id: string, ...args: unknown[]) => { calls.push(`command ${id} ${args.map(arg => URI.isUri(arg) ? arg.path : String(arg)).join(' ')}`); return undefined; } }));
		const container = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		disposables.add(toDisposable(() => container.remove()));
		const widget = disposables.add(instantiationService.createInstance(SessionWorkspaceEditorWidget, container, target));
		widget.layout(new Dimension(640, 600));
		const state = () => ({
			folders: Array.from(container.querySelectorAll('.monaco-list-row'), row => `${posixLabel(row.querySelector('.session-workspace-editor-path-label')?.textContent)}${(row.querySelector('.session-workspace-editor-default-tag') as HTMLElement).hidden ? '' : ' (default)'}`),
		});
		const typeName = (value: string) => {
			const input = container.querySelector<HTMLInputElement>('.appearance-editor-name-field input') ?? container.querySelector<HTMLInputElement>('.session-workspace-editor-name-field input')!;
			input.value = value;
			input.dispatchEvent(new Event('input'));
		};
		const button = (label: string) => Array.from(container.querySelectorAll<HTMLElement>('.monaco-button')).find(candidate => candidate.textContent === label && !candidate.closest('[hidden]'))!;
		/** Chooses Add Folder, the action under the folders table. */
		const addFolder = () => container.querySelector<HTMLElement>('.session-workspace-editor-add-folder .action-label')!.click();
		/** Saves what the user changed, as Save does, and waits for it. */
		const save = async () => {
			button('Save').click();
			await widget.flush();
		};
		/** The payloads of the workspace actions logged. */
		const actions = () => telemetryService.actions;
		/** Lets the updates that the workspaces service refuses succeed from now on. */
		const allowUpdates = () => failure = undefined;
		/** Answers the question whether to save the changes before closing, from now on. */
		const answerSaveConfirm = (answer: ConfirmResult | Promise<ConfirmResult>) => saveConfirmAnswer = Promise.resolve(answer);
		return { container, widget, calls, errors, notices, state, typeName, button, addFolder, save, setWorkspace, removeWorkspace, setOtherWorkspaces, removeGroup: (id: string) => groups.delete(id), dialogs, saveConfirms, answerSaveConfirm, instantiationService, hover, hoverGroup, actions, allowUpdates };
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

	test('a new workspace is created only on Create, which is disabled, and says why to screen readers, until the workspace has a name and a folder', async () => {
		const { container, widget, calls, state, typeName, button, addFolder } = createWidget({ kind: 'new' }, [vscode]);
		let closes = 0;
		disposables.add(widget.onDidRequestClose(() => closes++));
		const view = () => ({ ...state(), create: button('Create').classList.contains('disabled') ? 'disabled' : 'enabled', reason: container.querySelector('.session-workspace-editor-submit-reason')?.textContent });

		const initial = view();
		addFolder();
		await widget.flush();
		const withFolder = view();
		typeName('Agents');
		await widget.flush();
		const callsBeforeCreate = [...calls];
		button('Create').click();
		await widget.flush();

		assert.deepStrictEqual({ initial, withFolder, callsBeforeCreate, calls, closes }, {
			initial: { folders: [], create: 'disabled', reason: 'A workspace needs a name. Add a folder: a workspace needs at least one.' },
			// Adding a folder names the workspace after it
			withFolder: { folders: [`${home}/work/vscode (default)`], create: 'enabled', reason: '' },
			callsBeforeCreate: [],
			calls: ['create {"name":"Agents","folders":["/work/vscode"]}'],
			closes: 1,
		});
	});

	test('a new workspace or group that is not complete yet shows no errors, whatever the user does in the editor, and Create stays disabled', async () => {
		const run = async (target: SessionWorkspaceEditorTarget) => {
			const { container, widget, calls, typeName, button } = createWidget(target);
			const input = container.querySelector<HTMLInputElement>('.monaco-inputbox input')!;
			const create = button('Create');
			// What the user sees: Name marked invalid; Create
			const shown = () => [
				...input.getAttribute('aria-invalid') ? ['Name invalid'] : [],
				...create.classList.contains('disabled') ? [] : ['Create enabled'],
			];
			const interactions: [string, () => void][] = [
				['clicking a color, which leaves Name', () => {
					pickColor(container, 'Blue');
					input.dispatchEvent(new Event('blur'));
				}],
				['pointing at Create', () => create.dispatchEvent(new MouseEvent('mouseenter'))],
				['tabbing to Create', () => create.dispatchEvent(new FocusEvent('focus'))],
				['clicking Create', () => create.click()],
				['Enter in Name', () => input.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, bubbles: true, cancelable: true }))],
				['typing a name and clearing it', () => {
					typeName('Release');
					typeName('');
				}],
			];
			const result: Record<string, string[]> = {};
			for (const [what, interact] of interactions) {
				interact();
				result[what] = shown();
			}
			await widget.flush();
			return { ...result, calls };
		};

		const nothing = {
			'clicking a color, which leaves Name': [],
			'pointing at Create': [],
			'tabbing to Create': [],
			'clicking Create': [],
			'Enter in Name': [],
			'typing a name and clearing it': [],
			calls: [],
		};
		assert.deepStrictEqual({ workspace: await run({ kind: 'new' }), group: await run({ kind: 'newGroup' }) }, { workspace: nothing, group: nothing });
	});

	test('Add Folder asks for folders with a Select button that shows no mnemonic marker', async () => {
		const { widget, addFolder, dialogs } = createWidget({ kind: 'new' }, [vscode]);
		addFolder();
		await widget.flush();

		// As the simple file dialog shows the label; the system's dialog takes the label with its mnemonic
		assert.deepStrictEqual(dialogs.map(options => typeof options.openLabel === 'string' ? options.openLabel : options.openLabel?.withoutMnemonic), ['Select']);
	});

	test('a new workspace\'s empty Name says it is named after its first folder until the user types a name, Add Folder follows the folders, and the Folders field always says what the default folder is for, a sentence on each line', async () => {
		const run = async (target: SessionWorkspaceEditorTarget, picked: URI[], typed: string[] = []) => {
			const { container, widget, addFolder, typeName } = createWidget(target, picked);
			const input = container.querySelector<HTMLInputElement>('.monaco-inputbox input')!;
			const table = container.querySelector('.session-workspace-editor-folders-table')!;
			const view = () => {
				const description = container.querySelector<HTMLElement>('.session-workspace-editor-description')!;
				return { name: input.value, placeholder: input.placeholder, description: description.hidden ? undefined : Array.from(description.children, line => line.textContent) };
			};
			const before = view();
			typed.forEach(typeName);
			addFolder();
			await widget.flush();
			const addFolderAfterFolders = !!(table.compareDocumentPosition(container.querySelector('.session-workspace-editor-add-folder')!) & Node.DOCUMENT_POSITION_FOLLOWING);
			return { before, after: view(), addFolderAfterFolders };
		};
		const defaultFolder = [
			'Sessions start in the default folder and use its customizations.',
			'The first folder is the default. Use Set as Default to change it.',
		];

		assert.deepStrictEqual({
			// From no folder to one
			oneFolder: await run({ kind: 'new' }, [vscode]),
			// A name typed and cleared no longer follows the folders
			typedAndCleared: await run({ kind: 'new' }, [vscode], ['Release', '']),
			// Several folders
			existing: await run({ kind: 'edit', workspace: agents }, []),
		}, {
			oneFolder: {
				before: { name: '', placeholder: 'Named after the first folder you add', description: defaultFolder },
				after: { name: 'vscode', placeholder: 'Named after the first folder you add', description: defaultFolder },
				addFolderAfterFolders: true,
			},
			typedAndCleared: {
				before: { name: '', placeholder: 'Named after the first folder you add', description: defaultFolder },
				after: { name: '', placeholder: 'Workspace name', description: defaultFolder },
				addFolderAfterFolders: true,
			},
			existing: {
				before: { name: 'Agents', placeholder: 'Workspace name', description: defaultFolder },
				after: { name: 'Agents', placeholder: 'Workspace name', description: defaultFolder },
				addFolderAfterFolders: true,
			},
		});
	});

	test('adding folders tells screen readers which were added and which the workspace already has', async () => {
		const announced = trackAnnouncements();
		const add = async (folders: URI[]) => {
			const { widget, addFolder } = createWidget({ kind: 'edit', workspace: agents }, folders);
			addFolder();
			await timeout(0);
			await widget.flush();
			return announced();
		};

		assert.deepStrictEqual({
			added: await add([URI.file('/work/extra')]),
			had: await add([vscode]),
			both: await add([docs, URI.file('/work/extra')]),
		}, {
			added: 'Added extra',
			had: 'Already in the workspace: vscode',
			both: 'Added extra. Already in the workspace: vscode-docs',
		});
	});

	test('an existing workspace saves the changes the user made only on Save, a custom color once picked; removing its last folder disables Save, as it disables Create', async () => {
		const { container, widget, calls, state, save, button, addFolder } = createWidget({ kind: 'edit', workspace: agents }, [vscode]);
		let closes = 0;
		disposables.add(widget.onDidRequestClose(() => closes++));
		const initial = state();
		const action = (label: string) => Array.from(container.querySelectorAll<HTMLElement>('.session-workspace-editor-folder-actions .action-label')).find(candidate => candidate.getAttribute('aria-label') === label)!;
		const submit = () => ({ save: `${button('Save').textContent}${button('Save').classList.contains('disabled') ? ' (disabled)' : ''}`, reason: container.querySelector('.session-workspace-editor-submit-reason')?.textContent });

		action('Set as Default').click();
		await widget.flush();
		const defaultSet = state();
		pickColor(container, 'Blue');
		await widget.flush();
		// Moving through the system's color panel previews; only the color picked is the workspace's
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
		const noFolder = { ...state(), ...submit() };
		await save();
		const closesWithoutFolder = closes;
		addFolder();
		await timeout(0);
		await widget.flush();
		const callsBeforeSave = [...calls];
		await save();

		assert.deepStrictEqual({
			initial, defaultSet, lastFolder, noFolder, closesWithoutFolder,
			// Sorted, as Windows puts Save first
			buttons: Array.from(container.querySelectorAll('.session-workspace-editor-footer .monaco-button'), candidate => candidate.textContent).sort(),
			callsBeforeSave, calls, closes,
		}, {
			initial: { folders: [`${home}/work/vscode (default)`, `${home}/work/vscode-docs`] },
			defaultSet: { folders: [`${home}/work/vscode-docs (default)`, `${home}/work/vscode`] },
			lastFolder: { folders: [`${home}/work/vscode (default)`], remove: 'Remove Folder' },
			noFolder: { folders: [], save: 'Save (disabled)', reason: 'Add a folder: a workspace needs at least one.' },
			closesWithoutFolder: 0,
			buttons: ['Cancel', 'Save'],
			callsBeforeSave: [],
			calls: ['update /user/AgentsWorkspaces/Agents.code-workspace {"folders":["/work/vscode"],"color":"#ff8800"}'],
			closes: 1,
		});
	});

	test('an existing workspace follows changes to its file made elsewhere, keeping the change the user is making, which saves on Save', async () => {
		const extra = URI.file('/work/extra');
		const { container, widget, calls, state, typeName, setWorkspace, save } = createWidget({ kind: 'edit', workspace: agents });
		const view = () => ({
			...state(),
			name: container.querySelector<HTMLInputElement>('.monaco-inputbox input')!.value,
			color: shownColor(container),
		});

		// Another window or tool adds a folder and renames the workspace in its file
		setWorkspace({ ...agents, name: 'Agents Team', folders: [vscode, docs, extra] });
		const followed = view();
		// Removing a folder keeps the folder added elsewhere
		Array.from(container.querySelectorAll('.monaco-list-row')).find(row => posixLabel(row.querySelector('.session-workspace-editor-path-label')?.textContent)?.endsWith('/work/vscode-docs'))!
			.querySelector<HTMLElement>('.action-label.codicon-close-small')!.click();
		await widget.flush();
		// A name the user is typing stays when the file changes meanwhile
		typeName('Agents Mine');
		setWorkspace({ ...agents, name: 'Agents Elsewhere', folders: [vscode, extra], color: 'terminal.ansiRed' });
		await widget.flush();
		const callsBeforeSave = [...calls];
		await save();

		assert.deepStrictEqual({ followed, final: view(), callsBeforeSave, calls }, {
			followed: { folders: [`${home}/work/vscode (default)`, `${home}/work/vscode-docs`, `${home}/work/extra`], name: 'Agents Team', color: 'Green' },
			final: { folders: [`${home}/work/vscode (default)`, `${home}/work/extra`], name: 'Agents Mine', color: 'Red' },
			callsBeforeSave: [],
			// The folders are as the file has them now
			calls: ['update /user/AgentsWorkspaces/Agents.code-workspace {"name":"Agents Mine"}'],
		});
	});

	test('a custom color set elsewhere shows on the color button, and on the custom swatch, checked', () => {
		const { container, setWorkspace } = createWidget({ kind: 'edit', workspace: agents });
		setWorkspace({ ...agents, color: '#123456' });
		const button = shownColor(container);
		openColors(container);
		const custom = container.querySelector<HTMLElement>('.session-workspace-editor-swatch.custom')!;

		assert.deepStrictEqual({
			button,
			hidden: custom.hidden,
			label: custom.getAttribute('aria-label'),
			checked: container.querySelector('.session-workspace-editor-swatch[aria-checked="true"]')?.getAttribute('aria-label'),
		}, {
			button: 'Custom Color, #123456',
			hidden: false,
			label: 'Custom Color, #123456',
			checked: 'Custom Color, #123456',
		});
	});

	test('the color dot renders as a centered CSS dot for default, theme, and custom colors, including at larger font sizes', () => {
		const { container } = createWidget({ kind: 'newGroup' });
		const colorButton = container.querySelector<HTMLElement>('.session-workspace-editor-color-button')!;
		const inspectDot = () => {
			const dot = colorButton.firstElementChild as HTMLElement;
			const buttonRect = colorButton.getBoundingClientRect();
			const dotRect = dot.getBoundingClientRect();
			const buttonMidY = (buttonRect.top + buttonRect.bottom) / 2;
			const dotMidY = (dotRect.top + dotRect.bottom) / 2;
			return {
				className: dot.className,
				backgroundColor: dot.style.backgroundColor,
				width: Math.round(dotRect.width),
				height: Math.round(dotRect.height),
				centered: Math.abs(dotMidY - buttonMidY) < 0.5,
			};
		};

		const defaultState = inspectDot();
		container.style.fontSize = '20px';
		const largeFontState = inspectDot();
		container.style.fontSize = '';

		pickColor(container, 'Green');
		const themeState = inspectDot();

		openColors(container);
		const defaultSwatch = container.querySelector<HTMLElement>('.session-workspace-editor-swatch[aria-label="Default"] > span')!;
		const greenSwatch = container.querySelector<HTMLElement>('.session-workspace-editor-swatch[aria-label="Green"] > span')!;
		const customSwatch = container.querySelector<HTMLElement>('.session-workspace-editor-swatch.custom > span')!;

		assert.deepStrictEqual({
			defaultState,
			largeFontState,
			themeState,
			swatches: {
				defaultIsSlashIcon: defaultSwatch.classList.contains('codicon-circle-slash'),
				green: { className: greenSwatch.className, backgroundColor: greenSwatch.style.backgroundColor },
				custom: customSwatch.className,
			},
		}, {
			defaultState: { className: 'session-workspace-editor-color-dot default', backgroundColor: '', width: 8, height: 8, centered: true },
			largeFontState: { className: 'session-workspace-editor-color-dot default', backgroundColor: '', width: 8, height: 8, centered: true },
			themeState: { className: 'session-workspace-editor-color-dot', backgroundColor: 'var(--vscode-terminal-ansiGreen)', width: 8, height: 8, centered: true },
			swatches: {
				defaultIsSlashIcon: true,
				green: { className: 'session-workspace-editor-color-dot', backgroundColor: 'var(--vscode-terminal-ansiGreen)' },
				custom: 'session-workspace-editor-color-dot custom',
			},
		});
	});

	test('the swatches are the original six colors, which a color from them checks, and with the appearance setting the eight appearance presets', () => {
		const shownSwatches = (appearanceEnabled: boolean) => {
			const { container } = createWidget({ kind: 'edit', workspace: agents }, [], undefined, undefined, undefined, appearanceEnabled);
			openColors(container);
			return {
				button: shownColor(container),
				swatches: Array.from(container.querySelectorAll('.session-workspace-editor-swatch:not(.custom)'), swatch => swatch.getAttribute('aria-label')),
				checked: container.querySelector('.session-workspace-editor-swatch[aria-checked="true"]')?.getAttribute('aria-label'),
				customHidden: container.querySelector<HTMLElement>('.session-workspace-editor-swatch.custom')!.hidden,
			};
		};

		assert.deepStrictEqual({ off: shownSwatches(false), on: shownSwatches(true) }, {
			off: {
				button: 'Green',
				swatches: ['Default', 'Red', 'Yellow', 'Green', 'Cyan', 'Blue', 'Magenta'],
				checked: 'Green',
				customHidden: true,
			},
			on: {
				button: 'Custom Color, terminal.ansiGreen',
				swatches: ['Default', 'Red', 'Yellow', 'Green', 'Cyan', 'Blue', 'Magenta', 'Gray', 'White'],
				checked: 'Custom Color, #0dbc79',
				customHidden: false,
			},
		});
	});

	test('theme changes refresh custom ANSI labels and hovers without replacing controls or committing a native color preview', async () => {
		const { container, instantiationService, hover, calls, typeName, save } = createWidget({ kind: 'edit', workspace: agents }, [], undefined, undefined, undefined, true);
		const theme = instantiationService.get(IThemeService) as TestThemeService;
		const input = container.querySelector<HTMLInputElement>('.session-workspace-editor-color-input')!;
		disposables.add(addDisposableListener(input, 'click', event => event.preventDefault()));
		openColors(container);
		const custom = container.querySelector<HTMLElement>('.session-workspace-editor-swatch.custom')!;
		const palette = container.querySelector<HTMLElement>('.session-workspace-editor-custom-palette')!;
		const snapshot = () => ({
			label: custom.getAttribute('aria-label'),
			hover: hover(custom),
			picker: input.value,
			checked: custom.getAttribute('aria-checked'),
			focused: mainWindow.document.activeElement === custom,
		});
		palette.click();
		const before = snapshot();
		theme.setTheme(new TestColorTheme({ 'terminal.ansiGreen': '#123456' }));
		palette.click();
		const changed = snapshot();
		input.value = '#abcdef';
		input.dispatchEvent(new Event('input'));
		theme.setTheme(new TestColorTheme({ 'terminal.ansiGreen': '#654321' }));
		const preview = snapshot();
		const controlsKept = container.querySelector('.session-workspace-editor-swatch.custom') === custom
			&& container.querySelector('.session-workspace-editor-color-input') === input;
		typeName('Agents Team');
		await save();

		assert.deepStrictEqual({ before, changed, preview, controlsKept, calls }, {
			before: { label: 'Custom Color, #0dbc79', hover: 'Custom Color, #0dbc79', picker: '#0dbc79', checked: 'true', focused: true },
			changed: { label: 'Custom Color, #123456', hover: 'Custom Color, #123456', picker: '#123456', checked: 'true', focused: true },
			preview: { label: 'Custom Color, #abcdef', hover: 'Custom Color, #abcdef', picker: '#abcdef', checked: 'true', focused: true },
			controlsKept: true,
			calls: ['update /user/AgentsWorkspaces/Agents.code-workspace {"name":"Agents Team"}'],
		});
	});

	test('the color popup follows appearance setting changes without leaking controls or losing focus and the native color input', async () => {
		const { container, widget, calls, instantiationService, hover, save } = createWidget({ kind: 'edit', workspace: agents });
		const configuration = instantiationService.get(IConfigurationService) as TestConfigurationService;
		const configure = async (enabled: boolean) => {
			await configuration.setUserConfiguration(AppearanceCustomizationSettings.ENABLED, enabled);
			configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
				affectsConfiguration: key => key === AppearanceCustomizationSettings.ENABLED,
			}));
		};
		const snapshot = () => ({
			button: shownColor(container),
			swatches: Array.from(container.querySelectorAll('.session-workspace-editor-swatch:not(.custom)'), swatch => swatch.getAttribute('aria-label')),
			checked: container.querySelector('.session-workspace-editor-swatch[aria-checked="true"]')?.getAttribute('aria-label'),
			focus: mainWindow.document.activeElement?.getAttribute('aria-label'),
		});
		const input = container.querySelector<HTMLInputElement>('.session-workspace-editor-color-input')!;
		openColors(container);
		const before = snapshot();
		const oldBlue = container.querySelector<HTMLElement>('.session-workspace-editor-swatch[aria-label="Blue"]')!;
		await configure(true);
		const oldHoverDisposed = hover(oldBlue) === undefined;
		oldBlue.click();
		const enabled = snapshot();
		container.querySelector<HTMLElement>('.session-workspace-editor-color-button')!.click();
		const nameInput = container.querySelector<HTMLInputElement>('.monaco-inputbox input')!;
		nameInput.focus();
		await configure(false);
		const externalFocusKept = mainWindow.document.activeElement === nameInput;
		openColors(container);
		const restored = snapshot();
		input.value = '#123456';
		input.dispatchEvent(new Event('change'));
		await widget.flush();
		const callsBeforeSave = [...calls];
		await save();

		const original = {
			button: 'Green',
			swatches: ['Default', 'Red', 'Yellow', 'Green', 'Cyan', 'Blue', 'Magenta'],
			checked: 'Green',
			focus: 'Green',
		};
		assert.deepStrictEqual({
			before, enabled, restored, oldHoverDisposed, externalFocusKept,
			nativeInputKept: container.querySelector('.session-workspace-editor-color-input') === input,
			inputCount: container.querySelectorAll('.session-workspace-editor-color-input').length,
			callsBeforeSave,
			calls,
		}, {
			before: original,
			enabled: {
				button: 'Custom Color, terminal.ansiGreen',
				swatches: ['Default', 'Red', 'Yellow', 'Green', 'Cyan', 'Blue', 'Magenta', 'Gray', 'White'],
				checked: 'Custom Color, #0dbc79',
				focus: 'Custom Color, #0dbc79',
			},
			restored: original,
			oldHoverDisposed: true,
			externalFocusKept: true,
			nativeInputKept: true,
			inputCount: 1,
			callsBeforeSave: [],
			calls: ['update /user/AgentsWorkspaces/Agents.code-workspace {"color":"#123456"}'],
		});
	});

	test('inline group fields have a consistent section rhythm and one trailing action cluster', () => {
		const { container, button } = createWidget({ kind: 'newGroup' }, [], undefined, undefined, undefined, true);
		for (const size of [4, 8, 12, 16, 28]) {
			container.style.setProperty(`--vscode-spacing-size${size * 10}`, `${size}px`);
		}
		const bounds = (selector: string) => container.querySelector(selector)!.getBoundingClientRect();
		const name = bounds('.appearance-editor-name-field');
		const colorHeader = bounds('.appearance-swatches .appearance-row-header');
		const colors = bounds('.appearance-swatches .appearance-preset-group');
		const iconHeader = bounds('.appearance-icon-presets .appearance-row-header');
		const icons = bounds('.appearance-icon-presets .appearance-preset-group');
		const reset = button('Reset to Default').getBoundingClientRect();
		const nextAction = button('Reset to Default').nextElementSibling!.getBoundingClientRect();
		assert.deepStrictEqual({
			sectionGaps: [colorHeader.top - name.bottom, iconHeader.top - colors.bottom, reset.top - icons.bottom],
			actionGap: nextAction.left - reset.right,
		}, { sectionGaps: [12, 12, 16], actionGap: 8 });
	});

	test('group preview updates when the theme changes', () => {
		const group: ISessionGroup = { id: 'release', name: 'Release', createdAt: 1, icon: 'beaker', color: '#ffffff' };
		const { container, instantiationService } = createWidget({ kind: 'group', group }, [], undefined, undefined, undefined, true);
		const theme = instantiationService.get(IThemeService) as TestThemeService;
		const input = container.querySelector<HTMLInputElement>('.appearance-editor-name-field input')!;
		const colors = () => [input.style.color, container.querySelector<HTMLElement>('.appearance-editor-icon .codicon')!.style.color];
		theme.setTheme(new TestColorTheme({ 'editor.background': '#000000' }, ColorScheme.DARK));
		const dark = colors();
		theme.setTheme(new TestColorTheme({}, ColorScheme.HIGH_CONTRAST_DARK));
		assert.deepStrictEqual({ dark, highContrast: colors() }, {
			dark: ['rgb(255, 255, 255)', 'rgb(255, 255, 255)'],
			highContrast: ['var(--vscode-foreground)', 'var(--vscode-foreground)'],
		});
	});

	test('group name and icon previews share a contrast-safe selected color', () => {
		const group: ISessionGroup = { id: 'release', name: 'Release', createdAt: 1, icon: 'beaker', color: '#cc46cc' };
		const { container, instantiationService } = createWidget({ kind: 'group', group }, [], undefined, undefined, undefined, true);
		const theme = instantiationService.get(IThemeService) as TestThemeService;
		const input = container.querySelector<HTMLInputElement>('.appearance-editor-name-field input')!;
		const snapshot = () => ({
			nameColor: input.style.color,
			iconColor: container.querySelector<HTMLElement>('.appearance-editor-icon .codicon')!.style.color,
		});
		theme.setTheme(new TestColorTheme({ 'editor.background': '#ffffff', 'input.background': '#ffffff' }, ColorScheme.LIGHT));
		const light = snapshot();
		theme.setTheme(new TestColorTheme({ 'editor.background': '#000000', 'input.background': '#000000' }, ColorScheme.DARK));
		const dark = snapshot();
		theme.setTheme(new TestColorTheme({ 'editor.background': '#ffffff', 'input.background': '#ffffff' }, ColorScheme.LIGHT));
		container.querySelector<HTMLElement>('.appearance-swatches .appearance-more')!.click();
		container.querySelector('.appearance-hex-header')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		const hex = container.querySelector<HTMLInputElement>('.appearance-hex-input')!;
		hex.value = '#64f459';
		hex.dispatchEvent(new Event('input'));
		hex.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		const custom = snapshot();
		const customColor = Color.Format.CSS.parse(custom.nameColor)!;
		assert.deepStrictEqual({
			light, dark,
			custom: {
				matching: custom.nameColor === custom.iconColor,
				readable: customColor.getContrastRatio(Color.white) >= 4.5,
				green: customColor.rgba.g > customColor.rgba.r && customColor.rgba.g > customColor.rgba.b,
			},
		}, {
			light: { nameColor: 'rgb(183, 63, 183)', iconColor: 'rgb(183, 63, 183)' },
			dark: { nameColor: 'rgb(204, 70, 204)', iconColor: 'rgb(204, 70, 204)' },
			custom: { matching: true, readable: true, green: true },
		});
	});

	test('with the appearance setting, a group edits its color and icon in the Appearance choices under its name, with no popup; the draft keeps what the user picked before, and only Save writes it', async () => {
		const emoji = '\u{1F680}';
		const run = async (choice: 'Save' | 'Cancel', pick: 'reset' | 'presets' | undefined) => {
			const group: ISessionGroup = { id: 'release', name: 'Release', createdAt: 1, icon: emoji, color: 'terminal.ansiGreen' };
			const { container, widget, calls, button, instantiationService } = createWidget({ kind: 'group', group });
			// A custom color picked before the setting is on stays in the draft
			const input = container.querySelector<HTMLInputElement>('.session-workspace-editor-color-input')!;
			input.value = '#123456';
			input.dispatchEvent(new Event('change'));
			const configuration = instantiationService.get(IConfigurationService) as TestConfigurationService;
			await configuration.setUserConfiguration(AppearanceCustomizationSettings.ENABLED, true);
			configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
				affectsConfiguration: key => key === AppearanceCustomizationSettings.ENABLED,
			}));
			const appearance = container.querySelector<HTMLElement>('.session-workspace-editor-appearance')!;
			const iconButton = container.querySelector<HTMLElement>('.session-workspace-editor-icon')!;
			const layout = {
				inline: !appearance.hidden && !!appearance.querySelector('.appearance-panel.embedded[role="group"]'),
				colorButtonHidden: !!container.querySelector('.session-workspace-editor-color-anchor')!.closest('[hidden]'),
				iconIsTabStop: iconButton.tabIndex >= 0 && !iconButton.closest('[hidden]'),
			};
			const draftColor = shownColor(container);
			const choose = (row: string, label: string) => Array.from(appearance.querySelectorAll<HTMLElement>(`.${row} [aria-label]`)).find(item => item.getAttribute('aria-label') === label)!.click();
			if (pick === 'reset') {
				button('Reset to Default').click();
			} else if (pick === 'presets') {
				choose('appearance-swatches', 'Blue');
				choose('appearance-icon-presets', 'beaker');
			}
			const shown = { color: shownColor(container), icon: iconButton.getAttribute('aria-label') };
			await widget.flush();
			const beforeSave = [...calls];
			button(choice).click();
			await widget.close();
			return { layout, draftColor, shown, beforeSave, calls };
		};
		const layout = { inline: true, colorButtonHidden: true, iconIsTabStop: false };
		const unchanged = { layout, draftColor: 'Custom Color, #123456', beforeSave: [] };
		const custom = { color: 'Custom Color, #123456', icon: `Group Icon: ${emoji}` };
		assert.deepStrictEqual({
			save: await run('Save', undefined),
			cancel: await run('Cancel', undefined),
			resetSave: await run('Save', 'reset'),
			resetCancel: await run('Cancel', 'reset'),
			presetsSave: await run('Save', 'presets'),
		}, {
			save: { ...unchanged, shown: custom, calls: ['setGroupColor release #123456'] },
			cancel: { ...unchanged, shown: custom, calls: [] },
			resetSave: { ...unchanged, shown: { color: 'Default', icon: 'Group Icon: folder-library' }, calls: ['setGroupIcon release undefined', 'setGroupColor release undefined'] },
			resetCancel: { ...unchanged, shown: { color: 'Default', icon: 'Group Icon: folder-library' }, calls: [] },
			presetsSave: { ...unchanged, shown: { color: 'Blue', icon: 'Group Icon: beaker' }, calls: ['setGroupIcon release beaker', 'setGroupColor release terminal.ansiBrightBlue'] },
		});
	});

	test('group accessibility help describes the active appearance controls', () => {
		const results = [false, true].map(enabled => {
			const group: ISessionGroup = { id: 'release', name: 'Release', createdAt: 1 };
			const { instantiationService } = createWidget({ kind: 'group', group }, [], undefined, undefined, undefined, enabled);
			const provider = disposables.add(instantiationService.invokeFunction(accessor => new SessionGroupEditorAccessibilityHelp().getProvider(accessor)));
			const content = provider.provideContent();
			return { inline: content.includes('More Colors'), popup: content.includes('system color picker') };
		});
		assert.deepStrictEqual(results, [
			{ inline: false, popup: true },
			{ inline: true, popup: false },
		]);
	});

	test('a new group has a default name, and Reset returns focus to Name before disabling itself', () => {
		const { container, button, typeName, calls } = createWidget({ kind: 'newGroup' }, [], undefined, undefined, undefined, true);
		const footer = () => ['Create', 'Cancel', 'Reset to Default'].map(label => ({
			label, disabled: button(label).getAttribute('aria-disabled'), tabIndex: button(label).tabIndex,
		}));
		const empty = footer();
		typeName('Draft');
		const blue = container.querySelector<HTMLElement>('.appearance-swatch[aria-label="Blue"]')!;
		blue.click();
		const changed = footer();
		button('Reset to Default').focus();
		button('Reset to Default').click();
		assert.deepStrictEqual({ empty, changed, reset: footer(), focus: mainWindow.document.activeElement === container.querySelector('.appearance-editor-name-field input'), calls }, {
			empty: [
				{ label: 'Create', disabled: 'false', tabIndex: 0 }, { label: 'Cancel', disabled: 'false', tabIndex: 0 }, { label: 'Reset to Default', disabled: 'true', tabIndex: -1 },
			],
			changed: [
				{ label: 'Create', disabled: 'false', tabIndex: 0 }, { label: 'Cancel', disabled: 'false', tabIndex: 0 }, { label: 'Reset to Default', disabled: 'false', tabIndex: 0 },
			],
			reset: [
				{ label: 'Create', disabled: 'false', tabIndex: 0 }, { label: 'Cancel', disabled: 'false', tabIndex: 0 }, { label: 'Reset to Default', disabled: 'true', tabIndex: -1 },
			],
			focus: true, calls: [],
		});
	});

	test('with the appearance setting, a new group\'s default name is no unsaved change', () => {
		const { widget, typeName } = createWidget({ kind: 'newGroup' }, [], undefined, undefined, undefined, true);
		const opened = widget.hasUnsavedChanges;
		typeName('Draft');
		assert.deepStrictEqual({ opened, named: widget.hasUnsavedChanges }, { opened: false, named: true });
	});

	test('blank group names resolve to a default only when saved', async () => {
		const created = createWidget({ kind: 'newGroup' }, [], undefined, undefined, undefined, true);
		const initialName = created.container.querySelector<HTMLInputElement>('.appearance-editor-name-field input')!.value;
		created.typeName('');
		created.button('Create').click();
		await created.widget.flush();

		const existing = createWidget({ kind: 'group', group: { id: 'release', name: 'Release', createdAt: 1 } }, [], undefined, undefined, undefined, true);
		existing.typeName('');
		const beforeSave = [...existing.calls];
		await existing.save();
		assert.deepStrictEqual({ initialName, created: created.calls, beforeSave, saved: existing.calls }, {
			initialName: 'Custom Group 01',
			created: ['createGroup Custom Group 01'],
			beforeSave: [],
			saved: ['renameGroup release Custom Group 01'],
		});
	});

	test('disabling inline appearance returns its keyboard focus to Name without moving focus from other fields', async () => {
		const results = [];
		for (const focus of ['preset', 'reset', 'save']) {
			const group: ISessionGroup = { id: 'release', name: 'Release', createdAt: 1, color: '#123456' };
			const { container, button, instantiationService } = createWidget({ kind: 'group', group }, [], undefined, undefined, undefined, true);
			const name = container.querySelector<HTMLInputElement>('.monaco-inputbox input')!;
			const target = focus === 'preset' ? container.querySelector<HTMLElement>('.appearance-swatch')! : button(focus === 'reset' ? 'Reset to Default' : 'Save');
			target.focus();
			const configuration = instantiationService.get(IConfigurationService) as TestConfigurationService;
			await configuration.setUserConfiguration(AppearanceCustomizationSettings.ENABLED, false);
			configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
				affectsConfiguration: key => key === AppearanceCustomizationSettings.ENABLED,
			}));
			results.push({
				focus: mainWindow.document.activeElement === (focus === 'save' ? button('Save') : name),
				inlineRemoved: !container.querySelector('.appearance-panel'),
				name: name.value,
			});
		}
		assert.deepStrictEqual(results, [
			{ focus: true, inlineRemoved: true, name: 'Release' },
			{ focus: true, inlineRemoved: true, name: 'Release' },
			{ focus: true, inlineRemoved: true, name: 'Release' },
		]);
	});

	test('while Save writes, the fields, their actions and the buttons are disabled, with the keyboard on Save, so that what the user tries meanwhile changes nothing; Save writes once, and closes the editor', async () => {
		const saved = new DeferredPromise<void>();
		const { container, widget, calls, dialogs, state, addFolder } = createWidget({ kind: 'edit', workspace: agents }, [URI.file('/work/extra')], undefined, undefined, saved.p);
		let closes = 0;
		disposables.add(widget.onDidRequestClose(() => closes++));
		const input = container.querySelector<HTMLInputElement>('.monaco-inputbox input')!;
		const iconButton = container.querySelector<HTMLElement>('.session-workspace-editor-icon')!;
		const colorButton = container.querySelector<HTMLElement>('.session-workspace-editor-color-button')!;
		const isDisabled = (element: Element) => element.classList.contains('disabled') || element.getAttribute('aria-disabled') === 'true' || (element as HTMLInputElement).disabled === true;
		const view = () => ({
			name: isDisabled(input),
			icon: isDisabled(iconButton),
			color: isDisabled(colorButton),
			folderActions: Array.from(container.querySelectorAll('.session-workspace-editor-folder-actions .action-label'), action => isDisabled(action)),
			addFolder: isDisabled(container.querySelector('.session-workspace-editor-add-folder .action-label')!),
			// Sorted, as Windows puts Save first
			buttons: Array.from(container.querySelectorAll<HTMLElement>('.monaco-button'), candidate => `${candidate.textContent}${isDisabled(candidate) ? ' (disabled)' : ''}`).sort(),
		});
		pickColor(container, 'Blue');
		const before = view();
		input.focus();
		// Enter in Name saves, as Save does
		input.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, bubbles: true, cancelable: true }));
		await timeout(0);
		const whileSaving = { ...view(), focus: mainWindow.document.activeElement?.textContent };
		// What the user tries while Save writes
		colorButton.click();
		const colorsOpen = colorButton.getAttribute('aria-expanded');
		addFolder();
		Array.from(container.querySelectorAll<HTMLElement>('.session-workspace-editor-folder-actions .action-label')).at(-1)!.click();
		await timeout(0);
		saved.complete();
		await widget.flush();

		assert.deepStrictEqual({ before, whileSaving, colorsOpen, dialogs: dialogs.length, folders: state().folders, calls, closes }, {
			before: { name: false, icon: false, color: false, folderActions: [false, false, false], addFolder: false, buttons: ['Cancel', 'Recreate File', 'Remove Workspace...', 'Save'] },
			whileSaving: { name: true, icon: true, color: true, folderActions: [true, true, true], addFolder: true, buttons: ['Cancel (disabled)', 'Recreate File (disabled)', 'Remove Workspace... (disabled)', 'Saving... (disabled)'], focus: 'Saving...' },
			colorsOpen: 'false',
			dialogs: 0,
			folders: [`${home}/work/vscode (default)`, `${home}/work/vscode-docs`],
			calls: ['update /user/AgentsWorkspaces/Agents.code-workspace {"color":"terminal.ansiBlue"}'],
			closes: 1,
		});
	});

	test('a refused Save keeps what the user changed, to fix and save again, with the fields enabled and the keyboard back in Name, and follows what changed elsewhere meanwhile, which saving again keeps', async () => {
		const saved = new DeferredPromise<void>();
		const extra = URI.file('/work/extra');
		const { container, widget, calls, errors, state, typeName, setWorkspace, button } = createWidget({ kind: 'edit', workspace: agents }, [], undefined, new SessionWorkspaceError('The workspace file \'Agents.code-workspace\' is read-only.', 'readOnly'), saved.p);
		let closes = 0;
		disposables.add(widget.onDidRequestClose(() => closes++));
		const input = container.querySelector<HTMLInputElement>('.monaco-inputbox input')!;
		typeName('Platform');
		pickColor(container, 'Blue');
		input.focus();
		input.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, bubbles: true, cancelable: true }));
		await timeout(0);
		// Another window adds a folder while the save is refused
		setWorkspace({ ...agents, folders: [vscode, docs, extra] });
		saved.complete();
		await widget.flush();
		const refused = {
			...state(),
			name: input.value,
			color: shownColor(container),
			nameEnabled: !input.disabled,
			focus: mainWindow.document.activeElement === input ? 'Name' : mainWindow.document.activeElement?.textContent,
			save: button('Save').classList.contains('disabled') ? 'Save (disabled)' : 'Save',
		};
		button('Save').click();
		await widget.flush();

		assert.deepStrictEqual({ refused, errors, calls, closes }, {
			refused: { folders: [`${home}/work/vscode (default)`, `${home}/work/vscode-docs`, `${home}/work/extra`], name: 'Platform', color: 'Blue', nameEnabled: true, focus: 'Name', save: 'Save' },
			errors: ['The workspace file \'Agents.code-workspace\' is read-only.', 'The workspace file \'Agents.code-workspace\' is read-only.'],
			// Saving again writes what the user changed, and keeps the folder added elsewhere
			calls: [
				'update /user/AgentsWorkspaces/Agents.code-workspace {"name":"Platform","color":"terminal.ansiBlue"}',
				'update /user/AgentsWorkspaces/Agents.code-workspace {"name":"Platform","color":"terminal.ansiBlue"}',
			],
			closes: 0,
		});
	});

	test('Save refuses a workspace or a group removed since the editor opened, such as in another window, and writes nothing, rather than adding it again; the editor stays open with what the user changed', async () => {
		const workspace = createWidget({ kind: 'edit', workspace: agents });
		const group = createWidget({ kind: 'group', group: { id: 'g1', name: 'Reviews', createdAt: 1 } });
		const closes = [0, 0];
		disposables.add(workspace.widget.onDidRequestClose(() => closes[0]++));
		disposables.add(group.widget.onDidRequestClose(() => closes[1]++));
		for (const { typeName } of [workspace, group]) {
			typeName('Stale');
		}
		workspace.removeWorkspace();
		group.removeGroup('g1');
		await workspace.save();
		await group.save();
		const name = (container: HTMLElement) => container.querySelector<HTMLInputElement>('.monaco-inputbox input')!.value;

		assert.deepStrictEqual({
			workspace: { errors: workspace.errors, calls: workspace.calls, name: name(workspace.container) },
			group: { errors: group.errors, calls: group.calls, name: name(group.container) },
			closes,
		}, {
			workspace: { errors: ['Could not save the workspace \'Agents\' because it was removed.'], calls: [], name: 'Stale' },
			group: { errors: ['Could not save the group \'Reviews\' because it was removed.'], calls: [], name: 'Stale' },
			closes: [0, 0],
		});
	});

	test('a new workspace\'s name follows its default folder until the user names it, and a previewed custom color is saved only once picked, and a preset picked meanwhile ends the preview, and a color no swatch offers is the custom color', async () => {
		const created = createWidget({ kind: 'new' }, [vscode, docs]);
		created.addFolder();
		await created.widget.flush();
		const action = (container: HTMLElement, label: string) => Array.from(container.querySelectorAll<HTMLElement>('.session-workspace-editor-folder-actions .action-label')).find(candidate => candidate.getAttribute('aria-label') === label)!;
		action(created.container, 'Set as Default').click();
		await created.widget.flush();
		const nameInput = created.container.querySelector<HTMLInputElement>('.monaco-inputbox input')!;
		const named = nameInput.value;
		created.button('Create').click();
		await created.widget.flush();

		// Save while the system's color panel previews a color keeps the workspace's color
		const edited = createWidget({ kind: 'edit', workspace: agents });
		const colorInput = edited.container.querySelector<HTMLInputElement>('.session-workspace-editor-color-input')!;
		colorInput.value = '#ff0000';
		colorInput.dispatchEvent(new Event('input'));
		action(edited.container, 'Set as Default').click();
		await edited.save();

		// Picked in the panel, the color is the workspace's, which Save saves
		const picked = createWidget({ kind: 'edit', workspace: agents });
		const pickedInput = picked.container.querySelector<HTMLInputElement>('.session-workspace-editor-color-input')!;
		pickedInput.value = '#ff0000';
		pickedInput.dispatchEvent(new Event('input'));
		pickedInput.dispatchEvent(new Event('change'));
		await picked.save();

		// A preset picked while the panel previews a color, which the user never picked, ends the preview. The workspace's
		// color from an earlier palette, which no swatch offers, is its custom color.
		const preset = createWidget({ kind: 'edit', workspace: agents }, [], undefined, undefined, undefined, true);
		const shown = () => {
			openColors(preset.container);
			const customSwatch = preset.container.querySelector<HTMLElement>('.session-workspace-editor-swatch.custom')!;
			return {
				checked: preset.container.querySelector('.session-workspace-editor-swatch[aria-checked="true"]')?.getAttribute('aria-label'),
				custom: customSwatch.hidden ? 'hidden' : customSwatch.getAttribute('aria-label'),
			};
		};
		const earlierColor = shown();
		const presetInput = preset.container.querySelector<HTMLInputElement>('.session-workspace-editor-color-input')!;
		presetInput.value = '#00ff00';
		presetInput.dispatchEvent(new Event('input'));
		pickColor(preset.container, 'Blue');
		const presetShown = shown();
		const callsBeforeSave = [...preset.calls];
		await preset.save();

		assert.deepStrictEqual({ named, created: created.calls, edited: edited.calls, picked: picked.calls, preset: preset.calls, earlierColor, presetShown, callsBeforeSave }, {
			named: 'vscode-docs',
			created: ['create {"name":"vscode-docs","folders":["/work/vscode-docs","/work/vscode"]}'],
			edited: ['update /user/AgentsWorkspaces/Agents.code-workspace {"folders":["/work/vscode-docs","/work/vscode"]}'],
			picked: ['update /user/AgentsWorkspaces/Agents.code-workspace {"color":"#ff0000"}'],
			preset: ['update /user/AgentsWorkspaces/Agents.code-workspace {"color":"terminal.ansiBrightBlue"}'],
			earlierColor: { checked: 'Custom Color, #0dbc79', custom: 'Custom Color, #0dbc79' },
			presetShown: { checked: 'Blue', custom: 'Custom Color, #0dbc79' },
			callsBeforeSave: [],
		});
	});

	test('while Create runs, Cancel is disabled and Create shows its progress; the editor closes once created, and stays open when creating fails', async () => {
		const run = async (succeed: boolean) => {
			const created = new DeferredPromise<void>();
			const { container, widget, calls, typeName, button, addFolder } = createWidget({ kind: 'new' }, [vscode], created.p);
			let closes = 0;
			disposables.add(widget.onDidRequestClose(() => closes++));
			addFolder();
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

	test('a failed save shows the workspaces service\'s refusal as it is, any other error as a generic message, and that the workspace was removed when it was meanwhile; the editor stays open with what the user changed', async () => {
		const fail = async (error: Error) => {
			const { container, widget, errors, typeName, save } = createWidget({ kind: 'edit', workspace: agents }, [], undefined, error);
			let closes = 0;
			disposables.add(widget.onDidRequestClose(() => closes++));
			typeName('Platform');
			pickColor(container, 'Blue');
			await save();
			return {
				errors,
				closes,
				name: container.querySelector<HTMLInputElement>('.monaco-inputbox input')!.value,
				color: shownColor(container),
			};
		};

		assert.deepStrictEqual({
			refused: await fail(new SessionWorkspaceError('The folders of the workspace file \'Agents.code-workspace\' were not changed.', 'foldersUnknown')),
			other: await fail(new Error('EACCES: /user/AgentsWorkspaces/Agents.code-workspace')),
			// The workspaces service refuses a workspace that was removed while the save waited its turn
			cancelled: await fail(new CancellationError()),
		}, {
			refused: { errors: ['The folders of the workspace file \'Agents.code-workspace\' were not changed.'], closes: 0, name: 'Platform', color: 'Blue' },
			other: { errors: ['Could not save the workspace \'Agents\'. See the log for details.'], closes: 0, name: 'Platform', color: 'Blue' },
			cancelled: { errors: ['Could not save the workspace \'Agents\' because it was removed.'], closes: 0, name: 'Platform', color: 'Blue' },
		});
	});

	/** The notice of a workspace whose file is missing or cannot be read, its actions, and what the Name field is described by. */
	function missingNotice(container: HTMLElement) {
		const input = container.querySelector<HTMLInputElement>('.monaco-inputbox input')!;
		const notice = container.querySelector<HTMLElement>('.session-workspace-editor-missing');
		return {
			notice: notice && !notice.hidden ? notice.querySelector('.session-workspace-editor-missing-message')?.textContent : undefined,
			actions: notice && !notice.hidden ? Array.from(notice.querySelectorAll<HTMLElement>('.monaco-button'), action => action).filter(action => !action.hidden).map(action => action.textContent) : [],
			describedBy: input.getAttribute('aria-describedby')?.split(' ').map(id => container.querySelector(`#${id}`)?.textContent).filter(text => !!text),
		};
	}

	test('a workspace whose file is missing says so, and offers to recreate the file or remove the workspace; recreating it from the keyboard leaves focus in the editor', async () => {
		const { container, widget, calls, button, setWorkspace } = createWidget({ kind: 'edit', workspace: { ...agents, missing: true } });
		const input = container.querySelector<HTMLInputElement>('.monaco-inputbox input')!;
		const view = () => missingNotice(container);

		const opened = view();
		button('Remove Workspace...').click();
		button('Recreate File').focus();
		button('Recreate File').click();
		await widget.flush();
		const recreated = { ...view(), focus: mainWindow.document.activeElement === input ? 'Name' : mainWindow.document.activeElement?.tagName };
		// Missing again, as another window found
		setWorkspace({ ...agents, missing: true });
		const missingAgain = view();

		assert.deepStrictEqual({ opened, recreated, missingAgain, calls }, {
			opened: {
				notice: 'The workspace file \'Agents.code-workspace\' is missing.',
				actions: ['Recreate File', 'Remove Workspace...'],
				describedBy: ['The workspace file \'Agents.code-workspace\' is missing.'],
			},
			recreated: { notice: undefined, actions: [], describedBy: [], focus: 'Name' },
			missingAgain: {
				notice: 'The workspace file \'Agents.code-workspace\' is missing.',
				actions: ['Recreate File', 'Remove Workspace...'],
				describedBy: ['The workspace file \'Agents.code-workspace\' is missing.'],
			},
			calls: [
				// Remove says that it was run from this editor
				'command sessions.workspaces.remove /user/AgentsWorkspaces/Agents.code-workspace workspaceEditor',
				'restore /user/AgentsWorkspaces/Agents.code-workspace',
			],
		});
	});

	test('a workspace whose file exists but cannot be read says so, and offers only to remove the workspace, until the file can be read again', () => {
		const { container, setWorkspace } = createWidget({ kind: 'edit', workspace: { ...agents, missing: true, unreadable: true } });
		const unreadable = missingNotice(container);
		setWorkspace(agents);

		assert.deepStrictEqual({ unreadable, readAgain: missingNotice(container) }, {
			unreadable: {
				notice: 'The workspace file \'Agents.code-workspace\' cannot be read.',
				actions: ['Remove Workspace...'],
				describedBy: ['The workspace file \'Agents.code-workspace\' cannot be read.'],
			},
			readAgain: { notice: undefined, actions: [], describedBy: [] },
		});
	});

	test('a workspace has the same folders as another when they are the same set, in any order, whatever their trailing separators, and their casing on a case-insensitive file system', () => {
		const named = (name: string, folders: URI[]) => ({ uri: URI.file(`/user/AgentsWorkspaces/${name}.code-workspace`), name, folders });
		const subset = named('Subset', [vscode]);
		const superset = named('Superset', [vscode, docs, URI.file('/work/extra')]);
		const reordered = named('Reordered', [docs, vscode]);
		const otherCase = named('Other Case', [URI.file('/WORK/VSCode/'), URI.file('/work/vscode-docs/')]);
		const find = (folders: URI[], workspaces: { readonly uri: URI; readonly name: string; readonly folders: readonly URI[]; readonly missing?: boolean }[], comparer = extUriIgnorePathCase, exclude?: URI) =>
			findWorkspaceWithSameFolders(folders, workspaces, comparer, exclude)?.name;

		assert.deepStrictEqual({
			reordered: find([vscode, docs], [subset, superset, reordered]),
			firstOfSeveral: find([vscode, docs], [reordered, otherCase]),
			caseAndTrailingSeparator: find([vscode, docs], [otherCase]),
			caseOnCaseSensitive: find([vscode, docs], [otherCase], extUri),
			trailingSeparatorOnCaseSensitive: find([vscode, docs], [named('Trailing', [URI.file('/work/vscode/'), docs])], extUri),
			subsetOrSuperset: find([vscode, docs], [subset, superset]),
			excluded: find([vscode, docs], [reordered], extUriIgnorePathCase, URI.file('/user/AgentsWorkspaces/Reordered.code-workspace')),
			noFolders: find([], [named('Empty', [])]),
			// The workspace picker cannot open a workspace whose file is missing, so a later one is named
			missingSkipped: find([vscode, docs], [{ ...named('Missing', [vscode, docs]), missing: true }, reordered]),
			repeatedSeparators: find([vscode, docs], [named('Repeated', [URI.file('/work/vscode//'), docs])], extUri),
			shareRoot: find([URI.parse('file://server/share'), vscode], [named('Share', [URI.parse('file://server/share/'), vscode])], extUri),
		}, {
			reordered: 'Reordered',
			firstOfSeveral: 'Reordered',
			caseAndTrailingSeparator: 'Other Case',
			caseOnCaseSensitive: undefined,
			trailingSeparatorOnCaseSensitive: 'Trailing',
			subsetOrSuperset: undefined,
			excluded: undefined,
			noFolders: undefined,
			missingSkipped: 'Reordered',
			repeatedSeparators: 'Repeated',
			shareRoot: 'Share',
		});
	});

	/** The notice that another workspace has the folders the editor has, and whether Create or Save is enabled. */
	function duplicateNotice(container: HTMLElement) {
		const notice = container.querySelector<HTMLElement>('.session-workspace-editor-duplicate');
		const input = container.querySelector<HTMLInputElement>('.monaco-inputbox input')!;
		const submit = Array.from(container.querySelectorAll<HTMLElement>('.session-workspace-editor-footer .monaco-button')).find(button => button.textContent === 'Create' || button.textContent === 'Save')!;
		return {
			notice: notice && !notice.hidden ? notice.querySelector('.session-workspace-editor-duplicate-message')?.textContent : undefined,
			describedBy: input.getAttribute('aria-describedby')?.split(' ').map(id => container.querySelector(`#${id}`)?.textContent).filter(text => !!text),
			submit: `${submit.textContent}${submit.classList.contains('disabled') ? ' (disabled)' : ''}`,
		};
	}

	test('a new workspace with the same folders as another says which, as folders are added or removed and as workspaces change elsewhere, and tells screen readers; Create still creates it', async () => {
		const announced = trackAnnouncements();
		const picked = [vscode];
		const { container, widget, calls, button, addFolder, setOtherWorkspaces } = createWidget({ kind: 'new' }, picked);
		const platform: IRecentSessionWorkspace = { uri: URI.file('/user/AgentsWorkspaces/Platform.code-workspace'), name: 'Platform', folders: [docs, vscode], owned: true };
		setOtherWorkspaces([agents, platform]);
		const view = () => ({ ...duplicateNotice(container), announced: announced() });
		const pick = async (folder: URI) => {
			picked.splice(0, picked.length, folder);
			addFolder();
			await timeout(0);
			await widget.flush();
		};

		await pick(vscode);
		const subset = view();
		await pick(docs);
		const same = view();
		Array.from(container.querySelectorAll('.monaco-list-row')).find(row => posixLabel(row.querySelector('.session-workspace-editor-path-label')?.textContent)?.endsWith('/work/vscode-docs'))!
			.querySelector<HTMLElement>('.action-label.codicon-close-small')!.click();
		await widget.flush();
		const removed = view();
		// Another window creates a workspace of the folder
		setOtherWorkspaces([agents, platform, { uri: URI.file('/user/AgentsWorkspaces/Solo.code-workspace'), name: 'Solo', folders: [vscode], owned: true }]);
		const createdElsewhere = view();
		button('Create').click();
		await widget.flush();

		assert.deepStrictEqual({ subset, same, removed, createdElsewhere, created: duplicateNotice(container).notice, calls }, {
			subset: { notice: undefined, describedBy: [], submit: 'Create', announced: 'Added vscode' },
			// The first of the workspaces with the same folders, which the Name field is described by
			same: {
				notice: 'A workspace with these folders already exists: Agents',
				describedBy: ['A workspace with these folders already exists: Agents'],
				submit: 'Create',
				announced: 'Added vscode-docs. A workspace with these folders already exists: Agents',
			},
			removed: { notice: undefined, describedBy: [], submit: 'Create', announced: 'Removed vscode-docs' },
			createdElsewhere: {
				notice: 'A workspace with these folders already exists: Solo',
				describedBy: ['A workspace with these folders already exists: Solo'],
				submit: 'Create',
				announced: 'A workspace with these folders already exists: Solo',
			},
			// The workspace it created is not a workspace with the same folders as itself
			created: 'A workspace with these folders already exists: Solo',
			calls: ['create {"name":"vscode","folders":["/work/vscode"]}'],
		});
	});

	test('an existing workspace is no duplicate of itself, but says which other workspace has its folders, between the folders and the buttons', () => {
		const edited = createWidget({ kind: 'edit', workspace: agents });
		const itself = duplicateNotice(edited.container);
		edited.setOtherWorkspaces([{ ...agents, uri: URI.file('/user/AgentsWorkspaces/Agents Copy.code-workspace'), name: 'Agents Copy', folders: [docs, vscode] }]);
		const copied = duplicateNotice(edited.container);
		// Between the folders and the buttons
		const [before, after] = Array.from(edited.container.querySelectorAll('.session-workspace-editor-folders-table, .session-workspace-editor-duplicate, .session-workspace-editor-footer'), element => element.className.split(' ')[0]).filter((_, index, all) => all[index - 1] === 'session-workspace-editor-duplicate' || all[index + 1] === 'session-workspace-editor-duplicate');

		assert.deepStrictEqual({ itself, copied, placement: { before, after } }, {
			placement: { before: 'session-workspace-editor-folders-table', after: 'session-workspace-editor-footer' },
			itself: { notice: undefined, describedBy: [], submit: 'Save' },
			copied: {
				notice: 'A workspace with these folders already exists: Agents Copy',
				describedBy: ['A workspace with these folders already exists: Agents Copy'],
				submit: 'Save',
			},
		});
	});

	test('a workspace that gets the same folders elsewhere while Save writes is told to screen readers once Save fails', async () => {
		const announced = trackAnnouncements();
		const written = new DeferredPromise<void>();
		const { container, widget, typeName, button, setOtherWorkspaces } = createWidget({ kind: 'edit', workspace: agents }, [], undefined, new Error('refused'), written.p);
		typeName('Agents Mine');
		button('Save').click();
		// Another window copies the workspace while Save writes
		setOtherWorkspaces([{ ...agents, uri: URI.file('/user/AgentsWorkspaces/Agents Copy.code-workspace'), name: 'Agents Copy' }]);
		const notice = container.querySelector<HTMLElement>('.session-workspace-editor-duplicate')!;
		const whileSaving = notice.hidden ? undefined : notice.textContent;
		written.complete();
		await widget.flush();

		assert.deepStrictEqual({ whileSaving, failed: { notice: duplicateNotice(container).notice, announced: announced() } }, {
			whileSaving: undefined,
			failed: { notice: 'A workspace with these folders already exists: Agents Copy', announced: 'A workspace with these folders already exists: Agents Copy' },
		});
	});

	test('the group editor renders and labels saved emoji without tinting, even when appearance customization is disabled', async () => {
		const emoji = '\u{1F680}';
		const group: ISessionGroup = { id: 'release', name: 'Release', createdAt: 1, icon: emoji, color: 'terminal.ansiGreen' };
		const { container, widget, calls, save } = createWidget({ kind: 'group', group });
		const iconButton = container.querySelector<HTMLElement>('.session-workspace-editor-icon')!;
		const snapshot = () => ({
			label: iconButton.getAttribute('aria-label'),
			text: iconButton.textContent,
			color: (iconButton.firstElementChild as HTMLElement).style.color,
			hidden: iconButton.firstElementChild?.getAttribute('aria-hidden'),
		});
		const before = snapshot();
		pickColor(container, 'Blue');
		await widget.flush();
		const callsBeforeSave = [...calls];
		await save();
		const expected = { label: `Group Icon: ${emoji}`, text: emoji, color: '', hidden: 'true' };

		assert.deepStrictEqual({ before, after: snapshot(), callsBeforeSave, calls }, {
			before: expected,
			after: expected,
			callsBeforeSave: [],
			calls: ['setGroupColor release terminal.ansiBlue'],
		});
	});

	test('picking or resetting an icon tells screen readers, for a group as for a workspace', async () => {
		const announced = trackAnnouncements();
		const release: ISessionGroup = { id: 'release', name: 'Release', createdAt: 1, icon: '\u{1F680}' };
		const pick = async (target: SessionWorkspaceEditorTarget, icon: string | undefined) => {
			const { container, widget } = createWidget(target);
			container.querySelector<HTMLElement>('.session-workspace-editor-icon')!.click();
			await timeout(0);
			const picker = mainWindow.document.querySelector<HTMLElement>('.icon-select-box')!;
			const choice = icon
				? picker.querySelector<HTMLElement>(`.icon-container[aria-label="${icon}"]`)
				: picker.querySelector<HTMLElement>('[aria-label="Reset to Default"]');
			choice!.click();
			await timeout(0);
			await widget.flush();
			return announced();
		};

		assert.deepStrictEqual({
			workspace: await pick({ kind: 'edit', workspace: agents }, 'rocket'),
			workspaceReset: await pick({ kind: 'edit', workspace: { ...agents, icon: 'rocket' } }, undefined),
			group: await pick({ kind: 'group', group: release }, 'rocket'),
			groupReset: await pick({ kind: 'group', group: release }, undefined),
		}, {
			workspace: 'Workspace icon set to rocket',
			workspaceReset: 'Workspace icon reset to the default',
			group: 'Group icon set to rocket',
			groupReset: 'Group icon reset to the default',
		});
	});

	test('the icon and color buttons are at the start of the Name field, before the name, and Enter or Space on the icon opens the icon picker, for a group as for a workspace', async () => {
		const release: ISessionGroup = { id: 'release', name: 'Release', createdAt: 1, icon: 'flame', color: 'terminal.ansiMagenta' };
		const run = async (target: SessionWorkspaceEditorTarget) => {
			const { container, hover, hoverGroup } = createWidget(target);
			const iconButton = container.querySelector<HTMLElement>('.session-workspace-editor-icon')!;
			const colorButton = container.querySelector<HTMLElement>('.session-workspace-editor-color-button')!;
			const nameInput = container.querySelector<HTMLInputElement>('.monaco-inputbox input')!;
			const describe = (button: HTMLElement) => ({
				role: button.getAttribute('role'),
				tabindex: button.getAttribute('tabindex'),
				hasPopup: button.getAttribute('aria-haspopup'),
				label: button.getAttribute('aria-label'),
				hover: hover(button),
			});
			const key = (element: HTMLElement, keyCode: number) => element.dispatchEvent(new KeyboardEvent('keydown', { keyCode, bubbles: true, cancelable: true }));
			const picker = () => mainWindow.document.querySelector<HTMLElement>('.icon-select-box');
			/** Whether the key on the icon button opens the picker, which Escape on its Reset to Default action then closes. */
			const opensPicker = async (keyCode: number) => {
				const openBefore = !!picker();
				key(iconButton, keyCode);
				await timeout(0);
				const opened = picker();
				const reset = opened?.querySelector<HTMLElement>('[aria-label="Reset to Default"]');
				if (reset) {
					key(reset, 27);
					await timeout(0);
				}
				return !openBefore && !!opened && !picker();
			};
			return {
				// What Tab reaches in the Name field, in order
				field: Array.from(nameInput.closest('.monaco-inputbox')!.querySelectorAll<HTMLElement>('[tabindex="0"], input'), element => element === iconButton ? 'icon' : element === colorButton ? 'color' : element === nameInput ? 'name' : element.className),
				icon: describe(iconButton),
				color: describe(colorButton),
				// Moving from one button to the other shows its hover at once, as for any adjacent actions
				hoversShareGroup: hoverGroup(iconButton) !== undefined && hoverGroup(iconButton) === hoverGroup(colorButton),
				rows: Array.from(container.querySelectorAll<HTMLElement>('.session-workspace-editor-row'))
					.filter(row => !row.hidden)
					.map(row => row.querySelector('.session-workspace-editor-label')?.textContent),
				enterOpensPicker: await opensPicker(13),
				spaceOpensPicker: await opensPicker(32),
			};
		};

		assert.deepStrictEqual({
			workspace: await run({ kind: 'edit', workspace: agents }),
			group: await run({ kind: 'group', group: release }),
		}, {
			workspace: {
				field: ['icon', 'color', 'name'],
				icon: { role: 'button', tabindex: '0', hasPopup: 'listbox', label: 'Workspace Icon: project', hover: 'Change Icon' },
				color: { role: 'button', tabindex: '0', hasPopup: 'dialog', label: 'Workspace Color: Green', hover: 'Change Color' },
				hoversShareGroup: true,
				rows: ['Name*', 'Folders*'],
				enterOpensPicker: true,
				spaceOpensPicker: true,
			},
			group: {
				field: ['icon', 'color', 'name'],
				icon: { role: 'button', tabindex: '0', hasPopup: 'listbox', label: 'Group Icon: flame', hover: 'Change Icon' },
				color: { role: 'button', tabindex: '0', hasPopup: 'dialog', label: 'Group Color: Magenta', hover: 'Change Color' },
				hoversShareGroup: true,
				// A group has no folders
				rows: ['Name*'],
				enterOpensPicker: true,
				spaceOpensPicker: true,
			},
		});
	});

	test('the color button opens the colors under it, with the keyboard on the selected one; arrow keys choose a color; a click, Enter or Space on one, Escape, the button again, a press outside or Tab out of them closes them', async () => {
		const { container, widget, calls, instantiationService, save } = createWidget({ kind: 'edit', workspace: agents });
		const contextKeyService = instantiationService.get(IContextKeyService);
		const button = container.querySelector<HTMLElement>('.session-workspace-editor-color-button')!;
		const nameInput = container.querySelector<HTMLInputElement>('.monaco-inputbox input')!;
		const key = (element: Element | null, keyCode: number) => element!.dispatchEvent(new KeyboardEvent('keydown', { keyCode, bubbles: true, cancelable: true }));
		const focused = () => mainWindow.document.activeElement;
		// Keys pressed in the colors that reach the window, where the modal's Escape would close the editor
		let keysOutside = 0;
		const onKey = () => keysOutside++;
		mainWindow.addEventListener('keydown', onKey);
		disposables.add(toDisposable(() => mainWindow.removeEventListener('keydown', onKey)));
		const view = () => {
			const active = focused();
			return {
				open: button.getAttribute('aria-expanded'),
				colors: container.querySelectorAll('.session-workspace-editor-swatch').length > 0,
				// Escape closes the colors, through a keybinding that outranks the editor's modal, only while they show
				escapeClosesColors: !!contextKeyService.getContextKeyValue(SessionWorkspaceEditorColorsVisibleContext.key),
				focus: active === button ? 'button' : active === nameInput ? 'name' : active?.getAttribute('aria-label') ?? active?.tagName,
				color: shownColor(container),
			};
		};
		const steps: Record<string, Partial<ReturnType<typeof view>>> = {};

		key(button, 13);
		steps['Enter on the button'] = view();
		key(focused(), 39);
		// The color chosen saves, also while the colors stay open
		await widget.flush();
		steps['Right Arrow'] = view();
		key(focused(), 27);
		steps.Escape = view();
		key(button, 32);
		key(focused(), 13);
		steps['Space on the button, then Enter on the color'] = view();
		// A click with the pointer: the press moves the keyboard to the button, out of the colors
		const clickWithPointer = () => {
			const from = focused();
			button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
			button.focus();
			from?.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: button }));
			button.click();
		};
		clickWithPointer();
		clickWithPointer();
		steps['clicking the button twice'] = view();
		button.click();
		nameInput.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
		const { open, colors, escapeClosesColors } = view();
		steps['a press in the name'] = { open, colors, escapeClosesColors };
		// Tab, as the browser moves the keyboard, also where focusing fires no events as the window has no focus: the element
		// losing it tells first, while nothing has it, and the next one gets it only if nothing took it meanwhile
		const tab = (to: HTMLElement) => {
			const from = focused() as HTMLElement;
			from.blur();
			from.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: to }));
			if (focused() === mainWindow.document.body) {
				to.focus();
				to.dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: from }));
			}
		};
		button.click();
		tab(container.querySelector<HTMLElement>('.session-workspace-editor-custom-palette')!);
		steps['Tab to the palette'] = view();
		// The palette is the last in the colors
		tab(nameInput);
		steps['Tab out of the colors'] = view();
		pickColor(container, 'Blue');
		steps['clicking Blue'] = view();
		await widget.flush();
		// The colors chosen are saved only on Save, the last one
		const callsBeforeSave = [...calls];
		await save();

		assert.deepStrictEqual({ ...steps, keysOutside, callsBeforeSave, calls }, {
			'Enter on the button': { open: 'true', colors: true, escapeClosesColors: true, focus: 'Green', color: 'Green' },
			// Arrow keys choose a color, as in any group of options, and keep the colors open
			'Right Arrow': { open: 'true', colors: true, escapeClosesColors: true, focus: 'Cyan', color: 'Cyan' },
			'Escape': { open: 'false', colors: false, escapeClosesColors: false, focus: 'button', color: 'Cyan' },
			'Space on the button, then Enter on the color': { open: 'false', colors: false, escapeClosesColors: false, focus: 'button', color: 'Cyan' },
			'clicking the button twice': { open: 'false', colors: false, escapeClosesColors: false, focus: 'button', color: 'Cyan' },
			'a press in the name': { open: 'false', colors: false, escapeClosesColors: false },
			'Tab to the palette': { open: 'true', colors: true, escapeClosesColors: true, focus: 'Choose Custom Color...', color: 'Cyan' },
			'Tab out of the colors': { open: 'false', colors: false, escapeClosesColors: false, focus: 'name', color: 'Cyan' },
			'clicking Blue': { open: 'false', colors: false, escapeClosesColors: false, focus: 'button', color: 'Blue' },
			keysOutside: 0,
			callsBeforeSave: [],
			calls: ['update /user/AgentsWorkspaces/Agents.code-workspace {"color":"terminal.ansiBlue"}'],
		});
	});

	test('the New and Edit dialogs of a workspace, and of a group, are alike but for Create and Save: the same required fields, no error for a missing name, which disables Create and Save and says why to screen readers, and closing discards the changes', async () => {
		const release: ISessionGroup = { id: 'release', name: 'Release', createdAt: 1 };
		const run = async (target: SessionWorkspaceEditorTarget) => {
			const { instantiationService, calls, notices } = createWidget(target, [vscode]);
			const container = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
			disposables.add(toDisposable(() => container.remove()));
			const editor = disposables.add(instantiationService.createInstance(SessionWorkspaceEditor, upcastPartial<IEditorGroup>({})));
			editor.create(container);
			const editorInput = disposables.add(new SessionWorkspaceEditorInput(target, extUriIgnorePathCase));
			await editor.setInput(editorInput, undefined, {}, CancellationToken.None);
			editor.layout(new Dimension(640, 600));
			const input = container.querySelector<HTMLInputElement>('.monaco-inputbox input')!;
			const typeName = (value: string) => {
				input.value = value;
				input.dispatchEvent(new Event('input'));
			};
			// A new workspace or group gets what an existing one has: a folder, which names the workspace, or a name
			if (target.kind === 'new') {
				container.querySelector<HTMLElement>('.session-workspace-editor-add-folder .action-label')!.click();
				await timeout(0);
			} else if (target.kind === 'newGroup') {
				typeName('Release');
			}
			const view = () => ({
				fields: Array.from(container.querySelectorAll<HTMLElement>('.session-workspace-editor-row'), row => row.hidden ? undefined : row.querySelector('.session-workspace-editor-label')?.textContent).filter(label => !!label),
				nameRequired: input.getAttribute('aria-required'),
				invalid: input.getAttribute('aria-invalid'),
				// Sorted, as Windows puts Create and Save first
				buttons: Array.from(container.querySelectorAll('.session-workspace-editor-footer .monaco-button'), button => `${button.textContent}${button.classList.contains('disabled') ? ' (disabled)' : ''}`).sort(),
				reason: container.querySelector('.session-workspace-editor-submit-reason')?.textContent,
			});
			const complete = view();
			typeName('  ');
			const withoutName = view();
			pickColor(container, 'Blue');
			// The editor closes, as Cancel, Close and Escape close it
			editor.clearInput();
			editorInput.dispose();
			await editorInput.whenClosed();
			return { complete, withoutName, calls, notices };
		};
		const alike = (submit: string, fields: string[], reason: string) => ({
			complete: { fields, nameRequired: 'true', invalid: null, buttons: ['Cancel', submit], reason: '' },
			withoutName: { fields, nameRequired: 'true', invalid: null, buttons: ['Cancel', `${submit} (disabled)`], reason },
			calls: [],
			notices: [],
		});

		assert.deepStrictEqual({
			newWorkspace: await run({ kind: 'new' }),
			editWorkspace: await run({ kind: 'edit', workspace: agents }),
			newGroup: await run({ kind: 'newGroup' }),
			editGroup: await run({ kind: 'group', group: release }),
		}, {
			newWorkspace: alike('Create', ['Name*', 'Folders*'], 'A workspace needs a name.'),
			editWorkspace: alike('Save', ['Name*', 'Folders*'], 'A workspace needs a name.'),
			newGroup: alike('Create', ['Name*'], 'A group needs a name.'),
			editGroup: alike('Save', ['Name*'], 'A group needs a name.'),
		});
	});

	test('a custom group saves its name and color on Save, and has no folders', async () => {
		const release: ISessionGroup = { id: 'release', name: 'Release', createdAt: 1, color: 'terminal.ansiMagenta' };
		const { container, widget, calls, typeName, save } = createWidget({ kind: 'group', group: release });
		typeName('Release work');
		await widget.flush();
		pickColor(container, 'Default');
		await widget.flush();
		const callsBeforeSave = [...calls];
		await save();

		assert.deepStrictEqual({
			foldersHidden: Array.from(container.querySelectorAll<HTMLElement>('.session-workspace-editor-row')).find(row => row.querySelector('.session-workspace-editor-label')?.textContent?.startsWith('Folders'))!.hidden,
			// Sorted, as Windows puts Save first
			footer: Array.from(container.querySelectorAll('.session-workspace-editor-footer .monaco-button'), candidate => candidate.textContent).sort(),
			callsBeforeSave,
			calls,
		}, {
			foldersHidden: true,
			footer: ['Cancel', 'Save'],
			callsBeforeSave: [],
			calls: ['renameGroup release Release work', 'setGroupColor release undefined'],
		});
	});

	test('the editor is titled by what it does, New or Edit Workspace or Group, whatever the name typed, and Edit once it created one', async () => {
		const release: ISessionGroup = { id: 'release', name: 'Release', createdAt: 1 };
		const run = async (target: SessionWorkspaceEditorTarget) => {
			const { instantiationService } = createWidget(target, [vscode]);
			const container = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
			disposables.add(toDisposable(() => container.remove()));
			const editor = disposables.add(instantiationService.createInstance(SessionWorkspaceEditor, upcastPartial<IEditorGroup>({ closeEditor: async () => true })));
			editor.create(container);
			const editorInput = disposables.add(new SessionWorkspaceEditorInput(target, extUriIgnorePathCase));
			let labelChanges = 0;
			disposables.add(editorInput.onDidChangeLabel(() => labelChanges++));
			await editor.setInput(editorInput, undefined, {}, CancellationToken.None);
			const input = container.querySelector<HTMLInputElement>('.monaco-inputbox input')!;
			const typeName = (value: string) => {
				input.value = value;
				input.dispatchEvent(new Event('input'));
			};
			const button = (label: string) => Array.from(container.querySelectorAll<HTMLElement>('.monaco-button')).find(candidate => candidate.textContent === label)!;
			const opened = editorInput.getName();
			typeName('Platform');
			const typed = editorInput.getName();
			typeName('');
			const cleared = editorInput.getName();
			let created: string | undefined;
			if (target.kind === 'new' || target.kind === 'newGroup') {
				if (target.kind === 'new') {
					container.querySelector<HTMLElement>('.session-workspace-editor-add-folder .action-label')!.click();
					await timeout(0);
				}
				typeName('Platform');
				button('Create').click();
				await timeout(0);
				created = editorInput.getName();
			}
			editor.clearInput();
			editorInput.dispose();
			await editorInput.whenClosed();
			return { opened, typed, cleared, ...(created === undefined ? {} : { created }), labelChanges };
		};

		assert.deepStrictEqual({
			new: await run({ kind: 'new' }),
			edit: await run({ kind: 'edit', workspace: agents }),
			newGroup: await run({ kind: 'newGroup' }),
			group: await run({ kind: 'group', group: release }),
		}, {
			new: { opened: 'New Workspace', typed: 'New Workspace', cleared: 'New Workspace', created: 'Edit Workspace', labelChanges: 1 },
			edit: { opened: 'Edit Workspace', typed: 'Edit Workspace', cleared: 'Edit Workspace', labelChanges: 0 },
			newGroup: { opened: 'New Group', typed: 'New Group', cleared: 'New Group', created: 'Edit Group', labelChanges: 1 },
			group: { opened: 'Edit Group', typed: 'Edit Group', cleared: 'Edit Group', labelChanges: 0 },
		});
	});

	test('a new group is created only on Create, with its name and color, and has no folders', async () => {
		const { container, widget, calls, typeName, button } = createWidget({ kind: 'newGroup' });
		let closes = 0;
		disposables.add(widget.onDidRequestClose(() => closes++));
		// The group as created
		const applied: string[] = [];
		disposables.add(widget.onDidApplyGroup(group => applied.push(`${group.id} ${group.name}`)));
		const disabledWithoutName = button('Create').classList.contains('disabled');
		typeName('Release');
		pickColor(container, 'Blue');
		await widget.flush();
		const beforeCreate = [...calls];
		button('Create').click();
		await widget.flush();

		assert.deepStrictEqual({
			foldersHidden: Array.from(container.querySelectorAll<HTMLElement>('.session-workspace-editor-row')).find(row => row.querySelector('.session-workspace-editor-label')?.textContent?.startsWith('Folders'))!.hidden,
			disabledWithoutName, beforeCreate, closes, applied, calls,
			// Created, the editor closes with its fields disabled
			nameDisabledAfterCreate: container.querySelector<HTMLInputElement>('.monaco-inputbox input')!.disabled,
		}, {
			foldersHidden: true,
			disabledWithoutName: true,
			beforeCreate: [],
			closes: 1,
			applied: ['created Release'],
			calls: ['createGroup Release', 'setGroupColor created terminal.ansiBlue'],
			nameDisabledAfterCreate: true,
		});
	});

	test('a new group of sessions, in a group, is created with them in it on Create, and not when cancelled', async () => {
		const create = async (choice: 'Create' | 'Cancel') => {
			const { widget, calls, typeName, button } = createWidget({ kind: 'newGroup', sessionIds: ['s1', 's2'], parentId: 'release' });
			typeName('Fixes');
			await widget.flush();
			button(choice).click();
			await widget.flush();
			return calls;
		};

		assert.deepStrictEqual({ created: await create('Create'), cancelled: await create('Cancel') }, {
			created: ['createGroup Fixes +s1 +s2 in release'],
			cancelled: [],
		});
	});

	test('logs creating a workspace or a group, and closing the editor without creating it, with where it was opened and no names or paths', async () => {
		const create = async (target: SessionWorkspaceEditorTarget, choice: 'Create' | 'close') => {
			const { widget, typeName, button, addFolder, actions } = createWidget(target, [vscode]);
			if (target.kind === 'new') {
				addFolder();
				await timeout(0);
			}
			typeName('Secret Name');
			await widget.flush();
			if (choice === 'Create') {
				button('Create').click();
				await widget.flush();
			}
			// The editor closes, also once it created the workspace or group
			await widget.close();
			return actions();
		};

		assert.deepStrictEqual({
			workspace: await create({ kind: 'new', source: 'sessionsList' }, 'Create'),
			cancelled: await create({ kind: 'new', source: 'newMenuOrCommandPalette' }, 'close'),
			group: await create({ kind: 'newGroup', source: 'sessionsList' }, 'Create'),
		}, {
			workspace: [{ action: 'create', kind: 'workspace', source: 'sessionsList', outcome: 'done', errorCode: '', folderCount: 1, nameChanged: false, iconChanged: false, colorChanged: false, foldersChanged: false, defaultFolderChanged: false }],
			cancelled: [{ action: 'create', kind: 'workspace', source: 'newMenuOrCommandPalette', outcome: 'cancelled', errorCode: '', folderCount: 1, nameChanged: false, iconChanged: false, colorChanged: false, foldersChanged: false, defaultFolderChanged: false }],
			group: [{ action: 'create', kind: 'group', source: 'sessionsList', outcome: 'done', errorCode: '', folderCount: 0, nameChanged: false, iconChanged: false, colorChanged: false, foldersChanged: false, defaultFolderChanged: false }],
		});
	});

	test('logs each Save of a workspace, a refused one with its reason, and which of its fields it changed, the folders whatever their order', async () => {
		const folderAction = (container: HTMLElement, label: string) => Array.from(container.querySelectorAll<HTMLElement>('.session-workspace-editor-folder-actions .action-label')).find(candidate => candidate.getAttribute('aria-label') === label)!;
		const refusedThenSaved = async () => {
			const { container, widget, typeName, save, actions, allowUpdates } = createWidget({ kind: 'edit', workspace: agents, source: 'picker' }, [], undefined, new SessionWorkspaceError('The workspace file is read-only.', 'readOnly'));
			typeName('Secret Name');
			pickColor(container, 'Blue');
			await save();
			allowUpdates();
			await save();
			await widget.close();
			return actions();
		};
		const saved = async (change: (container: HTMLElement) => void) => {
			const { container, widget, save, actions } = createWidget({ kind: 'edit', workspace: agents, source: 'sessionsList' });
			change(container);
			await widget.flush();
			await save();
			return actions();
		};

		assert.deepStrictEqual({
			refusedThenSaved: await refusedThenSaved(),
			defaultFolderRemoved: await saved(container => folderAction(container, 'Remove Folder').click()),
			defaultFolderSet: await saved(container => folderAction(container, 'Set as Default').click()),
		}, {
			refusedThenSaved: [
				{ action: 'edit', kind: 'workspace', source: 'picker', outcome: 'failed', errorCode: 'readOnly', folderCount: 2, nameChanged: true, iconChanged: false, colorChanged: true, foldersChanged: false, defaultFolderChanged: false },
				// Closing the editor once saved is no cancel
				{ action: 'edit', kind: 'workspace', source: 'picker', outcome: 'done', errorCode: '', folderCount: 2, nameChanged: true, iconChanged: false, colorChanged: true, foldersChanged: false, defaultFolderChanged: false },
			],
			defaultFolderRemoved: [{ action: 'edit', kind: 'workspace', source: 'sessionsList', outcome: 'done', errorCode: '', folderCount: 1, nameChanged: false, iconChanged: false, colorChanged: false, foldersChanged: true, defaultFolderChanged: true }],
			// The same folders in another order
			defaultFolderSet: [{ action: 'edit', kind: 'workspace', source: 'sessionsList', outcome: 'done', errorCode: '', folderCount: 2, nameChanged: false, iconChanged: false, colorChanged: false, foldersChanged: false, defaultFolderChanged: true }],
		});
	});

	test('an existing workspace or group saves what the user changed, and closes, only on Save or Enter in Name; Cancel and closing the editor discard it', async () => {
		const edit = async (target: SessionWorkspaceEditorTarget, how: 'Save' | 'Enter in Name' | 'Cancel' | 'closing') => {
			const { container, widget, calls, typeName, button } = createWidget(target);
			let closes = 0;
			disposables.add(widget.onDidRequestClose(() => closes++));
			typeName('Platform');
			pickColor(container, 'Blue');
			await widget.flush();
			if (how === 'Enter in Name') {
				container.querySelector('.monaco-inputbox input')!.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, bubbles: true, cancelable: true }));
			} else if (how === 'closing') {
				// As Close and Escape close the editor
				await widget.close();
			} else {
				button(how).click();
			}
			await widget.flush();
			return { closes, calls };
		};
		const each = async (target: SessionWorkspaceEditorTarget) => ({
			save: await edit(target, 'Save'),
			enter: await edit(target, 'Enter in Name'),
			cancel: await edit(target, 'Cancel'),
			closing: await edit(target, 'closing'),
		});
		const saved = (calls: string[]) => ({ closes: 1, calls });
		const discarded = (closes: number) => ({ closes, calls: [] });

		assert.deepStrictEqual({
			workspace: await each({ kind: 'edit', workspace: agents }),
			group: await each({ kind: 'group', group: { id: 'release', name: 'Release', createdAt: 1 } }),
		}, {
			workspace: {
				save: saved(['update /user/AgentsWorkspaces/Agents.code-workspace {"name":"Platform","color":"terminal.ansiBlue"}']),
				enter: saved(['update /user/AgentsWorkspaces/Agents.code-workspace {"name":"Platform","color":"terminal.ansiBlue"}']),
				cancel: discarded(1),
				// The editor already closes
				closing: discarded(0),
			},
			group: {
				save: saved(['renameGroup release Platform', 'setGroupColor release terminal.ansiBlue']),
				enter: saved(['renameGroup release Platform', 'setGroupColor release terminal.ansiBlue']),
				cancel: discarded(1),
				closing: discarded(0),
			},
		});
	});

	test('the editor has unsaved changes only while its fields differ from what it opened with or saved last: looking changes nothing, and undoing an edit undoes it', async () => {
		const run = async (target: SessionWorkspaceEditorTarget, name: string, color: string) => {
			const { container, widget, typeName, addFolder, save } = createWidget(target, [vscode]);
			const changes: Record<string, boolean> = { opened: widget.hasUnsavedChanges };
			openColors(container);
			// The color button again closes the colors, without picking one
			container.querySelector<HTMLElement>('.session-workspace-editor-color-button')!.click();
			changes.looked = widget.hasUnsavedChanges;
			typeName('Platform');
			changes.named = widget.hasUnsavedChanges;
			typeName(name);
			changes.nameUndone = widget.hasUnsavedChanges;
			pickColor(container, 'Blue');
			changes.colored = widget.hasUnsavedChanges;
			pickColor(container, color);
			changes.colorUndone = widget.hasUnsavedChanges;
			if (target.kind === 'new') {
				addFolder();
				await timeout(0);
				changes.withFolder = widget.hasUnsavedChanges;
			} else if (target.kind === 'edit' || target.kind === 'group') {
				typeName('');
				changes.nameCleared = widget.hasUnsavedChanges;
				typeName('Platform');
				await save();
				changes.saved = widget.hasUnsavedChanges;
			}
			return changes;
		};
		const clean = { opened: false, looked: false, named: true, nameUndone: false, colored: true, colorUndone: false };

		assert.deepStrictEqual({
			newWorkspace: await run({ kind: 'new' }, '', 'Default'),
			editWorkspace: await run({ kind: 'edit', workspace: agents }, 'Agents', 'Green'),
			newGroup: await run({ kind: 'newGroup' }, '', 'Default'),
			editGroup: await run({ kind: 'group', group: { id: 'release', name: 'Release', createdAt: 1 } }, 'Release', 'Default'),
		}, {
			newWorkspace: { ...clean, withFolder: true },
			editWorkspace: { ...clean, nameCleared: true, saved: false },
			newGroup: clean,
			editGroup: { ...clean, nameCleared: true, saved: false },
		});
	});

	test('closing the editor with unsaved changes asks once whether to save them, including by Cancel, Close, Escape or a click outside it; Save saves them, or keeps the editor open on the field it still needs', async () => {
		const release: ISessionGroup = { id: 'release', name: 'Release', createdAt: 1 };
		/** Opens the editor in an editor group, as the modal does, whose Close closes it, and Escape and a click outside it close all its editors. */
		const open = async (target: SessionWorkspaceEditorTarget, appearanceEnabled = false) => {
			const context = createWidget(target, [vscode], undefined, undefined, undefined, appearanceEnabled);
			const part = await createEditorPart(context.instantiationService, disposables.add(new DisposableStore()));
			context.instantiationService.stub(IEditorGroupsService, part);
			context.instantiationService.stub(IEditorService, disposables.add(context.instantiationService.createInstance(EditorService, undefined)));
			/** Runs View: Close All Editors, which asks about all editors with unsaved changes, then closes the groups. */
			const closeAll = () => context.instantiationService.invokeFunction(accessor => new CloseAllEditorsAction().run(accessor));
			mainWindow.document.body.appendChild(part.element);
			disposables.add(toDisposable(() => part.element.remove()));
			const group = part.activeGroup;
			const input = disposables.add(new SessionWorkspaceEditorInput(target, extUriIgnorePathCase));
			await group.openEditor(input, { pinned: true });
			const container = (group.activeEditorPane as SessionWorkspaceEditor).getContainer()!;
			const nameInput = container.querySelector<HTMLInputElement>(appearanceEnabled ? '.appearance-editor-name-field input' : '.session-workspace-editor-name-field input')!;
			const typeName = (value: string) => {
				nameInput.value = value;
				nameInput.dispatchEvent(new Event('input'));
			};
			const addFolder = async () => {
				container.querySelector<HTMLElement>('.session-workspace-editor-add-folder .action-label')!.click();
				await timeout(0);
			};
			const button = (label: string) => Array.from(container.querySelectorAll<HTMLElement>('.monaco-button')).find(candidate => candidate.textContent === label && !candidate.closest('[hidden]'))!;
			const focused = () => {
				const active = mainWindow.document.activeElement;
				return active === nameInput ? 'Name' : container.querySelector('.session-workspace-editor-add-folder')?.contains(active) ? 'Add Folder' : 'elsewhere';
			};
			const outcomes = () => context.actions().map(action => (action as { outcome: string }).outcome);
			/** What happened, after which the editor closes, without saving, and lets go of its widget. */
			const result = async () => {
				const state = { asked: [...context.saveConfirms], open: group.contains(input), name: group.contains(input) ? nameInput.value : undefined, calls: [...context.calls] };
				if (group.contains(input)) {
					context.answerSaveConfirm(ConfirmResult.DONT_SAVE);
					await group.closeAllEditors();
				}
				await input.whenClosed();
				return state;
			};
			return { ...context, group, input, typeName, addFolder, button, focused, outcomes, result, closeAll };
		};
		const scenarios = {
			// Opening and closing asks nothing, also a new workspace with nothing typed
			clean: async () => {
				const { group, result } = await open({ kind: 'edit', workspace: agents });
				await group.closeAllEditors();
				return result();
			},
			cleanNew: async () => {
				const { group, result } = await open({ kind: 'new' });
				await group.closeAllEditors();
				return result();
			},
			// Clicking Cancel with no changes closes immediately without asking
			cancelCleanNew: async () => {
				const { group, button, result } = await open({ kind: 'new' });
				const closed = BaseEvent.toPromise(group.onDidCloseEditor);
				button('Cancel').click();
				await closed;
				return result();
			},
			cancelCleanEdit: async () => {
				const { group, button, result } = await open({ kind: 'edit', workspace: agents });
				const closed = BaseEvent.toPromise(group.onDidCloseEditor);
				button('Cancel').click();
				await closed;
				return result();
			},
			// Cancel in the question keeps the editor open, with what the user changed
			keep: async () => {
				const { group, input, typeName, answerSaveConfirm, result } = await open({ kind: 'edit', workspace: agents });
				typeName('Platform');
				answerSaveConfirm(ConfirmResult.CANCEL);
				await group.closeEditor(input);
				return result();
			},
			// Close and Escape at once ask once, and Don't Save discards the changes
			discard: async () => {
				const { group, input, typeName, answerSaveConfirm, result } = await open({ kind: 'edit', workspace: agents });
				typeName('Platform');
				const answer = new DeferredPromise<ConfirmResult>();
				answerSaveConfirm(answer.p);
				const closing = Promise.all([group.closeEditor(input), group.closeAllEditors()]);
				await timeout(0);
				answer.complete(ConfirmResult.DONT_SAVE);
				await closing;
				return result();
			},
			// Cancel in the editor asks whether to save unsaved changes, just as Close and Escape do
			cancelEditKeep: async () => {
				const { typeName, button, answerSaveConfirm, outcomes, result } = await open({ kind: 'edit', workspace: agents });
				typeName('Platform');
				const answer = new DeferredPromise<ConfirmResult>();
				answerSaveConfirm(answer.p);
				button('Cancel').click();
				await timeout(0);
				answer.complete(ConfirmResult.CANCEL);
				await timeout(0);
				const loggedWhileOpen = outcomes();
				return { ...await result(), loggedWhileOpen };
			},
			cancelEditDiscard: async () => {
				const { group, typeName, button, answerSaveConfirm, outcomes, result } = await open({ kind: 'edit', workspace: agents });
				typeName('Platform');
				answerSaveConfirm(ConfirmResult.DONT_SAVE);
				const closed = BaseEvent.toPromise(group.onDidCloseEditor);
				button('Cancel').click();
				await closed;
				const state = await result();
				return { ...state, logged: outcomes() };
			},
			cancelEditSave: async () => {
				const { group, typeName, button, answerSaveConfirm, outcomes, result } = await open({ kind: 'edit', workspace: agents });
				typeName('Platform');
				answerSaveConfirm(ConfirmResult.SAVE);
				const closed = BaseEvent.toPromise(group.onDidCloseEditor);
				button('Cancel').click();
				await closed;
				const state = await result();
				return { ...state, logged: outcomes() };
			},
			cancelNewKeep: async () => {
				const { typeName, addFolder, button, answerSaveConfirm, outcomes, result } = await open({ kind: 'new' });
				typeName('Platform');
				await addFolder();
				const answer = new DeferredPromise<ConfirmResult>();
				answerSaveConfirm(answer.p);
				button('Cancel').click();
				await timeout(0);
				answer.complete(ConfirmResult.CANCEL);
				await timeout(0);
				const loggedWhileOpen = outcomes();
				return { ...await result(), loggedWhileOpen };
			},
			cancelNewDiscard: async () => {
				const { group, typeName, addFolder, button, answerSaveConfirm, outcomes, result } = await open({ kind: 'new' });
				typeName('Platform');
				await addFolder();
				answerSaveConfirm(ConfirmResult.DONT_SAVE);
				const closed = BaseEvent.toPromise(group.onDidCloseEditor);
				button('Cancel').click();
				await closed;
				const state = await result();
				return { ...state, logged: outcomes() };
			},
			cancelNewSave: async () => {
				const { group, typeName, addFolder, button, answerSaveConfirm, outcomes, result } = await open({ kind: 'new' });
				typeName('Platform');
				await addFolder();
				answerSaveConfirm(ConfirmResult.SAVE);
				const closed = BaseEvent.toPromise(group.onDidCloseEditor);
				button('Cancel').click();
				await closed;
				const state = await result();
				return { ...state, logged: outcomes() };
			},
			cancelNewFolderOnlySave: async () => {
				const { group, addFolder, button, answerSaveConfirm, result } = await open({ kind: 'new' });
				await addFolder();
				answerSaveConfirm(ConfirmResult.SAVE);
				const closed = BaseEvent.toPromise(group.onDidCloseEditor);
				button('Cancel').click();
				await closed;
				return result();
			},
			cancelNewSaveWithoutFolder: async () => {
				const { typeName, button, answerSaveConfirm, focused, result } = await open({ kind: 'new' });
				typeName('Platform');
				const answer = new DeferredPromise<ConfirmResult>();
				answerSaveConfirm(answer.p);
				button('Cancel').click();
				await timeout(0);
				answer.complete(ConfirmResult.SAVE);
				await timeout(0);
				const focus = focused();
				return { ...await result(), focused: focus };
			},
			cancelNewGroupDiscard: async () => {
				const { group, typeName, button, answerSaveConfirm, result } = await open({ kind: 'newGroup' });
				typeName('Ops');
				answerSaveConfirm(ConfirmResult.DONT_SAVE);
				const closed = BaseEvent.toPromise(group.onDidCloseEditor);
				button('Cancel').click();
				await closed;
				return result();
			},
			cancelEditGroupKeep: async () => {
				const { typeName, button, answerSaveConfirm, result } = await open({ kind: 'group', group: release });
				typeName('Release work');
				const answer = new DeferredPromise<ConfirmResult>();
				answerSaveConfirm(answer.p);
				button('Cancel').click();
				await timeout(0);
				answer.complete(ConfirmResult.CANCEL);
				await timeout(0);
				return result();
			},
			cancelInlineGroupSave: async () => {
				const { group, typeName, button, answerSaveConfirm, result } = await open({ kind: 'group', group: release }, true);
				typeName('Release work');
				answerSaveConfirm(ConfirmResult.SAVE);
				const closed = BaseEvent.toPromise(group.onDidCloseEditor);
				button('Cancel').click();
				await closed;
				return result();
			},
			save: async () => {
				const { group, typeName, answerSaveConfirm, result } = await open({ kind: 'edit', workspace: agents });
				typeName('Platform');
				answerSaveConfirm(ConfirmResult.SAVE);
				await group.closeAllEditors();
				return result();
			},
			// Save without a name, or without a folder, keeps the editor open on the field it needs, and saves nothing
			saveWithoutName: async () => {
				const { group, typeName, answerSaveConfirm, focused, result } = await open({ kind: 'edit', workspace: agents });
				typeName('');
				answerSaveConfirm(ConfirmResult.SAVE);
				await group.closeAllEditors();
				const focus = focused();
				return { ...await result(), focused: focus };
			},
			saveWithoutFolder: async () => {
				const { group, typeName, answerSaveConfirm, focused, result } = await open({ kind: 'new' });
				typeName('Platform');
				answerSaveConfirm(ConfirmResult.SAVE);
				await group.closeAllEditors();
				const focus = focused();
				return { ...await result(), focused: focus };
			},
			saveGroup: async () => {
				const { group, input, typeName, answerSaveConfirm, result } = await open({ kind: 'group', group: release });
				typeName('Release work');
				answerSaveConfirm(ConfirmResult.SAVE);
				await group.closeEditor(input);
				return result();
			},
			discardNewGroup: async () => {
				const { group, typeName, answerSaveConfirm, result } = await open({ kind: 'newGroup' });
				typeName('Ops');
				answerSaveConfirm(ConfirmResult.DONT_SAVE);
				await group.closeAllEditors();
				return result();
			},
			// Close All Editors asks once too: Don't Save reverts the editor before it closes, which then asks nothing more
			closeAllDiscard: async () => {
				const { typeName, answerSaveConfirm, closeAll, result } = await open({ kind: 'edit', workspace: agents });
				typeName('Platform');
				answerSaveConfirm(ConfirmResult.DONT_SAVE);
				await closeAll();
				return result();
			},
			closeAllSave: async () => {
				const { typeName, answerSaveConfirm, closeAll, result } = await open({ kind: 'group', group: release });
				typeName('Release work');
				answerSaveConfirm(ConfirmResult.SAVE);
				await closeAll();
				return result();
			},
			closeAllCancel: async () => {
				const { typeName, answerSaveConfirm, closeAll, result } = await open({ kind: 'edit', workspace: agents });
				typeName('Platform');
				answerSaveConfirm(ConfirmResult.CANCEL);
				await closeAll();
				return result();
			},
			// Reverting shows the workspace as opened, without discarding what the user changes after, which closing asks about again
			revertThenEdit: async () => {
				const { group, input, typeName, answerSaveConfirm, result } = await open({ kind: 'edit', workspace: agents });
				typeName('Platform');
				await input.revert(group.id);
				const reverted = { name: (group.activeEditorPane as SessionWorkspaceEditor).getContainer()!.querySelector<HTMLInputElement>('.monaco-inputbox input')!.value, asks: input.closeHandler.showConfirm() };
				typeName('Docs');
				answerSaveConfirm(ConfirmResult.CANCEL);
				await group.closeEditor(input);
				return { ...await result(), reverted };
			},
		};
		const results: Record<string, unknown> = {};
		for (const [name, scenario] of Object.entries(scenarios)) {
			results[name] = await scenario();
		}

		const asked = ['Do you want to save the changes you made?'];
		assert.deepStrictEqual(results, {
			clean: { asked: [], open: false, name: undefined, calls: [] },
			cleanNew: { asked: [], open: false, name: undefined, calls: [] },
			cancelCleanNew: { asked: [], open: false, name: undefined, calls: [] },
			cancelCleanEdit: { asked: [], open: false, name: undefined, calls: [] },
			keep: { asked, open: true, name: 'Platform', calls: [] },
			discard: { asked, open: false, name: undefined, calls: [] },
			cancelEditKeep: { asked, open: true, name: 'Platform', calls: [], loggedWhileOpen: [] },
			cancelEditDiscard: { asked, open: false, name: undefined, calls: [], logged: ['cancelled'] },
			cancelEditSave: { asked, open: false, name: undefined, calls: ['update /user/AgentsWorkspaces/Agents.code-workspace {"name":"Platform"}'], logged: ['done'] },
			cancelNewKeep: { asked, open: true, name: 'Platform', calls: [], loggedWhileOpen: [] },
			cancelNewDiscard: { asked, open: false, name: undefined, calls: [], logged: ['cancelled'] },
			cancelNewSave: { asked, open: false, name: undefined, calls: ['create {"name":"Platform","folders":["/work/vscode"]}'], logged: ['done'] },
			cancelNewFolderOnlySave: { asked, open: false, name: undefined, calls: ['create {"name":"vscode","folders":["/work/vscode"]}'] },
			cancelNewSaveWithoutFolder: { asked, open: true, name: 'Platform', calls: [], focused: 'Add Folder' },
			cancelNewGroupDiscard: { asked, open: false, name: undefined, calls: [] },
			cancelEditGroupKeep: { asked, open: true, name: 'Release work', calls: [] },
			cancelInlineGroupSave: { asked, open: false, name: undefined, calls: ['renameGroup release Release work'] },
			save: { asked, open: false, name: undefined, calls: ['update /user/AgentsWorkspaces/Agents.code-workspace {"name":"Platform"}'] },
			saveWithoutName: { asked, open: true, name: '', calls: [], focused: 'Name' },
			saveWithoutFolder: { asked, open: true, name: 'Platform', calls: [], focused: 'Add Folder' },
			saveGroup: { asked, open: false, name: undefined, calls: ['renameGroup release Release work'] },
			discardNewGroup: { asked, open: false, name: undefined, calls: [] },
			closeAllDiscard: { asked, open: false, name: undefined, calls: [] },
			closeAllSave: { asked, open: false, name: undefined, calls: ['renameGroup release Release work'] },
			closeAllCancel: { asked, open: true, name: 'Platform', calls: [] },
			revertThenEdit: { asked, open: true, name: 'Docs', calls: [], reverted: { name: 'Agents', asks: false } },
		});
	});

	test('a group in a modal shorter than its content, as in a short window, keeps its buttons in view under its fields, which scroll', () => {
		const run = (target: SessionWorkspaceEditorTarget) => {
			const { container, widget } = createWidget(target);
			const contentHeight = widget.contentHeight;
			const height = Math.ceil(contentHeight / 2);
			widget.layout(new Dimension(640, height));
			const bottom = container.getBoundingClientRect().top + height;
			const name = container.querySelector<HTMLElement>('.session-workspace-editor-row')!;
			const nameTop = name.getBoundingClientRect().top;
			// A turn of the wheel down, as Chromium sends it, with the legacy delta that the scrollbar reads
			const wheel = new WheelEvent('wheel', { deltaY: 100 });
			Object.defineProperty(wheel, 'wheelDeltaY', { value: -120 });
			container.querySelector('.monaco-scrollable-element')!.dispatchEvent(wheel);
			return {
				buttons: Array.from(container.querySelectorAll('.session-workspace-editor-footer .monaco-button'), button => `${button.textContent}${button.getBoundingClientRect().bottom <= bottom ? '' : ' (out of view)'}`),
				fieldsScrolled: name.getBoundingClientRect().top < nameTop,
				// The modal fits the content again once the window has room for it
				fitsAgain: widget.contentHeight === contentHeight,
			};
		};

		assert.deepStrictEqual({
			newGroup: run({ kind: 'newGroup' }),
			group: run({ kind: 'group', group: { id: 'release', name: 'Release', createdAt: 1 } }),
		}, {
			newGroup: { buttons: isWindows ? ['Create', 'Cancel'] : ['Cancel', 'Create'], fieldsScrolled: true, fitsAgain: true },
			group: { buttons: isWindows ? ['Save', 'Cancel'] : ['Cancel', 'Save'], fieldsScrolled: true, fitsAgain: true },
		});
	});

	test('the input is a modal fitted to its content, titled Edit Workspace once it created its workspace, and matches its workspace across renames', () => {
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
			newName: 'New Workspace', name: 'Edit Workspace', modal: true,
			options: { alwaysModal: true, canMoveToEditorArea: false, canMaximize: false, compactHeader: true, fitToContent: true },
			matchesRenamed: true, matchesOther: false, matchesOtherCase: true, newMatchesNew: false,
		});
	});

	test('Remove Workspace removes it as chosen, then moves its sessions to their folders; failures show no raw error', async () => {
		const run = async (choice: boolean | undefined, { removeError, detachError, pendingRename, renameWhileAsked, keptOpen }: { removeError?: Error; detachError?: Error; pendingRename?: boolean; renameWhileAsked?: boolean; keptOpen?: boolean } = {}) => {
			const instantiationService = workbenchInstantiationService(undefined, disposables);
			const calls: string[] = [];
			let current: IRecentSessionWorkspace = { ...agents, previousUris: [URI.file('/user/AgentsWorkspaces/Old.code-workspace')] };
			// An open editor whose rename is still being saved, which moves the workspace to another file
			const input = new SessionWorkspaceEditorInput({ kind: 'edit', workspace: current }, extUriIgnorePathCase);
			const rename = new DeferredPromise<void>();
			const workspacesService = new TestSessionWorkspacesService([current], true, {
				removeWorkspace: async (uri, options) => {
					calls.push(`remove ${uri.path} deleteFile=${options?.deleteFile}`);
					if (removeError) {
						throw removeError;
					}
				},
			});
			if (pendingRename) {
				input.trackApply(rename.p.then(() => {
					calls.push('renamed');
					current = { ...current, uri: URI.file('/user/AgentsWorkspaces/Agents 2.code-workspace'), name: 'Agents 2', previousUris: [agents.uri, ...current.previousUris!] };
					workspacesService.managedWorkspaces.set([current], undefined);
				}));
			}
			instantiationService.stub(ISessionWorkspacesService, workspacesService);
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
						workspacesService.managedWorkspaces.set([current], undefined);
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
				getEditors: () => pendingRename || renameWhileAsked || keptOpen ? [{ editor: input, groupId: 0 }] : [],
				closeEditors: async editors => {
					calls.push(`close ${editors.length}`);
					// The user cancels saving the editor's changes, which keeps it open
					if (keptOpen) {
						return;
					}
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
			keptOpen: await run(true, { keptOpen: true }),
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
			// An editor kept open, as when the user cancels saving its changes, keeps the workspace
			keptOpen: ['close 1'],
		});
	});

	test('Remove offers to delete the workspace file only when there is one, and says when the file is the user\'s own', async () => {
		const prompt = async (workspace: IRecentSessionWorkspace) => {
			const instantiationService = workbenchInstantiationService(undefined, disposables);
			let shown: { buttons: string[] | undefined; detail: string | undefined } | undefined;
			instantiationService.stub(ISessionWorkspacesService, new TestSessionWorkspacesService([workspace]));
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
			// A workspace whose file is gone has none to delete
			missingFile: await prompt({ ...agents, missing: true }),
		}, {
			owned: { buttons: ['&&Remove Workspace', '&&Delete Workspace and File'], detail: 'Its sessions are kept and listed by their folders. Delete Workspace and File also moves its workspace file to the trash.' },
			usersFile: { buttons: ['&&Remove Workspace', '&&Delete Workspace and Its File'], detail: `Its sessions are kept and listed by their folders. Delete Workspace and Its File also moves your workspace file ${home}/work/agents.code-workspace to the trash.` },
			missingFile: { buttons: ['&&Remove Workspace'], detail: 'Its sessions are kept and listed by their folders.' },
		});
	});

	test('logs removing a workspace, or deleting it with its file, with where Remove was run, and a cancel of its dialog', async () => {
		const remove = async (choice: boolean | undefined) => {
			const instantiationService = workbenchInstantiationService(undefined, disposables);
			const telemetryService = new WorkspaceActionTelemetryService();
			instantiationService.stub(ITelemetryService, telemetryService);
			instantiationService.stub(ISessionWorkspacesService, new TestSessionWorkspacesService([agents]));
			instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({ detachSessionsFromWorkspace: async () => { } }));
			instantiationService.stub(IDialogService, upcastPartial<IDialogService>({ prompt: async () => ({ result: choice }) as never }));
			instantiationService.stub(IEditorService, upcastPartial<IEditorService>({ getEditors: () => [] }));
			await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(REMOVE_SESSION_WORKSPACE_COMMAND_ID)!.handler(accessor, agents.uri, 'picker'));
			return telemetryService.actions;
		};

		assert.deepStrictEqual({ deleted: await remove(true), cancelled: await remove(undefined) }, {
			deleted: [{ action: 'delete', kind: 'workspace', source: 'picker', outcome: 'done', errorCode: '', folderCount: 2, nameChanged: false, iconChanged: false, colorChanged: false, foldersChanged: false, defaultFolderChanged: false }],
			cancelled: [{ action: 'remove', kind: 'workspace', source: 'picker', outcome: 'cancelled', errorCode: '', folderCount: 2, nameChanged: false, iconChanged: false, colorChanged: false, foldersChanged: false, defaultFolderChanged: false }],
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

	test('the Groups header offers New Group... inline only, as the Workspaces header offers New Workspace...', () => {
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
			groups: [`toolbar ${NEW_SESSION_GROUP_COMMAND_ID}`],
			workspaces: [`toolbar ${NEW_SESSION_WORKSPACE_COMMAND_ID}`],
		});
	});

	test('Chat New offers New Workspace only with the editor sessions list, the workspace editor, workspaces and Chat enabled', () => {
		const contextKeyService = disposables.add(new ContextKeyService(new TestConfigurationService()));
		const list = EditorWindowSessionsContext.bindTo(contextKeyService);
		const editor = SessionWorkspaceEditorAvailableContext.bindTo(contextKeyService);
		const workspaces = SessionWorkspacesEnabledContext.bindTo(contextKeyService);
		const chat = ChatContextKeys.enabled.bindTo(contextKeyService);
		list.set(true);
		editor.set(true);
		workspaces.set(true);
		chat.set(true);
		const items = () => MenuRegistry.getMenuItems(MenuId.ChatNewMenu)
			.filter(isIMenuItem)
			.filter(item => item.command.id === NEW_SESSION_WORKSPACE_COMMAND_ID && contextKeyService.contextMatchesRules(item.when))
			.map(item => `${item.group} ${item.command.id}`);
		const on = items();
		list.set(false);
		const listOff = items();
		list.set(true);
		editor.set(false);
		const editorOff = items();
		editor.set(true);
		workspaces.set(false);
		const workspacesOff = items();
		workspaces.set(true);
		chat.set(false);

		assert.deepStrictEqual({ on, listOff, editorOff, workspacesOff, chatOff: items() }, {
			on: [`3_workspace ${NEW_SESSION_WORKSPACE_COMMAND_ID}`],
			listOff: [],
			editorOff: [],
			workspacesOff: [],
			chatOff: [],
		});
	});

	test('New Workspace... opens a new session in the workspace it created, as a workspace\'s New Session does, whatever the window showed, unless the workspace picker selects it itself, reveals it in the sessions list, and does nothing when cancelled', async () => {
		const run = async (created: IRecentSessionWorkspace | undefined, arg?: unknown) => {
			const instantiationService = workbenchInstantiationService(undefined, disposables);
			const opened: string[] = [];
			const revealed: string[] = [];
			let source: string | undefined;
			// Where the window opens it: the Agents window in its new-session view, an editor window in its composer
			instantiationService.stub(ISessionsNavigationService, upcastPartial<ISessionsNavigationService>({
				openNewSessionInWorkspace: async (workspace, like) => {
					opened.push(`${workspace.uri.path} ${workspace.name} ${workspace.folders.map(folder => folder.path).join(',')} like ${like?.sessionId}`);
				},
			}));
			// The sessions list of the window, which shows the workspace among the others
			const sessionsView = upcastPartial<SessionsView>({ sessionsControl: upcastPartial<SessionsList>({ revealWorkspace: uri => { revealed.push(uri.path); return true; } }) });
			instantiationService.stub(IViewsService, upcastPartial<IViewsService>({ getViewWithId: <T>() => sessionsView as T }));
			instantiationService.stub(ISessionsViewLocator, upcastPartial<ISessionsViewLocator>({ getEmbeddedView: () => undefined }));
			// The editor creates the workspace, or is closed without, and closes
			instantiationService.stub(IEditorService, upcastPartial<IEditorService>({
				openEditor: async input => {
					source = (input as SessionWorkspaceEditorInput).target.source;
					if (created) {
						(input as SessionWorkspaceEditorInput).didApply(created);
					}
					(input as SessionWorkspaceEditorInput).dispose();
					return undefined;
				},
			}));
			const workspace = await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(NEW_SESSION_WORKSPACE_COMMAND_ID)!.handler(accessor, arg));
			return { source, opened, revealed, returned: (workspace as IRecentSessionWorkspace | undefined)?.name };
		};
		// A workspace of one folder has no workspace file: it is the folder
		const notes = URI.file('/work/notes');
		const openedAgents = `${agents.uri.path} Agents ${agents.folders.map(folder => folder.path).join(',')} like undefined`;

		assert.deepStrictEqual({
			severalFolders: await run(agents),
			oneFolder: await run({ uri: notes, name: 'Notes', folders: [notes], owned: true }),
			// The Workspaces header's +, which passes its section
			workspacesHeader: await run(agents, { id: WORKSPACES_SECTION_ID, sessions: [] }),
			picker: await run(agents, { source: 'picker', openNewSession: false } satisfies INewSessionWorkspaceOptions),
			cancelled: await run(undefined),
		}, {
			severalFolders: { source: 'newMenuOrCommandPalette', opened: [openedAgents], revealed: [agents.uri.path], returned: 'Agents' },
			oneFolder: { source: 'newMenuOrCommandPalette', opened: ['/work/notes Notes /work/notes like undefined'], revealed: ['/work/notes'], returned: 'Notes' },
			workspacesHeader: { source: 'sessionsList', opened: [openedAgents], revealed: [agents.uri.path], returned: 'Agents' },
			picker: { source: 'picker', opened: [], revealed: [agents.uri.path], returned: 'Agents' },
			cancelled: { source: 'newMenuOrCommandPalette', opened: [], revealed: [], returned: undefined },
		});
	});

	test('Open in Editor Window of a row opens a workspace file as a workspace and a folder as a folder, in a new window, through Open in Editor', async () => {
		const opened: unknown[] = [];
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		// The rows' workspaces are not known to the workspaces service: they open as themselves
		instantiationService.stub(ISessionWorkspacesService, new TestSessionWorkspacesService());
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

	test('Open in Editor opens a new editor window on the workspace file, and refuses a missing workspace', async () => {
		const open = async (workspace: IRecentSessionWorkspace) => {
			const instantiationService = workbenchInstantiationService(undefined, disposables);
			const opened: (string | { toOpen: string[]; forceNewWindow: boolean | undefined })[] = [];
			instantiationService.stub(ISessionWorkspacesService, new TestSessionWorkspacesService([workspace]));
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
			missingFile: await open({ ...agents, missing: true }),
			// An editor window opens only a workspace on this computer
			remoteFile: await open({ ...agents, uri: URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+host', path: '/ws/remote.code-workspace' }), folders: [remoteFolder] }),
			remoteFolder: await open({ ...agents, uri: remoteFolder, folders: [remoteFolder], owned: false }),
		}, {
			file: [{ toOpen: ['workspace /user/AgentsWorkspaces/Agents.code-workspace'], forceNewWindow: true }],
			missingFile: ['info The workspace file of \'Agents\' is missing. Edit the workspace to repair it, or remove it.'],
			remoteFile: [],
			remoteFolder: [],
		});
	});

	test('Open in Editor offers only workspaces on this computer whose file is not missing', async () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const offered: string[] = [];
		const remoteFolder = URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+host', path: '/work/remote' });
		instantiationService.stub(ISessionWorkspacesService, new TestSessionWorkspacesService([agents, { ...agents, uri: URI.file('/work/gone.code-workspace'), name: 'Gone', missing: true }, { ...agents, uri: remoteFolder, folders: [remoteFolder], name: 'Remote', owned: false }]));
		instantiationService.stub(IQuickInputService, upcastPartial<IQuickInputService>({
			pick: (async (items: readonly IQuickPickItem[]) => {
				offered.push(...items.map(item => item.label));
				return undefined;
			}) as IQuickInputService['pick'],
		}));
		await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(OPEN_SESSION_WORKSPACE_IN_EDITOR_COMMAND_ID)!.handler(accessor));
		assert.deepStrictEqual(offered, ['Agents']);
	});

	test('the draft compares folders in their order, with the comparer it is given', () => {
		const ignoreCase = (a: URI, b: URI) => extUriIgnorePathCase.isEqual(a, b);
		const otherCaseVscode = URI.file('/WORK/VSCODE');
		const applied = { name: 'Agents', folders: [vscode, docs] };
		const reordered = new SessionWorkspaceDraftModel({ name: 'Agents', folders: [docs, vscode] }, true, isEqual);
		const otherCase = new SessionWorkspaceDraftModel({ name: 'Agents', folders: [otherCaseVscode, docs] }, true, ignoreCase);
		const rebased = new SessionWorkspaceDraftModel(applied, true, isEqual);
		const rebasedChanged = rebased.rebase(applied, { ...applied, folders: [docs, vscode] });

		assert.deepStrictEqual({
			reorderedUpdate: reordered.getUpdate(applied)?.folders?.map(folder => folder.path),
			reorderedHasChanges: reordered.hasChanges(applied),
			otherCaseUpdate: otherCase.getUpdate(applied),
			otherCaseHasChanges: otherCase.hasChanges(applied),
			otherCaseWithCase: new SessionWorkspaceDraftModel({ name: 'Agents', folders: [otherCaseVscode, docs] }, true, isEqual).hasChanges(applied),
			rebased: { changed: rebasedChanged, folders: rebased.folders.map(folder => folder.path) },
		}, {
			reorderedUpdate: ['/work/vscode-docs', '/work/vscode'],
			reorderedHasChanges: true,
			otherCaseUpdate: undefined,
			otherCaseHasChanges: false,
			otherCaseWithCase: true,
			rebased: { changed: true, folders: ['/work/vscode-docs', '/work/vscode'] },
		});
	});
});

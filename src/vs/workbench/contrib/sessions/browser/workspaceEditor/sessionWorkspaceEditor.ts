/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/sessionWorkspaceEditor.css';
import * as DOM from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { ActionViewItem, IActionViewItemOptions } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { HoverStyle, IHoverLifecycleOptions } from '../../../../../base/browser/ui/hover/hover.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { InputBox, MessageType } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { DomScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { ITableRenderer, ITableVirtualDelegate } from '../../../../../base/browser/ui/table/table.js';
import { Action, IAction } from '../../../../../base/common/actions.js';
import { RunOnceScheduler, Sequencer } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Color } from '../../../../../base/common/color.js';
import { Emitter } from '../../../../../base/common/event.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { mnemonicButtonLabel } from '../../../../../base/common/labels.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../base/common/observable.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { basename } from '../../../../../base/common/resources.js';
import { ScrollbarVisibility } from '../../../../../base/common/scrollable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKey, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService, IOpenContextView } from '../../../../../platform/contextview/browser/contextView.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { WorkbenchTable } from '../../../../../platform/list/browser/listService.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { defaultButtonStyles, defaultInputBoxStyles, getListStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { asCssVariable } from '../../../../../platform/theme/common/colorUtils.js';
import { editorBackground, foreground } from '../../../../../platform/theme/common/colorRegistry.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { getAppearanceIconKind } from '../../../../common/appearanceCustomization/appearanceValue.js';
import { IEditorOpenContext } from '../../../../common/editor.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { IconPicker } from '../../../../services/userDataProfile/browser/iconPicker.js';
import { AccessibilityVerbositySettingId } from '../../../accessibility/browser/accessibilityConfiguration.js';
import { AccessibilityCommandId } from '../../../accessibility/common/accessibilityCommands.js';
import { SessionWorkspaceEditorColorsVisibleContext, SessionWorkspaceEditorFocusedContext, SessionWorkspaceEditorIsGroupContext } from '../../common/contextkeys.js';
import { ISessionGroup, ISessionGroupsService } from '../sessionGroupsService.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService, SessionWorkspaceError } from '../../../../services/sessions/common/sessionWorkspaces.js';
import { getSessionWorkspaceColors, getSessionWorkspaceCssColor, getSessionWorkspaceIcon, isCustomSessionWorkspaceColor, ISessionWorkspaceColor } from '../../../../services/sessions/common/sessionWorkspaceAppearance.js';
import { AppearanceCustomizationSettings } from '../../../../browser/appearanceCustomization/appearanceCustomizationModel.js';
import { ISessionWorkspaceDraft, SessionWorkspaceDraftModel } from './sessionWorkspaceDraft.js';
import { SessionWorkspaceEditorInput, SessionWorkspaceEditorTarget } from './sessionWorkspaceEditorInput.js';
import { REMOVE_SESSION_WORKSPACE_COMMAND_ID } from './sessionWorkspaceEditorCommands.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';

/**
 * The folders table draws no selection, focus or hover fill of its own, as the Profiles editor's tables, but keeps the
 * list's focus and hover outlines, so a row with the keyboard on it shows.
 */
const folderTableStyles = getListStyles({
	listActiveSelectionBackground: editorBackground,
	listActiveSelectionForeground: foreground,
	listFocusAndSelectionBackground: editorBackground,
	listFocusAndSelectionForeground: foreground,
	listFocusBackground: editorBackground,
	listFocusForeground: foreground,
	listHoverForeground: foreground,
	listHoverBackground: editorBackground,
	listInactiveSelectionBackground: editorBackground,
	listInactiveSelectionForeground: foreground,
	listInactiveFocusBackground: editorBackground,
	treeIndentGuidesStroke: undefined,
	treeInactiveIndentGuidesStroke: undefined,
	tableOddRowsBackgroundColor: editorBackground,
});

/** The width that the editor's content prefers, which the modal fits. */
export const SESSION_WORKSPACE_EDITOR_WIDTH = 640;
/** How long the editor waits for the user to stop typing a name before it renames the workspace, and its file. */
const NAME_APPLY_DELAY = 750;
/** The last custom color the user picked, which the custom swatch offers while a workspace has another color. */
const LAST_CUSTOM_COLOR_STORAGE_KEY = 'sessions.workspaceEditor.lastCustomColor';
const FOLDER_ROW_HEIGHT = 24;
const FOLDER_HEADER_HEIGHT = 30;
/** The share of the table's width the Name column takes; Path takes the rest, after the actions. */
const FOLDER_NAME_COLUMN_PERCENTAGE = 30;
/** The cells' padding on each side, which the CSS gives `.monaco-table-td`. */
const FOLDER_CELL_PADDING = 4;
const SET_DEFAULT_FOLDER_ACTION_ID = 'workspaceEditor.setDefaultFolder';
const REMOVE_FOLDER_ACTION_ID = 'workspaceEditor.removeFolder';

/** The fields of a workspace that the editor edits. */
function toDraft(workspace: IRecentSessionWorkspace): ISessionWorkspaceDraft {
	return { name: workspace.name, folders: workspace.folders, icon: workspace.icon, color: workspace.color };
}

/** A folder of the workspace, a row of the folders table. */
interface IFolderRow {
	readonly folder: URI;
	readonly isDefault: boolean;
	/** Whether the row offers Set as Default: any folder but the default. */
	readonly canSetDefault: boolean;
	/** Whether the folder can be removed: a workspace keeps at least one folder once it exists. */
	readonly canRemove: boolean;
}

/** What the folders table's actions do, which the widget owns. */
interface IFolderRowActions {
	setDefault(folder: URI): void;
	remove(folder: URI): void;
}

interface IFolderNameTemplate {
	readonly name: HTMLElement;
	readonly tag: HTMLElement;
	readonly disposables: DisposableStore;
}

/** The folder's name, with the default folder's tag right after it. */
class FolderNameColumnRenderer implements ITableRenderer<IFolderRow, IFolderNameTemplate> {
	static readonly TEMPLATE_ID = 'name';
	readonly templateId = FolderNameColumnRenderer.TEMPLATE_ID;

	constructor(private readonly hoverService: IHoverService) { }

	renderTemplate(container: HTMLElement): IFolderNameTemplate {
		const element = DOM.append(container, DOM.$('.session-workspace-editor-name'));
		const name = DOM.append(element, DOM.$('span.session-workspace-editor-name-label'));
		const tag = DOM.append(element, DOM.$('span.session-workspace-editor-default-tag', { 'aria-hidden': 'true' }, localize('workspaceEditor.default', "Default")));
		const disposables = new DisposableStore();
		// The full name, which a narrow column truncates
		disposables.add(this.hoverService.setupDelayedHover(name, () => ({ content: name.textContent ?? '' })));
		return { name, tag, disposables };
	}

	renderElement(row: IFolderRow, _index: number, template: IFolderNameTemplate): void {
		template.name.textContent = basename(row.folder);
		template.tag.hidden = !row.isDefault;
	}

	disposeTemplate(template: IFolderNameTemplate): void {
		template.disposables.dispose();
	}
}

interface IFolderPathTemplate {
	readonly path: HTMLElement;
	/** The full path, with the computer a remote folder is on, which the hover shows. */
	hover: string;
	readonly disposables: DisposableStore;
}

class FolderPathColumnRenderer implements ITableRenderer<IFolderRow, IFolderPathTemplate> {
	static readonly TEMPLATE_ID = 'path';
	readonly templateId = FolderPathColumnRenderer.TEMPLATE_ID;

	constructor(private readonly labelService: ILabelService, private readonly hoverService: IHoverService) { }

	/** The computer that the folder is on: its remote host, or Local. */
	getHostLabel(folder: URI): string {
		return folder.authority ? this.labelService.getHostLabel(folder.scheme, folder.authority) || folder.authority : localize('workspaceEditor.localHost', "Local");
	}

	renderTemplate(container: HTMLElement): IFolderPathTemplate {
		const element = DOM.append(container, DOM.$('.session-workspace-editor-path'));
		const path = DOM.append(element, DOM.$('span.session-workspace-editor-path-label'));
		const disposables = new DisposableStore();
		const template: IFolderPathTemplate = { path, hover: '', disposables };
		disposables.add(this.hoverService.setupDelayedHover(path, () => ({ content: template.hover })));
		return template;
	}

	renderElement(row: IFolderRow, _index: number, template: IFolderPathTemplate): void {
		const label = this.labelService.getUriLabel(row.folder, { relative: false });
		template.path.textContent = label;
		// The table does not show the computer a folder is on; the hover does, for a remote folder
		template.hover = row.folder.authority ? localize('workspaceEditor.folderOnHost', "{0} on {1}", label, this.getHostLabel(row.folder)) : label;
	}

	disposeTemplate(template: IFolderPathTemplate): void {
		template.disposables.dispose();
	}
}

/** Set as Default: a text action drawn as a pill, which its label's class styles. */
class SetDefaultFolderActionViewItem extends ActionViewItem {
	constructor(action: IAction, options: IActionViewItemOptions) {
		super(undefined, action, { ...options, icon: false, label: true });
	}

	override render(container: HTMLElement): void {
		super.render(container);
		this.label?.classList.add('session-workspace-editor-set-default');
	}
}

interface IFolderActionsTemplate {
	readonly actionBar: ActionBar;
	readonly elementDisposables: DisposableStore;
	readonly disposables: DisposableStore;
}

class FolderActionsColumnRenderer implements ITableRenderer<IFolderRow, IFolderActionsTemplate> {
	static readonly TEMPLATE_ID = 'actions';
	readonly templateId = FolderActionsColumnRenderer.TEMPLATE_ID;

	constructor(private readonly actions: IFolderRowActions) { }

	/** The bar of a folder's actions, which the widget also measures the column's width with. */
	static createActionBar(container: HTMLElement): ActionBar {
		return new ActionBar(container, {
			actionViewItemProvider: (action, options) => action.id === SET_DEFAULT_FOLDER_ACTION_ID ? new SetDefaultFolderActionViewItem(action, options) : undefined,
		});
	}

	renderTemplate(container: HTMLElement): IFolderActionsTemplate {
		const disposables = new DisposableStore();
		const actionBar = disposables.add(FolderActionsColumnRenderer.createActionBar(DOM.append(container, DOM.$('.session-workspace-editor-folder-actions'))));
		return { actionBar, elementDisposables: disposables.add(new DisposableStore()), disposables };
	}

	renderElement(row: IFolderRow, _index: number, template: IFolderActionsTemplate): void {
		template.elementDisposables.clear();
		template.actionBar.clear();
		if (row.canSetDefault) {
			template.actionBar.push(template.elementDisposables.add(new Action(SET_DEFAULT_FOLDER_ACTION_ID, localize('workspaceEditor.setDefault', "Set as Default"), undefined, true, async () => this.actions.setDefault(row.folder))), { icon: false, label: true });
		}
		const remove = template.elementDisposables.add(new Action(REMOVE_FOLDER_ACTION_ID, localize('workspaceEditor.removeFolder', "Remove Folder"), ThemeIcon.asClassName(Codicon.closeSmall), row.canRemove, async () => this.actions.remove(row.folder)));
		if (!row.canRemove) {
			remove.tooltip = localize('workspaceEditor.removeLastFolder', "Remove Folder (a workspace needs at least one folder)");
		}
		template.actionBar.push(remove, { icon: true, label: false });
	}

	disposeTemplate(template: IFolderActionsTemplate): void {
		template.disposables.dispose();
	}
}

/**
 * The Workspace editor's contents, as the Profiles editor shows a profile: the workspace's Name, with its Icon and Color
 * at the start of the Name field, and Folders. Changes to an existing workspace apply as the user makes them, while it is
 * valid: it has a name and a folder. A new workspace is created once the user chooses Create.
 */
export class SessionWorkspaceEditorWidget extends Disposable {

	private readonly _onDidChangeContentHeight = this._register(new Emitter<void>());
	/** Fires when the content's height, which {@link contentHeight} measures, may have changed, such as with its folders. */
	readonly onDidChangeContentHeight = this._onDidChangeContentHeight.event;

	private readonly _onDidRequestClose = this._register(new Emitter<void>());
	/** Fires when the user is done with a new workspace: created it, or cancelled. */
	readonly onDidRequestClose = this._onDidRequestClose.event;

	private readonly _onDidApply = this._register(new Emitter<IRecentSessionWorkspace>());
	/** Fires with the workspace as applied, also when the editor created it. */
	readonly onDidApply = this._onDidApply.event;

	private readonly _onDidApplyGroup = this._register(new Emitter<ISessionGroup>());
	/** Fires with the group as the editor saved it, also when the editor created it. */
	readonly onDidApplyGroup = this._onDidApplyGroup.event;

	private readonly model: SessionWorkspaceDraftModel;
	/** The custom color that the system's color panel previews until the user picks it. */
	private previewColor: string | undefined;
	/** The workspace as last applied, `undefined` until a new workspace is created. */
	private workspace: IRecentSessionWorkspace | undefined;
	private applied: ISessionWorkspaceDraft | undefined;
	/** The workspace as the save in progress writes it, which the workspace it publishes meanwhile is compared with. */
	private saving: ISessionWorkspaceDraft | undefined;
	private readonly applies = new Sequencer();
	/** Whether the editor creates a new workspace or group once the user chooses Create, rather than applying changes as made. */
	private readonly isNew: boolean;
	/** Whether the editor edits a custom group's name, icon and color, in place of a workspace's; a group has no folders. */
	private readonly isGroup: boolean;
	/** The custom group the editor edits, `undefined` until a new group is created. */
	private groupId: string | undefined;
	/** The sessions and the parent of a new group, which it is created with. */
	private readonly newGroup: { readonly sessionIds?: readonly string[]; readonly parentId?: string } | undefined;
	/** Whether a new workspace or group is to be created, as the user chose Create. */
	private createRequested = false;
	/** Whether the workspace is being created, which disables Create and Cancel. Closing the editor still creates it. */
	private creating = false;
	private readonly createButton: Button | undefined;
	private readonly cancelButton: Button | undefined;
	/** Why Create is disabled, for screen readers: what the workspace still needs. */
	private readonly createReason: HTMLElement | undefined;
	private readonly nameApply = this._register(new RunOnceScheduler(() => this.apply(), NAME_APPLY_DELAY));
	private readonly iconPicker: IconPicker;
	/** Shows the color the workspace has, which a change made elsewhere can set. */
	private updateColors: () => void = () => { };

	private readonly scrollable: DomScrollableElement;
	private readonly body: HTMLElement;
	/** Says that the workspace's file is missing, and offers to recreate it or remove the workspace. */
	private readonly missingNotice: HTMLElement;
	private readonly missingMessage: HTMLElement;
	/** Recreate File, which the notice offers only for a file that is gone, not for one that cannot be read. */
	private readonly recreateButton: Button;
	private readonly nameInput: InputBox;
	/** What the name still needs, under the Name field. */
	private readonly nameMessage: HTMLElement;
	private readonly iconButton: HTMLElement;
	/** The color button, after the icon in the Name field, which opens the colors. */
	private readonly colorButton: HTMLElement;
	/** The colors, which show in a popup under the color button while it is open. */
	private readonly colors: HTMLElement;
	private readonly colorInput: HTMLInputElement;
	private readonly colorDisposables = this._register(new DisposableStore());
	private colorsPopup: IOpenContextView | undefined;
	/** Whether the colors show, which takes Escape from the editor's modal. */
	private readonly colorsVisible: IContextKey<boolean>;
	/** Moves the keyboard to the selected color. */
	private focusColor: () => void = () => { };
	private readonly foldersTable: WorkbenchTable<IFolderRow>;
	private readonly addFolderButton: Button;
	private readonly foldersMessage: HTMLElement;
	private readonly tableContainer: HTMLElement;
	/** Row actions as wide as a row's widest, Set as Default and Remove Folder, which the actions column is measured by. */
	private readonly folderActionsProbe: HTMLElement;
	private folderActionsWidth = 0;
	private readonly _onDidChangeFolderActionsWidth = this._register(new Emitter<void>());

	constructor(
		container: HTMLElement,
		target: SessionWorkspaceEditorTarget,
		@ISessionWorkspacesService private readonly workspacesService: ISessionWorkspacesService,
		@ISessionGroupsService private readonly groupsService: ISessionGroupsService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@ILabelService private readonly labelService: ILabelService,
		@IHoverService private readonly hoverService: IHoverService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILogService private readonly logService: ILogService,
		@IThemeService private readonly themeService: IThemeService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IStorageService private readonly storageService: IStorageService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@ICommandService private readonly commandService: ICommandService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		this.colorsVisible = SessionWorkspaceEditorColorsVisibleContext.bindTo(contextKeyService);
		const isEqual = (a: URI, b: URI) => uriIdentityService.extUri.isEqual(a, b);
		const initial: ISessionWorkspaceDraft = target.kind === 'edit'
			? toDraft(target.workspace)
			: target.kind === 'group'
				? { name: target.group.name, folders: [], icon: target.group.icon, color: target.group.color }
				: { name: '', folders: [] };
		this.model = new SessionWorkspaceDraftModel(initial, target.kind !== 'new', isEqual);
		if (target.kind === 'edit') {
			this.workspace = target.workspace;
			this.applied = this.model.draft;
		} else if (target.kind === 'group') {
			this.groupId = target.group.id;
			this.applied = this.model.draft;
		}
		this.newGroup = target.kind === 'newGroup' ? target : undefined;
		this.isNew = target.kind === 'new' || target.kind === 'newGroup';
		this.isGroup = target.kind === 'group' || target.kind === 'newGroup';
		this.iconPicker = this._register(instantiationService.createInstance(IconPicker));

		const body = this.body = DOM.$('.session-workspace-editor-body');
		this.scrollable = this._register(new DomScrollableElement(body, { horizontal: ScrollbarVisibility.Hidden, vertical: ScrollbarVisibility.Auto }));
		DOM.append(container, DOM.append(DOM.$('.session-workspace-editor'), this.scrollable.getDomNode()));

		// A workspace whose file is missing, which the workspace picker opens here to repair or remove
		const missingNotice = this.missingNotice = DOM.append(body, DOM.$('.session-workspace-editor-missing'));
		missingNotice.hidden = true;
		DOM.append(missingNotice, renderIcon(Codicon.warning)).setAttribute('aria-hidden', 'true');
		this.missingMessage = DOM.append(missingNotice, DOM.$('span.session-workspace-editor-missing-message', { id: 'session-workspace-editor-missing-message' }));
		const missingActions = DOM.append(missingNotice, DOM.$('.session-workspace-editor-missing-actions'));
		const recreate = this.recreateButton = this._register(new Button(missingActions, { ...defaultButtonStyles, secondary: true }));
		recreate.label = localize('workspaceEditor.recreateFile', "Recreate File");
		this._register(recreate.onDidClick(() => void this.recreateFile()));
		const remove = this._register(new Button(missingActions, { ...defaultButtonStyles, secondary: true }));
		remove.label = localize('workspaceEditor.removeWorkspace', "Remove Workspace...");
		this._register(remove.onDidClick(() => {
			if (this.workspace) {
				void this.commandService.executeCommand(REMOVE_SESSION_WORKSPACE_COMMAND_ID, this.workspace.uri);
			}
		}));

		// Name: its error shows under it, as the Folders' does, rather than in a popup shown only while it has focus
		const nameRow = this.renderRow(body, localize('workspaceEditor.name', "Name"), this.isNew);
		this.nameInput = this._register(new InputBox(nameRow, undefined, {
			inputBoxStyles: defaultInputBoxStyles,
			placeholder: this.isGroup ? localize('workspaceEditor.groupNamePlaceholder', "Group name") : localize('workspaceEditor.namePlaceholder', "Workspace name"),
			ariaLabel: this.withHelpHint(this.isGroup ? (this.isNew ? localize('workspaceEditor.groupNameRequiredAria', "Group Name, required") : localize('workspaceEditor.groupNameAria', "Group Name")) : this.isNew ? localize('workspaceEditor.nameRequiredAria', "Workspace Name, required") : localize('workspaceEditor.nameAria', "Workspace Name")),
			validationOptions: {
				validation: () => {
					const error = this.nameError;
					return error ? { content: error, type: MessageType.ERROR } : null;
				},
			},
		}));
		this.nameMessage = DOM.append(nameRow, DOM.$('.session-workspace-editor-name-message', { id: 'session-workspace-editor-name-message', role: 'status' }));
		this.nameInput.inputElement.setAttribute('aria-describedby', `${this.missingMessage.id} ${this.nameMessage.id}`);
		this.nameInput.value = this.model.name;
		this._register(this.nameInput.onDidChange(value => {
			if (value !== this.model.name) {
				this.model.setName(value);
				this.validateName();
				this.updateCreateButton();
				this.nameApply.schedule();
			}
		}));
		if (this.isNew) {
			this.nameInput.inputElement.setAttribute('aria-required', 'true');
		}
		this._register(DOM.addDisposableListener(this.nameInput.inputElement, DOM.EventType.BLUR, () => this.flushName()));
		this._register(DOM.addStandardDisposableListener(this.nameInput.inputElement, DOM.EventType.KEY_DOWN, event => {
			if (event.equals(KeyCode.Enter)) {
				if (this.isNew && !this.created) {
					// Enter creates it, as Create does, once it has what it needs
					void this.create();
				} else {
					this.flushName();
				}
			}
		}));

		// Moving between the icon and color buttons, side by side, shows the next hover without the delay
		const fieldButtonHovers: IHoverLifecycleOptions = { groupId: generateUuid() };

		// Icon: a button at the start of the Name field, inside its border, before the name
		this.nameInput.element.classList.add('session-workspace-editor-name-field');
		this.iconButton = DOM.$('.session-workspace-editor-icon', { role: 'button', tabindex: '0', 'aria-haspopup': 'listbox' });
		DOM.prepend(this.nameInput.element, this.iconButton);
		this._register(this.hoverService.setupDelayedHover(this.iconButton, { content: localize('workspaceEditor.changeIcon', "Change Icon"), style: HoverStyle.Pointer }, fieldButtonHovers));
		this._register(DOM.addDisposableListener(this.iconButton, DOM.EventType.CLICK, () => void this.pickIcon()));
		this._register(DOM.addStandardDisposableListener(this.iconButton, DOM.EventType.KEY_DOWN, event => {
			if (event.equals(KeyCode.Enter) || event.equals(KeyCode.Space)) {
				DOM.EventHelper.stop(event, true);
				void this.pickIcon();
			}
		}));

		// Color: a button after the icon, which opens the colors in a popup under it
		const colorAnchor = DOM.$('.session-workspace-editor-color-anchor');
		this.iconButton.after(colorAnchor);
		this.colorButton = DOM.append(colorAnchor, DOM.$('.session-workspace-editor-color-button', { role: 'button', tabindex: '0', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }));
		this._register(this.hoverService.setupDelayedHover(this.colorButton, { content: localize('workspaceEditor.changeColor', "Change Color"), style: HoverStyle.Pointer }, fieldButtonHovers));
		// A click on the button toggles the colors. Pressing it takes the keyboard from the open colors, which closes them,
		// so whether they were open is noted on the press
		let openOnPress = false;
		this._register(DOM.addDisposableListener(this.colorButton, DOM.EventType.POINTER_DOWN, () => openOnPress = !!this.colorsPopup));
		this._register(DOM.addDisposableListener(this.colorButton, DOM.EventType.CLICK, () => {
			if (openOnPress || this.colorsPopup) {
				this.hideColors();
			} else {
				this.showColors(colorAnchor);
			}
			openOnPress = false;
		}));
		this._register(DOM.addStandardDisposableListener(this.colorButton, DOM.EventType.KEY_DOWN, event => {
			if (event.equals(KeyCode.Enter) || event.equals(KeyCode.Space)) {
				DOM.EventHelper.stop(event, true);
				this.showColors(colorAnchor);
			}
		}));
		this.colors = DOM.$('.session-workspace-editor-colors', { role: 'dialog', 'aria-label': this.isGroup ? localize('workspaceEditor.groupColors', "Group Color") : localize('workspaceEditor.workspaceColors', "Workspace Color") });
		const inputContainer = DOM.append(nameRow, DOM.$('.session-workspace-editor-color-input-container'));
		this.colorInput = DOM.append(inputContainer, DOM.$<HTMLInputElement>('input.session-workspace-editor-color-input', { type: 'color', tabindex: '-1', 'aria-hidden': 'true' }));
		this.renderColors(this.colors);
		this._register(this.configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(AppearanceCustomizationSettings.ENABLED)) {
				const focused = DOM.getActiveElement();
				const hadFocus = focused && this.colors.contains(focused);
				this.renderColors(this.colors);
				if (hadFocus) {
					this.focusColor();
				}
			}
		}));
		this._register(toDisposable(() => this.hideColors()));

		// Folders
		const foldersRow = this.renderRow(body, localize('workspaceEditor.folders', "Folders"), this.isNew);
		// A group has no folders
		foldersRow.hidden = this.isGroup;
		DOM.append(foldersRow, DOM.$('.session-workspace-editor-description', undefined, localize('workspaceEditor.foldersDescription', "Sessions of this workspace work in its folders, starting in its default folder.")));
		const tableContainer = this.tableContainer = DOM.append(foldersRow, DOM.$('.session-workspace-editor-folders-table'));
		const actionsWidth = () => this.folderActionsWidth;
		const folderPathRenderer = new FolderPathColumnRenderer(this.labelService, this.hoverService);
		this.foldersTable = this._register(instantiationService.createInstance(WorkbenchTable<IFolderRow>,
			'SessionWorkspaceEditor-Folders',
			tableContainer,
			new class implements ITableVirtualDelegate<IFolderRow> {
				readonly headerRowHeight = FOLDER_HEADER_HEIGHT;
				getHeight() { return FOLDER_ROW_HEIGHT; }
			},
			[
				{ label: localize('workspaceEditor.nameColumn', "Name"), tooltip: '', weight: 3, templateId: FolderNameColumnRenderer.TEMPLATE_ID, project: (row: IFolderRow) => row },
				{ label: localize('workspaceEditor.pathColumn', "Path"), tooltip: '', weight: 7, templateId: FolderPathColumnRenderer.TEMPLATE_ID, project: (row: IFolderRow) => row },
				// Only as wide as Set as Default's pill and Remove Folder, as measured
				{ label: '', tooltip: '', weight: 1, get minimumWidth() { return actionsWidth(); }, get maximumWidth() { return actionsWidth(); }, onDidChangeWidthConstraints: this._onDidChangeFolderActionsWidth.event, templateId: FolderActionsColumnRenderer.TEMPLATE_ID, project: (row: IFolderRow) => row },
			],
			[
				new FolderNameColumnRenderer(this.hoverService),
				folderPathRenderer,
				new FolderActionsColumnRenderer({ setDefault: folder => this.setDefaultFolder(folder), remove: folder => this.removeFolder(folder) }),
			],
			{
				horizontalScrolling: false,
				alwaysConsumeMouseWheel: false,
				openOnSingleClick: false,
				multipleSelectionSupport: false,
				accessibilityProvider: {
					getAriaLabel: (row: IFolderRow) => {
						const path = this.labelService.getUriLabel(row.folder, { relative: false });
						const host = folderPathRenderer.getHostLabel(row.folder);
						return row.isDefault
							? localize('workspaceEditor.defaultFolderAria', "{0} on {1}, default folder", path, host)
							: localize('workspaceEditor.folderAria', "{0} on {1}", path, host);
					},
					getWidgetAriaLabel: () => this.isNew ? localize('workspaceEditor.foldersRequiredAria', "Folders, required") : localize('workspaceEditor.foldersAria', "Folders"),
				},
				identityProvider: { getId: (row: IFolderRow) => row.folder.toString() },
			}));
		this.foldersTable.style(folderTableStyles);
		// Under the headers, while there is no folder
		DOM.append(tableContainer, DOM.$('.session-workspace-editor-folders-empty', { style: `top: ${FOLDER_HEADER_HEIGHT}px; height: ${FOLDER_ROW_HEIGHT}px;` }, localize('workspaceEditor.noFolders', "No folders yet")));
		this.folderActionsProbe = DOM.append(tableContainer, DOM.$('.session-workspace-editor-folder-actions-probe', { 'aria-hidden': 'true' }));
		const probe = this._register(FolderActionsColumnRenderer.createActionBar(this.folderActionsProbe));
		probe.push(this._register(new Action(SET_DEFAULT_FOLDER_ACTION_ID, localize('workspaceEditor.setDefault', "Set as Default"))), { icon: false, label: true });
		probe.push(this._register(new Action(REMOVE_FOLDER_ACTION_ID, localize('workspaceEditor.removeFolder', "Remove Folder"), ThemeIcon.asClassName(Codicon.closeSmall))), { icon: true, label: false });
		this.foldersMessage = DOM.append(foldersRow, DOM.$('.session-workspace-editor-message', { role: 'status' }));
		const addFolder = this.addFolderButton = this._register(new Button(DOM.append(foldersRow, DOM.$('.session-workspace-editor-add-folder')), { ...defaultButtonStyles, secondary: true }));
		addFolder.label = localize('workspaceEditor.addFolder', "Add Folder...");
		this._register(addFolder.onDidClick(() => void this.addFolders()));

		// A new workspace is created once the user chooses Create, in the order the platform's dialogs have their buttons
		if (this.isNew) {
			const footer = DOM.append(body, DOM.$('.session-workspace-editor-footer'));
			const cancel = this.cancelButton = this._register(new Button(footer, { ...defaultButtonStyles, secondary: true }));
			cancel.label = localize('workspaceEditor.cancel', "Cancel");
			this._register(cancel.onDidClick(() => {
				if (!this.creating) {
					this._onDidRequestClose.fire();
				}
			}));
			const create = this.createButton = this._register(new Button(footer, defaultButtonStyles));
			create.label = localize('workspaceEditor.create', "Create");
			this._register(create.onDidClick(() => void this.create()));
			// Create stays disabled, and a Tab stop, until the workspace or group has what it needs, which it says only to screen readers
			this.createReason = DOM.append(footer, DOM.$('span.session-workspace-editor-create-reason', { id: 'session-workspace-editor-create-reason' }));
			create.element.setAttribute('aria-describedby', this.createReason.id);
			if (isWindows) {
				footer.insertBefore(create.element, cancel.element);
			}
		}

		this._register(this.themeService.onDidColorThemeChange(() => this.renderIconButton()));
		this.renderIconButton();
		this.renderFolders();
		this.renderMissing();

		// The workspace's file can change elsewhere, such as in another window or editor: the editor shows that change and keeps
		// it, so that saving what the user changes does not undo it
		this._register(autorun(reader => {
			this.workspacesService.workspaces.read(reader);
			const workspace = this.workspace && this.workspacesService.getWorkspace(this.workspace.uri);
			if (workspace) {
				this.follow(workspace);
			}
		}));
	}

	focus(): void {
		this.nameInput.focus();
	}

	/** The height the content takes at its width, unscrolled, which the modal fits. */
	get contentHeight(): number {
		return Math.ceil(this.body.getBoundingClientRect().height);
	}

	layout(dimension: DOM.Dimension): void {
		this.scrollable.getDomNode().style.height = `${dimension.height}px`;
		this.layoutFolders();
		this.scrollable.scanDomNode();
	}

	/** Applies what the user changed and waits for it, as when the editor closes. */
	async flush(): Promise<void> {
		if (this.nameApply.isScheduled()) {
			this.nameApply.cancel();
			await this.apply();
		}
		await this.applies.queue(async () => undefined);
	}

	/** Applies what the user changed as the editor closes, and says when the workspace or group kept its saved name. */
	async close(): Promise<void> {
		await this.flush();
		if (this.applied && !this.model.name.trim()) {
			this.notificationService.info(this.isGroup
				? localize('workspaceEditor.groupNameKept', "The name of the group '{0}' was not changed, as a group needs a name.", this.applied.name)
				: localize('workspaceEditor.nameKept', "The name of the workspace '{0}' was not changed, as a workspace needs a name.", this.applied.name));
		}
	}

	/** The Name field, which has focus when the editor opens, says how to open accessibility help, unless turned off. */
	private withHelpHint(label: string): string {
		if (!this.configurationService.getValue(AccessibilityVerbositySettingId.SessionWorkspaceEditor)) {
			return label;
		}
		const keybinding = this.keybindingService.lookupKeybinding(AccessibilityCommandId.OpenAccessibilityHelp)?.getAriaLabel();
		return keybinding
			? localize('workspaceEditor.nameAriaWithHelp', "{0}, use {1} for accessibility help", label, keybinding)
			: localize('workspaceEditor.nameAriaWithHelpCommand', "{0}, run the command Open Accessibility Help for accessibility help", label);
	}

	private renderRow(body: HTMLElement, label: string, required?: boolean): HTMLElement {
		const row = DOM.append(body, DOM.$('.session-workspace-editor-row'));
		const labelElement = DOM.append(row, DOM.$('.session-workspace-editor-label', undefined, label));
		if (required) {
			// The controls say they are required to screen readers
			DOM.append(labelElement, DOM.$('span.session-workspace-editor-required', { 'aria-hidden': 'true' }, '*'));
		}
		return row;
	}

	private updateCreateButton(): void {
		if (this.createButton && this.createReason) {
			this.createButton.enabled = this.isValid && !this.creating;
			if (this.creating) {
				this.createButton.label = localize('workspaceEditor.creating', "Creating...");
			}
			if (this.cancelButton) {
				this.cancelButton.enabled = !this.creating;
			}
			this.createReason.textContent = (this.isGroup ? [
				this.model.name.trim() ? undefined : localize('workspaceEditor.groupNameRequired', "A group needs a name."),
			] : [
				this.model.name.trim() ? undefined : localize('workspaceEditor.nameRequired', "A workspace needs a name."),
				this.model.folders.length ? undefined : localize('workspaceEditor.foldersRequired', "Add a folder: a workspace needs at least one."),
			]).filter(reason => !!reason).join(' ');
		}
	}

	/** Whether what the editor edits can be saved: a group needs a name, a workspace also a folder. */
	private get isValid(): boolean {
		return this.isGroup ? this.model.name.trim().length > 0 : this.model.isValid;
	}

	/** Whether the new workspace or group was created. */
	private get created(): boolean {
		return this.isGroup ? this.groupId !== undefined : this.workspace !== undefined;
	}

	/**
	 * What an existing workspace's or group's name needs: it keeps its saved name until it has one. A new one shows no
	 * error: Create stays disabled until it has a name.
	 */
	private get nameError(): string | undefined {
		if (this.isNew || this.model.name.trim() || !this.applied) {
			return undefined;
		}
		return this.isGroup
			? localize('workspaceEditor.groupNameRequiredKept', "A group needs a name. It keeps the name '{0}' until you give it one.", this.applied.name)
			: localize('workspaceEditor.nameRequiredKept', "A workspace needs a name. It keeps the name '{0}' until you give it one.", this.applied.name);
	}

	/** Shows the name's error under the Name field, which marks it invalid to screen readers. */
	private validateName(): void {
		this.nameInput.validate();
		const message = this.nameError ?? '';
		if (this.nameMessage.textContent !== message) {
			this.nameMessage.textContent = message;
			this.scrollable.scanDomNode();
			this._onDidChangeContentHeight.fire();
		}
	}

	/** Creates the new workspace or group, once it has what it needs, and closes the editor. */
	private async create(): Promise<void> {
		if (this.creating || !this.isValid) {
			return;
		}
		this.createRequested = true;
		this.creating = true;
		this.updateCreateButton();
		try {
			await this.apply();
		} finally {
			this.creating = false;
			if (this.createButton) {
				this.createButton.label = localize('workspaceEditor.create', "Create");
			}
		}
		if (this._store.isDisposed) {
			return;
		}
		if (this.created) {
			this._onDidRequestClose.fire();
		} else {
			// Creating failed, which the user was told
			this.createRequested = false;
			this.updateCreateButton();
		}
	}

	/** Shows the workspace as the workspaces service has it now, with what the user changed since the editor last saved it. */
	private follow(workspace: IRecentSessionWorkspace): void {
		this.workspace = workspace;
		this.renderMissing();
		if (!this.applied) {
			return;
		}
		const current = toDraft(workspace);
		// While a save is in progress, the workspace it publishes is no change made elsewhere; it becomes what the editor
		// saved once the save ends
		const changed = this.model.rebase(this.applied, current, this.saving);
		if (!this.saving) {
			this.applied = current;
		}
		// An empty name says which name the workspace keeps
		this.validateName();
		if (changed) {
			this.renderDraft();
		}
	}

	/**
	 * Ends a save: each field that the user did not change since the save started takes what the workspace has now, which
	 * becomes what the editor saved.
	 */
	private settle(saving: ISessionWorkspaceDraft, current: ISessionWorkspaceDraft): void {
		this.saving = undefined;
		const changed = this.model.rebase(saving, current);
		this.applied = current;
		this.validateName();
		if (changed && !this._store.isDisposed) {
			this.renderDraft();
		}
	}

	/** Shows each field as the draft has it, after a change that the user did not make in the editor. */
	private renderDraft(): void {
		this.nameInput.value = this.model.name;
		this.validateName();
		this.renderIconButton();
		this.updateColors();
		this.renderFolders();
	}

	/**
	 * Shows whether the workspace's file is missing, or there but not readable, which the Name field describes to screen
	 * readers as the editor opens. Only a file that is gone can be recreated; one that cannot be read is the user's to fix.
	 */
	private renderMissing(): void {
		const workspace = this.workspace;
		const message = !workspace?.missing ? ''
			: workspace.unreadable
				? localize('workspaceEditor.fileUnreadable', "The workspace file '{0}' cannot be read.", basename(workspace.uri))
				: localize('workspaceEditor.fileMissing', "The workspace file '{0}' is missing.", basename(workspace.uri));
		const focusInNotice = DOM.isAncestorOfActiveElement(this.missingNotice);
		const focusOnRecreate = DOM.isAncestorOfActiveElement(this.recreateButton.element);
		this.recreateButton.element.hidden = !!workspace?.unreadable;
		const messageChanged = this.missingMessage.textContent !== message;
		if (messageChanged) {
			this.missingNotice.hidden = !message;
			this.missingMessage.textContent = message;
		}
		// Focus on an action that hides, such as Recreate File once the file is back, moves to Name, so that it stays in the editor
		if ((focusInNotice && this.missingNotice.hidden) || (focusOnRecreate && this.recreateButton.element.hidden)) {
			this.nameInput.focus();
		}
		if (messageChanged) {
			this.scrollable.scanDomNode();
			this._onDidChangeContentHeight.fire();
		}
	}

	/**
	 * Writes the workspace's missing file again, with the name, folders, icon and color known of the workspace, unless it
	 * exists again meanwhile, which the workspace then takes.
	 */
	private recreateFile(): Promise<void> {
		return this.applies.queue(async () => {
			const workspace = this.workspace;
			if (!workspace?.missing || workspace.unreadable || this._store.isDisposed) {
				return;
			}
			try {
				const restored = await this.workspacesService.restoreWorkspaceFile(workspace.uri);
				this.workspace = this.workspacesService.getWorkspace(restored.uri) ?? restored;
				this.renderMissing();
				this._onDidApply.fire(this.workspace);
			} catch (error) {
				// The workspace was removed meanwhile
				if (isCancellationError(error)) {
					return;
				}
				this.logService.error(error);
				this.notificationService.error(error instanceof SessionWorkspaceError ? error.message : localize('workspaceEditor.recreateFailed', "Could not recreate the workspace file of '{0}'. See the log for details.", workspace.name));
			}
		});
	}

	/** The color the editor shows: the one the system's color panel previews, else the workspace's. */
	private get shownColor(): string | undefined {
		return this.previewColor ?? this.model.color;
	}

	/** The colors that the color swatches offer, besides the default and a custom color. */
	private get colorChoices(): readonly ISessionWorkspaceColor[] {
		return getSessionWorkspaceColors(this.configurationService.getValue(AppearanceCustomizationSettings.ENABLED) === true);
	}

	private renderIconButton(): void {
		// A group without an icon of its own shows the sessions list's group icon
		const icon = this.isGroup && !this.model.icon ? Codicon.folderLibrary : getSessionWorkspaceIcon(this.model.icon);
		const emoji = getAppearanceIconKind(this.model.icon) === 'emoji' ? this.model.icon : undefined;
		DOM.clearNode(this.iconButton);
		const element = DOM.append(this.iconButton, emoji ? DOM.$('span', undefined, emoji) : renderIcon(icon));
		element.setAttribute('aria-hidden', 'true');
		if (!emoji) {
			element.style.color = getSessionWorkspaceCssColor(this.shownColor, this.themeService.getColorTheme()) ?? '';
		}
		this.iconButton.setAttribute('aria-label', this.isGroup ? localize('workspaceEditor.groupIconAria', "Group Icon: {0}", emoji ?? icon.id) : localize('workspaceEditor.iconAria', "Workspace Icon: {0}", emoji ?? icon.id));

		// The color itself, as its swatch shows it, which the icon may not when the color is hard to read: a dot, a ringed dot
		// for a custom color so that any color shows, or a ring for the default color, which is the text's
		const color = this.shownColor;
		DOM.clearNode(this.colorButton);
		if (color && isCustomSessionWorkspaceColor(color)) {
			DOM.append(this.colorButton, DOM.$('span.session-workspace-editor-custom-dot', { 'aria-hidden': 'true' })).style.backgroundColor = color;
		} else {
			const dot = DOM.append(this.colorButton, renderIcon(color ? Codicon.circleFilled : Codicon.circle));
			dot.setAttribute('aria-hidden', 'true');
			dot.style.color = color ? asCssVariable(color) : '';
		}
		const colorName = !color
			? localize('workspaceEditor.defaultColor', "Default")
			: this.colorChoices.find(choice => choice.id === color)?.label ?? localize('workspaceEditor.customColorSet', "Custom Color, {0}", color);
		this.colorButton.setAttribute('aria-label', this.isGroup ? localize('workspaceEditor.groupColorAria', "Group Color: {0}", colorName) : localize('workspaceEditor.colorAria', "Workspace Color: {0}", colorName));
	}

	/**
	 * Shows the colors in a popup under the color button, with the keyboard on the selected one. The popup is a popover in
	 * the color button's container, which a press outside it closes. Escape closes it too, and not the editor's modal,
	 * through a keybinding of {@link SessionWorkspaceEditorColorsVisibleContext} that outranks the modal's.
	 */
	private showColors(owner: HTMLElement): void {
		if (this.colorsPopup) {
			this.focusColor();
			return;
		}
		// The popup gives the keyboard back to the button that opened it
		this.colorButton.focus();
		this.colorsPopup = this.contextViewService.showContextView({
			hostAsPopover: true,
			getAnchor: () => this.colorButton,
			render: container => {
				container.appendChild(this.colors);
				const store = new DisposableStore();
				store.add(DOM.addStandardDisposableListener(this.colors, DOM.EventType.KEY_DOWN, event => {
					if (event.equals(KeyCode.Escape)) {
						DOM.EventHelper.stop(event, true);
						this.hideColors();
					}
				}));
				// Tab out of the popup closes it once the keyboard is outside it, as closing it while the keyboard is on its way
				// would take the keyboard back to the button. The system's color panel taking the focus from the window does not
				store.add(DOM.addDisposableListener(this.colorButton.ownerDocument, DOM.EventType.FOCUS_IN, (e: FocusEvent) => {
					if (DOM.isHTMLElement(e.target) && !this.colors.contains(e.target)) {
						this.hideColors();
					}
				}, true));
				store.add(toDisposable(() => this.colors.remove()));
				return store;
			},
			onHide: () => {
				this.colorsPopup = undefined;
				this.colorsVisible.reset();
				this.colorButton.setAttribute('aria-expanded', 'false');
			},
		}, owner);
		this.colorsVisible.set(true);
		this.colorButton.setAttribute('aria-expanded', 'true');
		this.focusColor();
	}

	private hideColors(): void {
		const popup = this.colorsPopup;
		this.colorsPopup = undefined;
		popup?.close();
	}

	/**
	 * The colors: Default, the colors a workspace's icon can have, and its custom color, as a radio group that arrow keys
	 * move and select in, as native radio buttons do, with Tab reaching the selected one. A click, Enter or Space on a
	 * color also closes the colors' popup. The custom color is a split button: its dot, a swatch of the radio group once
	 * there is one, and the palette, a button of its own that picks another through the system's color panel. The last
	 * custom color picked stays, as the editor stores it. A color that no swatch offers, such as one from an earlier
	 * palette, is the workspace's custom color.
	 */
	private renderColors(content: HTMLElement): void {
		const store = this.colorDisposables;
		store.clear();
		DOM.clearNode(content);
		const line = DOM.append(content, DOM.$('.session-workspace-editor-color'));
		const group = DOM.append(line, DOM.$('.session-workspace-editor-swatches', { role: 'radiogroup', 'aria-label': localize('workspaceEditor.color', "Color") }));
		const renderSwatch = (label: string) => {
			const element = DOM.append(group, DOM.$('.session-workspace-editor-swatch', { role: 'radio', 'aria-label': label }));
			store.add(this.hoverService.setupDelayedHover(element, () => ({ content: element.getAttribute('aria-label') ?? label })));
			return element;
		};
		const colors = this.colorChoices;
		const fixed = [
			{ id: undefined, label: localize('workspaceEditor.defaultColor', "Default") },
			...colors,
		].map(choice => {
			const element = renderSwatch(choice.label);
			const swatch = DOM.append(element, renderIcon(choice.id ? Codicon.circleFilled : Codicon.circleSlash));
			swatch.setAttribute('aria-hidden', 'true');
			if (choice.id) {
				swatch.style.color = asCssVariable(choice.id);
			}
			return { id: (): string | undefined => choice.id, element };
		});

		// The custom color: the workspace's, unless a swatch offers it, else the last one the user picked
		const ownColor = this.model.color && !colors.some(color => color.id === this.model.color) ? this.model.color : undefined;
		// A theme color shows and opens in the color panel as its hex in the current theme
		const toHex = (color: string) => {
			if (isCustomSessionWorkspaceColor(color)) {
				return color;
			}
			const value = this.themeService.getColorTheme().getColor(color);
			return value && Color.Format.CSS.formatHex(value);
		};
		const lastColor = this.storageService.get(LAST_CUSTOM_COLOR_STORAGE_KEY, StorageScope.PROFILE);
		let customColor = ownColor ?? (lastColor && isCustomSessionWorkspaceColor(lastColor) ? lastColor : undefined);
		// One box of two parts, as a split button: the custom color's dot, ringed so that any color shows, then the palette
		const split = DOM.append(group, DOM.$('.session-workspace-editor-custom-split', { role: 'presentation' }));
		const customElement = DOM.append(split, DOM.$('.session-workspace-editor-swatch.custom', { role: 'radio' }));
		store.add(this.hoverService.setupDelayedHover(customElement, () => ({ content: customElement.getAttribute('aria-label') ?? '' })));
		const customDot = DOM.append(customElement, DOM.$('span.session-workspace-editor-custom-dot', { 'aria-hidden': 'true' }));
		const chooseLabel = localize('workspaceEditor.chooseCustomColor', "Choose Custom Color...");
		const palette = DOM.append(split, DOM.$('.session-workspace-editor-custom-palette', { role: 'button', tabindex: '0', 'aria-haspopup': 'dialog', 'aria-label': chooseLabel }));
		store.add(this.hoverService.setupDelayedHover(palette, { content: chooseLabel }));
		DOM.append(palette, renderIcon(Codicon.symbolColor)).setAttribute('aria-hidden', 'true');
		// The custom swatch shows the color the panel previews, else the last one picked
		const shownCustomColor = () => this.previewColor ?? customColor;
		const custom = { id: (): string | undefined => shownCustomColor(), element: customElement };
		const all = [...fixed, custom];
		const radios = () => shownCustomColor() ? all : fixed;

		const update = () => {
			// A custom color the workspace has, also one set elsewhere, is the custom swatch's
			if (this.model.color && !colors.some(color => color.id === this.model.color)) {
				customColor = this.model.color;
			}
			const choices = radios();
			// Without a custom color, only the palette shows
			const shown = shownCustomColor();
			customElement.hidden = !shown;
			customElement.setAttribute('aria-label', shown ? localize('workspaceEditor.customColorSet', "Custom Color, {0}", toHex(shown) ?? shown) : '');
			customDot.style.backgroundColor = shown ? isCustomSessionWorkspaceColor(shown) ? shown : asCssVariable(shown) : '';
			const checkedIndex = choices.findIndex(choice => choice.id() === this.shownColor);
			for (const choice of all) {
				const index = choices.indexOf(choice);
				if (index < 0) {
					choice.element.removeAttribute('aria-checked');
					choice.element.tabIndex = -1;
					continue;
				}
				choice.element.setAttribute('aria-checked', String(index === checkedIndex));
				choice.element.tabIndex = index === Math.max(checkedIndex, 0) ? 0 : -1;
			}
			this.renderIconButton();
		};
		this.updateColors = update;
		this.focusColor = () => radios().find(choice => choice.element.tabIndex === 0)?.element.focus();
		const pickCustomColor = (color: string) => {
			customColor = color;
			this.storageService.store(LAST_CUSTOM_COLOR_STORAGE_KEY, color, StorageScope.PROFILE, StorageTarget.USER);
		};
		const select = (index: number) => {
			const choice = radios()[index];
			const color = choice.id();
			// Selecting a swatch ends a preview: the custom swatch picks the previewed color, any other leaves it. Only a hex
			// color is kept as the last one picked.
			if (choice === custom && color && isCustomSessionWorkspaceColor(color)) {
				pickCustomColor(color);
			}
			this.previewColor = undefined;
			this.model.setColor(color);
			update();
			choice.element.focus();
			void this.apply();
		};

		// The system's color panel, through a native color input
		const input = this.colorInput;
		const openColorPanel = () => {
			input.value = (customColor && toHex(customColor)) ?? '#3794ff';
			input.click();
		};
		// The color previews as the user moves through the panel, and the workspace takes it only once they pick it, so that
		// a save meanwhile keeps the workspace's color
		store.add(DOM.addDisposableListener(input, 'input', () => {
			this.previewColor = input.value.toLowerCase();
			update();
		}));
		store.add(DOM.addDisposableListener(input, 'change', () => {
			pickCustomColor(input.value.toLowerCase());
			this.previewColor = undefined;
			this.model.setColor(customColor);
			update();
			void this.apply();
		}));
		// The palette picks a color; Left Arrow goes back to the colors
		store.add(DOM.addDisposableListener(palette, DOM.EventType.CLICK, () => openColorPanel()));
		store.add(DOM.addDisposableListener(palette, DOM.EventType.KEY_DOWN, (e: KeyboardEvent) => {
			const event = new StandardKeyboardEvent(e);
			if (event.equals(KeyCode.Space) || event.equals(KeyCode.Enter)) {
				DOM.EventHelper.stop(event, true);
				openColorPanel();
			} else if (event.equals(KeyCode.LeftArrow)) {
				DOM.EventHelper.stop(event, true);
				radios().find(choice => choice.element.tabIndex === 0)?.element.focus();
			}
		}));

		for (const choice of all) {
			const indexOf = () => radios().indexOf(choice);
			store.add(DOM.addDisposableListener(choice.element, DOM.EventType.CLICK, () => {
				select(indexOf());
				this.hideColors();
			}));
			store.add(DOM.addDisposableListener(choice.element, DOM.EventType.KEY_DOWN, (e: KeyboardEvent) => {
				const event = new StandardKeyboardEvent(e);
				const index = indexOf();
				if (index < 0) {
					return;
				}
				const count = radios().length;
				const picked = event.equals(KeyCode.Space) || event.equals(KeyCode.Enter);
				const next = event.equals(KeyCode.RightArrow) || event.equals(KeyCode.DownArrow) ? (index + 1) % count
					: event.equals(KeyCode.LeftArrow) || event.equals(KeyCode.UpArrow) ? (index - 1 + count) % count
						: event.equals(KeyCode.Home) ? 0
							: event.equals(KeyCode.End) ? count - 1
								: picked ? index
									: undefined;
				if (next !== undefined) {
					DOM.EventHelper.stop(event, true);
					select(next);
					if (picked) {
						this.hideColors();
					}
				}
			}));
		}
		update();
	}

	/** Picks the icon with the shared icon picker: an icon, or the default icon when the user resets it. */
	private async pickIcon(): Promise<void> {
		const icon = await this.iconPicker.pickIcons(this.isGroup ? localize('workspaceEditor.pickGroupIcon', "Change Group Icon") : localize('workspaceEditor.pickIcon', "Change Workspace Icon"));
		if (icon === undefined || this._store.isDisposed) {
			return;
		}
		this.model.setIcon(icon?.id);
		this.renderIconButton();
		this.iconButton.focus();
		status(this.isGroup
			? icon ? localize('workspaceEditor.groupIconSet', "Group icon set to {0}", icon.id) : localize('workspaceEditor.groupIconReset', "Group icon reset to the default")
			: icon ? localize('workspaceEditor.iconSet', "Workspace icon set to {0}", icon.id) : localize('workspaceEditor.iconReset', "Workspace icon reset to the default"));
		void this.apply();
	}

	private renderFolders(): void {
		const folders = this.model.folders;
		this.foldersTable.splice(0, this.foldersTable.length, folders.map((folder, index) => ({
			folder,
			// One folder needs no tag
			isDefault: index === 0 && folders.length > 1,
			canSetDefault: index > 0,
			canRemove: this.isNew || folders.length > 1,
		})));
		this.tableContainer.classList.toggle('empty', folders.length === 0);
		// A new workspace shows no error: Create stays disabled until it has a folder
		this.foldersMessage.textContent = folders.length || this.isNew ? '' : localize('workspaceEditor.foldersRequired', "Add a folder: a workspace needs at least one.");
		this.updateCreateButton();
		this.layoutFolders();
		this.scrollable.scanDomNode();
		this._onDidChangeContentHeight.fire();
	}

	/**
	 * Lays out the table at the width of its row, so that it never reaches past the content and clips its actions column.
	 * The actions column is as wide as its actions, Name takes {@link FOLDER_NAME_COLUMN_PERCENTAGE}% and Path the rest.
	 */
	private layoutFolders(): void {
		const actionsWidth = Math.ceil(this.folderActionsProbe.getBoundingClientRect().width);
		if (actionsWidth && actionsWidth + 2 * FOLDER_CELL_PADDING !== this.folderActionsWidth) {
			this.folderActionsWidth = actionsWidth + 2 * FOLDER_CELL_PADDING;
			this._onDidChangeFolderActionsWidth.fire();
		}
		const width = this.tableContainer.parentElement?.clientWidth;
		// An empty table keeps a row's height, for No folders yet
		this.foldersTable.layout(Math.max(this.foldersTable.length, 1) * FOLDER_ROW_HEIGHT + FOLDER_HEADER_HEIGHT, width || undefined);
		if (width) {
			this.foldersTable.resizeColumn(0, FOLDER_NAME_COLUMN_PERCENTAGE);
		}
	}

	private setDefaultFolder(folder: URI): void {
		const hadFocus = this.foldersHaveFocus();
		this.model.setDefaultFolder(folder);
		this.renderFolders();
		if (hadFocus) {
			this.focusFolderRow(0); // the default folder is first
		}
		// A name the user has not typed follows the default folder
		this.syncName();
		status(localize('workspaceEditor.defaultSet', "{0} is the default folder", basename(folder)));
		void this.apply();
	}

	private removeFolder(folder: URI): void {
		const hadFocus = this.foldersHaveFocus();
		const index = this.model.folders.findIndex(candidate => this.uriIdentityService.extUri.isEqual(candidate, folder));
		this.model.removeFolder(folder);
		this.renderFolders();
		if (hadFocus) {
			this.focusFolderRow(Math.min(index, this.foldersTable.length - 1));
		}
		this.syncName();
		status(localize('workspaceEditor.removed', "Removed {0}", basename(folder)));
		void this.apply();
	}

	private foldersHaveFocus(): boolean {
		return DOM.isAncestorOfActiveElement(this.tableContainer);
	}

	/**
	 * Keeps the keyboard in the table after a row's action re-renders its rows, which removes the focused action: on the
	 * given row, or on Add Folder once there is none.
	 */
	private focusFolderRow(index: number): void {
		if (index < 0) {
			this.addFolderButton.focus();
			return;
		}
		this.foldersTable.setFocus([index]);
		this.foldersTable.domFocus();
	}

	private async addFolders(): Promise<void> {
		const folders = await this.fileDialogService.showOpenDialog({
			title: localize('workspaceEditor.addFolderTitle', "Add Folder to Workspace"),
			openLabel: mnemonicButtonLabel(localize({ key: 'workspaceEditor.select', comment: ['&& denotes a mnemonic'] }, "&&Select")),
			canSelectFiles: false,
			canSelectFolders: true,
			canSelectMany: true,
		});
		if (!folders?.length || this._store.isDisposed) {
			return;
		}
		const added = this.model.addFolders(folders);
		const had = folders.filter(folder => !added.some(candidate => this.uriIdentityService.extUri.isEqual(candidate, folder))).map(folder => basename(folder)).join(', ');
		if (!added.length) {
			status(localize('workspaceEditor.alreadyAdded', "Already in the workspace: {0}", had));
			return;
		}
		this.renderFolders();
		this.syncName();
		const addedNames = added.map(folder => basename(folder)).join(', ');
		status(had
			? localize('workspaceEditor.addedAndAlreadyAdded', "Added {0}. Already in the workspace: {1}", addedNames, had)
			: localize('workspaceEditor.added', "Added {0}", addedNames));
		void this.apply();
	}

	/** Until the user names a new workspace, its name follows its default folder. */
	private syncName(): void {
		if (!this.model.nameEdited && this.nameInput.value !== this.model.name) {
			this.nameInput.value = this.model.name;
			this.validateName();
		}
	}

	private flushName(): void {
		if (this.nameApply.isScheduled()) {
			this.nameApply.cancel();
			void this.apply();
		}
	}

	/**
	 * Applies the workspace as the user changed it, one change at a time: creates a new workspace once the user chose
	 * Create, and updates it after. Nothing is applied while the workspace is invalid.
	 */
	private apply(): Promise<void> {
		this.nameApply.cancel();
		return this.applies.queue(async () => {
			if (this.isGroup) {
				this.applyGroup();
				return;
			}
			if (this._store.isDisposed) {
				return;
			}
			if (this.isNew && !this.workspace && !this.createRequested) {
				return;
			}
			const draft = this.model.draft;
			const applied = this.workspace ? this.applied : undefined;
			// A workspace needs a folder, and a name to be created; an existing one keeps its saved name until it has one
			if (!draft.folders.length || (!applied && !draft.name)) {
				return;
			}
			const saving = draft.name || !applied ? draft : { ...draft, name: applied.name };
			this.saving = saving;
			try {
				let workspace: IRecentSessionWorkspace;
				if (!this.workspace || !applied) {
					workspace = await this.workspacesService.createWorkspace(draft.name, draft.folders, { icon: draft.icon, color: draft.color });
				} else {
					const update = this.model.getUpdate(applied);
					if (!update) {
						this.saving = undefined;
						return;
					}
					workspace = await this.workspacesService.updateWorkspace(this.workspace.uri, update);
				}
				// The workspace as listed now, which may have changed elsewhere since the save
				this.workspace = this.workspacesService.getWorkspace(workspace.uri) ?? workspace;
				this.settle(saving, toDraft(this.workspace));
				this.renderMissing();
				this._onDidApply.fire(this.workspace);
			} catch (error) {
				const current = this.workspace && this.workspacesService.getWorkspace(this.workspace.uri);
				// The workspace was removed while this change waited its turn: there is nothing left to save
				if (isCancellationError(error)) {
					this.saving = undefined;
					return;
				}
				this.logService.error(error);
				// A refusal of the workspaces service explains itself; any other error stays in the log
				this.notificationService.error(error instanceof SessionWorkspaceError ? error.message : this.workspace
					? localize('workspaceEditor.saveFailed', "Could not save the workspace '{0}'. See the log for details.", this.workspace.name)
					: localize('workspaceEditor.createFailed', "Could not create the workspace '{0}'. See the log for details.", draft.name));
				// An existing workspace shows what it has saved again, in each field that the user did not change since
				const saved = current ? toDraft(current) : this.workspace && this.applied;
				if (saved) {
					this.settle(saving, saved);
				} else {
					this.saving = undefined;
				}
			}
		});
	}

	/**
	 * Applies a group's name, icon and color as the user changed them: creates a new group once the user chose Create,
	 * and updates it after. Nothing is applied while it has no name.
	 */
	private applyGroup(): void {
		const draft = this.model.draft;
		if (this._store.isDisposed) {
			return;
		}
		const groupId = this.groupId;
		if (groupId === undefined) {
			if (!this.createRequested || !draft.name) {
				return;
			}
			let group = this.groupsService.createGroup(draft.name, this.newGroup?.sessionIds, this.newGroup?.parentId);
			if (draft.icon) {
				this.groupsService.setGroupIcon(group.id, draft.icon);
			}
			if (draft.color) {
				this.groupsService.setGroupColor(group.id, draft.color);
			}
			group = this.groupsService.getGroup(group.id) ?? group;
			this.groupId = group.id;
			this.applied = draft;
			this._onDidApplyGroup.fire(group);
			return;
		}
		const applied = this.applied;
		const update = applied ? this.model.getUpdate(applied) : undefined;
		if (!applied || !update) {
			return;
		}
		if (update.name !== undefined) {
			this.groupsService.renameGroup(groupId, update.name);
		}
		if (update.icon !== undefined) {
			this.groupsService.setGroupIcon(groupId, update.icon ?? undefined);
		}
		if (update.color !== undefined) {
			this.groupsService.setGroupColor(groupId, update.color ?? undefined);
		}
		// A group keeps its saved name until it has one
		this.applied = draft.name ? draft : { ...draft, name: applied.name };
		const group = this.groupsService.getGroup(groupId);
		if (group) {
			this._onDidApplyGroup.fire(group);
		}
	}
}

/** The Workspace editor, which opens in a modal that fits its content: see {@link SessionWorkspaceEditorWidget}. */
export class SessionWorkspaceEditor extends EditorPane {

	static readonly ID = 'sessions.editor.workspace';

	private readonly _onDidChangePreferredContentSize = this._register(new Emitter<void>());
	readonly onDidChangePreferredContentSize = this._onDidChangePreferredContentSize.event;

	private container: HTMLElement | undefined;
	/** The widget of the input shown, with its bindings to that input, which outlive the input's last apply. */
	private current: { readonly widget: SessionWorkspaceEditorWidget; readonly input: SessionWorkspaceEditorInput; readonly bindings: DisposableStore } | undefined;
	private dimension: DOM.Dimension | undefined;
	private contentHeight: number | undefined;
	private isGroup: IContextKey<boolean> | undefined;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
	) {
		super(SessionWorkspaceEditor.ID, group, telemetryService, themeService, storageService);
	}

	/** The content's height, measured once it is shown, at the editor's width. */
	get preferredContentSize(): { readonly width: number; readonly height: number } | undefined {
		return this.contentHeight === undefined ? undefined : { width: SESSION_WORKSPACE_EDITOR_WIDTH, height: this.contentHeight };
	}

	protected override createEditor(parent: HTMLElement): void {
		const container = this.container = DOM.append(parent, DOM.$('.session-workspace-editor-pane'));
		// Accessibility help, Alt+F1, explains the editor while it has focus
		const focused = SessionWorkspaceEditorFocusedContext.bindTo(this.contextKeyService);
		this.isGroup = SessionWorkspaceEditorIsGroupContext.bindTo(this.contextKeyService);
		const focusTracker = this._register(DOM.trackFocus(container));
		this._register(focusTracker.onDidFocus(() => focused.set(true)));
		this._register(focusTracker.onDidBlur(() => focused.set(false)));
		this._register(toDisposable(() => {
			focused.reset();
			this.isGroup?.reset();
		}));
	}

	override async setInput(input: SessionWorkspaceEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested || !this.container) {
			return;
		}
		this.release();
		DOM.clearNode(this.container);
		// Accessibility help explains the group's fields, or the workspace's
		this.isGroup?.set(input.target.kind === 'group' || input.target.kind === 'newGroup');
		const bindings = new DisposableStore();
		const widget = this.instantiationService.createInstance(SessionWorkspaceEditorWidget, this.container, input.target);
		bindings.add(widget.onDidApply(workspace => input.didApply(workspace)));
		bindings.add(widget.onDidApplyGroup(group => input.didApplyGroup(group)));
		bindings.add(widget.onDidRequestClose(() => void this.group.closeEditor(input)));
		bindings.add(widget.onDidChangeContentHeight(() => this.measure()));
		this.current = { widget, input, bindings };
		if (this.dimension) {
			widget.layout(this.dimension);
		}
		this.measure();
	}

	/** Tells the modal the content's height, which the folders and validation messages change. */
	private measure(): void {
		const height = this.current?.widget.contentHeight;
		if (height && height !== this.contentHeight) {
			this.contentHeight = height;
			this._onDidChangePreferredContentSize.fire();
		}
	}

	override clearInput(): void {
		this.release();
		this.contentHeight = undefined;
		super.clearInput();
	}

	/** Lets go of the shown input: a name still being typed applies, and reaches the input, before the widget goes. */
	private release(): void {
		const current = this.current;
		this.current = undefined;
		if (current) {
			current.input.trackApply(current.widget.close().finally(() => {
				current.bindings.dispose();
				current.widget.dispose();
			}));
		}
	}

	override focus(): void {
		super.focus();
		this.current?.widget.focus();
	}

	override layout(dimension: DOM.Dimension): void {
		this.dimension = dimension;
		this.current?.widget.layout(dimension);
		this.measure();
	}

	override dispose(): void {
		this.release();
		super.dispose();
	}
}

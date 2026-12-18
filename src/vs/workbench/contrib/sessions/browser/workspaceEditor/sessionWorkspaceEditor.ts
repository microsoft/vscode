/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/sessionWorkspaceEditor.css';
import * as DOM from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { HoverStyle, IHoverLifecycleOptions } from '../../../../../base/browser/ui/hover/hover.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { DomScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { IListRenderer } from '../../../../../base/browser/ui/list/list.js';
import { Action } from '../../../../../base/common/actions.js';
import { Sequencer } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Color } from '../../../../../base/common/color.js';
import { Emitter } from '../../../../../base/common/event.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { mnemonicButtonLabel } from '../../../../../base/common/labels.js';
import { Schemas } from '../../../../../base/common/network.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../base/common/observable.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { basename } from '../../../../../base/common/resources.js';
import { ScrollbarVisibility } from '../../../../../base/common/scrollable.js';
import Severity from '../../../../../base/common/severity.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKey, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService, IOpenContextView } from '../../../../../platform/contextview/browser/contextView.js';
import { ConfirmResult, IDialogService, IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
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
import { descriptionForeground, editorBackground, foreground } from '../../../../../platform/theme/common/colorRegistry.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { isRecentFolder, IWorkspacesService } from '../../../../../platform/workspaces/common/workspaces.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { APPEARANCE_OTHER_COLORS, APPEARANCE_PRESET_COLORS, getAppearanceIconKind, suggestRandomAppearance } from '../../../../common/appearanceCustomization/appearanceValue.js';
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
import { AppearanceEditorWidget } from '../../../../browser/appearanceCustomization/appearanceEditorWidget.js';
import { findWorkspaceWithSameFolders, ISessionWorkspaceDraft, SessionWorkspaceDraftModel } from './sessionWorkspaceDraft.js';
import { getDefaultGroupName, getDefaultWorkspaceName } from './sessionWorkspaceDefaults.js';
import { ISessionWorkspaceEditorChanges, SessionWorkspaceEditorInput, SessionWorkspaceEditorTarget } from './sessionWorkspaceEditorInput.js';
import { REMOVE_SESSION_WORKSPACE_COMMAND_ID } from './sessionWorkspaceEditorCommands.js';
import { ISessionWorkspaceChanges, logSessionWorkspaceAction, SessionWorkspaceActionError, SessionWorkspaceActionOutcome, SessionWorkspaceActionSource } from '../../common/sessionsTelemetry.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';

/**
 * The folders list draws no selection or focus fill of its own, as the Automations window's lists, but keeps the list's
 * hover fill and focus outline, so a row under the pointer or with the keyboard on it shows.
 */
const folderListStyles = getListStyles({
	listActiveSelectionBackground: editorBackground,
	listActiveSelectionForeground: foreground,
	listFocusAndSelectionBackground: editorBackground,
	listFocusAndSelectionForeground: foreground,
	listFocusBackground: editorBackground,
	listFocusForeground: foreground,
	listInactiveSelectionBackground: editorBackground,
	listInactiveSelectionForeground: foreground,
	listInactiveFocusBackground: editorBackground,
	treeIndentGuidesStroke: undefined,
	treeInactiveIndentGuidesStroke: undefined,
});

/** The width that the editor's content prefers, which the modal fits: room for the default folder's description on a line per sentence. */
export const SESSION_WORKSPACE_EDITOR_WIDTH = 480;
/** The width of the folders beside the open appearance choices, which the wider workspace dialog adds the choices' width to. */
/** The last custom color the user picked, which the custom swatch offers while a workspace has another color. */
const LAST_CUSTOM_COLOR_STORAGE_KEY = 'sessions.workspaceEditor.lastCustomColor';
/** A folder's row: its name over its path. */
const FOLDER_ROW_HEIGHT = 44;
/** The gap between the avatar and the appearance popover under it, and between the popover and the editor's edges. */
const APPEARANCE_POPOVER_OFFSET = 4;
/** The height of the appearance popover, for the colors, the icon search and five rows of icons. */
const APPEARANCE_POPOVER_HEIGHT = 300;
/** The folder rows that the shared workspace layout reserves room for, past which its folders scroll. */
const RESERVED_FOLDER_ROWS = 5;
const REMOVE_FOLDER_ACTION_ID = 'workspaceEditor.removeFolder';

/** The fields of a workspace that the editor edits. */
function toDraft(workspace: IRecentSessionWorkspace): ISessionWorkspaceDraft {
	return { name: workspace.name, folders: workspace.folders, icon: workspace.icon, color: workspace.color };
}

/** A folder of the workspace, a row of the folders list. */
interface IFolderRow {
	readonly folder: URI;
	readonly isDefault: boolean;
	/** Whether the row's actions are enabled: not while Create or Save writes. */
	readonly enabled: boolean;
}

interface IFolderRowTemplate {
	readonly name: HTMLElement;
	readonly path: HTMLElement;
	/** The full path, with the computer a remote folder is on, which the hover shows. */
	hover: string;
	readonly tag: HTMLElement;
	readonly makeDefault: Button;
	readonly remove: ActionBar;
	readonly elementDisposables: DisposableStore;
	readonly disposables: DisposableStore;
}

/**
 * A folder's row, as the Automations window lists its templates: the folder's name over its path, which truncates, then
 * the Default badge on the default folder, or Make Default on another, in one place, and Remove Folder. Make Default and
 * Remove Folder show on hover or keyboard focus, and keep their room meanwhile, so the path does not move. Making a folder
 * the default keeps the rows in place.
 */
class FolderRowRenderer implements IListRenderer<IFolderRow, IFolderRowTemplate> {
	static readonly TEMPLATE_ID = 'folder';
	readonly templateId = FolderRowRenderer.TEMPLATE_ID;

	constructor(private readonly labelService: ILabelService, private readonly hoverService: IHoverService, private readonly setDefault: (folder: URI) => void, private readonly remove: (folder: URI) => void) { }

	/** The computer that the folder is on: its remote host, or Local. */
	getHostLabel(folder: URI): string {
		return folder.authority ? this.labelService.getHostLabel(folder.scheme, folder.authority) || folder.authority : localize('workspaceEditor.localHost', "Local");
	}

	renderTemplate(container: HTMLElement): IFolderRowTemplate {
		const element = DOM.append(container, DOM.$('.session-workspace-editor-folder'));
		DOM.append(element, renderIcon(Codicon.folder)).setAttribute('aria-hidden', 'true');
		const text = DOM.append(element, DOM.$('.session-workspace-editor-folder-text'));
		const name = DOM.append(text, DOM.$('span.session-workspace-editor-name-label'));
		const path = DOM.append(text, DOM.$('span.session-workspace-editor-path-label'));
		const slot = DOM.append(element, DOM.$('.session-workspace-editor-default-slot'));
		const tag = DOM.append(slot, DOM.$('span.session-workspace-editor-default-tag', { 'aria-hidden': 'true' }, localize('workspaceEditor.default', "Default")));
		const disposables = new DisposableStore();
		const makeDefault = disposables.add(new Button(slot, { ...defaultButtonStyles, secondary: true, small: true }));
		makeDefault.element.classList.add('session-workspace-editor-make-default');
		makeDefault.label = localize('workspaceEditor.makeDefault', "Make Default");
		const remove = disposables.add(new ActionBar(DOM.append(element, DOM.$('.session-workspace-editor-folder-actions'))));
		const template: IFolderRowTemplate = { name, path, hover: '', tag, makeDefault, remove, elementDisposables: disposables.add(new DisposableStore()), disposables };
		// The full name and path, which a narrow row truncates
		disposables.add(this.hoverService.setupDelayedHover(name, () => ({ content: name.textContent ?? '' })));
		disposables.add(this.hoverService.setupDelayedHover(path, () => ({ content: template.hover })));
		disposables.add(this.hoverService.setupDelayedHover(tag, {
			content: localize('workspaceEditor.defaultFolderUse', "Sessions start in the default folder and use its customizations."),
			style: HoverStyle.Pointer,
		}));
		return template;
	}

	renderElement(row: IFolderRow, _index: number, template: IFolderRowTemplate): void {
		const label = this.labelService.getUriLabel(row.folder, { relative: false });
		template.name.textContent = basename(row.folder);
		template.path.textContent = label;
		// The row does not show the computer a folder is on; the hover does, for a remote folder
		template.hover = row.folder.authority ? localize('workspaceEditor.folderOnHost', "{0} on {1}", label, this.getHostLabel(row.folder)) : label;
		template.tag.hidden = !row.isDefault;
		template.elementDisposables.clear();
		template.makeDefault.element.hidden = row.isDefault;
		template.makeDefault.enabled = row.enabled;
		template.remove.clear();
		if (!row.isDefault) {
			template.elementDisposables.add(template.makeDefault.onDidClick(() => this.setDefault(row.folder)));
		}
		// Removing the last folder disables Create and Save, as a workspace needs one
		template.remove.push(template.elementDisposables.add(new Action(REMOVE_FOLDER_ACTION_ID, localize('workspaceEditor.removeFolder', "Remove Folder"), ThemeIcon.asClassName(Codicon.closeSmall), row.enabled, async () => this.remove(row.folder))), { icon: true, label: false });
	}

	disposeTemplate(template: IFolderRowTemplate): void {
		template.disposables.dispose();
	}
}

/**
 * The Workspace editor's contents, as the Profiles editor shows a profile: the workspace's Name, with its Icon and Color
 * at the start of the Name field, and Folders. Nothing is saved until the user chooses Create, for a new workspace, or
 * Save, for an existing one, once it is valid: it has a name and a folder. Closing the editor, such as with Cancel, Close
 * or Escape, first asks whether to save unsaved changes.
 */
export class SessionWorkspaceEditorWidget extends Disposable {
	private readonly _onDidChangeContentHeight = this._register(new Emitter<void>());
	/** Fires when the content's height, which {@link contentHeight} measures, may have changed, such as with its folders. */
	readonly onDidChangeContentHeight = this._onDidChangeContentHeight.event;

	private readonly _onDidRequestClose = this._register(new Emitter<void>());
	/** Fires when the user is done: created or saved the workspace or group, or cancelled. */
	readonly onDidRequestClose = this._onDidRequestClose.event;

	private readonly _onDidApply = this._register(new Emitter<IRecentSessionWorkspace>());
	/** Fires with the workspace as applied, also when the editor created it. */
	readonly onDidApply = this._onDidApply.event;

	private readonly _onDidApplyGroup = this._register(new Emitter<ISessionGroup>());
	/** Fires with the group as the editor saved it, also when the editor created it. */
	readonly onDidApplyGroup = this._onDidApplyGroup.event;

	private readonly model: SessionWorkspaceDraftModel;
	/** The workspace or group as the editor opened it, which a new one's changes are compared with until it is created. */
	private readonly initial: ISessionWorkspaceDraft;
	/** Whether the name was the user's when the editor opened, rather than following a new workspace's default folder. */
	private readonly initialNameEdited: boolean;
	/** The custom color that the system's color panel previews until the user picks it. */
	private previewColor: string | undefined;
	/** The workspace as last saved, `undefined` until a new workspace is created. */
	private workspace: IRecentSessionWorkspace | undefined;
	/** The workspace or group as saved, which Save compares the fields with, and which follows changes made elsewhere. */
	private applied: ISessionWorkspaceDraft | undefined;
	/** Create or Save, and Recreate File, one at a time: closing the editor waits for the one in progress. */
	private readonly applies = new Sequencer();
	/** Whether the editor creates a new workspace or group once the user chooses Create, rather than saving an existing one. */
	private readonly isNew: boolean;
	/** Whether the editor edits a custom group's name, icon and color, in place of a workspace's; a group has no folders. */
	private readonly isGroup: boolean;
	/** The custom group the editor edits, `undefined` until a new group is created. */
	private groupId: string | undefined;
	/** The sessions and the parent of a new group, which it is created with. */
	private readonly newGroup: { readonly sessionIds?: readonly string[]; readonly parentId?: string } | undefined;
	/** Where the user opened the editor, for telemetry. */
	private readonly source: SessionWorkspaceActionSource;
	/** Whether Create or Save succeeded: closing the editor after that is no cancel. */
	private didSave = false;
	/**
	 * Whether Create or Save is writing, or wrote and the editor is closing, which disables the fields and the buttons, so that
	 * nothing the user changes meanwhile is lost. Closing the editor still finishes it.
	 */
	private submitting = false;
	/** The field that had the keyboard when Create or Save started, which gets it back when saving fails. */
	private focusBeforeSubmit: HTMLElement | undefined;
	/** Create, for a new workspace or group, or Save, for an existing one. */
	private readonly submitButton: Button;
	private readonly cancelButton: Button;
	/** Why Create or Save is disabled, for screen readers: what the workspace or group still needs. */
	private readonly submitReason: HTMLElement;
	private readonly iconPicker: IconPicker;
	/** Shows the color the workspace has, which a change made elsewhere can set. */
	private updateColors: () => void = () => { };

	private readonly scrollable: DomScrollableElement;
	/** The fields' viewport, which scrolls them when the modal, capped at the window's height, has less room than they need. */
	private readonly editor: HTMLElement;
	private readonly content: HTMLElement;
	private readonly body: HTMLElement;
	/** The buttons under the fields, which stay in view while the fields scroll: Cancel, and Create or Save. */
	private readonly footer: HTMLElement;
	private readonly appearanceFooter: HTMLElement;
	private readonly nameRow: HTMLElement;
	/** Says that the workspace's file is missing, and offers to recreate it or remove the workspace. */
	private readonly missingNotice: HTMLElement;
	private readonly missingMessage: HTMLElement;
	/** Recreate File, which the notice offers only for a file that is gone, not for one that cannot be read. */
	private readonly recreateButton: Button;
	private readonly removeWorkspaceButton: Button;
	/** Says that another workspace has the folders the editor has, which blocks neither Create nor Save. */
	private readonly duplicateNotice: HTMLElement;
	private readonly duplicateMessage: HTMLElement;
	private readonly folderNotices: HTMLElement;
	private readonly nameInput: InputBox;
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
	/** The shared name and appearance form, while appearance customization is enabled. */
	private readonly appearanceRow: HTMLElement;
	private readonly appearance = this._register(new MutableDisposable<AppearanceEditorWidget>());
	private readonly foldersTable: WorkbenchTable<IFolderRow>;
	private readonly addFolderButton: Button;
	private readonly folderActions: HTMLElement | undefined;
	/** A workspace's appearance choices, beside its folders while the avatar has them open. */
	private readonly appearancePane: HTMLElement | undefined;
	private readonly appearancePaneContent: HTMLElement | undefined;
	private readonly addFoldersLabel = localize('workspaceEditor.addFolders', "Add Folders...");
	private readonly folderPicker = this._register(new MutableDisposable<DisposableStore>());
	private pickingFolders = false;
	private browsingFolders = false;
	private readonly foldersRow: HTMLElement;
	/** The area of a workspace's folders, which keeps its height as notices show and the appearance choices open. */
	private readonly swapRegion: HTMLElement | undefined;
	private folderRowOrder: URI[] = [];
	private readonly foldersFrame: HTMLElement | undefined;
	private readonly tableContainer: HTMLElement;
	private readonly emptyFolders: HTMLElement;

	constructor(
		container: HTMLElement,
		target: SessionWorkspaceEditorTarget,
		@ISessionWorkspacesService private readonly workspacesService: ISessionWorkspacesService,
		@ISessionGroupsService private readonly groupsService: ISessionGroupsService,
		@IDialogService private readonly dialogService: IDialogService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@ILabelService private readonly labelService: ILabelService,
		@IHoverService private readonly hoverService: IHoverService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILogService private readonly logService: ILogService,
		@IThemeService private readonly themeService: IThemeService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IStorageService private readonly storageService: IStorageService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@ICommandService private readonly commandService: ICommandService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@IWorkspacesService private readonly recentlyOpenedService: IWorkspacesService,
	) {
		super();
		this.source = target.source ?? 'unknown';
		this.colorsVisible = SessionWorkspaceEditorColorsVisibleContext.bindTo(contextKeyService);
		const isEqual = (a: URI, b: URI) => uriIdentityService.extUri.isEqual(a, b);
		const appearanceEnabled = configurationService.getValue(AppearanceCustomizationSettings.ENABLED) === true;
		// A new workspace or group opens with its next numbered name and a curated random icon and color where the editor
		// shows the shared appearance form, so that it can be created as is, and the look shows that it can be changed
		const defaults = (target.kind === 'new' || target.kind === 'newGroup') && appearanceEnabled ? suggestRandomAppearance() : undefined;
		const initial: ISessionWorkspaceDraft = target.kind === 'edit'
			? toDraft(target.workspace)
			: target.kind === 'group'
				? { name: target.group.name, folders: [], icon: target.group.icon, color: target.group.color }
				: target.kind === 'newGroup' && defaults
					? { name: this.defaultGroupName(), folders: [], icon: defaults.icon, color: defaults.color }
					: defaults ? { name: getDefaultWorkspaceName(workspacesService.workspaces.get().map(workspace => workspace.name)), folders: [], icon: defaults.icon, color: defaults.color } : { name: '', folders: [] };
		// Without the shared form, an unnamed new workspace takes its default folder's name; the New Workspace name stays
		this.model = new SessionWorkspaceDraftModel(initial, target.kind !== 'new' || !!defaults, isEqual);
		this.initial = this.model.draft;
		this.initialNameEdited = this.model.nameEdited;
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
		const content = this.content = DOM.$('.session-workspace-editor-content', undefined, body);
		this.scrollable = this._register(new DomScrollableElement(content, { horizontal: ScrollbarVisibility.Hidden, vertical: ScrollbarVisibility.Auto }));
		// Moving the keyboard to a field out of view scrolls the viewport, which the scrollbar follows
		this._register(DOM.addDisposableListener(content, DOM.EventType.SCROLL, () => this.scrollable.setScrollPosition({ scrollTop: content.scrollTop })));
		const editor = this.editor = DOM.append(container, DOM.$('.session-workspace-editor'));
		DOM.append(editor, this.scrollable.getDomNode());

		// A workspace whose file is missing, which the workspace picker opens here to repair or remove
		const missingNotice = this.missingNotice = DOM.append(body, DOM.$('.session-workspace-editor-missing'));
		missingNotice.hidden = true;
		DOM.append(missingNotice, renderIcon(Codicon.warning)).setAttribute('aria-hidden', 'true');
		this.missingMessage = DOM.append(missingNotice, DOM.$('span.session-workspace-editor-missing-message', { id: 'session-workspace-editor-missing-message' }));
		const missingActions = DOM.append(missingNotice, DOM.$('.session-workspace-editor-missing-actions'));
		const recreate = this.recreateButton = this._register(new Button(missingActions, { ...defaultButtonStyles, secondary: true }));
		recreate.label = localize('workspaceEditor.recreateFile', "Recreate File");
		this._register(recreate.onDidClick(() => void this.recreateFile()));
		const remove = this.removeWorkspaceButton = this._register(new Button(missingActions, { ...defaultButtonStyles, secondary: true }));
		remove.label = localize('workspaceEditor.removeWorkspace', "Remove Workspace...");
		this._register(remove.onDidClick(() => {
			if (this.workspace) {
				void this.commandService.executeCommand(REMOVE_SESSION_WORKSPACE_COMMAND_ID, this.workspace.uri, 'workspaceEditor' satisfies SessionWorkspaceActionSource);
			}
		}));

		// Name, which a new and an existing workspace or group need alike: Create and Save stay disabled, with no error shown,
		// until it has one
		const nameRow = this.nameRow = this.renderRow(body, localize('workspaceEditor.name', "Name"));
		this.nameInput = this._register(new InputBox(nameRow, undefined, {
			inputBoxStyles: defaultInputBoxStyles,
			placeholder: this.namePlaceholder,
			ariaLabel: this.withHelpHint(this.isGroup ? localize('workspaceEditor.groupNameRequiredAria', "Group Name, required") : localize('workspaceEditor.nameRequiredAria', "Workspace Name, required")),
		}));
		this.nameInput.inputElement.setAttribute('aria-describedby', `${this.missingMessage.id} session-workspace-editor-duplicate-message`);
		this.nameInput.value = this.model.name;
		this._register(this.nameInput.onDidChange(value => {
			if (value !== this.model.name) {
				this.model.setName(value);
				this.nameInput.setPlaceHolder(this.namePlaceholder);
				this.updateSubmitButton();
			}
		}));
		this.nameInput.inputElement.setAttribute('aria-required', 'true');
		this._register(DOM.addStandardDisposableListener(this.nameInput.inputElement, DOM.EventType.KEY_DOWN, event => {
			if (event.equals(KeyCode.Enter)) {
				// Enter creates or saves it, as Create and Save do, once it has what it needs
				void this.submit();
			}
		}));

		// Moving between the icon and color buttons, side by side, shows the next hover without the delay
		const fieldButtonHovers: IHoverLifecycleOptions = { groupId: generateUuid() };

		// Icon: a button at the start of the Name field, inside its border, before the name
		this.nameInput.element.classList.add('session-workspace-editor-name-field');
		this.iconButton = DOM.$('.session-workspace-editor-icon', { role: 'button', tabindex: '0', 'aria-haspopup': 'listbox' });
		DOM.prepend(this.nameInput.element, this.iconButton);
		this._register(this.hoverService.setupDelayedHover(this.iconButton, { content: localize('workspaceEditor.changeIcon', "Change Icon"), style: HoverStyle.Pointer }, fieldButtonHovers));
		this._register(DOM.addDisposableListener(this.iconButton, DOM.EventType.CLICK, () => {
			if (this.appearance.value) {
				this.appearance.value.focusAppearance('icon');
			} else {
				void this.pickIcon();
			}
		}));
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
			if (this.submitting) {
				return;
			}
			if (openOnPress || this.colorsPopup) {
				this.hideColors();
			} else {
				this.showColors(colorAnchor);
			}
			openOnPress = false;
		}));
		this._register(DOM.addStandardDisposableListener(this.colorButton, DOM.EventType.KEY_DOWN, event => {
			if ((event.equals(KeyCode.Enter) || event.equals(KeyCode.Space)) && !this.submitting) {
				DOM.EventHelper.stop(event, true);
				this.showColors(colorAnchor);
			}
		}));
		this.colors = DOM.$('.session-workspace-editor-colors', { role: 'dialog', 'aria-label': this.isGroup ? localize('workspaceEditor.groupColors', "Group Color") : localize('workspaceEditor.workspaceColors', "Workspace Color") });
		const inputContainer = DOM.append(nameRow, DOM.$('.session-workspace-editor-color-input-container'));
		this.colorInput = DOM.append(inputContainer, DOM.$<HTMLInputElement>('input.session-workspace-editor-color-input', { type: 'color', tabindex: '-1', 'aria-hidden': 'true' }));
		this.renderColors(this.colors);
		// A group's color and icon choices, inline under its name, in place of the popups of the buttons in the Name field
		this.appearanceRow = DOM.append(body, DOM.$('.session-workspace-editor-appearance'));
		this._register(this.configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(AppearanceCustomizationSettings.ENABLED)) {
				const focused = DOM.getActiveElement();
				const hadFocus = focused && this.colors.contains(focused);
				this.renderColors(this.colors);
				if (hadFocus) {
					this.focusColor();
				}
				this.renderAppearance();
			}
		}));
		this._register(toDisposable(() => this.hideColors()));
		// In New Workspace and Edit Workspace, the avatar opens the choices in a popover under it, over the folders, which
		// keeps their layout. A group, which has only its name, shows them inline.
		if (!this.isGroup) {
			const pane = this.appearancePane = DOM.append(editor, DOM.$('.session-workspace-editor-appearance-popover'));
			pane.hidden = true;
			this.appearancePaneContent = DOM.append(pane, DOM.$('.session-workspace-editor-appearance-popover-content'));
			const isTrigger = (target: EventTarget | null) => DOM.isHTMLElement(target) && target.matches('.appearance-editor-avatar.trigger') && this.appearanceRow.contains(target);
			this._register(DOM.addDisposableListener(editor.ownerDocument, DOM.EventType.CLICK, event => {
				const path = event.composedPath();
				if (!pane.hidden && !path.includes(pane) && !path.some(isTrigger)) {
					this.appearance.value?.hideAppearance();
				}
			}, true));
			// Focus that moves elsewhere in the editor, such as with Tab, closes it too, so that it never covers the focus
			this._register(DOM.addDisposableListener(editor, DOM.EventType.FOCUS_OUT, (event: FocusEvent) => {
				const next = event.relatedTarget;
				if (!pane.hidden && DOM.isHTMLElement(next) && editor.contains(next) && !pane.contains(next) && !isTrigger(next)) {
					this.appearance.value?.hideAppearance();
				}
			}));
		}

		// Folders, which a new and an existing workspace need alike: Create and Save stay disabled until it has one
		const foldersRow = this.foldersRow = this.renderRow(body, localize('workspaceEditor.folders', "Folders"));
		// A group has no folders
		foldersRow.hidden = this.isGroup;
		if (!this.isGroup) {
			this.swapRegion = DOM.$('.session-workspace-editor-swap');
			foldersRow.before(this.swapRegion);
			this.swapRegion.append(foldersRow);
		}
		this.foldersFrame = this.swapRegion ? DOM.append(foldersRow, DOM.$('.session-workspace-editor-folders-frame')) : undefined;
		const tableContainer = this.tableContainer = DOM.append(this.foldersFrame ?? foldersRow, DOM.$('.session-workspace-editor-folders-table'));
		const folderRenderer = new FolderRowRenderer(this.labelService, this.hoverService, folder => this.setDefaultFolder(folder), folder => this.removeFolder(folder));
		this.foldersTable = this._register(instantiationService.createInstance(WorkbenchTable<IFolderRow>,
			'SessionWorkspaceEditor-Folders',
			tableContainer,
			{
				headerRowHeight: 0,
				getHeight: () => FOLDER_ROW_HEIGHT,
			},
			[{ label: '', weight: 1, templateId: FolderRowRenderer.TEMPLATE_ID, project: row => row }],
			[folderRenderer],
			{
				horizontalScrolling: false,
				alwaysConsumeMouseWheel: false,
				openOnSingleClick: false,
				multipleSelectionSupport: false,
				accessibilityProvider: {
					getAriaLabel: (row: IFolderRow) => {
						const path = this.labelService.getUriLabel(row.folder, { relative: false });
						const host = folderRenderer.getHostLabel(row.folder);
						return row.isDefault
							? localize('workspaceEditor.defaultFolderAria', "{0} on {1}, default folder", path, host)
							: localize('workspaceEditor.folderAria', "{0} on {1}", path, host);
					},
					getWidgetAriaLabel: () => localize('workspaceEditor.foldersRequiredAria', "Folders, required"),
				},
				identityProvider: { getId: (row: IFolderRow) => row.folder.toString() },
			}));
		this.foldersTable.style(folderListStyles);
		this._register(this.foldersTable.onDidFocus(() => {
			if (this.foldersTable.length > 0 && this.foldersTable.getFocus().length === 0) {
				this.foldersTable.focusFirst();
			}
		}));
		const empty = this.emptyFolders = DOM.append(tableContainer, DOM.$('.session-workspace-editor-folders-empty', { style: `min-height: ${FOLDER_ROW_HEIGHT}px;` }));
		DOM.append(empty, DOM.$('span.session-workspace-editor-folders-empty-title', undefined, localize('workspaceEditor.noFolders', "No folders yet")));
		this.folderActions = this.foldersFrame && DOM.append(this.foldersFrame, DOM.$('.session-workspace-editor-folders-actions'));
		const actionsRow = this.folderActions ?? foldersRow;
		if (this.folderActions) {
			DOM.append(this.folderActions, DOM.$('p.session-workspace-editor-description', undefined, localize('workspaceEditor.noFoldersDescription', "A workspace is a set of folders that your sessions work in.")));
		}
		const addFolderContainer = DOM.append(actionsRow, DOM.$('.session-workspace-editor-add-folder'));
		this.addFolderButton = this._register(new Button(addFolderContainer, { ...defaultButtonStyles, secondary: true }));
		this.addFolderButton.label = this.addFoldersLabel;
		this._register(this.addFolderButton.onDidClick(() => {
			void this.addFolders().catch(error => {
				this.logService.error('[SessionWorkspaceEditor] Could not add folders', error);
				this.notificationService.error(localize('workspaceEditor.addFoldersFailed', "Could not open the folder picker."));
			});
		}));

		const folderNotices = this.folderNotices = DOM.append(this.foldersFrame ?? actionsRow, DOM.$('.session-workspace-editor-folder-notices', {
			role: 'region',
			'aria-label': localize('workspaceEditor.folderNotices', "Workspace Notices"),
		}));
		this._register(DOM.addDisposableListener(folderNotices, DOM.EventType.MOUSE_WHEEL, event => {
			// Let the native notice stack scroll before the enclosing dialog handles the wheel.
			const { scrollTop, scrollHeight, clientHeight } = folderNotices;
			if ((event.deltaY < 0 && scrollTop > 0) || (event.deltaY > 0 && scrollTop + clientHeight < scrollHeight - 1)) {
				event.stopPropagation();
			}
		}));
		const duplicateNotice = this.duplicateNotice = DOM.append(folderNotices, DOM.$('.session-workspace-editor-duplicate'));
		duplicateNotice.hidden = true;
		DOM.append(duplicateNotice, renderIcon(Codicon.info)).setAttribute('aria-hidden', 'true');
		this.duplicateMessage = DOM.append(duplicateNotice, DOM.$('span.session-workspace-editor-duplicate-message', { id: 'session-workspace-editor-duplicate-message' }));

		// Cancel, and Create for a new workspace or group or Save for an existing one, in the order the platform's dialogs have
		// their buttons. Nothing is saved before the user chooses Create or Save
		const footer = this.footer = DOM.append(editor, DOM.$('.session-workspace-editor-footer'));
		const cancel = this.cancelButton = this._register(new Button(footer, { ...defaultButtonStyles, secondary: true }));
		cancel.label = localize('workspaceEditor.cancel', "Cancel");
		this._register(cancel.onDidClick(() => this.cancel()));
		const submit = this.submitButton = this._register(new Button(footer, defaultButtonStyles));
		submit.label = this.submitLabel;
		this._register(submit.onDidClick(() => void this.submit()));
		// Create and Save stay disabled, and a Tab stop, until the workspace or group has what it needs, which they say only to screen readers
		this.submitReason = DOM.append(footer, DOM.$('span.session-workspace-editor-submit-reason', { id: 'session-workspace-editor-submit-reason' }));
		submit.element.setAttribute('aria-describedby', this.submitReason.id);
		if (isWindows) {
			footer.insertBefore(submit.element, cancel.element);
		}
		this.appearanceFooter = DOM.append(editor, DOM.$('.session-workspace-editor-appearance-footer'));

		this.renderAppearance();
		this._register(this.themeService.onDidColorThemeChange(() => {
			this.updateColors();
			this.updateSubmitButton();
		}));
		this.renderIconButton();
		this.renderFolders();
		this.renderMissing();
		this.renderDuplicate();

		// The workspace's file can change elsewhere, such as in another window or editor: the editor shows that change and keeps
		// it, so that saving what the user changes does not undo it
		this._register(autorun(reader => {
			this.workspacesService.workspaces.read(reader);
			const workspace = this.workspace && this.workspacesService.getWorkspace(this.workspace.uri);
			if (workspace) {
				this.follow(workspace);
			}
			// Another workspace can get or lose the editor's folders elsewhere too
			const duplicate = this.renderDuplicate();
			if (duplicate) {
				status(duplicate);
			}
		}));
	}

	focus(): void {
		if (this.isFolderFirst) {
			// Adding a folder is what a new workspace needs: its name and look have defaults
			this.addFolderButton.focus();
		} else if (this.isGroup && this.appearance.value) {
			// A group's name and look have defaults: it opens on its color, which leaves its name showing as the title
			this.appearance.value.focusAppearance('color');
		} else {
			this.focusName();
		}
	}

	private focusName(): void {
		if (this.appearance.value) {
			this.appearance.value.focus();
		} else {
			this.nameInput.focus();
		}
	}

	/** Whether the editor opens on Add Folders..., for a new workspace with the shared appearance form. */
	private get isFolderFirst(): boolean {
		return this.isNew && !this.isGroup && !!this.appearance.value;
	}

	/** The height the content takes at its width, unscrolled, with the buttons under it, which the modal fits. */
	get contentHeight(): number {
		return Math.ceil(this.body.getBoundingClientRect().height + this.footerHeight);
	}

	get contentWidth(): number {
		const appearance = this.appearance.value;
		if (!appearance || this.appearancePane) {
			return SESSION_WORKSPACE_EDITOR_WIDTH;
		}
		return appearance.preferredWidth;
	}

	/** The width of a workspace's appearance choices beside its folders, with the pane's inset. */
	private get appearancePaneWidth(): number {
		const appearance = this.appearance.value;
		if (!appearance || !this.appearancePane || !this.appearancePaneContent) {
			return 0;
		}
		const pane = DOM.getComputedStyle(this.appearancePane);
		const content = DOM.getComputedStyle(this.appearancePaneContent);
		return Math.ceil(appearance.choicesPreferredWidth + parseFloat(content.paddingInlineStart) + parseFloat(content.paddingInlineEnd) + parseFloat(pane.paddingInlineStart) + parseFloat(pane.paddingInlineEnd) + parseFloat(pane.borderInlineStartWidth) + parseFloat(pane.borderInlineEndWidth));
	}

	private get footerHeight(): number {
		return (this.appearance.value ? this.appearanceFooter : this.footer).getBoundingClientRect().height;
	}

	layout(dimension: DOM.Dimension): void {
		this.layoutAppearancePane();
		this.layoutFolders();
		// The fields take the room that the buttons leave under them, and scroll in less than they need
		this.content.style.maxHeight = `${Math.max(dimension.height - this.footerHeight, 0)}px`;
		this.appearance.value?.layout();
		this.scrollable.scanDomNode();
	}

	/** Waits for Create or Save, or Recreate File, in progress: nothing is saved before the user chooses Create or Save. */
	async flush(): Promise<void> {
		await this.applies.queue(async () => undefined);
	}

	/** Lets a Create or Save in progress finish as the editor closes; anything else the user changed is discarded. */
	async close(): Promise<void> {
		await this.flush();
		if (!this.didSave) {
			this.logAction(this.isNew ? 'create' : 'edit', 'cancelled', this.isGroup ? 0 : this.model.folders.length);
		}
	}

	/**
	 * Whether the user changed what the editor edits since it opened, or since they saved it last, which closing the editor
	 * asks about first; not while Create or Save writes, which closing waits for.
	 */
	get hasUnsavedChanges(): boolean {
		return !this.submitting && this.model.hasChanges(this.applied ?? this.initial);
	}

	/**
	 * Whether closing asks to save first. The shared appearance dialog asks only when an existing workspace's folders
	 * changed; a new workspace or group, and changes to the name, icon or color alone, close without asking.
	 */
	get shouldConfirmClose(): boolean {
		if (this.browsingFolders) {
			return true;
		}
		if (!this.hasUnsavedChanges) {
			return false;
		}
		if (!this.appearance.value) {
			return true;
		}
		// A new workspace's folders are quick to pick again, and a group has none
		if (this.isGroup || this.isNew) {
			return false;
		}
		const changes = this.model.getChanges(this.applied ?? this.initial);
		return changes.folders || !!changes.defaultFolder;
	}

	/**
	 * Asks whether to save the changes before the editor closes, as any editor with unsaved changes asks. Save creates or
	 * saves them, as Create and Save do, and the editor closes once saved; without what it needs, a name or a folder, the
	 * editor stays open with the keyboard on that field. Don't Save discards the changes, and Cancel keeps the editor open.
	 */
	async confirmClose(): Promise<ConfirmResult> {
		// The folder chooser owns dismissal until it returns to this draft.
		if (this.browsingFolders) {
			return ConfirmResult.CANCEL;
		}
		this.hideColors();
		const { result } = await this.dialogService.prompt<ConfirmResult>({
			type: Severity.Warning,
			message: localize('workspaceEditor.saveChangesMessage', "Do you want to save the changes you made?"),
			detail: localize('workspaceEditor.saveChangesDetail', "Your changes will be lost if you don't save them."),
			buttons: [
				{
					label: localize({ key: 'workspaceEditor.saveChanges', comment: ['&& denotes a mnemonic'] }, "&&Save"),
					run: () => ConfirmResult.SAVE,
				},
				{
					label: localize({ key: 'workspaceEditor.dontSaveChanges', comment: ['&& denotes a mnemonic'] }, "Do&&n't Save"),
					run: () => ConfirmResult.DONT_SAVE,
				},
			],
			cancelButton: {
				run: () => ConfirmResult.CANCEL,
			},
		});
		if (result !== ConfirmResult.SAVE) {
			return result;
		}
		if (!this.isValid) {
			this.focusMissingField();
			return ConfirmResult.CANCEL;
		}
		return await this.submit(false) ? ConfirmResult.SAVE : ConfirmResult.CANCEL;
	}

	/**
	 * Discards the changes that the user has not saved, as Don't Save does: the fields show what the editor opened with, or
	 * saved last, so that closing it asks nothing more, and a change made after, such as when the close was cancelled, asks again.
	 */
	revert(): void {
		if (this.submitting || this._store.isDisposed) {
			return;
		}
		this.hideColors();
		this.previewColor = undefined;
		this.model.reset(this.applied ?? this.initial, this.applied ? true : this.initialNameEdited);
		this.renderDraft();
		this.renderDuplicate();
	}

	/** Moves the keyboard to the field that the workspace or group still needs, its name or a folder, and says what it needs. */
	private focusMissingField(): void {
		if (!this.model.name.trim()) {
			this.focusName();
		} else {
			this.addFolderButton.focus();
		}
		status(this.submitReason.textContent ?? '');
	}

	/** Logs how Create or Save, or closing the editor without either, ended. */
	private logAction(action: 'create' | 'edit', outcome: SessionWorkspaceActionOutcome, folderCount: number, changes?: ISessionWorkspaceChanges, errorCode?: SessionWorkspaceActionError): void {
		if (outcome === 'done') {
			this.didSave = true;
		}
		logSessionWorkspaceAction(this.telemetryService, { action, kind: this.isGroup ? 'group' : 'workspace', source: this.source, outcome, errorCode, folderCount, changes });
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

	/**
	 * A row of a required field, marked so, under a header of its label; the field says it is required to screen readers.
	 */
	private renderRow(body: HTMLElement, label: string): HTMLElement {
		const row = DOM.append(body, DOM.$('.session-workspace-editor-row'));
		const header = DOM.append(row, DOM.$('.session-workspace-editor-row-header'));
		const labelElement = DOM.append(header, DOM.$('.session-workspace-editor-label', undefined, label));
		DOM.append(labelElement, DOM.$('span.session-workspace-editor-required', { 'aria-hidden': 'true' }, '*'));
		return row;
	}

	/** The label of the button that saves: Create for a new workspace or group, Save for an existing one. */
	private get submitLabel(): string {
		return this.isNew ? localize('workspaceEditor.create', "Create") : localize('workspaceEditor.save', "Save");
	}

	/** What an empty Name field says: a workspace that the user has not named yet takes the name of its first folder. */
	private get namePlaceholder(): string {
		return this.isGroup ? localize('workspaceEditor.groupNamePlaceholder', "Group name")
			: this.model.nameEdited ? localize('workspaceEditor.namePlaceholder', "Workspace name")
				: localize('workspaceEditor.namePlaceholderFromFolder', "Named after the first folder you add");
	}

	private updateSubmitButton(): void {
		this.submitButton.enabled = this.isValid && !this.submitting;
		if (this.submitting) {
			this.submitButton.label = this.isNew ? localize('workspaceEditor.creating', "Creating...") : localize('workspaceEditor.saving', "Saving...");
		}
		this.cancelButton.enabled = !this.submitting;
		this.submitReason.textContent = (this.isGroup ? [
			this.model.name.trim() ? undefined : localize('workspaceEditor.groupNameRequired', "A group needs a name."),
		] : [
			this.model.name.trim() ? undefined : localize('workspaceEditor.nameRequired', "A workspace needs a name."),
			this.model.folders.length ? undefined : localize('workspaceEditor.foldersRequired', "Add a folder: a workspace needs at least one."),
		]).filter(reason => !!reason).join(' ');
		this.appearance.value?.update({
			name: this.model.name,
			icon: this.model.icon,
			color: this.model.color,
			submitting: this.submitting,
			canSubmit: this.isValid,
		});
	}

	/** Whether what the editor edits can be saved: a group needs a name, a workspace also a folder. */
	private get isValid(): boolean {
		return this.isGroup ? !!this.appearance.value || this.model.name.trim().length > 0 : this.model.isValid;
	}

	/**
	 * Creates the new workspace or group, or saves what the user changed, once it has what it needs, and closes the editor
	 * unless it is closing already: one write of the fields as they are, which stay disabled meanwhile, so that nothing the
	 * user changes is left unsaved.
	 * @returns whether it saved
	 */
	private async submit(closeOnSave = true): Promise<boolean> {
		if (this.submitting || !this.isValid || this._store.isDisposed) {
			return false;
		}
		this.hideColors();
		this.setSubmitting(true);
		let saved = false;
		try {
			saved = await this.applies.queue(async () => this.isGroup ? this.saveGroup() : this.saveWorkspace());
		} finally {
			if (!this._store.isDisposed) {
				if (saved) {
					// The fields and the buttons stay disabled as the editor closes
					this.submitButton.label = this.submitLabel;
					if (closeOnSave) {
						this._onDidRequestClose.fire();
					}
				} else {
					// Saving failed, which the user was told: the fields keep what they changed, to fix and save again
					this.setSubmitting(false);
				}
			}
		}
		return saved;
	}

	/**
	 * Disables the fields, their actions and the buttons while Create or Save writes, or enables them again once it failed.
	 * The keyboard waits on Create or Save meanwhile, and goes back to the field it was in.
	 */
	private setSubmitting(submitting: boolean): void {
		this.submitting = submitting;
		if (submitting) {
			const active = DOM.getActiveElement();
			this.focusBeforeSubmit = DOM.isHTMLElement(active) && this.body.contains(active) ? active : undefined;
			if (this.focusBeforeSubmit) {
				if (this.appearance.value) {
					this.appearance.value.focusSubmit();
				} else {
					this.submitButton.focus();
				}
			}
		}
		this.nameInput.setEnabled(!submitting);
		this.iconButton.setAttribute('aria-disabled', String(submitting));
		this.colorButton.setAttribute('aria-disabled', String(submitting));
		this.addFolderButton.enabled = !submitting;
		this.recreateButton.enabled = !submitting;
		this.removeWorkspaceButton.enabled = !submitting;
		// Renders the folders' actions, and the buttons, enabled or not
		this.renderFolders();
		if (!submitting) {
			this.submitButton.label = this.submitLabel;
			// The workspaces listed while saving failed, which the notice did not follow meanwhile: a match found meanwhile is
			// told to screen readers, as anywhere else, and one shown before the write is not told again
			const duplicate = this.renderDuplicate();
			if (duplicate) {
				status(duplicate);
			}
			const focus = this.focusBeforeSubmit;
			this.focusBeforeSubmit = undefined;
			if (focus?.isConnected && (this.appearance.value?.isSubmitFocused() || DOM.isAncestorOfActiveElement(this.submitButton.element))) {
				focus.focus();
			}
		}
	}

	/** Shows the workspace as the workspaces service has it now, with what the user changed and has not saved. */
	private follow(workspace: IRecentSessionWorkspace): void {
		this.workspace = workspace;
		this.renderMissing(true);
		if (!this.applied) {
			return;
		}
		const current = toDraft(workspace);
		// The fields do not change while Create or Save writes, so the workspace it lists meanwhile is no change made elsewhere
		const changed = this.model.rebase(this.applied, current);
		this.applied = current;
		if (changed) {
			this.renderDraft();
		}
	}

	/** Shows each field as the draft has it, after a change that the user did not make in the editor. */
	private renderDraft(): void {
		this.nameInput.value = this.model.name;
		this.nameInput.setPlaceHolder(this.namePlaceholder);
		this.updateSubmitButton();
		this.renderIconButton();
		this.updateColors();
		this.renderFolders();
	}

	/**
	 * Shows whether the workspace's file is missing, or there but not readable, which the Name field describes to screen
	 * readers as the editor opens. Only a file that is gone can be recreated; one that cannot be read is the user's to fix.
	 */
	private renderMissing(announce = false): void {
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
			this.focusName();
		}
		if (messageChanged) {
			this.layoutFolders();
			this.scrollable.scanDomNode();
			if (!this.appearance.value) {
				this._onDidChangeContentHeight.fire();
			}
			if (announce && message) {
				status(message);
			}
		}
	}

	/**
	 * Shows whether another workspace has the editor's folders, in any order, which the Name field describes to screen
	 * readers as the editor opens; not while Create or Save writes, which lists the workspace being saved. A group has no
	 * folders.
	 * @returns the message, when it newly shows, which the change that showed it tells screen readers
	 */
	private renderDuplicate(): string | undefined {
		if (this.submitting) {
			return undefined;
		}
		const duplicate = this.isGroup ? undefined : findWorkspaceWithSameFolders(this.model.folders, this.workspacesService.workspaces.get(), this.uriIdentityService.extUri, this.workspace?.uri);
		const message = duplicate ? localize('workspaceEditor.duplicateFolders', "A workspace with these folders already exists: {0}", duplicate.name) : '';
		if (this.duplicateMessage.textContent === message) {
			return undefined;
		}
		this.duplicateNotice.hidden = !message;
		this.duplicateMessage.textContent = message;
		this.layoutFolders();
		this.scrollable.scanDomNode();
		if (!this.appearance.value) {
			this._onDidChangeContentHeight.fire();
		}
		return message || undefined;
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

	/** Uses the shared appearance form when enabled, or the legacy independent pickers otherwise. */
	private renderAppearance(): void {
		const inline = this.configurationService.getValue(AppearanceCustomizationSettings.ENABLED) === true;
		const focusInAppearance = this.appearance.value?.hasFocus();
		const focusInName = DOM.isAncestorOfActiveElement(this.nameRow);
		const focusOnSubmit = this.appearance.value?.isSubmitFocused();
		this.nameRow.hidden = inline;
		this.footer.hidden = inline;
		this.body.classList.toggle('shared-appearance', inline);
		this.emptyFolders.hidden = inline;
		this.appearanceRow.hidden = !inline;
		if (!inline) {
			this.setAppearancePaneVisible(false);
		}
		if (this.swapRegion && this.folderActions) {
			const missingParent = inline ? this.folderNotices : this.body;
			if (this.missingNotice.parentElement !== missingParent) {
				const focused = DOM.getActiveElement();
				missingParent.prepend(this.missingNotice);
				if (DOM.isHTMLElement(focused) && this.missingNotice.contains(focused)) {
					focused.focus();
				}
			}
			// Keep the same buttons in tab order when they move above or below the table.
			const next = inline ? this.swapRegion : this.folderNotices;
			if (this.folderActions.nextElementSibling !== next) {
				const addFolderFocused = DOM.isAncestorOfActiveElement(this.addFolderButton.element);
				next.before(this.folderActions);
				if (addFolderFocused) {
					this.addFolderButton.focus();
				}
			}
		}
		if (!inline) {
			this.appearance.clear();
			if (focusInAppearance) {
				if (focusOnSubmit) {
					this.submitButton.focus();
				} else {
					this.nameInput.focus();
				}
			}
		} else if (!this.appearance.value) {
			this.hideColors();
			DOM.clearNode(this.appearanceRow);
			if (this.isNew && this.isGroup && !this.model.name.trim()) {
				this.model.setName(this.defaultGroupName());
			}
			const changed = () => {
				this.renderIconButton();
				this.updateSubmitButton();
			};
			this.appearance.value = this.instantiationService.createInstance(AppearanceEditorWidget, this.appearanceRow, this.appearanceFooter, {
				namePlaceholder: this.isGroup ? localize('workspaceEditor.groupNamePlaceholder', "Group name") : localize('workspaceEditor.namePlaceholder', "Workspace name"),
				nameAriaLabel: this.isGroup
					? this.withHelpHint(localize('workspaceEditor.groupName', "Group Name"))
					// A new workspace opens on Add Folders..., which says how to open accessibility help instead
					: this.isNew
						? localize('workspaceEditor.nameAria', "Workspace Name")
						: this.withHelpHint(localize('workspaceEditor.nameRequiredAria', "Workspace Name, required")),
				nameRequired: !this.isGroup && !this.isNew,
				nameDescriptionIds: `${this.missingMessage.id} ${this.duplicateMessage.id}`,
				submitDescriptionId: this.submitReason.id,
				defaultIcon: this.isGroup ? Codicon.folderLibrary : getSessionWorkspaceIcon(undefined),
				submitLabel: this.submitLabel,
				keyboardScope: this.editor,
				titleStyle: true,
				placeChoices: choices => this.appearancePaneContent ? this.appearancePaneContent.append(choices) : this.foldersRow.after(choices),
				swap: this.appearancePaneContent ? {
					layoutContainer: this.appearancePaneContent,
					onDidChangeVisibility: visible => this.setAppearancePaneVisible(visible),
				} : undefined,
				resolveColor: color => getSessionWorkspaceCssColor(color, this.themeService.getColorTheme()),
				appearance: {
					targetLabel: this.model.name,
					// Sessions list headers draw an icon without a color in the description foreground
					defaultColor: descriptionForeground,
					appearance: { icon: this.model.icon, color: this.model.color },
					capabilities: { name: true, customColor: true, emoji: true },
					palette: APPEARANCE_PRESET_COLORS,
					otherColors: APPEARANCE_OTHER_COLORS,
					apply: patch => {
						if (patch.color !== undefined) {
							this.model.setColor(patch.color);
						}
						if (patch.icon !== undefined) {
							this.model.setIcon(patch.icon);
						}
						changed();
					},
					reset: () => {
						this.model.setColor(undefined);
						this.model.setIcon(undefined);
						changed();
					},
					resetProperty: property => {
						if (property === 'color') {
							this.model.setColor(undefined);
						} else {
							this.model.setIcon(undefined);
						}
						changed();
					},
				},
				onNameChange: name => {
					if (name !== this.model.name) {
						this.model.setName(name);
						this.nameInput.value = name;
						changed();
					}
				},
				onSubmit: () => void this.submit(),
				onCancel: () => this.cancel(),
				onDidChangeHeight: () => {
					this.scrollable.scanDomNode();
					this._onDidChangeContentHeight.fire();
				},
			});
			if (focusInName) {
				this.appearance.value.focus();
			}
		}
		this.renderIconButton();
		this.updateSubmitButton();
		this.addFolderButton.setAriaLabel(this.isFolderFirst ? this.withHelpHint(this.addFoldersLabel) : this.addFoldersLabel);
		this.layoutFolders();
		this.scrollable.scanDomNode();
		this._onDidChangeContentHeight.fire();
	}

	/** Shows the appearance choices in a popover under the avatar without changing the editor's layout. */
	private setAppearancePaneVisible(visible: boolean): void {
		if (!this.appearancePane || this.appearancePane.hidden === !visible) {
			return;
		}
		this.appearancePane.hidden = !visible;
		this.layoutAppearancePane();
	}

	/** Places the open popover under the avatar, within the editor, at the size its choices need. */
	private layoutAppearancePane(): void {
		const pane = this.appearancePane;
		if (!pane || pane.hidden) {
			return;
		}
		const editor = this.editor.getBoundingClientRect();
		const avatar = this.appearance.value?.appearanceTrigger?.getBoundingClientRect();
		const top = avatar ? avatar.bottom - editor.top + APPEARANCE_POPOVER_OFFSET : 0;
		const left = avatar ? avatar.left - editor.left : 0;
		const width = Math.min(this.appearancePaneWidth, editor.width - left - APPEARANCE_POPOVER_OFFSET);
		pane.style.top = `${top}px`;
		pane.style.insetInlineStart = `${left}px`;
		pane.style.width = `${width}px`;
		pane.style.height = `${Math.max(Math.min(APPEARANCE_POPOVER_HEIGHT, editor.height - top - APPEARANCE_POPOVER_OFFSET), 0)}px`;
	}

	private cancel(): void {
		if (!this.submitting) {
			this._onDidRequestClose.fire();
		}
	}

	private defaultGroupName(): string {
		const names = this.groupsService.getGroups().filter(group => group.id !== this.groupId).map(group => group.name);
		return getDefaultGroupName(names);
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
		this.nameInput.inputElement.style.color = this.appearance.value ? getSessionWorkspaceCssColor(this.shownColor, this.themeService.getColorTheme()) ?? '' : '';
		this.iconButton.setAttribute('aria-label', this.isGroup ? localize('workspaceEditor.groupIconAria', "Group Icon: {0}", emoji ?? icon.id) : localize('workspaceEditor.iconAria', "Workspace Icon: {0}", emoji ?? icon.id));

		// The color itself, as its swatch shows it, which the icon may not when the color is hard to read: a dot, a ringed dot
		// for a custom color so that any color shows, or a ring for the default color, which is the text's
		const color = this.shownColor;
		DOM.clearNode(this.colorButton);
		if (color && isCustomSessionWorkspaceColor(color)) {
			DOM.append(this.colorButton, DOM.$('span.session-workspace-editor-color-dot.custom', { 'aria-hidden': 'true' })).style.backgroundColor = color;
		} else if (color) {
			DOM.append(this.colorButton, DOM.$('span.session-workspace-editor-color-dot', { 'aria-hidden': 'true' })).style.backgroundColor = asCssVariable(color);
		} else {
			DOM.append(this.colorButton, DOM.$('span.session-workspace-editor-color-dot.default', { 'aria-hidden': 'true' }));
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
			if (choice.id) {
				const swatch = DOM.append(element, DOM.$('span.session-workspace-editor-color-dot', { 'aria-hidden': 'true' }));
				swatch.style.backgroundColor = asCssVariable(choice.id);
			} else {
				const swatch = DOM.append(element, renderIcon(Codicon.circleSlash));
				swatch.setAttribute('aria-hidden', 'true');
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
		const customDot = DOM.append(customElement, DOM.$('span.session-workspace-editor-color-dot.custom', { 'aria-hidden': 'true' }));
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
			if (this.submitting) {
				return;
			}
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
		};

		// The system's color panel, through a native color input
		const input = this.colorInput;
		const openColorPanel = () => {
			input.value = (customColor && toHex(customColor)) ?? '#3794ff';
			input.click();
		};
		// Preview the color until the user picks it; Save applies only the picked color.
		store.add(DOM.addDisposableListener(input, 'input', () => {
			if (this.submitting) {
				return;
			}
			this.previewColor = input.value.toLowerCase();
			update();
		}));
		store.add(DOM.addDisposableListener(input, 'change', () => {
			if (this.submitting) {
				return;
			}
			pickCustomColor(input.value.toLowerCase());
			this.previewColor = undefined;
			this.model.setColor(customColor);
			update();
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
		if (this.submitting) {
			return;
		}
		const icon = await this.iconPicker.pickIcons(this.isGroup ? localize('workspaceEditor.pickGroupIcon', "Change Group Icon") : localize('workspaceEditor.pickIcon', "Change Workspace Icon"));
		if (icon === undefined || this._store.isDisposed || this.submitting) {
			return;
		}
		this.model.setIcon(icon?.id);
		this.renderIconButton();
		this.iconButton.focus();
		status(this.isGroup
			? icon ? localize('workspaceEditor.groupIconSet', "Group icon set to {0}", icon.id) : localize('workspaceEditor.groupIconReset', "Group icon reset to the default")
			: icon ? localize('workspaceEditor.iconSet', "Workspace icon set to {0}", icon.id) : localize('workspaceEditor.iconReset', "Workspace icon reset to the default"));
	}

	private renderFolders(): void {
		const folders = this.model.folders;
		const extUri = this.uriIdentityService.extUri;
		// The draft stores the default first. Keep surviving rows in their displayed order and append new folders.
		const remaining = new Map(folders.map(folder => [extUri.getComparisonKey(folder), folder]));
		const ordered: URI[] = [];
		for (const previous of this.folderRowOrder) {
			const key = extUri.getComparisonKey(previous);
			const folder = remaining.get(key);
			if (folder) {
				ordered.push(folder);
				remaining.delete(key);
			}
		}
		this.folderRowOrder = ordered.concat([...remaining.values()]);
		this.foldersTable.splice(0, this.foldersTable.length, this.folderRowOrder.map(folder => {
			const isDefault = extUri.isEqual(folder, folders[0]);
			return { folder, isDefault, enabled: !this.submitting };
		}));
		this.tableContainer.classList.toggle('empty', folders.length === 0);
		this.updateSubmitButton();
		this.layoutFolders();
		this.scrollable.scanDomNode();
		this._onDidChangeContentHeight.fire();
	}

	/**
	 * Lays out the folders at the width of their row. The shared workspace layout reserves room for
	 * {@link RESERVED_FOLDER_ROWS} rows, which the notices under them share, so that neither changes the dialog's height.
	 */
	private layoutFolders(): void {
		const width = this.tableContainer.parentElement?.clientWidth;
		const focusInNotices = DOM.getActiveElement() === this.folderNotices;
		this.folderNotices.hidden = this.duplicateNotice.hidden
			&& (this.missingNotice.hidden || this.missingNotice.parentElement !== this.folderNotices);
		if (!this.appearance.value || !this.foldersFrame) {
			this.foldersFrame?.style.removeProperty('height');
			this.folderNotices.style.removeProperty('max-height');
			this.folderNotices.removeAttribute('tabindex');
			this.layoutFolderList(Math.max(this.foldersTable.length, 1) * FOLDER_ROW_HEIGHT, width);
		} else {
			const reserved = RESERVED_FOLDER_ROWS * FOLDER_ROW_HEIGHT;
			this.foldersFrame.style.height = `${reserved}px`;
			// Share the spare folder space, leaving at least one row reachable.
			this.folderNotices.style.maxHeight = `${reserved - FOLDER_ROW_HEIGHT}px`;
			const rows = this.foldersTable.length ? Math.min(this.foldersTable.length, RESERVED_FOLDER_ROWS) : RESERVED_FOLDER_ROWS;
			const noticeHeight = this.folderNotices.offsetHeight;
			this.layoutFolderList(Math.min(rows * FOLDER_ROW_HEIGHT, reserved - noticeHeight), width);
			if (this.folderNotices.scrollHeight > this.folderNotices.clientHeight) {
				this.folderNotices.tabIndex = 0;
			} else {
				if (focusInNotices) {
					this.focusName();
				}
				this.folderNotices.removeAttribute('tabindex');
			}
		}
	}

	/** The list takes the height of its container, which holds the empty state too. */
	private layoutFolderList(height: number, width: number | undefined): void {
		this.tableContainer.style.height = `${height}px`;
		this.foldersTable.layout(height, width || undefined);
	}

	private setDefaultFolder(folder: URI): void {
		if (this.submitting) {
			return;
		}
		const hadFocus = this.foldersHaveFocus();
		this.model.setDefaultFolder(folder);
		this.renderFolders();
		if (hadFocus) {
			this.focusFolderRow(this.folderRowOrder.findIndex(candidate => this.uriIdentityService.extUri.isEqual(candidate, folder)));
		}
		// A name the user has not typed follows the default folder
		this.syncName();
		status(localize('workspaceEditor.defaultSet', "{0} is the default folder", basename(folder)));
	}

	private removeFolder(folder: URI): void {
		if (this.submitting) {
			return;
		}
		const hadFocus = this.foldersHaveFocus();
		const index = this.folderRowOrder.findIndex(candidate => this.uriIdentityService.extUri.isEqual(candidate, folder));
		this.model.removeFolder(folder);
		this.renderFolders();
		if (hadFocus) {
			this.focusFolderRow(Math.min(index, this.foldersTable.length - 1));
		}
		this.syncName();
		this.announceWithDuplicate(localize('workspaceEditor.removed', "Removed {0}", basename(folder)));
	}

	/** Tells screen readers what changed, and that another workspace now has the editor's folders, in one announcement. */
	private announceWithDuplicate(message: string): void {
		const duplicate = this.renderDuplicate();
		status(duplicate ? localize('workspaceEditor.changeWithDuplicate', "{0}. {1}", message, duplicate) : message);
	}

	private foldersHaveFocus(): boolean {
		return DOM.isAncestorOfActiveElement(this.tableContainer);
	}

	/**
	 * Keeps the keyboard in the table after a row's action re-renders its rows, which removes the focused action: on the
	 * given row, or on Add Folders... once there is none.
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
		if (this.pickingFolders || this.submitting) {
			return;
		}
		this.pickingFolders = true;
		let folders: URI[] | undefined;
		try {
			folders = this.configurationService.getValue(AppearanceCustomizationSettings.ENABLED) === true
				? await this.pickFolders()
				// Without the shared appearance form, Add Folder keeps its folder dialog, as configured
				: await this.fileDialogService.showOpenDialog({
					title: localize('workspaceEditor.addFolderTitle', "Add Folder to Workspace"),
					openLabel: mnemonicButtonLabel(localize({ key: 'workspaceEditor.select', comment: ['&& denotes a mnemonic'] }, "&&Select")),
					canSelectFiles: false,
					canSelectFolders: true,
					canSelectMany: true,
				});
		} finally {
			this.pickingFolders = false;
		}
		if (!folders?.length || this._store.isDisposed || this.submitting) {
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
		this.announceWithDuplicate(had
			? localize('workspaceEditor.addedAndAlreadyAdded', "Added {0}. Already in the workspace: {1}", addedNames, had)
			: localize('workspaceEditor.added', "Added {0}", addedNames));
	}

	/**
	 * Recently opened folders, which are not in the workspace yet, to check in a quick pick, with Browse... for others on
	 * this computer in the platform's folder dialog; just that dialog without any.
	 * @returns the folders the user chose, or `undefined` when they cancelled.
	 */
	private async pickFolders(): Promise<URI[] | undefined> {
		const recent = await this.getRecentFolders();
		if (this._store.isDisposed || this.submitting) {
			return undefined;
		}
		if (!recent.length) {
			return this.browseFolders();
		}
		interface IFolderPickItem extends IQuickPickItem {
			readonly folder: URI;
		}
		const store = new DisposableStore();
		this.folderPicker.value = store;
		const picker = store.add(this.quickInputService.createQuickPick<IFolderPickItem>());
		picker.title = localize('workspaceEditor.addFoldersTitle', "Add Folders to Workspace");
		picker.placeholder = localize('workspaceEditor.addFoldersPlaceholder', "Filter recent folders");
		picker.canSelectMany = true;
		picker.matchOnDescription = true;
		picker.items = recent.map(folder => ({
			folder,
			label: basename(folder),
			description: this.labelService.getUriLabel(folder, { relative: false }),
			iconClass: ThemeIcon.asClassName(Codicon.folder),
		}));
		picker.customButton = true;
		picker.customButtonSecondary = true;
		picker.customLabel = localize('workspaceEditor.browseFolders', "Browse...");
		return new Promise<URI[] | undefined>((resolve, reject) => {
			let result: URI[] | undefined;
			let browsing = false;
			store.add(toDisposable(() => resolve(undefined)));
			store.add(picker.onDidAccept(() => {
				if (!picker.selectedItems.length) {
					return;
				}
				result = picker.selectedItems.map(item => item.folder);
				picker.hide();
			}));
			store.add(picker.onDidCustom(async () => {
				if (browsing) {
					return;
				}
				browsing = true;
				const checked = picker.selectedItems;
				picker.hide();
				try {
					const browsed = await this.browseFolders();
					if (browsed?.length || this._store.isDisposed || this.submitting) {
						resolve(browsed?.length ? [...checked.map(item => item.folder), ...browsed] : undefined);
					} else {
						browsing = false;
						picker.selectedItems = checked;
						picker.show();
					}
				} catch (error) {
					reject(error);
				}
			}));
			store.add(picker.onDidHide(() => {
				if (!browsing) {
					resolve(result);
				}
			}));
			picker.show();
		}).finally(() => this.folderPicker.clear());
	}

	private async browseFolders(): Promise<URI[] | undefined> {
		this.browsingFolders = true;
		try {
			return await this.fileDialogService.showOpenDialog({
				title: localize('workspaceEditor.addFoldersTitle', "Add Folders to Workspace"),
				openLabel: mnemonicButtonLabel(localize({ key: 'workspaceEditor.select', comment: ['&& denotes a mnemonic'] }, "&&Select")),
				canSelectFiles: false,
				canSelectFolders: true,
				canSelectMany: true,
				preferNative: true,
			});
		} finally {
			this.browsingFolders = false;
		}
	}

	/** Local folders that VS Code opened recently, most recent first, which the workspace does not have yet. */
	private async getRecentFolders(): Promise<URI[]> {
		try {
			const { workspaces } = await this.recentlyOpenedService.getRecentlyOpened();
			const extUri = this.uriIdentityService.extUri;
			return workspaces
				.filter(isRecentFolder)
				.filter(entry => entry.folderUri.scheme === Schemas.file && !entry.remoteAuthority && !this.model.folders.some(folder => extUri.isEqual(folder, entry.folderUri)))
				.map(entry => entry.folderUri);
		} catch (error) {
			this.logService.warn('[SessionWorkspaceEditor] Could not read the recently opened folders', error);
			return [];
		}
	}

	/** Until the user names a new workspace, its name follows its default folder. */
	private syncName(): void {
		if (!this.model.nameEdited && this.nameInput.value !== this.model.name) {
			this.nameInput.value = this.model.name;
		}
	}

	/**
	 * Writes the workspace once, as the fields have it: creates the new workspace, or saves what the user changed of an
	 * existing one, unless it was removed meanwhile, such as in another window, which saving does not undo.
	 * @returns whether it is saved: created, updated, or without a change to save.
	 */
	private async saveWorkspace(): Promise<boolean> {
		const workspace = this.workspace;
		const applied = this.applied;
		const draft = this.model.draft;
		// A change made elsewhere while Recreate File finished can leave the workspace without what it needs
		if (this._store.isDisposed || !this.isValid) {
			return false;
		}
		const action = !workspace || !applied ? 'create' : 'edit';
		const changes = applied ? this.model.getChanges(applied) : undefined;
		const log = (outcome: SessionWorkspaceActionOutcome, errorCode?: SessionWorkspaceActionError) => this.logAction(action, outcome, draft.folders.length, changes, errorCode);
		const refuseRemoved = (name: string) => {
			log('failed', 'removed');
			this.notificationService.error(localize('workspaceEditor.workspaceRemoved', "Could not save the workspace '{0}' because it was removed.", name));
			return false;
		};
		try {
			let saved: IRecentSessionWorkspace;
			if (!workspace || !applied) {
				saved = await this.workspacesService.createWorkspace(draft.name, draft.folders, { icon: draft.icon, color: draft.color });
			} else {
				if (!this.workspacesService.getWorkspace(workspace.uri)) {
					return refuseRemoved(workspace.name);
				}
				const update = this.model.getUpdate(applied);
				if (!update) {
					log('done');
					return true;
				}
				saved = await this.workspacesService.updateWorkspace(workspace.uri, update);
			}
			log('done');
			// The workspace as listed now, which may have changed elsewhere since the save
			this.workspace = this.workspacesService.getWorkspace(saved.uri) ?? saved;
			this.applied = toDraft(this.workspace);
			this.renderMissing();
			this._onDidApply.fire(this.workspace);
			return true;
		} catch (error) {
			// The workspaces service refuses to save a workspace that was removed while the save waited its turn
			if (workspace && isCancellationError(error)) {
				return refuseRemoved(workspace.name);
			}
			log('failed', error instanceof SessionWorkspaceError ? error.code : 'unknown');
			this.logService.error(error);
			// A refusal of the workspaces service explains itself; any other error stays in the log. The fields keep what the
			// user changed, to fix and save again, which is compared with the workspace as saved, as the editor follows it
			this.notificationService.error(error instanceof SessionWorkspaceError ? error.message : workspace
				? localize('workspaceEditor.saveFailed', "Could not save the workspace '{0}'. See the log for details.", workspace.name)
				: localize('workspaceEditor.createFailed', "Could not create the workspace '{0}'. See the log for details.", draft.name));
			return false;
		}
	}

	/**
	 * Writes the group once, as the fields have it: creates the new group, or saves what the user changed of an existing
	 * one, unless it was removed meanwhile.
	 * @returns whether it is saved: created, updated, or without a change to save.
	 */
	private saveGroup(): boolean {
		if (this.appearance.value && !this.model.name.trim()) {
			this.model.setName(this.defaultGroupName());
		}
		const draft = this.model.draft;
		const groupId = this.groupId;
		if (this._store.isDisposed || !draft.name) {
			return false;
		}
		if (groupId === undefined) {
			let group = this.groupsService.createGroup(draft.name, this.newGroup?.sessionIds, this.newGroup?.parentId);
			if (draft.icon) {
				this.groupsService.setGroupIcon(group.id, draft.icon);
			}
			if (draft.color) {
				this.groupsService.setGroupColor(group.id, draft.color);
			}
			this.logAction('create', 'done', 0);
			group = this.groupsService.getGroup(group.id) ?? group;
			this.groupId = group.id;
			this.applied = draft;
			this._onDidApplyGroup.fire(group);
			return true;
		}
		const applied = this.applied;
		if (!applied) {
			return false;
		}
		const changes = this.model.getChanges(applied);
		// A group removed meanwhile, such as in the sessions list, stays removed
		if (!this.groupsService.getGroup(groupId)) {
			this.logAction('edit', 'failed', 0, changes, 'removed');
			this.notificationService.error(localize('workspaceEditor.groupRemoved', "Could not save the group '{0}' because it was removed.", applied.name));
			return false;
		}
		const update = this.model.getUpdate(applied);
		if (!update) {
			this.logAction('edit', 'done', 0, changes);
			return true;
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
		this.logAction('edit', 'done', 0, changes);
		this.applied = draft;
		const group = this.groupsService.getGroup(groupId);
		if (group) {
			this._onDidApplyGroup.fire(group);
		}
		return true;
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
	private contentWidth: number | undefined;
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
		return this.contentHeight === undefined ? undefined : { width: this.contentWidth ?? SESSION_WORKSPACE_EDITOR_WIDTH, height: this.contentHeight };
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
		// The shared dialog asks to save on close only when its folders changed; otherwise Close is Cancel.
		const changesCloseHandler: ISessionWorkspaceEditorChanges = {
			showConfirm: () => widget.shouldConfirmClose,
			confirm: () => widget.confirmClose(),
			revert: () => widget.revert(),
		};
		input.changesCloseHandler = changesCloseHandler;
		bindings.add(toDisposable(() => {
			if (input.changesCloseHandler === changesCloseHandler) {
				input.changesCloseHandler = undefined;
			}
		}));
		this.current = { widget, input, bindings };
		if (this.dimension) {
			widget.layout(this.dimension);
		}
		this.measure();
	}

	/** Tells the modal the content's height, which the folders and validation messages change. */
	private measure(): void {
		const height = this.current?.widget.contentHeight;
		const width = this.current?.widget.contentWidth;
		if (height && (height !== this.contentHeight || width !== this.contentWidth)) {
			this.contentHeight = height;
			this.contentWidth = width;
			this._onDidChangePreferredContentSize.fire();
		}
	}

	override clearInput(): void {
		this.release();
		this.contentHeight = undefined;
		this.contentWidth = undefined;
		super.clearInput();
	}

	/** Lets go of the shown input: a Create or Save in progress finishes, and reaches the input, before the widget goes. */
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

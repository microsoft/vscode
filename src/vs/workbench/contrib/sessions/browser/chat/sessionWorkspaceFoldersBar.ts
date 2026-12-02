/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/sessionWorkspaceFoldersBar.css';
import * as dom from '../../../../../base/browser/dom.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { HoverStyle } from '../../../../../base/browser/ui/hover/hover.js';
import { HoverPosition } from '../../../../../base/browser/ui/hover/hoverWidget.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { coalesce } from '../../../../../base/common/arrays.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { untildify } from '../../../../../base/common/labels.js';
import { disposableTimeout } from '../../../../../base/common/async.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { autorun, derived, IObservable, observableSignalFromEvent, observableValue } from '../../../../../base/common/observable.js';
import { isAbsolute } from '../../../../../base/common/path.js';
import { basename, joinPath } from '../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { defaultInputBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IActiveSessionWorkspaceService } from '../../common/activeSessionWorkspace.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService, SessionWorkspaceError, getDefaultWorkspaceName } from '../../common/sessionWorkspaces.js';
import { cloneRepository } from '../cloneRepository.js';
import { ISessionsRecentWorkspacesService } from '../sessionsRecentWorkspacesService.js';
import { EDIT_SESSION_WORKSPACE_COMMAND_ID } from '../workspaceEditor/sessionWorkspaceEditorCommands.js';
import { getSessionWorkspaceFolderNotes } from '../workspaceEditor/sessionWorkspaceFolderNotes.js';
import { renderSessionWorkspaceFolderIcon, SessionWorkspaceFolderOwners } from '../workspaceEditor/sessionWorkspaceFolderOwners.js';
import { getWorkspaceFolderCandidates, IWorkspaceFolderCandidate } from '../workspaceRail/addSessionWorkspace.js';
import { SWITCH_SESSION_WORKSPACE_COMMAND_ID } from '../workspaceRail/workspaceRailCommands.js';
import { getSessionWorkspaceFolderSuggestions, getSiblingRepositoryParents, parseSessionWorkspaceFolderInput, toWorkspaceFolderCandidate } from './sessionWorkspaceFolderInput.js';

/** How many folders are offered before the user asks for more, and how many once they did. */
const MAX_SUGGESTED_FOLDERS = 5;
const MAX_EXPANDED_SUGGESTED_FOLDERS = 24;
/** How many of the folders that the workspace's folders are in are read for other repositories, and how many folders of each. */
const MAX_SIBLING_PARENTS = 2;
const MAX_SIBLING_FOLDERS = 80;
/** How long after a change of its own the bar takes the keyboard back from the chat's input. */
const KEEP_FOCUS_MS = 1000;

/** What a new chat's composer gives the {@link SessionWorkspaceFoldersBar} under its input. */
export interface ISessionWorkspaceFoldersBarContext {
	/** The file of the workspace the composer's new chat is in; `undefined` for a chat of a folder alone. */
	readonly workspaceUri: IObservable<URI | undefined>;
	/** The folder the composer has selected, which a workspace that is being added is offered first. */
	readonly selectedFolder: IObservable<URI | undefined>;
	/** Whether the composer shows. */
	readonly visible: IObservable<boolean>;
	/** Selects `workspace` in the composer's new chat, as picking it in its workspace picker does. */
	selectWorkspace(workspace: IRecentSessionWorkspace): void;
	/** Moves the keyboard to the composer's input. */
	focusInput(): void;
}

/** What a change the user asks the bar for applies to, as they ask for it: the workspace that is being added, or the chat's workspace. */
type FoldersTarget = { readonly adding: true } | { readonly adding: false; readonly workspace: URI };

/**
 * The folders of the workspace a new chat is in, under the chat's input: each with the avatar of its repository's owner
 * on GitHub, removed with one click, and the folders the workspace is offered to add, each added with one click: those
 * worked in recently, the projects of sessions, and the repositories next to the workspace's own. A folder's path adds
 * any other folder, and a repository's URL clones it next to the workspace's folders and adds the clone.
 *
 * While the user adds a workspace ({@link IActiveSessionWorkspaceService.isAddingWorkspace}), it offers the folders to
 * start it with, and the first one creates the workspace. Nothing here asks in a quick input.
 */
export class SessionWorkspaceFoldersBar extends Disposable {

	private readonly element: HTMLElement;
	private readonly title: HTMLElement;
	private readonly hint: HTMLElement;
	private readonly headerActions: HTMLElement;
	private readonly folders: HTMLElement;
	private readonly suggestions: HTMLElement;
	private readonly notes: HTMLElement;
	private readonly message: HTMLElement;
	private readonly input: InputBox;

	private readonly folderOwners: SessionWorkspaceFolderOwners;
	private readonly rendering = this._register(new DisposableStore());
	/** One group for the bar's hovers, so that moving between its folders shows the next hover at once. */
	private readonly hoverGroup = { groupId: generateUuid() };
	/** What is rendered, to leave it as it is, with its focus and the click it is about to take, while it is the same. */
	private rendered: string | undefined;
	/** What the keyboard moves between as folders come and go, in their order: the folders' remove buttons, and the folders offered. */
	private focusables: { readonly folder: HTMLElement[]; readonly offer: HTMLElement[] } = { folder: [], offer: [] };
	private notesRequest = 0;
	/**
	 * Until when the keyboard returns to the bar as it leaves: the chat's draft is created anew as its workspace's folders
	 * change, which moves the keyboard to the chat's input, away from the folders the user is adding with it.
	 */
	private keepFocusUntil = 0;
	private readonly focusRestore = this._register(new MutableDisposable());

	/** The workspace the composer's new chat is in, as the workspaces service knows it now, unless its file is missing. */
	private readonly workspace: IObservable<IRecentSessionWorkspace | undefined>;
	/** The repositories next to the folders they are offered for, by the folder they are in. */
	private readonly siblingsOfParent = new Map<string, Promise<readonly IWorkspaceFolderCandidate[]>>();
	private readonly siblings = observableValue<readonly IWorkspaceFolderCandidate[]>(this, []);
	private siblingsRequest = 0;
	/** Whether the bar is changing the workspace, which it does one change at a time: each starts from the folders as they are. */
	private changing = false;
	private readonly expanded = observableValue(this, false);
	/** What the bar is doing that takes a while, such as cloning, which it tells and waits for. */
	private readonly busy = observableValue<string | undefined>(this, undefined);
	private readonly error = observableValue<string | undefined>(this, undefined);

	constructor(
		container: HTMLElement,
		private readonly context: ISessionWorkspaceFoldersBarContext,
		@ISessionWorkspacesService private readonly sessionWorkspacesService: ISessionWorkspacesService,
		@IActiveSessionWorkspaceService private readonly activeSessionWorkspaceService: IActiveSessionWorkspaceService,
		@ISessionsRecentWorkspacesService private readonly recentWorkspacesService: ISessionsRecentWorkspacesService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@ILabelService private readonly labelService: ILabelService,
		@IHoverService private readonly hoverService: IHoverService,
		@IFileService private readonly fileService: IFileService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@ICommandService private readonly commandService: ICommandService,
		@INotificationService private readonly notificationService: INotificationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IPathService private readonly pathService: IPathService,
		@ILogService private readonly logService: ILogService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this.folderOwners = instantiationService.createInstance(SessionWorkspaceFolderOwners);

		const element = this.element = dom.$('.session-workspace-folders-bar', { role: 'group', 'aria-label': localize('workspaceFoldersBar.ariaLabel', "Workspace Folders") });
		// First of what is under the input, right under it
		container.prepend(element);
		this._register(toDisposable(() => element.remove()));
		dom.setVisibility(false, element);

		const header = dom.append(element, dom.$('.session-workspace-folders-bar-header'));
		this.title = dom.append(header, dom.$('span.session-workspace-folders-bar-title'));
		this.hint = dom.append(header, dom.$('span.session-workspace-folders-bar-hint'));
		this.headerActions = dom.append(header, dom.$('.session-workspace-folders-bar-actions'));
		this.folders = dom.append(element, dom.$('.session-workspace-folders-bar-folders', { role: 'list' }));
		const add = dom.append(element, dom.$('.session-workspace-folders-bar-add'));
		this.suggestions = dom.append(add, dom.$('.session-workspace-folders-bar-suggestions', { role: 'group', 'aria-label': localize('workspaceFoldersBar.suggested', "Suggested Folders") }));
		const inputRow = dom.append(add, dom.$('.session-workspace-folders-bar-input'));
		this.input = this._register(new InputBox(inputRow, undefined, {
			inputBoxStyles: defaultInputBoxStyles,
			placeholder: localize('workspaceFoldersBar.inputPlaceholder', "Folder path or repository URL"),
			ariaLabel: localize('workspaceFoldersBar.inputAriaLabel', "Add a folder by its path, or clone a repository by its URL or its owner and name on GitHub. Press Enter to add it."),
		}));
		this._register(dom.addStandardDisposableListener(this.input.inputElement, dom.EventType.KEY_DOWN, e => {
			if (e.equals(KeyCode.Enter)) {
				e.preventDefault();
				e.stopPropagation();
				void this.addTyped();
			}
		}));
		this._register(this.input.onDidChange(() => this.error.set(undefined, undefined)));
		// The folder dialog is a quick input where simple dialogs are on, which is not offered here: a path names the folder
		const simpleDialogs = observableConfigValue<boolean>('files.simpleDialog.enable', false, this.configurationService);
		const browse = this.createIconButton(inputRow, Codicon.folderOpened, localize('workspaceFoldersBar.browse', "Browse..."), () => void this.browse(), this._store);
		this._register(autorun(reader => dom.setVisibility(!simpleDialogs.read(reader), browse)));
		this.notes = dom.append(element, dom.$('.session-workspace-folders-bar-notes', { role: 'status' }));
		this.message = dom.append(element, dom.$('.session-workspace-folders-bar-message', { role: 'status', 'aria-live': 'polite' }));

		this.workspace = derived(this, reader => {
			const uri = context.workspaceUri.read(reader);
			if (!uri) {
				return undefined;
			}
			this.sessionWorkspacesService.workspaces.read(reader);
			const workspace = this.sessionWorkspacesService.getWorkspace(uri);
			return workspace && !workspace.missing ? workspace : undefined;
		});
		const adding = this.activeSessionWorkspaceService.isAddingWorkspace;
		const sessionsChanged = observableSignalFromEvent(this, this.sessionsManagementService.onDidChangeSessions);
		const recentsChanged = observableSignalFromEvent(this, this.recentWorkspacesService.onDidChangeRecentWorkspaces);
		const candidates = derived(this, reader => {
			sessionsChanged.read(reader);
			recentsChanged.read(reader);
			return getWorkspaceFolderCandidates(this.recentWorkspacesService.getRecentWorkspaces(true, true), this.sessionsManagementService.getSessions(), this.uriIdentityService.extUri);
		});
		// What the bar shows the folders of: nothing for a chat of a folder alone, which is in no workspace
		const shown = derived(this, reader => {
			if (!context.visible.read(reader)) {
				return undefined;
			}
			if (adding.read(reader)) {
				return { workspace: undefined };
			}
			const workspace = this.workspace.read(reader);
			return workspace && { workspace };
		});

		// The repositories next to the workspace's folders; for a workspace that is being added, next to the folder the
		// composer has selected and the one worked in last
		this._register(autorun(reader => {
			const state = shown.read(reader);
			if (!state) {
				return;
			}
			const selected = context.selectedFolder.read(reader);
			const anchors = state.workspace ? state.workspace.folders : [...(selected ? [selected] : []), ...candidates.read(reader).slice(0, 1).map(candidate => candidate.folder)];
			void this.readSiblings(anchors);
		}));

		// Whether the bar showed a workspace that is being added when it was last looked at
		let wasAdding = adding.get();
		this._register(autorun(reader => {
			const state = shown.read(reader);
			const isAdding = adding.read(reader);
			const startedAdding = isAdding && !wasAdding;
			wasAdding = isAdding;
			dom.setVisibility(!!state, element);
			if (!state) {
				this.rendered = undefined;
				return;
			}
			const extUri = this.uriIdentityService.extUri;
			const selected = context.selectedFolder.read(reader);
			const folders = state.workspace?.folders ?? [];
			const recent = candidates.read(reader);
			const siblings = this.siblings.read(reader);
			const offered = getSessionWorkspaceFolderSuggestions(folders, state.workspace
				// What is next to the workspace's folders comes first, starting with what was worked in recently
				? [recent.filter(candidate => siblings.some(sibling => extUri.isEqual(sibling.folder, candidate.folder))), siblings, recent]
				// A workspace that is being added is offered the folder its chat is in first
				: [selected ? [toWorkspaceFolderCandidate(selected)] : [], recent, siblings], extUri);
			this.render(state.workspace, offered, this.expanded.read(reader), !!this.busy.read(reader));
			// The user asked to add a workspace: the keyboard is where its folders are chosen
			if (startedAdding) {
				this.focus();
				status(localize('workspaceFoldersBar.adding', "New workspace. Choose the folders its sessions work in, under the chat input. The first one creates it."));
			}
		}));
		// The keyboard returns to the bar as a change of the bar's own moves it to the chat's input (see `keepFocusUntil`),
		// until the user moves it themselves
		this._register(dom.addDisposableListener(element, dom.EventType.FOCUS_OUT, e => {
			const from = e.target;
			if (Date.now() > this.keepFocusUntil || !dom.isHTMLElement(from) || (dom.isHTMLElement(e.relatedTarget) && element.contains(e.relatedTarget))) {
				return;
			}
			const key = from.getAttribute('data-focus') ?? '';
			// Once the keyboard is where it was moved to
			this.focusRestore.value = disposableTimeout(() => {
				if (Date.now() <= this.keepFocusUntil && !dom.isAncestorOfActiveElement(element)) {
					this.restoreFocus(key);
				}
			}, 0);
		}));
		this._register(dom.addDisposableListener(element, dom.EventType.KEY_DOWN, () => this.keepFocusUntil = 0));
		this._register(dom.addDisposableListener(dom.getWindow(element).document, dom.EventType.MOUSE_DOWN, () => this.keepFocusUntil = 0, true));

		// Escape leaves a workspace that is being added
		this._register(dom.addStandardDisposableListener(element, dom.EventType.KEY_DOWN, e => {
			if (e.equals(KeyCode.Escape) && adding.get()) {
				e.preventDefault();
				e.stopPropagation();
				this.cancelAdding();
			}
		}));
		this._register(autorun(reader => {
			const busy = this.busy.read(reader);
			const error = this.error.read(reader);
			this.message.textContent = error ?? busy ?? '';
			this.message.classList.toggle('error', !!error);
			this.input.setEnabled(!busy);
		}));
		// A workspace that is added anew starts with the first folders offered
		this._register(autorun(reader => {
			if (adding.read(reader)) {
				this.expanded.set(false, undefined);
				this.error.set(undefined, undefined);
			}
		}));
		// A workspace the user picks for the chat while they add one, such as in its workspace picker, is the chat's: they
		// stop adding one. The chat of a workspace that is being added is otherwise in none.
		let whileAdding: { readonly workspace: URI | undefined } | undefined;
		this._register(autorun(reader => {
			const uri = context.workspaceUri.read(reader);
			const before = whileAdding;
			whileAdding = adding.read(reader) ? { workspace: uri } : undefined;
			// What the chat is in as adding starts is what it leaves, not a pick
			if (before && whileAdding && uri && !this.uriIdentityService.extUri.isEqual(uri, before.workspace)) {
				this.activeSessionWorkspaceService.stopAddingWorkspace();
			}
		}));
	}

	/** Moves the keyboard to where a folder is added: the first folder offered, else the field for a path. */
	focus(): void {
		const first = this.focusables.offer.at(0);
		if (first) {
			first.focus();
		} else {
			this.input.focus();
		}
	}

	/** Stops adding a workspace. The keyboard, where the bar has it, goes to the chat's input: what it was on is gone. */
	private cancelAdding(): void {
		const hadFocus = dom.isAncestorOfActiveElement(this.element);
		this.activeSessionWorkspaceService.stopAddingWorkspace();
		if (hadFocus) {
			this.context.focusInput();
		}
	}

	/** What a change applies to as the user asks for it; `undefined` while the bar shows no workspace. */
	private getTarget(): FoldersTarget | undefined {
		if (this.activeSessionWorkspaceService.isAddingWorkspace.get()) {
			return { adding: true };
		}
		const workspace = this.workspace.get();
		return workspace && { adding: false, workspace: workspace.uri };
	}

	/** Shows the folders of `workspace`, or none for a workspace that is being added, and the folders `offered` to add. */
	private render(workspace: IRecentSessionWorkspace | undefined, offered: readonly IWorkspaceFolderCandidate[], expanded: boolean, busy: boolean): void {
		const extUri = this.uriIdentityService.extUri;
		const folders = workspace?.folders ?? [];
		const shownOffers = offered.slice(0, expanded ? MAX_EXPANDED_SUGGESTED_FOLDERS : MAX_SUGGESTED_FOLDERS);
		const hasMore = !expanded && offered.length > shownOffers.length;
		const key = JSON.stringify([workspace?.uri.toString(), workspace?.name, folders.map(folder => extUri.getComparisonKey(folder)), shownOffers.map(offer => extUri.getComparisonKey(offer.folder)), hasMore, busy]);
		if (key === this.rendered) {
			return;
		}
		// What had the keyboard takes it again where it is rendered anew: the folder or offer at its place, else the field
		const focused = dom.isAncestorOfActiveElement(this.element) && !this.input.hasFocus() ? dom.getActiveElement()?.getAttribute('data-focus') : undefined;
		this.rendered = key;
		this.focusables = { folder: [], offer: [] };
		this.rendering.clear();
		dom.clearNode(this.headerActions);
		dom.clearNode(this.folders);
		dom.clearNode(this.suggestions);

		this.element.classList.toggle('adding', !workspace);
		this.title.textContent = workspace ? localize('workspaceFoldersBar.title', "Workspace Folders") : localize('workspaceFoldersBar.newTitle', "New Workspace");
		this.hint.textContent = workspace
			? localize('workspaceFoldersBar.hint', "Sessions of {0} work in these folders", workspace.name)
			: localize('workspaceFoldersBar.newHint', "Choose the folders its sessions work in. The first one creates it.");
		if (workspace) {
			this.createIconButton(this.headerActions, Codicon.edit, localize('workspaceFoldersBar.edit', "Edit Workspace..."), () => void this.commandService.executeCommand(EDIT_SESSION_WORKSPACE_COMMAND_ID, workspace.uri), this.rendering);
		} else {
			this.createIconButton(this.headerActions, Codicon.close, localize('workspaceFoldersBar.cancel', "Cancel New Workspace"), () => this.cancelAdding(), this.rendering);
		}

		dom.setVisibility(folders.length > 0, this.folders);
		this.folders.setAttribute('aria-label', workspace ? localize('workspaceFoldersBar.foldersOf', "Folders of {0}", workspace.name) : '');
		folders.forEach((folder, index) => {
			const path = this.labelService.getUriLabel(folder, { relative: false });
			const item = dom.append(this.folders, dom.$('.session-workspace-folders-bar-folder', { role: 'listitem' }));
			const icon = dom.append(item, dom.$('span.session-workspace-editor-folder-icon', { 'aria-hidden': 'true' }));
			dom.append(item, dom.$('span.session-workspace-folders-bar-folder-label', undefined, basename(folder)));
			let repository: string | undefined;
			this.rendering.add(renderSessionWorkspaceFolderIcon(icon, folder, this.folderOwners, owner => repository = `${owner.owner}/${owner.repository}`));
			this.rendering.add(this.hoverService.setupDelayedHover(item, () => ({ content: repository ? localize('workspaceFoldersBar.folderWithRepository', "{0} ({1})", path, repository) : path, style: HoverStyle.Pointer }), this.hoverGroup));
			// A workspace keeps at least one folder
			if (folders.length > 1) {
				const remove = dom.append(item, dom.$<HTMLButtonElement>(`button.session-workspace-folders-bar-remove${ThemeIcon.asCSSSelector(Codicon.close)}`, { type: 'button', 'data-focus': `folder:${index}`, 'aria-label': localize('workspaceFoldersBar.removeFolder', "Remove {0} from Workspace", basename(folder)) }));
				remove.disabled = busy;
				this.focusables.folder.push(remove);
				this.rendering.add(dom.addDisposableListener(remove, dom.EventType.CLICK, () => void this.removeFolder(folder)));
			}
		});

		dom.setVisibility(shownOffers.length > 0, this.suggestions);
		shownOffers.forEach((offer, index) => {
			const path = this.labelService.getUriLabel(offer.folder, { relative: false });
			const suggestion = dom.append(this.suggestions, dom.$<HTMLButtonElement>('button.session-workspace-folders-bar-suggestion', { type: 'button', 'data-focus': `offer:${index}`, 'aria-label': localize('workspaceFoldersBar.addSuggestedFolder', "Add Folder {0}, {1}", offer.label, path) }));
			suggestion.disabled = busy;
			this.focusables.offer.push(suggestion);
			dom.append(suggestion, dom.$(`span.session-workspace-folders-bar-plus${ThemeIcon.asCSSSelector(Codicon.add)}`, { 'aria-hidden': 'true' }));
			const icon = dom.append(suggestion, dom.$('span.session-workspace-editor-folder-icon', { 'aria-hidden': 'true' }));
			dom.append(suggestion, dom.$('span.session-workspace-folders-bar-suggestion-label', undefined, offer.label));
			let repository: string | undefined;
			this.rendering.add(renderSessionWorkspaceFolderIcon(icon, offer.folder, this.folderOwners, owner => repository = `${owner.owner}/${owner.repository}`));
			// Below, where it leaves the workspace's folders above in view
			this.rendering.add(this.hoverService.setupDelayedHover(suggestion, () => ({ content: repository ? localize('workspaceFoldersBar.folderWithRepository', "{0} ({1})", path, repository) : path, style: HoverStyle.Pointer, position: { hoverPosition: HoverPosition.BELOW } }), this.hoverGroup));
			this.rendering.add(dom.addDisposableListener(suggestion, dom.EventType.CLICK, () => void this.addFolders([offer.folder])));
		});
		if (hasMore) {
			const more = dom.append(this.suggestions, dom.$<HTMLButtonElement>('button.session-workspace-folders-bar-suggestion.more', { type: 'button', 'data-focus': `offer:${shownOffers.length}` }, localize('workspaceFoldersBar.more', "More...")));
			more.setAttribute('aria-label', localize('workspaceFoldersBar.moreAriaLabel', "Show More Suggested Folders"));
			this.focusables.offer.push(more);
			this.rendering.add(dom.addDisposableListener(more, dom.EventType.CLICK, () => this.expanded.set(true, undefined)));
		}

		this.renderNotes(folders);
		if (focused) {
			this.restoreFocus(focused);
		}
	}

	/** Moves the keyboard to what is rendered at the place of what had it, by its `data-focus`: else to the one before it, else to the field. */
	private restoreFocus(focused: string): void {
		const [kind, position] = focused.split(':');
		const targets = kind === 'folder' ? this.focusables.folder : kind === 'offer' ? this.focusables.offer : [];
		const target = targets.at(Math.min(Number(position), targets.length - 1));
		if (target) {
			target.focus();
		} else {
			this.input.focus();
		}
	}

	/** Notes what applies to the folders, as the Workspace editor does: at once what the folders tell, then what their repositories do. */
	private renderNotes(folders: readonly URI[]): void {
		const extUri = this.uriIdentityService.extUri;
		const request = ++this.notesRequest;
		const show = (repositoryOf: (folder: URI) => string | undefined | null) => {
			const notes = getSessionWorkspaceFolderNotes(folders, repositoryOf, extUri);
			dom.clearNode(this.notes);
			for (const note of notes) {
				dom.append(this.notes, dom.$('.session-workspace-folders-bar-note', undefined, note));
			}
		};
		show(() => null);
		Promise.all(folders.map(folder => this.folderOwners.getRepositoryKey(folder))).then(repositories => {
			if (request === this.notesRequest && !this._store.isDisposed) {
				show(folder => repositories[folders.indexOf(folder)]);
			}
		}, error => this.logService.error(error));
	}

	/** An icon button of the bar, whose label is its hover. `store` takes what it listens to. */
	private createIconButton(container: HTMLElement, icon: ThemeIcon, label: string, run: () => void, store: DisposableStore): HTMLButtonElement {
		const button = dom.append(container, dom.$<HTMLButtonElement>(`button.session-workspace-folders-bar-button${ThemeIcon.asCSSSelector(icon)}`, { type: 'button', 'aria-label': label }));
		store.add(dom.addDisposableListener(button, dom.EventType.CLICK, run));
		store.add(this.hoverService.setupDelayedHover(button, { content: label, style: HoverStyle.Pointer }, this.hoverGroup));
		return button;
	}

	/**
	 * Reads the repositories that are next to `folders`, in the folders they are in, and offers them. Each of those
	 * folders is read once.
	 */
	private async readSiblings(folders: readonly URI[]): Promise<void> {
		const extUri = this.uriIdentityService.extUri;
		const request = ++this.siblingsRequest;
		const parents = getSiblingRepositoryParents(folders.filter(folder => folder.scheme === Schemas.file), extUri, MAX_SIBLING_PARENTS);
		const siblings = (await Promise.all(parents.map(parent => {
			const key = extUri.getComparisonKey(parent);
			let read = this.siblingsOfParent.get(key);
			if (!read) {
				read = this.findRepositories(parent);
				this.siblingsOfParent.set(key, read);
			}
			return read;
		}))).flat();
		// Not those of folders that were read for before, which may be read later
		if (request === this.siblingsRequest && !this._store.isDisposed) {
			this.siblings.set(siblings, undefined);
		}
	}

	/** The folders in `parent` that are Git repositories or worktrees, by name; none where `parent` can't be read. */
	private async findRepositories(parent: URI): Promise<readonly IWorkspaceFolderCandidate[]> {
		try {
			const children = (await this.fileService.resolve(parent)).children ?? [];
			const folders = children.filter(child => child.isDirectory && !child.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_SIBLING_FOLDERS);
			const repositories = await Promise.all(folders.map(async folder => await this.fileService.exists(joinPath(folder.resource, '.git')) ? folder.resource : undefined));
			return coalesce(repositories).map(folder => toWorkspaceFolderCandidate(folder));
		} catch (error) {
			this.logService.trace(`[SessionWorkspaceFoldersBar] Could not read the folders of ${parent.toString()}`, error);
			return [];
		}
	}

	/**
	 * Adds `folders` to `target`, the workspace the bar shows unless they were asked for earlier, such as a repository
	 * that took a while to clone: they are added to what the bar showed then, also when it shows something else by now.
	 * For a workspace that is being added, they create it, named after them, and the window is switched to it where it
	 * shows its workspaces in a rail; elsewhere the composer selects it.
	 */
	private async addFolders(folders: readonly URI[], target = this.getTarget()): Promise<void> {
		if (!folders.length || !target || this.busy.get() || this.changing) {
			return;
		}
		const extUri = this.uriIdentityService.extUri;
		const names = folders.map(folder => basename(folder)).join(', ');
		this.error.set(undefined, undefined);
		const keepFocus = this.keepFocus();
		this.changing = true;
		try {
			if (target.adding) {
				// Not once the user stopped adding it
				if (!this.activeSessionWorkspaceService.isAddingWorkspace.get()) {
					return;
				}
				const workspace = await this.sessionWorkspacesService.createWorkspace(getDefaultWorkspaceName(folders), folders);
				if (this.activeSessionWorkspaceService.enabled.get()) {
					await this.commandService.executeCommand(SWITCH_SESSION_WORKSPACE_COMMAND_ID, workspace.uri);
				} else {
					// Also where the window shows no rail: it is the workspace the rail opens in once it is turned on
					this.activeSessionWorkspaceService.setActiveWorkspace(workspace.uri);
					this.context.selectWorkspace(workspace);
				}
				status(localize('workspaceFoldersBar.created', "Created workspace {0} with {1}", workspace.name, names));
				return;
			}
			const workspace = this.sessionWorkspacesService.getWorkspace(target.workspace);
			if (!workspace || workspace.missing) {
				return;
			}
			const added = folders.filter(folder => !workspace.folders.some(existing => extUri.isEqual(existing, folder)));
			if (added.length) {
				await this.sessionWorkspacesService.updateWorkspace(workspace.uri, { folders: [...workspace.folders, ...added] });
				status(localize('workspaceFoldersBar.added', "Added {0} to {1}", added.map(folder => basename(folder)).join(', '), workspace.name));
			}
		} catch (error) {
			this.showError(error, localize('workspaceFoldersBar.addFailed', "Could not add {0}. See the log for details.", names));
		} finally {
			this.changing = false;
			keepFocus.dispose();
		}
	}

	private async removeFolder(folder: URI): Promise<void> {
		const workspace = this.workspace.get();
		const extUri = this.uriIdentityService.extUri;
		if (!workspace || this.busy.get() || this.changing || workspace.folders.length < 2) {
			return;
		}
		this.error.set(undefined, undefined);
		const keepFocus = this.keepFocus();
		this.changing = true;
		try {
			await this.sessionWorkspacesService.updateWorkspace(workspace.uri, { folders: workspace.folders.filter(existing => !extUri.isEqual(existing, folder)) });
			status(localize('workspaceFoldersBar.removed', "Removed {0} from {1}", basename(folder), workspace.name));
		} catch (error) {
			this.showError(error, localize('workspaceFoldersBar.removeFailed', "Could not remove {0}. See the log for details.", basename(folder)));
		} finally {
			this.changing = false;
			keepFocus.dispose();
		}
	}

	/**
	 * Keeps the keyboard in the bar, where it is there now, while the bar changes the workspace and for a moment after
	 * the returned disposable is disposed (see `keepFocusUntil`).
	 */
	private keepFocus(): IDisposable {
		if (!dom.isAncestorOfActiveElement(this.element)) {
			return Disposable.None;
		}
		this.keepFocusUntil = Number.POSITIVE_INFINITY;
		return toDisposable(() => this.keepFocusUntil = Date.now() + KEEP_FOCUS_MS);
	}

	/** A refusal of the workspaces service explains itself; any other error stays in the log. */
	private showError(error: Error, message: string): void {
		this.logService.error(error);
		this.error.set(error instanceof SessionWorkspaceError ? error.message : message, undefined);
	}

	private async browse(): Promise<void> {
		const target = this.getTarget();
		const folders = await this.fileDialogService.showOpenDialog({
			title: localize('workspaceFoldersBar.browseTitle', "Add Folder to Workspace"),
			openLabel: localize({ key: 'workspaceFoldersBar.select', comment: ['&& denotes a mnemonic'] }, "&&Select"),
			canSelectFiles: false,
			canSelectFolders: true,
			canSelectMany: true,
			defaultUri: this.workspace.get()?.folders.at(0),
		});
		if (folders?.length && !this._store.isDisposed) {
			await this.addFolders(folders, target);
		}
	}

	/** Adds what the user typed in the field: the folder of a path, or the clone of a repository. */
	private async addTyped(): Promise<void> {
		const typed = parseSessionWorkspaceFolderInput(this.input.value);
		const target = this.getTarget();
		if (!typed || !target || this.busy.get()) {
			return;
		}
		this.error.set(undefined, undefined);
		const hadFocus = this.input.hasFocus();
		const home = await this.pathService.userHome();
		let folder: URI | undefined;
		if (typed.kind === 'path') {
			const path = untildify(typed.path, home.fsPath);
			if (!isAbsolute(path)) {
				this.error.set(localize('workspaceFoldersBar.notAbsolute', "Enter the full path of a folder, such as {0}, or a repository's URL.", this.labelService.getUriLabel(joinPath(home, 'code', 'project'), { relative: false })), undefined);
				return;
			}
			const candidate = URI.file(path);
			const isFolder = await this.fileService.stat(candidate).then(stat => stat.isDirectory, () => false);
			if (!isFolder) {
				this.error.set(localize('workspaceFoldersBar.notFolder', "{0} is not a folder on this computer.", typed.path), undefined);
				return;
			}
			folder = candidate;
		} else {
			folder = await this.clone(typed.url, typed.name, home, target);
		}
		if (this._store.isDisposed) {
			return;
		}
		// The field is disabled while a repository is cloned, which takes the keyboard from it. Not from where the user
		// moved it meanwhile, such as to the chat's input.
		if (hadFocus && dom.getActiveElement() === this.element.ownerDocument.body) {
			this.input.focus();
		}
		if (folder) {
			this.input.value = '';
			await this.addFolders([folder], target);
		}
	}

	/**
	 * Clones the repository of `url` into a folder named `name`, next to the folders of `target`, and returns the clone.
	 * Where to is never asked. A folder of that name that is there already may be another repository, such as the one
	 * this is a fork of: it is not taken as the clone, and nothing is cloned over it.
	 */
	private async clone(url: string, name: string, home: URI, target: FoldersTarget): Promise<URI | undefined> {
		const parent = this.getCloneParent(home, target);
		const parentLabel = this.labelService.getUriLabel(parent, { relative: false });
		if (name && await this.fileService.stat(joinPath(parent, name)).then(() => true, () => false)) {
			this.error.set(localize('workspaceFoldersBar.cloneExists', "{0} is already in {1}. Add it by its path, or from the suggested folders.", name, parentLabel), undefined);
			return undefined;
		}
		this.busy.set(localize('workspaceFoldersBar.cloning', "Cloning {0} into {1}...", name || url, parentLabel), undefined);
		try {
			return await cloneRepository(this.commandService, this.notificationService, url, parent.fsPath);
		} finally {
			this.busy.set(undefined, undefined);
		}
	}

	/** Where a repository is cloned to: the folder Git clones to by default where the user set one, else the folder the first folder of `target` is in, else the user's home. */
	private getCloneParent(home: URI, target: FoldersTarget): URI {
		const configured = this.configurationService.getValue<string>('git.defaultCloneDirectory');
		if (configured) {
			return URI.file(untildify(configured, home.fsPath));
		}
		const extUri = this.uriIdentityService.extUri;
		const workspace = target.adding ? undefined : this.sessionWorkspacesService.getWorkspace(target.workspace);
		const anchor = [workspace?.folders.at(0), this.context.selectedFolder.get()].find(folder => folder?.scheme === Schemas.file);
		return getSiblingRepositoryParents(anchor ? [anchor] : [], extUri, 1).at(0) ?? home;
	}
}

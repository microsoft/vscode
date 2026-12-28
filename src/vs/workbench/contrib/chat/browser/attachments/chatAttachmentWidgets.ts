/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { $ } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { StandardMouseEvent } from '../../../../../base/browser/mouseEvent.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { decodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { IAction, Separator, toAction } from '../../../../../base/common/actions.js';
import { HoverStyle, IDelayedHoverOptions, type IHoverLifecycleOptions, type IHoverOptions, type IManagedHover } from '../../../../../base/browser/ui/hover/hover.js';
import { IHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegate.js';
import { createInstantHoverDelegate, getDefaultHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { HoverPosition } from '../../../../../base/browser/ui/hover/hoverWidget.js';
import { DomScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import * as event from '../../../../../base/common/event.js';
import { IMarkdownString, MarkdownString } from '../../../../../base/common/htmlContent.js';
import { Iterable } from '../../../../../base/common/iterator.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { Schemas } from '../../../../../base/common/network.js';
import { basename, dirname } from '../../../../../base/common/path.js';
import { isEqual, joinPath } from '../../../../../base/common/resources.js';
import { ScrollbarVisibility } from '../../../../../base/common/scrollable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { IRange } from '../../../../../editor/common/core/range.js';
import { EditorContextKeys } from '../../../../../editor/common/editorContextKeys.js';
import { LanguageFeatureRegistry } from '../../../../../editor/common/languageFeatureRegistry.js';
import { Location, SymbolKind } from '../../../../../editor/common/languages.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import { getIconClasses } from '../../../../../editor/common/services/getIconClasses.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { localize } from '../../../../../nls.js';
import { getFlatContextMenuActions } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { IMenuService, MenuId } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKey, IContextKeyService, IScopedContextKeyService, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { fillInSymbolsDragData } from '../../../../../platform/dnd/browser/dnd.js';
import { IOpenEditorOptions, registerOpenEditorListeners } from '../../../../../platform/editor/browser/editor.js';
import { ITextEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { FileKind, IFileService } from '../../../../../platform/files/common/files.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IMarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService, OpenOptions } from '../../../../../platform/opener/common/opener.js';
import { FolderThemeIcon, IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { isDark } from '../../../../../platform/theme/common/theme.js';
import { asCssVariable } from '../../../../../platform/theme/common/colorUtils.js';
import { fillEditorsDragData } from '../../../../browser/dnd.js';
import { computeEditorHoverTitle } from '../../../../browser/editor.js';
import { IFileLabelOptions, IResourceLabel, ResourceLabels } from '../../../../browser/labels.js';
import { StaticResourceContextKey } from '../../../../common/contextkeys.js';
import { GroupModelChangeKind } from '../../../../common/editor.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService, SIDE_GROUP } from '../../../../services/editor/common/editorService.js';
import { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { IDebugService, IDebugSession, REPL_VIEW_ID, State } from '../../../debug/common/debug.js';
import { Testing } from '../../../testing/common/constants.js';
import { ITestResultService } from '../../../testing/common/testResultService.js';
import { TestMessageType } from '../../../testing/common/testTypes.js';
import { revealInSideBarCommand } from '../../../files/browser/fileActions.contribution.js';
import { CellUri } from '../../../notebook/common/notebookCommon.js';
import { INotebookService } from '../../../notebook/common/notebookService.js';
import { toHistoryItemHoverContent } from '../../../scm/browser/scmHistory.js';
import { getHistoryItemEditorTitle } from '../../../scm/browser/util.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { BrowserEditorInput } from '../../../browserView/common/browserEditorInput.js';
import { BrowserViewSharingState, IBrowserViewWorkbenchService } from '../../../browserView/common/browserView.js';
import { IChatContentReference } from '../../common/chatService/chatService.js';
import { buildOpenSessionLinkForChat } from '../../../../../platform/agentHost/common/openSessionLink.js';
import { IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { AGENT_HOST_CHAT_OWNER_TIMEOUT_MS, resolveAgentHostChatOwner } from '../agentSessions/agentHost/agentHostChatOwner.js';
import { coerceImageBuffer } from '../../common/chatImageExtraction.js';
import { ChatConfiguration } from '../../common/constants.js';
import { ChatPasteAttachmentMetadata, getImageAttachmentLimit, isPastedTextArtifact, IChatRequestPasteVariableEntry, IChatRequestVariableEntry, IBrowserViewVariableEntry, IChatRequestChatReferenceVariableEntry, IChatRequestTranscriptContextVariableEntry, IDebugSessionVariableEntry, IElementVariableEntry, INotebookOutputVariableEntry, IPromptFileVariableEntry, IPromptTextVariableEntry, ISCMHistoryItemVariableEntry, ITestResultVariableEntry, OmittedState, PromptFileVariableKind, ChatRequestToolReferenceEntry, ISCMHistoryItemChangeVariableEntry, ISCMHistoryItemChangeRangeVariableEntry, ITerminalVariableEntry, isStringVariableEntry, resolveChatContextIcon, ChatContextIconPath } from '../../common/attachments/chatVariableEntries.js';
import { ILanguageModelChatMetadataAndIdentifier, ILanguageModelsService, isAutoLanguageModel } from '../../common/languageModels.js';
import { ILanguageModelToolsService, isToolSet } from '../../common/tools/languageModelToolsService.js';
import { getCleanPromptName } from '../../common/promptSyntax/config/promptFileLocations.js';
import { IChatResponseResourceFileSystemProvider } from '../../common/widget/chatResponseResourceFileSystemProvider.js';
import { canReopenDiffEditor } from '../../common/chatDiff.js';
import { IChatContextService } from '../contextContrib/chatContextService.js';
import { IChatImageCarouselService } from '../chatImageCarouselService.js';
import { createChatImageCopyActions } from '../chatImageActions.js';
import { createChatImageHoverContent } from '../../../../browser/chatImagePreview.js';
import { ChatImageReveal, IChatImageRevealOrigin } from './chatImageReveal.js';
import { GITHUB_CONTEXT_ATTACHMENT_ID_PREFIX } from '../../common/attachments/chatInlineAttachments.js';
import { GitHubResourceDetailsResolver, IGitHubResourceDetailsHover, parseGitHubReferenceTarget } from '../../../github/browser/githubResourceDetails.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IWorkbenchGitHubService } from '../../../../services/github/common/githubService.js';

const commonHoverOptions: Partial<IHoverOptions> = {
	style: HoverStyle.Pointer,
	position: {
		hoverPosition: HoverPosition.BELOW
	},
	trapFocus: true,
};
const commonHoverLifecycleOptions: IHoverLifecycleOptions = {
	groupId: 'chat-attachments',
};

const KEY_ELEMENT_HOVER_COMPUTED_STYLE_PROPERTIES = [
	'display',
	'position',
	'margin',
	'padding',
	'font-size',
	'font-family',
	'color',
	'background-color'
];

/**
 * Appends the container for an attachment pill's actions, which show while the pill is hovered or focused,
 * or while its host marks it with `chat-attachment-pin-actions`, see {@link updateChatAttachmentActions}.
 */
export function appendChatAttachmentActions(element: HTMLElement, store: DisposableStore): HTMLElement {
	element.classList.add('chat-attachment-has-actions');
	const actions = dom.append(element, $('span.chat-attachment-actions'));
	store.add(dom.addDisposableListener(element, dom.EventType.MOUSE_ENTER, () => updateChatAttachmentActions(element, true)));
	store.add(dom.addDisposableListener(element, dom.EventType.FOCUS_IN, () => updateChatAttachmentActions(element, true)));
	store.add(dom.addDisposableListener(element, dom.EventType.MOUSE_LEAVE, () => updateChatAttachmentActions(element)));
	store.add(dom.addDisposableListener(element, dom.EventType.FOCUS_OUT, () => updateChatAttachmentActions(element)));
	return actions;
}

/**
 * Shows the actions of an attachment pill while it is hovered, focused or pinned, and hides them otherwise.
 */
export function updateChatAttachmentActions(element: HTMLElement, show = false): void {
	show ||= element.matches(':hover') || dom.isAncestorOfActiveElement(element) || element.classList.contains('chat-attachment-pin-actions');
	if (show === element.classList.contains('chat-attachment-show-actions')) {
		return;
	}
	if (show) {
		// The pill keeps its width while it shows its actions, so it doesn't wrap to the next row away from the pointer.
		// Its label is shortened to make room for them instead.
		element.style.setProperty('--chat-attachment-width', dom.getWindow(element).getComputedStyle(element).width);
		element.classList.add('chat-attachment-show-actions');
	} else {
		element.classList.remove('chat-attachment-show-actions');
		element.style.removeProperty('--chat-attachment-width');
	}
}

/**
 * Adds an action button before the actions that the container already has. Actions are not tab stops.
 */
export function addChatAttachmentAction(actions: HTMLElement, store: DisposableStore, className: string, title: string, icon: ThemeIcon): Button {
	const button = store.add(new Button(actions, {
		supportIcons: true,
		hoverDelegate: store.add(createInstantHoverDelegate()),
		title,
	}));
	actions.prepend(button.element);
	button.element.classList.add('chat-attachment-action', className);
	button.element.tabIndex = -1;
	button.icon = icon;
	return button;
}

abstract class AbstractChatAttachmentWidget extends Disposable {
	public readonly element: HTMLElement;
	public readonly label: IResourceLabel;

	private _actions: HTMLElement | undefined;
	protected get actions(): HTMLElement {
		this._actions ??= appendChatAttachmentActions(this.element, this._store);
		return this._actions;
	}

	private readonly _onDidDelete: event.Emitter<Event> = this._register(new event.Emitter<Event>());
	get onDidDelete(): event.Event<Event> {
		return this._onDidDelete.event;
	}

	private readonly _onDidOpen: event.Emitter<void> = this._register(new event.Emitter<void>());
	get onDidOpen(): event.Event<void> {
		return this._onDidOpen.event;
	}

	constructor(
		protected readonly attachment: IChatRequestVariableEntry,
		private readonly options: { shouldFocusClearButton: boolean; supportsDeletion: boolean },
		container: HTMLElement,
		contextResourceLabels: ResourceLabels,
		protected readonly currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		@ICommandService protected readonly commandService: ICommandService,
		@IOpenerService protected readonly openerService: IOpenerService,
		@IConfigurationService protected readonly configurationService: IConfigurationService,
		@ITerminalService protected readonly terminalService?: ITerminalService,
	) {
		super();
		this.element = dom.append(container, $('.chat-attached-context-attachment.show-file-icons'));
		this.attachClearButton();
		this.label = contextResourceLabels.create(this.element, { supportIcons: true, hoverTargetOverride: this.element });
		this._register(this.label);
		this.element.tabIndex = 0;
		this.element.role = 'button';

		// Add middle-click support for removal
		this._register(dom.addDisposableListener(this.element, dom.EventType.AUXCLICK, (e: MouseEvent) => {
			if (e.button === 1 /* Middle Button */ && this.options.supportsDeletion && !this.attachment.range) {
				e.preventDefault();
				e.stopPropagation();
				this._onDidDelete.fire(e);
			}
		}));
	}

	protected modelSupportsVision() {
		return modelSupportsVision(this.currentLanguageModel);
	}

	private _hasClearButton = false;

	protected appendDeletionHint(ariaLabel: string): string {
		if (!this._hasClearButton) {
			return ariaLabel;
		}
		return localize('chat.attachment.withDeleteHint', "{0} (Delete)", ariaLabel);
	}

	protected attachClearButton() {

		// Pasted text artifacts keep their clear button: the pill is the primary
		// handle on content that only exists in the attachment.
		if ((this.attachment.range && !isPastedTextArtifact(this.attachment)) || !this.options.supportsDeletion) {
			// no clear button for attachments with ranges because range means
			// referenced from prompt
			return;
		}

		this._hasClearButton = true;

		const clearButton = addChatAttachmentAction(this.actions, this._store, 'chat-attachment-remove', localize('chat.attachment.clearButton', "Remove from context"), Codicon.closeCompact);
		this._register(event.Event.once(clearButton.onDidClick)((e) => {
			this._onDidDelete.fire(e);
		}));
		this._register(dom.addStandardDisposableListener(this.element, dom.EventType.KEY_DOWN, e => {
			if (e.keyCode === KeyCode.Backspace || e.keyCode === KeyCode.Delete) {
				e.preventDefault();
				e.stopPropagation();
				this._onDidDelete.fire(e.browserEvent);
			}
		}));
	}

	protected addResourceOpenHandlers(resource: URI, range: IRange | undefined): void {
		this.element.style.cursor = 'pointer';

		this._register(registerOpenEditorListeners(this.element, async options => {
			if (this.attachment.kind === 'directory') {
				await this.openResource(resource, options, true);
			} else {
				await this.openResource(resource, options, false, range);
			}
		}));
	}

	protected async openResource(resource: URI, options: Partial<IOpenEditorOptions>, isDirectory: true): Promise<void>;
	protected async openResource(resource: URI, options: Partial<IOpenEditorOptions>, isDirectory: false, range: IRange | undefined): Promise<void>;
	protected async openResource(resource: URI, openOptions: Partial<IOpenEditorOptions>, isDirectory?: boolean, range?: IRange): Promise<void> {
		if (isDirectory) {
			// Reveal Directory in explorer
			this.commandService.executeCommand(revealInSideBarCommand.id, resource);
			return;
		}

		if (resource.scheme === Schemas.vscodeTerminal) {
			this.terminalService?.openResource(resource);
			return;
		}

		// Open file in editor
		const openTextEditorOptions: ITextEditorOptions | undefined = range ? { selection: range } : undefined;
		const options: OpenOptions = {
			fromUserGesture: true,
			// Lets extensions, such as GitHub Pull Requests, open web links like other links in the workbench.
			allowContributedOpeners: true,
			openToSide: openOptions.openToSide,
			editorOptions: {
				...openTextEditorOptions,
				...openOptions.editorOptions
			},
		};

		await this.openerService.open(resource, options);
		this._onDidOpen.fire();
		this.element.focus();
	}
}

/**
 * Sets the label of a pill. The number of a GitHub issue or pull request is the suffix of the
 * label, which the pill keeps when it shortens the rest of the label to fit.
 */
function setAttachmentLabel(label: IResourceLabel, attachment: IChatRequestVariableEntry, name: string, description?: string): void {
	const reference = attachment.id.startsWith(GITHUB_CONTEXT_ATTACHMENT_ID_PREFIX) ? /^(?<name>.*\S)(?<number>\s*#\d+)$/.exec(name)?.groups : undefined;
	if (reference) {
		label.setLabel(reference.name, description, { suffix: reference.number, extraClasses: ['github-reference'] });
	} else {
		label.setLabel(name, description);
	}
}

function modelSupportsVision(currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined) {
	return isAutoLanguageModel(currentLanguageModel) || (currentLanguageModel?.metadata.capabilities?.vision ?? false);
}

export function getEffectiveImageOmittedState(omittedState: OmittedState | undefined, currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined, isCurrentInput: boolean | undefined): OmittedState | undefined {
	return isAutoLanguageModel(currentLanguageModel) && isCurrentInput && omittedState === OmittedState.Full
		? OmittedState.NotOmitted
		: omittedState;
}


/** Restored comparisons can be paste drafts or files materialized by the agent host. */
function isDiffSnapshot(attachment: IChatRequestVariableEntry): boolean {
	return attachment._meta?.[ChatPasteAttachmentMetadata.FileSnapshot] === true
		&& attachment._meta[ChatPasteAttachmentMetadata.TextArtifact] === true
		&& attachment._meta[ChatPasteAttachmentMetadata.Language] === 'diff';
}

export class FileAttachmentWidget extends AbstractChatAttachmentWidget {

	constructor(
		resource: URI,
		range: IRange | undefined,
		attachment: IChatRequestVariableEntry,
		correspondingContentReference: IChatContentReference | undefined,
		currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		options: { shouldFocusClearButton: boolean; supportsDeletion: boolean },
		container: HTMLElement,
		contextResourceLabels: ResourceLabels,
		@ICommandService commandService: ICommandService,
		@IOpenerService openerService: IOpenerService,
		@IConfigurationService configurationService: IConfigurationService,
		@IThemeService private readonly themeService: IThemeService,
		@IHoverService private readonly hoverService: IHoverService,
		@ILanguageModelsService private readonly languageModelsService: ILanguageModelsService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@IFileService private readonly fileService: IFileService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super(attachment, options, container, contextResourceLabels, currentLanguageModel, commandService, openerService, configurationService);

		const fileBasename = basename(resource.path);
		const fileDirname = dirname(resource.path);
		const friendlyName = `${fileBasename} ${fileDirname}`;
		let ariaLabel = range ? localize('chat.fileAttachmentWithRange', "Attached file, {0}, line {1} to line {2}", friendlyName, range.startLineNumber, range.endLineNumber) : localize('chat.fileAttachment', "Attached file, {0}", friendlyName);

		if (attachment.omittedState === OmittedState.Full) {
			ariaLabel = localize('chat.omittedFileAttachment', "Omitted this file: {0}", attachment.name);
			this.renderOmittedWarning(friendlyName, ariaLabel);
		} else if (isDiffSnapshot(attachment)) {
			ariaLabel = localize('chat.diffAttachment', "Attached comparison, {0}", attachment.name);
			this.label.setResource({ resource, name: attachment.name, range }, { fileKind: FileKind.FILE });
		} else {
			const fileOptions: IFileLabelOptions = { hidePath: true, title: correspondingContentReference?.options?.status?.description };
			this.label.setFile(resource, attachment.kind === 'file' ? {
				...fileOptions,
				fileKind: FileKind.FILE,
				range,
			} : {
				...fileOptions,
				fileKind: FileKind.FOLDER,
				icon: !this.themeService.getFileIconTheme().hasFolderIcons ? FolderThemeIcon : undefined
			});

			// If this is a folder whose contents would exceed the model's per-request image limit, surface a warning.
			if (attachment.kind === 'directory' && typeof attachment.imageCount === 'number') {
				const maxImagesPerRequest = getImageAttachmentLimit(currentLanguageModel?.metadata);
				if (maxImagesPerRequest !== undefined && attachment.imageCount > maxImagesPerRequest) {
					this.renderFolderImageLimitWarning(maxImagesPerRequest);
				}
			}
		}

		this.element.ariaLabel = this.appendDeletionHint(ariaLabel);
		if (attachment.kind === 'file') {
			this.attachSaveButton(resource, fileBasename, options.supportsDeletion);
		}

		this.instantiationService.invokeFunction(accessor => {
			this._register(hookUpResourceAttachmentDragAndContextMenu(accessor, this.element, resource));
		});
		this.addResourceOpenHandlers(resource, range);
	}

	private attachSaveButton(resource: URI, name: string, supportsDeletion: boolean): void {
		if (supportsDeletion) {
			return;
		}

		const saveButton = new Button(this.element, {
			supportIcons: true,
			hoverDelegate: createInstantHoverDelegate(),
			title: localize('chat.attachment.saveFileButton', "Save As...")
		});
		saveButton.element.classList.add('chat-attached-context-download-button');
		saveButton.element.tabIndex = -1;
		saveButton.icon = Codicon.cloudDownload;
		this.element.insertBefore(saveButton.element, this.label.element);
		this._register(saveButton);
		this._register(saveButton.onDidClick(async e => {
			e.preventDefault();
			e.stopPropagation();
			const defaultUri = joinPath(await this.fileDialogService.defaultFilePath(), name);
			const target = await this.fileDialogService.showSaveDialog({ defaultUri });
			if (!target) {
				return;
			}

			try {
				await this.fileService.copy(resource, target, true);
			} catch (error) {
				this.notificationService.error(localize('chat.attachment.saveFileError', "Failed to save file: {0}", error));
			}
		}));
	}

	private renderOmittedWarning(friendlyName: string, ariaLabel: string) {
		const pillIcon = dom.$('div.chat-attached-context-pill', {}, dom.$('span.codicon.codicon-warning-compact'));
		const textLabel = dom.$('span.chat-attached-context-custom-text', {}, friendlyName);
		this.element.appendChild(pillIcon);
		this.element.appendChild(textLabel);

		const hoverElement = dom.$('div.chat-attached-context-hover');
		hoverElement.setAttribute('aria-label', ariaLabel);
		this.element.classList.add('warning');

		hoverElement.textContent = localize('chat.fileAttachmentHover', "{0} does not support this file type.", this.currentLanguageModel ? this.languageModelsService.lookupLanguageModel(this.currentLanguageModel.identifier)?.name : this.currentLanguageModel ?? 'This model');
		this._register(this.hoverService.setupDelayedHover(this.element, {
			...commonHoverOptions,
			content: hoverElement,
		}, commonHoverLifecycleOptions));
	}

	private renderFolderImageLimitWarning(limit: number) {
		this.element.classList.add('warning');

		const hoverElement = dom.$('div.chat-attached-context-hover');
		hoverElement.textContent = localize(
			'chat.folderImageLimitExceededHover',
			"This folder contains more than {0} images, which exceeds the maximum per request. Older images will not be sent.",
			limit,
		);
		this._register(this.hoverService.setupDelayedHover(this.element, {
			...commonHoverOptions,
			content: hoverElement,
		}, commonHoverLifecycleOptions));
	}
}


export class TerminalCommandAttachmentWidget extends AbstractChatAttachmentWidget {

	constructor(
		attachment: ITerminalVariableEntry,
		currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		options: { shouldFocusClearButton: boolean; supportsDeletion: boolean },
		container: HTMLElement,
		contextResourceLabels: ResourceLabels,
		@ICommandService commandService: ICommandService,
		@IOpenerService openerService: IOpenerService,
		@IConfigurationService configurationService: IConfigurationService,
		@IHoverService private readonly hoverService: IHoverService,
		@ITerminalService protected override readonly terminalService: ITerminalService,
	) {
		super(attachment, options, container, contextResourceLabels, currentLanguageModel, commandService, openerService, configurationService, terminalService);

		const ariaLabel = localize('chat.terminalCommand', "Terminal command, {0}", attachment.command);
		const clickHandler = () => this.openResource(attachment.resource, { editorOptions: { preserveFocus: true } }, false, undefined);

		this._register(createTerminalCommandElements(this.element, attachment, ariaLabel, this.hoverService, clickHandler));

		this._register(dom.addDisposableListener(this.element, dom.EventType.KEY_DOWN, async (e: KeyboardEvent) => {
			const event = new StandardKeyboardEvent(e);
			if (event.equals(KeyCode.Enter) || event.equals(KeyCode.Space)) {
				dom.EventHelper.stop(e, true);
				await clickHandler();
			}
		}));

		this.element.ariaLabel = this.appendDeletionHint(ariaLabel);
	}
}

const enum TerminalConstants {
	MaxAttachmentOutputLineCount = 5,
	MaxAttachmentOutputLineLength = 80,
}

function createTerminalCommandElements(
	element: HTMLElement,
	attachment: ITerminalVariableEntry,
	ariaLabel: string,
	hoverService: IHoverService,
	clickHandler: () => Promise<void>
): IDisposable {
	const disposable = new DisposableStore();
	element.ariaLabel = ariaLabel;
	element.style.cursor = 'pointer';

	const terminalIconSpan = dom.$('span');
	terminalIconSpan.classList.add(...ThemeIcon.asClassNameArray(Codicon.terminal));
	const pillIcon = dom.$('div.chat-attached-context-pill', {}, terminalIconSpan);
	const textLabel = dom.$('span.chat-attached-context-custom-text', {}, attachment.command);
	element.appendChild(pillIcon);
	element.appendChild(textLabel);

	disposable.add(dom.addDisposableListener(element, dom.EventType.CLICK, e => {
		e.preventDefault();
		e.stopPropagation();
		clickHandler();
	}));

	disposable.add(hoverService.setupDelayedHover(element, () => getHoverContent(ariaLabel, attachment), commonHoverLifecycleOptions));
	return disposable;
}

function getHoverContent(ariaLabel: string, attachment: ITerminalVariableEntry): IDelayedHoverOptions {
	{
		const hoverElement = dom.$('div.chat-attached-context-hover');
		hoverElement.setAttribute('aria-label', ariaLabel);

		const commandTitle = dom.$('div', {}, typeof attachment.exitCode === 'number'
			? localize('chat.terminalCommandHoverCommandTitleExit', "Command: {0}, exit code: {1}", attachment.command, attachment.exitCode)
			: localize('chat.terminalCommandHoverCommandTitle', "Command"));
		commandTitle.classList.add('attachment-additional-info');
		const commandBlock = dom.$('pre.chat-terminal-command-block');
		hoverElement.append(commandTitle, commandBlock);

		if (attachment.output && attachment.output.trim().length > 0) {
			const outputTitle = dom.$('div', {}, localize('chat.terminalCommandHoverOutputTitle', "Output:"));
			outputTitle.classList.add('attachment-additional-info');
			const outputBlock = dom.$('pre.chat-terminal-command-output');
			const fullOutputLines = attachment.output.split('\n');
			const hoverOutputLines = [];
			for (const line of fullOutputLines) {
				if (hoverOutputLines.length >= TerminalConstants.MaxAttachmentOutputLineCount) {
					hoverOutputLines.push('...');
					break;
				}
				const trimmed = line.trim();
				if (trimmed.length === 0) {
					continue;
				}
				if (trimmed.length > TerminalConstants.MaxAttachmentOutputLineLength) {
					hoverOutputLines.push(`${trimmed.slice(0, TerminalConstants.MaxAttachmentOutputLineLength)}...`);
				} else {
					hoverOutputLines.push(trimmed);
				}
			}
			outputBlock.textContent = hoverOutputLines.join('\n');
			hoverElement.append(outputTitle, outputBlock);
		}

		return {
			...commonHoverOptions,
			content: hoverElement,
		};
	}
}

export interface IChatImageBase64Data {
	readonly data: string;
	readonly mimeType: string;
}

export class ImageAttachmentWidget extends AbstractChatAttachmentWidget {
	readonly canOpen: boolean;

	constructor(
		resource: URI | undefined,
		attachment: IChatRequestVariableEntry,
		currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		options: { shouldFocusClearButton: boolean; supportsDeletion: boolean; isCurrentInput?: boolean; showImageInHover?: boolean; imagePresentation?: 'thumbnail' | 'inline'; imageReveal?: IChatImageRevealOrigin; imageDimensions?: ResourceMap<dom.IDimension>; imageBase64Data?: IChatImageBase64Data; markUp?: () => Promise<void> },
		container: HTMLElement,
		contextResourceLabels: ResourceLabels,
		@ICommandService commandService: ICommandService,
		@IOpenerService openerService: IOpenerService,
		@IConfigurationService configurationService: IConfigurationService,
		@IHoverService private readonly hoverService: IHoverService,
		@ILanguageModelsService private readonly languageModelsService: ILanguageModelsService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ILabelService private readonly labelService: ILabelService,
		@IChatImageCarouselService private readonly chatImageCarouselService: IChatImageCarouselService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@IFileService private readonly fileService: IFileService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super(attachment, options, container, contextResourceLabels, currentLanguageModel, commandService, openerService, configurationService);
		this.element.classList.add('image-attachment');

		const modelName = currentLanguageModel?.metadata.name;
		const omittedState = getEffectiveImageOmittedState(attachment.omittedState, currentLanguageModel, options.isCurrentInput);
		const ref = attachment.references?.[0]?.reference;
		resource = ref && URI.isUri(ref) ? ref : undefined;
		const imageData = coerceImageBuffer(attachment.value);
		// A click opens the Images Preview, where the image can be marked up, or else its file, or else its markup.
		const canPreview = (!!resource || !!imageData) && configurationService.getValue<boolean>(ChatConfiguration.ImageCarouselEnabled);
		const clickMarksUp = !canPreview && !resource && !!options.markUp;
		const clickOffersMarkUp = canPreview && !!options.markUp;
		this.canOpen = canPreview || !!resource || clickMarksUp;
		let ariaLabel: string;
		if (omittedState === OmittedState.Full && modelName && !modelSupportsVision(currentLanguageModel)) {
			ariaLabel = localize('chat.unsupportedImageAttachment', "Image not sent because {0} does not support images: {1}", modelName, attachment.name);
		} else if (omittedState === OmittedState.Full) {
			ariaLabel = localize('chat.omittedImageAttachment', "Omitted this image: {0}", attachment.name);
		} else if (omittedState === OmittedState.Partial) {
			ariaLabel = localize('chat.partiallyOmittedImageAttachment', "Partially omitted this image: {0}", attachment.name);
		} else if (omittedState === OmittedState.ImageLimitExceeded) {
			ariaLabel = localize('chat.imageLimitExceededAttachment', "Image not sent due to limit: {0}", attachment.name);
		} else {
			ariaLabel = clickOffersMarkUp
				? localize('chat.markUpImageAttachment', "Attached image, {0}. Press Enter to preview or mark it up.", attachment.name)
				: clickMarksUp
					? localize('chat.markUpOnlyImageAttachment', "Attached image, {0}. Press Enter to mark it up.", attachment.name)
					: localize('chat.imageAttachment', "Attached image, {0}", attachment.name);
		}

		const clickHandler = async () => {
			if (canPreview) {
				await this.openInCarousel(attachment.id, attachment.name, imageData, resource, options.isCurrentInput);
			} else if (resource) {
				await this.openResource(resource, { editorOptions: { preserveFocus: true } }, false, undefined);
			} else if (options.markUp) {
				await options.markUp();
			}
		};

		const currentLanguageModelName = this.currentLanguageModel ? this.languageModelsService.lookupLanguageModel(this.currentLanguageModel.identifier)?.name ?? this.currentLanguageModel.identifier : 'Current model';

		const fullName = resource ? this.labelService.getUriLabel(resource) : (attachment.fullName || attachment.name);
		const hoverHint = clickOffersMarkUp
			? localize('chat.markUpImageAttachmentHint', "Click to preview or mark up this image.")
			: clickMarksUp
				? localize('chat.markUpOnlyImageAttachmentHint', "Click to mark up this image.")
				: undefined;

		// Reads the image from its resource, so that a copy of an image whose bytes are not at hand
		// is made of the image itself and not of the smaller thumbnail that is shown for it.
		const readResource = resource ? async () => (await this.fileService.readFile(resource)).value.buffer : undefined;

		if (options.imagePresentation === 'inline' && omittedState !== OmittedState.Full && omittedState !== OmittedState.ImageLimitExceeded && (!currentLanguageModel || modelSupportsVision(currentLanguageModel))) {
			this._register(this.renderInlineImage(resource, attachment.name, fullName, options.imageBase64Data ?? imageData, ariaLabel, options.imageReveal, options.imageDimensions));
		} else {
			const imageElements = this._register(new MutableDisposable<IDisposable>());
			const renderImageElements = (buffer: Uint8Array | undefined) => {
				imageElements.value = createImageElements(resource, attachment.name, fullName, this.element, buffer, attachment.id, this.hoverService, ariaLabel, currentLanguageModelName, clickHandler, this.currentLanguageModel, omittedState, options.isCurrentInput === true, options.showImageInHover ?? true, image => this.instantiationService.invokeFunction(accessor =>
					hookUpResourceContextMenu(accessor, image, resource, MenuId.ChatImageContext, createChatImageCopyActions(accessor, image, resource, buffer ? async () => buffer : readResource, attachment.kind === 'image' ? attachment.mimeType : undefined), this.element)), hoverHint);
				// createImageElements resets the label; restore the deletion hint after each render.
				this.element.ariaLabel = this.appendDeletionHint(ariaLabel);
			};
			// Without bytes, the thumbnail of an earlier render stands in, so that rendering the attachment again does not flash the file icon.
			renderImageElements(imageData);

			// Hydrated attachments need disk bytes so the preview does not fall back to a generic file icon.
			if (!imageData && resource && omittedState !== OmittedState.Full && omittedState !== OmittedState.ImageLimitExceeded) {
				void this.loadImageBytes(resource, renderImageElements);
			}
		}
		this.attachSaveButton(resource, imageData, attachment.name, options.supportsDeletion);
		if (options.markUp) {
			this.attachMarkUpButton(options.markUp);
		}

		// Wire up click + keyboard (Enter/Space) open handlers
		if (this.canOpen) {
			this.element.style.cursor = 'pointer';
			this._register(registerOpenEditorListeners(this.element, async () => {
				await clickHandler();
			}));
		}

		const imageBase64Data = options.imageBase64Data;
		const readData = imageBase64Data
			? async () => decodeBase64(imageBase64Data.data).buffer
			: imageData
				? async () => imageData
				: readResource;
		instantiationService.invokeFunction(accessor => {
			const actions = createChatImageCopyActions(accessor, this.element, resource, readData, imageBase64Data?.mimeType ?? (attachment.kind === 'image' ? attachment.mimeType : undefined));
			this._register(resource
				? hookUpResourceAttachmentDragAndContextMenu(accessor, this.element, resource, actions, MenuId.ChatImageContext)
				: hookUpResourceContextMenu(accessor, this.element, resource, MenuId.ChatImageContext, actions));
		});
	}

	private renderInlineImage(resource: URI | undefined, name: string, fullName: string, imageData: Uint8Array | IChatImageBase64Data | undefined, ariaLabel: string, imageReveal: IChatImageRevealOrigin | undefined, imageDimensions: ResourceMap<dom.IDimension> | undefined): IDisposable {
		const store = new DisposableStore();
		const image = dom.$<HTMLImageElement>('img.chat-attached-context-pill-image', { alt: '' });
		const status = dom.$('span.chat-attached-context-image-status', undefined, localize('chat.loadingImage', "Loading image..."));
		const imageContainer = imageReveal ? dom.$('div', undefined, image) : image;
		const preview = dom.append(this.element, dom.$('.chat-attached-context-pill', undefined, imageContainer, status));
		const reveal = imageReveal ? store.add(this.instantiationService.createInstance(ChatImageReveal, imageContainer, image, imageReveal)) : undefined;
		if (reveal) {
			dom.hide(status);
		}
		const hover = dom.$('.chat-attached-context-hover', { 'aria-label': ariaLabel }, dom.$('.chat-attached-context-url', undefined, fullName));
		const imageUrl = store.add(new MutableDisposable<IDisposable>());
		const dimensions = resource && !imageReveal ? imageDimensions?.get(resource) : undefined;
		if (dimensions) {
			image.style.width = `${dimensions.width}px`;
			image.style.aspectRatio = `${dimensions.width} / ${dimensions.height}`;
			image.style.maxWidth = `min(100%, calc(var(--chat-generated-image-max-height) * ${dimensions.width} / ${dimensions.height}))`;
			image.style.visibility = 'hidden';
			dom.hide(status);
		} else {
			dom.hide(image);
		}
		const clearSizeHint = () => {
			image.style.width = '';
			image.style.aspectRatio = '';
			image.style.maxWidth = '';
			image.style.visibility = '';
		};
		this.element.ariaLabel = this.appendDeletionHint(ariaLabel);
		this.element.setAttribute('aria-busy', 'true');
		store.add(this.hoverService.setupDelayedHover(this.element, { ...commonHoverOptions, content: hover }));
		store.add(toDisposable(() => {
			image.removeAttribute('src');
			preview.remove();
		}));

		const showError = (detail?: string) => {
			if (store.isDisposed) {
				return;
			}
			const message = localize('chat.imagePreviewLoadError', "Unable to load image: {0}", name);
			this.element.classList.add('image-load-error');
			this.element.setAttribute('aria-busy', 'false');
			this.element.ariaLabel = this.appendDeletionHint(message);
			status.textContent = message;
			hover.textContent = detail ? localize('chat.imagePreviewLoadErrorDetails', "{0}\n{1}", message, detail) : message;
			if (resource) {
				imageDimensions?.delete(resource);
			}
			clearSizeHint();
			reveal?.dispose();
			dom.show(status);
			dom.hide(image);
		};
		store.add(dom.addDisposableListener(image, dom.EventType.LOAD, event => {
			this.element.setAttribute('aria-busy', 'false');
			status.remove();
			if (resource && image.naturalWidth > 0 && image.naturalHeight > 0) {
				imageDimensions?.set(resource, { width: image.naturalWidth, height: image.naturalHeight });
			}
			clearSizeHint();
			dom.show(image);
			reveal?.reveal(event.timeStamp);
		}));
		store.add(dom.addDisposableListener(image, dom.EventType.ERROR, () => showError()));

		const render = (buffer: Uint8Array) => {
			if (store.isDisposed) {
				return;
			}
			if (!buffer.byteLength) {
				showError();
				return;
			}
			const url = URL.createObjectURL(new Blob([buffer as Uint8Array<ArrayBuffer>]));
			imageUrl.value = toDisposable(() => URL.revokeObjectURL(url));
			image.src = url;
		};
		if (imageData && !(imageData instanceof Uint8Array)) {
			image.src = `data:${imageData.mimeType};base64,${imageData.data}`;
		} else if (imageData) {
			render(imageData);
		} else if (resource) {
			void this.loadImageBytes(resource, render, showError);
		} else {
			showError();
		}
		return store;
	}

	private async loadImageBytes(resource: URI, render: (buffer: Uint8Array) => void, onError?: (message: string) => void): Promise<void> {
		let content: VSBuffer;
		try {
			content = (await this.fileService.readFile(resource)).value;
		} catch (error) {
			if (!this._store.isDisposed) {
				onError?.(toErrorMessage(error));
			}
			return;
		}
		if (this._store.isDisposed) {
			return;
		}
		render(content.buffer);
	}

	private async openInCarousel(id: string, name: string, data: Uint8Array | undefined, referenceUri: URI | undefined, preferCurrentInput: boolean | undefined): Promise<void> {
		const resource = referenceUri ?? URI.from({ scheme: 'data', path: `${id}/${encodeURIComponent(name)}` });
		await this.chatImageCarouselService.openCarouselAtResource(resource, data, { preferCurrentInput });
	}

	private attachSaveButton(resource: URI | undefined, imageData: Uint8Array | undefined, name: string, supportsDeletion: boolean): void {
		if (supportsDeletion || (!resource && !imageData)) {
			return;
		}

		const saveButton = new Button(this.element, {
			supportIcons: true,
			hoverDelegate: createInstantHoverDelegate(),
			title: localize('chat.attachment.saveImageButton', "Save Image As...")
		});
		saveButton.element.classList.add('chat-attached-context-download-button');
		saveButton.element.tabIndex = -1;
		saveButton.icon = Codicon.cloudDownload;
		this._register(saveButton);
		this._register(saveButton.onDidClick(async e => {
			e.preventDefault();
			e.stopPropagation();
			const defaultUri = joinPath(await this.fileDialogService.defaultFilePath(), name);
			const target = await this.fileDialogService.showSaveDialog({ defaultUri });
			if (!target) {
				return;
			}

			try {
				if (resource) {
					await this.fileService.copy(resource, target, true);
				} else if (imageData) {
					await this.fileService.writeFile(target, VSBuffer.wrap(imageData));
				}
			} catch (error) {
				this.notificationService.error(localize('chat.attachment.saveImageError', "Failed to save image: {0}", error));
			}
		}));
	}

	/**
	 * Adds a direct Mark Up action. Like Remove, it is not a tab stop:
	 * Enter on the pill opens Images Preview, which has its own Mark Up action.
	 */
	private attachMarkUpButton(markUp: () => Promise<void>): void {
		const markUpButton = addChatAttachmentAction(this.actions, this._store, 'chat-attached-context-mark-up-button', localize('chat.attachment.markUpButton', "Mark Up"), Codicon.editCompact);
		let markingUp = false;
		this._register(markUpButton.onDidClick(async e => {
			e.preventDefault();
			e.stopPropagation();
			// The second click of a double click would start another markup.
			if (markingUp) {
				return;
			}
			markingUp = true;
			try {
				await markUp();
			} finally {
				markingUp = false;
			}
		}));
		// A double click on the pill opens its preview, which would show behind the markup.
		this._register(dom.addDisposableListener(markUpButton.element, dom.EventType.DBLCLICK, e => dom.EventHelper.stop(e, true)));
	}
}

function createImageElements(resource: URI | undefined, name: string, fullName: string,
	element: HTMLElement,
	buffer: ArrayBuffer | Uint8Array | undefined,
	cacheKey: string,
	hoverService: IHoverService, ariaLabel: string,
	currentLanguageModelName: string | undefined,
	clickHandler: () => void,
	currentLanguageModel?: ILanguageModelChatMetadataAndIdentifier,
	omittedState?: OmittedState,
	useCompactWarningIcon = false,
	showImageInHover = true,
	imageContextMenu?: (image: HTMLImageElement) => IDisposable,
	hoverHint?: string): IDisposable {

	const disposable = new DisposableStore();
	if (omittedState === OmittedState.Partial) {
		element.classList.add('partial-warning');
	}

	element.ariaLabel = ariaLabel;
	element.style.position = 'relative';

	if (resource) {
		element.style.cursor = 'pointer';
	}
	const createPillIcon = (icon: ThemeIcon) => {
		const iconElement = dom.$('span');
		iconElement.classList.add(...ThemeIcon.asClassNameArray(icon));
		return dom.$('div.chat-attached-context-pill', {}, iconElement);
	};
	const supportsVision = modelSupportsVision(currentLanguageModel);
	const isUnsupported = (!supportsVision && !!currentLanguageModel) || omittedState === OmittedState.Full;
	const isLimitExceeded = omittedState === OmittedState.ImageLimitExceeded;
	// The icon is the placeholder until the thumbnail is ready, so it only warns when no preview
	// follows. Without a known model, as for a tool result, nothing is wrong with the image.
	const showsPreview = !isUnsupported && !isLimitExceeded;
	const warningIcon = useCompactWarningIcon ? Codicon.warningCompact : Codicon.warning;
	const pillIcon = createPillIcon(supportsVision || showsPreview ? Codicon.fileMediaCompact : warningIcon);
	const textLabel = dom.$('span.chat-attached-context-custom-text', {}, name);
	element.appendChild(pillIcon);
	element.appendChild(textLabel);

	// Tracks the currently rendered pill so it can be swapped without querying the DOM.
	let currentPill: HTMLElement = pillIcon;
	const replacePill = (pill: HTMLElement) => {
		currentPill.replaceWith(pill);
		currentPill = pill;
	};

	const hoverElement = dom.$('div.chat-attached-context-hover');
	hoverElement.setAttribute('aria-label', ariaLabel);

	if (isUnsupported) {
		element.classList.add('warning');
		hoverElement.textContent = localize('chat.imageAttachmentHover', "{0} does not support images.", currentLanguageModelName ?? 'This model');
		disposable.add(hoverService.setupDelayedHover(element, {
			content: hoverElement,
			style: HoverStyle.Pointer,
		}));
	} else if (isLimitExceeded) {
		element.classList.add('warning');
		const maxImagesPerRequest = getImageAttachmentLimit(currentLanguageModel?.metadata);
		hoverElement.textContent = maxImagesPerRequest !== undefined
			? localize('chat.imageLimitExceededHover', "This image was not sent because the maximum of {0} images per request was exceeded.", maxImagesPerRequest)
			: localize('chat.imageLimitExceededHoverUnknownLimit', "This image was not sent because this model's image limit was exceeded.");
		disposable.add(hoverService.setupDelayedHover(element, {
			content: hoverElement,
			style: HoverStyle.Pointer,
		}));
	} else {
		const onImageFailed = () => {
			// reset to original icon on error or invalid image
			const pillIcon = createPillIcon(Codicon.fileMediaCompact);
			replacePill(pillIcon);
		};
		const hoverFullName = omittedState === OmittedState.Partial ? localize('chat.imageAttachmentWarning', "This GIF was partially omitted - current frame will be sent.") : fullName;
		const hoverContent = createChatImageHoverContent(resource, hoverFullName, buffer, cacheKey, undefined, resource ? clickHandler : undefined, (url, isThumbnail, hoverImage) => {
			if (isThumbnail) {
				const pillImg = dom.$('img.chat-attached-context-pill-image', { src: url, alt: '' });
				const pill = dom.$('div.chat-attached-context-pill', {}, pillImg);
				replacePill(pill);
			}
			hoverImage.onerror = onImageFailed;
			if (imageContextMenu) {
				hoverImage.alt = name;
				hoverImage.tabIndex = 0;
				disposable.add(imageContextMenu(hoverImage));
			}
		}, '', showImageInHover, undefined, element);
		disposable.add(hoverContent.disposable);
		const hoverElement = hoverContent.element;
		if (hoverHint) {
			hoverElement.append(dom.$('.chat-image-hover-location-separator.chat-attached-context-url-separator'), dom.$('.chat-image-hover-location.chat-attached-context-url', undefined, hoverHint));
		}
		hoverElement.setAttribute('aria-label', ariaLabel);
		disposable.add(hoverService.setupDelayedHover(element, {
			content: hoverElement,
			style: HoverStyle.Pointer,
			additionalClasses: ['chat-image-attachment-hover'],
		}));
	}

	// Remove old DOM so the widget can safely re-render after hydrated bytes load.
	disposable.add(toDisposable(() => {
		currentPill.remove();
		textLabel.remove();
	}));

	return disposable;
}

/**
 * Opens a pasted-text attachment so its full contents can be reviewed; the
 * attachment pill is otherwise the only handle on that text. The contents are
 * derived from the attachment on demand — so nothing is held for an artifact
 * that is never opened — and backed by a read-only resource keyed on the
 * attachment, which keeps one editor per artifact and prevents edits that would
 * not reach the attachment. The association is dropped once the editor closes.
 */
export async function openPastedTextArtifact(accessor: ServicesAccessor, attachment: IChatRequestPasteVariableEntry): Promise<void> {
	const editorService = accessor.get(IEditorService);
	const owned = accessor.get(IChatResponseResourceFileSystemProvider)
		.associate(VSBuffer.fromString(attachment.code).buffer, { id: attachment.id, name: isDiffSnapshot(attachment) ? attachment.fileName : attachment.name });

	try {
		await editorService.openEditor({ resource: owned.resource, options: { pinned: true } });
	} catch (error) {
		owned.dispose();
		throw error;
	}

	// Watched only once the editor is open, so an editor this open replaces cannot
	// be mistaken for the artifact's own editor closing.
	const listener = editorService.onDidCloseEditor(() => {
		if (!editorService.editors.some(editor => isEqual(editor.resource, owned.resource))) {
			owned.dispose();
			listener.dispose();
		}
	});
}

export class PasteAttachmentWidget extends AbstractChatAttachmentWidget {

	constructor(
		attachment: IChatRequestPasteVariableEntry,
		currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		options: { shouldFocusClearButton: boolean; supportsDeletion: boolean },
		container: HTMLElement,
		contextResourceLabels: ResourceLabels,
		@ICommandService commandService: ICommandService,
		@IOpenerService openerService: IOpenerService,
		@IConfigurationService configurationService: IConfigurationService,
		@IHoverService private readonly hoverService: IHoverService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IEditorService editorService: IEditorService,
		@IEditorGroupsService editorGroupsService: IEditorGroupsService,
		@IModelService modelService: IModelService,
	) {
		super(attachment, options, container, contextResourceLabels, currentLanguageModel, commandService, openerService, configurationService);

		if (attachment.diff || isDiffSnapshot(attachment)) {
			const editor = attachment.diff?.editor;
			this.element.ariaLabel = this.appendDeletionHint(localize('chat.diffAttachment', "Attached comparison, {0}", attachment.name));
			const updateLabel = () => {
				const isPreview = !!editor && canReopenDiffEditor(editor, modelService) && editorGroupsService.groups.some(group => group.previewEditor?.matches(editor));
				this.label.setResource({
					name: attachment.name,
					description: attachment.diff?.description,
					resource: editor ? { primary: editor.modified.resource, secondary: editor.original.resource } : undefined,
				}, {
					title: computeEditorHoverTitle(attachment.diff?.title ?? attachment.name, isPreview),
					italic: isPreview,
					extraClasses: editor ? undefined : ['file-icon', 'diff-lang-file-icon'],
					hideIcon: configurationService.getValue('workbench.editor.showIcons') === false,
				});
			};
			updateLabel();
			const openPatch = () => this.instantiationService.invokeFunction(openPastedTextArtifact, attachment);
			if (editor) {
				this._register(editorService.onDidEditorsChange(({ event }) => {
					if ((event.kind === GroupModelChangeKind.EDITOR_OPEN || event.kind === GroupModelChangeKind.EDITOR_CLOSE || event.kind === GroupModelChangeKind.EDITOR_PIN) && event.editor?.matches(editor)) {
						updateLabel();
					}
				}));
				this._register(this.instantiationService.invokeFunction(hookUpResourceContextMenu, this.element, undefined, MenuId.ChatInputResourceAttachmentContext, () => [
					toAction({ id: 'workbench.action.chat.openAttachedPatch', label: localize('chat.openAttachedPatch', "Open Attached Patch"), run: openPatch }),
				]));
			}
			this.element.style.cursor = 'pointer';
			this._register(registerOpenEditorListeners(this.element, async ({ editorOptions, openToSide }) => {
				// Don't create new untitled buffers for a content-only drop or a discarded comparison.
				if (!editor || !canReopenDiffEditor(editor, modelService)) {
					await openPatch();
					return;
				}
				await editorService.openEditor({ ...editor, options: editorOptions }, openToSide ? SIDE_GROUP : undefined);
			}));
			return;
		}

		const ariaLabel = localize('chat.attachment', "Attached context, {0}", attachment.name);
		this.element.ariaLabel = this.appendDeletionHint(ariaLabel);

		const classNames = ['file-icon', `${attachment.language}-lang-file-icon`];
		let resource: URI | undefined;
		let range: IRange | undefined;

		if (attachment.copiedFrom) {
			resource = attachment.copiedFrom.uri;
			range = attachment.copiedFrom.range;
			const filename = basename(resource.path);
			this.label.setLabel(filename, undefined, { extraClasses: classNames });
		} else if (attachment.icon) {
			// Labelled context, such as a GitHub issue, rather than pasted text. Its
			// icon keeps its theme color, for example an open issue's.
			const icon = renderIcon(attachment.icon);
			icon.classList.add('chat-attached-context-icon');
			icon.setAttribute('aria-hidden', 'true');
			if (attachment.icon.color) {
				icon.style.color = asCssVariable(attachment.icon.color.id);
			}
			this.element.insertBefore(icon, this.label.element);
			setAttachmentLabel(this.label, attachment, attachment.name);
		} else {
			this.label.setLabel(attachment.fileName, undefined, { extraClasses: classNames });
		}
		if (!attachment.icon || attachment.copiedFrom) {
			this.element.appendChild(dom.$('span.attachment-additional-info', {}, `Pasted ${attachment.pastedLines}`));
		}

		this.element.style.position = 'relative';

		const sourceUri = attachment.copiedFrom?.uri;
		const hoverContent = new MarkdownString(`${sourceUri ? this.instantiationService.invokeFunction(accessor => accessor.get(ILabelService).getUriLabel(sourceUri, { relative: true })) : attachment.fileName}\n\n---\n\n\`\`\`${attachment.language}\n\n${attachment.code}\n\`\`\``);
		this._register(this.hoverService.setupDelayedHover(this.element, {
			...commonHoverOptions,
			content: hoverContent,
		}, commonHoverLifecycleOptions));

		const copiedFromResource = attachment.copiedFrom?.uri;
		if (copiedFromResource) {
			this._register(this.instantiationService.invokeFunction(hookUpResourceAttachmentDragAndContextMenu, this.element, copiedFromResource));
			this.addResourceOpenHandlers(copiedFromResource, range);
		} else if (isPastedTextArtifact(attachment)) {
			this.element.style.cursor = 'pointer';
			this._register(registerOpenEditorListeners(this.element, async () => {
				await this.instantiationService.invokeFunction(openPastedTextArtifact, attachment);
			}));
		}
	}
}

export class DefaultChatAttachmentWidget extends AbstractChatAttachmentWidget {

	readonly previewHover: IManagedHover | undefined;
	private readonly _tooltipHover: MutableDisposable<IDisposable> = this._register(new MutableDisposable());
	private _referenceHover: (() => IGitHubResourceDetailsHover) | undefined;
	get supportsPreview(): boolean {
		return !!this._referenceHover;
	}
	private readonly _onDidChangePreview = this._register(new event.Emitter<void>());
	readonly onDidChangePreview = this._onDidChangePreview.event;

	constructor(
		resource: URI | undefined,
		range: IRange | undefined,
		attachment: IChatRequestVariableEntry,
		correspondingContentReference: IChatContentReference | undefined,
		currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		options: { shouldFocusClearButton: boolean; supportsDeletion: boolean; supportsReferencePreview?: boolean; gitHubResourceDetailsResolver?: GitHubResourceDetailsResolver; hoverDelegate?: IHoverDelegate },
		container: HTMLElement,
		contextResourceLabels: ResourceLabels,
		@ICommandService commandService: ICommandService,
		@IOpenerService openerService: IOpenerService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IHoverService private readonly hoverService: IHoverService,
		@IModelService private readonly modelService: IModelService,
		@ILanguageService private readonly languageService: ILanguageService,
		@IThemeService private readonly themeService: IThemeService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IWorkbenchGitHubService private readonly gitHubService: IWorkbenchGitHubService,
	) {
		super(attachment, options, container, contextResourceLabels, currentLanguageModel, commandService, openerService, configurationService);

		const attachmentLabel = attachment.fullName ?? attachment.name;
		const description = correspondingContentReference?.options?.status?.description;

		// Provider-supplied icon path (ThemeIcon | Uri | { light, dark }) for context items
		const iconPath = (isStringVariableEntry(attachment) || attachment.kind === 'generic') ? attachment.iconPath : undefined;

		this._applyLabel(attachment, attachmentLabel, description, iconPath);

		// A light/dark icon must be reapplied when the color theme changes so the correct uri is used
		if (iconPath && !ThemeIcon.isThemeIcon(iconPath) && !URI.isUri(iconPath)) {
			this._register(this.themeService.onDidColorThemeChange(() => this._applyLabel(attachment, attachmentLabel, description, iconPath)));
		}

		this.element.ariaLabel = this.appendDeletionHint(localize('chat.attachment', "Attached context, {0}", attachment.name));

		if (attachment.kind === 'diagnostic') {
			if (attachment.filterUri) {
				resource = attachment.filterUri ? URI.revive(attachment.filterUri) : undefined;
				range = attachment.filterRange;
			} else {
				this.element.style.cursor = 'pointer';
				this._register(dom.addDisposableListener(this.element, dom.EventType.CLICK, () => {
					this.commandService.executeCommand('workbench.panel.markers.view.focus');
				}));
			}
		}

		if (attachment.kind === 'symbol') {
			this._register(this.instantiationService.invokeFunction(hookUpSymbolAttachmentDragAndContextMenu, this.element, this.contextKeyService, { ...attachment, kind: attachment.symbolKind }, MenuId.ChatInputSymbolAttachmentContext));
		}

		// Handle click for string context attachments with context commands
		if (isStringVariableEntry(attachment) && attachment.commandId) {
			this.element.style.cursor = 'pointer';
			const contextItemHandle = attachment.handle;
			this._register(dom.addDisposableListener(this.element, dom.EventType.CLICK, async () => {
				const chatContextService = this.instantiationService.invokeFunction(accessor => accessor.get(IChatContextService));
				await chatContextService.executeChatContextItemCommand(contextItemHandle);
			}));
		}

		// Handle click for debug events attachments
		if (attachment.kind === 'debugEvents') {
			this.element.style.cursor = 'pointer';
			this._register(dom.addDisposableListener(this.element, dom.EventType.CLICK, () => {
				const d = new Date(attachment.snapshotTime);
				const filter = `before:${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
				this.commandService.executeCommand('workbench.action.chat.openAgentDebugPanelForSession', attachment.sessionResource, filter);
			}));
		}

		// Setup tooltip hover for string context attachments
		if ((isStringVariableEntry(attachment) || attachment.kind === 'generic') && attachment.tooltip) {
			this._setupTooltipHover(attachment.tooltip);
		}

		// A pill in the text of the input always previews and opens its GitHub issue or pull request; other pills do when asked to.
		if (attachment.kind === 'generic' && attachment.id.startsWith(GITHUB_CONTEXT_ATTACHMENT_ID_PREFIX) && (options.supportsReferencePreview || this.element.closest('.chat-inline-attachment'))) {
			const link = URI.parse(attachment.id.substring(GITHUB_CONTEXT_ATTACHMENT_ID_PREFIX.length));
			const issue = parseGitHubReferenceTarget(link, 'issue');
			const target = issue ?? parseGitHubReferenceTarget(link, 'pullRequest');
			if (target) {
				resource = link;
				const resolver = options.gitHubResourceDetailsResolver ?? this._register(this.instantiationService.createInstance(GitHubResourceDetailsResolver));
				const repository = URI.parse(`https://github.com/${target.owner}/${target.repo}`);
				const open = (uri: URI) => { void this.openerService.open(uri, { openExternal: true, allowContributedOpeners: true, fromUserGesture: true }); };
				const createHover = () => resolver.createHover(attachment, {
					kind: issue ? 'issue' : 'pullRequest',
					target,
					resource: link,
					onDidClickRepository: () => open(repository),
					onDidClickReference: () => open(link),
					onDidClickBaseBranch: branch => { void this.clipboardService.writeText(branch); },
					onDidClickHeadBranch: branch => { void this.clipboardService.writeText(branch); },
				});
				this._referenceHover = createHover;
				// Keep the external pill's lazy content and spacing contract intact.
				const hover = this.hoverService.setupManagedHover(options.hoverDelegate ?? getDefaultHoverDelegate('element'), this.element, () => createHover().pillHover);
				this.previewHover = hover;
				this._tooltipHover.value = hover;
				this._register(this.gitHubService.onDidChangeDefaultClient(() => {
					hover.hide();
					this._onDidChangePreview.fire();
				}));
				this.element.ariaLabel = this.appendDeletionHint(localize('chat.attachment.openReferenceLabel', "Open reference, {0}", attachment.name));
			}
		}

		if (resource) {
			this.addResourceOpenHandlers(resource, range);
		}
	}

	getPreviewHoverContent(): HTMLElement | undefined {
		if (!this._referenceHover) {
			return undefined;
		}
		const content = this._referenceHover().hover.content;
		if (typeof content !== 'function') {
			throw new Error('Expected GitHub reference hover content factory');
		}
		return content();
	}

	override dispose(): void {
		this._onDidChangePreview.fire();
		super.dispose();
	}

	private _applyLabel(attachment: IChatRequestVariableEntry, attachmentLabel: string, description: string | undefined, iconPath: ChatContextIconPath | undefined): void {
		if (isStringVariableEntry(attachment) && iconPath && ThemeIcon.isThemeIcon(iconPath) && (ThemeIcon.isFile(iconPath) || ThemeIcon.isFolder(iconPath)) && attachment.resourceUri) {
			// Derive icon classes from resourceUri for file/folder theme icons
			const fileKind = ThemeIcon.isFolder(iconPath) ? FileKind.FOLDER : FileKind.FILE;
			const iconClasses = getIconClasses(this.modelService, this.languageService, attachment.resourceUri, fileKind);
			this.label.setLabel(attachmentLabel, description, { extraClasses: iconClasses });
		} else if (iconPath) {
			const resolvedIcon = resolveChatContextIcon(iconPath, isDark(this.themeService.getColorTheme().type));
			this.label.setLabel(attachmentLabel, description, { iconPath: resolvedIcon });
		} else {
			const withIcon = attachment.icon?.id ? `$(${attachment.icon.id})\u00A0${attachmentLabel}` : attachmentLabel;
			setAttachmentLabel(this.label, attachment, withIcon, description);
		}
	}

	private _setupTooltipHover(tooltip: IMarkdownString): void {
		this._tooltipHover.value = this.hoverService.setupDelayedHover(this.element, {
			content: tooltip,
			appearance: { showPointer: true },
		});
	}
}

export class PromptFileAttachmentWidget extends AbstractChatAttachmentWidget {

	private hintElement: HTMLElement;

	constructor(
		attachment: IPromptFileVariableEntry,
		currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		options: { shouldFocusClearButton: boolean; supportsDeletion: boolean },
		container: HTMLElement,
		contextResourceLabels: ResourceLabels,
		@ICommandService commandService: ICommandService,
		@IOpenerService openerService: IOpenerService,
		@IConfigurationService configurationService: IConfigurationService,
		@ILabelService private readonly labelService: ILabelService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super(attachment, options, container, contextResourceLabels, currentLanguageModel, commandService, openerService, configurationService);


		this.hintElement = dom.append(this.element, dom.$('span.prompt-type'));

		this.updateLabel(attachment);

		this.instantiationService.invokeFunction(accessor => {
			this._register(hookUpResourceAttachmentDragAndContextMenu(accessor, this.element, attachment.value));
		});
		this.addResourceOpenHandlers(attachment.value, undefined);
	}

	private updateLabel(attachment: IPromptFileVariableEntry) {
		const resource = attachment.value;
		const fileBasename = basename(resource.path);
		const fileDirname = dirname(resource.path);
		const friendlyName = `${fileBasename} ${fileDirname}`;
		const isPrompt = attachment.id.startsWith(PromptFileVariableKind.PromptFile);
		const ariaLabel = isPrompt
			? localize('chat.promptAttachment', "Prompt file, {0}", friendlyName)
			: localize('chat.instructionsAttachment', "Instructions attachment, {0}", friendlyName);
		const typeLabel = isPrompt
			? localize('prompt', "Prompt")
			: localize('instructions', "Instructions");

		const title = this.labelService.getUriLabel(resource) + (attachment.originLabel ? `\n${attachment.originLabel}` : '');

		//const { topError } = this.promptFile;
		this.element.classList.remove('warning', 'error');

		// if there are some errors/warning during the process of resolving
		// attachment references (including all the nested child references),
		// add the issue details in the hover title for the attachment, one
		// error/warning at a time because there is a limited space available
		// if (topError) {
		// 	const { errorSubject: subject } = topError;
		// 	const isError = (subject === 'root');
		// 	this.element.classList.add((isError) ? 'error' : 'warning');

		// 	const severity = (isError)
		// 		? localize('error', "Error")
		// 		: localize('warning', "Warning");

		// 	title += `\n[${severity}]: ${topError.localizedMessage}`;
		// }

		const fileWithoutExtension = getCleanPromptName(resource);
		this.label.setFile(URI.file(fileWithoutExtension), {
			fileKind: FileKind.FILE,
			hidePath: true,
			range: undefined,
			title,
			icon: ThemeIcon.fromId(Codicon.bookmark.id),
			extraClasses: [],
		});

		this.hintElement.innerText = typeLabel;


		this.element.ariaLabel = this.appendDeletionHint(ariaLabel);
	}
}

export class PromptTextAttachmentWidget extends AbstractChatAttachmentWidget {

	constructor(
		attachment: IPromptTextVariableEntry,
		currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		options: { shouldFocusClearButton: boolean; supportsDeletion: boolean },
		container: HTMLElement,
		contextResourceLabels: ResourceLabels,
		@ICommandService commandService: ICommandService,
		@IOpenerService openerService: IOpenerService,
		@IConfigurationService configurationService: IConfigurationService,
		@IPreferencesService preferencesService: IPreferencesService,
		@IHoverService hoverService: IHoverService
	) {
		super(attachment, options, container, contextResourceLabels, currentLanguageModel, commandService, openerService, configurationService);

		if (attachment.settingId) {
			const openSettings = () => preferencesService.openSettings({ jsonEditor: false, query: `@id:${attachment.settingId}` });

			this.element.style.cursor = 'pointer';
			this._register(dom.addDisposableListener(this.element, dom.EventType.CLICK, async (e: MouseEvent) => {
				dom.EventHelper.stop(e, true);
				openSettings();
			}));

			this._register(dom.addDisposableListener(this.element, dom.EventType.KEY_DOWN, async (e: KeyboardEvent) => {
				const event = new StandardKeyboardEvent(e);
				if (event.equals(KeyCode.Enter) || event.equals(KeyCode.Space)) {
					dom.EventHelper.stop(e, true);
					openSettings();
				}
			}));
		}
		this.label.setLabel(localize('instructions.label', 'Additional Instructions'), undefined, undefined);
		this.element.ariaLabel = this.appendDeletionHint(localize('chat.attachment', "Attached context, {0}", attachment.name));

		this._register(hoverService.setupDelayedHover(this.element, {
			...commonHoverOptions,
			content: attachment.value,
		}, commonHoverLifecycleOptions));
	}
}


export class ToolSetOrToolItemAttachmentWidget extends AbstractChatAttachmentWidget {
	constructor(
		attachment: ChatRequestToolReferenceEntry,
		currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		options: { shouldFocusClearButton: boolean; supportsDeletion: boolean },
		container: HTMLElement,
		contextResourceLabels: ResourceLabels,
		@ILanguageModelToolsService toolsService: ILanguageModelToolsService,
		@ICommandService commandService: ICommandService,
		@IOpenerService openerService: IOpenerService,
		@IConfigurationService configurationService: IConfigurationService,
		@IHoverService hoverService: IHoverService,
	) {
		super(attachment, options, container, contextResourceLabels, currentLanguageModel, commandService, openerService, configurationService);


		const toolOrToolSet = Iterable.find(toolsService.getTools(currentLanguageModel?.metadata), tool => tool.id === attachment.id) ?? Iterable.find(toolsService.getToolSetsForModel(currentLanguageModel?.metadata), toolSet => toolSet.id === attachment.id);

		let name = attachment.name;
		const icon = attachment.icon ?? Codicon.tools;

		if (isToolSet(toolOrToolSet)) {
			name = toolOrToolSet.referenceName;
		} else if (toolOrToolSet) {
			name = toolOrToolSet.toolReferenceName ?? name;
		}

		this.label.setLabel(`$(${icon.id})\u00A0${name}`, undefined);

		this.element.style.cursor = 'pointer';
		this.element.ariaLabel = this.appendDeletionHint(localize('chat.attachment', "Attached context, {0}", name));

		let hoverContent: string | undefined;

		if (isToolSet(toolOrToolSet)) {
			hoverContent = localize('toolset', "{0} - {1}", toolOrToolSet.description ?? toolOrToolSet.referenceName, toolOrToolSet.source.label);
		} else if (toolOrToolSet) {
			hoverContent = localize('tool', "{0} - {1}", toolOrToolSet.userDescription ?? toolOrToolSet.modelDescription, toolOrToolSet.source.label);
		}

		if (hoverContent) {
			this._register(hoverService.setupDelayedHover(this.element, {
				...commonHoverOptions,
				content: hoverContent,
			}, commonHoverLifecycleOptions));
		}
	}
}

/**
 * Renders an agent-host {@link IChatRequestChatReferenceVariableEntry chat-reference}
 * attachment (`#chat:<title>`) as a clickable chip. Clicking (or pressing
 * Enter/Space) opens the referenced chat in the Agents window by handing an
 * `agent-host-session://` link to the {@link IOpenerService}. A chat reference
 * never crosses agent hosts, so the referenced chat is resolved, and the link
 * scoped, on the host connection of the chat that shows the chip
 * (`sessionResource`). When that session has no agent host connection, the link
 * cannot be built, or the opener declines it (e.g. the chat was deleted or
 * lives in another window) the chip degrades gracefully and still renders its
 * label.
 */
export class ChatReferenceAttachmentWidget extends AbstractChatAttachmentWidget {
	constructor(
		attachment: IChatRequestChatReferenceVariableEntry,
		private readonly _sessionResource: URI | undefined,
		currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		options: { shouldFocusClearButton: boolean; supportsDeletion: boolean },
		container: HTMLElement,
		contextResourceLabels: ResourceLabels,
		@ICommandService commandService: ICommandService,
		@IOpenerService openerService: IOpenerService,
		@IConfigurationService configurationService: IConfigurationService,
		@IHoverService hoverService: IHoverService,
		@IAgentHostConnectionsService private readonly _connectionsService: IAgentHostConnectionsService,
		@ILogService private readonly _logService: ILogService,
	) {
		super(attachment, options, container, contextResourceLabels, currentLanguageModel, commandService, openerService, configurationService);

		const title = attachment.name;
		const chatResource = attachment.value;

		this.label.setLabel(`$(${Codicon.commentDiscussion.id})\u00A0${title}`, undefined);

		this.element.style.cursor = 'pointer';
		this.element.ariaLabel = this.appendDeletionHint(localize('chat.attachment.chatReference', "Link to chat {0}", title));

		this._register(hoverService.setupDelayedHover(this.element, {
			...commonHoverOptions,
			content: localize('chat.attachment.chatReference.hover', "Open chat \"{0}\"", title),
		}, commonHoverLifecycleOptions));

		this._register(dom.addDisposableListener(this.element, dom.EventType.CLICK, (e: MouseEvent) => {
			dom.EventHelper.stop(e, true);
			this._openReferencedChat(chatResource);
		}));

		this._register(dom.addDisposableListener(this.element, dom.EventType.KEY_DOWN, (e: KeyboardEvent) => {
			const event = new StandardKeyboardEvent(e);
			if (event.equals(KeyCode.Enter) || event.equals(KeyCode.Space)) {
				dom.EventHelper.stop(e, true);
				this._openReferencedChat(chatResource);
			}

		}));
	}

	private async _openReferencedChat(chatResource: URI): Promise<void> {
		const connectionAuthority = this._sessionResource && this._connectionsService.resolveSessionResourceIdentity(this._sessionResource)?.connectionAuthority;
		const connection = connectionAuthority && this._connectionsService.getConnectionByAuthority(connectionAuthority);
		if (!connectionAuthority || !connection) {
			this._logService.trace(`[ChatReferenceAttachmentWidget] The chat showing the reference to ${chatResource.toString()} has no agent host connection`);
			return;
		}
		const owner = await resolveAgentHostChatOwner(chatResource, connection, connectionAuthority, this._logService, AGENT_HOST_CHAT_OWNER_TIMEOUT_MS);
		if (this._store.isDisposed) {
			return;
		}
		const link = owner && buildOpenSessionLinkForChat(owner.session, chatResource, owner.defaultChat, owner.connectionAuthority);
		if (!link) {
			this._logService.trace(`[ChatReferenceAttachmentWidget] ${connectionAuthority} does not list the referenced chat ${chatResource.toString()}`);
			return;
		}
		// The opener returns false when the link cannot be resolved (e.g. the
		// referenced chat was deleted or belongs to a different window). Degrade
		// gracefully in that case — the chip stays but no error dialog is shown.
		await this.openerService.open(link);
	}
}

export class TranscriptContextAttachmentWidget extends AbstractChatAttachmentWidget {
	constructor(
		attachment: IChatRequestTranscriptContextVariableEntry,
		currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		options: { shouldFocusClearButton: boolean; supportsDeletion: boolean },
		container: HTMLElement,
		contextResourceLabels: ResourceLabels,
		@ICommandService commandService: ICommandService,
		@IOpenerService openerService: IOpenerService,
		@IConfigurationService configurationService: IConfigurationService,
		@IHoverService hoverService: IHoverService,
	) {
		super(attachment, options, container, contextResourceLabels, currentLanguageModel, commandService, openerService, configurationService);

		const label = attachment.fullName ?? attachment.name;
		this.label.setLabel(attachment.icon ? `$(${attachment.icon.id})\u00A0${label}` : label, undefined);
		this.element.style.cursor = 'pointer';
		this.element.ariaLabel = this.appendDeletionHint(localize('chat.attachment.transcriptContext', "Open {0} in Browser", attachment.name));
		this._register(hoverService.setupDelayedHover(this.element, {
			...commonHoverOptions,
			content: attachment.tooltip ?? localize('chat.attachment.transcriptContext.hover', "Open {0} in Browser", attachment.name),
		}, commonHoverLifecycleOptions));
		this._register(registerOpenEditorListeners(this.element, async () => {
			await openTranscriptContextAttachment(this.openerService, attachment);
		}));
	}
}

export function openTranscriptContextAttachment(openerService: IOpenerService, attachment: IChatRequestTranscriptContextVariableEntry): Promise<boolean> {
	return openerService.open(attachment.uri, { openExternal: true });
}

export class NotebookCellOutputChatAttachmentWidget extends AbstractChatAttachmentWidget {
	constructor(
		resource: URI,
		attachment: INotebookOutputVariableEntry,
		currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		options: { shouldFocusClearButton: boolean; supportsDeletion: boolean; isCurrentInput?: boolean },
		container: HTMLElement,
		contextResourceLabels: ResourceLabels,
		@ICommandService commandService: ICommandService,
		@IOpenerService openerService: IOpenerService,
		@IConfigurationService configurationService: IConfigurationService,
		@IHoverService private readonly hoverService: IHoverService,
		@ILanguageModelsService private readonly languageModelsService: ILanguageModelsService,
		@INotebookService private readonly notebookService: INotebookService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super(attachment, options, container, contextResourceLabels, currentLanguageModel, commandService, openerService, configurationService);

		let imageCopyActions: (() => IAction[]) | undefined;
		switch (attachment.mimeType) {
			case 'application/vnd.code.notebook.error': {
				this.renderErrorOutput(resource, attachment);
				break;
			}
			case 'image/png':
			case 'image/jpeg':
			case 'image/svg': {
				imageCopyActions = this.renderImageOutput(resource, attachment, options.isCurrentInput === true);
				break;
			}
			default: {
				this.renderGenericOutput(resource, attachment);
			}
		}

		this.instantiationService.invokeFunction(accessor => {
			this._register(hookUpResourceAttachmentDragAndContextMenu(accessor, this.element, resource, imageCopyActions, imageCopyActions ? MenuId.ChatImageContext : MenuId.ChatInputResourceAttachmentContext));
		});
		this.addResourceOpenHandlers(resource, undefined);
	}
	getAriaLabel(attachment: INotebookOutputVariableEntry): string {
		return localize('chat.NotebookImageAttachment', "Attached Notebook output, {0}", attachment.name);
	}
	private renderErrorOutput(resource: URI, attachment: INotebookOutputVariableEntry) {
		const attachmentLabel = attachment.name;
		const withIcon = attachment.icon?.id ? `$(${attachment.icon.id})\u00A0${attachmentLabel}` : attachmentLabel;
		const buffer = this.getOutputItem(resource, attachment)?.data.buffer ?? new Uint8Array();
		let title: string | undefined = undefined;
		try {
			const error = JSON.parse(new TextDecoder().decode(buffer)) as Error;
			if (error.name && error.message) {
				title = `${error.name}: ${error.message}`;
			}
		} catch {
			//
		}
		this.label.setLabel(withIcon, undefined, { title });
		this.element.ariaLabel = this.appendDeletionHint(this.getAriaLabel(attachment));
	}
	private renderGenericOutput(resource: URI, attachment: INotebookOutputVariableEntry) {
		this.element.ariaLabel = this.appendDeletionHint(this.getAriaLabel(attachment));
		this.label.setFile(resource, { hidePath: true, icon: ThemeIcon.fromId('output') });
	}
	private renderImageOutput(resource: URI, attachment: INotebookOutputVariableEntry, useCompactWarningIcon: boolean) {
		let ariaLabel: string;
		if (attachment.omittedState === OmittedState.Full) {
			ariaLabel = localize('chat.omittedNotebookImageAttachment', "Omitted this Notebook ouput: {0}", attachment.name);
		} else if (attachment.omittedState === OmittedState.Partial) {
			ariaLabel = localize('chat.partiallyOmittedNotebookImageAttachment', "Partially omitted this Notebook output: {0}", attachment.name);
		} else {
			ariaLabel = this.getAriaLabel(attachment);
		}

		const clickHandler = async () => await this.openResource(resource, { editorOptions: { preserveFocus: true } }, false, undefined);
		const currentLanguageModelName = this.currentLanguageModel ? this.languageModelsService.lookupLanguageModel(this.currentLanguageModel.identifier)?.name ?? this.currentLanguageModel.identifier : undefined;
		const buffer = this.getOutputItem(resource, attachment)?.data.buffer ?? new Uint8Array();
		this._register(createImageElements(resource, attachment.name, attachment.name, this.element, buffer, attachment.id, this.hoverService, ariaLabel, currentLanguageModelName, clickHandler, this.currentLanguageModel, attachment.omittedState, useCompactWarningIcon, true, image => this.instantiationService.invokeFunction(accessor =>
			hookUpResourceContextMenu(accessor, image, resource, MenuId.ChatImageContext, createChatImageCopyActions(accessor, image, resource, async () => buffer, attachment.mimeType), this.element))));
		this.element.ariaLabel = this.appendDeletionHint(ariaLabel);
		return this.instantiationService.invokeFunction(accessor => createChatImageCopyActions(accessor, this.element, resource, async () => buffer, attachment.mimeType));
	}

	private getOutputItem(resource: URI, attachment: INotebookOutputVariableEntry) {
		const parsedInfo = CellUri.parseCellOutputUri(resource);
		if (!parsedInfo || typeof parsedInfo.cellHandle !== 'number' || typeof parsedInfo.outputIndex !== 'number') {
			return undefined;
		}
		const notebook = this.notebookService.getNotebookTextModel(parsedInfo.notebook);
		if (!notebook) {
			return undefined;
		}
		const cell = notebook.cells.find(c => c.handle === parsedInfo.cellHandle);
		if (!cell) {
			return undefined;
		}
		const output = cell.outputs.length > parsedInfo.outputIndex ? cell.outputs[parsedInfo.outputIndex] : undefined;
		return output?.outputs.find(o => o.mime === attachment.mimeType);
	}

}

export class ElementChatAttachmentWidget extends AbstractChatAttachmentWidget {
	constructor(
		attachment: IElementVariableEntry,
		currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		options: { shouldFocusClearButton: boolean; supportsDeletion: boolean },
		container: HTMLElement,
		contextResourceLabels: ResourceLabels,
		@ICommandService commandService: ICommandService,
		@IOpenerService openerService: IOpenerService,
		@IConfigurationService configurationService: IConfigurationService,
		@IEditorService private readonly editorService: IEditorService,
		@IHoverService private readonly hoverService: IHoverService,
		@IFileService private readonly fileService: IFileService,
		@ILogService private readonly logService: ILogService,
		@IMarkdownRendererService private readonly markdownRendererService: IMarkdownRendererService,
		@IChatImageCarouselService private readonly chatImageCarouselService: IChatImageCarouselService,
	) {
		super(attachment, options, container, contextResourceLabels, currentLanguageModel, commandService, openerService, configurationService);

		const ariaLabel = localize('chat.elementAttachment', "Attached element, {0}", attachment.name);
		this.element.ariaLabel = this.appendDeletionHint(ariaLabel);

		this.element.style.position = 'relative';
		this.element.style.cursor = 'pointer';
		const attachmentLabel = attachment.name;
		const withIcon = attachment.icon?.id ? `$(${attachment.icon.id})\u00A0${attachmentLabel}` : attachmentLabel;
		this.label.setLabel(withIcon);

		this._register(this.hoverService.setupDelayedHover(this.element, this.getHoverContent(attachment), commonHoverLifecycleOptions));

		this._register(registerOpenEditorListeners(this.element, async () => {
			await this.openElementAttachment(attachment);
		}));
	}

	private getHoverContent(attachment: IElementVariableEntry): IDelayedHoverOptions {
		if (!this.shouldRenderRichElementHover(attachment)) {
			return this.getSimpleHoverContent(attachment);
		}

		const hoverElement = dom.$('div.chat-attached-context-hover.chat-element-hover');

		// Wrap all sections in a scrollable container for VS Code styled scrollbar
		const scrollableContent = dom.$('div.chat-element-hover-content');
		const innerScrollables: DomScrollableElement[] = [];

		if (attachment.imageData) {
			this.appendImagePreview(attachment, scrollableContent, () => scrollableElement.scanDomNode());
		}

		// ELEMENT section: show the selected element tag with all attributes
		{
			const section = dom.$('div.chat-element-hover-section');
			const header = dom.$('div.chat-element-hover-header', {}, localize('chat.elementHover.element', "ELEMENT"));
			section.appendChild(header);
			const elementPre = dom.$('pre.chat-element-hover-code');
			const elementCode = dom.$('code');
			// Build the element tag from the outerHTML (just the opening tag)
			const tagDisplay = this.formatElementTag(attachment);
			elementCode.textContent = tagDisplay;
			elementPre.appendChild(elementCode);
			const elementScrollable = this._register(new DomScrollableElement(elementPre, {
				horizontal: ScrollbarVisibility.Auto,
				vertical: ScrollbarVisibility.Hidden,
			}));
			innerScrollables.push(elementScrollable);
			section.appendChild(elementScrollable.getDomNode());
			scrollableContent.appendChild(section);
		}

		// KEY COMPUTED STYLES section
		const computedStyleEntries = this.getComputedStyleEntriesForHover(attachment.computedStyles);
		if (computedStyleEntries.length > 0) {
			const section = dom.$('div.chat-element-hover-section');
			const header = dom.$('div.chat-element-hover-header', {}, localize('chat.elementHover.computedStyles', "KEY COMPUTED STYLES"));
			section.appendChild(header);
			const table = dom.$('div.chat-element-hover-table');
			for (const [name, value] of computedStyleEntries) {
				const row = dom.$('div.chat-element-hover-row');
				row.appendChild(dom.$('span.chat-element-hover-label', {}, `${name}:`));
				const valueContainer = dom.$('span.chat-element-hover-value');
				// Show color swatch for color properties
				if ((name === 'color' || name === 'background-color') && value) {
					const swatch = dom.$('span.chat-element-hover-color-swatch');
					swatch.style.backgroundColor = value;
					valueContainer.appendChild(swatch);
				}
				valueContainer.appendChild(document.createTextNode(value));
				row.appendChild(valueContainer);
				table.appendChild(row);
			}
			section.appendChild(table);
			const showMoreButton = dom.$('button.chat-element-hover-show-more', { type: 'button' }, localize('chat.elementHover.showMore', "Show More..."));
			this._register(dom.addDisposableListener(showMoreButton, dom.EventType.CLICK, async e => {
				dom.EventHelper.stop(e, true);
				await this.openElementAttachment(attachment);
			}));
			section.appendChild(showMoreButton);
			scrollableContent.appendChild(section);
		}

		// HTML PATH section: render ancestor chain as indented HTML tree
		if (attachment.ancestors && attachment.ancestors.length > 1) {
			const section = dom.$('div.chat-element-hover-section');
			const header = dom.$('div.chat-element-hover-header', {}, localize('chat.elementHover.htmlPath', "HTML PATH"));
			section.appendChild(header);
			const lines: string[] = [];
			for (let i = 0; i < attachment.ancestors.length; i++) {
				const ancestor = attachment.ancestors[i];
				const indent = '  '.repeat(i);
				const tag = this.formatAncestorTag(ancestor);
				lines.push(`${indent}${tag}`);
			}
			const pathPre = dom.$('pre.chat-element-hover-code');
			const pathCode = dom.$('code');
			pathCode.textContent = lines.join('\n');
			pathPre.appendChild(pathCode);
			const pathScrollable = this._register(new DomScrollableElement(pathPre, {
				horizontal: ScrollbarVisibility.Auto,
				vertical: ScrollbarVisibility.Hidden,
			}));
			innerScrollables.push(pathScrollable);
			section.appendChild(pathScrollable.getDomNode());
			scrollableContent.appendChild(section);
		}

		// ATTRIBUTES section
		if (attachment.attributes && Object.keys(attachment.attributes).length > 0) {
			const section = dom.$('div.chat-element-hover-section');
			const header = dom.$('div.chat-element-hover-header', {}, localize('chat.elementHover.attributes', "ATTRIBUTES"));
			section.appendChild(header);
			const table = dom.$('div.chat-element-hover-table');
			for (const [name, value] of Object.entries(attachment.attributes)) {
				const row = dom.$('div.chat-element-hover-row');
				row.appendChild(dom.$('span.chat-element-hover-label', {}, `${name}:`));
				row.appendChild(dom.$('span.chat-element-hover-value', {}, value));
				table.appendChild(row);
			}
			section.appendChild(table);
			scrollableContent.appendChild(section);
		}

		// POSITION & SIZE section
		if (attachment.dimensions) {
			const section = dom.$('div.chat-element-hover-section');
			const header = dom.$('div.chat-element-hover-header', {}, localize('chat.elementHover.positionSize', "POSITION & SIZE"));
			section.appendChild(header);
			const table = dom.$('div.chat-element-hover-table');
			const dims: [string, number][] = [
				['top:', attachment.dimensions.top],
				['left:', attachment.dimensions.left],
				['width:', attachment.dimensions.width],
				['height:', attachment.dimensions.height],
			];
			for (const [label, val] of dims) {
				const row = dom.$('div.chat-element-hover-row');
				row.appendChild(dom.$('span.chat-element-hover-label', {}, label));
				row.appendChild(dom.$('span.chat-element-hover-value', {}, `${Math.round(val)}px`));
				table.appendChild(row);
			}
			section.appendChild(table);
			scrollableContent.appendChild(section);
		}

		// INNER TEXT section
		if (attachment.innerText) {
			const section = dom.$('div.chat-element-hover-section');
			const header = dom.$('div.chat-element-hover-header', {}, localize('chat.elementHover.innerText', "INNER TEXT"));
			section.appendChild(header);
			section.appendChild(dom.$('div.chat-element-hover-text', {}, attachment.innerText));
			scrollableContent.appendChild(section);
		}

		const scrollableElement = this._register(new DomScrollableElement(scrollableContent, {
			vertical: ScrollbarVisibility.Auto,
			horizontal: ScrollbarVisibility.Hidden,
			consumeMouseWheelIfScrollbarIsNeeded: true,
		}));
		const scrollableDomNode = scrollableElement.getDomNode();
		scrollableDomNode.classList.add('chat-element-hover-scrollable');
		hoverElement.appendChild(scrollableDomNode);

		return {
			...commonHoverOptions,
			content: hoverElement,
			additionalClasses: ['chat-element-data-hover'],
			onDidShow: () => {
				for (const s of innerScrollables) {
					s.scanDomNode();
				}
				scrollableElement.scanDomNode();
			},
		};
	}

	private shouldRenderRichElementHover(attachment: IElementVariableEntry): boolean {
		if (attachment.dimensions || attachment.innerText) {
			return true;
		}

		if (attachment.ancestors && attachment.ancestors.length > 0) {
			return true;
		}

		if (attachment.attributes && Object.keys(attachment.attributes).length > 0) {
			return true;
		}

		if (attachment.computedStyles && Object.keys(attachment.computedStyles).length > 0) {
			return true;
		}

		return false;
	}

	private appendImagePreview(attachment: IElementVariableEntry, container: HTMLElement, onContentsChanged: () => void): void {
		const section = dom.$('div.chat-element-hover-section.chat-element-hover-screenshot');
		section.appendChild(dom.$('div.chat-element-hover-header', {}, localize('chat.elementHover.screenshot', "SCREENSHOT")));
		container.appendChild(section);

		const previewDisposables = this._register(new DisposableStore());
		const appendPreview = (data: Uint8Array) => {
			if (previewDisposables.isDisposed) {
				return;
			}
			const resource = URI.isUri(attachment.imageData)
				? attachment.imageData
				: URI.from({ scheme: Schemas.data, path: `${attachment.id}/${encodeURIComponent(attachment.name)}` });
			const clickHandler = this.configurationService.getValue<boolean>(ChatConfiguration.ImageCarouselEnabled)
				? async () => this.chatImageCarouselService.openCarouselAtResource(resource, data)
				: undefined;
			const preview = createChatImageHoverContent(
				undefined,
				attachment.name,
				data,
				`${attachment.id}:screenshot`,
				onContentsChanged,
				clickHandler,
				undefined,
				localize('chat.elementHover.screenshotAlt', "Screenshot of attached element {0}", attachment.name),
			);
			previewDisposables.add(preview.disposable);
			section.appendChild(preview.element);
		};

		const inlineData = coerceImageBuffer(attachment.imageData);
		if (inlineData) {
			appendPreview(inlineData);
		} else if (URI.isUri(attachment.imageData)) {
			void this.fileService.readFile(attachment.imageData).then(
				content => appendPreview(content.value.buffer),
				error => {
					this.logService.warn(`[ElementChatAttachmentWidget] Failed to read screenshot '${attachment.imageData}': ${toErrorMessage(error)}`);
					section.remove();
					onContentsChanged();
				}
			);
		}
	}

	private getSimpleHoverContent(attachment: IElementVariableEntry): IDelayedHoverOptions {
		const content = attachment.value?.toString() ?? '';
		const hoverContent = new MarkdownString();
		hoverContent.appendText(attachment.fullName ?? attachment.name);
		if (content.trim().length > 0) {
			hoverContent.appendMarkdown('\n\n');
			hoverContent.appendCodeblock('text', content);
		}

		if (attachment.imageData) {
			const hoverElement = dom.$('div.chat-attached-context-hover.chat-element-hover');
			const scrollableContent = dom.$('div.chat-element-hover-content');
			this.appendImagePreview(attachment, scrollableContent, () => scrollableElement.scanDomNode());

			const markdownSection = dom.$('div.chat-element-hover-section');
			const renderedMarkdown = this._register(this.markdownRendererService.render(hoverContent));
			markdownSection.appendChild(renderedMarkdown.element);
			scrollableContent.appendChild(markdownSection);

			const scrollableElement = this._register(new DomScrollableElement(scrollableContent, {
				vertical: ScrollbarVisibility.Auto,
				horizontal: ScrollbarVisibility.Hidden,
				consumeMouseWheelIfScrollbarIsNeeded: true,
			}));
			const scrollableDomNode = scrollableElement.getDomNode();
			scrollableDomNode.classList.add('chat-element-hover-scrollable');
			hoverElement.appendChild(scrollableDomNode);

			return {
				...commonHoverOptions,
				content: hoverElement,
				additionalClasses: ['chat-element-data-hover'],
				onDidShow: () => scrollableElement.scanDomNode(),
			};
		}

		return {
			...commonHoverOptions,
			content: hoverContent,
		};
	}

	private getComputedStyleEntriesForHover(computedStyles: Readonly<Record<string, string>> | undefined): ReadonlyArray<[string, string]> {
		if (!computedStyles) {
			return [];
		}

		const keyEntries: Array<[string, string]> = [];
		for (const property of KEY_ELEMENT_HOVER_COMPUTED_STYLE_PROPERTIES) {
			if (property === 'margin' || property === 'padding') {
				const shorthand = this.getBoxShorthandValue(computedStyles, property);
				if (typeof shorthand === 'string') {
					keyEntries.push([property, shorthand]);
					continue;
				}
			}

			const value = computedStyles[property];
			if (typeof value === 'string') {
				keyEntries.push([property, value]);
			}
		}

		// Fallback for older payloads that might not include the key properties.
		if (keyEntries.length > 0) {
			return keyEntries;
		}

		return Object.entries(computedStyles).slice(0, KEY_ELEMENT_HOVER_COMPUTED_STYLE_PROPERTIES.length);
	}

	private getBoxShorthandValue(computedStyles: Readonly<Record<string, string>>, propertyName: 'margin' | 'padding'): string | undefined {
		const top = computedStyles[`${propertyName}-top`];
		const right = computedStyles[`${propertyName}-right`];
		const bottom = computedStyles[`${propertyName}-bottom`];
		const left = computedStyles[`${propertyName}-left`];

		if (typeof top === 'string' && typeof right === 'string' && typeof bottom === 'string' && typeof left === 'string') {
			return `${top} ${right} ${bottom} ${left}`;
		}

		return computedStyles[propertyName];
	}

	private async openElementAttachment(attachment: IElementVariableEntry): Promise<void> {
		const content = attachment.value?.toString() || '';
		await this.editorService.openEditor({
			resource: undefined,
			contents: content,
			options: {
				pinned: true
			}
		});
	}

	private formatElementTag(attachment: IElementVariableEntry): string {
		// Extract the opening tag from the outerHTML within the value string
		// Value format: "Attached HTML and CSS Context\n\n<tag ...>...</tag>\n\n..."
		const content = attachment.value?.toString() ?? '';
		const htmlMatch = content.match(/\n\n(<[^>]+>)/);
		if (htmlMatch) {
			return htmlMatch[1];
		}
		// Fallback: try first tag in content
		const fallback = content.match(/<([^>]+)>/);
		if (fallback) {
			return `<${fallback[1]}>`;
		}
		return `<${attachment.name}>`;
	}

	private formatAncestorTag(ancestor: { tagName: string; id?: string; classNames?: string[] }): string {
		if (ancestor.tagName.startsWith('#')) {
			return ancestor.tagName;
		}
		const parts = [`<${ancestor.tagName}`];
		if (ancestor.classNames?.length) {
			parts.push(` class="${ancestor.classNames.join(' ')}"`);
		}
		if (ancestor.id) {
			parts.push(` id="${ancestor.id}"`);
		}
		return parts.join('') + '>';
	}
}

export class SCMHistoryItemAttachmentWidget extends AbstractChatAttachmentWidget {
	constructor(
		attachment: ISCMHistoryItemVariableEntry,
		currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		options: { shouldFocusClearButton: boolean; supportsDeletion: boolean },
		container: HTMLElement,
		contextResourceLabels: ResourceLabels,
		@ICommandService commandService: ICommandService,
		@IMarkdownRendererService markdownRendererService: IMarkdownRendererService,
		@IHoverService hoverService: IHoverService,
		@IOpenerService openerService: IOpenerService,
		@IConfigurationService configurationService: IConfigurationService,
		@IThemeService themeService: IThemeService
	) {
		super(attachment, options, container, contextResourceLabels, currentLanguageModel, commandService, openerService, configurationService);

		this.label.setLabel(attachment.name, undefined);

		this.element.style.cursor = 'pointer';
		this.element.ariaLabel = this.appendDeletionHint(localize('chat.attachment', "Attached context, {0}", attachment.name));

		const { content, disposables } = toHistoryItemHoverContent(markdownRendererService, attachment.historyItem, false);
		this._store.add(hoverService.setupDelayedHover(this.element, {
			...commonHoverOptions,
			content,
		}, commonHoverLifecycleOptions));
		this._store.add(disposables);

		this._store.add(dom.addDisposableListener(this.element, dom.EventType.CLICK, (e: MouseEvent) => {
			dom.EventHelper.stop(e, true);
			this._openAttachment(attachment);
		}));

		this._store.add(dom.addDisposableListener(this.element, dom.EventType.KEY_DOWN, (e: KeyboardEvent) => {
			const event = new StandardKeyboardEvent(e);
			if (event.equals(KeyCode.Enter) || event.equals(KeyCode.Space)) {
				dom.EventHelper.stop(e, true);
				this._openAttachment(attachment);
			}
		}));
	}

	private async _openAttachment(attachment: ISCMHistoryItemVariableEntry): Promise<void> {
		await this.commandService.executeCommand('_workbench.openMultiDiffEditor', {
			title: getHistoryItemEditorTitle(attachment.historyItem), multiDiffSourceUri: attachment.value
		});
	}
}

export class SCMHistoryItemChangeAttachmentWidget extends AbstractChatAttachmentWidget {
	constructor(
		attachment: ISCMHistoryItemChangeVariableEntry,
		currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		options: { shouldFocusClearButton: boolean; supportsDeletion: boolean },
		container: HTMLElement,
		contextResourceLabels: ResourceLabels,
		@ICommandService commandService: ICommandService,
		@IHoverService hoverService: IHoverService,
		@IMarkdownRendererService markdownRendererService: IMarkdownRendererService,
		@IOpenerService openerService: IOpenerService,
		@IConfigurationService configurationService: IConfigurationService,
		@IThemeService themeService: IThemeService,
		@IEditorService private readonly editorService: IEditorService,
	) {
		super(attachment, options, container, contextResourceLabels, currentLanguageModel, commandService, openerService, configurationService);

		const nameSuffix = `\u00A0$(${Codicon.gitCommit.id})${attachment.historyItem.displayId ?? attachment.historyItem.id}`;
		this.label.setFile(attachment.value, { fileKind: FileKind.FILE, hidePath: true, nameSuffix });

		this.element.ariaLabel = this.appendDeletionHint(localize('chat.attachment', "Attached context, {0}", attachment.name));

		const { content, disposables } = toHistoryItemHoverContent(markdownRendererService, attachment.historyItem, false);
		this._store.add(hoverService.setupDelayedHover(this.element, {
			...commonHoverOptions, content,
		}, commonHoverLifecycleOptions));
		this._store.add(disposables);

		this.addResourceOpenHandlers(attachment.value, undefined);
	}

	protected override async openResource(resource: URI, options: IOpenEditorOptions, isDirectory: true): Promise<void>;
	protected override async openResource(resource: URI, options: IOpenEditorOptions, isDirectory: false, range: IRange | undefined): Promise<void>;
	protected override async openResource(resource: URI, options: IOpenEditorOptions, isDirectory?: boolean, range?: IRange): Promise<void> {
		const attachment = this.attachment as ISCMHistoryItemChangeVariableEntry;
		const historyItem = attachment.historyItem;

		await this.editorService.openEditor({
			resource,
			label: `${basename(resource.path)} (${historyItem.displayId ?? historyItem.id})`,
			options: { ...options.editorOptions }
		}, options.openToSide ? SIDE_GROUP : undefined);
	}
}

export class SCMHistoryItemChangeRangeAttachmentWidget extends AbstractChatAttachmentWidget {
	constructor(
		attachment: ISCMHistoryItemChangeRangeVariableEntry,
		currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		options: { shouldFocusClearButton: boolean; supportsDeletion: boolean },
		container: HTMLElement,
		contextResourceLabels: ResourceLabels,
		@ICommandService commandService: ICommandService,
		@IOpenerService openerService: IOpenerService,
		@IConfigurationService configurationService: IConfigurationService,
		@IEditorService private readonly editorService: IEditorService,
	) {
		super(attachment, options, container, contextResourceLabels, currentLanguageModel, commandService, openerService, configurationService);

		const historyItemStartId = attachment.historyItemChangeStart.historyItem.displayId ?? attachment.historyItemChangeStart.historyItem.id;
		const historyItemEndId = attachment.historyItemChangeEnd.historyItem.displayId ?? attachment.historyItemChangeEnd.historyItem.id;

		const nameSuffix = `\u00A0$(${Codicon.gitCommit.id})${historyItemStartId}..${historyItemEndId}`;
		this.label.setFile(attachment.value, { fileKind: FileKind.FILE, hidePath: true, nameSuffix });

		this.element.ariaLabel = this.appendDeletionHint(localize('chat.attachment', "Attached context, {0}", attachment.name));

		this.addResourceOpenHandlers(attachment.value, undefined);
	}

	protected override async openResource(resource: URI, options: IOpenEditorOptions, isDirectory: true): Promise<void>;
	protected override async openResource(resource: URI, options: IOpenEditorOptions, isDirectory: false, range: IRange | undefined): Promise<void>;
	protected override async openResource(resource: URI, options: IOpenEditorOptions, isDirectory?: boolean, range?: IRange): Promise<void> {
		const attachment = this.attachment as ISCMHistoryItemChangeRangeVariableEntry;
		const historyItemChangeStart = attachment.historyItemChangeStart;
		const historyItemChangeEnd = attachment.historyItemChangeEnd;

		const originalUriTitle = `${basename(historyItemChangeStart.uri.fsPath)} (${historyItemChangeStart.historyItem.displayId ?? historyItemChangeStart.historyItem.id})`;
		const modifiedUriTitle = `${basename(historyItemChangeEnd.uri.fsPath)} (${historyItemChangeEnd.historyItem.displayId ?? historyItemChangeEnd.historyItem.id})`;

		await this.editorService.openEditor({
			original: { resource: historyItemChangeStart.uri },
			modified: { resource: historyItemChangeEnd.uri },
			label: `${originalUriTitle} ↔ ${modifiedUriTitle}`,
			options: { ...options.editorOptions }
		}, options.openToSide ? SIDE_GROUP : undefined);
	}
}

export class BrowserViewAttachmentWidget extends AbstractChatAttachmentWidget {

	private readonly _inputListeners = this._register(new DisposableStore());
	private _input: BrowserEditorInput | undefined;

	constructor(
		private readonly _attachment: IBrowserViewVariableEntry,
		currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		private readonly _options: { shouldFocusClearButton: boolean; supportsDeletion: boolean },
		container: HTMLElement,
		contextResourceLabels: ResourceLabels,
		@ICommandService commandService: ICommandService,
		@IOpenerService openerService: IOpenerService,
		@IConfigurationService configurationService: IConfigurationService,
		@IBrowserViewWorkbenchService private readonly _browserViewService: IBrowserViewWorkbenchService,
		@IHoverService private readonly _hoverService: IHoverService,
		@IEditorService private readonly _editorService: IEditorService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) {
		super(_attachment, _options, container, contextResourceLabels, currentLanguageModel, commandService, openerService, configurationService);

		this._resolveInput();
		this._register(this._browserViewService.onDidChangeBrowserViews(() => this._resolveInput()));
		this._register(this._browserViewService.onDidChangeSharingAvailable(() => this._updateLabel()));

		this._register(this._hoverService.setupDelayedHover(this.element, () => ({
			...commonHoverOptions,
			content: this._input
				? {
					[BrowserViewSharingState.Shared]: this._input.getTitle() ?? '',
					[BrowserViewSharingState.Available]: localize('chat.browserViewNotShared', "This browser page is not shared with the agent."),
					[BrowserViewSharingState.BlockedByNetworkPolicy]: localize('chat.browserViewBlockedByNetworkPolicy', "This browser page cannot be shared because its address is blocked by network policy."),
					[BrowserViewSharingState.Unavailable]: localize('chat.browserToolsDisabled', "Browser tools are not enabled."),
				}[this._input.model?.sharingState ?? BrowserViewSharingState.Shared]
				: localize('chat.browserViewClosed', "This browser page is no longer open."),
		}), commonHoverLifecycleOptions));

		this._instantiationService.invokeFunction(accessor => {
			this._register(hookUpResourceAttachmentDragAndContextMenu(accessor, this.element, _attachment.value));
		});
		this.addResourceOpenHandlers(_attachment.value, undefined);
	}

	/**
	 * Look up the current BrowserEditorInput for this attachment's browser ID, bind listeners, and refresh the UI.
	 */
	private _resolveInput(): void {
		const input = this._browserViewService.getKnownBrowserViews().get(this._attachment.browserId);
		if (this._input === input) {
			this._updateLabel();
			return;
		}

		this._inputListeners.clear();
		this._input = input;

		if (input) {
			this._inputListeners.add(input.onWillDispose(() => {
				this._input = undefined;
				this._inputListeners.clear();
				this._updateLabel();
			}));

			// Live name updates while the attachment is still in the input area
			if (this._options.supportsDeletion) {
				this._inputListeners.add(input.onDidChangeLabel(() => this._updateLabel()));
			}

			if (input.model) {
				this._inputListeners.add(input.model.onDidChangeSharingState(() => this._updateLabel()));
			} else {
				this._inputListeners.add(input.onDidResolveModel(() => {
					this._inputListeners.add(input.model!.onDidChangeSharingState(() => this._updateLabel()));
					this._updateLabel();
				}));
			}
		}

		this._updateLabel();
	}

	private _updateLabel(): void {
		const name = this._input?.getName() ?? this._attachment.name;
		const sharingState = this._input?.model?.sharingState ?? BrowserViewSharingState.Shared;
		const isAvailable = !!this._input && sharingState === BrowserViewSharingState.Shared;

		this.element.classList.toggle('warning', !isAvailable);
		this.label.setLabel(name, undefined, {
			iconPath: Codicon.globe,
			strikethrough: !isAvailable,
		});
		this.element.ariaLabel = this.appendDeletionHint(
			this._input
				? {
					[BrowserViewSharingState.Shared]: localize('chat.browserViewAttachment.aria', "Attached browser page, {0}", name),
					[BrowserViewSharingState.Available]: localize('chat.browserViewNotShared.aria', "Browser page not shared with agent, {0}", name),
					[BrowserViewSharingState.BlockedByNetworkPolicy]: localize('chat.browserViewBlockedByNetworkPolicy.aria', "Browser page blocked by network policy, {0}", name),
					[BrowserViewSharingState.Unavailable]: localize('chat.browserToolsDisabled.aria', "Browser tools are not enabled, {0}", name),
				}[sharingState]
				: localize('chat.browserViewClosed.aria', "Browser page unavailable, {0}", name)
		);
	}

	protected override async openResource(resource: URI, options: IOpenEditorOptions, isDirectory: true): Promise<void>;
	protected override async openResource(resource: URI, options: IOpenEditorOptions, isDirectory: false, range: IRange | undefined): Promise<void>;
	protected override async openResource(_resource: URI, options: IOpenEditorOptions, _isDirectory?: boolean, _range?: IRange): Promise<void> {
		if (this._input) {
			await this._editorService.openEditor(this._input, options.editorOptions, options.openToSide ? SIDE_GROUP : undefined);
		}
	}
}

export class DebugSessionAttachmentWidget extends AbstractChatAttachmentWidget {

	private readonly _sessionListeners = this._register(new DisposableStore());
	private _session: IDebugSession | undefined;

	constructor(
		private readonly _attachment: IDebugSessionVariableEntry,
		currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		private readonly _options: { shouldFocusClearButton: boolean; supportsDeletion: boolean },
		container: HTMLElement,
		contextResourceLabels: ResourceLabels,
		@ICommandService commandService: ICommandService,
		@IOpenerService openerService: IOpenerService,
		@IConfigurationService configurationService: IConfigurationService,
		@IDebugService private readonly _debugService: IDebugService,
		@IViewsService private readonly _viewsService: IViewsService,
		@IHoverService private readonly _hoverService: IHoverService,
	) {
		super(_attachment, _options, container, contextResourceLabels, currentLanguageModel, commandService, openerService, configurationService);

		this._resolveSession();
		this._register(this._debugService.onDidNewSession(() => this._resolveSession()));
		this._register(this._debugService.onDidEndSession(() => this._resolveSession()));

		this._register(this._hoverService.setupDelayedHover(this.element, () => ({
			...commonHoverOptions,
			content: this._getHoverContent(),
		}), commonHoverLifecycleOptions));

		const focusSession = async () => {
			if (!this._session) {
				return;
			}
			await this._debugService.focusStackFrame(undefined, undefined, this._session, { explicit: true });
			await this._viewsService.openView(REPL_VIEW_ID, true);
		};

		this._register(dom.addDisposableListener(this.element, dom.EventType.CLICK, e => {
			if (!this._session) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			void focusSession();
		}));

		this._register(dom.addDisposableListener(this.element, dom.EventType.KEY_DOWN, e => {
			if (!this._session) {
				return;
			}
			const event = new StandardKeyboardEvent(e);
			if (event.equals(KeyCode.Enter) || event.equals(KeyCode.Space)) {
				dom.EventHelper.stop(e, true);
				void focusSession();
			}
		}));
	}

	private _resolveSession(): void {
		const session = this._attachment.debugSessionId
			? this._debugService.getModel().getSession(this._attachment.debugSessionId, false)
			: undefined;
		if (this._session === session) {
			this._updateLabel();
			return;
		}

		this._sessionListeners.clear();
		this._session = session;

		if (session) {
			this._sessionListeners.add(session.onDidChangeState(() => this._updateLabel()));
			if (this._options.supportsDeletion) {
				this._sessionListeners.add(session.onDidChangeName(() => this._updateLabel()));
			}
		}

		this._updateLabel();
	}

	private _getLiveStateLabel(session: IDebugSession): string {
		switch (session.state) {
			case State.Stopped:
				return localize('chat.debugSessionState.paused', "Paused");
			case State.Running:
				return localize('chat.debugSessionState.running', "Running");
			case State.Initializing:
				return localize('chat.debugSessionState.initializing', "Initializing");
			default:
				return localize('chat.debugSessionState.inactive', "Inactive");
		}
	}

	private _getHoverContent(): string {
		const name = this._session?.getLabel() ?? this._attachment.name;
		const type = this._session?.configuration.type || this._attachment.sessionType;
		if (this._session) {
			const stateLabel = this._getLiveStateLabel(this._session);
			return localize('chat.debugSessionAttachment.hoverLive', "Debug session snapshot: {0} ({1}). Current session state: {2}", name, type, stateLabel);
		}
		if (this._options.supportsDeletion) {
			return localize('chat.debugSessionAttachment.hoverEnded', "Debug session \"{0}\" has ended. The captured snapshot will still be attached.", name);
		}
		return localize('chat.debugSessionAttachment.hoverSnapshot', "Debug session snapshot: {0} ({1})", name, type);
	}

	private _updateLabel(): void {
		const name = this._session?.getLabel() ?? this._attachment.name;
		this.element.style.cursor = this._session ? 'pointer' : '';
		this.label.setLabel(name, undefined, {
			iconPath: Codicon.debug,
		});
		const ariaLabel = this._session
			? localize('chat.debugSessionAttachment.ariaLive', "Attached debug session snapshot, {0}. Current session state: {1}", name, this._getLiveStateLabel(this._session))
			: localize('chat.debugSessionAttachment.ariaSnapshot', "Attached debug session snapshot, {0}", name);
		this.element.ariaLabel = this.appendDeletionHint(ariaLabel);
	}
}

export class TestResultAttachmentWidget extends AbstractChatAttachmentWidget {
	constructor(
		private readonly _attachment: ITestResultVariableEntry,
		currentLanguageModel: ILanguageModelChatMetadataAndIdentifier | undefined,
		options: { shouldFocusClearButton: boolean; supportsDeletion: boolean },
		container: HTMLElement,
		contextResourceLabels: ResourceLabels,
		@ICommandService commandService: ICommandService,
		@IOpenerService openerService: IOpenerService,
		@IConfigurationService configurationService: IConfigurationService,
		@IEditorService private readonly _editorService: IEditorService,
		@IViewsService private readonly _viewsService: IViewsService,
		@IHoverService private readonly _hoverService: IHoverService,
		@ITestResultService private readonly _testResultService: ITestResultService,
	) {
		super(_attachment, options, container, contextResourceLabels, currentLanguageModel, commandService, openerService, configurationService);

		const isFailed = _attachment.state === 'failed' || _attachment.state === 'errored' || (_attachment.failedCount !== undefined && _attachment.failedCount > 0);
		this.element.style.cursor = 'pointer';
		this.label.setLabel(_attachment.name, undefined, {
			iconPath: isFailed ? Codicon.error : Codicon.beaker,
		});
		const ariaLabel = localize('chat.testResultAttachment.aria', "Attached test result snapshot, {0}", _attachment.name);
		this.element.ariaLabel = this.appendDeletionHint(ariaLabel);

		this._register(this._hoverService.setupDelayedHover(this.element, () => ({
			...commonHoverOptions,
			content: this._getHoverContent(),
		}), commonHoverLifecycleOptions));

		const openTarget = async () => {
			const location = this._resolveLocation();
			if (location) {
				await this._editorService.openEditor({
					resource: location.uri,
					options: {
						selection: location.range,
						preserveFocus: false,
					},
				});
			} else {
				await this._viewsService.openView(Testing.ResultsViewId, true);
			}
		};

		this._register(dom.addDisposableListener(this.element, dom.EventType.CLICK, e => {
			e.preventDefault();
			e.stopPropagation();
			void openTarget();
		}));

		this._register(dom.addDisposableListener(this.element, dom.EventType.KEY_DOWN, e => {
			const event = new StandardKeyboardEvent(e);
			if (event.equals(KeyCode.Enter) || event.equals(KeyCode.Space)) {
				dom.EventHelper.stop(e, true);
				void openTarget();
			}
		}));
	}

	private _resolveLiveTestItem() {
		if (!this._attachment.testExtId) {
			return undefined;
		}
		if (this._attachment.resultId) {
			const fromResult = this._testResultService.getResult(this._attachment.resultId)?.getStateById(this._attachment.testExtId);
			if (fromResult) {
				return fromResult;
			}
		}
		return this._testResultService.getStateById(this._attachment.testExtId)?.[1];
	}

	private _resolveLocation(): { readonly uri: URI; readonly range?: IRange } | undefined {
		if (this._attachment.uri) {
			return { uri: this._attachment.uri, range: this._attachment.testRange };
		}
		const live = this._resolveLiveTestItem();
		if (!live) {
			return undefined;
		}
		for (const task of live.tasks) {
			for (const message of task.messages) {
				if (message.type === TestMessageType.Error && message.location) {
					return { uri: message.location.uri, range: message.location.range };
				}
			}
		}
		return live.item.uri ? { uri: live.item.uri, range: live.item.range ?? undefined } : undefined;
	}

	private _getErrorPreview(): string | undefined {
		const firstMessage = this._attachment.failures?.[0]?.messages[0];
		if (firstMessage) {
			return firstMessage.message
				?? (firstMessage.expected !== undefined && firstMessage.actual !== undefined
					? localize('chat.testResultAttachment.hoverDiff', "Expected {0}, actual {1}", firstMessage.expected, firstMessage.actual)
					: undefined);
		}
		const live = this._resolveLiveTestItem();
		if (live) {
			for (const task of live.tasks) {
				for (const message of task.messages) {
					if (message.type !== TestMessageType.Error) {
						continue;
					}
					return message.expected !== undefined && message.actual !== undefined
						? localize('chat.testResultAttachment.hoverDiff', "Expected {0}, actual {1}", message.expected, message.actual)
						: (typeof message.message === 'string' ? message.message : message.message.value);
				}
			}
		}
		return undefined;
	}

	private _getHoverContent(): string {
		const parts: string[] = [];
		const counts: string[] = [];
		if (this._attachment.failedCount !== undefined && this._attachment.failedCount > 0) {
			counts.push(localize('chat.testResultAttachment.failedCount', "{0} failed", this._attachment.failedCount));
		}
		if (this._attachment.passedCount !== undefined && this._attachment.passedCount > 0) {
			counts.push(localize('chat.testResultAttachment.passedCount', "{0} passed", this._attachment.passedCount));
		}
		if (this._attachment.skippedCount !== undefined && this._attachment.skippedCount > 0) {
			counts.push(localize('chat.testResultAttachment.skippedCount', "{0} skipped", this._attachment.skippedCount));
		}
		if (counts.length > 0) {
			parts.push(localize('chat.testResultAttachment.hoverCounts', "Test result snapshot: {0} ({1})", this._attachment.testLabel, counts.join(', ')));
		} else if (this._attachment.state) {
			parts.push(localize('chat.testResultAttachment.hoverState', "Test result snapshot: {0} ({1})", this._attachment.testLabel, this._attachment.state));
		} else {
			parts.push(localize('chat.testResultAttachment.hover', "Test result snapshot: {0}", this._attachment.testLabel));
		}

		const preview = this._getErrorPreview();
		if (preview) {
			const singleLine = preview.replace(/\s+/g, ' ').trim();
			parts.push(singleLine.length > 160 ? `${singleLine.slice(0, 159)}…` : singleLine);
		}
		return parts.join('\n');
	}
}

export function hookUpResourceAttachmentDragAndContextMenu(accessor: ServicesAccessor, widget: HTMLElement, resource: URI, additionalActions?: () => IAction[], menuId = MenuId.ChatInputResourceAttachmentContext): IDisposable {
	const instantiationService = accessor.get(IInstantiationService);

	const store = new DisposableStore();

	// Drag and drop
	widget.draggable = true;
	store.add(dom.addDisposableListener(widget, 'dragstart', e => {
		instantiationService.invokeFunction(accessor => fillEditorsDragData(accessor, [resource], e));
		e.dataTransfer?.setDragImage(widget, 0, 0);
	}));

	// Context menu
	store.add(hookUpResourceContextMenu(accessor, widget, resource, menuId, additionalActions));

	return store;
}

/**
 * Shows the actions of {@link menuId} for {@link resource} when {@link widget} opens a context menu,
 * using resource context keys scoped to the widget.
 */
export function hookUpResourceContextMenu(accessor: ServicesAccessor, widget: HTMLElement, resource: URI | undefined, menuId: MenuId, additionalActions?: () => IAction[], fallbackFocusTarget?: HTMLElement): IDisposable {
	const store = new DisposableStore();
	const scopedContextKeyService = store.add(accessor.get(IContextKeyService).createScoped(widget));
	if (resource) {
		setResourceContext(accessor, scopedContextKeyService, resource);
	}
	store.add(addBasicContextMenu(accessor, widget, scopedContextKeyService, menuId, resource, undefined, additionalActions, fallbackFocusTarget));
	return store;
}

export function hookUpSymbolAttachmentDragAndContextMenu(accessor: ServicesAccessor, widget: HTMLElement, parentContextKeyService: IContextKeyService, attachment: { name: string; value: Location; kind: SymbolKind }, contextMenuId: MenuId): IDisposable {
	const instantiationService = accessor.get(IInstantiationService);
	const languageFeaturesService = accessor.get(ILanguageFeaturesService);
	const textModelService = accessor.get(ITextModelService);
	const contextMenuService = accessor.get(IContextMenuService);
	const menuService = accessor.get(IMenuService);

	const store = new DisposableStore();

	// Drag and drop
	widget.draggable = true;
	store.add(dom.addDisposableListener(widget, 'dragstart', e => {
		instantiationService.invokeFunction(accessor => fillEditorsDragData(accessor, [{ resource: attachment.value.uri, selection: attachment.value.range }], e));

		fillInSymbolsDragData([{
			fsPath: attachment.value.uri.fsPath,
			range: attachment.value.range,
			name: attachment.name,
			kind: attachment.kind,
		}], e);

		e.dataTransfer?.setDragImage(widget, 0, 0);
	}));

	// Context menu (context key service and resource contexts are initialized lazily on first context menu open)
	let scopedContextKeyService: IScopedContextKeyService | undefined;
	let providerContexts: ReadonlyArray<[IContextKey<boolean>, LanguageFeatureRegistry<unknown>]> | undefined;

	const ensureContextKeyService = () => {
		if (!scopedContextKeyService) {
			scopedContextKeyService = store.add(parentContextKeyService.createScoped(widget));
			chatAttachmentResourceContextKey.bindTo(scopedContextKeyService).set(attachment.value.uri.toString());
			instantiationService.invokeFunction(accessor => setResourceContext(accessor, scopedContextKeyService!, attachment.value.uri));
		}
		return scopedContextKeyService;
	};

	const ensureProviderContexts = () => {
		const cks = ensureContextKeyService();
		if (!providerContexts) {
			providerContexts = [
				[EditorContextKeys.hasDefinitionProvider.bindTo(cks), languageFeaturesService.definitionProvider],
				[EditorContextKeys.hasReferenceProvider.bindTo(cks), languageFeaturesService.referenceProvider],
				[EditorContextKeys.hasImplementationProvider.bindTo(cks), languageFeaturesService.implementationProvider],
				[EditorContextKeys.hasTypeDefinitionProvider.bindTo(cks), languageFeaturesService.typeDefinitionProvider],
			];
		}
	};

	const updateContextKeys = async () => {
		ensureProviderContexts();
		const modelRef = await textModelService.createModelReference(attachment.value.uri);
		try {
			const model = modelRef.object.textEditorModel;
			for (const [contextKey, registry] of providerContexts!) {
				contextKey.set(registry.has(model));
			}
		} finally {
			modelRef.dispose();
		}
	};

	store.add(dom.addDisposableListener(widget, dom.EventType.CONTEXT_MENU, async domEvent => {
		const event = new StandardMouseEvent(dom.getWindow(domEvent), domEvent);
		dom.EventHelper.stop(domEvent, true);

		const cks = ensureContextKeyService();

		try {
			await updateContextKeys();
		} catch (e) {
			console.error(e);
		}

		contextMenuService.showContextMenu({
			contextKeyService: cks,
			getAnchor: () => event,
			getActions: () => {
				const menu = menuService.getMenuActions(contextMenuId, cks, { arg: attachment.value });
				return getFlatContextMenuActions(menu);
			},
		});
	}));

	return store;
}

function setResourceContext(accessor: ServicesAccessor, scopedContextKeyService: IScopedContextKeyService, resource: URI): void {
	const fileService = accessor.get(IFileService);
	const languageService = accessor.get(ILanguageService);
	const modelService = accessor.get(IModelService);

	const resourceContextKey = new StaticResourceContextKey(scopedContextKeyService, fileService, languageService, modelService);
	resourceContextKey.set(resource);
}

function addBasicContextMenu(accessor: ServicesAccessor, widget: HTMLElement, scopedContextKeyService: IScopedContextKeyService, menuId: MenuId, arg: unknown, updateContextKeys?: () => Promise<void>, additionalActions?: () => IAction[], fallbackFocusTarget?: HTMLElement): IDisposable {
	const contextMenuService = accessor.get(IContextMenuService);
	const menuService = accessor.get(IMenuService);

	const showContextMenu = async (anchor: HTMLElement | StandardMouseEvent) => {
		try {
			await updateContextKeys?.();
		} catch (e) {
			console.error(e);
		}

		contextMenuService.showContextMenu({
			contextKeyService: scopedContextKeyService,
			getAnchor: () => anchor,
			getActions: () => {
				const actions = additionalActions?.() ?? [];
				const menu = arg ? getFlatContextMenuActions(menuService.getMenuActions(menuId, scopedContextKeyService, { arg })) : [];
				return Separator.join(actions, menu);
			},
			onHide: () => (widget.isConnected ? widget : fallbackFocusTarget)?.focus(),
		});
	};
	const store = new DisposableStore();
	store.add(dom.addDisposableListener(widget, dom.EventType.CONTEXT_MENU, domEvent => {
		dom.EventHelper.stop(domEvent, true);
		void showContextMenu(new StandardMouseEvent(dom.getWindow(domEvent), domEvent));
	}));
	store.add(dom.addDisposableListener(widget, dom.EventType.KEY_DOWN, domEvent => {
		const event = new StandardKeyboardEvent(domEvent);
		if (domEvent.key === 'ContextMenu' || event.keyCode === KeyCode.ContextMenu || (event.shiftKey && event.keyCode === KeyCode.F10)) {
			dom.EventHelper.stop(domEvent, true);
			void showContextMenu(widget);
		}
	}));
	return store;
}

export const chatAttachmentResourceContextKey = new RawContextKey<string>('chatAttachmentResource', undefined, { type: 'URI', description: localize('resource', "The full value of the chat attachment resource, including scheme and path") });

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/chatInlineAnchorWidget.css';
import * as dom from '../../../../../../base/browser/dom.js';
import { StandardMouseEvent } from '../../../../../../base/browser/mouseEvent.js';
import { getDefaultHoverDelegate } from '../../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { disposableTimeout, raceCancellation } from '../../../../../../base/common/async.js';
import { cancelOnDispose } from '../../../../../../base/common/cancellation.js';
import { KeyCode, KeyMod } from '../../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ICodeEditorService } from '../../../../../../editor/browser/services/codeEditorService.js';
import { IRange } from '../../../../../../editor/common/core/range.js';
import { EditorContextKeys } from '../../../../../../editor/common/editorContextKeys.js';
import { Location, SymbolKinds } from '../../../../../../editor/common/languages.js';
import { ILanguageService } from '../../../../../../editor/common/languages/language.js';
import { getIconClasses } from '../../../../../../editor/common/services/getIconClasses.js';
import { IModelService } from '../../../../../../editor/common/services/model.js';
import { DefinitionAction } from '../../../../../../editor/contrib/gotoSymbol/browser/goToCommands.js';
import * as nls from '../../../../../../nls.js';
import { getFlatContextMenuActions } from '../../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { Action2, IMenuService, MenuId, registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { AGENT_HOST_SCHEME } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { STREAMING_TOOL_DISPLAY_INTERVAL_MS } from '../../../../../../platform/agentHost/common/streamingToolCallDisplay.js';
import { IClipboardService } from '../../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IContextKey, IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IResourceStat } from '../../../../../../platform/dnd/browser/dnd.js';
import { ITextEditorOptions, ITextResourceEditorInput } from '../../../../../../platform/editor/common/editor.js';
import { FileKind, IFileService } from '../../../../../../platform/files/common/files.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { IOpenerService, OPEN_LINKS_IN_MODAL_ON_MIDDLE_CLICK_SETTING } from '../../../../../../platform/opener/common/opener.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { FolderThemeIcon, IThemeService } from '../../../../../../platform/theme/common/themeService.js';
import { fillEditorsDragData } from '../../../../../browser/dnd.js';
import { StaticResourceContextKey } from '../../../../../common/contextkeys.js';
import { IEditorService, SIDE_GROUP } from '../../../../../services/editor/common/editorService.js';
import { INotebookDocumentService } from '../../../../../services/notebook/common/notebookDocumentService.js';
import { ExplorerFolderContext } from '../../../../files/common/files.js';
import { IWorkspaceSymbol } from '../../../../search/common/search.js';
import { IChatContentInlineReference } from '../../../common/chatService/chatService.js';
import { IChatWidgetService } from '../../chat.js';
import { IChatImageCarouselService } from '../../chatImageCarouselService.js';
import { ChatPetAchievementIds } from '../../chatPetAchievements.js';
import { IChatPetService } from '../../chatPetService.js';
import { chatAttachmentResourceContextKey, hookUpSymbolAttachmentDragAndContextMenu } from '../../attachments/chatAttachmentWidgets.js';
import { IChatMarkdownAnchorService } from './chatMarkdownAnchorService.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { ChatConfiguration } from '../../../common/constants.js';
import { getMediaMime } from '../../../../../../base/common/mime.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { BrowserEditorInput } from '../../../../browserView/common/browserEditorInput.js';
import { getEditorOverrideForChatResource } from '../chatEditorAssociations.js';

type ContentRefData =
	| { readonly kind: 'symbol'; readonly symbol: IWorkspaceSymbol }
	| {
		readonly kind?: undefined;
		readonly uri: URI;
		readonly range?: IRange;
	};

type InlineAnchorWidgetMetadata = {
	vscodeLinkType: string;
	linkText?: string;
};

export interface IRenderFileWidgetsOptions {
	readonly openResource?: (resource: URI, editorOptions: ITextEditorOptions, openToSide?: boolean, openInModal?: boolean) => Promise<boolean>;
	/** Avoid probing transient paths while a streaming message replaces its links. */
	readonly deferAgentHostStat?: boolean;
	/** When provided, only render links carrying one of these metadata types. */
	readonly linkTypes?: readonly string[];

	/**
	 * Wraps opening the resource so that callers can observe which editors a click on the
	 * anchor opened, for example to close them again later.
	 */
	readonly trackOpen?: (open: () => Promise<void>) => Promise<void>;
}

export function renderFileWidgets(element: HTMLElement, instantiationService: IInstantiationService, chatMarkdownAnchorService: IChatMarkdownAnchorService, disposables: DisposableStore, options?: IRenderFileWidgetsOptions) {
	// eslint-disable-next-line eslint-js/no-restricted-syntax
	const links = element.querySelectorAll('a');
	links.forEach(a => {
		renderFileAnchor(a, instantiationService, chatMarkdownAnchorService, disposables, options);
	});
}

/** Returns whether the anchor is handled by a file widget, including an already-rendered widget. */
export function renderFileAnchor(anchor: HTMLAnchorElement, instantiationService: IInstantiationService, chatMarkdownAnchorService: IChatMarkdownAnchorService, disposables: DisposableStore, options?: IRenderFileWidgetsOptions): boolean {
	if (anchor.classList.contains(InlineAnchorWidget.className)) {
		return true;
	}

	const href = anchor.getAttribute('data-href');
	if (!href || (options?.linkTypes && !href.includes('?'))) {
		return false;
	}

	let uri: URI;
	try {
		uri = URI.parse(href);
	} catch {
		return false;
	}
	if (!uri.scheme) {
		return false;
	}

	const linkText = anchor.textContent?.trim();
	let metadata: InlineAnchorWidgetMetadata | undefined;
	if (linkText && uri.query) {
		const searchParams = new URLSearchParams(uri.query);
		const vscodeLinkType = searchParams.get('vscodeLinkType');
		if (vscodeLinkType) {
			metadata = { vscodeLinkType, linkText };

			// Strip the presentation field without reserializing the resource's own query.
			const queryParts = uri.query.split('&');
			queryParts.splice(queryParts.findIndex(part => new URLSearchParams(part).has('vscodeLinkType')), 1);
			uri = uri.with({ query: queryParts.join('&') });
		}
	}

	if (options?.linkTypes && (!metadata || !options.linkTypes.includes(metadata.vscodeLinkType))) {
		return false;
	}
	if (linkText && !metadata) {
		return false;
	}

	const widget = disposables.add(instantiationService.createInstance(InlineAnchorWidget, anchor, { kind: 'inlineReference', inlineReference: uri }, metadata, options));
	disposables.add(chatMarkdownAnchorService.register(widget));
	return true;
}

export class InlineAnchorWidget extends Disposable {

	public static readonly className = 'chat-inline-anchor-widget';

	readonly data: ContentRefData;

	constructor(
		private readonly element: HTMLAnchorElement | HTMLElement,
		public readonly inlineReference: IChatContentInlineReference,
		private readonly metadata: InlineAnchorWidgetMetadata | undefined,
		private readonly options: IRenderFileWidgetsOptions | undefined,
		@IChatImageCarouselService private readonly chatImageCarouselService: IChatImageCarouselService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IContextKeyService originalContextKeyService: IContextKeyService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IFileService fileService: IFileService,
		@IHoverService hoverService: IHoverService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ILabelService labelService: ILabelService,
		@ILanguageService languageService: ILanguageService,
		@IMenuService menuService: IMenuService,
		@IModelService modelService: IModelService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@INotebookDocumentService private readonly notebookDocumentService: INotebookDocumentService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IEditorService private readonly editorService: IEditorService,
		@IChatPetService private readonly chatPetService: IChatPetService,
	) {
		super();

		this.data = 'uri' in inlineReference.inlineReference
			? inlineReference.inlineReference
			: 'name' in inlineReference.inlineReference
				? { kind: 'symbol', symbol: inlineReference.inlineReference }
				: { uri: inlineReference.inlineReference };

		element.classList.add(InlineAnchorWidget.className, 'show-file-icons');
		element.classList.toggle('chat-markdown-preview-link', metadata?.vscodeLinkType === 'markdown-preview');

		let iconText: Array<string | HTMLElement>;
		let iconClasses: string[];

		let location: { readonly uri: URI; readonly range?: IRange };

		if (this.data.kind === 'symbol') {
			const symbol = this.data.symbol;

			location = this.data.symbol.location;
			iconText = [this.data.symbol.name];
			iconClasses = ['codicon', ...getIconClasses(modelService, languageService, undefined, undefined, SymbolKinds.toIcon(symbol.kind))];

			this._store.add(instantiationService.invokeFunction(accessor => hookUpSymbolAttachmentDragAndContextMenu(accessor, element, originalContextKeyService, { value: symbol.location, name: symbol.name, kind: symbol.kind }, MenuId.ChatInlineSymbolAnchorContext)));
		} else {
			location = this.data;

			const filePathLabel = this.metadata?.linkText ?? labelService.getUriBasenameLabel(location.uri);
			let defaultIcon: ThemeIcon | undefined;

			if (location.range && this.data.kind !== 'symbol') {
				const suffix = location.range.startLineNumber === location.range.endLineNumber
					? `:${location.range.startLineNumber}`
					: `:${location.range.startLineNumber}-${location.range.endLineNumber}`;

				iconText = [filePathLabel, dom.$('span.label-suffix', undefined, suffix)];
			} else if (location.uri.scheme === 'vscode-notebook-cell' && this.data.kind !== 'symbol') {
				iconText = [`${filePathLabel} • cell${this.getCellIndex(location.uri)}`];
			} else if (location.uri.scheme === Schemas.vscodeBrowser) {
				defaultIcon = Codicon.globe;
				const editorName = this.editorService.findEditors(location.uri)[0]?.editor?.getName() ?? BrowserEditorInput.DEFAULT_LABEL;
				iconText = [editorName];
			} else {
				iconText = [filePathLabel];
			}

			let fileKind = location.uri.path.endsWith('/') ? FileKind.FOLDER : FileKind.FILE;
			const recomputeIconClasses = () => getIconClasses(modelService, languageService, location.uri, fileKind, fileKind === FileKind.FOLDER && !themeService.getFileIconTheme().hasFolderIcons ? FolderThemeIcon : defaultIcon);

			iconClasses = recomputeIconClasses();

			const refreshIconClasses = () => {
				iconEl.classList.remove(...iconClasses);
				iconClasses = recomputeIconClasses();
				iconEl.classList.add(...iconClasses);
			};

			const isAgentHost = location.uri.scheme === AGENT_HOST_SCHEME;
			const deferStat = isAgentHost && !!options?.deferAgentHostStat;
			let isDirectory = deferStat && fileKind === FileKind.FOLDER;
			const resolveFileKind = () => {
				// A pending remote stat must not keep a disposed widget and its DOM alive.
				const stat = fileService.stat(location.uri);
				const lookup = isAgentHost ? raceCancellation(stat, cancelOnDispose(this._store)) : stat;
				lookup.then(stat => {
					if (!stat || this._store.isDisposed) {
						return;
					}
					isDirectory = stat.isDirectory;
					if (stat.isDirectory) {
						fileKind = FileKind.FOLDER;
						refreshIconClasses();
					}
				}, () => { /* A file being created may not exist yet. */ });
			};

			if (deferStat) {
				disposableTimeout(resolveFileKind, 2 * STREAMING_TOOL_DISPLAY_INTERVAL_MS, this._store);
			} else {
				resolveFileKind();
			}

			// Context menu (context key service created lazily on first context menu open)
			let contextKeyService: IContextKeyService | undefined;
			let isFolderContext: IContextKey<boolean> | undefined;
			let contextMenuInitialized = false;

			const ensureContextKeyService = () => {
				if (!contextKeyService) {
					contextKeyService = this._register(originalContextKeyService.createScoped(element));
					chatAttachmentResourceContextKey.bindTo(contextKeyService).set(location.uri.toString());
					isFolderContext = ExplorerFolderContext.bindTo(contextKeyService);
				}
				return contextKeyService;
			};

			this._register(dom.addDisposableListener(element, dom.EventType.CONTEXT_MENU, domEvent => {
				const event = new StandardMouseEvent(dom.getWindow(domEvent), domEvent);
				dom.EventHelper.stop(domEvent, true);

				const cks = ensureContextKeyService();

				if (!contextMenuInitialized) {
					contextMenuInitialized = true;
					const resourceContextKey = new StaticResourceContextKey(cks, fileService, languageService, modelService);
					resourceContextKey.set(location.uri);
				}
				isFolderContext!.set(isDirectory);

				if (this._store.isDisposed) {
					return;
				}

				contextMenuService.showContextMenu({
					contextKeyService: cks,
					getAnchor: () => event,
					getActions: () => {
						const menu = menuService.getMenuActions(MenuId.ChatInlineResourceAnchorContext, cks, { arg: location.uri });
						return getFlatContextMenuActions(menu);
					},
				});
			}));

			// Add line range label for screen readers
			if (location.range) {
				if (location.range.startLineNumber === location.range.endLineNumber) {
					element.setAttribute('aria-label', nls.localize('chat.inlineAnchor.ariaLabel.line', "{0} line {1}", filePathLabel, location.range.startLineNumber));
				} else {
					element.setAttribute('aria-label', nls.localize('chat.inlineAnchor.ariaLabel.range', "{0} lines {1} to {2}", filePathLabel, location.range.startLineNumber, location.range.endLineNumber));
				}
			}
		}

		const iconEl = dom.$('span.icon.monaco-file-icon-wrapper', { 'aria-hidden': 'true' }, dom.$('span.monaco-file-icon'));
		iconEl.classList.add(...iconClasses);
		element.replaceChildren(iconEl, dom.$('span.icon-label', {}, ...iconText));

		const fragment = location.range ? `${location.range.startLineNumber},${location.range.startColumn}` : '';
		element.setAttribute('data-href', (fragment ? location.uri.with({ fragment }) : location.uri).toString());

		// Hover
		const relativeLabel = labelService.getUriLabel(location.uri, { relative: true });
		element.removeAttribute('title');
		this._register(hoverService.setupManagedHover(getDefaultHoverDelegate('element'), element, relativeLabel));

		// Drag and drop
		if (this.data.kind !== 'symbol') {
			element.draggable = true;
			this._register(dom.addDisposableListener(element, 'dragstart', e => {
				const stat: IResourceStat = {
					resource: location.uri,
					selection: location.range,
				};
				instantiationService.invokeFunction(accessor => fillEditorsDragData(accessor, [stat], e));


				e.dataTransfer?.setDragImage(element, 0, 0);
			}));
		}

		// Click handler to open with custom editor association from chat.editorAssociations setting
		const handleActivate = async (e: MouseEvent) => {
			dom.EventHelper.stop(e, true);

			const openInModal = e.button === 1 && this.configurationService.getValue<boolean>(OPEN_LINKS_IN_MODAL_ON_MIDDLE_CLICK_SETTING);
			const openToSide = !openInModal && e.altKey;

			const editorOverride = this.metadata?.vscodeLinkType === 'markdown-preview'
				? 'vscode.markdown.preview.editor'
				: getEditorOverrideForChatResource(location.uri, this.configurationService);
			const editorOptions: ITextEditorOptions = {
				override: editorOverride,
				selection: location.range,
			};

			let opened = false;
			const open = async () => {
				if (this.options?.openResource && await this.options.openResource(location.uri, editorOptions, openToSide, openInModal)) {
					opened = true;
					return;
				}

				// If the reference is an image file and the carousel is enabled, open the carousel
				const mimeType = getMediaMime(location.uri.path);
				if (mimeType?.startsWith('image/') && this.configurationService.getValue<boolean>(ChatConfiguration.ImageCarouselEnabled)) {
					await this.chatImageCarouselService.openCarouselAtResource(location.uri);
					opened = true;
					return;
				}

				opened = await this.openerService.open(location.uri, {
					fromUserGesture: true,
					editorOptions,
					...(openToSide ? { openToSide: true } : undefined),
					...(openInModal ? { openInModal: true } : undefined),
				});
			};

			if (this.options?.trackOpen) {
				await this.options.trackOpen(open);
			} else {
				await open();
			}
			if (opened) {
				this.chatPetService.unlockAchievement(ChatPetAchievementIds.ChatReferenceOpened);
			}
		};
		this._register(dom.addDisposableListener(element, 'mousedown', (e) => {
			if (e.button === 1) {
				e.preventDefault();
			}
		}));
		this._register(dom.addDisposableListener(element, 'click', handleActivate));
		this._register(dom.addDisposableListener(element, 'auxclick', (e) => {
			if (e.button === 1) {
				void handleActivate(e);
			}
		}));

		if (this.metadata?.vscodeLinkType === 'markdown-preview') {
			this._register(dom.addStandardDisposableListener(element, 'keydown', event => {
				if (event.equals(KeyCode.Enter) || event.equals(KeyCode.Space)) {
					dom.EventHelper.stop(event, true);
					element.click();
				}
			}));
		}
	}

	getHTMLElement(): HTMLElement {
		return this.element;
	}

	private getCellIndex(location: URI) {
		const notebook = this.notebookDocumentService.getNotebook(location);
		const index = notebook?.getCellIndex(location) ?? -1;
		return index >= 0 ? ` ${index + 1}` : '';
	}
}

//#region Resource context menu

registerAction2(class AddFileToChatAction extends Action2 {

	static readonly id = 'chat.inlineResourceAnchor.addFileToChat';

	constructor() {
		super({
			id: AddFileToChatAction.id,
			title: nls.localize2('actions.attach.label', "Add File to Chat"),
			menu: [{
				id: MenuId.ChatInlineResourceAnchorContext,
				group: 'chat',
				order: 1,
				when: ExplorerFolderContext.negate(),
			}]
		});
	}

	override async run(accessor: ServicesAccessor, resource: URI): Promise<void> {
		const chatWidgetService = accessor.get(IChatWidgetService);

		const widget = chatWidgetService.lastFocusedWidget;
		if (widget) {
			widget.attachmentModel.addFile(resource);

		}
	}
});

//#endregion

//#region Resource keybindings

registerAction2(class CopyResourceAction extends Action2 {

	static readonly id = 'chat.inlineResourceAnchor.copyResource';

	constructor() {
		super({
			id: CopyResourceAction.id,
			title: nls.localize2('actions.copy.label', "Copy"),
			f1: false,
			precondition: chatAttachmentResourceContextKey,
			keybinding: {
				weight: KeybindingWeight.WorkbenchContrib,
				primary: KeyMod.CtrlCmd | KeyCode.KeyC,
			}
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const chatWidgetService = accessor.get(IChatMarkdownAnchorService);
		const clipboardService = accessor.get(IClipboardService);

		const anchor = chatWidgetService.lastFocusedAnchor;
		if (!anchor) {
			return;
		}

		// TODO: we should also write out the standard mime types so that external programs can use them
		// like how `fillEditorsDragData` works but without having an event to work with.
		const resource = anchor.data.kind === 'symbol' ? anchor.data.symbol.location.uri : anchor.data.uri;
		clipboardService.writeResources([resource]);
	}
});

registerAction2(class OpenToSideResourceAction extends Action2 {

	static readonly id = 'chat.inlineResourceAnchor.openToSide';

	constructor() {
		super({
			id: OpenToSideResourceAction.id,
			title: nls.localize2('actions.openToSide.label', "Open to the Side"),
			f1: false,
			precondition: chatAttachmentResourceContextKey,
			keybinding: {
				weight: KeybindingWeight.ExternalExtension + 2,
				primary: KeyMod.CtrlCmd | KeyCode.Enter,
				mac: {
					primary: KeyMod.WinCtrl | KeyCode.Enter
				},
			},
			menu: [MenuId.ChatInlineSymbolAnchorContext, MenuId.ChatInputSymbolAttachmentContext].map(id => ({
				id: id,
				group: 'navigation',
				order: 1
			}))
		});
	}

	override async run(accessor: ServicesAccessor, arg?: Location | URI): Promise<void> {
		const editorService = accessor.get(IEditorService);
		const configurationService = accessor.get(IConfigurationService);

		const target = this.getTarget(accessor, arg);
		if (!target) {
			return;
		}

		const targetUri = URI.isUri(target) ? target : target.uri;
		const editorOverride = getEditorOverrideForChatResource(targetUri, configurationService);

		const input: ITextResourceEditorInput = URI.isUri(target)
			? { resource: target, options: { override: editorOverride } }
			: {
				resource: target.uri, options: {
					override: editorOverride,
					selection: {
						startColumn: target.range.startColumn,
						startLineNumber: target.range.startLineNumber,
					}
				}
			};

		await editorService.openEditors([input], SIDE_GROUP);
	}

	private getTarget(accessor: ServicesAccessor, arg: URI | Location | undefined): Location | URI | undefined {
		const chatWidgetService = accessor.get(IChatMarkdownAnchorService);

		if (arg) {
			return arg;
		}

		const anchor = chatWidgetService.lastFocusedAnchor;
		if (!anchor) {
			return undefined;
		}

		return anchor.data.kind === 'symbol' ? anchor.data.symbol.location : anchor.data.uri;
	}
});

//#endregion

//#region Symbol context menu

registerAction2(class GoToDefinitionAction extends Action2 {

	static readonly id = 'chat.inlineSymbolAnchor.goToDefinition';

	constructor() {
		super({
			id: GoToDefinitionAction.id,
			title: {
				...nls.localize2('actions.goToDecl.label', "Go to Definition"),
				mnemonicTitle: nls.localize({ key: 'miGotoDefinition', comment: ['&& denotes a mnemonic'] }, "Go to &&Definition"),
			},
			menu: [MenuId.ChatInlineSymbolAnchorContext, MenuId.ChatInputSymbolAttachmentContext].map(id => ({
				id,
				group: '4_symbol_nav',
				order: 1.1,
				when: EditorContextKeys.hasDefinitionProvider,
			}))
		});
	}

	override async run(accessor: ServicesAccessor, location: Location): Promise<unknown> {
		const editorService = accessor.get(ICodeEditorService);
		const instantiationService = accessor.get(IInstantiationService);

		await openEditorWithSelection(editorService, location);

		const action = new DefinitionAction({ openToSide: false, openInPeek: false, muteMessage: true }, { title: { value: '', original: '' }, id: '', precondition: undefined });
		return instantiationService.invokeFunction(accessor => action.run(accessor));
	}
});

async function openEditorWithSelection(editorService: ICodeEditorService, location: Location) {
	await editorService.openCodeEditor({
		resource: location.uri, options: {
			selection: {
				startColumn: location.range.startColumn,
				startLineNumber: location.range.startLineNumber,
			}
		}
	}, null);
}

async function runGoToCommand(accessor: ServicesAccessor, command: string, location: Location) {
	const editorService = accessor.get(ICodeEditorService);
	const commandService = accessor.get(ICommandService);

	await openEditorWithSelection(editorService, location);

	return commandService.executeCommand(command);
}

registerAction2(class GoToTypeDefinitionsAction extends Action2 {

	static readonly id = 'chat.inlineSymbolAnchor.goToTypeDefinitions';

	constructor() {
		super({
			id: GoToTypeDefinitionsAction.id,
			title: {
				...nls.localize2('goToTypeDefinitions.label', "Go to Type Definitions"),
				mnemonicTitle: nls.localize({ key: 'miGotoTypeDefinition', comment: ['&& denotes a mnemonic'] }, "Go to &&Type Definitions"),
			},
			menu: [MenuId.ChatInlineSymbolAnchorContext, MenuId.ChatInputSymbolAttachmentContext].map(id => ({
				id,
				group: '4_symbol_nav',
				order: 1.1,
				when: EditorContextKeys.hasTypeDefinitionProvider,
			})),
		});
	}

	override async run(accessor: ServicesAccessor, location: Location): Promise<void> {
		await runGoToCommand(accessor, 'editor.action.goToTypeDefinition', location);
	}
});

registerAction2(class GoToImplementations extends Action2 {

	static readonly id = 'chat.inlineSymbolAnchor.goToImplementations';

	constructor() {
		super({
			id: GoToImplementations.id,
			title: {
				...nls.localize2('goToImplementations.label', "Go to Implementations"),
				mnemonicTitle: nls.localize({ key: 'miGotoImplementations', comment: ['&& denotes a mnemonic'] }, "Go to &&Implementations"),
			},
			menu: [MenuId.ChatInlineSymbolAnchorContext, MenuId.ChatInputSymbolAttachmentContext].map(id => ({
				id,
				group: '4_symbol_nav',
				order: 1.2,
				when: EditorContextKeys.hasImplementationProvider,
			})),
		});
	}

	override async run(accessor: ServicesAccessor, location: Location): Promise<void> {
		await runGoToCommand(accessor, 'editor.action.goToImplementation', location);
	}
});

registerAction2(class GoToReferencesAction extends Action2 {

	static readonly id = 'chat.inlineSymbolAnchor.goToReferences';

	constructor() {
		super({
			id: GoToReferencesAction.id,
			title: {
				...nls.localize2('goToReferences.label', "Go to References"),
				mnemonicTitle: nls.localize({ key: 'miGotoReference', comment: ['&& denotes a mnemonic'] }, "Go to &&References"),
			},
			menu: [MenuId.ChatInlineSymbolAnchorContext, MenuId.ChatInputSymbolAttachmentContext].map(id => ({
				id,
				group: '4_symbol_nav',
				order: 1.3,
				when: EditorContextKeys.hasReferenceProvider,
			})),
		});
	}

	override async run(accessor: ServicesAccessor, location: Location): Promise<void> {
		await runGoToCommand(accessor, 'editor.action.goToReferences', location);
	}
});

//#endregion

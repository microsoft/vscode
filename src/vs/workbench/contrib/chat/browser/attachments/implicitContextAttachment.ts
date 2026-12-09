/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { StandardMouseEvent } from '../../../../../base/browser/mouseEvent.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { IMarkdownString } from '../../../../../base/common/htmlContent.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { disposableTimeout } from '../../../../../base/common/async.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { basename, dirname, isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { isLocation, Location } from '../../../../../editor/common/languages.js';
import { IRange, Range } from '../../../../../editor/common/core/range.js';
import { getIconClasses } from '../../../../../editor/common/services/getIconClasses.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { localize } from '../../../../../nls.js';
import { getFlatContextMenuActions } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { IMenuService, MenuId } from '../../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { FileKind, IFileService } from '../../../../../platform/files/common/files.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IResourceLabel, ResourceLabels } from '../../../../browser/labels.js';
import { ResourceContextKey } from '../../../../common/contextkeys.js';
import { ChatContextIconPath, IChatRequestStringVariableEntry, IChatRequestVariableEntry, isStringImplicitContextValue, isStringVariableEntry, resolveChatContextIcon } from '../../common/attachments/chatVariableEntries.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { isDark } from '../../../../../platform/theme/common/theme.js';
import { IChatWidget } from '../chat.js';
import { ChatAttachmentModel } from './chatAttachmentModel.js';
import { IChatContextService } from '../contextContrib/chatContextService.js';
import { ChatImplicitContext, ChatImplicitContexts } from './chatImplicitContext.js';
import { IBrowserViewWorkbenchService } from '../../../browserView/common/browserView.js';
import { BrowserViewUri } from '../../../../../platform/browserView/common/browserViewUri.js';

export function isImplicitContextAlreadyAttached(attachments: readonly IChatRequestVariableEntry[], targetUri: URI | undefined, targetRange: IRange | undefined, targetHandle: number | undefined): boolean {
	return attachments.some(attachment => {
		if (targetHandle !== undefined) {
			return isStringVariableEntry(attachment)
				&& (attachment.handle === targetHandle || (targetUri !== undefined && isEqual(targetUri, attachment.uri)));
		}
		if (isStringVariableEntry(attachment)) {
			return false;
		}
		const attachmentUri = URI.isUri(attachment.value)
			? attachment.value
			: isLocation(attachment.value)
				? attachment.value.uri
				: undefined;
		const attachmentRange = isLocation(attachment.value) ? attachment.value.range : undefined;
		if (targetUri && attachmentUri && isEqual(targetUri, attachmentUri)) {
			return targetRange && attachmentRange
				? Range.equalsRange(targetRange, attachmentRange)
				: !targetRange && !attachmentRange;
		}
		return false;
	});
}

/**
 * Holds back updates that replace the implicit context chips while the mouse is pressed
 * on one of them. A press can itself change the implicit context, as when it brings focus
 * from another window and with it another active editor, and a chip that is replaced
 * between mouse down and mouse up never receives the click.
 */
export class ImplicitContextPressGuard extends Disposable {

	private readonly press = this._register(new MutableDisposable<DisposableStore>());
	private pendingUpdate: (() => void) | undefined;

	constructor(container: HTMLElement) {
		super();

		this._register(dom.addDisposableListener(container, dom.EventType.MOUSE_DOWN, e => {
			if (this.press.value || e.button !== 0 || !dom.isHTMLElement(e.target) || !e.target.closest('.chat-attached-context-attachment.implicit')) {
				return;
			}

			const press = this.press.value = new DisposableStore();
			const targetWindow = dom.getWindow(container);
			// The click follows the mouse up, so the update waits for both
			press.add(dom.addDisposableListener(targetWindow, dom.EventType.MOUSE_UP, () => press.add(disposableTimeout(() => this.release(), 0)), true));
			// A press that ends another way, such as in a context menu or a drag, may not be followed by a mouse up
			for (const type of [dom.EventType.CONTEXT_MENU, dom.EventType.DRAG_START]) {
				press.add(dom.addDisposableListener(targetWindow, type, () => this.release(), true));
			}
			press.add(dom.addDisposableListener(targetWindow, dom.EventType.BLUR, () => this.release()));
		}));
	}

	/**
	 * Runs the update now, or once the press has ended. Only the latest update of a press runs.
	 */
	runWhenReleased(update: () => void): void {
		if (this.press.value) {
			this.pendingUpdate = update;
		} else {
			update();
		}
	}

	private release(): void {
		this.press.clear();
		const update = this.pendingUpdate;
		this.pendingUpdate = undefined;
		update?.();
	}
}

export class ImplicitContextAttachmentWidget extends Disposable {

	private readonly renderDisposables = this._register(new DisposableStore());
	private renderedCount = 0;

	constructor(
		private readonly widgetRef: () => IChatWidget | undefined,
		private readonly isAttachmentAlreadyAttached: (targetUri: URI | undefined, targetRange: IRange | undefined, targetHandle: number | undefined) => boolean,
		private readonly attachment: ChatImplicitContexts,
		private readonly resourceLabels: ResourceLabels,
		private readonly attachmentModel: ChatAttachmentModel,
		private readonly domNode: HTMLElement,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@ILabelService private readonly labelService: ILabelService,
		@IMenuService private readonly menuService: IMenuService,
		@IFileService private readonly fileService: IFileService,
		@ILanguageService private readonly languageService: ILanguageService,
		@IModelService private readonly modelService: IModelService,
		@IHoverService private readonly hoverService: IHoverService,
		@IConfigurationService private readonly configService: IConfigurationService,
		@IChatContextService private readonly chatContextService: IChatContextService,
		@IBrowserViewWorkbenchService private readonly browserViewService: IBrowserViewWorkbenchService,
		@IThemeService private readonly themeService: IThemeService,
	) {
		super();

		this.render();

		// A light/dark icon must be reapplied when the color theme changes so the correct uri is used
		this._register(this.themeService.onDidColorThemeChange(() => {
			if (this._hasDualPathIcon()) {
				this.render();
			}
		}));
	}

	private _hasDualPathIcon(): boolean {
		return this.attachment.values.some(context => {
			const iconPath = context.iconPath;
			return !!iconPath && !ThemeIcon.isThemeIcon(iconPath) && !URI.isUri(iconPath);
		});
	}

	private render() {
		this.renderDisposables.clear();
		this.renderedCount = 0;

		for (const context of this.attachment.values) {
			const targetUri: URI | undefined = context.uri;
			const targetRange = isLocation(context.value) ? context.value.range : undefined;
			const targetHandle = isStringImplicitContextValue(context.value) ? context.value.handle : undefined;
			const currentlyAttached = this.isAttachmentAlreadyAttached(targetUri, targetRange, targetHandle);
			if (!currentlyAttached) {
				this.renderMainContext(context, context.isSelection);
				this.renderedCount++;
			}
		}
	}

	get hasRenderedContexts(): boolean {
		return this.renderedCount > 0;
	}

	private renderMainContext(context: ChatImplicitContext, isSelection?: boolean) {
		const contextNode = dom.$('.chat-attached-context-attachment.show-file-icons.implicit');
		this.domNode.appendChild(contextNode);
		contextNode.tabIndex = 0;

		contextNode.classList.toggle('disabled', !context.enabled);
		const file: URI | undefined = context.uri;
		const attachmentTypeName = file?.scheme === Schemas.vscodeNotebookCell ? localize('cell.lowercase', "cell") : localize('file.lowercase', "file");
		const contextLabel = context.name ?? (file ? basename(file) : localize('implicitContextFallback', "context"));

		const isSuggestedEnabled = this.configService.getValue('chat.implicitContext.suggestedContext');

		// Create toggle button BEFORE the label so it appears on the left
		if (isSuggestedEnabled) {
			if (!isSelection) {
				const buttonMsg = context.enabled
					? localize('disableImplicitContext', "Disable {0} context {1}", attachmentTypeName, contextLabel)
					: localize('addToContext', "Add {0} to context", contextLabel);
				const toggleButton = this.renderDisposables.add(new Button(contextNode, { supportIcons: true, title: buttonMsg }));
				toggleButton.icon = context.enabled ? Codicon.closeCompact : Codicon.addCompact;
				this.renderDisposables.add(toggleButton.onDidClick(async (e) => {
					e.stopPropagation();
					e.preventDefault();
					if (!context.enabled) {
						await this.convertToRegularAttachment(context);
					}
					this.currentContext(context).enabled = false;
				}));
			} else {
				const pinButtonMsg = localize('pinSelection', "Pin selection");
				const pinButton = this.renderDisposables.add(new Button(contextNode, { supportIcons: true, title: pinButtonMsg }));
				pinButton.icon = Codicon.pinned;
				this.renderDisposables.add(pinButton.onDidClick(async (e) => {
					e.stopPropagation();
					e.preventDefault();
					await this.pinSelection(context);
				}));
			}

			if (!context.enabled && isSelection) {
				contextNode.classList.remove('disabled');
			}

			this.renderDisposables.add(dom.addDisposableListener(contextNode, dom.EventType.CLICK, async (e) => {
				if (!context.enabled && !isSelection) {
					await this.convertToRegularAttachment(context);
				}
			}));

			this.renderDisposables.add(dom.addDisposableListener(contextNode, dom.EventType.KEY_DOWN, async (e) => {
				const event = new StandardKeyboardEvent(e);
				if (event.equals(KeyCode.Enter) || event.equals(KeyCode.Space)) {
					if (!context.enabled && !isSelection) {
						e.preventDefault();
						e.stopPropagation();
						await this.convertToRegularAttachment(context);
					}
				}
			}));
		} else {
			const buttonMsg = context.enabled ? localize('disable', "Disable current {0} context", attachmentTypeName) : localize('enable', "Enable current {0} context", attachmentTypeName);
			const toggleButton = this.renderDisposables.add(new Button(contextNode, { supportIcons: true, title: buttonMsg }));
			toggleButton.icon = context.enabled ? Codicon.eye : Codicon.eyeClosed;
			this.renderDisposables.add(toggleButton.onDidClick((e) => {
				e.stopPropagation(); // prevent it from triggering the click handler on the parent immediately after rerendering
				this.currentContext(context).enabled = !context.enabled;
			}));
		}

		const label = this.renderDisposables.add(this.resourceLabels.create(contextNode, { supportIcons: true }));

		let title: string | undefined;
		let markdownTooltip: IMarkdownString | undefined;
		if (isStringImplicitContextValue(context.value)) {
			markdownTooltip = context.value.tooltip;
			title = this.renderString(label, context.name, context.iconPath, context.value.resourceUri, markdownTooltip, localize('openFile', "Current file context"));
			contextNode.ariaLabel = localize('chat.implicitStringContext', "Suggested context, {0}", context.name);
		} else {
			title = this.renderResource(context.value, context.isSelection, context.enabled, label, contextNode);
		}

		if (markdownTooltip || title) {
			this.renderDisposables.add(this.hoverService.setupDelayedHover(contextNode, {
				content: markdownTooltip! ?? title!,
				appearance: { showPointer: true },
			}));
		}

		// Context menu
		const scopedContextKeyService = this.renderDisposables.add(this.contextKeyService.createScoped(contextNode));

		const resourceContextKey = this.renderDisposables.add(new ResourceContextKey(scopedContextKeyService, this.fileService, this.languageService, this.modelService));
		resourceContextKey.set(file);

		this.renderDisposables.add(dom.addDisposableListener(contextNode, dom.EventType.CONTEXT_MENU, async domEvent => {
			const event = new StandardMouseEvent(dom.getWindow(domEvent), domEvent);
			dom.EventHelper.stop(domEvent, true);

			this.contextMenuService.showContextMenu({
				contextKeyService: scopedContextKeyService,
				getAnchor: () => event,
				getActions: () => {
					const menu = this.menuService.getMenuActions(MenuId.ChatInputResourceAttachmentContext, scopedContextKeyService, { arg: file });
					return getFlatContextMenuActions(menu);
				},
			});
		}));
	}

	/**
	 * The context that stands in for the one a chip was rendered for. An update of the
	 * implicit context replaces its values, and one that happens during a press on the
	 * chip leaves the chip showing a value that is no longer part of the implicit context.
	 */
	private currentContext(context: ChatImplicitContext): ChatImplicitContext {
		const values = this.attachment.values;
		if (values.includes(context)) {
			return context;
		}
		return values.find(value => value.id === context.id && value.name === context.name && isEqual(value.uri, context.uri)) ?? context;
	}

	private renderString(resourceLabel: IResourceLabel, name: string, iconPath: ChatContextIconPath | undefined, resourceUri: URI | undefined, markdownTooltip: IMarkdownString | undefined, defaultTitle: string): string | undefined {
		// Don't set title if we have a markdown tooltip - the hover service will handle it
		const title = markdownTooltip ? undefined : defaultTitle;

		// Derive icon classes from resourceUri for file/folder theme icons
		if (iconPath && ThemeIcon.isThemeIcon(iconPath) && (ThemeIcon.isFile(iconPath) || ThemeIcon.isFolder(iconPath)) && resourceUri) {
			const fileKind = ThemeIcon.isFolder(iconPath) ? FileKind.FOLDER : FileKind.FILE;
			const iconClasses = getIconClasses(this.modelService, this.languageService, resourceUri, fileKind);
			resourceLabel.setLabel(name, undefined, { extraClasses: iconClasses, title });
		} else {
			const resolvedIcon = iconPath ? resolveChatContextIcon(iconPath, isDark(this.themeService.getColorTheme().type)) : undefined;
			resourceLabel.setLabel(name, undefined, { iconPath: resolvedIcon, title });
		}
		return title;
	}

	private renderResource(attachmentValue: Location | URI | undefined, isSelection: boolean, enabled: boolean, label: IResourceLabel, contextNode: HTMLElement): string | undefined {
		const file = URI.isUri(attachmentValue) ? attachmentValue : attachmentValue!.uri;
		const range = URI.isUri(attachmentValue) || !isSelection ? undefined : attachmentValue!.range;

		if (file.scheme === Schemas.vscodeBrowser) {
			return this.renderBrowserResource(file, label, contextNode);
		}

		const attachmentTypeName = file.scheme === Schemas.vscodeNotebookCell ? localize('cell.lowercase', "cell") : localize('file.lowercase', "file");

		const fileBasename = basename(file);
		const fileDirname = dirname(file);
		const friendlyName = `${fileBasename} ${fileDirname}`;
		const ariaLabel = range
			? localize('chat.implicitFileContextWithRange', "Suggested context, {0}, {1}, line {2} to line {3}", attachmentTypeName, friendlyName, range.startLineNumber, range.endLineNumber)
			: localize('chat.implicitFileContext', "Suggested context, {0}, {1}", attachmentTypeName, friendlyName);

		const uriLabel = this.labelService.getUriLabel(file, { relative: true });
		const currentFile = localize('openEditor', "Current {0} context", attachmentTypeName);
		const inactive = localize('enableHint', "Enable current {0} context", attachmentTypeName);
		const currentFileHint = enabled || isSelection ? currentFile : inactive;
		const title = `${currentFileHint}\n${uriLabel}`;

		label.setFile(file, {
			fileKind: FileKind.FILE,
			hidePath: true,
			range,
			title
		});
		contextNode.ariaLabel = ariaLabel;

		return title;
	}

	private renderBrowserResource(browserUri: URI, label: IResourceLabel, contextNode: HTMLElement): string | undefined {
		const id = BrowserViewUri.getId(browserUri);
		const input = id && this.browserViewService.getKnownBrowserViews().get(id);
		if (!input) {
			return undefined;
		}

		const update = () => {
			label.setLabel(input.getName(), undefined, { iconPath: Codicon.globe });
			contextNode.ariaLabel = localize('chat.implicitBrowserContext', "Suggested browser context, {0}", input.getName());
		};
		update();

		// Keep label in sync as the user navigates
		this.renderDisposables.add(input.onDidChangeLabel(() => update()));

		return input.getTitle();
	}

	private async convertToRegularAttachment(attachment: ChatImplicitContext): Promise<void> {
		if (!attachment.value) {
			return;
		}
		if (isStringImplicitContextValue(attachment.value)) {
			if (attachment.value.value === undefined) {
				await this.chatContextService.resolveChatContext(attachment.value);
			}
			const context: IChatRequestStringVariableEntry = {
				kind: 'string',
				value: attachment.value.value,
				id: attachment.id,
				name: attachment.name,
				iconPath: attachment.value.iconPath,
				modelDescription: attachment.modelDescription,
				uri: attachment.value.uri,
				resourceUri: attachment.value.resourceUri,
				tooltip: attachment.value.tooltip,
				commandId: attachment.value.commandId,
				handle: attachment.value.handle
			};
			this.attachmentModel.addContext(context);
		} else {
			const file = URI.isUri(attachment.value) ? attachment.value : attachment.value.uri;
			if (file.scheme === Schemas.vscodeNotebookCell && isLocation(attachment.value)) {
				this.attachmentModel.addFile(file, attachment.value.range);
			} else {
				this.attachmentModel.addFile(file);
			}
		}
		this.widgetRef()?.focusInput();
	}

	private async pinSelection(attachment: ChatImplicitContext): Promise<void> {
		// Pins the selection of the chip that was pressed: the implicit context
		// may have moved on to another editor by the time of the click.
		if (isLocation(attachment.value)) {
			await this.attachmentModel.addFile(attachment.value.uri, attachment.value.range);
		}
		this.widgetRef()?.focusInput();
	}
}

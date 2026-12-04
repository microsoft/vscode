/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { status } from '../../../../../base/browser/ui/aria/aria.js';
import * as dom from '../../../../../base/browser/dom.js';
import { CopyFeedback } from '../../../../../base/browser/ui/button/copyFeedback.js';
import { IActionRunner } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, markAsSingleton, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { ServicesAccessor } from '../../../../../editor/browser/editorExtensions.js';
import { localize, localize2 } from '../../../../../nls.js';
import { IActionViewItemService } from '../../../../../platform/actions/browser/actionViewItemService.js';
import { MenuEntryActionViewItem } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { Action2, MenuId, MenuItemAction, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { AMBIENT_AGENT_HOST_AUTHORITY, IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { buildOpenSessionLinkUri } from '../../../../../platform/agentHost/common/openSessionLink.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { EditorOpenSource } from '../../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { KeybindingsRegistry, KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IListService } from '../../../../../platform/list/browser/listService.js';
import { extractSelection } from '../../../../../platform/opener/common/opener.js';
import { IProgressService } from '../../../../../platform/progress/common/progress.js';
import { resolveCommandsContext } from '../../../../browser/parts/editor/editorCommandsContext.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { ActiveEditorContext, ResourceContextKey } from '../../../../common/contextkeys.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { OpenWithEditorPicker } from '../../../../services/editor/browser/openWithEditorPicker.js';
import { katexContainerClassName, katexContainerLatexAttributeName } from '../../../markdown/common/markedKatexExtension.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { IChatRequestViewModel, IChatResponseViewModel, isChatTreeItem, isRequestVM, isResponseVM } from '../../common/model/chatViewModel.js';
import { IChatWidgetService, isChatContextMenuActionContext, unwrapChatContextMenuActionContext } from '../chat.js';
import { CHAT_CATEGORY, stringifyItem } from './chatActions.js';
import { readChatTranscript } from './chatTranscript.js';
import { toPortableMarkdown } from '../widget/chatClipboard.js';
import { ChatEditorInput } from '../widgetHosts/editor/chatEditorInput.js';
import { IAgentHostUntitledProvisionalSessionService } from '../agentSessions/agentHost/agentHostUntitledProvisionalSessionService.js';
import { isUntitledChatSession } from '../../common/model/chatUri.js';

const CopyItemActionId = 'workbench.action.chat.copyItem';
const copyIconClasses = ThemeIcon.asClassNameArray(Codicon.copy);
const copiedIconClasses = ThemeIcon.asClassNameArray(Codicon.check);

async function getResponseToCopy(item: IChatResponseViewModel, progressService: IProgressService) {
	if (!item.model.isDeferred) {
		return item.model;
	}
	const model = item.session.model;
	return readChatTranscript(model, progressService, () => {
		const response = model.getRequests().find(request => request.id === item.requestId)?.response;
		if (!response) {
			throw new Error(localize('chat.copyResponse.unavailable', "This reply is no longer available to copy."));
		}
		return response;
	}, item.requestId);
}

export class ChatCopyActionViewItem extends MenuEntryActionViewItem {

	private readonly feedback = this._register(new CopyFeedback(copied => {
		this.copied = copied;
		this.renderCopiedState();
	}));
	private readonly actionRunnerListener = this._register(new MutableDisposable());
	private copied = false;

	override get actionRunner(): IActionRunner {
		return super.actionRunner;
	}

	override set actionRunner(actionRunner: IActionRunner) {
		super.actionRunner = actionRunner;
		this.bindActionRunner(actionRunner);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		this.bindActionRunner(super.actionRunner);

		if (!this.element || !this.label) {
			return;
		}

		this.element.classList.add('chat-copy-action');
		this.clearLabelIconClasses();
		this.label.style.backgroundImage = '';
		this.label.classList.remove('icon');
		this.label.textContent = '';
		this.label.setAttribute('aria-hidden', 'true');

		const iconContainer = dom.append(this.label, dom.$('.chat-copy-action-icons'));
		const copyIcon = dom.append(iconContainer, dom.$('.chat-copy-action-icon.chat-copy-action-icon-copy'));
		copyIcon.classList.add(...copyIconClasses);
		copyIcon.setAttribute('aria-hidden', 'true');

		const copiedIcon = dom.append(iconContainer, dom.$('.chat-copy-action-icon.chat-copy-action-icon-copied'));
		copiedIcon.classList.add(...copiedIconClasses);
		copiedIcon.setAttribute('aria-hidden', 'true');

		this.renderCopiedState();
	}

	protected override getTooltip(): string {
		return this.copied
			? localize('interactive.copyItem.copied', "Copied")
			: super.getTooltip();
	}

	protected override updateAriaLabel(): void {
		this.element?.setAttribute('aria-label', this.copied
			? localize('interactive.copyItem.copiedAriaLabel', "Copied")
			: localize('interactive.copyItem.ariaLabel', "Copy"));
	}

	protected override updateClass(): void {
		super.updateClass();
		this.clearLabelIconClasses();
		if (this.label) {
			this.label.style.backgroundImage = '';
			this.label.classList.remove('icon');
		}
	}

	private clearLabelIconClasses(): void {
		this.label?.classList.remove(...copyIconClasses, ...copiedIconClasses);
	}

	private renderCopiedState(): void {
		this.element?.classList.toggle('copied', this.copied);
		this.updateTooltip();
	}

	private bindActionRunner(actionRunner: IActionRunner): void {
		this.actionRunnerListener.value = actionRunner.onDidRun(e => {
			if (e.action !== this.action || e.error) {
				return;
			}

			this.feedback.show();
		});
	}
}

export class ChatCopyActionRendering extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'chat.copyActionRendering';

	constructor(
		@IActionViewItemService actionViewItemService: IActionViewItemService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();

		const disposable = this._register(actionViewItemService.register(MenuId.ChatMessageFooter, CopyItemActionId, (action, options) => {
			if (!(action instanceof MenuItemAction)) {
				return undefined;
			}

			return instantiationService.createInstance(ChatCopyActionViewItem, action, options);
		}));

		markAsSingleton(disposable);
	}
}

export class CopyChatSessionLinkAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.chat.copySessionLink',
			title: localize2('chat.copySessionLink', "Copy Link"),
			category: CHAT_CATEGORY,
			menu: {
				id: MenuId.EditorTitleContext,
				when: ContextKeyExpr.and(
					ChatContextKeys.enabled,
					ActiveEditorContext.isEqualTo(ChatEditorInput.EditorID),
					ContextKeyExpr.regex(ResourceContextKey.Scheme.key, /^(agent-host-|remote-)/),
				),
				group: '1_cutcopypaste',
			},
		});
	}

	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const context = resolveCommandsContext(args, accessor.get(IEditorService), accessor.get(IEditorGroupsService), accessor.get(IListService));
		const connectionsService = accessor.get(IAgentHostConnectionsService);
		const provisionalService = accessor.get(IAgentHostUntitledProvisionalSessionService);
		const clipboardService = accessor.get(IClipboardService);
		const links = await Promise.all(context.groupedEditors.flatMap(group => group.editors)
			.filter((editor): editor is ChatEditorInput => editor instanceof ChatEditorInput)
			.map(async editor => {
				const resource = editor.sessionResource;
				const identity = resource && connectionsService.resolveSessionResourceIdentity(resource);
				if (!resource || !identity) {
					throw new Error(localize('chat.copySessionLink.unavailable', "This chat does not have an Agent Host session link."));
				}
				const provisionalBackend = identity.connectionAuthority === AMBIENT_AGENT_HOST_AUTHORITY
					? await provisionalService.waitForPending(resource)
					: undefined;
				const backend = provisionalBackend ?? identity.backendSession;
				if (isUntitledChatSession(backend)) {
					throw new Error(localize('chat.copySessionLink.notCreated', "Send a message in this chat before copying its link."));
				}
				return buildOpenSessionLinkUri(backend, resource.fragment || undefined, undefined, identity.connectionAuthority);
			}));
		if (links.length) {
			await clipboardService.writeText([...new Set(links)].join('\n'));
			status(localize('chat.copySessionLink.status', "Chat link copied to clipboard"));
		}
	}
}

export function registerChatCopyActions() {
	const store = new DisposableStore();
	store.add(registerAction2(CopyChatSessionLinkAction));

	// A plain paste in the chat input may become Markdown or an attachment, so
	// keep the usual "paste without formatting" chord for verbatim text.
	store.add(KeybindingsRegistry.registerKeybindingRule({
		id: 'editor.action.pasteAsText',
		weight: KeybindingWeight.WorkbenchContrib,
		primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyV,
		when: ChatContextKeys.inputHasFocus,
	}));

	store.add(registerAction2(class OpenLinkWithAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.chat.openLinkWith',
				title: localize2('chat.openLinkWith', "Open With..."),
				f1: false,
				category: CHAT_CATEGORY,
				menu: {
					id: MenuId.ChatContext,
					when: ChatContextKeys.contextMenuHasAvailableEditors,
					group: '0_link',
					order: 1,
				},
			});
		}

		async run(accessor: ServicesAccessor, context: unknown) {
			if (!isChatContextMenuActionContext(context) || !context.linkTarget) {
				return;
			}

			const editorService = accessor.get(IEditorService);
			const editorPicker = accessor.get(IInstantiationService).createInstance(OpenWithEditorPicker);
			const { uri: resource, selection } = extractSelection(URI.parse(context.linkTarget));
			const options = await editorPicker.pick({
				resource,
				options: {
					source: EditorOpenSource.USER,
					selection,
				},
			});
			if (!options) {
				return;
			}

			return editorService.openEditor({ resource, options });
		}
	}));

	store.add(registerAction2(class CopyAllAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.chat.copyAll',
				title: localize2('interactive.copyAll.label', "Copy All"),
				f1: false,
				category: CHAT_CATEGORY,
				menu: {
					id: MenuId.ChatContext,
					when: ChatContextKeys.responseIsFiltered.negate(),
					group: 'copy',
				}
			});
		}

		async run(accessor: ServicesAccessor, context?: unknown) {
			const clipboardService = accessor.get(IClipboardService);
			const chatWidgetService = accessor.get(IChatWidgetService);
			context = unwrapChatContextMenuActionContext(context);
			const widget = ((isRequestVM(context) || isResponseVM(context)) && chatWidgetService.getWidgetBySessionResource(context.sessionResource)) || chatWidgetService.lastFocusedWidget;
			const viewModel = widget?.viewModel;
			if (viewModel) {
				const sessionAsText = await readChatTranscript(viewModel.model, accessor.get(IProgressService), () => {
					if (widget?.viewModel !== viewModel) {
						throw new CancellationError();
					}
					return viewModel.getItems()
						.filter((item): item is (IChatRequestViewModel | IChatResponseViewModel) => isRequestVM(item) || (isResponseVM(item) && !item.errorDetails?.responseIsFiltered))
						.map(item => stringifyItem(item))
						.join('\n\n');
				});
				if (sessionAsText) {
					await clipboardService.writeText(toPortableMarkdown(sessionAsText));
				}
			}
		}
	}));

	store.add(registerAction2(class CopyItemAction extends Action2 {
		constructor() {
			super({
				id: CopyItemActionId,
				title: localize2('interactive.copyItem.label', "Copy"),
				f1: false,
				category: CHAT_CATEGORY,
				icon: Codicon.copy,
				menu: [
					{
						id: MenuId.ChatContext,
						when: ChatContextKeys.responseIsFiltered.negate(),
						group: 'copy',
					},
					{
						id: MenuId.ChatMessageFooter,
						group: 'navigation',
						order: 1,
						when: ContextKeyExpr.and(ChatContextKeys.isResponse, ChatContextKeys.responseIsFiltered.negate()),
					}
				]
			});
		}

		async run(accessor: ServicesAccessor, ...args: unknown[]) {
			const chatWidgetService = accessor.get(IChatWidgetService);
			const clipboardService = accessor.get(IClipboardService);

			const widget = chatWidgetService.lastFocusedWidget;
			let item = unwrapChatContextMenuActionContext(args[0]);
			if (!isChatTreeItem(item)) {
				item = widget?.getFocus();
				if (!item) {
					return;
				}
			}

			// If there is a text selection, and focus is inside the widget, copy the selected text.
			// Otherwise, context menu with no selection -> copy the full item
			const nativeSelection = dom.getActiveWindow().getSelection();
			const selectedText = nativeSelection?.toString();
			if (widget && selectedText && selectedText.length > 0 && dom.isAncestor(dom.getActiveElement(), widget.domNode)) {
				await clipboardService.writeText(selectedText);
				return;
			}

			if (!isRequestVM(item) && !isResponseVM(item)) {
				return;
			}

			const response = isResponseVM(item) ? await getResponseToCopy(item, accessor.get(IProgressService)) : undefined;
			if (response?.result?.errorDetails?.responseIsFiltered) {
				return;
			}
			const text = response ? response.response.toString() : stringifyItem(item, false);
			await clipboardService.writeText(toPortableMarkdown(text));
		}
	}));

	store.add(registerAction2(class CopyFinalResponseAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.chat.copyFinalResponse',
				title: localize2('interactive.copyFinalResponse.label', "Copy Final Response"),
				f1: false,
				category: CHAT_CATEGORY,
				menu: {
					id: MenuId.ChatContext,
					when: ContextKeyExpr.and(ChatContextKeys.isResponse, ChatContextKeys.responseIsFiltered.negate()),
					group: 'copy',
				}
			});
		}

		async run(accessor: ServicesAccessor, ...args: unknown[]) {
			const chatWidgetService = accessor.get(IChatWidgetService);
			const clipboardService = accessor.get(IClipboardService);

			const widget = chatWidgetService.lastFocusedWidget;
			let item = unwrapChatContextMenuActionContext(args[0]);
			if (!isChatTreeItem(item)) {
				item = widget?.getFocus();
				if (!item) {
					return;
				}
			}

			if (!isResponseVM(item)) {
				return;
			}

			const response = await getResponseToCopy(item, accessor.get(IProgressService));
			const text = !response.result?.errorDetails?.responseIsFiltered && response.response.getFinalResponse();
			if (text) {
				await clipboardService.writeText(toPortableMarkdown(text));
			}
		}
	}));

	store.add(registerAction2(class CopyKatexMathSourceAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.chat.copyKatexMathSource',
				title: localize2('chat.copyKatexMathSource.label', "Copy Math Source"),
				f1: false,
				category: CHAT_CATEGORY,
				menu: {
					id: MenuId.ChatContext,
					group: 'copy',
					when: ChatContextKeys.isKatexMathElement,
				}
			});
		}

		async run(accessor: ServicesAccessor, ...args: unknown[]) {
			const chatWidgetService = accessor.get(IChatWidgetService);
			const clipboardService = accessor.get(IClipboardService);

			const widget = chatWidgetService.lastFocusedWidget;
			let item = unwrapChatContextMenuActionContext(args[0]);
			if (!isChatTreeItem(item)) {
				item = widget?.getFocus();
				if (!item) {
					return;
				}
			}

			// Try to find a KaTeX element from the selection or active element
			let selectedElement: Node | null = null;

			// If there is a selection, and focus is inside the widget, extract the inner KaTeX element.
			const activeElement = dom.getActiveElement();
			const nativeSelection = dom.getActiveWindow().getSelection();
			if (widget && nativeSelection && nativeSelection.rangeCount > 0 && dom.isAncestor(activeElement, widget.domNode)) {
				const range = nativeSelection.getRangeAt(0);
				selectedElement = range.commonAncestorContainer;

				// If it's a text node, get its parent element
				if (selectedElement.nodeType === Node.TEXT_NODE) {
					selectedElement = selectedElement.parentElement;
				}
			}

			// Otherwise, fallback to querying from the active element
			if (!selectedElement) {
				// eslint-disable-next-line eslint-js/no-restricted-syntax
				selectedElement = activeElement?.querySelector(`.${katexContainerClassName}`) ?? null;
			}

			// Extract the LaTeX source from the annotation element
			const katexElement = dom.isHTMLElement(selectedElement) ? selectedElement.closest(`.${katexContainerClassName}`) : null;
			const latexSource = katexElement?.getAttribute(katexContainerLatexAttributeName) || '';
			if (latexSource) {
				await clipboardService.writeText(latexSource);
			}
		}
	}));
	return store;
}

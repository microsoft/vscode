/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../base/browser/dom.js';
import { IRenderedMarkdown, MarkdownRenderOptions } from '../../../../../../base/browser/markdownRenderer.js';
import { EventType as TouchEventType } from '../../../../../../base/browser/touch.js';
import { Button, ButtonWithDropdown, IButton, IButtonOptions } from '../../../../../../base/browser/ui/button/button.js';
import { DomScrollableElement } from '../../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { Action, Separator } from '../../../../../../base/common/actions.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { IMarkdownString, MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { ScrollbarVisibility } from '../../../../../../base/common/scrollable.js';
import type { ThemeIcon } from '../../../../../../base/common/themables.js';
import { localize } from '../../../../../../nls.js';
import { MenuWorkbenchToolBar } from '../../../../../../platform/actions/browser/toolbar.js';
import { MenuId } from '../../../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../../../platform/instantiation/common/serviceCollection.js';
import { IMarkdownRendererService } from '../../../../../../platform/markdown/browser/markdownRenderer.js';
import { defaultButtonStyles } from '../../../../../../platform/theme/browser/defaultStyles.js';
import { chatCardButtonStyles } from '../chatCard.js';
import { IRenderFileWidgetsOptions, renderFileWidgets } from './chatInlineAnchorWidget.js';
import { IChatContentPartRenderContext } from './chatContentParts.js';
import { IChatMarkdownAnchorService } from './chatMarkdownAnchorService.js';
import { ChatMarkdownContentPart, IChatMarkdownContentPartOptions } from './chatMarkdownContentPart.js';
import { renderSubagentChatLinks } from './chatSubagentOpenChat.js';
import './media/chatConfirmationWidget.css';

export interface IChatConfirmationButton<T> {
	label: string;
	isSecondary?: boolean;
	tooltip?: string;
	data: T;
	disabled?: boolean;
	readonly onDidChangeDisablement?: Event<boolean>;
	moreActions?: (IChatConfirmationButton<T> | Separator)[];
}

export interface IChatConfirmationButtonClickEvent<T> {
	readonly button: IChatConfirmationButton<T>;
	/**
	 * True when the click originated from a touch tap (vs. mouse/keyboard/programmatic).
	 * Callers that restore focus after confirmation (e.g. to the chat input) should
	 * skip that behavior when this is true to avoid popping the on-screen keyboard on mobile.
	 */
	readonly isTouchClick: boolean;
}

export interface IChatConfirmationWidgetOptions<T> {
	title: string | IMarkdownString;
	message: string | IMarkdownString;
	subtitle?: string | IMarkdownString;
	buttons: IChatConfirmationButton<T>[];
	toolbarData?: { arg: unknown; partType: string; partSource?: string };
}

export interface IChatQueryTitlePartOptions {
	readonly markdownRenderOptions?: MarkdownRenderOptions;
	readonly renderFileWidgets?: boolean;
	readonly parentSessionResource?: string;
}

export class ChatQueryTitlePart extends Disposable {
	private readonly _onDidChangeHeight = this._register(new Emitter<void>());
	public readonly onDidChangeHeight = this._onDidChangeHeight.event;
	private readonly _renderedTitle = this._register(new MutableDisposable<IRenderedMarkdown>());
	private readonly _fileWidgetStore = this._register(new DisposableStore());

	public get title() {
		return this._title;
	}

	public set title(value: string | IMarkdownString) {
		this._title = value;

		const next = this.renderTitle(value);

		const previousEl = this._renderedTitle.value?.element;
		if (previousEl?.parentElement) {
			previousEl.replaceWith(next.element);
		} else {
			this.element.appendChild(next.element); // unreachable?
		}

		this._renderedTitle.value = next;
	}

	constructor(
		private readonly element: HTMLElement,
		private _title: IMarkdownString | string,
		subtitle: string | IMarkdownString | undefined,
		private readonly options: IChatQueryTitlePartOptions | undefined,
		@IMarkdownRendererService private readonly _renderer: IMarkdownRendererService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IChatMarkdownAnchorService private readonly _chatMarkdownAnchorService: IChatMarkdownAnchorService,
	) {
		super();

		element.classList.add('chat-query-title-part');

		this._renderedTitle.value = this.renderTitle(_title);
		element.append(this._renderedTitle.value.element);
		if (subtitle) {
			const str = this.toMdString(subtitle);
			const renderedTitle = this._register(_renderer.render(str, this.getRenderOptions()));
			const wrapper = document.createElement('small');
			wrapper.appendChild(renderedTitle.element);
			element.append(wrapper);
		}
	}

	private toMdString(value: string | IMarkdownString) {
		if (typeof value === 'string') {
			return new MarkdownString('', { supportThemeIcons: true }).appendText(value);
		} else {
			return new MarkdownString(value.value, { supportThemeIcons: true, isTrusted: value.isTrusted });
		}
	}

	private renderTitle(value: IMarkdownString | string): IRenderedMarkdown {
		this._fileWidgetStore.clear();
		const markdown = this.toMdString(value);
		// Literal titles need no parsing, except for Markdown's automatic links and paragraph breaks.
		if (typeof value === 'string' && markdown.value.length <= 100_000 && !/(?:[a-z][a-z0-9+.-]*:\/\/|www\.|@|[\r\n&])/i.test(value)) {
			const element = dom.$('div.rendered-markdown');
			if (value) {
				element.appendChild(dom.$('p', undefined, value.replace(/[ \t]/g, '\u00a0')));
			}
			return { element, dispose: () => { } };
		}
		const renderedTitle = this._renderer.render(markdown, this.getRenderOptions());
		if (this.options?.parentSessionResource) {
			this._fileWidgetStore.add(renderSubagentChatLinks(renderedTitle.element, this.options.parentSessionResource, this._instantiationService));
		}
		if (this.options?.renderFileWidgets) {
			renderFileWidgets(renderedTitle.element, this._instantiationService, this._chatMarkdownAnchorService, this._fileWidgetStore);
		}
		return renderedTitle;
	}

	private getRenderOptions(): MarkdownRenderOptions {
		return {
			...this.options?.markdownRenderOptions,
			asyncRenderCallback: () => this._onDidChangeHeight.fire(),
		};
	}
}

abstract class BaseSimpleChatConfirmationWidget<T> extends Disposable {
	private _onDidClick = this._register(new Emitter<IChatConfirmationButtonClickEvent<T>>());
	get onDidClick(): Event<IChatConfirmationButtonClickEvent<T>> { return this._onDidClick.event; }

	private _domNode: HTMLElement;
	get domNode(): HTMLElement {
		return this._domNode;
	}

	setShowButtons(showButton: boolean): void {
		this.domNode.classList.toggle('hideButtons', !showButton);
	}

	private readonly messageElement: HTMLElement;
	private readonly messageScrollable: DomScrollableElement;
	private readonly messageContentDisposables = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		protected readonly context: IChatContentPartRenderContext,
		options: IChatConfirmationWidgetOptions<T>,
		@IInstantiationService protected readonly instantiationService: IInstantiationService,
		@IMarkdownRendererService protected readonly _markdownRendererService: IMarkdownRendererService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();

		const { title, subtitle, message, buttons } = options;

		const elements = dom.h('.chat-confirmation-widget-container@container', [
			dom.h('.chat-confirmation-widget@root', [
				dom.h('.chat-confirmation-widget-title@title'),
				dom.h('.chat-confirmation-widget-message-container', [
					dom.h('.chat-confirmation-widget-message@message'),
					dom.h('.chat-buttons-container@buttonsContainer', [
						dom.h('.chat-buttons@buttons'),
						dom.h('.chat-toolbar@toolbar'),
					]),
				]),
			]),
		]);
		configureAccessibilityContainer(elements.container, title, message);
		this._domNode = elements.root;

		this._register(instantiationService.createInstance(
			ChatQueryTitlePart,
			elements.title,
			title,
			subtitle,
			undefined,
		));

		this.messageElement = elements.message;
		const messageParent = this.messageElement.parentElement;
		const messageNextSibling = this.messageElement.nextSibling;
		this.messageScrollable = this._register(new DomScrollableElement(this.messageElement, {
			vertical: ScrollbarVisibility.Auto,
			horizontal: ScrollbarVisibility.Hidden,
			consumeMouseWheelIfScrollbarIsNeeded: true,
		}));
		this.messageScrollable.getDomNode().classList.add('chat-confirmation-widget-message-scrollable');
		messageParent?.insertBefore(this.messageScrollable.getDomNode(), messageNextSibling);
		const messageResizeObserver = this._register(new dom.DisposableResizeObserver('BaseSimpleChatConfirmationWidget.message', () => this.messageScrollable.scanDomNode()));
		this._register(messageResizeObserver.observe(this.messageElement));
		this._register(messageResizeObserver.observe(this.messageScrollable.getDomNode()));

		// Create buttons
		buttons.forEach(buttonData => {
			const buttonOptions: IButtonOptions = { ...defaultButtonStyles, small: true, secondary: buttonData.isSecondary, title: buttonData.tooltip, disabled: buttonData.disabled };

			let button: IButton;
			if (buttonData.moreActions?.some(action => !(action instanceof Separator))) {
				button = new ButtonWithDropdown(elements.buttons, {
					...buttonOptions,
					contextMenuProvider: contextMenuService,
					addPrimaryActionToDropdown: false,
					actions: buttonData.moreActions.map(action => {
						if (action instanceof Separator) {
							return action;
						}
						return this._register(new Action(
							action.label,
							action.label,
							undefined,
							!action.disabled,
							() => {
								this._onDidClick.fire({ button: action, isTouchClick: false });
								return Promise.resolve();
							},
						));
					}),
				});
			} else {
				button = new Button(elements.buttons, buttonOptions);
			}

			this._register(button);
			button.label = buttonData.label;
			this._register(button.onDidClick(event => this._onDidClick.fire({ button: buttonData, isTouchClick: !!event && event.type === TouchEventType.Tap })));
			if (buttonData.onDidChangeDisablement) {
				this._register(buttonData.onDidChangeDisablement(disabled => button.enabled = !disabled));
			}
		});

		// Create toolbar if actions are provided
		if (options?.toolbarData) {
			const overlay = contextKeyService.createOverlay([
				['chatConfirmationPartType', options.toolbarData.partType],
				['chatConfirmationPartSource', options.toolbarData.partSource],
			]);
			const nestedInsta = this._register(instantiationService.createChild(new ServiceCollection([IContextKeyService, overlay])));
			this._register(nestedInsta.createInstance(
				MenuWorkbenchToolBar,
				elements.toolbar,
				MenuId.ChatConfirmationMenu,
				{
					// buttonConfigProvider: () => ({ showLabel: false, showIcon: true }),
					menuOptions: {
						arg: options.toolbarData.arg,
						shouldForwardArgs: true,
					}
				}
			));
		}
	}

	protected renderMessage(element: HTMLElement): void {
		const store = new DisposableStore();
		const messageContentResizeObserver = store.add(new dom.DisposableResizeObserver('BaseSimpleChatConfirmationWidget.messageContent', () => this.messageScrollable.scanDomNode()));
		store.add(messageContentResizeObserver.observe(element));
		this.messageContentDisposables.value = store;
		this.messageElement.append(element);
		this.messageScrollable.scanDomNode();
	}
}

/** @deprecated Use ChatConfirmationWidget instead */
export class SimpleChatConfirmationWidget<T> extends BaseSimpleChatConfirmationWidget<T> {
	private _renderedMessage: HTMLElement | undefined;

	constructor(
		context: IChatContentPartRenderContext,
		options: IChatConfirmationWidgetOptions<T>,
		@IInstantiationService instantiationService: IInstantiationService,
		@IMarkdownRendererService markdownRendererService: IMarkdownRendererService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super(context, options, instantiationService, markdownRendererService, contextMenuService, contextKeyService);
		this.updateMessage(options.message);
	}

	public updateMessage(message: string | IMarkdownString): void {
		this._renderedMessage?.remove();
		const renderedMessage = this._register(this._markdownRendererService.render(
			typeof message === 'string' ? new MarkdownString(message) : message,
		));
		this.renderMessage(renderedMessage.element);
		this._renderedMessage = renderedMessage.element;
	}
}

export interface IChatConfirmationWidget2Options<T> {
	title: string | IMarkdownString;
	message: string | IMarkdownString | HTMLElement;
	/** Plain text that describes an element `message` in the accessible label, instead of its text content. */
	messageAriaLabel?: string;
	icon?: ThemeIcon;
	subtitle?: string | IMarkdownString;
	footerBanner?: HTMLElement;
	/** Interactive content, such as an optional input, shown above the buttons. Unlike the footer banner, it is not a live region. */
	additionalContent?: HTMLElement;
	buttons: IChatConfirmationButton<T>[];
	toolbarData?: { arg: unknown; partType: string; partSource?: string };
	fileWidgetOptions?: IRenderFileWidgetsOptions;
}

abstract class BaseChatConfirmationWidget<T> extends Disposable {
	private _onDidClick = this._register(new Emitter<IChatConfirmationButtonClickEvent<T>>());
	get onDidClick(): Event<IChatConfirmationButtonClickEvent<T>> { return this._onDidClick.event; }

	private _domNode: HTMLElement;
	get domNode(): HTMLElement {
		return this._domNode;
	}

	private _buttonsDomNode: HTMLElement;
	private _buttons: { readonly data: IChatConfirmationButton<T>; readonly widget: IButton }[] = [];
	private readonly _hostedButtons = this._register(new MutableDisposable());

	setShowButtons(showButton: boolean): void {
		this.domNode.classList.toggle('hideButtons', !showButton);
	}

	runPrimaryAction(): void {
		const primary = this._buttons[0];
		if (primary?.widget.enabled) {
			this._onDidClick.fire({ button: primary.data, isTouchClick: false });
		}
	}

	private readonly messageElement: HTMLElement;
	private readonly messageScrollable: DomScrollableElement;
	private readonly messageContentDisposables = this._register(new MutableDisposable<DisposableStore>());
	private readonly markdownContentPart = this._register(new MutableDisposable<ChatMarkdownContentPart>());
	private readonly fileWidgetOptions: IRenderFileWidgetsOptions | undefined;

	public get codeblocksPartId() {
		return this.markdownContentPart.value?.codeblocksPartId;
	}

	public get codeblocks() {
		return this.markdownContentPart.value?.codeblocks;
	}

	constructor(
		protected readonly _context: IChatContentPartRenderContext,
		options: IChatConfirmationWidget2Options<T>,
		@IInstantiationService protected readonly instantiationService: IInstantiationService,
		@IMarkdownRendererService protected readonly markdownRendererService: IMarkdownRendererService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IChatMarkdownAnchorService private readonly chatMarkdownAnchorService: IChatMarkdownAnchorService,
	) {
		super();

		const { title, subtitle, message, buttons, icon, footerBanner, additionalContent } = options;
		this.fileWidgetOptions = options.fileWidgetOptions;

		const elements = dom.h('.chat-confirmation-widget-container@container', [
			dom.h('.chat-confirmation-widget2@root', [
				dom.h('.chat-confirmation-widget-title', [
					dom.h('.chat-title@title'),
					dom.h('.chat-toolbar-container@buttonsContainer', [
						dom.h('.chat-toolbar@toolbar'),
					]),
				]),
				dom.h('.chat-confirmation-widget-message@message'),
				dom.h('.chat-confirmation-widget-buttons@buttonsRow', [
					dom.h('.chat-buttons@buttons'),
				]),
			]),]);

		configureAccessibilityContainer(elements.container, title, options.messageAriaLabel ?? message, footerBanner);
		this._domNode = elements.root;
		this._buttonsDomNode = elements.buttons;
		if (this._context.confirmationButtonsHost) {
			dom.hide(elements.buttonsRow);
		}

		this._register(instantiationService.createInstance(
			ChatQueryTitlePart,
			elements.title,
			new MarkdownString(icon ? `$(${icon.id}) ${typeof title === 'string' ? title : title.value}` : typeof title === 'string' ? title : title.value),
			subtitle,
			undefined,
		));

		this.messageElement = elements.message;
		const messageParent = this.messageElement.parentElement;
		const messageNextSibling = this.messageElement.nextSibling;
		this.messageScrollable = this._register(new DomScrollableElement(this.messageElement, {
			vertical: ScrollbarVisibility.Auto,
			horizontal: ScrollbarVisibility.Hidden,
			consumeMouseWheelIfScrollbarIsNeeded: true,
		}));
		this.messageScrollable.getDomNode().classList.add('chat-confirmation-widget-message-scrollable');
		messageParent?.insertBefore(this.messageScrollable.getDomNode(), messageNextSibling);
		const messageResizeObserver = this._register(new dom.DisposableResizeObserver('BaseChatConfirmationWidget.message', () => this.messageScrollable.scanDomNode()));
		this._register(messageResizeObserver.observe(this.messageElement));
		this._register(messageResizeObserver.observe(this.messageScrollable.getDomNode()));

		if (footerBanner) {
			this.messageScrollable.getDomNode().insertAdjacentElement('afterend', footerBanner);
			if (!footerBanner.hasAttribute('aria-live')) {
				footerBanner.setAttribute('aria-live', 'polite');
			}
		}
		if (additionalContent) {
			(footerBanner ?? this.messageScrollable.getDomNode()).insertAdjacentElement('afterend', additionalContent);
		}

		this.updateButtons(buttons);

		// Create toolbar if actions are provided
		if (options?.toolbarData) {
			const overlay = contextKeyService.createOverlay([
				['chatConfirmationPartType', options.toolbarData.partType],
				['chatConfirmationPartSource', options.toolbarData.partSource],
			]);
			const nestedInsta = this._register(instantiationService.createChild(new ServiceCollection([IContextKeyService, overlay])));
			this._register(nestedInsta.createInstance(
				MenuWorkbenchToolBar,
				elements.toolbar,
				MenuId.ChatConfirmationMenu,
				{
					// buttonConfigProvider: () => ({ showLabel: false, showIcon: true }),
					menuOptions: {
						arg: options.toolbarData.arg,
						shouldForwardArgs: true,
					}
				}
			));
		}
	}

	updateButtons(buttons: IChatConfirmationButton<T>[]) {
		const focusedButton = this._buttons.find(button => button.widget.hasFocus());
		const focusedDropdown = focusedButton?.widget instanceof ButtonWithDropdown && focusedButton.widget.dropdownButton.hasFocus();
		this._buttons = [];
		this._hostedButtons.clear();

		while (this._buttonsDomNode.children.length > 0) {
			this._buttonsDomNode.children[0].remove();
		}

		const host = this._context.confirmationButtonsHost;
		for (const buttonData of buttons) {
			// Next to a host's own actions, secondary buttons recede so the primary action stands out.
			const quiet = !!host && !!buttonData.isSecondary;
			const buttonOptions: IButtonOptions = { ...(quiet ? chatCardButtonStyles : defaultButtonStyles), small: true, secondary: buttonData.isSecondary, title: buttonData.tooltip, disabled: buttonData.disabled };

			let button: IButton;
			if (buttonData.moreActions?.some(action => !(action instanceof Separator))) {
				button = new ButtonWithDropdown(this._buttonsDomNode, {
					...buttonOptions,
					contextMenuProvider: this.contextMenuService,
					addPrimaryActionToDropdown: false,
					actions: buttonData.moreActions.map(action => {
						if (action instanceof Separator) {
							return action;
						}
						return this._register(new Action(
							action.label,
							action.label,
							undefined,
							!action.disabled,
							() => {
								this._onDidClick.fire({ button: action, isTouchClick: false });
								return Promise.resolve();
							},
						));
					}),
				});
			} else {
				button = new Button(this._buttonsDomNode, buttonOptions);
			}

			this._register(button);
			button.element.classList.toggle('chat-card-quiet-button', quiet);
			this._buttons.push({ data: buttonData, widget: button });
			button.label = buttonData.label;
			this._register(button.onDidClick(event => this._onDidClick.fire({ button: buttonData, isTouchClick: !!event && event.type === TouchEventType.Tap })));
			if (buttonData.onDidChangeDisablement) {
				this._register(buttonData.onDidChangeDisablement(disabled => button.enabled = !disabled));
			}
		}

		if (host) {
			this._hostedButtons.value = host.showButtons(this._buttons.map(button => button.widget.element));
		}

		const buttonToFocus = focusedButton && this._buttons.find(button => button.data.label === focusedButton.data.label)?.widget;
		if (focusedDropdown && buttonToFocus instanceof ButtonWithDropdown) {
			buttonToFocus.dropdownButton.focus();
		} else {
			buttonToFocus?.focus();
		}
	}

	protected renderMessage(element: HTMLElement | IMarkdownString | string): void {
		this.markdownContentPart.clear();
		this.messageElement.classList.toggle('chat-confirmation-widget-message-has-terminal', dom.isHTMLElement(element) && element.classList.contains('chat-confirmation-message-terminal'));

		if (!dom.isHTMLElement(element)) {
			const part = this._register(this.instantiationService.createInstance(ChatMarkdownContentPart,
				{
					kind: 'markdownContent',
					content: typeof element === 'string' ? new MarkdownString().appendMarkdown(element) : element
				},
				this._context,
				this._context.editorPool,
				false,
				this._context.codeBlockStartIndex,
				this.markdownRendererService,
				undefined,
				() => this._context.currentWidth.get(),
				{
					allowInlineDiffs: true,
					horizontalPadding: 6,
				} satisfies IChatMarkdownContentPartOptions,
			));
			renderFileWidgets(part.domNode, this.instantiationService, this.chatMarkdownAnchorService, this._store, this.fileWidgetOptions);

			this.markdownContentPart.value = part;
			element = part.domNode;
		}

		dom.clearNode(this.messageElement);
		const store = new DisposableStore();
		const messageContentResizeObserver = store.add(new dom.DisposableResizeObserver('BaseChatConfirmationWidget.messageContent', () => this.messageScrollable.scanDomNode()));
		store.add(messageContentResizeObserver.observe(element));
		if (this.markdownContentPart.value) {
			store.add(this.markdownContentPart.value.onDidChangeHeight(() => this.messageScrollable.scanDomNode()));
		}
		this.messageContentDisposables.value = store;
		this.messageElement.append(element);
		this.messageScrollable.scanDomNode();
	}
}
export class ChatConfirmationWidget<T> extends BaseChatConfirmationWidget<T> {
	private _renderedMessage: HTMLElement | undefined;

	constructor(
		context: IChatContentPartRenderContext,
		options: IChatConfirmationWidget2Options<T>,
		@IInstantiationService instantiationService: IInstantiationService,
		@IMarkdownRendererService markdownRendererService: IMarkdownRendererService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IChatMarkdownAnchorService chatMarkdownAnchorService: IChatMarkdownAnchorService,
	) {
		super(context, options, instantiationService, markdownRendererService, contextMenuService, contextKeyService, chatMarkdownAnchorService);
		this.renderMessage(options.message);
	}

	public updateMessage(message: string | IMarkdownString): void {
		this._renderedMessage?.remove();
		const renderedMessage = this._register(this.markdownRendererService.render(
			typeof message === 'string' ? new MarkdownString(message) : message,
		));
		this.renderMessage(renderedMessage.element);
		this._renderedMessage = renderedMessage.element;
	}
}
export class ChatCustomConfirmationWidget<T> extends BaseChatConfirmationWidget<T> {
	constructor(
		context: IChatContentPartRenderContext,
		options: IChatConfirmationWidget2Options<T>,
		@IInstantiationService instantiationService: IInstantiationService,
		@IMarkdownRendererService markdownRendererService: IMarkdownRendererService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IChatMarkdownAnchorService chatMarkdownAnchorService: IChatMarkdownAnchorService,
	) {
		super(context, options, instantiationService, markdownRendererService, contextMenuService, contextKeyService, chatMarkdownAnchorService);
		this.renderMessage(options.message);
	}
}

function configureAccessibilityContainer(container: HTMLElement, title: string | IMarkdownString, message?: string | IMarkdownString | HTMLElement, footerBanner?: HTMLElement): void {
	container.tabIndex = 0;
	const titleAsString = typeof title === 'string' ? title : title.value;
	const messageAsString = typeof message === 'string' ? message : message && 'value' in message ? message.value : message && 'textContent' in message ? message.textContent : '';
	const bannerAsString = footerBanner?.textContent?.trim() ?? '';
	container.setAttribute('aria-label', bannerAsString
		? localize('chat.confirmationWidget.ariaLabelWithBannerTitleMessageBanner', "Chat Confirmation Dialog {0} {1} {2}", titleAsString, messageAsString, bannerAsString)
		: localize('chat.confirmationWidget.ariaLabel', "Chat Confirmation Dialog {0} {1}", titleAsString, messageAsString));
	container.classList.add('chat-confirmation-widget-container');
}

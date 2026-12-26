/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../../../base/browser/keyboardEvent.js';
import { renderAsPlaintext } from '../../../../../../../base/browser/markdownRenderer.js';
import { Button } from '../../../../../../../base/browser/ui/button/button.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { Emitter } from '../../../../../../../base/common/event.js';
import { IMarkdownString, MarkdownString } from '../../../../../../../base/common/htmlContent.js';
import { KeyCode } from '../../../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../../../base/common/observable.js';
import { hasKey } from '../../../../../../../base/common/types.js';
import { generateUuid } from '../../../../../../../base/common/uuid.js';
import { localize } from '../../../../../../../nls.js';
import { IHoverService } from '../../../../../../../platform/hover/browser/hover.js';
import { defaultButtonStyles } from '../../../../../../../platform/theme/browser/defaultStyles.js';
import { CHAT_CARD_HEADER_ACTIONS_CLASS, CHAT_CARD_HEADER_CLASS, CHAT_CARD_LARGE_CLASS, CHAT_CARD_TITLE_CLASS, chatCardButtonStyles, createChatCardPager, createChatCardTitleIcon, IChatCardPager } from '../../chatCard.js';
import { IChatToolInvocation, ToolConfirmKind } from '../../../../common/chatService/chatService.js';
import { IChatConfirmationButtonsHost } from '../chatContentParts.js';
import type { ChatQuestionCarouselPart, IChatQuestionRequestNavigation } from '../chatQuestionCarouselPart.js';
import { ChatToolInvocationPart } from './chatToolInvocationPart.js';
import '../media/chatToolConfirmationCarousel.css';

const COLLAPSED_CAROUSEL_MAX_HEIGHT = 300;
const COLLAPSED_MESSAGE_MAX_HEIGHT = 200;
const COLLAPSED_CODE_BLOCK_MAX_HEIGHT = 150;
const MIN_CAROUSEL_MAX_HEIGHT = 80;
const EXPANDABLE_CONTENT_SELECTOR = '.interactive-result-editor, .chat-markdown-part.rendered-markdown';

/** Creates the part for a pending tool; a part that renders its confirmation shows the buttons through `buttonsHost`. */
export type ToolInvocationPartFactory = (tool: IChatToolInvocation, buttonsHost?: IChatConfirmationButtonsHost) => ChatToolInvocationPart;

export type RevealSubagentCallback = (subAgentInvocationId: string) => void;

interface ICarouselToolItem {
	readonly tool: IChatToolInvocation;
	readonly toolCallId: string;
	readonly disposables: DisposableStore;
	readonly subAgentInvocationId?: string;
	readonly subagentTitle?: string;
	readonly revealSubagent?: RevealSubagentCallback;
	readonly revealSubagentLabel?: string;
	readonly toolPartFactory: ToolInvocationPartFactory;
	readonly buttonsHost: IChatConfirmationButtonsHost;
	/** The confirmation buttons, primary first, shown in the card footer while the tool is active. */
	buttons: readonly HTMLElement[];
	ownsToolPart: boolean;
	toolPart?: ChatToolInvocationPart;
}

type CarouselItem = ICarouselToolItem | ChatQuestionCarouselPart;

function isToolItem(item: CarouselItem): item is ICarouselToolItem {
	return hasKey(item, { tool: true });
}

/** A question card takes one step per question, a tool one. */
function getStepCount(item: CarouselItem): number {
	return isToolItem(item) ? 1 : item.stepCount;
}

/** Pages through pending requests without combining the answers or approval scopes of different requests. */
export class ChatToolConfirmationCarouselPart extends Disposable {
	readonly domNode = dom.$('.chat-input-request-carousel');
	private readonly toolCard: HTMLElement;
	private readonly footer: HTMLElement;
	private readonly footerActions: HTMLElement;
	private readonly pager: IChatCardPager;

	private readonly _onDidEmpty = this._register(new Emitter<boolean>());
	readonly onDidEmpty = this._onDidEmpty.event;
	private readonly _onDidChangeActiveSubagent = this._register(new Emitter<string | undefined>());
	readonly onDidChangeActiveSubagent = this._onDidChangeActiveSubagent.event;

	private readonly items: CarouselItem[] = [];
	private readonly tools = new Map<string, ICarouselToolItem>();
	private activeIndex = 0;

	private readonly collapsedTitle: HTMLElement;
	private readonly agentLabel: HTMLButtonElement;
	private readonly contentContainer: HTMLElement;
	private readonly allowAllButton: Button;
	private readonly expandContentButton: Button;
	private readonly dismissButton: Button;
	private readonly activeContentDisposables: DisposableStore;
	private readonly contentResizeObserver: dom.DisposableResizeObserver;
	private readonly updateContentExpansionStateScheduler: dom.AnimationFrameScheduler;
	private _isContentExpanded = false;
	private canExpandContent = false;
	private maxHeight: number | undefined;

	constructor(
		private readonly toolPartFactory: ToolInvocationPartFactory | undefined,
		initialTools: IChatToolInvocation[],
		@IHoverService hoverService: IHoverService,
	) {
		super();

		const elements = dom.h(`.chat-tool-confirmation-carousel.${CHAT_CARD_LARGE_CLASS}@root`, [
			dom.h(`.chat-tool-carousel-overlay.${CHAT_CARD_HEADER_CLASS}@overlay`, [
				dom.h(`.chat-tool-carousel-title-group.${CHAT_CARD_TITLE_CLASS}@titleGroup`, [
					dom.h('span.chat-tool-carousel-collapsed-title@collapsedTitle'),
					dom.h('button.chat-tool-carousel-agent-label@agentLabel'),
				]),
				dom.h(`.chat-tool-carousel-overlay-actions.${CHAT_CARD_HEADER_ACTIONS_CLASS}@overlayActions`),
			]),
			dom.h('.chat-tool-carousel-content@content'),
			dom.h('.chat-tool-carousel-footer.chat-card-footer@footer', [
				dom.h('.chat-tool-carousel-footer-actions.chat-card-footer-actions@footerActions'),
			]),
		]);
		elements.overlay.prepend(createChatCardTitleIcon());

		this.toolCard = elements.root;
		this.toolCard.tabIndex = -1;
		this.toolCard.setAttribute('role', 'group');
		this.toolCard.setAttribute('aria-label', localize('pendingPermissionRequest', "Pending permission request"));
		this.collapsedTitle = elements.collapsedTitle;
		this.agentLabel = elements.agentLabel;
		this.contentContainer = elements.content;
		this.contentContainer.id = generateUuid();
		this.footer = elements.footer;
		this.footerActions = elements.footerActions;
		this.activeContentDisposables = this._register(new DisposableStore());
		this.updateContentExpansionStateScheduler = this._register(new dom.AnimationFrameScheduler(this.domNode, () => this.updateContentExpansionState()));
		this.contentResizeObserver = this._register(new dom.DisposableResizeObserver('ChatToolConfirmationCarouselPart.contentExpansion', () => this.updateContentExpansionStateScheduler.schedule()));
		this._register(this.contentResizeObserver.observe(this.contentContainer));

		this.pager = createChatCardPager(this._store, this.footer, hoverService, {
			ariaLabel: localize('requestNavigation', "Pending requests"),
			previousLabel: localize('previousRequest', "Previous Request"),
			nextLabel: localize('nextRequest', "Next Request"),
		});
		this.footer.prepend(this.pager.domNode);
		this.pager.domNode.classList.add('chat-request-navigation');
		this.pager.label.classList.add('chat-tool-carousel-step-indicator');
		this.pager.label.setAttribute('role', 'status');
		for (const button of [this.pager.previousButton, this.pager.nextButton]) {
			button.element.classList.add('chat-tool-carousel-nav-arrow');
		}
		this._register(this.pager.previousButton.onDidClick(() => this.navigateRelative(-1)));
		this._register(this.pager.nextButton.onDidClick(() => this.navigateRelative(1)));

		this.allowAllButton = this._register(new Button(this.footerActions, { ...defaultButtonStyles, secondary: true, small: true }));
		this.allowAllButton.element.classList.add('chat-tool-carousel-allow-all-button');
		this.allowAllButton.label = localize('allowAll', "Allow All");
		this._register(this.allowAllButton.onDidClick(() => this.allowAll()));

		this.expandContentButton = this._register(new Button(elements.overlayActions, { ...chatCardButtonStyles, secondary: true, supportIcons: true }));
		this.expandContentButton.element.classList.add('chat-card-icon-button', 'chat-tool-carousel-header-button', 'chat-tool-carousel-expand-content-button');
		this.expandContentButton.element.setAttribute('aria-controls', this.contentContainer.id);
		this.updateExpandContentButton();
		dom.hide(this.expandContentButton.element);
		this._register(this.expandContentButton.onDidClick(() => this.toggleContentExpanded()));

		this.dismissButton = this._register(new Button(elements.overlayActions, { ...chatCardButtonStyles, secondary: true, supportIcons: true }));
		this.dismissButton.element.classList.add('chat-card-icon-button', 'chat-tool-carousel-dismiss-button');
		this.dismissButton.label = `$(${Codicon.closeSmall.id})`;
		this._register(this.dismissButton.onDidClick(() => this.skip()));

		this._register(dom.addDisposableListener(this.agentLabel, 'click', e => {
			e.preventDefault();
			this.revealActiveSubagent();
		}));

		this._register(dom.addDisposableListener(this.domNode, 'keydown', e => this.onKeydown(e)));

		for (const tool of initialTools) {
			this.addToolInvocation(tool);
		}
	}

	get pendingCount(): number {
		return this.items.length;
	}

	get hasTools(): boolean {
		return this.tools.size > 0;
	}

	private get canConfirmAll(): boolean {
		return this.tools.size > 1 && this.tools.size === this.items.length;
	}

	get activeQuestion(): ChatQuestionCarouselPart | undefined {
		const item = this.items[this.activeIndex];
		return item && !isToolItem(item) ? item : undefined;
	}

	private get activeTool(): ICarouselToolItem | undefined {
		const item = this.items[this.activeIndex];
		return item && isToolItem(item) ? item : undefined;
	}

	get activeSubAgentInvocationId(): string | undefined {
		return this.activeTool?.subAgentInvocationId;
	}

	get activeToolConfirmation(): IChatToolInvocation | undefined {
		return this.activeTool?.tool;
	}

	acceptActiveConfirmation(): void {
		this.activeTool?.toolPart?.acceptConfirmation();
	}

	addDisposable(disposable: IDisposable): void {
		this._register(disposable);
	}

	setMaxHeight(maxHeight: number | undefined): void {
		this.maxHeight = maxHeight;
		this.updateContentExpansionState();
	}

	hasToolInvocation(toolCallId: string): boolean {
		return this.tools.has(toolCallId);
	}

	addQuestion(part: ChatQuestionCarouselPart): void {
		if (this.items.includes(part)) {
			return;
		}
		this.items.push(part);
		this.updateAfterAdd();
	}

	removeQuestion(part: ChatQuestionCarouselPart): void {
		this.removeItem(part);
	}

	addToolInvocation(tool: IChatToolInvocation, subAgentInvocationId?: string, subagentTitle?: string, revealSubagent?: RevealSubagentCallback, revealSubagentLabel?: string, toolPart?: ChatToolInvocationPart, toolPartFactory = this.toolPartFactory): void {
		const existing = this.tools.get(tool.toolCallId);
		if (existing) {
			if (toolPart && !existing.toolPart) {
				this.replaceExternalToolPart(existing, toolPart);
			}
			return;
		}
		if (!toolPartFactory) {
			throw new Error('A tool confirmation requires a tool part factory.');
		}

		const disposables = new DisposableStore();

		const item: ICarouselToolItem = {
			tool,
			toolCallId: tool.toolCallId,
			disposables,
			subAgentInvocationId,
			subagentTitle,
			revealSubagent,
			revealSubagentLabel,
			toolPartFactory,
			buttonsHost: { showButtons: buttons => this.showToolButtons(item, buttons) },
			buttons: [],
			ownsToolPart: !toolPart,
			toolPart,
		};
		this.tools.set(tool.toolCallId, item);
		this.items.push(item);
		if (toolPart) {
			this.watchExternalToolPart(item, toolPart);
		}

		disposables.add(autorun(reader => {
			const currentState = tool.state.read(reader);
			if (currentState.type !== IChatToolInvocation.StateKind.WaitingForConfirmation) {
				this.removeItem(item);
			}
		}));

		this.updateAfterAdd();
	}

	private updateAfterAdd(): void {
		if (this.items.length === 1) {
			this.setActiveIndex(0);
		} else {
			this.updateUI();
		}
	}

	removeToolInvocation(tool: IChatToolInvocation): void {
		const item = this.tools.get(tool.toolCallId);
		if (item?.tool === tool) {
			this.removeItem(item);
		}
	}

	clearTools(): void {
		const active = this.activeTool;
		for (const item of this.tools.values()) {
			if (item !== active) {
				this.removeItem(item);
			}
		}
		if (active) {
			this.removeItem(active);
		}
	}

	private replaceExternalToolPart(item: ICarouselToolItem, toolPart: ChatToolInvocationPart): void {
		if (item.toolPart === toolPart) {
			return;
		}

		if (item.toolPart && item.ownsToolPart) {
			item.toolPart.dispose();
		}

		item.toolPart = toolPart;
		item.ownsToolPart = false;
		this.watchExternalToolPart(item, toolPart);
		if (this.items[this.activeIndex] === item) {
			this.renderActiveContent();
		}
	}

	private watchExternalToolPart(item: ICarouselToolItem, toolPart: ChatToolInvocationPart): void {
		let isItemAlive = true;
		item.disposables.add(toDisposable(() => isItemAlive = false));

		const externalPartDisposeWatcher = new MutableDisposable();
		externalPartDisposeWatcher.value = toDisposable(() => {
			if (!isItemAlive || item.toolPart !== toolPart) {
				return;
			}

			item.toolPart = undefined;
			item.ownsToolPart = true;
			if (this.items[this.activeIndex] === item) {
				this.renderActiveContent();
			}
		});
		toolPart.addDisposable(externalPartDisposeWatcher);
		item.disposables.add(toDisposable(() => externalPartDisposeWatcher.clear()));
	}

	override dispose(): void {
		this.activeQuestion?.setRequestNavigation(undefined);
		for (const item of this.tools.values()) {
			item.disposables.dispose();
		}
		this.items.splice(0);
		this.tools.clear();
		super.dispose();
	}

	private removeItem(item: CarouselItem): void {
		const index = this.items.indexOf(item);
		if (index < 0) {
			return;
		}

		const wasActive = this.activeIndex === index;
		const hadFocus = dom.isAncestorOfActiveElement(this.domNode);
		this.items.splice(index, 1);
		if (isToolItem(item)) {
			this.tools.delete(item.toolCallId);
			item.disposables.dispose();
		} else {
			item.setRequestNavigation(undefined);
		}

		if (this.items.length === 0) {
			dom.clearNode(this.domNode);
			this._onDidChangeActiveSubagent.fire(undefined);
			this._onDidEmpty.fire(hadFocus);
			return;
		}

		if (index < this.activeIndex) {
			this.activeIndex--;
		}
		if (wasActive) {
			this.setActiveIndex(Math.min(index, this.items.length - 1));
		} else {
			this.updateUI();
		}
		if (hadFocus && !dom.isAncestorOfActiveElement(this.domNode)) {
			this.focusActiveContent();
		}
	}

	/**
	 * @param enteredFrom Paging forward into a question card starts at its first question, paging back
	 * at its last, so the pager reads as one sequence of steps.
	 */
	private setActiveIndex(index: number, enteredFrom?: -1 | 1): void {
		const pagerFocus = this.getFocusedPagerDirection();
		const hadFocus = enteredFrom !== undefined && dom.isAncestorOfActiveElement(this.domNode);
		this.activeQuestion?.setRequestNavigation(undefined);
		this.activeIndex = index;
		this.updateUI();
		this.renderActiveContent();
		if (enteredFrom) {
			this.activeQuestion?.showQuestion(enteredFrom > 0 ? 'first' : 'last', pagerFocus !== undefined);
		}
		this._onDidChangeActiveSubagent.fire(this.activeSubAgentInvocationId);
		if (pagerFocus) {
			this.focusPager(pagerFocus);
		} else if (hadFocus && !dom.isAncestorOfActiveElement(this.domNode)) {
			this.focusActiveContent();
		}
	}

	/** Pages to the neighboring request, wrapping around at either end. */
	private navigateRelative(delta: -1 | 1): void {
		if (this.items.length < 2) {
			return;
		}
		this.setActiveIndex((this.activeIndex + delta + this.items.length) % this.items.length, delta);
	}

	/** Moves one step: through the questions of an active question card, otherwise to the neighboring request. */
	private step(delta: -1 | 1): void {
		const question = this.activeQuestion;
		if (question) {
			question.step(delta);
		} else {
			this.navigateRelative(delta);
		}
	}

	private get stepCount(): number {
		return this.items.reduce((count, item) => count + getStepCount(item), 0);
	}

	private getStepsBefore(index: number): number {
		return this.items.slice(0, index).reduce((count, item) => count + getStepCount(item), 0);
	}

	/** The direction of the pager button that has focus, so it keeps focus as the card changes underneath it. */
	private getFocusedPagerDirection(): -1 | 1 | undefined {
		const focused = dom.getActiveElement();
		const pager = dom.isHTMLElement(focused) && this.domNode.contains(focused) ? focused.closest('.chat-card-pager') : null;
		if (!pager || !dom.isHTMLElement(focused)) {
			return undefined;
		}
		return pager.firstElementChild === focused ? -1 : 1;
	}

	private focusPager(delta: -1 | 1): void {
		const question = this.activeQuestion;
		if (question) {
			question.focusPager(delta);
			return;
		}
		const button = delta < 0 ? this.pager.previousButton : this.pager.nextButton;
		if (button.enabled) {
			button.focus();
		} else {
			this.toolCard.focus();
		}
	}

	private onKeydown(e: KeyboardEvent): void {
		if (this.stepCount < 2 || !dom.isHTMLElement(e.target)) {
			return;
		}
		const inPager = !!e.target.closest('.chat-card-pager');
		if (this.activeQuestion && e.target !== this.activeQuestion.domNode && !inPager) {
			return;
		}

		if (this.shouldIgnoreNavigationKeydown(e.target)) {
			return;
		}

		const event = new StandardKeyboardEvent(e);
		let didNavigate = false;

		switch (event.keyCode) {
			case KeyCode.LeftArrow:
				this.step(-1);
				didNavigate = true;
				break;
			case KeyCode.RightArrow:
				this.step(1);
				didNavigate = true;
				break;
			case KeyCode.Home:
				this.setActiveIndex(0, 1);
				didNavigate = true;
				break;
			case KeyCode.End:
				this.setActiveIndex(this.items.length - 1, -1);
				didNavigate = true;
				break;
		}

		if (!didNavigate) {
			return;
		}

		e.preventDefault();
		e.stopPropagation();

		if (!inPager) {
			this.focusActiveContent();
		}
	}

	private shouldIgnoreNavigationKeydown(target: EventTarget | null): boolean {
		if (!dom.isHTMLElement(target)) {
			return false;
		}

		return !!target.closest('.monaco-editor, .interactive-result-editor, .chat-confirmation-widget-message, input, textarea, select, [contenteditable="true"]');
	}

	private focusActiveContent(): void {
		(this.activeQuestion?.domNode ?? this.toolCard).focus();
	}

	private updateUI(): void {
		const question = this.activeQuestion;
		if (question) {
			question.setRequestNavigation(this.createQuestionNavigation(question));
			return;
		}

		const item = this.activeTool;
		if (!item) {
			return;
		}

		const canPage = this.items.length > 1;
		this.pager.update(this.getStepsBefore(this.activeIndex), this.stepCount, canPage, canPage);

		this.collapsedTitle.textContent = this.getToolTitle(item) ?? '';
		dom.setVisibility(!!this.collapsedTitle.textContent, this.collapsedTitle);

		if (item?.subagentTitle) {
			this.agentLabel.textContent = `\u2014 ${item.subagentTitle}`;
			this.agentLabel.disabled = !item.subAgentInvocationId || !item.revealSubagent;
			this.agentLabel.title = item.revealSubagentLabel ?? localize('scrollToSubagent', "Scroll to {0}", item.subagentTitle);
			this.agentLabel.setAttribute('aria-label', this.agentLabel.title);
			dom.show(this.agentLabel);
		} else {
			this.agentLabel.textContent = '';
			this.agentLabel.title = '';
			this.agentLabel.removeAttribute('aria-label');
			dom.hide(this.agentLabel);
		}

		dom.setVisibility(this.canExpandContent, this.expandContentButton.element);
		const dismissLabel = this.canConfirmAll ? localize('skipAll', "Skip All") : localize('skip', "Skip");
		this.dismissButton.element.setAttribute('aria-label', dismissLabel);
		this.dismissButton.setTitle(dismissLabel);
		this.updateExpandContentButton();
		this.renderFooterActions();
	}

	private createQuestionNavigation(question: ChatQuestionCarouselPart): IChatQuestionRequestNavigation {
		const stepsBefore = this.getStepsBefore(this.activeIndex);
		return {
			stepsBefore,
			stepsAfter: this.stepCount - stepsBefore - question.stepCount,
			hasOtherRequests: this.items.length > 1,
			previousRequest: () => this.navigateRelative(-1),
			nextRequest: () => this.navigateRelative(1),
		};
	}

	private showToolButtons(item: ICarouselToolItem, buttons: readonly HTMLElement[]): IDisposable {
		item.buttons = buttons;
		if (this.activeTool === item) {
			this.renderFooterActions();
		}
		return toDisposable(() => {
			if (item.buttons !== buttons) {
				return;
			}
			item.buttons = [];
			for (const button of buttons) {
				button.remove();
			}
			if (this.activeTool === item) {
				this.renderFooterActions();
			}
		});
	}

	/** Lays out the footer actions by prominence, the primary action last: Skip, Allow All, then Allow. */
	private renderFooterActions(): void {
		const [primary, ...others] = this.activeTool?.buttons ?? [];
		const actions = [...others];
		if (this.canConfirmAll) {
			actions.push(this.allowAllButton.element);
		}
		if (primary) {
			actions.push(primary);
		}
		// Keep existing actions mounted when bulk approval appears or disappears.
		for (const child of [...this.footerActions.children]) {
			if (dom.isHTMLElement(child) && !actions.includes(child)) {
				child.remove();
			}
		}
		let next = this.footerActions.firstElementChild;
		for (const action of actions) {
			if (action === next) {
				next = next.nextElementSibling;
			} else {
				this.footerActions.insertBefore(action, next);
			}
		}
		dom.setVisibility(actions.length > 0 || this.items.length > 1, this.footer);
	}

	private renderActiveContent(): void {
		dom.clearNode(this.contentContainer);
		this.activeContentDisposables.clear();
		this._isContentExpanded = false;
		this.canExpandContent = false;

		const question = this.activeQuestion;
		if (question) {
			dom.reset(this.domNode, question.domNode);
			return;
		}

		const item = this.activeTool;
		if (!item) {
			this.updateContentExpansionState();
			return;
		}

		if (this.toolCard.parentElement !== this.domNode) {
			dom.reset(this.domNode, this.toolCard);
		}

		if (!item.toolPart) {
			item.toolPart = item.toolPartFactory(item.tool, item.buttonsHost);
			if (item.ownsToolPart) {
				item.disposables.add(item.toolPart);
			}
		}

		this.contentContainer.appendChild(item.toolPart.domNode);
		this.activeContentDisposables.add(this.contentResizeObserver.observe(item.toolPart.domNode));
		this.observeExpandableContentElements(item.toolPart.domNode);
		this.updateContentExpansionStateScheduler.schedule();
	}

	private toggleContentExpanded(): void {
		if (!this.canExpandContent) {
			return;
		}

		this._isContentExpanded = !this._isContentExpanded;
		this.updateContentExpansionState();
	}

	private updateContentExpansionState(): void {
		this.canExpandContent = this.items.length > 0 && this.isActiveContentLargerThanCollapsedLimit();
		if (!this.canExpandContent) {
			this._isContentExpanded = false;
		}

		this.toolCard.classList.toggle('chat-tool-carousel-content-expanded', this.canExpandContent && this._isContentExpanded);
		this.updateMaxHeightStyle();
		dom.setVisibility(this.canExpandContent, this.expandContentButton.element);
		this.updateExpandContentButton();
	}

	private updateMaxHeightStyle(): void {
		if (this.maxHeight === undefined) {
			this.toolCard.style.removeProperty('max-height');
			return;
		}

		const expanded = this.canExpandContent && this._isContentExpanded;
		const maxHeight = expanded ? Math.max(MIN_CAROUSEL_MAX_HEIGHT, this.maxHeight) : this.getCollapsedMaxHeight();
		this.toolCard.style.maxHeight = `${Math.floor(maxHeight)}px`;
	}

	private updateExpandContentButton(): void {
		const expanded = this.canExpandContent && this._isContentExpanded;
		const label = expanded
			? localize('restoreConfirmationSize', "Restore Confirmation Size")
			: localize('expandConfirmationUp', "Expand Confirmation Up");
		this.expandContentButton.label = expanded
			? `$(${Codicon.screenNormal.id})`
			: `$(${Codicon.screenFull.id})`;
		this.expandContentButton.element.setAttribute('aria-label', label);
		this.expandContentButton.element.setAttribute('aria-expanded', String(expanded));
		this.expandContentButton.setTitle(label);
	}

	private isActiveContentLargerThanCollapsedLimit(): boolean {
		const activeContent = this.contentContainer.firstElementChild;
		if (!dom.isHTMLElement(activeContent)) {
			return false;
		}

		return this.hasInnerContentLargerThanCollapsedLimit(activeContent);
	}

	private hasInnerContentLargerThanCollapsedLimit(element: HTMLElement): boolean {
		if (this.isExpandableContentElement(element) && this.getElementHeight(element) > this.getExpandableContentHeightLimit(element) + 1) {
			return true;
		}

		for (const child of element.children) {
			if (!dom.isHTMLElement(child)) {
				continue;
			}

			if (this.hasInnerContentLargerThanCollapsedLimit(child)) {
				return true;
			}
		}

		return false;
	}

	private isExpandableContentElement(element: HTMLElement): boolean {
		return element.matches(EXPANDABLE_CONTENT_SELECTOR);
	}

	private observeExpandableContentElements(element: HTMLElement): void {
		if (this.isExpandableContentElement(element)) {
			this.activeContentDisposables.add(this.contentResizeObserver.observe(element));
		}

		for (const child of element.children) {
			if (dom.isHTMLElement(child)) {
				this.observeExpandableContentElements(child);
			}
		}
	}

	private getElementHeight(element: HTMLElement): number {
		return Math.max(element.offsetHeight, element.scrollHeight);
	}

	private getExpandableContentHeightLimit(element: HTMLElement): number {
		const window = dom.getWindow(this.domNode);
		if (element.classList.contains('interactive-result-editor')) {
			return Math.min(COLLAPSED_CODE_BLOCK_MAX_HEIGHT, window.innerHeight * 0.25);
		}

		return Math.min(COLLAPSED_MESSAGE_MAX_HEIGHT, window.innerHeight * 0.3);
	}

	private getCollapsedMaxHeight(): number {
		const configuredMaxHeight = this.maxHeight === undefined ? Number.POSITIVE_INFINITY : Math.max(MIN_CAROUSEL_MAX_HEIGHT, this.maxHeight);
		return Math.min(configuredMaxHeight, COLLAPSED_CAROUSEL_MAX_HEIGHT, dom.getWindow(this.domNode).innerHeight * 0.45);
	}

	allowAll(): void {
		if (!this.canConfirmAll) {
			return;
		}
		for (const item of [...this.tools.values()]) {
			IChatToolInvocation.confirmWith(item.tool, { type: ToolConfirmKind.UserAction });
		}
	}

	private skip(): void {
		const active = this.activeTool;
		if (!active) {
			return;
		}
		for (const item of this.canConfirmAll ? [...this.tools.values()] : [active]) {
			IChatToolInvocation.confirmWith(item.tool, { type: ToolConfirmKind.Skipped, source: 'user' });
		}
	}

	private getToolTitle(item: ICarouselToolItem | undefined): string | undefined {
		if (!item) {
			return undefined;
		}
		const messages = IChatToolInvocation.getConfirmationMessages(item.tool);
		if (!messages?.title) {
			return undefined;
		}
		return this.truncateTitle(this.toPlainText(messages.title));
	}

	private truncateTitle(text: string): string {
		text = text.replace(/\s+/g, ' ').trim();
		const maxLength = 100;
		return text.length > maxLength ? `${text.substring(0, maxLength)}\u2026` : text;
	}

	private toPlainText(message: string | IMarkdownString): string {
		// Titles are markdown even as strings (e.g. "Run `zsh` command?"); empty link labels show the target's name.
		return renderAsPlaintext(typeof message === 'string' ? new MarkdownString(message) : message, { useLinkFormatter: true });
	}

	private revealActiveSubagent(): void {
		const item = this.activeTool;
		if (item?.subAgentInvocationId) {
			item.revealSubagent?.(item.subAgentInvocationId);
		}
	}

	activateFirstToolForSubagent(subAgentInvocationId: string): void {
		const index = this.items.findIndex(i => isToolItem(i) && i.subAgentInvocationId === subAgentInvocationId);
		if (index >= 0) {
			this.setActiveIndex(index);
		}
	}
}

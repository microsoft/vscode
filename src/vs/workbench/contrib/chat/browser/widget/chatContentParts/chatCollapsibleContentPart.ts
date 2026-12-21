/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../../../base/browser/dom.js';
import { ButtonWithIcon } from '../../../../../../base/browser/ui/button/button.js';
import { HoverStyle } from '../../../../../../base/browser/ui/hover/hover.js';
import { IMarkdownString, MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, IObservable, observableValue } from '../../../../../../base/common/observable.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { observableConfigValue } from '../../../../../../platform/observable/common/platformObservableUtils.js';
import { AccessibilityWorkbenchSettingId } from '../../../../accessibility/browser/accessibilityConfiguration.js';
import { IChatRendererContent } from '../../../common/model/chatViewModel.js';
import { ChatTreeItem } from '../../chat.js';
import { IChatContentPart, IChatContentPartRenderContext } from './chatContentParts.js';
import { IChatProgressPresentationPolicy } from './chatProgressPresentation.js';
import { renderFileWidgets } from './chatInlineAnchorWidget.js';
import { IChatMarkdownAnchorService } from './chatMarkdownAnchorService.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IMarkdownRenderer } from '../../../../../../platform/markdown/browser/markdownRenderer.js';
import { IRenderedMarkdown } from '../../../../../../base/browser/markdownRenderer.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { getCompactCodicon } from '../../chatIcons.js';
import './media/chatCollapsibleContentPart.css';


export abstract class ChatCollapsibleContentPart extends Disposable implements IChatContentPart {

	public static readonly userToggleEvent = 'chatCollapsibleUserToggle';
	/** Fallback per-element expansion map for standalone consumers that do not pass `context.userExpandedState`. */
	private static readonly _fallbackUserExpandedByElement = new WeakMap<ChatTreeItem, Map<string, boolean>>();

	private _domNode?: HTMLElement;
	private readonly _renderedTitleWithWidgets = this._register(new MutableDisposable<IRenderedMarkdown>());
	protected readonly _titleFileWidgetStore = this._register(new DisposableStore());

	protected readonly hasFollowingContent: boolean;
	protected _isExpanded = observableValue<boolean>(this, false);
	private _isUserExpanded = false;
	private readonly _userExpandedState: Map<string, boolean>;
	private _userExpandedKey: string | undefined;
	protected readonly progressPolicy: IChatProgressPresentationPolicy | undefined;
	protected _collapseButton: ButtonWithIcon | undefined;
	protected _hoverChevron: HTMLElement | undefined;

	private readonly _overrideIcon = observableValue<ThemeIcon | undefined>(this, undefined);
	protected readonly _showCheckmarks: IObservable<boolean>;
	private _contentElement?: HTMLElement;
	private _contentInitialized = false;
	private _animationContainer: HTMLElement | undefined;
	private _isExpandable = true;
	private ariaLabel: string;
	private readonly onWillCollapse: IChatContentPartRenderContext['onWillCollapse'];

	public get icon(): ThemeIcon | undefined {
		return this._overrideIcon.get();
	}

	public set icon(value: ThemeIcon | undefined) {
		this._overrideIcon.set(value ? getCompactCodicon(value) : undefined, undefined);
	}

	protected readonly element: ChatTreeItem;

	constructor(
		private title: IMarkdownString | string,
		context: IChatContentPartRenderContext,
		private readonly hoverMessage: IMarkdownString | undefined,
		@IHoverService protected readonly hoverService: IHoverService,
		@IConfigurationService private readonly _collapsibleConfigurationService: IConfigurationService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
	) {
		super();
		this.ariaLabel = typeof title === 'string' ? title : title.value;
		this.element = context.element;
		this.hasFollowingContent = context.contentIndex + 1 < context.content.length;
		this.onWillCollapse = context.suppressProgressShimmer ? context.onWillCollapse : undefined;
		this.progressPolicy = context.progressPolicy;
		if (context.userExpandedState) {
			this._userExpandedState = context.userExpandedState;
		} else {
			let fallbackState = ChatCollapsibleContentPart._fallbackUserExpandedByElement.get(context.element);
			if (!fallbackState) {
				fallbackState = new Map();
				ChatCollapsibleContentPart._fallbackUserExpandedByElement.set(context.element, fallbackState);
			}
			this._userExpandedState = fallbackState;
		}
		this._showCheckmarks = observableConfigValue(AccessibilityWorkbenchSettingId.ShowChatCheckmarks, false, this._collapsibleConfigurationService);
	}

	get domNode(): HTMLElement {
		this._domNode ??= this.init();
		return this._domNode;
	}

	protected init(): HTMLElement {
		const buttonElement = $('.chat-used-context-label', undefined);
		this._domNode = $('.chat-used-context', undefined, buttonElement);
		const collapseButton = this._collapseButton = this.createCollapseButton(buttonElement);

		let animatedContent: HTMLElement | undefined;
		if (this.shouldPrepareContentAnimation()) {
			this._domNode.classList.add('chat-collapsible-content-animatable');
			this._domNode.classList.toggle('chat-collapsible-content-animated', this.shouldAnimateContent());
			const animationContainer = $('.chat-collapsible-content-animation');
			this._animationContainer = animationContainer;
			animatedContent = $('.chat-collapsible-content-animation-inner');
			animationContainer.appendChild(animatedContent);
			this._domNode.appendChild(animationContainer);
		}

		// Initialize the expanded state based on the subclass's isExpanded() method
		this._isExpanded.set(this.isExpanded(), undefined);

		// The header only exists now, so re-apply a non-expandable row's state.
		if (!this._isExpandable) {
			this.setExpandable(false);
		}

		this._register(autorun(r => {
			const expanded = this._isExpanded.read(r);
			const overrideIcon = this._overrideIcon.read(r);
			const showCheckmarks = this._showCheckmarks.read(r);

			if (overrideIcon && collapseButton) {
				collapseButton.icon = overrideIcon;
			}

			this._domNode?.classList.toggle('show-checkmarks', showCheckmarks);

			// Update hover chevron direction
			this._hoverChevron?.classList.toggle('expanded', expanded);

			// Lazy initialization: render content only when expanded for the first time
			if ((expanded || this.shouldInitEarly()) && !this._contentInitialized) {
				this._contentInitialized = true;
				this._contentElement = this.initContent();
				(animatedContent ?? this._domNode)?.appendChild(this._contentElement);
				this.contentDidInitialize();
				if (expanded && animatedContent) {
					animatedContent.parentElement?.getBoundingClientRect();
				}
			}

			this._domNode?.classList.toggle('chat-used-context-collapsed', !expanded);
			if (animatedContent) {
				animatedContent.inert = !expanded;
			}
			if (collapseButton) {
				this.updateAriaLabel(collapseButton.element, this.ariaLabel, expanded);
			}
			this.expansionDidChange(expanded);
		}));

		return this._domNode;
	}

	protected createCollapseButton(container: HTMLElement): ButtonWithIcon | undefined {
		const button = this._register(new ButtonWithIcon(container, {
			buttonBackground: undefined,
			buttonBorder: undefined,
			buttonForeground: undefined,
			buttonHoverBackground: undefined,
			buttonSecondaryBackground: undefined,
			buttonSecondaryForeground: undefined,
			buttonSecondaryHoverBackground: undefined,
			buttonSeparator: undefined
		}));
		button.label = this.title;
		this._hoverChevron = $('span.chat-collapsible-hover-chevron.codicon.codicon-chevron-right-compact', { 'aria-hidden': 'true' });
		button.element.appendChild(this._hoverChevron);
		if (this.hoverMessage) {
			this._register(this.hoverService.setupDelayedHover(button.iconElement, {
				content: this.hoverMessage,
				style: HoverStyle.Pointer,
			}));
		}
		this._register(button.onDidClick(() => this.toggleExpanded()));
		return button;
	}

	protected get collapsibleKind(): string {
		return 'unknown';
	}

	protected get collapsibleInThinking(): boolean {
		return false;
	}

	protected toggleExpanded(): void {
		if (!this._isExpandable) {
			return;
		}
		this.logUserToggle();
		const nextExpanded = !this._isExpanded.get();
		this._isUserExpanded = nextExpanded;
		if (this._userExpandedKey !== undefined) {
			this._userExpandedState.set(this._userExpandedKey, nextExpanded);
		}
		this._domNode?.dispatchEvent(new CustomEvent(ChatCollapsibleContentPart.userToggleEvent, { bubbles: true }));
		this._isExpanded.set(nextExpanded, undefined);
	}

	/**
	 * Turns the row into a plain status line: it no longer toggles, and it drops
	 * the affordances that would otherwise promise expansion — including its
	 * place in the tab order, so it is not a focusable dead control.
	 */
	protected setExpandable(expandable: boolean): void {
		this._isExpandable = expandable;
		this._domNode?.classList.toggle('chat-collapsible-not-expandable', !expandable);
		this._hoverChevron?.classList.toggle('hidden', !expandable);
		const button = this._collapseButton?.element;
		if (button) {
			button.tabIndex = expandable ? 0 : -1;
			if (expandable) {
				button.setAttribute('role', 'button');
				button.removeAttribute('aria-disabled');
				button.ariaExpanded = String(this.isExpanded());
			} else {
				// A row that cannot expand is a status line, not a disabled button,
				// so drop the button semantics rather than marking it unavailable.
				button.removeAttribute('role');
				button.removeAttribute('aria-disabled');
				button.removeAttribute('aria-expanded');
			}
		}
		if (!expandable) {
			this.setExpanded(false);
		}
	}

	private logUserToggle(): void {
		type ChatCollapsibleToggleEvent = {
			kind: string;
			previousExpanded: boolean;
			inThinking: boolean;
		};
		type ChatCollapsibleToggleClassification = {
			owner: 'justschen';
			comment: 'Track when a user expands or collapses a chat collapsible block.';
			kind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Which collapsible chat block was toggled.' };
			previousExpanded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the block was expanded before the toggle.' };
			inThinking: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the block is rendered inside a thinking container.' };
		};
		const previousExpanded = this.isExpanded();
		const kind = this.collapsibleKind;
		const inThinking = this.collapsibleInThinking;
		this.telemetryService.publicLog2<ChatCollapsibleToggleEvent, ChatCollapsibleToggleClassification>('chat.collapsibleToggle', {
			kind,
			previousExpanded,
			inThinking,
		});
		if (kind === 'terminal') {
			type ChatTerminalThinkingBlockToggleEvent = {
				previousExpanded: boolean;
				inThinking: boolean;
			};
			type ChatTerminalThinkingBlockToggleClassification = {
				owner: 'anthonykim1';
				comment: 'Track when a user expands or collapses a terminal command block in chat thinking.';
				previousExpanded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the terminal block was expanded before the toggle.' };
				inThinking: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the terminal block is rendered inside a thinking container.' };
			};
			this.telemetryService.publicLog2<ChatTerminalThinkingBlockToggleEvent, ChatTerminalThinkingBlockToggleClassification>('terminal/chatThinkingBlockToggle', {
				previousExpanded,
				inThinking,
			});
		}
	}

	protected abstract initContent(): HTMLElement;

	protected shouldInitEarly(): boolean {
		return false;
	}

	protected shouldAnimateContent(): boolean {
		return true;
	}

	protected shouldPrepareContentAnimation(): boolean {
		return this.shouldAnimateContent();
	}

	protected setContentAnimationEnabled(enabled: boolean): void {
		this.domNode.classList.toggle('chat-collapsible-content-animated', enabled);
	}

	protected get contentAnimationContainer(): HTMLElement | undefined {
		return this._animationContainer;
	}

	protected contentDidInitialize(): void { }

	protected expansionDidChange(_expanded: boolean): void { }

	abstract hasSameContent(other: IChatRendererContent, content: readonly IChatRendererContent[], element: ChatTreeItem, contentIndex: number): boolean;

	private updateAriaLabel(element: HTMLElement, label: string, expanded?: boolean): void {
		element.ariaLabel = label;
		element.ariaExpanded = this._isExpandable ? String(expanded) : null;
	}

	addDisposable(disposable: IDisposable): void {
		this._register(disposable);
	}

	get expanded(): IObservable<boolean> {
		return this._isExpanded;
	}

	/**
	 * Whether the user explicitly expanded this part and it remains expanded.
	 * Programmatic `setExpanded(false)` clears this state.
	 */
	public get isUserExpanded(): boolean {
		return this._isUserExpanded;
	}

	protected isExpanded(): boolean {
		return this._isExpanded.get();
	}

	/**
	 * Associates this collapsible part with a stable per-response key so manual expansion
	 * survives virtualized re-rendering and part recreation.
	 */
	protected bindUserExpandedKey(key: string): void {
		this._userExpandedKey = key;
		if (this._userExpandedState.get(key) === true) {
			this._isUserExpanded = true;
		}
	}

	/**
	 * Migrates persisted manual expansion state when a streaming part acquires a
	 * stable identifier after initial construction.
	 */
	protected rebindUserExpandedKey(key: string): void {
		if (this._userExpandedKey === key) {
			return;
		}
		if (this._userExpandedKey !== undefined && this._userExpandedState.has(this._userExpandedKey)) {
			const previous = this._userExpandedState.get(this._userExpandedKey)!;
			this._userExpandedState.delete(this._userExpandedKey);
			this._userExpandedState.set(key, previous);
		}
		this._userExpandedKey = key;
		if (this._userExpandedState.get(key) === true) {
			this._isUserExpanded = true;
		}
	}

	/**
	 * Collapses this part unless the active presentation policy preserves rows the
	 * user explicitly expanded.
	 */
	protected autoCollapse(): void {
		if (this.progressPolicy?.preserveUserExpandedOnComplete && this._isUserExpanded) {
			return;
		}
		this.setExpanded(false);
	}

	protected setExpanded(value: boolean): void {
		if (!value) {
			this._isUserExpanded = false;
			if (this._userExpandedKey !== undefined) {
				this._userExpandedState.delete(this._userExpandedKey);
			}
			if (this._isExpanded.get() && this._domNode) {
				this.onWillCollapse?.(this._domNode);
			}
		}
		this._isExpanded.set(value, undefined);
	}

	/**
	 * Marks this part as expanded by the user (used when rebuilding an invalidated
	 * part whose prior instance was manually opened).
	 */
	protected restoreUserExpanded(): void {
		this._isUserExpanded = true;
		if (this._userExpandedKey !== undefined) {
			this._userExpandedState.set(this._userExpandedKey, true);
		}
	}

	protected setTitle(title: string): void {
		this.title = title;
		if (this._collapseButton) {
			this._collapseButton.label = title;
		}
		this.setAriaLabel(title);
	}

	protected setAriaLabel(label: string): void {
		this.ariaLabel = label;
		if (this._collapseButton) {
			this.updateAriaLabel(this._collapseButton.element, label, this.isExpanded());
		}
	}


	// Render collapsible dropdown title with widgets
	protected setTitleWithWidgets(content: MarkdownString, instantiationService: IInstantiationService, chatMarkdownAnchorService: IChatMarkdownAnchorService, chatContentMarkdownRenderer: IMarkdownRenderer): void {
		if (this._store.isDisposed || !this._collapseButton) {
			return;
		}

		const result = chatContentMarkdownRenderer.render(content);
		result.element.classList.add('collapsible-title-content');

		this._titleFileWidgetStore.clear();
		renderFileWidgets(result.element, instantiationService, chatMarkdownAnchorService, this._titleFileWidgetStore);

		const labelElement = this._collapseButton.labelElement;
		labelElement.textContent = '';
		labelElement.appendChild(result.element);

		const textContent = result.element.textContent || '';
		this.setAriaLabel(textContent);

		this._renderedTitleWithWidgets.value = result;
	}
}

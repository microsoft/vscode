/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, hide, isHTMLElement, setVisibility } from '../../../../../../base/browser/dom.js';
import { IRenderedMarkdown, renderAsPlaintext } from '../../../../../../base/browser/markdownRenderer.js';
import { alert, status } from '../../../../../../base/browser/ui/aria/aria.js';
import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { StopWatch } from '../../../../../../base/common/stopwatch.js';
import { Action } from '../../../../../../base/common/actions.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { structuralEquals } from '../../../../../../base/common/equals.js';
import { MarkdownString, type IMarkdownString } from '../../../../../../base/common/htmlContent.js';
import { stripIcons } from '../../../../../../base/common/iconLabels.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { hasKey } from '../../../../../../base/common/types.js';
import { IMarkdownRenderer } from '../../../../../../platform/markdown/browser/markdownRenderer.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { localize } from '../../../../../../nls.js';
import { IChatProgressMessage, IChatTask, IChatTaskSerialized, IChatToolInvocation, IChatToolInvocationSerialized } from '../../../common/chatService/chatService.js';
import { IChatRendererContent, IChatResponseViewModel, IChatWorkingProgress, isResponseVM } from '../../../common/model/chatViewModel.js';
import { ChatTreeItem, IChatWidgetService } from '../../chat.js';
import { renderFileWidgets } from './chatInlineAnchorWidget.js';
import { IChatContentPart, IChatContentPartRenderContext } from './chatContentParts.js';
import { getToolApprovalMessage, isAskQuestionsToolInvocation } from './toolInvocationParts/chatToolPartUtilities.js';
import { IChatMarkdownAnchorService } from './chatMarkdownAnchorService.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { AccessibilityWorkbenchSettingId } from '../../../../accessibility/browser/accessibilityConfiguration.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { HoverStyle } from '../../../../../../base/browser/ui/hover/hover.js';
import { ILanguageModelToolsService } from '../../../common/tools/languageModelToolsService.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { buildPhrasePool, defaultThinkingMessages, maybePickFunWorkingMessage } from './chatThinkingContentPart.js';
import { getChatWorkingProgressIcon, getCompactCodicon } from '../../chatIcons.js';
import { ChatWorkingProgressLogo } from '../chatWorkingLogo.js';
import { ChatLiveResponseStats } from '../chatLiveResponseStats.js';
import { ChatConfiguration, ChatResponseStats } from '../../../common/constants.js';
import { formatElapsedTime } from '../../../common/chatProgressFormatting.js';
import { autorun, constObservable, derived, observableValue, transaction } from '../../../../../../base/common/observable.js';
import { Link } from '../../../../../../platform/opener/browser/link.js';
import { animateChatProgress } from '../chatProgressAnimation.js';
import { ChatActivityLabelTransition } from './chatActivityLabelTransition.js';
import { ChatDropdownPillActionViewItem } from '../../../../../browser/chatDropdownPill.js';
import { ChatPillsWidget, type IChatPill } from '../../../../../browser/chatPills.js';
import { sessionBackgroundShellsPillOptions, sessionSubagentsPillOptions } from '../../sessionChatPillOptions.js';
import { SessionBackgroundShellsControl } from '../../sessionBackgroundShellsControl.js';
import { renderSubagentChatLinks } from './chatSubagentOpenChat.js';

export class ChatProgressContentPart extends Disposable implements IChatContentPart {
	public readonly domNode: HTMLElement;

	private readonly showSpinner: boolean;
	private readonly isHidden: boolean;
	private readonly persistentProgress: boolean;
	private useShimmer = false;
	private readonly renderedMessage = this._register(new MutableDisposable<IRenderedMarkdown>());
	private readonly renderedOrigin = this._register(new MutableDisposable<IRenderedMarkdown>());
	private readonly shimmerAnimations = this._register(new MutableDisposable<IDisposable>());
	private readonly _fileWidgetStore = this._register(new DisposableStore());
	protected currentContent: IMarkdownString;
	protected progressIconElement: HTMLElement | undefined;
	private readonly progressId: string | undefined;
	private readonly progressAction: IChatContentPartRenderContext['progressMessageAction'];
	private readonly parentSessionResource: string;

	constructor(
		progress: IChatProgressMessage | IChatTask | IChatTaskSerialized | { content: IMarkdownString },
		private readonly chatContentMarkdownRenderer: IMarkdownRenderer,
		context: IChatContentPartRenderContext,
		forceShowSpinner: boolean | undefined,
		forceShowMessage: boolean | undefined,
		icon: ThemeIcon | undefined,
		private readonly toolInvocation: IChatToolInvocation | IChatToolInvocationSerialized | undefined,
		shimmer: boolean | undefined,
		isWorkingProgress: boolean | undefined,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IChatMarkdownAnchorService private readonly chatMarkdownAnchorService: IChatMarkdownAnchorService,
		@IConfigurationService private readonly configurationService: IConfigurationService
	) {
		super();
		this.currentContent = progress.content;
		this.progressId = hasKey(progress, { kind: true }) && progress.kind === 'progressMessage' ? progress.id : undefined;
		this.progressAction = context.progressMessageAction;
		this.parentSessionResource = context.element.sessionResource.toString();
		this.persistentProgress = !!context.suppressProgressShimmer;

		const followingContent = context.content.slice(context.contentIndex + 1);
		this.showSpinner = forceShowSpinner ?? shouldShowSpinner(followingContent, context.element);
		this.isHidden = forceShowMessage !== true && followingContent.some(part => part.kind !== 'progressMessage');
		if (this.isHidden) {
			// Placeholder, don't show the progress message
			this.domNode = $('');
			return;
		}

		if (this.showSpinner && this.configurationService.getValue(AccessibilityWorkbenchSettingId.VerboseChatProgressUpdates)) {
			// this step is in progress, communicate it to SR users
			alert(stripIcons(renderAsPlaintext(progress.content)));
		}
		const isLoadingIcon = !!icon && ThemeIcon.isEqual(icon, ThemeIcon.modify(Codicon.loading, 'spin'));
		// Even if callers request shimmer, only the active (spinner-visible) progress row should animate.
		this.useShimmer = (!!isWorkingProgress || !context.suppressProgressShimmer)
			&& (shimmer ?? (!icon || isLoadingIcon))
			&& this.showSpinner;
		// The persistent footer owns the in-progress signal, so rows without an explicit icon keep the
		// check they show when shimmering instead of a spinner glyph that would compete with it.
		const fallbackIcon = this.showSpinner && !this.persistentProgress ? ThemeIcon.modify(Codicon.loading, 'spin') : Codicon.check;
		const progressIcon = this.useShimmer && !(isWorkingProgress && this.persistentProgress)
			? Codicon.check
			: (icon ?? fallbackIcon);
		const result = this.chatContentMarkdownRenderer.render(progress.content);
		result.element.classList.add('progress-step');
		renderFileWidgets(result.element, this.instantiationService, this.chatMarkdownAnchorService, this._fileWidgetStore);
		this._fileWidgetStore.add(renderSubagentChatLinks(result.element, this.parentSessionResource, this.instantiationService));
		if (this.useShimmer) {
			this.applyShimmer(result.element);
		}
		this.renderToolOrigin(result.element);

		const tooltip: IMarkdownString | undefined = this.createApprovalMessage();
		const progressPart = this._register(instantiationService.createInstance(ChatProgressSubPart, result.element, progressIcon, tooltip));
		this.domNode = progressPart.domNode;
		this.progressIconElement = progressPart.iconElement;
		if (this.useShimmer) {
			this.domNode.classList.add('shimmer-progress');
		}
		this.updateShimmerAnimations();
		this.renderedMessage.value = result;
		if (this.progressAction && this.showSpinner && (!this.persistentProgress || isWorkingProgress)) {
			const detail = append(this.domNode, $('span.chat-progress-action'));
			append(detail, $('span', { 'aria-hidden': 'true' }, '\u00b7 '));
			const link = this._register(instantiationService.createInstance(Link, detail, { label: '', href: '#' }, {
				opener: () => this.progressAction?.get()?.run(),
			}));
			this._register(autorun(reader => {
				const action = this.progressAction!.read(reader);
				detail.hidden = !action;
				if (action) {
					link.link = { label: action.label, href: '#' };
				}
			}));
		}
	}

	tryUpdateProgress(progress: IChatProgressMessage, followingContent: IChatRendererContent[], element: ChatTreeItem): boolean {
		if (!this.progressAction?.get() || !this.progressId || progress.id !== this.progressId
			|| followingContent.some(part => part.kind !== 'progressMessage') || this.isHidden
			|| shouldShowSpinner(followingContent, element) !== this.showSpinner) {
			return false;
		}
		if (this.showSpinner && progress.content.value !== this.currentContent.value
			&& this.configurationService.getValue(AccessibilityWorkbenchSettingId.VerboseChatProgressUpdates)) {
			alert(stripIcons(renderAsPlaintext(progress.content)));
		}
		this.updateMessage(progress.content);
		return true;
	}

	private renderToolOrigin(messageElement: HTMLElement): void {
		this.renderedOrigin.clear();
		const originMessage = this.toolInvocation?.originMessage;
		if (!originMessage) {
			return;
		}
		this.renderedOrigin.value = this.chatContentMarkdownRenderer.render(
			typeof originMessage === 'string' ? new MarkdownString().appendText(originMessage) : originMessage
		);
		messageElement.classList.add('chat-progress-with-origin');
		append(messageElement, $('small.chat-progress-origin', undefined, this.renderedOrigin.value.element));
	}

	/** Limits partial shimmer to the stable leading text of the progress message. */
	private applyShimmer(element: HTMLElement): void {
		const firstChild = element.firstElementChild;
		const messageElement = isHTMLElement(firstChild) && firstChild.tagName === 'P' ? firstChild : element;
		const boundary = this.toolInvocation ? this.computeShimmerBoundary(messageElement) : -1;
		if (boundary <= 0) {
			return;
		}

		element.classList.add('chat-progress-partial-shimmer');
		this.wrapLeadingText(messageElement, boundary);
	}

	/**
	 * How many leading characters of the progress message should shimmer. Ask-question rows
	 * shimmer everything before the ` (` summary; streaming rows shimmer only the stable leading
	 * verb so moving parts (line counts, file names) stay still. Non-positive skips partial shimmer.
	 */
	private computeShimmerBoundary(messageElement: HTMLElement): number {
		if (isAskQuestionsToolInvocation(this.toolInvocation!)) {
			return messageElement.textContent?.indexOf(' (') ?? -1;
		}
		if (IChatToolInvocation.isStreaming(this.toolInvocation!)) {
			return leadingStableTextLength(messageElement);
		}
		return -1;
	}

	private wrapLeadingText(element: HTMLElement, length: number): void {
		let remaining = length;
		const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
		while (remaining > 0) {
			const node = walker.nextNode();
			if (!node) {
				return;
			}

			const text = node.nodeValue ?? '';
			if (!text) {
				continue;
			}

			const shimmerText = text.slice(0, remaining);
			const suffixText = text.slice(remaining);
			const span = $<HTMLSpanElement>('span');
			span.classList.add('chat-progress-shimmer-text');
			span.textContent = shimmerText;
			node.parentNode?.insertBefore(span, node);
			if (suffixText) {
				node.nodeValue = suffixText;
			} else {
				node.parentNode?.removeChild(node);
			}
			remaining -= shimmerText.length;
		}
	}

	/** The element showing the message, which is replaced when the message changes. */
	protected get messageElement(): HTMLElement | undefined {
		return this.renderedMessage.value?.element;
	}

	updateMessage(content: IMarkdownString): void {
		if (this.isHidden) {
			return;
		}

		this.currentContent = content;
		// Render the new message
		const previousElement = this.renderedMessage.value?.element;
		const result = this.chatContentMarkdownRenderer.render(content);
		this.renderedMessage.value = result;
		result.element.classList.add('progress-step');
		this._fileWidgetStore.clear();
		renderFileWidgets(result.element, this.instantiationService, this.chatMarkdownAnchorService, this._fileWidgetStore);
		this._fileWidgetStore.add(renderSubagentChatLinks(result.element, this.parentSessionResource, this.instantiationService));
		if (this.persistentProgress && this.useShimmer) {
			this.applyShimmer(result.element);
		}
		this.renderToolOrigin(result.element);

		// Replace the old message container with the new one
		if (previousElement?.parentElement) {
			previousElement.replaceWith(result.element);
		} else {
			this.domNode.appendChild(result.element);
		}
	}

	protected setShimmerActive(active: boolean): void {
		if (this.useShimmer === active) {
			return;
		}

		this.useShimmer = active;
		this.domNode.classList.toggle('shimmer-progress', active);
		this.updateShimmerAnimations();
	}

	private updateShimmerAnimations(): void {
		this.shimmerAnimations.value = this.useShimmer ? animateChatProgress(this.domNode) : undefined;
		if (!this.useShimmer) {
			this.domNode.classList.remove('chat-progress-animation');
		}
	}

	hasSameContent(other: IChatRendererContent, followingContent: IChatRendererContent[], element: ChatTreeItem): boolean {
		// Progress parts render render until some other content shows up, then they hide.
		// When some other content shows up, need to signal to be rerendered as hidden.
		if (followingContent.some(part => part.kind !== 'progressMessage') && !this.isHidden) {
			return false;
		}

		// Needs rerender when spinner state changes
		const showSpinner = shouldShowSpinner(followingContent, element);

		// Needs rerender when content changes
		if (other.kind === 'progressMessage' && other.content.value !== this.currentContent.value) {
			return false;
		}

		return other.kind === 'progressMessage' && this.showSpinner === showSpinner;
	}

	private createApprovalMessage(): IMarkdownString | undefined {
		return this.toolInvocation && getToolApprovalMessage(this.toolInvocation);
	}
}

function shouldShowSpinner(followingContent: IChatRendererContent[], element: ChatTreeItem): boolean {
	return isResponseVM(element) && !element.isComplete && followingContent.length === 0;
}

/**
 * Length of the leading, non-moving portion of a streaming progress message — the verb before
 * the first digit, `(`, or inline element (e.g. a file anchor). Trailing whitespace is excluded
 * so the shimmer ends on the word rather than the gap before the static suffix.
 */
function leadingStableTextLength(messageElement: HTMLElement): number {
	const fullText = messageElement.textContent ?? '';
	let length = 0;
	for (const node of messageElement.childNodes) {
		if (node.nodeType === Node.TEXT_NODE) {
			const nodeText = node.nodeValue ?? '';
			const movingPart = /[(\d]/.exec(nodeText);
			if (movingPart) {
				length += movingPart.index;
				break;
			}
			length += nodeText.length;
		} else {
			break;
		}
	}
	while (length > 0 && /\s/.test(fullText[length - 1])) {
		length--;
	}
	return length;
}

export class ChatProgressSubPart extends Disposable {
	public readonly domNode: HTMLElement;
	public readonly iconElement: HTMLElement;

	constructor(
		messageElement: HTMLElement,
		icon: ThemeIcon,
		tooltip: IMarkdownString | string | undefined,
		@IHoverService hoverService: IHoverService,
	) {
		super();

		this.domNode = $('.progress-container');
		this.iconElement = $('div');
		this.iconElement.classList.add(...ThemeIcon.asClassNameArray(getCompactCodicon(icon)));
		if (tooltip) {
			this._register(hoverService.setupDelayedHover(this.iconElement, {
				content: tooltip,
				style: HoverStyle.Pointer,
			}));
			this._register(hoverService.setupDelayedHover(messageElement, {
				content: tooltip,
				style: HoverStyle.Pointer,
			}));
		}
		append(this.domNode, this.iconElement);

		messageElement.classList.add('progress-step');
		append(this.domNode, messageElement);
	}
}

const WORKING_LABEL_MIN_DWELL_MS = 1200;
const WORKING_LABEL_ROTATION_MS = 10_000;
/** How long a phrase stays when it changes periodically instead of with the activity. */
const WORKING_LABEL_PERIOD_MS = 20_000;
const DELAYED_PROGRESS_MESSAGE_TIMEOUT_MS = 90_000;
/** How often the delayed-progress message updates the wait it reports. */
const DELAYED_PROGRESS_ELAPSED_REFRESH_MS = 30_000;

type ChatResponsePart = IChatResponseViewModel['response']['value'][number];
type DelayedProgressActivity = 'tool' | 'reasoning' | 'text' | 'edit';

/** The kind of activity that a response part shows, when it is one that the delayed-progress message names. */
function getDelayedProgressActivity(part: ChatResponsePart | undefined): DelayedProgressActivity | undefined {
	switch (part?.kind) {
		case 'toolInvocation':
		case 'toolInvocationSerialized':
			return IChatToolInvocation.isEffectivelyHidden(part) ? undefined : 'tool';
		case 'thinking':
			return (Array.isArray(part.value) ? part.value.some(value => value.length > 0) : !!part.value) ? 'reasoning' : undefined;
		case 'markdownContent':
			return 'text';
		case 'textEditGroup':
		case 'notebookEditGroup':
			// An empty batch only signals that editing of the file started or ended.
			return part.edits.at(-1)?.length ? 'edit' : undefined;
	}
	return undefined;
}

/**
 * Describes a prolonged wait by how long the response has been quiet and the kind of activity that came before.
 * Never includes the content of a part, which is untrusted and may hold prompt or command text.
 */
function getDelayedProgressMessage(element: ChatTreeItem, activity: DelayedProgressActivity | undefined, elapsedMs: number): string {
	const elapsed = formatElapsedTime(elapsedMs);
	if (isResponseVM(element) && element.response.value.length === 0) {
		return localize('persistentProgress.delayed.noResponse', "No response received for {0}", elapsed);
	}
	switch (activity) {
		case 'tool':
			return localize('persistentProgress.delayed.sinceTool', "No update for {0} since the last tool call", elapsed);
		case 'reasoning':
			return localize('persistentProgress.delayed.sinceReasoning', "No update for {0} since the last reasoning step", elapsed);
		case 'text':
			return localize('persistentProgress.delayed.sinceText', "No update for {0} since the last response text", elapsed);
		case 'edit':
			return localize('persistentProgress.delayed.sinceEdit', "No update for {0} since the last edit", elapsed);
	}
	return localize('persistentProgress.delayed.noUpdate', "No update for {0}", elapsed);
}
const lastPickedWorkingLabelByElement = new WeakMap<ChatTreeItem, { label: string; pickedAt: number; progressStep?: number }>();
const lastPickedLegacyWorkingLabelByElement = new Map<string, { label: string; pickedAt: number }>();

function pickLegacyWorkingLabel(elementId: string, configurationService: IConfigurationService): string {
	const now = Date.now();
	for (const [id, entry] of lastPickedLegacyWorkingLabelByElement) {
		if (now - entry.pickedAt >= WORKING_LABEL_MIN_DWELL_MS) {
			lastPickedLegacyWorkingLabelByElement.delete(id);
		}
	}
	const existing = lastPickedLegacyWorkingLabelByElement.get(elementId);
	if (existing && now - existing.pickedAt < WORKING_LABEL_MIN_DWELL_MS) {
		existing.pickedAt = now;
		return existing.label;
	}
	const fun = maybePickFunWorkingMessage(configurationService);
	const label = fun ?? (() => {
		const pool = buildPhrasePool(defaultThinkingMessages, configurationService);
		return pool[Math.floor(Math.random() * pool.length)];
	})();
	lastPickedLegacyWorkingLabelByElement.set(elementId, { label, pickedAt: now });
	return label;
}

function pickNextWorkingLabel(configurationService: IConfigurationService, current: string | undefined): string {
	const fun = maybePickFunWorkingMessage(configurationService);
	if (fun && fun !== current) {
		return fun;
	}
	const pool = buildPhrasePool(defaultThinkingMessages, configurationService);
	const alternatives = pool.filter(label => label !== current);
	const candidates = alternatives.length ? alternatives : pool;
	return candidates[Math.floor(Math.random() * candidates.length)];
}

/** Whether phrases change periodically, so that the response stats shown after them are not moved by every activity. */
function changesWorkingLabelPeriodically(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<ChatResponseStats>(ChatConfiguration.ResponseStats) === ChatResponseStats.ProgressWithMessage;
}

/** Replaces the phrase {@link pickWorkingLabel} keeps for the running activity, so a long one does not look stalled. */
function replaceWorkingLabel(element: ChatTreeItem, configurationService: IConfigurationService): void {
	const existing = lastPickedWorkingLabelByElement.get(element);
	if (existing) {
		existing.label = pickNextWorkingLabel(configurationService, existing.label);
		existing.pickedAt = Date.now();
	}
}

/**
 * Keeps labels stable within an activity and gives new phrases a minimum dwell time. A phrase that
 * changes periodically stays for its whole period instead, whatever the activity.
 */
export function pickWorkingLabel(element: ChatTreeItem, configurationService: IConfigurationService, progressStep?: number): string {
	if (progressStep === undefined) {
		return pickLegacyWorkingLabel(element.id, configurationService);
	}
	const now = Date.now();
	const existing = lastPickedWorkingLabelByElement.get(element);
	if (existing) {
		const sameActivity = progressStep !== undefined && existing.progressStep === progressStep;
		existing.progressStep = progressStep;
		const age = now - existing.pickedAt;
		if (changesWorkingLabelPeriodically(configurationService) ? age < WORKING_LABEL_PERIOD_MS : sameActivity || age < WORKING_LABEL_MIN_DWELL_MS) {
			return existing.label;
		}
	}

	const label = pickNextWorkingLabel(configurationService, existing?.label);
	lastPickedWorkingLabelByElement.set(element, { label, pickedAt: now, progressStep });
	return label;
}

const imageGenerationMessages = [
	localize('imageProgress.mixing', "Mixing the colors"),
	localize('imageProgress.sketching', "Sketching the scene"),
	localize('imageProgress.color', "Adding a splash of color"),
	localize('imageProgress.pixels', "Bringing pixels to life"),
	localize('imageProgress.possibilities', "Painting the possibilities"),
	localize('imageProgress.brushstrokes', "Laying down the brushstrokes"),
	localize('imageProgress.canvas', "Giving imagination a canvas"),
	localize('imageProgress.ideas', "Turning ideas into pixels"),
];
const imageGenerationMessageIntervalMs = 4000;

export class ChatWorkingProgressContentPart extends ChatProgressContentPart implements IChatContentPart {
	private explicitContent: IMarkdownString | undefined;
	/** The latest requested label, which the persistent footer may still be wiping to. */
	private targetContent: IMarkdownString;
	private isActive: boolean;
	private progressStep: number | undefined;
	private showDelayedProgressMessage: boolean;
	private showingDelayedProgressMessage = false;
	/** Measures the current wait with a clock that does not change when the time of the system is set. */
	private readonly delayedProgressWait = StopWatch.create();
	/** The wait that the delayed-progress message reports, which only changes when its scheduler runs. */
	private delayedProgressElapsedMs = DELAYED_PROGRESS_MESSAGE_TIMEOUT_MS;
	/** The kind of the response activity that began the current wait, when the activity is known to be at the end of the response. */
	private delayedProgressActivity: DelayedProgressActivity | undefined;
	private responseTail: ChatResponsePart | undefined;
	private responseTailIndex = -1;
	private responsePartCount = 0;
	/** Changes when the part at the end of the response is updated in place. */
	private responseTailRevision = 0;
	/** Set while only the reported wait changes, which is not a new activity to wipe to. */
	private refreshingDelayedProgressMessage = false;
	private showingUnresponsiveToolMessage = false;
	private responseComplete = false;
	private showsResponseStats = false;
	private readonly contextElement: ChatTreeItem;
	private readonly workingLogo: ChatWorkingProgressLogo | undefined;
	private readonly labelTransition: ChatActivityLabelTransition | undefined;
	private readonly delayedProgressMessageScheduler: RunOnceScheduler | undefined;
	private readonly imageGenerationMessageScheduler: RunOnceScheduler | undefined;
	private readonly workingLabelRotationScheduler: RunOnceScheduler | undefined;
	private imageGeneration: boolean;
	private imageGenerationMessageIndex = 0;
	private readonly backgroundActivity = observableValue<IChatWorkingProgress['backgroundActivity']>(this, undefined);
	private readonly backgroundActivityLabel = observableValue(this, '');

	constructor(
		workingProgress: IChatWorkingProgress,
		chatContentMarkdownRenderer: IMarkdownRenderer,
		context: IChatContentPartRenderContext,
		@IInstantiationService instantiationService: IInstantiationService,
		@IChatMarkdownAnchorService chatMarkdownAnchorService: IChatMarkdownAnchorService,
		@IConfigurationService private readonly workingConfigurationService: IConfigurationService,
		@ILanguageModelToolsService languageModelToolsService: ILanguageModelToolsService,
		@IProductService productService: IProductService,
		@IChatWidgetService chatWidgetService: IChatWidgetService,
	) {
		const explicitContent = workingProgress.content;
		const isActive = workingProgress.isActive ?? true;
		const imageGeneration = !!context.suppressProgressShimmer && !!workingProgress.imageGeneration;
		const isInsiders = productService.quality === 'insider';
		const progressMessage: IChatProgressMessage = {
			kind: 'progressMessage',
			content: imageGeneration
				? new MarkdownString().appendText(imageGenerationMessages[0])
				: explicitContent ?? new MarkdownString().appendText(pickWorkingLabel(context.element, workingConfigurationService, workingProgress.progressStep))
		};
		super(progressMessage, chatContentMarkdownRenderer, context,
			context.suppressProgressShimmer ? isActive : undefined,
			context.suppressProgressShimmer ? true : undefined,
			context.suppressProgressShimmer ? getChatWorkingProgressIcon(productService.quality) : undefined,
			undefined,
			context.suppressProgressShimmer ? isActive : true,
			context.suppressProgressShimmer ? true : undefined,
			instantiationService, chatMarkdownAnchorService, workingConfigurationService);
		if (context.suppressProgressShimmer) {
			this.domNode.classList.add('chat-working-progress');
			this.domNode.classList.toggle('chat-working-progress-active', isActive);
			if (!this.progressIconElement) {
				throw new Error('Working progress requires an icon container');
			}
			this.progressIconElement.classList.add('chat-progress-icon', isInsiders ? 'chat-working-progress-icon-insiders' : 'chat-working-progress-icon-stable');
			this.progressIconElement.setAttribute('aria-hidden', 'true');
			this.workingLogo = this._register(instantiationService.createInstance(ChatWorkingProgressLogo, isInsiders ? 'insider' : 'stable'));
			this.workingLogo.domNode.classList.add('chat-working-logo-compact');
			this.workingLogo.setActive(isActive);
			this.progressIconElement.appendChild(this.workingLogo.domNode);
			this.labelTransition = this._register(instantiationService.createInstance(ChatActivityLabelTransition, {
				getElement: () => this.messageElement,
				shouldAnimate: () => !this.refreshingDelayedProgressMessage && this.targetContent.value !== this.currentContent.value,
				showTarget: () => {
					if (this.targetContent.value !== this.currentContent.value) {
						this.updateMessage(this.targetContent);
					}
					this.updateGenericLabelState();
				},
			}));
		}
		this.explicitContent = explicitContent;
		this.targetContent = this.currentContent;
		this.isActive = isActive;
		this.imageGeneration = imageGeneration;
		this.progressStep = workingProgress.progressStep;
		this.showDelayedProgressMessage = workingProgress.showDelayedProgressMessage ?? false;
		this.contextElement = context.element;
		this.trackResponseTail();
		this.updateGenericLabelState();
		transaction(tx => {
			this.backgroundActivity.set(workingProgress.backgroundActivity, tx);
			this.backgroundActivityLabel.set(this.workingLabel, tx);
		});
		if (this.workingLogo && context.backgroundActivityPillSections) {
			const response = context.element;
			const backgroundShells = this._register(instantiationService.createInstance(SessionBackgroundShellsControl, constObservable({
				backgroundShells: context.backgroundActivityPillSections.backgroundShells,
			})));
			const sources = {
				subagents: context.backgroundActivityPillSections.subagents,
				backgroundShells: backgroundShells.sections,
			};
			const combinedPillOptions = {
				...sessionBackgroundShellsPillOptions,
				widgetId: 'chatBackgroundActivity',
				title: localize('persistentProgress.backgroundActivity', "Background Activity"),
			};
			const activityPills = ([
				['subagents', sessionSubagentsPillOptions],
				['backgroundShells', sessionBackgroundShellsPillOptions],
				['combined', combinedPillOptions],
			] as const).map(([kind, pillOptions]) => {
				const label = derived(reader => {
					const activity = this.backgroundActivity.read(reader);
					const combined = !!activity?.subagents && !!activity.backgroundShells;
					return kind === 'combined'
						? combined ? this.backgroundActivityLabel.read(reader) : undefined
						: combined ? undefined : activity?.[kind];
				});
				const action = this._register(new Action(`chat.progress.${kind}`));
				this._register(autorun(reader => {
					action.label = label.read(reader) ?? '';
				}));
				const sections = derived(reader => {
					if (!label.read(reader) || (isResponseVM(response) && !response.model.isIncomplete.read(reader))) {
						return [];
					}
					if (kind !== 'combined') {
						return sources[kind]?.read(reader) ?? [];
					}
					return (['subagents', 'backgroundShells'] as const).flatMap(source =>
						(sources[source]?.read(reader) ?? []).map(section => ({
							...section,
							entries: section.entries.map(entry => ({ ...entry, id: `${source}:${entry.id}` })),
						})));
				});
				const pill: IChatPill = {
					action,
					createActionViewItem: options => instantiationService.createInstance(ChatDropdownPillActionViewItem, action, options, sections, {
						...pillOptions,
						summaryLabel: () => action.label,
						summaryAriaLabel: () => kind === 'subagents'
							? localize('persistentProgress.showSubagents', "{0}. Show Subagents", action.label)
							: kind === 'backgroundShells'
								? localize('persistentProgress.showBackgroundShells', "{0}. Show Background Shells", action.label)
								: localize('persistentProgress.showBackgroundActivity', "{0}. Show Background Activity", action.label),
					}),
				};
				return { pill, sections };
			});
			const pills = this._register(instantiationService.createInstance(ChatPillsWidget, {
				pills: derived(reader => activityPills.flatMap(({ pill, sections }) => sections.read(reader).some(section => section.entries.length > 0) ? [pill] : [])),
			}, { ariaLabel: combinedPillOptions.title }));
			pills.element.classList.add('chat-working-activities');
			this.progressIconElement?.after(pills.element);
			this._register(pills.onDidRemoveFocusedPill(() => chatWidgetService.getWidgetBySessionResource(response.sessionResource)?.focusInput()));
			this._register(autorun(reader => {
				this.domNode.classList.toggle('chat-working-progress-has-activities', pills.isVisible.read(reader));
			}));
		}
		if (this.workingLogo && isResponseVM(context.element)) {
			const response = constObservable(context.element.model);
			// The response's stats lead the footer, where styles hide a generic phrase while they show, or end it after its label.
			const leadingStats = this._register(instantiationService.createInstance(ChatLiveResponseStats, ChatResponseStats.Progress, response));
			leadingStats.element.classList.add('chat-working-progress-leading-stats');
			this.progressIconElement?.after(leadingStats.element);
			const trailingStats = this._register(instantiationService.createInstance(ChatLiveResponseStats, ChatResponseStats.ProgressWithMessage, response));
			trailingStats.element.classList.add('chat-working-progress-trailing-stats');
			this.domNode.appendChild(trailingStats.element);
			this._register(autorun(reader => {
				const showsTrailingStats = trailingStats.isShown.read(reader);
				this.showsResponseStats = leadingStats.isShown.read(reader) || showsTrailingStats;
				// Styles rest the separator of the trailing stats in the chevron slot of the activities.
				this.domNode.classList.toggle('chat-working-progress-has-trailing-stats', showsTrailingStats);
				this.updateActiveState();
			}));
		}
		this.delayedProgressMessageScheduler = this.workingLogo
			? this._register(new RunOnceScheduler(() => this.showDelayedProgress(), DELAYED_PROGRESS_MESSAGE_TIMEOUT_MS))
			: undefined;
		this.imageGenerationMessageScheduler = this.workingLogo
			? this._register(new RunOnceScheduler(() => this.rotateImageGenerationMessage(), imageGenerationMessageIntervalMs))
			: undefined;
		this.workingLabelRotationScheduler = this.workingLogo
			? this._register(new RunOnceScheduler(() => this.rotateWorkingLabel(), WORKING_LABEL_ROTATION_MS))
			: undefined;
		if (this.workingLogo && isResponseVM(context.element)) {
			this._register(context.element.model.onDidChange(() => this.onResponseActivity()));
		}
		this.updateDelayedProgressMessageScheduler();
		this.updateImageGenerationMessageScheduler();
		this.updateWorkingLabelRotationScheduler();

		// Keep the replacement anchor, but never leave disposed progress visible.
		this._register(toDisposable(() => hide(this.domNode)));
		const response = context.element;
		if (isResponseVM(response)) {
			this._register(autorun(reader => {
				this.responseComplete = !response.model.isIncomplete.read(reader);
				if (this.workingLogo) {
					// Preserve the footer's footprint until the renderer swaps in the response toolbar.
					this.domNode.style.visibility = this.responseComplete ? 'hidden' : '';
					this.domNode.ariaHidden = this.responseComplete ? 'true' : null;
				} else {
					setVisibility(!this.responseComplete, this.domNode);
				}
				this.updateActiveState();
				this.updateImageGenerationMessageScheduler();
				this.updateWorkingLabelRotationScheduler();
				this.onResponseActivity();
			}));
		}

		this._register(languageModelToolsService.onDidPrepareToolCallBecomeUnresponsive(e => {
			if (!this.imageGeneration && isEqual(context.element.sessionResource, e.sessionResource) && (!this.workingLogo || !this.explicitContent || this.showingUnresponsiveToolMessage)) {
				this.updateWorkingContent(new MarkdownString(localize('toolCallUnresponsive', "Waiting for tool '{0}' to respond...", e.toolData.displayName)), true, false, this.progressStep, false);
				this.showingUnresponsiveToolMessage = true;
			}
		}));
	}

	get workingLabel(): string {
		return renderAsPlaintext(this.targetContent);
	}

	/** Returns whether the rendered progress changed. */
	updateWorkingContent(content: IMarkdownString | undefined, isActive = this.isActive, announce: IChatWorkingProgress['announce'] = false, progressStep = this.progressStep, showDelayedProgressMessage = this.showDelayedProgressMessage, imageGeneration = false, backgroundActivity: IChatWorkingProgress['backgroundActivity'] = undefined): boolean {
		this.showingUnresponsiveToolMessage = false;
		const backgroundActivityChanged = !structuralEquals(backgroundActivity, this.backgroundActivity.get());
		const previousExplicitContent = this.explicitContent;
		const previousIsActive = this.isActive;
		const previousImageGeneration = this.imageGeneration;
		const previousProgressStep = this.progressStep;
		const previousShowDelayedProgressMessage = this.showDelayedProgressMessage;
		const shouldResetDelayedProgress = previousExplicitContent?.value !== content?.value
			|| previousProgressStep !== progressStep
			|| (!previousShowDelayedProgressMessage && showDelayedProgressMessage);
		this.explicitContent = content;
		this.isActive = isActive;
		this.imageGeneration = !!this.workingLogo && imageGeneration;
		if (this.imageGeneration !== previousImageGeneration) {
			this.imageGenerationMessageIndex = 0;
		}
		this.progressStep = progressStep;
		this.showDelayedProgressMessage = showDelayedProgressMessage;
		const responseChangedWithoutNotice = this.resyncResponseTail();
		if (previousExplicitContent?.value !== content?.value || (!previousShowDelayedProgressMessage && showDelayedProgressMessage) || responseChangedWithoutNotice) {
			// This wait began with a change of the label, or of the response without notice, instead of with response activity.
			this.delayedProgressActivity = undefined;
		}
		if (!showDelayedProgressMessage || !isActive || shouldResetDelayedProgress) {
			this.showingDelayedProgressMessage = false;
		}
		this.updateDelayedProgressMessageScheduler(shouldResetDelayedProgress);
		this.updateImageGenerationMessageScheduler();
		this.updateWorkingLabelRotationScheduler(previousProgressStep !== progressStep);
		const resolvedContent = this.resolveWorkingContent();
		if (this.workingLogo && content?.value === previousExplicitContent?.value && resolvedContent.value === this.targetContent.value && isActive === previousIsActive && !backgroundActivityChanged) {
			return false;
		}
		const shouldAnnounce = announce && !!this.workingLogo
			&& ((!!content && content.value !== previousExplicitContent?.value) || (this.imageGeneration && !previousImageGeneration))
			&& this.workingConfigurationService.getValue(AccessibilityWorkbenchSettingId.VerboseChatProgressUpdates);
		if (this.workingLogo) {
			this.updateActiveState();
		}
		this.showWorkingContent(resolvedContent);
		transaction(tx => {
			if (backgroundActivityChanged) {
				this.backgroundActivity.set(backgroundActivity, tx);
			}
			this.backgroundActivityLabel.set(this.workingLabel, tx);
		});
		if (shouldAnnounce) {
			const message = stripIcons(renderAsPlaintext(resolvedContent));
			if (announce === 'polite') {
				status(message);
			} else {
				alert(message);
			}
		}
		return true;
	}

	private updateActiveState(): void {
		if (!this.workingLogo) {
			return;
		}
		const active = this.isActive && !this.responseComplete;
		this.domNode.classList.toggle('chat-working-progress-active', active);
		this.workingLogo.setActive(active);
		// Stats that count up in the footer already show that the response is working.
		this.setShimmerActive(active && !this.showsResponseStats);
	}

	/** Shows a label, which the persistent footer wipes to, and restarts the phrase rotation when it is a new one. */
	private showWorkingContent(content: IMarkdownString): void {
		const changed = content.value !== this.targetContent.value;
		this.targetContent = content;
		if (this.labelTransition) {
			this.labelTransition.update();
		} else {
			this.updateMessage(content);
		}
		this.updateWorkingLabelRotationScheduler(changed);
	}

	private resolveWorkingContent(): IMarkdownString {
		if (this.imageGeneration) {
			return new MarkdownString().appendText(imageGenerationMessages[this.imageGenerationMessageIndex]);
		}
		if (this.showingDelayedProgressMessage) {
			return new MarkdownString().appendText(getDelayedProgressMessage(this.contextElement, this.delayedProgressActivity, this.delayedProgressElapsedMs));
		}
		return this.explicitContent ?? new MarkdownString().appendText(pickWorkingLabel(this.contextElement, this.workingConfigurationService, this.progressStep));
	}

	private updateDelayedProgressMessageScheduler(reset = false): void {
		if (!this.delayedProgressMessageScheduler) {
			return;
		}
		if (this.imageGeneration || !this.showDelayedProgressMessage || !this.isActive || this.responseComplete) {
			this.delayedProgressMessageScheduler.cancel();
			return;
		}
		if (reset || (!this.showingDelayedProgressMessage && !this.delayedProgressMessageScheduler.isScheduled())) {
			this.delayedProgressWait.reset();
			this.delayedProgressMessageScheduler.schedule();
		}
	}

	private shouldRotateImageGenerationMessage(): boolean {
		return this.imageGeneration && this.isActive
			&& !(isResponseVM(this.contextElement) && (this.contextElement.isComplete || this.contextElement.isCanceled));
	}

	private updateImageGenerationMessageScheduler(): void {
		if (!this.shouldRotateImageGenerationMessage()) {
			this.imageGenerationMessageScheduler?.cancel();
		} else if (!this.imageGenerationMessageScheduler?.isScheduled()) {
			this.imageGenerationMessageScheduler?.schedule();
		}
	}

	private rotateImageGenerationMessage(): void {
		if (!this.shouldRotateImageGenerationMessage()) {
			return;
		}
		this.imageGenerationMessageIndex = (this.imageGenerationMessageIndex + 1) % imageGenerationMessages.length;
		this.showWorkingContent(this.resolveWorkingContent());
		this.updateImageGenerationMessageScheduler();
	}

	/** Whether the label is a generic phrase instead of one that names a state. */
	private showsGenericLabel(): boolean {
		return !this.explicitContent && !this.imageGeneration && !this.showingDelayedProgressMessage;
	}

	/** Marks the persistent footer while the label it shows is a generic phrase. */
	private updateGenericLabelState(): void {
		if (this.workingLogo) {
			this.domNode.classList.toggle('chat-working-progress-generic-label', this.showsGenericLabel());
		}
	}

	/**
	 * Only generic phrases rotate: once one has been shown for a while without new activity, or at the
	 * end of its period when phrases change periodically. Other labels name a state that still holds.
	 */
	private shouldRotateWorkingLabel(): boolean {
		return this.showsGenericLabel() && this.progressStep !== undefined && this.isActive && !this.responseComplete;
	}

	/** How long until the phrase shown is due to rotate, when it is scheduled now. */
	private getWorkingLabelRotationDelay(): number {
		if (!changesWorkingLabelPeriodically(this.workingConfigurationService)) {
			return WORKING_LABEL_ROTATION_MS;
		}
		// A period runs from when the phrase was picked, so new activity does not extend it.
		const pickedAt = lastPickedWorkingLabelByElement.get(this.contextElement)?.pickedAt ?? Date.now();
		return Math.max(0, pickedAt + WORKING_LABEL_PERIOD_MS - Date.now());
	}

	private updateWorkingLabelRotationScheduler(reset = false): void {
		if (!this.workingLabelRotationScheduler) {
			return;
		}
		if (!this.shouldRotateWorkingLabel()) {
			this.workingLabelRotationScheduler.cancel();
		} else if (reset || !this.workingLabelRotationScheduler.isScheduled()) {
			this.workingLabelRotationScheduler.schedule(this.getWorkingLabelRotationDelay());
		}
	}

	private rotateWorkingLabel(): void {
		if (!this.shouldRotateWorkingLabel()) {
			return;
		}
		// A periodic phrase is replaced where it is picked, once its period is over.
		if (!changesWorkingLabelPeriodically(this.workingConfigurationService)) {
			replaceWorkingLabel(this.contextElement, this.workingConfigurationService);
		}
		this.showWorkingContent(this.resolveWorkingContent());
	}

	/** Finds the part at the end of the response, with a revision that changes when the part is updated in place. */
	private findResponseTail(): { readonly parts: readonly ChatResponsePart[]; readonly index: number; readonly tail: ChatResponsePart | undefined; readonly revision: number } {
		const parts = isResponseVM(this.contextElement) ? this.contextElement.response.value : [];
		const index = parts.findLastIndex(part => part.kind !== 'undoStop' && part.kind !== 'codeblockUri');
		const tail = index < 0 ? undefined : parts[index];
		let revision = 0;
		switch (tail?.kind) {
			case 'toolInvocation':
				revision = IChatToolInvocation.isComplete(tail) ? 1 : 0;
				break;
			case 'textEditGroup':
			case 'notebookEditGroup':
				revision = tail.edits.length;
				break;
			case 'thinking':
				revision = tail.reasoningDurationMs ?? -1;
				break;
			case 'markdownContent':
				revision = tail.content.value.length;
				break;
		}
		return { parts, index, tail, revision };
	}

	/**
	 * Names the activity only when the end of the response follows from the end seen before: a part added
	 * after it, or that part updated in place. Earlier parts also change in place, and a retry removes
	 * parts, which says nothing about the kind of the activity.
	 */
	private trackResponseTail(): DelayedProgressActivity | undefined {
		const { parts, index, tail, revision } = this.findResponseTail();
		const previousIndex = this.responseTailIndex;
		const added = index > previousIndex && (previousIndex < 0 || parts[previousIndex] === this.responseTail);
		const revised = revision !== this.responseTailRevision;
		const updated = index === previousIndex && tail?.kind === this.responseTail?.kind
			// Text is replaced by a new part as it grows, and also when nothing was added to it.
			&& (tail?.kind === 'markdownContent' ? revised : revised || tail !== this.responseTail);
		const changed = (added || updated) && (tail?.kind !== 'markdownContent' || revision > 0);
		this.responsePartCount = parts.length;
		this.responseTailIndex = index;
		this.responseTail = tail;
		this.responseTailRevision = revision;
		return changed ? getDelayedProgressActivity(tail) : undefined;
	}

	/** Returns whether the response changed without a change event, as when a retry removes parts or a part is updated quietly. */
	private resyncResponseTail(): boolean {
		const { parts, index, tail, revision } = this.findResponseTail();
		if (parts.length === this.responsePartCount && index === this.responseTailIndex && tail === this.responseTail && revision === this.responseTailRevision) {
			return false;
		}
		this.trackResponseTail();
		return true;
	}

	private onResponseActivity(): void {
		this.delayedProgressActivity = this.trackResponseTail();
		if (!this.showDelayedProgressMessage || !this.isActive) {
			return;
		}
		const wasShowingDelayedProgress = this.showingDelayedProgressMessage;
		this.showingDelayedProgressMessage = false;
		if (wasShowingDelayedProgress) {
			this.showWorkingContent(this.resolveWorkingContent());
		}
		this.updateDelayedProgressMessageScheduler(true);
	}

	private showDelayedProgress(): void {
		if (!this.showDelayedProgressMessage || !this.isActive || this.responseComplete) {
			return;
		}
		if (isResponseVM(this.contextElement) && this.contextElement.response.value.some(part =>
			(part.kind === 'toolInvocation' && !IChatToolInvocation.isComplete(part))
			|| (part.kind === 'progressTask' && !part.deferred.isSettled))) {
			return;
		}
		// Later runs only update the wait already reported, which is not announced again.
		const refresh = this.showingDelayedProgressMessage;
		this.showingDelayedProgressMessage = true;
		if (this.resyncResponseTail()) {
			this.delayedProgressActivity = undefined;
		}
		// Timers run late while the window is in the background, so the wait is measured instead of counted.
		const reportedElapsedMs = refresh ? this.delayedProgressElapsedMs + DELAYED_PROGRESS_ELAPSED_REFRESH_MS : DELAYED_PROGRESS_MESSAGE_TIMEOUT_MS;
		this.delayedProgressElapsedMs = Math.max(reportedElapsedMs, this.delayedProgressWait.elapsed());
		const content = this.resolveWorkingContent();
		this.refreshingDelayedProgressMessage = refresh;
		try {
			this.showWorkingContent(content);
		} finally {
			this.refreshingDelayedProgressMessage = false;
		}
		this.delayedProgressMessageScheduler?.schedule(DELAYED_PROGRESS_ELAPSED_REFRESH_MS);
		if (!refresh && this.workingConfigurationService.getValue(AccessibilityWorkbenchSettingId.VerboseChatProgressUpdates)) {
			status(stripIcons(renderAsPlaintext(content)));
		}
	}

	override hasSameContent(other: IChatRendererContent, followingContent: IChatRendererContent[], element: ChatTreeItem): boolean {
		return other.kind === 'working'
			&& other.content?.value === this.explicitContent?.value
			&& (other.isActive ?? true) === this.isActive
			&& structuralEquals(other.backgroundActivity, this.backgroundActivity.get())
			&& other.progressStep === this.progressStep
			&& (other.showDelayedProgressMessage ?? false) === this.showDelayedProgressMessage;
	}
}

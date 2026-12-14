/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../base/browser/dom.js';
import { $ } from '../../../../../../base/browser/dom.js';
import { ButtonWithIcon } from '../../../../../../base/browser/ui/button/button.js';
import { toAction, type IAction } from '../../../../../../base/common/actions.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, type IObservable } from '../../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { IClipboardService } from '../../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { IMarkdownRenderer } from '../../../../../../platform/markdown/browser/markdownRenderer.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { formatFusionPassDuration, getFusionPassLabel, getFusionPassOutcome, getFusionPassSentence, isFusionPassMovedPast, getFusionPassAnswerIndex, type FusionPassStatus, type IFusionPassCostInput, type IFusionPassState } from '../../../common/chatFusionPasses.js';
import { IChatFusionPassData, IChatSubagentToolInvocationData, IChatToolInvocation, IChatToolInvocationSerialized } from '../../../common/chatService/chatService.js';
import { CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID } from '../../../common/constants.js';
import { ILanguageModelChatMetadata, ILanguageModelsService } from '../../../common/languageModels.js';
import { getChatSessionType } from '../../../common/model/chatUri.js';
import { IChatRendererContent, IChatResponseViewModel, isResponseVM } from '../../../common/model/chatViewModel.js';
import { ChatTreeItem } from '../../chat.js';
import { getModelProviderLogo } from '../input/modelPicker/modelProviderIcons.js';
import { IChatContentPart, IChatContentPartRenderContext } from './chatContentParts.js';
import { ChatCollapsibleContentPart } from './chatCollapsibleContentPart.js';
import { createModelProviderLogo, observeModelLogosEnabled, setModelProviderLogo } from './chatModelProviderLogo.js';
import { ChatThinkingStyleContentPart } from './chatThinkingStyleContentPart.js';
import './media/chatFusionPass.css';

const passRowClass = 'chat-fusion-pass';
const hiddenOutputClass = 'chat-fusion-pass-output-hidden';
/** A node of a pass's output, which hangs on the pass's line under its row. */
const ownedOutputClass = 'chat-fusion-pass-owned';
const firstOwnedOutputClass = 'chat-fusion-pass-owned-first';
const lastOwnedOutputClass = 'chat-fusion-pass-owned-last';
/** A review pass ran in a conversation of its own, so nothing that follows its row is its output. */
const reviewPassClass = 'chat-fusion-pass-review';

/**
 * The kinds of response parts a pass's output is made of. Anything else that follows a pass row, such as a request
 * for input, an error, or the response's changes summary and turn pills, is the response's own and stays visible.
 */
const passOutputKinds: ReadonlySet<string> = new Set<IChatRendererContent['kind']>([
	'markdownContent', 'thinking', 'toolInvocation', 'toolInvocationSerialized', 'textEditGroup', 'notebookEditGroup',
	'externalEdit', 'hook', 'progressMessage', 'progressTask', 'progressTaskSerialized', 'workspaceEdit',
]);

/** The reader's own choices, per response and pass, which win over the collapse rule and survive re-rendering. */
const readerChoices = new WeakMap<object, Map<string, boolean>>();

/** The time a running pass last showed, per response and pass, which a pass stopped from this window keeps when re-rendered. */
const lastElapsedTimes = new WeakMap<object, Map<string, number>>();

export function isFusionPassToolInvocation(content: IChatRendererContent): content is (IChatToolInvocation | IChatToolInvocationSerialized) & { toolSpecificData: IChatSubagentToolInvocationData & { fusionPass: IChatFusionPassData } } {
	return (content.kind === 'toolInvocation' || content.kind === 'toolInvocationSerialized')
		&& content.toolSpecificData?.kind === 'subagent' && !!content.toolSpecificData.fusionPass;
}

interface IFusionPassView {
	readonly status: FusionPassStatus;
	readonly data: IChatSubagentToolInvocationData;
	readonly pass: IChatFusionPassData;
}

function readPass(toolInvocation: IChatToolInvocation | IChatToolInvocationSerialized): IFusionPassView | undefined {
	const data = toolInvocation.toolSpecificData;
	if (data?.kind !== 'subagent' || !data.fusionPass) {
		return undefined;
	}
	const status: FusionPassStatus = data.phaseStatus ?? (IChatToolInvocation.isComplete(toolInvocation) ? 'succeeded' : 'running');
	return { status, data, pass: data.fusionPass };
}

/**
 * A Copilot Fusion pass shown inline (`chat.experimental.fusionInlinePasses.enabled`), like the routing line:
 * the provider's logo, a sentence naming the model, the outcome as text and the duration. A review's verdict is the
 * row's own output; a pass in the main conversation owns the transcript that follows it until the next pass, which
 * hangs on a line under its row, and closing the row hides that output. The pass whose output became the answer has
 * no disclosure. Once a pass ends, its own chat holds its final output, which opens as a read-only chat.
 */
export class ChatFusionPassContentPart extends ChatThinkingStyleContentPart implements IChatContentPart {

	private _logoElement: HTMLElement | undefined;
	private _titleElement: HTMLElement | undefined;
	private _outcomeElement: HTMLElement | undefined;
	private _durationElement: HTMLElement | undefined;
	private _failureElement: HTMLElement | undefined;
	private _copyButton: HTMLElement | undefined;
	private _openChatButton: HTMLElement | undefined;
	private _outputContainer: HTMLElement | undefined;
	private readonly _outputDisposables = this._register(new DisposableStore());
	private readonly _durationTimer = this._register(new MutableDisposable());
	private readonly _siblingObserver = this._register(new MutableDisposable());
	private readonly _ownedNodes = new Set<HTMLElement>();
	private _renderedOutput: string | undefined;
	private _icon: ThemeIcon | undefined;
	private _expandable = false;
	private _isAnswer = false;
	private _runEnded = false;
	private _outputHidden: boolean | undefined;
	private _ownsOutput = false;
	/** Whether the row first showed while its run was going; saved output from an earlier run starts closed. */
	private readonly _isLive: boolean;
	private _applyingAutoExpansion = false;
	private _lastKey: string | undefined;
	private readonly _logosEnabled: IObservable<boolean>;
	private _modelCache: { readonly modelId: string; readonly name: string; readonly metadata: ILanguageModelChatMetadata | undefined } | undefined;

	protected override get collapsibleKind(): string {
		return 'fusionPass';
	}

	constructor(
		private readonly toolInvocation: IChatToolInvocation | IChatToolInvocationSerialized,
		private readonly renderContext: IChatContentPartRenderContext,
		private readonly markdownRenderer: IMarkdownRenderer,
		@IHoverService hoverService: IHoverService,
		@IConfigurationService configurationService: IConfigurationService,
		@ITelemetryService telemetryService: ITelemetryService,
		@ILanguageModelsService private readonly languageModelsService: ILanguageModelsService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@ICommandService private readonly commandService: ICommandService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
	) {
		super('', renderContext, undefined, hoverService, configurationService, telemetryService);
		const response = isResponseVM(renderContext.element) ? renderContext.element : undefined;
		this._isLive = !!response && !response.isComplete && !response.isCanceled;
		this._logosEnabled = observeModelLogosEnabled(configurationService);

		const node = this.domNode;
		node.classList.add(passRowClass);
		node.classList.toggle(reviewPassClass, readPass(toolInvocation)?.pass.scope === 'review');
		node.dataset.fusionPass = toolInvocation.toolCallId;

		this._register(this.languageModelsService.onDidChangeLanguageModels(() => {
			this._modelCache = undefined;
			this._update();
		}));
		this._register(autorun(reader => {
			this._logosEnabled.read(reader);
			this._update();
		}));
		if (toolInvocation.kind === 'toolInvocation') {
			this._register(autorun(reader => {
				toolInvocation.state.read(reader);
				this._update();
			}));
		} else {
			this._update();
		}
		if (response) {
			// Another pass starting or the run ending moves the run past this pass.
			this._register(response.model.onDidChange(() => this._update()));
		}
		this._register(autorun(reader => {
			this._isExpanded.read(reader);
			this._applyOwnedOutputVisibility();
		}));
		this._watchSiblings();
	}

	protected override createCollapseButton(container: HTMLElement): ButtonWithIcon | undefined {
		const button = super.createCollapseButton(container);
		if (!button) {
			return undefined;
		}
		// The provider's logo leads the row, as on the routing line; the button's own icon stays hidden like other rows'.
		this._logoElement = createModelProviderLogo(this._icon ?? Codicon.copilot);
		button.element.insertBefore(this._logoElement, button.labelElement);
		const label = button.labelElement;
		label.textContent = '';
		// The outcome and the time follow the sentence on its line, like a working row's "Reasoning · 3s".
		this._titleElement = dom.append(label, $('span.chat-fusion-pass-title'));
		this._outcomeElement = dom.append(label, $('span.chat-fusion-pass-outcome'));
		this._durationElement = dom.append(label, $('span.chat-fusion-pass-duration'));

		const actions = dom.append(container, $('.chat-fusion-pass-actions'));
		this._openChatButton = this._createActionButton(actions, Codicon.commentDiscussion, localize('fusionPass.openReadOnlyChat', "Open in Read-Only Chat"), () => this._openReadOnlyChat());
		this._copyButton = this._createActionButton(actions, Codicon.copy, localize('fusionPass.copy', "Copy Output"), () => this._copyOutput());
		this._register(dom.addDisposableListener(container, dom.EventType.CONTEXT_MENU, e => {
			const menuActions = this._getContextMenuActions();
			if (!menuActions.length) {
				return;
			}
			dom.EventHelper.stop(e, true);
			this.contextMenuService.showContextMenu({
				getAnchor: () => ({ x: e.clientX, y: e.clientY }),
				getActions: () => menuActions,
			});
		}));
		return button;
	}

	private _createActionButton(container: HTMLElement, icon: ThemeIcon, label: string, run: () => Promise<void>): HTMLElement {
		const button = dom.append(container, $('a.chat-fusion-pass-action', { role: 'button', tabindex: '0' }));
		button.classList.add(...ThemeIcon.asClassNameArray(icon));
		button.setAttribute('aria-label', label);
		this._register(this.hoverService.setupDelayedHover(button, { content: label }));
		this._register(dom.addDisposableListener(button, dom.EventType.CLICK, e => {
			dom.EventHelper.stop(e, true);
			void run();
		}));
		this._register(dom.addDisposableListener(button, dom.EventType.KEY_DOWN, e => {
			if (e.key === 'Enter' || e.key === ' ') {
				dom.EventHelper.stop(e, true);
				void run();
			}
		}));
		return button;
	}

	private _getContextMenuActions(): IAction[] {
		const actions: IAction[] = [];
		if (this._getChatResource()) {
			actions.push(toAction({ id: 'chat.fusionPass.openReadOnlyChat', label: localize('fusionPass.openReadOnlyChat', "Open in Read-Only Chat"), run: () => this._openReadOnlyChat() }));
		}
		if (this._getOutputText()) {
			actions.push(toAction({ id: 'chat.fusionPass.copyOutput', label: localize('fusionPass.copy', "Copy Output"), run: () => this._copyOutput() }));
		}
		return actions;
	}

	/** The chat that holds the pass's final output, once the pass has ended. */
	private _getChatResource(): string | undefined {
		const data = this.toolInvocation.toolSpecificData;
		return data?.kind === 'subagent' ? data.chatResource : undefined;
	}

	private async _openReadOnlyChat(): Promise<void> {
		const chatResource = this._getChatResource();
		const pass = readPass(this.toolInvocation)?.pass;
		if (!chatResource) {
			return;
		}
		await this.commandService.executeCommand(CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID, {
			chatResource,
			parentSessionResource: this.renderContext.element.sessionResource.toString(),
			title: getFusionPassLabel(pass?.phaseKind),
			toSide: true,
		});
	}

	protected override init(): HTMLElement {
		const node = super.init();
		this._failureElement = $('.chat-fusion-pass-failure');
		this._failureElement.classList.add('hidden');
		// The failure reason goes on its own line under the row's label, which the collapse button lives in.
		this._collapseButton?.element.parentElement?.after(this._failureElement);
		return node;
	}

	protected override getThinkingIcon(active: boolean, expanded: boolean): ThemeIcon {
		return this._icon ?? super.getThinkingIcon(active, expanded);
	}

	protected override shouldInitEarly(): boolean {
		return true;
	}

	protected override initContent(): HTMLElement {
		this._outputContainer = $('.chat-fusion-pass-own-output');
		this._renderOwnOutput();
		return this._outputContainer;
	}

	protected override toggleExpanded(): void {
		if (this._applyingAutoExpansion) {
			return super.toggleExpanded();
		}
		// A row with nothing to show yet does not open, so a click on it is not a choice to keep.
		if (!this._expandable) {
			return;
		}
		super.toggleExpanded();
		this._choices().set(this.toolInvocation.toolCallId, this.isExpanded());
	}

	private _choices(): Map<string, boolean> {
		return getResponseMap(readerChoices, this._responseKey());
	}

	private _lastElapsedTimes(): Map<string, number> {
		return getResponseMap(lastElapsedTimes, this._responseKey());
	}

	private _responseKey(): object {
		return isResponseVM(this.renderContext.element) ? this.renderContext.element.model : this.renderContext.element;
	}

	private _getModel(rawModelId: string): { readonly name: string; readonly metadata: ILanguageModelChatMetadata | undefined } {
		if (this._modelCache?.modelId !== rawModelId) {
			this._modelCache = { modelId: rawModelId, ...resolveFusionPassModel(this.languageModelsService, this.renderContext.element.sessionResource, rawModelId) };
		}
		return this._modelCache;
	}

	/** The passes of this response, in order, for the collapse rule, and whether this pass's output follows it in the transcript. */
	private _getPasses(): { readonly passes: IFusionPassState[]; readonly index: number; readonly runEnded: boolean; readonly hasTranscript: boolean } {
		const element = this.renderContext.element;
		const response: IChatResponseViewModel | undefined = isResponseVM(element) ? element : undefined;
		const parts = response ? response.response.value : this.renderContext.content;
		const passes: IFusionPassState[] = [];
		let index = -1;
		let hasTranscript = false;
		let current: { state: Omit<IFusionPassState, 'hasOutput'> & { hasOutput: boolean } } | undefined;
		for (const part of parts) {
			if (isFusionPassToolInvocation(part as IChatRendererContent)) {
				const view = readPass(part as IChatToolInvocation | IChatToolInvocationSerialized);
				if (!view) {
					continue;
				}
				const id = (part as IChatToolInvocation | IChatToolInvocationSerialized).toolCallId;
				current = {
					state: {
						id,
						phaseKind: view.pass.phaseKind,
						status: view.status,
						scope: view.pass.scope,
						hasOutput: !!view.pass.output,
					},
				};
				passes.push(current.state);
				if (id === this.toolInvocation.toolCallId) {
					index = passes.length - 1;
				}
			} else if (current && current.state.scope !== 'review' && hasVisibleContent(part as IChatRendererContent)) {
				current.state.hasOutput = true;
				if (index === passes.length - 1) {
					hasTranscript = true;
				}
			}
		}
		const runEnded = !response || response.isComplete || response.isCanceled;
		return { passes, index, runEnded, hasTranscript };
	}

	private _update(): void {
		if (this._store.isDisposed) {
			return;
		}
		const view = readPass(this.toolInvocation);
		if (!view) {
			return;
		}
		const { status, data, pass } = view;
		const rawModel = data.modelId ?? data.modelName ?? '';
		const model = this._getModel(rawModel);
		const sentence = getFusionPassSentence(pass.phaseKind, status, model.name);
		const outcome = getFusionPassOutcome(status, pass.verdict, pass.failureReason);
		// A failed or stopped pass shows its state; otherwise the provider's logo leads the row when chat shows model logos.
		const icon = status === 'failed' ? Codicon.error
			: status === 'cancelled' ? Codicon.circleSlash
				: this._logosEnabled.get() ? getModelProviderLogo(model.name, rawModel, model.metadata) ?? Codicon.copilot : undefined;

		const { passes, index, runEnded, hasTranscript } = this._getPasses();
		const answerIndex = getFusionPassAnswerIndex(passes, runEnded);
		// A pass whose only output is what was saved of it (a run rebuilt from history that never committed its answer) shows that output instead.
		const savedOnly = !!pass.outputSaved && !hasTranscript;
		const isAnswer = answerIndex !== undefined && answerIndex === index && !savedOnly;
		const hasOutput = index >= 0 ? passes[index].hasOutput : !!pass.output;
		this._ownsOutput = pass.scope !== 'review';
		this._isAnswer = isAnswer;
		this._runEnded = runEnded;
		// The answer's text is the response's answer, so its row only opens to show the work before it: what it read,
		// ran and thought. A pass without output has nothing to open.
		const answerHasWork = isAnswer && this._getOwnedOutputNodes().length > 0;
		const expandable = hasOutput && (!isAnswer || answerHasWork);
		const choice = this._choices().get(this.toolInvocation.toolCallId);
		const movedPast = index >= 0 && isFusionPassMovedPast(passes, index, runEnded) && !(savedOnly && answerIndex === index);
		// Once the run has ended, the answer's work closes like the passes the run moved past.
		const open = expandable && (choice ?? (isAnswer && runEnded ? false : (status === 'running' || (!movedPast && (this._isLive || runEnded)))));
		const chatResource = this._getChatResource();

		// Streaming output changes the response on every token; the row only changes when its own state does.
		const key = [status, sentence, outcome.beside, outcome.line, icon?.id, isAnswer, runEnded, hasOutput, expandable, open, data.startedAt, data.duration, pass.output, chatResource].join('\u0001');
		if (key === this._lastKey) {
			this._applyOwnedOutputVisibility();
			return;
		}
		this._lastKey = key;

		this._icon = icon;
		this._expandable = expandable;
		this.setThinkingActive(status === 'running');
		if (this._logoElement) {
			setModelProviderLogo(this._logoElement, icon ?? Codicon.copilot);
			this._logoElement.classList.toggle('hidden', !icon);
			this._logoElement.classList.toggle('chat-fusion-pass-failed-icon', status === 'failed');
		}
		if (this._titleElement) {
			this._titleElement.textContent = sentence;
			// The running pass's sentence shimmers, as a running row's title does.
			this._titleElement.classList.toggle('chat-fusion-pass-title-running', status === 'running');
		}
		if (this._outcomeElement) {
			this._outcomeElement.textContent = outcome.beside ?? '';
			this._outcomeElement.classList.toggle('hidden', !outcome.beside);
		}
		if (this._failureElement) {
			this._failureElement.textContent = outcome.line ?? '';
			this._failureElement.classList.toggle('hidden', !outcome.line);
		}
		this._updateDuration(data, status);
		this.domNode.classList.toggle('chat-fusion-pass-answer', isAnswer);

		const label = getFusionPassLabel(pass.phaseKind);
		// A running pass's elapsed time keeps changing, so only a finished pass's duration is part of its name.
		const duration = status === 'running' ? undefined : this._durationElement?.textContent;
		this.setAriaLabel([label, sentence, outcome.beside, outcome.line, duration].filter(Boolean).join(', '));
		this._copyButton?.classList.toggle('hidden', !hasOutput);
		this._openChatButton?.classList.toggle('hidden', !chatResource);

		this._renderOwnOutput();

		this.setExpandable(expandable);
		if (expandable && open !== this.isExpanded()) {
			this._applyingAutoExpansion = true;
			try {
				this.setExpanded(open);
			} finally {
				this._applyingAutoExpansion = false;
			}
		}
		this._applyOwnedOutputVisibility();
	}

	private _updateDuration(data: IChatSubagentToolInvocationData, status: FusionPassStatus): void {
		const element = this._durationElement;
		if (!element) {
			return;
		}
		const startedAt = data.startedAt;
		if (startedAt === undefined) {
			element.textContent = '';
			this._durationTimer.clear();
			return;
		}
		const render = () => {
			let ms = data.duration;
			if (ms === undefined && status === 'running') {
				ms = Date.now() - startedAt;
				this._lastElapsedTimes().set(this.toolInvocation.toolCallId, ms);
			}
			// A pass stopped from this window ends without the host's final duration, so it keeps the time it had when it stopped.
			ms ??= status === 'running' ? undefined : this._lastElapsedTimes().get(this.toolInvocation.toolCallId);
			element.textContent = ms === undefined ? '' : formatFusionPassDuration(Math.max(0, ms));
		};
		render();
		if (status === 'running' && data.duration === undefined) {
			if (!this._durationTimer.value) {
				const handle = dom.getWindow(this.domNode).setInterval(render, 1000);
				this._durationTimer.value = toDisposable(() => dom.getWindow(this.domNode).clearInterval(handle));
			}
		} else {
			this._durationTimer.clear();
		}
	}

	private _renderOwnOutput(): void {
		const container = this._outputContainer;
		const pass = readPass(this.toolInvocation)?.pass;
		if (!container || !pass) {
			return;
		}
		const output = pass.output;
		if (output === this._renderedOutput) {
			return;
		}
		this._renderedOutput = output;
		this._outputDisposables.clear();
		dom.clearNode(container);
		if (!output) {
			return;
		}
		const rendered = this._outputDisposables.add(this.markdownRenderer.render(new MarkdownString(output)));
		rendered.element.classList.add('chat-fusion-pass-own-output-markdown');
		container.appendChild(rendered.element);
		if (pass.outputSaved) {
			dom.append(container, $('.chat-fusion-pass-saved-note', undefined, localize('fusionPass.savedNote', "Final output of this pass. Some in-progress activity may not be kept after a reload.")));
		}
	}

	/** Hides or shows the transcript this pass owns (what follows its row until the next pass) and hangs it on the pass's line. */
	private _applyOwnedOutputVisibility(): void {
		const hide = this._ownsOutput && this._expandable && !this.isExpanded();
		const nodes = this._getOwnedOutputNodes();
		if (this._outputHidden !== undefined && hide !== this._outputHidden && nodes.length) {
			this.domNode.dispatchEvent(new CustomEvent(ChatCollapsibleContentPart.keepReaderPlaceEvent, { bubbles: true, detail: { hiding: hide ? nodes : [] } }));
		}
		this._outputHidden = hide;
		const owned = new Set(nodes);
		for (const node of this._ownedNodes) {
			if (!owned.has(node)) {
				node.classList.remove(ownedOutputClass, firstOwnedOutputClass, lastOwnedOutputClass, hiddenOutputClass);
			}
		}
		this._ownedNodes.clear();
		nodes.forEach((node, index) => {
			this._ownedNodes.add(node);
			node.classList.add(ownedOutputClass);
			node.classList.toggle(firstOwnedOutputClass, index === 0);
			node.classList.toggle(lastOwnedOutputClass, index === nodes.length - 1);
			node.classList.toggle(hiddenOutputClass, hide);
		});
		this.domNode.classList.toggle('chat-fusion-pass-has-owned-output', nodes.length > 0 && !hide);
	}

	private _getOwnedOutputNodes(): HTMLElement[] {
		if (!this._ownsOutput) {
			return [];
		}
		const nodes: HTMLElement[] = [];
		for (let sibling = this.domNode.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
			if (sibling.classList.contains(passRowClass) || sibling.firstElementChild?.classList.contains(passRowClass)) {
				break;
			}
			if (dom.isHTMLElement(sibling) && isPassOutputNode(sibling)) {
				nodes.push(sibling);
			}
		}
		// Once the run has ended, the answer's closing text is the response's answer rather than output under its row.
		if (this._isAnswer && this._runEnded) {
			while (nodes.length && nodes[nodes.length - 1].dataset.chatPartKind === 'markdownContent') {
				nodes.pop();
			}
		}
		return nodes;
	}

	/** Content keeps arriving and re-rendering after the row, so the hidden state follows the row's siblings. */
	private _watchSiblings(): void {
		const targetWindow = dom.getWindow(this.domNode);
		let attempts = 0;
		const attach = () => {
			if (this._store.isDisposed) {
				return;
			}
			const parent = this.domNode.parentElement;
			if (!parent) {
				if (attempts++ < 600) {
					this._siblingObserver.value = dom.scheduleAtNextAnimationFrame(targetWindow, attach);
				}
				return;
			}
			const observer = new MutationObserver(() => {
				if (this.domNode.parentElement !== parent) {
					this._siblingObserver.clear();
					attempts = 0;
					attach();
					return;
				}
				this._update();
			});
			observer.observe(parent, { childList: true });
			this._siblingObserver.value = toDisposable(() => observer.disconnect());
			this._update();
		};
		attach();
	}

	/** The pass's output as text: a review's verdict, or the text the pass wrote in the main conversation. */
	private _getOutputText(): string {
		const pass = readPass(this.toolInvocation)?.pass;
		if (pass?.scope === 'review') {
			return pass.output ?? '';
		}
		const element = this.renderContext.element;
		const parts = isResponseVM(element) ? element.response.value : this.renderContext.content;
		const texts: string[] = [];
		let inside = false;
		for (const part of parts) {
			if (isFusionPassToolInvocation(part as IChatRendererContent)) {
				if (inside) {
					break;
				}
				inside = (part as IChatToolInvocation | IChatToolInvocationSerialized).toolCallId === this.toolInvocation.toolCallId;
				continue;
			}
			if (inside && part.kind === 'markdownContent' && part.content.value.trim()) {
				texts.push(part.content.value.trim());
			}
		}
		// What was saved of a pass repeats the text it wrote, when that text is still in the response.
		return texts.length ? texts.join('\n\n') : pass?.output ?? '';
	}

	private async _copyOutput(): Promise<void> {
		const text = this._getOutputText();
		if (text) {
			await this.clipboardService.writeText(text);
		}
	}

	hasSameContent(other: IChatRendererContent, _followingContent: IChatRendererContent[], _element: ChatTreeItem): boolean {
		return isFusionPassToolInvocation(other) && other.toolCallId === this.toolInvocation.toolCallId;
	}

	override dispose(): void {
		for (const node of this._ownedNodes) {
			node.classList.remove(ownedOutputClass, firstOwnedOutputClass, lastOwnedOutputClass, hiddenOutputClass);
		}
		this._ownedNodes.clear();
		super.dispose();
	}
}

/** Whether a rendered node is part of a pass's output, as the renderer marks each response part with its kind. */
function isPassOutputNode(node: HTMLElement): boolean {
	const kind = node.dataset.chatPartKind;
	// An edit's code block shows as a pill beside the text that made it.
	return (kind !== undefined && passOutputKinds.has(kind)) || node.classList.contains('chat-codeblock-pill-container');
}

function getResponseMap<T>(maps: WeakMap<object, Map<string, T>>, key: object): Map<string, T> {
	let map = maps.get(key);
	if (!map) {
		map = new Map();
		maps.set(key, map);
	}
	return map;
}

/**
 * How a rendered node of a response counts as a step: a pass row is one step, and the output that follows a pass
 * in the main conversation belongs to that row, even before the row has marked it.
 */
export function getFusionPassStepRole(node: HTMLElement, followsPassWithOutput: boolean): 'passRow' | 'passOutput' | undefined {
	const row = node.classList.contains(passRowClass) ? node : node.firstElementChild?.classList.contains(passRowClass) ? node.firstElementChild : undefined;
	if (row) {
		return 'passRow';
	}
	return node.classList.contains(ownedOutputClass) || (followsPassWithOutput && isPassOutputNode(node)) ? 'passOutput' : undefined;
}

/** Whether the output that follows a pass row in the transcript is that pass's, which is not so for a review. */
export function fusionPassRowOwnsOutput(node: HTMLElement): boolean {
	const row = node.classList.contains(passRowClass) ? node : node.firstElementChild;
	return !!row && !row.classList.contains(reviewPassClass);
}

function hasVisibleContent(part: IChatRendererContent): boolean {
	switch (part.kind) {
		case 'markdownContent':
			return part.content.value.trim().length > 0;
		case 'thinking':
			return true;
		case 'toolInvocation':
		case 'toolInvocationSerialized':
			return !IChatToolInvocation.isEffectivelyHidden(part);
		default:
			return false;
	}
}

/** Names a model by its id when it is not registered, for example `claude-opus-5.5` as "Claude Opus 5.5". */
function formatModelId(modelId: string): string {
	const id = modelId.substring(modelId.indexOf(':') + 1);
	return id.split('-').map(word => /^gpt$/i.test(word) ? 'GPT' : word.charAt(0).toUpperCase() + word.slice(1)).join(' ').replace(/^GPT (\d)/, 'GPT-$1');
}

/**
 * A pass reports its model by the id the host uses, which is not the id the model is registered under. The registered
 * model is the one with that id among the models of the session's type.
 */
export function resolveFusionPassModel(languageModelsService: ILanguageModelsService, sessionResource: URI, rawModelId: string): { readonly name: string; readonly metadata: ILanguageModelChatMetadata | undefined } {
	const sessionType = getChatSessionType(sessionResource);
	for (const identifier of languageModelsService.getLanguageModelIds()) {
		const candidate = languageModelsService.lookupLanguageModel(identifier);
		if (candidate?.targetChatSessionType === sessionType && (candidate.id === rawModelId || identifier === rawModelId)) {
			return { name: candidate.name, metadata: candidate };
		}
	}
	return { name: formatModelId(rawModelId), metadata: undefined };
}

/** The passes of a response, for the AI credits per step and model in its details. */
export function getFusionPassCreditInputs(parts: readonly IChatRendererContent[], languageModelsService: ILanguageModelsService, sessionResource: URI): IFusionPassCostInput[] {
	const inputs: IFusionPassCostInput[] = [];
	for (const part of parts) {
		if (!isFusionPassToolInvocation(part)) {
			continue;
		}
		const view = readPass(part);
		if (!view) {
			continue;
		}
		const model = view.data.modelId ?? view.data.modelName ?? '';
		inputs.push({
			phaseKind: view.pass.phaseKind,
			status: view.status,
			model,
			modelName: resolveFusionPassModel(languageModelsService, sessionResource, model).name,
			credits: view.pass.credits,
		});
	}
	return inputs;
}
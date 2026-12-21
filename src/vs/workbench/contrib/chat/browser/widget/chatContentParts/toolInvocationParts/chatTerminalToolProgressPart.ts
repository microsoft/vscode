/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { h } from '../../../../../../../base/browser/dom.js';
import { createPixelSpinner } from '../../../../../../../base/browser/ui/pixelSpinner/pixelSpinner.js';
import { isMarkdownString, MarkdownString } from '../../../../../../../base/common/htmlContent.js';
import { hash } from '../../../../../../../base/common/hash.js';
import { IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { ChatConfiguration, ChatProgressVerbosity } from '../../../../common/constants.js';
import { migrateLegacyTerminalToolSpecificData } from '../../../../common/chat.js';
import { IChatToolInvocation, IChatToolInvocationSerialized, ToolConfirmKind, type IChatMarkdownContent, type IChatTerminalToolInvocationData, type ILegacyChatTerminalToolInvocationData } from '../../../../common/chatService/chatService.js';
import { ChatTreeItem, IChatCodeBlockInfo, IChatWidgetService } from '../../../chat.js';
import { ChatQueryTitlePart } from '../chatConfirmationWidget.js';
import { IChatContentPartRenderContext } from '../chatContentParts.js';
import { ChatMarkdownContentPart, type IChatMarkdownContentPartOptions } from '../chatMarkdownContentPart.js';
import { ChatProgressSubPart } from '../chatProgressContentPart.js';
import { ChatResourceGroupWidget } from '../chatResourceGroupWidget.js';
import { IChatCollapsibleIODataPart } from '../chatToolInputOutputContentPart.js';
import { BaseChatToolInvocationSubPart } from './chatToolInvocationSubPart.js';
import { extractImagesFromToolInvocationOutputDetails } from '../../../../common/chatImageExtraction.js';
import { TerminalToolAutoExpand } from './terminalToolAutoExpand.js';
import { ChatCollapsibleContentPart } from '../chatCollapsibleContentPart.js';
import { IChatRendererContent, isResponseVM } from '../../../../common/model/chatViewModel.js';
import '../media/chatTerminalToolProgressPart.css';
import type { ICodeBlockRenderOptions } from '../codeBlockPart.js';
import { Action, IAction } from '../../../../../../../base/common/actions.js';
import { ActionBar } from '../../../../../../../base/browser/ui/actionbar/actionbar.js';
import { timeout } from '../../../../../../../base/common/async.js';
import { IAhpTerminalCommandSource, IChatTerminalOutputPosition, IChatTerminalOutputSource, IChatTerminalToolProgressPart, ITerminalChatService, ITerminalConfigurationService, ITerminalEditorService, ITerminalGroupService, ITerminalInstance, ITerminalService } from '../../../../../terminal/browser/terminal.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import { onUnexpectedError } from '../../../../../../../base/common/errors.js';
import { isEqual } from '../../../../../../../base/common/resources.js';
import { autorun } from '../../../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../../../base/common/themables.js';
import { DecorationSelector, getTerminalCommandDecorationState, getTerminalCommandDecorationTooltip } from '../../../../../terminal/browser/xterm/decorationStyles.js';
import * as dom from '../../../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../../../base/browser/keyboardEvent.js';
import { KeyCode } from '../../../../../../../base/common/keyCodes.js';
import { DomScrollableElement } from '../../../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { ScrollbarVisibility } from '../../../../../../../base/common/scrollable.js';
import { localize } from '../../../../../../../nls.js';
import { ITerminalCommand, TerminalCapability, type ICommandDetectionCapability } from '../../../../../../../platform/terminal/common/capabilities/capabilities.js';
import { IMarkdownRenderer } from '../../../../../../../platform/markdown/browser/markdownRenderer.js';
import { IHoverService } from '../../../../../../../platform/hover/browser/hover.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { stripIcons } from '../../../../../../../base/common/iconLabels.js';
import { IAccessibleViewService } from '../../../../../../../platform/accessibility/browser/accessibleView.js';
import { AGENT_HOST_TERMINAL_MAX_CONTENT_LENGTH } from '../../../../../../../platform/agentHost/common/terminalConstants.js';
import { IContextKey, IContextKeyService } from '../../../../../../../platform/contextkey/common/contextkey.js';
import { AccessibilityVerbositySettingId } from '../../../../../accessibility/browser/accessibilityConfiguration.js';
import { ChatContextKeys } from '../../../../common/actions/chatContextKeys.js';
import { EditorPool } from '../chatContentCodePools.js';
import { DetachedTerminalCommandMirror, DetachedTerminalSnapshotMirror, type IDetachedTerminalCommandMirrorRenderResult } from '../../../../../terminal/browser/chatTerminalCommandMirror.js';
import { TerminalLocation } from '../../../../../../../platform/terminal/common/terminal.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { TerminalContribCommandId } from '../../../../../terminal/terminalContribExports.js';
import { ITelemetryService } from '../../../../../../../platform/telemetry/common/telemetry.js';
import { isNumber } from '../../../../../../../base/common/types.js';
import { removeAnsiEscapeCodes } from '../../../../../../../base/common/strings.js';
import { PANEL_BACKGROUND } from '../../../../../../common/theme.js';
import { editorBackground } from '../../../../../../../platform/theme/common/colorRegistry.js';
import { asCssVariable } from '../../../../../../../platform/theme/common/colorUtils.js';
import { CommandsRegistry } from '../../../../../../../platform/commands/common/commands.js';
import { IEditorService } from '../../../../../../services/editor/common/editorService.js';
import { Link } from '../../../../../../../platform/opener/browser/link.js';
import { ChatTerminalOutputResource, IChatTerminalOutputTextModelService } from '../../../agentSessions/agentHost/chatTerminalOutputTextModelContentProvider.js';

/**
 * Minimum number of rows to display in the terminal output view.
 */
const MIN_OUTPUT_ROWS = 1;

/**
 * Maximum number of rows to display in the terminal output view before scrolling.
 */
const MAX_OUTPUT_ROWS = 10;

/**
 * Maximum number of characters to display in the command title before truncating.
 */
const MAX_COMMAND_TITLE_LENGTH = 50;

/**
 * Maximum number of retries when waiting for terminal output to appear.
 */
const MAX_OUTPUT_POLL_RETRIES = 10;

/**
 * Delay between retries when polling for terminal output (in milliseconds).
 */
const OUTPUT_POLL_DELAY_MS = 100;

/**
 * Minimum number of data events that indicate real output (vs shell integration sequences).
 */
const MIN_DATA_EVENTS_FOR_REAL_OUTPUT = 2;

const OPEN_TERMINAL_FULL_OUTPUT_ACTION_ID = 'workbench.action.chat.openTerminalFullOutput';

function getTerminalFullOutputLabel(runId: string): string {
	return localize('chatTerminalFullOutputLabel', "Terminal Output · {0}", runId);
}

/**
 * Remembers whether a tool invocation was last expanded so state survives virtualization re-renders.
 */
const expandedStateByInvocation = new WeakMap<IChatToolInvocation | IChatToolInvocationSerialized, boolean>();

/**
 * Invocations whose expanded state the user chose. Only these keep that state once the command is done.
 */
const userToggledInvocations = new WeakSet<IChatToolInvocation | IChatToolInvocationSerialized>();

// --- Command registrations for terminal tool progress toolbar ---

CommandsRegistry.registerCommand(TerminalContribCommandId.FocusChatInstanceAction, async (_accessor: unknown, progressPart?: IChatTerminalToolProgressPart) => {
	await progressPart?.focusTerminal();
});

CommandsRegistry.registerCommand(TerminalContribCommandId.ContinueInBackground, async (_accessor: unknown, progressPart?: IChatTerminalToolProgressPart) => {
	progressPart?.continueInBackground();
});

CommandsRegistry.registerCommand(TerminalContribCommandId.ToggleChatTerminalOutput, async (_accessor: unknown, progressPart?: IChatTerminalToolProgressPart) => {
	await progressPart?.toggleOutputFromAction();
});

/**
 * Options for configuring a terminal command decoration.
 */
interface ITerminalCommandDecorationOptions {
	/**
	 * The terminal data associated with the tool invocation.
	 */
	readonly terminalData: IChatTerminalToolInvocationData;

	/**
	 * Returns the HTML element representing the command block in the terminal output.
	 * May return `undefined` if the command block is not currently rendered.
	 * Called when attaching the decoration to the command block container.
	 */
	getCommandBlock(): HTMLElement | undefined;

	/**
	 * Returns the HTML element representing the icon for the command, if any.
	 * May return `undefined` if no icon is present.
	 * Used to determine where to insert the decoration relative to the icon.
	 */
	getIconElement(): HTMLElement | undefined;

	/**
	 * Returns the resolved terminal command associated with this decoration, if available.
	 * May return `undefined` if the command has not been resolved yet.
	 * Used to access command metadata for the decoration.
	 */
	getResolvedCommand(): ITerminalCommand | undefined;

	/**
	 * Returns whether the tool invocation is currently running.
	 */
	getIsRunning(): boolean;

	/** Returns a structured exit code that may arrive without command detection. */
	getExitCode(): number | undefined;
}

class TerminalCommandDecoration extends Disposable {
	private readonly _element: HTMLElement;
	private _hoverRegistered = false;

	constructor(
		private readonly _options: ITerminalCommandDecorationOptions,
		@IHoverService private readonly _hoverService: IHoverService
	) {
		super();
		const decorationElements = h('span.chat-terminal-command-decoration@decoration', { role: 'img', tabIndex: 0 });
		this._element = decorationElements.decoration;
		this._register(createPixelSpinner(this._element));
		this._attachElementToContainer();
	}

	private _attachElementToContainer(): void {
		const container = this._options.getCommandBlock();
		if (!container) {
			return;
		}

		const decoration = this._element;
		if (!decoration.isConnected || decoration.parentElement !== container) {
			const icon = this._options.getIconElement();
			if (icon && icon.parentElement === container) {
				icon.insertAdjacentElement('afterend', decoration);
			} else {
				container.insertBefore(decoration, container.firstElementChild ?? null);
			}
		}

		if (!this._hoverRegistered) {
			this._hoverRegistered = true;
			this._register(this._hoverService.setupDelayedHover(decoration, () => ({
				content: this._getHoverText()
			})));
		}
	}

	private _getHoverText(): string {
		const command = this._options.getResolvedCommand();
		const { effectiveCommand, storedState } = this._getDecorationInput(command);
		return getTerminalCommandDecorationTooltip(effectiveCommand, storedState) || '';
	}

	public update(command?: ITerminalCommand): void {
		this._attachElementToContainer();
		const decoration = this._element;
		const resolvedCommand = command ?? this._options.getResolvedCommand();
		this._apply(decoration, resolvedCommand);
	}

	private _apply(decoration: HTMLElement, command: ITerminalCommand | undefined): void {
		const terminalData = this._options.terminalData;
		if (terminalData.isPty !== false && command) {
			const existingState = terminalData.terminalCommandState ?? {};
			terminalData.terminalCommandState = {
				...existingState,
				exitCode: command.exitCode,
				timestamp: command.timestamp ?? existingState.timestamp,
				duration: command.duration ?? existingState.duration
			};
		} else if (terminalData.isPty !== false && !terminalData.terminalCommandState) {
			const now = Date.now();
			terminalData.terminalCommandState = { exitCode: undefined, timestamp: now };
		}

		const { effectiveCommand, storedState } = this._getDecorationInput(command);
		const decorationState = getTerminalCommandDecorationState(effectiveCommand, storedState);
		const tooltip = getTerminalCommandDecorationTooltip(effectiveCommand, storedState);

		const isRunning = this._options.getIsRunning();

		decoration.className = `chat-terminal-command-decoration ${DecorationSelector.CommandDecoration}`;
		if (isRunning) {
			const nonIconClasses = decorationState.classNames.filter(c => c !== DecorationSelector.Codicon && !c.startsWith('codicon-'));
			decoration.classList.add('chat-terminal-running-spinner', ...nonIconClasses);
		} else {
			decoration.classList.add(DecorationSelector.Codicon, ...decorationState.classNames, ...ThemeIcon.asClassNameArray(decorationState.icon));
		}
		const isInteractive = !decoration.classList.contains(DecorationSelector.Default);
		decoration.tabIndex = isInteractive ? 0 : -1;
		if (isInteractive) {
			decoration.removeAttribute('aria-disabled');
		} else {
			decoration.setAttribute('aria-disabled', 'true');
		}
		const hoverText = tooltip || decorationState.hoverMessage;
		if (hoverText) {
			decoration.setAttribute('aria-label', hoverText);
		} else {
			decoration.removeAttribute('aria-label');
		}
	}

	private _getDecorationInput(command: ITerminalCommand | undefined): {
		effectiveCommand: ITerminalCommand | undefined;
		storedState: IChatTerminalToolInvocationData['terminalCommandState'];
	} {
		let storedState = this._options.terminalData.terminalCommandState;
		if (this._options.terminalData.isPty !== false) {
			return { effectiveCommand: command, storedState };
		}
		const exitCode = this._options.getExitCode();
		storedState = exitCode === undefined ? storedState : { ...storedState, exitCode };
		return {
			effectiveCommand: command?.exitCode === undefined && storedState?.exitCode !== undefined ? undefined : command,
			storedState
		};
	}

}

/**
 * A chat content part that displays terminal tool invocation progress.
 *
 * This component shows:
 * - The command being executed with syntax highlighting
 * - A status decoration indicating success/failure/running state
 * - Expandable terminal output with live streaming support
 * - Actions to focus the terminal, show/hide output, and continue in background
 *
 * The component supports two rendering modes:
 * - Standard mode: Shows full progress with status indicators
 * - Collapsible wrapper mode: For thinking containers with simplified UI
 *
 * Output auto-expansion behavior:
 * - Long-running commands with output auto-expand after a short delay
 * - Fast commands that complete quickly don't auto-expand (prevents flickering)
 * - Failed commands can be configured to auto-expand via settings
 * - Finished commands collapse unless the user toggled them or their failure is configured to stay expanded
 */
export class ChatTerminalToolProgressPart extends BaseChatToolInvocationSubPart implements IChatTerminalToolProgressPart {
	public readonly domNode: HTMLElement;
	public fullOutputAction: IAction | undefined;

	private readonly _titleElement: HTMLElement;
	private readonly _outputView: ChatTerminalToolOutputSection;
	private readonly _terminalOutputContextKey: IContextKey<boolean>;
	private _terminalSessionRegistration: IDisposable | undefined;
	private readonly _elementIndex: number;
	private readonly _contentIndex: number;
	private readonly _sessionResource: URI;

	// Toolbar state that drives action visibility (replaces context keys to avoid
	// accumulating listeners on the shared IContextKeyService when many parts exist)
	private _toolbarHasInstance = false;
	private _toolbarCanContinueInBackground = false;
	private _toolbarHasOutput = false;
	private _toolbarIsHiddenTerminal = false;
	private _toolbarOutputExpanded = false;
	private _actionBar: ActionBar | undefined;
	private readonly _actionBarActions = new DisposableStore();

	private readonly _terminalData: IChatTerminalToolInvocationData;
	private _terminalCommandUri: URI | undefined;
	private readonly _commandText: string;
	private readonly _isSerializedInvocation: boolean;
	private _terminalInstance: ITerminalInstance | undefined;
	private _outputSource: IChatTerminalOutputSource | undefined;
	private readonly _outputSourceListener = this._register(new MutableDisposable<IDisposable>());
	private readonly _pendingOutputRestore = this._register(new MutableDisposable<IDisposable>());
	private readonly _decoration: TerminalCommandDecoration;
	/** Whether the command was running when this part was created, so its completion collapses the part once. */
	private _awaitsCompletion: boolean;
	/** The wait for focus to leave the card before a finished command collapses. */
	private readonly _pendingFocusCollapse = this._register(new MutableDisposable<IDisposable>());
	private _isInThinkingContainer: boolean = false;
	private _usesCollapsibleWrapper: boolean = false;
	private _thinkingCollapsibleWrapper: ChatTerminalThinkingCollapsibleWrapper | undefined;
	private readonly _forceExpandTerminalOutput: boolean;
	private readonly _isFoldedProgress: boolean;

	private markdownPart: ChatMarkdownContentPart | undefined;
	private get _mayAutoReveal(): boolean {
		return !this._isFoldedProgress || this._forceExpandTerminalOutput;
	}

	public override get isUserExpanded(): boolean {
		return userToggledInvocations.has(this.toolInvocation) && expandedStateByInvocation.get(this.toolInvocation) === true;
	}

	public get codeblocks(): IChatCodeBlockInfo[] {
		return this.markdownPart?.codeblocks ?? [];
	}

	public get elementIndex(): number {
		return this._elementIndex;
	}

	public get contentIndex(): number {
		return this._contentIndex;
	}

	public get terminalToolSessionId(): string | undefined {
		return this._terminalData.terminalToolSessionId;
	}

	constructor(
		toolInvocation: IChatToolInvocation | IChatToolInvocationSerialized,
		terminalData: IChatTerminalToolInvocationData | ILegacyChatTerminalToolInvocationData,
		context: IChatContentPartRenderContext,
		renderer: IMarkdownRenderer,
		editorPool: EditorPool,
		currentWidthDelegate: () => number,
		codeBlockStartIndex: number,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ITerminalChatService private readonly _terminalChatService: ITerminalChatService,
		@ITerminalService private readonly _terminalService: ITerminalService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@IChatWidgetService private readonly _chatWidgetService: IChatWidgetService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ITerminalEditorService private readonly _terminalEditorService: ITerminalEditorService,
		@ITerminalGroupService private readonly _terminalGroupService: ITerminalGroupService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IEditorService private readonly _editorService: IEditorService,
		@IChatTerminalOutputTextModelService private readonly _terminalOutputTextModelService: IChatTerminalOutputTextModelService,
	) {
		super(toolInvocation);

		this._elementIndex = context.elementIndex;
		this._contentIndex = context.contentIndex;
		this._sessionResource = context.element.sessionResource;
		this._forceExpandTerminalOutput = isResponseVM(context.element) && context.element.isTerminalCommand;
		this._isFoldedProgress = !!context.suppressProgressShimmer && context.progressPolicy?.verbosity === ChatProgressVerbosity.Folded;

		terminalData = migrateLegacyTerminalToolSpecificData(terminalData);
		this._terminalData = terminalData;
		this._terminalCommandUri = terminalData.terminalCommandUri ? URI.revive(terminalData.terminalCommandUri) : undefined;
		this._isSerializedInvocation = (toolInvocation.kind === 'toolInvocationSerialized');
		this._awaitsCompletion = this._isInvocationRunning();
		if (!this._awaitsCompletion && !userToggledInvocations.has(toolInvocation)) {
			expandedStateByInvocation.delete(toolInvocation);
		}

		const elements = h('.chat-terminal-content-part@container', [
			h('.chat-terminal-content-title@title', [
				h('.chat-terminal-command-block@commandBlock')
			]),
			h('.chat-terminal-content-message@message')
		]);
		this._titleElement = elements.title;

		const command = (terminalData.commandLine.forDisplay ?? terminalData.commandLine.userEdited ?? terminalData.commandLine.toolEdited ?? terminalData.commandLine.original).trimStart();
		this._commandText = command;
		this._terminalOutputContextKey = ChatContextKeys.inChatTerminalToolOutput.bindTo(this._contextKeyService);

		this._decoration = this._register(this._instantiationService.createInstance(TerminalCommandDecoration, {
			terminalData: this._terminalData,
			getCommandBlock: () => elements.commandBlock,
			getIconElement: () => undefined,
			getResolvedCommand: () => this._getResolvedCommand(),
			getIsRunning: () => this._isInvocationRunning(),
			getExitCode: () => this._outputSource?.exitCode,
		}));

		// Use presentationOverrides for display if available (e.g., extracted Python code with syntax highlighting)
		const displayCommand = terminalData.presentationOverrides?.commandLine ?? command;
		const displayLanguage = terminalData.presentationOverrides?.language ?? terminalData.language;
		const titlePart = this._register(_instantiationService.createInstance(
			ChatQueryTitlePart,
			elements.commandBlock,
			new MarkdownString([
				`\`\`\`${displayLanguage}`,
				`${displayCommand.replaceAll('```', '\\`\\`\\`')}`,
				`\`\`\``
			].join('\n'), { supportThemeIcons: true }),
			undefined,
			undefined,
		));
		this._register(titlePart.onDidChangeHeight(() => {
			this._decoration.update();
		}));

		const terminalUri = URI.revive(this._terminalData.terminalCommandUri);
		const hasRetainedOutputCandidate = terminalUri
			&& this._terminalData.isPty === false
			&& this._terminalData.terminalCommandOutput?.truncated === true
			&& IChatToolInvocation.isComplete(toolInvocation);
		const runId = (hash(toolInvocation.toolCallId) >>> 0).toString(36).padStart(5, '0').slice(-5);
		const outputName = `terminal-output-${runId}.txt`;
		const resource = hasRetainedOutputCandidate ? ChatTerminalOutputResource.create(this._sessionResource, toolInvocation.toolCallId, terminalUri, outputName) : undefined;

		this._outputView = this._register(this._instantiationService.createInstance(
			ChatTerminalToolOutputSection,
			() => this._ensureTerminalInstance(),
			() => this._getResolvedCommand(),
			() => this._outputSource,
			() => this._getTerminalCommandOutput(),
			() => this._commandText,
			() => this._terminalData.terminalTheme,
			// Agent Host output-only terminals keep all the output the host retains scrollable.
			() => this._terminalData.isPty === false ? AGENT_HOST_TERMINAL_MAX_CONTENT_LENGTH : undefined,
			() => this._isInvocationRunning(),
			() => this.fullOutputAction,
			!!this._terminalData.terminalToolSessionId,
		));
		// Only append the output section if there's a terminal session or stored output;
		// display-only invocations with no output don't need the output area at all
		if (this._terminalData.terminalToolSessionId || this._terminalData.terminalCommandOutput) {
			elements.container.append(this._outputView.domNode);
		}
		this._register(this._outputView.onDidFocus(() => this._handleOutputFocus()));
		this._register(this._outputView.onDidBlur(e => this._handleOutputBlur(e)));
		this._register(toDisposable(() => this._handleDispose()));

		// Use a lightweight ActionBar instead of MenuWorkbenchToolBar to avoid
		// accumulating listeners on the shared IContextKeyService when many
		// terminal tool progress parts exist concurrently (fixes listener LEAK).
		const actionBarEl = h('.chat-terminal-action-bar@actionBar');
		elements.title.append(actionBarEl.root);
		this._actionBar = this._register(new ActionBar(actionBarEl.actionBar));
		this._register(this._actionBarActions);
		let didInitializeTerminalActions = false;
		const initializeTerminalActionsOnce = () => {
			if (didInitializeTerminalActions || this._store.isDisposed) {
				return;
			}
			didInitializeTerminalActions = true;
			this._initializeTerminalActions();
		};
		let pastTenseMessage: string | undefined;
		if (toolInvocation.pastTenseMessage) {
			pastTenseMessage = `${typeof toolInvocation.pastTenseMessage === 'string' ? toolInvocation.pastTenseMessage : toolInvocation.pastTenseMessage.value}`;
		}
		const markdownContent = new MarkdownString(pastTenseMessage, {
			supportThemeIcons: true,
			isTrusted: isMarkdownString(toolInvocation.pastTenseMessage) ? toolInvocation.pastTenseMessage.isTrusted : false,
		});
		const chatMarkdownContent: IChatMarkdownContent = {
			kind: 'markdownContent',
			content: markdownContent,
		};

		const codeBlockRenderOptions: ICodeBlockRenderOptions = {
			hideToolbar: true,
			reserveWidth: 19,
			verticalPadding: 5,
			editorOptions: {
				wordWrap: 'on'
			}
		};

		const markdownOptions: IChatMarkdownContentPartOptions = {
			codeBlockRenderOptions,
			accessibilityOptions: pastTenseMessage ? {
				statusMessage: localize('terminalToolCommand', '{0}', stripIcons(pastTenseMessage))
			} : undefined
		};

		this.markdownPart = this._register(_instantiationService.createInstance(ChatMarkdownContentPart, chatMarkdownContent, context, editorPool, false, codeBlockStartIndex, renderer, {}, currentWidthDelegate, markdownOptions));

		elements.message.append(this.markdownPart.domNode);
		const progressPart = this._register(_instantiationService.createInstance(ChatProgressSubPart, elements.container, this.getIcon(), terminalData.autoApproveInfo));
		progressPart.iconElement.remove();
		progressPart.domNode.classList.add('chat-terminal-progress-row');
		this._decoration.update();
		if (toolInvocation.kind === 'toolInvocation') {
			this._register(autorun(reader => {
				toolInvocation.state.read(reader);
				this._decoration.update();
			}));
		}

		// Keep thinking-container semantics separate from wrapper semantics.
		const terminalToolsInThinking = this._configurationService.getValue<boolean>(ChatConfiguration.TerminalToolsInThinking);
		const isSimpleTerminal = this._configurationService.getValue<boolean>(ChatConfiguration.SimpleTerminalCollapsible);
		const requiresConfirmation = toolInvocation.kind === 'toolInvocation' && IChatToolInvocation.getConfirmationMessages(toolInvocation);
		this._isInThinkingContainer = terminalToolsInThinking && !requiresConfirmation;
		this._usesCollapsibleWrapper = this._isInThinkingContainer || isSimpleTerminal;
		this._updateToolbarActions();

		if (this._usesCollapsibleWrapper) {
			this.domNode = this._createCollapsibleWrapper(progressPart.domNode, displayCommand, toolInvocation, context);
		} else {
			this.domNode = progressPart.domNode;
		}

		this._renderImagePills(toolInvocation, context, elements.container);

		const hasStoredOutput = !!terminalData.terminalCommandOutput;
		const storedExpandedState = expandedStateByInvocation.get(toolInvocation);
		const wrapperExpanded = this._thinkingCollapsibleWrapper?.expanded.get();
		const restoreOutput = storedExpandedState ?? (this._forceExpandTerminalOutput || (hasStoredOutput && wrapperExpanded === true));
		if (restoreOutput && wrapperExpanded !== false) {
			this._restoreOutputWhenVisible();
		}
		initializeTerminalActionsOnce();
		this._terminalService.whenConnected.then(() => {
			initializeTerminalActionsOnce();
		});
		this._register(this._terminalChatService.registerProgressPart(this));
		if (resource && terminalUri) {
			void this._probeFullOutput(resource, terminalUri, runId);
		}
	}

	/**
	 * Renders image attachment pills below the terminal output when the tool
	 * result contains image data parts. For collapsible wrappers, the single
	 * widget is reparented between inside/outside based on expanded state.
	 */
	private _renderImagePills(toolInvocation: IChatToolInvocation | IChatToolInvocationSerialized, context: IChatContentPartRenderContext, innerContainer: HTMLElement): void {
		const renderImages = () => {
			const extracted = extractImagesFromToolInvocationOutputDetails(toolInvocation, context.element.sessionResource);
			const imageParts: IChatCollapsibleIODataPart[] = extracted.map(img => ({
				kind: 'data',
				value: img.data?.buffer,
				mimeType: img.mimeType,
				uri: img.uri,
			}));
			if (imageParts.length === 0) {
				return;
			}

			const widget = this._register(this._instantiationService.createInstance(ChatResourceGroupWidget, imageParts, undefined));

			if (this._thinkingCollapsibleWrapper) {
				// Reparent the single widget between inner (expanded) and outer (collapsed)
				const wrapper = this._thinkingCollapsibleWrapper;
				const placeWidget = (expanded: boolean) => {
					if (expanded) {
						innerContainer.appendChild(widget.domNode);
					} else {
						wrapper.domNode.appendChild(widget.domNode);
					}
				};
				placeWidget(wrapper.expanded.get());
				this._register(autorun(reader => {
					placeWidget(wrapper.expanded.read(reader));
				}));
			} else {
				innerContainer.appendChild(widget.domNode);
			}
		};

		if (toolInvocation.kind === 'toolInvocationSerialized') {
			renderImages();
		} else {
			this._register(autorun(reader => {
				const state = toolInvocation.state.read(reader);
				if (state.type === IChatToolInvocation.StateKind.Completed) {
					renderImages();
				}
			}));
		}
	}

	private _createCollapsibleWrapper(contentElement: HTMLElement, commandText: string, toolInvocation: IChatToolInvocation | IChatToolInvocationSerialized, context: IChatContentPartRenderContext): HTMLElement {
		// truncate header when it's too long
		const truncatedCommand = commandText.length > MAX_COMMAND_TITLE_LENGTH
			? commandText.substring(0, MAX_COMMAND_TITLE_LENGTH) + '...'
			: commandText;

		// A background terminal may have its tool invocation marked complete (the
		// tool returned) while the terminal command is still running. Detect this
		// so the wrapper shows "Running … in background" instead of "Ran …".
		const toolInvocationComplete = IChatToolInvocation.isComplete(toolInvocation);
		const isRunningInBackground = toolInvocationComplete && this._isInvocationRunning();
		const isComplete = toolInvocationComplete && !isRunningInBackground;
		const isSkipped = IChatToolInvocation.executionConfirmedOrDenied(toolInvocation)?.type === ToolConfirmKind.Skipped;
		const autoExpandFailures = this._configurationService.getValue<boolean>(ChatConfiguration.AutoExpandToolFailures);
		const hasError = !!autoExpandFailures && this._terminalData.terminalCommandState?.exitCode !== undefined && this._terminalData.terminalCommandState.exitCode !== 0;
		const initialExpanded = expandedStateByInvocation.get(toolInvocation) ?? (this._forceExpandTerminalOutput || (this._mayAutoReveal && (!isComplete || hasError)));

		const wrapper = this._register(this._instantiationService.createInstance(
			ChatTerminalThinkingCollapsibleWrapper,
			truncatedCommand,
			this._terminalData.intention,
			this._terminalData.commandLine.isSandboxWrapped === true,
			contentElement,
			context,
			initialExpanded,
			isComplete,
			isSkipped,
			isRunningInBackground,
			this._terminalData.isPty === false ? undefined : () => this.focusTerminal(),
			this._isInThinkingContainer,
		));
		this._thinkingCollapsibleWrapper = wrapper;
		this._register(dom.addDisposableListener(wrapper.domNode, ChatCollapsibleContentPart.userToggleEvent, e => {
			if (e.target === wrapper.domNode) {
				userToggledInvocations.add(toolInvocation);
			}
		}));

		// Sync terminal output expansion with the collapsible wrapper.
		// Skip the initial run — initial state is handled separately.
		let isFirstRun = true;
		this._register(autorun(r => {
			const expanded = wrapper.expanded.read(r);
			if (isFirstRun) {
				isFirstRun = false;
				return;
			}
			expandedStateByInvocation.set(toolInvocation, expanded);
			void this._toggleOutput(expanded).catch(onUnexpectedError);
		}));

		return wrapper.domNode;
	}

	public expandCollapsibleWrapper(): void {
		this._thinkingCollapsibleWrapper?.expand();
	}

	public markCollapsibleWrapperComplete(): void {
		this._thinkingCollapsibleWrapper?.markComplete();
	}

	private async _initializeTerminalActions(): Promise<void> {
		if (this._store.isDisposed) {
			return;
		}
		const terminalToolSessionId = this._terminalData.terminalToolSessionId;
		if (!terminalToolSessionId) {
			this._updateToolbarContextKeys();
			return;
		}
		if (this._terminalData.isPty === false) {
			this._attachOutputSource();
			this._updateToolbarContextKeys(undefined, terminalToolSessionId);
			return;
		}

		const attachInstance = async (instance: ITerminalInstance | undefined) => {
			if (this._store.isDisposed) {
				return;
			}
			if (!instance) {
				if (this._isSerializedInvocation) {
					this._clearCommandAssociation();
				}
				this._updateToolbarContextKeys(undefined, terminalToolSessionId);
				return;
			}
			const isNewInstance = this._terminalInstance !== instance;
			if (isNewInstance) {
				this._terminalInstance = instance;
				this._registerInstanceListener(instance);
			}
			this._updateToolbarContextKeys(instance, terminalToolSessionId);
		};

		const initialInstance = await this._terminalChatService.getTerminalInstanceByToolSessionId(terminalToolSessionId);
		await attachInstance(initialInstance);

		if (!initialInstance) {
			this._updateToolbarContextKeys(undefined, terminalToolSessionId);
		}

		if (this._store.isDisposed) {
			return;
		}

		if (!this._terminalSessionRegistration) {
			const listener = this._terminalChatService.onDidRegisterTerminalInstanceWithToolSession(async instance => {
				const registeredInstance = await this._terminalChatService.getTerminalInstanceByToolSessionId(terminalToolSessionId);
				if (instance !== registeredInstance) {
					return;
				}
				this._terminalSessionRegistration?.dispose();
				this._terminalSessionRegistration = undefined;
				await attachInstance(instance);
			});
			this._terminalSessionRegistration = this._store.add(listener);
		}
	}

	/**
	 * Updates the scoped context keys that drive toolbar action visibility.
	 * The ActionBar is rebuilt with the correct set of visible actions.
	 */
	private _updateToolbarContextKeys(terminalInstance?: ITerminalInstance, terminalToolSessionId?: string): void {
		if (this._store.isDisposed) {
			return;
		}
		const resolvedCommand = this._getResolvedCommand(terminalInstance);

		// Focus terminal action
		this._toolbarHasInstance = !!terminalInstance;
		if (terminalInstance && terminalToolSessionId) {
			this._toolbarIsHiddenTerminal = this._terminalChatService.isBackgroundTerminal(terminalToolSessionId);
		} else {
			this._toolbarIsHiddenTerminal = false;
		}

		// Continue in background action
		if (terminalInstance && terminalToolSessionId && !this._terminalData.isBackground && !this._terminalData.didContinueInBackground) {
			const isStillRunning = resolvedCommand?.exitCode === undefined && this._terminalData.terminalCommandState?.exitCode === undefined;
			this._toolbarCanContinueInBackground = isStillRunning;
		} else {
			this._toolbarCanContinueInBackground = false;
		}

		// Show output action (only when NOT using collapsible wrapper)
		if (!this._usesCollapsibleWrapper) {
			const hasSnapshot = !!this._terminalData.terminalCommandOutput || !!this._outputSource?.output;
			const hasOutput = !!resolvedCommand || hasSnapshot;
			this._toolbarHasOutput = hasOutput;

			// Auto-expand on first detection of failed output
			if (hasOutput && !this._outputView.isExpanded) {
				const autoExpandFailures = this._configurationService.getValue<boolean>(ChatConfiguration.AutoExpandToolFailures);
				const exitCode = resolvedCommand?.exitCode ?? this._outputSource?.exitCode ?? this._terminalData.terminalCommandState?.exitCode;
				if (this._mayAutoReveal && exitCode !== undefined && exitCode !== 0 && autoExpandFailures && expandedStateByInvocation.get(this.toolInvocation) !== false) {
					this._restoreOutputWhenVisible();
				}
			}
		}

		this._updateToolbarActions();
		this._decoration.update(resolvedCommand);
	}

	/**
	 * Rebuilds the ActionBar actions based on current toolbar state.
	 */
	private _updateToolbarActions(): void {
		if (!this._actionBar || this._store.isDisposed) {
			return;
		}
		this._actionBar.clear();
		this._actionBarActions.clear();
		const actions: IAction[] = [];
		if (this._toolbarCanContinueInBackground) {
			const action = new Action(
				TerminalContribCommandId.ContinueInBackground,
				localize('continueInBackground', 'Continue in Background'),
				ThemeIcon.asClassName(Codicon.debugContinueSmall),
				true,
				() => this.continueInBackground()
			);
			this._actionBarActions.add(action);
			actions.push(action);
		}
		if (this._toolbarHasInstance) {
			const focusLabel = this._toolbarIsHiddenTerminal
				? localize('showTerminal', 'Show and Focus Terminal')
				: localize('focusTerminal', 'Focus Terminal');
			const action = new Action(
				TerminalContribCommandId.FocusChatInstanceAction,
				focusLabel,
				ThemeIcon.asClassName(Codicon.openInProduct),
				true,
				() => this.focusTerminal()
			);
			this._actionBarActions.add(action);
			actions.push(action);
		}
		if (this._toolbarHasOutput && !this._usesCollapsibleWrapper) {
			const toggleIcon = this._toolbarOutputExpanded ? Codicon.chevronDown : Codicon.chevronRight;
			const toggleLabel = this._toolbarOutputExpanded
				? localize('hideTerminalOutput', 'Hide Output')
				: localize('showTerminalOutput', 'Show Output');
			const action = new Action(
				TerminalContribCommandId.ToggleChatTerminalOutput,
				toggleLabel,
				ThemeIcon.asClassName(toggleIcon),
				true,
				() => this.toggleOutputFromAction()
			);
			this._actionBarActions.add(action);
			actions.push(action);
		}
		this._actionBar.push(actions, { icon: true, label: false });
		if (this.fullOutputAction) {
			this._actionBar.push(this.fullOutputAction, { icon: true, label: false });
		}
	}

	private _getTerminalCommandOutput(): IChatTerminalToolInvocationData['terminalCommandOutput'] {
		const output = this._terminalData.terminalCommandOutput;
		if (!this.fullOutputAction || output?.fullOutputPreview === undefined) {
			return output;
		}
		return { ...output, text: output.fullOutputPreview };
	}

	private async _probeFullOutput(resource: URI, terminalUri: URI, runId: string): Promise<void> {
		if (!await this._terminalOutputTextModelService.canResolve(resource)) {
			return;
		}
		if (this._store.isDisposed) {
			return;
		}
		const currentData = this.toolInvocation.toolSpecificData?.kind === 'terminal'
			? migrateLegacyTerminalToolSpecificData(this.toolInvocation.toolSpecificData)
			: undefined;
		const currentTerminalUri = URI.revive(currentData?.terminalCommandUri);
		if (currentData?.isPty !== false || currentData.terminalCommandOutput?.truncated !== true || !currentTerminalUri || !isEqual(currentTerminalUri, terminalUri)) {
			return;
		}
		const editorService = this._editorService;
		const action = this._register(new Action(
			OPEN_TERMINAL_FULL_OUTPUT_ACTION_ID,
			localize('openTerminalFullOutputReadonly', "Open Full Output (Read-Only)"),
			ThemeIcon.asClassName(Codicon.openInProduct),
			true,
			() => editorService.openEditor({
				resource,
				label: getTerminalFullOutputLabel(runId),
				description: localize('chatTerminalFullOutputDescription', "Read-only"),
				options: { revealIfOpened: true }
			})
		));
		this.fullOutputAction = action;
		this._outputView.updateFullOutputAvailability();
		this._updateToolbarActions();
		void this._outputView.refresh().catch(onUnexpectedError);
	}

	private _getResolvedCommand(instance?: ITerminalInstance): ITerminalCommand | undefined {
		const target = instance ?? this._terminalInstance;
		if (!target) {
			return undefined;
		}
		return this._resolveCommand(target);
	}

	private _isInvocationRunning(): boolean {
		const currentTerminalData = this.toolInvocation.toolSpecificData?.kind === 'terminal'
			? migrateLegacyTerminalToolSpecificData(this.toolInvocation.toolSpecificData)
			: this._terminalData;
		if (currentTerminalData.isPty === false) {
			const source = this._outputSource ?? (currentTerminalData.terminalToolSessionId ? this._terminalChatService.getOutputSource(currentTerminalData.terminalToolSessionId) : undefined);
			if (source?.hasExited || currentTerminalData.terminalCommandState?.exitCode !== undefined) {
				return false;
			}
			if (!IChatToolInvocation.isComplete(this.toolInvocation)) {
				return true;
			}
			return currentTerminalData.isBackground === true || currentTerminalData.didContinueInBackground === true;
		}
		const commandExitCode = this._getResolvedCommand()?.exitCode;
		if (commandExitCode !== undefined) {
			return false;
		}
		const storedExitCode = currentTerminalData.terminalCommandState?.exitCode;
		if (storedExitCode !== undefined) {
			return false;
		}
		if (!IChatToolInvocation.isComplete(this.toolInvocation)) {
			return true;
		}
		return currentTerminalData.isBackground === true || currentTerminalData.didContinueInBackground === true;
	}

	private _clearCommandAssociation(options?: { clearPersistentData?: boolean }): void {
		this._terminalCommandUri = undefined;
		if (options?.clearPersistentData) {
			if (this._terminalData.terminalCommandUri) {
				delete this._terminalData.terminalCommandUri;
			}
			if (this._terminalData.terminalToolSessionId) {
				delete this._terminalData.terminalToolSessionId;
			}
		}
		this._decoration.update();
	}

	/**
	 * Determines whether the terminal output should auto-expand.
	 * Returns false in Folded progress mode (unless explicitly forced open),
	 * if already expanded, user has manually toggled, component is disposed,
	 * the command is no longer running, or if the invocation was previously expanded
	 * (to preserve state across re-renders).
	 */
	private _shouldAutoExpand(): boolean {
		return this._mayAutoReveal &&
			!this._outputView.isExpanded &&
			!userToggledInvocations.has(this.toolInvocation) &&
			!this._store.isDisposed &&
			(!this._forceExpandTerminalOutput || !expandedStateByInvocation.has(this.toolInvocation)) &&
			!expandedStateByInvocation.get(this.toolInvocation) &&
			this._isInvocationRunning();
	}

	/**
	 * Registers event listeners on the terminal instance to track command execution,
	 * manage auto-expansion of output, and handle command completion.
	 *
	 * This method sets up:
	 * - Command detection listeners for tracking command lifecycle
	 * - Auto-expand logic based on command output and duration
	 * - Instance disposal handling to clean up actions and state
	 */
	private _registerInstanceListener(terminalInstance: ITerminalInstance): void {
		const commandDetectionListener = this._register(new MutableDisposable<IDisposable>());
		const tryResolveCommand = async (): Promise<ITerminalCommand | undefined> => {
			const resolvedCommand = this._resolveCommand(terminalInstance);
			this._updateToolbarContextKeys(terminalInstance, this._terminalData.terminalToolSessionId);
			return resolvedCommand;
		};

		const attachCommandDetection = async (commandDetection: ICommandDetectionCapability | undefined) => {
			commandDetectionListener.clear();
			if (!commandDetection) {
				// Try AHP command source as fallback
				const ahpSource = this._terminalData.terminalToolSessionId
					? this._terminalChatService.getAhpCommandSource(this._terminalData.terminalToolSessionId)
					: undefined;
				if (ahpSource) {
					this._attachAhpCommandSource(terminalInstance, ahpSource, commandDetectionListener);
				}
				await tryResolveCommand();
				return;
			}

			const store = new DisposableStore();
			let receivedDataCount = 0;

			const hasRealOutput = (): boolean => {
				// Check for snapshot output
				if (this._terminalData.terminalCommandOutput?.text?.trim()) {
					return true;
				}
				// Check for live output (cursor moved past executed marker)
				const command = this._getResolvedCommand(terminalInstance);
				if (!command?.executedMarker || terminalInstance.isDisposed) {
					return false;
				}
				const buffer = terminalInstance.xterm?.raw.buffer.active;
				if (!buffer) {
					return false;
				}
				const cursorLine = buffer.baseY + buffer.cursorY;
				if (cursorLine > command.executedMarker.line) {
					return true;
				}
				// If we've received many data events, treat it as real output even if cursor
				// hasn't moved past the marker (e.g., progress bars updating on same line)
				// Shell integration sequences fire a couple times per command (PromptStart, CommandStart,
				// CommandExecuted), so we need a small threshold to filter those out
				return receivedDataCount > MIN_DATA_EVENTS_FOR_REAL_OUTPUT;
			};

			// Use the extracted auto-expand logic
			const autoExpand = store.add(new TerminalToolAutoExpand({
				onCommandExecuted: Event.map(commandDetection.onCommandExecuted, () => undefined),
				onCommandFinished: Event.map(commandDetection.onCommandFinished, () => undefined),
				onWillData: terminalInstance.onWillData,
				shouldAutoExpand: () => this._shouldAutoExpand(),
				hasRealOutput,
			}));
			store.add(autoExpand.onDidRequestExpand(() => {
				if (this._usesCollapsibleWrapper) {
					this.expandCollapsibleWrapper();
				}
				this._toggleOutput(true);
			}));

			// Track data events to help hasRealOutput detect progress-style output
			store.add(terminalInstance.onWillData(() => {
				receivedDataCount++;
			}));

			store.add(commandDetection.onCommandExecuted(() => {
				this._updateToolbarContextKeys(terminalInstance, this._terminalData.terminalToolSessionId);
			}));

			store.add(commandDetection.onCommandFinished(() => {
				this._updateToolbarContextKeys(terminalInstance, this._terminalData.terminalToolSessionId);
				const resolvedCommand = this._getResolvedCommand(terminalInstance);

				this._handleCommandCompletion(resolvedCommand?.exitCode);

				if (resolvedCommand?.endMarker) {
					commandDetectionListener.clear();
				}
			}));
			commandDetectionListener.value = store;

			const resolvedImmediately = await tryResolveCommand();
			if (resolvedImmediately?.endMarker) {
				commandDetectionListener.clear();
				this._handleCommandCompletion(resolvedImmediately.exitCode);
				return;
			}
		};

		attachCommandDetection(terminalInstance.capabilities.get(TerminalCapability.CommandDetection));
		this._register(terminalInstance.capabilities.onDidAddCommandDetectionCapability(cd => attachCommandDetection(cd)));

		const instanceListener = this._register(terminalInstance.onDisposed(() => {
			if (this._terminalInstance === terminalInstance) {
				this._terminalInstance = undefined;
			}
			this._clearCommandAssociation({ clearPersistentData: true });
			commandDetectionListener.clear();
			this._updateToolbarContextKeys(undefined, this._terminalData.terminalToolSessionId);
			instanceListener.dispose();
		}));
	}

	/**
	 * Sets up listeners using an {@link IAhpTerminalCommandSource} when no local
	 * `ICommandDetectionCapability` is available. Provides auto-expand, toolbar
	 * context key updates, and command completion handling.
	 */
	private _attachAhpCommandSource(
		terminalInstance: ITerminalInstance,
		ahpSource: IAhpTerminalCommandSource,
		commandDetectionListener: MutableDisposable<IDisposable>,
	): void {
		const store = new DisposableStore();

		const hasRealOutput = (): boolean => {
			// For AHP terminals, shell integration sequences are stripped server-side.
			// Real output is simply whether the command has non-empty output.
			const command = this._getResolvedCommand(terminalInstance);
			if (command?.hasOutput()) {
				return true;
			}
			return !!this._terminalData.terminalCommandOutput?.text?.trim();
		};

		const autoExpand = store.add(new TerminalToolAutoExpand({
			onCommandExecuted: Event.map(ahpSource.onCommandExecuted, () => undefined),
			onCommandFinished: Event.map(ahpSource.onCommandFinished, () => undefined),
			onWillData: terminalInstance.onWillData,
			shouldAutoExpand: () => this._shouldAutoExpand(),
			hasRealOutput,
		}));
		store.add(autoExpand.onDidRequestExpand(() => {
			if (this._usesCollapsibleWrapper) {
				this.expandCollapsibleWrapper();
			}
			this._toggleOutput(true);
		}));

		store.add(ahpSource.onCommandExecuted(cmd => {
			// Set terminalCommandId on tool invocation data for future lookups
			if (!this._terminalData.terminalCommandId && cmd.id) {
				this._terminalData.terminalCommandId = cmd.id;
				this._updateToolbarContextKeys(terminalInstance, this._terminalData.terminalToolSessionId);
			}
			if (this._outputView.isExpanded) {
				void this._toggleOutput(true);
			}
		}));

		store.add(ahpSource.onCommandFinished(cmd => {
			if (this._terminalData.terminalCommandId === cmd.id) {
				this._updateToolbarContextKeys(terminalInstance, this._terminalData.terminalToolSessionId);
				const resolvedCommand = this._getResolvedCommand(terminalInstance);
				this._handleCommandCompletion(resolvedCommand?.exitCode);
			}
		}));

		commandDetectionListener.value = store;

		// Check if the command was already resolved (e.g. during content replay)
		const resolvedCommand = this._resolveCommand(terminalInstance);
		if (resolvedCommand?.endMarker) {
			this._handleCommandCompletion(resolvedCommand.exitCode);
		}
	}

	/**
	 * Marks the collapsible wrapper complete and, once the command is done, collapses it
	 * unless the user chose its expanded state or its failure is configured to stay expanded.
	 */
	private _handleCommandCompletion(exitCode: number | undefined): void {
		this.markCollapsibleWrapperComplete();

		// The event can belong to another command in the same terminal
		if (this._isInvocationRunning() || userToggledInvocations.has(this.toolInvocation) || this._forceExpandTerminalOutput) {
			return;
		}

		const autoExpandFailures = this._configurationService.getValue<boolean>(ChatConfiguration.AutoExpandToolFailures);
		if (this._mayAutoReveal) {
			if (autoExpandFailures && exitCode !== undefined && exitCode !== 0) {
				this.expandCollapsibleWrapper();
			} else if (this._awaitsCompletion) {
				this._collapseWhenUnfocused();
			}
		}
		this._awaitsCompletion = false;
	}

	/**
	 * Collapses the finished command once keyboard focus is outside its card, so the collapse
	 * never hides the output or control a user is on.
	 */
	private _collapseWhenUnfocused(): void {
		const collapse = () => {
			this._pendingFocusCollapse.clear();
			// The user may have chosen the card's state while the collapse waited.
			if (!userToggledInvocations.has(this.toolInvocation)) {
				this._thinkingCollapsibleWrapper?.collapse();
				void this._toggleOutput(false).catch(onUnexpectedError);
			}
		};
		if (!dom.isAncestorOfActiveElement(this.domNode)) {
			collapse();
			return;
		}
		this._pendingFocusCollapse.value = dom.addDisposableListener(this.domNode, dom.EventType.FOCUS_OUT, (event: FocusEvent) => {
			// Focus that moves within the card, or stays in it while the window is inactive, has not left.
			const movesWithinCard = dom.isHTMLElement(event.relatedTarget) && this.domNode.contains(event.relatedTarget);
			if (!movesWithinCard && !dom.isAncestorOfActiveElement(this.domNode)) {
				collapse();
			}
		});
	}

	private async _toggleOutput(expanded: boolean): Promise<boolean> {
		const wasPendingRestore = !!this._pendingOutputRestore.value;
		this._pendingOutputRestore.clear();
		const didChange = await this._outputView.toggle(expanded);
		const isExpanded = this._outputView.isExpanded;
		// Only drop the title's bottom border/radius when the output section is
		// actually rendered below the title to visually close the box. Display-only
		// invocations (e.g. a denied command with no terminal session or output) never
		// append the output section (see constructor), so removing the title's bottom
		// border here would leave an open-bottomed box.
		const hasOutputSection = !!this._outputView.domNode.parentElement;
		this._titleElement.classList.toggle('chat-terminal-content-title-no-bottom-radius', isExpanded && hasOutputSection);
		this._toolbarOutputExpanded = isExpanded;
		this._updateToolbarActions();
		if (didChange || wasPendingRestore) {
			expandedStateByInvocation.set(this.toolInvocation, isExpanded);
		}
		return didChange;
	}

	private _restoreOutputWhenVisible(): void {
		if (this._pendingOutputRestore.value) {
			return;
		}
		if (!this._isSerializedInvocation || this._isInvocationRunning() || this._forceExpandTerminalOutput) {
			void this._toggleOutput(true).catch(onUnexpectedError);
			return;
		}

		const pending = new DisposableStore();
		this._pendingOutputRestore.value = pending;
		// Resolve the owning window after the part has been inserted, including in auxiliary windows.
		queueMicrotask(() => {
			if (pending.isDisposed) {
				return;
			}
			const Observer = dom.getWindow(this.domNode).IntersectionObserver;
			if (typeof Observer !== 'function') {
				void this._toggleOutput(true).catch(onUnexpectedError);
				return;
			}
			const observer = new Observer(entries => {
				if (entries.at(-1)?.isIntersecting && !pending.isDisposed) {
					void this._toggleOutput(true).catch(onUnexpectedError);
				}
			});
			pending.add(toDisposable(() => observer.disconnect()));
			observer.observe(this.domNode);
		});
	}

	private async _ensureTerminalInstance(): Promise<ITerminalInstance | undefined> {
		if (this._terminalData.isPty === false) {
			return undefined;
		}
		if (this._terminalInstance?.isDisposed) {
			this._terminalInstance = undefined;
		}
		if (!this._terminalInstance && this._terminalData.terminalToolSessionId) {
			this._terminalInstance = await this._terminalChatService.getTerminalInstanceByToolSessionId(this._terminalData.terminalToolSessionId);
			if (this._terminalInstance?.isDisposed) {
				this._terminalInstance = undefined;
			}
		}
		return this._terminalInstance;
	}

	public didRegisterOutputSource(terminalToolSessionId: string): void {
		if (this._terminalData.isPty === false && this._terminalData.terminalToolSessionId === terminalToolSessionId) {
			this._attachOutputSource();
		}
	}

	private _attachOutputSource(): void {
		const source = this._terminalChatService.getOutputSource(this._terminalData.terminalToolSessionId);
		if (!source || source === this._outputSource) {
			return;
		}
		this._outputSource = source;
		const store = new DisposableStore();
		const onCommandExecuted = store.add(new Emitter<void>());
		const onCommandFinished = store.add(new Emitter<void>());
		const autoExpand = store.add(new TerminalToolAutoExpand({
			onCommandExecuted: onCommandExecuted.event,
			onCommandFinished: onCommandFinished.event,
			onWillData: source.onDidChange,
			shouldAutoExpand: () => this._shouldAutoExpand(),
			hasRealOutput: () => !!source.output,
		}));
		store.add(autoExpand.onDidRequestExpand(() => {
			if (this._usesCollapsibleWrapper) {
				this.expandCollapsibleWrapper();
			}
			void this._toggleOutput(true);
		}));
		store.add(source.onDidChange(() => {
			this._decoration.update();
			this._updateToolbarContextKeys(undefined, this._terminalData.terminalToolSessionId);
			void this._outputView.refresh();
			if (source.hasExited) {
				onCommandFinished.fire();
				this._handleCommandCompletion(source.exitCode);
			}
		}));
		this._outputSourceListener.value = store;
		onCommandExecuted.fire();
		if (source.hasExited) {
			onCommandFinished.fire();
			this._handleCommandCompletion(source.exitCode);
		}
		this._decoration.update();
		this._updateToolbarContextKeys(undefined, this._terminalData.terminalToolSessionId);
		void this._outputView.refresh();
	}

	private _handleOutputFocus(): void {
		this._terminalOutputContextKey.set(true);
		this._terminalChatService.setFocusedProgressPart(this);
		this._outputView.updateAriaLabel();
	}

	private _handleOutputBlur(event: FocusEvent): void {
		const nextTarget = event.relatedTarget as HTMLElement | null;
		if (this._outputView.containsElement(nextTarget)) {
			return;
		}
		this._terminalOutputContextKey.reset();
		this._terminalChatService.clearFocusedProgressPart(this);
	}

	private _handleDispose(): void {
		this._terminalOutputContextKey.reset();
		this._terminalChatService.clearFocusedProgressPart(this);
	}

	public getCommandAndOutputAsText(): string | undefined {
		return this._outputView.getCommandAndOutputAsText();
	}

	public focusOutput(): void {
		this._outputView.focus();
	}

	private _focusChatInput(): void {
		const widget = this._chatWidgetService.getWidgetBySessionResource(this._sessionResource);
		widget?.focusInput();
	}

	public async focusTerminal(): Promise<void> {
		if (this._terminalData.isPty === false) {
			return;
		}
		const instance = await this._ensureTerminalInstance();

		type FocusChatInstanceTelemetryEvent = {
			target: 'instance' | 'commandUri' | 'none';
			location: 'panel' | 'editor';
		};

		type FocusChatInstanceTelemetryClassification = {
			owner: 'meganrogge';
			comment: 'Track usage of the focus chat terminal action.';
			target: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether focusing targeted an existing instance or opened a command URI.' };
			location: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Location of the terminal instance when focusing.' };
		};

		let target: FocusChatInstanceTelemetryEvent['target'] = 'none';
		let location: FocusChatInstanceTelemetryEvent['location'] = 'panel';
		if (instance) {
			target = 'instance';
			location = instance.target === TerminalLocation.Editor ? 'editor' : 'panel';
		} else if (this._terminalCommandUri) {
			target = 'commandUri';
		}
		this._telemetryService.publicLog2<FocusChatInstanceTelemetryEvent, FocusChatInstanceTelemetryClassification>('terminal/chatFocusInstance', { target, location });

		if (instance) {
			this._terminalService.setActiveInstance(instance);
			if (instance.target === TerminalLocation.Editor) {
				this._terminalEditorService.openEditor(instance);
			} else {
				await this._terminalGroupService.showPanel(true);
			}
			this._terminalService.setActiveInstance(instance);
			await instance.focusWhenReady(true);
			const command = this._getResolvedCommand(instance);
			if (command) {
				instance.xterm?.markTracker.revealCommand(command);
			}
			return;
		}

		if (this._terminalCommandUri) {
			this._terminalService.openResource(this._terminalCommandUri);
		}
	}

	public continueInBackground(): void {
		const sessionId = this._terminalData.terminalToolSessionId;
		if (sessionId) {
			this._terminalChatService.continueInBackground(sessionId);
		}
	}

	public markContinuedInBackground(): void {
		this._terminalData.didContinueInBackground = true;
		this._toolbarCanContinueInBackground = false;
		this._updateToolbarActions();
	}

	public async toggleOutputFromAction(): Promise<void> {
		userToggledInvocations.add(this.toolInvocation);
		const targetExpanded = !this._outputView.isExpanded;
		expandedStateByInvocation.set(this.toolInvocation, targetExpanded);

		type ToggleChatTerminalOutputTelemetryEvent = {
			previousExpanded: boolean;
		};
		type ToggleChatTerminalOutputTelemetryClassification = {
			owner: 'meganrogge';
			comment: 'Track usage of the toggle chat terminal output action.';
			previousExpanded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the terminal output was expanded before the toggle.' };
		};
		this._telemetryService.publicLog2<ToggleChatTerminalOutputTelemetryEvent, ToggleChatTerminalOutputTelemetryClassification>('terminal/chatToggleOutput', {
			previousExpanded: this._outputView.isExpanded
		});

		await this._toggleOutput(targetExpanded);
	}

	public async toggleOutputFromKeyboard(): Promise<void> {
		userToggledInvocations.add(this.toolInvocation);
		const targetExpanded = !this._outputView.isExpanded;
		expandedStateByInvocation.set(this.toolInvocation, targetExpanded);
		if (targetExpanded) {
			await this._toggleOutput(true);
			this.focusOutput();
			return;
		}
		await this._collapseOutputAndFocusInput();
	}

	private async _collapseOutputAndFocusInput(): Promise<void> {
		if (this._outputView.isExpanded) {
			await this._toggleOutput(false);
		}
		this._focusChatInput();
	}

	private _resolveCommand(instance: ITerminalInstance): ITerminalCommand | undefined {
		if (instance.isDisposed) {
			return undefined;
		}

		const targetId = this._terminalData.terminalCommandId;

		// Try local shell integration command detection first
		const commandDetection = instance.capabilities.get(TerminalCapability.CommandDetection);
		if (commandDetection && targetId) {
			const commands = commandDetection.commands;
			if (commands && commands.length > 0) {
				const fromHistory = commands.find(c => c.id === targetId);
				if (fromHistory) {
					return fromHistory;
				}
			}

			const executing = commandDetection.executingCommandObject;
			if (executing && executing.id === targetId) {
				return executing;
			}
		}

		// Fall back to AHP command source
		const sessionId = this._terminalData.terminalToolSessionId;
		if (sessionId) {
			const ahpSource = this._terminalChatService.getAhpCommandSource(sessionId);
			if (ahpSource) {
				if (targetId) {
					return ahpSource.getCommandById(targetId);
				}
				// No specific command ID — return executing or most recent
				return ahpSource.executingCommandObject ?? ahpSource.commands[ahpSource.commands.length - 1];
			}
		}

		return undefined;
	}
}

/**
 * A component that displays terminal command output in an expandable/collapsible section.
 *
 * This component supports two modes of displaying output:
 * - **Live output**: Mirrors the output from a running terminal instance in real-time,
 *   supporting streaming updates, scroll-lock behavior, and user input forwarding.
 * - **Snapshot output**: Displays a static snapshot of previously captured terminal output,
 *   useful for serialized/restored chat sessions.
 *
 * Features:
 * - Automatic height calculation based on line count (min/max row limits)
 * - Scroll-lock behavior: stays at bottom during streaming, respects user scroll position
 * - Accessibility: proper ARIA labels and accessible view support
 * - Theme-aware background color that adapts to panel vs editor context
 */
export class ChatTerminalToolOutputSection extends Disposable {
	public readonly domNode: HTMLElement;

	public get isExpanded(): boolean {
		return this.domNode.classList.contains('expanded');
	}

	private readonly _outputBody: HTMLElement;
	private _scrollableContainer: DomScrollableElement | undefined;
	private _isAtBottom: boolean = true;
	private _isProgrammaticScroll: boolean = false;
	private _mirror: DetachedTerminalCommandMirror | undefined;
	private _snapshotMirror: DetachedTerminalSnapshotMirror | undefined;
	private readonly _contentContainer: HTMLElement;
	private readonly _terminalContainer: HTMLElement;
	private readonly _emptyElement: HTMLElement;
	private readonly _truncationElement: HTMLElement;
	private readonly _fullOutputLink = this._register(new MutableDisposable<Link>());
	private _lastRenderedLineCount: number | undefined;
	private readonly _outputRelayout = this._register(new MutableDisposable());
	/** The latest requested state, so a collapse requested while the output still loads is not undone. */
	private _expandRequested = false;

	private readonly _onDidFocusEmitter = this._register(new Emitter<void>());
	public get onDidFocus() { return this._onDidFocusEmitter.event; }
	private readonly _onDidBlurEmitter = this._register(new Emitter<FocusEvent>());
	public get onDidBlur() { return this._onDidBlurEmitter.event; }

	constructor(
		private readonly _ensureTerminalInstance: () => Promise<ITerminalInstance | undefined>,
		private readonly _resolveCommand: () => ITerminalCommand | undefined,
		private readonly _getOutputSource: () => IChatTerminalOutputSource | undefined,
		private readonly _getTerminalCommandOutput: () => IChatTerminalToolInvocationData['terminalCommandOutput'] | undefined,
		private readonly _getCommandText: () => string,
		private readonly _getStoredTheme: () => IChatTerminalToolInvocationData['terminalTheme'] | undefined,
		/** The rows of scrollback for snapshot and streamed output, or `undefined` for the terminal setting. */
		private readonly _getSnapshotScrollback: () => number | undefined,
		private readonly _isInvocationRunning: () => boolean,
		private readonly _getFullOutputAction: () => IAction | undefined,
		private readonly _hasTerminalSession: boolean,
		@IAccessibleViewService private readonly _accessibleViewService: IAccessibleViewService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ITerminalConfigurationService private readonly _terminalConfigurationService: ITerminalConfigurationService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService
	) {
		super();

		const containerElements = h('.chat-terminal-output-container@container', [
			h('.chat-terminal-output-body@body', [
				h('.chat-terminal-output-content@content', [
					h('.chat-terminal-output-terminal@terminal'),
					h('.chat-terminal-output-empty@empty')
				])
			]),
			h('.chat-terminal-output-truncation@truncation')
		]);
		this.domNode = containerElements.container;
		this.domNode.classList.add('collapsed');
		this._outputBody = containerElements.body;
		this._contentContainer = containerElements.content;
		this._terminalContainer = containerElements.terminal;

		this._emptyElement = containerElements.empty;
		this._truncationElement = containerElements.truncation;
		this._contentContainer.appendChild(this._emptyElement);

		this._register(dom.addDisposableListener(this.domNode, dom.EventType.FOCUS_IN, () => this._onDidFocusEmitter.fire()));
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.FOCUS_OUT, event => this._onDidBlurEmitter.fire(event)));

		// Reflow can change the observed height; defer it out of ResizeObserver delivery.
		const resizeObserver = this._register(new dom.DisposableResizeObserver('ChatTerminalToolProgressPart.handleResize', () => this._scheduleOutputRelayout()));
		this._register(resizeObserver.observe(this.domNode));
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(ChatConfiguration.TerminalOutputReflow)) {
				void this._handleResize().catch(onUnexpectedError);
			}
		}));

		const backgroundColor = ChatContextKeys.inChatEditor.getValue(this._contextKeyService) ? editorBackground : PANEL_BACKGROUND;
		this.domNode.style.backgroundColor = asCssVariable(backgroundColor);
	}

	public async toggle(expanded: boolean): Promise<boolean> {
		this._expandRequested = expanded;
		const currentlyExpanded = this.isExpanded;
		if (expanded === currentlyExpanded) {
			if (expanded) {
				await this._updateTerminalContent();
			}
			return false;
		}

		if (!expanded) {
			this._setExpanded(false);
			this._isAtBottom = true;
			return true;
		}

		if (!this._scrollableContainer) {
			await this._createScrollableContainer();
		}
		await this._updateTerminalContent();
		if (!this._expandRequested) {
			return false;
		}

		// Only now show the expanded state (after content is ready)
		this._setExpanded(true);
		const result = await this._layoutMirrorWidth();
		this._layoutOutput(result?.lineCount);
		this._scrollOutputToBottom();
		this._scheduleOutputRelayout();
		return true;
	}

	public async refresh(): Promise<void> {
		this.updateAriaLabel();
		if (this.isExpanded) {
			await this._updateTerminalContent();
		} else {
			await this._renderCollapsedStream();
		}
	}

	public focus(): void {
		this._scrollableContainer?.getDomNode().focus();
	}

	public containsElement(element: HTMLElement | null): boolean {
		return !!element && this.domNode.contains(element);
	}

	private _canOpenFullOutput(): boolean {
		return !!this._getFullOutputAction()?.enabled
			&& !!this._getTerminalCommandOutput()?.truncated
			&& !this._isInvocationRunning();
	}

	private _openFullOutput(): void {
		const action = this._getFullOutputAction();
		if (action && this._canOpenFullOutput()) {
			void Promise.resolve().then(() => action.run()).catch(onUnexpectedError);
		}
	}

	public updateAriaLabel(): void {
		if (!this._scrollableContainer) {
			return;
		}
		const command = this._resolveCommand();
		const commandText = command?.command ?? this._getCommandText();
		if (!commandText) {
			return;
		}
		const ariaLabel = this._canOpenFullOutput()
			? localize('chatTerminalFullOutputAriaLabel', "Terminal output for {0}. Press Enter to open the full output in a read-only editor.", commandText)
			: localize('chatTerminalOutputAriaLabel', 'Terminal output for {0}', commandText);
		const scrollableDomNode = this._scrollableContainer.getDomNode();
		scrollableDomNode.setAttribute('role', 'region');
		const accessibleViewHint = this._accessibleViewService.getOpenAriaHint(AccessibilityVerbositySettingId.TerminalChatOutput);
		const label = accessibleViewHint
			? ariaLabel + ', ' + accessibleViewHint
			: ariaLabel;
		scrollableDomNode.setAttribute('aria-label', label);
	}

	public updateFullOutputAvailability(): void {
		this.updateAriaLabel();
		this._setTruncationMessage(!!this._getTerminalCommandOutput()?.truncated);
	}

	public getCommandAndOutputAsText(): string | undefined {
		const command = this._resolveCommand();
		const commandText = command?.command ?? this._getCommandText();
		if (!commandText) {
			return undefined;
		}
		const commandHeader = localize('chatTerminalOutputAccessibleViewHeader', 'Command: {0}', commandText);
		const fullOutputMessage = this._getFullOutputMessage();
		const fullOutputAvailable = fullOutputMessage !== undefined;
		const fullOutputAvailability = fullOutputAvailable
			? `\n${fullOutputMessage}`
			: '';
		if (command) {
			const rawOutput = command.getOutput();
			if (!rawOutput || rawOutput.trim().length === 0) {
				const emptyMessage = fullOutputAvailable
					? localize('chatTerminalOutputPreviewUnavailable', 'A preview is not available.')
					: localize('chat.terminalOutputEmpty', 'No output was produced by the command.');
				return `${commandHeader}\n${emptyMessage}${fullOutputAvailability}`;
			}
			const lines = rawOutput.split('\n');
			return `${commandHeader}\n${lines.join('\n').trimEnd()}${fullOutputAvailability}`;
		}

		const source = this._getOutputSource();
		// Output a stream has dropped can still be in the mirror's scrollback, where sighted users can scroll to it
		const snapshot = source
			? { text: this._snapshotMirror?.getScrollbackText(source.output, source.outputPosition) ?? source.output }
			: this._getTerminalCommandOutput();
		if (!snapshot) {
			return `${commandHeader}\n${localize('chatTerminalOutputUnavailable', 'Command output is no longer available.')}`;
		}
		const plain = removeAnsiEscapeCodes((snapshot.text ?? ''));
		if (!plain.trim().length) {
			const emptyMessage = fullOutputAvailable
				? localize('chatTerminalOutputPreviewUnavailable', 'A preview is not available.')
				: localize('chat.terminalOutputEmpty', 'No output was produced by the command.');
			return `${commandHeader}\n${emptyMessage}${fullOutputAvailability}`;
		}
		let outputText = plain.trimEnd();
		if (snapshot.truncated && !fullOutputAvailable) {
			outputText += `\n${localize('chatTerminalOutputTruncated', "Output truncated.")}`;
		}
		return `${commandHeader}\n${outputText}${fullOutputAvailability}`;
	}

	private _getFullOutputMessage(): string | undefined {
		const output = this._getTerminalCommandOutput();
		if (!output?.truncated || !this._getFullOutputAction()) {
			return undefined;
		}
		const command = this._resolveCommand();
		const source = this._getOutputSource();
		const displayedOutput = command ? command.getOutput() : source ? source.output : output.text;
		const showingPreview = output.fullOutputPreview !== undefined && removeAnsiEscapeCodes(displayedOutput ?? '').trim().length > 0;
		return showingPreview
			? localize('chatTerminalFullOutputPreview', "Showing a preview. Use Open Full Output (Read-Only) to view the captured output.")
			: localize('chatTerminalFullOutputAvailable', "Use Open Full Output (Read-Only) to view the captured output.");
	}

	private _setExpanded(expanded: boolean): void {
		this.domNode.classList.toggle('expanded', expanded);
		this.domNode.classList.toggle('collapsed', !expanded);
	}

	private async _createScrollableContainer(): Promise<void> {
		this._scrollableContainer = this._register(new DomScrollableElement(this._outputBody, {
			vertical: ScrollbarVisibility.Hidden,
			horizontal: ScrollbarVisibility.Hidden,
			handleMouseWheel: true
		}));
		const scrollableDomNode = this._scrollableContainer.getDomNode();
		scrollableDomNode.tabIndex = 0;
		this.domNode.insertBefore(scrollableDomNode, this._truncationElement);
		this.updateAriaLabel();
		this._register(dom.addDisposableListener(scrollableDomNode, dom.EventType.KEY_DOWN, event => {
			if (event.target === scrollableDomNode && new StandardKeyboardEvent(event).equals(KeyCode.Enter) && this._canOpenFullOutput()) {
				event.preventDefault();
				event.stopPropagation();
				this._openFullOutput();
			}
		}));

		// Show horizontal scrollbar on hover/focus, hide otherwise to prevent flickering during streaming
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.MOUSE_ENTER, () => {
			this._scrollableContainer?.updateOptions({ horizontal: ScrollbarVisibility.Auto });
		}));
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.MOUSE_LEAVE, () => {
			this._scrollableContainer?.updateOptions({ horizontal: ScrollbarVisibility.Hidden });
		}));
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.FOCUS_IN, () => {
			this._scrollableContainer?.updateOptions({ horizontal: ScrollbarVisibility.Auto });
		}));
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.FOCUS_OUT, () => {
			this._scrollableContainer?.updateOptions({ horizontal: ScrollbarVisibility.Hidden });
		}));

		// Track scroll state to enable scroll lock behavior (only for user scrolls)
		this._register(this._scrollableContainer.onScroll(() => {
			if (this._isProgrammaticScroll) {
				return;
			}
			this._isAtBottom = this._computeIsAtBottom();
		}));
	}

	private async _updateTerminalContent(): Promise<void> {
		this.updateAriaLabel();
		this._setTruncationMessage(this._getTerminalCommandOutput()?.truncated === true);
		const outputSource = this._getOutputSource();
		if (outputSource) {
			this._disposeLiveMirror();
			const storedOutput = this._getTerminalCommandOutput();
			if (outputSource.output) {
				await this._renderSnapshotOutput({ text: outputSource.output }, outputSource.outputPosition);
			} else if (storedOutput?.truncated) {
				await this._renderSnapshotOutput(storedOutput);
			} else if (!outputSource.hasExited) {
				this._hideEmptyMessage();
				this._layoutOutput(0);
			} else {
				this._showEmptyMessage(localize('chat.terminalOutputEmpty', 'No output was produced by the command.'));
				this._layoutOutput(0);
			}
			return;
		}
		const liveTerminalInstance = await this._resolveLiveTerminal();
		const command = liveTerminalInstance ? this._resolveCommand() : undefined;
		const snapshot = this._getTerminalCommandOutput();

		if (liveTerminalInstance && command) {
			const handled = await this._renderLiveOutput(liveTerminalInstance, command);
			if (handled) {
				return;
			}
		}

		this._disposeLiveMirror();

		if (snapshot) {
			await this._renderSnapshotOutput(snapshot);
			return;
		}

		if (!this._hasTerminalSession) {
			return;
		}

		if (this._isInvocationRunning()) {
			this._hideEmptyMessage();
			this._layoutOutput(0);
			return;
		}

		this._renderUnavailableMessage(liveTerminalInstance);
	}

	private async _renderLiveOutput(liveTerminalInstance: ITerminalInstance, command: ITerminalCommand): Promise<boolean> {
		if (this._mirror) {
			return true;
		}
		await liveTerminalInstance.xtermReadyPromise;
		if (this._store.isDisposed || liveTerminalInstance.isDisposed || !liveTerminalInstance.xterm) {
			this._disposeLiveMirror();
			return false;
		}
		if (this._mirror) {
			return true;
		}
		const mirror = this._register(this._instantiationService.createInstance(DetachedTerminalCommandMirror, liveTerminalInstance.xterm, command));
		this._mirror = mirror;
		this._register(mirror.onDidChangeRowHeight(() => this._handleMirrorRowHeightChange()));
		this._register(mirror.onDidUpdate(result => {
			// Hide empty message as soon as we get output
			if (result.lineCount && result.lineCount > 0) {
				this._hideEmptyMessage();
			}
			this._layoutOutput(result.lineCount);
			if (this._isAtBottom) {
				this._scrollOutputToBottom();
			}
		}));
		// Forward input from the mirror terminal to the live terminal instance
		this._register(mirror.onDidInput(data => {
			if (!liveTerminalInstance.isDisposed) {
				liveTerminalInstance.sendText(data, false);
			}
		}));
		await mirror.attach(this._terminalContainer);
		await this._layoutMirrorWidth(mirror);
		let result = await mirror.renderCommand();
		// Only show "No output" message if:
		// 1. Command has finished (has endMarker), AND
		// 2. There's no output after retrying
		// If command is still running, don't show the message - output may come later
		let commandFinished = !!command.endMarker;
		let hasOutput = result && result.lineCount && result.lineCount > 0;

		// If we got no output, poll until either output appears or command finishes
		// This handles cases where:
		// 1. Command is running but executedMarker isn't set yet (renderCommand returns undefined)
		// 2. Command finished quickly but buffer isn't ready yet
		if (!hasOutput) {
			for (let retry = 0; retry < MAX_OUTPUT_POLL_RETRIES && !hasOutput; retry++) {
				await timeout(OUTPUT_POLL_DELAY_MS);
				if (this._store.isDisposed) {
					return true;
				}
				result = await mirror.renderCommand();
				hasOutput = result && result.lineCount && result.lineCount > 0;
				commandFinished = !!command.endMarker;
				// Stop polling if command finished (we'll show "no output" or output)
				if (commandFinished) {
					break;
				}
			}
		}

		if (!hasOutput) {
			if (commandFinished) {
				this._showEmptyMessage(localize('chat.terminalOutputEmpty', 'No output was produced by the command.'));
			}
			// If command is still running, leave content empty but don't show "no output" message
		} else {
			this._hideEmptyMessage();
		}
		this._layoutOutput(result?.lineCount ?? 0);
		return true;
	}

	/**
	 * Keeps a mirror that already shows a stream up to date while collapsed. The stream drops its oldest output,
	 * so a mirror left behind would have to start over from the retained output once expanded again.
	 */
	private async _renderCollapsedStream(): Promise<void> {
		const source = this._getOutputSource();
		if (!this._snapshotMirror || !source?.output) {
			return;
		}
		this._snapshotMirror.setOutput({ text: source.output }, source.outputPosition);
		await this._snapshotMirror.render();
	}

	private async _renderSnapshotOutput(snapshot: NonNullable<IChatTerminalToolInvocationData['terminalCommandOutput']>, position?: IChatTerminalOutputPosition): Promise<void> {
		this._setTruncationMessage(snapshot.truncated === true || this._canOpenFullOutput());
		if (this._snapshotMirror) {
			this._snapshotMirror.setOutput(snapshot, position);
			await this._layoutMirrorWidth(this._snapshotMirror);
			const result = await this._snapshotMirror.render();
			this._layoutOutput(result?.lineCount ?? snapshot.lineCount ?? this._lastRenderedLineCount ?? 0);
			return;
		}
		if (this._store.isDisposed) {
			return;
		}
		dom.clearNode(this._terminalContainer);
		this._snapshotMirror = this._register(this._instantiationService.createInstance(DetachedTerminalSnapshotMirror, snapshot, this._getStoredTheme, this._getSnapshotScrollback()));
		this._register(this._snapshotMirror.onDidChangeRowHeight(() => this._handleMirrorRowHeightChange()));
		await this._snapshotMirror.attach(this._terminalContainer);
		this._snapshotMirror.setOutput(snapshot, position);
		await this._layoutMirrorWidth(this._snapshotMirror);
		const result = await this._snapshotMirror.render();
		const hasText = !!snapshot.text && snapshot.text.length > 0;
		if (hasText) {
			this._hideEmptyMessage();
		} else {
			this._showEmptyMessage(snapshot.truncated
				? localize('chatTerminalOutputPreviewUnavailable', 'A preview is not available.')
				: localize('chat.terminalOutputEmpty', 'No output was produced by the command.'));
		}
		const lineCount = result?.lineCount ?? snapshot.lineCount ?? 0;
		this._layoutOutput(lineCount);
	}

	private _setTruncationMessage(visible: boolean): void {
		if (visible && this._canOpenFullOutput()) {
			if (!this._fullOutputLink.value) {
				this._truncationElement.textContent = localize('chatTerminalOutputTruncated', "Output truncated.");
				this._truncationElement.append(' ');
				this._fullOutputLink.value = this._instantiationService.createInstance(Link, this._truncationElement, {
					label: localize('chatTerminalViewFullOutputLink', "View Full Output"),
					href: '#',
					title: localize('openTerminalFullOutputReadonly', "Open Full Output (Read-Only)"),
				}, { opener: () => this._openFullOutput() });
			}
			return;
		}
		this._fullOutputLink.clear();
		this._truncationElement.textContent = visible ? localize('chatTerminalOutputTruncated', "Output truncated.") : '';
	}

	private _renderUnavailableMessage(liveTerminalInstance: ITerminalInstance | undefined): void {
		dom.clearNode(this._terminalContainer);
		this._lastRenderedLineCount = undefined;
		if (!liveTerminalInstance) {
			this._showEmptyMessage(localize('chat.terminalOutputTerminalMissing', 'Terminal is no longer available.'));
		} else {
			this._showEmptyMessage(localize('chat.terminalOutputCommandMissing', 'Command information is not available.'));
		}
	}

	private async _resolveLiveTerminal(): Promise<ITerminalInstance | undefined> {
		const instance = await this._ensureTerminalInstance();
		return instance && !instance.isDisposed ? instance : undefined;
	}

	private _showEmptyMessage(message: string): void {
		this._emptyElement.textContent = message;
		this._terminalContainer.classList.add('chat-terminal-output-terminal-no-output');
		this.domNode.classList.add('chat-terminal-output-container-no-output');
	}

	private _hideEmptyMessage(): void {
		this._emptyElement.textContent = '';
		this._terminalContainer.classList.remove('chat-terminal-output-terminal-no-output');
		this.domNode.classList.remove('chat-terminal-output-container-no-output');
	}

	private _disposeLiveMirror(): void {
		if (this._mirror) {
			this._mirror.dispose();
			this._mirror = undefined;
		}
	}

	private _scheduleOutputRelayout(): void {
		if (this._outputRelayout.value || this._store.isDisposed) {
			return;
		}
		this._outputRelayout.value = dom.scheduleAtNextAnimationFrame(dom.getWindow(this.domNode), () => {
			this._outputRelayout.clear();
			void this._handleResize().catch(onUnexpectedError);
		});
	}

	/**
	 * The mirror's painted cell metrics changed: the first render replaces the pre-render
	 * font estimate, and later renders can reflect DPR changes. Re-run layout so the box
	 * height and wrap width match what xterm actually painted.
	 */
	private async _handleMirrorRowHeightChange(): Promise<void> {
		const result = await this._layoutMirrorWidth();
		if (!this._store.isDisposed) {
			this._layoutOutput(result?.lineCount);
		}
	}

	private async _handleResize(): Promise<void> {
		if (!this._scrollableContainer) {
			return;
		}
		if (this.isExpanded) {
			const result = await this._layoutMirrorWidth();
			if (this._store.isDisposed) {
				return;
			}
			this._layoutOutput(result?.lineCount);
			this._scrollOutputToBottom();
		} else {
			this._scrollableContainer.scanDomNode();
		}
	}

	/**
	 * Resizes the mirror's column count to fill the currently available width. No-op while the
	 * width is unmeasurable (e.g. collapsed); the mirror keeps its current cols until the next
	 * layout opportunity. When reflow is disabled, the mirror uses its fixed cols instead.
	 */
	private async _layoutMirrorWidth(mirror: DetachedTerminalCommandMirror | DetachedTerminalSnapshotMirror | undefined = this._snapshotMirror ?? this._mirror): Promise<IDetachedTerminalCommandMirrorRenderResult | undefined> {
		if (!mirror) {
			return undefined;
		}
		const width = this._terminalContainer.clientWidth || this._outputBody.clientWidth || this.domNode.clientWidth || (this.domNode.parentElement?.clientWidth ?? 0);
		if (width <= 0) {
			return undefined;
		}
		return mirror.layout(width, this._configurationService.getValue<boolean>(ChatConfiguration.TerminalOutputReflow) !== false);
	}

	private _layoutOutput(lineCount?: number): void {
		if (!this._scrollableContainer) {
			return;
		}

		if (lineCount !== undefined) {
			this._lastRenderedLineCount = lineCount;
		} else {
			lineCount = this._lastRenderedLineCount;
		}

		if (!this.isExpanded || lineCount === undefined) {
			this._scrollableContainer.scanDomNode();
			return;
		}

		const scrollableDomNode = this._scrollableContainer.getDomNode();
		const rowHeight = this._computeRowHeightPx();
		const outputPadding = this._getOutputPadding();
		const guidanceHeight = this._truncationElement.offsetHeight;
		// The container carries a CSS max-height with overflow: hidden; keep the row cap
		// under it so the CSS limit can never slice a row that the height math allowed.
		let maxRows = MAX_OUTPUT_ROWS;
		const containerMaxHeight = Number.parseFloat(dom.getComputedStyle(this.domNode).maxHeight);
		if (!Number.isNaN(containerMaxHeight)) {
			maxRows = Math.max(Math.min(maxRows, Math.floor((containerMaxHeight - outputPadding - guidanceHeight) / rowHeight)), MIN_OUTPUT_ROWS);
		}
		const contentRows = Math.min(Math.max(lineCount, MIN_OUTPUT_ROWS), maxRows);
		// Use the line-count-based calculation directly rather than constraining by
		// _outputBody.clientHeight. The DOM measurement races with xterm's async
		// rendering — when new lines arrive, clientHeight reflects the stale
		// (pre-render) size, causing the viewport to be too short and clipping the
		// last line. The height is an exact multiple of the mirror's painted row
		// height (plus the output padding) with no rounding slack, so the box always
		// ends on a whole row.
		scrollableDomNode.style.height = `${contentRows * rowHeight + outputPadding}px`;
		this._scrollableContainer.scanDomNode();
	}

	private _computeIsAtBottom(): boolean {
		if (!this._scrollableContainer) {
			return true;
		}
		const dimensions = this._scrollableContainer.getScrollDimensions();
		const scrollPosition = this._scrollableContainer.getScrollPosition();
		// Consider "at bottom" if within a small threshold to account for rounding
		const threshold = 5;
		return scrollPosition.scrollTop >= dimensions.scrollHeight - dimensions.height - threshold;
	}

	private _scrollOutputToBottom(): void {
		if (!this._scrollableContainer) {
			return;
		}
		this._isProgrammaticScroll = true;
		const dimensions = this._scrollableContainer.getScrollDimensions();
		this._scrollableContainer.setScrollPosition({ scrollTop: dimensions.scrollHeight });
		this._isProgrammaticScroll = false;
	}

	private _getOutputPadding(): number {
		const style = dom.getComputedStyle(this._outputBody);
		const paddingTop = Number.parseFloat(style.paddingTop || '0');
		const paddingBottom = Number.parseFloat(style.paddingBottom || '0');
		return paddingTop + paddingBottom;
	}

	private _computeRowHeightPx(): number {
		// Prefer the mirror's own row height: once its renderer has initialized this is the
		// exact cell height xterm paints, so the box ends on a whole row instead of slicing
		// the last one via the config-based estimate below.
		const mirrorRowHeight = (this._snapshotMirror ?? this._mirror)?.getRowHeightPx();
		if (mirrorRowHeight !== undefined) {
			return mirrorRowHeight;
		}
		const window = dom.getWindow(this.domNode);
		const font = this._terminalConfigurationService.getFont(window);
		const hasCharHeight = isNumber(font.charHeight) && font.charHeight > 0;
		const hasFontSize = isNumber(font.fontSize) && font.fontSize > 0;
		const hasLineHeight = isNumber(font.lineHeight) && font.lineHeight > 0;
		const charHeight = (hasCharHeight ? font.charHeight : (hasFontSize ? font.fontSize : 1)) ?? 1;
		const lineHeight = hasLineHeight ? font.lineHeight : 1;
		const rowHeight = Math.ceil(charHeight * lineHeight);
		return Math.max(rowHeight, 1);
	}

}

export class ChatTerminalThinkingCollapsibleWrapper extends ChatCollapsibleContentPart {
	private readonly _terminalContentElement: HTMLElement;
	private readonly _commandText: string;
	private readonly _intention: string | undefined;
	private readonly _isSandboxWrapped: boolean;
	private _isComplete: boolean;
	private readonly _isSkipped: boolean;
	private _isRunningInBackground: boolean;
	private readonly _onFocusTerminal: (() => void) | undefined;
	private readonly _inThinking: boolean;
	private readonly _showLinkDisposables = this._register(new MutableDisposable<DisposableStore>());
	private _showLinkElement: HTMLElement | undefined;

	constructor(
		commandText: string,
		intention: string | undefined,
		isSandboxWrapped: boolean,
		contentElement: HTMLElement,
		context: IChatContentPartRenderContext,
		initialExpanded: boolean,
		isComplete: boolean,
		isSkipped: boolean,
		isRunningInBackground: boolean,
		onFocusTerminal: (() => void) | undefined,
		inThinking: boolean,
		@IHoverService hoverService: IHoverService,
		@IConfigurationService configurationService: IConfigurationService,
		@ITelemetryService telemetryService: ITelemetryService,
	) {
		// When the model supplied an intention (why it's running the command),
		// use it as the descriptive text instead of the generic verb. Skipped
		// commands keep the explicit "Skipped" wording since they never ran.
		// The intention and command are not localizable, so they are combined
		// directly; only the state suffix is externalized.
		const intentionText = intention && !isSkipped ? intention : undefined;
		const stateTitle = isSkipped
			? localize('chat.terminal.skipped.plain', "Skipped {0}", commandText)
			: isRunningInBackground
				? localize('chat.terminal.runningInBackground.plain', "Running {0} in background", commandText)
				: isComplete
					? localize('chat.terminal.ran.plain', "Ran {0}", commandText)
					: localize('chat.terminal.running.plain', "Running {0}", commandText);
		const title = intentionText
			? isRunningInBackground
				? `${intentionText} ${commandText}${localize('chat.terminal.backgroundSuffix', " in background")}`
				: `${intentionText} ${commandText}`
			: stateTitle;
		super(title, context, undefined, hoverService, configurationService, telemetryService);

		this._terminalContentElement = contentElement;
		this._commandText = commandText;
		this._intention = intentionText;
		this._isSandboxWrapped = isSandboxWrapped;
		this._isComplete = isComplete;
		this._isSkipped = isSkipped;
		this._isRunningInBackground = isRunningInBackground;
		this._onFocusTerminal = onFocusTerminal;
		this._inThinking = inThinking;

		this.domNode.classList.add('chat-terminal-thinking-collapsible');

		if (isComplete) {
			this.icon = Codicon.check;
		}

		this._setCodeFormattedTitle();
		this._updateShowLink();
		this.setExpanded(initialExpanded);
	}

	protected override get collapsibleKind(): string {
		return 'terminal';
	}

	protected override get collapsibleInThinking(): boolean {
		return this._inThinking;
	}

	protected override shouldAnimateContent(): boolean {
		return true;
	}

	private _setCodeFormattedTitle(): void {
		if (!this._collapseButton) {
			return;
		}

		const labelElement = this._collapseButton.labelElement;
		labelElement.textContent = '';

		const suffixText = this._isSandboxWrapped
			? this._isRunningInBackground
				? localize('chat.terminal.sandbox.backgroundSuffix', " in sandbox (background)")
				: localize('chat.terminal.sandbox.suffix', " in sandbox")
			: this._isRunningInBackground
				? localize('chat.terminal.backgroundSuffix', " in background")
				: undefined;

		// Intention layout: the intention and the command share the row as two
		// flex cells that stay on one line and each ellipsis-truncate, splitting
		// the available width equally when the content overflows.
		this.domNode.classList.toggle('chat-terminal-has-intention', !!this._intention);
		if (this._intention) {
			const row = dom.$('span.chat-terminal-label-flex');
			const intentionElement = dom.$('span.chat-terminal-intention');
			intentionElement.textContent = this._intention;
			const commandElement = dom.$('span.chat-terminal-command');
			const codeElement = document.createElement('code');
			codeElement.textContent = this._commandText;
			commandElement.appendChild(codeElement);
			row.appendChild(intentionElement);
			row.appendChild(commandElement);
			if (suffixText) {
				const suffixElement = dom.$('span.chat-terminal-label-suffix');
				suffixElement.textContent = suffixText;
				row.appendChild(suffixElement);
			}
			labelElement.appendChild(row);
			return;
		}

		const prefixText = this._isSandboxWrapped
			? this._isSkipped
				? localize('chat.terminal.skippedInSandbox.prefix', "Skipped ")
				: this._isComplete
					? localize('chat.terminal.ranInSandbox.prefix', "Ran ")
					: localize('chat.terminal.runningInSandbox.prefix', "Running ")
			: this._isSkipped
				? localize('chat.terminal.skipped.prefix', "Skipped ")
				: this._isComplete
					? localize('chat.terminal.ran.prefix', "Ran ")
					: localize('chat.terminal.running.prefix', "Running ");
		labelElement.appendChild(document.createTextNode(prefixText));
		const codeElement = document.createElement('code');
		codeElement.textContent = this._commandText;
		labelElement.appendChild(codeElement);
		if (suffixText) {
			labelElement.appendChild(document.createTextNode(suffixText));
		}
	}

	private _updateShowLink(): void {
		this._showLinkElement?.remove();
		this._showLinkElement = undefined;
		this._showLinkDisposables.value = undefined;
		if (!this._isRunningInBackground || !this._onFocusTerminal || !this._collapseButton) {
			return;
		}
		const labelElement = this._collapseButton.labelElement;
		const store = new DisposableStore();
		this._showLinkDisposables.value = store;
		const container = dom.$('span.chat-terminal-show-link-container');
		container.appendChild(document.createTextNode(' \u2014 '));
		const showLink = dom.$('span.chat-terminal-show-link');
		showLink.textContent = localize('chat.terminal.showTerminal', "Show");
		showLink.role = 'button';
		showLink.tabIndex = 0;
		store.add(dom.addDisposableListener(showLink, dom.EventType.CLICK, (e) => {
			dom.EventHelper.stop(e, true);
			this._onFocusTerminal?.();
		}));
		store.add(dom.addDisposableListener(showLink, dom.EventType.KEY_DOWN, (e) => {
			const keyboardEvent = new StandardKeyboardEvent(e);
			if (keyboardEvent.equals(KeyCode.Enter) || keyboardEvent.equals(KeyCode.Space)) {
				dom.EventHelper.stop(e, true);
				this._onFocusTerminal?.();
			}
		}));
		container.appendChild(showLink);
		labelElement.appendChild(container);
		this._showLinkElement = container;
	}

	public markComplete(): void {
		if (this._isComplete) {
			return;
		}
		this._isComplete = true;
		this._isRunningInBackground = false;
		this.icon = Codicon.check;
		this._setCodeFormattedTitle();
		this._updateShowLink();
	}

	protected override initContent(): HTMLElement {
		const listWrapper = dom.$('.chat-used-context-list.chat-terminal-thinking-content');
		listWrapper.appendChild(this._terminalContentElement);
		return listWrapper;
	}

	public expand(): void {
		this.setExpanded(true);
	}

	public collapse(): void {
		this.setExpanded(false);
	}

	override hasSameContent(_other: IChatRendererContent, _followingContent: IChatRendererContent[], _element: ChatTreeItem): boolean {
		return false;
	}
}

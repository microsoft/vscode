/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { encodeBase64 } from '../../../../../../base/common/buffer.js';
import { IMarkdownString } from '../../../../../../base/common/htmlContent.js';
import { IObservable, ISettableObservable, observableValue } from '../../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { localize } from '../../../../../../nls.js';
import { ConfirmedReason, IChatAgentFeedbackReviewConfirmationData, IChatAutomationConfigurationData, IChatAutomationConfiguredData, IChatConnectorSuggestionData, IChatExtensionsContent, IChatGeneratedImageData, IChatModifiedFilesConfirmationData, IChatSearchToolInvocationData, IChatSessionTargetData, IChatSimpleToolInvocationData, IChatSubagentToolInvocationData, IChatTodoListContent, IChatToolInputInvocationData, IChatToolInvocation, IChatToolInvocationOtherClientData, IChatToolInvocationSerialized, ToolConfirmKind, type ToolDeniedReason, type IChatMcpAuthenticationRequiredServer, type IChatTerminalToolInvocationData } from '../../chatService/chatService.js';
import { IPreparedToolInvocation, isToolResultOutputDetails, IToolConfirmationMessages, IToolData, IToolProgressStep, IToolResult, ToolDataSource } from '../../tools/languageModelToolsService.js';
import { ChatToolInvocationSummary } from '../../tools/toolInvocationSummary.js';

export interface IStreamingToolCallOptions {
	toolCallId: string;
	toolId: string;
	toolData: IToolData;
	subagentInvocationId?: string;
	chatRequestId?: string;
}

export class ChatToolInvocation implements IChatToolInvocation {
	public readonly kind: 'toolInvocation' = 'toolInvocation';

	public invocationMessage: string | IMarkdownString;
	public originMessage: string | IMarkdownString | undefined;
	public pastTenseMessage: string | IMarkdownString | undefined;
	public confirmationMessages: IToolConfirmationMessages | undefined;
	private _confirmationGeneration = 0;
	private _authenticationGeneration = 0;
	public presentation: IPreparedToolInvocation['presentation'];
	public readonly toolId: string;
	public icon?: ThemeIcon;
	public source: ToolDataSource;
	public readonly subAgentInvocationId: string | undefined;
	public parameters: unknown;
	public generatedTitle?: string;
	public summary?: ChatToolInvocationSummary;
	public readonly chatRequestId?: string;
	public isAttachedToThinking: boolean = false;
	public otherClientToolCall?: IChatToolInvocationOtherClientData;
	public confirmationFeedback?: string;
	private _startedAt: number | undefined = Date.now();
	private _completedAt: number | undefined;

	public get startedAt(): number | undefined {
		return this._startedAt;
	}

	public get completedAt(): number | undefined {
		return this._completedAt;
	}

	private _toolSpecificData?: IChatTerminalToolInvocationData | IChatToolInputInvocationData | IChatExtensionsContent | IChatTodoListContent | IChatSubagentToolInvocationData | IChatSimpleToolInvocationData | IChatSearchToolInvocationData | IChatModifiedFilesConfirmationData | IChatAgentFeedbackReviewConfirmationData | IChatSessionTargetData | IChatGeneratedImageData | IChatAutomationConfigurationData | IChatAutomationConfiguredData | IChatConnectorSuggestionData;
	private readonly _toolSpecificDataKind = observableValue<string | undefined>(this, undefined);
	public readonly toolSpecificDataKind: IObservable<string | undefined> = this._toolSpecificDataKind;

	public get toolSpecificData() {
		return this._toolSpecificData;
	}

	public set toolSpecificData(value: typeof this._toolSpecificData) {
		this._toolSpecificData = value;
		this._toolSpecificDataKind.set(value?.kind, undefined);
	}

	private readonly _progress = observableValue<{ message?: string | IMarkdownString; progress: number | undefined }>(this, { progress: 0 });
	private readonly _state: ISettableObservable<IChatToolInvocation.State>;
	private _executionStartedAt: number | undefined;
	private _executionDurationMs: number | undefined;

	// Streaming-related observables
	private readonly _partialInput = observableValue<unknown>(this, undefined);
	private readonly _streamingMessage = observableValue<string | IMarkdownString | undefined>(this, undefined);

	public get state(): IObservable<IChatToolInvocation.State> {
		return this._state;
	}

	/**
	 * Create a tool invocation in streaming state.
	 * Use this when the tool call is beginning to stream partial input from the LM.
	 */
	public static createStreaming(options: IStreamingToolCallOptions): ChatToolInvocation {
		return new ChatToolInvocation(undefined, options.toolData, options.toolCallId, options.subagentInvocationId, undefined, { startInStreaming: true }, options.chatRequestId);
	}

	/**
	 * Create a tool invocation already in cancelled state.
	 * Use this when a hook denies tool execution before it even starts.
	 */
	public static createCancelled(options: IStreamingToolCallOptions, parameters: unknown, reason: ToolDeniedReason, reasonMessage?: string | IMarkdownString): ChatToolInvocation {
		return new ChatToolInvocation(undefined, options.toolData, options.toolCallId, options.subagentInvocationId, parameters, { startInCancelled: true, cancelReason: reason, cancelReasonMessage: reasonMessage }, options.chatRequestId);
	}

	constructor(
		preparedInvocation: IPreparedToolInvocation | undefined,
		toolData: IToolData,
		public readonly toolCallId: string,
		subAgentInvocationId: string | undefined,
		parameters: unknown,
		startOptions: { startInStreaming?: boolean; startInCancelled?: boolean; cancelReason?: ToolDeniedReason; cancelReasonMessage?: string | IMarkdownString } = {},
		chatRequestId?: string
	) {
		// For streaming invocations, use a default message until handleToolStream provides one
		let defaultMessage: string | IMarkdownString = '';
		if (startOptions.startInStreaming) {
			defaultMessage = toolData.displayName;
		} else if (startOptions.startInCancelled) {
			defaultMessage = startOptions.cancelReasonMessage ?? localize('toolDeniedMessage', "Tool \"{0}\" was denied", toolData.displayName);
		}
		this.invocationMessage = preparedInvocation?.invocationMessage ?? defaultMessage;
		this.pastTenseMessage = preparedInvocation?.pastTenseMessage;
		this.originMessage = preparedInvocation?.originMessage;
		this.confirmationMessages = preparedInvocation?.confirmationMessages;
		this.presentation = preparedInvocation?.presentation;
		this.toolSpecificData = preparedInvocation?.toolSpecificData;
		this.toolId = toolData.id;
		this.icon = preparedInvocation?.icon ?? (toolData.icon && ThemeIcon.isThemeIcon(toolData.icon) ? toolData.icon : undefined);
		this.source = toolData.source;
		this.subAgentInvocationId = subAgentInvocationId;
		this.parameters = parameters;
		this.chatRequestId = chatRequestId;

		if (startOptions.startInCancelled) {
			// Start directly in cancelled state (e.g., when a hook denies execution)
			this._completedAt = this.startedAt;
			this._state = observableValue(this, {
				type: IChatToolInvocation.StateKind.Cancelled,
				reason: startOptions.cancelReason?.type ?? ToolConfirmKind.Denied,
				...(startOptions.cancelReason?.source !== undefined ? { source: startOptions.cancelReason.source } : {}),
				reasonMessage: startOptions.cancelReasonMessage,
				parameters: this.parameters,
				confirmationMessages: this.confirmationMessages,
			});
		} else if (startOptions.startInStreaming) {
			// Start in streaming state
			this._state = observableValue(this, {
				type: IChatToolInvocation.StateKind.Streaming,
				partialInput: this._partialInput,
				streamingMessage: this._streamingMessage,
			});
		} else if (!this.confirmationMessages?.title) {
			this._executionStartedAt = Date.now();
			this._state = observableValue(this, {
				type: IChatToolInvocation.StateKind.Executing,
				confirmed: { type: ToolConfirmKind.ConfirmationNotNeeded, reason: this.confirmationMessages?.confirmationNotNeededReason },
				progress: this._progress,
				parameters: this.parameters,
				confirmationMessages: this.confirmationMessages,
			});
		} else {
			this._state = observableValue(this, {
				type: IChatToolInvocation.StateKind.WaitingForConfirmation,
				parameters: this.parameters,
				confirmationMessages: this.confirmationMessages,
				confirm: reason => this._confirm(reason),
			});
		}
	}

	/**
	 * Shared confirmation handler used by every `WaitingForConfirmation` state
	 * this invocation can enter (initial construction, transition out of
	 * streaming, and re-arming via {@link requestConfirmation}). Denials/skips
	 * cancel; anything else moves to executing.
	 */
	private _confirm(reason: ConfirmedReason): void {
		if (reason.type === ToolConfirmKind.Denied || reason.type === ToolConfirmKind.Skipped) {
			this._recordCompletion();
			this._state.set({
				type: IChatToolInvocation.StateKind.Cancelled,
				reason: reason.type,
				...(reason.source !== undefined ? { source: reason.source } : {}),
				parameters: this.parameters,
				confirmationMessages: this.confirmationMessages,
			}, undefined);
		} else {
			if (this._state.get().type === IChatToolInvocation.StateKind.WaitingForConfirmation) {
				this._confirmationGeneration++;
			}
			this._executionStartedAt ??= Date.now();
			this._state.set({
				type: IChatToolInvocation.StateKind.Executing,
				confirmed: reason,
				progress: this._progress,
				parameters: this.parameters,
				confirmationMessages: this.confirmationMessages,
			}, undefined);
		}
	}

	/**
	 * Update the partial input observable during streaming.
	 */
	public updatePartialInput(input: unknown): void {
		if (this._state.get().type !== IChatToolInvocation.StateKind.Streaming) {
			return; // Only update in streaming state
		}
		this._partialInput.set(input, undefined);
	}

	/**
	 * Update the streaming message (from handleToolStream).
	 */
	public updateStreamingMessage(message: string | IMarkdownString): void {
		const state = this._state.get();
		if (state.type !== IChatToolInvocation.StateKind.Streaming) {
			return; // Only update in streaming state
		}
		this._streamingMessage.set(message, undefined);
	}

	/**
	 * Notifies state observers that `toolSpecificData` has been mutated.
	 * Since `toolSpecificData` isn't observable, this re-sets the internal
	 * state to trigger autoruns that need to re-read tool metadata.
	 */
	public notifyToolSpecificDataChanged(): void {
		const current = this._state.get();
		this._state.set({ ...current }, undefined);
	}

	public updateIcon(icon: ThemeIcon): void {
		if (!this.icon || !ThemeIcon.isEqual(this.icon, icon)) {
			this.icon = icon;
			this.notifyToolSpecificDataChanged();
		}
	}

	public updateConfirmationMessages(confirmationMessages: IToolConfirmationMessages): void {
		const current = this._state.get();
		if (current.type !== IChatToolInvocation.StateKind.WaitingForConfirmation) {
			return;
		}
		this.confirmationMessages = confirmationMessages;
		this._state.set({ ...current, confirmationMessages }, undefined);
	}

	/**
	 * Cancel a streaming invocation directly (e.g., when preToolUse hook denies).
	 * Only works when in Streaming state.
	 * @returns true if the cancellation was applied, false if not in streaming state
	 */
	public cancelFromStreaming(reason: ToolDeniedReason, reasonMessage?: string | IMarkdownString): boolean {
		const currentState = this._state.get();
		if (currentState.type !== IChatToolInvocation.StateKind.Streaming) {
			return false; // Only cancel from streaming state
		}

		this.didCancelTool(reason, reasonMessage);
		return true;
	}

	/** Records provider cancellation without turning an executed tool into a failed completion. */
	public didCancelTool(reason: ToolDeniedReason, reasonMessage?: string | IMarkdownString, resultDetails?: IToolResult['toolResultDetails']): void {
		if (IChatToolInvocation.isComplete(this)) {
			return;
		}
		this._stopExecutionTimer();
		this._recordCompletion();
		this._state.set({
			type: IChatToolInvocation.StateKind.Cancelled,
			reason: reason.type,
			...(reason.source !== undefined ? { source: reason.source } : {}),
			reasonMessage: reasonMessage,
			parameters: this.parameters,
			confirmationMessages: this.confirmationMessages,
			...(resultDetails ? { resultDetails } : {}),
		}, undefined);
	}

	/**
	 * Transition from streaming state to prepared/executing state.
	 * Called when the full tool call is ready.
	 */
	public transitionFromStreaming(preparedInvocation: IPreparedToolInvocation | undefined, parameters: unknown, autoConfirmed: ConfirmedReason | undefined): void {
		const currentState = this._state.get();
		if (currentState.type !== IChatToolInvocation.StateKind.Streaming) {
			return; // Only transition from streaming state
		}

		// Preserve the last streaming message if no new invocation message is provided
		const lastStreamingMessage = this._streamingMessage.get();
		if (lastStreamingMessage && !preparedInvocation?.invocationMessage) {
			this.invocationMessage = lastStreamingMessage;
		}

		this._updatePreparedInvocation(preparedInvocation, parameters);

		// Transition to the appropriate state
		if (autoConfirmed) {
			this._confirm(autoConfirmed);
		} else if (!this.confirmationMessages?.title) {
			this._executionStartedAt ??= Date.now();
			this._state.set({
				type: IChatToolInvocation.StateKind.Executing,
				confirmed: { type: ToolConfirmKind.ConfirmationNotNeeded, reason: this.confirmationMessages?.confirmationNotNeededReason },
				progress: this._progress,
				parameters: this.parameters,
				confirmationMessages: this.confirmationMessages,
			}, undefined);
		} else {
			this._state.set({
				type: IChatToolInvocation.StateKind.WaitingForConfirmation,
				parameters: this.parameters,
				confirmationMessages: this.confirmationMessages,
				confirm: reason => this._confirm(reason),
			}, undefined);
		}
	}

	/**
	 * Applies locally prepared parameters and presentation without changing an
	 * invocation state already established by an external protocol.
	 */
	public updatePreparedInvocation(preparedInvocation: IPreparedToolInvocation | undefined, parameters: unknown): boolean {
		const currentState = this._state.get();
		if (currentState.type === IChatToolInvocation.StateKind.Streaming
			|| currentState.type === IChatToolInvocation.StateKind.Completed
			|| currentState.type === IChatToolInvocation.StateKind.Cancelled) {
			return false;
		}

		this._updatePreparedInvocation(preparedInvocation, parameters);
		this._state.set({
			...currentState,
			parameters: this.parameters,
			confirmationMessages: this.confirmationMessages,
		}, undefined);
		return true;
	}

	private _updatePreparedInvocation(preparedInvocation: IPreparedToolInvocation | undefined, parameters: unknown): void {
		this.parameters = parameters;
		if (!preparedInvocation) {
			return;
		}
		if (preparedInvocation.invocationMessage) {
			this.invocationMessage = preparedInvocation.invocationMessage;
		}
		this.originMessage = preparedInvocation.originMessage ?? this.originMessage;
		this.icon = preparedInvocation.icon ?? this.icon;
		this.source = preparedInvocation.source ?? this.source;
		this.pastTenseMessage = preparedInvocation.pastTenseMessage;
		this.confirmationMessages = preparedInvocation.confirmationMessages;
		this.presentation = preparedInvocation.presentation;
		this.toolSpecificData = preparedInvocation.toolSpecificData;
	}

	/** Moves an active invocation into confirmation while preserving the same tool card. */
	public requestConfirmation(preparedInvocation: IPreparedToolInvocation): void {
		const currentType = this._state.get().type;
		if (currentType === IChatToolInvocation.StateKind.Streaming) {
			this.transitionFromStreaming(preparedInvocation, this.parameters, undefined);
			return;
		}
		if (currentType === IChatToolInvocation.StateKind.Completed
			|| currentType === IChatToolInvocation.StateKind.Cancelled
			|| currentType === IChatToolInvocation.StateKind.WaitingForConfirmation) {
			return;
		}

		this._updatePreparedInvocation(preparedInvocation, this.parameters);

		if (!this.confirmationMessages?.title) {
			return; // nothing to confirm
		}

		this._stopExecutionTimer();
		this._state.set({
			type: IChatToolInvocation.StateKind.WaitingForConfirmation,
			confirmationGeneration: this.confirmationMessages.confirmationGeneration ?? this._confirmationGeneration,
			parameters: this.parameters,
			confirmationMessages: this.confirmationMessages,
			confirm: reason => this._confirm(reason),
		}, undefined);
	}

	private _stopExecutionTimer(): void {
		if (this._executionStartedAt !== undefined) {
			this._executionDurationMs = (this._executionDurationMs ?? 0) + Math.max(0, Date.now() - this._executionStartedAt);
			this._executionStartedAt = undefined;
		}
	}

	/**
	 * Forgets when the invocation appeared and finished, for invocations rebuilt from
	 * history or a reconnect snapshot whose real start was never observed.
	 */
	public forgetTiming(): void {
		this._startedAt = undefined;
		this._completedAt = undefined;
	}

	private _recordCompletion(): void {
		if (this._startedAt !== undefined) {
			this._completedAt ??= Date.now();
		}
	}

	private _setCompleted(result: IToolResult | undefined, postConfirmed?: ConfirmedReason | undefined) {
		this._recordCompletion();
		if (postConfirmed && (postConfirmed.type === ToolConfirmKind.Denied || postConfirmed.type === ToolConfirmKind.Skipped)) {
			this._state.set({
				type: IChatToolInvocation.StateKind.Cancelled,
				reason: postConfirmed.type,
				...(postConfirmed.source !== undefined ? { source: postConfirmed.source } : {}),
				parameters: this.parameters,
				confirmationMessages: this.confirmationMessages,
			}, undefined);
			return;
		}

		this._state.set({
			type: IChatToolInvocation.StateKind.Completed,
			confirmed: IChatToolInvocation.executionConfirmedOrDenied(this) || { type: ToolConfirmKind.ConfirmationNotNeeded },
			resultDetails: result?.toolResultDetails,
			resultError: result?.toolResultError,
			postConfirmed,
			contentForModel: result?.content || [],
			parameters: this.parameters,
			confirmationMessages: this.confirmationMessages,
		}, undefined);
	}

	public async didExecuteTool(result: IToolResult | undefined, final?: boolean, checkIfResultAutoApproved?: () => Promise<ConfirmedReason | undefined>): Promise<IChatToolInvocation.State> {
		const currentState = this._state.get();
		if (currentState.type === IChatToolInvocation.StateKind.Completed || currentState.type === IChatToolInvocation.StateKind.Cancelled) {
			return currentState;
		}

		this._stopExecutionTimer();
		if (result?.toolSpecificData) {
			this.toolSpecificData = result.toolSpecificData;
		}
		if (this.toolSpecificData?.kind === 'generatedImage' && this.toolSpecificData.durationMs === undefined && this._executionDurationMs !== undefined) {
			this.toolSpecificData = { ...this.toolSpecificData, durationMs: this._executionDurationMs };
		}
		if (result?.toolResultMessage) {
			this.pastTenseMessage = result.toolResultMessage;
		} else if (this._progress.get().message) {
			this.pastTenseMessage = this._progress.get().message;
		}

		if (this.confirmationMessages?.confirmResults && !result?.toolResultError && result?.confirmResults !== false && !final) {
			const autoApproved = await checkIfResultAutoApproved?.();
			if (autoApproved) {
				this._setCompleted(result, autoApproved);
			} else {
				this._state.set({
					type: IChatToolInvocation.StateKind.WaitingForPostApproval,
					confirmed: IChatToolInvocation.executionConfirmedOrDenied(this) || { type: ToolConfirmKind.ConfirmationNotNeeded },
					resultDetails: result?.toolResultDetails,
					contentForModel: result?.content || [],
					confirm: reason => this._setCompleted(result, reason),
					parameters: this.parameters,
					confirmationMessages: this.confirmationMessages,
				}, undefined);
			}
		} else {
			this._setCompleted(result);
		}

		return this._state.get();
	}

	public setAuthenticationRequired(server: IChatMcpAuthenticationRequiredServer, cancel: () => void = () => { }, generation?: number): void {
		const state = this._state.get();
		if (state.type !== IChatToolInvocation.StateKind.Executing && state.type !== IChatToolInvocation.StateKind.WaitingForAuthentication) {
			return;
		}
		this._stopExecutionTimer();
		this._state.set({
			type: IChatToolInvocation.StateKind.WaitingForAuthentication,
			confirmationGeneration: state.type === IChatToolInvocation.StateKind.WaitingForAuthentication ? state.confirmationGeneration : generation ?? ++this._authenticationGeneration,
			server,
			// Agent-host status can refresh while the same authentication request
			// remains pending. Keep the callback that identifies and cancels this
			// occurrence; replace it only after authentication resolves and the tool
			// enters a new WaitingForAuthentication state.
			cancel: state.type === IChatToolInvocation.StateKind.WaitingForAuthentication ? state.cancel : cancel,
			confirmed: state.confirmed,
			parameters: state.parameters,
			confirmationMessages: state.confirmationMessages,
		}, undefined);
	}

	public setAuthenticationResolved(): void {
		const state = this._state.get();
		if (state.type !== IChatToolInvocation.StateKind.WaitingForAuthentication) {
			return;
		}
		this._executionStartedAt = Date.now();
		this._state.set({
			type: IChatToolInvocation.StateKind.Executing,
			confirmed: state.confirmed,
			progress: this._progress,
			parameters: state.parameters,
			confirmationMessages: state.confirmationMessages,
		}, undefined);
	}

	public acceptProgress(step: IToolProgressStep) {
		const prev = this._progress.get();
		this._progress.set({
			progress: step.progress || prev.progress || 0,
			message: step.message,
		}, undefined);
	}

	public toJSON(): IChatToolInvocationSerialized {
		// persist the serialized call as 'skipped' if we were waiting for postapproval
		const waitingForPostApproval = this.state.get().type === IChatToolInvocation.StateKind.WaitingForPostApproval;
		const details = waitingForPostApproval ? undefined : IChatToolInvocation.resultDetails(this);
		const summary: ChatToolInvocationSummary | undefined = IChatToolInvocation.isComplete(this) ? this.summary : { kind: 'incomplete' };

		return {
			kind: 'toolInvocationSerialized',
			presentation: this.presentation,
			invocationMessage: this.invocationMessage,
			pastTenseMessage: this.pastTenseMessage,
			originMessage: this.originMessage,
			isConfirmed: waitingForPostApproval ? { type: ToolConfirmKind.Skipped } : IChatToolInvocation.executionConfirmedOrDenied(this),
			isComplete: true,
			source: this.source,
			...(this.icon ? { icon: this.icon } : {}),
			resultError: IChatToolInvocation.resultError(this),
			resultDetails: isToolResultOutputDetails(details)
				? { output: { type: 'data', mimeType: details.output.mimeType, base64Data: encodeBase64(details.output.value) } }
				: details,
			toolSpecificData: this.toolSpecificData?.kind === 'automationConfiguration' || this.toolSpecificData?.kind === 'connectorSuggestion' ? undefined : this.toolSpecificData,
			toolCallId: this.toolCallId,
			toolId: this.toolId,
			subAgentInvocationId: this.subAgentInvocationId,
			...(summary ? { summary } : {}),
			...(this._startedAt !== undefined ? { startedAt: this._startedAt } : {}),
			...(this._completedAt !== undefined ? { completedAt: this._completedAt } : {}),
			generatedTitle: this.generatedTitle,
		};
	}
}

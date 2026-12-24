/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

declare module 'vscode' {

	/**
	 * The location at which the chat is happening.
	 */
	export enum ChatLocation {
		/**
		 * The chat panel
		 */
		Panel = 1,
		/**
		 * Terminal inline chat
		 */
		Terminal = 2,
		/**
		 * Notebook inline chat
		 */
		Notebook = 3,
		/**
		 * Code editor inline chat
		 */
		Editor = 4,
	}

	export class ChatRequestEditorData {

		readonly editor: TextEditor;

		//TODO@API should be the editor
		document: TextDocument;
		selection: Selection;

		/** @deprecated */
		wholeRange: Range;

		constructor(editor: TextEditor, document: TextDocument, selection: Selection, wholeRange: Range);
	}

	export class ChatRequestNotebookData {
		//TODO@API should be the editor
		readonly cell: TextDocument;

		constructor(cell: TextDocument);
	}

	export interface ChatRequest {
		/**
		 * The id of the chat request. Used to identity an interaction with any of the chat surfaces.
		 */
		readonly id: string;
		/**
		 * The attempt number of the request. The first request has attempt number 0.
		 */
		readonly attempt: number;

		/**
		 * The session identifier for this chat request.
		 *
		 * @deprecated Use {@link chatSessionResource} instead.
		 */
		readonly sessionId: string;

		/**
		 * The resource URI for the chat session this request belongs to.
		 */
		readonly sessionResource: Uri;

		/**
		 * If automatic command detection is enabled.
		 */
		readonly enableCommandDetection: boolean;

		/**
		 * If the chat participant or command was automatically assigned.
		 */
		readonly isParticipantDetected: boolean;

		/**
		 * The location at which the chat is happening. This will always be one of the supported values
		 *
		 * @deprecated
		 */
		readonly location: ChatLocation;

		/**
		 * Information that is specific to the location at which chat is happening, e.g within a document, notebook,
		 * or terminal. Will be `undefined` for the chat panel.
		 */
		readonly location2: ChatRequestEditorData | ChatRequestNotebookData | undefined;

		/**
		 * Events for edited files in this session collected since the last request.
		 */
		readonly editedFileEvents?: ChatRequestEditedFileEvent[];

		/**
		 * Unique ID for the subagent invocation, used to group tool calls from the same subagent run together.
		 * Pass this to tool invocations when calling tools from within a subagent context.
		 */
		readonly subAgentInvocationId?: string;

		/**
		 * Display name of the subagent that is invoking this request.
		 */
		readonly subAgentName?: string;

		/**
		 * The request ID of the parent request that invoked this subagent.
		 */
		readonly parentRequestId?: string;

		/**
		 * The permission level for tool auto-approval in this request.
		 * - `'autoApprove'`: Auto-approve all tool calls and retry on errors.
		 * - `'autopilot'`: Everything autoApprove does plus continues until the task is done.
		 */
		readonly permissionLevel?: string;

		/**
		 * Whether any hooks are enabled for this request.
		 */
		readonly hasHooksEnabled: boolean;

		/**
		 * Whether this request was submitted through Agents Voice Mode.
		 */
		readonly isVoiceModeInput?: boolean;

		/**
		 * When true, this request was initiated by the system (e.g. a terminal
		 * command completion notification) rather than by the user typing a
		 * message. Extensions can use this to render the prompt differently
		 * and skip billing.
		 */
		readonly isSystemInitiated?: boolean;
	}

	/**
	 * A transient progress update intended for Voice Mode narration.
	 */
	export type ChatResponseVoiceProgressStage = 'investigating' | 'planning' | 'editing' | 'validating' | 'recovering';

	export class ChatResponseVoiceProgressPart {
		/**
		 * A stable identifier used to de-duplicate the progress update.
		 */
		readonly id: ChatResponseVoiceProgressStage;
		/**
		 * The concise text to narrate.
		 */
		readonly value: string;
		/**
		 * Creates a Voice Mode progress update.
		 * @param id A stable identifier used to de-duplicate the update.
		 * @param value The concise text to narrate.
		 */
		constructor(id: ChatResponseVoiceProgressStage, value: string);
	}

	export interface ExtendedChatResponseParts {
		ChatResponseVoiceProgressPart: ChatResponseVoiceProgressPart;
	}

	export interface ChatResponseStream {
		/**
		 * Reports transient progress for Voice Mode narration.
		 * @param id A stable identifier used to de-duplicate the update.
		 * @param value The concise text to narrate.
		 */
		voiceProgress(id: ChatResponseVoiceProgressStage, value: string): void;
	}

	export enum ChatRequestEditedFileEventKind {
		Keep = 1,
		Undo = 2,
		UserModification = 3,
	}

	export interface ChatRequestEditedFileEvent {
		readonly uri: Uri;
		readonly eventKind: ChatRequestEditedFileEventKind;
	}

	/**
	 * ChatRequestTurn + private additions. Note- at runtime this is the SAME as ChatRequestTurn and instanceof is safe.
	 */
	export class ChatRequestTurn2 {
		/**
		 * The id of the chat request. Used to identity an interaction with any of the chat surfaces.
		 */
		readonly id?: string;
		/**
		 * The prompt as entered by the user.
		 *
		 * Information about references used in this request is stored in {@link ChatRequestTurn.references}.
		 *
		 * *Note* that the {@link ChatParticipant.name name} of the participant and the {@link ChatCommand.name command}
		 * are not part of the prompt.
		 */
		readonly prompt: string;

		/**
		 * The id of the chat participant to which this request was directed.
		 */
		readonly participant: string;

		/**
		 * The name of the {@link ChatCommand command} that was selected for this request.
		 */
		readonly command?: string;

		/**
		 * The references that were used in this message.
		 */
		readonly references: ChatPromptReference[];

		/**
		 * The list of tools were attached to this request.
		 */
		readonly toolReferences: readonly ChatLanguageModelToolReference[];

		/**
		 * Events for edited files in this session collected between the previous request and this one.
		 */
		readonly editedFileEvents?: ChatRequestEditedFileEvent[];

		/**
		 * The identifier of the language model that was used for this request, if known.
		 */
		readonly modelId?: string;

		/**
		 * The mode instructions that were active for this request, if any.
		 */
		readonly modeInstructions2?: ChatRequestModeInstructions;

		/** Whether this request was initiated by the system rather than the user. */
		readonly isSystemInitiated?: boolean;

		/** When returned in session history, omit the request row but keep its response visible. */
		isRequestHidden?: boolean;

		/**
		 * @hidden
		 */
		constructor(prompt: string, command: string | undefined, references: ChatPromptReference[], participant: string, toolReferences: ChatLanguageModelToolReference[], editedFileEvents: ChatRequestEditedFileEvent[] | undefined, id: string | undefined, modelId: string | undefined, modeInstructions2: ChatRequestModeInstructions | undefined, isSystemInitiated?: boolean);
	}

	export class ChatResponseTurn2 {
		/**
		 * The id of the chat response. Used to identity an interaction with any of the chat surfaces.
		 */
		readonly id?: string;

		/**
		 * The content that was received from the chat participant. Only the stream parts that represent actual content (not metadata) are represented.
		 */
		readonly response: ReadonlyArray<ChatResponseMarkdownPart | ChatResponseFileTreePart | ChatResponseAnchorPart | ChatResponseCommandButtonPart | ExtendedChatResponsePart | ChatToolInvocationPart>;

		/**
		 * The result that was received from the chat participant.
		 */
		readonly result: ChatResult;

		/**
		 * The id of the chat participant that this response came from.
		 */
		readonly participant: string;

		/**
		 * The name of the command that this response came from.
		 */
		readonly command?: string;

		constructor(response: ReadonlyArray<ChatResponseMarkdownPart | ChatResponseFileTreePart | ChatResponseAnchorPart | ChatResponseCommandButtonPart | ExtendedChatResponsePart>, result: ChatResult, participant: string);
	}

	export interface ChatParticipant {
		supportIssueReporting?: boolean;
	}

	export enum ChatErrorLevel {
		Info = 0,
		Warning = 1,
		Error = 2,
	}

	export interface ChatErrorDetails {
		/**
		 * If set to true, the message content is completely hidden. Only ChatErrorDetails#message will be shown.
		 */
		responseIsRedacted?: boolean;

		isQuotaExceeded?: boolean;

		isRateLimited?: boolean;

		/**
		 * If true, the error is an expected operational condition (e.g. user-actionable
		 * configuration, network connectivity, missing dependency) and should not be
		 * logged as a `chatAgentError` telemetry event. The error is still surfaced to
		 * the user. Throwing an `Error` whose `name` is `'ChatExpectedError'` from a
		 * chat participant handler will set this flag automatically.
		 */
		isExpectedError?: boolean;

		level?: ChatErrorLevel;

		code?: string;
	}

	export namespace chat {
		export function createDynamicChatParticipant(id: string, dynamicProps: DynamicChatParticipantProps, handler: ChatExtendedRequestHandler): ChatParticipant;
	}

	/**
	 * These don't get set on the ChatParticipant after creation, like other props, because they are typically defined in package.json and we want them at the time of creation.
	 */
	export interface DynamicChatParticipantProps {
		name: string;
		publisherName: string;
		description?: string;
		fullName?: string;
	}

	export namespace lm {
		export function registerIgnoredFileProvider(provider: LanguageModelIgnoredFileProvider): Disposable;
	}

	export interface LanguageModelIgnoredFileProvider {
		provideFileIgnored(uri: Uri, token: CancellationToken): ProviderResult<boolean>;
	}

	export type PreToolUsePermissionDecision = 'allow' | 'deny' | 'ask';

	export interface LanguageModelToolInvocationOptions<T> {
		chatRequestId?: string;
		chatSessionResource?: Uri;
		chatInteractionId?: string;
		terminalCommand?: string;
		/** The canonical URI approved during preparation of a built-in external read. */
		resolvedReadPath?: Uri;
		/**
		 * The working directory URI for the session, if set.
		 * In the agents window, each session can have its own working directory
		 * that differs from the current workspace folders.
		 */
		workingDirectory?: Uri;
		/**
		 * Unique ID for the subagent invocation, used to group tool calls from the same subagent run together.
		 */
		subAgentInvocationId?: string;
		/**
		 * W3C trace context `traceparent` header value identifying the active distributed
		 * tracing span. When provided to a tool implementation backed by an MCP server, this
		 * value is forwarded as `_meta.traceparent` on the JSON-RPC `tools/call` request so
		 * downstream servers can correlate their spans (MCP SEP-414).
		 */
		traceparent?: string;
		/**
		 * Optional W3C trace context `tracestate` header value paired with `traceparent`.
		 */
		tracestate?: string;
		/**
		 * Pre-tool-use hook result, if the hook was already executed by the caller.
		 * When provided, the tools service will skip executing its own preToolUse hook
		 * and use this result for permission decisions and input modifications instead.
		 */
		preToolUseResult?: {
			permissionDecision?: PreToolUsePermissionDecision;
			permissionDecisionReason?: string;
			updatedInput?: object;
		};
	}

	export interface LanguageModelToolInvocationPrepareOptions<T> {
		/**
		 * The input that the tool is being invoked with.
		 */
		input: T;
		chatRequestId?: string;
		chatSessionResource?: Uri;
		chatInteractionId?: string;
		/**
		 * The working directory URI for the session, if set.
		 * In the agents window, each session can have its own working directory
		 * that differs from the current workspace folders.
		 */
		workingDirectory?: Uri;
		/**
		 * If set, tells the tool that it should include confirmation messages.
		 */
		forceConfirmationReason?: string;
	}

	export interface PreparedToolInvocation {
		pastTenseMessage?: string | MarkdownString;
		presentation?: 'hidden' | 'hiddenAfterComplete' | undefined;
		/** The requested URI (with its parent folder resolved) and the canonical URI checked by the built-in external read confirmation. */
		externalReadTarget?: { readonly requested: Uri; readonly resolved: Uri; readonly isDirectory: boolean };
	}

	export class ExtendedLanguageModelToolResult extends LanguageModelToolResult {
		toolResultMessage?: string | MarkdownString;
		toolResultDetails?: Array<Uri | Location>;
		toolMetadata?: unknown;
		/** Whether there was an error calling the tool. The tool may still have partially succeeded. */
		hasError?: boolean;
	}

	// #region Chat participant detection

	export interface ChatParticipantMetadata {
		participant: string;
		command?: string;
		disambiguation: { category: string; description: string; examples: string[] }[];
	}

	export interface ChatParticipantDetectionResult {
		participant: string;
		command?: string;
	}

	export interface ChatParticipantDetectionProvider {
		provideParticipantDetection(chatRequest: ChatRequest, context: ChatContext, options: { participants?: ChatParticipantMetadata[]; location: ChatLocation }, token: CancellationToken): ProviderResult<ChatParticipantDetectionResult>;
	}

	export namespace chat {
		export function registerChatParticipantDetectionProvider(participantDetectionProvider: ChatParticipantDetectionProvider): Disposable;

		export const onDidDisposeChatSession: Event<string>;
	}

	export namespace window {
		/**
		 * The resource URI of the currently active chat panel session,
		 * or `undefined` if there is no active chat panel session.
		 */
		export const activeChatPanelSessionResource: Uri | undefined;

		/**
		 * An event that fires when the active chat panel session resource changes.
		 */
		export const onDidChangeActiveChatPanelSessionResource: Event<Uri | undefined>;
	}

	// #endregion

	// #region ChatErrorDetailsWithConfirmation

	export interface ChatErrorDetails {
		confirmationButtons?: ChatErrorDetailsConfirmationButton[];
	}

	export interface ChatErrorDetailsConfirmationButton {
		data: any;
		label: string;
	}

	// #endregion

	// #region LanguageModelProxyProvider

	/**
	 * Duplicated so that this proposal and languageModelProxy can be independent.
	 */
	export interface LanguageModelProxy extends Disposable {
		readonly uri: Uri;
		readonly key: string;
	}

	export interface LanguageModelProxyProvider {
		provideModelProxy(forExtensionId: string, token: CancellationToken): ProviderResult<LanguageModelProxy>;
	}

	export namespace lm {
		export function registerLanguageModelProxyProvider(provider: LanguageModelProxyProvider): Disposable;
	}

	// #endregion

	// #region Steering

	export interface ChatContext {
		/**
		 * Set to `true` by the editor to request the language model gracefully
		 * stop after its next opportunity. When set, it's likely that the editor
		 * will immediately follow up with a new request in the same conversation.
		 */
		readonly yieldRequested: boolean;

		/**
		 * The resource URI identifying the chat session this context belongs to.
		 * Available when the context is provided for title generation, summarization,
		 * or other session-scoped operations. Extracted from the session's history entries.
		 */
		readonly sessionResource?: Uri;
	}

	// #endregion

	export interface LanguageModelToolInformation {
		/**
		 * The full reference name of this tool as used in agent definition files.
		 */
		readonly fullReferenceName?: string;
	}

	// #region Quota Sync

	/**
	 * A snapshot of quota usage for a single category (chat, completions, premium chat).
	 */
	export interface ChatQuotaSnapshot {
		readonly percentRemaining: number;
		readonly unlimited: boolean;
		readonly hasQuota?: boolean;
		readonly resetAt?: number;
		readonly usageBasedBilling?: boolean;
		readonly entitlement?: number;
		readonly quotaRemaining?: number;
	}

	/**
	 * A snapshot of rate limit usage for a category (session or weekly).
	 */
	export interface ChatRateLimitSnapshot {
		readonly percentRemaining: number;
		readonly unlimited: boolean;
		readonly resetDate?: string;
	}

	/**
	 * Quota snapshot data covering all categories.
	 * Accepted by {@link chat.updateQuotas} for extension-to-core sync.
	 */
	export interface ChatQuotaSnapshots {
		readonly resetDate?: string;
		readonly resetDateHasTime?: boolean;
		readonly usageBasedBilling?: boolean;
		readonly canUpgradePlan?: boolean;
		readonly chat?: ChatQuotaSnapshot;
		readonly completions?: ChatQuotaSnapshot;
		readonly premiumChat?: ChatQuotaSnapshot;
		readonly additionalUsageEnabled?: boolean;
		readonly additionalUsageCount?: number;
		readonly sessionRateLimit?: ChatRateLimitSnapshot;
		readonly weeklyRateLimit?: ChatRateLimitSnapshot;
	}

	export namespace chat {
		/**
		 * Push quota snapshot data from the extension to the core workbench.
		 */
		export function updateQuotas(quotas: ChatQuotaSnapshots): void;
	}

	// #endregion
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isMessageHiddenFromTranscript, isMessageRequestHiddenFromTranscript, readMessageSystemInitiatedLabel, readAgentMessageRoundTripMetadata } from '../../../../../../platform/agentHost/common/meta/agentMessageMeta.js';
import { readUsageInfoMeta, type UsageInfoMeta, type IAgentContextUsage, type IAgentChatUsage } from '../../../../../../platform/agentHost/common/meta/agentUsageMeta.js';
import { readAgentModelCallDiagnostics } from '../../../../../../platform/agentHost/common/meta/agentModelCallMeta.js';
import { decodeBase64 } from '../../../../../../base/common/buffer.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { escapeMarkdownLinkLabel, escapeMarkdownSyntaxTokens, IMarkdownString, MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { escapeIcons } from '../../../../../../base/common/iconLabels.js';
import { type Tokens } from '../../../../../../base/common/marked/marked.js';
import { rewriteMarkdownLinks as rewriteMarkdownSource } from '../../../../../../base/common/markdownLinks.js';
import { readSlashCommandResource } from '../../../../../../platform/agentHost/common/meta/agentSlashCommandOutputMeta.js';
import { Mimes } from '../../../../../../base/common/mime.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { posix, win32 } from '../../../../../../base/common/path.js';
import { URI } from '../../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { getTurnError, MessageKind, ToolCallCancellationReason, ToolCallContributorKind, ToolCallRiskAssessmentStatus, ToolCallStatus, ResponsePartKind, TurnState, getInlineToolInput, getToolFileEdits, getToolOutputText, getToolSubagentContent, hasReportedUsage, ChatInputAnswerState, ChatInputAnswerValueKind, ChatInputQuestionKind, ChatInputResponseKind, type ActiveTurn, type ChatInputAnswer, type ChatInputQuestion, type ChatInputRequest, type ICompletedToolCall, type InputRequestResponsePart, type Message, type TerminalCommandResult, type ToolCallPendingConfirmationState, type ToolCallState, type ToolResultSubagentContent, type Turn, FileEditKind, ToolResultContentType, type ToolResultContent, type UsageInfo, AHP_CHAT_SCHEME, type IModelRoutedInfo, type ITurnTokenTotal } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { readAgentPlanReview, type IAgentPlanReview } from '../../../../../../platform/agentHost/common/meta/agentPlanReview.js';
import { ChatInputRequestPurpose, readChatInputRequestPurpose } from '../../../../../../platform/agentHost/common/meta/agentChatInputRequestMeta.js';
import { getShellAuthenticationTitle, readShellAuthentication, type IShellAuthenticationPrompt } from '../../../../../../platform/agentHost/common/meta/agentShellAuthenticationMeta.js';
import { isComputerUseActivationAccepted, readComputerUseActivationCard, readComputerUseSetupCard } from '../../../../../../platform/agentHost/common/meta/computerUse.js';
import { getToolKind as getProtocolToolKind } from '../../../../../../platform/agentHost/common/state/sessionReducers.js';
import { copilotCliToolInputContract, readToolCallMeta, readToolCallPresentation, readToolCallResponseMarkdown, type IAgentToolOutputChunk, type IToolCallHookDenialMeta } from '../../../../../../platform/agentHost/common/meta/agentToolCallMeta.js';
import { readImageGenerationToolMetadata } from '../../../../../../platform/agentHost/common/meta/agentImageGenerationMeta.js';
import { readAttachmentDetail } from '../../../../../../platform/agentHost/common/meta/attachmentMeta.js';
import { getCompletionDescription, readCompletionAttachmentMeta, restoreLegacySkillAttachment } from '../../../../../../platform/agentHost/common/meta/agentCompletionAttachmentMeta.js';
import { COPILOT_HYDRA_FUSION_MODEL_ID } from '../../../../../../platform/agentHost/common/copilotCliConfig.js';
import { modelRouterNameFromModelId } from '../../../../../../platform/agentHost/common/modelRouter.js';
import { getChatErrorDetailsFromMeta, IChatErrorContext } from '../../../common/chatErrorMessages.js';
import { AICustomizationManagementCommands, AICustomizationManagementSection } from '../../../common/aiCustomizationWorkspaceService.js';
import { AGENT_HOST_SCHEME, createAgentHostResourceUriMapper, type IAgentHostResourceUriMapper, toAgentHostContentUri, toAgentHostUri } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { AgentHostElementAttachmentDisplayKind, getElementAttachmentCorrelationId } from '../../../../../../platform/agentHost/common/meta/agentElementAttachments.js';
import { AgentHostAutoReplyAnswer } from '../../../../../../platform/agentHost/common/agentHostSchema.js';
import { isPresentWorkTool, SessionServerToolName } from '../../../../../../platform/agentHost/common/serverToolNames.js';
import { mapWorkPresentationMediaPaths, toWorkPresentationMarkdown } from '../../../../../../platform/agentHost/common/workPresentation.js';
import { getAgentFeedbackAttachmentMetadata, isAgentFeedbackAnnotationsAttachment, isAgentFeedbackAttachment } from '../../../../../../platform/agentHost/common/meta/agentFeedbackAttachments.js';
import { getBrowserViewAttachmentMetadata, isBrowserViewAttachment } from '../../../../../../platform/agentHost/common/meta/browserViewAttachments.js';
import {
	getDebugSessionAttachmentMetadata,
	getDebugVariableAttachmentMetadata,
	isDebugPausedLocationNoteAttachment,
	isDebugSessionAttachment,
	isDebugSessionConsoleAttachment,
	isDebugVariableAttachment,
} from '../../../../../../platform/agentHost/common/meta/debugAttachments.js';
import {
	getTestResultAttachmentMetadata,
	isTestResultAttachment,
	isTestResultOutputAttachment,
} from '../../../../../../platform/agentHost/common/meta/testingAttachments.js';
import { readAgentMessageDelegationMeta } from '../../../../../../platform/agentHost/common/meta/agentMessageDelegationMeta.js';
import { isAgentMergeMessage } from '../../../../../../platform/agentHost/common/meta/agentMergeMessageMeta.js';
import { readArtifactIntegrationNotice, readArtifactIntegrationRequest } from '../../../../../../platform/agentHost/common/meta/agentHostArtifactIntegrationMeta.js';
import { getReasoningEffortLabel } from '../../../../../../platform/agentHost/common/reasoningEffort.js';
import { AgentHookOutcome, AgentSystemNotificationKind, AgentSystemNotificationSeverity, AgentSystemNotificationWorkspaceKind, readAgentSystemNotificationMeta, type IAgentSystemNotificationHookMeta } from '../../../../../../platform/agentHost/common/meta/agentSystemNotificationMeta.js';
import { isViewUnreviewedCommentsTool, isAddCommentTool } from '../../../../../../platform/agentHost/common/meta/agentFeedbackAnnotations.js';
import { AGENT_HOST_SESSION_LINK_SCHEME, buildOpenSessionLinkUri, isCreateChatTool, isCreateSessionTool, isSendMessageTool, parseOpenSessionLinkChatId, parseOpenSessionLinkUri } from '../../../../../../platform/agentHost/common/openSessionLink.js';
import { getAgentHostChatId } from '../../../../../../platform/agentHost/common/agentHostChatIdentity.js';
import { parsePartialToolInputForDisplay } from '../../../../../../platform/agentHost/common/partialToolInput.js';
import { AuthenticateTargetKind } from '../../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { MessageAttachmentKind, type FileEdit, type MessageAttachment, type ReasoningResponsePart, type ResponsePart, type StringOrMarkdown, type TextRange } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { normalizeFileEdit } from '../../../../../../platform/agentHost/common/fileEditDiff.js';
import { AgentSession } from '../../../../../../platform/agentHost/common/agentService.js';
import product from '../../../../../../platform/product/common/product.js';
import { ConfigureAutomationToolReferenceName } from '../../../common/automations/automationService.js';
import { OPEN_SESSION_COMPARISON_COMMAND_ID } from '../../../../../common/sessionComparisonConstants.js';
import { resolveCopilotCliHookType } from '../../../common/promptSyntax/hookCopilotCliCompat.js';
import { HOOK_METADATA } from '../../../common/promptSyntax/hookTypes.js';
import { EDIT_DECISION_MODEL_ROUTER_COMMAND_ID, TUNE_DECISION_MODEL_ROUTER_COMMAND_ID, type IModelRouterDecisionTarget } from '../../chatManagement/modelRoutersEditorInput.js';
import { formatCopilotCreditsLabel, getSubagentIsActive, ElicitationState, type ChatExternalEditKind, type IChatCommandButton, type ChatMcpAppData, type IChatAgentFeedbackReviewConfirmationData, type IChatAutomationConfiguredData, type IChatAutoModeResolutionPart, type IChatSystemNotificationPart, type IChatExternalEdit, type IChatGeneratedImageData, type IChatMarkdownContent, type IChatMcpAuthenticationRequiredServer, type IChatModifiedFilesConfirmationData, type IChatProgress, type IChatQuestion, type IChatQuestionAnswerValue, type IChatQuestionAnswers, type IChatSingleSelectAnswer, type IChatResponseErrorDetails, type IChatSearchToolInvocationData, type IChatSessionTargetData, type IChatSubagentToolInvocationData, type IChatTerminalToolInvocationData, type IChatThinkingPart, type IChatToolInputInvocationData, type IChatToolInvocationSerialized, type IChatUsage, type IChatUsagePromptTokenDetail, ToolConfirmKind, AgentFeedbackReviewCommandId } from '../../../common/chatService/chatService.js';
import { isTerminalCommandPrompt, type IChatSessionHistoryItem } from '../../../common/chatSessionsService.js';
import { type IQuotaSnapshot, type IRateLimitSnapshot } from '../../../../../services/chat/common/chatEntitlementService.js';
import { ChatToolInvocation } from '../../../common/model/chatProgressTypes/chatToolInvocation.js';
import { ChatPlanReviewData } from '../../../common/model/chatProgressTypes/chatPlanReviewData.js';
import { ChatQuestionCarouselData } from '../../../common/model/chatProgressTypes/chatQuestionCarouselData.js';
import { type ChatRequestSource, type IChatRequestVariableData, type IChatSessionCost } from '../../../common/model/chatModel.js';
import { ChatRequestOriginKind, type IChatRequestOrigin } from '../../../common/chatRequestOrigin.js';
import { AgentHostCompletionReferenceKind, restoreChatTranscriptContextVariableEntry, restorePasteVariableEntryFromAttachment, toAgentHostCompletionVariableEntry, type IAgentFeedbackVariableEntry, type IChatRequestVariableEntry, type IElementVariableEntry } from '../../../common/attachments/chatVariableEntries.js';
import { GITHUB_CONTEXT_ATTACHMENT_ID_PREFIX } from '../../../common/attachments/chatInlineAttachments.js';
import { type IToolConfirmationMessages, type IToolData, type IPreparedToolInvocation, type IToolResult, type IToolResultInputOutputDetails, ToolDataSource, ToolInvocationPresentation } from '../../../common/tools/languageModelToolsService.js';
import { ChatToolInvocationSummary, getToolInvocationSummaryFromInput } from '../../../common/tools/toolInvocationSummary.js';
import { MCP } from '../../../../mcp/common/modelContextProtocol.js';
import { basename, isEqual } from '../../../../../../base/common/resources.js';
import { escapeRegExpCharacters } from '../../../../../../base/common/strings.js';
import { hasKey, type Mutable } from '../../../../../../base/common/types.js';
import { localize } from '../../../../../../nls.js';
import { stripSystemNotificationWrapper } from '../../chatRequestText.js';
import { IRange, Range } from '../../../../../../editor/common/core/range.js';
import { PositionOffsetTransformer } from '../../../../../../editor/common/core/text/positionToOffset.js';
import { isSessionReferenceTrajectoryAttachment, restoreSessionReferenceVariableEntryFromAttachment } from './agentHostSessionReferenceAttachment.js';
import { restoreChatReferenceVariableEntryFromAttachment } from './agentHostChatReferenceAttachment.js';
import { AGENT_HOST_DISABLE_HOOK_WARNINGS_COMMAND_ID } from './agentHostHookWarnings.js';
import { AGENT_HOST_RETRY_MANAGED_PLUGINS_COMMAND_ID, type IAgentHostManagedPluginRetryTarget } from './agentHostManagedPluginRetry.js';
import { getComputerUseActivationCardText, getComputerUseSetupCardText } from './computerUseSetup.js';

export const BOOLEAN_TRUE_OPTION_ID = 'true';
export const BOOLEAN_FALSE_OPTION_ID = 'false';

function getToolKind(call: ToolCallState) {
	return getProtocolToolKind(call) ?? readToolCallPresentation(call).toolKind;
}

/** The model router decision of a turn: the chat that holds the router's decisions, and this decision's turn of that chat. */
export interface IModelRouterDecisionRef {
	readonly chat: string;
	readonly turnId?: string;
}

/** The model router decision of a turn, when the host published one. The turn's routing row opens it. */
export function readModelRouterDecision(responseParts: readonly ResponsePart[]): IModelRouterDecisionRef | undefined {
	for (const part of responseParts) {
		if (part.kind === ResponsePartKind.ToolCall && isModelRouterDecisionPart(part)) {
			const meta = readToolCallMeta(part.toolCall);
			return meta.subagentChatUri ? { chat: meta.subagentChatUri, turnId: meta['vscode.subagentChatTurnId'] } : undefined;
		}
	}
	return undefined;
}

/**
 * Whether a response part is the tool call that names a turn's model router decisions chat. The turn's
 * routing row opens that chat, so the part gets no row of its own and is not content of the response.
 */
export function isModelRouterDecisionPart(part: ResponsePart): boolean {
	return part.kind === ResponsePartKind.ToolCall && getToolKind(part.toolCall) === 'modelRouterDecision';
}

const agentHostAskUserToolNames = new Set(['ask_user', 'AskUserQuestion', 'request_user_input']);
const imageGenerationToolNames = new Set(['image_gen.imagegen', 'image_generation']);

function isAgentHostAskUserTool(toolName: string): boolean {
	return agentHostAskUserToolNames.has(toolName);
}

function shouldHideCompletedAgentHostAskUserTool(toolCall: ToolCallState): boolean {
	if (!isAgentHostAskUserTool(toolCall.toolName)) {
		return false;
	}
	if (toolCall.status === ToolCallStatus.Completed) {
		return toolCall.success;
	}
	return toolCall.status === ToolCallStatus.Cancelled && toolCall.reason === ToolCallCancellationReason.Skipped;
}

function isRenameChatTool(toolCall: ToolCallState): boolean {
	return toolCall.toolName === SessionServerToolName.RenameChat || toolCall.toolName.endsWith(`__${SessionServerToolName.RenameChat}`);
}

/** The server tools whose confirmation names everything they act on itself, so their raw input is not shown. */
const SERVER_TOOLS_HIDING_INPUT: readonly string[] = [SessionServerToolName.SetWorkspace, SessionServerToolName.IsolateSession, SessionServerToolName.CheckoutPullRequestSession];

function hidesToolInput(toolCall: ToolCallState): boolean {
	return SERVER_TOOLS_HIDING_INPUT.some(name => toolCall.toolName === name || toolCall.toolName.endsWith(`__${name}`));
}

function isAutomaticTitleRename(toolCall: ToolCallState): boolean {
	if (!isRenameChatTool(toolCall) || toolCall.status === ToolCallStatus.Streaming) {
		return false;
	}
	const toolInput = getInlineToolInput(toolCall.toolInput);
	if (!toolInput) {
		return false;
	}
	try {
		const args = JSON.parse(toolInput) as { automatic?: unknown };
		return args.automatic === true;
	} catch {
		return false;
	}
}

function shouldHideAutomaticTitleRename(toolCall: ToolCallState): boolean {
	return isAutomaticTitleRename(toolCall)
		&& toolCall.status !== ToolCallStatus.Cancelled
		&& (toolCall.status !== ToolCallStatus.Completed || toolCall.success);
}

/**
 * Response text that a completed tool call reports, shown in the response in place of the call. A subagent's
 * call keeps its row in the parent's response, which doesn't show the subagent's text.
 */
export function toolCallToResponseMarkdown(toolCall: ToolCallState, subAgentInvocationId: string | undefined, resourceUris: IAgentHostResourceUriMapper): IChatMarkdownContent | undefined {
	const markdown = subAgentInvocationId === undefined ? readToolCallResponseMarkdown(toolCall) ?? workPresentationToResponseMarkdown(toolCall, resourceUris) : undefined;
	return markdown ? { kind: 'markdownContent', content: new MarkdownString(markdown) } : undefined;
}

/**
 * A successful `present_work` call shows its presentation in place of the call, with its media mapped
 * from the host's files to this window's URIs. The renderer validates the presentation; surfaces that do
 * not render presentations show the block as JSON.
 */
function workPresentationToResponseMarkdown(toolCall: ToolCallState, resourceUris: IAgentHostResourceUriMapper): string | undefined {
	if (toolCall.status !== ToolCallStatus.Completed || !toolCall.success || !isPresentWorkTool(toolCall.toolName)) {
		return undefined;
	}
	const input = getInlineToolInput(toolCall.toolInput);
	// Response text is joined without a separator, so blank lines keep the fence a block of its own.
	return input ? `\n\n${toWorkPresentationMarkdown(mapWorkPresentationMediaPaths(input, resource => resourceUris.fromAgentHost(resource)))}\n\n` : undefined;
}

export interface IAgentHostToolInvocationOptions {
	readonly currentClientId: string;
	readonly cancelOtherClientToolCall: (toolCall: ToolCallState) => void;
}

/**
 * Constructs a terminal tool session ID from a terminal URI and backend session.
 * The ID is a JSON string containing both so consumers can parse out either.
 */
export function makeAhpTerminalToolSessionId(terminalUri: string, session: URI): string {
	return JSON.stringify({ terminal: terminalUri, session: session.toString() });
}

/**
 * Parses a terminal tool session ID back into its terminal and session URIs.
 */
export function parseAhpTerminalToolSessionId(id: string): { terminal: string; session: string } | undefined {
	try {
		const parsed = JSON.parse(id);
		if (typeof parsed?.terminal === 'string' && typeof parsed?.session === 'string') {
			return parsed;
		}
	} catch { /* not an AHP terminal session ID */ }
	return undefined;
}

function convertProtocolAnswer(answer: ChatInputAnswer): IChatQuestionAnswerValue | undefined {
	if (answer.state !== ChatInputAnswerState.Submitted) {
		return undefined;
	}
	switch (answer.value.kind) {
		case ChatInputAnswerValueKind.Text:
			return answer.value.value;
		case ChatInputAnswerValueKind.Number:
		case ChatInputAnswerValueKind.Boolean:
			return String(answer.value.value);
		case ChatInputAnswerValueKind.Selected:
			return {
				selectedValue: answer.value.value,
				freeformValue: answer.value.freeformValues?.[0],
			};
		case ChatInputAnswerValueKind.SelectedMany:
			return {
				selectedValues: answer.value.value,
				freeformValue: answer.value.freeformValues?.[0],
			};
	}
}

export function convertProtocolAnswers(raw: Record<string, ChatInputAnswer> | undefined): IChatQuestionAnswers | undefined {
	if (!raw) {
		return undefined;
	}
	const answers: IChatQuestionAnswers = {};
	for (const [questionId, answer] of Object.entries(raw)) {
		const converted = convertProtocolAnswer(answer);
		if (converted !== undefined) {
			answers[questionId] = converted;
		}
	}
	return Object.keys(answers).length > 0 ? answers : undefined;
}

export function containsAutomaticReplyAnswer(raw: Record<string, ChatInputAnswer> | undefined): boolean {
	return Object.values(raw ?? {}).some(answer =>
		answer.state === ChatInputAnswerState.Submitted
		&& answer.value.kind === ChatInputAnswerValueKind.Text
		&& answer.value.value === AgentHostAutoReplyAnswer
	);
}

function getInputQuestionText(question: ChatInputQuestion): { readonly title: string; readonly message: string } {
	if (question.title) {
		return { title: question.title, message: question.message };
	}
	const endOfLine = question.message.indexOf('\n');
	return endOfLine === -1
		? { title: question.message, message: '' }
		: { title: question.message.substring(0, endOfLine).trim(), message: question.message.substring(endOfLine + 1).trim() };
}

/** Wraps Agent Host link targets while preserving labels used for plain-text and accessible question text. */
function rewriteQuestionMarkdownLinks(markdown: string, connectionAuthority: string): string {
	return rewriteMarkdownSource(markdown, {
		rewriteLink: token => {
			const href = rewriteAgentHostLinkTarget(token.href, connectionAuthority);
			if (href === token.href) {
				return undefined;
			}
			const prefix = token.type === 'image' ? '![' : '[';
			return `${prefix}${escapeMarkdownLinkLabel(token.text ?? '')}](${href})`;
		},
	});
}

export function createInputRequestCarousel(inputReq: ChatInputRequest, connectionAuthority: string): ChatQuestionCarouselData {
	const isHandoff = readChatInputRequestPurpose(inputReq) === ChatInputRequestPurpose.Handoff;
	const questions: IChatQuestion[] = (inputReq.questions ?? []).map((question): IChatQuestion => {
		const questionText = getInputQuestionText(question);
		const title = rewriteQuestionMarkdownLinks(questionText.title, connectionAuthority);
		const detailedMessage = new MarkdownString(rewriteQuestionMarkdownLinks(questionText.message, connectionAuthority), { isTrusted: false });

		switch (question.kind) {
			case ChatInputQuestionKind.SingleSelect:
				return {
					id: question.id,
					type: 'singleSelect',
					title,
					detailedMessage,
					required: question.required,
					allowFreeformInput: question.allowFreeformInput ?? true,
					...(isHandoff ? { submitOnOptionSelection: false, showDetailedMessageInSummary: true } : {}),
					options: question.options.map(option => ({
						id: option.id,
						label: option.label,
						value: option.id,
						...(option.description ? { description: option.description } : {}),
					})),
				};
			case ChatInputQuestionKind.MultiSelect:
				return {
					id: question.id,
					type: 'multiSelect',
					title,
					detailedMessage,
					required: question.required,
					allowFreeformInput: question.allowFreeformInput ?? true,
					options: question.options.map(option => ({ id: option.id, label: option.label, value: option.id })),
				};
			case ChatInputQuestionKind.Boolean:
				return {
					id: question.id,
					type: 'singleSelect',
					title,
					detailedMessage,
					required: question.required,
					allowFreeformInput: false,
					defaultValue: question.defaultValue === undefined ? undefined : String(question.defaultValue),
					options: [
						{ id: BOOLEAN_TRUE_OPTION_ID, label: localize('chat.inputRequest.boolean.true', "True"), value: BOOLEAN_TRUE_OPTION_ID },
						{ id: BOOLEAN_FALSE_OPTION_ID, label: localize('chat.inputRequest.boolean.false', "False"), value: BOOLEAN_FALSE_OPTION_ID },
					],
				};
			case ChatInputQuestionKind.Text:
				return {
					id: question.id,
					type: 'text',
					title,
					detailedMessage,
					required: question.required,
					defaultValue: question.defaultValue,
				};
			default:
				return {
					id: question.id,
					type: 'text',
					title,
					detailedMessage,
					required: question.required,
				};
		}
	});

	if (questions.length === 0) {
		questions.push({
			id: 'answer',
			type: 'text',
			title: rewriteQuestionMarkdownLinks(inputReq.message ?? '', connectionAuthority),
			required: true,
		});
	}

	const message = inputReq.message;
	const firstQuestion = inputReq.questions?.[0];
	const carouselMessage = message
		&& firstQuestion
		&& message.trim() !== getInputQuestionText(firstQuestion).title.trim()
		&& message.trim() !== firstQuestion.message.trim()
		? rawMarkdownToString(message, connectionAuthority)
		: undefined;
	const carousel = new ChatQuestionCarouselData(
		questions,
		true,
		inputReq.id,
		undefined,
		undefined,
		carouselMessage,
	);
	carousel.answerPresentation = 'conversation';
	return carousel;
}

export const SHELL_AUTHENTICATION_QUESTION_ID = 'answer';
const SHELL_AUTHENTICATION_CONFIRM_YES = 'yes';
const SHELL_AUTHENTICATION_CONFIRM_NO = 'no';
const SHELL_AUTHENTICATION_CANCEL = 'cancel';

export function createShellAuthenticationCarousel(requestId: string, prompt: IShellAuthenticationPrompt, canAnswer = true): ChatQuestionCarouselData {
	const note = !canAnswer
		? { icon: Codicon.info, text: localize('agentHost.shellAuthentication.cannotAnswer', "This connection can't send your answer privately, so you can only cancel the prompt here.") }
		: { icon: Codicon.lock, text: localize('agentHost.shellAuthentication.disclosure', "Your answer goes only to {0} and isn't sent to the model.", prompt.program) };
	const base = {
		id: SHELL_AUTHENTICATION_QUESTION_ID,
		title: getShellAuthenticationTitle(prompt),
		context: prompt.command ? `${localize('agentHost.shellAuthentication.command', "Command:")}\n${prompt.command}` : undefined,
		description: prompt.prompt.trim() || undefined,
		note,
		required: true,
	};
	const question: IChatQuestion = !canAnswer
		? {
			...base,
			type: 'singleSelect',
			allowFreeformInput: false,
			options: [{ id: SHELL_AUTHENTICATION_CANCEL, label: localize('agentHost.shellAuthentication.cancelPrompt', "Cancel Prompt"), value: SHELL_AUTHENTICATION_CANCEL }],
		}
		: prompt.inputKind === 'confirm'
			? {
				...base,
				type: 'singleSelect',
				allowFreeformInput: false,
				options: [
					{ id: SHELL_AUTHENTICATION_CONFIRM_YES, label: localize('agentHost.shellAuthentication.yes', "Yes"), value: SHELL_AUTHENTICATION_CONFIRM_YES },
					{ id: SHELL_AUTHENTICATION_CONFIRM_NO, label: localize('agentHost.shellAuthentication.no', "No"), value: SHELL_AUTHENTICATION_CONFIRM_NO },
				],
			}
			: { ...base, type: 'text', password: prompt.inputKind === 'secret' };
	const carousel = new ChatQuestionCarouselData([question], true, requestId);
	carousel.answerPresentation = 'conversation';
	return carousel;
}

export function getShellAuthenticationAnswer(prompt: IShellAuthenticationPrompt, answers: IChatQuestionAnswers | undefined): string | undefined {
	const answer = answers?.[SHELL_AUTHENTICATION_QUESTION_ID];
	if (prompt.inputKind === 'confirm') {
		const selected = typeof answer === 'object' ? (answer as IChatSingleSelectAnswer).selectedValue : answer;
		return selected === SHELL_AUTHENTICATION_CONFIRM_YES ? 'yes' : undefined;
	}
	return typeof answer === 'string' ? answer : undefined;
}

export function createInputRequestPlanReview(inputReq: ChatInputRequest, planReview: IAgentPlanReview['review'], resourceUris: IAgentHostResourceUriMapper, connectionAuthority: string): ChatPlanReviewData {
	return new ChatPlanReviewData(
		planReview.title,
		rewriteQuestionMarkdownLinks(planReview.content, connectionAuthority),
		planReview.actions.map(action => ({
			id: action.id,
			label: action.label,
			...(action.description ? { description: action.description } : {}),
			...(action.default ? { default: true } : {}),
			...(action.permissionLevel ? { permissionLevel: action.permissionLevel } : {}),
		})),
		planReview.canProvideFeedback,
		planReview.planUri ? resourceUris.fromAgentHost(URI.parse(planReview.planUri)).toJSON() : undefined,
		inputReq.id,
	);
}

export function isEmptyFormInputRequest(inputReq: ChatInputRequest): boolean {
	return !inputReq.url
		&& readChatInputRequestPurpose(inputReq) === ChatInputRequestPurpose.Elicitation
		&& !inputReq.questions?.length;
}

export function getElicitationInputRequestPresentation(inputReq: ChatInputRequest, connectionAuthority: string): { title: string; message: MarkdownString; acceptButtonLabel: string; rejectButtonLabel: string } {
	const url = inputReq.url;
	if (!url) {
		return {
			title: localize('agentHost.elicit.form.title', "Confirmation Required"),
			message: rawMarkdownToString(inputReq.message ?? '', connectionAuthority),
			acceptButtonLabel: localize('agentHost.elicit.form.accept', "Accept"),
			rejectButtonLabel: localize('agentHost.elicit.form.decline', "Decline"),
		};
	}

	let authority = url;
	try {
		authority = URI.parse(url).authority || url;
	} catch {
		// Fall back to the raw URL string.
	}

	const message = new MarkdownString();
	if (inputReq.message) {
		message.appendText(inputReq.message);
		message.appendMarkdown('\n\n');
	}
	message.appendMarkdown(localize('agentHost.elicit.url.instruction', "Open this URL?"));
	message.appendCodeblock('', url);
	return {
		title: localize('agentHost.elicit.url.title', "Authorization Required"),
		message,
		acceptButtonLabel: localize('agentHost.elicit.url.open', "Open {0}", authority),
		rejectButtonLabel: localize('agentHost.elicit.url.cancel', "Cancel"),
	};
}

export function inputRequestResponsePartToProgress(part: InputRequestResponsePart, connectionAuthority: string, resourceUris: IAgentHostResourceUriMapper = createAgentHostResourceUriMapper(connectionAuthority)): IChatProgress {
	const inputReq = part.request;
	const planReview = readAgentPlanReview(inputReq);
	if (planReview) {
		const review = createInputRequestPlanReview(inputReq, planReview.review, resourceUris, connectionAuthority);
		review.data = part.response === undefined
			? undefined
			: planReview.fromInputCompletion(part.response, inputReq.answers);
		review.isUsed = true;
		return review;
	}

	if (inputReq.url || isEmptyFormInputRequest(inputReq)) {
		const presentation = getElicitationInputRequestPresentation(inputReq, connectionAuthority);
		return {
			kind: 'elicitationSerialized',
			title: presentation.title,
			message: presentation.message,
			subtitle: '',
			source: undefined,
			state: part.response === ChatInputResponseKind.Accept ? ElicitationState.Accepted : ElicitationState.Rejected,
			isHidden: false,
		};
	}

	const shellAuthentication = readShellAuthentication(inputReq);
	if (shellAuthentication) {
		// Chat state never holds the answer, so the record only says whether the prompt was answered.
		const carousel = createShellAuthenticationCarousel(inputReq.id, shellAuthentication);
		carousel.data = {};
		carousel.isUsed = true;
		carousel.answeredExternally = part.response === ChatInputResponseKind.Accept;
		return carousel;
	}

	if (readComputerUseSetupCard(inputReq)) {
		// A settled record of the setup; its steps are the host's business, not the transcript's.
		const { title, message } = getComputerUseSetupCardText();
		return {
			kind: 'elicitationSerialized',
			title,
			message: new MarkdownString(message),
			subtitle: '',
			source: undefined,
			state: part.response === ChatInputResponseKind.Accept ? ElicitationState.Accepted : ElicitationState.Rejected,
			isHidden: false,
		};
	}

	const computerUseActivation = readComputerUseActivationCard(inputReq);
	if (computerUseActivation) {
		const { title, message } = getComputerUseActivationCardText(computerUseActivation.reason);
		return {
			kind: 'elicitationSerialized',
			title,
			message: new MarkdownString(message),
			subtitle: '',
			source: undefined,
			state: isComputerUseActivationAccepted(part.response, inputReq.answers) ? ElicitationState.Accepted : ElicitationState.Rejected,
			isHidden: false,
		};
	}

	const carousel = createInputRequestCarousel(inputReq, connectionAuthority);
	const answers = part.response === ChatInputResponseKind.Accept
		? convertProtocolAnswers(inputReq.answers)
		: undefined;
	carousel.data = answers ?? {};
	carousel.isUsed = true;
	carousel.autoReply = containsAutomaticReplyAnswer(inputReq.answers);
	carousel.answeredExternally = part.response === ChatInputResponseKind.Accept && (carousel.autoReply || !answers);
	return carousel;
}

/**
 * Extracts the task description from `_meta.subagentDescription`, which is
 * populated from the tool's arguments at `tool_start` time by the event
 * mapper. This is the short task description (e.g., "Find related files"),
 * NOT the agent's own description.
 */
function getSubagentTaskDescription(tc: ToolCallState): string | undefined {
	const v = readToolCallMeta(tc).subagentDescription;
	return v && v.length > 0 ? v : undefined;
}

/**
 * Extracts the agent name from `_meta.subagentAgentName`.
 */
function getSubagentAgentName(tc: ToolCallState): string | undefined {
	const v = readToolCallMeta(tc).subagentAgentName;
	return v && v.length > 0 ? v : undefined;
}

/** Surfaces host progress and image-model attribution as the invocation's progress step. */
function applyToolCallProgress(invocation: ChatToolInvocation, tc: ToolCallState): void {
	if (tc.status !== ToolCallStatus.Running) {
		return;
	}
	const imageModel = readImageGenerationToolMetadata(tc)?.requestedModel;
	const progressMessage = imageModel
		? localize('imageGenerationModelProgress', "Generating image with {0}", imageModel.name ?? imageModel.id)
		: readToolCallMeta(tc).progressMessage;
	if (progressMessage !== undefined) {
		invocation.acceptProgress({ message: progressMessage });
	}
}

/**
 * The subagent chat resource a subagent-spawning tool call carries: the host-stamped `_meta.subagentChatUri`, then a discovery block.
 * It is never derived: restored turns carry neither, so the session handler reads the recorded chat from the session catalog
 * (or derives it for a positively identified older host).
 */
function getSubagentChatResource(tc: ToolCallState, subagentContent: ToolResultSubagentContent | undefined): string | undefined {
	return readToolCallMeta(tc).subagentChatUri ?? subagentContent?.resource;
}

/** Refreshes a phase tile from protocol state while keeping the child chat the observer attached. */
function updateFusionPhaseToolSpecificData(invocation: ChatToolInvocation, tc: ToolCallState, sessionResource: URI): void {
	const previous = invocation.toolSpecificData?.kind === 'subagent' ? invocation.toolSpecificData : undefined;
	const data = getSubagentToolSpecificData(tc, sessionResource);
	invocation.toolSpecificData = data && previous?.chatResource
		? { ...data, chatResource: previous.chatResource, isChatAvailable: previous.isChatAvailable }
		: data;
	invocation.notifyToolSpecificDataChanged();
}

function getSubagentToolSpecificData(tc: ToolCallState, sessionResource: URI): IChatSubagentToolInvocationData | undefined {
	const phase = readToolCallMeta(tc).fusionPhase;
	if (getToolKind(tc) === 'fusionPhase' && phase) {
		const phaseStatus = tc.status === ToolCallStatus.Cancelled ? 'cancelled' : phase.status;
		const isActive = getSubagentIsActive({ presentation: 'phase', phaseStatus });
		return {
			kind: 'subagent',
			presentation: 'phase',
			phaseStatus,
			activityDescription: isActive ? readToolCallMeta(tc).progressMessage : undefined,
			hasStarted: true,
			isActive,
			description: getSubagentTaskDescription(tc) ?? tc.displayName,
			modelId: phase.model,
			modelName: phase.model,
			startedAt: phase.startedAt,
			duration: phase.duration,
			result: tc.status === ToolCallStatus.Completed ? getToolOutputText(tc) : undefined,
			isChatAvailable: false,
		};
	}
	const subagentContent = (tc.status === ToolCallStatus.Running || tc.status === ToolCallStatus.Completed) ? getToolSubagentContent(tc) : undefined;
	if (!isSubagentTool(tc) && !subagentContent) {
		return undefined;
	}
	return {
		kind: 'subagent',
		hasStarted: false,
		description: getSubagentTaskDescription(tc),
		...(subagentContent?.title ? { agentDisplayName: subagentContent.title } : {}),
		agentName: subagentContent?.agentName ?? getSubagentAgentName(tc),
		chatResource: getSubagentChatResource(tc, subagentContent),
		isChatAvailable: false,
	};
}

/**
 * Returns MCP App render data for a tool call when it is an MCP call
 * with an `_meta.ui.resourceUri` and a known AHP `mcp://` `channel`.
 * Used by both live and serialized adapters to populate
 * `IChatToolInputInvocationData.mcpAppData` so the chat renderer mounts
 * a `ChatMcpAppSubPart` over the tool.
 *
 * Tool calls produced by an agent host always route through the AHP
 * `mcp://` side channel (and never through {@link IMcpService}), so
 * the returned data is always `kind: 'agentHost'`. The customization
 * id doubles as a stable per-session `serverId` for webview origin
 * scoping — two sessions exposing the same upstream MCP server therefore
 * get distinct webview origins (assuming distinct customization ids).
 */
function getMcpAppData(tc: ToolCallState, connectionAuthority: string): ChatMcpAppData | undefined {
	if (tc.contributor?.kind !== ToolCallContributorKind.MCP) {
		return undefined;
	}
	const ui = readToolCallMeta(tc).ui;
	if (!ui) {
		return undefined;
	}
	const resourceUri = ui.resourceUri;
	const channelValue = ui.channel;
	if (channelValue === undefined) {
		// A channel is required to mount the App; the model retries unavailable-server load failures on status changes.
		return undefined;
	}
	return {
		kind: 'agentHost',
		resourceUri,
		connectionAuthority,
		serverId: tc.contributor.customizationId,
		serverName: readToolCallMeta(tc).mcpServerName,
		channel: channelValue,
	};
}

function getToolRawInput(tc: ToolCallState): unknown {
	const toolInput = tc.status === ToolCallStatus.Streaming ? undefined : getInlineToolInput(tc.toolInput);
	try {
		return toolInput ? JSON.parse(toolInput) : {};
	} catch {
		return { input: toolInput };
	}
}

function getToolSummary(tc: ToolCallState, resourceUris: IAgentHostResourceUriMapper): ChatToolInvocationSummary {
	if (tc.status === ToolCallStatus.Cancelled) {
		return { kind: tc.reason === ToolCallCancellationReason.Skipped ? 'skipped' : 'denied' };
	}
	if (tc.status !== ToolCallStatus.Completed) {
		return { kind: 'incomplete' };
	}
	if (!tc.success) {
		return { kind: getToolCallHookDenial(tc) ? 'blockedByHook' : 'failed' };
	}
	const edits = getToolFileEdits(tc).map(normalizeFileEdit);
	if (edits.length > 0) {
		return edits.every(edit => edit !== undefined)
			? { kind: 'edit', resources: edits.map(edit => ({ uri: resourceUris.fromAgentHost(edit.resource) })) } : { kind: 'unknown' };
	}
	const meta = readToolCallMeta(tc);
	if (getTerminalContent(tc.content) || !tc.contributor && meta.toolKind === 'terminal') {
		const exitCode = getTerminalCommandResult(tc)?.exitCode;
		return { kind: exitCode !== undefined && exitCode !== 0 ? 'failed' : 'command' };
	}
	if (tc.contributor || meta['vscode.toolInputContract'] !== copilotCliToolInputContract) {
		return { kind: 'unknown' };
	}
	return getToolInvocationSummaryFromInput(tc.toolName, getToolRawInput(tc), uri => resourceUris.fromAgentHost(uri), meta['vscode.viewedResourceType']) ?? { kind: 'unknown' };
}

function buildMcpAppToolInputData(tc: ToolCallState, connectionAuthority: string, existingRawInput?: unknown): IChatToolInputInvocationData | undefined {
	const mcpAppData = getMcpAppData(tc, connectionAuthority);
	if (!mcpAppData) {
		return undefined;
	}
	return {
		kind: 'input',
		rawInput: existingRawInput ?? getToolRawInput(tc),
		mcpAppData,
	};
}

function isSameMcpAppData(a: ChatMcpAppData | undefined, b: ChatMcpAppData | undefined): boolean {
	if (a?.kind !== b?.kind || a?.resourceUri !== b?.resourceUri) {
		return false;
	}
	if (a?.kind === 'agentHost' && b?.kind === 'agentHost') {
		return a.serverId === b.serverId && a.serverName === b.serverName && a.channel === b.channel && a.connectionAuthority === b.connectionAuthority;
	}
	if (a?.kind === 'local' && b?.kind === 'local') {
		return a.serverDefinitionId === b.serverDefinitionId && a.collectionId === b.collectionId;
	}
	return a === b;
}

/**
 * Known tool names that spawn subagent sessions. Used as a client-side
 * fallback when the server hasn't set `_meta.toolKind` (e.g. sessions
 * restored by an older server version that didn't carry `_meta`).
 */
const SUBAGENT_TOOL_NAMES: ReadonlySet<string> = new Set(['task']);

export function isSubagentToolName(toolName: string): boolean {
	return SUBAGENT_TOOL_NAMES.has(toolName);
}

/**
 * @param managedPluginRetry The chat a managed plugin preparation failure can
 * be retried for. When omitted, for example for a host without the local
 * retry path, the failure is shown without a Retry link.
 * @param showHookFailures Whether hook failures are shown, from `chat.hooks.showWarnings`.
 */
export function systemNotificationToChatPart(content: StringOrMarkdown | undefined, connectionAuthority: string, _meta?: Record<string, unknown>, managedPluginRetry?: IAgentHostManagedPluginRetryTarget, showHookFailures = false): IChatProgress | undefined {
	const meta = readAgentSystemNotificationMeta({ _meta });
	if (meta.kind === AgentSystemNotificationKind.ResponseRoundEnded) {
		// The chat model already treats an empty thinking chunk as the end of a thinking section.
		return { kind: 'thinking', value: '' };
	}
	if (!content) {
		return undefined;
	}
	if (readSlashCommandResource({ _meta }) && typeof content !== 'string') {
		return {
			kind: 'markdownContent',
			content: new MarkdownString(rewriteMarkdownSource(content.markdown, {
				rewriteLink: token => token.type === 'link'
					? new MarkdownString().appendLink(rewriteAgentHostLinkTarget(token.href, connectionAuthority), token.text).value
					: undefined,
			})),
		};
	}
	const value = stringOrMarkdownToString(content, connectionAuthority);
	const markdown = typeof value === 'string'
		? new MarkdownString(stripSystemNotificationWrapper(value))
		: { ...value, value: stripSystemNotificationWrapper(value.value) };
	const artifactNotice = readArtifactIntegrationNotice({ _meta });
	if (artifactNotice) {
		const icon = artifactNotice.iconId ? ThemeIcon.fromString(`$(${artifactNotice.iconId})`) : undefined;
		return {
			kind: 'systemNotification', content: markdown, collapsible: true, renderInlineTiming: true,
			icon: artifactNotice.kind === 'disabled' ? Codicon.circleSlash : icon ?? Codicon.link,
		};
	}
	switch (meta.kind) {
		case AgentSystemNotificationKind.FusionProgress: {
			// The workflow selection only names the HydraFusion model for the response footer; it is not shown.
			if (meta.fusionStatus === 'selected') {
				return undefined;
			}
			return {
				kind: 'systemNotification',
				content: markdown,
				collapsible: true,
				icon: meta.fusionStatus === 'failed' ? Codicon.error
					: meta.fusionStatus === 'cancelled' ? Codicon.circleSlash
						: meta.fusionStatus === 'degraded' ? Codicon.warning : Codicon.check,
				// The notice of a failed routing names its fallback by the model's id, which the logo of its provider can lead.
				...(meta.fusionFallbackModel ? { model: { id: meta.fusionFallbackModel, name: meta.fusionFallbackModel } } : {}),
			};
		}
		case AgentSystemNotificationKind.ByokToolLimitExceeded:
			return { kind: 'warning', content: withConfigureToolsLink(markdown.value), keepVisibleWhenCollapsed: true };
		case AgentSystemNotificationKind.ManagedPluginPreparationFailure:
			return {
				kind: 'warning',
				content: managedPluginRetry
					? withCommandLink(markdown.value, AGENT_HOST_RETRY_MANAGED_PLUGINS_COMMAND_ID, [managedPluginRetry], localize('agentHost.managedPluginPreparationFailure.retry', "Retry"))
					: new MarkdownString(escapeHostText(markdown.value)),
				keepVisibleWhenCollapsed: true,
			};
		case AgentSystemNotificationKind.WorktreeCreationFailure:
			return meta.severity === AgentSystemNotificationSeverity.Warning
				? { kind: 'warning', content: markdown }
				: { kind: 'systemNotification', content: markdown };
		case AgentSystemNotificationKind.WorktreeGitLfsUnavailable:
			return { kind: 'warning', content: markdown, keepVisibleWhenCollapsed: true };
		case AgentSystemNotificationKind.WorkspaceTransition:
			if (!meta.workspaceName || !meta.workspaceKind) {
				return { kind: 'systemNotification', content: markdown };
			}
			return {
				kind: 'systemNotification',
				content: markdown,
				icon: meta.workspaceKind === AgentSystemNotificationWorkspaceKind.Worktree ? Codicon.worktreeCompact : Codicon.folderCompact,
				presentation: 'workspaceTransition',
				workspaceName: meta.workspaceName,
				accessibilityLabel: meta.workspaceKind === AgentSystemNotificationWorkspaceKind.Worktree
					? localize('agentHost.workspaceTransition.worktree', "Workspace changed. This session is now working in {0} using an isolated worktree.", meta.workspaceName)
					: localize('agentHost.workspaceTransition.folder', "Workspace changed. This session is now working directly in {0}.", meta.workspaceName),
			};
		case AgentSystemNotificationKind.ModelRouterSuggestion:
			return { kind: 'systemNotification', content: markdown, icon: Codicon.lightbulb, alwaysVisible: true };
		case AgentSystemNotificationKind.AutomaticAnswer:
			return { kind: 'systemNotification', content: markdown, icon: Codicon.sparkle, alwaysVisible: true };
		case AgentSystemNotificationKind.Hook:
			if (meta.hook?.outcome === AgentHookOutcome.Blocked) {
				// An error, since the prompt never reached the model, and shown even with hook warnings off: it is the only answer to the user's prompt.
				return { kind: 'warning', content: new MarkdownString(escapeHostText(markdown.value)), keepVisibleWhenCollapsed: true, isError: true };
			}
			if (meta.hook?.outcome !== AgentHookOutcome.Failed && meta.hook?.outcome !== AgentHookOutcome.Warned) {
				return { kind: 'warning', content: new MarkdownString(escapeHostText(markdown.value)), keepVisibleWhenCollapsed: true };
			}
			return showHookFailures ? {
				kind: 'warning',
				content: new MarkdownString(escapeHostText(meta.hook.outcome === AgentHookOutcome.Failed ? formatHookFailure(meta.hook, markdown.value) : formatHookWarning(meta.hook, markdown.value))),
				keepVisibleWhenCollapsed: true,
				mute: { commandId: AGENT_HOST_DISABLE_HOOK_WARNINGS_COMMAND_ID, tooltip: localize('agentHost.hookFailed.disable', "Disable Hook Warnings") },
			} : undefined;
		case AgentSystemNotificationKind.ModelRouterDecisionDetail:
			// Part of the decision's own content, so it stays out of the completed-steps disclosure.
			return { kind: 'systemNotification', content: markdown, icon: Codicon.listUnordered, collapsible: true, alwaysVisible: true };
		case AgentSystemNotificationKind.AutomaticApprovalReviewTimedOut:
			return { kind: 'systemNotification', content: markdown, icon: Codicon.clock, collapsible: true };
		case AgentSystemNotificationKind.AutomaticApprovalReviewAborted:
			return { kind: 'systemNotification', content: markdown, icon: Codicon.circleSlash, collapsible: true };
		case AgentSystemNotificationKind.AutomaticApprovalReviewInterrupted:
			return { kind: 'systemNotification', content: markdown, icon: Codicon.warning };
		// Agent Merge state changes use icons that describe the transition rather
		// than the default completed-step check.
		case AgentSystemNotificationKind.AgentMergeEnabled:
			return { kind: 'systemNotification', content: markdown, icon: Codicon.gitMerge, collapsible: true, renderInlineTiming: true };
		case AgentSystemNotificationKind.AgentMergeConfigurationChanged:
			return { kind: 'systemNotification', content: markdown, icon: Codicon.settingsGear, collapsible: true, renderInlineTiming: true };
		case AgentSystemNotificationKind.AgentMergeDisabled:
			return { kind: 'systemNotification', content: markdown, icon: Codicon.circleSlash, renderInlineTiming: true };
		case AgentSystemNotificationKind.AgentMergePullRequestMerged:
			return { kind: 'systemNotification', content: markdown, icon: Codicon.gitMerge, renderInlineTiming: true };
		case AgentSystemNotificationKind.AgentMergeBlocked:
			return { kind: 'systemNotification', content: markdown, icon: Codicon.warning, renderInlineTiming: true };
		default:
			return { kind: 'systemNotification', content: markdown };
	}
}

/**
 * The buttons under a routing decision, from the marker on its details. Tune with AI opens a new chat with the
 * model router skill about the decision, and Edit Manually opens the router to change by hand. They are named as
 * other such pairs are: Generate with AI for a customization, and Create Manually for an automation. A decision
 * the model gave no answer for says nothing about the router, so it has Edit Manually alone. A click finds the
 * router among the models as they are then, and says so when it is gone. A chat drawn without its models has no
 * buttons.
 */
export function modelRouterDecisionToCommands(_meta: Record<string, unknown> | undefined, text: string, lookup: TurnModelLookup | undefined): IChatCommandButton | undefined {
	const decision = _meta && readAgentSystemNotificationMeta({ _meta }).modelRouterDecision;
	const model = decision && lookup?.toLanguageModelId(decision.router);
	if (!decision || !model) {
		return undefined;
	}
	const target: IModelRouterDecisionTarget = { model, action: decision.action, reason: decision.reason, route: decision.route, ...(decision.matches ? { matches: decision.matches } : {}), text };
	const edit = {
		id: EDIT_DECISION_MODEL_ROUTER_COMMAND_ID,
		title: `$(edit) ${localize('agentHost.modelRouterDecision.edit', "Edit Manually")}`,
		// A button is named by its tooltip, which so starts with what the button says.
		tooltip: localize('agentHost.modelRouterDecision.edit.tooltip', "Edit Manually: open this router to change it yourself"),
		arguments: [target],
	};
	if (decision.reason === 'noAnswer') {
		return { kind: 'command', secondary: true, command: edit };
	}
	return {
		kind: 'command',
		secondary: true,
		command: {
			id: TUNE_DECISION_MODEL_ROUTER_COMMAND_ID,
			title: `$(sparkle) ${localize('agentHost.modelRouterDecision.tune', "Tune with AI")}`,
			tooltip: localize('agentHost.modelRouterDecision.tune.tooltip', "Tune with AI: open a new chat with the model router skill about this decision. Nothing is sent until you send it."),
			arguments: [target],
		},
		additionalCommands: [edit],
	};
}

/**
 * A routing decision's turn as one card, when its marker says the decision as a card. The card takes the place
 * of the turn's parts, which say the same as text for a client that does not draw it. That text stays the
 * card's content, which is what is copied and what the accessible view reads.
 */
export function modelRouterDecisionToCard(turn: Turn, connectionAuthority: string, lookup: TurnModelLookup | undefined): IChatSystemNotificationPart | undefined {
	const marker = turn.responseParts.findLast(part => part.kind === ResponsePartKind.SystemNotification && !!readAgentSystemNotificationMeta(part).modelRouterDecision?.card);
	const decision = marker?.kind === ResponsePartKind.SystemNotification ? readAgentSystemNotificationMeta(marker).modelRouterDecision : undefined;
	if (marker?.kind !== ResponsePartKind.SystemNotification || !decision?.card) {
		return undefined;
	}
	const { card } = decision;
	const textOf = (part: ResponsePart): string | undefined => {
		if (part.kind === ResponsePartKind.Markdown) {
			return part.content;
		}
		const converted = part.kind === ResponsePartKind.SystemNotification ? systemNotificationToChatPart(part.content, connectionAuthority, part._meta) : undefined;
		return converted?.kind === 'systemNotification' ? converted.content.value : undefined;
	};
	// The marker's own text is a title, and under it the rest of the decision.
	const rest = textOf(marker)?.trim() ?? '';
	const titleEnd = rest.indexOf('\n');
	const details = titleEnd === -1 ? '' : rest.slice(titleEnd).trim();
	const buttons = modelRouterDecisionToCommands(marker._meta, turn.message.text, lookup);
	const commands = buttons ? [buttons.command, ...(buttons.additionalCommands ?? [])] : [];
	const primaryCommand = commands.find(command => command.id === TUNE_DECISION_MODEL_ROUTER_COMMAND_ID);
	return {
		kind: 'systemNotification',
		content: new MarkdownString(turn.responseParts.map(textOf).filter(text => !!text).join('\n\n')),
		presentation: 'modelRouterDecision',
		alwaysVisible: true,
		modelRouterDecision: {
			title: card.title,
			...(card.effort ? { effort: getReasoningEffortLabel(card.effort) } : {}),
			reason: rawMarkdownToString(card.reason, connectionAuthority),
			routes: card.routes,
			usedRoute: decision.route,
			...(card.previousRoute ? { previousRoute: card.previousRoute } : {}),
			matchDecided: card.matchDecided,
			...(card.request ? { request: card.request } : {}),
			...(details ? { details: new MarkdownString(details), detailsTitle: titleEnd === -1 ? rest : rest.slice(0, titleEnd).trim() } : {}),
			...(primaryCommand ? { primaryCommand } : {}),
			commands: commands.filter(command => command !== primaryCommand),
		},
	};
}

/** Names the hook with its Local harness label, since Copilot names hook events as in its hook files (`sessionStart`). */
function formatHookFailure(hook: IAgentSystemNotificationHookMeta, hostText: string): string {
	const label = hook.type && getCopilotHookLabel(hook.type);
	return label && hook.source && hook.message
		? localize('agentHost.hookFailed', "The {0} hook from {1} failed: {2}", label, hook.source, hook.message)
		: hostText;
}

function formatHookWarning(hook: IAgentSystemNotificationHookMeta, hostText: string): string {
	// The Local label when there is one, else the provider's event name.
	const event = hook.type && (getCopilotHookLabel(hook.type) ?? hook.type);
	return event && hook.message
		? localize('agentHost.hookWarning', "Warning from the {0} hook: {1}", event, hook.message)
		: hostText;
}

/** The Local harness label of a Copilot hook event name (`preToolUse` is "Pre-Tool Use"), if it has one. */
function getCopilotHookLabel(copilotHookType: string): string | undefined {
	const hookType = resolveCopilotCliHookType(copilotHookType);
	// Host-provided names such as `constructor` resolve to inherited properties, not hook types.
	return hookType && Object.hasOwn(HOOK_METADATA, hookType) ? HOOK_METADATA[hookType].label : undefined;
}

/** Appends a link that opens the Tools section of the Chat Customizations editor. */
function withConfigureToolsLink(hostText: string): MarkdownString {
	return withCommandLink(hostText, AICustomizationManagementCommands.OpenEditor, [AICustomizationManagementSection.Tools], localize('agentHost.byokToolLimitExceeded.configureTools', "Configure Tools"));
}

/**
 * Appends a link that runs one trusted command. The host's text is HTML-encoded
 * and then markdown-escaped, so autolinks, HTML and markdown links in it render
 * as plain text and only this link can run the command.
 */
function withCommandLink(hostText: string, commandId: string, args: readonly unknown[], label: string): MarkdownString {
	// Parentheses in the arguments would end the markdown link destination.
	const commandArgs = encodeURIComponent(JSON.stringify(args)).replace(/\(/g, '%28').replace(/\)/g, '%29');
	const link = `command:${commandId}?${commandArgs}`;
	return new MarkdownString(`${escapeHostText(hostText)} [${escapeMarkdownLinkLabel(label)}](${link})`, {
		isTrusted: { enabledCommands: [commandId] },
	});
}

/**
 * HTML-encodes and then markdown-escapes host text, so autolinks, HTML and
 * markdown links in it render as plain text. It also escapes the characters
 * that would turn bare URLs, `www.` addresses and email addresses into GFM
 * autolinks.
 */
function escapeHostText(hostText: string): string {
	return escapeMarkdownSyntaxTokens(hostText.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'))
		.replace(/:(?=\/\/)|(?<=www)\.|@/gi, '\\$&');
}

/** Keep live phase activity visible after its own milestones, but not after answer/tool content. */
export function getAgentHostActivityProgressId(parts: readonly ResponsePart[]): string | undefined {
	let shownMilestones = 0;
	for (const part of parts) {
		if (isModelRouterDecisionPart(part)) {
			continue;
		}
		if (part.kind !== ResponsePartKind.SystemNotification) {
			return undefined;
		}
		const meta = readAgentSystemNotificationMeta(part);
		if (meta.kind !== AgentSystemNotificationKind.FusionProgress) {
			return undefined;
		}
		// A workflow selection is not shown, so it cannot hide the row before it.
		if (meta.fusionStatus !== 'selected') {
			shownMilestones++;
		}
	}
	// Each shown milestone needs a new activity row, rather than updating an earlier row now hidden by that milestone.
	return shownMilestones ? `agentHost.chatActivity:fusion:${shownMilestones}` : 'agentHost.chatActivity';
}

/**
 * Returns true if this tool call spawns a subagent session, either because
 * the server reported `_meta.toolKind === 'subagent'` or because the tool
 * name is in the known fallback set (older snapshots without `_meta`).
 */
export function isSubagentTool(tc: ToolCallState): boolean {
	return getToolKind(tc) === 'subagent' || isSubagentToolName(tc.toolName);
}

/** Returns whether the tool call can own a child chat: a subagent launch, a Fusion phase, or a call carrying discovery content. */
export function canOwnSubagentChat(tc: ToolCallState): boolean {
	return isSubagentTool(tc) || getToolKind(tc) === 'fusionPhase'
		|| ((tc.status === ToolCallStatus.Running || tc.status === ToolCallStatus.Completed) && getToolSubagentContent(tc) !== undefined);
}

/** Returns whether the tool call can have a child chat worth observing. */
export function shouldObserveSubagentChat(tc: ToolCallState, hasCatalogChild = false): boolean {
	if (hasCatalogChild) {
		return true;
	}
	const hasSubagentContent = (tc.status === ToolCallStatus.Running || tc.status === ToolCallStatus.Completed)
		&& getToolSubagentContent(tc) !== undefined;
	if (tc.status === ToolCallStatus.Running) {
		return isSubagentTool(tc) || hasSubagentContent;
	}
	return tc.status === ToolCallStatus.Completed
		&& (hasSubagentContent || (tc.success && isSubagentTool(tc)));
}

/**
 * Finds a terminal content block in a tool call's content array.
 * Returns the terminal URI if found.
 */
function getTerminalContentUri(content: ToolResultContent[] | undefined): string | undefined {
	return getTerminalContent(content)?.resource;
}

export function getTerminalContent(content: ToolResultContent[] | undefined): Extract<ToolResultContent, { type: ToolResultContentType.Terminal }> | undefined {
	return content?.find(isToolResultTerminalContent);
}

/**
 * Resolves selected and actual model identifiers independently, along with response display details.
 */
export interface TurnModelLookup {
	/** Returns the lookup for a turn that selected the given raw AHP model id, so each turn is read against its own selection. */
	forTurn?(selectedRawModelId: string | undefined): TurnModelLookup;
	/** Returns the chat-layer namespaced model id for a raw AHP model id. */
	toLanguageModelId(rawModelId: string | undefined): string | undefined;
	/** Resolves the actual model's registered id when available, without falling back to the selected model. */
	toActualModelId(rawModelId: string | undefined): string | undefined;
	/** Returns the registered display name for a raw AHP model id. */
	toModelDisplayName?(rawModelId: string): string | undefined;
	/** Resolves response details, optionally naming an orchestration model without rewriting billed usage. */
	toResponseDetails(rawModelId: string | undefined, usage: UsageInfo | undefined, responseModelId?: string): string | undefined;
	/** Whether a raw AHP model id names this provider's fusion routing model. */
	isFusionModel?(rawModelId: string | undefined): boolean;
	/**
	 * Returns the Auto model routing part carried by this usage report, if any. A report with nothing
	 * new to show returns none, unless `settlesPendingRow` says a row that is still routing is waiting on it,
	 * or `decision` gives the row a chat to open.
	 * `previousRouted` is the chat's routing before this turn, which says whether a turn that kept its route changed anything.
	 */
	toAutoModeResolution?(usage: UsageInfo | undefined, settlesPendingRow?: boolean, previousRouted?: IModelRoutedInfo, decision?: IModelRouterDecisionRef): IChatAutoModeResolutionPart | undefined;
	/**
	 * Returns the identity and display name of the model a turn bills to, reading Auto's pick
	 * when it routed and folding back to "Auto" while explainability is hidden.
	 */
	toBilledModelInfo?(usage: UsageInfo | undefined): ITurnModelInfo | undefined;
}

export interface ITurnModelInfo {
	readonly modelId: string;
	readonly modelName: string;
	readonly modelConfiguration?: Record<string, unknown>;
	readonly runtimeModelConfiguration?: IChatSubagentToolInvocationData['runtimeModelConfiguration'];
}

/** Minimal model metadata needed to render a turn's response footer (kept small for unit testing). */
export interface ITurnResponseModel {
	readonly name: string;
	readonly pricing?: string;
}

/** Fusion is the response-level model; constituent models remain in phase pills and usage. */
export function turnToResponseDetails(turn: Turn | ActiveTurn | undefined, lookup?: TurnModelLookup): string | undefined {
	const isFusionModel = (modelId: string | undefined) => lookup?.isFusionModel?.(modelId) ?? false;
	const selectedModelId = turn?.message.model?.id;
	let isFusion = isFusionModel(selectedModelId);
	// Turns selected as Auto, or restored without a model, learn which fusion model ran from its progress.
	let reportedModelId: string | undefined;
	for (const part of turn?.responseParts ?? []) {
		if (part.kind === ResponsePartKind.ToolCall && getToolKind(part.toolCall) === 'fusionPhase') {
			isFusion = true;
		} else if (part.kind === ResponsePartKind.SystemNotification) {
			const meta = readAgentSystemNotificationMeta(part);
			if (meta.kind === AgentSystemNotificationKind.FusionProgress) {
				isFusion = true;
				reportedModelId ??= isFusionModel(meta.fusionModel) ? meta.fusionModel : undefined;
			}
		}
	}
	const fusionModelId = reportedModelId ?? (isFusionModel(selectedModelId) ? selectedModelId : COPILOT_HYDRA_FUSION_MODEL_ID);
	const turnLookup = lookup?.forTurn?.(selectedModelId) ?? lookup;
	return turnLookup?.toResponseDetails(turn?.usage?.model, turn?.usage, isFusion ? fusionModelId : undefined);
}

/**
 * Result metadata for a finished turn. Records the model Auto routed the turn to as
 * `resolvedModel`, the key the Copilot extension sets for local requests, so readers
 * of a response's result (such as the model feedback survey) work for both. Read from
 * the routing decision rather than the rendered routing row, which an experiment can hide.
 */
export function turnToResultMetadata(turn: Turn | undefined): { readonly resolvedModel: string } | undefined {
	const resolvedModel = readUsageInfoMeta(turn?.usage).autoModeResolved?.chosenModel;
	return resolvedModel ? { resolvedModel } : undefined;
}

/**
 * Formats a turn's response footer: the model display name plus usage metadata (credits or pricing).
 * `model` is the resolved model; `billedModelId` is the turn's `usage.model` when it didn't resolve to a
 * registered model (e.g. an "Auto" pick billed as `raptor-mini`), shown inline as `Auto (raptor-mini)`.
 * Returns `undefined` when the model is unknown.
 */
export function formatTurnResponseDetails(
	model: ITurnResponseModel | undefined,
	billedModelId: string | undefined,
	usage: UsageInfo | undefined,
): string | undefined {
	if (!model) {
		return undefined;
	}
	const displayName = formatTurnModelName(model, billedModelId);
	const credits = usageInfoToChatUsage(usage)?.copilotCredits;
	if (credits !== undefined) {
		return [displayName, formatCopilotCreditsLabel(credits)].join(' • ');
	}
	return [displayName, model.pricing].filter(Boolean).join(' · ');
}

/** The routing of the last turn before `turnId` that a model router routed. */
export function previousModelRouted(turns: readonly Turn[], turnId: string): IModelRoutedInfo | undefined {
	const index = turns.findIndex(turn => turn.id === turnId);
	for (let i = (index < 0 ? turns.length : index) - 1; i >= 0; i--) {
		const routed = readUsageInfoMeta(turns[i].usage).modelRouted;
		if (routed) {
			return routed;
		}
	}
	return undefined;
}

/**
 * Whether a model router has already picked for this chat. A later turn that selects it reports
 * only a move to another route, so there is no row to show while it decides. As on the host, a
 * model picked by hand or another router selected since then means it routes afresh.
 */
export function isModelRouterPickSettled(turns: readonly Turn[], turnId: string, routerName: string | undefined): boolean {
	if (!routerName) {
		return false;
	}
	for (let i = turns.length - 1; i >= 0; i--) {
		if (turns[i].id === turnId) {
			continue;
		}
		const routed = readUsageInfoMeta(turns[i].usage).modelRouted;
		if (routed) {
			return routed.router === routerName;
		}
		// A turn since that pick that selected a model by hand, or another router. A restored turn
		// that asked for a router and got no pick has the model it ran on as its selection, so the
		// router it asked for is read from its usage, as the host does.
		const requested = turns[i].message.model?.id;
		if (requested && (modelRouterNameFromModelId(requested) ?? readUsageInfoMeta(turns[i].usage).modelRouterUnrouted) !== routerName) {
			return false;
		}
	}
	return false;
}

/** Converts an agent-host Auto routing result into the shared chat UI part. */
export function usageInfoToAutoModeResolution(usage: UsageInfo | undefined, resolvedModelName: string | undefined): IChatAutoModeResolutionPart | undefined {
	const resolution = readUsageInfoMeta(usage).autoModeResolved;
	if (!resolution) {
		return undefined;
	}
	const name = resolvedModelName ?? resolution.chosenModel;
	return {
		kind: 'autoModeResolution',
		resolved: {
			id: resolution.chosenModel,
			name,
			...(resolution.selectionReason ? { reason: nameModelInSelectionReason(resolution.selectionReason, resolution.chosenModel, name) } : {}),
		},
	};
}

/**
 * The routing service's sentence names the model it picked by its id, e.g. "Auto selected gpt-5.4-mini for its fit to
 * your request."; the row names it as the footer does instead. A sentence that does not hold the id is kept as written.
 */
function nameModelInSelectionReason(reason: string, modelId: string, modelName: string): string {
	if (modelName === modelId) {
		return reason;
	}
	// Match existing display names first so IDs within them are not replaced again.
	const modelReference = new RegExp(`${escapeRegExpCharacters(modelName)}|(?<![\\w.-])${escapeRegExpCharacters(modelId)}(?![\\w-]|\\.\\w)`, 'g');
	return reason.replace(modelReference, () => modelName);
}

/** Appends the billed model id (e.g. `Auto (raptor-mini)`) when one is supplied. */
function formatTurnModelName(model: ITurnResponseModel, billedModelId: string | undefined): string {
	if (billedModelId) {
		return localize('agentHost.responseDetails.resolvedModel', "{0} ({1})", model.name, billedModelId);
	}
	return model.name;
}

export function chatUsageToSessionCost(usage: IAgentChatUsage): IChatSessionCost {
	return { credits: usage.totalNanoAiu / 1_000_000_000, status: usage.aiCreditsStatus };
}

export function usageInfoToChatUsage(usage: UsageInfo | undefined, modelDisplayNameResolver?: (rawModelId: string) => string | undefined, contextUsage?: IAgentContextUsage): IChatUsage | undefined {
	// Shared with the host's restore path, so "this turn has usage worth
	// showing" cannot drift between the two.
	if (!hasReportedUsage(usage) && !contextUsage) {
		return undefined;
	}
	const metadata = readUsageInfoMeta(usage);
	// A child (for example a compaction whose model was not reported) can carry its counts only in the totals
	// for its own turn. Use them when the inclusive totals are absent, so those counts are not dropped.
	const turnTokenTotals = metadata.turnTokenTotals ?? metadata.directTurnTokenTotals;
	const fallbackCounters = metadata.turnTokenTotals === undefined && usage?.inputTokens === undefined && usage?.outputTokens === undefined
		? sumTurnTokenTotals(metadata.directTurnTokenTotals)
		: undefined;
	const latestModelCall = metadata.latestModelCall ?? readTimedModelCall(usage);
	return {
		kind: 'usage',
		promptTokens: usage?.inputTokens ?? fallbackCounters?.inputTokens ?? 0,
		completionTokens: usage?.outputTokens ?? fallbackCounters?.outputTokens ?? 0,
		copilotCredits: getCopilotCredits(usage),
		sessionCopilotCredits: getSessionCopilotCredits(usage),
		...(metadata.copilotUsage?.sessionAiCreditsStatus !== undefined ? { sessionCopilotCreditsStatus: metadata.copilotUsage.sessionAiCreditsStatus } : {}),
		promptTokenDetails: contextAttributionToPromptTokenDetails(usage),
		modelTotals: turnTokenTotals?.map(total => ({
			...total,
			...(total.model ? { model: modelDisplayNameResolver?.(total.model) ?? total.model } : {}),
		})),
		...(latestModelCall ? { latestModelCall } : {}),
		...(contextUsage ? { contextUsage: { currentTokens: contextUsage.currentTokens, tokenLimit: contextUsage.tokenLimit } } : {}),
	};
}

/** Sums per-model token totals into one set of prompt and completion counters, or `undefined` when there are none. */
function sumTurnTokenTotals(totals: readonly ITurnTokenTotal[] | undefined): { readonly inputTokens: number; readonly outputTokens: number } | undefined {
	if (!totals?.length) {
		return undefined;
	}
	return totals.reduce((sum, total) => ({
		inputTokens: sum.inputTokens + total.inputTokens,
		outputTokens: sum.outputTokens + total.outputTokens,
	}), { inputTokens: 0, outputTokens: 0 });
}

/** The duration and output of the model call a VS Code host's report describes, which can be a subagent's. */
function readTimedModelCall(usage: UsageInfo | undefined): IChatUsage['latestModelCall'] {
	const modelCall = usage && readAgentModelCallDiagnostics(usage);
	return modelCall?.durationMs !== undefined && modelCall.outputTokens !== undefined
		? { duration: modelCall.durationMs, outputTokens: modelCall.outputTokens }
		: undefined;
}

function getSessionCopilotCredits(usage: UsageInfo | undefined): number | undefined {
	const sessionTotalNanoAiu = readUsageInfoMeta(usage).copilotUsage?.sessionTotalNanoAiu;
	return typeof sessionTotalNanoAiu === 'number' && sessionTotalNanoAiu >= 0
		? sessionTotalNanoAiu / 1_000_000_000
		: undefined;
}

function getCopilotCredits(usage: UsageInfo | undefined): number | undefined {
	const meta = readUsageInfoMeta(usage);
	const totalNanoAiu = meta?.copilotUsage?.totalNanoAiu;
	if (typeof totalNanoAiu === 'number' && totalNanoAiu >= 0) {
		return totalNanoAiu / 1_000_000_000;
	}
	return undefined;
}

/**
 * Maps SDK `kind` values to display categories used by the context-usage
 * widget. Categories follow the local agent's established grouping
 * ("System" for infrastructure, "User Context" for conversation content).
 */
function kindToCategory(kind: string): string {
	switch (kind) {
		case 'system':
		case 'toolDefinition':
			return localize('contextAttribution.category.system', "System");
		case 'tool':
		case 'skill':
		case 'subagent':
		case 'mcpServer':
		case 'plugin':
			return localize('contextAttribution.category.userContext', "User Context");
		default:
			return localize('contextAttribution.category.userContext', "User Context");
	}
}

/**
 * Human-readable labels for aggregated `kind` groups. Entries of kind
 * `system` are shown individually (they are already aggregated rollups);
 * other kinds are summed into a single row per kind.
 */
function kindToAggregateLabel(kind: string): string {
	switch (kind) {
		case 'tool': return localize('contextAttribution.label.toolResults', "Tool Results");
		case 'toolDefinition': return localize('contextAttribution.label.toolDefinitions', "Tool Definitions");
		case 'skill': return localize('contextAttribution.label.skills', "Skills");
		case 'subagent': return localize('contextAttribution.label.subAgents', "Sub-agents");
		case 'mcpServer': return localize('contextAttribution.label.mcpTools', "MCP Tools");
		case 'plugin': return localize('contextAttribution.label.plugins', "Plugins");
		default: return kind;
	}
}

/**
 * Converts the SDK's flat `contextAttribution.entries[]` into the
 * `promptTokenDetails` array consumed by the context-usage widget.
 *
 * Entries of `kind: "system"` are emitted individually (they are already
 * high-level rollups like "System prompt") unless they are a parent of
 * `toolDefinition` entries — in that case the rollup is skipped and the
 * individual `toolDefinition` entries are aggregated into their own row.
 * All other kinds are **aggregated into one row per kind** (e.g. all
 * `mcpServer` entries become a single "MCP Tools" line) to match the
 * CLI's `/context` summary view.
 * Any remaining tokens not covered by entries are reported as "Messages"
 * (conversation history: user/assistant messages and tool results).
 */
function contextAttributionToPromptTokenDetails(usage: UsageInfo | undefined): IChatUsagePromptTokenDetail[] | undefined {
	const meta = readUsageInfoMeta(usage);
	const attribution = meta?.contextAttribution;
	if (!attribution || attribution.totalTokens <= 0 || attribution.entries.length === 0) {
		return undefined;
	}
	const details: IChatUsagePromptTokenDetail[] = [];

	// Identify system entries that are parents of other entries.
	// These rollups are skipped because their children are aggregated
	// directly into their own rows to avoid double-counting.
	const parentIds = new Set<string>();
	for (const entry of attribution.entries) {
		if (entry.parentId) {
			parentIds.add(entry.parentId);
		}
	}

	// Accumulate tokens per aggregated kind
	const kindTokens = new Map<string, number>();
	// Track tokens accounted for by top-level entries (system rollups + aggregated kinds)
	let accountedTokens = 0;

	for (const entry of attribution.entries) {
		if (entry.kind === 'system') {
			if (parentIds.has(entry.id)) {
				// This system entry is a rollup parent whose children are
				// aggregated separately — skip to avoid double-counting.
				continue;
			}
			// System entries are shown individually (already high-level rollups)
			accountedTokens += entry.tokens;
			const percentageOfPrompt = Math.round((entry.tokens / attribution.totalTokens) * 100);
			if (percentageOfPrompt > 0) {
				details.push({
					category: kindToCategory('system'),
					label: entry.label,
					percentageOfPrompt,
				});
			}
		} else {
			// Aggregate all other kinds (including toolDefinition) into one row per kind
			kindTokens.set(entry.kind, (kindTokens.get(entry.kind) ?? 0) + entry.tokens);
		}
	}

	// Emit aggregated rows
	for (const [kind, tokens] of kindTokens) {
		accountedTokens += tokens;
		const percentageOfPrompt = Math.round((tokens / attribution.totalTokens) * 100);
		if (percentageOfPrompt <= 0) {
			continue;
		}
		const category = kindToCategory(kind);
		const label = kindToAggregateLabel(kind);
		details.push({ category, label, percentageOfPrompt });
	}

	// The remainder is conversation messages (user/assistant turns, tool results)
	// not attributed to any specific entry by the SDK.
	const messageTokens = Math.max(0, attribution.totalTokens - accountedTokens);
	if (messageTokens > 0) {
		const percentageOfPrompt = Math.round((messageTokens / attribution.totalTokens) * 100);
		if (percentageOfPrompt > 0) {
			details.push({
				category: localize('contextAttribution.category.userContext', "User Context"),
				label: localize('contextAttribution.label.messages', "Messages"),
				percentageOfPrompt,
			});
		}
	}

	return details.length > 0 ? details : undefined;
}

/**
 * A partial quota update derived from a usage report's `_meta.quotaSnapshots`. Structurally a
 * subset of the entitlement service's quota state, so callers merge it onto the existing quotas.
 */
export interface IAgentHostQuotaUpdate {
	readonly chat?: IQuotaSnapshot;
	readonly completions?: IQuotaSnapshot;
	readonly premiumChat?: IQuotaSnapshot;
	readonly additionalUsageEnabled?: boolean;
	readonly additionalUsageCount?: number;
	readonly additionalUsageEntitlement?: number;
	readonly usageBasedBilling?: boolean;
	readonly sessionRateLimit?: IRateLimitSnapshot;
	readonly weeklyRateLimit?: IRateLimitSnapshot;
	readonly resetDate?: string;
}

type AccountQuotaSnapshot = NonNullable<NonNullable<UsageInfoMeta['quotaSnapshots']>[string]>;

function mapAccountQuotaSnapshot(snapshot: AccountQuotaSnapshot): IQuotaSnapshot | undefined {
	const unlimited = snapshot.isUnlimitedEntitlement ?? false;
	const entitlement = typeof snapshot.entitlementRequests === 'number' ? snapshot.entitlementRequests : undefined;

	// Skip categories with no allocated entitlement (e.g. free-tier premium with 0 credits),
	// mirroring `parseQuotas` so we don't surface an empty premium bucket.
	if (!unlimited && entitlement === 0) {
		return undefined;
	}

	// `remainingPercentage` is required to express a usable snapshot. Treat its absence as
	// "no data" and skip the category rather than defaulting to 0, which would otherwise
	// masquerade as an exhausted quota (matching `parseQuotas`, where `percent_remaining` is required).
	if (typeof snapshot.remainingPercentage !== 'number') {
		return undefined;
	}

	const used = typeof snapshot.usedRequests === 'number' ? snapshot.usedRequests : undefined;
	// `IQuotaSnapshot.resetAt` is epoch *seconds* (matching CAPI's `quota_reset_at`), while the
	// snapshot reports an ISO date string. Convert rather than passing milliseconds through.
	const resetAtMs = snapshot.resetDate ? Date.parse(snapshot.resetDate) : NaN;
	return {
		percentRemaining: Math.min(100, Math.max(0, snapshot.remainingPercentage)),
		unlimited,
		usageBasedBilling: snapshot.tokenBasedBilling,
		entitlement: !unlimited && entitlement !== undefined && entitlement >= 0 ? entitlement : undefined,
		quotaRemaining: !unlimited && entitlement !== undefined && used !== undefined ? Math.max(0, entitlement - used) : undefined,
		resetAt: Number.isFinite(resetAtMs) ? Math.floor(resetAtMs / 1000) : undefined,
	};
}

function mapRateLimitSnapshot(snapshot: AccountQuotaSnapshot | undefined): IRateLimitSnapshot | undefined {
	if (!snapshot || typeof snapshot.remainingPercentage !== 'number') {
		return undefined;
	}
	return {
		percentRemaining: Math.min(100, Math.max(0, snapshot.remainingPercentage)),
		unlimited: snapshot.isUnlimitedEntitlement ?? false,
		resetDate: snapshot.resetDate,
	};
}

/**
 * Maps the per-category quota snapshots carried on a usage report's `_meta.quotaSnapshots`
 * (reported by the model-call usage event) into a partial quota update for the entitlement
 * service. Returns `undefined` when no usable snapshot is present.
 */
export function usageInfoToQuotas(usage: UsageInfo | undefined): IAgentHostQuotaUpdate | undefined {
	const meta = readUsageInfoMeta(usage);
	const snapshots = meta?.quotaSnapshots;
	if (!snapshots) {
		return undefined;
	}

	const update: Mutable<IAgentHostQuotaUpdate> = {};
	let hasAny = false;

	const chatRaw = snapshots['chat'];
	const chat = chatRaw && mapAccountQuotaSnapshot(chatRaw);
	if (chat) {
		update.chat = chat;
		hasAny = true;
	}
	const completions = snapshots['completions'] && mapAccountQuotaSnapshot(snapshots['completions']);
	if (completions) {
		update.completions = completions;
		hasAny = true;
	}
	// The backend reports the premium allowance as `premium_models`, or `premium_interactions` on
	// older backends. Missing the alias left agent-host quota stale, so no banners. #332787
	const premiumRaw = snapshots['premium_models'] ?? snapshots['premium_interactions'];
	const premiumChat = premiumRaw && mapAccountQuotaSnapshot(premiumRaw);
	if (premiumChat) {
		update.premiumChat = premiumChat;
		hasAny = true;
	}
	if (premiumRaw) {
		update.additionalUsageEnabled = premiumRaw.overageAllowedWithExhaustedQuota ?? false;
		update.additionalUsageCount = typeof premiumRaw.overage === 'number' ? premiumRaw.overage : 0;
		if (typeof premiumRaw.overageEntitlement === 'number') {
			update.additionalUsageEntitlement = premiumRaw.overageEntitlement;
		}
		hasAny = true;
	}

	// Only set when the backend reported it, so we don't clear what the entitlement response knows.
	const usageBasedBilling = premiumRaw?.tokenBasedBilling ?? chatRaw?.tokenBasedBilling;
	if (usageBasedBilling !== undefined) {
		update.usageBasedBilling = usageBasedBilling;
		hasAny = true;
	}

	// Rate limits ride along on the same event but are tracked separately from account quotas.
	const sessionRateLimit = mapRateLimitSnapshot(snapshots['session']);
	if (sessionRateLimit) {
		update.sessionRateLimit = sessionRateLimit;
		hasAny = true;
	}
	const weeklyRateLimit = mapRateLimitSnapshot(snapshots['weekly']);
	if (weeklyRateLimit) {
		update.weeklyRateLimit = weeklyRateLimit;
		hasAny = true;
	}

	const resetDate = premiumRaw?.resetDate ?? chatRaw?.resetDate;
	if (resetDate) {
		update.resetDate = resetDate;
	}

	return hasAny ? update : undefined;
}

/**
 * Converts completed turns from the protocol state into session history items.
 *
 * Requests preserve the selected model. Response details use the actual model, except for Fusion's workflow label.
 * The `lookup` callback supplies the session-level fallback for missing model metadata.
 */
export function turnsToHistory(backendSession: URI, turns: readonly Turn[], participantId: string, connectionAuthority: string, lookup?: TurnModelLookup, errorContext?: IChatErrorContext, terminalCommandPrefix?: string, resourceUris: IAgentHostResourceUriMapper = createAgentHostResourceUriMapper(connectionAuthority), errorDetailsProvider?: (turn: Turn) => IChatResponseErrorDetails | undefined, contextUsage?: IAgentContextUsage, managedPluginRetry?: IAgentHostManagedPluginRetryTarget, showHookFailures = false): IChatSessionHistoryItem[] {
	const history: IChatSessionHistoryItem[] = [];
	let previousRouted: IModelRoutedInfo | undefined;
	for (const turn of turns) {
		const rawModelId = turn.usage?.model;
		const modelId = lookup?.toLanguageModelId(turn.message.model?.id ?? rawModelId);
		const turnLookup = lookup?.forTurn?.(turn.message.model?.id) ?? lookup;
		const details = turnToResponseDetails(turn, turnLookup);

		// Request
		const variableData = messageToVariableData(turn.message, connectionAuthority, resourceUris);
		const origin = messageToRequestOrigin(backendSession, turn.message, participantId, connectionAuthority);
		const isSystemInitiated = turn.message.origin.kind === MessageKind.SystemNotification;
		const requestSource = messageToRequestSource(turn.message);
		const artifactRequest = readArtifactIntegrationRequest(turn.message);
		// A message runs as a terminal command when it starts with the host's
		// advertised prefix and has a non-empty command after it (mirroring the
		// host-side bang parser, where a lone `!` is forwarded to the agent).
		const isTerminalRequest = isTerminalCommandPrompt(turn.message.text, terminalCommandPrefix);
		history.push({
			id: turn.id,
			type: 'request',
			prompt: turn.message.text,
			...(readAgentMessageRoundTripMetadata(turn.message) ? { metadata: readAgentMessageRoundTripMetadata(turn.message) } : {}),
			participant: participantId,
			modelId,
			...(turn.message.model?.config ? { modelConfiguration: turn.message.model.config } : {}),
			...(turn.startedAt !== undefined && Number.isFinite(Date.parse(turn.startedAt)) ? { timestamp: Date.parse(turn.startedAt) } : {}),
			variableData,
			...(isMessageHiddenFromTranscript(turn.message) ? { isHidden: true } : {}),
			...(isMessageRequestHiddenFromTranscript(turn.message) ? { isRequestHidden: true } : {}),
			...(isSystemInitiated ? {
				isSystemInitiated: true,
				systemInitiatedLabel: readMessageSystemInitiatedLabel(turn.message),
			} : {}),
			...(requestSource !== undefined ? { requestSource } : {}),
			...(artifactRequest ? { artifactRequest } : {}),
			...(isTerminalRequest ? {
				isTerminalRequest: true,
			} : {}),
			...(origin ? { origin } : {}),
		});

		// Response parts — iterate the unified responseParts array
		const parts: IChatProgress[] = [];
		// History is settled, so an unresolved row would never flip to a routed one.
		const autoModeResolution = turnLookup?.toAutoModeResolution?.(turn.usage, undefined, previousRouted, readModelRouterDecision(turn.responseParts));
		if (autoModeResolution?.resolved) {
			parts.push(autoModeResolution);
		}
		previousRouted = readUsageInfoMeta(turn.usage).modelRouted ?? previousRouted;

		const usage = usageInfoToChatUsage(turn.usage, turnLookup?.toModelDisplayName, turn === turns.at(-1) ? contextUsage : undefined);
		if (usage) {
			const actualModelId = turnLookup?.toActualModelId(rawModelId);
			if (actualModelId) {
				usage.actualModelId = actualModelId;
			}
			parts.push(usage);
		}

		// A routing decision that says itself as a card is drawn as that card, in place of its parts.
		const decisionCard = modelRouterDecisionToCard(turn, connectionAuthority, lookup);
		if (decisionCard) {
			parts.push(decisionCard);
		}
		for (const rp of decisionCard ? [] : turn.responseParts) {
			switch (rp.kind) {
				case ResponsePartKind.Markdown:
					if (rp.content) {
						parts.push({ kind: 'markdownContent', content: new MarkdownString(rp.content) });
					}
					break;
				case ResponsePartKind.ToolCall: {
					if (isModelRouterDecisionPart(rp)) {
						break;
					}
					const tc = rp.toolCall as ICompletedToolCall;
					const fileEditParts = completedToolCallToEditParts(tc, connectionAuthority);
					const serialized = completedToolCallToSerialized(tc, undefined, backendSession, connectionAuthority, resourceUris);
					if (fileEditParts.length > 0) {
						serialized.presentation = ToolInvocationPresentation.Hidden;
					}
					parts.push(serialized);
					parts.push(...fileEditParts);
					const responseMarkdown = toolCallToResponseMarkdown(tc, undefined, resourceUris);
					if (responseMarkdown) {
						parts.push(responseMarkdown);
					}
					break;
				}
				case ResponsePartKind.Reasoning:
					if (rp.content) {
						parts.push(reasoningPartToThinking(rp));
					}
					break;
				case ResponsePartKind.SystemNotification:
					{
						// A decision's buttons come before its details, which can open to more than a screen.
						const decisionCommands = modelRouterDecisionToCommands(rp._meta, turn.message.text, lookup);
						if (decisionCommands) {
							parts.push(decisionCommands);
						}
						const progress = systemNotificationToChatPart(rp.content, connectionAuthority, rp._meta, managedPluginRetry, showHookFailures);
						if (progress) {
							parts.push(progress);
						}
					}
					break;
				case ResponsePartKind.ContentRef:
					// Content references are not restored into history;
					// they are handled separately by the content provider.
					break;
				case ResponsePartKind.InputRequest: {
					parts.push(inputRequestResponsePartToProgress(rp, connectionAuthority, resourceUris));
					break;
				}
				case ResponsePartKind.Error:
					break;
			}
		}

		// Error details for failed turns. Surfaced as the response's
		// `errorDetails` (rather than inline markdown) so the chat renders a
		// proper error — including the quota-exceeded upgrade affordance —
		// consistently with the live agent result.
		let errorDetails: IChatResponseErrorDetails | undefined;
		const turnError = getTurnError(turn);
		if (turnError) {
			errorDetails = errorDetailsProvider?.(turn)
				?? getChatErrorDetailsFromMeta(turnError, errorContext)
				?? { message: `Error: (${turnError.errorType}) ${turnError.message}` };
		}

		const startedAt = turn.startedAt === undefined ? undefined : Date.parse(turn.startedAt);
		const completedAt = startedAt !== undefined && Number.isFinite(startedAt) && typeof turn.duration === 'number' && Number.isFinite(turn.duration) && turn.duration >= 0
			? startedAt + turn.duration
			: undefined;
		history.push({ type: 'response', parts, participant: participantId, details, elapsedMs: turn.duration, completedAt, ...(turn.state === TurnState.Cancelled ? { isCanceled: true } : {}), ...(errorDetails ? { errorDetails } : {}) });
	}
	return history;
}

/** Maps explicit host metadata to a chat request source. */
export function messageToRequestSource(message: Message): ChatRequestSource | undefined {
	if (message.origin.kind === MessageKind.SystemNotification && isAgentMergeMessage(message)) {
		return 'agentMerge';
	}
	if (readArtifactIntegrationRequest(message)) {
		return 'artifactIntegration';
	}
	return undefined;
}

export function messageToRequestOrigin(backendSession: URI, message: Message, participantId: string, connectionAuthority?: string): IChatRequestOrigin | undefined {
	const delegation = readAgentMessageDelegationMeta(message);
	if (!delegation) {
		return undefined;
	}
	if (hasKey(delegation, { sourceSession: true })) {
		const sourceSession = URI.parse(delegation.sourceSession);
		return {
			kind: ChatRequestOriginKind.Delegation,
			sourceSessionResource: URI.parse(buildOpenSessionLinkUri(
				sourceSession,
				delegation.sourceChat ? getAgentHostChatId(delegation.sourceChat) : undefined,
				delegation.sourceTurnId,
				connectionAuthority,
			)),
			delegationScope: isEqual(sourceSession, backendSession) ? 'chat' : 'session',
		};
	}
	if (delegation.sourceThreadId === AgentSession.id(backendSession)) {
		return undefined;
	}
	return {
		kind: ChatRequestOriginKind.Delegation,
		sourceSessionResource: AgentSession.uri(participantId, delegation.sourceThreadId),
	};
}

/**
 * Converts a turn's persisted {@link Message} into the chat-layer
 * {@link IChatRequestVariableData} shape so attachments survive a
 * history replay (and pending/server-initiated turn synthesis). Returns
 * `undefined` when the message has no convertible attachments.
 */
export function messageToVariableData(message: Message, connectionAuthority: string, resourceUris: IAgentHostResourceUriMapper = createAgentHostResourceUriMapper(connectionAuthority)): IChatRequestVariableData | undefined {
	return messageAttachmentsToVariableData(message.attachments, connectionAuthority, message.text, resourceUris);
}

export function messageAttachmentsToVariableData(attachments: readonly MessageAttachment[] | undefined, connectionAuthority: string, messageText?: string, resourceUris: IAgentHostResourceUriMapper = createAgentHostResourceUriMapper(connectionAuthority)): IChatRequestVariableData | undefined {
	if (!attachments?.length) {
		return undefined;
	}
	const variables: IChatRequestVariableEntry[] = [];
	const positions = messageText !== undefined ? new PositionOffsetTransformer(messageText) : undefined;
	const debugConsoleOutputs = new Map<string, string>();
	const testResultOutputs = new Map<string, string>();
	const consumedAttachments = new Set<MessageAttachment>();
	const getTestResultOutputKey = (id: string | undefined, resultId: string, testExtId: string | undefined) => id ?? `${resultId}\0${testExtId ?? ''}`;
	const testResultKeys = new Set<string>();
	for (const attachment of attachments) {
		if (isTestResultAttachment(attachment) && attachment.modelRepresentation !== undefined) {
			const metadata = getTestResultAttachmentMetadata(attachment);
			if (metadata?.resultId) {
				testResultKeys.add(getTestResultOutputKey(metadata.id, metadata.resultId, metadata.testExtId));
			}
		}
	}
	for (const attachment of attachments) {
		if (attachment.type !== MessageAttachmentKind.EmbeddedResource || attachment.data.length > 800_000) {
			continue;
		}
		if (isDebugSessionConsoleAttachment(attachment)) {
			const metadata = getDebugSessionAttachmentMetadata(attachment);
			if (!metadata?.debugSessionId) {
				continue;
			}
			try {
				debugConsoleOutputs.set(metadata.debugSessionId, decodeBase64(attachment.data).toString());
			} catch {
				// Ignore malformed optional debug console snapshots.
			}
		} else if (isTestResultOutputAttachment(attachment)) {
			const metadata = getTestResultAttachmentMetadata(attachment);
			if (!metadata?.resultId) {
				continue;
			}
			const key = getTestResultOutputKey(metadata.id, metadata.resultId, metadata.testExtId);
			if (!testResultKeys.has(key)) {
				continue;
			}
			try {
				testResultOutputs.set(key, decodeBase64(attachment.data).toString());
				consumedAttachments.add(attachment);
			} catch {
				// Ignore malformed optional test output snapshots.
			}
		}
	}
	const aggregatedFeedback = aggregateAgentFeedbackAttachments(attachments, resourceUris);
	if (aggregatedFeedback) {
		variables.push(aggregatedFeedback);
	}
	for (const a of attachments) {
		if ((aggregatedFeedback && isAgentFeedbackMessageAttachment(a)) || consumedAttachments.has(a)) {
			continue;
		}
		const element = restoreElementVariableEntry(a, a.type === MessageAttachmentKind.Simple ? a.modelRepresentation : undefined);
		if (element) {
			const correlationId = getElementAttachmentCorrelationId(a);
			const imageAttachment = correlationId
				? attachments.find(candidate => candidate.displayKind === 'image' && getElementAttachmentCorrelationId(candidate) === correlationId)
				: undefined;
			const image = imageAttachment ? messageAttachmentToVariableEntry(imageAttachment, resourceUris) : undefined;
			if (imageAttachment && image?.kind === 'image') {
				consumedAttachments.add(imageAttachment);
			}
			variables.push(image?.kind === 'image'
				? { ...element, imageData: image.value instanceof Uint8Array || URI.isUri(image.value) ? image.value : undefined, imageMimeType: image.mimeType }
				: element);
			continue;
		}
		const v = messageAttachmentToVariableEntry(a, resourceUris, messageText);
		if (v) {
			const range = a.range && positions?.getOffsetRange(Range.lift(textRangeToIRange(a.range)));
			const testResultMeta = v.kind === 'testResult' ? getTestResultAttachmentMetadata(a) : undefined;
			const testOutputKey = testResultMeta ? getTestResultOutputKey(testResultMeta.id, testResultMeta.resultId, testResultMeta.testExtId) : undefined;
			const restored = v.kind === 'debugSession' && debugConsoleOutputs.has(v.debugSessionId)
				? { ...v, consoleOutput: debugConsoleOutputs.get(v.debugSessionId) }
				: v.kind === 'testResult' && testOutputKey !== undefined && testResultOutputs.has(testOutputKey)
					? { ...v, rawOutput: testResultOutputs.get(testOutputKey) }
					: v;
			variables.push(range ? { ...restored, range: { start: range.start, endExclusive: range.endExclusive } } : restored);
		}
	}
	return variables.length > 0 ? { variables } : undefined;
}

function isAgentFeedbackMessageAttachment(attachment: MessageAttachment): boolean {
	return isAgentFeedbackAnnotationsAttachment(attachment) || isAgentFeedbackAttachment(attachment);
}

function aggregateAgentFeedbackAttachments(attachments: readonly MessageAttachment[], resourceUris: IAgentHostResourceUriMapper): IChatRequestVariableEntry | undefined {
	const feedbackAttachments = attachments.filter(isAgentFeedbackMessageAttachment);
	if (feedbackAttachments.length === 0 || (feedbackAttachments.length === 1 && isAgentFeedbackAttachment(feedbackAttachments[0]))) {
		return undefined;
	}
	let sessionResource: string | undefined;
	let annotationsResource: string | undefined;
	const feedbackItems = new Map<string, IAgentFeedbackVariableEntry['feedbackItems'][number]>();
	for (const attachment of feedbackAttachments) {
		if (attachment.type === MessageAttachmentKind.Annotations) {
			annotationsResource ??= attachment.resource;
		}
		const metadata = getAgentFeedbackAttachmentMetadata(attachment);
		if (!metadata) {
			continue;
		}
		sessionResource ??= metadata.sessionResource;
		for (const item of metadata.feedbackItems) {
			feedbackItems.set(item.id, {
				id: item.id,
				text: item.text,
				resourceUri: resourceUris.fromAgentHost(URI.parse(item.resourceUri)),
				range: textRangeToIRange(item.range),
				...(item.replies?.length ? { replies: item.replies } : {}),
			});
		}
	}
	const firstAttachment = feedbackAttachments[0];
	if (feedbackItems.size === 0 || !sessionResource) {
		return {
			kind: 'generic',
			id: generateUuid(),
			name: firstAttachment.label,
			value: firstAttachment.type === MessageAttachmentKind.Simple
				? firstAttachment.modelRepresentation || firstAttachment.label
				: firstAttachment.label,
			_meta: firstAttachment._meta,
		};
	}
	return {
		kind: 'agentFeedback',
		id: generateUuid(),
		name: feedbackItems.size === 1
			? localize('agentFeedback.one', "1 comment")
			: localize('agentFeedback.many', "{0} comments", feedbackItems.size),
		value: firstAttachment.type === MessageAttachmentKind.Simple
			? firstAttachment.modelRepresentation || firstAttachment.label
			: firstAttachment.label,
		sessionResource: URI.parse(sessionResource),
		annotationsResource: annotationsResource ? URI.parse(annotationsResource) : undefined,
		feedbackItems: [...feedbackItems.values()],
		_meta: firstAttachment._meta,
	};
}

function messageAttachmentToVariableEntry(attachment: MessageAttachment, resourceUris: IAgentHostResourceUriMapper, messageText?: string): IChatRequestVariableEntry | undefined {
	if (attachment.type === MessageAttachmentKind.Simple) {
		attachment = restoreLegacySkillAttachment(attachment) ?? attachment;
	}
	if (isAgentFeedbackAttachment(attachment)) {
		const metadata = getAgentFeedbackAttachmentMetadata(attachment);
		if (metadata) {
			return {
				kind: 'agentFeedback',
				id: generateUuid(),
				name: attachment.label,
				value: attachment.modelRepresentation || attachment.label,
				sessionResource: URI.parse(metadata.sessionResource),
				feedbackItems: metadata.feedbackItems.map(item => ({
					id: item.id,
					text: item.text,
					resourceUri: resourceUris.fromAgentHost(URI.parse(item.resourceUri)),
					range: textRangeToIRange(item.range),
					...(item.replies?.length ? { replies: item.replies } : {}),
				})),
				_meta: attachment._meta,
			};
		}
	}

	if (attachment.type === MessageAttachmentKind.Resource) {
		if (isSessionReferenceTrajectoryAttachment(attachment)) {
			return undefined;
		}
		const uri = resourceUris.fromAgentHost(URI.parse(attachment.uri, attachment.displayKind === 'skill'));
		const name = attachment.label;
		if (attachment.displayKind === 'skill') {
			const description = getCompletionDescription(attachment);
			return {
				...toAgentHostCompletionVariableEntry(AgentHostCompletionReferenceKind.Skill, name, uri, attachment._meta),
				...(description !== undefined ? { modelDescription: description } : {}),
			};
		}
		const id = uri.toString() + (attachment.selection
			? `:${attachment.selection.range.start.line}-${attachment.selection.range.end.line}`
			: '');
		const _meta = attachment._meta;

		if (attachment.displayKind === 'directory') {
			return { kind: 'directory', id, name, value: uri, _meta };
		}
		if (attachment.displayKind === 'image') {
			return {
				kind: 'image',
				id,
				name,
				value: uri,
				isURL: true,
				references: [{ kind: 'reference', reference: uri }],
				_meta,
			};
		}
		if (attachment.selection) {
			const detail = readAttachmentDetail(attachment);
			return {
				kind: 'file',
				id,
				name,
				value: { uri, range: textRangeToIRange(attachment.selection.range) },
				_meta,
				...(detail?.text !== undefined ? { modelDescription: detail.text } : {}),
			};
		}
		return { kind: 'file', id, name, value: uri, _meta };
	}

	if (attachment.type === MessageAttachmentKind.EmbeddedResource) {
		if (isDebugSessionConsoleAttachment(attachment)) {
			return undefined;
		}
		let bytes: Uint8Array | undefined;
		try {
			bytes = decodeBase64(attachment.data).buffer;
		} catch {
			bytes = undefined;
		}
		if (!attachment.contentType.startsWith('image/')) {
			return {
				kind: 'generic',
				id: generateUuid(),
				name: attachment.label,
				value: bytes ?? attachment.data,
				_meta: attachment._meta,
			};
		}
		if (!bytes) {
			return {
				kind: 'generic',
				id: generateUuid(),
				name: attachment.label || 'image',
				value: attachment.label || 'image',
				_meta: attachment._meta,
			};
		}

		return {
			kind: 'image',
			id: generateUuid(),
			name: attachment.label || 'image',
			value: bytes,
			mimeType: attachment.contentType,
			isURL: false,
			_meta: attachment._meta,
		};
	}

	if (attachment.type === MessageAttachmentKind.Chat) {
		return restoreChatReferenceVariableEntryFromAttachment(attachment, messageText);
	}

	if (attachment.type === MessageAttachmentKind.Simple && attachment.displayKind === 'command') {
		const metadata = readCompletionAttachmentMeta(attachment);
		return toAgentHostCompletionVariableEntry(AgentHostCompletionReferenceKind.Command, attachment.label, metadata?.command, attachment._meta);
	}
	if (attachment.type === MessageAttachmentKind.Simple && attachment.displayKind === 'skill') {
		return toAgentHostCompletionVariableEntry(AgentHostCompletionReferenceKind.Skill, attachment.label, undefined, attachment._meta);
	}

	const modelRepresentation = attachment.type === MessageAttachmentKind.Simple ? attachment.modelRepresentation : undefined;
	if (isDebugPausedLocationNoteAttachment(attachment) && modelRepresentation !== undefined) {
		return {
			kind: 'generic',
			id: `debug-paused-location-note:${generateUuid()}`,
			name: attachment.label,
			value: modelRepresentation,
			_meta: attachment._meta,
		};
	}
	if (isDebugSessionAttachment(attachment) && modelRepresentation !== undefined) {
		const metadata = getDebugSessionAttachmentMetadata(attachment);
		return {
			kind: 'debugSession',
			id: metadata ? `debug-session:${metadata.debugSessionId}` : `debug-session:${attachment.label}`,
			name: attachment.label,
			fullName: attachment.label,
			icon: Codicon.debug,
			debugSessionId: metadata?.debugSessionId ?? '',
			sessionName: attachment.label,
			sessionType: metadata?.sessionType ?? 'debug',
			sessionState: metadata?.sessionState ?? 'inactive',
			...(metadata?.requestType !== undefined ? { requestType: metadata.requestType } : {}),
			value: modelRepresentation,
			modelDescription: modelRepresentation,
			isRestoredAgentHostSnapshot: true,
			_meta: attachment._meta,
		};
	}
	if (isTestResultAttachment(attachment) && modelRepresentation !== undefined) {
		const metadata = getTestResultAttachmentMetadata(attachment);
		const isFailed = metadata?.state === 'failed' || metadata?.state === 'errored';
		return {
			kind: 'testResult',
			id: metadata?.id ?? (metadata
				? `test-result:${metadata.resultId}${metadata.testExtId ? `:${metadata.testExtId}` : ''}`
				: `test-result:${attachment.label}`),
			name: attachment.label,
			fullName: attachment.label,
			icon: isFailed ? Codicon.error : Codicon.beaker,
			resultId: metadata?.resultId ?? '',
			...(metadata?.testExtId !== undefined ? { testExtId: metadata.testExtId } : {}),
			testLabel: metadata?.testLabel ?? attachment.label,
			...(metadata?.state !== undefined ? { state: metadata.state } : {}),
			...(metadata?.passedCount !== undefined ? { passedCount: metadata.passedCount } : {}),
			...(metadata?.failedCount !== undefined ? { failedCount: metadata.failedCount } : {}),
			...(metadata?.skippedCount !== undefined ? { skippedCount: metadata.skippedCount } : {}),
			value: modelRepresentation,
			modelDescription: modelRepresentation,
			isRestoredAgentHostSnapshot: true,
			_meta: attachment._meta,
		};
	}
	if (isDebugVariableAttachment(attachment) && modelRepresentation !== undefined) {
		const metadata = getDebugVariableAttachmentMetadata(attachment);
		return {
			kind: 'debugVariable',
			id: metadata?.id ?? `debug-variable:${generateUuid()}`,
			name: attachment.label,
			fullName: attachment.label,
			icon: Codicon.debug,
			expression: metadata?.expression ?? attachment.label,
			value: metadata?.value ?? modelRepresentation,
			...(metadata?.type !== undefined ? { type: metadata.type } : {}),
			modelDescription: modelRepresentation,
			_meta: attachment._meta,
		};
	}
	if (isBrowserViewAttachment(attachment) && modelRepresentation !== undefined) {
		const metadata = getBrowserViewAttachmentMetadata(attachment);
		if (metadata) {
			return {
				kind: 'browserView',
				id: metadata.browserUri,
				name: attachment.label,
				value: URI.parse(metadata.browserUri),
				browserId: metadata.browserId,
				modelDescription: modelRepresentation,
				_meta: attachment._meta,
			};
		}
	}
	if (attachment.type === MessageAttachmentKind.Simple && modelRepresentation !== undefined) {
		const transcriptContextEntry = restoreChatTranscriptContextVariableEntry(attachment.label, modelRepresentation, attachment._meta);
		if (transcriptContextEntry) {
			return transcriptContextEntry;
		}
	}
	if (attachment.displayKind === 'workspace' && modelRepresentation !== undefined) {
		return {
			kind: 'workspace',
			id: attachment.label,
			name: attachment.label,
			value: modelRepresentation,
			_meta: attachment._meta,
		};
	}
	if (attachment.type === MessageAttachmentKind.Simple) {
		const sessionReferenceEntry = restoreSessionReferenceVariableEntryFromAttachment(attachment);
		if (sessionReferenceEntry) {
			return sessionReferenceEntry;
		}
	}
	const pasteEntry = restorePasteVariableEntryFromAttachment({
		label: attachment.label,
		displayKind: attachment.displayKind,
		modelRepresentation,
		_meta: attachment._meta,
	});
	if (pasteEntry) {
		return pasteEntry;
	}
	const gitHubContextEntry = restoreGitHubContextVariableEntry(attachment, modelRepresentation);
	if (gitHubContextEntry) {
		return gitHubContextEntry;
	}
	const detail = readAttachmentDetail(attachment);
	const reference = detail?.url && URL.canParse(detail.url) && ['http:', 'https:'].includes(new URL(detail.url).protocol) ? URI.parse(detail.url) : undefined;
	return {
		kind: 'generic',
		id: generateUuid(),
		name: attachment.label,
		value: reference ?? (modelRepresentation || attachment.label),
		_meta: attachment._meta,
		...(detail?.text !== undefined ? { modelDescription: detail.text } : {}),
	};
}

/**
 * Restores the attachment of a GitHub issue or pull request, which says only its
 * link. History keeps what the attachment says but not its id and icon, by which
 * the link in the request is shown as the pill of the attachment.
 */
function restoreGitHubContextVariableEntry(attachment: MessageAttachment, modelRepresentation: string | undefined): IChatRequestVariableEntry | undefined {
	const groups = modelRepresentation === undefined ? undefined : /^GitHub context: (?<link>https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?<kind>issues|pull)\/\d+)$/.exec(modelRepresentation)?.groups;
	if (!groups) {
		return undefined;
	}
	return {
		kind: 'generic',
		id: `${GITHUB_CONTEXT_ATTACHMENT_ID_PREFIX}${groups.link}`,
		name: attachment.label,
		icon: groups.kind === 'issues' ? Codicon.issues : Codicon.gitPullRequest,
		value: modelRepresentation,
		_meta: attachment._meta,
	};
}

function restoreElementVariableEntry(attachment: MessageAttachment, modelRepresentation: string | undefined): IElementVariableEntry | undefined {
	if (attachment.displayKind !== AgentHostElementAttachmentDisplayKind || modelRepresentation === undefined) {
		return undefined;
	}
	const fullName = /^Element:\s*(?<name>.+)$/m.exec(modelRepresentation)?.groups?.name;
	return {
		kind: 'element',
		id: generateUuid(),
		name: attachment.label,
		...(fullName ? { fullName } : {}),
		icon: Codicon.layout,
		value: modelRepresentation,
		_meta: attachment._meta,
	};
}

function textRangeToIRange(range: TextRange): IRange {
	return {
		startLineNumber: range.start.line + 1,
		startColumn: range.start.character + 1,
		endLineNumber: range.end.line + 1,
		endColumn: range.end.character + 1,
	};
}

export function reasoningPartToThinking(part: ReasoningResponsePart, value = part.content): IChatThinkingPart {
	const startedAt = part.startedAt === undefined ? undefined : Date.parse(part.startedAt);
	return {
		kind: 'thinking',
		id: part.id,
		value,
		reasoningTimingSource: 'provider',
		...(startedAt !== undefined && Number.isFinite(startedAt) ? { reasoningStartedAt: startedAt } : {}),
		...(typeof part.duration === 'number' && Number.isFinite(part.duration) && part.duration >= 0 ? { reasoningDurationMs: part.duration } : {}),
	};
}

/**
 * Converts an active (in-progress) turn's accumulated state into progress
 * items suitable for replaying into the chat UI when reconnecting to a
 * session that is mid-turn.
 *
 * Returns serialized progress items for content already received (text,
 * reasoning, completed tool calls) and live {@link ChatToolInvocation}
 * objects for running tool calls and pending confirmations.
 */
export function activeTurnToProgress(sessionResource: URI, activeTurn: ActiveTurn, connectionAuthority: string, mcpServerAuthority = sessionResource.authority, toolInvocationOptions?: IAgentHostToolInvocationOptions, lookup?: TurnModelLookup, resourceUris: IAgentHostResourceUriMapper = createAgentHostResourceUriMapper(connectionAuthority), subagentToolCallIds?: ReadonlySet<string>, managedPluginRetry?: IAgentHostManagedPluginRetryTarget, showHookFailures = false): IChatProgress[] {
	const parts: IChatProgress[] = [];
	const usage = usageInfoToChatUsage(activeTurn.usage, (lookup?.forTurn?.(activeTurn.message.model?.id) ?? lookup)?.toModelDisplayName);
	if (usage) {
		parts.push(usage);
	}

	for (const rp of activeTurn.responseParts) {
		switch (rp.kind) {
			case ResponsePartKind.Markdown:
				if (rp.content) {
					parts.push({ kind: 'markdownContent', content: new MarkdownString(rp.content) });
				}
				break;
			case ResponsePartKind.Reasoning:
				if (rp.content) {
					parts.push(reasoningPartToThinking(rp));
				}
				break;
			case ResponsePartKind.ToolCall: {
				if (isModelRouterDecisionPart(rp)) {
					break;
				}
				const tc = rp.toolCall;
				const isOtherClientToolCall = tc.contributor?.kind === ToolCallContributorKind.Client
					&& toolInvocationOptions
					&& tc.contributor.clientId !== toolInvocationOptions.currentClientId;
				if (tc.status === ToolCallStatus.Completed || tc.status === ToolCallStatus.Cancelled) {
					if (shouldObserveSubagentChat(tc, subagentToolCallIds?.has(tc.toolCallId))) {
						const invocation = toolCallStateToInvocation(tc, undefined, sessionResource, connectionAuthority, mcpServerAuthority, toolInvocationOptions, resourceUris);
						finalizeToolInvocation(invocation, tc, sessionResource, connectionAuthority, resourceUris);
						parts.push(invocation);
					} else {
						parts.push(completedToolCallToSerialized(tc as ICompletedToolCall, undefined, sessionResource, connectionAuthority, resourceUris));
					}
					const responseMarkdown = toolCallToResponseMarkdown(tc, undefined, resourceUris);
					if (responseMarkdown) {
						parts.push(responseMarkdown);
					}
				} else if (tc.status === ToolCallStatus.Streaming && !isOtherClientToolCall) {
					parts.push(toolCallStateToStreamingInvocation(tc, undefined, sessionResource, connectionAuthority, mcpServerAuthority));
				} else if (tc.status === ToolCallStatus.Running || tc.status === ToolCallStatus.AuthRequired || tc.status === ToolCallStatus.Streaming || tc.status === ToolCallStatus.PendingConfirmation) {
					parts.push(toolCallStateToInvocation(tc, undefined, sessionResource, connectionAuthority, mcpServerAuthority, toolInvocationOptions, resourceUris));
				}
				break;
			}
			case ResponsePartKind.SystemNotification:
				{
					const progress = systemNotificationToChatPart(rp.content, connectionAuthority, rp._meta, managedPluginRetry, showHookFailures);
					if (progress) {
						parts.push(progress);
					}
				}
				break;
			case ResponsePartKind.ContentRef:
				break;
		}
	}

	return parts;
}

function getTerminalInput(tc: ToolCallState): string | undefined {
	const toolInput = tc.status === ToolCallStatus.Streaming ? undefined : getInlineToolInput(tc.toolInput);
	if (toolInput) {
		try {
			return JSON.parse(toolInput).command || toolInput;
		} catch {
			return toolInput;
		}
	}

	return undefined;
}

function getTerminalOutput(tc: ToolCallState) {
	if (tc.status !== ToolCallStatus.Completed && tc.status !== ToolCallStatus.Running) {
		return undefined;
	}

	const terminalContent = getTerminalContent(tc.content);
	const terminalResult = getTerminalCommandResult(tc);
	const fallbackText = tc.content?.find(isToolResultTextContent)?.text;

	const retainedOutputCandidate = tc.status === ToolCallStatus.Completed
		&& terminalContent?.isPty === false
		&& terminalResult?.truncated === true;
	const completionText = fallbackText === undefined ? undefined : stripLegacyTerminalExitMarkers(fallbackText);
	let text = terminalResult?.preview;
	if (retainedOutputCandidate) {
		text = completionText ?? terminalResult.preview ?? '';
	} else if (terminalResult?.truncated === true && fallbackText !== undefined) {
		text = stripLegacyTerminalExitMarkers(fallbackText);
	}
	const hasRetainedNonPtySnapshot = terminalContent?.isPty === false && text !== undefined;
	if (text === undefined && terminalContent?.isPty !== false) {
		text = fallbackText === undefined ? undefined : stripLegacyTerminalExitMarkers(fallbackText);
	}
	if (text === undefined || (!text && !hasRetainedNonPtySnapshot && terminalResult?.truncated !== true)) {
		return undefined;
	}

	return {
		text: text.replace(/\r?\n/g, '\r\n'),
		...(terminalResult?.truncated !== undefined ? { truncated: terminalResult.truncated } : {}),
		...(retainedOutputCandidate && terminalResult.preview !== undefined ? { fullOutputPreview: terminalResult.preview.replace(/\r?\n/g, '\r\n') } : {}),
	};
}

function terminalOutputsEqual(a: IChatTerminalToolInvocationData['terminalCommandOutput'], b: IChatTerminalToolInvocationData['terminalCommandOutput']): boolean {
	return a?.text === b?.text
		&& a?.truncated === b?.truncated
		&& a?.fullOutputPreview === b?.fullOutputPreview;
}

export function appendToolOutput(invocation: ChatToolInvocation, call: ToolCallState, chunk: IAgentToolOutputChunk): void {
	const terminal = invocation.toolSpecificData?.kind === 'terminal' ? invocation.toolSpecificData : undefined;
	if (chunk.isPty || terminal) {
		invocation.toolSpecificData = {
			...terminal,
			kind: 'terminal',
			commandLine: terminal?.commandLine ?? { original: '' },
			language: terminal?.language ?? 'shellscript',
			editable: false,
			isPty: terminal?.isPty ?? false,
			terminalCommandOutput: { text: (terminal?.terminalCommandOutput?.text ?? '') + chunk.output },
		};
	} else {
		const details = invocation.toolSpecificData?.kind === 'simpleToolInvocation' ? invocation.toolSpecificData : undefined;
		const input = invocation.toolSpecificData?.kind === 'input' ? invocation.toolSpecificData : undefined;
		if (invocation.toolSpecificData && !details && (!input || input.mcpAppData)) {
			return;
		}
		invocation.toolSpecificData = {
			kind: 'simpleToolInvocation',
			input: details?.input ?? (call.status === ToolCallStatus.Streaming ? '' : getInlineToolInput(call.toolInput) ?? ''),
			output: (details?.output ?? '') + chunk.output,
		};
	}
	invocation.notifyToolSpecificDataChanged();
}

function stripLegacyTerminalExitMarkers(text: string): string {
	return text.replace(/<shellId:[^>\r\n]*completed with exit code -?\d+>\s*$/i, '');
}

function isToolResultTextContent(content: ToolResultContent): content is Extract<ToolResultContent, { type: ToolResultContentType.Text }> {
	return content.type === ToolResultContentType.Text;
}

function getTerminalCommandState(tc: ToolCallState, fallbackSuccess?: boolean): IChatTerminalToolInvocationData['terminalCommandState'] | undefined {
	const terminalResult = tc.status === ToolCallStatus.Completed || tc.status === ToolCallStatus.Running
		? getTerminalCommandResult(tc)
		: undefined;
	if (terminalResult?.exitCode !== undefined) {
		return { exitCode: terminalResult.exitCode };
	}
	if ((tc.status === ToolCallStatus.Completed || tc.status === ToolCallStatus.Running) && getTerminalContent(tc.content)?.isPty === false) {
		// A failed SDK shell call does not always include shell_exit content.
		// Preserve that failure for decoration/completion state without
		// fabricating a successful process exit when none was reported.
		return fallbackSuccess === false ? { exitCode: 1 } : undefined;
	}
	return fallbackSuccess === undefined ? undefined : { exitCode: fallbackSuccess ? 0 : 1 };
}

function isToolResultTerminalContent(content: ToolResultContent): content is Extract<ToolResultContent, { type: ToolResultContentType.Terminal }> {
	return content.type === ToolResultContentType.Terminal;
}

/**
 * Shape of the `terminalComplete` tool result block that AHP 0.7.0 removed
 * (its data moved onto the terminal block as `result`). Old persisted turns
 * may still carry it, so completion data falls back to it.
 */
interface ILegacyTerminalCompleteContent {
	type: 'terminalComplete';
	exitCode?: number;
	preview?: string;
	truncated?: boolean;
}

/**
 * Completion data for a terminal-style tool call: the terminal block's
 * `result`, falling back to a legacy `terminalComplete` block.
 */
function getTerminalCommandResult(tc: { content?: ToolResultContent[] }): TerminalCommandResult | undefined {
	const result = tc.content?.find(isToolResultTerminalContent)?.result;
	if (result) {
		return result;
	}
	return tc.content?.find(c => (c as { type: string }).type === 'terminalComplete') as ILegacyTerminalCompleteContent | undefined;
}

function getTerminalLanguage(tc: ToolCallState) {
	return tc.toolName === 'powershell' ? 'powershell' : 'shellscript';
}

/**
 * True if this tool call should render as a terminal pill in the chat UI.
 *
 * Combines three signals so the workbench renders consistently across every
 * stage of the tool lifecycle:
 *
 * 1. `existingKind === 'terminal'` — preserve the prior render decision so a
 *    tool already set up as terminal stays terminal across snapshots.
 * 2. `getToolKind(tc) === 'terminal'` with a command available — either the
 *    `_meta.toolKind` flag set by the event mapper for built-in
 *    `bash`/`powershell` SDK tools that never emit a
 *    {@link ToolResultContentType.Terminal} content block, or a command
 *    permission request from a remote host that does not set that flag. We
 *    only render the terminal pill once we actually have the command
 *    (`getTerminalInput`): rendering a terminal pill with an empty command
 *    line looks broken, so until the command arrives we fall back to the
 *    generic tool widget (the `invocationMessage`).
 * 3. A `Terminal` content block in `tc.content` (Running/Completed only) —
 *    the AHP-side signal for the custom terminal tool (`ahp-terminal:`
 *    URIs).
 *
 * Without (1) the live invocation would race against the async arrival of the
 * Terminal block via `onDidAssociateTerminal`.
 */
function isTerminalToolCall(tc: ToolCallState, existingKind?: string): boolean {
	if (existingKind === 'terminal') {
		return true;
	}
	if (getToolKind(tc) === 'terminal' && getTerminalInput(tc) !== undefined) {
		return true;
	}
	if (tc.status === ToolCallStatus.Running || tc.status === ToolCallStatus.Completed) {
		return !!getTerminalContentUri(tc.content);
	}
	return false;
}

/**
 * Build an {@link IChatTerminalToolInvocationData} payload from a tool-call
 * state. Single source of truth for the five places that need to (re)compute
 * the terminal payload: pending confirmation, live create, streaming refresh,
 * finalize, and history replay.
 *
 * Each field falls back to `existing` so callers can re-call on later
 * snapshots without losing values that arrived earlier. This is critical for
 * the AHP fields `terminalToolSessionId` / `terminalCommandUri`, which
 * `_reviveTerminalIfNeeded` populates asynchronously once a Terminal content
 * block arrives — refreshing from `tc` alone would clobber them whenever the
 * block hasn't landed yet.
 *
 * Completion-only fields (e.g. `terminalCommandState`) are layered on top by
 * the caller; the helper is status-agnostic.
 */
function buildTerminalToolSpecificData(
	tc: ToolCallState,
	sessionResource: URI,
	existing?: IChatTerminalToolInvocationData,
): IChatTerminalToolInvocationData {
	const terminalContent = (tc.status === ToolCallStatus.Running || tc.status === ToolCallStatus.Completed)
		? getTerminalContent(tc.content)
		: undefined;
	const terminalContentUri = terminalContent?.resource;
	const nextCommand = getTerminalInput(tc);
	const commandLine = nextCommand
		? { ...existing?.commandLine, original: nextCommand }
		: existing?.commandLine ?? { original: '' };
	const nextOutput = getTerminalOutput(tc);
	const executionTarget = getTerminalExecutionTarget(tc);
	// Spread `existing` so any field set by a prior pass (notably the
	// async-populated AHP fields and anything we don't explicitly handle)
	// is preserved unless we have a fresh value to override it with.
	return {
		...existing,
		kind: 'terminal',
		commandLine,
		// Read-only for the same reason as a generic confirmation input: this
		// adapter never returns an edited command to the host, so an editable
		// field would collect a change and then run what the agent proposed.
		editable: false,
		intention: tc.intention ?? existing?.intention,
		language: existing?.language ?? getTerminalLanguage(tc),
		terminalToolSessionId: terminalContentUri
			? makeAhpTerminalToolSessionId(terminalContentUri, sessionResource)
			: existing?.terminalToolSessionId,
		terminalCommandUri: terminalContentUri ? URI.parse(terminalContentUri) : existing?.terminalCommandUri,
		isPty: terminalContent?.isPty ?? existing?.isPty,
		terminalCommandOutput: nextOutput ?? existing?.terminalCommandOutput,
		...(executionTarget ? { executionTarget } : {}),
	};
}

function getTerminalExecutionTarget(tc: ToolCallState): IChatTerminalToolInvocationData['executionTarget'] {
	const meta = readToolCallMeta(tc);
	const workingDirectory = meta['vscode.terminalWorkingDirectory'];
	const environment = meta['vscode.terminalEnvironment'];
	if (!workingDirectory && !environment) {
		return undefined;
	}
	return {
		...(workingDirectory ? { workingDirectory } : {}),
		...(environment ? { environment } : {}),
	};
}

function getToolInputOutputDetails(tc: ToolCallState, isError: boolean, errorString: string | undefined, includeMcpOutput: boolean, connectionAuthority: string): IToolResultInputOutputDetails | undefined {
	const toolInput = tc.status === ToolCallStatus.Streaming ? undefined : getInlineToolInput(tc.toolInput);
	const isImageGeneration = isImageGenerationTool(tc);
	const output: IToolResultInputOutputDetails['output'] = [];
	if (tc.status === ToolCallStatus.Completed || tc.status === ToolCallStatus.Running) {
		for (const block of tc.content ?? []) {
			switch (block.type) {
				case ToolResultContentType.Text:
					output.push({
						type: 'embed',
						value: block.text,
						isText: true,
						mimeType: block.text.trimStart().startsWith('{') ? 'application/json' : Mimes.text,
					});
					break;
				case ToolResultContentType.EmbeddedResource:
					output.push({ type: 'embed', value: block.data, mimeType: block.contentType });
					break;
				case ToolResultContentType.Resource:
					output.push({ type: 'ref', uri: wrapResourceUri(block.uri, connectionAuthority), mimeType: block.contentType });
					break;
			}
		}
	}

	if (output.length === 0 && errorString && (toolInput || isImageGeneration)) {
		output.push({ type: 'embed', value: errorString, isText: true, mimeType: 'text/plain' });
	}

	if (!toolInput && !includeMcpOutput && (!isImageGeneration || output.length === 0)) {
		return undefined;
	}

	return {
		input: toolInput ?? '',
		inputLanguage: 'json',
		output,
		isError,
		mcpOutput: includeMcpOutput ? toMcpCallToolResult(tc, isError, connectionAuthority) : undefined,
	};
}

/**
 * Reconstructs an {@link MCP.CallToolResult} for the MCP App's `ui/notifications/tool-result`.
 * Translates AHP content blocks into MCP content blocks and preserves the structured result object.
 */
function toMcpCallToolResult(tc: ToolCallState, isError: boolean, connectionAuthority: string): MCP.CallToolResult | undefined {
	if (tc.status !== ToolCallStatus.Completed && tc.status !== ToolCallStatus.Running) {
		return undefined;
	}
	const content: MCP.ContentBlock[] = [];
	for (const block of tc.content ?? []) {
		const mcpBlock = toMcpContentBlock(block, connectionAuthority);
		if (mcpBlock) {
			content.push(mcpBlock);
		}
	}
	const structuredContent = tc.status === ToolCallStatus.Completed ? tc.structuredContent : undefined;
	const resultMeta = tc.status === ToolCallStatus.Completed ? tc.resultMetadata : undefined;
	if (content.length === 0 && structuredContent === undefined && resultMeta === undefined && !isError) {
		return undefined;
	}
	return { content, ...(structuredContent !== undefined ? { structuredContent } : {}), ...(resultMeta !== undefined ? { _meta: resultMeta } : {}), isError: isError || undefined };
}

function toMcpContentBlock(block: ToolResultContent, connectionAuthority: string): MCP.ContentBlock | undefined {
	switch (block.type) {
		case ToolResultContentType.Text:
			return { type: 'text', text: block.text };
		case ToolResultContentType.EmbeddedResource: {
			if (block.contentType.startsWith('image/')) {
				return { type: 'image', data: block.data, mimeType: block.contentType };
			}
			if (block.contentType.startsWith('audio/')) {
				return { type: 'audio', data: block.data, mimeType: block.contentType };
			}
			return {
				type: 'resource',
				resource: {
					uri: `data:${block.contentType};base64,${block.data}`,
					mimeType: block.contentType,
					blob: block.data,
				},
			};
		}
		case ToolResultContentType.Resource: {
			const wrapped = wrapResourceUri(block.uri, connectionAuthority);
			return {
				type: 'resource_link',
				name: basename(wrapped) || wrapped.toString(),
				uri: wrapped.toString(),
				mimeType: block.contentType,
			};
		}
		default:
			return undefined;
	}
}

/** Routes tool-result content references through `resourceRead`, without requiring filesystem resolution. */
function wrapResourceUri(uri: string, connectionAuthority: string): URI {
	return toAgentHostContentUri(URI.parse(uri), connectionAuthority);
}

function getToolErrorString(tc: ToolCallState): string | undefined {
	if (tc.status === ToolCallStatus.Completed) {
		return tc.error?.message;
	}
	if (tc.status === ToolCallStatus.Cancelled) {
		return typeof tc.reasonMessage === 'string' ? tc.reasonMessage : tc.reasonMessage?.markdown;
	}
	return undefined;
}

/**
 * Builds the `sessionCreated` tool-specific data for a completed, successful
 * session-coordination tool call by recovering its open-session link.
 */
function buildSessionTargetToolData(tc: ToolCallState): IChatSessionTargetData | undefined {
	if (tc.status !== ToolCallStatus.Completed || !tc.success) {
		return undefined;
	}
	const isSend = isSendMessageTool(tc.toolName);
	if (!isCreateSessionTool(tc.toolName) && !isCreateChatTool(tc.toolName) && !isSend) {
		return undefined;
	}
	const output = getToolOutputText(tc);
	const match = output?.match(/agent-host-session:\/\/[^\s)<>;"']+/);
	const openLink = match?.[0];
	const backend = openLink ? parseOpenSessionLinkUri(openLink) : undefined;
	if (!openLink || !backend) {
		return undefined;
	}
	const fullTitle = createSessionTitleFromArgs(getInlineToolInput(tc.toolInput)) ?? (backend.path.replace(/^\//, '') || backend.toString());
	const label = fullTitle.length > 60 ? `${fullTitle.slice(0, 57)}…` : fullTitle;
	// A chat-scoped link shows the conversation icon; a session-scoped link shows the agent icon.
	const isChat = isCreateChatTool(tc.toolName)
		|| ((isCreateSessionTool(tc.toolName) || isSend) && !!parseOpenSessionLinkChatId(openLink));
	return { kind: 'sessionCreated', openLink, label, fullTitle, ...(isChat ? { isChat: true } : {}) };
}

function isImageGenerationTool(tc: ToolCallState): boolean {
	return imageGenerationToolNames.has(tc.toolName) || readImageGenerationToolMetadata(tc) !== undefined;
}

function buildGeneratedImageToolData(tc: ToolCallState): IChatGeneratedImageData | undefined {
	if (tc.status !== ToolCallStatus.Completed || !tc.success || !isImageGenerationTool(tc)) {
		return undefined;
	}
	const hasImage = tc.content?.some(block =>
		block.type === ToolResultContentType.EmbeddedResource
			? block.contentType.startsWith('image/') && block.data.length > 0
			: block.type === ToolResultContentType.Resource && block.contentType?.startsWith('image/') && block.uri.length > 0);
	const durationMs = readToolCallMeta(tc)['vscode.toolCallDurationMs'];
	const imageGeneration = readImageGenerationToolMetadata(tc);
	return hasImage ? { kind: 'generatedImage', ...(durationMs !== undefined ? { durationMs } : {}), ...(imageGeneration?.usage ? { imageGeneration } : {}) } : undefined;
}

function buildImageGenerationInputData(tc: ToolCallState): IChatToolInputInvocationData | undefined {
	const imageGeneration = readImageGenerationToolMetadata(tc);
	if (!isImageGenerationTool(tc)) {
		return undefined;
	}
	return {
		kind: 'input',
		rawInput: tc.status === ToolCallStatus.Streaming ? tc.partialInput : getInlineToolInput(tc.toolInput),
		editable: false,
		imageGeneration: imageGeneration ?? {},
	};
}

function buildAutomationConfiguredToolData(tc: ToolCallState): IChatAutomationConfiguredData | undefined {
	if (tc.status !== ToolCallStatus.Completed || !tc.success || tc.toolName !== ConfigureAutomationToolReferenceName) {
		return undefined;
	}
	const output = getToolOutputText(tc);
	if (!output) {
		return undefined;
	}
	try {
		const parsed = JSON.parse(output) as { status?: unknown; automation?: { id?: unknown; name?: unknown } };
		const operation = parsed.status === 'created' || parsed.status === 'updated' ? parsed.status : undefined;
		if (!operation || typeof parsed.automation?.id !== 'string' || typeof parsed.automation.name !== 'string') {
			return undefined;
		}
		return {
			kind: 'automationConfigured',
			automationId: parsed.automation.id,
			automationName: parsed.automation.name,
			operation,
		};
	} catch {
		return undefined;
	}
}

function modelComparisonReference(tc: ToolCallState): IMarkdownString | undefined {
	if (tc.status !== ToolCallStatus.Completed || !tc.success
		|| tc.toolName !== 'createModelComparison' && tc.toolName !== 'vscode_createModelComparison') {
		return undefined;
	}
	const output = getToolOutputText(tc);
	if (!output) {
		return undefined;
	}
	let parsed: { comparisonId?: unknown } | null;
	try {
		parsed = JSON.parse(output);
	} catch (error) {
		if (error instanceof SyntaxError) {
			return undefined;
		}
		throw error;
	}
	if (typeof parsed?.comparisonId !== 'string' || !parsed.comparisonId) {
		return undefined;
	}
	return withCommandLink(
		localize('agentHost.modelComparison.started', "Started model comparison."),
		OPEN_SESSION_COMPARISON_COMMAND_ID,
		[parsed.comparisonId],
		localize('agentHost.modelComparison.open', "Open Comparison"),
	);
}

/**
 * Derives a title for the "Open Session" button from a session tool's arguments —
 * the `prompt` (create_session/create_chat) or `message` (send_message) it was
 * started with, trimmed to one line.
 */
function createSessionTitleFromArgs(toolInput: string | undefined): string | undefined {
	if (!toolInput) {
		return undefined;
	}
	try {
		const args = JSON.parse(toolInput) as { prompt?: unknown; message?: unknown };
		const text = typeof args.prompt === 'string' ? args.prompt : (typeof args.message === 'string' ? args.message : undefined);
		if (text === undefined) {
			return undefined;
		}
		const firstLine = text.trim().split('\n')[0].trim();
		if (!firstLine) {
			return undefined;
		}
		return firstLine;
	} catch {
		return undefined;
	}
}

function toolCallMcpServerName(tc: ToolCallState): string | undefined {
	const meta = readToolCallMeta(tc);
	return (meta['vscode.mcpServerDisplayName'] ?? meta.mcpServerName)?.trim() || undefined;
}

function isMcpToolCall(tc: ToolCallState): boolean {
	return tc.contributor?.kind === ToolCallContributorKind.MCP || !!toolCallMcpServerName(tc);
}

function updateMcpToolInvocationSource(invocation: ChatToolInvocation, tc: ToolCallState): void {
	if (isMcpToolCall(tc)) {
		invocation.source = ToolDataSource.AgentHostMcp;
		invocation.updateIcon(Codicon.mcp);
	}
}

function toolCallOriginMessage(tc: ToolCallState): string | undefined {
	const serverName = toolCallMcpServerName(tc);
	const origin = serverName ? localize('agentHost.mcpServer.origin', "{0} (MCP Server)", serverName) : undefined;
	// A hook's own reason stays visible beside the collapsed row. A failed hook gave none; its title names the hook.
	const denial = getToolCallHookDenial(tc);
	const reason = denial && !denial.source ? getToolErrorString(tc)?.trim() : undefined;
	if (!reason) {
		return origin;
	}
	return origin ? localize('agentHost.toolOriginAndHookReason', "{0} · {1}", origin, reason) : reason;
}

/** The hook the host attributed a failed call's denial to, if any. */
function getToolCallHookDenial(tc: ToolCallState): IToolCallHookDenialMeta | undefined {
	return tc.status === ToolCallStatus.Completed && !tc.success ? readToolCallMeta(tc)['vscode.deniedByHook'] : undefined;
}

/**
 * Past-tense title for a call a hook denied, in place of a generic failure. Terminal calls are left out:
 * their row shows the denial in place of the command's output.
 */
function hookDenialPastTenseMessage(tc: ToolCallState, isTerminal: boolean): IMarkdownString | undefined {
	const denial = getToolCallHookDenial(tc);
	if (!denial || isTerminal) {
		return undefined;
	}
	const hook = getCopilotHookLabel(denial.hookType) ?? denial.hookType;
	const message = denial.source
		? localize('agentHost.toolBlockedByFailedHook', "\"{0}\" blocked because {1} hook {2} failed", tc.displayName, hook, denial.source)
		: localize('agentHost.toolBlockedByHook', "\"{0}\" blocked by {1} hook", tc.displayName, hook);
	// The hook source and the tool name are not Markdown.
	return new MarkdownString().appendText(message);
}

function completedToolCallConfirmedReason(tc: ICompletedToolCall): NonNullable<IChatToolInvocationSerialized['isConfirmed']> {
	if (tc.status === ToolCallStatus.Completed) {
		return { type: ToolConfirmKind.ConfirmationNotNeeded };
	}

	return { type: tc.reason === ToolCallCancellationReason.Skipped ? ToolConfirmKind.Skipped : ToolConfirmKind.Denied };
}

function getImageGenerationTerminalMessage(tc: ToolCallState): string | undefined {
	const imageModel = readImageGenerationToolMetadata(tc)?.requestedModel;
	if (!isImageGenerationTool(tc)) {
		return undefined;
	}
	if (tc.status === ToolCallStatus.Cancelled) {
		return localize('imageGenerationCancelled', "Image generation cancelled");
	}
	if (tc.status === ToolCallStatus.Completed && !tc.success) {
		return localize('imageGenerationFailed', "Generated image failed");
	}
	if (tc.status === ToolCallStatus.Completed && imageModel) {
		return localize('imageGenerationModelCompleted', "Generated image with {0}", imageModel.name ?? imageModel.id);
	}
	return undefined;
}

/**
 * Converts a completed tool call from the protocol state into a serialized
 * tool invocation suitable for history replay.
 */
export function completedToolCallToSerialized(tc: ICompletedToolCall, subAgentInvocationId: string | undefined, sessionResource: URI, connectionAuthority: string, resourceUris: IAgentHostResourceUriMapper = createAgentHostResourceUriMapper(connectionAuthority)): IChatToolInvocationSerialized {
	const isMcp = isMcpToolCall(tc);
	const isTerminal = isTerminalToolCall(tc);
	const isSuccess = tc.status === ToolCallStatus.Completed && tc.success;
	const imageTerminalMessage = getImageGenerationTerminalMessage(tc);
	const presentation = readToolCallPresentation(tc);
	let invocationMsg = imageTerminalMessage ?? stringOrMarkdownToString(presentation.invocationMessage, connectionAuthority) ?? tc.displayName;

	// Check for subagent content
	const subagentContent = tc.status === ToolCallStatus.Completed ? getToolSubagentContent(tc) : undefined;
	const fusionPhaseData = getToolKind(tc) === 'fusionPhase' ? getSubagentToolSpecificData(tc, sessionResource) : undefined;
	const isSubagent = subagentContent || isSubagentTool(tc) || fusionPhaseData;
	if (isSubagent && (tc.status === ToolCallStatus.Completed || fusionPhaseData)) {
		const resultText = tc.status === ToolCallStatus.Completed ? getToolOutputText(tc) : undefined;
		const pastTenseMsg = isSuccess
			? stringOrMarkdownToString(presentation.pastTenseMessage, connectionAuthority) ?? invocationMsg
			: invocationMsg;
		return {
			kind: 'toolInvocationSerialized',
			toolCallId: tc.toolCallId,
			toolId: tc.toolName,
			source: isMcp ? ToolDataSource.AgentHostMcp : ToolDataSource.Internal,
			icon: isMcp ? Codicon.mcp : undefined,
			invocationMessage: invocationMsg,
			originMessage: toolCallOriginMessage(tc),
			pastTenseMessage: hookDenialPastTenseMessage(tc, false) ?? pastTenseMsg,
			resultError: tc.status === ToolCallStatus.Completed && !tc.success ? getToolErrorString(tc) || true : undefined,
			isConfirmed: completedToolCallConfirmedReason(tc),
			isComplete: true,
			presentation: undefined,
			subAgentInvocationId: subAgentInvocationId,
			summary: getToolSummary(tc, resourceUris),
			toolSpecificData: fusionPhaseData ?? {
				kind: 'subagent',
				hasStarted: false,
				description: getSubagentTaskDescription(tc) ?? tc.displayName,
				...(subagentContent?.title ? { agentDisplayName: subagentContent.title } : {}),
				agentName: subagentContent?.agentName ?? getSubagentAgentName(tc),
				result: resultText,
				chatResource: getSubagentChatResource(tc, subagentContent),
				isChatAvailable: false,
			},
		};
	}

	let toolSpecificData: IChatTerminalToolInvocationData | IChatSearchToolInvocationData | IChatToolInputInvocationData | IChatSessionTargetData | IChatGeneratedImageData | IChatAutomationConfiguredData | undefined;
	if (isTerminal) {
		toolSpecificData = {
			...buildTerminalToolSpecificData(tc, sessionResource),
			terminalCommandState: getTerminalCommandState(tc, isSuccess),
		};
	} else if (getToolKind(tc) === 'search') {
		toolSpecificData = { kind: 'search' };
	} else {
		toolSpecificData = buildSessionTargetToolData(tc) ?? buildGeneratedImageToolData(tc) ?? buildAutomationConfiguredToolData(tc) ?? buildImageGenerationInputData(tc);
		if (!toolSpecificData) {
			toolSpecificData = buildMcpAppToolInputData(tc, connectionAuthority);
		}
	}

	let pastTenseMsg = imageTerminalMessage ?? (isSuccess
		? stringOrMarkdownToString(presentation.pastTenseMessage, connectionAuthority) ?? invocationMsg
		: invocationMsg);
	pastTenseMsg = modelComparisonReference(tc) ?? pastTenseMsg;
	// Tools that render a bespoke, client-authored message override both the
	// invocation and past-tense text here. Add new per-tool cases alongside.
	if (isAddCommentTool(tc.toolName)) {
		const ref = addCommentReference(tc, resourceUris);
		if (ref) {
			invocationMsg = ref;
			pastTenseMsg = ref;
		}
	}
	// Raw input and output would repeat the response text shown in place of the call.
	const responseMarkdown = toolCallToResponseMarkdown(tc, subAgentInvocationId, resourceUris);
	const resultDetails = !responseMarkdown
		&& (!toolSpecificData || toolSpecificData.kind === 'generatedImage' || toolSpecificData.kind === 'input' && (toolSpecificData.mcpAppData || toolSpecificData.imageGeneration))
		&& (tc.status !== ToolCallStatus.Completed || getToolFileEdits(tc).length === 0)
		? getToolInputOutputDetails(tc, !isSuccess, getToolErrorString(tc), !!(toolSpecificData?.kind === 'input' && toolSpecificData.mcpAppData), connectionAuthority)
		: undefined;
	const summary = getToolSummary(tc, resourceUris);

	return {
		kind: 'toolInvocationSerialized',
		toolCallId: tc.toolCallId,
		toolId: tc.toolName,
		source: isMcp ? ToolDataSource.AgentHostMcp : ToolDataSource.Internal,
		icon: isMcp ? Codicon.mcp : undefined,
		invocationMessage: invocationMsg,
		originMessage: toolCallOriginMessage(tc),
		pastTenseMessage: isTerminal ? undefined : hookDenialPastTenseMessage(tc, false) ?? pastTenseMsg,
		isConfirmed: completedToolCallConfirmedReason(tc),
		isComplete: true,
		presentation: shouldHideAutomaticTitleRename(tc) || responseMarkdown
			? ToolInvocationPresentation.Hidden
			: shouldHideCompletedAgentHostAskUserTool(tc) ? ToolInvocationPresentation.HiddenAfterComplete : undefined,
		subAgentInvocationId: subAgentInvocationId,
		summary,
		toolSpecificData,
		resultDetails,
		resultError: tc.status === ToolCallStatus.Completed && !tc.success ? getToolErrorString(tc) || true : undefined,
	};
}

/**
 * Builds per-file edit pills with protocol diff metadata and connection-scoped resource URIs.
 * An optional root subagent id keeps child edits out of the parent's own content flow.
 */
export function completedToolCallToEditParts(tc: ICompletedToolCall, connectionAuthority: string, subAgentInvocationId?: string): IChatExternalEdit[] {
	if (tc.status !== ToolCallStatus.Completed) {
		return [];
	}
	const fileEdits = getToolFileEdits(tc);
	if (fileEdits.length === 0) {
		return [];
	}
	const parts: IChatExternalEdit[] = [];
	for (const edit of fileEdits) {
		const part = fileEditToExternalEdit(edit, tc.toolCallId, connectionAuthority);
		if (part) {
			if (subAgentInvocationId !== undefined) {
				part.subAgentInvocationId = subAgentInvocationId;
			}
			parts.push(part);
		}
	}
	return parts;
}

/**
 * Translates a single protocol {@link FileEdit} record into the
 * {@link IChatExternalEdit} progress part rendered as an edit pill. All
 * URIs are wrapped through {@link toAgentHostUri} so that remote-resource
 * lookups resolve through the agent host file system provider.
 */
function fileEditToExternalEdit(edit: FileEdit, undoStopId: string, connectionAuthority: string): IChatExternalEdit | undefined {
	const normalized = normalizeFileEdit(edit);
	if (!normalized) {
		return undefined;
	}
	const diff = edit.diff && (edit.diff.added !== undefined || edit.diff.removed !== undefined)
		? { added: edit.diff.added ?? 0, removed: edit.diff.removed ?? 0 }
		: undefined;
	return {
		kind: 'externalEdit',
		// eslint-disable-next-line local/code-agent-host-uri-mapping -- TODO(agent-host-uri): external edit identities need the owning connection mapper threaded into this helper
		uri: toAgentHostUri(normalized.resource, connectionAuthority),
		editKind: normalized.kind as ChatExternalEditKind,
		// eslint-disable-next-line local/code-agent-host-uri-mapping -- TODO(agent-host-uri): renamed file identities need the owning connection mapper threaded into this helper
		originalUri: normalized.kind === FileEditKind.Rename && normalized.beforeUri ? toAgentHostUri(normalized.beforeUri, connectionAuthority) : undefined,
		beforeContentUri: normalized.beforeContentUri ? toAgentHostContentUri(normalized.beforeContentUri, connectionAuthority, normalized.beforeUri) : undefined,
		afterContentUri: normalized.afterContentUri ? toAgentHostContentUri(normalized.afterContentUri, connectionAuthority, normalized.afterUri) : undefined,
		diff,
		undoStopId,
	};
}

/**
 * Creates a live {@link ChatToolInvocation} from the protocol's tool-call
 * state. Used during active turns to represent running tool calls in the UI.
 */
/**
 * URI schemes that should NOT be rewritten when they appear inside markdown
 * links received from a remote agent host. These are links that are
 * meaningful outside the agent host's workspace (e.g. web links, VS Code
 * commands) or are already wrapped in the agent-host scheme.
 */
const EXTERNAL_LINK_SCHEMES: ReadonlySet<string> = new Set([
	'http',
	'https',
	'mailto',
	'ws',
	'wss',
	'ftp',
	'ftps',
	'data',
	'blob',
	'javascript',
	'command',
	'vscode',
	'vscode-insiders',
	Schemas.vscodeBrowser,
	'copilot-skill',
	product.urlProtocol,
	AGENT_HOST_SCHEME,
	AGENT_HOST_SESSION_LINK_SCHEME,
	AHP_CHAT_SCHEME,
]);

/**
 * Rewrites inline markdown link URIs so that non-external schemes are wrapped
 * in the `vscode-agent-host://` scheme, mirroring {@link toAgentHostUri}.
 * This allows links in markdown content streamed from a remote agent host
 * (e.g. `file:///...` or `agenthost-content:///...`) to resolve correctly on
 * the client through the agent host filesystem provider.
 *
 * Links with external schemes (http, https, mailto, command, etc.) and
 * relative/anchor-only links without a scheme are preserved as-is. The
 * markdown is parsed with marked and each `link` / `image` token is
 * rewritten individually, so link-looking text inside code spans or fenced
 * code blocks is untouched (marked emits those as `code`/`codespan` tokens
 * with no nested link tokens).
 */
export function rewriteMarkdownLinks(markdown: string, connectionAuthority: string): string {
	return rewriteMarkdownSource(markdown, {
		rewriteLink: token => rewriteLinkTokenRaw(token, connectionAuthority),
	});
}

/**
 * Computes the rewritten `raw` string for a single link or image token,
 * or returns `undefined` if the token should be left alone (external
 * scheme or unparseable URI).
 *
 * The output collapses to the canonical inline form `[](newHref)` (or
 * `![](newHref)` for images) — the chat renderer has richer handling for
 * empty-text agent-host links (rendering them as a file widget), so
 * preserving the original label isn't useful for most links. The one
 * exception is skill links (URIs whose basename is `SKILL.md`), where the
 * skill name is preserved as the label so the skill pill renderer can
 * display it instead of the always-identical `SKILL.md` basename. This
 * also means autolinks (`<url>`) and reference-style links
 * (`[text][ref]`) are normalized into the inline form.
 */
function rewriteLinkTokenRaw(token: Tokens.Link | Tokens.Image, connectionAuthority: string): string | undefined {
	let parsed: URI;
	try {
		parsed = URI.parse(token.href, true);
	} catch {
		return undefined;
	}
	const scheme = parsed.scheme.toLowerCase();
	if (!scheme || EXTERNAL_LINK_SCHEMES.has(scheme)) {
		return undefined;
	}
	// eslint-disable-next-line local/code-agent-host-uri-mapping -- TODO(agent-host-uri): markdown file links use authority-only wrapping instead of the owning connection mapper
	let agentHostUri = toAgentHostUri(parsed, connectionAuthority);
	const isSkill = isSkillFileUri(parsed);
	// VS-Code-specific: links pointing at a `SKILL.md` file are rendered as a
	// rich skill pill rather than a plain markdown link. The chat renderer's
	// inline anchor widget keys off the `vscodeLinkType` query parameter (see
	// `chatInlineAnchorWidget.ts`), so we tag the URI here on the client side
	// rather than at the agent host. We do this whether or not the link came
	// in pre-tagged so older sessions and other agent providers also benefit.
	if (isSkill && !agentHostUri.query.includes('vscodeLinkType=')) {
		const existing = agentHostUri.query;
		agentHostUri = agentHostUri.with({ query: existing ? `${existing}&vscodeLinkType=skill` : 'vscodeLinkType=skill' });
	}
	const prefix = token.type === 'image' ? '![' : '[';
	// Preserve the label for skill links (so the skill pill renderer can show
	// the skill name) and for image alt text (accessibility — the inline
	// anchor widget only applies to links, not images). For all other
	// agent-host links, leave the text empty so the chat renderer's inline
	// anchor widget takes over with its rich file-widget rendering.
	// Escape only the characters that would break out of markdown link text
	// syntax (`\` and `]`); a full markdown escape would leave visible
	// backslashes in the skill pill which extracts text without re-parsing.
	const text = isSkill || token.type === 'image' ? escapeMarkdownLinkLabel(token.text ?? '') : '';
	return `${prefix}${text}](${agentHostUri.toString()})`;
}

/**
 * Returns true when the URI's basename is `SKILL.md` (case-insensitive).
 * Used to tag skill links so the chat renderer shows the rich skill pill
 * instead of a plain markdown anchor.
 */
function isSkillFileUri(uri: URI): boolean {
	const name = basename(uri);
	return name.toLowerCase() === 'skill.md';
}

/**
 * Wraps a raw markdown string into an {@link IMarkdownString}, rewriting
 * link URIs through {@link rewriteMarkdownLinks} when a connection authority
 * is provided.
 */
export function rawMarkdownToString(content: string, connectionAuthority: string): MarkdownString {
	const rewritten = connectionAuthority ? rewriteMarkdownLinks(content, connectionAuthority) : content;
	return new MarkdownString(rewritten);
}

function parseAbsoluteFileLinkTarget(href: string): URI | undefined {
	const fragmentIndex = href.indexOf('#');
	const rawPath = fragmentIndex >= 0 ? href.substring(0, fragmentIndex) : href;
	if (rawPath.includes('?')) {
		return undefined;
	}

	const existingFragment = fragmentIndex >= 0 ? href.substring(fragmentIndex + 1) : '';
	const parsedPath = existingFragment ? { path: rawPath } : parseFileLocation(rawPath);
	let decodedPath: string;
	try {
		decodedPath = decodeURIComponent(parsedPath.path);
	} catch {
		return undefined;
	}

	const absolutePath = decodedPath;
	const isWindowsPath = win32.isAbsolute(absolutePath);
	if (!posix.isAbsolute(absolutePath) && !isWindowsPath) {
		return undefined;
	}

	const selectionFragment = formatLocationFragment(parsedPath);
	const normalizedPath = isWindowsPath ? absolutePath.replaceAll('\\', '/') : absolutePath;
	return URI.file(normalizedPath).with({ fragment: existingFragment || selectionFragment });
}

interface IFileLocation {
	readonly path: string;
	readonly line?: number;
	readonly column?: number;
}

function parseFileLocation(path: string): IFileLocation {
	const match = /^(?<path>.+?):(?<line>[1-9]\d*)(?::(?<column>[1-9]\d*))?$/.exec(path);
	if (!match?.groups) {
		return { path };
	}
	const line = Number(match.groups.line);
	const column = match.groups.column ? Number(match.groups.column) : undefined;
	if (
		!Number.isSafeInteger(line)
		|| column !== undefined && !Number.isSafeInteger(column)
	) {
		return { path };
	}
	return { path: match.groups.path, line, column };
}

function formatLocationFragment(location: IFileLocation): string {
	if (location.line === undefined) {
		return '';
	}
	return `L${location.line}${location.column !== undefined && location.column !== 1 ? `,${location.column}` : ''}`;
}

function normalizeFileUriSelection(uri: URI, href: string): URI {
	if (uri.scheme.toLowerCase() !== Schemas.file || uri.query || uri.fragment) {
		return uri;
	}
	const parsedPath = parseFileLocation(href);
	if (parsedPath.line === undefined) {
		return uri;
	}
	const fragment = formatLocationFragment(parsedPath);
	const suffixLength = href.length - parsedPath.path.length;
	return uri.with({ path: uri.path.substring(0, uri.path.length - suffixLength), fragment });
}

/** Wraps an absolute path or internal URI target for the owning Agent Host connection. */
export function rewriteAgentHostLinkTarget(href: string, connectionAuthority: string, resourceUris: IAgentHostResourceUriMapper = createAgentHostResourceUriMapper(connectionAuthority), baseUri?: URI): string {
	let parsed = parseAbsoluteFileLinkTarget(href);
	if (!parsed) {
		try {
			parsed = URI.parse(href, true);
		} catch {
			if (!baseUri || href.startsWith('#')) {
				return href;
			}
			try {
				const directory = baseUri.with({ path: baseUri.path.endsWith('/') ? baseUri.path : `${baseUri.path}/` });
				parsed = URI.parse(new URL(href, directory.toString()).href);
			} catch {
				return href;
			}
		}
		const scheme = parsed.scheme.toLowerCase();
		if (!scheme || EXTERNAL_LINK_SCHEMES.has(scheme)) {
			return href;
		}
		parsed = normalizeFileUriSelection(parsed.with({ scheme }), href);
		if (!parsed.path.startsWith('/')) {
			return href;
		}
	}

	const linkParams = new URLSearchParams(parsed.query);
	const linkType = linkParams.get('vscodeLinkType');
	if (linkType) {
		linkParams.delete('vscodeLinkType');
		parsed = parsed.with({ query: linkParams.toString() });
	}

	let agentHostUri: URI;
	try {
		agentHostUri = resourceUris.fromAgentHost(parsed);
		if (parsed.scheme !== Schemas.file && isEqual(agentHostUri, parsed)) {
			// eslint-disable-next-line local/code-agent-host-uri-mapping -- wraps non-file host filesystem/content links left unchanged by the connection mapper
			agentHostUri = toAgentHostUri(parsed, connectionAuthority);
		}
	} catch {
		return href;
	}
	if (linkType) {
		const params = new URLSearchParams(agentHostUri.query);
		params.set('vscodeLinkType', linkType);
		agentHostUri = agentHostUri.with({ query: params.toString() });
	} else if (isSkillFileUri(parsed) && !agentHostUri.query.includes('vscodeLinkType=')) {
		const existing = agentHostUri.query;
		agentHostUri = agentHostUri.with({ query: existing ? `${existing}&vscodeLinkType=skill` : 'vscodeLinkType=skill' });
	}
	return agentHostUri.toString();
}

/**
 * Converts a protocol `StringOrMarkdown` value to a chat-layer `IMarkdownString`.
 *
 * When `connectionAuthority` is provided, markdown link URIs are rewritten
 * through {@link rewriteMarkdownLinks} so that remote resources resolve
 * through the agent host filesystem provider.
 */
export function stringOrMarkdownToString(value: StringOrMarkdown, connectionAuthority: string): string | IMarkdownString;
export function stringOrMarkdownToString(value: StringOrMarkdown | undefined, connectionAuthority: string): string | IMarkdownString | undefined;
export function stringOrMarkdownToString(value: StringOrMarkdown | undefined, connectionAuthority: string): string | IMarkdownString | undefined {
	if (value === undefined) {
		return undefined;
	}
	if (typeof value === 'string') {
		return value;
	}
	return rawMarkdownToString(value.markdown, connectionAuthority);
}

/**
 * Number of comment-body characters shown inline in the {@link addCommentReference}
 * pill before it is truncated with an ellipsis.
 */
const ADD_COMMENT_PREVIEW_LENGTH = 40;

/**
 * Builds the inline preview of an `addComment` comment body: whitespace is
 * collapsed to single spaces and the text is truncated to
 * {@link ADD_COMMENT_PREVIEW_LENGTH} characters with a trailing ellipsis.
 */
function addCommentPreview(text: string): string {
	const singleLine = text.replace(/\s+/g, ' ').trim();
	return singleLine.length > ADD_COMMENT_PREVIEW_LENGTH
		? `${singleLine.slice(0, ADD_COMMENT_PREVIEW_LENGTH)}…`
		: singleLine;
}

/** Whether {@link value} is a positive 1-based line/column coordinate. */
function isPositiveInteger(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

/**
 * Whether {@link value} is a valid 1-based editor range: every coordinate must
 * be an integer >= 1, since the range is later used for editor selection and
 * reveal. Invalid input is treated as unparseable so the UI falls back to the
 * server-authored message.
 */
function isOneBasedRange(value: unknown): value is IRange {
	const range = value as IRange | undefined;
	return !!range && typeof range === 'object'
		&& isPositiveInteger(range.startLineNumber)
		&& isPositiveInteger(range.startColumn)
		&& isPositiveInteger(range.endLineNumber)
		&& isPositiveInteger(range.endColumn);
}

/**
 * Builds a rich, clickable reference for the agent host `addComment` feedback
 * tool call — the tool name and the first
 * {@link ADD_COMMENT_PREVIEW_LENGTH} characters of the comment body in quotes.
 * Clicking it runs {@link AgentFeedbackReviewCommandId.RevealAt} to open the
 * file and reveal the comment (agent feedback) in the editor.
 *
 * Only call this for the `addComment` tool (gate call sites with
 * {@link isAddCommentTool}). Returns `undefined` when the arguments can't be
 * parsed, so the caller falls back to the server-authored message.
 */
function addCommentReference(tc: ToolCallState, resourceUris: IAgentHostResourceUriMapper): IMarkdownString | undefined {
	// `toolInput` is absent while parameters are still streaming; every other
	// state carries it (see `ToolCallParameterFields`).
	if (tc.status === ToolCallStatus.Streaming || !tc.toolInput) {
		return undefined;
	}
	const toolInput = getInlineToolInput(tc.toolInput);
	if (!toolInput) {
		return undefined;
	}
	let args: { resourceUri?: unknown; range?: unknown; text?: unknown };
	try {
		args = JSON.parse(toolInput);
	} catch {
		return undefined;
	}
	if (typeof args.resourceUri !== 'string' || typeof args.text !== 'string' || !isOneBasedRange(args.range)) {
		return undefined;
	}
	const preview = escapeIcons(escapeMarkdownLinkLabel(addCommentPreview(args.text)));
	// The command resolves the owning session from the file resource, so the
	// link only needs the resource and range (both known here).
	const resource = resourceUris.fromAgentHost(URI.parse(args.resourceUri));
	const commandArgs = encodeURIComponent(JSON.stringify([resource.toString(), args.range]));
	const link = `command:${AgentFeedbackReviewCommandId.RevealAt}?${commandArgs}`;
	return new MarkdownString(`[addComment "${preview}"](${link})`, {
		isTrusted: { enabledCommands: [AgentFeedbackReviewCommandId.RevealAt] },
		supportThemeIcons: true,
	});
}

/**
 * Creates a live {@link ChatToolInvocation} from the protocol's tool-call
 * state. Used during active turns to represent running tool calls in the UI.
 *
 * @param connectionAuthority Sanitized connection identifier used when
 *   wrapping remote file URIs into `vscode-agent-host:` URIs. Omit to skip
 *   URI wrapping (e.g. in tests that don't exercise the confirmation UI).
 */
export function toolCallStateToInvocation(tc: ToolCallState, subAgentInvocationId: string | undefined, sessionResource: URI, connectionAuthority: string, mcpServerAuthority = sessionResource.authority, options?: IAgentHostToolInvocationOptions, resourceUris: IAgentHostResourceUriMapper = createAgentHostResourceUriMapper(connectionAuthority), mcpServerName?: string): ChatToolInvocation {
	const isMcp = isMcpToolCall(tc);
	const toolData: IToolData = {
		id: tc.toolName,
		source: isMcp ? ToolDataSource.AgentHostMcp : ToolDataSource.Internal,
		icon: isMcp ? Codicon.mcp : undefined,
		displayName: tc.displayName,
		modelDescription: tc.toolName,
	};
	const subagentData = getSubagentToolSpecificData(tc, sessionResource);

	if (tc.contributor?.kind === ToolCallContributorKind.Client && options && tc.contributor.clientId !== options.currentClientId) {
		const invocation = new ChatToolInvocation(undefined, toolData, tc.toolCallId, subAgentInvocationId, undefined);
		invocation.invocationMessage = localize('agentHost.otherClientTool.running', "Running {0} on another client...", tc.displayName);
		invocation.toolSpecificData = subagentData;
		invocation.otherClientToolCall = {
			cancel: () => options.cancelOtherClientToolCall(tc),
		};
		return invocation;
	}

	if (tc.status === ToolCallStatus.PendingConfirmation) {
		// Tool needs confirmation — create with confirmation messages.
		// (Subagent-spawning tools never reach this state in production: the
		// Copilot SDK's `task` tool doesn't request permission, and the event
		// mapper auto-emits `tool_ready` with `confirmed: NotNeeded` paired
		// with `tool_start`. So no special-case for subagents is needed here.)
		const confirmationMessages = toolCallConfirmationMessages(tc, connectionAuthority);

		let toolSpecificData: IChatTerminalToolInvocationData | IChatToolInputInvocationData | IChatModifiedFilesConfirmationData | IChatAgentFeedbackReviewConfirmationData | undefined;
		const pendingEdits = tc.edits?.items;
		if (isViewUnreviewedCommentsTool(tc.toolName)) {
			// The agent host surfaces this server tool as a confirmation (it is
			// excluded from auto-approve). Render a custom confirmation that lets
			// the user pick which unreviewed comments to reveal; the renderer
			// fetches the comments and applies the selection via feedback
			// commands, so this layer carries only the button labels.
			toolSpecificData = {
				kind: 'agentFeedbackReviewConfirmation',
				options: [localize('agentFeedback.reveal', "Reveal Selected")],
			};
		} else if (pendingEdits?.length) {
			const wrapContent = (uri: URI, fileUri: URI) => connectionAuthority ? toAgentHostContentUri(uri, connectionAuthority, fileUri) : uri;
			const mapped = mapFileEdits(pendingEdits, tc.toolCallId);
			toolSpecificData = {
				kind: 'modifiedFilesConfirmation',
				options: ['Allow'],
				modifiedFiles: mapped.map(edit => {
					const resource = resourceUris.fromAgentHost(edit.resource);
					const originalResource = edit.originalResource ? resourceUris.fromAgentHost(edit.originalResource) : undefined;
					const modifiedContent = edit.afterContentUri ? wrapContent(edit.afterContentUri, edit.resource) : undefined;
					const originalContent = edit.beforeContentUri ? wrapContent(edit.beforeContentUri, edit.originalResource ?? edit.resource) : undefined;
					return {
						uri: resource,
						editKind: edit.kind as ChatExternalEditKind,
						originalUri: originalResource,
						modifiedContentUri: modifiedContent,
						originalContentUri: originalContent,
						insertions: edit.diff?.added,
						deletions: edit.diff?.removed,
						title: basename(edit.resource),
						description: edit.resource.path,
					};
				}),
			};
		} else if (getToolKind(tc) === 'terminal' && getInlineToolInput(tc.toolInput)) {
			toolSpecificData = buildTerminalToolSpecificData(tc, sessionResource);
		} else if (!hidesToolInput(tc)) {
			const toolInput = getInlineToolInput(tc.toolInput);
			if (toolInput) {
				let rawInput: unknown;
				try { rawInput = JSON.parse(toolInput); } catch { rawInput = { input: toolInput }; }
				// Read-only regardless of `tc.editable`: approving with an edited input means
				// sending it back as `chat/toolCallConfirmed.editedToolInput`, which this adapter
				// does not do, so an editable field would collect a change and then run the
				// command the agent originally proposed.
				toolSpecificData = { kind: 'input', rawInput, editable: false };
			}
		}

		return new ChatToolInvocation(
			{
				invocationMessage: stringOrMarkdownToString(readToolCallPresentation(tc).invocationMessage, connectionAuthority),
				originMessage: toolCallOriginMessage(tc),
				confirmationMessages,
				presentation: ToolInvocationPresentation.HiddenAfterComplete,
				toolSpecificData,
			},
			toolData,
			tc.toolCallId,
			subAgentInvocationId,
			undefined,
		);
	}

	const invocation = new ChatToolInvocation({ originMessage: toolCallOriginMessage(tc) }, toolData, tc.toolCallId, subAgentInvocationId, undefined);
	invocation.summary = getToolSummary(tc, resourceUris);
	invocation.invocationMessage = stringOrMarkdownToString(readToolCallPresentation(tc).invocationMessage, connectionAuthority) ?? tc.displayName;
	if (isAgentHostAskUserTool(tc.toolName)) {
		invocation.invocationMessage = localize('agentHost.askUser.waiting', "Waiting for answer...");
		invocation.presentation = ToolInvocationPresentation.HiddenAfterComplete;
	} else if (shouldHideAutomaticTitleRename(tc)) {
		invocation.presentation = ToolInvocationPresentation.Hidden;
	}
	if (tc.status === ToolCallStatus.AuthRequired) {
		invocation.setAuthenticationRequired(toolCallAuthenticationServer(tc, mcpServerAuthority, sessionResource, mcpServerName));
	}
	applyToolCallProgress(invocation, tc);

	// Tools that render a bespoke, client-authored invocation message override
	// the server text here. Add new per-tool cases alongside this branch.
	if (isAddCommentTool(tc.toolName)) {
		invocation.invocationMessage = addCommentReference(tc, resourceUris) ?? invocation.invocationMessage;
	}

	if (isTerminalToolCall(tc)) {
		// Set terminal toolSpecificData eagerly so the renderer shows a
		// terminal pill (expandable command + output area) from the start,
		// instead of falling back to the generic tool widget that only
		// surfaces the first line of the command via the invocation message.
		// For the SDK's built-in `bash`/`powershell` tools there's no
		// Terminal content block (they run outside AHP's terminal infra),
		// so the AHP-terminal fields (`terminalToolSessionId`,
		// `terminalCommandUri`) stay undefined — the renderer treats this
		// as a display-only terminal that still surfaces command + output.
		invocation.toolSpecificData = buildTerminalToolSpecificData(tc, sessionResource);
	} else if (subagentData) {
		// Subagent-spawning tool: set subagent toolSpecificData eagerly so the
		// renderer groups it correctly from the start (before child content
		// arrives). Agent metadata comes from `_meta` (set by the event
		// mapper from the tool's arguments) and is later refined by the
		// Subagent content block via `updateRunningToolSpecificData`.
		invocation.toolSpecificData = subagentData;
	} else if (getToolKind(tc) === 'search') {
		invocation.toolSpecificData = { kind: 'search' };
	} else if (tc.status !== ToolCallStatus.Streaming) {
		invocation.toolSpecificData = buildImageGenerationInputData(tc) ?? buildMcpAppToolInputData(tc, connectionAuthority);
	}

	return invocation;
}

export function toolCallConfirmationMessages(tc: ToolCallPendingConfirmationState, connectionAuthority: string): IToolConfirmationMessages {
	const presentation = readToolCallPresentation(tc);
	const riskAssessment = tc.riskAssessment;
	let approvalReason: IToolConfirmationMessages['approvalReason'];
	if (riskAssessment?.status === ToolCallRiskAssessmentStatus.Loading) {
		approvalReason = { status: 'loading' };
	} else if (riskAssessment?.status === ToolCallRiskAssessmentStatus.Complete) {
		approvalReason = {
			status: 'complete',
			explanation: stringOrMarkdownToString(riskAssessment.reason, connectionAuthority),
			safety: riskAssessment.safety,
		};
	}
	const meta = readToolCallMeta(tc);
	const assistedApprovalNotice = meta['vscode.assistedApprovalNotice'];
	return {
		title: isViewUnreviewedCommentsTool(tc.toolName)
			? localize('agentFeedback.reviewTitle', "Reveal unreviewed comments?")
			: stringOrMarkdownToString(presentation.confirmationTitle ?? tc.confirmationTitle, connectionAuthority) ?? tc.displayName,
		message: isViewUnreviewedCommentsTool(tc.toolName)
			? localize('agentFeedback.reviewMessage', "Choose which comments to reveal to the agent. Unchecked comments stay hidden.")
			: stringOrMarkdownToString(presentation.invocationMessage, connectionAuthority),
		approvalReason,
		...(assistedApprovalNotice ? { disclaimer: assistedApprovalNotice } : {}),
		...(tc.options ? { customOptions: tc.options } : {}),
		...(meta['vscode.assistedApprovalFeedbackAccepted'] ? {
			feedback: {
				label: localize('agentHost.assistedApprovalFeedback.label', "Help improve Assisted permissions (optional)"),
				placeholder: localize('agentHost.assistedApprovalFeedback.placeholder', "What should the approval system have understood?"),
				description: localize('agentHost.assistedApprovalFeedback.description', "Feedback is sent with your decision. It won't change the decision or teach Copilot a rule."),
			},
		} : {}),
	};
}

export function toolCallAuthenticationServer(tc: ToolCallState & { status: ToolCallStatus.AuthRequired }, sessionAuthority: string, backendSession: URI, name?: string): IChatMcpAuthenticationRequiredServer {
	const metadata = readToolCallMeta(tc);
	return {
		id: `${sessionAuthority}/${tc.contributor.customizationId}`,
		target: { kind: AuthenticateTargetKind.McpServer, session: backendSession.toString(), customizationId: tc.contributor.customizationId },
		name: name ?? tc.auth.resource.resource_name ?? metadata['vscode.mcpServerDisplayName'] ?? metadata.mcpServerName ?? tc.displayName,
		resource: tc.auth.resource.resource,
		oauthClient: tc.auth.oauthClient,
		authorizationServers: tc.auth.resource.authorization_servers,
		supportedScopes: tc.auth.resource.scopes_supported,
		requiredScopes: tc.auth.requiredScopes,
		reason: tc.auth.reason,
	};
}

/**
 * Creates a {@link ChatToolInvocation} in the native streaming state for a
 * tool call that is still streaming its arguments (AHP
 * {@link ToolCallStatus.Streaming}). The invocation is later driven out of the
 * streaming state via {@link ChatToolInvocation.transitionFromStreaming} once
 * the tool reaches confirmation/running, so a single card represents the whole
 * lifecycle instead of a settled placeholder plus a replacement.
 */
export function toolCallStateToStreamingInvocation(tc: ToolCallState, subAgentInvocationId: string | undefined, sessionResource?: URI, connectionAuthority?: string, mcpServerAuthority?: string): ChatToolInvocation {
	const isMcp = isMcpToolCall(tc);
	const invocation = ChatToolInvocation.createStreaming({
		toolCallId: tc.toolCallId,
		toolId: tc.toolName,
		toolData: {
			id: tc.toolName,
			source: isMcp ? ToolDataSource.AgentHostMcp : ToolDataSource.Internal,
			icon: isMcp ? Codicon.mcp : undefined,
			displayName: tc.displayName,
			modelDescription: tc.toolName,
		},
		subagentInvocationId: subAgentInvocationId,
	});
	updateStreamingToolInvocation(invocation, tc, connectionAuthority ?? '');
	if (isAgentHostAskUserTool(tc.toolName)) {
		invocation.invocationMessage = localize('agentHost.askUser.asking', "Asking a question...");
		invocation.presentation = ToolInvocationPresentation.HiddenAfterComplete;
	} else if (isRenameChatTool(tc)) {
		invocation.presentation = ToolInvocationPresentation.Hidden;
	}
	if (getToolKind(tc) === 'search') {
		invocation.toolSpecificData = { kind: 'search' };
	} else if (sessionResource && isSubagentTool(tc)) {
		invocation.toolSpecificData = toolCallStateToInvocation(tc, subAgentInvocationId, sessionResource, connectionAuthority ?? '', mcpServerAuthority).toolSpecificData;
	}
	return invocation;
}

function getStreamingToolInputForDisplay(tc: ToolCallState): unknown | undefined {
	if (tc.status !== ToolCallStatus.Streaming || !tc.partialInput) {
		return undefined;
	}
	return parsePartialToolInputForDisplay(tc.partialInput) ?? tc.partialInput;
}

export function updateStreamingToolInvocation(existing: ChatToolInvocation, tc: ToolCallState, connectionAuthority: string): unknown | undefined {
	if (tc.status !== ToolCallStatus.Streaming) {
		return undefined;
	}
	existing.originMessage = toolCallOriginMessage(tc) ?? existing.originMessage;
	updateMcpToolInvocationSource(existing, tc);
	// Partial read paths render as misleading file links, so wait for the complete input.
	if (getToolKind(tc) === 'read') {
		existing.updatePartialInput(undefined);
		existing.updateStreamingMessage(localize('agentHost.streaming.readingFile', "Reading file"));
		return undefined;
	}
	const partialInput = getStreamingToolInputForDisplay(tc);
	if (partialInput !== undefined) {
		existing.updatePartialInput(partialInput);
	}
	const invocationMessage = stringOrMarkdownToString(readToolCallPresentation(tc).invocationMessage, connectionAuthority);
	if (invocationMessage) {
		existing.updateStreamingMessage(invocationMessage);
	}
	return partialInput;
}

/**
 * Extracts the {@link IPreparedToolInvocation} display fields for a tool-call
 * state, reusing {@link toolCallStateToInvocation} so the confirmation,
 * terminal, and other `toolSpecificData` logic stays in one place. Used to
 * transition a streaming invocation into its confirmation/running presentation
 * without allocating a second visible card.
 */
export function toolCallStateToPreparedInvocation(tc: ToolCallState, sessionResource: URI, connectionAuthority: string, mcpServerAuthority = sessionResource.authority, options?: IAgentHostToolInvocationOptions, resourceUris: IAgentHostResourceUriMapper = createAgentHostResourceUriMapper(connectionAuthority)): IPreparedToolInvocation {
	const built = toolCallStateToInvocation(tc, undefined, sessionResource, connectionAuthority, mcpServerAuthority, options, resourceUris);
	return {
		invocationMessage: built.invocationMessage,
		originMessage: built.originMessage,
		icon: built.icon,
		source: built.source.type === 'agent-host-mcp' ? built.source : undefined,
		pastTenseMessage: built.pastTenseMessage,
		confirmationMessages: built.confirmationMessages,
		presentation: built.presentation,
		toolSpecificData: built.toolSpecificData,
	};
}

/**
 * Updates a running tool invocation's `toolSpecificData` based on the
 * protocol tool call state. Handles terminal and subagent content detection.
 *
 * Called from the session handler when a tool transitions to Running state
 * to set the initial `toolSpecificData`, or when content changes arrive.
 */
export function updateRunningToolSpecificData(existing: ChatToolInvocation, tc: ToolCallState, sessionResource: URI, connectionAuthority: string, resourceUris: IAgentHostResourceUriMapper = createAgentHostResourceUriMapper(connectionAuthority)): void {
	if (tc.status !== ToolCallStatus.Running) {
		return;
	}
	existing.invocationMessage = stringOrMarkdownToString(readToolCallPresentation(tc).invocationMessage, connectionAuthority) ?? existing.invocationMessage;
	existing.originMessage = toolCallOriginMessage(tc) ?? existing.originMessage;
	updateMcpToolInvocationSource(existing, tc);
	if (isAgentHostAskUserTool(tc.toolName)) {
		existing.invocationMessage = localize('agentHost.askUser.waiting', "Waiting for answer...");
		existing.presentation = ToolInvocationPresentation.HiddenAfterComplete;
	}
	if (isAddCommentTool(tc.toolName)) {
		existing.invocationMessage = addCommentReference(tc, resourceUris) ?? existing.invocationMessage;
	}
	applyToolCallProgress(existing, tc);

	const imageInput = buildImageGenerationInputData(tc);
	if (imageInput) {
		const previous = existing.toolSpecificData?.kind === 'input' ? existing.toolSpecificData : undefined;
		if (previous?.rawInput !== imageInput.rawInput
			|| previous?.imageGeneration?.requestedModel?.id !== imageInput.imageGeneration?.requestedModel?.id
			|| previous?.imageGeneration?.requestedModel?.name !== imageInput.imageGeneration?.requestedModel?.name
			|| !previous?.imageGeneration) {
			existing.toolSpecificData = imageInput;
			existing.notifyToolSpecificDataChanged();
		}
		return;
	}

	if (getToolKind(tc) === 'fusionPhase') {
		updateFusionPhaseToolSpecificData(existing, tc, sessionResource);
		return;
	}

	const subagentContent = getToolSubagentContent(tc);
	if (subagentContent) {
		existing.toolSpecificData = {
			kind: 'subagent',
			hasStarted: existing.toolSpecificData?.kind === 'subagent' ? existing.toolSpecificData.hasStarted : false,
			isActive: existing.toolSpecificData?.kind === 'subagent' ? existing.toolSpecificData.isActive : undefined,
			isError: existing.toolSpecificData?.kind === 'subagent' ? existing.toolSpecificData.isError : undefined,
			isChatAvailable: existing.toolSpecificData?.kind === 'subagent' ? existing.toolSpecificData.isChatAvailable : false,
			description: getSubagentTaskDescription(tc),
			agentDisplayName: subagentContent.title,
			agentName: subagentContent.agentName,
			credits: existing.toolSpecificData?.kind === 'subagent' ? existing.toolSpecificData.credits : undefined,
			...(existing.toolSpecificData?.kind === 'subagent' && existing.toolSpecificData.modelId ? { modelId: existing.toolSpecificData.modelId } : {}),
			modelName: existing.toolSpecificData?.kind === 'subagent' ? existing.toolSpecificData.modelName : undefined,
			...(existing.toolSpecificData?.kind === 'subagent' && existing.toolSpecificData.modelConfiguration ? { modelConfiguration: existing.toolSpecificData.modelConfiguration } : {}),
			...(existing.toolSpecificData?.kind === 'subagent' && existing.toolSpecificData.runtimeModelConfiguration ? { runtimeModelConfiguration: existing.toolSpecificData.runtimeModelConfiguration } : {}),
			startedAt: existing.toolSpecificData?.kind === 'subagent' ? existing.toolSpecificData.startedAt : undefined,
			duration: existing.toolSpecificData?.kind === 'subagent' ? existing.toolSpecificData.duration : undefined,
			chatResource: subagentContent.resource,
		};
		// toolSpecificData is a plain property — notify state observers
		// so ChatSubagentContentPart re-reads the updated metadata.
		existing.notifyToolSpecificDataChanged();
		return;
	}

	// Refresh subagent metadata from `_meta` (set by the event mapper from
	// the tool's arguments) in case it arrived after invocation creation.
	if (existing.toolSpecificData?.kind === 'subagent') {
		const description = getSubagentTaskDescription(tc) ?? existing.toolSpecificData.description;
		const agentName = getSubagentAgentName(tc) ?? existing.toolSpecificData.agentName;
		if (description !== existing.toolSpecificData.description || agentName !== existing.toolSpecificData.agentName) {
			existing.toolSpecificData = { ...existing.toolSpecificData, description, agentName };
			existing.notifyToolSpecificDataChanged();
		}
		return;
	}

	// Mount the MCP App once the tool starts running. The channel is present
	// in `_meta.ui` from the first tool state (a tool cannot start until its
	// MCP server is Ready), but confirmation-gated tools are created without
	// `mcpAppData` (see `toolCallStateToInvocation`), so this is where the App
	// first appears for them. `buildMcpAppToolInputData` returns `undefined`
	// for non-MCP tools (search, terminal, …), so those fall through to the
	// handling below.
	const existingInput = existing.toolSpecificData?.kind === 'input' ? existing.toolSpecificData : undefined;
	const nextInput = buildMcpAppToolInputData(tc, connectionAuthority, existingInput?.rawInput);
	if (nextInput) {
		if (!existingInput || !isSameMcpAppData(existingInput.mcpAppData, nextInput.mcpAppData)) {
			existing.toolSpecificData = nextInput;
			existing.notifyToolSpecificDataChanged();
		}
		return;
	}

	// Refresh terminal toolSpecificData as streaming text content arrives
	// (or when terminal toolSpecificData was not set up-front because the
	// tool transitioned through the Streaming state before reaching
	// Running). Preserves AHP-terminal fields (`terminalToolSessionId`,
	// `terminalCommandUri`, `terminalCommandId`) that `_reviveTerminalIfNeeded`
	// in the session handler populates when a Terminal
	// content block is present.
	const existingTerminal = existing.toolSpecificData?.kind === 'terminal'
		? existing.toolSpecificData
		: undefined;
	if (isTerminalToolCall(tc, existing.toolSpecificData?.kind)) {
		const next = buildTerminalToolSpecificData(tc, sessionResource, existingTerminal);
		const outputChanged = !terminalOutputsEqual(next.terminalCommandOutput, existingTerminal?.terminalCommandOutput);
		const commandChanged = next.commandLine.original !== existingTerminal?.commandLine.original;
		if (!existingTerminal || outputChanged || commandChanged) {
			existing.toolSpecificData = next;
			existing.notifyToolSpecificDataChanged();
		}
	} else if (getToolKind(tc) === 'search' && existing.toolSpecificData?.kind !== 'search') {
		existing.toolSpecificData = { kind: 'search' };
		existing.notifyToolSpecificDataChanged();
	} else if (getToolKind(tc) !== 'search' && existing.toolSpecificData?.kind === 'search') {
		existing.toolSpecificData = undefined;
		existing.notifyToolSpecificDataChanged();
	}
}

/**
 * Data returned by {@link finalizeToolInvocation} describing file edits
 * that should be routed through the editing session's external edits pipeline.
 */
export interface IToolCallFileEdit {
	/** The kind of file operation. */
	readonly kind: FileEditKind;
	/** The primary file URI (after-URI for edits/creates/renames, before-URI for deletes). */
	readonly resource: URI;
	/** For renames, the original file URI before the move. */
	readonly originalResource?: URI;
	/** URI to read the before-snapshot content from. Absent for creates. */
	readonly beforeContentUri?: URI;
	/** URI to read the after-content from. Absent for deletes. */
	readonly afterContentUri?: URI;
	/** Undo stop ID for grouping edits. */
	readonly undoStopId: string;
	/** Optional diff display metadata. */
	readonly diff?: { added?: number; removed?: number };
}

/**
 * Updates a live {@link ChatToolInvocation} with completion data from the
 * protocol's tool-call state, transitioning it to the completed state.
 *
 * Returns file edits that the caller should route through the editing
 * session's external edits pipeline.
 */
export function finalizeToolInvocation(invocation: ChatToolInvocation, tc: ToolCallState, backendSession: URI, connectionAuthority: string, resourceUris: IAgentHostResourceUriMapper = createAgentHostResourceUriMapper(connectionAuthority)): IToolCallFileEdit[] {
	const isCompleted = tc.status === ToolCallStatus.Completed;
	const isCancelled = tc.status === ToolCallStatus.Cancelled;
	const isTerminal = isTerminalToolCall(tc, invocation.toolSpecificData?.kind);
	invocation.summary = getToolSummary(tc, resourceUris);

	// A call that asked for approval is marked to hide once it settles, which suits one the user
	// declined. One that was approved ran, so it stays in the transcript like any other call.
	if (isCompleted && invocation.presentation === ToolInvocationPresentation.HiddenAfterComplete) {
		invocation.presentation = undefined;
	}

	if (!isTerminal && invocation.toolSpecificData?.kind === 'search' && getToolKind(tc) !== 'search') {
		invocation.toolSpecificData = buildMcpAppToolInputData(tc, connectionAuthority);
	}

	if ((isCompleted || isCancelled) && hasKey(tc, { invocationMessage: true })) {
		invocation.invocationMessage = stringOrMarkdownToString(readToolCallPresentation(tc).invocationMessage, connectionAuthority) ?? invocation.invocationMessage;
		invocation.originMessage = toolCallOriginMessage(tc) ?? invocation.originMessage;
	}
	updateMcpToolInvocationSource(invocation, tc);
	// Tools that render a bespoke, client-authored message override the
	// invocation text here. Add new per-tool cases alongside this branch.
	if (isAddCommentTool(tc.toolName)) {
		invocation.invocationMessage = addCommentReference(tc, resourceUris) ?? invocation.invocationMessage;
	}
	if (isAgentHostAskUserTool(tc.toolName)) {
		invocation.presentation = ToolInvocationPresentation.HiddenAfterComplete;
	}

	// Check for subagent content — set toolSpecificData so the UI renders a subagent widget
	if (getToolKind(tc) === 'fusionPhase') {
		updateFusionPhaseToolSpecificData(invocation, tc, backendSession);
	} else if (isCompleted) {
		const subagentContent = getToolSubagentContent(tc);
		if (subagentContent) {
			const resultText = getToolOutputText(tc);
			invocation.toolSpecificData = {
				kind: 'subagent',
				hasStarted: invocation.toolSpecificData?.kind === 'subagent' ? invocation.toolSpecificData.hasStarted : false,
				isActive: invocation.toolSpecificData?.kind === 'subagent' ? invocation.toolSpecificData.isActive : undefined,
				isError: invocation.toolSpecificData?.kind === 'subagent' ? invocation.toolSpecificData.isError : undefined,
				isChatAvailable: invocation.toolSpecificData?.kind === 'subagent' ? invocation.toolSpecificData.isChatAvailable : false,
				description: getSubagentTaskDescription(tc),
				agentDisplayName: subagentContent.title,
				agentName: subagentContent.agentName,
				result: resultText,
				credits: invocation.toolSpecificData?.kind === 'subagent' ? invocation.toolSpecificData.credits : undefined,
				...(invocation.toolSpecificData?.kind === 'subagent' && invocation.toolSpecificData.modelId ? { modelId: invocation.toolSpecificData.modelId } : {}),
				modelName: invocation.toolSpecificData?.kind === 'subagent' ? invocation.toolSpecificData.modelName : undefined,
				...(invocation.toolSpecificData?.kind === 'subagent' && invocation.toolSpecificData.modelConfiguration ? { modelConfiguration: invocation.toolSpecificData.modelConfiguration } : {}),
				...(invocation.toolSpecificData?.kind === 'subagent' && invocation.toolSpecificData.runtimeModelConfiguration ? { runtimeModelConfiguration: invocation.toolSpecificData.runtimeModelConfiguration } : {}),
				startedAt: invocation.toolSpecificData?.kind === 'subagent' ? invocation.toolSpecificData.startedAt : undefined,
				duration: invocation.toolSpecificData?.kind === 'subagent' ? invocation.toolSpecificData.duration : undefined,
				chatResource: getSubagentChatResource(tc, subagentContent),
			};
		} else if (invocation.toolSpecificData?.kind === 'subagent') {
			// Subagent-spawning tool that completed without a Subagent content
			// block. Refresh metadata + carry the tool's output as the result.
			invocation.toolSpecificData = {
				kind: 'subagent',
				hasStarted: invocation.toolSpecificData.hasStarted,
				isActive: invocation.toolSpecificData.isActive,
				isError: invocation.toolSpecificData.isError,
				isChatAvailable: invocation.toolSpecificData.isChatAvailable,
				description: getSubagentTaskDescription(tc) ?? invocation.toolSpecificData.description,
				...(invocation.toolSpecificData.agentDisplayName ? { agentDisplayName: invocation.toolSpecificData.agentDisplayName } : {}),
				agentName: getSubagentAgentName(tc) ?? invocation.toolSpecificData.agentName,
				result: getToolOutputText(tc),
				credits: invocation.toolSpecificData.credits,
				...(invocation.toolSpecificData.modelId ? { modelId: invocation.toolSpecificData.modelId } : {}),
				modelName: invocation.toolSpecificData.modelName,
				...(invocation.toolSpecificData.modelConfiguration ? { modelConfiguration: invocation.toolSpecificData.modelConfiguration } : {}),
				...(invocation.toolSpecificData.runtimeModelConfiguration ? { runtimeModelConfiguration: invocation.toolSpecificData.runtimeModelConfiguration } : {}),
				startedAt: invocation.toolSpecificData.startedAt,
				duration: invocation.toolSpecificData.duration,
				chatResource: invocation.toolSpecificData.chatResource ?? getSubagentChatResource(tc, undefined),
			};
		}
	}

	if (isTerminal && (isCompleted || isCancelled)) {
		const existing = invocation.toolSpecificData?.kind === 'terminal' ? invocation.toolSpecificData : undefined;
		invocation.presentation = undefined;
		invocation.toolSpecificData = {
			...buildTerminalToolSpecificData(tc, backendSession, existing),
			terminalCommandState: getTerminalCommandState(tc, isCompleted && tc.success),
		};
	}
	if (isCompleted && !isTerminal) {
		invocation.pastTenseMessage = modelComparisonReference(tc) ?? stringOrMarkdownToString(readToolCallPresentation(tc).pastTenseMessage, connectionAuthority);
	}
	const hookDenialMessage = hookDenialPastTenseMessage(tc, isTerminal);
	if (hookDenialMessage) {
		invocation.pastTenseMessage = hookDenialMessage;
		invocation.originMessage = toolCallOriginMessage(tc);
	}
	const imageTerminalMessage = getImageGenerationTerminalMessage(tc);
	if (imageTerminalMessage) {
		invocation.invocationMessage = imageTerminalMessage;
		invocation.pastTenseMessage = imageTerminalMessage;
	}
	// Tools that render a bespoke, client-authored message override the
	// past-tense text here. Add new per-tool cases alongside this branch.
	if (isCompleted && isAddCommentTool(tc.toolName)) {
		invocation.pastTenseMessage = addCommentReference(tc, resourceUris) ?? invocation.pastTenseMessage;
	}

	if (isCompleted || isCancelled) {
		const resultToolSpecificData = buildSessionTargetToolData(tc) ?? buildGeneratedImageToolData(tc) ?? buildAutomationConfiguredToolData(tc) ?? buildImageGenerationInputData(tc);
		if (resultToolSpecificData) {
			// The tool required confirmation, so it was created with
			// `HiddenAfterComplete`; clear it so the result pill stays visible.
			invocation.presentation = undefined;
			invocation.toolSpecificData = resultToolSpecificData;
			invocation.notifyToolSpecificDataChanged();
		}
	}

	if (isCompleted) {
		const mcpAppInput = buildMcpAppToolInputData(
			tc,
			connectionAuthority,
			invocation.toolSpecificData?.kind === 'input' ? invocation.toolSpecificData.rawInput : undefined,
		);
		if (mcpAppInput) {
			const existingInput = invocation.toolSpecificData?.kind === 'input' ? invocation.toolSpecificData : undefined;
			// Clear `HiddenAfterComplete` from confirmation so the MCP App stays visible.
			invocation.presentation = undefined;
			invocation.toolSpecificData = mcpAppInput;
			if (!existingInput || !isSameMcpAppData(existingInput.mcpAppData, mcpAppInput.mcpAppData)) {
				invocation.notifyToolSpecificDataChanged();
			}
		}
	}

	const isFailure = (isCompleted && !tc.success) || isCancelled;
	const errorMessage = isCompleted ? tc.error?.message : (isCancelled ? tc.reasonMessage : undefined);
	const errorString = typeof errorMessage === 'string' ? errorMessage : errorMessage?.markdown;
	const fileEdits = isCompleted ? fileEditsToExternalEdits(tc) : [];
	if (isAgentHostAskUserTool(tc.toolName)) {
		invocation.presentation = shouldHideCompletedAgentHostAskUserTool(tc)
			? ToolInvocationPresentation.HiddenAfterComplete
			: undefined;
	} else if (isAutomaticTitleRename(tc)) {
		invocation.presentation = shouldHideAutomaticTitleRename(tc) ? ToolInvocationPresentation.Hidden : undefined;
	}

	// Hide the tool widget when file edits are shown separately via onFileEdits
	if (fileEdits.length > 0 && !isFailure) {
		invocation.presentation = ToolInvocationPresentation.Hidden;
	}
	// Likewise when the call's response text is shown in its place.
	const hasResponseMarkdown = !!toolCallToResponseMarkdown(tc, invocation.subAgentInvocationId, resourceUris);
	if (hasResponseMarkdown) {
		invocation.presentation = ToolInvocationPresentation.Hidden;
	}

	const hasMcpAppData = invocation.toolSpecificData?.kind === 'input' && !!invocation.toolSpecificData.mcpAppData;
	// The generic raw input/output details (the expandable JSON blob) are
	// suppressed for tool kinds that render their own bespoke UI — the subagent
	// card and the `sessionCreated` linked session title — so we don't duplicate
	// the result underneath them. Search results, separately-rendered file
	// edits and response text shown in place of the call are likewise excluded.
	const resultDetails = !isTerminal
		&& invocation.toolSpecificData?.kind !== 'subagent'
		&& invocation.toolSpecificData?.kind !== 'sessionCreated'
		&& getToolKind(tc) !== 'search'
		&& fileEdits.length === 0
		&& !hasResponseMarkdown
		? getToolInputOutputDetails(tc, isFailure, errorString, hasMcpAppData, connectionAuthority)
		: undefined;
	const result: IToolResult | undefined = isFailure || resultDetails
		? { content: [], toolResultError: isFailure ? errorString || (isCompleted ? true : undefined) : undefined, toolResultDetails: resultDetails }
		: undefined;
	// Clear transient progress so didExecuteTool does not promote it to the past-tense message.
	invocation.acceptProgress({ message: undefined });
	if (isCancelled && isImageGenerationTool(tc)) {
		invocation.didCancelTool(
			{ type: tc.reason === ToolCallCancellationReason.Skipped ? ToolConfirmKind.Skipped : ToolConfirmKind.Denied },
			tc.reasonMessage ? stringOrMarkdownToString(tc.reasonMessage, connectionAuthority) : undefined,
			resultDetails,
		);
	} else {
		const cancelledFromStreaming = isCancelled && invocation.cancelFromStreaming(
			{ type: tc.reason === ToolCallCancellationReason.Skipped ? ToolConfirmKind.Skipped : ToolConfirmKind.Denied },
			tc.reasonMessage ? stringOrMarkdownToString(tc.reasonMessage, connectionAuthority) : undefined,
		);
		if (!cancelledFromStreaming) {
			invocation.didExecuteTool(result);
		}
	}

	return fileEdits;
}

/**
 * Extracts file edit content entries from a completed tool call and
 * converts them to {@link IToolCallFileEdit} data for routing through
 * the editing session's external edits pipeline.
 */
export function fileEditsToExternalEdits(tc: ToolCallState): IToolCallFileEdit[] {
	if (tc.status !== ToolCallStatus.Completed) {
		return [];
	}
	const edits = getToolFileEdits(tc);
	if (edits.length === 0) {
		return [];
	}
	return mapFileEdits(edits, tc.toolCallId);
}

/**
 * Translates a list of {@link FileEdit} records into {@link IToolCallFileEdit}
 * entries suitable for the external edits pipeline or the chat modified-files
 * confirmation UI. Shared between completed tool edits and pending write
 * confirmations.
 */
function mapFileEdits(items: readonly FileEdit[], undoStopId: string): IToolCallFileEdit[] {
	const result: IToolCallFileEdit[] = [];
	for (const edit of items) {
		const normalized = normalizeFileEdit(edit);
		if (!normalized) {
			continue;
		}

		result.push({
			kind: normalized.kind,
			resource: normalized.resource,
			originalResource: normalized.kind === FileEditKind.Rename ? normalized.beforeUri : undefined,
			beforeContentUri: normalized.beforeContentUri,
			afterContentUri: normalized.afterContentUri,
			undoStopId,
			diff: edit.diff,
		});
	}
	return result;
}

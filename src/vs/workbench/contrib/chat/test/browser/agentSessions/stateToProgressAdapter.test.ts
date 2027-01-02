/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { encodeBase64, VSBuffer } from '../../../../../../base/common/buffer.js';
import { AuthenticateTargetKind } from '../../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { autorun } from '../../../../../../base/common/observable.js';
import { hasKey } from '../../../../../../base/common/types.js';
import { URI } from '../../../../../../base/common/uri.js';
import { isUUID } from '../../../../../../base/common/uuid.js';
import { extUri } from '../../../../../../base/common/resources.js';
import { renderAsPlaintext, renderMarkdown } from '../../../../../../base/browser/markdownRenderer.js';
import { getChatMarkdownRenderOptions } from '../../../browser/widget/chatContentMarkdownRenderer.js';
import { getToolGroupSummary } from '../../../browser/widget/chatContentParts/chatToolGroupSummary.js';
import { getToolInvocationIcon } from '../../../browser/widget/chatContentParts/toolInvocationParts/chatToolPartUtilities.js';
import { getCompactCodicon } from '../../../browser/chatIcons.js';
import { MarkdownString, type IMarkdownString } from '../../../../../../base/common/htmlContent.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { AgentHostAutoReplyAnswer } from '../../../../../../platform/agentHost/common/agentHostSchema.js';
import type { ChatInputRequestWithPlanReview } from '../../../../../../platform/agentHost/common/agentHostPlanReview.js';
import { isCopilotHydraFusionModelId } from '../../../../../../platform/agentHost/common/copilotCliConfig.js';
import { toAgentMessageDelegationMeta } from '../../../../../../platform/agentHost/common/meta/agentMessageDelegationMeta.js';
import { ChatInputRequestPurpose, withChatInputRequestPurpose } from '../../../../../../platform/agentHost/common/meta/agentChatInputRequestMeta.js';
import { toToolCallMeta } from '../../../../../../platform/agentHost/common/meta/agentToolCallMeta.js';
import { compactContextAttribution } from '../../../../../../platform/agentHost/common/meta/agentUsageMeta.js';
import { buildOpenSessionLinkUri, parseOpenSessionLinkChatId, parseOpenSessionLinkConnectionAuthority, parseOpenSessionLinkUri } from '../../../../../../platform/agentHost/common/openSessionLink.js';
import { toAgentMergeMessageMeta } from '../../../../../../platform/agentHost/common/meta/agentMergeMessageMeta.js';
import { AgentHostArtifactNoticeMetaKey, AgentHostArtifactRequestMetaKey, AgentHostArtifactRunMetaKey } from '../../../../../../platform/agentHost/common/meta/agentHostArtifactIntegrationMeta.js';
import { createTestArtifactRequestPresentation } from '../../../../../../platform/artifactIntegrations/test/common/artifactIntegrationTestUtils.js';
import { AgentHookOutcome, AgentSystemNotificationKind, AgentSystemNotificationSeverity, AgentSystemNotificationWorkspaceKind, toAgentSystemNotificationMeta, type IAgentModelRouterDecisionMeta, type ModelRouterDecisionReason } from '../../../../../../platform/agentHost/common/meta/agentSystemNotificationMeta.js';
import { toAgentWorkspaceContinuationMessageMeta } from '../../../../../../platform/agentHost/common/meta/agentWorkspaceContinuationMeta.js';
import { getComputerUseActivationAnswers, withComputerUseActivationCard, withComputerUseSetupCard } from '../../../../../../platform/agentHost/common/meta/computerUse.js';
import { createShellAuthenticationRequest } from '../../../../../../platform/agentHost/common/meta/agentShellAuthenticationMeta.js';
import { ConfirmationOptionKind, McpAuthRequiredReason } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { createAgentHostResourceUriMapper, fromAgentHostUri, identityAgentHostResourceUriMapper, toAgentHostContentUri } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { DebugPausedLocationNoteDisplayKind, DebugSessionAttachmentDisplayKind, DebugSessionConsoleAttachmentDisplayKind, DebugVariableAttachmentDisplayKind, toDebugSessionAttachmentMeta, toDebugVariableAttachmentMeta } from '../../../../../../platform/agentHost/common/meta/debugAttachments.js';
import { TestResultAttachmentDisplayKind, TestResultOutputAttachmentDisplayKind, toTestResultAttachmentMeta } from '../../../../../../platform/agentHost/common/meta/testingAttachments.js';
import { agentHostConnectionKinds } from '../../../../../../platform/agentHost/test/common/testAgentHostResourceUriMappers.js';
import { parseWorkPresentation } from '../../../../../../platform/agentHost/common/workPresentation.js';
import { buildSubagentChatUri, ChatInputAnswerState, ChatInputAnswerValueKind, ChatInputQuestionKind, ChatInputResponseKind, createErrorResponsePart, MessageAttachmentKind, MessageKind, ToolCallContributorKind, ToolCallRiskAssessmentKind, ToolCallRiskAssessmentStatus, ToolCallStatus, ToolCallConfirmationReason, ToolResultContentType, TurnState, ResponsePartKind, readUsageInfoMeta, withMessageHiddenFromTranscript, withMessageRequestHiddenFromTranscript, withMessageSystemInitiatedLabel, type ActiveTurn, type ChatInputAnswer, type ICompletedToolCall, type ToolCallPendingConfirmationState, type ToolCallRunningState, type Turn, type ToolCallResponsePart, ToolCallCancellationReason, type Message, type ToolResultContent } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { ChatTranscriptContextAttachmentDisplayKind, IChatRequestTranscriptContextVariableEntry, toChatTranscriptContextAttachmentMeta } from '../../../common/attachments/chatVariableEntries.js';
import { ChatRequestOriginKind } from '../../../common/chatRequestOrigin.js';
import { ElicitationState, IChatToolInvocation, IChatToolInvocationSerialized, ToolConfirmKind, type IChatMarkdownContent, type IChatPlanReviewResult, type IChatProgress, type IChatTerminalToolInvocationData, type IChatThinkingPart, type IChatToolInputInvocationData, type IChatUsage } from '../../../common/chatService/chatService.js';
import { isToolResultInputOutputDetails, type IToolResultInputOutputDetails, ToolDataSource, ToolInvocationPresentation } from '../../../common/tools/languageModelToolsService.js';
import { appendToolOutput, modelRouterDecisionToCommands, turnsToHistory as rawTurnsToHistory, activeTurnToProgress as rawActiveTurnToProgress, completedToolCallToEditParts, completedToolCallToSerialized, containsAutomaticReplyAnswer, createInputRequestCarousel, createShellAuthenticationCarousel, getAgentHostActivityProgressId, systemNotificationToChatPart, messageAttachmentsToVariableData, shouldObserveSubagentChat, toolCallStateToInvocation as rawToolCallStateToInvocation, toolCallStateToPreparedInvocation as rawToolCallStateToPreparedInvocation, toolCallStateToStreamingInvocation, finalizeToolInvocation as rawFinalizeToolInvocation, isModelRouterPickSettled, previousModelRouted, updateRunningToolSpecificData as rawUpdateRunningToolSpecificData, updateStreamingToolInvocation, usageInfoToAutoModeResolution, usageInfoToChatUsage, usageInfoToQuotas, formatTurnResponseDetails, rewriteAgentHostLinkTarget, rewriteMarkdownLinks, turnToResultMetadata, type TurnModelLookup } from '../../../browser/agentSessions/agentHost/stateToProgressAdapter.js';
import { getQuotaReset } from '../../../../../services/chat/common/chatEntitlementService.js';
import { AGENT_HOST_RETRY_MANAGED_PLUGINS_COMMAND_ID } from '../../../browser/agentSessions/agentHost/agentHostManagedPluginRetry.js';
import { getGitHubIssueOrPullRequestAttachments } from '../../../browser/widget/input/editor/chatPasteProviders.js';
import { OPEN_SESSION_COMPARISON_COMMAND_ID } from '../../../../../common/sessionComparisonConstants.js';

// ---- Helper factories -------------------------------------------------------

function createToolCallState(overrides?: Partial<ToolCallRunningState>): ToolCallRunningState {
	return {
		toolCallId: 'tc-1',
		toolName: 'test_tool',
		displayName: 'Test Tool',
		invocationMessage: 'Running test tool...',
		status: ToolCallStatus.Running,
		confirmed: ToolCallConfirmationReason.NotNeeded,
		...overrides,
	};
}

function createCompletedToolCall(overrides?: Partial<ICompletedToolCall>): ICompletedToolCall {
	return {
		status: ToolCallStatus.Completed,
		toolCallId: 'tc-1',
		toolName: 'test_tool',
		displayName: 'Test Tool',
		invocationMessage: 'Running test tool...',
		success: true,
		confirmed: ToolCallConfirmationReason.NotNeeded,
		pastTenseMessage: 'Ran test tool',
		...overrides,
	} as ICompletedToolCall;
}

function createTurn(overrides?: Partial<Turn>): Turn {
	return {
		id: 'turn-1',
		message: { text: 'Hello', origin: { kind: MessageKind.User } },
		responseParts: [],
		usage: undefined,
		state: TurnState.Complete,
		...overrides,
	};
}

function getSerializedTerminalData(serialized: IChatToolInvocationSerialized): IChatTerminalToolInvocationData {
	const toolSpecificData = serialized.toolSpecificData;
	assert.strictEqual(toolSpecificData?.kind, 'terminal');
	assert.ok(toolSpecificData && hasKey(toolSpecificData, { commandLine: true }));
	return toolSpecificData;
}

function message(text: string, kind = MessageKind.User): Message {
	return { text, origin: { kind } };
}

function toolCallStateToInvocation(tc: Parameters<typeof rawToolCallStateToInvocation>[0], subAgentInvocationId?: string, options?: Parameters<typeof rawToolCallStateToInvocation>[5]) {
	return rawToolCallStateToInvocation(tc, subAgentInvocationId, URI.file('/'), 'local', undefined, options);
}

function toolCallStateToPreparedInvocation(tc: Parameters<typeof rawToolCallStateToPreparedInvocation>[0]) {
	return rawToolCallStateToPreparedInvocation(tc, URI.file('/'), 'local');
}

function finalizeToolInvocation(invocation: Parameters<typeof rawFinalizeToolInvocation>[0], tc: Parameters<typeof rawFinalizeToolInvocation>[1]) {
	return rawFinalizeToolInvocation(invocation, tc, URI.file('/'), 'local');
}

function turnsToHistory(backendSession: Parameters<typeof rawTurnsToHistory>[0], turns: Parameters<typeof rawTurnsToHistory>[1], participantId: Parameters<typeof rawTurnsToHistory>[2], lookup?: Parameters<typeof rawTurnsToHistory>[4]) {
	return rawTurnsToHistory(backendSession, turns, participantId, 'local', lookup);
}

/**
 * Builds a fake {@link TurnModelLookup} that namespaces ids with a fixed
 * prefix and returns display names from a static map. `fallbackRawModelId`
 * mirrors the real handler's "use summary.model when usage hasn't reported
 * yet" behavior.
 */
function makeLookup(prefix: string, displayNames: Record<string, string>, fallbackRawModelId?: string): TurnModelLookup {
	const resolveRaw = (raw: string | undefined): string | undefined => raw ?? fallbackRawModelId;
	return {
		toActualModelId: raw => raw ? `${prefix}${raw}` : undefined,
		toLanguageModelId: (raw) => {
			const r = resolveRaw(raw);
			return r ? `${prefix}${r}` : undefined;
		},
		toModelDisplayName: raw => displayNames[raw],
		isFusionModel: raw => isCopilotHydraFusionModelId(raw),
		toResponseDetails: (raw, usage, responseModelId) => {
			if (responseModelId) {
				return formatTurnResponseDetails({ name: displayNames[responseModelId] ?? 'HydraFusion' }, undefined, usage);
			}
			const r = resolveRaw(raw);
			return r ? displayNames[r] : undefined;
		},
		toAutoModeResolution: usage => {
			const raw = readUsageInfoMeta(usage).autoModeResolved?.chosenModel;
			return usageInfoToAutoModeResolution(usage, raw ? displayNames[raw] : undefined);
		},
	};
}

function activeTurnToProgress(sessionResource: Parameters<typeof rawActiveTurnToProgress>[0], activeTurn: Parameters<typeof rawActiveTurnToProgress>[1], connectionAuthority?: Parameters<typeof rawActiveTurnToProgress>[2], options?: Parameters<typeof rawActiveTurnToProgress>[4], resourceUris?: Parameters<typeof rawActiveTurnToProgress>[6]) {
	return rawActiveTurnToProgress(sessionResource, activeTurn, connectionAuthority || 'local', undefined, options, undefined, resourceUris);
}

function updateRunningToolSpecificData(existing: Parameters<typeof rawUpdateRunningToolSpecificData>[0], tc: Parameters<typeof rawUpdateRunningToolSpecificData>[1]) {
	return rawUpdateRunningToolSpecificData(existing, tc, URI.file('/'), 'local');
}

/** The progress message an executing invocation currently shows, if any. */
function executingProgressMessage(invocation: Parameters<typeof rawUpdateRunningToolSpecificData>[0]): string | IMarkdownString | undefined {
	const state = invocation.state.get();
	return state.type === IChatToolInvocation.StateKind.Executing ? state.progress.get().message : undefined;
}

function assertInputOutputDetails(details: unknown): asserts details is IToolResultInputOutputDetails {
	assert.ok(isToolResultInputOutputDetails(details));
}

// ---- Tests ------------------------------------------------------------------

suite('stateToProgressAdapter', () => {

	test('appends tool output chunks without changing arguments or creating a terminal resource', () => {
		const call = createToolCallState({ toolInput: '{"command":"echo output"}' });
		const plain = toolCallStateToInvocation(createToolCallState());
		appendToolOutput(plain, call, { output: 'first', isPty: false });
		appendToolOutput(plain, call, { output: ' second', isPty: false });
		const pty = toolCallStateToInvocation(call);
		appendToolOutput(pty, call, { output: 'first', isPty: true });
		appendToolOutput(pty, call, { output: ' second', isPty: true });
		assert.deepStrictEqual({
			input: call.toolInput,
			plain: plain.toolSpecificData?.kind === 'simpleToolInvocation' ? plain.toolSpecificData.output : undefined,
			pty: pty.toolSpecificData?.kind === 'terminal' ? { output: pty.toolSpecificData.terminalCommandOutput?.text, terminal: pty.toolSpecificData.terminalCommandUri } : undefined,
		}, { input: '{"command":"echo output"}', plain: 'first second', pty: { output: 'first second', terminal: undefined } });
	});

	test('generic confirmed-tool input does not suppress streamed output', () => {
		const pending: ToolCallPendingConfirmationState = {
			status: ToolCallStatus.PendingConfirmation, toolCallId: 'tc', toolName: 'query', displayName: 'Query',
			invocationMessage: 'Query', toolInput: '{"query":"example"}',
		};
		const invocation = toolCallStateToInvocation(pending);
		assert.strictEqual(invocation.toolSpecificData?.kind, 'input');
		const running = createToolCallState({ toolCallId: 'tc', toolInput: pending.toolInput });
		appendToolOutput(invocation, running, { output: 'first', isPty: false });
		appendToolOutput(invocation, running, { output: ' second', isPty: false });
		assert.deepStrictEqual(invocation.toolSpecificData, {
			kind: 'simpleToolInvocation', input: '{"query":"example"}', output: 'first second',
		});
	});

	test('Copilot metadata preserves internal requests, attachments, and latest-call usage', () => {
		const detail = { type: 'github_reference', number: 7, title: 'Fix', url: 'https://github.com/o/r/issues/7', future: true };
		const turn = createTurn({
			message: {
				text: 'display',
				origin: { kind: MessageKind.Tool },
				_meta: { 'copilot.visibility': 'internal' },
				attachments: [{ type: MessageAttachmentKind.Simple, label: 'Fix', _meta: { 'copilot.attachmentDetail': detail } }],
			},
			usage: { inputTokens: 5, outputTokens: 2, _meta: { 'copilot.usageDetail': { cost: 0.5, duration: 10 } } },
		});
		const history = turnsToHistory(URI.parse('copilot:/session'), [turn], 'copilot');
		const request = history.find(item => item.type === 'request');
		const usage = usageInfoToChatUsage(turn.usage);
		assert.deepStrictEqual({
			request: request?.type === 'request' ? {
				prompt: request.prompt, hidden: request.isHidden, requestHidden: request.isRequestHidden, metadata: request.metadata, attachment: request.variableData?.variables[0]._meta,
			} : undefined,
			usage: { cost: usage?.copilotCredits, latest: usage?.latestModelCall },
		}, {
			request: { prompt: 'display', hidden: undefined, requestHidden: true, metadata: turn.message._meta, attachment: { 'copilot.attachmentDetail': detail } },
			usage: { cost: undefined, latest: { cost: 0.5, duration: 10 } },
		});
	});

	test('Copilot attachment details survive history alongside VS Code metadata', () => {
		const detail = { type: 'selection', text: 'captured text', filePath: '/remote/file.ts', future: { value: true } };
		const metadata = { 'copilot.attachmentDetail': detail, browserView: null };
		const turn = createTurn({
			message: {
				text: 'Explain this selection',
				origin: { kind: MessageKind.User },
				attachments: [{ type: MessageAttachmentKind.Simple, label: 'file.ts', modelRepresentation: 'fallback text', _meta: metadata }],
			},
		});
		const history = turnsToHistory(URI.parse('copilot:/session'), [turn], 'copilot');
		const request = history.find(item => item.type === 'request');
		const variable = request?.type === 'request' ? request.variableData?.variables[0] : undefined;
		assert.deepStrictEqual(variable && { kind: variable.kind, value: variable.value, modelDescription: variable.modelDescription, metadata: variable._meta }, {
			kind: 'generic', value: 'fallback text', modelDescription: 'captured text', metadata,
		});
	});

	test('Fusion phases use subagent pills without inventing child chats', () => {
		const phase = { fusionId: 'fusion-1', phaseId: 'phase-1', model: 'model-a', status: 'running', startedAt: 1000 };
		const running = createToolCallState({
			toolCallId: 'fusion:phase-1', toolName: 'hydrafusion_phase', displayName: 'Main pass',
			_meta: { toolKind: 'fusionPhase', subagentDescription: 'Main pass', fusionPhase: phase, progressMessage: 'Generating output' },
		});
		const invocation = toolCallStateToInvocation(running);
		assert.deepStrictEqual(invocation.toolSpecificData, {
			kind: 'subagent', presentation: 'phase', phaseStatus: 'running', activityDescription: 'Generating output',
			hasStarted: true, isActive: true, description: 'Main pass',
			modelId: 'model-a', modelName: 'model-a', startedAt: 1000, duration: undefined, result: undefined, isChatAvailable: false,
		});
		assert.strictEqual(shouldObserveSubagentChat(running), false);
		const switched = { ...running, _meta: { ...running._meta, fusionPhase: { ...phase, model: 'model-b' } } };
		rawUpdateRunningToolSpecificData(invocation, switched, URI.file('/'), 'local');
		assert.strictEqual(invocation.toolSpecificData?.kind === 'subagent' ? invocation.toolSpecificData.modelName : undefined, 'model-b');

		const completed = createCompletedToolCall({
			toolCallId: running.toolCallId, toolName: running.toolName, displayName: running.displayName,
			_meta: { ...switched._meta, fusionPhase: { ...phase, model: 'model-b', status: 'succeeded', duration: 2000 } },
			content: [{ type: ToolResultContentType.Text, text: 'Main pass completed' }],
		});
		rawFinalizeToolInvocation(invocation, completed, URI.file('/'), 'local');
		const serialized = completedToolCallToSerialized(completed, undefined, URI.file('/'), 'local');
		assert.deepStrictEqual({
			live: invocation.toolSpecificData,
			history: serialized.toolSpecificData,
		}, {
			live: { kind: 'subagent', presentation: 'phase', phaseStatus: 'succeeded', activityDescription: undefined, hasStarted: true, isActive: false, description: 'Main pass', modelId: 'model-b', modelName: 'model-b', startedAt: 1000, duration: 2000, result: 'Main pass completed', isChatAvailable: false },
			history: { kind: 'subagent', presentation: 'phase', phaseStatus: 'succeeded', activityDescription: undefined, hasStarted: true, isActive: false, description: 'Main pass', modelId: 'model-b', modelName: 'model-b', startedAt: 1000, duration: 2000, result: 'Main pass completed', isChatAvailable: false },
		});
	});

	test('Fusion milestones hide workflow selections and render terminal statuses with specific icons', () => {
		assert.deepStrictEqual((['selected', 'completed', 'failed', 'cancelled', 'degraded'] as const).map(fusionStatus => {
			const part = systemNotificationToChatPart('Fusion milestone', 'local', toAgentSystemNotificationMeta({
				kind: AgentSystemNotificationKind.FusionProgress,
				fusionStatus,
			}));
			return part?.kind === 'systemNotification' ? { content: part.content.value, icon: part.icon?.id, collapsible: part.collapsible, presentation: part.presentation } : part;
		}), [
			undefined,
			{ content: 'Fusion milestone', icon: Codicon.check.id, collapsible: true, presentation: undefined },
			{ content: 'Fusion milestone', icon: Codicon.error.id, collapsible: true, presentation: undefined },
			{ content: 'Fusion milestone', icon: Codicon.circleSlash.id, collapsible: true, presentation: undefined },
			{ content: 'Fusion milestone', icon: Codicon.warning.id, collapsible: true, presentation: undefined },
		]);
	});

	test('the notice of a failed Fusion routing keeps the host\'s text and names its fallback model for the logo', () => {
		const notice = (fusionFallbackModel?: string) => {
			const part = systemNotificationToChatPart('Copilot Fusion routing failed; continuing with claude-opus-5.5', 'local', toAgentSystemNotificationMeta({
				kind: AgentSystemNotificationKind.FusionProgress, fusionStatus: 'degraded', fusionFallbackModel,
			}));
			return part?.kind === 'systemNotification' ? { content: part.content.value, model: part.model } : part;
		};
		assert.deepStrictEqual({ named: notice('claude-opus-5.5'), unnamed: notice() }, {
			named: { content: 'Copilot Fusion routing failed; continuing with claude-opus-5.5', model: { id: 'claude-opus-5.5', name: 'claude-opus-5.5' } },
			// A host that does not name the fallback model.
			unnamed: { content: 'Copilot Fusion routing failed; continuing with claude-opus-5.5', model: undefined },
		});
	});

	test('a model router decision\'s details fold under a summary and stay out of the completed steps', () => {
		const detail = systemNotificationToChatPart({ markdown: 'Routes offered (2)\n\n- **quick**: Small edits.' }, 'local', toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.ModelRouterDecisionDetail }));
		assert.deepStrictEqual(detail?.kind === 'systemNotification' ? { collapsible: detail.collapsible, alwaysVisible: detail.alwaysVisible } : detail, { collapsible: true, alwaysVisible: true });
	});

	test('a model router decision has a button to tune its router with AI and one to edit it, and only the second when the decision got no answer', () => {
		const lookup = makeLookup('agent-host:', {});
		const matches = [{ route: 'haiku', percent: 30 }, { route: 'opus', percent: 20 }];
		const marked = (reason: ModelRouterDecisionReason, matched = false) => toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.ModelRouterDecisionDetail, modelRouterDecision: { router: 'model-router:daily', action: 'stayed', reason, route: 'opus', routeReference: 'claude-opus', ...(matched ? { matches } : {}) } });
		// A button is named by its tooltip, so the tooltip starts with the button's label.
		const buttons = (part: ReturnType<typeof modelRouterDecisionToCommands>) => part && [part.secondary, part.command, ...(part.additionalCommands ?? [])].map(command => typeof command === 'object' ? `${command.title} ${command.tooltip?.startsWith(`${command.title.replace(/^\$\(\w+\) /, '')}: `)} ${JSON.stringify(command.arguments)}` : command);
		const target = (reason: ModelRouterDecisionReason, matched = false) => JSON.stringify([{ model: 'agent-host:model-router:daily', action: 'stayed', reason, route: 'opus', ...(matched ? { matches } : {}), text: 'fix it' }]);
		assert.deepStrictEqual([
			buttons(modelRouterDecisionToCommands(marked('noClearFit', true), 'fix it', lookup)),
			buttons(modelRouterDecisionToCommands(marked('carriedOn'), 'fix it', lookup)),
			buttons(modelRouterDecisionToCommands(marked('noAnswer'), 'fix it', lookup)),
			buttons(modelRouterDecisionToCommands(marked('noClearFit'), 'fix it', undefined)),
			buttons(modelRouterDecisionToCommands(toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.ModelRouterDecisionDetail }), 'fix it', lookup)),
		], [
			[true, `$(sparkle) Tune with AI true ${target('noClearFit', true)}`, `$(edit) Edit Manually true ${target('noClearFit', true)}`],
			[true, `$(sparkle) Tune with AI true ${target('carriedOn')}`, `$(edit) Edit Manually true ${target('carriedOn')}`],
			[true, `$(edit) Edit Manually true ${target('noAnswer')}`],
			undefined,
			undefined,
		]);
	});

	test('an answer the user\'s assistant gave stays out of the completed steps', () => {
		const notice = systemNotificationToChatPart('Answered by your assistant: stderr', 'local', toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.AutomaticAnswer }));
		assert.deepStrictEqual(notice?.kind === 'systemNotification' ? notice.alwaysVisible : notice, true);
	});

	test('a model router decision that says itself as a card is one card in place of its parts, and its parts otherwise', () => {
		const lookup = makeLookup('agent-host:', {});
		const decision = { router: 'model-router:daily', action: 'moved', reason: 'newWork', route: 'quick', matches: [{ route: 'quick', percent: 90 }] } as const;
		const request = { model: 'decider', durationMs: 1000, answered: true, input: 'rename this', inputKind: 'text' as const, questions: [{ name: 'model', kind: 'choice' as const, instructions: [{ kind: 'text' as const, text: 'Pick.' }], options: [], routesAreOptions: true }], routes: [{ id: 'quick', description: 'Haiku. Use for: Lookups.' }] };
		const card = { title: 'Switched to Haiku', effort: 'medium', reason: 'It matches the **quick** route.', routes: [{ route: 'quick', model: 'Haiku', percent: 90 }, { route: 'feature', model: 'Opus', percent: 0 }], matchDecided: true, previousRoute: 'feature', request };
		const decisionTurn = (marker: IAgentModelRouterDecisionMeta) => createTurn({
			message: message('rename this', MessageKind.Tool),
			responseParts: [
				{ kind: ResponsePartKind.Markdown, id: 'answer', content: '**Switched to Haiku** · Medium effort' },
				{ kind: ResponsePartKind.SystemNotification, content: { markdown: '1 other route didn\'t match\n\n| feature | 0% |' }, _meta: toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.ModelRouterDecisionDetail }) },
				{ kind: ResponsePartKind.SystemNotification, content: { markdown: 'What the router was sent\n\nDecided by decider in 1s.' }, _meta: toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.ModelRouterDecisionDetail, modelRouterDecision: marker }) },
			],
		});
		const partsOf = (turn: Turn, modelLookup: TurnModelLookup | undefined) => turnsToHistory(URI.parse('ahp-session:/decisions'), [turn], 'participant', modelLookup).find(item => item.type === 'response')?.parts ?? [];
		const drawn = partsOf(decisionTurn({ ...decision, card }), lookup);
		const shown = drawn[0]?.kind === 'systemNotification' ? drawn[0] : undefined;
		const target = [{ model: 'agent-host:model-router:daily', action: 'moved', reason: 'newWork', route: 'quick', matches: [{ route: 'quick', percent: 90 }], text: 'rename this' }];
		assert.deepStrictEqual({
			drawn: drawn.map(part => part.kind),
			presentation: shown?.presentation,
			alwaysVisible: shown?.alwaysVisible,
			// The text of the parts the card stands for, which is what is copied and read out.
			content: shown?.content.value,
			decision: shown?.modelRouterDecision && { ...shown.modelRouterDecision, reason: shown.modelRouterDecision.reason.value, details: shown.modelRouterDecision.details?.value, primaryCommand: shown.modelRouterDecision.primaryCommand?.id, commands: shown.modelRouterDecision.commands.map(command => `${command.id} ${JSON.stringify(command.arguments)}`) },
			// A chat drawn without its models has the card without its buttons.
			withoutModels: partsOf(decisionTurn({ ...decision, card }), undefined).map(part => part.kind === 'systemNotification' ? [part.modelRouterDecision?.primaryCommand, part.modelRouterDecision?.commands] : part.kind),
			// A host that does not say the decision as a card has its text, with the buttons before the details.
			withoutCard: partsOf(decisionTurn(decision), lookup).map(part => part.kind),
		}, {
			drawn: ['systemNotification'],
			presentation: 'modelRouterDecision',
			alwaysVisible: true,
			content: '**Switched to Haiku** · Medium effort\n\n1 other route didn\'t match\n\n| feature | 0% |\n\nWhat the router was sent\n\nDecided by decider in 1s.',
			decision: {
				title: 'Switched to Haiku', effort: 'Medium', reason: 'It matches the **quick** route.',
				routes: card.routes, usedRoute: 'quick', previousRoute: 'feature', matchDecided: true,
				// The request to the decision model as the host sent it, which the card shows in its parts.
				request,
				details: 'Decided by decider in 1s.', detailsTitle: 'What the router was sent',
				primaryCommand: 'workbench.action.chat.tuneDecisionModelRouter',
				commands: [`workbench.action.chat.editDecisionModelRouter ${JSON.stringify(target)}`],
			},
			withoutModels: [[undefined, []]],
			withoutCard: ['markdownContent', 'systemNotification', 'command', 'systemNotification'],
		});
	});

	test('Fusion selections from other hosts are not shown, including their workflow hint', () => {
		assert.deepStrictEqual([
			'Using Single: one solver will work on your request.',
			'Selected Single workflow\n\nUsing Single: one solver will work on your request.',
		].map(content => systemNotificationToChatPart(content, 'remote', {
			kind: AgentSystemNotificationKind.FusionProgress,
			fusionStatus: 'selected',
			'vscode.chat.fusionDescription': 'Using Single: one solver will work on your request.',
		})), [undefined, undefined]);
	});

	test('Fusion activity derives from phase status, with tool cancellation overriding stale metadata', () => {
		const snapshots = (['running', 'succeeded', 'failed', 'cancelled'] as const).map(status => {
			const invocation = toolCallStateToInvocation(createToolCallState({
				_meta: {
					toolKind: 'fusionPhase', progressMessage: 'Generating output',
					fusionPhase: { fusionId: 'fusion-1', phaseId: 'phase-1', model: 'model-a', status, startedAt: 1000 },
				},
			}));
			const data = invocation.toolSpecificData;
			assert.ok(data?.kind === 'subagent');
			return { status: data.phaseStatus, isActive: data.isActive, activity: data.activityDescription };
		});
		const cancelled = completedToolCallToSerialized({
			toolCallId: 'phase-1', toolName: 'hydrafusion_phase', displayName: 'Main pass',
			invocationMessage: 'Running main pass',
			status: ToolCallStatus.Cancelled, reason: ToolCallCancellationReason.Denied,
			_meta: { toolKind: 'fusionPhase', fusionPhase: { fusionId: 'fusion-1', phaseId: 'phase-1', model: 'model-a', status: 'running', startedAt: 1000 } },
		}, undefined, URI.file('/'), 'local').toolSpecificData;
		assert.deepStrictEqual({
			snapshots,
			cancelled: cancelled?.kind === 'subagent' ? { status: cancelled.phaseStatus, isActive: cancelled.isActive } : undefined,
		}, {
			snapshots: [
				{ status: 'running', isActive: true, activity: 'Generating output' },
				{ status: 'succeeded', isActive: false, activity: undefined },
				{ status: 'failed', isActive: false, activity: undefined },
				{ status: 'cancelled', isActive: false, activity: undefined },
			],
			cancelled: { status: 'cancelled', isActive: false },
		});
	});

	test('Fusion activity advances past shown milestones but yields to actual response content', () => {
		const milestone = { kind: ResponsePartKind.SystemNotification, content: 'Main pass failed', _meta: toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.FusionProgress }) } as const;
		const selected = { kind: ResponsePartKind.SystemNotification, content: 'Selected Single workflow', _meta: toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.FusionProgress, fusionStatus: 'selected' }) } as const;
		const routerDecision: ToolCallResponsePart = { kind: ResponsePartKind.ToolCall, toolCall: createToolCallState({ _meta: toToolCallMeta({ toolKind: 'modelRouterDecision' }) }) };
		assert.deepStrictEqual([
			// The routing row shows a model router's decision, so its tool call is not response content.
			getAgentHostActivityProgressId([routerDecision, milestone]),
			getAgentHostActivityProgressId([]),
			getAgentHostActivityProgressId([milestone]),
			getAgentHostActivityProgressId([milestone, milestone]),
			// A hidden workflow selection keeps updating the row before it.
			getAgentHostActivityProgressId([selected]),
			getAgentHostActivityProgressId([selected, milestone]),
			getAgentHostActivityProgressId([milestone, { kind: ResponsePartKind.Markdown, id: 'answer', content: 'Final answer' }]),
			getAgentHostActivityProgressId([selected, { kind: ResponsePartKind.Markdown, id: 'answer', content: 'Final answer' }]),
			getAgentHostActivityProgressId([{ kind: ResponsePartKind.SystemNotification, content: 'Other notification' }]),
		], ['agentHost.chatActivity:fusion:1', 'agentHost.chatActivity', 'agentHost.chatActivity:fusion:1', 'agentHost.chatActivity:fusion:2', 'agentHost.chatActivity', 'agentHost.chatActivity:fusion:1', undefined, undefined, undefined]);
	});

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('detects the canonical automatic reply answer', () => {
		assert.deepStrictEqual([
			containsAutomaticReplyAnswer({
				question: {
					state: ChatInputAnswerState.Submitted,
					value: { kind: ChatInputAnswerValueKind.Text, value: AgentHostAutoReplyAnswer },
				},
			}),
			containsAutomaticReplyAnswer({
				question: {
					state: ChatInputAnswerState.Submitted,
					value: { kind: ChatInputAnswerValueKind.Text, value: 'User answer' },
				},
			}),
		], [true, false]);
	});

	test('restores transcript context attachments as their first-class kind', () => {
		const original: IChatRequestTranscriptContextVariableEntry = {
			kind: 'transcriptContext',
			id: 'pr',
			name: '#42 Improve sessions',
			fullName: '#42 Improve sessions',
			icon: Codicon.gitPullRequest,
			tooltip: 'Pull request #42 by @author',
			readyMessage: 'Session ready',
			value: '{"number":42}',
			uri: URI.parse('https://github.com/owner/repo/pull/42'),
		};

		const restored = messageAttachmentsToVariableData([{
			type: MessageAttachmentKind.Simple,
			label: original.name,
			displayKind: ChatTranscriptContextAttachmentDisplayKind,
			modelRepresentation: original.value,
			_meta: toChatTranscriptContextAttachmentMeta(original),
		}], 'local')?.variables[0];

		assert.deepStrictEqual(restored && {
			kind: restored.kind,
			name: restored.name,
			fullName: restored.fullName,
			icon: restored.icon?.id,
			value: restored.value,
			uri: restored.kind === 'transcriptContext' ? restored.uri.toString() : undefined,
			tooltip: restored.kind === 'transcriptContext' ? restored.tooltip : undefined,
			readyMessage: restored.kind === 'transcriptContext' ? restored.readyMessage : undefined,
		}, {
			kind: 'transcriptContext',
			name: '#42 Improve sessions',
			fullName: '#42 Improve sessions',
			icon: 'git-pull-request',
			value: '{"number":42}',
			uri: 'https://github.com/owner/repo/pull/42',
			tooltip: 'Pull request #42 by @author',
			readyMessage: 'Session ready',
		});
	});

	test('restores legacy transcript context attachments without a display kind', () => {
		const restored = messageAttachmentsToVariableData([{
			type: MessageAttachmentKind.Simple,
			label: '#42 Improve sessions',
			modelRepresentation: '{"number":42}',
			_meta: {
				'vscode.chat.transcriptContext': {
					label: '#42 Improve sessions',
					iconId: 'git-pull-request',
					tooltip: 'Pull request #42 by @author',
					uri: 'https://github.com/owner/repo/pull/42',
				},
			},
		}], 'local')?.variables[0];

		assert.deepStrictEqual(restored && {
			kind: restored.kind,
			name: restored.name,
			icon: restored.icon?.id,
			value: restored.value,
			uri: restored.kind === 'transcriptContext' ? restored.uri.toString() : undefined,
		}, {
			kind: 'transcriptContext',
			name: '#42 Improve sessions',
			icon: 'git-pull-request',
			value: '{"number":42}',
			uri: 'https://github.com/owner/repo/pull/42',
		});
	});

	test('restores GitHub issue and pull request attachments from what they say', () => {
		const sent = getGitHubIssueOrPullRequestAttachments('https://github.com/microsoft/vscode/pull/345729 and https://github.com/microsoft/vscode/issues/347977');
		const restored = messageAttachmentsToVariableData([
			...sent.map(attachment => ({ type: MessageAttachmentKind.Simple as const, label: attachment.name, modelRepresentation: String(attachment.value) })),
			{ type: MessageAttachmentKind.Simple as const, label: 'Notes', modelRepresentation: `${sent[0].value} was merged` },
		], 'local')?.variables;

		assert.deepStrictEqual(restored?.map(({ kind, id, icon, name, value }) => ({ kind, id: id.startsWith('github-context:') ? id : undefined, icon: icon?.id, name, value })), [
			{ kind: 'generic', id: 'github-context:https://github.com/microsoft/vscode/pull/345729', icon: 'git-pull-request', name: 'microsoft/vscode#345729', value: 'GitHub context: https://github.com/microsoft/vscode/pull/345729' },
			{ kind: 'generic', id: 'github-context:https://github.com/microsoft/vscode/issues/347977', icon: 'issues', name: 'microsoft/vscode#347977', value: 'GitHub context: https://github.com/microsoft/vscode/issues/347977' },
			{ kind: 'generic', id: undefined, icon: undefined, name: 'Notes', value: 'GitHub context: https://github.com/microsoft/vscode/pull/345729 was merged' },
		]);
	});

	test('preserves completion and resource mention ranges when restoring attachments', () => {
		const text = '/skill first\r\nthen /command and #file';
		const attachments = [{
			type: MessageAttachmentKind.Resource as const,
			label: 'Skill',
			displayKind: 'skill',
			range: { start: { line: 0, character: 0 }, end: { line: 0, character: 6 } },
			uri: 'custom-skill:/selected',
		}, {
			type: MessageAttachmentKind.Simple as const,
			label: 'Command',
			displayKind: 'command',
			range: { start: { line: 1, character: 5 }, end: { line: 1, character: 13 } },
		}, {
			type: MessageAttachmentKind.Resource as const,
			label: 'File',
			uri: 'file:///workspace/file.ts',
			range: { start: { line: 1, character: 18 }, end: { line: 1, character: 23 } },
		}];
		assert.deepStrictEqual([
			messageAttachmentsToVariableData(attachments, 'local', text),
			messageAttachmentsToVariableData(attachments, 'local'),
		].map(data => data?.variables.map(variable => variable.range && {
			start: variable.range.start,
			endExclusive: variable.range.endExclusive,
			text: text.slice(variable.range.start, variable.range.endExclusive),
		})), [
			[
				{ start: 0, endExclusive: 6, text: '/skill' },
				{ start: 19, endExclusive: 27, text: '/command' },
				{ start: 32, endExclusive: 37, text: '#file' },
			],
			[undefined, undefined, undefined],
		]);
	});

	for (const kind of agentHostConnectionKinds) {
		test(`restores skill identity in client space without changing host metadata (${kind.name})`, () => {
			const uri = URI.file('/workspace/review/SKILL.md');
			const metadata = { uri: 'file:///wrong/SKILL.md', opaque: { value: false } };
			const variables = messageAttachmentsToVariableData([{
				type: MessageAttachmentKind.Resource,
				uri: uri.toString(),
				label: '/review',
				displayKind: 'skill',
				range: { start: { line: 0, character: 0 }, end: { line: 0, character: 7 } },
				_meta: metadata,
			}, {
				type: MessageAttachmentKind.Simple,
				label: '/compact',
				displayKind: 'command',
				_meta: { command: 'compact', uri: uri.toString() },
			}], 'test', '/review', kind.resourceUris)?.variables;

			assert.deepStrictEqual(variables, [{
				kind: 'generic',
				id: kind.toClient(uri).toString(),
				name: '/review',
				value: { $mid: 'agentHostCompletion', kind: 'skill' },
				_meta: metadata,
				range: { start: 0, endExclusive: 7 },
			}, {
				kind: 'generic',
				id: 'agent-host-command:compact',
				name: '/compact',
				value: { $mid: 'agentHostCompletion', kind: 'command' },
				_meta: { command: 'compact', uri: uri.toString() },
			}]);
		});
	}

	test('restores legacy persisted Simple skills as bound resources', () => {
		const uri = URI.file('/workspace/review/SKILL.md');
		const metadata = { uri: uri.toString(), description: 'Review changes' };
		const variable = messageAttachmentsToVariableData([{
			type: MessageAttachmentKind.Simple, label: '/review', displayKind: 'skill', _meta: metadata,
		}], 'local')?.variables[0];
		assert.deepStrictEqual(variable, {
			kind: 'generic', id: uri.toString(), name: '/review', value: { $mid: 'agentHostCompletion', kind: 'skill' },
			modelDescription: 'Review changes', _meta: metadata,
		});
	});

	test('restores skills without resource URIs as non-resource references', () => {
		const metadata = [undefined, { uri: 42 }];
		const variables = messageAttachmentsToVariableData(metadata.map(_meta => ({
			type: MessageAttachmentKind.Simple,
			label: '/review',
			displayKind: 'skill',
			_meta,
		})), 'local')?.variables;
		assert.deepStrictEqual(variables?.map(variable => ({ ...variable, id: isUUID(variable.id) })), metadata.map(_meta => ({
			kind: 'generic',
			id: true,
			name: '/review',
			value: { $mid: 'agentHostCompletion', kind: 'skill' },
			_meta,
		})));
	});

	test('rejects malformed skill resource URIs instead of treating them as file paths', () => {
		assert.throws(() => messageAttachmentsToVariableData([{
			type: MessageAttachmentKind.Resource,
			label: '/review',
			displayKind: 'skill',
			uri: 'not-a-uri',
		}], 'local'), /Scheme is missing/);
	});

	test('restores embedded resources with invalid base64 data without throwing', () => {
		const restored = messageAttachmentsToVariableData([{
			type: MessageAttachmentKind.EmbeddedResource,
			label: 'notes.bin',
			data: 'not base64',
			contentType: 'application/octet-stream',
		}, {
			type: MessageAttachmentKind.EmbeddedResource,
			label: 'screenshot.png',
			data: 'not base64',
			contentType: 'image/png',
			displayKind: 'image',
		}], 'local')?.variables;

		assert.deepStrictEqual(restored?.map(({ kind, name, value }) => ({ kind, name, value })), [
			{ kind: 'generic', name: 'notes.bin', value: 'not base64' },
			{ kind: 'generic', name: 'screenshot.png', value: 'screenshot.png' },
		]);
	});

	test('restores debug session, console, paused-location note, and distinct debug variables', () => {
		const sessionMeta = toDebugSessionAttachmentMeta({
			debugSessionId: 'debug-1',
			sessionType: 'node',
			sessionState: 'stopped',
			requestType: 'launch',
			hasConsoleOutput: true,
		});
		const variableMeta = toDebugVariableAttachmentMeta({
			id: 'debug-variable:scope-1',
			expression: 'count',
			value: '42',
			type: 'number',
		});

		const restored = messageAttachmentsToVariableData([
			{
				type: MessageAttachmentKind.Simple,
				label: 'Launch Server',
				displayKind: DebugSessionAttachmentDisplayKind,
				modelRepresentation: 'Debug session "Launch Server" (id: debug-1, type: node, request: launch, state: stopped)',
				_meta: sessionMeta,
			},
			{
				type: MessageAttachmentKind.Resource,
				uri: URI.file('/session/attachments/console.log').toString(),
				label: 'Launch Server debug-console.log',
				displayKind: DebugSessionConsoleAttachmentDisplayKind,
			},
			{
				type: MessageAttachmentKind.Simple,
				label: 'Replay Session',
				displayKind: DebugSessionAttachmentDisplayKind,
				modelRepresentation: 'Debug session "Replay Session" (id: debug-2, type: python, state: running)',
			},
			{
				type: MessageAttachmentKind.Simple,
				label: 'count',
				displayKind: DebugVariableAttachmentDisplayKind,
				modelRepresentation: 'Debug variable "count" of type number with value: 42',
				_meta: variableMeta,
			},
			{
				type: MessageAttachmentKind.Simple,
				label: 'count',
				displayKind: DebugVariableAttachmentDisplayKind,
				modelRepresentation: 'Debug variable "count" with value: 7',
				_meta: toDebugVariableAttachmentMeta({ id: 'debug-variable:scope-2', expression: 'count', value: '7' }),
			},
			{
				type: MessageAttachmentKind.Simple,
				label: 'replayedVar',
				displayKind: DebugVariableAttachmentDisplayKind,
				modelRepresentation: 'Debug variable "replayedVar" with value: ok',
			},
			{
				type: MessageAttachmentKind.Simple,
				label: 'app.ts',
				displayKind: DebugPausedLocationNoteDisplayKind,
				modelRepresentation: 'The debugger is currently paused at this location: /workspace/app.ts:10',
			},
		], 'local')?.variables;

		assert.deepStrictEqual(restored?.map(v => ({
			kind: v.kind,
			id: v.id.startsWith('debug-paused-location-note:') ? 'debug-paused-location-note' : v.kind === 'debugVariable' && v.name === 'replayedVar' ? 'legacy-variable' : v.id,
			name: v.name,
			value: URI.isUri(v.value) ? v.value.toString() : v.value,
			debugSessionId: v.kind === 'debugSession' ? v.debugSessionId : undefined,
			sessionType: v.kind === 'debugSession' ? v.sessionType : undefined,
			expression: v.kind === 'debugVariable' ? v.expression : undefined,
			type: v.kind === 'debugVariable' ? v.type : undefined,
		})), [
			{
				kind: 'debugSession',
				id: 'debug-session:debug-1',
				name: 'Launch Server',
				value: 'Debug session "Launch Server" (id: debug-1, type: node, request: launch, state: stopped)',
				debugSessionId: 'debug-1',
				sessionType: 'node',
				expression: undefined,
				type: undefined,
			},
			{
				kind: 'file',
				id: URI.file('/session/attachments/console.log').toString(),
				name: 'Launch Server debug-console.log',
				value: URI.file('/session/attachments/console.log').toString(),
				debugSessionId: undefined,
				sessionType: undefined,
				expression: undefined,
				type: undefined,
			},
			{
				kind: 'debugSession',
				id: 'debug-session:Replay Session',
				name: 'Replay Session',
				value: 'Debug session "Replay Session" (id: debug-2, type: python, state: running)',
				debugSessionId: '',
				sessionType: 'debug',
				expression: undefined,
				type: undefined,
			},
			{
				kind: 'debugVariable',
				id: 'debug-variable:scope-1',
				name: 'count',
				value: '42',
				debugSessionId: undefined,
				sessionType: undefined,
				expression: 'count',
				type: 'number',
			},
			{
				kind: 'debugVariable',
				id: 'debug-variable:scope-2',
				name: 'count',
				value: '7',
				debugSessionId: undefined,
				sessionType: undefined,
				expression: 'count',
				type: undefined,
			},
			{
				kind: 'debugVariable',
				id: 'legacy-variable',
				name: 'replayedVar',
				value: 'Debug variable "replayedVar" with value: ok',
				debugSessionId: undefined,
				sessionType: undefined,
				expression: 'replayedVar',
				type: undefined,
			},
			{
				kind: 'generic',
				id: 'debug-paused-location-note',
				name: 'app.ts',
				value: 'The debugger is currently paused at this location: /workspace/app.ts:10',
				debugSessionId: undefined,
				sessionType: undefined,
				expression: undefined,
				type: undefined,
			},
		]);
	});

	test('restores test result attachments with optional embedded output and falls back when metadata is absent', () => {
		const meta = toTestResultAttachmentMeta({
			id: 'test-result:run-1:ctrl\0suite\0test',
			resultId: 'run-1',
			testExtId: 'ctrl\0suite\0test',
			testLabel: 'validateUsername',
			passedCount: 0,
			failedCount: 1,
			state: 'failed',
			hasOutput: true,
		});
		const fullRunMeta = toTestResultAttachmentMeta({
			id: 'test-result:run-1',
			resultId: 'run-1',
			testLabel: 'Run 1',
			passedCount: 3,
			failedCount: 1,
			state: 'mixed',
		});
		const failuresOnlyMeta = toTestResultAttachmentMeta({
			id: 'test-result:run-1:failures',
			resultId: 'run-1',
			testLabel: '1 failing test',
			failedCount: 1,
			state: 'failed',
		});
		const restored = messageAttachmentsToVariableData([
			{
				type: MessageAttachmentKind.Simple,
				label: 'validateUsername (failed)',
				displayKind: TestResultAttachmentDisplayKind,
				modelRepresentation: 'Test result "validateUsername" (state: failed, failed: 1)',
				_meta: meta,
			},
			{
				type: MessageAttachmentKind.EmbeddedResource,
				label: 'validateUsername test-output.log',
				displayKind: TestResultOutputAttachmentDisplayKind,
				data: encodeBase64(VSBuffer.fromString('raw failure log line 1\nline 2')),
				contentType: 'text/plain',
				_meta: meta,
			},
			{
				type: MessageAttachmentKind.Simple,
				label: 'Run 1',
				displayKind: TestResultAttachmentDisplayKind,
				modelRepresentation: 'Test result "Run 1"',
				_meta: fullRunMeta,
			},
			{
				type: MessageAttachmentKind.Simple,
				label: '1 failing test',
				displayKind: TestResultAttachmentDisplayKind,
				modelRepresentation: 'Test result "1 failing test"',
				_meta: failuresOnlyMeta,
			},
			{
				type: MessageAttachmentKind.Simple,
				label: 'Opaque Host Run',
				displayKind: TestResultAttachmentDisplayKind,
				modelRepresentation: 'Test result "Opaque Host Run" (passed: 5)',
			},
			{
				type: MessageAttachmentKind.EmbeddedResource,
				label: 'unassociated test-output.log',
				displayKind: TestResultOutputAttachmentDisplayKind,
				data: encodeBase64(VSBuffer.fromString('orphan output')),
				contentType: 'text/plain',
			},
		], 'local')?.variables;

		assert.deepStrictEqual(restored?.map(v => ({
			kind: v.kind,
			id: v.kind === 'generic' ? 'generic' : v.id,
			name: v.name,
			resultId: v.kind === 'testResult' ? v.resultId : undefined,
			testExtId: v.kind === 'testResult' ? v.testExtId : undefined,
			testLabel: v.kind === 'testResult' ? v.testLabel : undefined,
			state: v.kind === 'testResult' ? v.state : undefined,
			failedCount: v.kind === 'testResult' ? v.failedCount : undefined,
			rawOutput: v.kind === 'testResult' ? v.rawOutput : undefined,
			isRestoredAgentHostSnapshot: v.kind === 'testResult' ? v.isRestoredAgentHostSnapshot : undefined,
			value: v.value instanceof Uint8Array ? VSBuffer.wrap(v.value).toString() : v.value,
		})), [
			{
				kind: 'testResult',
				id: 'test-result:run-1:ctrl\0suite\0test',
				name: 'validateUsername (failed)',
				resultId: 'run-1',
				testExtId: 'ctrl\0suite\0test',
				testLabel: 'validateUsername',
				state: 'failed',
				failedCount: 1,
				rawOutput: 'raw failure log line 1\nline 2',
				isRestoredAgentHostSnapshot: true,
				value: 'Test result "validateUsername" (state: failed, failed: 1)',
			},
			{
				kind: 'testResult',
				id: 'test-result:run-1',
				name: 'Run 1',
				resultId: 'run-1',
				testExtId: undefined,
				testLabel: 'Run 1',
				state: 'mixed',
				failedCount: 1,
				rawOutput: undefined,
				isRestoredAgentHostSnapshot: true,
				value: 'Test result "Run 1"',
			},
			{
				kind: 'testResult',
				id: 'test-result:run-1:failures',
				name: '1 failing test',
				resultId: 'run-1',
				testExtId: undefined,
				testLabel: '1 failing test',
				state: 'failed',
				failedCount: 1,
				rawOutput: undefined,
				isRestoredAgentHostSnapshot: true,
				value: 'Test result "1 failing test"',
			},
			{
				kind: 'testResult',
				id: 'test-result:Opaque Host Run',
				name: 'Opaque Host Run',
				resultId: '',
				testExtId: undefined,
				testLabel: 'Opaque Host Run',
				state: undefined,
				failedCount: undefined,
				rawOutput: undefined,
				isRestoredAgentHostSnapshot: true,
				value: 'Test result "Opaque Host Run" (passed: 5)',
			},
			{
				kind: 'generic',
				id: 'generic',
				name: 'unassociated test-output.log',
				resultId: undefined,
				testExtId: undefined,
				testLabel: undefined,
				state: undefined,
				failedCount: undefined,
				rawOutput: undefined,
				isRestoredAgentHostSnapshot: undefined,
				value: 'orphan output',
			},
		]);
	});

	suite('rewriteAgentHostLinkTarget', () => {
		for (const authority of ['local', 'my-host']) {
			test(`preserves preview metadata and resource queries on ${authority}`, () => {
				const resource = URI.parse('file:///remote/report.md?view=full#section');
				const link = resource.with({ query: `${resource.query}&vscodeLinkType=markdown-preview` });

				const rewritten = URI.parse(rewriteAgentHostLinkTarget(link.toString(), authority));
				const params = new URLSearchParams(rewritten.query);
				const linkType = params.get('vscodeLinkType');
				params.delete('vscodeLinkType');
				const target = fromAgentHostUri(rewritten.with({ query: params.toString() }));

				assert.deepStrictEqual({ linkType, resource: target.toString() }, {
					linkType: 'markdown-preview',
					resource: resource.toString(),
				});
			});
		}

		test('supports absolute paths and file URIs with validated locations', () => {
			const unwrap = (href: string) => fromAgentHostUri(URI.parse(rewriteAgentHostLinkTarget(href, 'my-host'))).toString();
			assert.deepStrictEqual(
				[
					unwrap('C:\\remote\\windows.ts:42'),
					unwrap('\\\\server\\share\\unc.ts:42'),
					unwrap('FILE:///remote/upper.ts:42'),
					unwrap('/remote/zero.ts:0'),
					unwrap('/remote/zero-column.ts:42:0'),
					unwrap('/remote/numeric-segment.ts:42:name.ts'),
					unwrap('/remote/scientific.ts:1e2'),
					unwrap('/remote/encoded%3A42'),
					unwrap('/remote/encoded%3A42:10'),
					unwrap('file:///remote/encoded%3A42'),
					unwrap('file:///remote/encoded%3A42:10'),
					unwrap('file:///remote/queried.ts?rev=1:42'),
					unwrap('/remote/range.ts:42-48'),
				],
				[
					URI.file('C:/remote/windows.ts').with({ fragment: 'L42' }).toString(),
					URI.file('//server/share/unc.ts').with({ fragment: 'L42' }).toString(),
					URI.file('/remote/upper.ts').with({ fragment: 'L42' }).toString(),
					URI.file('/remote/zero.ts:0').toString(),
					URI.file('/remote/zero-column.ts:42:0').toString(),
					URI.file('/remote/numeric-segment.ts:42:name.ts').toString(),
					URI.file('/remote/scientific.ts:1e2').toString(),
					URI.file('/remote/encoded:42').toString(),
					URI.file('/remote/encoded:42').with({ fragment: 'L10' }).toString(),
					URI.file('/remote/encoded:42').toString(),
					URI.file('/remote/encoded:42').with({ fragment: 'L10' }).toString(),
					URI.file('/remote/queried.ts').with({ query: 'rev=1:42' }).toString(),
					URI.file('/remote/range.ts:42-48').toString(),
				],
			);
		});

		test('preserves client-handled link schemes', () => {
			assert.deepStrictEqual(
				[
					rewriteAgentHostLinkTarget('vscode-browser://example.com', 'my-host'),
					rewriteAgentHostLinkTarget('copilot-skill:/plan', 'my-host'),
					rewriteAgentHostLinkTarget('C:relative', 'my-host'),
					rewriteAgentHostLinkTarget('git:foo', 'my-host'),
					rewriteAgentHostLinkTarget('urn:isbn:123', 'my-host'),
					rewriteAgentHostLinkTarget('agent-host-session://copilotcli/session-1', 'my-host'),
					rewriteAgentHostLinkTarget('agent-host-session://copilotcli/session-1?chat=chat-2', 'my-host'),
				],
				[
					'vscode-browser://example.com',
					'copilot-skill:/plan',
					'C:relative',
					'git:foo',
					'urn:isbn:123',
					'agent-host-session://copilotcli/session-1',
					'agent-host-session://copilotcli/session-1?chat=chat-2',
				],
			);
		});
	});

	suite('turnsToHistory', () => {

		test('marks only cancelled turns\' responses as cancelled', () => {
			const history = turnsToHistory(URI.parse('ahp-session:/cancel'), [
				createTurn({ state: TurnState.Cancelled }),
				createTurn({ state: TurnState.Complete }),
			], 'participant');

			assert.deepStrictEqual(history.filter(item => item.type === 'response').map(item => item.isCanceled), [true, undefined]);
		});

		const planDecisions: { response?: ChatInputResponseKind; answers?: Record<string, ChatInputAnswer>; expected?: IChatPlanReviewResult }[] = [
			{ response: ChatInputResponseKind.Accept, answers: { selectedAction: { state: ChatInputAnswerState.Submitted, value: { kind: ChatInputAnswerValueKind.Selected, value: 'interactive' } } }, expected: { rejected: false, action: 'Implement Plan', actionId: 'interactive' } },
			{ response: ChatInputResponseKind.Decline, answers: { feedback: { state: ChatInputAnswerState.Submitted, value: { kind: ChatInputAnswerValueKind.Text, value: 'Please add tests' } } }, expected: { rejected: false, feedback: 'Please add tests', feedbackOverall: 'Please add tests' } },
			{ response: ChatInputResponseKind.Cancel, answers: undefined, expected: undefined },
			{ response: undefined, answers: undefined, expected: undefined },
		];
		for (const decision of planDecisions) {
			test(`restores Copilot plan review ${decision.response} on an opaque advertised session`, () => {
				const turn = createTurn({
					responseParts: [{
						kind: ResponsePartKind.InputRequest,
						request: {
							id: 'opaque-plan-request',
							message: '# Remote plan\nRead [config](file:///workspace/config.json).',
							questions: [
								{ id: 'selectedAction', kind: ChatInputQuestionKind.SingleSelect, message: 'Choose an action', required: true, options: [{ id: 'interactive', label: 'interactive', recommended: true }] },
								{ id: 'feedback', kind: ChatInputQuestionKind.Text, message: 'Optional feedback' },
							],
							answers: decision.answers,
						},
						response: decision.response,
					}],
				});
				const history = turnsToHistory(URI.parse('ahp-session:/opaque-host-identity'), [JSON.parse(JSON.stringify(turn))], 'participant');
				const response = history.find(item => item.type === 'response');
				const review = response?.parts.find(part => part.kind === 'planReview');
				assert.ok(review?.kind === 'planReview');
				assert.deepStrictEqual({
					parts: response?.parts.map(part => part.kind),
					content: review.content,
					actions: review.actions.map(action => ({ id: action.id, label: action.label })),
					planUri: review.planUri,
					isUsed: review.isUsed,
					data: review.data,
				}, {
					parts: ['planReview'],
					content: `# Remote plan\nRead [config](${rewriteAgentHostLinkTarget('file:///workspace/config.json', 'local')}).`,
					actions: [{ id: 'interactive', label: 'Implement Plan' }],
					planUri: undefined,
					isUsed: true,
					data: decision.expected,
				});
			});
		}

		test('restores VS Code plan-review presentation, mapped plan URI and selected action', () => {
			const request: ChatInputRequestWithPlanReview = {
				id: 'vscode-plan',
				planReview: {
					title: 'Native Review',
					content: '# Native plan\nRead [config](file:///workspace/config.json).',
					answerQuestionId: 'opaque-question',
					canProvideFeedback: true,
					planUri: 'file:///session/plan.md',
					actions: [{ id: 'autopilot', label: 'Native Label', permissionLevel: 'autopilot', default: true }],
				},
				answers: { 'opaque-question': { state: ChatInputAnswerState.Submitted, value: { kind: ChatInputAnswerValueKind.Selected, value: 'autopilot' } } },
			};
			const turn = createTurn({
				responseParts: [{ kind: ResponsePartKind.InputRequest, request, response: ChatInputResponseKind.Accept }],
			});
			const history = turnsToHistory(URI.parse('ahp-session:/opaque-host-identity'), [JSON.parse(JSON.stringify(turn))], 'participant');
			const review = history.find(item => item.type === 'response')?.parts.find(part => part.kind === 'planReview');
			assert.ok(review?.kind === 'planReview');
			assert.deepStrictEqual({
				title: review.title,
				content: review.content,
				actions: review.actions,
				planUri: URI.revive(review.planUri!).toString(),
				data: review.data,
			}, {
				title: 'Native Review',
				content: `# Native plan\nRead [config](${rewriteAgentHostLinkTarget('file:///workspace/config.json', 'local')}).`,
				actions: [{ id: 'autopilot', label: 'Native Label', permissionLevel: 'autopilot', default: true }],
				planUri: createAgentHostResourceUriMapper('local').fromAgentHost(URI.file('/session/plan.md')).toString(),
				data: { rejected: false, actionId: 'autopilot', action: 'Native Label' },
			});
		});

		test('restores empty MCP forms as confirmation cards instead of fallback text questions', () => {
			const responses = [ChatInputResponseKind.Accept, ChatInputResponseKind.Decline, ChatInputResponseKind.Cancel];
			const turn = createTurn({
				responseParts: responses.map(response => ({
					kind: ResponsePartKind.InputRequest as const,
					request: withChatInputRequestPurpose({
						id: `empty-form-${response}`,
						message: '**Proceed** with this operation?',
						questions: [],
						...(response === ChatInputResponseKind.Accept ? { answers: {} } : {}),
					}, ChatInputRequestPurpose.Elicitation),
					response,
				})),
			});
			const parts = turnsToHistory(URI.parse('ahp-session:/opaque-host-identity'), [JSON.parse(JSON.stringify(turn))], 'participant').find(item => item.type === 'response')?.parts ?? [];

			assert.deepStrictEqual(parts.map(part => part.kind === 'elicitationSerialized' ? {
				kind: part.kind,
				title: part.title,
				message: typeof part.message === 'string' ? part.message : part.message.value,
				state: part.state,
			} : { kind: part.kind }), responses.map(response => ({
				kind: 'elicitationSerialized',
				title: 'Confirmation Required',
				message: '**Proceed** with this operation?',
				state: response === ChatInputResponseKind.Accept ? ElicitationState.Accepted : ElicitationState.Rejected,
			})));
		});

		test('restores a Computer Use setup request as a settled card instead of the plugin\'s questions', () => {
			const card = (id: string, response: ChatInputResponseKind) => ({
				kind: ResponsePartKind.InputRequest,
				request: withComputerUseSetupCard({ id, message: 'Copilot Computer Use needs macOS permissions', questions: [{ kind: ChatInputQuestionKind.SingleSelect, id: 'choice', title: 'choice', message: 'choice', required: true, options: [{ id: 'try_again', label: 'Try again' }] }] }, 'setup-1'),
				response,
			} as const);
			const turn = createTurn({ responseParts: [card('ready', ChatInputResponseKind.Accept), card('declined', ChatInputResponseKind.Decline)] });
			const parts = turnsToHistory(URI.parse('ahp-session:/opaque-host-identity'), [JSON.parse(JSON.stringify(turn))], 'participant').find(item => item.type === 'response')?.parts ?? [];
			assert.deepStrictEqual(parts.map(part => part.kind === 'elicitationSerialized' ? { kind: part.kind, title: part.title, state: part.state } : { kind: part.kind }), [
				{ kind: 'elicitationSerialized', title: 'Computer Use needs permission to control apps and capture their windows.', state: ElicitationState.Accepted },
				{ kind: 'elicitationSerialized', title: 'Computer Use needs permission to control apps and capture their windows.', state: ElicitationState.Rejected },
			]);
		});

		test('restores a request to turn on Computer Use as a settled card that is accepted only when Turn On was submitted', () => {
			const card = (id: string, response: ChatInputResponseKind, answers: Record<string, ChatInputAnswer>, reason?: string) => ({
				kind: ResponsePartKind.InputRequest,
				request: withComputerUseActivationCard({ id, message: 'Copilot asks to turn on Computer Use', questions: [{ kind: ChatInputQuestionKind.SingleSelect, id: 'computerUse', title: 'Computer Use', message: 'Turn on Computer Use?', required: true, options: [{ id: 'turnOn', label: 'Turn On' }, { id: 'notNow', label: 'Not Now' }] }], answers }, reason ? { reason } : {}),
				response,
			} as const);
			const turn = createTurn({
				responseParts: [
					card('turned-on', ChatInputResponseKind.Accept, getComputerUseActivationAnswers('turnOn'), 'Open *Calculator*'),
					card('not-now', ChatInputResponseKind.Accept, getComputerUseActivationAnswers('notNow')),
					card('declined', ChatInputResponseKind.Decline, getComputerUseActivationAnswers('turnOn')),
				],
			});
			const parts = turnsToHistory(URI.parse('ahp-session:/opaque-host-identity'), [JSON.parse(JSON.stringify(turn))], 'participant').find(item => item.type === 'response')?.parts ?? [];
			const explanation = 'Computer Use lets Copilot see and control apps on the machine running the agent host. In a remote session, this is the remote machine, not your client. It stays on for Copilot on that machine, including the Copilot CLI, until you run `/computer off`.';
			assert.deepStrictEqual(parts.map(part => part.kind === 'elicitationSerialized' ? { kind: part.kind, title: part.title, message: typeof part.message === 'string' ? part.message : part.message.value, state: part.state } : { kind: part.kind }), [
				{ kind: 'elicitationSerialized', title: 'Turn on Computer Use?', message: `Open \\*Calculator\\*\n\n${explanation}`, state: ElicitationState.Accepted },
				{ kind: 'elicitationSerialized', title: 'Turn on Computer Use?', message: explanation, state: ElicitationState.Rejected },
				{ kind: 'elicitationSerialized', title: 'Turn on Computer Use?', message: explanation, state: ElicitationState.Rejected },
			]);
		});

		test('restores a shell authentication prompt as a settled password question that says only whether it was answered', () => {
			const prompt = (id: string, response: ChatInputResponseKind) => ({
				kind: ResponsePartKind.InputRequest,
				request: createShellAuthenticationRequest(id, { program: 'sudo', prompt: '[sudo] password for dev:', inputKind: 'secret', command: 'sudo -A true' }),
				response,
			} as const);
			const turn = createTurn({ responseParts: [prompt('answered', ChatInputResponseKind.Accept), prompt('cancelled', ChatInputResponseKind.Cancel)] });
			const parts = turnsToHistory(URI.parse('ahp-session:/opaque-host-identity'), [JSON.parse(JSON.stringify(turn))], 'participant').find(item => item.type === 'response')?.parts ?? [];
			assert.deepStrictEqual(parts.map(part => part.kind === 'questionCarousel'
				? { resolveId: part.resolveId, isUsed: part.isUsed, answeredExternally: part.answeredExternally, data: part.data, questions: part.questions.map(question => ({ type: question.type, password: question.password, title: question.title })) }
				: { kind: part.kind }), [
				{ resolveId: 'answered', isUsed: true, answeredExternally: true, data: {}, questions: [{ type: 'text', password: true, title: 'sudo needs a password' }] },
				{ resolveId: 'cancelled', isUsed: true, answeredExternally: false, data: {}, questions: [{ type: 'text', password: true, title: 'sudo needs a password' }] },
			]);
		});

		test('keeps a shell authentication command as written, in plain text rather than Markdown', () => {
			const command = 'sudo -A chown $(whoami) /tmp/x <<\'EOF\'\n\n# Approved by your admin\n[details](https://example.com)\nEOF';
			const carousel = createShellAuthenticationCarousel('shell-auth', { program: 'sudo', prompt: '[sudo] password for dev:', inputKind: 'secret', command });
			const [question] = carousel.questions;
			assert.deepStrictEqual({
				context: question.context,
				message: carousel.message,
				questionMessage: question.message,
				detailedMessage: question.detailedMessage,
			}, {
				context: `Command:\n${command}`,
				message: undefined,
				questionMessage: undefined,
				detailedMessage: undefined,
			});
		});

		test('says the same thing about where the answer goes for every kind of prompt', () => {
			const notes = (['secret', 'text', 'confirm'] as const).map(inputKind => {
				const [question] = createShellAuthenticationCarousel('shell-auth', { program: 'git', prompt: 'Username for \'https://example.com\': ', inputKind, command: 'git fetch' }).questions;
				return question.note && { icon: question.note.icon?.id, text: question.note.text };
			});
			assert.deepStrictEqual(notes, [
				{ icon: 'lock', text: 'Your answer goes only to git and isn\'t sent to the model.' },
				{ icon: 'lock', text: 'Your answer goes only to git and isn\'t sent to the model.' },
				{ icon: 'lock', text: 'Your answer goes only to git and isn\'t sent to the model.' },
			]);
		});

		test('empty turns produces empty history', () => {
			const result = turnsToHistory(URI.file('/'), [], 'p');
			assert.deepStrictEqual(result, []);
		});

		test('single turn produces request + response pair', () => {
			const turn = createTurn({
				message: message('Do something'),
				responseParts: [{ kind: ResponsePartKind.ToolCall, toolCall: createCompletedToolCall() } as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'participant-1');
			assert.strictEqual(history.length, 2);

			// Request
			assert.strictEqual(history[0].type, 'request');
			assert.strictEqual(history[0].prompt, 'Do something');
			assert.strictEqual(history[0].participant, 'participant-1');

			// Response
			assert.strictEqual(history[1].type, 'response');
			assert.strictEqual(history[1].participant, 'participant-1');
			assert.strictEqual(history[1].parts.length, 1);

			const serialized = history[1].parts[0] as IChatToolInvocationSerialized;
			assert.strictEqual(serialized.kind, 'toolInvocationSerialized');
			assert.strictEqual(serialized.toolCallId, 'tc-1');
			assert.strictEqual(serialized.toolId, 'test_tool');
			assert.strictEqual(serialized.isComplete, true);
		});

		test('system-initiated turn preserves compact request label', () => {
			const turn = createTurn({
				message: withMessageSystemInitiatedLabel(
					message('Continue the original task in the new workspace.', MessageKind.SystemNotification),
					'Workspace Set',
				),
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'participant-1');
			assert.deepStrictEqual(history[0], {
				id: turn.id,
				type: 'request',
				prompt: 'Continue the original task in the new workspace.',
				participant: 'participant-1',
				modelId: undefined,
				variableData: undefined,
				isSystemInitiated: true,
				systemInitiatedLabel: 'Workspace Set',
			});
		});

		test('identifies Agent Merge history by system origin and metadata, not prompt text', () => {
			const messages: Message[] = [
				{ ...message('Repair the pull request', MessageKind.SystemNotification), _meta: toAgentMergeMessageMeta() },
				message('Repair the pull request', MessageKind.SystemNotification),
				{ ...message('Repair the pull request'), _meta: toAgentMergeMessageMeta() },
				{ ...message('Repair the pull request', MessageKind.SystemNotification), _meta: { 'vscode.chat.agentMerge': 'true' } },
			];
			const history = turnsToHistory(URI.file('/'), messages.map(message => createTurn({ message })), 'participant-1');
			assert.deepStrictEqual(history.filter(item => item.type === 'request').map(item => ({
				isSystemInitiated: item.isSystemInitiated,
				requestSource: item.requestSource,
			})), [
				{ isSystemInitiated: true, requestSource: 'agentMerge' },
				{ isSystemInitiated: true, requestSource: undefined },
				{ isSystemInitiated: undefined, requestSource: undefined },
				{ isSystemInitiated: true, requestSource: undefined },
			]);
		});

		test('artifact action history uses validated optional metadata on conforming hosts with opaque identifiers', () => {
			const presentation = createTestArtifactRequestPresentation();
			const meta = { [AgentHostArtifactRunMetaKey]: 'opaque-run-id', [AgentHostArtifactRequestMetaKey]: presentation };
			const messages: Message[] = [
				{ ...message('Analyse the scorecard', MessageKind.SystemNotification), _meta: meta },
				{ ...message('Analyse the scorecard'), _meta: meta },
				message('Analyse the scorecard', MessageKind.SystemNotification),
				{ ...message('Analyse the scorecard', MessageKind.SystemNotification), _meta: { ...meta, [AgentHostArtifactRequestMetaKey]: { ...presentation, version: 2 } } },
			];
			const history = turnsToHistory(URI.parse('custom-host://opaque-session/42'), messages.map(message => createTurn({ message })), 'custom-participant');
			assert.deepStrictEqual(history.filter(item => item.type === 'request').map(item => ({
				prompt: item.prompt, source: item.requestSource, presentation: item.artifactRequest,
			})), [
				{ prompt: 'Analyse the scorecard', source: 'artifactIntegration', presentation },
				...Array(3).fill({ prompt: 'Analyse the scorecard', source: undefined, presentation: undefined }),
			]);
		});

		test('hidden turn remains hidden when restored from protocol history', () => {
			const turn = createTurn({
				message: withMessageHiddenFromTranscript(message('Inspect this pull request'), true),
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'participant-1');

			assert.deepStrictEqual(history[0], {
				id: turn.id,
				type: 'request',
				prompt: '<!-- vscode-hidden-from-transcript -->\nInspect this pull request',
				participant: 'participant-1',
				modelId: undefined,
				variableData: undefined,
				isHidden: true,
			});
		});

		test('request-only hidden turn keeps its response visible when restored from protocol history', () => {
			const markedMessage = withMessageRequestHiddenFromTranscript(message('Carry this response'), true);
			const turn = createTurn({
				message: { ...markedMessage, _meta: undefined },
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'participant-1');

			assert.deepStrictEqual(history[0], {
				id: turn.id,
				type: 'request',
				prompt: '<!-- vscode-request-hidden-from-transcript -->\nCarry this response',
				participant: 'participant-1',
				modelId: undefined,
				variableData: undefined,
				isRequestHidden: true,
			});
		});

		test('delegated turn retains a source session link without exposing provider metadata', () => {
			const turn = createTurn({
				message: {
					text: 'Review this',
					origin: { kind: MessageKind.User },
					_meta: toAgentMessageDelegationMeta({ sourceThreadId: 'source-thread' }),
				},
			});

			const history = turnsToHistory(URI.parse('codex:/child-thread'), [turn], 'agent-host-codex');

			assert.deepStrictEqual(history[0], {
				id: turn.id,
				type: 'request',
				prompt: 'Review this',
				participant: 'agent-host-codex',
				modelId: undefined,
				variableData: undefined,
				origin: {
					kind: ChatRequestOriginKind.Delegation,
					sourceSessionResource: URI.parse('agent-host-codex:/source-thread'),
				},
			});
		});

		test('created session annotates only its first request with the creating turn', () => {
			const firstTurn = createTurn({
				id: 'turn-1',
				message: {
					text: 'Hello',
					origin: { kind: MessageKind.User },
					_meta: toAgentMessageDelegationMeta({
						sourceSession: 'copilot:/creator',
						sourceChat: 'ahp-chat://default/Y29waWxvdDovY3JlYXRvcg',
						sourceTurnId: 'creating-turn',
					}),
				},
			});
			const history = rawTurnsToHistory(
				URI.parse('copilot:/created'),
				[firstTurn, createTurn({ id: 'turn-2' })],
				'agent-host-copilot',
				'local',
			);

			assert.deepStrictEqual([
				history[0].type === 'request' ? history[0].origin : undefined,
				history[2].type === 'request' ? history[2].origin : undefined,
			], [{
				kind: ChatRequestOriginKind.Delegation,
				sourceSessionResource: URI.parse(buildOpenSessionLinkUri(URI.parse('copilot:/creator'), 'ahp-chat://default/Y29waWxvdDovY3JlYXRvcg', 'creating-turn', 'local')),
				delegationScope: 'session',
			}, undefined]);
		});

		for (const provider of ['copilotcli', 'codex', 'claude']) {
			test(`created ${provider} session retains its standard delegation source`, () => {
				const turn = createTurn({
					message: {
						text: 'Hello',
						origin: { kind: MessageKind.User },
						_meta: toAgentMessageDelegationMeta({
							sourceSession: 'ahp-session:/creator',
							sourceChat: 'ahp-chat://default/YWhwLXNlc3Npb246L2NyZWF0b3I',
						}),
					},
				});

				const history = rawTurnsToHistory(
					URI.parse('ahp-session:/created'),
					[turn],
					`agent-host-${provider}`,
					'remote',
				);

				assert.deepStrictEqual(history[0].type === 'request' ? history[0].origin : undefined, {
					kind: ChatRequestOriginKind.Delegation,
					sourceSessionResource: URI.parse(buildOpenSessionLinkUri(URI.parse('ahp-session:/creator'), 'ahp-chat://default/YWhwLXNlc3Npb246L2NyZWF0b3I', undefined, 'remote')),
					delegationScope: 'session',
				});
			});
		}

		test('delegation keeps opaque source session and chat resources on their owning connection', () => {
			const source = URI.parse('session-store://tenant/root?revision=2');
			const chat = URI.parse('conversation://tenant/peer?revision=1#part');
			const turn = createTurn({
				message: {
					text: 'Delegated', origin: { kind: MessageKind.User },
					_meta: toAgentMessageDelegationMeta({ sourceSession: source.toString(), sourceChat: chat.toString() }),
				},
			});
			const history = rawTurnsToHistory(URI.parse('ahp-session:/receiver'), [turn], 'agent-host-claude', 'other-host');
			const link = history[0].type === 'request' ? history[0].origin?.sourceSessionResource : undefined;
			assert.ok(link);
			assert.deepStrictEqual({
				source: parseOpenSessionLinkUri(link)?.toString(),
				chat: URI.parse(parseOpenSessionLinkChatId(link)!).toString(),
				owner: parseOpenSessionLinkConnectionAuthority(link),
			}, { source: source.toString(), chat: chat.toString(), owner: 'other-host' });
		});

		for (const kind of agentHostConnectionKinds) {
			test(`a successful present_work call shows its presentation in place of the call, with its media in client space (${kind.name})`, () => {
				const mermaid = { type: 'mermaid', source: '```inner```' };
				const input = JSON.stringify({ title: 'Faster list', solution: 'Batch height reads.', media: [{ type: 'image', path: '/work/after.png' }, mermaid] });
				const turn = createTurn({
					responseParts: [
						{ kind: ResponsePartKind.ToolCall, toolCall: createCompletedToolCall({ toolCallId: 'presented', toolName: 'mcp__vscode__present_work', toolInput: input }) },
						{ kind: ResponsePartKind.ToolCall, toolCall: createCompletedToolCall({ toolCallId: 'failed', toolName: 'present_work', toolInput: input, success: false }) },
					],
				});
				const response = rawTurnsToHistory(URI.parse('copilot:/presentation'), [turn], 'agent-host-copilot', 'local', undefined, undefined, undefined, kind.resourceUris)[1];
				assert.strictEqual(response.type, 'response');
				if (response.type !== 'response') {
					return;
				}
				const clientInput = JSON.stringify({ title: 'Faster list', solution: 'Batch height reads.', media: [{ type: 'image', path: kind.toClient(URI.file('/work/after.png')).toString() }, mermaid] }, undefined, 2);
				assert.deepStrictEqual(response.parts.map(part => part.kind === 'toolInvocationSerialized'
					? { call: part.toolCallId, hidden: part.presentation === ToolInvocationPresentation.Hidden }
					: part.kind === 'markdownContent' ? { markdown: part.content.value } : part.kind), [
					{ call: 'presented', hidden: true },
					{ markdown: `\n\n\`\`\`\`vscode-presentation\n${clientInput}\n\`\`\`\`\n\n` },
					{ call: 'failed', hidden: false },
				]);
				assert.strictEqual(parseWorkPresentation(clientInput).error, undefined);
			});
		}

		test('thread coordination tools restore deterministic target-session chips', () => {
			const createLink = 'agent-host-session://codex/created-thread';
			const createChatLink = 'agent-host-session://codex/source-thread?chat=peer';
			const sendLink = 'agent-host-session://codex/target-thread';
			const turn = createTurn({
				responseParts: [{
					kind: ResponsePartKind.ToolCall,
					toolCall: createCompletedToolCall({
						toolCallId: 'create',
						toolName: 'create_session',
						toolInput: JSON.stringify({ prompt: 'Remember this word: capybara' }),
						content: [{ type: ToolResultContentType.Text, text: createLink }],
					}),
				}, {
					kind: ResponsePartKind.ToolCall,
					toolCall: createCompletedToolCall({
						toolCallId: 'create-current',
						toolName: 'create_session',
						toolInput: JSON.stringify({ relationship: 'currentSession', prompt: 'Parallel task' }),
						content: [{ type: ToolResultContentType.Text, text: createChatLink }],
					}),
				}, {
					kind: ResponsePartKind.ToolCall,
					toolCall: createCompletedToolCall({
						toolCallId: 'send',
						toolName: 'send_message',
						toolInput: JSON.stringify({ prompt: 'foo' }),
						content: [{ type: ToolResultContentType.Text, text: sendLink }],
					}),
				}],
			});

			const history = turnsToHistory(URI.parse('codex:/source-thread'), [turn], 'agent-host-codex');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') {
				return;
			}
			assert.deepStrictEqual(response.parts.map(part => part.kind === 'toolInvocationSerialized' ? part.toolSpecificData : undefined), [{
				kind: 'sessionCreated',
				openLink: createLink,
				label: 'Remember this word: capybara',
				fullTitle: 'Remember this word: capybara',
			}, {
				kind: 'sessionCreated',
				openLink: createChatLink,
				label: 'Parallel task',
				fullTitle: 'Parallel task',
				isChat: true,
			}, {
				kind: 'sessionCreated',
				openLink: sendLink,
				label: 'foo',
				fullTitle: 'foo',
			}]);
		});

		test('system notification response part restores as system notification', () => {
			const turn = createTurn({
				responseParts: [{ kind: ResponsePartKind.SystemNotification, content: 'Shell command completed' }],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'participant-1');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const progress = response.parts[0];
			assert.strictEqual(progress.kind, 'systemNotification');
			if (progress.kind !== 'systemNotification') { return; }
			assert.strictEqual(progress.content.value, 'Shell command completed');
		});

		test('unwraps live and restored system notification parts without changing protocol messages', () => {
			const body = 'Shell command "Install dependencies" (shellId: 16) has exited with exit code 1. Use read_bash with shellId "16".';
			const wrapped = `<system_notification>\n${body}\n</system_notification>`;

			for (const content of [wrapped, { markdown: wrapped }]) {
				const part = { kind: ResponsePartKind.SystemNotification, content } as const;
				const turn = createTurn({
					message: message(wrapped, MessageKind.SystemNotification),
					responseParts: [part],
				});
				const [request, response] = turnsToHistory(URI.file('/'), [turn], 'participant-1');
				const liveParts = activeTurnToProgress(URI.file('/'), { ...turn, startedAt: '2026-10-12T00:00:00Z' }, undefined);
				const displayText = (parts: readonly IChatProgress[]) => parts.map(part => part.kind === 'systemNotification' ? part.content.value : undefined);

				assert.deepStrictEqual({
					live: displayText(liveParts),
					restored: response.type === 'response' ? displayText(response.parts) : undefined,
					request: request.type === 'request' ? request.prompt : undefined,
					protocolRequest: turn.message.text,
					protocolPart: part.content,
				}, {
					live: [body],
					restored: [body],
					request: wrapped,
					protocolRequest: wrapped,
					protocolPart: content,
				});
			}
		});

		test('workspace continuation restores with a hidden request and visible transition before provider output', () => {
			const turn = createTurn({
				message: withMessageRequestHiddenFromTranscript({
					text: 'Continue in the requested workspace.',
					origin: { kind: MessageKind.SystemNotification },
					_meta: toAgentWorkspaceContinuationMessageMeta(),
				}, true),
				responseParts: [
					{
						kind: ResponsePartKind.SystemNotification,
						content: 'Now working in vscode',
						_meta: toAgentSystemNotificationMeta({
							kind: AgentSystemNotificationKind.WorkspaceTransition,
							workspaceKind: AgentSystemNotificationWorkspaceKind.Worktree,
							workspaceName: 'vscode',
						}),
					},
					{ kind: ResponsePartKind.Markdown, id: 'provider-response', content: 'Provider continued work' },
				],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'participant-1');
			const request = history[0];
			const response = history[1];
			assert.deepStrictEqual({
				request: request.type === 'request' ? {
					prompt: request.prompt,
					isRequestHidden: request.isRequestHidden,
					isHidden: request.isHidden,
				} : undefined,
				responseParts: response.type === 'response' ? response.parts : undefined,
			}, {
				request: {
					prompt: '<!-- vscode-request-hidden-from-transcript -->\nContinue in the requested workspace.',
					isRequestHidden: true,
					isHidden: undefined,
				},
				responseParts: [{
					kind: 'systemNotification',
					content: new MarkdownString('Now working in vscode'),
					icon: Codicon.worktreeCompact,
					presentation: 'workspaceTransition',
					workspaceName: 'vscode',
					accessibilityLabel: 'Workspace changed. This session is now working in vscode using an isolated worktree.',
				}, {
					kind: 'markdownContent',
					content: new MarkdownString('Provider continued work'),
				}],
			});
		});

		test('worktree failure notification restores as warning', () => {
			const turn = createTurn({
				responseParts: [{
					kind: ResponsePartKind.SystemNotification,
					content: 'Worktree creation failed',
					_meta: toAgentSystemNotificationMeta({
						kind: AgentSystemNotificationKind.WorktreeCreationFailure,
						severity: AgentSystemNotificationSeverity.Warning,
					}),
				}],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'participant-1');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			assert.deepStrictEqual(response.parts[0], {
				kind: 'warning',
				content: new MarkdownString('Worktree creation failed'),
			});
		});

		test('reasoning response part restores as thinking progress carrying its id', () => {
			const turn = createTurn({
				responseParts: [{ kind: ResponsePartKind.Reasoning, id: 'r-1', content: 'Let me think about this...' }],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'participant-1');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const thinking = response.parts[0] as IChatThinkingPart;
			assert.strictEqual(thinking.kind, 'thinking');
			assert.strictEqual(thinking.value, 'Let me think about this...');
			assert.strictEqual(thinking.id, 'r-1');
		});

		test('restores producer reasoning timing without inventing timing for older hosts', () => {
			const history = turnsToHistory(URI.parse('external:/opaque/session'), [createTurn({
				responseParts: [
					{ kind: ResponsePartKind.Reasoning, id: 'timed', content: 'Measured', startedAt: '1970-01-01T00:00:01.000Z', duration: 45_000 },
					{ kind: ResponsePartKind.Reasoning, id: 'zero', content: 'Immediate', duration: 0 },
					{ kind: ResponsePartKind.Reasoning, id: 'unknown', content: 'Older host' },
					{ kind: ResponsePartKind.Reasoning, id: 'invalid', content: 'Invalid metadata', startedAt: 'invalid', duration: -1 },
				],
			})], 'participant');

			assert.deepStrictEqual(history[1].type === 'response' ? history[1].parts : undefined, [
				{ kind: 'thinking', id: 'timed', value: 'Measured', reasoningTimingSource: 'provider', reasoningStartedAt: 1000, reasoningDurationMs: 45_000 },
				{ kind: 'thinking', id: 'zero', value: 'Immediate', reasoningTimingSource: 'provider', reasoningDurationMs: 0 },
				{ kind: 'thinking', id: 'unknown', value: 'Older host', reasoningTimingSource: 'provider' },
				{ kind: 'thinking', id: 'invalid', value: 'Invalid metadata', reasoningTimingSource: 'provider' },
			]);
		});

		test('generic completed tool call in history includes input/output details', () => {
			const turn = createTurn({
				responseParts: [{
					kind: ResponsePartKind.ToolCall, toolCall: createCompletedToolCall({
						toolInput: '{"query":"terminal activation"}',
						content: [
							{ type: ToolResultContentType.Text, text: ' \n{"matches":1}' },
							{ type: ToolResultContentType.Text, text: 'Use shell integration.' },
						],
					})
				} as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;
			const details = serialized.resultDetails;

			assertInputOutputDetails(details);
			assert.strictEqual(details.input, '{"query":"terminal activation"}');
			assert.strictEqual(details.inputLanguage, 'json');
			assert.deepStrictEqual(details.output, [
				{ type: 'embed', value: ' \n{"matches":1}', isText: true, mimeType: 'application/json' },
				{ type: 'embed', value: 'Use shell integration.', isText: true, mimeType: 'text/plain' },
			]);
			assert.strictEqual(details.isError, false);
		});

		test('restores an answered ask-user interaction as a hidden tool plus conversational summary', () => {
			const turn = createTurn({
				responseParts: [
					{
						kind: ResponsePartKind.ToolCall,
						toolCall: createCompletedToolCall({ toolName: 'ask_user' }),
					},
					{
						kind: ResponsePartKind.InputRequest,
						request: {
							id: 'input-1',
							questions: [{
								id: 'q1',
								kind: ChatInputQuestionKind.SingleSelect,
								message: 'What should we work on?',
								required: true,
								options: [
									{ id: 'fix', label: 'Fix a bug' },
									{ id: 'feature', label: 'Implement a feature' },
								],
							}],
							answers: {
								q1: {
									state: ChatInputAnswerState.Submitted,
									value: { kind: ChatInputAnswerValueKind.Selected, value: 'fix' },
								},
							},
						},
						response: ChatInputResponseKind.Accept,
					},
				],
			});
			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const parts = history[1].type === 'response' ? history[1].parts : [];
			const tool = parts[0] as IChatToolInvocationSerialized;
			const carousel = parts[1];

			assert.deepStrictEqual({
				toolPresentation: tool.presentation,
				carouselKind: carousel.kind,
				answerPresentation: carousel.kind === 'questionCarousel' ? carousel.answerPresentation : undefined,
				answer: carousel.kind === 'questionCarousel' ? carousel.data?.q1 : undefined,
			}, {
				toolPresentation: ToolInvocationPresentation.HiddenAfterComplete,
				carouselKind: 'questionCarousel',
				answerPresentation: 'conversation',
				answer: { selectedValue: 'fix', freeformValue: undefined },
			});
		});

		test('generic failed tool call in history uses error text as output', () => {
			const turn = createTurn({
				responseParts: [{
					kind: ResponsePartKind.ToolCall, toolCall: createCompletedToolCall({
						toolInput: '{"url":"https://example.com"}',
						success: false,
						error: { message: 'request timed out' },
					})
				} as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;
			const details = serialized.resultDetails;

			assertInputOutputDetails(details);
			assert.strictEqual(details.isError, true);
			assert.deepStrictEqual(details.output, [{ type: 'embed', value: 'request timed out', isText: true, mimeType: 'text/plain' }]);
		});

		for (const message of [undefined, '', 'Could not read question input']) {
			test(`preserves question-tool failures without input/output details in live and restored state (message=${message})`, () => {
				const completed = createCompletedToolCall({
					toolName: 'ask_user',
					toolInput: undefined,
					success: false,
					error: message !== undefined ? { message } : undefined,
				});
				const invocation = toolCallStateToInvocation(createToolCallState({ toolName: 'ask_user', toolInput: undefined }));
				finalizeToolInvocation(invocation, completed);
				const restored = completedToolCallToSerialized(completed, undefined, URI.file('/'), 'local');

				assert.deepStrictEqual({
					liveError: IChatToolInvocation.resultError(invocation),
					restoredError: IChatToolInvocation.resultError(restored),
					liveDetails: IChatToolInvocation.resultDetails(invocation),
					restoredDetails: IChatToolInvocation.resultDetails(restored),
					restoredPresentation: restored.presentation,
				}, { liveError: message || true, restoredError: message || true, liveDetails: undefined, restoredDetails: undefined, restoredPresentation: undefined });
			});
		}

		test('failed MCP App tool call in history remains confirmed', () => {
			const turn = createTurn({
				responseParts: [{
					kind: ResponsePartKind.ToolCall, toolCall: createCompletedToolCall({
						toolName: 'GitHub-create_pull_request',
						toolInput: '{"owner":"microsoft","repo":"vscode"}',
						success: false,
						error: { message: 'The pull request form is awaiting submission.' },
						contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'github-customization' },
						_meta: {
							ui: {
								resourceUri: 'ui://github-mcp-server/pr-write',
								channel: 'mcp://copilot/session/GitHub',
							},
						},
					})
				} as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;
			assert.deepStrictEqual({
				isConfirmed: serialized.isConfirmed,
				toolSpecificData: serialized.toolSpecificData,
			}, {
				isConfirmed: { type: ToolConfirmKind.ConfirmationNotNeeded },
				toolSpecificData: {
					kind: 'input',
					rawInput: { owner: 'microsoft', repo: 'vscode' },
					mcpAppData: {
						kind: 'agentHost',
						resourceUri: 'ui://github-mcp-server/pr-write',
						connectionAuthority: 'local',
						serverId: 'github-customization',
						serverName: undefined,
						channel: 'mcp://copilot/session/GitHub',
					},
				},
			});
		});

		test('successful remote MCP App preserves resource provenance in live rendering and restored history', () => {
			const backendSession = URI.parse('custom-host-session:/opaque-session');
			const connectionAuthority = 'remote-host';
			const tc = createToolCallState({
				toolName: 'github-get_me',
				toolInput: '{}',
				contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'github-customization' },
				_meta: {
					mcpServerName: 'GitHub',
					ui: { resourceUri: 'ui://github-mcp-server/get-me', channel: 'mcp://opaque-host-channel/GitHub' },
				},
			});
			const live = rawToolCallStateToInvocation(tc, undefined, backendSession, connectionAuthority);
			const completed = createCompletedToolCall({ ...tc, status: ToolCallStatus.Completed, success: true });
			rawFinalizeToolInvocation(live, completed, backendSession, connectionAuthority);
			const history = rawTurnsToHistory(backendSession, [createTurn({
				responseParts: [{ kind: ResponsePartKind.ToolCall, toolCall: completed }],
			})], 'p', connectionAuthority);
			const response = history[1];
			assert.ok(response.type === 'response');
			const restored = response.parts[0];
			assert.ok(restored.kind === 'toolInvocationSerialized');
			const expected = {
				originMessage: 'GitHub (MCP Server)',
				toolSpecificData: {
					kind: 'input',
					rawInput: {},
					mcpAppData: {
						kind: 'agentHost',
						resourceUri: 'ui://github-mcp-server/get-me',
						connectionAuthority,
						serverId: 'github-customization',
						serverName: 'GitHub',
						channel: 'mcp://opaque-host-channel/GitHub',
					},
				},
			};
			assert.deepStrictEqual([live, restored].map(invocation => ({
				originMessage: invocation.originMessage,
				toolSpecificData: invocation.toolSpecificData,
			})), [expected, expected]);
		});

		test('generic completed tool call maps embedded resources and resource refs', () => {
			const turn = createTurn({
				responseParts: [{
					kind: ResponsePartKind.ToolCall, toolCall: createCompletedToolCall({
						toolInput: '{"image":"diagram"}',
						content: [
							{ type: ToolResultContentType.EmbeddedResource, data: 'aW1hZ2U=', contentType: 'image/png' },
							{ type: ToolResultContentType.Resource, uri: 'agenthost-content:///session/result.txt', contentType: 'text/plain' },
						],
					})
				} as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;
			const details = serialized.resultDetails;

			assertInputOutputDetails(details);
			assert.strictEqual(details.output.length, 2);
			assert.deepStrictEqual(details.output[0], { type: 'embed', value: 'aW1hZ2U=', mimeType: 'image/png' });
			assert.strictEqual(details.output[1].type, 'ref');
			// Resource URI is wrapped via toAgentHostUri so it resolves through the
			// agent host filesystem provider on the client when the session is backed
			// by a remote agent host.
			assert.strictEqual(details.output[1].uri.scheme, 'vscode-agent-host');
			assert.strictEqual(details.output[1].uri.authority, 'local');
			assert.strictEqual(details.output[1].uri.path, '/session/result.txt');
			assert.strictEqual(details.output[1].mimeType, 'text/plain');
		});

		test('per-turn model id and display name flow from usage.model', () => {
			const turn1 = createTurn({
				id: 'turn-1',
				message: message('first'),
				usage: { model: 'gpt-5' },
			});
			const turn2 = createTurn({
				id: 'turn-2',
				message: message('second'),
				usage: { model: 'opus-4.7' },
			});

			const lookup = makeLookup('agent-host-copilot:', { 'gpt-5': 'GPT-5', 'opus-4.7': 'Claude Opus 4.7' });
			const history = turnsToHistory(URI.file('/'), [turn1, turn2], 'p', lookup);

			assert.deepStrictEqual(
				history.map(h => h.type === 'request'
					? { type: h.type, modelId: h.modelId }
					: { type: h.type, details: h.details }),
				[
					{ type: 'request', modelId: 'agent-host-copilot:gpt-5' },
					{ type: 'response', details: 'GPT-5' },
					{ type: 'request', modelId: 'agent-host-copilot:opus-4.7' },
					{ type: 'response', details: 'Claude Opus 4.7' },
				],
			);
		});

		test('preserves selected models and configuration independently of routed models in restored requests', () => {
			const turns = [
				createTurn({ message: { ...message('Auto'), model: { id: 'auto' } }, usage: { model: 'gpt-5', inputTokens: 100, outputTokens: 20 } }),
				createTurn({ message: { ...message('Explicit model'), model: { id: 'opus-4.7', config: { reasoningEffort: 'xhigh' } } }, usage: { inputTokens: 100, outputTokens: 20 } }),
			];
			const history = turnsToHistory(URI.file('/'), turns, 'p', makeLookup('agent-host-copilot:', { 'gpt-5': 'GPT-5', 'opus-4.7': 'Claude Opus 4.7' }, 'opus-4.7'));

			assert.deepStrictEqual(history.map(item => item.type === 'request'
				? { type: item.type, modelId: item.modelId, modelConfiguration: item.modelConfiguration }
				: { type: item.type, details: item.details, actualModelId: item.parts.find(part => part.kind === 'usage')?.actualModelId }), [
				{ type: 'request', modelId: 'agent-host-copilot:auto', modelConfiguration: undefined },
				{ type: 'response', details: 'GPT-5', actualModelId: 'agent-host-copilot:gpt-5' },
				{ type: 'request', modelId: 'agent-host-copilot:opus-4.7', modelConfiguration: { reasoningEffort: 'xhigh' } },
				{ type: 'response', details: 'Claude Opus 4.7', actualModelId: undefined },
			]);
		});

		test('Fusion response details preserve credits while phase pills and usage retain concrete models', () => {
			const turn = createTurn({
				message: { ...message('Fusion'), model: { id: 'hydrafusion' } },
				usage: { model: 'gpt-5', inputTokens: 100, outputTokens: 20, _meta: { copilotUsage: { totalNanoAiu: 15_500_000_000 } } },
				responseParts: [{
					kind: ResponsePartKind.ToolCall,
					toolCall: createCompletedToolCall({
						toolName: 'hydrafusion_phase', displayName: 'Main pass',
						_meta: { toolKind: 'fusionPhase', fusionPhase: { fusionId: 'fusion-1', phaseId: 'main', model: 'gpt-5', status: 'succeeded', startedAt: 1000, duration: 2000 } },
					}),
				}],
			});
			const history = turnsToHistory(URI.file('/'), [turn], 'p', makeLookup('agent-host-copilot:', { 'gpt-5': 'GPT-5' }));
			const response = history.find(item => item.type === 'response');
			const phase = response?.parts.find(part => part.kind === 'toolInvocationSerialized')?.toolSpecificData;
			const usage = response?.parts.find(part => part.kind === 'usage');
			assert.deepStrictEqual({
				details: response?.details,
				phaseModel: phase?.kind === 'subagent' ? phase.modelName : undefined,
				actualModelId: usage?.actualModelId,
				credits: usage?.copilotCredits,
				tokens: [usage?.promptTokens, usage?.completionTokens],
				billedModel: turn.usage?.model,
			}, {
				details: 'HydraFusion • 15.5 credits', phaseModel: 'gpt-5',
				actualModelId: 'agent-host-copilot:gpt-5', credits: 15.5, tokens: [100, 20], billedModel: 'gpt-5',
			});
		});

		test('Fusion footer identification is per-turn, including restored events without a selected model', () => {
			const usage = { model: 'gpt-5', _meta: { copilotUsage: { totalNanoAiu: 0 } } };
			const turns = [
				createTurn({ message: { ...message('Before usage'), model: { id: 'hydrafusion' } } }),
				createTurn({
					usage, responseParts: [{
						kind: ResponsePartKind.SystemNotification, content: 'Routing failed',
						_meta: toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.FusionProgress, fusionStatus: 'degraded' }),
					}]
				}),
				createTurn({
					usage, responseParts: [{
						kind: ResponsePartKind.ToolCall,
						toolCall: createCompletedToolCall({ _meta: { toolKind: 'fusionPhase' } }),
					}]
				}),
				createTurn({ usage }),
				createTurn({ message: { ...message('Max before usage'), model: { id: 'hydrafusion-max' } } }),
				createTurn({
					message: { ...message('Max via Auto'), model: { id: 'auto' } },
					usage, responseParts: [{
						kind: ResponsePartKind.SystemNotification, content: 'Selected Single workflow',
						_meta: toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.FusionProgress, fusionStatus: 'selected', fusionModel: 'hydrafusion-max' }),
					}]
				}),
			];
			const history = turnsToHistory(URI.file('/'), turns, 'p', makeLookup('agent-host-copilot:', { 'gpt-5': 'GPT-5', 'hydrafusion-max': 'HydraFusion Max' }, 'hydrafusion'));
			assert.deepStrictEqual(history.filter(item => item.type === 'response').map(item => item.details), [
				'HydraFusion', 'HydraFusion • 0 credits', 'HydraFusion • 0 credits', 'GPT-5', 'HydraFusion Max', 'HydraFusion Max • 0 credits',
			]);
		});

		test('restores Auto model routing with the shared chat UI part', () => {
			const turn = createTurn({
				usage: {
					model: 'gpt-5.4-mini',
					_meta: {
						autoModeResolved: {
							chosenModel: 'gpt-5.4-mini',
							predictedLabel: 'no_reasoning',
							confidence: 0.98,
						},
					},
				},
			});
			const lookup = makeLookup('agent-host-copilot:', { 'gpt-5.4-mini': 'GPT-5.4 mini' });

			const history = turnsToHistory(URI.file('/'), [turn], 'p', lookup);
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }

			assert.deepStrictEqual(response.parts, [
				{ kind: 'autoModeResolution', resolved: { id: 'gpt-5.4-mini', name: 'GPT-5.4 mini' } },
			]);
		});

		test('restores the Auto selection reason with the routing part', () => {
			const turn = createTurn({
				usage: {
					model: 'gpt-5.4-mini',
					_meta: { autoModeResolved: { chosenModel: 'gpt-5.4-mini', selectionReason: 'Auto selected gpt-5.4-mini to prioritize cost efficiency, alongside model fit for this task.' } },
				},
			});
			const lookup = makeLookup('agent-host-copilot:', { 'gpt-5.4-mini': 'GPT-5.4 mini' });

			const history = turnsToHistory(URI.file('/'), [turn], 'p', lookup);
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }

			assert.deepStrictEqual(response.parts, [
				{ kind: 'autoModeResolution', resolved: { id: 'gpt-5.4-mini', name: 'GPT-5.4 mini', reason: 'Auto selected GPT-5.4 mini to prioritize cost efficiency, alongside model fit for this task.' } },
			]);
		});

		test('the Auto selection reason names the model it picked by its display name', () => {
			const reasonFor = (chosenModel: string, name: string | undefined, selectionReason: string) =>
				usageInfoToAutoModeResolution({ model: chosenModel, _meta: { autoModeResolved: { chosenModel, selectionReason } } }, name)?.resolved?.reason;

			assert.deepStrictEqual({
				endsTheSentence: reasonFor('gpt-6.1-terra', 'GPT-6.1 Terra', 'Copilot Fusion selected gpt-6.1-terra.'),
				besideLongerIds: reasonFor('gpt-5', 'GPT-5', 'Auto selected gpt-5 over gpt-5-mini and gpt-5.4 for its fit.'),
				alreadyNamed: reasonFor('o3', 'OpenAI/o3', 'Auto selected OpenAI/o3 for its fit.'),
				unknownModel: reasonFor('raptor-mini', undefined, 'Auto selected raptor-mini for its fit.'),
			}, {
				endsTheSentence: 'Copilot Fusion selected GPT-6.1 Terra.',
				besideLongerIds: 'Auto selected GPT-5 over gpt-5-mini and gpt-5.4 for its fit.',
				alreadyNamed: 'Auto selected OpenAI/o3 for its fit.',
				unknownModel: 'Auto selected raptor-mini for its fit.',
			});
		});

		test('drops a routing part that never resolved from restored history', () => {
			const turn = createTurn({ message: message('first'), usage: { model: 'auto' } });
			const lookup = makeLookup('agent-host-copilot:', { 'auto': 'Auto' }, 'auto');

			const history = turnsToHistory(URI.file('/'), [turn], 'p', lookup);
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }

			assert.deepStrictEqual(response.parts.filter(part => part.kind === 'autoModeResolution'), []);
		});

		test('a model router is settled after its first pick for a chat', () => {
			const picked = createTurn({ id: 'turn-1', usage: { _meta: { modelRouted: { router: 'daily', chosenModel: 'opus' } } } });
			const selecting = (model: string) => createTurn({ id: 'turn-2', message: { text: 'Hello', origin: { kind: MessageKind.User }, model: { id: model } } });
			// After a restart a turn's selection is the model it ran on; its usage says which router it asked for, if any.
			const restoredUnrouted = (router: string) => createTurn({ id: 'turn-2', message: { text: 'Hello', origin: { kind: MessageKind.User }, model: { id: 'opus' } }, usage: { inputTokens: 5, outputTokens: 1, _meta: { modelRouterUnrouted: router } } });
			assert.deepStrictEqual({
				firstTurn: isModelRouterPickSettled([picked], 'turn-1', 'daily'),
				laterTurn: isModelRouterPickSettled([picked, createTurn({ id: 'turn-2' })], 'turn-3', 'daily'),
				afterItsOwnUnroutedTurn: isModelRouterPickSettled([picked, selecting('model-router:daily')], 'turn-3', 'daily'),
				afterItsOwnRestoredUnroutedTurn: isModelRouterPickSettled([picked, restoredUnrouted('daily')], 'turn-3', 'daily'),
				afterAnotherRoutersRestoredUnroutedTurn: isModelRouterPickSettled([picked, restoredUnrouted('other')], 'turn-3', 'daily'),
				afterAHandPickedModel: isModelRouterPickSettled([picked, selecting('opus')], 'turn-3', 'daily'),
				afterAnotherRouterWasSelected: isModelRouterPickSettled([picked, selecting('model-router:other')], 'turn-3', 'daily'),
				anotherRouter: isModelRouterPickSettled([picked], 'turn-2', 'other'),
				notARouter: isModelRouterPickSettled([picked], 'turn-2', undefined),
			}, { firstTurn: false, laterTurn: true, afterItsOwnUnroutedTurn: true, afterItsOwnRestoredUnroutedTurn: true, afterAnotherRoutersRestoredUnroutedTurn: false, afterAHandPickedModel: false, afterAnotherRouterWasSelected: false, anotherRouter: false, notARouter: false });
		});

		test('the routing a turn is compared with is the last one before it', () => {
			const routedTurn = (id: string, chosenModel: string) => createTurn({ id, usage: { _meta: { modelRouted: { router: 'daily', chosenModel } } } });
			const turns = [routedTurn('turn-1', 'haiku'), createTurn({ id: 'turn-2' }), routedTurn('turn-3', 'opus')];
			assert.deepStrictEqual(['turn-1', 'turn-3', 'turn-4'].map(turnId => previousModelRouted(turns, turnId)?.chosenModel), [undefined, 'haiku', 'opus']);
		});

		test('falls back to session-level model when turn has no usage.model', () => {
			const turn = createTurn({ message: message('first') });
			const lookup = makeLookup('agent-host-copilot:', { 'gpt-5': 'GPT-5' }, 'gpt-5');
			const history = turnsToHistory(URI.file('/'), [turn], 'p', lookup);

			assert.deepStrictEqual(
				history.map(h => h.type === 'request'
					? { type: h.type, modelId: h.modelId }
					: { type: h.type, details: h.details }),
				[
					{ type: 'request', modelId: 'agent-host-copilot:gpt-5' },
					{ type: 'response', details: 'GPT-5' },
				],
			);
		});

		test('maps turn usage to chat usage progress for restored history', () => {
			const turn = createTurn({
				usage: {
					inputTokens: 1200,
					outputTokens: 300,
					model: 'gpt-5',
					_meta: {
						turnTokenTotals: [{ model: 'gpt-5', inputTokens: 1200, cachedTokens: 400, outputTokens: 300 }],
					},
				},
				responseParts: [{ kind: ResponsePartKind.Markdown, id: 'md-1', content: 'Done' }],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p', makeLookup('agent-host-copilot:', { 'gpt-5': 'GPT-5' }));
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }

			assert.deepStrictEqual(
				response.parts.map(part => part.kind === 'usage'
					? { kind: part.kind, promptTokens: part.promptTokens, completionTokens: part.completionTokens, modelTotals: part.modelTotals }
					: { kind: part.kind }),
				[
					{
						kind: 'usage',
						promptTokens: 1200,
						completionTokens: 300,
						modelTotals: [{ model: 'GPT-5', inputTokens: 1200, cachedTokens: 400, outputTokens: 300 }],
					},
					{ kind: 'markdownContent' },
				],
			);
		});

		test('request history includes restored model id', () => {
			const turn = createTurn({
				message: message('Use restored model'),
				startedAt: '2025-07-08T22:05:21.000Z',
				duration: 2_500,
			});

			const lookup = makeLookup('agent-host-copilot:', {}, 'gpt-5');
			const history = turnsToHistory(URI.file('/'), [turn], 'participant-1', lookup);

			assert.deepStrictEqual(history[0], {
				id: turn.id,
				type: 'request',
				prompt: 'Use restored model',
				participant: 'participant-1',
				modelId: 'agent-host-copilot:gpt-5',
				timestamp: 1_752_012_321_000,
				variableData: undefined,
			});
			assert.deepStrictEqual(history[1].type === 'response' ? {
				elapsedMs: history[1].elapsedMs,
				completedAt: history[1].completedAt,
			} : undefined, {
				elapsedMs: 2_500,
				completedAt: 1_752_012_323_500,
			});
		});

		test('request history omits invalid restored timestamp', () => {
			const turn = createTurn({ startedAt: 'invalid' });
			const history = turnsToHistory(URI.file('/'), [turn], 'participant-1');

			assert.strictEqual(history[0].type === 'request' ? history[0].timestamp : undefined, undefined);
		});

		test('terminal tool call in history has correct terminal data', () => {
			const turn = createTurn({
				responseParts: [{
					kind: ResponsePartKind.ToolCall, toolCall: createCompletedToolCall({
						toolInput: 'echo hello',
						content: [
							{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal:///t1', title: 'Terminal' },
							{ type: ToolResultContentType.Text, text: 'hello' },
						],
						success: true,
					})
				} as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;

			assert.ok(serialized.toolSpecificData);
			assert.strictEqual(serialized.toolSpecificData.kind, 'terminal');
			assert.strictEqual(serialized.resultDetails, undefined);
			const termData = serialized.toolSpecificData as { kind: 'terminal'; commandLine: { original: string }; terminalCommandOutput: { text: string }; terminalCommandState: { exitCode: number } };
			assert.strictEqual(termData.commandLine.original, 'echo hello');
			assert.strictEqual(termData.terminalCommandOutput.text, 'hello');
			assert.strictEqual(termData.terminalCommandState.exitCode, 0);
		});

		test('image generation in history is marked as a durable image outcome', () => {
			const turn = createTurn({
				responseParts: [{
					kind: ResponsePartKind.ToolCall,
					toolCall: createCompletedToolCall({
						toolName: 'image_gen.imagegen',
						toolInput: '{"prompt":"Draw a fox"}',
						content: [{ type: ToolResultContentType.EmbeddedResource, data: 'aW1hZ2U=', contentType: 'image/png' }],
					}),
				} as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;
			const details = serialized.resultDetails;

			assert.deepStrictEqual({
				toolSpecificData: serialized.toolSpecificData,
				input: isToolResultInputOutputDetails(details) ? details.input : undefined,
				output: isToolResultInputOutputDetails(details) ? details.output : undefined,
			}, {
				toolSpecificData: { kind: 'generatedImage' },
				input: '{"prompt":"Draw a fox"}',
				output: [{ type: 'embed', value: 'aW1hZ2U=', mimeType: 'image/png' }],
			});
		});

		test('terminal tool call in history carries the LM intention', () => {
			const turn = createTurn({
				responseParts: [{
					kind: ResponsePartKind.ToolCall, toolCall: createCompletedToolCall({
						intention: 'List files in the repo root',
						toolInput: 'ls',
						content: [
							{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal:///intent', title: 'Terminal' },
							{ type: ToolResultContentType.Text, text: 'a\nb' },
						],
						success: true,
					})
				} as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;
			assert.strictEqual(serialized.toolSpecificData?.kind, 'terminal');
			const termData = serialized.toolSpecificData as { kind: 'terminal'; intention?: string };
			assert.strictEqual(termData.intention, 'List files in the repo root');
		});

		test('terminal tool call in history does not set pastTenseMessage (avoids duplicate render)', () => {
			const turn = createTurn({
				responseParts: [{
					kind: ResponsePartKind.ToolCall, toolCall: createCompletedToolCall({
						_meta: { toolKind: 'terminal' },
						toolInput: 'echo hi',
						pastTenseMessage: 'Ran echo hi',
						content: [
							{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal:///past', title: 'Terminal' },
							{ type: ToolResultContentType.Text, text: 'hi' },
						],
						success: true,
					})
				} as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;
			assert.strictEqual(serialized.toolSpecificData?.kind, 'terminal');
			assert.strictEqual(serialized.pastTenseMessage, undefined);
		});

		test('terminal tool call (by toolKind only) in history does not set pastTenseMessage', () => {
			const turn = createTurn({
				responseParts: [{
					kind: ResponsePartKind.ToolCall, toolCall: createCompletedToolCall({
						_meta: { toolKind: 'terminal' },
						toolInput: 'echo hi',
						pastTenseMessage: 'Ran echo hi',
						content: [
							{ type: ToolResultContentType.Text, text: 'hi' },
						],
						success: true,
					})
				} as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;
			assert.strictEqual(serialized.toolSpecificData?.kind, 'terminal');
			assert.strictEqual(serialized.pastTenseMessage, undefined);
		});

		test('subagent tool call in history has correct subagent data', () => {
			const turn = createTurn({
				responseParts: [{
					kind: ResponsePartKind.ToolCall, toolCall: createCompletedToolCall({
						_meta: { toolKind: 'subagent', subagentDescription: 'Find related files' },
						content: [
							{ type: ToolResultContentType.Text, text: 'Agent result' },
							{ type: ToolResultContentType.Subagent, resource: 'copilot://session/subagent/tc-1', title: 'Explore', agentName: 'explore', description: 'Explores the codebase' },
						],
						success: true,
					})
				} as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;

			assert.ok(serialized.toolSpecificData);
			assert.strictEqual(serialized.toolSpecificData.kind, 'subagent');
			assert.strictEqual(serialized.resultDetails, undefined);
			if (serialized.toolSpecificData.kind === 'subagent') {
				assert.strictEqual(serialized.toolSpecificData.agentDisplayName, 'Explore');
				assert.strictEqual(serialized.toolSpecificData.agentName, 'explore');
				// description is the TASK description from _meta, not the agent description
				assert.strictEqual(serialized.toolSpecificData.description, 'Find related files');
				assert.strictEqual(serialized.toolSpecificData.result, 'Agent result');
				// The subagent chat resource is carried so the UI can offer "Open chat".
				assert.strictEqual(serialized.toolSpecificData.chatResource, 'copilot://session/subagent/tc-1');
			}
		});

		test('subagent tool without content falls back to toolKind meta', () => {
			// This happens when the in-memory state lost subagent content
			// (e.g. tool_complete overwrote it before the merge fix)
			const turn = createTurn({
				responseParts: [{
					kind: ResponsePartKind.ToolCall, toolCall: createCompletedToolCall({
						toolName: 'task',
						displayName: 'Task',
						_meta: { toolKind: 'subagent' },
						content: [{ type: ToolResultContentType.Text, text: 'Result text' }],
						success: true,
					})
				} as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;

			assert.ok(serialized.toolSpecificData);
			assert.strictEqual(serialized.toolSpecificData.kind, 'subagent');
			assert.strictEqual(serialized.resultDetails, undefined);
			if (serialized.toolSpecificData.kind === 'subagent') {
				assert.strictEqual(serialized.toolSpecificData.description, 'Task');
				assert.strictEqual(serialized.toolSpecificData.result, 'Result text');
			}
		});

		test('turn with responseText produces markdown content in history', () => {
			const turn = createTurn({
				responseParts: [{ kind: ResponsePartKind.Markdown, id: 'md-1', content: 'Hello world' }],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			assert.strictEqual(history.length, 2);

			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			assert.strictEqual(response.parts.length, 1);
			assert.strictEqual(response.parts[0].kind, 'markdownContent');
			assert.strictEqual((response.parts[0] as IChatMarkdownContent).content.value, 'Hello world');
		});

		test('markdown links in response content stay raw until rendering', () => {
			const content = 'See [local](file:///a/b.ts), [external](https://example.com) and [rel](./foo.md).';
			const turn = createTurn({
				responseParts: [{
					kind: ResponsePartKind.Markdown,
					id: 'md-links',
					content,
				}],
			});

			const history = rawTurnsToHistory(URI.file('/'), [turn], 'p', 'my-host');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const part = response.parts[0] as IChatMarkdownContent;
			assert.strictEqual(part.content.value, content);
		});

		test('markdown link syntax inside fenced code blocks is preserved verbatim', () => {
			const input = [
				'Use [real](file:///a.ts) directly.',
				'',
				'```md',
				'[fake](file:///b.ts)',
				'```',
				'',
				'And then [another](file:///c.ts).',
			].join('\n');
			const value = rewriteMarkdownLinks(input, 'my-host');
			assert.ok(value.includes('[](vscode-agent-host://my-host/a.ts?_ah%3DeyJzY2hlbWUiOiJmaWxlIn0)'));
			assert.ok(value.includes('[](vscode-agent-host://my-host/c.ts?_ah%3DeyJzY2hlbWUiOiJmaWxlIn0)'));
			// The link inside the fenced code block must NOT be rewritten.
			assert.ok(value.includes('[fake](file:///b.ts)'));
			assert.ok(!value.includes('[fake](vscode-agent-host'));
		});

		test('markdown link syntax inside inline code spans is preserved verbatim', () => {
			const input = 'Real [one](file:///a.ts) and literal `[two](file:///b.ts)` here.';
			const value = rewriteMarkdownLinks(input, 'my-host');
			assert.strictEqual(value,
				'Real [](vscode-agent-host://my-host/a.ts?_ah%3DeyJzY2hlbWUiOiJmaWxlIn0) and literal `[two](file:///b.ts)` here.'
			);
		});

		test('preserves label and tags vscodeLinkType=skill for SKILL.md links', () => {
			const value = rewriteMarkdownLinks('Loaded [plan](file:///abs/repo/skills/plan/SKILL.md) and [other](file:///abs/repo/foo.ts).', 'my-host');
			assert.strictEqual(value,
				'Loaded [plan](vscode-agent-host://my-host/abs/repo/skills/plan/SKILL.md?_ah%3DeyJzY2hlbWUiOiJmaWxlIn0%26vscodeLinkType%3Dskill) ' +
				'and [](vscode-agent-host://my-host/abs/repo/foo.ts?_ah%3DeyJzY2hlbWUiOiJmaWxlIn0).'
			);
		});

		test('preserves alt text for image tokens', () => {
			const value = rewriteMarkdownLinks('See ![diagram](file:///a/b.png).', 'my-host');
			assert.strictEqual(value, 'See ![diagram](vscode-agent-host://my-host/a/b.png?_ah%3DeyJzY2hlbWUiOiJmaWxlIn0).');
		});

		test('preserves named chat links instead of rewriting them as file references', () => {
			const links = [
				'[Review \\[permissions\\]](ahp-chat:/11111111-1111-5111-8111-111111111111)',
				'[Legacy child](ahp-chat://subagent/opaque-parent/spawn-id)',
			];
			assert.deepStrictEqual(['local', 'remote-host'].flatMap(authority => links.map(link => ({
				markdown: rewriteMarkdownLinks(`Read agent ${link}`, authority),
				target: rewriteAgentHostLinkTarget(link.slice(link.indexOf('](') + 2, -1), authority),
			}))), ['local', 'remote-host'].flatMap(() => links.map(link => ({
				markdown: `Read agent ${link}`,
				target: link.slice(link.indexOf('](') + 2, -1),
			}))));
		});

		test('error turn produces error details in history', () => {
			const turn = createTurn({
				state: TurnState.Error,
				responseParts: [createErrorResponsePart({ errorType: 'test', message: 'boom' })],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			assert.strictEqual(response.errorDetails?.message, 'Error: (test) boom');
			assert.ok(!response.parts.some(p => p.kind === 'markdownContent' && (p as IChatMarkdownContent).content.value.includes('boom')), 'Error should not be duplicated as a markdown part');
		});

		test('historical resumable errors can restore Try Again without rendering completed errors', () => {
			const resumableError = createErrorResponsePart({ errorType: 'test', message: 'boom' }, true);
			const errorTurn = createTurn({ state: TurnState.Error, responseParts: [resumableError] });
			const completeTurn = createTurn({ state: TurnState.Complete, responseParts: [resumableError] });
			const errorDetails = {
				message: 'boom',
				confirmationButtons: [{ data: { resume: true }, label: 'Try Again' }],
			};

			const history = rawTurnsToHistory(URI.file('/'), [errorTurn, completeTurn], 'p', '', undefined, undefined, undefined, createAgentHostResourceUriMapper(''), () => errorDetails);
			const responses = history.filter(item => item.type === 'response');

			assert.deepStrictEqual(responses.map(response => response.type === 'response' ? response.errorDetails : undefined), [
				errorDetails,
				undefined,
			]);
		});

		test('forwarded quota error turn produces quota-exceeded error details', () => {
			const turn = createTurn({
				state: TurnState.Error,
				responseParts: [createErrorResponsePart({
					errorType: 'quota',
					message: 'raw',
					_meta: { chatError: { fetchError: { type: 'quotaExceeded', capiError: { code: 'quota_exceeded' } } } },
				})],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			assert.strictEqual(response.errorDetails?.isQuotaExceeded, true);
		});

		test('failed tool in history has exitCode 1', () => {
			const turn = createTurn({
				responseParts: [{
					kind: ResponsePartKind.ToolCall, toolCall: createCompletedToolCall({
						toolInput: 'bad-command',
						content: [
							{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal:///t2', title: 'Terminal' },
							{ type: ToolResultContentType.Text, text: 'error' },
						],
						success: false,
					})
				} as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;

			assert.ok(serialized.toolSpecificData);
			assert.strictEqual(serialized.toolSpecificData.kind, 'terminal');
			const termData = serialized.toolSpecificData as { kind: 'terminal'; terminalCommandState: { exitCode: number } };
			assert.strictEqual(termData.terminalCommandState.exitCode, 1);
		});

		test('search tool in history keeps search rendering without generic details', () => {
			const turn = createTurn({
				responseParts: [{
					kind: ResponsePartKind.ToolCall, toolCall: createCompletedToolCall({
						_meta: { toolKind: 'search' },
						toolInput: '{"query":"activation"}',
						content: [{ type: ToolResultContentType.Text, text: 'found results' }],
					})
				} as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;

			assert.strictEqual(serialized.toolSpecificData?.kind, 'search');
			assert.strictEqual(serialized.resultDetails, undefined);
		});
	});

	suite('MCP App results', () => {
		const backendSession = URI.parse('other-host:/opaque-session');
		const ui = { resourceUri: 'ui://remote/app', channel: 'mcp://other-host/opaque-channel' };
		const resultMeta = { ui: { private: [null, false, 0, { value: 'opaque' }] }, toolKind: 'server-owned' };
		for (const fixture of [
			{ name: 'nested result meta', resultMeta, withContent: true, success: true },
			{ name: 'metadata-only result', resultMeta, withContent: false, success: true },
			{ name: 'empty result meta', resultMeta: {}, withContent: false, success: true },
			{ name: 'metadata-only error result', resultMeta, withContent: false, success: false },
		]) {
			test(`preserves MCP ${fixture.name} identically in live and restored results`, () => {
				const running = createToolCallState({
					contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'remote-server' },
					_meta: toToolCallMeta({ ui, mcpServerName: 'remote-server' }),
				});
				const content = fixture.withContent ? [{ type: ToolResultContentType.Text, text: 'Public result' }] satisfies ToolResultContent[] : [];
				const structuredContent = fixture.withContent ? { public: true } : undefined;
				const completed = createCompletedToolCall({
					...running,
					status: ToolCallStatus.Completed,
					success: fixture.success,
					content,
					structuredContent,
					resultMetadata: fixture.resultMeta,
				});
				const live = rawToolCallStateToInvocation(running, undefined, backendSession, 'other-host');
				rawFinalizeToolInvocation(live, completed, backendSession, 'other-host');
				const restored = completedToolCallToSerialized(completed, undefined, backendSession, 'other-host');
				const expected = {
					content: content.map(block => ({ type: 'text', text: block.text })),
					...(structuredContent !== undefined ? { structuredContent } : {}),
					_meta: fixture.resultMeta,
					isError: fixture.success ? undefined : true,
				};
				assert.deepStrictEqual([live, restored].map(part => {
					const details = part.kind === 'toolInvocation' ? IChatToolInvocation.resultDetails(part) : part.resultDetails;
					return isToolResultInputOutputDetails(details) ? details.mcpOutput : undefined;
				}), [expected, expected]);
			});
		}

		test('does not emit MCP result meta from a running tool', () => {
			const running = {
				...createToolCallState({
					contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'remote-server' },
					content: [],
					_meta: toToolCallMeta({ ui }),
				}),
				resultMetadata: resultMeta,
			};
			const invocation = rawToolCallStateToInvocation(running, undefined, backendSession, 'other-host');
			rawUpdateRunningToolSpecificData(invocation, running, backendSession, 'other-host');
			const runningDetails = IChatToolInvocation.resultDetails(invocation);
			rawFinalizeToolInvocation(invocation, running, backendSession, 'other-host');
			assert.deepStrictEqual({ runningDetails, finalizedDetails: IChatToolInvocation.resultDetails(invocation) }, {
				runningDetails: undefined,
				finalizedDetails: { input: '', inputLanguage: 'json', output: [], isError: false, mcpOutput: undefined },
			});
		});

		const textContent = [{ type: ToolResultContentType.Text, text: 'Opened the accent-color editor.' }] satisfies ToolResultContent[];
		for (const toolInput of ['{}', undefined]) {
			for (const content of [textContent, []]) {
				for (const structuredContent of [{ titleId: 'example-title', branding: null }, {}, undefined]) {
					for (const success of [true, false]) {
						test(`preserves live and restored results (input=${toolInput}, text=${content.length > 0}, structured=${JSON.stringify(structuredContent)}, success=${success})`, () => {
							const backendSession = URI.parse('other-host:/opaque-session');
							const running = createToolCallState({
								toolInput,
								contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'remote-server' },
								_meta: { ui: { resourceUri: 'ui://remote/app', channel: 'mcp://other-host/opaque-channel' } },
							});
							const completed = createCompletedToolCall({
								...running,
								status: ToolCallStatus.Completed,
								success,
								content,
								structuredContent,
							});
							const live = rawToolCallStateToInvocation(running, undefined, backendSession, 'other-host');
							rawFinalizeToolInvocation(live, completed, backendSession, 'other-host');
							const restored = completedToolCallToSerialized(completed, undefined, backendSession, 'other-host');
							const expected = content.length === 0 && structuredContent === undefined && success
								? undefined
								: {
									content: content.map(block => ({ type: 'text', text: block.text })),
									...(structuredContent !== undefined ? { structuredContent } : {}),
									isError: success ? undefined : true,
								};
							assert.deepStrictEqual([live, restored].map(part => {
								const details = part.kind === 'toolInvocation' ? IChatToolInvocation.resultDetails(part) : part.resultDetails;
								assert.ok(isToolResultInputOutputDetails(details));
								return details.mcpOutput;
							}), [expected, expected]);
						});
					}
				}
			}
		}
	});

	suite('image generation', () => {
		for (const success of [false, true]) {
			test(`preserves authoritative image usage through live and restored tool state (${success})`, () => {
				const backendSession = URI.parse('another-host:/opaque-image-session');
				const imageGeneration = {
					requestedModel: { id: 'provider/image:model' },
					usage: { requestId: 'metered-operation', inputTokens: 21, outputTokens: 196, copilotUsage: { totalNanoAiu: 598_500_000 } },
				};
				const running = createToolCallState({ toolName: 'remote_create_image' });
				const completed = createCompletedToolCall({
					...running, status: ToolCallStatus.Completed, success,
					content: success ? [{ type: ToolResultContentType.EmbeddedResource, contentType: 'image/png', data: 'AQID' }] : [],
					...(success ? {} : { error: { message: 'Image decoding failed.' } }),
					_meta: { 'vscode.imageGeneration': imageGeneration },
				});
				const live = rawToolCallStateToInvocation(running, undefined, backendSession, 'another-host');
				rawFinalizeToolInvocation(live, completed, backendSession, 'another-host');
				const restored = completedToolCallToSerialized(completed, undefined, backendSession, 'another-host');
				assert.deepStrictEqual([live, restored].map(part => {
					const data = part.toolSpecificData;
					return data?.kind === 'generatedImage' || data?.kind === 'input' ? data.imageGeneration : undefined;
				}), [imageGeneration, imageGeneration]);
			});
		}

		test('preserves metadata-only image failure details and classification in live and restored state', () => {
			const backendSession = URI.parse('other-host:/opaque-image-session');
			const imageGeneration = { requestedModel: { id: 'remote/image-model', name: 'Remote Image' } };
			const running = createToolCallState({
				toolName: 'remote_create_image',
				toolInput: undefined,
				_meta: { 'vscode.imageGeneration': imageGeneration },
			});
			const completed = createCompletedToolCall({
				...running,
				status: ToolCallStatus.Completed,
				success: false,
				content: [],
				error: { message: 'The image service rejected the request.' },
			});
			const live = rawToolCallStateToInvocation(running, undefined, backendSession, 'other-host');
			rawFinalizeToolInvocation(live, completed, backendSession, 'other-host');
			const restored = completedToolCallToSerialized(completed, undefined, backendSession, 'other-host');
			const expected = {
				title: 'Generated image failed',
				data: { kind: 'input', rawInput: undefined, editable: false, imageGeneration },
				details: {
					input: '',
					inputLanguage: 'json',
					output: [{ type: 'embed', value: 'The image service rejected the request.', isText: true, mimeType: 'text/plain' }],
					isError: true,
					mcpOutput: undefined,
				},
			};
			assert.deepStrictEqual([live, restored].map(part => ({
				title: part.pastTenseMessage,
				data: part.toolSpecificData,
				details: part.kind === 'toolInvocation' ? IChatToolInvocation.resultDetails(part) : part.resultDetails,
			})), [expected, expected]);
		});

		for (const streaming of [false, true]) {
			test(`preserves metadata-only image cancellation in history (streaming=${streaming})`, () => {
				const backendSession = URI.parse('other-host:/opaque-image-session');
				const imageGeneration = { requestedModel: { id: 'remote/image-model' } };
				const cancelled: ICompletedToolCall = {
					toolCallId: 'remote-image',
					toolName: 'remote_create_image',
					displayName: 'Remote Image',
					invocationMessage: 'Working on an image',
					status: ToolCallStatus.Cancelled,
					reason: ToolCallCancellationReason.Denied,
					reasonMessage: 'Stopped by the user',
					_meta: { 'vscode.imageGeneration': imageGeneration },
				};
				const live = streaming
					? toolCallStateToStreamingInvocation({ ...cancelled, status: ToolCallStatus.Streaming }, undefined, backendSession, 'other-host')
					: rawToolCallStateToInvocation(createToolCallState({ toolName: cancelled.toolName, _meta: cancelled._meta }), undefined, backendSession, 'other-host');
				rawFinalizeToolInvocation(live, cancelled, backendSession, 'other-host');
				const restored = completedToolCallToSerialized(cancelled, undefined, backendSession, 'other-host');
				const expected = {
					title: 'Image generation cancelled',
					data: { kind: 'input', rawInput: undefined, editable: false, imageGeneration },
				};
				assert.deepStrictEqual([live, restored].map(part => ({ title: part.pastTenseMessage, data: part.toolSpecificData })), [expected, expected]);
			});
		}

		for (const toolInput of [undefined, '']) {
			test(`does not give ordinary output-only tools an empty input dropdown (input=${toolInput})`, () => {
				const backendSession = URI.parse('other-host:/ordinary-session');
				const running = createToolCallState({ toolName: 'ordinary_tool', toolInput });
				const completed = createCompletedToolCall({ toolName: running.toolName, toolInput, content: [{ type: ToolResultContentType.Text, text: 'Finished waiting.' }] });
				const live = rawToolCallStateToInvocation(running, undefined, backendSession, 'other-host');
				rawFinalizeToolInvocation(live, completed, backendSession, 'other-host');
				const restored = completedToolCallToSerialized(completed, undefined, backendSession, 'other-host');
				assert.deepStrictEqual([IChatToolInvocation.resultDetails(live), restored.resultDetails], [undefined, undefined]);
			});
		}

		for (const toolName of ['image_generation', 'image_gen.imagegen', 'test_tool']) {
			for (const streaming of [true, false]) {
				test(`preserves the cancelled ${toolName} label from ${streaming ? 'streaming' : 'running'} across live and restored history`, () => {
					const backendSession = URI.parse('copilot:/cancelled-image');
					const invocationMessage = 'Running test tool...';
					const cancelled: ICompletedToolCall = {
						toolCallId: 'cancelled-tool',
						toolName,
						displayName: 'Test Tool',
						invocationMessage,
						status: ToolCallStatus.Cancelled,
						reason: ToolCallCancellationReason.Denied,
						reasonMessage: 'Stopped by the user',
					};
					const live = streaming
						? toolCallStateToStreamingInvocation({ ...cancelled, status: ToolCallStatus.Streaming }, undefined, backendSession, 'local')
						: rawToolCallStateToInvocation(createToolCallState({ toolCallId: cancelled.toolCallId, toolName, invocationMessage }), undefined, backendSession, 'local');
					rawFinalizeToolInvocation(live, cancelled, backendSession, 'local');
					const restored = completedToolCallToSerialized(cancelled, undefined, backendSession, 'local');
					const message = toolName === 'test_tool' ? invocationMessage : 'Image generation cancelled';
					assert.deepStrictEqual({
						liveMessage: live.pastTenseMessage ?? live.invocationMessage,
						liveComplete: IChatToolInvocation.isComplete(live),
						restoredMessage: restored.pastTenseMessage,
						restoredComplete: restored.isComplete,
					}, {
						liveMessage: message,
						liveComplete: true,
						restoredMessage: message,
						restoredComplete: true,
					});
				});
			}
		}

		for (const [toolName, success] of [
			['image_generation', true],
			['image_generation', false],
			['image_gen.imagegen', true],
			['image_gen.imagegen', false],
		] as const) {
			test(`preserves the ${success ? 'completed' : 'failed'} ${toolName} label across live and restored history`, () => {
				const backendSession = URI.parse('copilot:/image-state');
				const pastTenseMessage = success ? 'Generated image' : '"Generate Image" failed';
				const expectedMessage = success ? pastTenseMessage : 'Generated image failed';
				const completed = createCompletedToolCall({
					toolName,
					invocationMessage: 'Generating image',
					pastTenseMessage,
					success,
					toolInput: undefined,
					content: success ? [{ type: ToolResultContentType.EmbeddedResource, data: 'aW1hZ2U=', contentType: 'image/png' }] : [],
					error: success ? undefined : { message: 'Image generation returned no usable image.' },
				});
				const live = rawToolCallStateToInvocation(createToolCallState({
					toolName,
					invocationMessage: 'Generating image',
				}), undefined, backendSession, 'local');
				rawFinalizeToolInvocation(live, completed, backendSession, 'local');
				const restored = completedToolCallToSerialized(completed, undefined, backendSession, 'local');
				const expectedDetails = {
					input: '',
					inputLanguage: 'json',
					output: success
						? [{ type: 'embed', value: 'aW1hZ2U=', mimeType: 'image/png' }]
						: [{ type: 'embed', value: 'Image generation returned no usable image.', isText: true, mimeType: 'text/plain' }],
					isError: !success,
					mcpOutput: undefined,
				};
				assert.deepStrictEqual({
					live: live.pastTenseMessage,
					restored: restored.pastTenseMessage,
					complete: restored.isComplete,
					details: [IChatToolInvocation.resultDetails(live), restored.resultDetails],
				}, { live: expectedMessage, restored: expectedMessage, complete: true, details: [expectedDetails, expectedDetails] });
			});
		}

		for (const name of [undefined, 'Image Preview']) {
			test(`uses structured image identity with ${name ? 'a display name' : 'an id fallback'} on a non-VS Code host`, () => {
				const backendSession = URI.parse('other-host:/opaque-resource');
				const expectedName = name ?? 'provider/image-preview';
				const metadata = { 'vscode.imageGeneration': { requestedModel: { id: 'provider/image-preview', name } } };
				const running = createToolCallState({
					toolName: 'remote_create_image',
					_meta: metadata,
				});
				const live = rawToolCallStateToInvocation(running, undefined, backendSession, 'other-host');
				const state = live.state.get();
				assert.ok(state.type === IChatToolInvocation.StateKind.Executing);
				const progress = state.progress.get().message;
				const completed = createCompletedToolCall({
					toolName: running.toolName,
					_meta: metadata,
					pastTenseMessage: 'Generated image',
					content: [{ type: ToolResultContentType.EmbeddedResource, data: 'aW1hZ2U=', contentType: 'image/png' }],
				});
				rawFinalizeToolInvocation(live, completed, backendSession, 'other-host');
				const restored = completedToolCallToSerialized(completed, undefined, backendSession, 'other-host');
				assert.deepStrictEqual({
					progress,
					live: live.pastTenseMessage,
					restored: restored.pastTenseMessage,
					imageData: restored.toolSpecificData,
				}, {
					progress: `Generating image with ${expectedName}`,
					live: `Generated image with ${expectedName}`,
					restored: `Generated image with ${expectedName}`,
					imageData: { kind: 'generatedImage' },
				});
			});
		}

		for (const toolName of ['image_gen.imagegen', 'image_generation']) {
			for (const resourceReference of [false, true]) {
				for (const toolInput of [undefined, '{"prompt":"Draw a puppy"}']) {
					test(`${toolName} preserves ${resourceReference ? 'referenced' : 'embedded'} images ${toolInput ? 'with' : 'without'} input across live, reconnect, and history`, () => {
						const backendSession = URI.parse('copilot:/image-session');
						const connectionAuthority = 'ssh__image-host';
						const uri = 'generated-images:/session/generated-image.png?version=1';
						const content: ToolResultContent[] = resourceReference
							? [{ type: ToolResultContentType.Resource, uri, contentType: 'image/png' }]
							: [{ type: ToolResultContentType.EmbeddedResource, data: 'aW1hZ2U=', contentType: 'image/png' }];
						const completed = createCompletedToolCall({ toolName, toolInput, content, _meta: { 'vscode.toolCallDurationMs': 43_500 } });
						const responseParts: ToolCallResponsePart[] = [{ kind: ResponsePartKind.ToolCall, toolCall: completed }];
						const live = rawToolCallStateToInvocation(createToolCallState({ toolName, toolInput }), undefined, backendSession, connectionAuthority);
						rawFinalizeToolInvocation(live, completed, backendSession, connectionAuthority);
						const reconnected = activeTurnToProgress(backendSession, {
							id: 'turn-image',
							startedAt: '2026-01-01T00:00:00.000Z',
							message: message('Draw a puppy'),
							responseParts,
							usage: undefined,
						}, connectionAuthority)[0];
						const history = rawTurnsToHistory(backendSession, [createTurn({ responseParts })], 'participant', connectionAuthority)[1];
						assert.ok(reconnected.kind === 'toolInvocationSerialized' && history.type === 'response');
						const restored = history.parts[0];
						assert.ok(restored.kind === 'toolInvocationSerialized');

						const expected = {
							toolSpecificData: { kind: 'generatedImage', durationMs: 43_500 },
							resultDetails: {
								input: toolInput ?? '',
								inputLanguage: 'json',
								output: resourceReference
									? [{ type: 'ref', uri: toAgentHostContentUri(URI.parse(uri), connectionAuthority), mimeType: 'image/png' }]
									: [{ type: 'embed', value: 'aW1hZ2U=', mimeType: 'image/png' }],
								isError: false,
								mcpOutput: undefined,
							},
						};
						assert.deepStrictEqual([live, reconnected, restored].map(part => ({
							toolSpecificData: part.toolSpecificData,
							resultDetails: part.kind === 'toolInvocation' ? IChatToolInvocation.resultDetails(part) : part.resultDetails,
						})), [expected, expected, expected]);
					});
				}
			}
		}

		test('keeps local file image references directly accessible', () => {
			const uri = 'file:///session/generated-image.png';
			const result = completedToolCallToSerialized(createCompletedToolCall({
				toolName: 'image_generation',
				content: [{ type: ToolResultContentType.Resource, uri, contentType: 'image/png' }],
			}), undefined, URI.file('/'), 'local');
			assertInputOutputDetails(result.resultDetails);
			assert.deepStrictEqual({
				toolSpecificData: result.toolSpecificData,
				output: result.resultDetails.output,
			}, {
				toolSpecificData: { kind: 'generatedImage' },
				output: [{ type: 'ref', uri: URI.parse(uri), mimeType: 'image/png' }],
			});
		});

		test('does not promote failed, empty, non-image, or image-viewing results to generated images', () => {
			const image: ToolResultContent = { type: ToolResultContentType.EmbeddedResource, data: 'aW1hZ2U=', contentType: 'image/png' };
			const calls = [
				createCompletedToolCall({ toolName: 'image_generation', success: false, content: [image] }),
				createCompletedToolCall({ toolName: 'image_generation', content: [] }),
				createCompletedToolCall({ toolName: 'image_generation', content: [{ ...image, data: '' }] }),
				createCompletedToolCall({ toolName: 'image_generation', content: [{ type: ToolResultContentType.Resource, uri: 'generated-images:/result', contentType: 'application/pdf' }] }),
				createCompletedToolCall({ toolName: 'view_image', content: [image] }),
			];
			assert.deepStrictEqual(calls.map(call => completedToolCallToSerialized(call, undefined, URI.file('/'), 'local').toolSpecificData?.kind), ['input', 'input', 'input', 'input', undefined]);
		});

		test('keeps image tool output-only results without introducing empty details', () => {
			const calls = [
				createCompletedToolCall({ toolName: 'image_generation', content: [{ type: ToolResultContentType.Text, text: 'Output without arguments' }] }),
				createCompletedToolCall({ toolName: 'image_generation' }),
			];
			assert.deepStrictEqual(calls.map(call => completedToolCallToSerialized(call, undefined, URI.file('/'), 'local').resultDetails), [{
				input: '',
				inputLanguage: 'json',
				output: [{ type: 'embed', value: 'Output without arguments', isText: true, mimeType: 'text/plain' }],
				isError: false,
				mcpOutput: undefined,
			}, undefined]);
		});
	});

	suite('toolCallStateToInvocation', () => {
		const nativeToolMeta = { 'vscode.toolInputContract': 'copilot-cli-v1' };

		test('live sampling uses standard tool confirmation with server-scoped options', () => {
			const options = [
				{ id: 'allow-once', label: 'Allow Once', kind: ConfirmationOptionKind.Approve },
				{ id: 'allow-sampling-always', label: 'Always Allow for This Server', kind: ConfirmationOptionKind.Approve, group: 1 },
				{ id: 'skip', label: 'Skip', kind: ConfirmationOptionKind.Deny, group: 2 },
			];
			const invocation = toolCallStateToInvocation({
				toolCallId: 'sampling-1', toolName: 'mcp_sampling', displayName: 'MCP Sampling',
				status: ToolCallStatus.PendingConfirmation,
				confirmationTitle: 'Allow Sampling from test-server?',
				invocationMessage: 'MCP server test-server wants to sample a model.',
				toolInput: '{"messages":[],"maxTokens":100}',
				options,
			});
			const state = invocation.state.get();
			assert.deepStrictEqual({
				kind: invocation.kind,
				state: state.type,
				confirmation: state.type === IChatToolInvocation.StateKind.WaitingForConfirmation ? state.confirmationMessages : undefined,
			}, {
				kind: 'toolInvocation',
				state: IChatToolInvocation.StateKind.WaitingForConfirmation,
				confirmation: {
					title: 'Allow Sampling from test-server?',
					message: 'MCP server test-server wants to sample a model.',
					approvalReason: undefined,
					customOptions: options,
				},
			});
		});

		test('plain and structured search and fetch inputs retain the host-authored labels', () => {
			const cases = [
				{ toolName: 'grep', input: 'needle', parameters: { pattern: 'needle', path: '/repo' }, invocationMessage: 'Search for `needle`', pastTenseMessage: 'Search for `needle`' },
				{ toolName: 'rg', input: 'needle', parameters: { pattern: 'needle', path: '/repo' }, invocationMessage: 'Search for `needle`', pastTenseMessage: 'Search for `needle`' },
				{ toolName: 'web_fetch', input: 'https://example.com', parameters: { url: 'https://example.com' }, invocationMessage: 'Fetching example.com', pastTenseMessage: 'Fetched example.com' },
			];
			for (const { input, parameters, ...fields } of cases) {
				const calls = [input, JSON.stringify(parameters)].map(toolInput => {
					const running = createToolCallState({ ...fields, toolInput });
					const live = toolCallStateToInvocation(running);
					const completed = createCompletedToolCall({ ...fields, toolInput });
					finalizeToolInvocation(live, completed);
					const restored = completedToolCallToSerialized(completed, undefined, URI.file('/repo'), '');
					return { live: [live.invocationMessage, live.pastTenseMessage], restored: [restored.invocationMessage, restored.pastTenseMessage] };
				});
				assert.deepStrictEqual(calls, [input, parameters].map(() => ({
					live: [fields.invocationMessage, fields.pastTenseMessage],
					restored: [fields.invocationMessage, fields.pastTenseMessage],
				})));
			}
		});

		test('preserves deterministic tool summaries in live and restored host calls', () => {
			const resourceUris = createAgentHostResourceUriMapper('remote-test');
			const session = URI.parse('ahp-session:/opaque-session');
			const input = JSON.stringify({ path: '/workspace/file.ts', view_range: [10, 29] });
			const running = createToolCallState({ toolName: 'view', toolInput: input, _meta: nativeToolMeta });
			const completed = createCompletedToolCall({ toolName: 'view', toolInput: input, _meta: nativeToolMeta });
			const live = rawToolCallStateToInvocation(running, undefined, session, 'remote-test', undefined, undefined, resourceUris);
			rawFinalizeToolInvocation(live, completed, session, 'remote-test', resourceUris);
			const restored = completedToolCallToSerialized(completed, undefined, session, 'remote-test', resourceUris);
			const mcp = completedToolCallToSerialized(createCompletedToolCall({
				toolName: 'view', toolInput: input,
				contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'server' },
			}), undefined, session, 'remote-test', resourceUris);
			const expected = {
				kind: 'read',
				resources: [{ uri: resourceUris.fromAgentHost(URI.file('/workspace/file.ts')) }],
			};
			assert.deepStrictEqual({ live: live.summary, serialized: live.toJSON().summary, restored: restored.summary, mcp: mcp.summary }, {
				live: expected, serialized: expected, restored: expected, mcp: { kind: 'unknown' },
			});
		});

		test('summarizes a view call without a line range by what the host reports its path named', () => {
			const resourceUris = createAgentHostResourceUriMapper('remote-test');
			const session = URI.parse('ahp-session:/opaque-session');
			const fields = { toolName: 'view', toolInput: JSON.stringify({ path: '/workspace/src' }) };
			const summaries = ['file', 'directory', 'image', undefined].map(viewedResourceType => {
				const completed = createCompletedToolCall({ ...fields, _meta: { ...nativeToolMeta, 'vscode.viewedResourceType': viewedResourceType } });
				const live = rawToolCallStateToInvocation(createToolCallState({ ...fields, _meta: nativeToolMeta }), undefined, session, 'remote-test', undefined, undefined, resourceUris);
				rawFinalizeToolInvocation(live, completed, session, 'remote-test', resourceUris);
				return { live: live.summary, restored: completedToolCallToSerialized(completed, undefined, session, 'remote-test', resourceUris).summary };
			});
			const resources = [{ uri: resourceUris.fromAgentHost(URI.file('/workspace/src')) }];
			assert.deepStrictEqual(summaries, [
				{ kind: 'read', resources }, { kind: 'list', resources }, { kind: 'unknown' }, { kind: 'unknown' },
			].map(summary => ({ live: summary, restored: summary })));
		});

		test('requires an explicit native input contract and excludes client and MCP implementations', () => {
			const resourceUris = createAgentHostResourceUriMapper('remote-test');
			const session = URI.parse('ahp-session:/unrelated-peer/session-id');
			const calls = [
				createCompletedToolCall({ toolName: 'view', toolInput: '{"path":"/workspace/File.ts","view_range":[1,10]}' }),
				createCompletedToolCall({ toolName: 'edit', toolInput: '{"path":"/workspace/File.ts"}' }),
				createCompletedToolCall({ toolName: 'grep', toolInput: '{"pattern":"layout"}', _meta: { 'vscode.toolInputContract': 'different-v1' } }),
				createCompletedToolCall({ toolName: 'view', toolInput: '{"path":"/workspace/File.ts","view_range":[1,10]}', _meta: { 'vscode.toolInputContract': {} } }),
				createCompletedToolCall({
					toolName: 'view', toolInput: '{"path":"/workspace/File.ts","view_range":[1,10]}', _meta: nativeToolMeta,
					contributor: { kind: ToolCallContributorKind.Client, clientId: 'another-client' },
				}),
				createCompletedToolCall({
					toolName: 'edit', toolInput: '{"path":"/workspace/File.ts"}', _meta: nativeToolMeta,
					contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'server' },
				}),
				createCompletedToolCall({
					toolName: 'bash', toolInput: '{"command":"not a shell","mode":"async"}', _meta: { ...nativeToolMeta, toolKind: 'terminal' },
					contributor: { kind: ToolCallContributorKind.Client, clientId: 'another-client' },
				}),
			];
			const summaries = calls.map(call => {
				const live = rawToolCallStateToInvocation(createToolCallState({
					toolCallId: call.toolCallId, toolName: call.toolName, toolInput: call.toolInput, contributor: call.contributor, _meta: call._meta,
				}), undefined, session, 'remote-test', undefined, undefined, resourceUris);
				rawFinalizeToolInvocation(live, call, session, 'remote-test', resourceUris);
				const restored = completedToolCallToSerialized(call, undefined, session, 'remote-test', resourceUris);
				return { live: live.summary, serialized: live.toJSON().summary, restored: restored.summary };
			});
			assert.deepStrictEqual(summaries, calls.map(() => ({
				live: { kind: 'unknown' }, serialized: { kind: 'unknown' }, restored: { kind: 'unknown' },
			})));
		});

		test('keeps cancelled and disposal-settled host calls out of successful summaries', async () => {
			const running = createToolCallState({ toolCallId: 'skipped', toolName: 'grep', toolInput: '{"pattern":"skipped"}' });
			const cancelled: ICompletedToolCall = {
				status: ToolCallStatus.Cancelled,
				toolCallId: running.toolCallId, toolName: running.toolName,
				displayName: running.displayName, invocationMessage: running.invocationMessage,
				reason: ToolCallCancellationReason.Skipped,
				toolInput: running.toolInput,
			};
			const live = toolCallStateToInvocation(running);
			finalizeToolInvocation(live, cancelled);
			const settled = toolCallStateToInvocation(running);
			await settled.didExecuteTool(undefined);
			const success = completedToolCallToSerialized(createCompletedToolCall({
				toolCallId: 'success', toolName: 'grep', toolInput: '{"pattern":"success"}', _meta: nativeToolMeta,
			}), undefined, URI.file('/'), 'local');
			const summaries = [live, live.toJSON(), settled, settled.toJSON(), completedToolCallToSerialized(cancelled, undefined, URI.file('/'), 'local')]
				.map(tool => getToolGroupSummary([success, tool], [], 2, extUri));
			assert.deepStrictEqual(summaries, [
				'Searched for 1 phrase, 1 tool call skipped',
				'Searched for 1 phrase, 1 tool call skipped',
				'Searched for 1 phrase, 1 unfinished tool call',
				'Searched for 1 phrase, 1 unfinished tool call',
				'Searched for 1 phrase, 1 tool call skipped',
			]);
		});

		test('labels calls a hook denied with the hook, and keeps its reason beside the row, in live and restored transcripts', () => {
			const deniedByHook = (source?: string) => ({ 'vscode.deniedByHook': source ? { hookType: 'preToolUse', source } : { hookType: 'preToolUse' } });
			const cases: Record<string, { readonly toolName: string; readonly toolInput: string; readonly meta?: Record<string, unknown> }> = {
				explicit: { toolName: 'view', toolInput: '{"path":"/workspace/notes.txt"}', meta: deniedByHook() },
				crashed: { toolName: 'view', toolInput: '{"path":"/workspace/notes.txt"}', meta: deniedByHook('.github/hooks/policy.json') },
				mcp: { toolName: 'view', toolInput: '{"path":"/workspace/notes.txt"}', meta: { ...deniedByHook(), mcpServerName: 'docs' } },
				terminal: { toolName: 'bash', toolInput: '{"command":"rm -rf ./scratch"}', meta: { ...deniedByHook(), toolKind: 'terminal' } },
				subagent: { toolName: 'task', toolInput: '{"description":"Read the notes","prompt":"Read notes.txt"}', meta: { ...deniedByHook(), toolKind: 'subagent' } },
				failed: { toolName: 'view', toolInput: '{"path":"/workspace/notes.txt"}' },
			};
			const results = Object.fromEntries(Object.entries(cases).map(([name, { toolName, toolInput, meta }]) => {
				const running = createToolCallState({ toolName, displayName: 'Read', toolInput });
				const completed = createCompletedToolCall({
					...running, status: ToolCallStatus.Completed, success: false, pastTenseMessage: '"Read" failed',
					error: { message: 'Denied by preToolUse hook: not in this repo (policy R-17).', code: 'denied' }, _meta: meta,
				});
				const live = toolCallStateToInvocation(running);
				finalizeToolInvocation(live, completed);
				const restored = completedToolCallToSerialized(completed, undefined, URI.file('/'), 'local');
				const views = [live, live.toJSON(), restored].map(tool => JSON.stringify({
					title: name === 'failed' ? undefined : tool.pastTenseMessage && (typeof tool.pastTenseMessage === 'string' ? tool.pastTenseMessage : renderAsPlaintext(tool.pastTenseMessage)),
					origin: tool.originMessage,
					summary: getToolGroupSummary([tool], [], 1, extUri),
				}));
				return [name, new Set(views).size === 1 ? JSON.parse(views[0]) : views];
			}));
			const reason = 'Denied by preToolUse hook: not in this repo (policy R-17).';
			assert.deepStrictEqual(results, {
				explicit: { title: '"Read" blocked by Pre-Tool Use hook', origin: reason, summary: '1 tool call blocked by a hook' },
				crashed: { title: '"Read" blocked because Pre-Tool Use hook .github/hooks/policy.json failed', summary: '1 tool call blocked by a hook' },
				mcp: { title: '"Read" blocked by Pre-Tool Use hook', origin: `docs (MCP Server) · ${reason}`, summary: '1 tool call blocked by a hook' },
				terminal: { origin: reason, summary: '1 tool call blocked by a hook' },
				subagent: { title: '"Read" blocked by Pre-Tool Use hook', origin: reason, summary: '1 tool call blocked by a hook' },
				failed: { summary: '1 tool call failed' },
			});
		});

		test('distinguishes denied results from skipped calls in live and restored summaries', () => {
			const summaries = [ToolCallCancellationReason.Skipped, ToolCallCancellationReason.Denied, ToolCallCancellationReason.ResultDenied].map(reason => {
				const running = createToolCallState({ toolName: 'view', toolInput: '{"path":"/workspace/File.ts"}' });
				const cancelled: ICompletedToolCall = {
					status: ToolCallStatus.Cancelled, toolCallId: running.toolCallId, toolName: running.toolName,
					displayName: running.displayName, invocationMessage: running.invocationMessage, toolInput: running.toolInput, reason,
				};
				const live = toolCallStateToInvocation(running);
				finalizeToolInvocation(live, cancelled);
				const restored = completedToolCallToSerialized(cancelled, undefined, URI.parse('ahp-session:/opaque-session'), 'remote');
				return [live, live.toJSON(), restored].map(tool => getToolGroupSummary([tool], [], 1, extUri));
			});
			assert.deepStrictEqual(summaries, [
				['1 tool call skipped', '1 tool call skipped', '1 tool call skipped'],
				['1 tool call denied', '1 tool call denied', '1 tool call denied'],
				['1 tool call denied', '1 tool call denied', '1 tool call denied'],
			]);
		});

		test('summarizes successful host commands without requiring optional process exit metadata', () => {
			const calls = ['pwd', 'git --version', 'node --version'].map((command, index) => createCompletedToolCall({
				toolCallId: `command-${index}`,
				toolName: 'bash',
				toolInput: JSON.stringify({ command, mode: 'sync' }),
				content: [{ type: ToolResultContentType.Terminal, resource: `terminal:/command-${index}`, title: command, isPty: false }],
			}));
			const summarizeCalls = (failed: boolean, restored: boolean) => {
				const tools = calls.map((call, index) => {
					const completed = { ...call, success: !failed || index === 0 };
					if (restored) {
						return completedToolCallToSerialized(completed, undefined, URI.file('/'), 'local');
					}
					const live = toolCallStateToInvocation(createToolCallState({ toolCallId: call.toolCallId, toolName: call.toolName, toolInput: call.toolInput }));
					finalizeToolInvocation(live, completed);
					return live;
				});
				return getToolGroupSummary(tools, [], tools.length, extUri);
			};
			assert.deepStrictEqual({
				live: summarizeCalls(false, false),
				restored: summarizeCalls(false, true),
				liveErrors: summarizeCalls(true, false),
				restoredErrors: summarizeCalls(true, true),
			}, {
				live: 'Ran 3 commands',
				restored: 'Ran 3 commands',
				liveErrors: 'Ran 1 command, 2 tool calls failed',
				restoredErrors: 'Ran 1 command, 2 tool calls failed',
			});
		});

		test('counts completed asynchronous invocations without tracking the background process', () => {
			const running = createCompletedToolCall({
				toolName: 'bash',
				toolInput: '{"command":"build","mode":"async"}',
				content: [{ type: ToolResultContentType.Terminal, resource: 'terminal:/background', title: 'build', isPty: false }],
			});
			const completed = createCompletedToolCall({
				...running,
				status: ToolCallStatus.Completed,
				content: [{ type: ToolResultContentType.Terminal, resource: 'terminal:/background', title: 'build', isPty: false, result: { exitCode: 0 } }],
			});
			const titles = [running, completed].map(call => {
				const tool = completedToolCallToSerialized(call, undefined, URI.file('/'), 'local');
				return {
					title: getToolGroupSummary([tool], [], 1, extUri),
					inferredBackground: tool.toolSpecificData?.kind === 'terminal' ? tool.toolSpecificData.isBackground : undefined,
				};
			});
			assert.deepStrictEqual(titles, [
				{ title: 'Ran 1 command', inferredBackground: undefined },
				{ title: 'Ran 1 command', inferredBackground: undefined },
			]);
		});

		test('recognizes raw native shell input alongside failed commands', () => {
			const calls = ['pwd', 'git --version', 'node --version'].map((command, index) => createCompletedToolCall({
				toolCallId: `shell-${index}`, toolName: 'shell', toolInput: command, success: index === 0,
				_meta: { toolKind: 'terminal' },
				content: [{ type: ToolResultContentType.Terminal, resource: `terminal:/shell-${index}`, title: command, isPty: false }],
			}));
			const live = calls.map(call => {
				const invocation = toolCallStateToInvocation(createToolCallState({
					toolCallId: call.toolCallId, toolName: call.toolName, toolInput: call.toolInput, _meta: call._meta,
				}));
				finalizeToolInvocation(invocation, call);
				return invocation;
			});
			const restored = calls.map(call => completedToolCallToSerialized(call, undefined, URI.file('/'), 'local'));
			assert.deepStrictEqual([live, live.map(tool => tool.toJSON()), restored].map(tools => getToolGroupSummary(tools, [], 3, extUri)), [
				'Ran 1 command, 2 tool calls failed', 'Ran 1 command, 2 tool calls failed', 'Ran 1 command, 2 tool calls failed',
			]);
		});

		test('uses native terminal metadata rather than requiring a particular tool name', () => {
			const call = createCompletedToolCall({
				toolName: 'host-command',
				toolInput: 'pwd',
				_meta: { toolKind: 'terminal' },
				content: [{ type: ToolResultContentType.Terminal, resource: 'terminal:/opaque-command', title: 'pwd', isPty: false }],
			});
			const invocation = completedToolCallToSerialized(call, undefined, URI.parse('ahp-session:/opaque-session'), 'local');
			assert.strictEqual(getToolGroupSummary([invocation], [], 1, extUri), 'Ran 1 command');
		});

		test('uses reported patch files instead of inferring paths from patch text', () => {
			const resourceUris = createAgentHostResourceUriMapper('remote-test');
			const session = URI.parse('ahp-session:/opaque-session');
			const completed = createCompletedToolCall({
				toolName: 'apply_patch',
				toolInput: JSON.stringify({ patch: 'opaque patch content' }),
				content: ['first.ts', 'second.ts'].map(name => ({
					type: ToolResultContentType.FileEdit,
					after: { uri: `file:///workspace/${name}`, content: { uri: `opaque-content:/${name}` } },
				})),
			});
			const live = rawToolCallStateToInvocation(createToolCallState({ toolName: 'apply_patch' }), undefined, session, 'remote-test', undefined, undefined, resourceUris);
			rawFinalizeToolInvocation(live, completed, session, 'remote-test', resourceUris);
			const restored = completedToolCallToSerialized(completed, undefined, session, 'remote-test', resourceUris);
			const expected = { kind: 'edit', resources: ['first.ts', 'second.ts'].map(name => ({ uri: resourceUris.fromAgentHost(URI.file(`/workspace/${name}`)) })) };
			assert.deepStrictEqual({ live: live.summary, restored: restored.summary }, { live: expected, restored: expected });
		});

		test('keeps image prompt input and image identity while running and reconnecting', () => {
			const imageGeneration = { requestedModel: { id: 'provider/image-preview', name: 'Image Preview' } };
			const tc = createToolCallState({
				toolName: 'image_generation',
				toolInput: '{"prompt":"A puppy","quality":"low"}',
				_meta: { 'vscode.imageGeneration': imageGeneration },
			});
			const live = toolCallStateToInvocation(tc);
			const expected = { kind: 'input', rawInput: tc.toolInput, editable: false, imageGeneration };
			const restoredRunning = toolCallStateToInvocation(tc);
			assert.deepStrictEqual([live.toolSpecificData, restoredRunning.toolSpecificData], [expected, expected]);
		});

		test('creates ChatToolInvocation for running tool', () => {
			const tc = createToolCallState({
				toolCallId: 'tc-42',
				toolName: 'my_tool',
				displayName: 'My Tool',
				invocationMessage: 'Doing stuff',
				status: ToolCallStatus.Running,
			});

			const invocation = toolCallStateToInvocation(tc);
			assert.strictEqual(invocation.toolCallId, 'tc-42');
			assert.strictEqual(invocation.toolId, 'my_tool');
			assert.strictEqual(invocation.source, ToolDataSource.Internal);
		});

		test('preserves MCP tool titles and server origins in live calls and history', () => {
			const tc = createToolCallState({
				toolName: 'io-github-github-github-mcp-server-issue_read',
				displayName: 'Read issue',
				invocationMessage: 'Read issue',
				_meta: { mcpServerName: 'GitHub', mcpToolName: 'issue_read' },
			});
			const live = toolCallStateToInvocation(tc);
			const pending = toolCallStateToInvocation({ ...tc, status: ToolCallStatus.PendingConfirmation, confirmationTitle: 'Allow tool from GitHub?' });
			const completed = createCompletedToolCall({ ...tc, status: ToolCallStatus.Completed, pastTenseMessage: 'Read issue' });
			finalizeToolInvocation(live, completed);
			const restored = completedToolCallToSerialized(completed, undefined, URI.file('/'), 'local');

			assert.deepStrictEqual([live, pending, restored].map(invocation => ({
				toolId: invocation.toolId,
				invocationMessage: invocation.invocationMessage,
				originMessage: invocation.originMessage,
			})), [live, pending, restored].map(() => ({
				toolId: tc.toolName,
				invocationMessage: 'Read issue',
				originMessage: 'GitHub (MCP Server)',
			})));
		});

		test('does not invent an MCP origin without valid server metadata', () => {
			assert.deepStrictEqual([undefined, {}, { mcpServerName: 123 }, { mcpServerName: '  ' }].map(_meta => {
				const invocation = toolCallStateToInvocation(createToolCallState({ _meta }));
				return [invocation.originMessage, invocation.icon];
			}), Array(4).fill([undefined, undefined]));
		});

		test('identifies MCP tools from server metadata in live calls and history', () => {
			const running = createToolCallState({ toolName: 'search_tools', _meta: { mcpServerName: 'Azure', toolKind: 'search' } });
			const pending = { ...running, status: ToolCallStatus.PendingConfirmation as const, confirmationTitle: 'Allow?' };
			const completed = createCompletedToolCall({ ...running, status: ToolCallStatus.Completed });
			const invocations = [
				toolCallStateToInvocation(running),
				toolCallStateToInvocation(pending),
				completedToolCallToSerialized(completed, undefined, URI.file('/'), 'local'),
			];
			assert.deepStrictEqual(invocations.map(invocation => ({
				source: invocation.source,
				icon: getCompactCodicon(getToolInvocationIcon(invocation.toolId, invocation)).id,
			})), invocations.map(() => ({ source: ToolDataSource.AgentHostMcp, icon: Codicon.mcpCompact.id })));
		});

		test('uses the protocol MCP contributor even without optional metadata', () => {
			const running = createToolCallState({ toolName: 'search_tools', contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'opaque-server' } });
			const completed = createCompletedToolCall({ ...running, status: ToolCallStatus.Completed });
			assert.deepStrictEqual([
				toolCallStateToInvocation(running),
				completedToolCallToSerialized(completed, undefined, URI.file('/'), 'other-host'),
			].map(invocation => [invocation.icon, invocation.source]), [
				[Codicon.mcp, ToolDataSource.AgentHostMcp],
				[Codicon.mcp, ToolDataSource.AgentHostMcp],
			]);
		});

		test('MCP origin prefers the server display name and falls back to the server name', () => {
			const serverName = 'github-copilot-connector-9839aae413778b24b512';
			assert.deepStrictEqual([
				{ mcpServerName: serverName, 'vscode.mcpServerDisplayName': 'Slack' },
				{ mcpServerName: serverName, 'vscode.mcpServerDisplayName': '  ' },
				{ mcpServerName: serverName },
			].map(_meta => toolCallStateToInvocation(createToolCallState({ _meta })).originMessage), [
				'Slack (MCP Server)',
				`${serverName} (MCP Server)`,
				`${serverName} (MCP Server)`,
			]);
		});

		test('set_workspace confirmation hides implementation input', () => {
			const invocation = toolCallStateToInvocation({
				toolCallId: 'tc-set-workspace',
				toolName: 'set_workspace',
				displayName: 'Set Workspace',
				invocationMessage: 'Continue this session in /workspace/app and make changes directly in that folder?',
				status: ToolCallStatus.PendingConfirmation,
				confirmationTitle: 'Continue in app?',
				toolInput: '{"workspaceFolder":"/workspace/app","isolation":false}',
			});
			const state = invocation.state.get();

			assert.deepStrictEqual({
				confirmationMessages: state.type === IChatToolInvocation.StateKind.WaitingForConfirmation ? state.confirmationMessages : undefined,
				toolSpecificData: invocation.toolSpecificData,
			}, {
				confirmationMessages: {
					title: 'Continue in app?',
					message: 'Continue this session in /workspace/app and make changes directly in that folder?',
					approvalReason: undefined,
				},
				toolSpecificData: undefined,
			});
		});

		test('isolate_session confirmation hides its raw input, as its message names the folders', () => {
			const toolSpecificData = ['isolate_session', 'copilot_session__isolate_session'].map(toolName => toolCallStateToInvocation({
				toolCallId: `tc-${toolName}`,
				toolName,
				displayName: toolName,
				invocationMessage: 'Move /work/lib to a new worktree for this chat?',
				status: ToolCallStatus.PendingConfirmation,
				confirmationTitle: 'Move to a New Worktree?',
				toolInput: '{"folders":["/work/lib"]}',
			}).toolSpecificData);

			assert.deepStrictEqual(toolSpecificData, [undefined, undefined]);
		});

		test('renders ask-user tools as waiting progress that hides after completion', () => {
			const toolNames = ['ask_user', 'AskUserQuestion', 'request_user_input'];
			const live = toolNames.map(toolName => {
				const invocation = toolCallStateToInvocation(createToolCallState({ toolName }));
				return {
					message: invocation.invocationMessage,
					presentation: invocation.presentation,
				};
			});
			const restored = completedToolCallToSerialized(createCompletedToolCall({ toolName: 'ask_user' }), undefined, URI.file('/'), 'local');
			const failed = completedToolCallToSerialized(createCompletedToolCall({ toolName: 'ask_user', success: false }), undefined, URI.file('/'), 'local');

			assert.deepStrictEqual({ live, restoredPresentation: restored.presentation, failedPresentation: failed.presentation }, {
				live: toolNames.map(() => ({
					message: 'Waiting for answer...',
					presentation: ToolInvocationPresentation.HiddenAfterComplete,
				})),
				restoredPresentation: ToolInvocationPresentation.HiddenAfterComplete,
				failedPresentation: undefined,
			});
		});

		test('hides resolved automatic title renames but shows streaming, explicit, and failed renames', () => {
			const automaticInput = JSON.stringify({ title: 'Automatic title', automatic: true });
			const completed = completedToolCallToSerialized(createCompletedToolCall({ toolName: 'mcp__vscode__rename_chat', toolInput: automaticInput }), undefined, URI.file('/'), 'local');
			const restoredFailure = completedToolCallToSerialized(createCompletedToolCall({ toolName: 'rename_chat', toolInput: automaticInput, success: false }), undefined, URI.file('/'), 'local');
			const explicit = completedToolCallToSerialized(createCompletedToolCall({ toolName: 'rename_chat', toolInput: '{"title":"Explicit title"}' }), undefined, URI.file('/'), 'local');
			const streaming = toolCallStateToStreamingInvocation({
				toolCallId: 'streaming-rename',
				toolName: 'rename_chat',
				displayName: 'Rename Chat',
				status: ToolCallStatus.Streaming,
			}, undefined);
			const liveSuccess = toolCallStateToInvocation(createToolCallState({ toolName: 'rename_chat', toolInput: automaticInput }));
			const liveFailure = toolCallStateToInvocation(createToolCallState({ toolName: 'rename_chat', toolInput: automaticInput }));

			finalizeToolInvocation(liveSuccess, createCompletedToolCall({ toolName: 'rename_chat', toolInput: automaticInput }));
			finalizeToolInvocation(liveFailure, createCompletedToolCall({ toolName: 'rename_chat', toolInput: automaticInput, success: false }));

			assert.deepStrictEqual({
				completed: completed.presentation,
				restoredFailure: restoredFailure.presentation,
				explicit: explicit.presentation,
				streaming: streaming.presentation,
				liveSuccess: liveSuccess.presentation,
				liveFailure: liveFailure.presentation,
			}, {
				completed: ToolInvocationPresentation.Hidden,
				restoredFailure: undefined,
				explicit: undefined,
				streaming: ToolInvocationPresentation.Hidden,
				liveSuccess: ToolInvocationPresentation.Hidden,
				liveFailure: undefined,
			});
		});

		test('marks Agent Host input requests for conversational answer rendering', () => {
			const carousel = createInputRequestCarousel({
				id: 'input-1',
				questions: [{
					id: 'q1',
					kind: ChatInputQuestionKind.SingleSelect,
					message: 'Choose one',
					required: true,
					options: [{ id: 'a', label: 'Option A' }],
				}],
			}, 'local');

			assert.strictEqual(carousel.answerPresentation, 'conversation');
		});

		test('preserves handoff option details and requires explicit submission', () => {
			const carousel = createInputRequestCarousel(withChatInputRequestPurpose({
				id: 'handoff-input',
				questions: [{
					id: 'handoff',
					kind: ChatInputQuestionKind.SingleSelect,
					title: 'Hand Off',
					message: 'The plan is ready.',
					required: true,
					options: [{ id: '0', label: 'Implement', description: 'Agent: Writer\nPrompt: Implement the plan.' }],
				}],
			}, ChatInputRequestPurpose.Handoff), 'local');
			const question = carousel.questions[0];

			assert.deepStrictEqual({
				submitOnOptionSelection: question.submitOnOptionSelection,
				showDetailedMessageInSummary: question.showDetailedMessageInSummary,
				detailedMessage: question.detailedMessage instanceof MarkdownString ? question.detailedMessage.value : question.detailedMessage,
				options: question.options,
			}, {
				submitOnOptionSelection: false,
				showDetailedMessageInSummary: true,
				detailedMessage: 'The plan is ready.',
				options: [{ id: '0', label: 'Implement', value: '0', description: 'Agent: Writer\nPrompt: Implement the plan.' }],
			});
		});

		test('presents a structured ask_user batch as one carousel with stable question IDs and freeform choices', () => {
			const carousel = createInputRequestCarousel({
				id: 'bulk-input',
				message: 'Choose deployment preferences',
				questions: [
					{ id: 'environment', kind: ChatInputQuestionKind.SingleSelect, title: 'Environment', message: 'Where should we deploy?', options: [{ id: 'dev', label: 'Development' }, { id: 'prod', label: 'Production' }], allowFreeformInput: true },
					{ id: 'features', kind: ChatInputQuestionKind.MultiSelect, message: 'Which features?', options: [{ id: 'logs', label: 'Logs' }], allowFreeformInput: true },
					{ id: 'name', kind: ChatInputQuestionKind.Text, message: 'Deployment name', defaultValue: 'deployment' },
				],
			}, 'local');

			assert.deepStrictEqual({
				resolveId: carousel.resolveId,
				message: typeof carousel.message === 'string' ? carousel.message : carousel.message?.value,
				answerPresentation: carousel.answerPresentation,
				questions: carousel.questions.map(question => ({
					id: question.id,
					type: question.type,
					allowFreeformInput: question.allowFreeformInput,
					options: question.options,
					defaultValue: question.defaultValue,
				})),
			}, {
				resolveId: 'bulk-input',
				message: 'Choose deployment preferences',
				answerPresentation: 'conversation',
				questions: [
					{ id: 'environment', type: 'singleSelect', allowFreeformInput: true, options: [{ id: 'dev', label: 'Development', value: 'dev' }, { id: 'prod', label: 'Production', value: 'prod' }], defaultValue: undefined },
					{ id: 'features', type: 'multiSelect', allowFreeformInput: true, options: [{ id: 'logs', label: 'Logs', value: 'logs' }], defaultValue: undefined },
					{ id: 'name', type: 'text', allowFreeformInput: undefined, options: undefined, defaultValue: 'deployment' },
				],
			});
		});

		test('does not repeat the question as the carousel message', () => {
			const question = {
				id: 'q1',
				kind: ChatInputQuestionKind.SingleSelect,
				message: 'Which test option do you prefer?',
				required: true,
				options: [{ id: 'a', label: 'Option A' }],
			};
			const repeated = createInputRequestCarousel({
				id: 'repeated',
				message: question.message,
				questions: [question],
			}, 'local');
			const titled = createInputRequestCarousel({
				id: 'titled',
				message: question.message,
				questions: [{ ...question, title: 'Test options' }],
			}, 'local');
			const contextual = createInputRequestCarousel({
				id: 'contextual',
				message: 'Select the best option for the cloud sandbox.',
				questions: [question],
			}, 'local');
			const messageOnly = createInputRequestCarousel({
				id: 'message-only',
				message: question.message,
			}, 'local');

			assert.deepStrictEqual({
				repeated: repeated.message,
				titled: titled.message,
				contextual: typeof contextual.message === 'string' ? contextual.message : contextual.message?.value,
				messageOnly: messageOnly.message,
				messageOnlyTitle: messageOnly.questions[0].title,
			}, {
				repeated: undefined,
				titled: undefined,
				contextual: 'Select the best option for the cloud sandbox.',
				messageOnly: undefined,
				messageOnlyTitle: question.message,
			});
		});

		test('rewrites remote file links in retained question text', () => {
			const message = 'Use [config](file:///workspace/config.json)?';
			const repeated = createInputRequestCarousel({
				id: 'repeated',
				message,
				questions: [{
					id: 'q1',
					kind: ChatInputQuestionKind.Text,
					message: `${message}\nSee [notes](file:///workspace/notes.md).`,
					required: true,
				}],
			}, 'my-host');
			const messageOnly = createInputRequestCarousel({ id: 'message-only', message }, 'my-host');
			const detailedMessage = repeated.questions[0].detailedMessage;

			assert.deepStrictEqual({
				repeatedMessage: repeated.message,
				repeatedTitle: repeated.questions[0].title,
				repeatedDetail: typeof detailedMessage === 'string' ? detailedMessage : detailedMessage?.value,
				messageOnlyMessage: messageOnly.message,
				messageOnlyTitle: messageOnly.questions[0].title,
			}, {
				repeatedMessage: undefined,
				repeatedTitle: `Use [config](${rewriteAgentHostLinkTarget('file:///workspace/config.json', 'my-host')})?`,
				repeatedDetail: `See [notes](${rewriteAgentHostLinkTarget('file:///workspace/notes.md', 'my-host')}).`,
				messageOnlyMessage: undefined,
				messageOnlyTitle: `Use [config](${rewriteAgentHostLinkTarget('file:///workspace/config.json', 'my-host')})?`,
			});
		});

		test('attaches automation result data to live and restored configureAutomation calls', () => {
			const content: ToolResultContent[] = [{
				type: ToolResultContentType.Text,
				text: JSON.stringify({
					status: 'created',
					automation: { id: 'automation-1', name: 'Morning review' },
				}),
			}];
			const completed = createCompletedToolCall({
				toolCallId: 'automation-call',
				toolName: 'configureAutomation',
				content,
			});
			const restored = completedToolCallToSerialized(completed, undefined, URI.file('/'), 'local');
			const live = toolCallStateToInvocation(createToolCallState({
				toolCallId: 'automation-call',
				toolName: 'configureAutomation',
			}));
			finalizeToolInvocation(live, completed);

			assert.deepStrictEqual({
				restored: restored.toolSpecificData,
				live: live.toolSpecificData,
			}, {
				restored: {
					kind: 'automationConfigured',
					automationId: 'automation-1',
					automationName: 'Morning review',
					operation: 'created',
				},
				live: {
					kind: 'automationConfigured',
					automationId: 'automation-1',
					automationName: 'Morning review',
					operation: 'created',
				},
			});
		});

		test('represents another client tool without surfacing its confirmation', () => {
			const toolCall: ToolCallPendingConfirmationState = {
				toolCallId: 'tc-other-client',
				toolName: 'run_task',
				displayName: 'Run Task',
				invocationMessage: 'Run task',
				toolInput: '{"task":"build"}',
				confirmationTitle: 'Allow Run Task?',
				status: ToolCallStatus.PendingConfirmation,
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'owner-client' },
			};
			let cancelledToolCallId: string | undefined;

			const invocation = toolCallStateToInvocation(toolCall, undefined, {
				currentClientId: 'viewer-client',
				cancelOtherClientToolCall: toolCall => cancelledToolCallId = toolCall.toolCallId,
			});
			invocation.otherClientToolCall?.cancel();

			assert.deepStrictEqual({
				message: invocation.invocationMessage,
				state: invocation.state.get().type,
				hasOtherClientData: !!invocation.otherClientToolCall,
				cancelledToolCallId,
			}, {
				message: 'Running Run Task on another client...',
				state: IChatToolInvocation.StateKind.Executing,
				hasOtherClientData: true,
				cancelledToolCallId: 'tc-other-client',
			});
		});

		test('creates authentication-required invocation for an MCP tool call', () => {
			const invocation = rawToolCallStateToInvocation({
				...createToolCallState(),
				status: ToolCallStatus.AuthRequired,
				contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'opaque/server-id:with/slashes' },
				auth: {
					reason: McpAuthRequiredReason.InsufficientScope,
					oauthClient: {
						clientId: 'configured-client-id',
						clientSecret: 'configured-client-secret',
					},
					resource: {
						resource: 'https://mcp.example.com',
						resource_name: 'Example MCP',
						authorization_servers: ['https://auth.example.com'],
						scopes_supported: ['repo'],
					},
					requiredScopes: ['repo'],
				},
			}, undefined, URI.parse('other-agent://tenant/conversations/opaque-session?revision=1'), 'remote', 'frontend', undefined, undefined, 'Example MCP (Connector)');

			const state = invocation.state.get();
			assert.strictEqual(state.type, IChatToolInvocation.StateKind.WaitingForAuthentication);
			if (state.type !== IChatToolInvocation.StateKind.WaitingForAuthentication) {
				assert.fail('Expected authentication-required state');
			}
			const { cancel, ...stateWithoutCancel } = state;
			assert.strictEqual(typeof cancel, 'function');
			assert.deepStrictEqual(stateWithoutCancel, {
				type: IChatToolInvocation.StateKind.WaitingForAuthentication,
				confirmed: { type: ToolConfirmKind.ConfirmationNotNeeded, reason: undefined },
				parameters: undefined,
				confirmationMessages: undefined,
				server: {
					id: 'frontend/opaque/server-id:with/slashes',
					target: { kind: AuthenticateTargetKind.McpServer, session: URI.parse('other-agent://tenant/conversations/opaque-session?revision=1').toString(), customizationId: 'opaque/server-id:with/slashes' },
					name: 'Example MCP (Connector)',
					resource: 'https://mcp.example.com',
					oauthClient: {
						clientId: 'configured-client-id',
						clientSecret: 'configured-client-secret',
					},
					authorizationServers: ['https://auth.example.com'],
					supportedScopes: ['repo'],
					requiredScopes: ['repo'],
					reason: McpAuthRequiredReason.InsufficientScope,
				},
			});
			invocation.setAuthenticationResolved();
			assert.strictEqual(invocation.state.get().type, IChatToolInvocation.StateKind.Executing);
		});

		for (const toolInput of ['ls -la\nwc -l', JSON.stringify({ command: 'ls -la\nwc -l', description: 'Inspect the workspace' })]) {
			test(`terminal command input supports ${toolInput.startsWith('{') ? 'JSON arguments' : 'plain commands'} in live state and history`, () => {
				const fields = {
					toolName: 'bash',
					toolInput,
					intention: 'Understand the project layout',
					_meta: { toolKind: 'terminal' },
				};
				const live = toolCallStateToInvocation(createToolCallState(fields)).toolSpecificData;
				const history = completedToolCallToSerialized(createCompletedToolCall(fields), undefined, URI.file('/repo'), '').toolSpecificData;
				assert.deepStrictEqual([live, history].map(data => data?.kind === 'terminal' ? {
					command: data.commandLine.original,
					intention: data.intention,
				} : undefined), [
					{ command: 'ls -la\nwc -l', intention: 'Understand the project layout' },
					{ command: 'ls -la\nwc -l', intention: 'Understand the project layout' },
				]);
			});
		}

		test('sets terminal toolSpecificData when content has terminal block', () => {
			const tc = createToolCallState({
				toolInput: 'ls -la',
				content: [
					{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal:///t3', title: 'Terminal' },
				],
			});

			const invocation = toolCallStateToInvocation(tc);
			assert.ok(invocation.toolSpecificData);
			assert.strictEqual(invocation.toolSpecificData.kind, 'terminal');
			const termData = invocation.toolSpecificData as { kind: 'terminal'; commandLine: { original: string } };
			assert.strictEqual(termData.commandLine.original, 'ls -la');
		});

		test('sets terminal toolSpecificData for built-in bash via _meta.toolKind (no Terminal content block)', () => {
			// The SDK's built-in bash tool (used when the Custom Terminal tool
			// is disabled) runs outside AHP's terminal infra and does not emit
			// a Terminal content block. The terminal pill must still render so
			// the user can expand the full multi-line command and output.
			const tc = createToolCallState({
				toolName: 'bash',
				displayName: 'Run Shell Command',
				toolInput: 'ls -la\nwc -l',
				_meta: { toolKind: 'terminal' },
			});

			const invocation = toolCallStateToInvocation(tc);
			assert.ok(invocation.toolSpecificData);
			assert.strictEqual(invocation.toolSpecificData.kind, 'terminal');
			const termData = invocation.toolSpecificData as { kind: 'terminal'; commandLine: { original: string }; language?: string; terminalToolSessionId?: string; terminalCommandUri?: URI };
			assert.strictEqual(termData.commandLine.original, 'ls -la\nwc -l');
			assert.strictEqual(termData.language, 'shellscript');
			assert.strictEqual(termData.terminalToolSessionId, undefined, 'no AHP terminal session for built-in bash');
			assert.strictEqual(termData.terminalCommandUri, undefined, 'no AHP terminal URI for built-in bash');
		});

		test('built-in bash terminal toolSpecificData picks up streaming text output (running)', () => {
			const tc = createToolCallState({
				toolName: 'bash',
				toolInput: 'echo hi',
				_meta: { toolKind: 'terminal' },
				status: ToolCallStatus.Running,
				content: [
					{ type: ToolResultContentType.Text, text: 'hi\n' },
				],
			});

			const invocation = toolCallStateToInvocation(tc);
			assert.strictEqual(invocation.toolSpecificData?.kind, 'terminal');
			const termData = invocation.toolSpecificData as { kind: 'terminal'; terminalCommandOutput?: { text: string } };
			assert.strictEqual(termData.terminalCommandOutput?.text, 'hi\r\n');
		});

		test('does not render terminal pill for terminal toolKind without a command (falls back to invocationMessage)', () => {
			// The built-in bash tool advertises `_meta.toolKind === 'terminal'`
			// from the tool-open seam, but the command only arrives once the
			// tool input has streamed in. Until then there is nothing to show in
			// the terminal pill, so we must fall back to the generic tool widget
			// (the `invocationMessage`) rather than rendering an empty command.
			const tc = createToolCallState({
				toolName: 'bash',
				invocationMessage: 'Running shell command',
				_meta: { toolKind: 'terminal' },
				status: ToolCallStatus.Running,
			});

			const invocation = toolCallStateToInvocation(tc);
			assert.strictEqual(invocation.toolSpecificData, undefined, 'no terminal pill without a command');
			assert.strictEqual(invocation.invocationMessage, 'Running shell command');
		});

		test('renders the terminal confirmation for a remote host command permission (no _meta.toolKind)', () => {
			// A remote host describes a pending command approval by echoing the
			// permission request rather than setting `_meta.toolKind`.
			const tc: ToolCallPendingConfirmationState = {
				toolCallId: 'tc-perm',
				toolName: 'shell',
				displayName: 'Shell',
				invocationMessage: 'Find copilot CLI sandbox builder',
				status: ToolCallStatus.PendingConfirmation,
				confirmationTitle: 'Run command',
				toolInput: 'rg -n "sandbox" --glob "*.ts"',
				_meta: {
					requestId: 'req-1',
					promptRequest: { kind: 'commands', toolCallId: 'tc-perm' },
					permissionRequest: { kind: 'shell', toolCallId: 'tc-perm' },
				},
			};

			const invocation = toolCallStateToInvocation(tc);
			assert.deepStrictEqual({
				kind: invocation.toolSpecificData?.kind,
				command: (invocation.toolSpecificData as IChatTerminalToolInvocationData | undefined)?.commandLine.original,
				language: (invocation.toolSpecificData as IChatTerminalToolInvocationData | undefined)?.language,
				// Read-only for the same reason as a generic input: the edit is never returned, so
				// an editable command line would run the one the agent proposed.
				editable: (invocation.toolSpecificData as IChatTerminalToolInvocationData | undefined)?.editable,
			}, {
				kind: 'terminal',
				command: 'rg -n "sandbox" --glob "*.ts"',
				language: 'shellscript',
				editable: false,
			});
		});

		test('falls back to the raw permission request when the projected one is absent', () => {
			// Older hosts echo only `permissionRequest`, spelling the same
			// decision `shell` rather than `commands`.
			const tc: ToolCallPendingConfirmationState = {
				toolCallId: 'tc-perm-raw',
				toolName: 'shell',
				displayName: 'Shell',
				invocationMessage: 'Check the build',
				status: ToolCallStatus.PendingConfirmation,
				toolInput: 'npm run compile',
				_meta: { requestId: 'req-2', permissionRequest: { kind: 'shell' } },
			};

			const invocation = toolCallStateToInvocation(tc);
			assert.deepStrictEqual({
				kind: invocation.toolSpecificData?.kind,
				command: (invocation.toolSpecificData as IChatTerminalToolInvocationData | undefined)?.commandLine.original,
			}, {
				kind: 'terminal',
				command: 'npm run compile',
			});
		});

		test('presents a generic confirmation input read-only, since edits are never sent back', () => {
			// The confirmation editor writes into `rawInput`, but this adapter never returns it as
			// `editedToolInput` — an editable field would run the command the agent proposed.
			const tc: ToolCallPendingConfirmationState = {
				toolCallId: 'tc-perm-path',
				toolName: 'shell',
				displayName: 'Shell',
				invocationMessage: 'Access paths',
				status: ToolCallStatus.PendingConfirmation,
				toolInput: '/a/one.ts, /a/two.ts',
				// A host claiming otherwise does not change that: the round trip is what is missing.
				editable: true,
				_meta: { requestId: 'req-3', promptRequest: { kind: 'path', accessKind: 'shell' } },
			};

			const invocation = toolCallStateToInvocation(tc);
			assert.deepStrictEqual({
				kind: invocation.toolSpecificData?.kind,
				editable: (invocation.toolSpecificData as IChatToolInputInvocationData | undefined)?.editable,
			}, {
				kind: 'input',
				editable: false,
			});
		});

		test('does not render a path permission as a terminal command', () => {
			// A path request's subject is a list of paths, not a command line,
			// even when its `accessKind` is `shell`.
			const tc: ToolCallPendingConfirmationState = {
				toolCallId: 'tc-perm-path',
				toolName: 'shell',
				displayName: 'Shell',
				invocationMessage: 'Access paths',
				status: ToolCallStatus.PendingConfirmation,
				toolInput: '/a/one.ts, /a/two.ts',
				_meta: { requestId: 'req-3', promptRequest: { kind: 'path', accessKind: 'shell' } },
			};

			const invocation = toolCallStateToInvocation(tc);
			assert.strictEqual(invocation.toolSpecificData?.kind, 'input');
		});

		test('sets subagent toolSpecificData from _meta for subagent toolKind', () => {
			const tc = createToolCallState({
				_meta: { toolKind: 'subagent', subagentDescription: 'Review code', subagentAgentName: 'code-reviewer' },
			});
			const invocation = toolCallStateToInvocation(tc);
			assert.ok(invocation.toolSpecificData);
			assert.strictEqual(invocation.toolSpecificData.kind, 'subagent');
			if (invocation.toolSpecificData.kind === 'subagent') {
				assert.strictEqual(invocation.toolSpecificData.description, 'Review code');
				assert.strictEqual(invocation.toolSpecificData.agentName, 'code-reviewer');
			}
		});

		test('sets MCP App toolSpecificData for running MCP tool calls', () => {
			const invocation = toolCallStateToInvocation(createToolCallState({
				toolInput: '{"topic":"metadata"}',
				contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'docs-customization' },
				_meta: {
					ui: {
						resourceUri: 'ui://docs/app',
						channel: 'mcp://copilot/test-session-1/docs',
					},
				},
			}));

			assert.deepStrictEqual(invocation.toolSpecificData, {
				kind: 'input',
				rawInput: { topic: 'metadata' },
				mcpAppData: {
					kind: 'agentHost',
					resourceUri: 'ui://docs/app',
					connectionAuthority: 'local',
					serverId: 'docs-customization',
					serverName: undefined,
					channel: 'mcp://copilot/test-session-1/docs',
				},
			});
		});

		test('does not set MCP App toolSpecificData for a streaming MCP tool call', () => {
			// A `Streaming` call is created in the UI's `Executing` state before
			// it may transition to confirmation, so the App must not mount yet.
			const invocation = toolCallStateToInvocation({
				toolCallId: 'tc-1',
				toolName: 'test_tool',
				displayName: 'Test Tool',
				invocationMessage: 'Running test tool...',
				status: ToolCallStatus.Streaming,
				contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'docs-customization' },
				_meta: {
					ui: {
						resourceUri: 'ui://docs/app',
						channel: 'mcp://copilot/test-session-1/docs',
					},
				},
			});

			assert.strictEqual(invocation.toolSpecificData, undefined);
		});

		test('does not derive a subagent chatResource when neither the tool call nor discovery content carries one', () => {
			const tc = createToolCallState({
				_meta: { toolKind: 'subagent', subagentDescription: 'Map aux bar + editor part creation' },
			});

			const invocation = toolCallStateToInvocation(tc);
			assert.strictEqual(invocation.toolSpecificData?.kind, 'subagent');
			if (invocation.toolSpecificData?.kind === 'subagent') {
				assert.strictEqual(invocation.toolSpecificData.chatResource, undefined);
			}
		});

		test('observes only failed subagent tools that produced a child chat', () => {
			const subagentContent: ToolResultContent = {
				type: ToolResultContentType.Subagent,
				resource: 'ahp-chat://subagent/session/tc-1',
				title: 'Explore',
				agentName: 'explore',
				description: 'Explores the codebase',
			};

			assert.deepStrictEqual({
				running: shouldObserveSubagentChat(createToolCallState({ toolName: 'task' })),
				completed: shouldObserveSubagentChat(createCompletedToolCall({ toolName: 'task' })),
				failedWithoutChild: shouldObserveSubagentChat(createCompletedToolCall({ toolName: 'task', success: false })),
				failedWithChild: shouldObserveSubagentChat(createCompletedToolCall({ toolName: 'task', success: false, content: [subagentContent] })),
			}, {
				running: true,
				completed: true,
				failedWithoutChild: false,
				failedWithChild: true,
			});
		});

		test('prefers the host-stamped _meta.subagentChatUri over a discovery content block resource', () => {
			const tc = createToolCallState({
				_meta: { toolKind: 'subagent', subagentChatUri: 'ahp-chat://subagent/stamped/tc-1' },
				content: [{
					type: ToolResultContentType.Subagent,
					resource: 'ahp-chat://subagent/discovery/tc-1',
					title: 'Explore',
					agentName: 'explore',
					description: 'Explores the codebase',
				}],
			});

			const invocation = toolCallStateToInvocation(tc);
			assert.strictEqual(invocation.toolSpecificData?.kind, 'subagent');
			if (invocation.toolSpecificData?.kind === 'subagent') {
				assert.strictEqual(invocation.toolSpecificData.agentDisplayName, 'Explore');
				assert.strictEqual(invocation.toolSpecificData.chatResource, 'ahp-chat://subagent/stamped/tc-1');
			}
		});

		test('passes subAgentInvocationId to ChatToolInvocation', () => {
			const tc = createToolCallState({});

			const invocation = toolCallStateToInvocation(tc, 'parent-tc-42');
			assert.strictEqual(invocation.subAgentInvocationId, 'parent-tc-42');
		});
	});

	suite('model comparison reference', () => {
		test('reconstructs the same narrowly trusted link for live completion and restored history', () => {
			const comparisonId = 'comparison-(one)';
			const tc = createCompletedToolCall({
				toolName: 'createModelComparison',
				pastTenseMessage: { markdown: '[untrusted](command:unrelated.command)' },
				content: [{ type: ToolResultContentType.Text, text: JSON.stringify({ comparisonId }) }],
			});
			const invocation = toolCallStateToInvocation(createToolCallState({ toolName: tc.toolName }));
			finalizeToolInvocation(invocation, tc);
			const expected = {
				value: `Started model comparison. [Open Comparison](command:${OPEN_SESSION_COMPARISON_COMMAND_ID}?%5B%22comparison-%28one%29%22%5D)`,
				isTrusted: { enabledCommands: [OPEN_SESSION_COMPARISON_COMMAND_ID] },
			};
			const messages = [invocation.pastTenseMessage, completedToolCallToSerialized(tc, undefined, URI.file('/'), 'remote-test').pastTenseMessage];
			assert.deepStrictEqual(messages.map(message => {
				assert.ok(message && typeof message !== 'string');
				return { value: message.value, isTrusted: message.isTrusted };
			}), [expected, expected]);
		});

		test('does not trust unrelated, failed or malformed tool output', () => {
			const messages = [
				{ toolName: 'otherTool', success: true, text: '{"comparisonId":"comparison"}' },
				{ toolName: 'createModelComparison', success: false, text: '{"comparisonId":"comparison"}' },
				{ toolName: 'createModelComparison', success: true, text: 'not JSON' },
				{ toolName: 'createModelComparison', success: true, text: 'null' },
				{ toolName: 'createModelComparison', success: true, text: '{"comparisonId":17}' },
			].map(({ toolName, success, text }) => completedToolCallToSerialized(createCompletedToolCall({
				toolName, success, content: [{ type: ToolResultContentType.Text, text }],
			}), undefined, URI.file('/'), 'local').pastTenseMessage);
			assert.deepStrictEqual(messages, ['Ran test tool', 'Running test tool...', 'Ran test tool', 'Ran test tool', 'Ran test tool']);
		});
	});

	suite('addComment reference', () => {

		const commentRange = { startLineNumber: 3, startColumn: 1, endLineNumber: 3, endColumn: 5 };

		function addCommentInput(text: string): string {
			return JSON.stringify({ resourceUri: 'file:///workspace/a.ts', range: commentRange, text });
		}

		function markdown(message: string | IMarkdownString | undefined): IMarkdownString {
			assert.ok(message && typeof message !== 'string', 'expected a markdown reference');
			return message;
		}

		test('renders tool name, truncated quoted preview and a reveal command link', () => {
			const tc = createToolCallState({ toolName: 'addComment', invocationMessage: 'Adding comment', toolInput: addCommentInput('This comment is quite long and should be truncated') });
			const message = markdown(toolCallStateToInvocation(tc).invocationMessage);

			assert.deepStrictEqual(
				{
					value: message.value,
					supportThemeIcons: message.supportThemeIcons,
					isTrusted: message.isTrusted,
				},
				{
					value: `[addComment "This comment is quite long and should be…"](command:_agentFeedbackReview.revealAt?${encodeURIComponent(JSON.stringify(['file:///workspace/a.ts', commentRange]))})`,
					supportThemeIcons: true,
					isTrusted: { enabledCommands: ['_agentFeedbackReview.revealAt'] },
				},
			);
		});

		test('maps the reveal command resource through the Agent Host connection', () => {
			const tc = createToolCallState({ toolName: 'addComment', invocationMessage: 'Adding comment', toolInput: addCommentInput('Remote note') });
			const resourceUris = createAgentHostResourceUriMapper('remote-test');
			const message = markdown(rawToolCallStateToInvocation(tc, undefined, URI.file('/'), 'local', undefined, undefined, resourceUris).invocationMessage);
			const mappedResource = resourceUris.fromAgentHost(URI.parse('file:///workspace/a.ts')).toString();

			assert.ok(message.value.includes(encodeURIComponent(JSON.stringify([mappedResource, commentRange]))), message.value);
		});

		test('does not truncate a short comment', () => {
			const tc = createToolCallState({ toolName: 'addComment', invocationMessage: 'Adding comment', toolInput: addCommentInput('Short note') });
			const message = markdown(toolCallStateToInvocation(tc).invocationMessage);
			assert.ok(message.value.includes('addComment "Short note"'), message.value);
			assert.ok(!message.value.includes('…'), message.value);
		});

		test('sets the same reference as the past-tense message on completion', () => {
			const running = createToolCallState({ toolName: 'addComment', invocationMessage: 'Adding comment', toolInput: addCommentInput('Short note') });
			const invocation = toolCallStateToInvocation(running);
			const completed = createCompletedToolCall({ toolName: 'addComment', toolInput: addCommentInput('Short note'), pastTenseMessage: 'Added comment' });
			finalizeToolInvocation(invocation, completed);
			assert.strictEqual(markdown(invocation.pastTenseMessage).value, markdown(invocation.invocationMessage).value);
		});

		test('falls back to the server message when the input cannot be parsed', () => {
			const tc = createToolCallState({ toolName: 'addComment', invocationMessage: 'Adding comment', toolInput: 'not json' });
			assert.strictEqual(toolCallStateToInvocation(tc).invocationMessage, 'Adding comment');
		});

		test('falls back to the server message when the range is not a valid 1-based range', () => {
			for (const range of [
				{ startLineNumber: 0, startColumn: 1, endLineNumber: 1, endColumn: 1 },
				{ startLineNumber: 1, startColumn: 1.5, endLineNumber: 1, endColumn: 2 },
				{ startLineNumber: -1, startColumn: 1, endLineNumber: 1, endColumn: 1 },
			]) {
				const tc = createToolCallState({ toolName: 'addComment', invocationMessage: 'Adding comment', toolInput: JSON.stringify({ resourceUri: 'file:///workspace/a.ts', range, text: 'hi' }) });
				assert.strictEqual(toolCallStateToInvocation(tc).invocationMessage, 'Adding comment', JSON.stringify(range));
			}
		});
	});

	suite('streaming tool invocations (#314858)', () => {

		type AnyToolCallState = Parameters<typeof rawToolCallStateToPreparedInvocation>[0];

		test('toolCallStateToStreamingInvocation starts in the native Streaming state', () => {
			const tc: AnyToolCallState = {
				toolCallId: 'tc-stream',
				toolName: 'bash',
				displayName: 'Bash',
				status: ToolCallStatus.Streaming,
				partialInput: '{"command":"npm test","description":"Run',
				invocationMessage: 'Running npm test',
			};
			const invocation = toolCallStateToStreamingInvocation(tc, undefined);
			const state = invocation.state.get();
			assert.strictEqual(state.type, IChatToolInvocation.StateKind.Streaming);
			if (state.type !== IChatToolInvocation.StateKind.Streaming) {
				return;
			}
			assert.deepStrictEqual({
				toolCallId: invocation.toolCallId,
				toolId: invocation.toolId,
				partialInput: state.partialInput.get(),
				streamingMessage: state.streamingMessage.get(),
				isComplete: IChatToolInvocation.isComplete(invocation),
			}, {
				toolCallId: 'tc-stream',
				toolId: 'bash',
				partialInput: { command: 'npm test', description: 'Run' },
				streamingMessage: 'Running npm test',
				isComplete: false,
			});
		});

		test('toolCallStateToStreamingInvocation defers partial input display for read tools', () => {
			const invocation = toolCallStateToStreamingInvocation({
				toolCallId: 'tc-read-stream',
				toolName: 'view',
				displayName: 'Read',
				status: ToolCallStatus.Streaming,
				partialInput: '{"path":"/repo/part',
				invocationMessage: { markdown: 'Reading [part](file:///repo/part)' },
				_meta: { toolKind: 'read' },
			}, undefined);
			const state = invocation.state.get();
			assert.strictEqual(state.type, IChatToolInvocation.StateKind.Streaming);
			if (state.type !== IChatToolInvocation.StateKind.Streaming) {
				return;
			}
			assert.deepStrictEqual({
				invocationMessage: invocation.invocationMessage,
				partialInput: state.partialInput.get(),
				streamingMessage: state.streamingMessage.get(),
			}, {
				invocationMessage: 'Read',
				partialInput: undefined,
				streamingMessage: 'Reading file',
			});
		});

		test('updateStreamingToolInvocation clears edit progress when a legacy tool resolves to read', () => {
			const invocation = toolCallStateToStreamingInvocation({
				toolCallId: 'tc-legacy-read-stream',
				toolName: 'str_replace_editor',
				displayName: 'Edit File',
				status: ToolCallStatus.Streaming,
				partialInput: '{"path":"/repo/part',
				invocationMessage: { markdown: 'Editing [part](file:///repo/part)' },
			}, undefined);
			const state = invocation.state.get();
			assert.strictEqual(state.type, IChatToolInvocation.StateKind.Streaming);
			if (state.type !== IChatToolInvocation.StateKind.Streaming) {
				return;
			}
			const beforeStreamingMessage = state.streamingMessage.get();
			const before = {
				partialInput: state.partialInput.get(),
				streamingMessage: typeof beforeStreamingMessage === 'string' ? beforeStreamingMessage : beforeStreamingMessage?.value,
			};

			updateStreamingToolInvocation(invocation, {
				toolCallId: 'tc-legacy-read-stream',
				toolName: 'str_replace_editor',
				displayName: 'Edit File',
				status: ToolCallStatus.Streaming,
				partialInput: '{"command":"view","path":"/repo/part',
				invocationMessage: { markdown: 'Reading [part](file:///repo/part)' },
				_meta: { toolKind: 'read' },
			}, '');

			assert.deepStrictEqual({
				before,
				after: {
					partialInput: state.partialInput.get(),
					streamingMessage: state.streamingMessage.get(),
				},
			}, {
				before: {
					partialInput: { path: '/repo/part' },
					streamingMessage: 'Editing [part](file:///repo/part)',
				},
				after: {
					partialInput: undefined,
					streamingMessage: 'Reading file',
				},
			});
		});

		test('toolCallStateToStreamingInvocation preserves search rendering before ready', () => {
			const invocation = toolCallStateToStreamingInvocation({
				toolCallId: 'tc-rg',
				toolName: 'rg',
				displayName: 'Search',
				status: ToolCallStatus.Streaming,
				_meta: { toolKind: 'search' },
			}, undefined);

			assert.deepStrictEqual(invocation.toolSpecificData, { kind: 'search' });
		});

		test('toolCallStateToStreamingInvocation preserves subagent metadata before ready', () => {
			const sessionResource = URI.parse('copilotcli:/session-1');
			const invocation = toolCallStateToStreamingInvocation({
				toolCallId: 'tc-subagent',
				toolName: 'task',
				displayName: 'Delegate Task',
				status: ToolCallStatus.Streaming,
				_meta: {
					toolKind: 'subagent',
					subagentDescription: 'Review current branch',
					subagentAgentName: 'code-review',
					subagentChatUri: buildSubagentChatUri(sessionResource.toString(), 'tc-subagent'),
				},
			}, undefined, sessionResource, '');

			assert.deepStrictEqual(invocation.toolSpecificData, {
				kind: 'subagent',
				description: 'Review current branch',
				agentName: 'code-review',
				chatResource: buildSubagentChatUri(sessionResource.toString(), 'tc-subagent'),
				hasStarted: false,
				isChatAvailable: false,
			});
		});

		test('finalizeToolInvocation preserves cancellation from streaming', () => {
			const invocation = toolCallStateToStreamingInvocation({
				toolCallId: 'tc-cancelled',
				toolName: 'client_tool',
				displayName: 'Client Tool',
				status: ToolCallStatus.Streaming,
			}, undefined);
			finalizeToolInvocation(invocation, {
				toolCallId: 'tc-cancelled',
				toolName: 'client_tool',
				displayName: 'Client Tool',
				status: ToolCallStatus.Cancelled,
				invocationMessage: 'Running client tool',
				reason: ToolCallCancellationReason.Denied,
				reasonMessage: 'Denied by the server',
			});

			assert.deepStrictEqual(invocation.state.get(), {
				type: IChatToolInvocation.StateKind.Cancelled,
				reason: ToolConfirmKind.Denied,
				reasonMessage: 'Denied by the server',
				parameters: undefined,
				confirmationMessages: undefined,
			});
		});

		test('transitionFromStreaming with a pending terminal prepared invocation yields a single terminal confirmation card', () => {
			// A terminal command streamed its args, then requested confirmation.
			const streaming = toolCallStateToStreamingInvocation({ toolCallId: 'tc-term', toolName: 'bash', displayName: 'Bash', status: ToolCallStatus.Streaming }, undefined);
			const pending: AnyToolCallState = {
				toolCallId: 'tc-term',
				toolName: 'bash',
				displayName: 'Bash',
				invocationMessage: 'Running `rm -rf build`',
				toolInput: 'rm -rf build',
				status: ToolCallStatus.PendingConfirmation,
				_meta: { toolKind: 'terminal' },
				confirmationTitle: 'Run command?',
			};

			const prepared = toolCallStateToPreparedInvocation(pending);
			assert.strictEqual(prepared.confirmationMessages?.title, 'Run command?');
			assert.strictEqual(prepared.toolSpecificData?.kind, 'terminal');

			streaming.transitionFromStreaming(prepared, undefined, undefined);
			assert.strictEqual(streaming.state.get().type, IChatToolInvocation.StateKind.WaitingForConfirmation);
			assert.strictEqual(streaming.toolSpecificData?.kind, 'terminal');
		});

		test('transitionFromStreaming with a non-confirmation prepared invocation goes straight to Executing', () => {
			const streaming = toolCallStateToStreamingInvocation({ toolCallId: 'tc-run', toolName: 'read_file', displayName: 'Read File', status: ToolCallStatus.Streaming }, undefined);
			const running: AnyToolCallState = { toolCallId: 'tc-run', toolName: 'read_file', displayName: 'Read File', invocationMessage: 'Reading file', status: ToolCallStatus.Running, confirmed: ToolCallConfirmationReason.NotNeeded };

			const prepared = toolCallStateToPreparedInvocation(running);
			assert.strictEqual(prepared.confirmationMessages, undefined);

			streaming.transitionFromStreaming(prepared, undefined, undefined);
			assert.strictEqual(streaming.state.get().type, IChatToolInvocation.StateKind.Executing);
		});

		test('keeps the MCP origin and source when metadata arrives after streaming starts', () => {
			const toolName = 'issue_read';
			const invocation = toolCallStateToStreamingInvocation({
				toolCallId: 'tc-mcp',
				toolName,
				displayName: toolName,
				status: ToolCallStatus.Streaming,
			}, undefined);
			const running = createToolCallState({
				toolCallId: 'tc-mcp',
				toolName,
				displayName: 'Read issue',
				invocationMessage: 'Read issue',
				_meta: { mcpServerName: 'GitHub', mcpToolName: 'issue_read' },
			});
			invocation.transitionFromStreaming(toolCallStateToPreparedInvocation(running), undefined, undefined);
			const runningOrigin = invocation.originMessage;
			const runningIcon = getToolInvocationIcon(invocation.toolId, invocation);
			const runningSource = invocation.source;
			invocation.requestConfirmation(toolCallStateToPreparedInvocation({
				...running,
				_meta: undefined,
				status: ToolCallStatus.PendingConfirmation,
				confirmationTitle: 'Allow tool from GitHub?',
			}));
			const pendingOrigin = invocation.originMessage;
			finalizeToolInvocation(invocation, createCompletedToolCall({ ...running, status: ToolCallStatus.Completed, pastTenseMessage: 'Read issue' }));

			assert.deepStrictEqual({
				runningOrigin,
				runningIcon,
				runningSource,
				pendingOrigin,
				pendingIcon: getToolInvocationIcon(invocation.toolId, invocation),
				completedOrigin: invocation.toJSON().originMessage,
				completedIcon: invocation.toJSON().icon,
				completedSource: invocation.toJSON().source,
				invocationMessage: invocation.invocationMessage,
				pastTenseMessage: invocation.pastTenseMessage,
			}, {
				runningOrigin: 'GitHub (MCP Server)',
				runningIcon: Codicon.mcp,
				runningSource: ToolDataSource.AgentHostMcp,
				pendingOrigin: 'GitHub (MCP Server)',
				pendingIcon: Codicon.mcp,
				completedOrigin: 'GitHub (MCP Server)',
				completedIcon: Codicon.mcp,
				completedSource: ToolDataSource.AgentHostMcp,
				invocationMessage: 'Read issue',
				pastTenseMessage: 'Read issue',
			});
		});

		test('updates MCP source and icon when metadata arrives during the tool lifecycle', () => {
			const streamingCall = { toolCallId: 'late', toolName: 'search_tools', displayName: 'Search', status: ToolCallStatus.Streaming as const };
			const metadata = { mcpServerName: 'Azure', toolKind: 'search' };
			const streaming = toolCallStateToStreamingInvocation(streamingCall, undefined);
			const streamingUpdates: [string, string][] = [];
			store.add(autorun(reader => {
				streaming.state.read(reader);
				streamingUpdates.push([streaming.source.type, getCompactCodicon(getToolInvocationIcon(streaming.toolId, streaming)).id]);
			}));
			updateStreamingToolInvocation(streaming, { ...streamingCall, _meta: metadata }, 'local');
			const running = createToolCallState({ toolCallId: 'late', toolName: 'search_tools' });
			const runningInvocation = toolCallStateToInvocation(running);
			updateRunningToolSpecificData(runningInvocation, { ...running, _meta: metadata });
			const pending = { ...running, status: ToolCallStatus.PendingConfirmation as const, confirmationTitle: 'Allow?' };
			const pendingInvocation = toolCallStateToInvocation(pending);
			pendingInvocation.updatePreparedInvocation(toolCallStateToPreparedInvocation({ ...pending, _meta: metadata }), undefined);
			const completedInvocation = toolCallStateToInvocation(running);
			finalizeToolInvocation(completedInvocation, createCompletedToolCall({ ...running, _meta: metadata, status: ToolCallStatus.Completed }));
			assert.deepStrictEqual({
				streaming: streamingUpdates,
				running: [runningInvocation.source, getToolInvocationIcon(runningInvocation.toolId, runningInvocation)],
				pending: [pendingInvocation.source, getToolInvocationIcon(pendingInvocation.toolId, pendingInvocation)],
				completed: [completedInvocation.toJSON().source, completedInvocation.toJSON().icon],
			}, {
				streaming: [['internal', Codicon.searchCompact.id], ['agent-host-mcp', Codicon.mcpCompact.id]],
				running: [ToolDataSource.AgentHostMcp, Codicon.mcp],
				pending: [ToolDataSource.AgentHostMcp, Codicon.mcp],
				completed: [ToolDataSource.AgentHostMcp, Codicon.mcp],
			});
		});

		test('requestConfirmation re-arms confirmation from Executing (Copilot Running → PendingConfirmation)', () => {
			// Real Copilot flow: onToolStart readies the tool (Running/Executing)
			// before the permission callback bounces it to PendingConfirmation.
			// requestConfirmation must move the SAME invocation back to
			// WaitingForConfirmation so a single card spans the lifecycle.
			const streaming = toolCallStateToStreamingInvocation({ toolCallId: 'tc-term', toolName: 'bash', displayName: 'Bash', status: ToolCallStatus.Streaming }, undefined);

			// Streaming → Running (confirmed: not-needed) → Executing.
			const running: AnyToolCallState = { toolCallId: 'tc-term', toolName: 'bash', displayName: 'Bash', invocationMessage: 'Running command', status: ToolCallStatus.Running, confirmed: ToolCallConfirmationReason.NotNeeded, _meta: { toolKind: 'terminal' } };
			streaming.transitionFromStreaming(toolCallStateToPreparedInvocation(running), undefined, undefined);
			assert.strictEqual(streaming.state.get().type, IChatToolInvocation.StateKind.Executing);

			// Running → PendingConfirmation via the permission callback.
			const pending: AnyToolCallState = { toolCallId: 'tc-term', toolName: 'bash', displayName: 'Bash', invocationMessage: 'Running `rm -rf build`', toolInput: 'rm -rf build', status: ToolCallStatus.PendingConfirmation, _meta: { toolKind: 'terminal' }, confirmationTitle: 'Run command?' };
			streaming.requestConfirmation(toolCallStateToPreparedInvocation(pending));
			assert.strictEqual(streaming.state.get().type, IChatToolInvocation.StateKind.WaitingForConfirmation);
			assert.strictEqual(streaming.toolSpecificData?.kind, 'terminal');
		});

		test('a same-state pending refresh replaces the visible terminal command without replacing its gate', () => {
			const first: AnyToolCallState = {
				toolCallId: 'tc-term',
				toolName: 'bash',
				displayName: 'Bash',
				invocationMessage: 'Running `npm config get registry`',
				toolInput: 'npm config get registry',
				status: ToolCallStatus.PendingConfirmation,
				_meta: { toolKind: 'terminal' },
				confirmationTitle: 'Run command?',
			};
			const invocation = toolCallStateToInvocation(first);
			const initialState = invocation.state.get();
			assert.strictEqual(initialState.type, IChatToolInvocation.StateKind.WaitingForConfirmation);
			const initialGate = initialState.type === IChatToolInvocation.StateKind.WaitingForConfirmation ? initialState.confirm : undefined;

			const refreshed: AnyToolCallState = {
				...first,
				invocationMessage: 'Running `npm install --registry=https://registry.npmjs.org`',
				toolInput: 'npm install --registry=https://registry.npmjs.org',
			};
			invocation.updatePreparedInvocation(toolCallStateToPreparedInvocation(refreshed), invocation.parameters);

			const state = invocation.state.get();
			const terminalData = invocation.toolSpecificData;
			assert.ok(terminalData?.kind === 'terminal' && hasKey(terminalData, { commandLine: true }));
			assert.deepStrictEqual({
				command: terminalData.commandLine.original,
				gatePreserved: state.type === IChatToolInvocation.StateKind.WaitingForConfirmation && state.confirm === initialGate,
			}, {
				command: 'npm install --registry=https://registry.npmjs.org',
				gatePreserved: true,
			});
		});

		test('a call the user approves stays visible once it completes, and one they decline is hidden', () => {
			const running = createToolCallState({ toolCallId: 'tc-grep', toolName: 'grep', displayName: 'Search', invocationMessage: 'Search for `thinkingStyle`', _meta: { toolKind: 'search' } });
			const pending: AnyToolCallState = { ...running, status: ToolCallStatus.PendingConfirmation, confirmationTitle: 'Allow search?' };
			const settle = (asksFirst: boolean, approved: boolean) => {
				// Copilot starts a call running and asks for approval later; other hosts can ask first.
				const invocation = toolCallStateToInvocation(asksFirst ? pending : running);
				if (!asksFirst) {
					invocation.requestConfirmation(toolCallStateToPreparedInvocation(pending));
				}
				const hiddenWhilePending = IChatToolInvocation.isEffectivelyHidden(invocation);
				IChatToolInvocation.confirmWith(invocation, { type: approved ? ToolConfirmKind.UserAction : ToolConfirmKind.Denied });
				finalizeToolInvocation(invocation, approved
					? createCompletedToolCall({ ...running, status: ToolCallStatus.Completed, pastTenseMessage: 'Searched for `thinkingStyle`' })
					: { ...running, status: ToolCallStatus.Cancelled, reason: ToolCallCancellationReason.Denied });
				return { hiddenWhilePending, hidden: IChatToolInvocation.isEffectivelyHidden(invocation) };
			};

			assert.deepStrictEqual({
				approvedAfterRunning: settle(false, true),
				approvedBeforeRunning: settle(true, true),
				declinedAfterRunning: settle(false, false),
				declinedBeforeRunning: settle(true, false),
			}, {
				approvedAfterRunning: { hiddenWhilePending: false, hidden: false },
				approvedBeforeRunning: { hiddenWhilePending: false, hidden: false },
				declinedAfterRunning: { hiddenWhilePending: false, hidden: true },
				declinedBeforeRunning: { hiddenWhilePending: false, hidden: true },
			});
		});

		test('requestConfirmation no-ops on a completed invocation', () => {
			const streaming = toolCallStateToStreamingInvocation({ toolCallId: 'tc-done', toolName: 'bash', displayName: 'Bash', status: ToolCallStatus.Streaming }, undefined);
			streaming.transitionFromStreaming(toolCallStateToPreparedInvocation({ toolCallId: 'tc-done', toolName: 'bash', displayName: 'Bash', invocationMessage: 'run', status: ToolCallStatus.Running, confirmed: ToolCallConfirmationReason.NotNeeded }), undefined, undefined);
			streaming.didExecuteTool(undefined);
			assert.strictEqual(IChatToolInvocation.isComplete(streaming), true);

			const pending: AnyToolCallState = { toolCallId: 'tc-done', toolName: 'bash', displayName: 'Bash', invocationMessage: 'confirm', status: ToolCallStatus.PendingConfirmation, confirmationTitle: 'Confirm?' };
			streaming.requestConfirmation(toolCallStateToPreparedInvocation(pending));
			assert.strictEqual(IChatToolInvocation.isComplete(streaming), true, 'completed invocation is not re-armed');
		});
	});

	suite('completedToolCallToEditParts', () => {
		for (const kind of ['edit', 'rename'] as const) {
			test(`keeps ${kind} pill snapshots distinct from their displayed file paths`, () => {
				const beforeFile = 'file:///repo/original.ts';
				const afterFile = kind === 'rename' ? 'file:///repo/renamed.ts' : beforeFile;
				const [edit] = completedToolCallToEditParts(createCompletedToolCall({
					content: [{
						type: ToolResultContentType.FileEdit,
						before: { uri: beforeFile, content: { uri: 'opaque-content:/a1' } },
						after: { uri: afterFile, content: { uri: 'opaque-content:/b2' } },
					}],
				}), 'remote');

				assert.deepStrictEqual({
					kind: edit.editKind,
					file: edit.uri.path,
					before: edit.beforeContentUri?.path,
					after: edit.afterContentUri?.path,
					beforeContent: edit.beforeContentUri && fromAgentHostUri(edit.beforeContentUri).toString(),
					afterContent: edit.afterContentUri && fromAgentHostUri(edit.afterContentUri).toString(),
					distinct: edit.beforeContentUri?.toString() !== edit.afterContentUri?.toString(),
				}, {
					kind,
					file: URI.parse(afterFile).path,
					before: URI.parse(beforeFile).path,
					after: URI.parse(afterFile).path,
					beforeContent: 'opaque-content:/a1',
					afterContent: 'opaque-content:/b2',
					distinct: true,
				});
			});
		}

		test('keeps child attribution separate from the edit undo stop', () => {
			const toolCall = createCompletedToolCall({
				toolCallId: 'child-patch',
				content: [{
					type: ToolResultContentType.FileEdit,
					before: { uri: 'file:///workspace/file.ts', content: { uri: 'agenthost-content:///before' } },
					after: { uri: 'file:///workspace/file.ts', content: { uri: 'agenthost-content:///after' } },
					diff: { added: 4, removed: 1 },
				}],
			});
			const [parentEdit] = completedToolCallToEditParts(toolCall, 'local');
			const [childEdit] = completedToolCallToEditParts(toolCall, 'local', 'root-subagent');
			assert.deepStrictEqual({
				childEdit,
				parentHasSubagentId: hasKey(parentEdit, { subAgentInvocationId: true }),
			}, {
				childEdit: { ...parentEdit, subAgentInvocationId: 'root-subagent' },
				parentHasSubagentId: false,
			});
		});
	});

	suite('finalizeToolInvocation', () => {

		for (const toolName of ['bash', 'powershell', 'local_shell']) {
			for (const success of [true, false]) {
				test(`omits duplicate terminal completion text for ${toolName} (${success ? 'success' : 'failure'}) in live and replayed tools`, () => {
					for (const pastTenseMessage of [undefined, 'Tool finished', 'Ran Bash']) {
						const running = createToolCallState({
							toolName,
							displayName: 'Bash',
							invocationMessage: 'Running tool',
							toolInput: JSON.stringify({ command: 'echo hi', description: 'Print greeting' }),
						});
						const completed = createCompletedToolCall({
							...running,
							status: ToolCallStatus.Completed,
							pastTenseMessage,
							success,
							content: [{ type: ToolResultContentType.Text, text: 'hi\n' }],
						});
						const invocation = toolCallStateToInvocation(running);
						finalizeToolInvocation(invocation, completed);
						const serialized = completedToolCallToSerialized(completed, undefined, URI.parse('cloud-session://host/session'), 'remote');
						const expected = {
							invocationMessage: `${success ? 'Running command' : 'Command failed'} \`Print greeting\``,
							pastTenseMessage: undefined,
							kind: 'terminal',
							command: 'echo hi',
							output: 'hi\r\n',
						};
						assert.deepStrictEqual([invocation, serialized].map(tool => ({
							invocationMessage: typeof tool.invocationMessage === 'string' ? tool.invocationMessage : tool.invocationMessage.value,
							pastTenseMessage: tool.pastTenseMessage,
							kind: tool.toolSpecificData?.kind,
							command: tool.toolSpecificData?.kind === 'terminal' ? tool.toolSpecificData.commandLine.original : undefined,
							output: tool.toolSpecificData?.kind === 'terminal' ? tool.toolSpecificData.terminalCommandOutput?.text : undefined,
						})), [expected, expected]);
					}
				});
			}
		}

		test('rewrites markdown links in pastTenseMessage through the agent host scheme', () => {
			const tc = createToolCallState({ status: ToolCallStatus.Running });
			const invocation = toolCallStateToInvocation(tc);

			rawFinalizeToolInvocation(invocation, {
				status: ToolCallStatus.Completed,
				toolCallId: 'tc-1',
				toolName: 'view_file',
				displayName: 'View File',
				invocationMessage: 'Reading file...',
				confirmed: ToolCallConfirmationReason.NotNeeded,
				success: true,
				pastTenseMessage: { markdown: 'Read [foo.ts](file:///path/to/foo.ts)' },
			} as ICompletedToolCall, URI.file('/'), 'ssh__macbook-air');

			assert.ok(invocation.pastTenseMessage);
			assert.strictEqual(typeof invocation.pastTenseMessage, 'object');
			const value = (invocation.pastTenseMessage as { value: string }).value;
			assert.strictEqual(value, 'Read [](vscode-agent-host://ssh__macbook-air/path/to/foo.ts?_ah%3DeyJzY2hlbWUiOiJmaWxlIn0)');
		});

		test('does not promote transient progress to the past-tense message', () => {
			const withPastTense = toolCallStateToInvocation(createToolCallState());
			updateRunningToolSpecificData(withPastTense, createToolCallState({ _meta: { progressMessage: 'Searching' } }));
			finalizeToolInvocation(withPastTense, createCompletedToolCall({ pastTenseMessage: 'Called test tool' }));
			const withoutPastTense = toolCallStateToInvocation(createToolCallState());
			updateRunningToolSpecificData(withoutPastTense, createToolCallState({ _meta: { progressMessage: 'Searching' } }));
			finalizeToolInvocation(withoutPastTense, createCompletedToolCall({ pastTenseMessage: undefined }));
			assert.deepStrictEqual({ withPastTense: withPastTense.pastTenseMessage, withoutPastTense: withoutPastTense.pastTenseMessage }, { withPastTense: 'Called test tool', withoutPastTense: undefined });
		});

		test('finalizes pty terminal tool with compatibility output and exit code', () => {
			const tc = createToolCallState({
				toolInput: 'echo hi',
				status: ToolCallStatus.Running,
				content: [
					{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal:///t4', title: 'Terminal' },
				],
			});
			const invocation = toolCallStateToInvocation(tc);

			finalizeToolInvocation(invocation, {
				status: ToolCallStatus.Completed,
				toolCallId: 'tc-1',
				toolName: 'test_tool',
				displayName: 'Test Tool',
				invocationMessage: 'Running test tool...',
				toolInput: 'echo hi',
				confirmed: ToolCallConfirmationReason.NotNeeded,
				success: true,
				pastTenseMessage: 'Ran echo hi',
				content: [
					{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal:///t4', title: 'Terminal' },
					{ type: ToolResultContentType.Text, text: 'output text' },
				],
			});

			assert.ok(invocation.toolSpecificData);
			assert.strictEqual(invocation.toolSpecificData.kind, 'terminal');
			const termData = invocation.toolSpecificData as { kind: 'terminal'; terminalCommandOutput?: { text: string }; terminalCommandState?: { exitCode: number } };
			assert.strictEqual(termData.terminalCommandOutput?.text, 'output text');
			assert.strictEqual(termData.terminalCommandState?.exitCode, 0);
			assert.strictEqual(IChatToolInvocation.resultDetails(invocation), undefined);
		});

		test('normalizes plain-text line endings for the detached terminal', () => {
			const tc = createToolCallState({
				toolInput: 'grep -n foo',
				status: ToolCallStatus.Running,
				content: [
					{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal:///t5', title: 'Terminal' },
				],
			});
			const invocation = toolCallStateToInvocation(tc);

			finalizeToolInvocation(invocation, {
				status: ToolCallStatus.Completed,
				toolCallId: 'tc-1',
				toolName: 'test_tool',
				displayName: 'Test Tool',
				invocationMessage: 'Running test tool...',
				toolInput: 'grep -n foo',
				confirmed: ToolCallConfirmationReason.NotNeeded,
				success: true,
				pastTenseMessage: 'Ran grep -n foo',
				content: [
					{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal:///t5', title: 'Terminal' },
					{ type: ToolResultContentType.Text, text: 'line1\nline2\r\nline3\n' },
				],
			});

			const termData = invocation.toolSpecificData as { kind: 'terminal'; terminalCommandOutput?: { text: string } };
			assert.strictEqual(termData.terminalCommandOutput?.text, 'line1\r\nline2\r\nline3\r\n');
		});

		test('keeps a confirmed MCP App visible after completion', () => {
			const tc = createToolCallState({
				toolInput: '{"topic":"metadata"}',
				contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'docs-customization' },
				_meta: {
					ui: {
						resourceUri: 'ui://docs/app',
						channel: 'mcp://copilot/test-session-1/docs',
					},
				},
			});
			const invocation = toolCallStateToInvocation({ ...tc, status: ToolCallStatus.PendingConfirmation });
			const pendingPresentation = invocation.presentation;

			finalizeToolInvocation(invocation, createCompletedToolCall({ ...tc, status: ToolCallStatus.Completed }));

			assert.deepStrictEqual({
				pendingPresentation,
				presentation: invocation.presentation,
				mcpAppData: invocation.toolSpecificData?.kind === 'input' ? invocation.toolSpecificData.mcpAppData : undefined,
			}, {
				pendingPresentation: ToolInvocationPresentation.HiddenAfterComplete,
				presentation: undefined,
				mcpAppData: {
					kind: 'agentHost',
					resourceUri: 'ui://docs/app',
					connectionAuthority: 'local',
					serverId: 'docs-customization',
					serverName: undefined,
					channel: 'mcp://copilot/test-session-1/docs',
				},
			});
		});

		test('finalizes generic tool with input/output details', () => {
			const tc = createToolCallState({
				status: ToolCallStatus.Running,
				toolInput: '{"path":"README.md"}',
			});
			const invocation = toolCallStateToInvocation(tc);

			finalizeToolInvocation(invocation, {
				status: ToolCallStatus.Completed,
				toolCallId: 'tc-1',
				toolName: 'test_tool',
				displayName: 'Test Tool',
				invocationMessage: 'Running test tool...',
				toolInput: '{"path":"README.md"}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
				success: true,
				pastTenseMessage: 'Read README',
				content: [{ type: ToolResultContentType.Text, text: '# VS Code' }],
			});

			const details = IChatToolInvocation.resultDetails(invocation);
			assertInputOutputDetails(details);
			assert.strictEqual(details.input, '{"path":"README.md"}');
			assert.deepStrictEqual(details.output, [{ type: 'embed', value: '# VS Code', isText: true, mimeType: 'text/plain' }]);
			assert.strictEqual(details.isError, false);
		});

		test('finalizes failed tool with error message', () => {
			const tc = createToolCallState({
				status: ToolCallStatus.Running,
				toolInput: '{"operation":"slow"}',
			});
			const invocation = toolCallStateToInvocation(tc);

			finalizeToolInvocation(invocation, {
				status: ToolCallStatus.Completed,
				toolCallId: 'tc-1',
				toolName: 'test_tool',
				displayName: 'Test Tool',
				invocationMessage: 'Running test tool...',
				toolInput: '{"operation":"slow"}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
				success: false,
				pastTenseMessage: 'Failed',
				error: { message: 'timeout' },
			});

			const details = IChatToolInvocation.resultDetails(invocation);
			assertInputOutputDetails(details);
			assert.strictEqual(details.isError, true);
			assert.deepStrictEqual(details.output, [{ type: 'embed', value: 'timeout', isText: true, mimeType: 'text/plain' }]);
		});

		test('returns file edits from completed tool call with FileEdit content', () => {
			const tc = createToolCallState({ status: ToolCallStatus.Running });
			const invocation = toolCallStateToInvocation(tc);

			const fileEdits = finalizeToolInvocation(invocation, {
				status: ToolCallStatus.Completed,
				toolCallId: 'tc-1',
				toolName: 'edit_file',
				displayName: 'Edit File',
				invocationMessage: 'Editing file...',
				confirmed: ToolCallConfirmationReason.NotNeeded,
				success: true,
				pastTenseMessage: 'Edited file',
				toolInput: JSON.stringify({ path: '/home/user/file.ts' }),
				content: [{
					type: ToolResultContentType.FileEdit,
					before: {
						uri: URI.file('/home/user/file.ts').toString(),
						content: { uri: 'agenthost-content:///session/snap/before' },
					},
					after: {
						uri: URI.file('/home/user/file.ts').toString(),
						content: { uri: 'agenthost-content:///session/snap/after' },
					},
				}],
			});

			assert.strictEqual(fileEdits.length, 1);
			assert.strictEqual(fileEdits[0].resource.fsPath.replace(/\\/g, '/'), '/home/user/file.ts');
			assert.strictEqual(fileEdits[0].beforeContentUri?.toString(), URI.parse('agenthost-content:///session/snap/before').toString());
			assert.strictEqual(fileEdits[0].afterContentUri?.toString(), URI.parse('agenthost-content:///session/snap/after').toString());
			assert.ok(fileEdits[0].undoStopId);
			assert.strictEqual(invocation.presentation, ToolInvocationPresentation.Hidden);
			assert.strictEqual(IChatToolInvocation.resultDetails(invocation), undefined);
		});

		test('does not hide presentation when tool with file edits fails', () => {
			const tc = createToolCallState({ status: ToolCallStatus.Running });
			const invocation = toolCallStateToInvocation(tc);

			finalizeToolInvocation(invocation, {
				status: ToolCallStatus.Completed,
				toolCallId: 'tc-1',
				toolName: 'edit_file',
				displayName: 'Edit File',
				invocationMessage: 'Editing file...',
				confirmed: ToolCallConfirmationReason.NotNeeded,
				success: false,
				pastTenseMessage: 'Failed to edit',
				error: { message: 'write error' },
				content: [{
					type: ToolResultContentType.FileEdit,
					after: {
						uri: URI.file('/home/user/file.ts').toString(),
						content: { uri: 'agenthost-content:///snap/after' },
					},
				}],
			});

			assert.notStrictEqual(invocation.presentation, ToolInvocationPresentation.Hidden);
		});

		test('returns empty file edits for cancelled tool call', () => {
			const tc = createToolCallState({ status: ToolCallStatus.Running });
			const invocation = toolCallStateToInvocation(tc);

			const fileEdits = finalizeToolInvocation(invocation, {
				status: ToolCallStatus.Cancelled,
				toolCallId: 'tc-1',
				toolName: 'edit_file',
				displayName: 'Edit File',
				invocationMessage: 'Editing file...',
				reason: ToolCallCancellationReason.Denied,
				reasonMessage: 'User cancelled',
			});

			assert.strictEqual(fileEdits.length, 0);
		});

		test('does not turn cancellation without a reason message into a tool failure', () => {
			const invocation = toolCallStateToInvocation(createToolCallState({ status: ToolCallStatus.Running, toolInput: undefined }));
			finalizeToolInvocation(invocation, {
				status: ToolCallStatus.Cancelled,
				toolCallId: 'tc-1',
				toolName: 'test_tool',
				displayName: 'Test Tool',
				invocationMessage: 'Running test tool...',
				reason: ToolCallCancellationReason.Denied,
			});
			assert.strictEqual(IChatToolInvocation.resultError(invocation), undefined);
		});

		test('finalized search tool keeps search rendering without generic details', () => {
			const tc = createToolCallState({
				status: ToolCallStatus.Running,
				_meta: { toolKind: 'search' },
				toolInput: '{"query":"terminal"}',
			});
			const invocation = toolCallStateToInvocation(tc);

			finalizeToolInvocation(invocation, {
				status: ToolCallStatus.Completed,
				toolCallId: 'tc-1',
				toolName: 'search',
				displayName: 'Search',
				invocationMessage: 'Searching...',
				_meta: { toolKind: 'search' },
				toolInput: '{"query":"terminal"}',
				confirmed: ToolCallConfirmationReason.NotNeeded,
				success: true,
				pastTenseMessage: 'Searched',
				content: [{ type: ToolResultContentType.Text, text: 'result' }],
			});

			assert.strictEqual(invocation.toolSpecificData?.kind, 'search');
			assert.strictEqual(IChatToolInvocation.resultDetails(invocation), undefined);
		});

		test('returns empty file edits when tool has no FileEdit content', () => {
			const tc = createToolCallState({ status: ToolCallStatus.Running });
			const invocation = toolCallStateToInvocation(tc);

			const fileEdits = finalizeToolInvocation(invocation, {
				status: ToolCallStatus.Completed,
				toolCallId: 'tc-1',
				toolName: 'test_tool',
				displayName: 'Test Tool',
				invocationMessage: 'Running test tool...',
				confirmed: ToolCallConfirmationReason.NotNeeded,
				success: true,
				pastTenseMessage: 'Ran test tool',
				content: [{ type: ToolResultContentType.Text, text: 'output' }],
			});

			assert.strictEqual(fileEdits.length, 0);
		});

		test('returns empty file edits when FileEdit has no before or after', () => {
			const tc = createToolCallState({ status: ToolCallStatus.Running });
			const invocation = toolCallStateToInvocation(tc);

			const fileEdits = finalizeToolInvocation(invocation, {
				status: ToolCallStatus.Completed,
				toolCallId: 'tc-1',
				toolName: 'edit_file',
				displayName: 'Edit File',
				invocationMessage: 'Editing file...',
				confirmed: ToolCallConfirmationReason.NotNeeded,
				success: true,
				pastTenseMessage: 'Edited',
				toolInput: JSON.stringify({ content: 'no path field' }),
				content: [{
					type: ToolResultContentType.FileEdit,
				}],
			});

			assert.strictEqual(fileEdits.length, 0);
		});

		test('returns file edit for create (only after present)', () => {
			const tc = createToolCallState({ status: ToolCallStatus.Running });
			const invocation = toolCallStateToInvocation(tc);

			const fileEdits = finalizeToolInvocation(invocation, {
				status: ToolCallStatus.Completed,
				toolCallId: 'tc-1',
				toolName: 'create_file',
				displayName: 'Create File',
				invocationMessage: 'Creating file...',
				confirmed: ToolCallConfirmationReason.NotNeeded,
				success: true,
				pastTenseMessage: 'Created file',
				content: [{
					type: ToolResultContentType.FileEdit,
					after: {
						uri: URI.file('/home/user/new-file.ts').toString(),
						content: { uri: 'agenthost-content:///snap/after' },
					},
				}],
			});

			assert.strictEqual(fileEdits.length, 1);
			assert.strictEqual(fileEdits[0].kind, 'create');
			assert.strictEqual(fileEdits[0].resource.fsPath.replace(/\\/g, '/'), '/home/user/new-file.ts');
			assert.strictEqual(fileEdits[0].beforeContentUri, undefined);
			assert.ok(fileEdits[0].afterContentUri);
		});

		test('preserves subagent credits when finalizing', () => {
			const tc = createToolCallState({
				status: ToolCallStatus.Running,
				_meta: { toolKind: 'subagent', subagentDescription: 'Find related files' },
			});
			const invocation = toolCallStateToInvocation(tc);
			assert.strictEqual(invocation.toolSpecificData?.kind, 'subagent');
			if (invocation.toolSpecificData?.kind === 'subagent') {
				invocation.toolSpecificData.credits = 2.5;
				invocation.toolSpecificData.isActive = true;
			}

			finalizeToolInvocation(invocation, {
				status: ToolCallStatus.Completed,
				toolCallId: 'tc-1',
				toolName: 'run_subagent',
				displayName: 'Run Subagent',
				invocationMessage: 'Running subagent...',
				confirmed: ToolCallConfirmationReason.NotNeeded,
				success: true,
				pastTenseMessage: 'Ran subagent',
				content: [{
					type: ToolResultContentType.Subagent,
					resource: 'copilot://session/subagent/tc-1',
					title: 'Explore',
					agentName: 'explore',
					description: 'Explores the codebase',
				}, {
					type: ToolResultContentType.Text,
					text: 'Subagent result',
				}],
			} as ICompletedToolCall);

			assert.strictEqual(invocation.toolSpecificData?.kind, 'subagent');
			if (invocation.toolSpecificData?.kind === 'subagent') {
				assert.strictEqual(invocation.toolSpecificData.agentDisplayName, 'Explore');
				assert.deepStrictEqual({
					credits: invocation.toolSpecificData.credits,
					isActive: invocation.toolSpecificData.isActive,
				}, {
					credits: 2.5,
					isActive: true,
				});
			}
		});
	});

	suite('activeTurnToProgress', () => {

		function createActiveTurnState(responseParts?: ActiveTurn['responseParts']): ActiveTurn {
			return {
				id: 'turn-active',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: message('Do things'),
				responseParts: responseParts ?? [],
				usage: undefined,
			};
		}

		test('empty active turn produces empty progress', () => {
			const result = activeTurnToProgress(URI.file('/'), createActiveTurnState(), undefined);
			assert.deepStrictEqual(result, []);
		});

		for (const { fileName, title, resource } of [
			{ fileName: '/workspaces/server/index.js', title: 'Edit index.js', resource: 'file:///workspaces/server/index.js' },
			{ fileName: 'C:\\workspace\\file.ts', title: 'Edit file.ts', resource: 'file:///c%3A/workspace/file.ts' },
			{ fileName: '\\\\server\\share\\file.ts', title: 'Edit file.ts', resource: 'file://server/share/file.ts' },
			{ fileName: '/workspace/a\\b.ts', title: 'Edit a\\b.ts', resource: 'file:///workspace/a%5Cb.ts' },
			{ fileName: '/workspace/a\\', title: 'Edit a\\', resource: 'file:///workspace/a%5C' },
		]) {
			test(`restores a remote write approval with a file pill and a plain filename in its title for ${fileName}`, () => {
				const result = activeTurnToProgress(URI.parse('provider:/session/from-host'), createActiveTurnState([{
					kind: ResponsePartKind.ToolCall,
					toolCall: {
						status: ToolCallStatus.PendingConfirmation, toolCallId: 'write', toolName: 'edit', displayName: 'Edit',
						invocationMessage: 'Edit file', confirmationTitle: 'Edit file', toolInput: fileName,
						_meta: { promptRequest: { kind: 'write', fileName } },
					},
				}]), 'sandbox.example');
				const invocation = result.find((part): part is IChatToolInvocation => part.kind === 'toolInvocation');
				assert.ok(invocation);
				const confirmation = IChatToolInvocation.getConfirmationMessages(invocation);
				assert.ok(confirmation?.message && typeof confirmation.message !== 'string');
				const rendered = store.add(renderMarkdown(confirmation.message, getChatMarkdownRenderOptions()));
				const target = rendered.element.querySelector('a')?.dataset.href;
				assert.deepStrictEqual({
					title: confirmation.title,
					resource: target ? fromAgentHostUri(URI.parse(target)).toString() : undefined,
					state: invocation.state.get().type,
				}, {
					title, resource,
					state: IChatToolInvocation.StateKind.WaitingForConfirmation,
				});
			});
		}

		test('includes usage progress from active turn usage', () => {
			const activeTurn = createActiveTurnState();
			activeTurn.usage = { inputTokens: 1000, outputTokens: 250 };

			const result = activeTurnToProgress(URI.file('/'), activeTurn, undefined);
			const usage = result[0] as IChatUsage;
			assert.deepStrictEqual(
				{ kind: usage.kind, promptTokens: usage.promptTokens, completionTokens: usage.completionTokens },
				{ kind: 'usage', promptTokens: 1000, completionTokens: 250 },
			);
		});

		test('produces markdown content for streamed text', () => {
			const result = activeTurnToProgress(URI.file('/'), createActiveTurnState([
				{ kind: ResponsePartKind.Markdown, id: 'md-1', content: 'Hello world' },
			]), undefined);
			assert.strictEqual(result.length, 1);
			assert.strictEqual(result[0].kind, 'markdownContent');
			assert.strictEqual((result[0] as IChatMarkdownContent).content.value, 'Hello world');
		});

		test('restores an ended response round as a hidden thinking-section boundary', () => {
			const result = activeTurnToProgress(URI.file('/'), createActiveTurnState([
				{ kind: ResponsePartKind.Reasoning, id: 'reasoning', content: 'Assessing final output steps' },
				{ kind: ResponsePartKind.SystemNotification, content: '', _meta: toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.ResponseRoundEnded }) },
				{ kind: ResponsePartKind.Markdown, id: 'streaming-text', content: '' },
			]), undefined);

			assert.deepStrictEqual(result, [
				{ kind: 'thinking', id: 'reasoning', value: 'Assessing final output steps', reasoningTimingSource: 'provider' },
				{ kind: 'thinking', value: '' },
			]);
		});

		test('drops an empty system notification without boundary metadata', () => {
			assert.deepStrictEqual(activeTurnToProgress(URI.file('/'), createActiveTurnState([
				{ kind: ResponsePartKind.SystemNotification, content: '' },
			]), undefined), []);
		});

		test('produces system notification for system notification response part', () => {
			const result = activeTurnToProgress(URI.file('/'), createActiveTurnState([
				{ kind: ResponsePartKind.SystemNotification, content: 'Shell command completed' },
			]), undefined);
			assert.strictEqual(result.length, 1);
			assert.strictEqual(result[0].kind, 'systemNotification');
			if (result[0].kind !== 'systemNotification') { return; }
			assert.strictEqual(result[0].content.value, 'Shell command completed');
		});

		test('produces warning for active worktree failure notification', () => {
			const result = activeTurnToProgress(URI.file('/'), createActiveTurnState([{
				kind: ResponsePartKind.SystemNotification,
				content: 'Worktree creation failed',
				_meta: toAgentSystemNotificationMeta({
					kind: AgentSystemNotificationKind.WorktreeCreationFailure,
					severity: AgentSystemNotificationSeverity.Warning,
				}),
			}]), undefined);

			assert.deepStrictEqual(result[0], {
				kind: 'warning',
				content: new MarkdownString('Worktree creation failed'),
			});
		});

		test('produces a warning that stays visible for a worktree with Git LFS pointer files', () => {
			const result = activeTurnToProgress(URI.file('/'), createActiveTurnState([{
				kind: ResponsePartKind.SystemNotification,
				content: 'Files stored with Git LFS are pointer files in this worktree.',
				_meta: toAgentSystemNotificationMeta({
					kind: AgentSystemNotificationKind.WorktreeGitLfsUnavailable,
					severity: AgentSystemNotificationSeverity.Warning,
				}),
			}]), undefined);

			assert.deepStrictEqual(result[0], {
				kind: 'warning',
				content: new MarkdownString('Files stored with Git LFS are pointer files in this worktree.'),
				keepVisibleWhenCollapsed: true,
			});
		});

		test('produces a warning with a Configure Tools link for active BYOK tool limit notification', () => {
			const result = activeTurnToProgress(URI.file('/'), createActiveTurnState([{
				kind: ResponsePartKind.SystemNotification,
				content: 'Only 128 of 200 [enabled](command:evil) tools are available to this model.',
				_meta: toAgentSystemNotificationMeta({
					kind: AgentSystemNotificationKind.ByokToolLimitExceeded,
					severity: AgentSystemNotificationSeverity.Warning,
				}),
			}]), undefined);

			assert.deepStrictEqual(result.map(part => part.kind === 'warning' ? { kind: part.kind, value: part.content.value, isTrusted: part.content.isTrusted, keepVisibleWhenCollapsed: part.keepVisibleWhenCollapsed } : part), [{
				kind: 'warning',
				value: 'Only 128 of 200 \\[enabled\\]\\(command:evil\\) tools are available to this model. [Configure Tools](command:aiCustomization.openManagementEditor?%5B%22tools%22%5D)',
				isTrusted: { enabledCommands: ['aiCustomization.openManagementEditor'] },
				keepVisibleWhenCollapsed: true,
			}]);
		});

		test('keeps host autolinks and HTML in a BYOK tool limit notification inert', () => {
			const injected = 'command:aiCustomization.openManagementEditor?%5B%22hooks%22%5D';
			const result = activeTurnToProgress(URI.file('/'), createActiveTurnState([{
				kind: ResponsePartKind.SystemNotification,
				content: `Some tools were dropped. <${injected}> <a href="${injected}">hooks</a> &lt;b&gt;`,
				_meta: toAgentSystemNotificationMeta({
					kind: AgentSystemNotificationKind.ByokToolLimitExceeded,
					severity: AgentSystemNotificationSeverity.Warning,
				}),
			}]), undefined);
			const warning = result[0];
			assert.ok(warning.kind === 'warning');

			const rendered = store.add(renderMarkdown(warning.content));
			assert.deepStrictEqual({
				links: [...rendered.element.querySelectorAll('a')].map(anchor => anchor.dataset.href),
				text: rendered.element.textContent,
			}, {
				links: ['command:aiCustomization.openManagementEditor?%5B%22tools%22%5D'],
				text: `Some tools were dropped. <${injected}> <a href="${injected}">hooks</a> &lt;b&gt; Configure Tools`,
			});
		});

		test('keeps a managed plugin preparation failure visible and its host text inert', () => {
			const text = 'Some plugins required by your organization admin could not be prepared. Continuing with the current setup. <command:evil> [details](command:evil) <b>security-guard</b> https://evil.example/x www.evil.example admin@evil.example';
			const result = activeTurnToProgress(URI.file('/'), createActiveTurnState([{
				kind: ResponsePartKind.SystemNotification,
				content: text,
				_meta: toAgentSystemNotificationMeta({
					kind: AgentSystemNotificationKind.ManagedPluginPreparationFailure,
					severity: AgentSystemNotificationSeverity.Warning,
				}),
			}]), undefined);
			const warning = result[0];
			assert.ok(warning.kind === 'warning');

			const rendered = store.add(renderMarkdown(warning.content));
			assert.deepStrictEqual({
				keepVisibleWhenCollapsed: warning.keepVisibleWhenCollapsed,
				links: rendered.element.querySelectorAll('a').length,
				text: rendered.element.textContent,
				plaintext: renderAsPlaintext(warning.content, { useLinkFormatter: true }),
			}, {
				keepVisibleWhenCollapsed: true,
				links: 0,
				text,
				plaintext: text,
			});
		});

		test('ends a managed plugin preparation failure with a trusted Retry link for its chat', () => {
			const text = 'Some plugins could not be prepared. <command:evil> [details](command:evil) https://evil.example/x';
			const target = { provider: 'copilotcli', session: 'ahp-session:/owner(1)', chat: 'ahp-session:/owner(1)/chats/peer%20chat' };
			const result = rawActiveTurnToProgress(URI.file('/'), createActiveTurnState([{
				kind: ResponsePartKind.SystemNotification,
				content: text,
				_meta: toAgentSystemNotificationMeta({
					kind: AgentSystemNotificationKind.ManagedPluginPreparationFailure,
					severity: AgentSystemNotificationSeverity.Warning,
				}),
			}]), 'local', undefined, undefined, undefined, undefined, undefined, target);
			const warning = result[0];
			assert.ok(warning.kind === 'warning');

			const rendered = store.add(renderMarkdown(warning.content));
			const links = [...rendered.element.querySelectorAll('a')].map(anchor => URI.parse(anchor.dataset.href!));
			assert.deepStrictEqual({
				isTrusted: warning.content.isTrusted,
				keepVisibleWhenCollapsed: warning.keepVisibleWhenCollapsed,
				links: links.map(link => ({ scheme: link.scheme, command: link.path, args: JSON.parse(link.query) })),
				text: rendered.element.textContent,
			}, {
				isTrusted: { enabledCommands: [AGENT_HOST_RETRY_MANAGED_PLUGINS_COMMAND_ID] },
				keepVisibleWhenCollapsed: true,
				links: [{ scheme: 'command', command: AGENT_HOST_RETRY_MANAGED_PLUGINS_COMMAND_ID, args: [target] }],
				text: `${text} Retry`,
			});
		});

		test('shows a failed Copilot hook as a warning with its Local label and a Disable Hook Warnings mute button, unless hook warnings are off', () => {
			const hookFailure = (hook: Record<string, unknown>, showHookFailures?: boolean) => systemNotificationToChatPart('The host text.', 'local', {
				...toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.Hook, severity: AgentSystemNotificationSeverity.Warning }),
				hook,
			}, undefined, showHookFailures);
			const summarize = (part: IChatProgress | undefined) => {
				if (part?.kind !== 'warning') {
					return part;
				}
				const rendered = store.add(renderMarkdown(part.content));
				return {
					text: rendered.element.textContent,
					links: rendered.element.querySelectorAll('a').length,
					keepVisibleWhenCollapsed: part.keepVisibleWhenCollapsed,
					mute: part.mute,
				};
			};
			const crash = { type: 'preToolUse', outcome: AgentHookOutcome.Failed, source: '.github/hooks/policy.json', message: 'Error: Hook command failed with code 1 [x](command:evil)' };
			const warning = (text: string) => ({
				text,
				links: 0,
				keepVisibleWhenCollapsed: true,
				mute: { commandId: 'workbench.action.chat.disableHookWarnings', tooltip: 'Disable Hook Warnings' },
			});

			assert.deepStrictEqual([
				summarize(hookFailure(crash, true)),
				// A hook event the client cannot label is shown with the host's text.
				summarize(hookFailure({ ...crash, type: 'notAHook' }, true)),
				summarize(hookFailure({ ...crash, type: 'constructor' }, true)),
				hookFailure(crash, false),
				hookFailure(crash),
			], [
				warning('The Pre-Tool Use hook from .github/hooks/policy.json failed: Error: Hook command failed with code 1 [x](command:evil)'),
				warning('The host text.'),
				warning('The host text.'),
				undefined,
				undefined,
			]);
		});

		test('shows a Copilot hook warning with its Local label and a Disable Hook Warnings mute button, unless hook warnings are off', () => {
			const hookWarning = (hook: Record<string, unknown>, showHookFailures?: boolean) => systemNotificationToChatPart('The host text.', 'local', {
				...toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.Hook, severity: AgentSystemNotificationSeverity.Warning }),
				hook,
			}, undefined, showHookFailures);
			const summarize = (part: IChatProgress | undefined) => part?.kind === 'warning'
				? { text: store.add(renderMarkdown(part.content)).element.textContent, keepVisibleWhenCollapsed: part.keepVisibleWhenCollapsed, mute: part.mute?.commandId }
				: part;
			const exitCode2 = { type: 'userPromptSubmitted', outcome: AgentHookOutcome.Warned, message: 'This prompt mentions WARNME; check before continuing.' };
			const shown = (text: string) => ({ text, keepVisibleWhenCollapsed: true, mute: 'workbench.action.chat.disableHookWarnings' });

			assert.deepStrictEqual([
				summarize(hookWarning(exitCode2, true)),
				summarize(hookWarning({ ...exitCode2, type: 'notAHook' }, true)),
				summarize(hookWarning({ outcome: AgentHookOutcome.Warned, message: 'Ignoring non-string modifiedPrompt returned by a hook (received number); the content is left unchanged.' }, true)),
				hookWarning(exitCode2, false),
			], [
				shown('Warning from the User Prompt Submit hook: This prompt mentions WARNME; check before continuing.'),
				shown('Warning from the notAHook hook: This prompt mentions WARNME; check before continuing.'),
				// Without an event there is nothing to relabel, so the host's own text is shown.
				shown('The host text.'),
				undefined,
			]);
		});

		test('shows a prompt a Copilot hook blocked as an error with the host\'s text, even with hook warnings off', () => {
			const hostText = 'A hook blocked this prompt: Prompts containing BLOCKME are not allowed [x](command:evil)';
			const blocked = (showHookFailures?: boolean) => systemNotificationToChatPart(hostText, 'local', {
				...toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.Hook, severity: AgentSystemNotificationSeverity.Error }),
				hook: { outcome: AgentHookOutcome.Blocked, message: 'Prompts containing BLOCKME are not allowed [x](command:evil)' },
			}, undefined, showHookFailures);
			const summarize = (part: IChatProgress | undefined) => {
				if (part?.kind !== 'warning') {
					return part;
				}
				const rendered = store.add(renderMarkdown(part.content));
				return { text: rendered.element.textContent, links: rendered.element.querySelectorAll('a').length, keepVisibleWhenCollapsed: part.keepVisibleWhenCollapsed, mute: part.mute, isError: part.isError };
			};
			const shown = { text: hostText, links: 0, keepVisibleWhenCollapsed: true, mute: undefined, isError: true };

			assert.deepStrictEqual([summarize(blocked(true)), summarize(blocked(false))], [shown, shown]);
		});

		test('styles workspace transitions as accessible transcript boundaries', () => {
			const notice = (workspaceKind: AgentSystemNotificationWorkspaceKind) => activeTurnToProgress(URI.file('/'), createActiveTurnState([{
				kind: ResponsePartKind.SystemNotification,
				content: 'Now working in vscode',
				_meta: toAgentSystemNotificationMeta({
					kind: AgentSystemNotificationKind.WorkspaceTransition,
					workspaceKind,
					workspaceName: 'vscode',
				}),
			}]), undefined)[0];

			assert.deepStrictEqual({
				folder: notice(AgentSystemNotificationWorkspaceKind.Folder),
				worktree: notice(AgentSystemNotificationWorkspaceKind.Worktree),
			}, {
				folder: {
					kind: 'systemNotification',
					content: new MarkdownString('Now working in vscode'),
					icon: Codicon.folderCompact,
					presentation: 'workspaceTransition',
					workspaceName: 'vscode',
					accessibilityLabel: 'Workspace changed. This session is now working directly in vscode.',
				},
				worktree: {
					kind: 'systemNotification',
					content: new MarkdownString('Now working in vscode'),
					icon: Codicon.worktreeCompact,
					presentation: 'workspaceTransition',
					workspaceName: 'vscode',
					accessibilityLabel: 'Workspace changed. This session is now working in vscode using an isolated worktree.',
				},
			});
		});

		test('styles automatic approval review terminal states', () => {
			const notice = (kind: AgentSystemNotificationKind) => activeTurnToProgress(URI.file('/'), createActiveTurnState([{
				kind: ResponsePartKind.SystemNotification,
				content: 'Automatic approval review changed state',
				_meta: toAgentSystemNotificationMeta({ kind }),
			}]), undefined)[0];

			assert.deepStrictEqual({
				timedOut: notice(AgentSystemNotificationKind.AutomaticApprovalReviewTimedOut),
				aborted: notice(AgentSystemNotificationKind.AutomaticApprovalReviewAborted),
				interrupted: notice(AgentSystemNotificationKind.AutomaticApprovalReviewInterrupted),
			}, {
				timedOut: { kind: 'systemNotification', content: new MarkdownString('Automatic approval review changed state'), icon: Codicon.clock, collapsible: true },
				aborted: { kind: 'systemNotification', content: new MarkdownString('Automatic approval review changed state'), icon: Codicon.circleSlash, collapsible: true },
				interrupted: { kind: 'systemNotification', content: new MarkdownString('Automatic approval review changed state'), icon: Codicon.warning },
			});
		});

		test('gives each Agent Merge notice an icon that matches what it reports', () => {
			const notice = (kind: AgentSystemNotificationKind) => activeTurnToProgress(URI.file('/'), createActiveTurnState([{
				kind: ResponsePartKind.SystemNotification,
				content: 'Agent Merge changed state',
				_meta: toAgentSystemNotificationMeta({ kind }),
			}]), undefined)[0];

			assert.deepStrictEqual({
				enabled: notice(AgentSystemNotificationKind.AgentMergeEnabled),
				configurationChanged: notice(AgentSystemNotificationKind.AgentMergeConfigurationChanged),
				disabled: notice(AgentSystemNotificationKind.AgentMergeDisabled),
				pullRequestMerged: notice(AgentSystemNotificationKind.AgentMergePullRequestMerged),
				blocked: notice(AgentSystemNotificationKind.AgentMergeBlocked),
				// An unrecognized kind must still render, using the default check.
				unknown: activeTurnToProgress(URI.file('/'), createActiveTurnState([{
					kind: ResponsePartKind.SystemNotification,
					content: 'Agent Merge changed state',
					_meta: { kind: 'somethingNewer' },
				}]), undefined)[0],
			}, {
				enabled: { kind: 'systemNotification', content: new MarkdownString('Agent Merge changed state'), icon: Codicon.gitMerge, collapsible: true, renderInlineTiming: true },
				configurationChanged: { kind: 'systemNotification', content: new MarkdownString('Agent Merge changed state'), icon: Codicon.settingsGear, collapsible: true, renderInlineTiming: true },
				disabled: { kind: 'systemNotification', content: new MarkdownString('Agent Merge changed state'), icon: Codicon.circleSlash, renderInlineTiming: true },
				pullRequestMerged: { kind: 'systemNotification', content: new MarkdownString('Agent Merge changed state'), icon: Codicon.gitMerge, renderInlineTiming: true },
				blocked: { kind: 'systemNotification', content: new MarkdownString('Agent Merge changed state'), icon: Codicon.warning, renderInlineTiming: true },
				unknown: { kind: 'systemNotification', content: new MarkdownString('Agent Merge changed state') },
			});
		});

		test('artifact automation notices reuse expandable system notifications and tolerate unknown metadata', () => {
			const notice = (kind: string | boolean | undefined, iconId = 'git-pull-request') => systemNotificationToChatPart('Automation changed\n\nWhat happens automatically.', 'host', { [AgentHostArtifactNoticeMetaKey]: { kind, iconId } });
			const base = { kind: 'systemNotification', content: new MarkdownString('Automation changed\n\nWhat happens automatically.') };
			assert.deepStrictEqual([
				notice('enabled'), notice('changed'), notice('disabled'), notice('future'), notice(true), notice(undefined), notice('enabled', 'invalid icon'), notice('enabled', ''),
			], [
				{ ...base, icon: { id: Codicon.gitPullRequest.id }, collapsible: true, renderInlineTiming: true },
				{ ...base, icon: { id: Codicon.gitPullRequest.id }, collapsible: true, renderInlineTiming: true },
				{ ...base, icon: Codicon.circleSlash, collapsible: true, renderInlineTiming: true },
				base, base, base,
				{ ...base, icon: Codicon.link, collapsible: true, renderInlineTiming: true },
				{ ...base, icon: Codicon.link, collapsible: true, renderInlineTiming: true },
			]);
		});

		test('produces thinking progress for reasoning', () => {
			const result = activeTurnToProgress(URI.file('/'), createActiveTurnState([
				{ kind: ResponsePartKind.Reasoning, id: 'r-1', content: 'Let me think about this...' },
			]), undefined);
			assert.strictEqual(result.length, 1);
			assert.strictEqual(result[0].kind, 'thinking');
			assert.strictEqual((result[0] as IChatThinkingPart).id, 'r-1');
		});

		test('preserves completed and unfinished reasoning timing on reconnect', () => {
			const result = activeTurnToProgress(URI.parse('external:/opaque/session'), createActiveTurnState([
				{ kind: ResponsePartKind.Reasoning, id: 'completed', content: 'Already thought', startedAt: '1970-01-01T00:00:01.000Z', duration: 45_000 },
				{ kind: ResponsePartKind.Reasoning, id: 'active', content: 'Still thinking', startedAt: '1970-01-01T00:01:00.000Z' },
			]), 'remote-host');

			assert.deepStrictEqual(result, [
				{ kind: 'thinking', id: 'completed', value: 'Already thought', reasoningTimingSource: 'provider', reasoningStartedAt: 1000, reasoningDurationMs: 45_000 },
				{ kind: 'thinking', id: 'active', value: 'Still thinking', reasoningTimingSource: 'provider', reasoningStartedAt: 60_000 },
			]);
		});

		test('reasoning comes before streamed text when ordered that way', () => {
			const result = activeTurnToProgress(URI.file('/'), createActiveTurnState([
				{ kind: ResponsePartKind.Reasoning, id: 'r-1', content: 'Hmm...' },
				{ kind: ResponsePartKind.Markdown, id: 'md-1', content: 'Result text' },
			]), undefined);
			assert.strictEqual(result.length, 2);
			assert.strictEqual(result[0].kind, 'thinking');
			assert.strictEqual(result[1].kind, 'markdownContent');
		});

		test('serializes completed tool calls', () => {
			const result = activeTurnToProgress(URI.file('/'), createActiveTurnState([
				{
					kind: ResponsePartKind.ToolCall,
					toolCall: {
						status: ToolCallStatus.Completed,
						toolCallId: 'tc-done',
						toolName: 'test_tool',
						displayName: 'Test Tool',
						invocationMessage: 'Ran test',
						confirmed: ToolCallConfirmationReason.NotNeeded,
						success: true,
						pastTenseMessage: 'Ran test tool',
					} as ToolCallResponsePart['toolCall'],
				},
			]), undefined);
			assert.strictEqual(result.length, 1);
			assert.strictEqual(result[0].kind, 'toolInvocationSerialized');
		});

		test('creates live invocations for running tool calls', () => {
			const result = activeTurnToProgress(URI.file('/'), createActiveTurnState([
				{
					kind: ResponsePartKind.ToolCall,
					toolCall: createToolCallState({
						toolCallId: 'tc-running',
						status: ToolCallStatus.Running,
					}),
				},
			]), undefined);
			assert.strictEqual(result.length, 1);
			// Live ChatToolInvocation - check it has the right toolCallId
			const invocation = result[0] as { toolCallId?: string; kind?: string };
			assert.strictEqual(invocation.toolCallId, 'tc-running');
		});

		test('hydrates another client tool without a confirmation invocation', () => {
			const toolCall: ToolCallPendingConfirmationState = {
				toolCallId: 'tc-other-client',
				toolName: 'run_task',
				displayName: 'Run Task',
				invocationMessage: 'Run task',
				toolInput: '{"task":"build"}',
				confirmationTitle: 'Allow Run Task?',
				status: ToolCallStatus.PendingConfirmation,
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'owner-client' },
			};
			const result = activeTurnToProgress(URI.file('/'), createActiveTurnState([
				{ kind: ResponsePartKind.ToolCall, toolCall },
			]), undefined, {
				currentClientId: 'viewer-client',
				cancelOtherClientToolCall: () => { },
			});
			const invocation = result[0] as IChatToolInvocation;

			assert.deepStrictEqual({
				kind: invocation.kind,
				state: invocation.state.get().type,
				hasOtherClientData: !!invocation.otherClientToolCall,
			}, {
				kind: 'toolInvocation',
				state: IChatToolInvocation.StateKind.Executing,
				hasOtherClientData: true,
			});
		});

		test('hydrates another client streaming tool with its cancel affordance', () => {
			const toolCall: ToolCallResponsePart['toolCall'] = {
				toolCallId: 'tc-other-client-streaming',
				toolName: 'run_task',
				displayName: 'Run Task',
				status: ToolCallStatus.Streaming,
				contributor: { kind: ToolCallContributorKind.Client, clientId: 'owner-client' },
			};
			const result = activeTurnToProgress(URI.file('/'), createActiveTurnState([
				{ kind: ResponsePartKind.ToolCall, toolCall },
			]), undefined, {
				currentClientId: 'viewer-client',
				cancelOtherClientToolCall: () => { },
			});
			const invocation = result[0] as IChatToolInvocation;

			assert.deepStrictEqual({
				state: invocation.state.get().type,
				hasOtherClientData: !!invocation.otherClientToolCall,
			}, {
				state: IChatToolInvocation.StateKind.Executing,
				hasOtherClientData: true,
			});
		});

		test('creates confirmation invocations for pending tool confirmations', () => {
			const result = activeTurnToProgress(URI.file('/'), createActiveTurnState([
				{
					kind: ResponsePartKind.ToolCall,
					toolCall: {
						toolCallId: 'tc-pending',
						toolName: 'bash',
						displayName: 'Bash',
						invocationMessage: 'Run command',
						status: ToolCallStatus.PendingConfirmation,
						confirmationTitle: 'Run command',
						riskAssessment: {
							kind: ToolCallRiskAssessmentKind.Judge,
							status: ToolCallRiskAssessmentStatus.Complete,
							reason: 'The command removes a project file.',
							safety: 0.15,
						},
						toolInput: 'echo hello',
					},
				},
			]), undefined);
			assert.strictEqual(result.length, 1);
			// PendingConfirmation tools have input-style specific data (no terminal content yet)
			const invocation = result[0] as IChatToolInvocation;
			assert.ok(invocation.toolSpecificData);
			assert.strictEqual(invocation.toolSpecificData.kind, 'input');
			const state = invocation.state.get();
			assert.deepStrictEqual(state.type === IChatToolInvocation.StateKind.WaitingForConfirmation ? state.confirmationMessages?.approvalReason : undefined, {
				status: 'complete',
				explanation: 'The command removes a project file.',
				safety: 0.15,
			});
		});

		test('creates loading confirmation invocations while judgement is pending', () => {
			const invocation = toolCallStateToInvocation({
				toolCallId: 'tc-judging',
				toolName: 'bash',
				displayName: 'Bash',
				invocationMessage: 'Run command',
				status: ToolCallStatus.PendingConfirmation,
				confirmationTitle: 'Run command',
				riskAssessment: {
					kind: ToolCallRiskAssessmentKind.Judge,
					status: ToolCallRiskAssessmentStatus.Loading,
				},
				toolInput: 'echo hello',
			});
			const state = invocation.state.get();

			assert.deepStrictEqual(state.type === IChatToolInvocation.StateKind.WaitingForConfirmation ? state.confirmationMessages?.approvalReason : undefined, {
				status: 'loading',
			});
		});

		test('updates a rendered confirmation when asynchronous judgement completes', () => {
			const invocation = toolCallStateToInvocation({
				toolCallId: 'tc-judging',
				toolName: 'bash',
				displayName: 'Bash',
				invocationMessage: 'Run command',
				status: ToolCallStatus.PendingConfirmation,
				confirmationTitle: 'Run command',
				riskAssessment: {
					kind: ToolCallRiskAssessmentKind.Judge,
					status: ToolCallRiskAssessmentStatus.Loading,
				},
				toolInput: 'echo hello',
			});

			invocation.updateConfirmationMessages({
				title: 'Run command',
				message: 'Run command',
				approvalReason: {
					status: 'complete',
					explanation: 'This command modifies protected files.',
					safety: 0.1,
				},
			});
			const state = invocation.state.get();

			assert.deepStrictEqual(state.type === IChatToolInvocation.StateKind.WaitingForConfirmation ? state.confirmationMessages?.approvalReason : undefined, {
				status: 'complete',
				explanation: 'This command modifies protected files.',
				safety: 0.1,
			});
		});

		test('explains a request Assisted permissions did not review in the confirmation disclaimer', () => {
			const confirmationMessages = (meta: Record<string, unknown> | undefined) => {
				const state = toolCallStateToInvocation({
					toolCallId: 'tc-unreviewed',
					toolName: 'bash',
					displayName: 'Bash',
					invocationMessage: 'Run command',
					status: ToolCallStatus.PendingConfirmation,
					confirmationTitle: 'Run command',
					toolInput: 'echo hello',
					...(meta ? { _meta: meta } : {}),
				}).state.get();
				return state.type === IChatToolInvocation.StateKind.WaitingForConfirmation ? state.confirmationMessages : undefined;
			};

			assert.deepStrictEqual({
				notice: confirmationMessages({ 'vscode.assistedApprovalNotice': 'Assisted permissions couldn\'t review this request in time.' })?.disclaimer,
				blank: confirmationMessages({ 'vscode.assistedApprovalNotice': ' ' })?.disclaimer,
				absent: confirmationMessages(undefined)?.disclaimer,
			}, {
				notice: 'Assisted permissions couldn\'t review this request in time.',
				blank: undefined,
				absent: undefined,
			});
		});

		test('preserves create metadata and proposed content for pending file confirmations', () => {
			const fileUri = URI.file('/workspace/package.json');
			const invocation = toolCallStateToInvocation({
				toolCallId: 'tc-create',
				toolName: 'write',
				displayName: 'Write',
				invocationMessage: 'Creating package.json',
				status: ToolCallStatus.PendingConfirmation,
				confirmationTitle: 'Create file?',
				edits: {
					items: [{
						after: {
							uri: 'file:///workspace/package.json',
							content: { uri: 'pending-edit-content://session/tc-create/package.json' },
						},
					}],
				},
			});

			assert.deepStrictEqual(invocation.toolSpecificData, {
				kind: 'modifiedFilesConfirmation',
				options: ['Allow'],
				modifiedFiles: [{
					uri: fileUri,
					editKind: 'create',
					originalUri: undefined,
					modifiedContentUri: toAgentHostContentUri(URI.parse('pending-edit-content://session/tc-create/package.json'), 'local', fileUri),
					originalContentUri: undefined,
					insertions: undefined,
					deletions: undefined,
					title: 'package.json',
					description: '/workspace/package.json',
				}],
			});
		});

		for (const authority of ['local', 'remote-host']) {
			test(`maps pending file confirmations through the connection while preserving ${authority} content references`, () => {
				const file = URI.parse('file:///tmp/foo.txt');
				const originalFile = URI.parse('file:///tmp/old.txt');
				const before = URI.parse('pending-edit-content:///opaque/before');
				const after = URI.parse('pending-edit-content:///opaque/after');
				const resourceUris = authority === 'local' ? identityAgentHostResourceUriMapper : {
					fromAgentHost: (resource: URI) => resource.with({ scheme: 'test-remote', authority }),
					toAgentHost: (resource: URI) => resource.with({ scheme: file.scheme, authority: '' }),
				};
				const invocation = rawToolCallStateToInvocation({
					toolCallId: 'tc-rename',
					toolName: 'edit',
					displayName: 'Edit',
					invocationMessage: 'Editing foo.txt',
					status: ToolCallStatus.PendingConfirmation,
					confirmationTitle: 'Write file?',
					edits: {
						items: [{
							before: { uri: originalFile.toString(), content: { uri: before.toString() } },
							after: { uri: file.toString(), content: { uri: after.toString() } },
						}],
					},
				}, undefined, URI.parse('custom-session:/opaque'), authority, undefined, undefined, resourceUris);

				assert.deepStrictEqual(invocation.toolSpecificData, {
					kind: 'modifiedFilesConfirmation',
					options: ['Allow'],
					modifiedFiles: [{
						uri: resourceUris.fromAgentHost(file),
						editKind: 'rename',
						originalUri: resourceUris.fromAgentHost(originalFile),
						modifiedContentUri: toAgentHostContentUri(after, authority, file),
						originalContentUri: toAgentHostContentUri(before, authority, originalFile),
						insertions: undefined,
						deletions: undefined,
						title: 'foo.txt',
						description: '/tmp/foo.txt',
					}],
				});
			});
		}

		test('includes all parts in correct order', () => {
			const result = activeTurnToProgress(URI.file('/'), createActiveTurnState([
				{ kind: ResponsePartKind.Reasoning, id: 'r-1', content: 'Thinking...' },
				{ kind: ResponsePartKind.Markdown, id: 'md-1', content: 'Output so far' },
				{
					kind: ResponsePartKind.ToolCall,
					toolCall: createToolCallState({
						toolCallId: 'tc-1',
						status: ToolCallStatus.Running,
					}),
				},
				{
					kind: ResponsePartKind.ToolCall,
					toolCall: {
						toolCallId: 'tc-2',
						toolName: 'test_tool',
						displayName: 'Test Tool',
						invocationMessage: 'Confirm',
						status: ToolCallStatus.PendingConfirmation,
						confirmationTitle: 'Confirm',
					},
				},
			]), undefined);
			// reasoning + text + tool call + pending confirmation = 4 items
			assert.strictEqual(result.length, 4);
			assert.strictEqual(result[0].kind, 'thinking');
			assert.strictEqual(result[1].kind, 'markdownContent');
		});
	});

	suite('terminal content blocks', () => {

		test('completed tool call with terminal content block sets terminalCommandUri', () => {
			const tc = createCompletedToolCall({
				_meta: { toolKind: 'terminal' },
				toolInput: 'npm test',
				content: [
					{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal:///abc123', title: 'Terminal', isPty: false },
				],
				success: true,
			});

			const turn = createTurn({
				responseParts: [{ kind: ResponsePartKind.ToolCall, toolCall: tc } as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;
			assert.ok(serialized.toolSpecificData);
			assert.strictEqual(serialized.toolSpecificData.kind, 'terminal');
			const termData = serialized.toolSpecificData as { kind: 'terminal'; terminalCommandUri?: { toString(): string } };
			assert.ok(termData.terminalCommandUri);
			assert.strictEqual(termData.terminalCommandUri.toString(), 'agenthost-terminal:/abc123');
		});

		test('terminal content block skips bookkeeping text output', () => {
			const tc = createCompletedToolCall({
				_meta: {
					toolKind: 'terminal',
				},
				toolInput: 'npm test',
				content: [
					{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal:///abc123', title: 'Terminal', isPty: false },
					{ type: ToolResultContentType.Text, text: 'text-output' },
				],
				success: true,
			});

			const turn = createTurn({
				responseParts: [{ kind: ResponsePartKind.ToolCall, toolCall: tc } as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;
			const termData = serialized.toolSpecificData as { kind: 'terminal'; terminalCommandUri?: { toString(): string }; terminalCommandOutput?: { text: string } };
			// Terminal content block URI should be set
			assert.ok(termData.terminalCommandUri);
			assert.strictEqual(termData.terminalCommandOutput, undefined);
		});

		for (const authority of ['local', 'remote-host']) {
			for (const preview of [undefined, '', 'preview only\n']) {
				test(`preserves retained terminal identity through live and history mapping on ${authority} with ${JSON.stringify(preview)} preview`, () => {
					const sessionResource = URI.file('/');
					const terminalResource = 'agenthost-terminal:/terminal';
					const running = createToolCallState({
						toolName: 'bash',
						toolInput: 'npm test',
						_meta: { toolKind: 'terminal' },
						content: [
							{ type: ToolResultContentType.Text, text: 'Saved to: /tmp/artifact-b.txt' },
							{
								type: ToolResultContentType.Terminal,
								resource: terminalResource,
								title: 'Bash',
								isPty: false,
								result: { exitCode: 0, preview, truncated: true },
							},
						],
					});
					const invocation = rawToolCallStateToInvocation(running, undefined, sessionResource, authority);
					const liveOutput = getSerializedTerminalData(invocation.toJSON()).terminalCommandOutput;
					const completed = createCompletedToolCall({ ...running, status: ToolCallStatus.Completed });
					rawFinalizeToolInvocation(invocation, completed, sessionResource, authority);
					const completedOutput = getSerializedTerminalData(invocation.toJSON()).terminalCommandOutput;
					const history = rawTurnsToHistory(sessionResource, [createTurn({
						responseParts: [{ kind: ResponsePartKind.ToolCall, toolCall: completed }],
					})], 'p', authority);
					const response = history.find(item => item.type === 'response');
					const serialized = response?.parts.find(part => part.kind === 'toolInvocationSerialized');
					assert.ok(serialized?.kind === 'toolInvocationSerialized');
					const liveExpected = {
						text: 'Saved to: /tmp/artifact-b.txt',
						truncated: true,
					};
					const completedExpected = {
						...liveExpected,
						...(preview === undefined ? {} : { fullOutputPreview: preview.replace(/\r?\n/g, '\r\n') }),
					};
					assert.deepStrictEqual({
						live: liveOutput,
						completed: completedOutput,
						history: getSerializedTerminalData(serialized).terminalCommandOutput,
						liveUri: URI.revive(invocation.toolSpecificData?.kind === 'terminal' ? invocation.toolSpecificData.terminalCommandUri : undefined)?.toString(),
						historyUri: URI.revive(getSerializedTerminalData(serialized).terminalCommandUri)?.toString(),
					}, {
						live: liveExpected,
						completed: completedExpected,
						history: completedExpected,
						liveUri: terminalResource,
						historyUri: terminalResource,
					});
				});
			}
		}

		test('retains completion prose alongside a structured retained-output preview', () => {
			const tc = createCompletedToolCall({
				_meta: { toolKind: 'terminal' },
				toolInput: 'cat large-output.txt',
				content: [
					{ type: ToolResultContentType.Text, text: 'Output too large to read at once (25 KB). Saved to: /tmp/output.txt\nUse view with view_range to examine portions of the output.<shellId: 104 completed with exit code -1>' },
					{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal://shell/copilotNonPtyShells/tc-1', title: 'Run Shell Command', isPty: false, result: { exitCode: 0, preview: 'preview only\n', truncated: true } },
				],
				success: true,
			});

			const turn = createTurn({
				responseParts: [{ kind: ResponsePartKind.ToolCall, toolCall: tc } as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;
			const termData = getSerializedTerminalData(serialized);
			assert.deepStrictEqual({
				output: termData.terminalCommandOutput,
				state: termData.terminalCommandState,
			}, {
				output: {
					text: 'Output too large to read at once (25 KB). Saved to: /tmp/output.txt\r\nUse view with view_range to examine portions of the output.',
					truncated: true,
					fullOutputPreview: 'preview only\r\n',
				},
				state: { exitCode: 0 },
			});
		});

		test('preserves an explicitly empty non-PTY retained completion snapshot', () => {
			const tc = createCompletedToolCall({
				_meta: { toolKind: 'terminal' },
				toolInput: 'true',
				content: [
					{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal://shell/copilotNonPtyShells/tc-1', title: 'Run Shell Command', isPty: false, result: { exitCode: 0, preview: '' } },
				],
				success: true,
			});

			const turn = createTurn({
				responseParts: [{ kind: ResponsePartKind.ToolCall, toolCall: tc } as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;
			const termData = getSerializedTerminalData(serialized);
			assert.deepStrictEqual(termData.terminalCommandOutput, { text: '' });
		});

		test('does not store an explicitly empty PTY completion preview when isPty is omitted', () => {
			const tc = createCompletedToolCall({
				_meta: { toolKind: 'terminal' },
				toolInput: 'true',
				content: [
					{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal:///pty-empty', title: 'Run Shell Command', result: { exitCode: 0, preview: '' } },
				],
				success: true,
			});

			const turn = createTurn({
				responseParts: [{ kind: ResponsePartKind.ToolCall, toolCall: tc } as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;
			const termData = getSerializedTerminalData(serialized);
			assert.strictEqual(termData.terminalCommandOutput, undefined);
		});

		test('does not use text content when a terminal block owns the output', () => {
			const tc = createCompletedToolCall({
				_meta: { toolKind: 'terminal' },
				toolInput: 'ehco hi',
				content: [
					{ type: ToolResultContentType.Text, text: 'bash: line 1: ehco: command not found\n<shellId: 104 completed with exit code 127>' },
					{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal://shell/copilotNonPtyShells/tc-1', title: 'Run Shell Command', isPty: false, result: { exitCode: 127 } },
				],
				success: true,
			});

			const turn = createTurn({
				responseParts: [{ kind: ResponsePartKind.ToolCall, toolCall: tc } as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;
			const termData = getSerializedTerminalData(serialized);
			assert.strictEqual(termData.terminalCommandState?.exitCode, 127);
			assert.strictEqual(termData.terminalCommandOutput, undefined);
		});

		test('reads legacy terminalComplete blocks from old persisted state', () => {
			const tc = createCompletedToolCall({
				_meta: { toolKind: 'terminal' },
				toolInput: 'pwd',
				content: [
					{ type: ToolResultContentType.Text, text: '/repo\n' },
					// Removed from the protocol in AHP 0.7.0; may linger in old persisted turns.
					{ type: 'terminalComplete', exitCode: 127, preview: 'legacy preview\n' } as unknown as ToolResultContent,
				],
				success: true,
			});

			const turn = createTurn({
				responseParts: [{ kind: ResponsePartKind.ToolCall, toolCall: tc } as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;
			const termData = getSerializedTerminalData(serialized);
			// The legacy block's completion data is preserved instead of
			// degrading to the Text fallback and the tool success flag.
			assert.strictEqual(termData.terminalCommandOutput?.text, 'legacy preview\r\n');
			assert.strictEqual(termData.terminalCommandState?.exitCode, 127);
		});

		test('keeps zero terminal completion exit code as success for completed SDK shell tool history', () => {
			const tc = createCompletedToolCall({
				_meta: { toolKind: 'terminal' },
				toolInput: 'pwd',
				content: [
					{ type: ToolResultContentType.Text, text: '/repo\n' },
					{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal://shell/copilotNonPtyShells/tc-1', title: 'Run Shell Command', isPty: false, result: { exitCode: 0 } },
				],
				success: true,
			});

			const turn = createTurn({
				responseParts: [{ kind: ResponsePartKind.ToolCall, toolCall: tc } as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;
			assert.strictEqual(serialized.toolSpecificData?.kind, 'terminal');
			const termData = serialized.toolSpecificData as { kind: 'terminal'; terminalCommandState?: { exitCode: number } };
			assert.strictEqual(termData.terminalCommandState?.exitCode, 0);
		});

		test('does not fall back to tool success when terminal completion has no exit code', () => {
			const tc = createCompletedToolCall({
				_meta: { toolKind: 'terminal' },
				toolInput: 'pwd',
				content: [
					{ type: ToolResultContentType.Text, text: '/repo\n' },
					{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal://shell/copilotNonPtyShells/tc-1', title: 'Run Shell Command', isPty: false, result: {} },
				],
				success: true,
			});

			const turn = createTurn({
				responseParts: [{ kind: ResponsePartKind.ToolCall, toolCall: tc } as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;
			assert.strictEqual(serialized.toolSpecificData?.kind, 'terminal');
			const termData = serialized.toolSpecificData as { kind: 'terminal'; terminalCommandState?: { exitCode: number } };
			assert.strictEqual(termData.terminalCommandState, undefined);
		});

		test('uses failed tool state when an output-only terminal has no shell exit', () => {
			const tc = createCompletedToolCall({
				_meta: { toolKind: 'terminal' },
				toolInput: 'eci hi',
				content: [
					{ type: ToolResultContentType.Text, text: '/bin/bash: eci: command not found\n' },
					{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal://shell/copilotNonPtyShells/tc-1', title: 'Run Shell Command', isPty: false },
				],
				success: false,
			});

			const turn = createTurn({
				responseParts: [{ kind: ResponsePartKind.ToolCall, toolCall: tc } as ToolCallResponsePart],
			});

			const history = turnsToHistory(URI.file('/'), [turn], 'p');
			const response = history[1];
			assert.strictEqual(response.type, 'response');
			if (response.type !== 'response') { return; }
			const serialized = response.parts[0] as IChatToolInvocationSerialized;
			assert.strictEqual(serialized.toolSpecificData?.kind, 'terminal');
			const termData = serialized.toolSpecificData as { kind: 'terminal'; terminalCommandState?: { exitCode: number } };
			assert.deepStrictEqual(termData.terminalCommandState, { exitCode: 1 });
		});

		test('running tool call with terminal content block sets terminalCommandUri', () => {
			const tc = createToolCallState({
				_meta: { toolKind: 'terminal' },
				toolInput: 'npm test',
				content: [
					{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal:///running-term', title: 'Terminal' },
				],
			});

			const invocation = toolCallStateToInvocation(tc);
			assert.ok(invocation.toolSpecificData);
			assert.strictEqual(invocation.toolSpecificData.kind, 'terminal');
			const termData = invocation.toolSpecificData as { kind: 'terminal'; terminalCommandUri?: { toString(): string } };
			assert.ok(termData.terminalCommandUri);
			assert.strictEqual(termData.terminalCommandUri.toString(), 'agenthost-terminal:/running-term');
		});

		test('finalize preserves terminal URI from content block', () => {
			const tc = createToolCallState({
				_meta: { toolKind: 'terminal' },
				toolInput: 'echo hello',
				content: [
					{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal:///final-term', title: 'Terminal' },
				],
			});
			const invocation = toolCallStateToInvocation(tc);

			finalizeToolInvocation(invocation, {
				status: ToolCallStatus.Completed,
				toolCallId: 'tc-1',
				toolName: 'test_tool',
				displayName: 'Test Tool',
				invocationMessage: 'Running test tool...',
				_meta: { toolKind: 'terminal' },
				toolInput: 'echo hello',
				confirmed: ToolCallConfirmationReason.NotNeeded,
				success: true,
				pastTenseMessage: 'Ran echo hello',
				content: [
					{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal:///final-term', title: 'Terminal' },
				],
			});

			assert.ok(invocation.toolSpecificData);
			assert.strictEqual(invocation.toolSpecificData.kind, 'terminal');
			const termData = invocation.toolSpecificData as { kind: 'terminal'; terminalCommandUri?: { toString(): string }; terminalCommandState?: { exitCode: number } };
			assert.ok(termData.terminalCommandUri);
			assert.strictEqual(termData.terminalCommandUri.toString(), 'agenthost-terminal:/final-term');
			assert.strictEqual(termData.terminalCommandState?.exitCode, 0);
		});

		test('finalize uses terminal completion exit code over SDK tool success', () => {
			const tc = createToolCallState({
				_meta: { toolKind: 'terminal' },
				toolInput: 'false',
				status: ToolCallStatus.Running,
			});
			const invocation = toolCallStateToInvocation(tc);

			finalizeToolInvocation(invocation, {
				status: ToolCallStatus.Completed,
				toolCallId: 'tc-1',
				toolName: 'bash',
				displayName: 'Run Shell Command',
				invocationMessage: 'Running shell command',
				_meta: { toolKind: 'terminal' },
				toolInput: 'false',
				confirmed: ToolCallConfirmationReason.NotNeeded,
				success: true,
				pastTenseMessage: 'Ran false',
				content: [
					{ type: ToolResultContentType.Text, text: '' },
					{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal://shell/copilotNonPtyShells/tc-1', title: 'Run Shell Command', isPty: false, result: { exitCode: 1 } },
				],
			});

			assert.strictEqual(invocation.toolSpecificData?.kind, 'terminal');
			const termData = invocation.toolSpecificData as { kind: 'terminal'; terminalCommandState?: { exitCode: number } };
			assert.strictEqual(termData.terminalCommandState?.exitCode, 1);
		});

	});

	suite('updateRunningToolSpecificData', () => {

		test('sets subagent toolSpecificData from content and notifies state observers', () => {
			const tc = createToolCallState({
				_meta: { toolKind: 'subagent', subagentDescription: 'Find related files' },
			});
			const invocation = toolCallStateToInvocation(tc);
			assert.strictEqual(invocation.toolSpecificData?.kind, 'subagent');

			// Simulate subagent content arriving via ChatToolCallContentChanged
			const runningTc: ToolCallRunningState = {
				...tc,
				status: ToolCallStatus.Running,
				_meta: { toolKind: 'subagent', subagentDescription: 'Find related files' },
				content: [{
					type: ToolResultContentType.Subagent,
					resource: 'copilot://session/subagent/tc-1',
					title: 'Explore',
					agentName: 'explore',
					description: 'Explores the codebase',
				}],
			};

			let stateChanged = false;
			const disposable = autorun(r => {
				invocation.state.read(r);
				stateChanged = true;
			});
			stateChanged = false; // reset after initial read
			const before = invocation.toolSpecificData;

			updateRunningToolSpecificData(invocation, runningTc);

			assert.strictEqual(stateChanged, true, 'state observers should be notified');
			assert.notStrictEqual(invocation.toolSpecificData, before, 'toolSpecificData should be replaced');
			assert.strictEqual(invocation.toolSpecificData?.kind, 'subagent');
			if (invocation.toolSpecificData?.kind === 'subagent') {
				assert.strictEqual(invocation.toolSpecificData.agentDisplayName, 'Explore');
				assert.strictEqual(invocation.toolSpecificData.agentName, 'explore');
				// description is the TASK description from _meta, not the agent description
				assert.strictEqual(invocation.toolSpecificData.description, 'Find related files');
			}
			disposable.dispose();
		});

		test('preserves subagent credits when refreshing toolSpecificData from content', () => {
			const tc = createToolCallState({
				_meta: { toolKind: 'subagent', subagentDescription: 'Find related files' },
			});
			const invocation = toolCallStateToInvocation(tc);
			assert.strictEqual(invocation.toolSpecificData?.kind, 'subagent');

			// Simulate the session handler having recorded this subagent's credits.
			if (invocation.toolSpecificData?.kind === 'subagent') {
				invocation.toolSpecificData.credits = 1.5;
			}

			const runningTc: ToolCallRunningState = {
				...tc,
				status: ToolCallStatus.Running,
				_meta: { toolKind: 'subagent', subagentDescription: 'Find related files' },
				content: [{
					type: ToolResultContentType.Subagent,
					resource: 'copilot://session/subagent/tc-1',
					title: 'Explore',
					agentName: 'explore',
					description: 'Explores the codebase',
				}],
			};

			updateRunningToolSpecificData(invocation, runningTc);

			assert.strictEqual(invocation.toolSpecificData?.kind, 'subagent');
			if (invocation.toolSpecificData?.kind === 'subagent') {
				assert.strictEqual(invocation.toolSpecificData.credits, 1.5, 'credits should survive a toolSpecificData refresh');
			}
		});

		test('preserves subagent model identity and configuration when refreshing toolSpecificData from content', () => {
			const tc = createToolCallState({
				_meta: { toolKind: 'subagent', subagentDescription: 'Find related files' },
			});
			const invocation = toolCallStateToInvocation(tc);
			assert.strictEqual(invocation.toolSpecificData?.kind, 'subagent');

			// Simulate the session handler having recorded this subagent's model.
			if (invocation.toolSpecificData?.kind === 'subagent') {
				invocation.toolSpecificData.modelId = 'agent-host-copilotcli:claude-sonnet-4';
				invocation.toolSpecificData.modelName = 'Claude Sonnet 4';
				invocation.toolSpecificData.modelConfiguration = { thinkingLevel: 'high', contextSize: 1000000 };
				invocation.toolSpecificData.runtimeModelConfiguration = { reasoningEffort: 'xhigh', contextTier: 'long_context' };
			}

			const runningTc: ToolCallRunningState = {
				...tc,
				status: ToolCallStatus.Running,
				_meta: { toolKind: 'subagent', subagentDescription: 'Find related files' },
				content: [{
					type: ToolResultContentType.Subagent,
					resource: 'copilot://session/subagent/tc-1',
					title: 'Explore',
					agentName: 'explore',
					description: 'Explores the codebase',
				}],
			};

			updateRunningToolSpecificData(invocation, runningTc);

			assert.strictEqual(invocation.toolSpecificData?.kind, 'subagent');
			if (invocation.toolSpecificData?.kind === 'subagent') {
				assert.deepStrictEqual({
					modelId: invocation.toolSpecificData.modelId,
					modelName: invocation.toolSpecificData.modelName,
					modelConfiguration: invocation.toolSpecificData.modelConfiguration,
					runtimeModelConfiguration: invocation.toolSpecificData.runtimeModelConfiguration,
				}, {
					modelId: 'agent-host-copilotcli:claude-sonnet-4',
					modelName: 'Claude Sonnet 4',
					modelConfiguration: { thinkingLevel: 'high', contextSize: 1000000 },
					runtimeModelConfiguration: { reasoningEffort: 'xhigh', contextTier: 'long_context' },
				});
			}
		});

		for (const withDiscovery of [false, true]) {
			test(`preserves subagent model identity through completion and serialization (discovery=${withDiscovery})`, () => {
				const invocation = toolCallStateToInvocation(createToolCallState({ toolName: 'task' }));
				assert.ok(invocation.toolSpecificData?.kind === 'subagent');
				invocation.toolSpecificData.modelId = 'agent-host-copilotcli:openrouter/amazon/nova-micro-v1';
				invocation.toolSpecificData.modelName = 'OpenRouter/Amazon: Nova Micro 1.0';
				invocation.toolSpecificData.modelConfiguration = { reasoningEffort: 'low', contextTier: 'long_context' };
				invocation.toolSpecificData.runtimeModelConfiguration = { reasoningEffort: 'xhigh', contextTier: 'long_context' };
				finalizeToolInvocation(invocation, createCompletedToolCall({
					toolName: 'task',
					content: withDiscovery ? [{ type: ToolResultContentType.Subagent, resource: 'copilot://session/subagent/tc-1', title: 'Explore' }] : [],
				}));
				const serialized = invocation.toJSON();
				assert.deepStrictEqual(serialized.toolSpecificData?.kind === 'subagent' ? {
					modelId: serialized.toolSpecificData.modelId,
					modelName: serialized.toolSpecificData.modelName,
					modelConfiguration: serialized.toolSpecificData.modelConfiguration,
					runtimeModelConfiguration: serialized.toolSpecificData.runtimeModelConfiguration,
				} : undefined, {
					modelId: 'agent-host-copilotcli:openrouter/amazon/nova-micro-v1',
					modelName: 'OpenRouter/Amazon: Nova Micro 1.0',
					modelConfiguration: { reasoningEffort: 'low', contextTier: 'long_context' },
					runtimeModelConfiguration: { reasoningEffort: 'xhigh', contextTier: 'long_context' },
				});
			});
		}

		test('mounts MCP App toolSpecificData when a confirmed MCP tool starts running', () => {
			// The MCP App channel is present in `_meta.ui` from the first tool
			// state (a tool cannot start until its server is Ready), but the App
			// is only mounted once the tool leaves confirmation and starts
			// running.
			const meta = {
				ui: {
					resourceUri: 'ui://docs/app',
					channel: 'mcp://copilot/test-session-1/docs',
				},
			};
			const invocation = toolCallStateToInvocation({
				toolCallId: 'tc-1',
				toolName: 'test_tool',
				displayName: 'Test Tool',
				invocationMessage: 'Running test tool...',
				status: ToolCallStatus.PendingConfirmation,
				toolInput: '{"topic":"metadata"}',
				contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'docs-customization' },
				_meta: meta,
			});
			// Confirmation state carries the raw input but does not mount the App. It is read-only:
			// this adapter never returns an edited input to the host.
			assert.deepStrictEqual(invocation.toolSpecificData, { kind: 'input', rawInput: { topic: 'metadata' }, editable: false });

			let stateChanged = false;
			const disposable = autorun(r => {
				invocation.state.read(r);
				stateChanged = true;
			});
			stateChanged = false;

			updateRunningToolSpecificData(invocation, createToolCallState({
				toolInput: '{"topic":"metadata"}',
				contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'docs-customization' },
				_meta: meta,
			}));

			assert.strictEqual(stateChanged, true, 'state observers should be notified');
			assert.deepStrictEqual(invocation.toolSpecificData, {
				kind: 'input',
				rawInput: { topic: 'metadata' },
				mcpAppData: {
					kind: 'agentHost',
					resourceUri: 'ui://docs/app',
					connectionAuthority: 'local',
					serverId: 'docs-customization',
					serverName: undefined,
					channel: 'mcp://copilot/test-session-1/docs',
				},
			});
			disposable.dispose();
		});

		test('updates MCP App data when the host-provided server name changes', () => {
			const tc = createToolCallState({
				contributor: { kind: ToolCallContributorKind.MCP, customizationId: 'docs-customization' },
				_meta: { ui: { resourceUri: 'ui://docs/app', channel: 'mcp://opaque-host-channel' } },
			});
			const invocation = toolCallStateToInvocation(tc);
			let stateChanges = 0;
			store.add(autorun(reader => {
				invocation.state.read(reader);
				stateChanges++;
			}));
			updateRunningToolSpecificData(invocation, {
				...tc,
				_meta: { ...tc._meta, mcpServerName: 'docs' },
			});

			assert.deepStrictEqual(invocation.toolSpecificData, {
				kind: 'input',
				rawInput: {},
				mcpAppData: {
					kind: 'agentHost',
					resourceUri: 'ui://docs/app',
					connectionAuthority: 'local',
					serverId: 'docs-customization',
					serverName: 'docs',
					channel: 'mcp://opaque-host-channel',
				},
			});
			assert.strictEqual(stateChanges, 2);
		});

		test('does not notify when no subagent content is present', () => {
			const tc = createToolCallState({});
			const invocation = toolCallStateToInvocation(tc);
			const originalData = invocation.toolSpecificData;

			const runningTc: ToolCallRunningState = {
				...tc,
				status: ToolCallStatus.Running,
			};

			updateRunningToolSpecificData(invocation, runningTc);
			assert.strictEqual(invocation.toolSpecificData, originalData, 'toolSpecificData should not change');
		});

		test('refreshes terminal output as text content streams (built-in bash)', () => {
			const tc = createToolCallState({
				toolName: 'bash',
				toolInput: 'sleep 1; echo hi',
				_meta: { toolKind: 'terminal' },
			});
			const invocation = toolCallStateToInvocation(tc);
			assert.strictEqual(invocation.toolSpecificData?.kind, 'terminal');
			assert.strictEqual((invocation.toolSpecificData as { terminalCommandOutput?: { text: string } }).terminalCommandOutput, undefined);

			const runningTc: ToolCallRunningState = {
				...tc,
				status: ToolCallStatus.Running,
				content: [{ type: ToolResultContentType.Text, text: 'hi\n' }],
			};

			updateRunningToolSpecificData(invocation, runningTc);
			const termData = invocation.toolSpecificData as { kind: 'terminal'; terminalCommandOutput?: { text: string } };
			assert.strictEqual(termData.kind, 'terminal');
			assert.strictEqual(termData.terminalCommandOutput?.text, 'hi\r\n');
		});

		test('preserves AHP terminal fields (terminalToolSessionId, terminalCommandUri) when refreshing output', () => {
			// Simulates the race where `_reviveTerminalIfNeeded` has populated
			// AHP terminal fields and a subsequent content change triggers
			// `updateRunningToolSpecificData`. The async-populated fields
			// must survive the refresh.
			const tc = createToolCallState({
				toolName: 'bash',
				toolInput: 'echo hi',
				_meta: { toolKind: 'terminal' },
			});
			const invocation = toolCallStateToInvocation(tc);
			const reviveUri = URI.parse('agenthost-terminal:///t9');
			invocation.toolSpecificData = {
				kind: 'terminal',
				commandLine: { original: 'echo hi' },
				language: 'shellscript',
				terminalToolSessionId: 'session-id-from-revive',
				terminalCommandUri: reviveUri,
				terminalCommandId: 'cmd-id-from-revive',
			};

			const runningTc: ToolCallRunningState = {
				...tc,
				status: ToolCallStatus.Running,
				content: [{ type: ToolResultContentType.Text, text: 'hi\n' }],
			};

			updateRunningToolSpecificData(invocation, runningTc);
			const termData = invocation.toolSpecificData as {
				kind: 'terminal';
				terminalToolSessionId?: string;
				terminalCommandUri?: URI;
				terminalCommandId?: string;
				terminalCommandOutput?: { text: string };
			};
			assert.strictEqual(termData.terminalToolSessionId, 'session-id-from-revive');
			assert.strictEqual(termData.terminalCommandUri, reviveUri);
			assert.strictEqual(termData.terminalCommandId, 'cmd-id-from-revive');
			assert.strictEqual(termData.terminalCommandOutput?.text, 'hi\r\n');
		});

		test('notifies for terminal preview and truncation changes only', () => {
			const initialResult = { preview: 'preview', truncated: true };
			const tc = createToolCallState({
				toolName: 'bash',
				toolInput: 'npm test',
				_meta: { toolKind: 'terminal' },
				content: [{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal:/terminal', title: 'Bash', isPty: false, result: initialResult }],
			});
			const invocation = toolCallStateToInvocation(tc);
			invocation.toolSpecificData = { ...getSerializedTerminalData(invocation.toJSON()), terminalCommandId: 'late-command-id' };
			const results = [
				initialResult,
				{ ...initialResult, preview: 'updated preview' },
				{ ...initialResult, preview: 'updated preview' },
				{ ...initialResult, truncated: false },
				{ ...initialResult, truncated: false },
			];
			const changes = results.map(result => {
				const previousData = invocation.toolSpecificData;
				const previousState = invocation.state.get();
				updateRunningToolSpecificData(invocation, {
					...tc,
					content: [{ type: ToolResultContentType.Terminal, resource: 'agenthost-terminal:/terminal', title: 'Bash', isPty: false, result }],
				});
				return { changed: previousData !== invocation.toolSpecificData, notified: previousState !== invocation.state.get() };
			});
			const terminal = getSerializedTerminalData(invocation.toJSON());
			assert.deepStrictEqual({ changes, output: terminal.terminalCommandOutput, commandId: terminal.terminalCommandId }, {
				changes: [false, true, false, true, false].map(changed => ({ changed, notified: changed })),
				output: { text: 'preview', truncated: false },
				commandId: 'late-command-id',
			});
		});

		test('applies _meta.progressMessage to the executing invocation progress', () => {
			const updated = toolCallStateToInvocation(createToolCallState());
			updateRunningToolSpecificData(updated, createToolCallState({ _meta: { progressMessage: 'Searching' } }));
			const seeded = toolCallStateToInvocation(createToolCallState({ _meta: { progressMessage: 'Ranking' } }));
			assert.deepStrictEqual({ updated: executingProgressMessage(updated), seeded: executingProgressMessage(seeded) }, { updated: 'Searching', seeded: 'Ranking' });
		});

		test('an empty _meta.progressMessage clears the message already shown', () => {
			const invocation = toolCallStateToInvocation(createToolCallState());
			updateRunningToolSpecificData(invocation, createToolCallState({ _meta: { progressMessage: 'Searching' } }));
			updateRunningToolSpecificData(invocation, createToolCallState({ _meta: { progressMessage: '' } }));
			const seeded = toolCallStateToInvocation(createToolCallState({ _meta: { progressMessage: '' } }));
			assert.deepStrictEqual({ cleared: executingProgressMessage(invocation), seeded: executingProgressMessage(seeded) }, { cleared: '', seeded: '' });
		});

		test('keeps the current progress when _meta.progressMessage is missing or not a string', () => {
			const invocation = toolCallStateToInvocation(createToolCallState());
			updateRunningToolSpecificData(invocation, createToolCallState({ _meta: { progressMessage: 'Searching' } }));
			updateRunningToolSpecificData(invocation, createToolCallState({ _meta: { progressMessage: 42 } }));
			updateRunningToolSpecificData(invocation, createToolCallState());
			const untouched = toolCallStateToInvocation(createToolCallState({ _meta: { progressMessage: 42 } }));
			assert.deepStrictEqual({ kept: executingProgressMessage(invocation), untouched: executingProgressMessage(untouched) }, { kept: 'Searching', untouched: undefined });
		});
	});

	suite('usageInfoToQuotas', () => {

		test('returns undefined when no quota snapshots present', () => {
			assert.strictEqual(usageInfoToQuotas(undefined), undefined);
			assert.strictEqual(usageInfoToQuotas({ inputTokens: 10 }), undefined);
			assert.strictEqual(usageInfoToQuotas({ _meta: { cost: 1 } }), undefined);
		});

		test('maps premium and chat snapshots, deriving additional usage and reset date', () => {
			const result = usageInfoToQuotas({
				_meta: {
					quotaSnapshots: {
						premium_interactions: {
							isUnlimitedEntitlement: false,
							entitlementRequests: 300,
							usedRequests: 75,
							remainingPercentage: 75,
							overage: 1.5,
							overageAllowedWithExhaustedQuota: true,
							resetDate: '2026-07-01T00:00:00.000Z',
						},
						chat: {
							isUnlimitedEntitlement: true,
							entitlementRequests: -1,
							usedRequests: 10,
							remainingPercentage: 100,
						},
					},
				},
			});

			assert.deepStrictEqual(result, {
				premiumChat: {
					percentRemaining: 75,
					unlimited: false,
					usageBasedBilling: undefined,
					entitlement: 300,
					quotaRemaining: 225,
					// `resetAt` is epoch seconds, not milliseconds.
					resetAt: Date.parse('2026-07-01T00:00:00.000Z') / 1000,
				},
				chat: {
					percentRemaining: 100,
					unlimited: true,
					usageBasedBilling: undefined,
					entitlement: undefined,
					quotaRemaining: undefined,
					resetAt: undefined,
				},
				additionalUsageEnabled: true,
				additionalUsageCount: 1.5,
				resetDate: '2026-07-01T00:00:00.000Z',
			});
		});

		test('prefers the premium_models snapshot key over premium_interactions', () => {
			// Missing the alias left agent-host premium quota stale, so no banners. #332787
			const result = usageInfoToQuotas({
				_meta: {
					quotaSnapshots: {
						premium_models: {
							isUnlimitedEntitlement: false,
							entitlementRequests: 1200,
							usedRequests: 1056,
							remainingPercentage: 12,
							overage: 0,
							overageAllowedWithExhaustedQuota: false,
							tokenBasedBilling: true,
							overageEntitlement: 5000,
						},
						premium_interactions: {
							isUnlimitedEntitlement: false,
							entitlementRequests: 1200,
							usedRequests: 0,
							remainingPercentage: 100,
						},
					},
				},
			});

			assert.deepStrictEqual(result, {
				premiumChat: {
					percentRemaining: 12,
					unlimited: false,
					usageBasedBilling: true,
					entitlement: 1200,
					quotaRemaining: 144,
					resetAt: undefined,
				},
				additionalUsageEnabled: false,
				additionalUsageCount: 0,
				additionalUsageEntitlement: 5000,
				usageBasedBilling: true,
			});
		});

		test('maps the session and weekly rate limits', () => {
			const result = usageInfoToQuotas({
				_meta: {
					quotaSnapshots: {
						session: {
							isUnlimitedEntitlement: false,
							remainingPercentage: 20,
							resetDate: '2026-07-01T00:00:00.000Z',
						},
						weekly: {
							isUnlimitedEntitlement: false,
							remainingPercentage: 45,
						},
					},
				},
			});

			assert.deepStrictEqual(result, {
				sessionRateLimit: { percentRemaining: 20, unlimited: false, resetDate: '2026-07-01T00:00:00.000Z' },
				weeklyRateLimit: { percentRemaining: 45, unlimited: false, resetDate: undefined },
			});
		});

		test('skips categories with no allocated entitlement', () => {
			const result = usageInfoToQuotas({
				_meta: {
					quotaSnapshots: {
						premium_interactions: {
							isUnlimitedEntitlement: false,
							entitlementRequests: 0,
							usedRequests: 0,
							remainingPercentage: 0,
							overage: 0,
							overageAllowedWithExhaustedQuota: false,
						},
					},
				},
			});

			// The 0-entitlement premium snapshot is skipped, but additional-usage fields are still derived.
			assert.deepStrictEqual(result, {
				additionalUsageEnabled: false,
				additionalUsageCount: 0,
			});
		});

		test('skips a category whose remainingPercentage is missing', () => {
			const result = usageInfoToQuotas({
				_meta: {
					quotaSnapshots: {
						chat: {
							isUnlimitedEntitlement: false,
							entitlementRequests: 100,
							usedRequests: 10,
							// remainingPercentage intentionally absent — must not masquerade as exhausted (0%).
						},
					},
				},
			});

			assert.strictEqual(result, undefined);
		});

		test('produces a resetAt the entitlement service resolves back to the reported date', () => {
			// `getQuotaReset` treats `resetAt` as epoch seconds, so a snapshot mapped from an ISO
			// date must round-trip to that same instant rather than a far-future one.
			const result = usageInfoToQuotas({
				_meta: {
					quotaSnapshots: {
						premium_interactions: {
							isUnlimitedEntitlement: false,
							entitlementRequests: 300,
							usedRequests: 75,
							remainingPercentage: 75,
							resetDate: '2026-07-01T00:00:00.000Z',
						},
					},
				},
			});

			assert.deepStrictEqual(getQuotaReset(result?.premiumChat, { resetDate: result?.resetDate }), {
				date: new Date('2026-07-01T00:00:00.000Z'),
				hasTime: true,
			});
		});
	});

	suite('formatTurnResponseDetails', () => {

		const auto = { name: 'Auto' };

		test('does not present a model multiplier as measured credits', () => {
			assert.deepStrictEqual([
				formatTurnResponseDetails({ name: 'Model' }, undefined, { _meta: { cost: 2 } }),
				formatTurnResponseDetails({ name: 'Model', pricing: '2x' }, undefined, { _meta: { cost: 2 } }),
				formatTurnResponseDetails({ name: 'Model' }, undefined, { _meta: { cost: 2, copilotUsage: { totalNanoAiu: 0 } } }),
			], ['Model', 'Model · 2x', 'Model • 0 credits']);
		});

		test('appends the billed model id when one is supplied', () => {
			// A pick whose billed model is unregistered (e.g. "Auto" billed as "raptor-mini") shows "Auto (raptor-mini)".
			const result = {
				resolvedModel: formatTurnResponseDetails(auto, 'raptor-mini', undefined),
				withPricing: formatTurnResponseDetails({ ...auto, pricing: '0x' }, 'raptor-mini', undefined),
				withCredits: formatTurnResponseDetails(auto, 'raptor-mini', { _meta: { copilotUsage: { totalNanoAiu: 2_000_000_000 } } }),
				oneCredit: formatTurnResponseDetails(auto, 'raptor-mini', { _meta: { copilotUsage: { totalNanoAiu: 1_000_000_000 } } }),
				noBilledModel: formatTurnResponseDetails(auto, undefined, undefined),
			};

			assert.deepStrictEqual(result, {
				resolvedModel: 'Auto (raptor-mini)',
				withPricing: 'Auto (raptor-mini) · 0x',
				withCredits: 'Auto (raptor-mini) • 2 credits',
				oneCredit: 'Auto (raptor-mini) • 1 credit',
				noBilledModel: 'Auto',
			});
		});

		test('uses the registered model name as-is without a billed id, undefined when unknown', () => {
			const sonnet = { name: 'Claude Sonnet 4.5', pricing: '1x' };
			const result = {
				concrete: formatTurnResponseDetails(sonnet, undefined, undefined),
				concreteWithCredits: formatTurnResponseDetails(sonnet, undefined, { _meta: { copilotUsage: { totalNanoAiu: 2_000_000_000 } } }),
				unknown: formatTurnResponseDetails(undefined, 'raptor-mini', { _meta: { cost: 2 } }),
			};

			assert.deepStrictEqual(result, {
				concrete: 'Claude Sonnet 4.5 · 1x',
				concreteWithCredits: 'Claude Sonnet 4.5 • 2 credits',
				unknown: undefined,
			});
		});
	});

	suite('turnToResultMetadata', () => {
		test('records the model Auto routed to, not the last model call, and nothing for unrouted turns', () => {
			assert.deepStrictEqual({
				routed: turnToResultMetadata(createTurn({ usage: { model: 'gpt-5.4-mini', _meta: { autoModeResolved: { chosenModel: 'claude-sonnet-4.6' } } } })),
				notRouted: turnToResultMetadata(createTurn({ usage: { model: 'claude-opus-4.8' } })),
				noUsage: turnToResultMetadata(createTurn()),
				noTurn: turnToResultMetadata(undefined),
			}, {
				routed: { resolvedModel: 'claude-sonnet-4.6' },
				notRouted: undefined,
				noUsage: undefined,
				noTurn: undefined,
			});
		});
	});

	suite('usageInfoToChatUsage', () => {
		test('reports measured credits without model multipliers', () => {
			assert.deepStrictEqual([
				usageInfoToChatUsage({ _meta: { cost: 0 } })?.copilotCredits,
				usageInfoToChatUsage({ _meta: { cost: 2 } })?.copilotCredits,
				usageInfoToChatUsage({ _meta: { cost: 2, copilotUsage: { totalNanoAiu: 0 } } })?.copilotCredits,
				usageInfoToChatUsage({ _meta: { cost: 2, copilotUsage: { totalNanoAiu: 1_500_000_000 } } })?.copilotCredits,
				usageInfoToChatUsage({ _meta: { copilotUsage: { totalNanoAiu: 1_500_000_000 } } })?.copilotCredits,
			], [undefined, undefined, 0, 1.5, 1.5]);
		});

		test('carries whole-turn per-model token totals and resolves display names', () => {
			const turnTokenTotals = [{ model: 'claude-opus-4.8', inputTokens: 110, cachedTokens: 4, outputTokens: 220 }];

			assert.deepStrictEqual(usageInfoToChatUsage(
				{ inputTokens: 30, outputTokens: 40, _meta: { turnTokenTotals } },
				model => model === 'claude-opus-4.8' ? 'Claude Opus 4.8' : undefined,
			), {
				kind: 'usage',
				promptTokens: 30,
				completionTokens: 40,
				copilotCredits: undefined,
				sessionCopilotCredits: undefined,
				promptTokenDetails: undefined,
				modelTotals: [{ ...turnTokenTotals[0], model: 'Claude Opus 4.8' }],
			} satisfies IChatUsage);
		});

		test('reports no totals when the provider did not supply any', () => {
			assert.strictEqual(usageInfoToChatUsage({ inputTokens: 30, outputTokens: 40 })?.modelTotals, undefined);
		});

		test('keeps inclusive token totals visible without treating them as context counters', () => {
			const turnTokenTotals = [{ model: 'child-model', inputTokens: 100, cachedTokens: 0, outputTokens: 5 }];
			const usage = usageInfoToChatUsage({ _meta: { turnTokenTotals } });

			assert.deepStrictEqual({
				promptTokens: usage?.promptTokens,
				completionTokens: usage?.completionTokens,
				contextUsageKnown: usage?.contextUsageKnown,
				modelTotals: usage?.modelTotals,
			}, {
				promptTokens: 0,
				completionTokens: 0,
				contextUsageKnown: false,
				modelTotals: turnTokenTotals,
			});
		});

		test('keeps a child\'s own token totals out of context counters when it reports no inclusive totals', () => {
			const directTurnTokenTotals = [{ inputTokens: 12, cachedTokens: 5, outputTokens: 34 }];

			assert.deepStrictEqual(usageInfoToChatUsage({ _meta: { directTurnTokenTotals } }), {
				kind: 'usage',
				promptTokens: 0,
				completionTokens: 0,
				copilotCredits: undefined,
				sessionCopilotCredits: undefined,
				promptTokenDetails: undefined,
				modelTotals: directTurnTokenTotals,
				modelTotalsDirectOnly: true,
				contextUsageKnown: false,
			} satisfies IChatUsage);
		});

		test('keeps multi-model child totals out of context counters', () => {
			const usage = usageInfoToChatUsage({
				_meta: {
					directTurnTokenTotals: [
						{ model: 'claude-opus-4.8', inputTokens: 10, cachedTokens: 2, outputTokens: 20 },
						{ inputTokens: 1, cachedTokens: 0, outputTokens: 2 },
					],
				},
			});

			assert.deepStrictEqual({ promptTokens: usage?.promptTokens, completionTokens: usage?.completionTokens, modelCount: usage?.modelTotals?.length }, { promptTokens: 0, completionTokens: 0, modelCount: 2 });
		});

		test('prefers inclusive totals and reported counters over the turn\'s own token totals', () => {
			const turnTokenTotals = [{ model: 'claude-opus-4.8', inputTokens: 110, cachedTokens: 4, outputTokens: 220 }];
			const directTurnTokenTotals = [{ model: 'claude-opus-4.8', inputTokens: 10, cachedTokens: 1, outputTokens: 20 }];

			const usage = usageInfoToChatUsage({ inputTokens: 30, outputTokens: 40, _meta: { turnTokenTotals, directTurnTokenTotals } });

			assert.deepStrictEqual({ promptTokens: usage?.promptTokens, completionTokens: usage?.completionTokens, modelTotals: usage?.modelTotals, modelTotalsDirectOnly: usage?.modelTotalsDirectOnly }, { promptTokens: 30, completionTokens: 40, modelTotals: turnTokenTotals, modelTotalsDirectOnly: undefined });
		});

		test('renders compacted context attribution identically to the full provider breakdown', () => {
			const attribution = {
				totalTokens: 20_000,
				modelId: 'claude-opus-4.8',
				modelSource: 'selected',
				promptTokenLimit: 128_000,
				limit: 128_000,
				bufferTokens: 4_000,
				compactionThreshold: 100_000,
				categories: { systemPrompt: 2_000, customInstructions: 500, systemTools: 6_000, mcpTools: 1_500, messages: 8_000, freeSpace: 100_000, buffer: 4_000 },
				entries: [
					{ kind: 'system', id: 'system:prompt', label: 'System prompt', tokens: 2_000 },
					{ kind: 'system', id: 'system:instructions', label: 'Custom instructions', tokens: 500, attributes: { source: 'AGENTS.md' } },
					{ kind: 'system', id: 'system:tools', label: 'Tool definitions', tokens: 6_000 },
					{ kind: 'system', id: 'system:tiny', label: 'Tiny', tokens: 10 },
					...Array.from({ length: 60 }, (_, i) => ({ kind: 'toolDefinition', id: `toolDefinition:tool${i}`, label: `tool${i}`, tokens: 100, parentId: 'system:tools', attributes: { evictable: 'false' } })),
					{ kind: 'plugin', id: 'plugin:acme', label: 'acme', tokens: 300 },
					{ kind: 'skill', id: 'skill:tmux', label: 'skill: tmux', tokens: 200, parentId: 'plugin:acme' },
					{ kind: 'mcpServer', id: 'mcpServer:github', label: 'github', tokens: 1_500, parentId: 'plugin:acme' },
					...Array.from({ length: 20 }, (_, i) => ({ kind: 'tool', id: `tool:call${i}`, label: `call${i}`, tokens: 150, attributes: { messageCount: '1', role: 'tool' } })),
					{ kind: 'futureKind', id: 'futureKind:x', label: 'x', tokens: 400 },
				],
				compactions: { count: 2 },
			};
			const toChatUsage = (contextAttribution: unknown) => usageInfoToChatUsage({ inputTokens: 20_000, outputTokens: 10, _meta: { contextAttribution } });

			const full = toChatUsage(attribution);
			assert.ok(full?.promptTokenDetails?.length);
			assert.deepStrictEqual(toChatUsage(compactContextAttribution(attribution)), full);
		});
	});
});

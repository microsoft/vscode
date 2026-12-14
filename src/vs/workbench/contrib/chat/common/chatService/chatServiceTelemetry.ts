/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { AgentSession } from '../../../../../platform/agentHost/common/agent.js';
import { IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { isLocation } from '../../../../../editor/common/languages.js';
import { escapeModelIdForTelemetry, ITelemetryService, normalizeModelRouterTelemetryId } from '../../../../../platform/telemetry/common/telemetry.js';
import { IChatAgentData } from '../participants/chatAgents.js';
import { ChatRequestModel, IChatRequestVariableData } from '../model/chatModel.js';
import { ChatRequestAgentSubcommandPart, ChatRequestSlashCommandPart } from '../requestParser/chatParserTypes.js';
import { ChatAgentVoteDirection, ChatCopyKind, IChatSendRequestOptions, IChatUserActionEvent } from './chatService.js';
import { isImageVariableEntry } from '../attachments/chatVariableEntries.js';
import { ChatAgentLocation, ChatModeKind, ChatPermissionLevel } from '../constants.js';
import { COPILOT_VENDOR_ID, ILanguageModelsService } from '../languageModels.js';
import { chatSessionResourceToId, getChatSessionType, isUntitledChatSession } from '../model/chatUri.js';
import { getAgentHostProviderForTelemetry, IChatSessionsService, isAgentHostSessionResource } from '../chatSessionsService.js';
import { getAgentHostHarnessForTelemetry, getAgentHostSessionTypeForTelemetry, isAcpAgentHostSessionType, isCopilotAgentHostProvider, isRemoteAgentHostSessionType } from '../../../../../platform/agentHost/common/agentHostSessionType.js';
import { ACP_TELEMETRY_PROVIDER } from '../../../../../platform/agentHost/common/agentHostTelemetryProvider.js';
import { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { isByokModel } from '../chatSelectedModel.js';

type ChatSessionModeEvent = {
	isAgentHostSession: boolean;
};

type ChatSessionModeClassification = {
	isAgentHostSession: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the action was performed in an Agent Host-backed chat session.' };
};

type ChatVoteEvent = ChatSessionModeEvent & {
	direction: 'up' | 'down';
	agentId: string;
	command: string | undefined;
};

type ChatVoteClassification = ChatSessionModeClassification & {
	direction: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the user voted up or down.' };
	agentId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The ID of the chat agent that this vote is for.' };
	command: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The name of the slash command that this vote is for.' };
	owner: 'roblourens';
	comment: 'Provides insight into the performance of Chat agents.';
};

type ChatCopyEvent = ChatSessionModeEvent & {
	copyKind: 'action' | 'toolbar';
	agentId: string;
	command: string | undefined;
};

type ChatCopyClassification = ChatSessionModeClassification & {
	copyKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'How the copy was initiated.' };
	agentId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The ID of the chat agent that the copy acted on.' };
	command: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The name of the slash command the copy acted on.' };
	owner: 'roblourens';
	comment: 'Provides insight into the usage of Chat features.';
};

type ChatInsertEvent = ChatSessionModeEvent & {
	newFile: boolean;
	agentId: string;
	command: string | undefined;
};

type ChatInsertClassification = ChatSessionModeClassification & {
	newFile: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the code was inserted into a new untitled file.' };
	agentId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The ID of the chat agent that this insertion is for.' };
	command: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The name of the slash command that this insertion is for.' };
	owner: 'roblourens';
	comment: 'Provides insight into the usage of Chat features.';
};

type ChatApplyEvent = ChatSessionModeEvent & {
	newFile: boolean;
	agentId: string;
	command: string | undefined;
	codeMapper: string | undefined;
	editsProposed: boolean;
};

type ChatApplyClassification = ChatSessionModeClassification & {
	newFile: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the code was inserted into a new untitled file.' };
	agentId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The ID of the chat agent that this insertion is for.' };
	command: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The name of the slash command that this insertion is for.' };
	codeMapper: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The code mapper that wa used to compute the edit.' };
	editsProposed: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether there was a change proposed to the user.' };
	owner: 'aeschli';
	comment: 'Provides insight into the usage of Chat features.';
};

type ChatFollowupEvent = ChatSessionModeEvent & {
	agentId: string;
	command: string | undefined;
};

type ChatFollowupClassification = ChatSessionModeClassification & {
	agentId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The ID of the related chat agent.' };
	command: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The name of the related slash command.' };
	owner: 'roblourens';
	comment: 'Provides insight into the usage of Chat features.';
};

type ChatTerminalEvent = ChatSessionModeEvent & {
	languageId: string;
	agentId: string;
	command: string | undefined;
};

type ChatTerminalClassification = ChatSessionModeClassification & {
	languageId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The language of the code that was run in the terminal.' };
	agentId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The ID of the related chat agent.' };
	command: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The name of the related slash command.' };
	owner: 'roblourens';
	comment: 'Provides insight into the usage of Chat features.';
};

type ChatFollowupsRetrievedEvent = ChatSessionModeEvent & {
	agentId: string;
	command: string | undefined;
	numFollowups: number;
};

type ChatFollowupsRetrievedClassification = ChatSessionModeClassification & {
	agentId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The ID of the related chat agent.' };
	command: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The name of the related slash command.' };
	numFollowups: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The number of followup prompts returned by the agent.' };
	owner: 'roblourens';
	comment: 'Provides insight into the usage of Chat features.';
};

type ChatEditSessionEvent = ChatSessionModeEvent & {
	agentId: string;
	outcome: 'accepted' | 'rejected' | 'userModified';
	hasRemainingEdits: boolean;
	requestId: string;
	modelId: string;
	modeId: string;
};

type ChatEditSessionClassification = ChatSessionModeClassification & {
	agentId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The ID of the related chat agent.' };
	outcome: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The outcome of the edited file action.' };
	hasRemainingEdits: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether there are remaining edits in the file after this action.' };
	requestId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The ID of the chat request that produced the edit.' };
	modelId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The AI model used to generate the edit.' };
	modeId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The chat mode used for the request (e.g. ask, edit, agent).' };
	owner: 'roblourens';
	comment: 'Provides insight into the usage of Chat features.';
};

type ChatEditHunkEvent = ChatSessionModeEvent & {
	agentId: string;
	outcome: 'accepted' | 'rejected';
	lineCount: number;
	hasRemainingEdits: boolean;
	requestId: string;
	modelId: string;
	modeId: string;
};

type ChatEditHunkClassification = ChatSessionModeClassification & {
	agentId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The ID of the related chat agent.' };
	outcome: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The outcome of the edit hunk action.' };
	lineCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The number of lines in the relevant change.' };
	hasRemainingEdits: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether there are remaining edits in the file after this action.' };
	requestId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The ID of the chat request that produced the edit.' };
	modelId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The AI model used to generate the edit.' };
	modeId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The chat mode used for the request (e.g. ask, edit, agent).' };
	owner: 'roblourens';
	comment: 'Provides insight into the usage of Chat features.';
};

export type ChatProviderInvokedEvent = ChatSessionModeEvent & {
	provider: string | undefined;
	requestIndex: number;
	timeToFirstProgress: number | undefined;
	totalTime: number | undefined;
	result: 'success' | 'error' | 'errorWithOutput' | 'cancelled' | 'filtered';
	requestType: 'string' | 'followup' | 'slashCommand';
	chatSessionId: string;
	requestId: string;
	agent: string;
	agentExtensionId: string | undefined;
	slashCommand: string | undefined;
	location: ChatAgentLocation;
	citations: number;
	numCodeBlocks: number;
	isParticipantDetected: boolean;
	enableCommandDetection: boolean;
	attachmentKinds: string[];
	model: string | undefined;
	requestStartCopilotSku: string | undefined;
	selectedModelSource: 'copilot' | 'byok' | 'other' | 'unknown';
	permissionLevel: ChatPermissionLevel | undefined;
	chatMode: string | undefined;
	sessionType: string | undefined;
	harness: string | undefined;
	sessionTypeSelectionReason: string | undefined;
	isVirtualWorkspace: boolean;
	settingDefaultToCopilotHarness: boolean;
	settingPreferCopilotHarness: boolean;
	settingLocalAgentEnabled: boolean;
	settingCopilotHarnessIntroductionMode: string;
};

export type ChatProviderInvokedClassification = ChatSessionModeClassification & {
	provider: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Identifies the agent implementation handling the associated chat session, such as copilotcli, claude, or codex.' };
	requestIndex: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The zero-based index of the request within the chat session.' };
	timeToFirstProgress: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'The time in milliseconds from invoking the provider to getting the first data.' };
	totalTime: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'The total time it took to run the provider\'s `provideResponseWithProgress`.' };
	result: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether invoking the ChatProvider resulted in an error.' };
	requestType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The type of request that the user made.' };
	chatSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'A random ID for the session.' };
	requestId: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'The identifier of the chat request, used to correlate workbench and agent host telemetry.' };
	agent: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The type of agent used.' };
	agentExtensionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The extension that contributed the agent.' };
	slashCommand?: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The type of slashCommand used.' };
	location: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The location at which chat request was made.' };
	citations: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The number of public code citations that were returned with the response.' };
	numCodeBlocks: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The number of code blocks in the response.' };
	isParticipantDetected: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the participant was automatically detected.' };
	enableCommandDetection: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether participation detection was disabled for this invocation.' };
	attachmentKinds: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The types of variables/attachments that the user included with their query.' };
	model: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The model used to generate the response.' };
	requestStartCopilotSku: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'The workbench Copilot entitlement SKU when the request started, if known. Not the credential used by a remote host.' };
	selectedModelSource: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Source of the selected model at request start: copilot catalog, explicitly marked byok, other catalog, or unknown. Not the actual routed model or billing provider.' };
	permissionLevel: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The tool auto-approval permission level selected in the permission picker (default, assisted, autoApprove, or autopilot). Undefined when the picker is not applicable (e.g. ask mode or API-driven requests).' };
	chatMode: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The chat mode used for the request. Built-in modes (ask, agent, edit), extension-contributed names (e.g. Plan), or a hashed identifier for user-created custom agents.' };
	sessionType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type scheme (e.g. vscodeLocalChatSession for local, or remote session scheme).' };
	harness: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'For remote agent host sessions, the underlying harness/provider (e.g. copilotcli, claude, codex) so remote activity can be split by harness. Undefined for non-remote sessions.' };
	sessionTypeSelectionReason: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Why the session type was selected when the session was created. Undefined for restored or reused sessions.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the chat request was made in a virtual workspace.' };
	settingDefaultToCopilotHarness: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The effective value of the chat.defaultToCopilotHarness setting when the request started.' };
	settingPreferCopilotHarness: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The effective value of the chat.editor.preferCopilotHarness setting when the request started.' };
	settingLocalAgentEnabled: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The effective value of the chat.editor.localAgent.enabled setting when the request started.' };
	settingCopilotHarnessIntroductionMode: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The effective Copilot harness introduction experiment mode when the request started.' };
	owner: 'roblourens';
	comment: 'Provides insight into the performance of Chat agents.';
};

export class ChatServiceTelemetry {
	constructor(
		@ITelemetryService private readonly telemetryService: ITelemetryService,
	) { }

	notifyUserAction(action: IChatUserActionEvent): void {
		const isAgentHostSession = getIsAgentHostSessionForTelemetry(action.sessionResource);
		if (action.action.kind === 'vote') {
			this.telemetryService.publicLog2<ChatVoteEvent, ChatVoteClassification>('interactiveSessionVote', {
				isAgentHostSession,
				direction: action.action.direction === ChatAgentVoteDirection.Up ? 'up' : 'down',
				agentId: action.agentId ?? '',
				command: action.command,
			});
		} else if (action.action.kind === 'copy') {
			this.telemetryService.publicLog2<ChatCopyEvent, ChatCopyClassification>('interactiveSessionCopy', {
				isAgentHostSession,
				copyKind: action.action.copyKind === ChatCopyKind.Action ? 'action' : 'toolbar',
				agentId: action.agentId ?? '',
				command: action.command,
			});
		} else if (action.action.kind === 'insert') {
			this.telemetryService.publicLog2<ChatInsertEvent, ChatInsertClassification>('interactiveSessionInsert', {
				isAgentHostSession,
				newFile: !!action.action.newFile,
				agentId: action.agentId ?? '',
				command: action.command,
			});
		} else if (action.action.kind === 'apply') {
			this.telemetryService.publicLog2<ChatApplyEvent, ChatApplyClassification>('interactiveSessionApply', {
				isAgentHostSession,
				newFile: !!action.action.newFile,
				codeMapper: action.action.codeMapper,
				agentId: action.agentId ?? '',
				command: action.command,
				editsProposed: !!action.action.editsProposed,
			});
		} else if (action.action.kind === 'runInTerminal') {
			this.telemetryService.publicLog2<ChatTerminalEvent, ChatTerminalClassification>('interactiveSessionRunInTerminal', {
				isAgentHostSession,
				languageId: action.action.languageId ?? '',
				agentId: action.agentId ?? '',
				command: action.command,
			});
		} else if (action.action.kind === 'followUp') {
			this.telemetryService.publicLog2<ChatFollowupEvent, ChatFollowupClassification>('chatFollowupClicked', {
				isAgentHostSession,
				agentId: action.agentId ?? '',
				command: action.command,
			});
		} else if (action.action.kind === 'chatEditingSessionAction') {
			this.telemetryService.publicLog2<ChatEditSessionEvent, ChatEditSessionClassification>('chatEditSession', {
				isAgentHostSession,
				agentId: action.agentId ?? '',
				outcome: action.action.outcome,
				hasRemainingEdits: action.action.hasRemainingEdits,
				requestId: action.requestId,
				modelId: escapeModelIdForTelemetry(action.modelId) ?? '',
				modeId: action.modeId ?? '',
			});
		} else if (action.action.kind === 'chatEditingHunkAction') {
			this.telemetryService.publicLog2<ChatEditHunkEvent, ChatEditHunkClassification>('chatEditHunk', {
				isAgentHostSession,
				agentId: action.agentId ?? '',
				outcome: action.action.outcome,
				lineCount: action.action.lineCount,
				hasRemainingEdits: action.action.hasRemainingEdits,
				requestId: action.requestId,
				modelId: escapeModelIdForTelemetry(action.modelId) ?? '',
				modeId: action.modeId ?? '',
			});
		}
	}

	retrievedFollowups(sessionResource: URI, agentId: string, command: string | undefined, numFollowups: number): void {
		this.telemetryService.publicLog2<ChatFollowupsRetrievedEvent, ChatFollowupsRetrievedClassification>('chatFollowupsRetrieved', {
			isAgentHostSession: getIsAgentHostSessionForTelemetry(sessionResource),
			agentId,
			command,
			numFollowups,
		});
	}
}

function getCodeBlocks(text: string): string[] {
	const lines = text.split('\n');
	const codeBlockLanguages: string[] = [];

	let codeBlockState: undefined | { readonly delimiter: string; readonly languageId: string };
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];

		if (codeBlockState) {
			if (new RegExp(`^\\s*${codeBlockState.delimiter}\\s*$`).test(line)) {
				codeBlockLanguages.push(codeBlockState.languageId);
				codeBlockState = undefined;
			}
		} else {
			const match = line.match(/^(\s*)(`{3,}|~{3,})(\w*)/);
			if (match) {
				codeBlockState = { delimiter: match[2], languageId: match[3] };
			}
		}
	}
	return codeBlockLanguages;
}

export class ChatRequestTelemetry {
	private isComplete = false;
	private readonly requestStartCopilotSku: string | undefined;
	private readonly selectedModelSource: ChatProviderInvokedEvent['selectedModelSource'];
	/** The agent behind the selected model, which a peer chat takes from its own agent and not from the session. */
	private readonly modelProvider: string | undefined;

	constructor(private readonly opts: {
		agent: IChatAgentData;
		agentSlashCommandPart: ChatRequestAgentSubcommandPart | undefined;
		commandPart: ChatRequestSlashCommandPart | undefined;
		requestIndex: number;
		sessionTypeSelectionReason: string | undefined;
		sessionResource: URI;
		location: ChatAgentLocation;
		options: IChatSendRequestOptions | undefined;
		enableCommandDetection: boolean;
		isVirtualWorkspace: boolean;
		settingDefaultToCopilotHarness: boolean;
		settingPreferCopilotHarness: boolean;
		settingLocalAgentEnabled: boolean;
		settingCopilotHarnessIntroductionMode: string;
	},
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@ILanguageModelsService private readonly languageModelsService: ILanguageModelsService,
		@IChatSessionsService private readonly chatSessionsService: IChatSessionsService,
		@IChatEntitlementService chatEntitlementService: IChatEntitlementService,
	) {
		this.requestStartCopilotSku = chatEntitlementService.sku;
		const selectedModel = opts.options?.userSelectedModelId;
		const metadata = selectedModel ? languageModelsService.lookupLanguageModel(selectedModel) : undefined;
		this.modelProvider = metadata?.targetChatSessionType
			? getAgentHostProviderForTelemetry(metadata.targetChatSessionType, chatSessionsService)
			: undefined;
		const modelProvider = this.modelProvider;
		this.selectedModelSource = !metadata ? 'unknown'
			: isByokModel(metadata) ? 'byok'
				: metadata.vendor === COPILOT_VENDOR_ID || isCopilotAgentHostProvider(modelProvider) ? 'copilot'
					: metadata.targetChatSessionType && (!modelProvider || modelProvider === 'unknown') ? 'unknown'
						: 'other';
	}

	complete({ timeToFirstProgress, totalTime, result, requestType, request, detectedAgent }: {
		timeToFirstProgress: number | undefined;
		totalTime: number | undefined;
		result: ChatProviderInvokedEvent['result'];
		requestType: ChatProviderInvokedEvent['requestType'];
		// Should rearrange so these 2 can be in the constructor
		request: ChatRequestModel;
		detectedAgent: IChatAgentData | undefined;
	}) {
		if (this.isComplete) {
			return;
		}

		this.isComplete = true;
		const agentId = detectedAgent?.id ?? this.opts.agent.id;
		const provider = getAgentHostProviderForTelemetry(getChatSessionType(this.opts.sessionResource), this.chatSessionsService);
		this.telemetryService.publicLog2<ChatProviderInvokedEvent, ChatProviderInvokedClassification>('interactiveSessionProviderInvoked', {
			provider,
			requestIndex: this.opts.requestIndex,
			sessionTypeSelectionReason: this.opts.sessionTypeSelectionReason,
			timeToFirstProgress,
			totalTime,
			result,
			requestType,
			requestId: request.id,
			agent: isRemoteAgentHostSessionType(agentId) ? 'remote-agent-host' : getAgentHostSessionTypeForTelemetry(agentId),
			agentExtensionId: detectedAgent?.extensionId.value ?? this.opts.agent.extensionId.value,
			slashCommand: this.opts.agentSlashCommandPart ? this.opts.agentSlashCommandPart.command.name : this.opts.commandPart?.slashCommand.command,
			chatSessionId: getChatSessionIdForTelemetry(this.opts.sessionResource),
			enableCommandDetection: this.opts.enableCommandDetection,
			isParticipantDetected: !!detectedAgent,
			location: this.opts.location,
			citations: request.response?.codeCitations.length ?? 0,
			numCodeBlocks: getCodeBlocks(request.response?.response.toString() ?? '').length,
			attachmentKinds: this.attachmentKindsForTelemetry(request.variableData),
			// A configured peer supplies its own model ids, which can name a private deployment.
			model: provider === ACP_TELEMETRY_PROVIDER || this.modelProvider === ACP_TELEMETRY_PROVIDER ? undefined : this.resolveModelId(this.opts.options?.userSelectedModelId),
			requestStartCopilotSku: this.requestStartCopilotSku,
			selectedModelSource: this.selectedModelSource,
			permissionLevel: this.opts.options?.modeInfo?.kind === ChatModeKind.Ask ? undefined : this.opts.options?.modeInfo?.permissionLevel,
			chatMode: this.opts.options?.modeInfo?.telemetryModeName ?? this.opts.options?.modeInfo?.telemetryModeId,
			sessionType: getChatSessionTypeForTelemetry(this.opts.sessionResource),
			harness: isRemoteAgentHostSessionType(getChatSessionType(this.opts.sessionResource)) ? provider : undefined,
			isAgentHostSession: getIsAgentHostSessionForTelemetry(this.opts.sessionResource),
			isVirtualWorkspace: this.opts.isVirtualWorkspace,
			settingDefaultToCopilotHarness: this.opts.settingDefaultToCopilotHarness,
			settingPreferCopilotHarness: this.opts.settingPreferCopilotHarness,
			settingLocalAgentEnabled: this.opts.settingLocalAgentEnabled,
			settingCopilotHarnessIntroductionMode: this.opts.settingCopilotHarnessIntroductionMode,
		});
	}

	private attachmentKindsForTelemetry(variableData: IChatRequestVariableData): string[] {
		// this shows why attachments still have to be cleaned up somewhat
		return variableData.variables.map(v => {
			if (v.kind === 'implicit') {
				return 'implicit';
			} else if (v.range) {
				// 'range' is range within the prompt text
				if (v.kind === 'tool') {
					return 'toolInPrompt';
				} else if (v.kind === 'toolset') {
					return 'toolsetInPrompt';
				} else {
					return 'fileInPrompt';
				}
			} else if (v.kind === 'command') {
				return 'command';
			} else if (v.kind === 'symbol') {
				return 'symbol';
			} else if (isImageVariableEntry(v)) {
				return 'image';
			} else if (v.kind === 'directory') {
				return 'directory';
			} else if (v.kind === 'tool') {
				return 'tool';
			} else if (v.kind === 'toolset') {
				return 'toolset';
			} else {
				if (URI.isUri(v.value)) {
					return 'file';
				} else if (isLocation(v.value)) {
					return 'location';
				} else {
					return 'otherAttachment';
				}
			}
		});
	}

	private resolveModelId(userSelectedModelId: string | undefined): string | undefined {
		if (isAcpAgentHostSessionType(getChatSessionType(this.opts.sessionResource))) {
			// A configured peer supplies its own model ids, which can name a private deployment.
			return undefined;
		}
		return normalizeModelRouterTelemetryId(userSelectedModelId && this.languageModelsService.lookupLanguageModel(userSelectedModelId)?.id);
	}
}

interface IChatSessionTelemetryContext {
	readonly chatSessionId: string;
	readonly sessionType: string;
	readonly harness: string | undefined;
}

/** Preserves workbench chat IDs while resolving the owning Agent Host session, without its connection authority. */
export function getChatSessionTelemetryIds(sessionResource: URI, connectionsService: Pick<IAgentHostConnectionsService, 'resolveSessionResourceIdentity'>): { chatSessionId: string; agentSessionId?: string } {
	const chatSessionId = getChatSessionIdForTelemetry(sessionResource);
	if (!isAgentHostSessionResource(sessionResource)) {
		return { chatSessionId };
	}
	const identity = connectionsService.resolveSessionResourceIdentity(sessionResource);
	if (!identity) {
		return { chatSessionId };
	}
	// Advertised backend resources are opaque; only a legacy fallback can be a provisional draft.
	const isProvisionalFallback = !identity.backendSessionIsAdvertised
		&& (isUntitledChatSession(sessionResource) || isUntitledChatSession(identity.backendSession));
	if (isProvisionalFallback) {
		return { chatSessionId };
	}
	return {
		chatSessionId,
		agentSessionId: AgentSession.id(identity.backendSession),
	};
}

/** Returns telemetry-safe session context, excluding remote Agent Host connection authorities. */
export function getChatSessionTelemetryContext(sessionResource: URI): IChatSessionTelemetryContext {
	return {
		chatSessionId: getChatSessionIdForTelemetry(sessionResource),
		sessionType: getChatSessionTypeForTelemetry(sessionResource),
		harness: getHarnessForTelemetry(sessionResource),
	};
}

function getChatSessionIdForTelemetry(sessionResource: URI): string {
	const sessionType = getChatSessionType(sessionResource);
	if (isRemoteAgentHostSessionType(sessionType)) {
		return sessionResource.path.slice(1) + (sessionResource.fragment ? `#${sessionResource.fragment}` : '');
	}
	// The scheme of a configured ACP agent's session embeds the agent id the user typed.
	return chatSessionResourceToId(isAcpAgentHostSessionType(sessionType) ? sessionResource.with({ scheme: getAgentHostSessionTypeForTelemetry(sessionType) }) : sessionResource);
}

function getChatSessionTypeForTelemetry(sessionResource: URI): string {
	const sessionType = getChatSessionType(sessionResource);
	// Collapse the high-cardinality, host-specific authority into a single
	// value (the authority is PII); the harness is reported separately.
	return isRemoteAgentHostSessionType(sessionType) ? 'remote-agent-host' : getAgentHostSessionTypeForTelemetry(sessionType);
}

function getIsAgentHostSessionForTelemetry(sessionResource: URI): boolean {
	return isAgentHostSessionResource(sessionResource);
}

/**
 * For remote agent host sessions, the underlying harness/provider so remote
 * activity can be split by harness (the collapsed sessionType cannot). See
 * telemetry gap #2 in #8209. Undefined for non-remote sessions.
 */
function getHarnessForTelemetry(sessionResource: URI): string | undefined {
	const sessionType = getChatSessionType(sessionResource);
	return isRemoteAgentHostSessionType(sessionType) ? getAgentHostHarnessForTelemetry(sessionType) : undefined;
}

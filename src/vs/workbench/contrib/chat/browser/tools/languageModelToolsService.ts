/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { renderAsPlaintext } from '../../../../../base/browser/markdownRenderer.js';
import { assertNever } from '../../../../../base/common/assert.js';
import { RunOnceScheduler, timeout } from '../../../../../base/common/async.js';
import { encodeBase64, encodeHex, VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { arrayEqualsC } from '../../../../../base/common/equals.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { CancellationError, isCancellationError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { createMarkdownCommandLink, MarkdownString } from '../../../../../base/common/htmlContent.js';
import { Iterable } from '../../../../../base/common/iterator.js';
import { combinedDisposable, Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { getMediaMime } from '../../../../../base/common/mime.js';
import { derived, derivedOpts, IObservable, IReader, observableFromEvent, observableFromEventOpts, ObservableSet, observableSignal, transaction } from '../../../../../base/common/observable.js';
import { isEqual } from '../../../../../base/common/resources.js';
import Severity from '../../../../../base/common/severity.js';
import { StopWatch } from '../../../../../base/common/stopwatch.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../nls.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { AccessibilitySignal, IAccessibilitySignalService } from '../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKey, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import type { LanguageModelToolApprovalClassification, LanguageModelToolInvokedClassification, LanguageModelToolInvokedEvent, LanguageModelToolTelemetryData } from '../../../../../platform/telemetry/common/languageModelToolTelemetry.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import * as JSONContributionRegistry from '../../../../../platform/jsonschemas/common/jsonContributionRegistry.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { mcpAccessConfig, McpAccessValue } from '../../../../../platform/mcp/common/mcpManagement.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { ChatRequestToolReferenceEntry, toToolSetVariableEntry, toToolVariableEntry } from '../../common/attachments/chatVariableEntries.js';
import { IVariableReference } from '../../common/chatModes.js';
import { ConfirmedReason, IChatService, IChatToolInvocation, ToolConfirmKind, ToolDeniedReason } from '../../common/chatService/chatService.js';
import { ChatConfiguration, isAutoApproveLevel, isAutopilotLevel } from '../../common/constants.js';
import { localChatSessionType } from '../../common/chatSessionsService.js';
import { ILanguageModelChatMetadata } from '../../common/languageModels.js';
import { IChatModel, IChatRequestModel } from '../../common/model/chatModel.js';
import { ChatToolInvocation } from '../../common/model/chatProgressTypes/chatToolInvocation.js';
import { chatSessionResourceToId, getChatSessionType } from '../../common/model/chatUri.js';
import { HookType } from '../../common/promptSyntax/hookTypes.js';
import { CopilotChatSettingId, CopilotToolId } from '../../common/tools/copilotToolIds.js';
import { ILanguageModelToolsConfirmationService } from '../../common/tools/languageModelToolsConfirmationService.js';
import { TerminalToolId } from '../../common/tools/terminalToolIds.js';
import { CopilotConnectorToolId } from '../../common/tools/copilotConnectorToolIds.js';
import { CountTokensCallback, createToolSchemaUri, IBeginToolCallOptions, IExternalPreToolUseHookResult, IExternalReadTarget, ILanguageModelToolsService, IPreparedToolInvocation, isToolSet, IToolConfirmationMessages, IToolData, IToolImpl, IToolInvocation, IToolInvokedEvent, IToolResult, IToolResultInputOutputDetails, IToolSet, SpecedToolAliases, stringifyPromptTsxPart, ToolAndToolSetEnablementMap, ToolDataSource, ToolInvocationPresentation, toolMatchesModel, ToolSet, ToolSetForModel, VSCodeToolReference } from '../../common/tools/languageModelToolsService.js';
import { IToolResultCompressor } from '../../common/tools/toolResultCompressor.js';
import { getToolConfirmationAlert } from '../accessibility/chatAccessibilityProvider.js';
import { IChatWidgetService } from '../chat.js';
import { IChatToolRiskAssessmentService, ToolRiskLevel } from './chatToolRiskAssessmentService.js';

const jsonSchemaRegistry = Registry.as<JSONContributionRegistry.IJSONContributionRegistry>(JSONContributionRegistry.Extensions.JSONContribution);

interface IToolEntry {
	data: IToolData;
	impl?: IToolImpl;
}

interface ITrackedCall {
	store: IDisposable;
}

/** A tool call that is waiting for the user to confirm it. */
interface IPendingConfirmation {
	readonly invocation: ChatToolInvocation;
	readonly tool: IToolData;
	readonly dto: IToolInvocation;
	readonly confirmationMessages: IToolConfirmationMessages;
	/** Whether an approval saved in another session covers this call, which the user didn't choose here. */
	approvedInOtherSession?: boolean;
}

export const enum AutoApproveStorageKeys {
	GlobalAutoApproveOptIn = 'chat.tools.global.autoApprove.optIn'
}

const SkipAutoApproveConfirmationKey = 'vscode.chat.tools.global.autoApprove.testMode';

/**
 * Marks a {@link ToolConfirmKind.ConfirmationNotNeeded} decision that came from the session
 * auto-approving everything, rather than a per-tool setting or an explicit user action. Shared so
 * `shouldAutoConfirm`, the Autopilot risk gate, and approval telemetry use the same string.
 */
const autoApproveAllReason = 'auto-approve-all';

// This tool will always require user confirmation even in auto approval mode.
// Users cannot auto approve this tool via settings either, as this is a tool used before the agentic loop.
const toolIdsThatCannotBeAutoApproved = new Set([
	'vscode_get_confirmation_with_options',
	'vscode_get_modified_files_confirmation',
]);

// Always require confirmation, even when the session or the agent host auto-approves tool calls.
// A connector suggestion is a choice that only the user can make, so it is never approved on their behalf.
const toolIdsThatAlwaysRequireConfirmation: ReadonlySet<string> = new Set([
	TerminalToolId.CreateAndRunTask,
	CopilotConnectorToolId.Suggest,
]);

// Fetch uses two tools: the model-facing 'copilot_fetchWebPage' and the internal
// 'vscode_fetchWebPage_internal' it delegates to. Both auto-approve themselves, so the Autopilot
// risk gate classifies them to catch dangerous fetches (leaking secrets to an attacker URL,
// hitting internal hosts).
const fetchWebPageToolIds = new Set([
	'copilot_fetchWebPage',
	'vscode_fetchWebPage_internal',
]);

export const globalAutoApproveDescription = localize2(
	{
		key: 'autoApprove3.markdown',
		comment: [
			'{Locked=\'](https://github.com/features/codespaces)\'}',
			'{Locked=\'](https://marketplace.visualstudio.com/items?itemName=ms-vscode-remote.remote-containers)\'}',
			'{Locked=\'](https://code.visualstudio.com/docs/agents/run/security)\'}',
			'{Locked=\'**\'}',
			'{Locked=\'[`chat.autoReply`](command:workbench.action.openSettings?%5B%22chat.autoReply%22%5D)\'}',
		]
	},
	'Global auto approve also known as "YOLO mode" disables manual approval completely for _all tools in all workspaces_, allowing the agent to act fully autonomously. This is extremely dangerous and is *never* recommended, even containerized environments like [Codespaces](https://github.com/features/codespaces) and [Dev Containers](https://marketplace.visualstudio.com/items?itemName=ms-vscode-remote.remote-containers) have user keys forwarded into the container that could be compromised.\n\n**This feature disables [critical security protections](https://code.visualstudio.com/docs/agents/run/security) and makes it much easier for an attacker to compromise the machine.**\n\nNote: This setting only controls tool approval and does not prevent the agent from asking questions. To automatically answer agent questions, use the [`chat.autoReply`](command:workbench.action.openSettings?%5B%22chat.autoReply%22%5D) setting.'
);

export class LanguageModelToolsService extends Disposable implements ILanguageModelToolsService {
	_serviceBrand: undefined;
	readonly vscodeToolSet: ToolSet;
	readonly executeToolSet: ToolSet;
	readonly readToolSet: ToolSet;
	readonly agentToolSet: ToolSet;

	private readonly _onDidChangeTools = this._register(new Emitter<void>());
	readonly onDidChangeTools = this._onDidChangeTools.event;
	private readonly _onDidPrepareToolCallBecomeUnresponsive = this._register(new Emitter<{ sessionResource: URI; toolData: IToolData }>());
	readonly onDidPrepareToolCallBecomeUnresponsive = this._onDidPrepareToolCallBecomeUnresponsive.event;
	private readonly _onDidInvokeTool = this._register(new Emitter<IToolInvokedEvent>());
	readonly onDidInvokeTool = this._onDidInvokeTool.event;

	/** Throttle tools updates because it sends all tools and runs on context key updates */
	private readonly _onDidChangeToolsScheduler = this._register(new RunOnceScheduler(() => this._onDidChangeTools.fire(), 750));
	private readonly _tools = new Map<string, IToolEntry>();
	private readonly _toolContextKeys = new Set<string>();
	private readonly _ctxToolsCount: IContextKey<number>;

	private readonly _callsByRequestId = new Map<string, ITrackedCall[]>();

	/** Tool calls that are waiting for the user to confirm them. */
	private readonly _pendingConfirmations = new Set<IPendingConfirmation>();

	/** Pending tool calls in the streaming phase, keyed by toolCallId */
	private readonly _pendingToolCalls = new Map<string, { readonly invocation: ChatToolInvocation; readonly toolSessionResource: URI | undefined; readonly sessionResource: URI | undefined }>();

	/** Deduplicates _checkGlobalAutoApprove calls within this window */
	private _pendingGlobalAutoApproveCheck: Promise<boolean> | undefined;

	private readonly _isAgentModeEnabled: IObservable<boolean>;
	private readonly _isMcpDisabledByPolicy: IObservable<boolean>;

	constructor(
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IExtensionService private readonly _extensionService: IExtensionService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@IChatService private readonly _chatService: IChatService,
		@IDialogService private readonly _dialogService: IDialogService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@ILogService private readonly _logService: ILogService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IAccessibilityService private readonly _accessibilityService: IAccessibilityService,
		@IAccessibilitySignalService private readonly _accessibilitySignalService: IAccessibilitySignalService,
		@IStorageService private readonly _storageService: IStorageService,
		@ILanguageModelToolsConfirmationService private readonly _confirmationService: ILanguageModelToolsConfirmationService,
		@ICommandService private readonly _commandService: ICommandService,
		@IChatWidgetService private readonly _chatWidgetService: IChatWidgetService,
		@IToolResultCompressor private readonly _toolResultCompressor: IToolResultCompressor,
		@IChatToolRiskAssessmentService private readonly _riskAssessmentService: IChatToolRiskAssessmentService,
	) {
		super();

		this._isAgentModeEnabled = observableConfigValue(ChatConfiguration.AgentEnabled, true, this._configurationService);
		this._isMcpDisabledByPolicy = observableFromEvent(this,
			Event.filter(this._configurationService.onDidChangeConfiguration, e => e.affectsConfiguration(mcpAccessConfig)),
			() => this._configurationService.inspect<string>(mcpAccessConfig).policyValue === McpAccessValue.None)
			.recomputeInitiallyAndOnChange(this._store);

		this._register(this._contextKeyService.onDidChangeContext(e => {
			if (e.affectsSome(this._toolContextKeys)) {
				// Not worth it to compute a delta here unless we have many tools changing often
				this._onDidChangeToolsScheduler.schedule();
			}
		}));

		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(ChatConfiguration.ExtensionToolsEnabled) || e.affectsConfiguration(ChatConfiguration.AgentEnabled) || e.affectsConfiguration(CopilotChatSettingId.Gpt55ReadFileToolEnabled) || e.affectsConfiguration(mcpAccessConfig)) {
				this._onDidChangeToolsScheduler.schedule();
			}
		}));

		// Clear out warning accepted state if the setting is disabled
		this._register(Event.runAndSubscribe(this._configurationService.onDidChangeConfiguration, e => {
			if (!e || e.affectsConfiguration(ChatConfiguration.GlobalAutoApprove)) {
				if (this._configurationService.getValue(ChatConfiguration.GlobalAutoApprove) !== true) {
					this._storageService.remove(AutoApproveStorageKeys.GlobalAutoApproveOptIn, StorageScope.APPLICATION);
				}
			}
		}));

		this._ctxToolsCount = ChatContextKeys.Tools.toolsCount.bindTo(_contextKeyService);

		// Create the internal VS Code tool set
		this.vscodeToolSet = this._register(this.createToolSet(
			ToolDataSource.Internal,
			'vscode',
			VSCodeToolReference.vscode,
			{
				icon: ThemeIcon.fromId(Codicon.vscode.id),
				description: localize('copilot.toolSet.vscode.description', 'Use VS Code features'),
				deprecated: true,
			}
		));

		// Create the internal Execute tool set
		this.executeToolSet = this._register(this.createToolSet(
			ToolDataSource.Internal,
			'execute',
			SpecedToolAliases.execute,
			{
				icon: ThemeIcon.fromId(Codicon.terminal.id),
				description: localize('copilot.toolSet.execute.description', 'Execute code and applications on your machine'),
				deprecated: true,
			}
		));

		// Create the internal Read tool set
		this.readToolSet = this._register(this.createToolSet(
			ToolDataSource.Internal,
			'read',
			SpecedToolAliases.read,
			{
				icon: ThemeIcon.fromId(Codicon.book.id),
				description: localize('copilot.toolSet.read.description', 'Read files in your workspace'),
				deprecated: true,
			}
		));

		// Create the internal Agent tool set
		this.agentToolSet = this._register(this.createToolSet(
			ToolDataSource.Internal,
			'agent',
			SpecedToolAliases.agent,
			{
				icon: ThemeIcon.fromId(Codicon.agent.id),
				description: localize('copilot.toolSet.agent.description', 'Delegate tasks to other agents'),
				deprecated: true,
			}
		));
	}

	private isToolEnabledForModel(toolData: IToolData, model: ILanguageModelChatMetadata | undefined): boolean {
		if (!toolMatchesModel(toolData, model)) {
			return false;
		}

		if (toolData.id === CopilotToolId.ReadFile && model?.family.startsWith('gpt-5.5') && this._configurationService.getValue<boolean>(CopilotChatSettingId.Gpt55ReadFileToolEnabled) === false) {
			return false;
		}

		return true;
	}

	private isAllowedByPolicy(toolOrToolSet: IToolData | IToolSet, reader?: IReader): boolean {
		return toolOrToolSet.source.type !== 'extension' || !this._isMcpDisabledByPolicy.read(reader);
	}

	/** Applies enterprise policy and restricts agentic-loop tools to a read-only subset when agent mode is disabled. */
	private isPermitted(toolOrToolSet: IToolData | ToolSet, reader?: IReader): boolean {
		if (!this.isAllowedByPolicy(toolOrToolSet, reader)) {
			return false;
		}

		const agentModeEnabled = this._isAgentModeEnabled.read(reader);
		if (agentModeEnabled !== false) {
			return true;
		}

		// Internal tools that explicitly cannot be referenced in prompts are always permitted
		// since they are infrastructure tools (e.g. inline_chat_exit), not user-facing agent tools
		if (!isToolSet(toolOrToolSet) && toolOrToolSet.canBeReferencedInPrompt === false && toolOrToolSet.source.type === 'internal') {
			return true;
		}

		const permittedInternalToolSetIds = [SpecedToolAliases.read, SpecedToolAliases.search, SpecedToolAliases.web];
		if (isToolSet(toolOrToolSet)) {
			const permitted = toolOrToolSet.source.type === 'internal' && permittedInternalToolSetIds.includes(toolOrToolSet.referenceName);
			this._logService.trace(`LanguageModelToolsService#isPermitted: ToolSet ${toolOrToolSet.id} (${toolOrToolSet.referenceName}) permitted=${permitted}`);
			return permitted;
		}
		for (const toolSet of this._toolSets) {
			if (toolSet.source.type === 'internal' && permittedInternalToolSetIds.includes(toolSet.referenceName)) {
				for (const memberTool of toolSet.getTools()) {
					if (memberTool.id === toolOrToolSet.id) {
						this._logService.trace(`LanguageModelToolsService#isPermitted: Tool ${toolOrToolSet.id} (${toolOrToolSet.toolReferenceName}) permitted=true (member of ${toolSet.referenceName})`);
						return true;
					}
				}
			}
		}

		// Special case for 'vscode_fetchWebPage_internal', which is allowed if we allow 'web' tools
		// Fetch is implemented with two tools, this one and 'copilot_fetchWebPage'
		if (toolOrToolSet.id === 'vscode_fetchWebPage_internal' && permittedInternalToolSetIds.includes(SpecedToolAliases.web)) {
			this._logService.trace(`LanguageModelToolsService#isPermitted: Tool ${toolOrToolSet.id} (${toolOrToolSet.toolReferenceName}) permitted=true (special case)`);
			return true;
		}

		this._logService.trace(`LanguageModelToolsService#isPermitted: Tool ${toolOrToolSet.id} (${toolOrToolSet.toolReferenceName}) permitted=false`);
		return false;
	}

	override dispose(): void {
		super.dispose();

		this._callsByRequestId.forEach(calls => calls.forEach(call => call.store.dispose()));
		this._pendingToolCalls.clear();
		this._ctxToolsCount.reset();
	}

	registerToolData(toolData: IToolData): IDisposable {
		if (this._tools.has(toolData.id)) {
			throw new Error(`Tool "${toolData.id}" is already registered.`);
		}

		this._tools.set(toolData.id, { data: toolData });
		this._ctxToolsCount.set(this._tools.size);
		if (!this._onDidChangeToolsScheduler.isScheduled()) {
			this._onDidChangeToolsScheduler.schedule();
		}

		toolData.when?.keys().forEach(key => this._toolContextKeys.add(key));

		let store: DisposableStore | undefined;
		if (toolData.inputSchema) {
			store = new DisposableStore();
			const schemaUrl = createToolSchemaUri(toolData.id).toString();
			jsonSchemaRegistry.registerSchema(schemaUrl, toolData.inputSchema, store);
			store.add(jsonSchemaRegistry.registerSchemaAssociation(schemaUrl, `/lm/tool/${toolData.id}/tool_input.json`));
		}

		return toDisposable(() => {
			store?.dispose();
			this._tools.delete(toolData.id);
			this._ctxToolsCount.set(this._tools.size);
			this._refreshAllToolContextKeys();
			if (!this._onDidChangeToolsScheduler.isScheduled()) {
				this._onDidChangeToolsScheduler.schedule();
			}
		});
	}

	flushToolUpdates(): void {
		this._onDidChangeToolsScheduler.flush();
	}

	private _refreshAllToolContextKeys() {
		this._toolContextKeys.clear();
		for (const tool of this._tools.values()) {
			tool.data.when?.keys().forEach(key => this._toolContextKeys.add(key));
		}
	}

	registerToolImplementation(id: string, tool: IToolImpl): IDisposable {
		const entry = this._tools.get(id);
		if (!entry) {
			throw new Error(`Tool "${id}" was not contributed.`);
		}

		if (entry.impl) {
			throw new Error(`Tool "${id}" already has an implementation.`);
		}

		entry.impl = tool;
		return toDisposable(() => {
			entry.impl = undefined;
		});
	}

	registerTool(toolData: IToolData, tool: IToolImpl): IDisposable {
		return combinedDisposable(
			this.registerToolData(toolData),
			this.registerToolImplementation(toolData.id, tool)
		);
	}

	getTools(model: ILanguageModelChatMetadata | undefined): Iterable<IToolData> {
		const toolDatas = Iterable.map(this._tools.values(), i => i.data);
		const extensionToolsEnabled = this._configurationService.getValue<boolean>(ChatConfiguration.ExtensionToolsEnabled);
		return Iterable.filter(
			toolDatas,
			toolData => {
				const satisfiesWhenClause = !toolData.when || this._contextKeyService.contextMatchesRules(toolData.when);
				const satisfiesExternalToolCheck = toolData.source.type !== 'extension' || !!extensionToolsEnabled;
				const satisfiesPermittedCheck = this.isPermitted(toolData);
				const satisfiesModelFilter = this.isToolEnabledForModel(toolData, model);
				return !toolData.sessionResource && satisfiesWhenClause && satisfiesExternalToolCheck && satisfiesPermittedCheck && satisfiesModelFilter;
			});
	}

	observeTools(model: ILanguageModelChatMetadata | undefined): IObservable<readonly IToolData[]> {
		const meta = derived(reader => {
			const signal = observableSignal('observeToolsContext');
			const trigger = () => transaction(tx => signal.trigger(tx));
			reader.store.add(this.onDidChangeTools(trigger));
			return signal;
		});

		return derivedOpts({ equalsFn: arrayEqualsC() }, reader => {
			meta.read(reader).read(reader);
			return Array.from(this.getTools(model));
		});
	}

	getAllToolsIncludingDisabled(): Iterable<IToolData> {
		const toolDatas = Iterable.map(this._tools.values(), i => i.data);
		const extensionToolsEnabled = this._configurationService.getValue<boolean>(ChatConfiguration.ExtensionToolsEnabled);
		return Iterable.filter(
			toolDatas,
			toolData => {
				const satisfiesExternalToolCheck = toolData.source.type !== 'extension' || !!extensionToolsEnabled;
				const satisfiesPermittedCheck = this.isPermitted(toolData);
				return !toolData.sessionResource && satisfiesExternalToolCheck && satisfiesPermittedCheck;
			});
	}

	getTool(id: string): IToolData | undefined {
		return this._tools.get(id)?.data;
	}

	getToolByName(name: string): IToolData | undefined {
		for (const tool of this.getAllToolsIncludingDisabled()) {
			if (tool.toolReferenceName === name) {
				return tool;
			}
		}
		return undefined;
	}

	private _handlePreToolUseDenial(
		dto: IToolInvocation,
		hookResult: IExternalPreToolUseHookResult,
		toolData: IToolData | undefined,
		pendingInvocation: ChatToolInvocation | undefined,
		request: IChatRequestModel | undefined,
	): IToolResult {
		const hookReason = hookResult.permissionDecisionReason ?? localize('hookDeniedNoReason', "Hook denied tool execution");
		const reason = localize('deniedByPreToolUseHook', "Denied by {0} hook: {1}", HookType.PreToolUse, hookReason);
		this._logService.debug(`[LanguageModelToolsService#invokeTool] Tool ${dto.toolId} denied by preToolUse hook: ${hookReason}`);

		if (toolData) {
			if (pendingInvocation) {
				pendingInvocation.presentation = ToolInvocationPresentation.Hidden;
				pendingInvocation.cancelFromStreaming({ type: ToolConfirmKind.Denied, source: 'hook' }, reason);
			} else if (request) {
				const cancelledInvocation = ChatToolInvocation.createCancelled(
					{ toolCallId: dto.callId, toolId: dto.toolId, toolData, subagentInvocationId: dto.subAgentInvocationId, chatRequestId: dto.chatRequestId },
					dto.parameters,
					{ type: ToolConfirmKind.Denied, source: 'hook' },
					reason
				);
				cancelledInvocation.presentation = ToolInvocationPresentation.Hidden;
				this._chatService.appendProgress(request, cancelledInvocation);
			}
		}

		return {
			content: [{ kind: 'text', value: `Tool execution denied: ${hookReason}` }],
			toolResultError: hookReason,
		};
	}

	/**
	 * Validate updatedInput from a preToolUse hook against the tool's input schema
	 * using the json.validate command from the JSON extension.
	 * @returns An error message string if validation fails, or undefined if valid.
	 */
	private async _validateUpdatedInput(toolId: string, toolData: IToolData | undefined, updatedInput: object): Promise<string | undefined> {
		if (!toolData?.inputSchema) {
			return undefined;
		}

		type JsonDiagnostic = {
			message: string;
			range: { line: number; character: number }[];
			severity: string;
			code?: string | number;
		};

		try {
			const schemaUri = createToolSchemaUri(toolId);
			const inputJson = JSON.stringify(updatedInput);
			const diagnostics = await this._commandService.executeCommand<JsonDiagnostic[]>('json.validate', schemaUri, inputJson) || [];
			if (diagnostics.length > 0) {
				return diagnostics.map(d => d.message).join('; ');
			}
		} catch (e) {
			// json extension may not be available; skip validation
			this._logService.debug(`[LanguageModelToolsService#_validateUpdatedInput] json.validate command failed, skipping validation: ${toErrorMessage(e)}`);
		}

		return undefined;
	}

	private _validateToolAccess(toolData: IToolData | undefined, toolSessionResource: URI | undefined, dto?: IToolInvocation): void {
		if (toolData?.sessionResource && !isEqual(toolData.sessionResource, toolSessionResource)) {
			throw new Error(localize('toolSessionMismatch', "Tool \"{0}\" is not available in this session.", toolData.id));
		}

		if (toolData && !this.isAllowedByPolicy(toolData)) {
			const reason = localize('extensionToolDisabledByPolicy', "Tool \"{0}\" is disabled because your organization has disabled MCP and third-party extension tools.", toolData.id);
			if (dto) {
				const key = this._pendingToolCalls.has(dto.callId) ? dto.callId : dto.chatStreamToolCallId;
				const pending = key !== undefined ? this._pendingToolCalls.get(key) : undefined;
				if (key !== undefined && pending && pending.invocation.toolId === dto.toolId
					&& isEqual(pending.toolSessionResource, dto.toolSessionResource)
					&& isEqual(pending.sessionResource, dto.context?.sessionResource)) {
					this._pendingToolCalls.delete(key);
					pending.invocation.cancelFromStreaming({ type: ToolConfirmKind.Denied }, reason);
				}
			}
			throw new Error(reason);
		}
	}

	async invokeTool(dto: IToolInvocation, countTokens: CountTokensCallback, token: CancellationToken): Promise<IToolResult> {
		const toolData = this._tools.get(dto.toolId)?.data;
		this._validateToolAccess(toolData, dto.toolSessionResource, dto);
		this._logService.trace(`[LanguageModelToolsService#invokeTool] Invoking tool ${dto.toolId} with parameters ${JSON.stringify(dto.parameters)}`);
		let model: IChatModel | undefined;
		let request: IChatRequestModel | undefined;
		if (dto.context?.sessionResource) {
			model = this._chatService.getSession(dto.context.sessionResource);
			request = model?.getRequests().at(-1);
			if (request?.response?.isCanceled || request?.response?.isComplete) {
				this._logService.debug(`[LanguageModelToolsService#invokeTool] Ignoring tool ${dto.toolId} for cancelled/complete request ${request.id}`);
				throw new CancellationError();
			}

			// Enrich context with working directory from the model if available
			if (model?.workingDirectory && !dto.context.workingDirectory) {
				dto = { ...dto, context: { ...dto.context, workingDirectory: model.workingDirectory } };
			}
		}

		// Check if there's an existing pending tool call from streaming phase BEFORE hook check
		let pendingToolCallKey: string | undefined;
		let toolInvocation: ChatToolInvocation | undefined;
		if (this._pendingToolCalls.has(dto.callId)) {
			pendingToolCallKey = dto.callId;
			toolInvocation = this._pendingToolCalls.get(dto.callId)?.invocation;
		} else if (dto.chatStreamToolCallId && this._pendingToolCalls.has(dto.chatStreamToolCallId)) {
			pendingToolCallKey = dto.chatStreamToolCallId;
			toolInvocation = this._pendingToolCalls.get(dto.chatStreamToolCallId)?.invocation;
		}

		let requestId: string | undefined;
		let store: DisposableStore | undefined;
		if (dto.context && request) {
			requestId = request.id;
			store = new DisposableStore();
			if (!this._callsByRequestId.has(requestId)) {
				this._callsByRequestId.set(requestId, []);
			}
			const trackedCall: ITrackedCall = { store };
			this._callsByRequestId.get(requestId)!.push(trackedCall);

			const source = new CancellationTokenSource();
			store.add(toDisposable(() => {
				source.dispose(true);
			}));
			store.add(token.onCancellationRequested((() => {
				IChatToolInvocation.confirmWith(toolInvocation, { type: ToolConfirmKind.Denied });
				source.cancel();
			})));
			store.add(source.token.onCancellationRequested(() => {
				IChatToolInvocation.confirmWith(toolInvocation, { type: ToolConfirmKind.Denied });
			}));
			token = source.token;
		}

		// Handle preToolUse hook denial
		const preToolUseHookResult = dto.preToolUseResult;
		if (preToolUseHookResult?.permissionDecision === 'deny') {
			const denialResult = this._handlePreToolUseDenial(dto, preToolUseHookResult, toolData, toolInvocation, request);
			if (pendingToolCallKey) {
				this._pendingToolCalls.delete(pendingToolCallKey);
			}
			return denialResult;
		}

		// Apply updatedInput from preToolUse hook if provided, after validating against the tool's input schema
		if (preToolUseHookResult?.updatedInput) {
			const validationError = await this._validateUpdatedInput(dto.toolId, toolData, preToolUseHookResult.updatedInput);
			if (validationError) {
				this._logService.warn(`[LanguageModelToolsService#invokeTool] Tool ${dto.toolId} updatedInput from preToolUse hook failed schema validation: ${validationError}`);
			} else {
				this._logService.debug(`[LanguageModelToolsService#invokeTool] Tool ${dto.toolId} input modified by preToolUse hook`);
				dto.parameters = preToolUseHookResult.updatedInput;
			}
		}

		let tool = this._tools.get(dto.toolId);
		try {
			this._validateToolAccess(tool?.data, dto.toolSessionResource, dto);

			// Fire the event to notify listeners that a tool is being invoked
			this._onDidInvokeTool.fire({
				toolId: dto.toolId,
				sessionResource: dto.context?.sessionResource,
				requestId: dto.chatRequestId,
				subagentInvocationId: dto.subAgentInvocationId,
			});

			// When invoking a tool, don't validate the "when" clause. An extension may have invoked a tool just as it was becoming disabled, and just let it go through rather than throw and break the chat.
			tool = this._tools.get(dto.toolId);
			if (!tool) {
				throw new Error(`Tool ${dto.toolId} was not contributed`);
			}
			this._validateToolAccess(tool.data, dto.toolSessionResource, dto);

			if (!tool.impl) {
				await this._extensionService.activateByEvent(`onLanguageModelTool:${dto.toolId}`);

				// Extension should activate and register the tool implementation
				tool = this._tools.get(dto.toolId);
				this._validateToolAccess(tool?.data, dto.toolSessionResource, dto);
				if (!tool?.impl) {
					throw new Error(`Tool ${dto.toolId} does not have an implementation registered.`);
				}
			}
		} catch (error) {
			if (store) {
				this.cleanupCallDisposables(requestId, store);
			}
			throw error;
		}

		// Note: pending invocation lookup was already done above for the hook check
		const hadPendingInvocation = !!toolInvocation;
		if (hadPendingInvocation && pendingToolCallKey) {
			// Remove from pending since we're now invoking it
			this._pendingToolCalls.delete(pendingToolCallKey);
		}

		let toolResult: IToolResult | undefined;
		let prepareTimeWatch: StopWatch | undefined;
		let invocationTimeWatch: StopWatch | undefined;
		let preparedInvocation: IPreparedToolInvocation | undefined;
		let activeTool = tool;
		try {
			if (dto.context) {
				if (!model) {
					throw new Error(`Tool called for unknown chat session`);
				}

				if (!request) {
					throw new Error(`Tool called for unknown chat request`);
				}
				dto.modelId = request.modelId;
				dto.userSelectedTools = request.userSelectedTools && { ...request.userSelectedTools };

				prepareTimeWatch = StopWatch.create(true);
				preparedInvocation = await this.prepareToolInvocationWithHookResult(tool, dto, preToolUseHookResult, token);
				prepareTimeWatch.stop();

				const { autoConfirmed: resolvedAutoConfirmed, preparedInvocation: updatedPreparedInvocation } = await this.resolveAutoConfirmFromHook(preToolUseHookResult, tool, dto, preparedInvocation, dto.context?.sessionResource);
				preparedInvocation = updatedPreparedInvocation;

				// A caller (e.g. the agent host) may have resolved auto-approval
				// out-of-band. Treat it like a local auto-confirmation so the
				// invocation never briefly enters `WaitingForConfirmation`. A
				// preToolUse hook that returned `ask` explicitly forces a
				// confirmation, so never let `preApproved` override it.
				const preResolvedAutoConfirmed = toolIdsThatAlwaysRequireConfirmation.has(tool.data.id)
					? undefined
					: resolvedAutoConfirmed ?? (preToolUseHookResult?.permissionDecision === 'ask' ? undefined : dto.preApproved);

				// In Autopilot, run the risk classifier on an auto-approved call that would
				// otherwise show a confirmation. A "red" rating skips the call; anything else
				// (including a classifier failure) keeps the original auto-confirmation.
				const { autoConfirmed, skipExplanation: riskSkipExplanation } = await this._maybeApplyAutopilotRiskGate(tool, dto, preparedInvocation, preResolvedAutoConfirmed, token);

				// Important: a tool invocation that will be autoconfirmed should never
				// be in the chat response in the `NeedsConfirmation` state, even briefly,
				// as that triggers notifications and causes issues in eval.
				if (hadPendingInvocation && toolInvocation) {
					if (toolInvocation.state.get().type === IChatToolInvocation.StateKind.Streaming) {
						toolInvocation.transitionFromStreaming(preparedInvocation, dto.parameters, autoConfirmed);
					} else {
						toolInvocation.updatePreparedInvocation(preparedInvocation, dto.parameters);
					}
				} else {
					// Create a new tool invocation (no streaming phase)
					toolInvocation = new ChatToolInvocation(preparedInvocation, tool.data, dto.chatStreamToolCallId ?? dto.callId, dto.subAgentInvocationId, dto.parameters);
					if (autoConfirmed) {
						IChatToolInvocation.confirmWith(toolInvocation, autoConfirmed);
					}

					this._chatService.appendProgress(request, toolInvocation);
				}

				dto.toolSpecificData = toolInvocation?.toolSpecificData;

				// Enforce a risk skip here, before the confirmation flow below: run_in_terminal
				// suppresses its own confirmation under Autopilot and never reaches it. The tool
				// is not run, and an info note explains why.
				if (riskSkipExplanation) {
					await this._logToolApprovalTelemetry(tool, dto, { type: ToolConfirmKind.Skipped, source: 'riskAssessment' });
					// Terminal and edit tools hide their invocation part once complete, so show the
					// reason as a separate info note.
					this._chatService.appendProgress(request, {
						kind: 'info',
						content: new MarkdownString(localize('autopilotRiskSkipped', "Autopilot skipped \"{0}\" because it was assessed as high-risk: {1}", tool.data.displayName, riskSkipExplanation)),
					});
					toolResult = {
						content: [{
							kind: 'text',
							value: `Autopilot skipped this tool call because it was automatically assessed as high-risk: ${riskSkipExplanation} The action was not performed. Do not retry it as-is — choose a safer approach or leave it for the user to run manually.`
						}]
					};
					return toolResult;
				}
				if (preparedInvocation?.confirmationMessages?.title) {
					if (!IChatToolInvocation.executionConfirmedOrDenied(toolInvocation) && !autoConfirmed) {
						this.playAccessibilitySignal([toolInvocation], dto.context?.sessionResource);
					}
					const userConfirmed = await this._awaitConfirmation({ invocation: toolInvocation, tool: tool.data, dto, confirmationMessages: preparedInvocation.confirmationMessages }, token);
					await this._logToolApprovalTelemetry(tool, dto, userConfirmed);
					if (userConfirmed.type === ToolConfirmKind.Denied || userConfirmed.type === ToolConfirmKind.Skipped) {
						this._handleConfirmationDenied(tool, dto, userConfirmed);
					}
					if (userConfirmed.type === ToolConfirmKind.Denied) {
						throw new CancellationError();
					}
					if (userConfirmed.type === ToolConfirmKind.Skipped) {
						toolResult = {
							content: [{
								kind: 'text',
								value: 'The user chose to skip the tool call, they want to proceed without running it'
							}]
						};
						return toolResult;
					}
					if (userConfirmed.type === ToolConfirmKind.UserAction && userConfirmed.selectedButton) {
						dto.selectedCustomButton = userConfirmed.selectedButton;
					}

					if (dto.toolSpecificData?.kind === 'input') {
						dto.parameters = dto.toolSpecificData.rawInput;
						dto.toolSpecificData = undefined;
					}
				} else {
					await this._logToolApprovalTelemetry(tool, dto, autoConfirmed ?? { type: ToolConfirmKind.ConfirmationNotNeeded });
				}
			} else {
				prepareTimeWatch = StopWatch.create(true);
				preparedInvocation = await this.prepareToolInvocationWithHookResult(tool, dto, preToolUseHookResult, token);
				prepareTimeWatch.stop();

				const { autoConfirmed: fallbackAutoConfirmed, preparedInvocation: updatedPreparedInvocation } = await this.resolveAutoConfirmFromHook(preToolUseHookResult, tool, dto, preparedInvocation, undefined);
				preparedInvocation = updatedPreparedInvocation;
				const autoConfirmed = toolIdsThatAlwaysRequireConfirmation.has(tool.data.id)
					? undefined
					: fallbackAutoConfirmed ?? (preToolUseHookResult?.permissionDecision === 'ask' ? undefined : dto.preApproved);
				if (preparedInvocation?.confirmationMessages?.title && !autoConfirmed) {
					const result = await this._dialogService.confirm({ message: renderAsPlaintext(preparedInvocation.confirmationMessages.title), detail: renderAsPlaintext(preparedInvocation.confirmationMessages.message!) });
					if (!result.confirmed) {
						// The dialog does not observe the token, so the user did not decline a call that was cancelled meanwhile.
						this._handleConfirmationDenied(tool, dto, token.isCancellationRequested ? { type: ToolConfirmKind.Denied } : { type: ToolConfirmKind.Denied, source: 'user' });
						throw new CancellationError();
					}
				}
				dto.toolSpecificData = preparedInvocation?.toolSpecificData;
			}

			if (token.isCancellationRequested) {
				throw new CancellationError();
			}

			dto.resolvedReadPath = URI.revive(preparedInvocation?.confirmationMessages?.externalReadTarget?.resolved);
			invocationTimeWatch = StopWatch.create(true);
			const currentTool = this._tools.get(dto.toolId);
			if (!currentTool) {
				throw new Error(`Tool ${dto.toolId} was not contributed`);
			}
			this._validateToolAccess(currentTool.data, dto.toolSessionResource, dto);
			if (!currentTool.impl) {
				throw new Error(`Tool ${dto.toolId} does not have an implementation registered.`);
			}
			activeTool = currentTool;
			toolResult = await currentTool.impl.invoke(dto, countTokens, {
				report: step => {
					toolInvocation?.acceptProgress(step);
				}
			}, token);
			invocationTimeWatch.stop();
			// Apply post-processing compression (e.g. for run_in_terminal output)
			// before the result reaches the model. Returns undefined when no
			// compression applied.
			const compressed = this._toolResultCompressor.maybeCompress(activeTool.data.id, dto.parameters, toolResult);
			if (compressed) {
				toolResult = compressed;
			}
			this.ensureToolDetails(dto, toolResult, activeTool.data, toolInvocation);

			const afterExecuteState = await toolInvocation?.didExecuteTool(toolResult, undefined, () =>
				this.shouldAutoConfirmPostExecution(activeTool.data.id, activeTool.data.runsInWorkspace, activeTool.data.source, dto.parameters, dto.context?.sessionResource, dto.chatRequestId, dto.context?.workingDirectory));

			if (toolInvocation && afterExecuteState?.type === IChatToolInvocation.StateKind.WaitingForPostApproval) {
				const postConfirm = await IChatToolInvocation.awaitPostConfirmation(toolInvocation, token);
				if (postConfirm.type === ToolConfirmKind.Denied) {
					throw new CancellationError();
				}
				if (postConfirm.type === ToolConfirmKind.Skipped) {
					toolResult = {
						content: [{
							kind: 'text',
							value: 'The tool executed but the user chose not to share the results'
						}]
					};
				}
			}

			this._telemetryService.publicLog2<LanguageModelToolInvokedEvent, LanguageModelToolInvokedClassification>(
				'languageModelToolInvoked',
				{
					result: 'success',
					chatSessionId: dto.context?.sessionResource ? chatSessionResourceToId(dto.context.sessionResource) : undefined,
					toolId: await this.getTelemetryToolId(activeTool.data),
					toolExtensionId: activeTool.data.source.type === 'extension' ? activeTool.data.source.extensionId.value : undefined,
					toolSourceKind: activeTool.data.source.type,
					prepareTimeMs: prepareTimeWatch?.elapsed(),
					invocationTimeMs: invocationTimeWatch?.elapsed(),
				});
			return toolResult;
		} catch (err) {
			const result = isCancellationError(err) ? 'userCancelled' : 'error';
			this._telemetryService.publicLog2<LanguageModelToolInvokedEvent, LanguageModelToolInvokedClassification>(
				'languageModelToolInvoked',
				{
					result,
					chatSessionId: dto.context?.sessionResource ? chatSessionResourceToId(dto.context.sessionResource) : undefined,
					toolId: await this.getTelemetryToolId(activeTool.data),
					toolExtensionId: activeTool.data.source.type === 'extension' ? activeTool.data.source.extensionId.value : undefined,
					toolSourceKind: activeTool.data.source.type,
					prepareTimeMs: prepareTimeWatch?.elapsed(),
					invocationTimeMs: invocationTimeWatch?.elapsed(),
				});
			if (!isCancellationError(err)) {
				this._logService.error(`[LanguageModelToolsService#invokeTool] Error from tool ${dto.toolId} with parameters ${JSON.stringify(dto.parameters)}:\n${toErrorMessage(err, true)}`);
			}

			toolResult ??= { content: [] };
			toolResult.toolResultError = err instanceof Error ? err.message : String(err);
			if (activeTool.data.alwaysDisplayInputOutput) {
				toolResult.toolResultDetails = { input: this.formatToolInput(dto), output: [{ type: 'embed', isText: true, value: String(err) }], isError: true };
			}

			throw err;
		} finally {
			toolInvocation?.didExecuteTool(toolResult, true);
			if (store) {
				this.cleanupCallDisposables(requestId, store);
			}
		}
	}

	private _handleConfirmationDenied(tool: IToolEntry, dto: IToolInvocation, reason: ToolDeniedReason): void {
		try {
			tool.impl?.handleConfirmationDenied?.(dto, reason);
		} catch (err) {
			this._logService.error(`[LanguageModelToolsService#invokeTool] Error from tool ${dto.toolId} handling its denied confirmation:\n${toErrorMessage(err, true)}`);
		}
	}

	private async prepareToolInvocationWithHookResult(tool: IToolEntry, dto: IToolInvocation, hookResult: IExternalPreToolUseHookResult | undefined, token: CancellationToken): Promise<IPreparedToolInvocation | undefined> {
		let forceConfirmationReason: string | undefined;
		if (hookResult?.permissionDecision === 'ask') {
			const hookMessage = localize('preToolUseHookRequiredConfirmation', "{0} required confirmation", HookType.PreToolUse);
			forceConfirmationReason = hookResult.permissionDecisionReason
				? `${hookMessage}: ${hookResult.permissionDecisionReason}`
				: hookMessage;
		}
		return this.prepareToolInvocation(tool, dto, forceConfirmationReason, token);
	}

	protected async hashToolId(id: string): Promise<string> {
		const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id));
		return `sha256:${encodeHex(VSBuffer.wrap(new Uint8Array(digest)))}`;
	}

	private async getTelemetryToolId({ id, source }: IToolData): Promise<string> {
		if (source.type === 'internal') {
			return id;
		}
		try {
			return await this.hashToolId(id);
		} catch {
			this._logService.warn('Unable to hash tool ID for telemetry; reporting a redacted ID.');
			return 'redacted';
		}
	}

	private async _logToolApprovalTelemetry(tool: IToolEntry, dto: IToolInvocation, reason: ConfirmedReason): Promise<void> {
		const confirmKindNames: Record<ToolConfirmKind, string> = {
			[ToolConfirmKind.Denied]: 'denied',
			[ToolConfirmKind.ConfirmationNotNeeded]: 'confirmationNotNeeded',
			[ToolConfirmKind.Setting]: 'setting',
			[ToolConfirmKind.LmServicePerTool]: 'lmServicePerTool',
			[ToolConfirmKind.UserAction]: 'userAction',
			[ToolConfirmKind.Skipped]: 'skipped',
		};
		const allowedConfirmationNotNeededReasons = new Set([autoApproveAllReason, 'inlineChat']);
		let confirmationNotNeededReason: string | undefined;
		if (reason.type === ToolConfirmKind.ConfirmationNotNeeded && reason.reason) {
			const raw = typeof reason.reason === 'string' ? reason.reason : reason.reason.value;
			confirmationNotNeededReason = allowedConfirmationNotNeededReasons.has(raw) ? raw : 'other';
		}
		const terminalData = dto.toolSpecificData?.kind === 'terminal' ? dto.toolSpecificData : undefined;
		this._telemetryService.publicLog2<ToolApprovalEvent, LanguageModelToolApprovalClassification>(
			'chat.toolApproval',
			{
				confirmKind: confirmKindNames[reason.type],
				requestId: dto.chatRequestId,
				settingId: reason.type === ToolConfirmKind.Setting ? reason.id : undefined,
				lmServiceScope: reason.type === ToolConfirmKind.LmServicePerTool ? reason.scope : undefined,
				customButtonKind: reason.type === ToolConfirmKind.UserAction ? reason.selectedButtonKind : undefined,
				confirmationNotNeededReason,
				sandboxWrapped: terminalData?.commandLine.isSandboxWrapped,
				requestUnsandboxedExecution: terminalData?.requestUnsandboxedExecution,
				chatSessionId: dto.context?.sessionResource ? chatSessionResourceToId(dto.context.sessionResource) : undefined,
				toolId: await this.getTelemetryToolId(tool.data),
				toolExtensionId: tool.data.source.type === 'extension' ? tool.data.source.extensionId.value : undefined,
				toolSourceKind: tool.data.source.type,
			});
	}

	/**
	 * Determines the auto-confirm decision based on a preToolUse hook result.
	 * If the hook returned 'allow', auto-approves. If 'ask', forces confirmation
	 * and ensures confirmation messages exist on `preparedInvocation`. Otherwise
	 * falls back to normal auto-confirm logic.
	 *
	 * Returns the possibly-updated preparedInvocation along with the auto-confirm decision,
	 * since when the hook returns 'ask' and preparedInvocation was undefined, we create one.
	 */
	private async resolveAutoConfirmFromHook(
		hookResult: IExternalPreToolUseHookResult | undefined,
		tool: IToolEntry,
		dto: IToolInvocation,
		preparedInvocation: IPreparedToolInvocation | undefined,
		sessionResource: URI | undefined,
	): Promise<{ autoConfirmed: ConfirmedReason | undefined; preparedInvocation: IPreparedToolInvocation | undefined }> {
		if (hookResult?.permissionDecision === 'allow') {
			this._logService.debug(`[LanguageModelToolsService#invokeTool] Tool ${dto.toolId} auto-approved by preToolUse hook`);
			return { autoConfirmed: { type: ToolConfirmKind.ConfirmationNotNeeded, reason: localize('hookAllowed', "Allowed by hook") }, preparedInvocation };
		}

		if (hookResult?.permissionDecision === 'ask') {
			this._logService.debug(`[LanguageModelToolsService#invokeTool] Tool ${dto.toolId} requires confirmation (preToolUse hook returned 'ask')`);
			// Ensure confirmation messages exist when hook requires confirmation
			if (!preparedInvocation?.confirmationMessages?.title) {
				if (!preparedInvocation) {
					preparedInvocation = {};
				}
				const fullReferenceName = getToolFullReferenceName(tool.data);
				const hookReason = hookResult.permissionDecisionReason;
				const hookNote = hookReason
					? localize('hookRequiresConfirmation.messageWithReason', "{0} hook required confirmation: {1}", HookType.PreToolUse, hookReason)
					: localize('hookRequiresConfirmation.message', "{0} hook required confirmation", HookType.PreToolUse);
				preparedInvocation.confirmationMessages = {
					...preparedInvocation.confirmationMessages,
					title: localize('hookRequiresConfirmation.title', "Use the '{0}' tool?", fullReferenceName),
					message: new MarkdownString(`_${hookNote}_`),
					allowAutoConfirm: false,
				};
				preparedInvocation.toolSpecificData = {
					kind: 'input',
					rawInput: dto.parameters,
				};
			} else {
				// Tool already has its own confirmation - prepend hook note
				const hookReason = hookResult.permissionDecisionReason;
				const hookNote = hookReason
					? localize('hookRequiresConfirmation.note', "{0} hook required confirmation: {1}", HookType.PreToolUse, hookReason)
					: localize('hookRequiresConfirmation.noteNoReason', "{0} hook required confirmation", HookType.PreToolUse);

				const existing = preparedInvocation.confirmationMessages!;
				if (preparedInvocation.toolSpecificData?.kind === 'terminal') {
					// Terminal tools render message as hover only; use disclaimer for visible text
					const existingDisclaimerText = existing.disclaimer
						? (typeof existing.disclaimer === 'string' ? existing.disclaimer : existing.disclaimer.value)
						: undefined;
					const combinedDisclaimer = existingDisclaimerText
						? `${hookNote}\n\n${existingDisclaimerText}`
						: hookNote;
					preparedInvocation.confirmationMessages = {
						...existing,
						disclaimer: combinedDisclaimer,
						allowAutoConfirm: false,
					};
				} else {
					// Edit/other tools: prepend hook note to the message body
					const msgText = typeof existing.message === 'string' ? existing.message : existing.message?.value ?? '';
					preparedInvocation.confirmationMessages = {
						...existing,
						message: new MarkdownString(`_${hookNote}_\n\n${msgText}`),
						allowAutoConfirm: false,
					};
				}
			}
			return { autoConfirmed: undefined, preparedInvocation };
		}

		// No hook decision - use normal auto-confirm logic
		const combination = this._getApproveCombination(preparedInvocation?.confirmationMessages);
		const autoConfirmed = await this.shouldAutoConfirm(tool.data.id, tool.data.runsInWorkspace, tool.data.source, dto.parameters, sessionResource, dto.chatRequestId, combination, dto.context?.workingDirectory, preparedInvocation?.confirmationMessages?.externalReadTarget);
		return { autoConfirmed, preparedInvocation };
	}

	/**
	 * In Autopilot, runs the risk classifier on an auto-approved call and skips it when the rating
	 * is {@link ToolRiskLevel.Red}. Any other result returns the original auto-confirmation
	 * unchanged.
	 *
	 * To keep the classifier off the hot path, it only runs when all of these hold:
	 * - the call was auto-approved by the session approving everything, or is a `run_in_terminal` /
	 *   fetch call that self-approved (these can run risky commands or prompt-injected URLs without
	 *   ever showing a confirmation);
	 * - it would otherwise show a confirmation (the self-approving tools above are the exception);
	 * - the session is a local panel session at the Autopilot level with Advanced Autopilot on.
	 *
	 * This is independent of `chat.tools.riskAssessment.enabled`, which only controls the
	 * confirmation risk badge. CLI and agent-host sessions handle their own confirmations and are
	 * excluded.
	 *
	 * Fails open: a cancelled, unavailable, or failed assessment keeps the original
	 * auto-confirmation so Autopilot keeps moving.
	 */
	private async _maybeApplyAutopilotRiskGate(
		tool: IToolEntry,
		dto: IToolInvocation,
		preparedInvocation: IPreparedToolInvocation | undefined,
		autoConfirmed: ConfirmedReason | undefined,
		token: CancellationToken,
	): Promise<{ autoConfirmed: ConfirmedReason | undefined; skipExplanation?: string }> {
		const isTerminalTool = tool.data.id === TerminalToolId.RunInTerminal;
		const isFetchTool = fetchWebPageToolIds.has(tool.data.id);
		const isAlwaysClassifyTool = isTerminalTool || isFetchTool;

		// Normally only gate calls the session auto-approved wholesale (the `autoApproveAllReason`
		// sentinel). A per-tool setting, user action, or hook carries a concrete reason and is
		// respected as-is.
		//
		// Exception: run_in_terminal and fetch self-approve without a confirmation, so a risky command
		// or a prompt-injected URL would run unclassified. Gate them when they arrive self-approved
		// (no reason and no confirmation of their own); an explicit allow carries a concrete reason
		// instead of `undefined`, so it stays respected.
		const isBlanketSessionApprove = autoConfirmed?.type === ToolConfirmKind.ConfirmationNotNeeded
			&& autoConfirmed.reason === autoApproveAllReason;
		const isSelfApprovedAlwaysClassify = isAlwaysClassifyTool
			&& autoConfirmed === undefined
			&& !preparedInvocation?.confirmationMessages?.title;
		if (!isBlanketSessionApprove && !isSelfApprovedAlwaysClassify) {
			return { autoConfirmed };
		}

		// Only gate calls that would otherwise show a confirmation, plus the self-approving tools above.
		if (!isAlwaysClassifyTool && !preparedInvocation?.confirmationMessages?.title) {
			return { autoConfirmed };
		}

		// Check the Advanced Autopilot flag first: it is default-off, so the common case bails before
		// the session lookups below. This does not consult `chat.tools.riskAssessment.enabled`, which
		// only controls the confirmation risk badge.
		if (this._configurationService.getValue<boolean>(ChatConfiguration.AutopilotAdvancedEnabled) !== true) {
			return { autoConfirmed };
		}

		// Scope to local panel sessions at the Autopilot level. CLI and agent-host sessions handle
		// their own confirmations.
		const sessionResource = dto.context?.sessionResource;
		if (!sessionResource || getChatSessionType(sessionResource) !== localChatSessionType) {
			return { autoConfirmed };
		}
		if (!this._isSessionInAutopilotLevel(sessionResource)) {
			return { autoConfirmed };
		}

		try {
			// ignoreEnablement: assess even when the risk-badge setting is off.
			const assessment = await this._riskAssessmentService.assess(tool.data, dto.parameters, token, undefined, { ignoreEnablement: true });
			if (token.isCancellationRequested) {
				return { autoConfirmed };
			}
			if (assessment?.risk === ToolRiskLevel.Red) {
				const fallbackExplanation = localize('autopilotRiskSkipFallback', "The action was assessed as potentially destructive or irreversible.");
				const explanation = assessment.explanation.trim() || fallbackExplanation;
				this._logService.info(`[LanguageModelToolsService#invokeTool] Autopilot skipping high-risk tool ${tool.data.id}: ${explanation}`);
				return { autoConfirmed: { type: ToolConfirmKind.Skipped, source: 'riskAssessment' }, skipExplanation: explanation };
			}
		} catch (err) {
			this._logService.warn(`[LanguageModelToolsService#invokeTool] Autopilot risk assessment failed for tool ${tool.data.id}, allowing: ${toErrorMessage(err)}`);
		}

		// Green/orange, no assessment, or a failure: keep the original auto-confirmation (fail open).
		return { autoConfirmed };
	}

	private async prepareToolInvocation(tool: IToolEntry, dto: IToolInvocation, forceConfirmationReason: string | undefined, token: CancellationToken): Promise<IPreparedToolInvocation | undefined> {
		let prepared: IPreparedToolInvocation | undefined;
		if (tool.impl!.prepareToolInvocation) {
			const preparePromise = tool.impl!.prepareToolInvocation({
				parameters: dto.parameters,
				toolCallId: dto.callId,
				chatRequestId: dto.chatRequestId,
				chatSessionResource: dto.context?.sessionResource,
				originatingChatResource: dto.originatingChatResource,
				sandboxNetworkRestrictions: dto.context?.sandboxNetworkRestrictions,
				chatInteractionId: dto.chatInteractionId,
				invocationRequestId: dto.context?.requestId,
				modelId: dto.modelId,
				forceConfirmationReason: forceConfirmationReason,
				workingDirectory: dto.context?.workingDirectory,
			}, token);

			const raceResult = await Promise.race([
				timeout(3000, token).then(() => 'timeout'),
				preparePromise
			]);
			if (raceResult === 'timeout' && dto.context) {
				this._onDidPrepareToolCallBecomeUnresponsive.fire({
					sessionResource: dto.context.sessionResource,
					toolData: tool.data
				});
			}

			prepared = await preparePromise;
		}

		const isEligibleForAutoApproval = this.isToolEligibleForAutoApproval(tool.data);

		// Default confirmation messages if tool is not eligible for auto-approval
		if (!isEligibleForAutoApproval && !prepared?.confirmationMessages?.title) {
			if (!prepared) {
				prepared = {};
			}
			const fullReferenceName = getToolFullReferenceName(tool.data);

			// TODO: This should be more detailed per tool.
			prepared.confirmationMessages = {
				...prepared.confirmationMessages,
				title: localize('defaultToolConfirmation.title', 'Confirm tool execution'),
				message: localize('defaultToolConfirmation.message', 'Run the \'{0}\' tool?', fullReferenceName),
				disclaimer: toolIdsThatCannotBeAutoApproved.has(tool.data.id) ? undefined : new MarkdownString(localize('defaultToolConfirmation.disclaimer', 'Auto approval for \'{0}\' is restricted via {1}.', getToolFullReferenceName(tool.data), createMarkdownCommandLink({ text: '`' + ChatConfiguration.EligibleForAutoApproval + '`', id: 'workbench.action.openSettings', arguments: [ChatConfiguration.EligibleForAutoApproval], tooltip: localize('openSettings.autoApproval.tooltip', 'Open settings to configure auto-approval') }, false)), { isTrusted: true }),
				allowAutoConfirm: false,
			};
		}

		if (!isEligibleForAutoApproval && prepared?.confirmationMessages?.title) {
			// Always overwrite the disclaimer if not eligible for auto-approval
			prepared.confirmationMessages.disclaimer = toolIdsThatCannotBeAutoApproved.has(tool.data.id) ? undefined : new MarkdownString(localize('defaultToolConfirmation.disclaimer', 'Auto approval for \'{0}\' is restricted via {1}.', getToolFullReferenceName(tool.data), createMarkdownCommandLink({ text: '`' + ChatConfiguration.EligibleForAutoApproval + '`', id: 'workbench.action.openSettings', arguments: [ChatConfiguration.EligibleForAutoApproval], tooltip: localize('openSettings.autoApproval.tooltip', 'Open settings to configure auto-approval') }, false)), { isTrusted: true });
		}

		if (prepared?.confirmationMessages?.title) {
			if (this._isAutoApprovePolicyRestricted()) {
				prepared.confirmationMessages.allowAutoConfirm = false;
			} else if (prepared.toolSpecificData?.kind !== 'terminal' && prepared.confirmationMessages.allowAutoConfirm !== false) {
				prepared.confirmationMessages.allowAutoConfirm = isEligibleForAutoApproval;
			}

			if (!prepared.toolSpecificData && tool.data.alwaysDisplayInputOutput) {
				prepared.toolSpecificData = {
					kind: 'input',
					rawInput: dto.parameters,
				};
			}
		}

		return prepared;
	}

	beginToolCall(options: IBeginToolCallOptions): IChatToolInvocation | undefined {
		// First try to look up by tool ID (the package.json "name" field),
		// then fall back to looking up by toolReferenceName
		const toolEntry = this._tools.get(options.toolId);
		if (!toolEntry) {
			return undefined;
		}
		this._validateToolAccess(toolEntry.data, options.toolSessionResource);

		// Don't create a streaming invocation for tools that don't implement handleToolStream.
		// These tools will have their invocation created directly in invokeToolInternal.
		// Callers that need a handle regardless (e.g. to observe confirmation state) can pass `force`.
		if (!options.force && !toolEntry.impl?.handleToolStream) {
			return undefined;
		}

		// Create the invocation in streaming state
		const invocation = ChatToolInvocation.createStreaming({
			toolCallId: options.toolCallId,
			toolId: options.toolId,
			toolData: toolEntry.data,
			subagentInvocationId: options.subagentInvocationId,
			chatRequestId: options.chatRequestId,
		});

		// Track the pending tool call
		this._pendingToolCalls.set(options.toolCallId, { invocation, toolSessionResource: options.toolSessionResource, sessionResource: options.sessionResource });

		// If we have a session, append the invocation to the chat as progress
		if (options.sessionResource) {
			const model = this._chatService.getSession(options.sessionResource);
			if (model) {
				// Find the request by chatRequestId if available, otherwise use the last request
				const request = (options.chatRequestId
					? model.getRequests().find(r => r.id === options.chatRequestId)
					: undefined) ?? model.getRequests().at(-1);
				if (request) {
					this._chatService.appendProgress(request, invocation);
				}
			}
		}

		// Call handleToolStream to get initial streaming message
		this._callHandleToolStream(toolEntry, invocation, options.toolCallId, undefined, CancellationToken.None);

		return invocation;
	}

	private async _callHandleToolStream(toolEntry: IToolEntry, invocation: ChatToolInvocation, toolCallId: string, rawInput: unknown, token: CancellationToken): Promise<void> {
		if (!toolEntry.impl?.handleToolStream) {
			return;
		}
		try {
			const result = await toolEntry.impl.handleToolStream({
				toolCallId,
				rawInput,
				chatRequestId: invocation.chatRequestId,
			}, token);

			if (result?.invocationMessage) {
				invocation.updateStreamingMessage(result.invocationMessage);
			}
		} catch (error) {
			this._logService.error(`[LanguageModelToolsService#_callHandleToolStream] Error calling handleToolStream for tool ${toolEntry.data.id}:`, error);
		}
	}

	async updateToolStream(toolCallId: string, partialInput: unknown, token: CancellationToken): Promise<void> {
		const pendingToolCall = this._pendingToolCalls.get(toolCallId);
		if (!pendingToolCall) {
			return;
		}

		const { invocation, toolSessionResource } = pendingToolCall;
		const toolEntry = this._tools.get(invocation.toolId);
		this._validateToolAccess(toolEntry?.data, toolSessionResource);

		// Update the partial input on the invocation
		invocation.updatePartialInput(partialInput);

		// Call handleToolStream if the tool implements it
		if (toolEntry) {
			await this._callHandleToolStream(toolEntry, invocation, toolCallId, partialInput, token);
		}
	}

	private playAccessibilitySignal(toolInvocations: ChatToolInvocation[], chatSessionResource: URI | undefined): void {
		const autoApproved = this._configurationService.getValue(ChatConfiguration.GlobalAutoApprove);
		if (autoApproved) {
			return;
		}

		// Autopilot/auto-approve permission levels auto-approve all tools, skip signal
		if (chatSessionResource) {
			const model = this._chatService.getSession(chatSessionResource);
			const request = model?.getRequests().at(-1);
			if (isAutoApproveLevel(request?.modeInfo?.permissionLevel) || this._isSessionLiveAutoApproveLevel(chatSessionResource)) {
				return;
			}
		}

		// Filter out any tool invocations that have already been confirmed/denied.
		// This is a defensive check - normally the call site should prevent this,
		// but tools may be auto-approved through various mechanisms (per-session rules,
		// per-workspace rules, etc.) that could cause a race condition.
		const pendingInvocations = toolInvocations.filter(inv => !IChatToolInvocation.executionConfirmedOrDenied(inv));
		if (pendingInvocations.length === 0) {
			return;
		}

		const setting: { sound?: 'auto' | 'on' | 'off'; announcement?: 'auto' | 'off' } | undefined = this._configurationService.getValue(AccessibilitySignal.chatUserActionRequired.settingsKey);
		if (!setting) {
			return;
		}
		const soundEnabled = setting.sound === 'on' || (setting.sound === 'auto' && (this._accessibilityService.isScreenReaderOptimized()));
		const announcementEnabled = this._accessibilityService.isScreenReaderOptimized() && setting.announcement === 'auto';
		if (soundEnabled || announcementEnabled) {
			this._accessibilitySignalService.playSignal(AccessibilitySignal.chatUserActionRequired, { customAlertMessage: this._instantiationService.invokeFunction(getToolConfirmationAlert, pendingInvocations), userGesture: true, modality: !soundEnabled ? 'announcement' : undefined });
		}
	}

	private ensureToolDetails(dto: IToolInvocation, toolResult: IToolResult, toolData: IToolData, toolInvocation: ChatToolInvocation | undefined): void {
		if (!toolResult.toolResultDetails && (toolData.alwaysDisplayInputOutput || (this.toolResultHasImages(toolResult) && !this.toolResultMessageHasImageFileWidgets(toolResult, toolInvocation)))) {
			toolResult.toolResultDetails = {
				input: this.formatToolInput(dto),
				output: this.toolResultToIO(toolResult),
			};
		}
	}

	private toolResultHasImages(toolResult: IToolResult): boolean {
		return toolResult.content.some(part => part.kind === 'data' && part.value.mimeType?.startsWith('image/'));
	}

	/**
	 * Returns true if the tool result message (or falling back to the tool invocation's
	 * pastTenseMessage from streaming) contains empty markdown links pointing to image
	 * files (the `[](imageUri)` pattern) that will be rendered as file pills by renderFileWidgets.
	 */
	private toolResultMessageHasImageFileWidgets(toolResult: IToolResult, toolInvocation: ChatToolInvocation | undefined): boolean {
		// Check toolResult.toolResultMessage first — this is what didExecuteTool will
		// copy into pastTenseMessage, and it's already available at this point.
		// Fall back to pastTenseMessage which may have been set during the streaming phase.
		const message = toolResult.toolResultMessage ?? toolInvocation?.pastTenseMessage;
		if (!message) {
			return false;
		}
		const value = typeof message === 'string' ? message : message.value;
		// Match empty-text markdown links: [](uri) or [ ](uri), capturing the uri
		const linkPattern = /\[\s*\]\((?<uri>[^)]+)\)/g;
		let match: RegExpExecArray | null;
		while ((match = linkPattern.exec(value)) !== null) {
			try {
				const parsed = URI.parse(match.groups!.uri);
				const mime = getMediaMime(parsed.path);
				if (mime?.startsWith('image/')) {
					return true;
				}
			} catch {
				// Invalid URI, skip
			}
		}
		return false;
	}

	private formatToolInput(dto: IToolInvocation): string {
		return JSON.stringify(dto.parameters, undefined, 2);
	}

	private toolResultToIO(toolResult: IToolResult): IToolResultInputOutputDetails['output'] {
		return toolResult.content.map(part => {
			if (part.kind === 'text') {
				return { type: 'embed', isText: true, value: part.value };
			} else if (part.kind === 'promptTsx') {
				return { type: 'embed', isText: true, value: stringifyPromptTsxPart(part) };
			} else if (part.kind === 'data') {
				return { type: 'embed', value: encodeBase64(part.value.data), mimeType: part.value.mimeType };
			} else {
				assertNever(part);
			}
		});
	}

	/**
	 * Returns true if enterprise policy has explicitly disabled the global auto-approve setting.
	 * When this is the case, Bypass Approvals and Autopilot permission levels should not auto-approve tools.
	 */
	private _isAutoApprovePolicyRestricted(): boolean {
		const inspected = this._configurationService.inspect<boolean>(ChatConfiguration.GlobalAutoApprove);
		return inspected.policyValue === false;
	}

	/**
	 * Returns true if the session's current (live) permission picker level is auto-approve.
	 * This checks the widget's current state, not what was stamped on the request,
	 * so switching to Autopilot mid-session takes effect immediately.
	 */
	private _isSessionLiveAutoApproveLevel(chatSessionResource: URI): boolean {
		const widget = this._chatWidgetService.getWidgetBySessionResource(chatSessionResource)
			?? this._chatWidgetService.lastFocusedWidget;
		return !!widget && isAutoApproveLevel(widget.input.currentModeInfo.permissionLevel);
	}

	/**
	 * True if the session is in an auto-approve level (Auto-Approve / Autopilot),
	 * via either the last request's stamped level or the live picker level.
	 */
	private _isSessionInAutoApproveLevel(chatSessionResource: URI | undefined): boolean {
		if (!chatSessionResource) {
			return false;
		}
		const model = this._chatService.getSession(chatSessionResource);
		const request = model?.getRequests().at(-1);
		return isAutoApproveLevel(request?.modeInfo?.permissionLevel) || this._isSessionLiveAutoApproveLevel(chatSessionResource);
	}

	/**
	 * True if the session's live permission picker level is Autopilot. Like
	 * {@link _isSessionLiveAutoApproveLevel}, but excludes plain Auto-Approve.
	 */
	private _isSessionLiveAutopilotLevel(chatSessionResource: URI): boolean {
		const widget = this._chatWidgetService.getWidgetBySessionResource(chatSessionResource)
			?? this._chatWidgetService.lastFocusedWidget;
		return !!widget && isAutopilotLevel(widget.input.currentModeInfo.permissionLevel);
	}

	/**
	 * True if the session is at the Autopilot level (not plain Auto-Approve), via either the last
	 * request's stamped level or the live picker level.
	 */
	private _isSessionInAutopilotLevel(chatSessionResource: URI | undefined): boolean {
		if (!chatSessionResource) {
			return false;
		}
		const model = this._chatService.getSession(chatSessionResource);
		const request = model?.getRequests().at(-1);
		return isAutopilotLevel(request?.modeInfo?.permissionLevel) || this._isSessionLiveAutopilotLevel(chatSessionResource);
	}

	private getEligibleForAutoApprovalSpecialCase(toolData: IToolData): string | undefined {
		if (toolData.id === 'vscode_fetchWebPage_internal') {
			return 'fetch';
		}
		return undefined;
	}

	private isToolEligibleForAutoApproval(toolData: IToolData): boolean {
		const fullReferenceName = this.getEligibleForAutoApprovalSpecialCase(toolData) ?? getToolFullReferenceName(toolData);
		if (toolData.id === 'copilot_fetchWebPage') {
			// Special case, this fetch will call an internal tool 'vscode_fetchWebPage_internal'
			return true;
		}
		if (toolData.id === CopilotConnectorToolId.Suggest) {
			// Connecting needs the user's own choice on the card and is never auto-approved, so restricting
			// auto-approval would only add a generic prompt to the calls that show no card.
			return true;
		}
		if (toolIdsThatCannotBeAutoApproved.has(toolData.id)) {
			return false;
		}
		const eligibilityConfig = this._configurationService.getValue<Record<string, boolean>>(ChatConfiguration.EligibleForAutoApproval);
		if (eligibilityConfig && typeof eligibilityConfig === 'object' && fullReferenceName) {
			// Direct match
			if (Object.prototype.hasOwnProperty.call(eligibilityConfig, fullReferenceName)) {
				return eligibilityConfig[fullReferenceName];
			}
			// The setting suggests unqualified names, but extension tools are qualified by their
			// extension id. Only honor a restriction, so a short name never widens auto-approval.
			if (toolData.source.type === 'extension' && toolData.toolReferenceName && eligibilityConfig[toolData.toolReferenceName] === false) {
				return false;
			}
			// Back compat with legacy names
			if (toolData.legacyToolReferenceFullNames) {
				for (const legacyName of toolData.legacyToolReferenceFullNames) {
					// Check if the full legacy name is in the config
					if (Object.prototype.hasOwnProperty.call(eligibilityConfig, legacyName)) {
						return eligibilityConfig[legacyName];
					}
					// Some tools may be both renamed and namespaced from a toolset, eg: xxx/yyy -> yyy
					if (legacyName.includes('/')) {
						const trimmedLegacyName = legacyName.split('/').pop();
						if (trimmedLegacyName && Object.prototype.hasOwnProperty.call(eligibilityConfig, trimmedLegacyName)) {
							return eligibilityConfig[trimmedLegacyName];
						}
					}
				}
			}
		}
		return true;
	}

	/**
	 * Waits until the tool call is confirmed or denied. When the user saves an approval for it, other
	 * calls waiting in the same session are confirmed too if that approval covers them.
	 */
	private async _awaitConfirmation(pending: IPendingConfirmation, token: CancellationToken): Promise<ConfirmedReason> {
		this._pendingConfirmations.add(pending);
		let reason: ConfirmedReason;
		try {
			reason = await IChatToolInvocation.awaitConfirmation(pending.invocation, token);
		} finally {
			this._pendingConfirmations.delete(pending);
		}

		if (reason.type === ToolConfirmKind.UserAction && reason.savedApproval) {
			this._confirmPendingWithSavedApproval(pending);
		}
		return reason;
	}

	/**
	 * Confirms the calls waiting in the session that a saved approval now covers, such as after the
	 * user chose "Allow in this Session" for one of several parallel calls. Saved approvals are
	 * shared between sessions, so calls that one covers in other sessions are only marked. Otherwise
	 * an unrelated approval there would confirm them later.
	 */
	private _confirmPendingWithSavedApproval(approved: IPendingConfirmation): void {
		for (const pending of [...this._pendingConfirmations]) {
			const { invocation, tool, dto, confirmationMessages } = pending;

			// Keep asking when this call needs an explicit choice, e.g. because a hook asked for it, or
			// when the user edited the input, since the approval may not cover what they typed. Terminal
			// commands have their own approval rules, which are evaluated per command.
			if (confirmationMessages.allowAutoConfirm === false
				|| toolIdsThatAlwaysRequireConfirmation.has(tool.id)
				|| !this.isToolEligibleForAutoApproval(tool)
				|| invocation.toolSpecificData?.kind === 'terminal'
				|| (invocation.toolSpecificData?.kind === 'input' && invocation.toolSpecificData.userEdited)
			) {
				continue;
			}

			const reason = this._confirmationService.getPreConfirmAction({
				toolId: tool.id,
				source: tool.source,
				parameters: dto.parameters,
				chatSessionResource: dto.context?.sessionResource,
				workingDirectory: dto.context?.workingDirectory,
				combination: this._getApproveCombination(confirmationMessages),
				externalReadTarget: confirmationMessages.externalReadTarget,
			});
			if (!reason) {
				continue;
			}

			if (!isEqual(dto.context?.sessionResource, approved.dto.context?.sessionResource)) {
				pending.approvedInOtherSession = true;
			} else if (!pending.approvedInOtherSession || tool.id === approved.tool.id) {
				IChatToolInvocation.confirmWith(invocation, reason);
			}
		}
	}

	private _getApproveCombination(confirmationMessages: IToolConfirmationMessages | undefined): { label: string; key: string } | undefined {
		const approveCombination = confirmationMessages?.approveCombination;
		return approveCombination && {
			label: typeof approveCombination.label === 'string' ? approveCombination.label : approveCombination.label.value,
			key: approveCombination.key,
		};
	}

	private async shouldAutoConfirm(toolId: string, runsInWorkspace: boolean | undefined, source: ToolDataSource, parameters: unknown, chatSessionResource: URI | undefined, chatRequestId: string | undefined, combination?: { label: string; key: string }, workingDirectory?: URI, externalReadTarget?: IExternalReadTarget): Promise<ConfirmedReason | undefined> {
		const tool = this._tools.get(toolId);
		if (!tool) {
			return undefined;
		}

		if (toolIdsThatAlwaysRequireConfirmation.has(tool.data.id)) {
			return undefined;
		}

		// Bypass confirmation under Auto-Approve / Autopilot, unless enterprise
		// policy disables global auto-approve.
		if (chatSessionResource && !this._isAutoApprovePolicyRestricted() && this._isSessionInAutoApproveLevel(chatSessionResource)) {
			// CLI sessions still need their multi-option dialogs (e.g. uncommitted changes).
			if (!(toolIdsThatCannotBeAutoApproved.has(tool.data.id) && getChatSessionType(chatSessionResource) !== localChatSessionType)) {
				return { type: ToolConfirmKind.ConfirmationNotNeeded, reason: autoApproveAllReason };
			}
		}

		if (!this.isToolEligibleForAutoApproval(tool.data)) {
			return undefined;
		}

		const reason = this._confirmationService.getPreConfirmAction({ toolId, source, parameters, chatSessionResource, workingDirectory, combination, externalReadTarget });
		if (reason) {
			return reason;
		}

		const config = this._configurationService.inspect<boolean | Record<string, boolean>>(ChatConfiguration.GlobalAutoApprove, { includeFilteredWorkspaceSettings: false });

		// If we know the tool runs at a global level, only consider the global config.
		// If we know the tool runs at a workspace level, use those specific settings when appropriate.
		let value = config.value ?? config.defaultValue;
		if (typeof runsInWorkspace === 'boolean') {
			value = config.userLocalValue ?? config.applicationValue;
			if (runsInWorkspace) {
				value = config.workspaceValue ?? config.workspaceFolderValue ?? config.userRemoteValue ?? value;
			}
		}

		const autoConfirm = value === true || (typeof value === 'object' && value.hasOwnProperty(toolId) && value[toolId] === true);
		if (autoConfirm) {
			if (await this._checkGlobalAutoApprove()) {
				return { type: ToolConfirmKind.Setting, id: ChatConfiguration.GlobalAutoApprove };
			}
		}

		return undefined;
	}

	private async shouldAutoConfirmPostExecution(toolId: string, runsInWorkspace: boolean | undefined, source: ToolDataSource, parameters: unknown, chatSessionResource: URI | undefined, chatRequestId: string | undefined, workingDirectory?: URI): Promise<ConfirmedReason | undefined> {
		// Bypass post-execution confirmation under Auto-Approve / Autopilot,
		// unless enterprise policy disables global auto-approve.
		const sessionAutoApprove = chatSessionResource && !this._isAutoApprovePolicyRestricted() && this._isSessionInAutoApproveLevel(chatSessionResource);
		if (sessionAutoApprove) {
			if (!(toolIdsThatCannotBeAutoApproved.has(toolId) && getChatSessionType(chatSessionResource!) !== localChatSessionType)) {
				return { type: ToolConfirmKind.ConfirmationNotNeeded, reason: autoApproveAllReason };
			}
		}

		// Don't show the YOLO opt-in dialog under autopilot: this runs after the
		// tool result is already back in the agent loop, so it can't block anything.
		if (this._configurationService.getValue<boolean>(ChatConfiguration.GlobalAutoApprove) && !sessionAutoApprove && await this._checkGlobalAutoApprove()) {
			return { type: ToolConfirmKind.Setting, id: ChatConfiguration.GlobalAutoApprove };
		}

		return this._confirmationService.getPostConfirmAction({ toolId, source, parameters, chatSessionResource, workingDirectory });
	}

	private async _checkGlobalAutoApprove(): Promise<boolean> {
		const optedIn = this._storageService.getBoolean(AutoApproveStorageKeys.GlobalAutoApproveOptIn, StorageScope.APPLICATION, false);
		if (optedIn) {
			return true;
		}

		if (this._contextKeyService.getContextKeyValue(SkipAutoApproveConfirmationKey) === true) {
			return true;
		}

		if (this._pendingGlobalAutoApproveCheck) {
			return this._pendingGlobalAutoApproveCheck;
		}

		this._pendingGlobalAutoApproveCheck = this._doCheckGlobalAutoApprove();
		try {
			return await this._pendingGlobalAutoApproveCheck;
		} finally {
			this._pendingGlobalAutoApproveCheck = undefined;
		}
	}

	private async _doCheckGlobalAutoApprove(): Promise<boolean> {
		const store = new DisposableStore();
		try {
			// Dismiss the dialog automatically if another window stores the
			// opt-in flag, avoiding duplicate approval prompts.
			const cts = new CancellationTokenSource();
			store.add(cts);
			store.add(this._storageService.onDidChangeValue(StorageScope.APPLICATION, AutoApproveStorageKeys.GlobalAutoApproveOptIn, store)(() => {
				if (this._storageService.getBoolean(AutoApproveStorageKeys.GlobalAutoApproveOptIn, StorageScope.APPLICATION, false)) {
					cts.cancel();
				}
			}));

			const promptResult = await this._dialogService.prompt({
				type: Severity.Warning,
				message: localize('autoApprove2.title', 'Enable global auto approve?'),
				buttons: [
					{
						label: localize('autoApprove2.button.enable', 'Enable'),
						run: () => true
					},
					{
						label: localize('autoApprove2.button.disable', 'Disable'),
						run: () => false
					},
				],
				custom: {
					icon: Codicon.warning,
					markdownDetails: [{
						markdown: new MarkdownString(globalAutoApproveDescription.value, { isTrusted: { enabledCommands: ['workbench.action.openSettings'] } }),
					}],
				},
				token: cts.token,
			});

			// If cancelled by cross-window approval, treat as approved
			if (cts.token.isCancellationRequested) {
				return true;
			}

			if (promptResult.result !== true) {
				await this._configurationService.updateValue(ChatConfiguration.GlobalAutoApprove, false);
				return false;
			}

			this._storageService.store(AutoApproveStorageKeys.GlobalAutoApproveOptIn, true, StorageScope.APPLICATION, StorageTarget.USER);
			return true;
		} finally {
			store.dispose();
		}
	}

	private cleanupCallDisposables(requestId: string | undefined, store: DisposableStore): void {
		if (requestId) {
			const disposables = this._callsByRequestId.get(requestId);
			if (disposables) {
				const index = disposables.findIndex(d => d.store === store);
				if (index > -1) {
					disposables.splice(index, 1);
				}
				if (disposables.length === 0) {
					this._callsByRequestId.delete(requestId);
				}
			}
		}

		store.dispose();
	}

	cancelToolCallsForRequest(requestId: string): void {
		const calls = this._callsByRequestId.get(requestId);
		if (calls) {
			calls.forEach(call => call.store.dispose());
			this._callsByRequestId.delete(requestId);
		}

		// Clean up any pending tool calls that belong to this request
		for (const [toolCallId, { invocation }] of this._pendingToolCalls) {
			if (invocation.chatRequestId === requestId) {
				this._pendingToolCalls.delete(toolCallId);
			}
		}
	}

	private static readonly githubMCPServerAliases = ['github/github-mcp-server', 'io.github.github/github-mcp-server', 'github-mcp-server'];
	private static readonly playwrightMCPServerAliases = ['microsoft/playwright-mcp', 'com.microsoft/playwright-mcp'];

	private *getToolSetAliases(toolSet: ToolSet, fullReferenceName: string): Iterable<string> {
		if (fullReferenceName !== toolSet.referenceName) {
			yield toolSet.referenceName; // tool set name without '/*'
		}
		if (toolSet.legacyFullNames) {
			yield* toolSet.legacyFullNames;
		}
		switch (toolSet.referenceName) {
			case 'github':
				for (const alias of LanguageModelToolsService.githubMCPServerAliases) {
					yield alias + '/*';
				}
				break;
			case 'playwright':
				for (const alias of LanguageModelToolsService.playwrightMCPServerAliases) {
					yield alias + '/*';
				}
				break;
			case SpecedToolAliases.execute: // 'execute'
				yield 'shell'; // legacy alias
				break;
			case SpecedToolAliases.agent: // 'agent'
				yield VSCodeToolReference.runSubagent; // prefer the tool set over th old tool name
				yield 'custom-agent'; // legacy alias
				break;
		}
	}

	private * getToolAliases(toolSet: IToolData, fullReferenceName: string): Iterable<string> {
		const referenceName = toolSet.toolReferenceName ?? toolSet.displayName;
		if (fullReferenceName !== referenceName && referenceName !== VSCodeToolReference.runSubagent) {
			yield referenceName; // simple name, without toolset name
		}
		if (toolSet.legacyToolReferenceFullNames) {
			for (const legacyName of toolSet.legacyToolReferenceFullNames) {
				yield legacyName;
				const lastSlashIndex = legacyName.lastIndexOf('/');
				if (lastSlashIndex !== -1) {
					yield legacyName.substring(lastSlashIndex + 1); // it was also known under the simple name
				}
			}
		}
		const slashIndex = fullReferenceName.lastIndexOf('/');
		if (slashIndex !== -1) {
			switch (fullReferenceName.substring(0, slashIndex)) {
				case 'github':
					for (const alias of LanguageModelToolsService.githubMCPServerAliases) {
						yield alias + fullReferenceName.substring(slashIndex);
					}
					break;
				case 'playwright':
					for (const alias of LanguageModelToolsService.playwrightMCPServerAliases) {
						yield alias + fullReferenceName.substring(slashIndex);
					}
					break;
			}
		}
	}

	/**
	 * Create a map that contains all tools and toolsets with their enablement state.
	 * @param fullReferenceNames Enabled tool or toolset full reference names, or `['*']` to enable all available tools.
	 * @returns A map of tool or toolset instances to their enablement state.
	 */
	toToolAndToolSetEnablementMap(fullReferenceNames: readonly string[], model: ILanguageModelChatMetadata | undefined): ToolAndToolSetEnablementMap {
		const toolOrToolSetNames = new Set(fullReferenceNames);
		const enableAll = toolOrToolSetNames.has('*');
		const result = new Map<IToolSet | IToolData, boolean>();
		for (const [tool, fullReferenceName] of this.toolsWithFullReferenceName.get()) {
			if (isToolSet(tool)) {
				const enabled = enableAll || toolOrToolSetNames.has(fullReferenceName) || Iterable.some(this.getToolSetAliases(tool, fullReferenceName), name => toolOrToolSetNames.has(name));
				const scoped = model ? new ToolSetForModel(tool, model) : tool;
				result.set(scoped, enabled);
				if (enabled) {
					for (const memberTool of scoped.getTools()) {
						result.set(memberTool, true);
					}
				}
			} else {
				if (!this.isToolEnabledForModel(tool, model)) {
					continue;
				}

				if (!result.has(tool)) { // already set via an enabled toolset
					const enabled = enableAll || toolOrToolSetNames.has(fullReferenceName)
						|| Iterable.some(this.getToolAliases(tool, fullReferenceName), name => toolOrToolSetNames.has(name))
						|| !!tool.legacyToolReferenceFullNames?.some(toolFullName => {
							// enable tool if just the legacy tool set name is present
							const index = toolFullName.lastIndexOf('/');
							return index !== -1 && toolOrToolSetNames.has(toolFullName.substring(0, index));
						});
					result.set(tool, enabled);
				}
			}
		}

		// also add all user tool sets (not part of the prompt referencable tools)
		for (const toolSet of this._toolSets) {
			if (toolSet.source.type === 'user') {
				const enabled = Iterable.every(toolSet.getTools(), t => result.get(t) === true);
				result.set(toolSet, enabled);
			}
		}
		return ToolAndToolSetEnablementMap.fromMap(result);
	}

	toFullReferenceNames(map: ToolAndToolSetEnablementMap): string[] {
		const result: string[] = [];
		const toolsCoveredByEnabledToolSet = new Set<IToolData>();

		// compare by id as toolset instances may be different (e.g. ToolSetForModel)
		const enabledToolSetIds = new Set<string>();
		const enabledToolIds = new Set<string>();
		for (const [tool, enabled] of map) {
			if (enabled) {
				if (isToolSet(tool)) {
					enabledToolSetIds.add(tool.id);
				} else {
					enabledToolIds.add(tool.id);
				}
			}
		}
		for (const [tool, fullReferenceName] of this.toolsWithFullReferenceName.get()) {
			if (isToolSet(tool)) {
				if (enabledToolSetIds.has(tool.id)) {
					result.push(fullReferenceName);
					for (const memberTool of tool.getTools()) {
						toolsCoveredByEnabledToolSet.add(memberTool);
					}
				}
			} else {
				if (enabledToolIds.has(tool.id) && !toolsCoveredByEnabledToolSet.has(tool)) {
					result.push(fullReferenceName);
				}
			}
		}
		return result;
	}

	toToolReferences(variableReferences: readonly IVariableReference[]): ChatRequestToolReferenceEntry[] {
		const toolsOrToolSetByName = new Map<string, ToolSet | IToolData>();
		for (const [tool, fullReferenceName] of this.toolsWithFullReferenceName.get()) {
			toolsOrToolSetByName.set(fullReferenceName, tool);
		}

		const result: ChatRequestToolReferenceEntry[] = [];
		for (const ref of variableReferences) {
			const toolOrToolSet = toolsOrToolSetByName.get(ref.name);
			if (toolOrToolSet) {
				if (isToolSet(toolOrToolSet)) {
					result.push(toToolSetVariableEntry(toolOrToolSet, ref.range));
				} else {
					result.push(toToolVariableEntry(toolOrToolSet, ref.range));
				}
			}
		}
		return result;
	}


	private readonly _toolSets = new ObservableSet<ToolSet>();

	readonly toolSets: IObservable<Iterable<ToolSet>> = derived(this, reader => {
		const allToolSets = Array.from(this._toolSets.observable.read(reader));
		return allToolSets.filter(toolSet => this.isPermitted(toolSet, reader));
	});

	getToolSetsForModel(model: ILanguageModelChatMetadata | undefined, reader?: IReader): Iterable<IToolSet> {
		if (!model) {
			return this.toolSets.read(reader);
		}

		return Iterable.map(this.toolSets.read(reader), ts => new ToolSetForModel(ts, model, toolData => this.isToolEnabledForModel(toolData, model)));
	}

	getToolSet(id: string): ToolSet | undefined {
		for (const toolSet of this._toolSets) {
			if (toolSet.id === id) {
				return toolSet;
			}
		}
		return undefined;
	}

	getToolSetByName(name: string): ToolSet | undefined {
		for (const toolSet of this._toolSets) {
			if (toolSet.referenceName === name) {
				return toolSet;
			}
		}
		return undefined;
	}

	getSpecedToolSetName(referenceName: string): string {
		if (LanguageModelToolsService.githubMCPServerAliases.includes(referenceName)) {
			return 'github';
		}
		if (LanguageModelToolsService.playwrightMCPServerAliases.includes(referenceName)) {
			return 'playwright';
		}
		return referenceName;
	}

	createToolSet(source: ToolDataSource, id: string, referenceName: string, options?: { icon?: ThemeIcon; description?: string; detail?: string; legacyFullNames?: string[]; deprecated?: boolean; hiddenInToolsPicker?: boolean }): ToolSet & IDisposable {

		const that = this;

		referenceName = this.getSpecedToolSetName(referenceName);

		const result = new class extends ToolSet implements IDisposable {
			override getTools(reader?: IReader): Iterable<IToolData> {
				return Iterable.filter(super.getTools(reader), tool => that.isAllowedByPolicy(tool, reader));
			}

			dispose(): void {
				if (that._toolSets.has(result)) {
					this._tools.clear();
					that._toolSets.delete(result);
				}

			}
		}(id, referenceName, options?.icon ?? Codicon.tools, source, options?.description, options?.detail, options?.legacyFullNames, options?.deprecated, options?.hiddenInToolsPicker, this._contextKeyService);

		this._toolSets.add(result);
		return result;
	}

	private readonly allToolsIncludingDisableObs = observableFromEventOpts<readonly IToolData[], void>(
		{ equalsFn: arrayEqualsC() },
		this.onDidChangeTools,
		() => Array.from(this.getAllToolsIncludingDisabled()),
	);

	private readonly toolsWithFullReferenceName = derived<[IToolData | ToolSet, string][]>(reader => {
		const result: [IToolData | ToolSet, string][] = [];
		const coveredByToolSets = new Set<IToolData>();
		for (const toolSet of this.toolSets.read(reader)) {
			if (toolSet.source.type !== 'user') {
				result.push([toolSet, getToolSetFullReferenceName(toolSet)]);
				for (const tool of toolSet.getTools(reader)) {
					result.push([tool, getToolFullReferenceName(tool, toolSet)]);
					coveredByToolSets.add(tool);
				}
			}
		}
		for (const tool of this.allToolsIncludingDisableObs.read(reader)) {
			// todo@connor4312/aeschil: this effectively hides model-specific tools
			// for prompt referencing. Should we eventually enable this? (If so how?)
			if (tool.when && !this._contextKeyService.contextMatchesRules(tool.when)) {
				continue;
			}

			if (tool.canBeReferencedInPrompt && !coveredByToolSets.has(tool) && this.isPermitted(tool, reader)) {
				result.push([tool, getToolFullReferenceName(tool)]);
			}
		}
		return result;
	});

	* getFullReferenceNames(): Iterable<string> {
		for (const [, fullReferenceName] of this.toolsWithFullReferenceName.get()) {
			yield fullReferenceName;
		}
	}

	getDeprecatedFullReferenceNames(): Map<string, Set<string>> {
		const result = new Map<string, Set<string>>();
		const knownToolSetNames = new Set<string>();
		const add = (name: string, fullReferenceName: string) => {
			if (name !== fullReferenceName) {
				if (!result.has(name)) {
					result.set(name, new Set<string>());
				}
				result.get(name)!.add(fullReferenceName);
			}
		};

		for (const [tool, _] of this.toolsWithFullReferenceName.get()) {
			if (isToolSet(tool)) {
				knownToolSetNames.add(tool.referenceName);
				if (tool.legacyFullNames) {
					for (const legacyName of tool.legacyFullNames) {
						knownToolSetNames.add(legacyName);
					}
				}
			}
		}

		for (const [tool, fullReferenceName] of this.toolsWithFullReferenceName.get()) {
			if (isToolSet(tool)) {
				for (const alias of this.getToolSetAliases(tool, fullReferenceName)) {
					add(alias, fullReferenceName);
				}
			} else {
				for (const alias of this.getToolAliases(tool, fullReferenceName)) {
					add(alias, fullReferenceName);
				}
				if (tool.legacyToolReferenceFullNames) {
					// If the tool is in a toolset (fullReferenceName has a '/'), also add the
					// namespaced form of legacy names (e.g. 'vscode/oldName' → 'vscode/newName')
					const slashIndex = fullReferenceName.lastIndexOf('/');
					const toolSetPrefix = slashIndex !== -1 ? fullReferenceName.substring(0, slashIndex + 1) : undefined;

					for (const legacyName of tool.legacyToolReferenceFullNames) {
						if (toolSetPrefix && !legacyName.includes('/')) {
							add(toolSetPrefix + legacyName, fullReferenceName);
						}
						// for any 'orphaned' toolsets (toolsets that no longer exist and
						// do not have an explicit legacy mapping), we should
						// just point them to the list of tools directly
						if (legacyName.includes('/')) {
							const toolSetFullName = legacyName.substring(0, legacyName.lastIndexOf('/'));
							if (!knownToolSetNames.has(toolSetFullName)) {
								add(toolSetFullName, fullReferenceName);
							}
						}
					}
				}
			}
		}
		return result;
	}

	getToolByFullReferenceName(fullReferenceName: string): IToolData | ToolSet | undefined {
		for (const [tool, toolFullReferenceName] of this.toolsWithFullReferenceName.get()) {
			if (fullReferenceName === toolFullReferenceName) {
				return tool;
			}
			const aliases = isToolSet(tool) ? this.getToolSetAliases(tool, toolFullReferenceName) : this.getToolAliases(tool, toolFullReferenceName);
			if (Iterable.some(aliases, alias => fullReferenceName === alias)) {
				return tool;
			}
		}
		return undefined;
	}

	getFullReferenceName(tool: IToolData | IToolSet, toolSet?: IToolSet): string {
		return this.createFullReferenceNameResolver()(tool, toolSet);
	}

	createFullReferenceNameResolver(): (tool: IToolData | IToolSet, toolSet?: IToolSet) => string {
		const fullReferenceNames = new Map<IToolData | IToolSet, string>();
		for (const [item, toolFullReferenceName] of this.toolsWithFullReferenceName.get()) {
			// A tool in several tool sets is named after the first one.
			if (!fullReferenceNames.has(item)) {
				fullReferenceNames.set(item, toolFullReferenceName);
			}
		}

		return (tool, toolSet) => fullReferenceNames.get(tool) ?? (isToolSet(tool) ? getToolSetFullReferenceName(tool) : getToolFullReferenceName(tool, toolSet));
	}

	getFullReferenceNameMap(): Map<IToolData | IToolSet, string> {
		const result = new Map<IToolData | IToolSet, string>();
		for (const [item, toolFullReferenceName] of this.toolsWithFullReferenceName.get()) {
			result.set(item, toolFullReferenceName);
		}
		return result;
	}
}

function getToolFullReferenceName(tool: IToolData, toolSet?: IToolSet) {
	const toolName = tool.toolReferenceName ?? tool.displayName;
	if (toolSet) {
		return `${toolSet.referenceName}/${toolName}`;
	} else if (tool.source.type === 'extension') {
		return `${tool.source.extensionId.value.toLowerCase()}/${toolName}`;
	}
	return toolName;
}

function getToolSetFullReferenceName(toolSet: IToolSet) {
	if (toolSet.source.type === 'mcp') {
		return `${toolSet.referenceName}/*`;
	}
	return toolSet.referenceName;
}


type ToolApprovalEvent = LanguageModelToolTelemetryData & {
	confirmKind: string;
	requestId: string | undefined;
	settingId: string | undefined;
	lmServiceScope: string | undefined;
	customButtonKind: string | undefined;
	confirmationNotNeededReason: string | undefined;
	sandboxWrapped: boolean | undefined;
	requestUnsandboxedExecution: boolean | undefined;
};

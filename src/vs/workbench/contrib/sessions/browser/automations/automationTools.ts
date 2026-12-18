/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout, raceCancellation } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Disposable, IDisposable } from '../../../../../base/common/lifecycle.js';
import { LRUCache } from '../../../../../base/common/map.js';
import { derived, observableSignalFromEvent, waitForState } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { getComparisonKey, isEqual } from '../../../../../base/common/resources.js';
import { localize } from '../../../../../nls.js';
import { supportsLegacyAutomationSessionConfig } from '../../../../../platform/agentHost/common/automationConfig.js';
import { ConfirmationOptionKind } from '../../../../../platform/agentHost/common/state/protocol/channels-chat/state.js';
import { getAutomationDisableConditionsError, getAutomationAfterDate, isAutomationDisableConditions, isAutomationAfterDateExpired } from '../../../../../platform/agentHost/common/automationDisableConditions.js';
import { type AutomationAfterDateCondition } from '../../../../../platform/agentHost/common/state/protocol/channels-automation/state.js';
import { validateAutomationRunAt } from '../../../../../platform/agentHost/common/automationRequest.js';
import { AutomationClientToolName } from '../../../../../platform/agentHost/common/vscodeClientToolNames.js';
import { SessionConfigKey } from '../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { ChatAIDisabledSettingId } from '../../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IManagedSettingsService } from '../../../../../platform/policy/common/copilotManagedSettings.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { isApprovalLevelDisabledByKnownPolicy } from '../../../chat/common/agentHostConfigPolicy.js';
import { AutomationInterval, AutomationTarget, AutomationWorkspaceIsolation, IAutomationDescriptor, IAutomationRun, IAutomationSchedule, IAutomationSessionTemplate, isAutomationModelConfiguration } from '../../../chat/common/automations/automation.js';
import { IAutomationRunDispatch, IAutomationRunner, IAutomationRunOperation } from '../../../chat/common/automations/automationRunner.js';
import { type AutomationCatalogueState, type AutomationMutationGuard, AutomationMutationUncertainError, AutomationToolCatalog, AutomationSessionTemplateAuthorityError, AutomationUnavailableError, assertAutomationTargetAuthority, ConfigureAutomationToolReferenceName, IAutomationProviderConfiguration, IAutomationService, ICreateAutomationOptions, IUpdateAutomationOptions, serializeAutomationEditableState } from '../../../chat/common/automations/automationService.js';
import { CHAT_AUTOMATIONS_ENABLED_SETTING } from '../../../chat/common/automations/automationsEnabled.js';
import { getAutomationCronValidationError } from '../../../chat/common/automations/schedule.js';
import { IChatAutomationConfiguredData } from '../../../chat/common/chatService/chatService.js';
import { maybeConfirmElevatedPermissionLevel } from '../../../chat/common/chatPermissionWarnings.js';
import { ChatConfiguration, ChatPermissionLevel, isChatPermissionLevel } from '../../../chat/common/constants.js';
import { CountTokensCallback, ILanguageModelToolsService, IPreparedToolInvocation, IToolData, IToolImpl, IToolInvocation, IToolInvocationPreparationContext, IToolResult, ToolDataSource, ToolProgress } from '../../../chat/common/tools/languageModelToolsService.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { IPendingScheduledChatRequest, IScheduledChatsService } from '../scheduledChatsService.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { IProviderSessionType, ISessionsManagementService } from '../../common/sessionsManagement.js';

export const ListAutomationsToolId = 'vscode_listAutomations';
export const ConfigureAutomationToolId = 'vscode_configureAutomation';
export const RunAutomationToolId = 'vscode_runAutomation';
export const DeleteAutomationToolId = 'vscode_deleteAutomation';

const automationToolWhen = ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.equals(`config.${CHAT_AUTOMATIONS_ENABLED_SETTING}`, true));
const deleteAutomationConfirmationId = 'delete';
const automationIntervals: readonly AutomationInterval[] = ['manual', 'once', 'hourly', 'daily', 'weekdays', 'weekly', 'cron'];
const automationIsolationKinds: readonly AutomationWorkspaceIsolation['kind'][] = ['default', 'folder', 'worktree'];
const chatPermissionLevels: readonly ChatPermissionLevel[] = [ChatPermissionLevel.Default, ChatPermissionLevel.Assisted, ChatPermissionLevel.AutoApprove, ChatPermissionLevel.Autopilot];
const MAX_SESSION_TEMPLATE_CONFIG_DEPTH = 32;
const MAX_SESSION_TEMPLATE_CONFIG_NODES = 10_000;
const MAX_SESSION_TEMPLATE_CONFIG_LENGTH = 65_536;
const uncertainAutomationRuns = new WeakMap<IAutomationProviderConfiguration, ReadonlyMap<string, string>>();

interface IAutomationToolOutput {
	readonly id: string;
	readonly name: string;
	readonly prompt: string;
	readonly schedule: IAutomationSchedule;
	readonly cloudTrigger?: IAutomationDescriptor['cloudTrigger'];
	readonly target:
	| {
		readonly kind: 'workspace';
		readonly folderUri: string;
		readonly providerId: string | null;
		readonly sessionTypeId: string | null;
		readonly isolation: AutomationWorkspaceIsolation;
	}
	| {
		readonly kind: 'quickChat';
		readonly providerId: string;
		readonly sessionTypeId: string;
	};
	readonly modelId?: string | null;
	readonly mode?: string | null;
	readonly permissionLevel?: string | null;
	readonly sessionTemplate?: IAutomationSessionTemplate;
	readonly disableConditions: NonNullable<IAutomationDescriptor['disableConditions']>;
	readonly enabled: boolean;
	readonly continueSession?: true;
	readonly createdAt: string;
	readonly updatedAt: string;
	readonly lastRunAt: string | null;
	readonly nextRunAt: string | null;
	readonly readOnlyReason?: string;
	readonly purpose?: IAutomationDescriptor['purpose'];
	readonly conversation?: { readonly sessionResource: string; readonly chatResource: string };
	readonly oneTimeRunId?: string;
	readonly oneTimeDispatchedAt?: string;
	readonly oneTimeDispatchRejectedAt?: string;
}

interface IAutomationListToolOutput extends IAutomationToolOutput {
	readonly availableOperations: readonly ('run' | 'update' | 'delete')[];
	readonly activeRun?: Pick<IAutomationRun, 'id' | 'status' | 'startedAt'>;
}

interface IAutomationProviderToolOutput {
	readonly providerId: string;
	readonly providerLabel: string;
	readonly state: AutomationCatalogueState;
	readonly historyState?: AutomationCatalogueState;
	readonly canCreateAutomation: boolean;
	readonly scheduling?: {
		readonly supportsOneTime: boolean;
		readonly supportsExistingChat: boolean;
		readonly canSchedule: boolean;
		readonly unavailableReason?: string;
		readonly currentTime: string;
		readonly timeZone: string;
	};
	readonly pendingScheduledRequests?: readonly (Omit<IPendingScheduledChatRequest, 'conversation'> & { readonly conversation?: IAutomationToolOutput['conversation'] })[];
	readonly configuration?: Pick<IAutomationProviderConfiguration, 'sessionTypes' | 'description' | 'timeZone' | 'targetChangeDisabledReason'> & { readonly tools: AutomationToolCatalog };
	readonly unavailableReason?: string;
	readonly automations: readonly IAutomationListToolOutput[];
}

type IAutomationProposal =
	| {
		readonly kind: 'create';
		readonly existing: undefined;
		readonly initialValues: ICreateAutomationOptions;
		readonly validateTargetAvailability: boolean;
		readonly captureSession?: ISession;
	}
	| {
		readonly kind: 'update';
		readonly existing: IAutomationDescriptor;
		readonly initialValues: IUpdateAutomationOptions;
		readonly validateTargetAvailability: boolean;
	};

class AutomationToolInputError extends Error { }

/** The calling conversation or session is named but not (yet) known to any provider, as while providers still list their sessions. */
class AutomationContextUnresolvedError extends AutomationToolInputError { }

class AutomationToolMutationBlockedError extends Error {
	constructor(readonly result: IToolResult) {
		super('Automation mutation blocked');
	}
}

export class ListAutomationsTool implements IToolImpl {

	constructor(
		@IAutomationService private readonly automationService: IAutomationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ISessionsProvidersService private readonly sessionsProvidersService: ISessionsProvidersService,
		@IScheduledChatsService private readonly scheduledChatsService: IScheduledChatsService,
	) { }

	getToolData(): IToolData {
		return {
			id: ListAutomationsToolId,
			toolReferenceName: AutomationClientToolName.List,
			canBeReferencedInPrompt: false,
			icon: Codicon.calendar,
			displayName: localize('automation.tool.list.displayName', "List Automations"),
			userDescription: localize('automation.tool.list.userDescription', "List scheduled agent automations"),
			modelDescription: 'List enabled Automation providers and their currently visible automations, including end dates in disableConditions. Use this before configuring or running an automation to obtain stable IDs, provider configuration, canCreateAutomation, and availableOperations. For one-time requests, check scheduling.canSchedule and supportsExistingChat, and use currentTime and timeZone to resolve the requested instant. pendingScheduledRequests are unresolved handoffs, not failed creations; do not recreate them. A provider\'s state applies only to that provider and never makes automations from another provider unavailable. When a provider is "ready", its automations array is complete for its known repositories; otherwise it may be incomplete, including when empty. Cloud discovery is not account-wide. This tool refreshes cloud definitions and requests the provider tool catalog without changing saved automations. activeRun reports a known active run; historyState, when available, reports history readiness separately from definition readiness. A missing activeRun does not prove an uncertain request failed or is safe to repeat. Only a ready tool catalog supplies selectable tool IDs; loading or error is not an empty catalog. List again after loading completes or to retry a catalog error.',
			source: ToolDataSource.Internal,
			when: automationToolWhen,
			runsInWorkspace: false,
			inputSchema: {
				type: 'object',
				properties: {},
				additionalProperties: false,
			},
		};
	}

	async prepareToolInvocation(_context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		return {
			invocationMessage: localize('automation.tool.list.invocationMessage', "Reading automations"),
			pastTenseMessage: localize('automation.tool.list.pastTenseMessage', "Read automations"),
		};
	}

	async invoke(_invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		if (!isAutomationsEnabled(this.configurationService)) {
			return automationToolError('Automations are disabled.');
		}
		if (token.isCancellationRequested) {
			return automationListCancelled();
		}

		const providerResults = await Promise.all(this.sessionsProvidersService.getProviders().map(async (provider): Promise<IAutomationProviderToolOutput[]> => {
			const store = provider.automations;
			if (!store || store.enabled?.get() === false || token.isCancellationRequested) {
				return [];
			}
			const configuration = store.configuration;
			let tools: AutomationToolCatalog | undefined;
			let refreshError: string | undefined;
			if (configuration) {
				const uncertainRuns = uncertainAutomationRuns.get(configuration);
				try {
					await raceCancellation(store.refresh?.() ?? Promise.resolve(), token);
					if (!token.isCancellationRequested && store.historyState?.get() === 'ready' && uncertainAutomationRuns.get(configuration) === uncertainRuns) {
						uncertainAutomationRuns.delete(configuration);
					}
				} catch (error) {
					refreshError = error instanceof Error ? error.message : String(error);
				}
				if (token.isCancellationRequested || store.enabled?.get() === false || !isAutomationsEnabled(this.configurationService)) {
					return [];
				}
				tools = configuration.tools.get();
				configuration.loadTools();
			}
			if (store.enabled?.get() === false) {
				return [];
			}
			const state = store.catalogueState.get();
			const unavailableReason = (state !== 'ready' ? refreshError : undefined) ?? store.unavailableReason?.get();
			const historyState = store.historyState?.get();
			const supportsOneTime = store.supportsOneTimeAutomation?.get();
			const pending = this.scheduledChatsService.getPendingRequests().filter(request => request.providerId === provider.id);
			const canSchedule = this.scheduledChatsService.enabled.get() && store.canCreateAutomation.get() && supportsOneTime === true;
			return [{
				providerId: provider.id,
				providerLabel: provider.label,
				state,
				...(historyState !== undefined ? { historyState } : {}),
				canCreateAutomation: store.canCreateAutomation.get(),
				...(supportsOneTime !== undefined ? {
					scheduling: {
						supportsOneTime, supportsExistingChat: store.supportsExistingChatAutomation?.get() === true,
						canSchedule, currentTime: new Date().toISOString(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
						...(!canSchedule ? {
							unavailableReason: !supportsOneTime ? 'This provider does not support one-time requests.'
								: !this.scheduledChatsService.enabled.get() ? 'Send Later is disabled.' : unavailableReason ?? 'The provider is not ready to schedule requests.'
						} : {}),
					},
				} : {}),
				...(pending.length ? { pendingScheduledRequests: pending.map(request => ({ ...request, conversation: serializeConversation(request.conversation) })) } : {}),
				...(configuration && tools ? {
					configuration: {
						sessionTypes: configuration.sessionTypes,
						description: configuration.description,
						timeZone: configuration.timeZone,
						targetChangeDisabledReason: configuration.targetChangeDisabledReason,
						tools,
					}
				} : {}),
				...(unavailableReason !== undefined ? { unavailableReason } : {}),
				automations: store.automations.get().map(automation => toAutomationListToolOutput(automation, this.automationService)),
			}];
		}));
		if (token.isCancellationRequested) {
			return automationListCancelled();
		}
		if (!isAutomationsEnabled(this.configurationService)) {
			return automationToolError('Automations are disabled.');
		}
		const providers = providerResults.flat();
		const automationCount = providers.reduce((count, provider) => count + provider.automations.length, 0);
		const incompleteProviderCount = providers.filter(provider => provider.state !== 'ready').length;
		const result = automationToolResult(JSON.stringify(providers, undefined, 2));
		result.toolResultMessage = incompleteProviderCount > 0
			? localize('automation.tool.list.result.incompleteProviders', "Visible automations: {0}; incomplete providers: {1} of {2}", automationCount, incompleteProviderCount, providers.length)
			: automationCount === 1
				? localize('automation.tool.list.result.singular', "Listed 1 automation")
				: localize('automation.tool.list.result.plural', "Listed {0} automations", automationCount);
		return result;
	}
}

export class RunAutomationTool implements IToolImpl {

	constructor(
		@IAutomationService private readonly automationService: IAutomationService,
		@IAutomationRunner private readonly automationRunner: IAutomationRunner,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) { }

	getToolData(): IToolData {
		return {
			id: RunAutomationToolId,
			toolReferenceName: AutomationClientToolName.Run,
			canBeReferencedInPrompt: false,
			icon: Codicon.play,
			displayName: localize('automation.tool.run.displayName', "Run Automation"),
			userDescription: localize('automation.tool.run.userDescription', "Run a configured agent automation now"),
			modelDescription: 'Request a run of an existing automation by stable ID. Call listAutomations first and check availableOperations. Local automations can run with scheduling disabled; cloud automations must be enabled and may consume credits. A cloud acknowledgement means accepted, not completed, and may contain no run ID. An unknown outcome may already have started work. Do not repeat accepted or unknown requests unless the user asks; use listAutomations to inspect activeRun and historyState first. A missing activeRun does not prove an uncertain request failed or is safe to repeat.',
			source: ToolDataSource.Internal,
			when: automationToolWhen,
			runsInWorkspace: false,
			inputSchema: {
				type: 'object',
				additionalProperties: false,
				properties: {
					automationId: {
						type: 'string',
						description: 'Stable automation ID from listAutomations.',
					},
				},
				required: ['automationId'],
			},
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		if (!isAutomationsEnabled(this.configurationService)) {
			throw new AutomationToolInputError('Automations are disabled.');
		}
		const automation = resolveAutomationInput(this.automationService, context.parameters, 'runAutomation');
		const activeRun = this.automationService.getActiveRunFor(automation.id);
		if (activeRun) {
			return {
				invocationMessage: localize('automation.tool.run.alreadyRunning', "Automation {0} is already running", automation.name),
				pastTenseMessage: localize('automation.tool.run.wasAlreadyRunning', "Automation {0} was already running", automation.name),
			};
		}
		return {
			invocationMessage: localize('automation.tool.run.invocationMessage', "Running automation {0}", automation.name),
			pastTenseMessage: localize('automation.tool.run.pastTenseMessage', "Started automation {0}", automation.name),
			confirmationMessages: {
				title: localize('automation.tool.run.confirmationTitle', "Run Automation?"),
				message: automation.conversation ? new MarkdownString(localize(
					'automation.tool.run.conversationConfirmation',
					"Send **{0}** (`{1}`) now? This queues the request in its original conversation without interrupting the current turn. Queue acceptance does not mean the requested work has completed.",
					automation.name, automation.id,
				)) : new MarkdownString(localize(
					'automation.tool.run.confirmationMessage',
					"Run **{0}** (`{1}`) now? This starts a new agent session using the automation's configured prompt and permissions.",
					automation.name,
					automation.id,
				)),
			},
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		if (!isAutomationsEnabled(this.configurationService)) {
			return automationToolError('Automations are disabled.');
		}
		if (token.isCancellationRequested) {
			return automationRunCancelled();
		}

		let automation: IAutomationDescriptor;
		try {
			automation = resolveAutomationInput(this.automationService, invocation.parameters, 'runAutomation');
		} catch (error) {
			if (error instanceof AutomationToolInputError) {
				return automationToolError(error.message);
			}
			throw error;
		}

		const uncertainMessage = getUncertainAutomationRun(automation, this.automationService);
		if (uncertainMessage !== undefined) {
			return automationUnknownOutcome(uncertainMessage, automation);
		}
		const dispatchCancellation = new CancellationTokenSource(token);
		const operation = this.automationRunner.runOnce(automation, dispatchCancellation.token);
		let dispatch: IAutomationRunDispatch;
		try {
			dispatch = await operation.whenDispatched;
		} finally {
			dispatchCancellation.dispose();
		}

		if (dispatch.kind === 'alreadyRunning') {
			return automationAlreadyRunning(automation, dispatch.activeRun);
		}
		if (dispatch.kind === 'notStarted') {
			return automationNotStarted(automation, dispatch);
		}
		if (dispatch.kind === 'accepted') {
			const result = automationToolResult(JSON.stringify({ status: 'accepted', automation: { id: automation.id, name: automation.name } }));
			result.toolResultMessage = localize('automation.tool.run.accepted', "Requested automation {0}; the provider has not returned a run.", automation.name);
			return result;
		}
		if (dispatch.kind === 'uncertain') {
			const configuration = this.automationService.getProviderConfiguration?.(automation.target.providerId);
			if (configuration) {
				uncertainAutomationRuns.set(configuration, new Map([...uncertainAutomationRuns.get(configuration) ?? [], [automation.id, dispatch.message]]));
			}
			return automationUnknownOutcome(dispatch.message, automation);
		}

		const queued = dispatch.kind === 'queued';
		const result = automationToolResult(JSON.stringify({
			status: queued ? 'queued' : 'started',
			automation: { id: automation.id, name: automation.name },
			run: {
				id: dispatch.run.id,
				status: dispatch.run.status,
				...(dispatch.kind === 'started' ? { sessionResource: dispatch.sessionResource.toString() } : {}),
			},
		}, undefined, 2));
		result.toolResultMessage = queued
			? localize('automation.tool.run.queued', "Queued {0} in its original conversation. The requested work has not necessarily completed.", automation.name)
			: localize('automation.tool.run.started', "Started automation {0}", automation.name);
		return result;
	}
}

export class DeleteAutomationTool implements IToolImpl {

	constructor(
		@IAutomationService private readonly automationService: IAutomationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) { }

	getToolData(): IToolData {
		return {
			id: DeleteAutomationToolId,
			toolReferenceName: AutomationClientToolName.Delete,
			canBeReferencedInPrompt: false,
			icon: Codicon.trash,
			displayName: localize('automation.tool.delete.displayName', "Delete Automation"),
			userDescription: localize('automation.tool.delete.userDescription', "Delete a scheduled agent automation"),
			modelDescription: 'Delete an automation by stable ID and request deletion of its run history. Associated sessions, including follow-up conversations, may also be permanently deleted. Call listAutomations first to obtain the current ID and capabilities. The current approval policy may approve the action automatically; otherwise the user is shown a Delete/Cancel confirmation.',
			source: ToolDataSource.Internal,
			when: automationToolWhen,
			runsInWorkspace: false,
			inputSchema: {
				type: 'object',
				additionalProperties: false,
				properties: {
					automationId: {
						type: 'string',
						description: 'Stable automation ID from listAutomations.',
					},
				},
				required: ['automationId'],
			},
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		if (!isAutomationsEnabled(this.configurationService)) {
			throw new AutomationToolInputError('Automations are disabled.');
		}
		const automation = resolveAutomationInput(this.automationService, context.parameters, 'deleteAutomation');
		return {
			invocationMessage: localize('automation.tool.delete.invocationMessage', "Deleting automation {0}", automation.name),
			pastTenseMessage: localize('automation.tool.delete.pastTenseMessage', "Deleted automation {0}", automation.name),
			confirmationMessages: {
				title: localize('automation.tool.delete.confirmationTitle', "Delete Automation?"),
				message: automation.conversation ? new MarkdownString(localize(
					'automation.tool.delete.conversationConfirmation',
					"Delete **{0}** (`{1}`) and its scheduling history? This does not delete the original conversation or stop a request already queued there. To cancel a pending send without deleting its record, disable its schedule instead.",
					automation.name, automation.id,
				)) : new MarkdownString(localize(
					'automation.tool.delete.confirmationMessage',
					"Delete **{0}** (`{1}`)? This will permanently delete the automation, its run history, and the associated sessions. This cannot be undone. Runs already in flight will continue.",
					automation.name,
					automation.id,
				)),
				customOptions: [
					{ id: deleteAutomationConfirmationId, label: localize('automation.tool.delete.confirm', "Delete"), kind: ConfirmationOptionKind.Approve },
					{ id: 'cancel', label: localize('automation.tool.delete.cancel', "Cancel"), kind: ConfirmationOptionKind.Deny },
				],
			},
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		if (!isAutomationsEnabled(this.configurationService)) {
			return automationToolError('Automations are disabled.');
		}
		if (token.isCancellationRequested) {
			return automationDeleteCancelled();
		}

		let automation: IAutomationDescriptor;
		try {
			automation = resolveAutomationInput(this.automationService, invocation.parameters, 'deleteAutomation');
		} catch (error) {
			if (error instanceof AutomationToolInputError) {
				return automationToolError(error.message);
			}
			throw error;
		}

		if (invocation.selectedCustomButton !== undefined && invocation.selectedCustomButton !== deleteAutomationConfirmationId) {
			return automationDeleteCancelled();
		}

		try {
			await this.automationService.deleteAutomation(automation.id, this.createMutationGuard(token),
				this.automationService.supportsDeleteHistoryChoice?.(automation.id) === true ? { deleteHistory: true } : undefined);
		} catch (error) {
			if (error instanceof AutomationToolMutationBlockedError) {
				return error.result;
			}
			if (error instanceof AutomationMutationUncertainError) {
				return automationUnknownOutcome(error.message, automation);
			}
			if (error instanceof AutomationUnavailableError) {
				return automationToolError(error.message);
			}
			throw error;
		}
		const result = automationToolResult(JSON.stringify({
			status: 'deleted',
			automation: { id: automation.id, name: automation.name },
		}));
		result.toolResultMessage = localize('automation.tool.delete.deleted', "Deleted automation {0}", automation.name);
		return result;
	}

	private createMutationGuard(token: CancellationToken): AutomationMutationGuard {
		return () => {
			if (!isAutomationsEnabled(this.configurationService)) {
				throw new AutomationToolMutationBlockedError(automationToolError('Automations are disabled.'));
			}
			if (token.isCancellationRequested) {
				throw new AutomationToolMutationBlockedError(automationDeleteCancelled());
			}
		};
	}

}

export class ConfigureAutomationTool implements IToolImpl {

	constructor(
		@IAutomationService private readonly automationService: IAutomationService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IScheduledChatsService private readonly scheduledChatsService: IScheduledChatsService,
		@IDialogService private readonly dialogService: IDialogService,
		@IStorageService private readonly storageService: IStorageService,
		@IManagedSettingsService private readonly managedSettingsService: IManagedSettingsService,
	) { }

	getToolData(): IToolData {
		return {
			id: ConfigureAutomationToolId,
			toolReferenceName: ConfigureAutomationToolReferenceName,
			canBeReferencedInPrompt: false,
			icon: Codicon.calendar,
			displayName: localize('automation.tool.configure.displayName', "Configure Automation"),
			userDescription: localize('automation.tool.configure.userDescription', "Create or update an automation"),
			modelDescription: `Create or update a persistent scheduled automation.

Create a new automation when the user explicitly asks for an automation, a recurring prompt, or a one-time request at a specified future time. Do not infer scheduling from requests merely to monitor, watch, follow, or keep something (such as a pull request) green. Do not schedule autonomous follow-ups or self-rescheduling without an explicit user request.

Omit "automationId" to create an automation; "name", "prompt", and "schedule.interval" are then required. Call listAutomations first to obtain stable IDs, current values, supported session types, scheduling availability, and provider configuration. One-time creation defaults to "currentChat": the exact calling conversation, including peer chats. Other schedules default to the current session's environment but create new sessions. Explicit "currentSession", "workspace", and "quickChat" targets also create new sessions; "currentSession" copies the environment, not the conversation. The target must be an available Automation provider; there is no fallback. Include "automationId" to update only the fields that should change. An existing automation cannot move between providers; cloud repositories are also immutable.

For "once", supply a future absolute UTC "runAt" (YYYY-MM-DDTHH:mm:ss[.SSS]Z), using the clock/time zone from listAutomations. Ask about ambiguous times, prompts, or destinations. A clear explicit one-time request needs no separate "Create it" message, but normal tool approval still applies. One-time requests are text-only, require Send Later and a supported local desktop Agent Host, and are enabled on creation. They do not wake a sleeping computer or start a stopped host; missed instants catch up once when available. Existing-chat requests join the normal queue and use that conversation's current configuration; do not supply session configuration overrides. New-session prompts must be self-contained: history and unsent input are not copied.

Reschedule a pending request by updating runAt; cancel it with enabled:false. Scheduled requests cannot change destination, become recurring, or be rearmed after admission/cancellation. Prompt edits to captured requests with attachments must use the chat editor. Send Later being disabled does not cancel accepted requests, which remain manageable in Automations.

Use "sessionTemplate" for provider-owned Model, Agent, Mode, Approvals, and other configuration returned by listAutomations. Omit it on unrelated partial updates, or set it to null to reset provider configuration. Do not combine it with the legacy "modelId", "mode", or "permissionLevel" aliases.

Use "disableConditions" to stop scheduling at an end date. End dates are not supported for one-time requests. Only one afterDate condition can be configured. Updates replace the end date: [] clears it; omission preserves it. Other host-owned conditions returned by listAutomations are read-only and remain unchanged. Clearing the end date does not re-enable an automation. Manual runs remain available after the end date. Warn before re-enabling an automation whose end date has passed.

For "daily at 9am until the end of the week", use schedule={interval:"daily",scheduleHour:9,scheduleMinute:0} and an afterDate condition with its date set to an explicit ISO 8601 timestamp. Resolve relative dates using the intended time zone. Newly set dates must be strictly in the future, including when approval completes; an unchanged saved date may be preserved even after it expires.

Cloud automations are user-owned and require a private or internal GitHub.com repository with default isolation. Daily/weekly cloud schedules require "timeZone": "UTC" and minutes 0, 15, 30, or 45. Cron schedules are Agent Host only. "manual" removes the schedule. Creation defaults to enabled: scheduled work runs without VS Code and may consume credits. Set "enabled": false to save without scheduling.

For cloud, use "sessionTemplate.modelId" and "sessionTemplate.config" with "tools" IDs from the ready provider catalog and optional "reasoningEffort". Preserve saved tool IDs outside that catalog on unrelated updates. Cloud template reset (null), custom agents, modelConfiguration, local mode/approval settings, end dates (disableConditions), and MCP management are not supported.

The change uses the current tool-approval policy. When approval is required, the user sees a normal tool confirmation. If the user cancels or denies the request, do not retry unless they ask you to. An unknown result may already have changed remote state; refresh with listAutomations before considering another request.`,
			source: ToolDataSource.Internal,
			when: automationToolWhen,
			runsInWorkspace: false,
			inputSchema: {
				type: 'object',
				additionalProperties: false,
				properties: {
					automationId: {
						type: 'string',
						description: 'Stable automation ID from listAutomations. Omit to create a new automation.',
					},
					name: {
						type: 'string',
						description: 'Automation name. Required when creating.',
					},
					prompt: {
						type: 'string',
						description: 'Prompt sent when the automation runs. Required when creating.',
					},
					schedule: {
						type: 'object',
						additionalProperties: false,
						description: 'Schedule proposal. Required when creating. Omitted fields preserve existing values when updating; create defaults are 09:00 Monday.',
						properties: {
							interval: {
								type: 'string',
								enum: [...automationIntervals],
								description: 'manual, once, hourly, daily, weekdays, weekly, or cron. Once sends a request at runAt on a supported local Agent Host. Weekdays runs Monday-Friday at the same local time on an Agent Host; it is not supported by Cloud. Cron is also Agent Host only.',
							},
							runAt: {
								type: 'string',
								description: 'Required for once: a future absolute UTC instant, YYYY-MM-DDTHH:mm:ss[.SSS]Z. Omit recurring schedule fields.',
							},
							cronExpression: {
								type: 'string',
								description: 'Required for cron: five fields (minute, hour, day of month, month, day of week). Supports *, lists, ascending ranges, and positive steps on * or ranges only (for example */5 or 20-59/15); steps from a single starting value are not supported. JAN-DEC and SUN-SAT names are accepted. Weekdays use 0-7; both 0 and 7 mean Sunday. The month limits both day alternatives; restricted day-of-month and weekday fields are combined with OR.',
							},
							cronTimeZone: {
								type: 'string',
								description: 'IANA time zone for cron. Defaults to the local time zone when creating; preserved when updating.',
							},
							scheduleHour: {
								type: 'integer',
								minimum: 0,
								maximum: 23,
								description: 'Hour for daily, weekdays, and weekly schedules: UTC for cloud, local time for Agent Hosts. Weekdays is only supported by Agent Hosts.',
							},
							scheduleMinute: {
								type: 'integer',
								minimum: 0,
								maximum: 59,
								description: 'Minute for daily, weekdays, and weekly schedules. Cloud supports 0, 15, 30, or 45; weekdays is only supported by Agent Hosts.',
							},
							scheduleDay: {
								type: 'integer',
								minimum: 0,
								maximum: 6,
								description: 'Day of week for weekly schedules: 0 is Sunday and 6 is Saturday.',
							},
							timeZone: {
								type: 'string',
								enum: ['UTC'],
								description: 'Required for daily/weekly cloud schedules; omit for local-time Agent Host schedules.',
							},
						},
					},
					target: {
						type: 'object',
						additionalProperties: false,
						description: 'Run target. Omit for once to send into the calling chat; other schedules create new sessions in the current environment. Omit when updating to preserve the target.',
						properties: {
							kind: {
								type: 'string',
								enum: ['currentChat', 'currentSession', 'workspace', 'quickChat'],
								description: 'currentChat sends once into the exact calling conversation. currentSession creates a new session using the current environment. workspace and quickChat also create new sessions.',
							},
							folderUri: {
								type: 'string',
								description: 'Full workspace URI for a workspace target.',
							},
							providerId: {
								type: 'string',
								description: 'Sessions provider ID.',
							},
							sessionTypeId: {
								type: 'string',
								description: 'Sessions provider session-type ID.',
							},
							isolation: {
								type: 'string',
								enum: [...automationIsolationKinds],
								description: 'Workspace isolation: default, folder, or worktree.',
							},
							branch: {
								type: 'string',
								description: 'Base branch, required for worktree isolation.',
							},
						},
						required: ['kind'],
					},
					modelId: {
						type: ['string', 'null'],
						description: 'Legacy model alias. Use sessionTemplate for provider-owned configuration.',
					},
					mode: {
						type: ['string', 'null'],
						description: 'Legacy Mode alias. Use sessionTemplate for provider-owned configuration.',
					},
					permissionLevel: {
						enum: [...chatPermissionLevels, null],
						description: 'Legacy Approvals alias. Use sessionTemplate for provider-owned configuration.',
					},
					sessionTemplate: {
						type: ['object', 'null'],
						additionalProperties: false,
						description: 'Provider-owned session configuration returned by listAutomations, or null to reset it.',
						properties: {
							modelId: {
								type: ['string', 'null'],
								description: 'Provider model identifier, or null to use its default.',
							},
							modelConfiguration: {
								type: ['object', 'null'],
								description: 'Preferences for the selected model, such as thinking effort. Requires modelId.',
								additionalProperties: { type: ['string', 'number', 'boolean', 'null'] },
							},
							agent: {
								type: ['object', 'null'],
								additionalProperties: false,
								description: 'Provider custom-agent selection, or null for none.',
								properties: {
									uri: { type: 'string' },
								},
								required: ['uri'],
							},
							config: {
								type: ['object', 'null'],
								description: 'Opaque JSON-safe provider configuration.',
								additionalProperties: true,
							},
						},
					},
					enabled: {
						type: 'boolean',
						description: 'Whether scheduled runs are enabled. Defaults to true when creating.',
					},
					disableConditions: {
						type: 'array',
						maxItems: 1,
						description: 'Optional scheduling end date. Full replacement on update; [] clears the end date; omission preserves. Manual runs are unaffected.',
						items: {
							type: 'object',
							required: ['kind', 'date'],
							additionalProperties: false,
							properties: {
								kind: { type: 'string', enum: ['afterDate'] },
								date: { type: 'string', description: 'ISO 8601 timestamp with a time zone, strictly in the future when setting or changing it. An unchanged saved date may be preserved even after it expires.' },
							},
						},
					},
					continueSession: {
						type: 'boolean',
						description: 'Whether every run sends its prompt in the session of the previous run, keeping the conversation, instead of a new session. Defaults to false. Supported by local and remote Agent Host automations, not Cloud automations.',
					},
				},
			},
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		if (!isAutomationsEnabled(this.configurationService)) {
			logAutomationConfigureOutcome(this.telemetryService, 'unknown', 'blocked');
			throw new AutomationToolInputError('Automations are disabled.');
		}
		let proposal: IAutomationProposal;
		try {
			proposal = this.parseProposal(context.parameters, context.chatSessionResource, context.originatingChatResource, context.toolCallId);
		} catch (error) {
			logAutomationConfigureOutcome(this.telemetryService, 'unknown', error instanceof AutomationToolInputError ? 'blocked' : 'failed');
			throw error;
		}
		const existing = proposal.kind === 'update' ? proposal.existing : undefined;
		const schedule = proposal.initialValues.schedule ?? existing?.schedule;
		const prompt = proposal.initialValues.prompt ?? existing?.prompt;
		const conversation = proposal.kind === 'update' ? proposal.existing.conversation : proposal.kind === 'create' ? proposal.initialValues.conversation : undefined;
		const cancelScheduledRequest = existing?.purpose === 'scheduledChat' && proposal.initialValues.enabled === false;
		const scheduledMessage = schedule?.interval === 'once'
			? new MarkdownString().appendText(localize(
				'automation.tool.configure.scheduleConfirmation',
				"{0}\n\nSend time: {1} ({2})\n\nDestination: {3}\n\n{4}\n\nThe local agent host sends when available. This does not approve future tool actions.",
				cancelScheduledRequest
					? localize('automation.tool.configure.cancelRequest', "Cancel this scheduled request?")
					: localize('automation.tool.configure.scheduleRequest', "Schedule this request once?"),
				new Date(schedule.runAt!).toLocaleString(),
				Intl.DateTimeFormat().resolvedOptions().timeZone,
				conversation
					? localize('automation.tool.configure.existingChat', "The original conversation")
					: localize('automation.tool.configure.newSession', "A new session"),
				prompt!,
			))
			: undefined;
		return {
			invocationMessage: existing
				? localize('automation.tool.configure.update.invocationMessage', "Configuring automation")
				: localize('automation.tool.configure.create.invocationMessage', "Configuring a new automation"),
			pastTenseMessage: existing
				? localize('automation.tool.configure.update.pastTenseMessage', "Configured automation")
				: localize('automation.tool.configure.create.pastTenseMessage', "Configured a new automation"),
			confirmationMessages: {
				title: existing
					? localize('automation.tool.configure.update.confirmationTitle', "Update Automation?")
					: localize('automation.tool.configure.create.confirmationTitle', "Create Automation?"),
				message: scheduledMessage ?? (proposal.kind === 'update'
					? this.getUpdateConfirmationMessage(proposal.existing, proposal.initialValues)
					: this.getCreateConfirmationMessage(proposal.initialValues)),
			},
			toolSpecificData: proposal.kind === 'update'
				? {
					kind: 'automationConfiguration',
					expectedAutomationId: proposal.existing.id,
					expectedEditableState: serializeAutomationEditableState(proposal.existing),
				}
				: { kind: 'input', rawInput: context.parameters, editable: false },
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		if (!isAutomationsEnabled(this.configurationService)) {
			return this.completeOperation('unknown', automationToolError('Automations are disabled.'));
		}
		if (token.isCancellationRequested) {
			return this.completeOperation('unknown', automationToolCancelled());
		}

		let proposal: IAutomationProposal;
		try {
			proposal = this.parseProposal(invocation.parameters, invocation.context?.sessionResource, invocation.originatingChatResource, invocation.callId);
		} catch (error) {
			if (error instanceof AutomationToolInputError) {
				return this.completeOperation('unknown', automationToolError(error.message));
			}
			logAutomationConfigureOutcome(this.telemetryService, 'unknown', 'failed');
			throw error;
		}

		try {
			if (proposal.kind === 'create') {
				const target = proposal.validateTargetAvailability
					? this.resolveAvailableTarget(proposal.initialValues.target)
					: proposal.initialValues.target;
				this.assertContinueSessionSupported(proposal.initialValues.continueSession, target.providerId);
				return this.completeOperation('create', await this.applyCreate({ ...proposal.initialValues, target }, token, invocation, proposal.captureSession));
			}

			const prepared = invocation.toolSpecificData?.kind === 'automationConfiguration'
				? invocation.toolSpecificData
				: undefined;
			if (prepared && (prepared.expectedAutomationId !== proposal.existing.id || prepared.expectedEditableState !== serializeAutomationEditableState(proposal.existing))) {
				return this.completeOperation('update', automationToolError(`Automation "${proposal.existing.id}" changed before the update was applied. Call listAutomations to refresh it before proposing new changes. No changes were made.`));
			}
			const proposedTarget = proposal.initialValues.target;
			const ownedTarget = proposedTarget?.kind === 'workspace' && proposedTarget.providerId === undefined
				? { ...proposedTarget, providerId: proposal.existing.target.providerId }
				: proposedTarget;
			assertAutomationTargetAuthority(proposal.existing, ownedTarget);
			const target = ownedTarget !== undefined && proposal.validateTargetAvailability
				? this.resolveAvailableTarget(ownedTarget, proposal.existing)
				: ownedTarget;
			this.assertContinueSessionSupported(proposal.initialValues.continueSession, (target ?? proposal.existing.target).providerId);
			const patch = target ? { ...proposal.initialValues, target } : proposal.initialValues;
			return this.completeOperation('update', await this.applyUpdate(proposal.existing, patch, token));
		} catch (error) {
			if (error instanceof AutomationToolMutationBlockedError) {
				return this.completeOperation(proposal.kind, error.result);
			}
			if (error instanceof AutomationMutationUncertainError) {
				logAutomationConfigureOutcome(this.telemetryService, proposal.kind, 'failed');
				return automationUnknownOutcome(error.message, proposal.existing);
			}
			if (error instanceof AutomationToolInputError || error instanceof AutomationUnavailableError) {
				return this.completeOperation(proposal.kind, automationToolError(error.message));
			}
			if (error instanceof AutomationSessionTemplateAuthorityError) {
				return this.completeOperation(proposal.kind, automationToolError(error.message));
			}
			logAutomationConfigureOutcome(this.telemetryService, proposal.kind, 'failed');
			throw error;
		}
	}

	private assertContinueSessionSupported(continueSession: boolean | undefined, providerId: string | undefined): void {
		if (continueSession && (!providerId || this.automationService.supportsContinueSession?.(providerId) !== true)) {
			throw new AutomationToolInputError('"continueSession" is not supported by this automation\'s provider.');
		}
	}

	private completeOperation(operation: IAutomationProposal['kind'] | 'unknown', result: IToolResult): IToolResult {
		const configured = result.toolSpecificData?.kind === 'automationConfigured' ? result.toolSpecificData.operation : undefined;
		logAutomationConfigureOutcome(this.telemetryService, operation, configured ?? 'blocked');
		return result;
	}

	private async applyCreate(options: ICreateAutomationOptions, token: CancellationToken, invocation: IToolInvocation, captureSession?: ISession): Promise<IToolResult> {
		const blocked = this.getMutationBlockedResult(token);
		if (blocked) {
			return blocked;
		}
		if (!this.automationService.canCreateAutomation(options.target.providerId)) {
			return automationToolError('The selected provider is unavailable or does not support automations. Connect to an Agent Host that supports automations.');
		}
		let approvalLevels = getAutomationApprovalLevels(options);
		const sessionTypeId = options.target.sessionTypeId;
		await this.confirmApprovalLevels(approvalLevels, sessionTypeId, token);
		const mutationGuard = () => {
			this.assertMutationAllowed(token);
			this.assertApprovalLevelsAllowed(approvalLevels, sessionTypeId);
		};
		let created: IAutomationDescriptor;
		if (options.schedule.interval === 'once') {
			const origin = invocation.originatingChatResource;
			if (!origin) {
				throw new AutomationToolInputError('One-time scheduling requires an authoritative originating chat.');
			}
			const operationId = scheduledRequestOperationId(origin, invocation.callId);
			const guard = () => {
				mutationGuard();
				this.assertSchedulingAvailable(options.target, options.conversation);
				if (Date.parse(options.schedule.runAt!) <= Date.now() && !this.scheduledChatsService.hasRequest(operationId)) {
					throw new AutomationToolInputError('Choose a future send time.');
				}
				if (options.conversation) {
					const current = this.sessionsManagementService.getSessionForChatResource(origin);
					if (!current || !isEqual(current.session.resource, options.conversation.sessionResource)
						|| !isEqual(current.chat.resource, options.conversation.chatResource) || current.session.providerId !== options.target.providerId) {
						throw new AutomationToolInputError('The original conversation is no longer available. No new conversation will be created.');
					}
				}
			};
			guard();
			const submission = await this.scheduledChatsService.scheduleRequest(options, operationId, guard, captureSession ? async () => {
				const configuration = await this.sessionsManagementService.getAutomationSessionConfiguration(captureSession);
				if (!configuration) {
					throw new AutomationToolInputError('The current session configuration is not ready. No request was scheduled.');
				}
				approvalLevels = getAutomationApprovalLevels(configuration);
				await this.confirmApprovalLevels(approvalLevels, sessionTypeId, token);
				return configuration.sessionTemplate;
			} : undefined);
			if (submission.status === 'unknown') {
				const result = automationToolResult(JSON.stringify({
					status: 'unknown', ...submission.pending, conversation: serializeConversation(submission.pending.conversation),
					message: submission.message,
				}));
				result.toolResultMessage = localize('automation.tool.schedule.unknown', "Scheduling outcome unknown. Reconcile the saved request before submitting another.");
				return result;
			}
			created = submission.automation;
		} else {
			mutationGuard();
			created = await this.automationService.createAutomation(options, mutationGuard);
		}
		const result = automationToolResult(JSON.stringify({ status: 'created', automation: toAutomationToolOutput(created) }, undefined, 2));
		result.toolSpecificData = toAutomationConfiguredData(created, 'created');
		result.toolResultMessage = created.purpose === 'scheduledChat'
			? localize('automation.tool.configure.scheduled', "Scheduled {0} for {1}", created.name, new Date(created.schedule.runAt!).toLocaleString(undefined, { timeZoneName: 'short' }))
			: localize('automation.tool.configure.created', "Created automation {0}", created.name);
		return result;
	}

	private async applyUpdate(existing: IAutomationDescriptor, patch: IUpdateAutomationOptions, token: CancellationToken): Promise<IToolResult> {
		const blocked = this.getMutationBlockedResult(token);
		if (blocked) {
			return blocked;
		}
		const approvalLevels = getAutomationApprovalLevels(patch);
		const sessionTypeId = (patch.target ?? existing.target).sessionTypeId;
		await this.confirmApprovalLevels(approvalLevels, sessionTypeId, token);
		const guard = () => {
			this.assertMutationAllowed(token);
			this.assertApprovalLevelsAllowed(approvalLevels, sessionTypeId);
			if (existing.purpose === 'scheduledChat' && patch.enabled !== false) {
				this.assertSendLaterEnabled();
				if (patch.schedule && Date.parse(patch.schedule.runAt!) <= Date.now()) {
					throw new AutomationToolInputError('Choose a future send time.');
				}
			}
		};
		guard();
		const updateResult = existing.purpose === 'scheduledChat'
			? await this.scheduledChatsService.updateRequest(existing, patch, guard)
			: await this.automationService.updateAutomationIfUnchanged(existing.id, patch, existing, guard);
		if (updateResult.kind === 'conflict' && !updateResult.current) {
			return automationToolError(`Automation "${existing.id}" was deleted before the update was applied. No changes were made.`);
		}
		if (updateResult.kind === 'conflict') {
			return automationToolError(`Automation "${existing.id}" changed before the update was applied. Call listAutomations to refresh it before proposing new changes. No changes were made.`);
		}
		const updated = updateResult.automation;
		const result = automationToolResult(JSON.stringify({ status: 'updated', automation: toAutomationToolOutput(updated) }, undefined, 2));
		result.toolSpecificData = toAutomationConfiguredData(updated, 'updated');
		result.toolResultMessage = localize('automation.tool.configure.updated', "Updated automation {0}", updated.name);
		return result;
	}

	private assertApprovalLevelsAllowed(levels: readonly ChatPermissionLevel[], sessionTypeId: string | undefined): void {
		if (levels.some(level => {
			// Legacy Copilot automations convert Autopilot to Assisted approvals and a separate mode.
			const effectiveLevel = level !== ChatPermissionLevel.Autopilot ? level :
				supportsLegacyAutomationSessionConfig(sessionTypeId) ? ChatPermissionLevel.Assisted : ChatPermissionLevel.AutoApprove;
			return isApprovalLevelDisabledByKnownPolicy(effectiveLevel, this.configurationService, this.managedSettingsService);
		})) {
			throw new AutomationToolInputError(localize('automation.tool.configure.approvalsUnavailable', "The requested automation approval level is not available under your organization's policy."));
		}
	}

	private async confirmApprovalLevels(levels: readonly ChatPermissionLevel[], sessionTypeId: string | undefined, token: CancellationToken): Promise<void> {
		this.assertApprovalLevelsAllowed(levels, sessionTypeId);
		for (const level of levels) {
			this.assertMutationAllowed(token);
			if (!await maybeConfirmElevatedPermissionLevel(level, this.dialogService, this.storageService, { defaultSettingKey: ChatConfiguration.DefaultConfiguration })) {
				throw new AutomationToolMutationBlockedError(automationToolCancelled());
			}
		}
	}

	private assertMutationAllowed(token: CancellationToken): void {
		const blocked = this.getMutationBlockedResult(token);
		if (blocked) {
			throw new AutomationToolMutationBlockedError(blocked);
		}
	}

	private getMutationBlockedResult(token: CancellationToken): IToolResult | undefined {
		if (!isAutomationsEnabled(this.configurationService)) {
			return automationToolError('Automations are disabled.');
		}
		if (token.isCancellationRequested) {
			return automationToolCancelled();
		}
		return undefined;
	}

	private resolveAvailableTarget(target: AutomationTarget, existing?: IAutomationDescriptor): AutomationTarget {
		const candidates = target.kind === 'quickChat'
			? this.sessionsManagementService.getQuickChatSessionTypes()
			: this.sessionsManagementService.getSessionTypesForFolder(target.folderUri);
		const eligible = candidates.filter(candidate => {
			const configuration = this.automationService.getProviderConfiguration?.(candidate.providerId);
			return (!configuration || configuration.sessionTypes.includes(candidate.sessionType.id)) && (existing === undefined
				? this.automationService.canCreateAutomation(candidate.providerId)
				: candidate.providerId === existing.target.providerId && this.automationService.canUpdateAutomation(existing.id));
		});
		const candidate = findSessionType(eligible, target.providerId, target.sessionTypeId);
		if (!candidate) {
			throw new AutomationToolInputError(target.kind === 'quickChat'
				? `The quick-chat target "${target.providerId}/${target.sessionTypeId}" is not available.`
				: 'The proposed workspace target is not available for the selected provider and session type.');
		}
		if (target.kind === 'workspace' && target.isolation.kind === 'worktree' && !candidate.sessionType.supportsWorktreeConfiguration) {
			throw new AutomationToolInputError(`Session type "${candidate.sessionType.id}" does not support worktree isolation.`);
		}
		return {
			...target,
			providerId: candidate.providerId,
			sessionTypeId: candidate.sessionType.id,
		};
	}

	private assertSendLaterEnabled(): void {
		if (!this.scheduledChatsService.enabled.get()) {
			throw new AutomationToolInputError('Send Later is disabled. Manage accepted requests in Automations.');
		}
	}

	private assertSchedulingAvailable(target: AutomationTarget, conversation: IAutomationDescriptor['conversation']): void {
		this.assertSendLaterEnabled();
		const provider = this.automationService.availableProviders.get().find(provider => provider.id === target.providerId);
		if (!provider?.supportsOneTimeAutomation || conversation && !provider.supportsExistingChatAutomation) {
			throw new AutomationToolInputError('This destination does not support one-time requests. Select a supported local desktop Agent Host.');
		}
	}

	private parseProposal(parameters: unknown, sessionResource: URI | undefined, originatingChatResource: URI | undefined, toolCallId: string): IAutomationProposal {
		const rawInput = parameters;
		if (!isRecord(rawInput)) {
			throw new AutomationToolInputError('configureAutomation input must be an object.');
		}
		const input = rawInput;
		assertKnownProperties(input, ['automationId', 'name', 'prompt', 'schedule', 'target', 'modelId', 'mode', 'permissionLevel', 'sessionTemplate', 'enabled', 'disableConditions', 'continueSession'], 'configureAutomation input');

		const automationId = readOptionalNonEmptyString(input, 'automationId');
		const existing = automationId ? this.automationService.getAutomation(automationId) : undefined;
		if (automationId && !existing) {
			throw new AutomationToolInputError(`Automation "${automationId}" does not exist. Call listAutomations to refresh the available IDs.`);
		}

		const name = readOptionalRequiredText(input, 'name');
		const prompt = readOptionalRequiredText(input, 'prompt');
		if (!existing && name === undefined) {
			throw new AutomationToolInputError('"name" is required when creating an automation.');
		}
		if (!existing && prompt === undefined) {
			throw new AutomationToolInputError('"prompt" is required when creating an automation.');
		}

		const schedule = parseSchedule(input, existing?.schedule, !existing);
		if (schedule && existing?.cloudTrigger && existing.schedule.interval === 'custom') {
			throw new AutomationToolInputError('Edit event triggers in the automation dialog or on GitHub. Omit schedule when editing other fields.');
		}
		const destination = this.resolveDestination(input, existing, schedule?.interval, sessionResource, originatingChatResource);
		const { currentChat, conversation } = destination;
		let target = destination.target;
		if ((schedule?.interval === 'cron' || schedule?.interval === 'once') && target?.kind === 'workspace' && target.providerId === undefined) {
			target = this.resolveAvailableTarget(target, existing);
		}
		if (schedule?.interval === 'cron' && this.automationService.getProviderConfiguration?.(target?.providerId ?? existing?.target.providerId)?.timeZone === 'UTC') {
			throw new AutomationToolInputError('Cron schedules are not supported by Cloud automations.');
		}
		const modelId = readOptionalNullableNonEmptyString(input, 'modelId');
		const mode = readOptionalNullableNonEmptyString(input, 'mode');
		const permissionLevel = readOptionalNullableEnum(input, 'permissionLevel', chatPermissionLevels);
		const sessionTemplate = parseSessionTemplate(input);
		if (sessionTemplate !== undefined && (modelId !== undefined || mode !== undefined || permissionLevel !== undefined)) {
			throw new AutomationToolInputError('"sessionTemplate" cannot be combined with legacy "modelId", "mode", or "permissionLevel" aliases.');
		}
		if (existing?.sessionTemplate && sessionTemplate === undefined && (modelId !== undefined || mode !== undefined || permissionLevel !== undefined)) {
			throw new AutomationToolInputError('Legacy "modelId", "mode", and "permissionLevel" aliases cannot update an automation with a canonical session template. Pass the complete updated "sessionTemplate" returned by listAutomations.');
		}
		const enabled = readOptionalBoolean(input, 'enabled');
		if ((schedule ?? existing?.schedule)?.interval === 'once') {
			assertPropertiesAbsent(input, ['disableConditions'], 'A one-time request');
		}
		const disableConditions = readDisableConditions(input, existing?.disableConditions);
		if (schedule?.interval === 'once' && !existing) {
			if (!originatingChatResource) {
				throw new AutomationToolInputError('One-time scheduling requires an authoritative originating chat.');
			}
			if (Date.parse(schedule.runAt!) <= Date.now() && !this.scheduledChatsService.hasRequest(scheduledRequestOperationId(originatingChatResource, toolCallId))) {
				throw new AutomationToolInputError('Choose a future send time.');
			}
			if (enabled === false) {
				throw new AutomationToolInputError('One-time requests must be enabled when created.');
			}
			assertPropertiesAbsent(input, ['modelId', 'mode', 'permissionLevel'], 'A one-time request; use sessionTemplate for new sessions');
			if (conversation && sessionTemplate !== undefined) {
				throw new AutomationToolInputError('An existing-chat request uses the conversation configuration and cannot override sessionTemplate.');
			}
			if (target) {
				this.assertSchedulingAvailable(target, conversation);
			}
		}
		if (existing?.purpose === 'scheduledChat') {
			assertPropertiesAbsent(input, ['target', 'sessionTemplate', 'modelId', 'mode', 'permissionLevel'], 'A saved scheduled request');
			if (schedule && schedule.interval !== 'once' || enabled === true && !existing.enabled) {
				throw new AutomationToolInputError('A scheduled request cannot become recurring or be rearmed.');
			}
			if (enabled === false && Object.keys(input).some(key => key !== 'automationId' && key !== 'enabled')) {
				throw new AutomationToolInputError('Cancel a scheduled request with only automationId and enabled:false.');
			}
			if (prompt !== undefined && existing.request?.attachments?.length) {
				throw new AutomationToolInputError('Edit requests with attachments in the chat editor; their captured context cannot be changed by this tool.');
			}
			if (existing.oneTimeRunId || !existing.enabled || !this.automationService.canUpdateAutomation(existing.id)) {
				throw new AutomationToolInputError('This scheduled request cannot be updated. It may have started or been cancelled.');
			}
			if (enabled !== false) {
				this.assertSendLaterEnabled();
			}
		} else if (existing && schedule?.interval === 'once' && existing.schedule.interval !== 'once') {
			throw new AutomationToolInputError('Create a separate one-time request instead of converting a recurring automation.');
		}
		const continueSession = readOptionalBoolean(input, 'continueSession');

		const proposedValues: IUpdateAutomationOptions = {
			...(name !== undefined ? { name } : {}),
			...(prompt !== undefined ? { prompt } : {}),
			...(existing?.purpose === 'scheduledChat' && prompt !== undefined && existing.request ? { request: { ...existing.request, text: prompt } } : {}),
			...(schedule ? { schedule } : {}),
			...(target ? { target } : {}),
			...(modelId !== undefined ? { modelId } : {}),
			...(mode !== undefined ? { mode } : {}),
			...(permissionLevel !== undefined ? { permissionLevel } : {}),
			...(sessionTemplate !== undefined ? { sessionTemplate } : {}),
			...(enabled !== undefined ? { enabled } : {}),
			...(disableConditions !== undefined ? { disableConditions } : {}),
			...(continueSession !== undefined ? { continueSession } : {}),
		};
		const validateTargetAvailability = input.target !== undefined
			&& !(isRecord(input.target) && (input.target.kind === 'currentSession' || input.target.kind === 'currentChat'));
		if (existing) {
			return { kind: 'update', existing, initialValues: proposedValues, validateTargetAvailability };
		}
		if (!schedule) {
			throw new AutomationToolInputError('"schedule" is required when creating an automation.');
		}
		if (!target) {
			throw new AutomationToolInputError('A target could not be derived from the current session. Provide an explicit "target".');
		}
		if (name === undefined || prompt === undefined) {
			throw new Error('Automation create proposal is missing required values.');
		}
		return {
			kind: 'create',
			existing: undefined,
			initialValues: {
				name,
				prompt,
				schedule,
				target,
				...(modelId ? { modelId } : {}),
				...(mode ? { mode } : {}),
				...(permissionLevel ? { permissionLevel } : {}),
				...(sessionTemplate ? { sessionTemplate } : {}),
				...(enabled !== undefined ? { enabled } : {}),
				...(disableConditions !== undefined ? { disableConditions } : {}),
				...(schedule.interval === 'once' ? { purpose: 'scheduledChat', conversation } : {}),
				...(continueSession ? { continueSession } : {}),
			},
			validateTargetAvailability,
			...(schedule.interval === 'once' && !conversation && sessionTemplate === undefined && isRecord(input.target) && input.target.kind === 'currentSession'
				? { captureSession: currentChat?.session ?? (originatingChatResource ? this.sessionsManagementService.getSession(originatingChatResource) : undefined) }
				: {}),
		};
	}

	private getCreateConfirmationMessage(options: ICreateAutomationOptions): MarkdownString {
		const message = new MarkdownString(localize(
			'automation.tool.configure.create.confirmationMessage',
			"Create the automation **{0}**?",
			options.name,
		));
		return appendDisableConditionsConfirmation(message, options.disableConditions, options.enabled ?? true);
	}

	private getUpdateConfirmationMessage(existing: IAutomationDescriptor, patch: IUpdateAutomationOptions): MarkdownString {
		const message = new MarkdownString(localize(
			'automation.tool.configure.update.confirmationMessage',
			"Apply the proposed changes to **{0}** (`{1}`)?",
			existing.name,
			existing.id,
		));
		return appendDisableConditionsConfirmation(message, patch.disableConditions ?? existing.disableConditions, patch.enabled ?? existing.enabled);
	}

	/**
	 * Resolves the provider a create targets without validating the rest of the request.
	 * Returns `undefined` when the input does not describe a resolvable create, and `'unresolvedContext'` when it targets
	 * the calling conversation or session that no provider knows yet; the result's provider is `undefined` when a
	 * provider is only chosen later from the available ones.
	 */
	resolveCreateDestination(parameters: unknown, sessionResource: URI | undefined, originatingChatResource: URI | undefined): { readonly providerId: string | undefined } | 'unresolvedContext' | undefined {
		if (!isRecord(parameters) || parameters.automationId !== undefined) {
			return undefined;
		}
		const interval = isRecord(parameters.schedule) && parameters.schedule.interval === 'once' ? 'once' : undefined;
		try {
			return { providerId: this.resolveDestination(parameters, undefined, interval, sessionResource, originatingChatResource).target?.providerId };
		} catch (error) {
			return error instanceof AutomationContextUnresolvedError ? 'unresolvedContext' : undefined;
		}
	}

	private resolveDestination(input: Record<string, unknown>, existing: IAutomationDescriptor | undefined, interval: AutomationInterval | undefined, sessionResource: URI | undefined, originatingChatResource: URI | undefined) {
		const currentChat = originatingChatResource ? this.sessionsManagementService.getSessionForChatResource(originatingChatResource) : undefined;
		const contextResource = interval === 'once' ? originatingChatResource : sessionResource;
		const currentTarget = this.getCurrentSessionTarget(contextResource);
		const useCurrentChat = !existing && interval === 'once' && (input.target === undefined || isRecord(input.target) && input.target.kind === 'currentChat');
		if (useCurrentChat && !currentChat) {
			const message = 'The exact calling conversation could not be resolved. No new conversation will be created.';
			throw originatingChatResource ? new AutomationContextUnresolvedError(message) : new AutomationToolInputError(message);
		}
		const parsedTarget = parseTarget(input, existing, currentTarget, !!contextResource);
		if (isRecord(input.target) && input.target.kind === 'currentChat' && !useCurrentChat) {
			throw new AutomationToolInputError('"currentChat" is only supported when creating a one-time request.');
		}
		return {
			currentChat,
			conversation: useCurrentChat && currentChat ? { sessionResource: currentChat.session.resource, chatResource: currentChat.chat.resource } : existing?.conversation,
			target: useCurrentChat && currentChat ? automationTargetFromSession(currentChat.session) : parsedTarget,
		};
	}

	private getCurrentSessionTarget(resource: URI | undefined): AutomationTarget | undefined {
		if (!resource) {
			return undefined;
		}
		const session = this.sessionsManagementService.getSession(resource)
			?? this.sessionsManagementService.getSessionForChatResource(resource)?.session;
		return session ? automationTargetFromSession(session) : undefined;
	}
}

interface IAutomationMutationScope {
	readonly phase: 'prepare' | 'invoke';
	readonly callId: string;
	readonly parameters: unknown;
	readonly sessionResource: URI | undefined;
	readonly originatingChatResource: URI | undefined;
	readonly resolveCreateDestination: ((scope: IAutomationMutationScope) => { readonly providerId: string | undefined } | 'unresolvedContext' | undefined) | undefined;
}

function getAutomationApprovalLevels(options: Pick<IUpdateAutomationOptions, 'permissionLevel' | 'sessionTemplate'>): readonly ChatPermissionLevel[] {
	const config = options.sessionTemplate?.config;
	const approvalMode = config?.approvalMode;
	const values = [options.permissionLevel, config?.[SessionConfigKey.AutoApprove], approvalMode === 'allow-all' ? ChatPermissionLevel.AutoApprove : approvalMode];
	return [...new Set(values.filter(isChatPermissionLevel))].filter(level => level !== ChatPermissionLevel.Default);
}

export class AutomationTools extends Disposable {

	/** Provider that owned each confirmed automation, keyed by tool call, so invocation can tell a removed provider from a missing automation. */
	private readonly confirmedOwners = new LRUCache<string, string>(100);

	constructor(
		private readonly acquireProviders: (() => IDisposable) | undefined,
		@ILanguageModelToolsService toolsService: ILanguageModelToolsService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ISessionsProvidersService private readonly providersService: ISessionsProvidersService,
		@IAutomationService automationService: IAutomationService,
		@IAutomationRunner private readonly automationRunner: IAutomationRunner,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
	) {
		super();
		const runner: IAutomationRunner = {
			_serviceBrand: undefined,
			runOnce: (automation, token) => this.runOnce(automation, token),
		};
		const configureTool = instantiationService.createInstance(ConfigureAutomationTool);
		for (const tool of [
			instantiationService.createInstance(ListAutomationsTool),
			configureTool,
			new RunAutomationTool(automationService, runner, configurationService),
			instantiationService.createInstance(DeleteAutomationTool),
		]) {
			const mutation = tool.getToolData().id !== ListAutomationsToolId;
			const resolveCreateDestination = tool === configureTool
				? (scope: IAutomationMutationScope) => configureTool.resolveCreateDestination(scope.parameters, scope.sessionResource, scope.originatingChatResource)
				: undefined;
			this._register(toolsService.registerTool(tool.getToolData(), acquireProviders ? {
				prepareToolInvocation: (context, token) => this.withProviders(token, mutation ? {
					phase: 'prepare', callId: context.toolCallId, parameters: context.parameters, sessionResource: context.chatSessionResource, originatingChatResource: context.originatingChatResource, resolveCreateDestination,
				} : undefined, () => tool.prepareToolInvocation(context, token)),
				invoke: async (invocation, countTokens, progress, token) => {
					try {
						return await this.withProviders(token, mutation ? {
							phase: 'invoke', callId: invocation.callId, parameters: invocation.parameters, sessionResource: invocation.context?.sessionResource, originatingChatResource: invocation.originatingChatResource, resolveCreateDestination,
						} : undefined, () => tool.invoke(invocation, countTokens, progress, token));
					} catch (error) {
						if (error instanceof AutomationUnavailableError) {
							return automationToolError(error.message);
						}
						throw error;
					}
				},
			} : tool));
		}
	}

	private async withProviders<T>(token: CancellationToken, scope: IAutomationMutationScope | undefined, run: () => Promise<T>): Promise<T> {
		const hold = !token.isCancellationRequested && isAutomationsEnabled(this.configurationService) ? this.acquireProviders?.() : undefined;
		try {
			if (hold && scope) {
				await this.waitForMutationProviders(scope, token);
			}
			return await run();
		} finally {
			hold?.dispose();
		}
	}

	/**
	 * Waits for the catalogue of the provider a mutation targets, or of every provider when the target is not yet known.
	 * Creates targeting an unresolved calling conversation or session, explicitly or implicitly, first wait for it to be listed.
	 */
	private async waitForMutationProviders(scope: IAutomationMutationScope, token: CancellationToken): Promise<void> {
		const rawAutomationId = isRecord(scope.parameters) ? scope.parameters.automationId : undefined;
		const automationId = typeof rawAutomationId === 'string' && rawAutomationId.trim() ? rawAutomationId.trim() : undefined;
		const resolveDestination = () => automationId === undefined ? scope.resolveCreateDestination?.(scope) : undefined;
		const initialDestination = resolveDestination();
		if (automationId === undefined && !initialDestination) {
			return;
		}
		const confirmedOwner = automationId !== undefined && scope.phase === 'invoke' ? this.confirmedOwners.get(scope.callId) : undefined;
		this.confirmedOwners.delete(scope.callId);
		const providersChanged = observableSignalFromEvent(this, this.providersService.onDidChangeProviders);
		// The calling session may be outside the window's listing scope, so observe every session rather than the listed ones.
		const sessionsChanged = observableSignalFromEvent(this, this.sessionsManagementService.onDidChangeSession);
		const readiness = derived(this, reader => {
			providersChanged.read(reader);
			let destination = initialDestination;
			if (destination === 'unresolvedContext') {
				sessionsChanged.read(reader);
				destination = resolveDestination();
				if (destination === 'unresolvedContext') {
					return { contextPending: true, owner: undefined, states: [] };
				}
			}
			const providers = this.providersService.getProviders().flatMap(provider =>
				provider.automations && provider.automations.enabled?.read(reader) !== false ? [{ id: provider.id, store: provider.automations }] : []);
			const owner = automationId !== undefined
				? confirmedOwner ?? providers.find(provider => provider.store.automations.read(reader).some(automation => automation.id === automationId))?.id
				: destination?.providerId;
			if (automationId === undefined && !destination) {
				return { contextPending: false, owner, states: [] };
			}
			const scoped = owner === undefined ? providers : providers.filter(provider => provider.id === owner);
			return { contextPending: false, owner, states: scoped.map(provider => provider.store.catalogueState.read(reader)) };
		});
		const cancellation = new CancellationTokenSource(token);
		const timeout = disposableTimeout(() => cancellation.cancel(), 30_000);
		try {
			const settled = await waitForState(readiness, state => !state.contextPending && !state.states.includes('loading'), undefined, cancellation.token);
			if (automationId !== undefined && (settled.states.length === 0 || settled.states.some(state => state !== 'ready'))) {
				throw new AutomationUnavailableError(localize('automation.tool.providerNotReady', "Automation definitions could not be loaded from the selected Agent Host. List automations to check provider availability before trying again."));
			}
			if (automationId !== undefined && scope.phase === 'prepare' && settled.owner !== undefined) {
				this.confirmedOwners.set(scope.callId, settled.owner);
			}
		} catch (error) {
			if (cancellation.token.isCancellationRequested && !token.isCancellationRequested) {
				if (readiness.get().contextPending) {
					// No provider listed the calling conversation in time: let the tool report it as unresolved.
					return;
				}
				throw new AutomationUnavailableError(localize('automation.tool.providerLoadingTimeout', "Automation definitions are still loading. List automations to check provider readiness before trying again."));
			}
			throw error;
		} finally {
			timeout.dispose();
			cancellation.dispose();
		}
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
	}

	private runOnce(automation: IAutomationDescriptor, token?: CancellationToken): IAutomationRunOperation {
		const hold = this.acquireProviders?.();
		try {
			const operation = this.automationRunner.runOnce(automation, token);
			return {
				whenDispatched: operation.whenDispatched,
				whenCompleted: operation.whenCompleted.finally(() => hold?.dispose()),
			};
		} catch (error) {
			hold?.dispose();
			throw error;
		}
	}
}

type AutomationConfigureOutcomeEvent = {
	operation: 'create' | 'update' | 'unknown';
	outcome: 'created' | 'updated' | 'blocked' | 'failed';
};

type AutomationConfigureOutcomeClassification = {
	operation: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether configureAutomation attempted a create, update, or could not parse the operation.' };
	outcome: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether configureAutomation created, updated, was blocked before persistence, or failed unexpectedly.' };
	owner: 'ulugbekna';
	comment: 'Tracks configureAutomation outcomes without collecting arguments, definition content, model IDs, paths, or Automation identifiers.';
};

function logAutomationConfigureOutcome(
	telemetryService: ITelemetryService,
	operation: AutomationConfigureOutcomeEvent['operation'],
	outcome: AutomationConfigureOutcomeEvent['outcome'],
): void {
	telemetryService.publicLog2<AutomationConfigureOutcomeEvent, AutomationConfigureOutcomeClassification>('automation.configureOutcome', { operation, outcome });
}

function isAutomationsEnabled(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<boolean>(CHAT_AUTOMATIONS_ENABLED_SETTING) === true
		&& configurationService.getValue<boolean>(ChatAIDisabledSettingId) !== true;
}

function findSessionType(candidates: readonly IProviderSessionType[], providerId: string | undefined, sessionTypeId: string | undefined): IProviderSessionType | undefined {
	return candidates.find(candidate =>
		(providerId === undefined || candidate.providerId === providerId)
		&& (sessionTypeId === undefined || candidate.sessionType.id === sessionTypeId));
}

function automationTargetFromSession(session: ISession): AutomationTarget | undefined {
	if (session.isQuickChat?.get() === true) {
		return {
			kind: 'quickChat',
			providerId: session.providerId,
			sessionTypeId: session.sessionType,
		};
	}
	const workspace = session.workspace.get();
	return workspace ? {
		kind: 'workspace',
		folderUri: workspace.uri,
		providerId: session.providerId,
		sessionTypeId: session.sessionType,
		isolation: { kind: 'default' },
	} : undefined;
}

function parseSchedule(input: Record<string, unknown>, existing: IAutomationSchedule | undefined, required: boolean): IAutomationSchedule | undefined {
	const value = readOptionalObject(input, 'schedule');
	if (!value) {
		if (required) {
			throw new AutomationToolInputError('"schedule" is required when creating an automation.');
		}
		return undefined;
	}

	assertKnownProperties(value, ['interval', 'runAt', 'scheduleHour', 'scheduleMinute', 'scheduleDay', 'timeZone', 'cronExpression', 'cronTimeZone'], '"schedule"');
	const interval = readOptionalEnum(value, 'interval', automationIntervals) ?? existing?.interval;
	if (!interval) {
		throw new AutomationToolInputError('"schedule.interval" is required when creating an automation.');
	}
	if (interval === 'once') {
		assertPropertiesAbsent(value, ['scheduleHour', 'scheduleMinute', 'scheduleDay', 'timeZone', 'cronExpression', 'cronTimeZone'], 'A one-time schedule');
		let runAt: string;
		try {
			runAt = validateAutomationRunAt(readOptionalNonEmptyString(value, 'runAt') ?? existing?.runAt);
		} catch (error) {
			throw new AutomationToolInputError(error instanceof Error ? error.message : String(error));
		}
		return { interval, runAt, scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 };
	}
	assertPropertiesAbsent(value, ['runAt'], 'A recurring or manual schedule');
	const scheduleHour = readOptionalInteger(value, 'scheduleHour', 0, 23) ?? existing?.scheduleHour ?? 9;
	const scheduleMinute = readOptionalInteger(value, 'scheduleMinute', 0, 59) ?? existing?.scheduleMinute ?? 0;
	const scheduleDay = readOptionalInteger(value, 'scheduleDay', 0, 6) ?? existing?.scheduleDay ?? 1;
	if (interval === 'cron') {
		const cronExpression = readOptionalRequiredText(value, 'cronExpression') ?? existing?.cronExpression;
		const cronTimeZone = readOptionalNonEmptyString(value, 'cronTimeZone') ?? existing?.cronTimeZone;
		if (!cronExpression?.trim()) {
			throw new AutomationToolInputError('"schedule.cronExpression" is required for cron schedules.');
		}
		const error = getAutomationCronValidationError(cronExpression, cronTimeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
		if (error) {
			throw new AutomationToolInputError(error);
		}
		return { interval, scheduleHour, scheduleMinute, scheduleDay, cronExpression, ...(cronTimeZone !== undefined ? { cronTimeZone } : {}) };
	}

	const timeZone = readOptionalEnum(value, 'timeZone', ['UTC'] as const) ?? existing?.timeZone;
	if (interval === 'weekdays' && timeZone !== undefined) {
		throw new AutomationToolInputError('Weekday schedules use local time and do not support "timeZone".');
	}
	return { interval, scheduleHour, scheduleMinute, scheduleDay, ...(timeZone ? { timeZone } : {}) };
}

function parseTarget(input: Record<string, unknown>, existing: IAutomationDescriptor | undefined, currentTarget: AutomationTarget | undefined, hasContext: boolean): AutomationTarget | undefined {
	const value = readOptionalObject(input, 'target');
	if (!value) {
		if (!existing && !currentTarget && hasContext) {
			throw new AutomationContextUnresolvedError('The current session does not have a resolved automation target.');
		}
		return existing ? undefined : currentTarget;
	}

	assertKnownProperties(value, ['kind', 'folderUri', 'providerId', 'sessionTypeId', 'isolation', 'branch'], '"target"');
	const kind = readRequiredEnum(value, 'kind', ['currentChat', 'currentSession', 'workspace', 'quickChat'] as const);
	if (kind === 'currentSession' || kind === 'currentChat') {
		assertPropertiesAbsent(value, ['folderUri', 'providerId', 'sessionTypeId', 'isolation', 'branch'], 'A currentSession target');
		if (!currentTarget) {
			const message = 'The current session does not have a resolved automation target.';
			throw hasContext ? new AutomationContextUnresolvedError(message) : new AutomationToolInputError(message);
		}
		return currentTarget;
	}

	if (kind === 'quickChat') {
		assertPropertiesAbsent(value, ['folderUri', 'isolation', 'branch'], 'A quickChat target');
		const existingTarget = existing?.target.kind === 'quickChat' ? existing.target : undefined;
		const providerId = readOptionalNonEmptyString(value, 'providerId') ?? existingTarget?.providerId ?? currentTarget?.providerId;
		const sessionTypeId = readOptionalNonEmptyString(value, 'sessionTypeId') ?? existingTarget?.sessionTypeId ?? currentTarget?.sessionTypeId;
		if (!providerId || !sessionTypeId) {
			throw new AutomationToolInputError('A quickChat target requires "providerId" and "sessionTypeId".');
		}
		return { kind: 'quickChat', providerId, sessionTypeId };
	}

	const existingTarget = existing?.target.kind === 'workspace' ? existing.target : undefined;
	const sessionTarget = currentTarget?.kind === 'workspace' ? currentTarget : undefined;
	const baseTarget = existingTarget ?? sessionTarget;
	const folderUriValue = readOptionalNonEmptyString(value, 'folderUri');
	const folderUri = folderUriValue ? parseUri(folderUriValue, 'target.folderUri') : baseTarget?.folderUri;
	if (!folderUri) {
		throw new AutomationToolInputError('A workspace target requires "folderUri".');
	}
	const providerId = readOptionalNonEmptyString(value, 'providerId') ?? baseTarget?.providerId;
	const sessionTypeId = readOptionalNonEmptyString(value, 'sessionTypeId') ?? baseTarget?.sessionTypeId;
	const isolationKind = readOptionalEnum(value, 'isolation', automationIsolationKinds) ?? baseTarget?.isolation.kind ?? 'default';
	const branch = readOptionalNonEmptyString(value, 'branch')
		?? (baseTarget?.isolation.kind === 'worktree' ? baseTarget.isolation.branch : undefined);
	if (isolationKind !== 'worktree' && readOptionalNonEmptyString(value, 'branch') !== undefined) {
		throw new AutomationToolInputError('"target.branch" is only valid with worktree isolation.');
	}
	let isolation: AutomationWorkspaceIsolation;
	if (isolationKind === 'worktree') {
		if (!branch) {
			throw new AutomationToolInputError('A workspace target with worktree isolation requires "branch".');
		}
		isolation = { kind: 'worktree', branch };
	} else {
		isolation = { kind: isolationKind };
	}
	return { kind: 'workspace', folderUri, providerId, sessionTypeId, isolation };
}

function parseSessionTemplate(input: Record<string, unknown>): IAutomationSessionTemplate | null | undefined {
	const value = input.sessionTemplate;
	if (value === undefined || value === null) {
		return value;
	}
	if (!isRecord(value)) {
		throw new AutomationToolInputError('"sessionTemplate" must be an object or null.');
	}
	assertKnownProperties(value, ['modelId', 'modelConfiguration', 'agent', 'config'], '"sessionTemplate"');
	const modelId = readOptionalNullableNonEmptyString(value, 'modelId');
	const modelConfiguration = parseSessionTemplateConfiguration(value.modelConfiguration, 'sessionTemplate.modelConfiguration');
	if (modelConfiguration !== undefined && !isAutomationModelConfiguration(modelConfiguration)) {
		throw new AutomationToolInputError('"sessionTemplate.modelConfiguration" must contain only JSON primitive values.');
	}
	if (modelConfiguration && !modelId) {
		throw new AutomationToolInputError('"sessionTemplate.modelConfiguration" requires "sessionTemplate.modelId".');
	}

	const rawAgent = value.agent;
	let agent: IAutomationSessionTemplate['agent'];
	if (rawAgent !== undefined && rawAgent !== null) {
		if (!isRecord(rawAgent)) {
			throw new AutomationToolInputError('"sessionTemplate.agent" must be an object or null.');
		}
		assertKnownProperties(rawAgent, ['uri'], '"sessionTemplate.agent"');
		const uri = readOptionalNonEmptyString(rawAgent, 'uri');
		if (!uri) {
			throw new AutomationToolInputError('"sessionTemplate.agent.uri" is required.');
		}
		agent = { uri };
	}

	const config = parseSessionTemplateConfiguration(value.config, 'sessionTemplate.config');
	return {
		...(modelId ? { modelId } : {}),
		...(modelConfiguration ? { modelConfiguration } : {}),
		...(agent ? { agent } : {}),
		...(config ? { config } : {}),
	};
}

function parseSessionTemplateConfiguration(rawConfig: unknown, field: string): Readonly<Record<string, unknown>> | undefined {
	if (rawConfig !== undefined && rawConfig !== null) {
		if (!isRecord(rawConfig)) {
			throw new AutomationToolInputError(`"${field}" must be an object or null.`);
		}
		const cloneState = { nodes: 0, rootField: field };
		assertJsonComplexity(field, cloneState, 0);
		const config = cloneJsonObject(rawConfig, field, cloneState, 0);
		if (JSON.stringify(config).length > MAX_SESSION_TEMPLATE_CONFIG_LENGTH) {
			throw new AutomationToolInputError(`"${field}" must not exceed ${MAX_SESSION_TEMPLATE_CONFIG_LENGTH} characters.`);
		}
		return config;
	}
	return undefined;
}

function cloneJsonObject(value: Record<string, unknown>, field: string, state: { nodes: number; readonly rootField: string }, depth: number): Record<string, unknown> {
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) {
		throw new AutomationToolInputError(`"${field}" must contain only JSON values.`);
	}
	return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, cloneJsonValue(entry, `${field}.${key}`, state, depth + 1)]));
}

function cloneJsonValue(value: unknown, field: string, state: { nodes: number; readonly rootField: string }, depth: number): unknown {
	assertJsonComplexity(field, state, depth);
	if (value === null || typeof value === 'string' || typeof value === 'boolean') {
		return value;
	}
	if (typeof value === 'number' && Number.isFinite(value)) {
		return value;
	}
	if (Array.isArray(value)) {
		return value.map((entry, index) => cloneJsonValue(entry, `${field}[${index}]`, state, depth + 1));
	}
	if (isRecord(value)) {
		return cloneJsonObject(value, field, state, depth);
	}
	throw new AutomationToolInputError(`"${field}" must be JSON-safe.`);
}

function assertJsonComplexity(field: string, state: { nodes: number; readonly rootField: string }, depth: number): void {
	if (depth > MAX_SESSION_TEMPLATE_CONFIG_DEPTH) {
		throw new AutomationToolInputError(`"${field}" exceeds the maximum nesting depth of ${MAX_SESSION_TEMPLATE_CONFIG_DEPTH}.`);
	}
	state.nodes++;
	if (state.nodes > MAX_SESSION_TEMPLATE_CONFIG_NODES) {
		throw new AutomationToolInputError(`"${state.rootField}" must not contain more than ${MAX_SESSION_TEMPLATE_CONFIG_NODES} values.`);
	}
}

function parseUri(value: string, field: string): URI {
	try {
		const uri = URI.parse(value, true);
		if (!uri.scheme) {
			throw new Error('URI has no scheme.');
		}
		return uri;
	} catch {
		throw new AutomationToolInputError(`"${field}" must be a valid absolute URI.`);
	}
}

function toAutomationToolOutput(automation: IAutomationDescriptor): IAutomationToolOutput {
	const target: IAutomationToolOutput['target'] = automation.target.kind === 'workspace'
		? {
			kind: 'workspace',
			folderUri: automation.target.folderUri.toString(),
			providerId: automation.target.providerId ?? null,
			sessionTypeId: automation.target.sessionTypeId ?? null,
			isolation: automation.target.isolation,
		}
		: {
			kind: 'quickChat',
			providerId: automation.target.providerId,
			sessionTypeId: automation.target.sessionTypeId,
		};
	return {
		id: automation.id,
		name: automation.name,
		prompt: automation.prompt,
		...(automation.purpose ? { purpose: automation.purpose } : {}),
		...(automation.conversation ? { conversation: serializeConversation(automation.conversation) } : {}),
		...(automation.oneTimeRunId ? { oneTimeRunId: automation.oneTimeRunId } : {}),
		...(automation.oneTimeDispatchedAt ? { oneTimeDispatchedAt: automation.oneTimeDispatchedAt } : {}),
		...(automation.oneTimeDispatchRejectedAt ? { oneTimeDispatchRejectedAt: automation.oneTimeDispatchRejectedAt } : {}),
		schedule: automation.schedule,
		...(automation.cloudTrigger ? { cloudTrigger: automation.cloudTrigger } : {}),
		target,
		...(automation.sessionTemplate
			? { sessionTemplate: automation.sessionTemplate }
			: {
				modelId: automation.modelId ?? null,
				mode: automation.mode ?? null,
				permissionLevel: automation.permissionLevel ?? null,
			}),
		disableConditions: automation.disableConditions ?? [],
		enabled: automation.enabled,
		...(automation.continueSession ? { continueSession: true as const } : {}),
		createdAt: automation.createdAt,
		updatedAt: automation.updatedAt,
		lastRunAt: automation.lastRunAt ?? null,
		nextRunAt: automation.nextRunAt ?? null,
		...(automation.readOnlyReason ? { readOnlyReason: automation.readOnlyReason } : {}),
	};
}

function serializeConversation(conversation: IAutomationDescriptor['conversation']): IAutomationToolOutput['conversation'] {
	return conversation ? { sessionResource: conversation.sessionResource.toString(), chatResource: conversation.chatResource.toString() } : undefined;
}

function scheduledRequestOperationId(origin: URI, callId: string): string {
	return JSON.stringify([getComparisonKey(origin), callId]);
}

function getUncertainAutomationRun(automation: IAutomationDescriptor, automationService: IAutomationService): string | undefined {
	const configuration = automationService.getProviderConfiguration?.(automation.target.providerId);
	return configuration ? uncertainAutomationRuns.get(configuration)?.get(automation.id) : undefined;
}

function toAutomationListToolOutput(automation: IAutomationDescriptor, automationService: IAutomationService): IAutomationListToolOutput {
	const activeRun = automationService.getActiveRunFor(automation.id);
	return {
		...toAutomationToolOutput(automation),
		...(activeRun ? { activeRun: { id: activeRun.id, status: activeRun.status, startedAt: activeRun.startedAt } } : {}),
		availableOperations: [
			...(automationService.canRunAutomation(automation.id) && getUncertainAutomationRun(automation, automationService) === undefined ? ['run'] as const : []),
			...(automationService.canUpdateAutomation(automation.id) ? ['update'] as const : []),
			...(automationService.canDeleteAutomation(automation.id) ? ['delete'] as const : []),
		],
	};
}

function toAutomationConfiguredData(automation: IAutomationDescriptor, operation: IChatAutomationConfiguredData['operation']): IChatAutomationConfiguredData {
	return {
		kind: 'automationConfigured',
		automationId: automation.id,
		automationName: automation.name,
		operation,
	};
}

function automationToolResult(value: string): IToolResult {
	return { content: [{ kind: 'text', value }] };
}

function automationUnknownOutcome(message: string, automation?: IAutomationDescriptor): IToolResult {
	const result = automationToolResult(JSON.stringify({
		status: 'unknown', message,
		...(automation ? { automation: { id: automation.id, name: automation.name } } : {}),
	}));
	result.toolResultMessage = localize('automation.tool.unknown', "The request outcome is unknown. Refresh automations before submitting another request.");
	return result;
}

function automationToolError(message: string): IToolResult {
	return {
		content: [{ kind: 'text', value: message }],
		toolResultError: message,
		toolResultMessage: localize('automation.tool.error', "Automation request failed"),
	};
}

function automationToolCancelled(): IToolResult {
	const result = automationToolResult(JSON.stringify({
		status: 'cancelled',
		message: 'The automation change was cancelled. No changes were made.',
	}));
	result.toolResultMessage = localize('automation.tool.cancelled', "Automation change cancelled");
	return result;
}

function automationListCancelled(): IToolResult {
	const result = automationToolResult(JSON.stringify({ status: 'cancelled' }));
	result.toolResultMessage = localize('automation.tool.list.cancelled', "Listing automations cancelled");
	return result;
}

function automationDeleteCancelled(): IToolResult {
	const result = automationToolResult(JSON.stringify({
		status: 'cancelled',
		message: 'The automation was not deleted.',
	}));
	result.toolResultMessage = localize('automation.tool.delete.cancelled', "Automation deletion cancelled");
	return result;
}

function automationRunCancelled(): IToolResult {
	const result = automationToolResult(JSON.stringify({
		status: 'cancelled',
		message: 'The automation was not started.',
	}));
	result.toolResultMessage = localize('automation.tool.run.cancelled', "Automation run cancelled");
	return result;
}

function automationAlreadyRunning(automation: IAutomationDescriptor, run: IAutomationRun): IToolResult {
	const result = automationToolResult(JSON.stringify({
		status: 'already_running',
		automation: { id: automation.id, name: automation.name },
		run: {
			id: run.id,
			status: run.status,
			sessionResource: run.sessionResource?.toString() ?? null,
		},
	}, undefined, 2));
	result.toolResultMessage = localize('automation.tool.run.alreadyRunningResult', "Automation {0} is already running", automation.name);
	return result;
}

/** Turns a dispatch that never produced a session into an actionable agent-facing message. */
function automationNotStarted(automation: IAutomationDescriptor, dispatch: IAutomationRunDispatch & { kind: 'notStarted' }): IToolResult {
	if (dispatch.reason === 'cancelled') {
		return automationRunCancelled();
	}
	if (dispatch.reason === 'deleted') {
		return automationToolError(`Automation "${automation.id}" no longer exists.`);
	}
	if (dispatch.reason === 'targetUnavailable') {
		return automationToolError(`Automation "${automation.id}" did not start. Its configured agent is unavailable.`);
	}
	return automationToolError(dispatch.run?.errorMessage
		? `Automation "${automation.id}" failed to start: ${dispatch.run.errorMessage}`
		: `Automation "${automation.id}" failed to start.`);
}

function resolveAutomationInput(automationService: IAutomationService, rawInput: unknown, toolName: 'runAutomation' | 'deleteAutomation'): IAutomationDescriptor {
	if (!isRecord(rawInput)) {
		throw new AutomationToolInputError(`${toolName} input must be an object.`);
	}
	assertKnownProperties(rawInput, ['automationId'], `${toolName} input`);
	const automationId = readOptionalNonEmptyString(rawInput, 'automationId');
	if (!automationId) {
		throw new AutomationToolInputError('"automationId" is required.');
	}
	const automation = automationService.getAutomation(automationId);
	if (!automation) {
		throw new AutomationToolInputError(`Automation "${automationId}" does not exist. Call listAutomations to refresh the available IDs.`);
	}
	return automation;
}

function assertKnownProperties(value: object, properties: readonly string[], field: string): void {
	const known = new Set(properties);
	const unexpected = Object.keys(value).find(key => !known.has(key));
	if (unexpected) {
		throw new AutomationToolInputError(`${field} has an unsupported "${unexpected}" property.`);
	}
}

function assertPropertiesAbsent(value: Record<string, unknown>, properties: readonly string[], field: string): void {
	const present = properties.find(property => value[property] !== undefined);
	if (present) {
		throw new AutomationToolInputError(`${field} cannot include "${present}".`);
	}
}

function readOptionalObject(value: Record<string, unknown>, property: string): Record<string, unknown> | undefined {
	const candidate = value[property];
	if (candidate === undefined) {
		return undefined;
	}
	if (!isRecord(candidate)) {
		throw new AutomationToolInputError(`"${property}" must be an object.`);
	}
	return candidate;
}

function readOptionalRequiredText(value: Record<string, unknown>, property: string): string | undefined {
	const candidate = value[property];
	if (candidate === undefined) {
		return undefined;
	}
	if (typeof candidate !== 'string' || candidate.trim() === '') {
		throw new AutomationToolInputError(`"${property}" must be a non-empty string.`);
	}
	return candidate;
}

function readOptionalNonEmptyString(value: Record<string, unknown>, property: string): string | undefined {
	const candidate = readOptionalRequiredText(value, property);
	return candidate?.trim();
}

function readOptionalNullableNonEmptyString(value: Record<string, unknown>, property: string): string | null | undefined {
	const candidate = value[property];
	if (candidate === undefined || candidate === null) {
		return candidate;
	}
	if (typeof candidate !== 'string' || candidate.trim() === '') {
		throw new AutomationToolInputError(`"${property}" must be a non-empty string or null.`);
	}
	return candidate.trim();
}

function readOptionalBoolean(value: Record<string, unknown>, property: string): boolean | undefined {
	const candidate = value[property];
	if (candidate === undefined) {
		return undefined;
	}
	if (typeof candidate !== 'boolean') {
		throw new AutomationToolInputError(`"${property}" must be a boolean.`);
	}
	return candidate;
}

function readOptionalInteger(value: Record<string, unknown>, property: string, minimum: number, maximum: number): number | undefined {
	const candidate = value[property];
	if (candidate === undefined) {
		return undefined;
	}
	if (typeof candidate !== 'number' || !Number.isInteger(candidate) || candidate < minimum || candidate > maximum) {
		throw new AutomationToolInputError(`"${property}" must be an integer from ${minimum} through ${maximum}.`);
	}
	return candidate;
}

function readDisableConditions(value: Record<string, unknown>, existing?: IAutomationDescriptor['disableConditions']): AutomationAfterDateCondition[] | undefined {
	const candidate = value.disableConditions;
	if (candidate === undefined) {
		return undefined;
	}
	if (!isAutomationDisableConditions(candidate)) {
		throw new AutomationToolInputError(getAutomationDisableConditionsError(candidate)!);
	}
	for (const condition of candidate) {
		assertKnownProperties(condition, ['kind', 'date'], 'disableConditions');
	}
	const date = getAutomationAfterDate(candidate);
	if (date !== undefined && date !== getAutomationAfterDate(existing) && Date.parse(date) <= Date.now()) {
		throw new AutomationToolInputError(localize('automation.tool.conditions.futureDate', "The final date must be in the future."));
	}
	return candidate;
}

function appendDisableConditionsConfirmation(message: MarkdownString, conditions: IAutomationDescriptor['disableConditions'], enabled: boolean): MarkdownString {
	if (conditions !== undefined) {
		const date = getAutomationAfterDate(conditions);
		const summary = date !== undefined
			? localize('automation.tool.conditions.finalDate', "Disable scheduling at {0}.", date)
			: localize('automation.tool.conditions.none', "No scheduling end date.");
		message.appendMarkdown(`\n\n${summary}`);
	}
	if (enabled && isAutomationAfterDateExpired(conditions)) {
		message.appendMarkdown('\n\n' + localize('automation.tool.conditions.expired', "The final date has passed. The host will disable scheduling immediately. Change or remove the final date to resume scheduled runs."));
	}
	return message;
}

function readRequiredEnum<const T extends string>(value: Record<string, unknown>, property: string, allowed: readonly T[]): T {
	const candidate = readOptionalEnum(value, property, allowed);
	if (candidate === undefined) {
		throw new AutomationToolInputError(`"${property}" is required.`);
	}
	return candidate;
}

function readOptionalEnum<const T extends string>(value: Record<string, unknown>, property: string, allowed: readonly T[]): T | undefined {
	const candidate = value[property];
	if (candidate === undefined) {
		return undefined;
	}
	if (!isAllowedString(candidate, allowed)) {
		throw new AutomationToolInputError(`"${property}" must be one of: ${allowed.join(', ')}.`);
	}
	return candidate;
}

function readOptionalNullableEnum<const T extends string>(value: Record<string, unknown>, property: string, allowed: readonly T[]): T | null | undefined {
	const candidate = value[property];
	if (candidate === undefined || candidate === null) {
		return candidate;
	}
	if (!isAllowedString(candidate, allowed)) {
		throw new AutomationToolInputError(`"${property}" must be null or one of: ${allowed.join(', ')}.`);
	}
	return candidate;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isAllowedString<const T extends string>(value: unknown, allowed: readonly T[]): value is T {
	return typeof value === 'string' && allowed.some(candidate => candidate === value);
}

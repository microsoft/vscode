/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../../base/common/observable.js';
import { isObject } from '../../../../../../base/common/types.js';
import { IAgentHostEnablementService } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { getGlobalConfigurationValue, inspectValue } from '../../../../../../platform/agentHost/common/agentHostConfigurationSync.js';
import { AgentHostDefaultUrlAllowRulesConfigKey, AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey, platformRootSchema, TERMINAL_AUTO_APPROVE_SETTING_ID, TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID, URL_AUTO_APPROVE_SETTING_ID } from '../../../../../../platform/agentHost/common/agentHostSchema.js';
import { isWebFetchRule, urlApprovalsToWebFetchRules } from '../../../../../../platform/agentHost/common/permissionRules.js';
import { isShellRule, terminalRulesToShellPermissions } from '../../../../../../platform/agentHost/common/terminalPermissionRules.js';
import { SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { AgentHostCopilotExecutionSubagentEnabledSettingId, AgentHostCopilotExecutionSubagentModelSettingId, AgentHostCopilotLocalMemoryEnabledSettingId, AgentHostCopilotMemoryModeSettingId, AgentHostCopilotModelCapabilityOverridesSettingId, AgentHostCopilotProgressUpdatesPromptSettingId, AgentHostCopilotSdkLogLevelSettingId, AgentHostOpus48PromptEnabledSettingId, CopilotSearchSubagentEnabledSettingId, CopilotSearchSubagentGrepNudgeSettingId, CopilotSearchSubagentModelSettingId, CopilotExploreAgentEnabledSettingId, AgentHostShellToolInitScriptEnabledSettingId, CopilotAdaptivePromptCacheVariantSettingId, CopilotCompactionAtRunEndEnabledSettingId, CopilotContextManagementVariantSettingId, CopilotNextActionPredictionRolloutSettingId, CopilotHydraFusionHistoryScoringEnabledSettingId, CopilotSecurityReviewSecretDetectionEnabledSettingId, CopilotCodeReviewAgentEnabledSettingId, CopilotAutoModeTierOverrideSettingId, CopilotClaudeAdvisorEnabledSettingId, CopilotCliConfigKey, CopilotIndexedSearchEnabledSettingId, CopilotLocalIndexEnabledSettingId, CopilotSummarizeThresholdSettingId, DEFAULT_COPILOT_EXECUTION_SUBAGENT_MODEL, normalizeBackgroundCompactionThreshold, type CopilotCliModelCapabilityOverrides, type CopilotMemoryMode, type CopilotSdkLogLevelSetting } from '../../../../../../platform/agentHost/common/copilotCliConfig.js';
import { LocalModelEnabledSettingId, LocalModelLlamaServerPathSettingId, LocalModelUseInAutoSettingId } from '../../../../../../platform/agentHost/common/localModel.js';
import { IConfigurationService, isConfigured } from '../../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IDefaultAccountService } from '../../../../../../platform/defaultAccount/common/defaultAccount.js';
import { type IUrlApprovalSettings } from '../../../../../../platform/url/common/urlApprovalPatterns.js';
import { IWorkbenchContribution } from '../../../../../../workbench/common/contributions.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import { AgentHostRootConfigForwarder, type IForwardedRootConfigKey } from './agentHostRootConfigForwarder.js';

/**
 * Forwards Copilot-CLI settings into root config and mirrors local-window URL and terminal approvals.
 * The shared {@link AgentHostRootConfigForwarder} handles schema gating, hydration retries, and loop guards.
 */
export class AgentHostCopilotCliSettingsContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.agentHostCopilotCliSettings';

	private readonly _forwarder: AgentHostRootConfigForwarder;

	constructor(
		@IAgentHostService agentHostService: IAgentHostService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IAgentHostEnablementService private readonly _agentHostEnablementService: IAgentHostEnablementService,
		@IDefaultAccountService private readonly _defaultAccountService: IDefaultAccountService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
	) {
		super();

		const localPermissionKeys: readonly IForwardedRootConfigKey[] = !environmentService.remoteAuthority ? [
			{
				key: SessionConfigKey.Permissions,
				computeValue: () => {
					const rootState = agentHostService.rootState.value;
					if (!rootState || rootState instanceof Error || !rootState.config) {
						return undefined;
					}
					const stored = rootState.config.values[SessionConfigKey.Permissions];
					const permissions = platformRootSchema.validate(SessionConfigKey.Permissions, stored) ? stored : undefined;
					const approvals = getGlobalConfigurationValue<Record<string, boolean | IUrlApprovalSettings>>(this._configurationService, URL_AUTO_APPROVE_SETTING_ID) ?? {};
					const userRules = inspectValue<Record<string, boolean | null | { approve: boolean; matchCommandLine?: boolean }>>(this._configurationService, TERMINAL_AUTO_APPROVE_SETTING_ID)?.[0] ?? {};
					const webFetchPermissions = urlApprovalsToWebFetchRules(approvals);
					const shellPermissions = terminalRulesToShellPermissions(userRules);
					return {
						allow: [...(permissions?.allow ?? []).filter(rule => !isWebFetchRule(rule) && !isShellRule(rule)), ...webFetchPermissions.allow, ...shellPermissions.allow],
						ask: [...(permissions?.ask ?? []).filter(rule => !isWebFetchRule(rule) && !isShellRule(rule)), ...webFetchPermissions.ask, ...shellPermissions.ask],
						deny: permissions?.deny ?? [],
					};
				},
				// The URL approvals above fall back to the registered defaults; name those rules so the host can tell them from saved ones.
				computeCompanions: () => ({
					[AgentHostDefaultUrlAllowRulesConfigKey]: inspectValue(this._configurationService, URL_AUTO_APPROVE_SETTING_ID) ? []
						: urlApprovalsToWebFetchRules(getGlobalConfigurationValue<Record<string, boolean | IUrlApprovalSettings>>(this._configurationService, URL_AUTO_APPROVE_SETTING_ID) ?? {}).allow,
				}),
				registerTriggers: (store, push) => {
					this._pushOnSettingChange(store, push, URL_AUTO_APPROVE_SETTING_ID);
					this._pushOnSettingChange(store, push, TERMINAL_AUTO_APPROVE_SETTING_ID);
				},
			},
			{
				key: AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey,
				computeValue: () => getGlobalConfigurationValue<boolean>(this._configurationService, TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID) === true,
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID),
			},
		] : [];
		const keys: readonly IForwardedRootConfigKey[] = [
			...localPermissionKeys,
			{
				key: CopilotCliConfigKey.CopilotSdkLogLevel,
				computeValue: () => this._configurationService.getValue<CopilotSdkLogLevelSetting>(AgentHostCopilotSdkLogLevelSettingId) ?? 'info',
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, AgentHostCopilotSdkLogLevelSettingId),
			},
			{
				key: CopilotCliConfigKey.Opus48Prompt,
				computeValue: () => this._configurationService.getValue<boolean>(AgentHostOpus48PromptEnabledSettingId) === true,
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, AgentHostOpus48PromptEnabledSettingId),
			},
			{
				key: CopilotCliConfigKey.AdaptivePromptCacheVariant,
				computeValue: () => {
					const value = this._configurationService.getValue<unknown>(CopilotAdaptivePromptCacheVariantSettingId);
					return typeof value === 'string' ? value.trim() : '';
				},
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, CopilotAdaptivePromptCacheVariantSettingId),
			},
			{
				key: CopilotCliConfigKey.CompactionAtRunEnd,
				computeValue: () => this._configurationService.getValue<boolean>(CopilotCompactionAtRunEndEnabledSettingId) === true,
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, CopilotCompactionAtRunEndEnabledSettingId),
			},
			{
				key: CopilotCliConfigKey.ContextManagementVariant,
				computeValue: () => {
					const value = this._configurationService.getValue<unknown>(CopilotContextManagementVariantSettingId);
					return typeof value === 'string' ? value.trim() : '';
				},
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, CopilotContextManagementVariantSettingId),
			},
			{
				key: CopilotCliConfigKey.NextActionPredictionRollout,
				computeValue: () => {
					const value = this._configurationService.getValue<unknown>(CopilotNextActionPredictionRolloutSettingId);
					return value === true ? 'on' : value === false ? 'off' : '';
				},
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, CopilotNextActionPredictionRolloutSettingId),
			},
			{
				key: CopilotCliConfigKey.HydraFusionHistoryScoring,
				computeValue: () => this._configurationService.getValue<boolean>(CopilotHydraFusionHistoryScoringEnabledSettingId) === true,
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, CopilotHydraFusionHistoryScoringEnabledSettingId),
			},
			{
				key: CopilotCliConfigKey.SecurityReviewSecretDetection,
				computeValue: () => this._defaultAccountService.policyData?.chat_preview_features_enabled !== false
					&& this._configurationService.getValue<boolean>(CopilotSecurityReviewSecretDetectionEnabledSettingId) === true,
				registerTriggers: (store, push) => {
					this._pushOnSettingChange(store, push, CopilotSecurityReviewSecretDetectionEnabledSettingId);
					store.add(this._defaultAccountService.onDidChangePolicyData(push));
				},
			},
			{
				key: CopilotCliConfigKey.CodeReviewAgent,
				computeValue: () => this._defaultAccountService.policyData?.chat_preview_features_enabled !== false
					&& this._configurationService.getValue<boolean>(CopilotCodeReviewAgentEnabledSettingId) === true,
				registerTriggers: (store, push) => {
					this._pushOnSettingChange(store, push, CopilotCodeReviewAgentEnabledSettingId);
					store.add(this._defaultAccountService.onDidChangePolicyData(push));
				},
			},
			{
				key: CopilotCliConfigKey.ProgressUpdatesPromptDefaultControlled,
				computeValue: () => this._isDefaultControlled(AgentHostCopilotProgressUpdatesPromptSettingId),
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, AgentHostCopilotProgressUpdatesPromptSettingId),
			},
			{
				key: CopilotCliConfigKey.ProgressUpdatesPrompt,
				computeValue: () => this._configurationService.getValue<boolean>(AgentHostCopilotProgressUpdatesPromptSettingId) === true,
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, AgentHostCopilotProgressUpdatesPromptSettingId),
			},
			{
				key: CopilotCliConfigKey.ClaudeAdvisor,
				computeValue: () => this._configurationService.getValue<boolean>(CopilotClaudeAdvisorEnabledSettingId) === true,
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, CopilotClaudeAdvisorEnabledSettingId),
			},
			{
				key: CopilotCliConfigKey.IndexedSearch,
				computeValue: () => this._configurationService.getValue<boolean>(CopilotIndexedSearchEnabledSettingId) !== false,
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, CopilotIndexedSearchEnabledSettingId),
			},
			{
				key: CopilotCliConfigKey.SearchSubagent,
				computeValue: () => this._configurationService.getValue<boolean>(CopilotSearchSubagentEnabledSettingId) === true,
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, CopilotSearchSubagentEnabledSettingId),
			},
			{
				key: CopilotCliConfigKey.SearchSubagentGrepNudge,
				computeValue: () => this._configurationService.getValue<boolean>(CopilotSearchSubagentGrepNudgeSettingId) === true,
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, CopilotSearchSubagentGrepNudgeSettingId),
			},
			{
				key: CopilotCliConfigKey.SearchSubagentModel,
				computeValue: () => this._configurationService.getValue<string>(CopilotSearchSubagentModelSettingId) ?? '',
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, CopilotSearchSubagentModelSettingId),
			},
			{
				key: CopilotCliConfigKey.ExploreAgent,
				computeValue: () => this._configurationService.getValue<boolean>(CopilotExploreAgentEnabledSettingId) !== false,
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, CopilotExploreAgentEnabledSettingId),
			},
			{
				key: CopilotCliConfigKey.ExecutionSubagentDefaultControlled,
				computeValue: () => this._isDefaultControlled(AgentHostCopilotExecutionSubagentEnabledSettingId),
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, AgentHostCopilotExecutionSubagentEnabledSettingId),
			},
			{
				key: CopilotCliConfigKey.ExecutionSubagent,
				computeValue: () => this._configurationService.getValue<boolean>(AgentHostCopilotExecutionSubagentEnabledSettingId) === true,
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, AgentHostCopilotExecutionSubagentEnabledSettingId),
			},
			{
				key: CopilotCliConfigKey.ExecutionSubagentModelDefaultControlled,
				computeValue: () => this._isDefaultControlled(AgentHostCopilotExecutionSubagentModelSettingId),
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, AgentHostCopilotExecutionSubagentModelSettingId),
			},
			{
				key: CopilotCliConfigKey.ExecutionSubagentModel,
				computeValue: () => this._configurationService.getValue<string>(AgentHostCopilotExecutionSubagentModelSettingId)?.trim() ?? DEFAULT_COPILOT_EXECUTION_SUBAGENT_MODEL,
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, AgentHostCopilotExecutionSubagentModelSettingId),
			},
			{
				key: CopilotCliConfigKey.LocalIndexEnabled,
				computeValue: () => getGlobalConfigurationValue<boolean>(this._configurationService, CopilotLocalIndexEnabledSettingId) ?? true,
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, CopilotLocalIndexEnabledSettingId),
			},
			{
				key: CopilotCliConfigKey.LocalMemory,
				computeValue: () => this._defaultAccountService.policyData?.chat_preview_features_enabled !== false
					&& this._configurationService.getValue<boolean>(AgentHostCopilotLocalMemoryEnabledSettingId) === true,
				registerTriggers: (store, push) => {
					this._pushOnSettingChange(store, push, AgentHostCopilotLocalMemoryEnabledSettingId);
					store.add(this._defaultAccountService.onDidChangePolicyData(push));
				},
			},
			{
				key: CopilotCliConfigKey.MemoryModeDefaultControlled,
				computeValue: () => this._isDefaultControlled(AgentHostCopilotMemoryModeSettingId),
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, AgentHostCopilotMemoryModeSettingId),
			},
			{
				key: CopilotCliConfigKey.MemoryMode,
				computeValue: () => this._configurationService.getValue<CopilotMemoryMode>(AgentHostCopilotMemoryModeSettingId) === 'user-prompt' ? 'user-prompt' : 'system-prompt',
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, AgentHostCopilotMemoryModeSettingId),
			},
			{
				key: CopilotCliConfigKey.AutoModeTierOverride,
				computeValue: () => this._configurationService.getValue<string | null>(CopilotAutoModeTierOverrideSettingId) ?? '',
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, CopilotAutoModeTierOverrideSettingId),
			},
			{
				key: CopilotCliConfigKey.ModelCapabilityOverrides,
				computeValue: () => {
					const value = this._configurationService.getValue<CopilotCliModelCapabilityOverrides>(AgentHostCopilotModelCapabilityOverridesSettingId);
					return isObject(value) ? value : {};
				},
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, AgentHostCopilotModelCapabilityOverridesSettingId),
			},
			{
				// The host applies a published shell init script only while this is
				// true. Like every forwarded key it is client-writable root config,
				// so it is the user's opt-in mirrored to the host, not authorization.
				key: CopilotCliConfigKey.EnableShellInitScript,
				computeValue: () => this._configurationService.getValue<boolean>(AgentHostShellToolInitScriptEnabledSettingId) === true,
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, AgentHostShellToolInitScriptEnabledSettingId),
			},
			{
				key: CopilotCliConfigKey.LocalModelEnabled,
				computeValue: () => this._configurationService.getValue<boolean>(LocalModelEnabledSettingId) === true,
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, LocalModelEnabledSettingId),
			},
			{
				key: CopilotCliConfigKey.LocalModelUseInAuto,
				computeValue: () => this._configurationService.getValue<boolean>(LocalModelUseInAutoSettingId) === true,
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, LocalModelUseInAutoSettingId),
			},
			{
				key: CopilotCliConfigKey.LocalModelLlamaServerPath,
				computeValue: () => {
					const value = this._configurationService.getValue<unknown>(LocalModelLlamaServerPathSettingId);
					return typeof value === 'string' ? value.trim() : '';
				},
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, LocalModelLlamaServerPathSettingId),
			},
			{
				// The account-dependent part of the on-device gate. The host never sees
				// the account or the policy itself, only this verdict.
				key: CopilotCliConfigKey.LocalModelAccountGate,
				computeValue: () => this._defaultAccountService.policyData?.chat_preview_features_enabled !== false
					&& this._defaultAccountService.currentDefaultAccount !== null
					&& this._contextKeyService.getContextKeyValue<boolean>(ChatContextKeys.enabled.key) === true,
				registerTriggers: (store, push) => {
					store.add(this._defaultAccountService.onDidChangePolicyData(push));
					store.add(this._defaultAccountService.onDidChangeDefaultAccount(push));
					this._pushOnContextKeyChange(store, push, ChatContextKeys.enabled.key);
				},
			},
			{
				key: CopilotCliConfigKey.BackgroundCompactionThreshold,
				computeValue: () => normalizeBackgroundCompactionThreshold(getGlobalConfigurationValue<unknown>(this._configurationService, CopilotSummarizeThresholdSettingId)) ?? 0,
				registerTriggers: (store, push) => this._pushOnSettingChange(store, push, CopilotSummarizeThresholdSettingId),
			},
		];
		this._forwarder = this._register(new AgentHostRootConfigForwarder(keys, agentHostService));

		this._register(autorun(reader => {
			if (this._agentHostEnablementService.enabled.read(reader)) {
				this._forwarder.start();
			} else {
				this._forwarder.stop();
			}
		}));
	}

	private _isDefaultControlled(settingId: string): boolean {
		const inspected = this._configurationService.inspect<unknown>(settingId);
		return !isConfigured(inspected) && inspected.policyValue === undefined && inspected.memoryValue === undefined;
	}

	private _pushOnSettingChange(store: DisposableStore, push: () => void, settingId: string): void {
		store.add(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(settingId)) {
				push();
			}
		}));
	}

	private _pushOnContextKeyChange(store: DisposableStore, push: () => void, contextKey: string): void {
		const keys = new Set([contextKey]);
		store.add(this._contextKeyService.onDidChangeContext(e => {
			if (e.affectsSome(keys)) {
				push();
			}
		}));
	}
}

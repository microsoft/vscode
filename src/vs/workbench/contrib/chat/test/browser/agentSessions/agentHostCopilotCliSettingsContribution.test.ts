/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IPolicyData, type IDefaultAccount } from '../../../../../../base/common/defaultAccount.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../../base/common/observable.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentHostEnablementService } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { AgentHostDefaultUrlAllowRulesConfigKey, AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey, TERMINAL_AUTO_APPROVE_SETTING_ID, TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID, URL_AUTO_APPROVE_SETTING_ID } from '../../../../../../platform/agentHost/common/agentHostSchema.js';
import { SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { AgentHostCopilotExecutionSubagentEnabledSettingId, AgentHostCopilotExecutionSubagentModelSettingId, AgentHostCopilotLocalMemoryEnabledSettingId, AgentHostCopilotMemoryModeSettingId, AgentHostCopilotModelCapabilityOverridesSettingId, AgentHostCopilotProgressUpdatesPromptSettingId, AgentHostCopilotSdkLogLevelSettingId, AgentHostOpus48PromptEnabledSettingId, CopilotSearchSubagentEnabledSettingId, CopilotSearchSubagentGrepNudgeSettingId, CopilotSearchSubagentModelSettingId, CopilotExploreAgentEnabledSettingId, AgentHostShellToolInitScriptEnabledSettingId, CopilotAdaptivePromptCacheVariantSettingId, CopilotCompactionAtRunEndEnabledSettingId, CopilotContextManagementVariantSettingId, CopilotHydraFusionHistoryScoringEnabledSettingId, CopilotSecurityReviewSecretDetectionEnabledSettingId, CopilotCodeReviewAgentEnabledSettingId, CopilotClaudeAdvisorEnabledSettingId, CopilotCliConfigKey, CopilotIndexedSearchEnabledSettingId, CopilotLocalIndexEnabledSettingId, CopilotSummarizeThresholdSettingId } from '../../../../../../platform/agentHost/common/copilotCliConfig.js';
import { IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import type { ClientAnnotationsAction, INotification, IRootConfigChangedAction, SessionAction, TerminalAction } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import type { ConfigPropertySchema, RootState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { ConfigurationTarget, IConfigurationService, IConfigurationValue } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IDefaultAccountService } from '../../../../../../platform/defaultAccount/common/defaultAccount.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { LocalModelEnabledSettingId, LocalModelLlamaServerPathSettingId } from '../../../../../../platform/agentHost/common/localModel.js';
import { AgentHostCopilotCliSettingsContribution } from '../../../browser/agentSessions/agentHost/agentHostCopilotCliSettingsContribution.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';

class MockAgentHostService extends mock<IAgentHostService>() {
	declare readonly _serviceBrand: undefined;

	private readonly _onAgentHostStart = new Emitter<void>();
	override readonly onAgentHostStart = this._onAgentHostStart.event;
	override readonly onAgentHostExit = Event.None;
	override readonly onDidAction = Event.None;
	override readonly onDidNotification: Event<INotification> = Event.None;

	public dispatchedActions: { channel: string; action: SessionAction | TerminalAction | ClientAnnotationsAction | IRootConfigChangedAction }[] = [];

	override dispatch(channel: string, action: SessionAction | TerminalAction | ClientAnnotationsAction | IRootConfigChangedAction): void {
		this.dispatchedActions.push({ channel, action });
	}

	private _rootStateValue: RootState | undefined = undefined;
	private readonly _rootStateOnDidChange = new Emitter<RootState>();
	override readonly rootState: IAgentSubscription<RootState> = (() => {
		const self = this;
		return {
			get value() { return self._rootStateValue; },
			get verifiedValue() { return self._rootStateValue; },
			onDidChange: this._rootStateOnDidChange.event,
			onWillApplyAction: Event.None,
			onDidApplyAction: Event.None,
		};
	})();

	fireAgentHostStart(): void {
		this._onAgentHostStart.fire();
	}

	setRootState(state: RootState): void {
		this._rootStateValue = state;
		this._rootStateOnDidChange.fire(state);
	}

	dispose(): void {
		this._onAgentHostStart.dispose();
		this._rootStateOnDidChange.dispose();
	}
}

class MockDefaultAccountService extends mock<IDefaultAccountService>() {
	private readonly _onDidChangePolicyData = new Emitter<IPolicyData | null>();
	override readonly onDidChangePolicyData = this._onDidChangePolicyData.event;
	private readonly _onDidChangeDefaultAccount = new Emitter<IDefaultAccount | null>();
	override readonly onDidChangeDefaultAccount = this._onDidChangeDefaultAccount.event;
	override currentDefaultAccount: IDefaultAccount | null = null;

	constructor(override policyData: IPolicyData | null) {
		super();
	}

	setPreviewFeaturesEnabled(enabled: boolean): void {
		this.policyData = { chat_preview_features_enabled: enabled };
		this._onDidChangePolicyData.fire(this.policyData);
	}

	setDefaultAccount(account: IDefaultAccount | null): void {
		this.currentDefaultAccount = account;
		this._onDidChangeDefaultAccount.fire(account);
	}

	dispose(): void {
		this._onDidChangePolicyData.dispose();
		this._onDidChangeDefaultAccount.dispose();
	}
}

function makeRootStateWithSchema(properties: Record<string, ConfigPropertySchema>, values: Record<string, unknown> = {}): RootState {
	return {
		agents: [],
		config: {
			schema: { type: 'object', properties },
			values,
		},
	};
}

/** The full schema an up-to-date host advertises for the forwarded keys. */
const fullSchema: Record<string, ConfigPropertySchema> = {
	[CopilotCliConfigKey.CopilotSdkLogLevel]: { type: 'string', title: 'Copilot SDK Log Level' },
	[CopilotCliConfigKey.Opus48Prompt]: { type: 'boolean', title: 'Opus 4.8 Agent Prompt' },
	[CopilotCliConfigKey.AdaptivePromptCacheVariant]: { type: 'string', title: 'Adaptive Prompt Cache Variant' },
	[CopilotCliConfigKey.CompactionAtRunEnd]: { type: 'boolean', title: 'Compaction at Run End' },
	[CopilotCliConfigKey.ContextManagementVariant]: { type: 'string', title: 'Context Management Variant' },
	[CopilotCliConfigKey.HydraFusionHistoryScoring]: { type: 'boolean', title: 'HydraFusion History Scoring' },
	[CopilotCliConfigKey.SecurityReviewSecretDetection]: { type: 'boolean', title: 'Security Review Secret Detection' },
	[CopilotCliConfigKey.CodeReviewAgent]: { type: 'boolean', title: 'Copilot Code Review Agent' },
	[CopilotCliConfigKey.ProgressUpdatesPrompt]: { type: 'boolean', title: 'Progress Updates Prompt' },
	[CopilotCliConfigKey.ProgressUpdatesPromptDefaultControlled]: { type: 'boolean', title: 'Progress Updates Prompt Default Control' },
	[CopilotCliConfigKey.ClaudeAdvisor]: { type: 'boolean', title: 'Claude Advisor Tool' },
	[CopilotCliConfigKey.IndexedSearch]: { type: 'boolean', title: 'Indexed Search' },
	[CopilotCliConfigKey.SearchSubagent]: { type: 'boolean', title: 'Search Subagent' },
	[CopilotCliConfigKey.SearchSubagentGrepNudge]: { type: 'boolean', title: 'Search Subagent Grep Nudge' },
	[CopilotCliConfigKey.SearchSubagentModel]: { type: 'string', title: 'Search Subagent Model' },
	[CopilotCliConfigKey.ExploreAgent]: { type: 'boolean', title: 'Explore Agent' },
	[CopilotCliConfigKey.ExecutionSubagent]: { type: 'boolean', title: 'Runtime Execution Subagent' },
	[CopilotCliConfigKey.ExecutionSubagentModel]: { type: 'string', title: 'Runtime Execution Subagent Model' },
	[CopilotCliConfigKey.ExecutionSubagentDefaultControlled]: { type: 'boolean', title: 'Runtime Execution Subagent Default Control' },
	[CopilotCliConfigKey.ExecutionSubagentModelDefaultControlled]: { type: 'boolean', title: 'Runtime Execution Subagent Model Default Control' },
	[CopilotCliConfigKey.LocalIndexEnabled]: { type: 'boolean', title: 'Local Session Index' },
	[CopilotCliConfigKey.LocalMemory]: { type: 'boolean', title: 'Local Copilot Memory' },
	[CopilotCliConfigKey.MemoryMode]: { type: 'string', title: 'Copilot Memory Placement' },
	[CopilotCliConfigKey.MemoryModeDefaultControlled]: { type: 'boolean', title: 'Copilot Memory Placement Default Control' },
	[CopilotCliConfigKey.AutoModeTierOverride]: { type: 'string', title: 'Auto Optimize for Override' },
	[CopilotCliConfigKey.ModelCapabilityOverrides]: { type: 'object', title: 'Model Capability Overrides' },
	[CopilotCliConfigKey.EnableShellInitScript]: { type: 'boolean', title: 'Shell Init Script' },
	[CopilotCliConfigKey.BackgroundCompactionThreshold]: { type: 'number', title: 'Background Compaction Threshold' },
};

/** Two microtask hops: one for the await on computeValue, one for the dispatch. */
async function flush(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
}

function setup(disposables: DisposableStore, settings: Record<string, unknown>, policyData: IPolicyData | null = null, configurationService = new TestConfigurationService(settings), remoteAuthority?: string) {
	const instantiationService = disposables.add(new TestInstantiationService());
	const agentHostService = new MockAgentHostService();
	const defaultAccountService = new MockDefaultAccountService(policyData);
	disposables.add({ dispose: () => agentHostService.dispose() });
	disposables.add({ dispose: () => defaultAccountService.dispose() });
	disposables.add(configurationService.onDidChangeConfigurationEmitter);
	const contextKeyService = disposables.add(new ContextKeyService(configurationService));
	instantiationService.stub(IAgentHostService, agentHostService);
	instantiationService.stub(IConfigurationService, configurationService);
	instantiationService.stub(IAgentHostEnablementService, { _serviceBrand: undefined, enabled: constObservable(true), managedSandboxEnforced: constObservable(false) });
	instantiationService.stub(IDefaultAccountService, defaultAccountService);
	instantiationService.stub(IContextKeyService, contextKeyService);
	instantiationService.stub(IWorkbenchEnvironmentService, { remoteAuthority });
	disposables.add(instantiationService.createInstance(AgentHostCopilotCliSettingsContribution));
	return { agentHostService, defaultAccountService, configurationService, contextKeyService };
}

suite('AgentHostCopilotCliSettingsContribution', () => {

	const disposables = new DisposableStore();

	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('replaces host WebFetch and Shell allow and ask rules while preserving other rules and deny', async () => {
		const results = [];
		for (const approvals of [{ 'https://new.test': true, 'https://ask.test': false }, {}]) {
			const { agentHostService } = setup(disposables, { [URL_AUTO_APPROVE_SETTING_ID]: approvals });
			agentHostService.setRootState(makeRootStateWithSchema({
				[SessionConfigKey.Permissions]: { type: 'object', title: 'Permissions' },
			}, {
				[SessionConfigKey.Permissions]: {
					allow: ['Shell(npm *)', 'WebFetch', 'WebFetch(*)', 'WebFetch(old.test)', 'WebFetch(https://old.test/docs/*)', 'WebFetch(unsupported)', 'Edit(./docs/**)'],
					ask: ['Shell(rm *)', 'WebFetch(old-ask.test)', 'Read'],
					deny: ['WebFetch(blocked.test)', 'Shell(rm *)'],
				},
			}));
			await flush();
			results.push(agentHostService.dispatchedActions.map(({ action }) => (action as IRootConfigChangedAction).config));
		}
		assert.deepStrictEqual(results, [
			[{ [SessionConfigKey.Permissions]: { allow: ['Edit(./docs/**)', 'WebFetch(new.test)'], ask: ['Read', 'WebFetch(ask.test)'], deny: ['WebFetch(blocked.test)', 'Shell(rm *)'] } }],
			[{ [SessionConfigKey.Permissions]: { allow: ['Edit(./docs/**)'], ask: ['Read'], deny: ['WebFetch(blocked.test)', 'Shell(rm *)'] } }],
		]);
	});

	test('waits for root state and the permissions schema to hydrate before syncing URL approvals', async () => {
		const { agentHostService } = setup(disposables, { [URL_AUTO_APPROVE_SETTING_ID]: { 'https://example.com': true } });
		agentHostService.fireAgentHostStart();
		await flush();
		const unhydrated = [...agentHostService.dispatchedActions];
		agentHostService.setRootState({ agents: [] });
		await flush();
		const withoutConfig = [...agentHostService.dispatchedActions];
		agentHostService.setRootState(makeRootStateWithSchema({}));
		await flush();
		const withoutSchema = [...agentHostService.dispatchedActions];
		agentHostService.setRootState(makeRootStateWithSchema({
			[SessionConfigKey.Permissions]: { type: 'object', title: 'Permissions' },
		}));
		await flush();
		assert.deepStrictEqual({ unhydrated, withoutConfig, withoutSchema, hydrated: agentHostService.dispatchedActions.map(({ action }) => (action as IRootConfigChangedAction).config) }, {
			unhydrated: [], withoutConfig: [], withoutSchema: [],
			hydrated: [{ [SessionConfigKey.Permissions]: { allow: ['WebFetch(example.com)'], ask: [], deny: [] } }],
		});
	});

	test('does not dispatch structurally equal URL permissions', async () => {
		const { agentHostService } = setup(disposables, { [URL_AUTO_APPROVE_SETTING_ID]: { 'https://example.com': true } });
		agentHostService.setRootState(makeRootStateWithSchema({
			[SessionConfigKey.Permissions]: { type: 'object', title: 'Permissions' },
		}, {
			[SessionConfigKey.Permissions]: { allow: ['Read', 'WebFetch(example.com)'], ask: [], deny: ['WebFetch(blocked.test)'] },
		}));
		await flush();
		agentHostService.fireAgentHostStart();
		await flush();
		assert.deepStrictEqual(agentHostService.dispatchedActions, []);
	});

	test('syncs URL approvals on user setting changes and restart, but not on host root value changes', async () => {
		const { agentHostService, configurationService } = setup(disposables, { [URL_AUTO_APPROVE_SETTING_ID]: { 'https://initial.test': true } });
		const schema = { [SessionConfigKey.Permissions]: { type: 'object' as const, title: 'Permissions' } };
		agentHostService.setRootState(makeRootStateWithSchema(schema, {
			[SessionConfigKey.Permissions]: { allow: ['WebFetch(initial.test)'], ask: [], deny: [] },
		}));
		await flush();
		const dispatched = () => agentHostService.dispatchedActions.splice(0).map(({ action }) => (action as IRootConfigChangedAction).config);
		await configurationService.setUserConfiguration(URL_AUTO_APPROVE_SETTING_ID, { 'https://updated.test/docs/*': true });
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([URL_AUTO_APPROVE_SETTING_ID]),
			change: { keys: [URL_AUTO_APPROVE_SETTING_ID], overrides: [] },
			affectsConfiguration: key => key === URL_AUTO_APPROVE_SETTING_ID,
		});
		await flush();
		const afterSettingChange = dispatched();
		agentHostService.setRootState(makeRootStateWithSchema(schema, {
			[SessionConfigKey.Permissions]: { allow: ['Shell(git *)', 'WebFetch(host-grant.test)'], deny: ['WebFetch(blocked.test)'] },
		}));
		await flush();
		const afterRootChange = dispatched();
		agentHostService.fireAgentHostStart();
		await flush();
		assert.deepStrictEqual({ afterSettingChange, afterRootChange, restarted: dispatched() }, {
			afterSettingChange: [{ [SessionConfigKey.Permissions]: { allow: ['WebFetch(updated.test/docs/*)'], ask: [], deny: [] } }],
			afterRootChange: [],
			restarted: [{ [SessionConfigKey.Permissions]: { allow: ['WebFetch(updated.test/docs/*)'], ask: [], deny: ['WebFetch(blocked.test)'] } }],
		});
	});

	test('syncs global URL approvals without leaking workspace approvals', async () => {
		const globalApprovals = { 'https://global.test': true };
		const configurationService = new class extends TestConfigurationService {
			override inspect<T>(key: string): IConfigurationValue<T> {
				const inspected = super.inspect<T>(key);
				return key === URL_AUTO_APPROVE_SETTING_ID ? { ...inspected, userValue: globalApprovals as T, workspaceValue: inspected.value } : inspected;
			}
		}({ [URL_AUTO_APPROVE_SETTING_ID]: { 'https://workspace.test': true } });
		const { agentHostService } = setup(disposables, {}, null, configurationService);
		agentHostService.setRootState(makeRootStateWithSchema({
			[SessionConfigKey.Permissions]: { type: 'object', title: 'Permissions' },
		}));
		await flush();
		assert.deepStrictEqual(agentHostService.dispatchedActions.map(({ action }) => (action as IRootConfigChangedAction).config), [
			{ [SessionConfigKey.Permissions]: { allow: ['WebFetch(global.test)'], ask: [], deny: [] } },
		]);
	});

	test('names the URL allow rules that come from registered defaults rather than the user', async () => {
		const results = [];
		const configured = { 'https://user.test': true };
		// The last case changes the setting while the push is in flight: both values must come from the same reading.
		for (const [initial, duringPush] of [[undefined, undefined], [configured, configured], [undefined, configured]]) {
			let userValue = initial;
			const configurationService = new class extends TestConfigurationService {
				override inspect<T>(key: string): IConfigurationValue<T> {
					const inspected = super.inspect<T>(key);
					return key === URL_AUTO_APPROVE_SETTING_ID ? { ...inspected, defaultValue: { 'https://default.test': true } as T, userValue: userValue as T | undefined } : inspected;
				}
			}();
			const { agentHostService } = setup(disposables, {}, null, configurationService);
			agentHostService.setRootState(makeRootStateWithSchema({
				[AgentHostDefaultUrlAllowRulesConfigKey]: { type: 'array', title: 'Default URL Allow Rules' },
				[SessionConfigKey.Permissions]: { type: 'object', title: 'Permissions' },
			}));
			userValue = duringPush;
			await flush();
			results.push(agentHostService.dispatchedActions.map(({ action }) => (action as IRootConfigChangedAction).config));
		}
		const fromDefaults = [{ [SessionConfigKey.Permissions]: { allow: ['WebFetch(default.test)'], ask: [], deny: [] }, [AgentHostDefaultUrlAllowRulesConfigKey]: ['WebFetch(default.test)'] }];
		assert.deepStrictEqual(results, [
			fromDefaults,
			[{ [SessionConfigKey.Permissions]: { allow: ['WebFetch(user.test)'], ask: [], deny: [] }, [AgentHostDefaultUrlAllowRulesConfigKey]: [] }],
			fromDefaults,
		]);
	});

	test('syncs only configured global terminal rules, excluding defaults and workspace rules', async () => {
		const results = [];
		for (const globalRules of [undefined, { git: true, rm: false, echo: null, '/^npm test$/': { approve: true, matchCommandLine: true } }]) {
			const configurationService = new class extends TestConfigurationService {
				override inspect<T>(key: string): IConfigurationValue<T> {
					const inspected = super.inspect<T>(key);
					return key === TERMINAL_AUTO_APPROVE_SETTING_ID ? {
						...inspected,
						defaultValue: { defaultOnly: true } as T,
						userValue: globalRules as T | undefined,
						workspaceValue: inspected.value,
					} : inspected;
				}
			}({ [TERMINAL_AUTO_APPROVE_SETTING_ID]: { workspaceOnly: true } });
			const { agentHostService } = setup(disposables, {}, null, configurationService);
			agentHostService.setRootState(makeRootStateWithSchema({
				[SessionConfigKey.Permissions]: { type: 'object', title: 'Permissions' },
			}, {
				[SessionConfigKey.Permissions]: {
					allow: ['Read', 'Shell(old *)'],
					ask: ['Shell(old-ask *)', 'Edit'],
					deny: ['Shell(blocked *)'],
				},
			}));
			await flush();
			results.push(agentHostService.dispatchedActions.map(({ action }) => (action as IRootConfigChangedAction).config));
		}
		assert.deepStrictEqual(results, [
			[{ [SessionConfigKey.Permissions]: { allow: ['Read'], ask: ['Edit'], deny: ['Shell(blocked *)'] } }],
			[{
				[SessionConfigKey.Permissions]: {
					allow: ['Read', 'Shell(commandLine:/^npm test$/)', 'Shell(git *)'],
					ask: ['Edit', 'Shell(/^echo\\b/)', 'Shell(/^rm\\b/)'],
					deny: ['Shell(blocked *)'],
				}
			}],
		]);
	});

	test('syncs terminal permissions and ignored defaults on user setting changes and restart', async () => {
		const configurationService = new class extends TestConfigurationService {
			override inspect<T>(key: string): IConfigurationValue<T> {
				const inspected = super.inspect<T>(key);
				return key === TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID
					? { ...inspected, workspaceValue: true as T }
					: inspected;
			}
		}({ [TERMINAL_AUTO_APPROVE_SETTING_ID]: { git: true }, [TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID]: false });
		const { agentHostService } = setup(disposables, {}, null, configurationService);
		const schema = {
			[SessionConfigKey.Permissions]: { type: 'object' as const, title: 'Permissions' },
			[AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey]: { type: 'boolean' as const, title: 'Ignore Default Terminal Rules' },
		};
		agentHostService.setRootState(makeRootStateWithSchema(schema));
		await flush();
		const initial = agentHostService.dispatchedActions.map(({ action }) => (action as IRootConfigChangedAction).config);
		agentHostService.dispatchedActions.length = 0;
		await configurationService.setUserConfiguration(TERMINAL_AUTO_APPROVE_SETTING_ID, { python: true });
		await configurationService.setUserConfiguration(TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID, true);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([TERMINAL_AUTO_APPROVE_SETTING_ID, TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID]),
			change: { keys: [TERMINAL_AUTO_APPROVE_SETTING_ID, TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID], overrides: [] },
			affectsConfiguration: key => key === TERMINAL_AUTO_APPROVE_SETTING_ID || key === TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID,
		});
		await flush();
		const afterSettingsChange = agentHostService.dispatchedActions.splice(0).map(({ action }) => (action as IRootConfigChangedAction).config);
		agentHostService.fireAgentHostStart();
		await flush();
		assert.deepStrictEqual({ initial, afterSettingsChange, restarted: agentHostService.dispatchedActions.map(({ action }) => (action as IRootConfigChangedAction).config) }, {
			initial: [
				{ [SessionConfigKey.Permissions]: { allow: ['Shell(git *)'], ask: [], deny: [] } },
				{ [AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey]: false },
			],
			afterSettingsChange: [
				{ [SessionConfigKey.Permissions]: { allow: ['Shell(python *)'], ask: [], deny: [] } },
				{ [AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey]: true },
			],
			restarted: [
				{ [SessionConfigKey.Permissions]: { allow: ['Shell(python *)'], ask: [], deny: [] } },
				{ [AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey]: true },
			],
		});
	});

	test('does not mirror permissions or terminal default opt-outs in remote windows', async () => {
		const results = [];
		for (const remoteAuthority of ['ssh-remote+host', 'dev-container+container']) {
			const { agentHostService, configurationService } = setup(disposables, {
				[URL_AUTO_APPROVE_SETTING_ID]: { 'https://client.test': true },
				[TERMINAL_AUTO_APPROVE_SETTING_ID]: { echo: true },
				[TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID]: false,
				[AgentHostCopilotSdkLogLevelSettingId]: 'trace',
			}, null, undefined, remoteAuthority);
			agentHostService.setRootState(makeRootStateWithSchema({
				[SessionConfigKey.Permissions]: { type: 'object', title: 'Permissions' },
				[AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey]: { type: 'boolean', title: 'Ignore Default Terminal Rules' },
				[CopilotCliConfigKey.CopilotSdkLogLevel]: fullSchema[CopilotCliConfigKey.CopilotSdkLogLevel],
			}, {
				[SessionConfigKey.Permissions]: { allow: ['Shell(remote *)', 'WebFetch(remote.test)'], ask: ['Shell(echo *)'] },
				[AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey]: true,
			}));
			await flush();
			const initial = agentHostService.dispatchedActions.splice(0).map(({ action }) => (action as IRootConfigChangedAction).config);
			const settingIds = [URL_AUTO_APPROVE_SETTING_ID, TERMINAL_AUTO_APPROVE_SETTING_ID, TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID];
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set(settingIds),
				change: { keys: settingIds, overrides: [] },
				affectsConfiguration: key => settingIds.includes(key),
			});
			await flush();
			const afterSettingsChange = agentHostService.dispatchedActions.splice(0);
			agentHostService.fireAgentHostStart();
			await flush();
			results.push({ initial, afterSettingsChange, restarted: agentHostService.dispatchedActions.map(({ action }) => (action as IRootConfigChangedAction).config) });
		}
		assert.deepStrictEqual(results, ['ssh-remote+host', 'dev-container+container'].map(() => ({
			initial: [{ [CopilotCliConfigKey.CopilotSdkLogLevel]: 'trace' }],
			afterSettingsChange: [],
			restarted: [{ [CopilotCliConfigKey.CopilotSdkLogLevel]: 'trace' }],
		})));
	});

	test('forwards the experimentation settings into root config once the schema advertises them', async () => {
		// The capability-overrides value exercises the whole per-entry surface
		// (family, effort, tool filters) plus the '*' wildcard — the forwarder
		// must pass the object through structurally unchanged.
		const capabilityOverrides = {
			'preview-model-x': { family: 'claude-opus-4-8', reasoningEffort: 'high', availableTools: ['builtin:*'], excludedTools: ['mcp:*'], promptOverrideFile: '/prompts/evaluation.yaml' },
			'*': { reasoningEffort: 'medium' },
		};
		const { agentHostService } = setup(disposables, {
			[AgentHostCopilotSdkLogLevelSettingId]: 'trace',
			[AgentHostOpus48PromptEnabledSettingId]: true,
			[CopilotAdaptivePromptCacheVariantSettingId]: ' ttl_select_refresh ',
			[CopilotCompactionAtRunEndEnabledSettingId]: true,
			[CopilotContextManagementVariantSettingId]: ' 300k ',
			[CopilotHydraFusionHistoryScoringEnabledSettingId]: true,
			[CopilotSecurityReviewSecretDetectionEnabledSettingId]: true,
			[CopilotCodeReviewAgentEnabledSettingId]: true,
			[AgentHostCopilotProgressUpdatesPromptSettingId]: true,
			[CopilotClaudeAdvisorEnabledSettingId]: true,
			[CopilotIndexedSearchEnabledSettingId]: false,
			[CopilotSearchSubagentEnabledSettingId]: true,
			[CopilotSearchSubagentGrepNudgeSettingId]: true,
			[CopilotSearchSubagentModelSettingId]: 'gpt-5',
			[CopilotExploreAgentEnabledSettingId]: false,
			[AgentHostCopilotExecutionSubagentEnabledSettingId]: true,
			[AgentHostCopilotExecutionSubagentModelSettingId]: ' exec-agent-b ',
			[CopilotLocalIndexEnabledSettingId]: false,
			[AgentHostCopilotModelCapabilityOverridesSettingId]: capabilityOverrides,
			[AgentHostCopilotLocalMemoryEnabledSettingId]: true,
			[AgentHostCopilotMemoryModeSettingId]: 'user-prompt',
			'github.copilot.chat.autoModeTierOverride': 'intelligence',
			[AgentHostShellToolInitScriptEnabledSettingId]: true,
			[CopilotSummarizeThresholdSettingId]: 0.3,
		});
		agentHostService.setRootState(makeRootStateWithSchema(fullSchema));
		await flush();

		// The shared forwarder dispatches one RootConfigChanged per key; merge them
		// and assert the full forwarded set (order-independent).
		assert.strictEqual(agentHostService.dispatchedActions.length, 28);
		const merged = Object.assign({}, ...agentHostService.dispatchedActions.map(a => (a.action as IRootConfigChangedAction).config));
		assert.deepStrictEqual(merged, {
			[CopilotCliConfigKey.CopilotSdkLogLevel]: 'trace',
			[CopilotCliConfigKey.Opus48Prompt]: true,
			[CopilotCliConfigKey.AdaptivePromptCacheVariant]: 'ttl_select_refresh',
			[CopilotCliConfigKey.CompactionAtRunEnd]: true,
			[CopilotCliConfigKey.ContextManagementVariant]: '300k',
			[CopilotCliConfigKey.HydraFusionHistoryScoring]: true,
			[CopilotCliConfigKey.SecurityReviewSecretDetection]: true,
			[CopilotCliConfigKey.CodeReviewAgent]: true,
			[CopilotCliConfigKey.ProgressUpdatesPrompt]: true,
			[CopilotCliConfigKey.ProgressUpdatesPromptDefaultControlled]: false,
			[CopilotCliConfigKey.ClaudeAdvisor]: true,
			[CopilotCliConfigKey.IndexedSearch]: false,
			[CopilotCliConfigKey.SearchSubagent]: true,
			[CopilotCliConfigKey.SearchSubagentGrepNudge]: true,
			[CopilotCliConfigKey.SearchSubagentModel]: 'gpt-5',
			[CopilotCliConfigKey.ExploreAgent]: false,
			[CopilotCliConfigKey.ExecutionSubagent]: true,
			[CopilotCliConfigKey.ExecutionSubagentModel]: 'exec-agent-b',
			[CopilotCliConfigKey.ExecutionSubagentDefaultControlled]: false,
			[CopilotCliConfigKey.ExecutionSubagentModelDefaultControlled]: false,
			[CopilotCliConfigKey.LocalIndexEnabled]: false,
			[CopilotCliConfigKey.LocalMemory]: true,
			[CopilotCliConfigKey.MemoryMode]: 'user-prompt',
			[CopilotCliConfigKey.MemoryModeDefaultControlled]: false,
			[CopilotCliConfigKey.AutoModeTierOverride]: 'intelligence',
			[CopilotCliConfigKey.ModelCapabilityOverrides]: capabilityOverrides,
			[CopilotCliConfigKey.EnableShellInitScript]: true,
			[CopilotCliConfigKey.BackgroundCompactionThreshold]: 0.3,
		});
	});

	test('forwards only the keys an older host advertises', async () => {
		const { agentHostService } = setup(disposables, {
			[AgentHostCopilotSdkLogLevelSettingId]: 'trace',
			[AgentHostOpus48PromptEnabledSettingId]: true,
		});
		agentHostService.setRootState(makeRootStateWithSchema({
			[CopilotCliConfigKey.Opus48Prompt]: { type: 'boolean', title: 'Opus 4.8 Agent Prompt' },
		}));
		await flush();

		assert.strictEqual(agentHostService.dispatchedActions.length, 1);
		assert.deepStrictEqual((agentHostService.dispatchedActions[0].action as IRootConfigChangedAction).config, {
			[CopilotCliConfigKey.Opus48Prompt]: true,
		});
	});

	test('forwards runtime execution settings and resets independently of the extension-native setting', async () => {
		const { agentHostService, configurationService } = setup(disposables, {
			'github.copilot.chat.executionSubagent.enabled': true,
			'github.copilot.chat.executionSubagent.model': 'extension-model',
		});
		agentHostService.setRootState(makeRootStateWithSchema({
			[CopilotCliConfigKey.ExecutionSubagent]: fullSchema[CopilotCliConfigKey.ExecutionSubagent],
			[CopilotCliConfigKey.ExecutionSubagentModel]: fullSchema[CopilotCliConfigKey.ExecutionSubagentModel],
		}));
		await flush();

		for (const [settingId, value] of [
			[AgentHostCopilotExecutionSubagentEnabledSettingId, true],
			[AgentHostCopilotExecutionSubagentModelSettingId, ' exec-agent-b '],
			[AgentHostCopilotExecutionSubagentModelSettingId, '   '],
			[AgentHostCopilotExecutionSubagentEnabledSettingId, false],
		] as const) {
			await configurationService.setUserConfiguration(settingId, value);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([settingId]),
				change: { keys: [settingId], overrides: [] },
				affectsConfiguration: key => key === settingId,
			});
			await flush();
		}

		assert.deepStrictEqual(agentHostService.dispatchedActions.map(a => (a.action as IRootConfigChangedAction).config), [
			{ [CopilotCliConfigKey.ExecutionSubagent]: false },
			{ [CopilotCliConfigKey.ExecutionSubagentModel]: 'gpt-5.6-luna' },
			{ [CopilotCliConfigKey.ExecutionSubagent]: true },
			{ [CopilotCliConfigKey.ExecutionSubagentModel]: 'exec-agent-b' },
			{ [CopilotCliConfigKey.ExecutionSubagentModel]: '' },
			{ [CopilotCliConfigKey.ExecutionSubagent]: false },
		]);
	});

	test('forwards default provenance independently for execution settings, including overrides equal to defaults', async () => {
		const results: Record<string, Record<string, unknown>> = {};
		for (const settingId of [AgentHostCopilotExecutionSubagentEnabledSettingId, AgentHostCopilotExecutionSubagentModelSettingId]) {
			for (const scope of [undefined, 'applicationValue', 'userValue', 'policyValue', 'memoryValue'] as const) {
				const configurationService = new class extends TestConfigurationService {
					override inspect<T>(key: string): IConfigurationValue<T> {
						const value = this.getValue<T>(key);
						return {
							value,
							defaultValue: value,
							...(key === settingId && scope ? { [scope]: value } : {}),
						};
					}
				}({
					[AgentHostCopilotExecutionSubagentEnabledSettingId]: false,
					[AgentHostCopilotExecutionSubagentModelSettingId]: 'gpt-5.6-luna',
				});
				const { agentHostService } = setup(disposables, {}, null, configurationService);
				agentHostService.setRootState(makeRootStateWithSchema({
					[CopilotCliConfigKey.ExecutionSubagentDefaultControlled]: fullSchema[CopilotCliConfigKey.ExecutionSubagentDefaultControlled],
					[CopilotCliConfigKey.ExecutionSubagentModelDefaultControlled]: fullSchema[CopilotCliConfigKey.ExecutionSubagentModelDefaultControlled],
				}));
				await flush();
				results[`${settingId}:${scope ?? 'default'}`] = Object.assign({}, ...agentHostService.dispatchedActions.map(a => (a.action as IRootConfigChangedAction).config));
			}
		}

		const expected: Record<string, Record<string, unknown>> = {};
		for (const settingId of [AgentHostCopilotExecutionSubagentEnabledSettingId, AgentHostCopilotExecutionSubagentModelSettingId]) {
			for (const scope of ['default', 'applicationValue', 'userValue', 'policyValue', 'memoryValue']) {
				expected[`${settingId}:${scope}`] = {
					[CopilotCliConfigKey.ExecutionSubagentDefaultControlled]: scope === 'default' || settingId !== AgentHostCopilotExecutionSubagentEnabledSettingId,
					[CopilotCliConfigKey.ExecutionSubagentModelDefaultControlled]: scope === 'default' || settingId !== AgentHostCopilotExecutionSubagentModelSettingId,
				};
			}
		}
		assert.deepStrictEqual(results, expected);
	});

	test('updates execution setting provenance when an explicit override is added and removed', async () => {
		const { agentHostService, configurationService } = setup(disposables, {});
		agentHostService.setRootState(makeRootStateWithSchema({
			[CopilotCliConfigKey.ExecutionSubagentDefaultControlled]: fullSchema[CopilotCliConfigKey.ExecutionSubagentDefaultControlled],
			[CopilotCliConfigKey.ExecutionSubagentModelDefaultControlled]: fullSchema[CopilotCliConfigKey.ExecutionSubagentModelDefaultControlled],
		}));
		await flush();
		for (const [settingId, value] of [
			[AgentHostCopilotExecutionSubagentEnabledSettingId, false],
			[AgentHostCopilotExecutionSubagentModelSettingId, ''],
			[AgentHostCopilotExecutionSubagentEnabledSettingId, undefined],
			[AgentHostCopilotExecutionSubagentModelSettingId, undefined],
		] as const) {
			await configurationService.setUserConfiguration(settingId, value);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([settingId]),
				change: { keys: [settingId], overrides: [] },
				affectsConfiguration: key => key === settingId,
			});
			await flush();
		}
		assert.deepStrictEqual(agentHostService.dispatchedActions.map(a => (a.action as IRootConfigChangedAction).config), [
			{ [CopilotCliConfigKey.ExecutionSubagentDefaultControlled]: true },
			{ [CopilotCliConfigKey.ExecutionSubagentModelDefaultControlled]: true },
			{ [CopilotCliConfigKey.ExecutionSubagentDefaultControlled]: false },
			{ [CopilotCliConfigKey.ExecutionSubagentModelDefaultControlled]: false },
			{ [CopilotCliConfigKey.ExecutionSubagentDefaultControlled]: true },
			{ [CopilotCliConfigKey.ExecutionSubagentModelDefaultControlled]: true },
		]);
	});

	test('forwards progress-update prompt provenance, including an override equal to the default', async () => {
		const results: Record<string, unknown> = {};
		for (const scope of [undefined, 'applicationValue', 'userValue', 'policyValue', 'memoryValue'] as const) {
			const configurationService = new class extends TestConfigurationService {
				override inspect<T>(key: string): IConfigurationValue<T> {
					const value = this.getValue<T>(key);
					return {
						value,
						defaultValue: value,
						...(key === AgentHostCopilotProgressUpdatesPromptSettingId && scope ? { [scope]: value } : {}),
					};
				}
			}({ [AgentHostCopilotProgressUpdatesPromptSettingId]: false });
			const { agentHostService } = setup(disposables, {}, null, configurationService);
			agentHostService.setRootState(makeRootStateWithSchema({
				[CopilotCliConfigKey.ProgressUpdatesPromptDefaultControlled]: fullSchema[CopilotCliConfigKey.ProgressUpdatesPromptDefaultControlled],
			}));
			await flush();
			results[scope ?? 'default'] = Object.assign({}, ...agentHostService.dispatchedActions.map(a => (a.action as IRootConfigChangedAction).config))[CopilotCliConfigKey.ProgressUpdatesPromptDefaultControlled];
		}

		assert.deepStrictEqual(results, { default: true, applicationValue: false, userValue: false, policyValue: false, memoryValue: false });
	});

	test('forwards the local index default and subsequent setting changes', async () => {
		const { agentHostService, configurationService } = setup(disposables, {});
		agentHostService.setRootState(makeRootStateWithSchema({
			[CopilotCliConfigKey.LocalIndexEnabled]: fullSchema[CopilotCliConfigKey.LocalIndexEnabled],
		}));
		await flush();

		for (const value of [false, true]) {
			await configurationService.setUserConfiguration(CopilotLocalIndexEnabledSettingId, value);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([CopilotLocalIndexEnabledSettingId]),
				change: { keys: [CopilotLocalIndexEnabledSettingId], overrides: [] },
				affectsConfiguration: key => key === CopilotLocalIndexEnabledSettingId,
			});
			await flush();
		}

		assert.deepStrictEqual(agentHostService.dispatchedActions.map(a => (a.action as IRootConfigChangedAction).config), [
			{ [CopilotCliConfigKey.LocalIndexEnabled]: true },
			{ [CopilotCliConfigKey.LocalIndexEnabled]: false },
			{ [CopilotCliConfigKey.LocalIndexEnabled]: true },
		]);
	});

	test('forwards the indexed search default and subsequent setting changes', async () => {
		const { agentHostService, configurationService } = setup(disposables, {});
		agentHostService.setRootState(makeRootStateWithSchema({
			[CopilotCliConfigKey.IndexedSearch]: fullSchema[CopilotCliConfigKey.IndexedSearch],
		}));
		await flush();

		for (const value of [false, true]) {
			await configurationService.setUserConfiguration(CopilotIndexedSearchEnabledSettingId, value);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([CopilotIndexedSearchEnabledSettingId]),
				change: { keys: [CopilotIndexedSearchEnabledSettingId], overrides: [] },
				affectsConfiguration: key => key === CopilotIndexedSearchEnabledSettingId,
			});
			await flush();
		}

		assert.deepStrictEqual(agentHostService.dispatchedActions.map(a => (a.action as IRootConfigChangedAction).config), [
			{ [CopilotCliConfigKey.IndexedSearch]: true },
			{ [CopilotCliConfigKey.IndexedSearch]: false },
			{ [CopilotCliConfigKey.IndexedSearch]: true },
		]);
	});

	test('forwards the compaction threshold ratio and absolute token counts', async () => {
		const { agentHostService, configurationService } = setup(disposables, {});
		agentHostService.setRootState(makeRootStateWithSchema({
			[CopilotCliConfigKey.BackgroundCompactionThreshold]: fullSchema[CopilotCliConfigKey.BackgroundCompactionThreshold],
		}));
		await flush();
		agentHostService.dispatchedActions.length = 0;

		for (const value of [0.3, 60_000, 0.5]) {
			await configurationService.setUserConfiguration(CopilotSummarizeThresholdSettingId, value);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([CopilotSummarizeThresholdSettingId]),
				change: { keys: [CopilotSummarizeThresholdSettingId], overrides: [] },
				affectsConfiguration: key => key === CopilotSummarizeThresholdSettingId,
			});
			await flush();
		}

		assert.deepStrictEqual(agentHostService.dispatchedActions.map(a => (a.action as IRootConfigChangedAction).config), [
			{ [CopilotCliConfigKey.BackgroundCompactionThreshold]: 0.3 },
			{ [CopilotCliConfigKey.BackgroundCompactionThreshold]: 60_000 },
			{ [CopilotCliConfigKey.BackgroundCompactionThreshold]: 0.5 },
		]);
	});

	test('forwards 0 when the compaction threshold setting is cleared or invalid', async () => {
		const { agentHostService, configurationService } = setup(disposables, {});
		agentHostService.setRootState(makeRootStateWithSchema({
			[CopilotCliConfigKey.BackgroundCompactionThreshold]: fullSchema[CopilotCliConfigKey.BackgroundCompactionThreshold],
		}));
		await flush();
		agentHostService.dispatchedActions.length = 0;

		for (const value of [undefined, 0, 1.5, '0.8']) {
			await configurationService.setUserConfiguration(CopilotSummarizeThresholdSettingId, value as unknown as number);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([CopilotSummarizeThresholdSettingId]),
				change: { keys: [CopilotSummarizeThresholdSettingId], overrides: [] },
				affectsConfiguration: key => key === CopilotSummarizeThresholdSettingId,
			});
			await flush();
		}

		assert.deepStrictEqual(agentHostService.dispatchedActions.map(a => (a.action as IRootConfigChangedAction).config), [
			{ [CopilotCliConfigKey.BackgroundCompactionThreshold]: 0 },
			{ [CopilotCliConfigKey.BackgroundCompactionThreshold]: 0 },
			{ [CopilotCliConfigKey.BackgroundCompactionThreshold]: 0 },
			{ [CopilotCliConfigKey.BackgroundCompactionThreshold]: 0 },
		]);
	});

	test('forwards search and Explore defaults and subsequent setting changes independently', async () => {
		const { agentHostService, configurationService } = setup(disposables, {});
		agentHostService.setRootState(makeRootStateWithSchema({
			[CopilotCliConfigKey.SearchSubagent]: fullSchema[CopilotCliConfigKey.SearchSubagent],
			[CopilotCliConfigKey.SearchSubagentGrepNudge]: fullSchema[CopilotCliConfigKey.SearchSubagentGrepNudge],
			[CopilotCliConfigKey.SearchSubagentModel]: fullSchema[CopilotCliConfigKey.SearchSubagentModel],
			[CopilotCliConfigKey.ExploreAgent]: fullSchema[CopilotCliConfigKey.ExploreAgent],
		}));
		await flush();

		for (const [setting, value] of [
			[CopilotSearchSubagentEnabledSettingId, true],
			[CopilotSearchSubagentGrepNudgeSettingId, true],
			[CopilotSearchSubagentModelSettingId, 'gpt-5'],
			[CopilotExploreAgentEnabledSettingId, false],
			[CopilotSearchSubagentModelSettingId, ''],
			[CopilotExploreAgentEnabledSettingId, true],
			[CopilotSearchSubagentEnabledSettingId, false],
			[CopilotSearchSubagentGrepNudgeSettingId, false],
		] as const) {
			await configurationService.setUserConfiguration(setting, value);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([setting]),
				change: { keys: [setting], overrides: [] },
				affectsConfiguration: key => key === setting,
			});
			await flush();
		}

		assert.deepStrictEqual(agentHostService.dispatchedActions.map(a => (a.action as IRootConfigChangedAction).config), [
			{ [CopilotCliConfigKey.SearchSubagent]: false },
			{ [CopilotCliConfigKey.SearchSubagentGrepNudge]: false },
			{ [CopilotCliConfigKey.SearchSubagentModel]: '' },
			{ [CopilotCliConfigKey.ExploreAgent]: true },
			{ [CopilotCliConfigKey.SearchSubagent]: true },
			{ [CopilotCliConfigKey.SearchSubagentGrepNudge]: true },
			{ [CopilotCliConfigKey.SearchSubagentModel]: 'gpt-5' },
			{ [CopilotCliConfigKey.ExploreAgent]: false },
			{ [CopilotCliConfigKey.SearchSubagentModel]: '' },
			{ [CopilotCliConfigKey.ExploreAgent]: true },
			{ [CopilotCliConfigKey.SearchSubagent]: false },
			{ [CopilotCliConfigKey.SearchSubagentGrepNudge]: false },
		]);
	});

	test('forwards local memory only when preview features are allowed', async () => {
		const memorySchema = {
			[CopilotCliConfigKey.LocalMemory]: fullSchema[CopilotCliConfigKey.LocalMemory],
		};
		const mergedConfig = (service: MockAgentHostService) => Object.assign({}, ...service.dispatchedActions.map(a => (a.action as IRootConfigChangedAction).config));
		const { agentHostService: defaultHost } = setup(disposables, {});
		defaultHost.setRootState(makeRootStateWithSchema(memorySchema, {
			[CopilotCliConfigKey.LocalMemory]: true,
		}));
		const { agentHostService, defaultAccountService } = setup(disposables, {
			[AgentHostCopilotLocalMemoryEnabledSettingId]: true,
		}, { chat_preview_features_enabled: false });
		agentHostService.setRootState(makeRootStateWithSchema(memorySchema));
		await flush();
		const policyDisabled = mergedConfig(agentHostService);

		agentHostService.dispatchedActions.length = 0;
		defaultAccountService.setPreviewFeaturesEnabled(true);
		await flush();

		assert.deepStrictEqual({
			defaultOff: mergedConfig(defaultHost),
			policyDisabled,
			policyEnabled: mergedConfig(agentHostService),
		}, {
			defaultOff: { [CopilotCliConfigKey.LocalMemory]: false },
			policyDisabled: { [CopilotCliConfigKey.LocalMemory]: false },
			policyEnabled: { [CopilotCliConfigKey.LocalMemory]: true },
		});
	});

	test('forwards the preview review features only when preview features are allowed', async () => {
		const schema = {
			[CopilotCliConfigKey.SecurityReviewSecretDetection]: fullSchema[CopilotCliConfigKey.SecurityReviewSecretDetection],
			[CopilotCliConfigKey.CodeReviewAgent]: fullSchema[CopilotCliConfigKey.CodeReviewAgent],
		};
		const forwarded = (service: MockAgentHostService) => Object.assign({}, ...service.dispatchedActions.map(a => (a.action as IRootConfigChangedAction).config));
		const { agentHostService, defaultAccountService } = setup(disposables, {
			[CopilotSecurityReviewSecretDetectionEnabledSettingId]: true,
			[CopilotCodeReviewAgentEnabledSettingId]: true,
		}, { chat_preview_features_enabled: false });
		agentHostService.setRootState(makeRootStateWithSchema(schema));
		await flush();
		const policyDisabled = forwarded(agentHostService);

		agentHostService.dispatchedActions.length = 0;
		defaultAccountService.setPreviewFeaturesEnabled(true);
		await flush();

		assert.deepStrictEqual({ policyDisabled, policyEnabled: forwarded(agentHostService) }, {
			policyDisabled: { [CopilotCliConfigKey.SecurityReviewSecretDetection]: false, [CopilotCliConfigKey.CodeReviewAgent]: false },
			policyEnabled: { [CopilotCliConfigKey.SecurityReviewSecretDetection]: true, [CopilotCliConfigKey.CodeReviewAgent]: true },
		});
	});

	test('forwards the on-device model settings and recomputes the account gate', async () => {
		const localModelSchema: Record<string, ConfigPropertySchema> = {
			[CopilotCliConfigKey.LocalModelEnabled]: { type: 'boolean', title: 'On-Device Models' },
			[CopilotCliConfigKey.LocalModelUseInAuto]: { type: 'boolean', title: 'Use On-Device Model in Auto' },
			[CopilotCliConfigKey.LocalModelLlamaServerPath]: { type: 'string', title: 'llama-server Path' },
			[CopilotCliConfigKey.LocalModelAccountGate]: { type: 'boolean', title: 'On-Device Models Allowed for Account' },
		};
		const mergedConfig = (service: MockAgentHostService) => Object.assign({}, ...service.dispatchedActions.map(a => (a.action as IRootConfigChangedAction).config));
		const { agentHostService, defaultAccountService, contextKeyService } = setup(disposables, {
			// Use in Auto is not set: it is forwarded as off.
			[LocalModelEnabledSettingId]: true,
			[LocalModelLlamaServerPathSettingId]: '  /opt/llama/llama-server ',
		});
		agentHostService.setRootState(makeRootStateWithSchema(localModelSchema));
		await flush();
		const signedOut = mergedConfig(agentHostService);

		agentHostService.dispatchedActions.length = 0;
		defaultAccountService.setDefaultAccount({ authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false }, accountName: 'octocat', sessionId: 's1', enterprise: false });
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		await flush();
		const signedIn = mergedConfig(agentHostService);

		agentHostService.dispatchedActions.length = 0;
		defaultAccountService.setPreviewFeaturesEnabled(false);
		await flush();

		assert.deepStrictEqual({ signedOut, signedIn, previewDisabled: mergedConfig(agentHostService) }, {
			signedOut: {
				[CopilotCliConfigKey.LocalModelEnabled]: true,
				[CopilotCliConfigKey.LocalModelUseInAuto]: false,
				[CopilotCliConfigKey.LocalModelLlamaServerPath]: '/opt/llama/llama-server',
				[CopilotCliConfigKey.LocalModelAccountGate]: false,
			},
			signedIn: {
				[CopilotCliConfigKey.LocalModelAccountGate]: true,
			},
			previewDisabled: {
				[CopilotCliConfigKey.LocalModelAccountGate]: false,
			},
		});
	});

	test('does not dispatch to a host whose schema does not advertise any key', async () => {
		const { agentHostService } = setup(disposables, {
			[AgentHostCopilotSdkLogLevelSettingId]: 'trace',
			[AgentHostOpus48PromptEnabledSettingId]: true,
		});
		agentHostService.setRootState(makeRootStateWithSchema({}));
		await flush();

		assert.deepStrictEqual(agentHostService.dispatchedActions as readonly unknown[], []);
	});

	test('does not forward the removed tgrep setting to a legacy host', async () => {
		const { agentHostService } = setup(disposables, {
			'chat.copilot.tgrep.enabled': false,
		});
		agentHostService.setRootState(makeRootStateWithSchema({
			tgrep: { type: 'boolean', title: 'Indexed Search (tgrep)' },
		}));
		await flush();

		assert.deepStrictEqual(agentHostService.dispatchedActions, []);
	});

	test('does not re-dispatch when the root config already carries structurally equal values', async () => {
		const { agentHostService } = setup(disposables, {
			[AgentHostCopilotSdkLogLevelSettingId]: 'trace',
			[AgentHostOpus48PromptEnabledSettingId]: true,
			[AgentHostCopilotModelCapabilityOverridesSettingId]: { 'preview-model-x': { family: 'claude-opus-4-8' } },
		});
		agentHostService.setRootState(makeRootStateWithSchema(fullSchema, {
			[CopilotCliConfigKey.CopilotSdkLogLevel]: 'trace',
			[CopilotCliConfigKey.Opus48Prompt]: true,
			[CopilotCliConfigKey.AdaptivePromptCacheVariant]: '',
			[CopilotCliConfigKey.CompactionAtRunEnd]: false,
			[CopilotCliConfigKey.ContextManagementVariant]: '',
			[CopilotCliConfigKey.HydraFusionHistoryScoring]: false,
			[CopilotCliConfigKey.SecurityReviewSecretDetection]: false,
			[CopilotCliConfigKey.CodeReviewAgent]: false,
			[CopilotCliConfigKey.ProgressUpdatesPrompt]: false,
			[CopilotCliConfigKey.ProgressUpdatesPromptDefaultControlled]: true,
			[CopilotCliConfigKey.ClaudeAdvisor]: false,
			[CopilotCliConfigKey.IndexedSearch]: true,
			[CopilotCliConfigKey.SearchSubagent]: false,
			[CopilotCliConfigKey.SearchSubagentGrepNudge]: false,
			[CopilotCliConfigKey.SearchSubagentModel]: '',
			[CopilotCliConfigKey.ExploreAgent]: true,
			[CopilotCliConfigKey.ExecutionSubagent]: false,
			[CopilotCliConfigKey.ExecutionSubagentModel]: 'gpt-5.6-luna',
			[CopilotCliConfigKey.ExecutionSubagentDefaultControlled]: true,
			[CopilotCliConfigKey.ExecutionSubagentModelDefaultControlled]: true,
			[CopilotCliConfigKey.LocalIndexEnabled]: true,
			[CopilotCliConfigKey.LocalMemory]: false,
			[CopilotCliConfigKey.MemoryMode]: 'system-prompt',
			[CopilotCliConfigKey.MemoryModeDefaultControlled]: true,
			[CopilotCliConfigKey.AutoModeTierOverride]: '',
			[CopilotCliConfigKey.ModelCapabilityOverrides]: { 'preview-model-x': { family: 'claude-opus-4-8' } },
			[CopilotCliConfigKey.EnableShellInitScript]: false,
			[CopilotCliConfigKey.BackgroundCompactionThreshold]: 0,
		}));
		await flush();

		assert.deepStrictEqual(agentHostService.dispatchedActions as readonly unknown[], []);
	});
});

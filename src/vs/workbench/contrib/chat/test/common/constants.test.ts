/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { ResourceMap } from '../../../../../base/common/map.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { ManagedSettingsData } from '../../../../../base/common/policy.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentHostEnablementService } from '../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { AgentHostClaudeAgentEnabledSettingId, AgentHostCodexAgentEnabledSettingId } from '../../../../../platform/agentHost/common/agentService.js';
import { COPILOT_SANDBOX_ENABLED_KEY, COPILOT_TEMPORARY_DEFAULT_TO_LOCAL_HARNESS_KEY, COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY, IManagedSettingsService, NullManagedSettingsService, requiresCopilotAgentHost } from '../../../../../platform/policy/common/copilotManagedSettings.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { Configuration, ConfigurationModel } from '../../../../../platform/configuration/common/configurationModels.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService, Workspace, toWorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { ChatConfiguration, ChatPermissionLevel, CopilotHarnessIntroductionMode, getChatPermissionLevelFromDefaultConfiguration, getComputedDefaultSessionType, getCopilotHarnessIntroductionMode, getDefaultNewChatSessionType, getDefaultNewChatSessionTypeAndReason, getDefaultNewChatSessionTypeAndReasonFromServices, getLocalChatFallbackRefusal, getLocalFallbackSessionTypeSelectionReason, IDefaultNewChatSessionTypeOptions, isEditorLocalAgentEnabled, isLocalAgentHostSessionTypeDisabledByPolicy, isNewChatSessionTypeUsable, isVisibleEditorChatSessionType, recordUserSelectedSessionType } from '../../common/constants.js';
import { localChatSessionType, SessionType, IChatSessionsExtensionPoint, IChatSessionsService } from '../../common/chatSessionsService.js';
import { MockChatSessionsService } from './mockChatSessionsService.js';
import { TestContextService, TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { getRememberedSessionType, storeUserSelectedSessionType } from '../../common/chatSessionTypePreference.js';
import { getAgentHostPolicyGaps } from '../../../../../platform/agentHost/common/agentHostPolicyReadiness.js';
import { Extensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ILocalChatAvailabilityService, LocalChatAvailabilityService } from '../../common/localChatAvailability.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';

suite('ChatConfiguration defaults', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const localWorkspace = createWorkspace(URI.file('/workspace'));

	test('while a feature hides local chats, a new chat without another session type is Copilot and cannot fall back to Local, except in virtual workspaces and under the policy that keeps Local the default; otherwise Local is the fallback', () => {
		const chatSessionsService = createChatSessionsService();
		const resolve = (localChatHidden: boolean, workspace = localWorkspace, keepLocalByPolicy = false) => {
			const configurationService = new TestConfigurationService({
				[ChatConfiguration.DefaultToCopilotHarness]: false,
				[ChatConfiguration.EditorPreferCopilotHarness]: false,
				[ChatConfiguration.EditorLocalAgentEnabled]: false,
			});
			if (keepLocalByPolicy) {
				sinon.stub(configurationService, 'inspect').callThrough().withArgs(ChatConfiguration.TemporaryDefaultToLocalHarness).returns({ policyValue: true });
			}
			const result = {
				newChat: getDefaultNewChatSessionType(configurationService, chatSessionsService, disposables.add(new TestStorageService()), workspace, false, { localChatHidden }),
				localOffered: isVisibleEditorChatSessionType(localChatSessionType, configurationService, chatSessionsService, workspace, false, false, false, localChatHidden),
				fallbackRefused: !!getLocalChatFallbackRefusal(configurationService, workspace, false, localChatHidden),
			};
			sinon.restore();
			return result;
		};

		assert.deepStrictEqual({
			hidden: resolve(true),
			shown: resolve(false),
			hiddenVirtual: resolve(true, createWorkspace(URI.parse('virtual:/workspace'))),
			hiddenKeptByPolicy: resolve(true, localWorkspace, true),
		}, {
			hidden: { newChat: SessionType.AgentHostCopilot, localOffered: false, fallbackRefused: true },
			shown: { newChat: localChatSessionType, localOffered: true, fallbackRefused: false },
			hiddenVirtual: { newChat: localChatSessionType, localOffered: true, fallbackRefused: false },
			hiddenKeptByPolicy: { newChat: localChatSessionType, localOffered: true, fallbackRefused: false },
		});
	});

	test('Copilot harness defaults on without experiment controls or experimental tags', () => {
		const settings = Registry.as<IConfigurationRegistry>(Extensions.Configuration).getConfigurationProperties();
		assert.deepStrictEqual([ChatConfiguration.DefaultToCopilotHarness, ChatConfiguration.EditorPreferCopilotHarness].map(key => {
			const setting = settings[key];
			return {
				default: setting.default,
				experiment: setting.experiment,
				tags: setting.tags,
			};
		}), Array.from({ length: 2 }, () => ({
			default: true,
			experiment: undefined,
			tags: undefined,
		})));
	});

	function createWorkspace(...resources: URI[]): Workspace {
		return new Workspace(
			resources.map(resource => resource.toString()).join(','),
			resources.map(toWorkspaceFolder),
			false,
			null,
			() => false,
		);
	}

	test('normalizes the Copilot harness introduction mode', () => {
		assert.deepStrictEqual([
			getCopilotHarnessIntroductionMode(new TestConfigurationService({ [ChatConfiguration.CopilotHarnessIntroductionMode]: CopilotHarnessIntroductionMode.NewSession })),
			getCopilotHarnessIntroductionMode(new TestConfigurationService({ [ChatConfiguration.CopilotHarnessIntroductionMode]: CopilotHarnessIntroductionMode.AfterRequest })),
			getCopilotHarnessIntroductionMode(new TestConfigurationService({ [ChatConfiguration.CopilotHarnessIntroductionMode]: 'unexpected' })),
		], [
			CopilotHarnessIntroductionMode.NewSession,
			CopilotHarnessIntroductionMode.AfterRequest,
			CopilotHarnessIntroductionMode.Off,
		]);
	});

	function createChatSessionsService(...types: string[]): MockChatSessionsService {
		const service = new MockChatSessionsService();
		service.setContributions(types.map(type => ({
			type,
			name: type,
			displayName: type,
			description: type,
		} satisfies IChatSessionsExtensionPoint)));
		return service;
	}

	test('permission rules require Copilot even with explicit Local, virtual workspaces, or an unavailable host', () => {
		const configuration = new TestConfigurationService();
		const sessions = createChatSessionsService();
		const storage = disposables.add(new TestStorageService());
		storeUserSelectedSessionType(storage, localChatSessionType);
		const results = [localWorkspace, createWorkspace(URI.parse('virtual:/workspace'))].flatMap(workspace =>
			[true, false].map(enabled => ({
				computed: getComputedDefaultSessionType(configuration, sessions, workspace, enabled, false, true),
				explicit: getDefaultNewChatSessionType(configuration, sessions, storage, workspace, enabled, { explicitOverride: localChatSessionType }, false, true),
				remembered: getDefaultNewChatSessionType(configuration, sessions, storage, workspace, enabled, undefined, false, true),
				usable: isNewChatSessionTypeUsable(localChatSessionType, configuration, sessions, workspace, enabled, false, true),
				visible: isVisibleEditorChatSessionType(localChatSessionType, configuration, sessions, workspace, false, enabled, true),
			})));
		assert.deepStrictEqual(results, Array.from({ length: 4 }, () => ({
			computed: SessionType.AgentHostCopilot, explicit: SessionType.AgentHostCopilot, remembered: SessionType.AgentHostCopilot, usable: false, visible: true,
		})));
	});

	suite('temporary Local harness policy', () => {
		teardown(() => sinon.restore());

		function createConfiguration(policyValue: boolean | undefined, userValue = false) {
			const configuration = new TestConfigurationService({
				[ChatConfiguration.DefaultToCopilotHarness]: true,
				[ChatConfiguration.EditorPreferCopilotHarness]: true,
				[ChatConfiguration.EditorLocalAgentEnabled]: false,
				[ChatConfiguration.TemporaryDefaultToLocalHarness]: userValue,
			});
			disposables.add(configuration.onDidChangeConfigurationEmitter);
			sinon.stub(configuration, 'inspect').callThrough()
				.withArgs(ChatConfiguration.TemporaryDefaultToLocalHarness).returns({ policyValue, userValue });
			return configuration;
		}

		function requiresAgentHost(configuration: IConfigurationService, sandbox: boolean, permissions: boolean, allowLocal = true): boolean {
			const settings: ManagedSettingsData = {
				[COPILOT_SANDBOX_ENABLED_KEY]: sandbox,
				...(permissions ? { 'permissions.deny': '["Shell"]' } : {}),
				[COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY]: allowLocal,
				[COPILOT_TEMPORARY_DEFAULT_TO_LOCAL_HARNESS_KEY]: true,
			};
			return requiresCopilotAgentHost(new class extends NullManagedSettingsService {
				override getManagedSettings() { return settings; }
				override getManagedSettingValue(key: string) { return settings[key]; }
			}(), configuration);
		}

		test('keeps Local visible and usable despite rollout settings, sandbox and permission routing', () => {
			const configuration = createConfiguration(true);
			const sessions = createChatSessionsService(SessionType.AgentHostCopilot);
			const storage = disposables.add(new TestStorageService());
			const results = [localWorkspace, createWorkspace(URI.parse('virtual:/workspace'))].flatMap(workspace =>
				[false, true].flatMap(enabled =>
					[false, true].flatMap(sandbox =>
						[false, true].map(permissions => {
							const required = requiresAgentHost(configuration, sandbox, permissions);
							return {
								computed: getComputedDefaultSessionType(configuration, sessions, workspace, enabled, sandbox, required),
								newChat: getDefaultNewChatSessionType(configuration, sessions, storage, workspace, enabled, undefined, sandbox, required),
								currentLocal: getDefaultNewChatSessionType(configuration, sessions, storage, workspace, enabled, { currentSessionType: localChatSessionType }, sandbox, required),
								usable: isNewChatSessionTypeUsable(localChatSessionType, configuration, sessions, workspace, enabled, sandbox, required),
								visible: isVisibleEditorChatSessionType(localChatSessionType, configuration, sessions, workspace, sandbox, enabled, required),
							};
						}))));
			assert.deepStrictEqual(results, Array.from({ length: 16 }, () => ({
				computed: localChatSessionType, newChat: localChatSessionType, currentLocal: localChatSessionType, usable: true, visible: true,
			})));
		});

		test('preserves explicit, remembered and current harness choices without changing storage', () => {
			const configuration = createConfiguration(true);
			const required = requiresAgentHost(configuration, true, true);
			const types = [localChatSessionType, SessionType.AgentHostCopilot, SessionType.AgentHostClaude, SessionType.AgentHostCodex];
			const sessions = createChatSessionsService(...types);
			const results = types.map(type => {
				const storage = disposables.add(new TestStorageService());
				const current = getDefaultNewChatSessionType(configuration, sessions, storage, localWorkspace, true, { currentSessionType: type }, true, required);
				storeUserSelectedSessionType(storage, type);
				return {
					explicit: getDefaultNewChatSessionType(configuration, sessions, storage, localWorkspace, true, { explicitOverride: type }, true, required),
					remembered: getDefaultNewChatSessionType(configuration, sessions, storage, localWorkspace, true, undefined, true, required),
					current,
					stored: getRememberedSessionType(storage),
				};
			});
			assert.deepStrictEqual(results, types.map(type => ({ explicit: type, remembered: type, current: type, stored: type })));
		});

		test('explicit Local prohibition overrides the managed escape hatch without changing stored choices', () => {
			const configuration = createConfiguration(true);
			const sessions = createChatSessionsService();
			const storage = disposables.add(new TestStorageService());
			storeUserSelectedSessionType(storage, localChatSessionType);
			const required = requiresAgentHost(configuration, false, false, false);
			const results = [localWorkspace, createWorkspace(URI.parse('virtual:/workspace'))].flatMap(workspace =>
				[false, true].map(enabled => ({
					computed: getComputedDefaultSessionType(configuration, sessions, workspace, enabled, false, required),
					explicit: getDefaultNewChatSessionType(configuration, sessions, storage, workspace, enabled, { explicitOverride: localChatSessionType }, false, required),
					remembered: getDefaultNewChatSessionType(configuration, sessions, storage, workspace, enabled, undefined, false, required),
					current: getDefaultNewChatSessionType(configuration, sessions, storage, workspace, enabled, { currentSessionType: localChatSessionType }, false, required),
					usable: isNewChatSessionTypeUsable(localChatSessionType, configuration, sessions, workspace, enabled, false, required),
					visible: isVisibleEditorChatSessionType(localChatSessionType, configuration, sessions, workspace, false, enabled, required),
				})));
			assert.deepStrictEqual({ required, results, stored: getRememberedSessionType(storage) }, {
				required: true,
				results: Array.from({ length: 4 }, () => ({
					computed: SessionType.AgentHostCopilot, explicit: SessionType.AgentHostCopilot,
					remembered: SessionType.AgentHostCopilot, current: SessionType.AgentHostCopilot,
					usable: false, visible: true,
				})),
				stored: localChatSessionType,
			});
		});

		test('absent or false policy does not opt out even when the user sets the hidden setting', () => {
			const sessions = createChatSessionsService(SessionType.AgentHostCopilot);
			const storage = disposables.add(new TestStorageService());
			const results = [undefined, false].map(value => {
				const configuration = createConfiguration(value, true);
				return {
					default: getComputedDefaultSessionType(configuration, sessions, localWorkspace, true),
					required: getDefaultNewChatSessionType(configuration, sessions, storage, localWorkspace, true, { explicitOverride: localChatSessionType }, true, true),
					local: isEditorLocalAgentEnabled(configuration, localWorkspace),
				};
			});
			assert.deepStrictEqual(results, Array.from({ length: 2 }, () => ({
				default: SessionType.AgentHostCopilot, required: SessionType.AgentHostCopilot, local: false,
			})));
		});
	});

	suite('enterprise policy diagnostics preserve existing rollout selection', () => {
		const legacyRequirements = [
			{ policy: 'ChatMCP', setting: 'chat.mcp.access', value: 'none', reportsGap: true },
			{ policy: 'ChatHooks', setting: 'chat.useHooks', value: false, reportsGap: true },
			{ policy: 'ChatPluginsEnabled', setting: 'chat.plugins.enabled', value: false, reportsGap: true },
			{ policy: 'ChatToolsEligibleForAutoApproval', setting: 'chat.tools.eligibleForAutoApproval', value: { tool: false }, reportsGap: true },
			{ policy: 'ChatAgentSandboxEnabled', setting: 'chat.agent.sandbox.enabled', value: 'on', reportsGap: false },
			{ policy: 'ChatAgentSandboxAllowNetwork', setting: 'chat.agent.sandbox.network.allowNetwork', value: false, reportsGap: false },
			{ policy: 'ChatAgentSandboxAllowUnsandboxedCommands', setting: 'chat.agent.sandbox.allowUnsandboxedCommands', value: false, reportsGap: false },
		];
		setup(() => {
			sinon.stub(Registry.as<IConfigurationRegistry>(Extensions.Configuration), 'getPolicyConfigurations')
				.returns(new Map([...legacyRequirements.map(({ policy, setting }): [string, string] => [policy, setting]), ['ChatAllowManagedMcpServersOnly', 'chat.mcp.allowManagedServersOnly']]));
		});
		teardown(() => sinon.restore());

		function createRestrictedConfiguration(settings: Record<string, unknown> = {}) {
			const configuration = new TestConfigurationService({ [ChatConfiguration.DefaultToCopilotHarness]: true, ...settings });
			disposables.add(configuration.onDidChangeConfigurationEmitter);
			const inspection = sinon.stub(configuration, 'inspect').callThrough();
			inspection.withArgs('chat.mcp.access').returns({ policyValue: 'none' });
			inspection.withArgs('chat.useHooks').returns({ policyValue: false });
			return { configuration, inspection };
		}

		test('legacy gaps remain visible and retired sandbox policies stay excluded without changing either rollout default', () => {
			const sessions = createChatSessionsService(SessionType.AgentHostCopilot);
			const storage = disposables.add(new TestStorageService());
			for (const { policy, setting, value, reportsGap } of legacyRequirements) {
				for (const rolloutDefault of [false, true]) {
					const { configuration, inspection } = createRestrictedConfiguration({
						[ChatConfiguration.DefaultToCopilotHarness]: rolloutDefault,
						'chat.agent.sandbox.enabled': 'on',
						'chat.agent.sandbox.enabledWindows': 'on',
					});
					inspection.withArgs('chat.mcp.access').returns({});
					inspection.withArgs('chat.useHooks').returns({});
					inspection.withArgs(setting).returns({ policyValue: value });
					const expected = rolloutDefault ? SessionType.AgentHostCopilot : localChatSessionType;
					assert.deepStrictEqual({
						gaps: getAgentHostPolicyGaps(configuration).map(gap => gap.policyName),
						computed: getComputedDefaultSessionType(configuration, sessions, localWorkspace, true),
						resolved: resolveSessionTypeWithReason(configuration, sessions, storage, localWorkspace, true),
					}, { gaps: reportsGap ? [policy] : [], computed: expected, resolved: { sessionType: expected, selectionReason: 'computedDefault' } });
				}
			}
		});

		test('applied gaps do not change the Copilot default or expose a hidden Local picker entry', () => {
			const { configuration } = createRestrictedConfiguration({
				[ChatConfiguration.EditorPreferCopilotHarness]: true,
				[ChatConfiguration.EditorLocalAgentEnabled]: false,
			});
			const sessions = createChatSessionsService(SessionType.AgentHostCopilot);
			const storage = disposables.add(new TestStorageService());
			assert.deepStrictEqual({
				reported: getAgentHostPolicyGaps(configuration).map(gap => gap.policyName),
				computed: getComputedDefaultSessionType(configuration, sessions, localWorkspace, true),
				resolved: resolveSessionTypeWithReason(configuration, sessions, storage, localWorkspace, true),
				visible: isVisibleEditorChatSessionType(localChatSessionType, configuration, sessions, localWorkspace),
				localExperiment: configuration.getValue(ChatConfiguration.EditorLocalAgentEnabled),
			}, {
				reported: ['ChatHooks', 'ChatMCP'],
				computed: SessionType.AgentHostCopilot,
				resolved: { sessionType: SessionType.AgentHostCopilot, selectionReason: 'computedDefault' },
				visible: false,
				localExperiment: false,
			});
		});

		test('applied gaps preserve remembered and inherited Copilot choices and selection reasons', () => {
			const { configuration } = createRestrictedConfiguration();
			const sessions = createChatSessionsService(SessionType.AgentHostCopilot);
			const storage = disposables.add(new TestStorageService());
			const inherited = resolveSessionTypeWithReason(configuration, sessions, storage, localWorkspace, true, { currentSessionType: SessionType.AgentHostCopilot });
			storeUserSelectedSessionType(storage, SessionType.AgentHostCopilot);
			assert.deepStrictEqual({
				inherited,
				remembered: resolveSessionTypeWithReason(configuration, sessions, storage, localWorkspace, true),
				saved: getRememberedSessionType(storage),
			}, {
				inherited: { sessionType: SessionType.AgentHostCopilot, selectionReason: 'currentSession' },
				remembered: { sessionType: SessionType.AgentHostCopilot, selectionReason: 'rememberedSelection' },
				saved: SessionType.AgentHostCopilot,
			});
		});

		test('explicit selection, other providers, and virtual workspaces retain their semantics', () => {
			const { configuration } = createRestrictedConfiguration();
			const sessions = createChatSessionsService(SessionType.AgentHostCopilot, SessionType.AgentHostClaude, SessionType.AgentHostCodex, 'remote-agent-host');
			const storage = disposables.add(new TestStorageService());
			assert.deepStrictEqual({
				explicit: resolveSessionTypeWithReason(configuration, sessions, storage, localWorkspace, true, { explicitOverride: SessionType.AgentHostCopilot }),
				others: [SessionType.AgentHostClaude, SessionType.AgentHostCodex, 'remote-agent-host'].map(type =>
					getDefaultNewChatSessionType(configuration, sessions, storage, localWorkspace, true, { currentSessionType: type })),
				virtual: getDefaultNewChatSessionType(configuration, sessions, storage, createWorkspace(URI.parse('vscode-vfs://test/repo')), true),
			}, {
				explicit: { sessionType: SessionType.AgentHostCopilot, selectionReason: 'explicitOverride' },
				others: [SessionType.AgentHostClaude, SessionType.AgentHostCodex, 'remote-agent-host'],
				virtual: SessionType.AgentHostCopilot,
			});
		});

		test('diagnostic gaps do not override the enterprise sandbox floor', () => {
			const { configuration } = createRestrictedConfiguration();
			const sessions = createChatSessionsService(SessionType.AgentHostCopilot);
			const storage = disposables.add(new TestStorageService());
			assert.deepStrictEqual({
				resolved: getDefaultNewChatSessionTypeAndReasonFromServices(configuration, sessions, storage, localWorkspace, true, undefined, true),
				computed: getComputedDefaultSessionType(configuration, sessions, localWorkspace, true, true),
				localEnabled: isEditorLocalAgentEnabled(configuration, localWorkspace, true),
			}, {
				resolved: { sessionType: SessionType.AgentHostCopilot, selectionReason: 'computedDefault' },
				computed: SessionType.AgentHostCopilot,
				localEnabled: false,
			});
		});

		test('applied gaps preserve provider ordering when Local is hidden', () => {
			const { configuration } = createRestrictedConfiguration({
				[ChatConfiguration.DefaultToCopilotHarness]: false,
				[ChatConfiguration.EditorLocalAgentEnabled]: false,
			});
			assert.deepStrictEqual(
				[SessionType.AgentHostCopilot, SessionType.AgentHostClaude, SessionType.AgentHostCodex].map(type =>
					getComputedDefaultSessionType(configuration, createChatSessionsService(type), localWorkspace, true)),
				[SessionType.AgentHostCopilot, SessionType.AgentHostClaude, SessionType.AgentHostCodex],
			);
		});

		test('policy removal clears diagnostics without changing harness selection', () => {
			const { configuration, inspection } = createRestrictedConfiguration();
			const sessions = createChatSessionsService(SessionType.AgentHostCopilot);
			const storage = disposables.add(new TestStorageService());
			const resolve = () => getDefaultNewChatSessionType(configuration, sessions, storage, localWorkspace, true);
			const before = { sessionType: resolve(), gaps: getAgentHostPolicyGaps(configuration).map(gap => gap.policyName) };
			inspection.withArgs('chat.mcp.access').returns({});
			inspection.withArgs('chat.useHooks').returns({});
			assert.deepStrictEqual({
				before,
				after: { sessionType: resolve(), gaps: getAgentHostPolicyGaps(configuration).map(gap => gap.policyName) },
			}, {
				before: { sessionType: SessionType.AgentHostCopilot, gaps: ['ChatHooks', 'ChatMCP'] },
				after: { sessionType: SessionType.AgentHostCopilot, gaps: [] },
			});
		});

		test('applied gaps do not change the configured Agent Host selection', () => {
			const sessions = createChatSessionsService(SessionType.AgentHostCopilot);
			const storage = disposables.add(new TestStorageService());
			for (const rolloutDefault of [false, true]) {
				for (const applied of [false, true]) {
					const { configuration, inspection } = createRestrictedConfiguration({
						[ChatConfiguration.DefaultToCopilotHarness]: rolloutDefault,
					});
					if (!applied) {
						inspection.withArgs('chat.mcp.access').returns({});
						inspection.withArgs('chat.useHooks').returns({});
					}
					const expected = rolloutDefault ? SessionType.AgentHostCopilot : localChatSessionType;
					assert.deepStrictEqual({
						computed: getComputedDefaultSessionType(configuration, sessions, localWorkspace, true),
						resolved: resolveSessionTypeWithReason(configuration, sessions, storage, localWorkspace, true),
						rolloutDefault: configuration.getValue(ChatConfiguration.DefaultToCopilotHarness),
						remembered: getRememberedSessionType(storage),
					}, { computed: expected, resolved: { sessionType: expected, selectionReason: 'computedDefault' }, rolloutDefault, remembered: undefined });
				}
			}
		});

		test('applied gaps preserve the Copilot preference and its selection reason', () => {
			const sessions = createChatSessionsService(SessionType.AgentHostCopilot);
			const storage = disposables.add(new TestStorageService());
			const { configuration } = createRestrictedConfiguration({
				[ChatConfiguration.DefaultToCopilotHarness]: false,
				[ChatConfiguration.EditorPreferCopilotHarness]: true,
			});
			assert.deepStrictEqual(resolveSessionTypeWithReason(configuration, sessions, storage, localWorkspace, true),
				{ sessionType: SessionType.AgentHostCopilot, selectionReason: 'copilotPreference' });
		});

		test('review-only applied policies do not override harness selection', () => {
			const { configuration, inspection } = createRestrictedConfiguration();
			inspection.withArgs('chat.mcp.access').returns({});
			inspection.withArgs('chat.useHooks').returns({});
			inspection.withArgs('chat.mcp.allowManagedServersOnly').returns({ policyValue: true });
			const sessions = createChatSessionsService(SessionType.AgentHostCopilot);
			const storage = disposables.add(new TestStorageService());
			assert.deepStrictEqual(getAgentHostPolicyGaps(configuration).map(gap => gap.policyName), ['ChatAllowManagedMcpServersOnly']);
			assert.deepStrictEqual(resolveSessionTypeWithReason(configuration, sessions, storage, localWorkspace, true),
				{ sessionType: SessionType.AgentHostCopilot, selectionReason: 'computedDefault' });
		});

		test('diagnostics cannot enable an unavailable Agent Host', () => {
			const { configuration } = createRestrictedConfiguration();
			const sessions = createChatSessionsService(SessionType.AgentHostCopilot);
			const storage = disposables.add(new TestStorageService());
			assert.strictEqual(getDefaultNewChatSessionType(configuration, sessions, storage, localWorkspace, false), localChatSessionType);
		});

		test('real configuration layering preserves rollout changes and policy-over-user harness preference', () => {
			const logService = new NullLogService();
			const empty = () => ConfigurationModel.createEmptyModel(logService);
			const defaults = empty();
			defaults.setValue(ChatConfiguration.DefaultToCopilotHarness, true);
			const policy = empty();
			policy.setValue('chat.mcp.access', 'none');
			policy.setValue(ChatConfiguration.EditorPreferCopilotHarness, false);
			const user = empty();
			user.setValue(ChatConfiguration.EditorPreferCopilotHarness, true);
			const model = new Configuration(defaults, policy, empty(), user, empty(), empty(), new ResourceMap(), empty(), new ResourceMap(), logService);
			const configuration = new TestConfigurationService();
			disposables.add(configuration.onDidChangeConfigurationEmitter);
			const values = sinon.stub(configuration, 'getValue').callThrough();
			for (const key of [ChatConfiguration.DefaultToCopilotHarness, ChatConfiguration.EditorPreferCopilotHarness]) {
				values.withArgs(key).callsFake(() => model.getValue(key, {}, localWorkspace));
			}
			const inspection = sinon.stub(configuration, 'inspect').callThrough();
			inspection.withArgs('chat.mcp.access').callsFake(() => model.inspect('chat.mcp.access', {}, localWorkspace));
			const sessions = createChatSessionsService(SessionType.AgentHostCopilot);
			const storage = disposables.add(new TestStorageService());
			const resolve = () => getDefaultNewChatSessionType(configuration, sessions, storage, localWorkspace, true);
			assert.strictEqual(resolve(), SessionType.AgentHostCopilot);
			assert.strictEqual(defaults.getValue(ChatConfiguration.DefaultToCopilotHarness), true);
			defaults.setValue(ChatConfiguration.DefaultToCopilotHarness, false);
			model.updateDefaultConfiguration(defaults);
			assert.strictEqual(resolve(), localChatSessionType);
			policy.setValue(ChatConfiguration.EditorPreferCopilotHarness, true);
			model.updatePolicyConfiguration(policy);
			assert.strictEqual(resolve(), SessionType.AgentHostCopilot);
		});

		test('applied gaps do not make a hidden remembered Local choice usable', () => {
			const { configuration } = createRestrictedConfiguration({
				[ChatConfiguration.DefaultToCopilotHarness]: false,
				[ChatConfiguration.EditorLocalAgentEnabled]: false,
			});
			const sessions = createChatSessionsService(SessionType.AgentHostClaude, SessionType.AgentHostCopilot);
			const storage = disposables.add(new TestStorageService());
			storeUserSelectedSessionType(storage, localChatSessionType);
			assert.strictEqual(resolveSessionTypeWithReason(configuration, sessions, storage, localWorkspace, true).sessionType, SessionType.AgentHostClaude);
		});
	});

	function resolveSessionType(
		configurationService: IConfigurationService,
		chatSessionsService: IChatSessionsService,
		storageService: IStorageService,
		workspace: Workspace,
		agentHostEnabled: boolean,
		options?: IDefaultNewChatSessionTypeOptions,
	) {
		const accessor = disposables.add(new TestInstantiationService());
		accessor.set(IManagedSettingsService, new NullManagedSettingsService());
		accessor.set(IConfigurationService, configurationService);
		accessor.set(IChatSessionsService, chatSessionsService);
		accessor.set(IStorageService, storageService);
		accessor.set(IWorkspaceContextService, new TestContextService(workspace));
		accessor.set(IAgentHostEnablementService, { _serviceBrand: undefined, enabled: constObservable(agentHostEnabled), managedSandboxEnforced: constObservable(false), managedSandboxAllowsBypass: constObservable(false) });
		accessor.set(ILocalChatAvailabilityService, upcastPartial<ILocalChatAvailabilityService>({ hidden: constObservable(false) }));
		return { sessionType: getDefaultNewChatSessionTypeAndReason(accessor, options).sessionType };
	}

	function resolveSessionTypeWithReason(
		configurationService: IConfigurationService,
		chatSessionsService: IChatSessionsService,
		storageService: IStorageService,
		workspace: Workspace,
		agentHostEnabled: boolean,
		options?: IDefaultNewChatSessionTypeOptions,
	) {
		const accessor = disposables.add(new TestInstantiationService());
		accessor.set(IManagedSettingsService, new NullManagedSettingsService());
		accessor.set(IConfigurationService, configurationService);
		accessor.set(IChatSessionsService, chatSessionsService);
		accessor.set(IStorageService, storageService);
		accessor.set(IWorkspaceContextService, new TestContextService(workspace));
		accessor.set(IAgentHostEnablementService, { _serviceBrand: undefined, enabled: constObservable(agentHostEnabled), managedSandboxEnforced: constObservable(false), managedSandboxAllowsBypass: constObservable(false) });
		accessor.set(ILocalChatAvailabilityService, upcastPartial<ILocalChatAvailabilityService>({ hidden: constObservable(false) }));
		return getDefaultNewChatSessionTypeAndReason(accessor, options);
	}

	test('default permission configuration maps setting values to Agent Host values', () => {
		assert.deepStrictEqual({
			manual: getChatPermissionLevelFromDefaultConfiguration('manual'),
			assisted: getChatPermissionLevelFromDefaultConfiguration('assisted'),
			allowAll: getChatPermissionLevelFromDefaultConfiguration('allowAll'),
			legacyDefault: getChatPermissionLevelFromDefaultConfiguration('default'),
			legacyAutoApprove: getChatPermissionLevelFromDefaultConfiguration('autoApprove'),
			invalid: getChatPermissionLevelFromDefaultConfiguration('invalid'),
		}, {
			manual: ChatPermissionLevel.Default,
			assisted: ChatPermissionLevel.Assisted,
			allowAll: ChatPermissionLevel.AutoApprove,
			legacyDefault: ChatPermissionLevel.Default,
			legacyAutoApprove: ChatPermissionLevel.AutoApprove,
			invalid: undefined,
		});
	});

	test('local fallback reason identifies failed Agent Host acquisition', () => {
		assert.deepStrictEqual({
			agentHostUnavailable: getLocalFallbackSessionTypeSelectionReason(SessionType.AgentHostCopilot, false),
			agentHostAcquired: getLocalFallbackSessionTypeSelectionReason(SessionType.AgentHostCopilot, true),
			nonAgentHostUnavailable: getLocalFallbackSessionTypeSelectionReason(SessionType.CopilotCLI, false),
			inheritedReason: getLocalFallbackSessionTypeSelectionReason(SessionType.CopilotCLI, false, 'computedDefault'),
		}, {
			agentHostUnavailable: 'agentHostUnavailable',
			agentHostAcquired: undefined,
			nonAgentHostUnavailable: undefined,
			inheritedReason: 'computedDefault',
		});
	});

	test('editor default returns local when agent host disabled and local enabled', () => {
		const configurationService = new TestConfigurationService();
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot);
		const storageService = disposables.add(new TestStorageService());

		assert.deepStrictEqual({
			computed: getComputedDefaultSessionType(configurationService, chatSessionsService, localWorkspace, false),
			rememberedAware: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, false),
			localVisible: isVisibleEditorChatSessionType(localChatSessionType, configurationService, chatSessionsService, localWorkspace),
		}, {
			computed: localChatSessionType,
			rememberedAware: localChatSessionType,
			localVisible: true,
		});
	});

	test('editor default prefers agent host Copilot when the agent host is enabled', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.DefaultToCopilotHarness]: Registry.as<IConfigurationRegistry>(Extensions.Configuration).getConfigurationProperties()[ChatConfiguration.DefaultToCopilotHarness].default,
		});
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot);
		const storageService = disposables.add(new TestStorageService());

		assert.deepStrictEqual({
			computed: getComputedDefaultSessionType(configurationService, chatSessionsService, localWorkspace, true),
			rememberedAware: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true),
			localVisible: isVisibleEditorChatSessionType(localChatSessionType, configurationService, chatSessionsService, localWorkspace),
		}, {
			computed: SessionType.AgentHostCopilot,
			rememberedAware: SessionType.AgentHostCopilot,
			localVisible: true,
		});
	});

	test('editor default stays local when both Copilot preferences are explicitly disabled', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.DefaultToCopilotHarness]: false,
			[ChatConfiguration.EditorPreferCopilotHarness]: false,
		});
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot);
		const storageService = disposables.add(new TestStorageService());

		assert.deepStrictEqual({
			computed: getComputedDefaultSessionType(configurationService, chatSessionsService, localWorkspace, true),
			rememberedAware: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true),
		}, {
			computed: localChatSessionType,
			rememberedAware: localChatSessionType,
		});
	});

	test('remembered Copilot session yields to Local when Copilot harness is neither default nor preferred', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.DefaultToCopilotHarness]: false,
			[ChatConfiguration.EditorPreferCopilotHarness]: false,
		});
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot, SessionType.AgentHostClaude);
		const storageService = disposables.add(new TestStorageService());

		storeUserSelectedSessionType(storageService, SessionType.AgentHostCopilot);

		assert.deepStrictEqual({
			computed: getComputedDefaultSessionType(configurationService, chatSessionsService, localWorkspace, true),
			resolved: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true),
		}, {
			computed: localChatSessionType,
			resolved: localChatSessionType,
		});
	});

	test('remembered Claude session is preserved even when Copilot harness is disabled', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.DefaultToCopilotHarness]: false,
			[ChatConfiguration.EditorPreferCopilotHarness]: false,
		});
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot, SessionType.AgentHostClaude);
		const storageService = disposables.add(new TestStorageService());

		storeUserSelectedSessionType(storageService, SessionType.AgentHostClaude);

		assert.deepStrictEqual({
			resolved: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true),
		}, {
			resolved: SessionType.AgentHostClaude,
		});
	});

	test('editor default keeps agent host Copilot before contribution registers', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.DefaultToCopilotHarness]: true,
			[ChatConfiguration.EditorLocalAgentEnabled]: false,
		});
		const chatSessionsService = createChatSessionsService(SessionType.CopilotCLI);
		const storageService = disposables.add(new TestStorageService());

		assert.deepStrictEqual({
			computed: getComputedDefaultSessionType(configurationService, chatSessionsService, localWorkspace, true),
			rememberedAware: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true),
			localVisible: isVisibleEditorChatSessionType(localChatSessionType, configurationService, chatSessionsService, localWorkspace),
		}, {
			computed: SessionType.AgentHostCopilot,
			rememberedAware: SessionType.AgentHostCopilot,
			localVisible: true,
		});
	});

	test('editor default skips extension host Copilot CLI', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.EditorLocalAgentEnabled]: false,
		});
		const chatSessionsService = createChatSessionsService(SessionType.CopilotCLI, SessionType.AgentHostCopilot);
		const storageService = disposables.add(new TestStorageService());

		assert.deepStrictEqual({
			computed: getComputedDefaultSessionType(configurationService, chatSessionsService, localWorkspace, false),
			rememberedAware: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, false),
			extensionHostVisible: isVisibleEditorChatSessionType(SessionType.CopilotCLI, configurationService, chatSessionsService, localWorkspace),
		}, {
			computed: SessionType.AgentHostCopilot,
			rememberedAware: SessionType.AgentHostCopilot,
			extensionHostVisible: false,
		});
	});

	test('remembered extension host Copilot CLI falls back for a new chat', () => {
		const configurationService = new TestConfigurationService();
		const chatSessionsService = createChatSessionsService(SessionType.CopilotCLI, SessionType.AgentHostCopilot);
		const storageService = disposables.add(new TestStorageService());

		recordUserSelectedSessionType(storageService, configurationService, chatSessionsService, localWorkspace, SessionType.CopilotCLI, true);

		assert.deepStrictEqual({
			remembered: getRememberedSessionType(storageService),
			rememberedUsable: isNewChatSessionTypeUsable(SessionType.CopilotCLI, configurationService, chatSessionsService, localWorkspace),
			newSessionType: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true),
		}, {
			remembered: SessionType.CopilotCLI,
			rememberedUsable: false,
			newSessionType: localChatSessionType,
		});
	});

	test('current extension host Copilot CLI is not inherited by a new chat', () => {
		const configurationService = new TestConfigurationService();
		const chatSessionsService = createChatSessionsService(SessionType.CopilotCLI, SessionType.AgentHostCopilot);
		const storageService = disposables.add(new TestStorageService());

		assert.deepStrictEqual(
			resolveSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: SessionType.CopilotCLI }),
			{ sessionType: localChatSessionType }
		);
	});

	test('an explicit extension host Copilot CLI request falls back to the default type', () => {
		const configurationService = new TestConfigurationService();
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot);
		const storageService = disposables.add(new TestStorageService());

		assert.deepStrictEqual(
			resolveSessionTypeWithReason(configurationService, chatSessionsService, storageService, localWorkspace, true, { explicitOverride: SessionType.CopilotCLI }),
			resolveSessionTypeWithReason(configurationService, chatSessionsService, storageService, localWorkspace, true),
		);
	});

	for (const type of ['history-only', 'remote-history-only-copilot']) {
		test(`hidden session type ${type} remains registered but is excluded from new-chat choices and defaults`, () => {
			const configurationService = new TestConfigurationService({
				[ChatConfiguration.EditorLocalAgentEnabled]: false,
			});
			const chatSessionsService = new MockChatSessionsService();
			chatSessionsService.setContributions([
				{ type, name: type, displayName: type, description: '', hideFromSessionTypePicker: true },
				{ type: SessionType.CopilotCloud, name: 'Cloud', displayName: 'Cloud', description: '' },
			]);
			const storageService = disposables.add(new TestStorageService());
			storeUserSelectedSessionType(storageService, type);

			assert.deepStrictEqual({
				registered: !!chatSessionsService.getChatSessionContribution(type),
				visible: isVisibleEditorChatSessionType(type, configurationService, chatSessionsService, localWorkspace),
				usable: isNewChatSessionTypeUsable(type, configurationService, chatSessionsService, localWorkspace),
				cloudVisible: isVisibleEditorChatSessionType(SessionType.CopilotCloud, configurationService, chatSessionsService, localWorkspace),
				computed: getComputedDefaultSessionType(configurationService, chatSessionsService, localWorkspace, true),
				remembered: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true),
				current: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: type }),
			}, {
				registered: true,
				visible: false,
				usable: false,
				cloudVisible: true,
				computed: SessionType.CopilotCloud,
				remembered: SessionType.CopilotCloud,
				current: SessionType.CopilotCloud,
			});
		});
	}

	test('a registered sandbox Cloud type replaces the extension cloud agent in new-chat choices and defaults', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.EditorLocalAgentEnabled]: false,
		});
		const chatSessionsService = new MockChatSessionsService();
		chatSessionsService.setContributions([
			{ type: SessionType.CopilotCloud, name: 'Cloud', displayName: 'Cloud', description: '' },
			{ type: SessionType.CloudSandbox, name: 'Cloud', displayName: 'Cloud', description: '' },
		]);
		const storageService = disposables.add(new TestStorageService());
		storeUserSelectedSessionType(storageService, SessionType.CopilotCloud);

		assert.deepStrictEqual({
			cloudAgentRegistered: !!chatSessionsService.getChatSessionContribution(SessionType.CopilotCloud),
			cloudAgentVisible: isVisibleEditorChatSessionType(SessionType.CopilotCloud, configurationService, chatSessionsService, localWorkspace),
			cloudAgentUsable: isNewChatSessionTypeUsable(SessionType.CopilotCloud, configurationService, chatSessionsService, localWorkspace),
			sandboxVisible: isVisibleEditorChatSessionType(SessionType.CloudSandbox, configurationService, chatSessionsService, localWorkspace),
			remembered: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true),
		}, {
			cloudAgentRegistered: true,
			cloudAgentVisible: false,
			cloudAgentUsable: false,
			sandboxVisible: true,
			remembered: SessionType.CloudSandbox,
		});
	});

	test('hidden session types do not prevent the last-resort local fallback', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.EditorLocalAgentEnabled]: false,
		});
		const chatSessionsService = new MockChatSessionsService();
		chatSessionsService.setContributions([
			{ type: 'history-only', name: 'History', displayName: 'History', description: '', hideFromSessionTypePicker: true },
		]);

		assert.deepStrictEqual({
			computed: getComputedDefaultSessionType(configurationService, chatSessionsService, localWorkspace, true),
			localVisible: isVisibleEditorChatSessionType(localChatSessionType, configurationService, chatSessionsService, localWorkspace),
		}, {
			computed: localChatSessionType,
			localVisible: true,
		});
	});

	test('editor default keeps local as last resort when local is disabled without any provider', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.EditorLocalAgentEnabled]: false,
		});
		const chatSessionsService = createChatSessionsService();
		const storageService = disposables.add(new TestStorageService());

		assert.deepStrictEqual({
			computed: getComputedDefaultSessionType(configurationService, chatSessionsService, localWorkspace, false),
			rememberedAware: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, false),
			localVisible: isVisibleEditorChatSessionType(localChatSessionType, configurationService, chatSessionsService, localWorkspace),
		}, {
			computed: localChatSessionType,
			rememberedAware: localChatSessionType,
			localVisible: true,
		});
	});

	test('remembered non-local selection wins over the agent host default', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.DefaultToCopilotHarness]: true,
		});
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot, SessionType.AgentHostClaude);
		const storageService = disposables.add(new TestStorageService());

		recordUserSelectedSessionType(storageService, configurationService, chatSessionsService, localWorkspace, SessionType.AgentHostClaude, true);

		assert.deepStrictEqual({
			computed: getComputedDefaultSessionType(configurationService, chatSessionsService, localWorkspace, true),
			remembered: getRememberedSessionType(storageService),
			rememberedAware: resolveSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: localChatSessionType }),
		}, {
			computed: SessionType.AgentHostCopilot,
			remembered: SessionType.AgentHostClaude,
			rememberedAware: { sessionType: SessionType.AgentHostClaude },
		});
	});

	test('explicit override wins over remembered selection', () => {
		const configurationService = new TestConfigurationService();
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot, SessionType.AgentHostClaude);
		const storageService = disposables.add(new TestStorageService());

		recordUserSelectedSessionType(storageService, configurationService, chatSessionsService, localWorkspace, SessionType.AgentHostClaude, false);

		assert.deepStrictEqual({
			remembered: getRememberedSessionType(storageService),
			rememberedAware: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, false, { explicitOverride: SessionType.AgentHostCopilot }),
		}, {
			remembered: SessionType.AgentHostClaude,
			rememberedAware: SessionType.AgentHostCopilot,
		});
	});

	test('current session type is fallback after remembered selection', () => {
		const configurationService = new TestConfigurationService();
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot, SessionType.AgentHostClaude);
		const storageService = disposables.add(new TestStorageService());

		assert.deepStrictEqual({
			withoutRemembered: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: SessionType.AgentHostCopilot }),
		}, {
			withoutRemembered: SessionType.AgentHostCopilot,
		});

		recordUserSelectedSessionType(storageService, configurationService, chatSessionsService, localWorkspace, SessionType.AgentHostClaude, false);

		assert.deepStrictEqual({
			withRemembered: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: SessionType.AgentHostCopilot }),
		}, {
			withRemembered: SessionType.AgentHostClaude,
		});
	});

	test('preferCopilotHarness replaces local on every new chat', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.EditorPreferCopilotHarness]: true,
		});
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot, SessionType.AgentHostClaude);
		const storageService = disposables.add(new TestStorageService());

		assert.deepStrictEqual({
			pickerFallback: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true),
			directCurrent: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: localChatSessionType }),
			firstResolve: resolveSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: localChatSessionType }),
			secondResolve: resolveSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: localChatSessionType }),
		}, {
			pickerFallback: SessionType.AgentHostCopilot,
			directCurrent: SessionType.AgentHostCopilot,
			firstResolve: { sessionType: SessionType.AgentHostCopilot },
			secondResolve: { sessionType: SessionType.AgentHostCopilot },
		});
	});

	test('default Copilot preference preserves explicit Local for one conversation and the user opt-out', async () => {
		const settings = Registry.as<IConfigurationRegistry>(Extensions.Configuration).getConfigurationProperties();
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.DefaultToCopilotHarness]: settings[ChatConfiguration.DefaultToCopilotHarness].default,
			[ChatConfiguration.EditorPreferCopilotHarness]: settings[ChatConfiguration.EditorPreferCopilotHarness].default,
		});
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot);
		const storageService = disposables.add(new TestStorageService());
		storeUserSelectedSessionType(storageService, localChatSessionType);
		const resolve = (options?: IDefaultNewChatSessionTypeOptions) => resolveSessionTypeWithReason(configurationService, chatSessionsService, storageService, localWorkspace, true, options);
		const explicit = resolve({ explicitOverride: localChatSessionType });
		const next = resolve({ currentSessionType: localChatSessionType });
		await configurationService.setUserConfiguration(ChatConfiguration.EditorPreferCopilotHarness, false);
		assert.deepStrictEqual({ explicit, next, optOut: resolve(), stored: getRememberedSessionType(storageService) }, {
			explicit: { sessionType: localChatSessionType, selectionReason: 'explicitOverride' },
			next: { sessionType: SessionType.AgentHostCopilot, selectionReason: 'copilotPreference' },
			optOut: { sessionType: localChatSessionType, selectionReason: 'rememberedSelection' },
			stored: localChatSessionType,
		});
	});

	test('Copilot preference is skipped when the agent host is disabled', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.EditorPreferCopilotHarness]: true,
		});
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot);
		const storageService = disposables.add(new TestStorageService());

		// With the agent host disabled (e.g. on web), the Copilot harness is unavailable.
		const resolved = resolveSessionType(configurationService, chatSessionsService, storageService, localWorkspace, false, { currentSessionType: localChatSessionType });

		assert.deepStrictEqual({
			resolved,
		}, {
			resolved: { sessionType: localChatSessionType },
		});
	});

	test('preferCopilotHarness preserves Claude and Codex selections', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.EditorPreferCopilotHarness]: true,
		});
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot, SessionType.AgentHostClaude, SessionType.AgentHostCodex);
		const storageService = disposables.add(new TestStorageService());

		const currentClaude = resolveSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: SessionType.AgentHostClaude });
		const currentCodex = resolveSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: SessionType.AgentHostCodex });
		recordUserSelectedSessionType(storageService, configurationService, chatSessionsService, localWorkspace, SessionType.AgentHostClaude, true);
		const rememberedClaude = resolveSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: localChatSessionType });
		recordUserSelectedSessionType(storageService, configurationService, chatSessionsService, localWorkspace, SessionType.AgentHostCodex, true);

		assert.deepStrictEqual({
			currentClaude,
			currentCodex,
			rememberedClaude,
			rememberedCodex: resolveSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: localChatSessionType }),
		}, {
			currentClaude: { sessionType: SessionType.AgentHostClaude },
			currentCodex: { sessionType: SessionType.AgentHostCodex },
			rememberedClaude: { sessionType: SessionType.AgentHostClaude },
			rememberedCodex: { sessionType: SessionType.AgentHostCodex },
		});
	});

	test('selecting computed default clears remembered selection', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.DefaultToCopilotHarness]: true,
		});
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot, SessionType.AgentHostClaude);
		const storageService = disposables.add(new TestStorageService());

		recordUserSelectedSessionType(storageService, configurationService, chatSessionsService, localWorkspace, SessionType.AgentHostClaude, true);
		recordUserSelectedSessionType(storageService, configurationService, chatSessionsService, localWorkspace, SessionType.AgentHostCopilot, true);

		assert.deepStrictEqual({
			computed: getComputedDefaultSessionType(configurationService, chatSessionsService, localWorkspace, true),
			remembered: getRememberedSessionType(storageService),
			rememberedAware: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true),
		}, {
			computed: SessionType.AgentHostCopilot,
			remembered: undefined,
			rememberedAware: SessionType.AgentHostCopilot,
		});
	});

	test('while a feature hides new local chats, selecting another type and then the default remembers what it remembers with local chats off in the setting, so that new chats are local again once it no longer hides them', () => {
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot, SessionType.AgentHostClaude);
		const flow = (hide: boolean) => {
			const configurationService = new TestConfigurationService({
				[ChatConfiguration.DefaultToCopilotHarness]: false,
				[ChatConfiguration.EditorLocalAgentEnabled]: hide,
			});
			const storageService = disposables.add(new TestStorageService());
			const availability = disposables.add(new LocalChatAvailabilityService());
			const hidden = hide ? availability.hide() : undefined;
			const localChatHidden = availability.hidden.get();
			const shownDefault = getComputedDefaultSessionType(configurationService, chatSessionsService, localWorkspace, true, false, false, localChatHidden);
			recordUserSelectedSessionType(storageService, configurationService, chatSessionsService, localWorkspace, SessionType.AgentHostClaude, true, localChatHidden);
			recordUserSelectedSessionType(storageService, configurationService, chatSessionsService, localWorkspace, shownDefault, true, localChatHidden);
			// Local chats on again: no longer hidden, or the setting turned back on
			hidden?.dispose();
			configurationService.setUserConfiguration(ChatConfiguration.EditorLocalAgentEnabled, true);
			return {
				shownDefault,
				remembered: getRememberedSessionType(storageService),
				nextChat: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { localChatHidden: availability.hidden.get() }),
			};
		};

		assert.deepStrictEqual({ hidden: flow(true), settingOff: flow(false) }, {
			hidden: { shownDefault: SessionType.AgentHostCopilot, remembered: undefined, nextChat: localChatSessionType },
			settingOff: { shownDefault: SessionType.AgentHostCopilot, remembered: undefined, nextChat: localChatSessionType },
		});
	});

	test('selecting local while the agent host default is Copilot remembers local as an opt-out', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.DefaultToCopilotHarness]: true,
			[ChatConfiguration.EditorPreferCopilotHarness]: false,
		});
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot);
		const storageService = disposables.add(new TestStorageService());

		// With the agent host enabled the computed default is Copilot, so picking
		// local differs from the default and must be persisted as an explicit opt-out.
		recordUserSelectedSessionType(storageService, configurationService, chatSessionsService, localWorkspace, localChatSessionType, true);

		assert.deepStrictEqual({
			remembered: getRememberedSessionType(storageService),
			rememberedAware: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true),
		}, {
			remembered: localChatSessionType,
			rememberedAware: localChatSessionType,
		});
	});

	test('Copilot preference overrides a remembered local selection every time', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.DefaultToCopilotHarness]: true,
			[ChatConfiguration.EditorPreferCopilotHarness]: true,
		});
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot);
		const storageService = disposables.add(new TestStorageService());

		// Remember local (only reachable because the computed default is Copilot).
		recordUserSelectedSessionType(storageService, configurationService, chatSessionsService, localWorkspace, localChatSessionType, true);

		assert.deepStrictEqual({
			firstResolve: resolveSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: localChatSessionType }),
			secondResolve: resolveSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: localChatSessionType }),
			pickerFallback: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true),
		}, {
			firstResolve: { sessionType: SessionType.AgentHostCopilot },
			secondResolve: { sessionType: SessionType.AgentHostCopilot },
			pickerFallback: SessionType.AgentHostCopilot,
		});
	});

	test('Copilot preference preserves the current non-local harness over remembered local', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.DefaultToCopilotHarness]: true,
			[ChatConfiguration.EditorPreferCopilotHarness]: true,
		});
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot, SessionType.AgentHostClaude);
		const storageService = disposables.add(new TestStorageService());

		recordUserSelectedSessionType(storageService, configurationService, chatSessionsService, localWorkspace, localChatSessionType, true);

		assert.deepStrictEqual({
			direct: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: SessionType.AgentHostClaude }),
			resolved: resolveSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: SessionType.AgentHostClaude }),
		}, {
			direct: SessionType.AgentHostClaude,
			resolved: { sessionType: SessionType.AgentHostClaude },
		});
	});

	test('disabling the Copilot preference preserves current Local even when the computed default is Copilot', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.DefaultToCopilotHarness]: true,
			[ChatConfiguration.EditorPreferCopilotHarness]: false,
		});
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot);
		const storageService = disposables.add(new TestStorageService());

		assert.deepStrictEqual({
			resolved: resolveSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: localChatSessionType }),
		}, {
			resolved: { sessionType: localChatSessionType },
		});
	});

	test('explicit New Local Chat wins over a non-local current session even when the agent host default is Copilot', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.DefaultToCopilotHarness]: true,
		});
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot);
		const storageService = disposables.add(new TestStorageService());

		// "New Local Chat" from a Copilot session must resolve to local: the explicit
		// override outranks both the current session type and the computed default,
		// so the clear path opens a local session instead of dropping the request.
		assert.deepStrictEqual({
			resolved: resolveSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { explicitOverride: localChatSessionType, currentSessionType: SessionType.AgentHostCopilot }),
		}, {
			resolved: { sessionType: localChatSessionType },
		});
	});

	test('virtual workspace follows the Copilot harness default and rejects other local harnesses', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.DefaultToCopilotHarness]: true,
			[ChatConfiguration.EditorLocalAgentEnabled]: false,
			[ChatConfiguration.EditorPreferCopilotHarness]: true,
		});
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot);
		const rememberedStorageService = disposables.add(new TestStorageService());
		const currentStorageService = disposables.add(new TestStorageService());
		const workspace = createWorkspace(URI.parse('vscode-vfs://github/microsoft/vscode'));
		recordUserSelectedSessionType(rememberedStorageService, configurationService, chatSessionsService, workspace, SessionType.AgentHostClaude, true);

		assert.deepStrictEqual({
			computed: getComputedDefaultSessionType(configurationService, chatSessionsService, workspace, true),
			remembered: getRememberedSessionType(rememberedStorageService),
			rememberedAware: getDefaultNewChatSessionType(configurationService, chatSessionsService, rememberedStorageService, workspace, true),
			currentAware: getDefaultNewChatSessionType(configurationService, chatSessionsService, currentStorageService, workspace, true, { currentSessionType: SessionType.AgentHostCopilot }),
			resolvedRemembered: resolveSessionType(configurationService, chatSessionsService, rememberedStorageService, workspace, true, { currentSessionType: SessionType.AgentHostCopilot }),
			resolvedCurrent: resolveSessionType(configurationService, chatSessionsService, currentStorageService, workspace, true, { currentSessionType: SessionType.AgentHostCopilot }),
			resolvedPreferMigration: resolveSessionType(configurationService, chatSessionsService, currentStorageService, workspace, true, { currentSessionType: localChatSessionType }),
			explicitOverride: resolveSessionType(configurationService, chatSessionsService, currentStorageService, workspace, true, { explicitOverride: SessionType.AgentHostClaude }),
			localVisible: isVisibleEditorChatSessionType(localChatSessionType, configurationService, chatSessionsService, workspace),
			localRememberedUsable: isNewChatSessionTypeUsable(localChatSessionType, configurationService, chatSessionsService, workspace),
			claudeUsable: isNewChatSessionTypeUsable(SessionType.AgentHostClaude, configurationService, chatSessionsService, workspace),
		}, {
			computed: SessionType.AgentHostCopilot,
			remembered: SessionType.AgentHostClaude,
			rememberedAware: SessionType.AgentHostCopilot,
			currentAware: SessionType.AgentHostCopilot,
			resolvedRemembered: { sessionType: SessionType.AgentHostCopilot },
			resolvedCurrent: { sessionType: SessionType.AgentHostCopilot },
			resolvedPreferMigration: { sessionType: SessionType.AgentHostCopilot },
			explicitOverride: { sessionType: SessionType.AgentHostClaude },
			localVisible: true,
			localRememberedUsable: true,
			claudeUsable: false,
		});
	});

	test('a mixed workspace does not restore an unsupported local harness', () => {
		const configuration = new TestConfigurationService({ [ChatConfiguration.DefaultToCopilotHarness]: true });
		const sessions = createChatSessionsService(SessionType.AgentHostCopilot);
		const storage = disposables.add(new TestStorageService());
		const workspace = createWorkspace(URI.file('/workspace'), URI.parse('custom-vfs://provider/workspace'));
		storeUserSelectedSessionType(storage, SessionType.AgentHostClaude);

		assert.deepStrictEqual({
			usable: [SessionType.AgentHostCopilot, SessionType.AgentHostClaude, SessionType.AgentHostCodex]
				.map(type => isNewChatSessionTypeUsable(type, configuration, sessions, workspace)),
			resolved: resolveSessionType(configuration, sessions, storage, workspace, true, { currentSessionType: SessionType.AgentHostCodex }),
		}, {
			usable: [true, false, false],
			resolved: { sessionType: SessionType.AgentHostCopilot },
		});
	});

	test('a mixed remote workspace restores available remembered and current harnesses', () => {
		const configuration = new TestConfigurationService({ [ChatConfiguration.DefaultToCopilotHarness]: true });
		const sessions = createChatSessionsService(SessionType.AgentHostCopilot, SessionType.AgentHostClaude, SessionType.AgentHostCodex);
		const workspace = createWorkspace(URI.parse('vscode-remote://ssh-remote+test/workspace'), URI.parse('custom-vfs://provider/workspace'));
		const rememberedStorage = disposables.add(new TestStorageService());
		const emptyStorage = disposables.add(new TestStorageService());
		storeUserSelectedSessionType(rememberedStorage, SessionType.AgentHostClaude);

		assert.deepStrictEqual({
			remembered: resolveSessionTypeWithReason(configuration, sessions, rememberedStorage, workspace, true),
			current: resolveSessionTypeWithReason(configuration, sessions, emptyStorage, workspace, true, { currentSessionType: SessionType.AgentHostCodex }),
		}, {
			remembered: { sessionType: SessionType.AgentHostClaude, selectionReason: 'rememberedSelection' },
			current: { sessionType: SessionType.AgentHostCodex, selectionReason: 'currentSession' },
		});
	});

	test('remembered agent host is usable before contribution registers', () => {
		const configurationService = new TestConfigurationService();
		const chatSessionsService = createChatSessionsService();
		const storageService = disposables.add(new TestStorageService());

		assert.deepStrictEqual({
			agentHost: isNewChatSessionTypeUsable(SessionType.AgentHostClaude, configurationService, chatSessionsService, localWorkspace),
			agentHostCurrent: resolveSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: SessionType.AgentHostClaude }),
			extensionContributed: isNewChatSessionTypeUsable('my-extension-agent', configurationService, chatSessionsService, localWorkspace),
		}, {
			agentHost: true,
			agentHostCurrent: { sessionType: SessionType.AgentHostClaude },
			extensionContributed: false,
		});
	});

	test('remote agent host is only usable when its contribution is registered in this window', () => {
		const configurationService = new TestConfigurationService();
		const remoteType = 'remote-example-host-copilotcli';
		const storageService = disposables.add(new TestStorageService());
		storeUserSelectedSessionType(storageService, remoteType);

		assert.deepStrictEqual({
			unavailable: isNewChatSessionTypeUsable(remoteType, configurationService, createChatSessionsService(), localWorkspace),
			unavailableRemembered: getDefaultNewChatSessionType(configurationService, createChatSessionsService(), storageService, localWorkspace, true),
			available: isNewChatSessionTypeUsable(remoteType, configurationService, createChatSessionsService(remoteType), localWorkspace),
			availableRemembered: getDefaultNewChatSessionType(configurationService, createChatSessionsService(remoteType), storageService, localWorkspace, true),
		}, {
			unavailable: false,
			unavailableRemembered: getComputedDefaultSessionType(configurationService, createChatSessionsService(), localWorkspace, true),
			available: true,
			availableRemembered: remoteType,
		});
	});

	test('disabled Agent Host is not inherited from remembered or current session types', () => {
		const configurationService = new TestConfigurationService();
		const chatSessionsService = createChatSessionsService();
		const storageService = disposables.add(new TestStorageService());
		recordUserSelectedSessionType(storageService, configurationService, chatSessionsService, localWorkspace, SessionType.AgentHostClaude, true);

		assert.deepStrictEqual({
			usable: isNewChatSessionTypeUsable(SessionType.AgentHostClaude, configurationService, chatSessionsService, localWorkspace, false),
			remembered: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, false),
			current: resolveSessionType(configurationService, chatSessionsService, storageService, localWorkspace, false, { currentSessionType: SessionType.AgentHostClaude }),
		}, {
			usable: false,
			remembered: localChatSessionType,
			current: { sessionType: localChatSessionType },
		});
	});

	suite('harnesses disabled by policy', () => {
		teardown(() => sinon.restore());

		function createConfiguration(disabledSettings: readonly string[], settings: Record<string, unknown> = {}) {
			const configuration = new TestConfigurationService(settings);
			disposables.add(configuration.onDidChangeConfigurationEmitter);
			const inspection = sinon.stub(configuration, 'inspect').callThrough();
			for (const setting of disabledSettings) {
				inspection.withArgs(setting).returns({ value: false, policyValue: false });
			}
			return configuration;
		}

		test('New Chat falls back from remembered, current and explicit Claude or Codex choices without forgetting them', () => {
			const configuration = createConfiguration([AgentHostClaudeAgentEnabledSettingId, AgentHostCodexAgentEnabledSettingId]);
			const sessions = createChatSessionsService(SessionType.AgentHostCopilot);
			const types = [SessionType.AgentHostClaude, SessionType.AgentHostCodex];
			const results = types.map(type => {
				const storage = disposables.add(new TestStorageService());
				storeUserSelectedSessionType(storage, type);
				return {
					usable: isNewChatSessionTypeUsable(type, configuration, sessions, localWorkspace),
					remembered: resolveSessionTypeWithReason(configuration, sessions, storage, localWorkspace, true),
					current: resolveSessionTypeWithReason(configuration, sessions, storage, localWorkspace, true, { currentSessionType: type }),
					explicit: resolveSessionTypeWithReason(configuration, sessions, storage, localWorkspace, true, { explicitOverride: type }),
					stored: getRememberedSessionType(storage),
				};
			});

			const computed = { sessionType: localChatSessionType, selectionReason: 'computedDefault' };
			assert.deepStrictEqual(results, types.map(type => ({ usable: false, remembered: computed, current: computed, explicit: computed, stored: type })));
		});

		test('New Chat falls back to the Copilot harness when it is the default or required', () => {
			const configuration = createConfiguration([AgentHostClaudeAgentEnabledSettingId], { [ChatConfiguration.DefaultToCopilotHarness]: true });
			const sessions = createChatSessionsService(SessionType.AgentHostCopilot);
			const storage = disposables.add(new TestStorageService());
			storeUserSelectedSessionType(storage, SessionType.AgentHostClaude);

			assert.deepStrictEqual({
				remembered: getDefaultNewChatSessionTypeAndReasonFromServices(configuration, sessions, storage, localWorkspace, true),
				explicitWhileRequired: getDefaultNewChatSessionTypeAndReasonFromServices(configuration, sessions, storage, localWorkspace, true, { explicitOverride: SessionType.AgentHostClaude }, false, true),
			}, {
				remembered: { sessionType: SessionType.AgentHostCopilot, selectionReason: 'computedDefault' },
				explicitWhileRequired: { sessionType: SessionType.AgentHostCopilot, selectionReason: 'copilotPreference' },
			});
		});

		test('New Chat does not fall back to Local when only the Copilot harness is allowed', () => {
			const sessions = createChatSessionsService(SessionType.AgentHostCopilot);
			const cases = [
				{ localDisabledBy: 'managed policy requires the Agent Host', settings: {}, managedSandboxEnforced: false, managedPolicyRequiresAgentHost: true },
				{ localDisabledBy: 'managed sandbox', settings: {}, managedSandboxEnforced: true, managedPolicyRequiresAgentHost: false },
				{ localDisabledBy: 'prefer Copilot harness', settings: { [ChatConfiguration.EditorPreferCopilotHarness]: true }, managedSandboxEnforced: false, managedPolicyRequiresAgentHost: false },
				{ localDisabledBy: 'Local harness hidden', settings: { [ChatConfiguration.EditorLocalAgentEnabled]: false }, managedSandboxEnforced: false, managedPolicyRequiresAgentHost: false },
			];
			const types = [SessionType.AgentHostClaude, SessionType.AgentHostCodex];
			const results = cases.flatMap(({ localDisabledBy, settings, managedSandboxEnforced, managedPolicyRequiresAgentHost }) => types.map(type => {
				const configuration = createConfiguration([AgentHostClaudeAgentEnabledSettingId, AgentHostCodexAgentEnabledSettingId], settings);
				const storage = disposables.add(new TestStorageService());
				storeUserSelectedSessionType(storage, type);
				const resolve = (options?: IDefaultNewChatSessionTypeOptions) => getDefaultNewChatSessionType(configuration, sessions, storage, localWorkspace, true, options, managedSandboxEnforced, managedPolicyRequiresAgentHost);
				return { localDisabledBy, type, remembered: resolve(), current: resolve({ currentSessionType: type }), explicit: resolve({ explicitOverride: type }) };
			}));

			assert.deepStrictEqual(results, cases.flatMap(({ localDisabledBy }) => types.map(type => ({
				localDisabledBy, type, remembered: SessionType.AgentHostCopilot, current: SessionType.AgentHostCopilot, explicit: SessionType.AgentHostCopilot,
			}))));
		});

		test('only the local provider that policy disables is excluded', () => {
			const configuration = createConfiguration([AgentHostCodexAgentEnabledSettingId]);
			const sessions = createChatSessionsService(SessionType.AgentHostCopilot, SessionType.AgentHostClaude);
			const storage = disposables.add(new TestStorageService());
			storeUserSelectedSessionType(storage, SessionType.AgentHostClaude);

			assert.deepStrictEqual({
				disabled: [SessionType.AgentHostClaude, SessionType.AgentHostCodex, SessionType.AgentHostCopilot, localChatSessionType, 'remote-example-codex']
					.map(type => isLocalAgentHostSessionTypeDisabledByPolicy(type, configuration)),
				remembered: resolveSessionTypeWithReason(configuration, sessions, storage, localWorkspace, true),
			}, {
				disabled: [false, true, false, false, false],
				remembered: { sessionType: SessionType.AgentHostClaude, selectionReason: 'rememberedSelection' },
			});
		});
	});

	test('local agent setting is ignored only in fully virtual workspaces', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.EditorLocalAgentEnabled]: false,
		});
		const remoteWorkspace = createWorkspace(URI.parse('vscode-remote://ssh-remote+test/workspace'));
		const remoteRepositoriesWorkspace = createWorkspace(URI.parse('vscode-vfs://github/microsoft/vscode'));
		const customVirtualWorkspace = createWorkspace(URI.parse('custom-vfs://provider/workspace'));
		const mixedWorkspace = createWorkspace(URI.file('/workspace'), URI.parse('custom-vfs://provider/workspace'));

		assert.deepStrictEqual({
			local: isEditorLocalAgentEnabled(configurationService, localWorkspace),
			remote: isEditorLocalAgentEnabled(configurationService, remoteWorkspace),
			remoteRepositories: isEditorLocalAgentEnabled(configurationService, remoteRepositoriesWorkspace),
			customVirtual: isEditorLocalAgentEnabled(configurationService, customVirtualWorkspace),
			mixed: isEditorLocalAgentEnabled(configurationService, mixedWorkspace),
		}, {
			local: false,
			remote: false,
			remoteRepositories: true,
			customVirtual: true,
			mixed: false,
		});
	});

	test('while a feature hides new local chats, they are off as the setting turns them off, the setting stays as it is, and releasing every hide restores them', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.DefaultToCopilotHarness]: false,
		});
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot, SessionType.AgentHostClaude);
		const storageService = disposables.add(new TestStorageService());
		const availability = disposables.add(new LocalChatAvailabilityService());
		const resolve = (localChatHidden = availability.hidden.get()) => ({
			localEnabled: isEditorLocalAgentEnabled(configurationService, localWorkspace, false, localChatHidden),
			localVisible: isVisibleEditorChatSessionType(localChatSessionType, configurationService, chatSessionsService, localWorkspace, false, true, false, localChatHidden),
			localUsable: isNewChatSessionTypeUsable(localChatSessionType, configurationService, chatSessionsService, localWorkspace, true, false, false, localChatHidden),
			newChatIsLocal: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: localChatSessionType, localChatHidden }) === localChatSessionType,
		});

		const offered = resolve();
		const first = availability.hide();
		const second = availability.hide();
		const hidden = resolve();
		first.dispose();
		const oneReleased = resolve();
		const setting = configurationService.getValue(ChatConfiguration.EditorLocalAgentEnabled);
		second.dispose();
		const released = resolve();

		const on = { localEnabled: true, localVisible: true, localUsable: true, newChatIsLocal: true };
		const off = { localEnabled: false, localVisible: false, localUsable: false, newChatIsLocal: false };
		assert.deepStrictEqual({ offered, hidden, oneReleased, setting, released }, { offered: on, hidden: off, oneReleased: off, setting: undefined, released: on });
	});

	test('managed sandbox floor hides the local harness and defaults to the Copilot SDK', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.DefaultToCopilotHarness]: false,
		});
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot, SessionType.AgentHostClaude);
		const storageService = disposables.add(new TestStorageService());

		assert.deepStrictEqual({
			localEnabled: isEditorLocalAgentEnabled(configurationService, localWorkspace, true),
			localVisible: isVisibleEditorChatSessionType(localChatSessionType, configurationService, chatSessionsService, localWorkspace, true),
			localUsable: isNewChatSessionTypeUsable(localChatSessionType, configurationService, chatSessionsService, localWorkspace, true, true),
			computed: getComputedDefaultSessionType(configurationService, chatSessionsService, localWorkspace, true, true),
			rememberedAware: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, undefined, true),
			fromLocal: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: localChatSessionType }, true),
		}, {
			localEnabled: false,
			localVisible: false,
			localUsable: false,
			computed: SessionType.AgentHostCopilot,
			rememberedAware: SessionType.AgentHostCopilot,
			fromLocal: SessionType.AgentHostCopilot,
		});
	});

	test('managed sandbox floor reaches the New Chat entry points and overrides remembered local', () => {
		const configurationService = new TestConfigurationService();
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot);
		const storageService = disposables.add(new TestStorageService());

		// A local harness remembered from before the floor was mandated must not keep winning:
		// otherwise the picker hides local while New Chat keeps opening local sessions.
		storeUserSelectedSessionType(storageService, localChatSessionType);

		assert.deepStrictEqual({
			remembered: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, undefined, true),
		}, {
			remembered: SessionType.AgentHostCopilot,
		});
	});

	test('managed sandbox floor does not override remembered Claude and Codex selections', () => {
		const configurationService = new TestConfigurationService();
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot, SessionType.AgentHostClaude, SessionType.AgentHostCodex);
		const storageService = disposables.add(new TestStorageService());

		const currentCodex = getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: SessionType.AgentHostCodex }, true);
		recordUserSelectedSessionType(storageService, configurationService, chatSessionsService, localWorkspace, SessionType.AgentHostClaude, true);

		assert.deepStrictEqual({
			currentCodex,
			rememberedClaude: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: localChatSessionType }, true),
		}, {
			currentCodex: SessionType.AgentHostCodex,
			rememberedClaude: SessionType.AgentHostClaude,
		});
	});

	test('no managed sandbox floor leaves the harness settings in charge', () => {
		const configurationService = new TestConfigurationService();
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot);
		const storageService = disposables.add(new TestStorageService());

		assert.deepStrictEqual({
			localEnabled: isEditorLocalAgentEnabled(configurationService, localWorkspace, false),
			computed: getComputedDefaultSessionType(configurationService, chatSessionsService, localWorkspace, true, false),
			resolved: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: localChatSessionType }, false),
		}, {
			localEnabled: true,
			computed: localChatSessionType,
			resolved: localChatSessionType,
		});
	});

	test('managed sandbox floor keeps local when Agent Host is disabled', () => {
		const configurationService = new TestConfigurationService();
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostClaude);
		const storageService = disposables.add(new TestStorageService());

		assert.deepStrictEqual({
			visible: isVisibleEditorChatSessionType(localChatSessionType, configurationService, chatSessionsService, localWorkspace, true, false),
			usable: isNewChatSessionTypeUsable(localChatSessionType, configurationService, chatSessionsService, localWorkspace, false, true),
			computed: getComputedDefaultSessionType(configurationService, chatSessionsService, localWorkspace, false, true),
			resolved: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, localWorkspace, false, { currentSessionType: localChatSessionType }, true),
		}, {
			visible: true,
			usable: true,
			computed: localChatSessionType,
			resolved: localChatSessionType,
		});
	});

	test('virtual workspace keeps local available when the sandbox floor is managed', () => {
		const configurationService = new TestConfigurationService();
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot);
		const workspace = createWorkspace(URI.parse('vscode-vfs://github/microsoft/vscode'));

		assert.deepStrictEqual({
			localEnabled: isEditorLocalAgentEnabled(configurationService, workspace, true),
			computed: getComputedDefaultSessionType(configurationService, chatSessionsService, workspace, true, true),
		}, {
			localEnabled: true,
			computed: SessionType.AgentHostCopilot,
		});
	});

	test('new chat default resolver reports every selection reason', () => {
		const configurationService = new TestConfigurationService();
		const preferenceConfigurationService = new TestConfigurationService({
			[ChatConfiguration.EditorPreferCopilotHarness]: true,
		});
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot, SessionType.AgentHostClaude);
		const storageService = disposables.add(new TestStorageService());
		const rememberedStorageService = disposables.add(new TestStorageService());
		storeUserSelectedSessionType(rememberedStorageService, SessionType.AgentHostClaude);

		assert.deepStrictEqual({
			explicit: resolveSessionTypeWithReason(configurationService, chatSessionsService, storageService, localWorkspace, true, { explicitOverride: SessionType.AgentHostClaude }),
			remembered: resolveSessionTypeWithReason(configurationService, chatSessionsService, rememberedStorageService, localWorkspace, true),
			current: resolveSessionTypeWithReason(configurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: SessionType.AgentHostClaude }),
			copilotPreference: resolveSessionTypeWithReason(preferenceConfigurationService, chatSessionsService, storageService, localWorkspace, true, { currentSessionType: localChatSessionType }),
			computed: resolveSessionTypeWithReason(configurationService, chatSessionsService, storageService, localWorkspace, true),
		}, {
			explicit: { sessionType: SessionType.AgentHostClaude, selectionReason: 'explicitOverride' },
			remembered: { sessionType: SessionType.AgentHostClaude, selectionReason: 'rememberedSelection' },
			current: { sessionType: SessionType.AgentHostClaude, selectionReason: 'currentSession' },
			copilotPreference: { sessionType: SessionType.AgentHostCopilot, selectionReason: 'copilotPreference' },
			computed: { sessionType: localChatSessionType, selectionReason: 'computedDefault' },
		});
	});

	test('virtual workspace keeps local available when setting is disabled', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.EditorLocalAgentEnabled]: false,
		});
		const chatSessionsService = createChatSessionsService(SessionType.AgentHostCopilot);
		const storageService = disposables.add(new TestStorageService());
		const workspace = createWorkspace(URI.parse('vscode-vfs://github/microsoft/vscode'));

		assert.deepStrictEqual({
			computed: getComputedDefaultSessionType(configurationService, chatSessionsService, workspace, false),
			rememberedAware: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, workspace, false),
			localVisible: isVisibleEditorChatSessionType(localChatSessionType, configurationService, chatSessionsService, workspace),
			localRememberedUsable: isNewChatSessionTypeUsable(localChatSessionType, configurationService, chatSessionsService, workspace),
		}, {
			computed: localChatSessionType,
			rememberedAware: localChatSessionType,
			localVisible: true,
			localRememberedUsable: true,
		});
	});
});

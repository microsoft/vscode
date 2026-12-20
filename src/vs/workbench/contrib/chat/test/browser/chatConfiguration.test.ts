/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/virtualScheduling/index.js';
import { AgentHostConfigurationSyncScope, ConfigurationScope, Extensions as ConfigurationExtensions, getConfigurationExperimentName, IConfigurationPropertySchema, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { ConfigurationMigration, ConfigurationMigrationWorkbenchContribution, Extensions as WorkbenchConfigurationExtensions, IConfigurationMigrationRegistry } from '../../../../common/configuration.js';
import { ChatAgentLocation, ChatConfiguration, ChatViewSessionsOpenChatIn } from '../../common/constants.js';
import { CustomizationMarketplaceConfiguration } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { ConfigurationTarget, IConfigurationService, IConfigurationValue } from '../../../../../platform/configuration/common/configuration.js';
import { chatProgressConfigurationProperties, legacyChatThinkingConfigurationProperties } from '../../browser/chatProgressConfiguration.js';
import { customizationMarketplaceConfigurationProperties, isAgentFinderPublicFeedAvailable, isCustomizationMarketplaceValueFromDefault } from '../../browser/aiCustomization/customizationMarketplaceConfiguration.js';
import { AgentHostCopilotPolicyHelperFailureModeSettingId, AgentHostCopilotPolicyHelperSettingId, CopilotCliConfigKey, CopilotImageGenerationEnabledSettingId, CopilotImageGenerationModelSettingId } from '../../../../../platform/agentHost/common/copilotCliConfig.js';
import { AgentHostConfigurationSyncTarget, resolveAgentHostConfigurationSyncPatch } from '../../../../../platform/agentHost/common/agentHostConfigurationSync.js';
import { AGENTS_WINDOW_TITLE_BAR_ICONS_SETTING, AgentHostCopilotM365EnabledSettingId } from '../../../../../platform/chat/common/chatSettings.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import '../../browser/agentSessionsConfiguration.js';
import { copilotPolicyHelperConfigurationProperties } from '../../browser/copilotPolicyHelperConfiguration.js';
import { IPluginMarketplaceService } from '../../common/plugins/pluginMarketplaceService.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { testIWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { chatCustomizationsConfigurationMigrations, chatCustomizationsConfigurationProperties } from '../../browser/aiCustomization/chatCustomizations.contribution.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { IContext } from '../../../../../platform/contextkey/common/contextkey.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { AICustomizationManagementCommands } from '../../common/aiCustomizationWorkspaceService.js';
import { ChatViewId } from '../../browser/chat.js';

const configurationProperties = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfigurationProperties();
const registeredAgentSessionsSettings = [
	ChatConfiguration.AutoMarkAsDoneMergedSessionsAfterDays,
	ChatConfiguration.AutoDeleteMarkedAsDoneMergedSessionsAfterDays,
].map(key => configurationProperties[key] !== undefined);
const agentsPickerSetting = configurationProperties[ChatConfiguration.AgentsPickerInAttachContextMenu];
const agentsWindowTitleBarIconsSetting = configurationProperties[AGENTS_WINDOW_TITLE_BAR_ICONS_SETTING];
const copilotM365Setting = configurationProperties[AgentHostCopilotM365EnabledSettingId];
const migrations = Registry.as<IConfigurationMigrationRegistry & { readonly migrations: readonly ConfigurationMigration[] }>(WorkbenchConfigurationExtensions.ConfigurationMigration).migrations;
const legacyAutoArchiveMigration = migrations.find(migration => migration.key === 'chat.agentSessions.autoArchiveMergedSessionsAfterDays');
const legacyAutoDeleteArchivedMigration = migrations.find(migration => migration.key === 'chat.agentSessions.autoDeleteArchivedMergedSessionsAfterDays');
const legacyImageGenerationMigration = migrations.find(migration => migration.key === CopilotImageGenerationEnabledSettingId);
const legacyProgressAnimationMigration = migrations.find(migration => migration.key === ChatConfiguration.PersistentProgress);
const legacyProgressVerbosityMigration = migrations.find(migration => migration.key === ChatConfiguration.PersistentProgressVerbosity);
const persistentProgressSetting = chatProgressConfigurationProperties[ChatConfiguration.PersistentProgress];

suite('Chat configuration', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('replaces customization location with a default-on chat input button setting', () => {
		const setting = chatCustomizationsConfigurationProperties[ChatConfiguration.ChatCustomizationsShowInChatInput];
		const legacySetting = chatCustomizationsConfigurationProperties['chat.customizations.location'];
		assert.deepStrictEqual({
			legacy: {
				type: legacySetting.type,
				scope: legacySetting.scope,
				hasDeprecationMessage: !!legacySetting.deprecationMessage,
				included: legacySetting.included,
			},
			type: setting.type,
			default: setting.default,
			scope: setting.scope,
		}, {
			legacy: {
				type: 'string',
				scope: ConfigurationScope.APPLICATION,
				hasDeprecationMessage: true,
				included: undefined,
			},
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
		});
	});

	test('migrates explicit customization placements without overriding the new preference', async () => {
		const migration = chatCustomizationsConfigurationMigrations.find(migration => migration.key === 'chat.customizations.location')!;
		const removed = ['chat.customizations.location', { value: undefined }];
		assert.deepStrictEqual({
			application: migration.includeApplication,
			placements: await Promise.all(['chatInput', 'chatToolbar', 'sidebar', 'sessionsHeader', 'auto', undefined, 'invalid'].map(value => migration.migrateFn(value, () => undefined))),
			explicit: await Promise.all([true, false].map(value => migration.migrateFn('chatInput', (_key, target) => {
				assert.strictEqual(target, ConfigurationTarget.APPLICATION);
				return value;
			}))),
		}, {
			application: true,
			placements: [
				[removed, [ChatConfiguration.ChatCustomizationsShowInChatInput, { value: true }]],
				...[0, 1, 2].map(() => [removed, [ChatConfiguration.ChatCustomizationsShowInChatInput, { value: false }]]),
				[removed], [removed], [removed],
			],
			explicit: [[removed], [removed]],
		});
	});

	test('switches editor customizations between the input and toolbar while respecting AI visibility', () => {
		assert.deepStrictEqual([true, false].flatMap(showInChatInput => [true, false].flatMap(aiEnabled => [true, false].map(isSessionsWindow => {
			const values = new Map<string, boolean | string>([
				[`config.${ChatConfiguration.ChatCustomizationsShowInChatInput}`, showInChatInput],
				[ChatContextKeys.enabled.key, aiEnabled],
				[ChatContextKeys.location.key, ChatAgentLocation.Chat],
				[IsSessionsWindowContext.key, isSessionsWindow],
				['view', ChatViewId],
			]);
			const context: IContext = { getValue: <T>(key: string) => values.get(key) as T | undefined };
			return [MenuId.ChatExecute, MenuId.ViewTitle].map(menu =>
				MenuRegistry.getMenuItems(menu).filter(isIMenuItem)
					.some(item => item.command.id === AICustomizationManagementCommands.OpenEditor && item.when?.evaluate(context)));
		}))), [
			[false, false], [true, false], [false, false], [false, false],
			[false, false], [false, true], [false, false], [false, false],
		]);
	});

	test('defines a hidden machine-local policy helper with serializable removal', () => {
		const setting = copilotPolicyHelperConfigurationProperties[AgentHostCopilotPolicyHelperSettingId];
		assert.deepStrictEqual({
			type: setting.type,
			default: setting.default,
			scope: setting.scope,
			ignoreSync: setting.ignoreSync,
			tags: setting.tags,
			doNotSuggest: setting.doNotSuggest,
			included: setting.included,
			additionalProperties: setting.additionalProperties,
			required: setting.required,
			timeout: setting.properties?.timeoutMs,
			key: setting.agentHost?.key,
			hostScope: setting.agentHost?.scope,
			transformed: [null, undefined, { path: '' }, { path: '   ' }, { path: 42 }, { path: 'helper', args: [42] },
				{ path: 'helper' }, { path: 'helper', args: ['--mode'], timeoutMs: 30_000 }, { path: 'helper', timeoutMs: 30_001 }]
				.map(value => JSON.parse(JSON.stringify(setting.agentHost?.transform?.(value)))),
		}, {
			type: ['object', 'null'],
			default: null,
			scope: ConfigurationScope.APPLICATION,
			ignoreSync: true,
			tags: ['experimental', 'advanced'],
			doNotSuggest: true,
			included: undefined,
			additionalProperties: false,
			required: ['path'],
			timeout: {
				type: 'integer',
				minimum: 1,
				maximum: 30_000,
				description: 'Timeout for one helper run in milliseconds. If omitted, the runtime uses 5000 milliseconds.',
			},
			key: CopilotCliConfigKey.PolicyHelper,
			hostScope: AgentHostConfigurationSyncScope.Local,
			transformed: [
				{ path: '' }, { path: '' }, { path: '' }, { path: '' }, { path: '' }, { path: '' },
				{ path: 'helper', args: [] }, { path: 'helper', args: ['--mode'], timeoutMs: 30_000 }, { path: '' },
			],
		});
	});

	test('transports a hidden local policy helper failure mode and serializes its removal', () => {
		const setting = copilotPolicyHelperConfigurationProperties[AgentHostCopilotPolicyHelperFailureModeSettingId];
		assert.deepStrictEqual({
			type: setting.type,
			enum: setting.enum,
			default: setting.default,
			scope: setting.scope,
			ignoreSync: setting.ignoreSync,
			tags: setting.tags,
			doNotSuggest: setting.doNotSuggest,
			key: setting.agentHost?.key,
			hostScope: setting.agentHost?.scope,
			transformed: ['failClosed', 'ignore', null, undefined, 'invalid', '']
				.map(value => JSON.parse(JSON.stringify(setting.agentHost?.transform?.(value)))),
		}, {
			type: ['string', 'null'],
			enum: [null, 'ignore', 'failClosed'],
			default: null,
			scope: ConfigurationScope.APPLICATION,
			ignoreSync: true,
			tags: ['experimental', 'advanced'],
			doNotSuggest: true,
			key: CopilotCliConfigKey.PolicyHelperFailureMode,
			hostScope: AgentHostConfigurationSyncScope.Local,
			transformed: ['failClosed', 'ignore', '', '', '', ''],
		});
	});

	test('mirrors policy helper settings only to the local host with serializable resets', async () => {
		const registry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
		const configuration = {
			id: 'test.policyHelper',
			properties: Object.fromEntries(Object.entries(copilotPolicyHelperConfigurationProperties).filter(([key]) => !configurationProperties[key])),
		};
		registry.registerConfiguration(configuration);
		try {
			const targets = [
				AgentHostConfigurationSyncTarget.Local,
				AgentHostConfigurationSyncTarget.RemoteExtensionHost,
				AgentHostConfigurationSyncTarget.Remote,
			];
			const service = new TestConfigurationService({
				[AgentHostCopilotPolicyHelperSettingId]: { path: 'helper', timeoutMs: 30_000 },
				[AgentHostCopilotPolicyHelperFailureModeSettingId]: 'failClosed',
			});
			const snapshot = () => targets.map(target => {
				const patch = JSON.parse(JSON.stringify(resolveAgentHostConfigurationSyncPatch(service, target)));
				return {
					helper: patch[CopilotCliConfigKey.PolicyHelper],
					mode: patch[CopilotCliConfigKey.PolicyHelperFailureMode],
				};
			});
			const configured = snapshot();
			await service.setUserConfiguration(AgentHostCopilotPolicyHelperSettingId, null);
			await service.setUserConfiguration(AgentHostCopilotPolicyHelperFailureModeSettingId, null);
			assert.deepStrictEqual({ configured, removed: snapshot() }, {
				configured: [
					{ helper: { path: 'helper', args: [], timeoutMs: 30_000 }, mode: 'failClosed' },
					{ helper: undefined, mode: undefined },
					{ helper: undefined, mode: undefined },
				],
				removed: [
					{ helper: { path: '' }, mode: '' },
					{ helper: undefined, mode: undefined },
					{ helper: undefined, mode: undefined },
				],
			});
		} finally {
			registry.deregisterConfigurations([configuration]);
		}
	});

	test('defaults to sticky progress instead of the input progress border', () => {
		const setting = chatProgressConfigurationProperties[ChatConfiguration.ProgressBorder];
		assert.deepStrictEqual({ key: ChatConfiguration.ProgressBorder, type: setting.type, default: setting.default }, {
			key: 'chat.progressBorder.enabled',
			type: 'boolean',
			default: false,
		});
	});

	test('registers Agents Window settings in the shared workbench contribution', () => {
		assert.deepStrictEqual(registeredAgentSessionsSettings, [true, true]);
	});

	test('registers one default-off, restart-required Copilot M365 rollout setting', () => {
		assert.deepStrictEqual({
			keys: Object.keys(configurationProperties).filter(key => key.startsWith('chat.agentHost.copilot.m365.')),
			type: copilotM365Setting.type,
			default: copilotM365Setting.default,
			scope: copilotM365Setting.scope,
			tags: copilotM365Setting.tags?.filter(tag => tag !== 'onExP'),
			experiment: copilotM365Setting.experiment,
			treatment: getConfigurationExperimentName(AgentHostCopilotM365EnabledSettingId, copilotM365Setting.experiment!),
			restartRequired: copilotM365Setting.markdownDescription?.includes('requires restarting VS Code'),
			agentHost: copilotM365Setting.agentHost,
			policy: copilotM365Setting.policy,
		}, {
			keys: ['chat.agentHost.copilot.m365.enabled'],
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'startup' },
			treatment: 'config.chat.agentHost.copilot.m365.enabled',
			restartRequired: true,
			agentHost: { key: CopilotCliConfigKey.M365Enabled },
			policy: undefined,
		});
	});

	test('mirrors the configured Copilot M365 flag to Agent Host root configuration', () => {
		const targets = [
			AgentHostConfigurationSyncTarget.Local,
			AgentHostConfigurationSyncTarget.RemoteExtensionHost,
			AgentHostConfigurationSyncTarget.Remote,
		];
		assert.deepStrictEqual([undefined, true, false, 'invalid'].map(value => {
			const configurationService = new TestConfigurationService({ [AgentHostCopilotM365EnabledSettingId]: value });
			return targets.map(target => resolveAgentHostConfigurationSyncPatch(configurationService, target)[CopilotCliConfigKey.M365Enabled]);
		}), [
			[false, false, false],
			[true, true, true],
			[false, false, false],
			[false, false, false],
		]);
	});

	test('registers the existing Agent picker setting for both editor and Agents windows', () => {
		assert.deepStrictEqual({
			key: ChatConfiguration.AgentsPickerInAttachContextMenu,
			type: agentsPickerSetting.type,
			default: agentsPickerSetting.default,
			scope: agentsPickerSetting.scope,
			experiment: agentsPickerSetting.experiment,
		}, {
			key: 'sessions.chat.experimental.agentsPickerInAttachContextMenu',
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.WINDOW,
			experiment: { mode: 'auto' },
		});
	});

	test('registers the Agents Window title-bar icon setting as an experiment-controlled preview', () => {
		assert.deepStrictEqual({
			type: agentsWindowTitleBarIconsSetting.type,
			default: agentsWindowTitleBarIconsSetting.default,
			scope: agentsWindowTitleBarIconsSetting.scope,
			tags: agentsWindowTitleBarIconsSetting.tags,
			experiment: agentsWindowTitleBarIconsSetting.experiment,
			treatment: getConfigurationExperimentName(AGENTS_WINDOW_TITLE_BAR_ICONS_SETTING, agentsWindowTitleBarIconsSetting.experiment!),
		}, {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'onExP'],
			experiment: { mode: 'auto' },
			treatment: 'config.chat.agentsWindowTitleBarIcons.enabled',
		});
	});

	for (const [key, value, expected] of [
		[ChatConfiguration.AgentsParallelWorkBannerEnabled, false, false],
		[ChatConfiguration.AgentsParallelWorkBannerEnabled, true, true],
		[ChatConfiguration.AgentsHandoffTipMode, 'hidden', false],
		[ChatConfiguration.AgentsHandoffTipMode, 'default', true],
		[ChatConfiguration.AgentsHandoffTipMode, 'custom', true],
		[ChatConfiguration.AgentsHandoffTipMode, 'noFolder', true],
	] as const) {
		test(`migrates the explicit invitation preference ${key}=${value}`, async () => {
			const migration = migrations.find(migration => migration.key === key);
			assert.deepStrictEqual({ application: migration?.includeApplication, result: await migration?.migrateFn(value, () => undefined) }, {
				application: true,
				result: [[key, { value: undefined }], [ChatConfiguration.AgentsWindowBannerEnabled, { value: expected }]],
			});
		});
	}

	for (const key of [ChatConfiguration.AgentsParallelWorkBannerEnabled, ChatConfiguration.AgentsHandoffTipMode]) {
		test(`preserves either legacy opt-out and any explicit unified preference when migrating ${key}`, async () => {
			const migration = migrations.find(migration => migration.key === key);
			const value = key === ChatConfiguration.AgentsHandoffTipMode ? 'default' : true;
			const optOut = await migration?.migrateFn(value, setting => setting === ChatConfiguration.AgentsHandoffTipMode ? 'hidden' : setting === ChatConfiguration.AgentsParallelWorkBannerEnabled ? false : undefined);
			const enabled = await migration?.migrateFn(value, setting => setting === ChatConfiguration.AgentsWindowBannerEnabled ? true : undefined);
			const disabled = await migration?.migrateFn(value, setting => setting === ChatConfiguration.AgentsWindowBannerEnabled ? false : undefined);
			assert.deepStrictEqual({ optOut, enabled, disabled, absent: await migration?.migrateFn(undefined, () => undefined) }, {
				optOut: [[key, { value: undefined }], [ChatConfiguration.AgentsWindowBannerEnabled, { value: false }]],
				enabled: [[key, { value: undefined }]],
				disabled: [[key, { value: undefined }]],
				absent: [],
			});
		});
	}

	test('Marketplace and Copilot connectors are default-on previews while preserving experiment controls', () => {
		assert.deepStrictEqual({
			settings: [
				customizationMarketplaceConfigurationProperties[CustomizationMarketplaceConfiguration.MarketplaceEnabled],
				customizationMarketplaceConfigurationProperties[CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled],
			].map(setting => ({
				type: setting.type,
				default: setting.default,
				tags: setting.tags.filter(tag => tag !== 'onExP'),
				experiment: setting.experiment,
				previewDisabled: setting.policy.value({ chat_preview_features_enabled: false }),
				previewEnabled: setting.policy.value({ chat_preview_features_enabled: true }),
				unmanaged: setting.policy.value({}),
			})),
			connectorsScope: customizationMarketplaceConfigurationProperties[CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled].scope,
			publicFeed: customizationMarketplaceConfigurationProperties[CustomizationMarketplaceConfiguration.AgentFinderPublicFeedEnabled].default,
		}, {
			settings: [0, 1].map(() => ({
				type: 'boolean',
				default: true,
				tags: ['preview'],
				experiment: { mode: 'auto' },
				previewDisabled: false,
				previewEnabled: undefined,
				unmanaged: undefined,
			})),
			connectorsScope: ConfigurationScope.APPLICATION,
			publicFeed: true,
		});
	});

	test('strict marketplace policy disables the GitHub Feed', () => {
		assert.deepStrictEqual([
			{ strictPolicyActive: false, harnessProvidesMarketplaceSearch: true },
			{ strictPolicyActive: true, harnessProvidesMarketplaceSearch: true },
			{ strictPolicyActive: false, harnessProvidesMarketplaceSearch: false },
		].map(({ strictPolicyActive, harnessProvidesMarketplaceSearch }) => isAgentFinderPublicFeedAvailable(new class extends mock<IPluginMarketplaceService>() {
			override isStrictMarketplacePolicyActive() { return strictPolicyActive; }
		}(), harnessProvidesMarketplaceSearch)), [true, false, false]);
	});

	test('Marketplace experiment eligibility excludes every explicit configuration layer', () => {
		const isDefault = (inspection: IConfigurationValue<boolean>) =>
			isCustomizationMarketplaceValueFromDefault({
				inspect: <T>() => inspection as unknown as IConfigurationValue<Readonly<T>>,
			} as unknown as IConfigurationService);
		assert.deepStrictEqual([
			isDefault({ defaultValue: false, value: false }),
			...[
				'applicationValue',
				'userValue',
				'userLocalValue',
				'userRemoteValue',
				'workspaceValue',
				'workspaceFolderValue',
				'memoryValue',
				'policyValue',
			].map(layer => isDefault({ defaultValue: false, value: true, [layer]: true })),
		], [
			true,
			false,
			false,
			false,
			false,
			false,
			false,
			false,
			false,
		]);
	});

	test('defaults persistent progress to Draw regardless of product quality while allowing experiment overrides', () => {
		assert.deepStrictEqual({
			type: persistentProgressSetting.type,
			default: persistentProgressSetting.default,
			tags: persistentProgressSetting.tags.filter(tag => tag !== 'onExP'),
			experiment: persistentProgressSetting.experiment,
		}, {
			type: 'string',
			default: 'draw',
			tags: ['preview'],
			experiment: { mode: 'auto', name: 'config.chat.experimental.persistentProgress' },
		});
	});

	test('defines persistent progress animations and a separate verbosity setting', () => {
		const setting = chatProgressConfigurationProperties[ChatConfiguration.PersistentProgress];
		assert.deepStrictEqual({
			settings: Object.keys(chatProgressConfigurationProperties),
			type: setting.type,
			default: setting.default,
			values: setting.enum,
			labels: setting.enumItemLabels,
			descriptions: setting.enumDescriptions.length,
		}, {
			settings: ['chat.progressBorder.enabled', 'chat.persistentProgress', 'chat.persistentProgressVerbosity', 'chat.responseStats', 'chat.responseStatsTokens'],
			type: 'string',
			default: 'draw',
			values: ['off', 'draw', 'drawMonochrome', 'drawMonochromeNoIcon'],
			labels: ['Off', 'Draw', 'Draw (Monochrome)', 'Draw (Monochrome, No Icon)'],
			descriptions: 4,
		});
	});

	test('preserves both existing ExP treatment names and marks both settings as preview', () => {
		assert.deepStrictEqual(([
			ChatConfiguration.PersistentProgress,
			ChatConfiguration.PersistentProgressVerbosity,
		] as const).map(key => {
			const setting = chatProgressConfigurationProperties[key];
			return { key, tags: setting.tags.filter(tag => tag !== 'onExP'), mode: setting.experiment.mode, treatment: getConfigurationExperimentName(key, setting.experiment) };
		}), [
			{ key: 'chat.persistentProgress', tags: ['preview'], mode: 'auto', treatment: 'config.chat.experimental.persistentProgress' },
			{ key: 'chat.persistentProgressVerbosity', tags: ['preview'], mode: 'auto', treatment: 'config.chat.experimental.persistentProgressVerbosity' },
		]);
	});

	test('keeps only the legacy thinking controls that persistent progress still reads', () => {
		const terminalTools = legacyChatThinkingConfigurationProperties[ChatConfiguration.TerminalToolsInThinking];
		const phrases: IConfigurationPropertySchema = legacyChatThinkingConfigurationProperties[ChatConfiguration.ThinkingPhrases];
		assert.deepStrictEqual({
			settings: Object.keys(legacyChatThinkingConfigurationProperties),
			terminalTools: {
				default: terminalTools.default,
				futureDeprecation: terminalTools.markdownDeprecationMessage.includes('will be deprecated in a future release'),
				progress: terminalTools.markdownDeprecationMessage.includes('`#chat.persistentProgress#`'),
				verbosity: terminalTools.markdownDeprecationMessage.includes('`#chat.persistentProgressVerbosity#`'),
			},
			// Custom phrases still drive the persistent progress label, so they are not deprecated.
			phrases: {
				default: phrases.default,
				deprecation: phrases.markdownDeprecationMessage ?? phrases.deprecationMessage,
			},
		}, {
			settings: ['chat.agent.thinking.generateTitles', 'chat.agent.thinking.terminalTools', 'chat.agent.thinking.phrases'],
			terminalTools: { default: true, futureDeprecation: true, progress: true, verbosity: true },
			phrases: { default: { mode: 'append', phrases: [] }, deprecation: undefined },
		});
	});

	test('enables generated thinking titles only for visible headers by default', () => {
		const setting = legacyChatThinkingConfigurationProperties[ChatConfiguration.ThinkingGenerateTitles];
		assert.deepStrictEqual({
			default: setting.default,
			visibility: setting.description.includes('only when a live thinking section finishes with its header in view'),
			fallback: setting.description.includes('Finished thinking'),
		}, { default: true, visibility: true, fallback: true });
	});

	for (const { legacyKey, key, values } of [
		{
			legacyKey: 'chat.experimental.persistentProgress',
			key: ChatConfiguration.PersistentProgress,
			values: [['off', 'off'], ['draw', 'draw'], ['drawMonochrome', 'drawMonochrome'], ['drawMonochromeNoIcon', 'drawMonochromeNoIcon'], ['weave', 'draw'], ['orbit', 'draw'], ['accordion', 'draw'], ['dial', 'draw'], ['ribbon', 'draw'], ['unsupported', 'unsupported']],
		},
		{
			legacyKey: 'chat.experimental.persistentProgressVerbosity',
			key: ChatConfiguration.PersistentProgressVerbosity,
			values: [['compact', 'compact'], ['verbose', 'verbose'], ['conversation', 'conversation'], ['folded', 'folded'], ['notVerbose', 'compact'], ['unsupported', 'unsupported']],
		},
	]) {
		test(`migrates explicit ${legacyKey} values to the renamed setting`, async () => {
			const migration = migrations.find(migration => migration.key === legacyKey);
			assert.ok(migration);
			assert.deepStrictEqual({
				includeApplication: migration.includeApplication,
				results: await Promise.all(values.map(([value]) => migration.migrateFn(value, () => undefined))),
			}, {
				includeApplication: true,
				results: values.map(([, value]) => [[legacyKey, { value: undefined }], [key, { value }]]),
			});
		});

		test(`preserves an existing ${key} preference and leaves absent legacy values alone`, async () => {
			const migration = migrations.find(migration => migration.key === legacyKey);
			assert.ok(migration);
			assert.deepStrictEqual({
				configured: await migration.migrateFn('old', candidate => candidate === key ? 'explicit' : undefined),
				absent: await migration.migrateFn(undefined, () => undefined),
			}, {
				configured: [[legacyKey, { value: undefined }]],
				absent: [],
			});
		});
	}

	test('migrates removed progress animations to Draw', async () => {
		assert.deepStrictEqual(await Promise.all(
			['weave', 'orbit', 'accordion', 'dial', 'ribbon'].map(value => legacyProgressAnimationMigration?.migrateFn(value, () => undefined)),
		), Array.from({ length: 5 }, () => ({ value: 'draw' })));
	});

	test('preserves current progress styles and absent settings during migration', async () => {
		assert.deepStrictEqual(await Promise.all(
			['off', 'draw', 'drawMonochrome', 'drawMonochromeNoIcon', undefined, 'unsupported'].map(value => legacyProgressAnimationMigration?.migrateFn(value, () => undefined)),
		), [[], [], [], [], [], []]);
	});

	test('defaults persistent progress verbosity to Compact tool previews', () => {
		const setting = chatProgressConfigurationProperties[ChatConfiguration.PersistentProgressVerbosity];
		assert.deepStrictEqual({
			type: setting.type,
			default: setting.default,
			values: setting.enum,
			labels: setting.enumItemLabels,
			descriptions: setting.enumDescriptions.length,
			tags: setting.tags.filter(tag => tag !== 'onExP'),
		}, {
			type: 'string',
			default: 'compact',
			values: ['verbose', 'compact', 'conversation', 'folded'],
			labels: ['Verbose', 'Compact', 'Conversation', 'Folded'],
			descriptions: 4,
			tags: ['preview'],
		});
	});

	test('migrates stored notVerbose progress verbosity to compact', async () => {
		assert.deepStrictEqual(await legacyProgressVerbosityMigration?.migrateFn('notVerbose', () => undefined), { value: 'compact' });
	});

	test('does not migrate explicit progress verbosity or absent settings', async () => {
		assert.deepStrictEqual(await Promise.all(
			['verbose', 'compact', 'conversation', 'folded', undefined, 'unsupported'].map(value => legacyProgressVerbosityMigration?.migrateFn(value, () => undefined)),
		), [[], [], [], [], [], []]);
	});

	test('migrates the auto archive setting to auto mark as done', async () => {
		assert.deepStrictEqual({
			includeApplication: legacyAutoArchiveMigration?.includeApplication,
			result: await legacyAutoArchiveMigration?.migrateFn(15, () => undefined),
		}, {
			includeApplication: true,
			result: [
				['chat.agentSessions.autoArchiveMergedSessionsAfterDays', { value: undefined }],
				[ChatConfiguration.AutoMarkAsDoneMergedSessionsAfterDays, { value: 15 }],
			],
		});
	});

	test('removes the shared automation visibility setting from application and user settings', async () => {
		const key = 'sessions.automations.showSharedByOthers';
		const migration = migrations.find(migration => migration.key === key);
		assert.deepStrictEqual({
			registeredSetting: configurationProperties[key],
			includeApplication: migration?.includeApplication,
			enabled: await migration?.migrateFn(true, () => undefined),
			disabled: await migration?.migrateFn(false, () => undefined),
		}, {
			registeredSetting: undefined,
			includeApplication: true,
			enabled: { value: undefined },
			disabled: { value: undefined },
		});
	});

	test('does not overwrite the auto mark as done setting during migration', async () => {
		assert.deepStrictEqual(await legacyAutoArchiveMigration?.migrateFn(15, () => 30), [
			['chat.agentSessions.autoArchiveMergedSessionsAfterDays', { value: undefined }],
		]);
	});

	test('migrates opening sessions in editors to opening the chats of sessions in the editor area, unless where they open is already set', async () => {
		const key = 'chat.agentSessions.openInEditor';
		const migration = migrations.find(migration => migration.key === key);
		assert.deepStrictEqual({
			migrateUserSettingsSeparately: migration?.migrateUserSettingsSeparately,
			enabled: await migration?.migrateFn(true, () => undefined),
			enabledWithOpenChatInSet: await migration?.migrateFn(true, () => ChatViewSessionsOpenChatIn.ChatArea),
			disabled: await migration?.migrateFn(false, () => undefined),
		}, {
			migrateUserSettingsSeparately: true,
			enabled: [[key, { value: undefined }], [ChatConfiguration.ChatViewSessionsOpenChatIn, { value: ChatViewSessionsOpenChatIn.EditorArea }]],
			enabledWithOpenChatInSet: [[key, { value: undefined }]],
			disabled: [[key, { value: undefined }], [ChatConfiguration.ChatViewSessionsOpenChatIn, { value: ChatViewSessionsOpenChatIn.ChatPanel }]],
		});
	});

	test('keeps a layer that disabled opening sessions in editors over a lower layer that enabled it', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const key = 'chat.agentSessions.openInEditor';
		const updates: { key: string; value: unknown; target: ConfigurationTarget | undefined }[] = [];
		const configurationService = new class extends TestConfigurationService {
			override inspect<T>(inspectKey: string): IConfigurationValue<T> {
				return inspectKey === key ? {
					user: { value: false as T },
					userLocal: { value: true as T },
					userRemote: { value: false as T },
					workspace: { value: false as T },
				} : {};
			}

			override updateValue(updateKey: string, value: unknown, _overrides?: unknown, target?: ConfigurationTarget): Promise<void> {
				updates.push({ key: updateKey, value, target });
				return Promise.resolve();
			}
		}();
		const workspaceService = new class extends mock<IWorkspaceContextService>() {
			override readonly onDidChangeWorkspaceFolders = Event.None;
			override getWorkbenchState(): WorkbenchState { return WorkbenchState.FOLDER; }
			override getWorkspace() { return testIWorkspace({ id: 'test', folders: [] }); }
		}();

		disposables.add(new ConfigurationMigrationWorkbenchContribution(configurationService, workspaceService));
		// Virtual time advances only after pending microtasks settle, so the migration's writes finish first.
		await timeout(1000);

		assert.deepStrictEqual(updates, [
			{ key, value: undefined, target: ConfigurationTarget.USER_LOCAL },
			{ key: ChatConfiguration.ChatViewSessionsOpenChatIn, value: ChatViewSessionsOpenChatIn.EditorArea, target: ConfigurationTarget.USER_LOCAL },
			{ key, value: undefined, target: ConfigurationTarget.USER_REMOTE },
			{ key: ChatConfiguration.ChatViewSessionsOpenChatIn, value: ChatViewSessionsOpenChatIn.ChatPanel, target: ConfigurationTarget.USER_REMOTE },
			{ key, value: undefined, target: ConfigurationTarget.WORKSPACE },
			{ key: ChatConfiguration.ChatViewSessionsOpenChatIn, value: ChatViewSessionsOpenChatIn.ChatPanel, target: ConfigurationTarget.WORKSPACE },
		]);
	}));

	test('migrates the auto delete archived setting to auto delete marked as done', async () => {
		assert.deepStrictEqual({
			includeApplication: legacyAutoDeleteArchivedMigration?.includeApplication,
			result: await legacyAutoDeleteArchivedMigration?.migrateFn(15, () => undefined),
		}, {
			includeApplication: true,
			result: [
				['chat.agentSessions.autoDeleteArchivedMergedSessionsAfterDays', { value: undefined }],
				[ChatConfiguration.AutoDeleteMarkedAsDoneMergedSessionsAfterDays, { value: 15 }],
			],
		});
	});

	test('does not overwrite the auto delete marked as done setting during migration', async () => {
		assert.deepStrictEqual(await legacyAutoDeleteArchivedMigration?.migrateFn(15, () => 30), [
			['chat.agentSessions.autoDeleteArchivedMergedSessionsAfterDays', { value: undefined }],
		]);
	});

	test('migrates the legacy title generation settings to one strategy without overwriting it', async () => {
		const deferredSetting = 'chat.agentHost.experimental.deferredTitleGeneration';
		const activeAgentSetting = 'chat.agentHost.experimental.activeAgentTitleGeneration';
		const strategySetting = 'chat.agentHost.experimental.titleGeneration';
		const deferredMigration = migrations.find(migration => migration.key === deferredSetting);
		const activeAgentMigration = migrations.find(migration => migration.key === activeAgentSetting);

		assert.deepStrictEqual({
			application: [deferredMigration?.includeApplication, activeAgentMigration?.includeApplication],
			deferredOn: await deferredMigration?.migrateFn(true, () => undefined),
			deferredOff: await deferredMigration?.migrateFn(false, () => undefined),
			activeAgentOff: await activeAgentMigration?.migrateFn(false, () => undefined),
			activeAgentOffWithDeferredOn: await activeAgentMigration?.migrateFn(false, setting => setting === deferredSetting ? true : undefined),
			activeAgentOnWithStrategySet: await activeAgentMigration?.migrateFn(true, setting => setting === strategySetting ? 'agentReview' : undefined),
		}, {
			application: [true, true],
			deferredOn: [[deferredSetting, { value: undefined }], [strategySetting, { value: 'agentReview' }]],
			deferredOff: [[deferredSetting, { value: undefined }]],
			activeAgentOff: [[activeAgentSetting, { value: undefined }], [strategySetting, { value: 'utility' }]],
			activeAgentOffWithDeferredOn: [[activeAgentSetting, { value: undefined }], [strategySetting, { value: 'agentReview' }]],
			activeAgentOnWithStrategySet: [[activeAgentSetting, { value: undefined }]],
		});
	});

	test('migrates the legacy image generation setting to a model without overwriting it', async () => {
		assert.deepStrictEqual({
			includeApplication: legacyImageGenerationMigration?.includeApplication,
			enabled: await legacyImageGenerationMigration?.migrateFn(true, () => undefined),
			disabled: await legacyImageGenerationMigration?.migrateFn(false, () => undefined),
			enabledWithModelSet: await legacyImageGenerationMigration?.migrateFn(true, setting => setting === CopilotImageGenerationModelSettingId ? 'off' : undefined),
		}, {
			includeApplication: true,
			enabled: [[CopilotImageGenerationEnabledSettingId, { value: undefined }], [CopilotImageGenerationModelSettingId, { value: 'gpt-image-2.5-flare' }]],
			disabled: [[CopilotImageGenerationEnabledSettingId, { value: undefined }], [CopilotImageGenerationModelSettingId, { value: 'off' }]],
			enabledWithModelSet: [[CopilotImageGenerationEnabledSettingId, { value: undefined }]],
		});
	});
});

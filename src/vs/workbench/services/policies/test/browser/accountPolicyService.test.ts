/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { IDefaultAccount, IDefaultAccountAuthenticationProvider, IPolicyData } from '../../../../../base/common/defaultAccount.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ManagedSettingsData, PolicyCategory } from '../../../../../base/common/policy.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentHostEnablementService } from '../../../../../platform/agentHost/browser/agentHostEnablementService.js';
import { Extensions, IConfigurationNode, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { DefaultConfiguration, PolicyConfiguration } from '../../../../../platform/configuration/common/configurations.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDefaultAccountProvider, IDefaultAccountService, MANAGED_SETTINGS_FRESHNESS_NOT_REQUIRED } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { COPILOT_ALLOWED_HARNESSES_KEY, COPILOT_AUTO_TIER_KEY, COPILOT_DEFAULT_PERMISSIONS_MODE_KEY, COPILOT_DISABLE_ASSISTED_PERMISSIONS_MODE_KEY, COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY, COPILOT_ENABLED_PLUGINS_KEY, COPILOT_OTEL_CAPTURE_IDENTITY_KEY, COPILOT_PERMISSION_RULES_KEYS, COPILOT_SANDBOX_ENABLED_KEY, COPILOT_TEMPORARY_DEFAULT_TO_LOCAL_HARNESS_KEY, COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY, hasManagedPermissionDenials, INativeManagedSettingsService, IFileManagedSettingsService, RawManagedSettingsData, managedDefaultConfigurationValue, managedModelValue, managedSettingsDisabledValue, managedSettingValue, normalizeManagedSettings, requiresCopilotAgentHost, TemporaryDefaultToLocalHarnessSettingId, thirdPartyAgentEnabledValue } from '../../../../../platform/policy/common/copilotManagedSettings.js';
import { IManagedSettingsFreshness, ManagedSettingsFreshnessFailure, ManagedSettingsFreshnessState } from '../../../../../platform/policy/common/managedSettingsFreshness.js';
import { AbstractPolicyService, IPolicyService, PolicyDefinition, PolicyValue, PolicyValueSource } from '../../../../../platform/policy/common/policy.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { TestContextService, TestProductService, TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { getComputedDefaultSessionType, getDefaultNewChatSessionType } from '../../../../contrib/chat/common/constants.js';
import { localChatSessionType, SessionType } from '../../../../contrib/chat/common/chatSessionsService.js';
import { storeUserSelectedSessionType } from '../../../../contrib/chat/common/chatSessionTypePreference.js';
import { DefaultAccountService } from '../../../accounts/browser/defaultAccount.js';
import { adaptManagedSettings } from '../../../accounts/browser/managedSettings.js';
import { AccountPolicyGateState, AccountPolicyGateUnsatisfiedReason, AccountPolicyService, APPROVED_ACCOUNT_ORGANIZATIONS_POLICY_NAME, IAccountPolicyGateInfo, whenAccountPolicySettled } from '../../common/accountPolicyService.js';

const BASE_DEFAULT_ACCOUNT: IDefaultAccount = {
	authenticationProvider: {
		id: 'github',
		name: 'GitHub',
		enterprise: false,
	},
	accountName: 'testuser',
	sessionId: 'abc123',
	enterprise: false,
};

class DefaultAccountProvider implements IDefaultAccountProvider {

	readonly onDidChangeDefaultAccount = Event.None;
	readonly onDidChangePolicyData = Event.None;
	readonly copilotTokenInfo = null;
	readonly onDidChangeCopilotTokenInfo = Event.None;
	readonly managedSettingsFetchStatus: null = null;
	readonly managedSettingsFetchedAt: null = null;
	readonly managedSettingsRawResponse: unknown = null;
	readonly managedSettingsCompatibilityError = null;
	readonly onDidChangeManagedSettingsCompatibilityError = Event.None;
	readonly onDidChangeManagedSettingsFreshness = Event.None;

	constructor(
		readonly defaultAccount: IDefaultAccount,
		readonly policyData: IPolicyData | null = {},
		readonly managedSettingsFreshness: IManagedSettingsFreshness = MANAGED_SETTINGS_FRESHNESS_NOT_REQUIRED,
	) { }

	getDefaultAccountAuthenticationProvider(): IDefaultAccountAuthenticationProvider {
		return this.defaultAccount.authenticationProvider;
	}

	resolveGitHubUrl(path: string): string {
		return `https://github.com/${path}`;
	}

	async refresh(): Promise<IDefaultAccount | null> {
		return this.defaultAccount;
	}

	async signIn(): Promise<IDefaultAccount | null> {
		return null;
	}

	async signOut(): Promise<void> { }
	async rememberMicrosoftAccount(): Promise<void> { }
	async forgetMicrosoftAccount(): Promise<void> { }
}

suite('AccountPolicyService', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	let policyService: AccountPolicyService;
	let defaultAccountService: IDefaultAccountService;
	let policyConfiguration: PolicyConfiguration;
	const logService = new NullLogService();

	function thirdPartyAgentPolicies(): Record<string, PolicyDefinition> {
		return Object.fromEntries(([['Claude', 'claude'], ['Codex', 'codex']] as const).map(([name, harness]) => [name, {
			type: 'boolean',
			value: thirdPartyAgentEnabledValue(harness),
			managedSettings: { [COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY]: { type: 'boolean' }, [COPILOT_ALLOWED_HARNESSES_KEY]: { type: 'string' } },
		}]));
	}

	const policyConfigurationNode: IConfigurationNode = {
		'id': 'policyConfiguration',
		'order': 1,
		'title': 'a',
		'type': 'object',
		'properties': {
			'setting.A': {
				'type': 'string',
				'default': 'defaultValueA',
				policy: {
					name: 'PolicySettingA',
					category: PolicyCategory.Extensions,
					minimumVersion: '1.0.0',
					localization: { description: { key: '', value: '' } }
				}
			},
			'setting.B': {
				'type': 'string',
				'default': 'defaultValueB',
				policy: {
					name: 'PolicySettingB',
					category: PolicyCategory.Extensions,
					minimumVersion: '1.0.0',
					localization: { description: { key: '', value: '' } },
					value: policyData => policyData.chat_preview_features_enabled === false ? 'policyValueB' : undefined,
				}
			},
			'setting.C': {
				'type': 'array',
				'default': ['defaultValueC1', 'defaultValueC2'],
				policy: {
					name: 'PolicySettingC',
					category: PolicyCategory.Extensions,
					minimumVersion: '1.0.0',
					localization: { description: { key: '', value: '' } },
					value: policyData => policyData.chat_preview_features_enabled === false ? JSON.stringify(['policyValueC1', 'policyValueC2']) : undefined,
				}
			},
			'setting.D': {
				'type': 'boolean',
				'default': true,
				policy: {
					name: 'PolicySettingD',
					category: PolicyCategory.Extensions,
					minimumVersion: '1.0.0',
					localization: { description: { key: '', value: '' } },
					value: policyData => policyData.chat_preview_features_enabled === false ? false : undefined,
				}
			},
			'setting.E': {
				'type': 'boolean',
				'default': true,
			},
			'setting.F': {
				'type': 'boolean',
				'default': true,
				policy: {
					name: 'PolicySettingF',
					category: PolicyCategory.Extensions,
					minimumVersion: '1.0.0',
					localization: { description: { key: '', value: '' } },
					value: policyData => policyData.managedSettings?.[COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY] === 'disable' ? false : undefined,
					managedSettings: {
						[COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: { type: 'string' },
					}
				}
			},
			'setting.G': {
				'type': 'object',
				'additionalProperties': { 'type': 'boolean' },
				'default': {},
				policy: {
					name: 'PolicySettingG',
					category: PolicyCategory.Extensions,
					minimumVersion: '1.0.0',
					localization: { description: { key: '', value: '' } },
					value: policyData => policyData.managedSettings?.[COPILOT_ENABLED_PLUGINS_KEY],
					managedSettings: {
						[COPILOT_ENABLED_PLUGINS_KEY]: { type: 'string' },
					}
				}
			},
			'setting.H': {
				'type': 'boolean',
				'default': true,
				policy: {
					name: 'PolicySettingH',
					category: PolicyCategory.Extensions,
					minimumVersion: '1.0.0',
					localization: { description: { key: '', value: '' } },
					value: policyData => policyData.managedSettings?.[COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY] === 'disable' || policyData.chat_preview_features_enabled === false ? false : undefined,
					managedSettings: {
						[COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: { type: 'string' },
					}
				}
			},
			'setting.I': {
				'type': 'boolean',
				'default': true,
				policy: {
					name: 'PolicySettingI',
					category: PolicyCategory.Extensions,
					minimumVersion: '1.0.0',
					localization: { description: { key: '', value: '' } },
					value: policyData => policyData.managedSettings?.[COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY] === 'disable'
						&& policyData.managedSettings?.[COPILOT_ENABLED_PLUGINS_KEY] !== undefined ? false : undefined,
					managedSettings: {
						[COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: { type: 'string' },
						[COPILOT_ENABLED_PLUGINS_KEY]: { type: 'string' },
					}
				}
			},
			'setting.J': {
				'type': 'boolean',
				'default': true,
				policy: {
					name: 'PolicySettingJ',
					category: PolicyCategory.Extensions,
					minimumVersion: '1.0.0',
					localization: { description: { key: '', value: '' } },
					value: managedSettingsDisabledValue,
				}
			}
		}
	};


	suiteSetup(() => Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration(policyConfigurationNode));
	suiteTeardown(() => Registry.as<IConfigurationRegistry>(Extensions.Configuration).deregisterConfigurations([policyConfigurationNode]));

	setup(async () => {
		const defaultConfiguration = disposables.add(new DefaultConfiguration(new NullLogService()));
		await defaultConfiguration.initialize();

		defaultAccountService = disposables.add(new DefaultAccountService(TestProductService));
		policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService));
		policyConfiguration = disposables.add(new PolicyConfiguration(defaultConfiguration, policyService, new NullLogService()));

	});

	async function assertDefaultBehavior(policyData: IPolicyData | undefined) {
		defaultAccountService.setDefaultAccountProvider(new DefaultAccountProvider(BASE_DEFAULT_ACCOUNT, policyData));
		await defaultAccountService.refresh();

		await policyConfiguration.initialize();

		{
			const A = policyService.getPolicyValue('PolicySettingA');
			const B = policyService.getPolicyValue('PolicySettingB');
			const C = policyService.getPolicyValue('PolicySettingC');
			const D = policyService.getPolicyValue('PolicySettingD');

			// No policy is set
			assert.strictEqual(A, undefined);
			assert.strictEqual(B, undefined);
			assert.strictEqual(C, undefined);
			assert.strictEqual(D, undefined);
		}

		{
			const B = policyConfiguration.configurationModel.getValue('setting.B');
			const C = policyConfiguration.configurationModel.getValue('setting.C');
			const D = policyConfiguration.configurationModel.getValue('setting.D');

			assert.strictEqual(B, undefined);
			assert.deepStrictEqual(C, undefined);
			assert.strictEqual(D, undefined);
		}
	}


	test('should initialize with default account', async () => {
		await assertDefaultBehavior(undefined);
	});

	test('should initialize with default account and preview features enabled', async () => {
		await assertDefaultBehavior({ chat_preview_features_enabled: true });
	});

	test('should initialize with default account and preview features disabled', async () => {
		const policyData: IPolicyData = { chat_preview_features_enabled: false };
		defaultAccountService.setDefaultAccountProvider(new DefaultAccountProvider(BASE_DEFAULT_ACCOUNT, policyData));
		await defaultAccountService.refresh();

		await policyConfiguration.initialize();
		const actualConfigurationModel = policyConfiguration.configurationModel;

		{
			const A = policyService.getPolicyValue('PolicySettingA');
			const B = policyService.getPolicyValue('PolicySettingB');
			const C = policyService.getPolicyValue('PolicySettingC');
			const D = policyService.getPolicyValue('PolicySettingD');

			assert.strictEqual(A, undefined); // Not tagged with chat preview tags
			assert.strictEqual(B, 'policyValueB');
			assert.strictEqual(C, JSON.stringify(['policyValueC1', 'policyValueC2']));
			assert.strictEqual(D, false);
			assert.strictEqual(policyService.getPolicyValueSource('PolicySettingD'), PolicyValueSource.Account);
		}

		{
			const B = actualConfigurationModel.getValue('setting.B');
			const C = actualConfigurationModel.getValue('setting.C');
			const D = actualConfigurationModel.getValue('setting.D');

			assert.strictEqual(B, 'policyValueB');
			assert.deepStrictEqual(C, ['policyValueC1', 'policyValueC2']);
			assert.strictEqual(D, false);
		}
	});

	test('should apply managed-settings policy data from default account', async () => {
		const policyData: IPolicyData = { managedSettings: { [COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: 'disable' } };
		defaultAccountService.setDefaultAccountProvider(new DefaultAccountProvider(BASE_DEFAULT_ACCOUNT, policyData));
		await defaultAccountService.refresh();

		await policyConfiguration.initialize();

		assert.deepStrictEqual({
			policy: policyService.getPolicyValue('PolicySettingF'),
			source: policyService.getPolicyValueSource('PolicySettingF'),
			configuration: policyConfiguration.configurationModel.getValue('setting.F'),
		}, {
			policy: false,
			source: PolicyValueSource.ServerManagedSettings,
			configuration: false,
		});
	});

	test('should apply managed-settings policy data from native managed-settings service', async () => {
		const nativeManagedSettingsService = disposables.add(new FakeNativeManagedSettingsService({ [COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: 'disable' }));
		policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, nativeManagedSettingsService));
		const defaultConfiguration = disposables.add(new DefaultConfiguration(new NullLogService()));
		await defaultConfiguration.initialize();
		policyConfiguration = disposables.add(new PolicyConfiguration(defaultConfiguration, policyService, new NullLogService()));

		defaultAccountService.setDefaultAccountProvider(new DefaultAccountProvider(BASE_DEFAULT_ACCOUNT, {}));
		await defaultAccountService.refresh();

		await policyConfiguration.initialize();

		assert.deepStrictEqual({
			policy: policyService.getPolicyValue('PolicySettingF'),
			source: policyService.getPolicyValueSource('PolicySettingF'),
			configuration: policyConfiguration.configurationModel.getValue('setting.F'),
			registeredManagedSettings: nativeManagedSettingsService.registeredManagedSettings,
		}, {
			policy: false,
			source: PolicyValueSource.NativeMdm,
			configuration: false,
			registeredManagedSettings: {
				[COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: { type: 'string' },
				[COPILOT_ENABLED_PLUGINS_KEY]: { type: 'string' },
				[COPILOT_TEMPORARY_DEFAULT_TO_LOCAL_HARNESS_KEY]: { type: 'boolean' },
			},
		});
	});

	test('managed settings: native MDM value wins over server for the same declared key', async () => {
		// Server says 'enable', native MDM says 'disable'. Native MDM is the authoritative
		// source when present, so the server value is ignored entirely and the gated policy IS
		// forced to `false`.
		const nativeManagedSettingsService = disposables.add(new FakeNativeManagedSettingsService({ [COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: 'disable' }));
		policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, nativeManagedSettingsService));
		const defaultConfiguration = disposables.add(new DefaultConfiguration(new NullLogService()));
		await defaultConfiguration.initialize();
		policyConfiguration = disposables.add(new PolicyConfiguration(defaultConfiguration, policyService, new NullLogService()));

		const policyData: IPolicyData = { managedSettings: { [COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: 'enable' } };
		defaultAccountService.setDefaultAccountProvider(new DefaultAccountProvider(BASE_DEFAULT_ACCOUNT, policyData));
		await defaultAccountService.refresh();

		await policyConfiguration.initialize();

		assert.strictEqual(policyService.getPolicyValue('PolicySettingF'), false);
		assert.strictEqual(policyService.getPolicyValueSource('PolicySettingF'), PolicyValueSource.NativeMdm);
	});

	test('managed settings: non-causal setting does not take attribution from account data', async () => {
		const nativeManagedSettingsService = disposables.add(new FakeNativeManagedSettingsService({ [COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: 'enable' }));
		policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, nativeManagedSettingsService));
		const defaultConfiguration = disposables.add(new DefaultConfiguration(new NullLogService()));
		await defaultConfiguration.initialize();
		policyConfiguration = disposables.add(new PolicyConfiguration(defaultConfiguration, policyService, new NullLogService()));

		defaultAccountService.setDefaultAccountProvider(new DefaultAccountProvider(BASE_DEFAULT_ACCOUNT, { chat_preview_features_enabled: false }));
		await defaultAccountService.refresh();
		await policyConfiguration.initialize();

		assert.deepStrictEqual({
			value: policyService.getPolicyValue('PolicySettingH'),
			source: policyService.getPolicyValueSource('PolicySettingH'),
		}, {
			value: false,
			source: PolicyValueSource.Account,
		});

		const change = Event.toPromise(policyService.onDidChange);
		nativeManagedSettingsService.setManagedSettings({ [COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: 'disable' });

		assert.deepStrictEqual({
			changed: await change,
			value: policyService.getPolicyValue('PolicySettingH'),
			source: policyService.getPolicyValueSource('PolicySettingH'),
		}, {
			changed: ['PolicySettingF'],
			value: false,
			source: PolicyValueSource.Account,
		});
	});

	test('managed settings: native MDM applies when the server provides no managed settings', async () => {
		// No server managed settings — native MDM is the authoritative source and forces the
		// gated policy to `false`.
		const nativeManagedSettingsService = disposables.add(new FakeNativeManagedSettingsService({ [COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: 'disable' }));
		policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, nativeManagedSettingsService));
		const defaultConfiguration = disposables.add(new DefaultConfiguration(new NullLogService()));
		await defaultConfiguration.initialize();
		policyConfiguration = disposables.add(new PolicyConfiguration(defaultConfiguration, policyService, new NullLogService()));

		defaultAccountService.setDefaultAccountProvider(new DefaultAccountProvider(BASE_DEFAULT_ACCOUNT, {}));
		await defaultAccountService.refresh();

		await policyConfiguration.initialize();

		assert.strictEqual(policyService.getPolicyValue('PolicySettingF'), false);
		assert.strictEqual(policyService.getPolicyValueSource('PolicySettingF'), PolicyValueSource.NativeMdm);
	});

	test('managed settings: three-channel precedence preserves the sandbox force-on exception', async () => {
		// All three channels provide the same key with different values.
		// Server says 'enable', MDM says 'disable', File says 'file-value'.
		// Native MDM should win.
		const fileManagedSettingsService = disposables.add(new FakeFileManagedSettingsService({ [COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: 'file-value', [COPILOT_SANDBOX_ENABLED_KEY]: true }));
		const nativeManagedSettingsService = disposables.add(new FakeNativeManagedSettingsService({ [COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: 'disable', [COPILOT_SANDBOX_ENABLED_KEY]: false }));
		policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, nativeManagedSettingsService, fileManagedSettingsService));
		const defaultConfiguration = disposables.add(new DefaultConfiguration(new NullLogService()));
		await defaultConfiguration.initialize();
		policyConfiguration = disposables.add(new PolicyConfiguration(defaultConfiguration, policyService, new NullLogService()));

		const policyData: IPolicyData = { managedSettings: { [COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: 'enable', [COPILOT_SANDBOX_ENABLED_KEY]: true } };
		defaultAccountService.setDefaultAccountProvider(new DefaultAccountProvider(BASE_DEFAULT_ACCOUNT, policyData));
		await defaultAccountService.refresh();

		await policyConfiguration.initialize();

		assert.deepStrictEqual({
			policy: policyService.getPolicyValue('PolicySettingF'),
			source: policyService.getPolicyValueSource('PolicySettingF'),
			sandbox: policyService.getManagedSettingValue(COPILOT_SANDBOX_ENABLED_KEY),
		}, {
			policy: false,
			source: PolicyValueSource.NativeMdm,
			sandbox: true,
		});
	});

	test('managed telemetry block replacement removes lower-source identity policy and withdrawal restores it', async () => {
		const key = COPILOT_OTEL_CAPTURE_IDENTITY_KEY;
		const file = disposables.add(new FakeFileManagedSettingsService(normalizeManagedSettings({ telemetry: { capture: { identity: true } } })));
		const native = disposables.add(new FakeNativeManagedSettingsService({}));
		policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, native, file));
		await policyService.updatePolicyDefinitions({
			TelemetryIdentity: { type: 'boolean', value: managedSettingValue(key), managedSettings: { [key]: { type: 'boolean' } } },
		});
		const initial = policyService.getPolicyValue('TelemetryIdentity');
		const replaced = Event.toPromise(policyService.onDidChange);
		native.setManagedSettings(normalizeManagedSettings({ telemetry: {} }));
		await replaced;
		const empty = policyService.getPolicyValue('TelemetryIdentity');
		const denied = Event.toPromise(policyService.onDidChange);
		native.setManagedSettings(normalizeManagedSettings({ telemetry: { capture: { identity: false } } }));
		await denied;
		const explicitFalse = policyService.getPolicyValue('TelemetryIdentity');
		const withdrawn = Event.toPromise(policyService.onDidChange);
		native.setManagedSettings({});
		await withdrawn;
		assert.deepStrictEqual({ initial, empty, explicitFalse, withdrawn: policyService.getPolicyValue('TelemetryIdentity') }, {
			initial: true, empty: undefined, explicitFalse: false, withdrawn: true,
		});
	});

	test('a managed default permission mode in the managed-settings file projects onto the default configuration policy', async () => {
		const raw = { model: 'auto', fusionTier: 'max', permissions: { disableBypassPermissionsMode: 'disable', disableAssistedPermissionsMode: false, defaultMode: 'assisted' } };
		const file = disposables.add(new FakeFileManagedSettingsService(normalizeManagedSettings(raw), raw));
		const native = disposables.add(new FakeNativeManagedSettingsService({}));
		policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, native, file));
		await policyService.updatePolicyDefinitions({
			ChatDefaultConfiguration: {
				type: 'string',
				value: managedDefaultConfigurationValue,
				managedSettings: {
					[COPILOT_DEFAULT_PERMISSIONS_MODE_KEY]: { type: 'string' },
					[COPILOT_DISABLE_ASSISTED_PERMISSIONS_MODE_KEY]: { type: 'boolean' },
					[COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: { type: 'string' },
				},
			},
		});
		assert.deepStrictEqual({
			value: policyService.getPolicyValue('ChatDefaultConfiguration'),
			source: policyService.getPolicyValueSource('ChatDefaultConfiguration'),
		}, {
			value: '{"approvals":"assisted"}',
			source: PolicyValueSource.FileManagedSettings,
		});
	});

	test('Auto defaults discard the previous account value while new policy is unresolved and when removed', async () => {
		const changed = disposables.add(new Emitter<IPolicyData | null>());
		const accountChanged = disposables.add(new Emitter<IDefaultAccount | null>());
		const provider = new class extends DefaultAccountProvider {
			override readonly onDidChangePolicyData = changed.event;
			override readonly onDidChangeDefaultAccount = accountChanged.event;
			override defaultAccount = BASE_DEFAULT_ACCOUNT;
			override policyData: IPolicyData | null = { managedSettings: { [COPILOT_AUTO_TIER_KEY]: 'intelligence' } };
		}(BASE_DEFAULT_ACCOUNT);
		defaultAccountService.setDefaultAccountProvider(provider);
		await defaultAccountService.refresh();
		policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService));
		await policyService.updatePolicyDefinitions({});
		const initial = policyService.getManagedSettingValue(COPILOT_AUTO_TIER_KEY);
		provider.defaultAccount = { ...BASE_DEFAULT_ACCOUNT, accountName: 'second-account', sessionId: 'second-session' };
		provider.policyData = null;
		accountChanged.fire(provider.defaultAccount);
		changed.fire(null);
		await defaultAccountService.refresh();
		await policyService.updatePolicyDefinitions({});
		const unresolved = policyService.getManagedSettingValue(COPILOT_AUTO_TIER_KEY);
		const loaded = Event.toPromise(policyService.onDidChangeManagedSettings);
		provider.policyData = { managedSettings: { [COPILOT_AUTO_TIER_KEY]: 'efficiency' } };
		changed.fire(provider.policyData);
		await loaded;
		const nextAccount = policyService.getManagedSettingValue(COPILOT_AUTO_TIER_KEY);
		const cleared = Event.toPromise(policyService.onDidChangeManagedSettings);
		provider.policyData = {};
		changed.fire(provider.policyData);
		await cleared;
		assert.deepStrictEqual({ initial, unresolved, nextAccount, removed: policyService.getManagedSettingValue(COPILOT_AUTO_TIER_KEY) }, {
			initial: 'intelligence', unresolved: undefined, nextAccount: 'efficiency', removed: undefined,
		});
	});

	test('managed sandbox policy refresh selects Agent Host Copilot despite device false and remembered local', async () => {
		const key = COPILOT_SANDBOX_ENABLED_KEY;
		const nativeManagedSettingsService = disposables.add(new FakeNativeManagedSettingsService({ [key]: false }));
		const policyDataChanged = disposables.add(new Emitter<IPolicyData | null>());
		const provider = new class extends DefaultAccountProvider {
			override readonly onDidChangePolicyData = policyDataChanged.event;
			override policyData: IPolicyData = { managedSettings: { [key]: false } };
		}(BASE_DEFAULT_ACCOUNT);
		defaultAccountService.setDefaultAccountProvider(provider);
		await defaultAccountService.refresh();

		policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, nativeManagedSettingsService));
		await policyService.updatePolicyDefinitions({ SandboxTest: { type: 'boolean' } });
		const configurationService = new TestConfigurationService();
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		const contextKeyService = disposables.add(new MockContextKeyService());
		const enablementService = disposables.add(new AgentHostEnablementService(true, configurationService, contextKeyService, policyService));
		const storageService = disposables.add(new TestStorageService());
		storeUserSelectedSessionType(storageService, localChatSessionType);
		const workspace = new TestContextService().getWorkspace();
		const chatSessionsService = {
			getChatSessionContribution: () => undefined,
			getAllChatSessionContributions: () => [],
		};
		const snapshot = () => {
			const enabled = enablementService.enabled.get();
			const managedSandboxEnforced = enablementService.managedSandboxEnforced.get();
			return {
				managedSandboxEnforced,
				computed: getComputedDefaultSessionType(configurationService, chatSessionsService, workspace, enabled, managedSandboxEnforced),
				remembered: getDefaultNewChatSessionType(configurationService, chatSessionsService, storageService, workspace, enabled, { currentSessionType: localChatSessionType }, managedSandboxEnforced),
			};
		};

		const before = snapshot();
		const enforced = Event.toPromise(policyService.onDidChangeManagedSettings);
		provider.policyData = { managedSettings: { [key]: true } };
		policyDataChanged.fire(provider.policyData);
		await enforced;
		const after = snapshot();

		const removed = Event.toPromise(policyService.onDidChangeManagedSettings);
		provider.policyData = {};
		policyDataChanged.fire(provider.policyData);
		await removed;

		assert.deepStrictEqual({ before, after, removed: snapshot() }, {
			before: { managedSandboxEnforced: false, computed: localChatSessionType, remembered: localChatSessionType },
			after: { managedSandboxEnforced: true, computed: SessionType.AgentHostCopilot, remembered: SessionType.AgentHostCopilot },
			removed: { managedSandboxEnforced: false, computed: localChatSessionType, remembered: localChatSessionType },
		});
	});

	for (const channel of ['nativeMdm', 'server', 'file'] as const) {
		test(`model-only defaults from ${channel} leave third-party harnesses available across refresh`, async () => {
			const native = disposables.add(new FakeNativeManagedSettingsService());
			const file = disposables.add(new FakeFileManagedSettingsService());
			const changed = disposables.add(new Emitter<IPolicyData | null>());
			const provider = new class extends DefaultAccountProvider {
				override readonly onDidChangePolicyData = changed.event;
				override policyData: IPolicyData = {};
			}(BASE_DEFAULT_ACCOUNT);
			defaultAccountService.setDefaultAccountProvider(provider);
			await defaultAccountService.refresh();
			policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, native, file));
			const definitions: Record<string, PolicyDefinition> = {
				...thirdPartyAgentPolicies(),
				DefaultModel: {
					type: 'string',
					value: managedModelValue(),
					managedSettings: { model: { type: 'string' }, 'permissions.model': { type: 'string' } },
				},
			};
			const defaults = { model: 'fusion', fusionTier: 'high', permissions: { model: 'fusion' } };
			const steps = [
				defaults,
				{ ...defaults, permissions: { ...defaults.permissions, disableBypassPermissionsMode: 'disable' } },
				defaults,
				{ ...defaults, permissions: { ...defaults.permissions, futureControl: {} } },
				defaults,
				{ ...defaults, vscode: { allowedHarnesses: [] } },
				{ ...defaults, vscode: { temporaryAllowLocalHarness: false } },
				defaults,
			];
			const results = [];
			for (const raw of steps) {
				const values = normalizeManagedSettings(raw);
				if (channel === 'nativeMdm') {
					native.setManagedSettings(values);
				} else if (channel === 'file') {
					file.setManagedSettings(values, raw);
				} else {
					provider.policyData = adaptManagedSettings(raw);
					changed.fire(provider.policyData);
				}
				await policyService.updatePolicyDefinitions({ ...definitions, ...thirdPartyAgentPolicies() });
				results.push({
					model: policyService.getPolicyValue('DefaultModel'),
					claude: policyService.getPolicyValue('Claude'), codex: policyService.getPolicyValue('Codex'),
					source: policyService.getPolicyValueSource('Codex'),
				});
			}
			const source = channel === 'nativeMdm' ? PolicyValueSource.NativeMdm : channel === 'file' ? PolicyValueSource.FileManagedSettings : PolicyValueSource.ServerManagedSettings;
			assert.deepStrictEqual(results, [false, true, false, true, false, true, true, false].map(blocked => ({
				model: 'auto', claude: blocked ? false : undefined, codex: blocked ? false : undefined, source: blocked ? source : undefined,
			})));
		});

		test(`strictKnownMarketplaces from ${channel} is available without a configuration policy`, async () => {
			const native = disposables.add(new FakeNativeManagedSettingsService());
			const file = disposables.add(new FakeFileManagedSettingsService());
			const changed = disposables.add(new Emitter<IPolicyData | null>());
			const provider = new class extends DefaultAccountProvider {
				override readonly onDidChangePolicyData = changed.event;
				override policyData: IPolicyData = {};
			}(BASE_DEFAULT_ACCOUNT);
			defaultAccountService.setDefaultAccountProvider(provider);
			await defaultAccountService.refresh();
			policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, native, file));
			await policyService.updatePolicyDefinitions({});
			const results = [];
			for (const strictKnownMarketplaces of [[{ source: 'github', repo: 'enterprise/catalog' }], [], undefined]) {
				const raw = { strictKnownMarketplaces };
				const update = Event.toPromise(policyService.onDidChangeManagedSettings);
				if (channel === 'nativeMdm') {
					native.setManagedSettings(normalizeManagedSettings(raw));
				} else if (channel === 'file') {
					file.setManagedSettings(normalizeManagedSettings(raw), raw);
				} else {
					provider.policyData = adaptManagedSettings(raw);
					changed.fire(provider.policyData);
				}
				await update;
				results.push(policyService.getManagedSettingValue('strictKnownMarketplaces'));
			}
			assert.deepStrictEqual(results, ['[{"source":"github","repo":"enterprise/catalog"}]', '[]', undefined]);
		});

		test(`temporary Local permission from ${channel} disables third-party harnesses across updates and removal`, async () => {
			const configuration = new TestConfigurationService();
			disposables.add(configuration.onDidChangeConfigurationEmitter);
			const native = disposables.add(new FakeNativeManagedSettingsService());
			const file = disposables.add(new FakeFileManagedSettingsService());
			const changed = disposables.add(new Emitter<IPolicyData | null>());
			const provider = new class extends DefaultAccountProvider {
				override readonly onDidChangePolicyData = changed.event;
				override policyData: IPolicyData = {};
			}(BASE_DEFAULT_ACCOUNT);
			defaultAccountService.setDefaultAccountProvider(provider);
			await defaultAccountService.refresh();
			policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, native, file));
			const definitions: Record<string, PolicyDefinition> = {
				...thirdPartyAgentPolicies(),
				Presence: { type: 'boolean', value: managedSettingsDisabledValue },
			};
			await policyService.updatePolicyDefinitions(definitions);
			const results = [];
			const valuesToTest = [undefined, false, true, 'false', 0, null, {}, [], { future: true }, undefined];
			for (const value of valuesToTest) {
				const raw = { vscode: { temporaryAllowLocalHarness: value } };
				const values = normalizeManagedSettings(raw);
				if (channel === 'nativeMdm') {
					native.setManagedSettings(values);
				} else if (channel === 'file') {
					file.setManagedSettings(values, raw);
				} else {
					provider.policyData = adaptManagedSettings(raw);
					changed.fire(provider.policyData);
				}
				await policyService.updatePolicyDefinitions({ ...definitions, ...thirdPartyAgentPolicies() });
				results.push({
					required: requiresCopilotAgentHost(policyService, configuration),
					permissions: hasManagedPermissionDenials(policyService),
					sandbox: policyService.getManagedSettingValue(COPILOT_SANDBOX_ENABLED_KEY),
					claude: policyService.getPolicyValue('Claude'),
					codex: policyService.getPolicyValue('Codex'),
					presence: policyService.getPolicyValue('Presence'),
					source: policyService.getPolicyValueSource('Claude'),
				});
			}
			assert.deepStrictEqual(results, valuesToTest.map(value => ({
				required: value === false, permissions: false, sandbox: undefined,
				claude: value === false ? false : undefined, codex: value === false ? false : undefined, presence: undefined,
				source: value === false ? channel === 'nativeMdm' ? PolicyValueSource.NativeMdm : channel === 'file' ? PolicyValueSource.FileManagedSettings : PolicyValueSource.ServerManagedSettings : undefined,
			})));
		});

		test(`temporary Local escape hatch projects from ${channel} and refreshes on false and removal`, async () => {
			const key = COPILOT_TEMPORARY_DEFAULT_TO_LOCAL_HARNESS_KEY;
			const configurationService = new TestConfigurationService();
			disposables.add(configurationService.onDidChangeConfigurationEmitter);
			const native = disposables.add(new FakeNativeManagedSettingsService());
			const file = disposables.add(new FakeFileManagedSettingsService());
			const changed = disposables.add(new Emitter<IPolicyData | null>());
			const provider = new class extends DefaultAccountProvider {
				override readonly onDidChangePolicyData = changed.event;
				override policyData: IPolicyData = {};
			}(BASE_DEFAULT_ACCOUNT);
			defaultAccountService.setDefaultAccountProvider(provider);
			await defaultAccountService.refresh();
			policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, native, file));
			const defaults = disposables.add(new DefaultConfiguration(logService));
			await defaults.initialize();
			policyConfiguration = disposables.add(new PolicyConfiguration(defaults, policyService, logService));
			await policyConfiguration.initialize();
			const results = [];
			for (const value of [true, false, undefined]) {
				const values = normalizeManagedSettings({
					vscode: { temporaryDefaultToLocalHarness: value },
					sandbox: { enabled: true },
					permissions: { allow: [] },
				});
				const updated = Event.toPromise(policyConfiguration.onDidChangeConfiguration);
				if (channel === 'nativeMdm') {
					native.setManagedSettings(values);
				} else if (channel === 'file') {
					file.setManagedSettings(values);
				} else {
					provider.policyData = { managedSettings: values };
					changed.fire(provider.policyData);
				}
				await updated;
				results.push({
					managed: policyService.getManagedSettingValue(key),
					policy: policyService.getPolicyValue('ChatTemporaryDefaultToLocalHarness'),
					projected: policyConfiguration.configurationModel.getValue(TemporaryDefaultToLocalHarnessSettingId),
					required: requiresCopilotAgentHost(policyService, configurationService),
					source: policyService.getPolicyValueSource('ChatTemporaryDefaultToLocalHarness'),
				});
			}
			const source = channel === 'nativeMdm' ? PolicyValueSource.NativeMdm : channel === 'file' ? PolicyValueSource.FileManagedSettings : PolicyValueSource.ServerManagedSettings;
			assert.deepStrictEqual({ results, watched: native.registeredManagedSettings[key] }, {
				results: [
					{ managed: true, policy: true, projected: true, required: false, source },
					{ managed: false, policy: false, projected: false, required: true, source },
					{ managed: undefined, policy: undefined, projected: undefined, required: true, source: undefined },
				],
				watched: { type: 'boolean' },
			});
		});

		test(`only permission denials require Agent Host across ${channel} refresh and removal without relaxing third-party governance`, async () => {
			const native = disposables.add(new FakeNativeManagedSettingsService());
			const file = disposables.add(new FakeFileManagedSettingsService());
			const changed = disposables.add(new Emitter<IPolicyData | null>());
			const provider = new class extends DefaultAccountProvider {
				override readonly onDidChangePolicyData = changed.event;
				override policyData: IPolicyData = {};
			}(BASE_DEFAULT_ACCOUNT);
			defaultAccountService.setDefaultAccountProvider(provider);
			await defaultAccountService.refresh();
			policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, native, file));
			const definitions: Record<string, PolicyDefinition> = {
				Claude: { type: 'boolean', value: thirdPartyAgentEnabledValue('claude') },
				Codex: { type: 'boolean', value: thirdPartyAgentEnabledValue('codex') },
			};
			await policyService.updatePolicyDefinitions(definitions);
			const results = [];
			const keys = [...COPILOT_PERMISSION_RULES_KEYS, 'permissions.defaultMode', 'permissions.disableBypassPermissionsMode', 'permissions.disableAssistedPermissionsMode', 'permissions.limitTo'];
			for (const key of keys) {
				for (const rules of ['["Shell"]', '[]', false, 'enable', undefined]) {
					const values = rules === undefined ? {} : { [key]: rules };
					if (channel === 'nativeMdm') {
						native.setManagedSettings(values);
					} else if (channel === 'file') {
						file.setManagedSettings(values);
					} else {
						provider.policyData = { managedSettings: values };
						changed.fire(provider.policyData);
					}
					await policyService.updatePolicyDefinitions(definitions);
					results.push({
						required: hasManagedPermissionDenials(policyService),
						sandbox: policyService.getManagedSettingValue(COPILOT_SANDBOX_ENABLED_KEY),
						claude: policyService.getPolicyValue('Claude'), codex: policyService.getPolicyValue('Codex'),
					});
				}
			}
			assert.deepStrictEqual(results, keys.flatMap(key => [
				{ required: key === 'permissions.deny', sandbox: undefined, claude: false, codex: false },
				{ required: false, sandbox: undefined, claude: false, codex: false },
				{ required: key === 'permissions.deny', sandbox: undefined, claude: false, codex: false },
				{ required: key === 'permissions.deny', sandbox: undefined, claude: false, codex: false },
				{ required: false, sandbox: undefined, claude: undefined, codex: undefined },
			]));
		});
	}

	test('allowing Local preserves other governance and winning-source attribution', async () => {
		const key = COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY;
		const native = disposables.add(new FakeNativeManagedSettingsService());
		const file = disposables.add(new FakeFileManagedSettingsService());
		const changed = disposables.add(new Emitter<IPolicyData | null>());
		const provider = new class extends DefaultAccountProvider {
			override readonly onDidChangePolicyData = changed.event;
			override policyData: IPolicyData = {};
		}(BASE_DEFAULT_ACCOUNT);
		defaultAccountService.setDefaultAccountProvider(provider);
		await defaultAccountService.refresh();
		policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, native, file));
		const definitions: Record<string, PolicyDefinition> = {
			...thirdPartyAgentPolicies(),
			Presence: { type: 'boolean', value: managedSettingsDisabledValue },
		};
		const configuration = new TestConfigurationService();
		disposables.add(configuration.onDidChangeConfigurationEmitter);
		const otherSettings: RawManagedSettingsData[] = [
			{},
			{ sandbox: { enabled: false } },
			{ permissions: { allow: [] } },
			{ vscode: { temporaryDefaultToLocalHarness: false } },
			{ futureControl: {} },
		];
		const results = [];
		for (const channel of ['nativeMdm', 'server', 'file'] as const) {
			for (const other of otherSettings) {
				const snapshots = [];
				for (const includeInactiveControl of [false, true]) {
					const values = { ...other, ...(includeInactiveControl ? { [key]: true } : {}) };
					native.setManagedSettings(channel === 'nativeMdm' ? normalizeManagedSettings(values) : {});
					file.setManagedSettings(channel === 'file' ? normalizeManagedSettings(values) : {}, channel === 'file' ? values : {});
					provider.policyData = channel === 'server' ? adaptManagedSettings(values) : {};
					changed.fire(provider.policyData);
					await policyService.updatePolicyDefinitions({ ...definitions, ...thirdPartyAgentPolicies() });
					snapshots.push({
						required: requiresCopilotAgentHost(policyService, configuration),
						claude: policyService.getPolicyValue('Claude'), codex: policyService.getPolicyValue('Codex'),
						presence: policyService.getPolicyValue('Presence'),
						source: policyService.getPolicyValueSource('Claude'),
					});
				}
				results.push({ channel, other, before: snapshots[0], after: snapshots[1] });
			}
		}
		assert.deepStrictEqual(results.map(({ channel, other, after }) => ({ channel, other, state: after })),
			results.map(({ channel, other, before }) => ({ channel, other, state: before })));
	});

	test('temporary Local permission disables third-party harnesses only at the effective false value', async () => {
		const key = COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY;
		const native = disposables.add(new FakeNativeManagedSettingsService());
		const file = disposables.add(new FakeFileManagedSettingsService());
		const changed = disposables.add(new Emitter<IPolicyData | null>());
		const provider = new class extends DefaultAccountProvider {
			override readonly onDidChangePolicyData = changed.event;
			override policyData: IPolicyData = {};
		}(BASE_DEFAULT_ACCOUNT);
		defaultAccountService.setDefaultAccountProvider(provider);
		await defaultAccountService.refresh();
		policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, native, file));
		const definitions: Record<string, PolicyDefinition> = {
			...thirdPartyAgentPolicies(),
			Presence: { type: 'boolean', value: managedSettingsDisabledValue },
		};
		const results = [];
		const values: readonly (readonly (boolean | undefined)[])[] = [
			[false, true, true],
			[undefined, true, true],
			[true, false, false],
			[undefined, false, false],
			[undefined, true, false],
			[undefined, undefined, false],
			[undefined, undefined, undefined],
		];
		for (const [nativeValue, serverValue, fileValue] of values) {
			native.setManagedSettings(nativeValue === undefined ? {} : { [key]: nativeValue });
			file.setManagedSettings(fileValue === undefined ? {} : { [key]: fileValue });
			provider.policyData = adaptManagedSettings(serverValue === undefined ? {} : { [key]: serverValue });
			changed.fire(provider.policyData);
			await policyService.updatePolicyDefinitions({ ...definitions, ...thirdPartyAgentPolicies() });
			results.push({
				effective: policyService.getManagedSettingValue(key),
				claude: policyService.getPolicyValue('Claude'), codex: policyService.getPolicyValue('Codex'),
				presence: policyService.getPolicyValue('Presence'),
				source: policyService.getPolicyValueSource('Claude'),
			});
		}
		assert.deepStrictEqual(results, [
			{ effective: false, claude: false, codex: false, presence: undefined, source: PolicyValueSource.NativeMdm },
			{ effective: true, claude: undefined, codex: undefined, presence: undefined, source: undefined },
			{ effective: true, claude: undefined, codex: undefined, presence: undefined, source: undefined },
			{ effective: false, claude: false, codex: false, presence: undefined, source: PolicyValueSource.ServerManagedSettings },
			{ effective: true, claude: undefined, codex: undefined, presence: undefined, source: undefined },
			{ effective: false, claude: false, codex: false, presence: undefined, source: PolicyValueSource.FileManagedSettings },
			{ effective: undefined, claude: undefined, codex: undefined, presence: undefined, source: undefined },
		]);
	});

	test('allowed harnesses resolve as one list by channel precedence across refresh and removal', async () => {
		const key = COPILOT_ALLOWED_HARNESSES_KEY;
		const warnings: string[] = [];
		const logger = new class extends NullLogService {
			override warn(message: string): void {
				warnings.push(message);
			}
		}();
		const native = disposables.add(new FakeNativeManagedSettingsService());
		const file = disposables.add(new FakeFileManagedSettingsService());
		const changed = disposables.add(new Emitter<IPolicyData | null>());
		const provider = new class extends DefaultAccountProvider {
			override readonly onDidChangePolicyData = changed.event;
			override policyData: IPolicyData = {};
		}(BASE_DEFAULT_ACCOUNT);
		defaultAccountService.setDefaultAccountProvider(provider);
		await defaultAccountService.refresh();
		policyService = disposables.add(new AccountPolicyService(logger, defaultAccountService, undefined, native, file));
		const definitions: Record<string, PolicyDefinition> = {
			...thirdPartyAgentPolicies(),
			Presence: { type: 'boolean', value: managedSettingsDisabledValue },
		};
		const list = (allowedHarnesses: unknown): RawManagedSettingsData => allowedHarnesses === undefined ? {} : { vscode: { allowedHarnesses } };
		const steps: readonly { native?: unknown; server?: unknown; file?: unknown; governed: boolean }[] = [
			{ governed: true },
			{ file: ['claude'], governed: true },
			{ server: ['codex'], file: ['claude'], governed: true },
			{ native: [], server: ['codex'], file: ['claude'], governed: true },
			{ native: 'private-value', server: ['codex'], file: ['claude'], governed: true },
			{ native: ['private-value', 'codex'], file: ['claude'], governed: true },
			{ server: ['claude', 'codex'], governed: true },
			{ server: ['claude'], governed: false },
			{ governed: false },
		];
		const results = [];
		for (const step of steps) {
			const fileSettings = list(step.file);
			native.setManagedSettings(normalizeManagedSettings(list(step.native)));
			file.setManagedSettings(normalizeManagedSettings(fileSettings), fileSettings);
			provider.policyData = adaptManagedSettings({ ...list(step.server), ...(step.governed ? { permissions: { allow: [] } } : {}) });
			changed.fire(provider.policyData);
			await policyService.updatePolicyDefinitions({ ...definitions, ...thirdPartyAgentPolicies() });
			results.push({
				effective: policyService.getManagedSettingValue(key),
				claude: policyService.getPolicyValue('Claude'), codex: policyService.getPolicyValue('Codex'),
				presence: policyService.getPolicyValue('Presence'),
			});
		}
		assert.deepStrictEqual({ results, warnings, watched: native.registeredManagedSettings[key] }, {
			results: [
				{ effective: undefined, claude: false, codex: false, presence: false },
				{ effective: '["claude"]', claude: undefined, codex: false, presence: false },
				{ effective: '["codex"]', claude: false, codex: undefined, presence: false },
				{ effective: '[]', claude: false, codex: false, presence: false },
				{ effective: '"private-value"', claude: false, codex: false, presence: false },
				{ effective: '["private-value","codex"]', claude: false, codex: undefined, presence: false },
				{ effective: '["claude","codex"]', claude: undefined, codex: undefined, presence: false },
				{ effective: '["claude"]', claude: undefined, codex: false, presence: undefined },
				{ effective: undefined, claude: undefined, codex: undefined, presence: undefined },
			],
			warnings: [
				'[AccountPolicy] Invalid managed setting "vscode.allowedHarnesses": expected an array of "claude" or "codex". It permits no third-party harness.',
				'[AccountPolicy] Ignoring entries of managed setting "vscode.allowedHarnesses" other than "claude" or "codex".',
			],
			watched: { type: 'string' },
		});
	});

	for (const channel of ['nativeMdm', 'file'] as const) {
		test(`temporary Local permission from ${channel} disables third-party harnesses without an account`, async () => {
			const key = COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY;
			const native = disposables.add(new FakeNativeManagedSettingsService(channel === 'nativeMdm' ? { [key]: false } : {}));
			const file = disposables.add(new FakeFileManagedSettingsService(channel === 'file' ? { [key]: false } : {}));
			policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, native, file));
			await policyService.updatePolicyDefinitions(thirdPartyAgentPolicies());
			assert.deepStrictEqual({
				claude: policyService.getPolicyValue('Claude'),
				codex: policyService.getPolicyValue('Codex'),
				source: policyService.getPolicyValueSource('Claude'),
			}, {
				claude: false, codex: false,
				source: channel === 'nativeMdm' ? PolicyValueSource.NativeMdm : PolicyValueSource.FileManagedSettings,
			});
		});
	}

	test('Local-only permission preserves unrepresentable server governance', async () => {
		const key = COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY;
		const native = disposables.add(new FakeNativeManagedSettingsService({ [key]: false }));
		defaultAccountService.setDefaultAccountProvider(new DefaultAccountProvider(BASE_DEFAULT_ACCOUNT,
			adaptManagedSettings({ vscode: { temporaryAllowLocalHarness: true }, futureControl: {} })));
		await defaultAccountService.refresh();
		policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, native));
		await policyService.updatePolicyDefinitions(thirdPartyAgentPolicies());
		assert.deepStrictEqual({
			effective: policyService.getManagedSettingValue(key),
			claude: policyService.getPolicyValue('Claude'),
			source: policyService.getPolicyValueSource('Claude'),
		}, { effective: false, claude: false, source: PolicyValueSource.ServerManagedSettings });
	});

	test('managed settings: file-based settings apply when server and MDM are empty', async () => {
		// Only the file channel provides a value — it should be used.
		const fileManagedSettingsService = disposables.add(new FakeFileManagedSettingsService({ [COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: 'disable' }));
		const nativeManagedSettingsService = disposables.add(new FakeNativeManagedSettingsService({}));
		policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, nativeManagedSettingsService, fileManagedSettingsService));
		const defaultConfiguration = disposables.add(new DefaultConfiguration(new NullLogService()));
		await defaultConfiguration.initialize();
		policyConfiguration = disposables.add(new PolicyConfiguration(defaultConfiguration, policyService, new NullLogService()));

		defaultAccountService.setDefaultAccountProvider(new DefaultAccountProvider(BASE_DEFAULT_ACCOUNT, {}));
		await defaultAccountService.refresh();

		await policyConfiguration.initialize();

		// File value 'disable' applies — policy is forced to false
		assert.strictEqual(policyService.getPolicyValue('PolicySettingF'), false);
		assert.strictEqual(policyService.getPolicyValueSource('PolicySettingF'), PolicyValueSource.FileManagedSettings);
	});

	test('managed settings: per-key precedence merges across channels — different keys win from different channels', async () => {
		// Native MDM supplies only the disableBypass key; the file supplies only the enabledPlugins
		// key. Neither overrides the other, so BOTH reach policy evaluation: setting F resolves from
		// native MDM and setting G resolves from the file. This is the per-key fill-down behavior.
		const enabledPluginsJson = '{"assign-issue@skills":true}';
		const fileManagedSettingsService = disposables.add(new FakeFileManagedSettingsService({ [COPILOT_ENABLED_PLUGINS_KEY]: enabledPluginsJson }));
		const nativeManagedSettingsService = disposables.add(new FakeNativeManagedSettingsService({ [COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: 'disable' }));
		policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, nativeManagedSettingsService, fileManagedSettingsService));
		const defaultConfiguration = disposables.add(new DefaultConfiguration(new NullLogService()));
		await defaultConfiguration.initialize();
		policyConfiguration = disposables.add(new PolicyConfiguration(defaultConfiguration, policyService, new NullLogService()));

		defaultAccountService.setDefaultAccountProvider(new DefaultAccountProvider(BASE_DEFAULT_ACCOUNT, {}));
		await defaultAccountService.refresh();

		await policyConfiguration.initialize();

		assert.deepStrictEqual({
			settingF: policyConfiguration.configurationModel.getValue('setting.F'),
			settingG: policyConfiguration.configurationModel.getValue('setting.G'),
			sourceF: policyService.getPolicyValueSource('PolicySettingF'),
			sourceG: policyService.getPolicyValueSource('PolicySettingG'),
		}, {
			settingF: false,
			settingG: { 'assign-issue@skills': true },
			sourceF: PolicyValueSource.NativeMdm,
			sourceG: PolicyValueSource.FileManagedSettings,
		});
	});

	test('managed settings: attributes policies caused by multiple channels as mixed', async () => {
		const enabledPluginsJson = '{"assign-issue@skills":true}';
		const fileManagedSettingsService = disposables.add(new FakeFileManagedSettingsService({ [COPILOT_ENABLED_PLUGINS_KEY]: enabledPluginsJson }));
		const nativeManagedSettingsService = disposables.add(new FakeNativeManagedSettingsService({ [COPILOT_DISABLE_BYPASS_PERMISSIONS_MODE_KEY]: 'disable' }));
		policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, nativeManagedSettingsService, fileManagedSettingsService));
		const defaultConfiguration = disposables.add(new DefaultConfiguration(new NullLogService()));
		await defaultConfiguration.initialize();
		policyConfiguration = disposables.add(new PolicyConfiguration(defaultConfiguration, policyService, new NullLogService()));

		defaultAccountService.setDefaultAccountProvider(new DefaultAccountProvider(BASE_DEFAULT_ACCOUNT, {}));
		await defaultAccountService.refresh();
		await policyConfiguration.initialize();

		assert.deepStrictEqual({
			value: policyService.getPolicyValue('PolicySettingI'),
			source: policyService.getPolicyValueSource('PolicySettingI'),
		}, {
			value: false,
			source: PolicyValueSource.MixedManagedSettings,
		});
	});

	test('managed settings: raw permission rules disable presence-gated settings', async () => {
		const fileManagedSettingsService = disposables.add(new FakeFileManagedSettingsService({}, { permissions: { deny: ['Shell'] } }));
		policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, undefined, fileManagedSettingsService));
		const defaultConfiguration = disposables.add(new DefaultConfiguration(new NullLogService()));
		await defaultConfiguration.initialize();
		policyConfiguration = disposables.add(new PolicyConfiguration(defaultConfiguration, policyService, new NullLogService()));

		defaultAccountService.setDefaultAccountProvider(new DefaultAccountProvider(BASE_DEFAULT_ACCOUNT, {}));
		await defaultAccountService.refresh();
		await policyConfiguration.initialize();

		assert.deepStrictEqual({
			setting: policyConfiguration.configurationModel.getValue('setting.J'),
			value: policyService.getPolicyValue('PolicySettingJ'),
			source: policyService.getPolicyValueSource('PolicySettingJ'),
		}, {
			setting: false,
			value: false,
			source: PolicyValueSource.FileManagedSettings,
		});
	});

	test('managed settings: removing raw permission rules releases presence-gated settings', async () => {
		const fileManagedSettingsService = disposables.add(new FakeFileManagedSettingsService({}, { permissions: { deny: ['Shell'] } }));
		policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService, undefined, undefined, fileManagedSettingsService));
		const defaultConfiguration = disposables.add(new DefaultConfiguration(new NullLogService()));
		await defaultConfiguration.initialize();
		policyConfiguration = disposables.add(new PolicyConfiguration(defaultConfiguration, policyService, new NullLogService()));

		defaultAccountService.setDefaultAccountProvider(new DefaultAccountProvider(BASE_DEFAULT_ACCOUNT, {}));
		await defaultAccountService.refresh();
		await policyConfiguration.initialize();

		const change = Event.toPromise(policyService.onDidChange);
		fileManagedSettingsService.setManagedSettings({}, {});
		assert.deepStrictEqual({
			changed: await change,
			setting: policyConfiguration.configurationModel.getValue('setting.J'),
			value: policyService.getPolicyValue('PolicySettingJ'),
		}, {
			changed: ['PolicySettingJ'],
			setting: undefined,
			value: undefined,
		});
	});

	test('managed settings: sandbox settings disable presence-gated settings even when false', async () => {
		defaultAccountService.setDefaultAccountProvider(new DefaultAccountProvider(BASE_DEFAULT_ACCOUNT, {
			managedSettings: { [COPILOT_SANDBOX_ENABLED_KEY]: false },
		}));
		await defaultAccountService.refresh();
		await policyConfiguration.initialize();

		assert.deepStrictEqual({
			setting: policyConfiguration.configurationModel.getValue('setting.J'),
			value: policyService.getPolicyValue('PolicySettingJ'),
			source: policyService.getPolicyValueSource('PolicySettingJ'),
		}, {
			setting: false,
			value: false,
			source: PolicyValueSource.ServerManagedSettings,
		});
	});

	test('managed settings: raw server settings disable presence-gated settings', async () => {
		defaultAccountService.setDefaultAccountProvider(new DefaultAccountProvider(BASE_DEFAULT_ACCOUNT, {
			managedSettings: {},
			managedSettingsActive: true,
		}));
		await defaultAccountService.refresh();
		await policyConfiguration.initialize();

		assert.deepStrictEqual({
			setting: policyConfiguration.configurationModel.getValue('setting.J'),
			value: policyService.getPolicyValue('PolicySettingJ'),
			source: policyService.getPolicyValueSource('PolicySettingJ'),
		}, {
			setting: false,
			value: false,
			source: PolicyValueSource.ServerManagedSettings,
		});
	});

	test('managed settings: an ungoverned account leaves presence-gated settings alone', async () => {
		defaultAccountService.setDefaultAccountProvider(new DefaultAccountProvider(BASE_DEFAULT_ACCOUNT, { chat_preview_features_enabled: true }));
		await defaultAccountService.refresh();
		await policyConfiguration.initialize();

		assert.deepStrictEqual({
			setting: policyConfiguration.configurationModel.getValue('setting.J'),
			value: policyService.getPolicyValue('PolicySettingJ'),
		}, {
			setting: undefined,
			value: undefined,
		});
	});

	test('managed settings: an object-typed setting resolves identically from server and native MDM JSON strings', async () => {
		// Structured-setting invariant: whether the canonical JSON string arrives via the server
		// account policy bag or via native MDM, PolicyConfiguration must parse it back into the
		// SAME typed object for an `object`-typed setting. The only difference is the source.
		const json = '{"assign-issue@skills":true,"other@acme":false}';
		const expected = { 'assign-issue@skills': true, 'other@acme': false };

		const resolveEnabledPlugins = async (source: { server?: string; mdm?: string }): Promise<unknown> => {
			const accountService = disposables.add(new DefaultAccountService(TestProductService));
			const nativeManagedSettingsService = disposables.add(new FakeNativeManagedSettingsService(
				source.mdm !== undefined ? { [COPILOT_ENABLED_PLUGINS_KEY]: source.mdm } : {},
			));
			const svc = disposables.add(new AccountPolicyService(logService, accountService, undefined, nativeManagedSettingsService));
			const defaultConfiguration = disposables.add(new DefaultConfiguration(new NullLogService()));
			await defaultConfiguration.initialize();
			const config = disposables.add(new PolicyConfiguration(defaultConfiguration, svc, new NullLogService()));

			const policyData: IPolicyData = source.server !== undefined
				? { managedSettings: { [COPILOT_ENABLED_PLUGINS_KEY]: source.server } }
				: {};
			accountService.setDefaultAccountProvider(new DefaultAccountProvider(BASE_DEFAULT_ACCOUNT, policyData));
			await accountService.refresh();
			await config.initialize();
			return config.configurationModel.getValue('setting.G');
		};

		const serverConfig = await resolveEnabledPlugins({ server: json });
		const mdmConfig = await resolveEnabledPlugins({ mdm: json });

		assert.deepStrictEqual({ serverConfig, mdmConfig }, { serverConfig: expected, mdmConfig: expected });
	});

	// ---------------------------------------------------------------------
	// "Require Approved Account" gate
	// ---------------------------------------------------------------------

	const APPROVED_ORG_ACCOUNT: IDefaultAccount = {
		...BASE_DEFAULT_ACCOUNT,
		entitlementsData: {
			access_type_sku: 'sku',
			chat_enabled: true,
			assigned_date: '',
			can_signup_for_limited: false,
			copilot_plan: 'pro',
			organization_login_list: ['ApprovedOrg'],
			analytics_tracking_id: '',
		},
	};

	const UNAPPROVED_ORG_ACCOUNT: IDefaultAccount = {
		...BASE_DEFAULT_ACCOUNT,
		entitlementsData: {
			access_type_sku: 'sku',
			chat_enabled: true,
			assigned_date: '',
			can_signup_for_limited: false,
			copilot_plan: 'pro',
			organization_login_list: ['SomeOtherOrg'],
			analytics_tracking_id: '',
		},
	};

	class FakeManagedPolicyService extends AbstractPolicyService implements IPolicyService {
		private readonly fakePolicies = new Map<string, PolicyValue>();

		setPolicy(name: string, value: PolicyValue | undefined): void {
			if (value === undefined) {
				if (this.fakePolicies.delete(name)) {
					this._onDidChange.fire([name]);
				}
			} else {
				this.fakePolicies.set(name, value);
				this._onDidChange.fire([name]);
			}
		}

		override getPolicyValue(name: string): PolicyValue | undefined {
			return this.fakePolicies.get(name);
		}

		protected async _updatePolicyDefinitions(): Promise<void> { /* no-op */ }
	}

	class FakeNativeManagedSettingsService implements INativeManagedSettingsService {
		readonly _serviceBrand: undefined;
		private readonly _onDidChangeManagedSettings = new Emitter<ManagedSettingsData>();
		readonly onDidChangeManagedSettings = this._onDidChangeManagedSettings.event;
		registeredManagedSettings: Record<string, { type: 'string' | 'number' | 'boolean' }> = {};

		constructor(public managedSettings: ManagedSettingsData = {}) { }

		async initialize(): Promise<ManagedSettingsData> {
			return this.managedSettings;
		}

		async updatePolicyDefinitions(policyDefinitions: Record<string, PolicyDefinition>): Promise<ManagedSettingsData> {
			this.registeredManagedSettings = {};
			for (const policyName in policyDefinitions) {
				const managedSettings = policyDefinitions[policyName].managedSettings;
				if (managedSettings) {
					for (const key in managedSettings) {
						this.registeredManagedSettings[key] = managedSettings[key];
					}
				}
			}
			return this.managedSettings;
		}

		setManagedSettings(managedSettings: ManagedSettingsData): void {
			this.managedSettings = managedSettings;
			this._onDidChangeManagedSettings.fire(this.managedSettings);
		}

		dispose(): void {
			this._onDidChangeManagedSettings.dispose();
		}
	}

	class FakeFileManagedSettingsService extends Disposable implements IFileManagedSettingsService {
		readonly _serviceBrand: undefined;
		private readonly _onDidChangeRawManagedSettings = this._register(new Emitter<RawManagedSettingsData>());
		readonly onDidChangeRawManagedSettings = this._onDidChangeRawManagedSettings.event;
		readonly onDidChangeManagedSettings = Event.None;

		constructor(
			public managedSettings: ManagedSettingsData = {},
			public rawManagedSettings: RawManagedSettingsData = managedSettings,
		) {
			super();
		}

		async initialize(): Promise<ManagedSettingsData> { return this.managedSettings; }

		setManagedSettings(managedSettings: ManagedSettingsData, rawManagedSettings: RawManagedSettingsData = managedSettings): void {
			this.managedSettings = managedSettings;
			this.rawManagedSettings = rawManagedSettings;
			this._onDidChangeRawManagedSettings.fire(this.rawManagedSettings);
		}
	}

	async function setupGate(opts: {
		approvedOrgs?: string[] | string;
		account?: IDefaultAccount | null;
		policyData?: IPolicyData | null;
		managedSettingsFreshness?: IManagedSettingsFreshness;
	}): Promise<{ policyService: AccountPolicyService; managed: FakeManagedPolicyService }> {
		const managed = disposables.add(new FakeManagedPolicyService());
		if (opts.approvedOrgs !== undefined) {
			// Mirror how the platform delivers array-typed policy values to AbstractPolicyService:
			// as a JSON-stringified array. Tests can pass a raw string to exercise edge cases.
			const value = typeof opts.approvedOrgs === 'string' ? opts.approvedOrgs : JSON.stringify(opts.approvedOrgs);
			managed.setPolicy(APPROVED_ACCOUNT_ORGANIZATIONS_POLICY_NAME, value);
		}

		const accountService = disposables.add(new DefaultAccountService(TestProductService));
		if (opts.account !== null && opts.account !== undefined) {
			const policyData = opts.policyData === undefined ? {} : opts.policyData;
			accountService.setDefaultAccountProvider(new DefaultAccountProvider(opts.account, policyData, opts.managedSettingsFreshness));
			await accountService.refresh();
		}

		const service = disposables.add(new AccountPolicyService(logService, accountService, managed));
		const defaultConfiguration = disposables.add(new DefaultConfiguration(new NullLogService()));
		await defaultConfiguration.initialize();
		const config = disposables.add(new PolicyConfiguration(defaultConfiguration, service, new NullLogService()));
		await config.initialize();
		return { policyService: service, managed };
	}

	for (const scenario of ['pending', 'unresolved', 'inactive', 'signedOut'] as const) {
		test(`policy settlement waits for gate initialization: ${scenario}`, async () => {
			const accountInitialized = new DeferredPromise<IDefaultAccount | null>();
			const gateUpdateStarted = new DeferredPromise<void>();
			const gateUpdateCompleted = new DeferredPromise<ManagedSettingsData>();
			const freshnessChanged = disposables.add(new Emitter<IManagedSettingsFreshness>());
			const policyDataChanged = disposables.add(new Emitter<IPolicyData | null>());
			const provider = new class extends DefaultAccountProvider {
				override readonly onDidChangeManagedSettingsFreshness = freshnessChanged.event;
				override readonly onDidChangePolicyData = policyDataChanged.event;
				override managedSettingsFreshness = MANAGED_SETTINGS_FRESHNESS_NOT_REQUIRED;
				override policyData: IPolicyData | null = null;
				override refresh() { return accountInitialized.p; }
			}(BASE_DEFAULT_ACCOUNT);
			const accountService = disposables.add(new DefaultAccountService(TestProductService));
			accountService.setDefaultAccountProvider(provider);
			const managed = disposables.add(new FakeManagedPolicyService());
			if (scenario === 'unresolved' || scenario === 'signedOut') {
				managed.setPolicy(APPROVED_ACCOUNT_ORGANIZATIONS_POLICY_NAME, '["*"]');
			}
			const native = disposables.add(new class extends FakeNativeManagedSettingsService {
				holdUpdate = false;
				override async updatePolicyDefinitions(definitions: Record<string, PolicyDefinition>): Promise<ManagedSettingsData> {
					if (this.holdUpdate) {
						await gateUpdateStarted.complete();
						return gateUpdateCompleted.p;
					}
					return super.updatePolicyDefinitions(definitions);
				}
			}());
			const service = disposables.add(new AccountPolicyService(logService, accountService, managed, native));
			await service.updatePolicyDefinitions({
				enabled: { type: 'boolean', restrictedValue: false, managedSettings: { enabled: { type: 'boolean' } } },
				exporterType: { type: 'string', restrictedValue: '' },
			});
			const initialGate = service.gateInfo;
			let gateChanges = 0;
			disposables.add(service.onDidChangeGateInfo(() => gateChanges++));
			native.holdUpdate = true;
			let settled = false;
			const waiting = whenAccountPolicySettled(service).then(() => { settled = true; });
			if (scenario === 'pending') {
				provider.managedSettingsFreshness = { state: ManagedSettingsFreshnessState.Pending, source: 'server' };
			}
			await accountInitialized.complete(scenario === 'signedOut' ? null : BASE_DEFAULT_ACCOUNT);
			await gateUpdateStarted.p;
			await timeout(0);
			assert.deepStrictEqual({ settled, gate: service.gateInfo }, { settled: false, gate: initialGate });

			native.holdUpdate = false;
			if (scenario === 'inactive') {
				native.setManagedSettings({});
				await timeout(0);
				assert.strictEqual(settled, false, 'an overlapping update must not complete gate initialization');
			}
			await gateUpdateCompleted.complete({});
			if (scenario === 'pending' || scenario === 'unresolved') {
				await timeout(0);
				assert.strictEqual(settled, false);
				let policyChanges = 0;
				disposables.add(service.onDidChange(() => policyChanges++));
				if (scenario === 'pending') {
					provider.managedSettingsFreshness = {
						state: ManagedSettingsFreshnessState.Blocked, source: 'server',
						failure: ManagedSettingsFreshnessFailure.Network, lastAttemptAt: 42,
					};
					freshnessChanged.fire(provider.managedSettingsFreshness);
				} else {
					provider.policyData = {};
					policyDataChanged.fire(provider.policyData);
				}
				await waiting;
				assert.deepStrictEqual({
					settled, policyChanges,
					values: [service.getPolicyValue('enabled'), service.getPolicyValue('exporterType')],
				}, {
					settled: true, policyChanges: 0,
					values: scenario === 'pending' ? [false, ''] : [undefined, undefined],
				});
			} else {
				await waiting;
				assert.deepStrictEqual({ settled, gateChanges, gate: service.gateInfo }, { settled: true, gateChanges: 0, gate: initialGate });
			}
		});
	}

	for (const failingService of ['account', 'managedSettings'] as const) {
		test(`policy settlement propagates and logs ${failingService} initialization failures`, async () => {
			const failure = new Error(`${failingService} unavailable`);
			const loggedErrors: { message: string | Error; error?: Error }[] = [];
			const logger = new class extends NullLogService {
				override error(message: string | Error, error?: Error): void {
					loggedErrors.push({ message, error });
				}
			}();
			const accountInitialized = new DeferredPromise<IDefaultAccount | null>();
			const accountService = disposables.add(new class extends DefaultAccountService {
				override async getDefaultAccount(): Promise<IDefaultAccount | null> {
					const account = await super.getDefaultAccount();
					if (failingService === 'account') {
						throw failure;
					}
					return account;
				}
			}(TestProductService));
			accountService.setDefaultAccountProvider(new class extends DefaultAccountProvider {
				override refresh() { return accountInitialized.p; }
			}(BASE_DEFAULT_ACCOUNT, null));
			const native = disposables.add(new class extends FakeNativeManagedSettingsService {
				failUpdate = false;
				override async updatePolicyDefinitions(definitions: Record<string, PolicyDefinition>): Promise<ManagedSettingsData> {
					if (this.failUpdate) {
						throw failure;
					}
					return super.updatePolicyDefinitions(definitions);
				}
			}());
			const service = disposables.add(new AccountPolicyService(logger, accountService, undefined, native));
			await service.updatePolicyDefinitions({
				enabled: { type: 'boolean', managedSettings: { enabled: { type: 'boolean' } } },
			});
			native.failUpdate = true;
			await accountInitialized.complete(BASE_DEFAULT_ACCOUNT);
			await timeout(0);
			await assert.rejects(whenAccountPolicySettled(service), error => error === failure);
			assert.deepStrictEqual(loggedErrors, [{
				message: 'AccountPolicyService: Failed to initialize account policy',
				error: failure,
			}]);
		});
	}

	test('gate inactive (no approved orgs set): behaves identically to today', async () => {
		const { policyService } = await setupGate({ account: APPROVED_ORG_ACCOUNT, policyData: { chat_preview_features_enabled: false } });
		assert.strictEqual(policyService.gateInfo.state, AccountPolicyGateState.Inactive);
		assert.strictEqual(policyService.getPolicyValue('PolicySettingD'), false); // account policy still flows
	});

	test('forced managed settings refresh blocks independently of approved account policy', async () => {
		const freshness: IManagedSettingsFreshness = {
			state: ManagedSettingsFreshnessState.Blocked,
			source: 'server',
			failure: ManagedSettingsFreshnessFailure.Network,
			lastAttemptAt: 42,
		};
		const { policyService } = await setupGate({
			account: APPROVED_ORG_ACCOUNT,
			policyData: {},
			managedSettingsFreshness: freshness,
		});

		assert.deepStrictEqual(policyService.gateInfo, {
			state: AccountPolicyGateState.Restricted,
			reason: AccountPolicyGateUnsatisfiedReason.ManagedSettingsRefresh,
			managedSettingsFreshness: freshness,
		});
		assert.strictEqual(policyService.getPolicyValueSource('PolicySettingD'), PolicyValueSource.AccountGate);
	});

	test('policy settlement resumes on Pending to Blocked without changed policy values', async () => {
		const freshnessChanged = disposables.add(new Emitter<IManagedSettingsFreshness>());
		const provider = new class extends DefaultAccountProvider {
			override readonly onDidChangeManagedSettingsFreshness = freshnessChanged.event;
			override managedSettingsFreshness: IManagedSettingsFreshness = { state: ManagedSettingsFreshnessState.Pending, source: 'server' };
		}(APPROVED_ORG_ACCOUNT);
		const accountService = disposables.add(new DefaultAccountService(TestProductService));
		accountService.setDefaultAccountProvider(provider);
		await accountService.refresh();
		const service = disposables.add(new AccountPolicyService(logService, accountService));
		await service.updatePolicyDefinitions({
			enabled: { type: 'boolean', restrictedValue: false },
			exporterType: { type: 'string', restrictedValue: '' },
		});
		const valuesBefore = [service.getPolicyValue('enabled'), service.getPolicyValue('exporterType')];
		let policyChanges = 0;
		disposables.add(service.onDidChange(() => policyChanges++));
		let settled = false;
		const waiting = whenAccountPolicySettled(service).then(() => { settled = true; });
		await timeout(0);
		assert.strictEqual(settled, false);

		provider.managedSettingsFreshness = {
			state: ManagedSettingsFreshnessState.Blocked, source: 'server',
			failure: ManagedSettingsFreshnessFailure.Network, lastAttemptAt: 42,
		};
		freshnessChanged.fire(provider.managedSettingsFreshness);
		await waiting;
		assert.deepStrictEqual({
			settled, policyChanges, valuesBefore,
			valuesAfter: [service.getPolicyValue('enabled'), service.getPolicyValue('exporterType')],
		}, { settled: true, policyChanges: 0, valuesBefore: [false, ''], valuesAfter: [false, ''] });
	});

	test('gate active, no account signed in: restricted', async () => {
		const { policyService } = await setupGate({ approvedOrgs: ['ApprovedOrg'], account: null });
		assert.strictEqual(policyService.gateInfo.state, AccountPolicyGateState.Restricted);
		assert.strictEqual(policyService.gateInfo.reason, AccountPolicyGateUnsatisfiedReason.NoAccount);
		// Restricted values applied to policies that opt into the gate.
		// PolicySettingD has a `value` callback → falls back to type-default `false`.
		assert.strictEqual(policyService.getPolicyValue('PolicySettingD'), false);
		assert.strictEqual(policyService.getPolicyValueSource('PolicySettingD'), PolicyValueSource.AccountGate);
		// PolicySettingA does NOT opt in (no `value`, no `restrictedValue`) → unchanged.
		assert.strictEqual(policyService.getPolicyValue('PolicySettingA'), undefined);
	});

	test('gate active, signed in but org not approved: restricted', async () => {
		const { policyService } = await setupGate({ approvedOrgs: ['ApprovedOrg'], account: UNAPPROVED_ORG_ACCOUNT, policyData: {} });
		assert.strictEqual(policyService.gateInfo.state, AccountPolicyGateState.Restricted);
		assert.strictEqual(policyService.gateInfo.reason, AccountPolicyGateUnsatisfiedReason.OrgNotApproved);
	});

	test('gate active, account in approved org but policyData null (pre-resolution): restricted', async () => {
		const { policyService } = await setupGate({ approvedOrgs: ['approvedorg'], account: APPROVED_ORG_ACCOUNT, policyData: null });
		assert.strictEqual(policyService.gateInfo.state, AccountPolicyGateState.Restricted);
		assert.strictEqual(policyService.gateInfo.reason, AccountPolicyGateUnsatisfiedReason.PolicyNotResolved);
	});

	test('gate active, satisfied (case-insensitive org match): account policy values flow normally', async () => {
		const { policyService } = await setupGate({ approvedOrgs: [' approvedorg ', ' Other '], account: APPROVED_ORG_ACCOUNT, policyData: { chat_preview_features_enabled: false } });
		assert.strictEqual(policyService.gateInfo.state, AccountPolicyGateState.Satisfied);
		assert.strictEqual(policyService.getPolicyValue('PolicySettingD'), false); // from account policy data, not restricted
		assert.strictEqual(policyService.getPolicyValueSource('PolicySettingD'), PolicyValueSource.Account);
		assert.strictEqual(policyService.getPolicyValue('PolicySettingA'), undefined); // not driven by account
	});

	test('gate active, wildcard "*" satisfies any signed-in account', async () => {
		const { policyService } = await setupGate({ approvedOrgs: ['*'], account: UNAPPROVED_ORG_ACCOUNT, policyData: {} });
		assert.strictEqual(policyService.gateInfo.state, AccountPolicyGateState.Satisfied);
	});

	test('approved org list empty: gate inactive', async () => {
		const { policyService } = await setupGate({ approvedOrgs: [], account: APPROVED_ORG_ACCOUNT, policyData: {} });
		assert.strictEqual(policyService.gateInfo.state, AccountPolicyGateState.Inactive);
	});

	test('approved orgs raw non-array string from policy service: gate inactive (fail-safe)', async () => {
		// Defensive: if some platform delivers the policy as a non-JSON string, treat it as no-orgs
		// rather than half-parsing CSV. The platform's array-typed policy contract makes this rare.
		const { policyService } = await setupGate({ approvedOrgs: 'github', account: APPROVED_ORG_ACCOUNT, policyData: {} });
		assert.strictEqual(policyService.gateInfo.state, AccountPolicyGateState.Inactive);
	});

	test('gate active, signed in with non-GitHub provider: WrongProvider reason', async () => {
		// Custom provider whose configured GitHub provider differs from the account's actual provider.
		class MismatchedProvider extends DefaultAccountProvider {
			override getDefaultAccountAuthenticationProvider(): IDefaultAccountAuthenticationProvider {
				return { id: 'github', name: 'GitHub', enterprise: false };
			}
		}
		const NON_GITHUB_ACCOUNT: IDefaultAccount = {
			...APPROVED_ORG_ACCOUNT,
			authenticationProvider: { id: 'microsoft', name: 'Microsoft', enterprise: false },
		};

		const managed = disposables.add(new FakeManagedPolicyService());
		managed.setPolicy(APPROVED_ACCOUNT_ORGANIZATIONS_POLICY_NAME, JSON.stringify(['ApprovedOrg']));
		const accountService = disposables.add(new DefaultAccountService(TestProductService));
		accountService.setDefaultAccountProvider(new MismatchedProvider(NON_GITHUB_ACCOUNT, {}));
		await accountService.refresh();
		const service = disposables.add(new AccountPolicyService(logService, accountService, managed));
		const defaultConfiguration = disposables.add(new DefaultConfiguration(new NullLogService()));
		await defaultConfiguration.initialize();
		const config = disposables.add(new PolicyConfiguration(defaultConfiguration, service, new NullLogService()));
		await config.initialize();

		assert.strictEqual(service.gateInfo.state, AccountPolicyGateState.Restricted);
		assert.strictEqual(service.gateInfo.reason, AccountPolicyGateUnsatisfiedReason.WrongProvider);
	});

	test('gate active, signed in with a Microsoft account linked to a GitHub account: the linked account\'s organizations decide', async () => {
		class GitHubConfiguredProvider extends DefaultAccountProvider {
			override getDefaultAccountAuthenticationProvider(): IDefaultAccountAuthenticationProvider {
				return { id: 'github', name: 'GitHub', enterprise: false };
			}
		}
		const gateFor = async (linkedFrom: IDefaultAccount) => {
			const account: IDefaultAccount = {
				...linkedFrom,
				authenticationProvider: { id: 'microsoft', name: 'Microsoft', enterprise: false },
				linkedGitHubAccount: BASE_DEFAULT_ACCOUNT,
			};
			const managed = disposables.add(new FakeManagedPolicyService());
			managed.setPolicy(APPROVED_ACCOUNT_ORGANIZATIONS_POLICY_NAME, JSON.stringify(['ApprovedOrg']));
			const accountService = disposables.add(new DefaultAccountService(TestProductService));
			accountService.setDefaultAccountProvider(new GitHubConfiguredProvider(account, {}));
			await accountService.refresh();
			const service = disposables.add(new AccountPolicyService(logService, accountService, managed));
			const defaultConfiguration = disposables.add(new DefaultConfiguration(new NullLogService()));
			await defaultConfiguration.initialize();
			const config = disposables.add(new PolicyConfiguration(defaultConfiguration, service, new NullLogService()));
			await config.initialize();
			return { state: service.gateInfo.state, reason: service.gateInfo.reason };
		};

		assert.deepStrictEqual({
			approved: await gateFor(APPROVED_ORG_ACCOUNT),
			notApproved: await gateFor(UNAPPROVED_ORG_ACCOUNT),
		}, {
			approved: { state: AccountPolicyGateState.Satisfied, reason: undefined },
			notApproved: { state: AccountPolicyGateState.Restricted, reason: AccountPolicyGateUnsatisfiedReason.OrgNotApproved },
		});
	});

	test('explicit `restrictedValue` is honored when gate is restricted', async () => {
		const node: IConfigurationNode = {
			id: 'restrictedValueConfig',
			order: 2,
			title: 'r',
			type: 'object',
			properties: {
				'setting.RV': {
					type: 'string',
					default: 'open',
					policy: {
						name: 'PolicySettingRV',
						category: PolicyCategory.Extensions,
						minimumVersion: '1.0.0',
						localization: { description: { key: '', value: '' } },
						restrictedValue: 'locked',
					}
				}
			}
		};
		Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration(node);
		try {
			const { policyService } = await setupGate({ approvedOrgs: ['ApprovedOrg'], account: null });
			assert.strictEqual(policyService.gateInfo.state, AccountPolicyGateState.Restricted);
			assert.strictEqual(policyService.getPolicyValue('PolicySettingRV'), 'locked');
		} finally {
			Registry.as<IConfigurationRegistry>(Extensions.Configuration).deregisterConfigurations([node]);
		}
	});

	test('onDidChangeGateInfo fires on state/reason transitions', async () => {
		const { policyService, managed } = await setupGate({ approvedOrgs: ['ApprovedOrg'], account: APPROVED_ORG_ACCOUNT, policyData: {} });
		assert.strictEqual(policyService.gateInfo.state, AccountPolicyGateState.Satisfied);

		const events: IAccountPolicyGateInfo[] = [];
		disposables.add(policyService.onDidChangeGateInfo(info => events.push(info)));

		// Satisfied → Restricted (org no longer approved)
		managed.setPolicy(APPROVED_ACCOUNT_ORGANIZATIONS_POLICY_NAME, JSON.stringify(['OnlyOtherOrg']));
		await new Promise(resolve => setTimeout(resolve, 0));
		// Restricted → Inactive (gate disabled)
		managed.setPolicy(APPROVED_ACCOUNT_ORGANIZATIONS_POLICY_NAME, JSON.stringify([]));
		await new Promise(resolve => setTimeout(resolve, 0));

		assert.deepStrictEqual(
			events.map(e => ({ state: e.state, reason: e.reason })),
			[
				{ state: AccountPolicyGateState.Restricted, reason: AccountPolicyGateUnsatisfiedReason.OrgNotApproved },
				{ state: AccountPolicyGateState.Inactive, reason: undefined },
			]
		);
	});

	test('boot race: gate is fail-closed until async managed policy service resolves', async () => {
		// Simulate the IPC boundary: managed service only knows about its policies AFTER
		// `updatePolicyDefinitions` has been called by the MultiplexPolicyService.
		// Before that, `getPolicyValue` returns undefined.
		class AsyncManagedPolicyService extends FakeManagedPolicyService {
			private _seeded = false;
			private readonly _seedValue: string;
			constructor(seedValue: string) {
				super();
				this._seedValue = seedValue;
			}
			override getPolicyValue(name: string): PolicyValue | undefined {
				if (!this._seeded) {
					return undefined;
				}
				return super.getPolicyValue(name);
			}
			async seed(): Promise<void> {
				// Simulate the MultiplexPolicyService calling updatePolicyDefinitions,
				// which in production triggers the IPC round-trip and then fires onDidChange.
				await new Promise(resolve => setTimeout(resolve, 0));
				this._seeded = true;
				this.setPolicy(APPROVED_ACCOUNT_ORGANIZATIONS_POLICY_NAME, this._seedValue);
			}
		}

		const managed = disposables.add(new AsyncManagedPolicyService(JSON.stringify(['OnlyOtherOrg'])));
		const accountService = disposables.add(new DefaultAccountService(TestProductService));
		accountService.setDefaultAccountProvider(new DefaultAccountProvider(APPROVED_ORG_ACCOUNT, {}));
		await accountService.refresh();

		const service = disposables.add(new AccountPolicyService(logService, accountService, managed));
		const defaultConfiguration = disposables.add(new DefaultConfiguration(new NullLogService()));
		await defaultConfiguration.initialize();
		const config = disposables.add(new PolicyConfiguration(defaultConfiguration, service, new NullLogService()));
		await config.initialize();

		// Before managed service resolves, the gate sees no approved-org policy → Inactive.
		assert.strictEqual(service.gateInfo.state, AccountPolicyGateState.Inactive);

		// Simulate the multiplex seeding the managed service (IPC completes).
		// This fires onDidChange on the managed service, which AccountPolicyService
		// listens to and re-evaluates the gate.
		await managed.seed();

		// Gate must now reflect the admin policy; account is NOT in 'OnlyOtherOrg'.
		assert.strictEqual(service.gateInfo.state, AccountPolicyGateState.Restricted);
		assert.strictEqual(service.gateInfo.reason, AccountPolicyGateUnsatisfiedReason.OrgNotApproved);
	});

	test('managed policy change re-evaluates the gate and fires onDidChange for a source-only change', async () => {
		const { policyService, managed } = await setupGate({ approvedOrgs: ['ApprovedOrg'], account: APPROVED_ORG_ACCOUNT, policyData: { chat_preview_features_enabled: false } });
		assert.strictEqual(policyService.gateInfo.state, AccountPolicyGateState.Satisfied);
		assert.strictEqual(policyService.getPolicyValueSource('PolicySettingD'), PolicyValueSource.Account);

		const changes: string[] = [];
		disposables.add(policyService.onDidChange(names => changes.push(...names)));

		// Change the approved-org list to one the account is NOT in → flip Satisfied → Restricted,
		// which forces restricted values onto opted-in policies and emits onDidChange.
		managed.setPolicy(APPROVED_ACCOUNT_ORGANIZATIONS_POLICY_NAME, JSON.stringify(['OnlyOtherOrg']));
		// `_updatePolicyDefinitions` is async — wait one turn for it to resolve.
		await new Promise(resolve => setTimeout(resolve, 0));

		assert.strictEqual(policyService.gateInfo.state, AccountPolicyGateState.Restricted);
		assert.strictEqual(policyService.getPolicyValueSource('PolicySettingD'), PolicyValueSource.AccountGate);
		assert.ok(changes.includes('PolicySettingD'), 'expected onDidChange to fire for the source-only change');
	});
});

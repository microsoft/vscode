/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { URI } from '../../../../../../base/common/uri.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { deepClone } from '../../../../../../base/common/objects.js';
import { Registry } from '../../../../../../platform/registry/common/platform.js';
import { IConfigurationRegistry, Extensions as ConfigurationExtensions, ConfigurationScope, IConfigurationNode, IConfigurationPropertySchema } from '../../../../../../platform/configuration/common/configurationRegistry.js';
import { ChatAIDisabledSettingId } from '../../../../../../platform/chat/common/chatSettings.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { IPolicyService, NullPolicyService, PolicyValueSource } from '../../../../../../platform/policy/common/policy.js';
import { NullManagedSettingsService } from '../../../../../../platform/policy/common/copilotManagedSettings.js';
import { ManagedSettingsPresentationService } from '../../../common/managedSettingsPresentation.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { UriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentityService.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { joinPath } from '../../../../../../base/common/resources.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { AGENTS_WINDOW_PROFILE_ID, InMemoryUserDataProfilesService } from '../../../../../../platform/userDataProfile/common/userDataProfile.js';
import { UserDataProfileService } from '../../../../userDataProfile/common/userDataProfileService.js';
import { FileUserDataProvider } from '../../../../../../platform/userData/common/fileUserDataProvider.js';
import { TestEnvironmentService } from '../../../../../test/browser/workbenchTestServices.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { IPolicyData } from '../../../../../../base/common/defaultAccount.js';
import { PolicyCategory } from '../../../../../../base/common/policy.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { AgentsConfigurationService } from '../../../browser/agents/agentsConfigurationService.js';
import { AgentsWorkspaceContextService } from '../../../browser/agents/agentsWorkspaceContextService.js';
import { getWorkspaceIdentifier } from '../../../../../../platform/workspaces/common/workspaceIdentifier.js';
import { IWorkspaceFoldersChangeEvent } from '../../../../../../platform/workspace/common/workspace.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { isNative } from '../../../../../../base/common/platform.js';
import { IUserDataProfileService } from '../../../../userDataProfile/common/userDataProfile.js';
import { IConfigurationCache } from '../../../common/configuration.js';
import { IDefaultAccountService, MANAGED_SETTINGS_FRESHNESS_NOT_REQUIRED } from '../../../../../../platform/defaultAccount/common/defaultAccount.js';
import { AccountPolicyService } from '../../../../policies/common/accountPolicyService.js';
import { LayoutSettings, ModernUIDensity, ModernUIFrostedGlassOpacity } from '../../../../layout/browser/layoutService.js';
import { ILanguageService } from '../../../../../../editor/common/languages/language.js';
import { SettingsTreeGroupElement, SettingsTreeSettingElement } from '../../../../../contrib/preferences/browser/settingsTreeModels.js';
import { ExperimentalSettingsService } from '../../../common/experimentalSettings.js';
import { DefaultConfiguration } from '../../../browser/configuration.js';
import { ISetting } from '../../../../preferences/common/preferences.js';
import { TestProductService } from '../../../../../test/common/workbenchTestServices.js';
import { IWorkbenchEnvironmentService } from '../../../../environment/common/environmentService.js';
import { INotificationHandle, INotificationService, IPromptChoice, NotificationMessage, Severity } from '../../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { IResourceEditorInput } from '../../../../../../platform/editor/common/editor.js';
import { IEditorService } from '../../../../editor/common/editorService.js';
import { ConfigurationEditingError, ConfigurationEditingErrorCode } from '../../../common/configurationEditing.js';
import '../../../../../browser/workbench.contribution.js';
import '../../../../../browser/actions/layoutDensityActions.js';

const ROOT = URI.file('tests').with({ scheme: 'vscode-tests' });

suite('AgentsConfigurationService', () => {

	let testObject: AgentsConfigurationService;
	let workspaceService: AgentsWorkspaceContextService;
	let fileService: FileService;
	let fileReadsBarrier: Promise<void> | undefined;
	let fileWriteError: Error | undefined;
	/** Holds every read of `resource` once its content was read, until the test releases it. */
	let heldReads: { readonly resource: URI; readonly releases: DeferredPromise<void>[]; readonly onDidHold: Emitter<void> } | undefined;
	let uriIdentityService: UriIdentityService;
	let userDataProfileService: IUserDataProfileService;
	let workspaceConfigResource: URI;
	const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
	const startupProperties = { ...configurationRegistry.getConfigurationProperties() };
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const logService = new NullLogService();
	const nullConfigurationCache: IConfigurationCache = { needsCaching: () => false, read: async () => '', write: async () => { }, remove: async () => { } };

	function createConfigurationService(policyService: IPolicyService, configurationCache = nullConfigurationCache, agentsMode?: boolean): AgentsConfigurationService {
		const configurationService = disposables.add(new AgentsConfigurationService(userDataProfileService, workspaceService, uriIdentityService, fileService, policyService, logService, configurationCache, TestEnvironmentService, { agentsMode }));
		configurationService.acquireInstantiationService(createInstantiationService(configurationService));
		return configurationService;
	}

	function createInstantiationService(configurationService: AgentsConfigurationService, notificationService: INotificationService = new TestNotificationService(), editorService: IEditorService = new class extends mock<IEditorService>() { }()): TestInstantiationService {
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IFileService, fileService);
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(INotificationService, notificationService);
		instantiationService.stub(IEditorService, editorService);
		return instantiationService;
	}

	function startAccountPolicyInitialization(policyData: IPolicyData | null) {
		testObject.dispose();
		const onDidChangePolicyData = disposables.add(new Emitter<IPolicyData | null>());
		const defaultAccountService = new class extends mock<IDefaultAccountService>() {
			override policyData = policyData;
			override readonly onDidChangePolicyData = onDidChangePolicyData.event;
			override readonly onDidChangeDefaultAccount = Event.None;
			override readonly onDidChangeManagedSettingsFreshness = Event.None;
			override readonly managedSettingsFreshness = MANAGED_SETTINGS_FRESHNESS_NOT_REQUIRED;
			override async getDefaultAccount() { return null; }
		}();
		const policyService = disposables.add(new AccountPolicyService(logService, defaultAccountService));
		testObject = createConfigurationService(policyService);
		return {
			initialization: testObject.initialize(),
			policyService,
			setPolicyData: (data: IPolicyData | null) => {
				defaultAccountService.policyData = data;
				onDidChangePolicyData.fire(data);
			},
		};
	}

	async function initializeAccountPolicy(policyData: IPolicyData | null) {
		const result = startAccountPolicyInitialization(policyData);
		await result.initialization;
		return result;
	}

	suiteSetup(() => {
		configurationRegistry.registerConfiguration({
			'id': '_test_sessions',
			'type': 'object',
			'properties': {
				'sessionsConfigurationService.testSetting': {
					'type': 'string',
					'default': 'defaultValue',
					scope: ConfigurationScope.RESOURCE
				},
				'sessionsConfigurationService.languageSetting': {
					'type': 'string',
					'default': 'defaultValue',
					scope: ConfigurationScope.LANGUAGE_OVERRIDABLE
				},
				'sessionsConfigurationService.arraySetting': {
					type: 'array',
					items: { type: 'string' },
					default: [],
					scope: ConfigurationScope.RESOURCE,
				},
				'sessionsConfigurationService.machineSetting': {
					'type': 'string',
					'default': 'defaultValue',
					scope: ConfigurationScope.MACHINE
				},
				'sessionsConfigurationService.applicationSetting': {
					'type': 'string',
					'default': 'defaultValue',
					scope: ConfigurationScope.APPLICATION
				},
				'sessionsConfigurationService.agentsWindowDefault': {
					'type': 'string',
					'default': 'originalDefault',
					scope: ConfigurationScope.RESOURCE,
					agentsWindow: { default: 'agentsDefault' }
				},
				'sessionsConfigurationService.agentsWindowReadOnly': {
					'type': 'string',
					'default': 'originalDefault',
					scope: ConfigurationScope.RESOURCE,
					agentsWindow: { default: 'readOnlyDefault', readOnly: true }
				},
				'sessionsConfigurationService.agentsModeDefault': {
					'type': 'string',
					'default': 'originalDefault',
					scope: ConfigurationScope.RESOURCE,
					agentsWindow: { default: 'agentsDefault' },
					agentsMode: { default: 'agenticDefault', readOnly: true }
				},
				'sessionsConfigurationService.agentsWindowDefaultOnly': {
					'type': 'boolean',
					'default': false,
					scope: ConfigurationScope.RESOURCE,
					agentsWindow: { default: true }
				},
				'sessionsConfigurationService.agentsWindowObjectDefault': {
					'type': 'object',
					'default': {},
					scope: ConfigurationScope.RESOURCE,
					agentsWindow: { default: { '*.md': 'vscode.markdown.preview.editor' } }
				},
				'sessionsConfigurationService.agentEnabled': {
					type: 'boolean',
					default: true,
					policy: {
						name: 'SessionsTestAgentMode',
						category: PolicyCategory.InteractiveSession,
						minimumVersion: '1.0.0',
						localization: { description: { key: '', value: '' } },
						value: policyData => policyData.chat_agent_enabled === false ? false : undefined,
					},
				},
				'sessionsConfigurationService.mcpAccess': {
					type: 'string',
					default: 'all',
					policy: {
						name: 'SessionsTestMCP',
						category: PolicyCategory.InteractiveSession,
						minimumVersion: '1.0.0',
						localization: { description: { key: '', value: '' } },
						value: policyData => policyData.mcp === false ? 'none' : undefined,
					},
				},
			}
		});
	});

	setup(async () => {
		fileReadsBarrier = undefined;
		fileWriteError = undefined;
		heldReads = undefined;
		fileService = disposables.add(new class extends FileService {
			override async readFile(...args: Parameters<FileService['readFile']>) {
				await fileReadsBarrier;
				const content = await super.readFile(...args);
				const hold = heldReads;
				if (hold && args[0].toString() === hold.resource.toString()) {
					const release = new DeferredPromise<void>();
					hold.releases.push(release);
					hold.onDidHold.fire();
					await release.p;
				}
				return content;
			}
			override async writeFile(...args: Parameters<FileService['writeFile']>) {
				if (fileWriteError) {
					throw fileWriteError;
				}
				return super.writeFile(...args);
			}
		}(logService));
		const fileSystemProvider = disposables.add(new InMemoryFileSystemProvider());
		disposables.add(fileService.registerProvider(ROOT.scheme, fileSystemProvider));

		const environmentService = TestEnvironmentService;
		uriIdentityService = disposables.add(new UriIdentityService(fileService));
		const userDataProfilesService = disposables.add(new InMemoryUserDataProfilesService(environmentService, fileService, uriIdentityService, logService));
		disposables.add(fileService.registerProvider(Schemas.vscodeUserData, disposables.add(new FileUserDataProvider(ROOT.scheme, fileSystemProvider, Schemas.vscodeUserData, userDataProfilesService, uriIdentityService, logService))));
		userDataProfileService = disposables.add(new UserDataProfileService(await userDataProfilesService.createProfile(AGENTS_WINDOW_PROFILE_ID, 'Agents')));

		const configResource = joinPath(ROOT, 'agent-sessions.code-workspace');
		workspaceConfigResource = configResource;
		await fileService.writeFile(configResource, VSBuffer.fromString(JSON.stringify({ folders: [] })));

		workspaceService = disposables.add(new AgentsWorkspaceContextService(getWorkspaceIdentifier(configResource), uriIdentityService));
		testObject = createConfigurationService(new NullPolicyService());
		await testObject.initialize();
	});

	suite('account policy', () => {
		test('initializes policy definitions after defaults are available', async () => {
			const { policyService } = await initializeAccountPolicy({ chat_agent_enabled: false, mcp: false });

			assert.deepStrictEqual({
				agentEnabled: testObject.getValue('sessionsConfigurationService.agentEnabled'),
				agentPolicy: testObject.inspect('sessionsConfigurationService.agentEnabled').policyValue,
				mcpAccess: testObject.getValue('sessionsConfigurationService.mcpAccess'),
				mcpPolicy: testObject.inspect('sessionsConfigurationService.mcpAccess').policyValue,
				source: policyService.getPolicyValueSource('SessionsTestAgentMode'),
			}, {
				agentEnabled: false,
				agentPolicy: false,
				mcpAccess: 'none',
				mcpPolicy: 'none',
				source: PolicyValueSource.Account,
			});
		});

		test('overrides user and workspace configuration', async () => {
			await fileService.writeFile(userDataProfileService.currentProfile.settingsResource, VSBuffer.fromString('{ "sessionsConfigurationService.agentEnabled": true }'));
			await fileService.writeFile(workspaceConfigResource, VSBuffer.fromString(JSON.stringify({ folders: [], settings: { 'sessionsConfigurationService.agentEnabled': true } })));
			await initializeAccountPolicy({ chat_agent_enabled: false });

			const inspection = testObject.inspect('sessionsConfigurationService.agentEnabled');
			assert.deepStrictEqual({
				value: inspection.value,
				policy: inspection.policyValue,
				user: inspection.userValue,
				workspace: inspection.workspaceValue,
			}, { value: false, policy: false, user: true, workspace: true });
		});

		test('applies and removes account policy received after initialization', async () => {
			const { setPolicyData } = await initializeAccountPolicy(null);
			const values = [testObject.getValue('sessionsConfigurationService.agentEnabled')];

			const restricted = Event.toPromise(Event.filter(testObject.onDidChangeConfiguration, e => e.affectsConfiguration('sessionsConfigurationService.agentEnabled')));
			setPolicyData({ chat_agent_enabled: false });
			await restricted;
			values.push(testObject.getValue('sessionsConfigurationService.agentEnabled'));

			const unrestricted = Event.toPromise(Event.filter(testObject.onDidChangeConfiguration, e => e.affectsConfiguration('sessionsConfigurationService.agentEnabled')));
			setPolicyData(null);
			await unrestricted;
			values.push(testObject.getValue('sessionsConfigurationService.agentEnabled'));

			assert.deepStrictEqual(values, [true, false, true]);
		});

		for (const agentEnabled of [false, true]) {
			test(`preserves policy changes while configuration files are loading (agent enabled: ${agentEnabled})`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
				const reads = new DeferredPromise<void>();
				fileReadsBarrier = reads.p;
				const { initialization, policyService, setPolicyData } = startAccountPolicyInitialization({ chat_agent_enabled: !agentEnabled });
				try {
					await timeout(0);
					const changed = Event.toPromise(Event.filter(policyService.onDidChange, names => names.includes('SessionsTestAgentMode')));
					setPolicyData({ chat_agent_enabled: agentEnabled });
					await changed;
				} finally {
					fileReadsBarrier = undefined;
					await reads.complete();
				}
				await initialization;

				assert.deepStrictEqual({
					value: testObject.getValue('sessionsConfigurationService.agentEnabled'),
					policy: testObject.inspect('sessionsConfigurationService.agentEnabled').policyValue,
				}, { value: agentEnabled, policy: agentEnabled ? undefined : false });
			}));
		}

		test('rejects writes to account-policy-controlled settings', async () => {
			await initializeAccountPolicy({ chat_agent_enabled: false });

			await assert.rejects(
				() => testObject.updateValue('sessionsConfigurationService.agentEnabled', true),
				/configured in system policy/
			);
		});
	});

	// #region Reading

	test('defaults', () => {
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting'), 'defaultValue');
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.machineSetting'), 'defaultValue');
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.applicationSetting'), 'defaultValue');
	});

	test('user settings override defaults', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await fileService.writeFile(userDataProfileService.currentProfile.settingsResource, VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "userValue" }'));
		await testObject.reloadConfiguration();
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting'), 'userValue');
	}));

	test('workspace settings from workspace configuration file override defaults', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await fileService.writeFile(workspaceConfigResource, VSBuffer.fromString(JSON.stringify({ folders: [], settings: { 'sessionsConfigurationService.testSetting': 'workspaceValue' } })));
		await testObject.reloadConfiguration();
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting'), 'workspaceValue');
	}));

	test('workspace settings override user settings', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await fileService.writeFile(workspaceConfigResource, VSBuffer.fromString(JSON.stringify({ folders: [], settings: { 'sessionsConfigurationService.testSetting': 'workspaceValue' } })));
		await fileService.writeFile(userDataProfileService.currentProfile.settingsResource, VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "userValue" }'));
		await testObject.reloadConfiguration();
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting'), 'workspaceValue');
	}));

	test('Agents Window layout density overrides User density and restores inheritance when reset', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const key = LayoutSettings.MODERN_UI_DENSITY;
		const changes: ModernUIDensity[] = [];
		disposables.add(testObject.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(key)) {
				changes.push(testObject.getValue(key));
			}
		}));
		const read = () => {
			const inspected = testObject.inspect<ModernUIDensity>(key);
			return { value: testObject.getValue<ModernUIDensity>(key), user: inspected.userValue, agentsWindow: inspected.workspaceValue };
		};

		await testObject.updateValue(key, ModernUIDensity.Compact, ConfigurationTarget.USER);
		const inherited = read();
		await testObject.updateValue(key, ModernUIDensity.Default, ConfigurationTarget.WORKSPACE);
		const overridden = read();
		testObject.dispose();
		testObject = createConfigurationService(new NullPolicyService());
		await testObject.initialize();
		const restored = read();
		await testObject.updateValue(key, undefined, ConfigurationTarget.WORKSPACE);

		assert.deepStrictEqual({ inherited, overridden, restored, reset: read(), changes }, {
			inherited: { value: ModernUIDensity.Compact, user: ModernUIDensity.Compact, agentsWindow: undefined },
			overridden: { value: ModernUIDensity.Default, user: ModernUIDensity.Compact, agentsWindow: ModernUIDensity.Default },
			restored: { value: ModernUIDensity.Default, user: ModernUIDensity.Compact, agentsWindow: ModernUIDensity.Default },
			reset: { value: ModernUIDensity.Compact, user: ModernUIDensity.Compact, agentsWindow: undefined },
			changes: [ModernUIDensity.Compact, ModernUIDensity.Default],
		});
	}));

	for (const density of [ModernUIDensity.Default, ModernUIDensity.Compact]) {
		test(`the ${density} density command creates an Agents-only override`, () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			const key = LayoutSettings.MODERN_UI_DENSITY;
			const userValue = density === ModernUIDensity.Default ? ModernUIDensity.Compact : ModernUIDensity.Default;
			await testObject.updateValue(key, userValue, ConfigurationTarget.USER);
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IConfigurationService, testObject);
			instantiationService.stub(IWorkbenchEnvironmentService, { isSessionsWindow: true });
			const command = CommandsRegistry.getCommand(`workbench.action.setLayoutDensity.${density}`);
			assert.ok(command);

			await instantiationService.invokeFunction(accessor => command.handler(accessor));
			const inspected = testObject.inspect<ModernUIDensity>(key);
			const userContent = (await fileService.readFile(userDataProfileService.currentProfile.settingsResource)).value.toString();
			const workspaceContent = (await fileService.readFile(workspaceConfigResource)).value.toString();
			assert.deepStrictEqual({
				value: inspected.value,
				user: inspected.userValue,
				agentsWindow: inspected.workspaceValue,
				savedUser: JSON.parse(userContent)[key],
				savedAgentsWindow: JSON.parse(workspaceContent).settings[key],
			}, {
				value: density,
				user: userValue,
				agentsWindow: density,
				savedUser: userValue,
				savedAgentsWindow: density,
			});
		}));
	}

	test('persists an empty Agents array override without changing User settings', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const key = 'sessionsConfigurationService.arraySetting';
		const userValue = ['inherited-command'];
		await testObject.updateValue(key, userValue, ConfigurationTarget.USER);
		await testObject.updateValue(key, [], ConfigurationTarget.WORKSPACE);
		const workspaceContent = (await fileService.readFile(workspaceConfigResource)).value.toString();

		testObject.dispose();
		testObject = createConfigurationService(new NullPolicyService());
		await testObject.initialize();
		const restored = testObject.inspect<string[]>(key);
		await testObject.updateValue(key, undefined, ConfigurationTarget.WORKSPACE);
		const reset = testObject.inspect<string[]>(key);

		assert.deepStrictEqual({
			saved: JSON.parse(workspaceContent).settings[key],
			restored: { value: restored.value, user: restored.userValue, agentsWindow: restored.workspaceValue },
			reset: { value: reset.value, user: reset.userValue, agentsWindow: reset.workspaceValue },
		}, {
			saved: [],
			restored: { value: [], user: userValue, agentsWindow: [] },
			reset: { value: userValue, user: userValue, agentsWindow: undefined },
		});
	}));

	test('inspect shows workspace value from workspace configuration file', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await fileService.writeFile(workspaceConfigResource, VSBuffer.fromString(JSON.stringify({ folders: [], settings: { 'sessionsConfigurationService.testSetting': 'workspaceValue' } })));
		await fileService.writeFile(userDataProfileService.currentProfile.settingsResource, VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "userValue" }'));
		await testObject.reloadConfiguration();
		const inspection = testObject.inspect('sessionsConfigurationService.testSetting');
		assert.strictEqual(inspection.workspaceValue, 'workspaceValue');
		assert.strictEqual(inspection.userValue, 'userValue');
	}));

	test('write setting to workspace target persists to workspace configuration file', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await testObject.updateValue('sessionsConfigurationService.testSetting', 'writtenWorkspaceValue', ConfigurationTarget.WORKSPACE);
		const content = (await fileService.readFile(workspaceConfigResource)).value.toString();
		const parsed = JSON.parse(content);
		assert.strictEqual(parsed.settings['sessionsConfigurationService.testSetting'], 'writtenWorkspaceValue');
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting'), 'writtenWorkspaceValue');
	}));

	test('write setting to workspace target does not affect user settings', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await testObject.updateValue('sessionsConfigurationService.testSetting', 'workspaceOnly', ConfigurationTarget.WORKSPACE);
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting'), 'workspaceOnly');
		assert.strictEqual(await fileService.exists(userDataProfileService.currentProfile.settingsResource), false);
	}));

	test('agentsWindow.readOnly settings are excluded from workspace configuration', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await fileService.writeFile(workspaceConfigResource, VSBuffer.fromString(JSON.stringify({ folders: [], settings: { 'sessionsConfigurationService.agentsWindowReadOnly': 'workspaceValue' } })));
		await testObject.reloadConfiguration();
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.agentsWindowReadOnly'), 'readOnlyDefault');
	}));

	test('agentsWindow.readOnly settings are excluded from folder configuration, also in language overrides and after the folder settings change', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'readOnlyFolder');
		const folderSettings = joinPath(folder, '.vscode', 'settings.json');
		await fileService.createFolder(folder);
		await fileService.writeFile(folderSettings, VSBuffer.fromString('{ "sessionsConfigurationService.agentsWindowReadOnly": "folderValue", "[typescript]": { "sessionsConfigurationService.agentsWindowReadOnly": "typescriptValue" } }'));
		await workspaceService.addFolders([{ uri: folder }]);
		const read = () => [
			testObject.getValue('sessionsConfigurationService.agentsWindowReadOnly', { resource: folder }),
			testObject.getValue('sessionsConfigurationService.agentsWindowReadOnly', { resource: folder, overrideIdentifier: 'typescript' }),
			testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }),
		];
		const afterAdd = read();

		const promise = Event.toPromise(testObject.onDidChangeConfiguration);
		await fileService.writeFile(folderSettings, VSBuffer.fromString('{ "sessionsConfigurationService.agentsWindowReadOnly": "changedValue", "sessionsConfigurationService.testSetting": "folderValue" }'));
		await promise;

		assert.deepStrictEqual({ afterAdd, afterChange: read() }, {
			afterAdd: ['readOnlyDefault', 'readOnlyDefault', 'defaultValue'],
			afterChange: ['readOnlyDefault', 'readOnlyDefault', 'folderValue'],
		});
	}));

	test('workspace folder settings override workspace settings', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'myFolder');
		await fileService.createFolder(folder);
		await fileService.writeFile(userDataProfileService.currentProfile.settingsResource, VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "userValue" }'));
		await testObject.reloadConfiguration();
		await fileService.writeFile(joinPath(folder, '.vscode', 'settings.json'), VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "folderValue" }'));
		await workspaceService.addFolders([{ uri: folder }]);
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }), 'folderValue');
	}));

	test('folder settings are read when folders are added', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'addedFolder');
		await fileService.createFolder(folder);
		await fileService.writeFile(joinPath(folder, '.vscode', 'settings.json'), VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "folderValue" }'));
		await workspaceService.addFolders([{ uri: folder }]);
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }), 'folderValue');
	}));

	test('folder settings are removed when folders are removed', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'removedFolder');
		await fileService.createFolder(folder);
		await fileService.writeFile(joinPath(folder, '.vscode', 'settings.json'), VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "folderValue" }'));
		await workspaceService.addFolders([{ uri: folder }]);
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }), 'folderValue');
		await workspaceService.removeFolders([folder]);
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }), 'defaultValue');
	}));

	test('a folders change that goes stale while its folder settings load publishes none of them, and the folder can be added later', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'staleFolder');
		const folderSettings = joinPath(folder, '.vscode', 'settings.json');
		await fileService.writeFile(folderSettings, VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "folderValue" }'));
		const fired: string[][] = [];
		disposables.add(testObject.onDidChangeConfiguration(e => fired.push([...e.affectedKeys])));
		const folderEvents: string[][] = [];
		disposables.add(workspaceService.onDidChangeWorkspaceFolders(e => folderEvents.push(e.added.map(f => f.uri.path))));

		let current = true;
		const settingsLoaded = new DeferredPromise<void>();
		const listener = workspaceService.onWillChangeWorkspaceFolders(e => e.join(settingsLoaded.p));
		const staleAdd = workspaceService.mountFolders([{ uri: folder }], [], undefined, () => current);
		await timeout(0);
		current = false;
		await settingsLoaded.complete();
		await staleAdd;
		listener.dispose();
		const afterStale = { mounted: !!workspaceService.getWorkspaceFolder(folder), value: testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }), fired: [...fired], folderEvents: [...folderEvents] };

		// A watcher left behind for the dropped folder would fire for this write
		await fileService.writeFile(folderSettings, VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "changedValue" }'));
		await timeout(10);
		const afterWrite = [...fired];
		await workspaceService.addFolders([{ uri: folder }]);

		assert.deepStrictEqual({ afterStale, afterWrite, added: testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }), fired }, {
			afterStale: { mounted: false, value: 'defaultValue', fired: [], folderEvents: [] },
			afterWrite: [],
			added: 'changedValue',
			fired: [['sessionsConfigurationService.testSetting']],
		});
	}));

	test('a mount of the folders that already show, written another way, changes no folders and names the workspace only when it does not name it with its folders', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'namedFolder');
		await fileService.createFolder(folder);
		await workspaceService.mountFolders([{ uri: folder }], [], undefined, () => true, { value: 'Named' });
		const folderEvents: string[][] = [];
		disposables.add(workspaceService.onDidChangeWorkspaceFolders(e => folderEvents.push([...e.added, ...e.removed].map(f => f.uri.path))));
		const sameFolder = folder.with({ path: `${folder.path}/` });

		await workspaceService.mountFolders([{ uri: sameFolder }], [folder], 0, () => true, { value: undefined, onlyWithFolders: true });
		const afterFallback = workspaceService.getWorkspace().name;
		await workspaceService.mountFolders([{ uri: sameFolder }], [folder], 0, () => true, { value: 'Renamed' });

		assert.deepStrictEqual({ afterFallback, afterSession: workspaceService.getWorkspace().name, folders: workspaceService.getWorkspace().folders.map(f => f.uri.path), folderEvents }, {
			afterFallback: 'Named',
			afterSession: 'Renamed',
			folders: [folder.path],
			folderEvents: [],
		});
	}));

	suite('in Agents mode of an editor window', () => {

		setup(async () => {
			testObject.dispose();
			testObject = createConfigurationService(new NullPolicyService(), undefined, true);
			await testObject.initialize();
		});

		/** Holds the reads of `resource` once their content was read, so that the test decides when, and in which order, they complete. */
		function holdReads(resource: URI) {
			const hold = { resource, releases: [] as DeferredPromise<void>[], onDidHold: disposables.add(new Emitter<void>()) };
			heldReads = hold;
			return {
				/** The `count`th read, once it started. */
				async read(count: number): Promise<DeferredPromise<void>> {
					while (hold.releases.length < count) {
						await Event.toPromise(hold.onDidHold.event);
					}
					return hold.releases[count - 1];
				},
				/** Completes the held reads, the newest first, also those started meanwhile, until none is left. */
				async releaseNewestFirst(): Promise<void> {
					let pending: DeferredPromise<void> | undefined;
					while ((pending = [...hold.releases].reverse().find(release => !release.isSettled))) {
						await pending.complete();
						await timeout(0);
					}
				},
			};
		}

		function trackFolder(folder: URI) {
			const fired: string[][] = [];
			disposables.add(testObject.onDidChangeConfiguration(e => fired.push([...e.affectedKeys])));
			return {
				fired,
				state: () => ({
					exported: testObject.getConfigurationData().folders.map(([uri, model]) => [URI.revive(uri).path, model.contents.sessionsConfigurationService]),
					value: testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }),
					fired: [...fired],
				}),
			};
		}

		/** Adds `folder` to the workspace with its folders change held until the returned commit is called. */
		function addFolderHeld(folder: URI) {
			const commit = new DeferredPromise<void>();
			const listener = workspaceService.onWillChangeWorkspaceFolders(e => e.join(commit.p));
			const added = workspaceService.addFolders([{ uri: folder }]);
			return async () => {
				await commit.complete();
				await added;
				listener.dispose();
				await timeout(0);
			};
		}

		test('the settings of a folder being added are neither exported nor fired until its folders change commits, also when they change meanwhile', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			const folder = joinPath(ROOT, 'pendingFolder');
			const folderSettings = joinPath(folder, '.vscode', 'settings.json');
			await fileService.writeFile(folderSettings, VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "folderValue" }'));
			const reads = holdReads(folderSettings);
			const tracked = trackFolder(folder);

			const commit = addFolderHeld(folder);
			await (await reads.read(1)).complete();
			await timeout(0);
			const whileLoaded = tracked.state();
			await fileService.writeFile(folderSettings, VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "changedValue" }'));
			await (await reads.read(2)).complete();
			await timeout(0);
			const whileChanged = tracked.state();
			await commit();

			assert.deepStrictEqual({ whileLoaded, whileChanged, committed: tracked.state() }, {
				whileLoaded: { exported: [], value: 'defaultValue', fired: [] },
				whileChanged: { exported: [], value: 'defaultValue', fired: [] },
				committed: { exported: [['/tests/pendingFolder', { testSetting: 'changedValue' }]], value: 'changedValue', fired: [['sessionsConfigurationService.testSetting']] },
			});
		}));

		test('the settings of a folder being added are those of its latest read, also when an earlier read completes last', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			const folder = joinPath(ROOT, 'racedFolder');
			const folderSettings = joinPath(folder, '.vscode', 'settings.json');
			await fileService.writeFile(folderSettings, VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "firstValue" }'));
			const reads = holdReads(folderSettings);
			const tracked = trackFolder(folder);

			const commit = addFolderHeld(folder);
			await reads.read(1);
			await fileService.writeFile(folderSettings, VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "latestValue" }'));
			// Past the debounce of settings changes, in virtual time; every read completes only when the test releases it
			await timeout(200);
			await reads.releaseNewestFirst();
			await commit();

			assert.deepStrictEqual(tracked.state(), { exported: [['/tests/racedFolder', { testSetting: 'latestValue' }]], value: 'latestValue', fired: [['sessionsConfigurationService.testSetting']] });
		}));

		test('a folder added while its settings are being read again exports none of them until that read completes, then fires once', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			const folder = joinPath(ROOT, 'rereadFolder');
			const folderSettings = joinPath(folder, '.vscode', 'settings.json');
			await fileService.writeFile(folderSettings, VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "firstValue" }'));
			const reads = holdReads(folderSettings);
			const tracked = trackFolder(folder);

			const commit = addFolderHeld(folder);
			await (await reads.read(1)).complete();
			await fileService.writeFile(folderSettings, VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "latestValue" }'));
			const reread = await reads.read(2);
			await commit();
			const committed = tracked.state();
			await reread.complete();
			await timeout(0);

			assert.deepStrictEqual({ committed, reread: tracked.state() }, {
				committed: { exported: [], value: 'defaultValue', fired: [] },
				reread: { exported: [['/tests/rereadFolder', { testSetting: 'latestValue' }]], value: 'latestValue', fired: [['sessionsConfigurationService.testSetting']] },
			});
		}));

		test('a reload of folder settings that completes after the folder was removed does not bring them back', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
			const folder = joinPath(ROOT, 'reloadedFolder');
			const folderSettings = joinPath(folder, '.vscode', 'settings.json');
			await fileService.writeFile(folderSettings, VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "folderValue" }'));
			await workspaceService.addFolders([{ uri: folder }]);
			const fired: string[][] = [];
			disposables.add(testObject.onDidChangeConfiguration(e => fired.push([...e.affectedKeys])));

			// The reload started by the settings change waits on its read while the folder is removed
			const reads = new DeferredPromise<void>();
			fileReadsBarrier = reads.p;
			await fileService.writeFile(folderSettings, VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "changedValue" }'));
			// Past the debounce of settings changes, so that the reload is waiting on its read
			await timeout(200);
			fileReadsBarrier = undefined;
			await workspaceService.removeFolders([folder]);
			await reads.complete();
			await timeout(10);

			assert.deepStrictEqual({ exported: testObject.getConfigurationData().folders.length, fired }, { exported: 0, fired: [['sessionsConfigurationService.testSetting']] });
		}));
	});

	test('moving a folder keeps its name, reads the settings of its new location and remembers where it was mounted', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'repo');
		const worktree = joinPath(ROOT, 'repo.worktrees', 'first');
		await fileService.writeFile(joinPath(folder, '.vscode', 'settings.json'), VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "folderValue" }'));
		await fileService.writeFile(joinPath(worktree, '.vscode', 'settings.json'), VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "worktreeValue" }'));
		await workspaceService.addFolders([{ uri: folder, name: 'repo' }]);
		const events: { added: string[]; removed: string[]; isFolderLocationChange: boolean | undefined }[] = [];
		disposables.add(workspaceService.onWillChangeWorkspaceFolders(e => events.push({ added: e.changes.added.map(f => f.uri.path), removed: e.changes.removed.map(f => f.uri.path), isFolderLocationChange: e.isFolderLocationChange })));

		const moved = await workspaceService.moveFolder(worktree, { folder });
		const afterMove = {
			moved,
			folders: workspaceService.getWorkspace().folders.map(f => [f.uri.path, f.name]),
			primary: workspaceService.getPrimaryLocation(worktree)?.path,
			value: testObject.getValue('sessionsConfigurationService.testSetting', { resource: worktree }),
		};
		await workspaceService.moveFolder(folder, { folder: worktree });

		assert.deepStrictEqual({
			afterMove,
			afterRestore: {
				folders: workspaceService.getWorkspace().folders.map(f => [f.uri.path, f.name]),
				primary: workspaceService.getPrimaryLocation(folder)?.path,
				value: testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }),
			},
			events,
		}, {
			afterMove: { moved: true, folders: [[worktree.path, 'repo']], primary: folder.path, value: 'worktreeValue' },
			afterRestore: { folders: [[folder.path, 'repo']], primary: folder.path, value: 'folderValue' },
			events: [
				{ added: [worktree.path], removed: [folder.path], isFolderLocationChange: true },
				{ added: [folder.path], removed: [worktree.path], isFolderLocationChange: true },
			],
		});
	}));

	test('re-mounting a folder with another name renames it and fires the folder change events', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'repo.worktrees', 'isolate-the-workspace');
		await fileService.writeFile(joinPath(folder, '.vscode', 'settings.json'), VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "folderValue" }'));
		await workspaceService.addFolders([{ uri: folder, name: 'isolate-the-workspace' }]);
		const events: { will: boolean; added: string[]; removed: string[]; changed: string[]; name: string }[] = [];
		const toEvent = (will: boolean, e: IWorkspaceFoldersChangeEvent) => ({ will, added: e.added.map(f => f.uri.path), removed: e.removed.map(f => f.uri.path), changed: e.changed.map(f => f.uri.path), name: workspaceService.getWorkspace().folders[0].name });
		disposables.add(workspaceService.onWillChangeWorkspaceFolders(e => events.push(toEvent(true, e.changes))));
		disposables.add(workspaceService.onDidChangeWorkspaceFolders(e => events.push(toEvent(false, e))));

		await workspaceService.updateFolders(0, 1, [{ uri: folder, name: 'agent-host-protocol' }]);
		await workspaceService.updateFolders(0, 1, [{ uri: folder, name: 'agent-host-protocol' }]);

		assert.deepStrictEqual({
			folders: workspaceService.getWorkspace().folders.map(f => [f.uri.path, f.name]),
			value: testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }),
			events,
		}, {
			folders: [[folder.path, 'agent-host-protocol']],
			value: 'folderValue',
			// The same name again changes nothing
			events: [
				{ will: true, added: [], removed: [], changed: [folder.path], name: 'isolate-the-workspace' },
				{ will: false, added: [], removed: [], changed: [folder.path], name: 'agent-host-protocol' },
			],
		});
	}));

	test('a folder mounted with a recorded primary location belongs to it until moved there', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'repo');
		const worktree = joinPath(ROOT, 'repo.worktrees', 'handMade');
		const primaryOf = (uri: URI) => workspaceService.getPrimaryLocation(uri)?.path;

		workspaceService.setPrimaryLocation(worktree, folder);
		await workspaceService.addFolders([{ uri: worktree, name: 'repo' }]);
		const mounted = primaryOf(worktree);
		// Has no effect on a mounted folder
		workspaceService.setPrimaryLocation(worktree, undefined);
		const unchanged = primaryOf(worktree);
		await workspaceService.moveFolder(folder, { folder: worktree });
		const movedToPrimary = primaryOf(folder);
		await workspaceService.moveFolder(worktree, { folder });

		assert.deepStrictEqual({ mounted, unchanged, movedToPrimary, movedBack: primaryOf(worktree) }, {
			mounted: folder.path,
			unchanged: folder.path,
			movedToPrimary: folder.path,
			movedBack: folder.path,
		});
	}));

	test('configuration change event is fired when folders with settings are removed', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'removedFolder2');
		await fileService.createFolder(folder);
		await fileService.writeFile(joinPath(folder, '.vscode', 'settings.json'), VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "folderValue" }'));
		await workspaceService.addFolders([{ uri: folder }]);
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }), 'folderValue');

		const promise = Event.toPromise(testObject.onDidChangeConfiguration);
		await workspaceService.removeFolders([folder]);
		const event = await promise;
		assert.ok(event.affectsConfiguration('sessionsConfigurationService.testSetting'));
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }), 'defaultValue');
	}));

	test('configuration change event is fired for files in folders whose settings are added or removed', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'addedFolder2');
		await fileService.writeFile(joinPath(folder, '.vscode', 'settings.json'), VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "folderValue", "[typescript]": { "sessionsConfigurationService.languageSetting": "typescriptValue" } }'));
		const resource = joinPath(folder, 'src', 'index.ts');
		const overrides = { resource, overrideIdentifier: 'typescript' };
		const events: unknown[] = [];
		disposables.add(testObject.onDidChangeConfiguration(e => events.push({
			source: e.source,
			setting: e.affectsConfiguration('sessionsConfigurationService.testSetting', { resource }),
			languageSetting: e.affectsConfiguration('sessionsConfigurationService.languageSetting', overrides),
			values: [testObject.getValue('sessionsConfigurationService.testSetting', { resource }), testObject.getValue('sessionsConfigurationService.languageSetting', overrides)],
		})));

		await workspaceService.addFolders([{ uri: folder }]);
		await workspaceService.removeFolders([folder]);

		assert.deepStrictEqual(events, [
			{ source: ConfigurationTarget.WORKSPACE_FOLDER, setting: true, languageSetting: true, values: ['folderValue', 'typescriptValue'] },
			{ source: ConfigurationTarget.WORKSPACE_FOLDER, setting: true, languageSetting: true, values: ['defaultValue', 'defaultValue'] },
		]);
	}));

	test('configuration change event is fired for a folder with only language settings', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'languageOnlyFolder');
		await fileService.writeFile(joinPath(folder, '.vscode', 'settings.json'), VSBuffer.fromString('{ "[typescript]": { "sessionsConfigurationService.languageSetting": "typescriptValue" } }'));
		const overrides = { resource: joinPath(folder, 'index.ts'), overrideIdentifier: 'typescript' };
		const events: boolean[] = [];
		disposables.add(testObject.onDidChangeConfiguration(e => events.push(e.affectsConfiguration('sessionsConfigurationService.languageSetting', overrides))));

		await workspaceService.addFolders([{ uri: folder }]);
		await workspaceService.removeFolders([folder]);

		assert.deepStrictEqual(events, [true, true]);
	}));

	test('initialization does not fire a configuration change for folder settings', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'initialFolder');
		await fileService.writeFile(joinPath(folder, '.vscode', 'settings.json'), VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "folderValue" }'));
		await workspaceService.addFolders([{ uri: folder }]);
		testObject.dispose();
		testObject = createConfigurationService(new NullPolicyService());
		let fired = 0;
		disposables.add(testObject.onDidChangeConfiguration(() => fired++));

		await testObject.initialize();

		assert.deepStrictEqual({ fired, value: testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }) }, { fired: 0, value: 'folderValue' });
	}));

	test('configuration change event is fired on user settings change', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const promise = Event.toPromise(testObject.onDidChangeConfiguration);
		await fileService.writeFile(userDataProfileService.currentProfile.settingsResource, VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "userValue" }'));
		await testObject.reloadConfiguration();
		const event = await promise;
		assert.ok(event.affectsConfiguration('sessionsConfigurationService.testSetting'));
	}));

	test('inspect returns correct values per layer', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'inspectFolder');
		await fileService.createFolder(folder);
		await fileService.writeFile(userDataProfileService.currentProfile.settingsResource, VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "userValue" }'));
		await testObject.reloadConfiguration();
		await fileService.writeFile(joinPath(folder, '.vscode', 'settings.json'), VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "folderValue" }'));
		await workspaceService.addFolders([{ uri: folder }]);

		const inspection = testObject.inspect('sessionsConfigurationService.testSetting', { resource: folder });
		assert.strictEqual(inspection.defaultValue, 'defaultValue');
		assert.strictEqual(inspection.userValue, 'userValue');
		assert.strictEqual(inspection.workspaceFolderValue, 'folderValue');
	}));

	test('application settings are not read from workspace folder', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'appFolder');
		await fileService.createFolder(folder);
		await fileService.writeFile(joinPath(folder, '.vscode', 'settings.json'), VSBuffer.fromString('{ "sessionsConfigurationService.applicationSetting": "folderValue" }'));
		await workspaceService.addFolders([{ uri: folder }]);
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.applicationSetting', { resource: folder }), 'defaultValue');
	}));

	test('machine settings are not read from workspace folder', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'machineFolder');
		await fileService.createFolder(folder);
		await fileService.writeFile(joinPath(folder, '.vscode', 'settings.json'), VSBuffer.fromString('{ "sessionsConfigurationService.machineSetting": "folderValue" }'));
		await workspaceService.addFolders([{ uri: folder }]);
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.machineSetting', { resource: folder }), 'defaultValue');
	}));

	test('folder settings change fires configuration change event', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'changeFolder');
		await fileService.createFolder(folder);
		await fileService.writeFile(joinPath(folder, '.vscode', 'settings.json'), VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "initialValue" }'));
		await workspaceService.addFolders([{ uri: folder }]);
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }), 'initialValue');

		const promise = Event.toPromise(testObject.onDidChangeConfiguration);
		await fileService.writeFile(joinPath(folder, '.vscode', 'settings.json'), VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "updatedValue" }'));
		const event = await promise;
		assert.ok(event.affectsConfiguration('sessionsConfigurationService.testSetting'));
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }), 'updatedValue');
	}));

	// #endregion

	// #region Writing

	(isNative ? test : test.skip)('displays and persists frosted-glass preferences in the Agents profile', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const keys = [LayoutSettings.MODERN_UI_FROSTED_GLASS, LayoutSettings.MODERN_UI_FROSTED_GLASS_OPACITY];
		const properties: Record<string, IConfigurationPropertySchema> = {};
		for (const key of keys) {
			if (!configurationRegistry.getConfigurationProperties()[key]) {
				assert.ok(startupProperties[key], `${key} must be registered at startup`);
				properties[key] = deepClone(startupProperties[key]);
			}
		}
		if (Object.keys(properties).length) {
			const configuration: IConfigurationNode = { id: '_test_sessions_glass', properties };
			configurationRegistry.registerConfiguration(configuration);
			disposables.add(toDisposable(() => configurationRegistry.deregisterConfigurations([configuration])));
			await testObject.reloadConfiguration();
		}
		const parent = disposables.add(new SettingsTreeGroupElement('glass', undefined, 'Glass', 0, true));
		const assignments = disposables.add(new ExperimentalSettingsService());
		const managedSettingsService = disposables.add(new ManagedSettingsPresentationService(new NullManagedSettingsService()));
		const languageService = new class extends mock<ILanguageService>() { }();
		const elements = keys.map(key => {
			const schema = configurationRegistry.getConfigurationProperties()[key];
			const setting = new class extends mock<ISetting>() {
				override key = key;
				override type = schema.type;
				override scope = schema.scope;
				override description = [];
			}();
			return disposables.add(new SettingsTreeSettingElement(setting, parent, ConfigurationTarget.USER_LOCAL, true, undefined, languageService, TestProductService, userDataProfileService, testObject, true, assignments, managedSettingsService));
		});
		const readSettings = () => elements.map(element => {
			element.inspectSelf();
			return { value: element.value, configured: element.isConfigured };
		});
		const defaults = readSettings();
		await testObject.updateValue(LayoutSettings.MODERN_UI_FROSTED_GLASS, false);
		await testObject.updateValue(LayoutSettings.MODERN_UI_FROSTED_GLASS_OPACITY, 75);
		await testObject.reloadConfiguration();
		const configured = readSettings();
		const effective = keys.map(key => testObject.getValue(key));
		const persisted: Record<string, boolean | number> = JSON.parse((await fileService.readFile(userDataProfileService.currentProfile.settingsResource)).value.toString());
		for (const key of keys) {
			await testObject.updateValue(key, undefined);
		}
		assert.deepStrictEqual({
			profile: {
				isDefault: userDataProfileService.currentProfile.isDefault,
				isAgentsWindowProfile: userDataProfileService.currentProfile.isAgentsWindowProfile,
				inheritsSettings: userDataProfileService.currentProfile.useDefaultFlags?.settings,
			},
			defaults,
			configured,
			effective,
			persisted,
			reset: readSettings(),
		}, {
			profile: { isDefault: false, isAgentsWindowProfile: true, inheritsSettings: true },
			defaults: [{ value: true, configured: false }, { value: ModernUIFrostedGlassOpacity.Default, configured: false }],
			configured: [{ value: false, configured: true }, { value: 75, configured: true }],
			effective: [false, 75],
			persisted: {
				[LayoutSettings.MODERN_UI_FROSTED_GLASS]: false,
				[LayoutSettings.MODERN_UI_FROSTED_GLASS_OPACITY]: 75,
			},
			reset: [{ value: true, configured: false }, { value: ModernUIFrostedGlassOpacity.Default, configured: false }],
		});
	}));

	test('updateValue writes to user settings', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await testObject.updateValue('sessionsConfigurationService.testSetting', 'writtenValue');
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting'), 'writtenValue');
	}));

	test('settings writes preserve cached experiment defaults until defaults are explicitly reloaded', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const cacheExistsKey = DefaultConfiguration.DEFAULT_OVERRIDES_CACHE_EXISTS_KEY;
		const previousCacheFlag = localStorage.getItem(cacheExistsKey);
		disposables.add(toDisposable(() => {
			if (previousCacheFlag === null) {
				localStorage.removeItem(cacheExistsKey);
			} else {
				localStorage.setItem(cacheExistsKey, previousCacheFlag);
			}
		}));
		localStorage.setItem(cacheExistsKey, 'yes');
		testObject.dispose();
		testObject = createConfigurationService(new NullPolicyService(), {
			...nullConfigurationCache,
			read: async () => JSON.stringify({ 'sessionsConfigurationService.applicationSetting': 'cachedTreatment' }),
		});
		await testObject.initialize();
		const folder = joinPath(ROOT, 'cachedDefaultsFolder');
		await fileService.createFolder(folder);
		await workspaceService.addFolders([{ uri: folder }]);
		const values = [testObject.getValue('sessionsConfigurationService.applicationSetting')];
		const sources: ConfigurationTarget[] = [];
		disposables.add(testObject.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('sessionsConfigurationService.applicationSetting')) {
				sources.push(e.source);
			}
		}));

		for (const target of [ConfigurationTarget.USER, ConfigurationTarget.USER_LOCAL, ConfigurationTarget.APPLICATION, ConfigurationTarget.WORKSPACE, ConfigurationTarget.WORKSPACE_FOLDER]) {
			await testObject.updateValue('sessionsConfigurationService.testSetting', `value-${target}`, { resource: folder }, target);
			await testObject.reloadConfiguration(target);
			values.push(testObject.getValue('sessionsConfigurationService.applicationSetting'));
		}
		await testObject.reloadConfiguration(ConfigurationTarget.DEFAULT);
		values.push(testObject.getValue('sessionsConfigurationService.applicationSetting'));

		assert.deepStrictEqual({ values, sources }, {
			values: ['cachedTreatment', 'cachedTreatment', 'cachedTreatment', 'cachedTreatment', 'cachedTreatment', 'cachedTreatment', 'defaultValue'],
			sources: [ConfigurationTarget.DEFAULT],
		});
	}));

	test('updateValue persists to settings file', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await testObject.updateValue('sessionsConfigurationService.testSetting', 'persistedValue');

		const content = (await fileService.readFile(userDataProfileService.currentProfile.settingsResource)).value.toString();
		assert.ok(content.includes('"sessionsConfigurationService.testSetting"'));
		assert.ok(content.includes('persistedValue'));
	}));

	test('updateValue fires change event', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const promise = Event.toPromise(testObject.onDidChangeConfiguration);
		await testObject.updateValue('sessionsConfigurationService.testSetting', 'eventValue');
		const event = await promise;
		assert.ok(event.affectsConfiguration('sessionsConfigurationService.testSetting'));
	}));

	test('updateValue removes setting when value equals default', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await testObject.updateValue('sessionsConfigurationService.testSetting', 'nonDefault');
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting'), 'nonDefault');

		await testObject.updateValue('sessionsConfigurationService.testSetting', 'defaultValue');
		const content = (await fileService.readFile(userDataProfileService.currentProfile.settingsResource)).value.toString();
		assert.ok(!content.includes('sessionsConfigurationService.testSetting'));
	}));

	test('updateValue can update multiple settings', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await testObject.updateValue('sessionsConfigurationService.testSetting', 'value1');
		await testObject.updateValue('sessionsConfigurationService.machineSetting', 'value2');
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting'), 'value1');
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.machineSetting'), 'value2');
	}));

	test('updateValue with language override', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await testObject.updateValue('sessionsConfigurationService.testSetting', 'langValue', { overrideIdentifier: 'jsonc' });
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting', { overrideIdentifier: 'jsonc' }), 'langValue');
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting'), 'defaultValue');
	}));

	test('updateValue is reflected in inspect', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await testObject.updateValue('sessionsConfigurationService.testSetting', 'inspectedValue');
		const inspection = testObject.inspect('sessionsConfigurationService.testSetting');
		assert.strictEqual(inspection.defaultValue, 'defaultValue');
		assert.strictEqual(inspection.userValue, 'inspectedValue');
	}));

	test('updateValue without target writes to workspace when value exists in workspace', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await fileService.writeFile(workspaceConfigResource, VSBuffer.fromString(JSON.stringify({ folders: [], settings: { 'sessionsConfigurationService.testSetting': 'workspaceValue' } })));
		await testObject.reloadConfiguration();

		await testObject.updateValue('sessionsConfigurationService.testSetting', 'updatedValue');

		const content = (await fileService.readFile(workspaceConfigResource)).value.toString();
		const parsed = JSON.parse(content);
		assert.strictEqual(parsed.settings['sessionsConfigurationService.testSetting'], 'updatedValue');
		assert.strictEqual(await fileService.exists(userDataProfileService.currentProfile.settingsResource), false);
	}));

	test('updateValue without target writes to user when value exists in user', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await fileService.writeFile(userDataProfileService.currentProfile.settingsResource, VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "userValue" }'));
		await testObject.reloadConfiguration();

		await testObject.updateValue('sessionsConfigurationService.testSetting', 'updatedUser');

		const content = (await fileService.readFile(userDataProfileService.currentProfile.settingsResource)).value.toString();
		assert.ok(content.includes('updatedUser'));
	}));

	test('updateValue without target writes to user when no value exists anywhere', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await testObject.updateValue('sessionsConfigurationService.testSetting', 'newValue');

		const content = (await fileService.readFile(userDataProfileService.currentProfile.settingsResource)).value.toString();
		assert.ok(content.includes('newValue'));
	}));

	test('updateValue without target removes from all defined targets when setting to default', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await fileService.writeFile(workspaceConfigResource, VSBuffer.fromString(JSON.stringify({ folders: [], settings: { 'sessionsConfigurationService.testSetting': 'workspaceValue' } })));
		await fileService.writeFile(userDataProfileService.currentProfile.settingsResource, VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "userValue" }'));
		await testObject.reloadConfiguration();

		await testObject.updateValue('sessionsConfigurationService.testSetting', undefined);

		const workspaceContent = (await fileService.readFile(workspaceConfigResource)).value.toString();
		const parsed = JSON.parse(workspaceContent);
		assert.strictEqual(parsed.settings?.['sessionsConfigurationService.testSetting'], undefined);

		const userContent = (await fileService.readFile(userDataProfileService.currentProfile.settingsResource)).value.toString();
		assert.ok(!userContent.includes('sessionsConfigurationService.testSetting'));
	}));

	test('updateValue reports invalid user settings unless the caller handles the error', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const settingsResource = userDataProfileService.currentProfile.settingsResource;
		const invalidContent = '{ "sessionsConfigurationService.testSetting": ';
		await fileService.writeFile(settingsResource, VSBuffer.fromString(invalidContent));
		const prompts: { severity: Severity; message: NotificationMessage; choices: string[] }[] = [];
		const choices: IPromptChoice[] = [];
		const opened: { resource: string; pinned: boolean | undefined }[] = [];
		testObject.acquireInstantiationService(createInstantiationService(testObject, new class extends TestNotificationService {
			override prompt(severity: Severity, message: NotificationMessage, promptChoices: IPromptChoice[]): INotificationHandle {
				prompts.push({ severity, message, choices: promptChoices.map(choice => choice.label) });
				choices.push(...promptChoices);
				return super.prompt(severity, message, promptChoices);
			}
		}(), new class extends mock<IEditorService>() {
			override async openEditor(...args: unknown[]): Promise<undefined> {
				const editor = args[0] as IResourceEditorInput;
				opened.push({ resource: editor.resource.toString(), pinned: editor.options?.pinned });
				return undefined;
			}
		}()));

		await testObject.updateValue('sessionsConfigurationService.testSetting', 'notifiedValue', ConfigurationTarget.USER_LOCAL);
		choices[0]?.run();
		const handledError = await testObject.updateValue('sessionsConfigurationService.testSetting', 'handledValue', {}, ConfigurationTarget.USER_LOCAL, { donotNotifyError: true }).then(() => undefined, error => error);

		assert.deepStrictEqual({
			prompts,
			opened,
			handledError: handledError instanceof ConfigurationEditingError ? handledError.code : handledError,
			content: (await fileService.readFile(settingsResource)).value.toString(),
		}, {
			prompts: [{ severity: Severity.Error, message: 'Unable to write into the settings file. Please open the file to correct errors/warnings in the file and try again.', choices: ['Open Settings'] }],
			opened: [{ resource: settingsResource.toString(), pinned: true }],
			handledError: ConfigurationEditingErrorCode.ERROR_INVALID_CONFIGURATION,
			content: invalidContent,
		});
	}));

	test('updateValue reports other write errors unless the caller handles the error', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const errors: NotificationMessage[] = [];
		testObject.acquireInstantiationService(createInstantiationService(testObject, new class extends TestNotificationService {
			override error(message: NotificationMessage): INotificationHandle {
				errors.push(message);
				return super.error(message);
			}
		}()));
		fileWriteError = new Error('Disk is full');

		await testObject.updateValue('sessionsConfigurationService.testSetting', 'notifiedValue', ConfigurationTarget.USER_LOCAL);
		const handledError = await testObject.updateValue('sessionsConfigurationService.testSetting', 'handledValue', {}, ConfigurationTarget.USER_LOCAL, { donotNotifyError: true }).then(() => undefined, error => error);

		assert.deepStrictEqual({ errors, handledError, value: testObject.getValue('sessionsConfigurationService.testSetting') }, { errors: [fileWriteError], handledError: fileWriteError, value: 'defaultValue' });
	}));

	test('updateValue throws before the instantiation service is acquired', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const configurationService = disposables.add(new AgentsConfigurationService(userDataProfileService, workspaceService, uriIdentityService, fileService, new NullPolicyService(), logService, nullConfigurationCache, TestEnvironmentService));
		await configurationService.initialize();

		await assert.rejects(configurationService.updateValue('sessionsConfigurationService.testSetting', 'value', ConfigurationTarget.USER_LOCAL), /not yet ready to accept writes/);
	}));

	// #endregion

	// #region Workspace Folder - Read and Write

	test('read setting from workspace folder', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'readFolder');
		await fileService.createFolder(folder);
		await fileService.writeFile(joinPath(folder, '.vscode', 'settings.json'), VSBuffer.fromString('{ "sessionsConfigurationService.testSetting": "folderValue" }'));

		await workspaceService.addFolders([{ uri: folder }]);

		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }), 'folderValue');
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting'), 'defaultValue');
	}));

	test('write setting to workspace folder', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'writeFolder');
		await fileService.createFolder(folder);

		await workspaceService.addFolders([{ uri: folder }]);

		await testObject.updateValue('sessionsConfigurationService.testSetting', 'writtenFolderValue', { resource: folder }, ConfigurationTarget.WORKSPACE_FOLDER);

		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }), 'writtenFolderValue');
	}));

	test('write setting to workspace folder persists to folder settings file', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'persistFolder');
		await fileService.createFolder(folder);

		await workspaceService.addFolders([{ uri: folder }]);

		await testObject.updateValue('sessionsConfigurationService.testSetting', 'persistedFolderValue', { resource: folder }, ConfigurationTarget.WORKSPACE_FOLDER);

		const content = (await fileService.readFile(joinPath(folder, '.vscode', 'settings.json'))).value.toString();
		assert.ok(content.includes('"sessionsConfigurationService.testSetting"'));
		assert.ok(content.includes('persistedFolderValue'));
	}));

	test('write setting to workspace folder does not affect user settings', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'isolateFolder');
		await fileService.createFolder(folder);

		await workspaceService.addFolders([{ uri: folder }]);

		await testObject.updateValue('sessionsConfigurationService.testSetting', 'folderOnly', { resource: folder }, ConfigurationTarget.WORKSPACE_FOLDER);

		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }), 'folderOnly');
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting'), 'defaultValue');
	}));

	test('workspace folder setting overrides user setting for resource', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'overrideFolder');
		await fileService.createFolder(folder);

		await workspaceService.addFolders([{ uri: folder }]);

		await testObject.updateValue('sessionsConfigurationService.testSetting', 'userValue');
		await testObject.updateValue('sessionsConfigurationService.testSetting', 'folderValue', { resource: folder }, ConfigurationTarget.WORKSPACE_FOLDER);

		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }), 'folderValue');
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting'), 'userValue');
	}));

	test('inspect shows workspace folder value after write', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'inspectWriteFolder');
		await fileService.createFolder(folder);

		await workspaceService.addFolders([{ uri: folder }]);

		await testObject.updateValue('sessionsConfigurationService.testSetting', 'userVal');
		await testObject.updateValue('sessionsConfigurationService.testSetting', 'folderVal', { resource: folder }, ConfigurationTarget.WORKSPACE_FOLDER);

		const inspection = testObject.inspect('sessionsConfigurationService.testSetting', { resource: folder });
		assert.strictEqual(inspection.defaultValue, 'defaultValue');
		assert.strictEqual(inspection.userValue, 'userVal');
		assert.strictEqual(inspection.workspaceFolderValue, 'folderVal');
	}));

	test('removing folder clears its written settings', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const folder = joinPath(ROOT, 'clearFolder');
		await fileService.createFolder(folder);

		await workspaceService.addFolders([{ uri: folder }]);
		await testObject.updateValue('sessionsConfigurationService.testSetting', 'folderValue', { resource: folder }, ConfigurationTarget.WORKSPACE_FOLDER);
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }), 'folderValue');

		await workspaceService.removeFolders([folder]);
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.testSetting', { resource: folder }), 'defaultValue');
	}));

	// #endregion

	// #region Agents Window Configuration

	test('agentsWindow.default overrides the default value', () => {
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.agentsWindowDefault'), 'agentsDefault');
	});

	test('agentsMode overrides are ignored in the Agents window', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const defaultValue = testObject.getValue('sessionsConfigurationService.agentsModeDefault');
		await testObject.updateValue('sessionsConfigurationService.agentsModeDefault', 'userValue');
		assert.deepStrictEqual({ defaultValue, written: testObject.getValue('sessionsConfigurationService.agentsModeDefault') }, { defaultValue: 'agentsDefault', written: 'userValue' });
	}));

	test('in Agents mode the workspace file is neither read nor written as Workspace settings', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const workspaceFileContent = JSON.stringify({ folders: [], settings: { 'sessionsConfigurationService.testSetting': 'workspaceValue' } });
		await fileService.writeFile(workspaceConfigResource, VSBuffer.fromString(workspaceFileContent));
		const agentsModeService = disposables.add(new AgentsConfigurationService(userDataProfileService, workspaceService, uriIdentityService, fileService, new NullPolicyService(), logService, nullConfigurationCache, TestEnvironmentService, { agentsMode: true }));
		agentsModeService.acquireInstantiationService(createInstantiationService(agentsModeService));
		await agentsModeService.initialize();

		const workspaceWrite = await agentsModeService.updateValue('sessionsConfigurationService.testSetting', 'newValue', ConfigurationTarget.WORKSPACE).then(() => 'written', (error: ConfigurationEditingError) => error.code);
		await agentsModeService.updateValue(ChatAIDisabledSettingId, true);

		assert.deepStrictEqual({
			workspaceValue: agentsModeService.inspect('sessionsConfigurationService.testSetting').workspaceValue,
			workspaceWrite,
			aiDisabled: agentsModeService.inspect(ChatAIDisabledSettingId).userValue,
			workspaceFile: (await fileService.readFile(workspaceConfigResource)).value.toString(),
		}, {
			workspaceValue: undefined,
			workspaceWrite: ConfigurationEditingErrorCode.ERROR_NO_WORKSPACE_OPENED,
			aiDisabled: true,
			workspaceFile: workspaceFileContent,
		});
	}));

	test('agentsWindow.default is reflected in inspect', () => {
		const inspection = testObject.inspect('sessionsConfigurationService.agentsWindowDefault');
		assert.strictEqual(inspection.defaultValue, 'agentsDefault');
	});

	test('agentsWindow.default with boolean value', () => {
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.agentsWindowDefaultOnly'), true);
	});

	test('agentsWindow.default with object value', () => {
		assert.deepStrictEqual(testObject.getValue('sessionsConfigurationService.agentsWindowObjectDefault'), { '*.md': 'vscode.markdown.preview.editor' });
	});

	test('agentsWindow.default with object value survives schema re-registration', () => {
		const node = {
			'id': '_test_sessions_object_reregister',
			'type': 'object' as const,
			'properties': {
				'sessionsConfigurationService.agentsWindowObjectDefault': {
					'type': 'object' as const,
					'default': {},
					scope: ConfigurationScope.RESOURCE,
					agentsWindow: { default: { '*.md': 'vscode.markdown.preview.editor' } }
				},
			}
		};
		configurationRegistry.updateConfigurations({ add: [node], remove: [node] });
		assert.deepStrictEqual(testObject.getValue('sessionsConfigurationService.agentsWindowObjectDefault'), { '*.md': 'vscode.markdown.preview.editor' });
	});

	test('agentsWindow.readOnly setting uses overridden default', () => {
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.agentsWindowReadOnly'), 'readOnlyDefault');
	});

	test('agentsWindow.readOnly setting rejects writes', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await assert.rejects(
			() => testObject.updateValue('sessionsConfigurationService.agentsWindowReadOnly', 'newValue'),
			/read-only in the Agents window/
		);
	}));

	test('agentsWindow.readOnly setting ignores user settings file values', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await fileService.writeFile(userDataProfileService.currentProfile.settingsResource, VSBuffer.fromString('{ "sessionsConfigurationService.agentsWindowReadOnly": "userValue" }'));
		await testObject.reloadConfiguration();
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.agentsWindowReadOnly'), 'readOnlyDefault');
	}));

	test('user settings override agentsWindow.default when not readOnly', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		await fileService.writeFile(userDataProfileService.currentProfile.settingsResource, VSBuffer.fromString('{ "sessionsConfigurationService.agentsWindowDefault": "userValue" }'));
		await testObject.reloadConfiguration();
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.agentsWindowDefault'), 'userValue');
	}));

	test('agentsWindow.readOnly setting added dynamically is picked up', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		configurationRegistry.registerConfiguration({
			'id': '_test_sessions_dynamic',
			'type': 'object',
			'properties': {
				'sessionsConfigurationService.dynamicReadOnly': {
					'type': 'string',
					'default': 'originalDefault',
					scope: ConfigurationScope.RESOURCE,
					agentsWindow: { default: 'dynamicDefault', readOnly: true }
				},
			}
		});
		assert.strictEqual(testObject.getValue('sessionsConfigurationService.dynamicReadOnly'), 'dynamicDefault');
		await assert.rejects(
			() => testObject.updateValue('sessionsConfigurationService.dynamicReadOnly', 'newValue'),
			/read-only in the Agents window/
		);
	}));

	// #endregion
});

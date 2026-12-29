/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { restore, stub } from 'sinon';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { IDefaultAccount } from '../../../../../../base/common/defaultAccount.js';
import { CancellationError, isCancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { joinPath } from '../../../../../../base/common/resources.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentHostService, IMissionControlOptions } from '../../../../../../platform/agentHost/common/agentService.js';
import { CloudSandboxAutoConnectOnOpenSettingId, ICloudSandboxDraftPreparationService } from '../../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { AgentHostDefaultCloneDirectorySettingId, AgentHostRemoteConnectionsBackend, AgentHostRemoteConnectionsSettingId, GitHubEnvironmentSharingError, GitHubEnvironmentSharingFailureReason, GitHubEnvironmentsEnabledSettingId, IMissionControlAvailabilityService, MissionControlOwnerMismatchError, MissionControlUseLocalCredentialsConfigKey, MissionControlUseLocalCredentialsSettingId } from '../../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { type GitHubEnvironmentsHostPolicyState } from '../../../../../../platform/agentHost/common/missionControlRemoteControlPolicy.js';
import { AgentHostConfigurationSyncTarget, resolveAgentHostConfigurationSyncPatch } from '../../../../../../platform/agentHost/common/agentHostConfigurationSync.js';
import { IConfigurationChangeEvent, IConfigurationService, IConfigurationValue } from '../../../../../../platform/configuration/common/configuration.js';
import { ConfigurationModelParser } from '../../../../../../platform/configuration/common/configurationModels.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../../platform/configuration/common/configurationRegistry.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDefaultAccountService } from '../../../../../../platform/defaultAccount/common/defaultAccount.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { getSingletonServiceDescriptors } from '../../../../../../platform/instantiation/common/extensions.js';
import { createFileSystemProviderError, FileOperationError, FileOperationResult, FileSystemProviderErrorCode, IFileService, IFileStatWithMetadata, IFileStatWithPartialMetadata } from '../../../../../../platform/files/common/files.js';
import { IPathService } from '../../../../../../platform/path/common/pathService.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { COPILOT_REMOTE_CONTROL_MODE_KEY, normalizeManagedSettings, pickManagedSettings, projectManagedSettings } from '../../../../../../platform/policy/common/copilotManagedSettings.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { InMemoryStorageService, IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { Registry } from '../../../../../../platform/registry/common/platform.js';
import { IWorkspaceContextService, toWorkspaceFolder, Workspace } from '../../../../../../platform/workspace/common/workspace.js';
import { AuthenticationSession, AuthenticationSessionsChangeEvent, IAuthenticationService } from '../../../../../services/authentication/common/authentication.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { LOCAL_MACHINE_SCOPES } from '../../../../../services/configuration/common/configuration.js';
import '../../../browser/remoteAgentHost/remoteAgentHost.contribution.js';
import { MissionControlSharingService } from '../../../browser/remoteAgentHost/missionControlSharingService.js';
import { CloudSandboxDraftPreparationService } from '../../../browser/remoteAgentHost/cloudSandboxDraftPreparationService.js';

const disableRepositoryMetadataSetting = 'chat.agentHost.experimentalMissionControl.disableRepositoryMetadata';
const localCredentialSetting = 'chat.agentHost.experimentalMissionControl.useLocalCredentials';
const gitDefaultCloneDirectorySetting = 'git.defaultCloneDirectory';
const configurationProperties = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfigurationProperties();
const remoteConnectionsSetting = configurationProperties[AgentHostRemoteConnectionsSettingId];
const registeredMissionControlSettings = Object.keys(configurationProperties)
	.filter(key => key.startsWith('chat.agentHost.experimentalMissionControl'))
	.map(key => ({ key, default: configurationProperties[key].default }));
const removedSettings = {
	'chat.agentHost.experimentalMissionControl.enabled': true,
	'chat.agentHost.experimentalMissionControl.endpoint': 'https://example.invalid',
	'chat.agentHost.experimentalMissionControl.requireConnectionBinding': true,
	'chat.agentHost.experimentalMissionControlFakeEndpoint': 'http://127.0.0.1:1234',
};
const session: AuthenticationSession = { id: 'session', account: { id: 'account', label: 'Account' }, scopes: ['read:user', 'user:email', 'repo', 'workflow'], accessToken: 'test-token' };
const workspaceRoot = URI.file('/mission-control-workspace');
const home = URI.file('/mission-control-home');
const expectedOptions: IMissionControlOptions = {
	baseUrl: 'https://api.github.com',
	accountId: 'account',
	credential: 'test-token',
	roots: [URI.file('/').fsPath, home.fsPath, workspaceRoot.fsPath],
	projects: [workspaceRoot.fsPath],
	defaultDirectory: home.fsPath,
	live: true,
	useLocalCredentials: true,
};

suite('Cloud sandbox configuration', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('registers one shared preparation service and experiment-configurable application settings', () => {
		const services = new Map(getSingletonServiceDescriptors());

		assert.deepStrictEqual({
			settings: [CloudSandboxAutoConnectOnOpenSettingId].map(id => {
				const setting = configurationProperties[id];
				return {
					id,
					type: setting.type,
					default: setting.default,
					scope: setting.scope,
					restricted: setting.restricted,
					experiment: setting.experiment,
				};
			}),
			service: services.get(ICloudSandboxDraftPreparationService)?.ctor,
		}, {
			settings: [
				{ id: CloudSandboxAutoConnectOnOpenSettingId, type: 'boolean', default: true, scope: ConfigurationScope.APPLICATION, restricted: false, experiment: { mode: 'auto' } },
			],
			service: CloudSandboxDraftPreparationService,
		});
	});
});

suite('Mission Control sharing service', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => restore());

	function sharingFailure(reason: GitHubEnvironmentSharingFailureReason, message: RegExp) {
		return (error: unknown) => error instanceof GitHubEnvironmentSharingError && error.reason === reason && message.test(error.message);
	}

	function fixture(options: {
		backend?: AgentHostRemoteConnectionsBackend;
		configuration?: TestConfigurationService;
		emptyWindow?: boolean;
		storage?: InMemoryStorageService;
		getSessions?: IAuthenticationService['getSessions'];
		createSession?: IAuthenticationService['createSession'];
		defaultAccount?: IDefaultAccount;
		configure?: (options: IMissionControlOptions | undefined) => Promise<void>;
		stat?: IFileService['stat'];
		createFolder?: IFileService['createFolder'];
		windows?: boolean;
		userHome?: URI;
		localSetting?: string;
		localSettingConfig?: IConfigurationValue<boolean | string | null>;
		environmentsEnabled?: boolean;
		existingEnvironment?: string;
		entitlement?: ChatEntitlement;
	} = {}) {
		const instantiation = store.add(new TestInstantiationService());
		const hostPolicy = observableValue<GitHubEnvironmentsHostPolicyState | undefined>('hostPolicy', undefined);
		instantiation.stub(IMissionControlAvailabilityService, { hostPolicy });
		const configuration = options.configuration ?? new TestConfigurationService({
			[AgentHostRemoteConnectionsSettingId]: options.backend ?? 'githubEnvironment',
			[GitHubEnvironmentsEnabledSettingId]: options.environmentsEnabled ?? true,
			[MissionControlUseLocalCredentialsSettingId]: configurationProperties[MissionControlUseLocalCredentialsSettingId].default,
			...removedSettings,
		});
		const fixtureHome = options.userHome ?? home;
		const storage = options.storage ?? store.add(new InMemoryStorageService());
		if (!options.configuration) {
			store.add(configuration.onDidChangeConfigurationEmitter);
		}
		if (options.localSetting && options.localSettingConfig) {
			stub(configuration, 'inspect').callThrough().withArgs(options.localSetting).returns(options.localSettingConfig);
		}
		const sentimentChanged = store.add(new Emitter<void>());
		const hostStarted = store.add(new Emitter<void>());
		const sessionsChanged = store.add(new Emitter<{ providerId: string; label: string; event: AuthenticationSessionsChangeEvent }>());
		const defaultAccountChanged = store.add(new Emitter<IDefaultAccount | null>());
		let defaultAccount = options.defaultAccount ?? null;
		instantiation.stub(IDefaultAccountService, new class extends mock<IDefaultAccountService>() {
			override readonly onDidChangeDefaultAccount = defaultAccountChanged.event;
			override async getDefaultAccount() { return defaultAccount; }
		}());
		let hidden = false;
		let starts = 0;
		const calls: { options: IMissionControlOptions | undefined; withdrawingAccountId: string | undefined }[] = [];
		instantiation.stub(IAgentHostService, new class extends mock<IAgentHostService>() {
			override readonly onAgentHostStart = hostStarted.event;
			override startAgentHost(): void { starts++; }
			override async getMissionControlEnvironmentId(): Promise<string | undefined> { return options.existingEnvironment; }
			override async configureMissionControl(missionControlOptions: IMissionControlOptions | undefined, withdrawingAccountId?: string): Promise<void> {
				calls.push({ options: missionControlOptions, withdrawingAccountId });
				await options.configure?.(missionControlOptions);
			}
		}());
		instantiation.stub(IConfigurationService, configuration);
		instantiation.stub(IAuthenticationService, new class extends mock<IAuthenticationService>() {
			override readonly onDidChangeSessions = sessionsChanged.event;
			override async getSessions(...args: Parameters<IAuthenticationService['getSessions']>) {
				return options.getSessions ? options.getSessions(...args) : [session];
			}
			override async createSession(...args: Parameters<IAuthenticationService['createSession']>) {
				return options.createSession ? options.createSession(...args) : session;
			}
		}());
		instantiation.stub(IChatEntitlementService, new class extends mock<IChatEntitlementService>() {
			override readonly onDidChangeSentiment = sentimentChanged.event;
			override get sentiment() { return { hidden }; }
			override get entitlement() { return options.entitlement ?? ChatEntitlement.Unknown; }
		}());
		instantiation.stub(IWorkspaceContextService, new class extends mock<IWorkspaceContextService>() {
			override readonly onDidChangeWorkspaceFolders = Event.None;
			override getWorkspace() { return new Workspace('workspace', options.emptyWindow ? [] : [toWorkspaceFolder(workspaceRoot)], false, null, () => false); }
		}());
		instantiation.stub(IProductService, { quality: 'insider' });
		const logService = store.add(new NullLogService());
		instantiation.stub(ILogService, logService);
		instantiation.stub(IStorageService, storage);
		const notificationService = new TestNotificationService();
		instantiation.stub(INotificationService, notificationService);
		instantiation.stub(IPathService, new class extends mock<IPathService>() {
			override userHome(options: { preferLocal: true }): URI;
			override userHome(options?: { preferLocal: boolean }): Promise<URI>;
			override userHome(options?: { preferLocal: boolean }): URI | Promise<URI> {
				const directory = fixtureHome;
				return options?.preferLocal ? directory : Promise.resolve(directory);
			}
		}());
		const createdFolders: URI[] = [];
		instantiation.stub(IFileService, new class extends mock<IFileService>() {
			override async stat(resource: URI): Promise<IFileStatWithPartialMetadata> {
				return options.stat ? options.stat(resource) : upcastPartial<IFileStatWithPartialMetadata>({ resource, isDirectory: true });
			}
			override async createFolder(resource: URI): Promise<IFileStatWithMetadata> {
				createdFolders.push(resource);
				return options.createFolder ? options.createFolder(resource) : upcastPartial<IFileStatWithMetadata>({ resource, isDirectory: true });
			}
		}());
		const sharing = store.add(instantiation.createInstance(class extends MissionControlSharingService {
			protected override get isWindowsPlatform(): boolean { return options.windows ?? false; }
		}));
		return {
			calls, configuration, storage, sharing, hostPolicy, hostStarted, sessionsChanged, createdFolders, logService, notificationService, starts: () => starts,
			disableAI: () => { hidden = true; sentimentChanged.fire(); },
			changeDefaultAccount: (account: IDefaultAccount | null) => { defaultAccount = account; defaultAccountChanged.fire(account); },
		};
	}

	async function setBackend(configuration: TestConfigurationService, backend: AgentHostRemoteConnectionsBackend): Promise<void> {
		await configuration.setUserConfiguration(AgentHostRemoteConnectionsSettingId, backend);
		configuration.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
			override affectsConfiguration(section: string) { return section === AgentHostRemoteConnectionsSettingId; }
		});
	}

	test('withdraws an existing same-owner registration after reload when GitHub Environments is disabled', () => runWithFakedTimers({}, async () => {
		const { sharing, calls } = fixture({ environmentsEnabled: false, existingEnvironment: 'registered-host' });
		await timeout(0);
		assert.deepStrictEqual({ state: sharing.state.get(), calls }, {
			state: 'disabled',
			calls: [{ options: undefined, withdrawingAccountId: session.account.id }],
		});
	}));

	// Pins existing behaviour: the owner lookup already requires the default account's provider to be the GitHub provider.
	test('does not withdraw an existing registration with a Microsoft default account and an unrelated GitHub session', () => runWithFakedTimers({}, async () => {
		const { calls } = fixture({
			environmentsEnabled: false, existingEnvironment: 'registered-host',
			defaultAccount: { authenticationProvider: { id: 'microsoft', name: 'Microsoft', enterprise: false }, accountName: 'alice', sessionId: 'microsoft-session', enterprise: false },
		});
		await timeout(0);
		assert.deepStrictEqual(calls, []);
	}));

	test('does not guess an owner for an existing registration with multiple signed-in accounts', () => runWithFakedTimers({}, async () => {
		const { calls, logService } = fixture({
			environmentsEnabled: false, existingEnvironment: 'registered-host',
			getSessions: async () => [session, { ...session, id: 'another-session', account: { id: 'another-account', label: 'Other' } }],
		});
		const warning = stub(logService, 'warn');
		await timeout(0);
		assert.deepStrictEqual({ calls, warning: warning.firstCall?.args[0] }, {
			calls: [], warning: 'Cannot withdraw existing Mission Control sharing without an unambiguous signed-in owner',
		});
	}));

	test('renaming while off persists the actual registration name without enabling sharing', () => runWithFakedTimers({}, async () => {
		const first = fixture();
		await first.sharing.setEnvironmentName('  My workstation  ');
		await timeout(0);
		const disabledCalls = [...first.calls];
		const restored = fixture({ storage: first.storage });
		await timeout(0);
		await restored.sharing.setEnabled(true);
		assert.deepStrictEqual({
			disabledCalls,
			name: restored.sharing.environmentName.get(),
			options: restored.calls.map(call => call.options),
		}, { disabledCalls: [], name: 'My workstation', options: [{ ...expectedOptions, name: 'My workstation' }] });
	}));

	test('renaming an enabled environment withdraws and registers the new name while preserving sharing', () => runWithFakedTimers({}, async () => {
		const { sharing, calls } = fixture();
		await sharing.setEnabled(true);
		await sharing.setEnvironmentName('New shared name');
		await timeout(0);
		assert.deepStrictEqual({ calls, state: sharing.state.get() }, {
			calls: [
				{ options: expectedOptions, withdrawingAccountId: undefined },
				{ options: undefined, withdrawingAccountId: 'account' },
				{ options: { ...expectedOptions, name: 'New shared name' }, withdrawingAccountId: undefined },
			],
			state: 'enabled',
		});
	}));

	test('rejects blank and control-character names before changing persistence or registration', () => runWithFakedTimers({}, async () => {
		const { sharing, calls } = fixture();
		for (const name of ['', '  ', 'bad\nname', 'bad\u0000name']) {
			await assert.rejects(sharing.setEnvironmentName(name), /without control characters/);
		}
		assert.deepStrictEqual({ calls, name: sharing.environmentName.get(), state: sharing.state.get() }, {
			calls: [], name: undefined, state: 'disabled',
		});
	}));

	test('a rename registration failure is reported and leaves sharing visibly disabled', () => runWithFakedTimers({}, async () => {
		const { sharing } = fixture({
			configure: async options => {
				if (options?.name === 'Failing name') {
					throw new Error('Rename registration failed');
				}
			},
		});
		await sharing.setEnabled(true);
		await assert.rejects(sharing.setEnvironmentName('Failing name'), /Rename registration failed/);
		assert.strictEqual(sharing.state.get(), 'disabled');
	}));

	test('registers stable availability with device policy and default-on experiment-controlled local credentials', () => {
		const availability = configurationProperties[GitHubEnvironmentsEnabledSettingId];
		const credentials = configurationProperties[MissionControlUseLocalCredentialsSettingId];
		assert.deepStrictEqual({
			removed: registeredMissionControlSettings,
			availability: {
				default: availability.default, experiment: availability.experiment, tags: availability.tags,
				policy: availability.policy?.name,
				previewDisabled: availability.policy?.value?.({ chat_preview_features_enabled: false }),
			},
			credentials: { default: credentials.default, experiment: credentials.experiment },
			backend: {
				default: remoteConnectionsSetting.default,
				enum: remoteConnectionsSetting.enum,
				scope: remoteConnectionsSetting.scope,
				restricted: remoteConnectionsSetting.restricted,
				tags: remoteConnectionsSetting.tags,
				dataHandling: remoteConnectionsSetting.enumDescriptions?.[1].includes('Session actions are mirrored to GitHub for catalog and history storage. Conversation content is not end-to-end encrypted.'),
			},
		}, {
			removed: [{ key: localCredentialSetting, default: true }],
			availability: {
				default: true, experiment: undefined, tags: ['advanced'], policy: 'ChatAgentHostGitHubEnvironments',
				previewDisabled: undefined,
			},
			credentials: { default: true, experiment: { mode: 'auto' } },
			backend: { default: 'devTunnel', enum: ['devTunnel', 'githubEnvironment'], scope: ConfigurationScope.APPLICATION, restricted: true, tags: ['advanced'], dataHandling: true },
		});
	});

	test('remote-control policy can disable GitHub environments but cannot force them on', () => {
		const { value, managedSettings: declarations } = configurationProperties[GitHubEnvironmentsEnabledSettingId].policy!;
		assert.ok(value && declarations);
		const resolve = (native?: string, server?: string, file?: string, preview = true) => {
			const pick = pickManagedSettings(
				native === undefined ? undefined : { 'remoteControl.mode': native },
				normalizeManagedSettings(server === undefined ? {} : { remoteControl: { mode: server } }),
				normalizeManagedSettings(file === undefined ? {} : { remoteControl: { mode: file } }),
			);
			const managedSettings = projectManagedSettings(pick.values, declarations);
			const lock = value({ managedSettings, chat_preview_features_enabled: preview });
			return { lock, source: pick.resolutions.get(COPILOT_REMOTE_CONTROL_MODE_KEY)?.source };
		};
		assert.deepStrictEqual({
			deviceDenial: resolve('disabled', 'enabled'),
			accountDenial: resolve('requireSSO', 'disabled', 'disabled'),
			fileDenial: resolve('enabled', 'requireSSO', 'disabled'),
			denialRemoved: resolve('enabled', 'requireSSO'),
			ssoOnly: resolve(undefined, 'requireSSO'),
			unmanaged: resolve(),
			previewDisabled: resolve(undefined, 'enabled', undefined, false),
		}, {
			deviceDenial: { lock: false, source: 'nativeMdm' },
			accountDenial: { lock: false, source: 'server' },
			fileDenial: { lock: false, source: 'file' },
			denialRemoved: { lock: undefined, source: 'nativeMdm' },
			ssoOnly: { lock: undefined, source: 'server' },
			unmanaged: { lock: undefined, source: undefined },
			previewDisabled: { lock: undefined, source: 'server' },
		});
	});

	for (const backend of ['devTunnel', 'githubEnvironment', 'missionControl'] as const) {
		test(`selecting ${backend} does not enable sharing`, () => runWithFakedTimers({}, async () => {
			const { sharing, calls, starts } = fixture({ backend });
			await timeout(0);
			assert.deepStrictEqual({ state: sharing.state.get(), starts: starts(), calls }, { state: 'disabled', starts: 0, calls: [] });
		}));
	}

	test('registers the default clone directory as an untagged text setting excluded from settings sync', () => {
		const setting = configurationProperties[AgentHostDefaultCloneDirectorySettingId];
		assert.deepStrictEqual({
			type: setting.type, default: setting.default, scope: setting.scope, restricted: setting.restricted, ignoreSync: setting.ignoreSync, tags: setting.tags,
		}, { type: 'string', default: '', scope: ConfigurationScope.APPLICATION_MACHINE, restricted: true, ignoreSync: true, tags: undefined });
	});

	test('retains the local clone directory when remote-window scopes filter machine settings', () => runWithFakedTimers({}, async () => {
		const local = new ConfigurationModelParser('local-settings', new NullLogService());
		local.parseRaw({ [AgentHostDefaultCloneDirectorySettingId]: '~/agents' }, { scopes: LOCAL_MACHINE_SCOPES });
		const { calls, sharing } = fixture({
			localSetting: AgentHostDefaultCloneDirectorySettingId,
			localSettingConfig: { userLocalValue: local.configurationModel.inspect<string>(AgentHostDefaultCloneDirectorySettingId).value },
		});
		await sharing.setEnabled(true);
		await timeout(0);
		assert.deepStrictEqual({
			filteredValue: local.configurationModel.getValue(AgentHostDefaultCloneDirectorySettingId),
			calls,
		}, {
			filteredValue: undefined,
			calls: [{ options: { ...expectedOptions, cloneRoot: '~/agents' }, withdrawingAccountId: undefined }],
		});
	}));

	for (const setting of [AgentHostDefaultCloneDirectorySettingId, gitDefaultCloneDirectorySetting]) {
		for (const scenario of [
			{ name: 'local user path', config: { userLocalValue: '~/code' }, cloneRoot: '~/code' },
			{ name: 'application path', config: { applicationValue: '~/code' }, cloneRoot: '~/code' },
			{ name: 'empty local value overrides application path', config: { applicationValue: '~/code', userLocalValue: '' }, cloneRoot: undefined },
			{ name: 'null local value overrides application path', config: { applicationValue: '~/code', userLocalValue: null }, cloneRoot: undefined },
			{ name: 'null application value', config: { applicationValue: null }, cloneRoot: undefined },
			{ name: 'remote user path', config: { userRemoteValue: '~/code' }, cloneRoot: undefined },
			{ name: 'workspace path', config: { workspaceValue: '~/code' }, cloneRoot: undefined },
			{ name: 'workspace folder path', config: { workspaceFolderValue: '~/code' }, cloneRoot: undefined },
		]) {
			test(`uses only local ${setting} settings: ${scenario.name}`, () => runWithFakedTimers({}, async () => {
				const { calls, sharing } = fixture({ localSetting: setting, localSettingConfig: scenario.config });
				await sharing.setEnabled(true);
				await timeout(0);
				assert.deepStrictEqual(calls, [{
					options: { ...expectedOptions, ...(scenario.cloneRoot ? { cloneRoot: scenario.cloneRoot } : {}) }, withdrawingAccountId: undefined,
				}]);
			}));
		}

		test(`changing ${setting} does not enable sharing`, () => runWithFakedTimers({}, async () => {
			const { calls, configuration, sharing } = fixture();
			await configuration.setUserConfiguration(setting, '~/code');
			configuration.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
				override affectsConfiguration(section: string) { return section === setting; }
			}());
			await timeout(0);
			assert.deepStrictEqual({ calls, state: sharing.state.get() }, { calls: [], state: 'disabled' });
		}));
	}

	for (const scenario of [
		{ name: 'Agent Host overrides Git', host: '~/agents', git: '~/git', cloneRoot: '~/agents' },
		{ name: 'empty Agent Host falls back to Git', host: '', git: '~/git', cloneRoot: '~/git' },
		{ name: 'null Agent Host falls back to Git', host: null, git: '~/git', cloneRoot: '~/git' },
		{ name: 'empty settings use home', host: '', git: '', cloneRoot: undefined },
		{ name: 'null settings use home', host: null, git: null, cloneRoot: undefined },
	]) {
		test(`clone directory precedence: ${scenario.name}`, () => runWithFakedTimers({}, async () => {
			const { calls, configuration, sharing } = fixture();
			await configuration.setUserConfiguration(AgentHostDefaultCloneDirectorySettingId, scenario.host);
			await configuration.setUserConfiguration(gitDefaultCloneDirectorySetting, scenario.git);
			await sharing.setEnabled(true);
			await timeout(0);
			assert.deepStrictEqual(calls, [{
				options: { ...expectedOptions, ...(scenario.cloneRoot ? { cloneRoot: scenario.cloneRoot } : {}) }, withdrawingAccountId: undefined,
			}]);
		}));
	}

	test('updates the clone root without withdrawing the registration and restores the default when cleared', () => runWithFakedTimers({}, async () => {
		const { calls, configuration, sharing } = fixture();
		await sharing.setEnabled(true);
		await timeout(0);
		for (const [setting, value] of [
			[gitDefaultCloneDirectorySetting, '~/code'],
			[AgentHostDefaultCloneDirectorySettingId, '~/agents'],
			[gitDefaultCloneDirectorySetting, '~/new-code'],
			[AgentHostDefaultCloneDirectorySettingId, ''],
			[gitDefaultCloneDirectorySetting, null],
		] as const) {
			await configuration.setUserConfiguration(setting, value);
			configuration.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
				override affectsConfiguration(section: string) { return section === setting; }
			}());
			await timeout(0);
		}
		assert.deepStrictEqual(calls, [
			{ options: expectedOptions, withdrawingAccountId: undefined },
			{ options: { ...expectedOptions, cloneRoot: '~/code' }, withdrawingAccountId: undefined },
			{ options: { ...expectedOptions, cloneRoot: '~/agents' }, withdrawingAccountId: undefined },
			{ options: { ...expectedOptions, cloneRoot: '~/agents' }, withdrawingAccountId: undefined },
			{ options: { ...expectedOptions, cloneRoot: '~/new-code' }, withdrawingAccountId: undefined },
			{ options: expectedOptions, withdrawingAccountId: undefined },
		]);
	}));

	for (const [setting, option] of [
		[disableRepositoryMetadataSetting, 'disableRepositoryMetadata'],
	] as const) {
		for (const scenario of [
			{ name: 'local user opt-in in Insiders', config: { value: false, userLocalValue: true }, enabled: true },
			{ name: 'application user opt-in', config: { value: true, applicationValue: true }, enabled: true },
			{ name: 'local user refusal overrides application opt-in', config: { applicationValue: true, userLocalValue: false }, enabled: false },
			{ name: 'workspace value', config: { value: true, workspaceValue: true }, enabled: false },
			{ name: 'workspace folder value', config: { value: true, workspaceFolderValue: true }, enabled: false },
			{ name: 'remote user value', config: { value: true, userRemoteValue: true }, enabled: false },
			{ name: 'default value', config: { value: true, defaultValue: true }, enabled: false },
		]) {
			test(`uses only explicit local-user ${option}: ${scenario.name}`, () => runWithFakedTimers({}, async () => {
				const { calls, sharing } = fixture({ localSetting: setting, localSettingConfig: scenario.config });
				await sharing.setEnabled(true);
				await timeout(0);
				assert.deepStrictEqual(calls, [{
					options: { ...expectedOptions, ...(scenario.enabled ? { [option]: true } : {}) },
					withdrawingAccountId: undefined,
				}]);
			}));
		}

		test(`reconfigures when ${option} changes`, () => runWithFakedTimers({}, async () => {
			const { calls, configuration, sharing } = fixture();
			await sharing.setEnabled(true);
			await timeout(0);
			for (const enabled of [true, false]) {
				await configuration.setUserConfiguration(setting, enabled);
				configuration.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
					override affectsConfiguration(section: string) { return section === setting; }
				}());
				await timeout(0);
			}
			assert.deepStrictEqual(calls, [
				{ options: expectedOptions, withdrawingAccountId: undefined },
				...(option === 'disableRepositoryMetadata' ? [] : [{ options: undefined, withdrawingAccountId: 'account' }]),
				{ options: { ...expectedOptions, [option]: true }, withdrawingAccountId: undefined },
				...(option === 'disableRepositoryMetadata' ? [] : [{ options: undefined, withdrawingAccountId: 'account' }]),
				{ options: expectedOptions, withdrawingAccountId: undefined },
			]);
		}));

		test(`changing ${option} does not enable sharing`, () => runWithFakedTimers({}, async () => {
			const { calls, configuration, sharing } = fixture();
			await configuration.setUserConfiguration(setting, true);
			configuration.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
				override affectsConfiguration(section: string) { return section === setting; }
			}());
			await timeout(0);
			assert.deepStrictEqual({ calls, state: sharing.state.get() }, { calls: [], state: 'disabled' });
		}));
	}

	for (const enabled of [true, false]) {
		test(`uses the effective local credential setting: ${enabled}`, () => runWithFakedTimers({}, async () => {
			const { calls, configuration, sharing } = fixture();
			await configuration.setUserConfiguration(localCredentialSetting, enabled);
			await sharing.setEnabled(true);
			assert.deepStrictEqual({
				registration: calls.map(call => call.options?.useLocalCredentials === true),
				localHost: resolveAgentHostConfigurationSyncPatch(configuration, AgentHostConfigurationSyncTarget.Local)[MissionControlUseLocalCredentialsConfigKey],
				remoteHost: resolveAgentHostConfigurationSyncPatch(configuration, AgentHostConfigurationSyncTarget.Remote)[MissionControlUseLocalCredentialsConfigKey],
			}, { registration: [enabled], localHost: enabled, remoteHost: undefined });
		}));
	}

	test('disabling GitHub Environments withdraws sharing and blocks stale activation', () => runWithFakedTimers({}, async () => {
		const { calls, configuration, sharing } = fixture();
		await sharing.setEnabled(true);
		await configuration.setUserConfiguration(GitHubEnvironmentsEnabledSettingId, false);
		configuration.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
			override affectsConfiguration(section: string) { return section === GitHubEnvironmentsEnabledSettingId; }
		}());
		await timeout(0);
		await assert.rejects(sharing.setEnabled(true), sharingFailure('unavailable', /unavailable/));
		assert.deepStrictEqual({ calls, state: sharing.state.get() }, {
			calls: [
				{ options: expectedOptions, withdrawingAccountId: undefined },
				{ options: undefined, withdrawingAccountId: 'account' },
			], state: 'disabled',
		});
	}));

	test('a host-advertised SSO denial withdraws sharing and blocks stale activation', () => runWithFakedTimers({}, async () => {
		const { calls, hostPolicy, sharing } = fixture();
		await sharing.setEnabled(true);
		hostPolicy.set('requireSSOUnsatisfied', undefined);
		await timeout(0);
		await assert.rejects(sharing.setEnabled(true), sharingFailure('unavailable', /unavailable/));
		assert.deepStrictEqual({ calls, state: sharing.state.get(), enabled: sharing.enabled.get() }, {
			calls: [
				{ options: expectedOptions, withdrawingAccountId: undefined },
				{ options: undefined, withdrawingAccountId: 'account' },
			], state: 'disabled', enabled: false,
		});
	}));

	test('changing local credentials disconnects existing clients before re-registering', () => runWithFakedTimers({}, async () => {
		const { calls, configuration, sharing } = fixture();
		await sharing.setEnabled(true);
		await configuration.setUserConfiguration(localCredentialSetting, false);
		configuration.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
			override affectsConfiguration(section: string) { return section === localCredentialSetting; }
		}());
		await timeout(0);
		assert.deepStrictEqual(calls.map(call => ({
			configured: call.options !== undefined,
			localCredentials: call.options?.useLocalCredentials === true,
		})), [
			{ configured: true, localCredentials: true },
			{ configured: false, localCredentials: false },
			{ configured: true, localCredentials: false },
		]);
	}));

	test('reports a startup withdrawal failure once without retrying setup', () => runWithFakedTimers({}, async () => {
		const error = new Error('Withdrawal failed');
		const { sharing, calls, logService } = fixture({
			environmentsEnabled: false,
			existingEnvironment: 'registered-host',
			configure: async options => {
				if (!options) {
					throw error;
				}
			},
		});
		const logError = stub(logService, 'error');
		await timeout(2000);
		assert.deepStrictEqual({ state: sharing.state.get(), calls, errors: logError.args }, {
			state: 'disabled',
			calls: [{ options: undefined, withdrawingAccountId: 'account' }],
			errors: [['Mission Control configuration failed', error]],
		});
	}));

	for (const enabled of [false, true]) {
		test(`ignores removed settings when registration is ${enabled ? 'enabled' : 'disabled'}`, () => runWithFakedTimers({}, async () => {
			const { calls, starts, sharing } = fixture();
			await sharing.setEnabled(enabled);
			await timeout(0);
			assert.deepStrictEqual({ starts: starts(), calls }, {
				starts: enabled ? 1 : 0,
				calls: enabled ? [{ options: expectedOptions, withdrawingAccountId: undefined }] : [],
			});
		}));
	}

	test('registers an empty window without a test-endpoint workspace requirement', () => runWithFakedTimers({}, async () => {
		const { calls, sharing } = fixture({ emptyWindow: true });
		await sharing.setEnabled(true);
		await timeout(0);
		assert.deepStrictEqual(calls, [{ options: { ...expectedOptions, roots: [URI.file('/').fsPath, home.fsPath], projects: [] }, withdrawingAccountId: undefined }]);
	}));

	test('shares the filesystem independently of a changing local recent-folder catalogue', () => runWithFakedTimers({}, async () => {
		const { sharing, calls, createdFolders } = fixture();
		const outsideHome = URI.file('/another-drive/repository');
		sharing.setProjectFolders([outsideHome, URI.parse('vscode-remote://ssh-remote+host/project'), outsideHome]);
		await sharing.setEnabled(true);
		await timeout(0);
		sharing.setProjectFolders([joinPath(home, 'code', 'repository')]);
		await timeout(0);
		sharing.setProjectFolders([]);
		await timeout(0);
		sharing.setProjectFolders([]);
		await timeout(0);
		assert.deepStrictEqual({
			options: calls.map(call => call.options),
			createdFolders: createdFolders.map(folder => folder.path),
		}, {
			options: [
				{ ...expectedOptions, roots: [URI.file('/').fsPath, home.fsPath, outsideHome.fsPath], projects: [outsideHome.fsPath] },
				{ ...expectedOptions, roots: [URI.file('/').fsPath, home.fsPath, joinPath(home, 'code', 'repository').fsPath], projects: [joinPath(home, 'code', 'repository').fsPath] },
				{ ...expectedOptions, roots: [URI.file('/').fsPath, home.fsPath], projects: [] },
			],
			createdFolders: [],
		});
	}));

	test('omits missing recent folders and non-directories from grants and the catalogue', () => runWithFakedTimers({}, async () => {
		const { sharing, calls } = fixture({
			stat: async resource => {
				if (resource.path === '/missing') {
					throw new FileOperationError('Missing directory', FileOperationResult.FILE_NOT_FOUND);
				}
				if (resource.path === '/file/child') {
					throw new FileOperationError('Parent is not a directory', FileOperationResult.FILE_NOT_DIRECTORY);
				}
				return upcastPartial<IFileStatWithPartialMetadata>({ resource, isDirectory: resource.path !== '/file' });
			},
		});
		sharing.setProjectFolders([URI.file('/missing'), URI.file('/file'), URI.file('/file/child'), workspaceRoot]);
		await sharing.setEnabled(true);
		assert.deepStrictEqual(calls, [{ options: expectedOptions, withdrawingAccountId: undefined }]);
	}));

	test('shares readable Windows drives but starts at home without creating a directory', () => runWithFakedTimers({}, async () => {
		const windowsHome = URI.parse('file:///C:/Users/test');
		const statRequests: string[] = [];
		const { sharing, calls, createdFolders, logService } = fixture({
			windows: true, emptyWindow: true, userHome: windowsHome,
			stat: async resource => {
				statRequests.push(resource.path);
				if (resource.path === '/E:/') {
					throw createFileSystemProviderError('Drive not ready', FileSystemProviderErrorCode.Unknown);
				}
				if (!['/C:/', '/D:/', '/Z:/'].includes(resource.path)) {
					throw new FileOperationError('Drive not found', FileOperationResult.FILE_NOT_FOUND);
				}
				return upcastPartial<IFileStatWithPartialMetadata>({ resource, isDirectory: true });
			},
		});
		const warn = stub(logService, 'warn');
		await sharing.setEnabled(true);
		const driveWarnings = warn.getCalls().filter(call => call.args[0] === '[Mission Control] Excluding a drive that cannot be read from local filesystem sharing');
		assert.deepStrictEqual({ options: calls[0].options, statRequests, createdFolders, driveWarnings: driveWarnings.map(call => call.args.slice(1)) }, {
			options: {
				...expectedOptions, roots: [URI.parse('file:///C:/').fsPath, URI.parse('file:///D:/').fsPath, URI.parse('file:///Z:/').fsPath, windowsHome.fsPath],
				projects: [], defaultDirectory: windowsHome.fsPath,
			},
			statRequests: Array.from({ length: 26 }, (_, index) => `/${String.fromCharCode(65 + index)}:/`),
			createdFolders: [],
			driveWarnings: [['file:///e%3A/', 'Drive not ready']],
		});
	}));

	test('reports drive enumeration failures when no drive can be read instead of granting a partial filesystem', () => runWithFakedTimers({}, async () => {
		const { sharing, calls } = fixture({
			windows: true,
			stat: async () => { throw createFileSystemProviderError('Filesystem unavailable', FileSystemProviderErrorCode.NoPermissions); },
		});
		const error = await sharing.setEnabled(true).then(() => undefined, (error: unknown) => error);
		assert.ok(error instanceof GitHubEnvironmentSharingError);
		assert.deepStrictEqual({ message: error.message, reason: error.reason, fileErrorCode: error.fileErrorCode, state: sharing.state.get(), calls }, {
			message: 'Filesystem unavailable', reason: 'fileSystemRoot', fileErrorCode: FileSystemProviderErrorCode.NoPermissions, state: 'disabled', calls: [],
		});
	}));

	test('does not reconfigure when removed settings change', () => runWithFakedTimers({}, async () => {
		const { calls, configuration, sharing } = fixture();
		await sharing.setEnabled(true);
		await timeout(0);
		for (const setting of Object.keys(removedSettings)) {
			configuration.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
				override affectsConfiguration(section: string) { return section === setting; }
			}());
		}
		await timeout(0);
		assert.deepStrictEqual(calls, [{ options: expectedOptions, withdrawingAccountId: undefined }]);
	}));

	test('withdraws registration when the toggle is disabled', () => runWithFakedTimers({}, async () => {
		const { calls, sharing } = fixture();
		await sharing.setEnabled(true);
		await timeout(0);
		await sharing.setEnabled(false);
		await timeout(0);
		assert.deepStrictEqual(calls, [
			{ options: expectedOptions, withdrawingAccountId: undefined },
			{ options: undefined, withdrawingAccountId: 'account' },
		]);
	}));

	test('withdraws registration when AI features are hidden', () => runWithFakedTimers({}, async () => {
		const { calls, disableAI, sharing } = fixture();
		await sharing.setEnabled(true);
		await timeout(0);
		disableAI();
		await timeout(0);
		assert.deepStrictEqual(calls, [
			{ options: expectedOptions, withdrawingAccountId: undefined },
			{ options: undefined, withdrawingAccountId: 'account' },
		]);
	}));

	test('changing backends withdraws registration and requires a new opt-in', () => runWithFakedTimers({}, async () => {
		const { sharing, calls, configuration, storage } = fixture();
		await sharing.setEnabled(true);
		for (const backend of ['devTunnel', 'githubEnvironment'] as const) {
			await setBackend(configuration, backend);
			await timeout(0);
		}
		const restored = fixture({ storage });
		await timeout(0);
		assert.deepStrictEqual({
			state: sharing.state.get(), restored: restored.sharing.state.get(), restoredCalls: restored.calls, calls,
		}, {
			state: 'disabled', restored: 'disabled', restoredCalls: [],
			calls: [
				{ options: expectedOptions, withdrawingAccountId: undefined },
				{ options: undefined, withdrawingAccountId: 'account' },
				{ options: undefined, withdrawingAccountId: 'account' },
			],
		});
	}));

	test('changing the method in another window withdraws sharing in both windows', () => runWithFakedTimers({}, async () => {
		const first = fixture();
		await first.sharing.setEnabled(true);
		const second = fixture({ storage: first.storage, configuration: first.configuration });
		await timeout(0);
		await setBackend(second.configuration, 'devTunnel');
		await timeout(0);
		assert.deepStrictEqual([first, second].map(({ configuration, sharing, calls }) => ({
			backend: configuration.getValue(AgentHostRemoteConnectionsSettingId),
			state: sharing.state.get(),
			calls,
		})), [
			{
				backend: 'devTunnel', state: 'disabled', calls: [
					{ options: expectedOptions, withdrawingAccountId: undefined },
					{ options: undefined, withdrawingAccountId: 'account' },
				],
			},
			{
				backend: 'devTunnel', state: 'disabled', calls: [
					{ options: expectedOptions, withdrawingAccountId: undefined },
					{ options: undefined, withdrawingAccountId: 'account' },
				],
			},
		]);
	}));

	test('shares next to the Dev Tunnel only when asked to and restores it after window reload', () => runWithFakedTimers({}, async () => {
		const first = fixture({ backend: 'devTunnel' });
		await assert.rejects(first.sharing.setEnabled(true), /GitHub environment sharing is unavailable/);
		await first.sharing.setEnabled(true, { nextToDevTunnel: true });
		first.sharing.dispose();
		const restored = fixture({ backend: 'devTunnel', storage: first.storage });
		await timeout(0);
		assert.deepStrictEqual([first, restored].map(({ configuration, sharing, calls }) => ({
			backend: configuration.getValue(AgentHostRemoteConnectionsSettingId),
			state: sharing.state.get(),
			nextToDevTunnel: sharing.nextToDevTunnel.get(),
			calls,
		})), [
			{ backend: 'devTunnel', state: 'enabled', nextToDevTunnel: true, calls: [{ options: expectedOptions, withdrawingAccountId: undefined }] },
			{ backend: 'devTunnel', state: 'enabled', nextToDevTunnel: true, calls: [{ options: expectedOptions, withdrawingAccountId: undefined }] },
		]);
	}));

	test('keeps sharing next to the Dev Tunnel in every window when GitHub Environments become the method', () => runWithFakedTimers({}, async () => {
		const first = fixture({ backend: 'devTunnel' });
		await first.sharing.setEnabled(true, { nextToDevTunnel: true });
		const second = fixture({ storage: first.storage, configuration: first.configuration });
		await timeout(0);
		await setBackend(first.configuration, 'githubEnvironment');
		await timeout(0);
		const restored = fixture({ storage: first.storage, configuration: first.configuration });
		await timeout(0);
		assert.deepStrictEqual([first, second, restored].map(({ sharing, calls }) => ({ state: sharing.state.get(), nextToDevTunnel: sharing.nextToDevTunnel.get(), calls })), [
			{ state: 'enabled', nextToDevTunnel: false, calls: [{ options: expectedOptions, withdrawingAccountId: undefined }] },
			{ state: 'enabled', nextToDevTunnel: false, calls: [{ options: expectedOptions, withdrawingAccountId: undefined }] },
			{ state: 'enabled', nextToDevTunnel: false, calls: [{ options: expectedOptions, withdrawingAccountId: undefined }] },
		]);
	}));

	test('disabling GitHub Environments while they become the method withdraws sharing next to the Dev Tunnel', () => runWithFakedTimers({}, async () => {
		const { calls, configuration, sharing } = fixture({ backend: 'devTunnel' });
		await sharing.setEnabled(true, { nextToDevTunnel: true });
		await configuration.setUserConfiguration(AgentHostRemoteConnectionsSettingId, 'githubEnvironment');
		await configuration.setUserConfiguration(GitHubEnvironmentsEnabledSettingId, false);
		configuration.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
			override affectsConfiguration(section: string) { return section === AgentHostRemoteConnectionsSettingId || section === GitHubEnvironmentsEnabledSettingId; }
		}());
		await timeout(0);
		assert.deepStrictEqual({ calls, state: sharing.state.get(), nextToDevTunnel: sharing.nextToDevTunnel.get() }, {
			calls: [
				{ options: expectedOptions, withdrawingAccountId: undefined },
				{ options: undefined, withdrawingAccountId: 'account' },
			], state: 'disabled', nextToDevTunnel: false,
		});
	}));

	test('a failed registration next to the Dev Tunnel is not restored', () => runWithFakedTimers({}, async () => {
		const { sharing, storage } = fixture({
			backend: 'devTunnel',
			configure: async options => { if (options) { throw new Error('Registration failed'); } },
		});
		await assert.rejects(sharing.setEnabled(true, { nextToDevTunnel: true }), /Could not set up GitHub environment sharing/);
		const restored = fixture({ backend: 'devTunnel', storage });
		await timeout(0);
		assert.deepStrictEqual({ nextToDevTunnel: sharing.nextToDevTunnel.get(), restored: restored.sharing.nextToDevTunnel.get(), restoredCalls: restored.calls }, {
			nextToDevTunnel: false, restored: false, restoredCalls: [],
		});
	}));

	for (const backend of ['githubEnvironment', 'missionControl'] as const) {
		test(`restores an explicit sharing choice after window reload (${backend})`, () => runWithFakedTimers({}, async () => {
			const first = fixture({ backend });
			await first.sharing.setEnabled(true);
			first.sharing.dispose();
			const restored = fixture({ backend, storage: first.storage });
			await timeout(0);
			assert.deepStrictEqual({ state: restored.sharing.state.get(), calls: restored.calls }, {
				state: 'enabled', calls: [{ options: expectedOptions, withdrawingAccountId: undefined }],
			});
		}));
	}

	test('reconfigures after the native host restarts', () => runWithFakedTimers({}, async () => {
		const { sharing, calls, hostStarted } = fixture();
		await sharing.setEnabled(true);
		hostStarted.fire();
		await timeout(0);
		assert.deepStrictEqual({ state: sharing.state.get(), calls }, {
			state: 'enabled', calls: [
				{ options: expectedOptions, withdrawingAccountId: undefined },
				{ options: expectedOptions, withdrawingAccountId: undefined },
			],
		});
	}));

	test('allows cancelling registration while authentication is pending', () => runWithFakedTimers({}, async () => {
		const sessions = new DeferredPromise<readonly AuthenticationSession[]>();
		const { sharing, calls } = fixture({ getSessions: () => sessions.p });
		const enabling = sharing.setEnabled(true);
		assert.strictEqual(sharing.state.get(), 'connecting');
		await sharing.setEnabled(false);
		sessions.complete([session]);
		await enabling;
		assert.deepStrictEqual({ state: sharing.state.get(), calls }, { state: 'disabled', calls: [] });
	}));

	test('does not restore sharing in another window before explicit enablement succeeds', () => runWithFakedTimers({}, async () => {
		const sessions = new DeferredPromise<readonly AuthenticationSession[]>();
		const first = fixture({ getSessions: () => sessions.p });
		const enabling = first.sharing.setEnabled(true);
		const other = fixture({ storage: first.storage });
		await timeout(0);
		assert.deepStrictEqual({ state: other.sharing.state.get(), calls: other.calls }, { state: 'disabled', calls: [] });
		sessions.complete([session]);
		await enabling;
	}));

	test('withdraws in-flight registration without publishing a stale enabled state', () => runWithFakedTimers({}, async () => {
		const configuring = new DeferredPromise<void>();
		const { sharing, calls } = fixture({ configure: options => options ? configuring.p : Promise.resolve() });
		const enabling = sharing.setEnabled(true);
		await timeout(0);
		await sharing.setEnabled(false);
		configuring.complete();
		await enabling;
		assert.deepStrictEqual({ state: sharing.state.get(), calls }, {
			state: 'disabled', calls: [
				{ options: expectedOptions, withdrawingAccountId: undefined },
				{ options: undefined, withdrawingAccountId: 'account' },
			],
		});
	}));

	test('failed registration rejects and clears the remembered opt-in', () => runWithFakedTimers({}, async () => {
		const { sharing, calls, storage } = fixture({
			configure: async options => { if (options) { throw new Error('Registration failed'); } },
		});
		await assert.rejects(sharing.setEnabled(true), /Could not set up GitHub environment sharing/);
		const restored = fixture({ storage });
		await timeout(0);
		assert.deepStrictEqual({ state: sharing.state.get(), restoredCalls: restored.calls, calls }, {
			state: 'disabled', restoredCalls: [], calls: [
				{ options: expectedOptions, withdrawingAccountId: undefined },
				{ options: undefined, withdrawingAccountId: 'account' },
			],
		});
	}));

	test('explains rate-limited registration without retrying', () => runWithFakedTimers({}, async () => {
		const { sharing, calls } = fixture({
			configure: async options => { if (options) { throw Object.assign(new Error('Rate limited'), { status: 429 }); } },
		});
		await assert.rejects(sharing.setEnabled(true), /GitHub is limiting requests right now/);
		assert.strictEqual(calls.filter(call => call.options).length, 1);
	}));

	for (const replacementFails of [false, true]) {
		test(`waits for the replacement configuration when the original enable attempt fails (${replacementFails ? 'failure' : 'success'})`, () => runWithFakedTimers({}, async () => {
			const first = new DeferredPromise<void>();
			const replacement = new DeferredPromise<void>();
			let attempts = 0;
			const { sharing, calls, storage } = fixture({
				configure: options => !options ? Promise.resolve() : ++attempts === 1 ? first.p : replacement.p,
			});
			const error = new Error('Replacement rejected');
			let settled = false;
			const enabling = sharing.setEnabled(true).finally(() => { settled = true; });
			const outcome = replacementFails
				? assert.rejects(enabling, failure => failure instanceof Error && failure.cause === error)
				: enabling;
			await timeout(0);
			sharing.setProjectFolders([]);
			await timeout(0);
			first.error(new Error('Superseded connection failed'));
			await timeout(0);
			const pending = { state: sharing.state.get(), settled };
			if (replacementFails) {
				replacement.error(error);
			} else {
				replacement.complete();
			}
			await outcome;
			await timeout(0);
			const restored = fixture({ storage });
			await timeout(0);
			assert.deepStrictEqual({
				pending, state: sharing.state.get(), attempts,
				withdrawals: calls.filter(call => !call.options).length,
				restored: restored.sharing.state.get(),
			}, {
				pending: { state: 'connecting', settled: false },
				state: replacementFails ? 'disabled' : 'enabled',
				attempts: 2,
				withdrawals: replacementFails ? 1 : 0,
				restored: replacementFails ? 'disabled' : 'enabled',
			});
		}));
	}

	test('retries transient enable failures with bounded backoff while staying connecting', () => runWithFakedTimers({}, async () => {
		const started = Date.now();
		const attempts: { delay: number; state: string }[] = [];
		const { sharing } = fixture({
			configure: async options => {
				if (options) {
					attempts.push({ delay: Date.now() - started, state: sharing.state.get() });
					if (attempts.length < 3) {
						throw new TypeError('fetch failed', {
							cause: new Error('Dispatcher failed', {
								cause: Object.assign(new Error('Network failure'), { code: 'ETIMEDOUT' }),
							}),
						});
					}
				}
			},
		});
		await sharing.setEnabled(true);
		assert.deepStrictEqual({ attempts, state: sharing.state.get() }, {
			attempts: [{ delay: 0, state: 'connecting' }, { delay: 500, state: 'connecting' }, { delay: 1500, state: 'connecting' }],
			state: 'enabled',
		});
	}));

	test('rejects once after exhausting enable retries and preserves the original timeout', () => runWithFakedTimers({}, async () => {
		const error = Object.assign(new Error('Mission Control WPS socket error'), { code: 'ETIMEDOUT' });
		const { sharing, calls, storage } = fixture({
			configure: async options => { if (options) { throw error; } },
		});
		await assert.rejects(sharing.setEnabled(true), failure => failure instanceof Error
			&& failure.message === 'The connection timed out. Please try again.' && failure.cause === error);
		const restored = fixture({ storage });
		await timeout(0);
		assert.deepStrictEqual({
			state: sharing.state.get(),
			attempts: calls.filter(call => call.options).length,
			withdrawals: calls.filter(call => !call.options).length,
			restoredCalls: restored.calls,
		}, { state: 'disabled', attempts: 3, withdrawals: 1, restoredCalls: [] });
	}));

	for (const status of [401, 403]) {
		test(`does not retry an authentication or policy rejection (${status})`, () => runWithFakedTimers({}, async () => {
			const error = Object.assign(new Error('Mission Control WPS socket error'), { status });
			const { sharing, calls } = fixture({
				configure: async options => { if (options) { throw error; } },
			});
			await assert.rejects(sharing.setEnabled(true), sharingFailure('connection', status === 401 ? /Sign in to GitHub again/ : /Check your account and organization settings/));
			assert.deepStrictEqual({ state: sharing.state.get(), attempts: calls.filter(call => call.options).length }, {
				state: 'disabled', attempts: 1,
			});
		}));
	}

	test('explains that a rejection requires GitHub Copilot only for an account that can sign up for it', () => runWithFakedTimers({}, async () => {
		const failures: { reason: GitHubEnvironmentSharingFailureReason; message: string }[] = [];
		for (const entitlement of [ChatEntitlement.Available, ChatEntitlement.Unavailable, ChatEntitlement.Unresolved, ChatEntitlement.Pro]) {
			const { sharing } = fixture({
				entitlement,
				configure: async options => { if (options) { throw Object.assign(new Error('Forbidden'), { status: 403, code: 'forbidden' }); } },
			});
			await sharing.setEnabled(true).catch(error => failures.push({ reason: error.reason, message: error.message }));
		}
		const copilotRequired = { reason: 'copilotRequired', message: 'Sharing this computer as a GitHub environment requires GitHub Copilot. Set up Copilot or use a Dev Tunnel.' };
		assert.deepStrictEqual(failures.map(failure => failure.reason === 'connection' ? { reason: failure.reason } : failure), [copilotRequired, { reason: 'connection' }, { reason: 'connection' }, { reason: 'connection' }]);
	}));

	test('explains how to recover from an Agent Host account mismatch without retrying', () => runWithFakedTimers({}, async () => {
		const { sharing, calls } = fixture({
			configure: async options => {
				if (options) {
					throw new MissionControlOwnerMismatchError('Agent Host already belongs to another local account');
				}
			},
		});
		await assert.rejects(sharing.setEnabled(true), sharingFailure('ownerMismatch', /Restart VS Code to share it with another account/));
		assert.deepStrictEqual({ state: sharing.state.get(), attempts: calls.filter(call => call.options).length }, {
			state: 'disabled', attempts: 1,
		});
	}));

	for (const backgroundFails of [false, true]) {
		for (const enableFails of [false, true]) {
			test(`keeps a new enable operation separate from an in-flight background restore (background ${backgroundFails ? 'fails' : 'succeeds'}, enable ${enableFails ? 'fails' : 'succeeds'})`, () => runWithFakedTimers({}, async () => {
				const first = fixture();
				await first.sharing.setEnabled(true);
				first.sharing.dispose();
				const background = new DeferredPromise<void>();
				let attempts = 0;
				const { sharing, calls } = fixture({
					storage: first.storage,
					configure: async options => {
						if (options && ++attempts === 1) {
							await background.p;
						} else if (options && enableFails) {
							throw new Error('Enable failed');
						}
					},
				});
				await timeout(0);
				await sharing.setEnabled(false);
				let settled = false;
				const enabling = sharing.setEnabled(true).finally(() => { settled = true; });
				const outcome = enableFails ? assert.rejects(enabling, /Could not set up GitHub environment sharing/) : enabling;
				sharing.setProjectFolders([]);
				await timeout(0);
				const pending = { state: sharing.state.get(), settled };
				if (backgroundFails) {
					background.error(new Error('Restore failed'));
				} else {
					background.complete();
				}
				await outcome;
				await timeout(0);
				assert.deepStrictEqual({
					pending, state: sharing.state.get(), attempts,
					withdrawals: calls.filter(call => !call.options).length,
				}, {
					pending: { state: 'connecting', settled: false },
					state: enableFails ? 'disabled' : 'enabled',
					attempts: 2,
					withdrawals: enableFails ? 2 : 1,
				});
			}));
		}
	}

	{
		const setting = MissionControlUseLocalCredentialsSettingId;
		test(`applies ${setting} changes that withdraw an in-flight enable without dropping the new configuration`, () => runWithFakedTimers({}, async () => {
			const configuring = new DeferredPromise<void>();
			let attempts = 0;
			const { sharing, calls, configuration } = fixture({
				configure: options => options && ++attempts === 1 ? configuring.p : Promise.resolve(),
			});
			const enabling = sharing.setEnabled(true);
			await timeout(0);
			await configuration.setUserConfiguration(setting, false);
			configuration.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
				override affectsConfiguration(section: string) { return section === setting; }
			}());
			await timeout(0);
			configuring.complete();
			await enabling;
			await timeout(0);
			assert.deepStrictEqual({
				state: sharing.state.get(),
				calls: calls.map(call => call.options ? { useLocalCredentials: call.options.useLocalCredentials === true } : { withdrawingAccountId: call.withdrawingAccountId }),
			}, {
				state: 'enabled',
				calls: [
					{ useLocalCredentials: true },
					{ withdrawingAccountId: 'account' },
					{ useLocalCredentials: false },
				],
			});
		}));
	}

	for (const queuedBehindRestore of [false, true]) {
		test(`renaming during enable is handled by that enable operation (${queuedBehindRestore ? 'queued behind restore' : 'active'})`, () => runWithFakedTimers({}, async () => {
			const first = fixture();
			if (queuedBehindRestore) {
				await first.sharing.setEnabled(true);
			}
			first.sharing.dispose();
			const configuring = new DeferredPromise<void>();
			let attempts = 0;
			const { sharing, calls } = fixture({
				storage: first.storage,
				configure: options => options && ++attempts === 1 ? configuring.p : Promise.resolve(),
			});
			if (queuedBehindRestore) {
				await timeout(0);
				await sharing.setEnabled(false);
			}
			const enabling = sharing.setEnabled(true);
			await timeout(0);
			const renaming = sharing.setEnvironmentName('New shared name');
			await timeout(0);
			configuring.complete();
			await Promise.all([enabling, renaming]);
			await timeout(0);
			assert.deepStrictEqual({
				state: sharing.state.get(), attempts,
				names: calls.filter(call => call.options).map(call => call.options?.name),
			}, { state: 'enabled', attempts: 2, names: [undefined, 'New shared name'] });
		}));
	}

	test('turning sharing off cancels the retry delay without another attempt or failure', () => runWithFakedTimers({}, async () => {
		const { sharing, calls } = fixture({
			configure: async options => {
				if (options) {
					throw Object.assign(new Error('Connection reset'), { code: 'ECONNRESET' });
				}
			},
		});
		const enabling = sharing.setEnabled(true);
		await timeout(0);
		await sharing.setEnabled(false);
		await enabling;
		await timeout(2000);
		assert.deepStrictEqual({ state: sharing.state.get(), calls }, {
			state: 'disabled',
			calls: [
				{ options: expectedOptions, withdrawingAccountId: undefined },
				{ options: undefined, withdrawingAccountId: 'account' },
			],
		});
	}));

	test('ignores a connection failure that arrives after sharing was turned off', () => runWithFakedTimers({}, async () => {
		const configuring = new DeferredPromise<void>();
		const { sharing, calls } = fixture({ configure: options => options ? configuring.p : Promise.resolve() });
		const enabling = sharing.setEnabled(true);
		await timeout(0);
		await sharing.setEnabled(false);
		configuring.error(Object.assign(new Error('Connection timed out'), { code: 'ETIMEDOUT' }));
		await enabling;
		await timeout(2000);
		assert.deepStrictEqual({ state: sharing.state.get(), calls }, {
			state: 'disabled',
			calls: [
				{ options: expectedOptions, withdrawingAccountId: undefined },
				{ options: undefined, withdrawingAccountId: 'account' },
			],
		});
	}));

	test('preserves host cancellation without retrying or translating it to a connection error', () => runWithFakedTimers({}, async () => {
		const { sharing, calls } = fixture({
			configure: async options => { if (options) { throw new CancellationError(); } },
		});
		await assert.rejects(sharing.setEnabled(true), isCancellationError);
		assert.deepStrictEqual({ state: sharing.state.get(), attempts: calls.filter(call => call.options).length }, {
			state: 'disabled', attempts: 1,
		});
	}));

	for (const message of ['fetch failed', 'Mission Control WPS connection closed before joining control group']) {
		for (const trigger of ['window reload', 'host restart'] as const) {
			test(`logs background configuration failure without notifying after ${trigger}: ${message}`, () => runWithFakedTimers({}, async () => {
				const error = new Error(message);
				let failing = false;
				const configure = async (options: IMissionControlOptions | undefined) => {
					if (options && failing) {
						throw error;
					}
				};
				const first = fixture({ configure });
				await first.sharing.setEnabled(true);
				await timeout(0);
				failing = true;
				if (trigger === 'window reload') {
					first.sharing.dispose();
				}
				const current = trigger === 'window reload' ? fixture({ storage: first.storage, configure }) : first;
				const logError = stub(current.logService, 'error');
				const notify = stub(current.notificationService, 'notify').callThrough();
				current.calls.length = 0;
				if (trigger === 'host restart') {
					current.hostStarted.fire();
				}
				await timeout(0);
				assert.deepStrictEqual({
					state: current.sharing.state.get(),
					calls: current.calls,
					loggedErrors: logError.args,
					notifications: notify.callCount,
				}, {
					state: 'disabled',
					calls: [
						{ options: expectedOptions, withdrawingAccountId: undefined },
						{ options: undefined, withdrawingAccountId: 'account' },
					],
					loggedErrors: [['Mission Control configuration failed', error]],
					notifications: 0,
				});
			}));
		}
	}

	test('logs background withdrawal failure without notifying', () => runWithFakedTimers({}, async () => {
		const error = new Error('fetch failed');
		const { sharing, disableAI, logService, notificationService } = fixture({
			configure: async options => {
				if (!options) {
					throw error;
				}
			},
		});
		await sharing.setEnabled(true);
		await timeout(0);
		const logError = stub(logService, 'error');
		const notify = stub(notificationService, 'notify').callThrough();
		disableAI();
		await timeout(0);
		assert.deepStrictEqual({
			state: sharing.state.get(),
			loggedErrors: logError.args,
			notifications: notify.callCount,
		}, {
			state: 'disabled',
			loggedErrors: [['Mission Control withdrawal failed', error]],
			notifications: 0,
		});
	}));

	test('prompts for GitHub sign-in only when explicitly enabled', () => runWithFakedTimers({}, async () => {
		const { sharing, calls } = fixture({ getSessions: async () => [] });
		await sharing.setEnabled(true);
		assert.deepStrictEqual(calls, [{ options: expectedOptions, withdrawingAccountId: undefined }]);
	}));

	test('withdraws immediately when the sharing account signs out', () => runWithFakedTimers({}, async () => {
		const { sharing, calls, sessionsChanged } = fixture();
		await sharing.setEnabled(true);
		sessionsChanged.fire({ providerId: 'github', label: 'GitHub', event: { removed: [session], added: undefined, changed: undefined } });
		assert.deepStrictEqual({ state: sharing.state.get(), calls }, {
			state: 'disabled', calls: [
				{ options: expectedOptions, withdrawingAccountId: undefined },
				{ options: undefined, withdrawingAccountId: 'account' },
			],
		});
	}));

	test('does not register an ambiguous account or bypass disabled AI', () => runWithFakedTimers({}, async () => {
		const ambiguous = fixture({ getSessions: async () => [session, { ...session, account: { id: 'second', label: 'Second' } }] });
		await assert.rejects(ambiguous.sharing.setEnabled(true), sharingFailure('multipleAccounts', /Select a GitHub account for Copilot/));
		const hidden = fixture();
		hidden.disableAI();
		await assert.rejects(hidden.sharing.setEnabled(true), sharingFailure('unavailable', /sharing is unavailable/));
		assert.deepStrictEqual({ ambiguous: ambiguous.calls, hidden: hidden.calls }, { ambiguous: [], hidden: [] });
	}));

	const copilotAccount: IDefaultAccount = {
		authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false },
		accountName: session.account.label,
		sessionId: 'copilot-session',
		enterprise: false,
	};
	const copilotSession: AuthenticationSession = { ...session, id: copilotAccount.sessionId, scopes: ['read:user'], accessToken: 'copilot-token' };
	const otherSession: AuthenticationSession = { ...session, id: 'other-session', account: { id: 'other', label: 'Other' }, accessToken: 'other-token' };

	test('uses the Copilot account with sharing scopes when multiple GitHub accounts are signed in', () => runWithFakedTimers({}, async () => {
		const getSessions = stub().callsFake(async (_providerId: string, scopes?: readonly string[]) => scopes ? [otherSession, session] : [otherSession, copilotSession, session]);
		const { sharing, calls } = fixture({ defaultAccount: copilotAccount, getSessions });
		await sharing.setEnabled(true);
		assert.deepStrictEqual({
			state: sharing.state.get(),
			calls,
			sessionRequests: getSessions.args,
		}, {
			state: 'enabled',
			calls: [{ options: expectedOptions, withdrawingAccountId: undefined }],
			sessionRequests: [
				['github', undefined, undefined, true],
				['github', [...session.scopes], { account: session.account }, true],
			],
		});
	}));

	test('requests missing sharing scopes for the Copilot account instead of using another account', () => runWithFakedTimers({}, async () => {
		const createSession = stub().resolves(session);
		const { sharing, calls } = fixture({
			defaultAccount: copilotAccount,
			getSessions: async (_providerId, scopes) => scopes ? [otherSession] : [otherSession, copilotSession],
			createSession,
		});
		await sharing.setEnabled(true);
		assert.deepStrictEqual({ calls, signIn: createSession.args }, {
			calls: [{ options: expectedOptions, withdrawingAccountId: undefined }],
			signIn: [['github', [...session.scopes], { account: session.account }]],
		});
	}));

	test('rejects sign-in to a different account when requesting sharing scopes', () => runWithFakedTimers({}, async () => {
		const { sharing, calls } = fixture({
			defaultAccount: copilotAccount,
			getSessions: async (_providerId, scopes) => scopes ? [] : [copilotSession],
			createSession: async () => otherSession,
		});
		await assert.rejects(sharing.setEnabled(true), sharingFailure('accountMismatch', /Sign in with the selected Copilot account/));
		assert.deepStrictEqual({ state: sharing.state.get(), calls }, { state: 'disabled', calls: [] });
	}));

	for (const [error, label] of [[new Error('Cancelled'), 'object'], ['Cancelled', 'string'], [new CancellationError(), 'CancellationError']] as const) {
		test(`normalizes GitHub sign-in cancellation (${label})`, () => runWithFakedTimers({}, async () => {
			const { sharing, calls, storage } = fixture({
				defaultAccount: copilotAccount,
				getSessions: async (_providerId, scopes) => scopes ? [] : [copilotSession],
				createSession: async () => { throw error; },
			});
			await assert.rejects(sharing.setEnabled(true), isCancellationError);
			const restored = fixture({ storage });
			await timeout(0);
			assert.deepStrictEqual({ state: sharing.state.get(), calls, restoredCalls: restored.calls }, {
				state: 'disabled', calls: [], restoredCalls: [],
			});
		}));
	}

	for (const [defaultAccount, reason] of [
		[{ ...copilotAccount, sessionId: 'missing' }, 'accountUnavailable'],
		[{ ...copilotAccount, authenticationProvider: { id: 'github-enterprise', name: 'GitHub Enterprise', enterprise: true } }, 'nonGitHubAccount'],
	] as const) {
		test(`does not fall back to another account when the Copilot account is unavailable (${defaultAccount.authenticationProvider.id}, ${defaultAccount.sessionId})`, () => runWithFakedTimers({}, async () => {
			const { sharing, calls } = fixture({ defaultAccount });
			await assert.rejects(sharing.setEnabled(true), sharingFailure(reason, /Copilot account/));
			assert.deepStrictEqual({ state: sharing.state.get(), calls }, { state: 'disabled', calls: [] });
		}));
	}

	test('does not use a Microsoft default account for sharing', () => runWithFakedTimers({}, async () => {
		const { sharing, calls } = fixture({
			defaultAccount: { authenticationProvider: { id: 'microsoft', name: 'Microsoft', enterprise: false }, accountName: 'alice', sessionId: copilotSession.id, enterprise: false },
		});
		await assert.rejects(sharing.setEnabled(true), sharingFailure('nonGitHubAccount', /Copilot account/));
		assert.deepStrictEqual({ state: sharing.state.get(), calls }, { state: 'disabled', calls: [] });
	}));

	for (const account of [null, { ...copilotAccount, sessionId: otherSession.id, accountName: otherSession.account.label }]) {
		test(`withdraws sharing on Copilot ${account ? 'account change' : 'sign-out'} and requires a new opt-in`, () => runWithFakedTimers({}, async () => {
			const { sharing, calls, storage, changeDefaultAccount } = fixture({
				defaultAccount: copilotAccount,
				getSessions: async (_providerId, scopes) => scopes ? [session, otherSession] : [copilotSession, session, otherSession],
			});
			await sharing.setEnabled(true);
			changeDefaultAccount(account);
			await timeout(0);
			const restored = fixture({ storage });
			await timeout(0);
			assert.deepStrictEqual({ state: sharing.state.get(), calls, restoredCalls: restored.calls }, {
				state: 'disabled',
				calls: [
					{ options: expectedOptions, withdrawingAccountId: undefined },
					{ options: undefined, withdrawingAccountId: session.account.id },
				],
				restoredCalls: [],
			});
		}));
	}

	test('does not register a stale Copilot account after it changes during authentication', () => runWithFakedTimers({}, async () => {
		const sessions = new DeferredPromise<readonly AuthenticationSession[]>();
		const { sharing, calls, changeDefaultAccount } = fixture({
			defaultAccount: copilotAccount,
			getSessions: () => sessions.p,
		});
		const enabling = sharing.setEnabled(true);
		await timeout(0);
		changeDefaultAccount({ ...copilotAccount, sessionId: otherSession.id, accountName: otherSession.account.label });
		sessions.complete([copilotSession, session]);
		await enabling;
		await timeout(0);
		assert.deepStrictEqual({ state: sharing.state.get(), calls }, { state: 'disabled', calls: [] });
	}));

	test('requires fresh consent when selecting Copilot after sharing with a fallback account', () => runWithFakedTimers({}, async () => {
		let sessions = [session];
		const { sharing, calls, storage, changeDefaultAccount } = fixture({ getSessions: async () => sessions });
		await sharing.setEnabled(true);
		sessions = [otherSession];
		changeDefaultAccount({ ...copilotAccount, accountName: otherSession.account.label, sessionId: otherSession.id });
		sharing.setProjectFolders([workspaceRoot]);
		await timeout(0);
		const restored = fixture({ storage });
		await timeout(0);
		assert.deepStrictEqual({ state: sharing.state.get(), calls, restoredCalls: restored.calls }, {
			state: 'disabled',
			calls: [
				{ options: expectedOptions, withdrawingAccountId: undefined },
				{ options: undefined, withdrawingAccountId: session.account.id },
			],
			restoredCalls: [],
		});
	}));

	test('restoring sharing does not prompt for missing scopes or use another account', () => runWithFakedTimers({}, async () => {
		const first = fixture();
		await first.sharing.setEnabled(true);
		first.sharing.dispose();
		const createSession = stub().resolves(session);
		const { sharing, calls } = fixture({
			storage: first.storage,
			defaultAccount: copilotAccount,
			getSessions: async (_providerId, scopes) => scopes ? [otherSession] : [copilotSession, otherSession],
			createSession,
		});
		await timeout(0);
		assert.deepStrictEqual({ state: sharing.state.get(), calls, signIn: createSession.args }, { state: 'disabled', calls: [], signIn: [] });
	}));

	test('does not withdraw sharing when the Copilot session changes for the same account', () => runWithFakedTimers({}, async () => {
		const { sharing, calls, changeDefaultAccount } = fixture({
			defaultAccount: copilotAccount,
			getSessions: async (_providerId, scopes) => scopes ? [session] : [copilotSession, session],
		});
		await sharing.setEnabled(true);
		changeDefaultAccount({ ...copilotAccount, sessionId: session.id });
		await timeout(0);
		assert.deepStrictEqual({ state: sharing.state.get(), calls }, {
			state: 'enabled', calls: [
				{ options: expectedOptions, withdrawingAccountId: undefined },
				{ options: expectedOptions, withdrawingAccountId: undefined },
			],
		});
	}));

	test('recovers sharing after atomic session replacement and delayed Copilot reconciliation', () => runWithFakedTimers({}, async () => {
		let sessions = [copilotSession, session];
		const { sharing, calls, sessionsChanged, changeDefaultAccount } = fixture({
			defaultAccount: copilotAccount,
			getSessions: async (_providerId, scopes) => scopes ? sessions.filter(candidate => candidate.scopes.length === session.scopes.length) : sessions,
		});
		await sharing.setEnabled(true);
		const replacement = { ...session, id: 'replacement-session', accessToken: 'replacement-token' };
		sessions = [replacement];
		sessionsChanged.fire({
			providerId: 'github', label: 'GitHub',
			event: { removed: [copilotSession, session], added: [replacement], changed: undefined },
		});
		await timeout(100);
		changeDefaultAccount({ ...copilotAccount, sessionId: replacement.id });
		await timeout(0);
		assert.deepStrictEqual({ state: sharing.state.get(), calls }, {
			state: 'enabled',
			calls: [
				{ options: expectedOptions, withdrawingAccountId: undefined },
				{ options: undefined, withdrawingAccountId: session.account.id },
				{ options: { ...expectedOptions, credential: replacement.accessToken }, withdrawingAccountId: undefined },
			],
		});
	}));
});

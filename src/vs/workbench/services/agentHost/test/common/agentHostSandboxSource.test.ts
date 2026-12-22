/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { isUUID } from '../../../../../base/common/uuid.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentHostClientConnectionKind } from '../../../../../platform/agentHost/common/agentHostTelemetry.js';
import { AgentHostSandboxConfigKey, sandboxConfigSchema, type ISandboxSourceEntry } from '../../../../../platform/agentHost/common/sandboxConfigSchema.js';
import { type IRootConfigChangedAction } from '../../../../../platform/agentHost/common/state/sessionActions.js';
import type { IAgentSubscription } from '../../../../../platform/agentHost/common/state/agentSubscription.js';
import type { RootState } from '../../../../../platform/agentHost/common/state/sessionState.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, type IConfigurationNode, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { AgentNetworkDomainSettingId } from '../../../../../platform/networkFilter/common/settings.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { AgentSandboxSettingId } from '../../../../../platform/sandbox/common/settings.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { toUserDataProfile } from '../../../../../platform/userDataProfile/common/userDataProfile.js';
import { APPLY_ALL_PROFILES_SETTING, type IWorkbenchConfigurationService } from '../../../configuration/common/configuration.js';
import { UserDataProfileService } from '../../../userDataProfile/common/userDataProfileService.js';
import { TestUserDataProfileService } from '../../../../test/common/workbenchTestServices.js';
import { AgentHostSandboxSource, readSandboxSourceEntry } from '../../common/agentHostSandboxSource.js';

suite('AgentHostSandboxSource', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('readSandboxSourceEntry separates policy from non-policy values and filters non-local paths to denials only', () => {
		const paths = { readwritePaths: ['/work'], readonlyPaths: ['/docs'], deniedPaths: ['/private'] };
		const linux = { allowRead: ['/tmp/r'], allowWrite: ['/tmp/w'], denyRead: ['/etc/shadow'], denyWrite: [] };
		const settings = new class extends TestConfigurationService {
			override inspect<T>(key: string) {
				const base = super.inspect<T>(key);
				if (key === AgentSandboxSettingId.AgentSandboxEnabled) {
					return { ...base, defaultValue: 'on' as T, userValue: undefined, userLocalValue: undefined, policyValue: 'on' as T };
				}
				if (key === AgentSandboxSettingId.AgentSandboxAllowNetwork) {
					return { ...base, userValue: undefined, userLocalValue: undefined, defaultValue: true as T, workspaceValue: false as T, policyValue: false as T };
				}
				return base;
			}
		}({
			[AgentSandboxSettingId.AgentSandboxAllowLocalNetwork]: true,
			[AgentSandboxSettingId.AgentSandboxUserConfiguredPaths]: paths,
			[AgentSandboxSettingId.AgentSandboxLinuxFileSystem]: linux,
			[AgentSandboxSettingId.AgentSandboxAdvancedRuntime]: { enableWeakerNestedSandbox: true },
			[AgentNetworkDomainSettingId.AllowedNetworkDomains]: ['example.com'],
		});

		const local = readSandboxSourceEntry(settings, AgentHostClientConnectionKind.Local);
		const ssh = readSandboxSourceEntry(settings, AgentHostClientConnectionKind.SSH);

		assert.deepStrictEqual({ local, ssh }, {
			local: {
				rules: {
					enabled: 'on',
					allowNetwork: true,
					allowLocalNetwork: true,
					'fileSystem.userConfiguredPaths': paths,
					'fileSystem.linux': linux,
					'advanced.runtime': { enableWeakerNestedSandbox: true },
					allowedNetworkDomains: ['example.com'],
				},
				policy: {
					enabled: 'on',
					allowNetwork: false,
				},
			},
			ssh: {
				rules: {
					enabled: 'on',
					allowNetwork: true,
					allowLocalNetwork: true,
					'fileSystem.userConfiguredPaths': { deniedPaths: ['/private'] },
					'fileSystem.linux': { denyRead: ['/etc/shadow'] },
					allowedNetworkDomains: ['example.com'],
				},
				policy: {
					enabled: 'on',
					allowNetwork: false,
				},
			},
		});
	});

	test('readSandboxSourceEntry composes fileSystem scopes field-wise on RemoteExtensionHost without dropping local denials', () => {
		const settings = new class extends TestConfigurationService {
			override inspect<T>(key: string) {
				const base = super.inspect<T>(key);
				if (key === AgentSandboxSettingId.AgentSandboxUserConfiguredPaths) {
					return {
						...base,
						defaultValue: { readwritePaths: [], readonlyPaths: [], deniedPaths: [] } as T,
						applicationValue: { deniedPaths: ['/app-secret'] } as T,
						userLocalValue: { readwritePaths: ['/local-work'], deniedPaths: ['/private'] } as T,
						userRemoteValue: { readonlyPaths: ['/docs'] } as T,
						policyValue: undefined,
					};
				}
				if (key === AgentSandboxSettingId.AgentSandboxLinuxFileSystem) {
					return {
						...base,
						userLocalValue: { allowWrite: ['/local-tmp'], denyRead: ['/etc/shadow'] } as T,
						userRemoteValue: { allowRead: ['/remote-read'] } as T,
					};
				}
				if (key === AgentSandboxSettingId.AgentSandboxAllowNetwork) {
					return { ...base, userLocalValue: true as T, policyValue: false as T };
				}
				return base;
			}
		}({});

		const remoteExtHost = readSandboxSourceEntry(settings, AgentHostClientConnectionKind.RemoteExtensionHost);
		assert.deepStrictEqual(remoteExtHost, {
			rules: {
				allowNetwork: true,
				'fileSystem.userConfiguredPaths': { deniedPaths: ['/private'], readonlyPaths: ['/docs'] },
				'fileSystem.linux': { denyRead: ['/etc/shadow'], allowRead: ['/remote-read'] },
			},
			policy: {
				allowNetwork: false,
			},
		});
	});

	test('concurrent windows share an opaque UUID per profile, skip no-ops, and recreate a missing host entry', async () => {
		const shared = store.add(new InMemoryStorageService());
		class WindowStorage extends InMemoryStorageService {
			override compareAndSwapApplicationSharedValue(key: string, expected: string | undefined, value: string) {
				return shared.compareAndSwapApplicationSharedValue(key, expected, value);
			}
		}
		const settings = new TestConfigurationService({ [AgentSandboxSettingId.AgentSandboxEnabled]: false, [AgentSandboxSettingId.AgentSandboxAllowLocalNetwork]: true });
		const sourceA1 = new AgentHostSandboxSource(store.add(new WindowStorage()), new TestUserDataProfileService(), settings, new NullLogService());
		const sourceA2 = new AgentHostSandboxSource(store.add(new WindowStorage()), new TestUserDataProfileService(), settings, new NullLogService());
		const [id1, id2, otherId] = await Promise.all([
			sourceA1.resolveSourceId(AgentHostClientConnectionKind.Local),
			sourceA2.resolveSourceId(AgentHostClientConnectionKind.Local),
			sourceA2.resolveSourceId(AgentHostClientConnectionKind.Local, URI.file('/other-profile/settings.json')),
		]);

		const dispatched: IRootConfigChangedAction[] = [];
		const bySource: Record<string, ISandboxSourceEntry> = {};
		const rootState: IAgentSubscription<RootState> = {
			value: {
				agents: [],
				config: {
					schema: sandboxConfigSchema.toProtocol(),
					values: { [AgentHostSandboxConfigKey.SandboxBySource]: bySource },
				},
			},
			verifiedValue: undefined,
			onDidChange: Event.None,
			onWillApplyAction: Event.None,
			onDidApplyAction: Event.None,
		};
		const connection = {
			clientConnectionKind: AgentHostClientConnectionKind.Local,
			rootState,
			dispatch: (_channel: string, action: unknown) => {
				const rootAction = action as IRootConfigChangedAction;
				dispatched.push(rootAction);
				const patch = rootAction.config[AgentHostSandboxConfigKey.SandboxBySource] as Record<string, ISandboxSourceEntry>;
				for (const [k, v] of Object.entries(patch)) {
					bySource[k] = { ...v, updatedAt: 12345 };
				}
			},
		};

		const synced1 = await sourceA1.ensureSynced(connection);
		// Second sync matches semantically (even though host stamped updatedAt) -> no-op.
		const synced2 = await sourceA1.ensureSynced(connection);
		// Simulate host entry deleted -> client recreates it automatically.
		delete bySource[id1!];
		const synced3 = await sourceA1.ensureSynced(connection);

		assert.deepStrictEqual({
			sameProfileSameId: id1 === id2,
			differentProfileDifferentId: id1 !== otherId,
			isUuid: isUUID(id1!) && isUUID(otherId!),
			returnedIds: [synced1, synced2, synced3],
			dispatchCount: dispatched.length,
			dispatchedKeys: dispatched.map(a => Object.keys(a.config[AgentHostSandboxConfigKey.SandboxBySource] as Record<string, unknown>)),
		}, {
			sameProfileSameId: true,
			differentProfileDifferentId: true,
			isUuid: true,
			returnedIds: [id1, id1, id1],
			dispatchCount: 2,
			dispatchedKeys: [[id1!], [id1!]],
		});
	});

	test('readSandboxSourceEntry isolates custom profiles from leaked applicationValue and applies all-profile settings', () => {
		const settings = new class extends TestConfigurationService implements Partial<IWorkbenchConfigurationService> {
			isSettingAppliedForAllProfiles(key: string): boolean {
				return key === AgentNetworkDomainSettingId.AllowedNetworkDomains || key === AgentSandboxSettingId.AgentSandboxAllowNetwork;
			}
			override inspect<T>(key: string) {
				const base = super.inspect<T>(key);
				if (key === AgentSandboxSettingId.AgentSandboxEnabled) {
					// Simulates Settings UI removing chat.agent.sandbox.enabled when selecting experiment default 'on',
					// while Default profile's unfiltered rawConfiguration still has 'off' in applicationValue.
					return { ...base, defaultValue: 'on' as T, applicationValue: 'off' as T, userLocalValue: undefined, value: 'on' as T };
				}
				if (key === AgentSandboxSettingId.AgentSandboxCredentialEnvVars) {
					// Default profile credentials must not leak into a custom profile.
					return { ...base, defaultValue: null as T, applicationValue: { DEFAULT_SECRET: { injectHosts: ['default.example'] } } as T, userLocalValue: undefined, value: null as T };
				}
				if (key === AgentSandboxSettingId.AgentSandboxUserConfiguredPaths) {
					return { ...base, defaultValue: { readwritePaths: [], readonlyPaths: [], deniedPaths: [] } as T, applicationValue: { readwritePaths: ['/default-only'] } as T, userLocalValue: undefined, value: { readwritePaths: [], readonlyPaths: [], deniedPaths: [] } as T };
				}
				if (key === AgentSandboxSettingId.AgentSandboxAllowNetwork) {
					// Listed in applyToAllProfiles: applicationValue wins over stale custom-profile userLocalValue.
					return { ...base, defaultValue: true as T, applicationValue: false as T, userLocalValue: true as T, value: false as T };
				}
				if (key === AgentNetworkDomainSettingId.AllowedNetworkDomains) {
					// Application-scoped: applicationValue wins over stale custom-profile userLocalValue.
					return { ...base, defaultValue: [] as T, applicationValue: ['corp.example'] as T, userLocalValue: ['stale-profile.example'] as T, value: ['corp.example'] as T };
				}
				return base;
			}
		}({
			[APPLY_ALL_PROFILES_SETTING]: [AgentSandboxSettingId.AgentSandboxAllowNetwork],
		});

		const entry = readSandboxSourceEntry(settings, AgentHostClientConnectionKind.Local, { isNonDefaultProfile: true });
		assert.deepStrictEqual({
			enabled: entry.rules?.enabled,
			allowNetwork: entry.rules?.allowNetwork,
			credentials: entry.rules?.credentials,
			userConfiguredPaths: entry.rules?.['fileSystem.userConfiguredPaths'],
			allowedNetworkDomains: entry.rules?.allowedNetworkDomains,
			policy: entry.policy,
		}, {
			enabled: 'on',
			allowNetwork: false,
			credentials: undefined,
			userConfiguredPaths: { readwritePaths: [], readonlyPaths: [], deniedPaths: [] },
			allowedNetworkDomains: ['corp.example'],
			policy: undefined,
		});
	});

	test('readSandboxSourceEntry falls through invalid values, preserves explicit null credential clears, and falls back when defaultValue is absent', () => {
		const registry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
		const existingEnabled = registry.getConfigurationProperties()[AgentSandboxSettingId.AgentSandboxEnabled];
		const testNode: IConfigurationNode = {
			id: 'test.agentHostSandboxSource',
			properties: {
				[AgentSandboxSettingId.AgentSandboxEnabled]: {
					type: 'string',
					default: 'on',
					scope: ConfigurationScope.WINDOW,
				},
			},
		};
		if (!existingEnabled) {
			registry.registerConfiguration(testNode);
		}
		const expectedRegisteredDefault = (existingEnabled?.default ?? 'on') as string;
		try {
			const makeSettings = (enabledEffective: unknown) => new class extends TestConfigurationService implements Partial<IWorkbenchConfigurationService> {
				isSettingAppliedForAllProfiles(): boolean {
					return false;
				}
				override inspect<T>(key: string) {
					const base = super.inspect<T>(key);
					if (key === AgentSandboxSettingId.AgentSandboxEnabled) {
						return { ...base, userLocalValue: '' as T, defaultValue: undefined, value: enabledEffective as T };
					}
					if (key === AgentSandboxSettingId.AgentSandboxAllowLocalNetwork) {
						// Workspace value must never leak via the inspected.value fallback when defaultValue is missing.
						return { ...base, userLocalValue: undefined, defaultValue: undefined, workspaceValue: true as T, value: true as T };
					}
					if (key === AgentSandboxSettingId.AgentSandboxCredentialEnvVars) {
						// Explicit remote null clears local credentials rather than falling through to userLocalValue.
						return { ...base, userLocalValue: { LOCAL_TOKEN: { injectHosts: ['local.example'] } } as T, userRemoteValue: null as T, defaultValue: null as T, value: null as T };
					}
					return base;
				}
			}({});

			const fromEffective = readSandboxSourceEntry(makeSettings('on'), AgentHostClientConnectionKind.RemoteExtensionHost);
			const fromRegistered = readSandboxSourceEntry(makeSettings(undefined), AgentHostClientConnectionKind.RemoteExtensionHost);
			assert.deepStrictEqual({
				enabledFromEffective: fromEffective.rules?.enabled,
				enabledFromRegistered: fromRegistered.rules?.enabled,
				workspaceLeaked: fromEffective.rules?.allowLocalNetwork === true,
				credentialsCleared: fromEffective.rules?.credentials,
			}, {
				enabledFromEffective: 'on',
				enabledFromRegistered: expectedRegisteredDefault,
				workspaceLeaked: false,
				credentialsCleared: undefined,
			});
		} finally {
			if (!existingEnabled) {
				registry.deregisterConfigurations([testNode]);
			}
		}
	});

	test('sync and getSourceId wait for an in-flight profile switch so previous profile settings are never written under the new profile ID', async () => {
		const profileA = toUserDataProfile('profile-a', 'Profile A', URI.file('/profiles/a'), URI.file('/cache/a'));
		const profileB = toUserDataProfile('profile-b', 'Profile B', URI.file('/profiles/b'), URI.file('/cache/b'));
		const profileService = store.add(new UserDataProfileService(profileA));
		const storage = store.add(new InMemoryStorageService());
		const settings = new TestConfigurationService({
			[AgentSandboxSettingId.AgentSandboxEnabled]: 'off',
			[AgentSandboxSettingId.AgentSandboxAllowLocalNetwork]: true,
		});
		const reloadB = new DeferredPromise<void>();
		store.add(profileService.onDidChangeCurrentProfile(e => {
			e.join((async () => {
				await reloadB.p;
				await settings.setUserConfiguration(AgentSandboxSettingId.AgentSandboxEnabled, 'on');
				await settings.setUserConfiguration(AgentSandboxSettingId.AgentSandboxAllowLocalNetwork, false);
			})());
		}));

		const source = new AgentHostSandboxSource(storage, profileService, settings, new NullLogService());
		// Pre-allocate both profile source IDs so the synchronous path would otherwise fire immediately.
		const idA = await source.resolveSourceId(AgentHostClientConnectionKind.Local, profileA.settingsResource);
		const idB = await source.resolveSourceId(AgentHostClientConnectionKind.Local, profileB.settingsResource);

		const dispatched: Record<string, ISandboxSourceEntry>[] = [];
		const bySource: Record<string, ISandboxSourceEntry> = {};
		const rootState: IAgentSubscription<RootState> = {
			value: {
				agents: [],
				config: {
					schema: sandboxConfigSchema.toProtocol(),
					values: { [AgentHostSandboxConfigKey.SandboxBySource]: bySource },
				},
			},
			verifiedValue: undefined,
			onDidChange: Event.None,
			onWillApplyAction: Event.None,
			onDidApplyAction: Event.None,
		};
		const connection = {
			clientConnectionKind: AgentHostClientConnectionKind.Local,
			rootState,
			dispatch: (_channel: string, action: unknown) => {
				const patch = (action as IRootConfigChangedAction).config[AgentHostSandboxConfigKey.SandboxBySource] as Record<string, ISandboxSourceEntry>;
				dispatched.push(patch);
				Object.assign(bySource, patch);
			},
		};

		// Start switching to profile B: currentProfile is already B while config still has A's settings.
		const switchPromise = profileService.updateCurrentProfile(profileB);
		const sourceIdWhileSwitching = source.getSourceId(AgentHostClientConnectionKind.Local);
		const pendingSync = source.sync(connection);
		await Promise.resolve();
		await Promise.resolve();
		const dispatchesWhileSwitching = dispatched.length;

		reloadB.complete();
		await switchPromise;
		const resolvedId = await pendingSync;

		assert.deepStrictEqual({
			distinctIds: idA !== idB,
			sourceIdWhileSwitching,
			dispatchesWhileSwitching,
			resolvedId,
			sourceIdAfterSettle: source.getSourceId(AgentHostClientConnectionKind.Local),
			dispatched,
		}, {
			distinctIds: true,
			sourceIdWhileSwitching: undefined,
			dispatchesWhileSwitching: 0,
			resolvedId: idB,
			sourceIdAfterSettle: idB,
			dispatched: [{ [idB!]: { rules: { enabled: 'on', allowLocalNetwork: false } } }],
		});
	});
});

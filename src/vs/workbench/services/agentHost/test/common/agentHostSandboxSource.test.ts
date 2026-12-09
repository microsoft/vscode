/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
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
import { AgentNetworkDomainSettingId } from '../../../../../platform/networkFilter/common/settings.js';
import { AgentSandboxSettingId } from '../../../../../platform/sandbox/common/settings.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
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
		const sourceA1 = new AgentHostSandboxSource(store.add(new WindowStorage()), new TestUserDataProfileService(), settings);
		const sourceA2 = new AgentHostSandboxSource(store.add(new WindowStorage()), new TestUserDataProfileService(), settings);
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
});

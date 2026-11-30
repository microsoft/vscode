/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ConfigurationTarget, IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IChatEntitlementService, IChatSentiment } from '../../../chat/common/chatEntitlementService.js';
import { AGENT_FIRST_ENABLED_SETTING } from '../../../configuration/browser/agents/agentsModeWorkspaceService.js';
import { IDidEnterWorkspaceEvent, IWorkspaceEditingService } from '../../../workspaces/common/workspaceEditing.js';
import { IAgentsModeService } from '../../common/agentsMode.js';
import { AgentsModeSettingContribution } from '../../electron-browser/agentsMode.contribution.js';

suite('AgentsModeSettingContribution', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createAgentsModeService(isSupported: boolean, isActive: boolean) {
		const calls: boolean[] = [];
		const onDidChange = disposables.add(new Emitter<boolean>());
		const service = new class extends mock<IAgentsModeService>() {
			override readonly isSupported = isSupported;
			override isActive = isActive;
			override readonly onDidChange = onDidChange.event;
			override async setActive(active: boolean): Promise<void> {
				// Like the workspace service, skips the state the window is in; `calls` records the switches
				if (active === this.isActive) {
					return;
				}
				calls.push(active);
				this.isActive = active;
				onDidChange.fire(active);
			}
		};
		return { service, calls };
	}

	function createChatEntitlementService() {
		const onDidChangeSentiment = disposables.add(new Emitter<void>());
		const service = new class extends mock<IChatEntitlementService>() {
			override sentiment: IChatSentiment = {};
			override readonly onDidChangeSentiment = onDidChangeSentiment.event;
		};
		return { service, setHidden: (hidden: boolean) => { service.sentiment = { hidden }; onDidChangeSentiment.fire(); } };
	}

	/** Enters another workspace as the workspace editing service does: it leaves the mode, then lets participants join. */
	function createWorkspaceEditingService() {
		const onDidEnterWorkspace = disposables.add(new Emitter<IDidEnterWorkspaceEvent>());
		const service = new class extends mock<IWorkspaceEditingService>() {
			override readonly onDidEnterWorkspace = onDidEnterWorkspace.event;
		};
		const enterWorkspace = async (agentsMode: IAgentsModeService, duringSwitch: () => Promise<void> | void) => {
			await agentsMode.setActive(false);
			await duringSwitch();
			const joins: Promise<void>[] = [];
			onDidEnterWorkspace.fire({ oldWorkspace: { id: 'old' }, newWorkspace: { id: 'new', configPath: URI.file('/new.code-workspace') }, join: promise => joins.push(promise) });
			await Promise.all(joins);
		};
		return { service, enterWorkspace };
	}

	async function setSetting(configuration: TestConfigurationService, value: boolean, source = ConfigurationTarget.USER): Promise<void> {
		await configuration.setUserConfiguration(AGENT_FIRST_ENABLED_SETTING, value);
		configuration.onDidChangeConfigurationEmitter.fire({ source, affectedKeys: new Set([AGENT_FIRST_ENABLED_SETTING]), affectsConfiguration: (key: string): boolean => key === AGENT_FIRST_ENABLED_SETTING } as Partial<IConfigurationChangeEvent> as IConfigurationChangeEvent);
	}

	test('the setting decides the mode of the window, and switches it live as the setting changes', async () => {
		const configuration = new TestConfigurationService({ [AGENT_FIRST_ENABLED_SETTING]: true });
		disposables.add(configuration.onDidChangeConfigurationEmitter);
		const agentsMode = createAgentsModeService(true, false);

		disposables.add(new AgentsModeSettingContribution(agentsMode.service, configuration, createChatEntitlementService().service, createWorkspaceEditingService().service));
		const states = [agentsMode.service.isActive];
		for (const value of [false, false, true]) {
			await setSetting(configuration, value);
			states.push(agentsMode.service.isActive);
		}

		assert.deepStrictEqual({ states, calls: agentsMode.calls }, { states: [true, false, false, true], calls: [true, false, true] });
	});

	test('a window that cannot switch ignores the setting', async () => {
		const configuration = new TestConfigurationService({ [AGENT_FIRST_ENABLED_SETTING]: true });
		disposables.add(configuration.onDidChangeConfigurationEmitter);
		const agentsMode = createAgentsModeService(false, false);

		disposables.add(new AgentsModeSettingContribution(agentsMode.service, configuration, createChatEntitlementService().service, createWorkspaceEditingService().service));
		await setSetting(configuration, false);
		await setSetting(configuration, true);

		assert.deepStrictEqual(agentsMode.calls, []);
	});

	test('AI features being disabled keeps the window out of the mode, and leaves it, until they are enabled again', async () => {
		const configuration = new TestConfigurationService({ [AGENT_FIRST_ENABLED_SETTING]: true });
		disposables.add(configuration.onDidChangeConfigurationEmitter);
		const agentsMode = createAgentsModeService(true, false);
		const chatEntitlement = createChatEntitlementService();
		chatEntitlement.setHidden(true);

		disposables.add(new AgentsModeSettingContribution(agentsMode.service, configuration, chatEntitlement.service, createWorkspaceEditingService().service));
		const states = [agentsMode.service.isActive];
		chatEntitlement.setHidden(false);
		states.push(agentsMode.service.isActive);
		chatEntitlement.setHidden(true);
		states.push(agentsMode.service.isActive);
		await setSetting(configuration, true);
		states.push(agentsMode.service.isActive);

		assert.deepStrictEqual({ states, calls: agentsMode.calls }, { states: [false, true, false, false], calls: [true, false] });
	});

	test('a new default, such as an experiment value, applies only at the next start, while user changes still apply live', async () => {
		const configuration = new TestConfigurationService({ [AGENT_FIRST_ENABLED_SETTING]: false });
		disposables.add(configuration.onDidChangeConfigurationEmitter);
		const agentsMode = createAgentsModeService(true, false);

		disposables.add(new AgentsModeSettingContribution(agentsMode.service, configuration, createChatEntitlementService().service, createWorkspaceEditingService().service));
		await setSetting(configuration, true, ConfigurationTarget.DEFAULT);
		const afterExperiment = agentsMode.service.isActive;
		await setSetting(configuration, true);

		assert.deepStrictEqual({ afterExperiment, calls: agentsMode.calls }, { afterExperiment: false, calls: [true] });
	});

	test('after entering another workspace, enters the mode again only while the setting is on and AI features are not hidden as the switch ends', async () => {
		const run = async (duringSwitch: (configuration: TestConfigurationService, setHidden: (hidden: boolean) => void) => Promise<void> | void) => {
			const configuration = new TestConfigurationService({ [AGENT_FIRST_ENABLED_SETTING]: true });
			disposables.add(configuration.onDidChangeConfigurationEmitter);
			const agentsMode = createAgentsModeService(true, false);
			const chatEntitlement = createChatEntitlementService();
			const workspaceEditing = createWorkspaceEditingService();
			disposables.add(new AgentsModeSettingContribution(agentsMode.service, configuration, chatEntitlement.service, workspaceEditing.service));
			await workspaceEditing.enterWorkspace(agentsMode.service, () => duringSwitch(configuration, chatEntitlement.setHidden));
			return agentsMode.service.isActive;
		};

		assert.deepStrictEqual({
			unchanged: await run(() => { }),
			settingTurnedOff: await run(configuration => setSetting(configuration, false)),
			aiHidden: await run((_configuration, setHidden) => setHidden(true)),
		}, { unchanged: true, settingTurnedOff: false, aiHidden: false });
	});

	test('a change while the window is still entering the mode is not lost: turning the setting off, or AI features being hidden, leaves the mode', async () => {
		const run = async (change: (configuration: TestConfigurationService, setHidden: (hidden: boolean) => void) => Promise<void> | void) => {
			const configuration = new TestConfigurationService({ [AGENT_FIRST_ENABLED_SETTING]: false });
			disposables.add(configuration.onDidChangeConfigurationEmitter);
			// Like the workspace service: switches one at a time, skips the state the window is in, and is in the mode only once
			// entering it finished
			let entering: DeferredPromise<void> | undefined;
			let queue = Promise.resolve();
			const onDidChange = disposables.add(new Emitter<boolean>());
			const service = new class extends mock<IAgentsModeService>() {
				override readonly isSupported = true;
				override isActive = false;
				override readonly onDidChange = onDidChange.event;
				override setActive(active: boolean): Promise<void> {
					queue = queue.then(async () => {
						if (active === this.isActive) {
							return;
						}
						if (active) {
							entering = new DeferredPromise<void>();
							await entering.p;
						}
						this.isActive = active;
						onDidChange.fire(active);
					});
					return queue;
				}
			};
			const chatEntitlement = createChatEntitlementService();
			disposables.add(new AgentsModeSettingContribution(service, configuration, chatEntitlement.service, createWorkspaceEditingService().service));
			const entered = setSetting(configuration, true);
			await timeout(0);
			await change(configuration, chatEntitlement.setHidden);
			entering?.complete();
			await entered;
			await queue;
			return service.isActive;
		};
		assert.deepStrictEqual({
			settingOff: await run(configuration => setSetting(configuration, false)),
			aiHidden: await run((_configuration, setHidden) => setHidden(true)),
		}, { settingOff: false, aiHidden: false });
	});
});

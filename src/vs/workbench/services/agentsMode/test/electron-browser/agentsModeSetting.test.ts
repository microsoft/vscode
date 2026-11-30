/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ConfigurationTarget, IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IChatEntitlementService, IChatSentiment } from '../../../chat/common/chatEntitlementService.js';
import { AGENT_FIRST_ENABLED_SETTING } from '../../../configuration/browser/agents/agentsModeWorkspaceService.js';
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

	async function setSetting(configuration: TestConfigurationService, value: boolean, source = ConfigurationTarget.USER): Promise<void> {
		await configuration.setUserConfiguration(AGENT_FIRST_ENABLED_SETTING, value);
		configuration.onDidChangeConfigurationEmitter.fire({ source, affectedKeys: new Set([AGENT_FIRST_ENABLED_SETTING]), affectsConfiguration: (key: string): boolean => key === AGENT_FIRST_ENABLED_SETTING } as Partial<IConfigurationChangeEvent> as IConfigurationChangeEvent);
	}

	test('the setting decides the mode of the window, and switches it live as the setting changes', async () => {
		const configuration = new TestConfigurationService({ [AGENT_FIRST_ENABLED_SETTING]: true });
		disposables.add(configuration.onDidChangeConfigurationEmitter);
		const agentsMode = createAgentsModeService(true, false);

		disposables.add(new AgentsModeSettingContribution(agentsMode.service, configuration, createChatEntitlementService().service));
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

		disposables.add(new AgentsModeSettingContribution(agentsMode.service, configuration, createChatEntitlementService().service));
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

		disposables.add(new AgentsModeSettingContribution(agentsMode.service, configuration, chatEntitlement.service));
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

		disposables.add(new AgentsModeSettingContribution(agentsMode.service, configuration, createChatEntitlementService().service));
		await setSetting(configuration, true, ConfigurationTarget.DEFAULT);
		const afterExperiment = agentsMode.service.isActive;
		await setSetting(configuration, true);

		assert.deepStrictEqual({ afterExperiment, calls: agentsMode.calls }, { afterExperiment: false, calls: [true] });
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IActionViewItemService } from '../../../../../platform/actions/browser/actionViewItemService.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { AGENTS_MODE_ENABLED_SETTING } from '../../../../services/configuration/browser/agents/agentsModeWorkspaceService.js';
import { AgentsModeActive, CanEnterAgentsMode } from '../../browser/agentSessions/agentsModeActions.js';
import { AgentsModeContribution } from '../../electron-browser/agentSessions/agentsModeContribution.js';

suite('Agents mode contribution', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/**
	 * Creates the contribution in a window that supports the mode. The instantiation service is strict and has no layout,
	 * editor or views service, so the contribution can't change the window's layout as the window enters or leaves the mode.
	 */
	function createContribution(isActive: boolean) {
		const configuration = new TestConfigurationService({ [AGENTS_MODE_ENABLED_SETTING]: true });
		disposables.add(configuration.onDidChangeConfigurationEmitter);
		const context = disposables.add(new ContextKeyService(configuration));
		const onDidChange = disposables.add(new Emitter<boolean>());
		const agentsMode = { isSupported: true, isActive, onDidChange: onDidChange.event };
		const instantiation = disposables.add(new TestInstantiationService(undefined, true));
		instantiation.stub(IConfigurationService, configuration);
		instantiation.stub(IContextKeyService, context);
		instantiation.stub(IAgentsModeService, agentsMode);
		instantiation.stub(IActionViewItemService, { register: () => Disposable.None });
		disposables.add(instantiation.createInstance(AgentsModeContribution));
		const setActive = (active: boolean) => { agentsMode.isActive = active; onDidChange.fire(active); };
		return { configuration, context, setActive };
	}

	/** Records whether the window can enter the mode as the setting is turned off and on again, in a window that supports the mode. */
	async function canEnterAsSettingChanges(isActive: boolean): Promise<{ canEnter: boolean[]; active: boolean }> {
		const { configuration, context } = createContribution(isActive);
		const canEnter = [context.getContextKeyValue<boolean>(CanEnterAgentsMode.key) ?? false];
		for (const value of [false, true]) {
			await configuration.setUserConfiguration(AGENTS_MODE_ENABLED_SETTING, value);
			configuration.onDidChangeConfigurationEmitter.fire({ affectedKeys: new Set([AGENTS_MODE_ENABLED_SETTING]), affectsConfiguration: (key: string): boolean => key === AGENTS_MODE_ENABLED_SETTING } as Partial<IConfigurationChangeEvent> as IConfigurationChangeEvent);
			canEnter.push(context.getContextKeyValue<boolean>(CanEnterAgentsMode.key) ?? false);
		}
		return { canEnter, active: context.getContextKeyValue<boolean>(AgentsModeActive.key) ?? false };
	}

	test('a window that supports the mode can enter it while the setting is on, and follows the setting as it is turned off and on', async () => {
		assert.deepStrictEqual(await canEnterAsSettingChanges(false), { canEnter: [true, false, true], active: false });
	});

	test('a window in the mode cannot enter it again, whatever the setting', async () => {
		assert.deepStrictEqual(await canEnterAsSettingChanges(true), { canEnter: [false, false, false], active: true });
	});

	test('follows the window entering and leaving the mode, without a layout service to change the layout with', () => {
		const { context, setActive } = createContribution(false);
		const states = () => ({ active: context.getContextKeyValue<boolean>(AgentsModeActive.key), canEnter: context.getContextKeyValue<boolean>(CanEnterAgentsMode.key) });
		const before = states();
		setActive(true);
		const entered = states();
		setActive(false);
		assert.deepStrictEqual({ before, entered, left: states() }, {
			before: { active: false, canEnter: true },
			entered: { active: true, canEnter: false },
			left: { active: false, canEnter: true },
		});
	});
});

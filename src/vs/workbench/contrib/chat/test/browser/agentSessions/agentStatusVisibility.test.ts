/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { isICommandActionToggleInfo } from '../../../../../../platform/action/common/action.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IContext, ContextKeyValue } from '../../../../../../platform/contextkey/common/contextkey.js';
import { ChatConfiguration } from '../../../common/constants.js';
import '../../../browser/agentSessions/experiments/agentSessionsExperiments.contribution.js';

suite('Agent Status visibility', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const commandId = `toggle.${ChatConfiguration.AgentStatusEnabled}`;

	test('both shared title bar menus expose a visibility toggle', () => {
		for (const menu of [MenuId.TitleBarContext, MenuId.TitleBarTitleContext]) {
			const item = MenuRegistry.getMenuItems(menu).filter(isIMenuItem).find(item => item.command.id === commandId);
			assert.ok(item, `Missing Agent Status toggle in ${menu.id}`);
			assert.ok(item.command.toggled);
		}
	});

	for (const value of ['hidden', 'badge', 'compact', false, true]) {
		test(`toggles visibility from ${value} without changing Agent Quick Input`, async () => {
			const configuration = new class extends TestConfigurationService {
				override updateValue(key: string, value: unknown): Promise<void> { return this.setUserConfiguration(key, value); }
			}({ chat: { agentsControl: { enabled: value }, unifiedAgentsBar: { enabled: true } } });
			store.add(configuration.onDidChangeConfigurationEmitter);
			const services = store.add(new TestInstantiationService());
			services.stub(IConfigurationService, configuration);
			const values: Record<string, ContextKeyValue> = { chatIsEnabled: true, isCompactTitleBar: false, 'config.window.commandCenter': true, [`config.${ChatConfiguration.AgentStatusEnabled}`]: value };
			const context: IContext = { getValue: <T extends ContextKeyValue>(key: string) => values[key] as T };
			for (const menu of [MenuId.TitleBarContext, MenuId.TitleBarTitleContext]) {
				const item = MenuRegistry.getMenuItems(menu).filter(isIMenuItem).find(item => item.command.id === commandId);
				assert.ok(item);
				assert.strictEqual(item.when?.evaluate(context), true, 'The toggle must remain available when Agent Status is hidden');
				const toggled = item.command.toggled;
				assert.ok(toggled);
				const condition = isICommandActionToggleInfo(toggled) ? toggled.condition : toggled;
				assert.strictEqual(condition.evaluate(context), value !== 'hidden' && value !== false);
			}
			const command = CommandsRegistry.getCommand(commandId);
			assert.ok(command);
			await services.invokeFunction(accessor => command.handler(accessor));
			assert.strictEqual(configuration.getValue(ChatConfiguration.AgentStatusEnabled), value === 'hidden' || value === false ? 'compact' : 'hidden');
			assert.strictEqual(configuration.getValue(ChatConfiguration.UnifiedAgentsBar), true);
		});
	}
});

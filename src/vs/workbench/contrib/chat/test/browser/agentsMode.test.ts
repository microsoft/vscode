/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Action } from '../../../../../base/common/actions.js';
import { timeout } from '../../../../../base/common/async.js';
import { EventType as TouchEventType } from '../../../../../base/browser/touch.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isIMenuItem, MenuId, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { AgentsModeActive, CanEnterAgentsMode, ToggleAgentsModeAction } from '../../browser/agentSessions/agentsModeActions.js';
import { AgentsModeButtonActionViewItem } from '../../browser/agentSessions/agentsModeButton.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';

suite('Agents mode actions', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('exit remains available when AI and entry are disabled', async () => {
		const configuration = new TestConfigurationService();
		disposables.add(configuration.onDidChangeConfigurationEmitter);
		const context = disposables.add(new ContextKeyService(configuration));
		const chatEnabled = ChatContextKeys.enabled.bindTo(context);
		const modeActive = AgentsModeActive.bindTo(context);
		const canEnter = CanEnterAgentsMode.bindTo(context);
		const commandId = 'workbench.action.chat.toggleAgentsMode';
		if (!CommandsRegistry.getCommand(commandId)) {
			disposables.add(registerAction2(ToggleAgentsModeAction));
		}
		const item = MenuRegistry.getMenuItems(MenuId.TitleBarAdjacentCenter).filter(isIMenuItem).find(item => item.command.id === commandId);
		const command = CommandsRegistry.getCommand(commandId);
		assert.ok(item && command);

		chatEnabled.set(true);
		canEnter.set(true);
		const enter = context.contextMatchesRules(item.when);
		chatEnabled.set(false);
		const entryDisabledByAI = !context.contextMatchesRules(item.when);
		chatEnabled.set(true);
		// The setting turned off, or a build without the mode, leaves the window unable to enter it
		canEnter.set(false);
		const entryDisabledBySetting = !context.contextMatchesRules(item.when);
		chatEnabled.set(false);

		modeActive.set(true);
		const instantiation = disposables.add(new TestInstantiationService());
		instantiation.stub(IContextKeyService, context);
		const toggles: boolean[] = [];
		instantiation.stub(IAgentsModeService, { isSupported: true, isActive: true, setActive: async (active: boolean) => { toggles.push(active); } });
		await command.handler(instantiation);

		assert.deepStrictEqual({
			enter,
			entryDisabledByAI,
			entryDisabledBySetting,
			exit: context.contextMatchesRules(item.when),
			toggles,
		}, { enter: true, entryDisabledByAI: true, entryDisabledBySetting: true, exit: true, toggles: [false] });
	});

	test('title bar button shows the agent icon and label and follows the toggled state', async () => {
		const action: Action = disposables.add(new Action(ToggleAgentsModeAction.ID, undefined, undefined, true, async () => { action.checked = !action.checked; }));
		action.checked = false;
		const instantiation = disposables.add(new TestInstantiationService());
		instantiation.stub(IKeybindingService, new class extends MockKeybindingService {
			override appendKeybinding(label: string): string { return `${label} (Ctrl+Alt+A)`; }
		});
		const item = disposables.add(instantiation.createInstance(AgentsModeButtonActionViewItem, action, {}));
		const container = document.createElement('div');
		item.render(container);
		const state = () => ({ pressed: container.getAttribute('aria-pressed'), checked: container.classList.contains('checked'), ariaLabel: container.getAttribute('aria-label') });

		const content = Array.from(container.children).map(child => child.classList.contains('codicon-agent') ? `icon:${child.getAttribute('aria-hidden')}` : child.textContent);
		const initial = state();
		container.click();
		await timeout(0);
		const afterClick = state();
		action.checked = false;
		const afterExternalChange = state();

		assert.deepStrictEqual({ content, role: container.getAttribute('role'), initial, afterClick, afterExternalChange }, {
			content: ['icon:true', 'Agents'],
			role: 'button',
			initial: { pressed: null, checked: false, ariaLabel: 'Agents: Turn On Agents Mode (Ctrl+Alt+A)' },
			afterClick: { pressed: null, checked: true, ariaLabel: 'Agents: Turn Off Agents Mode (Ctrl+Alt+A)' },
			afterExternalChange: { pressed: null, checked: false, ariaLabel: 'Agents: Turn On Agents Mode (Ctrl+Alt+A)' },
		});
	});

	test('title bar button toggles once on a double tap', async () => {
		let runs = 0;
		const action = disposables.add(new Action(ToggleAgentsModeAction.ID, undefined, undefined, true, async () => { runs++; }));
		const instantiation = disposables.add(new TestInstantiationService());
		instantiation.stub(IKeybindingService, new MockKeybindingService());
		const item = disposables.add(instantiation.createInstance(AgentsModeButtonActionViewItem, action, {}));
		const container = document.createElement('div');
		item.render(container);

		for (const tapCount of [1, 2]) {
			container.dispatchEvent(Object.assign(new Event(TouchEventType.Tap), { tapCount }));
		}
		await timeout(0);

		assert.strictEqual(runs, 1);
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../base/browser/dom.js';
import { Codicon } from '../../../base/common/codicons.js';
import { mock, upcastPartial } from '../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { IAccessibilityService } from '../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../platform/accessibility/test/common/testAccessibilityService.js';
import { MenuItemAction } from '../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../platform/commands/common/commands.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { TestInstantiationService } from '../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IKeybindingService } from '../../../platform/keybinding/common/keybinding.js';
import { MockContextKeyService, MockKeybindingService } from '../../../platform/keybinding/test/common/mockKeybindingService.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../platform/notification/test/common/testNotificationService.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { TestThemeService } from '../../../platform/theme/test/common/testThemeService.js';
import { SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING } from '../../../workbench/contrib/sessions/common/sessionConfig.js';
import { LinkedLayoutToggleActionViewItem } from '../../browser/sessionsListSidePaneLink.contribution.js';

suite('Sessions - Sessions list and side panel link', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('a layout toggle shows the link badge and describes the link of its mode in its accessible name only while the link is on', async () => {
		const contextKeyService = new MockContextKeyService();
		const configurationService = new TestConfigurationService();
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IKeybindingService, new MockKeybindingService());
		instantiationService.stub(INotificationService, new TestNotificationService());
		instantiationService.stub(IContextKeyService, contextKeyService);
		instantiationService.stub(IThemeService, new TestThemeService());
		instantiationService.stub(IContextMenuService, new class extends mock<IContextMenuService>() { });
		instantiationService.stub(IAccessibilityService, new TestAccessibilityService());
		instantiationService.stub(IConfigurationService, configurationService);

		const action = new MenuItemAction({ id: 'test.toggleSidePanel', title: 'Toggle Side Panel', icon: Codicon.layoutSidebarRight }, undefined, undefined, undefined, undefined, contextKeyService, new class extends mock<ICommandService>() { });
		const container = $('.action-item');
		const item = disposables.add(instantiationService.createInstance(LinkedLayoutToggleActionViewItem, action, undefined, { adaptive: 'Linked where needed.', always: 'Linked to the Sessions list.' }));
		item.render(container);
		const state = () => ({
			badgeShown: container.querySelector('.sessions-layout-link-badge')?.classList.contains('linked'),
			ariaLabel: container.querySelector('.action-label')?.getAttribute('aria-label'),
		});
		const setMode = async (mode: unknown) => {
			await configurationService.setUserConfiguration(SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING, mode);
			configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING }));
			return state();
		};

		const off = state();
		const steps = { off, adaptive: await setMode('adaptive'), always: await setMode('always'), never: await setMode('never'), earlierTrue: await setMode(true) };

		assert.deepStrictEqual(steps, {
			off: { badgeShown: false, ariaLabel: 'Toggle Side Panel' },
			adaptive: { badgeShown: true, ariaLabel: 'Toggle Side Panel\nLinked where needed.' },
			always: { badgeShown: true, ariaLabel: 'Toggle Side Panel\nLinked to the Sessions list.' },
			never: { badgeShown: false, ariaLabel: 'Toggle Side Panel' },
			earlierTrue: { badgeShown: true, ariaLabel: 'Toggle Side Panel\nLinked to the Sessions list.' },
		});
	});
});

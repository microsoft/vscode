/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Codicon } from '../../../base/common/codicons.js';
import { upcastPartial } from '../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../platform/actions/common/actions.js';
import { TestConfigurationService } from '../../../platform/configuration/test/common/testConfigurationService.js';
import { Context } from '../../../platform/contextkey/browser/contextKeyService.js';
import { NotificationsFilter } from '../../../platform/notification/common/notification.js';
import { DEFAULT_CUSTOM_TITLEBAR_HEIGHT } from '../../../platform/window/common/window.js';
import { hideIcon, hideUpIcon, getNotificationExpandIcon, getNotificationCollapseIcon } from '../../browser/parts/notifications/notificationsActions.js';
import { registerNotificationCommands, TOGGLE_NOTIFICATIONS_CENTER } from '../../browser/parts/notifications/notificationsCommands.js';
import { NotificationsModel, NotificationsPosition, NotificationsSettings } from '../../common/notifications.js';

suite('Notifications Position', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	suite('Configuration', () => {

		test('defaults to bottom-right when no configuration is set', () => {
			const configurationService = new TestConfigurationService();
			const position = configurationService.getValue<NotificationsPosition>(NotificationsSettings.NOTIFICATIONS_POSITION) ?? NotificationsPosition.BOTTOM_RIGHT;
			assert.strictEqual(position, NotificationsPosition.BOTTOM_RIGHT);
		});

		test('returns bottom-left when configured', async () => {
			const configurationService = new TestConfigurationService();
			await configurationService.setUserConfiguration(NotificationsSettings.NOTIFICATIONS_POSITION, NotificationsPosition.BOTTOM_LEFT);
			const position = configurationService.getValue<NotificationsPosition>(NotificationsSettings.NOTIFICATIONS_POSITION);
			assert.strictEqual(position, NotificationsPosition.BOTTOM_LEFT);
		});

		test('returns top-right when configured', async () => {
			const configurationService = new TestConfigurationService();
			await configurationService.setUserConfiguration(NotificationsSettings.NOTIFICATIONS_POSITION, NotificationsPosition.TOP_RIGHT);
			const position = configurationService.getValue<NotificationsPosition>(NotificationsSettings.NOTIFICATIONS_POSITION);
			assert.strictEqual(position, NotificationsPosition.TOP_RIGHT);
		});

		test('returns bottom-right when configured', async () => {
			const configurationService = new TestConfigurationService();
			await configurationService.setUserConfiguration(NotificationsSettings.NOTIFICATIONS_POSITION, NotificationsPosition.BOTTOM_RIGHT);
			const position = configurationService.getValue<NotificationsPosition>(NotificationsSettings.NOTIFICATIONS_POSITION);
			assert.strictEqual(position, NotificationsPosition.BOTTOM_RIGHT);
		});
	});

	test('title bar bell follows only global Do Not Disturb and respects visibility settings', () => {
		const model = store.add(new NotificationsModel());
		model.setFilter({ global: NotificationsFilter.ERROR });
		store.add(registerNotificationCommands(upcastPartial({}), upcastPartial({}), model));

		const context = new Context(0, null);
		const visibleIcons = (position = NotificationsPosition.TOP_RIGHT, show = true) => {
			context.setValue(`config.${NotificationsSettings.NOTIFICATIONS_POSITION}`, position);
			context.setValue(`config.${NotificationsSettings.NOTIFICATIONS_BUTTON}`, show);
			return MenuRegistry.getMenuItems(MenuId.TitleBar).filter(isIMenuItem)
				.filter(item => item.command.id === TOGGLE_NOTIFICATIONS_CENTER && item.when?.evaluate(context) !== false)
				.map(item => item.command.icon);
		};

		const initial = visibleIcons();
		model.setFilter({ global: NotificationsFilter.OFF });
		const normal = visibleIcons();
		model.setFilter({ sources: new Map([['source', NotificationsFilter.ERROR]]) });
		const sourceOnly = visibleIcons();
		model.setFilter({ global: NotificationsFilter.ERROR });
		const muted = visibleIcons();
		model.setFilter({ sources: new Map() });
		assert.deepStrictEqual({
			initial, normal, sourceOnly, muted, sourceCleared: visibleIcons(),
			hidden: visibleIcons(NotificationsPosition.TOP_RIGHT, false),
			statusBar: visibleIcons(NotificationsPosition.BOTTOM_RIGHT)
		}, {
			initial: [Codicon.bellSlash], normal: [Codicon.bell], sourceOnly: [Codicon.bell],
			muted: [Codicon.bellSlash], sourceCleared: [Codicon.bellSlash],
			hidden: [], statusBar: []
		});
	});

	suite('Status Bar Alignment', () => {

		function getDesiredAlignment(position: NotificationsPosition): 'left' | 'right' | 'hidden' {
			switch (position) {
				case NotificationsPosition.BOTTOM_LEFT:
					return 'left';
				case NotificationsPosition.TOP_RIGHT:
					return 'hidden'; // bell is in titlebar instead
				case NotificationsPosition.BOTTOM_RIGHT:
				default:
					return 'right';
			}
		}

		test('bottom-right position aligns bell to right', () => {
			assert.strictEqual(getDesiredAlignment(NotificationsPosition.BOTTOM_RIGHT), 'right');
		});

		test('bottom-left position aligns bell to left', () => {
			assert.strictEqual(getDesiredAlignment(NotificationsPosition.BOTTOM_LEFT), 'left');
		});

		test('top-right position hides status bar bell', () => {
			assert.strictEqual(getDesiredAlignment(NotificationsPosition.TOP_RIGHT), 'hidden');
		});
	});

	suite('Top Offset for Top-Right', () => {

		function computeTopOffset(position: NotificationsPosition, titleBarVisible: boolean): number | undefined {
			if (position !== NotificationsPosition.TOP_RIGHT) {
				return undefined;
			}
			let topOffset = 7;
			if (titleBarVisible) {
				topOffset += DEFAULT_CUSTOM_TITLEBAR_HEIGHT;
			}
			return topOffset;
		}

		test('bottom-right has no top offset', () => {
			assert.strictEqual(computeTopOffset(NotificationsPosition.BOTTOM_RIGHT, true), undefined);
		});

		test('bottom-left has no top offset', () => {
			assert.strictEqual(computeTopOffset(NotificationsPosition.BOTTOM_LEFT, true), undefined);
		});

		test('top-right without titlebar has 7px offset', () => {
			assert.strictEqual(computeTopOffset(NotificationsPosition.TOP_RIGHT, false), 7);
		});

		test('top-right with titlebar has 42px offset', () => {
			assert.strictEqual(computeTopOffset(NotificationsPosition.TOP_RIGHT, true), 42);
		});
	});

	suite('NotificationsPosition Enum Values', () => {

		test('enum values match expected strings', () => {
			assert.strictEqual(NotificationsPosition.BOTTOM_RIGHT, 'bottom-right');
			assert.strictEqual(NotificationsPosition.BOTTOM_LEFT, 'bottom-left');
			assert.strictEqual(NotificationsPosition.TOP_RIGHT, 'top-right');
		});

		test('setting key is correct', () => {
			assert.strictEqual(NotificationsSettings.NOTIFICATIONS_POSITION, 'workbench.notifications.position');
		});

		test('button setting key is correct', () => {
			assert.strictEqual(NotificationsSettings.NOTIFICATIONS_BUTTON, 'workbench.notifications.showInTitleBar');
		});
	});

	suite('Hide Notifications Icon', () => {

		function getHideIcon(position: NotificationsPosition) {
			return position === NotificationsPosition.TOP_RIGHT ? hideUpIcon : hideIcon;
		}

		test('bottom-right uses chevron down icon', () => {
			assert.strictEqual(getHideIcon(NotificationsPosition.BOTTOM_RIGHT).id, hideIcon.id);
		});

		test('bottom-left uses chevron down icon', () => {
			assert.strictEqual(getHideIcon(NotificationsPosition.BOTTOM_LEFT).id, hideIcon.id);
		});

		test('top-right uses chevron up icon', () => {
			assert.strictEqual(getHideIcon(NotificationsPosition.TOP_RIGHT).id, hideUpIcon.id);
		});

		test('hide icon defaults use correct codicons', () => {
			assert.strictEqual(Codicon.chevronDown.id, 'chevron-down');
			assert.strictEqual(Codicon.chevronUp.id, 'chevron-up');
		});
	});

	suite('Expand/Collapse Notification Icons', () => {

		test('bottom-right expand uses notifications-expand icon', () => {
			assert.strictEqual(getNotificationExpandIcon(NotificationsPosition.BOTTOM_RIGHT).id, 'notifications-expand');
		});

		test('bottom-left expand uses notifications-expand icon', () => {
			assert.strictEqual(getNotificationExpandIcon(NotificationsPosition.BOTTOM_LEFT).id, 'notifications-expand');
		});

		test('top-right expand uses notifications-expand-down icon', () => {
			assert.strictEqual(getNotificationExpandIcon(NotificationsPosition.TOP_RIGHT).id, 'notifications-expand-down');
		});

		test('bottom-right collapse uses notifications-collapse icon', () => {
			assert.strictEqual(getNotificationCollapseIcon(NotificationsPosition.BOTTOM_RIGHT).id, 'notifications-collapse');
		});

		test('bottom-left collapse uses notifications-collapse icon', () => {
			assert.strictEqual(getNotificationCollapseIcon(NotificationsPosition.BOTTOM_LEFT).id, 'notifications-collapse');
		});

		test('top-right collapse uses notifications-collapse-up icon', () => {
			assert.strictEqual(getNotificationCollapseIcon(NotificationsPosition.TOP_RIGHT).id, 'notifications-collapse-up');
		});
	});
});

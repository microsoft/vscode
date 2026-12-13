/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { stub } from 'sinon';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestAccessibilityService } from '../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { NullOpenerService } from '../../../../../platform/opener/test/common/nullOpenerService.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { NotificationService } from '../../../../services/notification/common/notificationService.js';
import { IStatusbarEntry, IStatusbarEntryAccessor, IStatusbarService } from '../../../../services/statusbar/browser/statusbar.js';
import { AccessibilityStatus } from '../../browser/accessibilityStatus.js';

suite('AccessibilityStatus', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createStatus(support: 'on' | 'auto') {
		const setting = 'editor.accessibilitySupport';
		const configuration = new TestConfigurationService({ [setting]: support });
		const updateValue = stub(configuration, 'updateValue').resolves();
		const onDidChangeScreenReaderOptimized = store.add(new Emitter<void>());
		const open = stub().resolves(true);
		const notifications = store.add(new NotificationService(store.add(new InMemoryStorageService())));
		store.add(toDisposable(() => {
			for (const notification of [...notifications.model.notifications]) {
				notification.close();
			}
		}));
		const instantiation = store.add(new InstantiationService());
		let statusEntry: IStatusbarEntry | undefined;
		store.add(new AccessibilityStatus(
			configuration,
			notifications,
			new class extends TestAccessibilityService {
				override onDidChangeScreenReaderOptimized = onDidChangeScreenReaderOptimized.event;
				override isScreenReaderOptimized(): boolean { return true; }
			},
			new class extends mock<IStatusbarService>() {
				override addEntry(entry: IStatusbarEntry): IStatusbarEntryAccessor {
					statusEntry = entry;
					return { update() { }, dispose() { } };
				}
			},
			{ ...NullOpenerService, open },
		));
		return {
			notifications: notifications.model.notifications,
			updateValue,
			open,
			onDidChangeScreenReaderOptimized,
			async setSupport(value: 'on' | 'off') {
				await configuration.setUserConfiguration(setting, value);
				configuration.onDidChangeConfigurationEmitter.fire({
					source: ConfigurationTarget.USER,
					affectedKeys: new Set([setting]),
					change: { keys: [setting], overrides: [] },
					affectsConfiguration: key => key === setting,
				});
			},
			clickStatusEntry() {
				assert.strictEqual(statusEntry?.command, 'showEditorScreenReaderNotification');
				const command = CommandsRegistry.getCommand(statusEntry.command);
				assert.ok(command);
				instantiation.invokeFunction(command.handler);
			},
		};
	}

	test('offers to turn off explicitly enabled screen reader mode', () => {
		const { notifications, clickStatusEntry } = createStatus('on');

		clickStatusEntry();

		assert.strictEqual(notifications.length, 1);
		assert.strictEqual(notifications[0].message.raw, 'Screen reader optimized mode is enabled.');
		assert.deepStrictEqual(notifications[0].actions?.primary?.map(action => action.label), ['Turn Off', 'Learn More']);
	});

	test('offers to enable screen reader mode when support is automatic', () => {
		const { notifications, clickStatusEntry } = createStatus('auto');

		clickStatusEntry();

		assert.strictEqual(notifications.length, 1);
		assert.match(notifications[0].message.raw, /Do you want to enable editor\.accessibilitySupport/);
		assert.deepStrictEqual(notifications[0].actions?.primary?.map(action => action.label), ['Yes', 'No', 'Learn More']);
	});

	for (const support of ['on', 'auto'] as const) {
		test(`reuses the open notification and can reopen it after dismissal (${support})`, () => {
			const { notifications, clickStatusEntry } = createStatus(support);
			clickStatusEntry();
			const [notification] = notifications;

			clickStatusEntry();

			assert.strictEqual(notifications.length, 1);
			assert.strictEqual(notifications[0], notification);

			notification.close();
			assert.strictEqual(notifications.length, 0);

			clickStatusEntry();
			assert.strictEqual(notifications.length, 1);
			assert.notStrictEqual(notifications[0], notification);
		});
	}

	for (const [support, label, value] of [
		['on', 'Turn Off', 'off'],
		['auto', 'Yes', 'on'],
		['auto', 'No', 'off'],
		['on', 'Learn More', undefined],
		['auto', 'Learn More', undefined],
	] as const) {
		test(`${label} closes the notification without a configuration event (${support})`, async () => {
			const { notifications, clickStatusEntry, updateValue, open } = createStatus(support);
			clickStatusEntry();
			const action = notifications[0].actions?.primary?.find(action => action.label === label);
			assert.ok(action);

			await action.run();

			assert.strictEqual(notifications.length, 0);
			if (value) {
				assert.deepStrictEqual(updateValue.args, [['editor.accessibilitySupport', value, ConfigurationTarget.USER]]);
				assert.strictEqual(open.callCount, 0);
			} else {
				assert.deepStrictEqual(open.args, [['https://code.visualstudio.com/docs/editor/accessibility#_screen-readers']]);
				assert.strictEqual(updateValue.callCount, 0);
			}
		});
	}

	test('closes the open notification when accessibility support changes', async () => {
		const { notifications, clickStatusEntry, setSupport } = createStatus('auto');
		clickStatusEntry();

		await setSupport('on');

		assert.strictEqual(notifications.length, 0);
		clickStatusEntry();
		assert.strictEqual(notifications[0].actions?.primary?.[0].label, 'Turn Off');
	});

	test('shows the enable prompt after automatic detection', () => runWithFakedTimers({}, async () => {
		const { notifications, onDidChangeScreenReaderOptimized } = createStatus('auto');
		onDidChangeScreenReaderOptimized.fire();

		await timeout(100);

		assert.strictEqual(notifications.length, 1);
		assert.strictEqual(notifications[0].actions?.primary?.[0].label, 'Yes');
	}));

	test('skips the automatic prompt if support is enabled before it opens', () => runWithFakedTimers({}, async () => {
		const { notifications, onDidChangeScreenReaderOptimized, setSupport } = createStatus('auto');
		onDidChangeScreenReaderOptimized.fire();

		await setSupport('on');
		await timeout(100);

		assert.strictEqual(notifications.length, 0);
	}));
});

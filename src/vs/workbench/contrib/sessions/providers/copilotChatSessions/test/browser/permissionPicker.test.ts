/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../../../../../base/browser/dom.js';
import { IAction } from '../../../../../../../base/common/actions.js';
import { isMarkdownString } from '../../../../../../../base/common/htmlContent.js';
import { timeout } from '../../../../../../../base/common/async.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { mock } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { ActionListWidget, IActionListDelegate, IActionListItem } from '../../../../../../../platform/actionWidget/browser/actionList.js';
import { IActionWidgetService } from '../../../../../../../platform/actionWidget/browser/actionWidget.js';
import { IAgentHostEnablementService } from '../../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IConfigurationValue } from '../../../../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../../../../platform/dialogs/common/dialogs.js';
import { TestDialogService } from '../../../../../../../platform/dialogs/test/common/testDialogService.js';
import { IHoverService } from '../../../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../../../platform/hover/test/browser/nullHoverService.js';
import { TestInstantiationService } from '../../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IKeybindingService } from '../../../../../../../platform/keybinding/common/keybinding.js';
import { MockKeybindingService } from '../../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IOpenerService } from '../../../../../../../platform/opener/common/opener.js';
import { NullOpenerService } from '../../../../../../../platform/opener/test/common/nullOpenerService.js';
import { COPILOT_SANDBOX_ALLOW_BYPASS_KEY, IManagedSettingsService, ManagedSettingsData } from '../../../../../../../platform/policy/common/copilotManagedSettings.js';
import { Emitter } from '../../../../../../../base/common/event.js';
import { constObservable, observableFromEvent, observableValue } from '../../../../../../../base/common/observable.js';
import { AgentSandboxEnabledValue } from '../../../../../../../platform/sandbox/common/settings.js';
import { NullTelemetryService } from '../../../../../../../platform/telemetry/common/telemetryUtils.js';
import { ChatConfiguration, ChatPermissionLevel } from '../../../../../chat/common/constants.js';
import { resetShownWarnings } from '../../../../../chat/common/chatPermissionWarnings.js';
import { TestStorageService } from '../../../../../../test/common/workbenchTestServices.js';
import { IWorkbenchLayoutService } from '../../../../../../services/layout/browser/layoutService.js';
import { DEFAULT_PERMISSION_LEVELS, getPermissionLevelMeta, IPermissionPickerDelegate, PermissionPicker } from '../../browser/permissionPicker.js';
import { IUnavailablePermissionLevel } from '../../../../../chat/browser/agentSessions/agentHost/agentHostModePickerPresentation.js';
import { MobilePermissionPicker } from '../../browser/mobilePermissionPicker.js';
import { PickerActionViewItem } from '../../../agentHost/browser/agentHostSessionConfigPicker.js';
import { IChatPhoneInputPresenter } from '../../../../../chat/browser/widget/input/chatPhoneInputPresenter.js';
import { ISessionHost } from '../../../../../../services/sessions/browser/sessionHost.js';

const POLICY_DESCRIPTION = '$(briefcase) Disabled by your organization';
const POLICY_HOVER = 'Your organization doesn\'t allow this permission level. Contact your administrator.';

suite('Copilot PermissionPicker', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => resetShownWarnings());
	const unmanagedEnablementService: IAgentHostEnablementService = {
		_serviceBrand: undefined,
		enabled: constObservable(true),
		managedSandboxEnforced: constObservable(false),
		managedSandboxAllowsBypass: constObservable(false),
	};

	test('toolbar focus and focusability target the permission trigger rather than its slot', () => {
		const container = dom.append(document.body, dom.$('div'));
		store.add(toDisposable(() => container.remove()));
		const configuration = new TestConfigurationService();
		store.add(configuration.onDidChangeConfigurationEmitter);
		const picker = new PermissionPicker(
			{ getPermissionLevelMeta: (_level, meta) => meta, setPermissionLevel: () => { } },
			new class extends mock<IActionWidgetService>() { }(),
			configuration,
			new TestDialogService(),
			new class extends mock<IOpenerService>() { }(),
			store.add(new TestStorageService()),
			NullTelemetryService,
			new class extends mock<IHoverService>() { }(),
			unmanagedEnablementService,
		);
		const item = store.add(new PickerActionViewItem(picker, undefined, true));
		item.render(container);
		const trigger = container.querySelector<HTMLElement>('.action-label')!;
		item.setFocusable(false);
		const disabledTabIndex = trigger.tabIndex;
		item.setFocusable(true);
		item.focus();
		assert.deepStrictEqual({ disabledTabIndex, enabledTabIndex: trigger.tabIndex, focused: document.activeElement === trigger, itemFocused: item.isFocused() }, {
			disabledTabIndex: -1, enabledTabIndex: 0, focused: true, itemFocused: true,
		});
	});

	for (const policyRestricted of [false, true]) {
		test(`labels Assisted permissions as recommended on phones${policyRestricted ? ' while honoring enterprise policy' : ''}`, async () => {
			const container = dom.append(document.body, dom.$('.phone-layout'));
			store.add(toDisposable(() => container.remove()));
			const configurationService = new class extends TestConfigurationService {
				override inspect<T>(key: string): IConfigurationValue<T> {
					const result = super.inspect<T>(key);
					return { ...result, policyValue: policyRestricted && key === ChatConfiguration.GlobalAutoApprove ? result.value : undefined };
				}
			}({ [ChatConfiguration.GlobalAutoApprove]: false });
			store.add(configurationService.onDidChangeConfigurationEmitter);
			const picker = store.add(new MobilePermissionPicker(
				{
					availableLevels: [ChatPermissionLevel.Default, ChatPermissionLevel.Assisted, ChatPermissionLevel.AutoApprove],
					currentPermissionLevel: constObservable(ChatPermissionLevel.Default),
					getPermissionLevelMeta: (_level, meta) => meta,
					setPermissionLevel: () => { throw new Error('Opening or dismissing the picker must not change permissions'); },
				},
				new class extends mock<IActionWidgetService>() {
					override readonly isVisible = false;
				}(),
				configurationService,
				new TestDialogService(),
				new class extends mock<IOpenerService>() { }(),
				store.add(new TestStorageService()),
				NullTelemetryService,
				new class extends mock<IHoverService>() { }(),
				new class extends mock<IWorkbenchLayoutService>() {
					override readonly mainContainer = container;
				}(),
				unmanagedEnablementService,
				new class extends mock<IChatPhoneInputPresenter>() {
					override readonly enabled = constObservable(false);
				}(),
				new class extends mock<ISessionHost>() { }(),
			));
			picker.render(container);
			picker.showPicker();
			store.add(toDisposable(() => container.querySelector<HTMLButtonElement>('.mobile-picker-sheet-done')?.click()));
			const levels = Array.from(container.querySelectorAll<HTMLButtonElement>('.mobile-picker-sheet-item')).slice(0, 3).map(row => ({
				label: row.querySelector('.mobile-picker-sheet-label')?.textContent,
				badge: row.querySelector('.mobile-picker-sheet-badge')?.textContent,
				ariaLabel: row.ariaLabel,
				disabled: row.disabled,
			}));
			container.querySelector<HTMLButtonElement>('.mobile-picker-sheet-done')!.click();
			await timeout(200);

			assert.deepStrictEqual(levels, [
				{ label: 'Default permissions', badge: undefined, ariaLabel: null, disabled: false },
				{
					label: 'Assisted permissions', badge: policyRestricted ? undefined : 'Recommended', disabled: policyRestricted,
					ariaLabel: policyRestricted
						? null
						: 'Assisted permissions, Recommended, Evaluates risk before running tools',
				},
				{ label: 'Allow all', badge: undefined, ariaLabel: null, disabled: policyRestricted },
			]);
		});

		test(`labels Assisted permissions as recommended by default${policyRestricted ? ' but disables it under enterprise policy' : ''}`, async () => {
			const configurationService = new class extends TestConfigurationService {
				override inspect<T>(key: string): IConfigurationValue<T> {
					const result = super.inspect<T>(key);
					return { ...result, policyValue: policyRestricted && key === ChatConfiguration.GlobalAutoApprove ? result.value : undefined };
				}
			}({
				[ChatConfiguration.GlobalAutoApprove]: false,
				'chat.assistedPermissions.enabled': false,
			});
			store.add(configurationService.onDidChangeConfigurationEmitter);
			const writes: ChatPermissionLevel[] = [];
			const picker = store.add(new PermissionPicker(
				{
					availableLevels: [ChatPermissionLevel.Default, ChatPermissionLevel.Assisted, ChatPermissionLevel.AutoApprove],
					getPermissionLevelMeta: (_level, meta) => meta,
					setPermissionLevel: level => { writes.push(level); },
				},
				new class extends mock<IActionWidgetService>() {
					override hide(): void { }
				}(),
				configurationService,
				new TestDialogService(undefined, { result: true }),
				new class extends mock<IOpenerService>() { }(),
				store.add(new TestStorageService()),
				NullTelemetryService,
				new class extends mock<IHoverService>() { }(),
				unmanagedEnablementService,
			));
			const items = picker.getActionListItems(() => true);
			const assisted = items.find(item => item.item?.id === 'permissionPicker.assisted')!;
			await assisted.item!.run();

			assert.deepStrictEqual({
				levels: items.filter(item => item.detail || item.description).map(item => ({ label: item.label, badge: item.badge, disabled: item.disabled, description: typeof item.description === 'object' ? item.description.value : item.description })),
				hover: isMarkdownString(assisted.hover?.content) ? assisted.hover?.content.value : assisted.hover?.content,
				writes,
			}, {
				levels: [
					{ label: 'Default permissions', badge: undefined, disabled: false, description: undefined },
					{ label: 'Assisted permissions', badge: policyRestricted ? undefined : 'Recommended', disabled: policyRestricted, description: policyRestricted ? POLICY_DESCRIPTION : undefined },
					{ label: 'Allow all', badge: undefined, disabled: policyRestricted, description: policyRestricted ? POLICY_DESCRIPTION : undefined },
				],
				hover: policyRestricted ? POLICY_HOVER : 'An LLM judge evaluates each tool call. Tools it doesn\'t approve require your approval.',
				writes: policyRestricted ? [] : [ChatPermissionLevel.Assisted],
			});
		});
	}

	for (const activation of ['mouse', 'keyboard'] as const) {
		test(`keeps host policy-disabled levels visible, explained and non-selectable (${activation})`, async () => {
			const unavailableLevels = observableValue<readonly IUnavailablePermissionLevel[]>('unavailableLevels', []);
			const opened: string[] = [];
			const writes: ChatPermissionLevel[] = [];
			const opener = new class extends mock<IOpenerService>() {
				override async open(resource: URI | string) { opened.push(resource.toString()); return true; }
			}();
			const instantiationService = store.add(new TestInstantiationService());
			instantiationService.set(IKeybindingService, new MockKeybindingService());
			instantiationService.set(IHoverService, NullHoverService);
			instantiationService.set(IOpenerService, opener);
			let hides = 0;
			let selections = 0;
			const actionWidget = new class extends mock<IActionWidgetService>() {
				override readonly isVisible = false;
				override show(): void { }
				override hide(): void { hides++; }
			}();
			const configuration = new TestConfigurationService();
			store.add(configuration.onDidChangeConfigurationEmitter);
			const picker = store.add(new PermissionPicker({
				availableLevels: [ChatPermissionLevel.Default, ChatPermissionLevel.Assisted],
				unavailableLevels,
				currentPermissionLevel: constObservable(ChatPermissionLevel.Default),
				getPermissionLevelMeta: (_level, meta) => meta,
				setPermissionLevel: level => { writes.push(level); },
			}, actionWidget, configuration, new TestDialogService(undefined, { result: true }), opener, store.add(new TestStorageService()),
				NullTelemetryService, NullHoverService, unmanagedEnablementService));

			// A menu opened before the policy refresh must not select the newly disabled level.
			const stale = picker.getActionListItems(() => true);
			const watcher = picker.watchActionItems(stale);
			unavailableLevels.set([{ level: ChatPermissionLevel.Assisted, byPolicy: true }, { level: ChatPermissionLevel.AutoApprove, byPolicy: false }], undefined);
			const hidesAfterRefresh = hides;
			watcher.dispose();
			await stale.find(item => item.item?.id === 'permissionPicker.assisted')!.item!.run();

			const items = picker.getActionListItems(() => true).filter(item => item.detail || item.description);
			const widget = store.add(instantiationService.createInstance(
				ActionListWidget<IAction>, 'policyPermissionPicker', false, items,
				{ onSelect: () => { selections++; }, onHide: () => { } }, undefined, { showFilter: false },
			));
			document.body.appendChild(widget.domNode);
			store.add(toDisposable(() => widget.domNode.remove()));
			widget.layout(200, 400);
			const rows = Array.from(widget.domNode.querySelectorAll<HTMLElement>('.monaco-list-row'));
			widget.focusItemById('permissionPicker.assisted');
			if (activation === 'mouse') {
				rows[1].click();
			} else {
				widget.acceptSelected();
			}
			for (const item of items) {
				await item.item?.run();
			}

			assert.deepStrictEqual({
				hidesAfterRefresh,
				levels: items.map(item => ({
					label: item.label, disabled: item.disabled, badge: item.badge, detail: item.detail, ariaDescription: item.ariaDescription,
					description: typeof item.description === 'object' ? item.description.value : item.description,
					hover: isMarkdownString(item.hover?.content) ? item.hover?.content.value : item.hover?.content,
				})),
				rows: rows.map(row => row.classList.contains('option-disabled')),
				links: widget.domNode.querySelectorAll('.description a').length,
				badges: Array.from(widget.domNode.querySelectorAll<HTMLElement>('.action-item-badge')).filter(badge => badge.style.display !== 'none').length,
				opened, selections, writes,
			}, {
				hidesAfterRefresh: 1,
				levels: [
					{ label: 'Default permissions', disabled: false, badge: undefined, detail: 'Asks when approval settings don\'t apply', ariaDescription: undefined, description: undefined, hover: undefined },
					{
						label: 'Assisted permissions', disabled: true, badge: undefined, detail: undefined,
						ariaDescription: 'Disabled by your organization. Contact your administrator.',
						description: POLICY_DESCRIPTION, hover: POLICY_HOVER,
					},
					{
						label: 'Allow all', disabled: true, badge: undefined, detail: undefined,
						ariaDescription: 'Unavailable. The agent host doesn\'t allow this permission level for this session.',
						description: 'Unavailable',
						hover: 'The agent host doesn\'t allow this permission level for this session.',
					},
				],
				rows: [false, true, true],
				links: 0,
				badges: 0,
				opened: [], selections: 0, writes: [ChatPermissionLevel.Default],
			});
		});
	}

	test('restores trigger focus after pointer and keyboard activation', () => {
		let onHide: (() => void) | undefined;
		const actionWidgetService = new class extends mock<IActionWidgetService>() {
			override readonly isVisible = false;
			override show<T>(_user: string, _supportsPreview: boolean, _items: readonly IActionListItem<T>[], delegate: IActionListDelegate<T>): void {
				onHide = delegate.onHide;
			}
			override hide(): void { }
		}();
		const delegate: IPermissionPickerDelegate = {
			getPermissionLevelMeta: (_level, meta) => meta,
			setPermissionLevel: () => { },
		};
		const picker = store.add(new PermissionPicker(
			delegate,
			actionWidgetService,
			new TestConfigurationService(),
			new class extends mock<IDialogService>() { }(),
			new class extends mock<IOpenerService>() { }(),
			store.add(new TestStorageService()),
			NullTelemetryService,
			{ ...NullHoverService },
			unmanagedEnablementService,
		));
		const container = document.createElement('div');
		picker.render(container);
		const trigger = container.querySelector<HTMLElement>('a.action-label');
		assert.ok(trigger);
		let focusCalls = 0;
		trigger.focus = () => focusCalls++;

		trigger.click();
		assert.ok(onHide);
		onHide();
		const pointerFocusCalls = focusCalls;

		trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		assert.ok(onHide);
		onHide();

		assert.deepStrictEqual({
			pointerFocusCalls,
			keyboardFocusCalls: focusCalls,
		}, {
			pointerFocusCalls: 1,
			keyboardFocusCalls: 2,
		});
	});

	test('sandbox toggle permits managed session changes when bypass is allowed', async () => {
		const sandboxSettingId = 'test.sandbox.enabled';
		const writes: unknown[] = [];
		const configurationService = new class extends TestConfigurationService {
			override async updateValue(key: string, value: unknown): Promise<void> {
				writes.push({ key, value });
			}
		}();
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const managedSandboxEnforced = observableValue('managedSandboxEnforced', false);
		const sandboxEnabled = observableValue<boolean | undefined>('sandboxEnabled', undefined);
		let allowBypass: boolean | undefined;
		const managedSettingsChanged = store.add(new Emitter<void>());
		const managedSettingsService: IManagedSettingsService = {
			_serviceBrand: undefined,
			onDidChangeManagedSettings: managedSettingsChanged.event,
			getManagedSettingValue: key => key === COPILOT_SANDBOX_ALLOW_BYPASS_KEY ? allowBypass : undefined,
			getManagedSettings: (): ManagedSettingsData => allowBypass === undefined ? {} : { [COPILOT_SANDBOX_ALLOW_BYPASS_KEY]: allowBypass },
		};
		const enablementService: IAgentHostEnablementService = {
			_serviceBrand: undefined,
			enabled: constObservable(true),
			managedSandboxEnforced,
			managedSandboxAllowsBypass: observableFromEvent(managedSettingsService, managedSettingsChanged.event, () => allowBypass === true),
		};
		const visibleStates: { disabled: boolean | undefined; rowDisabled: boolean | undefined; title: string | undefined; hasHover: boolean }[] = [];
		let onHide: (() => void) | undefined;
		const recordVisibleState = <T>(items: readonly IActionListItem<T>[]) => {
			const item = items.find(item => item.standaloneToggle);
			assert.ok(item?.standaloneToggle);
			visibleStates.push({ disabled: item.standaloneToggle.disabled, rowDisabled: item.disabled, title: item.standaloneToggle.title, hasHover: !!item.hover });
		};
		const actionWidgetService = new class extends mock<IActionWidgetService>() {
			override readonly isVisible = false;
			override show<T>(_user: string, _supportsPreview: boolean, items: readonly IActionListItem<T>[], delegate: IActionListDelegate<T>): void {
				onHide = delegate.onHide;
				recordVisibleState(items);
			}
			override updateItems<T>(items: readonly IActionListItem<T>[]): void {
				recordVisibleState(items);
			}
		}();
		const picker = store.add(new PermissionPicker(
			{
				getPermissionLevelMeta: (_level, meta) => meta,
				setPermissionLevel: () => { },
				isSandboxToggleApplicable: () => true,
				getSandboxToggleProvider: () => 'copilotcli',
				getSandboxToggleSettingId: () => sandboxSettingId,
				sandboxEnabled,
				setSandboxEnabled: enabled => { writes.push({ session: 'test-session', enabled }); },
				managedSandboxEnforced,
			},
			actionWidgetService,
			configurationService,
			new class extends mock<IDialogService>() { }(),
			new class extends mock<IOpenerService>() { }(),
			store.add(new TestStorageService()),
			NullTelemetryService,
			new class extends mock<IHoverService>() { }(),
			enablementService,
		));

		for (const managed of [false, true]) {
			managedSandboxEnforced.set(managed, undefined);
			for (const bypass of [undefined, false, true]) {
				allowBypass = bypass;
				for (const configured of [AgentSandboxEnabledValue.Off, AgentSandboxEnabledValue.On]) {
					await configurationService.setUserConfiguration(sandboxSettingId, configured);
					const toggle = picker['_getSandboxStandaloneToggle']()!;
					const initiallyChecked = toggle.checked;
					writes.length = 0;
					toggle.onChange(false);
					toggle.onChange(true);
					const disabled = managed && bypass !== true;
					assert.deepStrictEqual({ checked: toggle.checked, disabled: toggle.disabled, title: toggle.title, writes }, {
						checked: true,
						disabled,
						title: managed
							? disabled ? 'Sandboxing is required by your organization' : 'Your organization allows you to turn sandboxing off for this session. Changes are subject to runtime approval.'
							: 'Run this session\'s commands and tools inside a sandbox that restricts file system and network access. The applied setting is saved for this session and checked against your organization\'s current requirements when restored.',
						writes: disabled ? [] : (initiallyChecked ? [false, true] : [true]).map(enabled => ({ session: 'test-session', enabled })),
					});
				}
			}
		}

		managedSandboxEnforced.set(false, undefined);
		sandboxEnabled.set(false, undefined);
		assert.strictEqual(picker['_getSandboxStandaloneToggle']()!.checked, false);
		sandboxEnabled.set(true, undefined);
		await configurationService.setUserConfiguration(sandboxSettingId, AgentSandboxEnabledValue.Off);
		assert.strictEqual(picker['_getSandboxStandaloneToggle']()!.checked, true);
		sandboxEnabled.set(undefined, undefined);

		const toggle = picker['_getSandboxStandaloneToggle']()!;
		managedSandboxEnforced.set(true, undefined);
		allowBypass = false;
		writes.length = 0;
		toggle.onChange(false);
		assert.deepStrictEqual({ writes, disabled: picker['_getSandboxStandaloneToggle']()!.disabled }, { writes: [], disabled: true });
		allowBypass = true;
		assert.strictEqual(picker['_getSandboxStandaloneToggle']()!.disabled, false);

		picker['_triggerElement'] = document.createElement('div');
		allowBypass = false;
		picker.showPicker();
		picker['_sandboxDefaultChanged'].trigger(undefined);
		picker['_sandboxDefaultChanged'].trigger(undefined);
		allowBypass = true;
		managedSettingsChanged.fire();
		managedSettingsChanged.fire();
		managedSandboxEnforced.set(false, undefined);
		managedSandboxEnforced.set(true, undefined);
		allowBypass = false;
		managedSettingsChanged.fire();
		assert.ok(onHide);
		onHide();
		allowBypass = true;
		managedSettingsChanged.fire();
		assert.deepStrictEqual(visibleStates, [
			{ disabled: true, rowDisabled: true, title: 'Sandboxing is required by your organization', hasHover: true },
			{ disabled: false, rowDisabled: false, title: 'Your organization allows you to turn sandboxing off for this session. Changes are subject to runtime approval.', hasHover: false },
			{ disabled: false, rowDisabled: false, title: 'Run this session\'s commands and tools inside a sandbox that restricts file system and network access. The applied setting is saved for this session and checked against your organization\'s current requirements when restored.', hasHover: false },
			{ disabled: false, rowDisabled: false, title: 'Your organization allows you to turn sandboxing off for this session. Changes are subject to runtime approval.', hasHover: false },
			{ disabled: true, rowDisabled: true, title: 'Sandboxing is required by your organization', hasHover: true },
		]);
	});

	test('sandbox toggle observes requested selections without waiting for host confirmation', () => {
		const configurationService = new TestConfigurationService();
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const allowsBypass = observableValue('sessionAllowsBypass', false);
		const confirmedEnabled = observableValue<boolean | undefined>('confirmedEnabled', undefined);
		const sandboxEnabled = observableValue('sandboxEnabled', false);
		const writes: boolean[] = [];
		const states: { checked: boolean | undefined; disabled: boolean | undefined }[] = [];
		const record = <T>(items: readonly IActionListItem<T>[]) => {
			const toggle = items.find(item => item.standaloneToggle)?.standaloneToggle;
			states.push({ checked: toggle?.checked, disabled: toggle?.disabled });
		};
		const picker = store.add(new PermissionPicker(
			{
				getPermissionLevelMeta: (_level, meta) => meta,
				setPermissionLevel: () => { },
				isSandboxToggleApplicable: () => true,
				getSandboxToggleProvider: () => 'copilotcli',
				getSandboxToggleSettingId: () => 'test.sandbox.enabled',
				sandboxEnabled,
				sandboxConfirmedEnabled: confirmedEnabled,
				setSandboxEnabled: enabled => {
					writes.push(enabled);
					sandboxEnabled.set(enabled, undefined);
				},
				managedSandboxEnforced: constObservable(true),
				managedSandboxAllowsBypass: allowsBypass,
			},
			new class extends mock<IActionWidgetService>() {
				override readonly isVisible = false;
				override updateItems<T>(items: readonly IActionListItem<T>[]): void { record(items); }
			}(),
			configurationService,
			new TestDialogService(),
			new class extends mock<IOpenerService>() { }(),
			store.add(new TestStorageService()),
			NullTelemetryService,
			new class extends mock<IHoverService>() { }(),
			{ ...unmanagedEnablementService, managedSandboxAllowsBypass: constObservable(true) },
		));
		const items = picker.getActionListItems(() => true);
		record(items);
		store.add(picker.watchSandboxToggle(items));
		items.find(item => item.standaloneToggle)!.standaloneToggle!.onChange(false);
		allowsBypass.set(true, undefined);
		confirmedEnabled.set(false, undefined);
		picker.getActionListItems(() => true).find(item => item.standaloneToggle)!.standaloneToggle!.onChange(true);
		confirmedEnabled.set(true, undefined);
		allowsBypass.set(false, undefined);
		assert.deepStrictEqual({ states, writes }, {
			states: [
				{ checked: true, disabled: true },
				{ checked: false, disabled: false },
				{ checked: true, disabled: false },
				{ checked: true, disabled: true },
			],
			writes: [true],
		});
	});

	test('uses descriptions aligned with the agent host permission picker', () => {
		assert.deepStrictEqual(DEFAULT_PERMISSION_LEVELS.map(level => ({
			level,
			label: getPermissionLevelMeta(level).label,
			detail: getPermissionLevelMeta(level).detail,
		})), [
			{
				level: ChatPermissionLevel.Default,
				label: 'Default permissions',
				detail: 'Asks when approval settings don\'t apply',
			},
			{
				level: ChatPermissionLevel.AutoApprove,
				label: 'Allow all',
				detail: 'Runs tool calls without asking',
			},
			{
				level: ChatPermissionLevel.Autopilot,
				label: 'Autopilot (Preview)',
				detail: 'Works autonomously within permissions',
			},
		]);
	});

	for (const { requestedOn, managed } of [{ requestedOn: false, managed: false }, { requestedOn: true, managed: false }, { requestedOn: false, managed: true }]) {
		test(`refreshes the rendered sandbox row when a preferred Dev Container falls back with sandboxing ${managed ? 'managed' : requestedOn ? 'On' : 'Off'}`, () => {
			const configuration = new TestConfigurationService();
			store.add(configuration.onDidChangeConfigurationEmitter);
			const sandboxDevContainer = observableValue('sandboxDevContainer', true);
			const writes: boolean[] = [];
			const instantiationService = store.add(new TestInstantiationService());
			instantiationService.set(IKeybindingService, new MockKeybindingService());
			instantiationService.set(IHoverService, NullHoverService);
			instantiationService.set(IOpenerService, NullOpenerService);
			let widget: ActionListWidget<IAction> | undefined;
			let visibleItems: readonly IActionListItem<IAction>[] = [];
			let onHide: (() => void) | undefined;
			let hides = 0;
			const actionWidget = new class extends mock<IActionWidgetService>() {
				override readonly isVisible = false;
				override show<T>(_user: string, _supportsPreview: boolean, items: readonly IActionListItem<T>[], delegate: IActionListDelegate<T>): void {
					visibleItems = items as readonly IActionListItem<IAction>[];
					onHide = delegate.onHide;
					widget = store.add(instantiationService.createInstance(
						ActionListWidget<IAction>, 'testPermissionPicker', false, visibleItems,
						{ onSelect: () => { }, onHide: () => { } }, undefined, { showFilter: false },
					));
					document.body.appendChild(widget.domNode);
					store.add(toDisposable(() => widget?.domNode.remove()));
					widget.layout(400, 350);
				}
				override updateItems<T>(items: readonly IActionListItem<T>[]): void {
					visibleItems = items as readonly IActionListItem<IAction>[];
					widget!.updateItems(visibleItems);
				}
				override hide(): void { hides++; onHide?.(); }
			}();
			const picker = store.add(new PermissionPicker({
				currentPermissionLevel: constObservable(ChatPermissionLevel.Default),
				getPermissionLevelMeta: (_level, meta) => meta,
				setPermissionLevel: () => { },
				isSandboxToggleApplicable: () => true,
				getSandboxToggleProvider: () => 'copilotcli',
				getSandboxToggleSettingId: () => 'test.sandbox.enabled',
				sandboxEnabled: constObservable(requestedOn),
				sandboxDevContainer,
				managedSandboxEnforced: constObservable(managed),
				setSandboxEnabled: value => { writes.push(value); },
			}, actionWidget, configuration, new TestDialogService(), NullOpenerService, store.add(new TestStorageService()),
				NullTelemetryService, NullHoverService, unmanagedEnablementService));
			const container = dom.append(document.body, dom.$('div'));
			store.add(toDisposable(() => container.remove()));
			picker.render(container);
			picker.showPicker();
			const row = () => widget!.domNode.querySelector<HTMLElement>('.has-standalone-toggle')!;
			assert.deepStrictEqual({
				label: row().querySelector('.title')?.firstChild?.textContent,
				info: !!row().querySelector('.codicon-info'),
				checked: row().querySelector('.monaco-switch')?.classList.contains('checked'),
			}, { label: 'Sandboxing in Dev Container', info: true, checked: requestedOn || managed });
			sandboxDevContainer.set(false, undefined);
			const item = visibleItems.find(item => item.standaloneToggle)!;
			assert.deepStrictEqual({
				label: row().querySelector('.title')?.textContent,
				itemLabel: item.item?.label,
				toggleLabel: item.standaloneToggle?.label,
				info: !!row().querySelector('.codicon-info'),
				checked: row().querySelector('.monaco-switch')?.classList.contains('checked'),
				disabled: row().querySelector<HTMLButtonElement>('.monaco-switch')?.disabled,
				permissionHover: visibleItems[0].hover,
				hides, writes,
			}, {
				label: 'Sandbox', itemLabel: 'Sandbox', toggleLabel: 'Sandbox',
				info: false, checked: requestedOn || managed, disabled: managed, permissionHover: undefined, hides: 0, writes: [],
			});
			const sandboxRow = row();
			const toggle = sandboxRow.querySelector<HTMLButtonElement>('[role="switch"]')!;
			toggle.click();
			if (managed) {
				assert.deepStrictEqual(writes, [], 'Fallback must not permit changing managed sandboxing');
			} else {
				const state = () => ({ name: sandboxRow.ariaLabel, checked: toggle.ariaChecked });
				const afterClick = state();
				widget!.focus();
				for (let i = 0; i < visibleItems.length && !widget!.getFocusedElement()?.standaloneToggle; i++) {
					widget!.focusNext();
				}
				widget!.acceptSelected();
				const on = { name: 'Sandbox, on', checked: 'true' };
				const off = { name: 'Sandbox, off', checked: 'false' };
				assert.deepStrictEqual({ afterClick, afterAccept: state(), writes }, {
					afterClick: requestedOn ? off : on, afterAccept: requestedOn ? on : off, writes: [!requestedOn, requestedOn],
				});
			}
			onHide!();
		});
	}

	for (const { supported, requestedOn } of [{ supported: undefined, requestedOn: false }, { supported: false, requestedOn: true }]) {
		test(`links Dev Container sandbox guidance to its documentation from a keyboard-reachable hover action${supported === false ? ' when the container lacks sandbox support' : ''}`, () => {
			const configuration = new TestConfigurationService();
			store.add(configuration.onDidChangeConfigurationEmitter);
			const instantiationService = store.add(new TestInstantiationService());
			instantiationService.set(IKeybindingService, new MockKeybindingService());
			instantiationService.set(IHoverService, NullHoverService);
			instantiationService.set(IOpenerService, NullOpenerService);
			let widget: ActionListWidget<IAction> | undefined;
			let onHide: (() => void) | undefined;
			const actionWidget = new class extends mock<IActionWidgetService>() {
				override readonly isVisible = false;
				override show<T>(_user: string, _supportsPreview: boolean, items: readonly IActionListItem<T>[], delegate: IActionListDelegate<T>): void {
					onHide = delegate.onHide;
					widget = store.add(instantiationService.createInstance(
						ActionListWidget<IAction>, 'testPermissionPicker', false, items as readonly IActionListItem<IAction>[],
						{ onSelect: () => { }, onHide: () => { } }, undefined, { showFilter: false },
					));
					document.body.appendChild(widget.domNode);
					store.add(toDisposable(() => widget?.domNode.remove()));
					widget.layout(400, 350);
				}
				override hide(): void { onHide?.(); }
			}();
			const opened: string[] = [];
			const openerService = new class extends mock<IOpenerService>() {
				override async open(resource: URI | string): Promise<boolean> {
					opened.push(resource.toString());
					return true;
				}
			}();
			const picker = store.add(new PermissionPicker({
				availableLevels: [ChatPermissionLevel.Default],
				currentPermissionLevel: constObservable(ChatPermissionLevel.Default),
				getPermissionLevelMeta: (_level, meta) => meta,
				setPermissionLevel: () => { },
				isSandboxToggleApplicable: () => true,
				getSandboxToggleProvider: () => 'copilotcli',
				getSandboxToggleSettingId: () => 'test.sandbox.enabled',
				sandboxEnabled: constObservable(requestedOn),
				sandboxDevContainer: constObservable(true),
				sandboxDevContainerSupported: constObservable(supported),
				setSandboxEnabled: () => { },
			}, actionWidget, configuration, new TestDialogService(), openerService, store.add(new TestStorageService()),
				NullTelemetryService, NullHoverService, unmanagedEnablementService));
			const container = dom.append(document.body, dom.$('div'));
			store.add(toDisposable(() => container.remove()));
			picker.render(container);
			picker.showPicker();
			const toggleTitle = picker['_getSandboxStandaloneToggle']()?.title;

			widget!.focus();
			widget!.focusNext();
			widget!.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
			const footerAction = widget!.domNode.querySelector<HTMLElement>('.action-list-submenu-panel .action-container');
			const tabFocused = !!footerAction && document.activeElement === footerAction;
			footerAction?.click();

			assert.deepStrictEqual({
				explanation: widget!.domNode.querySelector('.action-list-submenu-hover-header')?.textContent,
				footerActions: [...widget!.domNode.querySelectorAll('.action-list-submenu-panel .action-container')].map(action => action.textContent),
				tabFocused,
				opened,
			}, {
				explanation: toggleTitle,
				footerActions: ['Learn More'],
				tabFocused: true,
				opened: ['https://aka.ms/vscode-sandboxing-devcontainers'],
			});
			onHide!();
		});
	}

	test('updates the shield icon when sandbox configuration finishes resolving', () => {
		const sandboxSettingId = 'test.sandbox.enabled';
		const configurationService = new TestConfigurationService();
		configurationService.setUserConfiguration(sandboxSettingId, AgentSandboxEnabledValue.On);
		const isResolving = observableValue('isResolving', true);
		const sandboxEnabled = observableValue<boolean | undefined>('sandboxEnabled', undefined);
		const sandboxConfirmedEnabled = observableValue<boolean | undefined>('sandboxConfirmedEnabled', true);
		const sandboxApplyFailed = observableValue('sandboxApplyFailed', false);
		let sandboxApplicable = false;
		const sandboxDevContainer = observableValue('sandboxDevContainer', false);
		const sandboxDevContainerSupported = observableValue<boolean | undefined>('sandboxDevContainerSupported', undefined);
		const delegate: IPermissionPickerDelegate = {
			getPermissionLevelMeta: (_level, meta) => ({ ...meta, label: 'Manual permissions', icon: Codicon.key }),
			setPermissionLevel: () => { },
			setSandboxEnabled: () => { },
			isResolving,
			sandboxEnabled,
			sandboxConfirmedEnabled,
			sandboxApplyFailed,
			sandboxDevContainer,
			sandboxDevContainerSupported,
			isSandboxToggleApplicable: () => sandboxApplicable,
			getSandboxToggleProvider: () => 'copilotcli',
			getSandboxToggleSettingId: () => sandboxSettingId,
		};
		const picker = store.add(new PermissionPicker(
			delegate,
			new class extends mock<IActionWidgetService>() {
				override readonly isVisible = false;
			}(),
			configurationService,
			new class extends mock<IDialogService>() { }(),
			new class extends mock<IOpenerService>() { }(),
			store.add(new TestStorageService()),
			NullTelemetryService,
			new class extends mock<IHoverService>() { }(),
			unmanagedEnablementService,
		));
		const container = document.createElement('div');
		picker.render(container);
		const trigger = container.querySelector<HTMLElement>('a.action-label');
		assert.ok(trigger);

		const initiallySandboxed = !!trigger.querySelector('.sessions-chat-sandbox-icon');
		sandboxApplicable = true;
		isResolving.set(false, undefined);

		assert.deepStrictEqual({
			initiallySandboxed,
			visibleLabel: trigger.querySelector('.sessions-chat-dropdown-label')?.textContent,
			permissionIcon: trigger.querySelector('.codicon-key')?.className,
			sandboxIcon: trigger.querySelector('.sessions-chat-sandbox-icon')?.className,
			triggerAriaLabel: trigger.ariaLabel,
		}, {
			initiallySandboxed: false,
			visibleLabel: 'Manual permissions',
			permissionIcon: 'codicon codicon-key',
			sandboxIcon: 'codicon codicon-shield sessions-chat-sandbox-icon',
			triggerAriaLabel: 'Pick Permission Level, Manual permissions (sandboxed)',
		});
		sandboxDevContainer.set(true, undefined);
		assert.deepStrictEqual({
			labels: Array.from(trigger.querySelectorAll('.sessions-chat-dropdown-label')).map(element => element.textContent),
			presentation: picker.presentation,
			toggleLabel: picker['_getSandboxStandaloneToggle']()?.label,
		}, {
			labels: ['Manual permissions'],
			presentation: { label: 'Manual permissions', level: ChatPermissionLevel.Default, sandboxed: true },
			toggleLabel: 'Sandboxing in Dev Container',
		});
		sandboxDevContainerSupported.set(false, undefined);
		assert.deepStrictEqual({
			labels: Array.from(trigger.querySelectorAll('.sessions-chat-dropdown-label')).map(element => element.textContent),
			shield: trigger.querySelector('.sessions-chat-sandbox-icon'),
			toggleDisabled: picker['_getSandboxStandaloneToggle']()?.disabled,
			requestedOn: picker['_getSandboxStandaloneToggle']()?.checked,
			presentation: picker.presentation,
		}, {
			labels: ['Manual permissions'], shield: null, toggleDisabled: false, requestedOn: true,
			presentation: { label: 'Manual permissions', level: ChatPermissionLevel.Default, sandboxed: false },
		});
		sandboxDevContainer.set(false, undefined);
		sandboxDevContainerSupported.set(undefined, undefined);
		sandboxEnabled.set(false, undefined);
		sandboxApplyFailed.set(true, undefined);
		const stillSandboxedWhileApplying = !!trigger.querySelector('.sessions-chat-sandbox-icon');
		sandboxConfirmedEnabled.set(false, undefined);
		assert.deepStrictEqual({
			stillSandboxedWhileApplying,
			sandboxIcon: trigger.querySelector('.sessions-chat-sandbox-icon'),
			visibleLabel: trigger.querySelector('.sessions-chat-dropdown-label')?.textContent,
			triggerAriaLabel: trigger.ariaLabel,
		}, {
			stillSandboxedWhileApplying: true,
			sandboxIcon: null,
			visibleLabel: 'Manual permissions',
			triggerAriaLabel: 'Pick Permission Level, Manual permissions',
		});
	});
});

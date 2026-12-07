/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../../../base/browser/dom.js';
import { ClickAnimation } from '../../../../../base/browser/ui/animations/animations.js';
import { ActionRunner } from '../../../../../base/common/actions.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { TestAccessibilityService } from '../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { IMenuEntryActionViewItemOptions, MenuEntryActionViewItem } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { SESSIONS_MARK_AS_DONE_CONFETTI_SETTING, SESSIONS_MARK_AS_DONE_HAPTIC_FEEDBACK_SETTING } from '../../../../../platform/chat/common/sessionArchiveActions.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { ARCHIVE_SESSION_COMMAND_ID, ARCHIVE_SESSION_GROUP_COMMAND_ID } from '../../common/sessionCommands.js';
import { createSessionActionViewItemProvider, getSessionArchiveActionViewItemOptions, SessionArchiveActionViewItem } from '../../browser/sessionActionViewItem.js';

suite('SessionActionViewItem', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createMenuItemAction(id: string): MenuItemAction {
		return new MenuItemAction(
			{ id, title: id },
			undefined,
			undefined,
			undefined,
			undefined,
			new class extends mock<IContextKeyService>() {
				override contextMatchesRules(): boolean { return true; }
			}(),
			new class extends mock<ICommandService>() {
				override async executeCommand(): Promise<undefined> { return undefined; }
			}(),
		);
	}

	function createArchiveActionViewItem(
		run: () => Promise<void>,
		options: IMenuEntryActionViewItemOptions = { onClickAnimation: ClickAnimation.Confetti },
		viewItemType: 'base' | 'session' = 'base',
		feedback: { configurationService?: TestConfigurationService; isSessionsWindow?: boolean; reducedMotion?: boolean; onHaptic?: IHostService['playHapticFeedback']; onWarning?: (message: string) => void; actionId?: string } = {},
	): MenuEntryActionViewItem {
		const action = new MenuItemAction(
			{ id: feedback.actionId ?? ARCHIVE_SESSION_COMMAND_ID, title: ARCHIVE_SESSION_COMMAND_ID },
			undefined,
			undefined,
			undefined,
			undefined,
			new class extends mock<IContextKeyService>() {
				override contextMatchesRules(): boolean { return true; }
			}(),
			new class extends mock<ICommandService>() {
				override async executeCommand<R = unknown>(): Promise<R | undefined> {
					await run();
					return undefined;
				}
			}(),
		);
		const keybindingService = new class extends mock<IKeybindingService>() { }();
		const notificationService = new TestNotificationService();
		const contextKeyService = new class extends mock<IContextKeyService>() { }();
		const themeService = new TestThemeService();
		const contextMenuService = new class extends mock<IContextMenuService>() { }();
		const accessibilityService = new class extends TestAccessibilityService {
			override isMotionReduced(): boolean { return feedback.reducedMotion ?? false; }
		}();
		const viewItem = disposables.add(viewItemType === 'session'
			? new SessionArchiveActionViewItem(
				action, options, new TestExperimentTriggerTelemetryService(), keybindingService, notificationService, contextKeyService, themeService, contextMenuService, accessibilityService,
				feedback.configurationService ?? new TestConfigurationService(),
				upcastPartial<IHostService>({ playHapticFeedback: feedback.onHaptic ?? (async () => false) }),
				new class extends NullLogService {
					override warn(message: string): void { feedback.onWarning?.(message); }
				}(),
				upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: feedback.isSessionsWindow ?? true }),
			)
			: new MenuEntryActionViewItem(action, options, keybindingService, notificationService, contextKeyService, themeService, contextMenuService, accessibilityService));
		viewItem.actionRunner = disposables.add(new ActionRunner());
		viewItem.element = dom.$('button');
		return viewItem;
	}

	test('uses confetti for archive actions when enabled', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		const configurationService = new TestConfigurationService();
		await configurationService.setUserConfiguration(SESSIONS_MARK_AS_DONE_CONFETTI_SETTING, true);
		const expected = Object.create(SessionArchiveActionViewItem.prototype) as SessionArchiveActionViewItem;
		instantiationService.stubInstance<SessionArchiveActionViewItem>(SessionArchiveActionViewItem, expected);
		const provider = createSessionActionViewItemProvider(instantiationService, configurationService);

		assert.deepStrictEqual({
			archive: provider(createMenuItemAction(ARCHIVE_SESSION_COMMAND_ID), {}),
			archiveGroup: provider(createMenuItemAction(ARCHIVE_SESSION_GROUP_COMMAND_ID), {}),
			other: provider(createMenuItemAction('sessions.other'), {}),
		}, {
			archive: expected,
			archiveGroup: expected,
			other: undefined,
		});
	});

	test('uses an archive action view item when disabled', () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		const expected = Object.create(SessionArchiveActionViewItem.prototype) as SessionArchiveActionViewItem;
		instantiationService.stubInstance<SessionArchiveActionViewItem>(SessionArchiveActionViewItem, expected);
		const provider = createSessionActionViewItemProvider(instantiationService, new TestConfigurationService());

		assert.deepStrictEqual([
			provider(createMenuItemAction(ARCHIVE_SESSION_COMMAND_ID), {}),
			provider(createMenuItemAction(ARCHIVE_SESSION_GROUP_COMMAND_ID), {}),
		], [expected, expected]);
	});

	for (const reducedMotion of [false, true]) {
		test(`reports the confetti experiment trigger when Mark as Done is clicked without confetti${reducedMotion ? ', except with reduced motion' : ''}`, async () => {
			const telemetryService = new TestExperimentTriggerTelemetryService();
			const viewItem = disposables.add(new SessionArchiveActionViewItem(
				createMenuItemAction(ARCHIVE_SESSION_COMMAND_ID),
				getSessionArchiveActionViewItemOptions({}, new TestConfigurationService({ [SESSIONS_MARK_AS_DONE_CONFETTI_SETTING]: false })),
				telemetryService,
				new class extends mock<IKeybindingService>() { }(),
				new TestNotificationService(),
				new class extends mock<IContextKeyService>() { }(),
				new TestThemeService(),
				new class extends mock<IContextMenuService>() { }(),
				new class extends TestAccessibilityService {
					override isMotionReduced(): boolean { return reducedMotion; }
				}(),
				new TestConfigurationService(),
				upcastPartial<IHostService>({ playHapticFeedback: async () => false }),
				new NullLogService(),
				upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: true }),
			));
			viewItem.actionRunner = disposables.add(new ActionRunner());
			viewItem.element = dom.$('button');

			const beforeClick = [...telemetryService.triggers];
			await viewItem.onClick(new MouseEvent('click'));

			assert.deepStrictEqual({ beforeClick, afterClick: telemetryService.triggers }, {
				beforeClick: [],
				afterClick: reducedMotion ? [] : [`config.${SESSIONS_MARK_AS_DONE_CONFETTI_SETTING}`],
			});
		});
	}

	test('resolves configured archive animation when clicked', async () => {
		const configurationService = new TestConfigurationService();
		const options = getSessionArchiveActionViewItemOptions({ icon: true }, configurationService);
		await configurationService.setUserConfiguration(SESSIONS_MARK_AS_DONE_CONFETTI_SETTING, false);
		const disabled = options.onClickAnimation;
		await configurationService.setUserConfiguration(SESSIONS_MARK_AS_DONE_CONFETTI_SETTING, true);
		const enabled = options.onClickAnimation;

		assert.deepStrictEqual({
			disabled,
			enabled,
		}, {
			disabled: undefined,
			enabled: ClickAnimation.Confetti,
		});
	});

	test('keeps post-action animations limited to successful completion', async () => {
		const success = new DeferredPromise<void>();
		const successfulViewItem = createArchiveActionViewItem(() => success.p);
		const successfulClick = successfulViewItem.onClick(new MouseEvent('click'));
		const animationBeforeSuccess = document.body.querySelector('.animation-overlay');
		await success.complete();
		await successfulClick;
		const animationAfterSuccess = document.body.querySelector('.animation-overlay');
		animationAfterSuccess?.remove();

		const failure = new DeferredPromise<void>();
		const failingViewItem = createArchiveActionViewItem(() => failure.p);
		const failingClick = failingViewItem.onClick(new MouseEvent('click'));
		await failure.error(new Error('Archive failed'));
		await failingClick;

		assert.deepStrictEqual({
			animationBeforeSuccess,
			animationAfterSuccess: !!animationAfterSuccess,
			animationAfterFailure: document.body.querySelector('.animation-overlay'),
		}, {
			animationBeforeSuccess: null,
			animationAfterSuccess: true,
			animationAfterFailure: null,
		});
	});

	test('starts archive animation before action completion', async () => {
		const completion = new DeferredPromise<void>();
		const configurationService = new TestConfigurationService({ [SESSIONS_MARK_AS_DONE_CONFETTI_SETTING]: true });
		const viewItem = createArchiveActionViewItem(() => completion.p, getSessionArchiveActionViewItemOptions({}, configurationService), 'session');
		const click = viewItem.onClick(new MouseEvent('click'));
		const animationBeforeCompletion = document.body.querySelector('.animation-overlay');
		await completion.error(new Error('Archive failed'));
		await click;
		const animationsAfterFailure = document.body.querySelectorAll('.animation-overlay');
		animationBeforeCompletion?.remove();

		assert.deepStrictEqual({
			animationBeforeCompletion: !!animationBeforeCompletion,
			animationCountAfterFailure: animationsAfterFailure.length,
		}, {
			animationBeforeCompletion: true,
			animationCountAfterFailure: 1,
		});
	});

	for (const succeeds of [true, false]) {
		test(`requests haptics with the start of confetti, not backend completion (${succeeds})`, async () => {
			const completion = new DeferredPromise<void>();
			const hapticCompletion = new DeferredPromise<boolean>();
			const events: string[] = [];
			const configurationService = new TestConfigurationService({
				[SESSIONS_MARK_AS_DONE_CONFETTI_SETTING]: true,
				[SESSIONS_MARK_AS_DONE_HAPTIC_FEEDBACK_SETTING]: true,
			});
			const viewItem = createArchiveActionViewItem(() => {
				events.push('archive');
				return completion.p;
			}, getSessionArchiveActionViewItemOptions({}, configurationService), 'session', {
				configurationService,
				onHaptic: () => {
					events.push(document.body.querySelector('.animation-overlay') ? 'haptic with confetti' : 'haptic without confetti');
					return hapticCompletion.p;
				},
			});

			const click = viewItem.onClick(new MouseEvent('click'));
			const beforeCompletion = [...events];
			if (succeeds) {
				await completion.complete();
			} else {
				await completion.error(new Error('Archive failed'));
			}
			await click;
			await hapticCompletion.complete(true);
			document.body.querySelector('.animation-overlay')?.remove();

			assert.deepStrictEqual({ beforeCompletion, afterCompletion: events }, {
				beforeCompletion: ['haptic with confetti', 'archive'],
				afterCompletion: ['haptic with confetti', 'archive'],
			});
		});
	}

	test('requests group haptics only when its post-action confetti actually starts', async () => {
		const results: { before: number; after: number; callbacks: number }[] = [];
		for (const succeeds of [true, false]) {
			const completion = new DeferredPromise<void>();
			let requests = 0;
			let callbacks = 0;
			const configurationService = new TestConfigurationService({ [SESSIONS_MARK_AS_DONE_HAPTIC_FEEDBACK_SETTING]: true });
			const viewItem = createArchiveActionViewItem(() => completion.p, {
				onClickAnimation: ClickAnimation.Confetti,
				onDidTriggerClickAnimation: () => callbacks++,
			}, 'session', {
				configurationService,
				actionId: ARCHIVE_SESSION_GROUP_COMMAND_ID,
				onHaptic: async () => { requests++; return true; },
			});
			const click = viewItem.onClick(new MouseEvent('click'));
			const before = requests;
			if (succeeds) {
				await completion.complete();
			} else {
				await completion.error(new Error('Archive failed'));
			}
			await click;
			results.push({ before, after: requests, callbacks });
			document.body.querySelector('.animation-overlay')?.remove();
		}
		assert.deepStrictEqual(results, [{ before: 0, after: 1, callbacks: 1 }, { before: 0, after: 0, callbacks: 0 }]);
	});

	test('keeps group haptics and confetti in the originating window after focus moves and the view item is disposed', async () => {
		const originFrame = dom.append(document.body, dom.$<HTMLIFrameElement>('iframe'));
		const otherFrame = dom.append(document.body, dom.$<HTMLIFrameElement>('iframe'));
		disposables.add(toDisposable(() => {
			originFrame.remove();
			otherFrame.remove();
		}));
		const originWindow = originFrame.contentWindow!;
		const otherWindow = otherFrame.contentWindow!;
		const otherInput = dom.append(otherWindow.document.body, dom.$('input'));
		const completion = new DeferredPromise<void>();
		const requestedWindows: Window[] = [];
		const callbackWindows: Window[] = [];
		const configurationService = new TestConfigurationService({ [SESSIONS_MARK_AS_DONE_HAPTIC_FEEDBACK_SETTING]: true });
		const viewItem = createArchiveActionViewItem(() => completion.p, {
			onClickAnimation: ClickAnimation.Confetti,
			onDidTriggerClickAnimation: targetWindow => callbackWindows.push(targetWindow),
		}, 'session', {
			configurationService,
			actionId: ARCHIVE_SESSION_GROUP_COMMAND_ID,
			onHaptic: async targetWindow => { requestedWindows.push(targetWindow); return true; },
		});
		const button = viewItem.element!;
		originWindow.document.body.appendChild(button);
		const click = viewItem.onClick(new MouseEvent('click'));
		otherInput.focus();
		viewItem.dispose();
		button.remove();
		await completion.complete();
		await click;

		assert.deepStrictEqual({
			otherWindowFocused: otherWindow.document.activeElement === otherInput,
			hapticWindow: requestedWindows.map(window => window === originWindow),
			callbackWindow: callbackWindows.map(window => window === originWindow),
			confettiInOrigin: !!originWindow.document.querySelector('.animation-overlay'),
			confettiInOther: !!otherWindow.document.querySelector('.animation-overlay'),
		}, {
			otherWindowFocused: true,
			hapticWindow: [true],
			callbackWindow: [true],
			confettiInOrigin: true,
			confettiInOther: false,
		});
		originWindow.document.querySelector('.animation-overlay')?.remove();
	});

	test('does not request haptics when disabled or when confetti does not start', async () => {
		const requests: number[] = [];
		for (const options of [
			{ haptic: false },
			{ confetti: false },
			{ reducedMotion: true },
			{ isSessionsWindow: false },
			{ eligible: false },
		]) {
			let count = 0;
			const configurationService = new TestConfigurationService({
				[SESSIONS_MARK_AS_DONE_CONFETTI_SETTING]: options.confetti ?? true,
				[SESSIONS_MARK_AS_DONE_HAPTIC_FEEDBACK_SETTING]: options.haptic ?? true,
			});
			const viewItem = createArchiveActionViewItem(async () => { }, getSessionArchiveActionViewItemOptions({}, configurationService, () => options.eligible ?? true), 'session', {
				configurationService,
				reducedMotion: options.reducedMotion,
				isSessionsWindow: options.isSessionsWindow,
				onHaptic: async () => { count++; return true; },
			});
			await viewItem.onClick(new MouseEvent('click'));
			requests.push(count);
			document.body.querySelector('.animation-overlay')?.remove();
		}
		assert.deepStrictEqual(requests, [0, 0, 0, 0, 0]);
	});

	test('reads animation and haptic settings at click time and logs haptic failures without failing the action', async () => {
		const configurationService = new TestConfigurationService({
			[SESSIONS_MARK_AS_DONE_CONFETTI_SETTING]: false,
			[SESSIONS_MARK_AS_DONE_HAPTIC_FEEDBACK_SETTING]: true,
		});
		let requests = 0;
		let actions = 0;
		const warnings: string[] = [];
		const viewItem = createArchiveActionViewItem(async () => { actions++; }, getSessionArchiveActionViewItemOptions({}, configurationService), 'session', {
			configurationService,
			onHaptic: async () => { requests++; throw new Error('Haptic failed'); },
			onWarning: message => warnings.push(message),
		});
		await viewItem.onClick(new MouseEvent('click'));
		await configurationService.setUserConfiguration(SESSIONS_MARK_AS_DONE_CONFETTI_SETTING, true);
		await viewItem.onClick(new MouseEvent('click'));
		document.body.querySelector('.animation-overlay')?.remove();
		await configurationService.setUserConfiguration(SESSIONS_MARK_AS_DONE_HAPTIC_FEEDBACK_SETTING, false);
		await viewItem.onClick(new MouseEvent('click'));
		document.body.querySelector('.animation-overlay')?.remove();

		assert.deepStrictEqual({ requests, actions, warnings }, {
			requests: 1,
			actions: 3,
			warnings: ['[Sessions] Mark as Done haptic feedback failed:'],
		});
	});

	for (const confirmed of [false, true]) {
		test(`checks animation eligibility against the original context after disposal (${confirmed})`, async () => {
			const context = { confirmed };
			const configurationService = new TestConfigurationService({ [SESSIONS_MARK_AS_DONE_CONFETTI_SETTING]: true });
			let checkedContext: unknown;
			const viewItem = createArchiveActionViewItem(async () => {
				viewItem.dispose();
				viewItem.setActionContext(undefined);
			}, getSessionArchiveActionViewItemOptions({}, configurationService, value => {
				checkedContext = value;
				return value === context && confirmed;
			}));
			viewItem.setActionContext(context);
			await viewItem.onClick(new MouseEvent('click'));
			const overlay = document.body.querySelector('.animation-overlay');
			overlay?.remove();

			assert.deepStrictEqual({ context: checkedContext, animated: !!overlay }, { context, animated: confirmed });
		});
	}

	test('starts confetti at the button position before archiving disposes the view item', async () => {
		const workbench = dom.append(document.body, dom.$('.monaco-workbench'));
		disposables.add(toDisposable(() => workbench.remove()));
		const row = dom.append(workbench, dom.$('div'));
		const completion = new DeferredPromise<void>();
		const configurationService = new TestConfigurationService({ [SESSIONS_MARK_AS_DONE_CONFETTI_SETTING]: true });
		const viewItem = createArchiveActionViewItem(() => {
			viewItem.dispose();
			row.remove();
			return completion.p;
		}, getSessionArchiveActionViewItemOptions({}, configurationService), 'session');
		const button = viewItem.element!;
		button.style.cssText = 'position: fixed; left: 120px; top: 80px; width: 48px; height: 24px; box-sizing: border-box;';
		row.appendChild(button);

		const click = viewItem.onClick(new MouseEvent('click'));
		const animationBeforeCompletion = document.querySelector('.animation-overlay');
		await completion.complete();
		await click;

		const overlay = document.querySelector<HTMLElement>('.animation-overlay');
		disposables.add(toDisposable(() => overlay?.remove()));
		const particle = overlay?.querySelector<HTMLElement>('.animation-confetti-particle');
		assert.deepStrictEqual({
			animationBeforeCompletion,
			element: viewItem.element,
			buttonConnected: button.isConnected,
			bounds: overlay && [overlay.style.left, overlay.style.top, overlay.style.width, overlay.style.height],
			particleOrigin: particle && [particle.style.left, particle.style.top],
			inheritsWorkbenchTheme: overlay?.parentElement === workbench,
		}, {
			animationBeforeCompletion: overlay,
			element: undefined,
			buttonConnected: false,
			bounds: ['120px', '80px', '48px', '24px'],
			particleOrigin: ['24px', '12px'],
			inheritsWorkbenchTheme: true,
		});
	});

	test('does not animate when archiving fails after disposing the view item', async () => {
		const failure = new DeferredPromise<void>();
		const viewItem = createArchiveActionViewItem(() => {
			viewItem.dispose();
			return failure.p;
		});
		const click = viewItem.onClick(new MouseEvent('click'));
		await failure.error(new Error('Archive failed'));
		await click;

		assert.deepStrictEqual({
			element: viewItem.element,
			animation: document.querySelector('.animation-overlay'),
		}, {
			element: undefined,
			animation: null,
		});
	});
});

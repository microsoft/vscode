/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as DOM from '../../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { setARIAContainer } from '../../../../../../base/browser/ui/aria/aria.js';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../../platform/hover/test/browser/nullHoverService.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { ResolvedKeybinding } from '../../../../../../base/common/keybindings.js';
import { AccessibilityVerbositySettingId } from '../../../../accessibility/browser/accessibilityConfiguration.js';
import { SessionsListNotification } from '../../../browser/views/sessionsListNotification.js';
import { ISessionsListNotice } from '../../../browser/sessionsListUndoService.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../../platform/accessibility/test/common/testAccessibilityService.js';

suite('Sessions - List notification', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function notice(message: string, undo: () => Promise<void> = async () => { }): ISessionsListNotice {
		return { message, help: 'Undo restores the change.', undo };
	}

	function focus(element: HTMLElement): void {
		const previous = DOM.getActiveElement();
		element.focus();
		// Hidden Electron windows update activeElement without emitting native focus events.
		if (!mainWindow.document.hasFocus()) {
			previous?.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: element }));
			element.dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: previous }));
		}
	}

	function setup(stub?: (instantiationService: TestInstantiationService) => void) {
		const container = DOM.append(mainWindow.document.body, DOM.$('div'));
		store.add(toDisposable(() => container.remove()));
		const focusTarget = DOM.append(container, DOM.$('button'));
		const errors: Error[] = [];
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IHoverService, NullHoverService);
		instantiationService.stub(INotificationService, new class extends mock<INotificationService>() {
			override error(error: Error) { errors.push(error); }
		});
		stub?.(instantiationService);
		const notification = store.add(instantiationService.createInstance(SessionsListNotification, container, () => focusTarget.focus()));
		const element = () => container.querySelector<HTMLElement>('.sessions-list-notification');
		const undoButton = () => container.querySelector<HTMLElement>('.monaco-button')!;
		return { container, focusTarget, notification, errors, element, undoButton };
	}

	function setupWithMotion() {
		return setup(instantiationService => instantiationService.stub(IAccessibilityService, new class extends TestAccessibilityService {
			override isMotionReduced(): boolean { return false; }
		}));
	}

	test('slides and fades in and out while closing logically before its inert presentation disappears', async () => {
		const test = setupWithMotion();
		let closed = 0;
		let undone = 0;
		const handle = test.notification.show({ ...notice('1 marked done', async () => { undone++; }), onDidClose: () => closed++ });
		const element = test.element()!;
		const entrance = element.getAnimations()[0];
		entrance.pause();
		entrance.currentTime = 0;
		const enteringStart = element.getBoundingClientRect();
		entrance.currentTime = 75;
		const enteringMiddle = element.getBoundingClientRect();
		const enteringOpacity = Number(mainWindow.getComputedStyle(element).opacity);
		entrance.finish();
		const settled = element.getBoundingClientRect();
		focus(test.undoButton());
		handle.close();
		handle.update('Too late');
		test.undoButton().click();
		const exit = element.getAnimations()[0];
		exit.pause();
		exit.currentTime = 50;
		const leavingMiddle = element.getBoundingClientRect();
		const leavingOpacity = Number(mainWindow.getComputedStyle(element).opacity);
		exit.currentTime = 100;
		const leavingEnd = element.getBoundingClientRect();
		const closing = {
			closed, undone, inert: element.inert, connected: element.isConnected,
			focusRestored: DOM.getActiveElement() === test.focusTarget,
			help: test.notification.getAccessibilityHelp(),
			message: element.querySelector('.sessions-list-notification-label')?.textContent,
		};
		const finished = new DeferredPromise<void>();
		store.add(DOM.addDisposableListener(exit, 'finish', () => finished.complete()));
		exit.finish();
		await finished.p;
		assert.deepStrictEqual({
			entering: enteringOpacity > 0 && enteringOpacity < 1 && enteringStart.top > enteringMiddle.top && enteringMiddle.top > settled.top,
			leaving: leavingOpacity > 0 && leavingOpacity < 1 && settled.top < leavingMiddle.top && leavingMiddle.top < leavingEnd.top,
			stableSizeAndHorizontalPosition: [enteringStart, enteringMiddle, leavingMiddle, leavingEnd].every(rect => rect.left === settled.left && rect.width === settled.width && rect.height === settled.height),
			closing, removed: !element.isConnected,
		}, {
			entering: true, leaving: true, stableSizeAndHorizontalPosition: true,
			closing: { closed: 1, undone: 0, inert: true, connected: true, focusRestored: true, help: undefined, message: '1 marked done' },
			removed: true,
		});
	});

	test('replacement cancels the previous fade without overlapping notices or removing the new notice', async () => {
		const test = setupWithMotion();
		const first = test.notification.show(notice('First'));
		const oldElement = test.element()!;
		first.close();
		const exit = oldElement.getAnimations()[0];
		exit.finish();
		test.notification.show(notice('Second'));
		await timeout(0);
		assert.deepStrictEqual({
			oldRemoved: !oldElement.isConnected,
			oldAnimations: oldElement.getAnimations().length,
			count: test.container.querySelectorAll('.sessions-list-notification').length,
			message: test.element()?.querySelector('.sessions-list-notification-label')?.textContent,
			inert: test.element()?.inert,
		}, { oldRemoved: true, oldAnimations: 0, count: 1, message: 'Second', inert: false });
	});

	test('reduced motion skips both fades and removes the notice immediately', () => {
		const test = setup();
		const handle = test.notification.show(notice('1 marked done'));
		const element = test.element()!;
		const animations = element.getAnimations().length;
		const transform = mainWindow.getComputedStyle(element).transform;
		handle.close();
		assert.deepStrictEqual({ animations, transform, connected: element.isConnected }, { animations: 0, transform: 'none', connected: false });
	});

	test('dismissal during arrival continues from the current opacity and position', () => {
		const test = setupWithMotion();
		const handle = test.notification.show(notice('1 marked done'));
		const element = test.element()!;
		const entrance = element.getAnimations()[0];
		entrance.pause();
		entrance.currentTime = 50;
		const before = { opacity: Number(mainWindow.getComputedStyle(element).opacity), top: element.getBoundingClientRect().top };
		handle.close();
		const exit = element.getAnimations()[0];
		exit.pause();
		exit.currentTime = 0;
		const after = { opacity: Number(mainWindow.getComputedStyle(element).opacity), top: element.getBoundingClientRect().top };
		assert.deepStrictEqual({
			opacityContinuous: before.opacity > 0 && before.opacity < 1 && Math.abs(before.opacity - after.opacity) < 0.001,
			positionContinuous: Math.abs(before.top - after.top) < 0.1,
		}, { opacityContinuous: true, positionContinuous: true });
	});

	test('enabling reduced motion finishes an active fade immediately', () => {
		const changed = store.add(new Emitter<void>());
		let reduced = false;
		const test = setup(instantiationService => instantiationService.stub(IAccessibilityService, new class extends TestAccessibilityService {
			override onDidChangeReducedMotion = changed.event;
			override isMotionReduced(): boolean { return reduced; }
		}));
		test.notification.show(notice('First'));
		const first = test.element()!;
		reduced = true;
		changed.fire();
		const entranceAnimations = first.getAnimations().length;
		const entranceTransform = mainWindow.getComputedStyle(first).transform;
		reduced = false;
		const handle = test.notification.show(notice('Second'));
		const second = test.element()!;
		handle.close();
		reduced = true;
		changed.fire();
		assert.deepStrictEqual({ entranceAnimations, entranceTransform, removed: !second.isConnected, exitAnimations: second.getAnimations().length }, {
			entranceAnimations: 0, entranceTransform: 'none', removed: true, exitAnimations: 0,
		});
	});

	test('disposal cancels an unfinished exit and removes its presentation immediately', () => {
		const test = setupWithMotion();
		const handle = test.notification.show(notice('1 marked done'));
		const element = test.element()!;
		handle.close();
		test.notification.dispose();
		assert.deepStrictEqual({ connected: element.isConnected, animations: element.getAnimations().length }, { connected: false, animations: 0 });
	});

	test('shows a single-line message with secondary Undo, close, and a ten-second countdown', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const test = setup();
		test.notification.show(notice('3 marked done'));
		assert.deepStrictEqual({
			message: test.container.querySelector('.sessions-list-notification-label')?.textContent,
			secondary: test.undoButton().classList.contains('secondary'),
			close: !!test.container.querySelector('.codicon-close'),
			duration: test.container.querySelector<HTMLElement>('.sessions-list-notification-progress')?.style.animationDuration,
		}, { message: '3 marked done', secondary: true, close: true, duration: '10000ms' });
		await timeout(9999);
		assert.ok(test.element());
		await timeout(1);
		assert.strictEqual(test.element(), null);
	}));

	test('pauses the countdown on hover and resumes with the remaining time', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const test = setup();
		test.notification.show(notice('3 marked done'));
		await timeout(4000);
		test.element()!.dispatchEvent(new MouseEvent('mouseenter'));
		await timeout(15000);
		assert.strictEqual(test.container.querySelector<HTMLElement>('.sessions-list-notification-progress')?.style.animationPlayState, 'paused');
		test.element()!.dispatchEvent(new MouseEvent('mouseleave'));
		await timeout(5999);
		assert.ok(test.element());
		await timeout(1);
		assert.strictEqual(test.element(), null);
	}));

	test('pauses the countdown while its view is hidden, so Undo does not run out unseen, and resumes with the remaining time', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const test = setup();
		test.notification.show(notice('1 deleted'));
		await timeout(4000);
		test.notification.setVisible(false);
		await timeout(60_000);
		const whileHidden = { shown: !!test.element(), progress: test.container.querySelector<HTMLElement>('.sessions-list-notification-progress')?.style.animationPlayState };
		test.notification.setVisible(true);
		await timeout(5999);
		const beforeExpiry = !!test.element();
		await timeout(1);
		assert.deepStrictEqual({ whileHidden, beforeExpiry, expired: !test.element() }, { whileHidden: { shown: true, progress: 'paused' }, beforeExpiry: true, expired: true });
	}));

	test('countdown stays clear of the banner corners and shrinks without scaling its rounded ends', () => {
		const test = setup();
		test.container.style.width = '320px';
		test.container.style.position = 'relative';
		test.container.style.setProperty('--vscode-strokeThickness', '1px');
		test.container.style.setProperty('--vscode-cornerRadius-large', '8px');
		test.container.style.setProperty('--vscode-cornerRadius-circle', '9999px');
		test.container.style.setProperty('--vscode-spacing-size100', '10px');
		test.container.style.setProperty('--vscode-spacing-size120', '12px');
		test.notification.show(notice('3 marked done'));
		const clip = test.container.querySelector<HTMLElement>('.sessions-list-notification-progress-clip')!;
		const progress = test.container.querySelector<HTMLElement>('.sessions-list-notification-progress')!;
		const clipStyle = mainWindow.getComputedStyle(clip);
		const animation = progress.getAnimations()[0];
		animation.pause();
		const widths = [0, 5000, 10000].map(time => {
			animation.currentTime = time;
			return Math.round(progress.getBoundingClientRect().width / clip.clientWidth * 100);
		});
		assert.deepStrictEqual({
			inset: [clipStyle.left, clipStyle.right, clipStyle.bottom],
			height: clipStyle.height,
			radius: clipStyle.borderBottomLeftRadius,
			overflow: clipStyle.overflow,
			pointerEvents: clipStyle.pointerEvents,
			ariaHidden: clip.getAttribute('aria-hidden'),
			progressRadius: mainWindow.getComputedStyle(progress).borderRadius,
			widths,
		}, {
			inset: ['10px', '10px', '1px'],
			height: '2px',
			radius: '9999px',
			overflow: 'hidden',
			pointerEvents: 'none',
			ariaHidden: 'true',
			progressRadius: '9999px',
			widths: [100, 50, 0],
		});
	});

	test('keyboard focus pauses expiry and Escape dismisses and returns focus to the list', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const test = setup();
		test.notification.show(notice('3 marked done'));
		focus(test.undoButton());
		await timeout(15000);
		assert.ok(test.element());
		test.undoButton().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
		assert.deepStrictEqual({ dismissed: !test.element(), focusRestored: DOM.getActiveElement() === test.focusTarget }, { dismissed: true, focusRestored: true });
	}));

	test('close dismisses without undoing', async () => {
		const test = setup();
		let undoCalls = 0;
		test.notification.show(notice('3 marked done', async () => { undoCalls++; }));
		test.container.querySelector<HTMLElement>('.action-label')!.click();
		assert.deepStrictEqual({ dismissed: !test.element(), undoCalls }, { dismissed: true, undoCalls: 0 });
	});

	test('Undo runs once and dismisses on success', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const test = setup();
		const undo = new DeferredPromise<void>();
		let undoCalls = 0;
		test.notification.show(notice('3 marked done', () => { undoCalls++; return undo.p; }));
		test.undoButton().click();
		test.undoButton().click();
		await timeout(15000);
		assert.ok(test.element());
		await undo.complete();
		await timeout(0);
		assert.deepStrictEqual({ dismissed: !test.element(), undoCalls }, { dismissed: true, undoCalls: 1 });
	}));

	test('an undo failure is reported and allows retry', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const test = setup();
		const error = new Error('restore failed');
		let calls = 0;
		test.notification.show(notice('3 marked done', async () => {
			if (++calls === 1) {
				throw error;
			}
		}));
		test.undoButton().click();
		await timeout(0);
		assert.deepStrictEqual({ errors: test.errors, disabled: test.undoButton().getAttribute('aria-disabled') }, { errors: [error], disabled: 'false' });
		test.undoButton().click();
		await timeout(0);
		assert.strictEqual(test.element(), null);
	}));

	test('a new notice replaces the old countdown and is not dismissed by an old undo', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const test = setup();
		const undo = new DeferredPromise<void>();
		test.notification.show(notice('3 marked done', () => undo.p));
		test.undoButton().click();
		await timeout(5000);
		test.notification.show(notice('2 marked done'));
		await undo.complete();
		await timeout(9999);
		assert.strictEqual(test.container.querySelector('.sessions-list-notification-label')?.textContent, '2 marked done');
		await timeout(1);
		assert.strictEqual(test.element(), null);
	}));

	test('only a notice with Undo shows the countdown, since it counts down the time left to Undo', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const test = setup();
		const countdown = () => !!test.container.querySelector('.sessions-list-notification-progress-clip');
		const result = { undo: false, result: false };
		test.notification.show({ message: 'Moved', help: 'Help.', undo: async () => { } });
		result.undo = countdown();
		test.notification.show({ message: 'Moved back', help: 'Help.' });
		result.result = countdown();
		assert.deepStrictEqual(result, { undo: true, result: false });
	}));

	test('a notice without Undo still disappears after ten seconds and its help does not mention the countdown bar', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const test = setup();
		test.notification.show({ message: 'Moved back', help: 'Help.' });
		const help = store.add(test.notification.getAccessibilityHelp()!);
		const mentionsBar = help.provideContent().includes('bar');
		// onClose would focus Dismiss, which pauses the countdown while the document has focus (browser tests)
		help.dispose();
		await timeout(10000);
		assert.deepStrictEqual({ mentionsBar, shown: !!test.element() }, { mentionsBar: false, shown: false });
	}));

	test('hiding the countdown bar preserves Undo and the ten-second expiry', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const test = setup();
		let undone = 0;
		const dismissed = { ...notice('1 dismissed from inbox', async () => { undone++; }), showCountdown: false };
		test.notification.show(dismissed);
		const help = store.add(test.notification.getAccessibilityHelp()!);
		const initial = {
			bar: !!test.container.querySelector('.sessions-list-notification-progress-clip'),
			helpMentionsBar: help.provideContent().includes('bar'),
			helpMentionsUndo: help.provideContent().includes('Undo'),
		};
		help.dispose();
		test.undoButton().click();
		await timeout(0);
		const afterUndo = { undone, shown: !!test.element() };
		test.notification.show(dismissed);
		await timeout(9999);
		const beforeExpiry = !!test.element();
		await timeout(1);
		assert.deepStrictEqual({ initial, afterUndo, beforeExpiry, expired: !test.element() }, {
			initial: { bar: false, helpMentionsBar: false, helpMentionsUndo: true },
			afterUndo: { undone: 1, shown: false },
			beforeExpiry: true,
			expired: true,
		});
	}));

	test('a long message wraps to at most two lines instead of being cut off, and its full text stays in the label', () => {
		const test = setup();
		test.container.style.width = '240px';
		test.container.style.position = 'relative';
		const message = 'Promoted \'A very long session title that does not fit in one line\' to a new session';
		test.notification.show(notice(message));
		const label = test.container.querySelector<HTMLElement>('.sessions-list-notification-label')!;
		const style = mainWindow.getComputedStyle(label);
		assert.deepStrictEqual({
			text: label.textContent,
			whiteSpace: style.whiteSpace,
			textOverflow: style.textOverflow,
			lineClamp: style.getPropertyValue('-webkit-line-clamp'),
		}, { text: message, whiteSpace: 'normal', textOverflow: 'ellipsis', lineClamp: '2' });
	});

	test('accessibility help describes the change and what Undo restores', () => {
		const test = setup();
		test.notification.show(notice('Filters reset'));
		const help = store.add(test.notification.getAccessibilityHelp()!);
		assert.deepStrictEqual(help.provideContent().split('\n').slice(0, 2), ['Filters reset', 'Undo restores the change.']);
	});

	for (const action of ['Undo', 'Dismiss']) {
		test(`accessibility help pauses expiry and returns focus to ${action}`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const test = setup();
			test.notification.show(notice('3 marked done'));
			const initiatingElement = action === 'Undo' ? test.undoButton() : test.container.querySelector<HTMLElement>('.action-label')!;
			focus(initiatingElement);
			const help = store.add(test.notification.getAccessibilityHelp()!);
			focus(test.focusTarget);
			await timeout(15000);
			assert.ok(test.element());
			help.onClose();
			assert.strictEqual(DOM.getActiveElement(), initiatingElement);
		}));
	}

	test('disposing accessibility help without closing resumes the remaining countdown without moving focus', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const test = setup();
		test.notification.show(notice('3 marked done'));
		await timeout(4000);
		focus(test.undoButton());
		const help = store.add(test.notification.getAccessibilityHelp()!);
		focus(test.focusTarget);
		await timeout(15000);
		help.dispose();
		await timeout(5999);
		const visibleBeforeExpiry = !!test.element();
		await timeout(1);
		assert.deepStrictEqual({
			visibleBeforeExpiry,
			dismissed: !test.element(),
			focusUnchanged: DOM.getActiveElement() === test.focusTarget,
		}, { visibleBeforeExpiry: true, dismissed: true, focusUnchanged: true });
	}));

	test('disposing help for a replaced notice does not change the new countdown', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const test = setup();
		test.notification.show(notice('3 marked done'));
		const help = store.add(test.notification.getAccessibilityHelp()!);
		test.notification.show(notice('2 marked done'));
		await timeout(4000);
		help.dispose();
		await timeout(5999);
		assert.ok(test.element());
		await timeout(1);
		assert.strictEqual(test.element(), null);
	}));

	/** What the notice shows: its message, its buttons, and when it expires. */
	function describeNotice(test: ReturnType<typeof setup>) {
		const element = test.element();
		return element && {
			message: element.querySelector('.sessions-list-notification-label')?.textContent,
			undo: !!element.querySelector('.monaco-button'),
			dismiss: !!element.querySelector('.codicon-close'),
			duration: element.querySelector<HTMLElement>('.sessions-list-notification-progress')?.style.animationDuration,
		};
	}

	/** Records what screen readers hear while `run` runs, politely (status) or assertively (alert). */
	async function announcements(run: () => Promise<void>): Promise<string[]> {
		const container = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		setARIAContainer(container);
		const heard: string[] = [];
		const observer = new MutationObserver(records => records.forEach(record => record.addedNodes.length && heard.push(`${(record.target as HTMLElement).classList.contains('monaco-alert') ? 'alert' : 'status'}: ${record.target.textContent}`)));
		container.querySelectorAll('.monaco-status, .monaco-alert').forEach(region => observer.observe(region, { childList: true }));
		try {
			await run();
			await timeout(0);
		} finally {
			observer.disconnect();
			// Later announcements must not go to the removed container.
			setARIAContainer(mainWindow.document.body);
			container.remove();
		}
		return heard;
	}

	test('a result without Undo only reports, is announced politely, and expires after ten seconds', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const test = setup();
		let result: ReturnType<typeof describeNotice> = null;
		const heard = await announcements(async () => {
			test.notification.show({ message: 'Moved \'Fix tests\' into \'Release\'', help: 'Moved.' });
			result = describeNotice(test);
		});
		await timeout(9999);
		const visibleBeforeExpiry = !!test.element();
		await timeout(1);
		assert.deepStrictEqual({ result, heard, visibleBeforeExpiry, expired: !test.element() }, {
			result: { message: 'Moved \'Fix tests\' into \'Release\'', undo: false, dismiss: true, duration: undefined },
			heard: ['status: Moved \'Fix tests\' into \'Release\''],
			visibleBeforeExpiry: true,
			expired: true,
		});
	}));

	test('Undo can replace the notice with its own result', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const test = setup();
		test.notification.show(notice('Moved \'Fix tests\' into \'Release\'', async () => {
			await timeout(1000);
			test.notification.show({ message: 'Moved \'Fix tests\' back', help: '' });
		}));
		test.undoButton().click();
		await timeout(1000);
		assert.deepStrictEqual({ result: describeNotice(test), errors: test.errors }, {
			// Not dismissed by the Undo that showed it.
			result: { message: 'Moved \'Fix tests\' back', undo: false, dismiss: true, duration: undefined },
			errors: [],
		});
		test.notification.dispose();
	}));

	test('the hint to open accessibility help is on the control that gets focus: Undo, or Dismiss without it', () => {
		const test = setup(instantiationService => {
			instantiationService.stub(IConfigurationService, new TestConfigurationService({ [AccessibilityVerbositySettingId.SessionsListNotification]: true }));
			instantiationService.stub(IKeybindingService, new class extends mock<IKeybindingService>() {
				override lookupKeybinding() { return upcastPartial<ResolvedKeybinding>({ getAriaLabel: () => 'Alt+F1' }); }
			});
		});
		const hinted = () => {
			const dismiss = test.container.querySelector<HTMLElement>('.action-label')!;
			dismiss.focus();
			const undo = test.element()!.querySelector<HTMLElement>('.monaco-button');
			return { undo: undo?.getAttribute('aria-description') ?? null, dismiss: DOM.getActiveElement() === dismiss ? dismiss.getAttribute('aria-description') : 'not focused' };
		};
		test.notification.show({ message: 'Moved \'Fix tests\'', help: '' });
		const result = hinted();
		test.notification.show(notice('3 marked done'));
		const withUndo = hinted();
		assert.deepStrictEqual({ result, withUndo }, {
			result: { undo: null, dismiss: 'Press Alt+F1 for accessibility help.' },
			withUndo: { undo: 'Press Alt+F1 for accessibility help.', dismiss: null },
		});
		test.notification.dispose();
	});

	test('accessibility help of a result without Undo mentions only Dismiss, and returns focus to it', () => {
		const test = setup();
		const dismiss = () => test.container.querySelector<HTMLElement>('.action-label')!;
		test.notification.show({ message: 'Moved \'Fix tests\'', help: 'A chat was moved.' });
		const resultHelp = store.add(test.notification.getAccessibilityHelp()!);
		const resultContent = resultHelp.provideContent().split('\n');
		resultHelp.onClose();
		assert.deepStrictEqual({ resultContent: resultContent.slice(0, 3), resultFocus: DOM.getActiveElement() === dismiss() }, {
			resultContent: ['Moved \'Fix tests\'', 'A chat was moved.', 'Use Tab and Shift+Tab to reach Dismiss. Press Enter or Space to activate it, or Escape to dismiss the notice.'],
			resultFocus: true,
		});
	});

	test('disposal removes the notice and cancels expiry', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const test = setup();
		test.notification.show(notice('3 marked done'));
		test.notification.dispose();
		await timeout(10000);
		assert.strictEqual(test.element(), null);
	}));

	test('updating a notice shows the new message and restarts its countdown, and closing it reports once', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const test = setup();
		let closed = 0;
		const handle = test.notification.show({ ...notice('1 marked done'), onDidClose: () => closed++ });
		await timeout(6000);
		const firstBar = test.container.querySelector('.sessions-list-notification-progress');
		handle.update('3 marked done');
		const updated = {
			label: test.container.querySelector('.sessions-list-notification-label')?.textContent,
			undoLabel: test.undoButton().getAttribute('aria-label'),
			barRestarted: test.container.querySelector('.sessions-list-notification-progress') !== firstBar,
		};
		await timeout(9999);
		const shownBeforeExpiry = !!test.element();
		await timeout(1);
		handle.close();
		assert.deepStrictEqual({ updated, shownBeforeExpiry, expired: !test.element(), closed }, {
			updated: { label: '3 marked done', undoLabel: 'Undo: 3 marked done', barRestarted: true },
			shownBeforeExpiry: true,
			expired: true,
			closed: 1,
		});
	}));
});

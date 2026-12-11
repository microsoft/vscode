/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { IAnchor } from '../../../../../base/browser/ui/contextview/contextview.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { AnchorPosition } from '../../../../../base/common/layout.js';
import { IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ActionListItemKind, IActionListDelegate, IActionListItem, IActionListOptions } from '../../../../../platform/actionWidget/browser/actionList.js';
import { IActionWidgetService } from '../../../../../platform/actionWidget/browser/actionWidget.js';
import { IContextViewDelegate, IContextViewService, IOpenContextView } from '../../../../../platform/contextview/browser/contextView.js';
import { IPickOptions, IQuickInputHideEvent, IQuickInputService, IQuickPickItem, IQuickWidget, QuickInputHideReason, QuickPickInput } from '../../../../../platform/quickinput/common/quickInput.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { ScheduledChatTimePickerService } from '../../browser/scheduledChatTimePicker.js';

suite('Scheduled chat time picker', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	// Local midday mid-month, so rounding the suggestion up to the next quarter hour never crosses a day or month.
	const fixedNow = new Date(2030, 4, 15, 12, 0).getTime();
	const timedTest = (name: string, fn: () => Promise<void>) => test(name, () => runWithFakedTimers({ startTime: fixedNow }, fn));

	function create(preset?: string, offerSendNow = false, dateTime?: { initialValue?: Date; token?: CancellationToken }, phoneAnchor?: HTMLElement) {
		const onDidHide = store.add(new Emitter<IQuickInputHideEvent>());
		const shown = new DeferredPromise<void>();
		const container = document.body.appendChild($('div'));
		store.add(toDisposable(() => container.remove()));
		let choices: readonly IQuickPickItem[] = [];
		let menu: readonly QuickPickInput<IQuickPickItem>[] = [];
		let activeItem: IQuickPickItem | undefined;
		let hideInput: boolean | undefined;
		let focusedAtHide: Element | null | undefined;
		const picker = upcastPartial<IQuickWidget>({
			onDidHide: onDidHide.event,
			show: () => {
				container.appendChild(picker.widget as HTMLElement);
				shown.complete();
			},
			hide: () => {
				focusedAtHide = document.activeElement;
				onDidHide.fire({ reason: QuickInputHideReason.Gesture });
			},
			dispose: () => { container.replaceChildren(); },
		});
		const quickInput = new class extends mock<IQuickInputService>() {
			override pick<T extends IQuickPickItem>(items: QuickPickInput<T>[] | Promise<QuickPickInput<T>[]>, options: IPickOptions<T> & { canPickMany: true }): Promise<T[] | undefined>;
			override pick<T extends IQuickPickItem>(items: QuickPickInput<T>[] | Promise<QuickPickInput<T>[]>, options: IPickOptions<T> & { canPickMany: false }): Promise<T | undefined>;
			override pick<T extends IQuickPickItem>(items: QuickPickInput<T>[] | Promise<QuickPickInput<T>[]>, options?: Omit<IPickOptions<T>, 'canPickMany'>): Promise<T | undefined>;
			override async pick<T extends IQuickPickItem>(items: QuickPickInput<T>[] | Promise<QuickPickInput<T>[]>, options?: IPickOptions<T>): Promise<T | T[] | undefined> {
				menu = await items;
				activeItem = await options?.activeItem;
				hideInput = options?.hideInput;
				const picks = (await items).filter((item): item is T => item.type !== 'separator');
				choices = picks;
				const item = preset ? picks.find(item => item.label === preset) : picks.at(-1);
				return options?.canPickMany ? item && [item] : item;
			}
			override createQuickWidget() { return picker; }
		};
		const service = new ScheduledChatTimePickerService(quickInput, new class extends mock<IActionWidgetService>() { }, new class extends mock<IContextViewService>() { },
			upcastPartial<IWorkbenchLayoutService>({ mainContainer: $(phoneAnchor ? 'div.phone-layout' : 'div') }));
		const choice = dateTime ? service.pickDateTime({
			title: 'End Date', confirmLabel: 'Select', hint: 'Device time zone',
			summary: date => `Ends ${date.toLocaleString()}`, initialValue: dateTime.initialValue,
		}, phoneAnchor, dateTime.token) : service.pickTime(phoneAnchor, offerSendNow);
		const result = choice.then(value => value === 'sendNow' ? undefined : value);
		const ready = async () => {
			await shown.p;
			const query = (selector: string) => container.querySelector<HTMLElement>(selector)!;
			return {
				time: container.querySelector('select')!,
				exact: container.querySelector<HTMLInputElement>('input[type="time"]')!,
				previousMonth: container.querySelectorAll<HTMLElement>('.scheduled-chat-calendar-header .monaco-button')[0],
				nextMonth: container.querySelectorAll<HTMLElement>('.scheduled-chat-calendar-header .monaco-button')[1],
				schedule: query('.scheduled-chat-time-actions .monaco-button'),
				cancel: container.querySelectorAll<HTMLElement>('.scheduled-chat-time-actions .monaco-button')[1],
				summary: query('[role="status"]'),
				day: (day: number) => [...container.querySelectorAll<HTMLElement>('[role="gridcell"]')].find(cell => cell.textContent === String(day))!,
				focusedDay: () => container.querySelector<HTMLElement>('[role="gridcell"][tabindex="0"]')!,
				press: (key: string) => container.querySelector<HTMLElement>('[role="gridcell"][tabindex="0"]')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })),
				selectTime: (index: number) => {
					const time = container.querySelector('select')!;
					time.selectedIndex = index;
					time.dispatchEvent(new InputEvent('change'));
				},
			};
		};
		return { result, choice, ready, picker, get choices() { return choices; }, get menu() { return menu; }, get activeItem() { return activeItem; }, get hideInput() { return hideInput; }, get focusedAtHide() { return focusedAtHide; } };
	}

	/** The pickers as a control opens them: the choices in an action list and the calendar in a context view, both beside the control. */
	function createAnchored() {
		const anchor = document.body.appendChild($('button'));
		anchor.style.cssText = 'position: fixed; left: 40px; top: 300px; width: 120px; height: 24px; margin: 0; padding: 0; border: 0';
		const view = document.body.appendChild($('.context-view'));
		store.add(toDisposable(() => { anchor.remove(); view.remove(); }));
		anchor.focus();
		// Where a popup is told to open, as it reads it when it is laid out.
		const position = (popupAnchor: unknown) => {
			const { x, y, width, height } = popupAnchor as IAnchor;
			return { x, y, width, height };
		};
		let list: { readonly items: readonly IActionListItem<unknown>[]; readonly delegate: IActionListDelegate<unknown>; readonly anchor: unknown; readonly options: IActionListOptions | undefined } | undefined;
		let calendar: { readonly delegate: IContextViewDelegate; readonly rendered: IDisposable } | undefined;
		const onDidLayout = store.add(new Emitter<void>());
		const actionWidget = new class extends mock<IActionWidgetService>() {
			override show<T>(_user: string, _supportsPreview: boolean, items: readonly IActionListItem<T>[], delegate: IActionListDelegate<T>, anchor: unknown, _container?: HTMLElement, _actions?: unknown, _accessibility?: unknown, options?: IActionListOptions): void {
				list = { items, delegate: delegate as IActionListDelegate<unknown>, anchor, options };
			}
			override hide(didCancel?: boolean): void {
				list?.delegate.onHide(didCancel);
			}
		};
		const contextView = new class extends mock<IContextViewService>() {
			override showContextView(delegate: IContextViewDelegate): IOpenContextView {
				calendar = { delegate, rendered: delegate.render(view) };
				delegate.focus?.();
				return { close: () => this.hideContextView() };
			}
			override hideContextView(): void {
				const shown = calendar;
				calendar = undefined;
				shown?.delegate.onHide?.();
				shown?.rendered.dispose();
			}
			override getContextViewElement(): HTMLElement { return view; }
			override layout(): void { onDidLayout.fire(); }
		};
		const picker = new ScheduledChatTimePickerService(new class extends mock<IQuickInputService>() { }, actionWidget, contextView, upcastPartial<IWorkbenchLayoutService>({ mainContainer: $('div') }));
		const query = (selector: string) => view.querySelector<HTMLElement>(selector)!;
		return {
			anchor, picker, contextView,
			get list() { return list!; },
			get listPosition() { return position(list!.anchor); },
			get calendar() { return calendar!.delegate; },
			get calendarPosition() { return position(calendar!.delegate.getAnchor()); },
			get popup() { return query('[role="dialog"]'); },
			/** Resolves the next time the calendar is asked to take its place beside its control again. */
			nextLayout: () => Event.toPromise(onDidLayout.event),
			choose: (label: string) => list!.delegate.onSelect(list!.items.find(item => item.label === label)!.item),
			scheduleNextMonth: () => {
				view.querySelectorAll<HTMLElement>('.scheduled-chat-calendar-header .monaco-button')[1].click();
				[...view.querySelectorAll<HTMLElement>('[role="gridcell"]')].find(cell => cell.textContent === '15')!.click();
				const time = view.querySelector('select')!;
				time.selectedIndex = 38;
				time.dispatchEvent(new InputEvent('change'));
				query('.scheduled-chat-time-actions .monaco-button').click();
			},
		};
	}

	function today(offsetDays = 0, hours = 0, minutes = 0): Date {
		const now = new Date();
		return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays, hours, minutes);
	}

	timedTest('presets need no search, omit timestamps, and schedule tomorrow at local 9 AM', async () => {
		const fixture = create('Tomorrow Morning');
		const date = await fixture.result;
		assert.deepStrictEqual({
			labels: fixture.choices.map(item => item.label),
			hideInput: fixture.hideInput,
			hasDescriptions: fixture.choices.some(item => !!item.description),
			date: date?.getTime(),
		}, {
			labels: ['In 5 Minutes', 'In 1 Hour', 'Tomorrow Morning', 'Choose Date and Time...'],
			hideInput: true,
			hasDescriptions: false,
			date: today(1, 9).getTime(),
		});
	});

	timedTest('Send Now is separated from future times and is not initially focused', async () => {
		const fixture = create('Send Now', true);
		const result = await fixture.choice;
		assert.deepStrictEqual({
			result,
			firstItems: fixture.menu.slice(0, 3).map(item => item.type === 'separator' ? 'separator' : item.label),
			activeItem: fixture.activeItem?.label,
		}, {
			result: 'sendNow',
			firstItems: ['Send Now', 'separator', 'In 5 Minutes'],
			activeItem: 'In 5 Minutes',
		});
	});

	timedTest('selecting a future time or dismissing the picker does not send now', async () => {
		const future = create('In 1 Hour', true);
		const cancelled = create('dismiss', true);
		assert.deepStrictEqual({ future: (await future.result)?.getTime(), cancelled: await cancelled.choice }, { future: fixedNow + 3_600_000, cancelled: undefined });
	});

	timedTest('calendar clicks and quarter-hour dropdown schedule a local time without text input', async () => {
		const fixture = create();
		const { nextMonth, day, selectTime, schedule, summary, time } = await fixture.ready();
		nextMonth.click();
		day(15).click();
		selectTime(38);
		const expected = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 15, 9, 30);
		const summaryText = summary.textContent;
		const selected = day(15).getAttribute('aria-selected');
		schedule.click();
		assert.deepStrictEqual({
			date: (await fixture.result)?.getTime(),
			options: time.options.length,
			selected,
			summary: summaryText,
		}, {
			date: expected.getTime(),
			options: 97,
			selected: 'true',
			summary: `Send ${expected.toLocaleString(undefined, { timeZoneName: 'short' })}`,
		});
	});

	timedTest('calendar keyboard navigation moves by day and week, stops at today, and selects with Enter', async () => {
		const fixture = create();
		const { press, focusedDay, previousMonth, selectTime, schedule } = await fixture.ready();
		for (let i = 0; i < 40; i++) {
			press('ArrowLeft');
		}
		const clampedToToday = focusedDay().getAttribute('aria-label');
		press('ArrowDown');
		press('ArrowRight');
		press('Enter');
		const focusFollowed = document.activeElement === focusedDay();
		selectTime(38);
		schedule.click();
		assert.deepStrictEqual({
			clampedToToday,
			focusFollowed,
			previousMonthEnabled: previousMonth.getAttribute('aria-disabled') !== 'true',
			date: (await fixture.result)?.getTime(),
		}, {
			clampedToToday: today().toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }),
			focusFollowed: true,
			previousMonthEnabled: today(8).getMonth() !== today().getMonth(),
			date: today(8, 9, 30).getTime(),
		});
	});

	timedTest('exact time supports minutes outside the quarter-hour options', async () => {
		const fixture = create();
		const { nextMonth, day, selectTime, exact, schedule } = await fixture.ready();
		nextMonth.click();
		day(15).click();
		selectTime(96);
		const focused = document.activeElement === exact;
		exact.value = '09:37';
		exact.dispatchEvent(new InputEvent('input'));
		schedule.click();
		assert.deepStrictEqual({ focused, date: (await fixture.result)?.getTime() }, {
			focused: true, date: new Date(new Date().getFullYear(), new Date().getMonth() + 1, 15, 9, 37).getTime(),
		});
	});

	timedTest('past and incomplete times cannot be scheduled and expose a visible reason', async () => {
		const fixture = create();
		const { press, selectTime, exact, schedule, summary, cancel } = await fixture.ready();
		press('ArrowLeft');
		press('Enter');
		const state = () => ({ enabled: schedule.getAttribute('aria-disabled') !== 'true', reason: summary.textContent });
		selectTime(0);
		const past = state();
		selectTime(96);
		exact.value = '';
		exact.dispatchEvent(new InputEvent('input'));
		const incomplete = state();
		cancel.click();
		const invalid = { enabled: false, reason: 'Choose a valid future date and time.' };
		assert.deepStrictEqual({ past, incomplete, date: await fixture.result }, { past: invalid, incomplete: invalid, date: undefined });
	});

	timedTest('Escape on a picker button cancels while focus is still inside the picker', async () => {
		const fixture = create();
		const { nextMonth } = await fixture.ready();
		nextMonth.focus();
		const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
		nextMonth.dispatchEvent(event);
		assert.deepStrictEqual({ date: await fixture.result, focusedAtHide: fixture.focusedAtHide === nextMonth, handled: event.defaultPrevented }, {
			date: undefined, focusedAtHide: true, handled: true,
		});
	});

	timedTest('dismissing the custom picker returns no date', async () => {
		const fixture = create();
		await fixture.ready();
		fixture.picker.hide();
		assert.strictEqual(await fixture.result, undefined);
	});

	timedTest('direct calendar reopens the saved date and exact time without losing timestamp precision', async () => {
		const initialValue = new Date(2031, 0, 21, 17, 24, 37, 123);
		const fixture = create(undefined, false, { initialValue });
		const { day, time, exact, schedule } = await fixture.ready();
		const before = {
			title: fixture.picker.title, label: schedule.textContent, selected: day(21).getAttribute('aria-selected'),
			time: time.selectedIndex, exact: exact.value, presets: fixture.choices.length,
		};
		schedule.click();
		assert.deepStrictEqual({ before, result: (await fixture.result)?.toISOString() }, {
			before: { title: 'End Date', label: 'Select', selected: 'true', time: 96, exact: '17:24', presets: 0 },
			result: initialValue.toISOString(),
		});
	});

	timedTest('direct calendar changes use local wall time and cancellation leaves no selected value', async () => {
		const initialValue = new Date(2031, 0, 21, 17, 24);
		const fixture = create(undefined, false, { initialValue });
		const { nextMonth, day, selectTime, schedule } = await fixture.ready();
		nextMonth.click();
		day(15).click();
		selectTime(38);
		schedule.click();
		const cancelled = create(undefined, false, { initialValue });
		const { cancel } = await cancelled.ready();
		cancel.click();
		assert.deepStrictEqual({ selected: (await fixture.result)?.toISOString(), cancelled: await cancelled.result }, {
			selected: new Date(2031, 1, 15, 9, 30).toISOString(), cancelled: undefined,
		});
	});

	timedTest('disposing the owner cancels the shared calendar and removes its widget', async () => {
		const cancellation = store.add(new CancellationTokenSource());
		const fixture = create(undefined, false, { token: cancellation.token });
		const { schedule } = await fixture.ready();
		cancellation.cancel();
		assert.deepStrictEqual({ result: await fixture.result, removed: !schedule.isConnected }, { result: undefined, removed: true });
	});

	timedTest('beside its control, the choices open as a list above it that starts on the first future time', async () => {
		const fixture = createAnchored();
		const result = fixture.picker.pickTime(fixture.anchor, true);
		const { items, options } = fixture.list;
		const position = fixture.listPosition;
		fixture.choose('In 1 Hour');
		assert.deepStrictEqual({
			position,
			items: items.map(item => item.kind === ActionListItemKind.Separator ? 'separator' : item.label),
			side: options?.preferredAnchorPosition,
			startsOn: options?.initialFocusItemId,
			date: await result,
		}, {
			position: { x: 40, y: 300, width: 120, height: 24 },
			items: ['Send Now', 'separator', 'In 5 Minutes', 'In 1 Hour', 'Tomorrow Morning', 'Choose Date and Time...'],
			side: AnchorPosition.ABOVE,
			startsOn: 'sendLater.fiveMinutes',
			date: new Date(fixedNow + 3_600_000),
		});
	});

	timedTest('beside its control, the calendar opens above it and returns focus to it once a time is chosen', async () => {
		const fixture = createAnchored();
		const result = fixture.picker.pickTime(fixture.anchor);
		fixture.choose('Choose Date and Time...');
		await timeout(0);
		const popup = fixture.popup;
		const opened = {
			position: fixture.calendarPosition,
			side: fixture.calendar.anchorPosition,
			title: popup.querySelector(`#${popup.getAttribute('aria-labelledby')}`)?.textContent,
			focused: popup.contains(document.activeElement),
		};
		fixture.scheduleNextMonth();
		assert.deepStrictEqual({ opened, date: await result, removed: !popup.isConnected, focusReturned: document.activeElement === fixture.anchor }, {
			opened: { position: { x: 40, y: 300, width: 120, height: 24 }, side: AnchorPosition.ABOVE, title: 'Send Later - Date and Time', focused: true },
			date: new Date(new Date().getFullYear(), new Date().getMonth() + 1, 15, 9, 30),
			removed: true,
			focusReturned: true,
		});
	});

	timedTest('on a phone, a control that asks gets the choices and the calendar from Quick Input, which docks them there', async () => {
		const anchor = document.body.appendChild($('button'));
		store.add(toDisposable(() => anchor.remove()));
		const fixture = create(undefined, false, undefined, anchor);
		const { nextMonth, day, selectTime, schedule } = await fixture.ready();
		nextMonth.click();
		day(15).click();
		selectTime(38);
		schedule.click();
		assert.deepStrictEqual({ choices: fixture.choices.length, date: (await fixture.result)?.getTime() }, {
			choices: 4, date: new Date(new Date().getFullYear(), new Date().getMonth() + 1, 15, 9, 30).getTime(),
		});
	});

	timedTest('on a phone, a control that asks for a date and time alone gets the calendar from Quick Input too', async () => {
		const anchor = document.body.appendChild($('button'));
		store.add(toDisposable(() => anchor.remove()));
		const fixture = create(undefined, false, {}, anchor);
		const { nextMonth, day, selectTime, schedule } = await fixture.ready();
		nextMonth.click();
		day(15).click();
		selectTime(38);
		schedule.click();
		assert.deepStrictEqual((await fixture.result)?.getTime(), new Date(new Date().getFullYear(), new Date().getMonth() + 1, 15, 9, 30).getTime());
	});

	test('the anchored calendar takes its place again when its control changes size under it', async () => {
		const fixture = createAnchored();
		const result = fixture.picker.pickDateTime({ title: 'End Date', confirmLabel: 'Select', hint: 'Device time zone', summary: date => `Ends ${date.toLocaleString()}` }, fixture.anchor);
		// The sizes the popup and its control open with are reported once, together. Resizing waits for that report to end.
		await fixture.nextLayout();
		await timeout(0);
		const resized = fixture.nextLayout();
		fixture.anchor.style.width = '200px';
		await resized;
		const position = fixture.calendarPosition;
		fixture.contextView.hideContextView();
		assert.deepStrictEqual({ position, date: await result }, { position: { x: 40, y: 300, width: 200, height: 24 }, date: undefined });
	});

	timedTest('the choices and the calendar stay where their control was once a rerender has replaced the control', async () => {
		const fixture = createAnchored();
		const result = fixture.picker.pickTime(fixture.anchor);
		fixture.anchor.remove();
		const choices = fixture.listPosition;
		fixture.choose('Choose Date and Time...');
		await timeout(0);
		const calendar = fixture.calendarPosition;
		fixture.contextView.hideContextView();
		const where = { x: 40, y: 300, width: 120, height: 24 };
		assert.deepStrictEqual({ choices, calendar, date: await result }, { choices: where, calendar: where, date: undefined });
	});

	timedTest('Escape closes the anchored calendar from its own surface, where a click on it leaves focus', async () => {
		const fixture = createAnchored();
		const result = fixture.picker.pickDateTime({ title: 'End Date', confirmLabel: 'Select', hint: 'Device time zone', summary: date => `Ends ${date.toLocaleString()}` }, fixture.anchor);
		const popup = fixture.popup;
		popup.focus();
		const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
		popup.dispatchEvent(event);
		assert.deepStrictEqual({ date: await result, removed: !popup.isConnected, handled: event.defaultPrevented, focusReturned: document.activeElement === fixture.anchor }, {
			date: undefined, removed: true, handled: true, focusReturned: true,
		});
	});

	timedTest('moving focus out of the anchored calendar dismisses it and leaves focus where it went', async () => {
		const fixture = createAnchored();
		const elsewhere = document.body.appendChild($('input'));
		store.add(toDisposable(() => elsewhere.remove()));
		const result = fixture.picker.pickDateTime({ title: 'End Date', confirmLabel: 'Select', hint: 'Device time zone', summary: date => `Ends ${date.toLocaleString()}` }, fixture.anchor);
		const popup = fixture.popup;
		// A test window without system focus reports no focus changes of its own.
		popup.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
		elsewhere.focus();
		popup.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
		assert.deepStrictEqual({ date: await result, removed: !popup.isConnected, focusKept: document.activeElement === elsewhere }, {
			date: undefined, removed: true, focusKept: true,
		});
	});

	timedTest('disposing the owner closes the anchored calendar', async () => {
		const fixture = createAnchored();
		const cancellation = store.add(new CancellationTokenSource());
		const result = fixture.picker.pickDateTime({ title: 'End Date', confirmLabel: 'Select', hint: 'Device time zone', summary: date => `Ends ${date.toLocaleString()}` }, fixture.anchor, cancellation.token);
		const popup = fixture.popup;
		cancellation.cancel();
		assert.deepStrictEqual({ date: await result, removed: !popup.isConnected }, { date: undefined, removed: true });
	});
});

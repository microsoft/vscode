/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/scheduledChatTimePicker.css';
import { $, addDisposableListener, append, DisposableResizeObserver, EventHelper, EventType, getActiveElement, getDomNodePagePosition, getWindow, IDomNodePagePosition, isAncestor, isHTMLElement, reset, trackFocus } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { IAnchor } from '../../../../base/browser/ui/contextview/contextview.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { SelectBoxNative } from '../../../../base/browser/ui/selectBox/selectBoxNative.js';
import { Emitter } from '../../../../base/common/event.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { AnchorPosition } from '../../../../base/common/layout.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { ActionListItemKind, IActionListItem } from '../../../../platform/actionWidget/browser/actionList.js';
import { IActionWidgetService } from '../../../../platform/actionWidget/browser/actionWidget.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { defaultButtonStyles, defaultInputBoxStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { isPhoneLayout } from '../../../browser/parts/sessions/mobileLayout.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import { parseScheduledChatTime } from '../common/scheduledChatRequest.js';

function startOfDay(date: Date): Date {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date: Date, days: number): Date {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function addMonths(date: Date, months: number): Date {
	const lastDay = new Date(date.getFullYear(), date.getMonth() + months + 1, 0).getDate();
	return new Date(date.getFullYear(), date.getMonth() + months, Math.min(date.getDate(), lastDay));
}

function localDate(date: Date): string {
	return `${date.getFullYear().toString().padStart(4, '0')}-${(date.getMonth() + 1).toString().padStart(2, '0')}-${date.getDate().toString().padStart(2, '0')}`;
}

/** A month grid for choosing a day with the mouse or keyboard, following the WAI-ARIA date picker grid pattern. */
class ScheduledChatCalendar extends Disposable {
	private readonly onDidSelectEmitter = this._register(new Emitter<void>());
	readonly onDidSelect = this.onDidSelectEmitter.event;

	private readonly monthLabel: HTMLElement;
	private readonly body: HTMLElement;
	private readonly previousButton: Button;
	private readonly dates = new Map<HTMLElement, Date>();
	private month: Date;
	private focused: Date;

	constructor(container: HTMLElement, private selected: Date, private readonly minimum: Date) {
		super();
		const calendar = append(container, $('.scheduled-chat-calendar'));
		const header = append(calendar, $('.scheduled-chat-calendar-header'));
		const previousLabel = localize('sendLater.previousMonth', "Previous Month");
		this.previousButton = this._register(new Button(header, { ...defaultButtonStyles, secondary: true, supportIcons: true, ariaLabel: previousLabel, title: previousLabel }));
		this.previousButton.label = '$(chevron-left)';
		const labelId = `scheduled-chat-calendar-${generateUuid()}`;
		this.monthLabel = append(header, $('.scheduled-chat-calendar-month', { id: labelId, 'aria-live': 'polite' }));
		const nextLabel = localize('sendLater.nextMonth', "Next Month");
		const nextButton = this._register(new Button(header, { ...defaultButtonStyles, secondary: true, supportIcons: true, ariaLabel: nextLabel, title: nextLabel }));
		nextButton.label = '$(chevron-right)';

		const grid = append(calendar, $('.scheduled-chat-calendar-grid', { role: 'grid', 'aria-labelledby': labelId }));
		const weekdays = append(grid, $('.scheduled-chat-calendar-row', { role: 'row' }));
		for (let day = 0; day < 7; day++) {
			// January 1, 2023 was a Sunday.
			const weekday = new Date(2023, 0, 1 + day);
			append(weekdays, $('.scheduled-chat-calendar-weekday', {
				role: 'columnheader',
				'aria-label': weekday.toLocaleDateString(undefined, { weekday: 'long' }),
			}, weekday.toLocaleDateString(undefined, { weekday: 'narrow' })));
		}
		this.body = append(grid, $('.scheduled-chat-calendar-body', { role: 'rowgroup' }));

		this.month = new Date(selected.getFullYear(), selected.getMonth(), 1);
		this.focused = selected;
		this._register(this.previousButton.onDidClick(() => this.showMonth(-1)));
		this._register(nextButton.onDidClick(() => this.showMonth(1)));
		this._register(addDisposableListener(this.body, EventType.CLICK, event => {
			const cell = (event.target as HTMLElement).closest<HTMLElement>('[role="gridcell"]');
			const date = cell && this.dates.get(cell);
			if (date) {
				this.select(date);
			}
		}));
		this._register(addDisposableListener(this.body, EventType.KEY_DOWN, event => this.onKeyDown(event)));
		this.render();
	}

	get value(): Date {
		return this.selected;
	}

	focus(): void {
		this.cellFor(this.focused)?.focus();
	}

	private onKeyDown(event: KeyboardEvent): void {
		const moves: Record<string, (date: Date) => Date> = {
			ArrowLeft: date => addDays(date, -1),
			ArrowRight: date => addDays(date, 1),
			ArrowUp: date => addDays(date, -7),
			ArrowDown: date => addDays(date, 7),
			Home: date => addDays(date, -date.getDay()),
			End: date => addDays(date, 6 - date.getDay()),
			PageUp: date => addMonths(date, -1),
			PageDown: date => addMonths(date, 1),
		};
		if (event.key === 'Enter' || event.key === ' ') {
			this.select(this.focused);
		} else if (Object.hasOwn(moves, event.key)) {
			this.moveFocus(moves[event.key](this.focused));
		} else {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
	}

	private showMonth(offset: number): void {
		const focused = addMonths(this.focused, offset);
		this.focused = focused < this.minimum ? this.minimum : focused;
		this.month = new Date(this.focused.getFullYear(), this.focused.getMonth(), 1);
		this.render();
	}

	private moveFocus(date: Date): void {
		this.focused = date < this.minimum ? this.minimum : date;
		if (this.focused.getFullYear() !== this.month.getFullYear() || this.focused.getMonth() !== this.month.getMonth()) {
			this.month = new Date(this.focused.getFullYear(), this.focused.getMonth(), 1);
			this.render();
		} else {
			this.updateStates();
		}
		this.focus();
	}

	private select(date: Date): void {
		if (date < this.minimum) {
			return;
		}
		this.selected = date;
		this.focused = date;
		this.updateStates();
		this.onDidSelectEmitter.fire();
	}

	private cellFor(date: Date): HTMLElement | undefined {
		for (const [cell, candidate] of this.dates) {
			if (candidate.getTime() === date.getTime()) {
				return cell;
			}
		}
		return undefined;
	}

	private render(): void {
		this.monthLabel.textContent = this.month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
		this.previousButton.enabled = this.month > this.minimum;
		this.dates.clear();
		reset(this.body);
		const firstWeekday = this.month.getDay();
		const days = new Date(this.month.getFullYear(), this.month.getMonth() + 1, 0).getDate();
		for (let week = 0; week * 7 < firstWeekday + days; week++) {
			const row = append(this.body, $('.scheduled-chat-calendar-row', { role: 'row' }));
			for (let column = 0; column < 7; column++) {
				const day = week * 7 + column - firstWeekday + 1;
				const cell = append(row, $('.scheduled-chat-calendar-day', { role: 'gridcell' }));
				if (day < 1 || day > days) {
					continue;
				}
				const date = new Date(this.month.getFullYear(), this.month.getMonth(), day);
				cell.textContent = String(day);
				cell.setAttribute('aria-label', date.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }));
				this.dates.set(cell, date);
			}
		}
		this.updateStates();
	}

	private updateStates(): void {
		const today = startOfDay(new Date()).getTime();
		for (const [cell, date] of this.dates) {
			const time = date.getTime();
			cell.tabIndex = time === this.focused.getTime() ? 0 : -1;
			cell.setAttribute('aria-selected', String(time === this.selected.getTime()));
			cell.setAttribute('aria-disabled', String(date < this.minimum));
			cell.classList.toggle('today', time === today);
		}
	}
}

interface ISendLaterChoice {
	readonly id: string;
	readonly label: string;
	/** When to send. Absent from the choices that send now or open the calendar. */
	readonly date?: Date;
}

function getSendLaterTimes(now: Date): ISendLaterChoice[] {
	const tomorrow = new Date(now);
	tomorrow.setDate(tomorrow.getDate() + 1);
	tomorrow.setHours(9, 0, 0, 0);
	return [
		{ id: 'sendLater.fiveMinutes', label: localize('sendLater.fiveMinutes', "In 5 Minutes"), date: new Date(now.getTime() + 5 * 60_000) },
		{ id: 'sendLater.oneHour', label: localize('sendLater.oneHour', "In 1 Hour"), date: new Date(now.getTime() + 60 * 60_000) },
		{ id: 'sendLater.tomorrowMorning', label: localize('sendLater.tomorrowMorning', "Tomorrow Morning"), date: tomorrow },
	];
}

/** What was chosen when asked when to send: a time, or to send right away. */
export type ScheduledChatTimeChoice = Date | 'sendNow';

export const IScheduledChatTimePickerService = createDecorator<IScheduledChatTimePickerService>('scheduledChatTimePickerService');

export interface IScheduledChatTimePickerService {
	readonly _serviceBrand: undefined;

	/**
	 * Asks when to send a request. Given the control that asked, the choices open beside it, except on a phone;
	 * otherwise they open where Quick Input does.
	 */
	pickTime(anchor?: HTMLElement, offerSendNow?: boolean): Promise<ScheduledChatTimeChoice | undefined>;

	/**
	 * Asks for a date and time with the shared calendar, without the Send Later choices. Given the control that asked,
	 * the calendar opens beside it, except on a phone; otherwise it opens where Quick Input does.
	 */
	pickDateTime(options: IDateTimePickerOptions, anchor?: HTMLElement, token?: CancellationToken): Promise<Date | undefined>;
}

export class ScheduledChatTimePickerService implements IScheduledChatTimePickerService {
	declare readonly _serviceBrand: undefined;

	constructor(
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@IActionWidgetService private readonly actionWidgetService: IActionWidgetService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
	) { }

	async pickTime(anchorElement?: HTMLElement, offerSendNow = false): Promise<ScheduledChatTimeChoice | undefined> {
		const times = getSendLaterTimes(new Date());
		const sendNow: ISendLaterChoice | undefined = offerSendNow ? { id: 'sendLater.sendNow', label: localize('sendLater.sendNow', "Send Now") } : undefined;
		const customTime: ISendLaterChoice = { id: 'sendLater.customTime', label: localize('sendLater.customTime', "Choose Date and Time...") };
		const title = offerSendNow ? localize('sendLater.whenToSend', "When to Send") : localize('sendLater.title', "Send Later");
		// A rerender may replace the control while the choices are open, or before the calendar opens after them.
		const anchor = this.popupAnchor(anchorElement);
		const choices = [...times, customTime];
		const picked = anchor
			? await this.pickChoiceAtAnchor(anchor, title, sendNow, choices)
			: await this.pickChoiceAtWindowTop(title, sendNow, choices);
		if (picked && picked === sendNow) {
			return 'sendNow';
		}
		if (picked !== customTime) {
			return picked?.date;
		}

		const options: IDateTimePickerOptions = {
			title: localize('sendLater.customTitle', "Send Later - Date and Time"),
			confirmLabel: localize('sendLater.schedule', "Schedule"),
			hint: localize('sendLater.calendarHint', "Pick a day in the calendar and a time from the dropdown. Times use this device's time zone. The local agent host sends when available."),
			summary: date => localize('sendLater.summary', "Send {0}", date.toLocaleString(undefined, { timeZoneName: 'short' })),
		};
		return this.showDateTimePicker(options, anchor, CancellationToken.None);
	}

	pickDateTime(options: IDateTimePickerOptions, anchorElement?: HTMLElement, token = CancellationToken.None): Promise<Date | undefined> {
		return this.showDateTimePicker(options, this.popupAnchor(anchorElement), token);
	}

	/** A phone shows its pickers as sheets at the bottom of the screen, which Quick Input does there, not beside a control. */
	private popupAnchor(element: HTMLElement | undefined): PopupAnchor | undefined {
		return element && !isPhoneLayout(this.layoutService) ? new PopupAnchor(element) : undefined;
	}

	private showDateTimePicker(options: IDateTimePickerOptions, anchor: PopupAnchor | undefined, token: CancellationToken): Promise<Date | undefined> {
		return anchor ? showDateTimePopup(this.contextViewService, anchor, options, token) : pickDateTime(this.quickInputService, options, token);
	}

	private pickChoiceAtWindowTop(title: string, sendNow: ISendLaterChoice | undefined, choices: readonly ISendLaterChoice[]): Promise<ISendLaterChoice | undefined> {
		return this.quickInputService.pick<ISendLaterChoice>([
			...(sendNow ? [sendNow, { type: 'separator' as const }] : []),
			...choices,
		], { title, hideInput: true, activeItem: sendNow ? choices[0] : undefined });
	}

	private pickChoiceAtAnchor(anchor: PopupAnchor, title: string, sendNow: ISendLaterChoice | undefined, choices: readonly ISendLaterChoice[]): Promise<ISendLaterChoice | undefined> {
		const previouslyFocused = getActiveElement();
		const toItem = (choice: ISendLaterChoice): IActionListItem<ISendLaterChoice> => ({ kind: ActionListItemKind.Action, item: choice, label: choice.label, hideIcon: true });
		return new Promise<ISendLaterChoice | undefined>(resolve => {
			this.actionWidgetService.show<ISendLaterChoice>(
				'sendLaterTimePicker',
				false,
				[...(sendNow ? [toItem(sendNow), { kind: ActionListItemKind.Separator, label: '' }] : []), ...choices.map(toItem)],
				{
					onSelect: choice => {
						// Resolve first: hiding runs onHide synchronously, which would report a cancellation.
						resolve(choice);
						this.actionWidgetService.hide();
					},
					onHide: () => {
						restoreFocus(this.contextViewService, anchor.element, previouslyFocused);
						resolve(undefined);
					},
				},
				anchor,
				undefined,
				[],
				{ getAriaLabel: item => item.label ?? '', getWidgetAriaLabel: () => title },
				// Sending now is offered first but is not what the list starts on.
				{ preferredAnchorPosition: AnchorPosition.ABOVE, initialFocusItemId: sendNow ? choices[0].id : undefined, hideDefaultKeybindingTooltip: true },
			);
		});
	}
}

/**
 * Where a popup opens: at the control that asked for it, or where that control last was once a rerender has replaced it.
 * A popup reads it anew each time it is laid out.
 */
class PopupAnchor implements IAnchor {
	private lastPosition: IDomNodePagePosition;

	constructor(readonly element: HTMLElement) {
		this.lastPosition = getDomNodePagePosition(element);
	}

	get x(): number { return this.position.left; }
	get y(): number { return this.position.top; }
	get width(): number { return this.position.width; }
	get height(): number { return this.position.height; }

	private get position(): IDomNodePagePosition {
		if (this.element.isConnected) {
			this.lastPosition = getDomNodePagePosition(this.element);
		}
		return this.lastPosition;
	}
}

/**
 * Returns focus from a closing popup to the control that opened it, or to where focus was before when that control
 * cannot take it. Focus the user has already moved out of the popup stays where it is.
 */
function restoreFocus(contextViewService: IContextViewService, anchor: HTMLElement, previouslyFocused: Element | null): void {
	const active = getActiveElement();
	if (active && active !== active.ownerDocument.body && !isAncestor(active, contextViewService.getContextViewElement())) {
		return;
	}
	// Focusing a control that a rerender has removed, or that cannot take focus, does nothing.
	anchor.focus();
	if (getActiveElement() !== anchor && isHTMLElement(previouslyFocused)) {
		previouslyFocused.focus();
	}
}

export interface IDateTimePickerOptions {
	readonly title: string;
	readonly confirmLabel: string;
	readonly hint: string;
	readonly summary: (date: Date) => string;
	readonly initialValue?: Date;
}

/** The calendar, time dropdown and confirmation buttons that every date and time picker shows. */
class DateTimePickerForm extends Disposable {
	readonly element = $('.scheduled-chat-time-picker');

	private readonly onDidAcceptEmitter = this._register(new Emitter<Date>());
	readonly onDidAccept = this.onDidAcceptEmitter.event;
	private readonly onDidCancelEmitter = this._register(new Emitter<void>());
	readonly onDidCancel = this.onDidCancelEmitter.event;

	private readonly calendar: ScheduledChatCalendar;

	constructor(options: IDateTimePickerOptions) {
		super();
		const form = this.element;
		// Buttons blur themselves on Escape, which would close the picker without restoring focus to the invoking control.
		this._register(addDisposableListener(form, EventType.KEY_DOWN, event => {
			if (event.key === 'Escape') {
				EventHelper.stop(event, true);
				this.onDidCancelEmitter.fire();
			}
		}, true));

		const fields = append(form, $('.scheduled-chat-time-fields'));
		const initial = options.initialValue ?? new Date((Math.floor(Date.now() / 900_000) + 1) * 900_000);
		const calendar = this.calendar = this._register(new ScheduledChatCalendar(fields, startOfDay(initial), startOfDay(new Date())));

		const timeColumn = append(fields, $('.scheduled-chat-time-column'));
		const timeLabel = append(timeColumn, $('.scheduled-chat-time-field'));
		append(timeLabel, $('span', undefined, localize('sendLater.time', "Time")));
		const times = Array.from({ length: 96 }, (_, index) => {
			const hours = Math.floor(index / 4);
			const minutes = index % 4 * 15;
			return {
				text: new Date(2000, 0, 1, hours, minutes).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }),
				value: `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}`,
			};
		});
		let timeIndex = initial.getMinutes() % 15 === 0 ? initial.getHours() * 4 + initial.getMinutes() / 15 : times.length;
		const timeSelect = this._register(new SelectBoxNative([
			...times,
			{ text: localize('sendLater.exactTime', "Exact Time...") },
		], timeIndex, defaultSelectBoxStyles, { ariaLabel: localize('sendLater.time', "Time") }));
		timeSelect.render(append(timeLabel, $('.scheduled-chat-time-select')));

		const exactLabel = append(timeColumn, $('label.scheduled-chat-time-field'));
		append(exactLabel, $('span', undefined, localize('sendLater.exactTimeLabel', "Exact time")));
		const exactInput = this._register(new InputBox(exactLabel, undefined, {
			type: 'time', ariaLabel: localize('sendLater.exactTimeLabel', "Exact time"), inputBoxStyles: defaultInputBoxStyles,
		}));
		exactInput.value = `${initial.getHours().toString().padStart(2, '0')}:${initial.getMinutes().toString().padStart(2, '0')}`;
		exactLabel.hidden = timeIndex < times.length;

		const summary = append(form, $('.scheduled-chat-time-summary', { role: 'status' }));
		append(form, $('.scheduled-chat-time-hint', undefined, options.hint));
		const actions = append(form, $('.scheduled-chat-time-actions'));
		const scheduleButton = this._register(new Button(actions, defaultButtonStyles));
		scheduleButton.label = options.confirmLabel;
		const cancelButton = this._register(new Button(actions, { ...defaultButtonStyles, secondary: true }));
		cancelButton.label = localize('sendLater.cancel', "Cancel");
		const selectedDate = () => {
			const date = parseScheduledChatTime(`${localDate(calendar.value)} ${timeIndex < times.length ? times[timeIndex].value : exactInput.value}`);
			return date && date.getTime() === new Date(initial.getFullYear(), initial.getMonth(), initial.getDate(), initial.getHours(), initial.getMinutes()).getTime()
				? initial
				: date;
		};
		const update = () => {
			const date = selectedDate();
			const valid = !!date && date.getTime() > Date.now();
			scheduleButton.enabled = valid;
			summary.textContent = valid
				? options.summary(date)
				: localize('sendLater.invalidTime', "Choose a valid future date and time.");
		};
		this._register(calendar.onDidSelect(update));
		this._register(exactInput.onDidChange(update));
		this._register(timeSelect.onDidSelect(({ index }) => {
			timeIndex = index;
			exactLabel.hidden = index < times.length;
			if (!exactLabel.hidden) {
				exactInput.focus();
			}
			update();
		}));
		update();

		this._register(cancelButton.onDidClick(() => this.onDidCancelEmitter.fire()));
		this._register(scheduleButton.onDidClick(() => {
			update();
			const date = selectedDate();
			if (scheduleButton.enabled && date) {
				this.onDidAcceptEmitter.fire(date);
			}
		}));
	}

	focus(): void {
		this.calendar.focus();
	}
}

/** Opens the shared calendar and time picker where Quick Input does, without the Send Later presets. */
export async function pickDateTime(quickInputService: IQuickInputService, options: IDateTimePickerOptions, token = CancellationToken.None): Promise<Date | undefined> {
	if (token.isCancellationRequested) {
		return undefined;
	}
	const disposables = new DisposableStore();
	try {
		const picker = disposables.add(quickInputService.createQuickWidget());
		picker.title = options.title;
		const form = disposables.add(new DateTimePickerForm(options));
		picker.widget = form.element;
		return await new Promise<Date | undefined>(resolve => {
			disposables.add(picker.onDidHide(() => resolve(undefined)));
			disposables.add(token.onCancellationRequested(() => picker.hide()));
			disposables.add(form.onDidCancel(() => picker.hide()));
			disposables.add(form.onDidAccept(date => {
				resolve(date);
				picker.hide();
			}));
			picker.show();
			form.focus();
		});
	} finally {
		disposables.dispose();
	}
}

/** Opens the shared calendar and time picker beside the control that asked for it. */
async function showDateTimePopup(contextViewService: IContextViewService, anchor: PopupAnchor, options: IDateTimePickerOptions, token: CancellationToken): Promise<Date | undefined> {
	if (token.isCancellationRequested) {
		return undefined;
	}
	const previouslyFocused = getActiveElement();
	const disposables = new DisposableStore();
	try {
		const form = disposables.add(new DateTimePickerForm(options));
		return await new Promise<Date | undefined>(resolve => {
			const view = contextViewService.showContextView({
				getAnchor: () => anchor,
				anchorPosition: AnchorPosition.ABOVE,
				render: container => {
					const store = new DisposableStore();
					const titleId = `scheduled-chat-time-title-${generateUuid()}`;
					// Focusable, so that clicking the popup's own surface keeps focus inside it: leaving the popup dismisses it.
					const popup = append(container, $('.action-widget.scheduled-chat-time-popup', { role: 'dialog', 'aria-labelledby': titleId, tabindex: '-1' }));
					store.add(toDisposable(() => popup.remove()));
					append(popup, $('.scheduled-chat-time-title', { id: titleId }, options.title));
					popup.appendChild(form.element);
					// The form cancels on Escape, but a click on the popup's own surface moves focus out of the form.
					store.add(addDisposableListener(popup, EventType.KEY_DOWN, event => {
						if (event.key === 'Escape') {
							EventHelper.stop(event, true);
							view.close();
						}
					}));
					// The popup grows with the weeks of the month shown and the exact time field, and its control may change size
					// under it. Either way it stays beside the control.
					const resizeObserver = store.add(new DisposableResizeObserver('ScheduledChatTimePicker.popup', () => contextViewService.layout(), getWindow(container)));
					store.add(resizeObserver.observe(popup));
					store.add(resizeObserver.observe(anchor.element));
					const focusTracker = store.add(trackFocus(popup));
					store.add(focusTracker.onDidBlur(() => view.close()));
					return store;
				},
				focus: () => form.focus(),
				onHide: () => {
					restoreFocus(contextViewService, anchor.element, previouslyFocused);
					resolve(undefined);
				},
			});
			disposables.add(token.onCancellationRequested(() => view.close()));
			disposables.add(form.onDidCancel(() => view.close()));
			disposables.add(form.onDidAccept(date => {
				resolve(date);
				view.close();
			}));
		});
	} finally {
		disposables.dispose();
	}
}

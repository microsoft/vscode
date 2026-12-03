/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { safeIntl } from '../../../../base/common/date.js';
import { language } from '../../../../base/common/platform.js';
import { localize } from '../../../../nls.js';
import { describeAutomationCron, nextAutomationCronOccurrence } from '../../../../platform/agentHost/common/automationCron.js';
import { getAutomationAfterDate, isAutomationAfterDateExpired } from '../../../../platform/agentHost/common/automationDisableConditions.js';
import { IAutomationDescriptor, IAutomationRun, IAutomationSchedule } from '../../../../workbench/contrib/chat/common/automations/automation.js';
import { AutomationCatalogueState, IAutomationProviderDescriptor } from '../../../../workbench/contrib/chat/common/automations/automationService.js';
import { automationTriggerSummary, hasAutomationEventTrigger } from '../../../../workbench/contrib/chat/common/automations/automationTriggers.js';
import { automationScheduleToLocal, DAYS_OF_WEEK } from '../../../../workbench/contrib/chat/common/automations/schedule.js';

/**
 * What the saved definition and the clock say about an automation: switched on, switched off, past its end
 * date, or a one-time automation whose single run the host has already admitted. A host that VS Code cannot
 * reach does not change it, and a passed end date counts even before the host publishes that it turned the
 * automation off.
 */
export type AutomationActivity = 'active' | 'inactive' | 'ended' | 'completed';

/** A one-time automation keeps its enabled flag after its run is admitted, but never runs again. */
export function isConsumedOneTimeAutomation(automation: IAutomationDescriptor): boolean {
	return automation.schedule.interval === 'once' && automation.oneTimeRunId !== undefined;
}

export function getAutomationActivity(automation: IAutomationDescriptor, now = Date.now()): AutomationActivity {
	if (isConsumedOneTimeAutomation(automation)) {
		return 'completed';
	}
	if (isAutomationAfterDateExpired(automation.disableConditions, now)) {
		return 'ended';
	}
	return automation.enabled ? 'active' : 'inactive';
}

const shortDateTime = safeIntl.DateTimeFormat(language, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const shortDateTimeWithYear = safeIntl.DateTimeFormat(language, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const fullDateTime = safeIntl.DateTimeFormat(language, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
const shortDate = safeIntl.DateTimeFormat(language, { year: 'numeric', month: 'short', day: 'numeric' });
const clock = safeIntl.DateTimeFormat(language, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
const collator = safeIntl.Collator(language, { numeric: true, sensitivity: 'base' });

/** "Dec 3, 1:15 AM", with the year only when it is not this year. */
export function formatAutomationShortDateTime(time: number, now = Date.now()): string {
	return (new Date(time).getFullYear() === new Date(now).getFullYear() ? shortDateTime : shortDateTimeWithYear).value.format(time);
}

/** "Wednesday, December 3, 2026 at 1:15 AM PST", for hovers. */
export function formatAutomationFullDateTime(time: number): string {
	return fullDateTime.value.format(time);
}

function formatClock(hour: number, minute: number): string {
	return clock.value.format(Date.UTC(2000, 0, 1, Math.max(0, Math.min(23, hour | 0)), Math.max(0, Math.min(59, minute | 0))));
}

function parseTime(value: string | undefined): number | undefined {
	const time = value ? Date.parse(value) : Number.NaN;
	return Number.isFinite(time) ? time : undefined;
}

/** The next occurrence of a schedule whose time zone is explicit, for providers that do not report one. */
function computeNextRun(schedule: IAutomationSchedule, now: number): number | undefined {
	if (schedule.interval === 'cron' && schedule.cronExpression && schedule.cronTimeZone) {
		try {
			return nextAutomationCronOccurrence(schedule.cronExpression, schedule.cronTimeZone, new Date(now)).getTime();
		} catch {
			// An expression the host grammar rejects has no next occurrence to show.
			return undefined;
		}
	}
	// Local wall-clock schedules follow the time zone of the computer that runs them, which may not be this one.
	if (schedule.timeZone !== 'UTC' || (schedule.interval !== 'daily' && schedule.interval !== 'weekdays' && schedule.interval !== 'weekly')) {
		return undefined;
	}
	const today = new Date(now);
	for (let offset = 0; offset <= 7; offset++) {
		const candidate = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + offset, schedule.scheduleHour, schedule.scheduleMinute);
		const weekday = new Date(candidate).getUTCDay();
		const matches = schedule.interval === 'daily'
			|| schedule.interval === 'weekdays' && weekday >= 1 && weekday <= 5
			|| schedule.interval === 'weekly' && weekday === ((schedule.scheduleDay % 7) + 7) % 7;
		if (candidate > now && matches) {
			return candidate;
		}
	}
	return undefined;
}

/**
 * When an automation will next run on its own: the host's reported time, the one-time instant, or, for
 * schedules with an explicit time zone, the computed occurrence. Undefined when it is off, has ended,
 * already ran once, runs only manually, or would run after its end date.
 */
export function getAutomationNextRun(automation: IAutomationDescriptor, now = Date.now()): number | undefined {
	if (getAutomationActivity(automation, now) !== 'active') {
		return undefined;
	}
	const schedule = automation.schedule;
	const next = schedule.interval === 'once' ? parseTime(schedule.runAt)
		: parseTime(automation.nextRunAt) ?? computeNextRun(schedule, now);
	const endDate = parseTime(getAutomationAfterDate(automation.disableConditions));
	return next !== undefined && (endDate === undefined || next <= endDate) ? next : undefined;
}

export interface IAutomationScheduleSummary {
	/** The cadence in words, for the Schedule column. */
	readonly label: string;
	/** The cadence, next run, raw expression and time zone, one fact per line, for hovers. */
	readonly details: string;
	/** When it next runs on its own, in epoch milliseconds. */
	readonly nextRun: number | undefined;
}

function describeCadence(automation: IAutomationDescriptor, oneTimeRun: IAutomationRun | undefined, now: number): { readonly label: string; readonly sentence: string } {
	const schedule = automation.schedule;
	const events = automationTriggerSummary(automation.cloudTrigger?.triggers ?? {}, true);
	if (events !== undefined) {
		return { label: events, sentence: localize('automations.modal.schedule.eventsSentence', "Runs on these GitHub events: {0}.", automationTriggerSummary(automation.cloudTrigger?.triggers ?? {}) ?? events) };
	}
	const local = automationScheduleToLocal(schedule);
	const time = formatClock(local.scheduleHour, local.scheduleMinute);
	switch (schedule.interval) {
		case 'manual':
			return { label: localize('automations.modal.schedule.manual', "Manual"), sentence: localize('automations.modal.schedule.manualSentence', "Runs only when you select Run now.") };
		case 'once': {
			const runAt = parseTime(oneTimeRun?.startedAt) ?? parseTime(schedule.runAt);
			if (isConsumedOneTimeAutomation(automation)) {
				return runAt === undefined
					? { label: localize('automations.modal.schedule.ranOnce', "Ran once"), sentence: localize('automations.modal.schedule.ranOnceSentence', "Already ran. One-time automations run only once.") }
					: { label: localize('automations.modal.schedule.ranOnceAt', "Ran once on {0}", formatAutomationShortDateTime(runAt, now)), sentence: localize('automations.modal.schedule.ranOnceAtSentence', "Already ran on {0}. One-time automations run only once.", formatAutomationFullDateTime(runAt)) };
			}
			return runAt === undefined
				? { label: localize('automations.modal.schedule.once', "Once"), sentence: localize('automations.modal.schedule.onceSentence', "Runs once.") }
				: { label: localize('automations.modal.schedule.onceAt', "Once on {0}", formatAutomationShortDateTime(runAt, now)), sentence: localize('automations.modal.schedule.onceAtSentence', "Runs once on {0}.", formatAutomationFullDateTime(runAt)) };
		}
		case 'hourly':
			return { label: localize('automations.modal.schedule.hourly', "Every hour"), sentence: localize('automations.modal.schedule.hourlySentence', "Runs every hour.") };
		case 'daily':
			return { label: localize('automations.modal.schedule.daily', "Every day at {0}", time), sentence: localize('automations.modal.schedule.dailySentence', "Runs every day at {0}.", time) };
		case 'weekdays':
			return { label: localize('automations.modal.schedule.weekdays', "Weekdays at {0}", time), sentence: localize('automations.modal.schedule.weekdaysSentence', "Runs Monday through Friday at {0}.", time) };
		case 'weekly': {
			const day = DAYS_OF_WEEK[((local.scheduleDay % 7) + 7) % 7];
			return { label: localize('automations.modal.schedule.weekly', "Every {0} at {1}", day, time), sentence: localize('automations.modal.schedule.weeklySentence', "Runs every {0} at {1}.", day, time) };
		}
		case 'cron': {
			let description: string | undefined;
			try {
				description = describeAutomationCron(schedule.cronExpression ?? '');
			} catch {
				description = undefined;
			}
			// The column reads as a label, so it drops the sentence's final full stop.
			return description === undefined
				? { label: localize('automations.modal.schedule.cron', "Cron: {0}", schedule.cronExpression ?? ''), sentence: localize('automations.modal.schedule.cronUnknown', "Uses a cron expression that VS Code cannot describe.") }
				: { label: description.replace(/[.\u3002]$/u, ''), sentence: description };
		}
		case 'custom':
		default:
			return { label: localize('automations.modal.schedule.custom', "Custom schedule"), sentence: localize('automations.modal.schedule.customSentence', "Uses a schedule that VS Code cannot show.") };
	}
}

export function getAutomationScheduleSummary(automation: IAutomationDescriptor, oneTimeRun: IAutomationRun | undefined, now = Date.now()): IAutomationScheduleSummary {
	const schedule = automation.schedule;
	const { label, sentence } = describeCadence(automation, oneTimeRun, now);
	const nextRun = getAutomationNextRun(automation, now);
	const lines = [sentence];
	if (schedule.interval === 'cron' && automationTriggerSummary(automation.cloudTrigger?.triggers ?? {}) === undefined) {
		lines.push(localize('automations.modal.schedule.cronExpression', "Cron expression: {0}", schedule.cronExpression ?? ''));
		lines.push(localize('automations.modal.schedule.cronTimeZone', "Time zone: {0}", schedule.cronTimeZone ?? localize('automations.modal.schedule.localTimeZone', "local time")));
	} else if (schedule.timeZone === 'UTC' && (schedule.interval === 'daily' || schedule.interval === 'weekdays' || schedule.interval === 'weekly')) {
		lines.push(localize('automations.modal.schedule.utc', "Runs at {0} UTC on GitHub. Times here are in your time zone.", formatClock(schedule.scheduleHour, schedule.scheduleMinute)));
	} else if (schedule.interval === 'daily' || schedule.interval === 'weekdays' || schedule.interval === 'weekly') {
		lines.push(localize('automations.modal.schedule.hostLocal', "Uses the time zone of the computer that runs it."));
	}
	const activity = getAutomationActivity(automation, now);
	const endDate = parseTime(getAutomationAfterDate(automation.disableConditions));
	if (activity === 'ended' && endDate !== undefined) {
		lines.push(schedule.interval === 'manual'
			? localize('automations.modal.schedule.ended', "Its end date passed on {0}.", shortDate.value.format(endDate))
			: localize('automations.modal.schedule.endedNoRuns', "Its end date passed on {0}, so it won't run on its schedule.", shortDate.value.format(endDate)));
	} else {
		if (activity === 'inactive' && schedule.interval !== 'manual') {
			lines.push(localize('automations.modal.schedule.off', "Off, so it won't run on its schedule."));
		} else if (nextRun !== undefined && schedule.interval !== 'once') {
			lines.push(localize('automations.modal.schedule.next', "Next run: {0}", formatAutomationFullDateTime(nextRun)));
		}
		if (endDate !== undefined) {
			lines.push(localize('automations.modal.schedule.ends', "Turns off after {0}.", shortDate.value.format(endDate)));
		}
	}
	return { label, details: lines.join('\n'), nextRun };
}

export interface IAutomationEnablementContext {
	/** Whether the provider currently accepts an Update for this automation. */
	readonly canUpdate: boolean;
	/** The automation's provider, when it is unavailable. */
	readonly unavailableProvider: IAutomationProviderDescriptor | undefined;
	readonly catalogueState: AutomationCatalogueState;
	/** The run that consumed a one-time automation. */
	readonly oneTimeRun: IAutomationRun | undefined;
	readonly now?: number;
}

export interface IAutomationEnablementPresentation {
	readonly activity: AutomationActivity;
	/** The automation exists, but its On control cannot be changed right now. */
	readonly locked: boolean;
	/** On, Off, Ended or Ran once. */
	readonly state: string;
	/** Why the control looks as it does, for hovers and accessible text. */
	readonly reason: string | undefined;
}

/**
 * Why a host's automation can't be changed. While VS Code can't reach a host it knows only the saved
 * state, not whether the host is running it, so this never calls an automation off for that reason.
 */
function describeUnavailableProvider(provider: IAutomationProviderDescriptor, activity: AutomationActivity): string {
	const host = provider.label;
	switch (provider.unavailableReasonCode) {
		case 'disconnected':
			return activity === 'active'
				? localize('automations.modal.lock.disconnectedOn', "It is still enabled on {0}. Reconnect to see its current state or change it.", host)
				: activity === 'inactive'
					? localize('automations.modal.lock.disconnectedOff', "Reconnect to {0} to see its current state or turn it on.", host)
					: localize('automations.modal.lock.disconnectedEnded', "Reconnect to {0} to see its current state or change it.", host);
		case 'initializing':
			return activity === 'active'
				? localize('automations.modal.lock.connectingOn', "It is still enabled on {0}. You can see its current state or change it once {0} finishes connecting.", host)
				: activity === 'inactive'
					? localize('automations.modal.lock.connectingOff', "You can see its current state or turn it on once {0} finishes connecting.", host)
					: localize('automations.modal.lock.connectingEnded', "You can see its current state or change it once {0} finishes connecting.", host);
		case 'disabled':
			return localize('automations.modal.lock.disabled', "Automations are turned off on {0}, so it doesn't run there until they're turned back on.", host);
		case 'unsupported':
			return localize('automations.modal.lock.unsupported', "{0} doesn't support automations.", host);
		case 'incompatible':
			return localize('automations.modal.lock.incompatible', "Update the agent host on {0} to change it.", host);
		default:
			return provider.unavailableMessage ?? (provider.unavailableReason !== undefined
				? localize('automations.modal.lock.unavailableReason', "{0} is unavailable. {1}", host, provider.unavailableReason)
				: localize('automations.modal.lock.unavailable', "You can change it when {0} is available again.", host));
	}
}

/**
 * Explains the On control: a one-time automation that already ran has nothing to switch, an automation
 * whose end date passed reads Ended whatever its saved state, and a locked control keeps showing the saved
 * state, which is all VS Code knows while it can't change it.
 */
export function getAutomationEnablement(automation: IAutomationDescriptor, context: IAutomationEnablementContext): IAutomationEnablementPresentation {
	const now = context.now ?? Date.now();
	const activity = getAutomationActivity(automation, now);
	if (activity === 'completed') {
		const ranAt = parseTime(context.oneTimeRun?.startedAt) ?? parseTime(automation.schedule.runAt);
		return {
			activity, locked: true,
			state: localize('automations.modal.state.ranOnce', "Ran once"),
			reason: ranAt === undefined
				? localize('automations.modal.enablement.completed', "This one-time automation already ran and won't run again, so there's nothing to turn on or off.")
				: localize('automations.modal.enablement.completedAt', "This one-time automation already ran on {0} and won't run again, so there's nothing to turn on or off.", formatAutomationShortDateTime(ranAt, now)),
		};
	}
	const state = activity === 'active' ? localize('automations.modal.state.on', "On")
		: activity === 'ended' ? localize('automations.modal.state.ended', "Ended")
			: localize('automations.modal.state.off', "Off");
	const endDate = parseTime(getAutomationAfterDate(automation.disableConditions));
	const endedOn = activity === 'ended' ? endDate : undefined;
	const ended = endedOn !== undefined
		? localize('automations.modal.enablement.endedOn', "Its end date passed on {0}, so it no longer runs on its schedule.", shortDate.value.format(endedOn))
		: undefined;
	if (context.canUpdate) {
		const reason = endedOn !== undefined
			? (automation.enabled ? ended : localize('automations.modal.enablement.ended', "It turned off when its end date passed on {0}. Turning it on removes the end date.", shortDate.value.format(endedOn)))
			: endDate !== undefined ? localize('automations.modal.enablement.ends', "Turns off after {0}.", shortDate.value.format(endDate)) : undefined;
		return { activity, locked: false, state, reason };
	}
	let reason: string;
	if (automation.readOnlyReason) {
		reason = automation.readOnlyReason;
	} else if (context.unavailableProvider) {
		reason = describeUnavailableProvider(context.unavailableProvider, activity);
	} else if (context.catalogueState === 'loading') {
		reason = localize('automations.modal.lock.loading', "You can change it when automations finish loading.");
	} else if (context.catalogueState === 'error') {
		reason = localize('automations.modal.lock.error', "Automations couldn't be loaded completely. Select Refresh to try again.");
	} else if (automation.ownership !== undefined) {
		reason = localize('automations.modal.lock.permission', "Your GitHub account can't manage automations in this repository.");
	} else {
		reason = localize('automations.modal.lock.other', "It can't be changed right now.");
	}
	return { activity, locked: true, state, reason: ended !== undefined ? localize('automations.modal.enablement.endedLocked', "{0} {1}", ended, reason) : reason };
}

export type AutomationSortColumn = 'name' | 'schedule' | 'target' | 'lastRun' | 'enabled';

/**
 * Whether a failed session's automation can run again: `starting` waits for a request already sent, and the
 * other states say why it can't.
 */
export type AutomationRerunState = 'available' | 'starting' | AutomationRerunBlockedState;
export type AutomationRerunBlockedState = 'oneTime' | 'eventTriggered' | 'hostUnavailable' | 'turnedOff' | 'noPermission' | 'unavailable';

export interface IAutomationRerunContext {
	/** A Run now request for it is pending. */
	readonly starting: boolean;
	readonly canRun: boolean;
	readonly canUpdate: boolean;
	/** Its provider is unavailable. */
	readonly hostUnavailable: boolean;
}

export function getAutomationRerunState(automation: IAutomationDescriptor, context: IAutomationRerunContext): AutomationRerunState {
	// A one-time automation's only run is the one that failed.
	if (automation.schedule.interval === 'once') {
		return 'oneTime';
	}
	if (context.starting) {
		return 'starting';
	}
	if (context.canRun) {
		return 'available';
	}
	if (hasAutomationEventTrigger(automation.cloudTrigger?.triggers ?? {})) {
		return 'eventTriggered';
	}
	if (context.hostUnavailable) {
		return 'hostUnavailable';
	}
	// Cloud automations run on request only while they are on and the account can manage them.
	const cloud = automation.cloudTrigger !== undefined || automation.ownership !== undefined;
	if (cloud && !automation.enabled) {
		return 'turnedOff';
	}
	if (cloud && !context.canUpdate) {
		return 'noPermission';
	}
	return 'unavailable';
}

/** Why a failed session's automation can't run again, for hovers and accessible text. */
export function getAutomationRerunBlockedReason(state: AutomationRerunBlockedState): string {
	switch (state) {
		case 'oneTime': return localize('automations.modal.runAgainOneTime', "One-time automations run only once, so this one can't run again.");
		case 'eventTriggered': return localize('automations.modal.runAgainEvents', "This automation runs when its GitHub events happen, so it can't be run on request.");
		case 'hostUnavailable': return localize('automations.modal.runAgainHost', "Its host is unavailable. Try again when the host is back.");
		case 'turnedOff': return localize('automations.modal.runAgainOff', "Turn this cloud automation on to run it again.");
		case 'noPermission': return localize('automations.modal.runAgainPermission', "Your GitHub account can't run automations in this repository.");
		case 'unavailable': return localize('automations.modal.runAgainUnavailable', "This automation can't run right now.");
	}
}

/** The direction a column sorts in when it is first chosen: alphabetical, soonest, newest, or on first. */
export function getAutomationDefaultSortDescending(column: AutomationSortColumn): boolean {
	return column === 'lastRun' || column === 'enabled';
}

export interface IAutomationSortItem {
	readonly id: string;
	readonly name: string;
	readonly target: string;
	readonly activity: AutomationActivity;
	/** ISO time of the latest run, or empty when it never ran. */
	readonly lastRunTime: string;
	readonly nextRunTime: number | undefined;
}

function compareText(a: string, b: string): number {
	return collator.value.compare(a, b);
}

/** Times first, in the requested order; items without one last, by name, in either direction. */
function compareOptionalTimes(a: number | undefined, b: number | undefined, descending: boolean): number {
	if (a === undefined || b === undefined) {
		return a === b ? 0 : a === undefined ? 1 : -1;
	}
	return descending ? b - a : a - b;
}

const onFirstRank: Record<AutomationActivity, number> = { active: 0, inactive: 1, ended: 2, completed: 3 };
const offFirstRank: Record<AutomationActivity, number> = { inactive: 0, ended: 1, completed: 2, active: 3 };

/**
 * Orders the catalogue by a column. Schedule sorts by the next run and Last run by the latest run, with
 * rows that have neither last in both directions. On first lists automations that are on, off, ended, then
 * one-time automations that already ran; Off first lists off, ended, ran once, then on. Within a group the
 * most recently run comes first. Every comparison ends with the name and the identity, so the order is
 * deterministic.
 */
export function compareAutomationSortItems(a: IAutomationSortItem, b: IAutomationSortItem, column: AutomationSortColumn, descending: boolean): number {
	let order = 0;
	switch (column) {
		case 'name':
			order = (descending ? -1 : 1) * compareText(a.name, b.name);
			break;
		case 'target':
			order = (descending ? -1 : 1) * compareText(a.target, b.target);
			break;
		case 'schedule':
			order = compareOptionalTimes(a.nextRunTime, b.nextRunTime, descending);
			break;
		case 'lastRun':
			order = compareOptionalTimes(parseTime(a.lastRunTime), parseTime(b.lastRunTime), descending);
			break;
		case 'enabled': {
			const rank = descending ? onFirstRank : offFirstRank;
			order = rank[a.activity] - rank[b.activity] || compareOptionalTimes(parseTime(a.lastRunTime), parseTime(b.lastRunTime), true);
			break;
		}
	}
	return order || compareText(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

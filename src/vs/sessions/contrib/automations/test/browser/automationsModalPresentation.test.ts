/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AutomationDisableConditionKind } from '../../../../../platform/agentHost/common/state/protocol/channels-automation/state.js';
import { IAutomationDescriptor, IAutomationRun, IAutomationSchedule } from '../../../../../workbench/contrib/chat/common/automations/automation.js';
import { AutomationSortColumn, compareAutomationSortItems, formatAutomationFullDateTime, formatAutomationShortDateTime, getAutomationEnablement, getAutomationRerunState, getAutomationScheduleSummary, IAutomationEnablementContext, IAutomationRerunContext, IAutomationSortItem } from '../../browser/automationsModalPresentation.js';
import { tableAutomation } from './automationsTableTestUtils.js';

suite('Automations modal presentation', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	// A Saturday afternoon in New York, the day before daylight saving time starts there.
	const now = Date.parse('2026-03-07T15:00:00Z');
	const schedule = (interval: IAutomationSchedule['interval'], overrides: Partial<IAutomationSchedule> = {}): IAutomationSchedule => ({ interval, scheduleHour: 9, scheduleMinute: 0, scheduleDay: 1, ...overrides });
	const endDate = (date: string) => [{ kind: AutomationDisableConditionKind.AfterDate, date }] as const;

	test('schedules read in words, with the exact expression, time zone and next run for the hover', () => {
		const summary = (overrides: Partial<IAutomationDescriptor>, oneTimeRun?: IAutomationRun) => {
			const { label, details, nextRun } = getAutomationScheduleSummary(tableAutomation('id', 'Name', overrides), oneTimeRun, now);
			// The next run's wording depends on the time zone of the computer running the test.
			return { label, details: details.split('\n').map(line => line.startsWith('Next run: ') ? 'Next run: <time>' : line), nextRun: nextRun === undefined ? undefined : new Date(nextRun).toISOString() };
		};
		const onceAt = Date.parse('2026-03-08T18:00:00Z');
		const ranAt = Date.parse('2026-03-06T18:00:05Z');
		assert.deepStrictEqual({
			manual: summary({ schedule: schedule('manual') }),
			hourly: summary({ schedule: schedule('hourly'), nextRunAt: '2026-03-07T16:00:00Z' }),
			daily: summary({ schedule: schedule('daily') }),
			weeklyOnGitHub: summary({ schedule: schedule('weekly', { scheduleHour: 17, scheduleMinute: 30, timeZone: 'UTC' }) }).nextRun,
			once: summary({ schedule: schedule('once', { runAt: '2026-03-08T18:00:00Z' }) }),
			ranOnce: summary({ schedule: schedule('once', { runAt: '2026-03-06T18:00:00Z' }), oneTimeRunId: 'run' }, { id: 'run', automationId: 'id', status: 'completed', trigger: 'schedule', startedAt: '2026-03-06T18:00:05Z' }),
			cronAcrossDaylightSaving: summary({ schedule: schedule('cron', { cronExpression: '0 9 * * *', cronTimeZone: 'America/New_York' }) }),
			ended: summary({ schedule: schedule('daily'), enabled: false, disableConditions: endDate('2026-03-01T12:00:00Z') }),
			endsBeforeNextRun: summary({ schedule: schedule('hourly'), nextRunAt: '2026-03-07T16:00:00Z', disableConditions: endDate('2026-03-07T15:30:00Z') }).nextRun,
		}, {
			manual: { label: 'Manual', details: ['Runs only when you select Run now.'], nextRun: undefined },
			hourly: { label: 'Every hour', details: ['Runs every hour.', 'Next run: <time>'], nextRun: '2026-03-07T16:00:00.000Z' },
			daily: { label: 'Every day at 9:00 AM', details: ['Runs every day at 9:00 AM.', 'Uses the time zone of the computer that runs it.'], nextRun: undefined },
			weeklyOnGitHub: '2026-03-09T17:30:00.000Z',
			once: { label: `Once on ${formatAutomationShortDateTime(onceAt, now)}`, details: [`Runs once on ${formatAutomationFullDateTime(onceAt)}.`], nextRun: '2026-03-08T18:00:00.000Z' },
			ranOnce: { label: `Ran once on ${formatAutomationShortDateTime(ranAt, now)}`, details: [`Already ran on ${formatAutomationFullDateTime(ranAt)}. One-time automations run only once.`], nextRun: undefined },
			cronAcrossDaylightSaving: { label: 'Runs at 9:00 AM every day', details: ['Runs at 9:00 AM every day.', 'Cron expression: 0 9 * * *', 'Time zone: America/New_York', 'Next run: <time>'], nextRun: '2026-03-08T13:00:00.000Z' },
			ended: { label: 'Every day at 9:00 AM', details: ['Runs every day at 9:00 AM.', 'Uses the time zone of the computer that runs it.', 'Off, so it won\'t run on its schedule.', 'Its end date passed on Mar 1, 2026.'], nextRun: undefined },
			endsBeforeNextRun: undefined,
		});
	});

	test('a locked switch keeps the real state and explains why, and a one-time automation that ran has none', () => {
		const enablement = (overrides: Partial<IAutomationDescriptor>, context: Partial<IAutomationEnablementContext> = {}) =>
			getAutomationEnablement(tableAutomation('id', 'Name', overrides), { canUpdate: false, unavailableProvider: undefined, catalogueState: 'ready', oneTimeRun: undefined, now, ...context });
		assert.deepStrictEqual({
			editable: enablement({}, { canUpdate: true }),
			ranOnce: enablement({ schedule: schedule('once', { runAt: '2026-03-06T18:00:00Z' }), oneTimeRunId: 'run' }).state,
			disconnectedOn: enablement({}, { unavailableProvider: { id: 'box', label: 'Dev Box', unavailableReasonCode: 'disconnected' } }),
			disconnectedOff: enablement({ enabled: false }, { unavailableProvider: { id: 'box', label: 'Dev Box', unavailableReasonCode: 'disconnected' } }).reason,
			readOnly: enablement({ readOnlyReason: 'Managed by your organization.' }).reason,
			permission: enablement({ ownership: 'repository' }).reason,
			ended: enablement({ enabled: false, disableConditions: endDate('2026-03-01T12:00:00Z') }, { canUpdate: true }),
		}, {
			editable: { activity: 'active', locked: false, state: 'On', reason: undefined },
			ranOnce: 'Ran once',
			disconnectedOn: { activity: 'active', locked: true, state: 'On', reason: 'It keeps running on Dev Box. You can change it when Dev Box reconnects.' },
			disconnectedOff: 'You can turn it on when Dev Box reconnects.',
			readOnly: 'Managed by your organization.',
			permission: 'Your GitHub account can\'t manage automations in this repository.',
			ended: { activity: 'inactive', locked: false, state: 'Off', reason: 'It turned off when its end date passed on Mar 1, 2026. Turning it on removes the end date.' },
		});
	});

	test('Run Again says why a failed session\'s automation cannot run again', () => {
		const state = (overrides: Partial<IAutomationDescriptor>, context: Partial<IAutomationRerunContext> = {}) =>
			getAutomationRerunState(tableAutomation('id', 'Name', overrides), { starting: false, canRun: false, canUpdate: true, hostUnavailable: false, ...context });
		assert.deepStrictEqual({
			available: state({}, { canRun: true }),
			starting: state({}, { canRun: true, starting: true }),
			oneTime: state({ schedule: schedule('once', { runAt: '2026-03-06T18:00:00Z' }), oneTimeRunId: 'run' }, { canRun: true }),
			events: state({ cloudTrigger: { triggers: { pull_request: { types: ['opened'] } } } }),
			host: state({}, { hostUnavailable: true }),
			cloudOff: state({ cloudTrigger: { triggers: {} }, enabled: false }),
			noPermission: state({ ownership: 'repository' }, { canUpdate: false }),
			other: state({}),
		}, {
			available: 'available', starting: 'starting', oneTime: 'oneTime', events: 'eventTriggered',
			host: 'hostUnavailable', cloudOff: 'turnedOff', noPermission: 'noPermission', other: 'unavailable',
		});
	});

	test('columns sort by meaningful values, with rows that have none last and a deterministic order', () => {
		const items: IAutomationSortItem[] = [
			{ id: 'a', name: 'Alpha', target: 'Dev Box', activity: 'active', lastRunTime: '2026-03-01T00:00:00Z', nextRunTime: Date.parse('2026-03-09T00:00:00Z') },
			{ id: 'b', name: 'Bravo', target: 'GitHub', activity: 'inactive', lastRunTime: '2026-03-05T00:00:00Z', nextRunTime: undefined },
			{ id: 'c', name: 'Check 10', target: 'Dev Box', activity: 'completed', lastRunTime: '2026-03-06T00:00:00Z', nextRunTime: undefined },
			{ id: 'd', name: 'Check 9', target: 'Dev Box', activity: 'active', lastRunTime: '', nextRunTime: Date.parse('2026-03-08T00:00:00Z') },
		];
		const order = (column: AutomationSortColumn, descending: boolean) => [...items].sort((first, second) => compareAutomationSortItems(first, second, column, descending)).map(item => item.name);
		assert.deepStrictEqual({
			name: order('name', false),
			newest: order('lastRun', true),
			oldest: order('lastRun', false),
			soonest: order('schedule', false),
			latest: order('schedule', true),
			onFirst: order('enabled', true),
			offFirst: order('enabled', false),
		}, {
			name: ['Alpha', 'Bravo', 'Check 9', 'Check 10'],
			newest: ['Check 10', 'Bravo', 'Alpha', 'Check 9'],
			oldest: ['Alpha', 'Bravo', 'Check 10', 'Check 9'],
			soonest: ['Check 9', 'Alpha', 'Bravo', 'Check 10'],
			latest: ['Alpha', 'Check 9', 'Bravo', 'Check 10'],
			onFirst: ['Alpha', 'Check 9', 'Bravo', 'Check 10'],
			offFirst: ['Bravo', 'Check 10', 'Alpha', 'Check 9'],
		});
	});
});

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { IExtensionRemoteAgentHostsService } from '../../../../../platform/agentHost/common/extensionRemoteAgentHosts.js';
import { IMissionControlEnvironmentService } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IRemoteAgentHostEntry, IRemoteAgentHostService, RemoteAgentHostEntryType, RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IWSLRemoteAgentHostService } from '../../../../../platform/agentHost/common/wslRemoteAgentHost.js';
import { AutomationDisableConditionKind } from '../../../../../platform/agentHost/common/state/protocol/channels-automation/state.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IListService, ListService } from '../../../../../platform/list/browser/listService.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { IAutomationDescriptor, IAutomationRun, IAutomationSchedule } from '../../../../../workbench/contrib/chat/common/automations/automation.js';
import { ChatAutomationsEnabledContext } from '../../../../../workbench/contrib/chat/common/automations/automationsEnabled.js';
import { IAutomationService, AutomationCatalogueState } from '../../../../../workbench/contrib/chat/common/automations/automationService.js';
import { ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING, ENVIRONMENT_PICKER_SETTING } from '../../../../../workbench/contrib/sessions/common/chatConstants.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, registerWorkbenchServices, waitForFixtureDomCondition } from '../../../../../workbench/test/browser/componentFixtures/fixtureUtils.js';
import { SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { createTestSession } from '../../../sessions/test/browser/sessionsListTestUtils.js';
import { AutomationsModalWidget } from '../../browser/automationsModalWidget.js';
import { registerAutomationHistoryFixtureMenus, setupModalHistoryServices, tableAutomation, TableAutomationService, TableEnvironmentService, TableExtensionRemoteHostsService, TableRemoteService, TableWslService } from './automationsTableTestUtils.js';

registerAutomationHistoryFixtureMenus();

type FeedbackState = 'catalogue' | 'all' | 'failedSession' | 'ranOnce' | 'neverRan' | 'ended' | 'sessionsError';

const hour = 60 * 60 * 1000;
const schedule = (interval: IAutomationSchedule['interval'], overrides: Partial<IAutomationSchedule> = {}): IAutomationSchedule => ({ interval, scheduleHour: 9, scheduleMinute: 0, scheduleDay: 1, ...overrides });
const devBox = { kind: 'workspace' as const, folderUri: URI.file('/home/dev/repos/service'), providerId: 'devbox', isolation: { kind: 'default' as const } };
const triagePrompt = [
	'Look at the test runs that failed overnight on main and group the failures by the test that failed.',
	'For each group, find the commit that introduced it, check whether an open issue already tracks it, and link that issue.',
	'If no issue exists, draft one with the failing output, the suspected commit and a minimal repro, but do not file it.',
	'Finish with a short summary that lists the flakiest tests first and says which failures are new since yesterday.',
].join(' ');

/**
 * A synthetic catalogue with every state the R15 feedback covers. Names, prompts, schedules and runs are
 * invented; with the fixture clock (Thursday 5:00 AM Pacific) each run falls on its own schedule.
 */
function feedbackData(now: number) {
	const ago = (hours: number) => new Date(now - hours * hour).toISOString();
	const automations: IAutomationDescriptor[] = [
		tableAutomation('release', 'Release notes digest', { schedule: schedule('cron', { cronExpression: '45 7,12,16 * * 1-5', cronTimeZone: 'America/Los_Angeles' }) }),
		tableAutomation('triage', 'Nightly test triage', { prompt: triagePrompt, schedule: schedule('daily', { scheduleHour: 6 }), nextRunAt: new Date(now + hour).toISOString() }),
		tableAutomation('cut-branch', 'Cut release branch', { schedule: schedule('once', { runAt: ago(11) }), oneTimeRunId: 'run-cut-branch' }),
		tableAutomation('tag-preview', 'Tag preview build', { schedule: schedule('once', { runAt: ago(5) }), oneTimeRunId: 'run-tag-preview' }),
		tableAutomation('sprint-summary', 'Post sprint summary', { schedule: schedule('once', { runAt: new Date(now + 9 * hour).toISOString() }) }),
		tableAutomation('flaky-sweep', 'Weekend flaky-test sweep', { schedule: schedule('cron', { cronExpression: '0 */3 * * 0,6', cronTimeZone: 'America/Los_Angeles' }), enabled: false }),
		tableAutomation('docs', 'Docs link checker', { schedule: schedule('manual') }),
		tableAutomation('audit', 'Dependency audit', { schedule: schedule('weekly', { scheduleDay: 1 }), target: devBox, createdAt: ago(30), updatedAt: ago(30) }),
		// Still saved as on: its end date passed while Dev Box was unreachable, so the host hasn't reported turning it off.
		tableAutomation('freeze', 'Code freeze reminder', { schedule: schedule('weekdays', { scheduleHour: 17 }), target: devBox, disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate, date: ago(48) }] }),
		tableAutomation('cleanup', 'Stale branch cleanup', { enabled: false, disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate, date: ago(72) }] }),
	];
	const runs: IAutomationRun[] = [
		{ id: 'run-release', automationId: 'release', status: 'completed', trigger: 'schedule', startedAt: ago(12.25), completedAt: ago(12.2) },
		{ id: 'run-triage', automationId: 'triage', status: 'failed', trigger: 'schedule', startedAt: ago(23), completedAt: ago(22.8) },
		{ id: 'run-triage-before', automationId: 'triage', status: 'completed', trigger: 'schedule', startedAt: ago(47), completedAt: ago(46.8) },
		{ id: 'run-cut-branch', automationId: 'cut-branch', status: 'completed', trigger: 'schedule', startedAt: ago(11), completedAt: ago(10.9) },
		{ id: 'run-tag-preview', automationId: 'tag-preview', status: 'failed', trigger: 'schedule', startedAt: ago(5), completedAt: ago(4.9) },
		{ id: 'run-flaky-sweep', automationId: 'flaky-sweep', status: 'failed', trigger: 'schedule', startedAt: ago(80), completedAt: ago(79.9) },
		{ id: 'run-docs', automationId: 'docs', status: 'completed', trigger: 'manual', startedAt: ago(24), completedAt: ago(23.8) },
		{ id: 'run-freeze', automationId: 'freeze', status: 'completed', trigger: 'schedule', startedAt: ago(60), completedAt: ago(59.9) },
	];
	return { automations, runs };
}

async function render(ctx: ComponentFixtureContext, state: FeedbackState): Promise<void> {
	ctx.container.style.width = '1180px';
	ctx.container.style.height = '600px';
	const automations = new class extends TableAutomationService {
		override readonly historyState = observableValue<AutomationCatalogueState>(this, 'ready');
	}();
	const { automations: catalogue, runs } = feedbackData(Date.now());
	automations.automations.set(catalogue, undefined);
	automations.unavailableProviders.set([{ id: 'devbox', label: 'Dev Box', unavailableReasonCode: 'disconnected' }], undefined);
	// The host removes Update from one-time automations after their run, and a disconnected host accepts nothing.
	for (const id of ['cut-branch', 'tag-preview', 'audit', 'freeze']) {
		automations.locked.add(id);
	}
	automations.unrunnable.add('audit').add('freeze');
	// Sessions that couldn't be refreshed while a configured dev tunnel is disconnected, with remote management on.
	const sessionsError = state === 'sessionsError';
	const tunnels: IRemoteAgentHostEntry[] = sessionsError ? [{ name: 'Build Box', connection: { type: RemoteAgentHostEntryType.Tunnel, tunnelId: 'build-box', clusterId: 'fixture' } }] : [];
	const remoteManagement = sessionsError ? { [RemoteAgentHostsEnabledSettingId]: true, [ENVIRONMENT_PICKER_SETTING]: true, [ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING]: true } : {};
	const instantiationService = createEditorServices(ctx.disposableStore, {
		colorTheme: ctx.theme,
		additionalServices: reg => {
			registerWorkbenchServices(reg);
			reg.define(IContextKeyService, ContextKeyService);
			reg.define(IMenuService, MenuService);
			reg.defineInstance(IConfigurationService, new TestConfigurationService({ chat: { automations: { cloud: { enabled: true } } }, ...remoteManagement }));
			reg.define(IListService, ListService);
			reg.defineInstance(IAutomationService, automations);
			reg.defineInstance(IRemoteAgentHostService, new TableRemoteService(tunnels));
			reg.defineInstance(IMissionControlEnvironmentService, new TableEnvironmentService());
			reg.defineInstance(IExtensionRemoteAgentHostsService, new TableExtensionRemoteHostsService());
			reg.defineInstance(IWSLRemoteAgentHostService, new TableWslService());
		},
	});
	ChatContextKeys.enabled.bindTo(instantiationService.get(IContextKeyService)).set(true);
	ChatAutomationsEnabledContext.bindTo(instantiationService.get(IContextKeyService)).set(true);
	const historyServices = setupModalHistoryServices(instantiationService, ctx.disposableStore);
	const sessions = runs.map(run => createTestSession(run.automationId === 'triage' && run.status === 'failed' ? 'Triage stopped: test logs unavailable' : `${catalogue.find(automation => automation.id === run.automationId)!.name} run`, {
		resourceId: run.id, status: run.status === 'failed' ? SessionStatus.Error : SessionStatus.Completed,
	}).session);
	historyServices.sessions.sessions = sessions;
	automations.runs.set(runs.map((run, index) => ({ ...run, sessionResource: sessions[index].resource })), undefined);
	const widget = ctx.disposableStore.add(instantiationService.createInstance(AutomationsModalWidget, ctx.container, async () => { }, async () => { }));
	widget.layout();
	if (state === 'catalogue') {
		return;
	}
	if (sessionsError) {
		automations.historyState.set('error', undefined);
		ctx.container.querySelector<HTMLElement>('.automations-modal-nav-item[data-page="runs"]')?.click();
		await waitForFixtureDomCondition(ctx.container, () => !!ctx.container.querySelector('.automations-modal-runs-page:not([hidden]) .session-title'), ctx.disposableStore);
		widget.layout();
		return;
	}
	ctx.container.querySelector<HTMLElement>('.automations-modal-segment[data-filter="all"]')?.click();
	const select = (name: string) => [...ctx.container.querySelectorAll<HTMLElement>('.automations-modal-table .monaco-list-row')]
		.find(row => row.querySelector('.automations-modal-cell')?.textContent === name)!.click();
	// A real click also focuses the table, so the clicked row shows the focus outline.
	const focusTable = () => ctx.focus(ctx.container.querySelector<HTMLElement>('.automations-modal-table .monaco-list')!);
	// Point at the newest session, whose row shows its actions.
	const hoverNewestSession = async () => {
		await waitForFixtureDomCondition(ctx.container, () => !!ctx.container.querySelector('.automations-modal-history .session-title'), ctx.disposableStore);
		ctx.container.querySelector<HTMLElement>('.automations-modal-history .monaco-list-row')?.classList.add('hovered');
	};
	if (state === 'failedSession') {
		select('Nightly test triage');
		await hoverNewestSession();
		focusTable();
	} else if (state === 'ranOnce') {
		select('Tag preview build');
		await hoverNewestSession();
		focusTable();
	} else if (state === 'neverRan') {
		select('Dependency audit');
		await waitForFixtureDomCondition(ctx.container, () => ctx.container.querySelector('.automations-modal-detail:not([hidden]) .automations-modal-panel-title')?.textContent === 'Dependency audit', ctx.disposableStore);
		focusTable();
	} else if (state === 'ended') {
		select('Code freeze reminder');
		await waitForFixtureDomCondition(ctx.container, () => ctx.container.querySelector('.automations-modal-detail:not([hidden]) .automations-modal-panel-title')?.textContent === 'Code freeze reminder'
			&& !!ctx.container.querySelector('.automations-modal-history .session-title'), ctx.disposableStore);
		focusTable();
	}
	widget.layout();
}

export default defineThemedFixtureGroup({ path: 'sessions/automations/modalFeedback/' }, {
	Catalogue: defineComponentFixture({ render: ctx => render(ctx, 'catalogue') }),
	AllStates: defineComponentFixture({ additionalThemes: ['darkHighContrast', 'lightHighContrast'], render: ctx => render(ctx, 'all') }),
	FailedSession: defineComponentFixture({ additionalThemes: ['darkHighContrast', 'lightHighContrast'], render: ctx => render(ctx, 'failedSession') }),
	RanOnce: defineComponentFixture({ render: ctx => render(ctx, 'ranOnce') }),
	NeverRan: defineComponentFixture({ render: ctx => render(ctx, 'neverRan') }),
	Ended: defineComponentFixture({ render: ctx => render(ctx, 'ended') }),
	SessionsError: defineComponentFixture({ render: ctx => render(ctx, 'sessionsError') }),
});

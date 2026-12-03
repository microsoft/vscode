/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IExtensionRemoteAgentHostsService } from '../../../../../platform/agentHost/common/extensionRemoteAgentHosts.js';
import { IMissionControlEnvironmentService } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IRemoteAgentHostService } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IWSLRemoteAgentHostService } from '../../../../../platform/agentHost/common/wslRemoteAgentHost.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IListService, ListService } from '../../../../../platform/list/browser/listService.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ChatAutomationsEnabledContext } from '../../../../../workbench/contrib/chat/common/automations/automationsEnabled.js';
import { IAutomationService } from '../../../../../workbench/contrib/chat/common/automations/automationService.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, registerWorkbenchServices, waitForFixtureDomCondition } from '../../../../../workbench/test/browser/componentFixtures/fixtureUtils.js';
import { AutomationsModalWidget } from '../../browser/automationsModalWidget.js';
import { TableAutomationService, TableEnvironmentService, TableExtensionRemoteHostsService, TableRemoteService, TableWslService, registerAutomationHistoryFixtureMenus, setupModalHistoryServices } from './automationsTableTestUtils.js';
import { createTestSession } from '../../../sessions/test/browser/sessionsListTestUtils.js';
import { SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';

registerAutomationHistoryFixtureMenus();

const sampleResults = {
	'Bravo daily': {
		outcome: 'needsAttention',
		summary: 'Two pull requests need a reviewer before they can merge.',
		pullRequest: { title: '#4821 Fix flaky triage test', url: 'https://github.com/microsoft/vscode/pull/4821' },
		preview: { title: 'Nightly variations lab', url: 'http://127.0.0.1:4173/' },
		media: { title: 'Walkthrough.mp4', path: '/tmp/walkthrough.mp4' },
		files: { count: 3, additions: 42, deletions: 7 },
	},
	'Alpha manual': { outcome: 'nothingToDo', summary: 'No new issues since the last run.' },
};

async function render(ctx: ComponentFixtureContext, state: 'ready' | 'empty' | 'unavailable' | 'history' | 'results' | 'runs' | 'templates' = 'ready', width = 1100): Promise<void> {
	ctx.container.style.width = `${width}px`;
	ctx.container.style.height = '560px';
	const automations = new TableAutomationService();
	if (state === 'empty') {
		automations.automations.set([], undefined);
	}
	if (state === 'unavailable') {
		automations.mutable = false;
		automations.runnable = false;
		automations.catalogueState.set('unavailable', undefined);
		automations.unavailableProviders.set([{ id: 'local', label: 'This Computer', unavailableReasonCode: 'disconnected' }], undefined);
	}
	const instantiationService = createEditorServices(ctx.disposableStore, {
		colorTheme: ctx.theme,
		additionalServices: reg => {
			registerWorkbenchServices(reg);
			reg.define(IContextKeyService, ContextKeyService);
			reg.define(IMenuService, MenuService);
			reg.defineInstance(IConfigurationService, new TestConfigurationService({ chat: { automations: { cloud: { enabled: true }, ...(state === 'results' ? { sampleResults } : {}) } } }));
			reg.define(IListService, ListService);
			reg.defineInstance(IAutomationService, automations);
			reg.defineInstance(IRemoteAgentHostService, new TableRemoteService());
			reg.defineInstance(IMissionControlEnvironmentService, new TableEnvironmentService());
			reg.defineInstance(IExtensionRemoteAgentHostsService, new TableExtensionRemoteHostsService());
			reg.defineInstance(IWSLRemoteAgentHostService, new TableWslService());
		},
	});
	ChatContextKeys.enabled.bindTo(instantiationService.get(IContextKeyService)).set(true);
	ChatAutomationsEnabledContext.bindTo(instantiationService.get(IContextKeyService)).set(true);
	const historyServices = setupModalHistoryServices(instantiationService, ctx.disposableStore);
	if (state === 'history' || state === 'results' || state === 'runs') {
		const session = createTestSession('Daily review completed', { status: SessionStatus.Completed }).session;
		const alpha = createTestSession('Checked for new issues', { resourceId: 'alpha-run', status: SessionStatus.Completed }).session;
		historyServices.sessions.sessions = [session, alpha];
		automations.runs.set([
			...automations.runs.get().map(run => ({ ...run, sessionResource: session.resource, completedAt: '2026-01-02T09:04:00Z' })),
			...(state === 'history' ? [] : [{ id: 'run-2', automationId: 'alpha', status: 'completed' as const, trigger: 'manual' as const, startedAt: '2026-01-02T08:00:00Z', completedAt: '2026-01-02T08:01:00Z', sessionResource: alpha.resource }]),
		], undefined);
	}
	const widget = ctx.disposableStore.add(instantiationService.createInstance(AutomationsModalWidget, ctx.container, async () => { }, async () => { }));
	widget.layout();
	if (state === 'history' || state === 'results') {
		ctx.container.querySelectorAll<HTMLElement>('.automations-modal-table .monaco-list-row')[1].click();
		await waitForFixtureDomCondition(ctx.container, () => !!ctx.container.querySelector('.automations-modal-history .session-title'), ctx.disposableStore);
		widget.layout();
	}
	if (state === 'runs' || state === 'templates') {
		ctx.container.querySelector<HTMLElement>(`.automations-modal-nav-item[data-page="${state}"]`)!.click();
		widget.layout();
	}
}

export default defineThemedFixtureGroup({ path: 'sessions/automations/modal/' }, {
	ThreeAutomations: defineComponentFixture({ render: ctx => render(ctx) }),
	Empty: defineComponentFixture({ render: ctx => render(ctx, 'empty') }),
	UnavailableProvider: defineComponentFixture({ render: ctx => render(ctx, 'unavailable') }),
	SelectedHistory: defineComponentFixture({ render: ctx => render(ctx, 'history') }),
	SampleResults: defineComponentFixture({ render: ctx => render(ctx, 'results') }),
	RunsPage: defineComponentFixture({ render: ctx => render(ctx, 'runs') }),
	TemplatesPage: defineComponentFixture({ render: ctx => render(ctx, 'templates') }),
	NarrowHistory: defineComponentFixture({ render: ctx => render(ctx, 'history', 400) }),
});

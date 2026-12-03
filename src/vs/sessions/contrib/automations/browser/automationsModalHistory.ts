/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { Button, unthemedButtonStyles } from '../../../../base/browser/ui/button/button.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, IObservable, IReader, observableSignalFromEvent, observableValue } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IAutomationRun } from '../../../../workbench/contrib/chat/common/automations/automation.js';
import { IAutomationService } from '../../../../workbench/contrib/chat/common/automations/automationService.js';
import { IChatService } from '../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { AgentsWindowMenus } from '../../../browser/agentsWindowMenus.js';
import { formatAutomationRunStatus } from '../../sessions/browser/views/automationCataloguePresentation.js';
import { AutomationHistorySection, resolveAutomationRunSessions } from './automationRunHistory.js';
import { automationRunWithLocalProgress } from '../../sessions/browser/views/automationRunProgress.js';
import { AutomationModalRunRerunContext, AutomationsModalCommands } from './automationsModalActions.js';
import { AutomationRerunState, getAutomationRerunBlockedReason } from './automationsModalPresentation.js';

/** The modal's guarded Run now, offered on the rows of sessions that failed. */
export interface IAutomationsModalRerun {
	/** Undefined when the session's run did not fail or its automation no longer exists. */
	getState(run: IAutomationRun, reader: IReader | undefined): AutomationRerunState | undefined;
	rerun(run: IAutomationRun): Promise<void>;
}

/** The modal's own recovery, offered where the list can't show every session: its guarded Refresh and Manage Remotes. */
export interface IAutomationsModalHistoryRecovery {
	/** A refresh the person asked for is in progress. */
	readonly refreshing: IObservable<boolean>;
	/** Remote management is on and a remote is disconnected or unavailable. */
	readonly canManageRemotes: IObservable<boolean>;
	refresh(): Promise<void>;
	manageRemotes(): Promise<void>;
}

export class AutomationsModalHistory extends Disposable {
	private readonly automationId = observableValue<string | undefined>(this, undefined);
	/** Shows every automation's sessions, for the Sessions page, instead of one automation's. */
	private readonly allAutomations = observableValue(this, false);
	private readonly history: AutomationHistorySection;
	private accessibleContent = '';

	constructor(
		container: HTMLElement,
		focusFallback: HTMLElement,
		openSession: (resource: URI) => Promise<void>,
		rerun: IAutomationsModalRerun | undefined,
		recovery: IAutomationsModalHistoryRecovery | undefined,
		@IInstantiationService instantiationService: IInstantiationService,
		@IAutomationService automationService: IAutomationService,
		@ISessionsManagementService sessionsManagementService: ISessionsManagementService,
		@IUriIdentityService uriIdentityService: IUriIdentityService,
		@IChatService chatService: IChatService,
	) {
		super();
		const root = dom.append(container, dom.$('section.automations-modal-history.automations-modal-section', { 'aria-label': localize('automations.modal.history', "Sessions started by this automation") }));
		this._register(toDisposable(() => root.remove()));
		const head = dom.append(root, dom.$('.automations-modal-section-head'));
		dom.append(head, dom.$('h3')).textContent = localize('automations.modal.sessions', "Sessions");
		const count = dom.append(head, dom.$('span.automations-modal-section-count'));
		// What the list can't show, followed by a way to recover when there is one.
		const notice = dom.append(root, dom.$('.automations-modal-history-notice'));
		const message = dom.append(notice, dom.$('span.automations-modal-history-message', { role: 'status' }));
		const recoverable = observableValue(this, false);
		if (recovery) {
			this.renderRecovery(notice, recovery, recoverable);
		}
		this.history = this._register(instantiationService.createInstance(AutomationHistorySection, root, focusFallback, observableValue(this, false), {
			toolbarMenuId: AgentsWindowMenus.AutomationsModalHistoryItem,
			contextMenuId: AgentsWindowMenus.AutomationsModalHistoryContext,
			toolbarTelemetrySource: 'automationsModal.historyRow',
			showHeader: false,
			sessionWording: true,
			openSession,
			getRunContextKeys: rerun ? (run, reader) => [[AutomationModalRunRerunContext.key, rerun.getState(run, reader) ?? '']] : undefined,
			handleRunAction: rerun ? async (action, run) => {
				if (action.id !== AutomationsModalCommands.rerun.id) {
					return false;
				}
				await rerun.rerun(run);
				return true;
			} : undefined,
		}));
		const sessionsChanged = observableSignalFromEvent(this, Event.any(sessionsManagementService.onDidChangeSessions, sessionsManagementService.onDidDeleteSession));
		this._register(autorun(reader => {
			const id = this.automationId.read(reader);
			const all = this.allAutomations.read(reader);
			sessionsChanged.read(reader);
			const automations = automationService.automations.read(reader);
			const automation = automations.find(automation => automation.id === id);
			const runs = automationService.runs.read(reader).filter(run => all || run.automationId === id).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
			count.textContent = runs.length ? String(runs.length) : '';
			const catalogueState = automationService.catalogueState.read(reader);
			const historyState = automationService.historyState?.read(reader);
			automationService.availableProviders.read(reader);
			const sessions = resolveAutomationRunSessions(runs, sessionsManagementService.getSessions(), uriIdentityService);
			this.history.render(runs, sessions, reader);
			const settled = catalogueState === 'ready' && historyState !== 'loading' && historyState !== 'error' && historyState !== 'unavailable';
			const loading = historyState === 'loading' || catalogueState === 'loading';
			message.textContent = historyState === 'error'
				? localize('automations.modal.historyError', "Sessions couldn't be refreshed. Showing the sessions available.")
				: loading
					? localize('automations.modal.historyLoading', "Loading sessions...")
					: !settled
						? localize('automations.modal.historyUnavailable', "Some sessions may be unavailable.")
						: runs.length === 0
							? localize('automations.modal.historyEmpty', "No sessions yet.")
							: runs.every(run => !sessions.has(run.id) && !run.externalResource)
								? localize('automations.modal.historySessionsUnavailable', "These sessions aren't available yet.")
								: '';
			notice.hidden = !message.textContent;
			// A failed refresh or an incomplete catalogue can recover; loading and a settled list have nothing to retry.
			recoverable.set(historyState === 'error' || !loading && !settled, undefined);
			// An automation that hasn't started a session yet has no history to show; loading and errors still show.
			root.hidden = !all && settled && runs.length === 0;
			const chatModels = [...chatService.chatModels.read(reader)];
			this.accessibleContent = [
				all ? localize('automations.modal.historyForAll', "Sessions started by automations") : localize('automations.modal.historyFor', "Sessions started by {0}", automation?.name ?? ''),
				message.textContent,
				...runs.map(run => {
					const title = sessions.get(run.id)?.title.read(reader) ?? automations.find(candidate => candidate.id === run.automationId)?.name ?? '';
					const status = formatAutomationRunStatus(automationRunWithLocalProgress(run, chatModels, reader));
					const started = new Date(run.startedAt).toLocaleString();
					const rerunState = rerun?.getState(run, reader);
					return rerunState && rerunState !== 'available' && rerunState !== 'starting'
						? localize('automations.modal.historyRunNoRerun', "{0}. {1}. {2}. {3}", title, status, started, getAutomationRerunBlockedReason(rerunState))
						: localize('automations.modal.historyRun', "{0}. {1}. {2}.", title, status, started);
				}),
			].filter(Boolean).join('\n');
			this.history.layout();
		}));
	}

	/** Refresh, busy while a refresh runs, and Manage Remotes when a remote can be reconnected. */
	private renderRecovery(container: HTMLElement, recovery: IAutomationsModalHistoryRecovery, recoverable: IObservable<boolean>): void {
		const actions = dom.append(container, dom.$('span.automations-modal-history-recovery'));
		const refresh = this._register(new Button(actions, { ...unthemedButtonStyles, secondary: true }));
		const manageRemotes = this._register(new Button(actions, { ...unthemedButtonStyles, secondary: true }));
		manageRemotes.label = localize('automations.modal.historyManageRemotes', "Manage Remotes");
		for (const button of [refresh, manageRemotes]) {
			button.element.classList.add('automations-modal-history-recovery-link');
		}
		this._register(refresh.onDidClick(() => void recovery.refresh()));
		this._register(manageRemotes.onDidClick(() => void recovery.manageRemotes()));
		this._register(autorun(reader => {
			const busy = recovery.refreshing.read(reader);
			actions.hidden = !recoverable.read(reader);
			refresh.enabled = !busy;
			refresh.label = busy ? localize('automations.modal.historyRefreshing', "Refreshing...") : localize('automations.modal.historyRefresh', "Refresh");
			refresh.element.setAttribute('aria-busy', String(busy));
			manageRemotes.element.hidden = !recovery.canManageRemotes.read(reader);
		}));
	}

	setAutomation(id: string): void {
		this.allAutomations.set(false, undefined);
		this.automationId.set(id, undefined);
	}

	showAllAutomations(): void {
		this.allAutomations.set(true, undefined);
	}

	layout(): void {
		this.history.layout();
	}

	getAccessibilityContent(): string {
		return this.accessibleContent;
	}
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, IObservable, IReader, observableSignalFromEvent, observableValue } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { managementModalIconButtonStyles } from '../../../../workbench/browser/managementModal/managementModal.js';
import { IAutomationRun } from '../../../../workbench/contrib/chat/common/automations/automation.js';
import { IAutomationService } from '../../../../workbench/contrib/chat/common/automations/automationService.js';
import { observableShowSharedAutomationsByOthers } from '../../../../workbench/contrib/chat/common/automations/automationViewState.js';
import { IChatService } from '../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { SESSIONS_SEND_LATER_ENABLED_SETTING } from '../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { AgentsWindowMenus } from '../../../browser/agentsWindowMenus.js';
import { formatAutomationRunStatus, getAutomationsViewContent } from '../../sessions/browser/views/automationCataloguePresentation.js';
import { AutomationHistorySection, getListedAutomationRuns, resolveAutomationRunSessions } from './automationRunHistory.js';
import { automationRunWithLocalProgress } from '../../sessions/browser/views/automationRunProgress.js';
import { AutomationModalRunRerunContext, AutomationsModalCommands } from './automationsModalActions.js';
import { AutomationRerunState, getAutomationRerunBlockedReason } from './automationsModalPresentation.js';

/** The modal's guarded Run now, offered on the rows of sessions that failed. */
export interface IAutomationsModalRerun {
	/** Undefined when the session's run did not fail or its automation no longer exists. */
	getState(run: IAutomationRun, reader: IReader | undefined): AutomationRerunState | undefined;
	rerun(run: IAutomationRun): Promise<void>;
}

/** Session history hides the top bar, so its list offers the modal's Refresh and Manage Remotes when it can't show every session. */
export interface IAutomationsModalHistoryRecovery {
	/** A refresh the person asked for is in progress. */
	readonly refreshing: IObservable<boolean>;
	/** Remote management is on and a remote is disconnected or unavailable, so Manage Remotes can reconnect it. */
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
		@IConfigurationService configurationService: IConfigurationService,
		@IStorageService storageService: IStorageService,
	) {
		super();
		const root = dom.append(container, dom.$('section.automations-modal-history.automations-modal-section'));
		this._register(toDisposable(() => root.remove()));
		const head = dom.append(root, dom.$('.automations-modal-section-head'));
		dom.append(head, dom.$('h3.automations-modal-section-title')).textContent = localize('automations.modal.sessions', "Sessions");
		const count = dom.append(head, dom.$('span.automations-modal-section-count'));
		// What the list can't show.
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
			inlineOpenOnGitHub: false,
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
		// The table's visibility: shared automations the person hides, and scheduled chats while Send Later shows them in their chats.
		const showSharedByOthers = observableShowSharedAutomationsByOthers(this, storageService, this._store);
		const sendLaterEnabled = observableConfigValue<boolean>(SESSIONS_SEND_LATER_ENABLED_SETTING, false, configurationService);
		this._register(autorun(reader => {
			const id = this.automationId.read(reader);
			const all = this.allAutomations.read(reader);
			const allLabel = localize('automations.modal.historyForAll', "Sessions started by automations");
			root.setAttribute('aria-label', all ? allLabel : localize('automations.modal.history', "Sessions started by this automation"));
			sessionsChanged.read(reader);
			const automations = automationService.automations.read(reader);
			const automation = automations.find(automation => automation.id === id);
			const { runs: visibleRuns } = getAutomationsViewContent(automations, automationService.runs.read(reader), showSharedByOthers.read(reader), sendLaterEnabled.read(reader) === true);
			const runs = visibleRuns.filter(run => all || run.automationId === id).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
			const catalogueState = automationService.catalogueState.read(reader);
			const historyState = automationService.historyState?.read(reader);
			automationService.availableProviders.read(reader);
			const sessions = resolveAutomationRunSessions(runs, sessionsManagementService.getSessions(), uriIdentityService);
			// What the list shows: each session once, and a run without one only when it links to GitHub.
			const listed = getListedAutomationRuns(runs, sessions);
			count.textContent = listed.length ? String(listed.length) : '';
			this.history.render(runs, sessions, reader);
			const settled = catalogueState === 'ready' && historyState !== 'loading' && historyState !== 'error' && historyState !== 'unavailable';
			const loading = historyState === 'loading' || catalogueState === 'loading';
			const partial = !loading && !settled && historyState !== 'error';
			// Session history is the modal's landing page, so it says when some sessions may be missing; an automation's
			// sessions in its details stay quiet about it.
			message.textContent = historyState === 'error'
				? localize('automations.modal.historyError', "Sessions couldn't be refreshed. Showing the sessions available.")
				: loading
					? localize('automations.modal.historyLoading', "Loading sessions...")
					: partial
						? all ? localize('automations.modal.historyUnavailable', "Some sessions may be unavailable.") : ''
						: runs.length === 0
							? localize('automations.modal.historyEmpty', "No sessions yet.")
							: listed.length === 0
								? localize('automations.modal.historySessionsUnavailable', "These sessions aren't available yet.")
								: '';
			notice.hidden = !message.textContent;
			// A failed refresh or a catalogue that's missing hosts can recover; loading and a settled list have nothing to retry.
			recoverable.set(historyState === 'error' || partial, undefined);
			// An automation that hasn't started a session yet has no history to show; loading and errors still show.
			root.hidden = !all && settled && runs.length === 0;
			const chatModels = [...chatService.chatModels.read(reader)];
			this.accessibleContent = [
				all ? allLabel : localize('automations.modal.historyFor', "Sessions started by {0}", automation?.name ?? ''),
				message.textContent,
				...listed.map(run => {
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
		const refresh = this._register(new Button(actions, managementModalIconButtonStyles));
		const manageRemotes = this._register(new Button(actions, managementModalIconButtonStyles));
		manageRemotes.label = localize('automations.modal.historyManageRemotes', "Manage Remotes");
		for (const button of [refresh, manageRemotes]) {
			button.element.classList.add('automations-modal-link');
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

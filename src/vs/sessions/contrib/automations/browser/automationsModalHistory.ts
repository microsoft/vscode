/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, IReader, observableSignalFromEvent, observableValue } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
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
			message.textContent = historyState === 'error'
				? localize('automations.modal.historyError', "Sessions couldn't be refreshed. Showing the sessions available.")
				: loading
					? localize('automations.modal.historyLoading', "Loading sessions...")
					: partial
						? ''
						: runs.length === 0
							? localize('automations.modal.historyEmpty', "No sessions yet.")
							: listed.length === 0
								? localize('automations.modal.historySessionsUnavailable', "These sessions aren't available yet.")
								: '';
			notice.hidden = !message.textContent;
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

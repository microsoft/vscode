/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout } from '../../../../base/common/async.js';
import { cancelOnDispose, CancellationToken } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { hash } from '../../../../base/common/hash.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, IReader, IReaderWithStore, observableSignalFromEvent, observableValue } from '../../../../base/common/observable.js';
import { dirname, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { agentDecisionErrorData } from '../../../../platform/agentHost/common/agentDecisions.js';
import { IAgentHostService } from '../../../../platform/agentHost/common/agentService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { logUnconfiguredSettingExperimentTrigger } from '../../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IChatEntitlementService } from '../../../services/chat/common/chatEntitlementService.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { ISession, SessionStatus } from '../../../services/sessions/common/session.js';
import { IChatService } from '../../chat/common/chatService/chatService.js';
import { ChatAgentLocation } from '../../chat/common/constants.js';
import { IChatModel } from '../../chat/common/model/chatModel.js';
import { ISessionAttentionService, InboxNotificationPriority } from '../common/sessionAttentionService.js';
import { SESSIONS_LIST_INBOX_ENABLED_SETTING, SESSIONS_LIST_INBOX_NEEDS_YOU_SETTING, SESSIONS_LIST_INBOX_PRIORITIES_SETTING } from '../common/sessionConfig.js';
import { getSessionInboxActivity, getSessionInboxPriority } from '../common/sessionInbox.js';
import { buildInboxDecisionsRequest, IInboxDecisionQuestions, IInboxFocusArea, ISessionInboxDecision, ISessionInboxDecisionsService, parseInboxFocusAreas, readInboxDecision } from '../common/sessionInboxDecisions.js';
import { ISessionsManagementService } from '../common/sessionsManagement.js';
import { ISessionsListModelService } from './sessionsListModelService.js';

const ANSWERS_STORAGE_KEY = 'sessions.inboxDecisions.answers';
const MAX_STORED_ANSWERS = 200;
/** Only the most recently updated sessions are asked about, so a long history doesn't load every chat. */
const MAX_CANDIDATES = 30;
const DEFAULT_RETRY_MS = 5 * 60_000;
const MIN_RETRY_MS = 1_000;
const INBOX_FILE_NAME = 'inbox.md';
const INBOX_FILE_MAX_BYTES = 32 * 1024;

interface IStoredAnswer extends ISessionInboxDecision {
	/** The session's Inbox activity when it was asked about; a different activity needs a new answer. */
	readonly activity: string;
	/** Whether it was asked if the session needs the user. */
	readonly askedNeedsYou: boolean;
	/** Identifies the `inbox.md` priorities it was asked about; empty when it wasn't. */
	readonly areas: string;
}

interface IFocusAreas {
	readonly areas: readonly IInboxFocusArea[];
	readonly key: string;
}

interface ICandidate {
	readonly session: ISession;
	/** Finished without a notification, so only its last message can tell whether it needs the user. */
	readonly canNeedYou: boolean;
}

/**
 * Asks the local Agent Host's decision model about Inbox sessions, one at a time, and remembers each answer until the
 * session's activity or the questions change. Each question has its own experiment-controlled setting: whether a
 * finished session without a notification needs the user, and which of the user's `inbox.md` priorities any session
 * that isn't working matches. A failure pauses asking for as long as the service asks, so a user without decisions
 * doesn't send a request per session.
 */
export class SessionInboxDecisionsService extends Disposable implements ISessionInboxDecisionsService {
	declare readonly _serviceBrand: undefined;

	readonly decisions: IObservable<ReadonlyMap<string, ISessionInboxDecision>>;

	private readonly _answers = observableValue<ReadonlyMap<string, IStoredAnswer>>(this, new Map());
	/** Undefined until `inbox.md` has been read, so sessions are not asked about twice at startup. */
	private readonly _focusAreas = observableValue<IFocusAreas | undefined>(this, undefined);
	private readonly _asking = observableValue<string | undefined>(this, undefined);
	private readonly _paused = observableValue(this, false);
	private readonly _resume = this._register(new MutableDisposable());
	private readonly _token = cancelOnDispose(this._store);

	constructor(
		@IAgentHostService private readonly agentHostService: IAgentHostService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@ISessionAttentionService private readonly sessionAttentionService: ISessionAttentionService,
		@ISessionsListModelService private readonly sessionsListModelService: ISessionsListModelService,
		@IChatService private readonly chatService: IChatService,
		@IFileService private readonly fileService: IFileService,
		@IPathService private readonly pathService: IPathService,
		@IStorageService private readonly storageService: IStorageService,
		@ILogService private readonly logService: ILogService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IChatEntitlementService chatEntitlementService: IChatEntitlementService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();
		this._answers.set(this.loadAnswers(), undefined);
		const inboxEnabled = observableConfigValue(SESSIONS_LIST_INBOX_ENABLED_SETTING, false, configurationService);
		const needsYouEnabled = observableConfigValue(SESSIONS_LIST_INBOX_NEEDS_YOU_SETTING, false, configurationService);
		const prioritiesEnabled = observableConfigValue(SESSIONS_LIST_INBOX_PRIORITIES_SETTING, false, configurationService);
		// Independent of the experiment settings, so their triggers fire the same way in every arm.
		const available = derived(this, reader => inboxEnabled.read(reader)
			&& !chatEntitlementService.sentimentObs.read(reader).hidden && !!this.agentHostService.askDecisions);
		const sessionsChanged = observableSignalFromEvent(this, this.sessionsManagementService.onDidChangeSessions);
		const candidates = derived(this, reader => {
			if (!available.read(reader)) {
				return [];
			}
			sessionsChanged.read(reader);
			return this.sessionsManagementService.getSessions()
				.map(session => this.getCandidate(session, reader))
				.filter(candidate => candidate !== undefined)
				.sort((a, b) => b.session.updatedAt.read(reader).getTime() - a.session.updatedAt.read(reader).getTime())
				.slice(0, MAX_CANDIDATES);
		});

		this.decisions = derived(this, reader => {
			const answers = this._answers.read(reader);
			const needsYou = needsYouEnabled.read(reader);
			const priorities = prioritiesEnabled.read(reader);
			const result = new Map<string, ISessionInboxDecision>();
			for (const { session, canNeedYou } of candidates.read(reader)) {
				// A changed question keeps the previous answer until the new one arrives, so rows don't jump twice.
				const answer = answers.get(session.sessionId);
				if (answer && answer.activity === getSessionInboxActivity(session, reader)) {
					result.set(session.sessionId, {
						needsYou: needsYou && canNeedYou && answer.needsYou,
						...(priorities && answer.focusArea !== undefined ? { focusArea: answer.focusArea } : {}),
					});
				}
			}
			return result;
		});

		this._register(autorun(reader => {
			if (available.read(reader)) {
				this.watchInboxFile(reader);
			} else {
				this._focusAreas.set(undefined, undefined);
			}
		}));

		// Turning a question on can be what makes decisions available, so don't wait out an earlier failure.
		this._register(autorun(reader => {
			needsYouEnabled.read(reader);
			prioritiesEnabled.read(reader);
			this._resume.clear();
			this._paused.set(false, undefined);
		}));

		// A session that could be asked about is where the arms differ: only the treatment asks.
		this._register(autorun(reader => {
			const current = candidates.read(reader);
			if (current.some(candidate => candidate.canNeedYou)) {
				logUnconfiguredSettingExperimentTrigger(telemetryService, configurationService, SESSIONS_LIST_INBOX_NEEDS_YOU_SETTING);
			}
			if (current.length && this._focusAreas.read(reader)?.areas.length) {
				logUnconfiguredSettingExperimentTrigger(telemetryService, configurationService, SESSIONS_LIST_INBOX_PRIORITIES_SETTING);
			}
		}));

		this._register(autorun(reader => {
			if (this._asking.read(reader) !== undefined || this._paused.read(reader)) {
				return;
			}
			const focus = this._focusAreas.read(reader);
			if (!focus) {
				return;
			}
			const askNeedsYou = needsYouEnabled.read(reader);
			const areas = prioritiesEnabled.read(reader) ? focus.areas : [];
			const answers = this._answers.read(reader);
			for (const { session, canNeedYou } of candidates.read(reader)) {
				const questions: IInboxDecisionQuestions = { needsYou: askNeedsYou && canNeedYou, areas };
				if (!questions.needsYou && !areas.length) {
					continue;
				}
				const activity = getSessionInboxActivity(session, reader);
				const answer = answers.get(session.sessionId);
				if (!answer || answer.activity !== activity || (questions.needsYou && !answer.askedNeedsYou) || (areas.length && answer.areas !== focus.key)) {
					void this.ask(session, activity, questions, areas.length ? focus.key : '');
					return;
				}
			}
		}));
	}

	/** An untriaged session that isn't working, whose last message is settled enough to ask about. */
	private getCandidate(session: ISession, reader: IReader): ICandidate | undefined {
		const status = session.status.read(reader);
		if (session.isArchived.read(reader) || (status !== SessionStatus.Completed && status !== SessionStatus.NeedsInput && status !== SessionStatus.Error)
			|| this.sessionsListModelService.getInboxState(session, reader)) {
			return undefined;
		}
		const attention = this.sessionAttentionService.sessionAttention.read(reader).get(session.sessionId);
		if (attention?.isHistoricalCompletion) {
			return undefined;
		}
		return { session, canNeedYou: status === SessionStatus.Completed && getSessionInboxPriority(session, attention, reader) === InboxNotificationPriority.Later };
	}

	private async ask(session: ISession, activity: string, questions: IInboxDecisionQuestions, areas: string): Promise<void> {
		this._asking.set(session.sessionId, undefined);
		const asked = { activity, askedNeedsYou: questions.needsYou, areas };
		try {
			const lastMessage = await this.readLastMessage(session);
			const request = lastMessage ? buildInboxDecisionsRequest({ title: session.title.get(), lastMessage }, questions) : undefined;
			if (!request) {
				this.setAnswer(session.sessionId, { ...asked, needsYou: false });
				return;
			}
			const result = await this.agentHostService.askDecisions!(request, this._token);
			this.setAnswer(session.sessionId, { ...asked, ...readInboxDecision(result, questions.areas) });
		} catch (error) {
			if (this._store.isDisposed || isCancellationError(error)) {
				return;
			}
			const data = agentDecisionErrorData(error);
			if (data?.kind === 'invalidRequest' || data?.kind === 'tooLarge') {
				// Asking again about the same session would fail the same way.
				this.setAnswer(session.sessionId, { ...asked, needsYou: false });
				return;
			}
			const retryMs = Math.max(MIN_RETRY_MS, data?.retryAfterMs ?? DEFAULT_RETRY_MS);
			this.logService.trace(`[SessionInboxDecisions] Pausing for ${retryMs}ms: ${data?.kind ?? (error instanceof Error ? error.message : String(error))}`);
			this._paused.set(true, undefined);
			this._resume.value = disposableTimeout(() => this._paused.set(false, undefined), retryMs);
		} finally {
			if (!this._store.isDisposed) {
				this._asking.set(undefined, undefined);
			}
		}
	}

	private async readLastMessage(session: ISession): Promise<string | undefined> {
		const resource = session.mainChat.get().resource;
		const loaded = this.chatService.getSession(resource);
		if (loaded) {
			return getLastMessage(loaded);
		}
		const reference = await this.chatService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, this._token, 'SessionInboxDecisionsService');
		try {
			return reference && getLastMessage(reference.object);
		} finally {
			reference?.dispose();
		}
	}

	/** Reads `~/.copilot/inbox.md` now and whenever it changes, until the reader's store is disposed. */
	private watchInboxFile(reader: IReaderWithStore): void {
		const store = reader.store.add(new DisposableStore());
		const token = cancelOnDispose(store);
		void (async () => {
			let home: URI | undefined;
			try {
				home = await this.pathService.userHome();
			} catch (error) {
				this.logService.trace(`[SessionInboxDecisions] Could not resolve the user home: ${error instanceof Error ? error.message : String(error)}`);
			}
			if (token.isCancellationRequested) {
				return;
			}
			if (!home) {
				this._focusAreas.set({ areas: [], key: '' }, undefined);
				return;
			}
			const file = joinPath(home, '.copilot', INBOX_FILE_NAME);
			const watcher = store.add(this.fileService.createWatcher(dirname(file), { recursive: false, excludes: [] }));
			store.add(watcher.onDidChange(event => {
				if (event.affects(file)) {
					void this.readFocusAreas(file, token);
				}
			}));
			await this.readFocusAreas(file, token);
		})();
	}

	private async readFocusAreas(file: URI, token: CancellationToken): Promise<void> {
		let text = '';
		try {
			text = (await this.fileService.readFile(file, { limits: { size: INBOX_FILE_MAX_BYTES } }, token)).value.toString();
		} catch (error) {
			if (toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
				this.logService.trace(`[SessionInboxDecisions] Could not read ${file.toString()}: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		if (token.isCancellationRequested) {
			return;
		}
		const areas = parseInboxFocusAreas(text);
		const key = areas.length ? hash(JSON.stringify(areas)).toString(16) : '';
		if (key !== this._focusAreas.get()?.key) {
			this._focusAreas.set({ areas, key }, undefined);
		}
	}

	private setAnswer(sessionId: string, answer: IStoredAnswer): void {
		const answers = new Map(this._answers.get());
		answers.delete(sessionId);
		answers.set(sessionId, answer);
		for (const key of answers.keys()) {
			if (answers.size <= MAX_STORED_ANSWERS) {
				break;
			}
			answers.delete(key);
		}
		this._answers.set(answers, undefined);
		this.storageService.store(ANSWERS_STORAGE_KEY, JSON.stringify([...answers]), StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	private loadAnswers(): ReadonlyMap<string, IStoredAnswer> {
		try {
			const stored: unknown = JSON.parse(this.storageService.get(ANSWERS_STORAGE_KEY, StorageScope.PROFILE, '[]'));
			return new Map(Array.isArray(stored) ? stored.filter(isStoredAnswerEntry) : []);
		} catch {
			return new Map();
		}
	}
}

function getLastMessage(model: IChatModel): string | undefined {
	return model.getRequests().at(-1)?.response?.response.getFinalResponse().trim() || undefined;
}

function isStoredAnswerEntry(entry: unknown): entry is [string, IStoredAnswer] {
	if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string') {
		return false;
	}
	const answer = entry[1] as Partial<IStoredAnswer> | null;
	return typeof answer === 'object' && answer !== null && typeof answer.activity === 'string' && typeof answer.askedNeedsYou === 'boolean' && typeof answer.areas === 'string'
		&& typeof answer.needsYou === 'boolean' && (answer.focusArea === undefined || typeof answer.focusArea === 'string');
}

registerSingleton(ISessionInboxDecisionsService, SessionInboxDecisionsService, InstantiationType.Delayed);

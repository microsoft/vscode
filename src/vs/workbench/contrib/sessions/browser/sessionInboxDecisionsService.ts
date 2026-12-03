/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout, raceCancellationError } from '../../../../base/common/async.js';
import { cancelOnDispose, CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { hash } from '../../../../base/common/hash.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, IReader, IReaderWithStore, observableFromEvent, observableSignal, observableSignalFromEvent, observableValue } from '../../../../base/common/observable.js';
import { dirname } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { agentDecisionErrorData } from '../../../../platform/agentHost/common/agentDecisions.js';
import { IAgentHostService } from '../../../../platform/agentHost/common/agentService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { logUnconfiguredSettingExperimentTrigger } from '../../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IChatEntitlementService } from '../../../services/chat/common/chatEntitlementService.js';
import { ICopilotHomeService } from '../../../services/environment/common/copilotHomeService.js';
import { ISession, SessionStatus } from '../../../services/sessions/common/session.js';
import { IChatService } from '../../chat/common/chatService/chatService.js';
import { ChatAgentLocation } from '../../chat/common/constants.js';
import { IChatModel } from '../../chat/common/model/chatModel.js';
import { ISessionAttentionService, InboxNotificationPriority } from '../common/sessionAttentionService.js';
import { SESSIONS_LIST_INBOX_ENABLED_SETTING, SESSIONS_LIST_NEEDS_YOU_SETTING, SESSIONS_LIST_INBOX_PRIORITIES_SETTING } from '../common/sessionConfig.js';
import { getSessionInboxActivity, getSessionInboxPriority, isSameSessionInboxActivity } from '../common/sessionInbox.js';
import { buildInboxDecisionsRequest, getInboxPrioritiesFile, IInboxDecisionQuestions, IInboxFocusArea, ISessionInboxDecision, ISessionInboxDecisionsService, parseInboxFocusAreas, readInboxDecision } from '../common/sessionInboxDecisions.js';
import { ISessionsManagementService } from '../common/sessionsManagement.js';
import { ISessionsListModelService } from './sessionsListModelService.js';

const ANSWERS_STORAGE_KEY = 'sessions.inboxDecisions.answers';
const MAX_STORED_ANSWERS = 200;
/** Only the most recently updated sessions are asked about, so a long history doesn't load every chat. */
/** The most recently updated sessions each question asks about, so a long list doesn't spend many requests. */
const MAX_ASKED_PER_QUESTION = 30;
const DEFAULT_RETRY_MS = 5 * 60_000;
/** How long a session whose chat history could not load waits before it is asked about again; others are asked meanwhile. */
const HISTORY_RETRY_MS = 60_000;
/** How long to wait for a session's chat history or a decision: one that never comes would stop every other session being asked. */
const HISTORY_LOAD_TIMEOUT_MS = 15_000;
const DECISIONS_TIMEOUT_MS = 60_000;
const MIN_RETRY_MS = 1_000;
const PRIORITIES_HINT_DISMISSED_STORAGE_KEY = 'sessions.inboxDecisions.prioritiesHintDismissed';
const INBOX_FILE_MAX_BYTES = 32 * 1024;

interface IStoredAnswer extends ISessionInboxDecision {
	/** The session's Inbox activity when it was last asked whether it needs the user; a different activity needs a new answer. */
	readonly activity: string;
	/** Whether it was asked if the session needs the user at {@link activity}. */
	readonly askedNeedsYou: boolean;
	/** Identifies the `inbox.md` priorities it was asked about; empty when it wasn't. */
	readonly areas: string;
	/**
	 * The session's title when it was asked about priorities. A session's topic rarely changes as it works, so a match
	 * holds until its title or the priorities change, rather than on every activity of a working session.
	 */
	readonly focusTitle?: string;
}

interface IFocusAreas {
	readonly areas: readonly IInboxFocusArea[];
	readonly key: string;
}

interface ICandidate {
	readonly session: ISession;
	/** Finished and untriaged without a notification, so only its last message can tell whether it needs the user. */
	readonly canNeedYou: boolean;
}

/**
 * Asks the local Agent Host's decision model about sessions, one at a time, and remembers each answer. Each question has
 * its own experiment-controlled setting: whether a finished session without a notification needs the user, in any
 * grouping of the sessions list, until its activity changes; and, with Inbox, which of the user's `inbox.md` priorities a
 * session in any Inbox section matches, until its title or the priorities change. A failure pauses asking for as long as
 * the service asks, so a user without decisions doesn't send a request per session.
 */
export class SessionInboxDecisionsService extends Disposable implements ISessionInboxDecisionsService {
	declare readonly _serviceBrand: undefined;

	readonly decisions: IObservable<ReadonlyMap<string, ISessionInboxDecision>>;
	readonly hasPriorities: IObservable<boolean | undefined>;
	readonly prioritiesHintDismissed: IObservable<boolean>;

	private readonly _answers = observableValue<ReadonlyMap<string, IStoredAnswer>>(this, new Map());
	/** Undefined until `inbox.md` has been read, so sessions are not asked about twice at startup. */
	private readonly _focusAreas = observableValue<IFocusAreas | undefined>(this, undefined);
	private readonly _asking = observableValue<string | undefined>(this, undefined);
	private readonly _paused = observableValue(this, false);
	private readonly _resume = this._register(new MutableDisposable());
	/** When each session whose chat history could not load may be asked about again. */
	private readonly _historyRetries = observableValue<ReadonlyMap<string, number>>(this, new Map());
	private readonly _historyRetryTimers = this._register(new DisposableStore());
	private readonly _running = this._register(new DisposableStore());
	private readonly _historyRetryDue = observableSignal(this);
	private readonly _token = cancelOnDispose(this._store);

	constructor(
		@IAgentHostService private readonly agentHostService: IAgentHostService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@ISessionAttentionService private readonly sessionAttentionService: ISessionAttentionService,
		@ISessionsListModelService private readonly sessionsListModelService: ISessionsListModelService,
		@IChatService private readonly chatService: IChatService,
		@IFileService private readonly fileService: IFileService,
		@ICopilotHomeService private readonly copilotHomeService: ICopilotHomeService,
		@IStorageService private readonly storageService: IStorageService,
		@ILogService private readonly logService: ILogService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IChatEntitlementService chatEntitlementService: IChatEntitlementService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();
		this._answers.set(this.loadAnswers(), undefined);
		// Another window of the profile stored answers: take them, so this window doesn't ask about the same sessions again.
		this._register(this.storageService.onDidChangeValue(StorageScope.PROFILE, ANSWERS_STORAGE_KEY, this._store)(event => {
			if (event.external) {
				this._answers.set(new Map([...this._answers.get(), ...this.loadAnswers()]), undefined);
			}
		}));
		this.hasPriorities = derived(this, reader => {
			const focus = this._focusAreas.read(reader);
			return focus && focus.areas.length > 0;
		});
		this.prioritiesHintDismissed = observableFromEvent(this,
			this.storageService.onDidChangeValue(StorageScope.PROFILE, PRIORITIES_HINT_DISMISSED_STORAGE_KEY, this._store),
			() => this.storageService.getBoolean(PRIORITIES_HINT_DISMISSED_STORAGE_KEY, StorageScope.PROFILE, false));
		const inboxEnabled = observableConfigValue(SESSIONS_LIST_INBOX_ENABLED_SETTING, false, configurationService);
		const needsYouEnabled = observableConfigValue(SESSIONS_LIST_NEEDS_YOU_SETTING, false, configurationService);
		const prioritiesEnabled = observableConfigValue(SESSIONS_LIST_INBOX_PRIORITIES_SETTING, false, configurationService);
		// Independent of the experiment settings, so their triggers fire the same way in every arm. Whether a session needs the
		// user shows in any grouping of the list; priorities only order Inbox.
		const available = derived(this, reader => !chatEntitlementService.sentimentObs.read(reader).hidden && !!this.agentHostService.askDecisions);
		const inboxAvailable = derived(this, reader => available.read(reader) && inboxEnabled.read(reader));
		const sessionsChanged = observableSignalFromEvent(this, this.sessionsManagementService.onDidChangeSessions);
		const candidates = derived(this, reader => {
			if (!available.read(reader)) {
				return [];
			}
			sessionsChanged.read(reader);
			const inbox = inboxAvailable.read(reader);
			return this.sessionsManagementService.getSessions()
				.map(session => this.getCandidate(session, reader))
				.filter((candidate): candidate is ICandidate => candidate !== undefined && (inbox || candidate.canNeedYou))
				.sort((a, b) => b.session.updatedAt.read(reader).getTime() - a.session.updatedAt.read(reader).getTime());
		});
		// Each question is asked only about its own most recent sessions, so sessions that only priorities apply to don't
		// crowd out ones that may need the user. Answers already given still show for every candidate.
		const asked = derived(this, reader => {
			const current = candidates.read(reader);
			return {
				needsYou: new Set(current.filter(candidate => candidate.canNeedYou).slice(0, MAX_ASKED_PER_QUESTION).map(candidate => candidate.session.sessionId)),
				priorities: new Set(inboxAvailable.read(reader) ? current.slice(0, MAX_ASKED_PER_QUESTION).map(candidate => candidate.session.sessionId) : []),
			};
		});

		this.decisions = derived(this, reader => {
			const answers = this._answers.read(reader);
			const needsYou = needsYouEnabled.read(reader);
			// A match counts only while its priority is still listed, so removing one from inbox.md takes effect at once.
			const listed = prioritiesEnabled.read(reader) ? new Set(this._focusAreas.read(reader)?.areas.map(area => area.name)) : new Set<string>();
			const result = new Map<string, ISessionInboxDecision>();
			for (const { session, canNeedYou } of candidates.read(reader)) {
				// A changed question keeps the previous answer until the new one arrives, so rows don't jump twice.
				const answer = answers.get(session.sessionId);
				if (!answer) {
					continue;
				}
				result.set(session.sessionId, {
					needsYou: needsYou && canNeedYou && answer.needsYou && isSameSessionInboxActivity(answer.activity, getSessionInboxActivity(session, reader)),
					...(answer.focusArea !== undefined && listed.has(answer.focusArea) ? { focusArea: answer.focusArea } : {}),
				});
			}
			return result;
		});

		this._register(autorun(reader => {
			if (inboxAvailable.read(reader)) {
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

		// A session that could be asked about is where the arms differ: only the treatment asks. The priorities trigger doesn't
		// wait for the user to write priorities, because the treatment invites them to.
		this._register(autorun(reader => {
			const current = candidates.read(reader);
			if (current.some(candidate => candidate.canNeedYou)) {
				logUnconfiguredSettingExperimentTrigger(telemetryService, configurationService, SESSIONS_LIST_NEEDS_YOU_SETTING);
			}
			if (current.length && inboxAvailable.read(reader)) {
				logUnconfiguredSettingExperimentTrigger(telemetryService, configurationService, SESSIONS_LIST_INBOX_PRIORITIES_SETTING);
			}
		}));

		this._register(autorun(reader => {
			if (this._asking.read(reader) !== undefined || this._paused.read(reader)) {
				return;
			}
			const inbox = inboxAvailable.read(reader);
			// In Inbox, wait for inbox.md, so sessions are not asked about twice at startup.
			const focus = inbox ? this._focusAreas.read(reader) : { areas: [], key: '' };
			if (!focus) {
				return;
			}
			const askNeedsYou = needsYouEnabled.read(reader);
			const areas = inbox && prioritiesEnabled.read(reader) ? focus.areas : [];
			const answers = this._answers.read(reader);
			this._historyRetryDue.read(reader);
			const historyRetries = this._historyRetries.read(reader);
			const now = Date.now();
			const pools = asked.read(reader);
			for (const { session, canNeedYou } of candidates.read(reader)) {
				const askNeedsYouHere = askNeedsYou && canNeedYou && pools.needsYou.has(session.sessionId);
				const askPrioritiesHere = pools.priorities.has(session.sessionId);
				if ((!askNeedsYouHere && !askPrioritiesHere) || (historyRetries.get(session.sessionId) ?? 0) > now) {
					continue;
				}
				const activity = getSessionInboxActivity(session, reader);
				const title = session.title.read(reader);
				const answer = answers.get(session.sessionId);
				// Ask only what the stored answer doesn't cover yet.
				const questions: IInboxDecisionQuestions = {
					needsYou: askNeedsYouHere && !(answer?.askedNeedsYou && isSameSessionInboxActivity(answer.activity, activity)),
					areas: askPrioritiesHere && areas.length && !(answer && answer.areas === focus.key && answer.focusTitle === title) ? areas : [],
				};
				if (questions.needsYou || questions.areas.length) {
					void this.ask(session, activity, title, questions, focus.key);
					return;
				}
			}
		}));
	}

	/**
	 * A session that any Inbox section lists, so its priorities can order it there, working and triaged ones included. Only a
	 * finished, untriaged one can need the user.
	 */
	private getCandidate(session: ISession, reader: IReader): ICandidate | undefined {
		const status = session.status.read(reader);
		if (session.isArchived.read(reader) || status === SessionStatus.Untitled) {
			return undefined;
		}
		const attention = this.sessionAttentionService.sessionAttention.read(reader).get(session.sessionId);
		const state = this.sessionsListModelService.getInboxState(session, reader);
		// Only sessions that Inbox itself treats as old completions; a recently changed unread one, or one returned to
		// Inbox, is listed and can be asked about.
		if (state?.kind === 'done' && state.isHistoricalCompletion) {
			return undefined;
		}
		return { session, canNeedYou: !state && status === SessionStatus.Completed && getSessionInboxPriority(session, attention, reader) === InboxNotificationPriority.Later };
	}

	private async ask(session: ISession, activity: string, title: string, questions: IInboxDecisionQuestions, areasKey: string): Promise<void> {
		this._asking.set(session.sessionId, undefined);
		// Keeps what the stored answer has for the question that isn't asked.
		const previous = this._answers.get().get(session.sessionId);
		const record = (needsYou: boolean, focusArea: string | undefined) => this.setAnswer(session.sessionId, {
			...(questions.needsYou ? { activity, askedNeedsYou: true, needsYou } : { activity: previous?.activity ?? '', askedNeedsYou: previous?.askedNeedsYou ?? false, needsYou: previous?.needsYou ?? false }),
			...(questions.areas.length ? { areas: areasKey, focusTitle: title, ...(focusArea !== undefined ? { focusArea } : {}) }
				: { areas: previous?.areas ?? '', ...(previous?.focusTitle !== undefined ? { focusTitle: previous.focusTitle } : {}), ...(previous?.focusArea !== undefined ? { focusArea: previous.focusArea } : {}) }),
		});
		try {
			let lastMessage: string | undefined;
			try {
				lastMessage = await this.readLastMessage(session);
			} catch (error) {
				if (!this._store.isDisposed && !isCancellationError(error)) {
					this.retryHistoryLater(session.sessionId, error);
				}
				return;
			}
			this.clearHistoryRetry(session.sessionId);
			// Without a last message, such as a working session's first turn, its title can still match a priority.
			const request = buildInboxDecisionsRequest({ title, lastMessage: lastMessage ?? '' }, { needsYou: questions.needsYou && !!lastMessage, areas: questions.areas });
			if (!request) {
				record(false, undefined);
				return;
			}
			const result = readInboxDecision(await this.runWithTimeout(token => this.agentHostService.askDecisions!(request, token), DECISIONS_TIMEOUT_MS, 'deciding'), questions.areas);
			record(result.needsYou, result.focusArea);
		} catch (error) {
			if (this._store.isDisposed || isCancellationError(error)) {
				return;
			}
			const data = agentDecisionErrorData(error);
			if (data?.kind === 'invalidRequest' || data?.kind === 'tooLarge') {
				// Asking again about the same session would fail the same way.
				record(false, undefined);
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
		const reference = await this.runWithTimeout(token => this.chatService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, token, 'SessionInboxDecisionsService'), HISTORY_LOAD_TIMEOUT_MS, 'loading chat history', late => late?.dispose());
		if (!reference) {
			throw new Error(`No chat history for ${resource.toString()}`);
		}
		try {
			return getLastMessage(reference.object);
		} finally {
			reference.dispose();
		}
	}

	/**
	 * Runs a call that can stop answering, giving up after {@link timeoutMs} with an error that pauses or skips like any other.
	 * {@link onLate} gets a value that arrives after giving up, such as a reference to release.
	 */
	private async runWithTimeout<T>(run: (token: CancellationToken) => Promise<T>, timeoutMs: number, what: string, onLate?: (value: T) => void): Promise<T> {
		const cts = new CancellationTokenSource(this._token);
		// Cancels, rather than only disposes, so a call still running when the service is disposed lets go of the token.
		const running = this._running.add(toDisposable(() => cts.dispose(true)));
		const timeout = this._running.add(disposableTimeout(() => cts.cancel(), timeoutMs));
		const promise = run(cts.token);
		try {
			return await raceCancellationError(promise, cts.token);
		} catch (error) {
			if (!isCancellationError(error) || !cts.token.isCancellationRequested) {
				throw error;
			}
			if (onLate) {
				promise.then(onLate, () => { });
			}
			throw this._token.isCancellationRequested ? error : new Error(`Timed out ${what} after ${timeoutMs}ms`);
		} finally {
			this._running.delete(timeout);
			this._running.delete(running);
		}
	}

	/** Skips a session whose chat history could not load for a while, without holding up the others. */
	private retryHistoryLater(sessionId: string, error: unknown): void {
		this.logService.trace(`[SessionInboxDecisions] Retrying ${sessionId} in ${HISTORY_RETRY_MS}ms: ${error instanceof Error ? error.message : String(error)}`);
		this._historyRetries.set(new Map([...this._historyRetries.get(), [sessionId, Date.now() + HISTORY_RETRY_MS]]), undefined);
		// Passing the store removes each timer from it once it fires.
		disposableTimeout(() => this._historyRetryDue.trigger(undefined), HISTORY_RETRY_MS, this._historyRetryTimers);
	}

	private clearHistoryRetry(sessionId: string): void {
		if (this._historyRetries.get().has(sessionId)) {
			const retries = new Map(this._historyRetries.get());
			retries.delete(sessionId);
			this._historyRetries.set(retries, undefined);
		}
	}

	/** Reads the user's `inbox.md` now and whenever it changes, until the reader's store is disposed. */
	private watchInboxFile(reader: IReaderWithStore): void {
		const store = reader.store.add(new DisposableStore());
		const token = cancelOnDispose(store);
		const file = getInboxPrioritiesFile(this.copilotHomeService.home);
		const watcher = store.add(this.fileService.createWatcher(dirname(file), { recursive: false, excludes: [] }));
		store.add(watcher.onDidChange(event => {
			if (event.affects(file)) {
				void this.readFocusAreas(file, token);
			}
		}));
		void this.readFocusAreas(file, token);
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

	dismissPrioritiesHint(): void {
		this.storageService.store(PRIORITIES_HINT_DISMISSED_STORAGE_KEY, true, StorageScope.PROFILE, StorageTarget.USER);
	}

	private setAnswer(sessionId: string, answer: IStoredAnswer): void {
		// Keeps what other windows of the profile stored since this one last read them.
		const answers = new Map([...this.loadAnswers(), ...this._answers.get()]);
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
		&& typeof answer.needsYou === 'boolean' && (answer.focusArea === undefined || typeof answer.focusArea === 'string')
		&& (answer.focusTitle === undefined || typeof answer.focusTitle === 'string');
}

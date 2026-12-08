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
import { generateUuid } from '../../../../base/common/uuid.js';
import { agentDecisionErrorData } from '../../../../platform/agentHost/common/agentDecisions.js';
import { IAgentHostService } from '../../../../platform/agentHost/common/agentService.js';
import { decisionsGateCooldownMs } from '../../../../platform/agentHost/common/decisionsGate.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { logUnconfiguredSettingExperimentTrigger } from '../../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../services/chat/common/chatEntitlementService.js';
import { ICopilotHomeService } from '../../../services/environment/common/copilotHomeService.js';
import { IUserDataProfileService } from '../../../services/userDataProfile/common/userDataProfile.js';
import { IFocusedSessionHostService } from '../../../services/sessions/browser/sessionHost.js';
import { IChat, ISession, SessionStatus } from '../../../services/sessions/common/session.js';
import { IChatService } from '../../chat/common/chatService/chatService.js';
import { ChatAgentLocation } from '../../chat/common/constants.js';
import { IChatModel } from '../../chat/common/model/chatModel.js';
import { ISessionAttentionService, InboxNotificationPriority } from '../common/sessionAttentionService.js';
import { SESSIONS_LIST_INBOX_ENABLED_SETTING, SESSIONS_LIST_NEEDS_YOU_SETTING, SESSIONS_LIST_INBOX_PRIORITIES_SETTING } from '../common/sessionConfig.js';
import { getSessionInboxActivity, getSessionInboxPriority, isSameSessionInboxActivity } from '../common/sessionInbox.js';
import { buildInboxDecisionsRequest, getInboxPrioritiesFile, IInboxDecisionQuestions, IInboxFocusArea, ISessionInboxDecision, ISessionInboxDecisionsService, parseInboxFocusAreas, readInboxDecision } from '../common/sessionInboxDecisions.js';
import { ISessionsManagementService } from '../common/sessionsManagement.js';
import { ISessionsListModelService } from './sessionsListModelService.js';

const LEGACY_ANSWERS_STORAGE_KEY = 'sessions.inboxDecisions.answers';
const ANSWERS_STORAGE_KEY_PREFIX = 'sessions.inboxDecisions.answers.';
const CLAIM_STORAGE_KEY_PREFIX = 'sessions.inboxDecisions.claims.';
const MAX_STORED_ANSWERS = 200;
/** The focused session and most recently updated sessions each question asks about. */
const MAX_ASKED_PER_QUESTION = 30;
const DEFAULT_RETRY_MS = 5 * 60_000;
/** How long a session whose chat history could not load waits before it is asked about again; others are asked meanwhile. */
const HISTORY_RETRY_MS = 60_000;
/** How long to wait for a session's chat history or a decision: one that never comes would stop every other session being asked. */
const HISTORY_LOAD_TIMEOUT_MS = 15_000;
const DECISIONS_TIMEOUT_MS = 60_000;
/** Time a claim keeps for storing the answer once the decision arrives. */
const CLAIM_STORE_MARGIN_MS = 15_000;
const CLAIM_TIMEOUT_MS = HISTORY_LOAD_TIMEOUT_MS + DECISIONS_TIMEOUT_MS + CLAIM_STORE_MARGIN_MS;
const MIN_RETRY_MS = 1_000;
const PRIORITIES_HINT_DISMISSED_STORAGE_KEY = 'sessions.inboxDecisions.prioritiesHintDismissed';
const INBOX_FILE_MAX_BYTES = 32 * 1024;
const NEEDS_YOU_QUESTION_VERSION = 1;

interface IStoredAnswer extends ISessionInboxDecision {
	/** The session's Inbox activity when it was last asked whether it needs the user; a different activity needs a new answer. */
	readonly activity: string;
	/** Whether it was asked if the session needs the user at {@link activity}. */
	readonly askedNeedsYou: boolean;
	/** Invalidates answers from before the question was restricted to the response's ending. */
	readonly needsYouQuestionVersion?: number;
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

interface IStoredClaim {
	readonly windowId: string;
	readonly expiresAt: number;
}

interface ICandidate {
	readonly session: ISession;
	/** Finished, untriaged and unread without a notification, so only its last message can tell whether it needs the user. */
	readonly canNeedYou: boolean;
}

/**
 * Asks the local Agent Host's decision model about sessions, one at a time, and remembers each answer. Each question has
 * its own experiment-controlled setting: whether a finished, unread session without a notification needs the user, in
 * any grouping of the sessions list, until its activity changes or the user reads it; and, with Inbox, which of the
 * user's `inbox.md` priorities a session in any Inbox section matches, until its title or the priorities change. A
 * failure pauses asking for as long as the service asks, so a user without decisions doesn't send a request per session.
 * Nothing is asked while signed out, and windows of a profile claim a session in storage while asking about it, so they
 * don't ask about it at the same time.
 */
export class SessionInboxDecisionsService extends Disposable implements ISessionInboxDecisionsService {
	declare readonly _serviceBrand: undefined;

	readonly decisions: IObservable<ReadonlyMap<string, ISessionInboxDecision>>;
	readonly hasPriorities: IObservable<boolean | undefined>;
	readonly prioritiesHintDismissed: IObservable<boolean>;

	private readonly _answers = observableValue<ReadonlyMap<string, IStoredAnswer>>(this, new Map());
	private readonly _answersReady = observableValue(this, false);
	private readonly _answerSyncPending = observableValue(this, false);
	private readonly _windowId = generateUuid();
	private readonly _claims = observableValue<ReadonlyMap<string, IStoredClaim>>(this, new Map());
	/** Undefined until `inbox.md` has been read, so sessions are not asked about twice at startup. */
	private readonly _focusAreas = observableValue<IFocusAreas | undefined>(this, undefined);
	private readonly _asking = observableValue<string | undefined>(this, undefined);
	private readonly _paused = observableValue(this, false);
	private readonly _resume = this._register(new MutableDisposable());
	/** When each session whose chat history could not load may be asked about again. */
	private readonly _historyRetries = observableValue<ReadonlyMap<string, number>>(this, new Map());
	private readonly _historyRetryTimers = this._register(new DisposableStore());
	private readonly _answerInitializationRetry = this._register(new MutableDisposable());
	private readonly _answerSyncRetry = this._register(new MutableDisposable());
	private readonly _claimCleanupRetry = this._register(new MutableDisposable());
	private readonly _running = this._register(new DisposableStore());
	private readonly _historyRetryDue = observableSignal(this);
	private readonly _token = cancelOnDispose(this._store);
	/** Which questions may be asked now; read again after loading a session's history, as they can change meanwhile. */
	private readonly _needsYouEnabled: IObservable<boolean>;
	private readonly _prioritiesAvailable: IObservable<boolean>;
	private readonly _available: IObservable<boolean>;
	private readonly _ready: IObservable<boolean>;
	/** Increments with each read of `inbox.md`, so a slower, older read doesn't replace a newer one. */
	private _focusAreasRead = 0;
	private _sharedStateReadId = 0;
	private _answersReadId = 0;

	constructor(
		@IAgentHostService private readonly agentHostService: IAgentHostService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@IFocusedSessionHostService focusedSessionHostService: IFocusedSessionHostService,
		@ISessionAttentionService private readonly sessionAttentionService: ISessionAttentionService,
		@ISessionsListModelService private readonly sessionsListModelService: ISessionsListModelService,
		@IChatService private readonly chatService: IChatService,
		@IFileService private readonly fileService: IFileService,
		@ICopilotHomeService private readonly copilotHomeService: ICopilotHomeService,
		@IStorageService private readonly storageService: IStorageService,
		@IUserDataProfileService private readonly userDataProfileService: IUserDataProfileService,
		@ILogService private readonly logService: ILogService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IChatEntitlementService chatEntitlementService: IChatEntitlementService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();
		this._answers.set(this.loadAnswers(), undefined);
		this._claims.set(this.loadClaims(), undefined);
		this._register(this.storageService.onDidChangeValue(StorageScope.APPLICATION_SHARED, undefined, this._store)(event => {
			if (event.key === this.getAnswersStorageKey()) {
				void this.refreshSharedAnswers();
			} else if (event.key === this.getClaimsStorageKey()) {
				if (event.external) {
					this.refreshAnswersBeforeClaimChanges();
				} else {
					this._claims.set(this.loadClaims(), undefined);
				}
			}
		}));
		this._register(this.userDataProfileService.onDidChangeCurrentProfile(e => {
			// Renaming the profile or changing its settings keeps its id, and so its answers and claims.
			if (e.previous.id === e.profile.id) {
				return;
			}
			this._answersReady.set(false, undefined);
			this._answerSyncPending.set(false, undefined);
			this._answersReadId++;
			// Profile storage switches asynchronously, so it can still hold the previous profile's legacy answers.
			this._answers.set(new Map(), undefined);
			this._claims.set(this.loadClaims(), undefined);
			void this.initializeAnswers(false);
		}));
		void this.initializeAnswers(true);
		// Removes expired claims left by windows that closed or crashed while asking.
		this._register(autorun(reader => {
			const claims = this._claims.read(reader);
			if (claims.size) {
				const expiresAt = Math.min(...Array.from(claims.values(), claim => claim.expiresAt));
				reader.store.add(disposableTimeout(() => this.cleanUpExpiredClaims(), Math.max(0, expiresAt - Date.now())));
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
		const needsYouEnabled = this._needsYouEnabled = observableConfigValue(SESSIONS_LIST_NEEDS_YOU_SETTING, false, configurationService);
		const prioritiesEnabled = observableConfigValue(SESSIONS_LIST_INBOX_PRIORITIES_SETTING, false, configurationService);
		// Independent of the experiment settings, so their triggers fire the same way in every arm. Whether a session needs the
		// user shows in any grouping of the list; priorities only order Inbox.
		const available = this._available = derived(this, reader => !chatEntitlementService.sentimentObs.read(reader).hidden && !!this.agentHostService.askDecisions);
		const inboxAvailable = derived(this, reader => available.read(reader) && inboxEnabled.read(reader));
		this._prioritiesAvailable = derived(this, reader => inboxAvailable.read(reader) && prioritiesEnabled.read(reader));
		// Asking before the host has connected and signed in fails, which would pause both questions; wait until it has. A
		// signed-in account whose plan is not resolved yet can still ask, as the host authenticates with its token.
		const ready = this._ready = derived(this, reader => this._answersReady.read(reader)
			&& chatEntitlementService.entitlementObs.read(reader) !== ChatEntitlement.Unknown
			&& this.agentHostService.initializeResult.read(reader) !== undefined && !this.agentHostService.authenticationPending.read(reader));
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
		const orderedCandidates = derived(this, reader => {
			const current = candidates.read(reader);
			const activeId = focusedSessionHostService.focusedHost.read(reader).session.read(reader)?.sessionId;
			const activeIndex = current.findIndex(candidate => candidate.session.sessionId === activeId);
			return activeIndex > 0 ? [current[activeIndex], ...current.slice(0, activeIndex), ...current.slice(activeIndex + 1)] : current;
		});
		// Each question has its own capped pool, so sessions that only priorities apply to don't crowd out ones that may
		// need the user. Answers already given still show for every candidate.
		const asked = derived(this, reader => {
			const current = orderedCandidates.read(reader);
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

		// Without Inbox, nothing else tracks notifications, which tell whether a finished session already asks for the user.
		this._register(autorun(reader => {
			if (available.read(reader) && needsYouEnabled.read(reader)) {
				reader.store.add(this.sessionAttentionService.acquireSessionAttention());
			}
		}));

		this._register(autorun(reader => {
			if (inboxAvailable.read(reader)) {
				this.watchInboxFile(reader);
			} else {
				this._focusAreas.set(undefined, undefined);
			}
		}));

		// Turning a question on, or the host becoming ready, can be what makes decisions available, so don't wait out an
		// earlier failure.
		this._register(autorun(reader => {
			needsYouEnabled.read(reader);
			prioritiesEnabled.read(reader);
			ready.read(reader);
			this._resume.clear();
			this._paused.set(false, undefined);
		}));

		// A session that could be asked about is where the arms differ: only the treatment asks. Whether a finished session
		// has a notification is known without Inbox only while the treatment tracks notifications, so the needs-you trigger
		// uses every finished listed session instead, the same in every arm. The priorities trigger doesn't wait for the user
		// to write priorities, because the treatment invites them to.
		this._register(autorun(reader => {
			if (!available.read(reader)) {
				return;
			}
			sessionsChanged.read(reader);
			if (this.sessionsManagementService.getSessions().some(session => !session.isArchived.read(reader) && session.status.read(reader) === SessionStatus.Completed && this.sessionsListModelService.isSessionListed(session, reader))) {
				logUnconfiguredSettingExperimentTrigger(telemetryService, configurationService, SESSIONS_LIST_NEEDS_YOU_SETTING);
			}
			const current = candidates.read(reader);
			if (current.length && inboxAvailable.read(reader)) {
				logUnconfiguredSettingExperimentTrigger(telemetryService, configurationService, SESSIONS_LIST_INBOX_PRIORITIES_SETTING);
			}
		}));

		this._register(autorun(reader => {
			if (this._asking.read(reader) !== undefined || this._paused.read(reader) || this._answerSyncPending.read(reader) || !ready.read(reader)) {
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
			const claims = this._claims.read(reader);
			this._historyRetryDue.read(reader);
			const historyRetries = this._historyRetries.read(reader);
			const now = Date.now();
			// Serialize asks across windows of a profile so peer windows can receive the owner's answer before asking next.
			if (Array.from(claims.values()).some(claim => claim.expiresAt > now)) {
				return;
			}
			const pools = asked.read(reader);
			for (const { session, canNeedYou } of orderedCandidates.read(reader)) {
				const claim = claims.get(session.sessionId);
				if (claim && claim.windowId !== this._windowId && claim.expiresAt > now) {
					continue;
				}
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
	 * finished, untriaged, unread one can need the user: once the user has read its last message, raising it again is noise.
	 */
	private getCandidate(session: ISession, reader?: IReader): ICandidate | undefined {
		const status = session.status.read(reader);
		// Hidden sessions, such as automation runs the list doesn't show, would only take requests from listed ones.
		if (session.isArchived.read(reader) || status === SessionStatus.Untitled || !this.sessionsListModelService.isSessionListed(session, reader)) {
			return undefined;
		}
		const attention = this.sessionAttentionService.sessionAttention.read(reader).get(session.sessionId);
		const state = this.sessionsListModelService.getInboxState(session, reader);
		// Only sessions that Inbox itself treats as old completions; a recently changed unread one, or one returned to
		// Inbox, is listed and can be asked about.
		if (state?.kind === 'done' && state.isHistoricalCompletion) {
			return undefined;
		}
		return { session, canNeedYou: !state && status === SessionStatus.Completed && !session.isRead.read(reader) && getSessionInboxPriority(session, attention, reader) === InboxNotificationPriority.Later };
	}

	private async ask(session: ISession, activity: string, title: string, questions: IInboxDecisionQuestions, areasKey: string): Promise<void> {
		this._asking.set(session.sessionId, undefined);
		// Keeps what the stored answer has for the question that isn't asked.
		let previous = this._answers.get().get(session.sessionId);
		const answerStorageKey = this.getAnswersStorageKey();
		const claimStorageKey = this.getClaimsStorageKey();
		let keepClaim = false;
		const record = async (needsYou: boolean, focusArea: string | undefined): Promise<void> => {
			try {
				await this.setAnswer(session.sessionId, answerStorageKey, {
					...(questions.needsYou ? { activity, askedNeedsYou: true, needsYou } : { activity: previous?.activity ?? '', askedNeedsYou: previous?.askedNeedsYou ?? false, needsYou: previous?.needsYou ?? false }),
					needsYouQuestionVersion: questions.needsYou ? NEEDS_YOU_QUESTION_VERSION : previous?.needsYouQuestionVersion,
					...(questions.areas.length ? { areas: areasKey, focusTitle: title, ...(focusArea !== undefined ? { focusArea } : {}) }
						: { areas: previous?.areas ?? '', ...(previous?.focusTitle !== undefined ? { focusTitle: previous.focusTitle } : {}), ...(previous?.focusArea !== undefined ? { focusArea: previous.focusArea } : {}) }),
				});
			} catch (error) {
				this.logService.error(`[SessionInboxDecisions] Failed to store answer for ${session.sessionId}`, error);
				if (answerStorageKey === this.getAnswersStorageKey()) {
					this._paused.set(true, undefined);
					this._resume.value = disposableTimeout(() => this._paused.set(false, undefined), DEFAULT_RETRY_MS);
				}
				keepClaim = true;
			}
		};
		let claimed = false;
		let claimExpiresAt = 0;
		try {
			try {
				const expiresAt = await this.tryAcquireClaim(session.sessionId, claimStorageKey);
				claimed = expiresAt !== undefined;
				claimExpiresAt = expiresAt ?? 0;
			} catch (error) {
				this.logService.error(`[SessionInboxDecisions] Failed to acquire claim for ${session.sessionId}`, error);
				if (claimStorageKey === this.getClaimsStorageKey()) {
					this._paused.set(true, undefined);
					this._resume.value = disposableTimeout(() => this._paused.set(false, undefined), DEFAULT_RETRY_MS);
				}
				return;
			}
			if (!claimed) {
				this.logService.trace(`[SessionInboxDecisions] Another window is asking about ${session.sessionId}`);
				return;
			}
			// Another window may have answered and released its claim before its answer reached this window's cache.
			try {
				const stored = parseStoredAnswers(await this.storageService.readApplicationSharedValue(answerStorageKey));
				if (answerStorageKey === this.getAnswersStorageKey()) {
					this._answersReadId++;
					this._answers.set(stored, undefined);
				}
				previous = stored.get(session.sessionId);
			} catch (error) {
				this.logService.error(`[SessionInboxDecisions] Failed to read answers for ${session.sessionId}`, error);
				if (answerStorageKey === this.getAnswersStorageKey()) {
					this._paused.set(true, undefined);
					this._resume.value = disposableTimeout(() => this._paused.set(false, undefined), DEFAULT_RETRY_MS);
				}
				return;
			}
			questions = {
				needsYou: questions.needsYou && !(previous?.askedNeedsYou && isSameSessionInboxActivity(previous.activity, activity)),
				areas: previous && previous.areas === areasKey && previous.focusTitle === title ? [] : questions.areas,
			};
			if (!questions.needsYou && !questions.areas.length) {
				return;
			}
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
			const candidate = this.getCandidate(session);
			if (!candidate || !this._available.get() || !this._ready.get()) {
				return;
			}
			// Eligibility, settings and priorities can change while history loads; send only what may still be asked.
			questions = {
				needsYou: questions.needsYou && candidate.canNeedYou && this._needsYouEnabled.get(),
				areas: this._prioritiesAvailable.get() && this._focusAreas.get()?.key === areasKey ? questions.areas : [],
			};
			if (!questions.needsYou && !questions.areas.length) {
				return;
			}
			// Without a last message, such as a working session's first turn, its title can still match a priority.
			const request = buildInboxDecisionsRequest({ title, lastMessage: lastMessage ?? '' }, { needsYou: questions.needsYou && !!lastMessage, areas: questions.areas });
			if (!request) {
				await record(false, undefined);
				return;
			}
			// Another window may claim the session once the claim expires, so ask only if the answer can be stored before then.
			if (Date.now() + DECISIONS_TIMEOUT_MS + CLAIM_STORE_MARGIN_MS >= claimExpiresAt) {
				this.logService.trace(`[SessionInboxDecisions] Claim for ${session.sessionId} expires too soon to ask; claiming it again`);
				return;
			}
			const result = readInboxDecision(await this.runWithTimeout(token => this.agentHostService.askDecisions!(request, token), DECISIONS_TIMEOUT_MS, 'deciding'), questions.areas);
			await record(result.needsYou, result.focusArea);
		} catch (error) {
			if (this._store.isDisposed || isCancellationError(error)) {
				return;
			}
			const data = agentDecisionErrorData(error);
			if (data?.kind === 'invalidRequest' || data?.kind === 'tooLarge') {
				// Asking again about the same session would fail the same way.
				await record(false, undefined);
				return;
			}
			const retryMs = Math.max(MIN_RETRY_MS, data?.retryAfterMs ?? (data && decisionsGateCooldownMs[data.kind]) ?? DEFAULT_RETRY_MS);
			this.logService.trace(`[SessionInboxDecisions] Pausing for ${retryMs}ms: ${data?.kind ?? (error instanceof Error ? error.message : String(error))}`);
			this._paused.set(true, undefined);
			this._resume.value = disposableTimeout(() => this._paused.set(false, undefined), retryMs);
		} finally {
			if (claimed && !keepClaim) {
				try {
					await this.releaseClaim(session.sessionId, claimStorageKey);
				} catch (error) {
					this.logService.error(`[SessionInboxDecisions] Failed to release claim for ${session.sessionId}`, error);
				}
			}
			if (!this._store.isDisposed) {
				this._asking.set(undefined, undefined);
			}
		}
	}

	/** The last message of the session's most recently active chat; throws while its history is still loading. */
	private async readLastMessage(session: ISession): Promise<string | undefined> {
		const resource = getLatestChat(session).resource;
		const loaded = this.chatService.getSession(resource);
		if (loaded) {
			return getSettledLastMessage(loaded);
		}
		const reference = await this.runWithTimeout(token => this.chatService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, token, 'SessionInboxDecisionsService'), HISTORY_LOAD_TIMEOUT_MS, 'loading chat history', late => late?.dispose());
		if (!reference) {
			throw new Error(`No chat history for ${resource.toString()}`);
		}
		try {
			return getSettledLastMessage(reference.object);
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
		const read = ++this._focusAreasRead;
		let text = '';
		try {
			text = (await this.fileService.readFile(file, { limits: { size: INBOX_FILE_MAX_BYTES } }, token)).value.toString();
		} catch (error) {
			if (toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
				this.logService.trace(`[SessionInboxDecisions] Could not read ${file.toString()}: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		if (token.isCancellationRequested || read !== this._focusAreasRead) {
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

	private async setAnswer(sessionId: string, key: string, answer: IStoredAnswer): Promise<void> {
		while (!this._store.isDisposed) {
			const stored = await this.storageService.readApplicationSharedValue(key);
			const answers = new Map(parseStoredAnswers(stored));
			answers.delete(sessionId);
			answers.set(sessionId, answer);
			while (answers.size > MAX_STORED_ANSWERS) {
				const oldest = answers.keys().next();
				if (!oldest.done) {
					answers.delete(oldest.value);
				}
			}
			const result = await this.storageService.compareAndSwapApplicationSharedValue(key, stored, JSON.stringify([...answers]));
			if (result.swapped) {
				if (key === this.getAnswersStorageKey()) {
					this._answersReadId++;
					this._answers.set(answers, undefined);
				}
				return;
			}
			if (key === this.getAnswersStorageKey()) {
				this._answersReadId++;
				this._answers.set(parseStoredAnswers(result.currentValue), undefined);
			}
		}
	}

	private loadAnswers(): ReadonlyMap<string, IStoredAnswer> {
		return parseStoredAnswers(this.storageService.get(LEGACY_ANSWERS_STORAGE_KEY, StorageScope.PROFILE, '[]'));
	}

	private getAnswersStorageKey(): string {
		return `${ANSWERS_STORAGE_KEY_PREFIX}${this.userDataProfileService.currentProfile.id}`;
	}

	/**
	 * Reads the current profile's shared answers. Only {@link migrateLegacy} at startup, when profile storage is known to
	 * belong to the current profile, seeds them from the answers stored in profile storage before they were shared.
	 */
	private async initializeAnswers(migrateLegacy: boolean): Promise<void> {
		this._answerInitializationRetry.clear();
		const key = this.getAnswersStorageKey();
		const readId = ++this._answersReadId;
		try {
			let stored = await this.storageService.readApplicationSharedValue(key);
			if (this._store.isDisposed || key !== this.getAnswersStorageKey()) {
				return;
			}
			// Without answers to migrate, the key is first written with an answer, so a profile that never asks adds none.
			const legacyAnswers = stored === undefined && migrateLegacy ? this.loadAnswers() : undefined;
			if (legacyAnswers?.size) {
				const serialized = JSON.stringify([...legacyAnswers]);
				const result = await this.storageService.compareAndSwapApplicationSharedValue(key, undefined, serialized);
				stored = result.currentValue ?? serialized;
			}
			if (this._store.isDisposed || key !== this.getAnswersStorageKey()) {
				return;
			}
			if (readId === this._answersReadId) {
				this._answers.set(parseStoredAnswers(stored), undefined);
			}
			this._answersReady.set(true, undefined);
		} catch (error) {
			if (this._store.isDisposed || key !== this.getAnswersStorageKey()) {
				return;
			}
			this.logService.error('[SessionInboxDecisions] Failed to initialize shared answers', error);
			this._answerInitializationRetry.value = disposableTimeout(() => void this.initializeAnswers(migrateLegacy), DEFAULT_RETRY_MS);
		}
	}

	private async refreshSharedAnswers(): Promise<void> {
		const key = this.getAnswersStorageKey();
		const readId = ++this._answersReadId;
		try {
			const stored = await this.storageService.readApplicationSharedValue(key);
			if (!this._store.isDisposed && readId === this._answersReadId && key === this.getAnswersStorageKey()) {
				this._answers.set(parseStoredAnswers(stored), undefined);
			}
		} catch (error) {
			if (!this._store.isDisposed && readId === this._answersReadId) {
				this.logService.error('[SessionInboxDecisions] Failed to refresh shared answers', error);
			}
		}
	}

	private refreshAnswersBeforeClaimChanges(): void {
		this._answerSyncRetry.clear();
		this._answerSyncPending.set(true, undefined);
		const readId = ++this._sharedStateReadId;
		void this.refreshSharedAnswersAndClaims(readId).catch(error => {
			if (this._store.isDisposed || readId !== this._sharedStateReadId) {
				return;
			}
			this.logService.error('[SessionInboxDecisions] Failed to refresh shared answers after a claim change', error);
			this._answerSyncRetry.value = disposableTimeout(() => this.refreshAnswersBeforeClaimChanges(), DEFAULT_RETRY_MS);
		});
	}

	private async refreshSharedAnswersAndClaims(readId: number): Promise<void> {
		const answersKey = this.getAnswersStorageKey();
		const claimsKey = this.getClaimsStorageKey();
		const answersReadId = ++this._answersReadId;
		const storedAnswers = await this.storageService.readApplicationSharedValue(answersKey);
		if (this._store.isDisposed || readId !== this._sharedStateReadId || answersKey !== this.getAnswersStorageKey() || claimsKey !== this.getClaimsStorageKey()) {
			return;
		}
		if (answersReadId === this._answersReadId) {
			this._answers.set(parseStoredAnswers(storedAnswers), undefined);
		}
		this._claims.set(this.loadClaims(), undefined);
		this._answerSyncPending.set(false, undefined);
		this._answerSyncRetry.clear();
	}

	private loadClaims(): ReadonlyMap<string, IStoredClaim> {
		return parseStoredClaims(this.storageService.get(this.getClaimsStorageKey(), StorageScope.APPLICATION_SHARED, '[]'));
	}

	private getClaimsStorageKey(): string {
		return `${CLAIM_STORAGE_KEY_PREFIX}${this.userDataProfileService.currentProfile.id}`;
	}

	/** Claims {@link sessionId} for this window, returning when the claim expires, or `undefined` while another window asks. */
	private async tryAcquireClaim(sessionId: string, claimsStorageKey: string): Promise<number | undefined> {
		while (!this._store.isDisposed) {
			const stored = await this.storageService.readApplicationSharedValue(claimsStorageKey);
			const claims = new Map(parseStoredClaims(stored));
			const now = Date.now();
			if (Array.from(claims.values()).some(claim => claim.expiresAt > now)) {
				this.publishClaims(claimsStorageKey, claims);
				return undefined;
			}
			for (const [id, claim] of claims) {
				if (claim.expiresAt <= now) {
					claims.delete(id);
				}
			}
			const expiresAt = Date.now() + CLAIM_TIMEOUT_MS;
			claims.set(sessionId, { windowId: this._windowId, expiresAt });
			const result = await this.storageService.compareAndSwapApplicationSharedValue(claimsStorageKey, stored, JSON.stringify([...claims]));
			if (result.swapped) {
				this.publishClaims(claimsStorageKey, claims);
				return expiresAt;
			}
			this.publishClaims(claimsStorageKey, parseStoredClaims(result.currentValue));
		}
		return undefined;
	}

	private async releaseClaim(sessionId: string, claimsStorageKey: string): Promise<void> {
		while (true) {
			const stored = await this.storageService.readApplicationSharedValue(claimsStorageKey);
			const claims = new Map(parseStoredClaims(stored));
			if (claims.get(sessionId)?.windowId !== this._windowId) {
				return;
			}
			claims.delete(sessionId);
			const result = await this.storageService.compareAndSwapApplicationSharedValue(claimsStorageKey, stored, JSON.stringify([...claims]));
			if (result.swapped) {
				this.publishClaims(claimsStorageKey, claims);
				return;
			}
			this.publishClaims(claimsStorageKey, parseStoredClaims(result.currentValue));
		}
	}

	/** Publishes claims read from {@link claimsStorageKey} only while that is still the current profile's. */
	private publishClaims(claimsStorageKey: string, claims: ReadonlyMap<string, IStoredClaim>): void {
		if (claimsStorageKey === this.getClaimsStorageKey()) {
			this._claims.set(claims, undefined);
		}
	}

	private cleanUpExpiredClaims(): void {
		this._claimCleanupRetry.clear();
		this.removeExpiredClaims().catch(error => {
			if (this._store.isDisposed) {
				return;
			}
			this.logService.error('[SessionInboxDecisions] Failed to remove expired claims', error);
			this._claimCleanupRetry.value = disposableTimeout(() => this.cleanUpExpiredClaims(), DEFAULT_RETRY_MS);
		});
	}

	private async removeExpiredClaims(): Promise<void> {
		while (!this._store.isDisposed) {
			const claimsStorageKey = this.getClaimsStorageKey();
			const stored = await this.storageService.readApplicationSharedValue(claimsStorageKey);
			const claims = new Map(parseStoredClaims(stored));
			const now = Date.now();
			const originalSize = claims.size;
			for (const [sessionId, claim] of claims) {
				if (claim.expiresAt <= now) {
					claims.delete(sessionId);
				}
			}
			if (stored === undefined || claims.size === originalSize) {
				this.publishClaims(claimsStorageKey, claims);
				return;
			}
			const result = await this.storageService.compareAndSwapApplicationSharedValue(claimsStorageKey, stored, JSON.stringify([...claims]));
			if (result.swapped) {
				this.publishClaims(claimsStorageKey, claims);
				return;
			}
			this.publishClaims(claimsStorageKey, parseStoredClaims(result.currentValue));
		}
	}
}

/** In a session with several chats, the latest activity, and so the message that may need the user, can be in any of them. */
function getLatestChat(session: ISession): IChat {
	let latest = session.mainChat.get();
	let latestTime = getChatActivityTime(latest);
	for (const chat of session.chats.get()) {
		const time = getChatActivityTime(chat);
		if (time > latestTime) {
			latest = chat;
			latestTime = time;
		}
	}
	return latest;
}

function getChatActivityTime(chat: IChat): number {
	return Math.max(chat.lastTurnEnd.get()?.getTime() ?? 0, chat.updatedAt.get()?.getTime() ?? 0);
}

/**
 * A model that is still loading or refreshing its history, such as after a reconnect, can show an older or empty last
 * response; asking about it would record that answer against the session's new activity.
 */
function getSettledLastMessage(model: IChatModel): string | undefined {
	if (model.historyStatus?.get()?.isLoading || model.requestInProgress.get()) {
		throw new Error(`Chat history of ${model.sessionResource.toString()} is still loading`);
	}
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

function parseStoredAnswers(value: string | undefined): ReadonlyMap<string, IStoredAnswer> {
	try {
		const stored: unknown = JSON.parse(value ?? '[]');
		return new Map(Array.isArray(stored) ? stored.filter(isStoredAnswerEntry).map(([id, answer]): [string, IStoredAnswer] => [
			id,
			answer.needsYouQuestionVersion === NEEDS_YOU_QUESTION_VERSION ? answer : { ...answer, askedNeedsYou: false, needsYou: false },
		]) : []);
	} catch {
		return new Map();
	}
}

function parseStoredClaims(value: string | undefined): ReadonlyMap<string, IStoredClaim> {
	try {
		const stored: unknown = JSON.parse(value ?? '[]');
		return new Map(Array.isArray(stored) ? stored.filter(isStoredClaimEntry) : []);
	} catch {
		return new Map();
	}
}

function isStoredClaimEntry(entry: unknown): entry is [string, IStoredClaim] {
	if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string') {
		return false;
	}
	const claim = entry[1] as Partial<IStoredClaim> | null;
	return typeof claim === 'object' && claim !== null && typeof claim.windowId === 'string' && typeof claim.expiresAt === 'number' && Number.isFinite(claim.expiresAt);
}

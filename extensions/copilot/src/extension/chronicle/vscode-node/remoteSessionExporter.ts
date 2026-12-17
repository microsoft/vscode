/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { IAuthenticationService } from '../../../platform/authentication/common/authentication';
import { ICopilotTokenManager } from '../../../platform/authentication/common/copilotTokenManager';
import { IChatSessionService } from '../../../platform/chat/common/chatSessionService';
import { IChatDebugFileLoggerService } from '../../../platform/chat/common/chatDebugFileLoggerService';
import { ISessionStore } from '../../../platform/chronicle/common/sessionStore';
import { ConfigKey, IConfigurationService } from '../../../platform/configuration/common/configurationService';
import { CopilotChatAttr, GenAiAttr, GenAiOperationName } from '../../../platform/otel/common/genAiAttributes';
import { IExperimentationService } from '../../../platform/telemetry/common/nullExperimentationService';
import { type ICompletedSpanData, IOTelService } from '../../../platform/otel/common/otelService';
import { getGitHubRepoInfoFromContext, IGitService } from '../../../platform/git/common/gitService';
import { IGithubRepositoryService } from '../../../platform/github/common/githubService';
import { CancellationToken, CancellationTokenSource } from '../../../util/vs/base/common/cancellation';
import { Disposable, DisposableStore, MutableDisposable } from '../../../util/vs/base/common/lifecycle';
import { Emitter } from '../../../util/vs/base/common/event';
import { autorun, observableFromEventOpts } from '../../../util/vs/base/common/observableInternal';
import { IExtensionContribution } from '../../common/contributions';
import { CircuitBreaker } from '../common/circuitBreaker';
import {
	createSessionTranslationState,
	deriveTitleFromUserMessage,
	isTerminalFlushEvent,
	STREAMING_EVENT_TYPES,
	translateSpan,
	type SessionTranslationState,
} from '../common/eventTranslator';
import type { GitHubRepository, CloudSessionIds, SessionEvent, WorkingDirectoryContext } from '../common/cloudSessionTypes';
import { filterSecretsFromObj, addSecretValues } from '../common/secretFilter';
import { SessionIndexingPreference, type SessionIndexingLevel } from '../common/sessionIndexingPreference';
import { IFetcherService } from '../../../platform/networking/common/fetcherService';
import { ITelemetryService } from '../../../platform/telemetry/common/telemetry';
import { CloudSessionApiClient } from '../node/cloudSessionApiClient';
import { ISessionSyncStateService, type SessionSyncState } from '../common/sessionSyncStateService';
import { IVSCodeExtensionContext } from '../../../platform/extContext/common/extensionContext';
import { CloudSessionIdStore } from '../node/cloudSessionIdStore';
import { reindexSessions, reindexCloudSessions, type CloudReindexResult } from '../node/sessionReindexer';

// ── Configuration ───────────────────────────────────────────────────────────────

/**
 * Delay between a terminal event arriving and the resulting flush. Small enough
 * to feel realtime, large enough to coalesce events from the same turn into one
 * request.
 */
const BATCH_INTERVAL_MS = 500;

/**
 * Default safety-net interval for buffered events that did not trigger a
 * terminal flush. The effective value is read from
 * {@link ConfigKey.TeamInternal.SessionSyncSafetyIntervalMs} at runtime; this constant is
 * only used as the fallback when no configuration service is available
 * (e.g. in tests that bypass the constructor).
 */
export const SAFETY_INTERVAL_MS = 60_000;

/**
 * Default max events per flush request — also acts as a buffer-size flush
 * trigger. The effective value is read from
 * {@link ConfigKey.TeamInternal.SessionSyncMaxEventsPerFlush} at runtime.
 */
const MAX_EVENTS_PER_FLUSH = 500;

/** Hard cap on buffered events (drop oldest beyond this). */
const MAX_BUFFER_SIZE = 1_000;

/** Max CHAT spans buffered per session while awaiting INVOKE_AGENT. */
const MAX_PENDING_CHAT_SPANS_PER_SESSION = 32;

/** Time to suppress further cloud session creates for an owner after a policy-blocked response. */
const POLICY_BLOCKED_TTL_MS = 60 * 60 * 1000;

/**
 * Exports VS Code chat session events to the cloud in real-time.
 *
 * - Listens to OTel spans, translates to cloud SessionEvent format
 * - Buffers events; flushes within ~500ms when a terminal event arrives
 *   (assistant.message, tool.execution_complete) or when the buffer reaches
 *   {@link MAX_EVENTS_PER_FLUSH}, otherwise waits up to
 *   {@link SAFETY_INTERVAL_MS} as a safety net
 * - Streaming delta events are dropped before buffering
 * - Circuit breaker prevents cascading failures when the cloud is unavailable
 * - Lazy initialization: no work until the first real chat interaction
 *
 * All cloud operations are fire-and-forget — never blocks or slows the chat session.
 *
 * Also implements ISessionSyncStateService so that SessionSyncStatus can
 * observe the current sync state via dependency injection.
 */
export class RemoteSessionExporter extends Disposable implements IExtensionContribution, ISessionSyncStateService {

	declare readonly _serviceBrand: undefined;

	// ── Per-session state ────────────────────────────────────────────────────────

	/** Per-session cloud IDs — persisted to globalStorage JSON file. */
	private readonly _cloudSessions: CloudSessionIdStore;

	/** Whether we've reconciled the disk cache with the cloud API this window. */
	private _cloudReconciled = false;

	/** Per-session translation state (parentId chaining, session.start tracking). */
	private readonly _translationStates = new Map<string, SessionTranslationState>();

	/** Sessions that failed cloud initialization — don't retry. */
	private readonly _disabledSessions = new Set<string>();

	/** Sessions currently initializing (prevent concurrent init). */
	private readonly _initializingSessions = new Set<string>();

	/** CHAT spans received before session was initialized, keyed by session ID. */
	private readonly _pendingChatSpans = new Map<string, { span: ICompletedSpanData; subagentId: string | undefined }[]>();

	/** Sessions whose cloud-session creation was rate-limited; awaiting retry on a later flush. */
	private readonly _rateLimitedSessions = new Set<string>();

	/** Per-owner expiry (epoch ms) suppressing further createCloudSession attempts after a policy_blocked response. */
	private readonly _policyBlockedUntilByOwner = new Map<number, number>();

	/** Whether the policy-blocked notification has been shown this window. */
	private _policyNotificationShown = false;

	// ── Shared state ─────────────────────────────────────────────────────────────

	/** Buffered events tagged with their chat session ID for correct routing. */
	private readonly _eventBuffer: Array<{ chatSessionId: string; event: SessionEvent }> = [];
	private readonly _syncConsent = this._register(new MutableDisposable<CancellationTokenSource>());
	private readonly _cloudClient: CloudSessionApiClient;
	private readonly _circuitBreaker: CircuitBreaker;

	private _flushTimer: ReturnType<typeof setTimeout> | undefined;
	private _flushTimerKind: 'fast' | 'safety' | undefined;
	private _isFlushing = false;
	private _firstCloudWriteLogged = false;

	/** The session source of the first initialized session (for firstWrite telemetry). */
	private _firstCloudWriteSessionSource: string | undefined;

	/** Resolved lazily on first use. */
	private _repository: GitHubRepository | undefined;
	private _repositoryResolved = false;

	/** User's session indexing preference (resolved once per repo). */
	private readonly _indexingPreference: SessionIndexingPreference;

	/** Whether the session sync suggestion notification has been shown. */
	private _syncSuggestionShown = false;

	// ── Sync state & status item ────────────────────────────────────────────────

	private readonly _onDidChangeSyncState = this._register(new Emitter<SessionSyncState>());
	readonly onDidChangeSyncState = this._onDidChangeSyncState.event;
	private _syncState: SessionSyncState = { kind: 'not-enabled' };
	get syncState(): SessionSyncState { return this._syncState; }

	private _setSyncState(state: SessionSyncState): void {
		if (!vscode.env.isTelemetryEnabled && (state.kind === 'on' || state.kind === 'syncing' || state.kind === 'up-to-date')) {
			state = { kind: 'disabled-by-telemetry' };
		}
		this._syncState = state;
		this._onDidChangeSyncState.fire(state);
	}

	/** Cached local synced count — invalidated on set/delete of cloud sessions. */
	private _cachedLocalSyncedCount: number | undefined;

	/**
	 * Count sessions from this machine that are synced to the cloud.
	 * Cross-references SQLite (local sessions) with the cloud session ID store.
	 * Cached to avoid repeated SQL queries on every flush.
	 * Falls back to the full cloud store size if SQLite is unavailable.
	 */
	private _getLocalSyncedCount(): number {
		if (this._cachedLocalSyncedCount !== undefined) {
			return this._cachedLocalSyncedCount;
		}
		try {
			const localIds = this._sessionStore.executeReadOnlyFallback(
				'SELECT id FROM sessions LIMIT 1000'
			) as Array<{ id: string }>;
			let count = 0;
			for (const row of localIds) {
				if (this._cloudSessions.has(row.id)) {
					count++;
				}
			}
			this._cachedLocalSyncedCount = count;
			return count;
		} catch {
			// SQLite unavailable — fall back to full cloud store size
			return this._cloudSessions.size;
		}
	}

	/** Invalidate the cached local synced count (call after cloud session set/delete). */
	private _invalidateLocalSyncedCount(): void {
		this._cachedLocalSyncedCount = undefined;
	}

	/**
	 * Effective safety-net interval (ms), read from configuration. Falls back to
	 * {@link SAFETY_INTERVAL_MS} when the configuration service is unavailable
	 * (e.g. tests that bypass the constructor) or when the configured value is
	 * not a positive finite number — otherwise an invalid treatment could turn
	 * safety backoff into an immediate timer and busy-poll a failing endpoint.
	 */
	private _getSafetyIntervalMs(): number {
		const configured = this._configService?.getExperimentBasedConfig(ConfigKey.TeamInternal.SessionSyncSafetyIntervalMs, this._expService);
		return typeof configured === 'number' && Number.isFinite(configured) && configured > 0
			? configured
			: SAFETY_INTERVAL_MS;
	}

	/**
	 * Effective max events per flush request, read from configuration. Falls back
	 * to {@link MAX_EVENTS_PER_FLUSH} when the configuration service is
	 * unavailable or when the configured value is not a positive integer —
	 * otherwise an invalid treatment could splice an empty batch and busy-loop
	 * re-arming fast flushes without uploading any events.
	 */
	private _getMaxEventsPerFlush(): number {
		const configured = this._configService?.getExperimentBasedConfig(ConfigKey.TeamInternal.SessionSyncMaxEventsPerFlush, this._expService);
		return Number.isInteger(configured) && configured > 0
			? configured
			: MAX_EVENTS_PER_FLUSH;
	}

	/**
	 * Load cloud session IDs from disk (no network).
	 * The disk file provides instant ID lookups and status bar count.
	 * Fire-and-forget — errors are silently swallowed.
	 */
	private async _loadFromDisk(): Promise<void> {
		await this._cloudSessions.load();
		if (this._cloudSessions.size > 0 && this._syncState.kind === 'on') {
			this._setSyncState({ kind: 'up-to-date', syncedCount: this._getLocalSyncedCount() });
		}
	}

	/**
	 * Reconcile the local disk cache with the cloud sessions API.
	 * Called lazily on first delete or reindex — not at startup.
	 * Idempotent within a window lifetime.
	 */
	private async _reconcileWithCloud(token = CancellationToken.None): Promise<void> {
		if (this._cloudReconciled || token.isCancellationRequested) {
			return;
		}
		this._cloudReconciled = true;
		await this._cloudSessions.load();
		try {
			const cloudSessions = await this._cloudClient.listSessions(token);
			if (token.isCancellationRequested) {
				this._cloudReconciled = false;
				return;
			}
			this._cloudSessions.mergeFromCloud(cloudSessions);
			this._invalidateLocalSyncedCount();
			this._setSyncState({ kind: 'up-to-date', syncedCount: this._getLocalSyncedCount() });
		} catch {
			// Non-fatal — disk cache is good enough for ID lookups
		}
	}

	constructor(
		@IOTelService private readonly _otelService: IOTelService,
		@IChatSessionService private readonly _chatSessionService: IChatSessionService,
		@ICopilotTokenManager private readonly _tokenManager: ICopilotTokenManager,
		@IAuthenticationService private readonly _authService: IAuthenticationService,
		@IGitService private readonly _gitService: IGitService,
		@IGithubRepositoryService private readonly _githubRepoService: IGithubRepositoryService,
		@IConfigurationService private readonly _configService: IConfigurationService,
		@IExperimentationService private readonly _expService: IExperimentationService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IFetcherService private readonly _fetcherService: IFetcherService,
		@ISessionStore private readonly _sessionStore: ISessionStore,
		@IVSCodeExtensionContext private readonly _extensionContext: IVSCodeExtensionContext,
		@IChatDebugFileLoggerService private readonly _debugLogService: IChatDebugFileLoggerService,
	) {
		super();

		this._cloudSessions = new CloudSessionIdStore(this._extensionContext.globalStorageUri.fsPath);
		this._indexingPreference = new SessionIndexingPreference(this._configService);
		this._cloudClient = new CloudSessionApiClient(this._tokenManager, this._authService, this._fetcherService);
		this._cloudClient.onRateLimited = (callSite, retryAfterSec) => {
			this._telemetryService.sendMSFTTelemetryEvent('chronicle.cloudSync', {
				operation: 'rateLimited',
				error: callSite,
			}, {
				retryAfterSec,
			});
		};
		this._circuitBreaker = new CircuitBreaker({
			failureThreshold: 5,
			resetTimeoutMs: 1_000,
			maxResetTimeoutMs: 30_000,
			onStateChange: (_from, to) => {
				this._telemetryService.sendMSFTTelemetryEvent('chronicle.cloudSync', {
					operation: 'circuitBreaker',
					transition: to.toLowerCase(),
				}, {
					failureCount: this._circuitBreaker.getFailureCount(),
				});
			},
		});

		// Register delete cloud sessions command
		this._register(vscode.commands.registerCommand('github.copilot.sessionSync.deleteSessions', () => this._deleteCloudSessions()));

		// Register cloud-only delete for sessions window hook (fire-and-forget, no UI)
		this._register(vscode.commands.registerCommand('github.copilot.sessionSync.deleteSessionFromCloud', (sessionIds: string[]) => this._deleteSessionsFromCloud(sessionIds)));

		// Register suggest session sync command (called from chronicleIntent when user runs /chronicle)
		this._register(vscode.commands.registerCommand('github.copilot.sessionSync.suggest', () => this._suggestSessionSync()));

		// Register cloud reindex command (called from chronicleIntent after local reindex)
		this._register(vscode.commands.registerCommand('github.copilot.sessionSync.reindex', (reportProgress: (msg: string) => void, token: vscode.CancellationToken) => this._reindexCloud(reportProgress, token)));

		// Register user-facing reindex command (Command Palette)
		this._register(vscode.commands.registerCommand('github.copilot.chronicle.reindex', () => this._reindexFromCommandPalette()));

		// Register known auth tokens as dynamic secrets for filtering
		this._registerAuthSecrets();

		const localEnabled = this._configService.getExperimentBasedConfigObservable(ConfigKey.LocalIndexEnabled, this._expService);
		const cloudEnabled = observableFromEventOpts(
			{ debugName: 'chat.sessionSync.enabled' },
			handler => this._register(vscode.workspace.onDidChangeConfiguration(e => {
				if (e.affectsConfiguration('chat.sessionSync.enabled')) {
					handler(e);
				}
			})),
			() => this._configService.getNonExtensionConfig<boolean>('chat.sessionSync.enabled') ?? false,
		);
		const telemetryEnabled = observableFromEventOpts(
			{ debugName: 'session sync telemetry consent' },
			handler => vscode.env.onDidChangeTelemetryEnabled(handler),
			() => vscode.env.isTelemetryEnabled,
		);
		const spanListenerStore = this._register(new DisposableStore());
		this._register(autorun(reader => {
			spanListenerStore.clear();
			const isLocalEnabled = localEnabled.read(reader);
			const isCloudEnabled = cloudEnabled.read(reader);
			const isTelemetryEnabled = telemetryEnabled.read(reader);
			const consent = isCloudEnabled && isTelemetryEnabled ? (this._syncConsent.value ??= new CancellationTokenSource()) : undefined;
			if (!consent) {
				this._syncConsent.value?.cancel();
				this._syncConsent.clear();
				this._stopFlushTimer();
				this._eventBuffer.length = 0;
				this._pendingChatSpans.clear();
			}

			if (!isLocalEnabled || !consent) {
				// Distinguish "disabled by policy" from "not enabled by user"
				if (isLocalEnabled && !isCloudEnabled) {
					const inspection = vscode.workspace.getConfiguration().inspect<boolean>('chat.sessionSync.enabled');
					if ((inspection as { policyValue?: boolean } | undefined)?.policyValue === false) {
						this._setSyncState({ kind: 'disabled-by-policy' });
						return;
					}
				}
				this._setSyncState({ kind: isTelemetryEnabled ? 'not-enabled' : 'disabled-by-telemetry' });
				return;
			}

			const token = consent.token;
			// Cloud sync is active — set initial state
			this._setSyncState({ kind: 'on' });

			// Load synced count from disk (no network call at startup)
			this._loadFromDisk();

			// Listen to completed OTel spans — deferred off the callback
			spanListenerStore.add(this._otelService.onDidCompleteSpan(span => {
				queueMicrotask(() => {
					if (!token.isCancellationRequested && !spanListenerStore.isDisposed) {
						this._handleSpan(span, token);
					}
				});
			}));

			// Clean up on session disposal
			spanListenerStore.add(this._chatSessionService.onDidDisposeChatSession(sessionId => {
				this._handleSessionDispose(sessionId);
			}));
		}));
	}

	override dispose(): void {
		this._stopFlushTimer();

		// Best-effort final flush with timeout
		const pending = this._eventBuffer.length;
		if (pending > 0) {
			// Fire-and-forget — cannot block dispose
			this._flushBatch().catch(() => { /* best effort */ });
		}

		this._translationStates.clear();
		this._disabledSessions.clear();
		this._initializingSessions.clear();
		this._pendingChatSpans.clear();
		this._rateLimitedSessions.clear();

		super.dispose();
	}

	// ── Session sync suggestion ──────────────────────────────────────────────────

	private _suggestSessionSync(): void {
		if (this._syncSuggestionShown || !vscode.env.isTelemetryEnabled) {
			return;
		}
		// Only suggest when local index is on but session sync is off
		const localEnabled = this._configService.getExperimentBasedConfig(ConfigKey.LocalIndexEnabled, this._expService);
		if (!localEnabled || this._configService.getNonExtensionConfig<boolean>('chat.sessionSync.enabled')) {
			return;
		}
		this._syncSuggestionShown = true;

		vscode.window.showInformationMessage(
			vscode.l10n.t('Enable session sync for richer cross-device chat session history.'),
			vscode.l10n.t('Enable'),
			vscode.l10n.t('Don\'t Show Again'),
		).then(choice => {
			if (choice === vscode.l10n.t('Enable')) {
				vscode.commands.executeCommand('workbench.action.openSettings', 'chat.sessionSync.enabled');
			}
		});
	}

	// ── Reindex (Command Palette) ───────────────────────────────────────────────

	/**
	 * User-facing reindex command. Runs local reindex with a progress notification,
	 * then optionally runs cloud reindex if session sync is enabled.
	 */
	private async _reindexFromCommandPalette(): Promise<void> {
		await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: vscode.l10n.t('Reindexing sessions...'),
				cancellable: true,
			},
			async (progress, token) => {
				// Local reindex
				const localResult = await reindexSessions(
					this._sessionStore,
					this._debugLogService,
					msg => progress.report({ message: msg }),
					token,
				);

				if (token.isCancellationRequested) {
					return;
				}

				progress.report({ message: vscode.l10n.t('{0} session(s) processed, {1} skipped', localResult.processed, localResult.skipped) });

				// Cloud reindex (if enabled)
				const cloudResult = await this._reindexCloud(
					msg => progress.report({ message: msg }),
					token,
				);

				// Show summary
				if (localResult.processed === 0 && (!cloudResult || cloudResult.created === 0)) {
					vscode.window.showInformationMessage(
						vscode.l10n.t('Session index is up to date. {0} session(s) checked.', localResult.skipped)
					);
				} else if (cloudResult && cloudResult.created > 0) {
					vscode.window.showInformationMessage(
						vscode.l10n.t('{0} session(s) indexed locally, {1} synced to cloud.', localResult.processed, cloudResult.created)
					);
				} else {
					vscode.window.showInformationMessage(
						vscode.l10n.t('{0} session(s) indexed locally.', localResult.processed)
					);
				}
			},
		);
	}

	// ── Delete sessions (Command Palette) ───────────────────────────────────────

	private async _deleteCloudSessions(): Promise<void> {
		type SessionQuickPickItem = vscode.QuickPickItem & { sessionId: string };
		const selectAllId = '__all__';

		// Show quick pick immediately with loading spinner
		const quickPick = vscode.window.createQuickPick<SessionQuickPickItem>();
		quickPick.title = vscode.l10n.t('Delete Cloud Session Data');
		quickPick.placeholder = vscode.l10n.t('Loading sessions...');
		quickPick.canSelectMany = true;
		quickPick.busy = true;
		quickPick.show();

		// Reconcile with cloud (lazy, once per window)
		await this._reconcileWithCloud();

		if (this._cloudSessions.size === 0) {
			quickPick.dispose();
			vscode.window.showInformationMessage(vscode.l10n.t('No cloud-synced sessions found.'));
			return;
		}

		// Query local SQLite store for session labels, filtered to cloud-synced sessions only
		let rows: Array<{ id: string; repository?: string; created_at?: string; first_message?: string }> = [];
		try {
			const allRows = this._sessionStore.executeReadOnlyFallback(
				`SELECT s.id, s.repository, s.created_at,
					(SELECT user_message FROM turns WHERE session_id = s.id ORDER BY turn_index LIMIT 1) as first_message
				FROM sessions s ORDER BY s.updated_at DESC LIMIT 500`
			) as Array<{ id: string; repository?: string; created_at?: string; first_message?: string }>;
			rows = allRows.filter(row => this._cloudSessions.has(row.id));
		} catch {
			// SQLite may be disabled
		}

		if (rows.length === 0) {
			quickPick.dispose();
			vscode.window.showInformationMessage(vscode.l10n.t('No cloud-synced sessions found locally.'));
			return;
		}

		// Populate quick pick with items
		quickPick.busy = false;
		quickPick.placeholder = vscode.l10n.t('Select sessions to delete');
		quickPick.items = [
			{ label: '$(checklist) ' + vscode.l10n.t('Select All ({0} sessions)', rows.length), sessionId: selectAllId },
			...rows.map(row => {
				const label = row.first_message
					? deriveTitleFromUserMessage(row.first_message) ?? row.id.substring(0, 8)
					: row.id.substring(0, 8);
				const description = [
					row.repository,
					row.created_at ? new Date(row.created_at).toLocaleString() : undefined,
				].filter(Boolean).join(' · ');
				return { label, description, sessionId: row.id };
			}),
		];

		// Wait for user selection
		const picked = await new Promise<readonly SessionQuickPickItem[] | undefined>(resolve => {
			quickPick.onDidAccept(() => {
				resolve([...quickPick.selectedItems]);
				quickPick.dispose();
			});
			quickPick.onDidHide(() => {
				resolve(undefined);
				quickPick.dispose();
			});
		});

		if (!picked || picked.length === 0) {
			return;
		}

		// If "Select All" is checked, delete all sessions
		const sessionsToDelete = picked.some(p => p.sessionId === selectAllId)
			? rows
			: picked.map(p => rows.find(r => r.id === p.sessionId)!).filter(Boolean);

		// Ask where to delete from
		type ScopeQuickPickItem = vscode.QuickPickItem & { deleteLocal: boolean };
		const scopeItems: ScopeQuickPickItem[] = [
			{ label: vscode.l10n.t('Delete from local and cloud'), description: vscode.l10n.t('Remove from local storage and the cloud'), deleteLocal: true },
			{ label: vscode.l10n.t('Delete from Cloud Only'), description: vscode.l10n.t('Keep local data, remove from the cloud'), deleteLocal: false },
		];
		const scopePick = await vscode.window.showQuickPick(scopeItems, {
			title: vscode.l10n.t('Where to Delete From?'),
			placeHolder: vscode.l10n.t('Choose deletion scope'),
		});

		if (!scopePick) {
			return;
		}

		const deleteLocal = scopePick.deleteLocal;

		// Confirmation
		const confirmMessage = sessionsToDelete.length === 1
			? vscode.l10n.t('Are you sure you want to delete this session?')
			: vscode.l10n.t('Are you sure you want to delete {0} sessions?', sessionsToDelete.length);
		const confirmDetail = deleteLocal
			? vscode.l10n.t('This will delete session data locally and from the cloud. This action cannot be undone.')
			: vscode.l10n.t('This will delete session data from the cloud only. Local data will be kept. This action cannot be undone.');

		const confirm = await vscode.window.showWarningMessage(
			confirmMessage,
			{ modal: true, detail: confirmDetail },
			vscode.l10n.t('Delete'),
		);

		if (confirm !== vscode.l10n.t('Delete')) {
			return;
		}

		// Execute deletions
		let localDeleted = 0;
		let cloudDeleted = 0;
		let cloudErrors = 0;

		this._setSyncState({ kind: 'deleting', sessionCount: sessionsToDelete.length });

		await vscode.window.withProgress(
			{ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Deleting sessions...') },
			async () => {
				for (const session of sessionsToDelete) {
					// Delete locally when scope is "everywhere"
					if (deleteLocal) {
						try {
							this._sessionStore.deleteSession(session.id);
							localDeleted++;
						} catch {
							// Best effort — SQLite may be disabled
						}
					}

					// Delete from cloud using the stored cloud task ID
					const cached = this._cloudSessions.get(session.id);
					if (cached) {
						const result = await this._cloudClient.deleteSession(cached.cloudTaskId);
						switch (result) {
							case 'deleted': cloudDeleted++; break;
							case 'not_found': cloudDeleted++; break; // Already gone — count as success
							case 'error': cloudErrors++; break;
						}
					}

					// Remove from caches and persisted store
					this._cloudSessions.delete(session.id);
					this._translationStates.delete(session.id);
					this._disabledSessions.delete(session.id);
					this._rateLimitedSessions.delete(session.id);
				}
			},
		);

		this._invalidateLocalSyncedCount();

		// Build result message
		const parts: string[] = [];
		if (deleteLocal) {
			parts.push(vscode.l10n.t('{0} deleted locally', localDeleted));
		}
		if (cloudDeleted > 0) {
			parts.push(vscode.l10n.t('{0} deleted from cloud', cloudDeleted));
		}

		if (cloudErrors > 0) {
			vscode.window.showWarningMessage(parts.join(', ') + '. ' + vscode.l10n.t('{0} cloud deletion(s) failed.', cloudErrors));
			this._setSyncState({ kind: 'error' });
		} else {
			vscode.window.showInformationMessage(parts.join(', ') + '.');
			this._setSyncState({ kind: 'up-to-date', syncedCount: this._getLocalSyncedCount() });
		}

		this._telemetryService.sendMSFTTelemetryEvent('chronicle.cloudSync', {
			operation: 'deleteSessions',
			source: 'commandPalette',
		}, {
			totalRequested: sessionsToDelete.length,
			localDeleted,
			cloudDeleted,
			cloudErrors,
		});
	}

	// ── Delete from cloud + local SQLite (called by sessions window delete action) ─

	/**
	 * Best-effort cloud and local SQLite deletion for the given session IDs.
	 * Called from the sessions window right-click delete action — no UI shown.
	 */
	private async _deleteSessionsFromCloud(sessionIds: string[]): Promise<void> {
		if (!sessionIds || sessionIds.length === 0) {
			return;
		}

		// Ensure cloud session ID store is loaded from disk
		await this._cloudSessions.load();

		const cloudEnabled = this._configService.getNonExtensionConfig<boolean>('chat.sessionSync.enabled') ?? false;

		for (const sessionId of sessionIds) {
			// Delete from local SQLite store
			try {
				this._sessionStore.deleteSession(sessionId);
			} catch {
				// Best effort
			}

			// Delete from cloud only when session sync is enabled
			const wasCloudSynced = this._cloudSessions.has(sessionId);
			if (cloudEnabled && wasCloudSynced) {
				const cached = this._cloudSessions.get(sessionId)!;
				try {
					await this._cloudClient.deleteSession(cached.cloudTaskId);
				} catch {
					// Best effort — don't block the caller
				}
			}

			// Remove from in-memory caches
			this._cloudSessions.delete(sessionId);
			this._translationStates.delete(sessionId);
			this._disabledSessions.delete(sessionId);
			this._rateLimitedSessions.delete(sessionId);
		}
		this._invalidateLocalSyncedCount();
		this._setSyncState({ kind: 'up-to-date', syncedCount: this._getLocalSyncedCount() });
	}

	// ── Cloud reindex (called from /chronicle reindex) ─────────────────────────

	/**
	 * Reindex all local sessions to the cloud. Creates cloud sessions for
	 * any local sessions not yet synced, uploads their events, and triggers
	 * a bulk analytics backfill.
	 *
	 * Returns undefined when cloud reindex is not applicable (cloud disabled,
	 * no consent, no repo).
	 */
	private async _reindexCloud(
		reportProgress: (msg: string) => void,
		commandToken: vscode.CancellationToken,
	): Promise<CloudReindexResult | undefined> {
		const consent = this._syncConsent.value;
		if (!consent || commandToken.isCancellationRequested) {
			return undefined;
		}
		const token = consent.token;

		// Reconcile with cloud to know which sessions already exist (lazy, once per window)
		await this._reconcileWithCloud(token);
		if (token.isCancellationRequested || commandToken.isCancellationRequested) {
			return undefined;
		}

		const repo = await this._resolveRepository();
		if (!repo || token.isCancellationRequested || commandToken.isCancellationRequested) {
			return undefined;
		}

		const repoNwo = `${repo.owner}/${repo.repo}`;
		if (!this._indexingPreference.hasCloudConsent(repoNwo)) {
			return undefined;
		}

		const indexingLevel = this._indexingPreference.getStorageLevel(repoNwo);
		if (indexingLevel === 'local') {
			return undefined;
		}

		const cloudIndexingLevel = indexingLevel === 'repo_and_user' ? 'repo_and_user' as const : 'user' as const;

		const result = await reindexCloudSessions(
			this._cloudClient,
			this._cloudSessions,
			this._debugLogService,
			repo.repoIds.ownerId,
			repo.repoIds.repoId,
			cloudIndexingLevel,
			reportProgress,
			commandToken,
			nwo => !this._indexingPreference.hasCloudConsent(nwo),
			token,
		);
		if (token.isCancellationRequested) {
			return undefined;
		}

		// Update sync state with new count
		this._invalidateLocalSyncedCount();
		this._setSyncState({ kind: 'up-to-date', syncedCount: this._getLocalSyncedCount() });

		this._telemetryService.sendMSFTTelemetryEvent('chronicle.cloudSync', {
			operation: 'reindex',
		}, {
			created: result.created,
			failed: result.failed,
			eventsUploaded: result.eventsUploaded,
			backfillQueued: result.backfillQueued,
		});

		return result;
	}

	// ── Span handling ────────────────────────────────────────────────────────────

	private _handleSpan(span: ICompletedSpanData, token: CancellationToken): void {
		try {
			// For sub-agent spans, fold events into the parent session so they
			// appear as one continuous timeline in the cloud rather than
			// surfacing each sub-agent invocation as its own standalone session.
			const parentChatSessionId = span.attributes[CopilotChatAttr.PARENT_CHAT_SESSION_ID] as string | undefined;
			const ownChatSessionIdAttr = span.attributes[CopilotChatAttr.CHAT_SESSION_ID] as string | undefined;
			const ownChatSessionId = ownChatSessionIdAttr
				?? (span.attributes[GenAiAttr.CONVERSATION_ID] as string | undefined)
				?? (span.attributes[CopilotChatAttr.SESSION_ID] as string | undefined);
			const sessionId = parentChatSessionId ?? ownChatSessionId;
			const subagentId = parentChatSessionId ? ownChatSessionId : undefined;
			// A real VS Code chat session id is required to safely buffer CHAT spans;
			// gen_ai.conversation.id / session.id fallbacks belong to non-chat callers
			// that will never produce a matching INVOKE_AGENT to replay against.
			const hasRealChatSessionId = parentChatSessionId !== undefined || ownChatSessionIdAttr !== undefined;
			const operationName = span.attributes[GenAiAttr.OPERATION_NAME] as string | undefined;
			if (!sessionId || this._disabledSessions.has(sessionId)) {
				return;
			}

			// Only start tracking on invoke_agent (real user interaction).
			// Sub-agent invoke_agent spans must never initialize the parent: child spans
			// typically complete before their parent, and using a sub-agent span as the
			// init trigger would seed sessionSource/firstCloudWriteSessionSource and
			// telemetry from the sub-agent's AGENT_NAME instead of the parent's.
			if (!this._cloudSessions.has(sessionId)
				&& !this._initializingSessions.has(sessionId)
				&& !this._rateLimitedSessions.has(sessionId)) {
				if (operationName === GenAiOperationName.CHAT) {
					// CHAT spans (LLM calls) complete before their parent invoke_agent.
					// Buffer them so usage events aren't lost for the first turn — but
					// only when the span carries a real chat session id; otherwise no
					// INVOKE_AGENT will ever arrive to replay against and the buffer
					// would grow unbounded.
					if (!hasRealChatSessionId) {
						return;
					}
					let pending = this._pendingChatSpans.get(sessionId);
					if (!pending) {
						pending = [];
						this._pendingChatSpans.set(sessionId, pending);
					}
					if (pending.length >= MAX_PENDING_CHAT_SPANS_PER_SESSION) {
						pending.shift();
					}
					pending.push({ span, subagentId });
					return;
				}
				if (operationName !== GenAiOperationName.INVOKE_AGENT || subagentId) {
					return;
				}
				// Trigger lazy initialization — don't await, buffer events in the meantime
				this._initializeSession(sessionId, span, token);
			}

			// Translate span to cloud events
			const state = this._getOrCreateTranslationState(sessionId);
			const context = this._extractContext(span);
			const events = translateSpan(span, state, context, subagentId);

			if (events.length > 0) {
				this._bufferEvents(sessionId, events);
			}

			// Replay any CHAT spans that arrived before session initialization
			if (operationName === GenAiOperationName.INVOKE_AGENT && !subagentId) {
				const pendingChats = this._pendingChatSpans.get(sessionId);
				if (pendingChats) {
					this._pendingChatSpans.delete(sessionId);
					for (const { span: chatSpan, subagentId: chatSubagentId } of pendingChats) {
						const chatEvents = translateSpan(chatSpan, state, context, chatSubagentId);
						if (chatEvents.length > 0) {
							this._bufferEvents(sessionId, chatEvents);
						}
					}
				}
				// Parent INVOKE_AGENT completion marks a turn boundary. Force a fast
				// flush even when the turn produced no terminal event (e.g. cancelled
				// before any tokens streamed) so buffered user.message/session.start
				// don't sit until the 60s safety timer.
				this._scheduleFlush(BATCH_INTERVAL_MS, 'fast');
			}
		} catch {
			// Non-fatal — individual span processing failure
		}
	}

	private _getOrCreateTranslationState(sessionId: string): SessionTranslationState {
		let state = this._translationStates.get(sessionId);
		if (!state) {
			state = createSessionTranslationState();
			this._translationStates.set(sessionId, state);
		}
		return state;
	}

	private _extractContext(span: ICompletedSpanData): WorkingDirectoryContext | undefined {
		const branch = span.attributes[CopilotChatAttr.REPO_HEAD_BRANCH_NAME] as string | undefined;
		const remoteUrl = span.attributes[CopilotChatAttr.REPO_REMOTE_URL] as string | undefined;
		const commitHash = span.attributes[CopilotChatAttr.REPO_HEAD_COMMIT_HASH] as string | undefined;
		if (!branch && !remoteUrl) {
			return undefined;
		}
		return {
			repository: remoteUrl,
			branch,
			headCommit: commitHash,
		};
	}

	// ── Secret registration ─────────────────────────────────────────────────────

	/**
	 * Register known authentication tokens as dynamic secrets so they are
	 * redacted from any event data sent to the cloud.
	 */
	private _registerAuthSecrets(): void {
		// GitHub OAuth token
		const githubToken = this._authService.anyGitHubSession?.accessToken;
		if (githubToken) {
			addSecretValues(githubToken);
		}

		// Copilot proxy token (async — register when available)
		this._tokenManager.getCopilotToken().then(token => {
			if (token.token) {
				addSecretValues(token.token);
			}
		}).catch(() => { /* non-fatal */ });
	}

	// ── Lazy session initialization ──────────────────────────────────────────────

	private async _initializeSession(sessionId: string, triggerSpan: ICompletedSpanData, token: CancellationToken): Promise<void> {
		this._initializingSessions.add(sessionId);

		try {
			const sessionSource = (triggerSpan.attributes[GenAiAttr.AGENT_NAME] as string | undefined) ?? 'unknown';

			// Track the source of the very first session for firstWrite telemetry
			if (!this._firstCloudWriteSessionSource) {
				this._firstCloudWriteSessionSource = sessionSource;
			}
			const repo = await this._resolveRepository();
			if (token.isCancellationRequested) {
				return;
			}
			if (!repo) {
				this._disabledSessions.add(sessionId);
				/* __GDPR__
					"chronicle.cloudSync" : {
						"owner": "vijayu",
						"comment": "Tracks cloud sync operations (session init, creation, flush, errors, volume metrics)",
						"operation": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "comment": "The operation performed." },
						"sessionSource": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "comment": "The agent name/source for the session, or unknown if unavailable." },
						"success": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "comment": "Whether the operation succeeded." },
						"error": { "classification": "CallstackOrException", "purpose": "PerformanceAndHealth", "comment": "Truncated error message if failed." },
						"indexingLevel": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "comment": "The indexing level for the session." },
						"droppedEvents": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "isMeasurement": true, "comment": "Number of events in a failed batch." },
						"reason": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "comment": "Reason session was disabled (no_consent, no_repo, init_error, create_error, policy_blocked_cached)." },
						"transition": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "comment": "Circuit breaker state transition (open, half_open, closed)." },
						"eventsCount": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "isMeasurement": true, "comment": "Number of actually submitted events (sum of eventsBySession sizes)." },
						"orphanedCount": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "isMeasurement": true, "comment": "Number of orphaned events not submitted (re-queued or dropped)." },
						"batchDurationMs": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "isMeasurement": true, "comment": "Time to submit batch in ms." },
						"bufferSize": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "isMeasurement": true, "comment": "Buffer size at time of event." },
						"failureCount": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "isMeasurement": true, "comment": "Consecutive failure count." },
						"droppedCount": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "isMeasurement": true, "comment": "Events dropped due to buffer overflow." },
						"sessionCount": { "classification": "SystemMetaData", "purpose": "PerformanceAndHealth", "isMeasurement": true, "comment": "Number of cloud sessions affected by a policy-blocked or rate-limited response in a flush batch." }
					}
				*/
				this._telemetryService.sendMSFTTelemetryEvent('chronicle.cloudSync', {
					operation: 'sessionDisabled',
					sessionSource,
					reason: 'no_repo',
				});
				return;
			}

			// Only export remotely if the user has cloud consent for this repo
			const repoNwo = `${repo.owner}/${repo.repo}`;

			if (!this._indexingPreference.hasCloudConsent(repoNwo)) {
				this._disabledSessions.add(sessionId);
				this._telemetryService.sendMSFTTelemetryEvent('chronicle.cloudSync', {
					operation: 'sessionDisabled',
					sessionSource,
					reason: 'no_consent',
				});
				return;
			}
			if (this._isOwnerPolicyBlocked(repo.repoIds.ownerId)) {
				this._disabledSessions.add(sessionId);
				this._telemetryService.sendMSFTTelemetryEvent('chronicle.cloudSync', {
					operation: 'sessionDisabled',
					sessionSource,
					reason: 'policy_blocked_cached',
				});
				return;
			}
			await this._createCloudSession(sessionId, repo, this._indexingPreference.getStorageLevel(repoNwo), token);
			if (token.isCancellationRequested) {
				return;
			}
			this._telemetryService.sendMSFTTelemetryEvent('chronicle.cloudSync', {
				operation: 'sessionInit',
				success: 'true',
				sessionSource,
			});
		} catch (err) {

			this._telemetryService.sendMSFTTelemetryErrorEvent('chronicle.cloudSync', {
				operation: 'sessionInit',
				success: 'false',
				error: err instanceof Error ? err.message.substring(0, 100) : 'unknown',
			}, {});
			this._disabledSessions.add(sessionId);
		} finally {
			this._initializingSessions.delete(sessionId);
		}
	}

	private async _createCloudSession(
		sessionId: string,
		repo: GitHubRepository,
		indexingLevel: SessionIndexingLevel,
		token: CancellationToken,
	): Promise<void> {
		const result = await this._cloudClient.createSession(
			repo.repoIds.ownerId,
			repo.repoIds.repoId,
			sessionId,
			indexingLevel === 'repo_and_user' ? 'repo_and_user' : 'user',
			token,
		);

		if (!result.ok) {
			if (token.isCancellationRequested) {
				return;
			}

			if (result.reason === 'policy_blocked') {
				this._telemetryService.sendMSFTTelemetryEvent('chronicle.cloudSync', {
					operation: 'policyBlocked',
				}, {
					sessionCount: 1,
				});
				this._disabledSessions.add(sessionId);
				this._rateLimitedSessions.delete(sessionId);
				this._markOwnerPolicyBlocked(repo.repoIds.ownerId);
			} else if (result.reason === 'rate_limited') {
				this._telemetryService.sendMSFTTelemetryEvent('chronicle.cloudSync', {
					operation: 'rateLimited',
				}, {
					sessionCount: 1,
				});
				// Transient — the client is self-backing-off. Mark for retry so
				// buffered events for this session are not dropped as orphans
				// and a later flush will reattempt initialization.
				this._rateLimitedSessions.add(sessionId);
			} else {
				this._telemetryService.sendMSFTTelemetryErrorEvent('chronicle.cloudSync', {
					operation: 'createCloudSession',
					success: 'false',
					error: result.reason?.substring(0, 100) ?? 'unknown',
				}, {});
				this._disabledSessions.add(sessionId);
				this._rateLimitedSessions.delete(sessionId);
			}
			return;
		}

		if (!result.response.task_id) {
			this._telemetryService.sendMSFTTelemetryErrorEvent('chronicle.cloudSync', {
				operation: 'createCloudSession',
				success: 'false',
				error: 'missing_task_id',
			}, {});
			this._disabledSessions.add(sessionId);
			this._rateLimitedSessions.delete(sessionId);
			return;
		}

		const cloudIds: CloudSessionIds = {
			cloudSessionId: result.response.id,
			cloudTaskId: result.response.task_id,
		};

		this._cloudSessions.set(sessionId, cloudIds);
		this._rateLimitedSessions.delete(sessionId);
		this._invalidateLocalSyncedCount();

		this._telemetryService.sendMSFTTelemetryEvent('chronicle.cloudSync', {
			operation: 'createCloudSession',
			success: 'true',
			indexingLevel,
		});
	}

	/** Returns true if the owner is currently within the policy-blocked TTL window. */
	private _isOwnerPolicyBlocked(ownerId: number): boolean {
		const expiry = this._policyBlockedUntilByOwner.get(ownerId);
		if (expiry === undefined) {
			return false;
		}
		if (Date.now() >= expiry) {
			this._policyBlockedUntilByOwner.delete(ownerId);
			return false;
		}
		return true;
	}

	/** Record a policy-blocked response for an owner and show the user a one-time notification. */
	private _markOwnerPolicyBlocked(ownerId: number): void {
		this._policyBlockedUntilByOwner.set(ownerId, Date.now() + POLICY_BLOCKED_TTL_MS);
		this._showPolicyBlockedNotification();
	}

	private _showPolicyBlockedNotification(): void {
		if (this._policyNotificationShown) {
			return;
		}
		this._policyNotificationShown = true;
		void vscode.window.showInformationMessage(
			vscode.l10n.t('Cloud sync for chat session insights is disabled for this workspace by your organization\'s policy.')
		);
	}

	/**
	 * Resolve the GitHub repository context (cached after first resolution).
	 * Uses the active git repository to get owner/repo names, then resolves
	 * numeric IDs via the GitHub REST API.
	 */
	private async _resolveRepository(): Promise<GitHubRepository | undefined> {
		if (this._repositoryResolved) {
			return this._repository;
		}
		this._repositoryResolved = true;

		try {
			const repoContext = this._gitService.activeRepository?.get();
			if (!repoContext) {
				return undefined;
			}

			const repoInfo = getGitHubRepoInfoFromContext(repoContext);
			if (!repoInfo) {
				return undefined;
			}

			const { id: repoId } = repoInfo;
			const apiResponse = await this._githubRepoService.getRepositoryInfo(repoId.org, repoId.repo);

			this._repository = {
				owner: repoId.org,
				repo: repoId.repo,
				repoIds: {
					ownerId: apiResponse.owner.id,
					repoId: apiResponse.id,
				},
			};
			return this._repository;
		} catch (err) {

			this._telemetryService.sendMSFTTelemetryErrorEvent('chronicle.cloudSync', {
				operation: 'resolveRepository',
				success: 'false',
				error: err instanceof Error ? err.message.substring(0, 100) : 'unknown',
			}, {});
			return undefined;
		}
	}

	// ── Session disposal ─────────────────────────────────────────────────────────

	private _handleSessionDispose(sessionId: string): void {
		// Note: VS Code fires onDidDisposeChatSession routinely (opening a new
		// chat disposes the previous editor view) — it is not a true session
		// shutdown. Emitting `session.shutdown` here would cause the cloud UI
		// to hide the session as completed.
		this._translationStates.delete(sessionId);
		this._disabledSessions.delete(sessionId);
		this._initializingSessions.delete(sessionId);
		this._pendingChatSpans.delete(sessionId);
		this._rateLimitedSessions.delete(sessionId);
		// Keep _cloudSessions entry — the cloud session ID mapping is needed
		// for future delete operations (e.g. sidebar delete fires after dispose).
	}

	// ── Buffering ────────────────────────────────────────────────────────────────

	/**
	 * Buffer events, drop streaming deltas, and schedule a flush.
	 *
	 * Scheduling cadence:
	 * - terminal event present in the batch → fast flush ({@link BATCH_INTERVAL_MS})
	 * - buffer at/over {@link MAX_EVENTS_PER_FLUSH} → fast flush
	 * - otherwise → safety flush ({@link SAFETY_INTERVAL_MS})
	 */
	private _bufferEvents(chatSessionId: string, events: SessionEvent[]): void {
		let hasTerminal = false;
		for (const event of events) {
			if (STREAMING_EVENT_TYPES.has(event.type)) {
				continue;
			}
			this._eventBuffer.push({ chatSessionId, event });
			if (!hasTerminal && isTerminalFlushEvent(event)) {
				hasTerminal = true;
			}
		}

		if (this._eventBuffer.length === 0) {
			return;
		}

		// Hard cap — drop oldest events
		if (this._eventBuffer.length > MAX_BUFFER_SIZE) {
			const dropped = this._eventBuffer.length - MAX_BUFFER_SIZE;
			this._eventBuffer.splice(0, dropped);
			this._telemetryService.sendMSFTTelemetryEvent('chronicle.cloudSync', {
				operation: 'bufferDrop',
			}, {
				droppedCount: dropped,
				bufferSize: MAX_BUFFER_SIZE,
			});
		}

		if (hasTerminal || this._eventBuffer.length >= this._getMaxEventsPerFlush()) {
			this._scheduleFlush(BATCH_INTERVAL_MS, 'fast');
		} else {
			this._scheduleFlush(this._getSafetyIntervalMs(), 'safety');
		}
	}

	// ── Flush scheduling ─────────────────────────────────────────────────────────

	/**
	 * Schedule a one-shot flush. Upgrade-only: a pending fast flush is never
	 * downgraded by a later safety request.
	 */
	private _scheduleFlush(intervalMs: number, kind: 'fast' | 'safety'): void {

		if (this._flushTimer !== undefined) {
			if (kind === 'safety' || this._flushTimerKind === 'fast') {
				return;
			}
			clearTimeout(this._flushTimer);
		}

		this._flushTimerKind = kind;
		this._flushTimer = setTimeout(() => {
			this._flushTimer = undefined;
			this._flushTimerKind = undefined;
			this._flushBatch().catch(err => {

				this._telemetryService.sendMSFTTelemetryErrorEvent('chronicle.cloudSync', {
					operation: 'flush',
					success: 'false',
					error: err instanceof Error ? err.message.substring(0, 100) : 'unknown',
				}, {});
			});
		}, intervalMs);
	}

	private _stopFlushTimer(): void {
		if (this._flushTimer !== undefined) {
			clearTimeout(this._flushTimer);
			this._flushTimer = undefined;
			this._flushTimerKind = undefined;
		}
	}

	// ── Batch flush ──────────────────────────────────────────────────────────────

	private async _flushBatch(): Promise<void> {
		const token = this._syncConsent.value?.token;
		if (!token || token.isCancellationRequested || this._isFlushing) {
			return;
		}

		if (this._eventBuffer.length === 0) {
			return;
		}

		if (!this._circuitBreaker.canRequest()) {
			if (this._eventBuffer.length > MAX_BUFFER_SIZE) {
				const dropped = this._eventBuffer.length - MAX_BUFFER_SIZE;
				this._eventBuffer.splice(0, dropped);
			}
			// Re-arm at the safety cadence so buffered events are retried once the
			// breaker transitions to HALF_OPEN, even if no new spans arrive.
			this._scheduleFlush(this._getSafetyIntervalMs(), 'safety');
			return;
		}

		// Skip the whole flush while the client is in rate-limit backoff. Calls
		// would short-circuit anyway, but doing nothing here avoids the
		// splice/unshift churn on each timer tick. _bufferEvents still enforces
		// MAX_BUFFER_SIZE so memory stays bounded.
		if (this._cloudClient.isRateLimited()) {
			// Release the probe slot consumed by canRequest() above so we don't
			// burn it on a flush we never actually attempted.
			this._circuitBreaker.cancelProbe();
			// Re-arm at the safety cadence so buffered events are retried once the
			// client's Retry-After window elapses, even if no new spans arrive.
			this._scheduleFlush(this._getSafetyIntervalMs(), 'safety');
			return;
		}

		this._isFlushing = true;
		const batch = this._eventBuffer.splice(0, this._getMaxEventsPerFlush());
		const batchStart = Date.now();
		const uniqueSessionsInBatch = new Set(batch.map(e => e.chatSessionId)).size;
		this._setSyncState({ kind: 'syncing', sessionCount: uniqueSessionsInBatch });

		let flushFailed = false;
		try {
			// Group events by chat session ID for correct cloud session routing
			const eventsBySession = new Map<string, { events: SessionEvent[]; chatSessionIds: Set<string>; entries: typeof batch }>();
			const orphanedEntries: typeof batch = [];

			for (const entry of batch) {
				const cloudIds = this._cloudSessions.get(entry.chatSessionId);
				if (cloudIds) {
					const slot = eventsBySession.get(cloudIds.cloudSessionId);
					if (slot) {
						slot.events.push(entry.event);
						slot.chatSessionIds.add(entry.chatSessionId);
						slot.entries.push(entry);
					} else {
						eventsBySession.set(cloudIds.cloudSessionId, {
							events: [entry.event],
							chatSessionIds: new Set([entry.chatSessionId]),
							entries: [entry],
						});
					}
				} else {
					orphanedEntries.push(entry);
				}
			}

			// Retry cloud-session creation for any session previously marked
			// rate-limited that now has buffered events. The client short-circuits
			// while still in backoff, so this is cheap when the limit hasn't lifted.
			if (this._rateLimitedSessions.size > 0 && this._repository) {
				const repo = this._repository;
				const level = this._indexingPreference.getStorageLevel(`${repo.owner}/${repo.repo}`);
				const pending = new Set(orphanedEntries.map(e => e.chatSessionId));
				const toRetry = [...this._rateLimitedSessions].filter(id =>
					pending.has(id) && !this._initializingSessions.has(id)
				);
				for (const sessionId of toRetry) {
					await this._createCloudSession(sessionId, repo, level, token);
					if (token.isCancellationRequested) {
						return;
					}
				}
			}

			// Re-queue events with no cloud session (session not initialized yet),
			// but drop events for sessions that have been disabled (init failed).
			if (orphanedEntries.length > 0) {
				const requeue = orphanedEntries.filter(e =>
					!this._disabledSessions.has(e.chatSessionId)
					&& (this._initializingSessions.has(e.chatSessionId)
						|| this._cloudSessions.has(e.chatSessionId)
						|| this._rateLimitedSessions.has(e.chatSessionId))
				);
				if (requeue.length > 0) {
					this._eventBuffer.unshift(...requeue);
				}
			}

			// Submit each session's events to the correct cloud session
			let hadTransientError = false;
			let policyBlockedSessions = 0;
			let rateLimitedSessions = 0;
			let submittedCount = 0;
			const requeueOnRateLimit: typeof batch = [];
			for (const [cloudSessionId, slot] of eventsBySession) {
				submittedCount += slot.events.length;
				const filteredEvents = slot.events.map(e => filterSecretsFromObj(e));
				const result = await this._cloudClient.submitSessionEvents(cloudSessionId, filteredEvents, token);
				if (token.isCancellationRequested) {
					return;
				}
				if (result.ok) {
					continue;
				}
				if (result.reason === 'policy_blocked') {
					policyBlockedSessions++;
					// Disable the affected chat session(s) so further events are dropped.
					for (const chatSessionId of slot.chatSessionIds) {
						this._disabledSessions.add(chatSessionId);
					}
					if (this._repository) {
						this._markOwnerPolicyBlocked(this._repository.repoIds.ownerId);
					}
				} else if (result.reason === 'rate_limited') {
					// Client is already self-backing-off; don't trip the circuit breaker.
					// Requeue the unsent events so they're retried after the backoff, and
					// fall into the safety cadence (60s) so we don't busy-poll the
					// isRateLimited() flag at the fast batch interval until it lifts.
					rateLimitedSessions++;
					requeueOnRateLimit.push(...slot.entries);
					flushFailed = true;
				} else {
					hadTransientError = true;
				}
			}

			if (requeueOnRateLimit.length > 0) {
				this._eventBuffer.unshift(...requeueOnRateLimit);
			}

			const allSuccess = !hadTransientError && policyBlockedSessions === 0 && rateLimitedSessions === 0;

			if (allSuccess && eventsBySession.size > 0) {
				this._circuitBreaker.recordSuccess();

				this._telemetryService.sendMSFTTelemetryEvent('chronicle.cloudSync', {
					operation: 'batchSuccess',
				}, {
					eventsCount: submittedCount,
					orphanedCount: orphanedEntries.length,
					batchDurationMs: Date.now() - batchStart,
					bufferSize: this._eventBuffer.length,
				}); if (!this._firstCloudWriteLogged) {
					this._firstCloudWriteLogged = true;

					this._telemetryService.sendMSFTTelemetryEvent('chronicle.cloudSync', {
						operation: 'firstWrite',
						sessionSource: this._firstCloudWriteSessionSource ?? 'unknown',
					}, {});
				}
			} else if (hadTransientError) {
				this._circuitBreaker.recordFailure();
				this._setSyncState({ kind: 'error' });
				flushFailed = true;

				this._telemetryService.sendMSFTTelemetryEvent('chronicle.cloudSync', {
					operation: 'flushFailure',
				}, {
					failureCount: this._circuitBreaker.getFailureCount(),
					eventsCount: submittedCount,
					orphanedCount: orphanedEntries.length,
					bufferSize: this._eventBuffer.length,
				});
			} else {
				// Nothing failed but there was also nothing to submit (eg. all
				// entries were orphans, or only policy/rate-limited sessions).
				// Release any probe slot consumed by canRequest() so HALF_OPEN
				// can probe again on the next tick instead of waiting for the
				// probe timeout.
				this._circuitBreaker.cancelProbe();
			}

			if (policyBlockedSessions > 0) {
				// Policy responses are expected — do not count as circuit breaker failures.
				this._telemetryService.sendMSFTTelemetryEvent('chronicle.cloudSync', {
					operation: 'policyBlocked',
				}, {
					sessionCount: policyBlockedSessions,
				});
			}

			if (rateLimitedSessions > 0) {
				this._telemetryService.sendMSFTTelemetryEvent('chronicle.cloudSync', {
					operation: 'rateLimited',
				}, {
					sessionCount: rateLimitedSessions,
				});
			}

			if (!hadTransientError) {
				this._setSyncState({ kind: 'up-to-date', syncedCount: this._getLocalSyncedCount() });
			}
		} catch (err) {
			if (token.isCancellationRequested) {
				return;
			}
			// Re-queue on unexpected error
			this._eventBuffer.unshift(...batch);
			this._circuitBreaker.recordFailure();
			flushFailed = true;

			this._telemetryService.sendMSFTTelemetryErrorEvent('chronicle.cloudSync', {
				operation: 'flushBatch',
				success: 'false',
				error: err instanceof Error ? err.message.substring(0, 100) : 'unknown',
			}, { droppedEvents: batch.length });
			this._setSyncState({ kind: 'error' });
		} finally {
			this._isFlushing = false;
			if (token.isCancellationRequested) {
				this._circuitBreaker.cancelProbe();
				if (this._syncConsent.value && this._eventBuffer.length > 0) {
					this._scheduleFlush(BATCH_INTERVAL_MS, 'fast');
				}
			}
		}

		// Re-arm after a flush:
		//  - transient failure or rate limit → back off at safety cadence (60s)
		//    so we don't busy-loop against a failing or throttled endpoint;
		//    the circuit breaker (for failures) and the client's own backoff
		//    (for rate limits) still gate the actual request independently
		//  - buffer still has work (re-queued orphans) → fast flush
		//  - otherwise, keep a safety timer running while any cloud session is active
		//    so late spans are caught even without a terminal event
		if (flushFailed && this._eventBuffer.length > 0) {
			this._scheduleFlush(this._getSafetyIntervalMs(), 'safety');
		} else if (this._eventBuffer.length > 0) {
			this._scheduleFlush(BATCH_INTERVAL_MS, 'fast');
		} else if (this._cloudSessions.size > 0) {
			this._scheduleFlush(this._getSafetyIntervalMs(), 'safety');
		}
	}

}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { AgentInfo, McpServerStatus, PermissionMode, Query, SDKMessage, SDKUserMessage, SlashCommand, WarmQuery } from '@anthropic-ai/claude-agent-sdk';
import { CancellationError, isCancellationError } from '../../../../base/common/errors.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, IReference, toDisposable } from '../../../../base/common/lifecycle.js';
import { StopWatch } from '../../../../base/common/stopwatch.js';
import { URI } from '../../../../base/common/uri.js';
import { IInstantiationService } from '../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../log/common/log.js';
import { ClaudeRuntimeEffortLevel } from '../../common/claudeModelConfig.js';
import { AgentSignal, type IAgentChatOwnerRef } from '../../common/agent.js';
import type { IAgentHostClientTelemetryContext } from '../../common/agentHostTelemetry.js';
import { ISessionDatabase } from '../../common/sessionDataService.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { DeferredPromise, Queue } from '../../../../base/common/async.js';
import { resolveSdkModelId } from './claudeModelSelection.js';
import { ClaudePromptQueue, IPendingSdkMessage } from './claudePromptQueue.js';
import type { ClaudeTransport } from './claudeProxyService.js';
import { ClaudeSdkMessageRouter } from './claudeSdkMessageRouter.js';
import type { SubagentRegistry } from './claudeSubagentRegistry.js';
import type { SessionClientToolsModel } from './clientTools/claudeSessionClientToolsModel.js';

/**
 * The inputs a rebuilt runtime was launched with. The pipeline does not read
 * them; it hands them back through {@link IRematerializer.acceptLaunch} once it
 * adopts that runtime.
 */
export interface IClaudeLaunch {
	readonly transport: ClaudeTransport;
	readonly owner: URI;
	readonly mcpLaunchEnablementRevision: number;
}

/**
 * Rebuilds the SDK subprocess without re-firing `onDidMaterializeChat`.
 * Use resume mode only for an existing conversation, not a fresh chat rebuilt before its first send.
 */
export interface IRematerializer {
	rematerialize(reason: 'restart' | 'recover'): Promise<{ readonly warm: WarmQuery; readonly abortController: AbortController; readonly launch: IClaudeLaunch }>;
	/**
	 * Called once the pipeline has adopted the runtime that {@link rematerialize}
	 * returned, with that call's `launch`. Not called for a rebuild the pipeline
	 * discards.
	 */
	acceptLaunch(launch: IClaudeLaunch): void;
}

interface IInterruptFailure {
	readonly error: unknown;
}

/**
 * Owns one SDK Query lifecycle for a Claude session. Knows nothing about
 * protocol turns, the workbench mapper, file-edit observers, or
 * permission registries — the consuming session subscribes to
 * {@link onDidProduceSignal} and fans out to its own collaborators.
 *
 * Responsibilities:
 *   • Hold the {@link WarmQuery} + {@link AbortController} for the
 *     active SDK subprocess. Both are mutable: rebind on abort/crash
 *     recovery via the supplied {@link IRematerializer}.
 *   • Drive a {@link ClaudePromptQueue} whose iterable is handed to
 *     `WarmQuery.query()`.
 *   • Apply the current model / effort / permissionMode to the SDK
 *     eagerly when the consumer calls {@link setModel} /
 *     {@link setEffort} / {@link setPermissionMode}. The SDK only takes
 *     these into account on the NEXT user request, so mid-turn calls
 *     are safe — no need to align the SDK setter with the prompt yield.
 *     Re-applied to a fresh Query on rebind.
 *   • Drain the SDK message stream, dispatch each message to the
 *     {@link ClaudeSdkMessageRouter}, settle the matching entry's
 *     deferred on `result`, and emit `ChatTurnComplete` only when
 *     the queue fully drains (intermediate results during steering
 *     preemption do NOT fire turn-complete — CONTEXT.md M10).
 *
 * Disposing the pipeline aborts the controller (terminating the SDK
 * subprocess per `sdk.d.ts:982`) and async-disposes the WarmQuery.
 */
/**
 * Snapshot of everything the SDK has currently resolved for this
 * session. Returned by {@link ClaudeSdkPipeline.snapshotResolvedCustomizations}.
 */
export interface ISdkResolvedCustomizations {
	readonly commands: readonly SlashCommand[];
	readonly agents: readonly AgentInfo[];
	readonly mcpServers: readonly McpServerStatus[];
	/**
	 * Native plugins the live session actually loaded, as reported by the
	 * SDK `system/init` message. Used to filter the disk-discovered native
	 * plugins post-materialize: a plugin declared in `enabledPlugins` but
	 * absent here (bad path, manifest error, untrusted workspace) is hidden.
	 *
	 * `source` is the plugin id (`<plugin>@<marketplace>`) and is the
	 * authoritative match key — the SDK's `path` is unreliable for
	 * workspace-`local`-scoped plugins (it can report a non-cache path). The
	 * SDK `.d.ts` types the element as `{ name, path }` but the runtime adds
	 * `source`, so it is captured as optional.
	 */
	readonly plugins: readonly { readonly name: string; readonly path: string; readonly source?: string }[];
}

export class ClaudeSdkPipeline extends Disposable {
	/**
	 * Phase 11 — snapshot the SDK's currently-resolved customization
	 * surface (slash commands / skills, subagents, MCP servers). This
	 * is the SDK's view of "what does this session actually have
	 * access to right now" — covers everything the SDK loaded itself
	 * (`~/.claude/**`, `.claude/agents/`, `settings.json` MCP) AND
	 * anything we fed in via `Options.plugins`. The host overlays
	 * client-side enablement separately.
	 */
	async snapshotResolvedCustomizations(): Promise<ISdkResolvedCustomizations> {
		const query = await this._ensureQueryBound();
		const [commands, agents, mcpServers] = await Promise.all([
			query.supportedCommands(),
			query.supportedAgents(),
			query.mcpServerStatus(),
		]);
		return { commands, agents, mcpServers, plugins: this._initPlugins };
	}

	/** Returns the original configured names of the live session's MCP servers. */
	async getMcpServerNames(): Promise<readonly string[]> {
		const query = await this._ensureQueryBound();
		return (await query.mcpServerStatus()).map(server => server.name);
	}

	async startMcpServer(serverName: string): Promise<boolean> {
		const query = await this._ensureQueryBound();
		return this._applyMcpServerEnablement(query, serverName, true);
	}

	async stopMcpServer(serverName: string): Promise<boolean> {
		const query = await this._ensureQueryBound();
		return this._applyMcpServerEnablement(query, serverName, false);
	}

	async reconcileMcpServerEnablement(desired: ReadonlyMap<string, boolean>): Promise<boolean> {
		const query = await this._ensureQueryBound();
		const observed = new Map((await query.mcpServerStatus()).map(server => [server.name, server.status !== 'disabled']));
		for (const [serverName, enabled] of desired) {
			// `desired` is session-scoped state, so it can name servers this
			// particular chat's query does not have (another chat that has not
			// finished connecting its servers, or a chat created after the
			// session state was published). Toggling one of those always fails
			// with `Server not found: <name>` and would take the turn down with
			// it, so only reconcile servers the live query actually reports.
			const current = observed.get(serverName);
			if (current === undefined || current === enabled) {
				continue;
			}
			if (!await this._applyMcpServerEnablement(query, serverName, enabled)) {
				return false;
			}
		}
		return true;
	}

	private async _applyMcpServerEnablement(query: Query, serverName: string, enabled: boolean): Promise<boolean> {
		if (!query.toggleMcpServer || (enabled && !query.reconnectMcpServer)) {
			return false;
		}
		await query.toggleMcpServer(serverName, enabled);
		if (enabled) {
			await query.reconnectMcpServer!(serverName);
		}
		return true;
	}

	/**
	 * Bind the SDK Query if needed, recovering a dead one first. Mirrors the
	 * gate in {@link send}: if the pipeline is marked for rebind (after an
	 * abort/crash the `_query` handle is retained for teardown but its stream
	 * is dead), rebuild via the rematerializer so pre-flight helpers never
	 * operate on a disposed stream. Then lazily bind if nothing is bound yet.
	 */
	private async _ensureQueryBound(): Promise<Query> {
		await this._whenRebound();
		if (!this._query) {
			this._bindWarmQuery();
			await this._replayCurrentConfig();
		}
		return this._query!;
	}

	/**
	 * Bind a fresh SDK stream off the current warm subprocess. The stream is
	 * long-lived: it spans every turn until a rebind swaps the subprocess (the
	 * prompt iterable parks between turns rather than ending), so {@link _query}
	 * tracks the lifetime of {@link _warm} and is only swapped here.
	 */
	private _bindWarmQuery(): Query {
		const query = this._warm.query(this._queue.iterable);
		this._query = query;
		this._router.resumeEditObservation();
		return query;
	}

	/**
	 * The SDK stream bound to the current {@link _warm} subprocess, or
	 * `undefined` before the first bind. Health is tracked separately by
	 * {@link _needsRebind}: a non-`undefined` `_query` with `_needsRebind`
	 * set is a *dead* stream awaiting rebuild. Cleared only on dispose.
	 */
	private _query: Query | undefined;
	private _warm: WarmQuery;
	private _abortController: AbortController;

	private readonly _queue: ClaudePromptQueue;

	/** Flips to `true` on the first `system:init` SDK message. Drives `Options.resume` decisions for downstream phases. */
	private _isResumed = false;

	/**
	 * Native plugins reported by the most recent `system:init` message.
	 * Captured on *every* init (including resume) so the post-materialize
	 * native-plugin filter always reflects the live set. `source` is the
	 * plugin id and is the reliable match key (see {@link ISdkResolvedCustomizations}).
	 */
	private _initPlugins: readonly { readonly name: string; readonly path: string; readonly source?: string }[] = [];

	/** Last model / effort / permission mode applied to the SDK via the runtime setters. Reset on rebind. */
	private _appliedModel: string | undefined;
	private _appliedEffort: ClaudeRuntimeEffortLevel | undefined;
	private _appliedPermissionMode: PermissionMode | undefined;

	/** Current values the consumer has asked for. Replayed to a fresh Query on bind / rebind. */
	private _currentModel: string | undefined;
	private _currentEffort: ClaudeRuntimeEffortLevel | undefined;
	private _currentPermissionMode: PermissionMode | undefined;
	private _permissionModeWrite: { readonly query: Query; done: Promise<void> } | undefined;

	private _rematerializer: IRematerializer | undefined;

	/** Set when the consumer loop ends in error (cancellation OR crash), or when its stream ends while a rebind is pending. Read by {@link send} to trigger rebind. */
	private _needsRebind = false;

	/**
	 * Runs {@link _rebindQuery} calls one at a time so two rebuilds never
	 * replace each other's runtime. An idle queue starts a task synchronously,
	 * so a lone rebind installs its placeholder before its caller returns.
	 * Not disposed with the pipeline: queued rebinds must still run and
	 * observe disposal rather than leave their callers waiting.
	 */
	private readonly _rebinds = new Queue<void>();

	/** Requests still waiting for {@link _rebinds}, so an abort can cancel them before they go on. */
	private readonly _waitingRebinds = new Set<CancellationTokenSource>();

	/** Tracks whether the consumer loop is currently draining {@link _query}. */
	private _consumerLoopRunning = false;

	private readonly _onDidProduceSignal = this._register(new Emitter<AgentSignal>());
	/**
	 * Single fan-out for every {@link AgentSignal} this session produces:
	 *   • Router-mapped per-message signals (response parts, tool calls,
	 *     pending confirmations, etc.).
	 *   • `ChatTurnComplete` action, fired when the LAST entry in the
	 *     queue drains via `result` (intermediate results during steering
	 *     preempt do NOT fire — CONTEXT.md M10).
	 *   • `steering_consumed` signal, fired the moment the iterable yields
	 *     a steering entry to the SDK.
	 */
	readonly onDidProduceSignal: Event<AgentSignal> = this._onDidProduceSignal.event;

	private readonly _router: ClaudeSdkMessageRouter;

	constructor(
		readonly sessionId: string,
		readonly chatChannelUri: URI,
		owner: IAgentChatOwnerRef,
		resource: URI,
		warm: WarmQuery,
		abortController: AbortController,
		dbRef: IReference<ISessionDatabase>,
		subagents: SubagentRegistry,
		clientTools: SessionClientToolsModel | undefined = undefined,
		@IInstantiationService instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._warm = warm;
		this._abortController = abortController;
		this._queue = this._register(instantiationService.createInstance(
			ClaudePromptQueue,
			sessionId,
			abortController.signal,
		));
		this._register(this._queue.onDidYieldSteering(pendingId => this._onDidProduceSignal.fire({
			kind: 'steering_consumed',
			chat: this.chatChannelUri,
			id: pendingId,
		})));
		this._router = this._register(instantiationService.createInstance(
			ClaudeSdkMessageRouter, chatChannelUri, owner, resource, dbRef, subagents, clientTools,
		));
		this._register(this._router.onDidProduceSignal(s => this._onDidProduceSignal.fire(s)));
		// Dispose chain → abort → SDK cleanup. Reads the *current*
		// `_abortController` so a swap aborts the live subprocess.
		this._register(toDisposable(() => this._abortController.abort()));
		this._register(toDisposable(() => this._cancelWaitingRebinds()));
		this._register(toDisposable(() => {
			void Promise.resolve(this._warm[Symbol.asyncDispose]()).catch((err: unknown) =>
				this._logService.warn(`[ClaudeSdkPipeline] WarmQuery dispose failed: ${err}`));
		}));
	}

	get isResumed(): boolean { return this._isResumed; }

	/** Keeps shutdown completion separate from the interruption error reported to the abort caller. */
	private _abortOperation: {
		readonly controller: AbortController;
		readonly shutdown: Promise<IInterruptFailure | undefined>;
		readonly result: Promise<void>;
	} | undefined;

	get isAborted(): boolean { return !!this._abortOperation || this._abortController.signal.aborted; }

	/**
	 * Whether a turn is currently in flight or queued. False between turns (the
	 * warm query parks with a drained queue). Used by non-destructive idle
	 * release to avoid tearing the pipeline down mid-turn.
	 */
	get hasActiveTurn(): boolean { return !this._queue.isEmpty; }

	/**
	 * Record a workbench result for a client tool call of the running turn.
	 * Returns `false` when the turn was aborted or crashed, or when the call
	 * is unknown or its result was already accepted.
	 */
	acceptClientToolResult(toolUseId: string): boolean {
		return !this._needsRebind && !this.isAborted && this._router.acceptClientToolResult(toolUseId);
	}

	/**
	 * Abort the live SDK subprocess and **await its actual exit**.
	 *
	 * `WarmQuery[Symbol.asyncDispose]()` calls the query's `close()`, which
	 * *fires* the SDK cleanup but does not await it — so it returns while the
	 * subprocess is still shutting down (and still re-flushing its transcript).
	 * `Query.return()` awaits the same (memoized) cleanup, which in turn awaits
	 * `transport.waitForExit()` — the OS process actually exiting after its
	 * final transcript flush. Awaiting that is what lets a caller safely reuse
	 * the `--session-id` (the CLI rejects a fresh spawn while `<id>.jsonl`
	 * still exists, and the dying process would otherwise recreate it).
	 */
	async shutdownAndWait(): Promise<void> {
		this._cancelWaitingRebinds();
		this._abortController.abort();
		await this._router.stopEditObservation();
		try {
			await this._warm[Symbol.asyncDispose]();
			await this._query?.return(undefined);
		} catch (err) {
			this._logService.warn(`[ClaudeSdkPipeline:${this.sessionId}] shutdownAndWait: teardown failed`, err);
		}
	}

	pruneTurnsAfter(database: ISessionDatabase, turnId: string): Promise<void> {
		return this._router.pruneTurnsAfter(database, turnId);
	}

	/**
	 * Phase 10 \u2014 narrow public wrapper around the internal
	 * {@link _rebindQuery} so the owning `ClaudeAgentSession` can drive a
	 * yield-restart without exposing the private rebind machinery to
	 * every collaborator.
	 */
	rebindForRestart(): Promise<void> {
		return this._queueRebind(() => this._rebindQuery('restart'));
	}

	/**
	 * Waits until no rebind is queued or in flight, recovering the query if
	 * it is still marked dead, so the caller uses the runtime that is current
	 * once every rebind has settled. The old stream ends while a rebind is in
	 * flight, so deciding before waiting would start a second rebuild. Callers
	 * wait for the queue to drain rather than queueing, so they never wait on
	 * each other. An abort, shutdown or dispose at any point of the wait
	 * cancels it.
	 */
	private async _whenRebound(): Promise<void> {
		const waiting = new CancellationTokenSource();
		this._waitingRebinds.add(waiting);
		try {
			while (this._needsRebind || this._rebinds.size > 0) {
				await (this._rebinds.size > 0
					? this._rebinds.whenIdle()
					: this._rebinds.queue(() => this._rebindQuery('recover')));
				if (waiting.token.isCancellationRequested) {
					throw new CancellationError();
				}
			}
		} finally {
			this._waitingRebinds.delete(waiting);
			waiting.dispose();
		}
	}

	/**
	 * Queues `task` behind the rebinds in flight. A request that is still
	 * waiting when the pipeline is aborted, shut down or disposed is cancelled
	 * and starts nothing; a request made after that runs and recovers.
	 */
	private _queueRebind(task: () => Promise<void>): Promise<void> {
		const waiting = new CancellationTokenSource();
		this._waitingRebinds.add(waiting);
		return this._rebinds.queue(() => {
			this._waitingRebinds.delete(waiting);
			const cancelled = waiting.token.isCancellationRequested;
			waiting.dispose();
			return cancelled ? Promise.reject(new CancellationError()) : task();
		});
	}

	/** Cancels every request still waiting for {@link _rebinds}; the rebind in flight is cancelled by its own placeholder. */
	private _cancelWaitingRebinds(): void {
		for (const waiting of this._waitingRebinds) {
			waiting.cancel();
		}
	}

	/** Attach the session's rebuild command for restart / crash recovery. */
	attachRematerializer(rematerializer: IRematerializer): void {
		this._rematerializer = rematerializer;
	}

	/**
	 * Seed the current + applied config from materialize-time `Options`.
	 * The SDK already starts with these values, so we mark them as both
	 * "current" (what the consumer wants) and "applied" (what the SDK has)
	 * to avoid a redundant `setModel` / `applyFlagSettings` on first use.
	 */
	seedCurrentConfig(model: string | undefined, effort: ClaudeRuntimeEffortLevel | undefined, permissionMode: PermissionMode | undefined): void {
		this._currentModel = model;
		this._currentEffort = effort;
		this._currentPermissionMode = permissionMode;
		this._appliedModel = model;
		this._appliedEffort = effort;
		this._appliedPermissionMode = permissionMode;
	}

	/**
	 * Eagerly push a model change to the SDK. Safe to call mid-turn:
	 * `Query.setModel` takes effect on the SDK's next model request, which
	 * can be a later one of the turn that is running. No-op
	 * if the value is unchanged. Buffered as `_currentModel` until the
	 * Query is bound (and replayed on rebind).
	 */
	async setModel(model: string): Promise<void> {
		this._currentModel = model;
		if (this._query && !this._needsRebind && model !== this._appliedModel) {
			try {
				await this._query.setModel(model);
				this._appliedModel = model;
			} catch (err) {
				this._logService.warn(`[ClaudeSdkPipeline:${this.sessionId}] setModel failed: ${err}`);
			}
		}
	}

	/**
	 * Eagerly push an effort-level change to the SDK via
	 * `applyFlagSettings({ effortLevel })`. Same mid-turn safety as
	 * {@link setModel}.
	 *
	 * `undefined` means "clear the effort the SDK is currently applying" —
	 * issued as `applyFlagSettings({ effortLevel: null })` (sdk.d.ts:2263:
	 * passing `null` clears a key from the flag layer). This is what makes a
	 * switch to a model that does not support reasoning effort (e.g. Haiku)
	 * drop a `'high'` left over from a prior effort-capable model instead of
	 * replaying it onto a model the API will 400 on.
	 */
	async setEffort(effort: ClaudeRuntimeEffortLevel | undefined): Promise<void> {
		this._currentEffort = effort;
		if (this._query && !this._needsRebind && effort !== this._appliedEffort) {
			try {
				await this._query.applyFlagSettings({ effortLevel: effort ?? null });
				this._appliedEffort = effort;
			} catch (err) {
				this._logService.warn(`[ClaudeSdkPipeline:${this.sessionId}] setEffort failed: ${err}`);
			}
		}
	}

	/**
	 * Advance the *desired* model / effort for the NEXT rebind WITHOUT pushing
	 * them to the live Query.
	 *
	 * A cross-transport provider switch is about to discard the running
	 * subprocess (it is pinned to the old transport / credential), so
	 * hot-swapping it via {@link setModel} / {@link setEffort} is pointless —
	 * and would 400 on a model the old transport does not serve. But
	 * {@link _currentModel} / {@link _currentEffort} must still move to the new
	 * selection: after the rebuild, {@link _rebindQuery} resets the applied
	 * cache and {@link _replayCurrentConfig} re-asserts `_currentModel` onto the
	 * fresh Query. The rebuild resumes the transcript, which replays the
	 * pre-switch `/model`; without advancing the buffer here that stale replay
	 * would win and the rebuilt subprocess would silently run the old model on
	 * the new transport (→ `model_not_supported`).
	 */
	bufferConfigForRebind(model: string, effort: ClaudeRuntimeEffortLevel | undefined): void {
		this._currentModel = model;
		this._currentEffort = effort;
	}

	/**
	 * Queue a user prompt for the SDK. Resolves when the matching
	 * `result` message arrives.
	 *
	 * If a previous turn aborted or crashed, this triggers a rebind via
	 * the attached rematerializer before queueing.
	 */
	async send(prompt: SDKUserMessage, turnId: string, clientContext?: IAgentHostClientTelemetryContext): Promise<void> {
		if (this._needsRebind || this._rebinds.size > 0) {
			await this._whenRebound();
		}
		if (this._abortController.signal.aborted) {
			throw new CancellationError();
		}
		if (!this._query) {
			this._bindWarmQuery();
			await this._replayCurrentConfig();
		}
		// The replay only logs failures. Queue the prompt only once the current query has
		// acknowledged the latest requested permission mode. A downgrade can be requested
		// while this waits, for example right as an earlier elevated write is acknowledged.
		while (this._query && !this._needsRebind && (this._permissionModeWrite?.query === this._query || (this._currentPermissionMode !== undefined && this._currentPermissionMode !== this._appliedPermissionMode))) {
			await this._applyCurrentPermissionMode();
		}
		this._ensureConsumerLoop();
		const entry: IPendingSdkMessage = {
			sdkMessage: prompt,
			sdkUuid: typeof prompt.uuid === 'string' ? prompt.uuid : turnId,
			turnId,
			clientContext,
			stopWatch: StopWatch.create(false),
			deferred: new DeferredPromise<void>(),
		};
		return this._queue.push(entry);
	}

	/**
	 * Push a `priority: 'now'` steering message into the iterable. The
	 * caller pre-builds the {@link SDKUserMessage} (the pipeline is SDK
	 * messaging-shaped, not protocol-shaped). `pendingMessageId` is the
	 * protocol `PendingMessage.id` that {@link onSteeringConsumed} will
	 * carry when the SDK accepts the message.
	 *
	 * No-op if the pipeline is aborted or no in-flight / queued request
	 * exists to inherit a `turnId` from (CONTEXT.md M10: steering folds
	 * into the in-progress protocol Turn).
	 */
	injectSteering(prompt: SDKUserMessage, pendingMessageId: string): void {
		if (this._abortController.signal.aborted) {
			this._logService.warn(`[Claude:${this.sessionId}] injectSteering: dropped (controller aborted) id=${pendingMessageId}`);
			return;
		}
		const parent = this._queue.peekParent();
		if (!parent) {
			this._logService.warn(`[Claude:${this.sessionId}] injectSteering: dropped (no in-flight turn) id=${pendingMessageId}`);
			return;
		}
		const sdkUuid = typeof prompt.uuid === 'string' ? prompt.uuid : pendingMessageId;
		// Steering deferreds aren't observed by anyone (the agent's send
		// promise is the original entry's deferred); attach a no-op catch
		// so a `failAll` rejection on abort/crash doesn't surface as an
		// unhandled rejection.
		this._queue.push({
			sdkMessage: prompt,
			sdkUuid,
			turnId: parent.turnId,
			clientContext: parent.clientContext,
			stopWatch: parent.stopWatch,
			deferred: new DeferredPromise<void>(),
			steeringPendingId: pendingMessageId,
		}).catch(() => { /* expected on abort/crash */ });
		this._logService.info(`[Claude:${this.sessionId}] injectSteering: enqueued id=${pendingMessageId} sdkUuid=${sdkUuid}`);
	}

	/** Interrupts the turn before closing its transport, then drains shutdown before recovery. */
	abort(): Promise<void> {
		this._cancelWaitingRebinds();
		const pendingAbort = this._abortOperation;
		if (pendingAbort) {
			if (this._abortController !== pendingAbort.controller) {
				this._abortController.abort();
				this._queue.failAll(new CancellationError());
			}
			return pendingAbort.result;
		}
		if (this._abortController.signal.aborted) {
			return Promise.resolve();
		}
		this._needsRebind = true;
		if (!this._query) {
			this._abortController.abort();
			this._queue.failAll(new CancellationError());
			return Promise.resolve();
		}
		const controller = this._abortController;
		const shutdown = this._interruptAndAbort(this._query, this._warm, controller)
			.finally(() => { this._abortOperation = undefined; });
		const result = (async () => {
			const failure = await shutdown;
			if (failure) {
				throw failure.error;
			}
		})();
		this._abortOperation = { controller, shutdown, result };
		return result;
	}

	private async _interruptAndAbort(query: Query, warm: WarmQuery, controller: AbortController): Promise<IInterruptFailure | undefined> {
		let failure: IInterruptFailure | undefined;
		try {
			await query.interrupt();
		} catch (error) {
			failure = { error };
		}
		controller.abort();
		this._queue.failAll(new CancellationError());
		await warm[Symbol.asyncDispose]();
		await query.return(undefined);
		return failure;
	}

	/**
	 * Forwards to {@link Query.setPermissionMode} once the query is
	 * bound; the value is also remembered so it's re-applied after a
	 * rebind. Permission mode is whole-session (not per-entry).
	 */
	setPermissionMode(mode: PermissionMode): Promise<void> {
		this._currentPermissionMode = mode;
		return this._applyCurrentPermissionMode();
	}

	/**
	 * Applies {@link _currentPermissionMode} to the bound query. At most one
	 * write is in flight per query, and it re-checks the latest requested mode
	 * after each acknowledgement. A request made while a write is in flight, such
	 * as a policy downgrade, is therefore applied instead of being compared
	 * against a mode the SDK has not acknowledged yet.
	 */
	private _applyCurrentPermissionMode(): Promise<void> {
		const query = this._query;
		if (!query || this._needsRebind) {
			return Promise.resolve();
		}
		if (this._permissionModeWrite?.query === query) {
			return this._permissionModeWrite.done;
		}
		if (this._currentPermissionMode === undefined || this._currentPermissionMode === this._appliedPermissionMode) {
			return Promise.resolve();
		}
		const write = { query, done: Promise.resolve() };
		this._permissionModeWrite = write;
		write.done = (async () => {
			try {
				while (this._query === query && !this._needsRebind && this._currentPermissionMode !== undefined && this._currentPermissionMode !== this._appliedPermissionMode) {
					const mode = this._currentPermissionMode;
					await query.setPermissionMode(mode);
					if (this._query === query) {
						this._appliedPermissionMode = mode;
					}
				}
			} finally {
				// Release the write in the continuation that ends the loop, so a request made
				// after the last check starts a new write instead of joining a finished one.
				if (this._permissionModeWrite === write) {
					this._permissionModeWrite = undefined;
				}
			}
		})();
		return write.done;
	}

	private _bindAbortController(controller: AbortController): void {
		this._abortController = controller;
		this._queue.bindAbortSignal(controller.signal);
	}

	private _ensureConsumerLoop(): void {
		if (this._consumerLoopRunning) {
			return;
		}
		this._consumerLoopRunning = true;
		this._runConsumerLoop();
	}

	/**
	 * Runs one {@link _processMessages} pass over the live {@link _query} and,
	 * when it ends, decides whether to hand off to a fresh pass.
	 *
	 * A rebind ({@link _rebindQuery}) swaps in a new `_query` while the loop is
	 * still draining the OLD (now-disposed) one; that old pass then ends with
	 * the "stream ended without a result" guard. Because `_consumerLoopRunning`
	 * stays `true` for the whole handoff, the {@link send} that queued the
	 * post-rebind prompt already saw {@link _ensureConsumerLoop} no-op — so if
	 * this pass just stopped, nothing would ever read the new query and `send`
	 * would hang. Detect the swap (current `_query` differs from the one this
	 * pass bound) and re-arm for it instead. Abort / crash / dispose leave
	 * `_query` cleared (or the store disposed), so they fall through to stop.
	 */
	private _runConsumerLoop(): void {
		const boundQuery = this._query;
		void this._processMessages()
			.catch(err => this._logService.error(`[ClaudeSdkPipeline:${this.sessionId}] _processMessages crashed: ${err}`))
			.finally(() => {
				if (!this._store.isDisposed && this._query && this._query !== boundQuery) {
					this._runConsumerLoop();
				} else {
					this._consumerLoopRunning = false;
				}
			});
	}

	/**
	 * The model to report the usage of a `result` under: the concrete model that the applied selection stands for.
	 * No other message reports usage.
	 */
	private async _resolveUsageModel(message: SDKMessage, query: Query): Promise<string | undefined> {
		if (message.type !== 'result') {
			return undefined;
		}
		const appliedModel = this._appliedModel;
		try {
			return resolveSdkModelId(await query.supportedModels(), appliedModel);
		} catch (err) {
			this._logService.warn(`[ClaudeSdkPipeline:${this.sessionId}] supportedModels failed: ${err}`);
			return appliedModel;
		}
	}

	/**
	 * Push the current model / effort / permissionMode to the SDK if they
	 * diverge from what was last applied. Called after binding a fresh
	 * Query (initial first-send and after rebind). Failures are logged;
	 * {@link send} re-applies the permission mode before queueing a prompt.
	 */
	private async _replayCurrentConfig(): Promise<void> {
		try {
			if (this._currentModel !== undefined && this._currentModel !== this._appliedModel) {
				await this._query?.setModel(this._currentModel);
				this._appliedModel = this._currentModel;
			}
			if (this._currentEffort !== undefined && this._currentEffort !== this._appliedEffort) {
				await this._query?.applyFlagSettings({ effortLevel: this._currentEffort });
				this._appliedEffort = this._currentEffort;
			}
			if (this._currentPermissionMode !== undefined && this._currentPermissionMode !== this._appliedPermissionMode) {
				await this._applyCurrentPermissionMode();
			}
		} catch (err) {
			this._logService.warn(`[ClaudeSdkPipeline:${this.sessionId}] _replayCurrentConfig failed: ${err}`);
		}
	}

	/**
	 * Dispose the dead SDK plumbing and rebuild via the agent-supplied
	 * rematerializer. Re-applies the current model /
	 * effort / permission mode to the fresh Query.
	 */
	private async _rebindQuery(reason: 'restart' | 'recover'): Promise<void> {
		if (this._store.isDisposed) {
			throw new CancellationError();
		}
		if (!this._rematerializer) {
			throw new Error(`ClaudeSdkPipeline.rebind: no rematerializer attached (reason=${reason})`);
		}
		const oldWarm = this._warm;
		const placeholder = new AbortController();
		// Accept recovery cancellation without closing the old prompt stream before interruption.
		this._abortController = placeholder;
		if (this._abortOperation) {
			await this._abortOperation.shutdown;
		}
		if (this._store.isDisposed || placeholder.signal.aborted) {
			throw new CancellationError();
		}
		this._queue.bindAbortSignal(placeholder.signal);
		const built = await this._rematerializer.rematerialize(reason);
		// Dispose may have run while we were awaiting the rematerializer.
		// The dispose chain has already torn down the OLD warm/controller;
		// the freshly-built pair would otherwise leak its subprocess. Mirror
		// the post-await abort gate in `_materializeProvisional`.
		if (this._store.isDisposed) {
			built.abortController.abort();
			void Promise.resolve(built.warm[Symbol.asyncDispose]()).catch((err: unknown) =>
				this._logService.warn(`[ClaudeSdkPipeline:${this.sessionId}] rebind-after-dispose: warm dispose failed: ${err}`));
			throw new CancellationError();
		}
		// Cancellation starts before the old query acknowledges interruption and aborts the placeholder.
		const pendingAbort = this._abortOperation;
		if (placeholder.signal.aborted || pendingAbort) {
			built.abortController.abort();
			void Promise.resolve(built.warm[Symbol.asyncDispose]()).catch((err: unknown) =>
				this._logService.warn(`[ClaudeSdkPipeline:${this.sessionId}] rebind-aborted: warm dispose failed: ${err}`));
			// A pending abort owns old-runtime teardown after its interrupt completes.
			if (!pendingAbort) {
				void Promise.resolve(oldWarm[Symbol.asyncDispose]()).catch((err: unknown) =>
					this._logService.warn(`[ClaudeSdkPipeline:${this.sessionId}] previous WarmQuery dispose failed during aborted rebind: ${err}`));
			}
			this._queue.failAll(new CancellationError());
			this._needsRebind = true;
			throw new CancellationError();
		}
		void Promise.resolve(oldWarm[Symbol.asyncDispose]()).catch((err: unknown) =>
			this._logService.warn(`[ClaudeSdkPipeline:${this.sessionId}] previous WarmQuery dispose failed during rebind: ${err}`));
		this._warm = built.warm;
		this._bindAbortController(built.abortController);
		this._queue.resetForRebind();
		this._needsRebind = false;
		this._rematerializer.acceptLaunch(built.launch);
		// New SDK starts with the materializer's `Options.model` / effort /
		// permissionMode but we don't trust that to match `_currentModel`
		// etc. — reset the applied cache and let `_replayCurrentConfig`
		// push whatever the consumer last set.
		this._appliedModel = undefined;
		this._appliedEffort = undefined;
		this._appliedPermissionMode = undefined;
		this._bindWarmQuery();
		await this._replayCurrentConfig();
	}

	/**
	 * Consumer loop. Drains the SDK iterator, dispatches each message
	 * to the {@link ClaudeSdkMessageRouter} (awaited so async file-edit
	 * observation completes before the next message), settles the head
	 * entry's deferred on `result`, and fires `ChatTurnComplete` only
	 * when the queue fully drains.
	 *
	 * On any uncaught error (cancellation, transport failure, or the
	 * post-loop "stream ended without result" guard) the catch block
	 * rejects every pending entry's deferred with the same error and
	 * marks `_needsRebind=true`. Cancellation is swallowed (don't
	 * rethrow); other errors propagate to the void caller's `.catch` for
	 * logging.
	 *
	 * A stream that ends while a rebind is pending and no prompt awaits a
	 * result also marks `_needsRebind=true`, without raising an error.
	 */
	private async _processMessages(): Promise<void> {
		const query = this._query;
		const signal = this._abortController.signal;
		if (!query) {
			throw new Error('ClaudeSdkPipeline._processMessages called before query was bound');
		}
		try {
			for await (const message of query) {
				if (signal.aborted || this._needsRebind || this._query !== query) {
					continue;
				}
				if (message.type === 'system' && message.subtype === 'init') {
					// Capture the loaded native-plugin list on every init (incl.
					// resume / post-rebind) so the post-materialize filter is fresh.
					this._initPlugins = message.plugins ?? [];
					if (!this._isResumed) {
						this._isResumed = true;
					}
				}
				const parent = this._queue.peekParent();
				const turnId = parent?.turnId;
				const clientContext = parent?.clientContext;
				const turnDuration = parent?.stopWatch.elapsed();
				try {
					await this._router.handle(message, turnId, {
						turnDuration,
						mode: this._currentPermissionMode,
						clientContext,
						model: await this._resolveUsageModel(message, query),
						signal,
					});
				} catch (handlerErr) {
					this._logService.warn(`[ClaudeSdkPipeline:${this.sessionId}] router threw, skipping: ${handlerErr}`);
				}
				if (message.type === 'result' && !signal.aborted && !this._needsRebind && this._query === query) {
					const consumedUuids = message.user_message_uuids ?? (message.user_message_uuid ? [message.user_message_uuid] : undefined);
					const completed = this._queue.settleResult(consumedUuids);
					this._logService.info(`[Claude:${this.sessionId}] result for sdkUuid=${completed?.sdkUuid}`);
					// Final result: queue fully drained → protocol turn done.
					// Intermediate result (still pending entries from a
					// steering preempt) does NOT fire ChatTurnComplete.
					if (completed && this._queue.isEmpty) {
						this._onDidProduceSignal.fire({
							kind: 'action',
							resource: this.chatChannelUri,
							action: {
								type: ActionType.ChatTurnComplete,
								turnId: completed.turnId,
								duration: Math.max(0, completed.stopWatch.elapsed()),
							},
						});
					}
				}
			}
			if (signal.aborted) {
				throw new CancellationError();
			}
			// A rebind ({@link _rebindQuery}) ends THIS pass's stream in two
			// expected ways. After the swap it disposes the old query: return
			// quietly and let {@link _runConsumerLoop} hand off to the new
			// one.
			if (this._query !== query) {
				return;
			}
			// Before the swap it has already detached the prompt stream, so
			// this runtime can exit while its query is still current. If no
			// prompt awaits a result, that exit is not a failure either, but
			// the query stays marked dead in case the rebind fails.
			if (this._rebinds.size > 0 && this._queue.isEmpty) {
				this._logService.info(`[Claude:${this.sessionId}] stream ended while a rebind is pending`);
				this._needsRebind = true;
				return;
			}
			// Any other end of the *current* query is the real "stream ended
			// without a result" failure that should mark the pipeline for
			// recovery.
			throw new Error('Claude SDK stream ended without a result message');
		} catch (err) {
			const fatal = err instanceof Error ? err : new Error(String(err));
			// Only the loop that still owns the live query reacts: a later
			// unwinding pass whose query was already swapped by a rebind must
			// not clobber the fresh one. Mark unhealthy (keep the handle for
			// teardown); the next `send` rebinds.
			if (this._query === query) {
				this._queue.failAll(fatal);
				this._needsRebind = true;
			}
			if (!isCancellationError(fatal)) {
				throw fatal;
			}
		}
	}
}

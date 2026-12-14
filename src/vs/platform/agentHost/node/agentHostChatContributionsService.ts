/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { NKeyMap } from '../../../base/common/map.js';
import { observableValue, type ISettableObservable } from '../../../base/common/observable.js';
import { IInstantiationService, type IConstructorSignature } from '../../instantiation/common/instantiation.js';
import { ILogService } from '../../log/common/log.js';
import type { IAgentChatUsageSignal } from '../common/agent.js';
import type { IAgentHostChatContribution, IAgentHostChatContributionContext, IAgentHostChatContributionHost, IAgentHostChatContributions, IAgentHostWillShutdownEvent, IChatMementoKey, IHydrationContext, IIncomingRequest, IAppliedClientAction, IDispatchedAction, IOutgoingTurn, IOutgoingTurnContributionResult, IncomingRequestDisposition, IRestoredChat, ISessionMementoKey, ITurnEnd } from '../common/agentHostChatContributionsService.js';
import { isAhpChatChannel, type Turn, type URI as ProtocolURI } from '../common/state/sessionState.js';

type MementoKeySegment = string | boolean | number;
interface IMemento {
	readonly value: ISettableObservable<unknown>;
	readonly dispose: (() => void) | undefined;
}

type MementoMap = NKeyMap<IMemento, [ProtocolURI, string, ...MementoKeySegment[]]>;

interface IRegisteredContribution {
	readonly id: string;
	readonly contribution: IAgentHostChatContribution;
	readonly context: AgentHostChatContributionContext;
	readonly index: number;
}

class AgentHostChatContributionContext implements IAgentHostChatContributionContext, IDisposable {
	private readonly _chatMementos: MementoMap = new NKeyMap();
	private readonly _sessionMementos: MementoMap = new NKeyMap();
	private readonly _chatsBySession = new Map<ProtocolURI, Set<ProtocolURI>>();
	private _isDisposed = false;

	/** `chatOwners` is maintained by the contributions service from the session the host passes with every hook. */
	constructor(
		readonly contributionId: string,
		private readonly _chatOwners: ReadonlyMap<ProtocolURI, ProtocolURI>,
		private readonly _logService: ILogService,
	) { }

	memento<T, TExtra extends readonly MementoKeySegment[]>(key: IChatMementoKey<T, TExtra> | ISessionMementoKey<T, TExtra>, resource: ProtocolURI, ...extra: TExtra): ISettableObservable<T> {
		if (this._isDisposed) {
			throw new Error(`Chat contribution context disposed: ${this.contributionId}`);
		}
		const mementos = key.scope === 'chat' ? this._chatMementos : this._sessionMementos;
		const existing = mementos.get(resource, key.debugName, ...extra);
		if (existing) {
			return existing.value as ISettableObservable<T>;
		}
		const memento = observableValue(this, key.create());
		const dispose = key.dispose;
		mementos.set({ value: memento, dispose: dispose ? () => dispose(memento.get()) : undefined }, resource, key.debugName, ...extra);
		if (key.scope === 'chat') {
			this._registerChat(resource);
		}
		return memento;
	}

	deleteMemento<T, TExtra extends readonly MementoKeySegment[]>(key: IChatMementoKey<T, TExtra> | ISessionMementoKey<T, TExtra>, resource: ProtocolURI, ...extra: TExtra): void {
		const mementos = key.scope === 'chat' ? this._chatMementos : this._sessionMementos;
		const memento = mementos.get(resource, key.debugName, ...extra);
		mementos.delete(resource, key.debugName, ...extra);
		if (memento) {
			this._disposeMementos([memento]);
		}
	}

	disposeChatState(chat: ProtocolURI): void {
		const mementos = this._takeMementos(this._chatMementos, chat);
		for (const [session, chats] of this._chatsBySession) {
			if (chats.delete(chat) && chats.size === 0) {
				this._chatsBySession.delete(session);
			}
		}
		this._disposeMementos(mementos);
	}

	disposeSessionState(session: ProtocolURI): void {
		const mementos = this._takeMementos(this._sessionMementos, session);
		const chats = this._chatsBySession.get(session);
		if (chats) {
			for (const chat of chats) {
				mementos.push(...this._takeMementos(this._chatMementos, chat));
			}
			this._chatsBySession.delete(session);
		}
		this._disposeMementos(mementos);
	}

	dispose(): void {
		this._isDisposed = true;
		const mementos = [...this._takeMementos(this._chatMementos), ...this._takeMementos(this._sessionMementos)];
		this._chatsBySession.clear();
		this._disposeMementos(mementos);
	}

	private _takeMementos(mementos: MementoMap, resource?: ProtocolURI): IMemento[] {
		const keys: [] | [ProtocolURI] = resource === undefined ? [] : [resource];
		const removed = [...mementos.getAll(...keys)];
		mementos.deleteAll(...keys);
		return removed;
	}

	private _disposeMementos(mementos: readonly IMemento[]): void {
		for (const memento of mementos) {
			try {
				memento.dispose?.();
			} catch (err) {
				this._logService.error(`[AgentHostChatContributions] Contribution '${this.contributionId}' failed to dispose memento: ${err instanceof Error ? err.message : String(err)}`, err);
			}
		}
	}

	private _registerChat(chat: ProtocolURI): void {
		const session = this._chatOwners.get(chat) ?? (isAhpChatChannel(chat) ? undefined : chat);
		if (session === undefined) {
			return;
		}
		let chats = this._chatsBySession.get(session);
		if (!chats) {
			chats = new Set();
			this._chatsBySession.set(session, chats);
		}
		chats.add(chat);
	}
}

export class AgentHostChatContributions extends Disposable implements IAgentHostChatContributions {
	declare readonly _serviceBrand: undefined;

	private readonly _contributionRegistrations = this._register(new DisposableMap<IAgentHostChatContribution>());
	private readonly _registeredContributions = new Map<IAgentHostChatContribution, IRegisteredContribution>();
	private _nextContributionIndex = 0;
	private _host: IAgentHostChatContributionHost | undefined;
	/** Owning session of each chat, as passed by the host with each hook. */
	private readonly _chatOwners = new Map<ProtocolURI, ProtocolURI>();

	constructor(
		@ILogService private readonly _logService: ILogService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) {
		super();
	}

	registerContribution(contributionCtor: IConstructorSignature<IAgentHostChatContribution, [context: IAgentHostChatContributionContext]> & { readonly id: string }): IDisposable {
		// Check the stable id before constructing: the instance below is always
		// new, so testing the registration map for it could never detect a repeat
		// registration and the contribution's constructor would run twice.
		for (const registration of this._registeredContributions.values()) {
			if (registration.id === contributionCtor.id) {
				throw new Error(`Chat contribution already registered: ${contributionCtor.id}`);
			}
		}
		const context = new AgentHostChatContributionContext(contributionCtor.id, this._chatOwners, this._logService);
		const contribution = this._instantiationService.createInstance(contributionCtor, context);
		this._registeredContributions.set(contribution, { id: contributionCtor.id, contribution, context, index: this._nextContributionIndex++ });
		this._contributionRegistrations.set(contribution, toDisposable(() => {
			this._registeredContributions.delete(contribution);
			context.dispose();
			contribution.dispose();
		}));
		return toDisposable(() => this._contributionRegistrations.deleteAndDispose(contribution));
	}

	registerHost(host: IAgentHostChatContributionHost): IDisposable {
		if (this._host !== undefined) {
			throw new Error('Chat contribution host already registered');
		}
		this._host = host;
		return toDisposable(() => {
			if (this._host === host) {
				this._host = undefined;
			}
		});
	}

	getHost(): IAgentHostChatContributionHost | undefined {
		return this._host;
	}

	turnEnd(turn: ITurnEnd): void {
		this._recordChatOwner(turn.channel, turn.session);
		for (const registration of this._getOrderedContributions()) {
			const { contribution } = registration;
			if (!contribution.onTurnEnd) {
				continue;
			}
			try {
				contribution.onTurnEnd(turn);
			} catch (err) {
				this._logContributionFailure(registration, err);
			}
		}
	}

	didApplyClientAction(action: IAppliedClientAction): void {
		this._recordChatOwner(action.channel, action.session);
		for (const registration of this._getOrderedContributions()) {
			const { contribution } = registration;
			if (!contribution.onDidApplyClientAction) {
				continue;
			}
			try {
				contribution.onDidApplyClientAction(action);
			} catch (err) {
				this._logContributionFailure(registration, err);
			}
		}
	}

	didDispatchAction(dispatched: IDispatchedAction): void {
		this._recordChatOwner(dispatched.channel, dispatched.session);
		for (const registration of this._getOrderedContributions()) {
			const { contribution } = registration;
			if (!contribution.onDidDispatchAction) {
				continue;
			}
			try {
				contribution.onDidDispatchAction(dispatched);
			} catch (err) {
				this._logContributionFailure(registration, err);
			}
		}
	}

	chatUsage(signal: IAgentChatUsageSignal): void {
		for (const registration of this._getOrderedContributions()) {
			const { contribution } = registration;
			if (!contribution.onChatUsage) {
				continue;
			}
			try {
				contribution.onChatUsage(signal);
			} catch (err) {
				this._logContributionFailure(registration, err);
			}
		}
	}

	didRestoreSession(session: ProtocolURI): void {
		for (const registration of this._getOrderedContributions()) {
			try {
				registration.contribution.onDidRestoreSession?.(session);
			} catch (err) {
				this._logContributionFailure(registration, err);
			}
		}
	}

	didHandOverWorktree(session: ProtocolURI, chat: ProtocolURI): void {
		this._recordChatOwner(chat, session);
		for (const registration of this._getOrderedContributions()) {
			try {
				registration.contribution.onDidHandOverWorktree?.(session, chat);
			} catch (err) {
				this._logContributionFailure(registration, err);
			}
		}
	}

	willShutdown(event: IAgentHostWillShutdownEvent = { restart: false }): void {
		for (const registration of this._getOrderedContributions()) {
			try {
				registration.contribution.onWillShutdown?.(event);
			} catch (err) {
				this._logContributionFailure(registration, err);
			}
		}
	}

	async outgoingTurn(turn: IOutgoingTurn): Promise<IOutgoingTurnContributionResult> {
		this._recordChatOwner(turn.chat, turn.session);
		const instructions: string[] = [];
		let message = turn.message;
		for (const registration of this._getOrderedContributions()) {
			const { contribution } = registration;
			if (!contribution.onOutgoingTurn) {
				continue;
			}
			try {
				const result = await contribution.onOutgoingTurn({ ...turn, message });
				if (result?.instructions) {
					instructions.push(...result.instructions);
				}
				if (result?.text !== undefined) {
					message = { ...message, text: result.text };
				}
			} catch (err) {
				this._logContributionFailure(registration, err);
			}
		}
		return {
			...(instructions.length ? { instructions } : {}),
			message,
		};
	}

	/**
	 * Admits an incoming request through ordered contribution gates.
	 *
	 * Unlike every other contribution dispatcher, this fails CLOSED: a throwing
	 * contribution rejects the request instead of being isolated and skipped.
	 * Treating a failure as an accept could run work in a read-only or archived
	 * session whose worktree no longer exists.
	 */
	incomingRequest(request: IIncomingRequest): IncomingRequestDisposition {
		this._recordChatOwner(request.chat, request.session);
		for (const registration of this._getOrderedContributions()) {
			const { contribution } = registration;
			if (!contribution.onIncomingRequest) {
				continue;
			}
			try {
				const disposition = contribution.onIncomingRequest(request);
				if (disposition && disposition.kind !== 'accept') {
					return disposition;
				}
			} catch (err) {
				this._logContributionFailure(registration, err);
				return {
					kind: 'reject',
					error: {
						errorType: 'internalError',
						message: `Turn admission contribution '${registration.id}' failed`,
					},
					stage: 'validation',
				};
			}
		}
		return { kind: 'accept' };
	}

	async hydrateTurns(context: IHydrationContext, turns: readonly Turn[]): Promise<readonly Turn[]> {
		this._recordChatOwner(context.chat, context.session);
		let hydratedTurns = turns;
		for (const registration of this._getOrderedContributions()) {
			const { contribution } = registration;
			if (!contribution.onHydrateTurns) {
				continue;
			}
			try {
				hydratedTurns = await contribution.onHydrateTurns(context, hydratedTurns);
			} catch (err) {
				this._logContributionFailure(registration, err);
			}
		}
		return hydratedTurns;
	}

	async hydrateChat(context: IHydrationContext, restored: IRestoredChat): Promise<IRestoredChat> {
		this._recordChatOwner(context.chat, context.session);
		let hydrated = restored;
		for (const registration of this._getOrderedContributions()) {
			const { contribution } = registration;
			if (!contribution.onHydrateChat) {
				continue;
			}
			try {
				hydrated = await contribution.onHydrateChat(context, hydrated);
			} catch (err) {
				this._logContributionFailure(registration, err);
			}
		}
		return hydrated;
	}

	disposeChatState(chat: ProtocolURI): void {
		for (const context of this._contributionContexts()) {
			context.disposeChatState(chat);
		}
		this._chatOwners.delete(chat);
	}

	disposeSessionState(session: ProtocolURI): void {
		for (const context of this._contributionContexts()) {
			context.disposeSessionState(session);
		}
		for (const [chat, owner] of [...this._chatOwners]) {
			if (owner === session) {
				this._chatOwners.delete(chat);
			}
		}
	}

	private _recordChatOwner(chat: ProtocolURI, session: ProtocolURI): void {
		if (isAhpChatChannel(chat)) {
			this._chatOwners.set(chat, session);
		}
	}

	private _getOrderedContributions(): readonly IRegisteredContribution[] {
		return [...this._registeredContributions.values()].sort((a, b) =>
			(a.contribution.order ?? 0) - (b.contribution.order ?? 0) || a.index - b.index
		);
	}

	private _contributionContexts(): Iterable<AgentHostChatContributionContext> {
		return Array.from(this._registeredContributions.values(), registration => registration.context);
	}

	private _logContributionFailure(registration: IRegisteredContribution, err: unknown): void {
		this._logService.error(`[AgentHostChatContributions] Contribution '${registration.id}' failed: ${err instanceof Error ? err.message : String(err)}`, err);
	}
}

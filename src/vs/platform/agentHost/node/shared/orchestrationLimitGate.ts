/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { disposableTimeout } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { formatSessionActionLimit, type ISessionActionLimit, type ISessionActionReservation, type SessionActionLimiter } from '../../common/sessionActionLimiter.js';
import { AgentHostAgentOrchestrationLimitsSettingId } from '../../common/agentService.js';
import type { AgentHostStateManager } from '../agentHostStateManager.js';
import type { IServerToolExecutionContext } from './agentServerToolHost.js';
import { askServerToolSingleSelect, onDidEndCallerTurn } from './serverToolUserInput.js';

export const enum OrchestrationLimitKind {
	Messages = 'messages',
	Sessions = 'sessions',
	Chats = 'chats',
}

const enum OrchestrationLimitChoice {
	AllowMore = 'allowMore',
	AllowUnlimited = 'allowUnlimited',
	Deny = 'deny',
}

const unanswered = 'unanswered';
type OrchestrationLimitAnswer = OrchestrationLimitChoice | typeof unanswered;

const questionId = 'orchestrationLimit';

interface IOrchestrationLimiter {
	readonly kind: OrchestrationLimitKind;
	readonly limiter: SessionActionLimiter;
	readonly action: string;
}

export interface IOrchestrationLimitAdmission {
	readonly reservation: ISessionActionReservation | undefined;
	readonly userAllowedMore: string | undefined;
}

export class OrchestrationLimitGate {

	private readonly _questions = new Map<string, Event<OrchestrationLimitAnswer>>();
	private readonly _onDidTurnOff: Event<void>;

	constructor(
		private readonly _canAskUser: (context: IServerToolExecutionContext) => boolean,
		private readonly _isEnabled: () => boolean,
		onDidChangeEnabled: Event<void>,
	) {
		this._onDidTurnOff = Event.filter(onDidChangeEnabled, () => !_isEnabled());
	}

	async check(stateManager: AgentHostStateManager, context: IServerToolExecutionContext, { kind, limiter, action }: IOrchestrationLimiter, session: string): Promise<IOrchestrationLimitAdmission> {
		let userAllowedMore: string | undefined;
		while (true) {
			if (!this._isEnabled()) {
				return { reservation: undefined, userAllowedMore };
			}
			const limit = limiter.getLimit(session);
			if (!limit) {
				return { reservation: limiter.reserve(session), userAllowedMore };
			}
			if (context.turnId === undefined || !this._canAskUser(context)) {
				throw new Error(formatSessionActionLimit(action, limit));
			}
			if (limit.used < limit.max) {
				const capacityChanged = Event.any(Event.map(Event.filter(limiter.onDidRelease, released => released === session), () => true), onDidElapse(limit.nextExpiryMs), Event.map(this._onDidTurnOff, () => true));
				const woken = await whileCallerRuns(stateManager, context, context.turnId, capacityChanged);
				if (woken === undefined || stateManager.getActiveTurnId(context.chatUri) !== context.turnId) {
					throw new CancellationError();
				}
				continue;
			}
			const answer = await whileCallerRuns(stateManager, context, context.turnId, this._getQuestion(stateManager, context, context.turnId, kind, limiter, session, limit));
			if (answer === OrchestrationLimitChoice.Deny || answer === undefined || stateManager.getActiveTurnId(context.chatUri) !== context.turnId) {
				throw new Error(`Refusing to ${action}: this session reached its limit of ${limit.max} in ${limit.windowMinutes} minutes and the user did not allow more. Do not retry unless the user asks you to.`);
			}
			if (answer === OrchestrationLimitChoice.AllowMore) {
				userAllowedMore = `This session reached its limit of ${limit.max} in ${limit.windowMinutes} minutes, and the user allowed it to ${action}: another ${limit.max} before they are asked again.`;
			} else if (answer === OrchestrationLimitChoice.AllowUnlimited) {
				userAllowedMore = `This session reached its limit of ${limit.max} in ${limit.windowMinutes} minutes, and the user allowed it to ${action} without a limit until the agent host restarts.`;
			}
		}
	}

	private _getQuestion(stateManager: AgentHostStateManager, context: IServerToolExecutionContext, turnId: string, kind: OrchestrationLimitKind, limiter: SessionActionLimiter, session: string, limit: ISessionActionLimit): Event<OrchestrationLimitAnswer> {
		const key = `${kind}\0${session}`;
		const existing = this._questions.get(key);
		if (existing) {
			return existing;
		}
		const onDidAnswer = new Emitter<OrchestrationLimitAnswer>();
		this._questions.set(key, onDidAnswer.event);
		void askUser(stateManager, context, turnId, kind, limit, this._onDidTurnOff).then(answer => {
			this._questions.delete(key);
			if (answer === OrchestrationLimitChoice.AllowMore) {
				limiter.allowMore(session);
			} else if (answer === OrchestrationLimitChoice.AllowUnlimited) {
				limiter.allowUnlimited(session);
			}
			onDidAnswer.fire(answer);
			onDidAnswer.dispose();
		});
		return onDidAnswer.event;
	}
}

function onDidElapse(ms: number | undefined): Event<boolean> {
	return listener => ms === undefined ? Disposable.None : disposableTimeout(() => listener(true), ms);
}

function whileCallerRuns<T>(stateManager: AgentHostStateManager, context: IServerToolExecutionContext, turnId: string, event: Event<T>): Promise<T | undefined> {
	return new Promise(resolve => {
		const store = onDidEndCallerTurn(stateManager, context, turnId, () => {
			store.dispose();
			resolve(undefined);
		});
		store.add(event(value => {
			store.dispose();
			resolve(value);
		}));
	});
}

async function askUser(stateManager: AgentHostStateManager, context: IServerToolExecutionContext, turnId: string, kind: OrchestrationLimitKind, limit: ISessionActionLimit, onDidTurnOff: Event<void>): Promise<OrchestrationLimitAnswer> {
	const answer = await askServerToolSingleSelect(stateManager, context, turnId, {
		id: questionId,
		title: getTitle(kind),
		message: getMessage(kind, limit),
		options: [
			{ id: OrchestrationLimitChoice.AllowMore, label: localize('orchestrationLimit.allowMore', "Allow {0} More", limit.max), recommended: true },
			{ id: OrchestrationLimitChoice.AllowUnlimited, label: localize('orchestrationLimit.allowUnlimited', "Allow for This Session") },
			{ id: OrchestrationLimitChoice.Deny, label: localize('orchestrationLimit.deny', "Don't Allow") },
		],
	}, onDidTurnOff);
	if (!answer) {
		return unanswered;
	}
	return answer.accepted ? readChoice(answer.selected) ?? OrchestrationLimitChoice.Deny : OrchestrationLimitChoice.Deny;
}

function readChoice(value: string | undefined): OrchestrationLimitChoice | undefined {
	return value === OrchestrationLimitChoice.AllowMore || value === OrchestrationLimitChoice.AllowUnlimited || value === OrchestrationLimitChoice.Deny ? value : undefined;
}

function getTitle(kind: OrchestrationLimitKind): string {
	switch (kind) {
		case OrchestrationLimitKind.Messages: return localize('orchestrationLimit.messages.title', "Message Limit Reached");
		case OrchestrationLimitKind.Sessions: return localize('orchestrationLimit.sessions.title', "Session Limit Reached");
		case OrchestrationLimitKind.Chats: return localize('orchestrationLimit.chats.title', "Chat Limit Reached");
	}
}

function getMessage(kind: OrchestrationLimitKind, limit: ISessionActionLimit): string {
	switch (kind) {
		case OrchestrationLimitKind.Messages: return localize('orchestrationLimit.messages.message', "This session reached its limit of {0} messages sent to other chats in {1} minutes.\n\n- **Allow {0} More**: you're asked again after {0} more messages.\n- **Allow for This Session**: no message limit for this session until the agent host restarts.\n- **Don't Allow**: this message isn't sent.\n\nTo turn off agent orchestration limits for every session, set `{2}` to `off`.", limit.max, limit.windowMinutes, AgentHostAgentOrchestrationLimitsSettingId);
		case OrchestrationLimitKind.Sessions: return localize('orchestrationLimit.sessions.message', "This session reached its limit of {0} new sessions in {1} minutes.\n\n- **Allow {0} More**: you're asked again after {0} more sessions.\n- **Allow for This Session**: no limit on new sessions for this session until the agent host restarts.\n- **Don't Allow**: this session isn't created.\n\nTo turn off agent orchestration limits for every session, set `{2}` to `off`.", limit.max, limit.windowMinutes, AgentHostAgentOrchestrationLimitsSettingId);
		case OrchestrationLimitKind.Chats: return localize('orchestrationLimit.chats.message', "This session reached its limit of {0} new chats in {1} minutes.\n\n- **Allow {0} More**: you're asked again after {0} more chats.\n- **Allow for This Session**: no limit on new chats for this session until the agent host restarts.\n- **Don't Allow**: this chat isn't created.\n\nTo turn off agent orchestration limits for every session, set `{2}` to `off`.", limit.max, limit.windowMinutes, AgentHostAgentOrchestrationLimitsSettingId);
	}
}

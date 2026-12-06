/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IAgentHostNextActionReportedSession } from '../../common/agentHostNextActionPrediction.js';

// The runtime's Next Action Prediction contract, until the pinned @microsoft/copilot-sdk exports it.

export interface NextActionPredictionOptions {
	enabled?: boolean;
	workIq?: boolean;
	answerQuestions?: boolean;
	applySteers?: boolean;
}

export interface NextActionSuggestion {
	id: string;
	kind: 'reply' | 'steer';
	text: string;
	answers?: { requestId: string; fields: { field?: string; selectedOptions?: string[]; text?: string }[] };
	applied?: boolean;
	continues?: { inputId: string; version: number };
	externalInstruction?: boolean;
}

export interface NextActionPredictionChangedData {
	epoch: number;
	revision: number;
	suggestions: NextActionSuggestion[];
}

export interface NextActionPredictionReportInteractionRequest {
	suggestionId: string;
	action: 'shown' | 'accepted' | 'dismissed' | 'applied';
	requestId?: string;
	messageId?: string;
	reason?: string;
}

export interface NextActionPredictionUpdateInputRequest {
	inputId: string;
	version: number;
	requestId?: string;
	questionId?: string;
	text?: string;
	length: number;
	focused: boolean;
}

export interface INextActionPredictionSessionRpc {
	readonly nextActionPrediction: {
		reportInteraction(params: NextActionPredictionReportInteractionRequest): Promise<void>;
		updateInput(params: NextActionPredictionUpdateInputRequest): Promise<void>;
		reportSessions(params: { sessions: IAgentHostNextActionReportedSession[] }): Promise<void>;
	};
	readonly options: {
		update(params: { execution: { nextActionPrediction: NextActionPredictionOptions } }): Promise<{ success: boolean }>;
	};
}

export function nextActionPredictionRpc(session: { readonly rpc: object }): INextActionPredictionSessionRpc | undefined {
	const rpc = session.rpc as Partial<INextActionPredictionSessionRpc>;
	return rpc.nextActionPrediction ? rpc as INextActionPredictionSessionRpc : undefined;
}

export const NextActionPredictionChangedEventType = 'next_action_prediction.changed';

export function nextActionPredictionChangedData(event: { readonly type: string; readonly data?: unknown }): NextActionPredictionChangedData | undefined {
	return event.type === NextActionPredictionChangedEventType ? event.data as NextActionPredictionChangedData : undefined;
}

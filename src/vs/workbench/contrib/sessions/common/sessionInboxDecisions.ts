/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { MODEL_ROUTER_DEFAULT_DECISION_MODEL } from '../../../../platform/agentHost/common/modelRouterConfig.js';
import { IObservable } from '../../../../base/common/observable.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import type { IAgentDecisionsRequest, IAgentDecisionsResult } from '../../../../platform/agentHost/common/agentDecisions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

export const ISessionInboxDecisionsService = createDecorator<ISessionInboxDecisionsService>('sessionInboxDecisionsService');

/** What a decision model answered about a session, for its current activity. */
export interface ISessionInboxDecision {
	/** The last message of a finished, unread session without a notification ends in a question for the user. */
	readonly needsYou: boolean;
	/** The name of the `inbox.md` priority the session likely matches. */
	readonly focusArea?: string;
}

export interface ISessionInboxDecisionsService {
	readonly _serviceBrand: undefined;
	/** Answers by session id, only for sessions whose activity has not changed since they were asked about. */
	readonly decisions: IObservable<ReadonlyMap<string, ISessionInboxDecision>>;
	/** Whether the user's `inbox.md` lists any priorities; `undefined` until it has been read, or while Inbox is off. */
	readonly hasPriorities: IObservable<boolean | undefined>;
	/** Whether the user dismissed the Inbox hint that invites them to write their priorities, or acted on it. */
	readonly prioritiesHintDismissed: IObservable<boolean>;
	dismissPrioritiesHint(): void;
}

/** Opens the user's `inbox.md`, creating it with an example first when it doesn't exist. */
export const EDIT_INBOX_PRIORITIES_COMMAND_ID = 'sessions.inbox.editPriorities';
export const HIDE_INBOX_PRIORITIES_HINT_COMMAND_ID = 'sessions.inbox.hidePrioritiesHint';

/** The file whose headings are the user's Inbox priorities, in the local Copilot home (`~/.copilot` or `COPILOT_HOME`). */
export function getInboxPrioritiesFile(copilotHome: URI): URI {
	return joinPath(copilotHome, 'inbox.md');
}

/** Why a decision moved the session up, for its hover and accessible label. */
export function getInboxDecisionReason(decision: ISessionInboxDecision | undefined): string | undefined {
	if (!decision) {
		return undefined;
	}
	if (decision.needsYou && decision.focusArea !== undefined) {
		return localize('inboxDecision.needsYouAndFocus', "Its last message may need your response. It matches your priority \"{0}\".", decision.focusArea);
	}
	if (decision.needsYou) {
		return localize('inboxDecision.needsYou', "Its last message may need your response.");
	}
	if (decision.focusArea !== undefined) {
		return localize('inboxDecision.focus', "It matches your priority \"{0}\".", decision.focusArea);
	}
	return undefined;
}

export interface IInboxFocusArea {
	readonly name: string;
	readonly description: string;
}

/** The most priorities offered as choices; rounded probabilities stay trustworthy up to here. */
const MAX_FOCUS_AREAS = 10;
const MAX_FOCUS_AREA_NAME_LENGTH = 100;
const MAX_FOCUS_AREA_DESCRIPTION_LENGTH = 500;

/**
 * Reads the priorities of an `inbox.md` file: each heading is a priority, and the text under it, including deeper
 * headings, describes it. HTML comments are ignored. A single top-level heading above deeper ones titles the file rather than naming a priority.
 */
export function parseInboxFocusAreas(text: string): IInboxFocusArea[] {
	// HTML comments hold guidance, such as the example of a new file, rather than priorities.
	const lines = text.replace(/<!--[\s\S]*?(?:-->|$)/g, '').split(/\r?\n/);
	const headings: { readonly line: number; readonly level: number; readonly name: string }[] = [];
	let fence: string | undefined;
	for (let i = 0; i < lines.length; i++) {
		const fenceMatch = /^\s{0,3}(?<marker>`{3,}|~{3,})/.exec(lines[i]);
		if (fenceMatch?.groups) {
			const marker = fenceMatch.groups.marker[0];
			fence = fence === undefined ? marker : fence === marker ? undefined : fence;
			continue;
		}
		const heading = fence === undefined ? /^\s{0,3}(?<hashes>#{1,6})\s+(?<name>.*?)(?:\s+#+)?\s*$/.exec(lines[i]) : undefined;
		if (heading?.groups && heading.groups.name) {
			headings.push({ line: i, level: heading.groups.hashes.length, name: heading.groups.name });
		}
	}
	const titles = headings.filter(heading => heading.level === 1);
	const candidates = titles.length === 1 && headings.some(heading => heading.level > 1)
		? headings.filter(heading => heading.level > 1)
		: headings;
	if (!candidates.length) {
		return [];
	}
	const level = Math.min(...candidates.map(heading => heading.level));
	const areas = candidates.filter(heading => heading.level === level);
	return areas.slice(0, MAX_FOCUS_AREAS).map((area, index) => {
		const end = areas[index + 1]?.line ?? headings.find(heading => heading.line > area.line && heading.level < level)?.line ?? lines.length;
		return {
			name: truncate(area.name, MAX_FOCUS_AREA_NAME_LENGTH),
			description: truncate(lines.slice(area.line + 1, end).join('\n').trim(), MAX_FOCUS_AREA_DESCRIPTION_LENGTH),
		};
	});
}

export const INBOX_DECISIONS_PURPOSE = 'vscode.inbox.triage';
const NEEDS_YOU_QUESTION = 'needsYou';
const FOCUS_AREA_QUESTION = 'focusArea';
const NO_FOCUS_AREA = 'none';
const MAX_LAST_MESSAGE_LENGTH = 4000;
/** How sure the model must be before a session is raised: a wrong raise costs the user more than a missed one. */
const NEEDS_YOU_MIN_PROBABILITY = 0.7;
const FOCUS_AREA_MIN_CONFIDENCE = 0.6;

export interface IInboxDecisionContext {
	readonly title: string;
	readonly lastMessage: string;
}

/** Which questions to ask; each is turned on by its own setting. */
export interface IInboxDecisionQuestions {
	readonly needsYou: boolean;
	/** The priorities to choose from; none skips the question. */
	readonly areas: readonly IInboxFocusArea[];
}

/** Builds the request for one session, or `undefined` when there is nothing to ask. */
export function buildInboxDecisionsRequest(context: IInboxDecisionContext, questions: IInboxDecisionQuestions): IAgentDecisionsRequest | undefined {
	const needsYou = questions.needsYou && /[?\uFF1F\u061F][\s*_'"\u2019\u201d)\]]*$/.test(context.lastMessage);
	if (!needsYou && !questions.areas.length) {
		return undefined;
	}
	// Keep the ending being classified, even for long responses.
	const lastMessage = context.lastMessage.length > MAX_LAST_MESSAGE_LENGTH
		? `…${context.lastMessage.slice(-MAX_LAST_MESSAGE_LENGTH)}`
		: context.lastMessage;
	return {
		// The decision model that model routers use, rather than whatever the runtime defaults to.
		model: MODEL_ROUTER_DEFAULT_DECISION_MODEL,
		context: { kind: 'json', value: { title: context.title, lastMessage } },
		questions: [
			...(needsYou ? [{
				kind: 'boolean' as const,
				name: NEEDS_YOU_QUESTION,
				instructions: 'A coding agent has finished its turn. Does its last message end with an unanswered question directed at the user? Consider only the ending of lastMessage, not the session title or questions earlier in the response. A report of completed work, a review or testing suggestion, or a blocker is not enough.',
				whenTrue: 'The response ends with a question asking the user for an answer or decision, such as "Which branch should I use?" or "Should I also update the tests?"',
				whenFalse: 'The response does not end with a question for the user, or the ending question is only quoted, an example, rhetorical, or a generic offer such as "Anything else?"',
			}] : []),
			...(questions.areas.length ? [{
				kind: 'choice' as const,
				name: FOCUS_AREA_QUESTION,
				instructions: 'The user listed their current priorities. Which one is this session\'s work about?',
				options: [
					...questions.areas.map((area, index) => ({ value: `${index}`, description: area.description ? `${area.name}: ${area.description}` : area.name })),
					{ value: NO_FOCUS_AREA, description: 'None of these priorities.' },
				],
			}] : []),
		],
		timeoutMs: 10_000,
		purpose: INBOX_DECISIONS_PURPOSE,
	};
}

export function readInboxDecision(result: IAgentDecisionsResult, areas: readonly IInboxFocusArea[]): ISessionInboxDecision {
	let needsYou = false;
	let focusArea: string | undefined;
	for (const answer of result.answers) {
		if (answer.kind === 'boolean' && answer.name === NEEDS_YOU_QUESTION) {
			needsYou = answer.probability >= NEEDS_YOU_MIN_PROBABILITY;
		} else if (answer.kind === 'choice' && answer.name === FOCUS_AREA_QUESTION && !answer.tied && answer.confidence >= FOCUS_AREA_MIN_CONFIDENCE) {
			focusArea = areas[Number(answer.value)]?.name;
		}
	}
	return { needsYou, ...(focusArea !== undefined ? { focusArea } : {}) };
}

function truncate(value: string, length: number): string {
	return value.length > length ? `${value.slice(0, length - 1)}…` : value;
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../base/browser/dom.js';
import { status } from '../../../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../../../base/browser/ui/button/button.js';
import { getDurationString } from '../../../../../../base/common/date.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import { IClipboardService } from '../../../../../../platform/clipboard/common/clipboardService.js';
import { ChatModelRouterDecisionInstruction, IChatModelRouterDecisionQuestion, IChatModelRouterDecisionRequest } from '../../../common/chatService/chatService.js';
import { IRenderedChatSystemNotificationDisclosure, renderChatSystemNotificationDisclosure, transparentButtonStyles } from './chatSystemNotificationDisclosure.js';

const $ = dom.$;

type Include = 'guidance' | 'routes';

/**
 * What a request has of the router's file, each under a fold of its own: the guidance, the routes as the
 * options of the question that picks one, and the routes as the instructions of a question have them. The last
 * two say the routes in other words, so neither stands for the other.
 */
type FromRouter = Include | 'options';

/**
 * The request as it was sent: the model, what it read and its questions, each with its instructions whole
 * and the answers it offers.
 */
export function getChatModelRouterDecisionRequestJson(request: IChatModelRouterDecisionRequest): string {
	const included = (include: Include) => (include === 'guidance' ? request.guidance : request.routesText) ?? '';
	let context: object = { kind: 'text', text: request.input };
	if (request.inputKind === 'json') {
		try {
			context = { kind: 'json', value: JSON.parse(request.input) };
		} catch {
			// What was sent as JSON and does not read as it is copied as the text it is.
		}
	}
	return JSON.stringify({
		model: request.model,
		context,
		questions: request.questions.map(question => {
			const options = question.routesAreOptions ? request.routes.map(route => ({ value: route.id, description: route.description })) : question.options;
			return {
				kind: question.kind,
				name: question.name,
				instructions: question.instructions.map(piece => piece.kind === 'text' ? piece.text : included(piece.kind)).join(''),
				...(question.kind === 'score' ? { levels: options.map(option => ({ label: option.value, description: option.description })) } : { options }),
			};
		}),
	}, undefined, 2);
}

/** The numbers of the questions that have a part of the router's file, in their instructions or as their options. */
function questionsWith(request: IChatModelRouterDecisionRequest, part: FromRouter): number[] {
	return request.questions.flatMap((question, index) =>
		(part === 'options' ? question.routesAreOptions : question.instructions.some(piece => piece.kind === part)) ? [index + 1] : []);
}

function sentWith(numbers: readonly number[]): string {
	return numbers.length === 1
		? localize('modelRouterDecisionRequest.sentWith.one', "sent with question {0}", numbers[0])
		: localize('modelRouterDecisionRequest.sentWith', "sent with questions {0}", numbers.join(', '));
}

/**
 * The instructions as paragraphs, each its pieces in order. A blank line in the text starts a paragraph, so
 * what the router's file says stays in the paragraph that leads up to it.
 */
function toParagraphs(instructions: readonly ChatModelRouterDecisionInstruction[]): ChatModelRouterDecisionInstruction[][] {
	const paragraphs: ChatModelRouterDecisionInstruction[][] = [[]];
	for (const piece of instructions) {
		if (piece.kind !== 'text') {
			paragraphs[paragraphs.length - 1].push(piece);
			continue;
		}
		piece.text.split(/\n{2,}/).forEach((text, index) => {
			if (index) {
				paragraphs.push([]);
			}
			if (text.trim()) {
				paragraphs[paragraphs.length - 1].push({ kind: 'text', text: text.trim() });
			}
		});
	}
	return paragraphs.filter(paragraph => paragraph.length);
}

/** A name and what goes with it, a line for each. */
function renderPairs(pairs: readonly { readonly name: string; readonly description: string }[], label: string): HTMLElement {
	const list = $('.chat-model-router-decision-request-pairs');
	list.setAttribute('role', 'list');
	list.setAttribute('aria-label', label);
	for (const pair of pairs) {
		const row = dom.append(list, $('.chat-model-router-decision-request-pair'));
		row.setAttribute('role', 'listitem');
		dom.append(row, $('.chat-model-router-decision-request-pair-name', undefined, pair.name));
		dom.append(row, $('.chat-model-router-decision-request-pair-description', undefined, pair.description));
	}
	return list;
}

/**
 * The request to a decision model in its parts, each under a fold: what the model read, each question with
 * its instructions and the answers it offers, and what the router's file says in them once, in the words it
 * was sent. A question names what it has of the router's file, and that name opens it. The request can be
 * copied as it was sent.
 */
export function renderChatModelRouterDecisionRequest(request: IChatModelRouterDecisionRequest, clipboardService: IClipboardService, store: DisposableStore): HTMLElement {
	const element = $('.chat-model-router-decision-request');
	const duration = getDurationString(request.durationMs);

	const meta = dom.append(element, $('.chat-model-router-decision-request-meta'));
	dom.append(meta, $('span', undefined, request.answered
		? localize('modelRouterDecisionRequest.answered', "{0} · answered in {1}", request.model, duration)
		: localize('modelRouterDecisionRequest.noAnswer', "{0} · no answer after {1}", request.model, duration)));
	const copy = link(meta, localize('modelRouterDecisionRequest.copy', "Copy as JSON"), store);
	store.add(copy.onDidClick(async () => {
		await clipboardService.writeText(getChatModelRouterDecisionRequestJson(request));
		status(localize('modelRouterDecisionRequest.copied', "Copied the request"));
	}));

	const fold = (name: string, hint: string | undefined, body: HTMLElement, expanded?: boolean): IRenderedChatSystemNotificationDisclosure => {
		const summary = $('span', undefined, $('span.chat-model-router-decision-request-name', undefined, name));
		if (hint) {
			dom.append(summary, $('span.chat-model-router-decision-request-hint', undefined, hint));
		}
		const rendered = renderChatSystemNotificationDisclosure({ summary, summaryText: hint ? localize('modelRouterDecisionRequest.foldLabel', "{0}: {1}", name, hint) : name, body, expanded }, store);
		element.appendChild(rendered.element);
		return rendered;
	};

	const input = $('pre.chat-model-router-decision-request-input', undefined, request.input);
	fold(localize('modelRouterDecisionRequest.input', "Input"), localize('modelRouterDecisionRequest.input.hint', "what the model read"), input, true);

	// The folds of what the router's file says come after the questions, which name them before they are drawn.
	const fromRouter = new Map<FromRouter, IRenderedChatSystemNotificationDisclosure>();
	const labels: Record<FromRouter, string> = {
		guidance: localize('modelRouterDecisionRequest.guidance', "Your guidance"),
		options: localize('modelRouterDecisionRequest.routes', "Your routes"),
		routes: localize('modelRouterDecisionRequest.routesText', "Your routes, as instructions"),
	};
	const includeLink = (container: HTMLElement, part: FromRouter): void => {
		const button = link(container, labels[part], store);
		store.add(button.onDidClick(() => fromRouter.get(part)?.reveal()));
	};

	request.questions.forEach((question, index) => {
		fold(localize('modelRouterDecisionRequest.question', "Question {0} · {1}", index + 1, question.name), question.title, renderQuestion(question, includeLink));
	});

	const guidanceWith = request.guidance ? questionsWith(request, 'guidance') : [];
	const optionsWith = request.routes.length ? questionsWith(request, 'options') : [];
	const routesWith = request.routesText ? questionsWith(request, 'routes') : [];
	if (guidanceWith.length || optionsWith.length || routesWith.length) {
		dom.append(element, $('.chat-model-router-decision-request-label', undefined, localize('modelRouterDecisionRequest.fromRouter', "From your router")));
	}
	if (request.guidance && guidanceWith.length) {
		fromRouter.set('guidance', fold(labels.guidance, sentWith(guidanceWith), $('.chat-model-router-decision-request-text', undefined, request.guidance)));
	}
	if (optionsWith.length) {
		const hint = request.routes.length === 1
			? localize('modelRouterDecisionRequest.routes.one', "1 route, the options of question {0}", optionsWith.join(', '))
			: localize('modelRouterDecisionRequest.routes.count', "{0} routes, the options of question {1}", request.routes.length, optionsWith.join(', '));
		fromRouter.set('options', fold(labels.options, hint, renderPairs(request.routes.map(route => ({ name: route.id, description: route.description })), labels.options)));
	}
	if (request.routesText && routesWith.length) {
		fromRouter.set('routes', fold(labels.routes, sentWith(routesWith), $('.chat-model-router-decision-request-text', undefined, request.routesText)));
	}
	return element;
}

function renderQuestion(question: IChatModelRouterDecisionQuestion, includeLink: (container: HTMLElement, part: FromRouter) => void): HTMLElement {
	const body = $('.chat-model-router-decision-request-question');
	dom.append(body, $('.chat-model-router-decision-request-label', undefined, localize('modelRouterDecisionRequest.instructions', "Instructions")));
	const instructions = dom.append(body, $('.chat-model-router-decision-request-instructions'));
	for (const paragraph of toParagraphs(question.instructions)) {
		const line = dom.append(instructions, $('p'));
		for (const piece of paragraph) {
			if (piece.kind === 'text') {
				dom.append(line, $('span', undefined, piece.text));
			} else {
				includeLink(line, piece.kind);
			}
		}
	}
	const optionsLabel = question.kind === 'score'
		? localize('modelRouterDecisionRequest.levels', "Levels")
		: localize('modelRouterDecisionRequest.options', "Options");
	dom.append(body, $('.chat-model-router-decision-request-label', undefined, optionsLabel));
	if (question.routesAreOptions) {
		const line = dom.append(body, $('p'));
		includeLink(line, 'options');
		dom.append(line, $('span.chat-model-router-decision-request-hint', undefined, localize('modelRouterDecisionRequest.routesAreOptions', "each with its model and when to use it")));
	} else {
		body.appendChild(renderPairs(question.options.map(option => ({ name: option.value, description: option.description })), optionsLabel));
	}
	return body;
}

/** A button that reads as a link in the text around it. */
function link(container: HTMLElement, label: string, store: DisposableStore): Button {
	const button = store.add(new Button(container, { ...transparentButtonStyles, title: false }));
	button.element.classList.add('chat-model-router-decision-request-link');
	button.label = label;
	return button;
}

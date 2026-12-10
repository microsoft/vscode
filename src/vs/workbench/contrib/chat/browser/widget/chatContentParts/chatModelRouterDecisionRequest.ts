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

/** The numbers of the questions that have `include` in their instructions or as their options, as a list. */
function questionsWith(request: IChatModelRouterDecisionRequest, include: Include): string | undefined {
	const numbers = request.questions.flatMap((question, index) =>
		question.instructions.some(piece => piece.kind === include) || (include === 'routes' && question.routesAreOptions) ? [index + 1] : []);
	if (!numbers.length) {
		return undefined;
	}
	return numbers.length === 1
		? localize('modelRouterDecisionRequest.sentWith.one', "sent with question {0}", numbers[0])
		: localize('modelRouterDecisionRequest.sentWith', "sent with questions {0}", numbers.join(', '));
}

/**
 * The instructions as paragraphs, each its pieces in order. A blank line in the text starts a paragraph, so
 * what the router's file says stays in the paragraph that leads up to it.
 */
function toParagraphs(instructions: readonly ChatModelRouterDecisionInstruction[]): (string | Include)[][] {
	const paragraphs: (string | Include)[][] = [[]];
	for (const piece of instructions) {
		if (piece.kind !== 'text') {
			paragraphs[paragraphs.length - 1].push(piece.kind);
			continue;
		}
		piece.text.split(/\n{2,}/).forEach((text, index) => {
			if (index) {
				paragraphs.push([]);
			}
			if (text.trim()) {
				paragraphs[paragraphs.length - 1].push(text.trim());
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
 * its instructions and the answers it offers, and what the router's file says in them once. A question
 * names what it has of the router's file, and that name opens it. The request can be copied as it was sent.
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
	const fromRouter = new Map<Include, IRenderedChatSystemNotificationDisclosure>();
	const includeLabels: Record<Include, string> = {
		guidance: localize('modelRouterDecisionRequest.guidance', "Your guidance"),
		routes: localize('modelRouterDecisionRequest.routes', "Your routes"),
	};
	const includeLink = (container: HTMLElement, include: Include): void => {
		const button = link(container, includeLabels[include], store);
		store.add(button.onDidClick(() => fromRouter.get(include)?.reveal()));
	};

	request.questions.forEach((question, index) => {
		fold(localize('modelRouterDecisionRequest.question', "Question {0} · {1}", index + 1, question.name), question.title, renderQuestion(question, includeLink));
	});

	const guidanceWith = request.guidance ? questionsWith(request, 'guidance') : undefined;
	const routesWith = request.routes.length ? questionsWith(request, 'routes') : undefined;
	if (guidanceWith || routesWith) {
		dom.append(element, $('.chat-model-router-decision-request-label', undefined, localize('modelRouterDecisionRequest.fromRouter', "From your router")));
	}
	if (request.guidance && guidanceWith) {
		fromRouter.set('guidance', fold(includeLabels.guidance, guidanceWith, $('.chat-model-router-decision-request-guidance', undefined, request.guidance)));
	}
	if (routesWith) {
		const count = request.routes.length === 1
			? localize('modelRouterDecisionRequest.routes.one', "1 route, {0}", routesWith)
			: localize('modelRouterDecisionRequest.routes.count', "{0} routes, {1}", request.routes.length, routesWith);
		fromRouter.set('routes', fold(includeLabels.routes, count, renderPairs(request.routes.map(route => ({ name: route.id, description: route.description })), includeLabels.routes)));
	}
	return element;
}

function renderQuestion(question: IChatModelRouterDecisionQuestion, includeLink: (container: HTMLElement, include: Include) => void): HTMLElement {
	const body = $('.chat-model-router-decision-request-question');
	dom.append(body, $('.chat-model-router-decision-request-label', undefined, localize('modelRouterDecisionRequest.instructions', "Instructions")));
	const instructions = dom.append(body, $('.chat-model-router-decision-request-instructions'));
	for (const paragraph of toParagraphs(question.instructions)) {
		const line = dom.append(instructions, $('p'));
		for (const piece of paragraph) {
			if (piece === 'guidance' || piece === 'routes') {
				includeLink(line, piece);
			} else {
				dom.append(line, $('span', undefined, piece));
			}
		}
	}
	const optionsLabel = question.kind === 'score'
		? localize('modelRouterDecisionRequest.levels', "Levels")
		: localize('modelRouterDecisionRequest.options', "Options");
	dom.append(body, $('.chat-model-router-decision-request-label', undefined, optionsLabel));
	if (question.routesAreOptions) {
		const line = dom.append(body, $('p'));
		includeLink(line, 'routes');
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

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../base/browser/dom.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { IMarkdownString } from '../../../../../../base/common/htmlContent.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import { IClipboardService } from '../../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IMarkdownRenderer } from '../../../../../../platform/markdown/browser/markdownRenderer.js';
import { IChatModelRouterDecision, IChatModelRouterDecisionRoute } from '../../../common/chatService/chatService.js';
import { renderChatCommandButton } from './chatCommandContentPart.js';
import { renderChatModelRouterDecisionRequest } from './chatModelRouterDecisionRequest.js';
import { renderChatSystemNotificationDisclosure } from './chatSystemNotificationDisclosure.js';
import './media/chatModelRouterDecisionCard.css';

const $ = dom.$;

/** What Find leaves out: an element with this attribute, and all that is in it. */
const FIND_IGNORE_ATTRIBUTE = 'data-chat-find-ignore';

/** The routes a card shows: one that matched, and the routes the chat is on and was on. The others are under a fold. */
function shownRoutes(decision: IChatModelRouterDecision): IChatModelRouterDecisionRoute[] {
	return decision.routes.filter(route => route.percent > 0 || route.route === decision.usedRoute || route.route === decision.previousRoute);
}

function effortLabel(effort: string): string {
	return localize('modelRouterDecisionCard.effort', "{0} effort", effort);
}

/** The line over the routes a card shows. */
function routesLabel(decision: IChatModelRouterDecision): string {
	return decision.matchDecided
		? localize('modelRouterDecisionCard.matches', "How well each route matched")
		: localize('modelRouterDecisionCard.matchesNotUsed', "How well each route matched the message on its own. Not used, because the message continues earlier work.");
}

function percentLabel(route: IChatModelRouterDecisionRoute): string {
	return localize('modelRouterDecisionCard.percent', "{0}%", route.percent);
}

/** What the chat did with a route, when it did anything. */
function stateLabel(decision: IChatModelRouterDecision, route: IChatModelRouterDecisionRoute): string {
	return route.route === decision.usedRoute
		? localize('modelRouterDecisionCard.used', "Used")
		: route.route === decision.previousRoute ? localize('modelRouterDecisionCard.previous', "Was here") : '';
}

/**
 * The text of a card that Find can find, a line for each piece as the card has them: its heading, its reason
 * and the routes it shows. What is under its folds and its actions is not among them, and the card keeps Find
 * out of those, so that Find counts what it can show.
 */
export function getChatModelRouterDecisionCardFindText(decision: IChatModelRouterDecision, toPlaintext: (markdown: IMarkdownString) => string): string {
	const shown = shownRoutes(decision);
	return [
		decision.title,
		decision.effort ? effortLabel(decision.effort) : '',
		toPlaintext(decision.reason),
		...(shown.length ? [routesLabel(decision)] : []),
		...shown.flatMap(route => [route.route, route.model ?? '', percentLabel(route), stateLabel(decision, route)]),
	].filter(line => !!line).join('\n');
}

/**
 * A model router's decision about a message as one card: the model the message ran on and why, how well each
 * route matched it, the routes that did not and the rest of the decision each under a fold, and what to do
 * when the decision is not the one that was wanted.
 */
export class ChatModelRouterDecisionCard extends Disposable {

	readonly domNode: HTMLElement;

	constructor(
		decision: IChatModelRouterDecision,
		renderer: IMarkdownRenderer,
		commandsEnabled: boolean,
		@ICommandService commandService: ICommandService,
		@IClipboardService clipboardService: IClipboardService,
	) {
		super();
		this.domNode = $('.chat-model-router-decision-card');
		this.domNode.setAttribute('role', 'group');
		this.domNode.setAttribute('aria-label', localize('modelRouterDecisionCard.label', "Routing decision: {0}", decision.title));

		const body = dom.append(this.domNode, $('.chat-model-router-decision-card-body'));
		const heading = dom.append(body, $('.chat-model-router-decision-card-heading'));
		// The pieces of the heading, and of a route below, are blocks, which Find reads as lines of their own.
		dom.append(heading, $('.chat-model-router-decision-card-title', undefined, decision.title));
		if (decision.effort) {
			dom.append(heading, $('.chat-model-router-decision-card-effort', undefined, effortLabel(decision.effort)));
		}
		const reason = this._register(renderer.render(decision.reason));
		reason.element.classList.add('chat-model-router-decision-card-reason');
		body.appendChild(reason.element);

		const shown = shownRoutes(decision);
		const others = decision.routes.filter(route => !shown.includes(route));
		if (shown.length) {
			const label = routesLabel(decision);
			dom.append(body, $('.chat-model-router-decision-card-label', undefined, label));
			body.appendChild(this.renderRoutes(decision, shown, label));
		}
		if (others.length) {
			const count = others.length === 1
				? localize('modelRouterDecisionCard.others.one', "1 other route didn't match")
				: localize('modelRouterDecisionCard.others', "{0} other routes didn't match", others.length);
			body.appendChild(this.renderFold(count, this.renderRoutes(decision, others, count)));
		}
		if (decision.request) {
			body.appendChild(this.renderFold(localize('modelRouterDecisionCard.request', "Request to the decision model"), renderChatModelRouterDecisionRequest(decision.request, clipboardService, this._store)));
		} else if (decision.details && decision.detailsTitle) {
			const details = this._register(renderer.render(decision.details));
			body.appendChild(this.renderFold(decision.detailsTitle, details.element));
		}

		if (decision.primaryCommand || decision.commands.length) {
			const footer = dom.append(this.domNode, $('.chat-model-router-decision-card-footer'));
			footer.setAttribute(FIND_IGNORE_ATTRIBUTE, '');
			dom.append(footer, $('span.chat-model-router-decision-card-prompt', undefined, localize('modelRouterDecisionCard.prompt', "Not what you wanted?")));
			if (decision.primaryCommand) {
				renderChatCommandButton(footer, decision.primaryCommand, commandsEnabled, false, commandService, this._store);
			}
			for (const command of decision.commands) {
				renderChatCommandButton(footer, command, commandsEnabled, true, commandService, this._store);
			}
		}
	}

	/** A line that folds away what is under it. Find does not look in it, as it can't show what is folded. */
	private renderFold(title: string, body: HTMLElement): HTMLElement {
		const fold = renderChatSystemNotificationDisclosure({ icon: Codicon.listUnordered, summary: $('span', undefined, title), summaryText: title, body }, this._store).element;
		fold.setAttribute(FIND_IGNORE_ATTRIBUTE, '');
		return fold;
	}

	/** Each route on a line: its name, the model it runs on, how well it matched as a bar and as a number, and what the chat did with it. */
	private renderRoutes(decision: IChatModelRouterDecision, routes: readonly IChatModelRouterDecisionRoute[], label: string): HTMLElement {
		const list = $('.chat-model-router-decision-card-routes');
		list.classList.toggle('unused', !decision.matchDecided);
		list.setAttribute('role', 'list');
		list.setAttribute('aria-label', label);
		for (const route of routes) {
			const row = dom.append(list, $('.chat-model-router-decision-card-route'));
			row.setAttribute('role', 'listitem');
			dom.append(row, $('.chat-model-router-decision-card-route-name', undefined, route.route));
			dom.append(row, $('.chat-model-router-decision-card-route-model', undefined, route.model ?? ''));
			// The number says what the bar shows.
			const track = dom.append(row, $('.chat-model-router-decision-card-route-track'));
			track.setAttribute('aria-hidden', 'true');
			dom.append(track, $('.chat-model-router-decision-card-route-bar')).style.width = `${route.percent}%`;
			dom.append(row, $('.chat-model-router-decision-card-route-percent', undefined, percentLabel(route)));
			dom.append(row, $('.chat-model-router-decision-card-route-state', undefined, stateLabel(decision, route)));
		}
		return list;
	}
}

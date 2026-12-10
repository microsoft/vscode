/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../base/browser/dom.js';
import { Button } from '../../../../../../base/browser/ui/button/button.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { Command } from '../../../../../../editor/common/languages.js';
import { localize } from '../../../../../../nls.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IMarkdownRenderer } from '../../../../../../platform/markdown/browser/markdownRenderer.js';
import { defaultButtonStyles } from '../../../../../../platform/theme/browser/defaultStyles.js';
import { IChatModelRouterDecision, IChatModelRouterDecisionRoute } from '../../../common/chatService/chatService.js';
import { renderChatSystemNotificationDisclosure } from './chatSystemNotificationDisclosure.js';
import './media/chatModelRouterDecisionCard.css';

const $ = dom.$;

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
		@ICommandService private readonly commandService: ICommandService,
	) {
		super();
		this.domNode = $('.chat-model-router-decision-card');
		this.domNode.setAttribute('role', 'group');
		this.domNode.setAttribute('aria-label', localize('modelRouterDecisionCard.label', "Routing decision: {0}", decision.title));

		const body = dom.append(this.domNode, $('.chat-model-router-decision-card-body'));
		const heading = dom.append(body, $('.chat-model-router-decision-card-heading'));
		dom.append(heading, $('span.chat-model-router-decision-card-title', undefined, decision.title));
		if (decision.effort) {
			dom.append(heading, $('span.chat-model-router-decision-card-effort', undefined, localize('modelRouterDecisionCard.effort', "{0} effort", decision.effort)));
		}
		const reason = this._register(renderer.render(decision.reason));
		reason.element.classList.add('chat-model-router-decision-card-reason');
		body.appendChild(reason.element);

		// A route that matched, and the routes the chat is on and was on, are shown. The others are under a fold.
		const shown = decision.routes.filter(route => route.percent > 0 || route.route === decision.usedRoute || route.route === decision.previousRoute);
		const others = decision.routes.filter(route => !shown.includes(route));
		if (shown.length) {
			const label = decision.matchDecided
				? localize('modelRouterDecisionCard.matches', "How well each route matched")
				: localize('modelRouterDecisionCard.matchesNotUsed', "How well each route matched the message on its own. Not used, because the message continues earlier work.");
			dom.append(body, $('.chat-model-router-decision-card-label', undefined, label));
			body.appendChild(this.renderRoutes(decision, shown, label));
		}
		if (others.length) {
			const count = others.length === 1
				? localize('modelRouterDecisionCard.others.one', "1 other route didn't match")
				: localize('modelRouterDecisionCard.others', "{0} other routes didn't match", others.length);
			body.appendChild(renderChatSystemNotificationDisclosure({ icon: Codicon.listUnordered, summary: $('span', undefined, count), summaryText: count, body: this.renderRoutes(decision, others, count) }, this._store));
		}
		if (decision.details && decision.detailsTitle) {
			const details = this._register(renderer.render(decision.details));
			body.appendChild(renderChatSystemNotificationDisclosure({ icon: Codicon.listUnordered, summary: $('span', undefined, decision.detailsTitle), summaryText: decision.detailsTitle, body: details.element }, this._store));
		}

		if (decision.primaryCommand || decision.commands.length) {
			const footer = dom.append(this.domNode, $('.chat-model-router-decision-card-footer'));
			dom.append(footer, $('span.chat-model-router-decision-card-prompt', undefined, localize('modelRouterDecisionCard.prompt', "Not what you wanted?")));
			if (decision.primaryCommand) {
				this.renderButton(footer, decision.primaryCommand, false);
			}
			for (const command of decision.commands) {
				this.renderButton(footer, command, true);
			}
		}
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
			dom.append(row, $('span.chat-model-router-decision-card-route-name', undefined, route.route));
			dom.append(row, $('span.chat-model-router-decision-card-route-model', undefined, route.model ?? ''));
			// The number says what the bar shows.
			const track = dom.append(row, $('span.chat-model-router-decision-card-route-track'));
			track.setAttribute('aria-hidden', 'true');
			dom.append(track, $('span.chat-model-router-decision-card-route-bar')).style.width = `${route.percent}%`;
			dom.append(row, $('span.chat-model-router-decision-card-route-percent', undefined, localize('modelRouterDecisionCard.percent', "{0}%", route.percent)));
			const state = route.route === decision.usedRoute
				? localize('modelRouterDecisionCard.used', "Used")
				: route.route === decision.previousRoute ? localize('modelRouterDecisionCard.previous', "Was here") : '';
			dom.append(row, $('span.chat-model-router-decision-card-route-state', undefined, state));
		}
		return list;
	}

	private renderButton(container: HTMLElement, command: Command, secondary: boolean): void {
		const button = this._register(new Button(container, { ...defaultButtonStyles, supportIcons: true, title: command.tooltip, secondary }));
		button.label = command.title;
		this._register(button.onDidClick(() => this.commandService.executeCommand(command.id, ...(command.arguments ?? []))));
	}
}

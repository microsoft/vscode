/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../../base/browser/dom.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { localize } from '../../../../../../../nls.js';
import { IContextKeyService } from '../../../../../../../platform/contextkey/common/contextkey.js';
import { IHoverService } from '../../../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { IThemeService } from '../../../../../../../platform/theme/common/themeService.js';
import { ChatContextKeys } from '../../../../common/actions/chatContextKeys.js';
import { ConfirmedReason, IChatConnectorSuggestionData, IChatToolInvocation, ToolConfirmKind } from '../../../../common/chatService/chatService.js';
import { renderCustomizationMarketplaceIcon } from '../../../aiCustomization/aiCustomizationPresentation.js';
import { IChatCodeBlockInfo, IChatWidgetService } from '../../../chat.js';
import { ChatCustomConfirmationWidget } from '../chatConfirmationWidget.js';
import { focusChatInput, IChatContentPartRenderContext } from '../chatContentParts.js';
import { buildCustomOptionButtons } from './abstractToolConfirmationSubPart.js';
import { BaseChatToolInvocationSubPart } from './chatToolInvocationSubPart.js';
import '../media/chatConnectorSuggestionConfirmation.css';

/**
 * Confirmation for an agent's suggestion to connect a Copilot connector. Shows the connector with its
 * icon and description, like the Customizations editor, and the agent's reason for suggesting it.
 */
export class ChatConnectorSuggestionConfirmationSubPart extends BaseChatToolInvocationSubPart {
	public readonly domNode: HTMLElement;
	public readonly codeblocks: IChatCodeBlockInfo[] = [];

	constructor(
		toolInvocation: IChatToolInvocation,
		context: IChatContentPartRenderContext,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IChatWidgetService chatWidgetService: IChatWidgetService,
		@IHoverService hoverService: IHoverService,
		@IThemeService themeService: IThemeService,
	) {
		super(toolInvocation);

		const data = toolInvocation.toolSpecificData;
		const state = toolInvocation.state.get();
		if (data?.kind !== 'connectorSuggestion' || state.type !== IChatToolInvocation.StateKind.WaitingForConfirmation) {
			throw new Error('Connector suggestion confirmation data is missing');
		}

		const buttons = buildCustomOptionButtons<ConfirmedReason>(state.confirmationMessages?.customOptions ?? [], option => ({
			type: ToolConfirmKind.UserAction,
			selectedButton: option.id,
			selectedButtonKind: option.kind,
		}));
		const connect = buttons.find(button => !button.isSecondary);
		if (connect) {
			// Buttons also use the tooltip as their accessible name, so it starts with the visible label.
			connect.tooltip = localize('connectorSuggestion.connectTooltip', "{0}: opens your browser to authorize {1} for GitHub Copilot", connect.label, data.displayName);
		}

		const title = state.confirmationMessages?.title;
		const confirmWidget = this._register(instantiationService.createInstance(
			ChatCustomConfirmationWidget<ConfirmedReason>,
			context,
			{
				title: title ?? localize('connectorSuggestion.title', "Connect {0}?", data.displayName),
				icon: Codicon.plug,
				message: this.renderConnector(data, hoverService, themeService),
				messageAriaLabel: [data.reason, data.displayName, data.description].filter(Boolean).join('\n'),
				buttons,
			},
		));

		const hasToolConfirmation = ChatContextKeys.Editing.hasToolConfirmation.bindTo(contextKeyService);
		hasToolConfirmation.set(true);
		this._register(toDisposable(() => hasToolConfirmation.reset()));
		this.primaryAction = () => confirmWidget.runPrimaryAction();

		this._register(confirmWidget.onDidClick(({ button, isTouchClick }) => {
			IChatToolInvocation.confirmWith(toolInvocation, button.data);
			if (!isTouchClick) {
				focusChatInput(context, chatWidgetService);
			}
		}));

		this.domNode = confirmWidget.domNode;
	}

	private renderConnector(data: IChatConnectorSuggestionData, hoverService: IHoverService, themeService: IThemeService): HTMLElement {
		const content = dom.$('.chat-connector-suggestion');
		const reason = dom.append(content, dom.$('.chat-connector-suggestion-reason'));
		reason.textContent = data.reason;

		const connector = dom.append(content, dom.$('.chat-connector-suggestion-connector'));
		const icon = dom.append(connector, dom.$('.chat-connector-suggestion-icon'));
		icon.setAttribute('aria-hidden', 'true');
		renderCustomizationMarketplaceIcon(icon, Codicon.plug, data.icon ? URI.revive(data.icon) : undefined, themeService.getColorTheme().type, this._store);

		const details = dom.append(connector, dom.$('.chat-connector-suggestion-details'));
		const name = dom.append(details, dom.$('.chat-connector-suggestion-name'));
		name.textContent = data.displayName;
		this._register(hoverService.setupDelayedHover(name, { content: data.displayName }));
		if (data.description) {
			const description = dom.append(details, dom.$('.chat-connector-suggestion-description'));
			description.textContent = data.description;
			this._register(hoverService.setupDelayedHover(description, { content: data.description }));
		}
		return content;
	}
}

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { autorun } from '../../../../../../base/common/observable.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { autoModeRoutingHover, autoModeRoutingTitle } from '../../../common/chatAutoModeExplainability.js';
import { IChatAutoModeResolutionPart } from '../../../common/chatService/chatService.js';
import { IChatRendererContent } from '../../../common/model/chatViewModel.js';
import { ChatTreeItem } from '../../chat.js';
import { getModelProviderLogo, modelRouterIcon } from '../input/modelPicker/modelProviderIcons.js';
import { IChatContentPartRenderContext } from './chatContentParts.js';
import { createModelProviderLogo, observeModelLogosEnabled } from './chatModelProviderLogo.js';
import { ChatThinkingStyleContentPart } from './chatThinkingStyleContentPart.js';

/**
 * Explains Auto's routing decision on one line, so the chosen model is
 * readable without a click.
 */
export class ChatAutoModeResolutionContentPart extends ChatThinkingStyleContentPart {

	private readonly isRouting: boolean;

	/** Whether this is a resolved model-router line, which stays out of the completed-steps disclosure. */
	get keepVisible(): boolean {
		return !!this.content.router && !this.isRouting;
	}

	protected override get collapsibleKind(): string {
		return 'autoModeResolution';
	}

	protected override getThinkingIcon(active: boolean, expanded: boolean): ThemeIcon {
		// A model router's line keeps the router's icon, like the Routers tab and the model picker do.
		return this.content.router ? modelRouterIcon : super.getThinkingIcon(active, expanded);
	}

	constructor(
		private readonly content: IChatAutoModeResolutionPart,
		context: IChatContentPartRenderContext,
		@IHoverService hoverService: IHoverService,
		@IConfigurationService configurationService: IConfigurationService,
		@ITelemetryService telemetryService: ITelemetryService,
	) {
		super(autoModeRoutingTitle(content), context, undefined, hoverService, configurationService, telemetryService);

		this.isRouting = !content.resolved;
		if (content.router) {
			this.domNode.classList.add('chat-model-router-routing');
			this._collapseButton?.iconElement.setAttribute('aria-hidden', 'true');
		}
		this.setThinkingActive(this.isRouting);
		// The title says everything, so this is a status line, not a disclosure.
		this.setExpandable(false);
		if (this.isRouting) {
			this.setShimmerTitle(autoModeRoutingTitle(content));
		}
		const collapseButton = this._collapseButton;
		// A model router's line leads with the router's icon, which takes the place the logo would.
		const logo = !content.router && content.resolved && getModelProviderLogo(content.resolved.name, content.resolved.id, undefined);
		if (logo && collapseButton) {
			// The logo leads the row, because the routing service can write the sentence that names the model.
			const logoElement = createModelProviderLogo(logo);
			const logosEnabled = observeModelLogosEnabled(configurationService);
			this._register(autorun(reader => {
				if (logosEnabled.read(reader)) {
					collapseButton.element.insertBefore(logoElement, collapseButton.labelElement);
				} else {
					logoElement.remove();
				}
			}));
		}
		const reason = autoModeRoutingHover(content);
		const button = collapseButton?.element;
		if (reason && button) {
			// The hover holds the reason, so the line joins the tab order and Enter or Space can show it.
			button.tabIndex = 0;
			button.setAttribute('role', 'button');
			button.setAttribute('aria-label', `${autoModeRoutingTitle(content)}. ${reason}`);
			this._register(hoverService.setupDelayedHover(button, { content: reason, appearance: { showPointer: true } }, { setupKeyboardEvents: true }));
		}
	}

	protected override shouldPrepareContentAnimation(): boolean {
		return false;
	}

	protected override initContent(): HTMLElement {
		// Never reached: the row does not expand, so its body is never built.
		return this.createThinkingBody();
	}

	hasSameContent(other: IChatRendererContent, _followingContent: IChatRendererContent[], element: ChatTreeItem): boolean {
		if (other.kind !== 'autoModeResolution') {
			return false;
		}
		// Once the response ends, a row still routing is re-rendered so the
		// renderer can drop it rather than leave it shimmering forever.
		if (this.isRouting && element.isComplete) {
			return false;
		}
		return other.resolved?.id === this.content.resolved?.id
			// The logo follows the name as well as the id.
			&& other.resolved?.name === this.content.resolved?.name
			&& other.resolved?.reason === this.content.resolved?.reason
			&& other.preference === this.content.preference
			&& other.effort === this.content.effort
			&& other.contextSize === this.content.contextSize
			&& other.switchedFrom === this.content.switchedFrom
			&& other.decisionChat === this.content.decisionChat;
	}
}

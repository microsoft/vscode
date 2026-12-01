/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../../../base/browser/dom.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { autoModeRoutingTitle } from '../../../common/chatAutoModeExplainability.js';
import { IChatAutoModeResolutionPart } from '../../../common/chatService/chatService.js';
import { IChatRendererContent, isResponseVM } from '../../../common/model/chatViewModel.js';
import { modelRouterIcon } from '../input/modelPicker/modelProviderIcons.js';
import { IChatContentPart, IChatContentPartRenderContext } from './chatContentParts.js';
import { SubagentChatToolbar } from './chatSubagentOpenChat.js';

/**
 * A model router's routing line once the host has a chat that holds its decisions:
 * the same sentence, on the pill that opens that chat.
 */
export class ChatModelRouterDecisionContentPart extends Disposable implements IChatContentPart {

	readonly domNode = $('.chat-model-router-decision');

	constructor(
		private readonly content: IChatAutoModeResolutionPart & { readonly decisionChat: string },
		context: IChatContentPartRenderContext,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		const toolbar = this._register(instantiationService.createInstance(SubagentChatToolbar, this.domNode, undefined));
		toolbar.setContext({
			chatResource: content.decisionChat,
			parentSessionResource: context.element.sessionResource.toString(),
			title: autoModeRoutingTitle(content),
			keepChatTitle: true,
			// The decision of this turn: the host gives a decision's turn the id of the turn it routed.
			revealRequestId: isResponseVM(context.element) ? context.element.requestId : undefined,
			icon: modelRouterIcon,
		});
	}

	hasSameContent(other: IChatRendererContent): boolean {
		return other.kind === 'autoModeResolution'
			&& other.decisionChat === this.content.decisionChat
			&& autoModeRoutingTitle(other) === autoModeRoutingTitle(this.content);
	}
}
